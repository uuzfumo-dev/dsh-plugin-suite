#!/usr/bin/env node
/**
 * Real local zero-GPU example experiment runner for PRD Path A (Section 7A).
 *
 * Runs with two parameters (`--period 16|32`), three seeds (`--seed 11|22|33`),
 * reads an input dataset JSON file, reports progress on stdout, writes both
 * the metric JSON file AND an effective-config receipt JSON so the Workbench
 * can verify actual in-program parameters against the approved frozen snapshot.
 *
 * Supports fault-injection flags for verification testing (T06):
 *   --simulate-oom            Emit CUDA OOM stderr & exit 137
 *   --simulate-transient-io   Emit transient I/O error on attempt 1 (uses marker file)
 *   --simulate-delay-ms <ms>  Sleep cleanly while remaining interruptible on SIGTERM
 *   --omit-effective-config   Skip writing effective config (tests "程序内未核实")
 *   --tamper-effective-period <n>  Report different effective period (tests config mismatch)
 */
import fs from 'node:fs'
import path from 'node:path'

function parseArgs(argv) {
  const map = {}
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (!token.startsWith('--')) continue
    const key = token.slice(2)
    const next = argv[i + 1]
    if (next !== undefined && !next.startsWith('--')) {
      map[key] = next
      i++
    } else {
      map[key] = true
    }
  }
  return map
}

const args = parseArgs(process.argv.slice(2))
const group = String(args.group ?? 'A')
const period = Number(args.period ?? (group === 'B' ? 32 : 16))
const seed = Number(args.seed ?? 11)
const horizon = Number(args.horizon ?? 512)
const batchSize = Number(args['batch-size'] ?? 32)
const datasetPath = args.dataset ? String(args.dataset) : null
const outputPath = args.output ? String(args.output) : path.resolve(process.cwd(), `${group}_seed-${seed}.metrics.json`)
const effectiveConfigPath = args['effective-config'] ? String(args['effective-config']) : null
const delayMs = Number(args['simulate-delay-ms'] ?? 80)

let interrupted = false
process.on('SIGTERM', () => {
  interrupted = true
  console.error(`[memory-recall-sim] Received SIGTERM for group=${group} seed=${seed}, exiting cleanly.`)
  process.exit(143)
})
process.on('SIGINT', () => {
  interrupted = true
  process.exit(130)
})

async function sleep(ms) {
  if (ms <= 0) return
  await new Promise(resolve => setTimeout(resolve, ms))
}

async function main() {
  console.log(JSON.stringify({
    stage: 'init',
    group,
    period,
    seed,
    horizon,
    batch_size: batchSize,
    message: `Starting slow-memory recall simulation (period=${period}, seed=${seed})`,
  }))

  let dataset = null
  if (datasetPath && fs.existsSync(datasetPath)) {
    dataset = JSON.parse(fs.readFileSync(datasetPath, 'utf8'))
  }

  if (args['simulate-oom']) {
    await sleep(Math.min(delayMs, 60))
    console.error('RuntimeError: CUDA out of memory. Tried to allocate 2.00 GiB (GPU 0; batch_size=32)')
    process.exit(137)
  }

  if (args['simulate-transient-io']) {
    const marker = `${outputPath}.transient-once`
    if (!fs.existsSync(marker)) {
      fs.mkdirSync(path.dirname(marker), { recursive: true })
      fs.writeFileSync(marker, '1', 'utf8')
      console.error('EAGAIN: transient temporary read failure while loading dataset shard')
      process.exit(75)
    }
  }

  // Simulate two lightweight CPU steps
  await sleep(Math.floor(delayMs / 2))
  if (interrupted) return
  console.log(JSON.stringify({ stage: 'train', progress: 0.5, group, seed }))

  await sleep(Math.ceil(delayMs / 2))
  if (interrupted) return

  // Deterministic lookup aligned with PRD Path A table when using canonical seeds 11/22/33,
  // or deterministic pseudo-random calculation for additional seeds (e.g. 44, 55).
  const canonicalKey = `${period}:${seed}`
  const canonicalRecall = dataset?.canonicalRecall?.[canonicalKey]
  let recall512
  if (typeof canonicalRecall === 'number') {
    recall512 = canonicalRecall
  } else {
    // Deterministic seeded score around 71-75%
    const hash = Math.abs(Math.sin(seed * 12.9898 + period * 78.233) * 43758.5453) % 1
    const base = period === 32 ? 73.5 : 71.5
    recall512 = Math.round((base + (hash - 0.5) * 4) * 10) / 10
  }

  const updateOps = Math.round((horizon * 10) / period)
  const loss = Math.round((1.12 - recall512 / 100) * 1000) / 1000

  const effectiveParams = {
    group,
    seed,
    update_period: args['tamper-effective-period'] !== undefined
      ? Number(args['tamper-effective-period'])
      : period,
    recall_horizon: horizon,
    batch_size: batchSize,
    eval_samples: dataset?.eval_samples ?? 1000,
    dataset: dataset?.name ?? 'delayed-recall-512-v1',
  }

  fs.mkdirSync(path.dirname(outputPath), { recursive: true })
  const payload = {
    group,
    seed,
    metrics: {
      recall_512: recall512,
      update_ops: updateOps,
      loss,
    },
    ...(args['omit-effective-config'] ? {} : { effective_params: effectiveParams }),
    generated_at: new Date().toISOString(),
  }
  fs.writeFileSync(outputPath, JSON.stringify(payload, null, 2), 'utf8')

  if (effectiveConfigPath && !args['omit-effective-config']) {
    fs.mkdirSync(path.dirname(effectiveConfigPath), { recursive: true })
    fs.writeFileSync(effectiveConfigPath, JSON.stringify(effectiveParams, null, 2), 'utf8')
  }

  console.log(JSON.stringify({
    stage: 'done',
    progress: 1,
    group,
    seed,
    recall_512: recall512,
    output: outputPath,
  }))
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err))
  process.exit(1)
})
