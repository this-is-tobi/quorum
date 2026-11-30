import type { Hunk } from './diff.ts'
import type { Language } from './languages.ts'
import type { Finding, LeftOutFile, RelatedDropped, RelatedHit, RelatedNone, ReviewSource } from './types.ts'
import { diffSections, holds, hunksOf, sectionFor } from './diff.ts'
import { sectionNames } from './flags.ts'
import { blanked, definedName, headerName, indentOf, isImportRow, languageOf, MAX_ROW_LENGTH, MIN_NAME_LENGTH, startsComment } from './languages.ts'
import { nameRule } from './skips.ts'

/**
 * Related code: the excerpts of the repository's code outside the diff that code picks from a finding's
 * cited row, for the votes of the lenses that ask. This module holds the rules' starting values, the gates
 * of the files it may read and the rules that select, as pure functions of a path, a source, a diff's rows
 * and the hits of a lookup: the cited row and its names, the function around it, and the definitions and
 * callers chosen from what a lookup found. It reads no file and runs no git; the excerpts the rules make
 * come with the modules that need them.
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
 * The row a finding cites, on the new side of the hunk of its file's section that shows its line, with the rows the climb reads: a
 * path review's, every new-side row of the file's section (each added), and a change review's, the cited hunk's new-side rows and
 * the function text of its `@@` line. Rows come without their marker and, from a CRLF diff, without their carriage return.
 * `no-row` for a scanner's file-level candidate, a file or line the diff does not show, and a line only a deletion shows;
 * `cited-file` for a file the listing refuses (`readableForRelated`), whose own definitions cannot be read at the read commit.
 */
export function citedRowOf(sections: ReadonlyMap<string, string>, finding: Pick<Finding, 'file' | 'line' | 'foundBy'>, review: 'paths' | 'change'): CitedRow | RelatedNone {
  if (finding.foundBy.kind === 'scanner' && finding.foundBy.fileLevel === true) return 'no-row'
  const section = sectionFor(sections, finding.file)
  if (section === undefined) return 'no-row'
  const hunks = hunksOf(sections, section.path, section.text)
  const hunk = hunks.find(each => holds(each, finding.line) && each.rowOfLine[finding.line - each.start] !== undefined)
  if (hunk === undefined) return 'no-row'
  const language = languageOf(section.path)
  if (language === undefined || !readableForRelated(section.path)) return 'cited-file'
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

/** Whether a row only closes what an earlier row opened (or, with a lone `{`, opens what the header above it named): the climb passes over it. */
function passesOver(row: string, language: Language): boolean {
  const text = row.trimStart()
  return text.startsWith('}') || text.startsWith(')') || text.startsWith(']') || text.startsWith('{')
    || (language.closer === 'end' && /^end\b/.test(text))
}

/**
 * The name of the function around a row: the row's own if it reads as a function header, else the first header found above it on a
 * shallower indentation. Rows that are blank, no shallower or only close a block are passed over, and the climb stops, with none, at
 * a row of column 0 that is no header (top-level code). A climb that runs out of the rows above column 0 reads the function text of
 * the hunk's `@@` line as one more header row, when it is given. A header whose name `headerName` refuses (under `nameMin` characters,
 * a keyword) reads as no header, so a two-letter function nested in another names the outer one.
 */
export function climb(rows: readonly string[], index: number, language: Language, header?: string): string | undefined {
  const own = headerName(rows[index], language)
  if (own !== undefined) return own
  let depth = indentOf(rows[index])
  for (let at = index - 1; at >= 0; at--) {
    const row = rows[at]
    if (row.trim() === '' || indentOf(row) >= depth || passesOver(row, language)) continue
    const name = headerName(row, language)
    if (name !== undefined) return name
    depth = indentOf(row)
    if (depth === 0) return undefined
  }
  return depth > 0 && header !== undefined
    ? headerName(header, language)
    : undefined
}

/**
 * What a lookup asks for a cited row: its names, the count of the names past the ones looked up, and the name of the function around the
 * row when it passes the names' rule (`nameMin` to `nameMax` characters and no keyword, which `headerName` leaves to its caller as to the
 * length), so every name asked is one a lookup accepts. A function the row also names is asked once, and serves both roles.
 */
export function lookupNames(row: CitedRow): { readonly names: readonly Name[], readonly more: number, readonly fn?: string } {
  const { names, more } = rowNames(row.text, row.language)
  const found = climb(row.rows, row.index, row.language, row.header)
  const fn = found !== undefined && lookable(found, row.language)
    ? found
    : undefined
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
 * reference, an import list's `  name,` and a comparison are not.
 */
function callShaped(hit: RelatedHit, name: string): boolean {
  const language = languageOf(hit.path)
  if (language === undefined) return false
  const code = blanked(hitRow(hit), language)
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
