import { catalog, globals, helpFlag, versionFlag, version, type Flags } from '../src/catalog-spec.ts'

export interface Snapshot {
  version: string
  pages: Record<string, string>
  warnings: Record<string, string>
}

function section(page: string, heading: string): string[] {
  const lines = page.split('\n')
  const i = lines.indexOf(`${heading}:`)
  if (i < 0) return []
  const result: string[] = []
  for (const line of lines.slice(i + 1)) {
    if (!line.startsWith('  ')) break
    result.push(line.trim())
  }
  return result
}

export function children(page: string): string[] {
  return section(page, 'Available Commands').map(line => {
    const name = line.split(/\s+/)[0]
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name)) throw new Error(`Invalid command in help: ${name}`)
    return name
  })
}

function flags(page: string, heading: string): string[] {
  // Cobra separates the description from the declaration with at least two spaces.
  return section(page, heading).map(line => line.split(/\s{2,}/)[0]).sort()
}

function expectedFlags(flags: Flags): string[] {
  return Object.entries(flags).map(([name, { short, kind }]) =>
    `${short ? `-${short}, ` : ''}--${name}${kind === 'bool' ? '' : ` ${kind}`}`
  ).sort()
}

/** Compare policy against a freshly captured or committed help tree, not just snapshot counts. */
export function differences(snapshot: Snapshot, saved?: Snapshot): string[] {
  const issues: string[] = []
  const compare = (what: string, expected: string[], found: string[]) => {
    if (JSON.stringify(expected) !== JSON.stringify(found)) {
      issues.push(`${what}: expected [${expected.join('; ')}], found [${found.join('; ')}]`)
    }
  }
  compare('version', [version], [snapshot.version])
  const names = ['', ...Object.keys(catalog)]
  compare('commands', [...names].sort(), Object.keys(snapshot.pages).sort())
  for (const name of names) {
    const page = snapshot.pages[name]
    const label = name || 'bdpan'
    if (!page) { issues.push(`${label}: missing help`); continue }
    const spec = catalog[name]
    const parts = name ? name.split(' ') : []
    const subs = names.filter(key => key && key.startsWith(name ? `${name} ` : '') && key.split(' ').length === parts.length + 1)
      .map(key => key.split(' ').at(-1)!).sort()
    compare(`${label} children`, subs, children(page).sort())
    compare(`${label} aliases`, [], section(page, 'Aliases'))
    const usage: string[] = []
    if (!subs.length || name === 'transfer' || name === 'update') {
      usage.push(['bdpan', name, spec.signature, name === 'completion bash' ? '' : '[flags]'].filter(Boolean).join(' '))
    }
    if (subs.length) usage.push(['bdpan', name, '[command]'].filter(Boolean).join(' '))
    compare(`${label} usage`, usage, section(page, 'Usage'))
    const local = name ? spec.flags : { ...globals, version: versionFlag }
    compare(`${label} flags`, expectedFlags({ ...local, help: helpFlag }), flags(page, 'Flags'))
    compare(`${label} inherited`, expectedFlags(name ? { ...globals, ...spec.inherited } : {}), flags(page, 'Global Flags'))
  }
  if (saved) {
    compare('saved version', [saved.version], [snapshot.version])
    for (const field of ['pages', 'warnings'] as const) {
      for (const name of new Set([...Object.keys(saved[field]), ...Object.keys(snapshot[field])])) {
        const before = saved[field][name], after = snapshot[field][name]
        if (before === after) continue
        const oldLines = before?.split('\n') ?? [], newLines = after?.split('\n') ?? []
        let i = 0
        while (i < oldLines.length && oldLines[i] === newLines[i]) i++
        issues.push(`${name || 'bdpan'} ${field}:${i + 1}: ${oldLines[i] ?? '(missing)'} → ${newLines[i] ?? '(missing)'}`)
      }
    }
  }
  return issues
}
