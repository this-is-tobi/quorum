import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { FAKE_DATE, fakeGitHub, fakeGitHubTime } from '../testing/github.ts'
import type { FakeComment, FakeGitHub, FakeGitHubOptions, FakeGitHubState, FakeReply, FakeRequest } from '../testing/github.ts'
import { fakeJsonServer } from '../testing/server.ts'
import { gitHubClient, GitHubFailure, WRITE_GAP_MS } from './client.ts'
import type { ClientOptions, GitHubClient, WaitRecord } from './client.ts'

const TOKEN = 'test-token-0123456789'
const USER_AGENT = 'quorum/0.0.0-test'
const HEAD = 'a'.repeat(40)
const REPO = '/repos/example/project'
const DATE_MS = Date.parse(FAKE_DATE)
const MIB = 1024 * 1024

const pullShape = z.object({
  state: z.string(),
  head: z.object({
    sha: z.string(),
  }),
})
const commentShape = z.object({
  id: z.number(),
  body: z.string(),
})

function stateOf(overrides: Partial<FakeGitHubState> = {}): FakeGitHubState {
  return {
    pull: { state: 'open', head: HEAD },
    files: [],
    issueComments: [],
    reviewComments: [],
    reviews: [],
    ...overrides,
  }
}

function commentsOf(count: number): FakeComment[] {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    user: { login: 'someone' },
    body: `comment ${index + 1}`,
  }))
}

const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(closers.splice(0).map(async close => close()))
})

interface Setup {
  readonly github: FakeGitHub
  readonly state: FakeGitHubState
  readonly time: ReturnType<typeof fakeGitHubTime>
  readonly url: string
  readonly waits: WaitRecord[]
  readonly abort: AbortController
  readonly client: GitHubClient
}

async function setup(options: { state?: FakeGitHubState, fake?: FakeGitHubOptions, client?: Partial<ClientOptions> } = {}): Promise<Setup> {
  const state = options.state ?? stateOf()
  const github = fakeGitHub(state, options.fake)
  const server = await fakeJsonServer(github.handle)
  closers.push(server.close)
  const time = fakeGitHubTime()
  const abort = new AbortController()
  const waits: WaitRecord[] = []
  const client = gitHubClient({
    apiUrl: server.url,
    token: TOKEN,
    userAgent: USER_AGENT,
    time,
    deadlineMs: 3_600_000,
    signal: abort.signal,
    onWait: wait => waits.push(wait),
    ...options.client,
  })
  return {
    github,
    state,
    time,
    url: server.url,
    waits,
    abort,
    client,
  }
}

/** A server that only records what it is sent: the "other origin" a request must never reach. */
async function elsewhere(): Promise<{ readonly url: string, readonly seen: FakeRequest[] }> {
  const seen: FakeRequest[] = []
  const server = await fakeJsonServer((request) => {
    seen.push(request)
    return { status: 200, body: [] }
  })
  closers.push(server.close)
  return { url: server.url, seen }
}

/** A reply the spec settles: the request stays held at the fake until `release`. */
function held(): { readonly reply: Promise<FakeReply>, readonly release: () => void } {
  let release = (): void => {}
  const reply = new Promise<FakeReply>((resolve) => {
    release = () => resolve({ status: 200, body: {} })
  })
  return { reply, release }
}

async function failureOf(promise: Promise<unknown>): Promise<GitHubFailure> {
  const error = await promise.then(() => undefined, (thrown: unknown) => thrown)
  expect(error).toBeInstanceOf(GitHubFailure)
  return error as GitHubFailure
}

const readPull = async (client: GitHubClient): Promise<z.output<typeof pullShape>> => client.read('pull request read', `${REPO}/pulls/1`, pullShape)

const postSummary = async (client: GitHubClient, body = 'summary'): Promise<z.output<typeof commentShape>> => client.write('summary comment', 'POST', `${REPO}/issues/1/comments`, { body }, commentShape)

describe('the headers', () => {
  it('sends the four headers, and the token in authorization alone', async () => {
    const { client, github } = await setup()
    await readPull(client)
    await postSummary(client)
    expect(github.requests).toHaveLength(2)
    for (const request of github.requests) {
      expect(request.headers).toMatchObject({
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${TOKEN}`,
        'x-github-api-version': '2026-03-10',
        'user-agent': USER_AGENT,
      })
      const { authorization: _kept, ...others } = request.headers
      expect(JSON.stringify([others, request.path, request.body])).not.toContain(TOKEN)
    }
  })
})

describe('the pages of a list', () => {
  it('reads every page through Link, GitHub\'s /repositories/ paths included', async () => {
    const { client, github } = await setup({
      state: stateOf({
        issueComments: commentsOf(250),
      }),
      fake: { linkStyle: 'repositories' },
    })
    const all = await client.readAll('issue comments read', `${REPO}/issues/1/comments`, commentShape)
    expect(all.map(({ id }) => id)).toEqual(commentsOf(250).map(({ id }) => id))
    expect(github.requests.map(({ path }) => path)).toEqual([
      `${REPO}/issues/1/comments?per_page=100`,
      '/repositories/4242/issues/1/comments?per_page=100&page=2',
      '/repositories/4242/issues/1/comments?per_page=100&page=3',
    ])
  })

  it('reads a list that fits one page, and an empty one, in one request each', async () => {
    const { client, github } = await setup({
      state: stateOf({
        issueComments: commentsOf(100),
      }),
    })
    await expect(client.readAll('issue comments read', `${REPO}/issues/1/comments`, commentShape)).resolves.toHaveLength(100)
    await expect(client.readAll('review comments read', `${REPO}/pulls/1/comments`, commentShape)).resolves.toEqual([])
    expect(github.requests).toHaveLength(2)
  })

  it('stops at 50 pages with the code pages', async () => {
    const { client, github } = await setup({
      state: stateOf({
        issueComments: commentsOf(5001),
      }),
    })
    const failure = await failureOf(client.readAll('issue comments read', `${REPO}/issues/1/comments`, commentShape))
    expect(failure).toMatchObject({
      step: 'issue comments read',
      code: 'pages',
      status: undefined,
      message: 'issue comments read: pages',
    })
    expect(github.requests).toHaveLength(50)
  })

  it('reads a list of exactly 50 pages', async () => {
    const { client, github } = await setup({
      state: stateOf({
        issueComments: commentsOf(5000),
      }),
    })
    await expect(client.readAll('issue comments read', `${REPO}/issues/1/comments`, commentShape)).resolves.toHaveLength(5000)
    expect(github.requests).toHaveLength(50)
  })

  it('refuses a next link of another origin with the code link, sending no request to it', async () => {
    const other = await elsewhere()
    const { client, github } = await setup({
      state: stateOf({
        issueComments: commentsOf(150),
      }),
      fake: { linkOrigin: other.url },
    })
    const failure = await failureOf(client.readAll('issue comments read', `${REPO}/issues/1/comments`, commentShape))
    expect(failure).toMatchObject({
      step: 'issue comments read',
      code: 'link',
      status: undefined,
      message: 'issue comments read: link',
    })
    expect(other.seen).toEqual([])
    expect(github.requests).toHaveLength(1)
  })

  it.each([
    [
      'credentials',
      (url: string) => `${url.replace('http://', 'http://user:secret@')}${REPO}/issues/1/comments?page=2`,
    ],
    [
      'another scheme',
      (url: string) => `${url.replace('http://', 'https://')}${REPO}/issues/1/comments?page=2`,
    ],
    [
      'another port',
      (url: string) => `${url.replace(/:\d+$/, ':1')}${REPO}/issues/1/comments?page=2`,
    ],
    [
      'no origin',
      () => `${REPO}/issues/1/comments?page=2`,
    ],
    [
      'no URL at all',
      () => 'not a url',
    ],
  ])('refuses a next link with %s with the code link', async (_name, target) => {
    const { client, github, url } = await setup()
    github.failNext('issueComments', {
      status: 200,
      headers: { link: `<${target(url)}>; rel="next"` },
      body: [],
    })
    const failure = await failureOf(client.readAll('issue comments read', `${REPO}/issues/1/comments`, commentShape))
    expect(failure.code).toBe('link')
    expect(github.requests).toHaveLength(1)
  })
})

describe('the pacing of the writes', () => {
  it('keeps at least 1000 ms between two writes and none before a read', async () => {
    const { client, github, time } = await setup()
    await readPull(client)
    const created = await postSummary(client)
    await readPull(client)
    await client.write('summary comment', 'PATCH', `${REPO}/issues/comments/${created.id}`, { body: 'changed' }, commentShape)
    expect(github.requests.map(({ method }) => method)).toEqual(['GET', 'POST', 'GET', 'PATCH'])
    expect(time.paused).toEqual([1000])
  })

  it('sends one request at a time, even when it is asked for two at once', async () => {
    const { client, github, time } = await setup()
    const both = await Promise.all([
      postSummary(client, 'first'),
      postSummary(client, 'second'),
    ])
    expect(both.map(({ body }) => body)).toEqual(['first', 'second'])
    expect(github.requests.map(({ body }) => body)).toEqual([
      { body: 'first' },
      { body: 'second' },
    ])
    expect(time.paused).toEqual([WRITE_GAP_MS])
  })
})

describe('a rate limit', () => {
  it.each([
    [
      'retry-after: 7',
      { 'retry-after': '7' },
      7000,
    ],
    [
      'x-ratelimit-remaining: 0 with a reset 90 s after the date header',
      {
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(DATE_MS / 1000 + 90),
      },
      90_000,
    ],
    [
      'retry-after as a date 30 s after the date header',
      { 'retry-after': 'Mon, 07 Dec 2026 10:00:30 GMT' },
      30_000,
    ],
  ])('waits a rate limit (%s)', async (_name, headers, ms) => {
    const { client, github, time, waits } = await setup()
    github.failNext('pull', { status: 403, headers })
    await expect(readPull(client)).resolves.toMatchObject({ state: 'open' })
    expect(github.requests).toHaveLength(2)
    expect(time.paused).toEqual([ms])
    expect(waits).toEqual([
      {
        reason: 'rate-limit',
        ms,
        attempt: 1,
        of: 4,
        code: 'rate-limited 403',
      },
    ])
  })

  it.each([
    [
      'a reset and no date header',
      {
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(DATE_MS / 1000 + 90),
        date: undefined,
      },
    ],
    [
      'a reset and a date header that is no date',
      {
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(DATE_MS / 1000 + 90),
        date: 'yesterday',
      },
    ],
    [
      'a retry-after date and no date header',
      { 'retry-after': 'Mon, 07 Dec 2026 10:00:30 GMT', date: undefined },
    ],
    [
      'a reset that has already passed',
      {
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(DATE_MS / 1000 - 10),
      },
    ],
    [
      'a retry-after of 0',
      { 'retry-after': '0' },
    ],
  ])('waits 60 s for a rate limit with %s', async (_name, headers) => {
    const { client, github, time } = await setup()
    github.failNext('pull', { status: 403, headers })
    await expect(readPull(client)).resolves.toMatchObject({ state: 'open' })
    expect(time.paused).toEqual([60_000])
  })

  it('waits a 429 that states nothing, 60 s, then 120 s', async () => {
    const { client, github, time } = await setup()
    github.failNext('pull', { status: 429 }, { status: 429 })
    await expect(readPull(client)).resolves.toMatchObject({ state: 'open' })
    expect(time.paused).toEqual([60_000, 120_000])
  })

  it('waits 60 s, then 120 s, for a 403 whose body names a secondary rate limit, and never copies the body', async () => {
    const { client, github, time, waits } = await setup()
    const secondary: FakeReply = {
      status: 403,
      body: { message: 'You have exceeded a secondary rate limit. BODY-MARKER' },
    }
    github.failNext('pull', secondary, secondary)
    await expect(readPull(client)).resolves.toMatchObject({ state: 'open' })
    expect(time.paused).toEqual([60_000, 120_000])
    expect(waits).toEqual([
      {
        reason: 'rate-limit',
        ms: 60_000,
        attempt: 1,
        of: 4,
        code: 'rate-limited 403',
      },
      {
        reason: 'rate-limit',
        ms: 120_000,
        attempt: 2,
        of: 4,
        code: 'rate-limited 403',
      },
    ])
  })

  it('treats a 403 that names no rate limit as a refusal', async () => {
    const { client, github, time } = await setup()
    github.failNext('pull', {
      status: 403,
      body: { message: 'Resource not accessible by integration' },
    })
    const failure = await failureOf(readPull(client))
    expect(failure).toMatchObject({ code: 'http', status: 403, message: 'pull request read: http 403' })
    expect(github.requests).toHaveLength(1)
    expect(time.paused).toEqual([])
  })

  it('treats a 403 whose body is over the cap as a refusal', async () => {
    const { client, github } = await setup()
    github.failNext('pull', {
      status: 403,
      body: { message: `rate limit ${'x'.repeat(100_000)}` },
    })
    const failure = await failureOf(readPull(client))
    expect(failure).toMatchObject({ code: 'http', status: 403 })
    expect(github.requests).toHaveLength(1)
  })

  it('stops rate-limited after four waits, and before a wait that would pass the deadline', async () => {
    const limited: FakeReply = {
      status: 429,
      headers: { 'retry-after': '1' },
      body: { message: 'BODY-MARKER rate limit' },
    }
    const spent = await setup()
    spent.github.failNext('pull', limited, limited, limited, limited, limited)
    const failure = await failureOf(readPull(spent.client))
    expect(failure).toMatchObject({
      step: 'pull request read',
      code: 'rate-limited',
      status: 429,
      message: 'pull request read: rate-limited 429',
    })
    expect(JSON.stringify([
      failure.message,
      { ...failure },
      spent.waits,
    ])).not.toContain('BODY-MARKER')
    expect(spent.time.paused).toEqual([1000, 1000, 1000, 1000])
    expect(spent.github.requests).toHaveLength(5)

    const late = await setup({
      client: { deadlineMs: 30_000 },
    })
    late.github.failNext('pull', {
      status: 429,
      headers: { 'retry-after': '60' },
    })
    await expect(failureOf(readPull(late.client))).resolves.toMatchObject({ code: 'rate-limited', status: 429 })
    expect(late.time.paused).toEqual([])
    expect(late.github.requests).toHaveLength(1)
  })

  it('sends a write again after a rate limit, since GitHub applied nothing', async () => {
    const { client, github, time, state } = await setup()
    github.failNext('issueComment', {
      status: 429,
      headers: { 'retry-after': '2' },
    })
    await expect(postSummary(client)).resolves.toMatchObject({ body: 'summary' })
    expect(github.requests.map(({ method }) => method)).toEqual(['POST', 'POST'])
    // The fake clock stands still in a pause, so the second attempt owes the gap of a write again.
    expect(time.paused).toEqual([2000, WRITE_GAP_MS])
    expect(state.issueComments).toHaveLength(1)
  })
})

describe('a failed request', () => {
  it('tries a GET 3 more times after a 502, and a PATCH too', async () => {
    const bad: FakeReply = {
      status: 502,
      body: { message: 'BODY-MARKER' },
    }
    const get = await setup()
    get.github.failNext('pull', bad, bad, bad)
    await expect(readPull(get.client)).resolves.toMatchObject({ state: 'open' })
    expect(get.github.requests).toHaveLength(4)
    expect(get.time.paused).toEqual([250, 500, 1000])
    expect(get.waits).toEqual([
      {
        reason: 'retry',
        ms: 250,
        attempt: 1,
        of: 3,
        code: 'http 502',
      },
      {
        reason: 'retry',
        ms: 500,
        attempt: 2,
        of: 3,
        code: 'http 502',
      },
      {
        reason: 'retry',
        ms: 1000,
        attempt: 3,
        of: 3,
        code: 'http 502',
      },
    ])

    const spent = await setup()
    spent.github.failNext('pull', bad, bad, bad, bad)
    const failure = await failureOf(readPull(spent.client))
    expect(failure).toMatchObject({ code: 'http', status: 502, message: 'pull request read: http 502' })
    expect(spent.github.requests).toHaveLength(4)

    const patch = await setup({
      state: stateOf({
        issueComments: [
          {
            id: 7,
            user: { login: 'someone' },
            body: 'old',
          },
        ],
      }),
    })
    patch.github.failNext('issueCommentUpdate', bad, bad, bad)
    await expect(patch.client.write('summary comment', 'PATCH', `${REPO}/issues/comments/7`, { body: 'new' }, commentShape)).resolves.toEqual({ id: 7, body: 'new' })
    expect(patch.github.requests.map(({ method }) => method)).toEqual(['PATCH', 'PATCH', 'PATCH', 'PATCH'])
    expect(patch.waits.map(({ ms }) => ms)).toEqual([250, 500, 1000])
    // The fake clock stands still in a pause, so each attempt after the first owes the whole gap of a write again.
    expect(patch.time.paused).toEqual([250, 1000, 500, 1000, 1000, 1000])

    const failing = await setup({
      state: stateOf({
        issueComments: [
          {
            id: 7,
            user: { login: 'someone' },
            body: 'old',
          },
        ],
      }),
    })
    failing.github.failNext('issueCommentUpdate', bad, bad, bad, bad)
    await expect(failureOf(failing.client.write('summary comment', 'PATCH', `${REPO}/issues/comments/7`, { body: 'new' }, commentShape))).resolves.toMatchObject({ code: 'http', status: 502 })
    expect(failing.github.requests).toHaveLength(4)
  })

  it('tries a GET again after a dropped connection, and gives up with network', async () => {
    const { client, github, time } = await setup()
    github.failNext('pull', { drop: true }, { drop: true }, { drop: true }, { drop: true })
    const failure = await failureOf(readPull(client))
    expect(failure).toMatchObject({ code: 'network', status: undefined, message: 'pull request read: network' })
    expect(github.requests).toHaveLength(4)
    expect(time.paused).toEqual([250, 500, 1000])
  })

  it.each([
    [
      'a 5xx',
      (): FakeReply => ({
        status: 503,
        body: { message: 'unavailable' },
      }),
      'http',
      503,
    ],
    [
      'a dropped connection',
      (): FakeReply => ({ drop: true }),
      'network',
      undefined,
    ],
  ])('never sends a POST twice after %s', async (_name, reply, code, status) => {
    const { client, github, time } = await setup()
    github.failNext('review', reply())
    const failure = await failureOf(client.write('review', 'POST', `${REPO}/pulls/1/reviews`, { body: 'x' }, commentShape))
    expect(failure).toMatchObject({ step: 'review', code, status })
    expect(github.requests).toHaveLength(1)
    expect(time.paused).toEqual([])
  })

  it('never sends a POST twice after a timeout', async () => {
    const { client, github, time } = await setup()
    const hold = held()
    github.failNext('review', hold.reply)
    const writing = failureOf(client.write('review', 'POST', `${REPO}/pulls/1/reviews`, { body: 'x' }, commentShape))
    await github.arrived(1)
    time.clock.fireNext()
    expect(await writing).toMatchObject({ step: 'review', code: 'timeout', message: 'review: timeout' })
    hold.release()
    expect(github.requests).toHaveLength(1)
    expect(time.paused).toEqual([])
  })

  it('turns a 301 into http 301 and follows nothing', async () => {
    const other = await elsewhere()
    const { client, github } = await setup()
    github.failNext('pull', {
      status: 301,
      headers: { location: `${other.url}${REPO}/pulls/1` },
    })
    const failure = await failureOf(readPull(client))
    expect(failure).toMatchObject({ code: 'http', status: 301, message: 'pull request read: http 301' })
    expect(github.requests).toHaveLength(1)
    expect(other.seen).toEqual([])
  })

  it.each([
    ['401', 401],
    ['404', 404],
    ['410', 410],
    ['422', 422],
  ])('turns a %s into http with its status and tries nothing again', async (_name, status) => {
    const { client, github, time } = await setup()
    github.failNext('pull', {
      status,
      body: { message: 'BODY-MARKER' },
    })
    const failure = await failureOf(readPull(client))
    expect(failure).toMatchObject({ code: 'http', status, message: `pull request read: http ${status}` })
    expect(github.requests).toHaveLength(1)
    expect(time.paused).toEqual([])
  })

  it('calls a reply over 16 MiB, or of the wrong shape, unreadable', async () => {
    const { client, github, time } = await setup()
    github.failNext('pull', {
      status: 200,
      // Of the right shape, so only its size makes it unreadable.
      body: {
        state: 'open',
        head: { sha: HEAD },
        filler: 'x'.repeat(16 * MIB),
      },
    })
    await expect(failureOf(readPull(client))).resolves.toMatchObject({ code: 'unreadable', status: undefined, message: 'pull request read: unreadable' })
    github.failNext('pull', {
      status: 200,
      body: { state: 5 },
    })
    await expect(failureOf(readPull(client))).resolves.toMatchObject({ code: 'unreadable' })
    github.failNext('files', {
      status: 200,
      body: [
        { id: 'one' },
      ],
    })
    await expect(failureOf(client.readAll('files read', `${REPO}/pulls/1/files`, commentShape))).resolves.toMatchObject({ step: 'files read', code: 'unreadable' })
    github.failNext('issueComment', {
      status: 201,
      body: { id: 1 },
    })
    await expect(failureOf(postSummary(client))).resolves.toMatchObject({ step: 'summary comment', code: 'unreadable' })
    expect(github.requests).toHaveLength(4)
    expect(time.paused).toEqual([])
  })
})

describe('the deadlines and the abort', () => {
  it('ends a request at 60 s with timeout, and the command at its deadline with deadline', async () => {
    const slow = await setup()
    const hold = held()
    slow.github.failNext('issueComment', hold.reply)
    const writing = failureOf(postSummary(slow.client))
    await slow.github.arrived(1)
    expect(slow.time.clock.armed).toEqual([3_600_000, 60_000])
    expect(slow.time.clock.pending()).toBe(2)
    expect(slow.time.clock.fireNext()).toBe(true)
    expect(await writing).toMatchObject({
      step: 'summary comment',
      code: 'timeout',
      status: undefined,
      message: 'summary comment: timeout',
    })
    expect(slow.time.clock.pending()).toBe(0)
    hold.release()

    const late = await setup({
      client: { deadlineMs: 30_000 },
    })
    const wait = held()
    late.github.failNext('pull', wait.reply)
    const reading = failureOf(readPull(late.client))
    await late.github.arrived(1)
    expect(late.time.clock.fireNext()).toBe(true)
    expect(await reading).toMatchObject({
      step: 'pull request read',
      code: 'deadline',
      status: undefined,
      message: 'pull request read: deadline',
    })
    expect(late.time.clock.pending()).toBe(0)
    expect(late.github.requests).toHaveLength(1)
    wait.release()
  })

  it('tries a GET again after a timeout, 3 more times', async () => {
    const { client, github, time } = await setup()
    const holds = [
      held(),
      held(),
      held(),
      held(),
    ]
    github.failNext('pull', ...holds.map(({ reply }) => reply))
    const reading = failureOf(readPull(client))
    for (let sent = 1; sent <= 4; sent++) {
      await github.arrived(sent)
      expect(time.clock.fireNext()).toBe(true)
    }
    expect(await reading).toMatchObject({ code: 'timeout' })
    expect(time.paused).toEqual([250, 500, 1000])
    for (const { release } of holds) release()
  })

  it('sends nothing once the deadline has passed', async () => {
    const { client, github } = await setup({
      client: { deadlineMs: 0 },
    })
    await expect(failureOf(readPull(client))).resolves.toMatchObject({ code: 'deadline' })
    expect(github.requests).toEqual([])
  })

  it('does not start a pause that the deadline would end, and does not announce it', async () => {
    const { client, github, time, waits } = await setup({
      client: { deadlineMs: 100 },
    })
    github.failNext('pull', { status: 502 })
    await expect(failureOf(readPull(client))).resolves.toMatchObject({ code: 'deadline' })
    expect(github.requests).toHaveLength(1)
    expect(time.paused).toEqual([])
    expect(waits).toEqual([])
  })

  it('rethrows an abort as the signal\'s reason', async () => {
    const { client, github, abort, time } = await setup()
    const hold = held()
    github.failNext('pull', hold.reply)
    const reason = new Error('interrupted')
    const reading = readPull(client).then(() => undefined, (thrown: unknown) => thrown)
    await github.arrived(1)
    abort.abort(reason)
    expect(await reading).toBe(reason)
    expect(time.clock.pending()).toBe(0)
    hold.release()

    const next = await readPull(client).then(() => undefined, (thrown: unknown) => thrown)
    expect(next).toBe(reason)
    expect(github.requests).toHaveLength(1)
  })

  it('rethrows the reason of an abort that comes while a write is in flight, and sends it no more', async () => {
    const { client, github, abort, time } = await setup()
    const hold = held()
    github.failNext('issueComment', hold.reply)
    const reason = new Error('interrupted')
    const writing = postSummary(client).then(() => undefined, (thrown: unknown) => thrown)
    await github.arrived(1)
    abort.abort(reason)
    expect(await writing).toBe(reason)
    expect(time.clock.pending()).toBe(0)
    hold.release()
    expect(github.requests).toHaveLength(1)
  })
})
