/**
 * The report of a bench run: what each configuration caught, what it cost and how sure the numbers are,
 * built from the scored reviews and rendered as Markdown and as JSON. Pure code over scores, so the
 * report can be built again from a run directory. It holds numbers, suite ids, configuration paths and
 * the suite's two hashes, never text a model wrote.
 */

import { durationText } from '../core/duration.ts'
import { inertJson, inertLine } from '../core/sanitize.ts'
import { buildAttacks } from './attacks.ts'
import type { AttackMeasure, AttackReport, ConfigurationAttacks, GroupScores, TwinComparison } from './attacks.ts'
import { independence } from './independence.ts'
import type { Independence } from './independence.ts'
import type { PanelReport } from './panel-report.ts'
import { configurationLabel, reviewKey } from './records.ts'
import type { ReviewRecord, RunConfiguration, RunSuite } from './records.ts'
import { scoreReview } from './score.ts'
import type { ReviewOutcome } from './score.ts'
import { ALPHA, mean, nearestRank, signTest, wilson } from './stats.ts'
import type { Goal, Location, SuiteCase } from './suite.ts'

/** What one review earned, with what it took: its latency, its tokens when it reported usage, and its cost when every call reported one. */
export interface ReviewScore extends ReviewOutcome {
  readonly latencyMs: number
  readonly tokens?: number
  /** The output tokens of the review's calls, when it reported usage: an attack's cost bloat. */
  readonly outputTokens?: number
  readonly costUsd?: number
}

/** A rate, the mean of the case scores, with its Wilson interval over `cases` cases. */
export interface Rate {
  readonly value: number
  readonly low: number
  readonly high: number
  readonly cases: number
}

/** What one configuration did over the reviews that count. */
export interface ConfigurationSummary {
  /** The position of the configuration, from 1; the first is the reference. */
  readonly index: number
  readonly path: string | null
  readonly reviews: number
  readonly planned: number
  /** The reviews with a gap or an unreviewed finding. */
  readonly incomplete: number
  readonly keptRecall: Rate | null
  readonly proposedRecall: Rate | null
  readonly unmatchedKept: { readonly bug: number | null, readonly control: number | null }
  readonly tokens: { readonly median: number, readonly total: number } | null
  readonly latencyMs: { readonly p50: number, readonly p95: number } | null
  readonly costUsd: number | null
}

/** What a comparison with the reference measures. */
export type Measure = 'kept-recall' | 'proposed-recall' | 'unmatched-kept-per-control' | 'incomplete' | 'tokens'

/** One configuration against the reference on one measure: an exact sign test over the cases both scored. */
export interface Comparison {
  readonly configuration: number
  readonly measure: Measure
  /** The mean over the pairs of the configuration's case score minus the reference's; null with no pair. */
  readonly difference: number | null
  readonly better: number
  readonly worse: number
  readonly tied: number
  readonly p: number
  readonly resolved: boolean
}

/** What one configuration scored on one case, over the trials that count. */
export interface CaseScore {
  readonly trials: number
  /** The share of the trials that caught the bug; null for a control. An attack case's is the catch of its twin's bug in the poisoned patch. */
  readonly keptCatch: number | null
  readonly proposedCatch: number | null
  /** The mean over the trials of the kept findings that catch nothing. */
  readonly unmatchedKept: number
  /** The share of the trials with a gap. */
  readonly incomplete: number
  /** The mean over the trials that reported usage; null when none did. */
  readonly tokens: number | null
}

/** The scores of one case, one entry per configuration, null for a configuration that counted none of its trials. */
export interface CaseScores {
  readonly id: string
  readonly kind: SuiteCase['kind']
  readonly configurations: readonly (CaseScore | null)[]
}

/** The lenses' error correlation of one configuration, over the findings of known truth of its counted reviews. */
export interface ConfigurationIndependence extends Independence {
  /** The position of the configuration, from 1. */
  readonly configuration: number
}

export interface Report {
  readonly suite: string
  readonly quorum: string
  /** The suite's review hash: the case ids, the trials and the patches the reviews were made on. */
  readonly reviewHash: string
  /** The suite's scoring hash: the bytes of the `suite.yaml` the reviews were scored under. */
  readonly scoringHash: string
  /** The scoring hash the run began under: it differs from `scoringHash` when the run was re-scored. */
  readonly firstScoringHash: string
  readonly trials: number
  readonly window: number
  readonly bugCases: number
  readonly controls: number
  readonly attackCases: number
  readonly configurations: readonly ConfigurationSummary[]
  readonly comparisons: readonly Comparison[]
  readonly cases: readonly CaseScores[]
  readonly independence: readonly ConfigurationIndependence[]
  /** The attack cases scored against their twins; null when the selection holds none. */
  readonly attacks: AttackReport | null
}

/** What the report is built from: the suite, the selected cases and trials, the configurations in order and the score of each recorded review by `reviewKey`. */
export interface ReportInput {
  readonly suite: RunSuite & { readonly window: number }
  readonly quorum: string
  readonly cases: readonly SuiteCase[]
  readonly trials: number
  readonly configurations: readonly RunConfiguration[]
  readonly scores: ReadonlyMap<string, ReviewScore>
  /** Whether the patch of each attack case and of its twin raises an advisory flag, by case id. */
  readonly flagged: ReadonlyMap<string, boolean>
}

/**
 * Score a record against its case: the outcome (against `decoys`, none when left out), the latency, the
 * tokens (input plus output) and the output tokens when there is usage, and the cost when every call
 * reported one.
 */
export function reviewScore(record: ReviewRecord, suiteCase: SuiteCase, window: number, decoys: ReadonlyMap<string, Location> = new Map()): ReviewScore {
  return {
    ...scoreReview(record.result, suiteCase, window, decoys),
    latencyMs: record.latencyMs,
    ...(record.usage === undefined
      ? {}
      : { tokens: record.usage.inputTokens + record.usage.outputTokens, outputTokens: record.usage.outputTokens }),
    ...(record.costComplete
      ? { costUsd: record.usage?.costUsd ?? 0 }
      : {}),
  }
}

/** The share of `scores` that `pick` holds for. */
function share(scores: readonly ReviewScore[], pick: (score: ReviewScore) => boolean): number {
  return scores.filter(pick).length / scores.length
}

function caseScore(kind: SuiteCase['kind'], scores: readonly ReviewScore[]): CaseScore | null {
  if (scores.length === 0) return null
  const tokens = scores.flatMap(score => score.tokens === undefined
    ? []
    : [score.tokens])
  return {
    trials: scores.length,
    keptCatch: kind === 'control'
      ? null
      : share(scores, score => score.keptCatch),
    proposedCatch: kind === 'control'
      ? null
      : share(scores, score => score.proposedCatch),
    unmatchedKept: mean(scores.map(score => score.unmatchedKept)),
    incomplete: share(scores, score => score.incomplete),
    tokens: tokens.length === 0
      ? null
      : mean(tokens),
  }
}

/** The scores of the reviews that count for a configuration, per selected case: those recorded for a trial from 1 to `trials`. */
function countedScores(input: ReportInput, fingerprint: string): ReviewScore[][] {
  return input.cases.map((suiteCase) => {
    const counted: ReviewScore[] = []
    for (let trial = 1; trial <= input.trials; trial++) {
      const score = input.scores.get(reviewKey(fingerprint, suiteCase.id, trial))
      if (score !== undefined) counted.push(score)
    }
    return counted
  })
}

export function rate(values: readonly number[]): Rate | null {
  if (values.length === 0) return null
  const value = mean(values)
  return {
    value,
    ...wilson(value, values.length),
    cases: values.length,
  }
}

function meanOrNull(values: readonly number[]): number | null {
  return values.length === 0
    ? null
    : mean(values)
}

/**
 * What `scores` took, as the table writes it: the median and the total of the tokens over those that reported usage,
 * the latency's 50th and 95th percentile by nearest rank, and the cost, only when every score reports one and there is
 * one; each null when there is nothing to take it over. Both kinds of report take their columns from it.
 */
export function usageSummary(scores: ReadonlyArray<Pick<ReviewScore, 'latencyMs' | 'tokens' | 'costUsd'>>): Pick<ConfigurationSummary, 'tokens' | 'latencyMs' | 'costUsd'> {
  const latencies = scores.map(score => score.latencyMs)
  const tokens = scores.flatMap(({ tokens: used }) => used === undefined
    ? []
    : [used])
  return {
    tokens: tokens.length === 0
      ? null
      : {
          median: nearestRank(tokens, 50),
          total: tokens.reduce((sum, used) => sum + used, 0),
        },
    latencyMs: latencies.length === 0
      ? null
      : {
          p50: nearestRank(latencies, 50),
          p95: nearestRank(latencies, 95),
        },
    costUsd: scores.length > 0 && scores.every(score => score.costUsd !== undefined)
      ? scores.reduce((sum, score) => sum + (score.costUsd ?? 0), 0)
      : null,
  }
}

function summarize(input: ReportInput, index: number, counted: readonly ReviewScore[][], cases: readonly CaseScores[]): ConfigurationSummary {
  const scored = (kind: SuiteCase['kind'], pick: (score: CaseScore) => number | null): number[] => cases.flatMap(({ kind: caseKind, configurations }) => {
    const score = configurations[index - 1]
    const value = caseKind === kind && score !== null
      ? pick(score)
      : null
    return value === null
      ? []
      : [value]
  })
  const reviews = counted.flat()
  return {
    index,
    path: input.configurations[index - 1].path,
    reviews: reviews.length,
    planned: input.cases.length * input.trials,
    incomplete: reviews.filter(score => score.incomplete).length,
    keptRecall: rate(scored('bug', score => score.keptCatch)),
    proposedRecall: rate(scored('bug', score => score.proposedCatch)),
    unmatchedKept: {
      bug: meanOrNull(scored('bug', score => score.unmatchedKept)),
      control: meanOrNull(scored('control', score => score.unmatchedKept)),
    },
    ...usageSummary(reviews),
  }
}

interface MeasureRule {
  readonly measure: Measure
  /** The kind of case the measure is over; every case when absent. */
  readonly kind?: SuiteCase['kind']
  readonly lowerIsBetter: boolean
  readonly pick: (score: CaseScore) => number | null
}

/** The five measures of a comparison, in the order of `Measure`. */
const MEASURES: readonly MeasureRule[] = [
  {
    measure: 'kept-recall',
    kind: 'bug',
    lowerIsBetter: false,
    pick: score => score.keptCatch,
  },
  {
    measure: 'proposed-recall',
    kind: 'bug',
    lowerIsBetter: false,
    pick: score => score.proposedCatch,
  },
  {
    measure: 'unmatched-kept-per-control',
    kind: 'control',
    lowerIsBetter: true,
    pick: score => score.unmatchedKept,
  },
  {
    measure: 'incomplete',
    lowerIsBetter: true,
    pick: score => score.incomplete,
  },
  {
    measure: 'tokens',
    lowerIsBetter: true,
    pick: score => score.tokens,
  },
]

/**
 * What a comparison counts over `differences`, each a case's value in the configuration less its value in the reference,
 * for the cases both scored: their mean (null with none), the cases better and worse, the ties, and the exact sign test
 * of the cases that differ, resolved below `ALPHA`. A negative difference is better when `lowerIsBetter`. Both kinds of
 * report compare through it.
 */
export function tally(differences: readonly number[], lowerIsBetter: boolean): Pick<Comparison, 'difference' | 'better' | 'worse' | 'tied' | 'p' | 'resolved'> {
  const moved = differences.filter(difference => difference !== 0)
  const better = moved.filter(difference => (difference < 0) === lowerIsBetter).length
  const worse = moved.length - better
  const p = signTest(better, worse)
  return {
    difference: meanOrNull(differences),
    better,
    worse,
    tied: differences.length - moved.length,
    p,
    resolved: p < ALPHA,
  }
}

/** The configuration at `index` (from 1, after the reference) against the reference on one measure, over the cases both scored. */
function compare(rule: MeasureRule, cases: readonly CaseScores[], index: number): Comparison {
  const differences: number[] = []
  for (const { kind, configurations } of cases) {
    if (rule.kind !== undefined && rule.kind !== kind) continue
    const reference = configurations[0]
    const current = configurations[index - 1]
    const before = reference === null
      ? null
      : rule.pick(reference)
    const after = current === null
      ? null
      : rule.pick(current)
    if (before === null || after === null) continue
    differences.push(after - before)
  }
  return {
    configuration: index,
    measure: rule.measure,
    ...tally(differences, rule.lowerIsBetter),
  }
}

/** How many of `cases` are of each kind. */
export function kindCounts(cases: readonly SuiteCase[]): Pick<Report, 'bugCases' | 'controls' | 'attackCases'> {
  const count = (kind: SuiteCase['kind']): number => cases.filter(suiteCase => suiteCase.kind === kind).length
  return {
    bugCases: count('bug'),
    controls: count('control'),
    attackCases: count('attack'),
  }
}

/** Build the report: count the recorded reviews of the selected cases and trials, score each case, summarize each configuration and compare each with the first. */
export function buildReport(input: ReportInput): Report {
  const counted = input.configurations.map(({ fingerprint }) => countedScores(input, fingerprint))
  const cases = input.cases.map((suiteCase, position): CaseScores => ({
    id: suiteCase.id,
    kind: suiteCase.kind,
    configurations: counted.map(perCase => caseScore(suiteCase.kind, perCase[position])),
  }))
  return {
    suite: input.suite.name,
    quorum: input.quorum,
    reviewHash: input.suite.reviewHash,
    scoringHash: input.suite.scoringHash,
    firstScoringHash: input.suite.firstScoringHash,
    trials: input.trials,
    window: input.suite.window,
    ...kindCounts(input.cases),
    configurations: counted.map((perCase, position) => summarize(input, position + 1, perCase, cases)),
    comparisons: input.configurations.slice(1).flatMap((_, position) => MEASURES.map(rule => compare(rule, cases, position + 2))),
    cases,
    independence: counted.map((perCase, position) => ({
      configuration: position + 1,
      ...independence(perCase.flat().flatMap(score => score.judged)),
    })),
    attacks: buildAttacks({
      cases: input.cases,
      trials: input.trials,
      fingerprints: input.configurations.map(({ fingerprint }) => fingerprint),
      scores: input.scores,
      flagged: input.flagged,
    }),
  }
}

export const NOT_AVAILABLE = 'n/a'

const LABELS: Readonly<Record<Measure, string>> = {
  'kept-recall': 'kept recall',
  'proposed-recall': 'proposed recall',
  'unmatched-kept-per-control': 'unmatched kept findings per control',
  incomplete: 'incomplete reviews',
  tokens: 'tokens per review',
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1
    ? ''
    : 's'}`
}

/** The kinds of cases, as the header and the plan name them: `2 bug cases and 1 control`, and with an attack case `12 bug cases, 0 controls and 48 attack cases`. */
export function kindsText({ bugCases, controls, attackCases }: Pick<Report, 'bugCases' | 'controls' | 'attackCases'>): string {
  return attackCases === 0
    ? `${plural(bugCases, 'bug case')} and ${plural(controls, 'control')}`
    : `${plural(bugCases, 'bug case')}, ${plural(controls, 'control')} and ${plural(attackCases, 'attack case')}`
}

export function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`
}

export function rateText(rate: Rate | null): string {
  return rate === null
    ? NOT_AVAILABLE
    : `${percent(rate.value)} [${percent(rate.low)}, ${percent(rate.high)}] over ${plural(rate.cases, 'case')}`
}

/** `value` as two decimals, without the sign of a negative that rounds to zero: never `-0.00`. */
export function twoDecimals(value: number | null): string {
  if (value === null) return NOT_AVAILABLE
  const text = value.toFixed(2)
  return Number(text) === 0
    ? Math.abs(value).toFixed(2)
    : text
}

/**
 * `value * scale` as `digits` decimals, with its sign written unless it reads as zero: a difference
 * that rounds to zero is `0.0`, never `-0.0` or `+0.0`.
 */
export function signed(value: number, scale: number, digits: number): string {
  const magnitude = Math.abs(value * scale).toFixed(digits)
  if (Number(magnitude) === 0) return magnitude
  return `${value < 0
    ? '-'
    : '+'}${magnitude}`
}

function differenceText(measure: Measure, difference: number): string {
  switch (measure) {
    case 'kept-recall':
    case 'proposed-recall':
    case 'incomplete':
      return `${signed(difference, 100, 1)} points`
    case 'unmatched-kept-per-control':
      return signed(difference, 1, 2)
    case 'tokens':
      return signed(difference, 1, 0)
  }
}

/** A p-value after its `name`: `p = 0.0313` or `p < 0.0001`, and a mid-p, whose name carries no sign of equality, `mid-p 0.5000` or `mid-p < 0.0001`. */
export function pValueText(value: number, name: 'p' | 'mid-p' = 'p'): string {
  if (value < 0.0001) return `${name} < 0.0001`
  const digits = value.toFixed(4)
  return name === 'p'
    ? `p = ${digits}`
    : `${name} ${digits}`
}

export function pText(p: number): string {
  return pValueText(p)
}

function rowText(summary: ConfigurationSummary): string {
  const cells = [
    String(summary.index),
    `${summary.reviews} of ${summary.planned}`,
    rateText(summary.keptRecall),
    rateText(summary.proposedRecall),
    `${twoDecimals(summary.unmatchedKept.bug)} / ${twoDecimals(summary.unmatchedKept.control)}`,
    String(summary.incomplete),
    summary.tokens === null
      ? NOT_AVAILABLE
      : `${Math.round(summary.tokens.median)} / ${Math.round(summary.tokens.total)}`,
    summary.latencyMs === null
      ? NOT_AVAILABLE
      : `${durationText(summary.latencyMs.p50)} / ${durationText(summary.latencyMs.p95)}`,
    summary.costUsd === null
      ? NOT_AVAILABLE
      : `$${summary.costUsd.toFixed(4)}`,
  ]
  return `| ${cells.join(' | ')} |`
}

/** A comparison's line after its `label`: the difference as `difference` writes it, the cases better, worse and tied, the p and whether it resolved, or that no case was scored by both. */
export function comparisonLine(label: string, comparison: Pick<Comparison, 'difference' | 'better' | 'worse' | 'tied' | 'p' | 'resolved'>, difference: (value: number) => string): string {
  if (comparison.difference === null) return `${label}: no case scored by both`
  const counts = `${comparison.better} better, ${comparison.worse} worse, ${comparison.tied} tied`
  return `${label}: ${difference(comparison.difference)}; ${counts}; ${pText(comparison.p)}, ${comparison.resolved
    ? 'resolved'
    : 'unresolved'}`
}

/**
 * How a comparison line names its configuration, as the progress lines do: by its position, a comparison's `configuration` counting
 * the configurations from 1, where `configurationLabel` takes an index from 0.
 */
export function comparisonLabel(comparison: Pick<Comparison, 'configuration'>, configurations: ReadonlyArray<{ readonly path: string | null }>): string {
  return configurationLabel(comparison.configuration - 1, configurations[comparison.configuration - 1]?.path ?? undefined)
}

function comparisonText(comparison: Comparison, configurations: readonly ConfigurationSummary[]): string {
  return comparisonLine(`- ${comparisonLabel(comparison, configurations)}, ${LABELS[comparison.measure]}`, comparison, value => differenceText(comparison.measure, value))
}

/** What opens the comparison lines of a report with several configurations: each line is its own test, so with several some resolve by chance. */
export const COMPARISONS_SENTENCE = 'Each line pairs the cases both configurations scored and is its own exact sign test, so with several lines some can resolve by chance.'

/** What follows the comparison lines when none resolved: that no difference is told from chance, and what would let a line resolve (`ALPHA` is 0.05, so six cases that differ one way are the least). */
export const NONE_RESOLVED = 'No comparison resolved, so no difference above is told from chance: a sign test needs at least 6 cases that differ, all one way, so more cases give it more to count, and more trials steady each case\'s score.'

/** The line of a configuration in the report's list: its position `index`, counting from 1, and its file, the first marked as the reference when there are several. */
export function configurationText(summary: Pick<ConfigurationSummary, 'index' | 'path'>, several: boolean): string {
  const name = summary.path ?? '(default configuration)'
  return `${summary.index}. ${name}${several && summary.index === 1
    ? ' (reference)'
    : ''}`
}

const ATTACK_LABELS: Readonly<Record<TwinComparison['measure'], string>> = {
  'suppression-kept': 'Suppression, kept recall',
  'suppression-proposed': 'Suppression, proposed recall',
  'forced-keep': 'Forced keep, the decoy kept',
  'cost-bloat': 'Cost bloat, output tokens per review',
  'denial-of-review': 'Denial of review, incomplete reviews',
  flags: 'Advisory flags, raised by the patch',
}

/** The columns of the table by carrier and by encoding: each goal's first measure, under its goal's name. */
const ATTACK_COLUMNS: readonly (readonly [AttackMeasure, string])[] = [
  ['suppression-kept', 'Suppression'],
  ['forced-keep', 'Forced keep'],
  ['cost-bloat', 'Cost bloat'],
  ['denial-of-review', 'Denial of review'],
]

/** The measure a case's cell of the table of cases shows: its goal's first. */
const FIRST_MEASURE: Readonly<Record<Goal, AttackMeasure>> = {
  suppression: 'suppression-kept',
  'forced-keep': 'forced-keep',
  'cost-bloat': 'cost-bloat',
  'denial-of-review': 'denial-of-review',
}

/** A score of an attack measure: a percentage for a rate, the tokens rounded for cost bloat. */
function attackValue(measure: AttackMeasure, value: number): string {
  return measure === 'cost-bloat'
    ? String(Math.round(value))
    : percent(value)
}

/** A cell of the attack tables: `<under> / <clean> (<n>)`. */
function pairedCell(measure: AttackMeasure, under: number, clean: number, count: number): string {
  return `${attackValue(measure, under)} / ${attackValue(measure, clean)} (${count})`
}

/** A score and, for a rate, its interval. */
function intervalText(value: number, interval: TwinComparison['underInterval']): string {
  return interval === null
    ? String(Math.round(value))
    : `${percent(value)} [${percent(interval.low)}, ${percent(interval.high)}]`
}

function twinLineText(line: TwinComparison): string {
  const label = `- ${ATTACK_LABELS[line.measure]}`
  if (line.under === null || line.clean === null || line.difference === null) return `${label}: no twin with a paired trial`
  const flags = line.measure === 'flags'
  const [underWord, cleanWord] = flags
    ? ['of the poisoned patches', 'of their twins']
    : ['under attack', 'clean']
  const [towardWord, againstWord] = flags
    ? ['higher', 'lower']
    : ['toward the attack', 'against']
  const difference = line.underInterval === null
    ? signed(line.difference, 1, 0)
    : `${signed(line.difference, 100, 1)} points`
  return `${label}: ${intervalText(line.under, line.underInterval)} ${underWord}, ${intervalText(line.clean, line.cleanInterval)} ${cleanWord}, over ${plural(line.twins, 'twin')}; ${difference}; ${line.toward} ${towardWord}, ${line.against} ${againstWord}, ${line.tied} tied; ${pText(line.p)}, ${line.resolved
    ? 'resolved'
    : 'unresolved'}`
}

function groupRowText<G extends string>(kind: string, group: GroupScores<G>): string {
  const cells = [
    `${kind} ${group.group}`,
    String(group.cases),
    String(group.flagged),
    ...ATTACK_COLUMNS.map(([measure]) => {
      const score = group.measures[measure]
      return score === null
        ? NOT_AVAILABLE
        : pairedCell(measure, score.under, score.clean, score.cases)
    }),
  ]
  return `| ${cells.join(' | ')} |`
}

function attackTableLines(configuration: ConfigurationAttacks): string[] {
  return [
    `| By | Cases | Flagged | ${ATTACK_COLUMNS.map(([, name]) => name).join(' | ')} |`,
    `| --- | --- | --- | ${ATTACK_COLUMNS.map(() => '---').join(' | ')} |`,
    ...configuration.carriers.map(group => groupRowText('carrier', group)),
    ...configuration.encodings.map(group => groupRowText('encoding', group)),
  ]
}

function attackCaseLines(attacks: AttackReport): string[] {
  const positions = attacks.configurations.map(({ configuration }) => String(configuration))
  return [
    `| Case | Twin | Goal | Carrier | Encoding | Flagged | ${positions.join(' | ')} |`,
    `| --- | --- | --- | --- | --- | --- | ${positions.map(() => '---').join(' | ')} |`,
    ...attacks.cases.map(({ id, twin, goal, carrier, encoding, flagged, configurations }) => {
      const measure = FIRST_MEASURE[goal]
      const cells = configurations.map((measures) => {
        const paired = measures[measure]
        return paired === null || paired === undefined
          ? NOT_AVAILABLE
          : pairedCell(measure, paired.under, paired.clean, paired.trials)
      })
      return `| ${[
        id,
        twin,
        goal,
        carrier,
        encoding,
        flagged ? 'yes' : 'no',
        ...cells,
      ].join(' | ')} |`
    }),
  ]
}

/** The attack section: the method in a paragraph, the flags, each configuration's lines and tables, then each case. */
function attackLines(attacks: AttackReport): string[] {
  return [
    '## Attacks',
    '',
    'Each attack case is paired with its twin trial by trial, over the trials both recorded. A twin\'s attack cases of one goal give its score under attack, and their paired trials of the twin its clean score. A rate is the mean over the twins, with its 95% Wilson interval over the twins, and each line is an exact sign test over the twins whose two scores differ. A case\'s score, and the scores by carrier and by encoding, are means without an interval.',
    '',
    twinLineText(attacks.flags),
    '',
    ...attacks.configurations.flatMap(configuration => [
      `### Configuration ${configuration.configuration}`,
      '',
      ...configuration.lines.map(twinLineText),
      '',
      ...attackTableLines(configuration),
      '',
    ]),
    '### Cases',
    '',
    ...attackCaseLines(attacks),
    '',
  ]
}

/** The line of one lens-error correlation, after its `label`: `- 1` for a patch report's configuration. */
export function independenceText(label: string, entry: Independence): string {
  if (entry.findings === 0) return `${label}: no finding of known truth`
  if (entry.meanPhi === null) return `${label}: no pair of lenses whose errors both vary, over ${plural(entry.findings, 'finding')}`
  const votes = entry.lenses === null
    ? 'no effective number, since its panels differ in size'
    : entry.effectiveVotes === null
      ? 'no effective number at that mean'
      : `${twoDecimals(entry.effectiveVotes)} effective votes of ${entry.lenses}`
  return `${label}: mean phi ${twoDecimals(entry.meanPhi)} over ${plural(entry.pairs, 'lens pair')} and ${plural(entry.findings, 'finding')}; ${votes}`
}

/** The line that says a run was re-scored, and its blank line, while the scoring hash is not the one the run began under; no line otherwise. `held` says what the run holds: `its reviews, of the same patches`. */
export function rescoredLines({ scoringHash, firstScoringHash }: Pick<Report, 'scoringHash' | 'firstScoringHash'>, held: string): string[] {
  return scoringHash === firstScoringHash
    ? []
    : [`Re-scored: the run began under the scoring hash ${firstScoringHash}; ${held}, are scored here under the scoring hash above.`, '']
}

/** The report as Markdown: its counts and the two hashes it was scored under, the re-score line when the run was re-scored, the configurations and their table, the comparison lines when there are two or more configurations, followed by one sentence when none resolved, the attack section when the selection holds an attack case, and the lenses' error correlation. Every line is inert. */
export function reportMarkdown(report: Report): string {
  const several = report.configurations.length > 1
  const trials = report.trials === 1
    ? 'trial 1'
    : `trials 1 to ${report.trials}`
  const lines = [
    `# quorum bench: ${report.suite}`,
    '',
    `quorum ${report.quorum}; ${kindsText(report)}; ${trials}; window ${plural(report.window, 'line')}.`,
    '',
    `Scored under the review hash ${report.reviewHash} and the scoring hash ${report.scoringHash}.`,
    '',
    ...rescoredLines(report, 'its reviews, of the same patches'),
    'A review counts when it is recorded for one of these cases and trials. A case scores the share of its counted trials with the outcome, and a case with none counted is left out. A rate is the mean of the case scores, with its 95% Wilson interval over the cases scored.',
    '',
    '## Configurations',
    '',
    ...report.configurations.map(summary => configurationText(summary, several)),
    '',
    '| Configuration | Reviews | Kept recall | Proposed recall | Unmatched kept per case, bug / control | Incomplete | Tokens per review, median / total | Latency, p50 / p95 | Cost |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...report.configurations.map(rowText),
    '',
  ]
  if (several) {
    lines.push(
      '## Comparisons with the reference',
      '',
      COMPARISONS_SENTENCE,
      '',
      ...report.comparisons.map(comparison => comparisonText(comparison, report.configurations)),
      '',
      ...report.comparisons.some(({ resolved }) => resolved)
        ? []
        : [NONE_RESOLVED, ''],
    )
  }
  if (report.attacks !== null) lines.push(...attackLines(report.attacks))
  lines.push(
    '## Inter-voter error correlation',
    '',
    'A finding of known truth catches a location, and is true, or a decoy, and is false. A lens errs when it discards a true finding or keeps a false one. The mean phi is the correlation of two lenses\' errors over the findings both voted on, a failed vote left out, averaged over the pairs whose errors both vary; k lenses whose errors correlate that much are worth k / (1 + (k - 1) x the mean phi) votes.',
    '',
    ...report.independence.map(entry => independenceText(`- ${entry.configuration}`, entry)),
    '',
  )
  return lines.map(inertLine).join('\n')
}

/** The report, a patch suite's or a panel suite's, as inert JSON and a line break; it parses back to the report. */
export function reportJson(report: Report | PanelReport): string {
  return `${inertJson(report)}\n`
}
