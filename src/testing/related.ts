/**
 * Test helpers for the specs of related code: a reader that holds its files in memory, which answers a lookup as the git runner's
 * `grepNames` does over the files the listing's gates admit (the same attribution of a row to the names it holds, the same caps),
 * and the copy of a profile whose chosen lenses ask for related code.
 */

import { readableForRelated, RELATED_VALUES } from '../core/related.ts'
import type { Lens, Profile, RelatedCodeReader, RelatedHit } from '../core/types.ts'
import { namesIn } from '../git/grep.ts'

const encoder = new TextEncoder()

const bytesOf = (text: string): number => encoder.encode(text).length

/** The rows of a file's text as `git grep` numbers them from 1: split at line feeds, a last line feed ending no row, a carriage return kept. */
function rowsOf(text: string): string[] {
  const rows = text.split('\n')
  if (rows.at(-1) === '') rows.pop()
  return rows
}

/**
 * A reader of related code over `files`, by path, at `commit` (a full id of one repeated digit by default). Its listing is the files
 * `readableForRelated` admits, in path order; its lookup answers each name with the rows that hold it as a whole identifier (`namesIn`), a
 * row over `rowBytes` bytes dropped and a name whose hits pass `nameHitsBytes` `'over'`; its read gives a listed file's bytes, or
 * `undefined` when their sizes pass `maxBytes`, and refuses a path the listing does not hold. `lookups` holds the names of each lookup made.
 */
export function memoryReader(files: Readonly<Record<string, string>>, commit = 'c'.repeat(40)): RelatedCodeReader & { readonly lookups: string[][] } {
  const listed = Object.keys(files).filter(path => readableForRelated(path)).toSorted()
  const lookups: string[][] = []
  return {
    commit,
    lookups,
    lookup: async (names, signal) => {
      signal?.throwIfAborted()
      lookups.push([...names])
      const hits = new Map<string, RelatedHit[]>(names.map(name => [name, []]))
      for (const path of listed) {
        for (const [index, text] of rowsOf(files[path] as string).entries()) {
          if (bytesOf(text) > RELATED_VALUES.rowBytes) continue
          for (const name of namesIn(text, names)) hits.get(name)?.push({ path, line: index + 1, text })
        }
      }
      return new Map([...hits].map(([name, found]): [string, readonly RelatedHit[] | 'over'] => [
        name,
        found.reduce((sum, hit) => sum + bytesOf(hit.path) + bytesOf(hit.text), 0) > RELATED_VALUES.nameHitsBytes
          ? 'over'
          : found,
      ]))
    },
    read: async (paths, maxBytes, signal) => {
      signal?.throwIfAborted()
      const asked = [
        ...new Set(paths),
      ]
      if (asked.some(path => !listed.includes(path))) throw new RangeError('a path to read must be a file the listing holds')
      if (asked.reduce((sum, path) => sum + bytesOf(files[path] as string), 0) > maxBytes) return undefined
      return new Map(asked.map(path => [
        path,
        encoder.encode(files[path] as string),
      ]))
    },
  }
}

/** `profile` with each of the lenses `lensIds` asking for related code (`relatedCode: true`), a copy that shares nothing with the profile. */
export function flagged(profile: Profile, ...lensIds: readonly string[]): Profile {
  return {
    ...profile,
    lenses: profile.lenses.map((lens): Lens => lensIds.includes(lens.id)
      ? { ...lens, relatedCode: true }
      : { ...lens }),
  }
}
