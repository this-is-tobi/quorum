/**
 * What the two runs of `quorum bench` share, a patch suite's (`bench.ts`) and a panel suite's (`bench-panel.ts`):
 * the options the flags give, the exit codes, the configurations as loaded and how a line names one, the check
 * that no two resolve alike, the case selection, the run file written as the run needs it, `results.jsonl`
 * opened and closed around a run, and the exit a run's outcome gives. Neither module imports the other.
 */

import { basename } from 'node:path'
import type { RunConfiguration, RunFile } from '../bench/records.ts'
import { createRun, openRecords, writeRunFile } from '../bench/run-dir.ts'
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
import type { CliIO } from './io.ts'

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

export function nameOf({ path }: RunConfiguration): string {
  return path ?? DEFAULT_CONFIGURATION
}

/**
 * How a progress line and a warning name the configuration at `index`: its number, then the base name of
 * its file in parentheses, so a reader of four configurations knows which is which. The number stays since
 * two paths can share a base name, and the usual resolution, which has no file, is named by its number alone.
 */
export function configurationLabel(index: number, path: string | undefined): string {
  return path === undefined
    ? `configuration ${index + 1}`
    : `configuration ${index + 1} (${basename(path)})`
}

/** The `cases` the flags select, in the suite's order; every `--case` must be the id of one of them. */
export function selectCases<C extends { readonly id: string }>(cases: readonly C[], ids: readonly string[]): readonly C[] {
  const unknown = ids.filter(id => !cases.some(suiteCase => suiteCase.id === id))
  if (unknown.length > 0) throw new ConfigError(unknown.map(id => ({ path: '--case', message: `unknown case "${id}"` })))
  return ids.length === 0
    ? cases
    : cases.filter(({ id }) => ids.includes(id))
}

/**
 * Each configuration, in order: loaded with the run's `--profile` selection, then built once, as a review
 * builds it, so one that cannot be built is refused before any call, and its warnings are known. With no
 * `--config`, the usual resolution is the one configuration. The first that fails ends the run, after the
 * environment's warnings, since a deprecated or mistyped variable is often what caused the error. A configuration whose profile
 * lists a `{ repository }` document is refused with `refusal`, each at its entry: a bench case has no commit to read the file from.
 * One that turns `relatedCode` on is refused with `related`, at `relatedCode`, when the caller gives one: a suite whose cases are patches
 * names no commit to read related code at.
 */
export async function loadConfigurations(io: CliIO, options: BenchOptions, refusal: string, related?: string): Promise<LoadedConfiguration[]> {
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
      if (reads.length > 0) throw new ConfigError(reads.map(({ at }) => ({ path: at, message: refusal })))
      if (related !== undefined && config.relatedCode === true) throw usageIssue('relatedCode', related)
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
