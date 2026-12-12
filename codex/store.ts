import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Run } from '../types/index.d.ts'

export type Outcome = 'running' | 'passed' | 'failed' | 'interrupted' | 'incomplete'
export type LogMark = { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number }

export type CodexRun = Run & {
  outcome: Outcome
  sessionId?: string
  turnId?: string
  workspace: string
  isManual?: boolean
  logAtStart?: LogMark
}

const HISTORY_LIMIT = 300
const MAX_PENDING_MS = 24 * 60 * 60 * 1000

function dataDirectory(): string {
  if (process.env.TEST_MONITOR_DATA_DIR) return process.env.TEST_MONITOR_DATA_DIR
  if (process.env.PLUGIN_DATA) return process.env.PLUGIN_DATA
  // A skill launches from the installed cache outside a hook and has no PLUGIN_DATA.
  const plugin = dirname(dirname(import.meta.dirname))
  const marketplace = dirname(plugin)
  const cache = dirname(marketplace)
  if (basename(cache) === 'cache' && basename(plugin) === 'test-monitor') {
    return join(dirname(cache), 'data', `test-monitor-${basename(marketplace)}`)
  }
  const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex')
  return join(codexHome, 'plugins', 'data', 'test-monitor-test-monitor')
}

export function openStore(directory = dataDirectory()) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(directory, 'runs.sqlite3'))
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, started INTEGER NOT NULL, workspace TEXT NOT NULL,
      session TEXT, turn TEXT, outcome TEXT NOT NULL, entry TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS archive (
      run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, name TEXT NOT NULL,
      destination TEXT, PRIMARY KEY(run, name)
    );
    CREATE TABLE IF NOT EXISTS handoffs (
      reference TEXT PRIMARY KEY, run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      names TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS runs_recent ON runs(started DESC);
  `)

  const get = db.prepare('SELECT entry FROM runs WHERE id = ?')
  const insert = db.prepare('INSERT OR IGNORE INTO runs VALUES (?, ?, ?, ?, ?, ?, ?)')
  const activity = db.prepare("UPDATE runs SET entry = json_set(entry, '$.activity', ?, '$.lastOutputAt', ?) WHERE id = ? AND outcome = 'running'")
  const finish = db.prepare("UPDATE runs SET outcome = ?, entry = ? WHERE id = ? AND outcome = 'running'")
  const prune = db.prepare("DELETE FROM runs WHERE id IN (SELECT id FROM runs WHERE outcome <> 'running' ORDER BY started DESC, id LIMIT -1 OFFSET ?)")
  const stale = db.prepare("SELECT entry FROM runs WHERE started < ? AND outcome = 'running'")
  const interrupted = db.prepare("SELECT entry FROM runs WHERE session = ? AND turn = ? AND outcome = 'running'")

  function decode(row: { entry?: unknown } | undefined): CodexRun | undefined {
    return typeof row?.entry === 'string' ? JSON.parse(row.entry) as CodexRun : undefined
  }

  return {
    close: () => db.close(),
    archived() {
      return db.prepare('SELECT * FROM archive').all() as { run: string; name: string; destination: string | null }[]
    },
    archive(id: string, names: string[], restore: boolean) {
      const sql = restore ? 'DELETE FROM archive WHERE run = ? AND name IN (SELECT value FROM json_each(?))'
        : 'INSERT OR IGNORE INTO archive(run, name) SELECT ?, value FROM json_each(?)'
      db.prepare(sql).run(id, JSON.stringify(names))
    },
    handoff(id: string, names: string[], now: number) {
      const reference = randomUUID()
      db.prepare('INSERT INTO handoffs VALUES (?, ?, ?, ?)').run(reference, id, JSON.stringify(names), now + MAX_PENDING_MS)
      return reference
    },
    accept(reference: string, session: string, now: number) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const handoff = db.prepare(`DELETE FROM handoffs WHERE reference = ? AND expires > ?
          AND run IN (SELECT id FROM runs WHERE session IS NOT ?) RETURNING run, names`).get(reference, now, session)
        if (handoff) db.prepare('INSERT OR REPLACE INTO archive SELECT ?, value, ? FROM json_each(?)')
          .run(handoff.run!, session, handoff.names!)
        db.exec('COMMIT')
      } finally {
        if (db.isTransaction) db.exec('ROLLBACK')
      }
    },
    get: (id: string) => decode(get.get(id)),
    start: (run: CodexRun) => insert.run(run.id, run.startedAt, run.workspace, run.sessionId ?? null, run.turnId ?? null, run.outcome, JSON.stringify(run)),
    activity: (id: string, phase: string, now: number) => activity.run(phase, now, id),
    finish: (run: CodexRun) => finish.run(run.outcome, JSON.stringify(run), run.id),
    interrupt(session: string, turn: string, now: number) {
      for (const row of interrupted.all(session, turn)) {
        const run = decode(row)!
        const stopped: CodexRun = { ...run, outcome: 'interrupted', isDone: true, isLive: false, isInterrupted: true, endedAt: now, summary: 'Interrupted in Codex' }
        finish.run(stopped.outcome, JSON.stringify(stopped), stopped.id)
      }
    },
    expire(now: number) {
      for (const row of stale.all(now - MAX_PENDING_MS)) {
        const run = decode(row)!
        const expired: CodexRun = { ...run, outcome: 'incomplete', isDone: true, isLive: false, endedAt: now, summary: 'No completion was received' }
        finish.run(expired.outcome, JSON.stringify(expired), expired.id)
      }
      db.prepare('DELETE FROM handoffs WHERE expires <= ?').run(now)
      prune.run(HISTORY_LIMIT)
    },
    list(workspace?: string): CodexRun[] {
      const rows = workspace
        ? db.prepare('SELECT entry FROM runs WHERE workspace = ? ORDER BY started DESC, id LIMIT ?').all(workspace, HISTORY_LIMIT)
        : db.prepare('SELECT entry FROM runs ORDER BY started DESC, id LIMIT ?').all(HISTORY_LIMIT)
      return rows.map(row => decode(row)!)
    },
  }
}

export type RunStore = ReturnType<typeof openStore>
