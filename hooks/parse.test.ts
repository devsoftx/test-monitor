import { expect, test } from 'claude-code/testing'

import { parseLog } from './parse'

const log = (...lines: string[]) => `${lines.join('\n')}\n`

test('pytest -q while running: the last percent, and the line still being written counts', async () => {
  const text = [
    `${'.'.repeat(54)}FFF.FFF${'.'.repeat(11)} [  4%]`,
    `${'.'.repeat(72)} [  8%]`,
    '..s.....',
  ].join('\n')
  const p = parseLog(text)

  expect(p.framework).toBe('pytest')
  expect(p.fraction).toBe(0.08)
  expect(p.counts).toEqual({ passed: 145, failed: 6, skipped: 1, errored: 0 })
  expect(p.isDone).toBe(false)
})

test('pytest when done: its summary wins, with failures, errors and the exit code', async () => {
  const p = parseLog(
    log(
      '.....................F.s [100%]',
      '=================================== FAILURES ===================================',
      '___________ test_node_reads_config ___________',
      'E   assert 1 == 0',
      '=========================== short test summary info ============================',
      'FAILED tests/test_smoke.py::test_node_reads_config - assert 1 == 0',
      'ERROR tests/test_app_runner.py::test_starts - OSError',
      '1 failed, 21 passed, 1 skipped, 1 error in 12.34s',
      'exit=1',
    ),
  )

  expect(p.counts).toEqual({ passed: 21, failed: 1, skipped: 1, errored: 1 })
  expect(p.failures).toEqual([
    { name: 'tests/test_smoke.py::test_node_reads_config', message: 'assert 1 == 0' },
    { name: 'tests/test_app_runner.py::test_starts', message: 'OSError' },
  ])
  expect(p).toMatchObject({ isDone: true, isFailed: true, exitCode: 1, fraction: 1, duration: '12.34s' })
  expect(p.summary).toBe('1 failed, 21 passed, 1 skipped, 1 error')
})

test('pytest -v names each test as it finishes', async () => {
  const p = parseLog(
    log(
      'collected 3 items',
      'tests/test_calc.py::test_adds PASSED                                     [ 33%]',
      'tests/test_calc.py::test_subtracts FAILED                                [ 66%]',
    ),
  )

  expect(p).toMatchObject({ total: 3, fraction: 0.66, current: 'tests/test_calc.py::test_subtracts' })
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 0, errored: 0 })
})

test('unittest, verbose', async () => {
  const p = parseLog(
    log(
      'test_adds (tests.test_calc.CalcTest.test_adds) ... ok',
      "test_later (tests.test_calc.CalcTest.test_later) ... skipped 'not ready'",
      'test_subtracts (tests.test_calc.CalcTest.test_subtracts) ... FAIL',
      '',
      '======================================================================',
      'FAIL: test_subtracts (tests.test_calc.CalcTest.test_subtracts)',
      '----------------------------------------------------------------------',
      'AssertionError: 1 != 2',
      '----------------------------------------------------------------------',
      'Ran 3 tests in 0.001s',
      '',
      'FAILED (failures=1, skipped=1)',
    ),
  )

  expect(p.framework).toBe('unittest')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 1, errored: 0 })
  expect(p.failures.map(f => f.name)).toEqual(['test_subtracts (tests.test_calc.CalcTest.test_subtracts)'])
  expect(p.isDone).toBe(true)
})

test('Jest', async () => {
  const p = parseLog(
    log(
      'PASS src/sum.test.js',
      '  ✓ adds 1 + 2 to equal 3 (3 ms)',
      'FAIL src/sub.test.js',
      '  ✕ subtracts (5 ms)',
      '  ○ skipped later',
      '',
      '  ● calc › subtracts',
      '',
      '    expect(received).toBe(expected)',
      '',
      'Test Suites: 1 failed, 1 passed, 2 total',
      'Tests:       1 failed, 1 skipped, 1 passed, 3 total',
      'Snapshots:   0 total',
      'Time:        1.234 s',
      'Ran all test suites.',
    ),
  )

  expect(p.framework).toBe('jest')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 1, errored: 0 })
  expect(p.failures.map(f => f.name)).toEqual(['calc › subtracts'])
  expect(p).toMatchObject({ total: 3, isDone: true, duration: '1.234 s', suites: { passed: 1, failed: 1, total: 2 } })
})

test('Vitest', async () => {
  const p = parseLog(
    log(
      ' RUN  v1.6.0 /repo',
      '',
      ' ✓ src/sum.test.ts (2 tests) 3ms',
      ' ❯ src/sub.test.ts (3 tests | 1 failed | 1 skipped) 5ms',
      '   × subtracts 2ms',
      '',
      ' FAIL  src/sub.test.ts > calc > subtracts',
      'AssertionError: expected 1 to be 2',
      '',
      ' Test Files  1 failed | 1 passed (2)',
      '      Tests  1 failed | 3 passed | 1 skipped (5)',
      '   Start at  10:00:00',
      '   Duration  412ms',
    ),
  )

  expect(p.framework).toBe('vitest')
  expect(p.counts).toEqual({ passed: 3, failed: 1, skipped: 1, errored: 0 })
  expect(p.failures.map(f => f.name)).toEqual(['src/sub.test.ts > calc > subtracts'])
  expect(p).toMatchObject({ total: 5, isDone: true, duration: '412ms' })
})

test('Mocha', async () => {
  const p = parseLog(
    log(
      '',
      '  calc',
      '    ✔ adds',
      '    1) subtracts',
      '    - later',
      '',
      '  1 passing (8ms)',
      '  1 pending',
      '  1 failing',
      '',
      '  1) calc',
      '       subtracts:',
      '     AssertionError: expected 1 to equal 2',
    ),
  )

  expect(p.framework).toBe('mocha')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 1, errored: 0 })
  expect(p.failures.map(f => f.name)).toEqual(['subtracts'])
})

test('node:test', async () => {
  const p = parseLog(
    log(
      '▶ calc',
      '  ✔ adds (0.5ms)',
      '  ✖ subtracts (1.2ms)',
      '  ﹣ later (0.1ms) # SKIP',
      'ℹ tests 3',
      'ℹ pass 1',
      'ℹ fail 1',
      'ℹ cancelled 0',
      'ℹ skipped 1',
      'ℹ duration_ms 45.6',
      '',
      '✖ failing tests:',
      '',
      '✖ subtracts (1.2ms)',
    ),
  )

  expect(p.framework).toBe('node-test')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 1, errored: 0 })
  expect(p).toMatchObject({ total: 3, isDone: true })
})

test('TAP', async () => {
  const p = parseLog(
    log(
      'TAP version 13',
      '1..3',
      'ok 1 - adds',
      'not ok 2 - subtracts',
      '  ---',
      "  message: 'expected 2'",
      '  ...',
      'ok 3 - later # SKIP not ready',
    ),
  )

  expect(p.framework).toBe('tap')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 1, errored: 0 })
  expect(p.fraction).toBe(1)
  expect(p.failures.map(f => f.name)).toEqual(['subtracts'])
})

test('go test -v, with packages', async () => {
  const p = parseLog(
    log(
      '=== RUN   TestAdd',
      '--- PASS: TestAdd (0.00s)',
      '=== RUN   TestSub',
      '    calc_test.go:12: got 1, want 2',
      '--- FAIL: TestSub (0.00s)',
      '=== RUN   TestLater',
      '--- SKIP: TestLater (0.00s)',
      'FAIL',
      'FAIL\texample.com/calc\t0.004s',
      'ok  \texample.com/util\t0.002s',
    ),
  )

  expect(p.framework).toBe('go')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 1, errored: 0 })
  expect(p.suites).toEqual({ passed: 1, failed: 1 })
  expect(p.failures.map(f => f.name)).toEqual(['TestSub'])
})

test('go test -json', async () => {
  const p = parseLog(
    log(
      '{"Action":"run","Package":"x","Test":"TestAdd"}',
      '{"Action":"pass","Package":"x","Test":"TestAdd","Elapsed":0}',
      '{"Action":"fail","Package":"x","Test":"TestSub","Elapsed":0}',
      '{"Action":"fail","Package":"x","Elapsed":0.01}',
    ),
  )

  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 0, errored: 0 })
  expect(p.suites).toEqual({ passed: 0, failed: 1 })
})

test('cargo test', async () => {
  const p = parseLog(
    log(
      'running 3 tests',
      'test tests::adds ... ok',
      'test tests::subtracts ... FAILED',
      'test tests::later ... ignored',
      '',
      'failures:',
      '',
      '---- tests::subtracts stdout ----',
      "thread 'tests::subtracts' panicked at src/lib.rs:12:9:",
      '',
      'test result: FAILED. 1 passed; 1 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.00s',
      '',
      'error: test failed, to rerun pass `--lib`',
    ),
  )

  expect(p.framework).toBe('cargo')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 1, errored: 0 })
  expect(p).toMatchObject({ total: 3, isDone: true, isFailed: true })
})

test('Maven Surefire', async () => {
  const p = parseLog(
    log(
      '[INFO] -------------------------------------------------------',
      '[INFO]  T E S T S',
      '[INFO] -------------------------------------------------------',
      '[INFO] Running com.example.CalcTest',
      '[ERROR] Tests run: 3, Failures: 1, Errors: 0, Skipped: 1, Time elapsed: 0.05 s <<< FAILURE! -- in com.example.CalcTest',
      '[ERROR] com.example.CalcTest.subtracts -- Time elapsed: 0.01 s <<< FAILURE!',
      '[INFO] Running com.example.UtilTest',
      '[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.01 s -- in com.example.UtilTest',
      '[INFO] ',
      '[INFO] Results:',
      '[ERROR] Failures: ',
      '[ERROR]   CalcTest.subtracts:12 expected: <1> but was: <2>',
      '[ERROR] Tests run: 5, Failures: 1, Errors: 0, Skipped: 1',
      '[INFO] BUILD FAILURE',
      '[INFO] Total time:  2.345 s',
    ),
  )

  expect(p.framework).toBe('maven')
  expect(p.counts).toEqual({ passed: 3, failed: 1, skipped: 1, errored: 0 })
  expect(p.failures).toEqual([
    { name: 'com.example.CalcTest.subtracts', where: 'line 12', message: 'expected: <1> but was: <2>' },
  ])
  expect(p).toMatchObject({ isDone: true, isFailed: true, duration: '2.345 s', suites: { passed: 1, failed: 1 } })
})

test('Gradle with test logging', async () => {
  const p = parseLog(
    log(
      '> Task :test',
      '',
      'CalcTest > adds() PASSED',
      '',
      'CalcTest > subtracts() FAILED',
      '    org.opentest4j.AssertionFailedError at CalcTest.kt:12',
      '',
      'CalcTest > later() SKIPPED',
      '',
      '3 tests completed, 1 failed, 1 skipped',
      '',
      '> Task :test FAILED',
      '',
      'BUILD FAILED in 3s',
    ),
  )

  expect(p.framework).toBe('gradle')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 1, errored: 0 })
  expect(p.failures.map(f => f.name)).toEqual(['CalcTest > subtracts()'])
  expect(p).toMatchObject({ isDone: true, isFailed: true, duration: '3s' })
})

test('dotnet test', async () => {
  const p = parseLog(
    log(
      'Starting test execution, please wait...',
      '  Failed Calc.Tests.Subtracts [12 ms]',
      '  Error Message:',
      '   Assert.Equal() Failure',
      '  Skipped Calc.Tests.Later [1 ms]',
      '',
      'Failed!  - Failed:     1, Passed:     2, Skipped:     1, Total:     4, Duration: 52 ms - Calc.Tests.dll (net8.0)',
    ),
  )

  expect(p.framework).toBe('dotnet')
  expect(p.counts).toEqual({ passed: 2, failed: 1, skipped: 1, errored: 0 })
  expect(p).toMatchObject({ total: 4, fraction: 1, duration: '52 ms' })
  expect(p.failures.map(f => f.name)).toEqual(['Calc.Tests.Subtracts'])
})

test('RSpec', async () => {
  const p = parseLog(
    log(
      '..F*',
      '',
      'Failures:',
      '',
      '  1) Calc subtracts',
      '     Failure/Error: expect(1).to eq(2)',
      '',
      'Finished in 0.01234 seconds (files took 0.1 seconds to load)',
      '4 examples, 1 failure, 1 pending',
      '',
      'Failed examples:',
      '',
      'rspec ./spec/calc_spec.rb:12 # Calc subtracts',
    ),
  )

  expect(p.framework).toBe('rspec')
  expect(p.counts).toEqual({ passed: 2, failed: 1, skipped: 1, errored: 0 })
  expect(p.failures).toEqual([{ name: 'Calc subtracts', where: './spec/calc_spec.rb:12' }])
})

test('Minitest', async () => {
  const p = parseLog(
    log(
      'Run options: --seed 1234',
      '',
      '# Running:',
      '',
      '..FS',
      '',
      'Finished in 0.012s, 333.3 runs/s, 333.3 assertions/s.',
      '',
      '  1) Failure:',
      'CalcTest#test_subtracts [test/calc_test.rb:12]:',
      'Expected: 2',
      '',
      '4 runs, 3 assertions, 1 failures, 0 errors, 1 skips',
    ),
  )

  expect(p.framework).toBe('minitest')
  expect(p.counts).toEqual({ passed: 2, failed: 1, skipped: 1, errored: 0 })
  expect(p.failures).toEqual([{ name: 'CalcTest#test_subtracts', where: 'test/calc_test.rb:12' }])
})

test('PHPUnit', async () => {
  const p = parseLog(
    log(
      'PHPUnit 10.5.0 by Sebastian Bergmann and contributors.',
      '',
      '..F.S                                                               5 / 5 (100%)',
      '',
      'Time: 00:00.012, Memory: 8.00 MB',
      '',
      'There was 1 failure:',
      '',
      '1) Tests\\CalcTest::testSubtracts',
      'Failed asserting that 1 matches expected 2.',
      '',
      'FAILURES!',
      'Tests: 5, Assertions: 5, Failures: 1, Skipped: 1.',
    ),
  )

  expect(p.framework).toBe('phpunit')
  expect(p.counts).toEqual({ passed: 3, failed: 1, skipped: 1, errored: 0 })
  expect(p.failures.map(f => f.name)).toEqual(['Tests\\CalcTest::testSubtracts'])
})

test('Playwright, list reporter', async () => {
  const p = parseLog(
    log(
      'Running 3 tests using 2 workers',
      '',
      '  ✓  1 [chromium] › login.spec.ts:3:5 › logs in (1.2s)',
      '  ✘  2 [chromium] › login.spec.ts:10:5 › shows an error (3.4s)',
      '  -  3 [chromium] › login.spec.ts:20:5 › later',
      '',
      '  1) [chromium] › login.spec.ts:10:5 › shows an error ──────────────────────────',
      '',
      '    Error: expect(locator).toBeVisible() failed',
      '',
      '  1 failed',
      '    [chromium] › login.spec.ts:10:5 › shows an error ───────────────────────────',
      '  1 skipped',
      '  1 passed (5.1s)',
    ),
  )

  expect(p.framework).toBe('playwright')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 1, errored: 0 })
  expect(p.failures.map(f => f.name)).toEqual(['[chromium] › login.spec.ts:10:5 › shows an error'])
  expect(p).toMatchObject({ total: 3, isDone: true, duration: '5.1s' })
})

test('Playwright, line reporter, while running', async () => {
  const p = parseLog(log('Running 40 tests using 4 workers', '[12/40] [chromium] › cart.spec.ts:8:3 › adds an item'))

  expect(p.fraction).toBe(0.3)
  expect(p.current).toBe('cart.spec.ts:8:3 › adds an item')
})

test('Cypress', async () => {
  const p = parseLog(
    log(
      '  (Run Starting)',
      '  Running:  login.cy.ts                                                     (1 of 1)',
      '',
      '  Login',
      '    ✓ logs in (120ms)',
      '    1) shows an error',
      '    - later',
      '',
      '  1 passing (1s)',
      '  1 pending',
      '  1 failing',
      '',
      '  1) Login',
      '       shows an error:',
      '     AssertionError: Timed out',
      '',
      '  (Run Finished)',
      '    ✖  1 of 1 failed (100%)                     00:03        3        1        1        1        -',
    ),
  )

  expect(p.framework).toBe('cypress')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 1, errored: 0 })
  expect(p.failures.map(f => f.name)).toEqual(['shows an error'])
  expect(p).toMatchObject({ total: 3, isDone: true, summary: '1 of 1 failed (100%)' })
})

test('WebdriverIO', async () => {
  const p = parseLog(
    log(
      '"spec" Reporter:',
      '[chrome 120 mac os x #0-0] login',
      '[chrome 120 mac os x #0-0]    ✓ logs in',
      '[chrome 120 mac os x #0-0]    ✖ shows an error',
      '[chrome 120 mac os x #0-0] 1 passing (2s)',
      '[chrome 120 mac os x #0-0] 1 failing',
      '',
      'Spec Files:\t 0 passed, 1 failed, 1 total (100% completed) in 00:00:05',
    ),
  )

  expect(p.framework).toBe('wdio')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 0, errored: 0 })
  expect(p).toMatchObject({ isDone: true, duration: '00:00:05' })
})

test('XCTest from xcodebuild', async () => {
  const p = parseLog(
    log(
      "Test Suite 'All tests' started at 2026-12-05 10:00:00.000.",
      "Test Case '-[CalcTests.CalcTests testAdds]' started.",
      "Test Case '-[CalcTests.CalcTests testAdds]' passed (0.001 seconds).",
      "Test Case '-[CalcTests.CalcTests testSubtracts]' started.",
      '/repo/Tests/CalcTests.swift:12: error: -[CalcTests.CalcTests testSubtracts] : XCTAssertEqual failed: ("1") is not equal to ("2")',
      "Test Case '-[CalcTests.CalcTests testSubtracts]' failed (0.002 seconds).",
      "Test Suite 'All tests' failed at 2026-12-05 10:00:00.010.",
      '\t Executed 2 tests, with 1 failure (0 unexpected) in 0.003 (0.004) seconds',
      '** TEST FAILED **',
    ),
  )

  expect(p.framework).toBe('xctest')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 0, errored: 0 })
  expect(p.failures).toEqual([
    {
      name: 'CalcTests.CalcTests testSubtracts',
      where: '/repo/Tests/CalcTests.swift:12',
      message: 'XCTAssertEqual failed: ("1") is not equal to ("2")',
    },
  ])
  expect(p).toMatchObject({ isDone: true, isFailed: true })
})

test('GoogleTest', async () => {
  const p = parseLog(
    log(
      '[==========] Running 3 tests from 1 test suite.',
      '[ RUN      ] Calc.Adds',
      '[       OK ] Calc.Adds (0 ms)',
      '[ RUN      ] Calc.Subtracts',
      'calc_test.cc:12: Failure',
      '[  FAILED  ] Calc.Subtracts (0 ms)',
      '[ RUN      ] Calc.Later',
      '[  SKIPPED ] Calc.Later (0 ms)',
      '[==========] 3 tests from 1 test suite ran. (1 ms total)',
      '[  PASSED  ] 1 test.',
      '[  SKIPPED ] 1 test, listed below:',
      '[  SKIPPED ] Calc.Later',
      '[  FAILED  ] 1 test, listed below:',
      '[  FAILED  ] Calc.Subtracts',
    ),
  )

  expect(p.framework).toBe('gtest')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 1, errored: 0 })
  expect(p.failures.map(f => f.name)).toEqual(['Calc.Subtracts'])
  expect(p).toMatchObject({ total: 3, isDone: true })
})

test('Catch2', async () => {
  const p = parseLog(
    log(
      '/repo/test.cpp:12: FAILED:',
      '  REQUIRE( add(1, 1) == 3 )',
      '===============================================================================',
      'test cases: 2 | 1 passed | 1 failed',
      'assertions: 2 | 1 passed | 1 failed',
    ),
  )

  expect(p.framework).toBe('catch2')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 0, errored: 0 })
  expect(p.isDone).toBe(true)
})

test('CTest', async () => {
  const p = parseLog(
    log(
      'Test project /repo/build',
      '    Start 1: calc_adds',
      '1/3 Test #1: calc_adds ........................   Passed    0.01 sec',
      '    Start 2: calc_subtracts',
      '2/3 Test #2: calc_subtracts ...................***Failed    0.02 sec',
      '    Start 3: calc_later',
      '3/3 Test #3: calc_later .......................***Not Run (Disabled)   0.00 sec',
      '',
      '67% tests passed, 1 tests failed out of 3',
      '',
      'Total Test time (real) =   0.05 sec',
      '',
      'The following tests FAILED:',
      '\t  2 - calc_subtracts (Failed)',
    ),
  )

  expect(p.framework).toBe('ctest')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 1, errored: 0 })
  expect(p.failures).toEqual([{ name: 'calc_subtracts', message: 'Failed' }])
})

test('CTest while running counts by its own index', async () => {
  const p = parseLog(log('1/4 Test #1: calc_adds ........................   Passed    0.01 sec'))

  expect(p.fraction).toBe(0.25)
})

test('ExUnit', async () => {
  const p = parseLog(
    log(
      '..F*',
      '',
      '  1) test subtracts (CalcTest)',
      '     test/calc_test.exs:12',
      '     Assertion with == failed',
      '',
      'Finished in 0.05 seconds (0.03s async, 0.02s sync)',
      '4 tests, 1 failure, 1 skipped',
    ),
  )

  expect(p.framework).toBe('exunit')
  expect(p.counts).toEqual({ passed: 2, failed: 1, skipped: 1, errored: 0 })
  expect(p.failures).toEqual([{ name: 'CalcTest: subtracts', where: 'test/calc_test.exs:12' }])
})

test('dart test', async () => {
  const p = parseLog(
    log(
      '00:00 +0: loading test/calc_test.dart',
      '00:01 +1: test/calc_test.dart: adds',
      '00:01 +1 -1: test/calc_test.dart: subtracts [E]',
      '  Expected: <2>',
      '00:01 +1 ~1 -1: Some tests failed.',
    ),
  )

  expect(p.framework).toBe('dart')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 1, errored: 0 })
  expect(p.failures.map(f => f.name)).toEqual(['test/calc_test.dart: subtracts'])
  expect(p.isDone).toBe(true)
})

test('bun test', async () => {
  const p = parseLog(
    log(
      'bun test v1.1.0',
      '',
      'test/calc.test.ts:',
      '(pass) calc > adds [0.12ms]',
      '(fail) calc > subtracts [0.20ms]',
      '(skip) calc > later',
      '',
      ' 1 pass',
      ' 1 skip',
      ' 1 fail',
      ' 2 expect() calls',
      'Ran 3 tests across 1 files. [12.00ms]',
    ),
  )

  expect(p.framework).toBe('bun')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 1, errored: 0 })
  expect(p).toMatchObject({ total: 3, isDone: true, duration: '12.00ms' })
})

test('deno test', async () => {
  const p = parseLog(
    log(
      'running 3 tests from ./calc_test.ts',
      'adds ... ok (1ms)',
      'subtracts ... FAILED (2ms)',
      'later ... ignored (0ms)',
      '',
      ' ERRORS ',
      '',
      'subtracts => ./calc_test.ts:8:6',
      'error: AssertionError: Values are not equal.',
      '',
      'FAILED | 1 passed | 1 failed | 1 ignored (12ms)',
    ),
  )

  expect(p.framework).toBe('deno')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 1, errored: 0 })
  expect(p.failures).toEqual([{ name: 'subtracts', where: './calc_test.ts:8:6' }])
})

test('testthat', async () => {
  const p = parseLog(
    log(
      "── Failure ('test-calc.R:5:3'): subtracts ──────────────────────────────────────",
      'add(1, 1) not equal to 3.',
      '══ Results ═════════════════════════════════════════════════════════════════════',
      '[ FAIL 1 | WARN 0 | SKIP 1 | PASS 2 ]',
    ),
  )

  expect(p.framework).toBe('testthat')
  expect(p.counts).toEqual({ passed: 2, failed: 1, skipped: 1, errored: 0 })
  expect(p.failures).toEqual([{ name: 'subtracts', where: 'test-calc.R:5:3' }])
})

test('busted', async () => {
  const p = parseLog(log('●◼●◌', '2 successes / 1 failure / 0 errors / 1 pending : 0.01 seconds'))

  expect(p.framework).toBe('busted')
  expect(p.counts).toEqual({ passed: 2, failed: 1, skipped: 1, errored: 0 })
})

test('zig test', async () => {
  const p = parseLog(
    log('1/3 test.adds...OK', '2/3 test.subtracts...FAIL (TestExpectedEqual)', '3/3 test.later...SKIP', '1 passed; 1 skipped; 1 failed.'),
  )

  expect(p.framework).toBe('zig')
  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 1, errored: 0 })
  expect(p.failures).toEqual([{ name: 'subtracts', message: 'TestExpectedEqual' }])
})

test('Julia', async () => {
  const p = parseLog(log('Test Summary: | Pass  Fail  Total  Time', 'calc          |    2     1      3  0.5s'))

  expect(p.framework).toBe('julia')
  expect(p.counts).toEqual({ passed: 2, failed: 1, skipped: 0, errored: 0 })
  expect(p.duration).toBe('0.5s')
})

test('an unknown runner is read by its closing line', async () => {
  const p = parseLog(log('some-runner v1', 'Result: 12 passed, 2 failed'))

  expect(p.framework).toBe('generic')
  expect(p.counts).toEqual({ passed: 12, failed: 2, skipped: 0, errored: 0 })
})

test('the command names the runner before any output does', async () => {
  expect(parseLog('', 'npx vitest run').framework).toBe('vitest')
  expect(parseLog('', './gradlew :app:connectedDebugAndroidTest').framework).toBe('gradle')
  expect(parseLog('', 'xcodebuild test -scheme App').framework).toBe('xctest')
})

test('colour codes and redrawn lines are read as the text they show', async () => {
  const p = parseLog('\u001b[32m.\u001b[0m\u001b[31mF\u001b[0m [ 50%]\r\n')

  expect(p.counts).toEqual({ passed: 1, failed: 1, skipped: 0, errored: 0 })
  expect(p.fraction).toBe(0.5)
})

test('a run stopped by a signal reads as interrupted, not as failed by its tests', async () => {
  const p = parseLog(log(`${'.'.repeat(72)} [ 40%]`, 'exit=143'))

  expect(p).toMatchObject({ isDone: true, isInterrupted: true, exitCode: 143, fraction: 0.4 })
  expect(parseLog(log('3 passed in 0.1s', 'exit=0')).isInterrupted).toBe(false)
})

test('a pytest run stopped mid-line still counts the marks it printed', async () => {
  const p = parseLog(log('......FF.s', 'exit=143'), 'python -m pytest -q')

  expect(p.counts).toEqual({ passed: 7, failed: 2, skipped: 1, errored: 0 })
  expect(p.isInterrupted).toBe(true)
})

test('the tests a runner names as passing are kept by name, so a later run can clear a failure', async () => {
  const vitest = parseLog(
    log(' ✓ test/sbx.test.ts > sbx > carries the token 3ms', '   ✓ sbx > uses the stand-in 1ms', ' ✓ test/sbx.test.ts > sbx > carries the token 3ms'),
    'npx vitest run --reporter=verbose',
  )
  expect(vitest.passes).toEqual(['test/sbx.test.ts > sbx > carries the token', 'sbx > uses the stand-in'])
  expect(vitest.counts.passed).toBe(3)

  const pytest = parseLog(log('tests/test_a.py::test_x PASSED [ 50%]', 'tests/test_a.py::test_y FAILED [100%]'), 'pytest -v')
  expect(pytest.passes).toEqual(['tests/test_a.py::test_x'])

  const go = parseLog(log('=== RUN   TestA', '--- PASS: TestA (0.00s)', '=== RUN   TestB', '--- FAIL: TestB (0.00s)'), 'go test -v ./...')
  expect(go.passes).toEqual(['TestA'])

  // A runner that prints only counts names nothing.
  expect(parseLog(log('......F', ''), 'pytest -q').passes).toBe(undefined)
})

test("RTK's condensed Vitest and pytest summaries give the counts and the failing tests", async () => {
  const failing = parseLog(
    log('PASS (72) FAIL (2)', '', '1.  FAIL  test/sbx.test.ts > sbx > carries the token', '2.  FAIL  test/sbx.test.ts > sbx > uses the stand-in', '', 'Time: 1200ms'),
    'rtk vitest test/sbx.test.ts test/sandbox.test.ts',
  )
  expect(failing.counts).toEqual({ passed: 72, failed: 2, skipped: 0, errored: 0 })
  expect(failing.failures.map(f => f.name)).toEqual(['test/sbx.test.ts > sbx > carries the token', 'test/sbx.test.ts > sbx > uses the stand-in'])
  expect(failing.isFailed).toBe(true)
  expect(failing.isDone).toBe(true)
  expect(failing.duration).toBe('1200ms')

  const passing = parseLog(log('PASS (74) FAIL (0)', '', 'Time: 900ms'), 'rtk vitest')
  expect(passing.counts).toEqual({ passed: 74, failed: 0, skipped: 0, errored: 0 })
  expect(passing.isFailed).toBe(false)
  expect(passing.summary).toBe('74 passed')

  const pytest = parseLog(log('Pytest: 2 passed, 1 failed', '', 'Failures:', '1. [FAIL] tests/test_a.py::test_y', '     assert 1 == 2'), 'rtk pytest -q tests')
  expect(pytest.counts).toEqual({ passed: 2, failed: 1, skipped: 0, errored: 0 })
  expect(pytest.failures.map(f => f.name)).toEqual(['tests/test_a.py::test_y'])
  expect(pytest.isFailed).toBe(true)
  expect(parseLog(log('Pytest: 2 passed, 0 failed, 1 skipped', '', 'Failures:'), 'rtk pytest').counts).toEqual({ passed: 2, failed: 0, skipped: 1, errored: 0 })
})

test('output RTK cut short is marked truncated: its head is not the whole run', async () => {
  const p = parseLog(
    log(
      ' RUN  v3.2.4 /repo',
      '',
      ' ✓ test/sbx.test.ts > sbx > carries the token 1ms',
      ' ✓ test/sbx.test.ts > sbx > uses the stand-in 1ms',
      '',
      '[RTK:PASSTHROUGH] Output truncated (9699 chars → 2000 chars)',
      '[full output: rtk recall 5ffd1738580e]',
    ),
    'rtk vitest --reporter=verbose',
  )
  expect(p.isTruncated).toBe(true)
  expect(p.counts.passed).toBe(2)
  expect(p.isDone).toBe(false)
  expect(p.summary).toBe(undefined)
  expect(parseLog(log(' Test Files  2 passed (2)', '      Tests  74 passed (74)'), 'npx vitest run').isTruncated).toBe(undefined)
})

test('pytest xdist progress and empty selections are distinct results', async () => {
  const live = parseLog(log('collected 5 items / 2 deselected / 3 selected', '3 workers [3 items]',
    '[gw0] [ 33%] PASSED test_app.py::test_x', '[gw1] [ 67%] ERROR test_app.py::test_y',
    '[gw2] [100%] SKIPPED test_app.py::test_z'), 'pytest -n 3')
  expect(live).toMatchObject({ total: 3, fraction: 1, counts: { passed: 1, failed: 0, errored: 1, skipped: 1 } })
  expect(live.passes).toEqual(['test_app.py::test_x'])
  expect(parseLog('Pytest: no matching result', 'pytest').summary).toBe(undefined)
  expect(parseLog('no tests ran in 0.01s', 'pytest')).toMatchObject({ isDone: true, summary: 'no tests ran', duration: '0.01s' })
})

test('unittest and Jest report setup failures separately from passing tests', async () => {
  const python = parseLog(log('.FEs', 'ERROR: test_reads (test_app.App)', 'Ran 4 tests in 0.100s',
    'FAILED (failures=1, errors=1, skipped=1)'), 'python -m unittest')
  expect(python).toMatchObject({ isDone: true, counts: { passed: 1, failed: 1, errored: 1, skipped: 1 } })
  expect(python.failures.map(f => f.name)).toEqual(['test_reads (test_app.App)'])
  const js = parseLog(log('FAIL test/broken.test.js', '  ● Test suite failed to run', '  ○ skipped later',
    '  ✎ todo another case', 'Test Suites: 1 failed, 1 of 3 total'), 'jest')
  expect(js.suites).toMatchObject({ failed: 1, total: 3 })
  expect(js.counts).toMatchObject({ errored: 1, skipped: 2 })
  expect(js.failures[0]).toMatchObject({ name: 'test/broken.test.js', message: 'Test suite failed to run' })
})

test('TAP and Go cleanly classify skips, package errors and terminal failures', async () => {
  const tap = parseLog(log('1..3', 'ok 1', 'not ok 2 - flaky # TODO', 'not ok 3 - broken',
    '# tests 3', '# pass 1', '# fail 1', '# skipped 1', '# duration_ms 1234', 'Files=1, Tests=3, Result: FAIL', 'Result: FAIL'), 'prove')
  expect(tap).toMatchObject({ isDone: true, isFailed: true, total: 3, duration: '1.2s', counts: { passed: 1, failed: 1, skipped: 1 } })
  const go = parseLog(log('{"Action":"run",bad}', '{"Action":"skip","Test":"TestOptional"}', '{"Action":"fail","Package":"example/p"}',
    'PASS TestA (0.02s)', 'FAIL TestB (0.01s)', 'SKIP TestC (0.00s)', 'FAIL example/build [build failed]', 'DONE 5 tests, 1 failed, 2 skipped, 1 error in 0.03s'), 'gotestsum')
  expect(go).toMatchObject({ isDone: true, total: 5, counts: { passed: 1, failed: 1, errored: 1, skipped: 2 } })
  expect(go.failures).toContainEqual({ name: 'example/build', message: 'build failed' })
})

test('nextest, Gradle instrumentation and the new dotnet summary report errors and totals', async () => {
  const rust = parseLog(log('    Starting 3 tests across 1 binary', '        PASS [ 0.100s] suite::works',
    '     SIGSEGV [ 0.100s] suite::crashes', '     SKIP [ 0.100s] suite::disabled',
    '     Summary [ 0.200s] 3 tests run: 1 passed, 1 error, 1 skipped', 'error: test failed'), 'cargo nextest run')
  expect(rust).toMatchObject({ isDone: true, isFailed: true, total: 3, counts: { passed: 1, failed: 0, skipped: 1, errored: 1 } })
  const gradle = parseLog(log('Starting 4 tests on device', 'Tests on device failed: 2 of 4', 'BUILD FAILED'), './gradlew connectedAndroidTest')
  expect(gradle).toMatchObject({ isDone: true, isFailed: true, total: 4, counts: { passed: 2, failed: 2 } })
  const dotnet = parseLog(log('Total tests: 3', '  Passed: 1', '  Failed: 1', '  Skipped: 1',
    'Test Run Failed.', 'Test summary: total: 3, failed: 1, succeeded: 1, skipped: 1, duration: 1s'), 'dotnet test')
  expect(dotnet).toMatchObject({ isDone: true, isFailed: true, total: 3, duration: '1s', counts: { passed: 1, failed: 1, skipped: 1 } })
})

test('PHP and browser runner variants report named failures and partial counts', async () => {
  expect(parseLog('OK (3 tests, 7 assertions)', 'phpunit')).toMatchObject({ isDone: true, total: 3, counts: { passed: 3 } })
  const pest = parseLog(log('  ✓ works 1ms', '  FAILED  Example > breaks', '  Tests: 1 passed, 1 failed (3 assertions)', '  Duration: 2s'), 'pest')
  expect(pest).toMatchObject({ isDone: true, counts: { passed: 1, failed: 1 }, failures: [{ name: 'Example > breaks' }] })
  const playwright = parseLog(log('Running 4 tests using 1 worker', '[1/4] [chromium] › suite.spec.ts › start', '·F°',
    '  ✓ 4 suite.spec.ts › done (10ms)', '    [chromium] › suite.spec.ts › broken ───'), 'playwright test')
  expect(playwright).toMatchObject({ total: 4, current: 'suite.spec.ts › done', counts: { passed: 2, failed: 1, skipped: 1 } })
  const wdio = parseLog(log('[0-0] 3 passing (1s)', '[0-0] 1 failing', '[0-0] 2 pending', 'Spec Files: 1 failed, 1 total (100% completed) in 1s'), 'wdio')
  expect(wdio).toMatchObject({ isDone: true, counts: { passed: 3, failed: 1, skipped: 2 } })
})

test('native runner output includes Swift issues and C++ file locations', async () => {
  const swift = parseLog(log('✘ Test writes recorded an issue at AppTests.swift:6: Permission denied',
    '✔ Test reads passed after 0.1 seconds', '✘ Test writes failed after 0.1 seconds',
    '✘ Test run with 2 tests failed after 0.2 seconds'), 'swift test')
  expect(swift).toMatchObject({ isDone: true, isFailed: true, total: 2, duration: '0.2s' })
  expect(swift.failures[0]?.name).toBe('writes')
  const catch2 = parseLog(log('app.cpp:13: FAILED:', 'test cases: 2 | 1 passed | 1 failed'), undefined, 'catch2')
  expect(catch2.failures).toEqual([{ name: 'app.cpp:13', where: 'app.cpp:13' }])
  expect(parseLog('All tests passed (2 assertions in 1 test case)', undefined, 'catch2').counts.passed).toBe(1)
})

test('Cypress spec boxes report totals even before their final table', async () => {
  const p = parseLog(log('Running: login.cy.ts (1 of 2)', '│ Passing: 2 │', '│ Failing: 1 │', '│ Pending: 1 │',
    'Running: profile.cy.ts (2 of 2)', '│ Passing: 3 │', '│ Failing: 0 │', '│ Skipped: 1 │'), 'cypress run')
  expect(p).toMatchObject({ counts: { passed: 5, failed: 1, skipped: 2 }, suites: { passed: 1, failed: 1, total: 2 } })
})

test('Lua failures and Zig success-only summaries report the runner’s results', async () => {
  const lua = parseLog(log('Failure → app_spec.lua @ 7', '0 successes / 1 failure / 0 errors / 0 pending'), 'busted')
  expect(lua.failures).toEqual([{ name: 'app_spec.lua:7', where: 'app_spec.lua:7' }])
  expect(parseLog('All 3 tests passed.', 'zig test')).toMatchObject({ isDone: true, counts: { passed: 3 } })
  expect(parseLog('3/5 tests passed; 1 skipped; 1 failed', 'zig test')).toMatchObject({ isDone: true, total: 5, counts: { passed: 3, skipped: 1, failed: 1 } })
})

test('Julia classifies Error and Broken columns and ignores a row without a header', async () => {
  const result = parseLog(log('stray | 1 2 3 4', 'Test Summary: | Pass Fail Error Broken Total Time', 'cases | 2 1 1 3 7 0.7s'), undefined, 'julia')
  expect(result).toMatchObject({ isDone: true, summary: 'cases', counts: { passed: 2, failed: 1, skipped: 3, errored: 1 } })
})

test('a large failing suite caps named failures while retaining its reported count', async () => {
  const logs = Array.from({ length: 525 }, (_, i) => `FAILED tests/test_codes.py::test_result[${i}]`)
  const result = parseLog(log(...logs, '525 failed in 1.00s'), 'pytest')
  expect(result.counts.failed).toBe(525)
  expect(result.failures).toHaveLength(500)
})
