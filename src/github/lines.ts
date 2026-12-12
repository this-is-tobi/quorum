/**
 * The lines of a file that GitHub takes a review comment on: the ones its `patch` shows, which are the added lines and the
 * context lines of each hunk, by their numbers in the new file. A comment on any other line is refused with a 422.
 */

import { parseHunks } from '../core/diff.ts'

/**
 * The new-file numbers of the added and context rows of `patch`, which is the `patch` field of a file in GitHub's list of a pull
 * request's files: hunks alone, with no file header. It is empty for no patch, which a binary or a renamed file has, and for a
 * patch that holds no hunk or only removed lines.
 */
export function commentableLines(patch: string | undefined): ReadonlySet<number> {
  const lines = new Set<number>()
  if (patch === undefined) return lines
  for (const hunk of parseHunks(patch)) {
    // `rowOfLine` has one entry for each new-file line from `start`, and none for a removed row.
    for (const offset of hunk.rowOfLine.keys()) lines.add(hunk.start + offset)
  }
  return lines
}
