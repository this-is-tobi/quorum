import { ConfigError, issuePath } from '../core/errors.ts'
import type { ConfigIssue } from '../core/errors.ts'
import { retriesProblem, timeoutProblem } from '../core/ports.ts'
import type { Adapts, CompletionRequest, Provider } from '../core/ports.ts'
import { endpointUrl, redactionsOf } from './http.ts'
import type { SystemPrompt } from './messages.ts'
import { TEMPLATE_TOKENS } from './size.ts'
import { readWindow } from './window.ts'
import type { ServerAccess, ServerKind, UnnamedServer } from './window.ts'

const HTTP_URL_WITH_HOST = /^https?:\/\/[^/\\?#\s]/i
/** An HTTP header name: one or more token characters. */
const HEADER_NAME = /^[\w!#$%&'*+.^`|~-]+$/
/** A character that is not visible ASCII: a space, a control character or a non-ASCII one. */
export const NOT_VISIBLE_ASCII = /[^\x21-\x7E]/
const NOT_PRINTABLE_ASCII = /[^\x20-\x7E]/
/** Headers quorum sets, or the runtime does: no option may replace them. */
const RESERVED_HEADERS: ReadonlySet<string> = new Set(['content-type', 'content-length', 'host'])
const SYSTEM_PROMPTS: ReadonlySet<unknown> = new Set(['native', 'inline'])
const FIXED_HEADER = 'is set by the adapter and cannot be replaced'
/** The issue of a provider with no `contextTokens`: resolution rewrites it where the user would set one. */
export const CONTEXT_REQUIRED = 'is required: the model\'s context window in tokens, which quorum checks every request against'

/**
 * How a provider sends its key: `Authorization: Bearer <key>`, `x-api-key: <key>`, not at all, or in a
 * header of its own, after an optional prefix.
 */
export type Auth = 'bearer' | 'x-api-key' | 'none' | { readonly header: string, readonly prefix?: string }

/** How the reply shape reaches the endpoint: described in the prompt only, as a JSON object, or as a strict schema. */
export type StructuredOutput = 'prompt' | 'json' | 'schema'

/** How much the model thinks: `low`, or `off`, which each protocol maps to its own control. */
export type Thinking = 'low' | 'off'

/** The levels a provider may set, in the order a message names them. */
export const THINKING_LEVELS: readonly Thinking[] = ['low', 'off']

/** What `loadedWindow` may be: `auto` reads the window the provider's server loaded, where its preset or protocol names a server that reports one, and `off` keeps `contextTokens` alone. */
export const LOADED_WINDOWS: readonly ('auto' | 'off')[] = ['auto', 'off']

/** The options every HTTP adapter takes. Each adapter documents its defaults. */
export interface HttpProviderOptions {
  /** Names the provider in events, `meta` and its error messages. */
  id: string
  /** An http(s) URL with a host, and no credentials, query or fragment. */
  baseUrl: string
  model: string
  /**
   * The model's context window in tokens, prompt and reply together. Required: every request is checked
   * against it and refused, before it is sent, when it may not fit.
   */
  contextTokens: number
  /** Sent as `auth` says, and nowhere else. No key, or an empty one, sends no key header. */
  apiKey?: string
  auth?: Auth
  /**
   * Extra request headers. They cannot replace `content-type`, `content-length`, `host`, the key header or
   * a header the adapter always sends. Their values are redacted from error messages, as the key is, so a
   * gateway's own credential can go here.
   */
  headers?: Readonly<Record<string, string>>
  /** Query parameters added to every request URL. They are not redacted from error messages: never put a key here, and a value equal to the key is refused. */
  query?: Readonly<Record<string, string>>
  /**
   * JSON values deep-merged into the request body last: objects merge key by key, anything else replaces.
   * A top-level key cannot replace a field the adapter writes for the conversation, or offer the model a tool.
   */
  extraBody?: Readonly<Record<string, unknown>>
  /** `null` leaves the field out, for models that reject it. */
  temperature?: number | null
  /**
   * The most tokens a reply may hold, thinking included: the ceiling of every reply, sent as the server's
   * limit. With it unset, each request is sent the reply budget the core derives for it from the window, else
   * 16000.
   */
  maxTokens?: number
  systemPrompt?: SystemPrompt
  structuredOutput?: StructuredOutput
  /**
   * The model's thinking, sent as the protocol's own control: `low`, or `off`, which the anthropic protocol
   * refuses, since no one setting turns thinking off on every model. Unset, the server's default, which quorum
   * lowers by itself when a reply runs out of room while reasoning. Refused beside the same control in `extraBody`.
   */
  thinking?: Thinking
  /**
   * Whether the adapter streams each reply. Unset, it streams, and quorum steps down by itself when the server refuses a
   * stream's options, refuses streaming or answers a stream whole, each shown; `true` pins the stream, so a refusal fails
   * the call; `false` asks for whole replies, as before streams.
   */
  stream?: boolean
  /**
   * The deadline of one attempt, in milliseconds, from 1000 to 86400000. Unset, each attempt's deadline grows with its
   * reply budget, from 600000 to a day.
   */
  timeoutMs?: number
  /**
   * How long a streamed attempt may show no progress before it fails as a timeout, in milliseconds, from 1000 to
   * 86400000. Unset, it is learned from the provider's own streams in the review, 600000 until it has answered one.
   */
  stallTimeoutMs?: number
  /** The retries of a call that failed in passing, from 0 to 5. Default 2. */
  retries?: number
  /**
   * The server the provider's endpoint is, which the builder hands over from the preset or the protocol alone, never
   * from a spec: an adapter that reads it states a `discover`, and one that does not read it refuses the value. `unnamed` is
   * an OpenAI-compatible provider with no preset, whose server is only asked whether it is Ollama behind `/v1`.
   */
  server?: ServerKind | UnnamedServer
  /**
   * Whether a review reads the window the provider's server loaded and counts the lesser of it and `contextTokens`:
   * `auto`, the default, or `off`, which keeps `contextTokens` alone and reads nothing. It matters only where `server` is set.
   */
  loadedWindow?: 'auto' | 'off'
  /**
   * How a request the byte bound refuses is counted: unset, by the server where its count is authoritative (the `llamacpp`
   * and `vllm` servers, and the anthropic and gemini protocols at their own origins); `server`, by the server wherever the
   * protocol or preset has a count, which an adapter without one refuses; `bytes`, never, which every adapter accepts.
   */
  tokenCount?: 'bytes' | 'server'
}

/** What an adapter declares of its protocol, which the shared checks hold the options to. */
export interface AdapterRules {
  /** The resolved auth style: the option, or the adapter's default. */
  auth: Auth
  /** Body fields the adapter writes for the conversation: `extraBody` cannot replace them. */
  reservedBodyKeys: readonly string[]
  /** Body fields that would offer the model a tool or a server-side capability: `extraBody` cannot set them. */
  toolBodyKeys: readonly string[]
  /**
   * Body fields that set the reply limit, each as the keys leading to it: `extraBody` cannot set them, since
   * the size guard reserves `maxTokens` for the reply and would reserve less than is sent.
   */
  replyLimitPaths: readonly (readonly string[])[]
  /** Headers the adapter always sends: `headers` cannot replace them. */
  fixedHeaders: readonly string[]
  /** The structured-output modes the protocol supports. */
  structuredOutputs: readonly StructuredOutput[]
}

/** What an adapter sends with every request, once its options are checked. */
export interface PreparedHttp {
  url: string
  headers: Record<string, string>
  redact: string[]
  /** A copy of `extraBody`, taken once checked: a caller who changes the options later sends nothing unchecked. */
  extraBody: Record<string, unknown> | undefined
}

/** A scheme, then a host: URL parsing skips extra slashes, so `https:///v1` would otherwise send the request to a host named `v1`. */
function isHttpUrlWithHost(baseUrl: string): boolean {
  if (!HTTP_URL_WITH_HOST.test(baseUrl)) return false
  try {
    return new URL(baseUrl).host !== ''
  } catch {
    return false
  }
}

/**
 * The problems of a base URL, at `path`. No message repeats the value: a base URL can carry credentials.
 * Credentials in the URL are refused, since runtimes disagree on them (Bun sends them, Node refuses
 * the request) and a key belongs in the adapter's key option, which redaction knows about. A query or a
 * fragment is refused, since the endpoint's path is appended to the base URL.
 */
export function baseUrlIssues(path: string, baseUrl: string): ConfigIssue[] {
  if (!isHttpUrlWithHost(baseUrl)) {
    return [
      { path, message: 'must be an http:// or https:// URL with a host' },
    ]
  }
  const url = new URL(baseUrl)
  const issues: ConfigIssue[] = []
  if (url.username !== '' || url.password !== '') issues.push({ path, message: 'must not hold a user name or password: send a key with apiKey' })
  if (/[?#]/.test(baseUrl)) issues.push({ path, message: 'must not hold a query or a fragment' })
  return issues
}

/** The header that carries the key under `auth`, lower-cased, or undefined for `none`. */
function keyHeaderName(auth: Auth): string | undefined {
  if (auth === 'none') return undefined
  if (auth === 'bearer') return 'authorization'
  if (auth === 'x-api-key') return 'x-api-key'
  return auth.header.toLowerCase()
}

/** Whether `value` is plain JSON data: null, a boolean, a string, a finite number, or an array or plain object of those. */
function isJsonValue(value: unknown): boolean {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isJsonValue)
  return isPlainRecord(value) && Object.entries(value).every(([key, field]) => key !== '__proto__' && isJsonValue(field))
}

function authIssues(id: string, auth: unknown, apiKey: string | undefined, fixedHeaders: readonly string[]): ConfigIssue[] {
  if (auth === 'bearer' || auth === 'x-api-key') return []
  if (auth === 'none') {
    return apiKey
      ? [
          { path: `${id}.apiKey`, message: 'is set, but auth is none, so it would never be sent' },
        ]
      : []
  }
  if (!isRecord(auth) || typeof auth.header !== 'string' || (auth.prefix !== undefined && typeof auth.prefix !== 'string')) {
    return [
      { path: `${id}.auth`, message: 'must be bearer, x-api-key, none or { header, prefix }' },
    ]
  }
  const issues: ConfigIssue[] = []
  if (!HEADER_NAME.test(auth.header)) issues.push({ path: `${id}.auth.header`, message: 'must be an HTTP header name' })
  else if (RESERVED_HEADERS.has(auth.header.toLowerCase())) issues.push({ path: `${id}.auth.header`, message: 'must not be content-type, content-length or host' })
  else if (fixedHeaders.includes(auth.header.toLowerCase())) issues.push({ path: `${id}.auth.header`, message: FIXED_HEADER })
  if (typeof auth.prefix === 'string' && NOT_PRINTABLE_ASCII.test(auth.prefix)) issues.push({ path: `${id}.auth.prefix`, message: 'must only contain printable ASCII characters' })
  return issues
}

/** The problems of the header names and values, one per name in its order; a name that repeats an earlier one in another letter case has that problem alone: the checks before it refuse a name in every letter case. */
function headerIssues(id: string, headers: Readonly<Record<string, string>>, keyHeader: string | undefined, fixedHeaders: readonly string[]): ConfigIssue[] {
  const seen = new Set<string>()
  return Object.entries(headers).flatMap(([name, value]): ConfigIssue[] => {
    const path = `${id}.${issuePath(['headers', name])}`
    if (!HEADER_NAME.test(name)) {
      return [
        { path, message: 'must be an HTTP header name' },
      ]
    }
    const lower = name.toLowerCase()
    if (RESERVED_HEADERS.has(lower)) {
      return [
        { path, message: 'must not be content-type, content-length or host' },
      ]
    }
    if (lower === keyHeader) {
      return [
        { path, message: 'is the header that carries the key: set apiKey instead' },
      ]
    }
    if (fixedHeaders.includes(lower)) {
      return [
        { path, message: FIXED_HEADER },
      ]
    }
    if (seen.has(lower)) {
      return [
        { path, message: 'repeats a header name in another letter case' },
      ]
    }
    seen.add(lower)
    return typeof value === 'string' && !NOT_PRINTABLE_ASCII.test(value)
      ? []
      : [
          { path, message: 'must be a string of printable ASCII characters' },
        ]
  })
}

/**
 * A body key as a lenient server reads it: Go's JSON decoder (Ollama) matches a key in any letter case,
 * folding U+017F (long s) to `s` and U+212A (Kelvin sign) to `k`, which upper case then lower case does
 * too; and proto JSON (Gemini) takes a field's snake_case name. So `Tools` and `tool_config` are `tools`
 * and `toolConfig` there.
 */
export function bodyKeyForm(key: string): string {
  return key.toUpperCase().toLowerCase().replaceAll('_', '')
}

/**
 * The issue of an `extraBody` key that a server reads as a field the adapter merges, `canonical`, but that is
 * spelled another way: the body would then hold two keys for one field, and a server that keeps the last drops
 * the adapter's. The message writes the canonical spelling, a constant of the adapter, never the key it was given.
 */
export function spellingIssues(id: string, key: string, canonical: string): ConfigIssue[] {
  return key === canonical
    ? []
    : [
        { path: `${id}.${issuePath(['extraBody', key])}`, message: `must be written ${canonical}` },
      ]
}

/**
 * The problems of the `extraBody` fields at `limits`, the paths below `trail` that set the reply limit, one per
 * field in its order. A path goes through objects only: a field on it that is no object holds no limit.
 */
function replyLimitIssues(id: string, body: Readonly<Record<string, unknown>>, limits: readonly (readonly string[])[], trail: readonly string[] = []): ConfigIssue[] {
  return Object.entries(body).flatMap(([key, value]): ConfigIssue[] => {
    const below = limits.filter(([head]) => bodyKeyForm(head) === bodyKeyForm(key)).map(path => path.slice(1))
    if (below.some(path => path.length === 0)) {
      return [
        { path: `${id}.${issuePath(['extraBody', ...trail, key])}`, message: 'sets the reply limit: use maxTokens' },
      ]
    }
    return isRecord(value) && below.length > 0
      ? replyLimitIssues(id, value, below, [...trail, key])
      : []
  })
}

/**
 * The problems of `extraBody`: one per top-level key in its order, a key the adapter writes or one that offers
 * a tool, then one per field that sets the reply limit.
 */
function extraBodyIssues(id: string, extraBody: Readonly<Record<string, unknown>>, rules: AdapterRules): ConfigIssue[] {
  const reserved = new Set(rules.reservedBodyKeys.map(bodyKeyForm))
  const tools = new Set(rules.toolBodyKeys.map(bodyKeyForm))
  const keyIssues = Object.keys(extraBody).flatMap((key): ConfigIssue[] => {
    const path = `${id}.${issuePath(['extraBody', key])}`
    const form = bodyKeyForm(key)
    if (reserved.has(form)) {
      return [
        { path, message: 'is written by the adapter and cannot be replaced' },
      ]
    }
    return tools.has(form)
      ? [
          { path, message: 'offers the model a tool, which quorum never does' },
        ]
      : []
  })
  return [
    ...keyIssues,
    ...replyLimitIssues(id, extraBody, rules.replyLimitPaths),
  ]
}

/** The query entries whose value is the key, which travels only in the header `auth` names. No message repeats the value. */
function queryKeyIssues(id: string, query: Readonly<Record<string, string>>, apiKey: string): ConfigIssue[] {
  return Object.entries(query)
    .filter(([, value]) => value === apiKey)
    .map(([name]) => ({ path: `${id}.${issuePath(['query', name])}`, message: 'holds the key, which travels only in the header auth names' }))
}

/** The words of a list as a message names them: commas between them, and the conjunction before the last. */
export function wordList(words: readonly string[], conjunction: 'or' | 'and' = 'or'): string {
  return words.length < 2
    ? words.join('')
    : `${words.slice(0, -1).join(', ')} ${conjunction} ${words.at(-1)}`
}

/** The issue of the option `field`, at `<id>.<field>`, when it is set and is none of `choices`: `must be` and the choices as `wordList` writes them. No message repeats the value. */
export function choiceIssues(id: string, field: string, value: unknown, choices: readonly string[]): ConfigIssue[] {
  if (value === undefined || choices.includes(value as string)) return []
  return [
    { path: `${id}.${field}`, message: `must be ${wordList(choices)}` },
  ]
}

/** The issue of a `server` option on an adapter that reads no server's API, at `<id>.server`: it is refused, never left to be ignored. No message repeats the value. */
export function unreadServerIssues(id: string, server: unknown): ConfigIssue[] {
  return server === undefined
    ? []
    : [
        { path: `${id}.server`, message: 'must be left out: quorum reads no server of this protocol' },
      ]
}

/** What `tokenCount` may be. */
export const TOKEN_COUNTS: readonly ('bytes' | 'server')[] = ['bytes', 'server']

/**
 * The issue of the option `tokenCount`, at `<id>.tokenCount`, when it is set and is neither `bytes` nor `server`, and, when
 * `noCount` says why this adapter has no count (the words after `is server, but `), when it is `server`: it is refused, never
 * left to be ignored. `bytes` is accepted everywhere, since it is what an adapter with no count does. No message repeats the value.
 */
export function tokenCountIssues(id: string, tokenCount: unknown, noCount?: string): ConfigIssue[] {
  const unknown = choiceIssues(id, 'tokenCount', tokenCount, TOKEN_COUNTS)
  if (unknown.length > 0 || tokenCount !== 'server' || noCount === undefined) return unknown
  return [
    { path: `${id}.tokenCount`, message: `is server, but ${noCount}` },
  ]
}

/** Whether `value` is a whole number of tokens, at least 1 and safe to count with. */
function isTokenCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1
}

/** The problem of `maxTokens`, the reply's limit, when it is set and is not a whole number of at least 1. */
export function maxTokensIssues(id: string, maxTokens: unknown): ConfigIssue[] {
  if (maxTokens === undefined || (typeof maxTokens === 'number' && isTokenCount(maxTokens))) return []
  return [
    { path: `${id}.maxTokens`, message: 'must be a whole number of at least 1' },
  ]
}

/**
 * The problems of `contextTokens`: not set, not a whole number of at least 1, or no more than the template
 * reserve (`TEMPLATE_TOKENS` unless the adapter names one) with the reply budget `maxTokens` when it is set,
 * which leaves no room for a request; one of them, never two. With `maxTokens` unset the reply has no budget
 * yet, since the core sizes one for each request from the window, so the reserve alone must fit, and room
 * accounting refuses a window that leaves no room for the diff. The room is checked against a valid `maxTokens`
 * only, since an invalid one has its own issue.
 */
export function contextTokensIssues(id: string, contextTokens: number | undefined, maxTokens: number | undefined, templateTokens = TEMPLATE_TOKENS): ConfigIssue[] {
  const path = `${id}.contextTokens`
  if (contextTokens === undefined) {
    return [
      { path, message: CONTEXT_REQUIRED },
    ]
  }
  if (!isTokenCount(contextTokens)) {
    return [
      { path, message: 'must be a whole number of at least 1' },
    ]
  }
  if (maxTokens !== undefined && !isTokenCount(maxTokens)) return []
  if (maxTokens === undefined) {
    return contextTokens > templateTokens
      ? []
      : [
          { path, message: `must be more than ${templateTokens}, the tokens kept for the chat template` },
        ]
  }
  if (contextTokens > maxTokens + templateTokens) return []
  return [
    { path, message: `must be more than ${maxTokens + templateTokens}, the ${maxTokens} tokens of the reply budget and ${templateTokens} for the chat template` },
  ]
}

/**
 * The problems of the deadline, the retries and the stall window an adapter takes, each at `<id>.<field>` when it is set
 * and out of range: the deadline first, the stall window last. No message repeats a value.
 */
export function attemptIssues(id: string, timeoutMs: unknown, retries: unknown, stallTimeoutMs?: unknown): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  const deadline = timeoutMs === undefined
    ? undefined
    : timeoutProblem(timeoutMs)
  if (deadline !== undefined) issues.push({ path: `${id}.timeoutMs`, message: deadline })
  const count = retries === undefined
    ? undefined
    : retriesProblem(retries)
  if (count !== undefined) issues.push({ path: `${id}.retries`, message: count })
  const stall = stallTimeoutMs === undefined
    ? undefined
    : timeoutProblem(stallTimeoutMs)
  if (stall !== undefined) issues.push({ path: `${id}.stallTimeoutMs`, message: stall })
  return issues
}

/** What an adapter states of its attempts: the `timeoutMs` and the `stallTimeoutMs` its options set, and nothing for one they leave unset, so the core derives it. */
export function attemptFacts({ timeoutMs, stallTimeoutMs }: Pick<HttpProviderOptions, 'timeoutMs' | 'stallTimeoutMs'>): { readonly timeoutMs?: number, readonly stallTimeoutMs?: number } {
  return {
    ...timeoutMs === undefined
      ? {}
      : { timeoutMs },
    ...stallTimeoutMs === undefined
      ? {}
      : { stallTimeoutMs },
  }
}

/**
 * The problems of the options every HTTP adapter shares, under the rules the adapter declares. No
 * message repeats a value: a key, a header value or a URL can be a secret.
 */
export function httpOptionIssues(options: HttpProviderOptions, rules: AdapterRules): ConfigIssue[] {
  const { id, baseUrl, apiKey, headers, query, extraBody, temperature, maxTokens, contextTokens, systemPrompt, structuredOutput, stream, timeoutMs, stallTimeoutMs, retries, loadedWindow } = options
  const { auth, structuredOutputs } = rules
  const fixedHeaders = rules.fixedHeaders.map(name => name.toLowerCase())
  const issues = [
    ...baseUrlIssues(`${id}.baseUrl`, baseUrl),
  ]
  if (apiKey !== undefined && NOT_VISIBLE_ASCII.test(apiKey)) {
    issues.push({ path: `${id}.apiKey`, message: 'must only contain visible ASCII characters, which an HTTP header can carry' })
  }
  const authProblems = authIssues(id, auth, apiKey, fixedHeaders)
  issues.push(...authProblems)
  if (headers !== undefined && !isPlainRecord(headers)) {
    issues.push({ path: `${id}.headers`, message: 'must map names to strings' })
  } else if (headers !== undefined) {
    issues.push(...headerIssues(id, headers, authProblems.length === 0
      ? keyHeaderName(auth)
      : undefined, fixedHeaders))
  }
  if (query !== undefined && (!isPlainRecord(query) || !Object.values(query).every(value => typeof value === 'string'))) {
    issues.push({ path: `${id}.query`, message: 'must map names to strings' })
  } else if (query !== undefined && typeof apiKey === 'string' && apiKey !== '') {
    issues.push(...queryKeyIssues(id, query, apiKey))
  }
  if (extraBody !== undefined) {
    if (!isJsonValue(extraBody) || !isRecord(extraBody)) issues.push({ path: `${id}.extraBody`, message: 'must be an object of JSON values, with no __proto__ key' })
    else issues.push(...extraBodyIssues(id, extraBody, rules))
  }
  if (temperature !== undefined && temperature !== null && !Number.isFinite(temperature)) {
    issues.push({ path: `${id}.temperature`, message: 'must be a finite number, or null to leave it out' })
  }
  issues.push(...maxTokensIssues(id, maxTokens))
  issues.push(...contextTokensIssues(id, contextTokens, maxTokens))
  if (systemPrompt !== undefined && !SYSTEM_PROMPTS.has(systemPrompt)) issues.push({ path: `${id}.systemPrompt`, message: 'must be native or inline' })
  if (structuredOutput !== undefined && !structuredOutputs.includes(structuredOutput)) {
    issues.push({ path: `${id}.structuredOutput`, message: `must be ${wordList(structuredOutputs)}` })
  }
  if (stream !== undefined && typeof stream !== 'boolean') issues.push({ path: `${id}.stream`, message: 'must be true or false' })
  issues.push(...attemptIssues(id, timeoutMs, retries, stallTimeoutMs))
  issues.push(...choiceIssues(id, 'loadedWindow', loadedWindow, LOADED_WINDOWS))
  return issues
}

/** Where a protocol's thinking control sits in the body, as the keys leading to it, and whether the protocol can honour `off`. */
export interface ThinkingControl {
  readonly path: readonly string[]
  /** Set when the protocol has no one setting that turns thinking off: `off` is then refused with this advice. */
  readonly offRefusal?: string
}

/**
 * Whether `extraBody` sets the control at `path`: a key that a server reads as the path's key (any letter case,
 * with or without underscores, as `bodyKeyForm` folds it), at every step, through objects only. Merged last,
 * such a control undoes whatever the adapter sends for `thinking`, so quorum neither sends both nor lowers it.
 */
export function thinkingControl(extraBody: unknown, path: readonly string[]): boolean {
  const [head, ...rest] = path
  if (head === undefined || !isRecord(extraBody)) return false
  return Object.entries(extraBody).some(([key, value]) => bodyKeyForm(key) === bodyKeyForm(head)
    && (rest.length === 0 || thinkingControl(value, rest)))
}

/**
 * The problem of `thinking`, one issue at `<id>.thinking`: a value that is neither `low` nor `off`; `off` where
 * the protocol cannot honour it; or a value beside the same control in `extraBody`, which names the control's
 * path. No message repeats the value.
 */
export function thinkingIssues(id: string, thinking: unknown, extraBody: unknown, control: ThinkingControl): ConfigIssue[] {
  if (thinking === undefined) return []
  const path = `${id}.thinking`
  if (!THINKING_LEVELS.includes(thinking as Thinking)) {
    return [
      { path, message: `must be ${wordList(THINKING_LEVELS)}` },
    ]
  }
  if (thinking === 'off' && control.offRefusal !== undefined) {
    return [
      { path, message: control.offRefusal },
    ]
  }
  return thinkingControl(extraBody, control.path)
    ? [
        { path, message: `is set, and extraBody sets ${control.path.join('.')} too: two settings for one control, so keep one` },
      ]
    : []
}

/** What an adapter's protocol has to adapt by itself: how it lowers thinking, and where it sets its JSON mode, when its default is `json`. */
export interface Lowering {
  /** The level an automatic lowering sends: `low`, or `off` where a lowering to `low` does not take. */
  readonly level: Thinking
  /** Where the protocol's thinking control sits in the body. */
  readonly control: ThinkingControl
  /** The paths of the body fields that set the structured-output mode, as an `extraBody` would set them; absent when the protocol's default is `prompt`. */
  readonly format?: readonly (readonly string[])[]
  /** Set when the protocol streams its replies, so the core may step it down to a stream with no options and to whole replies. */
  readonly streams?: true
}

/**
 * What an adapter states it lets the core change by itself (`Provider.adapts`), from its options: a `thinking`
 * level when the option leaves thinking unset and `extraBody` does not set the control, since `extraBody` is
 * merged last and would undo a lowering, `prompt` when the protocol's default is `json`, the option leaves
 * the mode unset and `extraBody` sets none of its fields, and `stream` when the protocol streams and the option leaves
 * `stream` unset. An explicit setting is never undone. The result is empty, to spread, when nothing adapts.
 */
export function adaptsOf(options: Pick<HttpProviderOptions, 'thinking' | 'structuredOutput' | 'extraBody' | 'stream'>, { level, control, format, streams }: Lowering): { readonly adapts?: Adapts } {
  const { thinking, structuredOutput, extraBody, stream } = options
  const lowers = thinking === undefined && !thinkingControl(extraBody, control.path)
  const prompts = format !== undefined && structuredOutput === undefined && !format.some(path => thinkingControl(extraBody, path))
  const steps = streams === true && stream === undefined
  if (!lowers && !prompts && !steps) return {}
  return {
    adapts: {
      ...lowers
        ? { thinking: level }
        : {},
      ...prompts
        ? { prompt: true as const }
        : {},
      ...steps
        ? { stream: true as const }
        : {},
    },
  }
}

/**
 * What an adapter states of its server's window: the read of its `server`'s API, `discover`, unless the options set
 * `loadedWindow` to `off` or name no server. The read goes to the provider's own origin with the headers, the redactions and the
 * query its requests have, and the model's id, and nothing of the review.
 */
export function discoverFacts(server: ServerKind | UnnamedServer | undefined, options: Pick<HttpProviderOptions, 'id' | 'baseUrl' | 'model' | 'query' | 'loadedWindow'>, prepared: Pick<PreparedHttp, 'headers' | 'redact'>): { readonly discover?: NonNullable<Provider['discover']> } {
  if (server === undefined || options.loadedWindow === 'off') return {}
  const access = accessOf(options, prepared)
  return {
    discover: signal => readWindow(server, access, signal),
  }
}

/** How a read or a count reaches the provider's own server: its id, base URL, model, query, and the headers and redactions its requests have. */
export function accessOf(options: Pick<HttpProviderOptions, 'id' | 'baseUrl' | 'model' | 'query'>, prepared: Pick<PreparedHttp, 'headers' | 'redact'>): ServerAccess {
  const { id, baseUrl, model, query } = options
  return {
    providerId: id,
    baseUrl,
    model,
    headers: prepared.headers,
    redact: prepared.redact,
    ...query === undefined
      ? {}
      : {
          query: { ...query },
        },
  }
}

/** What an adapter that streams states of its calls: `streams` unless the option asks for whole replies. */
export function streamFacts(stream: boolean | undefined): { readonly streams?: true } {
  return stream === false
    ? {}
    : { streams: true }
}

/**
 * The thinking level, the structured-output mode and the stream setting a request is sent with: the options' own, unless
 * the provider states it adapts (`adapts`) and the request carries the core's change, so a setting the options hold is
 * never undone. The stream setting is the request's alone, `false` for whole replies and `'bare'` for a stream with no
 * options, and only under `adapts.stream`; else it is none.
 */
export function requestSettings(settings: { readonly thinking: Thinking | undefined, readonly structuredOutput: StructuredOutput }, adapts: Adapts | undefined, request: Pick<CompletionRequest, 'thinking' | 'structuredOutput' | 'stream'>): { readonly thinking: Thinking | undefined, readonly structuredOutput: StructuredOutput, readonly stream: false | 'bare' | undefined } {
  return {
    stream: adapts?.stream === true
      ? request.stream
      : undefined,
    thinking: settings.thinking ?? (adapts?.thinking === undefined
      ? undefined
      : request.thinking),
    structuredOutput: adapts?.prompt === true && request.structuredOutput === 'prompt'
      ? 'prompt'
      : settings.structuredOutput,
  }
}

/**
 * Check an adapter's options, then build what it sends with every request: the URL of `path` with the
 * query, the headers, the values to redact and a copy of `extraBody`. Nothing is built from options
 * that fail a check.
 *
 * @throws ConfigError with the problems of `httpOptionIssues`, then `adapterIssues`, before any request
 */
export function prepareHttp(options: HttpProviderOptions, rules: AdapterRules, path: string, adapterIssues: readonly ConfigIssue[] = []): PreparedHttp {
  const issues = [
    ...httpOptionIssues(options, rules),
    ...adapterIssues,
  ]
  if (issues.length > 0) throw new ConfigError(issues)
  const { baseUrl, apiKey, headers, query, extraBody } = options
  return {
    url: endpointUrl(baseUrl, path, query),
    headers: requestHeaders(rules.auth, apiKey, headers),
    redact: redactionsOf(baseUrl, apiKey, headers),
    extraBody: extraBody === undefined
      ? undefined
      : structuredClone(extraBody),
  }
}

/** The headers a provider sends besides the content type: its own, then its key as `auth` says. Names are lower-cased. */
export function requestHeaders(auth: Auth, apiKey: string | undefined, headers: Readonly<Record<string, string>> = {}): Record<string, string> {
  const result: Record<string, string> = Object.fromEntries(Object.entries(headers).map(([name, value]) => [
    name.toLowerCase(),
    value,
  ]))
  const name = keyHeaderName(auth)
  if (name !== undefined && apiKey) {
    result[name] = auth === 'bearer'
      ? `Bearer ${apiKey}`
      : typeof auth === 'object'
        ? `${auth.prefix ?? ''}${apiKey}`
        : apiKey
  }
  return result
}

/** `body` with `extra` deep-merged into it: objects merge key by key, anything else, arrays included, replaces. */
export function mergeBody(body: Record<string, unknown>, extra: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> {
  if (extra === undefined) return body
  const merged: Record<string, unknown> = { ...body }
  for (const [key, value] of Object.entries(extra)) {
    const current = merged[key]
    merged[key] = isRecord(current) && isRecord(value)
      ? mergeBody(current, value)
      : value
  }
  return merged
}

/** Whether `value` is a non-null object that is not an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether `value` is an object that is not an array and whose prototype is `Object.prototype` or none: its entries are its own fields. */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}
