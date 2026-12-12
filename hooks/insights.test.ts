import { expect, test } from 'claude-code/testing'
import type { EngineInterface } from 'claude-code'
import { insights, shouldNotify } from './insights'
import { heartbeat, HEARTBEAT } from './live'
import { newRun, expectedDuration } from './runs'
import { parseLog, createParser } from './parse'

test('test health uses named observations, worktree boundaries and a recent duration median', async () => {
  const series = [1000, 2000, 9000].map((duration, i) => newRun('r' + i, 'suite', i, {
    cwd: '/repo', worktree: '/repo', commandKey: '/repo|pytest', framework: 'pytest',
    isDone: true, endedAt: duration + i, isFailed: i !== 1,
    counts: { passed: 1, failed: i === 1 ? 0 : 1, skipped: 0, errored: 0 },
    passes: i === 1 ? ['example'] : ['stable'],
    failures: i === 1 ? [] : [{ name: 'example' }],
  }))
  const health = insights(series).join('\n')
  expect(health).toContain('Potentially flaky · 2/3 failed')
  expect(health).toContain('slowdown')
  expect(health).toContain('1/3 runs passed')
  expect(insights([series[0]!, { ...series[1]!, worktree: '/else' }, series[2]!]).join(' ')).not.toContain('Potentially flaky')
  expect(expectedDuration([...series, ...series], { key: '/repo|pytest', segment: 'pytest', dir: '/repo' })).toBe(2000)
  expect(shouldNotify('long', series[0]!)).toBe(false)
  expect(shouldNotify('failed', series[0]!)).toBe(true)
  expect(shouldNotify('off', series[0]!)).toBe(false)
})

test('a heartbeat exposes only live projections and removes abandoned owners', async () => {
  const data = new Map<string, unknown>()
  const $ = { store: {
    set: async (key: string, value: unknown) => data.set(key, value),
    get: async (key: string) => ({ value: data.get(key), version: 1 }),
    keys: async () => [...data.keys()],
    delete: async (key: string) => data.delete(key),
  } } as unknown as EngineInterface
  const r = newRun('id', 'Run', 1, { path: 'private', command: 'pytest', passes: ['x'] })
  await heartbeat($, 'a', [r], 1)
  const peers = await heartbeat($, 'b', [], 2)
  expect(peers).toHaveLength(1)
  expect(peers[0]?.sessionId).toBe('a')
  expect(peers[0]?.command).toBe(undefined)
  expect(peers[0]?.path).toBe(undefined)
  expect(await heartbeat($, 'b', [], HEARTBEAT * 6)).toEqual([])
  expect(await $.store.keys()).toEqual([])
  await heartbeat($, 'a', [r], 1)
  await heartbeat($, 'a', [], 2, true)
  expect(await $.store.keys()).toEqual([])
})

test('structured Jest and Playwright reports handle split JSON and malformed data', async () => {
  const parse = createParser()
  const jest = JSON.stringify({ testResults: [{ name: 'a.js', assertionResults: [
    { fullName: 'red', status: 'failed', failureMessages: ['expected 1'] },
    { fullName: 'green', status: 'passed' }, { fullName: 'later', status: 'pending' },
  ] }] }, null, 2)
  expect(parse(jest.slice(0, 25)).isDone).toBe(false)
  const final = parse(jest.slice(25))
  expect(final.counts).toEqual({ passed: 1, failed: 1, skipped: 1, errored: 0 })
  expect(final.failures[0]?.message).toBe('expected 1')
  expect(parseLog(JSON.stringify({ stats: { unexpected: 0 }, suites: [{ title: 'a.ts', suites: [
    { title: 'suite', specs: [{ title: 'example', tests: [{ projectName: 'Chrome', status: 'expected' }] }] },
  ] }] })).passes).toEqual(['Chrome › a.ts › suite › example'])
  for (const json of ['{}', '{bad}', jest.replace('failed', 'unknown'), jest.replace('red', '')]) {
    expect(parseLog(json).isDone).toBe(false)
  }
})
