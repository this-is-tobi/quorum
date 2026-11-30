import { describe, expect, it } from 'vitest'
import { plural } from './words.ts'

describe('plural', () => {
  it.each<[number, string, string | undefined, string]>([
    [0, 'gap', undefined, '0 gaps'],
    [1, 'gap', undefined, '1 gap'],
    [2, 'gap', undefined, '2 gaps'],
    [1, 'match', 'matches', '1 match'],
    [3, 'match', 'matches', '3 matches'],
  ])('writes %i %s in the form the count takes', (count, word, many, text) => {
    expect(plural(count, word, many)).toBe(text)
  })
})
