import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { children, differences, type Snapshot } from './catalog-check.ts'

const file = new URL('../src/help.json', import.meta.url)
const args = process.argv.slice(2)
if (args.length > 1 || args.length && args[0] !== '--write') throw new Error('Usage: tsx scripts/catalog.ts [--write]')

function probe(path: string[], option: '--help' | '--version') {
  const result = spawnSync('bdpan', ['--no-check-update', ...path, option], {
    shell: false, timeout: 10_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Failed to inspect bdpan ${path.join(' ')} ${option}`)
  return { page: result.stdout.replaceAll('\r\n', '\n'), warning: result.stderr.replaceAll('\r\n', '\n') }
}

const version = probe([], '--version').page.match(/^bdpan (\S+)/)?.[1]
if (!version) throw new Error('Unrecognized bdpan --version')
const snapshot: Snapshot = { version, pages: Object.create(null), warnings: Object.create(null) }
function walk(path: string[]) {
  const name = path.join(' ')
  if (Object.hasOwn(snapshot.pages, name) || path.length > 8 || Object.keys(snapshot.pages).length > 512) {
    throw new Error(`Unexpected command tree at ${name}`)
  }
  const { page, warning } = probe(path, '--help')
  snapshot.pages[name] = page
  if (warning) snapshot.warnings[name] = warning
  for (const child of children(page)) walk([...path, child])
}
walk([])

const write = args[0] === '--write'
const issues = differences(snapshot, write ? undefined : JSON.parse(readFileSync(file, 'utf8')))
if (issues.length) {
  console.error(`Unreviewed changes (snapshot not written):\n${issues.join('\n')}`)
  process.exitCode = 1
} else {
  if (write) writeFileSync(file, JSON.stringify(snapshot, null, 2) + '\n')
  const top = children(snapshot.pages['']).length
  console.log(`bdpan ${version}: ${top} top-level + ${Object.keys(snapshot.pages).length - top - 1} nested commands; usages, aliases, local and inherited flags OK; help ${write ? 'saved' : 'unchanged'}.`)
}
