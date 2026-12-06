import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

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
  on('env.get', () => ({ value: '/Users/me' }))
  on('clock.now', () => ({ value: 1_000_000 }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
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

test('a verified rerun shows Fixed and removes obsolete fix actions', async ($, on) => {
  let now = 1_000_000
  const statusLines: (string | undefined)[] = []
  on('session.cwd', () => ({ value: '/repo/web' }))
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
  expect(lines.at(-1)).toContain('Output held by | tail -20')
  expect(lines.at(-1)).toContain('~25%')

  const above = await $.ui.mount({ ...band, surface: 'desktop' })
  expect((await above.find({ type: 'Text', text: /~25%/ }))?.text).toContain('~25%')
  expect((await above.find({ type: 'Text', text: /held by \| tail -20/ }))?.text).toContain('Counts arrive')
  await above.press({ key: 'band-open' })
  const main = await $.ui.mount({ ...pane(120), surface: 'desktop' })
  expect((await main.find({ type: 'Text', text: /held by \| tail -20/ }))?.text).toContain('Counts arrive')
  await main.unmount()
  await above.unmount()
})

