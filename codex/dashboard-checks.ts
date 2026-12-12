import assert from 'node:assert/strict'
import { fork, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { get as httpGet } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { JSDOM, VirtualConsole } from 'jsdom'
import './shared-loader.ts'
import type { CodexRun } from './store.ts'

const { serveDashboard, startDashboard } = await import('./dashboard.ts')
const { openStore } = await import('./store.ts')
const { newRun } = await import('../hooks/runs.ts')
const entry = fileURLToPath(new URL('./main.ts', import.meta.url))

test('dashboard serves the UI and validates log and fix requests', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'test-monitor-dashboard-'))
  const previous = process.env.TEST_MONITOR_DATA_DIR
  process.env.TEST_MONITOR_DATA_DIR = cwd
  t.after(() => {
    if (previous === undefined) delete process.env.TEST_MONITOR_DATA_DIR
    else process.env.TEST_MONITOR_DATA_DIR = previous
    rmSync(cwd, { recursive: true, force: true })
  })
  const now = Date.now()
  const failed: CodexRun = {
    ...newRun('failed', 'Test backend', now - 6000),
    command: 'pytest', framework: 'pytest', workspace: cwd, outcome: 'failed', isDone: true, isFailed: true,
    counts: { passed: 1, failed: 2, skipped: 0, errored: 0 },
    failures: [
      { name: 'test_writes', where: 'backend.py:10', message: 'permission denied' },
      { name: 'test_reads', message: 'x'.repeat(9000) },
    ],
    samples: [{ at: now - 6000, done: 0 }, { at: now - 5000, done: 1, passed: 1, failed: 0, skipped: 0 },
      { at: now, done: 3, passed: 1, failed: 2, skipped: 0 }],
  }
  const store = openStore()
  store.start(failed)
  store.close()
  const dashboard = await serveDashboard(cwd)
  t.after(dashboard.close)
  const url = new URL(dashboard.url)
  const headers = { Authorization: `Bearer ${url.hash.slice(1)}`, 'Content-Type': 'application/json' }
  const get = (path: string, options?: RequestInit) => fetch(new URL(path, url), options)
  const post = (path: string, body: unknown) => get(path, { method: 'POST', headers, body: JSON.stringify(body) })

  const page = await get('/')
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-security-policy')!, /script-src 'self'/)
  assert.match(await page.text(), /Test Monitor/)
  assert.equal((await get('/dashboard.js')).status, 200)
  assert.equal((await get('/api/runs')).status, 403)
  const forbiddenHost = await new Promise<number | undefined>((resolve, reject) => {
    httpGet(new URL('/api/runs', url), { headers: { ...headers, Host: 'other.invalid' } }, response => {
      response.resume()
      resolve(response.statusCode)
    }).on('error', reject)
  })
  assert.equal(forbiddenHost, 403)
  assert.equal((await get('/nope', { headers })).status, 404)

  const results = await Promise.all([get('/api/runs', { headers }), get('/api/runs', { headers })])
  for (const response of results) {
    const { runs } = await response.json()
    assert.equal(runs[0].label, 'Test backend')
    assert.match(runs[0].chart, /^data:image\/svg/)
    assert.equal(runs[0].summary, '2 failed, 1 passed')
  }
  assert.equal((await post('/api/follow', { path: ' ' })).status, 400)
  assert.equal((await post('/api/follow', { path: 'missing.log' })).status, 400)
  assert.equal((await post('/api/follow', { path: 'x'.repeat(9000) })).status, 400)
  writeFileSync(join(cwd, 'pytest.log'), '2 passed in 1.00s\n')
  assert.equal((await post('/api/follow', { path: 'pytest.log' })).status, 201)
  assert.equal((await post('/api/fix', { id: 'absent', selected: [] })).status, 404)
  assert.equal((await post('/api/fix', { id: 'failed' })).status, 404)
  assert.equal((await post('/api/fix', { id: 'failed', selected: ['absent'] })).status, 404)
  const selected = await (await post('/api/fix', { id: 'failed', selected: ['test_writes'] })).json()
  assert.match(selected.url, /^codex:\/\/new\?/)
  assert.match(selected.prompt, /backend.py:10/)
  assert.doesNotMatch(selected.prompt, /test_reads/)
  const all = await (await post('/api/fix', { id: 'failed', selected: [] })).json()
  assert.equal(all.url, null)
  assert.match(all.prompt, /test_reads/)
  const handoff = await (await post('/api/fix', { id: 'failed', selected: ['test_writes'], action: 'new' })).json()
  assert.match(handoff.prompt, /Test Monitor handoff:/)
  for (const action of ['archive', 'restore']) {
    assert.equal((await post('/api/fix', { id: 'failed', selected: ['test_writes'], action })).status, 200)
    const { runs } = await (await get('/api/runs', { headers })).json()
    assert.equal(runs.find((r: CodexRun) => r.id === 'failed').failures[0].state, action === 'archive' ? 'Archived' : 'Failing now')
  }
  const log = t.mock.method(console, 'error', () => undefined)
  const malformed = await get('/api/fix', { method: 'POST', headers, body: '{' })
  assert.equal(malformed.status, 500)
  assert.equal((await malformed.json()).error, 'Unable to read Test Monitor runs.')
  assert.equal(log.mock.callCount(), 1)
})

test('dashboard launcher accepts a URL and reports child failures', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'test-monitor-launcher-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const child = (name: string, code: string) => {
    const file = join(cwd, `${name}.mjs`)
    writeFileSync(file, code)
    return file
  }
  assert.equal(await startDashboard(child('url', 'process.send("http://localhost:8000/");')), 'http://localhost:8000/')
  await assert.rejects(startDashboard(child('failure', 'process.send({error:"cannot bind"});')), /cannot bind/)
  await assert.rejects(startDashboard(child('invalid', 'process.send({invalid:true});')), /did not return a URL/)
  await assert.rejects(startDashboard(child('exit', 'process.exit(2);')), /could not start/)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const hangs = startDashboard(child('hang', 'setInterval(() => {}, 1000);'))
  const timedOut = assert.rejects(hangs, /Timed out starting the dashboard/)
  t.mock.timers.tick(5000)
  await timedOut
})

test('the CLI lists, follows and serves a log using its public commands', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'test-monitor-cli-'))
  const dir = join(cwd, 'data')
  const marker = join(cwd, 'server.pid')
  const cleanup = join(cwd, 'cleanup.mjs')
  writeFileSync(cleanup, `
    import { writeFileSync } from 'node:fs'
    if (process.argv[2] === 'serve') {
      writeFileSync(${JSON.stringify(marker)}, String(process.pid))
      process.on('SIGTERM', () => process.exit(0))
    }
  `)
  const env = { ...process.env, TEST_MONITOR_DATA_DIR: dir,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(cleanup)}`.trim() }
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const args = ['--disable-warning=ExperimentalWarning', entry]
  const call = (...command: string[]) => spawnSync(process.execPath, [...args, ...command], { cwd, env, encoding: 'utf8' })
  assert.match(call().stdout, /Usage: /)
  assert.equal(call('--help').status, 0)
  assert.equal(call('list', '--unknown').status, 1)
  const missing = call('follow', 'absent.log')
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /existing regular log/)
  writeFileSync(join(cwd, 'pytest.log'), '2 passed in 0.08s\n')
  assert.match(call('follow', 'pytest.log').stdout, /Following .*pytest\.log/)
  for (const options of [[], ['--all']]) {
    const result = call('list', ...options)
    assert.equal(result.status, 0, result.stderr)
    const [run] = JSON.parse(result.stdout)
    assert.equal(run.counts.passed, 2)
    assert.equal(run.samples, undefined)
  }

  const terminal = call('status')
  assert.equal(terminal.status, 0)
  assert.match(terminal.stdout, /2 passed/)
  const plain = spawn(process.execPath, [...args, 'serve'], { cwd, env, stdio: ['ignore', 'pipe', 'ignore'] })
  const plainExit = once(plain, 'exit')
  try {
    const [stdout] = await once(plain.stdout!, 'data')
    assert.equal((await fetch(String(stdout).trim())).status, 200)
  } finally {
    plain.kill()
    await plainExit
  }

  const launched = call('dashboard')
  const pid = Number(readFileSync(marker, 'utf8'))
  assert.ok(Number.isSafeInteger(pid) && pid > 0 && pid !== plain.pid)
  try {
    assert.equal(launched.status, 0, launched.stderr)
    assert.equal((await fetch(launched.stdout.trim())).status, 200)
  } finally {
    process.kill(pid)
  }

  const ipc = fork(entry, ['follow', 'absent.log'], { cwd, env, silent: true, execArgv: ['--disable-warning=ExperimentalWarning'] })
  const ipcExit = once(ipc, 'exit')
  const [failure] = await once(ipc, 'message')
  assert.match((failure as { error: string }).error, /existing regular log/)
  assert.equal((await ipcExit)[0], 1)
})

const html = readFileSync(new URL('./web/index.html', import.meta.url), 'utf8')
const javascript = readFileSync(new URL('./web/dashboard.js', import.meta.url), 'utf8')

function closeWindow(t: TestContext, dom: JSDOM) {
  t.after(() => {
    const counters = dom.window.__coverage__
    if (counters) process.emit('test-monitor:coverage', counters)
    dom.window.close()
  })
}

test('the web dashboard renders runs, filters, fix prompts and log following', async t => {
  const dom = new JSDOM(html, { url: 'http://localhost/#test-token', runScripts: 'outside-only', virtualConsole: new VirtualConsole() })
  const { window } = dom
  closeWindow(t, dom)
  const get = (id: string) => window.document.getElementById(id)!
  const dialog = get('follow-dialog') as HTMLDialogElement
  dialog.showModal = () => { dialog.open = true }
  dialog.close = () => { dialog.open = false }
  const status = get('filter-status') as HTMLSelectElement
  const workspace = get('filter-workspace') as HTMLSelectElement
  const calls: { path: string; body?: unknown }[] = []
  const clipboard: string[] = []
  const startedAt = 1_000_000
  const base = { workspace: '/repo', counts: { passed: 0, failed: 0, errored: 0, skipped: 0 }, count: 0, elapsed: '00:01', startedAt, failures: [] }
  const failure = { state: 'Failing now', name: 'test_read', where: 'read.py:1', message: 'Expected value' }
  const failed = { ...base, id: 'failed', label: 'pytest failure', command: 'pytest', outcome: 'failed', count: 1,
    counts: { ...base.counts, errored: 1 }, failures: [failure], outputNotice: 'Partial log' }
  const fixed = { ...base, id: 'fixed', label: 'pytest rerun', outcome: 'passed', count: 2, fixedCount: 1,
    counts: { ...base.counts, passed: 1, skipped: 1 }, chart: 'data:image/svg+xml,test', project: 'Other', workspace: '/other', branch: 'main' }
  const live = { ...base, id: 'live', label: 'pytest live', outcome: 'running', fraction: 0.4, isEstimate: true, hasLog: true }
  const building = { ...live, id: 'build', label: 'other session', outputNotice: 'Building', fraction: 0.1 }
  let list = [live, fixed, failed, building]
  let error: string | undefined
  let routeError: string | undefined
  let fixUrl: string | null = null
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: async (text: string) => { clipboard.push(text) } } })
  window.fetch = (async (path: string, options: RequestInit) => {
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer test-token')
    calls.push({ path, ...(options.body ? { body: JSON.parse(String(options.body)) } : {}) })
    const payload = path === '/api/runs'
      ? (routeError ? { error: routeError } : { runs: list })
      : error ? { error } : path === '/api/fix' ? { prompt: 'Fix test_read', url: fixUrl } : { id: 'fixed' }
    return { ok: !('error' in payload), json: async () => payload }
  }) as typeof window.fetch
  window.eval(javascript)
  await setImmediate()
  assert.match(get('runs').textContent!, /Fixed/)
  assert.equal(get('live-command').querySelector('progress')?.value, 0.4)
  assert.match(get('live-command').textContent!, /~40%/)
  assert.match(get('runs').textContent!, /Building/)
  get('runs').querySelector<HTMLButtonElement>('[data-run-id="build"]')!.click()
  assert.match(get('live-command').textContent!, /other session/)
  assert.equal(get('live-command').querySelector('progress')?.value, 0.1)
  const select = (input: HTMLSelectElement, value: string) => {
    input.value = value
    input.dispatchEvent(new window.Event('change'))
  }
  select(get('theme') as HTMLSelectElement, 'dark')
  assert.equal(window.document.documentElement.dataset.theme, 'dark')
  select(get('alerts') as HTMLSelectElement, 'failed')
  assert.equal(window.localStorage.getItem('test-monitor-alerts'), 'failed')
  const failureRow = get('runs').querySelector<HTMLButtonElement>('[data-run-id="failed"]')!
  failureRow.focus()
  failureRow.click()
  assert.equal(window.document.activeElement?.getAttribute('data-run-id'), 'failed')
  select(workspace, '/other')
  assert.match(get('runs').textContent!, /OtherFixed/)
  assert.equal(get('live-chart').querySelectorAll('.legend li').length, 3)
  select(workspace, '')
  select(get('failure-state') as HTMLSelectElement, 'Failing now')
  assert.match(get('runs').textContent!, /pytest failure/)
  select(get('failure-state') as HTMLSelectElement, '')
  select(status, 'failed')
  assert.match(get('detail').textContent!, /Partial log/)
  assert.match(get('detail').textContent!, /Expected value/)
  ;(get('detail').querySelector('input') as HTMLInputElement).click()
  ;(get('detail').querySelector('[data-action="copy"]') as HTMLButtonElement).click()
  await setImmediate()
  assert.deepEqual(clipboard, ['Fix test_read'])
  assert.deepEqual(calls.at(-1)?.body, { id: 'failed', selected: ['test_read'] })
  ;(get('detail').querySelector('input') as HTMLInputElement).click()
  ;(get('detail').querySelector('[data-action="new"]') as HTMLButtonElement).click()
  await setImmediate()
  assert.match(get('status').textContent!, /Paste it into a new Codex chat/)
  fixUrl = 'codex://new?prompt=fixture'
  ;(get('detail').querySelector('[data-action="new"]') as HTMLButtonElement).click()
  await setImmediate()
  assert.equal(clipboard.length, 2)
  error = 'Could not generate prompt'
  ;(get('detail').querySelector('[data-action="copy"]') as HTMLButtonElement).click()
  await setImmediate()
  assert.equal(get('status').textContent, error)
  error = undefined
  ;(get('detail').querySelector('[data-action="archive"]') as HTMLButtonElement).click()
  await setImmediate()
  error = 'Could not generate prompt'
  select(status, 'interrupted')
  assert.match(get('runs').textContent!, /No runs match/)

  get('open-follow').click()
  assert.equal(dialog.open, true)
  const submit = () => get('follow-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
  submit()
  await setImmediate()
  assert.equal(get('follow-error').textContent, error)
  get('cancel-follow').click()
  assert.equal(dialog.open, false)
  get('open-follow').click()
  submit()
  get('cancel-follow').click()
  await setImmediate()
  assert.equal(get('status').textContent, error)
  get('open-follow').click()
  error = undefined
  const field = get('log-path') as HTMLInputElement
  field.value = '/repo/pytest.log'
  submit()
  await setImmediate()
  assert.equal(dialog.open, false)
  assert.equal(field.value, '')
  assert.match(get('detail').textContent!, /Fixed/)
  routeError = 'Unable to refresh'
  get('refresh').click()
  await setImmediate()
  assert.equal(get('status').textContent, routeError)
  routeError = undefined
  list = [{ ...live, isEstimate: false }]
  get('refresh').click()
  await setImmediate()
  assert.equal(get('live-command').querySelector('progress')?.getAttribute('aria-label'), 'Test progress')
  list = []
  get('refresh').click()
  await setImmediate()
  assert.match(get('live-command').textContent!, /Waiting for a test run/)
  assert.match(get('runs').textContent!, /supported test command/)
})

test('a dashboard without a token explains how to open it', t => {
  const dom = new JSDOM(html, { url: 'http://localhost/', runScripts: 'outside-only' })
  closeWindow(t, dom)
  dom.window.eval(javascript)
  assert.match(dom.window.document.getElementById('status')!.textContent!, /complete URL/)
})
