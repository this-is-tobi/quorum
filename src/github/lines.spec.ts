import { describe, expect, it } from 'vitest'
import { commentableLines } from './lines.ts'

/** The `patch` field of a file as GitHub's files list gives it: hunks alone, with no file header. */
const TWO_HUNKS = [
  '@@ -1,4 +1,5 @@',
  ' import a from "a"',
  '-import b from "b"',
  '+import c from "c"',
  '+import d from "d"',
  ' ',
  ' export {}',
  '@@ -20,3 +21,4 @@ function run() {',
  '   one()',
  '+  two()',
  '-  three()',
  '   four()',
  '+  five()',
].join('\n')

describe('commentableLines', () => {
  it('gives the added and the context lines of each hunk, by their numbers in the new file', () => {
    // Hunk 1: lines 1 (context), 2 and 3 (added), 4 (blank context), 5 (context). Hunk 2: 21 (context), 22 (added), 23 (context), 24 (added).
    expect([
      ...commentableLines(TWO_HUNKS),
    ].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 21, 22, 23, 24])
  })

  it('gives none for a hunk that only removes lines', () => {
    const removed = [
      '@@ -3,3 +2,0 @@',
      '-one',
      '-two',
      '-three',
    ].join('\n')
    expect(commentableLines(removed).size).toBe(0)
  })

  it('gives none for a file with no patch, as a binary or a renamed one has', () => {
    expect(commentableLines(undefined).size).toBe(0)
  })

  it('gives none for a patch that holds no hunk', () => {
    expect(commentableLines('').size).toBe(0)
    expect(commentableLines('Binary files a/img.png and b/img.png differ').size).toBe(0)
  })

  it('counts no line for the marker of a file that ends with no line feed', () => {
    const noNewline = [
      '@@ -1,2 +1,2 @@',
      ' keep',
      '-old',
      '\\ No newline at end of file',
      '+new',
      '\\ No newline at end of file',
    ].join('\n')
    expect([
      ...commentableLines(noNewline),
    ]).toEqual([1, 2])
  })

  it('gives the lines a hunk shows, and none past a hunk that is cut short of its count', () => {
    const cut = [
      '@@ -1,5 +1,5 @@',
      ' one',
      '+two',
    ].join('\n')
    expect([
      ...commentableLines(cut),
    ]).toEqual([1, 2])
  })

  it('gives the lines of a file added whole, from line 1', () => {
    const added = [
      '@@ -0,0 +1,3 @@',
      '+one',
      '+two',
      '+three',
    ].join('\n')
    expect([
      ...commentableLines(added),
    ]).toEqual([1, 2, 3])
  })
})
