import { factsOf, replyBudget } from '../budgets.ts'
import { diffSectionFor, hunksOf, sectionFor } from '../diff.ts'
import { ProviderDownError } from '../errors.ts'
import { isLimit } from '../limits.ts'
import { parseVoteReply } from '../output.ts'
import { nearestHunks } from '../parts.ts'
import { confidenceFor, undecidedLevel, verdictStatus } from '../policy.ts'
import type { CompletionRequest } from '../ports.ts'
import { voteRequest } from '../prompts.ts'
import type { VoteFacts } from '../prompts.ts'
import { blockText, fitted, MAX_RELATED_CODE_BYTES, quotesShown } from '../related.ts'
import { coverageLine, MAX_VOTE_COVERAGE } from '../test-coverage.ts'
import type { CoverageStates } from '../test-coverage.ts'
import { tokenBound } from '../tokens.ts'
import type { Confidence, Finding, IncompleteEntry, LensVote, ReviewRule, Verdict, VerdictStatus, Vote, VoteFailure } from '../types.ts'
import { isTooLarge, lackOf, providerFailure, refusalMessage } from '../facts.ts'
import { callProvider, roomOf } from './context.ts'
import type { LensRun, ProfileRun, RunContext } from './context.ts'
import { asksRelated, relatedPick, relatedRecord } from './related.ts'
import type { RelatedPick } from './related.ts'

/** Where the panel put each finding, the arrays keeping the findings' order, and the gaps its failed votes left. */
export interface PanelOutcome {
  kept: Verdict[]
  discarded: Verdict[]
  /** Findings a failed vote left undecided: neither kept nor cleared. */
  unreviewed: Verdict[]
  /** What the failed votes left: a `request-too-large` entry per finding with a vote request refused, and a `vote-failed` entry per kept finding whose failed votes could have raised it to a higher level. */
  incomplete: IncompleteEntry[]
}

/** One finding judged by every lens: its verdict, where it lands, and the gaps its failed votes leave, in the order they were recorded. */
interface Judged {
  verdict: Verdict
  status: VerdictStatus
  gaps: IncompleteEntry[]
}

/**
 * What the votes on one finding read of the diff: the text of the cited file's section, the whole diff when the file has none, and the sections that text is one of, the facts its request holds besides the finding
 * (a scanner candidate's rule text), and the cited file's line of the test-coverage block, which only a lens that asks for it is given.
 */
interface VoteContext {
  readonly text: string
  readonly sections: ReadonlyMap<string, string>
  readonly facts: VoteFacts
  readonly coverage?: string
}

/** One lens's vote, and, when its provider refused the request as too large, the refusal's message. */
interface Cast {
  lensVote: LensVote
  refusal?: string
}

/**
 * The panel stage of one profile: every finding goes to every lens, each vote to the lens's own
 * provider, and the quorum verdict is computed in code. A vote's context is the diff section of the
 * file its finding cites, the whole diff when the file has no section of its own. It is partial only
 * for a voter that states a room (`Provider.room`) the section does not fit: that voter receives the
 * section's header and the hunks nearest the cited line that fit its room, the cited hunk first (see
 * `nearestHunks`), and its diff block says so. A voter that states no room, or whose room holds the
 * section, receives the section as before, and so does one whose room does not hold the cited hunk
 * alone, which its provider then refuses as too large. The context is chosen when the vote's request
 * is built, inside the vote's slot.
 *
 * A voter never sees the other votes or their reasoning - independence is the point, not an
 * oversight. Letting verifiers see each other's reasoning measurably converges results toward
 * consensus rather than correctness. The keep/discard decision and the confidence ceiling are
 * ordinary arithmetic here, the profile's thresholds over the kept votes, not something any voter's
 * self-reported confidence gets to override: with the security profile, unanimous 3/3 is a ceiling
 * of 'high', a 2/3 split is capped at 'medium' no matter how certain any one voter sounded.
 *
 * A failed vote counts as a reject and is recorded with its error and its failure, never as a crash,
 * but a vote cut by the review's abort is not a failed vote: it rejects the panel with the abort's
 * reason at once, without waiting for the votes still in flight. A vote request its provider refused
 * as too large is a failed vote that also records a `request-too-large` gap. Each vote emits a `vote`
 * event.
 * Once a finding's votes are in, its verdict emits a `verdict` event, then its gaps are reported by
 * `incomplete` events: one `request-too-large` gap when any vote request was refused, and a
 * `vote-failed` gap when a kept verdict's failed votes leave a higher level undecided (ADR-0012).
 *
 * A finding a scanner's report gave (`foundBy.kind` is `scanner`) is judged as any is, by every lens, its votes asked of the
 * lens's own provider: the request holds the scanner's claim, and the text of the scanner's rule, which `ruleTexts` gives by the
 * finding's id, in a block of its own (`voteRequest`). No other finding's vote holds either, and a model's finding's votes are
 * the ones they always were.
 *
 * A lens that asks for test coverage (`LensRun.testCoverage`) of a profile that reads it (`ProfileRun.testCoverage`), in a review that read
 * a coverage report (`coverage`, the merged states), is given the cited file's line of the research's block (`coverageLine`, at most
 * `MAX_VOTE_COVERAGE` bytes) as a block of its own, whoever found the finding; every other lens's vote is the one it always was.
 *
 * In a review given a reader of related code (`RunContext.related`), a profile with a lens that asks for it (`LensRun.relatedCode`) has the
 * related code of each finding's cited row worked out before the finding's votes (`relatedPick`): one finding at a time, in the panel's order, so
 * a profile has at most one lookup in flight, while the votes of the findings before it are cast. A lens that asks is sent the first excerpts
 * that fit its room (see `requestFor`) in a block of its own, first in the vote, and every other lens's vote, and every vote of a profile with
 * no lens that asks, is the one it would be with related code off. Each verdict of such a profile records what its finding was given and dropped.
 */
export async function panel(ctx: RunContext, run: ProfileRun, findings: readonly Finding[], sections: ReadonlyMap<string, string>, diff: string, ruleTexts: ReadonlyMap<string, string> = new Map(), coverage?: CoverageStates): Promise<PanelOutcome> {
  const states = run.testCoverage
    ? coverage
    : undefined
  const related = ctx.related !== undefined && asksRelated(run)
    ? ctx.related
    : undefined
  // Each finding's related code is worked out when the one before it has been, and its votes wait for it alone.
  let working: Promise<unknown> = Promise.resolve()
  const judged = await Promise.all(findings.map((finding) => {
    let picking: Promise<RelatedPick> | undefined
    if (related !== undefined) {
      picking = working.then(() => relatedPick(related, run.id, finding))
      working = picking
    }
    const line = states === undefined
      ? undefined
      : coverageLine(sectionFor(sections, finding.file)?.path ?? '', states, sections, MAX_VOTE_COVERAGE)
    return judge(ctx, run, finding, {
      text: diffSectionFor(sections, finding.file, diff),
      sections,
      facts: {
        scannerRule: ruleTexts.get(finding.id),
      },
      ...line === undefined
        ? {}
        : { coverage: line },
    }, picking)
  }))
  const outcome: PanelOutcome = {
    kept: [],
    discarded: [],
    unreviewed: [],
    incomplete: [],
  }
  for (const { verdict, status, gaps } of judged) {
    outcome[status].push(verdict)
    outcome.incomplete.push(...gaps)
  }
  return outcome
}

async function judge(ctx: RunContext, run: ProfileRun, finding: Finding, context: VoteContext, picking?: Promise<RelatedPick>): Promise<Judged> {
  const pick = await picking
  const casts = await Promise.all(run.lenses.map(lens => castVote(ctx, run, finding, lens, context, pick)))
  const votes = casts.map(({ lensVote }) => lensVote)
  const refusals = casts.flatMap(({ refusal }) => refusal === undefined
    ? []
    : [refusal])
  const keptVotes = votes.filter(lensVote => lensVote.vote?.keep).length
  const verdict: Verdict = {
    ...finding,
    keptVotes,
    totalVotes: votes.length,
    confidence: confidenceFor(keptVotes, run.thresholds),
    votes,
    ...pick === undefined
      ? {}
      : {
          relatedCode: relatedRecord(pick, overRoom(pick, votes)),
        },
  }
  const status = verdictStatus(verdict, run.thresholds)
  const { confidence } = verdict
  ctx.emit({
    type: 'verdict',
    profile: run.id,
    findingId: finding.id,
    keptVotes,
    totalVotes: votes.length,
    ...(confidence === undefined
      ? {}
      : { confidence }),
    status,
  })
  const gaps: IncompleteEntry[] = []
  if (refusals.length > 0) gaps.push(requestTooLarge(run.id, finding, refusals, votes.length))
  const undecided = status === 'kept'
    ? undecidedLevel(verdict, run.thresholds)
    : undefined
  if (undecided !== undefined) gaps.push(voteFailed(run.id, verdict, undecided))
  for (const entry of gaps) ctx.emit({ type: 'incomplete', entry })
  return { verdict, status, gaps }
}

/** The pick's excerpts that a vote of a lens that asks did not carry: the pick's count less the fewest a vote that built its request carried, none when no vote did. */
function overRoom(pick: RelatedPick, votes: readonly LensVote[]): number {
  const carried = votes.flatMap(lensVote => lensVote.relatedCode === undefined
    ? []
    : [lensVote.relatedCode])
  return carried.length === 0
    ? 0
    : pick.excerpts.length - Math.min(...carried)
}

/**
 * One lens's vote on one finding, from the lens's own provider. A failed call or an unusable reply
 * is a vote of null with its error: the message of an `Error`, the text of anything else thrown.
 * It also records its failure: `voteFailureOf` the error for a failed call (a call the token cap or the
 * review's deadline stopped is a failed vote of kind `token-cap` or `review-deadline`, and one its provider's
 * being down kept from being sent is of kind `provider-down`), `unusable-reply`
 * for a reply that came back and could not be read as a vote; a cast vote's failure is null. A request its provider refused as too large is
 * that failed vote too, and carries the refusal's message besides, for the finding's `request-too-large`
 * gap. Once the review is aborted, the vote rethrows the abort's reason instead, whatever the call
 * raised, so an aborted review never resolves with a finding the abort left unreviewed. The `vote` event
 * is emitted after the vote's own `try`, so a sink that throws on it is never recorded as a failed vote.
 */
async function castVote(ctx: RunContext, run: ProfileRun, finding: Finding, lens: LensRun, context: VoteContext, pick?: RelatedPick): Promise<Cast> {
  let lensVote: LensVote
  let refusal: string | undefined
  /** How many of the pick's excerpts the vote's request carried, once it was built: none for a lens that does not ask, and for a vote that never built its request. */
  const built: { carried?: number } = {}
  /** The error of a reply that was no vote: a stored reply that failed its check and was asked again leaves one that no later failure is. */
  let unreadable: { readonly error: unknown } | undefined
  try {
    // The vote is read inside the call, once it has answered, so a reply that is no vote is the voter's `unusable-reply`.
    const read: { vote?: Vote } = {}
    await callProvider(ctx, {
      profile: run.id,
      role: 'vote',
      lens: lens.id,
      finding: finding.id,
    }, lens, () => {
      const made = requestFor(ctx, run, finding, lens, context, pick)
      built.carried = made.carried
      return made.request
    }, {
      check: (text) => {
        try {
          read.vote = parseVoteReply(text)
        } catch (error) {
          unreadable = { error }
          throw error
        }
        return { saturated: false }
      },
    })
    lensVote = {
      angle: lens.id,
      vote: read.vote!,
      error: null,
      failure: null,
      ...built.carried === undefined
        ? {}
        : { relatedCode: built.carried },
      ...pick !== undefined && built.carried !== undefined && quotesShown(read.vote!.reasoning, pick.excerpts, built.carried)
        ? { quotesRelatedCode: true as const }
        : {},
    }
  } catch (error) {
    // Once the review is aborted, a failed call is not the voter's failure: the review rejects with the abort's reason.
    ctx.signal.throwIfAborted()
    lensVote = {
      angle: lens.id,
      vote: null,
      error: error instanceof Error
        ? error.message
        : String(error),
      failure: unreadable !== undefined && unreadable.error === error
        ? { kind: 'unusable-reply' }
        : voteFailureOf(error),
      ...built.carried === undefined
        ? {}
        : { relatedCode: built.carried },
    }
    if (isTooLarge(error)) refusal = refusalMessage(error)
  }
  const { error, failure } = lensVote
  ctx.emit({
    type: 'vote',
    profile: run.id,
    findingId: finding.id,
    lens: lens.id,
    keep: lensVote.vote?.keep ?? null,
    ...(error === null
      ? {}
      : { error }),
    ...(failure === null
      ? {}
      : { failure }),
  })
  return refusal === undefined
    ? { lensVote }
    : { lensVote, refusal }
}

/**
 * The request of one vote. The finding's cited file's section is its context, as `voteRequest` takes it,
 * unless the lens's voter states a room the section does not fit: its room for the request with an empty
 * diff block, which text added to the block lowers by exactly its `tokenBound`, is below the section's.
 * The context is then the section's header and the hunks nearest the cited line that fit the room of the
 * request that describes them (see `nearestHunks`), when the cited hunk fits alone. A voter that states no
 * room has no request built to ask. `undefined` from `nearestHunks`, a cited line no hunk holds or a cited
 * hunk that does not fit alone, sends the whole context, which the provider refuses as too large if it is. The
 * request, and each request the choice of context asks the room of, carries the lens's reply budget, held to what a cut on the way
 * lets through once its provider learned one (`ctx.clocks.ceiling`).
 *
 * A lens that asks for related code (`LensRun.relatedCode`), given the finding's pick, is sent the first excerpts of it that fit (`relatedFit`),
 * after the context is chosen as it is for every lens, so the diff block is the one it is with no related code; `carried` is how many it was sent,
 * and a vote that carries none is the request it would be with related code off. A lens that does not ask has no `carried`.
 */
function requestFor(ctx: RunContext, run: ProfileRun, finding: Finding, lens: LensRun, context: VoteContext, pick?: RelatedPick): { readonly request: CompletionRequest, readonly carried?: number } {
  const stated = ctx.budgets[run.id].lenses[lens.id]
  const ceiling = ctx.clocks.ceiling(lens)
  // A voter whose calls are cut on the way, at a length it learned, has a derived budget held to what the cut lets through.
  const replyTokens = ceiling === undefined
    ? stated.replyTokens
    : replyBudget({
      ...factsOf(lens),
      ceiling,
    }, stated.window, run.maxFindings).vote
  const ask = { replyTokens }
  const rule = citedRule(run, finding)
  const facts: VoteFacts = lens.testCoverage && context.coverage !== undefined
    ? { ...context.facts, testCoverage: context.coverage }
    : context.facts
  const nearest = lens.room === undefined
    ? undefined
    : nearestContext(run, finding, lens, context, ask, rule, facts)
  const text = nearest ?? context.text
  const partial = nearest !== undefined
  const request = voteRequest(lens.instructions, finding, text, run.guidelines, partial, ask, rule, facts)
  if (!lens.relatedCode || pick === undefined) return { request }
  const carried = pick.excerpts.length === 0
    ? 0
    : relatedFit(run, finding, lens, pick, { text, partial, ask, rule, facts })
  return carried === 0
    ? { request, carried }
    : {
        request: voteRequest(lens.instructions, finding, text, run.guidelines, partial, ask, rule, {
          ...facts,
          relatedCode: blockText(pick.excerpts, carried),
        }),
        carried,
      }
}

/**
 * How many of the pick's first excerpts a vote of `lens` carries: the most whose block fits the budget `B`. A voter that states no room takes
 * `MAX_RELATED_CODE_BYTES`; else `B` is the least of that, a quarter of the room of the request with an empty diff block and no related code (the
 * quarter the other optional blocks are given), and the room of the request as it will be sent, its diff block chosen, with an empty related block, so
 * the block's own fence and notice line are counted: a room below 0 leaves none. A block of `tokenBound` at most `B` is within 8 KiB and within the room.
 */
function relatedFit(run: ProfileRun, finding: Finding, lens: LensRun, pick: RelatedPick, sent: { readonly text: string, readonly partial: boolean, readonly ask: { readonly replyTokens?: number }, readonly rule: ReviewRule | undefined, readonly facts: VoteFacts }): number {
  const empty = lens.room === undefined
    ? undefined
    : roomOf(lens, voteRequest(lens.instructions, finding, '', run.guidelines, false, sent.ask, sent.rule, sent.facts))
  if (empty === undefined) return fitted(pick.excerpts, MAX_RELATED_CODE_BYTES)
  const quarter = Math.floor(empty / 4)
  const room = roomOf(lens, voteRequest(lens.instructions, finding, sent.text, run.guidelines, sent.partial, sent.ask, sent.rule, { ...sent.facts, relatedCode: '' }))
  return fitted(pick.excerpts, Math.max(0, Math.min(MAX_RELATED_CODE_BYTES, quarter, room ?? quarter)))
}

/**
 * The rule `finding` cites, as the review sent it, so as the configuration states it: the rule of `run.sent` whose id the finding
 * names. A finding that cites none has none, and so has one whose rule the review did not send, which its check has already
 * dropped from the finding.
 */
function citedRule(run: ProfileRun, finding: Finding): ReviewRule | undefined {
  return finding.rule === undefined
    ? undefined
    : run.sent?.find(rule => rule.id === finding.rule)
}

/** The partial context of a voter that states a room, or undefined when the whole section fits, or nothing of it does. The rooms are asked of the requests that carry the rule the finding cites, the scanner's claim and rule text of a candidate, and the lens's line of test coverage (`facts`). */
function nearestContext(run: ProfileRun, finding: Finding, lens: LensRun, { sections }: VoteContext, ask: { readonly replyTokens?: number }, rule: ReviewRule | undefined, facts: VoteFacts): string | undefined {
  const section = sectionFor(sections, finding.file)
  if (section === undefined) return undefined
  const room = roomOf(lens, voteRequest(lens.instructions, finding, '', run.guidelines, false, ask, rule, facts))
  if (room === undefined || tokenBound(section.text) <= room) return undefined
  const partialRoom = roomOf(lens, voteRequest(lens.instructions, finding, '', run.guidelines, true, ask, rule, facts))
  return partialRoom === undefined
    ? undefined
    : nearestHunks(section.text, hunksOf(sections, section.path, section.text), finding.line, partialRoom)
}

/** What a call that failed says of itself as a vote's failure: the limit that stopped it, `provider-down` for a vote its provider's being down kept from being sent, else its `kind` and `status` as `providerFailure` reads them, never its `exhausted`, and a `truncated` or `no-answer` failure's `noAnswer` as `lackOf` reads it, else `unknown`. */
function voteFailureOf(error: unknown): VoteFailure {
  if (isLimit(error)) return { kind: error.limit }
  if (error instanceof ProviderDownError) return { kind: 'provider-down' }
  const failure = providerFailure(error)
  if (failure === undefined) return { kind: 'unknown' }
  const lack = lackOf(error)
  if (lack !== undefined) return { kind: lack.kind, noAnswer: lack.noAnswer }
  // The result schema's vote failure is strict: a used-up quota is the provider-down event's fact, not the vote's.
  return failure.status === undefined
    ? { kind: failure.kind }
    : { kind: failure.kind, status: failure.status }
}

/**
 * The gap a finding leaves when its provider refused some of its vote requests as too large. The file
 * name is JSON-quoted, as in `voteFailed`; the detail names the first refusal in lens order.
 */
function requestTooLarge(profile: string, finding: Finding, refusals: readonly string[], lenses: number): IncompleteEntry {
  return {
    profile,
    reason: 'request-too-large',
    file: finding.file,
    detail: `${JSON.stringify(finding.file)}:${finding.line}: ${refusals.length} of ${lenses} vote requests were not sent: ${refusals[0]}`,
  }
}

/**
 * The gap a kept verdict leaves when its failed votes could have raised it to `undecided`. The file
 * name is JSON-quoted: a decoded diff path can hold control characters, and this line reaches stderr.
 */
function voteFailed(profile: string, verdict: Verdict, undecided: Confidence): IncompleteEntry {
  const failed = verdict.votes.filter(lensVote => lensVote.vote === null).length
  return {
    profile,
    reason: 'vote-failed',
    file: verdict.file,
    detail: `${JSON.stringify(verdict.file)}:${verdict.line} is kept at ${verdict.confidence}, but ${failed} failed vote(s) could have made it ${undecided}`,
  }
}
