import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const packaging = process.argv[2] === 'package'
const ids = packaging ? JSON.parse(process.env.SELECTED) : [process.env.PLUGIN]
const allowed = JSON.parse(readFileSync('.github/plugins.json')).release
const out = resolve('artifacts')
const manifest = []
if (packaging) {
  assert(ids.length > 0 && ids.every(id => allowed.includes(id)))
  mkdirSync(out)
}

for (const id of ids) {
  assert.match(id, /^dsh-[a-z0-9-]+$/)
  const cwd = `plugins/${id}`
  const pkg = JSON.parse(readFileSync(`${cwd}/package.json`))
  assert.equal(pkg.name, id)
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd, stdio: 'inherit' })
  const has = path => existsSync(`${cwd}/${path}`)
  const pm = has('pnpm-lock.yaml') ? 'pnpm' : 'npm'
  console.log(`::group::${id}`)
  if (pm === 'pnpm') run(pm, 'install', '--frozen-lockfile')
  else if (has('package-lock.json')) run(pm, 'ci', '--no-fund', '--no-audit')
  else if (pkg.dependencies || pkg.devDependencies) {
    // Without a lockfile, npm otherwise mixes incompatible DSH prereleases.
    const baseline = pkg.devDependencies?.['@deepseek-ai/dsh-compaction-basic']
    const peers = id === 'dsh-codex-oauth' && baseline
      ? ['dsh-atomic-write', 'dsh-llm'].map(name => `@deepseek-ai/${name}@${baseline}`) : []
    run(pm, 'install', '--no-save', '--no-package-lock', '--no-fund', '--no-audit', ...peers)
  }

  const scripts = pkg.scripts ?? {}
  if (scripts.check) run(pm, 'run', 'check')
  else {
    for (const task of ['typecheck', 'build', 'test']) {
      if (task === 'build' && scripts.test?.startsWith('npm run build &&')) continue
      if (scripts[task]) run(pm, 'run', task)
    }
    if (!scripts.test) {
      console.warn(`::warning::${id}: no tests; checking syntax only`)
      run('node', '--check', pkg.main ?? pkg.exports['.'])
    }
  }
  const options = packaging ? ['--pack-destination', out] : ['--dry-run']
  const [pack] = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json', ...options], { cwd }))
  const paths = new Set(pack.files.map(file => file.path))
  const entry = pkg.exports?.['.'] ?? pkg.main
  for (const file of [entry?.default ?? entry, pkg.dsh?.bundle?.patch, pkg.icon, pkg.exports?.['./icon'],
    pkg.exports?.['./client']?.default ?? pkg.exports?.['./client']].filter(Boolean)) {
    assert(paths.has(file.replace(/^\.\//, '')), `${id}: missing ${file} in package`)
  }
  assert(entry, `${id}: missing entry`)
  for (const path of paths) {
    assert(!/(^|\/)(\.env(?:\..*)?|\.npmrc|(?:credentials|tokens?|auth|client_secret.*)\.json|session-.*\.jsonl|.*\.(?:pem|key|db|sqlite3?|log|tgz))$/i.test(path), `Unsafe package file: ${path}`)
  }
  if (packaging) {
    assert(paths.has('LICENSE') && pack.filename === `${id}-${pkg.version}.tgz`)
    const sha256 = createHash('sha256').update(readFileSync(`${out}/${pack.filename}`)).digest('hex')
    manifest.push({ plugin: id, version: pkg.version, artifact: pack.filename, sha256 })
  }
  console.log('::endgroup::')
}
if (packaging) {
  const data = { commit: process.env.GITHUB_SHA, node: process.version, plugins: manifest }
  writeFileSync(`${out}/manifest.json`, JSON.stringify(data, null, 2) + '\n')
  writeFileSync(`${out}/SHA256SUMS`, manifest.map(p => `${p.sha256}  ${p.artifact}\n`).join(''))
}
