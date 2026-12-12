import { fileURLToPath } from 'node:url'
import './shared-loader.ts'

async function main(args: string[]) {
  const [command, ...options] = args
  if (command === 'hook') {
    const { captureHook } = await import('./monitor.ts')
    process.stdin.setEncoding('utf8')
    let input = ''
    for await (const chunk of process.stdin) input += chunk
    await captureHook(JSON.parse(input))
    return
  }
  if (command === 'serve' || command === 'dashboard') {
    const { serveDashboard, startDashboard } = await import('./dashboard.ts')
    if (command === 'dashboard') {
      console.log(await startDashboard(fileURLToPath(import.meta.url)))
    } else {
      const { url } = await serveDashboard()
      if (process.send) process.send(url, () => process.disconnect?.())
      else console.log(url)
    }
    return
  }
  if (command === 'follow' && options.length === 1) {
    const { addLog } = await import('./monitor.ts')
    const { openStore } = await import('./store.ts')
    const store = openStore()
    try { console.log(`Following ${addLog(store, options[0]!).path}`) } finally { store.close() }
    return
  }
  if ((command === 'status' || command === 'list') && options.every(option => option === '--all')) {
    const { observeRuns, sourceFor } = await import('./monitor.ts')
    const { openStore } = await import('./store.ts')
    const store = openStore()
    try {
      const workspace = options.includes('--all') ? undefined : sourceFor(process.cwd()).workspace
      const runs = await observeRuns(store)(workspace)
      if (command === 'status') {
        const { statusLine } = await import('../hooks/runs.ts')
        const { shorten } = await import('../hooks/command.ts')
        const width = process.stdout.columns ?? 100
        console.log(runs.slice(0, 20).map(r => {
          const info = [r.branch ?? r.project, r.label].filter(Boolean).join(' · ').replace(/[\x00-\x1f\x7f]/g, '')
          const status = statusLine([r], Date.now()) ?? r.outcome
          return shorten(info, width) + '\n  ' + status
        }).join('\n') || 'No test runs yet.')
        return
      }
      console.log(JSON.stringify(runs.map(({ logAtStart, samples, ...run }) => run), null, 2))
    } finally {
      store.close()
    }
    return
  }
  console.log('Usage: node codex/main.ts dashboard | status [--all] | list [--all] | follow <log-path>')
  if (command && command !== '--help') process.exitCode = 1
}

main(process.argv.slice(2)).catch(error => {
  const message = error instanceof Error ? error.message : String(error)
  if (process.send) process.send({ error: message }, () => process.disconnect?.())
  else console.error(`Test Monitor: ${message}`)
  process.exitCode = 1
})
