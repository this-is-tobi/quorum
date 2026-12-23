import { presentOf, researchProbe, voteProbe } from './budgets.ts'
import type { ProfileBudgets } from './budgets.ts'
import { MAX_SCANNER_RULE, scanReports } from './candidates.ts'
import { finderRead, reviewScope } from './coverage.ts'
import { diffSections, splitDiff } from './diff.ts'
import type { DiffSection } from './diff.ts'
import { DOCUMENT_KINDS } from './documents.ts'
import { laneStart, REVIEW_CEILING } from './lanes.ts'
import { cutSection, partText } from './parts.ts'
import type { Cut, Slice } from './parts.ts'
import type { CompletionRequest, Provider } from './ports.ts'
import { researchRequest, voteRequest } from './prompts.ts'
import type { Ask, PartOf, VoteFacts } from './prompts.ts'
import { MAX_DEPTH } from './recovery.ts'
import { largestRule } from './rules.ts'
import { asksNothing, reservationOf, roomOf, withSent } from './stages/context.ts'
import type { LensRun, ProfileRun, Target } from './stages/context.ts'
import { asksRelated, relatedBudget } from './stages/related.ts'
import { dispatchOrder, planResearch } from './stages/research.ts'
import type { ResearchPlan } from './stages/research.ts'
import { MAX_VOTE_COVERAGE, readStates, testCoverageBlock } from './test-coverage.ts'
import type { CoverageStates } from './test-coverage.ts'
import { DEFAULT_REPLY_TOKENS, expectedOf, tokenBound } from './tokens.ts'
import type { CoverageReport, DocumentKind, Estimate, ProfileEstimate, ScannerReport } from './types.ts'
import { longestCandidate, longestFinding } from './verify.ts'

/** What the estimate reads of a quorum's settings. */
export interface EstimateSettings {
  /** Whether a file's path is left out of every request. */
  readonly excluded: (path: string) => boolean
  /** The most tokens of diff text one research part holds. */
  readonly partTokens: number
  /** The quorum's `maxFindings`, the ask of each profile that sets none of its own: the estimate's `maxFindings`. Each run's requests are planned at its own `ProfileRun.maxFindings`. */
  readonly maxFindings: number
  /** How many findings of the research each profile sends to its panel: the votes are counted at it, and no request is sized by it. */
  readonly findingsCap: number
  /** The most scanner issues each profile's panel judges as candidates, which the reports of the estimate are capped at. */
  readonly maxScannerIssues: number
  /** The reply budgets of each profile, by profile id: what its requests carry and ask for, as the review sends them. */
  readonly budgets: Readonly<Record<string, ProfileBudgets>>
  /** How many provider calls run at once in one review, shared by every provider; unset, each provider has a lane of its own under the review's ceiling. */
  readonly concurrency: number | undefined
  /** The token cap of one review. */
  readonly maxReviewTokens: number
  /** The deadline of one review, in milliseconds. */
  readonly reviewTimeoutMs: number
  /** Whether the estimate counts related code: each vote of a lens that asks is bounded with its block (`relatedBudget`). */
  readonly relatedCode: boolean
}

/** The section of the filtered diff a vote reads at most: the largest one. */
interface Section {
  readonly path: string
  readonly text: string
  readonly tokens: number
}

/**
 * What a review of `diff` by the runs `given` may cost, before any call: nothing is sent, and no provider's `complete` is
 * called, only the `room` and the `worstCase` it states, which are what the ledger reserves with. It reads the
 * diff as `review` does, less the sections `excluded` leaves out and the files held back as secrets, except the
 * ones `sent` names, and plans each profile's research the same way, so the reservation it states for each
 * research part is the one the ledger takes for it. A diff with nothing left to read makes no call and costs
 * nothing.
 *
 * Each request is built as the review builds it, with the reply budget and the findings its provider's budgets
 * give it, so a reservation is the one the review takes. `given` are the review's own runs: a profile that a review's
 * repository documents name is a run with them in its guidelines, its research instructions and its rules, so each part and
 * each vote bound here counts them. A run that lists rules sends the ones whose paths match a file of the filtered diff
 * (`withSent`), so each part counts that block and each vote the largest rule sent, which a vote of a finding that cites one holds. A run that
 * requires a rule and sends none asks its research nothing (`asksNothing`): it makes no call, and costs nothing as a profile with nothing
 * left to read does.
 *
 * A run whose profile has `paths` is planned on the files its finder reads (`finderRead`), as the review plans it: its parts, its rules and the
 * bound of the votes on its finder's findings are those of a change of these files alone, and one with none of them makes no call. The votes on
 * its scanner candidates, and on the findings a judgment gives it, are bounded by the whole filtered diff, since its panel judges them on any file.
 *
 * A vote's reservation depends on a finding that does not exist yet, so each lens's is a bound: the request for
 * a finding at the caps the harness cleans a finder's text to, citing the largest section of the filtered
 * diff and the largest rule the review sends, whole for a voter that states no room or whose room holds it, else the partial context filled to its
 * room. A review may cast `findingsCap` votes of each lens in each profile.
 *
 * `expected` counts each research part at a third of its input, rounded up, plus its reply at the lesser of its
 * budget and `EXPECTED_REPLY_TOKENS` (`expectedOf`), and the votes not at all: how many findings research reports
 * is not known before it runs, so the votes are in `worst`, at their bound, alone. `worst` is an upper bound of
 * what the ledger can reserve with one attempt per call, before any retry reserves again: each part's reservation and recovery's bound (`recoveryBound`), the votes at their
 * bound, the calls an adaptation sends once more (`adaptationBound`), and each call once more of a provider that states a retry, which sends a bad reply once more (`onceMoreBound`). `inFlight` is the sum of the
 * `concurrency` largest bounds among the research parts and the votes, each lens's counted `findingsCap` times,
 * since the review's one limit shares its slots between every profile; with `concurrency` unset, each provider counts the
 * largest bounds among its own calls up to where its lane starts (`laneStart`), and the `REVIEW_CEILING` largest of those
 * count in all, as the lanes run at their start. `fits` is `expected + inFlight <=
 * maxReviewTokens`, and leaves recovery and the adaptations out, which only an adversarial or a failing review
 * reaches, and which would refuse every large path review. `held` is how many research parts the cap holds: the
 * parts of every profile, in profile order and then in the order they are sent (largest first, `dispatchOrder`),
 * counted while their expected spends and `inFlight` stay within `maxReviewTokens`. The cap and the deadline are `settings`', so a caller may make one
 * estimate under its quorum's and another under limits of its own: `worst`, `expected` and `inFlight` do not depend
 * on them. It is an estimate: the ledger still holds the cap at run time, whatever it says.
 *
 * `reports` are the review's scanner reports, whose issues are placed against the filtered diff as the review places them
 * (`scanReports`, with no reviewed commit, so no report is refused for another one), and each profile's `candidates` are those that fall
 * on the change, at most `maxScannerIssues`. A candidate is voted by every lens like a finding, so the votes count `findingsCap +
 * candidates` findings, and `worst` and `inFlight` count each candidate's votes at a candidate's bound: the longest scanner name, rule
 * id, rule text and summary, citing the largest section (`longestCandidate`). A profile whose research makes no call still judges its
 * candidates, so it reserves for them.
 *
 * `coverage` are the review's coverage reports: when one could be used (`readStates`), each profile that reads test coverage plans its
 * research as the review does (`planResearch`) and each part's request carries the block of its own files' changed lines, as `research` builds
 * it, and each of its lenses that asks for the line is bounded with a line of `MAX_VOTE_COVERAGE` bytes, whoever found the finding. A review that
 * read none, and a profile that reads none, are estimated as they were.
 *
 * `judged`, the findings a judgment is given by profile id (`Quorum.judge`), makes it the estimate of that judgment: no profile asks its
 * research anything, so each is estimated as one whose research makes no call (`noCall`), with `parts` empty, and its panel's votes are the
 * given findings' alone, each lens's at the bound a finder's finding has, citing the largest section, as in a review.
 *
 * With `settings.relatedCode`, each vote of a lens that asks for related code (`LensRun.relatedCode`), a candidate's and a given finding's too, is bounded
 * with the block its room holds (`voteBound`), and the profile states each such lens's budget (`ProfileEstimate.relatedCode`). No reader is given and none
 * is read: the block is the worst case, of the budget `relatedBudget` gives the review's votes. With it unset, every figure is counted as it was.
 */
export function estimateReview(given: readonly ProfileRun[], settings: EstimateSettings, diff: string, sent: (path: string) => boolean = () => false, reports: readonly ScannerReport[] = [], coverage: readonly CoverageReport[] = [], judged?: ReadonlyMap<string, number>): Estimate {
  const scope = reviewScope(diff, settings.excluded, sent)
  const filtered = diffSections(scope.diff)
  const sections = scope.diff.trim() === ''
    ? undefined
    : splitDiff(scope.diff)
  const largest = sections === undefined
    ? undefined
    : largestSection(sections, scope.diff)
  const { profiles: scanned } = scanReports({
    reports,
    sections: sections ?? new Map(),
    leftOut: scope.leftOut,
    maxScannerIssues: settings.maxScannerIssues,
  })
  const states = readStates(coverage)
  const { relatedCode } = settings
  const planned = given.map((compiled) => {
    // The files its finder reads, and the rules whose paths match one of them, as the review sends them: a judgment asks no finder.
    const own = finderRead({ scope, sections, filtered }, judged === undefined
      ? compiled.inPaths
      : undefined)
    const run = withSent(compiled, own.filtered)
    const budgets = settings.budgets[run.id]
    // A finder's finding stands on a file it read: the votes on it are bounded by the largest of those, and a candidate's by the largest of all.
    const cited = own.filtered === filtered
      ? largest
      : own.filtered.length === 0
        ? undefined
        : largestSection(own.sections, own.scope.diff)
    const judging = judgingOf(run, largest, budgets, scanned.get(run.id)?.candidates.length ?? 0, states, relatedCode)
    return {
      id: run.id,
      run,
      ...judged !== undefined
        ? noCall(budgets, run, judging, relatedCode, givenOf(run, largest, budgets, judged.get(run.id) ?? 0, states, relatedCode))
        : cited === undefined || asksNothing(run)
          ? noCall(budgets, run, judging, relatedCode)
          : profileEstimate(run, planResearch(run, own.scope.diff, own.filtered, {
              partTokens: settings.partTokens,
              maxFindings: run.maxFindings,
              replyTokens: budgets.research.replyTokens,
              ...states === undefined
                ? {}
                : { coverage: states },
            }), own.scope.diff, cited, settings, judging, states),
    }
  })
  const profiles = planned.map(({ estimate }) => estimate)
  const expected = sum(profiles.map(profile => profile.expected))
  const inFlight = reservedAtOnce(planned, settings.concurrency)
  return {
    profiles: Object.fromEntries(planned.map(({ id, estimate }) => [id, estimate])),
    expected,
    worst: sum(profiles.map(profile => profile.worst)) + adaptationBound(planned, settings) + onceMoreBound(planned),
    inFlight,
    maxFindings: settings.maxFindings,
    findingsCap: settings.findingsCap,
    maxReviewTokens: settings.maxReviewTokens,
    reviewTimeoutMs: settings.reviewTimeoutMs,
    fits: expected + inFlight <= settings.maxReviewTokens,
    held: heldParts(planned.flatMap(({ partsExpected }) => partsExpected), inFlight, settings.maxReviewTokens),
  }
}

/**
 * How many research parts a cap holds: `expected` is each part's expected spend, in profile order and the order the
 * parts are sent, and parts are counted while their spends, with what the calls in flight reserve (`inFlight`), stay
 * within `cap`. A cap below `inFlight` holds none, and one that `fits` holds them all.
 */
function heldParts(expected: readonly number[], inFlight: number, cap: number): number {
  let spent = inFlight
  let held = 0
  for (const part of expected) {
    spent += part
    if (spent > cap) break
    held += 1
  }
  return held
}

function sum(numbers: readonly number[]): number {
  return numbers.reduce((total, number) => total + number, 0)
}

/** One lens's votes of a kind, as the review's limit sees them: the lens, what one reserves at most, and how many of them a review may cast. */
interface VoteCall {
  readonly lens: LensRun
  readonly call: Call
}

/**
 * What a profile's scanner candidates add to its panel: how many it judges, and what one vote of each lens reserves at a candidate's bound, in the lenses' order (empty when it judges none),
 * with `budgets`, parallel to them, the budget of the related block each bound holds (`VoteBound.related`).
 */
interface Judging {
  readonly candidates: number
  readonly bounds: readonly number[]
  readonly budgets: ReadonlyArray<number | undefined>
}

/** What one profile's estimate comes with: the tokens a piece's request holds beyond each research part's (`extras`, parallel to `parts`). */
interface Planned {
  readonly estimate: ProfileEstimate
  /** The votes the panel may cast, each lens's votes of the finder's findings and of the candidates, as calls: what `inFlight` and the bounds of an adaptation and a retry are read from. */
  readonly voteCalls: readonly VoteCall[]
  readonly extras: readonly number[]
  /** What each research part is expected to spend (`expectedOf`), in the order the parts are sent, largest first (`dispatchOrder`). */
  readonly partsExpected: readonly number[]
  /** What the profile's research parts may reserve, each with recovery's bound: the part of `estimate.worst` that is not the votes'. */
  readonly researchWorst: number
}

/** The votes of a profile's panel: how many, what one vote of each lens reserves at most, what they reserve in all, the calls they are, and the budget of the related block of each lens that asks. */
interface PanelVotes {
  readonly votes: number
  readonly vote: Record<string, number>
  readonly worst: number
  readonly calls: readonly VoteCall[]
  /** The larger of a lens's budgets among its two bounds, for each lens whose votes hold a block; empty when the estimate counts none. */
  readonly relatedCode: Record<string, number>
}

/**
 * The votes of `run`'s panel: each lens casts `finder.count` votes at its bound among `finder.bounds`, one per lens and none when research
 * makes no call (`finder.bounds` empty), then one vote for each candidate of `judging` at its own bound. A lens's `vote` is the larger of its
 * two bounds, and its `relatedCode` the larger of its two budgets.
 */
function panelVotes(run: ProfileRun, finder: Finder, judging: Judging): PanelVotes {
  const lensCalls = (bounds: readonly number[], count: number): VoteCall[] => bounds.map((bound, index) => ({
    lens: run.lenses[index],
    call: { bound, count },
  }))
  const lenses = run.lenses.length
  return {
    votes: (finder.bounds.length === 0
      ? 0
      : finder.count * lenses) + (judging.bounds.length === 0
      ? 0
      : judging.candidates * lenses),
    vote: Object.fromEntries(run.lenses.flatMap((lens, index) => {
      const bounds = [finder.bounds, judging.bounds].flatMap(list => index < list.length
        ? [list[index]]
        : [])
      return bounds.length === 0
        ? []
        : [
            [
              lens.id,
              Math.max(...bounds),
            ],
          ]
    })),
    worst: finder.count * sum(finder.bounds) + judging.candidates * sum(judging.bounds),
    calls: [
      ...lensCalls(finder.bounds, finder.count),
      ...lensCalls(judging.bounds, judging.candidates),
    ],
    relatedCode: Object.fromEntries(run.lenses.flatMap((lens, index) => {
      const budgets = [finder.budgets[index], judging.budgets[index]].filter(budget => budget !== undefined)
      return budgets.length === 0
        ? []
        : [
            [
              lens.id,
              Math.max(...budgets),
            ],
          ]
    })),
  }
}

/** The candidates `run`'s panel judges, `candidates` of them, with the bound of a vote of each lens for one: none for a blank diff, which has no section to cite. */
function judgingOf(run: ProfileRun, largest: Section | undefined, budgets: ProfileBudgets, candidates: number, states: CoverageStates | undefined, related: boolean): Judging {
  return largest === undefined || candidates === 0
    ? { candidates: 0, bounds: [], budgets: [] }
    : {
        candidates,
        ...boundsOf(run, largest, budgets, states, true, related),
      }
}

/** The bound of a vote of each lens of `run`, in the lenses' order, for a finding or, with `candidate`, a scanner's candidate, and the budget of the related block each holds, `undefined` for a lens that holds none. */
function boundsOf(run: ProfileRun, largest: Section, budgets: ProfileBudgets, states: CoverageStates | undefined, candidate: boolean, related: boolean): Pick<Finder, 'bounds' | 'budgets'> {
  const bounded = run.lenses.map(lens => voteBound(run, lens, largest, budgets.lenses[lens.id].replyTokens, states, candidate, related))
  return {
    bounds: bounded.map(({ reserved }) => reserved),
    budgets: bounded.map(({ related: budget }) => budget),
  }
}

/** The findings a panel judges apart from the candidates of a scanner's report: how many, and what one vote of each lens reserves for one at most, in the lenses' order (empty when it judges none), with `budgets` as `Judging`'s. */
interface Finder {
  readonly count: number
  readonly bounds: readonly number[]
  readonly budgets: ReadonlyArray<number | undefined>
}

/** No finding judged, and no bound. */
const NO_FINDERS: Finder = { count: 0, bounds: [], budgets: [] }

/** The findings a judgment gives `run`'s panel, `count` of them, with the bound of a vote of each lens for one as a review's estimate bounds a finder's finding: none for a blank diff, which has no section to cite. */
function givenOf(run: ProfileRun, largest: Section | undefined, budgets: ProfileBudgets, count: number, states: CoverageStates | undefined, related: boolean): Finder {
  return largest === undefined || count === 0
    ? NO_FINDERS
    : {
        count,
        ...boundsOf(run, largest, budgets, states, false, related),
      }
}

/**
 * The estimate of a profile whose research makes no call: nothing is reserved for research, and no finding is voted, but a candidate of a scanner's report is, and so is each finding a judgment gives (`given`).
 * The votes of a judgment's findings carry the profile's documents, which `documents.vote` states. With `related`, a profile with a lens that asks states its blocks' budgets.
 */
function noCall(budgets: ProfileBudgets, run: ProfileRun, judging: Judging, related: boolean, given: Finder = NO_FINDERS): Planned {
  const panel = panelVotes(run, given, judging)
  return {
    estimate: {
      parts: [],
      votes: panel.votes,
      candidates: judging.candidates,
      vote: panel.vote,
      expected: 0,
      worst: panel.worst,
      findings: budgets.research.findings,
      maxFindings: budgets.research.maxFindings,
      provider: budgets.research.provider,
      documents: {
        research: 0,
        vote: given.count === 0
          ? 0
          : documentsAdd(run, budgets).vote,
      },
      ...relatedOf(run, panel, related),
    },
    voteCalls: panel.calls,
    extras: [],
    partsExpected: [],
    researchWorst: 0,
  }
}

/** What a profile's estimate states of related code: the budget of the block of each lens that asks, when the estimate counts it and the profile has such a lens. */
function relatedOf(run: ProfileRun, panel: PanelVotes, related: boolean): Pick<ProfileEstimate, 'relatedCode'> {
  return related && asksRelated(run)
    ? { relatedCode: panel.relatedCode }
    : {}
}

/** The largest section of the filtered diff, as `splitDiff` keys them; the whole diff when it keeps none, as a vote falls back on. */
function largestSection(sections: ReadonlyMap<string, string>, diff: string): Section {
  let largest: Section | undefined
  for (const [path, text] of sections) {
    const tokens = tokenBound(text)
    if (largest === undefined || tokens > largest.tokens) largest = { path, text, tokens }
  }
  return largest ?? {
    path: '',
    text: diff,
    tokens: tokenBound(diff),
  }
}

/** The pieces of a part at its three depths: 2 + 4 + 8. */
const PIECES = 2 ** (MAX_DEPTH + 1) - 2

/**
 * The most a research part's recovery spends beyond its own reservation, for a part of `d` diff tokens, `header`
 * tokens in its largest file header and `reservation` tokens in all, whose pieces' requests hold `extra` tokens
 * more than the part's: each of the `MAX_DEPTH` depths holds the diff once, and each of the `PIECES` pieces
 * repeats at most one header and holds the request's fixed text, its template reserve and its reply budget
 * (`reservation - d`) with what its own position adds. A part makes at most `PIECES + 1` calls whatever the
 * content, since a node of the tree makes one request.
 */
function recoveryBound(reservation: number, d: number, header: number, extra: number): number {
  return MAX_DEPTH * d + PIECES * (header + Math.max(0, reservation - d) + extra)
}

/** The tokens of the largest header, the lines before a section's first hunk, among the sections `slices` hold: the text recovery repeats in each piece it cuts. A section with no hunk is never cut, and repeats none. */
function largestHeader(sections: readonly DiffSection[], cuts: ReadonlyMap<number, Cut>, slices: readonly Slice[]): number {
  let largest = 0
  for (const { section } of slices) {
    const { text } = sections[section]
    const { starts } = cuts.get(section) ?? cutSection(text)
    if (starts.length === 0 || starts[0] === 0) continue
    largest = Math.max(largest, tokenBound(text.slice(0, starts[0] - 1)) + 1)
  }
  return largest
}

/**
 * The tokens a piece's request holds beyond its part's, as `researchRequest` builds them: the position of the
 * deepest piece (`piece 8 of 8`, the longest), and, for a research of one request, whose own request has no parts
 * block, the whole block its pieces gain. Both requests are built over no diff, since the difference is in the
 * fixed text alone.
 */
function pieceExtra(run: ProfileRun, ask: Ask, part: PartOf | undefined): number {
  const { instructions } = run.research
  const reserve = (position: PartOf | undefined): number => reservationOf(run.research, researchRequest(instructions, '', run.guidelines, position, ask, run.sent))
  const piece = { index: 2 ** MAX_DEPTH, count: 2 ** MAX_DEPTH }
  return Math.max(0, reserve({
    files: [],
    unlisted: 0,
    ...part,
    piece,
  }) - reserve(part))
}

/**
 * What the profile's documents add to the reservation of one research request and of one vote: each is the reservation of the
 * request over no diff with the run's documents less that of the same request without them (the probes of the startup refusal:
 * the research instructions without the do-not-report paragraph, no guidelines block, no rules in the rules block), and a vote's
 * is the largest among the lenses, whose providers may reserve differently. A profile with no document adds nothing.
 */
function documentsAdd(run: ProfileRun, budgets: ProfileBudgets): ProfileEstimate['documents'] {
  const present = presentOf(run, DOCUMENT_KINDS)
  if (present.length === 0) return { research: 0, vote: 0 }
  const { findings, replyTokens } = budgets.research
  const research = (without: readonly DocumentKind[]): number => reservationOf(run.research, researchProbe(run, replyTokens, findings, undefined, without))
  const vote = (lens: LensRun, without: readonly DocumentKind[]): number => reservationOf(lens, voteProbe(run, lens, budgets.lenses[lens.id].replyTokens, without))
  return {
    research: Math.max(0, research([]) - research(present)),
    vote: Math.max(0, ...run.lenses.map(lens => vote(lens, []) - vote(lens, present))),
  }
}

/** One profile's estimate, from the plan its research follows. */
function profileEstimate(run: ProfileRun, plan: ResearchPlan, diff: string, largest: Section, settings: EstimateSettings, judging: Judging, states: CoverageStates | undefined): Planned {
  const { findingsCap } = settings
  const budgets = settings.budgets[run.id]
  const reply = budgets.research.replyTokens ?? DEFAULT_REPLY_TOKENS
  const research = researchCalls(run, plan, diff, { findings: budgets.research.findings, replyTokens: budgets.research.replyTokens })
  if (research.length === 0) return noCall(budgets, run, judging, settings.relatedCode)
  const panel = panelVotes(run, {
    count: findingsCap,
    ...boundsOf(run, largest, budgets, states, false, settings.relatedCode),
  }, judging)
  const parts = research.map(call => call.reservation)
  const partsExpected = inSendOrder(research, plan).map(call => expectedOf(call.reservation, reply))
  const researchWorst = sum(research.map(call => call.reservation + recoveryBound(call.reservation, call.diff, call.header, call.extra)))
  return {
    estimate: {
      parts,
      votes: panel.votes,
      candidates: judging.candidates,
      vote: panel.vote,
      expected: sum(partsExpected),
      worst: researchWorst + panel.worst,
      findings: budgets.research.findings,
      maxFindings: budgets.research.maxFindings,
      provider: budgets.research.provider,
      documents: documentsAdd(run, budgets),
      ...relatedOf(run, panel, settings.relatedCode),
    },
    voteCalls: panel.calls,
    extras: research.map(call => call.extra),
    partsExpected,
    researchWorst,
  }
}

/** A research request the review would send: the part it holds, what the ledger reserves for it, the diff tokens it holds, its largest file header, and what a piece of it would hold beyond it. */
interface ResearchCall {
  /** The index of the part in the plan's packing, 0 for a request of the whole diff. */
  readonly part: number
  readonly reservation: number
  readonly diff: number
  readonly header: number
  readonly extra: number
}

/** The research requests in the order the review sends them: its parts largest first (`dispatchOrder`), a part the plan makes no request of left out. */
function inSendOrder(calls: readonly ResearchCall[], plan: ResearchPlan): ResearchCall[] {
  const rank = new Map((plan.packing === undefined
    ? [0]
    : dispatchOrder(plan.packing)).map((part, position) => [part, position]))
  return calls.toSorted((a, b) => (rank.get(a.part) ?? 0) - (rank.get(b.part) ?? 0))
}

/**
 * Each research request the review would send, in the plan's order, as a `ResearchCall` (what the ledger reserves for it, the
 * diff tokens it holds, its largest file header, and what a piece of it would hold beyond it), built as `research` builds
 * them: one request holding the whole filtered diff when the plan has no packing, else one per part whose text is
 * not blank, a plan of one part sending its text with no parts block, and a plan of several naming each part's
 * position among them and the change's files. A part that holds only white space is asked of no model.
 */
function researchCalls(run: ProfileRun, plan: ResearchPlan, diff: string, ask: Ask): ResearchCall[] {
  const { instructions } = run.research
  const reserve = (request: CompletionRequest): number => reservationOf(run.research, request)
  // The block each request carries is the one `research` builds for the files of its own text.
  const tests = (text: string): string | undefined => plan.testCoverage === undefined
    ? undefined
    : testCoverageBlock(splitDiff(text), plan.testCoverage.states, plan.testCoverage.budget)
  const { packing } = plan
  if (packing === undefined) {
    return [
      {
        part: 0,
        reservation: reserve(researchRequest(instructions, diff, run.guidelines, undefined, ask, run.sent, tests(diff))),
        diff: tokenBound(diff),
        header: largestHeader(plan.sections, new Map(), plan.sections.map((_, section) => ({ section }))),
        extra: pieceExtra(run, ask, undefined),
      },
    ]
  }
  const { parts } = packing
  const { files, unlisted } = plan.listed ?? { files: [], unlisted: 0 }
  return parts.flatMap((part, index) => {
    const text = partText(plan.sections, packing, part)
    if (text.trim() === '') return []
    const position = parts.length === 1
      ? undefined
      : {
          index: index + 1,
          count: parts.length,
          files,
          unlisted,
        }
    return [
      {
        part: index,
        reservation: reserve(researchRequest(instructions, text, run.guidelines, position, ask, run.sent, tests(text))),
        diff: part.tokens,
        header: largestHeader(plan.sections, packing.cuts, part.slices),
        extra: pieceExtra(run, ask, position),
      },
    ]
  })
}

/**
 * The most the ledger reserves for one vote of `lens`: the request for the longest finding citing the largest
 * section. The section is sent whole, unless the lens's voter states a room the section exceeds, as the panel
 * decides it: the room of the request with an empty diff block, and the room of the partial request, whose
 * block takes the section's header and the hunks nearest the cited line that fit. Then the vote is the partial
 * request filled to that room, the most such a context holds. A room of the partial request that states
 * nothing, or less than 0, sends the whole section, which the provider refuses as too large.
 *
 * With `candidate`, the vote is a scanner's candidate's: the longest one (`longestCandidate`, its scanner's name and rule id at their caps)
 * with the longest rule text a report gives (`MAX_SCANNER_RULE`) in its own block, and no review rule, which a candidate never cites.
 *
 * A lens that asks for test coverage of a run that reads it, in a review that read a coverage report (`states`), holds the longest line the
 * block gives a vote, `MAX_VOTE_COVERAGE` bytes, in a block of its own, whoever found the finding.
 *
 * With `related`, a lens that asks for related code (`LensRun.relatedCode`) holds, in a block of its own, the most the review gives it: `'x'` repeated its
 * budget `B` (`relatedBudget`), asked of the requests of the vote's context as the review asks them, the diff block chosen as it is with no related code. A
 * budget of 0 holds no block, the request a vote that carries none is. The vote is bounded by its `reserved` tokens, and `related` states `B`.
 */
function voteBound(run: ProfileRun, lens: LensRun, largest: Section, replyTokens: number | undefined, states: CoverageStates | undefined, candidate: boolean, related: boolean): VoteBound {
  const finding = candidate
    ? longestCandidate(largest.path)
    : longestFinding(largest.path)
  // The finding does not exist yet: its vote holds, at most, the largest rule the review sends.
  const rule = candidate
    ? undefined
    : largestRule(run.sent ?? [])
  const facts: VoteFacts = {
    ...candidate
      ? {
          scannerRule: 'x'.repeat(MAX_SCANNER_RULE),
        }
      : {},
    ...run.testCoverage && lens.testCoverage && states !== undefined
      ? {
          testCoverage: 'x'.repeat(MAX_VOTE_COVERAGE),
        }
      : {},
  }
  const request = (context: string, partial = false, relatedCode?: string): CompletionRequest => voteRequest(lens.instructions, finding, context, run.guidelines, partial, { replyTokens }, rule, relatedCode === undefined
    ? facts
    : { ...facts, relatedCode })
  const room = roomOf(lens, request(''))
  let context = largest.text
  let partial = false
  if (room !== undefined && largest.tokens > room) {
    const partialRoom = roomOf(lens, request('', true))
    if (partialRoom !== undefined && partialRoom >= 0) {
      context = 'x'.repeat(Math.min(partialRoom, largest.tokens))
      partial = true
    }
  }
  if (!related || !lens.relatedCode) {
    return {
      reserved: reservationOf(lens, request(context, partial)),
    }
  }
  const budget = relatedBudget(lens, () => request(''), () => request(context, partial, ''))
  return {
    reserved: reservationOf(lens, request(context, partial, budget === 0
      ? undefined
      : 'x'.repeat(budget))),
    related: budget,
  }
}

/** What a vote of one lens is bounded at: the tokens its request reserves, and, for a lens that asks for related code in an estimate that counts it, the budget its block was given. */
interface VoteBound {
  readonly reserved: number
  readonly related?: number
}

/** A call the review may make, as the review's limit sees it: what it reserves and how many of it a review may make. */
interface Call {
  readonly bound: number
  readonly count: number
}

/** The `slots` largest of `calls`, each counted as many times as it may be made: with fewer calls than slots, every call is taken. */
function largestCalls(calls: readonly Call[], slots: number): Call[] {
  let free = slots
  const taken: Call[] = []
  for (const { bound, count } of [...calls].sort((a, b) => b.bound - a.bound)) {
    if (free === 0) break
    const times = Math.min(count, free)
    taken.push({ bound, count: times })
    free -= times
  }
  return taken
}

/** The sum of the bounds of `calls`, each counted as many times as it may be made. */
function reserved(calls: readonly Call[]): number {
  return sum(calls.map(({ bound, count }) => bound * count))
}

/** The sum of the `slots` largest bounds among `calls`, each counted as many times as it may be made: with fewer calls than slots, every call counts. */
function largestAtOnce(calls: readonly Call[], slots: number): number {
  return reserved(largestCalls(calls, slots))
}

/**
 * What the calls that run at once reserve: with `concurrency` set, the sum of the `concurrency` largest bounds among every research
 * part and every vote of every profile, a lens's vote counted once per finding or candidate it may judge, `findingsCap` times
 * for the finder's findings, since the review's limit is one for all its profiles. With it unset, each provider's own calls are taken up to where its lane starts, the largest
 * bounds first, and the `REVIEW_CEILING` largest of those among every provider count: the lanes at their start, under the ceiling.
 * With fewer calls than slots, every call counts.
 */
function reservedAtOnce(planned: ReadonlyArray<{ readonly run: ProfileRun, readonly estimate: ProfileEstimate, readonly voteCalls: readonly VoteCall[] }>, concurrency: number | undefined): number {
  const calls = planned.flatMap(({ run, estimate, voteCalls }) => [
    ...estimate.parts.map(bound => ({
      target: run.research,
      call: { bound, count: 1 },
    })),
    ...voteCalls.map(({ lens, call }) => ({ target: lens, call })),
  ])
  if (concurrency !== undefined) return largestAtOnce(calls.map(({ call }) => call), concurrency)
  const lanes = new Map<Provider, { readonly start: number, readonly calls: Call[] }>()
  for (const { target, call } of calls) {
    const lane = lanes.get(target.provider) ?? {
      start: laneStart(target),
      calls: [],
    }
    lane.calls.push(call)
    lanes.set(target.provider, lane)
  }
  return largestAtOnce([
    ...lanes.values(),
  ].flatMap(lane => largestCalls(lane.calls, lane.start)), REVIEW_CEILING)
}

/** How many settings a provider states it can move by itself: its thinking, its structured output, and its stream, which steps down twice and counts as two. */
function settingsOf({ adapts }: Target): number {
  return Number(adapts?.thinking !== undefined) + Number(adapts?.prompt === true) + (adapts?.stream === true
    ? 2
    : 0)
}

/**
 * What the calls an adaptation sends once more may reserve at most. A provider that states it can move a setting
 * sends, per setting and review, one probe, and the calls already in flight beside it at most once more each once
 * the setting has moved (at most `concurrency` calls in all, or, with lanes, the review's ceiling of 16 calls of the provider), so the bound is, per provider and per setting its
 * `adapts` states, the `concurrency` (else `REVIEW_CEILING`) largest bounds among its own calls: its research parts, each with what a piece's
 * position adds, since a piece may be the call sent again, and its votes. A provider that states no `adapts`
 * (an explicit setting, a structured output that is no `json`, a provider object) sends no probe and adds nothing. A
 * provider is counted once across the profiles and roles that share it, as the review's one limit shares its slots.
 */
function adaptationBound(planned: ReadonlyArray<{ readonly run: ProfileRun, readonly estimate: ProfileEstimate, readonly extras: readonly number[], readonly voteCalls: readonly VoteCall[] }>, settings: EstimateSettings): number {
  const providers = new Map<Provider, { readonly settings: number, readonly calls: Call[] }>()
  const add = (target: Target, calls: readonly Call[]): void => {
    const moved = settingsOf(target)
    if (moved === 0) return
    const entry = providers.get(target.provider) ?? { settings: moved, calls: [] }
    entry.calls.push(...calls)
    providers.set(target.provider, entry)
  }
  for (const { run, estimate, extras, voteCalls } of planned) {
    add(run.research, estimate.parts.map((part, index) => ({ bound: part + extras[index], count: 1 })))
    for (const { lens, call } of voteCalls) add(lens, [call])
  }
  return sum([
    ...providers.values(),
  ].map(entry => entry.settings * largestAtOnce(entry.calls, settings.concurrency ?? REVIEW_CEILING)))
}

/** Whether a call of `target` that gets a bad reply sends it once more as it is: its provider states a retry, which the once-more send is one of. */
function sendsOnceMore(target: Target): boolean {
  return target.retries >= 1
}

/**
 * What the calls a bad reply sends once more may reserve at most: every call of a provider that states a retry
 * (`sendsOnceMore`) once more, whatever its thinking, since any of its calls may be the one. Per profile, its research
 * parts each with recovery's bound when its research provider does, and the votes of each lens whose provider does, `findingsCap`
 * of them for the finder's findings and one for each candidate, at their bounds.
 */
function onceMoreBound(planned: ReadonlyArray<{ readonly run: ProfileRun, readonly researchWorst: number, readonly voteCalls: readonly VoteCall[] }>): number {
  return sum(planned.map(({ run, researchWorst, voteCalls }) => (sendsOnceMore(run.research)
    ? researchWorst
    : 0) + sum(voteCalls.map(({ lens, call }) => sendsOnceMore(lens)
    ? call.count * call.bound
    : 0))))
}
