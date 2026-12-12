/**
 * What the two runs of `quorum bench` share, a patch suite's (`bench.ts`) and a panel suite's (`bench-panel.ts`):
 * the options the flags give, the exit codes, the configurations as loaded and how a line names one, the case
 * selection, the check of a run (the run directory, the fingerprints, the run file and what it says of the run
 * it resumes), the read of its records, the run file written as the run needs it, `results.jsonl` opened and
 * closed around a run, the steps a run walks (the warnings, the plan, the dry run, the interrupt, `--report-only`,
 * the reviews and the reports) and the exit a run's outcome gives. Neither module imports the other.
 */

import { resolve } from 'node:path'
import { fingerprint, newSalt } from '../bench/fingerprint.ts'
import type { SuiteKind } from '../bench/fingerprint.ts'
import { RUN_FORMAT } from '../bench/records.ts'
import type { RunConfiguration, RunFile } from '../bench/records.ts'
import { createRun, inspectRunDir, openRecords, readRecords, runDifferences, writeRunFile } from '../bench/run-dir.ts'
import type { ReadSizes, RecordWriter, RunState } from '../bench/run-dir.ts'
import type { RunReviewsOutcome } from '../bench/runner.ts'
import { readEnv } from '../config/env.ts'
import { fromConfig } from '../config/from-config.ts'
import { loadConfig } from '../config/load.ts'
import type { ResolvedConfig } from '../config/resolve.ts'
import { ConfigError } from '../core/errors.ts'
import type { ConfigIssue } from '../core/errors.ts'
import { inertLine } from '../core/sanitize.ts'
import type { Quorum } from '../core/types.ts'
import { VERSION } from '../core/version.ts'
import { failureLines } from './io.ts'
import type { CliIO } from './io.ts'

export { configurationLabel } from '../bench/records.ts'

/**
 * The bench's own exit codes (Decision 18), not the review's `EXIT`: `failed` means reviews failed and were
 * not recorded, or that `--max-run-tokens` left reviews unrun, not that a review left a gap, and `stopped`
 * means the run could not go on.
 */
export const BENCH_EXIT = {
  ok: 0,
  usage: 2,
  stopped: 3,
  failed: 4,
  interrupted: 130,
} as const

export const DEFAULT_CONFIGURATION = '(default configuration)'

/** What the flags say, checked. */
export interface BenchOptions {
  readonly suite: string
  readonly configs: readonly string[]
  readonly profiles: readonly string[] | undefined
  readonly trials: number | undefined
  readonly cases: readonly string[]
  readonly jobs: number
  /** The tokens after which the run starts no review; undefined when the flag was not given. */
  readonly maxRunTokens: number | undefined
  readonly out: string | undefined
  /** The directory of the clones a panel suite reads; undefined when the flag was not given. */
  readonly clones: string | undefined
  readonly retryIncomplete: boolean
  readonly reportOnly: boolean
  readonly dryRun: boolean
}

/** A configuration as loaded: the path it was named by (none for the usual resolution), the resolved config, the quorum built from it and the warnings of building it. */
export interface LoadedConfiguration {
  readonly path: string | undefined
  readonly config: ResolvedConfig
  readonly quorum: Quorum
  readonly warnings: readonly string[]
}

export function usageIssue(path: string, message: string): ConfigError {
  return new ConfigError([
    { path, message },
  ])
}

/** Write `lines` to `stream`, each inert, one write per line. */
export function writeLines(stream: CliIO['stderr'], lines: readonly string[]): void {
  for (const line of lines) stream.write(`${inertLine(line)}\n`)
}

/** What a review or a judgment that failed reports: `failed: ` and the first line of the failure as the review prints it, each further line on a line of its own. */
export function failedLines(error: unknown): string[] {
  const [first, ...rest] = failureLines(error)
  return [`failed: ${first}`, ...rest]
}

/** The progress lines of a review or a judgment: its `head`, a colon, the first line of its `outcome`, then each further line of the outcome unindented. */
export function progressLines(head: string, outcome: readonly string[]): string[] {
  const [first, ...rest] = outcome
  return [`${head}: ${first}`, ...rest]
}

export function nameOf({ path }: RunConfiguration): string {
  return path ?? DEFAULT_CONFIGURATION
}

/** The `cases` the flags select, in the suite's order; every `--case` must be the id of one of them. */
export function selectCases<C extends { readonly id: string }>(cases: readonly C[], ids: readonly string[]): readonly C[] {
  const unknown = ids.filter(id => !cases.some(suiteCase => suiteCase.id === id))
  if (unknown.length > 0) throw new ConfigError(unknown.map(id => ({ path: '--case', message: `unknown case "${id}"` })))
  return ids.length === 0
    ? cases
    : cases.filter(({ id }) => ids.includes(id))
}

/** What a run says of a configuration it refuses, in the words of the suite's kind. */
export interface ConfigurationRefusals {
  /** A profile that lists a `{ repository }` document: a bench case has no commit to read the file from. */
  readonly repository: string
  /** A configuration that turns `relatedCode` on: a patch suite's cases name no commit to read related code at, and a panel suite's arms turn it on and off themselves. */
  readonly related: string
}

/**
 * Each configuration, in order: loaded with the run's `--profile` selection, then built once, as a review
 * builds it, so one that cannot be built is refused before any call, and its warnings are known. With no
 * `--config`, the usual resolution is the one configuration. The first that fails ends the run, after the
 * environment's warnings, since a deprecated or mistyped variable is often what caused the error. A configuration whose profile
 * lists a `{ repository }` document is refused with `refusals.repository`, each at its entry, and one that turns `relatedCode` on with
 * `refusals.related`, at `relatedCode`.
 */
export async function loadConfigurations(io: CliIO, options: BenchOptions, refusals: ConfigurationRefusals): Promise<LoadedConfiguration[]> {
  const selection = options.profiles === undefined
    ? undefined
    : { ids: options.profiles, path: '--profile' }
  const paths: ReadonlyArray<string | undefined> = options.configs.length === 0
    ? [undefined]
    : options.configs
  const loaded: LoadedConfiguration[] = []
  try {
    for (const path of paths) {
      const { config } = await loadConfig({
        cwd: io.cwd,
        env: io.env,
        configPath: path,
        selection,
      })
      const reads = config.profiles.flatMap(({ repository }) => repository)
      if (reads.length > 0) throw new ConfigError(reads.map(({ at }) => ({ path: at, message: refusals.repository })))
      if (config.relatedCode === true) throw usageIssue('relatedCode', refusals.related)
      const quorum = await fromConfig(config, { env: io.env })
      loaded.push({
        path,
        config,
        quorum,
        warnings: quorum.warnings,
      })
    }
  } catch (error) {
    if (error instanceof ConfigError) writeLines(io.stderr, readEnv(io.env).warnings.map(warning => `warning: ${warning}`))
    throw error
  }
  return loaded
}

/** What an issue says of a configuration (`name`) whose fingerprint an earlier one (`earlier`) already has. */
export type DuplicateWords = (name: string, earlier: string) => string

/** A patch run's words: the two configurations resolve to the same settings. */
const SAME_SETTINGS: DuplicateWords = (name, earlier) => `${name} resolves to the same settings as ${earlier}: a QUORUM_* variable overrides every configuration alike`

/** One issue, in `words`, for each configuration whose fingerprint an earlier one already has. */
export function duplicateIssues(configurations: readonly RunConfiguration[], words: DuplicateWords = SAME_SETTINGS): ConfigIssue[] {
  const earliest = new Map<string, RunConfiguration>()
  const issues: ConfigIssue[] = []
  for (const configuration of configurations) {
    const earlier = earliest.get(configuration.fingerprint)
    if (earlier === undefined) {
      earliest.set(configuration.fingerprint, configuration)
    } else {
      issues.push({
        path: '--config',
        message: words(nameOf(configuration), nameOf(earlier)),
      })
    }
  }
  return issues
}

/** What `writeRun` needs of a checked run: the run directory as a path, what it held and what `run.json` holds, or will hold. */
export interface RunTarget {
  readonly out: string
  readonly state: RunState
  readonly runFile: RunFile
}

/** A run once checked: what `writeRun` needs of it, and the run directory as the plan names it, `--out` as given or the default. */
export interface RunCheck extends RunTarget {
  readonly directory: string
}

/**
 * Check what a run of `suite` depends on once its configurations are `loaded`, and write nothing: the run directory
 * (`--out`, else `quorum-bench/<suite name>`) and that `--report-only` has a run to report, the fingerprints of the
 * configurations in the form of the suite's `kind`, keyed with the salt of the run being resumed, else a new one,
 * that no two are alike (an issue in `words` for each that is), the run file this run holds, and, for a run being
 * resumed, what `runDifferences` says of it. The run file of a panel suite holds its `kind`; a patch suite's, none.
 *
 * @throws ConfigError for each problem of the run directory, the duplicates and the differences
 */
export async function checkRun(io: CliIO, options: BenchOptions, suite: { readonly name: string, readonly reviewHash: string, readonly scoringHash: string }, loaded: readonly LoadedConfiguration[], kind: SuiteKind, words?: DuplicateWords): Promise<RunCheck> {
  const directory = options.out ?? `quorum-bench/${suite.name}`
  const out = resolve(io.cwd, directory)
  const state = await inspectRunDir(out)
  if (options.reportOnly && state.kind !== 'run') throw usageIssue('--out', 'holds no run, so --report-only has nothing to report')
  const salt = state.kind === 'run'
    ? state.run.salt
    : newSalt()
  const configurations = loaded.map(({ path, config }): RunConfiguration => ({
    path: path ?? null,
    fingerprint: fingerprint(config, salt, kind),
  }))
  const duplicates = duplicateIssues(configurations, words)
  if (duplicates.length > 0) throw new ConfigError(duplicates)
  const runFile: RunFile = {
    format: RUN_FORMAT,
    ...kind === 'panel'
      ? { kind }
      : {},
    quorum: VERSION,
    suite: {
      name: suite.name,
      reviewHash: suite.reviewHash,
      scoringHash: suite.scoringHash,
      firstScoringHash: state.kind === 'run'
        ? state.run.suite.firstScoringHash
        : suite.scoringHash,
    },
    salt,
    configurations,
  }
  if (state.kind === 'run') {
    const differences = runDifferences(state.run, runFile)
    if (differences.length > 0) throw new ConfigError(differences)
  }
  return { directory, out, state, runFile }
}

/** What a record of the run being resumed that names no case of the suite is refused with. */
export const UNKNOWN_CASE = 'names a case the suite does not have'

/**
 * Read the records of the run being resumed, a review's or a judgment's as `read.parse` reads them, and hand each to
 * `read.keep`, which scores it and returns undefined, or returns the problem with a record that names a case the suite
 * does not have (`UNKNOWN_CASE`). A line that names a configuration the run does not have refuses the run directory
 * first. A last line a killed run cut short is not read, and `read.torn` is written as a warning. What the read found of
 * the file (where its valid lines end and how long it was) is returned, for `openRecords` to check. A new run holds nothing.
 */
export async function readRunScores<R extends { readonly fingerprint: string, readonly case: string }>(io: CliIO, run: RunCheck, read: { readonly parse: (line: string) => R | undefined, readonly keep: (record: R) => string | undefined, readonly torn: string }): Promise<ReadSizes> {
  const { out, state, runFile } = run
  if (state.kind !== 'run') return { validBytes: 0, bytes: 0 }
  const known = new Set(runFile.configurations.map(({ fingerprint }) => fingerprint))
  const found = await readRecords(out, record => known.has(record.fingerprint)
    ? read.keep(record)
    : 'names a configuration this run does not have', read.parse)
  if (found.torn) writeLines(io.stderr, [read.torn])
  return { validBytes: found.validBytes, bytes: found.bytes }
}

/**
 * Write `run.json` as the run needs it: a new run is made, with its directory; a run being resumed whose
 * recorded scoring hash is not the suite's now is written again with that scoring hash alone changed, so
 * its first scoring hash, its configurations' paths and order, its salt and its version stay as recorded;
 * any other run is left as it is.
 */
export async function writeRun({ out, state, runFile }: RunTarget): Promise<void> {
  if (state.kind !== 'run') {
    await createRun(out, runFile)
  } else if (state.run.suite.scoringHash !== runFile.suite.scoringHash) {
    await writeRunFile(out, {
      ...state.run,
      suite: { ...state.run.suite, scoringHash: runFile.suite.scoringHash },
    })
  }
}

/**
 * Open `results.jsonl` and run `body` with the writer's `append`, then close the writer. `openRecords` cuts
 * results.jsonl to the bytes the read found valid (and refuses it when its length is not the one the read
 * found), so a run being resumed has been read before this. The writer is closed whatever happens; when
 * `body` rejects, with the error of a failed write, that error is the one thrown.
 */
export async function withRecords<T>(out: string, records: ReadSizes, body: (append: RecordWriter['append']) => Promise<T>): Promise<T> {
  const writer = await openRecords(out, records)
  let result: T
  try {
    result = await body(writer.append)
  } catch (error) {
    await writer.close().catch(() => undefined)
    throw error
  }
  await writer.close()
  return result
}

/**
 * The exit code of a run that ran its `noun`s (reviews or judgments), once its reports are written: 130 when it
 * was interrupted, 4 when `--max-run-tokens` left some unrun (one stderr line says how many) or any failed, else 0.
 */
export function outcomeExit(io: CliIO, outcome: RunReviewsOutcome, maxRunTokens: number | undefined, noun: 'review' | 'judgment'): number {
  if (outcome.interrupted) {
    io.stderr.write('interrupted\n')
    return BENCH_EXIT.interrupted
  }
  if (outcome.notRun > 0 && maxRunTokens !== undefined) {
    writeLines(io.stderr, [`--max-run-tokens: the run reached its cap of ${maxRunTokens} tokens (it spent ${outcome.spent}), so ${outcome.notRun} ${noun}(s) were not run; the next run runs them`])
    return BENCH_EXIT.failed
  }
  return outcome.failed > 0
    ? BENCH_EXIT.failed
    : BENCH_EXIT.ok
}

/**
 * The steps a run of either kind walks once it is checked and its records are read, in this order: the `warnings` on
 * stderr, the `plan` (on stdout for `--dry-run`, else on stderr) and, for a dry run, the `dryRun` line and exit 0 with
 * nothing run or written; the interrupt, which leaves the run directory as it was; `--report-only`, which writes
 * `run.json` as the run needs it (see `writeRun`), the reports and exits 0; then the run's own `refuse`, which throws
 * what it refuses before anything is written, `execute`, which runs the planned `noun`s (reviews or judgments), the
 * reports and the exit the outcome gives (see `outcomeExit`).
 */
export async function runSteps(io: CliIO, options: BenchOptions, steps: { readonly run: RunCheck, readonly warnings: readonly string[], readonly plan: readonly string[], readonly dryRun: string, readonly noun: 'review' | 'judgment', readonly refuse?: () => void, readonly execute: () => Promise<RunReviewsOutcome>, readonly reports: () => Promise<void> }): Promise<number> {
  const { run, warnings, plan, dryRun, noun, refuse, execute, reports } = steps
  writeLines(io.stderr, warnings)
  writeLines(options.dryRun ? io.stdout : io.stderr, plan)
  if (options.dryRun) {
    writeLines(io.stdout, [dryRun])
    return BENCH_EXIT.ok
  }
  if (io.signal?.aborted) {
    io.stderr.write('interrupted\n')
    return BENCH_EXIT.interrupted
  }

  if (options.reportOnly) {
    await writeRun(run)
    await reports()
    return BENCH_EXIT.ok
  }
  refuse?.()
  const outcome = await execute()
  await reports()
  return outcomeExit(io, outcome, options.maxRunTokens, noun)
}
