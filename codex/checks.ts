import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import filePromises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import './shared-loader.ts'

const { addLog, observeRuns } = await import('./monitor.ts')
const { openStore } = await import('./store.ts')
const { newRun } = await import('../hooks/runs.ts')
const entry = fileURLToPath(new URL('./main.ts', import.meta.url))

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'test-monitor-codex-'))
  const data = join(cwd, 'data')
  const store = openStore(data)
  t.after(() => { store.close(); rmSync(cwd, { recursive: true, force: true }) })
  function hook(event: string, command = 'pytest -q', more: Record<string, unknown> = {}) {
    const result = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', entry, 'hook'], {
      input: JSON.stringify({
        hook_event_name: event, tool_name: 'Bash', tool_use_id: 'call_1', session_id: 'chat_1', turn_id: 'turn_1',
        cwd, tool_input: { command }, ...more,
      }),
      encoding: 'utf8',
      env: { ...process.env, TEST_MONITOR_DATA_DIR: data },
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, '', 'monitoring hooks do not inject context or approval decisions')
  }
  return { cwd, store, hook }
}

test('ignores non-test commands and records a passing Codex hook result', t => {
  const { hook, store } = fixture(t)
  hook('PreToolUse', 'cat pytest.log')
  hook('PreToolUse', 'grep -n -E "test|pytest|lint" AGENTS.md | head -80; ls')
  assert.deepEqual(store.list(), [])
  hook('PreToolUse')
  assert.equal(store.list()[0]?.outcome, 'running')
  hook('PostToolUse', 'pytest -q', { tool_response: 'tests/test_math.py .. [100%]\n2 passed in 0.04s' })
  const [run] = store.list()
  assert.equal(run?.outcome, 'passed')
  assert.equal(run?.counts.passed, 2)
})

test('the adapter classifies stale runs and follows a manual log while it is growing', async t => {
  const { cwd, store } = fixture(t)
  const now = Date.now()
  store.start({
    ...newRun('expired', 'Expired', now - 24 * 3600_000 - 1000),
    workspace: cwd, outcome: 'running',
  })
  store.expire(now)
  assert.equal(store.get('expired')?.summary, 'No completion was received')
  const path = join(cwd, 'pytest.log')
  writeFileSync(path, '')
  const manual = addLog(store, path, cwd, now)
  const observe = observeRuns(store)
  assert.equal((await observe(cwd, now + 1000))[0]?.outcome, 'running')
  writeFileSync(path, 'test_math.py . [50%]\n')
  const partial = (await observe(cwd, now + 3000))[0]
  assert.equal(partial?.counts.passed, 1)
  assert.equal(partial?.outcome, 'running')
  assert.ok(((await observe(cwd, now + 6000))[0]?.samples.length ?? 0) >= 2)
  rmSync(path)
  assert.equal((await observe(cwd, now + 7 * 60_000))[0]?.outcome, 'incomplete')
  assert.equal(store.get(manual.id)?.outputMissing, true)
})

test('a log that becomes unreadable after stat stays pending and recovers', async t => {
  const { cwd, store } = fixture(t)
  const path = join(cwd, 'pytest.log')
  writeFileSync(path, '5 passed in 0.08s\n')
  const run = addLog(store, path, cwd)
  const observe = observeRuns(store)
  const open = filePromises.open
  const denied = t.mock.method(filePromises, 'open', async (...args: Parameters<typeof open>) => {
    if (args[0] === path) throw new Error('Log moved before open')
    return open(...args)
  })
  syncBuiltinESMExports()
  try {
    const waiting = (await observe(cwd))[0]
    assert.equal(waiting?.outcome, 'running')
    assert.equal(waiting?.counts.passed, 0)
  } finally {
    denied.mock.restore()
    syncBuiltinESMExports()
  }
  const completed = (await observe(cwd))[0]
  assert.equal(completed?.id, run.id)
  assert.equal(completed?.outcome, 'passed')
  assert.equal(completed?.counts.passed, 5)
})

test('Codex data paths resolve hook configuration, an installed cache and a home directory', t => {
  const { cwd } = fixture(t)
  const source = fileURLToPath(new URL('./store.ts', import.meta.url))
  const environment = { ...process.env }
  delete environment.TEST_MONITOR_DATA_DIR
  delete environment.PLUGIN_DATA
  delete environment.CODEX_HOME
  const runStore = (file: string, options: NodeJS.ProcessEnv) => {
    const method = `import { openStore } from ${JSON.stringify(pathToFileURL(file).href)}; openStore().close()`
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', method], {
      env: options, cwd, encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
  }
  const configured = join(cwd, 'configured')
  runStore(source, { ...environment, PLUGIN_DATA: configured })
  assert.equal(existsSync(join(configured, 'runs.sqlite3')), true)
  const cached = join(cwd, 'plugins', 'cache', 'marketplace', 'test-monitor', '1.0.3', 'codex')
  mkdirSync(cached, { recursive: true })
  const cachedFile = join(cached, 'store.ts')
  copyFileSync(source, cachedFile)
  runStore(cachedFile, environment)
  assert.equal(existsSync(join(cwd, 'plugins', 'data', 'test-monitor-marketplace', 'runs.sqlite3')), true)
  const preload = join(cwd, 'fixture-home.mjs')
  writeFileSync(preload, `import os from 'node:os'; import { syncBuiltinESMExports } from 'node:module';
    os.homedir = () => ${JSON.stringify(cwd)}; syncBuiltinESMExports();`)
  runStore(source, { ...environment, NODE_OPTIONS: `${environment.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload)}`.trim() })
  assert.equal(existsSync(join(cwd, '.codex', 'plugins', 'data', 'test-monitor-test-monitor', 'runs.sqlite3')), true)
})

test('a Codex rerun records a verified fix once', t => {
  const { hook, store } = fixture(t)
  const original = 'git status --short; pytest -q'
  const report = 'FAILED tests/test_math.py::test_add\n1 failed, 1 passed in 0.06s'
  hook('PostToolUse', original, { tool_response: report })
  hook('PostToolUse', 'pytest -q | tail -20', {
    tool_use_id: 'call_2', tool_response: '2 passed in 0.04s',
  })
  hook('PostToolUse', 'pytest -q', { tool_use_id: 'call_3', tool_response: '2 passed in 0.04s' })
  const [unchanged, repaired, failed] = store.list()
  assert.equal(unchanged?.fixedCount, undefined)
  assert.equal(repaired?.outcome, 'passed')
  assert.equal(repaired?.fixedCount, 1)
  assert.equal(failed?.outcome, 'failed')
})

test('buffered commands share the suite duration across pytest display flags', t => {
  const { hook, store } = fixture(t)
  const seed = 'python -m pytest -q -rfE -p no:cacheprovider tests'
  hook('PreToolUse', seed)
  hook('PostToolUse', seed, { tool_response: '1 passed in 0.02s' })
  hook('PreToolUse', 'pytest tests 2>&1 | tail -20', { tool_use_id: 'call_2' })
  const running = store.list().find(run => run.outcome === 'running')
  assert.equal(running?.bufferedBy, '| tail -20')
  assert.ok((running?.expectedDurationMs ?? 0) > 0)
  assert.equal(running?.path, undefined)
})

test('missing output stays incomplete, while a command error is failed', t => {
  const { hook, store } = fixture(t)
  hook('PostToolUse', 'pytest -q', { tool_response: 'Wall time: 0.02 seconds\nProcess exited with code 0\nOutput:\n' })
  hook('PostToolUse', 'npm test', { tool_use_id: 'call_2', tool_response: { stdout: 'missing package', exit_code: 1 } })
  const runs = store.list()
  assert.equal(runs.find(run => run.command === 'pytest -q')?.outcome, 'incomplete')
  assert.equal(runs.find(run => run.command === 'npm test')?.outcome, 'failed')
})

test('redirects expand assignments, with a neutral result when neither output source reports counts', t => {
  const { cwd, hook, store } = fixture(t)
  const command = 'LOG="test results.log"; pytest > "$LOG"'
  hook('PreToolUse', command)
  assert.equal(store.list()[0]?.path, join(cwd, 'test results.log'))
  hook('PostToolUse', command, { tool_response: { exit_code: 1, stdout: '' } })
  assert.equal(store.list()[0]?.outcome, 'incomplete')
  assert.equal(store.list()[0]?.outputMissing, true)
  const fallback = 'pytest | tee "${OUT:-x.log}"'
  hook('PostToolUse', fallback, { tool_use_id: 'call_2', tool_response: '1 passed in 0.02s' })
  const recovered = store.list().find(run => run.command === fallback)
  assert.equal(recovered?.outcome, 'passed')
  assert.equal(recovered?.logUnavailable, true)
  assert.equal(recovered?.path, undefined)
})

test('watches new appended output and reconciles a later polling turn', async t => {
  const { cwd, hook, store } = fixture(t)
  const log = join(cwd, 'run.log')
  writeFileSync(log, '90 passed in 4.00s\n')
  const command = 'pytest -q >> run.log'
  hook('PreToolUse', command)
  const observe = observeRuns(store)
  assert.equal((await observe())[0]?.counts.passed, 0)
  appendFileSync(log, 'tests/test_math.py ..F [75%]\n')
  const [live] = await observe()
  assert.equal(live?.outcome, 'running')
  assert.equal(live?.counts.failed, 1)
  appendFileSync(log, 'FAILED tests/test_math.py::test_sum - expected 4\n1 failed, 3 passed in 0.21s\n')
  hook('PostToolUse', command, { turn_id: 'later_poll', tool_response: '' })
  const [final] = await observe()
  assert.equal(final?.turnId, 'turn_1')
  assert.equal(final?.outcome, 'failed')
  assert.equal(final?.counts.passed, 3)
  assert.equal(final?.failures[0]?.name, 'tests/test_math.py::test_sum')
})

test('tee append keeps the run open until its final result arrives', async t => {
  const { cwd, hook, store } = fixture(t)
  const log = join(cwd, 'run.log')
  writeFileSync(log, '90 passed in 4.00s\n')
  const command = 'pytest -q | tee -a run.log'
  hook('PreToolUse', command)
  appendFileSync(log, '2 passed in 0.02s\n')
  hook('PostToolUse', command, { tool_response: { output: '2 passed in 0.02s', session_id: 123 } })
  assert.equal((await observeRuns(store)())[0]?.outcome, 'running')
  hook('PostToolUse', command, { tool_response: '2 passed in 0.02s' })
  assert.equal(store.list()[0]?.counts.passed, 2)
  assert.equal(store.list()[0]?.outcome, 'passed')
})

test('an interruption only stops the matching chat and turn', t => {
  const { hook, store } = fixture(t)
  hook('PreToolUse')
  hook('PreToolUse', 'pytest -q', { session_id: 'chat_2' })
  hook('Interrupt')
  hook('PostToolUse', 'pytest -q', { session_id: 'chat_2', tool_response: '1 passed in 0.02s' })
  assert.deepEqual(Object.fromEntries(store.list().map(run => [run.sessionId, run.outcome])), { chat_1: 'interrupted', chat_2: 'passed' })
})

test('workspaces with identical commands have separate history', t => {
  const { cwd, hook, store } = fixture(t)
  const second = join(cwd, 'other')
  mkdirSync(second)
  hook('PostToolUse', 'pytest -q', { tool_response: '24 passed in 0.02s' })
  hook('PreToolUse', 'pytest -q', { cwd: second, tool_use_id: 'call_2' })
  assert.equal(store.list(second).length, 1)
  assert.equal(store.list(second)[0]?.expectedTotal, undefined)
  assert.equal(store.list(cwd)[0]?.counts.passed, 24)
})

test('manual following records a named log and its final summary', async t => {
  const { cwd, store } = fixture(t)
  assert.throws(() => addLog(store, cwd), /regular log file/)
  const log = join(cwd, 'manual.log')
  writeFileSync(log, '=================== test session starts ===================\n')
  addLog(store, log, cwd)
  const observe = observeRuns(store)
  assert.equal((await observe())[0]?.outcome, 'running')
  appendFileSync(log, '================== 1 passed in 0.02s =====================\n')
  assert.equal((await observe())[0]?.outcome, 'passed')
  assert.equal(store.list()[0]?.counts.passed, 1)
})

test('partial successful output cannot fix a test even when the shell exits zero', t => {
  const { hook, store } = fixture(t)
  hook('PostToolUse', 'pytest', { tool_response: 'FAILED tests/test_math.py::test_add\n1 failed in 0.1s' })
  hook('PostToolUse', 'pytest', { tool_use_id: 'partial', tool_response: {
    exit_code: 0, stdout: 'tests/test_math.py::test_add PASSED [ 10% ]',
  } })
  const partial = store.list()[0]!
  assert.equal(partial.outcome, 'incomplete')
  assert.equal(partial.fixedCount, undefined)
})

test('parallel sessions expose distinct log and pending output phases', async t => {
  const { cwd, hook, store } = fixture(t)
  const command = 'npm run build && pytest'
  hook('PreToolUse', command)
  hook('PostToolUse', command, { tool_response: { output: 'Building assets', session_id: 42 } })
  hook('PreToolUse', 'pytest > second.log', { session_id: 'chat_2' })
  writeFileSync(join(cwd, 'second.log'), 'collecting ...\n')
  const runs = await observeRuns(store)()
  assert.deepEqual(Object.fromEntries(runs.map(r => [r.sessionId, r.activity])), {
    chat_1: 'Building', chat_2: 'Discovering tests',
  })
  assert.ok(runs.every(r => r.outcome === 'running'))
})

test('Codex archives on destination submission, expires drafts and prevents replay after restore', t => {
  const { hook, store } = fixture(t)
  hook('PostToolUse', 'pytest', { tool_response: 'FAILED tests/test_math.py::test_add\n1 failed in 0.1s' })
  const run = store.list()[0]!
  const names = [run.failures[0]!.name]
  const ref = store.handoff(run.id, names, Date.now())
  const prompt = 'Test Monitor handoff: ' + ref
  hook('UserPromptSubmit', '', { prompt })
  assert.equal(store.archived().length, 0)
  hook('UserPromptSubmit', '', { prompt, session_id: 'fix' })
  assert.equal(store.archived()[0]?.destination, 'fix')
  store.archive(run.id, names, true)
  hook('UserPromptSubmit', '', { prompt, session_id: 'other' })
  store.accept(store.handoff(run.id, names, 0), 'other', Date.now())
  assert.equal(store.archived().length, 0)
})
