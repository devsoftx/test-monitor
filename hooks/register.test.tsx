import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import { archiveKey, failingOf } from './fix'
import { newRun } from './runs'

const pane = (bodyColumns: number) =>
  ({
    plugin: 'test-monitor',
    component: 'Pane',
    requestId: 'test-monitor',
    props: {
      title: 'Tests',
      isFocused: false,
      bodyColumns,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 40 },
      view: {},
    },
  }) as const

const JEST_OUTPUT = [
  'PASS src/sum.test.js',
  '  ✓ adds (3 ms)',
  'FAIL src/sub.test.js',
  '  ✕ subtracts (5 ms)',
  '  ● calc › subtracts',
  'Test Suites: 1 failed, 1 passed, 2 total',
  'Tests:       1 failed, 1 passed, 2 total',
  'Time:        1.2 s',
  'Ran all test suites.',
].join('\n')

type On = Parameters<TestBody>[1]

/** The engine beneath the mod, as far as one Bash call of the main agent needs it. */
function engine(on: On, stdout: string) {
  on('session.cwd', () => ({ value: '/repo/web' }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('env.get', () => ({ value: '/Users/me' }))
  on('clock.now', () => ({ value: 1_000_000 }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  mock.store(on)
  on('vcs.detect', () => ({ vcs: 'git', root: '/repo', mainRoot: '/repo', revision: 'abc', branch: 'main', defaultBranch: 'main', remote: null }))
  on('tool.call', () => ({ result: { stdout, stderr: '', interrupted: false } }))
}

test('with no run yet the overview says what it waits for', async $ => {
  const ui = await $.ui.mount({ ...pane(120), surface: 'desktop' })

  expect((await ui.find({ type: 'Text', text: /^No runs yet/ }))?.text).toContain('pytest, Jest, Vitest, Playwright')
  await ui.unmount()
})

test('the overview and run detail show the installed plugin version', async ($, on) => {
  engine(on, JEST_OUTPUT)
  const reads: string[] = []
  on('fs.read', (_, event) => {
    reads.push(event.path)
    return { value: '{"version":"12.34.56"}' }
  })
  const ui = await $.ui.mount({ ...pane(80), surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^v12\.34\.56$/ }))?.text).toBe('v12.34.56')
  await $.tool.call({ tool: 'Bash', command: 'npx jest', tool_use_id: 'version_test' })
  await ui.press({ key: 'open-version_test' })
  expect((await ui.find({ type: 'Text', text: /^v12\.34\.56$/ }))?.text).toBe('v12.34.56')
  expect(reads).toHaveLength(1)
  expect(reads[0]).toMatch(/\/\.claude-plugin\/plugin\.json$/)
  await ui.unmount()
})

test('a test command an agent runs lands in the overview with its agent, repository and status', async ($, on) => {
  engine(on, JEST_OUTPUT)
  await $.tool.call({ tool: 'Bash', command: 'npx jest', tool_use_id: 'toolu_1' })

  const ui = await $.ui.mount({ ...pane(120), surface: 'desktop' })
  expect((await ui.find({ type: 'Button', key: 'open-toolu_1' }))?.props.label).toBe('npx jest')
  expect((await ui.find({ type: 'Text', text: /^Claude$/ }))?.text).toBe('Claude')
  expect((await ui.find({ type: 'Text', text: /repo · main/ }))?.text).toBe('repo · main')
  // The run's row and the live card each show its status.
  expect(await ui.findAll({ type: 'Text', text: /^Failed$/ })).toHaveLength(2)
  expect((await ui.find({ type: 'Text', text: /: 1 run$/ }))?.text).toBe('Last 7 days: 1 run')
  const alts = (await ui.findAll({ type: 'Svg' })).map(svg => svg.props.alt)
  expect(alts).toContain('1 runs, 1 failed')
  expect(alts).toContain('Pass rate of the last 1 runs')
  await ui.unmount()
})

test('opening a run shows its tests and failures, and the way back', async ($, on) => {
  engine(on, JEST_OUTPUT)
  await $.tool.call({ tool: 'Bash', command: 'npx jest', tool_use_id: 'toolu_1' })

  const ui = await $.ui.mount({ ...pane(80), surface: 'desktop' })
  await ui.press({ key: 'open-toolu_1' })
  expect((await ui.find({ type: 'Text', text: /^Failures/ }))?.text).toBe('Failures · 1')
  expect((await ui.find({ type: 'Text', text: /calc › subtracts/ }))?.text).toBe('calc › subtracts')
  const alts = (await ui.findAll({ type: 'Svg' })).map(svg => svg.props.alt)
  for (const alt of ['Jest, JavaScript', 'Failed', 'Passed', 'Skipped', 'Files', 'Failures']) expect(alts).toContain(alt)
  await ui.press({ key: 'back' })
  expect((await ui.find({ type: 'Button', key: 'open-toolu_1' }))?.props.label).toBe('npx jest')
  await ui.unmount()
})

test('the status filter keeps what it names', async ($, on) => {
  engine(on, JEST_OUTPUT)
  await $.tool.call({ tool: 'Bash', command: 'npx jest', tool_use_id: 'toolu_1' })

  const ui = await $.ui.mount({ ...pane(120), surface: 'desktop' })
  await ui.press({ key: 'status-passed' })
  expect(await ui.find({ type: 'Button', key: 'open-toolu_1' })).toBe(undefined)
  expect((await ui.find({ type: 'Text', text: /^No run matches/ }))?.text).toBe('No run matches these filters.')
  await ui.press({ key: 'status-failed' })
  expect((await ui.find({ type: 'Button', key: 'open-toolu_1' }))?.props.label).toBe('npx jest')
  await ui.unmount()
})

test('the terminal gets glyphs, not drawings', async ($, on) => {
  engine(on, JEST_OUTPUT)
  await $.tool.call({ tool: 'Bash', command: 'npx jest', tool_use_id: 'toolu_1' })

  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  expect(await ui.findAll({ type: 'Svg' })).toHaveLength(0)
  expect(await ui.findAll({ type: 'Text', text: /^✕ Failed$/ })).toHaveLength(2)
  await ui.unmount()
})

test('the terminal pane inherits its background and the desktop keeps the themed header', async ($, on) => {
  let surface: 'terminal' | 'desktop' = 'terminal'
  const backgrounds: (string | undefined)[] = []
  on('session.surfaces', () => ({ value: [surface] }))
  on('ui.open', (_, event) => {
    backgrounds.push(event.backgroundColor)
    return { value: { isPlaced: true } }
  })
  const command = {
    command: 'test-monitor', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 180 },
  } as const

  await $.command.run(command)
  const terminal = await $.ui.mount({ ...pane(80), surface })
  expect((await terminal.findAll({ type: 'Box' })).filter(box => box.props.backgroundColor)).toHaveLength(0)
  await terminal.unmount()

  surface = 'desktop'
  await $.command.run(command)
  const desktop = await $.ui.mount({ ...pane(80), surface })
  expect((await desktop.findAll({ type: 'Box' })).filter(box => box.props.backgroundColor === 'subtle')).toHaveLength(1)
  expect(backgrounds).toEqual(['transparent', undefined])
  await desktop.unmount()
})

test('a command that is not a test run passes by untouched', async ($, on) => {
  engine(on, 'x')
  await $.tool.call({ tool: 'Bash', command: 'tail -f pytest.log' })

  const ui = await $.ui.mount({ ...pane(120), surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^No runs yet/ }))?.text).toContain('it shows here')
  await ui.unmount()
})

test('a refused Bash call leaves no speculative run or pane open', async ($, on) => {
  let opened = false
  on('session.cwd', () => ({ value: '/repo/web' }))
  on('ui.open', () => { opened = true; return { value: { isPlaced: true } } })
  on('classic.PreToolUse', () => ({ deny: 'A hook rewrote this input after review' }))
  await $.tool.call({ tool: 'Bash', command: 'npx tsc; npx vitest run', tool_use_id: 'refused' })

  const ui = await $.ui.mount({ ...pane(120), surface: 'desktop' })
  expect(opened).toBe(false)
  expect((await ui.find({ type: 'Text', text: /^No runs yet/ }))?.text).toContain('pytest')
  await ui.unmount()
})

test('a before-execution error envelope is never committed as a finished run', async ($, on) => {
  let saved = false
  on('session.cwd', () => ({ value: '/repo/web' }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('clock.now', () => ({ value: 1_000_000 }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('store.set', () => { saved = true; return { value: undefined } })
  on('tool.call', () => ({ result: { message: 'A hook rewrote this input after review' }, isError: true }))
  await $.tool.call({ tool: 'Bash', command: 'npx tsc; npx vitest run', tool_use_id: 'refused' })

  const ui = await $.ui.mount({ ...pane(120), surface: 'desktop' })
  expect(saved).toBe(false)
  expect((await ui.find({ type: 'Text', text: /^No runs yet/ }))?.text).toContain('pytest')
  await ui.unmount()
})

test('failing tests can be ticked, and the ticked ones sent to a new session', async ($, on) => {
  engine(on, JEST_OUTPUT)
  const sent: { text: string; mode?: string }[] = []
  on('prompt.fill', (_, e) => {
    sent.push(e)
    return { isFilled: true }
  })
  await $.tool.call({ tool: 'Bash', command: 'npx jest', tool_use_id: 'toolu_1' })

  const ui = await $.ui.mount({ ...pane(80), surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^Failing now/ }))?.text).toBe('Failing now · 1')
  expect((await ui.find({ type: 'Button', key: 'now-session' }))?.props.label).toBe('Fix all in new session')
  expect((await ui.find({ type: 'Button', key: 'fix-toolu_1' }))?.props.label).toBe('Fix in new session')

  const box = (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('now-pick-'))
  await ui.press({ key: box?.key ?? '' })
  expect((await ui.find({ type: 'Text', text: /selected$/ }))?.text).toBe('1 selected')
  expect((await ui.find({ type: 'Button', key: 'now-session' }))?.props.label).toBe('Fix 1 in new session')

  await ui.press({ key: 'now-session' })
  expect(sent).toHaveLength(1)
  expect(sent[0]?.text).toContain('Start a new session to fix this failing test')
  expect(sent[0]?.text).toContain('- calc › subtracts')
  expect(sent[0]?.text).toContain('in repo on main, run by Claude, with `npx jest`')
  // Written into the message box, for the person to send as their own words.
  expect(sent[0]?.mode).toBe('replace')
  await ui.unmount()
})

test('archives a selected failure only after a different session accepts its fix brief', async ($, on) => {
  engine(on, 'FAIL src/math.test.js\n  ✕ broken addition (5 ms)\n  ✕ broken subtraction (5 ms)\nTests:       2 failed, 2 total')
  let session = 'original-session'
  let draft = ''
  let isFilled = false
  let isBlocked = false
  on('session.id', () => ({ value: session }))
  on('prompt.fill', (_, event) => { draft = event.text; return { isFilled } })
  on('prompt.submit', (_, event) => isBlocked ? { drop: 'Rejected prompt' } : { text: event.text })
  const submit = (text = draft) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false } as Parameters<typeof $.prompt.submit>[0])
  await $.tool.call({ tool: 'Bash', command: 'npx jest', tool_use_id: 'handoff-run' })

  const view = await $.ui.mount({ ...pane(100), surface: 'desktop' })
  const picks = (await view.findAll({ type: 'Button' })).filter(button => button.key?.startsWith('now-pick-'))
  const active = async () => (await view.find({ type: 'Text', text: /^Failing now/ }))?.text
  await view.press({ key: picks[0]?.key ?? '' })
  await view.press({ key: 'now-session' })
  expect(draft).toContain('Test Monitor handoff:')
  session = 'fix-session'
  await submit()
  expect(await active()).toBe('Failing now · 2') // The composer refused this draft.

  session = 'original-session'
  isFilled = true
  await view.press({ key: 'now-session' })
  expect(draft).toContain('broken addition')
  expect(draft).not.toContain('broken subtraction')
  expect(await active()).toBe('Failing now · 2')
  await submit()
  expect(await active()).toBe('Failing now · 2')

  session = 'fix-session'
  isBlocked = true
  await submit()
  expect(await active()).toBe('Failing now · 2')
  isBlocked = false
  await submit('An unrelated prompt')
  expect(await active()).toBe('Failing now · 2')
  await submit()
  expect(await active()).toBe('Failing now · 1')
  expect(await view.find({ type: 'Text', text: 'broken addition' })).toBe(undefined)
  expect(await view.find({ type: 'Text', text: 'broken subtraction' })).toBeDefined()
  await view.press({ key: 'archive-toggle' })
  expect(await view.find({ type: 'Text', text: 'broken addition' })).toBeDefined()
  await view.press({ key: 'archive-restore' })
  await submit()
  expect(await active()).toBe('Failing now · 2')
  await view.unmount()
})

test('Failing now archives selected occurrences, omits them from fix prompts, and can restore them', async ($, on) => {
  const archivedName = 'broken addition'
  const activeName = 'broken subtraction'
  engine(on, `FAIL src/math.test.js\n  ✕ ${archivedName} (5 ms)\n  ✕ ${activeName} (5 ms)\nTests:       2 failed, 2 total`)
  const prompts: string[] = []
  on('prompt.fill', (_, event) => {
    prompts.push(event.text)
    return { isFilled: true }
  })
  await $.tool.call({ tool: 'Bash', command: 'npx jest', tool_use_id: 'archived_run' })

  const overview = await $.ui.mount({ ...pane(100), surface: 'desktop' })
  const above = await $.ui.mount({ ...band, surface: 'desktop' })
  const [first] = (await overview.findAll({ type: 'Button' })).filter(button => button.key?.startsWith('now-pick-'))
  expect((await overview.find({ type: 'Text', text: /^Failing now/ }))?.text).toBe('Failing now · 2')
  await overview.press({ key: first?.key ?? '' })
  expect((await overview.find({ type: 'Button', key: 'now-archive' }))?.props.label).toBe('Archive 1')
  await overview.press({ key: 'now-archive' })

  expect((await overview.find({ type: 'Text', text: /^Failing now/ }))?.text).toBe('Failing now · 1')
  expect(await overview.find({ type: 'Text', text: archivedName })).toBe(undefined)
  expect((await above.find({ type: 'Button', key: 'band-fix' }))?.props.label).toBe('Fix 1 in new session')
  await overview.press({ key: 'now-here' })
  expect(prompts[0]).toContain(activeName)
  expect(prompts[0]).not.toContain(archivedName)
  await overview.press({ key: 'now-archive' })
  expect(await overview.find({ type: 'Text', text: /^Failing now/ })).toBe(undefined)
  expect(await above.find({ type: 'Button', key: 'band-fix' })).toBe(undefined)
  expect((await overview.find({ type: 'Button', key: 'archive-toggle' }))?.props.label).toBe('Archived failures (2)')
  expect(await overview.find({ type: 'Button', key: 'open-archived_run' })).toBeDefined()

  await overview.press({ key: 'archive-toggle' })
  expect(await overview.find({ type: 'Text', text: archivedName })).toBeDefined()
  const [restore] = (await overview.findAll({ type: 'Button' })).filter(button => button.key?.startsWith('archive-pick-'))
  await overview.press({ key: restore?.key ?? '' })
  expect((await overview.find({ type: 'Button', key: 'archive-restore' }))?.props.label).toBe('Restore 1')
  await overview.press({ key: 'archive-restore' })
  expect((await overview.find({ type: 'Text', text: /^Failing now/ }))?.text).toBe('Failing now · 1')
  await overview.press({ key: 'archive-restore' })
  expect((await overview.find({ type: 'Text', text: /^Failing now/ }))?.text).toBe('Failing now · 2')
  expect(await overview.find({ type: 'Button', key: 'archive-toggle' })).toBe(undefined)
  await above.unmount()
  await overview.unmount()
})

test('loads saved archives and preserves them through denied and concurrent writes', async ($, on) => {
  const at = 1_000_000
  const report = newRun('from_another_session', 'Earlier pytest', at - 1000, {
    isDone: true, isFailed: true, counts: { passed: 0, failed: 2, skipped: 0, errored: 0 },
    failures: [{ name: 'test_archived' }, { name: 'test_visible' }],
  })
  const [archivedKey, visibleKey] = failingOf(report).map(archiveKey)
  const writes: unknown[] = []
  let deny = true
  let conflict = true
  mock.clock(on, { now: at })
  on('store.set', { key: 'archived-failures' }, (_, event, next) => {
    if (deny) return { deny: 'Could not lock the store' }
    writes.push(event.value)
    if (conflict) {
      conflict = false
      return next({ ...event, ifVersion: 0 })
    }
    return next(event)
  })
  mock.store(on, { [`run:${report.id}`]: report, 'archived-failures': [archivedKey] })
  const toasts: string[] = []
  on('ui.toast', (_, event) => { toasts.push(event.text); return { value: undefined } })
  on('command.register', () => ({ value: { command: 'test-monitor' } }))
  on('session.start', (_, event) => ({ cwd: event.cwd }))
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  const overview = await $.ui.mount({ ...pane(100), surface: 'terminal' })
  expect((await overview.find({ type: 'Text', text: /^Failing now/ }))?.text).toBe('Failing now · 1')
  expect(await overview.find({ type: 'Text', text: 'test_archived' })).toBe(undefined)
  await overview.press({ key: 'now-archive' })
  expect(await overview.find({ type: 'Text', text: 'test_visible' })).toBeDefined()
  expect(toasts).toContain('Could not save the failure archive. Try again.')
  deny = false
  await overview.press({ key: 'now-archive' })
  expect(writes).toEqual([[archivedKey, visibleKey], [archivedKey, visibleKey]])
  expect(await overview.find({ type: 'Text', text: /^Failing now/ })).toBe(undefined)
  await overview.unmount()
})

test('Live execution follows the newest run, with its passed, failed and skipped counts', async ($, on) => {
  engine(on, JEST_OUTPUT)
  await $.tool.call({ tool: 'Bash', command: 'npx jest', tool_use_id: 'toolu_1' })

  const ui = await $.ui.mount({ ...pane(120), surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^LIVE EXECUTION$/ }))?.text).toBe('LIVE EXECUTION')
  expect(await ui.find({ type: 'Text', text: /^FAILING TESTS$/ })).toBe(undefined)
  expect((await ui.find({ type: 'Button', key: 'live-open' }))?.props.label).toBe('npx jest')
  for (const text of ['1 passed', '1 failed', '0 skipped']) {
    expect((await ui.find({ type: 'Text', text: new RegExp(`^${text}$`) }))?.text).toBe(text)
  }
  await ui.unmount()
})

test('Failing now pages its failures 10, 25, 50 or 100 at a time', async ($, on) => {
  const many = [
    'FAIL src/many.test.js',
    ...Array.from({ length: 30 }, (_, i) => `  ✕ case ${i + 1} (1 ms)`),
    'Tests:       30 failed, 30 total',
    'Ran all test suites.',
  ].join('\n')
  engine(on, many)
  await $.tool.call({ tool: 'Bash', command: 'npx jest', tool_use_id: 'toolu_1' })

  const ui = await $.ui.mount({ ...pane(120), surface: 'desktop' })
  const range = async () => (await ui.find({ type: 'Text', text: / of 30$/ }))?.text
  const shown = async () => (await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('now-pick-')).length

  expect([await range(), await shown()]).toEqual(['1–10 of 30', 10])
  await ui.press({ key: 'now-next' })
  expect([await range(), await shown()]).toEqual(['11–20 of 30', 10])
  await ui.press({ key: 'now-prev' })
  expect([await range(), await shown()]).toEqual(['1–10 of 30', 10])
  await ui.press({ key: 'now-next' })
  await ui.press({ key: 'now-size-25' })
  expect([await range(), await shown()]).toEqual(['1–25 of 30', 25])
  await ui.press({ key: 'now-next' })
  expect([await range(), await shown()]).toEqual(['26–30 of 30', 5])
  await ui.press({ key: 'now-next' })
  expect(await range()).toBe('26–30 of 30')
  await ui.press({ key: 'now-size-100' })
  expect([await range(), await shown()]).toEqual(['1–30 of 30', 30])
  await ui.unmount()
})

test('in a narrow pane every bordered box can shrink, and the charts scale down with it', async ($, on) => {
  engine(on, JEST_OUTPUT)
  await $.tool.call({ tool: 'Bash', command: 'npx jest', tool_use_id: 'toolu_1' })

  const ui = await $.ui.mount({ ...pane(36), surface: 'desktop' })
  // A fixed least width pushed a card's right border past the pane's edge.
  const bordered = (await ui.findAll({ type: 'Box' })).filter(b => b.props.borderStyle)
  expect(bordered.length > 0).toBe(true)
  expect(bordered.filter(b => b.props.minWidth !== 0).map(b => b.key ?? b.props.borderColor)).toEqual([])
  const charts = (await ui.findAll({ type: 'Svg' })).filter(svg => String(svg.props.alt).match(/runs|over time|Pass rate/))
  expect(charts.filter(svg => svg.props.width !== undefined).map(svg => svg.props.alt)).toEqual([])
  await ui.unmount()
})

const band = {
  plugin: 'test-monitor',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 6,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 5 },
    view: {},
  },
} as const

test('a verified rerun archives the resolved failure as Fixed and removes its fix actions', async ($, on) => {
  let now = 1_000_000
  const statusLines: (string | undefined)[] = []
  on('session.cwd', () => ({ value: '/repo/web' }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('clock.now', () => ({ value: now++ }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', (_, e) => { statusLines.push(e.text); return { value: undefined } })
  on('ui.toast', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  on('tool.call', (_, e) => ({
    result: {
      stdout: e.tool_use_id === 'failing' ? JEST_OUTPUT : 'Tests:       2 passed, 2 total\n',
      stderr: '', interrupted: false,
    },
  }))
  await $.tool.call({ tool: 'Bash', command: 'git status; npx jest', tool_use_id: 'failing' })
  const overview = await $.ui.mount({ ...pane(120), surface: 'desktop' })
  const above = await $.ui.mount({ ...band, surface: 'desktop' })
  expect((await overview.find({ type: 'Text', text: /^Failing now/ }))?.text).toBe('Failing now · 1')
  expect((await above.find({ type: 'Button', key: 'band-fix' }))?.props.label).toBe('Fix 1 in new session')

  await $.tool.call({ tool: 'Bash', command: 'npx jest | tail -20', tool_use_id: 'passing' })
  expect(await overview.find({ type: 'Text', text: /^Failing now/ })).toBe(undefined)
  expect(await overview.find({ type: 'Button', key: 'now-here' })).toBe(undefined)
  expect(await overview.find({ type: 'Button', key: 'now-session' })).toBe(undefined)
  expect(await above.find({ type: 'Button', key: 'band-fix' })).toBe(undefined)
  expect((await overview.find({ type: 'Text', text: /^Fixed$/ }))?.text).toBe('Fixed')
  expect((await above.find({ type: 'Text', text: /Jest · Fixed/ }))?.text).toContain('Jest · Fixed')
  expect(statusLines.at(-1)).toContain('Fixed 1 test')
  expect((await overview.find({ type: 'Button', key: 'open-failing' }))?.props.label).toBe('git status; npx jest')
  expect(await overview.find({ type: 'Button', key: 'fix-failing' })).toBe(undefined)
  expect((await overview.find({ type: 'Button', key: 'archive-toggle' }))?.props.label).toBe('Archived failures (1)')
  await overview.press({ key: 'archive-toggle' })
  expect(await overview.find({ type: 'Text', text: 'calc › subtracts' })).toBeDefined()
  expect(await overview.find({ type: 'Button', key: 'archive-restore' })).toBe(undefined)
  await overview.press({ key: 'open-failing' })
  expect(await overview.find({ type: 'Text', text: 'Fixed' })).toBeDefined()
  expect(await overview.find({ type: 'Button', key: 'run-session' })).toBe(undefined)
  await above.unmount()
  await overview.unmount()
})

test('the band shows a run that just failed, with its fix, and hides on request', async ($, on) => {
  engine(on, JEST_OUTPUT)
  const sent: { text: string }[] = []
  on('prompt.fill', (_, e) => {
    sent.push(e)
    return { isFilled: true }
  })
  await $.tool.call({ tool: 'Bash', command: 'npx jest', tool_use_id: 'toolu_1' })

  const ui = await $.ui.mount({ ...band, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^✕ Jest$/ }))?.text).toBe('✕ Jest')
  for (const text of ['✓ 1', '✕ 1', '↷ 0']) expect((await ui.find({ type: 'Text', text: new RegExp(`^${text}$`) }))?.text).toBe(text)
  expect((await ui.find({ type: 'Button', key: 'band-fix' }))?.props.label).toBe('Fix 1 in new session')

  await ui.press({ key: 'band-fix' })
  expect(sent[0]?.text).toContain('- calc › subtracts')

  await ui.press({ key: 'band-hide' })
  expect(await ui.find({ type: 'Button', key: 'band-open' })).toBe(undefined)
  await ui.unmount()
})

test('with nothing running and nothing just failed, the band stays empty', async $ => {
  const ui = await $.ui.mount({ ...band, surface: 'desktop' })

  expect(await ui.find({ type: 'Button', key: 'band-open' })).toBe(undefined)
  await ui.unmount()
})

test('a buffered background command shows the pipe and an elapsed-time estimate in the band and pane', async ($, on) => {
  let now = 1_000_000
  const lines: (string | undefined)[] = []
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('clock.now', () => ({ value: now }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', (_, event) => { lines.push(event.text); return { value: undefined } })
  on('store.set', () => ({ value: undefined }))
  on('tool.call', (_, event) => {
    if (event.tool === 'Bash' && event.command.endsWith('| tail -20')) {
      now += 10_000
      return { result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bg', backgroundOutputPath: '/tmp/bg' } }
    }
    now += 40_000
    return { result: { stdout: '5 passed in 40.00s', stderr: '', interrupted: false } }
  })
  await $.tool.call({ tool: 'Bash', command: 'pytest -q -rfE -p no:cacheprovider tests', tool_use_id: 'prior' })
  await $.tool.call({ tool: 'Bash', command: 'pytest -q tests 2>&1 | tail -20', tool_use_id: 'buffered', run_in_background: true })
  expect(lines.at(-1)).toContain('Test command running')
  expect(lines.at(-1)).toContain('Output held by | tail -20')
  expect(lines.at(-1)).toContain('~25%')

  const above = await $.ui.mount({ ...band, surface: 'desktop' })
  expect((await above.find({ type: 'Text', text: /~25%/ }))?.text).toContain('~25%')
  expect((await above.find({ type: 'Text', text: /held by \| tail -20/ }))?.text).toContain('Counts arrive')
  expect(await above.find({ type: 'Text', text: /^✓ 0$/ })).toBe(undefined)
  const main = await $.ui.mount({ ...pane(120), surface: 'desktop' })
  expect(await main.find({ type: 'Text', text: 'Test command running' })).toBeDefined()
  expect((await main.find({ type: 'Text', text: /0:10 elapsed/ }))?.text).toContain('0:10 elapsed')
  expect(await main.find({ type: 'Text', text: '0 passed' })).toBe(undefined)

  await above.press({ key: 'band-open' })
  expect(await main.find({ type: 'Text', text: 'Test command running' })).toBeDefined()
  expect((await main.find({ type: 'Text', text: /held by \| tail -20/ }))?.text).toContain('Counts arrive')
  await main.unmount()
  await above.unmount()
})

test('session startup loads recent stored runs and slash commands clear or follow logs', async ($, on) => {
  const at = 1_000_000
  const clock = mock.clock(on, { now: at })
  mock.store(on, {
    invalid: 'ignored',
    'run:invalid': 'ignored',
    'run:stored': newRun('stored', 'Prior test run', at - 5000, { isDone: true, frameworkLabel: 'pytest' }),
  })
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('command.register', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 20, mtimeMs: at + 2000 } }))
  on('fs.read', (_, e) => ({ value: e.path.endsWith('pytest.log') ? '2 passed in 0.50s\n' : '{ "version": "1.0.3" }' }))
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })
  const overview = await $.ui.mount({ ...pane(100), surface: 'desktop' })
  expect((await overview.find({ type: 'Button', key: 'open-stored' }))?.props.label).toBe('Prior test run')
  await overview.press({ key: 'window-session' })
  expect(await overview.find({ type: 'Button', key: 'open-stored' })).toBe(undefined)
  expect((await $.command.run({ command: 'test-monitor', args: 'pytest.log' })).text).toBe('Following /repo/pytest.log.')
  await clock.advance(3000)
  expect((await overview.find({ type: 'Text', text: /^Passed$/ }))?.text).toBe('Passed')
  expect((await $.command.run({ command: 'test-monitor', args: '' })).text).toBe('Test Monitor opened.')
  expect((await $.command.run({ command: 'test-monitor', args: 'clear' })).text).toBe('Cleared the finished runs of this session.')
  expect((await $.command.run({ command: 'test-monitor', args: ' clear all ' })).text).toContain('stored history')
  await clock.advance(60_000)
  await overview.unmount()
})

test('the pane copies selected failures and fills the current chat prompt', async ($, on) => {
  engine(on, JEST_OUTPUT)
  const copies: string[] = []
  const fills: string[] = []
  on('ui.copy', (_, e) => { copies.push(e.text); return { value: undefined } })
  on('prompt.fill', (_, e) => { fills.push(e.text); return { isFilled: false } })
  await $.tool.call({ tool: 'Bash', command: 'npx jest', tool_use_id: 'failures' })
  const view = await $.ui.mount({ ...pane(96), surface: 'desktop' })
  await view.press({ key: 'now-all' })
  expect((await view.find({ type: 'Button', key: 'now-all' }))?.props.label).toBe('Select none')
  await view.press({ key: 'now-copy' })
  await view.press({ key: 'now-here' })
  await view.press({ key: 'now-session' })
  expect(copies[0]).toContain('calc › subtracts')
  expect(fills[0]).toContain('These tests are failing')
  expect(fills[1]).toContain('Start a new session')
  await view.press({ key: 'now-all' })
  expect((await view.find({ type: 'Button', key: 'now-all' }))?.props.label).toBe('Select all')
  await view.press({ key: 'fix-failures' })
  expect(fills[2]).toContain('Start a new session')
  await view.press({ key: 'window-session' })
  await view.press({ key: 'clear-runs' })
  expect(await view.find({ type: 'Button', key: 'open-failures' })).toBe(undefined)
  await view.unmount()
})

test('a background task notification reconciles a stopped run and hides its held-output progress', async ($, on) => {
  engine(on, '')
  mock.session(on)
  on('tool.run', { tool: 'Bash' }, () => ({
    result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'task-1', backgroundOutputPath: '/tmp/background' },
  }))
  on('fs.stat', () => ({ value: undefined }))
  await $.tool.call({ tool: 'Bash', command: 'pytest | tail -3', run_in_background: true, tool_use_id: 'running' })
  const view = await $.ui.mount({ ...pane(100), surface: 'desktop' })
  const notice = (task: string, phase: string) => $.session.append({
    door: 'tool-message', origin: { kind: 'task-notification' }, uuid: `notice-${task}-${phase}`,
    message: { type: 'user', content: [{ type: 'text', text:
      `<task-notification><task-id>${task}</task-id><tool-use-id>running</tool-use-id><status>${phase}</status></task-notification>` }] },
  } as Parameters<typeof $.session.append>[0])
  await notice('unknown', 'killed')
  await notice('task-1', 'running')
  expect(await view.find({ type: 'Text', text: /held by \| tail/ })).toBeDefined()
  await notice('task-1', 'killed')
  expect((await view.find({ type: 'Text', text: /^Interrupted$/ }))?.text).toBe('Interrupted')
  expect(await view.find({ type: 'Text', text: /held by \| tail/ })).toBe(undefined)
  await view.unmount()
})

test('a subagent’s long run reads the full capture and notifies after it finishes', async ($, on) => {
  let now = 1_000_000
  const notified: string[] = []
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('clock.now', () => ({ value: now }))
  on('agent.list', () => ({ value: [{ id: 'agent1', name: 'Verifier', type: 'test' }] }))
  on('vcs.detect', () => ({ vcs: 'git', root: '/repo', mainRoot: '/root-repo', revision: 'abc', branch: 'worktree', defaultBranch: 'main', remote: null }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.notify', (_, e) => { notified.push(e.title ?? ''); return { value: undefined } })
  on('store.set', () => ({ value: undefined }))
  const output = '1 passed in 61.00s\n'
  on('fs.stat', (_, e) => ({ value: e.path === '/tmp/capture' ? { kind: 'file', size: output.length, mtimeMs: now } : undefined }))
  on('fs.read', (_, e) => ({ value: e.path === '/tmp/capture' ? output : '{"version":"1.0.3"}' }))
  on('tool.call', () => {
    now += 61_000
    return { result: { stdout: 'No inline counts', stderr: '', interrupted: false, persistedOutputPath: '/tmp/capture' } }
  })
  await $.tool.call({ tool: 'Bash', command: 'pytest > missing.log', tool_use_id: 'subagent', agentId: 'agent1' })
  const view = await $.ui.mount({ ...pane(100), surface: 'desktop' })
  expect(notified).toEqual(['Agent tests passed'])
  expect((await view.find({ type: 'Text', text: /^Verifier$/ }))?.text).toBe('Verifier')
  expect((await view.find({ type: 'Text', text: /root-repo · worktree/ }))?.text).toBe('root-repo · worktree')
  const source = await view.find({ type: 'Button', text: /Verifier/ })
  await view.press({ key: source?.key ?? '' })
  expect(await view.find({ type: 'Button', key: 'agent-clear' })).toBeDefined()
  await view.press({ key: 'agent-clear' })
  await view.press({ key: 'live-open' })
  expect((await view.find({ type: 'Text', text: /Redirected log could not be found/ }))?.text).toContain('1 passed')
  await view.unmount()
})

test('a capture truncated by RTK remains incomplete when the inline result is empty', async ($, on) => {
  engine(on, '')
  const output = ' ✓ test/app.test.ts > works 1ms\n[RTK:PASSTHROUGH] Output truncated (9000 chars → 2000 chars)\n'
  on('fs.stat', () => ({ value: { kind: 'file', size: output.length, mtimeMs: 1_000_000 } }))
  on('fs.read', (_, e) => ({ value: e.path === '/tmp/output' ? output : '{}' }))
  on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: '', stderr: '', interrupted: false, rawOutputPath: '/tmp/output' } }))
  await $.tool.call({ tool: 'Bash', command: 'npx vitest run', tool_use_id: 'partial' })
  const view = await $.ui.mount({ ...pane(100), surface: 'desktop' })
  expect((await view.find({ type: 'Text', text: /^Output truncated$/ }))?.text).toBe('Output truncated')
  await view.unmount()
})

test('long finished runs announce whether tests failed, recovered, or were unavailable', async ($, on) => {
  let now = 1_000_000
  const titles: string[] = []
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('clock.now', () => ({ value: now }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.notify', (_, e) => { titles.push(e.title ?? ''); return { value: undefined } })
  on('store.set', () => ({ value: undefined }))
  on('fs.stat', () => ({ value: undefined }))
  const log: Record<string, string> = {
    fail: 'FAILED tests/test_app.py::test_writes\n1 failed in 63.0s',
    fixed: '1 passed in 63.0s',
    truncated: 'tests/test_app.py . [10%]\n[RTK:PASSTHROUGH] Output truncated (9000 chars → 2000 chars)',
    unavailable: '',
  }
  on('tool.call', (_, e) => {
    now += 63_000
    return { result: { stdout: log[e.tool_use_id ?? ''], stderr: '', interrupted: false } }
  })
  await $.tool.call({ tool: 'Bash', tool_use_id: 'fail', command: 'pytest' })
  await $.tool.call({ tool: 'Bash', tool_use_id: 'fixed', command: 'pytest' })
  await $.tool.call({ tool: 'Bash', tool_use_id: 'truncated', command: 'pytest -v' })
  await $.tool.call({ tool: 'Bash', tool_use_id: 'unavailable', command: 'pytest > never-written.log' })
  expect(titles).toEqual(['Agent tests failed', 'Agent tests fixed', 'Agent test output truncated', 'Agent test output not found'])
})

test('the terminal can show a timeline while a manually followed log is growing', async ($, on) => {
  const start = 1_000_000
  const clock = mock.clock(on, { now: start })
  mock.store(on)
  let output = 'tests/test_app.py . [25%]\n'
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('fs.stat', () => ({ value: { kind: 'file', size: output.length, mtimeMs: clock.now() } }))
  on('fs.read', (_, e) => ({ value: e.path.endsWith('pytest.log') ? output : '{}' }))
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'test-monitor', args: '/repo/pytest.log' })
  await clock.advance(3000)
  output += 'tests/test_main.py .. [75%]\n'
  await clock.advance(6000)
  const view = await $.ui.mount({ ...pane(100), surface: 'terminal' })
  await view.press({ key: 'back' })
  expect(await view.find({ type: 'Text', text: /^[▁▂▃▄▅▆▇█]{2,}$/ })).toBeDefined()
  await view.unmount()
})

test('transient engine read and write errors leave the local run visible', async ($, on) => {
  let now = 1_000_000
  const denied = { deny: 'Test fixture refused the call' }
  on('session.cwd', () => denied)
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('clock.now', () => ({ value: now }))
  on('agent.list', () => denied)
  on('store.set', () => denied)
  on('store.keys', () => denied)
  on('ui.notify', () => denied)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('fs.stat', (_, e) => e.path === '/tmp/unreadable' ? { value: { kind: 'file', size: 32, mtimeMs: now } } : denied)
  on('fs.read', () => denied)
  on('tool.call', () => {
    now += 61_000
    return { result: { stdout: '1 passed in 61.00s', stderr: '', interrupted: false, persistedOutputPath: '/tmp/unreadable' } }
  })
  await $.tool.call({ tool: 'Bash', command: 'pytest > backup.log', tool_use_id: 'unreadable', agentId: 'unavailable' })
  const view = await $.ui.mount({ ...pane(100), surface: 'desktop' })
  expect((await view.find({ type: 'Text', text: /^Subagent$/ }))?.text).toBe('Subagent')
  await view.press({ key: 'open-unreadable' })
  expect(await view.find({ type: 'Text', text: /1 passed/ })).toBeDefined()
  expect((await $.command.run({ command: 'test-monitor', args: 'clear all' })).text).toContain('stored history')
  expect((await $.command.run({ command: 'test-monitor', args: 'new.log' })).text).toBe('Following //new.log.')
  await view.unmount()
  const survey = await $.ui.mount({ ...band, props: { ...band.props, hasSurvey: true }, surface: 'desktop' })
  expect(await survey.find({ type: 'Button', key: 'band-open' })).toBe(undefined)
  await survey.unmount()
})


test('foreground build output without results is incomplete and excluded from successful runs', async ($, on) => {
  engine(on, 'Building assets')
  await $.tool.call({ tool: 'Bash', command: 'npm run build && pytest', tool_use_id: 'build' })
  const view = await $.ui.mount({ ...pane(100), surface: 'desktop' })
  expect(await view.find({ type: 'Text', text: /^Incomplete$/ })).toBeDefined()
  expect(await view.find({ type: 'Text', text: /0 of 0 runs successful/ })).toBeDefined()
  await view.unmount()
})

test('the live card shows activity for each concurrent background command', async ($, on) => {
  engine(on, '')
  on('tool.run', { tool: 'Bash' }, (_, e) => ({ result: {
    stdout: '', stderr: '', interrupted: false, backgroundTaskId: e.tool_use_id, backgroundOutputPath: '/tmp/' + e.tool_use_id,
  } }))
  for (const id of ['first', 'second']) {
    await $.tool.call({ tool: 'Bash', command: 'pytest ' + id, tool_use_id: id, run_in_background: true })
  }
  const view = await $.ui.mount({ ...pane(100), surface: 'desktop' })
  expect(await view.find({ type: 'Text', text: /pytest first.*Test command running/ })).toBeDefined()
  await view.unmount()
})

test('VS Code uses compact native controls, switches filters and shows peer activity until expiry', async ($, on) => {
  const clock = mock.clock(on, { now: 100_000 })
  const local = newRun('local', 'Local suite', 91_000, { sessionId: 'mine', isDone: true, framework: 'pytest',
    counts: { passed: 1, failed: 0, skipped: 0, errored: 0 }, cwd: '/one', worktree: '/one' })
  const peer = newRun('peer', 'Parallel suite', 92_000, { sessionId: 'theirs', worktree: '/two' })
  mock.store(on, { 'run:local': local, 'live:theirs': { at: 100_000, entries: [peer] } })
  on('session.id', () => ({ value: 'mine' }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/one', surface: 'vscode', isInteractive: true })
  await clock.advance(8000)
  const view = await $.ui.mount({ ...pane(52), surface: 'vscode' })
  expect(await view.find({ type: 'Button', key: 'open-peer' })).toBeDefined()
  expect((await view.find({ type: 'Button', key: 'window-day' }))?.props.label).toBe('24h')
  expect((await view.findAll({ type: 'Box' })).filter(box => box.props.backgroundColor)).toHaveLength(0)
  await view.press({ key: 'health' })
  expect(await view.find({ type: 'Text', text: /1\/1 runs passed/ })).toBeDefined()
  await view.press({ key: 'notifications' })
  expect((await view.find({ type: 'Button', key: 'notifications' }))?.props.label).toBe('Alerts · failed')
  await view.press({ key: 'scope-worktree' })
  expect(await view.find({ type: 'Button', key: 'open-local' })).toBe(undefined)
  await view.press({ key: 'scope-worktree' })
  await view.press({ key: 'scope-worktree' })
  await clock.advance(40_000)
  expect(await view.find({ type: 'Button', key: 'open-peer' })).toBe(undefined)
  await view.unmount()
})

test('history eviction removes obsolete archives and expires abandoned fix drafts', async ($, on) => {
  const at = 200_000
  mock.clock(on, { now: at })
  const records = Array.from({ length: 301 }, (_, i) => newRun('test-' + i, 'Suite', at - i, {
    isDone: true, isFailed: true, failures: [{ name: 'test' }],
  }))
  const name = archiveKey(failingOf(records[300]!)[0]!)
  let saved: unknown
  on('store.set', { key: 'archived-failures' }, (_, event, next) => {
    saved = event.value
    return next(event)
  })
  mock.store(on, {
    ...Object.fromEntries(records.map(r => ['run:' + r.id, r])),
    'archived-failures': { failures: [name], assigned: { [name]: 'fix' },
      handoffs: { expired: { source: 'original', failures: [name], expires: at - 1 } } },
  })
  on('command.register', () => ({ value: { command: 'test-monitor' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })
  expect(saved).toEqual([])
})

test('failure actions share one wrapping row and move below the title in a narrow pane', async ($, on) => {
  engine(on, JEST_OUTPUT)
  await $.tool.call({ tool: 'Bash', command: 'npx jest', tool_use_id: 'layout' })
  for (const [surface, width] of [['desktop', 160], ['desktop', 42], ['terminal', 60], ['vscode', 52]] as const) {
    const ui = await $.ui.mount({ ...pane(width), surface })
    const header = await ui.find({ key: 'now-header' })
    expect(header?.props.flexDirection).toBe(width < 80 ? 'column' : 'row')
    const actions = await ui.find({ key: 'now-actions' })
    expect(actions?.props).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap', minWidth: 0 })
    expect(actions?.children.map(child => (child as { type: string }).type)).toEqual(Array(5).fill('Button'))
    expect((await ui.find({ key: 'overview-cards' }))?.props.flexDirection).toBe(width < 80 ? 'column' : 'row')
    await ui.unmount()
  }
})
