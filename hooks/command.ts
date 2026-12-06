/**
 * Which shell commands run tests, and where their output goes.
 *
 * Judged per segment of a compound command, so `cd x && pytest > log` is a
 * run and `tail -f pytest.log` is not: a segment whose program only reads or
 * prints is never one, whatever its arguments name.
 */

import { expandShellWord, shellWord, splitShell } from './shell'

const WRAPPERS = new Set(['env', 'sudo', 'time', 'nice', 'nohup', 'exec', 'command', 'caffeinate', 'stdbuf', 'rtk', 'npx', 'bunx'])
const REDUCERS = new Set(['head', 'sort', 'wc', 'uniq', 'cut'])

const RUNNER = new RegExp(
  '^(?:' +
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

export type TestCommand = {
  /** The segment that runs the tests. */
  segment: string
  /** The folder it runs in, after any `cd` before it. */
  dir: string
  /** The same command run again has the same key, wherever its output goes. */
  key: string
  /** Where its output is written, when the command sends it to a file. */
  path?: string
  /** An existing file is being appended to. */
  isAppend?: true
  /** The command has a log target whose path can't be determined statically. */
  logUnavailable?: true
  /** The first pipe stage that holds or reduces counts before the monitor sees them. */
  bufferedBy?: string
}

/** Joins and folds a path the way a shell would see it from `base`. */
export function resolvePath(base: string, rel: string, home?: string): string {
  return absolutePath(base, shellWord(rel), home)
}

function absolutePath(base: string, value: string, home?: string): string {
  let p = value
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

function invocation(words: readonly string[]): string[] {
  let i = 0
  while (i < words.length) {
    const word = shellWord(words[i]!)
    const name = word.split('/').at(-1) ?? word
    if (/^\w+=/.test(word)) i++
    else if (WRAPPERS.has(name)) {
      i++
      while (words[i]?.startsWith('-')) {
        const option = words[i++]!
        if (option === '--') break
        if (name === 'command' && /^-[vV]/.test(option)) return []
        if (((name === 'npx' || name === 'bunx') && (option === '-p' || option === '--package')) ||
            (name === 'sudo' && /^-(?:u|g|C|D|h|p|R|T|t|U)$/.test(option)) ||
            (name === 'env' && (option === '-u' || option === '--unset')) ||
            (name === 'nice' && (option === '-n' || option === '--adjustment')) ||
            (name === 'stdbuf' && /^-[ioe]$/.test(option))) i++
      }
      if (name === 'rtk' && words[i] && shellWord(words[i]!) === 'proxy') i++
    } else {
      const action = words[i + 1]
      if ((['uv', 'poetry', 'pipenv'].includes(name) && action === 'run') ||
          (['bundle', 'npm', 'pnpm', 'yarn'].includes(name) && action === 'exec') ||
          (['pnpm', 'yarn'].includes(name) && action === 'dlx')) {
        i += 2
        if (words[i] === '--') i++
      } else return [name, ...words.slice(i + 1).map(shellWord)]
    }
  }
  return []
}

function runner(args: readonly string[]): string | undefined {
  // Spaces inside one argument can't turn it into multiple shell words.
  return RUNNER.exec(args.map(word => word.replace(/\s/g, '\u0000')).join(' '))?.[0]
}

const ASSIGNMENT = /^([A-Za-z_]\w*)=/

function rememberAssignments(words: readonly string[], variables: Map<string, string>): void {
  const exported = words[0] === 'export'
  if (!exported && words.some(word => !ASSIGNMENT.test(word))) return
  for (const word of exported ? words.slice(1) : words) {
    const match = ASSIGNMENT.exec(word)
    const name = match?.[1]
    if (!match || !name) continue
    const value = expandShellWord(word.slice(match[0].length), variables, true)
    if (value === undefined) variables.delete(name)
    else variables.set(name, value)
  }
}

function logTarget(run: TestCommand, raw: string, variables: ReadonlyMap<string, string>, dir: string | undefined, home?: string) {
  const value = expandShellWord(raw, variables)
  if (!value || (!dir && !value.startsWith('/') && !(home && value.startsWith('~/')))) {
    run.logUnavailable = true
    return
  }
  const path = absolutePath(dir ?? '/', value, home)
  if (path !== '/dev/null') run.path = path
}

export function findTestCommand(command: string, cwd: string, home?: string): TestCommand | undefined {
  const segments = splitShell(command)
  const variables = new Map<string, string>()
  if (home) variables.set('HOME', home)
  let dir: string | undefined = cwd
  for (const [i, segment] of segments.entries()) {
    if (!/^\|&?$/.test(segments[i - 1]?.separator ?? '') && !/^(?:\|&?|&)$/.test(segment.separator)) {
      rememberAssignments(segment.words, variables)
    }
    const argv = invocation(segment.words)
    const prog = argv[0]
    if (prog === 'cd') {
      const target = segment.words.at(-1)
      if (argv.length > 1 && target) {
        const value = expandShellWord(target, variables)
        dir = value && (dir || value.startsWith('/') || (home && value.startsWith('~/'))) ? absolutePath(dir ?? '/', value, home) : undefined
      }
      continue
    }
    if (!runner(argv)) continue
    const [program, action] = segment.words.map(shellWord)
    const words = program?.split('/').at(-1) === 'rtk' && action === 'proxy' ? segment.words.slice(2) : segment.words
    const found: TestCommand = { segment: segment.text, dir: dir ?? cwd, key: `${dir ?? cwd}|${words.join(' ')}` }
    const redirect = segment.redirects.findLast(({ op }) => /^(?:[1&])?(?:>>?|>\|)$/.test(op))
    if (redirect) {
      logTarget(found, redirect.target, variables, dir, home)
      if (found.path && redirect.op.endsWith('>>')) found.isAppend = true
    }
    for (let stage = i + 1; stage < segments.length && /^\|&?$/.test(segments[stage - 1]!.separator); stage++) {
      const pipe = segments[stage]!
      const [name, ...args] = invocation(pipe.words)
      if (name === 'tee' && !found.path && !redirect) {
        const file = pipe.words.slice(1).findLast(word => !shellWord(word).startsWith('-'))
        if (!file) continue
        logTarget(found, file, variables, dir, home)
        if (found.path && args.some(arg => arg === '-a' || arg === '--append')) found.isAppend = true
        break
      }
      if (!found.path && !found.bufferedBy && (REDUCERS.has(name ?? '') ||
          (name === 'tail' && !args.some(arg => /^--follow(?:=|$)|^-[^-]*[fF]/.test(arg))) ||
          (name && ['grep', 'egrep', 'fgrep', 'rg'].includes(name) &&
            args.some(arg => /^--(?:count(?:-matches)?|quiet|files-with-matches|max-count)(?:=|$)|^-[a-zA-Z]*[cqlm]/.test(arg))))) {
        found.bufferedBy = shorten(`| ${pipe.text}`, 80)
      }
    }
    return found
  }
  return undefined
}

/** A duration estimate can use another invocation of the same test selection. */
export function suiteKey(command: Pick<TestCommand, 'dir' | 'segment'>): string | undefined {
  const args = invocation(splitShell(command.segment)[0]?.words ?? [])
  const runnerName = runner(args)
  if (!runnerName) return undefined
  const name = /\bpy\.?test$/.test(runnerName) ? 'pytest' : runnerName.replace(/\s+run\s+/, ' ')
  const options = args.slice(runnerName.split(' ').length)
  const selection: string[] = []
  for (let i = 0; i < options.length; i++) {
    const option = options[i]!
    if (/^-(?:[qv]+|r[A-Za-z]+)$|^--(?:quiet|verbose|color=\w+)$/.test(option)) continue
    if (name === 'pytest') {
      if (option === '-p' && options[i + 1] === 'no:cacheprovider') { i++; continue }
      if (option === '-pno:cacheprovider' || option === '-p=no:cacheprovider') continue
      // The full suite can provide a rough duration when a few paths are excluded.
      if (/^--ignore(?:-glob)?=/.test(option)) continue
      if (/^--ignore(?:-glob)?$/.test(option)) { i++; continue }
    }
    selection.push(option.replace(/^\.\//, ''))
  }
  const dir = command.dir.replace(/\/\.claude\/worktrees\/[^/]+(?=\/|$)/, '')
  return JSON.stringify([dir, name, selection])
}

/** A command short enough for one line of the pane. */
export function shorten(command: string, max = 90): string {
  const one = command.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}
