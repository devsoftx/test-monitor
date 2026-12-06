import type { Counts, Sample } from '../types'

/**
 * Mid-tone colors that read on a light and a dark pane alike: an SVG is drawn
 * as an image, so it cannot follow the theme.
 */
export const COLORS = {
  passed: '#2da44e',
  failed: '#e5534b',
  errored: '#d4843e',
  skipped: '#8b949e',
  running: '#4c8dff',
  track: 'rgba(139,148,158,0.22)',
  caption: '#8b949e',
} as const

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif"
const ORDER = ['passed', 'failed', 'errored', 'skipped'] as const

function esc(s: string): string {
  return s.replace(/[&<>"]/g, c => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;'))
}

export type RingInput = {
  counts: Counts
  total?: number
  fraction?: number
  isRunning: boolean
  center: string
  caption: string
  centerColor: string
}

/**
 * A donut of the run so far: each outcome's share of the tests, filled as far
 * as the run has got. With no way to tell how far (no total, no percent), a
 * turning arc says it is still going.
 */
export function ring(input: RingInput, size = 128): string {
  const c = size / 2
  const r = c - 10
  const stroke = 12
  const circ = 2 * Math.PI * r
  const done = ORDER.reduce((n, k) => n + input.counts[k], 0)
  let fill: number
  if (input.total) fill = Math.min(1, done / input.total)
  else if (input.fraction !== undefined) fill = input.fraction
  else fill = done > 0 ? 1 : 0
  const parts: string[] = [
    `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${COLORS.track}" stroke-width="${stroke}"/>`,
  ]
  let offset = 0
  for (const key of ORDER) {
    const n = input.counts[key]
    if (!n || !done) continue
    const len = (n / done) * fill * circ
    // A sliver still shows, so one failure among thousands is not lost; the
    // next arc starts after it, or it would be drawn over.
    const shown = Math.max(len, key === 'failed' || key === 'errored' ? 5 : key === 'skipped' ? 2 : 0)
    parts.push(
      `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${COLORS[key]}" stroke-width="${stroke}" ` +
        `stroke-dasharray="${shown.toFixed(2)} ${(circ - shown).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" ` +
        `transform="rotate(-90 ${c} ${c})"/>`,
    )
    offset += shown
  }
  if (input.isRunning && input.total === undefined && input.fraction === undefined) {
    const arc = circ * 0.16
    parts.push(
      `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${COLORS.running}" stroke-width="${stroke}" ` +
        `stroke-linecap="round" stroke-dasharray="${arc.toFixed(2)} ${(circ - arc).toFixed(2)}">` +
        `<animateTransform attributeName="transform" type="rotate" from="0 ${c} ${c}" to="360 ${c} ${c}" dur="1.6s" repeatCount="indefinite"/>` +
        `</circle>`,
    )
  }
  parts.push(
    `<text x="${c}" y="${c + 3}" text-anchor="middle" font-family="${FONT}" font-size="${size * 0.2}" font-weight="700" fill="${input.centerColor}">${esc(input.center)}</text>`,
    `<text x="${c}" y="${c + size * 0.16}" text-anchor="middle" font-family="${FONT}" font-size="${size * 0.085}" fill="${COLORS.caption}">${esc(input.caption)}</text>`,
  )
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${parts.join('')}</svg>`
}

/** Tests finished per second between consecutive samples. */
export function rates(samples: readonly Sample[]): number[] {
  const out: number[] = []
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]
    const b = samples[i]
    if (!a || !b) continue
    const seconds = (b.at - a.at) / 1000
    if (seconds > 0) out.push(Math.max(0, (b.done - a.done) / seconds))
  }
  return out
}

/** The rate over the last `windowMs`, steadier than the last step alone. */
export function throughput(samples: readonly Sample[], windowMs = 30_000): number | undefined {
  const last = samples.at(-1)
  if (!last) return undefined
  const first = samples.find(s => last.at - s.at <= windowMs) ?? last
  const seconds = (last.at - first.at) / 1000
  return seconds >= 4 ? (last.done - first.done) / seconds : undefined
}

/** Time left at the pace of the last few minutes, by how far the run says it is. */
export function eta(samples: readonly Sample[], windowMs = 180_000): number | undefined {
  const last = samples.at(-1)
  if (last?.fraction === undefined || last.fraction >= 1) return undefined
  const first = samples.find(s => s.fraction !== undefined && last.at - s.at <= windowMs)
  if (!first || first.fraction === undefined) return undefined
  const moved = last.fraction - first.fraction
  const took = last.at - first.at
  if (moved <= 0 || took < 6000) return undefined
  return ((1 - last.fraction) * took) / moved
}

/** A throughput chart: an area under a line, its last point marked. */
export function sparkline(values: readonly number[], width = 280, height = 48): string {
  const pad = 4
  const max = Math.max(...values, 0.0001)
  const step = values.length > 1 ? (width - pad * 2) / (values.length - 1) : 0
  const pts = values.map((v, i) => [pad + i * step, height - pad - (v / max) * (height - pad * 2)] as const)
  const line = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  const first = pts[0]
  const end = pts.at(-1)
  if (!first || !end) return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>`
  const area = `M${first[0].toFixed(1)},${height - pad} L${line.replace(/ /g, ' L')} L${end[0].toFixed(1)},${height - pad} Z`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<line x1="${pad}" y1="${height - pad}" x2="${width - pad}" y2="${height - pad}" stroke="${COLORS.track}" stroke-width="1"/>` +
    `<path d="${area}" fill="${COLORS.running}" fill-opacity="0.16"/>` +
    `<polyline points="${line}" fill="none" stroke="${COLORS.running}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>` +
    `<circle cx="${end[0].toFixed(1)}" cy="${end[1].toFixed(1)}" r="3" fill="${COLORS.running}"/>` +
    `</svg>`
  )
}

const BARS = '▁▂▃▄▅▆▇█'

/** The same chart as characters, for the terminal. */
export function blocks(values: readonly number[]): string {
  const max = Math.max(...values, 0.0001)
  return values.map(v => BARS[Math.min(BARS.length - 1, Math.floor((v / max) * (BARS.length - 1)))] ?? '▁').join('')
}

/** A bar of `width` cells, filled by outcome, for the terminal. */
export function bar(counts: Counts, fill: number, width = 30): string {
  const done = ORDER.reduce((n, k) => n + counts[k], 0)
  const cells = Math.round(Math.max(0, Math.min(1, fill)) * width)
  const failedCells = done ? Math.min(cells, Math.ceil(((counts.failed + counts.errored) / done) * cells)) : 0
  return '█'.repeat(cells - failedCells) + '▓'.repeat(failedCells) + '░'.repeat(width - cells)
}

/** `42 s`, `3 min 5 s`, `1 h 4 min`. */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`
  return `${Math.floor(m / 60)} h ${m % 60} min`
}

export type Segment = { value: number; color: string }

/** A donut of shares, the biggest number in its middle: the overview's runs at a glance. */
export function donut(segments: readonly Segment[], center: string, caption: string, subcaption: string, size = 150): string {
  const c = size / 2
  const r = c - 12
  const stroke = 13
  const circ = 2 * Math.PI * r
  const total = segments.reduce((n, s) => n + s.value, 0)
  const parts: string[] = [
    `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${COLORS.track}" stroke-width="${stroke}"/>`,
  ]
  let offset = 0
  for (const s of segments) {
    if (!s.value || !total) continue
    const len = Math.max((s.value / total) * circ, 5)
    parts.push(
      `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${s.color}" stroke-width="${stroke}" ` +
        `stroke-dasharray="${len.toFixed(2)} ${(circ - len).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" ` +
        `transform="rotate(-90 ${c} ${c})"/>`,
    )
    offset += len
  }
  parts.push(
    `<text x="${c}" y="${c - size * 0.15}" text-anchor="middle" font-family="${FONT}" font-size="${size * 0.068}" font-weight="600" letter-spacing="0.6" fill="${COLORS.caption}">${esc(caption.toUpperCase())}</text>`,
    // A grey between the themes' text colours: the drawing cannot follow the theme.
    `<text x="${c}" y="${c + size * 0.07}" text-anchor="middle" font-family="${FONT}" font-size="${size * 0.21}" font-weight="700" fill="#768390">${esc(center)}</text>`,
    `<text x="${c}" y="${c + size * 0.21}" text-anchor="middle" font-family="${FONT}" font-size="${size * 0.075}" font-weight="600" fill="${subcaption.startsWith('0 ') ? COLORS.passed : COLORS.failed}">${esc(subcaption)}</text>`,
  )
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${parts.join('')}</svg>`
}

export type RunBar = {
  passed: number
  failed: number
  skipped: number
  isRunning: boolean
  fraction?: number
  tick: string
  title: string
}

/**
 * One bar per run, oldest at the left: each the run's own 100%, passed below
 * and failed on top, as the reference's daily bars are. An agent's
 * fix-and-rerun loop reads as red tops shrinking to none.
 */
export function runBars(bars: readonly RunBar[], width = 760, height = 170): string {
  const left = 30
  const right = 8
  const top = 8
  const bottom = 24
  const plotH = height - top - bottom
  const plotW = width - left - right
  const slot = bars.length ? plotW / bars.length : plotW
  const barW = Math.max(3, Math.min(22, slot * 0.62))
  const parts: string[] = []
  for (const pct of [0, 25, 50, 75, 100]) {
    const y = top + plotH - (pct / 100) * plotH
    parts.push(
      `<line x1="${left}" y1="${y.toFixed(1)}" x2="${width - right}" y2="${y.toFixed(1)}" stroke="${COLORS.track}" stroke-width="1"/>`,
      `<text x="${left - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-family="${FONT}" font-size="10" fill="${COLORS.caption}">${pct}%</text>`,
    )
  }
  const every = Math.max(1, Math.ceil(bars.length / 9))
  bars.forEach((b, i) => {
    const x = left + i * slot + (slot - barW) / 2
    const done = b.passed + b.failed + b.skipped
    const filled = b.isRunning ? (b.fraction ?? 1) : 1
    const h = (n: number) => (done ? (n / done) * filled * plotH : 0)
    // A failure among thousands still shows: its sliver is at least 3px.
    const failH = b.failed ? Math.max(3, h(b.failed)) : 0
    const skipH = b.skipped ? Math.max(1.5, h(b.skipped)) : 0
    const passH = Math.max(0, filled * plotH - failH - skipH) * (done ? 1 : 0)
    let y = top + plotH
    const rect = (hh: number, color: string, extra = '') => {
      if (hh <= 0) return
      y -= hh
      parts.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${hh.toFixed(1)}" fill="${color}"${extra}/>`)
    }
    parts.push(`<g><title>${esc(b.title)}</title>`)
    if (b.isRunning) {
      parts.push(
        `<rect x="${x.toFixed(1)}" y="${top}" width="${barW.toFixed(1)}" height="${plotH}" fill="none" stroke="${COLORS.running}" stroke-width="1.2" stroke-dasharray="3 2"/>`,
      )
    }
    rect(passH, b.isRunning ? COLORS.running : COLORS.passed)
    rect(skipH, COLORS.skipped)
    rect(failH, COLORS.failed)
    parts.push('</g>')
    if (i % every === 0 || i === bars.length - 1) {
      parts.push(
        `<text x="${(x + barW / 2).toFixed(1)}" y="${height - 7}" text-anchor="middle" font-family="${FONT}" font-size="10" fill="${COLORS.caption}">${esc(b.tick)}</text>`,
      )
    }
  })
  if (!bars.length) {
    parts.push(
      `<text x="${width / 2}" y="${top + plotH / 2}" text-anchor="middle" font-family="${FONT}" font-size="12" fill="${COLORS.caption}">No runs in this span yet</text>`,
    )
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join('')}</svg>`
}

/** A filled trend line, as the reference's "recently run" card draws its count. */
export function area(values: readonly number[], color: string, width = 300, height = 64): string {
  if (values.length < 2) return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"/>`
  const max = Math.max(...values, 1)
  const step = width / (values.length - 1)
  const pts = values.map((v, i) => [i * step, height - 4 - (v / max) * (height - 10)] as const)
  // A smooth path through the points, so a handful of runs still reads as a trend.
  let d = `M${pts[0]?.[0] ?? 0},${(pts[0]?.[1] ?? height).toFixed(1)}`
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1] ?? [0, 0]
    const [x1, y1] = pts[i] ?? [0, 0]
    const mx = (x0 + x1) / 2
    d += ` C${mx.toFixed(1)},${y0.toFixed(1)} ${mx.toFixed(1)},${y1.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">` +
    `<path d="${d} L${width},${height} L0,${height} Z" fill="${color}" fill-opacity="0.18"/>` +
    `<path d="${d}" fill="none" stroke="${color}" stroke-width="2"/>` +
    `</svg>`
  )
}

export type LivePoint = { at: number; passed: number; failed: number; skipped: number }

/**
 * The live chart's size in CSS pixels, near the runs card's donut so the cards line up.
 * It is the most it takes: drawn with no size of its own, it scales down in a narrower card.
 */
export const LIVE_SIZE = { width: 300, height: 104 } as const

function compactCount(n: number): string {
  if (n < 1000) return String(Math.round(n))
  return n < 10_000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K` : `${Math.round(n / 1000)}K`
}

/**
 * Three lines over the run's time, one per outcome, climbing as tests finish:
 * passed, failed and skipped on one scale, up to the run's total when it is
 * known (a dashed line marks it). Each line ends in its count.
 *
 * The scale is a square root, and says so: on a straight one six failures
 * beside a thousand passes lie flat on the floor, and the failures are what
 * the person watching the agents looks for.
 */
export function liveLines(points: readonly LivePoint[], total?: number, width: number = LIVE_SIZE.width, height: number = LIVE_SIZE.height): string {
  const left = 34
  const right = 46
  const top = 10
  const bottom = 20
  const plotW = width - left - right
  const plotH = height - top - bottom
  const first = points[0]
  const last = points.at(-1)
  const parts: string[] = []
  const peak = Math.max(1, total ?? 0, ...points.map(p => Math.max(p.passed, p.failed, p.skipped)))
  const y = (v: number) => top + plotH - Math.sqrt(Math.max(0, v) / peak) * plotH
  for (const f of [0, 0.25, 0.5, 1]) {
    const yy = top + plotH - f * plotH
    parts.push(
      `<line x1="${left}" y1="${yy.toFixed(1)}" x2="${left + plotW}" y2="${yy.toFixed(1)}" stroke="${COLORS.track}" stroke-width="1"/>`,
      `<text x="${left - 6}" y="${(yy + 3.5).toFixed(1)}" text-anchor="end" font-family="${FONT}" font-size="10" fill="${COLORS.caption}">${compactCount(peak * f * f)}</text>`,
    )
  }
  if (total) {
    parts.push(
      `<line x1="${left}" y1="${y(total).toFixed(1)}" x2="${left + plotW}" y2="${y(total).toFixed(1)}" stroke="${COLORS.caption}" stroke-width="1" stroke-dasharray="4 3"/>`,
    )
  }
  if (!first || !last || points.length < 2) {
    parts.push(
      `<text x="${left + plotW / 2}" y="${top + plotH / 2}" text-anchor="middle" font-family="${FONT}" font-size="12" fill="${COLORS.caption}">Waiting for the first results</text>`,
    )
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join('')}</svg>`
  }
  const spanMs = Math.max(1, last.at - first.at)
  const x = (at: number) => left + ((at - first.at) / spanMs) * plotW
  const series = [
    ['skipped', COLORS.skipped],
    ['passed', COLORS.passed],
    ['failed', COLORS.failed],
  ] as const
  // End labels may collide when two counts are close: each moves down past the one above.
  const ends: { y: number; text: string; color: string }[] = []
  for (const [key, color] of series) {
    const line = points.map(p => `${x(p.at).toFixed(1)},${y(p[key]).toFixed(1)}`).join(' ')
    parts.push(
      `<polyline points="${line}" fill="none" stroke="${color}" stroke-width="${key === 'failed' ? 2.4 : 2}" stroke-linejoin="round" stroke-linecap="round"/>`,
      `<circle cx="${x(last.at).toFixed(1)}" cy="${y(last[key]).toFixed(1)}" r="3" fill="${color}"/>`,
    )
    ends.push({ y: y(last[key]), text: compactCount(last[key]), color })
  }
  ends.sort((a, b) => a.y - b.y)
  let floor = -Infinity
  for (const end of ends) {
    const yy = Math.max(end.y + 3.5, floor + 12)
    floor = yy
    parts.push(
      `<text x="${left + plotW + 6}" y="${yy.toFixed(1)}" font-family="${FONT}" font-size="11" font-weight="600" fill="${end.color}">${end.text}</text>`,
    )
  }
  const minutes = Math.round(spanMs / 60_000)
  parts.push(
    `<text x="${left}" y="${height - 5}" font-family="${FONT}" font-size="10" fill="${COLORS.caption}">start</text>`,
    `<text x="${left + plotW / 2}" y="${height - 5}" text-anchor="middle" font-family="${FONT}" font-size="10" fill="${COLORS.caption}">√ scale</text>`,
    `<text x="${left + plotW}" y="${height - 5}" text-anchor="end" font-family="${FONT}" font-size="10" fill="${COLORS.caption}">${minutes >= 1 ? `+${minutes} min` : `+${Math.round(spanMs / 1000)} s`}</text>`,
  )
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join('')}</svg>`
}
