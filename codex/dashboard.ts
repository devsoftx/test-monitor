import { fork } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { liveLines } from '../hooks/charts.ts'
import { describe, sum } from '../hooks/parse.ts'
import { stopwatch } from '../hooks/format.ts'
import { failingOf, herePrompt } from '../hooks/fix.ts'
import { outputNotice, progressOf } from '../hooks/runs.ts'
import { addLog, observeRuns } from './monitor.ts'
import { openStore } from './store.ts'
import type { CodexRun } from './store.ts'

const IDLE_MS = 15 * 60 * 1000
const ASSETS = {
  '/': ['index.html', 'text/html'],
  '/dashboard.css': ['dashboard.css', 'text/css'],
  '/dashboard.js': ['dashboard.js', 'text/javascript'],
} as const

function presentation(run: CodexRun, now: number) {
  const { fraction, isEstimate } = progressOf(run, now)
  const points = run.samples.flatMap(sample =>
    sample.passed === undefined || sample.failed === undefined || sample.skipped === undefined
      ? []
      : [{ at: sample.at, passed: sample.passed, failed: sample.failed, skipped: sample.skipped }],
  )
  const chart = points.length >= 2 && new Set(points.map(point => `${point.passed}:${point.failed}:${point.skipped}`)).size > 1
    ? `data:image/svg+xml,${encodeURIComponent(liveLines(points, run.total, 410, 112))}`
    : undefined
  return {
    id: run.id, label: run.label, command: run.command, workspace: run.workspace,
    project: run.project, branch: run.branch, outcome: run.outcome, counts: run.counts, fixedCount: run.fixedCount,
    count: sum(run.counts), startedAt: run.startedAt,
    elapsed: run.duration ?? stopwatch((run.endedAt ?? now) - run.startedAt),
    summary: run.summary ?? (sum(run.counts) ? describe(run.counts) : undefined),
    fraction, isEstimate, outputNotice: outputNotice(run, now), failures: run.failures, chart,
    ...(run.path ? { hasLog: true } : {}),
  }
}

async function body(request: IncomingMessage): Promise<{ path?: unknown; id?: unknown; selected?: unknown }> {
  const parts: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 8192) throw new Error('The log path is too long.')
    parts.push(Buffer.from(chunk))
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'))
}

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(value))
}

export function serveDashboard(cwd = process.cwd()): Promise<{ url: string; close: () => void }> {
  const assets = new Map(Object.entries(ASSETS).map(([path, [file, type]]) =>
    [path, { type, data: readFileSync(new URL(`./web/${file}`, import.meta.url)) }] as const,
  ))
  const store = openStore()
  const observe = observeRuns(store)
  const token = randomBytes(32).toString('base64url')
  let origin = ''
  let idle: NodeJS.Timeout
  let pending: ReturnType<typeof observe> | undefined
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    if (request.headers.host !== new URL(origin).host) return json(response, 403, { error: 'Forbidden' })
    const path = new URL(request.url ?? '/', origin).pathname
    const asset = assets.get(path)
    if (request.method === 'GET' && asset) {
      response.writeHead(200, { 'Content-Type': `${asset.type}; charset=utf-8` })
      return response.end(asset.data)
    }
    if (request.headers.authorization !== `Bearer ${token}`) return json(response, 403, { error: 'Open the dashboard using its full URL.' })
    idle.refresh()
    try {
      if (request.method === 'GET' && path === '/api/runs') {
        pending ??= observe().finally(() => { pending = undefined })
        const runs = await pending
        const now = Date.now()
        return json(response, 200, { runs: runs.map(run => presentation(run, now)) })
      }
      if (request.method === 'POST' && path === '/api/follow') {
        try {
          const { path: log } = await body(request)
          if (typeof log !== 'string' || !log.trim()) return json(response, 400, { error: 'Enter a log path.' })
          const run = addLog(store, log.trim(), cwd)
          return json(response, 201, { id: run.id })
        } catch (error) {
          return json(response, 400, { error: error instanceof Error ? error.message : 'Unable to follow the log.' })
        }
      }
      if (request.method === 'POST' && path === '/api/fix') {
        const { id, selected } = await body(request)
        pending ??= observe().finally(() => { pending = undefined })
        const run = (await pending).find(item => item.id === id)
        if (!run?.failures.length || !Array.isArray(selected)) return json(response, 404, { error: 'No failing tests found.' })
        const picked = new Set(selected)
        const failures = failingOf(run).filter(item => !picked.size || picked.has(item.failure.name))
        if (!failures.length) return json(response, 404, { error: 'The selected failures are no longer available.' })
        const prompt = herePrompt(failures)
        const query = new URLSearchParams({ prompt, path: run.workspace })
        const url = `codex://new?${query}`
        return json(response, 200, { prompt, url: url.length <= 8000 ? url : null })
      }
      return json(response, 404, { error: 'Not found' })
    } catch (error) {
      console.error('Test Monitor dashboard:', error)
      return json(response, 500, { error: 'Unable to read Test Monitor runs.' })
    }
  })
  server.on('close', () => { clearTimeout(idle); store.close() })
  return new Promise((resolve, reject) => {
    server.once('error', error => { store.close(); reject(error) })
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') return reject(new Error('Dashboard could not obtain a local port.'))
      origin = `http://127.0.0.1:${address.port}`
      const close = () => { server.close(); server.closeIdleConnections() }
      idle = setTimeout(close, IDLE_MS)
      resolve({ url: `${origin}/#${token}`, close })
    })
  })
}

export function startDashboard(entry: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = fork(entry, ['serve'], { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
    const timeout = setTimeout(() => {
      child.kill()
      reject(new Error('Timed out starting the dashboard.'))
    }, 5000)
    child.once('error', error => { clearTimeout(timeout); reject(error) })
    child.once('exit', () => { clearTimeout(timeout); reject(new Error('The dashboard could not start.')) })
    child.once('message', message => {
      clearTimeout(timeout)
      child.unref()
      if (typeof message === 'string') resolve(message)
      else if (message && typeof message === 'object' && 'error' in message && typeof message.error === 'string') reject(new Error(message.error))
      else reject(new Error('The dashboard did not return a URL.'))
    })
  })
}
