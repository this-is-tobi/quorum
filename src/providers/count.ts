/**
 * The server's own count of a request's tokens, asked where the byte bound refuses it (ADR-0013, ADR-0003): each count is a POST
 * to the provider's own origin with its own headers, the request quorum would send and nothing more, no redirect followed, and what
 * it keeps is a whole number of tokens, never a word of the server's. The byte bound is every count's fallback.
 */
import { systemClock, wait } from '../core/clock.ts'
import type { Clock } from '../core/clock.ts'
import { ProviderError } from '../core/errors.ts'
import { failureFacts } from '../core/facts.ts'
import { COUNT_FACTOR } from '../core/ports.ts'
import type { CompletionRequest, Provider } from '../core/ports.ts'
import { retryWait } from '../core/retry.ts'
import { endpointUrl, exchangeJson, httpOrigin } from './http.ts'
import { presets } from './presets.ts'
import { tooLargeError } from './size.ts'
import type { ContextBudget, Need } from './size.ts'
import { member, serverRoot } from './window.ts'
import type { ServerAccess } from './window.ts'

/** The servers whose count quorum asks: llama.cpp's and vLLM's own, and the two hosted vendors'. */
export type CountServer = 'llamacpp' | 'vllm' | 'anthropic' | 'gemini'

/** The origin of a vendor preset's base URL, which every vendor preset names. */
function originOf(vendor: 'anthropic' | 'gemini'): string {
  const origin = httpOrigin(presets[vendor].baseUrl)
  if (origin === undefined) throw new TypeError(`the ${vendor} preset names no http(s) base URL`)
  return origin
}

/** The origin each vendor's own presets name, where its count is automatic: read from the presets, so no origin is written twice. */
export const VENDOR_ORIGINS: Readonly<Record<'anthropic' | 'gemini', string>> = {
  anthropic: originOf('anthropic'),
  gemini: originOf('gemini'),
}

/** The fields of a Messages body that Anthropic's count takes: the rest of the sent body (`max_tokens`, `temperature`, `stream`) is dropped. */
export const ANTHROPIC_COUNT_FIELDS: readonly string[] = [
  'model',
  'messages',
  'system',
  'output_config',
  'thinking',
  'tool_choice',
  'tools',
  'cache_control',
  'speed',
]

/** The fields of a chat body that vLLM's `/tokenize` takes besides the model and the messages: those that change how the chat template renders. */
const VLLM_TEMPLATE_FIELDS = ['chat_template_kwargs', 'reasoning_effort', 'response_format'] as const

/** How a request is counted: `auto` when quorum chose to count by itself, `set` when `tokenCount: server` asked for it, nothing when the byte bound alone decides. */
export function countingOf(tokenCount: 'bytes' | 'server' | undefined, automatic: boolean): 'auto' | 'set' | undefined {
  if (tokenCount === 'bytes') return undefined
  if (tokenCount === 'server') return 'set'
  return automatic
    ? 'auto'
    : undefined
}

/** The fields of `body` named in `names` that it holds, in the order of `names`. */
function pick(body: Readonly<Record<string, unknown>>, names: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(names.filter(name => Object.hasOwn(body, name) && body[name] !== undefined).map(name => [name, body[name]]))
}

/** The URL and the JSON body of `server`'s count, and the field of its answer that holds the count. */
function callOf(server: CountServer, access: ServerAccess, body: Readonly<Record<string, unknown>>): { readonly url: string, readonly body: unknown, readonly field: string } {
  const { baseUrl, model, query } = access
  switch (server) {
    case 'llamacpp':
      return {
        url: endpointUrl(baseUrl, '/chat/completions/input_tokens', query),
        body,
        field: 'input_tokens',
      }
    case 'vllm':
      return {
        url: endpointUrl(serverRoot(baseUrl), '/tokenize', query),
        body: {
          model,
          messages: body.messages,
          add_generation_prompt: true,
          ...pick(body, VLLM_TEMPLATE_FIELDS),
        },
        field: 'count',
      }
    case 'anthropic':
      return {
        url: endpointUrl(baseUrl, '/v1/messages/count_tokens', query),
        body: pick(body, ANTHROPIC_COUNT_FIELDS),
        field: 'input_tokens',
      }
    case 'gemini':
      return {
        url: endpointUrl(baseUrl, `/v1beta/models/${model}:countTokens`, query),
        body: {
          generateContentRequest: { model: `models/${model}`, ...body },
        },
        field: 'totalTokens',
      }
  }
}

/**
 * The server's own count of the tokens of `body`, the request as the adapter would send it: one POST to the provider's own origin
 * (`access`) with its own headers, under `signal`, so inside the attempt's deadline. The URL and the body are the server's own
 * (llama.cpp's `input_tokens` takes the chat body whole, vLLM's `/tokenize` the model, the messages, the generation prompt and the
 * template's fields, Anthropic the body's own count fields, Gemini the body wrapped as `generateContentRequest`). The answer's count
 * is read as an own property and kept only as a safe integer from 0.
 *
 * @throws ProviderError of the call, or `invalid-response` when the answer holds no whole number of tokens
 */
export async function serverCount(server: CountServer, access: ServerAccess, body: Readonly<Record<string, unknown>>, signal: AbortSignal | undefined): Promise<number> {
  const call = callOf(server, access, body)
  const reply = await exchangeJson({
    providerId: access.providerId,
    url: call.url,
    method: 'POST',
    headers: access.headers,
    body: call.body,
    redact: access.redact,
    ...signal === undefined
      ? {}
      : { signal },
  })
  const count = member(reply, call.field)
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw new ProviderError({ providerId: access.providerId, kind: 'invalid-response', message: 'the server\'s token count is not a whole number' })
  }
  return count
}

/** The code word of a failed count, for a refusal's message: its kind, and its status when it has one. Never a word of the server's. */
function failureOf(error: unknown): string {
  if (!(error instanceof ProviderError)) return 'unreadable'
  return error.kind === 'http' && error.status !== undefined
    ? `http ${error.status}`
    : error.kind
}

/** Whether a failed count is the review's own stop: the attempt's signal is aborted, or the call says it was aborted. */
function isStop(error: unknown, signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true || (error instanceof ProviderError && error.kind === 'aborted')
}

/** How a failed count is asked again: the provider's `retries`, and the clock whose randomness and timer the backoff reads, the system's unless a spec injects its own. */
export interface CountRetry {
  readonly retries: number
  readonly clock?: Clock
}

/** The signal of a wait that no attempt's signal ends. */
const NEVER_ABORTED = new AbortController().signal

/**
 * The count `count` answers, asked again as a request is: after each failure the retry policy (`retryWait`) retries, up to
 * `retry.retries` more times, after its backoff or the server's `Retry-After`. It runs inside the attempt, under the attempt's `signal`,
 * which is its deadline too, so no wait outlasts the attempt. The stop is checked before every retry and after every wait.
 *
 * @throws the failure that ends the retries, or the abort that stopped the count or its wait
 */
async function askCount(count: () => Promise<number>, signal: AbortSignal | undefined, retry: CountRetry): Promise<number> {
  const clock = retry.clock ?? systemClock
  for (let retried = 0; ; retried++) {
    try {
      return await count()
    } catch (error) {
      if (isStop(error, signal)) throw error
      const waitMs = retryWait(failureFacts(error), {
        retried,
        retries: retry.retries,
        timedOut: false,
        timeLeftMs: Number.POSITIVE_INFINITY,
      }, clock.random)
      if (waitMs === undefined) throw error
      await wait(clock, waitMs, signal ?? NEVER_ABORTED)
      signal?.throwIfAborted()
    }
  }
}

/**
 * The size guard of an adapter whose server counts. A request within its byte bound is sent, and no count is asked. A request
 * the bound refuses is counted when `count` is stated and the bound is at most `COUNT_FACTOR` times the window, and sent when
 * the count, the template reserve and the reply budget fit the window. A count that fails on the network or with a status the
 * core retries is asked again up to `retry.retries` times (`askCount`). It is refused as `too-large` otherwise: by the byte bound
 * where no count was asked or the count failed for good (with a code word for the last failure), and by the count where it does
 * not fit. An abort during the count or a wait is rethrown as it is, never turned into a refusal, so a review's stop is never
 * read as a gap.
 *
 * @returns `true` when the request is sent on the server's count, `false` when the bytes hold it
 * @throws ProviderError of kind `too-large`, which is not retryable, or the abort that stopped the count
 */
export async function fitOrCount(providerId: string, need: Need, budget: ContextBudget, count: (() => Promise<number>) | undefined, signal: AbortSignal | undefined, retry: CountRetry): Promise<boolean> {
  const window = budget.contextTokens
  if (need.need <= window) return false
  if (count === undefined || need.need > COUNT_FACTOR * window) throw tooLargeError(providerId, need, budget)
  let tokens: number
  try {
    tokens = await askCount(count, signal, retry)
  } catch (error) {
    if (isStop(error, signal)) throw error
    throw tooLargeError(providerId, need, budget, {
      failure: failureOf(error),
    })
  }
  const counted = tokens + need.template + need.reply
  if (counted <= window) return true
  throw tooLargeError(providerId, {
    text: tokens,
    template: need.template,
    reply: need.reply,
    need: counted,
  }, budget, { counted: true })
}

/** What an adapter whose server counts states of its count: which server, where and how to ask it, and whether quorum chose to count (`auto`) or the option did (`set`). */
export interface Counting {
  readonly server: CountServer
  readonly access: ServerAccess
  readonly mode: 'auto' | 'set'
}

/** What an adapter works out of a request before it sends or counts it: the byte bound's need, the budget, and the body as it would be sent. */
export interface Sizing {
  readonly need: Need
  readonly budget: ContextBudget
  readonly body: Readonly<Record<string, unknown>>
}

/** The count of `body` as a guard asks it, or nothing when the adapter does not count. */
export function countCall(counting: Counting | undefined, body: Readonly<Record<string, unknown>>, signal: AbortSignal | undefined): (() => Promise<number>) | undefined {
  return counting === undefined
    ? undefined
    : async () => serverCount(counting.server, counting.access, body, signal)
}

/** The `counted` a response carries when the request was sent on the server's count, and nothing otherwise. */
export function countedFacts(sentOnCount: boolean, counting: Counting | undefined): { readonly counted?: 'auto' | 'set' } {
  return sentOnCount && counting !== undefined
    ? { counted: counting.mode }
    : {}
}

/**
 * What an adapter states of its count: `counts`, the server's own count of a request as the adapter would send it, which rejects with
 * the byte bound's `too-large` refusal, before any call, for a request whose bound is over `COUNT_FACTOR` times its window. An adapter
 * that does not count states none.
 */
export function countsOf(providerId: string, counting: Counting | undefined, sizing: (request: CompletionRequest) => Sizing): { readonly counts?: NonNullable<Provider['counts']> } {
  if (counting === undefined) return {}
  return {
    counts: async (request) => {
      const { need, budget, body } = sizing(request)
      if (need.need > COUNT_FACTOR * budget.contextTokens) throw tooLargeError(providerId, need, budget)
      return serverCount(counting.server, counting.access, body, request.signal)
    },
  }
}
