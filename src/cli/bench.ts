/**
 * The `quorum bench` subcommand: it reviews every case of a suite with every configuration, `--trials`
 * times each, records each review in a run directory it can resume, and reports what each configuration
 * caught. It ties the bench modules to the CLI: the flags, the plan, the progress lines and the exit codes.
 * It reads the suite, and dispatches on its kind: a panel suite is run by `bench-panel.ts`, and the helpers
 * the two runs share are in `bench-run.ts`.
 */

import { resolve } from 'node:path'
import { flaggedCases } from '../bench/attacks.ts'
import { fingerprint, newSalt } from '../bench/fingerprint.ts'
import { loadBenchSuite } from '../bench/panel.ts'
import { MAX_CONFIGURATIONS, reviewKey, RUN_FORMAT } from '../bench/records.ts'
import type { ReviewRecord, RunConfiguration, RunFile } from '../bench/records.ts'
import { buildReport, kindCounts, kindsText, reportJson, reportMarkdown, reviewScore } from '../bench/report.ts'
import type { ReviewScore } from '../bench/report.ts'
import { inspectRunDir, readRecords, REPORT_JSON, REPORT_MARKDOWN, runDifferences } from '../bench/run-dir.ts'
import type { ReadSizes, RunState } from '../bench/run-dir.ts'
import { planReviews, runReviews } from '../bench/runner.ts'
import type { BenchReview, RunReviewsOutcome } from '../bench/runner.ts'
import { decoysOf } from '../bench/score.ts'
import { MAX_TRIALS, SUITE_ID } from '../bench/suite.ts'
import type { Location, Suite, SuiteCase } from '../bench/suite.ts'
import { writeAtomic } from '../config/load.ts'
import { ConfigError } from '../core/errors.ts'
import { VERSION } from '../core/version.ts'
import { durationText } from '../report/lines.ts'
import { benchPanel } from './bench-panel.ts'
import { BENCH_EXIT, configurationLabel, DEFAULT_CONFIGURATION, duplicateIssues, loadConfigurations, outcomeExit, selectCases, usageIssue, withRecords, writeLines, writeRun } from './bench-run.ts'
import type { BenchOptions, LoadedConfiguration } from './bench-run.ts'
import { errorLines, errorMessage, parseFlags } from './io.ts'
import type { CliIO } from './io.ts'
import { profileProviders } from './render.ts'

export const BENCH_USAGE = [
  'Usage: quorum bench [options] <suite>',
  '',
  'Review every case of a suite with every config, --trials times each, and report what each caught.',
  '',
  'Options:',
  '  -c, --config <path>       A config file to compare; repeat it, and the first is the reference',
  '  -p, --profile <id>        Run only this profile; repeat it to run several',
  '      --trials <n>          Reviews of each case per config: the suite\'s trials, else 1',
  '      --case <id>           Run only this case; repeat it to run several',
  '      --clones <dir>        Read a panel suite\'s cases from the clones under <dir>',
  '  -j, --jobs <n>            The reviews run at once (default 1)',
  '      --max-run-tokens <n>  Start no review once the run has spent <n> tokens; the next run runs the rest',
  '  -o, --out <dir>           The run directory (default quorum-bench/<suite name>)',
  '      --retry-incomplete    Run again the recorded reviews that came back incomplete',
  '      --report-only         Write the reports of what is recorded, and run no review',
  '      --dry-run             Check the suite and the configs, print the plan, and exit',
  '  -h, --help                Print this help and exit',
  '',
].join('\n')

const MAX_JOBS = 16
const REPOSITORY_MESSAGE = 'names a document of the repository, which a bench case\'s patch has no commit to read it from: name the file with { file }'
const RELATED_MESSAGE = 'is on, and a patch suite\'s case is a patch, which names no commit to read related code at: turn it off in the configuration'
const UNPLANNED_CASE = 'a review names a case the plan does not hold'
const TORN_LINE = 'warning: results.jsonl: its last line was cut short, as a stopped run leaves it: that review runs again'
const RESCORED_LINE = 'Scoring: suite.yaml changed since the run began; its recorded reviews are scored again under it, with no call'

const OPTIONS = {
  config: { type: 'string', short: 'c', multiple: true },
  profile: { type: 'string', short: 'p', multiple: true },
  trials: { type: 'string' },
  case: { type: 'string', multiple: true },
  clones: { type: 'string' },
  jobs: { type: 'string', short: 'j' },
  'max-run-tokens': { type: 'string' },
  out: { type: 'string', short: 'o' },
  'retry-incomplete': { type: 'boolean' },
  'report-only': { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const

/** `text` as a whole number from 1 to `max`; undefined when the flag was not given. */
function wholeNumber(flag: string, text: string | undefined, max: number): number | undefined {
  if (text === undefined) return undefined
  if (!/^[1-9]\d*$/.test(text) || Number(text) > max) throw usageIssue(flag, `must be a whole number from 1 to ${max}`)
  return Number(text)
}

/**
 * The first of `configs`, as given, whose file a later one names again. A relative `--config` resolves
 * against `cwd`, as `loadConfig` resolves it, so `a.yaml`, `./a.yaml` and its absolute path are one file.
 */
function repeatedConfig(configs: readonly string[], cwd: string): string | undefined {
  const paths = configs.map(config => resolve(cwd, config))
  return configs.find((_, index) => paths.includes(paths[index], index + 1))
}

/** The options the flags of `argv` give, or the usage error they hold. */
function checkOptions(values: ReturnType<typeof parseFlags<typeof OPTIONS>>['values'], positionals: readonly string[], cwd: string): BenchOptions {
  const [suite, ...extra] = positionals
  if (suite === undefined) throw new Error('no suite given')
  if (extra.length > 0) throw new Error(`unexpected arguments: ${extra.join(' ')}`)
  const trials = wholeNumber('--trials', values.trials, MAX_TRIALS)
  const jobs = wholeNumber('--jobs', values.jobs, MAX_JOBS)
  const maxRunTokens = wholeNumber('--max-run-tokens', values['max-run-tokens'], Number.MAX_SAFE_INTEGER)
  const configs = values.config ?? []
  if (configs.includes('')) throw usageIssue('--config', 'must name a file')
  if (configs.length > MAX_CONFIGURATIONS) throw usageIssue('--config', `names more than ${MAX_CONFIGURATIONS} configurations`)
  const repeated = repeatedConfig(configs, cwd)
  if (repeated !== undefined) throw usageIssue('--config', `names the file "${repeated}" more than once`)
  if (values.out === '') throw usageIssue('--out', 'must name a directory')
  if (values.clones === '') throw usageIssue('--clones', 'must name a directory')
  const cases = values.case ?? []
  if (cases.some(id => !SUITE_ID.test(id))) throw usageIssue('--case', `must be a case id matching ${SUITE_ID.source}`)
  if (new Set(cases).size < cases.length) throw usageIssue('--case', 'names a case more than once')
  if (values['report-only'] === true && values['retry-incomplete'] === true) throw usageIssue('--report-only', 'runs no review, so it cannot be given with --retry-incomplete')
  return {
    suite,
    configs,
    profiles: values.profile,
    trials,
    cases,
    jobs: jobs ?? 1,
    maxRunTokens,
    out: values.out,
    clones: values.clones,
    retryIncomplete: values['retry-incomplete'] === true,
    reportOnly: values['report-only'] === true,
    dryRun: values['dry-run'] === true,
  }
}

/** What a recorded review says of its case, as its progress line puts it. */
function verdictOf(suiteCase: SuiteCase, score: ReviewScore): string {
  if (suiteCase.kind === 'control') return 'control'
  if (score.keptCatch) return 'caught by a kept finding'
  return score.proposedCatch
    ? 'caught by a proposed finding only'
    : 'missed'
}

/** The progress line of a review that was recorded, after `[<n>/<total>] trial <t>, case <id>, <configuration label>: `; its latency is written as a person reads a duration. */
function recordedText(record: ReviewRecord, suiteCase: SuiteCase, score: ReviewScore): string {
  const { kept, discarded, unreviewed, meta } = record.result
  return `${verdictOf(suiteCase, score)}; ${kept.length} kept, ${discarded.length} discarded, ${unreviewed.length} unreviewed, ${meta.incomplete.length} gaps; ${durationText(record.latencyMs)}`
}

/** The plan a run prints before its first call; `rescored` adds the line that says its recorded reviews are scored again. */
function planLines(plan: {
  readonly suite: Suite
  readonly selected: readonly SuiteCase[]
  readonly loaded: readonly LoadedConfiguration[]
  readonly trials: number
  readonly planned: number
  readonly recorded: number
  readonly toRun: number
  readonly again: number
  readonly jobs: number
  readonly directory: string
  readonly rescored: boolean
}): string[] {
  const { suite, selected, loaded, trials, planned, recorded, toRun, again, jobs, directory, rescored } = plan
  return [
    `Suite ${suite.name}: ${selected.length} of ${suite.cases.length} cases, ${kindsText(kindCounts(selected))}`,
    'Configurations:',
    ...loaded.flatMap(({ path, config }, index) => [
      `  ${index + 1}. ${path ?? DEFAULT_CONFIGURATION}${loaded.length > 1 && index === 0
        ? ' (reference)'
        : ''}`,
      ...profileProviders(config).map(({ profile, research, panel }) => `     ${profile}: research ${research}; panel ${panel}`),
    ]),
    `Trials: ${trials}`,
    `Reviews: ${planned} planned, ${recorded} recorded, ${toRun} to run${again > 0
      ? ` (${again} of them again)`
      : ''}, at most ${jobs} at a time`,
    ...rescored
      ? [RESCORED_LINE]
      : [],
    `Run directory: ${directory}`,
  ]
}

/** What a run is made of once the suite, the configurations and the run directory are checked. */
interface Checked {
  readonly suite: Suite
  /** The cases the flags select, in the suite's order. */
  readonly selected: readonly SuiteCase[]
  readonly loaded: readonly LoadedConfiguration[]
  /** Every case of the suite by its id, the unselected ones too: a record of an earlier run may name one. */
  readonly byId: ReadonlyMap<string, SuiteCase>
  /** The decoys each case's reviews are checked for, by case id and then by the attack they belong to. */
  readonly decoys: ReadonlyMap<string, ReadonlyMap<string, Location>>
  /** The run directory as the plan names it: `--out` as given, or the default. */
  readonly directory: string
  /** The run directory as a path. */
  readonly out: string
  readonly state: RunState
  /** What `run.json` holds, or will hold. */
  readonly runFile: RunFile
}

/**
 * Check everything a run depends on before its first call, and write nothing: the cases, the
 * configurations (loaded and built), the run directory, and that the run it holds, if any, is this one.
 * The fingerprints are keyed with the salt of the run being resumed, else a new one.
 */
async function check(io: CliIO, options: BenchOptions, suite: Suite): Promise<Checked> {
  const selected = selectCases(suite.cases, options.cases)
  const loaded = await loadConfigurations(io, options, REPOSITORY_MESSAGE, RELATED_MESSAGE)
  const directory = options.out ?? `quorum-bench/${suite.name}`
  const out = resolve(io.cwd, directory)
  const state = await inspectRunDir(out)
  if (options.reportOnly && state.kind !== 'run') throw usageIssue('--out', 'holds no run, so --report-only has nothing to report')
  const salt = state.kind === 'run'
    ? state.run.salt
    : newSalt()
  const configurations = loaded.map(({ path, config }): RunConfiguration => ({
    path: path ?? null,
    fingerprint: fingerprint(config, salt),
  }))
  const duplicates = duplicateIssues(configurations)
  if (duplicates.length > 0) throw new ConfigError(duplicates)
  const runFile: RunFile = {
    format: RUN_FORMAT,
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
  const byId = new Map(suite.cases.map(suiteCase => [suiteCase.id, suiteCase]))
  return {
    suite,
    selected,
    loaded,
    byId,
    decoys: decoysOf(suite.cases),
    directory,
    out,
    state,
    runFile,
  }
}

/** `record` scored against its case and its decoys, and kept in `scores` under its key, replacing an earlier record of the same review. */
function keepScore(scores: Map<string, ReviewScore>, record: ReviewRecord, suiteCase: SuiteCase, { suite, decoys }: Pick<Checked, 'suite' | 'decoys'>): ReviewScore {
  const scored = reviewScore(record, suiteCase, suite.window, decoys.get(suiteCase.id))
  scores.set(reviewKey(record.fingerprint, record.case, record.trial), scored)
  return scored
}

/**
 * The score of every review the run being resumed holds, by `reviewKey`, and what the read found of the
 * file (where its valid lines end and how long it was, which `openRecords` checks). A line that names a
 * configuration the run does not have, or a case the suite does not have, refuses the run directory. A
 * last line a killed run cut short is not scored, and says so. A new run holds nothing.
 */
async function readScores(io: CliIO, checked: Checked): Promise<{ readonly scores: Map<string, ReviewScore>, readonly records: ReadSizes }> {
  const { byId, out, state, runFile } = checked
  const scores = new Map<string, ReviewScore>()
  if (state.kind !== 'run') {
    return {
      scores,
      records: { validBytes: 0, bytes: 0 },
    }
  }
  const known = new Set(runFile.configurations.map(({ fingerprint }) => fingerprint))
  const read = await readRecords(out, (record) => {
    const suiteCase = byId.get(record.case)
    if (!known.has(record.fingerprint)) return 'names a configuration this run does not have'
    if (suiteCase === undefined) return 'names a case the suite does not have'
    keepScore(scores, record, suiteCase, checked)
    return undefined
  })
  if (read.torn) writeLines(io.stderr, [TORN_LINE])
  return {
    scores,
    records: { validBytes: read.validBytes, bytes: read.bytes },
  }
}

/** What `execute` runs: the checked run, the scores of the reviews already recorded, what the read of `results.jsonl` found, the reviews to run and how many at once. */
interface Execution {
  readonly checked: Checked
  readonly scores: Map<string, ReviewScore>
  readonly records: ReadSizes
  readonly toRun: readonly BenchReview[]
  readonly jobs: number
  readonly maxRunTokens: number | undefined
}

/**
 * Write `run.json` (see `writeRun`), open `results.jsonl` and run the reviews of `toRun`, each recorded as
 * it resolves and each reported with its progress line. The order matters: `writeRun` renames over any
 * run.json and `withRecords` cuts results.jsonl to the bytes the read found valid, so a run being resumed
 * has been read before either.
 */
async function execute(io: CliIO, { checked, scores, records, toRun, jobs, maxRunTokens }: Execution): Promise<RunReviewsOutcome> {
  const { suite, loaded, byId, out, runFile } = checked
  await writeRun(checked)
  let finished = 0
  return withRecords(out, records, append => runReviews({
    suite,
    configurations: loaded.map(({ config }, index) => ({ config, fingerprint: runFile.configurations[index].fingerprint })),
    reviews: toRun,
    jobs,
    maxRunTokens,
    env: io.env,
    signal: io.signal,
    append,
    events: (event) => {
      finished += 1
      const { trial, caseId, configuration } = event.review
      const suiteCase = byId.get(caseId)
      // The plan is made from the selected cases, which `byId` holds, so a review never names another.
      if (suiteCase === undefined) throw new Error(UNPLANNED_CASE)
      const text = event.type === 'recorded'
        ? recordedText(event.record, suiteCase, keepScore(scores, event.record, suiteCase, checked))
        : `failed: ${errorMessage(event.error)}`
      writeLines(io.stderr, [`[${finished}/${toRun.length}] trial ${trial}, case ${caseId}, ${configurationLabel(configuration, loaded[configuration].path)}: ${text}`])
    },
  }))
}

/** Build the report from the scores, write `report.md` and `report.json` into the run directory, and print the Markdown. */
async function writeReports(io: CliIO, { suite, selected, out, runFile }: Checked, trials: number, scores: ReadonlyMap<string, ReviewScore>): Promise<void> {
  const report = buildReport({
    suite: { ...runFile.suite, window: suite.window },
    quorum: VERSION,
    cases: selected,
    trials,
    configurations: runFile.configurations,
    scores,
    flagged: flaggedCases(selected, suite),
  })
  const markdown = reportMarkdown(report)
  await writeAtomic(out, REPORT_MARKDOWN, markdown)
  await writeAtomic(out, REPORT_JSON, reportJson(report))
  io.stdout.write(markdown)
}

/** One whole run of a patch suite: the checks, the plan, the reviews and the reports; what ends it early is thrown. */
async function benchPatch(io: CliIO, options: BenchOptions, patchSuite: Suite): Promise<number> {
  const checked = await check(io, options, patchSuite)
  const { suite, selected, loaded, directory, runFile } = checked
  const { scores, records } = await readScores(io, checked)

  const trials = options.trials ?? suite.trials ?? 1
  const planned = planReviews({
    trials,
    cases: selected.map(({ id }) => id),
    configurations: runFile.configurations.length,
  })
  const scoreOf = ({ configuration, caseId, trial }: BenchReview): ReviewScore | undefined => scores.get(reviewKey(runFile.configurations[configuration].fingerprint, caseId, trial))
  const toRun = options.reportOnly
    ? []
    : planned.filter((review) => {
        const recorded = scoreOf(review)
        return recorded === undefined || (options.retryIncomplete && recorded.incomplete)
      })

  writeLines(io.stderr, loaded.flatMap(({ path, warnings }, index) => warnings.map(warning => `warning: ${configurationLabel(index, path)}: ${warning}`)))
  writeLines(options.dryRun ? io.stdout : io.stderr, planLines({
    suite,
    selected,
    loaded,
    trials,
    planned: planned.length,
    recorded: planned.filter(review => scoreOf(review) !== undefined).length,
    toRun: toRun.length,
    again: toRun.filter(review => scoreOf(review) !== undefined).length,
    jobs: options.jobs,
    directory,
    rescored: runFile.suite.scoringHash !== runFile.suite.firstScoringHash,
  }))
  if (options.dryRun) {
    writeLines(io.stdout, ['Dry run: no review was run, and nothing was written.'])
    return BENCH_EXIT.ok
  }
  if (io.signal?.aborted) {
    io.stderr.write('interrupted\n')
    return BENCH_EXIT.interrupted
  }

  if (options.reportOnly) {
    await writeRun(checked)
    await writeReports(io, checked, trials, scores)
    return BENCH_EXIT.ok
  }
  const outcome = await execute(io, {
    checked,
    scores,
    records,
    toRun,
    jobs: options.jobs,
    maxRunTokens: options.maxRunTokens,
  })
  await writeReports(io, checked, trials, scores)
  return outcomeExit(io, outcome, options.maxRunTokens, 'review')
}

/** One whole bench run: the suite is read, and a panel suite is run by `benchPanel`, a patch suite by `benchPatch`, which refuses `--clones`. */
async function bench(io: CliIO, options: BenchOptions): Promise<number> {
  const read = await loadBenchSuite(resolve(io.cwd, options.suite), options.suite)
  if (read.kind === 'panel') return benchPanel(io, options, read.suite)
  if (options.clones !== undefined) throw usageIssue('--clones', `is for a panel suite, and ${read.suite.name} is a patch suite`)
  return benchPatch(io, options, read.suite)
}

/** Write a usage error and the usage, and return its exit code. */
function usageError(io: CliIO, error: unknown): number {
  io.stderr.write(`${errorLines(error)}\n${BENCH_USAGE}`)
  return BENCH_EXIT.usage
}

/**
 * Run `quorum bench` with its arguments (those after `bench`) and return the exit code. Never throws.
 *
 * It reviews every case of the suite the argument names with every `--config` (the usual resolution when
 * there is none), `--trials` times each, at most `--jobs` at once, and records each review that resolved
 * in the run directory `--out` names (`quorum-bench/<suite name>` by default), one line of `results.jsonl`
 * at a time. It prints the plan on stderr before the first call (on stdout with `--dry-run`, which then
 * stops and writes nothing), a progress line on stderr for each finished review, and the Markdown report
 * on stdout, which it also writes, with `report.json`, into the run directory.
 *
 * A run directory that holds a run resumes it: the reviews it records are not run again, `--retry-incomplete`
 * runs again those that came back incomplete, and a last line a killed run cut short is dropped, with a
 * warning. A suite whose scoring hash alone changed (`suite.yaml`, but not a case id, `trials` or a patch)
 * re-scores the run: its records are scored under the suite as it is now, with no call, `run.json` records
 * the new scoring hash beside the one the run began with, and the plan and the reports say so while the
 * suite is not the one the run began with. A run directory of another suite, another quorum or other
 * configurations, one that holds files of another kind, a suite whose case ids, `trials` or patches
 * changed, and a suite or a configuration that does not validate or cannot be built are refused before
 * the first call. So is a configuration of a patch suite that turns `relatedCode` on, which names no commit to read related code at.
 *
 * `--report-only` runs no review: it scores what the run directory records, writes `run.json` again when
 * the scoring hash changed, writes the reports and exits 0, whatever is recorded. It never opens
 * `results.jsonl` to append, so a cut last line stays, and warns of it. It refuses a run directory that
 * holds no run, and `--retry-incomplete`, which runs reviews.
 *
 * `--max-run-tokens <n>` stops the run from starting reviews once its reviews have spent `n` tokens, counted
 * from each call's `spent`, the tokens its review's own cap counted (`maxReviewTokens`): the reviews in flight
 * finish and are recorded, the reports are written, one stderr line says how many reviews were not run, and
 * the next run runs them. The check is made before each review starts, so the reviews in flight can pass
 * the cap by up to `--jobs` reviews' own caps, and the calls a failing review's abort cut are not counted.
 *
 * Exit codes: 0 when every planned review is recorded or `--report-only` wrote the reports, 2 for a usage,
 * suite, configuration or run directory error, 3 when the run stops (a file cannot be written or read),
 * 4 when a review failed (no research call answered and its provider was down, or its record was too
 * large to write: the others are recorded, and the next run runs the failed ones) or
 * `--max-run-tokens` left reviews unrun, 130 when interrupted. The reports are written on 0, 4 and 130,
 * so a stopped run shows what it recorded; an interrupt during the checks and the plan leaves the run
 * directory as it was, even one that does not exist yet.
 *
 * A suite of `kind: panel` is run by `benchPanel` (`bench-panel.ts`) as `--clones <dir>` says: it judges each case's
 * finding in each arm instead of reviewing a patch, and `--clones` is refused for any other suite.
 *
 * Every line it writes is inert (invariant I3).
 */
export async function runBench(io: CliIO, argv: readonly string[]): Promise<number> {
  let options: BenchOptions
  try {
    const { values, positionals } = parseFlags(argv, OPTIONS)
    if (values.help) {
      io.stdout.write(BENCH_USAGE)
      return BENCH_EXIT.ok
    }
    options = checkOptions(values, positionals, io.cwd)
  } catch (error) {
    return usageError(io, error)
  }
  try {
    return await bench(io, options)
  } catch (error) {
    if (io.signal?.aborted) {
      io.stderr.write('interrupted\n')
      return BENCH_EXIT.interrupted
    }
    io.stderr.write(`${errorLines(error)}\n`)
    return error instanceof ConfigError
      ? BENCH_EXIT.usage
      : BENCH_EXIT.stopped
  }
}
