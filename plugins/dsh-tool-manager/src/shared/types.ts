/**
 * Shared types for `dsh-tool-manager` (Host, Web Client, and collaborative plugins).
 */

export const PLUGIN_NAME = 'dsh-tool-manager'
export const TOOL_MANAGER_SERVICE_NAME = 'toolManager'
export const TOOL_MANAGER_HTTP_PATH = '/api/dsh-tool-manager'

export const META_TOOL_SEARCH = 'tool_manager_search'
export const META_TOOL_ENABLE = 'tool_manager_enable'

export type PluginFiberPhase = 'pending' | 'loading' | 'active' | 'failed' | 'unloading' | null

export type LocalizedText = string | Readonly<Record<string, string>>

export type ToolDiscoverySource = 'live' | 'contribution' | 'cache' | 'manual'

export interface ManagedToolInfo {
  readonly name: string
  readonly summary: string
  readonly sources: readonly ToolDiscoverySource[]
}

/**
 * Per-plugin user configuration persisted in `config.json`.
 */
export interface ManagedPluginUserConfig {
  readonly managed: boolean
  readonly aliases: readonly string[]
  readonly manualTools: readonly string[]
}

/**
 * Persisted configuration file schema (`config.json`).
 */
export interface ToolManagerConfigData {
  readonly version: 1
  readonly subagentInheritParentActivations: boolean
  readonly plugins: Record<string, ManagedPluginUserConfig>
  readonly updatedAt: number
}

/**
 * Persisted tool ownership index cache (`index-cache.json`).
 */
export interface CachedPluginIndexEntry {
  readonly pluginId: string
  readonly moduleName: string
  readonly toolNames: readonly string[]
  readonly toolSummaries: Record<string, string>
  readonly indexedAt: number
  readonly source: 'observer' | 'probe' | 'contribution'
}

export interface ToolManagerIndexCacheData {
  readonly version: 1
  readonly entries: Record<string, CachedPluginIndexEntry>
  readonly updatedAt: number
}

/**
 * Persisted per-session activated managed plugins (`sessions.json`).
 */
export interface PersistedSessionActivation {
  readonly plugins: readonly string[]
  readonly updatedAt: number
}

export interface ToolManagerSessionsData {
  readonly version: 1
  readonly sessions: Record<string, PersistedSessionActivation>
  readonly updatedAt: number
}

/**
 * Rich view of a single eligible plugin entry sent to Settings UI.
 */
export interface ManagedPluginView {
  readonly pluginId: string
  readonly moduleName: string
  readonly displayName: string
  readonly localizedTitle?: LocalizedText
  readonly description: string
  readonly localizedDescription?: LocalizedText
  readonly icon?: string
  readonly enabled: boolean
  readonly fiberPhase: PluginFiberPhase
  readonly isBuiltin: boolean
  readonly managed: boolean
  readonly hasCollaborativeExtension: boolean
  readonly hasCustomRefMatcher: boolean
  readonly aliases: readonly string[]
  readonly contributedAliases: readonly string[]
  readonly customAliases: readonly string[]
  readonly manualTools: readonly string[]
  readonly tools: readonly ManagedToolInfo[]
  readonly toolCount: number
  readonly liveObserved: boolean
  readonly indexing: boolean
  readonly lastIndexedAt?: number
  readonly lastIndexError?: string
}

/**
 * Compact view returned for `@` completion candidates in the composer.
 */
export interface MentionCandidatePlugin {
  readonly pluginId: string
  readonly moduleName: string
  readonly displayName: string
  readonly description: string
  readonly aliases: readonly string[]
  readonly toolCount: number
  readonly hasCustomRefMatcher: boolean
  readonly enabled: boolean
}

/**
 * Full Settings UI snapshot returned by `/api/dsh-tool-manager` (`state.get`).
 */
export interface ToolManagerStateSnapshot {
  readonly subagentInheritParentActivations: boolean
  readonly plugins: readonly ManagedPluginView[]
  readonly stats: {
    readonly totalEligible: number
    readonly managedCount: number
    readonly managedToolsCount: number
    readonly activeSessionsCount: number
  }
  readonly updatedAt: number
}

/**
 * Result of re-indexing a single plugin via controlled reload.
 */
export interface ReindexPluginResult {
  readonly ok: boolean
  readonly pluginId: string
  readonly toolNames: readonly string[]
  readonly fallbackManual: boolean
  readonly message?: string
  readonly error?: string
  readonly snapshot: ToolManagerStateSnapshot
}

/**
 * Collaborative Extension Point contracts (FR-5).
 * Compatible with DSH's UserMessage & Agent without hard package coupling.
 */
export interface ContentBlockLike {
  readonly type: string
  readonly text?: string
  readonly [key: string]: unknown
}

export interface UserMessageLike {
  readonly id?: string
  readonly role?: 'user' | string
  readonly content: readonly ContentBlockLike[] | string
  readonly source?: unknown
  readonly [key: string]: unknown
}

export interface SessionHeaderLike {
  readonly id?: string
  readonly parentSession?: string
  readonly origin?: 'subagent' | 'side' | 'rewind' | string
  readonly delegationDepth?: number
  readonly [key: string]: unknown
}

export interface SessionLike {
  readonly id: string
  readonly header?: SessionHeaderLike
}

export interface AgentLike {
  readonly id: string
  readonly session?: SessionLike
  readonly ctx: {
    readonly tools?: {
      restrict(filter: { readonly allow?: readonly string[]; readonly deny?: readonly string[] }): () => void
    }
    get?(serviceName: string): any
    readonly [key: string]: unknown
  }
  readonly [key: string]: unknown
}

export type {
  ManagedPluginReferenceMatchInput, ManagedPluginContribution, RegistrationResult, ToolManagerService,
} from '../../protocol.d.ts'
