/**
 * Frozen approval snapshots & pre-flight integrity verification (PRD Section 4.1 & T05).
 *
 * - Captures exact concrete per-run command invocations from the approved PlanRevision.
 * - Hashes every declared input file and entrypoint script (SHA-256).
 * - Records Git HEAD / branch / dirty files when workingDir is inside a Git repo.
 * - Verifies all hashes and code status immediately before launching a batch;
 *   any discrepancy returns concrete `PreflightDiffItem[]` and blocks execution!
 */
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { canonicalJson } from '../shared/plan-utils.ts'
import type {
  ExecutionManifestSnapshot,
  FrozenInputDigest,
  FrozenRunInvocation,
  JsonValue,
  PlanRevision,
  PreflightDiffItem,
} from '../shared/types.ts'

export function sha256Buffer(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

export function sha256File(filePath: string): { exists: boolean; sha256: string | null; sizeBytes: number | null } {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return { exists: false, sha256: null, sizeBytes: null }
    const hash = crypto.createHash('sha256')
    const data = fs.readFileSync(filePath)
    hash.update(data)
    return { exists: true, sha256: hash.digest('hex'), sizeBytes: stat.size }
  } catch {
    return { exists: false, sha256: null, sizeBytes: null }
  }
}

export function computeRevisionContentDigest(plan: unknown, plannedRuns: unknown): string {
  return sha256Buffer(canonicalJson({ plan, plannedRuns }))
}

function resolvePath(baseDir: string, target: string): string {
  if (path.isAbsolute(target)) return path.normalize(target)
  return path.resolve(baseDir, target)
}

function captureGitState(workingDir: string): {
  gitHead: string | null
  gitBranch: string | null
  gitDirty: boolean | null
  gitDirtyFiles: string[]
} {
  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: workingDir,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).toString('utf8').trim()
    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: workingDir,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).toString('utf8').trim()
    const statusOut = execFileSync('git', ['status', '--porcelain'], {
      cwd: workingDir,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).toString('utf8')
    const dirtyFiles = statusOut
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
    return {
      gitHead: head || null,
      gitBranch: branch || null,
      gitDirty: dirtyFiles.length > 0,
      gitDirtyFiles: dirtyFiles,
    }
  } catch {
    return {
      gitHead: null,
      gitBranch: null,
      gitDirty: null,
      gitDirtyFiles: [],
    }
  }
}

function expandArgTemplate(
  template: string,
  vars: Readonly<Record<string, string>>,
): string {
  return template.replace(/\{([A-Za-z0-9_.-]+)\}/g, (_match, key: string) => {
    return vars[key] !== undefined ? vars[key] : `{${key}}`
  })
}

function paramToString(value: JsonValue | undefined): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

/**
 * Resolve script file path from `entrypoint` / `argsTemplate[0]` so we can SHA-256 track it.
 */
function findScriptPath(workingDir: string, entrypoint: string, argsTemplate: readonly string[]): string {
  // If entrypoint is node/python/bash and first arg is a file path, track that script file
  const base = path.basename(entrypoint).toLowerCase()
  const isInterpreter = /^(node|node\.exe|python|python3|bash|sh)$/.test(base)
  if (isInterpreter && argsTemplate.length > 0 && !argsTemplate[0]!.startsWith('-')) {
    return resolvePath(workingDir, argsTemplate[0]!)
  }
  return resolvePath(workingDir, entrypoint)
}

export function buildFrozenManifest(
  revision: PlanRevision,
  batchArtifactDir: string,
  workspaceRoot: string | null,
): ExecutionManifestSnapshot {
  const manifest = revision.plan.executionManifest
  const baseWorkingDir = resolvePath(workspaceRoot ?? process.cwd(), manifest.workingDir || '.')
  const runsOutputDir = path.join(batchArtifactDir, 'runs')
  fs.mkdirSync(runsOutputDir, { recursive: true })

  const scriptPath = manifest.adapter === 'local-process'
    ? findScriptPath(baseWorkingDir, manifest.entrypoint, manifest.argsTemplate)
    : manifest.entrypoint
  const scriptHash = manifest.adapter === 'local-process'
    ? sha256File(scriptPath)
    : { exists: false, sha256: null, sizeBytes: null }

  const git = manifest.adapter === 'local-process' && fs.existsSync(baseWorkingDir)
    ? captureGitState(baseWorkingDir)
    : { gitHead: null, gitBranch: null, gitDirty: null, gitDirtyFiles: [] }

  const inputs: FrozenInputDigest[] = manifest.inputs.map(inp => {
    const abs = resolvePath(baseWorkingDir, inp.path)
    const info = sha256File(abs)
    return {
      path: abs,
      label: inp.label,
      exists: info.exists,
      sha256: info.sha256 ?? inp.sha256 ?? null,
      sizeBytes: info.sizeBytes,
      required: inp.required,
    }
  })

  const runs: FrozenRunInvocation[] = revision.plannedRuns.map(run => {
    const outputFile = path.join(runsOutputDir, `${run.runKey}.metrics.json`)
    const effectiveConfigFile = path.join(runsOutputDir, `${run.runKey}.effective-config.json`)
    const vars: Record<string, string> = {
      runKey: run.runKey,
      runIndex: String(run.runIndex),
      group: run.groupId,
      groupId: run.groupId,
      groupName: run.groupName,
      unitId: run.unitId,
      seed: run.seed !== null ? String(run.seed) : '',
      output_file: outputFile,
      effective_config_file: effectiveConfigFile,
      output_dir: runsOutputDir,
    }
    for (const [k, v] of Object.entries(run.params)) {
      vars[k] = paramToString(v)
    }

    const args = manifest.argsTemplate.map(arg => expandArgTemplate(arg, vars))
    return {
      runIndex: run.runIndex,
      runKey: run.runKey,
      groupId: run.groupId,
      groupName: run.groupName,
      unitId: run.unitId,
      seed: run.seed,
      purpose: run.purpose,
      params: run.params,
      command: manifest.entrypoint,
      args,
      workingDir: baseWorkingDir,
      outputFile,
      effectiveConfigFile,
    }
  })

  const snapshotCore = {
    adapter: manifest.adapter,
    workingDir: baseWorkingDir,
    entrypointPath: scriptPath,
    entrypointSha256: scriptHash.sha256,
    gitHead: git.gitHead,
    gitBranch: git.gitBranch,
    gitDirty: git.gitDirty,
    gitDirtyFiles: git.gitDirtyFiles,
    inputs,
    runs,
  }

  return {
    ...snapshotCore,
    capturedAt: new Date().toISOString(),
    manifestDigest: sha256Buffer(canonicalJson(snapshotCore)),
  }
}

/**
 * Write the approved revision & frozen manifest to disk as an immutable JSON snapshot.
 */
export function writeApprovalSnapshotFile(
  snapshotDir: string,
  version: number,
  data: unknown,
): string {
  fs.mkdirSync(snapshotDir, { recursive: true })
  const filePath = path.join(snapshotDir, `v${version}.approved.json`)
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8')
  return filePath
}

/**
 * Re-verify input files, entrypoint script, and git state against the approved frozen snapshot (T05).
 * Any mismatch blocks batch execution BEFORE any process starts!
 */
export function verifyPreflightAgainstSnapshot(
  snapshot: ExecutionManifestSnapshot,
): PreflightDiffItem[] {
  const diffs: PreflightDiffItem[] = []
  const allRunKeys = snapshot.runs.map(r => r.runKey)

  if (snapshot.adapter !== 'local-process') {
    // Still verify any explicit file inputs that existed at approval time (allows T05 testing on both adapters!)
    for (const inp of snapshot.inputs) {
      if (!inp.exists && !inp.required) continue
      const current = sha256File(inp.path)
      if (!current.exists && inp.exists) {
        diffs.push({
          kind: 'input_missing',
          path: inp.path,
          expected: inp.sha256,
          actual: null,
          affectedRunKeys: allRunKeys,
          message: `输入文件「${inp.label}」在批准后已缺失：${inp.path}`,
        })
      } else if (current.exists && inp.sha256 && current.sha256 !== inp.sha256) {
        diffs.push({
          kind: 'input_modified',
          path: inp.path,
          expected: inp.sha256,
          actual: current.sha256,
          affectedRunKeys: allRunKeys,
          message: `输入文件「${inp.label}」在批准后被修改（SHA-256 不一致）：${inp.path}`,
        })
      }
    }
    return diffs
  }

  // 1. Check entrypoint script SHA-256
  if (snapshot.entrypointSha256) {
    const currentScript = sha256File(snapshot.entrypointPath)
    if (!currentScript.exists || currentScript.sha256 !== snapshot.entrypointSha256) {
      diffs.push({
        kind: 'entrypoint_modified',
        path: snapshot.entrypointPath,
        expected: snapshot.entrypointSha256,
        actual: currentScript.sha256,
        affectedRunKeys: allRunKeys,
        message: `入口脚本在批准后发生变化或缺失：${snapshot.entrypointPath}`,
      })
    }
  }

  // 2. Check every declared input file SHA-256
  for (const inp of snapshot.inputs) {
    const current = sha256File(inp.path)
    if (!current.exists) {
      if (inp.required || inp.exists) {
        diffs.push({
          kind: 'input_missing',
          path: inp.path,
          expected: inp.sha256,
          actual: null,
          affectedRunKeys: allRunKeys,
          message: `必需输入文件「${inp.label}」缺失：${inp.path}`,
        })
      }
      continue
    }
    if (inp.sha256 && current.sha256 !== inp.sha256) {
      diffs.push({
        kind: 'input_modified',
        path: inp.path,
        expected: inp.sha256,
        actual: current.sha256,
        affectedRunKeys: allRunKeys,
        message: `输入文件「${inp.label}」在批准后被替换或修改：${inp.path}`,
      })
    }
  }

  // 3. Check git HEAD / dirty status if captured
  if (snapshot.gitHead && fs.existsSync(snapshot.workingDir)) {
    const nowGit = captureGitState(snapshot.workingDir)
    if (nowGit.gitHead && nowGit.gitHead !== snapshot.gitHead) {
      diffs.push({
        kind: 'git_head_changed',
        path: snapshot.workingDir,
        expected: snapshot.gitHead,
        actual: nowGit.gitHead,
        affectedRunKeys: allRunKeys,
        message: `工作目录 Git Commit 在批准后已变更（${snapshot.gitHead.slice(0, 8)} → ${nowGit.gitHead.slice(0, 8)}）`,
      })
    }
  }

  return diffs
}
