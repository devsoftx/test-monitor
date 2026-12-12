/** Tests by outcome. Expected failures count as skipped, unexpected passes as passed. */
export type Counts = { passed: number; failed: number; skipped: number; errored: number }

export type Failure = {
  /** The test's id as its runner prints it. */
  name: string
  /** A file and line, when the runner gives one. */
  where?: string
  /** The first line of the reason, when the runner gives one. */
  message?: string
}

/** How far a run was at a moment: the live chart's points, the throughput chart's and the ETA's base. */
export type Sample = {
  at: number
  done: number
  fraction?: number
  /** By outcome; absent on points an earlier version took. Failed counts errors too. */
  passed?: number
  failed?: number
  skipped?: number
}

/** One list's paging: how many rows a page holds, and which page shows. */
export type Page = { size: 10 | 25 | 50 | 100; index: number }

/** One test run the mod follows: a log file, or a command's output. */
export type Run = {
  id: string
  /** What the pane calls it: the agent's description of the command, or the log's file name. */
  label: string
  command?: string
  /** The file followed; absent for a command whose output arrived whole. */
  path?: string
  isAppend?: boolean
  logAtStart?: { size: number; mtimeMs: number; version?: number; boundary?: string }
  /** The command ended without a complete runner result. */
  incomplete?: boolean
  activity?: string
  /** The engine's own capture for a background Bash task. */
  backgroundOutputPath?: string
  backgroundTaskId?: string
  /** An explicit redirect could not be resolved or read. */
  logUnavailable?: true
  /** The run ended without a readable test result. */
  outputMissing?: true
  /** The tool returned a truncated capture rather than the full runner output. */
  isTruncated?: true
  /** The runner, as `parse.ts` names it (`pytest`, `jest`, `go`...). */
  framework: string
  frameworkLabel: string
  language: string
  /** Who ran it: `Claude` for the main agent, else the subagent's name or type. */
  agentLabel?: string
  agentType?: string
  agentId?: string
  sessionId?: string
  /** The repository it ran in (the main checkout's name for a worktree), and where. */
  project?: string
  branch?: string
  cwd?: string
  /** Absolute root of this checkout, distinct from the repository's main checkout. */
  worktree?: string
  /** It went on in the background rather than while the agent waited. */
  isBackground?: boolean
  /** Which command this is, wherever its output goes: `findTestCommand`'s key. */
  commandKey?: string
  /** How many tests the last finished run of the same command counted: the base of an early estimate. */
  expectedTotal?: number
  /** Duration of a previous whole run of the same suite, for an elapsed-time estimate. */
  expectedDurationMs?: number
  /** The pipeline stage that holds or reduces the output the monitor sees. */
  bufferedBy?: string
  startedAt: number
  /** When the mod last looked. */
  checkedAt: number
  /** When the output last grew. */
  lastOutputAt: number
  endedAt?: number
  /** Its command is still running, as far as the mod can tell. */
  isLive: boolean
  isDone: boolean
  isFailed: boolean
  isInterrupted: boolean
  counts: Counts
  total?: number
  /** From 0 to 1; absent when the runner gives no way to tell. */
  fraction?: number
  suites?: { passed: number; failed: number; total?: number }
  /** The test, file or package the runner is on now. */
  current?: string
  failures: Failure[]
  /** Test names explicitly reported as passed by the runner. */
  passes?: string[]
  /** Previously failing tests that this run verified as passing. */
  fixedCount?: number
  /** The earlier failure occurrences this result verified as passing. */
  fixedFailures?: string[]
  summary?: string
  duration?: string
  exitCode?: number
  /** Bytes read last time: a smaller file is a new run. */
  size: number
  samples: Sample[]
}

/** What the overview shows: by outcome, over which span, from which agent. */
export type Filter = {
  status: 'all' | 'running' | 'failed' | 'passed'
  window: 'session' | 'day' | 'week'
  /** An agent's label, or empty for every agent. */
  agent: string
  worktree?: string
  sessionId?: string
  project?: string
  branch?: string
  health?: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'test-monitor': {
      runs: Shaped<Run[]>
      peers: Shaped<Run[]>
      /** The run whose detail is open; empty for the overview. */
      active: Shaped<string>
      now: Shaped<number>
      filter: Shaped<Filter>
      /** Finished runs kept across sessions, newest first. */
      history: Shaped<Run[]>
      /** Failing tests ticked for a fix: a run's id and the test's name, a newline between. */
      selected: Shaped<string[]>
      /** Changes to the shared archive redraw the pane and the band. */
      archiveRevision: Shaped<number>
      /** Whether the overview is showing its archived failures. */
      archiveExpanded: Shaped<boolean>
      /** Each failure list's paging, by list. */
      pages: Shaped<Record<string, Page>>
      /** The run the band was hidden for. */
      bandHidden: Shaped<string>
    }
  }
}
