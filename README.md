# Test Monitor

A **Test Monitor** pane for watching the tests your AI agents run, live, while they work.

When Claude runs a test command through Bash, the run appears in the pane
without any setup. That includes `pytest`, `npm test`, `go test`, `./gradlew test`
and `xcodebuild test`. If the output goes to a file (`> log`, `| tee log`, or a
background task), the pane follows that file as it grows. A foreground run
without a log shows **Test command running** and its elapsed time. Counts
appear when the command finishes.

When a pipe such as `| tail -20` holds back test output, the monitor names the
pipe and explains when counts arrive. It can show a `~` elapsed-time estimate
from an earlier completed run of the same test selection. A quiet log shows
**Watching test log** with **No output yet** until output arrives or the run ends.

Redirects can use shell variables assigned earlier in the command. If the
monitor can't resolve the redirect, it looks for counts in the shell's own
capture. A completed run with a missing or empty log and no captured test
result shows **Output not found**.

Claude Code and Codex check up to four logs concurrently. Each run keeps
its own counts. For append redirects (`>>` and `tee -a`), the monitor skips
existing output. Use a separate log per concurrent command so their output
doesn't interleave.

When the output identifies a phase, the monitor shows **Installing dependencies**,
**Building**, **Discovering tests**, **Running tests**, or **Generating reports**.
A command line alone can't confirm which step is running. Claude lists other
active commands in the same session under the live chart. In Codex, select
a running row to switch the live chart between sessions or workspaces.

A successful shell exit with no conclusive test results shows **Incomplete**.
Incomplete, interrupted and truncated runs cannot verify fixes or supply
estimates. Claude waits for a tracked background task's completion even if
a passing summary appears early. If the completion never arrives, the monitor
eventually marks the result incomplete after a period of inactivity.

The pane shows:

- a ring and a bar for how far the run has got
- passed, failed, error and skipped counts, plus files, packages or classes when
  the runner reports them
- tests per second and an estimate of the time left
- the test running now
- the failing tests, with where and why when the runner prints them

Each failing test has a checkbox in the overview's **Failing now** list and in
a run's detail. A passing rerun clears failures from the same test command,
even if the surrounding shell commands or output destination changed. A later
run in the same folder with the same runner can also clear individual tests
that it reports as passed by name. File-qualified pytest and Vitest results
can match from different folders in the same worktree. Empty or truncated
output leaves earlier failures in place. The action buttons work on the
ticked tests, or on all of them when none is ticked:

- **Fix in new session** writes a request into the message box asking Claude to
  start a new session to fix those tests, with each test's command, repository
  and branch. Press Enter to send it. When the new session accepts the brief
  with its Test Monitor handoff reference, the selected failures move to
  **Archived failures**. Drafts and briefs submitted in the original session
  leave the failures active. The new session needs Test Monitor enabled.
- **Fix here** writes a prompt asking the current session to fix them; it is not
  sent until you send it.
- **Copy** puts the list on the clipboard.
- **Archive** hides the selected failures from **Failing now** and its fix
  actions. **Archive all** hides every failure in the list. The original run
  stays in history. Open **Archived failures** to restore a failure. A later
  run that reports the same test as failing appears in **Failing now** again.

A rerun in the same worktree automatically moves each verified fix from
**Failing now** to **Archived failures**, where it is labeled **Fixed**. When
a rerun fixes one test and reports another failure, the monitor archives the
fix and leaves the other failure active. A test that fails again gets a new
active entry.


## Sessions, history and alerts

Claude Desktop uses the native pane and charts. The CLI inherits terminal colors.
VS Code uses a compact layout with theme colors and stacked cards in narrow panes.
The Codex dashboard follows the browser's color scheme and offers **System**,
**Light** and **Dark**. A launch from the VS Code integrated terminal uses denser
controls. An external browser cannot read an editor's private theme. Use
`node codex/main.ts status` for a plain terminal summary, or add `--all` to
include other worktrees.

- Claude sessions using the same plugin store publish live snapshots every six
  seconds. Other sessions remove them after 30 seconds without an update.
  **This session** hides remote runs. Use **24 hours** or **7 days** to include them.
  Codex shares runs through its own local SQLite database.
- Filter by project, worktree, branch, agent or session. Claude's scope buttons
  cycle through the available values and back to all. In Codex, use **Workspace**
  for a worktree and **Failures** to see active, assigned, archived or fixed tests.
- **Test health** compares completed runs. It shows pass rates, slow suites,
  median durations and changes from the previous median. A slowdown requires
  three observations and a latest duration at least 20% above the prior median.
  Two or more changes between named passes and failures suggest a potentially
  flaky test. Code changes can also explain this pattern. The time estimate
  uses the median of up to five recent matching runs.
- **Alerts** chooses long runs (one minute or more), failures, all completions,
  or off. Claude uses desktop notifications and Codex shows dashboard alerts
  for runs observed while the page is open.
- A handoff reference expires after 24 hours. Keep it in the destination
  prompt. Claude confirms the accepted prompt. Codex uses the local
  `UserPromptSubmit` hook, which checks for the reference without saving the
  prompt. A submitted reference in another session marks the occurrence
  **Assigned**. Only a verified rerun marks it **Fixed**. **Restore** returns
  an assigned or manually archived failure to the active list.

For growing text logs, both hosts read new bytes in blocks, keep partial lines
between polls and check quiet files less often. Complete Jest and Playwright
JSON reports are also supported. Follow the report file directly or redirect
the JSON reporter's stdout to a dedicated file. JSON documents are buffered
until complete. Use separate files for simultaneous test commands.

## Install in Claude Code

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

## Install in Codex

For local Codex Desktop or CLI on macOS, install **Node.js 24.12 or later** and make
sure `node` is on the Codex process's PATH. From a checkout of this repository:

```bash
codex plugin marketplace add .
codex plugin add test-monitor@test-monitor
```

Start a new Codex chat. Review and trust the Test Monitor hooks in **Settings →
Hooks** on desktop or `/hooks` in the CLI. Codex then detects supported test
commands automatically.

Use the **test-monitor** skill to list runs, follow a log, or open the dashboard.
From the checkout you can also run the following and open the complete
loopback URL it prints, including its access token.

```bash
node codex/main.ts dashboard
```

The dashboard shows workspace history, live counts for redirected or
`tee` output, and failure details. Commands that write only to stdout or stderr
show their results when Codex delivers the command output. Use **Copy fix prompt**
to paste into the current chat or **Fix in new chat** to open a draft in Codex
Desktop. History is stored locally and separately from Claude Code. The
dashboard refreshes every two seconds while open and the server shuts down after
15 minutes without dashboard activity.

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
- By default, a toast announces completion and a run lasting a minute also sends a
  desktop notification.

## Development

The mod is one hooks module (`hooks/register.tsx`) with pure helpers beside it:
`parse.ts` reads each runner's output, `command.ts` tells test commands apart
from the rest, `charts.ts` and `icons.ts` draw the SVGs, `runs.ts` and `fix.ts`
hold a run's life and the fix prompts. `stream.ts` maintains incremental readers,
`reports.ts` handles JSON reports, `insights.ts` computes trends, and `live.ts`
shares active Claude runs. Its state contract is `types/index.d.ts`.

```bash
claude plugin validate .   # reads the manifest, the marketplace file and the module, and type-checks it
claude plugin test .       # runs the tests in hooks/*.test.ts(x)
claude --plugin-dir .      # a session with the mod loaded from this folder
npm --prefix codex test    # runs the Codex adapter tests
```

Install the development dependencies with `npm ci`, then run
`npm run test:coverage`. It runs the native Claude mod tests and Codex tests
against instrumented copies of the source and writes JSON and LCOV reports to
`coverage/`. The command requires 100% line coverage in every source file.
`npm run test:coverage:strict` also requires 100% statement, function, and
branch coverage.

Run `npm run test:e2e` with Node.js 24.12 or later, Claude Code, and Git on
your PATH to exercise the plugin through real Bash tool calls. The test uses
an isolated Claude profile and a local model endpoint, so it runs without a
Claude account or API key. It checks quoted commands, worktree isolation for
verified fixes, overlapping background runs, and the archive handoff between
two sessions.

The [Claude plugin workflow](https://github.com/devsoftx/test-monitor/actions/workflows/claude-plugin.yml)
runs on pull requests and pushes to `main`, and can also be run manually.
Download `test-monitor-claude-<version>.zip` from a successful run's artifacts
to upload it to Claude. The workflow validates the extracted ZIP and runs the
native tests and the end-to-end test against it before upload.

## License

MIT, see [LICENSE](LICENSE).
