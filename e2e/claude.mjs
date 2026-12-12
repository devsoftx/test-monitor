import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const plugin = resolve(process.env.TEST_MONITOR_PLUGIN_DIR ?? fileURLToPath(new URL('../', import.meta.url)))

const run = name => `node --test --test-reporter=spec ${name}.mjs`
const steps = [
  { id: 'quoted', command: 'grep -E "a|pytest" sample.txt | head -3' },
  // Preserve the failed runner's exit status in the completed Bash result.
  { id: 'failed', command: `touch fail-marker; ${run('result')}; printf 'exit=%s\\n' "$?"` },
  { id: 'other_worktree', command: `cd sibling && ${run('result')}; cd ..` },
  { id: 'fixed', command: `rm -f fail-marker; ${run('result')} | tail -20` },
  { id: 'background_a', command: `PAIR=a ${run('background')}`, background: true },
  { id: 'background_b', command: `PAIR=b ${run('background')}`, background: true },
  { id: 'wait', command: 'node wait.mjs' },
]
const toolId = step => `toolu_monitor_e2e_${step.id}`

async function mockProvider() {
  const requested = new Set()
  const results = new Map()
  const server = createServer(async (request, response) => {
    try {
      const body = []
      for await (const chunk of request) body.push(chunk)
      const input = JSON.parse(Buffer.concat(body).toString('utf8'))
      if (request.url?.includes('/count_tokens')) {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end('{"input_tokens":100}')
        return
      }
      assert.match(request.url ?? '', /\/v1\/messages\b/)
      assert.ok(input.tools?.some(tool => tool.name === 'Bash'), 'Claude did not expose Bash')
      for (const { content } of input.messages) {
        if (!Array.isArray(content)) continue
        for (const block of content) {
          if (block.type === 'tool_result') results.set(block.tool_use_id, block.content)
        }
      }
      const step = steps.find(item => !results.has(toolId(item)))
      if (step) requested.add(step.id)
      const message = {
        id: `msg_monitor_e2e_${step?.id ?? 'end'}`, type: 'message', role: 'assistant',
        model: input.model, content: [], stop_reason: null, stop_sequence: null,
        usage: { input_tokens: 100, output_tokens: 1 },
      }
      const block = step
        ? { type: 'tool_use', id: toolId(step), name: 'Bash', input: {} }
        : { type: 'text', text: '' }
      const delta = step
        ? { type: 'input_json_delta', partial_json: JSON.stringify({
            command: step.command, description: `Test Monitor E2E ${step.id}`, run_in_background: Boolean(step.background),
          }) }
        : { type: 'text_delta', text: 'Test Monitor E2E finished.' }
      const events = [
        { type: 'message_start', message },
        { type: 'content_block_start', index: 0, content_block: block },
        { type: 'content_block_delta', index: 0, delta },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: step ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 10 } },
        { type: 'message_stop' },
      ]
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''))
    } catch (error) {
      response.writeHead(400, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ error: { type: 'invalid_request_error', message: error.message } }))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { url: `http://127.0.0.1:${server.address().port}`, server, requested, results }
}

async function fixture(directory) {
  await Promise.all([
    writeFile(join(directory, 'sample.txt'), 'a matching line\n'),
    writeFile(join(directory, 'result.mjs'), `
      import assert from 'node:assert/strict'
      import { existsSync } from 'node:fs'
      import { test } from 'node:test'
      test('sample result', () => assert.equal(existsSync('fail-marker'), false))
    `),
    writeFile(join(directory, 'background.mjs'), `
      import assert from 'node:assert/strict'
      import { existsSync, writeFileSync } from 'node:fs'
      import { test } from 'node:test'
      import { setTimeout } from 'node:timers/promises'
      test('wait for the other Bash task', async () => {
        const pair = process.env.PAIR
        assert.ok(pair === 'a' || pair === 'b')
        const other = pair === 'a' ? 'b' : 'a'
        writeFileSync(pair + '.start', String(Date.now()))
        const deadline = Date.now() + 8000
        while (!existsSync(other + '.start') && Date.now() < deadline) await setTimeout(25)
        assert.ok(existsSync(other + '.start'), 'the other Bash task never started')
        await setTimeout(300)
        writeFileSync(pair + '.end', String(Date.now()))
      })
    `),
    writeFile(join(directory, 'wait.mjs'), `
      import { existsSync } from 'node:fs'
      import { setTimeout } from 'node:timers/promises'
      const deadline = Date.now() + 12000
      while (!['a.end', 'b.end'].every(existsSync) && Date.now() < deadline) await setTimeout(50)
      if (!['a.end', 'b.end'].every(existsSync)) throw new Error('The background test commands did not finish')
      await setTimeout(2200)
    `),
  ])
}

test('Claude Code records worktree fixes, concurrent Bash tasks, and confirmed session handoffs', { timeout: 55_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'test-monitor-claude-e2e-'))
  let provider
  try {
    const cwd = join(root, 'project')
    const config = join(root, 'claude')
    await Promise.all([mkdir(cwd), mkdir(config)])
    await fixture(cwd)
    const git = (...args) => exec('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd })
    await git('init', '--quiet')
    await git('add', '--', 'result.mjs')
    await git('-c', 'user.name=Test Monitor', '-c', 'user.email=test-monitor@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '--quiet', '-m', 'Test fixture')
    await git('worktree', 'add', '--quiet', '--detach', 'sibling')
    provider = await mockProvider()
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(?:ANTHROPIC_|CLAUDE_CODE_(?:OAUTH_TOKEN|USE_|PLUGIN_DIRS)|CLAUDECODE$)/.test(key),
    ))
    delete env.NODE_TEST_CONTEXT // Run fixture suites as independent Node test runners.
    Object.assign(env, {
      CLAUDE_CONFIG_DIR: config,
      ANTHROPIC_BASE_URL: provider.url,
      ANTHROPIC_API_KEY: 'test-monitor-e2e-local',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_AUTOUPDATER: '1',
      DISABLE_TELEMETRY: '1',
      NO_COLOR: '1',
      NO_PROXY: '127.0.0.1,localhost',
    })
    const runClaude = (session, prompt) => exec('claude', [
      '--plugin-dir', plugin, '--setting-sources', 'user', '--strict-mcp-config',
      '--tools', 'Bash', '--allowedTools', 'Bash', '--model', 'haiku',
      '--session-id', session, '-p', prompt,
    ], { cwd, env, timeout: 45_000 }).catch(error => {
      const detail = (error.stderr || error.stdout || error.message).trim().slice(-2000)
      throw new Error(`Claude Code exited with ${error.signal ?? error.code}: ${detail}`)
    })
    const sourceSession = randomUUID()
    await runClaude(sourceSession, 'Run the scripted fixture commands.')
    assert.deepEqual([...provider.requested], steps.map(step => step.id))

    const store = join(config, 'plugins', 'store')
    const stores = (await readdir(store)).filter(name => /^test-monitor_.*\.json$/.test(name))
    assert.equal(stores.length, 1, 'expected a plugin store for the isolated session')
    const storeFile = join(store, stores[0])
    const recorded = JSON.parse(await readFile(storeFile, 'utf8'))
    const getRun = id => recorded[`run:toolu_monitor_e2e_${id}`]
    assert.match(JSON.stringify(provider.results.get(toolId(steps[0]))), /a matching line/)
    assert.equal(getRun('quoted'), undefined, 'the quoted pipe created a fake test run')
    const failed = getRun('failed')
    assert.equal(failed?.isDone, true, 'the failing run did not finish')
    assert.equal(failed.counts.failed, 1, 'the failing test was not counted')
    assert.equal(failed.isFailed, true)
    const other = getRun('other_worktree')
    assert.equal(other?.counts.passed, 1)
    assert.ok(failed.worktree && other.worktree)
    assert.notEqual(other.worktree, failed.worktree)
    assert.equal(other.fixedCount, undefined, 'a sibling worktree accidentally resolved the failure')
    const fixed = getRun('fixed')
    assert.equal(fixed?.isDone, true)
    assert.equal(fixed.commandKey, failed.commandKey)
    assert.equal(fixed.counts.passed, 1)
    assert.equal(fixed.counts.failed, 0)
    assert.equal(fixed.fixedCount, 1, 'the passing rerun did not confirm the fix')
    assert.equal(fixed.worktree, failed.worktree)
    assert.deepEqual(fixed.fixedFailures, [`${failed.startedAt}\n${failed.id}\n${failed.failures[0].name}`])
    assert.equal(fixed.bufferedBy, '| tail -20')

    const background = ['background_a', 'background_b'].map(getRun)
    for (const item of background) {
      assert.equal(item?.isBackground, true)
      assert.equal(item.isDone, true)
      assert.equal(item.counts.passed, 1)
      assert.ok(item.backgroundTaskId)
    }
    assert.notEqual(background[0].backgroundTaskId, background[1].backgroundTaskId)
    const [aStart, bStart, aEnd, bEnd] = await Promise.all(['a.start', 'b.start', 'a.end', 'b.end'].map(async name =>
      Number(await readFile(join(cwd, name), 'utf8')),
    ))
    assert.ok(Math.max(aStart, bStart) < Math.min(aEnd, bEnd), 'the two real test processes did not overlap')

    // The UI hook test prepares the draft. Seed that saved handoff for a real destination session.
    const reference = 'local-handoff'
    const failures = fixed.fixedFailures
    const archive = { failures: [], handoffs: { [reference]: { source: sourceSession, failures } } }
    await writeFile(storeFile, JSON.stringify({ ...recorded, 'archived-failures': archive }))
    const destination = randomUUID()
    await runClaude(destination, `Fix the reported failure.\n\nTest Monitor handoff: ${reference}`)
    const handedOff = JSON.parse(await readFile(storeFile, 'utf8'))
    assert.equal(handedOff['archived-failures'].assigned[failures[0]], destination)
    assert.deepEqual(handedOff['archived-failures'].failures, failures, 'the destination session did not finish the archive handoff')
  } catch (error) {
    for (const [id, content] of provider?.results ?? []) {
      t.diagnostic(`${id}: ${JSON.stringify(content)?.slice(0, 1300)}`)
    }
    throw error
  } finally {
    provider?.server.close()
    provider?.server.closeAllConnections()
    await rm(root, { recursive: true, force: true })
  }
})
