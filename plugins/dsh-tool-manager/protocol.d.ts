/** Type-only contract. Consumers can use `import type` without a runtime dependency. */
export interface ManagedPluginReferenceMatchInput {
  readonly text: string
}

export interface ContributionV1 {
  readonly protocolVersion: 1
  readonly displayName?: string
  readonly aliases?: readonly string[]
  readonly description?: string
  /** Supplemental hints, not proof of ownership. */
  readonly toolNames?: readonly string[]
  /** Pure, fast, synchronous, no I/O. Only literal true activates the entry. */
  readonly matchMessage?: (input: ManagedPluginReferenceMatchInput) => boolean
}

export type ManagedPluginContribution = ContributionV1 | (Omit<ContributionV1, 'protocolVersion'> & {
  readonly protocolVersion?: undefined
  /** @deprecated Legacy assertion only. Must match the actual caller entry ID. */
  readonly pluginId?: string
})

export type RegistrationResult =
  | { readonly ok: true; readonly entryId: string; readonly dispose: () => void }
  | { readonly ok: false; readonly code: 'unsupported-version' | 'unknown-caller' | 'identity-mismatch' | 'invalid-contribution' | 'inactive-context' }

export interface ToolManagerService {
  readonly protocolVersion: 1
  readonly capabilities: readonly string[]
  /** Compatible API; rejections log a warning and return a no-op disposer. */
  registerContribution(contribution: ManagedPluginContribution): () => void
  tryRegisterContribution(contribution: ManagedPluginContribution): RegistrationResult
}
