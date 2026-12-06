import { ProviderError } from '../core/errors.ts'
import type { ChatMessage, CompletionRequest } from '../core/ports.ts'
import { DEFAULT_REPLY_TOKENS, replyLimit, TEMPLATE_TOKENS, tokenBound } from '../core/tokens.ts'

export { DEFAULT_REPLY_TOKENS, TEMPLATE_TOKENS, utf8Length } from '../core/tokens.ts'

/** What a request's text is counted from: the system text, when it stays apart, and the conversation an adapter sends. */
export interface Shaped {
  readonly system?: string | undefined
  readonly messages: readonly ChatMessage[]
}

/** The model's context window, the tokens a reply may take of it, and the tokens kept for what is added around the messages. */
export interface ContextBudget {
  readonly contextTokens: number
  readonly replyTokens: number
  /** The reserve for what the server or CLI adds around the messages; `TEMPLATE_TOKENS` when absent. */
  readonly templateTokens?: number
  /** Set when `contextTokens` is the window the server loaded, which a request lowered below the adapter's own: the guard's refusal names it so. */
  readonly loaded?: true
}

/**
 * The budget a request is checked against: the context size, the reply budget `replyTokens` (see
 * `replyBudgetOf`), and the template reserve, which an adapter whose server adds more context than a chat
 * template raises.
 */
export function contextBudget(contextTokens: number, replyTokens: number, templateTokens = TEMPLATE_TOKENS): ContextBudget {
  return { contextTokens, replyTokens, templateTokens }
}

/**
 * The window an adapter counts a request against: the request's `window` when it is a whole number from 1 to less than
 * `contextTokens`, else `contextTokens`. A request lowers an adapter's window and never raises it, and a value that is
 * no whole number of tokens (0, a fraction, text) is ignored.
 */
export function windowOf(contextTokens: number, window: unknown): number {
  return typeof window === 'number' && Number.isSafeInteger(window) && window >= 1 && window < contextTokens
    ? window
    : contextTokens
}

/**
 * The budget of `request` for an HTTP adapter: its reply budget (`replyBudgetOf`) against the lesser of
 * `contextTokens` and the window the request carries (`windowOf`), with `loaded` set when the request lowered it.
 */
export function requestBudget(contextTokens: number, maxTokens: number | undefined, request: CompletionRequest): ContextBudget {
  const window = windowOf(contextTokens, request.window)
  return {
    ...contextBudget(window, replyBudgetOf(request, maxTokens)),
    ...window < contextTokens
      ? { loaded: true as const }
      : {},
  }
}

/**
 * The tokens a reply of `request` may take, which the size guard keeps, the room and the worst case count, and
 * the adapter sends as the server's limit: the request's `replyTokens` when it is a whole number of at least 1,
 * at most `maxTokens` when the options set one, the owner's ceiling; else `maxTokens`; else
 * `DEFAULT_REPLY_TOKENS`.
 */
export function replyBudgetOf(request: Pick<CompletionRequest, 'replyTokens'>, maxTokens: number | undefined): number {
  return replyLimit(request, maxTokens) ?? DEFAULT_REPLY_TOKENS
}

/**
 * What an HTTP adapter states of itself to the core, which sizes a request's reply from it: its window, its
 * `maxTokens` when the options set one, and its thinking: the option's level, else `default`, the server's own,
 * which is also what a provider whose `extraBody` sets the control states, since quorum cannot read that level.
 */
export function statedReply(contextTokens: number, maxTokens: number | undefined, thinking: 'low' | 'off' | undefined = undefined): { readonly window: number, readonly maxTokens?: number, readonly thinking: 'default' | 'low' | 'off' } {
  return {
    window: contextTokens,
    ...maxTokens === undefined
      ? {}
      : { maxTokens },
    thinking: thinking ?? 'default',
  }
}

/**
 * A bound of the tokens in the text of a request: one per UTF-8 byte of the system text, of every message,
 * and of the reply schema's JSON, each counted at the sum of its code points' longest forms. One token per
 * byte bounds a byte-level BPE or a byte-fallback SentencePiece tokenizer, since every byte is in its base
 * vocabulary and a merge only joins bytes. The longest forms cover one that normalizes first with NFC,
 * NFKC, NFD or NFKD: Qwen 2.5's NFC normalizer turns 300 bytes of U+0F81 into 500 tokens, which is why
 * the count is not the raw bytes. One that folds case is not covered; no chat model's tokenizer is known
 * to. The price is that accented letters count one more byte per accent and Hangul syllables up to three
 * times their size. The schema counts once more than the body carries it, since a server may add it to the
 * prompt. The core counts a request's text with the same bound (`requestTokens`), so the worst case an adapter
 * states and the core's own count never drift.
 */
export function textTokens(shaped: Shaped, output: CompletionRequest['output']): number {
  const texts = [
    shaped.system ?? '',
    ...shaped.messages.map(message => message.content),
    JSON.stringify(output.schema),
  ]
  return texts.reduce((sum, text) => sum + tokenBound(text), 0)
}

/**
 * The most tokens, input and output, that one attempt of a request may spend as the provider is billed for
 * it, from what the guard counts: each of `turns` model turns sends the text and the template reserve, and
 * the reply of every turn but the last is the input of the next, so the replies count `2 * turns - 1` times.
 * One turn is the text, the template reserve and the reply budget, which `checkFits` keeps within the context.
 */
export function worstCaseTokens(shaped: Shaped, output: CompletionRequest['output'], budget: ContextBudget, turns = 1): number {
  const template = budget.templateTokens ?? TEMPLATE_TOKENS
  return turns * (textTokens(shaped, output) + template) + (2 * turns - 1) * budget.replyTokens
}

/** What a request needs of its context: the tokens of its text, the template reserve, the reply budget, and their sum. */
export interface Need {
  readonly text: number
  readonly template: number
  readonly reply: number
  readonly need: number
}

/** What a request needs of its context, by the byte bound: `textTokens`, the budget's template reserve (`TEMPLATE_TOKENS` unless it names one) and its reply budget. */
export function needOf(shaped: Shaped, output: CompletionRequest['output'], budget: ContextBudget): Need {
  const text = textTokens(shaped, output)
  const template = budget.templateTokens ?? TEMPLATE_TOKENS
  return {
    text,
    template,
    reply: budget.replyTokens,
    need: text + template + budget.replyTokens,
  }
}

/**
 * How many more tokens of text a request could hold and still fit the model's context, from what the guard
 * counts: the context less the text, the budget's template reserve (`TEMPLATE_TOKENS` unless it names one)
 * and the reply budget. It is negative exactly when the request does not fit, and `checkFits` reads the same
 * count, so the guard and the room an adapter states never drift: a request at a room of 0 is sent, one at -1
 * is refused.
 */
export function roomTokens(shaped: Shaped, output: CompletionRequest['output'], budget: ContextBudget): number {
  return budget.contextTokens - needOf(shaped, output, budget).need
}

/** What a refusal names the window as: `contextTokens`, or the window the server loaded where a request lowered it. */
function windowWords(budget: ContextBudget): string {
  return budget.loaded === true
    ? 'the server\'s loaded window'
    : 'contextTokens'
}

/**
 * The refusal of a request that does not fit its window: a `too-large` `ProviderError`, which is not retryable, whose message holds
 * the provider id and numbers, never the text. By the byte bound, `need.text` is the bound of its text; with `counted`, it is the
 * server's count, which the message says; a count that failed adds the words of its `failure` (a code word and a status, never the
 * server's text) to the byte bound's refusal.
 */
export function tooLargeError(providerId: string, need: Need, budget: ContextBudget, extra: { readonly counted?: true, readonly failure?: string } = {}): ProviderError {
  const { text, template, reply } = need
  const by = extra.counted === true
    ? ' by the server\'s count'
    : ''
  const textWords = extra.counted === true
    ? 'for its text'
    : 'for its text at one token per byte'
  const failed = extra.failure === undefined
    ? ''
    : `; the server's count failed (${extra.failure})`
  return new ProviderError({
    providerId,
    kind: 'too-large',
    message: `may need ${need.need} tokens${by}, more than ${windowWords(budget)} (${budget.contextTokens}): ${text} ${textWords}, ${template} for the chat template and ${reply} for the reply${failed}`,
  })
}

/**
 * Refuse, before it is sent, a request that may not fit the model's context: some endpoints cut an oversized
 * prompt in silence and answer 200, which would leave a review of text the model never read. The request
 * fits only when its text, the budget's template reserve (`TEMPLATE_TOKENS` unless it names one) and the
 * reply budget together stay within `contextTokens`, which is when its room is not negative.
 * The message holds the provider id and numbers, never the text.
 *
 * @throws ProviderError of kind `too-large`, which is not retryable
 */
export function checkFits(providerId: string, shaped: Shaped, output: CompletionRequest['output'], budget: ContextBudget): void {
  const need = needOf(shaped, output, budget)
  if (need.need > budget.contextTokens) throw tooLargeError(providerId, need, budget)
}
