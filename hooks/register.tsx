import { atom, read, update } from 'claude-code'
import type { BuiltinToolResults, Color, EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Filter, Page, Run } from '../types'
import { bar, blocks, COLORS, donut, liveLines, rates, ring, runBars, span, sparkline, throughput } from './charts'
import type { LivePoint } from './charts'
import { scanLog } from './stream'
import type { Streams } from './stream'
import { heartbeat, HEARTBEAT } from './live'
import { insights, modes, shouldNotify } from './insights'
import type { Notice } from './insights'
import { findTestCommand, shorten } from './command'
import { archiveKey, copyText, currentFailures, failingNow, failingOf, fixedFailureKeys, herePrompt, newSessionPrompt, recurringKeys, verifiedFixes } from './fix'
import type { Failing } from './fix'
import { ago, basename, compact, stamp, stopwatch } from './format'
import { dot, languageBadge, metaIcon, statusIcon } from './icons'
import type { IconKind, MetaKind } from './icons'
import { describe, fmt, parseLog, sum } from './parse'
import {
  absorb,
  compactRun,
  durationOf,
  failureReport,
  finishMissing,
  fixedSummary,
  follow,
  logStart,
  logOffset,
  pollRuns,
  pollDue,
  settle,
  hasTestOutput,
  expectedDuration,
  expectedTotal,
  outputNotice,
  progressOf,
  remainingOf,
  statusLine,
  inWindow,
  isRun,
  matches,
  newRun,
  runCountHeading,
  statusOf,
  TICK_MS,
} from './runs'

const PANE = 'test-monitor'
const TITLE = 'Test Monitor'
const MAX_RUNS = 30
const NOTICE_KEY = 'notification-mode'
const STORE_PREFIX = 'run:'
const ARCHIVE_STORE_KEY = 'archived-failures'
const HISTORY_MAX = 300
// Other sessions' finished runs land in the store; look for new ones this often.
const HISTORY_EVERY_MS = 60_000

async function openPane($: EngineInterface) {
  const [surface] = await $.session.surfaces()
  // Let the terminal's background show through the dock, including its empty rows.
  return $.ui.open({ id: PANE, title: TITLE, ...(surface === 'terminal' ? { backgroundColor: 'transparent' } : {}) })
}

// Change a tag when its value's fields change incompatibly: a stored value
// outlives a reload. Fields added as optional keep the tag.
const runs = atom({ plugin: 'test-monitor', key: 'runs' } as const, [] as Run[], { shape: 'runs-1' })
const peers = atom({ plugin: 'test-monitor', key: 'peers' } as const, [] as Run[], { shape: 'peers-1' })
const active = atom({ plugin: 'test-monitor', key: 'active' } as const, '', { shape: 'active-1' })
const clock = atom({ plugin: 'test-monitor', key: 'now' } as const, 0, { shape: 'now-1' })
const filter = atom(
  { plugin: 'test-monitor', key: 'filter' } as const,
  { status: 'all', window: 'week', agent: '' } as Filter,
  { shape: 'filter-1' },
)
const history = atom({ plugin: 'test-monitor', key: 'history' } as const, [] as Run[], { shape: 'history-1' })
// Failing tests ticked for a fix, by `pickKey`.
const selected = atom({ plugin: 'test-monitor', key: 'selected' } as const, [] as string[], { shape: 'selected-1' })
const archiveRevision = atom({ plugin: 'test-monitor', key: 'archiveRevision' } as const, 0, { shape: 'archive-revision-1' })
const archiveExpanded = atom({ plugin: 'test-monitor', key: 'archiveExpanded' } as const, false, { shape: 'archive-expanded-1' })
const pages = atom({ plugin: 'test-monitor', key: 'pages' } as const, {} as Record<string, Page>, { shape: 'pages-1' })
const PAGE_SIZES: readonly Page['size'][] = [10, 25, 50, 100]
// The run the person hid the band for; the band comes back for the next one.
const bandHidden = atom({ plugin: 'test-monitor', key: 'bandHidden' } as const, '', { shape: 'band-hidden-1' })
// A finished run stays in the band this long, so its failures are one press from a fix.
const BAND_AFTER_MS = 10 * 60_000

/** A short, stable element key for a value that may hold any character. */
function keyOf(value: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(36)
}

type Bash = BuiltinToolResults['Bash']

function archiveKeys(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : []
}

type Handoff = { source: string; failures: string[]; expires?: number }
type Archive = { failures: Set<string>; handoffs: Map<string, Handoff>; assigned: Map<string, string> }

function archiveFrom(value: unknown): Archive {
  const saved = value as { failures?: unknown; assigned?: Record<string, string>; handoffs?: Record<string, Partial<Handoff>> } | undefined
  const handoffs = new Map<string, Handoff>()
  for (const [reference, pending] of Object.entries(saved?.handoffs ?? {})) {
    const failures = archiveKeys(pending?.failures)
    if (typeof pending?.source === 'string' && failures.length) handoffs.set(reference, { source: pending.source, failures, expires: pending.expires })
  }
  return { failures: new Set(archiveKeys(Array.isArray(value) ? value : saved?.failures)), handoffs, assigned: new Map(Object.entries(saved?.assigned ?? {})) }
}

async function readArchive($: EngineInterface): Promise<ReadonlySet<string>> {
  await read($, archiveRevision)
  return archiveFrom(await $.store.get(ARCHIVE_STORE_KEY).catch(() => undefined)).failures
}

async function updateArchive($: EngineInterface, change: (archive: Archive) => boolean): Promise<boolean> {
  try {
    // Commit the archive and pending handoffs together, even when several sessions share the store.
    for (let attempt = 0; attempt < 4; attempt++) {
      const { value, version } = await $.store.get(ARCHIVE_STORE_KEY, { isVersioned: true })
      const archive = archiveFrom(value)
      const now = await $.clock.now()
      let pruned = false
      for (const [ref, pending] of archive.handoffs) {
        if (pending.expires && pending.expires <= now) pruned = archive.handoffs.delete(ref)
      }
      if (!change(archive) && !pruned) return true
      const failures = [...archive.failures]
      const next = archive.handoffs.size || archive.assigned.size
        ? { failures, assigned: Object.fromEntries(archive.assigned), handoffs: Object.fromEntries(archive.handoffs) }
        : failures
      if (!(await $.store.set(ARCHIVE_STORE_KEY, next, { ifVersion: version })).isSet) continue
      await update($, archiveRevision, revision => revision + 1).catch(() => undefined)
      return true
    }
  } catch {
    // The store can reject writes when it is busy or full.
  }
  return false
}

async function changeArchive($: EngineInterface, items: readonly Failing[], shouldArchive: boolean): Promise<void> {
  const keys = items.map(archiveKey)
  const saved = await updateArchive($, archive => {
    for (const key of keys) {
      if (shouldArchive) archive.failures.add(key)
      else {
        archive.failures.delete(key)
        archive.assigned.delete(key)
      }
    }
    return true
  })
  if (!saved) {
    $.ui.toast('Could not save the failure archive. Try again.')
    return
  }
  const picked = new Set(items.map(item => item.key))
  await update($, selected, list => list.filter(key => !picked.has(key)))
}

/** Keeps a finished run where every session's pane can find it. */
async function remember($: EngineInterface, r: Run): Promise<void> {
  const kept = compactRun(r, r.passes?.length ? [...(await read($, runs)), ...(await read($, history))] : [])
  await $.store.set(`${STORE_PREFIX}${r.id}`, kept).catch(() => undefined)
  await update($, history, list => [kept, ...list.filter(x => x.id !== r.id)].slice(0, HISTORY_MAX))
}

/** Reads the stored runs this pane does not hold yet, and drops the oldest past the cap. */
async function recall($: EngineInterface): Promise<void> {
  const keys = (await $.store.keys().catch(() => [] as string[])).filter(k => k.startsWith(STORE_PREFIX))
  const held = new Set((await read($, history)).map(r => `${STORE_PREFIX}${r.id}`))
  const found: Run[] = []
  for (const key of keys) {
    if (held.has(key)) continue
    const value = await $.store.get(key).catch(() => undefined)
    if (isRun(value)) found.push(value)
  }
  const merged = [...new Map([...found, ...(await read($, history))].map(r => [r.id, r])).values()].sort((a, b) => b.startedAt - a.startedAt)
  const removed = merged.slice(HISTORY_MAX)
  await updateArchive($, archive => {
    let changed = false
    for (const old of removed) for (const item of failingOf(old)) {
      const key = archiveKey(item)
      archive.assigned.delete(key)
      changed = archive.failures.delete(key) || changed
    }
    return changed
  })
  if (!found.length && !removed.length) return
  for (const old of removed) await $.store.delete(`${STORE_PREFIX}${old.id}`).catch(() => undefined)
  await update($, history, () => merged.slice(0, HISTORY_MAX))
}

/** Saves the runs, and says so when one ends. */
async function commit($: EngineInterface, change: (list: Run[]) => Run[]): Promise<void> {
  let ended: Run[] = []
  let after: Run[] = []
  const stored = await read($, history)
  await update($, runs, list => {
    const changed = change(list)
    const liveIds = new Set(list.filter(r => !r.isDone).map(r => r.id))
    const ids = new Set(changed.map(r => r.id))
    const prior = [...changed, ...stored.filter(r => !ids.has(r.id))]
    ended = []
    after = changed.map(r => {
      if (!r.isDone || !liveIds.has(r.id)) return r
      const { count, keys } = verifiedFixes(r, prior)
      const finished = count ? { ...r, fixedCount: count, fixedFailures: keys } : r
      ended.push(finished)
      return finished
    })
    return after
  })
  for (const r of ended) {
    await remember($, r)
    const who = r.agentLabel && r.agentLabel !== 'Claude' ? `${r.agentLabel}: ` : ''
    const status = statusOf(r, r.checkedAt)
    const result = r.isTruncated ? 'Output truncated by RTK' : r.summary ?? describe(r.counts)
    const detail = [fixedSummary(r), result].filter(Boolean).join(' · ')
    const text = `${status.glyph} ${who}${r.frameworkLabel}, ${r.isInterrupted ? 'stopped: ' : ''}${detail}`
    const mode = await $.store.get(NOTICE_KEY).catch(() => undefined) as Notice | undefined
    if (mode !== 'off' && (mode !== 'failed' || r.isFailed)) $.ui.toast(text)
    if (shouldNotify(mode ?? 'long', r)) {
      const title = r.outputMissing ? 'Agent test output not found'
        : r.isTruncated ? 'Agent test output truncated'
        : r.isInterrupted ? 'Agent tests interrupted'
        : r.isFailed ? 'Agent tests failed'
        : status.key === 'missing' ? 'Agent test results incomplete'
        : status.word === 'Fixed' ? 'Agent tests fixed' : 'Agent tests passed'
      void $.ui.notify(text, { title }).catch(() => undefined)
    }
  }
  $.ui.status(statusLine(after, Math.max(0, ...after.map(r => r.checkedAt))))
}

/**
 * Writes the request for a fixing session into the message box, for the person
 * to send. Sent by the mod itself, it would only get a card back: the app
 * starts a session on the person's own words alone.
 */
async function askForSession($: EngineInterface, items: Failing[]): Promise<void> {
  let handoff: string | undefined
  try {
    const source = await $.session.id()
    const now = await $.clock.now()
    const reference = `${now.toString(36)}-${Math.random().toString(36).slice(2)}`
    const failures = items.map(archiveKey)
    const saved = await updateArchive($, archive => {
      archive.handoffs.set(reference, { source, failures, expires: now + 86_400_000 })
      return true
    })
    if (saved) handoff = reference
  } catch {
    // A fix brief can still be sent when the store is unavailable.
  }
  const filled = await $.prompt.fill({ text: newSessionPrompt(items, handoff), mode: 'replace' }).catch(() => undefined)
  if (filled?.isFilled) {
    $.ui.toast(handoff ? 'Press Enter to start a session that fixes them' : 'Press Enter to send the brief. The failures can be archived manually.')
    return
  }
  if (handoff) await updateArchive($, archive => archive.handoffs.delete(handoff))
  $.ui.toast('The message box could not take the request')
}

async function archiveHandoff($: EngineInterface, text: string): Promise<void> {
  const reference = /^Test Monitor handoff: ([a-z0-9]+-[a-z0-9]+)\s*$/m.exec(text)?.[1]
  if (!reference) return
  const destination = await $.session.id()
  const saved = await updateArchive($, archive => {
    const handoff = archive.handoffs.get(reference)
    if (!handoff || handoff.source === destination) return false
    for (const key of handoff.failures) {
      archive.failures.add(key)
      archive.assigned.set(key, destination)
    }
    archive.handoffs.delete(reference)
    return true
  })
  if (!saved) $.ui.toast('Could not save the failure archive. Try again.')
}

async function upsert($: EngineInterface, run: Run): Promise<void> {
  await commit($, list => [run, ...list.filter(r => r.id !== run.id)].filter((r, i) => i < MAX_RUNS || !r.isDone))
}

async function patch($: EngineInterface, id: string, change: (r: Run) => Run): Promise<void> {
  await commit($, list => list.map(r => (r.id === id && !r.isDone ? change(r) : r)))
}

async function backgroundEnded($: EngineInterface, id: string, status: string, toolUseId?: string): Promise<void> {
  if (!['completed', 'failed', 'killed'].includes(status)) return
  const run = (await read($, runs)).find(r => r.backgroundTaskId === id && (!toolUseId || r.id === toolUseId))
  if (!run || run.isDone) return
  const finished = await follow($, run, await $.clock.now(), true, status === 'killed', status === 'failed')
  await patch($, run.id, () => finished)
}

/** Which agent ran a command, and in which repository and branch. */
async function sourceOf($: EngineInterface, agentId: string | undefined, dir: string): Promise<Partial<Run>> {
  const out: Partial<Run> = { cwd: dir, agentLabel: 'Claude' }
  if (agentId) {
    out.agentId = agentId
    const info = (await $.agent.list().catch(() => [])).find(a => a.id === agentId)
    out.agentLabel = info?.name ?? info?.type ?? 'Subagent'
    if (info?.type) out.agentType = info.type
  }
  const vcs = await $.vcs.detect({ path: dir }).catch(() => null)
  out.project = basename(vcs?.mainRoot ?? vcs?.root ?? dir)
  if (vcs?.root) out.worktree = vcs.root
  if (vcs?.branch) out.branch = vcs.branch
  return out
}

const WINDOW_WORDS: Record<Filter['window'], { button: string; caption: string; title: string }> = {
  session: { button: 'This session', caption: 'This session', title: 'This session' },
  day: { button: '24 hours', caption: 'Today', title: 'Last 24 hours' },
  week: { button: '7 days', caption: 'This week', title: 'Last 7 days' },
}

const UI_RUNNERS = new Set(['playwright', 'cypress', 'wdio'])

export const register: Register = on => {
  let loadedVersion: Promise<string | undefined> | undefined

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'test-monitor',
      description: 'Show agent test runs. Pass a log path to follow it, "clear" to drop finished runs, "clear all" for the history too',
    })

    const now = await $.clock.now()
    await recall($).catch(() => undefined)

    let isBusy = false
    let lastClock = 0
    let lastRecall = now
    const owner = await $.session.id().catch(() => '')
    let lastBeat = -Infinity
    let publishing = false
    const streams: Streams = new Map()
    const tick = async () => {
      if (isBusy) return
      isBusy = true
      try {
        const at = await $.clock.now()
        const list = await read($, runs)
        for (const id of streams.keys()) if (!list.some(r => !r.isDone && r.id === id)) streams.delete(id)
        if (list.some(r => !r.isDone)) {
          const checked = new Map<string, { before: Run; after: Run }>()
          await pollRuns(list.filter(r => !r.isDone && pollDue(r, at)), async r => {
            checked.set(r.id, { before: r, after: await follow($, r, at, false, false, false, streams) })
          })
          await commit($, latest => latest.map(r => {
            const result = checked.get(r.id)
            return result && !r.isDone && result.before.checkedAt === r.checkedAt && result.before.isLive === r.isLive &&
              result.before.path === r.path && result.before.backgroundTaskId === r.backgroundTaskId ? result.after : r
          }))
          await update($, clock, () => at)
          lastClock = at
        } else if (at - lastClock >= 30_000) {
          // Nothing runs: the clock moves only for the "5 minutes ago" labels.
          await update($, clock, () => at)
          lastClock = at
        }
        if (owner && at - lastBeat >= HEARTBEAT) {
          const local = await read($, runs)
          const remote = await heartbeat($, owner, local, at, publishing).catch(() => undefined)
          if (remote) {
            const previous = await read($, peers)
            if (previous.length || remote.length) {
              await update($, peers, () => remote)
              await update($, clock, () => at)
              if (previous.some(old => !remote.some(r => r.id === old.id))) lastRecall = -Infinity
            }
            publishing = local.some(r => !r.isDone)
            lastBeat = at
          }
        }
        if (at - lastRecall >= HISTORY_EVERY_MS) {
          lastRecall = at
          await recall($).catch(() => undefined)
          await update($, archiveRevision, revision => revision + 1)
        }
      } finally {
        isBusy = false
      }
    }
    void tick()
    $.clock.every(TICK_MS, () => void tick())
    if ((await read($, runs)).length > 0) void openPane($)

    return next(e)
  })

  // Match Claude's task notification to a stored Bash task. Read its captured
  // path from the tool result, never from the notification text.
  on('session.append', async ($, e, next) => {
    if (e.origin.kind === 'task-notification') {
      const text = e.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
      const notification = /<task-notification>([\s\S]*?)<\/task-notification>/.exec(text)?.[1]
      if (notification) {
        const id = /<task-id>([^<>\s]+)<\/task-id>/.exec(notification)?.[1]
        const tool = /<tool-use-id>([^<>\s]+)<\/tool-use-id>/.exec(notification)?.[1]
        const status = /<status>([^<>\s]+)<\/status>/.exec(notification)?.[1]
        if (id && status) await backgroundEnded($, id, status, tool).catch(() => undefined)
      }
    }
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.command || !e.text.includes('Test Monitor handoff:') || !['composer', 'bridge', 'sdk', 'coordinator'].includes(e.origin.kind)) return next(e)
    const submitted = next(e)
    const archive = submitted.then(accepted => accepted.text ? archiveHandoff($, accepted.text) : undefined).catch(() => undefined)
    // A short headless session can exit as soon as its response arrives.
    if (e.origin.kind === 'sdk') $.session.waitUntil(archive, { label: 'archive the test handoff' })
    await archive
    return submitted
  })

  // The engine has accepted the final input and is about to execute it.
  on('tool.run', { tool: 'Bash' }, async ($, e, next) => {
    if (e.tool !== 'Bash') return next(e)
    const cwd = await $.session.cwd().catch(() => '/')
    const home = await $.env.get('HOME').catch(() => undefined)
    const found = findTestCommand(e.command, cwd, home)
    if (!found) return next(e)

    const start = await $.clock.now()
    const id = e.tool_use_id ?? `bash:${start}`
    await recall($).catch(() => undefined)
    const earlier = [...(await read($, runs)), ...(await read($, history))]
    const expected = expectedTotal(earlier, found.key)
    const duration = expectedDuration(earlier, found)
    const who = await sourceOf($, e.agentId, found.dir).catch(() => ({ agentLabel: 'Claude' }))
    const statBefore = found.path ? await $.fs.stat(found.path).catch(() => undefined) : undefined
    const logAtStart = found.path && statBefore?.kind === 'file' ? await logStart($, found.path, statBefore, found.isAppend) : undefined
    const framework = parseLog('', found.segment)
    await upsert(
      $,
      newRun(id, shorten(e.description ?? e.command), start, {
        ...who,
        sessionId: await $.session.id().catch(() => undefined),
        command: e.command,
        commandKey: found.key,
        framework: framework.framework,
        frameworkLabel: framework.label,
        language: framework.language,
        ...(expected ? { expectedTotal: expected } : {}),
        ...(duration ? { expectedDurationMs: duration } : {}),
        ...(found.bufferedBy ? { bufferedBy: found.bufferedBy } : {}),
        isLive: true,
        ...(e.run_in_background ? { isBackground: true } : {}),
        ...(found.path ? { path: found.path, logAtStart, isAppend: found.isAppend } : {}),
        ...(found.logUnavailable ? { logUnavailable: true } : {}),
      }),
    )
    void openPane($)

    const drop = () => commit($, list => list.filter(r => r.id !== id))
    const ran = await next(e).catch(async error => { await drop(); throw error })
    const end = await $.clock.now()
    const result = ran.result as Bash | undefined
    if (!result || typeof result.stdout !== 'string' || typeof result.stderr !== 'string') {
      await drop()
      return ran
    }
    const bgPath = result.backgroundOutputPath
    if (result.backgroundTaskId || bgPath) {
      await patch($, id, r => ({
        ...r, checkedAt: end, isLive: false, isBackground: true,
        backgroundTaskId: result.backgroundTaskId, backgroundOutputPath: bgPath, path: r.path ?? bgPath,
      }))
      return ran
    }
    let parsed = parseLog(`${result.stdout}\n${result.stderr}`, found.segment)
    let failedLog = found.logUnavailable === true
    for (const full of new Set([found.path, result.rawOutputPath, result.persistedOutputPath])) {
      if (!full) continue
      const stat = await $.fs.stat(full).catch(() => undefined)
      const offset = full === found.path && stat ? await logOffset($, full, stat, { logAtStart, isAppend: found.isAppend }) : 0
      const capture = stat?.kind === 'file' && stat.size > offset
        ? await scanLog($, full, stat.size, offset, found.segment).catch(() => undefined) : undefined
      if (capture && hasTestOutput(capture.parsed)) {
        if (!capture.parsed.isTruncated) { parsed = capture.parsed; break }
        if (!hasTestOutput(parsed)) parsed = capture.parsed
        continue
      }
      if (full === found.path) failedLog = true
    }
    await patch($, id, r => (found.path || failedLog) && !hasTestOutput(parsed) ? finishMissing(r, end) : ({
      ...settle(absorb(r, parsed, end, r.size, end), parsed, end, false, result.interrupted),
      ...(failedLog ? { logUnavailable: true } : {}),
    }))
    return ran
  })

  on('command.run', { command: 'test-monitor' }, async ($, e) => {
    const arg = e.args.trim()
    if (arg === 'clear' || arg === 'clear all') {
      await commit($, list => list.filter(r => !r.isDone))
      await update($, active, () => '')
      if (arg === 'clear all') {
        for (const key of await $.store.keys().catch(() => [] as string[])) {
          if (key.startsWith(STORE_PREFIX) || key === ARCHIVE_STORE_KEY) await $.store.delete(key).catch(() => undefined)
        }
        await update($, history, () => [])
        await update($, archiveRevision, revision => revision + 1)
        return { text: 'Cleared the finished runs and the stored history.' }
      }
      return { text: 'Cleared the finished runs of this session.' }
    }
    if (arg) {
      const cwd = await $.session.cwd().catch(() => '/')
      const path = arg.startsWith('/') ? arg : `${cwd}/${arg}`
      const now = await $.clock.now()
      await upsert($, newRun(`file:${path}`, basename(path), now, { path, agentLabel: 'You', sessionId: await $.session.id().catch(() => undefined) }))
      await update($, active, () => `file:${path}`)
      await openPane($)
      return { text: `Following ${path}.` }
    }
    await update($, active, () => '')
    await openPane($)
    return { text: 'Test Monitor opened.' }
  })

  // The band above the message box shows a live run or a recent failure or fix.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const list = await read($, runs)
    const ticked = await read($, clock)
    const now = Math.max(ticked, ...list.map(r => r.checkedAt), 0)
    const running = list.filter(r => !r.isDone)
    const failures = running.length ? undefined : currentFailures(
      inWindow(list, await read($, history), { status: 'all', window: 'week', agent: '' }, now), await readArchive($),
    )
    const recent = list.find(r => r.isDone && now - (r.endedAt ?? r.checkedAt) < BAND_AFTER_MS &&
      (failures?.has(r.id) || r.isInterrupted || (r === list[0] && r.fixedCount)))
    const r = running[0] ?? recent
    if (!r || (await read($, bandHidden)) === r.id) return next(e)

    const { Box, Text, Button, Progress } = $.ui.resolve(e)
    const st = statusOf(r, now)
    const done = sum(r.counts)
    const bad = r.counts.failed + r.counts.errored
    const { fraction, isEstimate } = progressOf(r, now)
    const left = remainingOf(r, now)
    const notice = outputNotice(r, now)
    const state = !r.isDone && !done ? runCountHeading(r, now) : st.word === 'Fixed' ? st.word : ''
    const timing = r.isDone
      ? `ended ${ago(now - (r.endedAt ?? r.checkedAt))}`
      : [stopwatch(now - r.startedAt), left === undefined ? '' : `~${span(left)} left`].filter(Boolean).join(' · ')
    const failing = failures?.get(r.id) ?? []
    const openRun = async () => {
      await update($, active, () => r.id)
      await openPane($)
    }

    return (
      <Box flexDirection="column" gap="xs" paddingX="sm">
        <Box flexDirection="row" alignItems="center" gap="sm" flexWrap="wrap">
          <Text weight="semibold" color={st.color}>
            {`${st.glyph} ${r.frameworkLabel}${state ? ` · ${state}` : ''}${!r.isDone && fraction !== undefined ? ` ${isEstimate ? '~' : ''}${Math.floor(fraction * 100)}%` : ''}`}
          </Text>
          <Text dimColor>{shorten(r.label, 40)}</Text>
          {(r.isDone || done > 0) && (
            <>
              <Text color="success" tabular>{`✓ ${fmt(r.counts.passed)}`}</Text>
              <Text color={bad ? 'error' : 'subtle'} tabular>{`✕ ${fmt(bad)}`}</Text>
              <Text dimColor tabular>{`↷ ${fmt(r.counts.skipped)}`}</Text>
            </>
          )}
          {r.fixedCount && <Text color="success" tabular>{`${fmt(r.fixedCount)} fixed`}</Text>}
          <Text dimColor tabular>
            {timing}
          </Text>
          {running.length > 1 && <Text dimColor>{`+${running.length - 1} running`}</Text>}
          <Button key="band-open" label="Open" onPress={openRun} />
          {r.isDone && failing.length > 0 && (
            <Button
              key="band-fix"
              variant="primary"
              label={`Fix ${fmt(failing.length)} in new session`}
              onPress={() => askForSession($, failing)}
            />
          )}
          <Button key="band-hide" label="Hide" onPress={() => update($, bandHidden, () => r.id)} />
        </Box>
        {notice && <Text dimColor>{notice}</Text>}
        {!r.isDone && (
          <Progress
            label={`${r.frameworkLabel} run`}
            {...(fraction === undefined ? {} : { value: fraction, max: 1 })}
            valueText={fraction === undefined ? notice ?? runCountHeading(r, now) : `${isEstimate ? '~' : ''}${Math.floor(fraction * 100)}%`}
            color={bad ? 'error' : 'suggestion'}
          />
        )}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text, Button, Progress } = ui
    const version = await (loadedVersion ??= $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`)
      .then(contents => {
        const version = JSON.parse(contents)?.version
        return typeof version === 'string' && version ? `v${version}` : undefined
      })
      .catch(() => undefined))
    // The terminal draws no Svg (its table may still name one): it gets glyphs and character bars.
    const isTerminal = e.surface === 'terminal'
    const editor = e.surface === 'vscode'
    const compactHost = editor || isTerminal
    const narrow = e.props.bodyColumns < 80
    const frame = editor ? 'single' : 'round'
    const Svg = !compactHost && 'Svg' in ui ? ui.Svg : undefined
    const session = await read($, runs)
    const completed = await read($, history)
    const stored = [...completed, ...(await read($, peers)).filter(r => !completed.some(old => old.id === r.id))]
    const fixed = fixedFailureKeys([...session, ...stored])
    const recurring = recurringKeys([...session, ...stored])
    await read($, archiveRevision)
    const archive = archiveFrom(await $.store.get(ARCHIVE_STORE_KEY).catch(() => undefined))
    const assigned = archive.assigned
    const f = await read($, filter)
    const chosen = await read($, active)
    const ticked = await read($, clock)
    const now = Math.max(ticked, ...session.map(r => r.checkedAt), ...stored.map(r => r.checkedAt), 0)

    const picture = (source: string, alt: string, size?: number) =>
      Svg && (size ? <Svg source={source} alt={alt} width={size} height={size} /> : <Svg source={source} alt={alt} />)
    const outcomeIcon = (kind: IconKind, alt: string, size: number, isMuted = false) => picture(statusIcon(kind, size, isMuted), alt, size)
    const meta = (kind: MetaKind, text: string, color?: Color) => (
      <Box flexDirection="row" gap="xs" alignItems="center">
        {picture(metaIcon(kind, 13), kind, 13)}
        <Text size="footnote" dimColor={!color} {...(color ? { color } : {})} tabular>
          {text}
        </Text>
      </Box>
    )
    const pill = (r: Run) => {
      const st = statusOf(r, now)
      const short = st.word
      return Svg ? (
        <Box backgroundColor={st.color} paddingX="sm">
          <Text size="footnote" weight="semibold" color="inverseText">
            {short}
          </Text>
        </Box>
      ) : (
        <Text color={st.color}>{`${st.glyph} ${short}`}</Text>
      )
    }
    // Cards wrap to the next line when their content no longer fits beside
    // each other, and shrink with the pane past that: a fixed least width
    // pushed their right border out of sight in a narrow pane.
    const card = (key: string, children: RenderChildren, grow = 1) => (
      <Box key={key} flexDirection="column" gap="sm" borderStyle={frame} borderColor="subtle" padding={compactHost ? "sm" : "md"} flexGrow={grow} flexShrink={1} minWidth={0}>
        {children}
      </Box>
    )
    const caption = (text: string) => (
      <Text size="caption" weight="semibold" dimColor>
        {text.toUpperCase()}
      </Text>
    )
    const setFilter = (change: Partial<Filter>) => update($, filter, x => ({ ...x, ...change }))
    const open = (id: string) => update($, active, () => id)

    const picked = new Set(await read($, selected))
    const toggle = (key: string) => update($, selected, list => (list.includes(key) ? list.filter(k => k !== key) : [...list, key]))
    const choose = (keys: string[], isOn: boolean) =>
      update($, selected, list => (isOn ? [...new Set([...list, ...keys])] : list.filter(k => !keys.includes(k))))
    const fixInSession = (items: Failing[]) => askForSession($, items)
    const fixHere = (items: Failing[]) => $.prompt.fill({ text: herePrompt(items), mode: 'replace' })

    /** Failing tests with a box each, and what to do with the ticked ones (all of them when none is ticked). */
    const paging = await read($, pages)
    const turnTo = (scope: string, page: Page) => update($, pages, all => ({ ...all, [scope]: page }))

    const failureList = (items: Failing[], scope: 'now' | 'run' | 'archive', title: string) => {
      const isArchive = scope === 'archive'
      const actionable = items.filter(item => !fixed.has(archiveKey(item)))
      const keys = actionable.map(x => x.key)
      const ticked = actionable.filter(x => picked.has(x.key))
      const target = ticked.length ? ticked : actionable
      const isAll = ticked.length === actionable.length && actionable.length > 0
      const page = paging[scope] ?? { size: 10, index: 0 }
      const count = Math.max(1, Math.ceil(items.length / page.size))
      // A list that shrank since (a test fixed, a run cleared) shows its last page.
      const index = Math.min(page.index, count - 1)
      const from = index * page.size
      const rows = items.slice(from, from + page.size)
      return (
        <Box flexDirection="column" gap="sm" minWidth={0}>
          <Box key={`${scope}-header`} flexDirection={narrow ? 'column' : 'row'} justifyContent="space-between"
            alignItems={narrow ? 'stretch' : 'center'} flexWrap="wrap" gap="sm" minWidth={0}>
            <Box flexDirection="row" gap="xs" alignItems="center" flexWrap="wrap" minWidth={0}>
              {!isArchive && outcomeIcon('failed', title, 15)}
              <Text weight="semibold" color={isArchive ? 'subtle' : 'error'}>
                {`${title} · ${fmt(items.length)}`}
              </Text>
              {ticked.length > 0 && (
                <Text size="footnote" dimColor>
                  {`${fmt(ticked.length)} selected`}
                </Text>
              )}
            </Box>
            {actionable.length > 0 && <Box key={`${scope}-actions`} flexDirection="row" gap="xs" alignItems="center" flexWrap="wrap" minWidth={0} flexShrink={1}>
              <Button key={`${scope}-all`} label={isAll ? 'Select none' : 'Select all'} onPress={() => choose(keys, !isAll)} />
              {scope === 'now' && (
                <Button key="now-archive" label={ticked.length ? `Archive ${fmt(ticked.length)}` : 'Archive all'} onPress={() => changeArchive($, target, true)} />
              )}
              {isArchive && (
                <Button key="archive-restore" label={ticked.length ? `Restore ${fmt(ticked.length)}` : 'Restore all'} onPress={() => changeArchive($, target, false)} />
              )}
              {!isArchive && <Button key={`${scope}-copy`} label="Copy" onPress={press => $.ui.copy({ text: copyText(target), surface: press.surface })} />}
              {!isArchive && <Button key={`${scope}-here`} label="Fix here" onPress={() => fixHere(target)} />}
              {!isArchive && (
                <Button
                  key={`${scope}-session`}
                  variant="primary"
                  label={ticked.length ? `Fix ${fmt(ticked.length)} in new session` : 'Fix all in new session'}
                  onPress={() => fixInSession(target)}
                />
              )}
            </Box>}
          </Box>
          {rows.map(x => {
            const isFixed = fixed.has(archiveKey(x))
            const isOn = picked.has(x.key)
            const destination = assigned.get(archiveKey(x))
            const retry = !isFixed && [...session, ...stored].some(r => !r.isDone && r.startedAt > x.run.startedAt &&
              (destination ? r.sessionId === destination : r.commandKey && r.commandKey === x.run.commandKey))
            const about = [
              !isFixed && destination ? 'Assigned · ' + destination : '',
              retry ? 'Rerun in progress' : '',
              recurring.has(archiveKey(x)) ? 'Recurring' : '',
              x.failure.where, scope !== 'run' ? `${x.run.agentLabel ?? 'Claude'} · ${shorten(x.run.label, 48)}` : '']
              .filter(Boolean)
              .join(' · ')
            return (
              <Box key={`${scope}-row-${keyOf(x.key)}`} flexDirection="column" paddingLeft="sm" borderStyle="single" borderColor={isFixed ? 'success' : isOn ? 'suggestion' : isArchive ? 'subtle' : 'error'} minWidth={0}>
                {isFixed ? (
                  <Box flexDirection="row" alignItems="center" gap="xs" flexWrap="wrap">
                    <Text weight="semibold" color="success">Fixed</Text>
                    <Text mono>{x.failure.name}</Text>
                  </Box>
                ) : (
                  <Button key={`${scope}-pick-${keyOf(x.key)}`} plain onPress={() => toggle(x.key)}>
                    <Text color={isOn ? 'suggestion' : 'subtle'}>{isOn ? '☑ ' : '☐ '}</Text>
                    <Text mono color={isArchive ? 'text' : 'error'}>{x.failure.name}</Text>
                  </Button>
                )}
                {x.failure.message && (
                  <Text size="footnote" dimColor>
                    {x.failure.message}
                  </Text>
                )}
                {about && (
                  <Text size="footnote" mono dimColor>
                    {about}
                  </Text>
                )}
              </Box>
            )
          })}
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap="sm" paddingTop="xs">
            <Box flexDirection="row" gap="xs" alignItems="center" flexWrap="wrap">
              <Text size="footnote" dimColor>
                Per page
              </Text>
              {PAGE_SIZES.map(size => (
                <Button
                  key={`${scope}-size-${size}`}
                  variant={page.size === size ? 'primary' : 'secondary'}
                  label={String(size)}
                  onPress={() => turnTo(scope, { size, index: Math.floor(from / size) })}
                />
              ))}
            </Box>
            <Box flexDirection="row" gap="xs" alignItems="center">
              <Button key={`${scope}-prev`} label="‹ Previous" dimColor={index === 0} onPress={() => turnTo(scope, { size: page.size, index: Math.max(0, index - 1) })} />
              <Text size="footnote" dimColor tabular>
                {items.length ? `${fmt(from + 1)}–${fmt(from + rows.length)} of ${fmt(items.length)}` : '0 of 0'}
              </Text>
              <Button
                key={`${scope}-next`}
                label="Next ›"
                dimColor={index >= count - 1}
                onPress={() => turnTo(scope, { size: page.size, index: Math.min(count - 1, index + 1) })}
              />
            </Box>
          </Box>
        </Box>
      )
    }

    // ---------------------------------------------------------------- detail
    const opened = chosen ? (session.find(r => r.id === chosen) ?? stored.find(r => r.id === chosen)) : undefined
    if (opened) {
      const r = opened
      const st = statusOf(r, now)
      const done = sum(r.counts)
      const bad = r.counts.failed + r.counts.errored
      const elapsed = r.isDone ? (r.duration ?? span(durationOf(r, now))) : stopwatch(durationOf(r, now))
      const left = remainingOf(r, now)
      const speed = r.isDone ? undefined : throughput(r.samples)
      const progress = progressOf(r, now)
      const notice = outputNotice(r, now)
      const heading = runCountHeading(r, now)
      const countsPending = !r.isDone && !done
      const fill = r.isDone && !r.outputMissing ? 1 : progress.fraction
      const percent = fill === undefined ? '' : `${progress.isEstimate ? '~' : ''}${Math.floor(fill * 100)}%`
      const center = percent || (r.outputMissing || countsPending ? '–' : fmt(done))
      const ringCaption = progress.isEstimate ? 'estimated' : r.total ? `${fmt(done)} of ${fmt(r.total)}` : 'tests so far'
      const detail = [
        notice,
        fixedSummary(r),
        r.isDone ? (r.summary ?? describe(r.counts)) : left !== undefined ? `about ${span(left)} left` : '',
        speed !== undefined && speed > 0 ? `${speed >= 10 ? Math.round(speed) : speed.toFixed(1)} tests/s` : '',
      ]
        .filter(Boolean)
        .join(' · ')
      const chart = rates(r.samples).slice(-60)
      const tile = (label: string, n: number, color: Color, kind: IconKind, isShown = true) =>
        isShown && (
          <Box key={`tile-${label}`} flexDirection="column" borderStyle={frame} borderColor={n > 0 ? color : 'inactive'} paddingX="sm" flexGrow={1} minWidth={0}>
            <Box flexDirection="row" gap="xs" alignItems="center">
              {outcomeIcon(kind, label, 14, n === 0)}
              <Text size="caption" dimColor>
                {label}
              </Text>
            </Box>
            <Text size="heading" weight="bold" tabular color={n > 0 ? color : 'inactive'}>
              {fmt(n)}
            </Text>
          </Box>
        )

      return (
        <Box flexDirection="column" gap="md" padding="sm" minWidth={0} flexShrink={1}>
          <Box flexDirection="row" justifyContent="space-between" alignItems="center">
            <Button key="back" plain label="← All runs" onPress={() => open('')} />
            <Box flexDirection="row" alignItems="center" gap="sm">
              {version && <Text size="footnote" dimColor>{version}</Text>}
              <Text dimColor tabular>{elapsed}</Text>
            </Box>
          </Box>
          <Box flexDirection="row" gap="sm" alignItems="center">
            {picture(languageBadge(r.framework, r.language), r.language ? `${r.frameworkLabel}, ${r.language}` : r.frameworkLabel, 32)}
            <Box flexDirection="column" flexShrink={1}>
              <Text weight="semibold">{r.label}</Text>
              <Box flexDirection="row" gap="xs" alignItems="center">
                {outcomeIcon(st.icon, st.word, 13)}
                <Text size="footnote" weight="semibold" color={st.color}>
                  {Svg ? st.word : `${st.glyph} ${st.word}`}
                </Text>
                <Text size="footnote" dimColor>
                  {` · ${r.language ? `${r.frameworkLabel} · ${r.language}` : r.frameworkLabel}`}
                </Text>
              </Box>
            </Box>
          </Box>
          <Box flexDirection="row" gap="md" flexWrap="wrap">
            {meta(r.agentId ? 'subagent' : 'agent', r.agentLabel ?? 'Claude')}
            {r.project && meta('branch', r.branch ? `${r.project} · ${r.branch}` : r.project)}
            {meta('calendar', ago(now - r.startedAt))}
            {r.isBackground && meta('tag', 'background')}
          </Box>
          {r.command && (
            <Text size="footnote" mono dimColor>
              {`$ ${shorten(r.command, 160)}`}
            </Text>
          )}

          {Svg ? (
            <Box flexDirection="row" gap="lg" alignItems="center" flexWrap="wrap">
              {picture(
                ring({
                  counts: r.counts,
                  isRunning: !r.isDone,
                  center,
                  caption: ringCaption,
                  centerColor: st.hex,
                  ...(r.total === undefined || progress.isEstimate ? {} : { total: r.total }),
                  ...(fill === undefined ? {} : { fraction: fill }),
                }),
                countsPending ? heading : `${center}: ${describe(r.counts)}`,
              )}
              <Box flexDirection="column" gap="xs" flexGrow={1} minWidth={0}>
                <Text size="title" weight="bold" tabular>
                  {heading}
                </Text>
                <Text dimColor>{detail}</Text>
                <Progress
                  label={`${r.frameworkLabel} run`}
                  {...(fill === undefined ? {} : { value: fill, max: 1 })}
                  valueText={percent || notice || heading}
                  color={bad ? 'error' : r.isDone ? 'success' : 'suggestion'}
                />
              </Box>
            </Box>
          ) : (
            <Box flexDirection="column">
              <Text color={st.color}>{countsPending && !percent ? heading : `${bar(r.counts, fill ?? (done ? 1 : 0))} ${percent}`}</Text>
              <Text dimColor>{detail}</Text>
            </Box>
          )}

          <Box flexDirection="row" gap="sm" flexWrap="wrap">
            {tile('Passed', r.counts.passed, 'success', 'passed', !countsPending)}
            {tile('Failed', r.counts.failed, 'error', 'failed', !countsPending)}
            {tile('Errors', r.counts.errored, 'warning', 'errored', r.counts.errored > 0)}
            {tile('Skipped', r.counts.skipped, 'subtle', 'skipped', !countsPending)}
            {r.suites &&
              tile(
                r.framework === 'go' ? 'Packages' : r.framework === 'maven' ? 'Classes' : 'Files',
                r.suites.passed + r.suites.failed,
                r.suites.failed ? 'error' : 'success',
                'files',
              )}
          </Box>

          {!r.isDone && chart.length >= 3 && (
            <Box flexDirection="column" gap="xs">
              <Text size="caption" dimColor>
                {`Throughput, last ${span(r.samples.length * TICK_MS)}`}
              </Text>
              {Svg ? <Svg source={sparkline(chart)} alt={`Tests per second: ${detail}`} /> : <Text color="suggestion">{blocks(chart)}</Text>}
            </Box>
          )}

          {!r.isDone && r.current && (
            <Text size="footnote" mono dimColor>
              {`▸ ${r.current}`}
            </Text>
          )}

          {r.failures.length > 0 && failureList(failingOf(r), 'run', 'Failures')}
          {!r.isDone && bad > 0 && r.failures.length === 0 && <Text dimColor>This runner names its failing tests when it finishes.</Text>}
          {r.path && (
            <Text size="caption" mono dimColor>
              {r.path}
            </Text>
          )}
        </Box>
      )
    }

    // -------------------------------------------------------------- overview
    const all = inWindow(session, stored, f, now)
    const dimensions = ['project', 'worktree', 'branch', 'sessionId'] as const
    const pool = all.filter(r => dimensions.every(k => !f[k] || f[k] === r[k]))
    const mode = (await $.store.get(NOTICE_KEY).catch(() => undefined) as Notice | undefined) ?? 'long'
    const owner = await $.session.id().catch(() => '')
    const words = WINDOW_WORDS[f.window]
    const shown = pool.filter(r => matches(r, f, now))
    const forAgent = pool.filter(r => !f.agent || (r.agentLabel ?? 'Claude') === f.agent)
    const finished = forAgent.filter(r => r.isDone && !r.isInterrupted && statusOf(r, now).key !== 'missing')
    const missing = forAgent.filter(r => r.isInterrupted || statusOf(r, now).key === 'missing').length
    const failedRuns = finished.filter(r => r.isFailed).length
    const runningRuns = forAgent.filter(r => !r.isDone).length
    const tests = forAgent.reduce((n, r) => n + sum(r.counts), 0)
    const averageMs = finished.length ? finished.reduce((n, r) => n + durationOf(r, now), 0) / finished.length : 0
    const byStatus = (status: Filter['status']) => forAgent.filter(r => matches(r, { ...f, status }, now)).length
    const archived = archive.failures
    const hidden = new Set([...archived, ...fixed])
    const visible = new Set(forAgent.map(r => r.id))
    const broken = failingNow(all, hidden).filter(({ run }) => visible.has(run.id))
    const archivedFailures = forAgent.filter(r => r.isDone).flatMap(failingOf).filter(item => hidden.has(archiveKey(item)))
    const isArchiveExpanded = await read($, archiveExpanded)

    // Agents and where they ran, the reference's "most active sources".
    const sources = new Map<string, { label: string; detail: string; last: Run; runs: number }>()
    for (const r of pool) {
      const label = r.agentLabel ?? 'Claude'
      const item = sources.get(label)
      if (item) item.runs++
      else sources.set(label, { label, detail: r.project ?? '', last: r, runs: 1 })
    }

    // The run the live card follows: the newest still running, else the newest of all.
    const runningList = forAgent.filter(r => !r.isDone)
    const live = runningList[0] ?? forAgent[0]
    const livePoints: LivePoint[] = (live?.samples ?? []).flatMap(x =>
      x.passed === undefined || x.failed === undefined || x.skipped === undefined
        ? []
        : [{ at: x.at, passed: x.passed, failed: x.failed, skipped: x.skipped }],
    )
    const liveDone = live ? sum(live.counts) : 0
    const liveLeft = live ? remainingOf(live, now) : undefined
    const liveSpeed = live && !live.isDone ? throughput(live.samples) : undefined
    const liveProgress = live ? progressOf(live, now) : undefined
    const liveNotice = live ? outputNotice(live, now) : undefined
    const liveDetail = live
      ? live.isDone
        ? [fixedSummary(live), liveNotice ?? live.summary ?? describe(live.counts), live.duration ?? span(durationOf(live, now))].filter(Boolean).join(' · ')
        : [
            liveNotice,
            `${stopwatch(durationOf(live, now))} elapsed`,
            liveProgress?.fraction === undefined ? '' : `${liveProgress.isEstimate ? '~' : ''}${Math.floor(liveProgress.fraction * 100)}%`,
            liveLeft === undefined ? '' : `about ${span(liveLeft)} left`,
            liveSpeed !== undefined && liveSpeed > 0 ? `${liveSpeed >= 10 ? Math.round(liveSpeed) : liveSpeed.toFixed(1)} tests/s` : '',
          ]
            .filter(Boolean)
            .join(' · ')
      : ''

    const bars = [...forAgent]
      .reverse()
      .slice(-48)
      .map(r => ({
        passed: r.counts.passed,
        failed: r.counts.failed + r.counts.errored,
        skipped: r.counts.skipped,
        isRunning: !r.isDone,
        ...(r.fraction === undefined ? {} : { fraction: r.fraction }),
        tick: stamp(r.startedAt, now),
        title: `${r.label}: ${describe(r.counts)}`,
      }))

    const row = (r: Run) => {
      const st = statusOf(r, now)
      const bad = r.counts.failed + r.counts.errored
      const progress = progressOf(r, now)
      const pct = !r.isDone && progress.fraction !== undefined ? ` · ${progress.isEstimate ? '~' : ''}${Math.floor(progress.fraction * 100)}%` : ''
      const tags = [r.sessionId ? (r.sessionId === owner ? 'This session' : r.sessionId.slice(0, 8)) : '', r.isBackground ? 'background' : '', UI_RUNNERS.has(r.framework) ? 'UI' : ''].filter(Boolean)
      const where = r.project ? (r.branch ? `${r.project} · ${r.branch}` : r.project) : ''
      const border: Color = st.key === 'failed' || st.key === 'interrupted' ? 'error' : st.key === 'running' ? 'suggestion' : 'subtle'
      const failures = failingOf(r).filter(item => !fixed.has(archiveKey(item)))
      return (
        <Box key={`row-${r.id}`} flexDirection="column" gap="xs" paddingX="sm" paddingY="xs" borderStyle={frame} borderColor={border} minWidth={0}>
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm" flexWrap="wrap">
            <Box flexDirection="row" gap="sm" alignItems="center" flexShrink={1}>
              {picture(languageBadge(r.framework, r.language), r.frameworkLabel, 22)}
              <Button key={`open-${r.id}`} plain label={shorten(r.label, narrow ? Math.max(18, e.props.bodyColumns - 16) : 64)} onPress={() => open(r.id)} />
            </Box>
            <Box flexDirection="row" gap="xs" alignItems="center">
              {pill(r)}
              {r.isDone && failures.length > 0 && (
                <Button key={`fix-${r.id}`} label="Fix in new session" onPress={() => fixInSession(failures)} />
              )}
            </Box>
          </Box>
          <Box flexDirection="row" gap="md" flexWrap="wrap" alignItems="center">
            {meta(r.agentId ? 'subagent' : 'agent', r.agentLabel ?? 'Claude')}
            {where && meta('branch', where)}
            {meta('clock', `${stopwatch(durationOf(r, now))}${pct}`, st.key === 'running' ? 'suggestion' : undefined)}
            {bad > 0 && (
              <Box flexDirection="row" gap="xs" alignItems="center">
                {outcomeIcon('failed', 'failed tests', 12)}
                <Text size="footnote" color="error" tabular>
                  {Svg ? `${fmt(bad)} failed` : `✕ ${fmt(bad)} failed`}
                </Text>
              </Box>
            )}
            {r.isFailed && r.fixedCount && <Text size="footnote" color="success" tabular>{`${fmt(r.fixedCount)} fixed`}</Text>}
            {meta('calendar', ago(now - r.startedAt))}
            {tags.map(t => (
              <Box key={`tag-${r.id}-${t}`}>{meta('tag', t)}</Box>
            ))}
          </Box>
          {r.command && (
            <Text size="caption" mono dimColor>
              {shorten(r.command, 96)}
            </Text>
          )}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap="md" padding="sm" minWidth={0} flexShrink={1}>
        <Box flexDirection="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap="sm">
          <Box flexDirection="column" flexShrink={1} minWidth={0}>
            <Box flexDirection="row" alignItems="center" flexWrap="wrap" gap="xs">
              <Text size="title" weight="bold">{TITLE}</Text>
              {version && <Text size="footnote" dimColor>{version}</Text>}
            </Box>
            <Text size="footnote" dimColor>
              {`${runningRuns ? `${runningRuns} running now · ` : ''}${narrow ? 'Test runs' : 'Every test command your agents run, as it runs'}`}
            </Text>
          </Box>
          <Box flexDirection="row" gap="xs" flexWrap="wrap" minWidth={0} flexShrink={1}>
            {(['session', 'day', 'week'] as const).map(w => (
              <Button key={`window-${w}`} variant={f.window === w ? 'primary' : 'secondary'} label={narrow ? ({ session: 'Session', day: '24h', week: '7d' })[w] : WINDOW_WORDS[w].button} onPress={() => setFilter({ window: w })} />
            ))}
          </Box>
        </Box>

        <Box flexDirection="row" flexWrap="wrap" gap="xs">
          <Button key="health" label={f.health ? 'Hide health' : 'Test health'} onPress={() => setFilter({ health: !f.health })} />
          <Button key="notifications" label={'Alerts · ' + mode} onPress={async () => {
            await $.store.set(NOTICE_KEY, modes[(modes.indexOf(mode) + 1) % modes.length])
            await update($, archiveRevision, x => x + 1)
          }} />
          {dimensions.map(k => {
            const values = [...new Set(all.map(r => r[k]).filter(Boolean))]
            const value = f[k]
            const name = k === 'sessionId' ? 'session' : k
            const label = value === owner ? 'This session' : value && k === 'sessionId' ? value.slice(0, 8) : value
            return values.length > 1 || value ? (
              <Button key={'scope-' + k} label={name + ' · ' + shorten(label || 'all', Math.max(12, Math.min(48, e.props.bodyColumns - 20)))}
                onPress={() => setFilter({ [k]: values[values.indexOf(value) + 1] ?? '' })} />
            ) : null
          })}
        </Box>
        {f.health && <Box flexDirection="column" gap="xs">
          {caption('Test health')}
          {insights(forAgent).map((line, i) => <Text key={'health-' + i}>{line}</Text>)}
        </Box>}
        <Box key="overview-cards" flexDirection={narrow ? 'column' : 'row'} flexWrap="wrap" gap="md" minWidth={0}>
          {card(
            'card-runs',
            <Box flexDirection="row" gap="md" alignItems="center" flexWrap="wrap">
              {Svg ? (
                picture(
                  donut(
                    [
                      { value: finished.length - failedRuns, color: COLORS.passed },
                      { value: failedRuns, color: COLORS.failed },
                      { value: runningRuns, color: COLORS.running },
                      { value: missing, color: COLORS.errored },
                    ],
                    fmt(forAgent.length),
                    words.caption,
                    `${failedRuns} ${failedRuns === 1 ? 'run' : 'runs'} failed`,
                    132,
                  ),
                  `${forAgent.length} runs, ${failedRuns} failed`,
                )
              ) : (
                <Text size="title" weight="bold">
                  {fmt(forAgent.length)}
                </Text>
              )}
              <Box flexDirection="column" gap="sm">
                {caption(`Runs ${words.caption}`)}
                {meta('pie', `${finished.length - failedRuns} of ${finished.length} runs successful`)}
                {meta('tests', `${compact(tests)} tests`)}
                {runningRuns > 0 && meta('clock', `${runningRuns} running now`, 'suggestion')}
                {finished.length > 0 && meta('chart', `${span(averageMs)} on average`)}
              </Box>
            </Box>,
            2,
          )}
          {card(
            'card-sources',
            <Box flexDirection="column" gap="sm">
              {caption('Agents and sources')}
              {sources.size === 0 && <Text dimColor>No agent has run tests yet.</Text>}
              <Box flexDirection="row" gap="xs" flexWrap="wrap">
                {[...sources.values()].slice(0, 8).map(s => {
                  const st = statusOf(s.last, now)
                  return (
                    <Button
                      key={`source-${keyOf(s.label)}`}
                      variant={f.agent === s.label ? 'primary' : 'secondary'}
                      onPress={() => setFilter({ agent: f.agent === s.label ? '' : s.label })}
                    >
                      <Text color={st.color}>●</Text>
                      {` ${s.label}`}
                      <Text dimColor>{`${s.detail ? ` · ${s.detail}` : ''} · ${s.runs}`}</Text>
                    </Button>
                  )
                })}
              </Box>
              {f.agent && <Text size="footnote" dimColor>{`Showing ${f.agent} only. Press it again for every agent.`}</Text>}
            </Box>,
          )}
          {card(
            'card-live',
            <Box flexDirection="column" gap="xs">
              <Box flexDirection="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap="sm">
                {caption('Live execution')}
                {live && pill(live)}
              </Box>
              {!live && <Text dimColor>Nothing has run yet. A run draws here as its tests finish.</Text>}
              {live && (
                <Box flexDirection="column" gap="xs">
                  <Box flexDirection="row" gap="sm" alignItems="center">
                    {picture(languageBadge(live.framework, live.language), live.frameworkLabel, 20)}
                    <Button key="live-open" plain label={shorten(live.label, 56)} onPress={() => open(live.id)} />
                  </Box>
                  <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
                    <Text size="title" weight="bold" tabular>
                      {runCountHeading(live, now)}
                    </Text>
                    <Text size="footnote" dimColor>
                      {liveDetail}
                    </Text>
                  </Box>
                  {(live.isDone || liveDone > 0) && <Box flexDirection="row" gap="md" alignItems="center" flexWrap="wrap">
                    {(
                      [
                        ['passed', live.counts.passed, COLORS.passed, 'success'],
                        ['failed', live.counts.failed + live.counts.errored, COLORS.failed, 'error'],
                        ['skipped', live.counts.skipped, COLORS.skipped, 'subtle'],
                      ] as const
                    ).map(([word, n, hex, color]) => (
                      <Box key={`live-${word}`} flexDirection="row" gap="xs" alignItems="center">
                        {picture(dot(hex, 10, !live.isDone && word === 'passed'), word, 10)}
                        <Text size="footnote" weight="semibold" color={color} tabular>
                          {Svg ? `${fmt(n)} ${word}` : `● ${fmt(n)} ${word}`}
                        </Text>
                      </Box>
                    ))}
                  </Box>}
                  {Svg ? (
                    livePoints.length >= 2 ? (
                      <Svg
                        source={liveLines(livePoints, live.total)}
                        alt={`Tests finished over time: ${fmt(live.counts.passed)} passed, ${fmt(live.counts.failed + live.counts.errored)} failed, ${fmt(live.counts.skipped)} skipped`}
                      />
                    ) : (
                      <Text size="footnote" dimColor>
                        {live.isDone ? 'This run arrived whole, so it has no timeline to draw.' : 'The lines start with the first results.'}
                      </Text>
                    )
                  ) : (
                    livePoints.length >= 2 && <Text color="success">{blocks(livePoints.map(x => x.passed))}</Text>
                  )}
                  {runningList.slice(1).map(other => (
                    <Text key={other.id} size="footnote">
                      {[other.branch ?? other.project, shorten(other.label, 42), runCountHeading(other, now),
                        outputNotice(other, now), stopwatch(durationOf(other, now))].filter(Boolean).join(' · ')}
                    </Text>
                  ))}
                </Box>
              )}
            </Box>,
            2,
          )}
        </Box>

        {broken.length > 0 && (
          <Box flexDirection="column" gap="sm" borderStyle={frame} borderColor="error" padding={compactHost ? "sm" : "md"} minWidth={0}>
            {failureList(broken, 'now', 'Failing now')}
          </Box>
        )}

        {archivedFailures.length > 0 && (
          <Box flexDirection="column" gap="sm" borderStyle={frame} borderColor="subtle" padding="sm" minWidth={0}>
            <Button key="archive-toggle" label={isArchiveExpanded ? 'Hide archived failures' : `Archived failures (${fmt(archivedFailures.length)})`} onPress={() => update($, archiveExpanded, open => !open)} />
            {isArchiveExpanded && failureList(archivedFailures, 'archive', 'Archived failures')}
          </Box>
        )}

        <Box flexDirection="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap="sm" borderStyle={frame} borderColor="subtle" padding="sm" minWidth={0}>
          <Box flexDirection="row" gap="xs" flexWrap="wrap">
            {(['all', 'running', 'failed', 'passed'] as const).map(s => (
              <Button
                key={`status-${s}`}
                variant={f.status === s ? 'primary' : 'secondary'}
                label={`${s === 'all' ? 'All' : `${s[0]?.toUpperCase()}${s.slice(1)}`} ${byStatus(s)}`}
                onPress={() => setFilter({ status: s })}
              />
            ))}
          </Box>
          <Box flexDirection="row" gap="xs" alignItems="center" flexWrap="wrap">
            {f.agent && <Button key="agent-clear" label={`${f.agent} ✕`} onPress={() => setFilter({ agent: '' })} />}
            {session.some(r => r.isDone) && (
              <Button
                key="clear-runs"
                label="Clear finished"
                onPress={async () => {
                  await commit($, all => all.filter(x => !x.isDone))
                }}
              />
            )}
          </Box>
        </Box>

        {Svg && (
          <Box flexDirection="column" gap="xs" borderStyle={frame} borderColor="subtle" padding="sm" minWidth={0}>
            <Box flexDirection="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap="sm">
              {caption('Each run, oldest first')}
              <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
                {(
                  [
                    ['passed', COLORS.passed],
                    ['failed', COLORS.failed],
                    ['skipped', COLORS.skipped],
                    ['running', COLORS.running],
                  ] as const
                ).map(([word, color]) => (
                  <Box key={`legend-${word}`} flexDirection="row" gap="xs" alignItems="center">
                    {picture(dot(color, 10, word === 'running'), word, 10)}
                    <Text size="caption" dimColor>
                      {word}
                    </Text>
                  </Box>
                ))}
              </Box>
            </Box>
            <Svg source={runBars(bars)} alt={`Pass rate of the last ${bars.length} runs`} isInteractive />
          </Box>
        )}

        <Box flexDirection="column" gap="sm">
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap="sm" backgroundColor={compactHost ? undefined : 'subtle'} paddingX="sm" paddingY="xs">
            <Box flexDirection="row" gap="xs" alignItems="center">
              {picture(metaIcon('calendar', 14), 'span', 14)}
              <Text weight="semibold">{`${words.title}: ${fmt(shown.length)} ${shown.length === 1 ? 'run' : 'runs'}`}</Text>
            </Box>
            <Text size="footnote" dimColor>
              Open a run for its tests and failures
            </Text>
          </Box>
          {shown.length === 0 && (
            <Text dimColor>
              {pool.length
                ? 'No run matches these filters.'
                : 'No runs yet. When an agent runs pytest, Jest, Vitest, Playwright, go test, cargo test, Maven, Gradle, dotnet test, RSpec, PHPUnit, XCTest or another runner, it shows here.'}
            </Text>
          )}
          {shown.slice(0, 40).map(row)}
          {shown.length > 40 && <Text dimColor>{`and ${fmt(shown.length - 40)} older runs`}</Text>}
        </Box>
      </Box>
    )
  })
}
