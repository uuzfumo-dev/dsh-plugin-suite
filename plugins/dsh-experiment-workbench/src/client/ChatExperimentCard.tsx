/**
 * Inline Chat Card rendered via DSH `tool.call.toolview` whenever the Agent creates,
 * submits, revises, or branches an experiment in conversation (PRD Section 3.1).
 *
 * Displays ID, title, version, status, and run count, with one-click buttons to open
 * the Experiment Workbench (full panel with chat scroll preservation, or right sidebar).
 */
import * as React from 'react'
import { workbenchMessages } from '../shared/locale.ts'
import { WorkbenchIcon } from './icons.tsx'

export interface ChatExperimentCardProps {
  readonly toolName?: string
  readonly block?: any
  readonly sessionId?: string
  readonly openInMain?: (experimentId: string, version?: number | null) => void
  readonly openInSidebar?: (experimentId: string, version?: number | null) => void
}

interface ParsedCardInfo {
  experimentId: string
  title: string
  version: number
  status: string
  plannedRunCount?: number
  project?: string
  summary?: string
}

function tryParseJson(text: unknown): any {
  if (typeof text !== 'string') return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function extractCardInfo(block: any): ParsedCardInfo | null {
  // DSH ToolCallBlock stores result content blocks or canonical output text
  const candidates: any[] = []
  if (block?.result?.value) candidates.push(block.result.value)
  if (block?.output?.value) candidates.push(block.output.value)
  if (typeof block?.output === 'string') {
    const p = tryParseJson(block.output)
    if (p) candidates.push(p)
  }
  const contentArr = block?.result?.content ?? block?.output?.content
  if (Array.isArray(contentArr)) {
    for (const part of contentArr) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        const p = tryParseJson(part.text)
        if (p) candidates.push(p)
      }
    }
  }

  for (const data of candidates) {
    if (data && typeof data === 'object' && typeof data.experimentId === 'string') {
      return {
        experimentId: data.experimentId,
        title: typeof data.title === 'string' ? data.title : data.experimentId,
        version: typeof data.version === 'number' ? data.version : 1,
        status: typeof data.revisionStatus === 'string'
          ? data.revisionStatus
          : (typeof data.status === 'string' ? data.status : 'draft'),
        plannedRunCount: typeof data.plannedRunCount === 'number' ? data.plannedRunCount : undefined,
        project: typeof data.project === 'string' ? data.project : undefined,
        summary: typeof data.note === 'string' ? data.note : undefined,
      }
    }
  }
  return null
}

function statusLabel(status: string): string {
  const dict = workbenchMessages.zh as Record<string, string>
  return dict[`status.${status}`] ?? status
}

export function ChatExperimentCard({
  toolName,
  block,
  openInMain,
  openInSidebar,
}: ChatExperimentCardProps) {
  const card = extractCardInfo(block)
  const isError = block?.state === 'error' || block?.result?.isError === true

  if (!card) {
    // Pending / streaming state before tool returns
    return (
      <div className="dsh-exp-chat-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <WorkbenchIcon size={16} />
          <span style={{ fontWeight: 600 }}>实验工作台</span>
          <span className="dsh-exp-muted" style={{ fontSize: 12 }}>
            {isError ? `调用失败（${toolName ?? ''}）` : `正在整理实验方案（${toolName ?? ''}）…`}
          </span>
        </div>
      </div>
    )
  }

  const badgeClass = card.status === 'in_review'
    ? 'dsh-exp-badge dsh-exp-badge-warn'
    : card.status === 'approved' || card.status === 'completed'
      ? 'dsh-exp-badge dsh-exp-badge-success'
      : 'dsh-exp-badge dsh-exp-badge-info'

  return (
    <div className="dsh-exp-chat-card">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 200, flex: 1 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <WorkbenchIcon size={16} />
          <strong>{card.experimentId}</strong>
          <span>·</span>
          <span style={{ fontWeight: 600 }}>{card.title}</span>
          <span className="dsh-exp-badge">v{card.version}</span>
          <span className={badgeClass}>{statusLabel(card.status)}</span>
          {card.plannedRunCount !== undefined && (
            <span className="dsh-exp-muted" style={{ fontSize: 12 }}>
              共 {card.plannedRunCount} 次运行
            </span>
          )}
        </div>
        {card.summary && (
          <div className="dsh-exp-muted" style={{ fontSize: 12 }}>
            {card.summary}
          </div>
        )}
      </div>
      <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
        <button
          type="button"
          className="dsh-exp-btn dsh-exp-btn-primary dsh-exp-btn-sm"
          onClick={() => openInMain?.(card.experimentId, card.version)}
        >
          进入工作台审查
        </button>
        {openInSidebar && (
          <button
            type="button"
            className="dsh-exp-btn dsh-exp-btn-sm"
            onClick={() => openInSidebar(card.experimentId, card.version)}
          >
            侧边栏对照
          </button>
        )}
      </div>
    </div>
  )
}
