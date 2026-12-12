import type { Parsed } from './parse'
import type { Failure } from '../types'

type Assertion = { fullName: string; status: string; failureMessages?: string[] }
type Suite = { title: string; file?: string; suites?: Suite[]; specs?: {
  title: string; tests: { projectName?: string; status: string; results?: { error?: { message?: string } }[] }[]
}[] }

/** Recognize complete JSON reporter documents. A partial document is never a verdict. */
export function report(text: string): Parsed | undefined {
  try {
    const doc = JSON.parse(text) as {
      testResults?: { assertionResults: Assertion[]; name: string }[]; success?: boolean
      suites?: Suite[]; stats?: { unexpected: number }; errors?: unknown[]
    }
    const counts = { passed: 0, failed: 0, skipped: 0, errored: 0 }
    const failures: Failure[] = []
    const passes: string[] = []
    const jest = Array.isArray(doc.testResults)
    function add(name: string, status: string, where?: string, reason?: string) {
      if (status === 'passed' || status === 'expected' || status === 'flaky') {
        counts.passed++
        passes.push(name)
      } else if (status === 'failed' || status === 'unexpected') {
        counts.failed++
        failures.push({ name, where, message: reason?.slice(0, 300) })
      } else if (['skipped', 'pending', 'todo', 'disabled'].includes(status)) counts.skipped++
      else throw new Error('Unknown outcome')
    }
    function visit(suite: Suite, path: string[]) {
      const titles = [...path, suite.title]
      for (const spec of suite.specs ?? []) for (const test of spec.tests) {
        if (!spec.title) return
        add([test.projectName, ...titles, spec.title].filter(Boolean).join(' › '), test.status, suite.file,
          test.results?.at(-1)?.error?.message)
      }
      for (const child of suite.suites ?? []) visit(child, titles)
    }
    if (jest) {
      for (const file of doc.testResults!) for (const test of file.assertionResults) {
        if (!test.fullName) return
        add(file.name + ' › ' + test.fullName, test.status, file.name, test.failureMessages?.[0])
      }
    } else if (doc.stats && Array.isArray(doc.suites)) {
      for (const suite of doc.suites) visit(suite, [])
    } else return
    const total = counts.passed + counts.failed + counts.skipped
    return {
      framework: jest ? 'jest' : 'playwright', label: jest ? 'Jest' : 'Playwright', language: 'JavaScript',
      isDone: true, isInterrupted: false, isFailed: !!(counts.failed || doc.errors?.length || doc.stats?.unexpected || doc.success === false),
      counts, total, fraction: 1, passes, failures,
    }
  } catch {
    return undefined
  }
}
