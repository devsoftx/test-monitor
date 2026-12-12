import type { Color, EngineInterface } from 'claude-code'

import type { Filter, Run } from '../types'
import { COLORS, eta, span } from './charts'
import { findTestCommand, suiteKey } from './command'
import type { TestCommand } from './command'
import { scanLog } from './stream'
import type { Streams } from './stream'
import { stopwatch } from './format'
import type { IconKind } from './icons'
import { describe, fmt, sum, testName } from './parse'
import type { Parsed } from './parse'

export const TICK_MS = 2000
// Enough points for the whole run's lines: past this, every other older point goes.
const MAX_SAMPLES = 240
// After this long with no new output a run says so; if it had counted every
// test by then, it is over: a background command sends no word when it ends.
export const QUIET_MS = 120_000
export const MISSING_LOG_MS = 5 * 60_000
// Claude can leave the task's terminal marker in the capture without a notification.
const KILLED_TASK = /(?:^|\n)\[killed\]\s*$/
const TASK_TAIL_BYTES = 32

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
  for (const key of ['activity', 'total', 'fraction', 'suites', 'current', 'summary', 'duration', 'exitCode', 'passes', 'isTruncated'] as const) {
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

/** A quiet file needs fewer stats. Completion events always bypass this timer. */
export function pollDue(run: Run, now: number): boolean {
  return now - run.lastOutputAt < 30_000 || now - run.checkedAt >= 8000
}

/** Poll independent logs with a bounded number of outstanding file reads. */
export async function pollRuns<T, R>(runs: T[], check: (run: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  let index = 0
  await Promise.all(Array.from({ length: Math.min(4, runs.length) }, async () => {
    while (index < runs.length) {
      const i = index++
      results[i] = await check(runs[i]!)
    }
  }))
  return results
}

/** A shell exit alone cannot certify that the runner finished. */
export function settle(run: Run, parsed: Parsed, now: number, failed = false, interrupted = false): Run {
  const isInterrupted = interrupted || run.isInterrupted
  const isFailed = failed || parsed.isFailed || !!parsed.failures.length || !!parsed.suites?.failed
  const incomplete = !!parsed.isTruncated || !!parsed.partial || !sum(parsed.counts) ||
    (!parsed.isDone && parsed.fraction !== 1) || (failed && !parsed.isFailed)
  return {
    ...run, isLive: false, isDone: true, endedAt: now, checkedAt: now, isInterrupted, isFailed, incomplete,
    ...(incomplete && !isFailed && !isInterrupted ? { summary: 'Incomplete test results' } : {}),
  }
}

type LogStat = { size: number; mtimeMs: number; version?: number }

/** Claude exposes versions but no inode. Check the old tail before skipping an append prefix. */
export async function logStart($: EngineInterface, path: string, stat: LogStat, append?: boolean) {
  const { size, mtimeMs, version } = stat
  const length = Math.min(size, 128)
  const boundary = append && length ? await $.fs.read(path, { offset: size - length, length }).catch(() => undefined) : undefined
  return { size, mtimeMs, version, boundary }
}

export async function logOffset($: EngineInterface, path: string, stat: LogStat, run: Pick<Run, 'logAtStart' | 'isAppend'>): Promise<number> {
  const start = run.logAtStart
  if (!start || stat.size < start.size) return 0
  if (stat.size === start.size && stat.mtimeMs === start.mtimeMs && stat.version === start.version) return stat.size
  if (!run.isAppend) return 0
  if (start.boundary !== undefined) {
    const length = Math.min(start.size, 128)
    const boundary = await $.fs.read(path, { offset: start.size - length, length }).catch(() => undefined)
    if (boundary === undefined) return stat.size
    if (boundary !== start.boundary) return 0
  }
  return start.size
}

export function hasTestOutput(parsed: Parsed): boolean {
  return sum(parsed.counts) > 0 || parsed.failures.length > 0 || (parsed.isDone && parsed.summary !== undefined)
}

export function finishMissing(run: Run, now: number): Run {
  return {
    ...run, isLive: false, isDone: true, isFailed: false, isInterrupted: false, outputMissing: true,
    fraction: undefined, checkedAt: now, endedAt: now, summary: 'Output not found',
  }
}

function finishTask(run: Run, now: number, interrupted: boolean): Run {
  return {
    ...run, isDone: true, isLive: false, checkedAt: now, endedAt: now,
    isInterrupted: run.isInterrupted || interrupted,
  }
}

export function missingLogExpired(run: Run, now: number): boolean {
  const grace = Math.max(run.bufferedBy ? 30 * 60_000 : MISSING_LOG_MS, (run.expectedDurationMs ?? 0) * 2)
  return !run.isLive && Boolean(run.path || run.isBackground || run.logUnavailable) &&
    now - Math.max(run.startedAt, run.lastOutputAt) >= grace
}

/** Reads a followed log again if it changed, or takes a final reading when the task ends. */
export async function follow($: EngineInterface, run: Run, now: number, taskEnded = false, taskInterrupted = false, taskFailed = false, streams?: Streams): Promise<Run> {
  const unavailable = async (): Promise<Run> => {
    const fallback = run.backgroundOutputPath
    if (fallback && fallback !== run.path) {
      const result = await follow($, { ...run, path: fallback, logAtStart: undefined, logUnavailable: true }, now, true, taskInterrupted, taskFailed)
      if (!result.outputMissing) return result
    }
    return taskInterrupted ? finishTask(run, now, true) : finishMissing(run, now)
  }
  const stat = run.path ? await $.fs.stat(run.path).catch(() => undefined) : undefined
  if (!run.path || !stat || stat.kind !== 'file' || stat.size === 0) {
    return taskEnded || missingLogExpired(run, now) ? unavailable() : { ...run, checkedAt: now }
  }
  const offset = await logOffset($, run.path, stat, run)
  if (offset === stat.size) return taskEnded || missingLogExpired(run, now) ? unavailable() : { ...run, checkedAt: now }
  const isRestart = stat.size < run.size && !run.isLive && !run.isBackground
  const isTaskCapture = run.path === run.backgroundOutputPath
  if (!taskEnded && !isRestart && stat.size === run.size && stat.mtimeMs === run.lastOutputAt) {
    // A capture already seen by an earlier mod version can still contain the marker.
    if (isTaskCapture && (stat.size <= TASK_TAIL_BYTES || hasQuietLog(run, now))) {
      const length = Math.min(stat.size, TASK_TAIL_BYTES)
      const tail = await $.fs.read(run.path, { offset: stat.size - length, length }).catch(() => '')
      if (KILLED_TASK.test(tail)) return finishTask(run, now, true)
    }
    if (!sum(run.counts) && !run.failures.length && !run.summary && missingLogExpired(run, now)) return unavailable()
    // A task with an id can still fail after printing a passing summary.
    if (run.backgroundTaskId && missingLogExpired(run, now)) {
      return { ...finishTask(run, now, false), incomplete: true, summary: 'No task completion received' }
    }
    const isQuietEnd = !run.backgroundTaskId && !run.isLive && now - run.lastOutputAt > QUIET_MS && (run.fraction ?? 0) >= 1
    if (isQuietEnd) return { ...run, isDone: true, endedAt: now, checkedAt: now }
    return sampled({ ...run, checkedAt: now }, now)
  }
  const base = isRestart
    ? newRun(run.id, run.label, now, { ...source(run), command: run.command, path: run.path, isLive: run.isLive })
    : run
  const capture = await scanLog($, run.path, stat.size, offset, run.command, run.framework, streams, run.id).catch(() => undefined)
  if (!capture) return taskEnded || missingLogExpired(run, now) ? unavailable() : { ...run, checkedAt: now }
  const { parsed, tail } = capture
  const killed = isTaskCapture && KILLED_TASK.test(tail)
  const managed = run.isLive || !!run.backgroundTaskId
  if (!hasTestOutput(parsed) && (killed || taskEnded || (!managed && parsed.isDone) || missingLogExpired(run, now))) {
    return killed || parsed.isInterrupted ? finishTask(base, now, true) : unavailable()
  }
  const next = absorb(base, parsed, now, stat.size, stat.mtimeMs)
  if (killed || taskEnded) return settle(next, parsed, now, taskFailed, killed || taskInterrupted)
  // Keep observing a managed command until its owner reports the outcome.
  if (managed) return { ...next, isDone: false, endedAt: undefined, incomplete: parsed.partial }
  return parsed.isDone ? settle(next, parsed, now) : next
}

/** Who ran a run and where: kept when its log starts over. */
export function source(r: Run): Partial<Run> {
  const out: Partial<Run> = {}
  for (const key of ['agentLabel', 'agentType', 'agentId', 'sessionId', 'project', 'branch', 'cwd', 'worktree', 'isBackground', 'backgroundTaskId', 'backgroundOutputPath', 'logUnavailable', 'commandKey', 'expectedTotal', 'expectedDurationMs', 'bufferedBy'] as const) {
    if (r[key] !== undefined) Object.assign(out, { [key]: r[key] })
  }
  return out
}

export function headline(r: Run): string {
  if (r.outputMissing) return `${r.frameworkLabel} · Output not found`
  if (r.isTruncated) return `${r.frameworkLabel} · Output truncated by RTK`
  const parts = [r.frameworkLabel]
  if (r.fraction !== undefined && !r.isDone) parts.push(`${Math.floor(r.fraction * 100)}%`)
  const bad = r.counts.failed + r.counts.errored
  if (r.isDone && (r.isInterrupted || r.incomplete || !sum(r.counts))) return `${r.frameworkLabel} · ${statusOf(r, r.checkedAt).word}`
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
  key: 'running' | 'passed' | 'failed' | 'interrupted' | 'quiet' | 'missing'
  color: Color
  hex: string
  glyph: string
  icon: IconKind
}

export function statusOf(r: Run, now: number): Status {
  if (r.outputMissing) {
    return { word: 'Output not found', key: 'missing', color: 'warning', hex: COLORS.errored, glyph: '◌', icon: 'quiet' }
  }
  if (r.isInterrupted) {
    return { word: 'Interrupted', key: 'interrupted', color: 'warning', hex: COLORS.errored, glyph: '■', icon: 'interrupted' }
  }
  if (r.isDone && r.isTruncated && !r.isFailed) {
    return { word: 'Output truncated', key: 'missing', color: 'warning', hex: COLORS.errored, glyph: '◌', icon: 'quiet' }
  }
  if (r.isDone && !r.isFailed && (r.incomplete || !sum(r.counts))) {
    return { word: 'Incomplete', key: 'missing', color: 'warning', hex: COLORS.errored, glyph: '◌', icon: 'quiet' }
  }
  if (!r.isDone) {
    if (hasQuietLog(r, now)) {
      const word = sum(r.counts) ? 'No new output' : 'No output yet'
      return { word, key: 'quiet', color: 'warning', hex: COLORS.errored, glyph: '◌', icon: 'quiet' }
    }
    return { word: 'Running', key: 'running', color: 'suggestion', hex: COLORS.running, glyph: '●', icon: 'running' }
  }
  return r.isFailed
    ? { word: 'Failed', key: 'failed', color: 'error', hex: COLORS.failed, glyph: '✕', icon: 'failed' }
    : { word: r.fixedCount ? 'Fixed' : 'Passed', key: 'passed', color: 'success', hex: COLORS.passed, glyph: '✓', icon: 'passed' }
}

/** What a finished run keeps across sessions: no samples, the first failures. */
export function compactRun(r: Run, earlier: readonly Run[] = []): Run {
  const { passes, logAtStart, ...run } = r
  const names: string[] = []
  if (passes?.length && isWhole(run)) {
    // The store is limited to 4 MiB. Keep names that can clear a known failure first.
    const failed = new Set(earlier
      .filter(old => old.cwd === r.cwd && old.framework === r.framework && old.startedAt < r.startedAt)
      .flatMap(old => old.failures.map(failure => testName(r.framework, failure.name))))
    const matches: string[] = []
    const others: string[] = []
    for (const name of passes) (failed.has(testName(r.framework, name)) ? matches : others).push(name)
    let budget = 4096
    for (const name of [...matches, ...others]) {
      const bytes = 3 * (JSON.stringify(name).length + 1)
      if (bytes > budget) continue
      names.push(name)
      budget -= bytes
    }
  }
  return { ...run, samples: [], failures: r.failures.slice(0, 25), ...(names.length ? { passes: names } : {}) }
}

export function isRun(v: unknown): v is Run {
  if (!v || typeof v !== 'object') return false
  const r = v as Partial<Run>
  return typeof r.id === 'string' && typeof r.startedAt === 'number' && typeof r.counts === 'object' &&
    Array.isArray(r.failures) && typeof r.isFailed === 'boolean'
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
 * own progress, use observed counts against the previous total, or elapsed
 * time against the previous duration when counts are missing.
 */
export function progressOf(r: Run, now = r.checkedAt): { fraction?: number; isEstimate: boolean } {
  const done = sum(r.counts)
  if (r.isDone) return r.fraction === undefined ? { isEstimate: false } : { fraction: r.fraction, isEstimate: false }
  if (r.fraction !== undefined && r.fraction > 0) return { fraction: r.fraction, isEstimate: false }
  if (done > 0 && r.total) return { fraction: Math.min(1, done / r.total), isEstimate: false }
  if (done > 0 && r.expectedTotal) return { fraction: Math.min(0.99, done / r.expectedTotal), isEstimate: true }
  if (r.expectedDurationMs) {
    return { fraction: Math.min(0.99, Math.max(0, now - r.startedAt) / r.expectedDurationMs), isEstimate: true }
  }
  return { isEstimate: false }
}

function hasQuietLog(r: Run, now: number): boolean {
  return Boolean(r.path && !r.isLive && now - r.lastOutputAt > QUIET_MS)
}

export function runCountHeading(r: Run, now: number): string {
  const done = sum(r.counts)
  if (r.outputMissing || (r.isDone && r.isTruncated && !done)) return 'Counts unavailable'
  if (!r.isDone && !done) {
    if (r.path && !r.isLive && (!r.isBackground || hasQuietLog(r, now))) return 'Watching test log'
    return 'Test command running'
  }
  return r.total ? `${fmt(done)} / ${fmt(r.total)}` : `${fmt(done)} tests`
}

export function outputNotice(r: Run, now: number): string | undefined {
  if (r.isTruncated) return 'Output truncated by RTK · Counts may be incomplete'
  if (r.logUnavailable && !r.outputMissing) return 'Redirected log could not be found'
  if (r.isDone) return undefined
  if (r.bufferedBy) return `Output held by ${r.bufferedBy} · Counts arrive when the command ends`
  if (hasQuietLog(r, now)) return sum(r.counts) ? 'No new output' : 'No output yet'
  if (r.activity) return r.activity
  if (!sum(r.counts)) {
    if (r.path) return 'Counts update as the test log grows'
    if (r.isLive) return 'Counts appear when the command finishes'
  }
}

export function remainingOf(r: Run, now: number): number | undefined {
  if (r.isDone) return undefined
  const measured = eta(r.samples)
  if (measured !== undefined) return measured
  const remaining = (r.expectedDurationMs ?? 0) - durationOf(r, now)
  return remaining > 0 ? remaining : undefined
}

export function fixedSummary(run: Run): string | undefined {
  if (run.fixedCount) return `Fixed ${fmt(run.fixedCount)} ${run.fixedCount === 1 ? 'test' : 'tests'}`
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
    const { fraction, isEstimate } = progressOf(r, now)
    const notice = outputNotice(r, now)
    if (!done) parts.push(runCountHeading(r, now))
    if (fraction !== undefined) parts.push(`${meter(fraction)} ${isEstimate ? '~' : ''}${Math.floor(fraction * 100)}%`)
    else if (done && !notice) parts.push(`${fmt(done)} tests`)
    if (notice) parts.push(notice)
    if (bad) parts.push(`✕ ${fmt(bad)}`)
    parts.push(`⏱ ${stopwatch(now - r.startedAt)}`)
    const left = remainingOf(r, now)
    if (left !== undefined) parts.push(`~${span(left)} left`)
    if (running.length > 1) parts.push(`+${running.length - 1} running`)
  } else if (r.outputMissing) {
    parts.push('Output not found')
  } else if (r.isInterrupted) {
    parts.push(r.fraction !== undefined && r.fraction < 1 ? `■ stopped at ${Math.floor(r.fraction * 100)}%` : '■ stopped')
    if (bad) parts.push(`✕ ${fmt(bad)}`)
  } else if (r.isTruncated) {
    parts.push('Output truncated by RTK')
    if (bad) parts.push(`✕ ${fmt(bad)}`)
  } else if (r.incomplete || !done) {
    parts.push(r.isFailed ? 'Failed · Incomplete test results' : 'Incomplete test results')
  } else {
    const fixed = fixedSummary(r)
    if (fixed) parts.push(fixed)
    parts.push(`✓ ${fmt(r.counts.passed)} passed`)
    if (bad) parts.push(`✕ ${fmt(bad)} failed`)
    if (r.counts.skipped) parts.push(`↷ ${fmt(r.counts.skipped)} skipped`)
    parts.push(`⏱ ${r.duration ?? stopwatch(durationOf(r, now))}`)
    if (r.logUnavailable) parts.push('Redirected log could not be found')
  }
  return parts.join(' · ')
}

/** What the last finished, whole run of a command counted: the next run's expected total. */
export function expectedTotal(runs: readonly Run[], key: string): number | undefined {
  const last = runs
    .filter(r => r.commandKey === key && isWhole(r))
    .sort((a, b) => b.startedAt - a.startedAt)[0]
  const n = last ? (last.total ?? sum(last.counts)) : 0
  return n > 0 ? n : undefined
}

export function isWhole(run: Run): boolean {
  return run.isDone && !run.incomplete && !run.outputMissing && !run.isTruncated && !run.isInterrupted &&
    (run.exitCode ?? 0) >= 0 && (run.exitCode ?? 0) <= 128 &&
    (run.fraction === undefined || run.fraction >= 1) && typeof run.isFailed === 'boolean' && sum(run.counts) > 0
}

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return (sorted[Math.floor(sorted.length / 2)]! + sorted[Math.floor((sorted.length - 1) / 2)]!) / 2
}

export function expectedDuration(runs: readonly Run[], command: TestCommand): number | undefined {
  const suite = suiteKey(command)
  const candidates = [...new Map(runs.map(r => [r.id, r])).values()].filter(r => isWhole(r) && r.endedAt !== undefined && r.endedAt > r.startedAt)
    .sort((a, b) => b.startedAt - a.startedAt)
  const exact = candidates.filter(r => r.commandKey === command.key)
  const matches = exact.length ? exact : candidates.filter(r => {
    if (!suite || !r.cwd) return false
    const prefix = `${r.cwd}|`
    const segment = r.commandKey?.startsWith(prefix) ? r.commandKey.slice(prefix.length)
      : r.command ? findTestCommand(r.command, r.cwd)?.segment : undefined
    return segment && suiteKey({ dir: r.cwd, segment }) === suite
  })
  return matches.length ? median(matches.slice(0, 5).map(r => r.endedAt! - r.startedAt)) : undefined
}
