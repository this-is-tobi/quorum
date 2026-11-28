import type { CoverageFile, CoverageLine, CoverageReport } from '../core/types.ts'
import { reportPath } from './paths.ts'
import type { ReportPaths } from './paths.ts'

/** What a reader hands over: a report, less what the caller that read the file adds. */
type ReaderResult = Omit<CoverageReport, 'sha256'>

/** A number a row holds: decimal digits alone, which a safe integer can be. */
const DIGITS = /^\d+$/

/** The fields of a `DA` row: its line, its hits and a checksum, which is never read. */
const DA_FIELDS = 3

/** The fields of a `BRDA` row: its line, block, branch and the times it was taken. */
const BRDA_FIELDS = 4

/** `text` as a safe integer of at least 0, or undefined when it is anything else: a sign, a fraction, an exponent, a space, a blank, or a number past 2^53 - 1. */
function numberOf(text: string): number | undefined {
  if (!DIGITS.test(text)) return undefined
  const value = Number(text)
  return Number.isSafeInteger(value)
    ? value
    : undefined
}

/** The rows of `text`, each less the carriage return a tracefile written on Windows ends it with, read one at a time so no list of them is held. */
function* rowsOf(text: string): Generator<string> {
  for (let start = 0; start <= text.length;) {
    const found = text.indexOf('\n', start)
    const end = found === -1
      ? text.length
      : found
    yield end > start && text.endsWith('\r', end)
      ? text.slice(start, end - 1)
      : text.slice(start, end)
    start = end + 1
  }
}

/** A file record while its rows are read. */
interface Open {
  /** The repository path of the file, or undefined for a record the path rules cannot place, whose rows are not read. */
  readonly path: string | undefined
  readonly lines: CoverageLine[]
  /** The lines a branch was missed on, applied to the record's lines when it closes, since a record may write its branches before or after its lines. */
  readonly missed: Set<number>
  /** A row of the record is no row quorum reads: the record is unreadable and none of its lines is kept. */
  unreadable: boolean
}

/** Marks a record unreadable and frees what it holds. */
function refuse(record: Open): void {
  record.unreadable = true
  record.lines.length = 0
  record.missed.clear()
}

/** Applies a `DA:<line>,<count>[,<checksum>]` row; the record is unreadable when the row holds another number of fields, or a line or a count that is no safe non-negative integer. */
function addLine(record: Open, row: string): void {
  const fields = row.slice('DA:'.length).split(',', DA_FIELDS + 1)
  const line = fields.length > 1 && fields.length <= DA_FIELDS
    ? numberOf(fields[0])
    : undefined
  const hits = line === undefined
    ? undefined
    : numberOf(fields[1])
  if (line === undefined || hits === undefined) refuse(record)
  else record.lines.push({ line, hits })
}

/**
 * Applies a `BRDA:<line>,<block>,<branch>,<taken>` row: a branch taken `-` (never evaluated) or 0 times is missed, and the block and the
 * branch are as their writer spells them. The record is unreadable when the row holds another number of fields, or a line, or a number of
 * times taken, that is no safe non-negative integer (or `-`).
 */
function addBranch(record: Open, row: string): void {
  const fields = row.slice('BRDA:'.length).split(',', BRDA_FIELDS + 1)
  const line = fields.length === BRDA_FIELDS
    ? numberOf(fields[0])
    : undefined
  const taken = fields[3] === '-'
    ? 0
    : numberOf(fields[3] ?? '')
  if (line === undefined || taken === undefined) refuse(record)
  else if (taken === 0) record.missed.add(line)
}

/** The file a record that closed with no fault holds: each line it lists, with a missed branch where one was missed. */
function fileOf(path: string, record: Open): CoverageFile {
  return {
    path,
    lines: record.missed.size === 0
      ? record.lines
      : record.lines.map(({ line, hits }): CoverageLine => record.missed.has(line)
          ? { line, hits, missedBranch: true }
          : { line, hits }),
  }
}

/** What reads a row of a record, by what the row starts with: any other row is read past. */
function readerOf(row: string): typeof addLine | undefined {
  if (row.startsWith('DA:')) return addLine
  return row.startsWith('BRDA:')
    ? addBranch
    : undefined
}

/**
 * The files of an lcov tracefile, from its text. `SF:<path>` opens a file's record and `end_of_record` closes it; `DA:<line>,<count>[,<checksum>]`
 * gives a line's hits and `BRDA:<line>,<block>,<branch>,<taken>` a branch, which marks its line as having a missed branch when it was
 * taken `-` or 0 times, whichever of the two rows comes first in the record; every other row is read past. A record is read alone and
 * counted once. It is `unreadable` when a row of it is no row quorum reads (a line or a count that is no safe non-negative integer, a
 * row with another number of fields), or when it is never closed (another `SF` row or the end of the text comes first); a `DA`,
 * `BRDA` or `end_of_record` row that stands outside every record is counted `unreadable` too. A record whose path the path rules
 * cannot place (`reportPath`, so a path is compared and never opened) is `unmapped`, and its rows are not read. The others are
 * read, so a record that is lost costs its own file and no other. A text with no `SF` row is no tracefile: `not-the-format`. It
 * never throws, and holds no text of the file but the paths it places. A file listed twice, and a line listed twice, are as the
 * file lists them: `mergeCoverage` takes the strongest state of each line.
 */
export function lcovReport(text: string, paths: ReportPaths): ReaderResult {
  const files: CoverageFile[] = []
  let unreadable = 0
  let unmapped = 0
  let seen = false
  let open: Open | undefined
  /** Ends the open record, which an `end_of_record` row has closed or not, and counts it or keeps it. */
  const end = (closed: boolean): void => {
    if (open === undefined) return
    if (open.path === undefined) unmapped += 1
    else if (open.unreadable || !closed) unreadable += 1
    else files.push(fileOf(open.path, open))
    open = undefined
  }
  for (const row of rowsOf(text)) {
    if (row.startsWith('SF:')) {
      end(false)
      seen = true
      open = {
        path: reportPath(row.slice('SF:'.length), paths, 'path'),
        lines: [],
        missed: new Set(),
        unreadable: false,
      }
    } else if (row === 'end_of_record') {
      if (open === undefined) unreadable += 1
      end(true)
    } else {
      const read = readerOf(row)
      if (read === undefined) continue
      if (open === undefined) unreadable += 1
      else if (open.path !== undefined && !open.unreadable) read(open, row)
    }
  }
  end(false)
  return seen
    ? {
        problems: [],
        unreadable,
        unmapped,
        files,
      }
    : {
        problems: ['not-the-format'],
        unreadable: 0,
        unmapped: 0,
        files: [],
      }
}
