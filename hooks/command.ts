/**
 * Which shell commands run tests, and where their output goes.
 *
 * Judged per segment of a compound command, so `cd x && pytest > log` is a
 * run and `tail -f pytest.log` is not: a segment whose program only reads or
 * prints is never one, whatever its arguments name.
 */

const READERS = new Set([
  'cat', 'tail', 'head', 'less', 'more', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'sed', 'awk', 'wc',
  'ls', 'echo', 'printf', 'open', 'code', 'vim', 'vi', 'nano', 'git', 'gh', 'find', 'jq', 'sort',
  'uniq', 'cut', 'tr', 'diff', 'touch', 'rm', 'mv', 'cp', 'mkdir', 'chmod', 'test', '[', 'kill',
  'pkill', 'lsof', 'ps', 'which', 'type', 'stat', 'file', 'du', 'tee', 'xargs', 'curl', 'wget',
])

const WRAPPERS = new Set(['env', 'sudo', 'time', 'nice', 'nohup', 'exec', 'command', 'caffeinate', 'stdbuf'])

const RUNNER = new RegExp(
  '(?:^|[\\s/])(?:' +
    [
      'py\\.?test',
      'python[\\d.]*(?:\\s+-\\S+)*\\s+-m\\s+(?:pytest|unittest|nose2?)',
      'tox', 'nox', 'jest', 'vitest', 'mocha', 'ava', 'karma',
      'playwright\\s+test', 'cypress\\s+run', 'wdio',
      'go\\s+test', 'gotestsum',
      'cargo\\s+(?:\\+\\S+\\s+)?(?:test|nextest)',
      'mvnw?\\b.*\\b(?:test|verify|install)',
      'gradlew?\\b.*\\b(?:test|check|build|connected\\w*Test)',
      'dotnet\\s+test',
      'rspec', '(?:rake|rails)\\s+test',
      'phpunit', 'pest', 'paratest', 'artisan\\s+test',
      'xcodebuild\\b.*\\btest', 'swift\\s+test',
      'ctest', 'mix\\s+test', '(?:dart|flutter)\\s+test',
      'bun\\s+test', 'deno\\s+test', 'zig\\s+(?:build\\s+)?test',
      'busted', 'prove', 'bats',
      '(?:npm|pnpm|yarn|bun)\\s+(?:run\\s+)?(?:test|e2e|t)(?::\\S+)?',
      'make\\b.*\\b(?:test|check)',
      'node\\b.*\\s--test',
      'manage\\.py\\s+test',
    ].join('|') +
    ')(?=$|[\\s;&|)])',
)

const REDIRECT = /(?:^|\s)(?:1|&)?>>?\s*("[^"]+"|'[^']+'|[^\s;&|<>]+)/

export type TestCommand = {
  /** The segment that runs the tests. */
  segment: string
  /** The folder it runs in, after any `cd` before it. */
  dir: string
  /** The same command run again has the same key, wherever its output goes. */
  key: string
  /** Where its output is written, when the command sends it to a file. */
  path?: string
}

function unquote(s: string): string {
  return s.replace(/^(["'])(.*)\1$/, '$2')
}

/** Joins and folds a path the way a shell would see it from `base`. */
export function resolvePath(base: string, rel: string, home?: string): string {
  let p = unquote(rel)
  if (p === '~' || p.startsWith('~/')) {
    if (!home) return p
    p = home + p.slice(1)
  }
  const joined = p.startsWith('/') ? p : `${base.replace(/\/+$/, '')}/${p}`
  const out: string[] = []
  for (const part of joined.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return `/${out.join('/')}`
}

function program(segment: string): string {
  for (const token of segment.trim().split(/\s+/)) {
    if (/^\w+=/.test(token) || WRAPPERS.has(token)) continue
    return token.split('/').at(-1) ?? token
  }
  return ''
}

const REDIRECTS = /\s*(?:\d|&)?>>?\s*(?:&\d|"[^"]+"|'[^']+'|[^\s;&|<>]+)/g

function withoutRedirects(segment: string): string {
  return segment.replace(REDIRECTS, '').replace(/\s+/g, ' ').trim()
}

export function findTestCommand(command: string, cwd: string, home?: string): TestCommand | undefined {
  // Pipes split too, so `pytest | tee log` gives the tee its own segment.
  const segments = command.split(/\s*(?:&&|\|\||;|\n|\|)\s*/)
  let dir = cwd
  for (const [i, segment] of segments.entries()) {
    const prog = program(segment)
    if (prog === 'cd') {
      const target = segment.trim().split(/\s+/)[1]
      if (target) dir = resolvePath(dir, target, home)
      continue
    }
    if (!prog || READERS.has(prog) || !RUNNER.test(` ${segment}`)) continue
    const found: TestCommand = { segment: segment.trim(), dir, key: `${dir}|${withoutRedirects(segment)}` }
    const target = REDIRECT.exec(segment)?.[1]
    if (target && !target.startsWith('&') && unquote(target) !== '/dev/null') {
      found.path = resolvePath(dir, target, home)
    } else {
      const next = segments[i + 1]?.trim() ?? ''
      if (program(next) === 'tee') {
        const file = next.split(/\s+/).slice(1).filter(a => !a.startsWith('-')).at(-1)
        if (file) found.path = resolvePath(dir, file, home)
      }
    }
    return found
  }
  return undefined
}

/** A command short enough for one line of the pane. */
export function shorten(command: string, max = 90): string {
  const one = command.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}
