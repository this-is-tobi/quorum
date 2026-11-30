/**
 * The runner of a bench: it takes the planned reviews of a patch suite, or the planned judgments of a panel
 * suite, and runs each through a quorum of its own, at most `jobs` at once, and hands every one that resolved
 * to the caller as a record to write. It knows nothing of the run directory, the report or the terminal: the
 * caller gives it a way to write a line and a callback to report to.
 */

import type { Env } from '../config/env.ts'
import { fromConfig } from '../config/from-config.ts'
import type { ResolvedConfig } from '../config/resolve.ts'
import { createLimiter } from '../core/concurrency.ts'
import type { EventSink } from '../core/ports.ts'
import type { Quorum, Usage } from '../core/types.ts'
import { givenOf } from './panel.ts'
import type { Arm, CaseChange, PanelSuite } from './panel.ts'
import { MAX_RECORD_BYTES, recordLine } from './records.ts'
import type { JudgmentRecord, ResultRecord, ReviewRecord } from './records.ts'
import type { Suite } from './suite.ts'

const OVERSIZED_RECORD = 'its record is over the size a line of results.jsonl holds'
const UNKNOWN_REVIEW = 'its case or its configuration is not in the run'
const UNKNOWN_JUDGMENT = 'its case has no change read, or its configuration is not in the run'
const NO_READER = 'its case has no reader of related code'

/** One planned review: a trial of a case with a configuration. */
export interface BenchReview {
  readonly trial: number
  readonly caseId: string
  /** The configuration's index in `configurations`, from 0. */
  readonly configuration: number
}

/** A configuration to run: the resolved config, and the fingerprint its records are keyed with. */
export interface RunnerConfiguration {
  readonly config: ResolvedConfig
  readonly fingerprint: string
}

/** What the runner reports: a review that resolved and was recorded, or one that failed. */
export type RunnerEvent
  = | { readonly type: 'recorded', readonly review: BenchReview, readonly record: ReviewRecord }
    | { readonly type: 'failed', readonly review: BenchReview, readonly error: unknown }

/** What every run of a bench takes of its caller, whatever it runs. */
export interface RunOptions {
  /** At most this many items run at once. */
  readonly jobs: number
  /** What a `claude-code` provider's CLI inherits. */
  readonly env: Env
  readonly signal?: AbortSignal
  /** Writes one line of `results.jsonl`; it throws when the write fails. */
  readonly append: (line: string) => Promise<void>
  /** The most a line may hold, its line break not counted, in bytes; `MAX_RECORD_BYTES` when left out. */
  readonly maxRecordBytes?: number
  /**
   * Once the run's items have spent this many tokens, as each one's cap counts them, no item starts.
   * No cap when left out.
   */
  readonly maxRunTokens?: number
}

export interface RunReviewsOptions extends RunOptions {
  readonly suite: Suite
  readonly configurations: readonly RunnerConfiguration[]
  readonly reviews: readonly BenchReview[]
  readonly events: (event: RunnerEvent) => void
}

export interface RunReviewsOutcome {
  /** The reviews written to the record. */
  readonly recorded: number
  /** The reviews that failed, a rejection (an outage, a `ProviderDownError` among them, or a bug), or whose record was too large to write. */
  readonly failed: number
  /** The reviews that did not start because the run had spent `maxRunTokens`. */
  readonly notRun: number
  /** The tokens the run's `call` events counted against their reviews' caps, as `maxRunTokens` reads them. */
  readonly spent: number
  /** Whether the caller's signal was aborted by the time the run ended. */
  readonly interrupted: boolean
}

/** The reviews of a bench in the order they run: by trial from 1, then by case, then by configuration. */
export function planReviews(options: { readonly trials: number, readonly cases: readonly string[], readonly configurations: number }): BenchReview[] {
  const reviews: BenchReview[] = []
  for (let trial = 1; trial <= options.trials; trial++) {
    for (const caseId of options.cases) {
      for (let configuration = 0; configuration < options.configurations; configuration++) reviews.push({ trial, caseId, configuration })
    }
  }
  return reviews
}

/** One planned judgment: a trial of a panel suite's case with a configuration, under an arm. */
export interface BenchJudgment extends BenchReview {
  readonly arm: Arm
}

/** What the runner reports of a judgment: it resolved and was recorded, or it failed. */
export type JudgmentEvent
  = | { readonly type: 'recorded', readonly judgment: BenchJudgment, readonly record: JudgmentRecord }
    | { readonly type: 'failed', readonly judgment: BenchJudgment, readonly error: unknown }

export interface RunJudgmentsOptions extends RunOptions {
  readonly suite: PanelSuite
  /** The change each case's panel reads, by case id, as the validation read it: no change is read during a run, and the `on` arm reads the clone again through the case's `related` reader. */
  readonly changes: ReadonlyMap<string, CaseChange>
  readonly configurations: readonly RunnerConfiguration[]
  readonly judgments: readonly BenchJudgment[]
  readonly events: (event: JudgmentEvent) => void
}

/** The judgments of a bench in the order they run: by trial from 1, then by case, then by configuration, then by arm. */
export function planJudgments(options: { readonly trials: number, readonly cases: readonly string[], readonly configurations: number, readonly arms: readonly Arm[] }): BenchJudgment[] {
  return planReviews(options).flatMap(planned => options.arms.map(arm => ({ ...planned, arm })))
}

/** What a review's `call` events add up to, and the sink that counts them. */
function tallyCalls(): { readonly sink: EventSink, readonly counts: () => Pick<ResultRecord, 'calls' | 'failedCalls' | 'usage' | 'costComplete'> } {
  let calls = 0
  let failedCalls = 0
  let costed = 0
  let measured = false
  const total: Usage = { inputTokens: 0, outputTokens: 0 }
  return {
    sink: (event) => {
      if (event.type !== 'call') return
      calls += 1
      if (!event.ok) failedCalls += 1
      if (event.usage === undefined) return
      measured = true
      total.inputTokens += event.usage.inputTokens
      total.outputTokens += event.usage.outputTokens
      if (event.usage.costUsd === undefined) return
      costed += 1
      total.costUsd = (total.costUsd ?? 0) + event.usage.costUsd
    },
    counts: () => ({
      calls,
      failedCalls,
      ...(measured
        ? {
            usage: { ...total },
          }
        : {}),
      costComplete: costed === calls,
    }),
  }
}

/** What the loop reports of one planned item, which the caller names as its own events do. */
type LoopEvent<P, R>
  = | { readonly type: 'recorded', readonly item: P, readonly record: R }
    | { readonly type: 'failed', readonly item: P, readonly error: unknown }

/**
 * The loop of a run, which a review and a judgment share: `runOne` runs one planned item under the signal the loop joins, and counts the tokens of
 * each of its `call` events through `spend`, and its record is written as `recordLine` writes it. The limiter, the abort, the token cap, the record's size,
 * the append and the events are what `runReviews` says, and an item is a review or a judgment.
 *
 * @throws the error of the first `append` (or `events`) that threw
 */
async function runPlanned<P, R extends ReviewRecord | JudgmentRecord>(items: readonly P[], options: RunOptions, runOne: (item: P, signal: AbortSignal, spend: (tokens: number) => void) => Promise<R>, events: (event: LoopEvent<P, R>) => void): Promise<RunReviewsOutcome> {
  const { jobs, append, maxRecordBytes = MAX_RECORD_BYTES, maxRunTokens = Infinity } = options
  const own = new AbortController()
  const signal = options.signal === undefined
    ? own.signal
    : AbortSignal.any([options.signal, own.signal])
  let recorded = 0
  let failed = 0
  let notRun = 0
  let spent = 0
  let stopped: { readonly error: unknown } | undefined

  const stop = (error: unknown): void => {
    stopped ??= { error }
    own.abort()
  }
  const report = (event: LoopEvent<P, R>): void => {
    try {
      events(event)
    } catch (error) {
      stop(error)
    }
  }
  const fail = (item: P, error: unknown): void => {
    failed += 1
    report({ type: 'failed', item, error })
  }
  const spend = (tokens: number): void => {
    spent += tokens
  }

  async function settle(item: P): Promise<void> {
    if (signal.aborted) return
    if (spent >= maxRunTokens) {
      notRun += 1
      return
    }
    let record: R
    let text: string
    try {
      record = await runOne(item, signal, spend)
      text = recordLine(record)
    } catch (error) {
      if (!signal.aborted) fail(item, error)
      return
    }
    if (stopped !== undefined) return
    if (Buffer.byteLength(text) - 1 > maxRecordBytes) {
      fail(item, new Error(OVERSIZED_RECORD))
      return
    }
    try {
      await append(text)
    } catch (error) {
      stop(error)
      return
    }
    recorded += 1
    report({ type: 'recorded', item, record })
  }

  const limit = createLimiter(jobs)
  await Promise.all(items.map(item => limit(() => settle(item))))
  if (stopped !== undefined) throw stopped.error
  return {
    recorded,
    failed,
    notRun,
    spent,
    interrupted: options.signal?.aborted === true,
  }
}

/**
 * A quorum of its own for one run of `configuration`, built through `fromConfig` with an event sink of its own that adds each call's
 * `spent` to the run's through `spend`, and what that run's record keeps of what was measured, which is read once the run settles.
 */
async function measuredQuorum(configuration: RunnerConfiguration, env: Env, spend: (tokens: number) => void): Promise<{ readonly quorum: Quorum, readonly facts: () => Pick<ResultRecord, 'latencyMs' | 'calls' | 'failedCalls' | 'usage' | 'costComplete'> }> {
  const tally = tallyCalls()
  const sink: EventSink = (event) => {
    if (event.type === 'call') spend(event.spent)
    tally.sink(event)
  }
  const quorum = await fromConfig(configuration.config, { env, events: sink })
  const started = performance.now()
  return {
    quorum,
    facts: () => ({
      latencyMs: Math.round(performance.now() - started),
      ...tally.counts(),
    }),
  }
}

/**
 * Run the planned reviews in the order given, at most `jobs` at once, and give the caller each review
 * that resolved as a record: `append` writes its line, then `events` reports it as `recorded`. A failed
 * research part, the call or its reply, resolves the review with a `research-failed` gap in its result.
 *
 * Each review gets a quorum of its own through `fromConfig`, with an event sink of its own, so its record
 * counts only its own calls. A review that rejects, with a `ProviderDownError` (no research call
 * answered, and a provider was found down) or any other error, is reported as `failed` and not recorded, so
 * the next run runs it again, and the others run. One `AbortController` of the runner's, joined to the caller's `signal`,
 * cuts the reviews in flight when the caller is interrupted or a write fails, and a review that has not
 * started when it is aborted does not start. A review that rejects while the run is aborted is neither
 * recorded nor a failure: an interrupt is not a verdict on the review. A review that
 * resolved is recorded, even when the interrupt came while its record was written. A line over
 * `maxRecordBytes` is a failed review and is never written, since the reader of `results.jsonl` refuses
 * a line that long, and with it the whole directory. A write that fails stops the run: it reports
 * nothing for that review, cuts the others, and the run rejects with the error of the write once every
 * review has settled. A callback of `events` that throws does the same.
 *
 * The run counts what each review's cap counts: the `spent` of every `call` event of every review, one that
 * failed included. Before a review starts, and after the abort's check, the run checks that
 * the total is below `maxRunTokens`: once it is not, the review does not start and counts as `notRun`, the
 * reviews in flight finish and are recorded, and the outcome says what was spent. The check is made before
 * each review starts, so the reviews in flight can pass the cap by up to `jobs` reviews' own caps. The calls
 * a failing review's own abort cut send no event, so the count misses them.
 *
 * @throws the error of the first `append` (or `events`) that threw
 */
export async function runReviews(options: RunReviewsOptions): Promise<RunReviewsOutcome> {
  const { suite, configurations, reviews, env, events } = options
  const patches = new Map(suite.cases.map(({ id, patch }) => [
    id,
    suite.patches.get(patch),
  ]))
  return runPlanned(reviews, options, async (review, signal, spend) => {
    const configuration = configurations[review.configuration]
    const diff = patches.get(review.caseId)
    if (configuration === undefined || diff === undefined) throw new Error(UNKNOWN_REVIEW)
    const { quorum, facts } = await measuredQuorum(configuration, env, spend)
    const result = await quorum.review({ diff, send: configuration.config.send }, { signal })
    return {
      fingerprint: configuration.fingerprint,
      case: review.caseId,
      trial: review.trial,
      ...facts(),
      result,
    }
  }, event => events(event.type === 'recorded'
    ? { type: 'recorded', review: event.item, record: event.record }
    : { type: 'failed', review: event.item, error: event.error }))
}

/**
 * Run the planned judgments of a panel suite as `runReviews` runs reviews: each judgment gets a quorum of its own, and judges its case's finding
 * with its configuration's panel alone, through `Quorum.judge`, on the change the validation read (`changes`), so no change is read during a run.
 * A judgment of the `on` arm passes the case's reader of related code (`CaseChange.related`), which reads the clone again at the case's read commit,
 * by id; the other arms pass none, so each of their votes is what a judgment sent before the arm existed. It is recorded with its `arm`. A judgment
 * that rejects, a `ProviderDownError` among them (no vote was cast, and a voter was found down), is `failed` and not recorded, so the next run runs
 * it again, and so is one whose case has no change read, and an `on` judgment whose case has no reader, which is never judged as an `off` one. The
 * abort, the token cap, the size of a record, a write that fails and an `events` that throws are as `runReviews` says.
 *
 * @throws the error of the first `append` (or `events`) that threw
 */
export async function runJudgments(options: RunJudgmentsOptions): Promise<RunReviewsOutcome> {
  const { suite, changes, configurations, judgments, env, events } = options
  const cases = new Map(suite.cases.map(entry => [entry.id, entry]))
  return runPlanned(judgments, options, async (judgment, signal, spend) => {
    const configuration = configurations[judgment.configuration]
    const suiteCase = cases.get(judgment.caseId)
    const change = changes.get(judgment.caseId)
    if (configuration === undefined || suiteCase === undefined || change === undefined) throw new Error(UNKNOWN_JUDGMENT)
    const related = judgment.arm === 'on'
      ? change.related
      : undefined
    if (judgment.arm === 'on' && related === undefined) throw new Error(NO_READER)
    const { quorum, facts } = await measuredQuorum(configuration, env, spend)
    const result = await quorum.judge({
      diff: change.diff,
      source: change.source,
      leftOut: change.leftOut,
      send: configuration.config.send,
      findings: [
        givenOf(suiteCase.finding),
      ],
    }, {
      signal,
      ...related === undefined
        ? {}
        : { relatedCode: related },
    })
    return {
      fingerprint: configuration.fingerprint,
      case: judgment.caseId,
      trial: judgment.trial,
      arm: judgment.arm,
      ...facts(),
      result,
    }
  }, event => events(event.type === 'recorded'
    ? { type: 'recorded', judgment: event.item, record: event.record }
    : { type: 'failed', judgment: event.item, error: event.error }))
}
