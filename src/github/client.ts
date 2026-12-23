/**
 * The GitHub side of `quorum post`: one request at a time through `send`, the providers' one request path, which follows no
 * redirect and reads a reply under 16 MiB, so the token goes to the API's origin alone (ADR-0013). The client reads lists
 * page by page through `Link`, keeps a second between writes, waits out a rate limit as GitHub asks, tries a failed read
 * again, and never sends a write twice that GitHub may have applied. Every failure is a code word and a status: no text of
 * GitHub's, and no header's, is ever copied into one.
 *
 * It reads no environment and no clock of its own: its time is the `GitHubTime` it is given, and every date it reads, a
 * reply's `Date` and a `retry-after` that is a date, goes through `httpDateMs`, so the reset of a rate limit is measured
 * against GitHub's own clock and a skewed runner waits the right time.
 *
 * @see https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api
 * @see https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
 */

import { z } from 'zod'
import type { Clock } from '../core/clock.ts'
import { ProviderError } from '../core/errors.ts'
import { backoffMs } from '../core/retry.ts'
import { endpointUrl, httpDateMs, httpOrigin, readWhole, retryAfterHint, send } from '../providers/http.ts'
import type { LostOptions } from '../providers/http.ts'

/** The newest version of GitHub's API: its breaking changes touch no field `quorum post` reads. */
export const API_VERSION = '2026-03-10'
/** The most items GitHub's lists give a page. */
export const PER_PAGE = 100
/** The most pages one list is read for: a list that goes on past them stops the post, never ends it short. */
export const MAX_PAGES = 50
/** The least time between the end of one write and the start of the next, which GitHub asks of a client that creates content. */
export const WRITE_GAP_MS = 1_000
/** The longest one request, its reply's body included, may take. */
export const REQUEST_TIMEOUT_MS = 60_000
/** The most waits one request makes for a rate limit. */
export const RATE_LIMIT_WAITS = 4
/** The most times a read, or the update of a comment, is tried again after a server's failure. */
export const SERVER_RETRIES = 3
/** The wait for a rate limit that states none, doubled for each wait after the first. */
export const FIRST_RATE_WAIT_MS = 60_000

/** The most of an error body read, to look for the words of a rate limit in it. */
const ERROR_BODY_BYTES = 64 * 1024
/** The name the request path's failures carry: GitHub's own, and never shown. */
const PROVIDER_ID = 'github'
/** A count a header writes as decimal digits, at most 15 of them. */
const COUNT = /^\d{1,15}$/
/** What GitHub's body says of a rate limit that has no header: matched, and never copied. */
const RATE_LIMIT_WORDS = /rate limit/i
const ERROR_BODY = z.object({
  message: z.string(),
})
/** One entry of a `Link` header: its target, then its parameters up to the next entry. */
const LINK_ENTRY = /<([^>]*)>([^<]*)/g
const LINK_REL = /;\s*rel\s*=\s*(?:"([^"]*)"|([^\s;,]+))/i

/** What a post asks of GitHub, as its failure names it. */
export type PostStep = 'pull request read' | 'issue comments read' | 'review comments read' | 'files read'
  | 'review' | 'review comment' | 'file comment' | 'summary comment'

/**
 * Why a request failed, as a code word: `http` a status that is no success, `network` a connection or a read that was lost,
 * `timeout` a request over its 60 seconds, `deadline` the command's own, `rate-limited` the waits for a limit all used or past
 * the deadline, `unreadable` a reply over 16 MiB or of another shape, `link` a `next` link that is not the API's own, `pages`
 * a list of more than 50 pages.
 */
export type FailureCode = 'http' | 'network' | 'timeout' | 'deadline' | 'rate-limited' | 'unreadable' | 'link' | 'pages'

/** `code` and the `status` that goes with it, when there is one: the words a failure's message and a wait's record say it in. */
function wordsOf(code: FailureCode, status: number | undefined): string {
  return status === undefined
    ? code
    : `${code} ${status}`
}

/**
 * A request that failed, for good. Its message is `<step>: <code>[ <status>]` and nothing else: the status only for an `http`
 * failure and a `rate-limited` one, and never a word of GitHub's.
 */
export class GitHubFailure extends Error {
  readonly step: PostStep
  readonly code: FailureCode
  readonly status: number | undefined

  constructor(step: PostStep, code: FailureCode, status?: number) {
    super(`${step}: ${wordsOf(code, status)}`)
    this.name = 'GitHubFailure'
    this.step = step
    this.code = code
    this.status = status
  }
}

/** Whether a failure leaves open what GitHub did with the request: the server failed, or its answer never came. */
function isUnanswered({ code, status }: GitHubFailure): boolean {
  return code === 'network' || code === 'timeout' || (code === 'http' && status !== undefined && status >= 500)
}

const READS: ReadonlySet<PostStep> = new Set<PostStep>([
  'pull request read',
  'issue comments read',
  'review comments read',
  'files read',
])

/**
 * Whether what a failed write asked may be on the pull request all the same. GitHub answers a review of many comments with a 502
 * and still posts it, the deadline can cut a request GitHub has taken, and a reply nobody can read comes after the write.
 */
export function mayHaveTaken(failure: GitHubFailure): boolean {
  return !READS.has(failure.step) && (isUnanswered(failure) || failure.code === 'deadline' || failure.code === 'unreadable')
}

/** The time the client reads: the clock its deadlines and its pacing are timers and readings of, and the wait it makes on that clock. */
export interface GitHubTime {
  readonly clock: Clock
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>
}

/** A wait the client is about to make, for the caller to say aloud: why, how long, which one of how many, and the failure it follows in words. */
export interface WaitRecord {
  readonly reason: 'rate-limit' | 'retry'
  readonly ms: number
  readonly attempt: number
  readonly of: number
  /** The failure the wait follows, as its message words it (`rate-limited 429`, `http 502`, `network`): never a word of GitHub's. */
  readonly code?: string
}

export interface ClientOptions {
  /** The API's URL: every request goes to its origin alone. */
  readonly apiUrl: string
  /** The token, sent in the `authorization` header and nowhere else. */
  readonly token: string
  /** The `user-agent` header, as it is sent: `quorum/<version>`. */
  readonly userAgent: string
  readonly time: GitHubTime
  /** How long the command may take, in milliseconds on `time.clock`, from the client's making. */
  readonly deadlineMs: number
  /** Ends the command at once: a request or a wait that it ends throws the signal's own reason. */
  readonly signal: AbortSignal
  readonly onWait?: (wait: WaitRecord) => void
}

/**
 * The client's three calls, each given the step it is for, which its failure names, and the shape its reply must have. `path`
 * is the API's path with no query. A reply that does not have the shape is `unreadable`.
 */
export interface GitHubClient {
  /** One `GET`. */
  read: <T>(step: PostStep, path: string, shape: z.ZodType<T>) => Promise<T>
  /** A list, every page of it: `item` is the shape of one entry. */
  readAll: <T>(step: PostStep, path: string, item: z.ZodType<T>) => Promise<T[]>
  /** One `POST` or `PATCH`. */
  write: <T>(step: PostStep, method: 'POST' | 'PATCH', path: string, body: unknown, shape: z.ZodType<T>) => Promise<T>
}

/** What one attempt came to. A rate limit says how long GitHub asked to wait, when it did. */
type Sent
  = | { readonly kind: 'ok', readonly json: unknown, readonly headers: Headers }
    | { readonly kind: 'limited', readonly failure: GitHubFailure, readonly hintMs: number | undefined }
    | { readonly kind: 'failed', readonly failure: GitHubFailure }

function failed(step: PostStep, code: FailureCode, status?: number): Sent {
  return {
    kind: 'failed',
    failure: new GitHubFailure(step, code, status),
  }
}

/**
 * The failure a lost request or read is, or the error itself when it is none of the request path's: an `aborted` one ends the
 * attempt's scope, which says why.
 */
function lostAs(step: PostStep, error: unknown): Sent {
  if (error instanceof ProviderError && error.kind === 'network') return failed(step, 'network')
  if (error instanceof ProviderError && error.kind === 'invalid-response') return failed(step, 'unreadable')
  throw error
}

/** The body of a reply nobody reads, let go, so its connection is free. */
async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch {
    // A body already read, or let go, has nothing left to cancel.
  }
}

/**
 * How long a rate limit asks to wait, in milliseconds, or nothing when it asks none that can be read: `retry-after`, in seconds or
 * as an HTTP date, then, when no request is left in the window, the reset (epoch seconds) measured against the reply's own `Date`.
 * A reply with no readable `Date` has no date to measure against, so a reset and a `retry-after` that is a date are no hint.
 */
function waitHint(headers: Headers): number | undefined {
  const dateMs = httpDateMs(headers.get('date'))
  const asked = retryAfterHint(headers, dateMs ?? Number.NaN)
  if (asked !== undefined) return asked
  const reset = headers.get('x-ratelimit-reset')
  if (dateMs === undefined || headers.get('x-ratelimit-remaining') !== '0' || reset === null || !COUNT.test(reset)) return undefined
  const until = Number(reset) * 1000 - dateMs
  return until > 0
    ? until
    : undefined
}

/** Whether a 403 is a rate limit: it says so in a header, or its body's `message` names one. The body is read under a small cap, matched and never copied. */
async function limitedBody(lost: LostOptions, response: Response): Promise<boolean> {
  if (response.headers.has('retry-after') || response.headers.get('x-ratelimit-remaining') === '0') return true
  try {
    const body = ERROR_BODY.safeParse(await readWhole<unknown>(lost, response, ERROR_BODY_BYTES))
    return body.success && RATE_LIMIT_WORDS.test(body.data.message)
  } catch {
    // A body that is over the cap, no JSON or cut short says nothing: the 403 is a refusal.
    return false
  }
}

/** The target of the `next` link of a `Link` header, when it has one. */
function nextTarget(header: string | null): string | undefined {
  if (header === null) return undefined
  for (const [, target, parameters] of header.matchAll(LINK_ENTRY)) {
    const rel = LINK_REL.exec(parameters!)
    if ((rel?.[1] ?? rel?.[2] ?? '').toLowerCase().split(/\s+/).includes('next')) return target
  }
  return undefined
}

function parsed<T>(step: PostStep, shape: z.ZodType<T>, json: unknown): T {
  const result = shape.safeParse(json)
  if (!result.success) throw new GitHubFailure(step, 'unreadable')
  return result.data
}

/**
 * The GitHub client of one run of `quorum post`. Its requests go one at a time, in the order they are asked, whatever the
 * caller does.
 */
export function gitHubClient(options: ClientOptions): GitHubClient {
  const { apiUrl, time, signal: outer, onWait } = options
  const origin = httpOrigin(apiUrl)
  const startedAt = time.clock.now()
  const headers = {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${options.token}`,
    'x-github-api-version': API_VERSION,
    'user-agent': options.userAgent,
  }
  let lastWriteEnded: number | undefined
  let queue: Promise<unknown> = Promise.resolve()

  const remainingMs = (): number => options.deadlineMs - (time.clock.now() - startedAt)

  /** `run` after every request asked before it has ended, whether it was read or refused. */
  async function serially<T>(run: () => Promise<T>): Promise<T> {
    const result = queue.then(run)
    queue = result.catch(() => {})
    return result
  }

  /**
   * `run` under the command's deadline and the request's own 60 seconds, two timers on the clock that abort the one signal it is
   * given, and under the caller's: whichever ends it, the request and its reply's body are cut. The caller's abort throws its
   * own reason, the timers a `GitHubFailure`.
   */
  async function within<T>(step: PostStep, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (outer.aborted) throw outer.reason
    const left = remainingMs()
    if (left <= 0) throw new GitHubFailure(step, 'deadline')
    const controller = new AbortController()
    let cut: 'timeout' | 'deadline' | undefined
    const stop = (): void => {
      if (outer.aborted) throw outer.reason
      if (cut !== undefined) throw new GitHubFailure(step, cut)
    }
    const onAbort = (): void => controller.abort(outer.reason)
    outer.addEventListener('abort', onAbort, { once: true })
    const cancelDeadline = time.clock.timer(left, () => {
      cut ??= 'deadline'
      controller.abort()
    })
    const cancelRequest = time.clock.timer(REQUEST_TIMEOUT_MS, () => {
      cut ??= 'timeout'
      controller.abort()
    })
    try {
      const result = await run(controller.signal)
      stop()
      return result
    } catch (error) {
      stop()
      throw error
    } finally {
      cancelDeadline()
      cancelRequest()
      outer.removeEventListener('abort', onAbort)
    }
  }

  /** A pause of `ms` that is not started, and not announced, when the deadline would pass in it: nothing could follow it. */
  async function pause(step: PostStep, ms: number, announced?: () => void): Promise<void> {
    if (ms > remainingMs()) throw new GitHubFailure(step, 'deadline')
    announced?.()
    await time.pause(ms, outer)
  }

  /** The pause that leaves a second between the end of the last write and the start of the next. */
  async function spaced(step: PostStep): Promise<void> {
    if (lastWriteEnded === undefined) return
    const gap = WRITE_GAP_MS - (time.clock.now() - lastWriteEnded)
    if (gap > 0) await pause(step, gap)
  }

  /** A reply that is no success: a rate limit, or the failure its status is. */
  async function refused(step: PostStep, lost: LostOptions, response: Response): Promise<Sent> {
    const { status } = response
    const limited = status === 429 || (status === 403 && await limitedBody(lost, response))
    await discard(response)
    return limited
      ? {
          kind: 'limited',
          failure: new GitHubFailure(step, 'rate-limited', status),
          hintMs: waitHint(response.headers),
        }
      : failed(step, 'http', status)
  }

  async function exchange(step: PostStep, method: 'GET' | 'POST' | 'PATCH', url: string, body: unknown, signal: AbortSignal): Promise<Sent> {
    const lost: LostOptions = { providerId: PROVIDER_ID, url, signal }
    let response: Response
    try {
      response = await send({ ...lost, headers, body }, method)
    } catch (error) {
      return lostAs(step, error)
    }
    if (!response.ok) return refused(step, lost, response)
    try {
      return { kind: 'ok', json: await readWhole<unknown>(lost, response), headers: response.headers }
    } catch (error) {
      return lostAs(step, error)
    }
  }

  /** One request, paced if it writes. A failure of the scope, a timeout or the deadline, is a failed attempt like the others. */
  async function attempt(step: PostStep, method: 'GET' | 'POST' | 'PATCH', url: string, body: unknown): Promise<Sent> {
    try {
      if (method !== 'GET') await spaced(step)
      try {
        return await within(step, async signal => exchange(step, method, url, body, signal))
      } finally {
        if (method !== 'GET') lastWriteEnded = time.clock.now()
      }
    } catch (error) {
      if (error instanceof GitHubFailure) return { kind: 'failed', failure: error }
      throw error
    }
  }

  /** Whether a failed request is tried again: a read and an update that got no answer are, and a creation never is, since GitHub may have applied it. */
  function retried(method: 'GET' | 'POST' | 'PATCH', failure: GitHubFailure): boolean {
    return method !== 'POST' && isUnanswered(failure)
  }

  function announce(reason: WaitRecord['reason'], ms: number, attempted: number, of: number, failure: GitHubFailure): void {
    onWait?.({
      reason,
      ms,
      attempt: attempted,
      of,
      code: wordsOf(failure.code, failure.status),
    })
  }

  /** The reply of one request, after the waits for a rate limit and the retries its failures call for. */
  async function request(step: PostStep, method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown): Promise<{ readonly json: unknown, readonly headers: Headers }> {
    let waits = 0
    let retries = 0
    for (;;) {
      const sent = await attempt(step, method, url, body)
      if (sent.kind === 'ok') return sent
      const { failure } = sent
      if (sent.kind === 'limited') {
        const ms = sent.hintMs ?? FIRST_RATE_WAIT_MS * 2 ** waits
        if (waits === RATE_LIMIT_WAITS || ms > remainingMs()) throw failure
        waits += 1
        announce('rate-limit', ms, waits, RATE_LIMIT_WAITS, failure)
        await pause(step, ms)
      } else {
        if (!retried(method, failure) || retries === SERVER_RETRIES) throw failure
        const ms = backoffMs(retries, time.clock.random)
        retries += 1
        await pause(step, ms, () => announce('retry', ms, retries, SERVER_RETRIES, failure))
      }
    }
  }

  /** The URL a `next` link leads to: the API's own origin and the link's path and query, or the failure `link` when it is anything else. */
  function nextUrl(step: PostStep, target: string): string {
    if (!URL.canParse(target)) throw new GitHubFailure(step, 'link')
    const next = new URL(target)
    if (origin === undefined || next.username !== '' || next.password !== '' || httpOrigin(next.href) !== origin) throw new GitHubFailure(step, 'link')
    return `${origin}${next.pathname}${next.search}`
  }

  async function read<T>(step: PostStep, path: string, shape: z.ZodType<T>): Promise<T> {
    const { json } = await serially(async () => request(step, 'GET', endpointUrl(apiUrl, path)))
    return parsed(step, shape, json)
  }

  async function readAll<T>(step: PostStep, path: string, item: z.ZodType<T>): Promise<T[]> {
    const list = z.array(item)
    let url = endpointUrl(apiUrl, path, {
      per_page: String(PER_PAGE),
    })
    const items: T[] = []
    for (let page = 1; ; page++) {
      const { json, headers: replied } = await serially(async () => request(step, 'GET', url))
      items.push(...parsed(step, list, json))
      const target = nextTarget(replied.get('link'))
      if (target === undefined) return items
      const next = nextUrl(step, target)
      if (page === MAX_PAGES) throw new GitHubFailure(step, 'pages')
      url = next
    }
  }

  async function write<T>(step: PostStep, method: 'POST' | 'PATCH', path: string, body: unknown, shape: z.ZodType<T>): Promise<T> {
    const { json } = await serially(async () => request(step, method, endpointUrl(apiUrl, path), body))
    return parsed(step, shape, json)
  }

  return { read, readAll, write }
}
