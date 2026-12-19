/**
 * Typed same-origin browser RPC client for `/api/dsh-tool-manager` + lightweight mention cache.
 */
import {
  TOOL_MANAGER_HTTP_PATH,
  type MentionCandidatePlugin,
  type ReindexPluginResult,
  type ToolManagerStateSnapshot,
} from '../shared/types.ts'

export class ToolManagerRpcError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function rpc<T>(payload: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const res = await fetch(TOOL_MANAGER_HTTP_PATH, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  })
  const text = await res.text()
  let parsed: Record<string, unknown> = {}
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>
    } catch {
      parsed = { error: text }
    }
  }
  if (!res.ok) {
    throw new ToolManagerRpcError(
      res.status,
      typeof parsed.error === 'string' ? parsed.error : `HTTP ${res.status}`,
    )
  }
  return parsed as T
}

const MENTION_CACHE_TTL_MS = 8_000
let cachedMentions: { readonly items: readonly MentionCandidatePlugin[]; readonly fetchedAt: number } | null = null
let pendingMentions: Promise<readonly MentionCandidatePlugin[]> | null = null

export function invalidateMentionCache(): void {
  cachedMentions = null
  pendingMentions = null
}

function updateMentionCacheFromSnapshot(snapshot: ToolManagerStateSnapshot): void {
  const items: MentionCandidatePlugin[] = snapshot.plugins
    .filter(p => p.managed && p.enabled)
    .map(p => ({
      pluginId: p.pluginId,
      moduleName: p.moduleName,
      displayName: p.displayName,
      description: p.description,
      aliases: p.aliases,
      toolCount: p.toolCount,
      hasCustomRefMatcher: p.hasCustomRefMatcher,
      enabled: p.enabled,
    }))
  cachedMentions = { items, fetchedAt: Date.now() }
}

export const toolManagerApi = {
  async getState(signal?: AbortSignal): Promise<ToolManagerStateSnapshot> {
    const snap = await rpc<ToolManagerStateSnapshot>({ action: 'state.get' }, signal)
    updateMentionCacheFromSnapshot(snap)
    return snap
  },

  async listMentionCandidates(signal?: AbortSignal): Promise<readonly MentionCandidatePlugin[]> {
    const now = Date.now()
    if (cachedMentions && now - cachedMentions.fetchedAt < MENTION_CACHE_TTL_MS) {
      return cachedMentions.items
    }
    if (!pendingMentions) {
      pendingMentions = rpc<{ plugins: MentionCandidatePlugin[] }>({ action: 'mentions.list' })
        .then(res => {
          const items = Array.isArray(res.plugins) ? res.plugins : []
          cachedMentions = { items, fetchedAt: Date.now() }
          return items
        })
        .finally(() => {
          pendingMentions = null
        })
    }
    if (signal?.aborted) return cachedMentions?.items ?? []
    return pendingMentions
  },

  async updatePolicy(subagentInheritParentActivations: boolean): Promise<ToolManagerStateSnapshot> {
    const snap = await rpc<ToolManagerStateSnapshot>({
      action: 'policy.update',
      subagentInheritParentActivations,
    })
    updateMentionCacheFromSnapshot(snap)
    return snap
  },

  async setPluginManaged(
    pluginId: string,
    managed: boolean,
    autoProbe = true,
  ): Promise<{ reindex?: Omit<ReindexPluginResult, 'snapshot'>; snapshot: ToolManagerStateSnapshot }> {
    const res = await rpc<{ reindex?: Omit<ReindexPluginResult, 'snapshot'>; snapshot: ToolManagerStateSnapshot }>({
      action: 'plugin.setManaged',
      pluginId,
      managed,
      autoProbe,
    })
    updateMentionCacheFromSnapshot(res.snapshot)
    return res
  },

  async updateAliases(pluginId: string, aliases: readonly string[]): Promise<ToolManagerStateSnapshot> {
    const snap = await rpc<ToolManagerStateSnapshot>({
      action: 'plugin.updateAliases',
      pluginId,
      aliases,
    })
    updateMentionCacheFromSnapshot(snap)
    return snap
  },

  async updateManualTools(pluginId: string, manualTools: readonly string[]): Promise<ToolManagerStateSnapshot> {
    const snap = await rpc<ToolManagerStateSnapshot>({
      action: 'plugin.updateManualTools',
      pluginId,
      manualTools,
    })
    updateMentionCacheFromSnapshot(snap)
    return snap
  },

  async reindexPlugin(pluginId: string): Promise<ReindexPluginResult> {
    const res = await rpc<ReindexPluginResult>({
      action: 'plugin.reindex',
      pluginId,
    })
    updateMentionCacheFromSnapshot(res.snapshot)
    return res
  },
}
