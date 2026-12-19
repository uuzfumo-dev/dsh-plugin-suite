/**
 * Bilingual UI copy (Chinese & English) for `dsh-tool-manager`.
 */

export const TOOL_MANAGER_LOCALE_NAMESPACE = 'dsh-tool-manager'

export const toolManagerMessages = {
  zh: {
    'settings.title': '插件工具管理器',
    'settings.subtitle': '将低频插件的 Agent 工具纳入按需托管：默认在模型上下文中隐藏以节省 Token，同时保持插件右侧栏、设置页与引用等非工具能力正常在线。',
    'settings.refresh': '刷新状态',
    'settings.policyTitle': '子 Agent 继承策略',
    'settings.subagentInheritLabel': '子 Agent（Subagent）继承父会话已激活插件',
    'settings.subagentInheritDesc': '默认关闭（新建子 Agent 独立保持隐藏，避免污染子 Agent 上下文）。开启后，新建子 Agent 将按创建时刻快照自动继承父会话已激活的受管插件。',
    'settings.statsManaged': '已托管 {count} 个插件',
    'settings.statsTools': '托管 {count} 个工具',
    'settings.statsSessions': '{count} 个活跃会话',
    'settings.searchPlaceholder': '搜索插件名称、包名、别名或工具名…',
    'settings.filterRecommended': '外部与已托管',
    'settings.filterManaged': '仅已托管',
    'settings.filterAll': '全部可托管',
    'settings.emptyList': '没有符合筛选条件的插件。',
    'settings.managedBadge': '已托管',
    'settings.enabled': '已启用',
    'settings.disabled': '已禁用',
    'settings.failed': '异常',
    'settings.collabBadge': '支持自定义引用联动',
    'settings.basicBadge': '仅 @ 与搜索',
    'settings.indexing': '正在索引工具…',
    'settings.toolsCount': '{count} 个工具',
    'settings.noToolsYet': '暂未识别到工具',
    'settings.expandTools': '展开工具列表',
    'settings.collapseTools': '收起工具列表',
    'settings.reindex': '重新索引工具',
    'settings.editAliases': '@ 别名',
    'settings.manualTools': '手动补充工具名',
    'settings.aliasesLabel': '自定义 @ 别名（逗号或空格分隔）',
    'settings.aliasesPlaceholder': '例如：Gmail, 邮箱',
    'settings.contributedAliasesHint': '插件自带别名：{aliases}',
    'settings.saveAliases': '保存别名',
    'settings.manualToolsLabel': '手动补充/兜底工具名（逗号或换行分隔）',
    'settings.manualToolsPlaceholder': '例如：gmail_search, gmail_send_message',
    'settings.manualToolsHint': '当存量插件不支持热重载探测时，可在此手动填写其工具名以启用隐藏与按需激活。',
    'settings.saveManualTools': '保存工具名',
    'settings.cancel': '取消',
    'settings.source.live': '实时观测',
    'settings.source.contribution': '协作声明',
    'settings.source.cache': '缓存',
    'settings.source.manual': '手动',
    'settings.noticeSaved': '设置已保存',
    'settings.noticeReindexed': '已完成「{name}」工具索引，共识别 {count} 个工具。',
    'settings.noticeReindexFallback': '「{name}」热重载探测失败，已保留现有记录；请使用「手动补充工具名」兜底。',
    'settings.scopeBoundaryTitle': '作用域边界说明',
    'settings.scopeBoundaryBody': '插件工具管理器基于 DSH 的 agent.ctx.tools.restrict() 实现隐藏，完整覆盖所有通过全局 ctx.tools.register() / ctx.tools.include() 注册的工具（包括 Native 与 PTC 模式）。若个别插件绕过全局层直接向单个 agent.ctx 自身层注册工具，按 DSH 作用域规则不在隐藏范围内。所有激活后的工具均由模型按真实工具名直走宿主 ctx.tools.execute() 分发，无代理调用路径。',
    'mention.section': '托管插件',
    'mention.toolsSuffix': '{count} 个工具',
    'mention.customRefTag': '支持自定义引用',
  },
  en: {
    'settings.title': 'Plugin Tool Manager',
    'settings.subtitle': 'Manage low-frequency plugins\' Agent tools on demand: hide them from model context by default to save tokens while keeping sidebars, settings, and non-tool features alive.',
    'settings.refresh': 'Refresh',
    'settings.policyTitle': 'Subagent Inheritance Policy',
    'settings.subagentInheritLabel': 'Subagents inherit parent session\'s activated plugins',
    'settings.subagentInheritDesc': 'Off by default (new subagents keep managed plugins hidden to avoid context bloat). When enabled, new subagents inherit a snapshot of the parent session\'s currently activated plugins at creation time.',
    'settings.statsManaged': '{count} managed',
    'settings.statsTools': '{count} tools managed',
    'settings.statsSessions': '{count} active sessions',
    'settings.searchPlaceholder': 'Filter by plugin name, package, alias, or tool name…',
    'settings.filterRecommended': 'External & Managed',
    'settings.filterManaged': 'Managed Only',
    'settings.filterAll': 'All Eligible',
    'settings.emptyList': 'No matching plugins found.',
    'settings.managedBadge': 'Managed',
    'settings.enabled': 'Enabled',
    'settings.disabled': 'Disabled',
    'settings.failed': 'Failed',
    'settings.collabBadge': 'Custom reference sync',
    'settings.basicBadge': '@ & search only',
    'settings.indexing': 'Indexing tools…',
    'settings.toolsCount': '{count} tools',
    'settings.noToolsYet': 'No tools detected yet',
    'settings.expandTools': 'Show tools',
    'settings.collapseTools': 'Hide tools',
    'settings.reindex': 'Re-index tools',
    'settings.editAliases': '@ Aliases',
    'settings.manualTools': 'Manual tools (fallback)',
    'settings.aliasesLabel': 'Custom @ aliases (comma or space separated)',
    'settings.aliasesPlaceholder': 'e.g. Gmail, mail',
    'settings.contributedAliasesHint': 'Plugin defaults: {aliases}',
    'settings.saveAliases': 'Save aliases',
    'settings.manualToolsLabel': 'Manual / fallback tool names (comma or newline separated)',
    'settings.manualToolsPlaceholder': 'e.g. gmail_search, gmail_send_message',
    'settings.manualToolsHint': 'Fallback when an existing plugin does not support controlled hot-reload probing.',
    'settings.saveManualTools': 'Save tools',
    'settings.cancel': 'Cancel',
    'settings.source.live': 'live',
    'settings.source.contribution': 'collab',
    'settings.source.cache': 'cached',
    'settings.source.manual': 'manual',
    'settings.noticeSaved': 'Settings saved',
    'settings.noticeReindexed': 'Indexed "{name}": {count} tool(s) detected.',
    'settings.noticeReindexFallback': 'Controlled reload probe failed for "{name}". Existing records were kept; use Manual tools as fallback.',
    'settings.scopeBoundaryTitle': 'DSH Scope Boundary Notice',
    'settings.scopeBoundaryBody': 'Tool hiding uses DSH agent.ctx.tools.restrict(), covering all inherited tools registered via ctx.tools.register() / ctx.tools.include() under both Native and PTC roots. Tools registered directly on an individual agent.ctx own layer are outside DSH\'s restrict scope. Once activated, tools run directly through host ctx.tools.execute() with zero proxy invocation.',
    'mention.section': 'Managed Plugins',
    'mention.toolsSuffix': '{count} tools',
    'mention.customRefTag': 'custom refs',
  },
} as const

export type ToolManagerLocaleKey = keyof typeof toolManagerMessages.zh

export function formatMessage(template: string, params?: Record<string, string | number>): string {
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (_m, k: string) => (k in params ? String(params[k]) : `{${k}}`))
}

export function pickLocale(lang?: string): 'zh' | 'en' {
  if (!lang) return 'zh'
  return lang.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

export function createTranslator(lang?: string): (key: ToolManagerLocaleKey, params?: Record<string, string | number>) => string {
  const dict = toolManagerMessages[pickLocale(lang)]
  return (key, params) => formatMessage(dict[key] ?? toolManagerMessages.en[key] ?? key, params)
}
