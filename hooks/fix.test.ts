import { expect, test } from 'claude-code/testing'
import type { Run } from '../types'
import { findTestCommand } from './command'
import { countFixedTests, failingNow, failingOf, newSessionPrompt } from './fix'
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

test('a reliable passing rerun fixes a reported failure once', async () => {
  const first = initial()
  const rerun = finished(command, passed, 10)
  const next = finished(command, passed, 20)
  expect(countFixedTests(rerun, [first])).toBe(1)
  expect(countFixedTests(next, [first, rerun])).toBe(0)
  expect(countFixedTests(rerun, [{ ...first, failures: [] }])).toBe(1)
})

test('an explicit pass fixes a test even when another test failed in the rerun', async () => {
  const output = ` ✓ ${fullName} 2ms\n FAIL  test/sbx.test.ts > sandbox > denies reads\n      Tests  1 failed | 1 passed (2)\n`
  const rerun = finished('npx vitest run --reporter=verbose', output, 10)
  expect(countFixedTests(rerun, [initial()])).toBe(1)
  expect(failingNow([initial(), rerun]).map(item => item.failure.name)).toEqual(['test/sbx.test.ts > sandbox > denies reads'])
})

test('skipped, reduced, truncated and interrupted results never imply a fix', async () => {
  const first = initial()
  for (const output of ['      Tests  73 passed | 1 skipped (74)', '      Tests  1 passed (1)', '']) {
    expect(countFixedTests(finished(command, output, 10), [first])).toBe(0)
  }
  const rerun = finished(command, passed, 20)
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
