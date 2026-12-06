# Test Monitor

A **Test Monitor** pane for watching the tests your AI agents run, live, while they work.

When Claude runs a test command through Bash, the run appears in the pane
without any setup. That includes `pytest`, `npm test`, `go test`, `./gradlew test`
and `xcodebuild test`. If the output goes to a file (`> log`, `| tee log`, or a
background task), the pane follows that file as it grows. Otherwise it reads
the output when the command ends.

The pane shows:

- a ring and a bar for how far the run has got
- passed, failed, error and skipped counts, plus files, packages or classes when
  the runner reports them
- tests per second and an estimate of the time left
- the test running now
- the failing tests, with where and why when the runner prints them

Each failing test has a checkbox, both in the overview's **Failing now** list
(the failures of the latest run of each command) and in a run's detail. The
action buttons work on the ticked tests, or on all of them when none is ticked:

- **Fix in new session** writes a request into the message box asking Claude to
  start a new session to fix those tests, with each test's command, repository
  and branch. Press Enter to send it: the app starts a session only on your own
  words, so a request the mod sent itself would only come back as a card to
  click. A failed run in the runs list, and the band, have the same button.
- **Fix here** writes a prompt asking the current session to fix them; it is not
  sent until you send it.
- **Copy** puts the list on the clipboard.


## Install

At the prompt of a Claude Code terminal session:

```
/plugin install test-monitor --marketplace devsoftx/test-monitor
```

Answer `y` to add the marketplace, then pick a scope (user scope loads it in
every session). From a shell:

```bash
claude plugin install test-monitor --marketplace devsoftx/test-monitor
```

In the Claude desktop app, where `/plugin` does not run: click **+** next to the
prompt box, then **Plugins**, **Add marketplace** with `devsoftx/test-monitor`,
then **Add plugin**. A mod installed from a terminal at the user scope also loads
in the desktop app's Code tab.

## Runners it reads

| Language | Runners |
| --- | --- |
| Python | pytest, unittest |
| JavaScript and TypeScript | Jest, Vitest, Mocha, node:test, Bun, Deno |
| End-to-end and UI | Playwright, Cypress, WebdriverIO, XCTest (including XCUITest), Android instrumented tests through Gradle |
| Go | `go test`, including `-json` and gotestsum |
| Rust | `cargo test`, nextest |
| JVM | Maven Surefire and Failsafe, Gradle |
| .NET | `dotnet test` |
| Ruby | RSpec, Minitest |
| PHP | PHPUnit, Pest |
| C and C++ | GoogleTest, Catch2, CTest |
| Swift | XCTest, Swift Testing |
| Other | Elixir (ExUnit), Dart and Flutter, R (testthat), Lua (busted), Zig, Julia, and any TAP producer |

For any other runner, the pane reads its closing line when it looks like
`12 passed, 2 failed`.

## Commands

- `/test-monitor` opens the pane.
- `/test-monitor path/to/log` follows a log you started yourself.
- `/test-monitor clear` removes the finished runs.

## Without opening the pane

- **The band above the message box** shows the run going on now: its status,
  percentage, passed ✓, failed ✕ and skipped ↷ counts, the time taken and the
  time left, and a progress bar. **Open** shows the run in the pane. A run that
  failed or was stopped stays in the band for ten minutes, with **Fix in new
  session** for its failing tests. **Hide** removes the band until the next run.
- **The status line**, left of the model's name under the message box, sums
  the run up in symbols, as it is plain text with the app's own `test-monitor`
  label before it: `pytest · ■■■■■■□□□□ 64% · ✕ 6 · ⏱ 10:31 · ~6 min left` while
  it runs, `pytest · ✓ 1,711 passed · ✕ 6 failed · ↷ 56 skipped · ⏱ 0:16:56`
  once it is done. Before the runner prints its own progress, the bar estimates
  it from what the same command counted last time, marked `~`.
- A toast says when a run ends, and a run longer than a minute also sends a
  desktop notification.

## Development

The mod is one hooks module (`hooks/register.tsx`) with pure helpers beside it:
`parse.ts` reads each runner's output, `command.ts` tells test commands apart
from the rest, `charts.ts` and `icons.ts` draw the SVGs, `runs.ts` and `fix.ts`
hold a run's life and the fix prompts. Its state contract is `types/index.d.ts`.

```bash
claude plugin validate .   # reads the manifest, the marketplace file and the module, and type-checks it
claude plugin test .       # runs the tests in hooks/*.test.ts(x)
claude --plugin-dir .      # a session with the mod loaded from this folder
```

## License

MIT, see [LICENSE](LICENSE).
