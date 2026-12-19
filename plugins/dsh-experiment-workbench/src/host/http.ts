/**
 * Owner-only same-origin HTTP JSON RPC & binary ZIP download routes mounted on `ctx.webServer`.
 *
 * Security invariants:
 * - Enforces owner principal (`peer?.principal?.kind === 'owner'`) and strict same-origin checks.
 * - Researcher-gated actions (approve, resolve blocker, resolve scope, stop, pause, verify, archive)
 *   are reachable ONLY through this owner-only UI HTTP route — NEVER through Agent tools.
 */
import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import {
  WORKBENCH_EXPORT_PATH,
  WORKBENCH_HTTP_PATH,
  type ExperimentPlan,
} from '../shared/types.ts'
import { buildOfflineExportZip, previewOfflineExport } from './exporter.ts'
import { WorkbenchError, type WorkbenchService } from './service.ts'

export interface HttpPeer {
  readonly principal?: { readonly kind?: string }
  readonly signal?: AbortSignal
}

const MAX_BODY_BYTES = 2 * 1024 * 1024 // 2 MB for rich experiment plans

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(JSON.stringify(data))
}

export function isSameOriginOwnerRequest(req: IncomingMessage, peer?: HttpPeer): boolean {
  if (peer?.principal?.kind !== 'owner') return false
  const host = req.headers.host
  if (!host) return false
  const secFetchSite = req.headers['sec-fetch-site']
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') return false
  const origin = req.headers.origin
  if (req.method === 'POST') {
    if (!origin || !URL.canParse(origin) || !/^https?:\/\//i.test(origin)) return false
    if (new URL(origin).host !== host) return false
  } else if (origin) {
    if (!URL.canParse(origin) || new URL(origin).host !== host) return false
  }
  return true
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer)
    total += buf.length
    if (total > MAX_BODY_BYTES) {
      throw new WorkbenchError('PAYLOAD_TOO_LARGE', 'Request body too large', 413)
    }
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new WorkbenchError('INVALID_JSON', 'Invalid JSON body', 400)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new WorkbenchError('INVALID_JSON', 'Expected JSON object body', 400)
  }
  return parsed as Record<string, any>
}

function reqStr(v: unknown, name: string): string {
  if (typeof v !== 'string' || !v.trim()) {
    throw new WorkbenchError('INVALID_INPUT', `Missing or invalid "${name}"`, 400)
  }
  return v.trim()
}

export function createWorkbenchHttpRoutes(service: WorkbenchService) {
  const rpcRoute = {
    kind: 'exact' as const,
    path: WORKBENCH_HTTP_PATH,
    auth: 'required' as const,
    async handler(req: IncomingMessage, res: ServerResponse, peer?: HttpPeer): Promise<void> {
      if (!isSameOriginOwnerRequest(req, peer)) {
        return sendJson(res, 403, { error: 'Owner same-origin access required', code: 'FORBIDDEN' })
      }
      if (req.method !== 'POST') {
        return sendJson(res, 405, { error: 'POST only', code: 'METHOD_NOT_ALLOWED' })
      }
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
        return sendJson(res, 400, { error: 'Content-Type must be application/json', code: 'INVALID_CONTENT_TYPE' })
      }

      try {
        const body = await readJsonBody(req)
        const action = reqStr(body.action, 'action')

        switch (action) {
          case 'experiments.list': {
            const items = service.listExperiments({
              project: typeof body.project === 'string' ? body.project : undefined,
              status: typeof body.status === 'string' ? body.status : undefined,
              query: typeof body.query === 'string' ? body.query : undefined,
            })
            return sendJson(res, 200, {
              items,
              hostCoverage: service.getHostCoverage(),
            })
          }

          case 'experiment.get': {
            const expId = reqStr(body.experimentId, 'experimentId')
            const version = typeof body.version === 'number' ? body.version : undefined
            const batchId = typeof body.batchId === 'string' ? body.batchId : undefined
            return sendJson(res, 200, service.getExperimentDetail(expId, version, batchId))
          }

          case 'experiment.seedPathA': {
            const mode = body.mode === 'local-process' ? 'local-process' : 'fixture-simulator'
            const detail = service.seedPathA({
              mode,
              sourceSessionId: typeof body.sourceSessionId === 'string' ? body.sourceSessionId : null,
              omitBSeed33: body.omitBSeed33 === true,
            })
            return sendJson(res, 200, detail)
          }

          case 'experiment.seedPathB': {
            const result = service.seedPathB({
              sourceSessionId: typeof body.sourceSessionId === 'string' ? body.sourceSessionId : null,
              includeBranches: body.includeBranches !== false,
            })
            return sendJson(res, 200, result)
          }

          case 'experiment.createDraft': {
            const title = reqStr(body.title, 'title')
            const project = typeof body.project === 'string' && body.project.trim() ? body.project.trim() : 'default'
            if (!body.plan || typeof body.plan !== 'object') {
              throw new WorkbenchError('INVALID_INPUT', 'Missing "plan"', 400)
            }
            const created = service.createDraft({
              project,
              title,
              sourceSessionId: typeof body.sourceSessionId === 'string' ? body.sourceSessionId : null,
              plan: body.plan as ExperimentPlan,
              changeSummary: typeof body.changeSummary === 'string' ? body.changeSummary : undefined,
              actor: 'researcher',
              submitImmediately: body.submitImmediately !== false,
            })
            return sendJson(res, 200, service.getExperimentDetail(created.experiment.id))
          }

          case 'experiment.submitForReview': {
            const expId = reqStr(body.experimentId, 'experimentId')
            service.submitForReview(expId, 'researcher')
            return sendJson(res, 200, service.getExperimentDetail(expId))
          }

          case 'experiment.revise': {
            const expId = reqStr(body.experimentId, 'experimentId')
            const changeSummary = reqStr(body.changeSummary, 'changeSummary')
            if (!body.nextPlan || typeof body.nextPlan !== 'object') {
              throw new WorkbenchError('INVALID_INPUT', 'Missing "nextPlan"', 400)
            }
            const { revision, diff } = service.revisePlan({
              experimentId: expId,
              nextPlan: body.nextPlan as ExperimentPlan,
              changeSummary,
              actor: 'researcher',
              submitForReview: body.submitForReview !== false,
              title: typeof body.title === 'string' ? body.title : undefined,
            })
            return sendJson(res, 200, {
              diff,
              detail: service.getExperimentDetail(expId, revision.version),
            })
          }

          case 'experiment.diff': {
            const expId = reqStr(body.experimentId, 'experimentId')
            const fromVersion = Number(body.fromVersion)
            const toVersion = Number(body.toVersion)
            return sendJson(res, 200, service.diffVersions(expId, fromVersion, toVersion))
          }

          case 'experiment.requestChanges': {
            const expId = reqStr(body.experimentId, 'experimentId')
            service.requestChanges(expId, typeof body.reason === 'string' ? body.reason : '', 'researcher')
            return sendJson(res, 200, service.getExperimentDetail(expId))
          }

          case 'experiment.saveDraft': {
            const expId = reqStr(body.experimentId, 'experimentId')
            service.saveDraftHold(expId, 'researcher')
            return sendJson(res, 200, service.getExperimentDetail(expId))
          }

          case 'experiment.abandon': {
            const expId = reqStr(body.experimentId, 'experimentId')
            service.abandonExperiment(expId, typeof body.reason === 'string' ? body.reason : '', 'researcher')
            return sendJson(res, 200, service.getExperimentDetail(expId))
          }

          case 'scope.resolve': {
            const expId = reqStr(body.experimentId, 'experimentId')
            const resolution = body.resolution === 'added_control' ? 'added_control' : 'accepted_narrowed'
            const rev = service.resolveScopeMismatch({
              experimentId: expId,
              resolution,
              decisionNote: typeof body.decisionNote === 'string' ? body.decisionNote : undefined,
              actor: 'researcher',
            })
            return sendJson(res, 200, service.getExperimentDetail(expId, rev.version))
          }

          case 'review.comment': {
            const expId = reqStr(body.experimentId, 'experimentId')
            const version = Number(body.version)
            const fieldPath = reqStr(body.fieldPath, 'fieldPath')
            const fieldLabel = reqStr(body.fieldLabel, 'fieldLabel')
            const question = reqStr(body.question, 'question')
            const kind = (['why', 'suggestion', 'blocker', 'note'] as const).includes(body.kind) ? body.kind : 'why'
            const thread = service.addReviewComment({
              experimentId: expId,
              version,
              fieldPath,
              fieldLabel,
              capturedValue: body.capturedValue ?? null,
              kind,
              question,
              blocking: body.blocking === true,
              actor: 'researcher',
            })
            return sendJson(res, 200, {
              thread,
              detail: service.getExperimentDetail(expId, version),
            })
          }

          case 'review.answer': {
            const threadId = reqStr(body.threadId, 'threadId')
            const answer = reqStr(body.answer, 'answer')
            const thread = service.answerReviewComment({
              threadId,
              answer,
              actor: 'researcher',
            })
            return sendJson(res, 200, {
              thread,
              detail: service.getExperimentDetail(thread.experimentId, thread.version),
            })
          }

          case 'review.setBlocker': {
            const threadId = reqStr(body.threadId, 'threadId')
            const thread = service.setReviewBlockerState({
              threadId,
              blocking: typeof body.blocking === 'boolean' ? body.blocking : undefined,
              resolved: typeof body.resolved === 'boolean' ? body.resolved : undefined,
              actor: 'researcher',
            })
            return sendJson(res, 200, {
              thread,
              detail: service.getExperimentDetail(thread.experimentId, thread.version),
            })
          }

          case 'plan.approve': {
            const expId = reqStr(body.experimentId, 'experimentId')
            const version = Number(body.version)
            const contentDigest = reqStr(body.contentDigest, 'contentDigest')
            const idempotencyKey = reqStr(body.idempotencyKey, 'idempotencyKey')
            const result = service.approveAndOptionallyLaunch({
              experimentId: expId,
              version,
              contentDigest,
              idempotencyKey,
              confirmedAuthorizations: body.confirmedAuthorizations,
              actor: 'researcher',
              launch: body.launch !== false,
              supersedesBatchId: typeof body.supersedesBatchId === 'string' ? body.supersedesBatchId : null,
            })
            return sendJson(res, 200, {
              ...result,
              detail: service.getExperimentDetail(expId, version, result.batch?.id),
            })
          }

          case 'batch.pauseQueue': {
            const batchId = reqStr(body.batchId, 'batchId')
            const batch = service.executor.requestPauseQueue(batchId)
            return sendJson(res, 200, service.getExperimentDetail(batch.experimentId, batch.version, batch.id))
          }

          case 'batch.stop': {
            const batchId = reqStr(body.batchId, 'batchId')
            const batch = await service.executor.requestStopBatch(batchId)
            return sendJson(res, 200, service.getExperimentDetail(batch.experimentId, batch.version, batch.id))
          }

          case 'batch.verify': {
            const batchId = reqStr(body.batchId, 'batchId')
            const { batch, findings } = service.executor.verifyNeedsVerificationBatch(batchId)
            return sendJson(res, 200, {
              findings,
              detail: service.getExperimentDetail(batch.experimentId, batch.version, batch.id),
            })
          }

          case 'run.exclude': {
            const runId = reqStr(body.runId, 'runId')
            const reason = typeof body.reason === 'string' ? body.reason : '研究者排除运行记录'
            const run = service.excludeRun({ runId, reason, actor: 'researcher' })
            return sendJson(res, 200, service.getExperimentDetail(run.experimentId, undefined, run.batchId))
          }

          case 'claim.add': {
            const expId = reqStr(body.experimentId, 'experimentId')
            const batchId = reqStr(body.batchId, 'batchId')
            const claimType = body.claimType === 'post_hoc_finding' ? 'post_hoc_finding' : 'agent_interpretation'
            const title = reqStr(body.title, 'title')
            const text = reqStr(body.text, 'text')
            service.addClaim({
              experimentId: expId,
              batchId,
              claimType,
              title,
              text,
              evidenceIds: Array.isArray(body.evidenceIds) ? body.evidenceIds.map(String) : [],
              actor: 'researcher',
            })
            return sendJson(res, 200, service.getExperimentDetail(expId, undefined, batchId))
          }

          case 'experiment.archive': {
            const expId = reqStr(body.experimentId, 'experimentId')
            service.archiveExperiment({
              experimentId: expId,
              summary: typeof body.summary === 'string' ? body.summary : '',
              actor: 'researcher',
            })
            return sendJson(res, 200, service.getExperimentDetail(expId))
          }

          case 'experiment.appendNote': {
            const expId = reqStr(body.experimentId, 'experimentId')
            const content = reqStr(body.content, 'content')
            service.appendArchiveNote({
              experimentId: expId,
              content,
              actor: 'researcher',
            })
            return sendJson(res, 200, service.getExperimentDetail(expId))
          }

          case 'experiment.branch': {
            const sourceExperimentId = reqStr(body.sourceExperimentId, 'sourceExperimentId')
            const kind = body.kind === 'reproduce' ? 'reproduce' : 'branch'
            const resBranch = service.reproduceOrBranch({
              sourceExperimentId,
              sourceVersion: typeof body.sourceVersion === 'number' ? body.sourceVersion : undefined,
              kind,
              newTitle: typeof body.newTitle === 'string' ? body.newTitle : undefined,
              changeSummary: typeof body.changeSummary === 'string' ? body.changeSummary : undefined,
              modifiedPlan: body.modifiedPlan && typeof body.modifiedPlan === 'object' ? body.modifiedPlan as ExperimentPlan : undefined,
              actor: 'researcher',
              submitForReview: body.submitForReview === true,
            })
            return sendJson(res, 200, {
              ...resBranch,
              detail: service.getExperimentDetail(resBranch.experiment.id),
            })
          }

          case 'evidence.read': {
            const expId = reqStr(body.experimentId, 'experimentId')
            const evidenceId = reqStr(body.evidenceId, 'evidenceId')
            const detail = service.getExperimentDetail(expId, undefined, typeof body.batchId === 'string' ? body.batchId : undefined)
            const ev = detail.evidence.find(e => e.id === evidenceId)
            if (!ev) throw new WorkbenchError('NOT_FOUND', `Evidence not found: ${evidenceId}`, 404)
            let content = ''
            let exists = false
            if (ev.path) {
              // Strictly confine artifact reads inside the workbench data directory
              const resolved = path.resolve(ev.path)
              const root = path.resolve(service.store.artifactsDir)
              if (resolved.startsWith(root + path.sep) && fs.existsSync(resolved)) {
                exists = true
                const raw = fs.readFileSync(resolved, 'utf8')
                content = raw.length > 64_000 ? `${raw.slice(0, 64_000)}\n... [truncated]` : raw
              }
            }
            return sendJson(res, 200, { evidence: ev, exists, content })
          }

          case 'export.preview': {
            const expId = reqStr(body.experimentId, 'experimentId')
            const version = typeof body.version === 'number' ? body.version : undefined
            const batchId = typeof body.batchId === 'string' ? body.batchId : undefined
            const detail = service.getExperimentDetail(expId, version, batchId, { eventsLimit: 10_000 })
            return sendJson(res, 200, previewOfflineExport(detail))
          }

          default:
            throw new WorkbenchError('UNKNOWN_ACTION', `Unknown action: ${action}`, 400)
        }
      } catch (err) {
        if (err instanceof WorkbenchError) {
          return sendJson(res, err.status, {
            error: err.message,
            code: err.code,
            ...(err.details !== undefined ? { details: err.details } : {}),
          })
        }
        const message = err instanceof Error ? err.message : 'Internal server error'
        return sendJson(res, 500, { error: message, code: 'INTERNAL_ERROR' })
      }
    },
  }

  const exportDownloadRoute = {
    kind: 'exact' as const,
    path: WORKBENCH_EXPORT_PATH,
    auth: 'required' as const,
    async handler(req: IncomingMessage, res: ServerResponse, peer?: HttpPeer): Promise<void> {
      if (!isSameOriginOwnerRequest(req, peer)) {
        return sendJson(res, 403, { error: 'Owner same-origin access required', code: 'FORBIDDEN' })
      }
      if (req.method !== 'POST') {
        return sendJson(res, 405, { error: 'POST only', code: 'METHOD_NOT_ALLOWED' })
      }
      try {
        const body = await readJsonBody(req)
        const expId = reqStr(body.experimentId, 'experimentId')
        const version = typeof body.version === 'number' ? body.version : undefined
        const batchId = typeof body.batchId === 'string' ? body.batchId : undefined
        const detail = service.getExperimentDetail(expId, version, batchId, { eventsLimit: 10_000 })
        const { filename, buffer, preview } = buildOfflineExportZip(detail)
        service.recordExport({
          experimentId: preview.experimentId,
          version: preview.version,
          batchId: preview.batchId,
          filename,
          fileCount: preview.files.length,
          totalBytes: preview.totalBytes,
          actor: 'researcher',
        })

        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${filename.replace(/"/g, '')}"`,
          'Content-Length': String(buffer.length),
          'Cache-Control': 'no-store, no-transform',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(buffer)
      } catch (err) {
        if (err instanceof WorkbenchError) {
          return sendJson(res, err.status, { error: err.message, code: err.code })
        }
        return sendJson(res, 500, { error: err instanceof Error ? err.message : 'Export failed', code: 'EXPORT_ERROR' })
      }
    },
  }

  return [rpcRoute, exportDownloadRoute]
}
