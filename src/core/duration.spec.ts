import { describe, expect, it } from 'vitest'
import { durationText } from './duration.ts'

describe('durationText', () => {
  it.each<[number, string]>([
    [-5, '0.0s'],
    [0, '0.0s'],
    [850, '0.9s'],
    [999, '1.0s'],
    [4300, '4.3s'],
    [9949, '9.9s'],
    [9950, '10s'],
    [42_400, '42s'],
    [59_500, '1m00s'],
    [59_950, '1m00s'],
    [60_000, '1m00s'],
    [120_000, '2m00s'],
    [134_000, '2m14s'],
    [468_000, '7m48s'],
    [600_000, '10m00s'],
    [1_800_000, '30m00s'],
    [3_729_000, '1h02m09s'],
    [86_400_000, '24h00m00s'],
  ])('writes %i ms as %s, one form for every line a person reads', (ms, words) => {
    expect(durationText(ms)).toBe(words)
  })
})
