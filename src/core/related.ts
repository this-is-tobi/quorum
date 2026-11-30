import { languageOf, MAX_ROW_LENGTH, MIN_NAME_LENGTH } from './languages.ts'
import { nameRule } from './skips.ts'
import type { ReviewSource } from './types.ts'

/**
 * Related code: the excerpts of the repository's code outside the diff that code picks from a finding's
 * cited row, for the votes of the lenses that ask. This module holds the rules' starting values and the
 * gates of the files it may read, as pure functions of a path or a source; the rules that select and the
 * excerpts they make come with the modules that need them.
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
