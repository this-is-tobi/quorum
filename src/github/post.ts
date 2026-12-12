/**
 * What `quorum post` does to one pull request, in the order that keeps a half-done post safe to run again: it reads the pull
 * request, then every comment and every file, plans which findings get a comment (`planComments`), sends the new line comments as
 * one COMMENT review, falls back to one comment at a time and to the file when GitHub refuses, and updates the summary comment
 * last, so that its status block counts what was posted. Nothing is posted on a closed pull request or on one that moved past the
 * review's head, and a page that cannot be read stops the post before any write.
 *
 * Every text from the payload is posted as the payload wrote it, and every word of GitHub's is left unread: a failure is a code
 * word and a status (`GitHubFailure`), which `PostStopped` carries with what was posted before it.
 *
 * @see https://docs.github.com/en/rest/pulls/reviews
 * @see https://docs.github.com/en/rest/pulls/comments
 */

import { z } from 'zod'
import { failsItsProfile } from '../core/outcome.ts'
import type { Outcome } from '../core/outcome.ts'
import type { PublicView } from '../core/types.ts'
import { SUMMARY_MARKER } from '../report/markdown.ts'
import { actionComments, actionPayload, markedFingerprint } from '../report/payload.ts'
import type { ActionComment } from '../report/payload.ts'
import { gitHubClient, GitHubFailure } from './client.ts'
import type { ClientOptions, GitHubClient, PostStep } from './client.ts'
import { commentableLines } from './lines.ts'
import { planComments } from './plan.ts'
import type { Plan, PostCounts } from './plan.ts'
import { noResultSummary, PostStopped, reviewBody, statusBlock } from './words.ts'
import type { PostRecord } from './words.ts'

export interface PostOptions extends ClientOptions {
  /** `owner/name`, the repository the event names. */
  readonly repository: string
  readonly pull: number
  /** The commit the review is of, which the pull request's head must still be. */
  readonly head: string
  /** The login the token posts as: the summary and the finding markers are the comments of this login. */
  readonly author: string
  readonly comments: 'both' | 'summary' | 'lines'
  readonly profiles?: ReadonlySet<string>
  readonly confidences?: ReadonlySet<ActionComment['confidence']>
  readonly maxComments: number
  readonly dryRun: boolean
}

/** What there is to post: a review's public view and what it concluded, or the word that the review wrote no result. */
export type PostWork = { readonly kind: 'result', readonly view: PublicView, readonly outcome: Outcome } | { readonly kind: 'no-result' }

const PULL = z.object({
  state: z.enum(['open', 'closed']),
  head: z.object({
    sha: z.string(),
  }),
})
const COMMENT = z.object({
  id: z.number(),
  user: z.object({
    login: z.string(),
  }).nullable(),
  body: z.string(),
})
const FILE = z.object({
  filename: z.string(),
  status: z.string(),
  patch: z.string().optional(),
})
/**
 * What a write's reply is read for: the id of what it created, and the login GitHub says wrote it. A `user` that is missing or of
 * another shape reads as none, which is no login of the author's.
 */
const CREATED = z.object({
  id: z.number(),
  user: z.object({
    login: z.string(),
  }).nullish().catch(undefined),
})

/** What the run holds while it goes: the client, its options, the paths of its pull request and what it has posted. */
interface Run {
  readonly client: GitHubClient
  readonly options: PostOptions
  /** `/repos/<owner>/<name>`: every path of the run starts with it. */
  readonly repoPath: string
  readonly pullPath: string
  readonly issuesPath: string
  /** The comments GitHub took so far, which a failure reports as standing. */
  readonly done: { inReview: number, onFile: number }
  /** Whether every write GitHub took so far says the author wrote it: `asAuthor` turns false at the first that does not. */
  readonly writes: { asAuthor: boolean }
}

/** The summary comments the author left on the pull request: the one to update, and how many others there are. */
interface Summaries {
  readonly id: number | undefined
  readonly others: number
}

const NO_SUMMARY: Summaries = { id: undefined, others: 0 }

/** Whether `user` is the login the run posts as: GitHub's logins do not tell a letter's case, and a comment of no user is nobody's. */
function isAuthor(run: Run, user: { readonly login: string } | null | undefined): boolean {
  return user !== undefined && user !== null && user.login.toLowerCase() === run.options.author.toLowerCase()
}

/** The end of a line: GitHub gives a comment a person edited in its web form back with a carriage return before each line feed. */
const LINE_END = /\r?\n/

/** The text of a comment up to its first line end. */
function firstLine(body: string): string {
  return body.split(LINE_END, 1)[0]!
}

/** The summary comments of the author: the one with the smallest id is updated, and the others are counted and left alone. */
async function findSummaries(run: Run): Promise<Summaries> {
  const comments = await run.client.readAll('issue comments read', `${run.issuesPath}/comments`, COMMENT)
  const ids = comments
    .filter(comment => isAuthor(run, comment.user) && firstLine(comment.body) === SUMMARY_MARKER)
    .map(({ id }) => id)
  return ids.length === 0
    ? NO_SUMMARY
    : {
        id: Math.min(...ids),
        others: ids.length - 1,
      }
}

/** The fingerprints the author's review comments already carry, of this push or an earlier one, open, outdated or resolved, on a line or on a file. */
async function postedFingerprints(run: Run): Promise<Set<string>> {
  const comments = await run.client.readAll('review comments read', `${run.pullPath}/comments`, COMMENT)
  const posted = new Set<string>()
  for (const comment of comments) {
    if (!isAuthor(run, comment.user)) continue
    const fingerprint = markedFingerprint(firstLine(comment.body))
    if (fingerprint !== undefined) posted.add(fingerprint)
  }
  return posted
}

/** The files of the pull request, each with the lines GitHub takes a review comment on: none for a file that has no patch. */
async function listedFiles(run: Run): Promise<Map<string, ReadonlySet<number>>> {
  const files = await run.client.readAll('files read', `${run.pullPath}/files`, FILE)
  return new Map(files.map(({ filename, patch }) => [
    filename,
    commentableLines(patch),
  ]))
}

/** One `POST` or `PATCH`, and what its reply says of who wrote what it made: a token of another login than the author's finds nothing of this post on a later run. */
async function write(run: Run, step: PostStep, method: 'POST' | 'PATCH', path: string, body: unknown): Promise<void> {
  const created = await run.client.write(step, method, path, body, CREATED)
  if (!isAuthor(run, created.user)) run.writes.asAuthor = false
}

/** Whether GitHub refused what was sent, as opposed to failing to take it: a 422, which a comment that cannot sit where it says meets. */
function isRefusal(error: unknown): boolean {
  return error instanceof GitHubFailure && error.code === 'http' && error.status === 422
}

/** Whether GitHub took what `send` sends: a refusal says no, and any other failure stops the post. */
async function taken(send: () => Promise<unknown>): Promise<boolean> {
  try {
    await send()
    return true
  } catch (error) {
    if (isRefusal(error)) return false
    throw error
  }
}

function lineComment(comment: ActionComment): { path: string, line: number, side: 'RIGHT', body: string } {
  return {
    path: comment.path,
    line: comment.line,
    side: 'RIGHT',
    body: comment.body,
  }
}

/**
 * The line comments as one review. GitHub's refusal of the whole review sends them one at a time, as review comments of their
 * own; the ones it refuses are returned, for their file.
 */
async function sendReview(run: Run, review: readonly ActionComment[]): Promise<ActionComment[]> {
  const { options, pullPath, done } = run
  const { head } = options
  const whole = await taken(async () => write(run, 'review', 'POST', `${pullPath}/reviews`, {
    commit_id: head,
    event: 'COMMENT',
    body: reviewBody(head, review.length, options.comments === 'lines'
      ? 'lines'
      : 'both'),
    comments: review.map(lineComment),
  }))
  if (whole) {
    done.inReview += review.length
    return []
  }
  const refused: ActionComment[] = []
  for (const comment of review) {
    if (await taken(async () => write(run, 'review comment', 'POST', `${pullPath}/comments`, {
      commit_id: head,
      ...lineComment(comment),
    }))) {
      done.inReview += 1
    } else {
      refused.push(comment)
    }
  }
  return refused
}

/** The comments on their file, one request each; how many GitHub refused, which stay in the summary alone. */
async function sendFileComments(run: Run, comments: readonly ActionComment[]): Promise<number> {
  const { options, pullPath, done } = run
  let refused = 0
  for (const comment of comments) {
    if (await taken(async () => write(run, 'file comment', 'POST', `${pullPath}/comments`, {
      commit_id: options.head,
      path: comment.path,
      subject_type: 'file',
      body: comment.body,
    }))) {
      done.onFile += 1
    } else {
      refused += 1
    }
  }
  return refused
}

/** Sends the plan: the review, then the file comments, those the review's refusals added first. What GitHub took is what the counts say. */
async function sendPlan(run: Run, plan: Plan): Promise<PostCounts> {
  const refusedLines = plan.review.length === 0
    ? []
    : await sendReview(run, plan.review)
  const refusedFiles = await sendFileComments(run, [
    ...refusedLines,
    ...plan.onFile,
  ])
  return {
    inReview: run.done.inReview,
    onFile: run.done.onFile,
    alreadyPosted: plan.counts.alreadyPosted,
    summaryAlone: plan.counts.summaryAlone + refusedFiles,
  }
}

/** What the summary comment will be: created when the author has none, else updated. */
function summaryKind(found: Summaries): 'created' | 'updated' {
  return found.id === undefined
    ? 'created'
    : 'updated'
}

/** The summary comment, updated in place or created. */
async function writeSummary(run: Run, found: Summaries, body: string): Promise<'created' | 'updated'> {
  if (found.id === undefined) await write(run, 'summary comment', 'POST', `${run.issuesPath}/comments`, { body })
  else await write(run, 'summary comment', 'PATCH', `${run.repoPath}/issues/comments/${found.id}`, { body })
  return summaryKind(found)
}

/** The summary of a review that wrote no result: step 6 and nothing else, with no status block. */
async function postNoResult(run: Run): Promise<PostRecord> {
  const { head, author, dryRun } = run.options
  const found = await findSummaries(run)
  const summary = dryRun
    ? summaryKind(found)
    : await writeSummary(run, found, noResultSummary(head))
  return {
    kind: 'no-result',
    head,
    dryRun,
    summary,
    otherSummaries: found.others,
    author,
    asAuthor: run.writes.asAuthor,
  }
}

/** The line comments and the summary of a review's result. */
async function postResult(run: Run, view: PublicView, outcome: Outcome): Promise<PostRecord> {
  const { options } = run
  const { head, author, dryRun } = options
  const payload = actionPayload(view, outcome)
  const withSummary = options.comments !== 'lines'
  const withLines = options.comments !== 'summary'
  const found = withSummary
    ? await findSummaries(run)
    : NO_SUMMARY
  const posted = withLines
    ? await postedFingerprints(run)
    : new Set<string>()
  const files = withLines
    ? await listedFiles(run)
    : new Map<string, ReadonlySet<number>>()
  const plan = planComments({
    candidates: actionComments(view).map(({ comment, verdict }) => ({
      comment,
      gating: failsItsProfile(view, verdict),
    })),
    unplaced: payload.unplaced,
    posted,
    files,
    comments: options.comments,
    profiles: options.profiles,
    confidences: options.confidences,
    maxComments: options.maxComments,
  })
  const counts = dryRun
    ? plan.counts
    : await sendPlan(run, plan)
  let summary: 'created' | 'updated' | 'none' = 'none'
  if (withSummary) {
    summary = dryRun
      ? summaryKind(found)
      : await writeSummary(run, found, `${payload.summary}\n\n${statusBlock(head, counts)}`)
  }
  return {
    kind: 'posted',
    head,
    dryRun,
    summary,
    counts,
    otherSummaries: found.others,
    author,
    asAuthor: run.writes.asAuthor,
  }
}

/**
 * Posts `work` on the pull request of `options`: the steps of `quorum post`, in order. A closed pull request, or one whose head is
 * no longer `options.head`, is posted nothing on, after the one request that read it. With `dryRun` it reads what it must and
 * sends no write.
 *
 * @throws PostStopped when a request of GitHub's failed for good: it names the failure and what had been posted, which stands.
 * @throws the signal's own reason when `options.signal` aborts, which is no failure of GitHub's.
 */
export async function post(options: PostOptions, work: PostWork): Promise<PostRecord> {
  const done = { inReview: 0, onFile: 0 }
  try {
    const repoPath = `/repos/${options.repository}`
    const run: Run = {
      client: gitHubClient(options),
      options,
      repoPath,
      pullPath: `${repoPath}/pulls/${options.pull}`,
      issuesPath: `${repoPath}/issues/${options.pull}`,
      done,
      writes: { asAuthor: true },
    }
    const pull = await run.client.read('pull request read', run.pullPath, PULL)
    if (pull.state === 'closed') return { kind: 'closed', head: options.head }
    if (pull.head.sha !== options.head) return { kind: 'moved', head: options.head }
    return work.kind === 'no-result'
      ? await postNoResult(run)
      : await postResult(run, work.view, work.outcome)
  } catch (error) {
    if (!(error instanceof GitHubFailure)) throw error
    throw new PostStopped({
      failure: error,
      head: options.head,
      deadlineMs: options.deadlineMs,
      posted: done.inReview + done.onFile === 0
        ? undefined
        : { ...done },
    })
  }
}
