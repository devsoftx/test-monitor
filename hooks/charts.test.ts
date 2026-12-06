import { expect, test } from 'claude-code/testing'

import { liveLines } from './charts'
import { thin } from './runs'

test('the live chart draws one line per outcome, each ending in its count, on a labelled scale', async () => {
  const svg = liveLines(
    [
      { at: 0, passed: 0, failed: 0, skipped: 0 },
      { at: 60_000, passed: 911, failed: 7, skipped: 25 },
    ],
    1773,
  )

  expect((svg.match(/<polyline /g) ?? []).length).toBe(3)
  for (const end of ['>911<', '>7<', '>25<', '>√ scale<', 'stroke-dasharray="4 3"']) expect(svg).toContain(end)
})

test('before two readings the live chart says it waits', async () => {
  expect(liveLines([{ at: 0, passed: 0, failed: 0, skipped: 0 }])).toContain('Waiting for the first results')
})

test('thinning keeps the first point and the newest half whole', async () => {
  const kept = thin(Array.from({ length: 10 }, (_, i) => i), 8)

  expect(kept).toEqual([0, 2, 4, 5, 6, 7, 8, 9])
})
