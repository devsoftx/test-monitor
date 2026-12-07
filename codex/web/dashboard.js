const byId = id => document.getElementById(id)
const token = location.hash.slice(1)
const statusFilter = byId('filter-status')
const workspaceFilter = byId('filter-workspace')
const followDialog = byId('follow-dialog')
const outcomeLabel = {
  running: 'Running', passed: 'Passed', failed: 'Failed', interrupted: 'Interrupted', incomplete: 'Incomplete',
}
const numbers = new Intl.NumberFormat()
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' })
let runs = []
let selectedId
let refreshPending
let tableKey = ''
let liveKey = ''
let detailKey = ''
let picked = new Set()

function element(tag, text, className) {
  const node = document.createElement(tag)
  if (text != null) node.textContent = text
  if (className) node.className = className
  return node
}

function badge(run) {
  const label = run.outcome === 'passed' && run.fixedCount ? 'Fixed' : outcomeLabel[run.outcome]
  return element('span', label, `badge ${run.outcome}`)
}

function status(message = '') {
  byId('status').textContent = message
  byId('status').hidden = !message
}

async function api(route, payload) {
  const response = await fetch(`/api/${route}`, {
    method: payload ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result
}

function countSummary(run) {
  const { passed, failed, errored, skipped } = run.counts
  return [
    `${numbers.format(passed)} passed`,
    failed || errored ? `${numbers.format(failed + errored)} failed` : '',
    skipped ? `${numbers.format(skipped)} skipped` : '',
    run.fixedCount ? `${numbers.format(run.fixedCount)} fixed` : '',
  ].filter(Boolean).join(', ')
}

function showLive(run) {
  const key = JSON.stringify(run && [run.id, run.counts, run.fraction, run.isEstimate, run.chart, run.outcome, run.outputNotice, run.fixedCount])
  if (key === liveKey) return
  liveKey = key
  byId('passed').textContent = numbers.format(run?.counts.passed ?? 0)
  byId('failed').textContent = numbers.format(run ? run.counts.failed + run.counts.errored : 0)
  byId('skipped').textContent = numbers.format(run?.counts.skipped ?? 0)
  const command = byId('live-command')
  const chart = byId('live-chart')
  chart.replaceChildren()
  if (!run) {
    command.replaceChildren(element('p', 'Waiting for a test run.', 'muted'))
    return
  }
  const title = element('code', run.label, 'command-chip')
  title.title = run.command ?? run.label
  command.replaceChildren(title)
  if (run.fixedCount) command.append(badge(run), element('p', `${numbers.format(run.fixedCount)} fixed`, 'muted'))
  if (run.fraction != null && run.outcome === 'running') {
    const progress = document.createElement('progress')
    progress.max = 1
    progress.value = run.fraction
    progress.setAttribute('aria-label', run.isEstimate ? 'Estimated test progress' : 'Test progress')
    if (run.isEstimate) command.append(progress, element('p', `~${Math.floor(run.fraction * 100)}%`, 'muted'))
    else command.append(progress)
  }
  if (run.chart) {
    const picture = element('img')
    picture.src = run.chart
    picture.alt = `Test outcomes over time. ${countSummary(run)}.`
    const legend = element('ul', null, 'legend')
    const colors = [['Passed', '#2da44e'], ['Failed', '#e5534b'], ['Skipped', '#8b949e']]
    for (const [label, color] of colors) {
      const row = element('li', label)
      row.style.setProperty('--dot', color)
      legend.append(row)
    }
    chart.append(picture, legend)
  } else {
    const message = run.outputNotice ?? (run.outcome !== 'running' ? 'No timeline was recorded for this run.'
      : run.hasLog ? 'Waiting for log updates.' : 'Results will appear when Codex receives the command output.'
    )
    chart.append(element('p', message, 'muted'))
  }
}

function showWorkspaces() {
  const workspaces = [...new Map(runs.map(run => [run.workspace, run.project ?? run.workspace]))].sort((a, b) => a[1].localeCompare(b[1]))
  const current = workspaceFilter.value
  const values = ['', ...workspaces.map(([value]) => value)]
  if (JSON.stringify(values) === JSON.stringify([...workspaceFilter.options].map(option => option.value))) return
  workspaceFilter.replaceChildren(new Option('All workspaces', ''), ...workspaces.map(([value, name]) => {
    const option = new Option(name, value)
    option.title = value
    return option
  }))
  if (values.includes(current)) workspaceFilter.value = current
}

function selectRun(id) {
  if (selectedId !== id) picked = new Set()
  selectedId = id
  render()
}

function showRows(displayed) {
  const key = JSON.stringify([selectedId, displayed.map(run => [run.id, run.label, run.workspace, run.branch, run.outcome, run.count, run.counts, run.fixedCount])])
  if (key === tableKey) return
  tableKey = key
  const tbody = byId('runs')
  const focusId = tbody.contains(document.activeElement) ? document.activeElement.dataset.runId : undefined
  tbody.replaceChildren()
  if (!displayed.length) {
    const row = tbody.insertRow()
    const cell = row.insertCell()
    cell.colSpan = 4
    cell.className = 'muted'
    cell.textContent = runs.length ? 'No runs match these filters.' : 'Run a supported test command in Codex to see it here.'
    return
  }
  for (const run of displayed) {
    const row = tbody.insertRow()
    row.classList.toggle('selected', run.id === selectedId)
    const button = element('button', run.label, 'run-button')
    button.type = 'button'
    button.dataset.runId = run.id
    button.title = run.command ?? run.label
    button.setAttribute('aria-pressed', String(run.id === selectedId))
    button.addEventListener('click', () => selectRun(run.id))
    row.insertCell().append(button)
    const workspace = row.insertCell()
    workspace.textContent = run.project ?? run.workspace
    workspace.title = run.workspace
    row.insertCell().append(badge(run))
    const count = row.insertCell()
    count.className = 'number'
    count.title = countSummary(run)
    count.textContent = run.count ? numbers.format(run.count) : '–'
    if (focusId === run.id) button.focus()
  }
}

async function fix(run, action) {
  try {
    const result = await api('fix', { id: run.id, selected: [...picked] })
    if (action === 'new' && result.url) {
      location.href = result.url
      return
    }
    await navigator.clipboard.writeText(result.prompt)
    status(action === 'new' ? 'Prompt copied. Paste it into a new Codex chat.' : 'Fix prompt copied.')
  } catch (error) {
    status(error.message)
  }
}

function showDetail(run) {
  const key = JSON.stringify(run && [run.id, run.outcome, run.counts, run.summary, run.failures, run.outputNotice, run.fixedCount])
  if (key === detailKey) {
    const elapsed = byId('run-elapsed')
    if (elapsed && run) elapsed.textContent = run.elapsed
    return
  }
  detailKey = key
  const detail = byId('detail')
  detail.replaceChildren()
  if (!run) {
    detail.append(element('p', 'Choose a run to see its results.', 'muted'))
    return
  }
  const info = element('dl', null, 'detail-grid')
  const elapsed = element('span', run.elapsed)
  elapsed.id = 'run-elapsed'
  const fields = [
    ['Command', element('code', run.command ?? run.label)],
    ['Workspace', [run.project ?? run.workspace, run.branch].filter(Boolean).join(' · ')],
    ['Status', badge(run)],
    ['Tests', run.count ? `${numbers.format(run.count)} (${countSummary(run)})` : (run.summary ?? run.outputNotice ?? 'Awaiting results')],
    ['Started', date.format(run.startedAt)],
    ['Duration', elapsed],
  ]
  for (const [name, value] of fields) {
    const description = element('dd')
    description.append(value)
    info.append(element('dt', name), description)
  }
  detail.append(info)
  if (run.count && run.outputNotice) detail.append(element('p', run.outputNotice, 'muted'))
  if (!run.failures.length) return
  const failures = element('div', null, 'failures')
  const list = element('ul', null, 'failure-list')
  for (const failure of run.failures) {
    const row = element('li')
    const check = element('input')
    check.type = 'checkbox'
    check.checked = picked.has(failure.name)
    check.addEventListener('change', () => check.checked ? picked.add(failure.name) : picked.delete(failure.name))
    const label = element('label')
    label.append(check, element('code', failure.name))
    row.append(label)
    if (failure.where) row.append(element('p', failure.where, 'muted'))
    if (failure.message) row.append(element('pre', failure.message))
    list.append(row)
  }
  const actions = byId('fix-actions').content.cloneNode(true)
  for (const button of actions.querySelectorAll('[data-action]')) {
    button.addEventListener('click', () => void fix(run, button.dataset.action))
  }
  failures.append(element('h3', `Failed tests (${numbers.format(run.failures.length)})`), list, actions)
  detail.append(failures)
}

function render() {
  showWorkspaces()
  const scope = runs.filter(run => !workspaceFilter.value || run.workspace === workspaceFilter.value)
  const displayed = scope.filter(run => !statusFilter.value || run.outcome === statusFilter.value)
  if (!displayed.some(run => run.id === selectedId)) {
    selectedId = displayed[0]?.id
    picked = new Set()
  }
  showLive(scope.find(run => run.outcome === 'running') ?? scope[0])
  showRows(displayed)
  showDetail(displayed.find(run => run.id === selectedId))
}

function refresh() {
  if (!refreshPending) refreshPending = api('runs').then(result => {
    runs = result.runs
    render()
  }).finally(() => { refreshPending = undefined })
  return refreshPending
}

function refreshQuietly() {
  void refresh().catch(error => status(error.message))
}

statusFilter.addEventListener('change', render)
workspaceFilter.addEventListener('change', render)
byId('refresh').addEventListener('click', () => { status(); refreshQuietly() })
byId('open-follow').addEventListener('click', () => {
  byId('follow-error').hidden = true
  followDialog.showModal()
  byId('log-path').focus()
})
byId('cancel-follow').addEventListener('click', () => followDialog.close())
byId('follow-form').addEventListener('submit', async event => {
  event.preventDefault()
  const field = byId('log-path')
  try {
    const run = await api('follow', { path: field.value })
    field.value = ''
    followDialog.close()
    statusFilter.value = ''
    workspaceFilter.value = ''
    selectedId = run.id
    picked = new Set()
    await refresh()
  } catch (error) {
    if (followDialog.open) {
      byId('follow-error').textContent = error.message
      byId('follow-error').hidden = false
    } else {
      status(error.message)
    }
  }
})

if (token) {
  refreshQuietly()
  setInterval(refreshQuietly, 2000)
} else {
  status('Open the dashboard using the complete URL printed by Test Monitor.')
}
