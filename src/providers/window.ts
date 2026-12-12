/**
 * What a local server says of itself before a review's first request: the window it loaded and the calls it serves at once,
 * read from its own API (ADR-0013). Each read is a GET, or Ollama's show, to the provider's own origin with its own
 * headers and nothing of the review, with no redirect followed and a reply capped at `READ_REPLY_BYTES`, and what it
 * keeps is a whole number of tokens or calls, read as own data, never a word of the server's.
 */
import { ProviderError } from '../core/errors.ts'
import { slotsProblem, tokensProblem } from '../core/ports.ts'
import type { Discovery } from '../core/ports.ts'
import { endpointUrl, exchangeJson } from './http.ts'

/** The servers quorum knows how to read: each one's preset names it. */
export type ServerKind = 'llamacpp' | 'vllm' | 'lmstudio' | 'ollama'

/** The server of an OpenAI-compatible provider with no preset: one that is asked only whether it is an Ollama server behind `/v1`. */
export type UnnamedServer = 'unnamed'

/** What the `version` of Ollama's `/api/version` looks like: three whole numbers, and a build suffix of safe characters. */
export const OLLAMA_VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Z.-]{1,64})?$/i

/** The most bytes of a read's reply: a models list or a props document is a few kilobytes. */
export const READ_REPLY_BYTES = 1_048_576

/** What a read needs of its provider: where it is, which model, and the headers, query and redactions of its requests. */
export interface ServerAccess {
  readonly providerId: string
  readonly baseUrl: string
  readonly model: string
  readonly headers: Readonly<Record<string, string>>
  readonly query?: Readonly<Record<string, string>>
  readonly redact: readonly string[]
}

/** An architecture as Ollama names one in `general.architecture`, which is also the start of the key of its context length. */
const ARCHITECTURE = /^\w{1,64}$/
const UNREADABLE: Discovery = { kind: 'unread', failure: 'unreadable' }
const NOT_LOADED: Discovery = { kind: 'unread', failure: 'not-loaded' }

/** The base URL less its trailing slashes and then one trailing `/v1` segment: the root a server's own API sits under. */
export function serverRoot(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '')
  return trimmed.endsWith('/v1')
    ? trimmed.slice(0, -'/v1'.length)
    : trimmed
}

/** The own property `key` of `value` when it is an object, else nothing: a reply is untrusted, and so is its prototype. */
export function member(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined
}

/** The window a number states, or nothing when it is no whole number of tokens of at least 1. */
function windowOf(value: unknown): number | undefined {
  return tokensProblem(value) === undefined
    ? value as number
    : undefined
}

/** The failure of a read, as the code word it is: the read never keeps a word of the error's message. */
function failureOf(error: unknown): Discovery {
  if (!(error instanceof ProviderError)) return UNREADABLE
  switch (error.kind) {
    case 'network':
      return { kind: 'unread', failure: 'network' }
    case 'aborted':
      return { kind: 'unread', failure: 'timeout' }
    case 'http':
      return error.status !== undefined && error.status >= 100 && error.status <= 599
        ? { kind: 'unread', failure: 'http', status: error.status }
        : { kind: 'unread', failure: 'http' }
    default:
      return UNREADABLE
  }
}

/**
 * llama.cpp's `/props`: the per-slot window, which a router with no instance reports as 0, and its slots. The slots are advisory,
 * since they only choose how many calls go at once, so a `total_slots` that is no whole number of at least 1 is dropped, and the
 * window alone is read: the window is what the review counts.
 */
function readLlamacpp(reply: unknown): Discovery {
  const loaded = member(member(reply, 'default_generation_settings'), 'n_ctx')
  if (loaded === 0) return NOT_LOADED
  const window = windowOf(loaded)
  if (window === undefined) return UNREADABLE
  const slots = member(reply, 'total_slots')
  return slotsProblem(slots) === undefined
    ? { kind: 'read', window, slots: slots as number }
    : { kind: 'read', window }
}

/** vLLM's models list: the `max_model_len` of the entry whose id is the model. */
function readVllm(reply: unknown, model: string): Discovery {
  const data = member(reply, 'data')
  if (!Array.isArray(data)) return UNREADABLE
  const entry: unknown = data.find(item => member(item, 'id') === model)
  if (entry === undefined) return NOT_LOADED
  const window = windowOf(member(entry, 'max_model_len'))
  return window === undefined
    ? UNREADABLE
    : { kind: 'read', window }
}

/**
 * LM Studio's models list: the least `context_length` of the loaded instances of the model, and `parallel` of the one instance. An
 * entry whose `key` is the model and whose `loaded_instances` is no list is a malformed reply, so the read is unreadable; an entry
 * of another key is skipped when its list is malformed, since it cannot be told to hold the model. A `parallel` that is no whole
 * number of at least 1 is dropped and not unreadable, as slots are advisory. The instances are counted in one loop with no
 * spread, within the reply's own cap.
 */
function readLmstudio(reply: unknown, model: string): Discovery {
  const models = member(reply, 'models')
  if (!Array.isArray(models)) return UNREADABLE
  let count = 0
  let window = Infinity
  let slots: unknown
  for (const entry of models as unknown[]) {
    const loaded = member(entry, 'loaded_instances')
    const named = member(entry, 'key') === model
    if (!Array.isArray(loaded)) {
      if (named) return UNREADABLE
      continue
    }
    if (!named && !loaded.some(instance => member(instance, 'id') === model)) continue
    for (const instance of loaded as unknown[]) {
      const config = member(instance, 'config')
      const length = windowOf(member(config, 'context_length'))
      if (length === undefined) return UNREADABLE
      window = Math.min(window, length)
      if (count === 0) slots = member(config, 'parallel')
      count += 1
    }
  }
  if (count === 0) return NOT_LOADED
  return count === 1 && slotsProblem(slots) === undefined
    ? { kind: 'read', window, slots: slots as number }
    : { kind: 'read', window }
}

/** Ollama's show: the trained context length, under the key its architecture names. It is the most a `num_ctx` loads, not a window held now, so the read says it is `trained`. */
function readOllama(reply: unknown): Discovery {
  const info = member(reply, 'model_info')
  const architecture = member(info, 'general.architecture')
  if (typeof architecture !== 'string' || !ARCHITECTURE.test(architecture)) return UNREADABLE
  const window = windowOf(member(info, `${architecture}.context_length`))
  return window === undefined
    ? UNREADABLE
    : { kind: 'read', window, trained: true }
}

/**
 * Whether the server behind an OpenAI-compatible base URL answers as Ollama: `GET <root>/api/version` with a JSON object whose own
 * `version` is a string of Ollama's shape. Every other answer, and every failure, is no signal: the review goes on, as it would without
 * the read. A gateway that only mimics the answer is refused too.
 */
function readUnnamed(reply: unknown): Discovery {
  const version = member(reply, 'version')
  return typeof version === 'string' && OLLAMA_VERSION.test(version)
    ? { kind: 'refused', reason: 'ollama-openai' }
    : { kind: 'read' }
}

/**
 * What the server of `access` says of its loaded window and its slots, by the one read its kind has: a GET of
 * llama.cpp's `/props` for the model, of vLLM's `<baseUrl>/models`, or of LM Studio's `/api/v1/models`, or a POST of Ollama's
 * `/api/show` with the model's id alone. The provider's query parameters go on every read. A failure is a code word and a
 * status, never the server's text, and the read never throws. The `unnamed` server of an OpenAI-compatible provider with no preset
 * is read by a GET of `<root>/api/version`, and is `refused` as `ollama-openai` when it answers as Ollama, else `{ kind: 'read' }`
 * whatever the answer or failure, since it names no window.
 */
export async function readWindow(server: ServerKind | UnnamedServer, access: ServerAccess, signal: AbortSignal): Promise<Discovery> {
  const { providerId, baseUrl, model, headers, query, redact } = access
  const root = serverRoot(baseUrl)
  const exchange = async (method: 'GET' | 'POST', url: string, body?: unknown): Promise<unknown> => exchangeJson({
    providerId,
    url,
    method,
    headers,
    redact,
    signal,
    maxBytes: READ_REPLY_BYTES,
    ...body === undefined
      ? {}
      : { body },
  })
  try {
    switch (server) {
      case 'llamacpp':
        return readLlamacpp(await exchange('GET', endpointUrl(root, '/props', { ...query, model })))
      case 'vllm':
        return readVllm(await exchange('GET', endpointUrl(baseUrl, '/models', query)), model)
      case 'lmstudio':
        return readLmstudio(await exchange('GET', endpointUrl(root, '/api/v1/models', query)), model)
      case 'ollama':
        return readOllama(await exchange('POST', endpointUrl(baseUrl, '/api/show', query), { model }))
      case 'unnamed':
        return readUnnamed(await exchange('GET', endpointUrl(root, '/api/version', query)))
    }
  } catch (error) {
    // The unnamed read names no window, so a read that failed has no gap to show: `readServer` reads the review's own stop.
    return server === 'unnamed'
      ? { kind: 'read' }
      : failureOf(error)
  }
}
