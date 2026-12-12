import { report } from './reports'
import type { Counts, Failure } from '../types'

/** What one read of a test log says. */
export type Parsed = {
  activity?: string
  partial?: true
  framework: string
  label: string
  language: string
  counts: Counts
  total?: number
  fraction?: number
  suites?: { passed: number; failed: number; total?: number }
  current?: string
  failures: Failure[]
  passes?: string[]
  isTruncated?: true
  summary?: string
  duration?: string
  isDone: boolean
  isFailed: boolean
  /** Ended by a signal (an exit code past 128: Ctrl+C, a stop, a kill), not by its runner. */
  isInterrupted: boolean
  exitCode?: number
}

type Key = keyof Counts

/** What the rules collect while reading, before `finish` decides what it means. */
type Tally = {
  /** One count per test line: `✓ adds`, `--- PASS: TestAdd`, a dot. */
  live: Counts
  /** Counts a runner prints per file, class or package. */
  bulk: Counts
  /** The runner's own closing totals, when it prints them. */
  final?: Counts
  total?: number
  done?: number
  percent?: number
  suites: { passed: number; failed: number; total?: number; index?: number }
  current?: string
  failures: Failure[]
  passes: Set<string>
  isTruncated?: true
  summary?: string
  duration?: string
  isDone: boolean
  isFailed: boolean
  exitCode?: number
  /** A build tool's word on the whole build, said when no test was counted. */
  verdict?: string
  /** Lines a runner prints twice (a failure in the run and again in its report). */
  seen: Set<string>
  columns?: string[]
}

type Rule = readonly [RegExp, (m: RegExpExecArray, t: Tally) => void]

export type Framework = {
  id: string
  label: string
  language: string
  /** The command that starts it, when that names it. */
  command?: RegExp
  /** Lines only its output has; any one of them is enough. */
  signature: RegExp[]
  rules: Rule[]
}

const KEYS: readonly Key[] = ['passed', 'failed', 'skipped', 'errored']

export const zero = (): Counts => ({ passed: 0, failed: 0, skipped: 0, errored: 0 })
export const sum = (c: Counts): number => c.passed + c.failed + c.skipped + c.errored

export function testName(framework: string, name: string): string {
  // Vitest's verbose and failure reporters use different separators.
  return framework === 'vitest' ? name.replaceAll(' › ', ' > ') : name
}
// A table cell may hold `-` for none.
const num = (s: string | undefined): number => {
  const n = Number(s)
  return s && Number.isFinite(n) ? n : 0
}
const ms = (n: number): string => (n < 1000 ? `${Math.round(n)}ms` : `${(n / 1000).toFixed(1)}s`)
const g = (m: RegExpExecArray, i: number): string => m[i] ?? ''

function addTo(c: Counts, more: Partial<Counts>): void {
  for (const k of KEYS) c[k] += more[k] ?? 0
}

function final(t: Tally): Counts {
  t.final ??= zero()
  return t.final
}

const WORDS: Record<string, Key> = {
  passed: 'passed',
  passing: 'passed',
  pass: 'passed',
  successes: 'passed',
  success: 'passed',
  succeeded: 'passed',
  xpassed: 'passed',
  flaky: 'passed',
  failed: 'failed',
  failing: 'failed',
  failures: 'failed',
  failure: 'failed',
  fail: 'failed',
  errors: 'errored',
  error: 'errored',
  errored: 'errored',
  cancelled: 'errored',
  interrupted: 'errored',
  skipped: 'skipped',
  skips: 'skipped',
  skip: 'skipped',
  pending: 'skipped',
  ignored: 'skipped',
  todo: 'skipped',
  xfailed: 'skipped',
  incomplete: 'skipped',
  'did not run': 'skipped',
}

/** The counts a phrase names: `3 passed, 1 failed, 2 skipped`. */
export function phrase(text: string): Counts | undefined {
  const c = zero()
  let any = false
  const re =
    /(\d+)\s+(passed|passing|pass|successes|success|succeeded|xpassed|flaky|failed|failing|failures|failure|fail|errors|error|errored|cancelled|interrupted|skipped|skips|skip|pending|ignored|todo|xfailed|incomplete|did not run)\b/gi
  for (const m of text.matchAll(re)) {
    const key = WORDS[g(m as RegExpExecArray, 2).toLowerCase()]
    if (key) {
      c[key] += num(m[1])
      any = true
    }
  }
  return any ? c : undefined
}

/** `Failures: 1, Errors: 0` or `failures=1, errors=0`, by lowercased label. */
function pairs(text: string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const m of text.matchAll(/([A-Za-z][A-Za-z ]*?)\s*[:=]\s*(\d+)/g)) {
    out[g(m as RegExpExecArray, 1).trim().toLowerCase()] = num(m[2])
  }
  return out
}

function marks(t: Tally, s: string, map: Record<string, Key>): void {
  for (const ch of s) {
    const k = map[ch]
    if (k) t.live[k]++
  }
}

/** Adds a failure once; a later, longer spelling of the same test replaces the name. */
function fail(t: Tally, rawName: string, where?: string, message?: string): boolean {
  const name = rawName.trim()
  if (!name) return false
  const same = t.failures.find(
    f =>
      f.name === name ||
      f.name.endsWith(`.${name}`) ||
      name.endsWith(`.${f.name}`) ||
      f.name.endsWith(` ${name}`) ||
      name.endsWith(` ${f.name}`),
  )
  if (same) {
    if (name.length > same.name.length) same.name = name
    if (where && !same.where) same.where = where
    if (message && !same.message) same.message = message.trim().slice(0, 300)
    return false
  }
  if (t.failures.length >= 500) return false
  const f: Failure = { name }
  if (where) f.where = where
  if (message?.trim()) f.message = message.trim().slice(0, 300)
  t.failures.push(f)
  return true
}

/** Counts a failed test once, however often the runner repeats it. */
function failed(t: Tally, name: string, where?: string, message?: string, key: Key = 'failed'): void {
  fail(t, name, where, message)
  if (once(t, `${key}#${name.trim()}`)) t.live[key]++
}

function once(t: Tally, key: string): boolean {
  if (t.seen.has(key)) return false
  t.seen.add(key)
  return true
}

function passed(t: Tally, name: string): void {
  t.live.passed++
  t.passes.add(name.trim())
}

const pass = (i: number): Rule[1] => (m, t) => {
  t.current = g(m, i)
  passed(t, t.current)
}
const skip: Rule[1] = (_m, t) => {
  t.live.skipped++
}
const failAt = (i: number): Rule[1] => (m, t) => failed(t, g(m, i))
const doneWith = (i: number): Rule[1] => (m, t) => {
  t.duration = g(m, i)
  t.isDone = true
}
const durationAt = (i: number): Rule[1] => (m, t) => {
  t.duration = g(m, i)
}

const PYTEST_MARKS: Record<string, Key> = { '.': 'passed', F: 'failed', E: 'errored', s: 'skipped', x: 'skipped', X: 'passed' }
const PYTEST_OUTCOME: Record<string, Key> = {
  PASSED: 'passed',
  XPASS: 'passed',
  FAILED: 'failed',
  ERROR: 'errored',
  SKIPPED: 'skipped',
  XFAIL: 'skipped',
}

function outcome(t: Tally, word: string, name: string, map: Record<string, Key>): void {
  const key = map[word]
  if (!key) return
  t.current = name
  if (key === 'failed' || key === 'errored') failed(t, name, undefined, undefined, key)
  else if (key === 'passed') passed(t, name)
  else t.live[key]++
}

const pytest: Framework = {
  id: 'pytest',
  label: 'pytest',
  language: 'Python',
  command: /\bpy\.?test\b/,
  signature: [
    /^=+ test session starts =+$/m,
    /^collected \d+ items?/m,
    /^\S+::\S+.*\s(?:PASSED|FAILED|ERROR|SKIPPED|XFAIL|XPASS)\b/m,
    /^(?:\S+\.py )?\s*[.FEsxX]+\s*\[\s*\d+%\]$/m,
    /^(?:FAILED|ERROR) \S+::/m,
    /^=*\s*(?:\d+ [a-z]+, )*\d+ (?:passed|failed)\b.* in [\d.]+s\b/m,
  ],
  rules: [
    [/^Pytest: (.+)$/, (m, t) => {
      const c = phrase(g(m, 1))
      if (!c) return
      t.final = c
      t.total = sum(c)
      t.summary = g(m, 1)
      t.isDone = true
    }],
    [/^\d+\. \[(?:FAIL|ERROR)\] (\S+)/, (m, t) => { fail(t, g(m, 1)) }],
    [
      /^collected (\d+) items?(?: \/ (\d+) deselected)?(?: \/ (\d+) selected)?/,
      (m, t) => {
        t.total = m[3] ? num(m[3]) : num(m[1]) - num(m[2])
      },
    ],
    [/^(?:\d+ workers?|created: \d+\/\d+ workers?) \[(\d+) items?\]/, (m, t) => { t.total = num(m[1]) }],
    [
      /^\[gw\d+\] \[\s*(\d+)%\] (PASSED|FAILED|ERROR|SKIPPED|XFAIL|XPASS) (\S+)/,
      (m, t) => {
        t.percent = num(m[1])
        outcome(t, g(m, 2), g(m, 3), PYTEST_OUTCOME)
      },
    ],
    [
      /^(\S+::\S+?)\s+(PASSED|FAILED|ERROR|SKIPPED|XFAIL|XPASS)\b(?:.*?\[\s*(\d+)%\])?/,
      (m, t) => {
        if (m[3]) t.percent = num(m[3])
        outcome(t, g(m, 2), g(m, 1), PYTEST_OUTCOME)
      },
    ],
    [
      /^(?:(\S+\.py) )?\s*([.FEsxX]+)\s*\[\s*(\d+)%\]\s*$/,
      (m, t) => {
        marks(t, g(m, 2), PYTEST_MARKS)
        t.percent = num(m[3])
        if (m[1]) t.current = m[1]
      },
    ],
    // A line of marks with no percent: the run was stopped before pytest could end it.
    [/^(?:(\S+\.py) )?\s*([.FEsxX]+)$/, (m, t) => marks(t, g(m, 2), PYTEST_MARKS)],
    [/^(FAILED|ERROR) (\S+)(?: - (.*))?$/, (m, t) => { fail(t, g(m, 2), undefined, m[3]) }],
    [
      /^=*\s*((?:\d+ [a-z]+,? )+)in ([\d.]+s)(?: \(([\d:]+)\))?\s*=*$/,
      (m, t) => {
        const c = phrase(g(m, 1))
        if (c) t.final = c
        t.summary = g(m, 1).trim().replace(/,$/, '')
        t.duration = m[3] ?? g(m, 2)
        t.isDone = true
      },
    ],
    [/^=*\s*no tests ran in ([\d.]+s)/, (m, t) => {
      t.summary = 'no tests ran'
      t.duration = g(m, 1)
      t.isDone = true
    }],
  ],
}

const UNITTEST_MARKS: Record<string, Key> = { '.': 'passed', F: 'failed', E: 'errored', s: 'skipped', x: 'skipped', u: 'passed' }
const UNITTEST_OUTCOME: Record<string, Key> = {
  ok: 'passed',
  FAIL: 'failed',
  ERROR: 'errored',
  skipped: 'skipped',
  'expected failure': 'skipped',
  'unexpected success': 'passed',
}

const unittest: Framework = {
  id: 'unittest',
  label: 'unittest',
  language: 'Python',
  command: /\bunittest\b|manage\.py\s+test\b|\bnose2?\b|\btrial\b/,
  signature: [/^Ran \d+ tests? in [\d.]+s$/m],
  rules: [
    [
      /^(\S+ \([\w.]+\))(?: .*?)? \.\.\. (ok|FAIL|ERROR|skipped|expected failure|unexpected success)\b/,
      (m, t) => outcome(t, g(m, 2), g(m, 1), UNITTEST_OUTCOME),
    ],
    [/^[.FEsxu]+$/, (m, t) => marks(t, g(m, 0), UNITTEST_MARKS)],
    [/^(FAIL|ERROR): (\S+) \(([\w.]+)\)/, (m, t) => { fail(t, `${g(m, 2)} (${g(m, 3)})`) }],
    [/^Ran (\d+) tests? in ([\d.]+s)$/, (m, t) => {
      t.total = num(m[1])
      t.duration = g(m, 2)
    }],
    [
      /^(OK|FAILED)(?: \((.*)\))?$/,
      (m, t) => {
        const p = pairs(m[2] ?? '')
        const f = p.failures ?? 0
        const e = p.errors ?? 0
        const s = (p.skipped ?? 0) + (p['expected failures'] ?? 0)
        const n = t.total ?? sum(t.live)
        t.final = { passed: Math.max(0, n - f - e - s), failed: f, errored: e, skipped: s }
        t.summary = `Ran ${n} tests: ${g(m, 0)}`
        t.isDone = true
      },
    ],
  ],
}

const jest: Framework = {
  id: 'jest',
  label: 'Jest',
  language: 'JavaScript',
  command: /\bjest\b/,
  signature: [/^Test Suites: /m, /^Tests:\s+(?:\d+ \w+, )*\d+ total$/m, /^(?:PASS|FAIL) +\S+\.[cm]?[jt]sx?\b/m],
  rules: [
    [/^(PASS|FAIL)\s+(\S+)/, (m, t) => {
      t.suites[m[1] === 'PASS' ? 'passed' : 'failed']++
      t.current = g(m, 2)
    }],
    [/^\s+[✓√] (.+?)(?: \(\d+(?:\.\d+)? ?m?s\))?$/, pass(1)],
    [/^\s+[✕×✗] (.+?)(?: \(\d+(?:\.\d+)? ?m?s\))?$/, failAt(1)],
    [/^\s+○ (?:skipped )?(.+)$/, skip],
    [/^\s+✎ todo (.+)$/, skip],
    [/^\s+● Test suite failed to run$/, (_m, t) => failed(t, t.current ?? 'a test suite', undefined, 'Test suite failed to run', 'errored')],
    [/^\s+● (.+? › .+)$/, (m, t) => { fail(t, g(m, 1)) }],
    [
      /^Tests:\s+(.*?)(\d+) total$/,
      (m, t) => {
        const c = phrase(g(m, 1))
        if (c) t.final = c
        t.total = num(m[2])
        t.summary = `${g(m, 1)}${g(m, 2)} total`
        t.isDone = true
      },
    ],
    [
      /^Test Suites:\s+(.*?)(?:(\d+) of )?(\d+) total$/,
      (m, t) => {
        const c = phrase(g(m, 1))
        if (c) {
          t.suites.passed = c.passed
          t.suites.failed = c.failed
        }
        t.suites.total = num(m[3])
        if (m[2]) t.suites.index = num(m[2])
      },
    ],
    [/^Time:\s+([^,]+)/, durationAt(1)],
    [/^Ran all test suites/, (_m, t) => { t.isDone = true }],
  ],
}

const vitest: Framework = {
  id: 'vitest',
  label: 'Vitest',
  language: 'JavaScript',
  command: /\bvitest\b/,
  signature: [/^\s*Test Files\s+\d/m, /^\s*(?:RUN|DEV)\s+v\d+\.\d+/m],
  rules: [
    [/^PASS \((\d+)\) FAIL \((\d+)\)$/, (m, t) => {
      const c = { ...zero(), passed: num(m[1]), failed: num(m[2]) }
      t.final = c
      t.total = sum(c)
      t.summary = describe(c)
      t.isDone = true
    }],
    [/^\d+\.\s+FAIL\s+(.+)$/, (m, t) => { fail(t, g(m, 1)) }],
    [/^Time: (\d+(?:\.\d+)?m?s)$/, durationAt(1)],
    [
      /^\s*([✓√❯×✗↓])\s+(\S+\.(?:[cm]?[jt]sx?|vue|svelte))\s+\((\d+) tests?(?: \| (\d+) failed)?(?: \| (\d+) skipped)?\)/,
      (m, t) => {
        const n = num(m[3])
        const f = num(m[4])
        const s = num(m[5])
        addTo(t.bulk, { passed: n - f - s, failed: f, skipped: s })
        t.suites[f > 0 || m[1] === '❯' || m[1] === '×' ? 'failed' : 'passed']++
        t.current = g(m, 2)
      },
    ],
    [/^\s+[✓√] (.+?)(?: \d+m?s)?$/, pass(1)],
    [/^\s+[×✗] (.+?)(?: \d+m?s)?$/, failAt(1)],
    [/^\s+↓ (.+?)(?: \[skipped\])?$/, skip],
    [/^\s*FAIL\s+(.+?)(?:\s+\[.*\])?$/, (m, t) => { fail(t, g(m, 1)) }],
    [/^\s*Tests\s+(.+?)\s+\((\d+)\)$/, (m, t) => {
      const c = phrase(g(m, 1))
      if (c) t.final = c
      t.total = num(m[2])
      t.summary = g(m, 1)
    }],
    [/^\s*Test Files\s+(.+?)\s+\((\d+)\)$/, (m, t) => {
      const c = phrase(g(m, 1))
      if (c) {
        t.suites.passed = c.passed
        t.suites.failed = c.failed
      }
      t.suites.total = num(m[2])
    }],
    [/^\s*Duration\s+(\S+)/, doneWith(1)],
  ],
}

const mocha: Framework = {
  id: 'mocha',
  label: 'Mocha',
  language: 'JavaScript',
  command: /\bmocha\b/,
  signature: [/^\s+\d+ passing \(/m],
  rules: [
    [/^\s+[✓✔] (.+?)(?: \(\d+ms\))?$/, pass(1)],
    [/^\s+(\d+)\) (.+)$/, (m, t) => {
      if (once(t, `mocha#${g(m, 1)}`)) failed(t, g(m, 2))
    }],
    [/^\s+- (.+)$/, skip],
    [/^\s+(\d+) passing \((.+)\)$/, (m, t) => {
      final(t).passed = num(m[1])
      t.duration = g(m, 2)
      t.isDone = true
    }],
    [/^\s+(\d+) failing$/, (m, t) => { final(t).failed = num(m[1]) }],
    [/^\s+(\d+) pending$/, (m, t) => { final(t).skipped = num(m[1]) }],
  ],
}

const nodeTest: Framework = {
  id: 'node-test',
  label: 'node:test',
  language: 'JavaScript',
  command: /\bnode\b[^|;&]*\s--test\b/,
  signature: [/^ℹ (?:tests|pass|fail) \d+$/m],
  rules: [
    [/^\s*✔ (.+?) \([\d.]+ms\)$/, pass(1)],
    [/^\s*✖ (.+?) \([\d.]+ms\)$/, failAt(1)],
    [/^\s*﹣ (.+?) \([\d.]+ms\) # SKIP/, skip],
    [/^ℹ tests (\d+)$/, (m, t) => { t.total = num(m[1]) }],
    [/^ℹ pass (\d+)$/, (m, t) => { final(t).passed = num(m[1]) }],
    [/^ℹ fail (\d+)$/, (m, t) => { final(t).failed = num(m[1]) }],
    [/^ℹ (?:skipped|todo) (\d+)$/, (m, t) => { final(t).skipped += num(m[1]) }],
    [/^ℹ cancelled (\d+)$/, (m, t) => { final(t).errored = num(m[1]) }],
    [/^ℹ duration_ms ([\d.]+)$/, (m, t) => {
      t.duration = ms(num(m[1]))
      t.isDone = true
    }],
  ],
}

const tap: Framework = {
  id: 'tap',
  label: 'TAP',
  language: 'Any',
  command: /\bprove\b|\bbats\b|\btape\b|--test-reporter[= ]tap\b/,
  signature: [/^TAP version \d+$/m, /^1\.\.\d+$/m],
  rules: [
    [/^1\.\.(\d+)/, (m, t) => { t.total = num(m[1]) }],
    [
      /^(not )?ok (\d+)(?: -)? ?(.*?)(?:\s+#\s*(SKIP|TODO)\b.*)?$/i,
      (m, t) => {
        const name = g(m, 3) || `test ${g(m, 2)}`
        t.current = name
        if (m[4]) t.live.skipped++
        else if (m[1]) failed(t, name)
        else t.live.passed++
      },
    ],
    [/^# tests (\d+)$/, (m, t) => { t.total = num(m[1]) }],
    [/^# (pass|fail|skipped|skip|todo|cancelled) (\d+)$/, (m, t) => {
      const key = WORDS[g(m, 1)]
      if (key) final(t)[key] += num(m[2])
    }],
    [/^# duration_ms ([\d.]+)$/, (m, t) => {
      t.duration = ms(num(m[1]))
      t.isDone = true
    }],
    [/^Result: (PASS|FAIL)$/, (m, t) => {
      t.isDone = true
      if (m[1] === 'FAIL') t.isFailed = true
    }],
    [/^Files=\d+, Tests=(\d+),/, (m, t) => { t.total = num(m[1]) }],
  ],
}

const GO_ACTION: Record<string, Key> = { pass: 'passed', fail: 'failed', skip: 'skipped' }

const go: Framework = {
  id: 'go',
  label: 'go test',
  language: 'Go',
  command: /\bgo\s+test\b|\bgotestsum\b/,
  signature: [
    /^=== RUN\s/m,
    /^\s*--- (?:PASS|FAIL|SKIP): /m,
    /^(?:ok|FAIL)\s+\S+\s+(?:[\d.]+s|\(cached\))/m,
    /"Action":"(?:run|pass|fail)"/,
  ],
  rules: [
    [
      /^\{.*"Action":"\w+".*\}$/,
      (m, t) => {
        let j: { Action?: string; Test?: string; Package?: string } = {}
        try {
          j = JSON.parse(g(m, 0)) as typeof j
        } catch {
          return
        }
        const action = j.Action ?? ''
        if (j.Test) {
          if (action === 'run') t.current = j.Test
          const key = GO_ACTION[action]
          if (key === 'failed') failed(t, j.Test, j.Package)
          else if (key === 'passed') passed(t, j.Test)
          else if (key) t.live[key]++
        } else if (j.Package && (action === 'pass' || action === 'fail')) {
          t.suites[action === 'pass' ? 'passed' : 'failed']++
        }
      },
    ],
    [/^=== RUN\s+(\S+)/, (m, t) => { t.current = g(m, 1) }],
    [/^\s*--- (PASS|FAIL|SKIP): (\S+) \(([\d.]+s)\)/, (m, t) => {
      const key = GO_ACTION[g(m, 1).toLowerCase()]
      if (key === 'failed') failed(t, g(m, 2))
      else if (key === 'passed') passed(t, g(m, 2))
      else if (key) t.live[key]++
    }],
    [/^(PASS|FAIL|SKIP) (\S+) \(([\d.]+s)\)$/, (m, t) => {
      const key = GO_ACTION[g(m, 1).toLowerCase()]
      if (key === 'failed') failed(t, g(m, 2))
      else if (key === 'passed') passed(t, g(m, 2))
      else if (key) t.live[key]++
    }],
    [/^(ok|FAIL)\s+(\S+)\s+(?:[\d.]+s|\(cached\))/, (m, t) => {
      t.suites[m[1] === 'ok' ? 'passed' : 'failed']++
      t.current = g(m, 2)
    }],
    [/^FAIL\s+(\S+) \[(build failed|setup failed)\]/, (m, t) => {
      t.suites.failed++
      failed(t, g(m, 1), undefined, g(m, 2), 'errored')
    }],
    [/^DONE (\d+) tests?(.*?) in ([\d.]+s)$/, (m, t) => {
      const c = phrase(g(m, 2)) ?? zero()
      const n = num(m[1])
      t.final = { passed: Math.max(0, n - c.failed - c.skipped - c.errored), failed: c.failed, skipped: c.skipped, errored: c.errored }
      t.total = n
      t.duration = g(m, 3)
      t.isDone = true
    }],
  ],
}

const RUST_OUTCOME: Record<string, Key> = { ok: 'passed', FAILED: 'failed', ignored: 'skipped' }
const NEXTEST_OUTCOME: Record<string, Key> = {
  PASS: 'passed',
  FLAKY: 'passed',
  SKIP: 'skipped',
  FAIL: 'failed',
  TIMEOUT: 'failed',
  SIGSEGV: 'errored',
  SIGABRT: 'errored',
  LEAK: 'failed',
}

const cargo: Framework = {
  id: 'cargo',
  label: 'cargo test',
  language: 'Rust',
  command: /\bcargo\s+(?:\+\S+\s+)?(?:test|nextest)\b/,
  signature: [/^running \d+ tests?$/m, /^test result: /m, /^\s+Starting \d+ tests? across/m, /^\s+Summary \[/m],
  rules: [
    [/^running (\d+) tests?$/, (m, t) => { t.total = (t.total ?? 0) + num(m[1]) }],
    [/^test (\S+)(?: - should panic)? \.\.\. (ok|FAILED|ignored)\b/, (m, t) => outcome(t, g(m, 2), g(m, 1), RUST_OUTCOME)],
    [/^test result: (ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored/, (m, t) => {
      addTo(t.bulk, { passed: num(m[2]), failed: num(m[3]), skipped: num(m[4]) })
      if (m[1] === 'FAILED') t.isFailed = true
    }],
    [/^---- (\S+) stdout ----$/, (m, t) => { fail(t, g(m, 1)) }],
    [/^\s+Starting (\d+) tests? across/, (m, t) => { t.total = num(m[1]) }],
    [/^\s+(PASS|FAIL|SKIP|SIGSEGV|SIGABRT|TIMEOUT|LEAK|FLAKY) \[\s*[\d.]+s\]\s+(.+)$/, (m, t) => outcome(t, g(m, 1), g(m, 2), NEXTEST_OUTCOME)],
    [/^\s+Summary \[\s*([\d.]+s)\] (\d+) tests? run: (.*)$/, (m, t) => {
      const c = phrase(g(m, 3))
      if (c) t.final = c
      t.total = num(m[2])
      t.duration = g(m, 1)
      t.summary = `${g(m, 2)} tests run: ${g(m, 3)}`
      t.isDone = true
    }],
    [/^error: (?:test failed|\d+ targets? failed)/, (_m, t) => {
      t.isFailed = true
      t.isDone = true
    }],
  ],
}

const maven: Framework = {
  id: 'maven',
  label: 'Maven',
  language: 'Java',
  command: /\bmvnw?\b/,
  signature: [/^(?:\[\w+\]\s+)?Tests run: \d+, Failures: \d+/m, /T E S T S/],
  rules: [
    [/^(?:\[\w+\]\s+)?Running (\S+)$/, (m, t) => { t.current = g(m, 1) }],
    [
      /^(?:\[\w+\]\s+)?Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)(.*)$/,
      (m, t) => {
        const n = num(m[1])
        const f = num(m[2])
        const e = num(m[3])
        const s = num(m[4])
        const c = { passed: Math.max(0, n - f - e - s), failed: f, errored: e, skipped: s }
        // A class's line ends `in com.x.FooTest`; the totals after `Results:` do not.
        const cls = / in (\S+)\s*$/.exec(g(m, 5))?.[1]
        if (cls) {
          addTo(t.bulk, c)
          t.suites[f + e > 0 ? 'failed' : 'passed']++
          t.current = cls
        } else {
          addTo(final(t), c)
        }
      },
    ],
    [/^\[ERROR\] (\S+?)(?:\(([\w.$]+)\))?\s+(?:--\s+)?Time elapsed: .*<<< (?:FAILURE|ERROR)!$/, (m, t) => {
      fail(t, m[2] ? `${g(m, 2)}.${g(m, 1)}` : g(m, 1))
    }],
    [/^\[ERROR\]\s{2,}(?:Run \d+: )?([\w.$]+?)(?::(\d+))?\s+(\S.*)$/, (m, t) => {
      fail(t, g(m, 1), m[2] ? `line ${g(m, 2)}` : undefined, m[3])
    }],
    [/^\[INFO\] BUILD (SUCCESS|FAILURE)$/, (m, t) => {
      t.isDone = true
      if (m[1] === 'FAILURE') t.isFailed = true
      t.verdict = `BUILD ${g(m, 1)}`
    }],
    [/^\[INFO\] Total time:\s+(.+)$/, durationAt(1)],
  ],
}

const GRADLE_OUTCOME: Record<string, Key> = { PASSED: 'passed', FAILED: 'failed', SKIPPED: 'skipped' }

const gradle: Framework = {
  id: 'gradle',
  label: 'Gradle',
  language: 'Java/Kotlin',
  command: /\bgradlew?\b/,
  signature: [/^> Task :/m, /^BUILD (?:SUCCESSFUL|FAILED)\b/m, /^\S.* > .+ (?:PASSED|FAILED|SKIPPED)$/m],
  rules: [
    [/^(\S.*?) > (.+?) (PASSED|FAILED|SKIPPED)$/, (m, t) => outcome(t, g(m, 3), `${g(m, 1)} > ${g(m, 2)}`, GRADLE_OUTCOME)],
    [/^(\d+) tests? completed(?:, (\d+) failed)?(?:, (\d+) skipped)?/, (m, t) => {
      const n = num(m[1])
      const f = num(m[2])
      const s = num(m[3])
      addTo(final(t), { passed: n - f - s, failed: f, skipped: s })
    }],
    [/^Starting (\d+) tests? on (.+)$/, (m, t) => { t.total = (t.total ?? 0) + num(m[1]) }],
    [/^Tests on (.+?) failed: (\d+) of (\d+)$/, (m, t) => {
      addTo(final(t), { failed: num(m[2]), passed: num(m[3]) - num(m[2]) })
    }],
    [/^> Task (:\S*[tT]est\S*)/, (m, t) => { t.current = g(m, 1) }],
    [/^BUILD (SUCCESSFUL|FAILED)(?: in (.+))?$/, (m, t) => {
      t.isDone = true
      t.isFailed = m[1] === 'FAILED'
      if (m[2]) t.duration = m[2]
      t.verdict = `BUILD ${g(m, 1)}`
    }],
  ],
}

const DOTNET_KEY: Record<string, Key> = { Passed: 'passed', Failed: 'failed', Skipped: 'skipped' }

const dotnet: Framework = {
  id: 'dotnet',
  label: 'dotnet test',
  language: 'C#',
  command: /\bdotnet\s+test\b|\bvstest\.console\b/,
  signature: [/^(?:Passed|Failed)!\s+- Failed:/m, /^Test summary: total:/m, /^Total tests: \d+$/m, /^Starting test execution/m],
  rules: [
    [
      /^(Passed|Failed)!\s+-\s+Failed:\s+(\d+), Passed:\s+(\d+), Skipped:\s+(\d+), Total:\s+(\d+)(?:, Duration:\s+([^-]+?))?(?:\s+-\s+(\S+).*)?$/,
      (m, t) => {
        addTo(final(t), { failed: num(m[2]), passed: num(m[3]), skipped: num(m[4]) })
        t.total = (t.total ?? 0) + num(m[5])
        t.suites[m[1] === 'Passed' ? 'passed' : 'failed']++
        if (m[6]) t.duration = m[6].trim()
        if (m[7]) t.current = m[7]
      },
    ],
    [/^Test summary: total: (\d+), failed: (\d+), succeeded: (\d+), skipped: (\d+), duration: (.+)$/, (m, t) => {
      t.final = { passed: num(m[3]), failed: num(m[2]), skipped: num(m[4]), errored: 0 }
      t.total = num(m[1])
      t.duration = g(m, 5)
      t.isDone = true
    }],
    [/^Total tests: (\d+)$/, (m, t) => { t.total = num(m[1]) }],
    [/^\s+(Passed|Failed|Skipped): (\d+)$/, (m, t) => {
      const key = DOTNET_KEY[g(m, 1)]
      if (key) final(t)[key] = num(m[2])
    }],
    [/^\s+(Passed|Failed|Skipped) (\S.*?)(?: \[[^\]]+\])?$/, (m, t) => outcome(t, g(m, 1), g(m, 2), DOTNET_KEY)],
    [/^Test Run (Successful|Failed|Aborted)\.$/, (m, t) => {
      t.isDone = true
      if (m[1] !== 'Successful') t.isFailed = true
    }],
    [/^\s*Total time: (.+)$/, durationAt(1)],
  ],
}

const RSPEC_MARKS: Record<string, Key> = { '.': 'passed', F: 'failed', '*': 'skipped' }

const rspec: Framework = {
  id: 'rspec',
  label: 'RSpec',
  language: 'Ruby',
  command: /\brspec\b/,
  signature: [/^\d+ examples?, \d+ failures?/m, /^rspec \.\/\S+/m],
  rules: [
    [/^[.F*]+$/, (m, t) => marks(t, g(m, 0), RSPEC_MARKS)],
    [/^\s+(.+) \(FAILED - \d+\)$/, failAt(1)],
    [/^\s+(.+) \(PENDING: .*\)$/, skip],
    [
      /^(\d+) examples?, (\d+) failures?(?:, (\d+) pending)?(?:, (\d+) errors? occurred outside of examples)?/,
      (m, t) => {
        const n = num(m[1])
        const f = num(m[2])
        const p = num(m[3])
        t.final = { passed: Math.max(0, n - f - p), failed: f, skipped: p, errored: num(m[4]) }
        t.total = n
        t.summary = g(m, 0)
        t.isDone = true
      },
    ],
    [/^rspec (\.\/\S+?)(?::(\d+)|\[[\d:]+\])? # (.+)$/, (m, t) => {
      fail(t, g(m, 3), m[2] ? `${g(m, 1)}:${g(m, 2)}` : g(m, 1))
    }],
    [/^Finished in (.+?)(?: \(files took .*\))?$/, durationAt(1)],
  ],
}

const MINITEST_MARKS: Record<string, Key> = { '.': 'passed', F: 'failed', E: 'errored', S: 'skipped' }

const minitest: Framework = {
  id: 'minitest',
  label: 'Minitest',
  language: 'Ruby',
  command: /\b(?:rake|rails)\s+test\b|\bminitest\b/,
  signature: [/^\d+ runs, \d+ assertions, \d+ failures, \d+ errors, \d+ skips$/m, /^# Running:$/m],
  rules: [
    [/^[.FES]+$/, (m, t) => marks(t, g(m, 0), MINITEST_MARKS)],
    [/^(\w[\w:]*#\S+) \[(.+?)\]:?$/, (m, t) => { fail(t, g(m, 1), g(m, 2)) }],
    [/^(\d+) runs, \d+ assertions, (\d+) failures, (\d+) errors, (\d+) skips$/, (m, t) => {
      const n = num(m[1])
      const f = num(m[2])
      const e = num(m[3])
      const s = num(m[4])
      t.final = { passed: Math.max(0, n - f - e - s), failed: f, errored: e, skipped: s }
      t.total = n
      t.summary = g(m, 0)
      t.isDone = true
    }],
    [/^Finished in ([\d.]+s)/, durationAt(1)],
  ],
}

const PHPUNIT_MARKS: Record<string, Key> = {
  '.': 'passed',
  F: 'failed',
  E: 'errored',
  S: 'skipped',
  I: 'skipped',
  R: 'passed',
  W: 'passed',
  D: 'passed',
  N: 'passed',
}

const phpunit: Framework = {
  id: 'phpunit',
  label: 'PHPUnit',
  language: 'PHP',
  command: /\bphpunit\b|\bpest\b|\bparatest\b|\bartisan\s+test\b/,
  signature: [
    /^PHPUnit \d+\./m,
    /\s\d+ \/ \d+ \(\s*\d+%\)$/m,
    /^OK \(\d+ tests?, \d+ assertions?\)$/m,
    /^Tests: \d+, Assertions: \d+/m,
    /^\s+Tests:\s+.*\(\d+ assertions?\)$/m,
  ],
  rules: [
    [/^([.FEWRSIDN]*)\s+(\d+) \/ (\d+) \(\s*(\d+)%\)$/, (m, t) => {
      marks(t, g(m, 1), PHPUNIT_MARKS)
      t.done = num(m[2])
      t.total = num(m[3])
      t.percent = num(m[4])
    }],
    [/^OK \((\d+) tests?, \d+ assertions?\)$/, (m, t) => {
      t.final = { ...zero(), passed: num(m[1]) }
      t.total = num(m[1])
      t.summary = g(m, 0)
      t.isDone = true
    }],
    [/^Tests: (\d+), Assertions: \d+(.*?)\.?$/, (m, t) => {
      const p = pairs(g(m, 2))
      const n = num(m[1])
      const f = p.failures ?? 0
      const e = p.errors ?? 0
      const s = (p.skipped ?? 0) + (p.incomplete ?? 0)
      t.final = { passed: Math.max(0, n - f - e - s), failed: f, errored: e, skipped: s }
      t.total = n
      t.summary = g(m, 0)
      t.isDone = true
    }],
    [/^(\d+)\) ([\w\\]+::\w+)/, (m, t) => { fail(t, g(m, 2)) }],
    [/^Time: ([\d:.]+)/, durationAt(1)],
    // Pest prints its own lines.
    [/^\s+[✓✔] (.+?)(?:\s+[\d.]+m?s)?$/, pass(1)],
    [/^\s+[⨯✗✘] (.+?)(?:\s+[\d.]+m?s)?$/, failAt(1)],
    [/^\s+FAILED\s+(\S.*? > .+?)(?:\s{2,}\S.*)?$/, (m, t) => { fail(t, g(m, 1)) }],
    [/^\s+Tests:\s+(.+?)(?: \(\d+ assertions?\))?$/, (m, t) => {
      const c = phrase(g(m, 1))
      if (c) t.final = c
      t.summary = g(m, 1)
    }],
    [/^\s+Duration:\s+(.+)$/, doneWith(1)],
  ],
}

const PLAYWRIGHT_MARK: Record<string, Key> = { '✓': 'passed', ok: 'passed', '✘': 'failed', x: 'failed', '-': 'skipped', '°': 'skipped' }
const PLAYWRIGHT_DOTS: Record<string, Key> = { '·': 'passed', '±': 'passed', F: 'failed', T: 'failed', '×': 'failed', '°': 'skipped' }

const playwright: Framework = {
  id: 'playwright',
  label: 'Playwright',
  language: 'JavaScript',
  command: /\bplaywright\s+test\b/,
  signature: [/^Running \d+ tests? using \d+ workers?/m, /\[(?:chromium|firefox|webkit|Mobile [^\]]+)\] › /m],
  rules: [
    [/^Running (\d+) tests? using \d+ workers?/, (m, t) => { t.total = num(m[1]) }],
    [/^\[(\d+)\/(\d+)\] (?:\[[^\]]+\] › )?(.+)$/, (m, t) => {
      t.done = num(m[1])
      t.total = num(m[2])
      t.current = g(m, 3)
    }],
    [
      /^\s+(✓|✘|-|°|ok|x)\s+(\d+)\s+(.+?)(?:\s+\((?:retry #\d+|[\d.]+m?s)\))*\s*$/,
      (m, t) => {
        const key = PLAYWRIGHT_MARK[g(m, 1)]
        t.current = g(m, 3)
        if (key === 'failed') failed(t, g(m, 3))
        else if (key === 'passed') passed(t, g(m, 3))
        else if (key) t.live[key]++
      },
    ],
    [/^[·×±°FT]+$/, (m, t) => marks(t, g(m, 0), PLAYWRIGHT_DOTS)],
    [/^\s+\d+\) (.+? › .+?)\s*─+\s*$/, (m, t) => { fail(t, g(m, 1)) }],
    [/^\s+(\d+) (passed|failed|flaky|skipped|did not run|interrupted)(?: \((.+)\))?$/, (m, t) => {
      const key = WORDS[g(m, 2)]
      if (key) final(t)[key] += num(m[1])
      if (m[3]) t.duration = m[3]
      t.isDone = true
    }],
    [/^\s{4}\[([^\]]+)\] › (.+?)\s*─*$/, (m, t) => { fail(t, `[${g(m, 1)}] › ${g(m, 2)}`) }],
  ],
}

const cypress: Framework = {
  id: 'cypress',
  label: 'Cypress',
  language: 'JavaScript',
  command: /\bcypress\s+run\b/,
  signature: [/\(Run Starting\)/, /Running:\s+\S+\s+\(\d+ of \d+\)/],
  rules: [
    [/Running:\s+(\S+)\s+\((\d+) of (\d+)\)/, (m, t) => {
      t.current = g(m, 1)
      t.suites.index = num(m[2]) - 1
      t.suites.total = num(m[3])
    }],
    [/^\s+[✓✔] (.+?)(?: \(\d+m?s\))?$/, pass(1)],
    [/^\s+(\d+)\) (.+)$/, (m, t) => {
      if (once(t, `cypress#${t.current ?? ''}#${g(m, 1)}`)) failed(t, g(m, 2))
    }],
    [/^\s+- (.+)$/, skip],
    [/│\s+(Passing|Failing|Pending|Skipped):\s+(\d+)\s+│/, (m, t) => {
      const key: Key = m[1] === 'Passing' ? 'passed' : m[1] === 'Failing' ? 'failed' : 'skipped'
      t.bulk[key] += num(m[2])
      if (m[1] === 'Failing') t.suites[num(m[2]) > 0 ? 'failed' : 'passed']++
    }],
    [
      /^\s*[✔✖]\s+(All specs passed!|\d+ of \d+ failed \(\d+%\))\s+([\d:]+)\s+(\d+)\s+(\d+|-)\s+(\d+|-)\s+(\d+|-)\s+(\d+|-)\s*$/,
      (m, t) => {
        t.final = { passed: num(m[4]), failed: num(m[5]), skipped: num(m[6]) + num(m[7]), errored: 0 }
        t.total = num(m[3])
        t.duration = g(m, 2)
        t.summary = g(m, 1)
        t.isDone = true
      },
    ],
    [/^\s*\(Run Finished\)/, (_m, t) => { t.isDone = true }],
  ],
}

const wdio: Framework = {
  id: 'wdio',
  label: 'WebdriverIO',
  language: 'JavaScript',
  command: /\bwdio\b/,
  signature: [/^Spec Files:\s/m, /"spec" Reporter:/],
  rules: [
    [/^(?:\[[^\]]+\])?\s*[✓✔] (.+)$/, pass(1)],
    [/^(?:\[[^\]]+\])?\s*[✖✗] (.+)$/, failAt(1)],
    [/^(?:\[[^\]]+\])?\s*(\d+) passing \((.+)\)$/, (m, t) => { t.bulk.passed += num(m[1]) }],
    [/^(?:\[[^\]]+\])?\s*(\d+) failing$/, (m, t) => { t.bulk.failed += num(m[1]) }],
    [/^(?:\[[^\]]+\])?\s*(\d+) (?:pending|skipped)$/, (m, t) => { t.bulk.skipped += num(m[1]) }],
    [
      /^Spec Files:\s+(.*?)(\d+) total \((\d+)% completed\)(?: in (\S+))?/,
      (m, t) => {
        const c = phrase(g(m, 1))
        if (c) {
          t.suites.passed = c.passed
          t.suites.failed = c.failed
        }
        t.percent = num(m[3])
        if (m[4]) t.duration = m[4]
        if (t.percent >= 100) t.isDone = true
      },
    ],
  ],
}

const XCTEST_OUTCOME: Record<string, Key> = { passed: 'passed', failed: 'failed', skipped: 'skipped' }

const xctest: Framework = {
  id: 'xctest',
  label: 'XCTest',
  language: 'Swift',
  command: /\bxcodebuild\b.*\btest\b|\bswift\s+test\b|\bxctool\b/,
  signature: [
    /^Test [Cc]ase '.+' (?:started|passed|failed)/m,
    /^\*\* TEST (?:SUCCEEDED|FAILED) \*\*/m,
    /^\S+ Test run with \d+ tests?/m,
    /^Test Suite '.+' started/m,
  ],
  rules: [
    [/^Test [Cc]ase '-?\[?([^'\]]+?)\]?' started/, (m, t) => { t.current = g(m, 1) }],
    [/^Test [Cc]ase '-?\[?([^'\]]+?)\]?' (passed|failed|skipped)\b/, (m, t) => outcome(t, g(m, 2), g(m, 1), XCTEST_OUTCOME)],
    [/^(\S+:\d+): error: -?\[?([^\]]+?)\]? : (.+)$/, (m, t) => { fail(t, g(m, 2), g(m, 1), m[3]) }],
    [
      /^\s*Executed (\d+) tests?, with (?:(\d+) tests? skipped and )?(\d+) failures? \((\d+) unexpected\) in ([\d.]+)/,
      (m, t) => {
        const n = num(m[1])
        if (t.final && sum(t.final) > n) return
        const s = num(m[2])
        const f = num(m[3])
        t.final = { passed: Math.max(0, n - s - f), failed: f, skipped: s, errored: 0 }
        t.duration = `${g(m, 5)}s`
      },
    ],
    [/^\*\* TEST (SUCCEEDED|FAILED) \*\*/, (m, t) => {
      t.isDone = true
      if (m[1] === 'FAILED') t.isFailed = true
      t.verdict = `TEST ${g(m, 1)}`
    }],
    // Swift Testing.
    [/^\S+ Test run with (\d+) tests? (passed|failed) after ([\d.]+) seconds/, (m, t) => {
      t.total = num(m[1])
      t.duration = `${g(m, 3)}s`
      if (m[2] === 'failed') t.isFailed = true
      t.isDone = true
    }],
    [/^\S+ Test (.+?) recorded an issue at (\S+?):? (.+)$/, (m, t) => { fail(t, g(m, 1), g(m, 2), m[3]) }],
    [/^\S+ Test (.+?) (passed|failed|skipped)\b/, (m, t) => outcome(t, g(m, 2), g(m, 1), XCTEST_OUTCOME)],
  ],
}

const gtest: Framework = {
  id: 'gtest',
  label: 'GoogleTest',
  language: 'C++',
  signature: [/^\[==========\] Running \d+ tests? from/m, /^\[ RUN {6}\]/m],
  rules: [
    [/^\[==========\] Running (\d+) tests? from/, (m, t) => { t.total = (t.total ?? 0) + num(m[1]) }],
    [/^\[ RUN {6}\] (\S+)/, (m, t) => { t.current = g(m, 1) }],
    [/^\[ {7}OK \] (\S+) \(\d+ ms\)/, (_m, t) => { t.live.passed++ }],
    [/^\[ {2}FAILED {2}\] (\S+?)(?:, where .*)? \(\d+ ms\)$/, failAt(1)],
    [/^\[ {2}SKIPPED \] (\S+) \(\d+ ms\)/, skip],
    [/^\[ {2}FAILED {2}\] (\S+?)(?:, where .*)?$/, (m, t) => {
      if (!/^\d+ tests?,/.test(g(m, 1))) fail(t, g(m, 1))
    }],
    [/^\[ {2}PASSED {2}\] (\d+) tests?\.$/, (m, t) => { final(t).passed = num(m[1]) }],
    [/^\[ {2}FAILED {2}\] (\d+) tests?, listed below:$/, (m, t) => { final(t).failed = num(m[1]) }],
    [/^\[ {2}SKIPPED \] (\d+) tests?, listed below:$/, (m, t) => { final(t).skipped = num(m[1]) }],
    [/^\[==========\] \d+ tests? from \d+ test (?:suites?|cases?) ran\. \((\d+ ms) total\)$/, doneWith(1)],
  ],
}

const catch2: Framework = {
  id: 'catch2',
  label: 'Catch2',
  language: 'C++',
  signature: [/^test cases:\s+\d+ \|/m, /^All tests passed \(\d+ assertions? in \d+ test cases?\)/m],
  rules: [
    [/^All tests passed \(\d+ assertions? in (\d+) test cases?\)$/, (m, t) => {
      t.final = { ...zero(), passed: num(m[1]) }
      t.total = num(m[1])
      t.summary = g(m, 0)
      t.isDone = true
    }],
    [/^test cases:\s+(\d+) \|(.*)$/, (m, t) => {
      const c = phrase(g(m, 2))
      if (c) t.final = c
      t.total = num(m[1])
      t.summary = g(m, 0)
      t.isDone = true
    }],
    [/^(\S+:\d+): FAILED:$/, (m, t) => { fail(t, t.current ?? g(m, 1), g(m, 1)) }],
  ],
}

const CTEST_PASS = /^(?:Passed)$/
const CTEST_SKIP = /^(?:Not Run|Skipped)/

const ctest: Framework = {
  id: 'ctest',
  label: 'CTest',
  language: 'C/C++',
  command: /\bctest\b/,
  signature: [/^\s*\d+\/\d+ Test\s+#\d+: /m, /tests passed, \d+ tests? failed out of \d+/],
  rules: [
    [/^\s*Start\s+\d+: (\S+)/, (m, t) => { t.current = g(m, 1) }],
    [/^\s*(\d+)\/(\d+) Test\s+#\d+: (\S+) \.*\s*\**([A-Za-z][^\d]*?)\s+[\d.]+ sec/, (m, t) => {
      t.done = num(m[1])
      t.total = num(m[2])
      const status = g(m, 4)
      if (CTEST_PASS.test(status)) t.live.passed++
      else if (CTEST_SKIP.test(status)) t.live.skipped++
      else failed(t, g(m, 3), undefined, status)
    }],
    [/^(\d+)% tests passed, (\d+) tests? failed out of (\d+)/, (m, t) => {
      const n = num(m[3])
      const f = num(m[2])
      t.final = { passed: n - f - t.live.skipped, failed: f, skipped: t.live.skipped, errored: 0 }
      t.total = n
      t.summary = g(m, 0)
      t.isDone = true
    }],
    [/^\s+\d+ - (\S+) \((.+)\)$/, (m, t) => { fail(t, g(m, 1), undefined, m[2]) }],
    [/^Total Test time \(real\) =\s+(.+)$/, durationAt(1)],
  ],
}

const EXUNIT_MARKS: Record<string, Key> = { '.': 'passed', F: 'failed', '*': 'skipped' }

const exunit: Framework = {
  id: 'exunit',
  label: 'ExUnit',
  language: 'Elixir',
  command: /\bmix\s+test\b/,
  signature: [/^(?:\d+ doctests?, )?(?:\d+ properties, )?\d+ tests?, \d+ failures?/m],
  rules: [
    [/^[.F*]+$/, (m, t) => marks(t, g(m, 0), EXUNIT_MARKS)],
    [
      /^(?:(\d+) doctests?, )?(?:(\d+) properties, )?(\d+) tests?, (\d+) failures?(?:, (\d+) (?:skipped|excluded))?(?:, (\d+) invalid)?/,
      (m, t) => {
        const n = num(m[1]) + num(m[2]) + num(m[3])
        const f = num(m[4])
        const s = num(m[5])
        t.final = { passed: Math.max(0, n - f - s - num(m[6])), failed: f, skipped: s, errored: num(m[6]) }
        t.total = n
        t.summary = g(m, 0)
        t.isDone = true
      },
    ],
    [/^\s+\d+\) (?:test|doctest|property) (.+?) \((\S+)\)$/, (m, t) => { fail(t, `${g(m, 2)}: ${g(m, 1)}`) }],
    [/^\s+(test\/\S+:\d+)$/, (m, t) => {
      const last = t.failures.at(-1)
      if (last && !last.where) last.where = g(m, 1)
    }],
    [/^Finished in ([\d.]+) seconds/, (m, t) => { t.duration = `${g(m, 1)}s` }],
  ],
}

const dart: Framework = {
  id: 'dart',
  label: 'dart test',
  language: 'Dart',
  command: /\b(?:dart|flutter)\s+test\b/,
  signature: [/^\d+:\d\d \+\d+/m],
  rules: [
    [/^(\d+:\d\d) \+(\d+)(?: ~(\d+))?(?: -(\d+))?: (.*)$/, (m, t) => {
      // Dart prints running totals, not one line per test.
      t.live = { passed: num(m[2]), skipped: num(m[3]), failed: num(m[4]), errored: 0 }
      t.duration = g(m, 1)
      const text = g(m, 5)
      if (/^(?:All tests passed!|Some tests failed\.)$/.test(text)) {
        t.isDone = true
        t.summary = text
      } else {
        const failing = / \[E\]$/.exec(text)
        if (failing) fail(t, text.slice(0, failing.index))
        else t.current = text
      }
    }],
  ],
}

const bun: Framework = {
  id: 'bun',
  label: 'bun test',
  language: 'TypeScript',
  command: /\bbun\s+test\b/,
  signature: [/^Ran \d+ tests? across \d+ files?\./m, /^\(pass\) /m, /^bun test v/m],
  rules: [
    [/^\s*(?:\(pass\)|✓) (.+?)(?: \[[\d.]+m?s\])?$/, pass(1)],
    [/^\s*(?:\(fail\)|✗) (.+?)(?: \[[\d.]+m?s\])?$/, failAt(1)],
    [/^\s*(?:\(skip\)|\(todo\)|») (.+)$/, skip],
    [/^\s*(\d+) (pass|fail|skip|todo)$/, (m, t) => {
      const key = WORDS[g(m, 2)]
      if (key) final(t)[key] += num(m[1])
    }],
    [/^Ran (\d+) tests? across \d+ files?\. \[(.+?)\]$/, (m, t) => {
      t.total = num(m[1])
      t.duration = g(m, 2)
      t.isDone = true
    }],
  ],
}

const DENO_OUTCOME: Record<string, Key> = { ok: 'passed', FAILED: 'failed', ignored: 'skipped' }

const deno: Framework = {
  id: 'deno',
  label: 'deno test',
  language: 'TypeScript',
  command: /\bdeno\s+test\b/,
  signature: [/^running \d+ tests? from /m, /^(?:ok|FAILED) \| \d+ passed/m],
  rules: [
    [/^running (\d+) tests? from (\S+)$/, (m, t) => {
      t.total = (t.total ?? 0) + num(m[1])
      t.current = g(m, 2)
    }],
    [/^(ok|FAILED) \| (\d+) passed(?: \(\d+ steps?\))? \| (\d+) failed(?: \(\d+ steps?\))?(?: \| (\d+) ignored)?.*\((.+)\)$/, (m, t) => {
      t.final = { passed: num(m[2]), failed: num(m[3]), skipped: num(m[4]), errored: 0 }
      t.duration = g(m, 5)
      t.isDone = true
    }],
    [/^(\S.*?) => (\S+:\d+:\d+)$/, (m, t) => { fail(t, g(m, 1), g(m, 2)) }],
    [/^(\S.*?) \.\.\. (ok|FAILED|ignored)(?: \(.+\))?$/, (m, t) => outcome(t, g(m, 2), g(m, 1), DENO_OUTCOME)],
  ],
}

const testthat: Framework = {
  id: 'testthat',
  label: 'testthat',
  language: 'R',
  signature: [/\[ FAIL \d+ \| WARN \d+ \| SKIP \d+ \| PASS \d+ \]/],
  rules: [
    [/\[ FAIL (\d+) \| WARN \d+ \| SKIP (\d+) \| PASS (\d+) \]/, (m, t) => {
      // A running total, printed again at the end.
      t.live = { passed: num(m[3]), failed: num(m[1]), skipped: num(m[2]), errored: 0 }
    }],
    [/^── (?:Failure|Error) \('?(.+?)'?\): (.+?) ─+$/, (m, t) => { fail(t, g(m, 2), g(m, 1)) }],
    [/^══ (?:DONE|Results) /, (_m, t) => { t.isDone = true }],
  ],
}

const BUSTED_MARKS: Record<string, Key> = { '●': 'passed', '◼': 'failed', '✱': 'errored', '◌': 'skipped' }

const busted: Framework = {
  id: 'busted',
  label: 'busted',
  language: 'Lua',
  command: /\bbusted\b/,
  signature: [/^\d+ successes? \/ \d+ failures? \/ \d+ errors? \/ \d+ pending/m],
  rules: [
    [/^[●◼✱◌]+$/, (m, t) => marks(t, g(m, 0), BUSTED_MARKS)],
    [/^(\d+) successes? \/ (\d+) failures? \/ (\d+) errors? \/ (\d+) pending(?: : ([\d.]+) seconds)?/, (m, t) => {
      t.final = { passed: num(m[1]), failed: num(m[2]), errored: num(m[3]), skipped: num(m[4]) }
      if (m[5]) t.duration = `${m[5]}s`
      t.summary = g(m, 0)
      t.isDone = true
    }],
    [/^(?:Failure|Error) → (\S+) @ (\d+)$/, (m, t) => { fail(t, `${g(m, 1)}:${g(m, 2)}`, `${g(m, 1)}:${g(m, 2)}`) }],
  ],
}

const zig: Framework = {
  id: 'zig',
  label: 'zig test',
  language: 'Zig',
  command: /\bzig\s+(?:build\s+)?test\b/,
  signature: [/^All \d+ tests passed\.$/m, /\d+\/\d+ tests passed/, /^\d+ passed; \d+ skipped; \d+ failed\.$/m],
  rules: [
    [/^(?:\d+\/\d+ )?(?:test\.)?(\S+?)\.\.\.(OK|FAIL|SKIP)\b(?: \((.+)\))?/, (m, t) => {
      const name = g(m, 1)
      t.current = name
      if (m[2] === 'OK') t.live.passed++
      else if (m[2] === 'SKIP') t.live.skipped++
      else failed(t, name, undefined, m[3])
    }],
    [/^All (\d+) tests passed\.$/, (m, t) => {
      t.final = { ...zero(), passed: num(m[1]) }
      t.isDone = true
    }],
    [/^(\d+) passed; (\d+) skipped; (\d+) failed\.$/, (m, t) => {
      t.final = { passed: num(m[1]), skipped: num(m[2]), failed: num(m[3]), errored: 0 }
      t.isDone = true
    }],
    [/(\d+)\/(\d+) tests passed(?:; (\d+) skipped)?(?:; (\d+) failed)?/, (m, t) => {
      t.final = { passed: num(m[1]), skipped: num(m[3]), failed: num(m[4]), errored: 0 }
      t.total = num(m[2])
      t.isDone = true
    }],
  ],
}

const julia: Framework = {
  id: 'julia',
  label: 'Test',
  language: 'Julia',
  signature: [/^Test Summary:\s*\|/m],
  rules: [
    [/^Test Summary:\s*\|(.*)$/, (m, t) => {
      t.columns = g(m, 1).trim().split(/\s+/)
    }],
    [/^(.+?)\s*\|\s+([\d\s]+?)(?:\s+([\d.]+m?s))?$/, (m, t) => {
      if (!t.columns) return
      const values = g(m, 2).trim().split(/\s+/).map(Number)
      const c = zero()
      t.columns.forEach((col, i) => {
        const v = values[i] ?? 0
        if (col === 'Pass') c.passed = v
        else if (col === 'Fail') c.failed = v
        else if (col === 'Error') c.errored = v
        else if (col === 'Broken') c.skipped = v
      })
      t.final = c
      if (m[3]) t.duration = m[3]
      t.summary = g(m, 1).trim()
      t.columns = undefined
      t.isDone = true
    }],
  ],
}

/** For a runner none of the others knows: its closing line, when it reads like one. */
const generic: Framework = {
  id: 'generic',
  label: 'Tests',
  language: '',
  signature: [],
  rules: [
    [/\b(?:tests?|specs?|examples?|passed|failed|passing|failing)\b/i, (m, t) => {
      const c = phrase(m.input)
      if (c && c.passed + c.failed > 0) {
        t.final = c
        t.summary = m.input.trim().slice(0, 160)
      }
    }],
  ],
}

/**
 * Order matters only where two could claim one output: the more particular
 * comes first (Vitest before Jest, Cypress and WebdriverIO before Mocha, Deno
 * before Cargo, pytest before unittest).
 */
export const FRAMEWORKS: readonly Framework[] = [
  pytest,
  playwright,
  cypress,
  wdio,
  vitest,
  jest,
  nodeTest,
  bun,
  deno,
  mocha,
  tap,
  go,
  cargo,
  gtest,
  catch2,
  ctest,
  maven,
  gradle,
  dotnet,
  rspec,
  minitest,
  phpunit,
  xctest,
  exunit,
  dart,
  testthat,
  busted,
  zig,
  julia,
  unittest,
]

export function detect(text: string, command?: string, hint?: string): Framework {
  if (hint) {
    const known = FRAMEWORKS.find(f => f.id === hint)
    if (known) return known
  }
  if (command) {
    const named = FRAMEWORKS.find(f => f.command?.test(command))
    if (named) return named
  }
  return FRAMEWORKS.find(f => f.signature.some(re => re.test(text))) ?? generic
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g
const EXIT = /^(?:exit=|exit code:? |Process exited with code )(-?\d+)$/i
const RTK_TRUNCATION = /^\[RTK:PASSTHROUGH\] Output truncated\b/

/** Reads a whole test log: stateless, so a reload or a reread gives the same answer. */
export function parseLog(text: string, command?: string, hint?: string): Parsed {
  return createParser(command, hint)(text)
}

/** Feed complete lines once. Preview the unfinished last line on a detached tally. */
export function createParser(command?: string, hint?: string) {
  let fw = detect('', command, hint)
  let pending = ''
  let document = ''
  let first = true
  const newTally = (): Tally => ({
    live: zero(),
    bulk: zero(),
    suites: { passed: 0, failed: 0 },
    failures: [],
    passes: new Set(),
    isDone: false,
    isFailed: false,
    seen: new Set(),
  })
  let t = newTally()
  let activity: string | undefined
  let exitOnly = false
  function consume(raw: string) {
    // A runner that redraws a line with \r leaves its last state last.
    const line = (raw.replace(/\r$/, '').split('\r').at(-1) ?? '').trimEnd()
    if (!line) return
    if (RTK_TRUNCATION.test(line)) {
      t.isTruncated = true
      return
    }
    if (/^\s*(?:installing (?:dependencies|packages|collected packages)|resolving dependencies|npm (?:ci|install)\b)/i.test(line)) activity = 'Installing dependencies'
    else if (/^\s*(?:building\b|compiling\b|vite v\S+ building|> .*\bbuild$)/i.test(line)) activity = 'Building'
    else if (/^\s*(?:collecting \.\.\.|collected \d+ items?|discovering tests)/i.test(line)) {
      // A reused log may contain the previous suite's summary before this collection.
      if (t.isDone) {
        t = newTally()
        exitOnly = false
      }
      activity = 'Discovering tests'
    } else if (/^\s*(?:generating (?:coverage|report)|writing (?:coverage|report))/i.test(line)) activity = 'Generating reports'
    else if (/^\s*(?:running \d+ tests?|starting test execution)/i.test(line)) activity = 'Running tests'
    const exit = EXIT.exec(line)
    if (exit) {
      exitOnly = !t.isDone
      t.exitCode = num(exit[1])
      t.isDone = true
      if (t.exitCode !== 0) t.isFailed = true
      return
    }
    for (const [re, apply] of fw.rules) {
      const m = re.exec(line)
      if (m) {
        apply(m, t)
        break
      }
    }
  }
  return (chunk: string): Parsed => {
    if (first && chunk.trimStart().startsWith('{') && !chunk.includes('"Action":')) document = chunk
    else if (document) document += chunk
    if (chunk.trim()) first = false
    if (document && document.trimEnd().endsWith('}')) {
      const parsed = report(document)
      if (parsed) return parsed
    }
    const clean = (pending + chunk).replace(ANSI, '')
    if (fw === generic) fw = detect(clean, command)
    const lines = clean.split('\n')
    pending = lines.pop()!
    for (const line of lines) consume(line)
    const saved = { t, activity, exitOnly }
    if (pending) {
      t = { ...t, live: { ...t.live }, bulk: { ...t.bulk }, suites: { ...t.suites },
        failures: t.failures.map(f => ({ ...f })), passes: new Set(t.passes), seen: new Set(t.seen) }
      consume(pending)
    }
    const result = finish(fw, t)
    result.failures = t.failures.map(f => ({ ...f }))
    if (exitOnly && t.percent !== 100) result.partial = true
    if (activity && (!sum(result.counts) || activity === 'Generating reports')) result.activity = activity
    ;({ t, activity, exitOnly } = saved)
    return result
  }
}

function finish(fw: Framework, t: Tally): Parsed {
  let counts = t.live
  if (sum(t.bulk) > sum(counts)) counts = t.bulk
  if (t.final && (t.isDone || sum(t.final) >= sum(counts))) counts = t.final
  const doneCount = t.done ?? sum(counts)
  const isInterrupted = (t.exitCode ?? 0) > 128
  let fraction: number | undefined
  // A stopped run keeps how far it got; any other ended run is whole.
  if (t.isDone && !isInterrupted) fraction = 1
  else if (t.percent !== undefined) fraction = t.percent / 100
  else if (t.total) fraction = Math.min(1, doneCount / t.total)
  else if (t.suites.total && t.suites.index !== undefined) fraction = t.suites.index / t.suites.total
  const hasSuites = t.suites.passed + t.suites.failed > 0 || t.suites.total !== undefined
  const out: Parsed = {
    framework: fw.id,
    label: fw.label,
    language: fw.language,
    counts: { ...counts },
    failures: t.failures,
    isDone: t.isDone,
    isFailed: t.isFailed || counts.failed + counts.errored > 0,
    isInterrupted,
  }
  if (t.passes.size) out.passes = [...t.passes]
  if (t.isTruncated) out.isTruncated = true
  const total = t.total ?? (t.isDone && sum(counts) > 0 ? sum(counts) : undefined)
  if (total !== undefined) out.total = total
  if (fraction !== undefined) out.fraction = Math.max(0, Math.min(1, fraction))
  if (hasSuites) {
    out.suites = { passed: t.suites.passed, failed: t.suites.failed }
    if (t.suites.total !== undefined) out.suites.total = t.suites.total
  }
  if (t.current) out.current = t.current
  const summary = t.summary ?? (t.isDone && sum(counts) > 0 ? describe(counts) : t.verdict)
  if (summary) out.summary = summary
  if (t.duration) out.duration = t.duration
  if (t.exitCode !== undefined) out.exitCode = t.exitCode
  return out
}

/** `1,672 passed, 17 failed, 55 skipped`, leaving out what is zero. */
export function describe(c: Counts): string {
  const parts: string[] = []
  if (c.failed) parts.push(`${fmt(c.failed)} failed`)
  if (c.errored) parts.push(`${fmt(c.errored)} errors`)
  parts.push(`${fmt(c.passed)} passed`)
  if (c.skipped) parts.push(`${fmt(c.skipped)} skipped`)
  return parts.join(', ')
}

export function fmt(n: number): string {
  const s = String(Math.round(n))
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}
