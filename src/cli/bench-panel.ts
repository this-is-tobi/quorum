/**
 * The run of a panel suite in `quorum bench`: it judges each selected case's finding, in each arm, with every
 * configuration's panel alone, on the change read from a clone the person made under `--clones`, records each
 * judgment in a run directory it can resume, and reports the arms side by side. The `on` arm gives the votes
 * of the lenses that ask the related code of the case's clone, through the reader `clones.ts` opens with the
 * change. It ties the bench modules to the CLI as `bench.ts` does for a patch suite: the plan, the dry run's
 * clones and fetch lines, the refusals (a configuration that turns related code on among them), the progress
 * lines and the exit codes, and it never fetches, since reading a clone is `clones.ts`.
 */

import { resolve } from 'node:path'
import { ARM_WORDS, ARMS, checkPanelCases, fetchesOf } from '../bench/panel.ts'
import type { MissingCase, PanelCase, PanelCheck, PanelConfiguration, PanelSuite } from '../bench/panel.ts'
import { buildPanelReport, judgmentScore, panelReportMarkdown } from '../bench/panel-report.ts'
import type { JudgmentScore } from '../bench/panel-report.ts'
import { judgmentKey, parseJudgment } from '../bench/records.ts'
import type { JudgmentRecord } from '../bench/records.ts'
import { plural, reportJson } from '../bench/report.ts'
import { dryRunRetrieval, retrievalTotals } from '../bench/retrieval.ts'
import type { CaseRetrieval, RetrievalTotals } from '../bench/retrieval.ts'
import { REPORT_JSON, REPORT_MARKDOWN } from '../bench/run-dir.ts'
import type { ReadSizes } from '../bench/run-dir.ts'
import { planJudgments, runJudgments } from '../bench/runner.ts'
import type { BenchJudgment, RunReviewsOutcome } from '../bench/runner.ts'
import { writeAtomic } from '../config/load.ts'
import { configPath } from '../config/schema.ts'
import { ConfigError } from '../core/errors.ts'
import type { ConfigIssue } from '../core/errors.ts'
import type { RelatedCode } from '../core/types.ts'
import { VERSION } from '../core/version.ts'
import type { Location } from '../bench/suite.ts'
import { durationText, pathText, relatedLeftOutWords, relatedReasonWords, relatedWords } from '../report/lines.ts'
import { checkRun, configurationLabel, DEFAULT_CONFIGURATION, failedLines, loadConfigurations, progressLines, readRunScores, runSteps, selectCases, UNKNOWN_CASE, usageIssue, withRecords, writeLines, writeRun } from './bench-run.ts'
import type { BenchOptions, DuplicateWords, LoadedConfiguration, RunCheck } from './bench-run.ts'
import { openClones } from './clones.ts'
import type { CliIO } from './io.ts'
import { profileProviders } from './render.ts'

/** What a panel run says of a configuration it refuses: a document of the repository is no part of a panel suite, and the `on` arm turns related code on by itself, so a configuration's own switch would make every `off` judgment refuse for want of a reader. */
const REFUSALS = {
  repository: 'names a document of the repository, which a panel suite does not read: name the file with { file }',
  related: 'is on in the configuration, and a panel suite\'s arms turn related code on and off themselves: turn it off in the configuration',
}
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
  /** The run directory, its state and what `run.json` holds, or will hold. */
  readonly run: RunCheck
}

/** The directory of the clones the run reads: none for `--report-only`, which reads none, and for any other run the one `--clones` names. */
function clonesOf(options: BenchOptions): string | undefined {
  if (options.reportOnly) return undefined
  if (options.clones === undefined) throw usageIssue('--clones', CLONES_REQUIRED)
  return options.clones
}

/** The configurations as the validation sees them: each one's path, quorum and `send`, which its issues name it by as a progress line does. */
function panelConfigurations(loaded: readonly LoadedConfiguration[]): PanelConfiguration[] {
  return loaded.map(({ path, config, quorum }) => ({
    path,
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

/**
 * Check everything a run depends on before its first call, and write nothing: the cases, the configurations
 * (loaded and built), the run directory, that the run it holds, if any, is this one, and, unless `--report-only`,
 * each selected case read from its clone and checked against each configuration. The fingerprints are keyed
 * with the salt of the run being resumed, else a new one.
 */
async function check(io: CliIO, options: BenchOptions, suite: PanelSuite): Promise<Checked> {
  const clones = clonesOf(options)
  const selected = selectCases(suite.cases, options.cases)
  const loaded = await loadConfigurations(io, options, REFUSALS)
  const run = await checkRun(io, options, suite, loaded, 'panel', SAME_PANEL)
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
    run,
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
 * file (see `readRunScores`). A last line a killed run cut short is not scored, and says so. A new run holds nothing.
 */
async function readScores(io: CliIO, checked: Checked): Promise<{ readonly scores: Map<string, JudgmentScore>, readonly records: ReadSizes }> {
  const { byId, run } = checked
  const scores = new Map<string, JudgmentScore>()
  const records = await readRunScores(io, run, {
    parse: parseJudgment,
    keep: (record) => {
      const suiteCase = byId.get(record.case)
      if (suiteCase === undefined) return UNKNOWN_CASE
      keepScore(scores, record, suiteCase)
      return undefined
    },
    torn: TORN_LINE,
  })
  return { scores, records }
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
  readonly retrieval: readonly string[]
}): string[] {
  const { checked: { suite, selected, loaded, clones, read, run: { directory, runFile } }, trials, planned, recorded, toRun, again, jobs, retrieval } = plan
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
    ...retrieval,
    `Run directory: ${directory}`,
  ]
}

/** A location as a line writes it: its file as a column, then its lines. */
function placeWords({ file, start, end }: Location): string {
  return `${pathText(file)}:${start}-${end}`
}

/** What a configuration's retrieval recall comes to, after its label: the false cases and the locations reached, and the cases counted apart. */
function totalsWords({ eligible, reached, locations, reachedLocations, noCode, inChange }: RetrievalTotals): string {
  return `${reached} of ${plural(eligible, 'false case')} reached, ${reachedLocations} of ${plural(locations, 'location')}; ${noCode} refuted by no code, ${inChange} in the change`
}

/**
 * One case's line of the dry run, under its configuration's: `reached` with the refuting places an excerpt overlaps, or `not reached`, and, for both, every
 * excerpt a vote would be shown, each with its place and what it answers, a caller as well as a definition, then `left out` with the counts the rules left
 * out beside them when there are any, or `nothing` with the reasons the rules gave, so that the tuning can read from the second part whether the callers land on
 * calls, and from the third what the caps and the room cut.
 */
function caseWords({ id, status, reached, code }: CaseRetrieval & { readonly code: RelatedCode }): string {
  const left = relatedLeftOutWords(code)
  const shown = code.excerpts.length === 0
    ? `nothing (${relatedReasonWords(code)})`
    : `${relatedWords(code, [], pathText)}${left === undefined
      ? ''
      : `; left out ${left}`}`
  return status === 'reached'
    ? `    ${id}: reached ${reached.map(placeWords).join(', ')}; shown ${shown}`
    : `    ${id}: not reached; shown ${shown}`
}

/**
 * The lines of the plan that say how far the related code reaches the code that refutes each false case, worked out with no model for each configuration under
 * its own budgets: a header, and for each configuration one line with its label, and, with `perCase`, one line for each case that can be reached under it. None
 * when no selected case can be reached under any configuration, and for a run that read no clone.
 */
async function retrievalLines(io: CliIO, checked: Checked, perCase: boolean): Promise<string[]> {
  const { selected, loaded, read } = checked
  const found = await dryRunRetrieval(selected, read.changes, loaded.map(({ config, quorum }) => ({ config, quorum })), io.signal)
  const totals = found.map(retrievalTotals)
  if (totals.every(({ eligible }) => eligible === 0)) return []
  return [
    'Retrieval recall, with no model, at each configuration\'s budgets:',
    ...loaded.flatMap(({ path }, index) => [
      `  ${configurationLabel(index, path)}: ${totalsWords(totals[index])}`,
      // The cases whose related code was worked out, which are the ones that can be reached.
      ...perCase
        ? found[index].filter((entry): entry is CaseRetrieval & { readonly code: RelatedCode } => entry.code !== undefined).map(caseWords)
        : [],
    ]),
  ]
}

/**
 * One issue for each selected case whose clone lacks something, each at the case's place in `suite.yaml`: the
 * clone itself, or its commit. A run refuses these before it writes anything; the dry run lists what to fetch.
 */
function missingIssues(missing: readonly MissingCase[], label: string): ConfigIssue[] {
  return missing.map(({ index, what, place, fetch }) => ({
    path: configPath(['cases', index], `${label}/suite.yaml`),
    message: what === 'clone'
      ? `no clone of ${fetch.repo} at ${place.host}/${place.owner}/${place.name} under --clones: ${FETCH_ADVICE}`
      : `the clone of ${fetch.repo} lacks the commit ${fetch.commit}${fetch.depth === 2
        ? ' or its parent'
        : ''}: ${FETCH_ADVICE}`,
  }))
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
  const { suite, loaded, byId, read, run } = checked
  await writeRun(run)
  let finished = 0
  return withRecords(run.out, records, append => runJudgments({
    suite,
    changes: read.changes,
    configurations: loaded.map(({ config }, index) => ({ config, fingerprint: run.runFile.configurations[index].fingerprint })),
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
      const outcome = event.type === 'recorded'
        ? [
            recordedText(event.record, suiteCase, keepScore(scores, event.record, suiteCase)),
          ]
        : failedLines(event.error)
      writeLines(io.stderr, progressLines(`[${finished}/${toRun.length}] trial ${trial}, case ${caseId}, ${configurationLabel(configuration, loaded[configuration].path)}, arm ${ARM_WORDS[arm]}`, outcome))
    },
  }))
}

/** Build the report from the scores, write `report.md` and `report.json` into the run directory, and print the Markdown. */
async function writeReports(io: CliIO, { selected, run: { out, runFile } }: Checked, trials: number, scores: ReadonlyMap<string, JudgmentScore>): Promise<void> {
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
  const { selected, loaded, run, read } = checked
  const { scores, records } = await readScores(io, checked)

  const trials = options.trials ?? suite.trials ?? 1
  const retrieval = options.reportOnly
    ? []
    : await retrievalLines(io, checked, options.dryRun)
  const planned = planJudgments({
    trials,
    cases: selected.map(({ id }) => id),
    configurations: run.runFile.configurations.length,
    arms: ARMS,
  })
  const scoreOf = ({ configuration, caseId, trial, arm }: BenchJudgment): JudgmentScore | undefined => scores.get(judgmentKey(run.runFile.configurations[configuration].fingerprint, caseId, trial, arm))
  const toRun = options.reportOnly
    ? []
    : planned.filter((judgment) => {
        const recorded = scoreOf(judgment)
        return recorded === undefined || (options.retryIncomplete && recorded.incomplete)
      })

  return runSteps(io, options, {
    run,
    warnings: loaded.flatMap(({ path, warnings }, index) => warnings.map(warning => `warning: ${configurationLabel(index, path)}: ${warning}`)),
    plan: planLines({
      checked,
      trials,
      planned: planned.length,
      recorded: planned.filter(judgment => scoreOf(judgment) !== undefined).length,
      toRun: toRun.length,
      again: toRun.filter(judgment => scoreOf(judgment) !== undefined).length,
      jobs: options.jobs,
      retrieval,
    }),
    dryRun: 'Dry run: no judgment was run, and nothing was written.',
    noun: 'judgment',
    refuse: () => {
      if (read.missing.length > 0) throw new ConfigError(missingIssues(read.missing, options.suite))
    },
    execute: () => execute(io, {
      checked,
      scores,
      records,
      toRun,
      jobs: options.jobs,
      maxRunTokens: options.maxRunTokens,
    }),
    reports: () => writeReports(io, checked, trials, scores),
  })
}
