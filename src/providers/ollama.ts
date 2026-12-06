import { issuePath } from '../core/errors.ts'
import type { ConfigIssue } from '../core/errors.ts'
import { DEFAULT_RETRIES } from '../core/ports.ts'
import type { CompletionRequest, CompletionResponse, Provider, StreamSignal } from '../core/ports.ts'
import { postStream, replyOf, snippet } from './http.ts'
import type { PostStreamOptions } from './http.ts'
import { shapeMessages } from './messages.ts'
import { adaptsOf, attemptFacts, bodyKeyForm, choiceIssues, discoverFacts, isRecord, mergeBody, prepareHttp, requestSettings, spellingIssues, streamFacts, thinkingIssues, tokenCountIssues } from './options.ts'
import type { AdapterRules, Auth, HttpProviderOptions, StructuredOutput, Thinking, ThinkingControl } from './options.ts'
import { MAX_MODEL_TEXT, readAnswer, replyFailure, STREAMED_REASONING, tokenUsage } from './reply.ts'
import { checkFits, requestBudget, roomTokens, statedReply, worstCaseTokens } from './size.ts'
import type { ContextBudget } from './size.ts'
import { answerTooLong, malformedStream, MAX_ANSWER_CHARS, objectField, objectValue, streamedTokens, streamEnded, textField } from './stream.ts'
import type { StreamItem } from './stream.ts'

/** The options of an Ollama provider: the ones every HTTP adapter takes, and no other. */
export type OllamaOptions = HttpProviderOptions

/**
 * The protocol's rules. The tool fields: `tools`, its only one, and `_debug_render_only`, which answers
 * 200 with the rendered template instead of a reply.
 */
const RULES: Omit<AdapterRules, 'auth'> = {
  reservedBodyKeys: [
    'model',
    'messages',
    'stream',
    'truncate',
    'shift',
  ],
  toolBodyKeys: ['tools', '_debug_render_only'],
  replyLimitPaths: [
    ['options', 'num_predict'],
  ],
  fixedHeaders: [],
  structuredOutputs: ['prompt', 'json', 'schema'],
}
/** `think`, which `low` sends as the level `"low"`, a model without named levels reading it as its default, and `off` as `false`, the lowest level of a model that cannot turn thinking off. */
const THINKING: ThinkingControl = {
  path: ['think'],
}
/** The body field that sets the structured-output mode, which a 400 may name: a word an unrelated body may hold, which costs one probe. */
const FORMAT_FIELDS = ['format']
/** The one spelling of the options key that the adapter merges its own into. */
const OPTIONS = 'options'
/** The one server this adapter reads the window of: a self-hosted Ollama, never its cloud. */
const SERVERS = ['ollama']
/** The words a 400 may name when the server refuses streaming: the one body field this adapter sends for it. */
const STREAM_WORDS: NonNullable<PostStreamOptions['streamWords']> = [
  { word: 'stream', refused: 'stream' },
]
/** The done reasons of a finished reply: `length` is one cut off by the token limit, or by a context that filled. */
const DONE: ReadonlySet<unknown> = new Set(['stop', 'length'])

/**
 * The problems of an `extraBody` options that would undo `contextTokens`: a `num_ctx` key, which it sets, a
 * value that is no object, which would replace the options the adapter sends and drop `num_ctx` with them,
 * and a spelling of `options` other than the one the adapter merges, which would send a second key. The server
 * reads a key in any letter case, so the options object and `num_ctx` are matched as it reads them.
 */
function numCtxIssues(id: string, extraBody: unknown): ConfigIssue[] {
  if (!isRecord(extraBody)) return []
  return Object.entries(extraBody).flatMap(([key, value]): ConfigIssue[] => {
    if (bodyKeyForm(key) !== OPTIONS) return []
    if (!isRecord(value)) {
      return [
        { path: `${id}.${issuePath(['extraBody', key])}`, message: 'must be an object' },
      ]
    }
    const numCtx = Object.keys(value)
      .filter(name => bodyKeyForm(name) === 'numctx')
      .map(name => ({ path: `${id}.${issuePath(['extraBody', key, name])}`, message: 'is set from contextTokens: set contextTokens instead' }))
    return [
      ...spellingIssues(id, key, OPTIONS),
      ...numCtx,
    ]
  })
}

function think(thinking: Thinking | undefined): string | false | undefined {
  return thinking === 'off'
    ? false
    : thinking
}

function format(mode: StructuredOutput, output: CompletionRequest['output']): unknown {
  if (mode === 'json') return 'json'
  if (mode === 'schema') return output.schema
  return undefined
}

/**
 * Turn an `/api/chat` reply into text, or a `ProviderError`. Every property is read defensively: the
 * reply is untrusted. A server error comes first: a local server answers one with an error status, but
 * the reply of a remote model could carry one in a 200. The counts are read once, after the body check,
 * and every failure from then on carries them, since the server generated those tokens. What the reply lacked,
 * once it is done, is `readAnswer`'s: `length` or `eval_count` at `num_predict`, a window the server ended
 * (`length` with the input and output at `num_ctx`), only `message.thinking`, or nothing.
 */
function readReply(reply: unknown, { id, model, budget }: Pick<OllamaOptions, 'id' | 'model'> & { readonly budget: ContextBudget }, redact: readonly string[]): CompletionResponse {
  if (!isRecord(reply)) throw replyFailure(id)('invalid-response', 'reply is not a JSON object')

  const usage = tokenUsage(reply, ['prompt_eval_count'], ['eval_count'])
  const fail = replyFailure(id, usage)
  if (typeof reply.error === 'string') throw fail('invalid-response', `server error: ${snippet(reply.error, MAX_MODEL_TEXT, redact)}`)

  if (reply.done !== true || !DONE.has(reply.done_reason)) throw fail('invalid-response', 'reply has not finished')

  const message = isRecord(reply.message)
    ? reply.message
    : {}
  const { text, reasoning } = readAnswer(id, {
    text: typeof message.content === 'string'
      ? message.content
      : undefined,
    flaggedCutOff: reply.done_reason === 'length',
    windowEnded: false,
    reasoned: typeof message.thinking === 'string' && message.thinking.trim() !== '',
    limit: budget.replyTokens,
    window: budget.contextTokens,
    ...budget.loaded === true
      ? { loaded: true as const }
      : {},
    windowByCount: true,
    usage,
  })

  return {
    text,
    reasoning,
    model: typeof reply.model === 'string' && reply.model !== ''
      ? reply.model
      : model,
    usage,
  }
}

/** A count of tokens as the server writes one, or nothing. */
function countOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : undefined
}

/**
 * The whole reply an `/api/chat` stream amounts to, in the shape `readReply` reads, so every check of a whole reply runs
 * on it unchanged: the `model` of the first line that names one; `message.content` joined from every line's; the
 * thinking as the one word `STREAMED_REASONING` in `message.thinking` when any showed, its text never kept; and `done`,
 * `done_reason`, `prompt_eval_count` and `eval_count` from the done line. A line's `error` ends the read at once as the
 * reply's own `error`, which `readReply` reads as a whole reply's is.
 *
 * The stream is complete at the line that holds `done: true`: the read ends there, with the body cancelled. A body that
 * ends without it is a broken stream, the `network` failure `streamEnded` names, never an answer. One rule holds for every
 * field: an unknown field, and an absent one, are tolerated, and a line whose `message`, `content`, `thinking`, `model` or
 * `error` is present with the wrong type, or that is no object, ends the read as an `invalid-response` that is never
 * retried, with the body cancelled, so a dropped field never lets a partial answer be read as a whole one. A text that
 * passes 1 000 000 characters ends it the same way. Each line reports a `data` signal: the larger of the done line's
 * own output count and a quarter of the characters streamed so far, and whether an answer or reasoning has shown text. A
 * blank line is a keep-alive, which `postStream` reports.
 */
export async function assembleOllama(items: AsyncIterable<StreamItem>, providerId: string, onProgress?: (signal: StreamSignal) => void): Promise<Record<string, unknown>> {
  let model: string | undefined
  let content = ''
  let reasoned = false
  let answerChars = 0
  let reasoningChars = 0
  let counted = 0
  let error: string | undefined
  let last: Record<string, unknown> = {}

  const assembled = (done: boolean): Record<string, unknown> => ({
    ...model === undefined
      ? {}
      : { model },
    ...error === undefined
      ? {}
      : { error },
    message: {
      role: 'assistant',
      content,
      ...reasoned
        ? { thinking: STREAMED_REASONING }
        : {},
    },
    done,
    done_reason: last.done_reason,
    prompt_eval_count: last.prompt_eval_count,
    eval_count: last.eval_count,
  })

  for await (const item of items) {
    if (item.kind !== 'event') continue
    const line = objectValue(providerId, item.value, 'line')
    const named = textField(providerId, line.model, 'model')
    if (model === undefined && named !== undefined && named !== '') model = named
    if (line.error !== undefined && line.error !== null) {
      if (typeof line.error !== 'string') throw malformedStream(providerId, 'error', 'text')
      error = line.error
    }
    const message = objectField(providerId, line.message, 'message')
    const text = textField(providerId, message?.content, 'content')
    const thinking = textField(providerId, message?.thinking, 'thinking')
    if (text !== undefined) {
      content += text
      answerChars += text.length
      if (answerChars > MAX_ANSWER_CHARS) throw answerTooLong(providerId)
    }
    if (thinking !== undefined) {
      reasoningChars += thinking.length
      if (thinking.trim() !== '') reasoned = true
    }
    const done = line.done === true
    if (done) {
      last = line
      counted = countOf(line.eval_count) ?? counted
    }
    onProgress?.({
      kind: 'data',
      outputTokens: streamedTokens(counted, answerChars + reasoningChars),
      answer: answerChars > 0,
      reasoning: reasoningChars > 0,
    })
    // An error ends the read at once: it is the reply, and nothing after it changes it.
    if (error !== undefined || done) return assembled(done)
  }
  throw streamEnded(providerId)
}

/**
 * A provider for Ollama's native chat API, `/api/chat`, on a local server or Ollama's cloud. The key, when
 * there is one, travels only in the header `auth` names, `Authorization: Bearer` by default (invariant
 * I1); a local server needs none. `truncate: false` makes a prompt past the model's context a 400, instead
 * of its oldest messages dropped in silence, and `shift: false` makes a reply that fills the context
 * stop as a truncation, instead of part of the prompt dropped so the reply can go on (Ollama 0.12.6 or
 * later; an older server ignores both fields). It sends the window its guard counts with as `options.num_ctx`, so the
 * server loads that context: `contextTokens`, or the lower window a request carries (`requestBudget`), which a request
 * lowers and never raises. When the options name `server: ollama`, which the builder gives a self-hosted Ollama, and
 * `loadedWindow` is not `off`, it states `discover`, the read of that server's own API. It refuses, before any request, a request that may not
 * fit it. It sends the reply's limit, the request's reply budget at most `maxTokens`, else `maxTokens`, else
 * 16000 (`replyBudgetOf`), as `options.num_predict`, so the server bounds a reply's length. It states its worst
 * case from the count its size guard keeps: the text it sends, the template reserve and that budget, and the
 * room its guard leaves from the same count: `contextTokens` less those three. It also states its window, its
 * `maxTokens` when set, and its thinking: the option's level, else `default`, which it sends as `think`, `"low"` or `false`.
 * Unless the options set `thinking`, or `extraBody` sets `think`, it states that the core may lower thinking, to `off`,
 * and honours the request's `thinking`; unless the options set `structuredOutput`, or `extraBody` sets `format`, it
 * states that the core may move it from `json` to `prompt`, and honours the request's `structuredOutput`. A 400 or
 * 422 that names `format`, sent in `json` or `schema` mode, is marked `refused` for the structured output.
 *
 * It streams every reply, a whole request's too, through `postStream`: `stream: true`, NDJSON, which `assembleOllama`
 * reads into the whole reply `readReply` checks, complete at the done line. It states `streams` unless the option `stream`
 * is `false`, and that it may step down, `adapts.stream`, when the option is unset: the request's `stream` `false`, and the
 * option `false`, send `stream: false`, which the server needs to answer whole. A 400 or 422 that names `stream` is
 * marked `refused` as `stream`. A server that answers a streamed request whole gives a reply marked `whole`.
 *
 * @throws ConfigError with every problem of the options, before any request
 */
export function ollama(options: OllamaOptions): Provider {
  const { id, model, auth = 'bearer' as Auth, temperature = 0, maxTokens, contextTokens, systemPrompt = 'native', structuredOutput = 'json', thinking, retries = DEFAULT_RETRIES, server, stream: streamOption } = options
  const { url, headers, redact, extraBody } = prepareHttp(options, { ...RULES, auth }, '/api/chat', [
    ...numCtxIssues(id, options.extraBody),
    ...choiceIssues(id, 'server', server, SERVERS),
    ...tokenCountIssues(id, options.tokenCount, 'the ollama protocol has no token count: set bytes, or remove it'),
    ...thinkingIssues(id, thinking, options.extraBody, THINKING),
  ])
  const budgetOf = (request: CompletionRequest): ContextBudget => requestBudget(contextTokens, maxTokens, request)
  const adapting = adaptsOf(options, {
    level: 'off',
    control: THINKING,
    format: [FORMAT_FIELDS],
    streams: true,
  })

  return {
    id,
    model,
    ...attemptFacts(options),
    retries,
    ...streamFacts(streamOption),
    ...statedReply(contextTokens, maxTokens, thinking),
    ...adapting,
    ...discoverFacts(server, options, { headers, redact }),
    worstCase: request => worstCaseTokens(shapeMessages(request, systemPrompt), request.output, budgetOf(request)),
    room: request => roomTokens(shapeMessages(request, systemPrompt), request.output, budgetOf(request)),
    async complete(request) {
      const { system, messages } = shapeMessages(request, systemPrompt)
      const budget = budgetOf(request)
      checkFits(id, { system, messages }, request.output, budget)
      const settings = requestSettings({ thinking, structuredOutput }, adapting.adapts, request)
      const streams = streamOption !== false && settings.stream !== false
      // JSON.stringify drops the undefined fields: no format for `prompt`, no temperature for null. A whole reply is asked for with `stream: false`, since the server streams by default.
      const sentReply = await postStream({
        providerId: id,
        url,
        headers,
        body: mergeBody({
          model,
          messages: system === undefined
            ? messages
            : [
                { role: 'system', content: system },
                ...messages,
              ],
          stream: streams,
          truncate: false,
          shift: false,
          options: { temperature: temperature ?? undefined, num_predict: budget.replyTokens, num_ctx: budget.contextTokens },
          format: format(settings.structuredOutput, request.output),
          think: think(settings.thinking),
        }, extraBody),
        signal: request.signal,
        redact,
        format: 'ndjson',
        onProgress: request.onProgress,
        ...streams
          ? { streamWords: STREAM_WORDS }
          : {},
        ...settings.structuredOutput === 'prompt'
          ? {}
          : { formatFields: FORMAT_FIELDS },
      })
      return replyOf(sentReply, streams, items => assembleOllama(items, id, request.onProgress), reply => readReply(reply, { id, model, budget }, redact))
    },
  }
}
