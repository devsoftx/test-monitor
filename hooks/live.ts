import type { EngineInterface } from 'claude-code'
import type { Run } from '../types'
import { isRun } from './runs'

const PREFIX = 'live:'
export const HEARTBEAT = 6000

/** Only the owner follows the log. Readers get a small, read-only projection. */
export async function heartbeat($: EngineInterface, owner: string, list: Run[], at: number, publishing = false) {
  const key = PREFIX + owner
  const active = list.filter(r => !r.isDone)
  if (active.length) {
    const entries = active.map(({ logAtStart, passes, command, backgroundOutputPath, path, ...r }) =>
      ({ ...r, sessionId: owner, samples: r.samples.slice(-12), failures: r.failures.slice(0, 5) }))
    await $.store.set(key, { at, entries })
  } else if (publishing) await $.store.delete(key)
  const peers: Run[] = []
  for (const other of await $.store.keys()) {
    if (other === key || !other.startsWith(PREFIX)) continue
    const { value, version } = await $.store.get(other, { isVersioned: true })
    const snapshot = value as { at?: number; entries?: unknown } | undefined
    if (!snapshot?.at || at - snapshot.at > HEARTBEAT * 5) {
      await $.store.delete(other, { ifVersion: version })
    } else if (Array.isArray(snapshot.entries)) {
      for (const run of snapshot.entries) if (isRun(run) && !run.isDone) peers.push(run)
    }
  }
  return peers
}
