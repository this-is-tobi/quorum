/** Test helpers for code that calls `fetch`. A body is read once, so build a fresh reply for every call. */

import { vi } from 'vitest'
import { chatResponse } from './fixtures/ollama.ts'

/** A reply holding `body` as JSON, as a server sends it. */
export function jsonReply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/** A stub put in place of the global `fetch`, answering every call with `body` as JSON. */
export function stubFetch(body: unknown, status = 200): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn().mockImplementation(async () => jsonReply(body, status))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** An OpenAI-compatible chat completion holding `content`. */
export function chatReply(content: string): Response {
  return jsonReply({
    choices: [
      {
        message: { content },
      },
    ],
  })
}

/** An Ollama native chat completion (`/api/chat`) holding `content`. */
export function ollamaReply(content: string): Response {
  return jsonReply({
    ...chatResponse,
    message: { role: 'assistant', content },
  })
}

/** The window a stubbed Ollama server reports for any model: far above every `contextTokens` a spec states, so a review counts the stated window. */
const STUBBED_LOADED_WINDOW = 10_000_000

/** The reply to a read of a server's own numbers that a review makes before its first request, or undefined for any other call: Ollama's show reports a large window, and its version is not found. */
function serverRead(url: unknown, init: unknown): Response | undefined {
  const target = typeof url === 'string' || url instanceof URL
    ? new URL(url)
    : undefined
  if (target === undefined) return undefined
  const method = typeof init === 'object' && init !== null && 'method' in init
    ? init.method
    : undefined
  if (method === 'POST' && target.pathname.endsWith('/api/show')) {
    return jsonReply({
      model_info: { 'general.architecture': 'llama', 'llama.context_length': STUBBED_LOADED_WINDOW },
    })
  }
  if (method === 'GET' && target.pathname.endsWith('/api/version')) return jsonReply({ error: 'not found' }, 404)
  return undefined
}

/**
 * Puts `queue` in place of the global `fetch` for every call but the reads a review makes at its start (`serverRead`), which are answered at
 * once and never reach `queue`: so a spec's queue holds the requests of the review alone, whatever provider the zero-config default reads.
 */
export function stubFetchWithReads(queue: ReturnType<typeof vi.fn>): ReturnType<typeof vi.fn> {
  vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: unknown) => serverRead(url, init) ?? (queue as (...args: unknown[]) => unknown)(url, init)))
  return queue
}

/**
 * A stub put in place of the global `fetch`, answering call `i` of the review with `reply(contents[i])`. A call past
 * `contents` gets what the caller chains: `.mockRejectedValue(...)` or `.mockImplementation(...)`.
 */
export function stubReplies(reply: (content: string) => Response, ...contents: string[]): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn()
  for (const content of contents) fetchMock.mockImplementationOnce(async () => reply(content))
  return stubFetchWithReads(fetchMock)
}

/** `stubReplies` with `chatReply`: call `i` is answered with an OpenAI-compatible completion holding `contents[i]`. */
export function stubChat(...contents: string[]): ReturnType<typeof vi.fn> {
  return stubReplies(chatReply, ...contents)
}

/** `stubReplies` with `ollamaReply`: call `i` is answered with a native Ollama completion holding `contents[i]`. */
export function stubOllamaChat(...contents: string[]): ReturnType<typeof vi.fn> {
  return stubReplies(ollamaReply, ...contents)
}

/** A stub put in place of the global `fetch`, answering each call with the next of `responses`. */
export function stubResponses(...responses: Response[]): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn()
  for (const response of responses) fetchMock.mockImplementationOnce(async () => response)
  return stubFetchWithReads(fetchMock)
}

/** What one call of a fetch stub sent, the first by default: the URL, the headers and the parsed body. */
export function sent(fetchMock: ReturnType<typeof vi.fn>, call = 0): { url: string, headers: Record<string, string>, body: Record<string, unknown> } {
  const [url, init] = fetchMock.mock.calls[call]
  return {
    url,
    headers: init.headers,
    body: JSON.parse(init.body),
  }
}

/** A reply holding `text` as it is, with `headers` when it has some. */
export function textReply(text: string, status: number, headers: Record<string, string> = {}): Response {
  return new Response(text, { status, headers })
}

/** A reply whose body is `chunk` repeated `count` times, each made only when it is read, and how many were read. */
export function streamedReply(chunk: string, count: number, status = 200): { response: Response, pulled: () => number } {
  const bytes = new TextEncoder().encode(chunk)
  let pulled = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled === count) {
        controller.close()
        return
      }
      pulled += 1
      controller.enqueue(bytes)
    },
  })
  return {
    response: new Response(body, { status }),
    pulled: () => pulled,
  }
}

/** A reply whose body fails while it is read, as a connection that drops does; `before` runs first. */
export function brokenReply(error: unknown, status = 200, before?: () => void): Response {
  const body = new ReadableStream({
    pull(controller) {
      before?.()
      controller.error(error)
    },
  })
  return new Response(body, { status })
}
