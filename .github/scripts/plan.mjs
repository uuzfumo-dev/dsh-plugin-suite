import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs'

const json = path => JSON.parse(readFileSync(path, 'utf8'))
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 << 20 })
const { release } = json('.github/plugins.json')
const plugins = readdirSync('plugins', { withFileTypes: true })
  .filter(d => d.isDirectory() && d.name.startsWith('dsh-')).map(d => d.name).sort()
assert(plugins.length && release.length && new Set(release).size === release.length)
for (const id of release) assert(plugins.includes(id), `Unknown release plugin: ${id}`)
const versions = new Map()
for (const id of plugins) {
  assert.match(id, /^dsh-[a-z0-9-]+$/)
  const dir = `plugins/${id}`
  const pkg = json(`${dir}/package.json`)
  assert.equal(pkg.name, id)
  assert.match(pkg.version, /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/)
  versions.set(id, pkg.version)
  if (release.includes(id)) assert(existsSync(`${dir}/LICENSE`) && pkg.license, `${id}: missing license`)
  if (existsSync(`${dir}/package-lock.json`)) {
    assert.equal(json(`${dir}/package-lock.json`).packages[''].version, pkg.version, `${id}: stale lockfile`)
  }
}

function changes() {
  const event = json(process.env.GITHUB_EVENT_PATH)
  const pr = event.pull_request
  const base = pr?.base.sha ?? event.before
  if (!base || /^0+$/.test(base)) return plugins
  assert.match(base, /^[a-f0-9]{40}$/)
  let paths
  try {
    paths = git('diff', '--name-only', '-z', '--no-renames', base, 'HEAD').split('\0').filter(Boolean)
  } catch {
    console.warn('::warning::Diff unavailable; running all checks')
    return plugins
  }
  for (const id of plugins) {
    const path = `plugins/${id}/package.json`
    if (!paths.includes(path) || !git('ls-tree', base, '--', path)) continue
    const old = JSON.parse(git('show', `${base}:${path}`)).version
    if (old === versions.get(id)) continue
    if (pr) assert(pr.labels.some(l => l.name === 'upstream-sync'), `${id}: version changed without upstream-sync`)
    else console.warn(`::warning::${id}: verify upstream version sync`)
  }
  const selected = new Set()
  for (const path of paths) {
    if (/^(README\.md|AGENTS\.md)$/.test(path)) continue
    const [root, id] = path.split('/')
    if (root !== 'plugins' || !plugins.includes(id)) return plugins
    selected.add(id)
  }
  return [...selected]
}

const packaging = process.argv[2] === 'package'
const allowed = packaging ? release : plugins
const input = process.env.PLUGINS?.trim() || 'all'
const selected = !packaging && ['push', 'pull_request'].includes(process.env.GITHUB_EVENT_NAME)
  ? changes() : input === 'all' ? allowed : [...new Set(input.split(',').map(x => x.trim()))]
for (const id of selected) assert(allowed.includes(id), `Not allowed: ${id}`)
const result = JSON.stringify(selected)
console.log(result)
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `plugins=${result}\n`)
