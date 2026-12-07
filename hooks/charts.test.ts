import { expect, test } from 'claude-code/testing'

import { area, bar, blocks, COLORS, donut, eta, liveLines, rates, ring, runBars, span, sparkline, throughput } from './charts'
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

test('the ring distinguishes unknown progress, an estimate, and measured counts', async () => {
  const input = { counts: { passed: 0, failed: 0, errored: 0, skipped: 0 }, isRunning: true, center: '<0>', caption: '"tests" & time', centerColor: '#123456' }
  const waiting = ring(input)
  expect(waiting).toContain('animateTransform')
  expect(waiting).toContain('&lt;0&gt;')
  expect(waiting).toContain('&quot;tests&quot; &amp; time')
  const counts = { passed: 100, failed: 1, errored: 1, skipped: 1 }
  for (const chart of [ring({ ...input, counts, total: 200 }), ring({ ...input, counts, fraction: 0.5 }), ring({ ...input, counts, isRunning: false })]) {
    expect(chart).not.toContain('animateTransform')
    for (const color of [COLORS.passed, COLORS.failed, COLORS.errored, COLORS.skipped]) expect(chart).toContain(color)
  }
})

test('throughput and ETA need enough recent progress', async () => {
  const pts = [{ at: 0, done: 0, fraction: 0 }, { at: 10_000, done: 20, fraction: 0.25 }]
  expect(rates(pts)).toEqual([2])
  expect(rates([{ at: 0, done: 7 }, { at: 0, done: 1 }, { at: 1000, done: 0 }])).toEqual([0])
  expect(rates([pts[0]!, , pts[1]!] as typeof pts)).toEqual([])
  expect(throughput(pts)).toBe(2)
  expect(throughput(pts, 1000)).toBe(undefined)
  expect(throughput([])).toBe(undefined)
  expect(throughput(pts, -1)).toBe(undefined)
  expect(eta(pts)).toBe(30_000)
  expect(eta(pts, 1000)).toBe(undefined)
  expect(eta(pts, -1)).toBe(undefined)
  expect(eta([])).toBe(undefined)
  expect(eta([{ at: 0, done: 2, fraction: 1 }])).toBe(undefined)
  expect(eta([{ ...pts[0]!, fraction: 0.25 }, pts[1]!])).toBe(undefined)
})

test('charts have an empty state and retain outcome colors for populated runs', async () => {
  const input = { passed: 3, failed: 1, skipped: 1, isRunning: false, tick: '10:00', title: 'Test <suite>' }
  expect(runBars([])).toContain('No runs in this span yet')
  const trend = runBars([input, { ...input, passed: 0, failed: 0, skipped: 0, isRunning: true }, { ...input, isRunning: true, fraction: 0.5 }])
  expect(trend).toContain('Test &lt;suite&gt;')
  expect(trend).toContain('stroke-dasharray="3 2"')
  expect(trend).toContain(COLORS.failed)
  const crowded = runBars(Array.from({ length: 16 }, (_, i) => ({ ...input, tick: `T${i}` })))
  expect(crowded).toContain('>T15<')
  expect(crowded).not.toContain('>T13<')
  expect(donut([{ value: 3, color: COLORS.passed }, { value: 0, color: COLORS.failed }], '3', 'Runs', '0 failed')).toContain('>RUNS<')
  expect(donut([{ value: 1, color: COLORS.failed }], '1', 'Runs', '1 failed')).toContain(COLORS.failed)
  expect(sparkline([])).not.toContain('<path')
  expect(sparkline([1])).toContain('<circle')
  expect(sparkline([1, 2])).toContain('<polyline')
  expect(area([1], COLORS.passed)).not.toContain('<path')
  expect(area([1, 2, 1], COLORS.passed)).toContain(' C')
})

test('terminal charts and duration labels preserve thresholds', async () => {
  expect(blocks([0, 7, -1])).toBe('▁█▁')
  expect(bar({ passed: 3, failed: 1, skipped: 0, errored: 0 }, 0.5, 8)).toBe('███▓░░░░')
  expect(bar({ passed: 0, failed: 0, skipped: 0, errored: 0 }, -1, 3)).toBe('░░░')
  expect(bar({ passed: 0, failed: 0, skipped: 0, errored: 0 }, 0)).toBe('░'.repeat(30))
  expect([span(42_000), span(60_000), span(65_000), span(3_840_000)]).toEqual(['42 s', '1 min', '1 min 5 s', '1 h 4 min'])
  const svg = liveLines([{ at: 0, passed: 0, failed: 0, skipped: 0 }, { at: 121_000, passed: 16_000, failed: 1500, skipped: 0 }])
  for (const label of ['16K', '1.5K', '2 min']) expect(svg).toContain(label)
})
