/**
 * A fake GitHub for the specs of `quorum post`: the eight routes it calls, for one repository and one pull request, served from a
 * state a spec builds and changes. It is pure: a `FakeRequest` in, a `FakeReply` out, and `fakeJsonServer` of `server.ts`, the one
 * module that uses `node:http`, puts both on a socket. It never parses a patch: the lines a file takes comments on are stated.
 */

import type { GitHubTime } from '../github/client.ts'
import { fakeClock } from './clock.ts'
import type { FakeClock } from './clock.ts'

/** What a fake GitHub sends in the `date` header of every reply that does not name its own. */
export const FAKE_DATE = 'Mon, 07 Dec 2026 10:00:00 GMT'

/** A request as the fake server read it. */
export interface FakeRequest {
  readonly method: string
  /** The path with its query, as it was sent. */
  readonly path: string
  /** The headers, each name in lower case. */
  readonly headers: Readonly<Record<string, string>>
  /** The JSON body parsed, or `undefined` when the request had none. */
  readonly body: unknown
}

/** A reply written as JSON when it has a body. A header whose value is `undefined` is left out, so a spec can drop the fixed `date`. */
export interface FakeAnswer {
  readonly status: number
  readonly headers?: Readonly<Record<string, string | undefined>>
  readonly body?: unknown
}

/** What a request is answered with: a reply, or the connection dropped with nothing written. */
export type FakeReply = FakeAnswer | { readonly drop: true }

/** The routes `failNext` names: the eight of Decision 10, each by what it is for. */
export type FakeRoute = 'pull' | 'files' | 'reviewComments' | 'issueComments' | 'review' | 'reviewComment' | 'issueComment' | 'issueCommentUpdate'

export interface FakeComment {
  id: number
  user: { login: string } | null
  body: string
}

export interface FakeReviewComment extends FakeComment {
  path: string
  line?: number
  side?: string
  subject_type?: string
  commit_id?: string
}

export interface FakeFile {
  filename: string
  status: string
  patch?: string
  /** The lines of the new file a comment can sit on: stated by the spec, never read from the patch. */
  commentable: readonly number[]
}

export interface FakeReview {
  id: number
  commit_id: string
  body: string
}

/** What the fake serves, and changes as it is written to: a spec reads it back to see what was posted. */
export interface FakeGitHubState {
  pull: { state: 'open' | 'closed', head: string }
  files: FakeFile[]
  issueComments: FakeComment[]
  reviewComments: FakeReviewComment[]
  reviews: FakeReview[]
}

export interface FakeGitHubOptions {
  /** The repository: `example/project` unless stated. */
  readonly repo?: string
  /** The pull request's number: 1 unless stated. */
  readonly number?: number
  /** The repository's id, which the paths of `linkStyle: 'repositories'` hold. */
  readonly repositoryId?: number
  /** Who writes what the fake creates: a login of its own unless stated. */
  readonly login?: string
  /** The paths a `Link` header writes: `repos/<repo>/...`, or, as GitHub often does, `repositories/<id>/...`. */
  readonly linkStyle?: 'repos' | 'repositories'
  /** The origin a `Link` header writes in place of the server's own. */
  readonly linkOrigin?: string
}

export interface FakeGitHub {
  /** What `fakeJsonServer` is given. */
  readonly handle: (request: FakeRequest, origin: string) => Promise<FakeReply>
  /** Every request, in order, the failed and the unknown included. */
  readonly requests: FakeRequest[]
  /** Queues replies for a route: each request to it takes the next one, in place of its own answer, and a promise holds the request until a spec settles it. */
  readonly failNext: (route: FakeRoute, ...replies: Array<FakeReply | Promise<FakeReply>>) => void
  /** Queues replies for a route as `failNext` does, after the fake has done what each request asked: the answer is lost, and not the write. */
  readonly loseNext: (route: FakeRoute, ...replies: FakeReply[]) => void
  /** Settles once `count` requests have arrived, so a spec that holds a reply knows it is held. */
  readonly arrived: (count: number) => Promise<void>
}

interface Located {
  readonly route: FakeRoute
  readonly id: number
  readonly rest: string
  readonly query: URLSearchParams
}

const ROUTES: ReadonlyArray<{ readonly route: FakeRoute, readonly method: string, readonly pattern: RegExp }> = [
  { route: 'pull', method: 'GET', pattern: /^\/pulls\/(\d+)$/ },
  { route: 'files', method: 'GET', pattern: /^\/pulls\/(\d+)\/files$/ },
  { route: 'reviewComments', method: 'GET', pattern: /^\/pulls\/(\d+)\/comments$/ },
  { route: 'issueComments', method: 'GET', pattern: /^\/issues\/(\d+)\/comments$/ },
  { route: 'review', method: 'POST', pattern: /^\/pulls\/(\d+)\/reviews$/ },
  { route: 'reviewComment', method: 'POST', pattern: /^\/pulls\/(\d+)\/comments$/ },
  { route: 'issueComment', method: 'POST', pattern: /^\/issues\/(\d+)\/comments$/ },
  { route: 'issueCommentUpdate', method: 'PATCH', pattern: /^\/issues\/comments\/(\d+)$/ },
]

const DEFAULT_PER_PAGE = 30
const MAX_PER_PAGE = 100

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function refusal(message: string): FakeReply {
  return {
    status: 422,
    body: {
      message: 'Validation Failed',
      errors: [message],
    },
  }
}

function whole(value: string | null, fallback: number): number {
  const number = Number.parseInt(value ?? '', 10)
  return Number.isNaN(number) || number < 1
    ? fallback
    : number
}

/** A fake GitHub on `state`. */
export function fakeGitHub(state: FakeGitHubState, options: FakeGitHubOptions = {}): FakeGitHub {
  const { repo = 'example/project', number = 1, repositoryId = 4242, login = 'quorum-bot', linkStyle = 'repos', linkOrigin } = options
  const requests: FakeRequest[] = []
  const queued = new Map<FakeRoute, Array<FakeReply | Promise<FakeReply>>>()
  const losing = new Map<FakeRoute, FakeReply[]>()
  let waiting: Array<{ readonly count: number, readonly resolve: () => void }> = []
  const prefixes = [`/repos/${repo}`, `/repositories/${repositoryId}`]
  const author = { login }

  function locate(request: FakeRequest): Located | undefined {
    const url = new URL(request.path, 'http://fake.invalid')
    const prefix = prefixes.find(candidate => url.pathname.startsWith(`${candidate}/`))
    if (prefix === undefined) return undefined
    const rest = url.pathname.slice(prefix.length)
    for (const { route, method, pattern } of ROUTES) {
      const match = method === request.method
        ? pattern.exec(rest)
        : null
      if (match !== null) {
        return {
          route,
          id: Number(match[1]),
          rest,
          query: url.searchParams,
        }
      }
    }
    return undefined
  }

  function nextId(): number {
    const ids = [
      ...state.issueComments,
      ...state.reviewComments,
      ...state.reviews,
    ].map(({ id }) => id)
    return Math.max(0, ...ids) + 1
  }

  function page(items: readonly unknown[], located: Located, origin: string): FakeReply {
    const perPage = Math.min(MAX_PER_PAGE, whole(located.query.get('per_page'), DEFAULT_PER_PAGE))
    const at = whole(located.query.get('page'), 1)
    const last = Math.max(1, Math.ceil(items.length / perPage))
    const base = `${linkOrigin ?? origin}${linkStyle === 'repositories'
      ? `/repositories/${repositoryId}`
      : `/repos/${repo}`}${located.rest}`
    const link = (target: number, rel: string): string => `<${base}?per_page=${perPage}&page=${target}>; rel="${rel}"`
    const links = [
      ...at < last
        ? [
            link(at + 1, 'next'),
            link(last, 'last'),
          ]
        : [],
      ...at > 1
        ? [
            link(1, 'first'),
            link(at - 1, 'prev'),
          ]
        : [],
    ]
    return {
      status: 200,
      headers: links.length === 0
        ? {}
        : {
            link: links.join(', '),
          },
      body: items.slice((at - 1) * perPage, at * perPage),
    }
  }

  /** Whether a comment can sit where it says: on a file of the pull request, and on a line the spec stated, unless it is on the file. */
  function placeable(comment: Record<string, unknown>): string | undefined {
    const file = state.files.find(({ filename }) => filename === comment.path)
    if (file === undefined) return 'path is not in the diff'
    if (comment.subject_type === 'file') {
      return comment.line === undefined
        ? undefined
        : 'a comment on a file has no line'
    }
    if (comment.side !== 'RIGHT' || typeof comment.line !== 'number' || !file.commentable.includes(comment.line)) return 'line is not in the diff'
    return undefined
  }

  function createReviewComment(comment: Record<string, unknown>, commit: string): FakeReviewComment {
    const created: FakeReviewComment = {
      id: nextId(),
      user: author,
      body: String(comment.body),
      path: String(comment.path),
      side: String(comment.side ?? 'RIGHT'),
      commit_id: commit,
      ...typeof comment.line === 'number'
        ? { line: comment.line }
        : {},
      ...comment.subject_type === 'file'
        ? { subject_type: 'file' }
        : {},
    }
    state.reviewComments.push(created)
    return created
  }

  function createReview(body: Record<string, unknown> | undefined): FakeReply {
    if (body?.commit_id !== state.pull.head) return refusal('commit_id is not the head of the pull request')
    if (body.event !== 'COMMENT' || typeof body.body !== 'string' || body.body === '') return refusal('a review that comments has a body')
    const comments = body.comments === undefined
      ? []
      : body.comments
    if (!Array.isArray(comments)) return refusal('comments is a list')
    const parts = comments.map(record)
    for (const part of parts) {
      const problem = part === undefined
        ? 'a comment is an object'
        : typeof part.body === 'string' && part.body !== ''
          ? placeable(part)
          : 'a comment has a body'
      if (problem !== undefined) return refusal(problem)
    }
    const review: FakeReview = {
      id: nextId(),
      commit_id: state.pull.head,
      body: body.body,
    }
    state.reviews.push(review)
    for (const part of parts) createReviewComment(part!, state.pull.head)
    return {
      status: 200,
      body: {
        id: review.id,
        body: review.body,
        commit_id: review.commit_id,
        state: 'COMMENTED',
        user: author,
      },
    }
  }

  function createSingle(body: Record<string, unknown> | undefined): FakeReply {
    if (body?.commit_id !== state.pull.head) return refusal('commit_id is not the head of the pull request')
    if (typeof body.body !== 'string' || body.body === '') return refusal('a comment has a body')
    const problem = placeable(body)
    return problem === undefined
      ? {
          status: 201,
          body: createReviewComment(body, state.pull.head),
        }
      : refusal(problem)
  }

  function createIssueComment(body: Record<string, unknown> | undefined): FakeReply {
    if (typeof body?.body !== 'string' || body.body === '') return refusal('a comment has a body')
    const created: FakeComment = {
      id: nextId(),
      user: author,
      body: body.body,
    }
    state.issueComments.push(created)
    return { status: 201, body: created }
  }

  function updateIssueComment(id: number, body: Record<string, unknown> | undefined): FakeReply {
    const found = state.issueComments.find(comment => comment.id === id)
    if (found === undefined) {
      return {
        status: 404,
        body: { message: 'Not Found' },
      }
    }
    if (typeof body?.body !== 'string' || body.body === '') return refusal('a comment has a body')
    found.body = body.body
    return { status: 200, body: found }
  }

  function answer(located: Located, request: FakeRequest, origin: string): FakeReply {
    const body = record(request.body)
    switch (located.route) {
      case 'pull':
        return {
          status: 200,
          body: {
            number,
            state: state.pull.state,
            head: { sha: state.pull.head },
          },
        }
      case 'files':
        return page(state.files.map(({ commentable: _commentable, ...file }) => file), located, origin)
      case 'reviewComments':
        return page(state.reviewComments, located, origin)
      case 'issueComments':
        return page(state.issueComments, located, origin)
      case 'review':
        return createReview(body)
      case 'reviewComment':
        return createSingle(body)
      case 'issueComment':
        return createIssueComment(body)
      case 'issueCommentUpdate':
        return updateIssueComment(located.id, body)
    }
  }

  async function handle(request: FakeRequest, origin: string): Promise<FakeReply> {
    requests.push(request)
    const arrived = waiting.filter(({ count }) => requests.length >= count)
    waiting = waiting.filter(waiter => !arrived.includes(waiter))
    for (const waiter of arrived) waiter.resolve()
    const located = locate(request)
    const lost = located === undefined
      ? undefined
      : losing.get(located.route)?.shift()
    if (located !== undefined && lost !== undefined) answer(located, request, origin)
    const failure = located === undefined
      ? undefined
      : lost ?? queued.get(located.route)?.shift()
    const reply: FakeReply = failure !== undefined
      ? await failure
      : located === undefined || (located.route !== 'issueCommentUpdate' && located.id !== number)
        ? {
            status: 404,
            body: { message: 'Not Found' },
          }
        : answer(located, request, origin)
    return 'drop' in reply
      ? reply
      : {
          ...reply,
          headers: { date: FAKE_DATE, ...reply.headers },
        }
  }

  return {
    handle,
    requests,
    failNext: (route, ...replies) => {
      queued.set(route, [
        ...queued.get(route) ?? [],
        ...replies,
      ])
    },
    loseNext: (route, ...replies) => {
      losing.set(route, [
        ...losing.get(route) ?? [],
        ...replies,
      ])
    },
    arrived: async (count) => {
      if (requests.length >= count) return
      await new Promise<void>((resolve) => {
        waiting.push({ count, resolve })
      })
    },
  }
}

/**
 * The time of the client's specs: a fake clock that moves only when a spec fires a timer, and a pause that records its
 * milliseconds in `paused` and ends at once, so no spec waits in real time. A pause whose signal is aborted ends with its reason, as
 * the real one does.
 */
export function fakeGitHubTime(random = 0.5): GitHubTime & { readonly paused: number[], readonly clock: FakeClock } {
  const clock = fakeClock(random)
  const paused: number[] = []
  return {
    clock,
    paused,
    pause: async (ms, signal) => {
      if (signal.aborted) throw signal.reason
      paused.push(ms)
    },
  }
}
