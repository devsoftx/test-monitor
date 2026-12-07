import { expect, test } from 'claude-code/testing'

import type { Run } from '../types'
import { findTestCommand } from './command'
import { parseLog } from './parse'
import { absorb, compactRun, expectedDuration, expectedTotal, failureReport, follow, headline, inWindow, isRun, matches,
  MISSING_LOG_MS, newRun, outputNotice, progressOf, QUIET_MS, readLog, remainingOf, statusLine, statusOf } from './runs'
import type { EngineInterface } from 'claude-code'

const NOW = 10_000_000
const run = (more: Partial<Run>): Run =>
  newRun('r1', 'Run the suite', NOW - 631_000, { frameworkLabel: 'pytest', framework: 'pytest', language: 'Python', ...more })

test('a running run: a meter, its failures, the time it has taken and the time left', async () => {
  const line = statusLine(
    [
      run({
        fraction: 0.64,
        counts: { passed: 1155, failed: 6, skipped: 25, errored: 0 },
        samples: [
          { at: NOW - 60_000, done: 1000, fraction: 0.56 },
          { at: NOW, done: 1186, fraction: 0.64 },
        ],
      }),
    ],
    NOW,
  )

  expect(line).toBe('pytest · ■■■■■■□□□□ 64% · ✕ 6 · ⏱ 10:31 · ~4 min 30 s left')
})

test('before the runner says how far it is, the last run of the same command gives an estimate', async () => {
  const early = run({ counts: { passed: 54, failed: 2, skipped: 0, errored: 0 }, expectedTotal: 1773 })

  expect(progressOf(early)).toEqual({ fraction: 56 / 1773, isEstimate: true })
  expect(statusLine([early], NOW)).toBe('pytest · □□□□□□□□□□ ~3% · ✕ 2 · ⏱ 10:31')
  expect(statusLine([run({ counts: { passed: 54, failed: 2, skipped: 0, errored: 0 } })], NOW)).toBe('pytest · 56 tests · ✕ 2 · ⏱ 10:31')
})

test('the expected total is what the last whole run of that command counted', async () => {
  const runs = [
    run({ commandKey: 'k', isDone: true, isInterrupted: true, startedAt: 30, counts: { passed: 900, failed: 0, skipped: 0, errored: 0 } }),
    run({ commandKey: 'k', isDone: true, startedAt: 20, counts: { passed: 1711, failed: 6, skipped: 56, errored: 0 } }),
    run({ commandKey: 'other', isDone: true, startedAt: 40, counts: { passed: 3, failed: 0, skipped: 0, errored: 0 } }),
  ]

  expect(expectedTotal(runs, 'k')).toBe(1773)
  expect(expectedTotal(runs, 'none')).toBe(undefined)
})

test('a finished run: what passed, failed and was skipped, and how long it took', async () => {
  const line = statusLine(
    [run({ isDone: true, isFailed: true, duration: '0:16:56', counts: { passed: 1711, failed: 6, skipped: 56, errored: 0 } })],
    NOW,
  )

  expect(line).toBe('pytest · ✓ 1,711 passed · ✕ 6 failed · ↷ 56 skipped · ⏱ 0:16:56')
})

test('a stopped run says where it stopped', async () => {
  const line = statusLine([run({ isDone: true, isInterrupted: true, fraction: 0.93, counts: { passed: 1650, failed: 6, skipped: 56, errored: 0 } })], NOW)

  expect(line).toBe('pytest · ■ stopped at 93% · ✕ 6')
})

test('nothing to say clears the line', async () => {
  expect(statusLine([], NOW)).toBe(undefined)
})

test('a buffered run uses elapsed time and calls out the pipe before any counts arrive', async () => {
  const before = run({
    cwd: '/repo', command: '.venv/bin/python -m pytest -q -rfE -p no:cacheprovider tests',
    isDone: true, startedAt: NOW - 2_000_000, endedAt: NOW - 1_000_000,
    counts: { passed: 1773, failed: 0, skipped: 0, errored: 0 },
  })
  const command = findTestCommand('pytest -q tests 2>&1 | tail -20', '/repo')!
  const duration = expectedDuration([before], command)
  expect(duration).toBe(1_000_000)
  expect(expectedDuration([before], findTestCommand('pytest tests/other', '/repo')!)).toBe(undefined)
  expect(expectedDuration([before], findTestCommand('pytest tests', '/other')!)).toBe(undefined)
  expect(expectedDuration([before], findTestCommand('pytest --ignore=tests/slow.py tests | tail -20', '/repo/.claude/worktrees/branch')!)).toBe(duration)
  expect(expectedDuration([{ ...before, exitCode: 143 }], command)).toBe(undefined)
  const live = run({ startedAt: NOW - 250_000, checkedAt: NOW, bufferedBy: command.bufferedBy, expectedDurationMs: duration })
  expect(progressOf(live)).toEqual({ fraction: 0.25, isEstimate: true })
  expect(statusLine([live], NOW)).toContain('~25%')
  expect(statusLine([live], NOW)).toContain('Output held by | tail -20')
  const quiet = run({ path: 'background.log', isBackground: true, expectedTotal: 1773 })
  expect(progressOf(quiet)).toEqual({ isEstimate: false })
  expect(statusLine([quiet], NOW)).toContain('No output yet')
})

test('a missing or permanently empty file expires as output not found', async () => {
  const waiting = run({ path: '/tmp/test.log', isBackground: true, startedAt: NOW, lastOutputAt: NOW })
  const grace = MISSING_LOG_MS
  for (const stat of [undefined, { kind: 'file', size: 0, mtimeMs: NOW }]) {
    const engine = { fs: { stat: async () => stat } } as unknown as EngineInterface
    expect((await follow(engine, waiting, NOW + grace - 1)).isDone).toBe(false)
    const ended = await follow(engine, waiting, NOW + grace)
    expect(ended.isDone).toBe(true)
    expect(ended.outputMissing).toBe(true)
    expect(statusOf(ended, NOW + grace).word).toBe('Output not found')
    expect(statusLine([ended], NOW + grace)).toContain('Output not found')
  }
})

test('background completion checks the captured output before giving up on a missing redirect', async () => {
  let captured = ''
  const engine = { fs: {
    stat: async (path: string) => path === '/tmp/capture.log' ? { kind: 'file', size: captured.length, mtimeMs: NOW } : undefined,
    read: async () => captured,
  } } as unknown as EngineInterface
  const waiting = run({ path: '/tmp/redirect.log', backgroundOutputPath: '/tmp/capture.log', isBackground: true, startedAt: NOW })
  expect((await follow(engine, waiting, NOW + 1000, true)).outputMissing).toBe(true)
  captured = '1 passed in 1.00s'
  const done = await follow(engine, waiting, NOW + 1000, true)
  expect(done.isDone).toBe(true)
  expect(done.counts.passed).toBe(1)
  expect(done.logUnavailable).toBe(true)
  expect(statusLine([done], NOW + 1000)).toContain('Redirected log could not be found')
})

test('a killed Claude capture settles a buffered run with no counts', async () => {
  const path = '/tmp/claude-task.output'
  const text = '\n[killed]\n'
  const engine = { fs: {
    stat: async () => ({ kind: 'file', size: text.length, mtimeMs: NOW }),
    read: async () => text,
  } } as unknown as EngineInterface
  const waiting = run({ path, backgroundOutputPath: path, isBackground: true, bufferedBy: '| tail -3' })
  for (const size of [0, text.length]) {
    const ended = await follow(engine, { ...waiting, size }, NOW)
    expect(ended).toMatchObject({ isDone: true, isInterrupted: true, endedAt: NOW })
    expect(ended.outputMissing).toBe(undefined)
    expect(statusOf(ended, NOW).word).toBe('Interrupted')
    expect(outputNotice(ended, NOW)).toBe(undefined)
  }
})

test('a killed Claude capture keeps counts already written, and only its final marker ends the run', async () => {
  const path = '/tmp/claude-task.output'
  let text = '[killed]\ntests/test_host.py .F [ 50%]\n'
  const engine = { fs: {
    stat: async () => ({ kind: 'file', size: text.length, mtimeMs: NOW }),
    read: async () => text,
  } } as unknown as EngineInterface
  const waiting = run({ path, backgroundOutputPath: path, isBackground: true })
  expect((await follow(engine, waiting, NOW)).isDone).toBe(false)
  text += '\n[killed]\n'
  expect((await follow(engine, { ...waiting, backgroundOutputPath: '/tmp/other.output' }, NOW)).isDone).toBe(false)
  const ended = await follow(engine, waiting, NOW)
  expect(ended).toMatchObject({ isDone: true, isInterrupted: true, counts: { passed: 1, failed: 1 } })
})

test('a killed task notification settles a task whose log never appeared', async () => {
  const engine = { fs: { stat: async () => undefined } } as unknown as EngineInterface
  const waiting = run({ path: '/tmp/task.output', isBackground: true })
  const ended = await follow(engine, waiting, NOW, true, true)
  expect(ended).toMatchObject({ isDone: true, isInterrupted: true, endedAt: NOW })
  expect(ended.outputMissing).toBe(undefined)
})

test('a file created near the end of the grace period is still read', async () => {
  let text = ''
  let exists = false
  const engine = { fs: {
    stat: async () => exists ? { kind: 'file', size: text.length, mtimeMs: NOW + 290_000 } : undefined,
    read: async () => text,
  } } as unknown as EngineInterface
  const waiting = run({ path: '/tmp/test.log', isBackground: true, startedAt: NOW, lastOutputAt: NOW })
  expect((await follow(engine, waiting, NOW + 289_000)).isDone).toBe(false)
  text = '1 passed in 1.00s'
  exists = true
  const done = await follow(engine, waiting, NOW + 290_000)
  expect(done.isDone).toBe(true)
  expect(done.counts.passed).toBe(1)
  expect(done.outputMissing).toBe(undefined)
})

test('a run RTK cut short says so, and history keeps no passing names', async () => {
  const parsed = parseLog(
    [' ✓ test/a.test.ts > a > works 1ms', '[RTK:PASSTHROUGH] Output truncated (9699 chars → 2000 chars)', ''].join('\n'),
    'rtk vitest --reporter=verbose',
  )
  const r = { ...absorb(run({ framework: 'vitest', frameworkLabel: 'Vitest' }), parsed, NOW, 10, NOW), isDone: true }

  expect(r.isTruncated).toBe(true)
  expect(r.passes).toEqual(['test/a.test.ts > a > works'])
  expect(outputNotice(r, NOW)).toContain('RTK')
  expect(outputNotice({ ...r, isTruncated: undefined }, NOW)).toBe(undefined)
  expect('passes' in compactRun(r)).toBe(false)
})

test('large captures retain the beginning and the complete lines at the end', async () => {
  const half = 2 * 1024 * 1024
  const size = 2 * half + 200
  const ranges: { offset: number; length: number }[] = []
  const fs = { read: async (_path: string, range: { offset: number; length: number }) => {
    ranges.push(range)
    return range.offset === 0 ? 'first line' : 'partial line\nlast line'
  } }
  expect(await readLog({ fs }, '/tmp/capture', size)).toBe('first line\nlast line')
  expect(ranges).toEqual([{ offset: 0, length: half }, { offset: size - half, length: half }])
  expect(await readLog({ fs }, '/tmp/empty', 0)).toBe('first line')
  expect(ranges.at(-1)).toEqual({ offset: 0, length: 1 })
})

test('a rotated log resets counters and a quiet complete run finishes', async () => {
  const text = 'test_host.py . [100%]\n'
  let modified = NOW
  const engine = { fs: {
    stat: async () => ({ kind: 'file', size: text.length, mtimeMs: modified }),
    read: async () => text,
  } } as unknown as EngineInterface
  const old = run({ command: 'pytest', path: '/tmp/test.log', size: text.length + 100, counts: { passed: 12, failed: 0, skipped: 0, errored: 0 }, expectedTotal: 12 })
  const fresh = await follow(engine, old, NOW)
  expect(fresh).toMatchObject({ startedAt: NOW, expectedTotal: 12, counts: { passed: 1 }, fraction: 1, isDone: false })
  expect((await follow(engine, fresh, NOW + 1000)).isDone).toBe(false)
  modified = NOW + QUIET_MS + 1
  const quiet = await follow(engine, fresh, modified)
  expect(quiet).toMatchObject({ isDone: true, endedAt: modified })
})

test('run descriptions distinguish progress, completed counts and missing output', async () => {
  const failed = run({ fraction: 0.43, counts: { passed: 2, failed: 1, skipped: 0, errored: 0 },
    failures: [{ name: 'test_read', where: 'read.py:10', message: 'Not readable' }, { name: 'test_write' }] })
  expect(headline(failed)).toBe('pytest · 43% · 1 failed')
  expect(headline({ ...failed, isDone: true })).toBe('pytest · ✕ 1 failed')
  expect(headline(run({ isDone: true }))).toBe('pytest · ✓ 0 passed')
  expect(headline(run({ outputMissing: true }))).toBe('pytest · Output not found')
  expect(headline(run({ isTruncated: true }))).toBe('pytest · Output truncated by RTK')
  expect(failureReport(failed, 1)).toBe('- test_read (read.py:10): Not readable\n- and 1 more')
  expect(failureReport(failed)).toContain('- test_write')
  expect(statusOf({ ...failed, path: '/tmp/test.log' }, NOW).word).toBe('No new output')
  expect(statusLine([run({ isDone: true, isTruncated: true, counts: failed.counts })], NOW)).toContain('Output truncated by RTK')
  expect(statusLine([run({ isDone: true, isInterrupted: true, counts: failed.counts })], NOW)).toBe('pytest · ■ stopped · ✕ 1')
})

test('history windows deduplicate session runs and filter by agent and outcome', async () => {
  const recent = run({ id: 'recent', startedAt: NOW - 1000, isDone: true, agentLabel: 'Verifier' })
  const older = run({ id: 'older', startedAt: NOW - 2 * 86_400_000, isDone: true, isFailed: true })
  const f = { window: 'day', agent: '', status: 'all' } as const
  expect(isRun(recent)).toBe(true)
  for (const value of [null, false, {}, { ...recent, isFailed: null }, { ...recent, counts: undefined }]) expect(isRun(value)).toBe(false)
  expect(inWindow([recent], [older, recent], f, NOW)).toEqual([recent])
  expect(inWindow([], [older, recent], { ...f, window: 'week' }, NOW)).toEqual([recent, older])
  expect(inWindow([recent], [older], { ...f, window: 'session' }, NOW)).toEqual([recent])
  expect(matches(older, { ...f, status: 'failed' }, NOW)).toBe(true)
  expect(matches(recent, { ...f, status: 'passed', agent: 'Verifier' }, NOW)).toBe(true)
  expect(matches(recent, { ...f, agent: 'Claude' }, NOW)).toBe(false)
  expect(matches(run({}), { ...f, status: 'running' }, NOW)).toBe(true)
})

test('live estimates and compact history preserve the useful runs and names', async () => {
  const running = run({ startedAt: NOW - 10_000, expectedDurationMs: 30_000 })
  expect(remainingOf(running, NOW)).toBe(20_000)
  expect(remainingOf(running, NOW + 90_000)).toBe(undefined)
  expect(remainingOf(run({ isDone: true }), NOW)).toBe(undefined)
  expect(Math.round(remainingOf(run({ samples: [{ at: 0, done: 1, fraction: 0.1 }, { at: 6000, done: 3, fraction: 0.4 }] }), NOW)!)).toBe(12_000)
  const old = run({ cwd: '/repo', startedAt: NOW - 100, failures: [{ name: 'important' }] })
  const finished = run({ cwd: '/repo', startedAt: NOW, isDone: true, passes: ['x'.repeat(2000), 'sample', 'important'], counts: { passed: 3, failed: 0, skipped: 0, errored: 0 } })
  expect(compactRun(finished, [old]).passes).toEqual(['important', 'sample'])
  expect(compactRun({ ...finished, isInterrupted: true }, [old]).passes).toBe(undefined)
  expect(statusOf({ ...finished, isTruncated: true }, NOW).word).toBe('Output truncated')
})

test('a temporarily unreadable log stays running and two runs show their combined activity', async () => {
  const path = '/tmp/background.output'
  const waiting = run({ path, backgroundOutputPath: path, isBackground: true, size: 5, startedAt: NOW - 1000, lastOutputAt: NOW - 1000 })
  let exists = false
  const engine = { fs: {
    stat: async () => {
      if (!exists) throw new Error('Not created yet')
      return { kind: 'file', size: 5, mtimeMs: NOW }
    },
    read: async () => { throw new Error('The log rotated') },
  } } as unknown as EngineInterface
  expect((await follow(engine, waiting, NOW)).isDone).toBe(false)
  exists = true
  expect((await follow(engine, waiting, NOW)).isDone).toBe(false)
  expect((await follow(engine, { ...waiting, size: 0 }, NOW)).isDone).toBe(false)
  const measured = run({ total: 5, counts: { passed: 3, failed: 0, skipped: 0, errored: 0 } })
  expect(progressOf(measured)).toEqual({ fraction: 0.6, isEstimate: false })
  expect(statusLine([measured, waiting], NOW)).toContain('+1 running')
})
