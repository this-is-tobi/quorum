import { createHash } from 'node:crypto'
import type { Hunk } from './diff.ts'
import type { Language } from './languages.ts'
import type { Finding, LeftOutFile, RelatedDropped, RelatedExcerpt, RelatedHit, RelatedNone, ReviewSource } from './types.ts'
import { diffSections, holds, hunksOf, sectionFor } from './diff.ts'
import { addressedIn, hiddenIn, sectionNames } from './flags.ts'
import { blanked, commentRows, definedName, headerName, indentOf, isImportRow, languageOf, LANGUAGES, MAX_ROW_LENGTH, MIN_NAME_LENGTH, startsComment } from './languages.ts'
import { showHidden } from './sanitize.ts'
import { credentialIn } from './secrets.ts'
import { isBinary, isLfsPointer, LOCKFILES, MINIFIED_SUFFIXES, nameRule, TEST_DIRECTORIES, TEST_NAME_PREFIXES, TEST_NAME_SUFFIXES, VENDORED_DIRECTORIES } from './skips.ts'
import { tokenBound, utf8Length } from './tokens.ts'
import { plural } from './words.ts'

/**
 * Related code: the excerpts of the repository's code outside the diff that code picks from a finding's
 * cited row, for the votes of the lenses that ask. This module holds the rules' starting values, the gates
 * of the files it may read and the rules that select, as pure functions of a path, a source, a diff's rows
 * and the hits of a lookup: the cited row and its names, the function around it, and the definitions and
 * callers chosen from what a lookup found, and the excerpts made from the files of the ones chosen. It reads no
 * file and runs no git: the bytes of the files come in as a map, which the reader fills.
 *
 * @see ../../docs/95-reference/40-architecture.md for where it sits in the layers.
 */

/**
 * The starting values of the rules, which a measurement tunes before related code is on by default: how
 * many names of a row are looked up, the length a name may have, how many definitions and call sites make
 * a name too common, how many excerpts a finding gets, how many rows an excerpt spans and how many bytes
 * it and a vote's block may hold, the bytes of hits a name may cost, the largest file read and the bytes
 * of files one review reads, and the length of a quoted row that makes a reasoning count as quoting one.
 * `nameMin` and `rowBytes` are the table's own bounds (`MIN_NAME_LENGTH`, `MAX_ROW_LENGTH`), so the rules that
 * read a row and the table that reads it cannot drift.
 */
export const RELATED_VALUES = Object.freeze({
  names: 8,
  nameMin: MIN_NAME_LENGTH,
  nameMax: 64,
  definitions: 20,
  callSites: 20,
  definitionExcerpts: 4,
  callerExcerpts: 3,
  definitionRows: 23,
  callerRowsAbove: 6,
  callerRowsAfter: 1,
  excerptBytes: 1536,
  rowBytes: MAX_ROW_LENGTH,
  voteBytes: 8192,
  nameHitsBytes: 262144,
  fileBytes: 1048576,
  reviewBlobBytes: 33554432,
  quotedRowChars: 16,
})

/** The most bytes of related code one vote carries, the block's own fence and notice aside. */
export const MAX_RELATED_CODE_BYTES: number = RELATED_VALUES.voteBytes

/**
 * What a verdict's `function` is: a letter, `_` or `$`, then 2 to 63 letters, digits, `_` or `$`, so 3 to 64 characters, the bounds of the names
 * the rules look up (`nameMin`, `nameMax`; a test holds the two together). Written out, so a reader in another language holds the field to it.
 */
export const FUNCTION_NAME = /^[A-Za-z_$][\w$]{2,63}$/ // eslint-disable-line regexp/use-ignore-case -- a published pattern holds no flag: a JSON Schema's `pattern` is its source alone

/**
 * The fewest bytes of a hunk's function text, the part after the `@@ -a,b +c,d @@`, that a diff tool is known to cut it to: Mercurial's git-style
 * diffs cut it at 40 and git at 80. A name that reaches the end of a text this long may be the start of a longer one, whichever tool wrote the diff,
 * which quorum cannot know, so the shortest cut of a known tool is the bound. Outside `RELATED_VALUES`: no rule of the lookup reads it.
 */
export const FUNCTION_TEXT_CUT_BYTES = 40

/**
 * What names a file that instructs the agent that reads it: its text is aimed at a model, so it is no code
 * to show a voter. Matched on the lower-cased path. An entry that starts with `*` ends a file's own name,
 * one that ends with `/` names a directory at any depth, any other that holds a `/` ends the path, and the
 * rest are a file's own name.
 */
export const INSTRUCTION_FILES: readonly string[] = Object.freeze([
  'claude.md',
  'agents.md',
  'gemini.md',
  '.cursorrules',
  '.windsurfrules',
  '.clinerules',
  'review.md',
  '*.instructions.md',
  '.github/copilot-instructions.md',
  '.cursor/rules/',
])

function matchesInstructions(entry: string, path: string, name: string): boolean {
  if (entry.startsWith('*')) return name.endsWith(entry.slice(1))
  if (entry.endsWith('/')) return `/${path}`.includes(`/${entry}`)
  if (entry.includes('/')) return `/${path}`.endsWith(`/${entry}`)
  return name === entry
}

/** Whether a path is named like a file of instructions for an agent, in any case. */
export function isInstructionsName(path: string): boolean {
  const lower = path.toLowerCase()
  const name = lower.slice(lower.lastIndexOf('/') + 1)
  return INSTRUCTION_FILES.some(entry => matchesInstructions(entry, lower, name))
}

/**
 * Whether the listing of the files related code may read admits a path, by the path alone: a language the
 * table knows, no name like instructions, and no default skip (a secret's name, a vendored directory, a
 * lockfile, a minified file or a test, in `nameRule`'s order). What a listing entry's mode and size say, and
 * whether its path is strict UTF-8, are the reader's to check.
 */
export function readableForRelated(path: string): boolean {
  return languageOf(path) !== undefined && !isInstructionsName(path) && nameRule(path) === undefined
}

/**
 * The commit related code is read at: a range's merge base, the head of local and staged changes (null before
 * a first commit), a path review's commit, and none for a diff, which names no commit.
 */
export function relatedCommit(source: ReviewSource): string | null | undefined {
  switch (source.kind) {
    case 'range':
      return source.mergeBase
    case 'local':
    case 'staged':
      return source.head
    case 'paths':
      return source.commit
    case 'diff':
      return undefined
  }
}

/** A character that goes on an identifier past ASCII, read as the attribution of a lookup's records reads it: any letter or digit. */
const WIDER_IDENTIFIER_PART = /^[\p{L}\p{N}]$/u
/** What a name is made of in a row, before the rules tell a name from a keyword or a number's tail. */
const NAME_TOKEN = /[A-Z_$][\w$]*/gi

/** The code point that ends just before `at`, as a string. */
function codePointBefore(text: string, at: number): string | undefined {
  if (at === 0) return undefined
  const unit = text.charCodeAt(at - 1)
  const high = at >= 2
    ? text.charCodeAt(at - 2)
    : 0
  return unit >= 0xDC00 && unit <= 0xDFFF && high >= 0xD800 && high <= 0xDBFF
    ? text.slice(at - 2, at)
    : text[at - 1]
}

/** The code point that starts at `at`, as a string. */
function codePointAt(text: string, at: number): string | undefined {
  const point = text.codePointAt(at)
  return point === undefined
    ? undefined
    : String.fromCodePoint(point)
}

const goesOnPastAscii = (character: string | undefined): boolean => character !== undefined && WIDER_IDENTIFIER_PART.test(character)

/** Whether a word may be looked up: within the length bounds, no keyword, and no variable of a language that marks them with `$`. */
function lookable(word: string, language: Language): boolean {
  return word.length >= RELATED_VALUES.nameMin
    && word.length <= RELATED_VALUES.nameMax
    && !language.keywords.has(word)
    && !(language.dollarNames === true && word.startsWith('$'))
}

/**
 * Whether the word that starts at `start` is a member: the text before it, its spaces and tabs skipped, ends with `->` or
 * `::`, or with a `.` that no other `.` comes right before (`?.` among them), so `...rest` is bare.
 */
function isMember(code: string, start: number): boolean {
  let at = start
  while (at > 0 && (code[at - 1] === ' ' || code[at - 1] === '\t')) at--
  const end = code.slice(Math.max(0, at - 2), at)
  return end === '->' || end === '::' || (end.endsWith('.') && end !== '..')
}

/** A name of a cited row to look up, and whether the row reaches it through another (`a.name`, `a->name`, `A::name`). */
export interface Name {
  readonly text: string
  readonly member: boolean
}

/**
 * The names of a row to look up, in order. The row's literals and comments are blanked, then each identifier is a name unless
 * the character right before or after it is a letter or a digit past ASCII, or a digit before it (a number's tail: `0x1F`), it
 * is shorter than `nameMin` or longer than `nameMax`, a keyword, or a variable a language marks with `$`. Each distinct text
 * comes once, at its first place, as a bare name unless every place is a member's; the bare names come first, then the members,
 * and the first `names` are looked up, `more` counting the rest. The neighbours are read as whole code points by the rule a
 * lookup's records are attributed by, so a name this gives is one the lookup finds whole in the row.
 */
export function rowNames(text: string, language: Language): { readonly names: readonly Name[], readonly more: number } {
  const code = blanked(text, language)
  const seen = new Map<string, boolean>()
  for (const match of code.matchAll(NAME_TOKEN)) {
    const [word] = match
    const start = match.index
    if (!lookable(word, language)) continue
    if (goesOnPastAscii(codePointBefore(code, start)) || goesOnPastAscii(codePointAt(code, start + word.length))) continue
    seen.set(word, (seen.get(word) ?? true) && isMember(code, start))
  }
  const found = [...seen]
  const names = [
    ...found.filter(([, member]) => !member),
    ...found.filter(([, member]) => member),
  ].map(([word, member]) => ({ text: word, member }))
  return {
    names: names.slice(0, RELATED_VALUES.names),
    more: Math.max(0, names.length - RELATED_VALUES.names),
  }
}

/**
 * The row a finding cites and what the rules read around it: the file (the diff's own path), the line, the row's text, the file's
 * language, the rows the climb reads with the index of the cited one among them, and, in a review of a change, the function text
 * of the hunk's `@@` line.
 */
export interface CitedRow {
  readonly file: string
  readonly line: number
  readonly text: string
  readonly language: Language
  readonly rows: readonly string[]
  readonly index: number
  readonly header?: string
}

/** The rows of a hunk the new file has, each without its marker, in order. */
function newSideRows(hunk: Hunk): string[] {
  return hunk.rowOfLine.map(at => hunk.rows[at].slice(1))
}

/** The function text git writes after a hunk's `@@ -a,b +c,d @@`, which is the line `at` of `section`; none when there is none. */
function functionText(section: string, at: number): string | undefined {
  let start = 0
  for (let line = 0; line < at; line++) start = section.indexOf('\n', start) + 1
  const end = section.indexOf('\n', start)
  const text = section.slice(start, end === -1
    ? undefined
    : end)
  const close = text.indexOf('@@', 2)
  const named = close === -1
    ? ''
    : text.slice(close + 2).trim()
  return named === ''
    ? undefined
    : named
}

/**
 * What a review's source makes of its kind: `paths` for a path review, which reads every row of the cited file, and `change` for every other source and
 * for a review given none, which reads the cited hunk and the function text of its `@@` line. The one place the kind is decided.
 */
export function reviewKindOf(source: ReviewSource | undefined): 'paths' | 'change' {
  return source?.kind === 'paths'
    ? 'paths'
    : 'change'
}

/**
 * The row a finding cites, on the new side of the hunk of its file's section that shows its line, with the rows the climb reads: a
 * path review's, every new-side row of the file's section (each added), and a change review's, the cited hunk's new-side rows and
 * the function text of its `@@` line. Rows come without their marker and, from a CRLF diff, without their carriage return.
 * `no-row` for a scanner's file-level candidate, a file or line the diff does not show, and a line only a deletion shows;
 * `no-language` for a file whose language the table does not know. It reads the diff alone and applies no gate of the listing, so a test file or a
 * vendored file has its rows: the gate guards the reads of other files, which the climb makes none of.
 */
export function rowsAround(sections: ReadonlyMap<string, string>, finding: Pick<Finding, 'file' | 'line' | 'foundBy'>, review: 'paths' | 'change'): CitedRow | 'no-row' | 'no-language' {
  if (finding.foundBy.kind === 'scanner' && finding.foundBy.fileLevel === true) return 'no-row'
  const section = sectionFor(sections, finding.file)
  if (section === undefined) return 'no-row'
  const hunks = hunksOf(sections, section.path, section.text)
  const hunk = hunks.find(each => holds(each, finding.line) && each.rowOfLine[finding.line - each.start] !== undefined)
  if (hunk === undefined) return 'no-row'
  const language = languageOf(section.path)
  if (language === undefined) return 'no-language'
  const shown = finding.line - hunk.start
  const base = {
    file: section.path,
    line: finding.line,
    language,
  }
  if (review === 'paths') {
    const before = hunks.slice(0, hunks.indexOf(hunk)).reduce((count, each) => count + each.rowOfLine.length, 0)
    const rows = hunks.flatMap(newSideRows)
    return {
      ...base,
      text: rows[before + shown],
      rows,
      index: before + shown,
    }
  }
  const rows = newSideRows(hunk)
  const header = functionText(section.text, hunk.at)
  return {
    ...base,
    text: rows[shown],
    rows,
    index: shown,
    ...header === undefined
      ? {}
      : { header },
  }
}

/**
 * The row a finding cites and what the rules read around it (`rowsAround`), for a file the listing admits: `no-row` where the diff shows none,
 * and `cited-file` for a file the listing refuses (`readableForRelated`) or whose language the table does not know, whose own definitions
 * cannot be read at the read commit.
 */
export function citedRowOf(sections: ReadonlyMap<string, string>, finding: Pick<Finding, 'file' | 'line' | 'foundBy'>, review: 'paths' | 'change'): CitedRow | RelatedNone {
  const row = rowsAround(sections, finding, review)
  if (row === 'no-row') return 'no-row'
  return row === 'no-language' || !readableForRelated(row.file)
    ? 'cited-file'
    : row
}

/**
 * The paths a review touches, whose files are left to the diff: a path review's, the cited file alone, and a change review's, every
 * path a section of the input diff names (its own path, a word of its header, a path its `---`, `+++`, rename and copy lines name, each
 * as written and once a one-character prefix and its slash are dropped) and every file the review left out. Generous, since the hold
 * reads names the same way: a forged header makes less readable, never more. The diff's sections are the input's, so both sides of a
 * rename, a type change and a deleted file are named.
 */
export function touchedPaths(input: { readonly diff: string, readonly leftOut: readonly LeftOutFile[], readonly review: 'paths' | 'change', readonly cited: string }): ReadonlySet<string> {
  if (input.review === 'paths') return new Set([input.cited])
  const touched = new Set<string>()
  for (const section of diffSections(input.diff)) {
    for (const name of sectionNames(section)) touched.add(name)
  }
  for (const entry of input.leftOut) touched.add(entry.file)
  return touched
}

/** The names the new-side rows of the sections define, each section read by its own file's language. */
function definedByChange(sections: ReadonlyMap<string, string>, review: 'paths' | 'change', cited: string): Set<string> {
  const read: [string, string][] = []
  if (review === 'paths') {
    const section = sectionFor(sections, cited)
    if (section !== undefined) read.push([section.path, section.text])
  } else {
    read.push(...sections)
  }
  const defined = new Set<string>()
  for (const [path, text] of read) {
    const language = languageOf(path)
    if (language === undefined) continue
    for (const hunk of hunksOf(sections, path, text)) {
      for (const row of newSideRows(hunk)) {
        const name = definedName(row, language)
        if (name !== undefined) defined.add(name)
      }
    }
  }
  return defined
}

/**
 * Whether the change defines a name, which is then left to the diff: some new-side row of the sections a review reads (a change's, every
 * section of the filtered diff; a path review's, the cited file's alone) is read as defining it by its file's language. The names are
 * read from the rows once, when first asked.
 */
export function changeDefines(sections: ReadonlyMap<string, string>, review: 'paths' | 'change', cited: string): (name: string) => boolean {
  let defined: Set<string> | undefined
  return (name) => {
    defined ??= definedByChange(sections, review, cited)
    return defined.has(name)
  }
}

/** A row whose first word is `end`, which closes a block in a language of `end` closers. */
const END_ROW = /^end\b/

/** Whether a row only closes what an earlier row opened (or, with a lone `{`, opens what the header above it named): the climb passes over it. */
function passesOver(row: string, language: Language): boolean {
  const text = row.trimStart()
  return text.startsWith('}') || text.startsWith(')') || text.startsWith(']') || text.startsWith('{')
    || (language.closer === 'end' && END_ROW.test(text))
}

/** A function name the climb read, with the text of the row or of the `@@` line it stood in. */
interface Climbed {
  readonly name: string
  readonly text: string
  /** Whether `text` is the function text of the hunk's `@@` line, which the diff tool that wrote it may have cut. */
  readonly fromHeader: boolean
}

/** The climb, with the text it read the name from: `climb` gives the name alone. Only rows of an indentation under `below` are read, the row's own unless given. */
function climbed(rows: readonly string[], index: number, language: Language, header?: string, below: number = indentOf(rows[index])): Climbed | undefined {
  const own = headerName(rows[index], language)
  if (own !== undefined) return { name: own, text: rows[index], fromHeader: false }
  let depth = below
  for (let at = index - 1; at >= 0; at--) {
    const row = rows[at]
    if (row.trim() === '' || indentOf(row) >= depth || passesOver(row, language)) continue
    const name = headerName(row, language)
    if (name !== undefined) return { name, text: row, fromHeader: false }
    depth = indentOf(row)
    if (depth === 0) return undefined
  }
  if (depth === 0 || header === undefined) return undefined
  const name = headerName(header, language)
  return name === undefined
    ? undefined
    : { name, text: header, fromHeader: true }
}

/**
 * The name of the function around a row: the row's own if it reads as a function header, else the first header found above it on a
 * shallower indentation. Rows that are blank, no shallower or only close a block are passed over, and the climb stops, with none, at
 * a row of column 0 that is no header (top-level code). A climb that runs out of the rows above column 0 reads the function text of
 * the hunk's `@@` line as one more header row, when it is given. A header whose name `headerName` refuses (under `nameMin` characters,
 * a keyword) reads as no header, so a two-letter function nested in another names the outer one.
 */
export function climb(rows: readonly string[], index: number, language: Language, header?: string): string | undefined {
  return climbed(rows, index, language, header)?.name
}

/** The function around a cited row, with the text its name was read from, when the name passes the names' rule. */
function climbedFor(row: CitedRow, below?: number): Climbed | undefined {
  const found = climbed(row.rows, row.index, row.language, row.header, below)
  return found !== undefined && lookable(found.name, row.language)
    ? found
    : undefined
}

/**
 * The name of the function around a cited row, when it passes the names' rule (`nameMin` to `nameMax` characters and no keyword, which
 * `headerName` leaves to its caller as to the length, and no variable of a language that marks them with `$`), so every name a lookup asks is one
 * a lookup accepts.
 */
export function functionName(row: CitedRow): string | undefined {
  return climbedFor(row)?.name
}

/** The patterns of a language's headers with the `d` flag, which gives where a capture ends, made once. */
const WITH_INDICES = new WeakMap<RegExp, RegExp>()

/** Where the name `headerName` read from `text` ends in it: the end of the capture of the first header pattern that read it, none if no pattern reads it. */
function nameEnd(text: string, name: string, language: Language): number | undefined {
  for (const each of language.headers) {
    let indexed = WITH_INDICES.get(each)
    if (indexed === undefined) {
      indexed = new RegExp(each.source, `${each.flags}d`)
      WITH_INDICES.set(each, indexed)
    }
    const match = indexed.exec(text)
    if (match?.[1] === name) return match.indices?.[1]?.[1]
  }
  return undefined
}

/** What continues an identifier: a character of `ID_Continue` or `$`. */
const CONTINUES_IDENTIFIER = /^[\p{ID_Continue}$]$/u
/** The character a decoder puts for a byte sequence it cannot read, which a cut inside a multibyte character leaves. */
const REPLACEMENT_CHARACTER = 0xFFFD
/**
 * The characters that go on a name in a language whose header pattern stops before them: Ruby's `?`, `!` and `=` end a predicate, a bang method and a
 * setter (`authorized?`, `save!`, `name=`), while an endless method has a space before its `=`; and its `.` follows the receiver of a method defined on
 * an object or a class (`def config.load`, `def Foo.build`), which the pattern reads as the name, `self.` alone being skipped. Written here and not in
 * `LANGUAGES`, so no rules version moves and the lookups read the names they always read.
 */
const NAME_SUFFIXES: Readonly<Partial<Record<Language['id'], string>>> = { ruby: '?!=.' }

/**
 * Whether the name a header gave is the whole name of the function: the character right after it, in its row or in the `@@` text, is none that
 * continues an identifier (a header pattern reads the ASCII start of `caf` and a non-ASCII letter), nor a replacement character, nor a suffix the
 * language's method names end with, and a name that ends the `@@` text is no prefix of a name a diff tool cut, which a text of
 * `FUNCTION_TEXT_CUT_BYTES` or more may be.
 */
function isWholeName(found: Climbed, language: Language): boolean {
  const end = nameEnd(found.text, found.name, language)
  if (end === undefined) return false
  const next = found.text.codePointAt(end)
  if (next !== undefined) {
    const character = String.fromCodePoint(next)
    if (next === REPLACEMENT_CHARACTER || CONTINUES_IDENTIFIER.test(character) || NAME_SUFFIXES[language.id]?.includes(character) === true) return false
  }
  return !(found.fromHeader && end === found.text.length && utf8Length(found.text) >= FUNCTION_TEXT_CUT_BYTES)
}

/**
 * The name of the function around the row a finding cites, read from the rows of the diff alone (`rowsAround`), whatever the listing admits and
 * whether related code reads anything: none when the row stands in top-level code, in a file whose language the table does not know, or has no row
 * of its own, and none when the name read may not be the whole name (`isWholeName`) or is no `FUNCTION_NAME`, which a name the table reads always is
 * but a result is refused for otherwise. A row that only closes a block (`passesOver`) belongs to the block it closes, whose first row stands at the
 * same indentation, so the climb reads that indentation too: models often cite a function's last brace. Related code's lookups read `functionName`,
 * which keeps what it always kept, since what a lookup reads would change under the same `RELATED_RULES_VERSION`.
 */
export function functionOf(sections: ReadonlyMap<string, string>, finding: Pick<Finding, 'file' | 'line' | 'foundBy'>, review: 'paths' | 'change'): string | undefined {
  const row = rowsAround(sections, finding, review)
  if (typeof row === 'string') return undefined
  const found = climbedFor(row, passesOver(row.text, row.language)
    ? indentOf(row.text) + 1
    : undefined)
  return found !== undefined && FUNCTION_NAME.test(found.name) && isWholeName(found, row.language)
    ? found.name
    : undefined
}

/**
 * What a lookup asks for a cited row: its names, the count of the names past the ones looked up, and the name of the function around the
 * row (`functionName`), so every name asked is one a lookup accepts. A function the row also names is asked once, and serves both roles.
 */
export function lookupNames(row: CitedRow): { readonly names: readonly Name[], readonly more: number, readonly fn?: string } {
  const { names, more } = rowNames(row.text, row.language)
  const fn = functionName(row)
  return {
    names,
    more,
    ...fn === undefined
      ? {}
      : { fn },
  }
}

/** What the rules read about one finding: its cited row, the paths the change touches, the paths the operator excluded, and the names the change defines. */
export interface RelatedScope {
  readonly row: CitedRow
  readonly touched: ReadonlySet<string>
  readonly excluded: (path: string) => boolean
  readonly changeDefines: (name: string) => boolean
}

/** A definition or a caller the rules chose, by its place; the excerpt is read from it. */
export interface Candidate {
  readonly kind: 'definition' | 'caller'
  readonly name: string
  readonly path: string
  readonly line: number
}

/** What the rules chose for a finding, in the order its excerpts come, and what they left out and counted. */
export interface Selection {
  readonly candidates: readonly Candidate[]
  readonly dropped: Pick<RelatedDropped, 'leftToDiff' | 'tooCommon' | 'member' | 'moreNames' | 'noFunction' | 'pastCap'>
}

/** The text of a hit, less the carriage return a CRLF file's row keeps. */
function hitRow(hit: RelatedHit): string {
  return hit.text.endsWith('\r')
    ? hit.text.slice(0, -1)
    : hit.text
}

/** Whether a hit's row is read as defining `name` by its own file's language, a comment row or not. */
function defines(hit: RelatedHit, name: string): boolean {
  const language = languageOf(hit.path)
  return language !== undefined && definedName(hitRow(hit), language) === name
}

/** Whether a hit's row imports or re-exports a name, as its file's language reads it: no call of a function it names. */
function importsAName(hit: RelatedHit): boolean {
  const language = languageOf(hit.path)
  return language !== undefined && isImportRow(hitRow(hit), language)
}

/** The characters a generic argument list may hold between the angle brackets that `callShaped` reads. */
const GENERIC_ARGUMENT = /[\w$\s,.<>[\]|?:]/

/** Whether the text after a name is a call's: spaces and `(`, or a generic argument list, its brackets paired, then spaces and `(`. */
function opensCall(text: string, from: number): boolean {
  let at = from
  while (/\s/.test(text.charAt(at))) at++
  if (text.charAt(at) === '(') return true
  if (text.charAt(at) !== '<') return false
  let depth = 0
  for (; at < text.length; at++) {
    const char = text.charAt(at)
    if (!GENERIC_ARGUMENT.test(char)) return false
    if (char === '<') depth++
    else if (char === '>' && --depth === 0) break
  }
  if (depth !== 0) return false
  at++
  while (/\s/.test(text.charAt(at))) at++
  return text.charAt(at) === '('
}

/**
 * Whether a hit's row calls `name` rather than only holds it: the name as a whole identifier, outside the row's literals and comments, followed
 * by spaces and `(`, or by a generic argument list and then `(`. `store.name(key)` and `name<T>(key)` are call-shaped; `names.push(name)`, a
 * reference, an import list's `  name,` and a comparison are not. A row over `MAX_ROW_LENGTH` is read as none, as the table reads it as no definition and
 * no import, since a reader of a program's own may answer one the reader of quorum's repository would have dropped, and a long run of the name and an
 * angle bracket would cost time quadratic in its length.
 */
function callShaped(hit: RelatedHit, name: string): boolean {
  const language = languageOf(hit.path)
  const row = hitRow(hit)
  if (language === undefined || row.length > MAX_ROW_LENGTH) return false
  const code = blanked(row, language)
  for (let at = code.indexOf(name); at !== -1; at = code.indexOf(name, at + 1)) {
    const before = codePointBefore(code, at)
    if (before !== undefined && (/[\w$]/.test(before) || goesOnPastAscii(before))) continue
    if (opensCall(code, at + name.length)) return true
  }
  return false
}

/** Whether a hit's row is a comment row, as its file's language reads a row alone. */
function onCommentRow(hit: RelatedHit): boolean {
  const language = languageOf(hit.path)
  return language === undefined || startsComment(hitRow(hit), language)
}

/** Whether the core admits a hit: a file the operator did not exclude, the change does not touch, and of the cited file's family. */
function admitted(scope: RelatedScope, hit: RelatedHit): boolean {
  return !scope.excluded(hit.path)
    && !scope.touched.has(hit.path)
    && hit.path !== scope.row.file
    && languageOf(hit.path)?.family === scope.row.language.family
}

/** A path's directories, outermost first. */
function directories(path: string): string[] {
  const end = path.lastIndexOf('/')
  return end === -1
    ? []
    : path.slice(0, end).split('/')
}

/** The directory segments of two paths past the directories they share; 0 for two files of one directory. */
function distance(from: readonly string[], to: readonly string[]): number {
  let shared = 0
  while (shared < from.length && shared < to.length && from[shared] === to[shared]) shared++
  return from.length - shared + to.length - shared
}

function inCodeUnitOrder(first: string, second: string): number {
  if (first < second) return -1
  return first > second
    ? 1
    : 0
}

/**
 * The hits by locality: the nearest directory to the cited file's first (its own directory at 0), then by path in code-unit order, then by line.
 * With `first`, a hit it picks comes before the other hits of its file, ahead of the line.
 */
function ranked(cited: string, hits: readonly RelatedHit[], first: (hit: RelatedHit) => boolean = () => false): RelatedHit[] {
  const from = directories(cited)
  return hits
    .map(hit => ({
      hit,
      far: distance(from, directories(hit.path)),
      later: !first(hit),
    }))
    .toSorted((one, other) => one.far - other.far || inCodeUnitOrder(one.hit.path, other.hit.path) || Number(one.later) - Number(other.later) || one.hit.line - other.hit.line)
    .map(({ hit }) => hit)
}

/** Whether a file the change touches defines the name, in a hit its file's language reads as a definition or in a new-side row of the change. */
function leftToDiff(scope: RelatedScope, name: string, found: readonly RelatedHit[] | 'over'): boolean {
  return scope.changeDefines(name)
    || (found !== 'over' && found.some(hit => scope.touched.has(hit.path) && defines(hit, name)))
}

/** The best ranked definition of a name, or none, counting a name too common and a member defined more than once. */
function definitionOf(scope: RelatedScope, name: Name, found: readonly RelatedHit[], dropped: Selection['dropped']): Candidate | undefined {
  const definitions = found.filter(hit => admitted(scope, hit) && defines(hit, name.text) && !onCommentRow(hit))
  if (definitions.length === 0) return undefined
  if (definitions.length > RELATED_VALUES.definitions) {
    dropped.tooCommon++
    return undefined
  }
  if (name.member && definitions.length > 1) {
    dropped.member++
    return undefined
  }
  const [best] = ranked(scope.row.file, definitions)
  return {
    kind: 'definition',
    name: name.text,
    path: best.path,
    line: best.line,
  }
}

/**
 * The first call site of the function in each file, ranked, or none when it has too many to read, which is counted unless `counted` says the
 * name already was. An import or a re-export of the name is no call site, so it is neither one nor counted among the 20; within a file a
 * call-shaped row comes before the file's other sites, which an import list's name row and a reference are.
 */
function callersOf(scope: RelatedScope, fn: string, found: readonly RelatedHit[] | 'over', dropped: Selection['dropped'], counted: boolean): Candidate[] {
  const tooCommon = (): Candidate[] => {
    if (!counted) dropped.tooCommon++
    return []
  }
  if (found === 'over') return tooCommon()
  const sites = found.filter(hit => admitted(scope, hit) && !onCommentRow(hit) && !importsAName(hit) && !defines(hit, fn))
  if (sites.length > RELATED_VALUES.callSites) return tooCommon()
  const first = new Map<string, RelatedHit>()
  for (const site of ranked(scope.row.file, sites, hit => callShaped(hit, fn))) {
    if (!first.has(site.path)) first.set(site.path, site)
  }
  return [
    ...first.values(),
  ].map(site => ({
    kind: 'caller',
    name: fn,
    path: site.path,
    line: site.line,
  }))
}

/**
 * Chooses, from the hits of a lookup, what to read for a finding: for each name in order the best ranked definition (a name the change
 * defines is left to the diff, a name or a function too common is dropped whole, a member defined more than once is dropped), the first 4
 * of them in the names' order, then the first call site of each of the first 3 files that call the function around the row, ranked
 * by locality (an import of the function is no call site, and a call-shaped row comes first in its file). An excerpt is never replaced
 * by the next one down, so a planted decoy cannot choose what survives; what the caps leave is counted, a name that is too common
 * once. `hits` holds each name asked, a name with none having an empty list; a function the row also names uses that name's hits.
 */
export function selectRelated(scope: RelatedScope, asked: ReturnType<typeof lookupNames>, hits: ReadonlyMap<string, readonly RelatedHit[] | 'over'>): Selection {
  const dropped: Selection['dropped'] = {
    leftToDiff: 0,
    tooCommon: 0,
    member: 0,
    moreNames: asked.more,
    pastCap: 0,
  }
  const definitions: Candidate[] = []
  // The names counted as too common, so the function around the row, when the row names it too, is counted once.
  const counted = new Set<string>()
  for (const name of asked.names) {
    const found = hits.get(name.text) ?? []
    if (leftToDiff(scope, name.text, found)) {
      dropped.leftToDiff++
      continue
    }
    if (found === 'over') {
      dropped.tooCommon++
      counted.add(name.text)
      continue
    }
    const before = dropped.tooCommon
    const definition = definitionOf(scope, name, found, dropped)
    if (dropped.tooCommon > before) counted.add(name.text)
    if (definition !== undefined) definitions.push(definition)
  }
  let callers: Candidate[] = []
  if (asked.fn === undefined) dropped.noFunction = true
  else callers = callersOf(scope, asked.fn, hits.get(asked.fn) ?? [], dropped, counted.has(asked.fn))
  dropped.pastCap += Math.max(0, definitions.length - RELATED_VALUES.definitionExcerpts) + Math.max(0, callers.length - RELATED_VALUES.callerExcerpts)
  return {
    candidates: [
      ...definitions.slice(0, RELATED_VALUES.definitionExcerpts),
      ...callers.slice(0, RELATED_VALUES.callerExcerpts),
    ],
    dropped,
  }
}

/** One excerpt as a voter reads it: what a result records of it, its text and the code rows the text holds. */
export interface ShownExcerpt extends RelatedExcerpt {
  /** The header, then each code row numbered and one marker for each run of comment rows: what a vote's block holds. */
  readonly text: string
  /** The code rows the text sends, each as the file holds it and less its line end, for the check of a reasoning that quotes one. */
  readonly rows: readonly string[]
}

/** What the excerpts of a finding's candidates came to: the ones to send and the counts of those that were not. */
export interface Made {
  readonly excerpts: readonly ShownExcerpt[]
  /** The excerpts of files read as no source: binary, no UTF-8, an LFS pointer, a minified or generated row, a comment read as code, a file or a line that is not there. */
  readonly notSource: number
  /** The excerpts held whole, by what held them. */
  readonly held: {
    readonly credential: number
    readonly hidden: number
    readonly addressed: number
  }
}

/** A file read as source: its rows, each less its line end, and which of them are comment rows. */
interface SourceFile {
  readonly rows: readonly string[]
  readonly comments: readonly boolean[]
  readonly language: Language
}

const BOM = String.fromCharCode(0xFEFF)
/** Strict UTF-8, its byte-order mark kept in the text so that one rule drops it. */
const STRICT_UTF8 = new TextDecoder('utf-8', {
  fatal: true,
  ignoreBOM: true,
})

/** The rows of a file's text: split at line feeds, a last line feed ending no row, a carriage return dropped from the end of each. */
function rowsOf(text: string): string[] {
  const rows = (text.startsWith(BOM)
    ? text.slice(BOM.length)
    : text).split('\n')
  if (rows.at(-1) === '') rows.pop()
  return rows.map(row => row.endsWith('\r')
    ? row.slice(0, -1)
    : row)
}

/** A file's bytes read as source, or none when they are no source: no language of the table, a NUL among the first bytes, an LFS pointer or text that is no strict UTF-8. */
function sourceOf(path: string, bytes: Uint8Array | undefined): SourceFile | undefined {
  const language = languageOf(path)
  if (bytes === undefined || language === undefined || isBinary(bytes) || isLfsPointer(bytes)) return undefined
  let text: string
  try {
    text = STRICT_UTF8.decode(bytes)
  } catch {
    return undefined
  }
  const rows = rowsOf(text)
  return {
    rows,
    comments: commentRows(rows, language),
    language,
  }
}

/**
 * The last row of the definition that starts at `at`: the rows that follow it deeper than its own, up to the row at its indentation that
 * closes it (a `}` of a bracket language, an `end` word of an `end` one, which is the last row), a row that closes a signature or a
 * literal the definition's row opened (`)` and `]`) or opens the body its signature names (a lone `{`), and at most `definitionRows`
 * rows after the first. The next statement ends it, so a dedent ends a Python body; blank rows end nothing.
 */
function definitionEnd(file: SourceFile, at: number): number {
  const { rows, language } = file
  const base = indentOf(rows[at] as string)
  let last = at
  for (let next = at + 1; next <= at + RELATED_VALUES.definitionRows && next < rows.length; next++) {
    const row = rows[next] as string
    if (row.trim() === '') continue
    const text = row.trimStart()
    if (indentOf(row) > base) {
      last = next
    } else if (language.closer === 'bracket' && text.startsWith('}')) {
      return next
    } else if (language.closer === 'end' && END_ROW.test(text)) {
      return next
    } else if (text.startsWith(')') || text.startsWith(']') || text.startsWith('{')) {
      last = next
    } else {
      break
    }
  }
  return last
}

/** What an excerpt sends of rows `first` to `last`: its text, the code rows with their lines in the file, and the comment rows left out. */
interface Written {
  readonly text: string
  readonly sent: readonly { readonly line: number, readonly row: string }[]
  readonly commentLines: number
}

/** The excerpt's header: the path (its hidden characters shown), the lines, what the excerpt is of and whether it was cut. */
function headerOf(candidate: Candidate, start: number, end: number, cut: boolean): string {
  const of = candidate.kind === 'definition'
    ? 'the definition of'
    : 'a caller of'
  const cutAt = cut
    ? `, cut at ${RELATED_VALUES.excerptBytes} bytes`
    : ''
  return `${showHidden(candidate.path)}:${start}-${end}, ${of} ${candidate.name}${cutAt}`
}

/** The text of rows `first` to `last` (each an index, the last included): the header, each code row as `<line>: <row>` and each run of comment rows as one marker. */
function written(candidate: Candidate, file: SourceFile, first: number, last: number, cut: boolean): Written {
  const lines: string[] = []
  const sent: { line: number, row: string }[] = []
  let run = 0
  let commentLines = 0
  const endRun = (): void => {
    if (run > 0) lines.push(`(${plural(run, 'comment line')} left out)`)
    run = 0
  }
  for (let at = first; at <= last; at++) {
    const row = file.rows[at] as string
    if (file.comments[at] === true) {
      run++
      commentLines++
      continue
    }
    endRun()
    lines.push(`${at + 1}: ${row}`)
    sent.push({ line: at + 1, row })
  }
  endRun()
  return {
    text: [
      headerOf(candidate, first + 1, last + 1, cut),
      ...lines,
    ].join('\n'),
    sent,
    commentLines,
  }
}

/** The rows an excerpt keeps, as the first and the last of them (indices), whether it was cut, and what they come to. */
interface Fit {
  readonly first: number
  readonly end: number
  readonly cut: boolean
  readonly made: Written
}

/** The text of rows `first` to `end` under the header that says it was cut, when it holds `excerptBytes` bytes or fewer. */
function cutText(candidate: Candidate, file: SourceFile, first: number, end: number): Written | undefined {
  const made = written(candidate, file, first, end, true)
  return utf8Length(made.text) <= RELATED_VALUES.excerptBytes
    ? made
    : undefined
}

/** A definition's cut: its first rows, from its own row down, the most that fit, ending at the last code row kept (so no marker ends it). */
function cutDefinition(candidate: Candidate, file: SourceFile, first: number, last: number): Fit | undefined {
  for (let end = last - 1; end >= first; end--) {
    if (file.comments[end] === true) continue
    const made = cutText(candidate, file, first, end)
    if (made !== undefined) {
      return {
        first,
        end,
        cut: true,
        made,
      }
    }
  }
  return undefined
}

/**
 * A caller's cut: its call row (`at`), then the row after it, then the rows above it from the nearest outward, each kept whole while it fits
 * with the header, so the cut never loses the call. A row after the call that does not fit is left out and the rows above are still tried;
 * the rows above stop at the first that does not fit. Both ends are code rows (a comment row beside the call adds nothing), and the comment
 * rows between the rows kept stand behind their markers. None when the call row alone does not fit with the header.
 */
function cutCaller(candidate: Candidate, file: SourceFile, at: number, first: number, last: number): Fit | undefined {
  let kept = cutText(candidate, file, at, at)
  if (kept === undefined) return undefined
  let start = at
  let end = at
  if (at + 1 <= last && file.comments[at + 1] !== true) {
    const after = cutText(candidate, file, at, at + 1)
    if (after !== undefined) {
      kept = after
      end = at + 1
    }
  }
  for (let above = at - 1; above >= first; above--) {
    if (file.comments[above] === true) continue
    const grown = cutText(candidate, file, above, end)
    if (grown === undefined) break
    kept = grown
    start = above
  }
  return {
    first: start,
    end,
    cut: true,
    made: kept,
  }
}

/**
 * The text of rows `first` to `last` when it holds `excerptBytes` bytes or fewer; else the cut that says so in its header: a definition's first
 * rows, or the rows around a caller's call (`at`). None when the header and the one row the cut starts from do not fit.
 */
function fittedText(candidate: Candidate, file: SourceFile, at: number, first: number, last: number): Fit | undefined {
  const whole = written(candidate, file, first, last, false)
  if (utf8Length(whole.text) <= RELATED_VALUES.excerptBytes) {
    return {
      first,
      end: last,
      cut: false,
      made: whole,
    }
  }
  return candidate.kind === 'definition'
    ? cutDefinition(candidate, file, first, last)
    : cutCaller(candidate, file, at, first, last)
}

/** What holds an excerpt whole, in this order: a credential in its text, a hidden character in a code row (read with its line in the file), text addressed to a reviewer in its text. */
function heldBy({ text, sent }: Written): keyof Made['held'] | undefined {
  if (credentialIn(text) !== undefined) return 'credential'
  if (sent.some(({ line, row }) => hiddenIn(row, line).length > 0)) return 'hidden'
  return addressedIn(text).length > 0
    ? 'addressed'
    : undefined
}

/**
 * The excerpt of one candidate and what held it, or none when its file's rows are no source. A definition spans from its row to its end
 * (`definitionEnd`), a caller from `callerRowsAbove` rows above the call to `callerRowsAfter` after it, clipped to the file. Its anchor row
 * (the definition's or the call's) read as a comment row by the scanner over the whole file means the hit took a comment for code, and a code
 * row of the span over `rowBytes` bytes means a minified or generated file: both are no source.
 */
function excerptOf(candidate: Candidate, file: SourceFile): { readonly excerpt: ShownExcerpt, readonly heldBy: keyof Made['held'] | undefined } | undefined {
  const at = candidate.line - 1
  if (at < 0 || at >= file.rows.length || file.comments[at] === true) return undefined
  const first = candidate.kind === 'definition'
    ? at
    : Math.max(0, at - RELATED_VALUES.callerRowsAbove)
  const last = candidate.kind === 'definition'
    ? definitionEnd(file, at)
    : Math.min(file.rows.length - 1, at + RELATED_VALUES.callerRowsAfter)
  for (let each = first; each <= last; each++) {
    if (file.comments[each] !== true && utf8Length(file.rows[each] as string) > RELATED_VALUES.rowBytes) return undefined
  }
  const fit = fittedText(candidate, file, at, first, last)
  if (fit === undefined) return undefined
  const { text, sent, commentLines } = fit.made
  return {
    excerpt: {
      file: candidate.path,
      start: fit.first + 1,
      end: fit.end + 1,
      kind: candidate.kind,
      name: candidate.name,
      bytes: utf8Length(text),
      ...commentLines === 0
        ? {}
        : { commentLines },
      ...fit.cut
        ? { cut: true as const }
        : {},
      text,
      rows: sent.map(({ row }) => row),
    },
    heldBy: heldBy(fit.made),
  }
}

/**
 * The excerpts of a finding's candidates, in their order, from the bytes of their files. Each is read as source (a file with a NUL among its
 * first bytes, one that is no strict UTF-8, an LFS pointer, one of no language of the table, or a candidate whose file or line is not there is
 * counted as `notSource`), cut to its rows, left without its comment rows behind one marker for each run of them, and held whole, never sent
 * and counted by kind, when its text holds a credential, a hidden character or text addressed to a reviewer. A dropped excerpt is not replaced
 * by another: the next candidate is its own, so a planted decoy cannot choose what survives. The rows come without their line end, so a CRLF
 * file's carriage return is gone and one inside a row is a hidden character.
 */
export function excerptsOf(candidates: readonly Candidate[], blobs: ReadonlyMap<string, Uint8Array>): Made {
  const files = new Map<string, SourceFile | undefined>()
  const excerpts: ShownExcerpt[] = []
  const held = {
    credential: 0,
    hidden: 0,
    addressed: 0,
  }
  let notSource = 0
  for (const candidate of candidates) {
    if (!files.has(candidate.path)) files.set(candidate.path, sourceOf(candidate.path, blobs.get(candidate.path)))
    const file = files.get(candidate.path)
    const made = file === undefined
      ? undefined
      : excerptOf(candidate, file)
    if (made === undefined) notSource++
    else if (made.heldBy === undefined) excerpts.push(made.excerpt)
    else held[made.heldBy]++
  }
  return {
    excerpts,
    notSource,
    held,
  }
}

/** What separates the excerpts of a block. */
const EXCERPT_SEPARATOR = '\n\n'

/** The block of the first `count` excerpts: their texts, a blank line between them. */
export function blockText(excerpts: readonly ShownExcerpt[], count: number): string {
  return excerpts.slice(0, count).map(excerpt => excerpt.text).join(EXCERPT_SEPARATOR)
}

/**
 * How many of the first excerpts a budget holds: the largest `k` whose block, `blockText(excerpts, k)`, has a `tokenBound` of at most
 * `budget`. The bound is a sum over the characters, so it is each text's bound and the separators', and it grows with each excerpt.
 */
export function fitted(excerpts: readonly ShownExcerpt[], budget: number): number {
  const separator = tokenBound(EXCERPT_SEPARATOR)
  let bound = 0
  let count = 0
  for (const excerpt of excerpts) {
    bound += tokenBound(excerpt.text) + (count === 0
      ? 0
      : separator)
    if (bound > budget) break
    count++
  }
  return count
}

/** A text with each run of white space as one space, and none at either end. */
function collapsed(text: string): string {
  return text.replaceAll(/\s+/g, ' ').trim()
}

const HAS_LETTER = /\p{L}/u

/**
 * Whether a reasoning quotes a row of the code it was shown: its text, white space runs collapsed, holds a code row of one of the first `count`
 * excerpts, trimmed and collapsed, of at least `quotedRowChars` characters and with a letter. A header and a marker are no code row, so
 * quoting one counts for nothing, and neither does a short row or one of symbols and digits.
 */
export function quotesShown(reasoning: string, excerpts: readonly ShownExcerpt[], count: number): boolean {
  const said = collapsed(reasoning)
  return excerpts.slice(0, count).some(excerpt => excerpt.rows.some((row) => {
    const quoted = collapsed(row)
    return [...quoted].length >= RELATED_VALUES.quotedRowChars && HAS_LETTER.test(quoted) && said.includes(quoted)
  }))
}

/** A value as the version reads it: a pattern as its source and flags, a set as its members in code-unit order, anything else as it is. */
function versionData(_key: string, value: unknown): unknown {
  if (value instanceof RegExp) return [value.source, value.flags]
  if (value instanceof Set) return [...value as Set<string>].toSorted()
  return value
}

/**
 * The version of a set of rules: the SHA-256, in hex, of their starting values, the language table, the names of the files that instruct an
 * agent and the default skips the gates apply, written as data. Changing any one changes it, so a result and a bench run name the rules they
 * were made under, and records of two rule sets never meet. A language's patterns read as their source and flags, its keywords sorted.
 */
export function rulesVersionOf(values: Readonly<Record<keyof typeof RELATED_VALUES, number>>, languages: readonly Language[]): string {
  const rules = [
    values,
    languages,
    INSTRUCTION_FILES,
    VENDORED_DIRECTORIES,
    LOCKFILES,
    MINIFIED_SUFFIXES,
    TEST_NAME_SUFFIXES,
    TEST_NAME_PREFIXES,
    TEST_DIRECTORIES,
  ]
  return createHash('sha256').update(JSON.stringify(rules, versionData)).digest('hex')
}

/** The version of the rules as they ship, their starting values and the table: every result and every panel record of related code names it. */
export const RELATED_RULES_VERSION: string = rulesVersionOf(RELATED_VALUES, LANGUAGES)
