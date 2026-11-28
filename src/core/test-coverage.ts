/**
 * What the project's tests ran, by changed line: the lines an lcov tracefile lists, put against the lines the filtered diff adds. A
 * changed line is an added row's line in the new file, so a file with no added row is in no block and counts in no total. Each is
 * `covered`, `partial` (a branch on it was missed), `zero` (no hit) or `not-measured` (no hit listed for it, or no record of its file);
 * several records merge line by line, each line taking the strongest state any of them gives it (`covered`, then `partial`, then `zero`).
 *
 * The report is written by the change's own test run, so it is attacker-reachable and only a fact: no word of it reaches a line, a
 * block or a record. A file is named as the diff names it, and every other word is quorum's own, so a coverage report can only say
 * which changed lines a test ran, never what a model reads. The states know no profile. Everything is pure.
 */

import { z } from 'zod'
import { addedLines } from './diff.ts'
import { SHA256 } from './documents.ts'
import { issuePath } from './errors.ts'
import type { ConfigIssue } from './errors.ts'
import { MAX_REPORTS, READER_PROBLEMS, UNREADABLE_PROBLEMS } from './reports.ts'
import { showHidden } from './sanitize.ts'
import { tokenBound, utf8Length } from './tokens.ts'
import type { ContextReport, CoverageLine, CoverageReport, LineTestCoverage, ReportProblem } from './types.ts'

/** The most bytes of the line a vote reads of the cited file: its ranges, then a count of those left. */
export const MAX_VOTE_COVERAGE = 1024

/** A state a report gives a line it lists. */
type Listed = Exclude<LineTestCoverage, 'not-measured'>

/** What a coverage report (or several, merged) says of each file it lists: a state for each line it lists a hit for. A file with a record and no line is listed, with no state. */
export type CoverageStates = ReadonlyMap<string, ReadonlyMap<number, Listed>>

/** The states in the order a line of the block writes them, each with its words: the lines that matter most to a missing-test claim come first, so a cut loses the lines that matter least. */
const GROUPS = [
  ['zero', 'zero hits'],
  ['partial', 'missed branch'],
  ['not-measured', 'not measured'],
  ['covered', 'covered'],
] as const satisfies readonly (readonly [LineTestCoverage, string])[]

/** How strong each listed state is: a line takes the strongest state any record gives it. */
const STRENGTH: Readonly<Record<Listed, number>> = { zero: 1, partial: 2, covered: 3 }

/** The state one listed line has: its hits, and whether a branch on it was missed. */
function stateOf({ hits, missedBranch }: CoverageLine): Listed {
  if (hits === 0) return 'zero'
  return missedBranch === true
    ? 'partial'
    : 'covered'
}

/** Whether something of a report can be used: none of its problems leaves nothing of it. */
function isUsable(report: CoverageReport): boolean {
  return !report.problems.some(problem => UNREADABLE_PROBLEMS.has(problem))
}

/**
 * The states of several coverage reports, merged line by line: each line takes the strongest state any record gives it, whether the
 * records are of one report or of several (`covered`, then `partial`, then `zero`). A report whose problems say that nothing of it
 * can be used adds nothing, whatever files it holds. A file a report records with no line is listed, with no line state.
 */
export function mergeCoverage(reports: readonly CoverageReport[]): CoverageStates {
  const states = new Map<string, Map<number, Listed>>()
  for (const report of reports) {
    if (!isUsable(report)) continue
    for (const { path, lines } of report.files) {
      let known = states.get(path)
      if (known === undefined) {
        known = new Map()
        states.set(path, known)
      }
      for (const line of lines) {
        const state = stateOf(line)
        const before = known.get(line.line)
        if (before === undefined || STRENGTH[state] > STRENGTH[before]) known.set(line.line, state)
      }
    }
  }
  return states
}

/**
 * What a review reads of its coverage reports: their merged states when at least one of them could be used, undefined when none could (no
 * report, or each one missing, no tracefile or otherwise unreadable), so a review that read nothing sends nothing and says `none`.
 */
export function readStates(reports: readonly CoverageReport[]): CoverageStates | undefined {
  return reports.some(isUsable)
    ? mergeCoverage(reports)
    : undefined
}

/** The state of `line` of `file`: what the merged records say of it, else `not-measured`, for a line no record lists and a file no record lists. */
export function lineState(states: CoverageStates, file: string, line: number): LineTestCoverage {
  return states.get(file)?.get(line) ?? 'not-measured'
}

/** The lines the diff adds to `file`, ascending and each once: none for a file with no added row. */
function changedLinesOf(sections: ReadonlyMap<string, string>, file: string): number[] {
  return [
    ...new Set(addedLines(sections, file).map(({ line }) => line)),
  ].sort((first, second) => first - second)
}

/** Each file of the diff that has an added row, in the diff's order, with its changed lines. A diff that names no file (its one section has the key `''`) has none: no coverage report names a file for it. */
function changedFiles(sections: ReadonlyMap<string, string>): Map<string, number[]> {
  const changed = new Map<string, number[]>()
  for (const file of sections.keys()) {
    if (file === '') continue
    const lines = changedLinesOf(sections, file)
    if (lines.length > 0) changed.set(file, lines)
  }
  return changed
}

/** `lines`, ascending and each once, as ranges: a run of consecutive lines as `<first>-<last>`, any other line as itself. */
function rangesOf(lines: readonly number[]): string[] {
  const ranges: string[] = []
  let first = lines[0]
  let last = first
  const close = (): void => {
    ranges.push(first === last
      ? `${first}`
      : `${first}-${last}`)
  }
  for (const line of lines.slice(1)) {
    if (line === last + 1) {
      last = line
      continue
    }
    close()
    first = line
    last = line
  }
  if (lines.length > 0) close()
  return ranges
}

/**
 * The pieces a file's line is written in, one for each range, which joined are the text after the file's name: the ranges of the
 * changed lines grouped by state, in the order of `GROUPS`, a group with no line left out. A group's first range follows `; ` (but the
 * first of all) and the words of its state, the others `, `.
 */
function piecesOf(lines: readonly number[], known: ReadonlyMap<number, Listed>): string[] {
  const byState = new Map<LineTestCoverage, number[]>()
  for (const line of lines) {
    const state = known.get(line) ?? 'not-measured'
    const group = byState.get(state)
    if (group === undefined) byState.set(state, [line])
    else group.push(line)
  }
  const pieces: string[] = []
  for (const [state, words] of GROUPS) {
    for (const [at, range] of rangesOf(byState.get(state) ?? []).entries()) {
      if (at > 0) {
        pieces.push(`, ${range}`)
      } else {
        pieces.push(`${pieces.length === 0
          ? ''
          : '; '}${words} ${range}`)
      }
    }
  }
  return pieces
}

/**
 * The most pieces, from the first, whose text takes at most `room` bytes, all of them when they fit, else followed by a count of those
 * left (`, and <n> more range(s)`, or `and <n> more range(s)` when none is kept). Undefined when not even the count fits. A piece holds
 * ASCII alone, so its length is its bytes.
 */
function cutWithin(pieces: readonly string[], room: number): string | undefined {
  let length = pieces.reduce((sum, piece) => sum + piece.length, 0)
  if (length <= room) return pieces.join('')
  for (let kept = pieces.length - 1; kept >= 0; kept -= 1) {
    length -= pieces[kept].length
    const left = `and ${pieces.length - kept} more range(s)`
    const suffix = kept === 0
      ? left
      : `, ${left}`
    if (length + suffix.length <= room) return `${pieces.slice(0, kept).join('')}${suffix}`
  }
  return undefined
}

/** A bound on a line, in a unit the caller budgets: the room the whole line may take, and what a text costs of it. */
interface Bound {
  readonly room: number
  readonly cost: (text: string) => number
}

/**
 * The line of one file that has changed lines `lines`: `<file>: zero hits 12-15, 20; missed branch 16; not measured 22-24; covered
 * 10-11` (a group with no line is left out) or `<file>: not in the coverage report`, the name as the diff writes it with each hidden
 * character shown. Each bound of `bounds` holds the whole line, in the unit its `cost` counts. Only the file's name can hold a
 * character that costs more than one, so the ranges after it cost one each in any unit: a line over the bound keeps as many ranges as
 * fit the tightest of them, then `, and <n> more range(s)`. Undefined when not even that fits, and when a bound's room is no number.
 */
function lineOf(file: string, lines: readonly number[], states: CoverageStates, ...bounds: readonly Bound[]): string | undefined {
  const head = `${showHidden(file)}: `
  const room = Math.min(...bounds.map(bound => bound.room - bound.cost(head)))
  const known = states.get(file)
  if (known === undefined) {
    const missing = 'not in the coverage report'
    return missing.length <= room
      ? `${head}${missing}`
      : undefined
  }
  const text = cutWithin(piecesOf(lines, known), room)
  return text === undefined
    ? undefined
    : `${head}${text}`
}

/**
 * The line a vote reads of `file`, a key of `sections` (the diff's own name for it): its changed lines by state as ranges, as the block
 * writes them (`lineOf`), within `maxBytes` UTF-8 bytes. Undefined for a file with no added row, so none in `sections`, and when not even
 * a count of the ranges left fits in `maxBytes`.
 */
export function coverageLine(file: string, states: CoverageStates, sections: ReadonlyMap<string, string>, maxBytes: number): string | undefined {
  if (file === '') return undefined
  const lines = changedLinesOf(sections, file)
  return lines.length === 0
    ? undefined
    : lineOf(file, lines, states, { room: maxBytes, cost: utf8Length })
}

/**
 * The block a research request carries: the line of each file of `sections` that has an added row, in the diff's order, then
 * `and <n> more files` for the files the budget leaves out, the whole within `maxTokens` by `tokenBound`. Each file's line is cut to
 * the lesser of the room the block has left, after the line's newline and the count of the files after it, and `MAX_VOTE_COVERAGE`
 * bytes, so no one file pushes the later ones out, and a file's line is its vote line (`coverageLine`) whenever the room allows. The
 * block stops at the first file whose line does not fit even cut to its count of ranges, which is then counted with the files after it.
 * Undefined when no file has an added row, and when not even the count fits.
 */
export function testCoverageBlock(sections: ReadonlyMap<string, string>, states: CoverageStates, maxTokens: number): string | undefined {
  const changed = changedFiles(sections)
  if (changed.size === 0) return undefined
  const count = (files: number): string => `and ${files} more files`
  const kept: string[] = []
  let tokens = 0
  for (const [file, lines] of changed) {
    const separator = kept.length === 0
      ? 0
      : 1
    const after = changed.size - kept.length - 1
    const reserved = after === 0
      ? 0
      : 1 + tokenBound(count(after))
    const line = lineOf(file, lines, states, { room: MAX_VOTE_COVERAGE, cost: utf8Length }, { room: maxTokens - tokens - separator - reserved, cost: tokenBound })
    if (line === undefined) break
    kept.push(line)
    tokens += separator + tokenBound(line)
  }
  const left = changed.size - kept.length
  const block = (left === 0
    ? kept
    : [
        ...kept,
        count(left),
      ]).join('\n')
  return tokenBound(block) <= maxTokens
    ? block
    : undefined
}

/** The problems of a coverage report as the review records them: those its reader wrote, then `unreadable-entries` and `unmapped-paths` when it counted file records of either kind. */
function problemsOf(report: CoverageReport): ReportProblem[] {
  const problems: ReportProblem[] = [
    ...new Set(report.problems),
  ]
  if (report.unreadable > 0) problems.push('unreadable-entries')
  if (report.unmapped > 0) problems.push('unmapped-paths')
  return problems
}

/** What a coverage report's record counts over the changed lines of the diff. */
type Lines = NonNullable<ContextReport['lines']>

/** The counts of one report's states over the changed files of the diff: how many of the files it lists and how many changed lines each state holds, `not-measured` for every line of a report that cannot be used. */
function linesOf(report: CoverageReport, changed: ReadonlyMap<string, readonly number[]>): Lines {
  const states = mergeCoverage([report])
  const counts: Lines = {
    changedFiles: changed.size,
    measuredFiles: 0,
    covered: 0,
    partial: 0,
    zero: 0,
    notMeasured: 0,
    unmapped: report.unmapped,
    unreadable: report.unreadable,
  }
  for (const [file, lines] of changed) {
    if (states.has(file)) counts.measuredFiles += 1
    for (const line of lines) {
      const state = lineState(states, file, line)
      if (state === 'covered') counts.covered += 1
      else if (state === 'partial') counts.partial += 1
      else if (state === 'zero') counts.zero += 1
      else counts.notMeasured += 1
    }
  }
  return counts
}

/**
 * The record of each coverage report, in order: its own counts over the changed lines of `sections`, the filtered diff, whether its
 * file records are measured or not (`measuredFiles` of `changedFiles`, and each state's lines), and its status as a scanner report's
 * is read: `unreadable` when nothing of it was used (`missing`, `cannot-read`, `not-a-file`, `too-large`, `not-the-format`), `partial` when
 * file records were not read or not placed (`unreadable-entries`, `unmapped-paths`) or the reader says it was read in part, else `read`.
 * The record holds the hash of the file when its reader gave one, counts and code words, and no profile, no issues and no path or
 * text of the report.
 */
export function coverageRecords(reports: readonly CoverageReport[], sections: ReadonlyMap<string, string>): ContextReport[] {
  const changed = changedFiles(sections)
  return reports.map((report): ContextReport => {
    const problems = problemsOf(report)
    return {
      format: 'lcov',
      ...report.sha256 === undefined
        ? {}
        : { sha256: report.sha256 },
      status: problems.some(problem => UNREADABLE_PROBLEMS.has(problem))
        ? 'unreadable'
        : problems.length > 0
          ? 'partial'
          : 'read',
      problems,
      lines: linesOf(report, changed),
    }
  })
}

/** The text a coverage report is refused with when its shape is not the one the readers hand over. */
const NOT_A_REPORT = 'must be a coverage report as readContext reads it'

const count = z.int().min(0)

/** One coverage report, as a reader hands it over, and no field a reader does not write. */
const reportSchema = z.strictObject({
  sha256: z.string().regex(SHA256).optional(),
  problems: z.array(z.enum(READER_PROBLEMS)).max(READER_PROBLEMS.length),
  unreadable: count,
  unmapped: count,
  files: z.array(z.strictObject({
    path: z.string(),
    lines: z.array(z.strictObject({
      line: count,
      hits: count,
      missedBranch: z.literal(true).optional(),
    })),
  })),
})

/**
 * Every problem with the coverage reports a review's context holds, which an untyped caller can hand over as anything: a list of at
 * most 16 (`MAX_REPORTS`), at `root`, then each report's own problem at `<root>.<n>`: a shape other than the readers' (the path of the
 * first field that does not match, which is never a value, and no key the report holds that a reader does not write).
 */
export function coverageReportIssues(reports: unknown, root: string): ConfigIssue[] {
  if (!Array.isArray(reports) || reports.length > MAX_REPORTS) {
    return [
      { path: root, message: `must be an array of at most ${MAX_REPORTS} coverage reports` },
    ]
  }
  return Array.from<unknown>(reports).flatMap((report, index): ConfigIssue[] => {
    const read = reportSchema.safeParse(report)
    if (read.success) return []
    const where = issuePath(read.error.issues[0]?.path ?? [])
    return [
      {
        path: `${root}.${index}`,
        message: where === ''
          ? NOT_A_REPORT
          : `${NOT_A_REPORT}: ${where} does not match`,
      },
    ]
  })
}
