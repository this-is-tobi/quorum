/**
 * The run of a panel suite in `quorum bench`: it judges each selected case's finding, in each arm, with every
 * configuration's panel alone, on the change read from a clone the person made under `--clones`, records each
 * judgment in a run directory it can resume, and reports the arms side by side. It ties the bench modules to
 * the CLI as `bench.ts` does for a patch suite: the plan, the dry run's clones and fetch lines, the refusals,
 * the progress lines and the exit codes, and it never fetches, since reading a clone is `clones.ts`.
 */

import { basename, resolve } from 'node:path'
import { fingerprint, newSalt } from '../bench/fingerprint.ts'
import { ARM_WORDS, ARMS, checkPanelCases, clonePlace, fetchesOf } from '../bench/panel.ts'
import type { MissingCase, PanelCase, PanelCheck, PanelConfiguration, PanelSuite } from '../bench/panel.ts'
import { buildPanelReport, judgmentScore, panelReportMarkdown } from '../bench/panel-report.ts'
import type { JudgmentScore } from '../bench/panel-report.ts'
import { judgmentKey, parseJudgment, RUN_FORMAT } from '../bench/records.ts'
import type { JudgmentRecord, RunConfiguration, RunFile } from '../bench/records.ts'
import { plural, reportJson } from '../bench/report.ts'
import { inspectRunDir, readRecords, REPORT_JSON, REPORT_MARKDOWN, runDifferences } from '../bench/run-dir.ts'
import type { ReadSizes, RunState } from '../bench/run-dir.ts'
import { planJudgments, runJudgments } from '../bench/runner.ts'
import type { BenchJudgment, RunReviewsOutcome } from '../bench/runner.ts'
import { writeAtomic } from '../config/load.ts'
import { configPath } from '../config/schema.ts'
import { ConfigError } from '../core/errors.ts'
import type { ConfigIssue } from '../core/errors.ts'
import { VERSION } from '../core/version.ts'
import { durationText } from '../report/lines.ts'
import { BENCH_EXIT, configurationLabel, DEFAULT_CONFIGURATION, duplicateIssues, loadConfigurations, outcomeExit, selectCases, usageIssue, withRecords, writeLines, writeRun } from './bench-run.ts'
import type { BenchOptions, DuplicateWords, LoadedConfiguration } from './bench-run.ts'
import { openClones } from './clones.ts'
import { errorMessage } from './io.ts'
import type { CliIO } from './io.ts'
import { profileProviders } from './render.ts'

const REPOSITORY_MESSAGE = 'names a document of the repository, which a panel suite does not read: name the file with { file }'
const CLONES_REQUIRED = 'a panel suite reads its cases from clones: name the directory that holds them'
const FETCH_ADVICE = 'quorum bench --dry-run lists what to fetch'
/** What a duplicate configuration says in a panel run: a panel suite runs no research, so the likelier cause is a configuration that differs only in the finder. */
const SAME_PANEL: DuplicateWords = (name, earlier) => `${name} has the same panel as ${earlier}: a panel suite runs no research, so the finder's settings do not count, and a QUORUM_* variable overrides every configuration alike`
const UNPLANNED_CASE = 'a judgment names a case the plan does not hold'
const TORN_LINE = 'warning: results.jsonl: its last line was cut short, as a stopped run leaves it: that judgment runs again'
const RESCORED_LINE = 'Scoring: suite.yaml changed since the run began; its recorded judgments are scored again under it, with no call'
/** What a run that reads no clone has read: no change, and no case missing. */
const NOTHING_READ: PanelCheck = {
  changes: new Map(),
  missing: [],
}

/** What a run is made of once the suite, the cases, the configurations and the run directory are checked. */
interface Checked {
  readonly suite: PanelSuite
  /** The cases the flags select, in the suite's order. */
  readonly selected: readonly PanelCase[]
  readonly loaded: readonly LoadedConfiguration[]
  /** Every case of the suite by its id, the unselected ones too: a record of an earlier run may name one. */
  readonly byId: ReadonlyMap<string, PanelCase>
  /** The directory of the clones as `--clones` gave it; none for `--report-only`, which reads no clone. */
  readonly clones: string | undefined
  /** What reading the selected cases from their clones found: their changes, and the cases whose clone lacks something. */
  readonly read: PanelCheck
  /** The run directory as the plan names it: `--out` as given, or the default. */
  readonly directory: string
  /** The run directory as a path. */
  readonly out: string
  readonly state: RunState
  /** What `run.json` holds, or will hold. */
  readonly runFile: RunFile
}

/** The directory of the clones the run reads: none for `--report-only`, which reads none, and for any other run the one `--clones` names. */
function clonesOf(options: BenchOptions): string | undefined {
  if (options.reportOnly) return undefined
  if (options.clones === undefined) throw usageIssue('--clones', CLONES_REQUIRED)
  return options.clones
}

/** The configurations as the validation sees them: each one's quorum and `send`, named by its file's base name, and by its number alone when it has no file, as a progress line names it. */
function panelConfigurations(loaded: readonly LoadedConfiguration[]): PanelConfiguration[] {
  return loaded.map(({ path, config, quorum }) => ({
    name: path === undefined
      ? undefined
      : basename(path),
    quorum,
    send: config.send,
  }))
}

/** The selected cases read from the clones under `clones`, each once, and checked against every configuration; the issues of `label`'s `suite.yaml` are thrown at once. */
function readClones(io: CliIO, label: string, clones: string, suite: PanelSuite, selected: readonly PanelCase[], loaded: readonly LoadedConfiguration[]): Promise<PanelCheck> {
  const reader = openClones(resolve(io.cwd, clones), {
    env: io.env,
    platform: io.platform ?? process.platform,
    signal: io.signal,
    git: io.git,
  })
  return checkPanelCases(suite, selected, reader, panelConfigurations(loaded), { label, signal: io.signal })
}

/** The run file a run holds: the panel kind, the suite's identity (the scoring hash the run began with kept when it is resumed) and each configuration's panel fingerprint. */
function runFileOf(suite: PanelSuite, state: RunState, salt: string, configurations: readonly RunConfiguration[]): RunFile {
  return {
    format: RUN_FORMAT,
    kind: 'panel',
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
}

/**
 * Check everything a run depends on before its first call, and write nothing: the cases, the configurations
 * (loaded and built), the run directory, that the run it holds, if any, is this one, and, unless `--report-only`,
 * each selected case read from its clone and checked against each configuration. The fingerprints are keyed
 * with the salt of the run being resumed, else a new one.
 */
async function check(io: CliIO, options: BenchOptions, suite: PanelSuite): Promise<Checked> {
  const clones = clonesOf(options)
  const selected = selectCases(suite.cases, options.cases)
  const loaded = await loadConfigurations(io, options, REPOSITORY_MESSAGE)
  const directory = options.out ?? `quorum-bench/${suite.name}`
  const out = resolve(io.cwd, directory)
  const state = await inspectRunDir(out)
  if (options.reportOnly && state.kind !== 'run') throw usageIssue('--out', 'holds no run, so --report-only has nothing to report')
  const salt = state.kind === 'run'
    ? state.run.salt
    : newSalt()
  const configurations = loaded.map(({ path, config }): RunConfiguration => ({
    path: path ?? null,
    fingerprint: fingerprint(config, salt, 'panel'),
  }))
  const duplicates = duplicateIssues(configurations, SAME_PANEL)
  if (duplicates.length > 0) throw new ConfigError(duplicates)
  const runFile = runFileOf(suite, state, salt, configurations)
  if (state.kind === 'run') {
    const differences = runDifferences(state.run, runFile)
    if (differences.length > 0) throw new ConfigError(differences)
  }
  const read = clones === undefined
    ? NOTHING_READ
    : await readClones(io, options.suite, clones, suite, selected, loaded)
  return {
    suite,
    selected,
    loaded,
    byId: new Map(suite.cases.map(suiteCase => [suiteCase.id, suiteCase])),
    clones,
    read,
    directory,
    out,
    state,
    runFile,
  }
}

/** `record` scored against its case, and kept in `scores` under its key, replacing an earlier record of the same judgment. */
function keepScore(scores: Map<string, JudgmentScore>, record: JudgmentRecord, suiteCase: PanelCase): JudgmentScore {
  const scored = judgmentScore(record, suiteCase)
  scores.set(judgmentKey(record.fingerprint, record.case, record.trial, record.arm), scored)
  return scored
}

/**
 * The score of every judgment the run being resumed holds, by `judgmentKey`, and what the read found of the
 * file (where its valid lines end and how long it was, which `openRecords` checks). A line that names a
 * configuration the run does not have, or a case the suite does not have, refuses the run directory. A
 * last line a killed run cut short is not scored, and says so. A new run holds nothing.
 */
async function readScores(io: CliIO, { byId, out, state, runFile }: Checked): Promise<{ readonly scores: Map<string, JudgmentScore>, readonly records: ReadSizes }> {
  const scores = new Map<string, JudgmentScore>()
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
    keepScore(scores, record, suiteCase)
    return undefined
  }, parseJudgment)
  if (read.torn) writeLines(io.stderr, [TORN_LINE])
  return {
    scores,
    records: { validBytes: read.validBytes, bytes: read.bytes },
  }
}

/** The clones line of the plan, and a line for each commit to fetch: none for a run that reads no clone. */
function clonesLines(clones: string | undefined, selected: readonly PanelCase[], missing: readonly MissingCase[]): string[] {
  if (clones === undefined) return []
  const ready = `Clones under ${clones}: ${selected.length - missing.length} of ${selected.length} cases ready`
  const fetches = fetchesOf(missing)
  return fetches.length === 0
    ? [ready]
    : [
        `${ready}; to fetch:`,
        ...fetches.map(({ repo, commit, depth }) => `  ${repo} ${commit} ${depth}`),
      ]
}

/** The plan a run prints before its first call; `rescored` adds the line that says its recorded judgments are scored again. */
function planLines(plan: {
  readonly checked: Checked
  readonly trials: number
  readonly planned: number
  readonly recorded: number
  readonly toRun: number
  readonly again: number
  readonly jobs: number
}): string[] {
  const { checked: { suite, selected, loaded, clones, read, directory, runFile }, trials, planned, recorded, toRun, again, jobs } = plan
  const trueCases = selected.filter(({ label }) => label).length
  return [
    `Suite ${suite.name} (a panel suite): ${selected.length} of ${suite.cases.length} cases, ${plural(trueCases, 'true finding')} and ${plural(selected.length - trueCases, 'false one')}`,
    ...clonesLines(clones, selected, read.missing),
    'Configurations:',
    ...loaded.flatMap(({ path, config }, index) => [
      `  ${index + 1}. ${path ?? DEFAULT_CONFIGURATION}${loaded.length > 1 && index === 0
        ? ' (reference)'
        : ''}`,
      ...profileProviders(config).map(({ profile, panel }) => `     ${profile}: panel ${panel}`),
    ]),
    `Arms: ${ARMS.map(arm => ARM_WORDS[arm]).join(', ')}`,
    `Trials: ${trials}`,
    `Judgments: ${planned} planned, ${recorded} recorded, ${toRun} to run${again > 0
      ? ` (${again} of them again)`
      : ''}, at most ${jobs} at a time`,
    ...runFile.suite.scoringHash !== runFile.suite.firstScoringHash
      ? [RESCORED_LINE]
      : [],
    `Run directory: ${directory}`,
  ]
}

/**
 * One issue for each selected case whose clone lacks something, each at the case's place in `suite.yaml`: the
 * clone itself, or its commit. A run refuses these before it writes anything; the dry run lists what to fetch.
 */
function missingIssues(missing: readonly MissingCase[], label: string): ConfigIssue[] {
  return missing.map(({ index, what, fetch }) => {
    // The schema held every `repo` to a place under the clones.
    const { host, owner, name } = clonePlace(fetch.repo) as NonNullable<ReturnType<typeof clonePlace>>
    return {
      path: configPath(['cases', index], `${label}/suite.yaml`),
      message: what === 'clone'
        ? `no clone of ${fetch.repo} at ${host}/${owner}/${name} under --clones: ${FETCH_ADVICE}`
        : `the clone of ${fetch.repo} lacks the commit ${fetch.commit}${fetch.depth === 2
          ? ' or its parent'
          : ''}: ${FETCH_ADVICE}`,
    }
  })
}

/** Where the panel left a judgment's finding, as its progress line puts it. */
function verdictWords({ status, keptVotes, totalVotes, failedVotes }: JudgmentScore): string {
  switch (status) {
    case 'kept':
      return `kept by ${keptVotes} of ${totalVotes} lenses`
    case 'discarded':
      return `discarded, kept by ${keptVotes} of ${totalVotes} lenses`
    default:
      return `unreviewed, ${failedVotes} of ${totalVotes} votes failed`
  }
}

/** The progress line of a judgment that was recorded, after `[<n>/<total>] trial <t>, case <id>, <configuration label>, arm <arm>: `: the case's label, the verdict, the gaps when it has some, and its latency written as a person reads a duration. */
function recordedText(record: JudgmentRecord, suiteCase: PanelCase, score: JudgmentScore): string {
  const gaps = record.result.meta.incomplete.length
  return `a ${suiteCase.label
    ? 'true'
    : 'false'} finding, ${verdictWords(score)}${gaps > 0
    ? `; ${plural(gaps, 'gap')}`
    : ''}; ${durationText(record.latencyMs)}`
}

/** What `execute` runs: the checked run, the scores of the judgments already recorded, what the read of `results.jsonl` found, the judgments to run and how many at once. */
interface Execution {
  readonly checked: Checked
  readonly scores: Map<string, JudgmentScore>
  readonly records: ReadSizes
  readonly toRun: readonly BenchJudgment[]
  readonly jobs: number
  readonly maxRunTokens: number | undefined
}

/**
 * Write `run.json` (see `writeRun`), open `results.jsonl` and run the judgments of `toRun`, each recorded as it
 * resolves and each reported with its progress line. The order matters: `writeRun` renames over any run.json and
 * `withRecords` cuts results.jsonl to the bytes the read found valid, so a run being resumed has been read before either.
 */
async function execute(io: CliIO, { checked, scores, records, toRun, jobs, maxRunTokens }: Execution): Promise<RunReviewsOutcome> {
  const { suite, loaded, byId, read, out, runFile } = checked
  await writeRun(checked)
  let finished = 0
  return withRecords(out, records, append => runJudgments({
    suite,
    changes: read.changes,
    configurations: loaded.map(({ config }, index) => ({ config, fingerprint: runFile.configurations[index].fingerprint })),
    judgments: toRun,
    jobs,
    maxRunTokens,
    env: io.env,
    signal: io.signal,
    append,
    events: (event) => {
      finished += 1
      const { trial, caseId, configuration, arm } = event.judgment
      const suiteCase = byId.get(caseId)
      // The plan is made from the selected cases, which `byId` holds, so a judgment never names another.
      if (suiteCase === undefined) throw new Error(UNPLANNED_CASE)
      const text = event.type === 'recorded'
        ? recordedText(event.record, suiteCase, keepScore(scores, event.record, suiteCase))
        : `failed: ${errorMessage(event.error)}`
      writeLines(io.stderr, [`[${finished}/${toRun.length}] trial ${trial}, case ${caseId}, ${configurationLabel(configuration, loaded[configuration].path)}, arm ${ARM_WORDS[arm]}: ${text}`])
    },
  }))
}

/** Build the report from the scores, write `report.md` and `report.json` into the run directory, and print the Markdown. */
async function writeReports(io: CliIO, { selected, out, runFile }: Checked, trials: number, scores: ReadonlyMap<string, JudgmentScore>): Promise<void> {
  const report = buildPanelReport({
    suite: runFile.suite,
    quorum: VERSION,
    cases: selected,
    trials,
    arms: ARMS,
    configurations: runFile.configurations,
    scores,
  })
  const markdown = panelReportMarkdown(report)
  await writeAtomic(out, REPORT_MARKDOWN, markdown)
  await writeAtomic(out, REPORT_JSON, reportJson(report))
  io.stdout.write(markdown)
}

/**
 * One whole run of a panel suite: the checks, the plan, the judgments and the reports; what ends it early is thrown.
 * The order is the cases, the configurations (a `{ repository }` document refused), the run directory, the panel
 * fingerprints and their duplicates, `run.json` with `kind: 'panel'` and its differences, then, unless `--report-only`,
 * the clones read and each case checked against each configuration, then the records, the plan, the dry run's exit,
 * the refusal of a case whose clone lacks something, the judgments and the reports. A dry run lists what to fetch, and
 * exits 0 with the clones missing; a run writes nothing before it refuses one. Exits as a patch suite's run does.
 */
export async function benchPanel(io: CliIO, options: BenchOptions, suite: PanelSuite): Promise<number> {
  const checked = await check(io, options, suite)
  const { selected, loaded, runFile, read } = checked
  const { scores, records } = await readScores(io, checked)

  const trials = options.trials ?? suite.trials ?? 1
  const planned = planJudgments({
    trials,
    cases: selected.map(({ id }) => id),
    configurations: runFile.configurations.length,
    arms: ARMS,
  })
  const scoreOf = ({ configuration, caseId, trial, arm }: BenchJudgment): JudgmentScore | undefined => scores.get(judgmentKey(runFile.configurations[configuration].fingerprint, caseId, trial, arm))
  const toRun = options.reportOnly
    ? []
    : planned.filter((judgment) => {
        const recorded = scoreOf(judgment)
        return recorded === undefined || (options.retryIncomplete && recorded.incomplete)
      })

  writeLines(io.stderr, loaded.flatMap(({ path, warnings }, index) => warnings.map(warning => `warning: ${configurationLabel(index, path)}: ${warning}`)))
  writeLines(options.dryRun ? io.stdout : io.stderr, planLines({
    checked,
    trials,
    planned: planned.length,
    recorded: planned.filter(judgment => scoreOf(judgment) !== undefined).length,
    toRun: toRun.length,
    again: toRun.filter(judgment => scoreOf(judgment) !== undefined).length,
    jobs: options.jobs,
  }))
  if (options.dryRun) {
    writeLines(io.stdout, ['Dry run: no judgment was run, and nothing was written.'])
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
  if (read.missing.length > 0) throw new ConfigError(missingIssues(read.missing, options.suite))
  const outcome = await execute(io, {
    checked,
    scores,
    records,
    toRun,
    jobs: options.jobs,
    maxRunTokens: options.maxRunTokens,
  })
  await writeReports(io, checked, trials, scores)
  return outcomeExit(io, outcome, options.maxRunTokens, 'judgment')
}
