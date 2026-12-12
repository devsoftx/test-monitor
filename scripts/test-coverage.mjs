import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import coverage from 'istanbul-lib-coverage'
import { createInstrumenter } from 'istanbul-lib-instrument'
import report from 'istanbul-lib-report'
import reports from 'istanbul-reports'

const root = fileURLToPath(new URL('../', import.meta.url))
const working = mkdtempSync(join(tmpdir(), 'test-monitor-coverage-'))
const marker = 'TEST_MONITOR_COVERAGE:'
const probe = '__test_monitor_coverage__'
const metrics = process.argv.includes('--strict') ? ['lines', 'statements', 'functions', 'branches'] : ['lines']
const codexTests = ['codex/checks.ts', 'codex/dashboard-checks.ts']
const archive = coverage.createCoverageMap()
const instrumenter = createInstrumenter({
  esModules: true,
  compact: false,
  coverageGlobalScope: 'globalThis',
  coverageGlobalScopeFunc: false,
  parserPlugins: ['typescript', 'jsx'],
})

// Test files import this wrapper only in the instrumented copy. The mod runs
// in its own realm, so collect its counters through the native tool test API.
const collector = `
import { test as nativeTest } from 'claude-code/testing'
export * from 'claude-code/testing'
export function test(name, body) {
  nativeTest(name, async ($, on) => {
    try { return await body($, on) }
    finally {
      const mod = await $.tool.call({ tool: 'Bash', command: '${probe}' })
      for (const counters of [globalThis.__coverage__, JSON.parse(mod.result.stdout)]) {
        for (const [path, file] of Object.entries(counters ?? {})) {
          for (const key of ['s', 'f', 'b']) {
            const hits = Object.entries(file[key]).filter(([, count]) =>
              Array.isArray(count) ? count.some(Boolean) : count > 0)
            // Keep writes smaller than a pipe buffer so concurrent test
            // processes cannot interleave the JSON records.
            for (let first = 0; first < hits.length; first += 64) {
              console.log('${marker}' + JSON.stringify([path, key, hits.slice(first, first + 64)]))
            }
          }
        }
      }
    }
  })
}
`

function instrument(file, text) {
  const path = join(root, file)
  const source = instrumenter.instrumentSync(text, path)
  archive.addFileCoverage(instrumenter.lastFileCoverage())
  if (file !== 'hooks/register.tsx') return source
  const register = 'export const register: Register = on => {'
  if (!source.includes(register)) throw new Error('Cannot install the coverage probe in register.tsx')
  // Claude's loader needs the atom() initializers to remain literal calls.
  return source.replace(/^const (\w+) = \((cov_\w+\(\)\.s\[\d+\]\+\+), (atom\([\s\S]*?\))\);$/gm, '$2;\nconst $1 = $3;')
    .replace(register, `${register}
    on('tool.call', { tool: 'Bash' }, (_$, event, next) =>
      event.tool === 'Bash' && event.command === '${probe}'
        ? { result: { stdout: JSON.stringify(globalThis.__coverage__ ?? {}), stderr: '' } }
        : next(event))
    `)
}

function copy(file) {
  const original = join(root, file)
  const target = join(working, file)
  mkdirSync(dirname(target), { recursive: true })
  if (/^hooks\/.*\.test\.tsx?$/.test(file)) {
    writeFileSync(target, readFileSync(original, 'utf8').replaceAll("'claude-code/testing'", "'./collect-coverage'"))
  } else if (/\.(?:tsx?|js)$/.test(file) && !/\.(?:d\.ts|test\.tsx?)$/.test(file) && !codexTests.includes(file)) {
    writeFileSync(target, instrument(file, readFileSync(original, 'utf8')))
  } else {
    cpSync(original, target)
  }
}

function addCounters(files) {
  for (const [name, { s, f, b }] of Object.entries(files)) {
    const file = archive.fileCoverageFor(name)
    for (const [id, hits] of Object.entries(s)) file.s[id] += hits
    for (const [id, hits] of Object.entries(f)) file.f[id] += hits
    for (const [id, hits] of Object.entries(b)) hits.forEach((count, i) => { file.b[id][i] += count })
  }
}

function addRecord([path, key, hits]) {
  const counts = archive.fileCoverageFor(path)[key]
  for (const [id, hit] of hits) {
    if (Array.isArray(hit)) hit.forEach((count, i) => { counts[id][i] += count })
    else counts[id] += hit
  }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: working, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, ...options })
  if (result.error) throw result.error
  for (const stream of ['stdout', 'stderr']) {
    for (const line of (result[stream] ?? '').split('\n')) {
      if (line.startsWith(marker)) addRecord(JSON.parse(line.slice(marker.length)))
      else if (line) process[stream].write(line + '\n')
    }
  }
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status ?? result.signal}`)
}

try {
  for (const file of ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json', 'types/index.d.ts', 'package.json']) copy(file)
  for (const directory of ['hooks', 'codex']) {
    for (const entry of readdirSync(join(root, directory), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const parent = entry.parentPath.slice(root.length)
      if (parent.split('/').includes('node_modules')) continue
      copy(join(parent, entry.name))
    }
  }
  symlinkSync(join(root, 'node_modules'), join(working, 'node_modules'), 'dir')
  writeFileSync(join(working, 'hooks/collect-coverage.ts'), collector)
  run('claude', ['plugin', 'test', working])

  const output = join(working, 'node-coverage')
  const preload = join(working, 'record-node-coverage.mjs')
  mkdirSync(output)
  writeFileSync(preload, `
    import { writeFileSync } from 'node:fs'
    import { join } from 'node:path'
    let sequence = 0
    function save(counters) {
      writeFileSync(join(${JSON.stringify(output)}, process.pid + '-' + sequence++ + '.json'), JSON.stringify(counters))
    }
    process.on('test-monitor:coverage', save)
    process.on('exit', () => {
      if (globalThis.__coverage__) save(globalThis.__coverage__)
    })
  `)
  run(process.execPath, ['--disable-warning=ExperimentalWarning', '--test', ...codexTests], {
    env: { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload)}`.trim() },
  })
  for (const file of readdirSync(output)) addCounters(JSON.parse(readFileSync(join(output, file), 'utf8')))

  const context = report.createContext({ dir: resolve(root, 'coverage'), coverageMap: archive })
  for (const format of ['text', 'json', 'lcovonly']) reports.create(format).execute(context)
  for (const path of archive.files()) {
    const summary = archive.fileCoverageFor(path).toSummary()
    if (metrics.some(metric => summary[metric].covered < summary[metric].total)) {
      process.exitCode = 1
    }
  }
  if (process.exitCode) process.stderr.write(`Coverage must reach 100% for ${metrics.join(', ')} in every source file.\n`)
} finally {
  rmSync(working, { recursive: true, force: true })
}
