import type { Failure, Run } from '../types'
import { shorten } from './command'

/** One failing test, with the run that saw it fail. */
export type Failing = { run: Run; failure: Failure; key: string }

/** A failing test's address in the selection; a test's name may hold `::` or spaces, never a newline. */
export function pickKey(runId: string, name: string): string {
  return `${runId}\n${name}`
}

export function failingOf(run: Run): Failing[] {
  return run.failures.map(failure => ({ run, failure, key: pickKey(run.id, failure.name) }))
}

/**
 * The tests failing now: the failures of the newest finished run of each
 * command. A test an agent has since fixed drops out once the command passes
 * again, so the list is what is still broken, not every failure ever seen.
 */
export function failingNow(runs: readonly Run[]): Failing[] {
  const seen = new Set<string>()
  const out: Failing[] = []
  for (const run of [...runs].sort((a, b) => b.startedAt - a.startedAt)) {
    if (!run.isDone || run.outputMissing || typeof run.isFailed !== 'boolean') continue
    const command = run.command ?? run.path ?? run.label
    if (seen.has(command)) continue
    seen.add(command)
    out.push(...failingOf(run))
  }
  return out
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
