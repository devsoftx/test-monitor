import { expect, test } from 'claude-code/testing'

import type { Run } from '../types'
import { expectedTotal, newRun, progressOf, statusLine } from './runs'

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
