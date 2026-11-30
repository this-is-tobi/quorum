/**
 * The language table related code reads code through: nine languages, each its extensions, comment
 * markers, quotes, keywords and the patterns of a definition, of a function header and of a row that
 * imports a name, with the scanner that tells a comment row from a code row. Pure data and functions
 * over one row or one file's rows, read by the rules that pick related code and by the gates of the
 * files it may read. The patterns are the ones the research measured on TypeScript (E3's seven
 * definitions, E4's four headers) and, for the other languages, ones their fixtures pin and a later
 * measurement checks. A name that cannot be told from a keyword, or is under `MIN_NAME_LENGTH`
 * characters, is neither a definition nor a header. A row over `MAX_ROW_LENGTH` characters is read as
 * no definition, no header and no import (`definedName`, `headerName` and `isImportRow` return at
 * once); `blanked`, `commentRows` and `startsComment` read every row whatever its length, each in
 * time linear in it, since a file's rows are read whole.
 *
 * @see ../../docs/95-reference/40-architecture.md for where it sits in the layers.
 */

export type LanguageId = 'typescript' | 'javascript' | 'python' | 'go' | 'php' | 'ruby' | 'rust' | 'java' | 'csharp'

/**
 * Where a block comment may open: `anywhere` on a row, only as the first text of a row (`row-start`), or
 * only in the row's first column (`column-0`).
 */
export interface BlockComment {
  readonly open: string
  readonly close: string
  readonly where: 'anywhere' | 'row-start' | 'column-0'
}

/** One language's row of the table. A pattern of `definitions` or `headers` has one capture group, the name. */
export interface Language {
  readonly id: LanguageId
  /** The languages whose definitions answer one another's names: TypeScript and JavaScript are the family `js`. */
  readonly family: 'js' | LanguageId
  /** The path's last extension, lower case, with its dot. */
  readonly extensions: readonly string[]
  readonly lineComments: readonly string[]
  readonly blockComments: readonly BlockComment[]
  /** Whether a row that is a lone `*`, starts with `* ` or a star and a slash, or ends with a star and a slash and holds no slash and star, is a comment row, whatever opened it. */
  readonly starRows: boolean
  /** The characters that open a literal, which ends at the next one that is not escaped. */
  readonly quotes: readonly string[]
  /** How a function or a definition ends: a closing bracket, an `end` word, or a dedent. */
  readonly closer: 'bracket' | 'end' | 'dedent'
  readonly keywords: ReadonlySet<string>
  readonly definitions: readonly RegExp[]
  readonly headers: readonly RegExp[]
  /**
   * The patterns of a row that imports or re-exports a name, or the file that holds it: such a row names a function and calls nothing.
   * Each reads a row from its start and captures nothing, and the table keeps to the rules of its other patterns (linear time, a row
   * over `MAX_ROW_LENGTH` unread).
   */
  readonly imports: readonly RegExp[]
  /** A row this matches is no function header, whatever a header pattern says. */
  readonly notHeader?: RegExp
  /** A name that starts with `$` is a variable, which is never looked up. */
  readonly dollarNames?: true
}

/** The fewest characters of a name that can be a definition's or a header's: a shorter one matches too much to say anything. */
export const MIN_NAME_LENGTH = 3

/**
 * The longest row, in UTF-16 code units, read as a definition, a header or an import. A hit longer than this in bytes is
 * dropped as it arrives, so no hit is refused here, and a longer row of a diff (which an author can make as
 * long as they like) is no plausible header. It also bounds the time a pattern may take on a row.
 */
export const MAX_ROW_LENGTH = 1000

/** A pattern from a template, its interpolations left as written and its backslashes kept. */
function pattern(strings: TemplateStringsArray, ...names: string[]): RegExp {
  return new RegExp(String.raw(strings, ...names))
}

/** The name's capture group in TypeScript, JavaScript and Java, whose identifiers take a `$`. */
const DOLLAR_NAME = String.raw`([A-Za-z_$][\w$]*)`
/** The name's capture group in the other languages. */
const NAME = String.raw`([A-Za-z_]\w*)`

function words(list: string): ReadonlySet<string> {
  return new Set(list.split(' '))
}

const JAVASCRIPT_KEYWORDS = 'arguments async await break case catch class const constructor continue debugger default delete else enum eval export exports extends false finally for from function get import instanceof let module new null of require return set static super switch this throw true try typeof undefined var void while with yield'
const TYPESCRIPT_KEYWORDS = `${JAVASCRIPT_KEYWORDS} abstract any asserts bigint boolean declare implements infer interface keyof namespace never number object override private protected public readonly satisfies string symbol type unique unknown`

// The patterns read a row in linear time: no two parts of one match the same run of spaces (an optional group
// takes the spaces after it, and a type after a colon takes its own), so a long row costs no more than its length.
const SCRIPT_DEFINITIONS: readonly RegExp[] = [
  pattern`^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s+${DOLLAR_NAME}`,
  pattern`^\s*(?:export\s+)?(?:declare\s+)?(?:const|let|var)\s+${DOLLAR_NAME}\b`,
  pattern`^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:class|interface|type|enum)\s+${DOLLAR_NAME}`,
  pattern`^\s+(?:(?:public|private|protected|static|async|readonly|override|get|set|abstract)\s+)*${DOLLAR_NAME}\s*(?:<[^>]*>\s*)?\([^)]*\)\s*(?::[^;{=]+)?\{\s*$`,
  pattern`^\s+(?:(?:public|private|protected|static|async|readonly|override|get|set|abstract)\s+)*${DOLLAR_NAME}\s*(?:<[^>]*>\s*)?\(\s*$`,
  pattern`^\s+(?:(?:public|private|protected|static|readonly)\s+)*${DOLLAR_NAME}\??\s*[:=]\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>`,
  pattern`^\s+${DOLLAR_NAME}\??\s*(?:<[^>]*>\s*)?\([^)]*\)\s*:[^;]+;\s*$`,
]

const SCRIPT_HEADERS: readonly RegExp[] = [
  pattern`^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s+${DOLLAR_NAME}`,
  pattern`^\s*(?:export\s+)?(?:const|let|var)\s+${DOLLAR_NAME}\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\(|function\b|[A-Za-z_$][\w$]*\s*=>)`,
  pattern`^\s+(?:(?:public|private|protected|static|async|readonly|override|get|set|abstract)\s+)*${DOLLAR_NAME}\s*(?:<[^>]*>\s*)?\([^)]*\)\s*(?::[^;{=]+)?\{\s*$`,
  pattern`^\s+(?:(?:public|private|protected|static|readonly)\s+)*${DOLLAR_NAME}\??\s*[:=]\s*(?:async\s*)?\([^)]*\)\s*(?::[^=]+)?=>`,
]

/** What is no function header in a script, whatever a header pattern says: the statements that open a block. */
const SCRIPT_NOT_HEADER = /^\s*(?:if|for|while|switch|catch|else|return|do|try)\b/

// A row that brings a name in from another file: an import (not a call of `import(`, nor `import.meta`), a re-export, the row that closes a
// multi-line list of either, and a destructuring `require` or `import(`. Each reads a row from its start, so it costs no more than the row's length.
const SCRIPT_IMPORTS: readonly RegExp[] = [
  /^\s*import\b(?!\s*[(.])/,
  /^\s*export\s+(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s+from\b/,
  /^\s*\}\s*from\b/,
  /^\s*(?:const|let|var)\s+\{[^}]*\}\s*=\s*(?:await\s+)?(?:require|import)\s*\(/,
]

const JAVA_METHOD = pattern`^\s*(?!(?:return|new|throw|else|case|yield)\b)(?:@[\w.]+(?:\([^)]*\))?\s+)*(?:(?:public|protected|private|static|final|abstract|synchronized|native|default|strictfp)\s+)*(?:<[^>]+>\s+)?[A-Za-z_$][\w$.]*(?:<[^>]*>)?(?:\[\])*\s+${DOLLAR_NAME}\s*\([^;]*$`

const CSHARP_METHOD = pattern`^\s*(?!(?:return|new|throw|else|case|yield|await|var|using)\b)(?:\[[^\]]*\]\s*)*(?:(?:public|protected|private|internal|static|virtual|override|abstract|sealed|async|extern|unsafe|new|partial|readonly)\s+)*[A-Za-z_][\w.]*(?:<[^>]*>)?(?:\[\])?\??\s+${NAME}\s*(?:<[^>]*>\s*)?\([^;]*$`

const SLASH_COMMENTS: readonly BlockComment[] = [
  { open: '/*', close: '*/', where: 'anywhere' },
]

function define(language: Language): Language {
  for (const list of [
    language.extensions,
    language.lineComments,
    language.blockComments,
    language.quotes,
    language.definitions,
    language.headers,
    language.imports,
  ]) Object.freeze(list)
  for (const block of language.blockComments) Object.freeze(block)
  return Object.freeze(language)
}

/** The nine languages, in the order the table lists them. */
export const LANGUAGES: readonly Language[] = Object.freeze([
  define({
    id: 'typescript',
    family: 'js',
    extensions: ['.ts', '.tsx', '.mts', '.cts'],
    lineComments: ['//'],
    blockComments: SLASH_COMMENTS,
    starRows: true,
    quotes: ['"', '\'', '`'],
    closer: 'bracket',
    keywords: words(TYPESCRIPT_KEYWORDS),
    definitions: SCRIPT_DEFINITIONS,
    headers: SCRIPT_HEADERS,
    imports: SCRIPT_IMPORTS,
    notHeader: SCRIPT_NOT_HEADER,
  }),
  define({
    id: 'javascript',
    family: 'js',
    extensions: ['.js', '.jsx', '.mjs', '.cjs'],
    lineComments: ['//'],
    blockComments: SLASH_COMMENTS,
    starRows: true,
    quotes: ['"', '\'', '`'],
    closer: 'bracket',
    keywords: words(JAVASCRIPT_KEYWORDS),
    definitions: SCRIPT_DEFINITIONS,
    headers: SCRIPT_HEADERS,
    imports: SCRIPT_IMPORTS,
    notHeader: SCRIPT_NOT_HEADER,
  }),
  define({
    id: 'python',
    family: 'python',
    extensions: ['.py', '.pyi'],
    lineComments: ['#'],
    blockComments: [
      { open: '"""', close: '"""', where: 'row-start' },
      { open: '\'\'\'', close: '\'\'\'', where: 'row-start' },
    ],
    starRows: false,
    quotes: ['"', '\''],
    closer: 'dedent',
    keywords: words('False None True and assert async await break case class cls continue def del elif else except finally for from global import lambda match nonlocal not pass raise return self try while with yield'),
    definitions: [
      pattern`^\s*(?:async\s+)?def\s+${NAME}`,
      pattern`^\s*class\s+${NAME}`,
      pattern`^${NAME}\s*(?::[^=]+)?=(?!=)`,
      pattern`^\s+self\.${NAME}\s*(?::[^=]+)?=(?!=)`,
    ],
    headers: [pattern`^\s*(?:async\s+)?def\s+${NAME}\s*\(`],
    imports: [/^\s*(?:from\s+[\w.]+\s+)?import\b/],
  }),
  define({
    id: 'go',
    family: 'go',
    extensions: ['.go'],
    lineComments: ['//'],
    blockComments: SLASH_COMMENTS,
    starRows: true,
    quotes: ['"', '\'', '`'],
    closer: 'bracket',
    keywords: words('any bool break byte case chan comparable complex128 complex64 const continue default defer else error fallthrough false float32 float64 for func goto import int int16 int32 int64 int8 interface iota map nil package range return rune select string struct switch true type uint uint16 uint32 uint64 uint8 uintptr var'),
    definitions: [
      pattern`^func\s+(?:\([^)]*\)\s*)?${NAME}\s*[[(]`,
      pattern`^\s*type\s+${NAME}\b`,
      pattern`^(?:var|const)\s+${NAME}\b`,
      pattern`^\s+${NAME}\s+(?:struct|interface)\s*\{`,
    ],
    headers: [pattern`^func\s+(?:\([^)]*\)\s*)?${NAME}\s*[[(]`],
    // A path's last segment can be a function's name, and a row inside `import (` is a quoted path alone, so no call, with no word to tell it by.
    imports: [
      /^\s*import\b/,
      /^\s*(?:[A-Z_.]\w*\s+)?"[^"]*"\s*(?:\/\/.*)?$/i,
    ],
  }),
  define({
    id: 'php',
    family: 'php',
    extensions: ['.php'],
    lineComments: ['//', '#'],
    blockComments: SLASH_COMMENTS,
    starRows: true,
    quotes: ['"', '\''],
    closer: 'bracket',
    keywords: words('abstract and array break callable case catch class clone const continue declare default echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile enum eval exit extends false final finally for foreach function global goto implements include include_once instanceof insteadof interface isset list match namespace new null parent print private protected public readonly require require_once return self static switch throw trait true try unset use var while xor yield'),
    definitions: [
      pattern`^\s*(?:(?:abstract|final|public|private|protected|static)\s+)*function\s+&?${NAME}\s*\(`,
      pattern`^\s*(?:(?:abstract|final|readonly)\s+)*(?:class|interface|trait|enum)\s+${NAME}`,
      pattern`^\s*(?:(?:public|private|protected|final)\s+)*const\s+(?:[A-Za-z_]\w*\s+)?${NAME}\s*=`,
      pattern`^\s*define\(\s*['"]${NAME}['"]`,
    ],
    headers: [pattern`^\s*(?:(?:abstract|final|public|private|protected|static)\s+)*function\s+&?${NAME}\s*\(`],
    imports: [/^\s*use\b/],
    dollarNames: true,
  }),
  define({
    id: 'ruby',
    family: 'ruby',
    extensions: ['.rb'],
    lineComments: ['#'],
    blockComments: [
      { open: '=begin', close: '=end', where: 'column-0' },
    ],
    starRows: false,
    quotes: ['"', '\''],
    closer: 'end',
    keywords: words('BEGIN END alias and attr_accessor attr_reader attr_writer begin break case class def defined else elsif end ensure extend false for include module next nil not private protected public redo require require_relative rescue retry return self super then true undef unless until when while yield'),
    definitions: [
      pattern`^\s*def\s+(?:self\.)?${NAME}`,
      pattern`^\s*(?:class|module)\s+(?:[A-Za-z_]\w*::)*${NAME}`,
      /^\s*([A-Z]\w*)\s*=(?!=)/,
      pattern`^\s*attr_(?:reader|writer|accessor)\s+:${NAME}`,
    ],
    headers: [pattern`^\s*def\s+(?:self\.)?${NAME}`],
    // A `require` takes a file by its path, whose last segment can be a function's name.
    imports: [/^\s*require(?:_relative)?\b/],
  }),
  define({
    id: 'rust',
    family: 'rust',
    extensions: ['.rs'],
    lineComments: ['//'],
    blockComments: SLASH_COMMENTS,
    starRows: true,
    quotes: ['"'],
    closer: 'bracket',
    keywords: words('Err None Ok Self Some async await break const continue crate dyn else enum extern false impl let loop match mod move mut pub ref return self static struct super trait true type unsafe use where while'),
    definitions: [
      pattern`^\s*(?:pub(?:\([^)]*\))?\s+)?(?:(?:const|async|unsafe|extern(?:\s+"[^"]*")?)\s+)*fn\s+${NAME}`,
      pattern`^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|type|union|mod)\s+${NAME}`,
      pattern`^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const|static)\s+(?:mut\s+)?${NAME}\s*:`,
      pattern`^\s*macro_rules!\s*${NAME}`,
    ],
    headers: [pattern`^\s*(?:pub(?:\([^)]*\))?\s+)?(?:(?:const|async|unsafe|extern(?:\s+"[^"]*")?)\s+)*fn\s+${NAME}`],
    imports: [/^\s*(?:pub(?:\([^)]*\))?\s+)?use\b/],
  }),
  define({
    id: 'java',
    family: 'java',
    extensions: ['.java'],
    lineComments: ['//'],
    blockComments: SLASH_COMMENTS,
    starRows: true,
    quotes: ['"', '\''],
    closer: 'bracket',
    keywords: words('abstract assert boolean break byte case catch char class const continue default double else enum extends false final finally float for goto implements import instanceof int interface long native new null package permits private protected public record return sealed short static strictfp super switch synchronized this throw throws transient true try var void volatile while yield'),
    definitions: [
      pattern`^\s*(?:(?:public|protected|private|static|final|abstract|sealed|non-sealed|strictfp)\s+)*(?:class|interface|enum|record|@interface)\s+${DOLLAR_NAME}`,
      JAVA_METHOD,
      pattern`^\s*(?:(?:public|protected|private|static|final|volatile|transient)\s+)+[A-Za-z_$][\w$.]*(?:<[^>]*>)?(?:\[\])*\s+${DOLLAR_NAME}\s*(?:=|;)`,
    ],
    headers: [
      JAVA_METHOD,
      /^\s*(?:public|protected|private)\s+([A-Z][\w$]*)\s*\([^;]*$/,
    ],
    imports: [/^\s*import\b/],
  }),
  define({
    id: 'csharp',
    family: 'csharp',
    extensions: ['.cs'],
    lineComments: ['//'],
    blockComments: SLASH_COMMENTS,
    starRows: true,
    quotes: ['"', '\''],
    closer: 'bracket',
    keywords: words('abstract async await base bool break byte case catch char checked class const continue decimal default delegate double else enum event explicit extern false finally fixed float for foreach get goto implicit init int interface internal lock long namespace new null object operator out override params private protected public readonly record ref required return sbyte sealed set short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using var virtual void volatile while'),
    definitions: [
      pattern`^\s*(?:\[[^\]]*\]\s*)*(?:(?:public|protected|private|internal|static|abstract|sealed|partial|readonly|ref|unsafe|file)\s+)*(?:class|interface|struct|enum|record(?:\s+(?:class|struct))?)\s+${NAME}`,
      CSHARP_METHOD,
      pattern`^\s*(?:(?:public|protected|private|internal|static|virtual|override|abstract|readonly|required)\s+)+[A-Za-z_][\w.]*(?:<[^>]*>)?\??\s+${NAME}\s*\{\s*(?:get|set|init)\b`,
      pattern`^\s*(?:(?:public|protected|private|internal|static|readonly|const)\s+)+[A-Za-z_][\w.]*(?:<[^>]*>)?\??\s+${NAME}\s*(?:=|;)`,
    ],
    headers: [CSHARP_METHOD],
    // A using directive, which ends at its semicolon or is an alias, and never a using statement or a using declaration, which hold a variable.
    imports: [
      /^\s*(?:global\s+)?using\s+(?:static\s+)?[A-Za-z_][\w.]*\s*;/,
      /^\s*(?:global\s+)?using\s+(?:unsafe\s+)?[A-Za-z_]\w*\s*=/,
    ],
  }),
])

const BY_EXTENSION: ReadonlyMap<string, Language> = new Map(LANGUAGES.flatMap(language => language.extensions.map(extension => [extension, language] as const)))

/** The language of a path, from the last dot of its own name, case folded; none when the table does not know the extension. */
export function languageOf(path: string): Language | undefined {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot === -1
    ? undefined
    : BY_EXTENSION.get(name.slice(dot).toLowerCase())
}

/** How many spaces and tabs a row starts with, a tab counting one. */
export function indentOf(row: string): number {
  let count = 0
  while (row.charCodeAt(count) === 0x20 || row.charCodeAt(count) === 0x09) count++
  return count
}

function usable(name: string | undefined, language: Language): name is string {
  return name !== undefined && name.length >= MIN_NAME_LENGTH && !language.keywords.has(name)
}

function nameBy(row: string, patterns: readonly RegExp[], language: Language): string | undefined {
  if (row.length > MAX_ROW_LENGTH) return undefined
  for (const each of patterns) {
    const name = each.exec(row)?.[1]
    if (usable(name, language)) return name
  }
  return undefined
}

/**
 * The name a row defines: the capture of the first of the language's definitions that reads the row and
 * captures a name of `MIN_NAME_LENGTH` characters or more that is no keyword; none otherwise, so `if (x) {`
 * defines nothing. The row is read as it is: a caller drops a comment row first (`startsComment`).
 */
export function definedName(row: string, language: Language): string | undefined {
  return nameBy(row, language.definitions, language)
}

/** The name of the function a row opens, read as `definedName` reads a definition, and none for a row `notHeader` matches. */
export function headerName(row: string, language: Language): string | undefined {
  return language.notHeader?.test(row) === true
    ? undefined
    : nameBy(row, language.headers, language)
}

/**
 * Whether a row imports or re-exports a name, or the file that holds it, as one of the language's import patterns reads it: such a row names a
 * function and calls nothing. A row over `MAX_ROW_LENGTH` characters is read as none, as it is read as no definition and no header.
 */
export function isImportRow(row: string, language: Language): boolean {
  return row.length <= MAX_ROW_LENGTH && language.imports.some(each => each.test(row))
}

/** The block comment of `language` that opens at `at` in `text` and may open anywhere on a row, if one does. */
function blockAt(text: string, at: number, language: Language): BlockComment | undefined {
  for (const block of language.blockComments) {
    if (block.where === 'anywhere' && text.startsWith(block.open, at)) return block
  }
  return undefined
}

/** Whether a line comment starts at `at`: a line marker, but PHP's `#[`, which opens an attribute. */
function isLineMarker(text: string, at: number, language: Language): boolean {
  return language.lineComments.some(marker => text.startsWith(marker, at) && !(language.id === 'php' && marker === '#' && text.charAt(at + 1) === '['))
}

/** The index just past the literal that opens at `at`, or -1 when the row ends first; a backslash escapes the character after it. */
function literalEnd(text: string, at: number): number {
  const quote = text.charAt(at)
  for (let index = at + 1; index < text.length; index++) {
    const char = text.charAt(index)
    if (char === '\\') index++
    else if (char === quote) return index + 1
  }
  return -1
}

/**
 * Scans a row's code from `from`, left to right, and reports each literal and comment it passes through
 * `mark(start, end)`. A literal ends at the next quote that is not escaped, and one the row leaves
 * unclosed ends the scan; a line marker outside a literal ends it too (a code row's trailing comment is
 * what the rest of it is). Returns the closer of a block the row leaves open, if it does.
 */
function scan(text: string, from: number, language: Language, mark?: (start: number, end: number) => void): string | undefined {
  let at = from
  while (at < text.length) {
    const block = blockAt(text, at, language)
    if (block !== undefined) {
      const close = text.indexOf(block.close, at + block.open.length)
      if (close === -1) {
        mark?.(at, text.length)
        return block.close
      }
      mark?.(at, close + block.close.length)
      at = close + block.close.length
      continue
    }
    if (isLineMarker(text, at, language)) {
      mark?.(at, text.length)
      return undefined
    }
    if (language.quotes.includes(text.charAt(at))) {
      const end = literalEnd(text, at)
      mark?.(at, end === -1
        ? text.length
        : end)
      if (end === -1) return undefined
      at = end
      continue
    }
    at++
  }
  return undefined
}

function isStarRow(trimmed: string): boolean {
  return trimmed === '*' || trimmed.startsWith('* ') || trimmed.startsWith('*/') || (trimmed.endsWith('*/') && !trimmed.includes('/*'))
}

/** What a row is, and the closer of the block it leaves open, which flags the rows after it. */
interface RowRead {
  readonly comment: boolean
  readonly open: string | undefined
}

const COMMENT_ROW: RowRead = { comment: true, open: undefined }
const BLANK_ROW: RowRead = { comment: false, open: undefined }

/** A code row, whose text from `from` is scanned for the comment it ends with or the block it opens. */
function codeRow(row: string, from: number, language: Language): RowRead {
  return {
    comment: false,
    open: scan(row, from, language),
  }
}

/** A row whose block comment closed at `rest`: a comment row when nothing but white space follows, else a code row. */
function closedRow(row: string, rest: number, language: Language): RowRead {
  return row.slice(rest).trim() === ''
    ? COMMENT_ROW
    : codeRow(row, rest, language)
}

/** Reads one row, given the closer of the block a row before left open. */
function readRow(row: string, language: Language, open: string | undefined): RowRead {
  if (open !== undefined) {
    const close = row.indexOf(open)
    return close === -1
      ? { comment: true, open }
      : closedRow(row, close + open.length, language)
  }
  const text = row.trim()
  if (text === '') return BLANK_ROW
  const start = indentOf(row)
  if (isLineMarker(row, start, language)) return COMMENT_ROW
  for (const block of language.blockComments) {
    const at = block.where === 'column-0'
      ? 0
      : start
    if (!row.startsWith(block.open, at)) continue
    const close = row.indexOf(block.close, at + block.open.length)
    return close === -1
      ? { comment: true, open: block.close }
      : closedRow(row, close + block.close.length, language)
  }
  return language.starRows && isStarRow(text)
    ? COMMENT_ROW
    : codeRow(row, start, language)
}

/**
 * Which rows of a file are comment rows, one flag a row, the rows given without their line end. A row is a
 * comment row when a block comment an earlier row opened is still open at its start and it does not close
 * it, or when its text, after its leading white space, starts a line comment, starts a block comment that
 * ends on the row with nothing after it or does not end on it, or is a star row in a language that has them.
 * A row that holds code is a code row, whatever comment it ends with, or a block it closes before its code,
 * or opens after it: its comment is scanned past, and a block it leaves open flags the rows that follow.
 * What it cannot see stays: a block comment opened after a quote the scanner reads as unclosed shows its rows,
 * and a literal that spans rows and holds a marker can hide code.
 */
export function commentRows(rows: readonly string[], language: Language): boolean[] {
  const flags: boolean[] = []
  let open: string | undefined
  for (const row of rows) {
    const read = readRow(row, language, open)
    flags.push(read.comment)
    open = read.open
  }
  return flags
}

/** Whether one row, read alone, is a comment row, as `commentRows` would read it after a row that left no block open. */
export function startsComment(text: string, language: Language): boolean {
  return readRow(text, language, undefined).comment
}

/** A row with its literals and comments as spaces, so it is the same length: an unclosed literal, a line comment or an unclosed block takes the rest of the row. */
export function blanked(row: string, language: Language): string {
  let result = ''
  let kept = 0
  scan(row, 0, language, (start, end) => {
    result += row.slice(kept, start) + ' '.repeat(end - start)
    kept = end
  })
  return result + row.slice(kept)
}
