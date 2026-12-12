/**
 * The words of `quorum check`: the lines of one provider's check, rendered from its record and from nothing else, so a live view
 * can render them from the record the check ends with. Each line is the provider's id, code words and numbers, and passes
 * `inertLine` whole; none holds a word of a reply, an error or a server, since the record holds none. Every duration is
 * `durationText`'s.
 */

import { CHECK_CAP_TOKENS, CHECK_LIMIT_TOKENS } from '../../core/check.ts'
import type { ProviderCheck } from '../../core/check.ts'
import { durationText } from '../../core/duration.ts'
import { inertLine } from '../../core/sanitize.ts'
import { OLLAMA_OPENAI_WORDS } from '../../core/servers.ts'
import { kindWords, loadedWindowHead, trainedContextHead, unreadFailureWords } from './lines.ts'
import type { Line } from './lines.ts'

/** The line of the first request: whether the server was reached, and what to look at when it was not. */
function reachedLine(id: string, { reached }: ProviderCheck): string {
  const failure = reached.failure === undefined
    ? ''
    : ` (${kindWords(reached.failure)})`
  switch (reached.outcome) {
    case 'answered':
      return `${id}: reached, its key accepted`
    case 'unsent':
      return `${id}: not checked: its first request's worst case is over the check's cap of ${CHECK_CAP_TOKENS} tokens`
    case 'unreachable':
      return `${id}: not reached${failure}: check baseUrl, and that the server runs`
    case 'key-refused':
      return `${id}: its key was refused${failure}: check apiKey or its variable`
    case 'failed':
      return reached.failure?.kind === 'timeout'
        ? `${id}: failed${failure}: check that the server runs, or raise timeoutMs`
        : `${id}: failed${failure}: check model and baseUrl`
  }
}

/** The line of the structured output: in a mode quorum may move, JSON mode and prompt mode; in one it never moves, the provider's own. */
function jsonLine(id: string, { json, mode, failed }: ProviderCheck): string | undefined {
  switch (json) {
    case 'works':
      return mode === 'json'
        ? `${id}: JSON mode works`
        : `${id}: its structured output works`
    case 'prompt-works':
      return `${id}: JSON mode failed, prompt mode works: set structuredOutput: prompt`
    case 'fails':
      if (mode === 'own') return `${id}: its structured output failed: no JSON object came back`
      return failed?.request === 'prompt'
        ? `${id}: JSON mode failed, and the prompt mode request failed (${kindWords(failed.failure)})`
        : `${id}: JSON mode failed, and prompt mode did too`
    case undefined:
      return undefined
  }
}

function answerLine(id: string, { answer, lowered, failed }: ProviderCheck): string | undefined {
  switch (answer) {
    case 'reply':
      return `${id}: answers in its reply`
    case 'reply-with-thinking-lowered':
      return `${id}: answers only in its reasoning, and in its reply with thinking lowered to ${lowered ?? 'off'}: set thinking: ${lowered ?? 'off'}`
    case 'reasoning-only':
      return failed?.request === 'thinking'
        ? `${id}: answers only in its reasoning, and the request with thinking lowered failed (${kindWords(failed.failure)})`
        : `${id}: answers only in its reasoning`
    case undefined:
      return undefined
  }
}

function limitLine(id: string, { limit }: ProviderCheck): string | undefined {
  if (limit === undefined) return undefined
  switch (limit.outcome) {
    case 'honoured':
      return `${id}: the reply limit is honoured`
    case 'ignored':
      return limit.outputTokens === undefined
        ? `${id}: the reply limit is ignored: a reply past the limit of ${CHECK_LIMIT_TOKENS} tokens came back`
        : `${id}: the reply limit is ignored: ${limit.outputTokens} tokens came back for a limit of ${CHECK_LIMIT_TOKENS}`
    case 'misreported':
      return `${id}: the reply limit is reported wrongly: the reply was cut with no cut-off reported`
    case 'unknown':
      return limit.failure === undefined
        ? `${id}: the reply limit could not be checked`
        : `${id}: the reply limit could not be checked: its request failed (${kindWords(limit.failure)})`
  }
}

/** The line of a model's trained context, which an Ollama server loads as the `num_ctx` of each request: the head is the review's own, the tails are the check's. */
function trainedLine(id: string, trained: number, stated: number | undefined): string {
  if (stated === undefined) return `${id}: the model's trained context is ${trained} tokens`
  return trained < stated
    ? `${trainedContextHead(id, trained, stated)}: set contextTokens: ${trained}`
    : `${id}: the model's trained context is ${trained} tokens, and contextTokens ${stated} fits it, sent as num_ctx`
}

/** The line of what the server said of its window: the head and the failure words are the review's own, the tail is the check's. */
function windowLine(id: string, { window }: ProviderCheck): string | undefined {
  const { stated, discovery } = window
  if (discovery === undefined) return undefined
  if (discovery.kind === 'refused') return `${id}: ${OLLAMA_OPENAI_WORDS}`
  if (discovery.kind === 'unread') {
    if (discovery.failure === 'not-loaded') {
      return `${id}: the model is not loaded on the server, so its window could not be read: load it${stated === undefined
        ? ''
        : ` with a window of at least ${stated} tokens`}`
    }
    return `${id}: the server's loaded window could not be read (${unreadFailureWords(discovery.failure, discovery.status)}): set loadedWindow: off to skip the read`
  }
  const { window: loaded } = discovery
  // A read that names no window names nothing to fix: for a provider with no preset it is only the check for an Ollama server.
  if (loaded === undefined) return undefined
  if (discovery.trained === true) return trainedLine(id, loaded, stated)
  if (stated === undefined) return `${id}: the server loaded a window of ${loaded} tokens`
  return loaded < stated
    ? `${loadedWindowHead(id, loaded, stated)}: set contextTokens: ${loaded}`
    : `${id}: the server loaded a window of ${loaded} tokens, and contextTokens ${stated} fits it`
}

function slotsLine(id: string, { window }: ProviderCheck): string | undefined {
  const { discovery } = window
  return discovery?.kind === 'read' && discovery.slots !== undefined
    ? `${id}: the server serves ${discovery.slots} calls at once`
    : undefined
}

function countLine(id: string, { count }: ProviderCheck): string | undefined {
  if (count === undefined) return undefined
  if ('failure' in count) return `${id}: the server's count failed (${kindWords(count.failure)}): set tokenCount: bytes, or update the server`
  return count.tokens <= count.bound
    ? `${id}: the server counts ${count.tokens} tokens for a request the byte bound puts at ${count.bound} or less`
    : `${id}: the server counted ${count.tokens} tokens, more than the byte bound's ${count.bound}`
}

/** The line of a check the cap stopped after its first request; a check the cap stopped before it says so in its first line instead. */
function capLine(id: string, { capped, reached }: ProviderCheck): string | undefined {
  return capped && reached.outcome !== 'unsent'
    ? `${id}: stopped at the check's cap of ${CHECK_CAP_TOKENS} tokens`
    : undefined
}

/**
 * The lines of one provider's check, each only when its request ran, in the order the requests settle them: the server reached, the
 * JSON mode, where the answer sat, the reply limit, the window, the slots, the count, the cap, and the verdict with how long the
 * check took. The verdict is the one line with a glyph, `answered` or `failed`, where the view writes glyphs.
 */
export function checkLines(check: ProviderCheck): Line[] {
  const id = check.provider.id
  const lines: Line[] = [
    reachedLine(id, check),
    jsonLine(id, check),
    answerLine(id, check),
    limitLine(id, check),
    windowLine(id, check),
    slotsLine(id, check),
    countLine(id, check),
    capLine(id, check),
  ].filter(text => text !== undefined).map(text => ({
    text: inertLine(text),
  }))
  const time = durationText(check.durationMs)
  return [
    ...lines,
    check.passed
      ? {
          glyph: 'answered',
          text: inertLine(`${id}: passed (${time})`),
        }
      : {
          glyph: 'failed',
          text: inertLine(`${id}: did not pass (${time})`),
        },
  ]
}
