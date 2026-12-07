import { expect, test } from 'claude-code/testing'
import { ago, basename, compact, stamp, stopwatch } from './format'

test('relative and stopwatch labels change units at the expected boundaries', async () => {
  expect([-500, 60_000, 120_000, 3_600_000, 7_200_000, 86_400_000, 172_800_000].map(ago)).toEqual([
    'just now', '1 minute ago', '2 minutes ago', '1 hour ago', '2 hours ago', 'yesterday', '2 days ago',
  ])
  expect([-1, 65_900, 3_723_000].map(stopwatch)).toEqual(['00:00', '01:05', '1:02:03'])
})

test('chart labels compact numbers and prefer the time for recent runs', async () => {
  const at = new Date(2025, 0, 2, 7, 4).getTime()
  expect(stamp(at, at + 1)).toBe('07:04')
  expect(stamp(at, at + 86_400_000)).toBe('01/02')
  expect([950, 1000, 3500, 110_999, 1_000_000, 2_100_000].map(compact)).toEqual(['950', '1K', '3.5K', '111K', '1M', '2.1M'])
  expect(basename('/repo/web/')).toBe('web')
})
