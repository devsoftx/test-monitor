import type { Failure, Run } from '../types'
import { shorten } from './command'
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

function directoryOf(run: Run): string | undefined {
  return run.cwd ?? run.commandKey?.split('|', 1)[0]
}

function failedRun(run: Run): boolean {
  return run.isFailed || run.counts.failed + run.counts.errored > 0 || Boolean(run.suites?.failed)
}

function namedPasses(run: Run): Set<string> {
  const failures = new Set(run.failures.map(failure => testName(run.framework, failure.name)))
  return new Set(run.passes?.map(name => testName(run.framework, name)).filter(name => !failures.has(name)))
}

/** Current failures per run, including failures reported only as counts. */
export function currentFailures(runs: readonly Run[]): Map<string, Failing[]> {
  const settled = new Set<string>()
  const passed = new Map<string, Set<string>>()
  const out = new Map<string, Failing[]>()
  for (const run of [...runs].sort((a, b) => b.startedAt - a.startedAt)) {
    if (!run.isDone || run.outputMissing || typeof run.isFailed !== 'boolean') continue
    const dir = directoryOf(run)
    const scope = JSON.stringify([dir, run.framework])
    const command = run.commandKey ?? JSON.stringify([scope, run.path ?? run.label])
    const knownPasses = dir ? passed.get(scope) ?? new Set<string>() : undefined
    const whole = isWhole(run)
    const failed = failedRun(run)

    if (!settled.has(command)) {
      const remaining = failingOf(run).filter(({ failure }) => !knownPasses?.has(testName(run.framework, failure.name)))
      if (remaining.length || (failed && !run.failures.length)) out.set(run.id, remaining)
      // An unnamed failure leaves previous names unresolved.
      if (whole && (!failed || run.failures.length)) settled.add(command)
    }

    if (whole && knownPasses && run.passes?.length) {
      for (const name of namedPasses(run)) knownPasses.add(name)
      passed.set(scope, knownPasses)
    }
  }
  return out
}

export function failingNow(runs: readonly Run[]): Failing[] {
  return [...currentFailures(runs).values()].flat()
}

/** How many currently failing tests this completed run verified as passing. */
export function countFixedTests(run: Run, earlier: readonly Run[]): number {
  const directory = directoryOf(run)
  if (!directory || !isWhole(run) || !run.counts.passed) return 0
  const prior = earlier.filter(old => old.startedAt < run.startedAt && old.framework === run.framework && directoryOf(old) === directory)
  const unresolved = currentFailures(prior)
  const passed = namedPasses(run)
  const clean = Boolean(run.commandKey && !failedRun(run) && !run.failures.length && !run.counts.skipped)
  const fixed = new Set<string>()
  let countFromSummary = 0
  for (const old of prior) {
    const failures = unresolved.get(old.id)
    if (!failures) continue
    const sameSuitePassed = clean && run.commandKey === old.commandKey &&
      run.counts.passed >= sum(old.counts) - old.counts.skipped
    if (sameSuitePassed && !old.failures.length) {
      countFromSummary = Math.max(countFromSummary, old.counts.failed + old.counts.errored)
    }
    for (const { failure } of failures) {
      const name = testName(run.framework, failure.name)
      if (sameSuitePassed || passed.has(name)) fixed.add(name)
    }
  }
  return Math.min(run.counts.passed, Math.max(fixed.size, countFromSummary))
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
export function newSessionPrompt(items: readonly Failing[]): string {
  const n = items.length
  return (
    `Start a new session to fix ${n === 1 ? 'this failing test' : `these ${n} failing tests`}. ` +
    'Give it a brief of its own, with the tests and the commands below.\n\n' +
    `${lines(items)}\n\n` +
    'In that session: find the cause of each failure, fix it, then rerun these tests and the suite around them ' +
    'until they pass with nothing else broken. Done when they pass; report what was wrong.'
  )
}

/** The prompt that asks the agent here to fix them. */
export function herePrompt(items: readonly Failing[]): string {
  return `These tests are failing:\n${lines(items)}\n\nFind the cause of each failure, fix it, and run the tests again.`
}

export function copyText(items: readonly Failing[]): string {
  return lines(items)
}
