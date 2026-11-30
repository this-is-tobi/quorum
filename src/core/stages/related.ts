import { reviewScope } from '../coverage.ts'
import { splitDiff } from '../diff.ts'
import { QuorumError } from '../errors.ts'
import type { ConfigIssue } from '../errors.ts'
import { excludeMatcher } from '../exclude.ts'
import { mergeLeftOut } from '../inputs.ts'
import { isLimit } from '../limits.ts'
import type { CompletionRequest, EventSink } from '../ports.ts'
import { changeDefines, citedRowOf, excerptsOf, lookupNames, MAX_RELATED_CODE_BYTES, RELATED_RULES_VERSION, RELATED_VALUES, relatedCommit, selectRelated, touchedPaths } from '../related.ts'
import type { CitedRow, Made, RelatedScope, ShownExcerpt } from '../related.ts'
import type { Finding, LeftOutFile, RelatedCode, RelatedCodeMeta, RelatedCodeReader, RelatedDropped, RelatedExcerpt, RelatedNone, RelatedStart, RelatedTotals, ReviewSource, Verdict } from '../types.ts'
import { elapsed, roomOf } from './context.ts'
import type { ProfileRun, Target } from './context.ts'

/**
 * What a finding's related code came to: the excerpts its votes carry (a vote takes the first ones that fit its room), what a result records of
 * it, without the `overRoom` count that only the votes know, and the excerpts held back by kind, which the review's totals sum.
 */
export interface RelatedPick {
  readonly excerpts: readonly ShownExcerpt[]
  readonly code: Omit<RelatedCode, 'dropped'> & { readonly dropped: Omit<RelatedDropped, 'overRoom'> }
  readonly held: Made['held']
}

/** The kinds of hold, in the order a record lists them. */
const HOLDS = ['credential', 'hidden', 'addressed'] as const

/**
 * The work of one review that reads related code: its reader, the diff and what the review leaves out of it, the finding rows it has worked out (a
 * row is looked up once, whoever cites it), the files it has read and the bytes of files it may still read, and the excerpts held back so far. It
 * is made once, when the review is given a reader, and its counters are the review's own.
 */
export interface RelatedState {
  readonly reader: RelatedCodeReader
  /** A path review reads every other file it reviews, the cited file's definitions left to the diff; any other review leaves every file the change touches to it. */
  readonly review: 'paths' | 'change'
  readonly sections: ReadonlyMap<string, string>
  readonly emit: EventSink
  readonly stop: AbortSignal
  /** What the rules read of one cited row: the paths the review touches, the exclusions, and the names the change defines. */
  readonly scopeOf: (row: CitedRow) => RelatedScope
  /** The picks by cited row, each worked out once: a finding of another profile on the same row waits for it. */
  readonly picks: Map<string, Promise<RelatedPick>>
  /** The files read for the review, by path. */
  readonly blobs: Map<string, Uint8Array>
  /** The bytes of files the review may still read. */
  readonly budget: { left: number }
  /** The reads in turn, so each is charged against the budget as it was asked and no file is read twice. */
  reading: Promise<void>
  /** The excerpts held back, by kind, summed over every finding. */
  readonly held: { credential: number, hidden: number, addressed: number }
}

/** What `relatedState` takes: the reader, what the review reads, and the review's own `emit` and `stop`. */
export interface RelatedStateInput {
  readonly reader: RelatedCodeReader
  readonly source: ReviewSource
  /** The input's diff, whole: the paths its sections name are the paths the change touches. */
  readonly diff: string
  /** The sections the stages read, the diff less what `exclude` and the secrets leave out. */
  readonly sections: ReadonlyMap<string, string>
  readonly leftOut: readonly LeftOutFile[]
  readonly excluded: (path: string) => boolean
  readonly emit: EventSink
  readonly stop: AbortSignal
  /** The bytes of files the review may read: `reviewBlobBytes` unless a spec lowers it. */
  readonly blobBytes?: number
}

/**
 * The state of a review that reads related code, built when the review is given a reader and nothing is read yet. The paths the change touches and the
 * names it defines are worked out when the first finding asks, once for a change review and for each cited file of a path review.
 */
export function relatedState(input: RelatedStateInput): RelatedState {
  const review = input.source.kind === 'paths'
    ? 'paths'
    : 'change'
  let touched: ReadonlySet<string> | undefined
  let defined: ((name: string) => boolean) | undefined
  const ofFile = new Map<string, (name: string) => boolean>()
  return {
    reader: input.reader,
    review,
    sections: input.sections,
    emit: input.emit,
    stop: input.stop,
    scopeOf: (row) => {
      if (review === 'change') {
        touched ??= touchedPaths({
          diff: input.diff,
          leftOut: input.leftOut,
          review,
          cited: row.file,
        })
        defined ??= changeDefines(input.sections, review, row.file)
        return {
          row,
          touched,
          excluded: input.excluded,
          changeDefines: defined,
        }
      }
      let own = ofFile.get(row.file)
      if (own === undefined) {
        own = changeDefines(input.sections, review, row.file)
        ofFile.set(row.file, own)
      }
      return {
        row,
        touched: touchedPaths({
          diff: input.diff,
          leftOut: input.leftOut,
          review,
          cited: row.file,
        }),
        excluded: input.excluded,
        changeDefines: own,
      }
    },
    picks: new Map(),
    blobs: new Map(),
    budget: { left: input.blobBytes ?? RELATED_VALUES.reviewBlobBytes },
    reading: Promise.resolve(),
    held: { credential: 0, hidden: 0, addressed: 0 },
  }
}

/** The counts of a pick that dropped nothing, in the order a record lists them. */
function nothingDropped(): RelatedPick['code']['dropped'] {
  return {
    leftToDiff: 0,
    tooCommon: 0,
    member: 0,
    moreNames: 0,
    pastCap: 0,
    notSource: 0,
    held: 0,
    unreadable: 0,
  }
}

/** A pick of a finding the rules read nothing for, or whose related code was lost to git: no excerpt, and `none` or `unreadable` to say why. */
function empty(dropped: RelatedPick['code']['dropped'], none?: RelatedNone): RelatedPick {
  return {
    excerpts: [],
    code: {
      excerpts: [],
      dropped,
      ...none === undefined
        ? {}
        : { none },
    },
    held: { credential: 0, hidden: 0, addressed: 0 },
  }
}

/** What a result records of an excerpt: the file, the lines, the kind, the name and the counts, never the text. */
function recordOf({ file, start, end, kind, name, bytes, commentLines, cut }: RelatedExcerpt): RelatedExcerpt {
  return {
    file,
    start,
    end,
    kind,
    name,
    bytes,
    ...commentLines === undefined
      ? {}
      : { commentLines },
    ...cut === undefined
      ? {}
      : { cut },
  }
}

/**
 * What a failed lookup or read comes to for a finding: when the review's stop has fired, the stop (the deadline's or the interrupt's limit says the
 * review stopped, any other reason is an abort, which is rethrown), else a failure of quorum's own (a `GitError`) is one lookup or read git failed,
 * counted as `unreadable`, and anything else is a bug that fails the review.
 */
function lost(state: Pick<RelatedState, 'stop'>, error: unknown, dropped: RelatedPick['code']['dropped']): RelatedPick {
  if (state.stop.aborted) return stopped(state, dropped)
  if (!(error instanceof QuorumError)) throw error
  return empty({ ...dropped, unreadable: 1 })
}

/** A pick of a finding the review's stop reached: `stopped` for a limit, the abort's own reason thrown for any other. */
function stopped(state: Pick<RelatedState, 'stop'>, dropped: RelatedPick['code']['dropped']): RelatedPick {
  if (!isLimit(state.stop.reason)) throw state.stop.reason
  return empty(dropped, 'stopped')
}

/**
 * Reads the files `paths` names that the review has not read, in turn with every other read of the review: a file is read once, and charged against
 * the review's bytes as it is. A read the reader refuses, since the files it lacks together pass what is left (the sizes are the listing's, so none is
 * read), is false: the finding has no related code, and each later finding whose unread files pass what is left has none too, however many files
 * the review has read already.
 */
function fetchFiles(state: RelatedState, paths: readonly string[]): Promise<boolean> {
  const turn = state.reading.then(async () => {
    const fresh = paths.filter(path => !state.blobs.has(path))
    if (fresh.length === 0) return true
    const read = await state.reader.read(fresh, state.budget.left, state.stop)
    if (read === undefined) return false
    for (const [path, bytes] of read) {
      state.blobs.set(path, bytes)
      state.budget.left -= bytes.length
    }
    return true
  })
  state.reading = turn.then(() => undefined, () => undefined)
  return turn
}

/** The related code of one cited row: the lookup of its names and its function, the rules' choice, the files read and the excerpts cut. */
async function workOut(state: RelatedState, finding: Pick<Finding, 'file' | 'line' | 'foundBy'>): Promise<RelatedPick> {
  const cited = citedRowOf(state.sections, finding, state.review)
  if (typeof cited === 'string') return empty(nothingDropped(), cited)
  if (state.stop.aborted) return stopped(state, nothingDropped())
  const asked = lookupNames(cited)
  const names = [
    ...new Set([
      ...asked.names.map(name => name.text),
      ...asked.fn === undefined
        ? []
        : [asked.fn],
    ]),
  ]
  let hits
  try {
    hits = names.length === 0
      ? new Map()
      : await state.reader.lookup(names, state.stop)
  } catch (error) {
    return lost(state, error, nothingDropped())
  }
  const selection = selectRelated(state.scopeOf(cited), asked, hits)
  const { dropped } = selection
  const counts = (): RelatedPick['code']['dropped'] => ({
    leftToDiff: dropped.leftToDiff,
    tooCommon: dropped.tooCommon,
    member: dropped.member,
    moreNames: dropped.moreNames,
    ...dropped.noFunction === true
      ? { noFunction: true as const }
      : {},
    pastCap: dropped.pastCap,
    notSource: 0,
    held: 0,
    unreadable: 0,
  })
  if (selection.candidates.length === 0) return empty(counts())
  try {
    if (!await fetchFiles(state, selection.candidates.map(candidate => candidate.path))) return empty(counts(), 'review-cap')
  } catch (error) {
    return lost(state, error, counts())
  }
  const made = excerptsOf(selection.candidates, state.blobs)
  return {
    excerpts: made.excerpts,
    code: {
      excerpts: made.excerpts.map(recordOf),
      dropped: {
        ...counts(),
        notSource: made.notSource,
        held: HOLDS.reduce((sum, kind) => sum + made.held[kind], 0),
      },
    },
    held: made.held,
  }
}

/** The pick of a cited row, worked out once however many findings cite it: by its file, its line and whether it is a scanner's file-level candidate, which cites no row. */
function pickOf(state: RelatedState, finding: Pick<Finding, 'file' | 'line' | 'foundBy'>): Promise<RelatedPick> {
  const key = JSON.stringify([finding.file, finding.line, finding.foundBy.kind === 'scanner' && finding.foundBy.fileLevel === true])
  let picking = state.picks.get(key)
  if (picking === undefined) {
    picking = workOut(state, finding)
    state.picks.set(key, picking)
  }
  return picking
}

/**
 * The related code of one finding of `profile`: the lookup, the files and the excerpts of its cited row, which another finding on the same row has
 * made already or waits for. One `related-code` event says what the finding was given, sent when it is worked out and before its votes, whose
 * requests carry it. A lookup or a read git fails is `unreadable`, never a failed review; the review's stop, a limit or an abort, is not that.
 *
 * @throws the reason of the review's abort, or a failure that is no git's
 */
export async function relatedPick(state: RelatedState, profile: string, finding: Finding): Promise<RelatedPick> {
  const started = performance.now()
  const picked = await pickOf(state, finding)
  for (const kind of HOLDS) state.held[kind] += picked.held[kind]
  state.emit({
    type: 'related-code',
    profile,
    findingId: finding.id,
    file: finding.file,
    line: finding.line,
    excerpts: picked.excerpts.length,
    bytes: picked.code.excerpts.reduce((sum, excerpt) => sum + excerpt.bytes, 0),
    commentLines: picked.code.excerpts.reduce((sum, excerpt) => sum + (excerpt.commentLines ?? 0), 0),
    held: { ...picked.held },
    ...picked.code.none === undefined
      ? {}
      : { none: picked.code.none },
    ...picked.code.dropped.unreadable > 0
      ? { failed: true as const }
      : {},
    durationMs: elapsed(started),
  })
  return picked
}

/**
 * The related code of one cited row with no review around it, as the bench shows what the rules would give a finding: the diff and its source as a
 * review is given them, the files the source left out and the files `send` names, the configuration's `exclude`, and the reader. No event is sent,
 * and nothing is kept after the call.
 *
 * @throws the reason of `options.signal` when it aborts
 */
export function relatedCodeOf(input: {
  readonly diff: string
  readonly source: ReviewSource
  readonly leftOut?: readonly LeftOutFile[]
  readonly send?: readonly string[]
  readonly finding: { readonly file: string, readonly line: number }
}, options: {
  readonly reader: RelatedCodeReader
  readonly exclude?: readonly string[]
  readonly signal?: AbortSignal
}): Promise<RelatedPick> {
  const sent = new Set(input.send)
  const excluded = excludeMatcher(options.exclude ?? [])
  const blank = input.diff.trim() === ''
  const scope = blank
    ? { diff: input.diff, leftOut: [] }
    : reviewScope(input.diff, excluded, path => sent.has(path))
  const state = relatedState({
    reader: options.reader,
    source: input.source,
    diff: input.diff,
    sections: scope.diff.trim() === ''
      ? new Map()
      : splitDiff(scope.diff),
    leftOut: mergeLeftOut(input.leftOut ?? [], scope.leftOut),
    excluded,
    emit: () => {},
    stop: options.signal ?? new AbortController().signal,
  })
  return pickOf(state, {
    ...input.finding,
    foundBy: { kind: 'model' },
  })
}

/** Whether a profile has a lens that asks for related code, so its findings have it worked out when the review reads some. */
export function asksRelated(run: Pick<ProfileRun, 'lenses'>): boolean {
  return run.lenses.some(lens => lens.relatedCode)
}

/**
 * The budget `B`, in `tokenBound`s, of the related block of a vote of `lens`, the one rule of the review's votes and of the estimate's bound: a voter that
 * states no room takes `MAX_RELATED_CODE_BYTES`; else `B` is the least of that, a quarter of the room of the request with an empty diff block and no related
 * block (`bare`, the quarter the other optional blocks are given), and the room of the request as it will be sent, its diff block chosen, with an empty
 * related block (`sent`), so the block's own fence and notice line are counted. A room below 0 leaves none. Each request is built only when a room is
 * stated, and the second only when the first states one.
 */
export function relatedBudget(lens: Target, bare: () => CompletionRequest, sent: () => CompletionRequest): number {
  const empty = lens.room === undefined
    ? undefined
    : roomOf(lens, bare())
  if (empty === undefined) return MAX_RELATED_CODE_BYTES
  const quarter = Math.floor(empty / 4)
  return Math.max(0, Math.min(MAX_RELATED_CODE_BYTES, quarter, roomOf(lens, sent()) ?? quarter))
}

/**
 * What a verdict records of its finding's related code: the pick's excerpts and counts as copies, and `overRoom`, the excerpts the pick holds
 * that the votes did not all carry.
 */
export function relatedRecord(pick: RelatedPick, overRoom: number): RelatedCode {
  const { dropped } = pick.code
  return {
    excerpts: pick.code.excerpts.map(recordOf),
    dropped: {
      leftToDiff: dropped.leftToDiff,
      tooCommon: dropped.tooCommon,
      member: dropped.member,
      moreNames: dropped.moreNames,
      ...dropped.noFunction === true
        ? { noFunction: true as const }
        : {},
      pastCap: dropped.pastCap,
      notSource: dropped.notSource,
      held: dropped.held,
      overRoom,
      unreadable: dropped.unreadable,
    },
    ...pick.code.none === undefined
      ? {}
      : { none: pick.code.none },
  }
}

/** The review's related code as `meta.relatedCode` records it: what its findings were given and what was dropped, summed over the verdicts, and the rules that picked it. */
export function relatedMeta(verdicts: readonly Verdict[], held: Made['held'], commit: string): RelatedCodeMeta {
  const totals: RelatedTotals = {
    leftToDiff: 0,
    tooCommon: 0,
    member: 0,
    moreNames: 0,
    noFunction: 0,
    pastCap: 0,
    notSource: 0,
    overRoom: 0,
    unreadable: 0,
    noRow: 0,
    citedFile: 0,
    reviewCap: 0,
    stopped: 0,
  }
  const meta = {
    findings: 0,
    given: 0,
    excerpts: 0,
    bytes: 0,
    commentLines: 0,
  }
  const none = {
    'no-row': 'noRow',
    'cited-file': 'citedFile',
    'review-cap': 'reviewCap',
    stopped: 'stopped',
  } as const
  for (const { relatedCode, votes } of verdicts) {
    if (relatedCode === undefined) continue
    meta.findings++
    if (votes.some(lensVote => (lensVote.relatedCode ?? 0) > 0)) meta.given++
    meta.excerpts += relatedCode.excerpts.length
    for (const excerpt of relatedCode.excerpts) {
      meta.bytes += excerpt.bytes
      meta.commentLines += excerpt.commentLines ?? 0
    }
    const { dropped } = relatedCode
    for (const count of [
      'leftToDiff',
      'tooCommon',
      'member',
      'moreNames',
      'pastCap',
      'notSource',
      'overRoom',
      'unreadable',
    ] as const) totals[count] += dropped[count]
    if (dropped.noFunction === true) totals.noFunction++
    if (relatedCode.none !== undefined) totals[none[relatedCode.none]]++
  }
  return {
    status: 'on',
    commit,
    rules: RELATED_RULES_VERSION,
    ...meta,
    dropped: totals,
    held: { ...held },
  }
}

/** How a source names the commit related code is read at: the merge base of a range, the head of local and staged changes, the commit of a path review. */
function basisOf(source: ReviewSource): 'merge-base' | 'head' | 'commit' {
  switch (source.kind) {
    case 'range':
      return 'merge-base'
    case 'local':
    case 'staged':
      return 'head'
    default:
      return 'commit'
  }
}

/**
 * What `run:start` says of related code, or nothing when the review has none to say: a review given a reader reads at its commit, as its source names
 * it, and each profile with a lens that asks lists them in the profile's order; with the switch on and a source that names no commit, it is off,
 * with the reason (a diff names none, and local changes before a first commit have none yet).
 */
export function relatedStart(source: ReviewSource, reader: RelatedCodeReader | undefined, switchOn: boolean, runs: readonly ProfileRun[]): RelatedStart | undefined {
  if (reader !== undefined) {
    return {
      status: 'on',
      commit: reader.commit,
      basis: basisOf(source),
      lenses: Object.fromEntries(runs.filter(asksRelated).map(run => [
        run.id,
        run.lenses.filter(lens => lens.relatedCode).map(lens => lens.id),
      ])),
    }
  }
  const named = relatedCommit(source)
  return switchOn && typeof named !== 'string'
    ? {
        status: 'off',
        reason: named === null
          ? 'no-commit-yet'
          : 'diff',
      }
    : undefined
}

/** A full object id: 40 lowercase hexadecimal characters for sha1, 64 for sha256. */
const FULL_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

/** A reader as the review takes it: an object whose `commit` is a full id and whose `lookup` and `read` are functions. */
function isReader(value: unknown): value is RelatedCodeReader {
  if (typeof value !== 'object' || value === null) return false
  const reader = value as Record<string, unknown>
  return typeof reader.commit === 'string' && FULL_ID.test(reader.commit) && typeof reader.lookup === 'function' && typeof reader.read === 'function'
}

/**
 * The problems of a review's related code before any call, given the source it checked (`sourceIssues` found none) and whether the quorum's switch is
 * on: a reader that is none, a reader for a source that names no commit to read at, a reader of another commit than the source names, and a switch
 * that asks for related code of a source that names a commit with no reader to give it, which would pass for a review that read some.
 */
export function relatedIssues(reader: unknown, source: ReviewSource, switchOn: boolean): ConfigIssue[] {
  const named = relatedCommit(source)
  if (reader === undefined) {
    return switchOn && typeof named === 'string'
      ? [
          { path: 'relatedCode', message: 'is on, and this review was given no reader: pass the one openRelatedCode opens, or turn it off' },
        ]
      : []
  }
  if (!isReader(reader)) {
    return [
      { path: 'relatedCode', message: 'must be a reader of related code, as openRelatedCode opens one' },
    ]
  }
  if (typeof named !== 'string') {
    return [
      { path: 'relatedCode', message: 'is given for a source that names no commit to read related code at: give none' },
    ]
  }
  return reader.commit === named
    ? []
    : [
        { path: 'relatedCode', message: `reads at ${reader.commit.slice(0, 7)}, and this review's source reads related code at ${named.slice(0, 7)}: open the reader on the review's source` },
      ]
}
