import { expect, test } from 'claude-code/testing'

import { findTestCommand, resolvePath, shorten, suiteKey } from './command'
import { expandShellWord, shellWord, splitShell } from './shell'

test('a redirected run is followed through its log, wherever the command cd-ed', async () => {
  expect(
    findTestCommand('.venv/bin/python -m pytest -q > /tmp/log 2>&1; echo "exit=$?" >> /tmp/log', '/repo'),
  ).toEqual({
    segment: '.venv/bin/python -m pytest -q > /tmp/log 2>&1',
    dir: '/repo',
    key: '/repo|.venv/bin/python -m pytest -q',
    path: '/tmp/log',
  })
  expect(findTestCommand('cd sub && npm test -- --watch=false | tee out/test.log', '/repo')?.path).toBe(
    '/repo/sub/out/test.log',
  )
  expect(findTestCommand('npx playwright test --reporter=line > ../e2e.log 2>&1', '/repo/web')?.path).toBe(
    '/repo/e2e.log',
  )
})

test('runners of every kind count; output sent nowhere leaves no path', async () => {
  for (const command of [
    'go test ./... -v',
    'cargo +nightly nextest run',
    './gradlew :app:connectedDebugAndroidTest',
    'mvn -q verify',
    'dotnet test --logger "console;verbosity=normal"',
    'xcodebuild test -scheme App -destination "platform=iOS Simulator,name=iPhone 15"',
    'bundle exec rspec spec/calc_spec.rb',
    'vendor/bin/phpunit',
    'mix test',
    'flutter test',
    'ctest --output-on-failure',
    'uv run pytest -x',
    'pnpm run test:e2e',
    'make test',
    'node --test',
  ]) {
    expect({ command, isRun: findTestCommand(command, '/repo') !== undefined }).toEqual({ command, isRun: true })
  }
  expect(findTestCommand('pytest -q >/dev/null', '/repo')?.path).toBe(undefined)
})

test('reading, searching or naming a test log is no run', async () => {
  for (const command of [
    'tail -f pytest-main.log',
    'grep -n FAILED pytest.log',
    'git log --oneline -- tests/test_pytest.py',
    'ls -la && make lint',
    'python scripts/build.py',
    'cat jest.config.js',
  ]) {
    expect({ command, found: findTestCommand(command, '/repo') }).toEqual({ command, found: undefined })
  }
})

test('only unquoted shell operators can separate a test command', async () => {
  for (const command of [
    'grep -n -i -E "test|pytest|lint|ruff" AGENTS.md | head -80; ls',
    'grep "a|pytest" AGENTS.md',
    'echo "== pytest"',
    'git commit -m "fix pytest | jest"',
    'echo one\\|pytest\\|two',
    "echo 'one; pytest\nvitest'",
    'echo "$(printf "%s" "x|pytest|y")"',
    'echo `printf "%s" "x|pytest|y"`',
  ]) expect(findTestCommand(command, '/repo')).toBe(undefined)
  const run = findTestCommand('cd "suite | integration" && pytest > "test | progress.log"', '/repo')
  expect(run?.path).toBe('/repo/suite | integration/test | progress.log')
  expect(findTestCommand('cd x && pytest > log', '/repo')?.path).toBe('/repo/x/log')
})

test('reducing pipes identify their stage without treating a file descriptor as a log', async () => {
  for (const pipe of ['tail -60', 'head -20', 'sort', 'wc -l', 'grep -ic failed', 'uniq']) {
    const run = findTestCommand(`pytest -q 2>&1 | ${pipe}; echo done`, '/repo')
    expect(run?.bufferedBy).toBe(`| ${pipe}`)
    expect(run?.path).toBe(undefined)
  }
  expect(findTestCommand('pytest 2>&1 | tail -f', '/repo')?.bufferedBy).toBe(undefined)
  expect(findTestCommand('pytest 2>&1 | tee "live | test.log" | tail -20', '/repo')?.path).toBe('/repo/live | test.log')
  expect(findTestCommand('pytest 2>&1 | tail -20 | tee log', '/repo')?.bufferedBy).toBe('| tail -20')
  expect(findTestCommand('pytest 2>&1 >log', '/repo')?.path).toBe('/repo/log')
})

test('redirections and tee resolve earlier literal assignments only', async () => {
  const command = 'L=/private/tmp/scratchpad/e2e.log; npm run build > $L 2>&1 && npx playwright test >> $L 2>&1; echo "exit=$?" >> $L'
  const run = findTestCommand(command, '/repo/compass-desktop')
  expect(run?.path).toBe('/private/tmp/scratchpad/e2e.log')
  expect(run?.isAppend).toBe(true)
  expect(findTestCommand('export LOG=out.txt; pytest > "$LOG"', '/repo')?.path).toBe('/repo/out.txt')
  expect(findTestCommand('export LOG="a b.log"; pytest | tee -a "${LOG}"', '/repo')?.path).toBe('/repo/a b.log')
  expect(findTestCommand("LOG='first.log'; LOG=other.log echo hi; pytest > $LOG", '/repo')?.path).toBe('/repo/first.log')
  for (const command of ['pytest > ${OUT:-x.log}', 'pytest > $(mktemp)', 'pytest > logs/*.txt', 'pytest | tee "$UNKNOWN"']) {
    const run = findTestCommand(command, '/repo')
    expect(run?.path).toBe(undefined)
    expect(run?.logUnavailable).toBe(true)
  }
})

test('paths fold like a shell folds them', async () => {
  expect(resolvePath('/repo/a', '../b/./c.log')).toBe('/repo/b/c.log')
  expect(resolvePath('/repo', '~/x.log', '/Users/me')).toBe('/Users/me/x.log')
  expect(resolvePath('/repo', '"/tmp/my log"')).toBe('/tmp/my log')
})

test('one command run again has one key, wherever it writes its log', async () => {
  const a = findTestCommand('cd /repo && .venv/bin/python -m pytest -q > /tmp/a.log 2>&1', '/x')
  const b = findTestCommand('cd /repo && .venv/bin/python -m pytest -q >> "/tmp/b.log" 2>&1; echo "exit=$?" >> /tmp/b.log', '/y')
  expect(a?.key).toBe(b?.key)
  expect(findTestCommand('cd /repo && .venv/bin/python -m pytest -q tests/x.py', '/x')?.key).not.toBe(a?.key)
})

test('RTK proxy keeps the test command identity', async () => {
  const command = 'npx vitest run test/sbx.test.ts'
  const run = findTestCommand(command, '/repo')
  expect(run?.key).toBe('/repo|npx vitest run test/sbx.test.ts')
  expect(findTestCommand(`rtk proxy ${command} 2>&1 | head -40`, '/repo')?.key).toBe(run?.key)
})

test('wrapper options consume their values before looking for a runner', async () => {
  for (const raw of [
    'sudo -u runner env --unset CACHE nice -n 2 stdbuf -o L npx --package vitest -- vitest run',
    'bunx -p vitest vitest run', 'uv run -- pytest', 'npm exec -- jest', 'pnpm dlx vitest run',
  ]) {
    expect(findTestCommand(raw, '/repo')?.segment).toBe(raw)
  }
  expect(findTestCommand('command -v pytest', '/repo')).toBe(undefined)
  expect(findTestCommand('command -V jest', '/repo')).toBe(undefined)
  expect(findTestCommand('echo "pytest -q"', '/repo')).toBe(undefined)
  expect(findTestCommand('pytest | tee', '/repo')?.path).toBe(undefined)
  expect(findTestCommand('pytest | tail -f', '/repo')?.bufferedBy).toBe(undefined)
  expect(findTestCommand('pytest | rg --count-matches passing', '/repo')?.bufferedBy).toBe('| rg --count-matches passing')
})

test('shell escapes, comments and substitutions stay within their words', async () => {
  const string = 'echo $(echo (one)) "two\\\" words" # follows to new line\npytest \\' + '\n' + ' -q |& tee here.log'
  expect(splitShell(string).map(s => [s.words[0], s.separator])).toEqual([['echo', '\n'], ['pytest', '|&'], ['tee', '']])
  expect(splitShell('echo yes # skip the rest').map(s => s.words)).toEqual([['echo', 'yes']])
  expect(splitShell(';; echo x && ;').map(s => s.words)).toEqual([['echo', 'x']])
  expect(shellWord('"hi\\\" world"')).toBe('hi" world')
  expect(shellWord('one\\' + '\n' + 'two')).toBe('onetwo')
  expect(expandShellWord('$NAME', new Map([['NAME', 'has space']]))).toBe(undefined)
  expect(expandShellWord('"$NAME"', new Map([['NAME', 'has space']]))).toBe('has space')
  expect(expandShellWord('x?', new Map())).toBe(undefined)
  expect(expandShellWord('"open', new Map())).toBe(undefined)
  expect(splitShell('echo "unclosed | pytest').map(s => s.words)).toEqual([['echo', '"unclosed | pytest']])
})

test('unknown changes of directory do not produce invented relative log paths', async () => {
  expect(resolvePath('/repo', '~/log')).toBe('~/log')
  expect(resolvePath('/repo', '~/../logs', '/home/me')).toBe('/home/logs')
  expect(findTestCommand('cd "$UNKNOWN"; pytest > local.log', '/repo')?.logUnavailable).toBe(true)
  expect(findTestCommand('cd "$UNKNOWN"; cd /known; pytest > local.log', '/repo')?.path).toBe('/known/local.log')
  expect(findTestCommand('cd "$UNKNOWN"; pytest > ~/test.log', '/repo', '/home/me')?.path).toBe('/home/me/test.log')
  expect(findTestCommand('export -n LOG=before; export LOG=$(mktemp); pytest > "$LOG"', '/repo')?.logUnavailable).toBe(true)
})

test('history keys ignore display options but retain actual test selection', async () => {
  const full = suiteKey({ dir: '/repo', segment: 'pytest ./tests --ignore=one --ignore-glob two -pno:cacheprovider --color=yes' })
  expect(full).toBe(suiteKey({ dir: '/repo/.claude/worktrees/topic', segment: 'pytest tests -p=no:cacheprovider -q' }))
  expect(full).not.toBe(suiteKey({ dir: '/repo', segment: 'pytest other' }))
  expect(suiteKey({ dir: '/repo', segment: 'echo ready' })).toBe(undefined)
  expect(shorten('a   b\ncccc', 5)).toBe('a b …')
})
