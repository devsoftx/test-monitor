import { expect, test } from 'claude-code/testing'
import type { Run } from '../types'
import { findTestCommand } from './command'
import { archiveKey, countFixedTests, failingNow, failingOf, fixedFailureKeys, newSessionPrompt, recurringKeys, verifiedFixes } from './fix'
import { parseLog } from './parse'
import { absorb, newRun } from './runs'

const cwd = '/repo/web'
const command = 'npx vitest run test/sbx.test.ts test/sandbox.test.ts'
const fullName = 'test/sbx.test.ts > sandbox > denies writes'
const failed = ` FAIL  ${fullName}\n      Tests  1 failed | 73 passed (74)\n`
const passed = ' Test Files  2 passed (2)\n      Tests  74 passed (74)\n'

function finished(raw: string, output: string, startedAt: number, dir = cwd): Run {
  const found = findTestCommand(raw, dir)!
  const run = newRun(`run-${startedAt}`, raw, startedAt, {
    command: raw, commandKey: found.key, cwd: found.dir, isDone: true,
  })
  return absorb(run, parseLog(output, found.segment), startedAt + 1, output.length, startedAt + 1)
}

const initial = () => finished(`cat ci.log; ${command} 2>&1 | head -40`, failed, 1)

test('a summary-only pass clears a rerun of the same command with different shell text', async () => {
  const first = initial()
  const rerun = finished(`git status --short; ${command} 2>&1 | grep Tests`, passed, 10)
  expect(rerun.commandKey).toBe(first.commandKey)
  expect(failingNow([first, rerun])).toEqual([])
})

test('a named pass from a different command clears the matching test in the same directory', async () => {
  const first = initial()
  const output = ` ✓ ${fullName.replaceAll(' > ', ' › ')} 2ms\n${passed}`
  const otherDir = finished('npx vitest run --reporter=verbose', output, 10, '/repo/other')
  const older = finished('npx vitest run --reporter=verbose', output, 0)
  const rerun = finished('npx vitest run --reporter=verbose', output, 20)
  expect(rerun.commandKey).not.toBe(first.commandKey)
  const unrelatedRunner = { ...rerun, framework: 'jest' }
  expect(failingNow([first, otherDir, older, unrelatedRunner]).map(item => item.failure.name)).toEqual([fullName])
  expect(failingNow([first, { ...rerun, isInterrupted: true }]).map(item => item.failure.name)).toEqual([fullName])
  expect(failingNow([first, rerun])).toEqual([])
})

test('empty and unparseable reruns leave the previous failure in place', async () => {
  const first = initial()
  for (const output of ['', 'Runner output was filtered away\n']) {
    const rerun = finished(first.command!, output, 10)
    expect(failingNow([first, rerun]).map(item => item.failure.name)).toEqual([fullName])
  }
})

test('a truncated head cannot settle a rerun or attest a named pass', async () => {
  const first = initial()
  const output = ` ✓ ${fullName} 2ms\n[RTK:PASSTHROUGH] Output truncated (9689 chars → 2000 chars)\n`
  const same = finished(command, output, 10)
  const other = finished('npx vitest run --reporter=verbose', output, 20)
  expect(same.isTruncated).toBe(true)
  expect(failingNow([first, same, other]).map(item => item.failure.name)).toEqual([fullName])
})

test('older stored runs use their path or label when no command key was recorded', async () => {
  const first = { ...initial(), commandKey: undefined, path: '/tmp/vitest.log' }
  const rerun = { ...finished(command, passed, 10), commandKey: undefined, path: first.path }
  expect(failingNow([first, rerun])).toEqual([])
})

test('a still-failing rerun with different shell text supplies the current failure once', async () => {
  const rerun = finished(`git status --short; ${command} | head -40`, failed, 10)
  expect(failingNow([initial(), rerun]).map(item => [item.run.id, item.failure.name])).toEqual([[rerun.id, fullName]])
})

test('archiving a failure suppresses that occurrence without suppressing later failures', async () => {
  const older = initial()
  const current = { ...older, startedAt: 10 }
  const rerun = { ...current, startedAt: 20 }
  const archived = new Set(failingOf(current).map(archiveKey))

  expect(failingNow([older, current], archived)).toEqual([])
  expect(failingNow([older, current, rerun], archived)).toEqual(failingOf(rerun))
  expect(failingNow([current])).toEqual(failingOf(current))
})

test('a reliable passing rerun fixes a reported failure once', async () => {
  const first = initial()
  const rerun = finished(command, passed, 10)
  const next = finished(command, passed, 20)
  expect(countFixedTests(rerun, [first])).toBe(1)
  expect(countFixedTests(next, [first, rerun])).toBe(0)
  expect(countFixedTests(rerun, [{ ...first, failures: [] }])).toBe(1)
  const recorded = { ...rerun, fixedFailures: verifiedFixes(rerun, [first]).keys }
  const regression = finished(command, failed, 30)
  expect(failingNow([first], fixedFailureKeys([recorded]))).toEqual([])
  expect(failingNow([first, recorded, regression])).toEqual(failingOf(regression))
})

test('an explicit pass fixes a test even when another test failed in the rerun', async () => {
  const output = ` ✓ ${fullName} 2ms\n FAIL  test/sbx.test.ts > sandbox > denies reads\n      Tests  1 failed | 1 passed (2)\n`
  const rerun = finished('npx vitest run --reporter=verbose', output, 10)
  expect(countFixedTests(rerun, [initial()])).toBe(1)
  expect(failingNow([initial(), rerun]).map(item => item.failure.name)).toEqual(['test/sbx.test.ts > sandbox > denies reads'])
})

test('a partial rerun archives only the named passes and keeps unreported failures active', async () => {
  const first = finished(command, ` FAIL  ${fullName}\n FAIL  test/sbx.test.ts > sandbox > denies reads\n      Tests  2 failed | 72 passed (74)\n`, 1)
  const rerun = finished(command, ` ✓ ${fullName} 2ms\n FAIL  test/sbx.test.ts > sandbox > denies execution\n      Tests  1 failed | 1 passed (2)\n`, 10)
  const fixed = verifiedFixes(rerun, [first])
  expect(fixed).toEqual({ count: 1, keys: [archiveKey(failingOf(first)[0]!)] })
  expect(failingNow([first, rerun]).map(item => item.failure.name)).toEqual([
    'test/sbx.test.ts > sandbox > denies execution', 'test/sbx.test.ts > sandbox > denies reads',
  ])
})

test('file-qualified passes can match across directories in one worktree', async () => {
  const first = { ...initial(), worktree: '/repo' }
  const report = ` ✓ web/${fullName.replaceAll(' > ', ' › ')} 2ms\n${passed}`
  const rerun = { ...finished('npx vitest run --reporter=verbose', report, 10, '/repo'), worktree: '/repo' }
  const sibling = { ...finished('npx vitest run --reporter=verbose', report, 11, '/repo-worktree'), worktree: '/repo-worktree' }
  const otherPackage = { ...finished('npx vitest run --reporter=verbose', ` ✓ ${fullName} 2ms\n${passed}`, 12, '/repo/other'), worktree: '/repo' }
  expect(verifiedFixes(rerun, [first])).toEqual({ count: 1, keys: [archiveKey(failingOf(first)[0]!)] })
  expect(failingNow([first, rerun])).toEqual([])
  expect(verifiedFixes(sibling, [first]).count).toBe(0)
  expect(verifiedFixes(otherPackage, [first]).count).toBe(0)
  expect(failingNow([first, sibling, otherPackage])).toEqual(failingOf(first))

  const pythonFailure = { ...finished('pytest', 'FAILED tests/test_math.py::test_sums\n1 failed in 0.05s', 1), worktree: '/repo' }
  const pythonPass = { ...finished('pytest -v web/tests', 'web/tests/test_math.py::test_sums PASSED [100%]\n1 passed in 0.05s', 10, '/repo'), worktree: '/repo' }
  expect(verifiedFixes(pythonPass, [pythonFailure]).count).toBe(1)
})

test('skipped, reduced, truncated and interrupted results never imply a fix', async () => {
  const first = initial()
  for (const output of ['      Tests  73 passed | 1 skipped (74)', '      Tests  1 passed (1)', '']) {
    const rerun = finished(command, output, 10)
    expect(countFixedTests(rerun, [first])).toBe(0)
    expect(failingNow([first, rerun])).toEqual(failingOf(first))
  }
  const rerun = finished(command, passed, 20)
  expect(countFixedTests({ ...rerun, incomplete: true }, [first])).toBe(0)
  expect(failingNow([first, { ...rerun, incomplete: true }])).toHaveLength(1)
  expect(countFixedTests({ ...rerun, isInterrupted: true }, [first])).toBe(0)
  expect(countFixedTests({ ...rerun, isTruncated: true }, [first])).toBe(0)
})

test('a multi-test fix prompt includes each source without inventing missing metadata', async () => {
  const first = { ...initial(), project: 'repo', command: undefined, cwd: undefined, agentLabel: 'Reviewer' }
  const second = { ...initial(), id: 'other', failures: [{ name: 'check network', where: 'network.test.ts:8', message: 'timed out' }] }
  const prompt = newSessionPrompt([...failingOf(first), ...failingOf(second)])
  expect(prompt).toContain('these 2 failing tests')
  expect(prompt).toContain('Vitest in repo, run by Reviewer')
  expect(prompt).toContain('check network (network.test.ts:8): timed out')
})

test('recurrence follows a confirmed fix in the same checkout', async () => {
  const first = initial()
  const pass = finished(command, passed, 2)
  pass.fixedFailures = verifiedFixes(pass, [first]).keys
  const later = finished(command, failed, 3)
  const other = finished(command, failed, 4, '/else')
  expect([...recurringKeys([later, pass, first, other])]).toEqual([archiveKey(failingOf(later)[0]!)])
})
