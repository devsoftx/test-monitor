import type { Run } from '../types'
import { testName } from './parse'
import { isWhole, median } from './runs'
import { stopwatch } from './format'
import { shorten } from './command'

export type Notice = 'long' | 'failed' | 'all' | 'off'
export const modes: Notice[] = ['long', 'failed', 'all', 'off']

export function shouldNotify(mode: Notice, r: Run): boolean {
  return r.isDone && (mode === 'all' || (mode === 'failed' && r.isFailed) ||
    (mode === 'long' && (r.endedAt ?? r.checkedAt) - r.startedAt >= 60_000))
}

/** Compare only explicit observations, never infer a named pass from a suite total. */
export function insights(runs: readonly Run[]): string[] {
  const suites = new Map<string, { label: string; times: number[] }>()
  const tests = new Map<string, { name: string; failed: number; total: number; changes: number; last: boolean }>()
  const frameworks = new Map<string, { passed: number; total: number }>()
  const whole = runs.filter(isWhole).sort((a, b) => a.startedAt - b.startedAt)
  for (const r of whole) {
    const scope = [r.worktree ?? r.cwd, r.cwd, r.framework]
    const label = [r.project, r.branch, r.frameworkLabel].filter(Boolean).join(' · ')
    const key = JSON.stringify(scope)
    const stats = frameworks.get(key) ?? { passed: 0, total: 0 }
    if (!r.isFailed) stats.passed++
    stats.total++
    frameworks.set(key, stats)
    if (r.commandKey && r.endedAt && r.endedAt > r.startedAt) {
      const suite = suites.get(r.commandKey) ?? { label: shorten(r.commandKey.slice((r.cwd?.length ?? -1) + 1), 55), times: [] }
      suite.times.push(r.endedAt - r.startedAt)
      suites.set(r.commandKey, suite)
    }
    const results = new Map(r.passes?.map(name => [testName(r.framework, name), false]))
    for (const failure of r.failures) results.set(testName(r.framework, failure.name), true)
    for (const [name, failed] of results) {
      const id = JSON.stringify([...scope, name])
      const t = tests.get(id) ?? { name: label + ' · ' + name, failed: 0, total: 0, changes: 0, last: failed }
      if (t.last !== failed) t.changes++
      if (failed) t.failed++
      t.last = failed
      t.total++
      tests.set(id, t)
    }
  }
  const lines: string[] = []
  for (const [key, stats] of [...frameworks].slice(0, 5)) {
    const [root, , framework] = JSON.parse(key)
    lines.push([root, framework, stats.passed + '/' + stats.total + ' runs passed'].filter(Boolean).join(' · '))
  }
  const slow = [...suites.values()].map(s => ({ ...s, duration: median(s.times) }))
  for (const { label, times, duration } of slow.sort((a, b) => b.duration - a.duration).slice(0, 3)) {
    let trend = ''
    if (times.length >= 3) {
      const change = Math.round(100 * (times.at(-1)! / median(times.slice(0, -1)) - 1))
      trend = ' · latest ' + (change > 0 ? '+' : '') + change + '%' + (change >= 20 ? ' · slowdown' : '')
    }
    lines.push(label + ' · median ' + stopwatch(duration) + trend)
  }
  const unstable = [...tests.values()].filter(t => t.failed).sort((a, b) => b.changes - a.changes || b.failed - a.failed)
  for (const t of unstable.slice(0, 5)) {
    const flag = t.changes >= 2 ? 'Potentially flaky' : t.failed > 1 ? 'Repeated failure' : 'Failure'
    lines.push(flag + ' · ' + t.failed + '/' + t.total + ' failed · ' + t.name)
  }
  return lines
}
