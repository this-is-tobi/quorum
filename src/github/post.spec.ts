import { afterEach, describe, expect, it } from 'vitest'
import { outcome } from '../core/outcome.ts'
import type { QuorumResult, Verdict } from '../core/types.ts'
import { SUMMARY_MARKER } from '../report/markdown.ts'
import { actionComments, actionPayload, findingMarker } from '../report/payload.ts'
import type { ActionComment } from '../report/payload.ts'
import { publicView } from '../report/view.ts'
import { FAKE_DATE, fakeGitHub, fakeGitHubTime } from '../testing/github.ts'
import type { FakeComment, FakeFile, FakeGitHub, FakeGitHubState, FakeReply, FakeReviewComment } from '../testing/github.ts'
import { foundByScanner, reportMeta, reportResult, SCANNED_CONTEXT, SQL } from '../testing/report.ts'
import { fakeJsonServer } from '../testing/server.ts'
import { GitHubFailure } from './client.ts'
import type { WaitRecord } from './client.ts'
import type { PostCounts } from './plan.ts'
import { post } from './post.ts'
import type { PostOptions, PostWork } from './post.ts'
import { noResultSummary, PostStopped, reviewBody, statusBlock, stoppedLines } from './words.ts'
import type { PostRecord } from './words.ts'

const TOKEN = 'test-token-0123456789'
const REPO = '/repos/example/project'
const PULL = `${REPO}/pulls/1`
/** The head of the fixtures' range, which the pull request and the post both name. */
const HEAD = '7b2e4d0'.padEnd(40, 'a')
/** The login the fake gives what it creates, and the post's `--author`. */
const AUTHOR = 'quorum-bot'
const DATE_MS = Date.parse(FAKE_DATE)
/** The carriage return GitHub's web form puts before every line feed of a comment a person edited. */
const CR = String.fromCharCode(13)

const GET_PULL = PULL
const GET_ISSUE_COMMENTS = `${REPO}/issues/1/comments?per_page=100`
const GET_REVIEW_COMMENTS = `${PULL}/comments?per_page=100`
const GET_FILES = `${PULL}/files?per_page=100`

type ResultWork = Extract<PostWork, { kind: 'result' }>

const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(closers.splice(0).map(async close => close()))
})

/** A patch of one hunk of `count` context lines from line `start`: GitHub's `patch` field of a file. */
function patchOf(start: number, count: number): string {
  return [
    `@@ -${start},${count} +${start},${count} @@`,
    ...Array.from({ length: count }, (_, index) => ` line ${start + index}`),
  ].join('\n')
}

/** A file of the pull request whose patch shows `count` lines from `start`, all of which GitHub takes a comment on unless `commentable` says fewer. */
function fileOf(filename: string, start: number, count: number, commentable?: readonly number[]): FakeFile {
  return {
    filename,
    status: 'modified',
    patch: patchOf(start, count),
    commentable: commentable ?? Array.from({ length: count }, (_, index) => start + index),
  }
}

/** The files of the pull request: two with a patch, and a lock file that GitHub gives none. */
function diffFiles(): FakeFile[] {
  return [
    fileOf('src/a.ts', 10, 3),
    fileOf('src/b.ts', 5, 2),
    { filename: 'package-lock.json', status: 'modified', commentable: [] },
  ]
}

function stateOf(changes: Partial<FakeGitHubState> = {}): FakeGitHubState {
  return {
    pull: { state: 'open', head: HEAD },
    files: diffFiles(),
    issueComments: [],
    reviewComments: [],
    reviews: [],
    ...changes,
  }
}

const fingerprintOf = (number: number): string => `${number.toString(16).padStart(16, '0')}:1`

/** A kept finding of the `security` profile, `high` unless `changes` says otherwise, on `src/a.ts` line 10. */
function found(number: number, changes: Partial<Verdict> = {}): Verdict {
  return {
    ...SQL,
    id: number.toString(16).padStart(12, '0'),
    fingerprint: fingerprintOf(number),
    file: 'src/a.ts',
    line: 10,
    ...changes,
  }
}

/** A finding the panel left undecided: it has no confidence. */
const unreviewed = (number: number, changes: Partial<Verdict> = {}): Verdict => found(number, { confidence: undefined, keptVotes: 1, ...changes })

/** The review's result: `security` gates at `high`, `style` never does, and the three files of the diff are covered. */
function resultOf(kept: Verdict[], left: Verdict[] = []): QuorumResult {
  const { security } = reportMeta().profiles
  const coverage = [
    'src/a.ts',
    'src/b.ts',
    'package-lock.json',
    'src/gone.ts',
  ].map(file => ({ file, status: 'reviewed' as const }))
  return reportResult({
    kept,
    unreviewed: left,
    discarded: [],
    meta: {
      profiles: {
        security: { ...security, coverage },
        style: {
          ...security,
          failOn: 'none',
          gating: false,
          coverage,
        },
      },
      incomplete: [],
      leftOut: [],
      flags: [],
      // A finding a scanner gave names the report it came from.
      context: SCANNED_CONTEXT,
    },
  })
}

function workOf(kept: Verdict[], left: Verdict[] = []): ResultWork {
  const view = publicView(resultOf(kept, left))
  return {
    kind: 'result',
    view,
    outcome: outcome(view),
  }
}

const NO_RESULT: PostWork = { kind: 'no-result' }

/** The payload's comments for these findings, in the order given. */
function commentsOf(work: ResultWork, ...numbers: number[]): ActionComment[] {
  const all = actionComments(work.view).map(({ comment }) => comment)
  return numbers.map((number) => {
    const comment = all.find(({ fingerprint }) => fingerprint === fingerprintOf(number))
    if (comment === undefined) throw new Error(`no comment for finding ${number}`)
    return comment
  })
}

const summaryOf = (work: ResultWork): string => actionPayload(work.view, work.outcome).summary

/** The body of the summary comment: the payload's summary, a blank line, and the status block. */
const summaryBody = (work: ResultWork, counts: PostCounts): string => `${summaryOf(work)}\n\n${statusBlock(HEAD, counts)}`

function counted(inReview: number, onFile: number, alreadyPosted: number, summaryAlone: number): PostCounts {
  return {
    inReview,
    onFile,
    alreadyPosted,
    summaryAlone,
  }
}

/** A request the post sent, as the specs compare it. */
interface Sent {
  readonly method: string
  readonly path: string
  readonly body: unknown
}

const read = (path: string): Sent => ({ method: 'GET', path, body: undefined })
const write = (method: 'POST' | 'PATCH', path: string, body: unknown): Sent => ({ method, path, body })

function lineOf(comment: ActionComment): object {
  return {
    path: comment.path,
    line: comment.line,
    side: 'RIGHT',
    body: comment.body,
  }
}

/** The review of `comments`, as GitHub is asked for it. */
function reviewOf(comments: readonly ActionComment[], summary: 'both' | 'lines' = 'both'): Sent {
  return write('POST', `${PULL}/reviews`, {
    commit_id: HEAD,
    event: 'COMMENT',
    body: reviewBody(HEAD, comments.length, summary),
    comments: comments.map(lineOf),
  })
}

/** One comment of a review, sent alone. */
function singleOf(comment: ActionComment): Sent {
  return write('POST', `${PULL}/comments`, {
    commit_id: HEAD,
    ...lineOf(comment),
  })
}

/** A comment on a file. */
function onFileOf(comment: ActionComment): Sent {
  return write('POST', `${PULL}/comments`, {
    commit_id: HEAD,
    path: comment.path,
    subject_type: 'file',
    body: comment.body,
  })
}

const createSummary = (body: string): Sent => write('POST', `${REPO}/issues/1/comments`, { body })
const updateSummary = (id: number, body: string): Sent => write('PATCH', `${REPO}/issues/comments/${id}`, { body })

/** The four reads of a run that posts line comments and a summary. */
const READS: Sent[] = [
  read(GET_PULL),
  read(GET_ISSUE_COMMENTS),
  read(GET_REVIEW_COMMENTS),
  read(GET_FILES),
]

const sentBy = (github: FakeGitHub, from = 0): Sent[] => github.requests.slice(from).map(({ method, path, body }) => ({ method, path, body }))

interface Setup {
  readonly github: FakeGitHub
  readonly state: FakeGitHubState
  readonly time: ReturnType<typeof fakeGitHubTime>
  readonly waits: WaitRecord[]
  readonly abort: AbortController
  readonly options: PostOptions
  readonly post: (work: PostWork) => Promise<PostRecord>
}

/** Moves the fake clock by `ms`, as a wait or a slow reply would: a timer of its own, and the clock's own way to fire it. */
function elapse(time: ReturnType<typeof fakeGitHubTime>, ms: number): void {
  time.clock.timer(ms, () => {})
  time.clock.fireNext()
}

/**
 * A post on a fake GitHub. `elapse` makes the waits the client announces pass on the fake clock, which `fakeGitHubTime`'s pause
 * leaves still, so that a write that is tried again meets the gap of a clock that has moved.
 */
async function setup(config: { state?: FakeGitHubState, options?: Partial<PostOptions>, elapse?: boolean } = {}): Promise<Setup> {
  const state = config.state ?? stateOf()
  const github = fakeGitHub(state)
  const server = await fakeJsonServer(github.handle)
  closers.push(server.close)
  const time = fakeGitHubTime()
  const abort = new AbortController()
  const waits: WaitRecord[] = []
  const options: PostOptions = {
    apiUrl: server.url,
    token: TOKEN,
    userAgent: 'quorum/0.0.0-test',
    time,
    deadlineMs: 3_600_000,
    signal: abort.signal,
    onWait: (wait) => {
      waits.push(wait)
      if (config.elapse === true) elapse(time, wait.ms)
    },
    repository: 'example/project',
    pull: 1,
    head: HEAD,
    author: AUTHOR,
    comments: 'both',
    maxComments: 25,
    dryRun: false,
    ...config.options,
  }
  return {
    github,
    state,
    time,
    waits,
    abort,
    options,
    post: async work => post(options, work),
  }
}

/** A reply the spec settles: the request stays held at the fake until `release`. */
function held(reply: FakeReply): { readonly reply: Promise<FakeReply>, readonly release: () => void } {
  let release = (): void => {}
  const promise = new Promise<FakeReply>((resolve) => {
    release = () => resolve(reply)
  })
  return { reply: promise, release }
}

async function stopOf(promise: Promise<unknown>): Promise<PostStopped> {
  const error = await promise.then(() => undefined, (thrown: unknown) => thrown)
  expect(error).toBeInstanceOf(PostStopped)
  return error as PostStopped
}

/** A summary comment of `login`, as an earlier run left it. */
function summaryComment(id: number, login: string | null = AUTHOR, body = `${SUMMARY_MARKER}\nan older summary`): FakeComment {
  return {
    id,
    user: login === null
      ? null
      : { login },
    body,
  }
}

/** A review comment of `login` that holds a finding's marker, the way the post wrote it. */
function markedComment(id: number, number: number, login: string | null = AUTHOR, changes: Partial<FakeReviewComment> = {}): FakeReviewComment {
  return {
    id,
    user: login === null
      ? null
      : { login },
    body: `${findingMarker(fingerprintOf(number))}\n**HIGH** an earlier comment`,
    path: 'src/a.ts',
    line: 10,
    ...changes,
  }
}

/** A review comment GitHub no longer shows on a line: its `line` is `null`. */
const outdated = (comment: FakeReviewComment): FakeReviewComment => ({ ...comment, line: null } as unknown as FakeReviewComment)

describe('the summary comment', () => {
  it('creates the summary after the review: the payload\'s summary, a blank line, then the status block', async () => {
    const run = await setup()
    const work = workOf([
      found(1),
      found(2, { line: 11 }),
    ])
    const counts = counted(2, 0, 0, 0)
    await expect(run.post(work)).resolves.toEqual({
      kind: 'posted',
      head: HEAD,
      dryRun: false,
      summary: 'created',
      counts,
      otherSummaries: 0,
      author: AUTHOR,
      asAuthor: true,
    })
    const body = summaryBody(work, counts)
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf(commentsOf(work, 1, 2)),
      createSummary(body),
    ])
    expect(run.state.reviews).toEqual([
      {
        id: 1,
        commit_id: HEAD,
        body: 'quorum: 2 findings on lines of 7b2e4d0. The summary comment lists every finding.',
      },
    ])
    expect(run.state.reviewComments.map(({ path, line, body }) => ({ path, line, body }))).toEqual(commentsOf(work, 1, 2).map(({ path, line, body }) => ({ path, line, body })))
    expect(run.state.issueComments).toEqual([
      summaryComment(4, AUTHOR, body),
    ])
    expect(run.time.paused).toEqual([1000])
    expect(run.waits).toEqual([])
  })

  it('posts the summary, a blank line, the status block and nothing else, so `---` is a rule and no heading\'s underline', async () => {
    const run = await setup()
    const work = workOf([
      found(1),
    ])
    await run.post(work)
    const [created] = run.state.issueComments
    expect(created!.body).toBe(`${summaryOf(work)}\n\n---\n<sub>Posted for \`7b2e4d0\`: 1 line comment in a review, 0 already posted on this pull request, 0 on its file, 0 in this summary alone.</sub>`)
    expect(created!.body.startsWith(`${SUMMARY_MARKER}\n`)).toBe(true)
    expect(created!.body.endsWith('\n')).toBe(false)
  })

  it('updates the summary in place on a second run, which posts no line comment again', async () => {
    const run = await setup()
    const work = workOf([
      found(1),
      found(2, { line: 11 }),
    ])
    await run.post(work)
    const [{ id }] = run.state.issueComments as [FakeComment]
    const from = run.github.requests.length
    await expect(run.post(work)).resolves.toEqual({
      kind: 'posted',
      head: HEAD,
      dryRun: false,
      summary: 'updated',
      counts: counted(0, 0, 2, 0),
      otherSummaries: 0,
      author: AUTHOR,
      asAuthor: true,
    })
    expect(sentBy(run.github, from)).toEqual([
      ...READS,
      updateSummary(id, summaryBody(work, counted(0, 0, 2, 0))),
    ])
    expect(run.state.issueComments).toHaveLength(1)
    expect(run.state.reviews).toHaveLength(1)
    expect(run.state.reviewComments).toHaveLength(2)
  })

  it('sends no review for a push with nothing new, and updates the summary', async () => {
    const run = await setup({
      state: stateOf({
        issueComments: [
          summaryComment(7),
        ],
        reviewComments: [
          markedComment(8, 1),
          markedComment(9, 2, AUTHOR, { line: 11 }),
        ],
      }),
    })
    const work = workOf([
      found(1),
      found(2, { line: 11 }),
    ])
    await expect(run.post(work)).resolves.toMatchObject({
      kind: 'posted',
      summary: 'updated',
      counts: counted(0, 0, 2, 0),
    })
    expect(sentBy(run.github)).toEqual([
      ...READS,
      updateSummary(7, summaryBody(work, counted(0, 0, 2, 0))),
    ])
    expect(run.state.reviews).toEqual([])
    expect(run.time.paused).toEqual([])
  })

  it('updates the oldest summary of the author, counts the others, and takes no other login\'s, no null user\'s and no comment whose marker is not its first line', async () => {
    const run = await setup({
      state: stateOf({
        issueComments: [
          summaryComment(9),
          summaryComment(2, 'someone-else'),
          summaryComment(3, null),
          summaryComment(4, AUTHOR, `a line first\n${SUMMARY_MARKER}`),
          summaryComment(6),
          summaryComment(5, AUTHOR, `${SUMMARY_MARKER} and more words`),
          summaryComment(11),
        ],
      }),
    })
    const work = workOf([
      found(1),
    ])
    await expect(run.post(work)).resolves.toMatchObject({ summary: 'updated', otherSummaries: 2 })
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf(commentsOf(work, 1)),
      updateSummary(6, summaryBody(work, counted(1, 0, 0, 0))),
    ])
  })

  it('finds a summary whose first line ends in a carriage return, as an edit in the web form leaves it, and updates it', async () => {
    const run = await setup({
      state: stateOf({
        issueComments: [
          summaryComment(7, AUTHOR, `${SUMMARY_MARKER}${CR}\nan older summary${CR}\nedited by a person`),
        ],
      }),
    })
    const work = workOf([
      found(1),
    ])
    await expect(run.post(work)).resolves.toMatchObject({ summary: 'updated', otherSummaries: 0 })
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf(commentsOf(work, 1)),
      updateSummary(7, summaryBody(work, counted(1, 0, 0, 0))),
    ])
  })
})

describe('a finding already posted', () => {
  it('finds a fingerprint on the third page and posts it no more', async () => {
    const filler = Array.from({ length: 250 }, (_, index): FakeReviewComment => ({
      id: index + 1,
      user: { login: 'someone' },
      body: `a remark ${index + 1}`,
      path: 'src/a.ts',
      line: 10,
    }))
    // An outdated comment of an earlier push on the third page, and a comment on a file on the second.
    filler[204] = outdated(markedComment(205, 1))
    filler[149] = markedComment(150, 2, AUTHOR, { line: undefined, subject_type: 'file' })
    const run = await setup({
      state: stateOf({ reviewComments: filler }),
    })
    const work = workOf([
      found(1),
      found(2, { line: 11 }),
      found(3, { line: 12 }),
    ])
    await expect(run.post(work)).resolves.toMatchObject({
      kind: 'posted',
      counts: counted(1, 0, 2, 0),
    })
    expect(sentBy(run.github)).toEqual([
      read(GET_PULL),
      read(GET_ISSUE_COMMENTS),
      read(GET_REVIEW_COMMENTS),
      read(`${PULL}/comments?per_page=100&page=2`),
      read(`${PULL}/comments?per_page=100&page=3`),
      read(GET_FILES),
      reviewOf(commentsOf(work, 3)),
      createSummary(summaryBody(work, counted(1, 0, 2, 0))),
    ])
  })

  it('ignores a marker another login wrote', async () => {
    const run = await setup({
      state: stateOf({
        reviewComments: [
          markedComment(1, 1, 'someone-else'),
          markedComment(2, 2, null),
          markedComment(3, 3, AUTHOR, { body: `a line first\n${findingMarker(fingerprintOf(3))}` }),
        ],
      }),
    })
    const work = workOf([
      found(1),
      found(2, { line: 11 }),
      found(3, { line: 12 }),
    ])
    await expect(run.post(work)).resolves.toMatchObject({
      counts: counted(3, 0, 0, 0),
    })
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf(commentsOf(work, 1, 2, 3)),
      createSummary(summaryBody(work, counted(3, 0, 0, 0))),
    ])
  })

  it('finds a marker whose first line ends in a carriage return, as an edit in the web form leaves it', async () => {
    const run = await setup({
      state: stateOf({
        reviewComments: [
          markedComment(1, 1, AUTHOR, { body: `${findingMarker(fingerprintOf(1))}${CR}\n**HIGH** edited by a person${CR}\nand more` }),
        ],
      }),
    })
    const work = workOf([
      found(1),
      found(2, { line: 11 }),
    ])
    await expect(run.post(work)).resolves.toMatchObject({
      counts: counted(1, 0, 1, 0),
    })
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf(commentsOf(work, 2)),
      createSummary(summaryBody(work, counted(1, 0, 1, 0))),
    ])
  })
})

describe('what is posted', () => {
  it('posts the findings of the profiles and the levels asked for, and leaves the others in the summary', async () => {
    const run = await setup({
      options: {
        profiles: new Set(['security']),
        confidences: new Set<ActionComment['confidence']>(['high', 'medium']),
      },
    })
    const work = workOf([
      found(1),
      found(2, { line: 11, confidence: 'medium', keptVotes: 2 }),
      found(3, { line: 12, profile: 'style' }),
    ], [
      unreviewed(4, { file: 'src/b.ts', line: 5 }),
    ])
    await expect(run.post(work)).resolves.toMatchObject({
      counts: counted(2, 0, 0, 2),
    })
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf(commentsOf(work, 1, 2)),
      createSummary(summaryBody(work, counted(2, 0, 0, 2))),
    ])
  })

  it('posts at most --max-comments, the findings that fail their profile first, then high, unreviewed, medium and low', async () => {
    const run = await setup({
      options: { maxComments: 3 },
    })
    const work = workOf([
      found(1, { confidence: 'medium', keptVotes: 2 }),
      found(2, { line: 11, profile: 'style' }),
      found(3, { line: 12 }),
      found(5, {
        file: 'src/b.ts',
        line: 6,
        confidence: 'low',
        keptVotes: 1,
      }),
    ], [
      unreviewed(4, { file: 'src/b.ts', line: 5 }),
    ])
    await expect(run.post(work)).resolves.toMatchObject({
      counts: counted(3, 0, 0, 2),
    })
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf(commentsOf(work, 3, 2, 4)),
      createSummary(summaryBody(work, counted(3, 0, 0, 2))),
    ])
  })

  it('posts a line outside every hunk, and a finding about a file, on the file, after the review', async () => {
    const run = await setup()
    const work = workOf([
      found(1),
      found(2, { line: 40 }),
      foundByScanner(found(3, { file: 'package-lock.json', line: 300 }), { fileLevel: true }),
    ])
    await expect(run.post(work)).resolves.toMatchObject({
      counts: counted(1, 2, 0, 0),
    })
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf(commentsOf(work, 1)),
      onFileOf(commentsOf(work, 3)[0]!),
      onFileOf(commentsOf(work, 2)[0]!),
      createSummary(summaryBody(work, counted(1, 2, 0, 0))),
    ])
    expect(run.state.reviewComments.filter(({ subject_type: subject }) => subject === 'file').map(({ path, line }) => [path, line])).toEqual([
      ['package-lock.json', undefined],
      ['src/a.ts', undefined],
    ])
    expect(run.time.paused).toEqual([1000, 1000, 1000])
  })

  it('leaves a finding of a file the pull request does not list, and one the payload did not place, in the summary alone', async () => {
    const run = await setup()
    const work = workOf([
      found(1, { file: 'src/gone.ts' }),
      found(2, { file: 'src/elsewhere.ts' }),
    ])
    await expect(run.post(work)).resolves.toMatchObject({
      counts: counted(0, 0, 0, 2),
    })
    expect(sentBy(run.github)).toEqual([
      ...READS,
      createSummary(summaryBody(work, counted(0, 0, 0, 2))),
    ])
  })
})

describe('what GitHub refuses', () => {
  it('leaves a refused comment on a file in the summary alone', async () => {
    const run = await setup()
    run.github.failNext('reviewComment', {
      status: 422,
      body: { message: 'Validation Failed' },
    })
    const work = workOf([
      found(1, { line: 40 }),
    ])
    await expect(run.post(work)).resolves.toMatchObject({
      summary: 'created',
      counts: counted(0, 0, 0, 1),
    })
    expect(sentBy(run.github)).toEqual([
      ...READS,
      onFileOf(commentsOf(work, 1)[0]!),
      createSummary(summaryBody(work, counted(0, 0, 0, 1))),
    ])
    expect(run.state.reviewComments).toEqual([])
    expect(run.time.paused).toEqual([1000])
  })

  it('posts the comments of a refused review one by one: two are taken, one is refused to its file', async () => {
    // The patch shows lines 10 to 12, and GitHub takes 10 and 11 only: it refuses the whole review for the third.
    const run = await setup({
      state: stateOf({
        files: [
          fileOf('src/a.ts', 10, 3, [10, 11]),
          ...diffFiles().slice(1),
        ],
      }),
    })
    const work = workOf([
      found(1),
      found(2, { line: 11 }),
      found(3, { line: 12 }),
    ])
    const [first, second, third] = commentsOf(work, 1, 2, 3) as [ActionComment, ActionComment, ActionComment]
    await expect(run.post(work)).resolves.toMatchObject({
      summary: 'created',
      counts: counted(2, 1, 0, 0),
    })
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf([first, second, third]),
      singleOf(first),
      singleOf(second),
      singleOf(third),
      onFileOf(third),
      createSummary(summaryBody(work, counted(2, 1, 0, 0))),
    ])
    expect(run.state.reviews).toEqual([])
    expect(run.state.reviewComments.map(({ line, subject_type: subject }) => [line, subject])).toEqual([
      [10, undefined],
      [11, undefined],
      [undefined, 'file'],
    ])
    expect(run.time.paused).toEqual([1000, 1000, 1000, 1000, 1000])
  })

  it('does not cut a summary GitHub refuses: the 422 stops the post at the summary comment, with what was posted', async () => {
    const run = await setup()
    run.github.failNext('issueComment', {
      status: 422,
      body: { message: 'Validation Failed' },
    })
    const work = workOf([
      found(1),
    ])
    const stop = await stopOf(run.post(work))
    expect(stop.failure).toMatchObject({ step: 'summary comment', code: 'http', status: 422 })
    expect(stop.message).toBe('summary comment: http 422')
    expect(stop.posted).toEqual({ inReview: 1, onFile: 0 })
    expect(stoppedLines(stop)).toEqual([
      'quorum post stopped at the summary comment (http 422): GitHub did not take it as sent',
      'posted on 7b2e4d0 before the stop: 1 line comment in a review, 0 on its file',
    ])
    // The body went whole, once, and no smaller one followed it.
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf(commentsOf(work, 1)),
      createSummary(summaryBody(work, counted(1, 0, 0, 0))),
    ])
  })
})

describe('a write that fails halfway', () => {
  it('never sends a POST twice after a 5xx', async () => {
    const run = await setup()
    run.github.failNext('review', {
      status: 502,
      body: { message: 'BODY-MARKER' },
    })
    const work = workOf([
      found(1),
    ])
    const stop = await stopOf(run.post(work))
    expect(stop).toMatchObject({
      head: HEAD,
      deadlineMs: 3_600_000,
      posted: undefined,
      message: 'review: http 502',
    })
    expect(stop.failure).toBeInstanceOf(GitHubFailure)
    expect(stop.failure).toMatchObject({ step: 'review', code: 'http', status: 502 })
    expect(stoppedLines(stop)).toEqual([
      'quorum post stopped at the review (http 502): GitHub failed: a re-run finishes the post',
      'GitHub may have taken the review all the same: a re-run finds it and posts nothing twice',
    ])
    expect(JSON.stringify([
      stop.message,
      stoppedLines(stop),
      run.waits,
    ])).not.toContain('BODY-MARKER')
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf(commentsOf(work, 1)),
    ])
    expect(run.state.reviews).toEqual([])
    expect(run.state.issueComments).toEqual([])
    expect(run.time.paused).toEqual([])
    expect(run.waits).toEqual([])
  })

  it.each<[string, FakeReply]>([
    [
      'a 502',
      {
        status: 502,
        body: { message: 'Bad Gateway' },
      },
    ],
    [
      'a dropped connection',
      { drop: true },
    ],
    [
      'a reply of another shape',
      { status: 200, body: {} },
    ],
  ])('posts nothing twice on a re-run after a review GitHub took and answered with %s', async (_name, reply) => {
    const run = await setup()
    run.github.loseNext('review', reply)
    const work = workOf([
      found(1),
      found(2),
    ])
    const stop = await stopOf(run.post(work))
    expect(stop).toMatchObject({
      failure: { step: 'review' },
      posted: undefined,
    })
    expect(stoppedLines(stop).at(-1)).toBe('GitHub may have taken the review all the same: a re-run finds it and posts nothing twice')
    expect(run.state.reviewComments).toHaveLength(2)
    expect(run.state.issueComments).toEqual([])

    await expect(run.post(work)).resolves.toMatchObject({
      kind: 'posted',
      summary: 'created',
      counts: counted(0, 0, 2, 0),
    })
    expect(run.state.reviews).toHaveLength(1)
    expect(run.state.reviewComments).toHaveLength(2)
    expect(run.state.issueComments).toHaveLength(1)
  })

  it('leaves one summary comment on a re-run after a summary GitHub took and answered with a 502', async () => {
    const run = await setup()
    run.github.loseNext('issueComment', { status: 502 })
    const work = workOf([
      found(1),
    ])
    const stop = await stopOf(run.post(work))
    expect(stoppedLines(stop)).toEqual([
      'quorum post stopped at the summary comment (http 502): GitHub failed: a re-run finishes the post',
      'posted on 7b2e4d0 before the stop: 1 line comment in a review, 0 on its file',
      'GitHub may have taken the summary comment all the same: a re-run finds it and posts nothing twice',
    ])

    await expect(run.post(work)).resolves.toMatchObject({ summary: 'updated', otherSummaries: 0 })
    expect(run.state.issueComments).toHaveLength(1)
    expect(run.state.reviewComments).toHaveLength(1)
  })

  it('waits a 403 retry-after, then posts', async () => {
    const run = await setup()
    run.github.failNext('review', {
      status: 403,
      headers: { 'retry-after': '7' },
    })
    const work = workOf([
      found(1),
    ])
    await expect(run.post(work)).resolves.toMatchObject({
      kind: 'posted',
      summary: 'created',
      counts: counted(1, 0, 0, 0),
    })
    expect(run.waits).toEqual([
      {
        reason: 'rate-limit',
        ms: 7000,
        attempt: 1,
        of: 4,
        code: 'rate-limited 403',
      },
    ])
    // The fake clock stands still in a pause, so each write after the wait owes the second between writes in full.
    expect(run.time.paused).toEqual([7000, 1000, 1000])
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf(commentsOf(work, 1)),
      reviewOf(commentsOf(work, 1)),
      createSummary(summaryBody(work, counted(1, 0, 0, 0))),
    ])
    expect(run.state.reviews).toHaveLength(1)
  })

  it('stops rate-limited when the reset is past the deadline, with no wait', async () => {
    const run = await setup({
      options: { deadlineMs: 30_000 },
    })
    run.github.failNext('review', {
      status: 403,
      headers: {
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(DATE_MS / 1000 + 90),
      },
    })
    const work = workOf([
      found(1),
    ])
    const stop = await stopOf(run.post(work))
    expect(stop).toMatchObject({ head: HEAD, deadlineMs: 30_000, posted: undefined })
    expect(stop.failure).toMatchObject({ step: 'review', code: 'rate-limited', status: 403 })
    expect(stoppedLines(stop)).toEqual(['quorum post stopped at the review (rate-limited): GitHub\'s rate limit lasted past four waits, or past the deadline: a re-run finishes the post'])
    expect(run.time.paused).toEqual([])
    expect(run.waits).toEqual([])
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf(commentsOf(work, 1)),
    ])
  })

  it.each([
    [
      'a 429 that states nothing',
      { status: 429 },
      60_000,
      'rate-limited 429',
    ],
    [
      'x-ratelimit-remaining: 0 with a reset 90 s after the date header',
      {
        status: 403,
        headers: {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(DATE_MS / 1000 + 90),
        },
      },
      90_000,
      'rate-limited 403',
    ],
  ])('waits out a rate limit on a read (%s) and reads on', async (_name, reply, ms, code) => {
    const run = await setup()
    run.github.failNext('files', reply)
    const work = workOf([
      found(1),
    ])
    await expect(run.post(work)).resolves.toMatchObject({
      kind: 'posted',
      counts: counted(1, 0, 0, 0),
    })
    expect(run.waits).toEqual([
      {
        reason: 'rate-limit',
        ms,
        attempt: 1,
        of: 4,
        code,
      },
    ])
    expect(run.time.paused).toEqual([ms, 1000])
    expect(sentBy(run.github)).toEqual([
      ...READS,
      read(GET_FILES),
      reviewOf(commentsOf(work, 1)),
      createSummary(summaryBody(work, counted(1, 0, 0, 0))),
    ])
  })

  it('tries a read again after a 5xx', async () => {
    const run = await setup()
    const bad: FakeReply = {
      status: 502,
      body: { message: 'Bad Gateway' },
    }
    run.github.failNext('issueComments', bad, bad)
    const work = workOf([
      found(1),
    ])
    await expect(run.post(work)).resolves.toMatchObject({
      kind: 'posted',
      counts: counted(1, 0, 0, 0),
    })
    expect(run.waits.map(({ reason, ms, attempt, of, code }) => ({ reason, ms, attempt, of, code }))).toEqual([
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
    ])
    expect(sentBy(run.github)).toEqual([
      read(GET_PULL),
      read(GET_ISSUE_COMMENTS),
      read(GET_ISSUE_COMMENTS),
      read(GET_ISSUE_COMMENTS),
      read(GET_REVIEW_COMMENTS),
      read(GET_FILES),
      reviewOf(commentsOf(work, 1)),
      createSummary(summaryBody(work, counted(1, 0, 0, 0))),
    ])
    expect(run.time.paused).toEqual([250, 500, 1000])
  })

  it('stops at the deadline with the code deadline, naming the command\'s own', async () => {
    const run = await setup({
      options: { deadlineMs: 5000 },
    })
    const slow = held({ status: 200, body: {} })
    run.github.failNext('pull', slow.reply)
    const running = run.post(workOf([
      found(1),
    ]))
    await run.github.arrived(1)
    // The deadline's timer is the earliest of the request's two.
    run.time.clock.fireNext()
    const stop = await stopOf(running)
    slow.release()
    expect(stop).toMatchObject({
      head: HEAD,
      deadlineMs: 5000,
      posted: undefined,
      message: 'pull request read: deadline',
    })
    expect(stoppedLines(stop)).toEqual(['quorum post stopped at the pull request read (deadline): quorum post\'s deadline of 5.0s passed: a re-run finishes the post'])
    expect(sentBy(run.github)).toEqual([
      read(GET_PULL),
    ])
  })

  it('stops, with nothing written, when a page cannot be read', async () => {
    const run = await setup()
    run.github.failNext('files', {
      status: 404,
      body: { message: 'Not Found' },
    })
    const stop = await stopOf(run.post(workOf([
      found(1),
    ])))
    expect(stop.failure).toMatchObject({ step: 'files read', code: 'http', status: 404 })
    expect(stop.posted).toBeUndefined()
    expect(stoppedLines(stop)).toEqual(['quorum post stopped at the files read (http 404): not found: check GITHUB_REPOSITORY, and that the token reads its pull requests'])
    expect(sentBy(run.github)).toEqual(READS)
  })

  it('stops when the pull request is in a state it does not read', async () => {
    const run = await setup()
    run.github.failNext('pull', {
      status: 200,
      body: {
        state: 'merged',
        head: { sha: HEAD },
      },
    })
    const stop = await stopOf(run.post(workOf([
      found(1),
    ])))
    expect(stop.failure).toMatchObject({ step: 'pull request read', code: 'unreadable' })
    expect(sentBy(run.github)).toEqual([
      read(GET_PULL),
    ])
  })

  it('rethrows an abort, which no GitHub failure caused', async () => {
    const run = await setup()
    const slow = held({ status: 200, body: {} })
    run.github.failNext('pull', slow.reply)
    const running = run.post(workOf([
      found(1),
    ]))
    const reason = new Error('interrupted by the test')
    await run.github.arrived(1)
    run.abort.abort(reason)
    slow.release()
    await expect(running).rejects.toBe(reason)
    expect(sentBy(run.github)).toEqual([
      read(GET_PULL),
    ])
  })
})

describe('the second between two writes', () => {
  /** A summary comment of the author's, so that the last write is a PATCH, which is tried again after a failure. */
  const withSummary = (): FakeGitHubState => stateOf({
    issueComments: [
      summaryComment(4),
    ],
  })
  /** The six requests before the summary's PATCH: four reads and the review, then the PATCH is the sixth. */
  const PATCH_ARRIVED = 6

  it('measures the gap from the end of the failed write, in a clock that moved during it and after it', async () => {
    const run = await setup({
      state: withSummary(),
      elapse: true,
    })
    const slow = held({
      status: 502,
      body: { message: 'Bad Gateway' },
    })
    run.github.failNext('issueCommentUpdate', slow.reply)
    const work = workOf([
      found(1),
    ])
    const running = run.post(work)
    await run.github.arrived(PATCH_ARRIVED)
    // The PATCH's reply is 300 ms late: the write ends at 300 and not where it began.
    elapse(run.time, 300)
    slow.release()
    await expect(running).resolves.toMatchObject({ summary: 'updated' })
    // 1000 for the review before the PATCH; the retry's 250 ms wait, which the callback let pass; then 1000 less the 250 since the PATCH failed.
    expect(run.time.paused).toEqual([1000, 250, 750])
    expect(run.waits).toEqual([
      {
        reason: 'retry',
        ms: 250,
        attempt: 1,
        of: 3,
        code: 'http 502',
      },
    ])
    const body = summaryBody(work, counted(1, 0, 0, 0))
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf(commentsOf(work, 1)),
      updateSummary(4, body),
      updateSummary(4, body),
    ])
  })

  it('counts a write that timed out as a write that ended', async () => {
    const run = await setup({
      state: withSummary(),
      elapse: true,
    })
    const never = held({ status: 200, body: {} })
    run.github.failNext('issueCommentUpdate', never.reply)
    const work = workOf([
      found(1),
    ])
    const running = run.post(work)
    await run.github.arrived(PATCH_ARRIVED)
    // The request's 60 s end: the earliest of the two timers the PATCH armed.
    run.time.clock.fireNext()
    await expect(running).resolves.toMatchObject({ summary: 'updated' })
    never.release()
    expect(run.time.paused).toEqual([1000, 250, 750])
    expect(run.waits).toEqual([
      {
        reason: 'retry',
        ms: 250,
        attempt: 1,
        of: 3,
        code: 'timeout',
      },
    ])
    const body = summaryBody(work, counted(1, 0, 0, 0))
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf(commentsOf(work, 1)),
      updateSummary(4, body),
      updateSummary(4, body),
    ])
  })

  it('owes no second to a write tried again after a wait of more than a second', async () => {
    const run = await setup({ elapse: true })
    run.github.failNext('issueComment', {
      status: 429,
      headers: { 'retry-after': '7' },
    })
    const work = workOf([
      found(1),
    ])
    await expect(run.post(work)).resolves.toMatchObject({ summary: 'created' })
    // 1000 after the review, then the 7 s wait of the rate limit, and no gap for the second try of the summary.
    expect(run.time.paused).toEqual([1000, 7000])
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf(commentsOf(work, 1)),
      createSummary(summaryBody(work, counted(1, 0, 0, 0))),
      createSummary(summaryBody(work, counted(1, 0, 0, 0))),
    ])
    expect(run.state.issueComments).toHaveLength(1)
  })
})

describe('a pull request that moved on', () => {
  it.each(['closed', 'moved'] as const)('posts nothing on a %s pull request', async (kind) => {
    for (const work of [
      workOf([
        found(1),
      ]),
      NO_RESULT,
    ]) {
      const run = await setup({
        state: stateOf({
          pull: kind === 'closed'
            ? { state: 'closed', head: HEAD }
            : {
                state: 'open',
                head: 'b'.repeat(40),
              },
          issueComments: [
            summaryComment(3),
          ],
        }),
      })
      await expect(run.post(work)).resolves.toEqual({ kind, head: HEAD })
      expect(sentBy(run.github)).toEqual([
        read(GET_PULL),
      ])
      expect(run.state.reviews).toEqual([])
      expect(run.time.paused).toEqual([])
    }
  })
})

describe('--no-result', () => {
  it('creates the summary that says the review wrote no result, with no status block, after one read of the comments', async () => {
    const run = await setup()
    await expect(run.post(NO_RESULT)).resolves.toEqual({
      kind: 'no-result',
      head: HEAD,
      dryRun: false,
      summary: 'created',
      otherSummaries: 0,
      author: AUTHOR,
      asAuthor: true,
    })
    expect(sentBy(run.github)).toEqual([
      read(GET_PULL),
      read(GET_ISSUE_COMMENTS),
      createSummary(noResultSummary(HEAD)),
    ])
    const [created] = run.state.issueComments
    expect(created!.body).not.toContain('Posted for')
    expect(created!.body.startsWith(`${SUMMARY_MARKER}\n`)).toBe(true)
    expect(run.time.paused).toEqual([])
  })

  it('updates the oldest summary in place, and counts the author\'s others', async () => {
    const run = await setup({
      state: stateOf({
        issueComments: [
          summaryComment(8),
          summaryComment(3),
          summaryComment(5, 'someone-else'),
        ],
      }),
    })
    await expect(run.post(NO_RESULT)).resolves.toEqual({
      kind: 'no-result',
      head: HEAD,
      dryRun: false,
      summary: 'updated',
      otherSummaries: 1,
      author: AUTHOR,
      asAuthor: true,
    })
    expect(sentBy(run.github)).toEqual([
      read(GET_PULL),
      read(GET_ISSUE_COMMENTS),
      updateSummary(3, noResultSummary(HEAD)),
    ])
  })
})

describe('--comments', () => {
  it('lines: posts the review and no summary, and sends no request about an issue comment at all', async () => {
    const run = await setup({
      options: { comments: 'lines' },
    })
    const work = workOf([
      found(1),
      found(2, { line: 11 }),
    ])
    await expect(run.post(work)).resolves.toEqual({
      kind: 'posted',
      head: HEAD,
      dryRun: false,
      summary: 'none',
      counts: counted(2, 0, 0, 0),
      otherSummaries: 0,
      author: AUTHOR,
      asAuthor: true,
    })
    expect(sentBy(run.github)).toEqual([
      read(GET_PULL),
      read(GET_REVIEW_COMMENTS),
      read(GET_FILES),
      reviewOf(commentsOf(work, 1, 2), 'lines'),
    ])
    expect(run.github.requests.some(({ path }) => path.includes('/issues/'))).toBe(false)
    expect(run.state.reviews[0]!.body).toBe('quorum: 2 findings on lines of 7b2e4d0. The run\'s job summary lists every finding.')
    expect(run.state.issueComments).toEqual([])
  })

  it('summary: reads no file and sends no review, and the summary holds every finding', async () => {
    const run = await setup({
      options: { comments: 'summary' },
    })
    const work = workOf([
      found(1),
      found(2, { line: 11 }),
    ])
    await expect(run.post(work)).resolves.toMatchObject({
      kind: 'posted',
      summary: 'created',
      counts: counted(0, 0, 0, 2),
    })
    expect(sentBy(run.github)).toEqual([
      read(GET_PULL),
      read(GET_ISSUE_COMMENTS),
      createSummary(summaryBody(work, counted(0, 0, 0, 2))),
    ])
    expect(run.github.requests.some(({ path }) => path.includes('/files') || path.includes('/pulls/1/comments') || path.includes('/reviews'))).toBe(false)
    expect(run.state.reviews).toEqual([])
  })
})

describe('a token of another login than --author', () => {
  /** The post's `--author`, which is none of the logins the fake writes as. */
  const OTHER = 'someone-else'

  it('goes on to the end, and says the token posts as another login', async () => {
    const run = await setup({
      options: { author: OTHER },
    })
    const work = workOf([
      found(1),
      found(2, { line: 11 }),
    ])
    await expect(run.post(work)).resolves.toEqual({
      kind: 'posted',
      head: HEAD,
      dryRun: false,
      summary: 'created',
      counts: counted(2, 0, 0, 0),
      otherSummaries: 0,
      author: OTHER,
      asAuthor: false,
    })
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf(commentsOf(work, 1, 2)),
      createSummary(summaryBody(work, counted(2, 0, 0, 0))),
    ])
  })

  it('takes the same login in another case, since GitHub\'s logins do not tell cases apart', async () => {
    const run = await setup({
      options: {
        author: AUTHOR.toUpperCase(),
      },
    })
    await expect(run.post(workOf([
      found(1),
    ]))).resolves.toMatchObject({ summary: 'created', asAuthor: true })
  })

  it('finds the summary and the markers of the author in another case, since the next run looks them up by the login it is given', async () => {
    const run = await setup({
      state: stateOf({
        issueComments: [
          summaryComment(7, 'QUORUM-Bot'),
        ],
        reviewComments: [
          markedComment(8, 1, 'Quorum-BOT'),
        ],
      }),
    })
    const work = workOf([
      found(1),
      found(2, { line: 11 }),
    ])
    await expect(run.post(work)).resolves.toMatchObject({
      summary: 'updated',
      counts: counted(1, 0, 1, 0),
      asAuthor: true,
    })
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf(commentsOf(work, 2)),
      updateSummary(7, summaryBody(work, counted(1, 0, 1, 0))),
    ])
  })

  it('says it when only the review is by another login, and when only the summary is', async () => {
    const lines = await setup()
    lines.github.failNext('review', {
      status: 200,
      body: {
        id: 90,
        user: { login: 'someone-else' },
      },
    })
    await expect(lines.post(workOf([
      found(1),
    ]))).resolves.toMatchObject({ summary: 'created', asAuthor: false })
    const summary = await setup()
    summary.github.failNext('issueComment', {
      status: 201,
      body: {
        id: 91,
        user: { login: 'someone-else' },
      },
    })
    await expect(summary.post(workOf([
      found(1),
    ]))).resolves.toMatchObject({ summary: 'created', asAuthor: false })
  })

  it.each([
    [
      'no user',
      { id: 90 },
    ],
    [
      'a null user',
      { id: 90, user: null },
    ],
    [
      'a user with no login',
      { id: 90, user: {} },
    ],
    [
      'a login that is no text',
      {
        id: 90,
        user: { login: 7 },
      },
    ],
  ])('counts a reply with %s as another login, and goes on', async (_name, body) => {
    const run = await setup()
    run.github.failNext('review', { status: 200, body })
    const work = workOf([
      found(1),
    ])
    await expect(run.post(work)).resolves.toMatchObject({ summary: 'created', asAuthor: false })
    expect(sentBy(run.github)).toEqual([
      ...READS,
      reviewOf(commentsOf(work, 1)),
      createSummary(summaryBody(work, counted(1, 0, 0, 0))),
    ])
  })

  it('reads the login of an update of the summary, and of a summary that says the review wrote no result', async () => {
    const updated = await setup({
      state: stateOf({
        issueComments: [
          summaryComment(7),
        ],
      }),
    })
    updated.github.failNext('issueCommentUpdate', {
      status: 200,
      body: {
        id: 7,
        user: { login: 'someone-else' },
      },
    })
    await expect(updated.post(workOf([]))).resolves.toMatchObject({ summary: 'updated', asAuthor: false })
    const none = await setup()
    none.github.failNext('issueComment', {
      status: 201,
      body: { id: 91 },
    })
    await expect(none.post(NO_RESULT)).resolves.toEqual({
      kind: 'no-result',
      head: HEAD,
      dryRun: false,
      summary: 'created',
      otherSummaries: 0,
      author: AUTHOR,
      asAuthor: false,
    })
  })

  it('reads the login of the comments of a review GitHub refused, which go one by one and on their file', async () => {
    const run = await setup({
      state: stateOf({
        files: [
          fileOf('src/a.ts', 10, 3, [10]),
          ...diffFiles().slice(1),
        ],
      }),
    })
    run.github.failNext('reviewComment', {
      status: 201,
      body: {
        id: 90,
        user: { login: 'someone-else' },
      },
    })
    await expect(run.post(workOf([
      found(1),
      found(2, { line: 11 }),
    ]))).resolves.toMatchObject({
      counts: counted(1, 1, 0, 0),
      asAuthor: false,
    })
  })

  it('writes nothing in a dry run, so it checks nothing', async () => {
    const run = await setup({
      options: { author: OTHER, dryRun: true },
    })
    await expect(run.post(workOf([
      found(1),
    ]))).resolves.toMatchObject({ dryRun: true, asAuthor: true })
    await expect(run.post(NO_RESULT)).resolves.toMatchObject({ dryRun: true, asAuthor: true })
    expect(sentBy(run.github).every(({ method }) => method === 'GET')).toBe(true)
  })
})

describe('--dry-run', () => {
  it('reads the pull request, says what it would post, and sends no write and waits for no pacing', async () => {
    const run = await setup({
      state: stateOf({
        issueComments: [
          summaryComment(7),
        ],
      }),
      options: { dryRun: true },
    })
    const work = workOf([
      found(1),
      found(2, { line: 11 }),
      found(3, { line: 40 }),
    ])
    await expect(run.post(work)).resolves.toEqual({
      kind: 'posted',
      head: HEAD,
      dryRun: true,
      summary: 'updated',
      counts: counted(2, 1, 0, 0),
      otherSummaries: 0,
      author: AUTHOR,
      asAuthor: true,
    })
    expect(sentBy(run.github)).toEqual(READS)
    expect(run.time.paused).toEqual([])
    expect(run.state.reviews).toEqual([])
    expect(run.state.reviewComments).toEqual([])
    expect(run.state.issueComments).toEqual([
      summaryComment(7),
    ])
  })

  it('says it would create the summary when there is none, and the no-result one too', async () => {
    const run = await setup({
      options: { dryRun: true },
    })
    await expect(run.post(workOf([]))).resolves.toMatchObject({
      kind: 'posted',
      dryRun: true,
      summary: 'created',
      counts: counted(0, 0, 0, 0),
    })
    await expect(run.post(NO_RESULT)).resolves.toEqual({
      kind: 'no-result',
      head: HEAD,
      dryRun: true,
      summary: 'created',
      otherSummaries: 0,
      author: AUTHOR,
      asAuthor: true,
    })
    expect(sentBy(run.github).every(({ method }) => method === 'GET')).toBe(true)
    expect(run.state.issueComments).toEqual([])
    expect(run.time.paused).toEqual([])
  })
})
