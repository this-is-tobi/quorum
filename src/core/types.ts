/**
 * Shared types of the quorum core: profiles, findings, verdicts, the result and its metadata, and events.
 *
 * @see ../../docs/95-reference/40-architecture.md for the module overview.
 * @see ../../docs/95-reference/30-library-api.md for usage.
 */

import type { ProfileBudgets } from './budgets.ts'
import type { NoAnswer, ProviderErrorKind } from './errors.ts'
import type { ConcurrencyRecord } from './lanes.ts'
import type { PartOutcome } from './parts.ts'
import type { PolicyRules } from './policy.ts'
import type { ReplyStore, WindowFailure } from './ports.ts'
import type { Removed } from './sanitize.ts'

/** A finding the model's finder proposed, in its reply to the research request. */
export interface ModelFound {
  kind: 'model'
}

/**
 * A finding a scanner's report proposed, which the harness turned into a candidate: a scanner never decides a verdict, so the panel
 * judges it like any finding. The texts are the report's own, cleaned and capped, and `report` is the place of its report in
 * `meta.context.reports`, from 0.
 */
export interface ScannerFound {
  kind: 'scanner'
  /** The index of its report in `meta.context.reports`, from 0. */
  report: number
  /** The scanner's name as the report gives it, cleaned, at most 64 characters. */
  scanner: string
  /** The rule the issue breaks, cleaned, at most 256 characters. */
  ruleId: string
  /** How severe the report calls the issue; `unknown` is a level the report does not state or quorum does not know. */
  level: IssueLevel
  /** The issue had no usable line (none, 0, or a Trivy result's 1), so it stands on its file's first changed line. Absent, never `false`, otherwise. */
  fileLevel?: true
  /** The report marks the issue as suppressed, which quorum does not honour. Absent, never `false`, otherwise. */
  suppressed?: true
}

/** What proposed a finding: the model's finder, or a scanner's report. */
export type FoundBy = ModelFound | ScannerFound

/**
 * A candidate issue after the harness checked it against the diff. The finder supplies the file,
 * line, category and claim; the evidence is read from the diff by code, never from the finder.
 */
export interface Finding {
  /** Names the finding, stable across runs: the first 12 hex characters of SHA-256 over the JSON array `[profile, file, line, category]`. */
  id: string
  /**
   * Names the finding across pushes: the first 16 hex characters of SHA-256 over the JSON array `[profile, file, category, row]`, the category in Unicode's composed form (NFC), in lower case with each run of other characters than letters and digits written `-`, and the cited row's code with its white space collapsed (empty when no row is cited), then `:` and the finding's rank, from 1, among the profile's findings with that hash, a repeat of one finding's file, line and category taking its rank. It holds no line number, so a push that moves the code keeps it, and it holds the category, so two findings on one line keep their own.
   */
  fingerprint: string
  /** The id of the profile whose run found it. */
  profile: string
  /** The diff's own path; for a diff without per-file headers, the finder's name for it, cleaned. */
  file: string
  line: number
  /**
   * The line the finder cited, when the harness moved the finding to the nearest occurrence of its quote, which `line` is
   * then. Absent, never `undefined`, for a finding that stayed where it was cited.
   */
  citedLine?: number
  /** The finder's category, cleaned and capped like the summary. */
  category: string
  /**
   * The id of the review rule the finding cites, checked by code: a rule the review sent whose `paths` match `file`, as the
   * configuration states its id (never the finder's text for it). Absent, never `undefined`, when it cites none, or when its
   * citation failed the check in a profile that does not require a rule.
   */
  rule?: string
  /** The finder's claim, stripped of control, format and other invisible characters and capped. */
  summary: string
  /** The diff lines around `line` with their +, - or space markers (a line's trailing carriage return removed), capped. */
  evidence: string
  /**
   * The index, from 0, of the row of `evidence` that shows `line`, which a reporter marks as the
   * cited row and numbers the others from: a `+` or context row counts a new-file line and a `-`
   * row none. Absent, never `undefined`, when no row shows the line (a hunk that only deletes lines)
   * or when the evidence's cap cut that row.
   */
  evidenceRow?: number
  /** Whether the finder's quote appears in the evidence, which is read at the final `line`: a measure of hallucinated citations. */
  quoteMatched: boolean
  /**
   * What proposed the finding, set by code and never by a model: `{ kind: 'model' }` for a finding the model's finder reported
   * (set where research reads its replies; no request reads a model finding's `foundBy`, so it moves no digest and no store key),
   * `{ kind: 'scanner', ... }` for a candidate a scanner's report gave, whose voters read its scanner, its rule and its claim.
   */
  foundBy: FoundBy
  /**
   * What the tests of the project did to the line the finding stands on, as the coverage reports the review read say it, set by code for a finding of a
   * profile that reads test coverage when a report was read: `covered`, `partial`, `zero`, or `not-measured`. A fact about the line, never a verdict: the
   * panel judges the finding. Absent, never `undefined`, for a finding of any other profile and when no coverage report was read.
   */
  testCoverage?: LineTestCoverage
}

/**
 * One voter's independent judgment on a single finding.
 */
export interface Vote {
  keep: boolean
  reasoning: string
}

/** One angle a voter judges a finding from: the question it is asked, and the id its vote reports. */
export interface Lens {
  /** Names the lens in `LensVote.angle` and in the vote template's `{{lens.id}}`. */
  readonly id: string
  /** What the voter judging from this lens is asked, filled into the vote template's `{{lens.question}}`. */
  readonly question: string
  /**
   * Whether this lens's votes carry the cited file's line of the test-coverage block, when its profile reads test coverage (`Profile.testCoverage`)
   * and the review read a coverage report. Per lens and not per profile: a text sent to every voter lowered kept recall in the 0.13 ablation, and the
   * line is evidence for one refutation angle alone. `false` when unset, so the lens's votes are the ones they were; set on a lens of a profile that
   * reads none, it has no effect and warns.
   */
  readonly testCoverage?: boolean
  /**
   * Whether this lens's votes carry the related code of the finding's cited row, when the review reads it (it was given a reader of related code,
   * `ReviewOptions.relatedCode`): the definitions of the names on the cited row and the callers of the function around it, read from the repository
   * outside the diff, in a block of their own first in the vote. Per lens and not per profile, since the code is evidence for the angles that ask
   * whether something is defended, reachable or bounded elsewhere. `false` when unset, so the lens's votes are the ones they were.
   */
  readonly relatedCode?: boolean
}

/**
 * What a vote failed with: a provider's kind of failure, the limit that stopped it (`token-cap`,
 * `review-deadline` or `interrupted`), `provider-down` for a vote never sent because its provider was found down, `unusable-reply` for a reply the panel could not read as a vote, or `unknown` for
 * anything else thrown.
 * The kinds a gating profile's `--allow-incomplete` lifts are `network`, `timeout` and an `http` failure of
 * status 408, 409, 429 or 5xx.
 */
export type VoteFailureKind = 'http' | 'network' | 'process' | 'timeout' | 'aborted' | 'refusal' | 'truncated' | 'no-answer' | 'invalid-response' | 'unsupported' | 'too-large' | 'token-cap' | 'review-deadline' | 'interrupted' | 'provider-down' | 'unusable-reply' | 'unknown'

/** The facts of a failed vote the code read, never a word a server or a model wrote. */
export interface VoteFailure {
  kind: VoteFailureKind
  /** An `http` failure's HTTP status, an integer from 100 to 599; absent for every other kind, and for an `http` failure that states none. */
  status?: number
  /** What a `truncated` or `no-answer` vote's reply lacked, when its failure said it: its visible answer cut off (`reply`), reasoning that used the limit or a reply of only reasoning (`thinking`), the server's window (`window`), or nothing at all (`empty`). Absent for every other kind. */
  noAnswer?: NoAnswer
}

/**
 * One lens's vote, or the error if that call failed. A failed vote also records its `failure`: what it
 * failed with, which the CLI's `--allow-incomplete` reads to lift only a vote that failed in passing.
 */
export interface LensVote {
  /** The id of the lens the vote was cast from. */
  angle: string
  vote: Vote | null
  error: string | null
  /** What a failed vote failed with; `null` for a vote that was cast. */
  failure: VoteFailure | null
  /** How many of the finding's related-code excerpts the vote's request carried, the first ones, for a vote of a lens that asks (`Lens.relatedCode`) in a review that reads related code, whose request was built: 0 when it carried none. */
  relatedCode?: number
  /** Set on a cast vote that carried an excerpt when its reasoning quotes a code row of one: a fact about the reasoning, which the public view withholds with it. Absent, never `false`, otherwise. */
  quotesRelatedCode?: true
}

/**
 * One line of a file at the commit related code is read at that holds a name: the file's path in the repository, the line's
 * number from 1 and its text, which keeps the carriage return of a CRLF file.
 */
export interface RelatedHit {
  readonly path: string
  readonly line: number
  readonly text: string
}

/**
 * The port through which a review reads related code, the one reader of a repository the core is given: the commit it reads
 * at, a lookup of names in its listed files and a read of listed files by their paths. The core opens no repository, and
 * every path it asks for is one a lookup answered.
 */
export interface RelatedCodeReader {
  /** The commit the reader reads at, a full id. */
  readonly commit: string
  /**
   * The hits of each of `names` on the listed files, in git's order (path, then line), or `'over'` for a name that holds too many to read. A failure of git rejects
   * with a `GitError`, a `QuorumError`: a rejection with any `QuorumError` costs the finding it was asked for its excerpts and is counted for it (`unreadable`), and
   * a rejection that is no `QuorumError` fails the whole review.
   */
  readonly lookup: (names: readonly string[], signal?: AbortSignal) => Promise<ReadonlyMap<string, readonly RelatedHit[] | 'over'>>
  /**
   * The bytes of each of `paths`, which the listing holds, or `undefined`, before any read, when their sizes together pass `maxBytes`. A path the listing does not hold is a
   * `RangeError`, which is no `QuorumError`. A rejection is read as `lookup`'s is: any `QuorumError`, a `GitError` among them, costs the finding its excerpts
   * (`unreadable`), and a rejection that is no `QuorumError`, that `RangeError` among them, fails the whole review.
   */
  readonly read: (paths: readonly string[], maxBytes: number, signal?: AbortSignal) => Promise<ReadonlyMap<string, Uint8Array> | undefined>
}

/**
 * One excerpt of related code a finding's voters were given: a definition of a name on the cited row, or a caller of the
 * function around it. A result holds the file and the lines, never the code, which is read again from the repository.
 */
export interface RelatedExcerpt {
  /** The path of the file in the repository. */
  file: string
  /** The first and the last line of the excerpt, from 1. */
  start: number
  end: number
  kind: 'definition' | 'caller'
  /** The name the excerpt answers: the defined name, or the function the caller calls. */
  name: string
  /** The bytes of the excerpt's text, its header included. */
  bytes: number
  /** The comment lines the excerpt leaves out. Absent, never 0, when it leaves none out. */
  commentLines?: number
  /** The excerpt was cut at its byte cap. Absent, never `false`, otherwise. */
  cut?: true
}

/**
 * What the rules left out of a finding's related code, each in whole counts. `leftToDiff` counts the names the change
 * defines, `tooCommon` the names and the function with too many definitions or call sites, `member` the member names defined
 * more than once, `moreNames` the names of the cited row past the ones looked up, `noFunction` is set when no function is
 * found around the cited row, `pastCap` the excerpts past a finding's cap, `notSource` those read as no source, `held` those a
 * hold kept back, `overRoom` those a vote had no room for and `unreadable` the lookups and reads git failed.
 */
export interface RelatedDropped {
  leftToDiff: number
  tooCommon: number
  member: number
  moreNames: number
  noFunction?: true
  pastCap: number
  notSource: number
  held: number
  overRoom: number
  unreadable: number
}

/** Why a finding has no related code at all: no cited row of its own, a cited file related code does not read, the files its excerpts need past what is left of the review's cap of file bytes (a file is read once, and a later finding whose files fit what is left is read), or the review stopped. */
export type RelatedNone = 'no-row' | 'cited-file' | 'review-cap' | 'stopped'

/**
 * What a finding was given of the repository's code beyond the diff, and what the rules dropped: the excerpts its votes could carry, in the
 * order they come (a vote carries the first ones, `LensVote.relatedCode`), the counts of what was left out (`overRoom` the excerpts no vote of a lens
 * that asks carried), and, when the rules read nothing for the finding, why (`none`). Paths, lines, kinds, names and counts: never the code.
 */
export interface RelatedCode {
  excerpts: RelatedExcerpt[]
  dropped: RelatedDropped
  none?: RelatedNone
}

/** The counts of a review's related code, summed over its findings: the names and excerpts left out, and the findings the rules read nothing for. */
export interface RelatedTotals {
  leftToDiff: number
  tooCommon: number
  member: number
  moreNames: number
  /** The findings with no function found around their cited row. */
  noFunction: number
  pastCap: number
  notSource: number
  overRoom: number
  unreadable: number
  /** The findings with no cited row of their own. */
  noRow: number
  /** The findings in a file related code does not read. */
  citedFile: number
  /** The findings whose files passed what was left of the review's cap of file bytes. */
  reviewCap: number
  /** The findings the review's deadline or interrupt stopped. */
  stopped: number
}

/**
 * What a review records of its related code: with it on, the commit the code was read at, the version of the rules that picked it (`rules`), the
 * findings it was worked out for (`findings`, those of a profile with a lens that asks), how many of them a vote carried an excerpt for (`given`),
 * the excerpts, their bytes and the comment lines they leave out, the counts of what was dropped and the excerpts held back by kind; or why it is off
 * (`diff`: a diff names no commit to read, `no-commit-yet`: local changes before a first commit have none).
 */
export type RelatedCodeMeta
  = | {
    status: 'on'
    commit: string
    rules: string
    findings: number
    given: number
    excerpts: number
    bytes: number
    commentLines: number
    dropped: RelatedTotals
    held: { credential: number, hidden: number, addressed: number }
  }
  | { status: 'off', reason: 'diff' | 'no-commit-yet' }

/** What `run:start` says of related code: on, with the commit it is read at, how the source names it and the lenses that ask, by profile; or off, with the reason. */
export type RelatedStart
  = | { status: 'on', commit: string, basis: 'merge-base' | 'head' | 'commit', lenses: Record<string, string[]> }
    | { status: 'off', reason: 'diff' | 'no-commit-yet' }

/** Instruction templates, one per stage. `{{name}}` placeholders are filled by renderTemplate. */
export interface Prompts {
  readonly research: string
  readonly vote: string
}

/**
 * What a run reviews, as data: the instructions of both stages, the lenses of the panel, and how
 * the votes are graded.
 */
export interface Profile {
  /** Names the profile; matches `^[a-z][a-z0-9_-]*$`. */
  readonly id: string
  /** The `research` and `vote` instruction templates, owned by the profile. */
  readonly prompts: Prompts
  /** The angles of the panel: at least one, ids unique within the profile. */
  readonly lenses: readonly Lens[]
  /** How many kept votes each confidence level needs; `defaultPolicy` when unset. */
  readonly policy?: PolicyRules
  /**
   * The confidence at or above which a kept finding of this profile fails the review with exit code 1: `high`,
   * `medium` or `low`, and `none` for an advisory profile, whose findings and gaps change no exit code. `high`
   * when unset, and when `gating` is `true`; `none` when `gating` is `false`. Setting both is refused.
   */
  readonly failOn?: FailOn
  /**
   * Whether the profile gates the exit code: `true` reads as `failOn: 'high'` and `false` as `'none'`, with a
   * warning in `Quorum.warnings`.
   *
   * @deprecated Set `failOn`.
   */
  readonly gating?: boolean
  /**
   * Reference text the caller already loaded; the core never reads files. The core cleans it as it cleans every document
   * (`cleanProse` removes the hidden characters, the HTML comments and the numeric character references, and leaves other
   * Markdown a renderer hides) and refuses it over 16 KiB cleaned or nested too deep to clean. It is the first of the
   * profile's guidelines: its `documents` of kind `guidelines` follow it, then the review's own, joined by a blank line.
   */
  readonly guidelines?: string
  /**
   * What the profile's research is told not to report, as reference text the caller already loaded: cleaned and capped at
   * 8 KiB as `guidelines` are. It reaches the research request alone, in the system message after the instructions, never a
   * vote, so a poisoned exclusion never reaches the vote that decides a finding. It is the first of the profile's do-not-report
   * text: its `documents` of kind `do-not-report` follow it, then the review's own.
   */
  readonly doNotReport?: string
  /**
   * The profile's documents of origin `config`, in the order they are sent, after its own `guidelines` and `doNotReport`: at
   * most 16 of each kind. A review's repository documents come in `ReviewInput.context`, and follow these.
   */
  readonly documents?: readonly ReviewDocument[]
  /**
   * The profile's own review rules, the first of its rules: its `documents` of kind `rules` follow them, then the review's own.
   * Each research request carries the rules whose `paths` match a file of the change, in a block of its own, and a profile
   * that lists a rule asks each finding for a sixth field, `rule`. At most 100 rules in all, ids unique across them. A
   * profile that lists none sends its requests as it always did.
   */
  readonly rules?: readonly ReviewRule[]
  /**
   * Whether every finding must cite a rule the review sent: a finding that cites none, or whose citation fails its check, is dropped
   * and counted in `meta.profiles.<id>.invalidRules`, and a profile that requires a rule and sends none asks its finder nothing.
   * `false` when unset: a finding whose citation fails goes on with no rule, and one that cites none is kept as it is.
   */
  readonly requireRule?: boolean
  /**
   * The files the profile's finder reads, as 1 to 20 patterns of `exclude`'s syntax: its research requests hold the files whose path one of
   * them matches, and the parts of the diff quorum cannot place, a header it cannot read or a hunk no header names, since leaving
   * those out would hide code. Every other file is `excluded` in the profile's coverage and no gap of it, and a change with no such file
   * makes no research call. The panel is not bound by it: it judges the scanner's issues and the given findings the operator named the
   * profile for, on any file. Unset, the finder reads every file.
   */
  readonly paths?: readonly string[]
  /**
   * The findings each research request of this profile asks for at most, the most serious first: a positive integer, over the
   * quorum's `maxFindings` for this profile alone. It is the profile's ask, never the panel's cap, which stays the review's
   * `findingsCap`, one for every profile. It sizes the profile's reply budgets and rooms and the saturation of its replies as the
   * quorum's `maxFindings` does for a profile that sets none, which asks that.
   */
  readonly maxFindings?: number
  /**
   * Whether a finding stands only near a changed line: it is kept when the rows its evidence reads, the cited row and two on each
   * side, hold a row the change adds or removes, checked on the line the anchor moved it to and before its rule citation. A finding
   * on a context row three rows or more from every changed row is dropped, a `finding:invalid` event of cause `away` counted in
   * `meta.profiles.<id>.awayFromChange`. A path review's diff only adds, so it drops none. `false` when unset: every finding that
   * cites the diff stands.
   */
  readonly changedLinesOnly?: boolean
  /**
   * Whether the profile reads test coverage: when the review read a coverage report (`ReviewContext.testCoverage`), each research request of the
   * profile carries a block of its own files' changed lines by the state the report gives them, each of its findings carries its cited line's state
   * (`Finding.testCoverage`), and a lens that asks for it (`Lens.testCoverage`) gets the cited file's line in its votes. No finding is dropped on a
   * report's word. `false` when unset: the profile's requests, findings and meta are as they were.
   */
  readonly testCoverage?: boolean
}

/**
 * One review rule: a criterion a finding may cite by its `id`, which matches `^[a-z][a-z0-9._-]{0,63}$`. Its `text` holds 1 to
 * 1024 code points once cleaned, and its `paths`, when set, 1 to 20 patterns of `exclude`'s syntax: the rule is sent when a
 * file of the change matches one of them, and for every file when it has none.
 */
export interface ReviewRule {
  readonly id: string
  readonly text: string
  readonly paths?: readonly string[]
}

/** What a document tells a model: the project's guidelines, to judge by, what the research does not report, or the review rules a finding may cite. */
export type DocumentKind = 'guidelines' | 'do-not-report' | 'rules'

/**
 * Where a document comes from: `config`, an operator's file or text the profile holds, or `repository`, a file read from
 * the commit the review's source reads documents from. `sha256` is the hash of the text as read, before it was cleaned,
 * 64 lowercase hexadecimal digits, when its reader computed one.
 */
export type DocumentOrigin
  = | { readonly kind: 'config', readonly sha256?: string }
    | { readonly kind: 'repository', readonly path: string, readonly commit: string, readonly sha256?: string }

/**
 * A document a review reads as policy, for one profile. The core cleans its text again (`cleanProse`), refuses it over its
 * cap once cleaned, and joins it with the profile's other documents of its kind: a blank text is recorded and sent none.
 */
export interface ReviewDocument {
  /** The id of the profile the document belongs to. */
  readonly profile: string
  readonly kind: DocumentKind
  readonly origin: DocumentOrigin
  /** The text, at most 64 KiB; absent only for an optional repository document that was not found, never for a config document. A rules document holds `rules` instead. */
  readonly text?: string
  /** The rules of a document of kind `rules`, in place of `text`: absent only for an optional repository document that was not found, never for a config document. */
  readonly rules?: readonly ReviewRule[]
  /** What its reader removed from the text before handing it over, added to what the core removes. */
  readonly removed?: Removed
}

/** The documents a review reads besides its profiles' own: the files of the repository a source reads them from. */
export interface ReviewContext {
  /** Documents of origin `repository` only, at most 256, each naming the commit the review's source reads documents from. */
  readonly documents?: readonly ReviewDocument[]
  /**
   * The scanner reports of the review, as `readContext` reads them (`ScannerReport`), at most 16, each naming the profile it is read
   * for. The core places each issue against the change and judges the ones on it, as candidates, with the profile's own panel.
   */
  readonly reports?: readonly ScannerReport[]
  /**
   * The coverage reports of the review, as `readContext` reads them (`CoverageReport`), at most 16 with the scanner reports in all. Each profile
   * that reads test coverage (`Profile.testCoverage`) is sent the state of its files' changed lines; a review with such a report and no profile that
   * reads test coverage is refused.
   */
  readonly testCoverage?: readonly CoverageReport[]
}

/**
 * What a review records of one document, in `meta.context` and the `context` event: where it came from, its hash,
 * path and commit, whether it was read or an optional one was missing, its bytes as sent and what the cleaner removed.
 * It never holds the text.
 */
export interface ContextDocument {
  profile: string
  kind: DocumentKind
  /** `profile` for the text a program set on the profile, `config` for a document of its configuration, `repository` for a file of the commit the review reads. */
  origin: 'profile' | 'config' | 'repository'
  /** The repository path of a `repository` document. */
  path?: string
  /** The full id of the commit a `repository` document was read at. */
  commit?: string
  /** The SHA-256 of the text as read, before it was cleaned: 64 lowercase hexadecimal digits. */
  sha256?: string
  status: 'read' | 'missing'
  /** The UTF-8 bytes of the cleaned text as it is sent, a rules document's entries as the rules block holds them: 0 for a blank or a missing document. */
  bytes: number
  /** How many rules a document of kind `rules` holds: absent for any other kind. */
  rules?: number
  removed: Removed
}

/**
 * What `meta.context` and the `context` event hold: one record per document the review sends, each profile's guidelines, then its
 * do-not-report text, then its rules, each in the order they are joined, and one record per report the review reads, in the order of
 * `ReviewContext.reports` (`[]` when it reads none).
 */
export interface ContextRecord {
  documents: ContextDocument[]
  reports: ContextReport[]
}

/** How severe a scanner's report calls an issue. `unknown` is a level the report does not state or quorum does not know, which is never read as ignorable. */
export type IssueLevel = 'error' | 'warning' | 'note' | 'none' | 'unknown'

/**
 * What is wrong with a report as a whole, as far as its reader could tell: the file is `missing`, it `cannot-read`, it is
 * `not-a-file` (a symbolic link, or other than a regular file) or it is `too-large`; its text is `not-the-format` its flag names;
 * no run of a log holds a list of results (`no-results`); a run says its scanner failed (`scanner-failed`); a SonarQube response
 * holds fewer issues than its search found (`truncated`); or a log or a response holds more than is read (`too-many`).
 */
export type ReaderProblem = 'missing' | 'cannot-read' | 'not-a-file' | 'too-large' | 'not-the-format' | 'no-results' | 'truncated' | 'too-many' | 'scanner-failed'

/**
 * One issue a scanner's report gives, as the reader of its format hands it to the core. Every text is cut to four times what the
 * core keeps of it, and none is cleaned: a report is attacker-reachable text, and the core cleans and bounds it before any model reads it.
 */
export interface ScannerIssue {
  /** The repository path after the path rules, absent when the issue is `unmapped` or sits on no file. */
  readonly path?: string
  /** The report named a path that quorum could not place in the repository. */
  readonly unmapped?: true
  /** A safe integer of at least 0; absent when the issue gives none. */
  readonly line?: number
  /** The scanner's name, as its report writes it. */
  readonly scanner: string
  /** The rule the issue breaks, as its report names it. */
  readonly ruleId: string
  /** The scanner's own description of the rule, when its report gives one. */
  readonly ruleText?: string
  readonly message: string
  readonly level: IssueLevel
  /** The report marks the issue as silenced, by the scanner or by a person: SARIF's accepted suppression (a `rejected` or `underReview` one marks nothing). */
  readonly suppressed?: true
  /** The code the report quotes for the issue. */
  readonly snippet?: string
}

/** What a reader makes of one SARIF log or saved SonarQube response: the issues it holds and everything it could say about the report as a whole. */
export interface ScannerReport {
  readonly format: 'sarif' | 'sonarqube'
  /** The id of the profile the report is read for. */
  readonly profile: string
  /** The SHA-256 of the file's bytes as read: 64 lowercase hexadecimal digits. */
  readonly sha256?: string
  /** The first run's tool, as the report names it. */
  readonly scanner?: string
  /** Each revision a run states, each cut at 64 units. */
  readonly commits?: readonly string[]
  readonly problems: readonly ReaderProblem[]
  /** A SonarQube response's total of issues its search found, when it is above the issues the response holds. */
  readonly total?: number
  /** The entries the report holds that are not issues to review: a result of another kind, an issue that is not open. */
  readonly skipped: number
  /** The entries the reader could not read, each read alone. */
  readonly unreadable: number
  /**
   * The entries the file held past the reader's caps, none of them read, so none is in `issues`, `skipped` or `unreadable`: the results
   * (the issues, for a SonarQube response) a run holds past its 25000, and every result of each run past the 20th, which the reader
   * counts from the length of the run's result list without reading an entry. A run past the 20th that holds no result list adds 0 here,
   * and is counted in `runs`. 0 when absent. A report with some is read in part with `too-many`, whether or not its `problems` say it.
   */
  readonly notRead?: number
  /** A SARIF log's runs when it holds more than the 20 the reader reads, so the ones past them are `runs` minus 20. */
  readonly runs?: number
  readonly issues: readonly ScannerIssue[]
}

/**
 * What the tests of a project did to one changed line, as a coverage report says it: `covered` (the report lists the line with hits
 * above 0 and no missed branch), `partial` (hits above 0, and a branch on the line taken 0 times or never evaluated), `zero` (the line
 * is listed with 0 hits) or `not-measured` (the report lists no hit for the line, or no record of its file). `covered` means a test ran
 * the line, not that a test checks it.
 */
export type LineTestCoverage = 'covered' | 'partial' | 'zero' | 'not-measured'

/** One line a coverage report lists for a file: its number in the new file, its hits, and whether a branch on it was missed. */
export interface CoverageLine {
  /** A safe integer of at least 0. */
  readonly line: number
  /** A safe integer of at least 0. */
  readonly hits: number
  /** A branch on the line was taken 0 times or never evaluated. */
  readonly missedBranch?: true
}

/** One file record of a coverage report: the repository path after the path rules, and each line the record lists, as it lists them. */
export interface CoverageFile {
  readonly path: string
  readonly lines: readonly CoverageLine[]
}

/**
 * What a reader makes of one coverage report (an lcov tracefile): the files it lists, and what it could say of it as a whole. Its paths
 * are compared with the diff's and never printed. A file record that could not be read, or whose path could not be placed, is counted
 * and is no file here.
 */
export interface CoverageReport {
  /** The SHA-256 of the file's bytes as read: 64 lowercase hexadecimal digits. */
  readonly sha256?: string
  readonly problems: readonly ReaderProblem[]
  /** The file records the reader could not read: a line or a count that is no safe non-negative integer, a record never closed, a row outside any record. */
  readonly unreadable: number
  /** The file records whose path the path rules could not place in the repository. */
  readonly unmapped: number
  readonly files: readonly CoverageFile[]
}

/**
 * Where each issue of a scanner's report ended, each issue under exactly one: `held` (its text holds what reads as a credential, or
 * does not settle under the cleaner, so no model was sent it), `unmapped` (its path is none quorum could place), `leftOut` (its file is
 * one the review left out), `notInChange` (its path names no file of the diff, or none), `used` (a candidate the panel judges),
 * `unchanged` (a line of a file of the change that is not near what the change touches), `capped` (a candidate past the profile's
 * `maxScannerIssues`), and the reader's own `skipped` (an entry that is no open issue) and `unreadable` (an entry it could not read).
 */
export type IssueOutcome = 'used' | 'held' | 'unmapped' | 'notInChange' | 'leftOut' | 'unchanged' | 'capped' | 'skipped' | 'unreadable'

/**
 * What is wrong with a report as the review read it: a `ReaderProblem`, or one the core finds. `another-commit`: it states a commit
 * other than the reviewed one, or a revision that is no commit id. `unreadable-entries`: the reader could not read some entries.
 * `unmapped-paths`: some issue names a path quorum could not place. `held-text`: some issue holds what reads as a credential, or a
 * text the cleaner cannot settle.
 */
export type ReportProblem = ReaderProblem | 'another-commit' | 'unreadable-entries' | 'unmapped-paths' | 'held-text'

/**
 * One report as `meta.context.reports` and the `context` event record it: counts, hashes, code words and a cleaned scanner name, and
 * never a path, a file name or a text of the report. `unreadable` when nothing of it was used (`missing`, `cannot-read`, `not-a-file`,
 * `too-large`, `not-the-format`, `no-results` or `another-commit`), `partial` when part of it was not read or not placed, else `read`.
 */
export interface ContextReport {
  format: 'sarif' | 'sonarqube' | 'lcov'
  /** The id of the profile the report is read for. */
  profile?: string
  /** The scanner's name as the report gives it, cleaned, at most 64 characters. Absent when the report names none, or the name holds a credential. */
  scanner?: string
  /** The commit the report states, as a lower-case hexadecimal prefix of 7 to 64 digits; absent when it states none or states a text that is no such prefix. */
  commit?: string
  /** The SHA-256 of the file's bytes as read: 64 lowercase hexadecimal digits; absent when the file was not read. */
  sha256?: string
  status: 'read' | 'partial' | 'unreadable'
  problems: ReportProblem[]
  /**
   * A scanner report's counts: `listed`, what the file held, is the sum of the nine outcomes and `notRead`, `fileLevel` a part of
   * `used`, and `notRead`, the entries the reader did not read (`ScannerReport.notRead`), is there only when it is above 0.
   */
  issues?: Record<IssueOutcome | 'listed' | 'fileLevel', number> & { notRead?: number }
  /**
   * A coverage report's counts over the changed lines of the filtered diff, a changed line being an added row's line in the new file:
   * the changed files (those with an added row), how many of them the report lists, the changed lines by state, and the file records
   * the reader could not place (`unmapped`) or read (`unreadable`). A coverage report has no `profile` and no `issues`.
   */
  lines?: Record<'changedFiles' | 'measuredFiles' | 'covered' | 'partial' | 'zero' | 'notMeasured' | 'unmapped' | 'unreadable', number>
}

/** A confidence level a kept finding reaches; 'low' only when the policy enables it. */
export type Confidence = 'high' | 'medium' | 'low'

/** The confidence at or above which a profile's kept findings fail the review, or `none` for a profile that never does. */
export type FailOn = Confidence | 'none'

/** The kept votes each level needs once the policy is resolved for a lens count; null for a disabled level. */
export interface Thresholds {
  high: number | null
  medium: number | null
  low: number | null
}

/**
 * A finding after the panel has voted on it. `confidence` is the highest level whose threshold the
 * kept votes reach, computed by the policy and never self-reported by a model: with the default
 * policy and three lenses, 3/3 -> 'high', 2/3 -> 'medium', anything else -> no confidence.
 */
export interface Verdict extends Finding {
  /**
   * The name of the function around the finding's cited row, as the related code rules climb to it from the rows of the diff (a path review's whole
   * file, a change review's cited hunk and then the function text of its `@@` line), whether or not the review reads related code: 3 to 64 characters of a
   * letter, a digit, `_` or `$`, not starting with a digit. Absent when the row stands in top-level code, in a file whose language the rules do not know, or
   * has no row of its own (a scanner's file-level candidate, a line only a deletion shows), and when the name read may not be whole: an identifier that goes on
   * past it, in Ruby the `?`, `!` or `=` that ends a predicate, a bang method or a setter, or the `.` after the receiver of a method defined on an object or a
   * class, or a name that ends a hunk's `@@` text of 40 bytes or more, a text the tool that wrote the diff may have cut (git cuts it to 80 bytes, Mercurial's
   * git-style diffs to 40). Nothing in a request, a fingerprint or a report reads it: it is for a reader of the result who follows a finding whose row was
   * edited by the function it stands in.
   */
  function?: string
  keptVotes: number
  /** The number of votes asked for, failed votes included. */
  totalVotes: number
  confidence?: Confidence
  votes: LensVote[]
  /** What the finding's voters were given of the repository's code beyond the diff, and what was dropped: present on a verdict of a profile with a lens that asks, in a review that reads related code. */
  relatedCode?: RelatedCode
}

/**
 * Where a verdict lands: kept at some confidence, discarded, or unreviewed because its failed votes
 * left it undecided (ADR-0012).
 */
export type VerdictStatus = 'kept' | 'discarded' | 'unreviewed'

/**
 * Why part of a review is missing, as an `IncompleteEntry` records it. `research-failed`: a research
 * call, of a gating profile or an advisory one, failed after its retries, or its reply was no findings
 * envelope, so the part of the change it held went unreviewed. `provider-down`: a provider was found down,
 * three of its calls in a row having failed for a reason of its own, so the research parts or the votes it
 * was never sent are missing.
 * `request-too-large`: a provider refused a request that may not fit its model's context, so it was
 * not sent. `binary` and `submodule`: the diff carries no content for a file, shown only as binary
 * or as a submodule's commit; `secret`: no model was sent a file, held back because its name is a
 * secret's or it holds a credential quorum recognizes; `meta.leftOut` lists the files. `too-large`: a
 * hunk of a file, or a section with no hunk, fits in no research part of the profile's model's window,
 * so no part holds it and no model read it; one entry per profile counts them, and
 * `meta.profiles.<id>.coverage` lists their ranges. `token-cap`: the review's token cap stopped part of the profile's work, its research (some
 * of its parts, for a large change) or some of its votes, which were not sent; `review-deadline`: the
 * review reached its deadline, which stopped part of the profile's work, its research (some of its
 * parts) or some of its votes, in flight or not yet sent; `interrupted`: the review was interrupted (its first SIGINT or
 * SIGTERM, as `review`'s `interrupt` carries it), which stopped part of the profile's work, its research (some of its
 * parts) or some of its votes, the calls in flight at the end of the grace included, and no flag lifts it; one entry per
 * limit and profile counts them.
 * `reply-cut-off`: a research reply was cut off at its limit even for the hunks it held after recovery split
 * its part as far as it goes (three splits deep, or one hunk), so those hunks went unreviewed; one entry per
 * profile counts them, `meta.profiles.<id>.coverage` lists their ranges, and no flag lifts it.
 * `report-unreadable`: a scanner or coverage report nothing of which was used, since its file could not be read, is no report of its
 * format, holds no result list or states another commit than the reviewed one; `report-partial`: a report was read in part (a truncated
 * search, a run that failed, entries or file records that could not be read, paths that could not be placed, issues held as credentials);
 * one entry per report and profile it feeds, a coverage report's for each profile that reads test coverage. `issues-capped`: more scanner issues fell on the change than the profile's panel reviews
 * (`maxScannerIssues`), one entry per profile; none of these three is lifted by a flag.
 * For a large change researched in parts, `research-failed`, `provider-down` and `request-too-large` count the
 * parts that failed, were not sent or were refused, and each of the other reasons its parts' share.
 */
export type IncompleteReason = 'research-unusable' | 'research-failed' | 'provider-down' | 'findings-capped' | 'finding-unreadable' | 'vote-failed' | 'request-too-large' | 'too-large' | 'token-cap' | 'review-deadline' | 'interrupted' | 'reply-cut-off' | 'binary' | 'submodule' | 'secret' | 'report-unreadable' | 'report-partial' | 'issues-capped'

/**
 * Work the run could not review: a research reply with findings but none usable, a research part that
 * failed (`research-failed`) or was never sent (`provider-down`), findings beyond the cap, a finding the
 * harness could not read, a kept finding whose failed votes could have raised it to a higher
 * level, a request its provider refused as too large to send, work the review's token cap or deadline
 * stopped, a file whose change the diff does not carry, binary or a submodule's commit, or a file held back
 * as a secret, which no model was sent. It is reported and counted, never dropped silently (ADR-0012).
 */
export interface IncompleteEntry {
  /** The id of the profile whose run has the gap. */
  profile: string
  reason: IncompleteReason
  /** The file of the finding the gap is about, when it is about one finding the harness could read: held by `vote-failed` and by a vote's `request-too-large`. */
  file?: string
  detail: string
}

/**
 * Why a file is in `meta.leftOut`: an `exclude` pattern matches it, its change reaches the models only as
 * binary or as a submodule's commit, a path review skipped it (`skipped`), or it was held back as a secret
 * (`secret`, or `deleted-secret` when the change deletes a file named as one whole): a skipped or held file
 * has its `rule`.
 */
export type LeftOutReason = 'excluded' | 'binary' | 'submodule' | 'skipped' | 'secret' | 'deleted-secret'

/**
 * Why a path review skips a file: `vendored`, `lockfile`, `minified`, `test` and `binary` only while the default
 * skips are on, `secret` (a file named as a secret, or whose text holds a credential), `submodule` (a
 * gitlink) and `lfs` (a Git LFS pointer) always, a secret unless the operator sends it. A skip is no gap:
 * the file is listed with its rule, and `--no-default-skips` reviews the five it turns off.
 */
export type SkipRule = 'vendored' | 'lockfile' | 'minified' | 'test' | 'secret' | 'binary' | 'submodule' | 'lfs'

/**
 * The kinds of credential the content check reads, one per provider and `private-key`: the rules of
 * gitleaks 8.30.1 for AWS, GitHub, Slack, Google, Stripe, Anthropic and OpenAI, and the private-key
 * markers of pre-commit-hooks v5.0.0, each followed by a key's body.
 */
export type CredentialKind = 'private-key' | 'aws-key' | 'github-token' | 'slack-token' | 'google-key' | 'stripe-key' | 'anthropic-key' | 'openai-key'

/** Why a file is held back from every review: its name is a secret's (`name`), or it holds a credential of this kind. */
export type SecretRule = 'name' | CredentialKind

/**
 * A file the review left out: one an `exclude` pattern matches, which is no gap; one a path review
 * skipped, which is no gap either, and whose `rule` says which rule did; one whose change the diff
 * does not carry, `binary` or `submodule`, which is a gap of every profile; or one held back as a secret,
 * which no model was sent: `secret` is a gap of every profile, `deleted-secret` (the change deletes a file
 * named as a secret whole, so it adds no code a review would read) is none, and the `rule` of either says
 * whether its name or a credential in it held it. `rule` is there exactly for a skipped or a held file. A
 * reader takes a reason or a rule it does not know as a file left out, never as an error.
 */
export type LeftOutFile
  = | {
    /** The diff's own path, decoded; '' for a part of the diff that no `diff --git` header names. */
    file: string
    reason: 'excluded' | 'binary' | 'submodule'
  }
  | {
    /** The path as the source named it: a path review's, decoded as the diff would name it. */
    file: string
    reason: 'skipped'
    rule: SkipRule
  }
  | {
    /** The diff's own path, decoded, by which no model was sent the file; '' for the text no `diff --git` header names. */
    file: string
    reason: 'secret' | 'deleted-secret'
    /** What held it: `name` when its name is a secret's, else the kind of credential its text holds. */
    rule: SecretRule
  }

/**
 * Why part of a file was not reviewed, as `CoverageEntry` records it: a `LeftOutReason`'s `binary`,
 * `submodule`, `secret` or `deleted-secret`, `too-large` for a hunk, or a section with no hunk, that fits in
 * no research part of its model's window, or the `IncompleteReason` of the research part that held it and
 * did not read it: `request-too-large`, `token-cap`, `review-deadline`, `interrupted`, `research-failed`, `provider-down` or, for a
 * hunk still cut off when recovery had split it as far as it goes, `reply-cut-off`. A line of a file that a finding the finding cap
 * left unread names, among the findings each reply was asked for after its last one read, is `findings-capped`. A file of a result of
 * `Quorum.judge`, which runs no research, that no left-out reason names is `not-researched`: no research read it.
 */
export type CoverageReason = 'binary' | 'submodule' | 'secret' | 'deleted-secret' | 'too-large' | 'request-too-large' | 'token-cap' | 'review-deadline' | 'interrupted' | 'research-failed' | 'provider-down' | 'reply-cut-off' | 'findings-capped' | 'not-researched'

/**
 * How much of a file a profile's research reviewed: `reviewed` when every part that holds it was
 * read and no finding a reply listed on it, among the findings each reply was asked for after its last one read, was left
 * unread by the finding cap, `partial` when some was not, `unreviewed` when none was, and `excluded`
 * when an `exclude` pattern keeps it out of every request, or when the profile's own `paths` (`Profile.paths`)
 * leave it out of its finder's: `meta.leftOut` lists the first and never the second.
 */
export type CoverageStatus = 'reviewed' | 'partial' | 'unreviewed' | 'excluded'

/** A run of new-file lines a profile's research did not review, both ends included, and why. */
export interface LeftRange {
  start: number
  end: number
  reason: CoverageReason
}

/** One file of the input diff and how much of it a profile's research reviewed. */
export interface CoverageEntry {
  /** The diff's own path, decoded; '' for a part of the diff that no `diff --git` header names. */
  file: string
  status: CoverageStatus
  /** Why the file is unreviewed; absent for any other status. */
  reason?: CoverageReason
  /** The ranges a partial file left unreviewed, in the diff's order; absent for any other status. */
  left?: LeftRange[]
}

/**
 * What an advisory flag points at: hidden characters, text addressed to an AI reviewer, a file held back or skipped as a secret, by its name or a credential it holds,
 * a change that edits a document its review read from the repository, an added line that holds a scanner's suppression marker, or a change to a scanner's ignore or
 * config file (a CI workflow too, while the review reads a scanner or a coverage report).
 */
export type FlagCode = 'hidden-characters' | 'ai-addressed-text' | 'secret-file' | 'guideline-edited' | 'suppression-added' | 'scanner-config-edited'

/**
 * An advisory signal the harness read by code, before any model saw it, from the diff, from the files
 * the input's source left out or from the documents the review read: it tells a human where to look, and
 * never changes a verdict, a confidence or an exit code.
 */
export interface Flag {
  code: FlagCode
  /** The profile the flag is about, for a flag about one: a `guideline-edited` flag. Absent for every other. */
  profile?: string
  /** The diff's own path for the file, or the path of a file held back or skipped as a secret; absent for a diff without per-file headers, for the text no header names, and for a `guideline-edited` or `scanner-config-edited` flag of a section whose header names no readable path. */
  file?: string
  /** The first added line, in the new file, the flag is about; absent when it is about the file name, and for a `secret-file`, a `guideline-edited` or a `scanner-config-edited` flag. */
  line?: number
  /** What was found, in words the code wrote: code points or the names of patterns, never text of the diff. */
  detail: string
}

/** Names a provider in events and in `meta`: its id and model, captured when the quorum was created. */
export interface ProviderRef {
  id: string
  model: string
}

/** Who reviews for one profile: its research provider, and the provider of each lens keyed by lens id. */
export interface ProfileProviders {
  research: ProviderRef
  lenses: Record<string, ProviderRef>
}

/**
 * What one profile's research came to, as `meta.profiles.<id>.research` records it, so a review that read fewer findings than its
 * research listed says so in numbers and not only in a gap's words. Every field is a count of the profile alone.
 */
export interface ResearchRecord {
  /** The research parts of the plan, whether or not each was read: 0 for a profile whose research asks nothing and for a blank diff, 1 for a research of one request. */
  parts: number
  /** The findings the research replies that were read listed, the unreadable ones and those the cap left unread included: the sum of the `part` events' `listed`. */
  listed: number
  /** The findings the panel was asked about that the finder reported: the dedup stage's output whose `foundBy` is the model's, the findings research read and checked less the repeats dedup dropped. A scanner's candidates are counted in their reports' `issues`, so a review with and without a report compare their research. */
  panel: number
  /** The findings the replies listed that the cap left unread: `listed` less the entries the cap read, 0 when nothing was capped. */
  capped: number
  /** The research replies that listed at least the findings they were asked for at most, so each may have left some out. */
  saturated: number
}

/** What a review records about one of its profiles. */
export interface ProfileMeta {
  providers: ProfileProviders
  /** The kept votes each confidence level needed: the profile's policy resolved for its lens count. */
  policy: Thresholds
  /**
   * The confidence at or above which its kept findings exit 1, `none` for an advisory profile. A result of an
   * earlier release has none: a reader takes its `gating: false` as `none`, and anything else as `high`.
   */
  failOn: FailOn
  /** Whether it gates the exit code: true unless `failOn` is `none`. */
  gating: boolean
  /** How many findings it dropped for citing code outside the diff. */
  invalidFindings: number
  /** How many review rules the profile lists, whatever their origin, and how many of them the review sent: those whose `paths` match a file of the filtered diff, and every rule with none when it has a file (a change with no file at all sends no rule). `{ listed: 0, sent: 0 }` for a profile with none. */
  rules: { listed: number, sent: number }
  /** How many citations failed their check: a finding's `rule` that names no rule the review sent whose `paths` match its file, and, in a profile that requires a rule, a finding that cites none. Counted apart from `invalidFindings`. */
  invalidRules: number
  /**
   * How many findings it dropped for standing away from the change, counted apart from `invalidFindings` (the findings that cite
   * code outside the diff) as `invalidRules` is: a finding the finder misplaced is not one the profile's policy dropped. Present, 0
   * included, for a profile that reviews changed lines only (`Profile.changedLinesOnly`), and absent, never 0, for every other
   * profile, so a result with none is unchanged.
   */
  awayFromChange?: number
  /**
   * Whether a profile that reads test coverage (`Profile.testCoverage`) was sent it: `read` when a coverage report the review read gave states, so each
   * finding of the profile holds its line's state and each research request its files' block, `none` when none was read. Absent, never `none`, for a
   * profile that reads none, so a result with none is unchanged.
   */
  testCoverage?: 'read' | 'none'
  /** What its research came to: the parts, the findings its replies listed, those the panel was asked about, those the cap left unread and the replies that listed all they were asked for. */
  research: ResearchRecord
  /**
   * How long each of its stages took, in whole milliseconds, as its `stage:end` events say: wall-clock time, the waits for a
   * slot and for the cap included, keyed by stage in the order the stages ended. A stage that did not end (the review stopped
   * before it did) has none, and a profile of a blank diff has `{}`. Each profile's stages are its own: profiles run at once.
   */
  stages: Partial<Record<StageName, number>>
  /**
   * `true` for a profile whose research asked nothing: it requires a rule (`Profile.requireRule`) and the review sent none, so its
   * finder was never called, its files read as reviewed and it reports nothing, which no count of findings can tell from a review
   * that found nothing. Absent, never `false`, for every other profile, so a result with none is unchanged. The `context` event
   * and the profile's `stage:start` (`parts: 0`) say the same.
   */
  asksNothing?: true
  /**
   * Every file of the input diff once, in its order, with how much of it this profile's research
   * reviewed: `reviewed` when no research part of the file failed or was left unsent, that is when each request that carried
   * all of its text was answered with a valid envelope, whatever it found, and no finding a reply listed on the file, among the findings each reply was asked for after its last one read,
   * was left unread by the finding cap, or when the profile asked its research nothing
   * (`asksNothing`), whose every file reads `reviewed` though no model read it; the other statuses, and the ranges a
   * `partial` file left, say what was not. Each profile has its own, since each has its own research model.
   */
  coverage: CoverageEntry[]
  /**
   * What recovery did for this profile's research, present when it split a part (and absent when it split none):
   * `parts` the parts it split, `pieces` the final pieces they ended with, each read or left at the floor, not every
   * piece asked on the way, `saturated` the replies that listed as many findings as they were asked for at most and
   * were split for it, and `unreadHunks` the hunks the floor left unread in those parts, cut off even alone. A part cut
   * off at the floor at once was not split: it has no entry here, and its hunks are in the `reply-cut-off` gap.
   */
  recovery?: { parts: number, pieces: number, saturated: number, unreadHunks: number }
}

/**
 * Where a review's diff came from, as `meta.source` records it: `diff` for a diff file or standard input,
 * `range` for the commits `base...head` (`mergeBase` the commit the diff starts from), `local` and `staged`
 * for the local changes (`head` null before a first commit), and `paths` for the files under `paths` at
 * `commit`, with `skips` whether the default skips applied. Every id is a full commit id of the repository's
 * `objectFormat`. It never holds a revision as written, a local file name or a git version.
 */
export type ReviewSource
  = | { kind: 'diff' }
    | { kind: 'range', base: string, mergeBase: string, head: string, objectFormat: ObjectFormat }
    | { kind: 'local' | 'staged', head: string | null, objectFormat: ObjectFormat }
    | { kind: 'paths', commit: string, paths: string[], skips: boolean, objectFormat: ObjectFormat }

/**
 * A setting quorum moved by itself for the rest of one review, as `meta.adaptations` records it and an `adapted`
 * event reports it: the provider's id, the `setting` and what it moved `from` and `to`, and the `cause`, a code
 * word. `thinking` is lowered when a reply ran out of room while reasoning (`cut-off-thinking`) or held only
 * reasoning (`no-answer-thinking`), and put back to the server's default when the server refused the lowered value
 * (`lowering-refused`, `from` the level tried); `structuredOutput` moves from `json` to `prompt` when a reply in JSON
 * mode was empty (`empty-reply`) or the server refused the mode (`format-refused`); `stream` moves from `stream` to
 * `bare`, a stream with no stream options, when the server refused them, and from `stream` or `bare` to `whole`, whole
 * replies, when the server refused streaming (`stream-refused`) or answered a streamed call whole
 * (`stream-answered-whole`); `replyTokens` moves from `derived`, a reply budget the core derives from the provider's facts, to the
 * tokens a learned cut on the way lets through, which every later reply of the provider is held to (`cut-on-the-way`). `tokenCount` moves from `bytes` to `server`
 * when the byte bound refused a request the server's own count could hold (`byte-bound-refused`), and `window` moves down to
 * the window the server loaded (`loaded-window`). A `window` entry holds `trained` when the number is the model's trained context,
 * the most the server loads for the `num_ctx` a request sends (Ollama's), and no window the server holds now.
 */
export interface Adaptation {
  provider: string
  setting: 'thinking' | 'structuredOutput' | 'stream' | 'replyTokens' | 'tokenCount' | 'window'
  from: string
  to: string
  cause: 'cut-off-thinking' | 'no-answer-thinking' | 'empty-reply' | 'format-refused' | 'stream-refused' | 'stream-answered-whole' | 'cut-on-the-way' | 'byte-bound-refused' | 'loaded-window' | 'lowering-refused'
  trained?: true
}

/** A model a provider's replies named in one review, and how many replies named it. */
export interface ServedModel {
  /** The model as the `call` event names it: cleaned, and cut at `MAX_MODEL` characters. */
  model: string
  /** The answered calls whose reply named it. */
  calls: number
}

/**
 * What one provider did in one role of a review, as `meta.calls.<id>.research` and `.vote` record it, counted from the review's
 * `call` events (a role's calls are those events whose `role` it is), so two runs can be compared by what research and the panel
 * each cost. Two provider objects of one id are merged.
 */
export interface RoleCalls {
  /** Every `call` event of the role: the calls that answered, the failed ones and those a store answered. */
  calls: number
  /** The calls that failed, by what they failed with: the `kind` of the event's `failure`, a provider failure's or `unusable-reply` for a reply the stage could not read. Absent kinds did not occur. */
  failed: Partial<Record<ProviderErrorKind | 'unusable-reply', number>>
  /** The calls that failed with no failure of their provider's: a limit, the deadline, the stop or a provider found down ended them. */
  stopped: number
  /** The sends beyond each call's first: the sum of `attempts - 1` over its events, so a retry, the once-more send of a bad reply and an adaptation's re-send each count. */
  retried: number
  /** The calls a store answered, which no provider answered in this review: they spent no tokens. */
  reused: number
  /** The usage summed over the role's calls that reported valid counts: 0 and 0 when none did. */
  usage: Usage
  /** How long the role's calls took, in whole milliseconds: the sum of the events' `durationMs` (calls run at once, so it is no wall-clock time; a stage's time is `meta.profiles.<id>.stages`), and the longest one. */
  callMs: { total: number, longest: number }
}

/**
 * What one provider's calls came to, as `meta.calls.<id>` records it: which models its replies named, so a review through a
 * gateway's alias can say which model answered, and whether the gateway switched models mid-review, and what it did in each
 * role. Two provider objects of one id are merged, the first one's `model` kept.
 */
export interface ProviderCalls {
  /** The model the provider's config names, as the events' `ProviderRef` holds it. */
  model: string
  /** The models its answered calls' replies named, the first seen first, at most `MAX_SERVED` (8) of them: none when no reply named one. */
  served: ServedModel[]
  /** The answered calls whose reply named a further model, once `served` held `MAX_SERVED`: absent when there are none. */
  servedOthers?: number
  /** What it did as a research provider: absent when it made no research call. */
  research?: RoleCalls
  /** What it did as a voter: absent when it made no vote's call. */
  vote?: RoleCalls
}

/** Where a bound of a review came from: the config, or the variable that sets it (`config`), the default quorum has for it (`default`), or what the review worked out from its input, as a path review does from its estimate (`derived`). */
export type SettingOrigin = 'config' | 'default' | 'derived'

/** A bound a review ran under, and where it came from. */
export interface SettingValue {
  value: number
  origin: SettingOrigin
}

/** What ran the review: the runtime's name (`bun` or `node`) and version, and the platform and the architecture it ran on. */
export interface RuntimeRecord {
  name: string
  version: string
  platform: string
  arch: string
}

/**
 * One provider's settings as `meta.settings.providers.<id>` records them, which `providerView` writes for the `result` sink: the
 * provider as `--print-config` prints it, less its `origin`, `command`, `args` and `apiKey`, so a result holds no base URL and no
 * key. A provider defined as data holds the fields it sets (`preset`, `protocol`, `model`, `contextTokens`, `auth`, `headers`,
 * `query`, `extraBody`, `structuredOutput`, `temperature`, `maxTokens`, `maxTokensField`, `thinking`, `systemPrompt`, `stream`,
 * `timeoutMs`, `stallTimeoutMs` and `retries`) and a provider object `implements`, its `model` when that is a string and the
 * `timeoutMs`, `stallTimeoutMs` and `retries` it states. The keys of `headers` and `query` are written and their values are
 * `[redacted]`; `extraBody` is written by the rule of `config/settings.ts`; a prompt (`systemPrompt` when it is one) is its hash.
 */
export type ProviderSettings = Record<string, unknown>

/**
 * What one profile ran with: its research provider's config key, each lens's provider and the SHA-256 of its question (and `testCoverage: true` for a
 * lens that is sent the cited file's test coverage, which only a profile that reads test coverage sends), the SHA-256 of each prompt, the findings
 * a research request asks for at most, and the reply budgets in tokens (`research` is absent where nothing is stated to size it by, and a vote's is
 * `null` then). `testCoverage` is there only for a profile that reads test coverage (`Profile.testCoverage`), so the record of a profile that reads
 * none is as it was. A lens that asks for related code says `relatedCode: true`, in the record of a review whose switch is on (`ReviewSettings.relatedCode`) alone.
 */
export interface ProfileSettings {
  research: string
  lenses: Record<string, { provider: string, question: string, testCoverage?: true, relatedCode?: true }>
  prompts: { research: string, vote: string }
  findings: number
  replyTokens: { research?: number, votes: Record<string, number | null> }
  testCoverage?: true
}

/**
 * What a review ran under, as the caller gives it (`ReviewInput.settings`) and `meta.settings` records it: the runtime, the review's
 * own bounds each with where it came from, the config's providers and every profile it runs. It holds no base URL, no key and no
 * header, query or body value that is not shown safe; `reviewSettings` builds it from a config, and two results of two configs
 * compare field by field.
 */
export interface ReviewSettings {
  runtime: RuntimeRecord
  /** What the config's `strict` says: a review refuses, before any call, what would only warn that a key may be exposed. */
  strict: boolean
  /** `true` while related code is on (the config's `relatedCode`, or the command line's over it), and no field while it is off, so the record of a review that leaves it off is as it was. */
  relatedCode?: true
  /** The config's `concurrency`, `auto` when it sets none. */
  concurrency: number | 'auto'
  /** The path patterns the config leaves out of every review. */
  exclude: string[]
  /** The tokens of diff a research part holds at most. */
  partTokens: SettingValue
  /** How many findings a research request asks for at most. */
  maxFindings: SettingValue
  /** The most findings of the research each profile sends to its panel. */
  findingsCap: SettingValue
  /** The most scanner issues on the change each profile's panel judges, beside the findings: a cap of its own. */
  maxScannerIssues: SettingValue
  /** The most tokens the review may spend. */
  maxReviewTokens: SettingValue
  /** The deadline of the review, in milliseconds. */
  reviewTimeoutMs: SettingValue
  /** The config's providers, by the key the config gives each. */
  providers: Record<string, ProviderSettings>
  /** The profiles the review runs, by id, in the run's order. */
  profiles: Record<string, ProfileSettings>
}

/** What a review records about itself, besides its verdicts. */
export interface QuorumMeta {
  /** The version of quorum that ran the review, read from package.json. */
  version: string
  /** When the review started, as an ISO 8601 timestamp. */
  startedAt: string
  /** How long the review took, in whole milliseconds. */
  durationMs: number
  /** Where the diff came from: `{ kind: 'diff' }` when the input names no source. It never holds a revision as written, a local file name or a git version. */
  source: ReviewSource
  /** What the review ran under, as its caller gave it (`ReviewInput.settings`), copied: `null` when no settings record was given, which says no config describes the review. The public view withholds it. */
  settings: ReviewSettings | null
  /** One entry per profile, keyed by profile id, in the run's profile order. */
  profiles: Record<string, ProfileMeta>
  /** The usage summed over the calls that reported valid counts; absent when none did. */
  usage?: Usage
  /** What each provider's calls came to, by provider id: the models its replies named and, by role, its calls, their failures, retries, usage and time, counted from the `call` events: `{}` when no call was made. The public view withholds it. */
  calls: Record<string, ProviderCalls>
  /** Gaps that are not findings. An entry here, or an unreviewed finding, makes the review incomplete. */
  incomplete: IncompleteEntry[]
  /** The files the review left out, the input's own first, then the diff's, once per file, reason and rule. Each, but an excluded, a skipped or a `deleted-secret` one, is also a gap of every profile: a file held back as a secret is one no model was sent. */
  leftOut: LeftOutFile[]
  /** Advisory signals the harness read from the diff, and from the files left out as secrets, held back or skipped by a source, which come first: where a human should look. They change no verdict and no exit code. */
  flags: Flag[]
  /** The documents the review read as policy and sent, each recorded by its hash, path, commit and counts and never its text: empty when no profile has one. */
  context: ContextRecord
  /** What the review moved by itself, in the order it happened: empty when nothing moved. A setting an explicit option holds is never moved. */
  adaptations: Adaptation[]
  /** How many research calls and votes were reused from the review's store, counted from the `call` events that say `reused`: present when a store was given, even at 0. */
  reused?: { research: number, votes: number }
  /**
   * What each provider's lane did, by provider id: its `limit` (`auto` when `concurrency` is unset, else the number), where it started, its lowest and its highest
   * limit, how many times it was cut, and whether its replies carried rate-limit headers. Two provider objects of one id are merged. Present when a call was made.
   */
  concurrency?: Record<string, ConcurrencyRecord>
  /** How many findings `Quorum.judge` was given, each judged by its profile's panel with no research: present in a result of `judge` alone, and a review's result never holds it. */
  judged?: { findings: number }
  /** What the review read of the repository's code beyond the diff, or why it read none: present when the review was given a reader of related code, and when the quorum's `relatedCode` is on and the source names no commit to read it at. */
  relatedCode?: RelatedCodeMeta
  /**
   * The reply budgets and rooms the review used for each profile, by profile id, at the windows it counted: the lesser of each provider's
   * stated window and the one its server loaded, where the review read one. `Quorum.budgets` holds the stated windows'. The public view withholds it.
   */
  budgets?: Record<string, ProfileBudgets>
}

/** Final review output. */
export interface QuorumResult {
  kept: Verdict[]
  discarded: Verdict[]
  /** Findings a failed vote left undecided: neither kept nor cleared. */
  unreviewed: Verdict[]
  meta: QuorumMeta
}

/** A vote as the public view keeps it: the lens, whether it kept the finding (`null` when the vote failed) and its failure, never its reasoning or its error. */
export interface PublicVote {
  angle: string
  keep: boolean | null
  failure: VoteFailure | null
  /** How many related-code excerpts the vote's request carried, as `LensVote.relatedCode` counts them; never whether its reasoning quotes one. */
  relatedCode?: number
}

/** A verdict of the public view: the verdict with its votes reduced to `PublicVote`s. */
export type PublicVerdict = Omit<Verdict, 'votes'> & { votes: PublicVote[] }

/** What the public view records about a profile: no providers, no research counts, which measure how near research came to the finding cap, and the count of its discarded findings, of which the view lists only those a scanner found. Its stage times are kept, as the review's `durationMs` is. */
export interface PublicProfileMeta extends Omit<ProfileMeta, 'providers' | 'research'> {
  /** How many findings of the profile the panel discarded, the ones a scanner found, which the view lists, included. */
  discarded: number
}

/** A gap as the public view keeps it: the profile, the reason and the file, never the detail. */
export type PublicGap = Omit<IncompleteEntry, 'detail'>

/** The meta of the public view: no usage, no calls, no settings, no budgets, no providers, no gap detail, and `view` to say so. */
export interface PublicMeta extends Omit<QuorumMeta, 'profiles' | 'usage' | 'calls' | 'settings' | 'incomplete' | 'budgets'> {
  view: 'public'
  profiles: Record<string, PublicProfileMeta>
  incomplete: PublicGap[]
}

/** A result less what helps an attacker, which every public sink renders: see `publicView`. */
export interface PublicView {
  kept: PublicVerdict[]
  /**
   * The discarded verdicts a scanner found, with their votes reduced, in the result's order: a scanner's report is the author's own data,
   * so the author reads back nothing a finder's wording could be tuned by. The discarded findings the finder reported are withheld and
   * counted, with these, in `meta.profiles.<id>.discarded`.
   */
  discarded: PublicVerdict[]
  unreviewed: PublicVerdict[]
  meta: PublicMeta
}

/** What a quorum runs, and the limits every one of its reviews keeps to. */
export interface QuorumOptions {
  /** At least one, ids unique: each runs research, dedup and panel on its own, concurrently with the others. */
  readonly profiles: readonly Profile[]
  /**
   * Maximum simultaneous provider calls per review, shared by every profile, which pins today's one limit with no lane, no event and no
   * pacing. Unset, each provider has a lane of its own under a ceiling of `REVIEW_CEILING` calls in all, which starts at `LANE_START`
   * (or at the `slots` the provider states or its server reports through `discover`, the lesser when both are known), grows while the
   * provider's rate-limit headers hold one more call, halves on a throttle and waits out a Retry-After.
   */
  readonly concurrency?: number
  /** How many findings each research request asks for at most, and the most of the research each profile sends to its panel unless `findingsCap` says another; `DEFAULT_MAX_FINDINGS` when unset. */
  readonly maxFindings?: number
  /**
   * The most findings of the research each profile sends to its panel in one review: a positive integer, `maxFindings` when unset.
   * It sizes no request, as `maxFindings` does, so raising it reads the findings a capped review left unread and changes no
   * research request; a review's own `findingsCap` option takes its place for that review.
   */
  readonly findingsCap?: number
  /**
   * The most scanner issues each profile's panel judges in one review: a positive integer, `DEFAULT_MAX_SCANNER_ISSUES` (50) when unset.
   * It is a cap of its own beside `findingsCap`, so a flood of issues never pushes a finder's finding out, nor the reverse, and the issues
   * past it, the least severe, are one `issues-capped` gap of the profile.
   */
  readonly maxScannerIssues?: number
  /** Path patterns of the files left out of every request; none when unset. */
  readonly exclude?: readonly string[]
  /**
   * The most tokens, input and output, one review may spend: a whole number from 1 to `Number.MAX_SAFE_INTEGER`,
   * 2000000 when unset. Each attempt reserves its worst case before it is sent and settles at what it spent; what
   * the cap stops is a `token-cap` gap of its profile.
   */
  readonly maxReviewTokens?: number
  /**
   * How long one review runs, in milliseconds: a whole number from 1000 to 86400000, 1800000 (30 minutes) when
   * unset. At it every call in flight and every wait is stopped at once and no new call starts, and what was not
   * done is a `review-deadline` gap of its profile: the review resolves with its findings so far. It is no abort.
   */
  readonly reviewTimeoutMs?: number
  /**
   * The most tokens of diff text, counted as the size guard counts, one research request of a large change
   * holds: a whole number from 1024 to `Number.MAX_SAFE_INTEGER`, 32768 when unset. A diff over it, or over
   * what the research model's window leaves, is researched in parts of at most this size; a provider that
   * states no room is sent the whole diff in one request.
   */
  readonly partTokens?: number
  /**
   * Whether the quorum's reviews read related code: `false` when unset. A review given a reader (`ReviewOptions.relatedCode`) carries related code
   * whatever this says; with it `true`, a review of a source that names a commit to read it at must be given one, and is refused before any call
   * when it is not, since a quorum that is asked for related code and runs without it would pass for one that read it.
   */
  readonly relatedCode?: boolean
}

/**
 * What one review takes: the diff, and optionally where it came from, the files its source left out before it
 * made the diff, and the files to send though they are held back as secrets.
 */
export interface ReviewInput {
  readonly diff: string
  /** Where the diff came from, checked and recorded in `meta.source` as given; `{ kind: 'diff' }` when unset. */
  readonly source?: ReviewSource
  /**
   * What the review runs under, which the core cannot know: it holds provider objects, not the config's presets, auth styles or
   * `extraBody`, so the caller builds the record (`reviewSettings` does, from a config) and the review checks it against
   * the result's own schema, refuses one that does not match before any call, and records a copy in `meta.settings`. `null` is
   * recorded when none is given.
   */
  readonly settings?: ReviewSettings
  /**
   * The files the source left out before it made the diff, listed in `meta.leftOut` and in the `left-out`
   * event ahead of the diff's own. A `binary`, `submodule` or `secret` one is a gap of every profile, as the
   * diff's are; an `excluded`, a `skipped` or a `deleted-secret` one is no gap. A `skipped` one of the rule
   * `secret`, a `secret` and a `deleted-secret` one each raise a `secret-file` flag.
   */
  readonly leftOut?: readonly LeftOutFile[]
  /**
   * The files of the diff to send the models though they are held back as secrets, each the path as the diff
   * writes it, the one `meta.leftOut` lists, matched exactly: `./.env` names no file `.env`. A file named here
   * is never held, so it is neither listed nor flagged as a secret; the text no header names, the file of the
   * empty name, can never be named. None when unset.
   */
  readonly send?: readonly string[]
  /**
   * The repository documents of the review, which a reader of the repository (`readContext`) hands over: each is sent with the
   * profile it names, after the profile's own and its config documents, cleaned and capped as they are. Each names the commit
   * the review's source reads documents from, which the core checks against `source`: a range's base, a path review's commit,
   * a local source's head. A `diff` source, and a local source before a first commit, names none and takes no document. None
   * when unset.
   */
  readonly context?: ReviewContext
}

/**
 * A finding `Quorum.judge` is given to judge, as a finder's reply states one less its quote: the profile whose panel judges it, the file and
 * line it cites, its category and its claim, and the review rule it cites when the profile lists rules. The core checks it as it checks a
 * finder's, and refuses the call when a check would drop it or change it.
 */
export interface GivenFinding {
  /** The id of the profile of the quorum whose panel judges the finding. */
  readonly profile: string
  /** The file the finding cites, as the diff names it. */
  readonly file: string
  /** The line of the file it cites: a whole number of at least 1, in a hunk of the diff. */
  readonly line: number
  /** The finding's category, cleaned and capped as a finder's is. */
  readonly category: string
  /** The claim the voters judge, cleaned and capped as a finder's is. */
  readonly summary: string
  /** The id of the review rule it cites, which a profile that lists rules needs and the review must send for the file; a profile that lists none takes none. */
  readonly rule?: string
}

/**
 * What `Quorum.judge` takes: a review's input, less the scanner reports of its `context`, and the findings to judge. The documents and the
 * coverage reports are the review's, since every vote of a profile carries its guidelines, a vote of a finding that cites a rule carries
 * that rule, and a lens that asks for test coverage carries its line.
 */
export interface JudgeInput extends Omit<ReviewInput, 'context'> {
  /** The repository documents and the coverage reports of the judgment: a review's, and no scanner report, which `judge` refuses. */
  readonly context?: Omit<ReviewContext, 'reports'>
  /** At least one, each of a profile of the quorum, at most the findings cap of each profile. */
  readonly findings: readonly GivenFinding[]
}

/**
 * What one review or judgment takes besides its input: the signal that aborts it, the one that interrupts it, the store it keeps its calls in,
 * and the token cap, the deadline and the findings cap it keeps to in place of the quorum's.
 */
export interface ReviewOptions {
  readonly signal?: AbortSignal
  readonly interrupt?: AbortSignal
  readonly store?: ReplyStore
  readonly maxReviewTokens?: number
  readonly reviewTimeoutMs?: number
  readonly findingsCap?: number
  /**
   * The reader of the repository's code, as `openRelatedCode` opens one, which makes the review carry related code: each finding of a profile with a
   * lens that asks (`Lens.relatedCode`) has its related code worked out before its votes, and the votes of those lenses carry it. The reader reads at
   * the commit the review's source names (`meta.source`: a range's merge base, the head of local and staged changes, a path review's commit), which the
   * review checks before any call; a source that names none, a diff, takes no reader.
   */
  readonly relatedCode?: RelatedCodeReader
}

/**
 * What one profile's review may cost, in tokens, as `Quorum.estimate` counts it before any call. Each figure is
 * what the review's token ledger reserves for a call, not what the call spends.
 */
export interface ProfileEstimate {
  /** What the ledger reserves for each research request of the profile, in order: one for a diff researched whole, else one per part that holds more than white space. Empty when research makes no call. */
  parts: number[]
  /** The most votes the panel casts: `findingsCap` findings and `candidates`, each voted by every lens of the profile. 0 when research makes no call and no scanner issue falls on the change; in the estimate of a judgment, the profile's given findings times its lenses. A ceiling: `candidates` is one, as below. */
  votes: number
  /**
   * The scanner issues the profile's panel would judge, as candidates: those of the review's reports that fall on the change, at most
   * `maxScannerIssues`. 0 when the estimate names no report. A profile whose research makes no call still judges them. An upper bound,
   * never an exact count: it holds a candidate the review drops for a finder's finding on the same file, line and category, and one
   * a report that states another commit would have lost, since an estimate names no source and checks no commit.
   */
  candidates: number
  /** What the ledger reserves at most for one vote of each lens, keyed by lens id: for a finder's finding, or for a candidate when that is more. Empty when research makes no call and the profile judges no candidate. */
  vote: Record<string, number>
  /** The research parts alone, each counted at a third of its input, rounded up (code takes about that many tokens, not one per byte), and its reply at the lesser of its budget and 4096 tokens, its usual size. The votes are not in it, since how many findings research reports is not known before it runs. */
  expected: number
  /** The most the profile may reserve in all: each research part in full and every piece recovery may make of it, `findingsCap` votes of every lens at its bound, and a vote of every lens for each candidate at a candidate's bound (the longest scanner name, rule id, rule text and summary). The calls an adaptation sends once more, and the calls a bad reply sends once more, are the provider's, and join `Estimate.worst` alone. */
  worst: number
  /** The findings its research requests ask for at most, the most serious first: `maxFindings`, or fewer when the research provider's reply budget holds fewer. */
  findings: number
  /** The findings its research requests ask for at most before the reply budget narrows them: the profile's own `maxFindings`, else the quorum's. */
  maxFindings: number
  /** The id of the profile's research provider. */
  provider: string
  /**
   * What the profile's documents add to what the ledger reserves for one research request and for one vote, each the difference of
   * the request built over no diff with them and without them: the research's holds the guidelines and the do-not-report text, a
   * vote's the guidelines alone, at the lens that adds most. 0 for a profile with no document, and when research makes no call, but for the votes of a
   * judgment's given findings, which carry them: `vote` is then the profile's, `research` 0.
   */
  documents: { research: number, vote: number }
  /**
   * The budget `B` of the related block of each lens of the profile that asks for related code (`Lens.relatedCode`), keyed by lens id, when the estimate
   * counts related code (`input.relatedCode`, else the quorum's switch) and the profile has such a lens. `B` is in tokens of the size guard's bound, which are
   * never fewer than a text's UTF-8 bytes, so a block within `B` is within 8192 bytes: the least of 8192, a quarter of the room its voter states for the request
   * with no diff block and no related block, and the room the request leaves with its diff block and an empty related block, never below 0; a voter that states
   * no room takes 8192. Each vote of the lens is bounded in `vote` and `worst` with a block of `B` tokens at its bound's request, a candidate's vote too, and a
   * lens with both budgets, a finder's finding's and a candidate's, states the larger. The review fits its excerpts in the same `B`. Absent when the estimate
   * counts none and for a profile with no lens that asks; `{}` for a profile that asks when none of its votes is bounded, as for a blank diff.
   */
  relatedCode?: Record<string, number>
}

/**
 * What a review of a diff may cost, as `Quorum.estimate` states it: no call is made. `profiles` is keyed by
 * profile id, in the run's order; `expected` sums the profiles', and `worst` too, plus what each provider's
 * adaptations may send once more: per setting its `adapts` states, the `concurrency` largest reservations of its
 * calls, plus each call once more of a provider that states a retry, whatever its thinking (a bad reply is sent once
 * more, and any of its calls may be the one). `worst` is an upper bound, never an average, with one attempt per call: a retry reserves again. `inFlight` is what the calls that run at once reserve, the
 * `concurrency` largest bounds among every research part and vote, and `fits` is whether `expected` and `inFlight`
 * together are within `maxReviewTokens`: recovery and the adaptations are in `worst` and not in `fits`. It is an
 * estimate: the review's ledger still holds the cap, whatever `fits` says.
 */
export interface Estimate {
  profiles: Record<string, ProfileEstimate>
  expected: number
  worst: number
  inFlight: number
  /** The quorum's `maxFindings`, as `createQuorum` was given or defaulted it: what each profile that sets none of its own asks for, which each profile's `ProfileEstimate.maxFindings` states. */
  maxFindings: number
  /** The most findings of the research each profile sends to its panel in the review the estimate is for: the `limits` it was given, else `maxFindings`. Every research request is still sized by the profile's own `maxFindings`, else the review's. */
  findingsCap: number
  /** The token cap the estimate was made under: the `limits` it was given, else the quorum's, as `createQuorum` was given or defaulted it. */
  maxReviewTokens: number
  /** The deadline the estimate was made under, in milliseconds: the `limits` it was given, else the quorum's. */
  reviewTimeoutMs: number
  fits: boolean
  /**
   * How many research parts the cap holds: the parts of every profile, in profile order and the order they are sent,
   * counted while their expected spends and `inFlight` stay within `maxReviewTokens`. 0 when the cap is below
   * `inFlight`, and every part when `fits`.
   */
  held: number
}

/** A quorum built by createQuorum: its profiles compiled once, ready to review any number of diffs. */
export interface Quorum {
  /**
   * Review one diff with every profile of the quorum, recording its `source` in `meta.source` and
   * listing the files its source left out (`leftOut`) before the diff's own. Once `signal` aborts, the
   * review stops and rejects with the signal's reason; an aborted review never resolves. Once `interrupt` aborts, the
   * review stops more gently: no new call starts, every wait ends, the calls in flight have `INTERRUPT_GRACE_MS` to end
   * and are read when they do, and the review resolves with what it read, the rest an `interrupted` gap. The review is
   * over once it has sent `run:end`: an abort from that event's handler, or later, has no effect, and the
   * review resolves with its result. With a `store`, the review saves each call that passed its check and reuses what
   * the store holds for a request sent as it was, checked as a fresh reply, spending nothing on it (`meta.reused`).
   * `maxReviewTokens` and `reviewTimeoutMs` are the token cap and the deadline of this review alone, in place of the
   * quorum's, each checked as `QuorumOptions` checks it: a caller that sizes a cap or a deadline to its input, as the
   * CLI does for a path review, gives them here and leaves the quorum's as its default for the reviews that give none.
   * `findingsCap` is the most findings of the research each profile sends to its panel in this review, a positive
   * integer, in place of `maxFindings`; every research request is still sized by the profile's own `maxFindings`, else the review's,
   * so a `findingsCap` above what a request asks for changes no request and splits no reply, and the findings past it are a `findings-capped` gap.
   */
  readonly review: (input: ReviewInput, options?: ReviewOptions) => Promise<QuorumResult>
  /**
   * Judge the findings `input.findings` gives with the panel of each finding's profile alone: no research runs, and each finding goes to
   * every lens of its profile, each vote asked as a review asks it of the same finding, so a store holds the votes of one for the other.
   * A finding the code checks of research would drop or change (one outside the diff, away from the change of a profile that reviews
   * changed lines only, citing a rule the review does not send, or repeated) is refused with the call, a `ConfigError` with an issue per
   * finding, before any call. The result is a review's less the research: each profile records no research part, each file of the diff
   * `not-researched` unless a left-out reason says why, and `meta.judged` the findings it was given. `options` are a review's.
   * Rejects with the `ProviderDownError` of a voter found down when no vote was cast.
   */
  readonly judge: (input: JudgeInput, options?: ReviewOptions) => Promise<QuorumResult>
  /**
   * What a review of `input.diff` may cost, before any call: per profile, what the token ledger reserves for each
   * research part, and a bound for every vote. It makes no call and reads no file. The research parts are counted
   * in `expected` at a third of their input, code taking about three bytes a token, and their reply at its usual
   * size, and the votes in the worst case only, which also counts every part recovered, the calls an adaptation
   * sends once more and the calls a bad reply sends once more; `fits` says whether `expected` and what the calls in flight reserve are within
   * `maxReviewTokens`. It is an estimate, not a promise: a review still reserves each call against the cap.
   * A file held back as a secret costs nothing, and one `input.send` names is counted, as `review` sends it.
   * `context` is the review's repository documents, counted as `review` sends them: a document that leaves a research provider
   * less than 1024 tokens of diff is refused as `review` refuses it. An estimate names no source, so it checks no document's commit
   * and no report's. The scanner reports of `context` are placed against the change as `review` places them, and the candidates a profile's
   * panel would judge (`ProfileEstimate.candidates`, at most the quorum's `maxScannerIssues`) are counted in its `votes`, `worst` and `inFlight`.
   * `limits` are the cap and the deadline the estimate is made under, in place of the quorum's, as `review`'s
   * `maxReviewTokens` and `reviewTimeoutMs` are: `Estimate.maxReviewTokens`, `reviewTimeoutMs`, `fits` and `held` read them.
   * `findingsCap`, as `review` takes it, moves `Estimate.findingsCap`, each profile's `votes` and `worst`, and `inFlight`
   * and what `fits` and `held` read of it, since it counts each lens's votes; the parts, their reservations and
   * `expected` do not depend on it, as the profile's own `maxFindings`, else the review's, sizes every request.
   * With `input.findings`, it is the estimate of `judge` on that input: no research part, no candidate, and each given finding's votes at
   * their bound, refusing what `judge` refuses.
   * With `input.relatedCode` true, or unset and the quorum's switch on (`QuorumOptions.relatedCode`), each vote of a lens that asks for related code
   * is bounded with a block of the most its room holds (`ProfileEstimate.relatedCode`), a candidate's too, in `vote`, `worst`, `inFlight` and the calls
   * an adaptation and a bad reply send once more; `false` counts none whatever the switch. No reader is given and none is read: the estimate
   * counts the worst case, the most a review's reader can give a vote.
   * Throws a `ConfigError` for an input or a limit `review` would refuse.
   */
  readonly estimate: (input: { readonly diff: string, readonly send?: readonly string[], readonly context?: ReviewContext, readonly findings?: readonly GivenFinding[], readonly relatedCode?: boolean }, limits?: { readonly maxReviewTokens?: number, readonly reviewTimeoutMs?: number, readonly findingsCap?: number }) => Estimate
  /** Settings that cannot take full effect, such as a policy level that never applies; each starts at its profile id, but the switch's, which starts at `relatedCode`. */
  readonly warnings: readonly string[]
  /**
   * The budgets of each profile by id, at its providers' stated windows, frozen: each request kind's reply budget, the
   * findings a research request asks for, the tokens of diff each provider's stated room leaves a request, and the worst
   * case of a research part with how many the review's token cap holds. A provider that states no room has no rooms.
   */
  readonly budgets: Readonly<Record<string, ProfileBudgets>>
}

/** The stages every profile runs through, in this order. */
export type StageName = 'research' | 'dedup' | 'panel'

/**
 * Where a research call stands in its profile's research: the part's `index` among its `count` parts, both from
 * 1, and when recovery split the part, the `piece` among the `count` pieces of its depth. Numbers alone.
 */
export interface Position {
  index: number
  count: number
  piece?: { index: number, count: number }
}

/**
 * What a failed call says of itself, as facts and never its words: the `kind` of the failure, its HTTP `status` when
 * it is an `http` failure with one, and `exhausted` when that failure said the account's credit, quota or spend
 * limit is used up. `cutAfterMs` is set only on the failure a call ends with (a `part` event's), when its last attempt
 * was cut on the way: a `network` failure, or an `http` 502, 504 or 524, after at least `CUT_AFTER_MS`, and holds the
 * attempt's length in milliseconds. `refused` is `stream` when an `http` 400 or 422 named the stream or its options,
 * which a provider with `stream: true` can only be told to give up. `stalledMs` is set on a `timeout` that was a stream with
 * no progress for that long, in milliseconds: the window it stalled at. `ceilingMs` is set on a `timeout` at a ceiling that
 * grew while its stream progressed, in milliseconds: the ceiling it reached.
 */
export interface CallFailure {
  kind: ProviderErrorKind
  status?: number
  exhausted?: true
  cutAfterMs?: number
  refused?: 'stream'
  stalledMs?: number
  ceilingMs?: number
}

/**
 * What a `call:retry` says of a reply that came back and could not be read: the stage's own check refused it, so no
 * provider failure names it. The word is the one a failed vote has for the same reply (`VoteFailureKind`).
 */
export interface UnusableReply {
  kind: 'unusable-reply'
}

/**
 * What a review reports while it runs, delivered synchronously to the event sink as it happens.
 * Events are plain data, which the review hands the sink as copies; a field that a structured
 * clone cannot copy, or whose class matters, does not belong in one.
 */
export type QuorumEvent
  /**
   * The review starts: the profiles it runs, and who reviews for each. `relatedCode` is present when the review was given a reader of related code
   * (`on`: the commit it reads at, how the source names it and, by profile with a lens that asks, the lenses that ask, in the profile's order), and
   * when the quorum's switch is on and the source names no commit to read it at (`off`, with the reason).
   */
  = | { type: 'run:start', profiles: string[], providers: Record<string, ProfileProviders>, relatedCode?: RelatedStart }
    /** The files the review leaves out, as `meta.leftOut` holds them, the input's first: sent once right after `run:start` when there is one. */
    | { type: 'left-out', files: LeftOutFile[] }
    /**
     * The documents the review sends as policy, as `meta.context` holds them: sent once, right after `run:start` and `left-out`
     * and before the gaps, when a profile has one, or lists or requires a review rule, or the review reads a scanner report (`context.reports`,
     * each with the outcome of its issues, which the core works out before any stage). Counts, hashes, paths, commits, a cleaned scanner name and
     * code words only, never a text, and never a report's file name. `rules` is present when a profile lists a review rule or requires one (`Profile.requireRule`), and
     * holds, for each profile that does, how many it lists and how many the review sends (`meta.profiles.<id>.rules`, `{ listed: 0,
     * sent: 0 }` for a profile that requires a rule and lists none), and `asksNothing: true` for a profile whose research asks nothing:
     * one that requires a rule and sends none, which the later `stage:start` says too, with `parts: 0`.
     */
    | { type: 'context', context: ContextRecord, rules?: Record<string, { listed: number, sent: number, asksNothing?: true }> }
    /** An advisory flag, read from the diff or from the files left out as secrets, sent before any stage starts. */
    | { type: 'flag', flag: Flag }
    /**
     * A stage of one profile starts. `parts` is the research's part count, the plan's (1 when the change is not
     * packed, 0 when no part holds any of it, and for a profile that requires a rule and sends none, which asks its research
     * nothing), and `votes` the panel's vote count, its findings times its lenses.
     */
    | { type: 'stage:start', profile: string, stage: StageName, parts?: number, votes?: number }
    /** A stage of one profile ends; `count` is the findings it produced, or the verdicts for `panel`. */
    | { type: 'stage:end', profile: string, stage: StageName, durationMs: number, count: number }
    /**
     * A provider call starts: sent once per call, inside its slot, when its first attempt's reservation is granted
     * and before the attempt is sent. A call that was answered from the store, refused by the down rule or stopped
     * by a limit before its first attempt sends none. `call` is the call's number in the review, from 1, in the
     * order calls start, which its `call:retry` and `call` events repeat; `part` and `finding` say what it asks (a
     * research call's position, a vote's finding id); `reserved` is the tokens its first attempt reserved in the
     * review's ledger and `timeoutMs` the ceiling of its first attempt: the deadline the provider stated, else the one
     * its reply budget sizes. `stream` is `true` when that attempt is streamed, so the core watches it for progress.
     * Every field is a number, an id or a code word.
     */
    | { type: 'call:start', call: number, profile: string, role: 'research' | 'vote', lens?: string, provider: ProviderRef, part?: Position, finding?: string, reserved: number, timeoutMs: number, stream?: true }
    /**
     * A streamed call shows progress: sent at most once a second per call, on the review's clock. `outputTokens` is the
     * output its streamed attempt has shown, the larger of the server's own count and a quarter of the characters, and
     * `signal` is `tokens` when it grew since the call's last `call:progress`, `keep-alive` when only keep-alives came.
     * Never sent for a call that does not stream, nor for the headers alone. Numbers and a code word only.
     */
    | { type: 'call:progress', call: number, outputTokens: number, signal: 'tokens' | 'keep-alive' }
    /**
     * A call's attempt failed and the call waits to send another: sent before each wait, once the wait is known and
     * the review's stop has not fired. `call` is the call's number, `attempt` the number of the failed attempt of
     * its send, from 1, `retries` the retries its provider states, `failure` what the failure said of itself and
     * `attemptMs` how long the failed attempt ran, from its send to its failure, in whole milliseconds on the review's
     * clock, and `waitMs` the wait, in milliseconds. A failure the stop ends instead of a retry sends none. A `failure` of kind
     * `no-answer`, a vote's `truncated` and an `unusable-reply` (a reply the stage could not read) is the call's one more send of
     * a bad reply, as it is, once the adaptations had their try: a call sends one, within its provider's retries, and no other
     * retry has these kinds.
     */
    | { type: 'call:retry', call: number, attempt: number, retries: number, failure: CallFailure | UnusableReply, attemptMs: number, waitMs: number }
    /**
     * One per provider call, failed ones included, sent when the call ends. The call runs its
     * attempts inside its slot, retried as the retry policy decides, so `durationMs` runs from its
     * first attempt to its end, the waits between attempts included; `attempts` is their number,
     * only when the call made more than one; `usage` is summed over the attempts that reported
     * valid counts; `spent` is the tokens the review's cap counted for the call: each attempt's
     * reported usage, nothing for one the server refused before any work, else its reservation. `reused` is true for a call
     * the review's store answered with no attempt made: it holds no `usage` and no `attempts`, and `spent` is 0.
     * `call` is the call's number, the one its `call:start` carried, absent for a call that sent none; `part` and
     * `finding` are the research position or the finding it asked about; `listed` is the findings the research
     * reply listed, as the stage's check read it, and `reasoning` whether the reply showed reasoning, when the
     * provider could tell. An ok call whose answered attempt streamed adds `firstTokenMs`, from the attempt's send to its
     * first data event, the headers excluded, and `longestSilenceMs`, the longest time between two signs of its progress,
     * the headers counted as one; and `ceilingMs`, in milliseconds, when the deadline of that attempt grew while it streamed:
     * the ceiling it reached. `model` is the model the answered reply named (`CompletionResponse.model`, which an adapter
     * whose server names none fills with the provider's configured model), cleaned as a category is, its hidden characters
     * removed and its white space collapsed, and cut at `MAX_MODEL` (100) characters with an ellipsis. It is absent when
     * nothing is left of it, when the provider's reply held none, and on a call that failed or that the store answered,
     * which no provider answered in this review; a call whose reply the stage could not read carries it. `failure` is what a
     * failed call (`ok` false) said of itself, as `call:retry`'s does (`providerFailure`): its last failure's kind, with its status
     * when it is an `http` one, and absent when no failure of the provider ended the call (the token cap, the deadline, the stop or a provider
     * found down since did); an answered call whose reply the stage could not read (`ok` true, no `listed`) has
     * `{ kind: 'unusable-reply' }`. Facts only, never a word a server or a reply held.
     */
    | { type: 'call', call?: number, profile: string, role: 'research' | 'vote', lens?: string, provider: ProviderRef, part?: Position, finding?: string, durationMs: number, ok: boolean, attempts?: number, usage?: Usage, spent: number, reused?: true, listed?: number, reasoning?: boolean, firstTokenMs?: number, longestSilenceMs?: number, ceilingMs?: number, model?: string, failure?: CallFailure | UnusableReply }
    /**
     * A provider was found down: three of its calls in a row failed for a reason of its own (`kind`, and for an
     * `http` failure its `status`), so no call goes to it for the rest of the review. Sent once per provider, at the
     * moment the third call ends; the calls in flight run to their end. `exhausted` is true when the failure said
     * the account's credit, quota or spend limit is used up: the provider is then found down at its first call
     * that failed so, `calls` is 1, and no retry was made. `cutAfterMs` is present only when every call of the streak
     * was cut on the way, and holds the shortest of their last attempts' lengths, in milliseconds. `stalledMs` is present
     * only when every call of the streak stalled, and holds the shortest of their windows. `refused` is `stream`
     * when the last failure was a stream the server refused.
     */
    | { type: 'provider-down', provider: string, kind: ProviderErrorKind, status?: number, calls: number, noAnswer?: NoAnswer, exhausted?: true, cutAfterMs?: number, stalledMs?: number, refused?: 'stream' }
    /**
     * A reply lacked what a review needs, said once per provider and line in a review: `truncated` with
     * `noAnswer` `window` (the server's window ended it) or `reply` or `thinking` with `outputTokens` below the
     * `limit` the request was sent with (the server caps replies lower), and `no-answer` with `thinking` (only
     * reasoning) or `empty` (nothing). A cut-off at its limit sends none. `window` is the window the request was counted
     * against, and `loaded` is `true` when that is the window the server loaded, which lowered `contextTokens`. Every field
     * is a code fact the call path read, never a word a provider's error or a reply held.
     */
    | { type: 'reply-lacked', provider: string, kind: 'truncated' | 'no-answer', noAnswer: NoAnswer, limit?: number, outputTokens?: number, inputTokens?: number, window?: number, loaded?: true }
    /**
     * A research part was recovered: its reply was cut off at its limit, or listed as many findings as it was asked
     * for at most, so it was split in two, each half researched as a part, to a floor of one hunk and three splits.
     * Sent once the part's pieces have answered. `noAnswer` is what the first reply lacked (`saturated` for a
     * saturated one), `limit` the reply limit it was cut at when the request carried one, `findings` the findings a
     * saturated reply was asked for, `cutAfterMs` in place of `limit` for a reply cut on the way at the length its provider learned (`cut`), `thinkingLowered` whether the provider's thinking had been lowered when recovery
     * began, `pieces` the final pieces the part ended with, each read or left at the floor, and `read` how many of them were read, and `unreadHunks` and
     * `unreadFiles` what the floor left unread. Every field is a count or a code word.
     */
    | { type: 'recovered', profile: string, part: number, parts: number, noAnswer: Exclude<NoAnswer, 'empty'> | 'saturated', limit?: number, cutAfterMs?: number, findings?: number, thinkingLowered: boolean, pieces: number, read: number, unreadHunks: number, unreadFiles: number }
    /**
     * A provider's calls are cut on the way: two of its cut attempts, of any calls, ended at about the same length, so each
     * later attempt cut there is read as a reply cut off at its limit, and 3e's path takes it, the thinking probe once, then the
     * split. Sent once per provider and review. `afterMs` is the cut's length, `holds` the tokens a reply may hold at the lowest
     * rate the two attempts that taught the cut streamed, four fifths of what the cut lets through (absent when no rate was measured), and `lowered`
     * whether a derived reply budget it serves was held to it (`adapted` records it); with `maxTokens` set it is not, and `holds` is
     * the value to lower it to. `fits` is `true` when `maxTokens` is unset and every derived budget the provider serves was
     * already at or under `holds`, so nothing was lowered and there is nothing to advise. Every field is a provider's id, a
     * number or a boolean.
     */
    | { type: 'cut', provider: string, afterMs: number, holds?: number, lowered: boolean, fits?: true }
    /**
     * A provider's lane changed its limit, paused or paced, with `concurrency` unset: `limit` is the lane's limit once the change is
     * made. `cause` is `grown` (one more call, the headers holding it), `regrown` (back toward its start, after a cut, with no header),
     * `cut` (halved by a throttle signal, `from` the limit before it, `failure` the throttle), `paused` (new calls held `waitMs` for a
     * Retry-After, `failure` the throttle, the calls in flight going on), `paced` (a call waits `waitMs` for the headers' reset) and `slots` (the
     * lane holds the slots the provider states or its server reports, sent once when its lane begins, `slots` the server's own number
     * beside `limit`, the lane's, which is at most the review's ceiling). Every field is a provider's ref, a number or a code word.
     */
    | { type: 'concurrency', provider: ProviderRef, limit: number, cause: 'grown' | 'cut' | 'paused' | 'paced' | 'regrown' | 'slots', slots?: number, from?: number, waitMs?: number, failure?: CallFailure }
    /**
     * Quorum moved a setting of a provider by itself for the rest of the review, said once per provider and
     * setting: the same record `meta.adaptations` holds. Every field is a provider's id or a code word.
     */
    | { type: 'adapted', adaptation: Adaptation }
    /**
     * A provider's server could not be read for the window it loaded, so the review counts the `window` the provider states: said
     * once per provider object right after `run:start`, for a provider that states a window and whose read failed (`failure`,
     * with the reply's `status` for `http`) or found the model not loaded. Every field is a provider's ref, a number or a code word.
     */
    | { type: 'window-unread', provider: ProviderRef, window: number, failure: WindowFailure, status?: number }
    /**
     * A reply the review's store held failed the check a fresh reply passes, so the call was made again: said once per
     * provider and role in a review. Whoever wrote the state directory wrote it. It holds a provider's id and a code word only.
     */
    | { type: 'stored-refused', provider: string, role: 'research' | 'vote' }
    /**
     * A finding was dropped for citing code outside the diff, with the reason, or, with `cause` `rule`, a finding's rule citation
     * failed its check (the finding is dropped with it in a profile that requires a rule), or, with `cause` `away`, a finding of a
     * profile that reviews changed lines only stood more than two lines from a line the change adds or removes: the reason names the
     * finding's file and line, never the rule the finder cited.
     */
    | { type: 'finding:invalid', profile: string, reason: string, cause?: 'rule' | 'away' }
    /** A gap was recorded, as `meta.incomplete` will hold it. */
    | { type: 'incomplete', entry: IncompleteEntry }
    /**
     * A research part ended, sent once per part as it ends, after its `recovered` event when it has one. `part` is
     * its position, `outcome` what became of it (`reviewed` when every piece was read, else the first unread
     * piece's), `durationMs` the time from its first call's start (0 when it made none), `spent` the tokens its
     * calls counted, `reused` true when it made at least one call and the store answered every one, `listed` the
     * findings its read replies listed (absent when none was read), `failure` what the first call that failed said
     * of itself, and `pieces` the pieces recovery split it into, how many were read and how many were not, by outcome. Every field is a count, a duration or a code word.
     */
    | { type: 'part', profile: string, part: { index: number, count: number }, outcome: PartOutcome, durationMs: number, spent: number, reused?: true, listed?: number, failure?: CallFailure, pieces?: { count: number, read: number, unread: Partial<Record<Exclude<PartOutcome, 'reviewed'>, number>> } }
    /**
     * The review began to stop while its stages ran, sent once. The deadline (`cause` `review-deadline`) stops every call
     * in flight and starts no new one, and what is left undone is a `review-deadline` gap. The interrupt (`cause`
     * `interrupt`) starts no new call and ends every wait, gives the calls in flight `graceMs` to end, and leaves what is
     * undone an `interrupted` gap. `inFlight` counts the attempts sent and not settled when it began.
     */
    | { type: 'run:stopping', cause: 'interrupt' | 'review-deadline', inFlight: number, graceMs?: number }
    /**
     * The related code of one finding of a profile with a lens that asks is worked out, sent before the finding's votes, one per finding: two findings on one
     * cited row share the lookup and each have an event. `file` and `line` are the finding's, `excerpts` how many it was given, their `bytes` and the comment
     * lines they leave out, `held` the excerpts held back by kind, `none` why the rules read nothing for it, and `failed` is set when git failed its lookup
     * or its read. `durationMs` is the time the finding waited for its related code. Counts, numbers and code words, and the finding's own file and id.
     */
    | { type: 'related-code', profile: string, findingId: string, file: string, line: number, excerpts: number, bytes: number, commentLines: number, held: { credential: number, hidden: number, addressed: number }, none?: RelatedNone, failed?: true, durationMs: number }
    /** One lens voted on one finding; `keep` is null, with the error and the failure's kind, status and `noAnswer`, when the vote failed. */
    | { type: 'vote', profile: string, findingId: string, lens: string, keep: boolean | null, error?: string, failure?: VoteFailure }
    /** The panel decided one finding: its vote split, the confidence it earned and where it lands. */
    | { type: 'verdict', profile: string, findingId: string, keptVotes: number, totalVotes: number, confidence?: Confidence, status: VerdictStatus }
    /** The review ends: how many verdicts landed where, how many gaps it recorded, and how long it took. */
    | { type: 'run:end', kept: number, discarded: number, unreviewed: number, incomplete: number, durationMs: number }

/** A finding exactly as the finder reports it: the wire shape validated by core/output.ts. */
export interface FindingDetails {
  file: string
  line: number
  category: string
  /** The code the finder says the finding is about. It is only compared with the evidence and is never forwarded. */
  quote: string
  summary: string
  /** The id of the review rule the finder says the finding breaks, '' when it names none: set only in the reply of a profile that lists rules. */
  rule?: string
}

/** Token counts, and the cost when the adapter knows it, for one provider call. */
export interface Usage {
  inputTokens: number
  outputTokens: number
  costUsd?: number
}

/** The hash a repository names its objects with: `sha1` is git's default, `sha256` the repositories made with `--object-format=sha256`. A full id is 40 hexadecimal characters for the first and 64 for the second. */
export type ObjectFormat = 'sha1' | 'sha256'
