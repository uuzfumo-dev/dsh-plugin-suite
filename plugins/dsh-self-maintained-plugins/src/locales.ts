export const LOCALE_NS = 'selfMaintainedPlugins'

export const zh = {
  groupTitle: '自维护插件',
  moveToSelfMaintained: '移至自维护',
  moveToInstalled: '移回已安装',
  moveToSelfMaintainedAria: '将「{name}」移至「自维护插件」分组',
  moveToInstalledAria: '将「{name}」移回「已安装插件」分组',
  emptySelfMaintained: '暂无自维护插件。点击插件右侧「移至自维护」按钮，或将插件卡片拖拽到此处。',
  emptyInstalled: '当前没有其他已安装插件。可点击下方插件的「移回已安装」按钮，或将插件卡片拖拽到此处。',
  selfMaintainedBadge: '自维护',
} as const

export const en: Record<keyof typeof zh, string> = {
  groupTitle: 'Self-Maintained Plugins',
  moveToSelfMaintained: 'Move to Self-Maintained',
  moveToInstalled: 'Move to Installed',
  moveToSelfMaintainedAria: 'Move "{name}" to Self-Maintained Plugins',
  moveToInstalledAria: 'Move "{name}" back to Installed Plugins',
  emptySelfMaintained: 'No self-maintained plugins yet. Click "Move to Self-Maintained" on any plugin card or drag a card here.',
  emptyInstalled: 'No other installed plugins here. Click "Move to Installed" below or drag a card back here.',
  selfMaintainedBadge: 'Self-Maintained',
}

export type LocaleKey = keyof typeof zh
export type LocaleMessages = Record<LocaleKey, string>

export function resolveMessages(language: string | undefined): LocaleMessages {
  if (typeof language === 'string' && language.toLowerCase().startsWith('en')) {
    return en
  }
  return zh
}

export function formatMessage(template: string, params?: Record<string, string>): string {
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (_, key: string) => params[key] ?? '')
}
