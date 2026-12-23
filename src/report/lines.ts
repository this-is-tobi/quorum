/**
 * The pieces of a line that the text report, the Markdown summary and the progress lines of the CLI write one
 * way: how many of a thing, a file left out, where a flag points, the words of a gap, the words of a verdict, a
 * source, a finding's level, votes, rule, scanner and test coverage, its place among the findings and its evidence's rows, a document a review read
 * and each profile's summary of them, a scanner or coverage report a review read, the scanner issues the panel dismissed, how many rules a profile sent, what each role cost (the by-role line and the tokens
 * clause), the words of a judge's result, and the numbers a person reads: a token count scaled and a duration in one form (past a minute in minutes). None makes its text inert: a file name is a diff's and a
 * flag's detail a diff's too, so the line that holds them passes through `inertLine` whole.
 */

import { DOCUMENT_KINDS, quotedPath } from '../core/documents.ts'
import { durationText } from '../core/duration.ts'
import { ownData } from '../core/facts.ts'
import type { Outcome, OutcomeStatus } from '../core/outcome.ts'
import { failsItsProfile } from '../core/outcome.ts'
import { RELATED_VALUES } from '../core/related.ts'
import { plural } from '../core/words.ts'
import type { ContextDocument, ContextRecord, ContextReport, CoverageEntry, CoverageStatus, DocumentKind, Flag, IncompleteReason, IssueOutcome, LeftOutFile, LensVote, LineTestCoverage, ProfileMeta, PublicMeta, PublicProfileMeta, PublicVerdict, PublicView, PublicVote, QuorumMeta, QuorumResult, RelatedCode, RelatedCodeMeta, RelatedExcerpt, RelatedStart, ResearchRecord, ReviewSource, ScannerFound, StageName, Usage, Verdict, VoteFailure } from '../core/types.ts'
import { voteFailed } from './view.ts'

/** A token count told in three significant digits at most, floored: `999`, `1.23k`, `12.3k`, `812k`, `9.86M`. */
export function tokenWords(tokens: number): string {
  const count = Math.max(0, Math.floor(tokens))
  if (count < 1000) return String(count)
  const units = ['k', 'M', 'B', 'T']
  let scale = 1000
  let unit = 0
  while (unit < units.length - 1 && count >= scale * 1000) {
    scale *= 1000
    unit += 1
  }
  const whole = Math.floor(count / scale)
  const decimals = whole < 10
    ? 2
    : whole < 100
      ? 1
      : 0
  const steps = 10 ** decimals
  return `${(Math.floor(count / (scale / steps)) / steps).toFixed(decimals)}${units[unit]}`
}

/** The count of a noun and a duration in words are the core's, which related code and the core's own details write theirs with; the reports import them from here. */
export { durationText, plural }

/**
 * A file the review left out as a line names it: the file as a JSON string, as a flag's is, or `<no path>` for
 * the empty name, which stands for a part of the diff no header names, then its reason in parentheses, a skipped
 * or a held file with its rule: `".env" (secret: name)`.
 */
export function leftOutEntry(entry: LeftOutFile): string {
  const file = entry.file === ''
    ? '<no path>'
    : JSON.stringify(entry.file)
  const reason = 'rule' in entry
    ? `${entry.reason}: ${entry.rule}`
    : entry.reason
  return `${file} (${reason})`
}

/** Where a flag points: the file as a JSON string, with the line when it has one, else the line alone, then ` for <profile>` when the flag is about one. */
export function flagWhere({ file, line, profile }: Flag): string {
  const place = flagFile(file, line)
  return profile === undefined
    ? place
    : `${place} for ${profile}`
}

/** The place a flag names in the file it is about: the file as a JSON string, with the line when it has one, else the line alone. */
function flagFile(file: string | undefined, line: number | undefined): string {
  if (file !== undefined && line !== undefined) return ` at ${JSON.stringify(file)}:${line}`
  if (file !== undefined) return ` at ${JSON.stringify(file)}`
  if (line !== undefined) return ` at line ${line}`
  return ''
}

/** A path as a column of a line: bare when it holds ASCII letters, digits and `._/@+~=,-` only, so a terminal can link it, else a JSON string, so no space, quote or colon in a name can pass for a column. */
export function pathText(path: string): string {
  return /^[\w./@+~=,-]+$/.test(path)
    ? path
    : JSON.stringify(path)
}

/** `names` as `a`, `a and b` or `a, b and c`. */
export function listed(names: readonly string[]): string {
  if (names.length < 2) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/** What a line calls each kind of document. */
const KIND_WORDS: Readonly<Record<DocumentKind, string>> = {
  guidelines: 'guidelines',
  'do-not-report': 'do-not-report text',
  rules: 'rules',
}

/** How many characters of a commit's id, and of a document's hash, a line shows. */
export const SHORT_COMMIT = 7
const SHORT_HASH = 12

/** How a line writes what it names of a document that has a place: its path, its commit and its hash. */
export interface DocumentShow {
  readonly path: (path: string) => string
  readonly commit: (id: string) => string
  readonly hash: (digits: string) => string
}

/** The log's and the text report's way: a path as JSON, cut at 100 code points, the rest as it is. */
const PLAIN: DocumentShow = {
  path: quotedPath,
  commit: id => id,
  hash: digits => digits,
}

/** Where a document came from: the profile's own text, a file and its hash, text the config holds, or a path of the repository at a commit. */
function documentOrigin(record: ContextDocument, show: DocumentShow): string {
  switch (record.origin) {
    case 'profile':
      return 'of the profile'
    case 'config':
      return record.sha256 === undefined
        ? 'written in the config'
        : `from a file, sha256 ${show.hash(record.sha256.slice(0, SHORT_HASH))}`
    default:
      return `${show.path(record.path ?? '')} at ${show.commit((record.commit ?? '').slice(0, SHORT_COMMIT))}`
  }
}

/** What the cleaner removed from a document, as `; the cleaner removed 3 hidden character(s) and 1 comment(s)`, and nothing when it removed none. */
function removedWords({ characters, comments, entities }: ContextDocument['removed']): string {
  const removed = [
    ...characters > 0
      ? [`${characters} hidden character(s)`]
      : [],
    ...comments > 0
      ? [`${comments} comment(s)`]
      : [],
    ...entities > 0
      ? [`${entities} character reference(s)`]
      : [],
  ]
  return removed.length === 0
    ? ''
    : `; the cleaner removed ${listed(removed)}`
}

/** What a document read holds, as a person compares it: its bytes as sent, an integer, since the caps are in bytes, or, for a rules document, its count of rules. */
function documentSize(record: ContextDocument): string {
  return record.kind === 'rules'
    ? `${record.rules ?? 0} rule(s)`
    : `${record.bytes} bytes`
}

/** A document's words in two parts: the `head`, which ends at the first comma or colon and holds the path, the commit or the hash whole, and the `tail`, the rest. `head`, a space and `tail` are the sentence. */
export interface DocumentParts {
  readonly head: string
  readonly tail: string
}

/**
 * A document a review read, in words quorum wrote: its profile and kind, where it came from and a comma (a colon for a
 * missing one), which are the head; then its bytes as sent (a rules document's count of rules), or that an optional one was
 * missing, then what the cleaner removed from it, which are the tail. `show` writes the path, the commit and the hash a
 * place names, so the log and the Markdown summary write one sentence. It never holds the document's text, and bytes are
 * integers, since a person compares them with the caps.
 */
function documentParts(record: ContextDocument, show: DocumentShow): DocumentParts {
  const missing = record.status === 'missing'
  return {
    head: `${record.profile} ${KIND_WORDS[record.kind]} ${documentOrigin(record, show)}${missing
      ? ':'
      : ','}`,
    tail: `${missing
      ? 'missing, and optional'
      : documentSize(record)}${removedWords(record.removed)}`,
  }
}

/** A document as the sentence `documentParts` splits: `<profile> <kind> <where from>, <bytes> bytes`, or `<k> rule(s)` for a rules document. */
export function documentWords(record: ContextDocument, show: DocumentShow): string {
  const { head, tail } = documentParts(record, show)
  return `${head} ${tail}`
}

/** The line a document has in the log: `context: <profile> <kind> <where from>, <bytes> bytes` (`, <k> rule(s)` for a rules document), as `documentWords` says it. */
export function documentLine(record: ContextDocument): string {
  return `context: ${documentWords(record, PLAIN)}`
}

/** The line of `documentLine` in two parts, for a report that wraps its tail and keeps its head whole: the path stays on one line. */
export function documentLineParts(record: ContextDocument): DocumentParts {
  const { head, tail } = documentParts(record, PLAIN)
  return { head: `context: ${head}`, tail }
}

/** How many rules a profile lists and how many its review sent, as `ProfileMeta.rules` and the `context` event hold them. */
export type RuleCounts = ProfileMeta['rules']

/**
 * `3 of 5 sent`: the rules a review sent of those a profile lists, then `, so its research asks nothing` when `asksNothing`:
 * the profile requires a rule and was sent none, so its finder was never called and its files read as reviewed. `0 of 0 sent` is
 * a profile that requires a rule and lists none.
 */
export function ruleCountWords({ listed, sent }: RuleCounts, asksNothing = false): string {
  return `${sent} of ${listed} sent${asksNothing
    ? ', so its research asks nothing'
    : ''}`
}

/** What a result records of a profile's rules, as `contextSummary` and the text report read it. */
export type ProfileRules = Pick<ProfileMeta, 'rules' | 'asksNothing'>

/** A profile's rules from `profiles` (a result's `meta.profiles`, read as own data): none for a profile with no entry. */
function rulesOf(profiles: Readonly<Record<string, ProfileRules>>, profile: string): ProfileRules | undefined {
  return ownData(profiles, profile) as ProfileRules | undefined
}

/** Whether a profile's rules are worth words: it lists a rule, or its research asked nothing (it requires a rule and lists none, or sent none). */
function hasRulesToTell(rules: ProfileRules | undefined): rules is ProfileRules {
  return rules !== undefined && (rules.rules.listed > 0 || rules.asksNothing === true)
}

/** The rules part of a profile's summary line, `rules 3 of 5 sent` and `, so its research asks nothing` for a profile that asked nothing: none for a profile that lists no rule and requires none. */
function rulesPart(rules: ProfileRules | undefined): string[] {
  return hasRulesToTell(rules)
    ? [`${KIND_WORDS.rules} ${ruleCountWords(rules.rules, rules.asksNothing === true)}`]
    : []
}

/** The parts of one profile's summary line: the bytes of each kind of text it read, the rules it sent, its optional documents missing and the documents the cleaner removed text from. A profile that lists no rule and requires none has no rules part. */
function summaryParts(documents: readonly ContextDocument[], rules: ProfileRules | undefined): string[] {
  const kinds = DOCUMENT_KINDS.filter(kind => kind !== 'rules').flatMap((kind) => {
    const read = documents.filter(document => document.kind === kind && document.status === 'read')
    return read.length === 0
      ? []
      : [`${KIND_WORDS[kind]} ${read.reduce((bytes, document) => bytes + document.bytes, 0)} bytes`]
  })
  const missing = documents.filter(document => document.status === 'missing').length
  const cleaned = documents.filter(({ removed }) => removed.characters + removed.comments + removed.entities > 0).length
  return [
    ...kinds,
    ...rulesPart(rules),
    ...missing > 0
      ? [`${missing} optional document(s) missing`]
      : [],
    ...cleaned > 0
      ? [`hidden text removed from ${cleaned}`]
      : [],
  ]
}

/**
 * One summary line for each profile that has something to summarize, in the order the review's records first name them, then
 * those with no record in the order of `profiles`: `context: <profile>: guidelines 1830 bytes, rules 3 of 5 sent, 1 optional document(s)
 * missing, hidden text removed from 1`. The rules part, `rules <sent> of <listed> sent`, is read from the profile's entry in
 * `profiles` (a result's `meta.profiles`) and written for a profile that lists a rule, and with `, so its research asks nothing` for
 * a profile that asked nothing, which has a line of its own, `context: <profile>: rules 0 of 0 sent, so its research asks nothing`,
 * when it has no document. A profile whose only record is a rules file that holds none has no line.
 */
export function contextSummary(record: ContextRecord, profiles: Readonly<Record<string, ProfileRules>> = {}): string[] {
  const byProfile = new Map<string, ContextDocument[]>()
  for (const document of record.documents) {
    byProfile.set(document.profile, [
      ...byProfile.get(document.profile) ?? [],
      document,
    ])
  }
  for (const profile of Object.keys(profiles)) {
    if (!byProfile.has(profile) && rulesOf(profiles, profile)?.asksNothing === true) byProfile.set(profile, [])
  }
  return [...byProfile].flatMap(([profile, documents]) => {
    const parts = summaryParts(documents, rulesOf(profiles, profile))
    return parts.length === 0
      ? []
      : [`context: ${profile}: ${parts.join(', ')}`]
  })
}

/** The counts of a report's issues when its record holds none: a record a program wrote by hand, which says nothing of its issues. */
const NO_ISSUES: NonNullable<ContextReport['issues']> = {
  listed: 0,
  used: 0,
  fileLevel: 0,
  held: 0,
  unmapped: 0,
  notInChange: 0,
  leftOut: 0,
  unchanged: 0,
  capped: 0,
  skipped: 0,
  unreadable: 0,
}

/** The counts of a coverage report's record when it holds none: a record a program wrote by hand, which says nothing of its lines. */
const NO_LINES: NonNullable<ContextReport['lines']> = {
  changedFiles: 0,
  measuredFiles: 0,
  covered: 0,
  partial: 0,
  zero: 0,
  notMeasured: 0,
  unmapped: 0,
  unreadable: 0,
}

/** What `reportWords` says of each outcome that left an issue aside, in the order it says them. */
const OUTCOME_WORDS: ReadonlyArray<readonly [IssueOutcome, string]> = [
  ['notInChange', 'not in the change'],
  ['unchanged', 'on unchanged lines'],
  ['leftOut', 'on files left out'],
  ['skipped', 'skipped by the scanner or a person'],
  ['unmapped', 'unmapped'],
  ['held', 'held as credentials'],
  ['capped', 'past the cap'],
  ['unreadable', 'unreadable'],
]

/** What a coverage report's tail says: the changed files it measures and the changed lines by state, then `; read in part` for a report that was, after the colon that stands for the profile no coverage report names. */
function coverageTail({ lines, status }: ContextReport): string {
  const { changedFiles, measuredFiles, zero, partial, notMeasured, covered } = lines ?? NO_LINES
  return [
    `: ${measuredFiles} of ${changedFiles} changed file(s) measured`,
    `${zero} changed line(s) with zero hits, ${partial} with a missed branch, ${notMeasured} not measured, ${covered} covered`,
    ...status === 'partial'
      ? ['read in part']
      : [],
  ].join('; ')
}

/** A report's words in two parts: the `head`, `<n> <format>` and the scanner's name as a JSON string, which stays whole, and the `tail`, the rest, which starts with `for <profile>:` or with a colon when the record names no profile. */
export interface ReportParts {
  readonly head: string
  readonly tail: string
}

/**
 * A scanner or coverage report as the progress lines and the text report write it, at its place `place` from 1 among `meta.context.reports`, in two
 * parts, so a report that wraps its tail keeps the scanner's name whole: the head is `<n> <format>` and `"<scanner>"` when the record has
 * one, the tail `for <profile>: <used> of <listed> issues used`, then ` (<f> file-level)` when some of the used issues were, then each
 * outcome above 0 after `; `, in a fixed order (`13 not in the change`, `2 unmapped`, `1 held as credentials`), then `; read in part`
 * for a report that was. A coverage report (`lcov`) names no profile, so its tail starts with its colon and holds its counts, all of them,
 * 0 included: `: <m> of <c> changed file(s) measured; <z> changed line(s) with zero hits, <p> with a missed branch, <u> not measured, <v> covered`,
 * then `; read in part` for one that was. A report that could not be read has no count: the tail is `for <profile>: could not be read`. The scanner's name,
 * which the report wrote and the core cleaned, is a JSON string, so no quote or line break in it ends the name; the profile is left out
 * when the record has none, and the tail then starts with its colon. `name` writes the scanner's name, a JSON string by default; the Markdown
 * summary passes `codeSpan`. The words are not inert: the line that holds them passes `inertLine` whole.
 */
export function reportLineParts(record: ContextReport, place: number, name: (scanner: string) => string = scanner => JSON.stringify(scanner)): ReportParts {
  const scanner = record.scanner === undefined
    ? ''
    : ` ${name(record.scanner)}`
  const profile = record.profile === undefined
    ? ''
    : `for ${record.profile}`
  const head = `${place} ${record.format}${scanner}`
  if (record.status === 'unreadable') return { head, tail: `${profile}: could not be read` }
  if (record.format === 'lcov') {
    return {
      head,
      tail: coverageTail(record),
    }
  }
  const issues = record.issues ?? NO_ISSUES
  return {
    head,
    tail: [
      `${profile}: ${issues.used} of ${issues.listed} issues used${issues.fileLevel > 0
        ? ` (${issues.fileLevel} file-level)`
        : ''}`,
      ...OUTCOME_WORDS.flatMap(([outcome, words]) => issues[outcome] > 0
        ? [`${issues[outcome]} ${words}`]
        : []),
      ...record.status === 'partial'
        ? ['read in part']
        : [],
    ].join('; '),
  }
}

/** A scanner or coverage report as one sentence, `reportLineParts`' head and tail, a space between them but for a tail that starts with a colon: `1 sarif "Trivy" for security: 1 of 14 issues used (1 file-level); 13 not in the change`, `2 lcov: 3 of 4 changed file(s) measured; 9 changed line(s) with zero hits, 1 with a missed branch, 6 not measured, 40 covered`. `name` writes the scanner's name, as `reportLineParts` takes it. */
export function reportWords(record: ContextReport, place: number, name?: (scanner: string) => string): string {
  const { head, tail } = reportLineParts(record, place, name)
  return tail.startsWith(':')
    ? `${head}${tail}`
    : `${head} ${tail}`
}

/** Which scanner gave a finding: the scanner's name, `, file-level` when the issue had no line of its own and `, marked suppressed` when its report marks it, or nothing (the empty text) for a finding a model reported. */
export function scannerWords({ foundBy }: Verdict | PublicVerdict): string {
  if (foundBy.kind !== 'scanner') return ''
  return [
    foundBy.scanner,
    ...foundBy.fileLevel === true
      ? ['file-level']
      : [],
    ...foundBy.suppressed === true
      ? ['marked suppressed']
      : [],
  ].join(', ')
}

/** Whether the issue a scanner gave had no line of its own, so the finding stands on its file's first changed line: always false for a finding a model reported. */
export function isFileLevel({ foundBy }: Verdict | PublicVerdict): boolean {
  return foundBy.kind === 'scanner' && foundBy.fileLevel === true
}

/** Whether the report that gave a finding marks its issue as suppressed, which quorum does not honour: always false for a finding a model reported. */
export function isSuppressed({ foundBy }: Verdict | PublicVerdict): boolean {
  return foundBy.kind === 'scanner' && foundBy.suppressed === true
}

/** What `testCoverageWords` says of each state of a finding's line. `covered` means a test ran the line, not that a test checks it. */
const TEST_COVERAGE_WORDS: Readonly<Record<LineTestCoverage, string>> = {
  zero: 'zero hits',
  partial: 'a missed branch',
  covered: 'covered',
  'not-measured': 'not measured, so it rests on the diff alone',
}

/** The meta a result records for the profile of `verdict`, read as own data: none for a profile the result does not list. */
export function profileMetaOf(meta: QuorumMeta | PublicMeta, { profile }: Verdict | PublicVerdict): ProfileMeta | PublicProfileMeta | undefined {
  return ownData(meta.profiles, profile) as ProfileMeta | PublicProfileMeta | undefined
}

/**
 * The state of the test coverage of a finding's line, when its profile read a coverage report (`profile.testCoverage` is `read`) and the
 * finding holds one of the four states: else none. A profile that reads none, or that read no report, writes none, whatever a result
 * made by hand holds on its findings.
 */
export function testCoverageOf({ testCoverage }: Verdict | PublicVerdict, profile: ProfileMeta | PublicProfileMeta | undefined): LineTestCoverage | undefined {
  return profile?.testCoverage === 'read' && typeof testCoverage === 'string' && Object.hasOwn(TEST_COVERAGE_WORDS, testCoverage)
    ? testCoverage
    : undefined
}

/**
 * What the tests did to a finding's line, in words: `zero hits`, `a missed branch`, `covered` or `not measured, so it rests on the diff alone`,
 * or nothing (the empty text) for a finding of a profile that reads no test coverage, that read no report (`none`: the review's gap and the
 * profile's record say that once) or whose finding holds no state. `covered` means a test ran the line, not that a test checks it. The words
 * are quorum's, so they hold nothing of the change.
 */
export function testCoverageWords(verdict: Verdict | PublicVerdict, profile: ProfileMeta | PublicProfileMeta | undefined): string {
  const state = testCoverageOf(verdict, profile)
  return state === undefined
    ? ''
    : TEST_COVERAGE_WORDS[state]
}

/** How a source names the commit related code is read at, in a line: the merge base of a range, `HEAD` of the local and staged changes, the reviewed commit of a path review. */
export const RELATED_BASIS_WORDS: Readonly<Record<Extract<RelatedStart, { status: 'on' }>['basis'], string>> = {
  'merge-base': 'the merge base',
  head: 'HEAD',
  commit: 'the reviewed commit',
}

/** Why a review reads no related code though it was asked to, in the words after `since`. */
const RELATED_OFF_REASONS: Readonly<Record<Extract<RelatedStart, { status: 'off' }>['reason'], string>> = {
  diff: 'a diff names no commit to read it at',
  'no-commit-yet': 'the repository has no commit yet to read it at',
}

/** That a review reads no related code though it was asked to, and why: `off for this review, since a diff names no commit to read it at`. The log writes it as a warning after `related code: `, the text report's totals line after the same words, and the Markdown summary alone. */
export function relatedOffWords(reason: Extract<RelatedStart, { status: 'off' }>['reason']): string {
  return `off for this review, since ${RELATED_OFF_REASONS[reason]}`
}

/** How a review's source names the commit related code is read at, as `RELATED_BASIS_WORDS` words it, or nothing (the empty text) for a source that names none: a diff, or a source a later release adds. */
export function relatedBasisWords(source: ReviewSource): string {
  switch (source.kind) {
    case 'range':
      return RELATED_BASIS_WORDS['merge-base']
    case 'local':
    case 'staged':
      return RELATED_BASIS_WORDS.head
    case 'paths':
      return RELATED_BASIS_WORDS.commit
    default:
      return ''
  }
}

/** A review's related code that was read, which is the meta a review with it on records: the other form says why it was not. */
type RelatedRead = Extract<RelatedCodeMeta, { status: 'on' }>

/** The excerpts held back in a review, by kind, as `meta.relatedCode.held` counts them. */
type HeldKinds = RelatedRead['held']

/** What related code left out, in counts: a review's, from its totals, and a finding's, from its record, where the reason `none` names, if it names one, is a count of 1. */
interface LeftOut {
  readonly leftToDiff: number
  readonly tooCommon: number
  readonly member: number
  readonly moreNames: number
  readonly noFunction: number
  readonly pastCap: number
  readonly notSource: number
  readonly held: number
  readonly overRoom: number
  readonly unreadable: number
  readonly noRow: number
  readonly citedFile: number
  readonly reviewCap: number
  readonly stopped: number
}

/** One count of `LeftOut` in words: as the review's line says it, and as a finding's line says its own reason. */
interface LeftOutWords {
  readonly count: keyof LeftOut
  readonly review: (count: number, held: HeldKinds) => string
  readonly finding: (count: number) => string
}

/** The kinds of excerpt held back, as the review's line says them in parentheses, each left out at 0: ` (1 credential, 2 addressed to a reviewer)`. */
function heldKindWords({ credential, hidden, addressed }: HeldKinds): string {
  const kinds = [
    ...credential > 0
      ? [
          plural(credential, 'credential'),
        ]
      : [],
    ...hidden > 0
      ? [
          plural(hidden, 'hidden character'),
        ]
      : [],
    ...addressed > 0
      ? [`${addressed} addressed to a reviewer`]
      : [],
  ]
  return kinds.length === 0
    ? ''
    : ` (${kinds.join(', ')})`
}

/** The review's 32 MiB of files, which its cap counts in bytes. */
const REVIEW_MIB = RELATED_VALUES.reviewBlobBytes / 2 ** 20

/** A count a review and a finding both say in one way: the names and the excerpts. */
function alike(count: keyof LeftOut, words: (count: number) => string): LeftOutWords {
  return { count, review: words, finding: words }
}

/**
 * Each count of related code left out in words, in the order a line says them. A finding with no excerpt says why by these: the names and the
 * excerpts as a review's line does, and each of the others, which count findings and lookups in a review, as its own reason.
 */
const LEFT_OUT_WORDS: readonly LeftOutWords[] = [
  alike('leftToDiff', count => `${plural(count, 'name')} the change defines`),
  alike('tooCommon', count => `${plural(count, 'name')} too common`),
  alike('member', count => `${plural(count, 'member name')} defined more than once`),
  alike('moreNames', count => `${plural(count, 'name')} past the ${RELATED_VALUES.names} looked up`),
  {
    count: 'noFunction',
    review: count => `${plural(count, 'finding')} with no function around the cited row`,
    finding: () => 'no function around the cited row',
  },
  alike('pastCap', count => `${plural(count, 'excerpt')} past a finding's ${RELATED_VALUES.definitionExcerpts} definitions and ${RELATED_VALUES.callerExcerpts} callers`),
  alike('notSource', count => `${plural(count, 'excerpt')} not read as source`),
  {
    count: 'held',
    review: (count, held) => `${plural(count, 'excerpt')} held${heldKindWords(held)}`,
    finding: count => `${plural(count, 'excerpt')} held`,
  },
  alike('overRoom', count => `${plural(count, 'excerpt')} past a vote's room`),
  {
    count: 'unreadable',
    review: count => `${plural(count, 'lookup')} git failed`,
    finding: () => 'its lookup failed',
  },
  {
    count: 'noRow',
    review: count => `${plural(count, 'finding')} with no cited row`,
    finding: () => 'no cited row of its own',
  },
  {
    count: 'citedFile',
    review: count => `${plural(count, 'finding')} in a file related code does not read`,
    finding: () => 'its file is one related code does not read',
  },
  {
    count: 'reviewCap',
    review: count => `${plural(count, 'finding')} past the review's ${REVIEW_MIB} MiB of files`,
    finding: () => `past the review's ${REVIEW_MIB} MiB of files`,
  },
  {
    count: 'stopped',
    review: count => `${plural(count, 'finding')} stopped`,
    finding: () => 'stopped',
  },
]

/** What a finding's related code left out in counts: its record's, and 1 for the reason `none` names. */
function leftOutOf({ dropped, none }: RelatedCode): LeftOut {
  return {
    leftToDiff: dropped.leftToDiff,
    tooCommon: dropped.tooCommon,
    member: dropped.member,
    moreNames: dropped.moreNames,
    noFunction: dropped.noFunction === true
      ? 1
      : 0,
    pastCap: dropped.pastCap,
    notSource: dropped.notSource,
    held: dropped.held,
    overRoom: dropped.overRoom,
    unreadable: dropped.unreadable,
    noRow: none === 'no-row'
      ? 1
      : 0,
    citedFile: none === 'cited-file'
      ? 1
      : 0,
    reviewCap: none === 'review-cap'
      ? 1
      : 0,
    stopped: none === 'stopped'
      ? 1
      : 0,
  }
}

/** A repository's path as a line writes it, when `path` is no more than a name: itself. */
const asWritten = (path: string): string => path

/** The place an excerpt is read from, as a line writes it: `src/lib/paths.ts:9-31`, the file through `path`, which writes it as it is by default. */
export function relatedPlace({ file, start, end }: RelatedExcerpt, path: (file: string) => string = asWritten): string {
  return `${path(file)}:${start}-${end}`
}

/** One excerpt in a finding's line: its place, then what it answers, `the definition of safeJoin` or `a caller of serve`, then ` (cut)` for one cut at its byte cap. */
function excerptWords(excerpt: RelatedExcerpt, path: (file: string) => string): string {
  const answers = excerpt.kind === 'definition'
    ? 'the definition of'
    : 'a caller of'
  return `${relatedPlace(excerpt, path)}, ${answers} ${excerpt.name}${excerpt.cut === true
    ? ' (cut)'
    : ''}`
}

/** How many excerpts a lens was shown: `the first 2`, or `none`. */
function shownWords(shown: number): string {
  return shown === 0
    ? 'none'
    : `the first ${shown}`
}

/** The lenses whose request carried fewer excerpts than the finding was given, as the end of a finding's line: `; reachability was shown the first 1, defenses none`. A lens whose request was never built says nothing. */
function fewerWords(votes: readonly (LensVote | PublicVote)[], given: number): string {
  return votes.flatMap((vote) => {
    const shown = ownData(vote, 'relatedCode')
    return typeof shown === 'number' && shown < given
      ? [
          { angle: vote.angle, shown },
        ]
      : []
  }).map(({ angle, shown }, index) => index === 0
    ? `; ${angle} was shown ${shownWords(shown)}`
    : `, ${angle} ${shownWords(shown)}`).join('')
}

/**
 * What a finding's votes were given of the repository's code beyond the diff, after the `related code: ` of its line: its excerpts in the order
 * its voters carry them, each as `<file>:<start>-<end>, the definition of <name>` or `, a caller of <name>`, joined by `; `, then, for the lenses
 * whose request carried fewer, `; <lens> was shown the first <k>` and `, <lens> the first <k>` (`none` for 0); or, for a finding given none, `none (<reasons>)`,
 * its counts of what the rules left out and the reason `none` names, in `LEFT_OUT_WORDS`' order, or `nothing found`. `votes` are the finding's, a result's or a
 * public view's. The words are quorum's but for the file and the name, which the repository wrote, so the line that holds them passes `inertLine`, and a file is
 * written through `path`, as it is by default: a report that quotes an odd path as it quotes the one in a finding's head passes `pathText`, so a name holding `; ` cannot pass for two excerpts.
 */
export function relatedWords(code: RelatedCode, votes: readonly (LensVote | PublicVote)[], path: (file: string) => string = asWritten): string {
  if (code.excerpts.length > 0) return `${code.excerpts.map(excerpt => excerptWords(excerpt, path)).join('; ')}${fewerWords(votes, code.excerpts.length)}`
  return `none (${relatedReasonWords(code)})`
}

/** What the rules left out of a finding's related code, in `LEFT_OUT_WORDS`' order and a finding's own words, `2 names the change defines, 1 name too common`, or `undefined` when they read nothing to leave out. */
export function relatedLeftOutWords(code: RelatedCode): string | undefined {
  const left = leftOutOf(code)
  const reasons = LEFT_OUT_WORDS.flatMap(({ count, finding }) => left[count] > 0
    ? [
        finding(left[count]),
      ]
    : [])
  return reasons.length === 0
    ? undefined
    : reasons.join(', ')
}

/** What the rules left out of a finding's related code as `relatedLeftOutWords` words it, or `nothing found` when they read nothing to leave out. */
export function relatedReasonWords(code: RelatedCode): string {
  return relatedLeftOutWords(code) ?? 'nothing found'
}

/**
 * What a review's related code came to, after the commit it was read at: `<g> of <f> finding(s) given some; <e> excerpt(s), <b> bytes; <c> comment line(s)
 * left out; <counts>`, the comment lines and the counts left out at 0, and each count in `LEFT_OUT_WORDS`' order. The bytes are an integer, as a document's are.
 */
export function relatedCountWords(meta: RelatedRead): string {
  const { held } = meta
  const left: LeftOut = { ...meta.dropped, held: held.credential + held.hidden + held.addressed }
  const counts = LEFT_OUT_WORDS.flatMap(({ count, review }) => left[count] > 0
    ? [
        review(left[count], held),
      ]
    : [])
  return [
    `${meta.given} of ${plural(meta.findings, 'finding')} given some`,
    `${plural(meta.excerpts, 'excerpt')}, ${meta.bytes} bytes`,
    ...meta.commentLines > 0
      ? [`${plural(meta.commentLines, 'comment line')} left out`]
      : [],
    ...counts.length > 0
      ? [
          counts.join(', '),
        ]
      : [],
  ].join('; ')
}

/**
 * The line that ends the profiles in the text report: `related code at <short>, <basis>: <counts>` (`relatedCountWords`) with the first 7 characters of
 * the commit and `basis`, how the review's source names it (`relatedBasisWords`), left out when it names none; or, for a review that read none, why (`relatedOffWords`).
 */
export function relatedTotalsWords(meta: RelatedCodeMeta, basis: string): string {
  if (meta.status === 'off') return `related code: ${relatedOffWords(meta.reason)}`
  const at = [
    meta.commit.slice(0, SHORT_COMMIT),
    basis,
  ].filter(part => part !== '').join(', ')
  return `related code at ${at}: ${relatedCountWords(meta)}`
}

/** A verdict a scanner's report gave: its `foundBy` is the scanner's form. */
export type ScannerVerdict = (Verdict | PublicVerdict) & { readonly foundBy: ScannerFound }

/** The scanner issues the panel dismissed, in the order the result lists its discarded verdicts: those a scanner's report gave. The finder's discarded findings are only counted, and a public view lists these alone. */
export function dismissedScanner(input: QuorumResult | PublicView): ScannerVerdict[] {
  return (input.discarded as ReadonlyArray<Verdict | PublicVerdict>).filter((verdict): verdict is ScannerVerdict => verdict.foundBy.kind === 'scanner')
}

/**
 * What each reason of a gap says, in words quorum wrote: the public view has no detail, since a detail quotes a
 * file, a finder or a server, so a report of it writes these. Each line that holds them passes `inertLine`.
 */
export const GAP_WORDS: Readonly<Record<IncompleteReason, string>> = {
  'research-unusable': 'the research reply listed findings, but none could be read',
  'research-failed': 'a research call failed, so part of the change went unreviewed',
  'provider-down': 'a provider was down, so part of the work was never sent',
  'findings-capped': 'research reported more findings than the panel reviews, or listed every finding it was asked for, so it may have left some out',
  'finding-unreadable': 'the harness could not read a finding',
  'vote-failed': 'a failed vote could have raised a kept finding\'s level',
  'request-too-large': 'a request was refused as too large for its model',
  'too-large': 'a hunk fits in no research request of its model',
  'token-cap': 'the review\'s token cap stopped part of the work',
  'review-deadline': 'the review\'s deadline stopped part of the work',
  interrupted: 'the review was stopped before its end, so part of the work was never read',
  'reply-cut-off': 'a reply was cut off at its limit even for one hunk, so that hunk went unreviewed',
  binary: 'the diff carries no content for a binary file',
  submodule: 'the diff carries only a submodule\'s commit',
  secret: 'a file held back as a secret was sent to no model',
  'report-unreadable': 'a scanner or coverage report could not be read',
  'report-partial': 'a scanner or coverage report was read in part',
  'issues-capped': 'more scanner issues fell on the change than the panel reviews',
}

/**
 * What was reviewed, as a report names it: `diff`; `range <base>...<head>`; `<kind> on <head>` for a local or staged
 * review, or `<kind>, no commit yet` before a first commit; `paths at <commit>`; else `source unknown`. `id` writes
 * a commit's id: the text report's is its first seven characters, the summary's a code span of the whole.
 */
export function sourcePhrase(source: ReviewSource, id: (commit: string) => string): string {
  switch (source.kind) {
    case 'diff':
      return 'diff'
    case 'range':
      return `range ${id(source.base)}...${id(source.head)}`
    case 'local':
    case 'staged':
      return source.head === null
        ? `${source.kind}, no commit yet`
        : `${source.kind} on ${id(source.head)}`
    case 'paths':
      return `paths at ${id(source.commit)}`
    default:
      return 'source unknown'
  }
}

/** The commit a review's changes sit on: a range's head, a local or staged review's head (`null` before a first commit), a path review's commit, and `null` for a diff or a source no release knows. */
export function commitOf(source: ReviewSource): string | null {
  switch (source.kind) {
    case 'range':
    case 'local':
    case 'staged':
      return source.head
    case 'paths':
      return source.commit
    default:
      return null
  }
}

/**
 * What a profile's research came to, as the text report's line under its coverage (after its two leading spaces):
 * `research: <p> part(s), <l> finding(s) listed, <k> to the panel`, then `, <c> past the cap` when the cap left
 * some unread and `, <s> reply(ies) listed all they were asked for` when some replies did, so a count of 0 for either is left out.
 */
export function researchWords({ parts, listed, panel, capped, saturated }: ResearchRecord): string {
  return [
    `research: ${parts} part(s), ${listed} finding(s) listed, ${panel} to the panel`,
    ...capped > 0
      ? [`${capped} past the cap`]
      : [],
    ...saturated > 0
      ? [`${saturated} reply(ies) listed all they were asked for`]
      : [],
  ].join(', ')
}

/**
 * What a judge's result says in place of a profile's research counts, as the text report's line under its coverage (after its two leading
 * spaces): `judged: <p> given finding(s) to the panel, and no research`, `p` the findings the profile's panel was given, which its research record
 * holds as `panel`: a judgment lists no part and no finding, so a line of research counts would read as a review that found nothing.
 */
export function judgedResearchWords({ panel }: ResearchRecord): string {
  return `judged: ${plural(panel, 'given finding')} to the panel, and no research`
}

/**
 * What a judge's result is, as every report says it: the panel voted on the findings it was given, and no research read the change, so no file of it is
 * reviewed. `meta.judged` holds the count; the words are quorum's, so they hold nothing of the change. The text report writes them after `judged: `, the summary
 * as a sentence and SARIF as a note.
 */
export function judgedWords({ findings }: { readonly findings: number }): string {
  return `the panel voted on ${plural(findings, 'given finding')}, and no research read the change, so no file of it is reviewed`
}

/**
 * The lines that say which models answered, from a result's `meta.calls`, for the summary and the text report, which pass each through
 * `inertLine`: the served models are the server's words, cleaned and cut by the core, and a result read from a file holds whatever
 * it holds. First the models line, when any provider answered as one model other than the one its config names, one clause each joined
 * by `; `: `models: local answered as local-model-2026, its config names local-model`. Then a warning for each provider that answered
 * as two models or more, every model in the order first seen with its calls, the calls of any further model counted last:
 * `warning: local answered as 2 models in this review: local-model-a in 3 call(s), local-model-b in 3`. A provider that answered as
 * its own model, or whose replies named none, has neither, so a review with nothing to say writes no line.
 */
export function modelLines(calls: QuorumMeta['calls']): string[] {
  const records = Object.entries(calls)
  const another = records.flatMap(([id, { model, served, servedOthers }]) => served.length === 1 && servedOthers === undefined && served[0].model !== model
    ? [`${id} answered as ${served[0].model}, its config names ${model}`]
    : [])
  const warnings = records.flatMap(([id, { served, servedOthers = 0 }]) => served.length < 2 && servedOthers === 0
    ? []
    : [
        `warning: ${id} answered as ${served.length} models in this review: ${[
          ...served.map(({ model, calls: count }, index) => `${model} in ${count}${index === 0
            ? ' call(s)'
            : ''}`),
          ...servedOthers > 0
            ? [`and ${servedOthers} call(s) by other models`]
            : [],
        ].join(', ')}`,
      ])
  return [
    ...another.length === 0
      ? []
      : [`models: ${another.join('; ')}`],
    ...warnings,
  ]
}

/** The two roles of a review: the role of a `call` event, the stage whose time it is told with, its name in the by-role line and in the tokens clause, and the noun of its calls. */
const ROLES = [
  {
    role: 'research',
    stage: 'research',
    named: 'research',
    tokens: 'research',
    calls: 'call(s)',
  },
  {
    role: 'vote',
    stage: 'panel',
    named: 'panel',
    tokens: 'votes',
    calls: 'vote(s)',
  },
] as const

/**
 * What every provider's calls of `role` came to: their number, and their usage summed, or undefined when no provider made one. The usage
 * is undefined too when the calls reported none: a role's record holds 0 and 0 for that, which a line must not read as a spend of zero.
 */
function roleSum(calls: QuorumMeta['calls'], role: 'research' | 'vote'): { calls: number, usage: Usage | undefined } | undefined {
  const made = Object.values(calls).flatMap((record) => {
    const mine = record[role]
    return mine === undefined
      ? []
      : [mine]
  })
  const total = made.reduce((sum, mine) => sum + mine.calls, 0)
  if (total === 0) return undefined
  const inputTokens = made.reduce((sum, mine) => sum + mine.usage.inputTokens, 0)
  const outputTokens = made.reduce((sum, mine) => sum + mine.usage.outputTokens, 0)
  return {
    calls: total,
    usage: inputTokens === 0 && outputTokens === 0
      ? undefined
      : { inputTokens, outputTokens },
  }
}

/** The tokens of a usage, as the summary and the by-role line tell them: `1.20M in and 80.0k out`. */
function usageWords({ inputTokens, outputTokens }: Usage): string {
  return `${tokenWords(inputTokens)} in and ${tokenWords(outputTokens)} out`
}

/**
 * What each role whose calls reported usage spent, as the summary's tokens line says it after the cap's words (without the `; `
 * that joins them): `research 1.20M in and 80.0k out, votes 2.00M in and 461k out`, each provider's calls of a role summed, and
 * nothing (the empty text) for a review whose calls made none or reported none, so a line never reads a role as having spent nothing.
 */
export function roleTokens(calls: QuorumMeta['calls']): string {
  return ROLES.flatMap(({ role, tokens }) => {
    const sum = roleSum(calls, role)
    return sum?.usage === undefined
      ? []
      : [`${tokens} ${usageWords(sum.usage)}`]
  }).join(', ')
}

/** The longest time any of `profiles` took in `stage`, in milliseconds, when one ended it: the profiles run at once, so a role takes as long as the slowest of them. */
function stageTime(profiles: readonly unknown[], stage: StageName): number | undefined {
  const times = profiles.flatMap((profile) => {
    const time = ownData(ownData(profile, 'stages'), stage)
    return typeof time === 'number'
      ? [time]
      : []
  })
  return times.length === 0
    ? undefined
    : Math.max(...times)
}

/**
 * What each role took, as the text report's line after its time line: `by role: research 4m10s, 226 call(s), 12.0M tokens in and
 * 400k out; panel 30m05s, 678 vote(s), 6.00M in and 800k out`. A role's time is the longest of its stage across the profiles (they run
 * at once), and a role whose stage never ended is left out, with its calls, since a time is what the line is for. A role that made no call
 * has its time alone, `panel 0.0s`, and so has a public view, which has no calls: `by role: research 4m10s; panel 30m05s`. A role whose
 * calls reported no usage has its time and its calls, and no tokens: `research 4m10s, 226 call(s)`. A review with no stage time has no
 * line (undefined).
 */
export function roleLine(meta: QuorumMeta | PublicMeta): string | undefined {
  const profiles = Object.values(meta.profiles)
  const calls = ownData(meta, 'view') === 'public'
    ? {}
    : (meta as QuorumMeta).calls
  const parts = ROLES.flatMap(({ role, stage, named, calls: noun }) => {
    const time = stageTime(profiles, stage)
    if (time === undefined) return []
    const sum = roleSum(calls, role)
    if (sum === undefined) return [`${named} ${durationText(time)}`]
    if (sum.usage === undefined) return [`${named} ${durationText(time)}, ${sum.calls} ${noun}`]
    // Research says `tokens` once, as the report's time line does; the panel's, right after it, need not.
    const spent = role === 'research'
      ? `${tokenWords(sum.usage.inputTokens)} tokens in and ${tokenWords(sum.usage.outputTokens)} out`
      : usageWords(sum.usage)
    return [`${named} ${durationText(time)}, ${sum.calls} ${noun}, ${spent}`]
  })
  return parts.length === 0
    ? undefined
    : `by role: ${parts.join('; ')}`
}

/** What a file's coverage entry counts as: its status, `not-researched` for a file no research read, as a judge's result lists it, or `outside` for one the profile's paths leave out. */
type CoverageState = CoverageStatus | 'not-researched' | 'outside'

/** The state a file's coverage entry counts as: its status, but for a file no research read, which a judge's result lists `unreviewed` with the reason `not-researched`, counted apart from the files a review left unread, and an `excluded` one that is not among the files `exclude` left out. */
function coverageState(entry: CoverageEntry, excluded: ReadonlySet<string>): CoverageState {
  if (entry.status === 'unreviewed' && entry.reason === 'not-researched') return 'not-researched'
  return entry.status === 'excluded' && !excluded.has(entry.file)
    ? 'outside'
    : entry.status
}

/**
 * How many of the files a profile's coverage lists are reviewed, in part, not, not researched (a judge's result), excluded, or outside
 * the profile's paths, as `2 of 3 files reviewed, 1 not`, or `the diff holds no file`. The coverage calls a file of either of the last two
 * `excluded`: `leftOut`, the review's own list, holds the ones `exclude` left out, and the others are the ones the profile's `paths` did.
 */
export function coverageWords(coverage: readonly CoverageEntry[], leftOut: readonly LeftOutFile[]): string {
  if (coverage.length === 0) return 'the diff holds no file'
  const excluded = new Set(leftOut.filter(({ reason }) => reason === 'excluded').map(({ file }) => file))
  const count = (state: CoverageState): number => coverage.filter(entry => coverageState(entry, excluded) === state).length
  const others = ([
    ['partial', 'in part'],
    ['unreviewed', 'not'],
    ['not-researched', 'not researched'],
    ['excluded', 'excluded'],
    ['outside', 'outside its paths'],
  ] as const)
    .filter(([state]) => count(state) > 0)
    .map(([state, word]) => `${count(state)} ${word}`)
  return [`${count('reviewed')} of ${plural(coverage.length, 'file')} reviewed`, ...others].join(', ')
}

const WHY: Readonly<Record<OutcomeStatus, string>> = {
  findings: 'a gating profile kept a finding at or above its fail-on level',
  incomplete: 'a gating profile has a gap or an unreviewed finding',
  pass: 'no gating profile kept a finding to fail on, and none has a gap',
  interrupted: 'the review was stopped before its end; what it read is above',
}

/** Why a review came to what it did, from the one outcome the exit code is made of: the words after `exit 1, findings: `. */
export function verdictWhy(outcome: Outcome): string {
  return outcome.status === 'pass' && outcome.lifted
    ? 'incomplete, but --allow-incomplete lifted every gap'
    : WHY[outcome.status]
}

/** An HTTP status a failure can state: an integer from 100 to 599, as the result schema takes it. */
function isHttpStatus(status: unknown): status is number {
  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
}

/** A `truncated` vote's words: `cut off while reasoning` for reasoning that used the limit, `cut off at the server's window` for the window, else `cut off`, true of a reply cut at a learned length too. */
function cutOffWords(noAnswer: unknown): string {
  switch (noAnswer) {
    case 'thinking':
      return 'cut off while reasoning'
    case 'window':
      return 'cut off at the server\'s window'
    default:
      return 'cut off'
  }
}

/** A `no-answer` vote's words: `only reasoning` for a reply of nothing else, `an empty reply` for one that held nothing, else `no answer`. */
function noAnswerWords(noAnswer: unknown): string {
  switch (noAnswer) {
    case 'thinking':
      return 'only reasoning'
    case 'empty':
      return 'an empty reply'
    default:
      return 'no answer'
  }
}

/**
 * What a failed vote failed with, in words quorum wrote, read from the failure's own data alone and never a word
 * a server or a model said: `an http 503 error`, `a timeout`, `cut off while reasoning`, `an unreadable reply`.
 * `an unknown error` stands for a vote that records no failure and for a kind no release knows.
 */
export function voteFailureWords(failure: VoteFailure | null): string {
  switch (ownData(failure, 'kind')) {
    case 'http': {
      const status = ownData(failure, 'status')
      return isHttpStatus(status)
        ? `an http ${status} error`
        : 'an http error'
    }
    case 'network':
      return 'a network error'
    case 'process':
      return 'a process error'
    case 'timeout':
      return 'a timeout'
    case 'aborted':
      return 'aborted'
    case 'refusal':
      return 'a refusal by the model'
    case 'invalid-response':
      return 'an invalid response'
    case 'unsupported':
      return 'unsupported by its provider'
    case 'too-large':
      return 'too large for its model'
    case 'truncated':
      return cutOffWords(ownData(failure, 'noAnswer'))
    case 'no-answer':
      return noAnswerWords(ownData(failure, 'noAnswer'))
    case 'token-cap':
      return 'stopped by the token cap'
    case 'review-deadline':
      return 'stopped by the deadline'
    case 'interrupted':
      return 'stopped by the interrupt'
    case 'provider-down':
      return 'its provider down'
    case 'unusable-reply':
      return 'an unreadable reply'
    default:
      return 'an unknown error'
  }
}

/** How a finding's lenses voted: how many kept it, how many votes failed and what each failed with, once each, in lens order, as `kept by 1 of 3 lenses, 1 vote failed: cut off while reasoning`. */
export function votesWords(verdict: Verdict | PublicVerdict): string {
  const failed = verdict.votes.filter(voteFailed)
  const failures = failed.length === 0
    ? ''
    : `, ${plural(failed.length, 'vote')} failed: ${[
      ...new Set(failed.map(({ failure }) => voteFailureWords(failure))),
    ].join(', ')}`
  return `kept by ${verdict.keptVotes} of ${plural(verdict.totalVotes, 'lens', 'lenses')}${failures}`
}

/** The level word of a finding: its confidence when it has one, else `UNREVIEWED`, which a finding its failed votes left undecided has. */
export function levelWord(verdict: Verdict | PublicVerdict): 'HIGH' | 'MEDIUM' | 'LOW' | 'UNREVIEWED' {
  switch (verdict.confidence) {
    case 'high':
      return 'HIGH'
    case 'medium':
      return 'MEDIUM'
    case 'low':
      return 'LOW'
    default:
      return 'UNREVIEWED'
  }
}

/**
 * The words that name the rule a finding cites: `rule <id>`, or nothing for a finding that cites none. The id is the
 * configuration's, checked by code, never the finder's text. `id` writes it, as `sourcePhrase`'s does a commit's: a
 * report that puts it in a code span passes `codeSpan`.
 */
export function ruleWords({ rule }: Pick<Verdict, 'rule'>, id: (name: string) => string = name => name): string {
  return rule === undefined || rule === ''
    ? ''
    : `rule ${id(rule)}`
}

/** `a` before `b` by the order of their UTF-16 code units, which no locale changes. */
function byCodeUnits(a: string, b: string): number {
  return a < b
    ? -1
    : a > b
      ? 1
      : 0
}

/** The rank a finding that does not fail its profile is listed by: high, medium, unreviewed, low. */
const RANK: Readonly<Record<ReturnType<typeof levelWord>, number>> = {
  HIGH: 1,
  MEDIUM: 2,
  UNREVIEWED: 3,
  LOW: 4,
}

/** The kept and unreviewed findings of a public view in the order every report lists them: the ones that fail their profile first, then high, medium, unreviewed and low, each group by file and then by line. */
export function rankedFindings(view: PublicView): PublicVerdict[] {
  const ranked = [
    ...view.kept.map(verdict => ({
      verdict,
      rank: failsItsProfile(view, verdict)
        ? 0
        : RANK[levelWord(verdict)],
    })),
    ...view.unreviewed.map(verdict => ({ verdict, rank: RANK[levelWord(verdict)] })),
  ]
  return ranked
    .sort((a, b) => a.rank - b.rank || byLocation(a.verdict, b.verdict))
    .map(({ verdict }) => verdict)
}

/** Whether a file was left out as a secret: held back by name or by a credential in it (`secret`, `deleted-secret`), or skipped by a path review under the rule `secret`. */
export function isSecret(entry: LeftOutFile): boolean {
  return entry.reason === 'secret' || entry.reason === 'deleted-secret' || (entry.reason === 'skipped' && entry.rule === 'secret')
}

/** `a` before `b` by file, in code-unit order, then by line. */
export function byLocation(a: { readonly file: string, readonly line: number }, b: { readonly file: string, readonly line: number }): number {
  return byCodeUnits(a.file, b.file) || a.line - b.line
}

/**
 * Whether `file` is a clean relative path: non-empty, with no leading `/`, and no empty, `.` or `..` segment
 * (`a//b.js`, a trailing `/`). A SARIF location must be valid whatever the finding, and one invalid URI makes
 * GitHub refuse the whole upload; the diff's author controls the path, so a path that is not clean is counted,
 * not placed, as a comment's path is for the payload.
 */
export function isCleanRelativePath(file: string): boolean {
  return !file.startsWith('/') && file.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..')
}

/**
 * The kept and unreviewed findings of a public view that sit on a file of the diff, by file then line, and how
 * many do not. A finding is placed when its `file` is a clean relative path and its profile's coverage lists it:
 * the diff's own files. A finding of a diff with no per-file headers carries the finder's name, which no
 * coverage lists.
 */
export function placedFindings(view: PublicView): { placed: PublicVerdict[], unplaced: number } {
  const files = new Map(Object.entries(view.meta.profiles).map(([id, profile]) => [
    id,
    new Set(profile.coverage.map(entry => entry.file)),
  ]))
  const findings = [
    ...view.kept,
    ...view.unreviewed,
  ]
  const placed = findings
    .filter(({ file, profile }) => isCleanRelativePath(file) && files.get(profile)?.has(file) === true)
    .sort(byLocation)
  return { placed, unplaced: findings.length - placed.length }
}

/** One row of a finding's evidence: whether it is the cited row, its line number in the new file (empty for a removed row, and for every row when none is cited), its marker and its code. */
export interface EvidenceRow {
  readonly cited: boolean
  readonly number: string
  readonly marker: string
  readonly code: string
}

/** Whether a row is a line of the new file: an added row, a context row or an empty row. A removed row is not. */
const isNewFileLine = (row: string): boolean => row === '' || row.startsWith('+') || row.startsWith(' ')

/**
 * The index of the row that shows the cited line: `evidenceRow` when it is an integer that names a row of the
 * new file. Undefined otherwise, so no row is marked and none numbered.
 */
function citedRow(rows: readonly string[], evidenceRow: unknown): number | undefined {
  if (typeof evidenceRow !== 'number' || !Number.isInteger(evidenceRow) || evidenceRow < 0 || evidenceRow >= rows.length) return undefined
  return isNewFileLine(rows[evidenceRow])
    ? evidenceRow
    : undefined
}

/** The new-file line of each row, counted from the cited one, which is `citedLine`: a row that is no line of the new file has none. */
function numberRows(rows: readonly string[], cited: number, citedLine: number): Array<number | undefined> {
  const numbers: Array<number | undefined> = rows.map(() => undefined)
  let next = citedLine
  for (let index = cited; index < rows.length; index += 1) {
    if (!isNewFileLine(rows[index])) continue
    numbers[index] = next
    next += 1
  }
  let before = citedLine
  for (let index = cited - 1; index >= 0; index -= 1) {
    if (!isNewFileLine(rows[index])) continue
    before -= 1
    numbers[index] = before
  }
  return numbers
}

/** A row's marker, its first character, which is a space for an empty row, and the rest of it with each tab as four spaces. */
function splitRow(row: string): { marker: string, code: string } {
  const first = row.codePointAt(0)
  if (first === undefined) return { marker: ' ', code: '' }
  const marker = String.fromCodePoint(first)
  return {
    marker,
    code: row.slice(marker.length).replaceAll('\t', '    '),
  }
}

/**
 * The rows of a finding's evidence, the cited row marked and the added and context rows numbered from the cited
 * line, a removed row with no number, and the width of the widest number, which `rowText` pads every number to.
 */
export function evidenceRows(verdict: Verdict | PublicVerdict): { rows: EvidenceRow[], width: number } {
  const rows = verdict.evidence === ''
    ? []
    : verdict.evidence.split('\n')
  const cited = citedRow(rows, verdict.evidenceRow)
  const numbers = cited === undefined
    ? []
    : numberRows(rows, cited, verdict.line)
  return {
    rows: rows.map((row, index) => ({
      cited: index === cited,
      number: String(numbers[index] ?? ''),
      ...splitRow(row),
    })),
    width: Math.max(0, ...numbers.map(number => String(number ?? '').length)),
  }
}

/** The five parts of a row's line, in order: the indent, the mark of the cited row, the number, the marker and the code. A report that colors a part writes them one by one. */
export function rowParts(row: EvidenceRow, width: number): [string, string, string, string, string] {
  return [
    '   ',
    row.cited
      ? '>'
      : ' ',
    `  ${row.number.padStart(width)} `,
    row.marker,
    ` ${row.code}`,
  ]
}

/** A row of evidence as a line, uncolored: `   >  42 + db.query(sql)`. */
export function rowText(row: EvidenceRow, width: number): string {
  return rowParts(row, width).join('')
}
