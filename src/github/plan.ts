/**
 * Which findings `quorum post` comments on, and where. The plan is pure: it reads what the payload holds, what the pull request
 * already carries and what the flags ask, and decides, so it never posts a fingerprint twice and never posts more than it was
 * allowed. A finding it does not comment on stays in the summary, which lists every finding.
 *
 * Each finding meets these rules in this order, and the first that applies decides:
 *
 * 1. its fingerprint is already posted: counted, never posted, whatever the filters say;
 * 2. a filter leaves it out, or the run posts no line comment (`--comments summary`): in the summary alone;
 * 3. its file is not one the pull request lists: in the summary alone;
 *
 * then the findings left are put in order: the gating ones first, then the others, each group by level, `high`, `unreviewed`,
 * `medium` and `low`, and the findings of one level in the payload's order, and
 *
 * 4. the first `maxComments` go on: the rest are in the summary alone;
 * 5. a finding about a line GitHub can comment on goes in the review; any other goes on its file.
 */

import type { ActionComment } from '../report/payload.ts'

/**
 * What the plan came to. The status block and the line printed say the counts in this order: in a review, already posted, on its
 * file, in the summary alone. The fields below run in another.
 */
export interface PostCounts {
  /** Line comments of the review. */
  readonly inReview: number
  /** Comments on a file: a finding about the file, about line 0, or about a line GitHub cannot comment on. */
  readonly onFile: number
  /** Findings whose fingerprint a comment on the pull request already holds. */
  readonly alreadyPosted: number
  /** Findings no comment holds, for a filter, the cap, a file the pull request does not list, or because the payload placed none. */
  readonly summaryAlone: number
}

export interface PlanInput {
  /** The payload's findings in its order, each with whether its profile's gate fails on it (`failsItsProfile`). */
  candidates: ReadonlyArray<{ comment: ActionComment, gating: boolean }>
  /** The payload's `unplaced`: findings no comment holds, since their file is no file of the diff. */
  unplaced: number
  /** The fingerprints the pull request already carries in a comment of the author. */
  posted: ReadonlySet<string>
  /** The files the pull request lists, each with the lines GitHub comments on. */
  files: ReadonlyMap<string, ReadonlySet<number>>
  comments: 'both' | 'summary' | 'lines'
  /** Only the findings of these profiles are posted; every profile when it is missing. */
  profiles?: ReadonlySet<string>
  /** Only the findings of these levels are posted; every level when it is missing. */
  confidences?: ReadonlySet<ActionComment['confidence']>
  maxComments: number
}

/** The order of the levels, the first first. */
const LEVEL_RANK: Readonly<Record<ActionComment['confidence'], number>> = {
  high: 0,
  unreviewed: 1,
  medium: 2,
  low: 3,
}

/** What to post, in the order to post it, and how every finding is counted. */
export interface Plan {
  readonly review: readonly ActionComment[]
  readonly onFile: readonly ActionComment[]
  readonly counts: PostCounts
}

/** Whether a finding can be a line comment: it is about a line, not line 0, and GitHub shows that line, which it refuses a comment on otherwise. */
function onCommentableLine(comment: ActionComment, lines: ReadonlySet<number> | undefined): boolean {
  return comment.subject === 'line' && comment.line >= 1 && lines?.has(comment.line) === true
}

/** The review and the file comments to post, each in the order to post it, and how every finding is counted: the module's rules, applied to `input`. */
export function planComments(input: PlanInput): Plan {
  const { files, profiles, confidences } = input
  let alreadyPosted = 0
  let summaryAlone = input.unplaced
  const ready: Array<PlanInput['candidates'][number]> = []
  for (const candidate of input.candidates) {
    const { comment } = candidate
    if (input.posted.has(comment.fingerprint)) {
      alreadyPosted += 1
    } else if (input.comments === 'summary' || profiles?.has(comment.profile) === false || confidences?.has(comment.confidence) === false || !files.has(comment.path)) {
      summaryAlone += 1
    } else {
      ready.push(candidate)
    }
  }
  // `sort` is stable, so findings of one rank stay in the payload's order.
  ready.sort((first, second) => Number(second.gating) - Number(first.gating) || LEVEL_RANK[first.comment.confidence] - LEVEL_RANK[second.comment.confidence])
  // A cap that is no positive number lets nothing through: never all but one, as a negative `slice` end would.
  const taken = ready.slice(0, input.maxComments > 0
    ? Math.floor(input.maxComments)
    : 0)
  summaryAlone += ready.length - taken.length

  const review: ActionComment[] = []
  const onFile: ActionComment[] = []
  for (const { comment } of taken) {
    if (onCommentableLine(comment, files.get(comment.path))) {
      review.push(comment)
    } else {
      onFile.push(comment)
    }
  }
  return {
    review,
    onFile,
    counts: {
      inReview: review.length,
      onFile: onFile.length,
      alreadyPosted,
      summaryAlone,
    },
  }
}
