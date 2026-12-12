/**
 * The schema of what a review reports while it runs: one strict object for each member of `QuorumEvent`, in its
 * order, and the line the CLI writes beside them under `--progress json`. `event-schema.spec.ts` holds the output
 * type of `eventSchema` equal to `QuorumEvent`, `readonly` aside, as `result-schema.spec.ts` holds the result's, so
 * an event the core adds, drops or retypes fails the typecheck; and it reads the events of every recorded review, of
 * a fake review and of `EVENT_SAMPLES`, each refused with an unknown key.
 *
 * The parts an event shares with a result (a flag, a gap, a provider's ref, the context record, a vote's failure)
 * are the result's own, exported from `result-schema.ts`, and so are the lists they share (a confidence, the stage
 * names, why a finding has no related code) and the patterns of an id: a profile's, a finding's and, as `COMMIT_ID`,
 * a commit's. The error kinds are those of `errors.ts`. Every count and every duration is a whole number from 0, as
 * the core rounds them, and the one string the core caps, the model a call's reply named, holds to its cap
 * (`MAX_MODEL`); the other strings are words the code wrote, or the finder's and the server's, which a reader treats
 * as untrusted whatever a schema says. This schema is the shape of an event as a program reads it off a JSON line,
 * never a check a review runs.
 *
 * `quorum check` tells its progress in three events of its own, `CheckEvent` of `check.ts`: `checkEventSchema` holds them,
 * and the record of a provider's check, `providerCheckSchema`, the way `eventSchema` holds a review's. `event-schema.spec.ts`
 * pins their output types equal to `CheckEvent` and `ProviderCheck` as it pins the review's.
 */

import { z } from 'zod'
import { COMMIT_ID } from './documents.ts'
import { NO_ANSWERS, PROVIDER_ERROR_KINDS } from './errors.ts'
import { adaptation, amount, confidence, contextRecord, count, findingId, flag, httpStatus, incompleteEntry, leftOutFile, profileId, profileProviders, providerRef, relatedHeld, relatedNone, relatedOffReason, stageName, usageSchema, voteFailure } from './result-schema.ts'
import { MAX_MODEL } from './verify.ts'

/** What a call asks for: a research part, or one lens's vote on a finding. */
const role = z.enum(['research', 'vote'])

/** Where a research call stands in its profile's research (`Position`): the part, and the piece of it when recovery split it. */
const position = z.strictObject({
  index: count,
  count,
  piece: z.strictObject({
    index: count,
    count,
  }).optional(),
})

/** What a failed call says of itself (`CallFailure`): facts, never a server's words. */
const callFailure = z.strictObject({
  kind: z.enum(PROVIDER_ERROR_KINDS),
  status: httpStatus.optional(),
  exhausted: z.literal(true).optional(),
  refused: z.literal('stream').optional(),
  stalledMs: count.optional(),
  ceilingMs: count.optional(),
  cutAfterMs: count.optional(),
})

/** Why a read of a server's own numbers gave none (`WindowFailure`). */
const windowFailure = z.enum([
  'network',
  'timeout',
  'http',
  'unreadable',
  'not-loaded',
])

/** What a `call:retry` and a `call` say of a reply that came back and could not be read (`UnusableReply`). */
const unusableReply = z.strictObject({
  kind: z.literal('unusable-reply'),
})

const noAnswer = z.enum(NO_ANSWERS)

/** What became of a research part (`PartOutcome`). */
const partOutcome = z.enum([
  'reviewed',
  'request-too-large',
  'token-cap',
  'review-deadline',
  'interrupted',
  'research-failed',
  'provider-down',
  'reply-cut-off',
])

/** What `run:start` says of related code (`RelatedStart`): on, with the commit it is read at, or off, with the reason. */
const relatedStart = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('on'),
    commit: z.string().regex(COMMIT_ID),
    basis: z.enum(['merge-base', 'head', 'commit']),
    lenses: z.record(profileId, z.array(z.string())),
  }),
  z.strictObject({
    status: z.literal('off'),
    reason: relatedOffReason,
  }),
])

/**
 * One event of a review, as the sink receives it: strict, so a key the core does not send is refused, and a type a later
 * release adds is refused until its release's schema is read. Each shape lists its keys in the order the core writes them,
 * as the result's do, so an event parsed is written as it was.
 */
export const eventSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('run:start'),
    profiles: z.array(profileId),
    providers: z.record(profileId, profileProviders),
    relatedCode: relatedStart.optional(),
  }),
  z.strictObject({
    type: z.literal('left-out'),
    files: z.array(leftOutFile),
  }),
  z.strictObject({
    type: z.literal('context'),
    context: contextRecord,
    rules: z.record(profileId, z.strictObject({
      listed: count,
      sent: count,
      asksNothing: z.literal(true).optional(),
    })).optional(),
  }),
  z.strictObject({
    type: z.literal('flag'),
    flag,
  }),
  z.strictObject({
    type: z.literal('stage:start'),
    profile: profileId,
    stage: stageName,
    parts: count.optional(),
    votes: count.optional(),
  }),
  z.strictObject({
    type: z.literal('stage:end'),
    profile: profileId,
    stage: stageName,
    durationMs: count,
    count,
  }),
  z.strictObject({
    type: z.literal('call:start'),
    call: count,
    profile: profileId,
    role,
    lens: z.string().optional(),
    finding: findingId.optional(),
    part: position.optional(),
    provider: providerRef,
    reserved: count,
    timeoutMs: count,
    stream: z.literal(true).optional(),
  }),
  z.strictObject({
    type: z.literal('call:progress'),
    call: count,
    outputTokens: count,
    signal: z.enum(['tokens', 'keep-alive']),
  }),
  z.strictObject({
    type: z.literal('call:retry'),
    call: count,
    attempt: count,
    retries: count,
    failure: z.union([callFailure, unusableReply]),
    attemptMs: count,
    waitMs: count,
  }),
  z.strictObject({
    type: z.literal('call'),
    call: count.optional(),
    profile: profileId,
    role,
    lens: z.string().optional(),
    finding: findingId.optional(),
    part: position.optional(),
    provider: providerRef,
    durationMs: count,
    ok: z.boolean(),
    attempts: count.optional(),
    reused: z.literal(true).optional(),
    usage: usageSchema.optional(),
    spent: count,
    model: z.string().max(MAX_MODEL).optional(),
    listed: count.optional(),
    reasoning: z.boolean().optional(),
    firstTokenMs: count.optional(),
    longestSilenceMs: count.optional(),
    ceilingMs: count.optional(),
    failure: z.union([callFailure, unusableReply]).optional(),
  }),
  z.strictObject({
    type: z.literal('provider-down'),
    provider: z.string(),
    kind: z.enum(PROVIDER_ERROR_KINDS),
    status: httpStatus.optional(),
    calls: count,
    exhausted: z.literal(true).optional(),
    cutAfterMs: count.optional(),
    stalledMs: count.optional(),
    noAnswer: noAnswer.optional(),
    refused: z.literal('stream').optional(),
  }),
  z.strictObject({
    type: z.literal('reply-lacked'),
    provider: z.string(),
    kind: z.enum(['truncated', 'no-answer']),
    noAnswer,
    limit: count.optional(),
    outputTokens: count.optional(),
    inputTokens: count.optional(),
    window: count.optional(),
    loaded: z.literal(true).optional(),
  }),
  z.strictObject({
    type: z.literal('recovered'),
    profile: profileId,
    part: count,
    parts: count,
    noAnswer: z.enum([
      'reply',
      'thinking',
      'window',
      'saturated',
    ]),
    limit: count.optional(),
    cutAfterMs: count.optional(),
    findings: count.optional(),
    thinkingLowered: z.boolean(),
    pieces: count,
    read: count,
    unreadHunks: count,
    unreadFiles: count,
  }),
  z.strictObject({
    type: z.literal('cut'),
    provider: z.string(),
    afterMs: count,
    holds: count.optional(),
    lowered: z.boolean(),
    fits: z.literal(true).optional(),
  }),
  z.strictObject({
    type: z.literal('concurrency'),
    provider: providerRef,
    limit: count,
    cause: z.enum([
      'grown',
      'cut',
      'paused',
      'paced',
      'regrown',
      'slots',
    ]),
    slots: z.int().min(1).optional(),
    from: count.optional(),
    waitMs: count.optional(),
    failure: callFailure.optional(),
  }),
  z.strictObject({
    type: z.literal('adapted'),
    adaptation,
  }),
  z.strictObject({
    type: z.literal('window-unread'),
    provider: providerRef,
    window: z.int().min(1),
    failure: windowFailure,
    status: httpStatus.optional(),
  }),
  z.strictObject({
    type: z.literal('stored-refused'),
    provider: z.string(),
    role,
  }),
  z.strictObject({
    type: z.literal('finding:invalid'),
    profile: profileId,
    reason: z.string(),
    cause: z.enum(['rule', 'away']).optional(),
  }),
  z.strictObject({
    type: z.literal('incomplete'),
    entry: incompleteEntry,
  }),
  z.strictObject({
    type: z.literal('part'),
    profile: profileId,
    part: z.strictObject({
      index: count,
      count,
    }),
    outcome: partOutcome,
    durationMs: count,
    spent: count,
    reused: z.literal(true).optional(),
    listed: count.optional(),
    failure: callFailure.optional(),
    pieces: z.strictObject({
      count,
      read: count,
      unread: z.partialRecord(partOutcome.exclude(['reviewed']), count),
    }).optional(),
  }),
  z.strictObject({
    type: z.literal('run:stopping'),
    cause: z.enum(['interrupt', 'review-deadline']),
    inFlight: count,
    graceMs: count.optional(),
  }),
  z.strictObject({
    type: z.literal('related-code'),
    profile: profileId,
    findingId,
    file: z.string(),
    line: count,
    excerpts: count,
    bytes: count,
    commentLines: count,
    held: relatedHeld,
    none: relatedNone.optional(),
    failed: z.literal(true).optional(),
    durationMs: count,
  }),
  z.strictObject({
    type: z.literal('vote'),
    profile: profileId,
    findingId,
    lens: z.string(),
    keep: z.boolean().nullable(),
    error: z.string().optional(),
    failure: voteFailure.optional(),
  }),
  z.strictObject({
    type: z.literal('verdict'),
    profile: profileId,
    findingId,
    keptVotes: count,
    totalVotes: count,
    confidence: confidence.optional(),
    status: z.enum(['kept', 'discarded', 'unreviewed']),
  }),
  z.strictObject({
    type: z.literal('run:end'),
    kept: count,
    discarded: count,
    unreviewed: count,
    incomplete: count,
    durationMs: count,
  }),
])

/**
 * A line the CLI writes under `--progress json` beside the events (`{"type":"cli:line",...}`): a warning of the config or the
 * store, the banner, a path review's estimate, a notice or an error, its `text` the inert line. It sits here, not in the view
 * module that writes it, since a view module imports no zod; `json.spec.ts` holds its levels equal to `LineLevel`.
 */
export const cliLineSchema = z.strictObject({
  type: z.literal('cli:line'),
  level: z.enum([
    'warning',
    'banner',
    'estimate',
    'notice',
    'error',
  ]),
  text: z.string(),
})

/** The requests of a check, in the order it sends them (`CheckRequest`). `first` is the request in the provider's own mode, which the record's `mode` names. */
export const CHECK_REQUESTS = [
  'read',
  'first',
  'prompt',
  'thinking',
  'limit',
  'count',
] as const

/** What a server said of itself before the check's first request (`Discovery`): code words and numbers only. */
const discovery = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('read'),
    window: z.int().min(1).optional(),
    slots: z.int().min(1).optional(),
    trained: z.literal(true).optional(),
  }),
  z.strictObject({
    kind: z.literal('unread'),
    failure: windowFailure,
    status: httpStatus.optional(),
  }),
  z.strictObject({
    kind: z.literal('refused'),
    reason: z.literal('ollama-openai'),
  }),
])

/**
 * What a check found of one provider (`ProviderCheck`): code words and numbers alone, no reply, error message or server text. The
 * tokens it spent and the output tokens a server reported are numbers from 0 that need not be whole, as a `usage`'s are; every other
 * count and the time are whole numbers from 0, `durationMs` rounded. `reached.failure` is absent for `unsent`, a check the cap stopped
 * before its first request. The shape lists its keys in the order the core writes them.
 */
export const providerCheckSchema = z.strictObject({
  provider: providerRef,
  reached: z.strictObject({
    outcome: z.enum([
      'answered',
      'unreachable',
      'key-refused',
      'failed',
      'unsent',
    ]),
    failure: callFailure.optional(),
  }),
  mode: z.enum(['json', 'own']),
  json: z.enum([
    'works',
    'prompt-works',
    'fails',
  ]).optional(),
  answer: z.enum([
    'reply',
    'reasoning-only',
    'reply-with-thinking-lowered',
  ]).optional(),
  lowered: z.enum(['low', 'off']).optional(),
  failed: z.strictObject({
    request: z.enum(['prompt', 'thinking']),
    failure: callFailure,
  }).optional(),
  limit: z.strictObject({
    outcome: z.enum([
      'honoured',
      'ignored',
      'misreported',
      'unknown',
    ]),
    outputTokens: amount.optional(),
    failure: callFailure.optional(),
  }).optional(),
  window: z.strictObject({
    stated: z.int().min(1).optional(),
    discovery: discovery.optional(),
  }),
  count: z.union([
    z.strictObject({
      tokens: count,
      bound: count,
    }),
    z.strictObject({
      failure: callFailure,
    }),
  ]).optional(),
  requests: count,
  spent: amount,
  capped: z.boolean(),
  durationMs: count,
  settings: z.strictObject({
    structuredOutput: z.literal('prompt').optional(),
    thinking: z.enum(['low', 'off']).optional(),
    contextTokens: z.int().min(1).optional(),
  }),
  passed: z.boolean(),
})

/**
 * One event of `quorum check` (`CheckEvent`), strict as the review's are: `check:start` names the providers, `check:request` the
 * request a provider's check is about to send with its deadline, and `check:end` the record. That a `check:end` follows its provider's
 * `check:request`s is the core's order, which no schema states.
 */
export const checkEventSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('check:start'),
    providers: z.array(z.string()).min(1),
  }),
  z.strictObject({
    type: z.literal('check:request'),
    provider: z.string(),
    request: z.enum(CHECK_REQUESTS),
    deadlineMs: count,
  }),
  z.strictObject({
    type: z.literal('check:end'),
    check: providerCheckSchema,
  }),
])

/** One line of `--progress json`: an event of the review, an event of the check, or a line of the CLI's own. */
export const progressLineSchema = z.union([eventSchema, checkEventSchema, cliLineSchema])
