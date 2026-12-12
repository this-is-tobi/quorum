import { DOCUMENT_KINDS } from './documents.ts'
import { issuePath } from './errors.ts'
import type { ConfigIssue } from './errors.ts'
import { MIN_PART_TOKENS } from './parts.ts'
import type { CompletionRequest } from './ports.ts'
import { DEFAULT_MAX_FINDINGS, researchRequest, voteRequest } from './prompts.ts'
import type { PartOf } from './prompts.ts'
import { reservationOf, roomOf } from './stages/context.ts'
import type { LensRun, ProfileRun, Target } from './stages/context.ts'
import { largestRule } from './rules.ts'
import { requestTokens, VOTE_TOKENS } from './tokens.ts'
import type { DocumentKind } from './types.ts'
import { longestFinding } from './verify.ts'

/**
 * The reply budget of each request kind, which the core derives from what a provider states of itself (its
 * window, its `maxTokens` and its `thinking`) so that a reply of one kind is never given more room than it
 * needs, nor less than it must have. With `W` the window, `M` the profile's `maxFindings`, `F` `FINDING_TOKENS`, `E`
 * `ENVELOPE_TOKENS` and `T` the thinking allowance (`THINKING_TOKENS`):
 *
 * - a research reply takes `R = min(M * F + E + T, floor(W / 4))`: what its findings and its thinking need,
 *   and at most a quarter of the window, so three quarters stay for the request. With `maxTokens` set, `R` is
 *   `maxTokens`: the owner's ceiling, the decision of the one who knows the server;
 * - the research request asks for `N = max(1, min(M, floor((R - T' - E) / F)))` findings, `T' = min(T, floor(R / 2))`,
 *   so the thinking keeps its room and takes at most half of the budget. `N'` is the same without the
 *   thinking, `max(1, min(M, floor((R - E) / F)))`, for a model that shows none;
 * - a vote takes `V = min(maxTokens, VOTE_TOKENS + T, floor(W / 4))`: 1024 tokens hold a verdict and its
 *   reasoning, and the thinking allowance comes on top. `maxTokens` is a ceiling of the vote too, so a large
 *   one set for research no longer reserves that much for every vote.
 *
 * A learned cut on the way gives the provider a `ceiling`, which `min`s into `R` and `V` when `maxTokens` is unset, and
 * N follows from the lowered `R`. A provider that states no window then has a budget of the ceiling's size.
 *
 * A term whose fact a provider does not state drops out: with neither a window nor `maxTokens`, `R` and `V`
 * are undefined, the request sizes nothing and `N` is `M`, so a provider object that states nothing is
 * reserved and asked as it always was.
 *
 * Room accounting reads the same budgets against what a provider states of its room (`Provider.room`): the
 * request is built with its reply budget, and the room it leaves for a diff is the provider's own answer.
 * A provider that states no room has none, and nothing here checks it; its size guard refuses each request too
 * large, as it always did. See `profileBudgets` and `roomIssues`.
 *
 * The allowances sit below OpenAI's advice of 25 000 tokens for reasoning and outputs, since quorum's replies
 * are short and recovery lowers the thinking of a reply that is cut off. `FINDING_TOKENS` is an assumption,
 * the design's placeholder: no recorded run holds the output tokens of one finding, so the figure is not yet
 * measured.
 */

/** The output tokens one finding takes, a placeholder until a recorded run measures it (an assumption). */
export const FINDING_TOKENS = 256

/** The output tokens of a research reply's envelope, around its findings. */
export const ENVELOPE_TOKENS = 32

export { DEFAULT_MAX_FINDINGS }

/** How much a provider is told to think: its own default, a lowered level, or none. */
export type ThinkingLevel = 'default' | 'low' | 'off'

/** The tokens a reply is given for thinking, by level. */
export const THINKING_TOKENS: Readonly<Record<ThinkingLevel, number>> = { off: 0, low: 4096, default: 8192 }

/**
 * What a provider states of its replies: its window and its `maxTokens` when it sets them, and its thinking level, `default`
 * when unstated. A `ceiling` is what a review learned: the reply a cut on the way lets through, which holds a derived
 * research and vote budget down to it, and never a `maxTokens`, the owner's decision.
 */
export interface ReplyFacts {
  readonly window?: number
  readonly maxTokens?: number
  readonly thinking: ThinkingLevel
  readonly ceiling?: number
}

/** The reply budgets of one provider, in tokens: undefined where nothing is stated to size a reply by. */
export interface ReplyBudget {
  readonly research: number | undefined
  readonly vote: number | undefined
  /** The findings a research request asks for at most: `N`. */
  readonly findings: number
  /** The findings it asks for from a model that shows no thinking: `N'`. */
  readonly findingsWithoutThinking: number
}

/**
 * The reply budgets of `facts`' provider on `window`, the effective window, which is the stated one until a
 * review learns another: a research reply's, a vote's, and the findings a research request asks for with and
 * without the thinking allowance.
 */
export function replyBudget(facts: ReplyFacts, window: number | undefined, maxFindings: number): ReplyBudget {
  const thinking = THINKING_TOKENS[facts.thinking]
  const quarter = window === undefined
    ? Number.POSITIVE_INFINITY
    : Math.floor(window / 4)
  const { maxTokens } = facts
  // A ceiling holds a derived budget down; a maxTokens the provider sets is never lowered.
  const ceiling = maxTokens === undefined
    ? facts.ceiling
    : undefined
  const limit = ceiling ?? Number.POSITIVE_INFINITY
  const research = maxTokens ?? (window === undefined && ceiling === undefined
    ? undefined
    : Math.min(maxFindings * FINDING_TOKENS + ENVELOPE_TOKENS + thinking, quarter, limit))
  const vote = maxTokens === undefined && window === undefined && ceiling === undefined
    ? undefined
    : Math.min(maxTokens ?? Number.POSITIVE_INFINITY, VOTE_TOKENS + thinking, quarter, limit)
  if (research === undefined) {
    return {
      research,
      vote,
      findings: maxFindings,
      findingsWithoutThinking: maxFindings,
    }
  }
  const held = (tokens: number): number => Math.max(1, Math.min(maxFindings, Math.floor((research - tokens - ENVELOPE_TOKENS) / FINDING_TOKENS)))
  return {
    research,
    vote,
    findings: held(Math.min(thinking, Math.floor(research / 2))),
    findingsWithoutThinking: held(0),
  }
}

/** What a profile's budgets read of a quorum's settings: `partTokens` and `maxReviewTokens` size the worst case of a research part. The replies are sized by the run's own `maxFindings`. */
export interface BudgetSettings {
  readonly partTokens: number
  readonly maxReviewTokens: number
}

/** The budgets of one profile: its research provider's, with the findings its requests ask for, and each lens's voter's. */
export interface ProfileBudgets {
  readonly research: {
    readonly provider: string
    readonly window?: number
    readonly replyTokens?: number
    readonly findings: number
    readonly findingsWithoutThinking: number
    /** The findings a request asks for at most before the reply budget narrows them: the run's `maxFindings`, N's ceiling. */
    readonly maxFindings: number
    /**
     * The tokens of diff the provider's stated room leaves a request with its reply budget and N at `maxFindings`: the
     * one-request research's (an empty diff), and a part's, whose parts block lists no file and is at its smallest.
     * Absent for a provider that states no room, or states one it cannot say for a request.
     */
    readonly rooms?: { readonly one: number, readonly part: number }
    /**
     * What the ledger reserves for a part that holds as much diff as its room and `partTokens` allow, and how many of them
     * the review's token cap holds: the worst case of a part that lists no file. Where `partTokens` bounds the diff, the
     * figure runs low and `holds` high, by the size of the file list a real part carries; where the room bounds it, both
     * are exact. Set with `rooms`.
     */
    readonly worstPart?: { readonly tokens: number, readonly holds: number }
  }
  readonly lenses: Readonly<Record<string, {
    readonly provider: string
    readonly window?: number
    readonly replyTokens?: number
    /** The tokens of diff the voter's stated room leaves the vote for the longest finding. */
    readonly room?: number
  }>>
}

/** The facts a target stated when the quorum was created. */
export function factsOf(target: Target): ReplyFacts {
  return {
    thinking: target.thinking,
    ...target.window === undefined
      ? {}
      : { window: target.window },
    ...target.maxTokens === undefined
      ? {}
      : { maxTokens: target.maxTokens },
  }
}

/** A window and a reply budget as a profile's budgets hold them: each left out when it is undefined. */
function sizes(window: number | undefined, replyTokens: number | undefined): { readonly window?: number, readonly replyTokens?: number } {
  return {
    ...window === undefined
      ? {}
      : { window },
    ...replyTokens === undefined
      ? {}
      : { replyTokens },
  }
}

/** The position a part's request is sized at: the hundredth of a hundred, three digits for each, which lists no file. Its parts block is the smallest that a change of many parts gives, since the files it would list depend on the diff. */
const PART_POSITION: PartOf = {
  index: 100,
  count: 100,
  files: [],
  unlisted: 0,
}

/**
 * Whether `run` has documents of each kind to put in its requests: the guidelines and the do-not-report text when the profile
 * holds some, and the rules when it sends a rule, since a profile that lists rules and sends none carries no block, and its
 * votes no rule.
 */
const CARRIES: Readonly<Record<DocumentKind, (run: ProfileRun) => boolean>> = {
  guidelines: run => run.guidelines !== undefined,
  'do-not-report': run => run.doNotReport !== undefined,
  rules: run => run.sent !== undefined && run.sent.length > 0,
}

/** The kinds of `kinds` that `run` holds documents of, in the order given. */
export function presentOf(run: ProfileRun, kinds: readonly DocumentKind[]): DocumentKind[] {
  return kinds.filter(kind => CARRIES[kind](run))
}

/**
 * The research request of `run` over an empty diff, one request or, with `part`, a part's, asking for `maxFindings` findings, the widest its N line can be.
 * With `without`, the same request built without the documents of those kinds, which is how a refusal and the estimate tell what they add: no
 * guidelines block, the instructions without the do-not-report paragraph, and no rules in the rules block. A profile that lists rules still asks
 * for the sixth field of a finding without them: that text is the instructions', and what the rules add is their block.
 */
export function researchProbe(run: ProfileRun, replyTokens: number | undefined, maxFindings: number, part?: PartOf, without: readonly DocumentKind[] = []): ReturnType<typeof researchRequest> {
  const kept = (kind: DocumentKind): boolean => !without.includes(kind)
  const instructions = kept('do-not-report')
    ? run.research.instructions
    : run.texts.prompt
  const guidelines = kept('guidelines')
    ? run.guidelines
    : undefined
  const rules = kept('rules') || run.sent === undefined
    ? run.sent
    : []
  return researchRequest(instructions, '', guidelines, part, { findings: maxFindings, replyTokens }, rules)
}

/**
 * The vote request of `lens` for the longest finding, over an empty diff: the one the estimate's bound and the startup refusal size a vote by.
 * It carries the largest rule the run sends, the most a vote of a finding that cites one holds, since the finding does not exist yet.
 * With `without`, the same request built without the documents of those kinds, of which a vote carries the guidelines and that one rule.
 */
export function voteProbe(run: ProfileRun, lens: LensRun, replyTokens: number | undefined, without: readonly DocumentKind[] = []): ReturnType<typeof voteRequest> {
  const guidelines = without.includes('guidelines')
    ? undefined
    : run.guidelines
  const rule = without.includes('rules')
    ? undefined
    : largestRule(run.sent ?? [])
  return voteRequest(lens.instructions, longestFinding(''), '', guidelines, false, { replyTokens }, rule)
}

/** The rooms of a profile's research and the worst case of its parts, or none when its research provider states no room. */
function researchRooms(run: ProfileRun, replyTokens: number | undefined, settings: BudgetSettings): Pick<ProfileBudgets['research'], 'rooms' | 'worstPart'> {
  if (run.research.room === undefined) return {}
  const one = roomOf(run.research, researchProbe(run, replyTokens, run.maxFindings))
  const partProbe = researchProbe(run, replyTokens, run.maxFindings, PART_POSITION)
  const part = roomOf(run.research, partProbe)
  if (one === undefined || part === undefined) return {}
  // A request's reservation grows by a token for each token of diff, one per byte as the size guard counts, so the part that fills its room is the empty one's reservation and that many tokens: no diff of up to `partTokens` bytes is built.
  const tokens = reservationOf(run.research, partProbe) + Math.max(0, Math.min(settings.partTokens, part))
  return {
    rooms: { one, part },
    worstPart: {
      tokens,
      holds: Math.floor(settings.maxReviewTokens / tokens),
    },
  }
}

/**
 * The reply budgets and the rooms of one profile, from its providers' stated facts and the window `windowOf` gives each of
 * them, frozen. `createQuorum` calls it with the stated windows (`target => target.window`); a later phase calls it again
 * for each review with the effective ones, and the signature stays. The run's `maxFindings` sizes N, and `settings` gives
 * `partTokens` and `maxReviewTokens`, which size the worst case of a part.
 *
 * The rooms are what each provider states for the requests the review sends (`roomOf`), so a provider that states none has none:
 * the research's, for the one-request research and a part, and each lens's, for the vote of the longest finding.
 */
export function profileBudgets(run: ProfileRun, windowOf: (target: Target) => number | undefined, settings: BudgetSettings): ProfileBudgets {
  const research = windowOf(run.research)
  const budget = replyBudget(factsOf(run.research), research, run.maxFindings)
  return freezeBudgets({
    research: {
      provider: run.research.ref.id,
      ...sizes(research, budget.research),
      findings: budget.findings,
      findingsWithoutThinking: budget.findingsWithoutThinking,
      maxFindings: run.maxFindings,
      ...researchRooms(run, budget.research, settings),
    },
    lenses: Object.fromEntries(run.lenses.map((lens) => {
      const window = windowOf(lens)
      const replyTokens = replyBudget(factsOf(lens), window, run.maxFindings).vote
      const room = lens.room === undefined
        ? undefined
        : roomOf(lens, voteProbe(run, lens, replyTokens))
      return [
        lens.id,
        {
          provider: lens.ref.id,
          ...sizes(window, replyTokens),
          ...room === undefined
            ? {}
            : { room },
        },
      ]
    })),
  })
}

/** `budgets` and everything it holds, frozen: a quorum's budgets are read by every review and printed, and nothing changes them. */
function freezeBudgets(budgets: ProfileBudgets): ProfileBudgets {
  const { rooms, worstPart } = budgets.research
  if (rooms !== undefined) Object.freeze(rooms)
  if (worstPart !== undefined) Object.freeze(worstPart)
  for (const lens of Object.values(budgets.lenses)) Object.freeze(lens)
  Object.freeze(budgets.research)
  Object.freeze(budgets.lenses)
  return Object.freeze(budgets)
}

/** What a refusal calls each kind of document, in its terms and in its fix. */
const DOCUMENT_WORDS: Readonly<Record<DocumentKind, string>> = {
  guidelines: 'the guidelines',
  'do-not-report': 'the do-not-report text',
  rules: 'the rules',
}

/** What a vote's refusal calls each kind of document in its terms: a vote carries the one rule its finding cites, counted at the largest, but the fix still names the rules. */
const VOTE_WORDS: Readonly<Record<DocumentKind, string>> = {
  ...DOCUMENT_WORDS,
  rules: 'the rule it cites, at the largest',
}

/** What every refusal ends on, after the documents it names to shorten, when it names any. */
const LOWER = 'lower maxTokens, or state a larger window'

/** What a refusal ends on for a target a server's read lowered: stating a larger window would change nothing, since a read only lowers, so the fix is to load the model with one. */
const LOWER_LOADED = 'lower maxTokens, or load the model with a larger window'

/** What a refusal ends on for a target whose window is the model's trained context, the most its server loads: no setting and no load raises it, so the fix is a model trained on a larger one. */
const LOWER_TRAINED = 'lower maxTokens, or use a model trained on a larger context'

/** Where a refusal's window comes from: the provider states it, a server's read lowered it to the window it loaded, or a read lowered it to the model's trained context. */
type WindowSource = 'stated' | 'loaded' | 'trained'

/** What a refusal calls its window, by where it comes from. */
const WINDOW_WORDS: Readonly<Record<WindowSource, (window: number) => string>> = {
  stated: window => `contextTokens ${window}`,
  loaded: window => `the server's loaded window ${window}`,
  trained: window => `the model's trained context ${window}`,
}

/** What a refusal ends on, by where its window comes from. */
const LOWER_WORDS: Readonly<Record<WindowSource, string>> = {
  stated: LOWER,
  loaded: LOWER_LOADED,
  trained: LOWER_TRAINED,
}

/** Where `target`'s window comes from: a read's lowering, as the trained context or as the window a server loaded, or its provider's statement. */
function sourceOf(target: Pick<Target, 'loaded' | 'trained'>): WindowSource {
  if (target.loaded === undefined) return 'stated'
  return target.trained === true
    ? 'trained'
    : 'loaded'
}

/** One term of a request's fixed tokens, as a refusal names it. */
interface Part {
  readonly words: string
  readonly tokens: number
}

/** The term of one document: the words that name it in the refusal's terms, and the words the fix names it by, which a fix reuses as they are for every request. */
interface DocumentPart extends Part {
  readonly fix: string
}

/** The terms a request's fixed tokens are split into: its instructions, and each document it carries. */
interface Parts {
  readonly instructions: Part
  readonly documents: readonly DocumentPart[]
}

/**
 * The `fixed` tokens of a request as terms that add up to them: each document `present` is what the request holds more than the
 * one `probe` builds without it, named in the terms as `named` says (the fix names it as `DOCUMENT_WORDS` does), and the
 * instructions, named `words`, are the rest, the finding or the fences included.
 */
function partsOf(fixed: number, words: string, present: readonly DocumentKind[], probe: (without: DocumentKind) => CompletionRequest, named: Readonly<Record<DocumentKind, string>> = DOCUMENT_WORDS): Parts {
  const documents = present.map(kind => ({ words: named[kind], fix: DOCUMENT_WORDS[kind], tokens: fixed - requestTokens(probe(kind)) }))
  return {
    instructions: { words, tokens: fixed - documents.reduce((total, document) => total + document.tokens, 0) },
    documents,
  }
}

/** The terms of a refusal's fixed tokens as it counts them: the instructions alone, when no document is carried, else each with its tokens, joined by `, ` and ` and `. */
function countedParts({ instructions, documents }: Parts): string {
  if (documents.length === 0) return instructions.words
  const terms = [instructions, ...documents].map(part => `${part.words} (${part.tokens})`)
  return `${terms.slice(0, -1).join(', ')} and ${terms.at(-1)}`
}

/** What a refusal says to lower: the documents it names, the largest first, then the reply and the window. */
function fixOf({ documents }: Parts, source: WindowSource): string {
  const largest = documents.toSorted((first, second) => second.tokens - first.tokens)
  const lower = LOWER_WORDS[source]
  return largest.length === 0
    ? lower
    : `shorten ${largest.map(document => document.fix).join(' or ')}, ${lower}`
}

/**
 * One refusal: the request `subject` names leaves `room` tokens for the diff of a window whose other tokens are `fixed`, the chat template, and the reply.
 * A room below 0 is no number of tokens a person reads as one: its other tokens pass the window by `-room`, which the refusal says instead.
 * The `parts` split `fixed` into the instructions and each document the request carries, and the fix names those documents, the largest first.
 * Every figure stays the integer a person compares with a setting. A window a server's read lowered below `contextTokens` is named as
 * the server's loaded window, and its fix is to load the model with a larger one, since stating one changes nothing; one that is the
 * model's trained context is named so, and its fix is a model trained on a larger one, since a server loads no more than that.
 */
function refusal(subject: string, facts: { readonly room: number, readonly window: number, readonly fixed: number, readonly reply: number, readonly parts: Parts, readonly source: WindowSource }): string {
  const template = facts.window - facts.fixed - facts.reply - facts.room
  const leaves = facts.room < 0
    ? `leaves no tokens for the diff, its other tokens ${-facts.room} over the window, where a hunk may need ${MIN_PART_TOKENS}`
    : `leaves ${facts.room} tokens for the diff, less than the ${MIN_PART_TOKENS} a hunk may need`
  return `${subject} ${leaves}: ${WINDOW_WORDS[facts.source](facts.window)} counts ${facts.fixed} for ${countedParts(facts.parts)}, ${template} for the chat template and ${facts.reply} for the reply: ${fixOf(facts.parts, facts.source)}`
}

/** Whether a room is one `roomIssues` refuses: below `MIN_PART_TOKENS`, for a provider whose window and reply budget the refusal can name. */
function isShort(room: number | undefined, window: number | undefined, replyTokens: number | undefined): boolean {
  return room !== undefined && room < MIN_PART_TOKENS && window !== undefined && replyTokens !== undefined
}

/**
 * The rooms of `budgets` that `roomIssues` refuses, by its own conditions: whether the research's is short, and the ids of the lenses
 * whose vote's is. `roomIssues` refuses these and no other, and a refusal names the providers of these alone.
 */
export function shortRooms(budgets: ProfileBudgets): { readonly research: boolean, readonly lenses: ReadonlySet<string> } {
  const { research } = budgets
  return {
    research: isShort(research.rooms?.one, research.window, research.replyTokens),
    lenses: new Set(Object.entries(budgets.lenses)
      .filter(([, lens]) => isShort(lens.room, lens.window, lens.replyTokens))
      .map(([id]) => id)),
  }
}

/**
 * The profile's startup refusals, at `profiles.<id>`: a research provider whose room for the one-request research,
 * with N at `maxFindings` and an empty diff, is below `MIN_PART_TOKENS` (1024), and a voter whose room for the vote of
 * the longest finding over an empty diff is. A hunk may need that much, so such a profile would run every request into
 * a `request-too-large` gap. A part's room never refuses: its parts block depends on the diff. Each message names the
 * provider's id and the figures that add up to its window: the fixed text, the core's `requestTokens` of the request, the reply
 * budget, the room, and the chat template, which is what the stated room leaves of the window besides them, so the
 * adapter's own reserve (512, or 4096 for `claude-code`) is read, never assumed.
 *
 * The fixed text is split in the figures that add up to it: the instructions, and each document the request carries, which is
 * the tokens of the request less those of the same request built without that document, so a person reads what to shorten. A
 * research request carries the guidelines, the do-not-report text and the rules, a vote the guidelines and the one rule its finding
 * cites; a profile with none names the instructions alone. The rules are the whole block of every rule the run lists, since the run
 * given is the compiled one or a review's before it narrows to the rules a change sends: the refusal does not depend on the
 * change's files. A vote's rule is counted at the largest rule the run lists, `the rule it cites, at the largest`, and the fix names
 * it as the rules, since shortening any of them is what lowers it.
 *
 * A provider that states no room is checked by nothing here, and neither is one that states a room and no window or reply
 * budget, whose message could not name its figures: the size guard of each of its requests stays.
 */
export function roomIssues(id: string, budgets: ProfileBudgets, run: ProfileRun, maxFindings: number): ConfigIssue[] {
  const path = issuePath(['profiles', id])
  const messages = new Set<string>()
  const short = shortRooms(budgets)
  const { research } = budgets
  if (short.research && research.rooms !== undefined && research.window !== undefined && research.replyTokens !== undefined) {
    const { replyTokens } = research
    const fixed = requestTokens(researchProbe(run, replyTokens, maxFindings))
    messages.add(refusal(`the research request on ${research.provider}`, {
      room: research.rooms.one,
      window: research.window,
      fixed,
      reply: replyTokens,
      parts: partsOf(fixed, 'the instructions', presentOf(run, DOCUMENT_KINDS), without => researchProbe(run, replyTokens, maxFindings, undefined, [without])),
      source: sourceOf(run.research),
    }))
  }
  for (const lens of run.lenses) {
    const { room, window, replyTokens, provider } = budgets.lenses[lens.id]
    if (!short.lenses.has(lens.id) || room === undefined || window === undefined || replyTokens === undefined) continue
    const fixed = requestTokens(voteProbe(run, lens, replyTokens))
    messages.add(refusal(`the vote request on ${provider} for the longest finding`, {
      room,
      window,
      fixed,
      reply: replyTokens,
      parts: partsOf(fixed, 'the instructions and the finding', presentOf(run, ['guidelines', 'rules']), without => voteProbe(run, lens, replyTokens, [without]), VOTE_WORDS),
      source: sourceOf(lens),
    }))
  }
  return [...messages].map(message => ({ path, message }))
}
