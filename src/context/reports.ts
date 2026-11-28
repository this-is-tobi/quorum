import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { decode, isPlainObject, readBounded } from '../config/load.ts'
import type { ResolvedConfig } from '../config/resolve.ts'
import { isSafeSegment } from '../core/errors.ts'
import type { ConfigIssue } from '../core/errors.ts'
import { MAX_REPORT_BYTES } from '../core/reports.ts'
import type { CoverageReport, ReaderProblem, ScannerReport } from '../core/types.ts'
import { lcovReport } from './lcov.ts'
import type { ReportPaths } from './paths.ts'
import { sarifReport } from './sarif.ts'
import { sonarqubeReport } from './sonarqube.ts'

/**
 * One report a review is asked to read: the format its file is in, the file (a path, relative to the working directory or absolute) and, for a
 * scanner report (`sarif`, `sonarqube`), the profile it feeds. A scanner request that names no profile feeds the one profile that runs. An lcov
 * request names none: a coverage report is read by every profile that reads test coverage, and the profile it would name is no part of its type.
 */
export type ReportRequest
  = | { readonly format: 'sarif' | 'sonarqube', readonly path: string, readonly profile?: string }
    | { readonly format: 'lcov', readonly path: string, readonly profile?: undefined }

/** What `readReports` makes of its requests: the scanner reports and the coverage reports, each in the order the requests name them. */
export interface ReadReports {
  readonly reports: ScannerReport[]
  readonly testCoverage: CoverageReport[]
}

/** A reader of a scanner format: the report its text holds, less what the caller that read the file adds. */
type ScannerReader = (text: string, paths: ReportPaths) => Omit<ScannerReport, 'format' | 'profile' | 'sha256'>

/** A reader of a coverage format: the report its text holds, less the hash the caller that read the file adds. */
type CoverageReader = (text: string, paths: ReportPaths) => Omit<CoverageReport, 'sha256'>

/** The reader of a format, and what it reads: a scanner report (of its `format`), which feeds a profile, or a coverage report, which feeds every profile that reads test coverage. */
type Reader
  = | { readonly kind: 'scanner', readonly format: ScannerReport['format'], readonly read: ScannerReader }
    | { readonly kind: 'coverage', readonly read: CoverageReader }

/** The reader of each format, as a record so that a format added to `ReportRequest` fails to compile until it has one. */
const READERS: Readonly<Record<ReportRequest['format'], Reader>> = {
  sarif: { kind: 'scanner', format: 'sarif', read: sarifReport },
  sonarqube: { kind: 'scanner', format: 'sonarqube', read: sonarqubeReport },
  lcov: { kind: 'coverage', read: lcovReport },
}

/**
 * Whether `request` is a request `readReports` can read, which a request a library caller wrote without types may not be: an object
 * of data whose `format` is one of the formats there is a reader for, and whose `path` is a string, and that names no profile when it is
 * an lcov request. A scanner request's `profile` is not part of the shape, since the profile it names is checked against the profiles that
 * run (`reportRequestIssues`).
 */
export function isReportRequest(request: unknown): request is ReportRequest {
  return isPlainObject(request)
    && typeof request.path === 'string'
    && typeof request.format === 'string'
    && Object.hasOwn(READERS, request.format)
    && (request.format !== 'lcov' || request.profile === undefined)
}

/** The size cap in the words the bounded reader says it in. */
const SIZE = `${MAX_REPORT_BYTES / (1024 * 1024)} MiB`

/** What a failed read of the bounded reader means for a report: the words it says, and the problem a report records for them. Any other is a file that cannot be read. */
const FILE_PROBLEMS: ReadonlyMap<string, ReaderProblem> = new Map([
  ['does not exist', 'missing'],
  ['is a symbolic link', 'not-a-file'],
  ['is not a file', 'not-a-file'],
  [`is over ${SIZE}`, 'too-large'],
])

/** What is wrong with the profile a report names, given the ids of the profiles that run: nothing, or the words of its error. */
function profileProblem(profile: string | undefined, running: readonly string[]): string | undefined {
  if (profile === undefined) {
    return running.length > 1
      ? 'must name a profile when several run'
      : undefined
  }
  if (running.includes(profile)) return undefined
  return isSafeSegment(profile)
    ? `names the profile "${profile}", which does not run`
    : 'names a profile that does not run'
}

/** The words of the error of an lcov report while no profile that runs reads test coverage. */
const NO_COVERAGE_READER = 'no profile that runs reads test coverage, as best-practices does'

/**
 * The configuration errors of the reports a review is asked to read, each at the flag of its format (`--sarif`, `--sonarqube`, `--lcov`)
 * and none repeated: a scanner report for a profile that does not run (`names the profile "<id>", which does not run`, the id left out when
 * it is no safe name to print), a scanner report that names no profile while several run (`must name a profile when several run`), and an lcov
 * report while no profile that runs reads test coverage (`no profile that runs reads test coverage, as best-practices does`). A typo never
 * drops a report silently. The CLI runs it right after the config loads and `readContext` runs it again.
 */
export function reportRequestIssues(config: ResolvedConfig, requests: readonly ReportRequest[]): ConfigIssue[] {
  const running = config.profiles.map(({ profile }) => profile.id)
  const reads = config.profiles.some(({ profile }) => profile.testCoverage === true)
  const issues: ConfigIssue[] = []
  for (const request of requests) {
    const path = `--${request.format}`
    const message = request.format === 'lcov'
      ? reads
        ? undefined
        : NO_COVERAGE_READER
      : profileProblem(request.profile, running)
    if (message !== undefined && !issues.some(issue => issue.path === path && issue.message === message)) issues.push({ path, message })
  }
  return issues
}

/** What a read of a report's file gives: its text with the hash of the bytes, or the problem that kept the text from being read, with the hash when any bytes were. */
type Source
  = | { readonly text: string, readonly sha256: string }
    | { readonly problem: ReaderProblem, readonly sha256?: string }

/**
 * One report's file, read through the bounded reader as a regular file, never through a link, of at most `MAX_REPORT_BYTES`, then its
 * bytes hashed and decoded as UTF-8: the checks of every format, kept in one place. A file that cannot be read is no throw: it is the
 * problem it has, so a scan job that crashed costs its report and never the model's review.
 */
async function readSource(path: string, cwd: string): Promise<Source> {
  const bytes = await readBounded(resolve(cwd, path), MAX_REPORT_BYTES, SIZE, { noFollow: true })
  if ('problem' in bytes) return { problem: FILE_PROBLEMS.get(bytes.problem) ?? 'cannot-read' }
  const sha256 = createHash('sha256').update(bytes.value).digest('hex')
  const text = decode(bytes.value)
  return 'problem' in text
    ? { problem: 'not-the-format', sha256 }
    : { text: text.value, sha256 }
}

/** The report of a scanner file that gave no text: the format, the profile and the one problem, with the hash of the bytes when any were read. */
function unreadableScanner(format: ScannerReport['format'], profile: string, source: { readonly problem: ReaderProblem, readonly sha256?: string }): ScannerReport {
  return {
    format,
    profile,
    ...source.sha256 === undefined
      ? {}
      : { sha256: source.sha256 },
    problems: [source.problem],
    skipped: 0,
    unreadable: 0,
    issues: [],
  }
}

/** The report of a coverage file that gave no text: the one problem, with the hash of the bytes when any were read, and no file. */
function unreadableCoverage(source: { readonly problem: ReaderProblem, readonly sha256?: string }): CoverageReport {
  return {
    ...source.sha256 === undefined
      ? {}
      : { sha256: source.sha256 },
    problems: [source.problem],
    unreadable: 0,
    unmapped: 0,
    files: [],
  }
}

/**
 * The reports `requests` name, read one at a time in the order given (each file's buffer is freed before the next is read, so 16
 * reports never hold 16 buffers at once), by the reader of each format. A scanner report is for the profile it names, else for the first
 * of `options.profiles`, the one that runs when only one does; a coverage report names none. Each path is read from `options.cwd` unless it
 * is absolute, and is opened by no other path. The paths the reports name follow `options.paths`. It never throws for a file: a missing one,
 * a link, a file that is no regular file or is over 16 MiB, one that is no UTF-8 text and one in no known format is a report with its
 * problem. The scanner reports are in `reports` and the coverage reports in `testCoverage`, each list in the order of the requests.
 */
export async function readReports(requests: readonly ReportRequest[], options: { readonly cwd: string, readonly paths: ReportPaths, readonly profiles: readonly string[] }): Promise<ReadReports> {
  const reports: ScannerReport[] = []
  const testCoverage: CoverageReport[] = []
  for (const request of requests) {
    const reader = READERS[request.format]
    const source = await readSource(request.path, options.cwd)
    if (reader.kind === 'coverage') {
      testCoverage.push('problem' in source
        ? unreadableCoverage(source)
        : {
            sha256: source.sha256,
            ...reader.read(source.text, options.paths),
          })
    } else {
      const { format } = reader
      const profile = request.profile ?? options.profiles[0]
      reports.push('problem' in source
        ? unreadableScanner(format, profile, source)
        : {
            format,
            profile,
            sha256: source.sha256,
            ...reader.read(source.text, options.paths),
          })
    }
  }
  return { reports, testCoverage }
}
