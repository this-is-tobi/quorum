import { describe, expect, it } from 'vitest'
import { HEAD_COMMIT } from '../testing/fixtures/github-event.ts'
import { RLO } from '../testing/markdown.ts'
import { GitHubFailure, MAX_PAGES } from './client.ts'
import type { FailureCode, PostStep, WaitRecord } from './client.ts'
import type { PostCounts } from './plan.ts'
import { noResultSummary, pagesLine, postedAsAnotherLogin, PostStopped, recordLines, reviewBody, statusBlock, stoppedLines, waitLine } from './words.ts'
import type { PostRecord } from './words.ts'

const SHORT = '4b1d0c3'
const AUTHOR = 'github-actions[bot]'
const COUNTS: PostCounts = {
  inReview: 2,
  onFile: 1,
  alreadyPosted: 3,
  summaryAlone: 4,
}
const ONE_EACH: PostCounts = {
  inReview: 1,
  onFile: 1,
  alreadyPosted: 1,
  summaryAlone: 1,
}
const DEADLINE_MS = 600_000

/** The line a failure of `step` stops the post with, for a post that posted nothing before it. */
function stopLine(step: PostStep, code: FailureCode, status?: number): string[] {
  return stoppedLines(new PostStopped({
    failure: new GitHubFailure(step, code, status),
    head: HEAD_COMMIT,
    deadlineMs: DEADLINE_MS,
    posted: undefined,
  }))
}

function posted(overrides: Partial<Extract<PostRecord, { kind: 'posted' }>> = {}): PostRecord {
  return {
    kind: 'posted',
    head: HEAD_COMMIT,
    dryRun: false,
    summary: 'created',
    counts: COUNTS,
    otherSummaries: 0,
    author: AUTHOR,
    asAuthor: true,
    ...overrides,
  }
}

describe('statusBlock', () => {
  it('says where each finding is, with the four counts in the order of the stderr line', () => {
    expect(statusBlock(HEAD_COMMIT, COUNTS)).toBe([
      '---',
      `<sub>Posted for \`${SHORT}\`: 2 line comments in a review, 3 already posted on this pull request, 1 on its file, 4 in this summary alone.</sub>`,
    ].join('\n'))
  })

  it('says one line comment in the singular and none in the plural', () => {
    expect(statusBlock(HEAD_COMMIT, ONE_EACH)).toContain(': 1 line comment in a review, 1 already posted')
    expect(statusBlock(HEAD_COMMIT, { ...ONE_EACH, inReview: 0 })).toContain(': 0 line comments in a review, 1 already posted')
  })

  it('names the commit by its seven first digits, in a code span', () => {
    expect(statusBlock('0123456789abcdef0123456789abcdef01234567', ONE_EACH)).toContain('Posted for `0123456`:')
  })
})

describe('reviewBody', () => {
  it('says how many findings sit on lines, and that the summary comment lists every one', () => {
    expect(reviewBody(HEAD_COMMIT, 3, 'both')).toBe(`quorum: 3 findings on lines of ${SHORT}. The summary comment lists every finding.`)
  })

  it('says one finding in the singular', () => {
    expect(reviewBody(HEAD_COMMIT, 1, 'both')).toBe(`quorum: 1 finding on lines of ${SHORT}. The summary comment lists every finding.`)
  })

  it('sends a reader to the job summary under --comments lines, which posts no summary comment', () => {
    expect(reviewBody(HEAD_COMMIT, 2, 'lines')).toBe(`quorum: 2 findings on lines of ${SHORT}. The run's job summary lists every finding.`)
    expect(reviewBody(HEAD_COMMIT, 1, 'lines')).toBe(`quorum: 1 finding on lines of ${SHORT}. The run's job summary lists every finding.`)
  })
})

describe('noResultSummary', () => {
  it('is the design\'s text, with the summary marker first', () => {
    expect(noResultSummary(HEAD_COMMIT)).toBe([
      '<!-- quorum:summary:v1 -->',
      '### quorum review',
      '',
      `**No result for \`${SHORT}\`:** the review ended before it wrote one, and the review job's log says why. A new push, or a re-run of the workflow, reviews the pull request again.`,
    ].join('\n'))
  })
})

describe('recordLines', () => {
  it('says a closed pull request got nothing', () => {
    expect(recordLines({ kind: 'closed', head: HEAD_COMMIT })).toEqual(['the pull request is closed: nothing was posted'])
  })

  it('says a pull request that moved past the head got nothing', () => {
    expect(recordLines({ kind: 'moved', head: HEAD_COMMIT })).toEqual([`the pull request has moved past ${SHORT}: nothing was posted`])
  })

  it.each([
    ['created', 'the summary posted'],
    ['updated', 'the summary updated'],
    ['none', undefined],
  ] as const)('says a post with its summary %s', (summary, words) => {
    const counts = '2 line comments in a review, 3 already posted, 1 on its file, 4 in the summary alone'
    expect(recordLines(posted({ summary }))).toEqual([
      words === undefined
        ? `posted on ${SHORT}: ${counts}`
        : `posted on ${SHORT}: ${words}, ${counts}`,
    ])
  })

  it.each([
    ['created', 'the summary to post'],
    ['updated', 'the summary to update'],
    ['none', undefined],
  ] as const)('says what a dry run would post, with its summary %s', (summary, words) => {
    const counts = '2 line comments in a review, 3 already posted, 1 on its file, 4 in the summary alone'
    expect(recordLines(posted({ dryRun: true, summary }))).toEqual([
      words === undefined
        ? `would post on ${SHORT}: ${counts}`
        : `would post on ${SHORT}: ${words}, ${counts}`,
    ])
  })

  it('counts one line comment in the singular and none in the plural', () => {
    expect(recordLines(posted({ counts: ONE_EACH }))).toEqual([`posted on ${SHORT}: the summary posted, 1 line comment in a review, 1 already posted, 1 on its file, 1 in the summary alone`])
    expect(recordLines(posted({
      counts: { ...ONE_EACH, inReview: 0 },
    }))).toEqual([`posted on ${SHORT}: the summary posted, 0 line comments in a review, 1 already posted, 1 on its file, 1 in the summary alone`])
  })

  it('says the other summary comments of the author it left as they are, after the posted line', () => {
    expect(recordLines(posted({ otherSummaries: 1 }))).toEqual([
      `posted on ${SHORT}: the summary posted, 2 line comments in a review, 3 already posted, 1 on its file, 4 in the summary alone`,
      `1 other summary comment of ${AUTHOR} left as they are`,
    ])
    expect(recordLines(posted({ otherSummaries: 2, dryRun: true })).at(-1)).toBe(`2 other summary comments of ${AUTHOR} left as they are`)
  })

  it('says no such line when the author has no other summary comment', () => {
    expect(recordLines(posted({ otherSummaries: 0 }))).toHaveLength(1)
  })

  it('shows a hidden character of the author as its label', () => {
    expect(recordLines(posted({ otherSummaries: 1, author: `a${RLO}b` })).at(-1)).toBe('1 other summary comment of a<U+202E>b left as they are')
  })

  it('says a post with no result said so on the pull request', () => {
    const base = {
      kind: 'no-result',
      head: HEAD_COMMIT,
      summary: 'created',
      otherSummaries: 0,
      author: AUTHOR,
      asAuthor: true,
    } as const
    expect(recordLines({ ...base, dryRun: false })).toEqual([`posted on ${SHORT}: the summary says the review wrote no result`])
    expect(recordLines({ ...base, dryRun: true })).toEqual([`would post on ${SHORT}: the summary that says the review wrote no result`])
    expect(recordLines({ ...base, dryRun: false, summary: 'updated' })).toEqual([`posted on ${SHORT}: the summary says the review wrote no result`])
  })

  it('says the other summary comments of the author under --no-result as under a result', () => {
    const record = {
      kind: 'no-result',
      head: HEAD_COMMIT,
      summary: 'updated',
      otherSummaries: 2,
      author: AUTHOR,
      asAuthor: true,
    } as const
    expect(recordLines({ ...record, dryRun: false })).toEqual([
      `posted on ${SHORT}: the summary says the review wrote no result`,
      `2 other summary comments of ${AUTHOR} left as they are`,
    ])
    expect(recordLines({ ...record, dryRun: true, otherSummaries: 1 })).toEqual([
      `would post on ${SHORT}: the summary that says the review wrote no result`,
      `1 other summary comment of ${AUTHOR} left as they are`,
    ])
  })
})

describe('a token of another login than --author', () => {
  const LINE = 'the token posts as another login than --author, so the next run cannot find what this one posted: set --author to the token\'s login'
  const noResult = {
    kind: 'no-result',
    head: HEAD_COMMIT,
    dryRun: false,
    summary: 'created',
    otherSummaries: 0,
    author: AUTHOR,
    asAuthor: false,
  } as const

  it('says so in one fixed line after the others, which quotes no login', () => {
    expect(recordLines(posted({ asAuthor: false }))).toEqual([
      `posted on ${SHORT}: the summary posted, 2 line comments in a review, 3 already posted, 1 on its file, 4 in the summary alone`,
      LINE,
    ])
    expect(recordLines(posted({ asAuthor: false, otherSummaries: 1 }))).toEqual([
      `posted on ${SHORT}: the summary posted, 2 line comments in a review, 3 already posted, 1 on its file, 4 in the summary alone`,
      `1 other summary comment of ${AUTHOR} left as they are`,
      LINE,
    ])
    expect(recordLines(noResult)).toEqual([
      `posted on ${SHORT}: the summary says the review wrote no result`,
      LINE,
    ])
    expect(LINE).not.toContain(AUTHOR)
  })

  it('says nothing of it when the token posts as the author', () => {
    expect(recordLines(posted())).toHaveLength(1)
    expect(recordLines({ ...noResult, asAuthor: true })).toHaveLength(1)
  })

  it('is no reason to fail unless a post was written under another login', () => {
    expect(postedAsAnotherLogin(posted({ asAuthor: false }))).toBe(true)
    expect(postedAsAnotherLogin(noResult)).toBe(true)
    expect(postedAsAnotherLogin(posted())).toBe(false)
    expect(postedAsAnotherLogin({ ...noResult, asAuthor: true })).toBe(false)
    expect(postedAsAnotherLogin({ kind: 'closed', head: HEAD_COMMIT })).toBe(false)
    expect(postedAsAnotherLogin({ kind: 'moved', head: HEAD_COMMIT })).toBe(false)
  })
})

describe('stoppedLines', () => {
  it.each([
    [401, 'the token was refused: check the token given as GITHUB_TOKEN'],
    [403, 'the token may not do this: the post job needs pull-requests: write, and GitHub refuses a comment on a locked conversation'],
    [404, 'not found: check GITHUB_REPOSITORY, and that the token reads its pull requests'],
    [410, 'not found: check GITHUB_REPOSITORY, and that the token reads its pull requests'],
    [422, 'GitHub did not take it as sent'],
    [300, 'a redirect, which quorum post does not follow: check the API URL'],
    [301, 'a redirect, which quorum post does not follow: check the API URL'],
    [307, 'a redirect, which quorum post does not follow: check the API URL'],
    [399, 'a redirect, which quorum post does not follow: check the API URL'],
    [400, 'GitHub failed: a re-run finishes the post'],
    [500, 'GitHub failed: a re-run finishes the post'],
    [502, 'GitHub failed: a re-run finishes the post'],
  ])('stops on http %i with its hint', (status, hint) => {
    expect(stopLine('review comment', 'http', status).at(0)).toBe(`quorum post stopped at the review comment (http ${status}): ${hint}`)
  })

  it.each([
    ['network', 'the connection to GitHub failed: a re-run finishes the post'],
    ['timeout', 'GitHub did not answer within a request\'s 60 seconds: a re-run finishes the post'],
    ['deadline', 'quorum post\'s deadline of 10m00s passed: a re-run finishes the post'],
    ['rate-limited', 'GitHub\'s rate limit lasted past four waits, or past the deadline: a re-run finishes the post'],
    ['unreadable', 'GitHub\'s reply is not one quorum post reads'],
    ['link', 'a page link left the API\'s origin, so quorum post stopped reading'],
  ] as const)('stops on %s with its hint', (code, hint) => {
    expect(stopLine('files read', code)).toEqual([`quorum post stopped at the files read (${code}): ${hint}`])
  })

  it('names a rate limit by its code alone, whatever its status', () => {
    expect(stopLine('summary comment', 'rate-limited', 429)).toEqual(['quorum post stopped at the summary comment (rate-limited): GitHub\'s rate limit lasted past four waits, or past the deadline: a re-run finishes the post'])
  })

  it('writes the deadline in the form every duration is', () => {
    const line = (deadlineMs: number): string[] => stoppedLines(new PostStopped({
      failure: new GitHubFailure('files read', 'deadline'),
      head: HEAD_COMMIT,
      deadlineMs,
      posted: undefined,
    }))
    expect(line(90_000)).toEqual(['quorum post stopped at the files read (deadline): quorum post\'s deadline of 1m30s passed: a re-run finishes the post'])
    expect(line(4_300)).toEqual(['quorum post stopped at the files read (deadline): quorum post\'s deadline of 4.3s passed: a re-run finishes the post'])
  })

  it.each([
    'pull request read',
    'issue comments read',
    'review comments read',
    'files read',
    'review',
    'review comment',
    'file comment',
    'summary comment',
  ] as const)('names the step %s as it is', (step) => {
    expect(stopLine(step, 'network')[0]).toBe(`quorum post stopped at the ${step} (network): the connection to GitHub failed: a re-run finishes the post`)
  })

  it.each([
    ['http', 500],
    ['http', 502],
    ['network', undefined],
    ['timeout', undefined],
    ['deadline', undefined],
    ['unreadable', undefined],
  ] as const)('says that GitHub may have taken a write that ended on %s %s', (code, status) => {
    for (const step of [
      'review',
      'review comment',
      'file comment',
      'summary comment',
    ] as const) {
      expect(stopLine(step, code, status).slice(1)).toEqual([`GitHub may have taken the ${step} all the same: a re-run finds it and posts nothing twice`])
    }
  })

  it.each([
    ['http', 307],
    ['http', 400],
    ['http', 403],
    ['http', 422],
    ['rate-limited', 429],
  ] as const)('says nothing of the kind when GitHub refused the write, on %s %i', (code, status) => {
    expect(stopLine('review', code, status)).toHaveLength(1)
  })

  it('says nothing of the kind of a read, which leaves nothing on the pull request', () => {
    for (const step of [
      'pull request read',
      'issue comments read',
      'review comments read',
      'files read',
    ] as const) {
      expect(stopLine(step, 'http', 502)).toHaveLength(1)
      expect(stopLine(step, 'network')).toHaveLength(1)
    }
  })

  it('says what was posted before the stop, on a second line', () => {
    const stop = new PostStopped({
      failure: new GitHubFailure('file comment', 'http', 502),
      head: HEAD_COMMIT,
      deadlineMs: DEADLINE_MS,
      posted: { inReview: 2, onFile: 1 },
    })
    expect(stoppedLines(stop)).toEqual([
      'quorum post stopped at the file comment (http 502): GitHub failed: a re-run finishes the post',
      `posted on ${SHORT} before the stop: 2 line comments in a review, 1 on its file`,
      'GitHub may have taken the file comment all the same: a re-run finds it and posts nothing twice',
    ])
  })

  it('says one line comment in the singular, and none in the plural', () => {
    const line = (inReview: number, onFile: number): string | undefined => stoppedLines(new PostStopped({
      failure: new GitHubFailure('summary comment', 'network'),
      head: HEAD_COMMIT,
      deadlineMs: DEADLINE_MS,
      posted: { inReview, onFile },
    })).at(1)
    expect(line(1, 0)).toBe(`posted on ${SHORT} before the stop: 1 line comment in a review, 0 on its file`)
    expect(line(0, 3)).toBe(`posted on ${SHORT} before the stop: 0 line comments in a review, 3 on its file`)
  })

  it('says nothing of a post that posted nothing', () => {
    for (const posted of [
      undefined,
      { inReview: 0, onFile: 0 },
    ]) {
      expect(stoppedLines(new PostStopped({
        failure: new GitHubFailure('review', 'http', 403),
        head: HEAD_COMMIT,
        deadlineMs: DEADLINE_MS,
        posted,
      }))).toHaveLength(1)
    }
  })

  it('says a list of too many pages as the line for it, whatever step read it', () => {
    expect(stopLine('files read', 'pages')).toEqual([
      pagesLine('files read'),
    ])
  })

  it('is a PostStopped that holds what it was given, and says its failure in its message', () => {
    const failure = new GitHubFailure('review', 'http', 422)
    const stop = new PostStopped({
      failure,
      head: HEAD_COMMIT,
      deadlineMs: DEADLINE_MS,
      posted: { inReview: 1, onFile: 0 },
    })
    expect(stop).toBeInstanceOf(Error)
    expect(stop.name).toBe('PostStopped')
    expect(stop.message).toBe('review: http 422')
    expect(stop).toMatchObject({
      failure,
      head: HEAD_COMMIT,
      deadlineMs: DEADLINE_MS,
      posted: { inReview: 1, onFile: 0 },
    })
  })
})

describe('waitLine', () => {
  it.each([
    [
      {
        reason: 'rate-limit',
        ms: 60_000,
        attempt: 1,
        of: 4,
        code: 'rate-limited 429',
      },
      'GitHub\'s rate limit: waiting 1m00s, then try 2 of 5',
    ],
    [
      {
        reason: 'rate-limit',
        ms: 1_500,
        attempt: 4,
        of: 4,
      },
      'GitHub\'s rate limit: waiting 1.5s, then try 5 of 5',
    ],
    [
      {
        reason: 'retry',
        ms: 900,
        attempt: 1,
        of: 3,
        code: 'http 502',
      },
      'GitHub failed (http 502): trying again in 0.9s, try 2 of 4',
    ],
    [
      {
        reason: 'retry',
        ms: 4_300,
        attempt: 3,
        of: 3,
        code: 'network',
      },
      'GitHub failed (network): trying again in 4.3s, try 4 of 4',
    ],
    [
      {
        reason: 'retry',
        ms: 125_000,
        attempt: 2,
        of: 3,
        code: 'timeout',
      },
      'GitHub failed (timeout): trying again in 2m05s, try 3 of 4',
    ],
  ] as Array<[WaitRecord, string]>)('says the wait %#', (wait, line) => {
    expect(waitLine(wait)).toBe(line)
  })

  it('leaves the code out of a retry that records none', () => {
    expect(waitLine({
      reason: 'retry',
      ms: 2_000,
      attempt: 1,
      of: 3,
    })).toBe('GitHub failed: trying again in 2.0s, try 2 of 4')
  })
})

describe('pagesLine', () => {
  it.each([
    ['issue comments read', 'issue comments'],
    ['review comments read', 'review comments'],
    ['files read', 'files'],
  ] as const)('names what %s found too many of', (step, things) => {
    expect(pagesLine(step)).toBe(`too many ${things} to read (over ${MAX_PAGES} pages): nothing was posted`)
    expect(pagesLine(step)).toContain('(over 50 pages)')
  })
})

describe('a text from outside', () => {
  const HIDDEN_HEAD = `4b1d0c${RLO}e5f7a9b2c4d6e8f0a1b3c5d7e9f102a3b`

  it('has its hidden characters shown as labels wherever the commit is named', () => {
    const named = [
      statusBlock(HIDDEN_HEAD, COUNTS),
      reviewBody(HIDDEN_HEAD, 2, 'both'),
      noResultSummary(HIDDEN_HEAD),
      ...recordLines({ kind: 'moved', head: HIDDEN_HEAD }),
      ...recordLines(posted({ head: HIDDEN_HEAD })),
      ...recordLines({
        kind: 'no-result',
        head: HIDDEN_HEAD,
        dryRun: true,
        summary: 'created',
        otherSummaries: 0,
        author: AUTHOR,
        asAuthor: true,
      }),
      ...stoppedLines(new PostStopped({
        failure: new GitHubFailure('review', 'network'),
        head: HIDDEN_HEAD,
        deadlineMs: DEADLINE_MS,
        posted: { inReview: 1, onFile: 1 },
      })).slice(1, 2),
    ]
    for (const text of named) {
      expect(text).toContain('4b1d0c<U+202E>')
      expect(text).not.toContain(RLO)
    }
  })

  it('has its hidden characters shown as labels in the code of a wait', () => {
    const line = waitLine({
      reason: 'retry',
      ms: 1_000,
      attempt: 1,
      of: 3,
      code: `http${RLO} 502`,
    })
    expect(line).toBe('GitHub failed (http<U+202E> 502): trying again in 1.0s, try 2 of 4')
  })
})

describe('every fixed word', () => {
  const failures: Array<[FailureCode, number | undefined]> = [
    ['http', 401],
    ['http', 403],
    ['http', 404],
    ['http', 422],
    ['http', 302],
    ['http', 503],
    ['network', undefined],
    ['timeout', undefined],
    ['deadline', undefined],
    ['rate-limited', 429],
    ['unreadable', undefined],
    ['link', undefined],
    ['pages', undefined],
  ]
  const printed = [
    ...recordLines({ kind: 'closed', head: HEAD_COMMIT }),
    ...recordLines({ kind: 'moved', head: HEAD_COMMIT }),
    ...recordLines(posted({ otherSummaries: 2 })),
    ...recordLines(posted({ dryRun: true, summary: 'none', otherSummaries: 1 })),
    ...recordLines(posted({ asAuthor: false })),
    ...recordLines({
      kind: 'no-result',
      head: HEAD_COMMIT,
      dryRun: false,
      summary: 'created',
      otherSummaries: 1,
      author: AUTHOR,
      asAuthor: true,
    }),
    ...failures.flatMap(([code, status]) => stoppedLines(new PostStopped({
      failure: new GitHubFailure('review', code, status),
      head: HEAD_COMMIT,
      deadlineMs: DEADLINE_MS,
      posted: { inReview: 1, onFile: 2 },
    }))),
    waitLine({
      reason: 'rate-limit',
      ms: 60_000,
      attempt: 1,
      of: 4,
    }),
    waitLine({
      reason: 'retry',
      ms: 1_000,
      attempt: 1,
      of: 3,
      code: 'http 500',
    }),
    pagesLine('issue comments read'),
    pagesLine('review comments read'),
    pagesLine('files read'),
  ]

  it('is ASCII, one line each, and holds no backtick on a line printed to stderr', () => {
    expect(printed.length).toBeGreaterThan(30)
    for (const line of printed) {
      expect(line).toMatch(/^[\x20-\x7E]+$/)
      expect(line).not.toContain('`')
    }
  })

  it('is ASCII on the pull request, and holds a backtick only in the commit\'s span', () => {
    const onThePullRequest = [
      ...statusBlock(HEAD_COMMIT, COUNTS).split('\n'),
      ...reviewBody(HEAD_COMMIT, 2, 'both').split('\n'),
      ...reviewBody(HEAD_COMMIT, 2, 'lines').split('\n'),
      ...noResultSummary(HEAD_COMMIT).split('\n'),
    ]
    for (const line of onThePullRequest) {
      expect(line).toMatch(/^[\x20-\x7E]*$/)
      expect(line.replaceAll(`\`${SHORT}\``, '')).not.toContain('`')
    }
    expect(onThePullRequest.filter(line => line.includes('`'))).toHaveLength(2)
  })
})
