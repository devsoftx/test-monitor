import type { Failure, Run } from '../types'
import { resolvePath, shorten } from './command'
import { sum, testName } from './parse'
import { isWhole } from './runs'

/** One failing test, with the run that saw it fail. */
export type Failing = { run: Run; failure: Failure; key: string }

/** A failing test's address in the selection; a test's name may hold `::` or spaces, never a newline. */
export function pickKey(runId: string, name: string): string {
  return `${runId}\n${name}`
}

export function failingOf(run: Run): Failing[] {
  return run.failures.map(failure => ({ run, failure, key: pickKey(run.id, failure.name) }))
}

/** An archive applies to this occurrence, even when a followed file is reused. */
export function archiveKey(item: Failing): string {
  return `${item.run.startedAt}\n${item.key}`
}

function directoryOf(run: Run): string | undefined {
  return run.cwd ?? run.commandKey?.split('|', 1)[0]
}

function failedRun(run: Run): boolean {
  return run.isFailed || run.counts.failed + run.counts.errored > 0 || Boolean(run.suites?.failed)
}

function commandOf(run: Run): string {
  return run.commandKey ?? JSON.stringify([directoryOf(run), run.framework, run.path ?? run.label])
}

function cleanPass(run: Run): boolean {
  return Boolean(run.commandKey || run.path) && isWhole(run) && !failedRun(run) && !run.failures.length && !run.counts.skipped
}

function suiteSize(run: Run): number {
  return sum(run.counts) - run.counts.skipped
}

function testIdentities(run: Run, name: string): string[] {
  const directory = directoryOf(run)
  const normalized = testName(run.framework, name)
  const keys = [JSON.stringify([run.framework, directory, normalized])]
  // Bare test names can repeat in sibling packages. A file-qualified name can cross directories.
  const file = run.framework === 'pytest' ? /^(\S+\.py)(::.+)$/.exec(normalized)
    : run.framework === 'vitest' ? /^(.+?\.(?:[cm]?[jt]sx?|vue|svelte))( > .+)$/.exec(normalized) : null
  if (directory && run.worktree && file) {
    const path = resolvePath(directory, JSON.stringify(file[1]))
    keys.push(JSON.stringify([run.framework, run.worktree, path, file[2]]))
  }
  return keys
}

function namedPasses(run: Run): Set<string> {
  const failures = new Set(run.failures.flatMap(failure => testIdentities(run, failure.name)))
  return new Set(run.passes?.flatMap(name => {
    const keys = testIdentities(run, name)
    return keys.some(key => failures.has(key)) ? [] : keys
  }))
}

export function fixedFailureKeys(runs: readonly Run[]): Set<string> {
  return new Set(runs.flatMap(run => run.fixedFailures ?? []))
}

/** Current failures per run, including failures reported only as counts. */
export function currentFailures(runs: readonly Run[], archived?: ReadonlySet<string>): Map<string, Failing[]> {
  const fixed = fixedFailureKeys(runs)
  const suitePasses = new Map<string, number>()
  const passed = new Set<string>()
  const repeated = new Map<string, Set<string>>()
  const out = new Map<string, Failing[]>()
  for (const run of [...runs].sort((a, b) => b.startedAt - a.startedAt)) {
    if (!run.isDone || run.outputMissing || typeof run.isFailed !== 'boolean') continue
    const command = commandOf(run)
    const seen = repeated.get(command) ?? new Set<string>()
    const whole = isWhole(run)
    const failed = failedRun(run)
    const cleanCount = suitePasses.get(command)
    if (cleanCount === undefined || cleanCount < suiteSize(run)) {
      const remaining = failingOf(run).filter(item => {
        const key = archiveKey(item)
        return !fixed.has(key) && !archived?.has(key) && !seen.has(testName(run.framework, item.failure.name)) &&
          !testIdentities(run, item.failure.name).some(identity => passed.has(identity))
      })
      if (remaining.length || (failed && !run.failures.length)) out.set(run.id, remaining)
    }

    if (whole && run.failures.length) {
      for (const failure of run.failures) seen.add(testName(run.framework, failure.name))
      repeated.set(command, seen)
    }
    if (cleanPass(run)) suitePasses.set(command, Math.max(cleanCount ?? 0, run.counts.passed))
    if (whole && run.counts.passed && directoryOf(run)) for (const name of namedPasses(run)) passed.add(name)
  }
  return out
}

export function failingNow(runs: readonly Run[], archived?: ReadonlySet<string>): Failing[] {
  return [...currentFailures(runs, archived).values()].flat()
}

/** Mark a new occurrence only when a previous occurrence was actually fixed. */
export function recurringKeys(runs: readonly Run[]): Set<string> {
  const known = new Map<string, string[]>()
  const repaired = new Set<string>()
  const repeated = new Set<string>()
  for (const run of [...runs].sort((a, b) => a.startedAt - b.startedAt)) {
    for (const key of run.fixedFailures ?? []) for (const name of known.get(key) ?? []) repaired.add(name)
    for (const item of failingOf(run)) {
      const names = testIdentities(run, item.failure.name)
      if (names.some(name => repaired.has(name))) repeated.add(archiveKey(item))
      known.set(archiveKey(item), names)
    }
  }
  return repeated
}

/** The currently failing tests this completed run verified as passing. */
export function verifiedFixes(run: Run, earlier: readonly Run[]): { count: number; keys: string[] } {
  const directory = directoryOf(run)
  if (!directory || !isWhole(run) || !run.counts.passed) return { count: 0, keys: [] }
  const prior = earlier.filter(old => old.startedAt < run.startedAt && old.framework === run.framework &&
    (directoryOf(old) === directory || (run.worktree && old.worktree === run.worktree)))
  const unresolved = currentFailures(prior)
  const passed = namedPasses(run)
  const clean = cleanPass(run)
  const fixed = new Set<string>()
  const keys = new Set<string>()
  let countFromSummary = 0
  for (const old of prior) {
    const failures = unresolved.get(old.id)
    if (!failures) continue
    const sameSuitePassed = clean && commandOf(run) === commandOf(old) && run.counts.passed >= suiteSize(old)
    if (sameSuitePassed && !old.failures.length) {
      countFromSummary = Math.max(countFromSummary, old.counts.failed + old.counts.errored)
    }
    for (const item of failures) {
      const names = testIdentities(old, item.failure.name)
      if (sameSuitePassed || names.some(name => passed.has(name))) {
        fixed.add(names[names.length - 1]!)
        keys.add(archiveKey(item))
      }
    }
  }
  return { count: Math.min(run.counts.passed, Math.max(fixed.size, countFromSummary)), keys: [...keys] }
}

export function countFixedTests(run: Run, earlier: readonly Run[]): number {
  return verifiedFixes(run, earlier).count
}

function lines(items: readonly Failing[]): string {
  const byRun = new Map<string, Failing[]>()
  for (const item of items) byRun.set(item.run.id, [...(byRun.get(item.run.id) ?? []), item])
  const out: string[] = []
  for (const group of byRun.values()) {
    const run = group[0]?.run
    if (!run) continue
    const where = run.project ? ` in ${run.project}${run.branch ? ` on ${run.branch}` : ''}` : ''
    const who = run.agentLabel ? `, run by ${run.agentLabel}` : ''
    out.push(`${run.frameworkLabel}${where}${who}${run.command ? `, with \`${shorten(run.command, 240)}\`` : ''}${run.cwd ? ` (from ${run.cwd})` : ''}:`)
    for (const { failure } of group) {
      const at = failure.where ? ` (${failure.where})` : ''
      const why = failure.message ? `: ${failure.message}` : ''
      out.push(`- ${failure.name}${at}${why}`)
    }
  }
  return out.join('\n')
}

/** The prompt that asks for a session of its own to fix the selected tests. */
export function newSessionPrompt(items: readonly Failing[], handoff?: string): string {
  const n = items.length
  return (
    `Start a new session to fix ${n === 1 ? 'this failing test' : `these ${n} failing tests`}. ` +
    'Give it a brief of its own, with the tests and the commands below.\n\n' +
    `${lines(items)}\n\n` +
    'In that session: find the cause of each failure, fix it, then rerun these tests and the suite around them ' +
    'until they pass with nothing else broken. Done when they pass; report what was wrong.' +
    (handoff ? `\n\nKeep this reference line verbatim in the new session’s first prompt so Test Monitor can archive the handoff.\nTest Monitor handoff: ${handoff}` : '')
  )
}

/** The prompt that asks the agent here to fix them. */
export function herePrompt(items: readonly Failing[]): string {
  return `These tests are failing:\n${lines(items)}\n\nFind the cause of each failure, fix it, and run the tests again.`
}

export function copyText(items: readonly Failing[]): string {
  return lines(items)
}
