import { describe, expect, it } from 'vitest'
import { MAX_ROW_LENGTH } from './languages.ts'
import { isInstructionsName, readableForRelated, RELATED_VALUES, relatedCommit } from './related.ts'
import type { ReviewSource } from './types.ts'

describe('readableForRelated', () => {
  it.each<[string, boolean]>([
    ['src/lib.ts', true],
    ['vendor/lib.ts', false],
    ['src/lib.test.ts', false],
    ['CLAUDE.md', false],
    ['.cursor/rules/helper.ts', false],
    ['docs/Review.MD', false],
    ['src/.env.local.ts', false],
    ['src/lib.c', false],
  ])('admits %s to the listing: %s', (path, admitted) => {
    expect(readableForRelated(path)).toBe(admitted)
  })
})

describe('isInstructionsName', () => {
  it.each<[string, boolean]>([
    ['AGENTS.md', true],
    ['.github/copilot-instructions.md', true],
    ['x.instructions.md', true],
    ['.windsurfrules', true],
    // Whatever the case, and a directory of rules however deep.
    ['docs/Review.MD', true],
    ['web/.cursor/rules/style.mdc', true],
    // Only GitHub's own directory holds the file Copilot reads.
    ['src/copilot-instructions.md', false],
  ])('reads %s as a name like instructions: %s', (path, instructions) => {
    expect(isInstructionsName(path)).toBe(instructions)
  })
})

describe('relatedCommit', () => {
  const sha1 = 'sha1'

  it('gives a range\'s merge base, local changes\' HEAD, a path review\'s commit, none for a diff and null before a first commit', () => {
    const range: ReviewSource = {
      kind: 'range',
      base: '1'.repeat(40),
      mergeBase: '2'.repeat(40),
      head: '3'.repeat(40),
      objectFormat: sha1,
    }
    const local: ReviewSource = {
      kind: 'local',
      head: '4'.repeat(40),
      objectFormat: sha1,
    }
    const staged: ReviewSource = {
      kind: 'staged',
      head: '5'.repeat(40),
      objectFormat: sha1,
    }
    const paths: ReviewSource = {
      kind: 'paths',
      commit: '6'.repeat(40),
      paths: ['src'],
      skips: true,
      objectFormat: sha1,
    }
    const unborn: ReviewSource = { kind: 'staged', head: null, objectFormat: sha1 }
    expect(relatedCommit(range)).toBe('2'.repeat(40))
    expect(relatedCommit(local)).toBe('4'.repeat(40))
    expect(relatedCommit(staged)).toBe('5'.repeat(40))
    expect(relatedCommit(paths)).toBe('6'.repeat(40))
    expect(relatedCommit({ kind: 'diff' })).toBeUndefined()
    expect(relatedCommit(unborn)).toBeNull()
  })
})

describe('rELATED_VALUES', () => {
  it('lets the definition rules read every row a lookup keeps', () => {
    // A hit of at most rowBytes bytes is at most that many UTF-16 code units, so the row cap never refuses one.
    expect(MAX_ROW_LENGTH).toBeGreaterThanOrEqual(RELATED_VALUES.rowBytes)
  })
})
