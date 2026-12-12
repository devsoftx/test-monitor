import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants, statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, resolve } from 'node:path'
import { findTestCommand, shorten } from '../hooks/command.ts'
import { verifiedFixes } from '../hooks/fix.ts'
import { scanLog } from '../hooks/stream.ts'
import type { Streams } from '../hooks/stream.ts'
import type { Parsed } from '../hooks/parse.ts'
import { describe, parseLog, sum } from '../hooks/parse.ts'
import { absorb, expectedDuration, expectedTotal, finishMissing, hasTestOutput, missingLogExpired, newRun, sampled, settle, pollRuns, pollDue } from '../hooks/runs.ts'
import { openStore } from './store.ts'
import type { CodexRun, LogMark, Outcome, RunStore } from './store.ts'

function git(cwd: string, ...args: string[]): string | undefined {
  try {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || undefined
  } catch {
    return undefined
  }
}

export function sourceFor(cwd: string) {
  const workspace = git(cwd, 'rev-parse', '--show-toplevel') ?? cwd
  const branch = git(cwd, 'branch', '--show-current')
  return { cwd, workspace, worktree: workspace, project: basename(workspace) || workspace, ...(branch ? { branch } : {}) }
}

function logMark(path: string): LogMark | undefined {
  try {
    const stat = statSync(path)
    if (stat.isFile()) return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs }
  } catch {
    // The test may create, replace, or remove its log.
  }
}

function sameFile(a: LogMark, b: LogMark): boolean {
  return a.dev === b.dev && a.ino === b.ino
}

function sameMark(a: LogMark, b: LogMark): boolean {
  return sameFile(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
}

async function readRunLog(run: CodexRun, mark: LogMark, streams?: Streams): Promise<Parsed | undefined> {
  if (!run.path || (run.logAtStart && sameMark(mark, run.logAtStart))) return undefined
  const start = run.isAppend && run.logAtStart && sameFile(mark, run.logAtStart) && mark.size >= run.logAtStart.size
    ? run.logAtStart.size
    : 0
  if (mark.size <= start) return undefined
  try {
    const file = await open(run.path, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || !sameFile(stat, mark) || stat.size < mark.size) return undefined
      return (await scanLog({
        fs: {
          async read(_path, { offset, length }) {
            const buffer = Buffer.alloc(length)
            const { bytesRead } = await file.read(buffer, 0, length, start + offset)
            return buffer.toString('utf8', 0, bytesRead)
          },
        },
      }, run.path, mark.size - start, 0, run.command, undefined, streams, run.id))?.parsed
    } finally {
      await file.close()
    }
  } catch {
    return undefined
  }
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.length ? value : undefined
}

function unpack(response: unknown) {
  const result = record(response)
  let text = typeof response === 'string' ? response : [
    string(result.output) ?? string(result.stdout),
    string(result.stderr),
  ].filter(Boolean).join('\n')
  let exitCode = result.exit_code ?? result.exitCode
  let isInterrupted = result.interrupted === true
  let isPending = result.session_id != null && exitCode == null
  if (/^(?:Chunk ID:|Wall time:)/.test(text)) {
    const boundary = /^(?:Final output|Output):[ \t]*(?:\r?\n|$)/m.exec(text)
    const header = boundary ? text.slice(0, boundary.index) : text
    const code = /^Process exited with code (-?\d+)\r?$/m.exec(header)?.[1]
    if (exitCode == null && code !== undefined) exitCode = Number(code)
    isInterrupted ||= /^aborted by user\r?$/im.test(header)
    isPending ||= /^Process running with session ID /m.test(header)
    if (boundary) text = text.slice(boundary.index + boundary[0].length)
  }
  return { text, exitCode: typeof exitCode === 'number' ? exitCode : undefined, isInterrupted, isPending }
}

function completed(run: CodexRun, parsed: Parsed, now: number, exitCode?: number, interrupted = false, size = run.size): CodexRun {
  const code = exitCode ?? parsed.exitCode
  const isInterrupted = interrupted || (code !== undefined && (code < 0 || code > 128))
  if (!isInterrupted && (run.path || run.logUnavailable) && !hasTestOutput(parsed)) {
    return { ...run, ...finishMissing(run, now), outcome: 'incomplete' }
  }
  const hasCounts = sum(parsed.counts) > 0
  const updated = settle(absorb(run, parsed, now, size, now), parsed, now, code !== undefined && code !== 0, isInterrupted)
  const outcome: Outcome = isInterrupted ? 'interrupted' : updated.isFailed ? 'failed'
    : updated.incomplete ? 'incomplete' : 'passed'
  const summary = isInterrupted ? 'Interrupted in Codex'
    : updated.summary ?? (hasCounts ? describe(parsed.counts)
      : code ? `Command exited with code ${code}` : 'No conclusive test result was reported')
  return {
    ...run, ...updated, outcome, summary, isLive: false, isDone: true, isFailed: outcome === 'failed', isInterrupted,
    endedAt: now,
    ...(code === undefined ? {} : { exitCode: code }),
    ...(!updated.incomplete && !isInterrupted ? { fraction: 1 } : {}),
  }
}

function saveCompleted(store: RunStore, run: CodexRun): CodexRun {
  const { count: fixedCount, keys: fixedFailures } = run.outcome === 'passed' || run.outcome === 'failed'
    ? verifiedFixes(run, store.list(run.workspace)) : { count: 0, keys: [] }
  const finished = fixedCount ? { ...run, fixedCount, fixedFailures } : run
  store.finish(finished)
  return finished
}

export async function captureHook(input: unknown, now = Date.now()): Promise<void> {
  const event = record(input)
  const sessionId = string(event.session_id)
  const turnId = string(event.turn_id)
  if (!sessionId) return
  if (event.hook_event_name === 'UserPromptSubmit') {
    const ref = /^Test Monitor handoff: ([a-f0-9-]{36})\s*$/m.exec(string(event.prompt) ?? '')?.[1]
    if (!ref) return
    const store = openStore()
    try { store.accept(ref, sessionId, now) } finally { store.close() }
    return
  }
  if (event.hook_event_name === 'Interrupt' && turnId) {
    const store = openStore()
    try { store.interrupt(sessionId, turnId, now) } finally { store.close() }
    return
  }
  const isStart = event.hook_event_name === 'PreToolUse'
  if (event.tool_name !== 'Bash' || (!isStart && event.hook_event_name !== 'PostToolUse')) return
  const toolId = string(event.tool_use_id)
  const parameters = record(event.tool_input)
  const command = string(parameters.command) ?? string(parameters.cmd)
  const base = string(event.cwd)
  if (!toolId || !command || !base || !isAbsolute(base)) return
  const cwd = resolve(base, string(parameters.workdir) ?? '.')
  const found = findTestCommand(command, cwd, homedir())
  if (!found) return
  // A polling turn can report the original exec call after the initiating turn.
  const id = createHash('sha256').update(JSON.stringify([sessionId, toolId])).digest('hex')
  const store = openStore()
  try {
    let run = store.get(id)
    const wasObserved = Boolean(run)
    if (run?.isDone || (run && isStart)) return
    if (!run) {
      const source = sourceFor(found.dir)
      const earlier = store.list(source.workspace).filter(r => r.outcome === 'passed' || r.outcome === 'failed')
      const agentId = string(event.agent_id)
      const agentLabel = string(event.agent_name) ?? string(event.agent_type) ?? (agentId ? 'Subagent' : 'Codex')
      run = {
        ...newRun(id, shorten(command), now, {
          ...source, agentLabel, agentId, command, commandKey: found.key, path: found.path, isLive: true,
          expectedTotal: expectedTotal(earlier, found.key), expectedDurationMs: expectedDuration(earlier, found),
          bufferedBy: found.bufferedBy, logUnavailable: found.logUnavailable,
        }),
        ...source, outcome: 'running', sessionId, turnId, isAppend: found.isAppend,
        logAtStart: isStart && found.path ? logMark(found.path) : undefined,
      }
      store.start(run)
    }
    if (isStart) return
    const response = unpack(event.tool_response)
    if (response.isPending) {
      // A poll can expose a build step before the test log even exists.
      const phase = parseLog(response.text, found.segment).activity
      if (phase) store.activity(id, phase, now)
      return
    }
    const mark = wasObserved && run.path ? logMark(run.path) : undefined
    const logResult = mark ? await readRunLog(run, mark) : undefined
    // tee writes the same output to both places. Parsing both would double-count live lines.
    const useLog = logResult && hasTestOutput(logResult)
    const parsed = useLog ? logResult : parseLog(response.text, found.segment)
    if (run.path && !useLog) run = { ...run, logUnavailable: true }
    saveCompleted(store, completed(run, parsed, now, response.exitCode, response.isInterrupted, mark?.size ?? 0))
    store.expire(now)
  } finally {
    store.close()
  }
}

export function addLog(store: RunStore, input: string, cwd = process.cwd(), now = Date.now()): CodexRun {
  const path = input.startsWith('~/') ? resolve(homedir(), input.slice(2)) : resolve(cwd, input)
  if (!logMark(path)) throw new Error('Choose an existing regular log file.')
  const source = sourceFor(cwd)
  const run: CodexRun = {
    ...newRun(randomUUID(), basename(path), now, { ...source, path, agentLabel: 'You' }),
    ...source, outcome: 'running', isManual: true,
  }
  store.start(run)
  return run
}

export function observeRuns(store: RunStore) {
  const streams: Streams = new Map()
  const live = new Map<string, { run: CodexRun; mark?: LogMark }>()
  let lastExpiry = -Infinity
  return async (workspace?: string, now = Date.now()): Promise<CodexRun[]> => {
    if (now - lastExpiry >= 60_000) {
      store.expire(now)
      lastExpiry = now
    }
    const runs = store.list(workspace)
    const records = await pollRuns(runs, async run => {
      const previous = live.get(run.id)
      if (run.isDone) {
        streams.delete(run.id)
        return previous
          ? { ...run, samples: sampled({ ...run, samples: previous.run.samples }, run.endedAt ?? run.checkedAt).samples }
          : run
      }
      if (!run.path) return { ...run, checkedAt: now }
      if (previous && !pollDue(previous.run, now)) return previous.run
      const mark = logMark(run.path)
      if (!mark?.size) {
        const last = previous?.run ?? run
        if (missingLogExpired(last, now)) {
          const ended: CodexRun = { ...last, ...finishMissing(last, now), outcome: 'incomplete' }
          store.finish(ended)
          return ended
        }
        return { ...last, checkedAt: now }
      }
      const base = previous && (!previous.mark || (sameFile(previous.mark, mark) && previous.mark.size <= mark.size))
        ? previous.run
        : run
      if (base === run) streams.delete(run.id)
      const parsed = previous?.mark && sameMark(previous.mark, mark) ? undefined : await readRunLog(run, mark, streams)
      let next: CodexRun = { ...base, checkedAt: now }
      if (parsed) {
        if (run.isManual && parsed.isDone) {
          next = saveCompleted(store, completed(base, parsed, now, undefined, false, mark.size))
        } else {
          const parsedRun = absorb(base, { ...parsed, isDone: false, isInterrupted: false }, now, mark.size, mark.mtimeMs)
          next = { ...base, ...parsedRun, outcome: 'running' }
        }
      } else if (base.samples.length) {
        next.samples = sampled(next, now).samples
      }
      live.set(run.id, { run: next, mark: parsed === undefined ? previous?.mark : mark })
      return next
    })
    // Keep completed charts while the dashboard is open and only for its retained history.
    const ids = new Set(runs.map(run => run.id))
    for (const id of live.keys()) if (!ids.has(id)) { live.delete(id); streams.delete(id) }
    return records
  }
}
