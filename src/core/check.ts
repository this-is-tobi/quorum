/**
 * The core of `quorum check`: a few small requests of fixed text to one provider, and what they show of it, as code words and
 * numbers. It sends at most four requests (its own mode, prompt mode, thinking lowered, and a list under a limit of 64 tokens),
 * reads its server's window and, where it counts, one count, and reports what works, what to set, which later request failed, how
 * long it took on its clock and whether it passed.
 *
 * The report holds no word of a reply, an error or a server: a reply is only parsed for `ok` and `items`, and a failure is read as
 * `providerFailure` reads it. Nothing is suggested that a request did not confirm.
 *
 * It tells its progress as `CheckEvent`s through `options.events`: each request as it is sent, with its own deadline, then the
 * record. `event-schema.ts` holds their schema, which `event-schema.spec.ts` pins equal to these types.
 */

import { systemClock } from './clock.ts'
import type { Clock } from './clock.ts'
import { failureUsage, lackOf, ownData, ownUsage, providerFailure } from './facts.ts'
import { thinkingLowersTo } from './adapt.ts'
import { extractJsonObject, holdsReasoning } from './output.ts'
import type { CompletionRequest, CompletionResponse, Discovery, JsonSchema, Provider } from './ports.ts'
import { loadedTarget, READ_TIMEOUT_MS, readServer } from './servers.ts'
import { statedWorstCase, targetOf } from './stages/context.ts'
import type { Target } from './stages/context.ts'
import type { CallFailure, ProviderRef, Usage } from './types.ts'

/** The system text of every request of a check. */
export const CHECK_SYSTEM = 'Answer the message with the JSON it asks for, and nothing else.'

/** The message of the mode request. */
export const CHECK_OK_TEXT = 'Reply with this JSON object and nothing else: {"ok": true}'

/** The message of the limit request: a list that is longer than the limit allows. */
export const CHECK_LIST_TEXT = 'Reply with the JSON object {"items": [1, 2, 3]} extended to every whole number from 1 to 400, and nothing else.'

/** The reply budget of the mode, prompt and thinking requests, in tokens. */
export const CHECK_REPLY_TOKENS = 512

/** The reply budget of the limit request, in tokens. */
export const CHECK_LIMIT_TOKENS = 64

/** The most tokens a check spends on one provider: each request's reservation must fit in what its earlier requests left. */
export const CHECK_CAP_TOKENS = 20_000

/** The deadline of a request when its provider states none: five minutes, for the cold load of a large local model. */
export const CHECK_TIMEOUT_MS = 300_000

/** The length of the list the limit request asks for. */
const LIST_LENGTH = 400

const OK_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
  },
  required: ['ok'],
  additionalProperties: false,
}

const LIST_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: { type: 'integer' },
    },
  },
  required: ['items'],
  additionalProperties: false,
}

/** What a check found of one provider: code words and numbers only. */
export interface ProviderCheck {
  readonly provider: Readonly<ProviderRef>
  /**
   * Whether the first request reached the server, and the failure it ended with when it did not answer: `unsent` when the cap
   * stopped the check before the request, so no chat request or count was sent (the server's own numbers are read before it).
   */
  readonly reached: { readonly outcome: 'answered' | 'unreachable' | 'key-refused' | 'failed' | 'unsent', readonly failure?: CallFailure }
  /**
   * `json` for a provider quorum may move to prompt mode (it states `adapts.prompt`, so its first request is in JSON mode), `own`
   * for one whose mode quorum never moves (a set `structuredOutput`, `anthropic`, `claude-code`). The check cannot read a set
   * mode, and claims none.
   */
  readonly mode: 'json' | 'own'
  /** `works` in the provider's own mode, `prompt-works` once prompt mode answered, `fails` when neither did. */
  readonly json?: 'works' | 'prompt-works' | 'fails'
  /** Where the answer sat: in the reply, only in reasoning, or in the reply once thinking was lowered. */
  readonly answer?: 'reply' | 'reasoning-only' | 'reply-with-thinking-lowered'
  /** The level of the request that answered once thinking was lowered. */
  readonly lowered?: 'low' | 'off'
  /** The later request that failed as a call, and how: the prompt mode request that ended `json: 'fails'`, or the one with thinking lowered. */
  readonly failed?: { readonly request: 'prompt' | 'thinking', readonly failure: CallFailure }
  /**
   * Whether the server honoured a limit of `CHECK_LIMIT_TOKENS` on the reply, with the output tokens it reported; `failure` is set,
   * with `unknown`, when the limit request itself failed, which no answer to read could show.
   */
  readonly limit?: { readonly outcome: 'honoured' | 'ignored' | 'misreported' | 'unknown', readonly outputTokens?: number, readonly failure?: CallFailure }
  /** The window the provider states and what its server said of itself. */
  readonly window: { readonly stated?: number, readonly discovery?: Discovery }
  /** The server's count of the mode request with its byte bound, which the count agrees with when it is at most it; or why it gave none. */
  readonly count?: { readonly tokens: number, readonly bound: number } | { readonly failure: CallFailure }
  /** The requests sent. */
  readonly requests: number
  /** The tokens they spent: each one's reported usage, or its reservation when it reported none. */
  readonly spent: number
  /** Set when the cap stopped the check before a request. */
  readonly capped: boolean
  /** How long the check took, in milliseconds on its clock: the server's read, the requests and the count. */
  readonly durationMs: number
  /** The settings the requests confirmed, as the configuration names them. */
  readonly settings: Readonly<CheckSettings>
  readonly passed: boolean
}

/** The settings a check can confirm, as the configuration names them. */
interface CheckSettings {
  structuredOutput?: 'prompt'
  thinking?: 'low' | 'off'
  contextTokens?: number
}

/**
 * The requests of a check, in the order it sends them: the server's read (only a provider that reads its server), then the first
 * request (in the provider's own mode), the prompt mode request, the thinking request and the limit request, each only when the one
 * before it asks for it, then the count (only a provider that counts). `first` is the one word for the request whose mode the record's
 * `mode` names.
 */
export type CheckRequest = 'read' | 'first' | 'prompt' | 'thinking' | 'limit' | 'count'

/**
 * What a check tells while it runs, delivered synchronously to `options.events` as copies: `check:start` names the providers the check
 * runs on (`quorum check` sends it), `check:request` the request a provider's check is about to send with its own deadline in
 * milliseconds (`READ_TIMEOUT_MS` for the read and the count, else the provider's `timeoutMs` or `CHECK_TIMEOUT_MS`), and `check:end`
 * the whole record of a provider's check, last. A check an abort ends sends no `check:end`.
 */
export type CheckEvent
  = | { readonly type: 'check:start', readonly providers: readonly string[] }
    | { readonly type: 'check:request', readonly provider: string, readonly request: CheckRequest, readonly deadlineMs: number }
    | { readonly type: 'check:end', readonly check: ProviderCheck }

/** The requests a check sends to the provider's model: the ones `ask` sends. */
type Asked = Exclude<CheckRequest, 'read' | 'count'>

/** What one request came to: the response, or what its call ended with. */
type Reply
  = | { readonly response: CompletionResponse }
    | { readonly failed: unknown }
    | { readonly timedOut: true }

/** What a reply of the mode, prompt or thinking request shows. */
type Step
  = | { readonly kind: 'ok' }
    | { readonly kind: 'format' }
    | { readonly kind: 'reasoning' }
    | { readonly kind: 'failed', readonly failure: CallFailure }

interface Session {
  readonly target: Target
  readonly clock: Clock
  readonly signal: AbortSignal | undefined
  /** Tells the sink the request about to be sent, with its deadline. */
  readonly announce: (request: CheckRequest, deadlineMs: number) => void
  requests: number
  spent: number
  capped: boolean
}

/** The fields of a check that its requests settle. */
interface Found {
  reached: ProviderCheck['reached']
  json?: ProviderCheck['json']
  answer?: ProviderCheck['answer']
  lowered?: 'low' | 'off'
  failed?: ProviderCheck['failed']
  limit?: ProviderCheck['limit']
  settings: CheckSettings
}

const encoder = new TextEncoder()

function textsOf(request: CompletionRequest): string {
  return [
    request.system,
    ...request.messages.map(message => message.content),
  ].join('')
}

/** The tokens `request` is reserved: the provider's worst case when it states one, else its reply budget and the bytes of its texts. */
function reservationOf(target: Target, request: CompletionRequest): number {
  return statedWorstCase(target, request) ?? (request.replyTokens ?? 0) + encoder.encode(textsOf(request)).length
}

/**
 * What `run` came to within `ms` on `clock`: its value, what it threw, or the deadline, which aborts its signal. The stop of `signal`
 * rejects with its reason. It is not `readServer`'s race: a read aborts its provider a second before its end, so a provider that
 * answers from the abort is heard, where a request has no such grace, and its deadline ends it at once.
 */
async function bounded<T>(run: (signal: AbortSignal) => Promise<T>, ms: number, clock: Clock, signal: AbortSignal | undefined): Promise<{ readonly value: T } | { readonly failed: unknown } | { readonly timedOut: true }> {
  signal?.throwIfAborted()
  const deadline = new AbortController()
  const reach = signal === undefined
    ? deadline.signal
    : AbortSignal.any([signal, deadline.signal])
  let cancel = (): void => {}
  let onStop = (): void => {}
  const late = new Promise<{ readonly timedOut: true }>((resolve) => {
    cancel = clock.timer(ms, () => {
      resolve({ timedOut: true })
      deadline.abort()
    })
  })
  const stopped = new Promise<never>((_resolve, reject) => {
    onStop = () => reject(signal?.reason)
    signal?.addEventListener('abort', onStop, { once: true })
  })
  const done = new Promise<{ readonly value: T } | { readonly failed: unknown }>((resolve) => {
    try {
      run(reach).then(value => resolve({ value }), (failed: unknown) => resolve({ failed }))
    } catch (failed) {
      resolve({ failed })
    }
  })
  try {
    const result = await Promise.race([done, late, stopped])
    signal?.throwIfAborted()
    return result
  } finally {
    cancel()
    signal?.removeEventListener('abort', onStop)
  }
}

/** The failure a request ended with, as a call's failure is read: a thrown value that is no provider's failure is an invalid response. */
function failureOf(reply: Exclude<Reply, { readonly response: CompletionResponse }>): CallFailure {
  if ('timedOut' in reply) return { kind: 'timeout' }
  return {
    ...providerFailure(reply.failed) ?? { kind: 'invalid-response' },
  }
}

/** The usage a reply reported, as own data. */
function usageOf(reply: Reply): Usage | undefined {
  return 'response' in reply
    ? ownUsage(ownData(reply.response, 'usage'))
    : 'failed' in reply
      ? failureUsage(reply.failed)
      : undefined
}

/** The reply a resolved value makes: a response when it is an object whose own `text` is a string, else a failed call, which reads as an invalid response. */
function repliedWith(value: unknown): Reply {
  return typeof ownData(value, 'text') === 'string'
    ? { response: value as CompletionResponse }
    : { failed: undefined }
}

/** Sends `request`, which `kind` names, unless its reservation would go over the cap, and counts what it spent; none when the cap stopped the check. */
async function ask(session: Session, kind: Asked, request: CompletionRequest): Promise<Reply | undefined> {
  const { target, clock, signal } = session
  const reserved = reservationOf(target, request)
  if (reserved > CHECK_CAP_TOKENS - session.spent) {
    session.capped = true
    return undefined
  }
  session.requests += 1
  const deadlineMs = target.timeoutMs ?? CHECK_TIMEOUT_MS
  session.announce(kind, deadlineMs)
  const sent = await bounded(
    attempt => Promise.resolve(target.provider.complete({ ...request, signal: attempt })),
    deadlineMs,
    clock,
    signal,
  )
  const reply: Reply = 'value' in sent
    ? repliedWith(sent.value)
    : sent
  const usage = usageOf(reply)
  session.spent = held(session.spent, usage === undefined
    ? reserved
    : held(usage.inputTokens, usage.outputTokens))
  return reply
}

/**
 * `a` and `b` added, held at the largest finite number: a server's usage is any finite number from 0, and a sum past it is `Infinity`,
 * which a JSON line writes as `null` and the schema of a record refuses. The review's own sum (`addUsage`) holds no such bound.
 */
function held(a: number, b: number): number {
  return Math.min(a + b, Number.MAX_VALUE)
}

/** The JSON object a reply's text holds, or none. */
function objectOf(text: string): Record<string, unknown> | undefined {
  try {
    return extractJsonObject(text, 'check')
  } catch {
    return undefined
  }
}

/** What the reply of a mode, prompt or thinking request shows: the answer, a format the server did not hold to, only reasoning, or a failure. */
function stepOf(reply: Reply): Step {
  if ('response' in reply) {
    const { text, reasoning } = reply.response
    if (objectOf(text)?.ok === true) return { kind: 'ok' }
    return (text.trim() === '' && reasoning === true) || holdsReasoning(text)
      ? { kind: 'reasoning' }
      : { kind: 'format' }
  }
  if ('failed' in reply) {
    const lack = lackOf(reply.failed)
    if (lack?.noAnswer === 'thinking') return { kind: 'reasoning' }
    // A reply cut at the check's budget with no object is a format the server did not hold to: it answered and took the key.
    if (lack?.noAnswer === 'empty' || (lack?.kind === 'truncated' && lack.noAnswer === 'reply') || ownData(reply.failed, 'refused') === 'structuredOutput') return { kind: 'format' }
  }
  return {
    kind: 'failed',
    failure: failureOf(reply),
  }
}

/** What the first request's step says of the server: reached, or why not. */
function reachedOf(step: Step | undefined): ProviderCheck['reached'] {
  if (step === undefined) return { outcome: 'unsent' }
  if (step.kind !== 'failed') return { outcome: 'answered' }
  const { failure } = step
  if (failure.kind === 'network') return { outcome: 'unreachable', failure }
  if (failure.kind === 'http' && (failure.status === 401 || failure.status === 403)) return { outcome: 'key-refused', failure }
  return { outcome: 'failed', failure }
}

/** The whole numbers a list reply holds, or none. */
function itemsOf(text: string): readonly unknown[] | undefined {
  const items = objectOf(text)?.items
  return Array.isArray(items) && items.every(item => Number.isInteger(item))
    ? items
    : undefined
}

/** What the reply of the limit request shows of the server's limit on a reply. */
function limitOf(reply: Reply): NonNullable<ProviderCheck['limit']> {
  const outputTokens = usageOf(reply)?.outputTokens
  const reported = outputTokens === undefined
    ? {}
    : { outputTokens }
  const over = outputTokens !== undefined && outputTokens > CHECK_LIMIT_TOKENS
  if ('failed' in reply) {
    const lack = lackOf(reply.failed)
    if (lack?.kind === 'truncated' && (lack.noAnswer === 'reply' || lack.noAnswer === 'thinking')) {
      return {
        outcome: over ? 'ignored' : 'honoured',
        ...reported,
      }
    }
    return {
      outcome: 'unknown',
      ...reported,
      failure: failureOf(reply),
    }
  }
  if (!('response' in reply)) {
    return {
      outcome: 'unknown',
      failure: failureOf(reply),
    }
  }
  const { text, reasoning } = reply.response
  if (over) return { outcome: 'ignored', ...reported }
  const items = itemsOf(text)
  if (items === undefined) {
    // Only a count that shows the reply cut with no flag is the server's wrong report: output under the limit is a reply that stopped by itself.
    return {
      outcome: (text.trim() === '' && reasoning === true) || outputTokens !== undefined
        ? 'unknown'
        : 'misreported',
      ...reported,
    }
  }
  return {
    outcome: items.length >= LIST_LENGTH
      ? 'ignored'
      : 'unknown',
    ...reported,
  }
}

/** The request of the check's fixed texts, with the reply shape and budget of its kind. */
function requestOf(text: string, output: CompletionRequest['output'], replyTokens: number): CompletionRequest {
  return {
    system: CHECK_SYSTEM,
    messages: [
      { role: 'user', content: text },
    ],
    output,
    replyTokens,
  }
}

/**
 * Sends the requests of a check in order, each only when the one before it asks for it, and returns what they settled and the
 * mode request, which the count is asked of.
 */
async function probe(session: Session): Promise<{ readonly found: Found, readonly first: CompletionRequest }> {
  const { target } = session
  const first = requestOf(CHECK_OK_TEXT, { name: 'check', schema: OK_SCHEMA }, CHECK_REPLY_TOKENS)
  const found: Found = {
    reached: { outcome: 'unsent' },
    settings: {},
  }
  const one = await ask(session, 'first', first)
  let step = one === undefined
    ? undefined
    : stepOf(one)
  found.reached = reachedOf(step)
  if (step === undefined || step.kind === 'failed') return { found, first }
  let mode = first
  if (step.kind === 'format') {
    if (target.adapts?.prompt !== true) {
      found.json = 'fails'
      return { found, first }
    }
    mode = { ...first, structuredOutput: 'prompt' }
    const two = await ask(session, 'prompt', mode)
    if (two === undefined) return { found, first }
    step = stepOf(two)
    if (step.kind === 'format' || step.kind === 'failed') {
      found.json = 'fails'
      if (step.kind === 'failed') found.failed = { request: 'prompt', failure: step.failure }
      return { found, first }
    }
  }
  const prompt = mode.structuredOutput === 'prompt'
  let settled = mode
  if (step.kind === 'reasoning') {
    found.answer = 'reasoning-only'
    const level = thinkingLowersTo(target)
    if (level === undefined) return { found, first }
    settled = { ...mode, thinking: level }
    const three = await ask(session, 'thinking', settled)
    if (three === undefined) return { found, first }
    const lowering = stepOf(three)
    if (lowering.kind !== 'ok') {
      if (lowering.kind === 'failed') found.failed = { request: 'thinking', failure: lowering.failure }
      return { found, first }
    }
    found.answer = 'reply-with-thinking-lowered'
    found.lowered = level
    found.settings.thinking = level
  } else {
    found.answer = 'reply'
  }
  found.json = prompt
    ? 'prompt-works'
    : 'works'
  if (prompt) found.settings.structuredOutput = 'prompt'
  const four = await ask(session, 'limit', {
    ...requestOf(CHECK_LIST_TEXT, { name: 'list', schema: LIST_SCHEMA }, CHECK_LIMIT_TOKENS),
    ...settled.structuredOutput === undefined
      ? {}
      : { structuredOutput: settled.structuredOutput },
    ...settled.thinking === undefined
      ? {}
      : { thinking: settled.thinking },
  })
  if (four !== undefined) found.limit = limitOf(four)
  return { found, first }
}

/** The server's count of `request` against its byte bound, or why it gave none. */
async function countOf(session: Session, request: CompletionRequest): Promise<NonNullable<ProviderCheck['count']>> {
  const { target, clock, signal } = session
  const counts = ownData(target.provider, 'counts')
  const deadlineMs = READ_TIMEOUT_MS
  session.announce('count', deadlineMs)
  const sent = await bounded(
    attempt => Promise.resolve(Reflect.apply(counts as NonNullable<Provider['counts']>, target.provider, [
      { ...request, signal: attempt },
    ])),
    deadlineMs,
    clock,
    signal,
  )
  if ('timedOut' in sent) {
    return {
      failure: { kind: 'timeout' },
    }
  }
  if ('failed' in sent) {
    return {
      failure: failureOf(sent),
    }
  }
  const tokens: unknown = sent.value
  return typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens >= 0
    ? {
        tokens,
        bound: Math.max(0, reservationOf(target, request) - CHECK_REPLY_TOKENS),
      }
    : {
        failure: { kind: 'invalid-response' },
      }
}

/** Whether a count agrees with its byte bound: it is at most it. A count that failed does not agree. */
function agrees(count: NonNullable<ProviderCheck['count']>): boolean {
  return 'tokens' in count && count.tokens <= count.bound
}

/**
 * Checks `provider`: reads its server, sends it at most four small requests of fixed text under a cap of `CHECK_CAP_TOKENS`, asks it
 * one count of the first request when it counts, and reports what it found. A request has the provider's `timeoutMs` as its
 * deadline, else `CHECK_TIMEOUT_MS`, and is never retried; an abort of `options.signal` ends the check with its reason.
 *
 * `options.events` receives a `check:request` as each request is sent, the read and the count included, and the record in a
 * `check:end` before it returns; each is a copy, none is delivered once the signal is aborted, and a sink that throws ends the
 * check with its error.
 */
export async function checkProvider(provider: Provider, options: { readonly signal?: AbortSignal, readonly clock?: Clock, readonly events?: (event: CheckEvent) => void } = {}): Promise<ProviderCheck> {
  const { signal, clock = systemClock, events } = options
  const started = clock.now()
  const target = targetOf(provider)
  const emit = (event: CheckEvent): void => {
    if (signal?.aborted !== true) events?.(structuredClone(event))
  }
  const announce = (request: CheckRequest, deadlineMs: number): void => emit({
    type: 'check:request',
    provider: target.ref.id,
    request,
    deadlineMs,
  })
  if (target.discover !== undefined) announce('read', READ_TIMEOUT_MS)
  const discovery = target.discover === undefined
    ? undefined
    : await readServer(target, { stop: signal ?? new AbortController().signal, clock })
  const session: Session = {
    target,
    clock,
    signal,
    announce,
    requests: 0,
    spent: 0,
    capped: false,
  }
  const { found, first } = await probe(session)
  const count = target.counts === true && found.reached.outcome === 'answered'
    ? await countOf(session, first)
    : undefined
  const { loaded } = loadedTarget(target, discovery)
  if (loaded !== undefined) found.settings.contextTokens = loaded
  const check: ProviderCheck = {
    provider: target.ref,
    reached: found.reached,
    mode: target.adapts?.prompt === true
      ? 'json'
      : 'own',
    ...found.json === undefined
      ? {}
      : { json: found.json },
    ...found.answer === undefined
      ? {}
      : { answer: found.answer },
    ...found.lowered === undefined
      ? {}
      : { lowered: found.lowered },
    ...found.failed === undefined
      ? {}
      : { failed: found.failed },
    ...found.limit === undefined
      ? {}
      : { limit: found.limit },
    window: {
      ...target.window === undefined
        ? {}
        : { stated: target.window },
      ...discovery === undefined
        ? {}
        : { discovery },
    },
    ...count === undefined
      ? {}
      : { count },
    requests: session.requests,
    spent: session.spent,
    capped: session.capped,
    durationMs: Math.round(clock.now() - started),
    settings: found.settings,
    passed: found.reached.outcome === 'answered'
      && found.json === 'works'
      && found.answer === 'reply'
      && (found.limit?.outcome === 'honoured' || (found.limit?.outcome === 'unknown' && found.limit.failure === undefined))
      && loaded === undefined
      && discovery?.kind !== 'refused'
      && (count === undefined || agrees(count))
      && !session.capped,
  }
  emit({ type: 'check:end', check })
  return check
}
