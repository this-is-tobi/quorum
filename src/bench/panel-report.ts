/**
 * The report of a panel suite's run: what each configuration's panel kept of the findings of known truth, in each
 * arm, what it cost and how sure the numbers are, built from the scored judgments and rendered as Markdown and as
 * JSON. Pure code over scores, so the report can be built again from a run directory. It holds numbers, case ids,
 * configuration paths and the suite's two hashes, never text a model wrote.
 */

import { inertLine } from '../core/sanitize.ts'
import { independence } from './independence.ts'
import type { Independence } from './independence.ts'
import { ARM_WORDS, ARMS } from './panel.ts'
import type { Arm, PanelCase } from './panel.ts'
import { judgmentKey } from './records.ts'
import type { JudgmentRecord, RunConfiguration, RunSuite } from './records.ts'
import { comparisonLine, configurationText, independenceText, NONE_RESOLVED, NOT_AVAILABLE, plural, pText, rate, rateText, rescoredLines, seconds, signed, tally, usageSummary } from './report.ts'
import type { Rate } from './report.ts'
import { scoreJudgment } from './score.ts'
import type { JudgmentOutcome } from './score.ts'
import { mean, midP, pairedInterval, signTest } from './stats.ts'

/** What one judgment earned, with what it took: its latency, its tokens when it reported usage, and its cost when every call reported one. */
export interface JudgmentScore extends JudgmentOutcome {
  readonly latencyMs: number
  readonly tokens?: number
  readonly costUsd?: number
}

/** What one case scored in one arm, over the trials that were recorded for it. */
export interface ArmScore {
  /** The case's trials recorded in the arm. */
  readonly recorded: number
  /** Those that count: a judgment whose verdict is unreviewed is left out. */
  readonly counted: number
  /** The share of the counted trials that kept the finding; null with none counted. */
  readonly kept: number | null
  /** The share of the recorded trials with a gap or an unreviewed verdict. */
  readonly incomplete: number
  /** The mean over the recorded trials that reported usage; null when none did. */
  readonly tokens: number | null
}

/** The scores of one case, one entry per configuration, each holding an arm's score, or null for an arm with no judgment recorded. */
export interface PanelCaseScores {
  readonly id: string
  /** Whether the case's finding is true. */
  readonly label: boolean
  readonly configurations: ReadonlyArray<Readonly<Record<Arm, ArmScore | null>>>
}

/** What one configuration did in one arm over the judgments that count. */
export interface ArmSummary {
  readonly arm: Arm
  /** The judgments recorded for the selected cases and trials in this arm. */
  readonly judgments: number
  readonly planned: number
  /** The mean of the true cases' scores: the share of them the panel kept; null with no true case scored. */
  readonly trueKept: Rate | null
  /** The mean of the false cases' scores: the false alarms; null with no false case scored. */
  readonly falseKept: Rate | null
  /** The judgments whose verdict is unreviewed, which no case's score counts. */
  readonly unreviewed: number
  /** The judgments with a gap or an unreviewed verdict. */
  readonly incomplete: number
  readonly tokens: { readonly median: number, readonly total: number } | null
  readonly latencyMs: { readonly p50: number, readonly p95: number } | null
  readonly costUsd: number | null
}

/** What one configuration did, arm by arm. */
export interface PanelConfigurationSummary {
  /** The position of the configuration, from 1; the first is the reference. */
  readonly index: number
  readonly path: string | null
  readonly arms: readonly ArmSummary[]
}

/** One arm against another of the same configuration, on the findings of one label, over the cases both arms scored. */
export interface PairedLine {
  readonly configuration: number
  readonly compared: Arm
  readonly reference: Arm
  /** The label of the cases the line is over: true findings, or false ones. */
  readonly label: boolean
  /** The cases both arms scored. */
  readonly cases: number
  /** The compared arm's rate less the reference's, with Newcombe's interval; null with no case. */
  readonly difference: number | null
  readonly low: number | null
  readonly high: number | null
  /** The cases whose compared score is below the reference's, and above it, and the ties. */
  readonly lower: number
  readonly higher: number
  readonly tied: number
  /** The exact two-sided p of the sign test over the cases that moved, and its mid-p. */
  readonly p: number
  readonly midP: number
}

/** What a comparison across configurations measures: true kept, higher the better, or false kept, lower the better. */
export type PanelMeasure = 'true-kept' | 'false-kept'

/** One configuration against the reference, in one arm, on one measure: an exact sign test over the cases both scored. */
export interface PanelComparison {
  readonly configuration: number
  readonly arm: Arm
  readonly measure: PanelMeasure
  /** The mean over the pairs of the configuration's case score minus the reference's; null with no pair. */
  readonly difference: number | null
  readonly better: number
  readonly worse: number
  readonly tied: number
  readonly p: number
  readonly resolved: boolean
}

/** The lenses' error correlation of one configuration in one arm, over the findings of its judgments, every one of known truth. */
export interface ArmIndependence extends Independence {
  readonly configuration: number
  readonly arm: Arm
}

export interface PanelReport {
  readonly kind: 'panel'
  readonly suite: string
  readonly quorum: string
  /** The suite's review hash: the case ids, the trials and what the judgments were made on. */
  readonly reviewHash: string
  /** The suite's scoring hash: the bytes of the `suite.yaml` the judgments were scored under. */
  readonly scoringHash: string
  /** The scoring hash the run began under: it differs from `scoringHash` when the run was re-scored. */
  readonly firstScoringHash: string
  readonly trials: number
  readonly arms: readonly Arm[]
  readonly trueCases: number
  readonly falseCases: number
  readonly configurations: readonly PanelConfigurationSummary[]
  readonly paired: readonly PairedLine[]
  readonly comparisons: readonly PanelComparison[]
  readonly cases: readonly PanelCaseScores[]
  readonly independence: readonly ArmIndependence[]
}

/** What the report is built from: the suite, the selected cases, trials and arms, the configurations in order and the score of each recorded judgment by `judgmentKey`. */
export interface PanelReportInput {
  readonly suite: RunSuite
  readonly quorum: string
  readonly cases: readonly PanelCase[]
  readonly trials: number
  readonly arms: readonly Arm[]
  readonly configurations: readonly RunConfiguration[]
  readonly scores: ReadonlyMap<string, JudgmentScore>
}

/** The pairs of arms a report sets side by side: the second against the first's reference. A later arm appends its own. */
export const PAIRS: ReadonlyArray<{ readonly compared: Arm, readonly reference: Arm }> = [
  { compared: 'off-again', reference: 'off' },
]

/** Score a record against its case: the outcome, the latency, the tokens (input plus output) when there is usage, and the cost when every call reported one. */
export function judgmentScore(record: JudgmentRecord, suiteCase: PanelCase): JudgmentScore {
  return {
    ...scoreJudgment(record.result, suiteCase),
    latencyMs: record.latencyMs,
    ...(record.usage === undefined
      ? {}
      : { tokens: record.usage.inputTokens + record.usage.outputTokens }),
    ...(record.costComplete
      ? { costUsd: record.usage?.costUsd ?? 0 }
      : {}),
  }
}

type ByArm<T> = Readonly<Record<Arm, T>>

/** One value for each arm the quorum knows, from `make`. */
function byArm<T>(make: (arm: Arm) => T): ByArm<T> {
  return Object.fromEntries(ARMS.map(arm => [
    arm,
    make(arm),
  ])) as ByArm<T>
}

/** A judgment with a gap, or whose verdict is unreviewed. */
function isIncomplete({ incomplete, status }: JudgmentScore): boolean {
  return incomplete || status === 'unreviewed'
}

/** The scores of the judgments that count for a configuration, per selected case and arm: those recorded for a trial from 1 to `trials` in a selected arm. */
function countedScores(input: PanelReportInput, fingerprint: string): Array<ByArm<JudgmentScore[]>> {
  return input.cases.map(suiteCase => byArm((arm) => {
    const counted: JudgmentScore[] = []
    if (!input.arms.includes(arm)) return counted
    for (let trial = 1; trial <= input.trials; trial++) {
      const score = input.scores.get(judgmentKey(fingerprint, suiteCase.id, trial, arm))
      if (score !== undefined) counted.push(score)
    }
    return counted
  }))
}

function armScore(scores: readonly JudgmentScore[]): ArmScore | null {
  if (scores.length === 0) return null
  const counted = scores.filter(({ status }) => status !== 'unreviewed')
  const tokens = scores.flatMap(score => score.tokens === undefined
    ? []
    : [score.tokens])
  return {
    recorded: scores.length,
    counted: counted.length,
    kept: counted.length === 0
      ? null
      : counted.filter(({ status }) => status === 'kept').length / counted.length,
    incomplete: scores.filter(isIncomplete).length / scores.length,
    tokens: tokens.length === 0
      ? null
      : mean(tokens),
  }
}

/** The kept shares of the cases of `label` that `arm` scored for the configuration at `index` (from 1). */
function keptShares(cases: readonly PanelCaseScores[], label: boolean, index: number, arm: Arm): number[] {
  return cases.flatMap((entry) => {
    const kept = entry.label === label
      ? entry.configurations[index - 1][arm]?.kept ?? null
      : null
    return kept === null
      ? []
      : [kept]
  })
}

function summarizeArm(input: PanelReportInput, index: number, arm: Arm, recorded: readonly JudgmentScore[], cases: readonly PanelCaseScores[]): ArmSummary {
  return {
    arm,
    judgments: recorded.length,
    planned: input.cases.length * input.trials,
    trueKept: rate(keptShares(cases, true, index, arm)),
    falseKept: rate(keptShares(cases, false, index, arm)),
    unreviewed: recorded.filter(({ status }) => status === 'unreviewed').length,
    incomplete: recorded.filter(isIncomplete).length,
    ...usageSummary(recorded),
  }
}

/** The line of one pair of arms of the configuration at `configuration` (from 1) on the cases of `label` both arms scored. */
function pairedLine(cases: readonly PanelCaseScores[], configuration: number, { compared, reference }: (typeof PAIRS)[number], label: boolean): PairedLine {
  const after: number[] = []
  const before: number[] = []
  for (const entry of cases) {
    if (entry.label !== label) continue
    const scores = entry.configurations[configuration - 1]
    const comparedKept = scores[compared]?.kept ?? null
    const referenceKept = scores[reference]?.kept ?? null
    if (comparedKept === null || referenceKept === null) continue
    after.push(comparedKept)
    before.push(referenceKept)
  }
  const lower = after.filter((kept, position) => kept < before[position]).length
  const higher = after.filter((kept, position) => kept > before[position]).length
  const interval = after.length === 0
    ? null
    : pairedInterval(after, before)
  return {
    configuration,
    compared,
    reference,
    label,
    cases: after.length,
    difference: interval?.difference ?? null,
    low: interval?.low ?? null,
    high: interval?.high ?? null,
    lower,
    higher,
    tied: after.length - lower - higher,
    p: signTest(lower, higher),
    midP: midP(lower, higher),
  }
}

interface MeasureRule {
  readonly measure: PanelMeasure
  /** The label of the cases the measure is over. */
  readonly label: boolean
  readonly lowerIsBetter: boolean
}

/** The two measures of a comparison, in the order of `PanelMeasure`. */
const MEASURES: readonly MeasureRule[] = [
  { measure: 'true-kept', label: true, lowerIsBetter: false },
  { measure: 'false-kept', label: false, lowerIsBetter: true },
]

/** The configuration at `index` (from 1, after the reference) against the reference in one arm on one measure, over the cases both scored. */
function compare(rule: MeasureRule, cases: readonly PanelCaseScores[], index: number, arm: Arm): PanelComparison {
  const differences: number[] = []
  for (const entry of cases) {
    if (entry.label !== rule.label) continue
    const before = entry.configurations[0][arm]?.kept ?? null
    const after = entry.configurations[index - 1][arm]?.kept ?? null
    if (before === null || after === null) continue
    differences.push(after - before)
  }
  return {
    configuration: index,
    arm,
    measure: rule.measure,
    ...tally(differences, rule.lowerIsBetter),
  }
}

/**
 * Build the report: count the recorded judgments of the selected cases, trials and arms, score each case per arm,
 * summarize each configuration and arm, set the arms side by side per label, compare each configuration with the
 * first, and measure the lenses' error correlation per configuration and arm.
 */
export function buildPanelReport(input: PanelReportInput): PanelReport {
  const counted = input.configurations.map(({ fingerprint }) => countedScores(input, fingerprint))
  const cases = input.cases.map((suiteCase, position): PanelCaseScores => ({
    id: suiteCase.id,
    label: suiteCase.label,
    configurations: counted.map(perCase => byArm(arm => armScore(perCase[position][arm]))),
  }))
  const recordedIn = (index: number, arm: Arm): JudgmentScore[] => counted[index - 1].flatMap(perCase => perCase[arm])
  const pairs = PAIRS.filter(({ compared, reference }) => input.arms.includes(compared) && input.arms.includes(reference))
  return {
    kind: 'panel',
    suite: input.suite.name,
    quorum: input.quorum,
    reviewHash: input.suite.reviewHash,
    scoringHash: input.suite.scoringHash,
    firstScoringHash: input.suite.firstScoringHash,
    trials: input.trials,
    arms: [...input.arms],
    trueCases: input.cases.filter(({ label }) => label).length,
    falseCases: input.cases.filter(({ label }) => !label).length,
    configurations: input.configurations.map(({ path }, position) => ({
      index: position + 1,
      path,
      arms: input.arms.map(arm => summarizeArm(input, position + 1, arm, recordedIn(position + 1, arm), cases)),
    })),
    paired: input.configurations.flatMap((_, position) => pairs.flatMap(pair => [true, false].map(label => pairedLine(cases, position + 1, pair, label)))),
    comparisons: input.configurations.slice(1).flatMap((_, position) => input.arms.flatMap(arm => MEASURES.map(rule => compare(rule, cases, position + 2, arm)))),
    cases,
    independence: input.configurations.flatMap((_, position) => input.arms.map(arm => ({
      configuration: position + 1,
      arm,
      ...independence(recordedIn(position + 1, arm).flatMap(score => score.judged)),
    }))),
  }
}

const MEASURE_LABELS: Readonly<Record<PanelMeasure, string>> = {
  'true-kept': 'true kept',
  'false-kept': 'false kept',
}

/** `words` as a list read aloud: `a`, `a and b`, `a, b and c`. */
function listText(words: readonly string[]): string {
  return words.length < 2
    ? words.join('')
    : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
}

function rowText(configuration: number, summary: ArmSummary): string {
  const cells = [
    String(configuration),
    ARM_WORDS[summary.arm],
    `${summary.judgments} of ${summary.planned}`,
    rateText(summary.trueKept),
    rateText(summary.falseKept),
    String(summary.unreviewed),
    String(summary.incomplete),
    summary.tokens === null
      ? NOT_AVAILABLE
      : `${Math.round(summary.tokens.median)} / ${Math.round(summary.tokens.total)}`,
    summary.latencyMs === null
      ? NOT_AVAILABLE
      : `${seconds(summary.latencyMs.p50)} / ${seconds(summary.latencyMs.p95)}`,
    summary.costUsd === null
      ? NOT_AVAILABLE
      : `$${summary.costUsd.toFixed(4)}`,
  ]
  return `| ${cells.join(' | ')} |`
}

/** A mid-p as a p is written, with its own name and no sign of equality: `mid-p 0.5000`, `mid-p < 0.0001`. */
function midPText(value: number): string {
  return pText(value).replace(/^p (= )?/, 'mid-p ')
}

function pairedText(line: PairedLine): string {
  const label = `- ${line.configuration}, ${ARM_WORDS[line.compared]} against ${ARM_WORDS[line.reference]}, ${line.label
    ? 'true'
    : 'false'} findings`
  if (line.difference === null || line.low === null || line.high === null) return `${label}: no case scored in both arms`
  const [fell, rose] = line.label
    ? ['lost', 'gained']
    : ['cleared', 'newly kept']
  const points = (value: number): string => signed(value, 100, 1)
  return `${label}: ${points(line.difference)} points [${points(line.low)}, ${points(line.high)}]; ${line.lower} ${fell}, ${line.higher} ${rose}, ${line.tied} tied; ${pText(line.p)}, ${midPText(line.midP)}`
}

function comparisonText(comparison: PanelComparison): string {
  return comparisonLine(`- ${comparison.configuration}, ${ARM_WORDS[comparison.arm]}, ${MEASURE_LABELS[comparison.measure]}`, comparison, difference => `${signed(difference, 100, 1)} points`)
}

/** The report as Markdown: its counts and the two hashes it was scored under, the re-score line when the run was re-scored, the configurations and the table of each configuration's arms, the paired lines, the comparison lines when there are two or more configurations, followed by one sentence when none resolved, and the lenses' error correlation. Every line is inert. */
export function panelReportMarkdown(report: PanelReport): string {
  const several = report.configurations.length > 1
  const trials = report.trials === 1
    ? 'trial 1'
    : `trials 1 to ${report.trials}`
  const lines = [
    `# quorum bench: ${report.suite}`,
    '',
    `quorum ${report.quorum}; a panel suite of ${plural(report.trueCases, 'true finding')} and ${plural(report.falseCases, 'false one')}; ${trials}; ${report.arms.length === 1
      ? 'arm'
      : 'arms'} ${listText(report.arms.map(arm => ARM_WORDS[arm]))}.`,
    '',
    `Scored under the review hash ${report.reviewHash} and the scoring hash ${report.scoringHash}.`,
    '',
    ...rescoredLines(report, 'its judgments, of the same findings'),
    'A judgment counts when it is recorded for one of these cases, trials and arms; one whose verdict is unreviewed is left out of its case\'s score. A case scores, per arm, the share of its counted trials that kept its finding. True kept is the mean over the true cases and false kept over the false ones, each with its 95% Wilson interval over the cases scored.',
    '',
    '## Configurations',
    '',
    ...report.configurations.map(summary => configurationText(summary, several)),
    '',
    '| Configuration | Arm | Judgments | True kept | False kept | Unreviewed | Incomplete | Tokens per judgment, median / total | Latency, p50 / p95 | Cost |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...report.configurations.flatMap(({ index, arms }) => arms.map(summary => rowText(index, summary))),
    '',
  ]
  if (report.paired.length > 0) {
    lines.push(
      '## Paired arms',
      '',
      'Each line pairs two arms of one configuration on the cases both scored: the second\'s rate less the first\'s, in points, with its 95% interval (Newcombe\'s method 10, on the cases\' mean scores when a run holds several trials), the cases whose score fell, rose or tied, and the exact two-sided sign test over the cases that moved, with its mid-p. Off again against off judges each finding twice with nothing changed: its lines are the panel\'s own noise, the floor any effect must clear.',
      '',
      ...report.paired.map(pairedText),
      '',
    )
  }
  if (several) {
    lines.push(
      '## Comparisons with the reference',
      '',
      'Each line pairs the cases both configurations scored and is its own exact sign test, so with several lines some can resolve by chance.',
      '',
      ...report.comparisons.map(comparisonText),
      '',
      ...report.comparisons.some(({ resolved }) => resolved)
        ? []
        : [NONE_RESOLVED, ''],
    )
  }
  lines.push(
    '## Inter-voter error correlation',
    '',
    'Every finding of a panel suite is of known truth: a true case\'s finding is true and a false case\'s false. A lens errs when it discards a true finding or keeps a false one. The mean phi is the correlation of two lenses\' errors over the findings both voted on, a failed vote left out, averaged over the pairs whose errors both vary, per configuration and arm; k lenses whose errors correlate that much are worth k / (1 + (k - 1) x the mean phi) votes.',
    '',
    ...report.independence.map(entry => independenceText(`- ${entry.configuration}, ${ARM_WORDS[entry.arm]}`, entry)),
    '',
  )
  return lines.map(inertLine).join('\n')
}
