/**
 * Collaborative Extension Point Cordis Service (`ctx.toolManager`, FR-5).
 *
 * Uses Cordis's `Symbol.for('cordis.tracker')` protocol so `this.ctx` inside
 * `registerContribution()` is automatically shadowed to the calling plugin's Context.
 * That allows auto-identifying the caller plugin via `ctx.loader.locate(callerCtx.fiber)`
 * AND binding automatic cleanup to the caller's Cordis effect lifecycle.
 */
import { createContext, Script } from 'node:vm'
import { isPromise } from 'node:util/types'
import {
  TOOL_MANAGER_SERVICE_NAME,
  type ManagedPluginContribution,
  type ManagedPluginReferenceMatchInput,
  type RegistrationResult,
  type ToolManagerService,
} from '../shared/types.ts'
import { isReservedToolName } from './protected-plugins.ts'

export const CORDIS_TRACKER = Symbol.for('cordis.tracker')
const CAPABILITIES = Object.freeze(['metadata', 'toolHints', 'syncTextMatcher', 'registrationResult'])
export const MATCH_BUDGET_MS = 5
const MATCH_TIMEOUT_MS = 3
const MAX_FAILURES = 3
// A fixed trampoline keeps the plugin's original closure. Never compile user text or plugin source.
// V8 interrupts synchronous JS, not native blocking calls. This is not a security sandbox.
const invokeMatcher = new Script('invoke()', { filename: 'tool-manager-match.js' })

function invokeSync(match: NonNullable<ManagedPluginContribution['matchMessage']>, text: string) {
  try {
    const result: unknown = match(Object.freeze({ text }))
    if (typeof result === 'boolean') return result
    // A mistaken async callback must not leave a rejected Promise unhandled.
    if (isPromise(result)) Promise.prototype.then.call(result, undefined, () => {})
    return 'expected a synchronous boolean'
  } catch {
    // Do not inspect arbitrary thrown values or include message contents in logs.
    return 'threw an exception'
  }
}

export interface StoredContribution {
  readonly token: symbol
  /** Always the caller's loader entry ID, never a package name. */
  readonly pluginKey: string
  readonly displayName?: string
  readonly aliases: readonly string[]
  readonly description?: string
  readonly toolNames: readonly string[]
  readonly matchMessage?: (input: ManagedPluginReferenceMatchInput) => boolean
}

export interface ContributionRegistryOptions {
  readonly locateCaller: (callerCtx: any) => { entryId: string; moduleName?: string } | undefined
  readonly onChange: (pluginKey: string) => void
  readonly warn?: (message: string) => void
}

export class ContributionRegistry {
  private readonly locateCaller: (callerCtx: any) => { entryId: string; moduleName?: string } | undefined
  private readonly onChange: (pluginKey: string) => void
  private readonly warn: (message: string) => void
  private readonly records = new Map<symbol, StoredContribution>()
  private readonly matcherContext = createContext({ invoke: undefined })
  private readonly failures = new WeakMap<StoredContribution, number>()
  private closed = false

  constructor(options: ContributionRegistryOptions) {
    this.locateCaller = options.locateCaller
    this.onChange = options.onChange
    this.warn = options.warn ?? (() => {})
  }

  /**
   * Create the Cordis-traceable `ToolManagerService` object to register via `ctx.provide('toolManager', svc)`.
   */
  createCordisService(ownerCtx: any): ToolManagerService {
    const registry = this
    const serviceObj: ToolManagerService & { ctx: any } = {
      ctx: ownerCtx,
      protocolVersion: 1,
      capabilities: CAPABILITIES,
      tryRegisterContribution(this: { ctx?: any }, contribution: ManagedPluginContribution): RegistrationResult {
        return registry.tryRegister(this?.ctx, contribution)
      },
      registerContribution(this: { ctx?: any }, contribution: ManagedPluginContribution): () => void {
        const callerCtx = this?.ctx
        return registry.register(callerCtx, contribution)
      },
    }

    Object.defineProperty(serviceObj, CORDIS_TRACKER, {
      value: {
        associate: TOOL_MANAGER_SERVICE_NAME,
        property: 'ctx',
      },
      enumerable: false,
      configurable: true,
    })

    return serviceObj
  }

  register(callerCtx: any, contribution: ManagedPluginContribution): () => void {
    const result = this.tryRegister(callerCtx, contribution)
    if (result.ok) return result.dispose
    this.warn(`Ignored toolManager contribution: ${result.code}`)
    return () => {}
  }

  private tryRegister(callerCtx: any, contribution: ManagedPluginContribution): RegistrationResult {
    if (this.closed) return { ok: false, code: 'inactive-context' }
    const pluginKey = this.safeLocate(callerCtx)?.entryId
    if (!pluginKey) return { ok: false, code: 'unknown-caller' }
    try {
      return this.add(callerCtx, pluginKey, contribution)
    } catch {
      return { ok: false, code: 'invalid-contribution' }
    }
  }

  private add(callerCtx: any, pluginKey: string, contribution: ManagedPluginContribution): RegistrationResult {
    if (!contribution || typeof contribution !== 'object' || Array.isArray(contribution)) {
      return { ok: false, code: 'invalid-contribution' }
    }
    const version = contribution.protocolVersion
    if (version !== undefined && version !== 1) return { ok: false, code: 'unsupported-version' }
    if ('pluginId' in contribution && contribution.pluginId !== undefined &&
        (version !== undefined || contribution.pluginId !== pluginKey)) {
      return { ok: false, code: 'identity-mismatch' }
    }
    const { displayName, description, matchMessage } = contribution
    if ((matchMessage !== undefined && typeof matchMessage !== 'function') ||
        [displayName, description].some(v => v !== undefined && typeof v !== 'string') ||
        [contribution.aliases, contribution.toolNames].some(v => v !== undefined &&
          (!Array.isArray(v) || v.some(s => typeof s !== 'string')))) {
      return { ok: false, code: 'invalid-contribution' }
    }

    const aliases = Array.isArray(contribution.aliases)
      ? [...new Set(contribution.aliases.filter((a): a is string => typeof a === 'string' && a.trim() !== '').map(a => a.trim()))]
      : []
    const toolNames = Array.isArray(contribution.toolNames)
      ? [...new Set(contribution.toolNames.filter((t): t is string => typeof t === 'string' && !isReservedToolName(t)).map(t => t.trim()))]
      : []

    const token = Symbol(`contrib:${pluginKey}`)
    const record: StoredContribution = {
      token,
      pluginKey,
      displayName: displayName?.trim() || undefined,
      aliases,
      description: description?.trim() || undefined,
      toolNames,
      matchMessage,
    }

    let disposed = false
    const cleanup = () => {
      if (disposed) return
      disposed = true
      if (this.records.delete(token)) {
        this.safeNotify(pluginKey)
      }
    }

    // Establish ownership before publishing. A disposed fiber must not leak a registration.
    let dispose = cleanup
    if (typeof callerCtx?.effect === 'function') {
      try {
        const release = callerCtx.effect(() => cleanup, `dsh-tool-manager: contribution ${pluginKey}`)
        if (typeof release === 'function') dispose = release
      } catch {
        return { ok: false, code: 'inactive-context' }
      }
    }
    if (disposed || this.closed) return { ok: false, code: 'inactive-context' }
    this.records.set(token, record)
    this.safeNotify(pluginKey)
    return { ok: true, entryId: pluginKey, dispose }
  }

  getForPlugin(entryId: string): StoredContribution[] {
    const out: StoredContribution[] = []
    for (const rec of this.records.values()) {
      if (rec.pluginKey === entryId) out.push(rec)
    }
    return out
  }

  hasMatcher(contrib: StoredContribution): boolean {
    return !!contrib.matchMessage && (this.failures.get(contrib) ?? 0) < MAX_FAILURES
  }

  /**
   * Synchronously evaluates registered `matchMessage` hooks for a single plugin.
   * Any thrown exception is isolated and logged (FR-5.3).
   */
  matchMessageForPlugin(
    entryId: string,
    text: string,
    deadline: number,
  ): boolean {
    for (const contrib of this.getForPlugin(entryId)) {
      const match = contrib.matchMessage
      if (!match || !this.hasMatcher(contrib)) continue
      const remaining = Math.ceil(deadline - performance.now())
      if (remaining <= 0) return false
      let result: boolean | string
      this.matcherContext.invoke = () => invokeSync(match, text)
      try {
        result = invokeMatcher.runInContext(this.matcherContext, {
          timeout: Math.min(remaining, MATCH_TIMEOUT_MS), displayErrors: false,
        })
      } catch {
        result = 'timed out or was interrupted'
      } finally {
        this.matcherContext.invoke = undefined
      }
      if (typeof result === 'boolean') {
        this.failures.delete(contrib)
        if (result && this.records.has(contrib.token)) return true
      } else {
        const failures = (this.failures.get(contrib) ?? 0) + 1
        this.failures.set(contrib, failures)
        this.warn(`matchMessage for "${entryId}" ${result}${failures >= MAX_FAILURES ? '; disabled until re-registration' : ''}`)
      }
    }
    return false
  }

  clear(): void {
    this.closed = true
    this.records.clear()
  }

  private safeLocate(callerCtx: any): { entryId: string; moduleName?: string } | undefined {
    try {
      return this.locateCaller(callerCtx)
    } catch {
      return undefined
    }
  }

  private safeNotify(pluginKey: string): void {
    try {
      this.onChange(pluginKey)
    } catch (err) {
      this.warn(`Contribution change handler failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}
