/**
 * Read-only protection list of DSH kernel, infrastructure, root tool registry,
 * and self plugin entries that must never be managed/hidden by `dsh-tool-manager` (FR-1.1).
 */
import { META_TOOL_ENABLE, META_TOOL_SEARCH, PLUGIN_NAME } from '../shared/types.ts'

const PROTECTED_MODULE_NAMES = new Set<string>([
  // Self
  PLUGIN_NAME,

  // Core tools & root registries
  '@deepseek-ai/dsh-tools',
  'dsh-tools',
  '@deepseek-ai/dsh-tool-registry-native',
  'dsh-tool-registry-native',
  '@deepseek-ai/dsh-tool-registry-ptc',
  'dsh-tool-registry-ptc',
  '@deepseek-ai/dsh-tool-exec-host',
  'dsh-tool-exec-host',
  '@deepseek-ai/dsh-ptc-runtime',
  'dsh-ptc-runtime',

  // Core agent, loop, prompt, session & preset infrastructure
  '@deepseek-ai/dsh-agent',
  'dsh-agent',
  '@deepseek-ai/dsh-agent-loop',
  'dsh-agent-loop',
  '@deepseek-ai/dsh-system-prompt',
  'dsh-system-prompt',
  '@deepseek-ai/dsh-agent-preset',
  'dsh-agent-preset',
  '@deepseek-ai/dsh-agent-preset-registry',
  'dsh-agent-preset-registry',
  '@deepseek-ai/dsh-session',
  'dsh-session',
  '@deepseek-ai/dsh-user-approval',
  'dsh-user-approval',
  '@deepseek-ai/dsh-authorization',
  'dsh-authorization',
  '@deepseek-ai/dsh-sandbox-policy',
  'dsh-sandbox-policy',
  '@deepseek-ai/dsh-permission-presets',
  'dsh-permission-presets',

  // Cordis & DSH management/boot/transport infrastructure (aligned with dsh-official-bundles)
  '@deepseek-ai/cordis',
  '@deepseek-ai/cordis-plugin-loader',
  'cordis-plugin-loader',
  '@deepseek-ai/cordis-plugin-include',
  'cordis-plugin-include',
  '@deepseek-ai/cordis-plugin-group',
  'cordis-plugin-group',
  '@deepseek-ai/cordis-plugin-timer',
  'cordis-plugin-timer',
  '@deepseek-ai/dsh-plugin-manager',
  'dsh-plugin-manager',
  '@deepseek-ai/dsh-api-gateway',
  'dsh-api-gateway',
  '@deepseek-ai/dsh-host-webserver',
  'dsh-host-webserver',
  '@deepseek-ai/dsh-client-modules',
  'dsh-client-modules',
  '@deepseek-ai/dsh-client-ui-plugin-manager',
  'dsh-client-ui-plugin-manager',
  '@deepseek-ai/dsh-host-plugin-inventory',
  'dsh-host-plugin-inventory',
  '@deepseek-ai/dsh-typert-registry',
  'dsh-typert-registry',
  '@deepseek-ai/dsh-api-remotes',
  'dsh-api-remotes',
  '@deepseek-ai/dsh-api-remote-access',
  'dsh-api-remote-access',
  '@deepseek-ai/dsh-client-connection',
  'dsh-client-connection',
  '@deepseek-ai/dsh-host-frontend-static',
  'dsh-host-frontend-static',
  '@deepseek-ai/dsh-hmr',
  'dsh-hmr',
  '@deepseek-ai/dsh-app-boot',
  'dsh-app-boot',
  '@deepseek-ai/dsh-base',
  'dsh-base',
  '@deepseek-ai/dsh-web-app',
  'dsh-web-app',
  '@deepseek-ai/dsh-desktop-host',
  'dsh-desktop-host',
  '@deepseek-ai/dsh-headless',
  'dsh-headless',
  '@deepseek-ai/dsh-sdk-app',
  '@deepseek-ai/dsh-sdk-preset',
  '@deepseek-ai/dsh-acp-app',
  '@deepseek-ai/dsh-sdk-minimal',
])

const PROTECTED_ENTRY_IDS = new Set<string>([
  PLUGIN_NAME,
  'tools',
  'tool-registry-native',
  'tool-registry-ptc',
  'agent',
  'agent-loop',
  'system-prompt',
  'agent-preset-registry',
  'loader',
  'hmr',
  'webserver',
  'plugin-manager',
  'plugin-inventory',
])

const PROTECTED_MODULE_PREFIXES = [
  '@deepseek-ai/dsh-client-',
  '@deepseek-ai/dsh-host-',
  '@deepseek-ai/dsh-api-',
  '@deepseek-ai/cordis-',
] as const

const RESERVED_TOOL_NAMES = new Set<string>([
  'run_code',
  META_TOOL_SEARCH,
  META_TOOL_ENABLE,
])

export function isProtectedPlugin(
  entryId: string,
  moduleName: string,
  selfEntryId?: string,
): boolean {
  if (selfEntryId && entryId === selfEntryId) return true
  if (PROTECTED_ENTRY_IDS.has(entryId)) return true
  if (PROTECTED_MODULE_NAMES.has(moduleName)) return true
  for (const prefix of PROTECTED_MODULE_PREFIXES) {
    if (moduleName.startsWith(prefix)) return true
  }
  return false
}

export function isBuiltinModuleName(moduleName: string): boolean {
  return moduleName.startsWith('@deepseek-ai/')
}

export function isReservedToolName(toolName: string): boolean {
  const trimmed = toolName.trim()
  if (!trimmed) return true
  return RESERVED_TOOL_NAMES.has(trimmed)
}
