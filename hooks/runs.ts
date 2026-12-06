import type { Color, EngineInterface } from 'claude-code'

import type { Filter, Run } from '../types'
import { COLORS, eta, span } from './charts'
import { stopwatch } from './format'
import type { IconKind } from './icons'
import { describe, fmt, parseLog, sum } from './parse'
import type { Parsed } from './parse'

export const TICK_MS = 2000
// Enough points for the whole run's lines: past this, every other older point goes.
const MAX_SAMPLES = 240
// After this long with no new output a run says so; if it had counted every
// test by then, it is over: a background command sends no word when it ends.
export const QUIET_MS = 120_000
// fs.read takes 4 MiB at most; a longer log is read as its first and last halves.
const WHOLE = 4 * 1024 * 1024
const HALF = 2 * 1024 * 1024

export function newRun(id: string, label: string, now: number, more: Partial<Run> = {}): Run {
  return {
    id,
    label,
    framework: '',
    frameworkLabel: 'Tests',
    language: '',
    startedAt: now,
    checkedAt: now,
    lastOutputAt: now,
    isLive: false,
    isDone: false,
    isFailed: false,
    isInterrupted: false,
    counts: { passed: 0, failed: 0, skipped: 0, errored: 0 },
    failures: [],
    size: 0,
    samples: [],
    ...more,
  }
}

/** Folds one read of the output into the run. */
export function absorb(run: Run, p: Parsed, now: number, size: number, outputAt: number): Run {
  const next: Run = {
    ...run,
    framework: p.framework,
    frameworkLabel: p.label,
    language: p.language,
    counts: p.counts,
    failures: p.failures,
    isFailed: p.isFailed,
    isDone: run.isDone || p.isDone,
    isInterrupted: run.isInterrupted || p.isInterrupted,
    size,
    lastOutputAt: outputAt,
    checkedAt: now,
  }
  for (const key of ['total', 'fraction', 'suites', 'current', 'summary', 'duration', 'exitCode'] as const) {
    if (p[key] === undefined) delete next[key]
    else Object.assign(next, { [key]: p[key] })
  }
  if (next.isDone && next.endedAt === undefined) next.endedAt = now
  return sampled(next, now)
}

export function sampled(run: Run, now: number): Run {
  const last = run.samples.at(-1)
  if (last && now - last.at < TICK_MS - 100) return run
  const { passed, failed, skipped, errored } = run.counts
  const sample = {
    at: now,
    done: sum(run.counts),
    passed,
    failed: failed + errored,
    skipped,
    ...(run.fraction === undefined ? {} : { fraction: run.fraction }),
  }
  return { ...run, samples: thin([...run.samples, sample]) }
}

/**
 * Keeps the first point and the recent ones whole, and every other point of
 * the older half: the live chart spans the whole run, its newest minutes in
 * full detail, the ETA and throughput windows untouched.
 */
export function thin<T>(samples: T[], max = MAX_SAMPLES): T[] {
  if (samples.length <= max) return samples
  const half = Math.floor(samples.length / 2)
  return [...samples.slice(0, half).filter((_, i) => i % 2 === 0), ...samples.slice(half)]
}

export async function readLog($: EngineInterface, path: string, size: number): Promise<string> {
  if (size <= WHOLE) return $.fs.read(path, { offset: 0, length: Math.max(size, 1) })
  const head = await $.fs.read(path, { offset: 0, length: HALF })
  const tail = await $.fs.read(path, { offset: size - HALF, length: HALF })
  return `${head}\n${tail.slice(tail.indexOf('\n') + 1)}`
}

/** Reads a followed log again if it changed. */
export async function follow($: EngineInterface, run: Run, now: number): Promise<Run> {
  if (!run.path) return run
  const stat = await $.fs.stat(run.path).catch(() => undefined)
  if (!stat || stat.kind !== 'file') return { ...run, checkedAt: now }
  const isRestart = stat.size < run.size
  if (!isRestart && stat.size === run.size && run.size > 0) {
    const isQuietEnd = !run.isLive && now - run.lastOutputAt > QUIET_MS && (run.fraction ?? 0) >= 1
    return isQuietEnd ? { ...run, isDone: true, endedAt: now, checkedAt: now } : sampled({ ...run, checkedAt: now }, now)
  }
  const base = isRestart
    ? newRun(run.id, run.label, now, { ...source(run), command: run.command, path: run.path, isLive: run.isLive })
    : run
  const text = await readLog($, run.path, stat.size)
  return absorb(base, parseLog(text, run.command), now, stat.size, stat.mtimeMs)
}

/** Who ran a run and where: kept when its log starts over. */
export function source(r: Run): Partial<Run> {
  const out: Partial<Run> = {}
  for (const key of ['agentLabel', 'agentType', 'agentId', 'project', 'branch', 'cwd', 'isBackground'] as const) {
    if (r[key] !== undefined) Object.assign(out, { [key]: r[key] })
  }
  return out
}

export function headline(r: Run): string {
  const parts = [r.frameworkLabel]
  if (r.fraction !== undefined && !r.isDone) parts.push(`${Math.floor(r.fraction * 100)}%`)
  const bad = r.counts.failed + r.counts.errored
  if (r.isDone) parts.push(bad ? `✕ ${fmt(bad)} failed` : `✓ ${fmt(r.counts.passed)} passed`)
  else if (bad) parts.push(`${fmt(bad)} failed`)
  return parts.join(' · ')
}

export function failureReport(r: Run, max = 30): string {
  const lines = r.failures.slice(0, max).map(f => {
    const where = f.where ? ` (${f.where})` : ''
    const why = f.message ? `: ${f.message}` : ''
    return `- ${f.name}${where}${why}`
  })
  if (r.failures.length > max) lines.push(`- and ${r.failures.length - max} more`)
  return lines.join('\n')
}

export type Status = {
  word: string
  key: 'running' | 'passed' | 'failed' | 'interrupted' | 'quiet'
  color: Color
  hex: string
  glyph: string
  icon: IconKind
}

export function statusOf(r: Run, now: number): Status {
  if (r.isInterrupted) {
    return { word: 'Interrupted', key: 'interrupted', color: 'warning', hex: COLORS.errored, glyph: '■', icon: 'interrupted' }
  }
  if (!r.isDone) {
    if (r.path && !r.isLive && now - r.lastOutputAt > QUIET_MS) {
      const word = `Quiet for ${span(now - r.lastOutputAt)}`
      return { word, key: 'quiet', color: 'warning', hex: COLORS.errored, glyph: '◌', icon: 'quiet' }
    }
    return { word: 'Running', key: 'running', color: 'suggestion', hex: COLORS.running, glyph: '●', icon: 'running' }
  }
  return r.isFailed
    ? { word: 'Failed', key: 'failed', color: 'error', hex: COLORS.failed, glyph: '✕', icon: 'failed' }
    : { word: 'Passed', key: 'passed', color: 'success', hex: COLORS.passed, glyph: '✓', icon: 'passed' }
}

/** What a finished run keeps across sessions: no samples, the first failures. */
export function compactRun(r: Run): Run {
  return { ...r, samples: [], failures: r.failures.slice(0, 25) }
}

export function isRun(v: unknown): v is Run {
  if (!v || typeof v !== 'object') return false
  const r = v as Partial<Run>
  return typeof r.id === 'string' && typeof r.startedAt === 'number' && typeof r.counts === 'object' && Array.isArray(r.failures)
}

export const WINDOW_MS: Record<Filter['window'], number> = { session: Infinity, day: 24 * 3600_000, week: 7 * 24 * 3600_000 }

/** The runs a filter keeps, newest first; the session's own come before any stored copy. */
export function inWindow(session: readonly Run[], history: readonly Run[], f: Filter, now: number): Run[] {
  const ids = new Set(session.map(r => r.id))
  const pool = f.window === 'session' ? [...session] : [...session, ...history.filter(r => !ids.has(r.id))]
  const since = f.window === 'session' ? -Infinity : now - WINDOW_MS[f.window]
  return pool.filter(r => r.startedAt >= since).sort((a, b) => b.startedAt - a.startedAt)
}

export function matches(r: Run, f: Filter, now: number): boolean {
  if (f.agent && (r.agentLabel ?? 'Claude') !== f.agent) return false
  const key = statusOf(r, now).key
  if (f.status === 'running') return key === 'running' || key === 'quiet'
  if (f.status === 'failed') return key === 'failed' || key === 'interrupted'
  if (f.status === 'passed') return key === 'passed'
  return true
}

export function durationOf(r: Run, now: number): number {
  return (r.isDone ? (r.endedAt ?? r.checkedAt) : now) - r.startedAt
}

export { describe }

/**
 * A ten-cell meter of how far a run has got: `■■■■■■□□□□`. The two squares
 * come from one font at one size, so they line up in the app's text; `▰▱`
 * did not (the app draws them from two fonts, of two sizes).
 */
export function meter(fraction: number, cells = 10): string {
  const filled = Math.max(0, Math.min(cells, Math.round(fraction * cells)))
  return '■'.repeat(filled) + '□'.repeat(cells - filled)
}

/**
 * How far a run is, and whether that is a guess. Before a runner prints its
 * own progress (pytest -q prints its first percent after 72 tests), the guess
 * is the tests done against what the same command counted last time.
 */
export function progressOf(r: Run): { fraction?: number; isEstimate: boolean } {
  const done = sum(r.counts)
  if (r.isDone) return r.fraction === undefined ? { isEstimate: false } : { fraction: r.fraction, isEstimate: false }
  if (r.fraction !== undefined) return { fraction: r.fraction, isEstimate: false }
  if (r.total) return { fraction: Math.min(1, done / r.total), isEstimate: false }
  if (r.expectedTotal) return { fraction: Math.min(0.99, done / r.expectedTotal), isEstimate: true }
  return { isEstimate: false }
}

/**
 * The status line, left of the model's name: plain text with the app's own
 * label before it, so symbols carry what colour cannot. The newest running
 * run, else the newest run.
 */
export function statusLine(list: readonly Run[], now: number): string | undefined {
  const running = list.filter(r => !r.isDone)
  const r = running[0] ?? list[0]
  if (!r) return undefined
  const done = sum(r.counts)
  const bad = r.counts.failed + r.counts.errored
  const parts = [r.frameworkLabel]
  if (!r.isDone) {
    const { fraction, isEstimate } = progressOf(r)
    parts.push(fraction === undefined ? `${fmt(done)} tests` : `${meter(fraction)} ${isEstimate ? '~' : ''}${Math.floor(fraction * 100)}%`)
    if (bad) parts.push(`✕ ${fmt(bad)}`)
    parts.push(`⏱ ${stopwatch(now - r.startedAt)}`)
    const left = eta(r.samples)
    if (left !== undefined) parts.push(`~${span(left)} left`)
    if (running.length > 1) parts.push(`+${running.length - 1} running`)
  } else if (r.isInterrupted) {
    parts.push(r.fraction !== undefined && r.fraction < 1 ? `■ stopped at ${Math.floor(r.fraction * 100)}%` : '■ stopped')
    if (bad) parts.push(`✕ ${fmt(bad)}`)
  } else {
    parts.push(`✓ ${fmt(r.counts.passed)} passed`)
    if (bad) parts.push(`✕ ${fmt(bad)} failed`)
    if (r.counts.skipped) parts.push(`↷ ${fmt(r.counts.skipped)} skipped`)
    parts.push(`⏱ ${r.duration ?? stopwatch(durationOf(r, now))}`)
  }
  return parts.join(' · ')
}

/** What the last finished, whole run of a command counted: the next run's expected total. */
export function expectedTotal(runs: readonly Run[], key: string): number | undefined {
  const last = runs
    .filter(r => r.commandKey === key && r.isDone && !r.isInterrupted)
    .sort((a, b) => b.startedAt - a.startedAt)[0]
  const n = last ? (last.total ?? sum(last.counts)) : 0
  return n > 0 ? n : undefined
}
