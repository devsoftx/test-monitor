import { COLORS } from './charts'

/**
 * Small SVG icons for the pane. Each is a whole document, since an Svg
 * element draws one source; and mid-tone, as the charts are, so one drawing
 * reads on a light pane and a dark one.
 */

export type IconKind =
  | 'passed'
  | 'failed'
  | 'errored'
  | 'skipped'
  | 'running'
  | 'interrupted'
  | 'quiet'
  | 'files'

const MUTED = '#8b949e'
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif"

function svg(size: number, body: string, view = 16): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${view} ${view}">${body}</svg>`
}

const WHITE_STROKE = 'fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"'

/** An outcome's icon. Muted, it is drawn grey: a count of zero. */
export function statusIcon(kind: IconKind, size = 16, isMuted = false): string {
  const color = (c: string) => (isMuted ? MUTED : c)
  const faint = isMuted ? ' opacity="0.55"' : ''
  switch (kind) {
    case 'passed':
      return svg(size, `<g${faint}><circle cx="8" cy="8" r="7.5" fill="${color(COLORS.passed)}"/><path d="M4.6 8.3 7 10.6 11.4 5.7" ${WHITE_STROKE}/></g>`)
    case 'failed':
      return svg(size, `<g${faint}><circle cx="8" cy="8" r="7.5" fill="${color(COLORS.failed)}"/><path d="M5.4 5.4 10.6 10.6M10.6 5.4 5.4 10.6" ${WHITE_STROKE}/></g>`)
    case 'errored':
      return svg(
        size,
        `<g${faint}><path d="M8 1.2 15.2 14.2H.8Z" fill="${color(COLORS.errored)}" stroke="${color(COLORS.errored)}" stroke-width="1" stroke-linejoin="round"/>` +
          `<path d="M8 6v3.6" ${WHITE_STROKE}/><circle cx="8" cy="12" r="1" fill="#fff"/></g>`,
      )
    case 'skipped':
      return svg(size, `<g${faint}><circle cx="8" cy="8" r="7.5" fill="${color(COLORS.skipped)}"/><path d="M5 5.2 7.8 8 5 10.8M8.6 5.2 11.4 8 8.6 10.8" ${WHITE_STROKE}/></g>`)
    case 'running':
      return svg(
        size,
        `<circle cx="8" cy="8" r="6.2" fill="none" stroke="${COLORS.track}" stroke-width="2.6"/>` +
          `<circle cx="8" cy="8" r="6.2" fill="none" stroke="${COLORS.running}" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="11 28">` +
          `<animateTransform attributeName="transform" type="rotate" from="0 8 8" to="360 8 8" dur="1.1s" repeatCount="indefinite"/></circle>`,
      )
    case 'interrupted':
      return svg(size, `<circle cx="8" cy="8" r="7.5" fill="${COLORS.errored}"/><rect x="5.3" y="5.3" width="5.4" height="5.4" rx="1" fill="#fff"/>`)
    case 'quiet':
      return svg(size, `<circle cx="8" cy="8" r="6.6" fill="none" stroke="${COLORS.errored}" stroke-width="1.8"/><path d="M8 4.6V8l2.4 1.6" fill="none" stroke="${COLORS.errored}" stroke-width="1.8" stroke-linecap="round"/>`)
    case 'files':
      return svg(
        size,
        `<g${faint}><path d="M3.5 1.2h6l3 3v10.6h-9Z" fill="${color(COLORS.running)}"/>` +
          `<path d="M9.5 1.2v3h3" fill="none" stroke="#fff" stroke-width="1.1" stroke-linejoin="round" opacity="0.8"/>` +
          `<path d="M5.6 8.2h4.8M5.6 10.6h4.8M5.6 13h3" stroke="#fff" stroke-width="1.1" stroke-linecap="round" opacity="0.85"/></g>`,
      )
  }
}

type Badge = { mono: string; bg: string; fg: string }

/**
 * A monogram on the language's usual colour (the colours code hosts use for
 * them). Plain letters on a tile, not the languages' logos.
 */
const LANGUAGES: Record<string, Badge> = {
  Python: { mono: 'Py', bg: '#3572A5', fg: '#ffffff' },
  JavaScript: { mono: 'JS', bg: '#F1E05A', fg: '#24292f' },
  TypeScript: { mono: 'TS', bg: '#3178C6', fg: '#ffffff' },
  Go: { mono: 'Go', bg: '#00ADD8', fg: '#ffffff' },
  Rust: { mono: 'Rs', bg: '#DEA584', fg: '#24292f' },
  Java: { mono: 'Jv', bg: '#B07219', fg: '#ffffff' },
  'Java/Kotlin': { mono: 'Kt', bg: '#A97BFF', fg: '#ffffff' },
  'C#': { mono: 'C#', bg: '#178600', fg: '#ffffff' },
  Ruby: { mono: 'Rb', bg: '#CC342D', fg: '#ffffff' },
  PHP: { mono: 'php', bg: '#4F5D95', fg: '#ffffff' },
  Swift: { mono: 'Sw', bg: '#F05138', fg: '#ffffff' },
  'C++': { mono: 'C++', bg: '#F34B7D', fg: '#ffffff' },
  'C/C++': { mono: 'C', bg: '#5C6BC0', fg: '#ffffff' },
  Elixir: { mono: 'Ex', bg: '#6E4A7E', fg: '#ffffff' },
  Dart: { mono: 'Dt', bg: '#00B4AB', fg: '#ffffff' },
  R: { mono: 'R', bg: '#198CE7', fg: '#ffffff' },
  Lua: { mono: 'Lua', bg: '#2C2D72', fg: '#ffffff' },
  Zig: { mono: 'Zig', bg: '#EC915C', fg: '#24292f' },
  Julia: { mono: 'Jl', bg: '#A270BA', fg: '#ffffff' },
}

/** Runners that drive a browser or an app's screen. */
const UI_RUNNERS = new Set(['playwright', 'cypress', 'wdio'])

/** A flask: the badge of a run whose language is not known yet. */
const FLASK =
  `<path d="M12.2 7.5h7.6M13.6 7.5v6.2L8.4 22.6a2.2 2.2 0 0 0 1.9 3.3h15.4a2.2 2.2 0 0 0 1.9-3.3l-5.2-8.9V7.5" ` +
  `fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" transform="translate(-2 -1)"/>` +
  `<path d="M10.6 20.4h12.8l2.2 3.8H8.4Z" fill="#fff" opacity="0.75" transform="translate(-2 -1)"/>`

/** A browser window, the corner mark of a UI runner. */
function browserMark(at: number, size: number): string {
  const w = size
  const h = size * 0.78
  return (
    `<g transform="translate(${at} ${at + size - h})">` +
    `<rect width="${w}" height="${h}" rx="2.2" fill="#ffffff" stroke="#24292f" stroke-width="1.2"/>` +
    `<path d="M0 ${h * 0.32}H${w}" stroke="#24292f" stroke-width="1.2"/>` +
    `<circle cx="${w * 0.17}" cy="${h * 0.17}" r="0.9" fill="${COLORS.failed}"/>` +
    `<circle cx="${w * 0.32}" cy="${h * 0.17}" r="0.9" fill="${COLORS.errored}"/>` +
    `<circle cx="${w * 0.47}" cy="${h * 0.17}" r="0.9" fill="${COLORS.passed}"/>` +
    `</g>`
  )
}

/** The run's language as a tile, marked when its runner drives a UI. */
export function languageBadge(framework: string, language: string, size = 32): string {
  const badge = LANGUAGES[language]
  const tile = `<rect x="0" y="0" width="32" height="32" rx="7" fill="${badge?.bg ?? '#6e7781'}"/>`
  const isUi = UI_RUNNERS.has(framework)
  let face: string
  if (badge) {
    // With the browser mark in its corner, the letters move up and left to clear it.
    const fontSize = (badge.mono.length > 2 ? 11.5 : 14) * (isUi ? 0.85 : 1)
    const at = isUi ? 12.5 : 16
    face =
      `<text x="${at}" y="${at}" dominant-baseline="central" text-anchor="middle" ` +
      `font-family="${FONT}" font-size="${fontSize}" font-weight="800" letter-spacing="-0.3" fill="${badge.fg}">${badge.mono}</text>`
  } else {
    face = FLASK
  }
  const mark = isUi ? browserMark(17, 14) : ''
  return svg(size, tile + face + mark, 32)
}

export type MetaKind = 'clock' | 'calendar' | 'agent' | 'subagent' | 'branch' | 'tests' | 'pie' | 'tag' | 'chart'

const LINE = `fill="none" stroke="${MUTED}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"`

/** The grey line icons beside a table's values, as the reference has them. */
export function metaIcon(kind: MetaKind, size = 14): string {
  switch (kind) {
    case 'clock':
      return svg(size, `<circle cx="8" cy="8" r="6.3" ${LINE}/><path d="M8 4.6V8l2.3 1.5" ${LINE}/>`)
    case 'calendar':
      return svg(size, `<rect x="2.2" y="3.2" width="11.6" height="10.6" rx="1.6" ${LINE}/><path d="M2.2 6.6h11.6M5.4 1.8v2.6M10.6 1.8v2.6" ${LINE}/>`)
    case 'agent':
      return svg(
        size,
        `<rect x="3" y="4.6" width="10" height="8.6" rx="2.4" ${LINE}/><path d="M8 4.6V2.4" ${LINE}/><circle cx="8" cy="2" r="0.9" fill="${MUTED}"/>` +
          `<circle cx="6" cy="8.6" r="1" fill="${MUTED}"/><circle cx="10" cy="8.6" r="1" fill="${MUTED}"/><path d="M6.4 11h3.2" ${LINE}/>`,
      )
    case 'subagent':
      return svg(
        size,
        `<rect x="1.6" y="5.4" width="7.6" height="6.6" rx="1.8" ${LINE}/><circle cx="4" cy="8.6" r="0.8" fill="${MUTED}"/><circle cx="6.8" cy="8.6" r="0.8" fill="${MUTED}"/>` +
          `<rect x="9.8" y="2.4" width="4.8" height="4.2" rx="1.2" ${LINE}/><path d="M9.2 8.4h2.6V6.6" ${LINE}/>`,
      )
    case 'branch':
      return svg(size, `<circle cx="4.5" cy="3.4" r="1.6" ${LINE}/><circle cx="4.5" cy="12.6" r="1.6" ${LINE}/><circle cx="11.5" cy="5" r="1.6" ${LINE}/><path d="M4.5 5v6M11.5 6.6c0 3-7 2.2-7 4.4" ${LINE}/>`)
    case 'tests':
      return svg(size, `<path d="M3.5 1.6h6l3 3v9.8h-9Z" ${LINE}/><path d="M9.5 1.6v3h3M5.6 8.4l1.4 1.4 3-3" ${LINE}/>`)
    case 'pie':
      return svg(size, `<path d="M8 1.8A6.2 6.2 0 1 0 14.2 8H8Z" fill="${MUTED}"/><path d="M9.6 1.4a6 6 0 0 1 5 5H9.6Z" fill="${MUTED}" opacity="0.55"/>`)
    case 'tag':
      return svg(size, `<path d="M1.8 2.6v4.6l7 7 5.4-5.4-7-7H2.6a.8.8 0 0 0-.8.8Z" ${LINE}/><circle cx="5" cy="5.4" r="1.1" fill="${MUTED}"/>`)
    case 'chart':
      return svg(size, `<path d="M2 13.6h12M4 11V8M7 11V4.6M10 11V7M13 11V3" ${LINE}/>`)
  }
}

/** A coloured dot: an agent's last word, in the sources card. */
export function dot(color: string, size = 10, isPulsing = false): string {
  const pulse = isPulsing
    ? `<circle cx="8" cy="8" r="4" fill="${color}" opacity="0.35"><animate attributeName="r" values="4;7.5;4" dur="1.6s" repeatCount="indefinite"/></circle>`
    : ''
  return svg(size, `${pulse}<circle cx="8" cy="8" r="4.6" fill="${color}"/>`)
}
