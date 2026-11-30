import { gitFailure, runGit, unreadable } from './run.ts'
import type { Repository } from './run.ts'

/**
 * The lookup of names in a commit: one `git grep` for a few names (the `grep` operation of `run.ts`), its records
 * read as they stream and attributed to each name in code, since git's output does not say which of the
 * patterns a line matched. Nothing but a record's path (4096 bytes), its line number (20 digits) and its text
 * (`rowBytes`) is ever held of the record being read, whatever git prints, and a record that no reader would use
 * is dropped as it arrives, so a vendored bundle that holds every common name on one long line costs a read.
 *
 * @see ../../docs/95-reference/40-architecture.md for where it sits in the layers.
 */

/** One line of a file at the commit that holds a name, as git printed it: its text keeps a trailing carriage return of a CRLF file. */
export interface GrepHit {
  readonly path: string
  readonly line: number
  readonly text: string
}

/** The most of a name's kept hits, counted as their paths' and their texts' UTF-8 bytes, that `grepNames` holds before it drops the name whole. */
export const DEFAULT_NAME_BYTES = 262_144
/** The longest text of a hit `grepNames` keeps, in bytes: no excerpt could hold a longer row. */
export const DEFAULT_ROW_BYTES = 1000
/** The longest path `grepNames` keeps, in bytes, after its commit prefix. */
const MAX_PATH_BYTES = 4096
/** The most digits of a line number. */
const MAX_LINE_DIGITS = 20
const NUL = 0
const LINE_FEED = 0x0A
const ZERO = 0x30
const NINE = 0x39
/** A character that goes on an identifier: an ASCII letter or digit, `_` and `$`, and any other letter or digit. */
const IDENTIFIER_PART = /^[\p{L}\p{N}_$]$/u
const STRICT = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/** The text of `bytes`, or undefined when they are not strict UTF-8; a leading byte order mark is kept. */
function strictText(bytes: Uint8Array): string | undefined {
  try {
    return STRICT.decode(bytes)
  } catch {
    return undefined
  }
}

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

const goesOn = (character: string | undefined): boolean => character !== undefined && IDENTIFIER_PART.test(character)

/**
 * The names of `names` that `text` holds as a whole identifier, in the order they are given: an occurrence
 * with no ASCII letter or digit, `_`, `$` or other letter or digit right before or after it. A fixed string
 * matches case, and `$` goes on an identifier here, which git's own `-w` (letters, digits and `_`) does not
 * read, so the attribution only drops what git matched loosely: `user` inside `$user`.
 */
export function namesIn(text: string, names: readonly string[]): string[] {
  return names.filter((name) => {
    for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + 1)) {
      if (!goesOn(codePointBefore(text, at)) && !goesOn(codePointAt(text, at + name.length))) return true
    }
    return false
  })
}

/** What the reader of one grep's records keeps, and how it is fed. */
interface RecordReader {
  /** Takes a chunk of git's output; false once every name is over, which is when git is stopped. Throws a `GitError` for a record quorum cannot read. */
  readonly feed: (chunk: Uint8Array) => boolean
  /** Checks that the output ended on a whole record. */
  readonly end: () => void
  /** Each name's hits, or `over`, in the order of `names`. */
  readonly result: () => Map<string, readonly GrepHit[] | 'over'>
}

/**
 * Reads `<commit>:<path>` NUL `<line>` NUL `<text>` LF, record after record, in chunks. The prefix is checked byte
 * by byte as it comes, the path and the text are held only while their record is read and only while they could
 * be kept, and a record is dropped, still read to its end, when its path is over `MAX_PATH_BYTES`, is no
 * strict UTF-8 or is one `keep` refuses, or when its text is over `rowBytes` or is no strict UTF-8.
 */
function recordReader(commit: string, names: readonly string[], keep: (path: string) => boolean, nameBytes: number, rowBytes: number): RecordReader {
  const prefix = new TextEncoder().encode(`${commit}:`)
  const found = new Map<string, GrepHit[]>(names.map(name => [name, []]))
  const sizes = new Map<string, number>(names.map(name => [name, 0]))
  const over = new Set<string>()
  let open = [...names]

  const path = new Uint8Array(MAX_PATH_BYTES)
  const text = new Uint8Array(rowBytes)
  let stage: 'prefix' | 'path' | 'line' | 'text' = 'prefix'
  let matched = 0
  let pathLength = 0
  let pathOver = false
  /** The path of the record being read, or undefined when the record is dropped. */
  let current: string | undefined
  let digits = ''
  let line = 0
  let textLength = 0
  let textOver = false

  const holdPath = (part: Uint8Array): void => {
    if (pathOver) return
    if (pathLength + part.length > MAX_PATH_BYTES) {
      pathOver = true
      return
    }
    path.set(part, pathLength)
    pathLength += part.length
  }
  const endPath = (): void => {
    if (!pathOver && pathLength === 0) throw unreadable('grep')
    const decoded = pathOver
      ? undefined
      : strictText(path.subarray(0, pathLength))
    current = decoded !== undefined && keep(decoded)
      ? decoded
      : undefined
  }
  const holdText = (part: Uint8Array): void => {
    if (current === undefined || textOver) return
    if (textLength + part.length > rowBytes) {
      textOver = true
      return
    }
    text.set(part, textLength)
    textLength += part.length
  }
  const addHits = (decoded: string, at: string): void => {
    const hit: GrepHit = { path: at, line, text: decoded }
    const bytes = pathLength + textLength
    for (const name of namesIn(decoded, open)) {
      const total = (sizes.get(name) ?? 0) + bytes
      if (total > nameBytes) {
        over.add(name)
        found.delete(name)
      } else {
        sizes.set(name, total)
        found.get(name)?.push(hit)
      }
    }
    if (over.size > 0) open = open.filter(name => !over.has(name))
  }
  /** Ends the record read: its hits if it is kept, then the reader is ready for the next one. */
  const endRecord = (): void => {
    const decoded = current === undefined || textOver
      ? undefined
      : strictText(text.subarray(0, textLength))
    if (current !== undefined && decoded !== undefined) addHits(decoded, current)
    stage = 'prefix'
    matched = 0
    pathLength = 0
    pathOver = false
    current = undefined
    textLength = 0
    textOver = false
  }
  /** Reads the digits of a line number from `chunk[at]` on up to their NUL; the index after it, or -1 when the chunk ends first. */
  const readLine = (chunk: Uint8Array, from: number): number => {
    for (let at = from; at < chunk.length; at += 1) {
      const byte = chunk[at]
      if (byte === NUL) {
        line = Number(digits)
        if (digits === '' || !Number.isSafeInteger(line)) throw unreadable('grep')
        stage = 'text'
        return at + 1
      }
      if (byte < ZERO || byte > NINE || digits.length === MAX_LINE_DIGITS) throw unreadable('grep')
      digits += String.fromCharCode(byte)
    }
    return -1
  }

  return {
    feed: (chunk) => {
      let at = 0
      while (at < chunk.length) {
        if (stage === 'prefix') {
          for (; at < chunk.length && matched < prefix.length; at += 1, matched += 1) {
            if (chunk[at] !== prefix[matched]) throw unreadable('grep')
          }
          if (matched === prefix.length) stage = 'path'
        } else if (stage === 'path') {
          const nul = chunk.indexOf(NUL, at)
          holdPath(chunk.subarray(at, nul === -1
            ? chunk.length
            : nul))
          if (nul === -1) return true
          at = nul + 1
          endPath()
          digits = ''
          stage = 'line'
        } else if (stage === 'line') {
          at = readLine(chunk, at)
          if (at === -1) return true
        } else {
          const end = chunk.indexOf(LINE_FEED, at)
          holdText(chunk.subarray(at, end === -1
            ? chunk.length
            : end))
          if (end === -1) return true
          at = end + 1
          endRecord()
          if (open.length === 0) return false
        }
      }
      return true
    },
    end: () => {
      if (stage !== 'prefix' || matched !== 0) throw unreadable('grep')
    },
    result: () => new Map(names.map((name): [string, readonly GrepHit[] | 'over'] => [
      name,
      over.has(name)
        ? 'over'
        : found.get(name) ?? [],
    ])),
  }
}

/**
 * The hits of each of `names` in the files of `commit`, one `git grep` (fixed strings, whole words, the commit's
 * attributes, no submodule, no pathspec): each record is attributed to every name its text holds as a whole
 * identifier (`namesIn`), in git's order, path then line. A hit is kept only when its path is strict UTF-8 of at
 * most 4096 bytes that `keep` takes, and its text is strict UTF-8 of at most `options.rowBytes` bytes
 * (`DEFAULT_ROW_BYTES` unless a caller says); the others are dropped as they arrive and count toward no name's
 * cap. A name whose kept hits pass `options.nameBytes` (`DEFAULT_NAME_BYTES`), each counted as its path's and its
 * text's UTF-8 bytes, is `over` and holds no hit; once every name is over, git is stopped. Exit 1 is no hit; any
 * other exit, and a record quorum cannot read, is a `GitError`. The call stops with the reason of `options.signal`
 * or of the repository's own signal, whichever aborts first, and at the runner's deadline.
 */
export async function grepNames(
  repository: Repository,
  commit: string,
  names: readonly string[],
  keep: (path: string) => boolean,
  options: { readonly signal?: AbortSignal, readonly nameBytes?: number, readonly rowBytes?: number } = {},
): Promise<ReadonlyMap<string, readonly GrepHit[] | 'over'>> {
  const { signal, nameBytes = DEFAULT_NAME_BYTES, rowBytes = DEFAULT_ROW_BYTES } = options
  const signals = [repository.context.signal, signal].filter(each => each !== undefined)
  const joined = signals.length > 1
    ? AbortSignal.any(signals)
    : signals[0]
  const reader = recordReader(commit, names, keep, nameBytes, rowBytes)
  const run = await runGit(
    joined === undefined
      ? repository.context
      : { ...repository.context, signal: joined },
    {
      op: 'grep',
      top: repository.top,
      commit,
      names,
    },
    { onStdout: reader.feed },
  )
  // A run the reader stopped is whole: every name is over.
  if (!run.over) {
    if (run.code !== 0 && run.code !== 1) throw gitFailure('grep', run)
    reader.end()
  }
  return reader.result()
}
