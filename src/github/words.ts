/**
 * Every fixed word `quorum post` posts on a pull request and prints on stderr. A line is written from numbers, a short commit,
 * the author's login, a duration and these words, never from a word of a reply. A line printed, and the review's body, passes
 * `inertLine` whole; the commit the status block and the no-result summary name is in a `codeSpan`. So no text from outside
 * acts in a log or in a comment. The counts are in one order everywhere: in a review, already posted, on its file, in the
 * summary alone.
 */

import { durationText } from '../core/duration.ts'
import { codeSpan, inertLine } from '../core/sanitize.ts'
import { plural } from '../core/words.ts'
import { SHORT_COMMIT } from '../report/lines.ts'
import { SUMMARY_MARKER } from '../report/markdown.ts'
import { MAX_PAGES, mayHaveTaken, REQUEST_TIMEOUT_MS } from './client.ts'
import type { FailureCode, GitHubFailure, PostStep, WaitRecord } from './client.ts'
import type { PostCounts } from './plan.ts'

/** What a run of `quorum post` came to, for `recordLines` to say. */
export type PostRecord
  = | { readonly kind: 'closed' | 'moved', readonly head: string }
    | {
      readonly kind: 'posted'
      readonly head: string
      readonly dryRun: boolean
      readonly summary: 'created' | 'updated' | 'none'
      readonly counts: PostCounts
      /** The summary comments of the author besides the one posted or updated, which stay as they are. */
      readonly otherSummaries: number
      readonly author: string
      /** `false` when a reply of GitHub's did not say that the author wrote what it took: the token posts as another login. */
      readonly asAuthor: boolean
    }
    | {
      readonly kind: 'no-result'
      readonly head: string
      readonly dryRun: boolean
      readonly summary: 'created' | 'updated'
      readonly otherSummaries: number
      readonly author: string
      readonly asAuthor: boolean
    }

/**
 * A post that GitHub's failure ended: the failure, the commit it was posting on, the deadline the command ran under, which the
 * `deadline` failure names, and what was posted before it (`undefined` when nothing was). What was posted stands, and a re-run
 * finishes the post.
 */
export class PostStopped extends Error {
  readonly failure: GitHubFailure
  readonly head: string
  readonly deadlineMs: number
  readonly posted: Pick<PostCounts, 'inReview' | 'onFile'> | undefined

  constructor(fields: Pick<PostStopped, 'failure' | 'head' | 'deadlineMs' | 'posted'>) {
    super(fields.failure.message)
    this.name = 'PostStopped'
    this.failure = fields.failure
    this.head = fields.head
    this.deadlineMs = fields.deadlineMs
    this.posted = fields.posted
  }
}

/** The commit as every line names it: its first seven digits. */
function shortOf(head: string): string {
  return head.slice(0, SHORT_COMMIT)
}

/** The one line a reader of the pull request finds under the summary, which says where each finding is. */
export function statusBlock(head: string, counts: PostCounts): string {
  return [
    '---',
    `<sub>Posted for ${codeSpan(shortOf(head))}: ${plural(counts.inReview, 'line comment')} in a review, ${counts.alreadyPosted} already posted on this pull request, ${counts.onFile} on its file, ${counts.summaryAlone} in this summary alone.</sub>`,
  ].join('\n')
}

/** The body of the review that holds the line comments: where the full list of findings is, which depends on whether the run posts a summary comment. */
export function reviewBody(head: string, findings: number, comments: 'both' | 'lines'): string {
  const lists = comments === 'lines'
    ? 'The run\'s job summary'
    : 'The summary comment'
  return inertLine(`quorum: ${plural(findings, 'finding')} on lines of ${shortOf(head)}. ${lists} lists every finding.`)
}

/** The summary comment of a pull request whose review wrote no result: the marker first, so a later post finds it and updates it. */
export function noResultSummary(head: string): string {
  return [
    SUMMARY_MARKER,
    '### quorum review',
    '',
    `**No result for ${codeSpan(shortOf(head))}:** the review ended before it wrote one, and the review job's log says why. A new push, or a re-run of the workflow, reviews the pull request again.`,
  ].join('\n')
}

/** The line for a token that posts as another login than `--author`: it quotes no login, since the reply's is not ours to print. */
const ANOTHER_LOGIN = 'the token posts as another login than --author, so the next run cannot find what this one posted: set --author to the token\'s login'

const SUMMARY_WORDS = {
  done: { created: 'the summary posted', updated: 'the summary updated' },
  dryRun: { created: 'the summary to post', updated: 'the summary to update' },
} as const

function countsWords(counts: PostCounts): string {
  return `${plural(counts.inReview, 'line comment')} in a review, ${counts.alreadyPosted} already posted, ${counts.onFile} on its file, ${counts.summaryAlone} in the summary alone`
}

/** A record of a post that wrote to GitHub, or would have: it has a summary comment to name and the author's other ones to count. */
type Written = Extract<PostRecord, { kind: 'posted' | 'no-result' }>

function isWritten(record: PostRecord): record is Written {
  return record.kind === 'posted' || record.kind === 'no-result'
}

/** Whether what a post wrote is under another login than `--author`, so that a later run cannot find it: the run fails for it. */
export function postedAsAnotherLogin(record: PostRecord): boolean {
  return isWritten(record) && !record.asAuthor
}

/** The first line of a post that wrote to GitHub, or would have: what the summary comment did, then where every finding went. */
function postedLine(record: Written): string {
  const lead = `${record.dryRun
    ? 'would post'
    : 'posted'} on ${shortOf(record.head)}:`
  if (record.kind === 'no-result') {
    return `${lead} the summary ${record.dryRun
      ? 'that says'
      : 'says'} the review wrote no result`
  }
  const summary = record.summary === 'none'
    ? []
    : [SUMMARY_WORDS[record.dryRun
        ? 'dryRun'
        : 'done'][record.summary]]
  return `${lead} ${[
    ...summary,
    countsWords(record.counts),
  ].join(', ')}`
}

/** The lines a post's record is printed as, each for stderr: nothing was posted, or what was, and the author's other summary comments. */
export function recordLines(record: PostRecord): string[] {
  if (!isWritten(record)) {
    return [
      inertLine(record.kind === 'closed'
        ? 'the pull request is closed: nothing was posted'
        : `the pull request has moved past ${shortOf(record.head)}: nothing was posted`),
    ]
  }
  const lines = [
    postedLine(record),
  ]
  if (record.otherSummaries > 0) lines.push(`${plural(record.otherSummaries, 'other summary comment')} of ${record.author} left as they are`)
  if (!record.asAuthor) lines.push(ANOTHER_LOGIN)
  return lines.map(inertLine)
}

/** The hint of a failure, which says what to do about it, by its code and, for an HTTP failure, its status. */
function hintOf(code: Exclude<FailureCode, 'pages'>, status: number | undefined, deadlineMs: number): string {
  switch (code) {
    case 'http': return httpHint(status)
    case 'network': return 'the connection to GitHub failed: a re-run finishes the post'
    case 'timeout': return `GitHub did not answer within a request's ${REQUEST_TIMEOUT_MS / 1000} seconds: a re-run finishes the post`
    case 'deadline': return `quorum post's deadline of ${durationText(deadlineMs)} passed: a re-run finishes the post`
    case 'rate-limited': return 'GitHub\'s rate limit lasted past four waits, or past the deadline: a re-run finishes the post'
    case 'unreadable': return 'GitHub\'s reply is not one quorum post reads'
    case 'link': return 'a page link left the API\'s origin, so quorum post stopped reading'
  }
}

function httpHint(status: number | undefined): string {
  if (status === 401) return 'the token was refused: check the token given as GITHUB_TOKEN'
  if (status === 403) return 'the token may not do this: the post job needs pull-requests: write, and GitHub refuses a comment on a locked conversation'
  if (status === 404 || status === 410) return 'not found: check GITHUB_REPOSITORY, and that the token reads its pull requests'
  if (status === 422) return 'GitHub did not take it as sent'
  if (status !== undefined && status >= 300 && status < 400) return 'a redirect, which quorum post does not follow: check the API URL'
  return 'GitHub failed: a re-run finishes the post'
}

/** The lines a stopped post is printed as, each for stderr: where and why it stopped, what it had posted, which stands, and whether the write it stopped at may stand too. */
export function stoppedLines(stop: PostStopped): string[] {
  const { failure, posted } = stop
  const { code, status } = failure
  // A list of too many pages is read before anything is written, and has its own line.
  if (code === 'pages') {
    return [
      pagesLine(failure.step),
    ]
  }
  // An HTTP failure is named with its status, every other by its word alone.
  const named = code === 'http' && status !== undefined
    ? `http ${status}`
    : code
  const lines = [`quorum post stopped at the ${failure.step} (${named}): ${hintOf(code, status, stop.deadlineMs)}`]
  if (posted !== undefined && posted.inReview + posted.onFile > 0) {
    lines.push(`posted on ${shortOf(stop.head)} before the stop: ${plural(posted.inReview, 'line comment')} in a review, ${posted.onFile} on its file`)
  }
  if (mayHaveTaken(failure)) lines.push(`GitHub may have taken the ${failure.step} all the same: a re-run finds it and posts nothing twice`)
  return lines.map(inertLine)
}

/** The line for a wait the client is about to make: a rate limit's, or a retry's after a failure. `try` is the next one of the tries, the first having been made. */
export function waitLine(wait: WaitRecord): string {
  const next = `try ${wait.attempt + 1} of ${wait.of + 1}`
  const duration = durationText(wait.ms)
  return inertLine(wait.reason === 'rate-limit'
    ? `GitHub's rate limit: waiting ${duration}, then ${next}`
    : `GitHub failed${wait.code === undefined
      ? ''
      : ` (${wait.code})`}: trying again in ${duration}, ${next}`)
}

/** The line for a list that goes on past the page limit: what was being read, and that nothing was posted. */
export function pagesLine(step: PostStep): string {
  return inertLine(`too many ${step.replace(/ read$/, '')} to read (over ${MAX_PAGES} pages): nothing was posted`)
}
