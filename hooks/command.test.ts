import { expect, test } from 'claude-code/testing'

import { findTestCommand, resolvePath } from './command'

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
