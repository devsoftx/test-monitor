import { expect, test } from 'claude-code/testing'

import type { Run } from '../types'
import { findTestCommand } from './command'
import { parseLog } from './parse'
import { absorb, compactRun, expectedDuration, expectedTotal, follow, MISSING_LOG_MS, newRun, outputNotice, progressOf, statusLine, statusOf } from './runs'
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
