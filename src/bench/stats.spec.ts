import { describe, expect, it } from 'vitest'
import { effectiveVotes, mean, midP, nearestRank, pairedInterval, phi, signTest, wilson } from './stats.ts'
import { MAX_CASES } from './suite.ts'

describe('wilson', () => {
  it.each<[number, number, number, number]>([
    [0.5, 10, 0.2366, 0.7634],
    [0, 10, 0, 0.2775],
    [1, 10, 0.7225, 1],
  ])('gives the 95%% interval of a rate of %s over %i cases', (rate, n, low, high) => {
    const interval = wilson(rate, n)
    expect(interval.low).toBeCloseTo(low, 4)
    expect(interval.high).toBeCloseTo(high, 4)
  })

  it('stays inside 0 and 1', () => {
    expect(wilson(0, 10).low).toBe(0)
    expect(wilson(1, 10).high).toBe(1)
  })

  it('refuses a z outside 0 to 100, and takes both ends', () => {
    for (const z of [
      Number.NaN,
      -1,
      100.5,
      1e200,
      Number.POSITIVE_INFINITY,
    ]) expect(() => wilson(0.5, 10, z)).toThrow(RangeError)
    expect(wilson(0.5, 10, 0)).toEqual({ low: 0.5, high: 0.5 })
    expect(Object.values(wilson(0.5, 10, 100)).every(Number.isFinite)).toBe(true)
  })

  it('refuses no case, a share of cases, or a rate outside 0 and 1', () => {
    for (const [rate, n] of [
      [0.5, 0],
      [0.5, 1.5],
      [-0.1, 5],
      [1.1, 5],
    ]) expect(() => wilson(rate, n)).toThrow(RangeError)
  })
})

describe('signTest', () => {
  it.each<[number, number, number]>([
    [1, 9, 0.021484375],
    [9, 1, 0.021484375],
    [5, 15, 0.04138946533203125],
    [0, 6, 0.03125],
    [0, 5, 0.0625],
    [0, 0, 1],
    [1, 0, 1],
  ])('gives the exact two-sided p of %i better and %i worse: %s', (better, worse, p) => {
    expect(signTest(better, worse)).toBe(p)
  })

  it('stays finite and exact enough for thousands of cases', () => {
    expect(signTest(1000, 1000)).toBe(1)
    expect(signTest(0, 2000)).toBe(0)
    expect(signTest(450, 550)).toBeGreaterThan(0.0017)
    expect(signTest(450, 550)).toBeLessThan(0.0018)
  })

  it.each<[number, number, number]>([
    [30, 70, 0.0000785013964559367],
    [100, 140, 0.011664092317677663],
    [450, 550, 0.0017305360849763176],
    [0, 1000, 1.8665272370064378e-301],
    [700, 1300, 1.6293497027604705e-41],
    [900, 1100, 0.000008457089535503927],
  ])('gives the exact p, rounded once, of %i better and %i worse: %s', (better, worse, p) => {
    expect(signTest(better, worse)).toBe(p)
  })

  it('takes up to 10000 cases that differ, every count a suite can give, and refuses more', () => {
    expect(signTest(5000, 5000)).toBe(1)
    expect(() => signTest(0, MAX_CASES)).not.toThrow()
    expect(() => signTest(5000, 5001)).toThrow(RangeError)
    expect(() => signTest(10_001, 0)).toThrow(RangeError)
  })

  it('refuses a count that is not a whole number of at least 0', () => {
    for (const [better, worse] of [
      [-1, 2],
      [1.5, 2],
    ]) expect(() => signTest(better, worse)).toThrow(RangeError)
  })
})

describe('pairedInterval', () => {
  const repeat = (score: number, count: number): number[] => Array.from<number>({ length: count }).fill(score)

  // Newcombe (1998), Table III, method 10, to its 4 decimals. The table's row `1 97 1 1` is left out: it reads
  // 0.8736 where the method's own definition gives 0.8737, the value its method 8 shows for that row.
  it.each<[number, number, number, number, number, number]>([
    [36, 12, 2, 0, 0.0569, 0.3404],
    [20, 12, 2, 16, 0.0562, 0.3292],
    [18, 12, 2, 18, 0.0562, 0.3290],
    [36, 14, 0, 0, 0.1528, 0.4167],
    [35, 14, 0, 1, 0.1461, 0.4175],
    [18, 14, 0, 18, 0.1441, 0.3963],
    [2, 97, 1, 0, 0.8721, 0.9854],
    [0, 29, 1, 0, 0.6666, 0.9882],
    [2, 98, 0, 0, 0.9178, 0.9945],
    [1, 98, 0, 1, 0.9171, 0.9916],
    [0, 30, 0, 0, 0.8395, 1],
    [54, 0, 0, 0, -0.0664, 0.0664],
    [53, 0, 0, 1, -0.0729, 0.0729],
    [30, 0, 0, 24, -0.0358, 0.0358],
    [29, 0, 0, 25, -0.0354, 0.0354],
    [28, 0, 0, 26, -0.0352, 0.0352],
    [27, 0, 0, 27, -0.0351, 0.0351],
  ])('gives Newcombe\'s method 10 interval of the table %i %i %i %i: [%s, %s]', (e, f, g, h, low, high) => {
    const compared = [
      ...repeat(1, e),
      ...repeat(1, f),
      ...repeat(0, g),
      ...repeat(0, h),
    ]
    const reference = [
      ...repeat(1, e),
      ...repeat(0, f),
      ...repeat(1, g),
      ...repeat(0, h),
    ]
    const result = pairedInterval(compared, reference)
    expect(result.difference).toBeCloseTo((f - g) / (e + f + g + h), 15)
    expect(Math.abs(result.low - low)).toBeLessThanOrEqual(0.00005)
    expect(Math.abs(result.high - high)).toBeLessThanOrEqual(0.00005)
  })

  it('gives the case-level form at several trials, on the cases\' mean scores', () => {
    const first = pairedInterval([1, 1, 2 / 3, 1 / 3, 0, 1, 0, 1 / 3], [1, 2 / 3, 1, 1 / 3, 0, 1, 1 / 3, 1])
    expect(first.difference).toBe(-0.125)
    expect(first.low).toBeCloseTo(-0.43302337566155813, 12)
    expect(first.high).toBeCloseTo(0.22681198657479634, 12)
    const second = pairedInterval([0.5, 1, 0, 0.5, 1], [0, 1, 0, 0, 0.5])
    expect(second.difference).toBeCloseTo(0.3, 15)
    expect(second.low).toBeCloseTo(-0.20767767850074087, 12)
    expect(second.high).toBeCloseTo(0.63807275222261339, 12)
  })

  it('keeps an interval wider than 0 when every case tied, as a noise floor will', () => {
    const scores = [1, 2 / 3, 0, 1 / 3, 1, 0, 1, 1]
    const tied = pairedInterval(scores, scores)
    expect(tied.difference).toBe(0)
    expect(tied.low).toBeCloseTo(-0.24439070032312715, 12)
    expect(tied.high).toBeCloseTo(0.24439070032312715, 12)
    const binary = [
      ...repeat(1, 27),
      ...repeat(0, 27),
    ]
    const split = pairedInterval(binary, binary)
    expect(Math.abs(split.low + 0.0351)).toBeLessThanOrEqual(0.00005)
    expect(Math.abs(split.high - 0.0351)).toBeLessThanOrEqual(0.00005)
  })

  it('stays inside -1 and 1', () => {
    const worse = pairedInterval([0], [1])
    expect(worse.difference).toBe(-1)
    expect(worse.low).toBe(-1)
    expect(worse.high).toBeLessThan(0.13)
    expect(pairedInterval(repeat(1, 30), repeat(0, 30)).high).toBe(1)
  })

  it('refuses no case, scores of two lengths, or a score outside 0 and 1', () => {
    for (const [compared, reference] of [
      [[], []],
      [
        [1],
        [1, 0],
      ],
      [
        [1.5],
        [1],
      ],
      [
        [Number.NaN],
        [1],
      ],
    ]) expect(() => pairedInterval(compared, reference)).toThrow(RangeError)
  })
})

describe('midP', () => {
  it.each<[number, number, number]>([
    [1, 7, 0.0390625],
    [7, 1, 0.0390625],
    [1, 9, 0.01171875],
    [5, 15, 0.02660369873046875],
    [0, 6, 0.015625],
    [0, 5, 0.03125],
    [0, 10, 0.0009765625],
    [0, 1, 0.5],
    [2, 3, 0.6875],
    [3, 3, 1],
    [0, 0, 1],
  ])('gives the two-sided mid-p of %i better and %i worse: %s', (better, worse, p) => {
    expect(midP(better, worse)).toBe(p)
  })

  it('is the exact p less the probability of the split observed, for every split of up to 20 cases', () => {
    for (let n = 1; n <= 20; n++) {
      for (let k = 0; k <= n; k++) {
        if (k === n - k) continue
        const low = Math.min(k, n - k)
        let coefficient = 1
        for (let i = 1; i <= low; i++) coefficient = coefficient * (n - i + 1) / i
        const exact = signTest(k, n - k)
        expect(midP(k, n - k)).toBeCloseTo(exact - coefficient / 2 ** n, 15)
        expect(midP(k, n - k)).toBeLessThanOrEqual(exact)
      }
    }
  })

  it('refuses a count that is no whole number of at least 0, or counts past 10000', () => {
    for (const [better, worse] of [
      [-1, 2],
      [1.5, 2],
      [5001, 5000],
    ]) expect(() => midP(better, worse)).toThrow(RangeError)
  })
})

describe('phi', () => {
  it.each<[readonly [number, number, number, number], number | undefined]>([
    [
      [10, 5, 5, 30],
      0.5238095238095238,
    ],
    [
      [5, 5, 5, 5],
      0,
    ],
    [
      [0, 10, 10, 0],
      -1,
    ],
    [
      [7, 0, 0, 3],
      1,
    ],
    [
      [0, 0, 4, 6],
      undefined,
    ],
  ])('gives the phi of the table %j: %s', ([both, onlyFirst, onlySecond, neither], value) => {
    expect(phi({ both, onlyFirst, onlySecond, neither })).toBe(value)
  })

  it('refuses a count that is not a whole number of at least 0', () => {
    for (const both of [-1, 1.5]) {
      expect(() => phi({
        both,
        onlyFirst: 0,
        onlySecond: 0,
        neither: 0,
      })).toThrow(RangeError)
    }
  })
})

describe('effectiveVotes', () => {
  it.each<[number, number, number | undefined]>([
    [3, 0, 3],
    [3, 1, 1],
    [3, 0.5, 1.5],
    [1, 0.3, 1],
    [3, -0.5, undefined],
  ])('gives %i lenses at a mean phi of %s: %s', (lenses, mean, votes) => {
    expect(effectiveVotes(lenses, mean)).toBe(votes)
  })

  it('refuses lenses that are not a positive integer, or a mean outside -1 and 1', () => {
    for (const [lenses, mean] of [
      [0, 0],
      [1.5, 0],
      [3, 1.1],
      [3, Number.NaN],
    ]) expect(() => effectiveVotes(lenses, mean)).toThrow(RangeError)
  })
})

describe('nearestRank', () => {
  it('gives the value at rank ceil(percent * n / 100) of the sorted values', () => {
    expect(nearestRank([4, 1, 3, 2], 50)).toBe(2)
    expect(nearestRank([1, 2, 3, 4, 5], 50)).toBe(3)
    expect(nearestRank(Array.from({ length: 20 }, (_, index) => index + 1), 95)).toBe(19)
    expect(nearestRank([5], 95)).toBe(5)
    expect(nearestRank([1, 2, 3], 100)).toBe(3)
  })

  it('refuses no value, or a share outside 0 to 100', () => {
    for (const [values, percent] of [
      [[], 50],
      [
        [1],
        0,
      ],
      [
        [1],
        101,
      ],
    ] as const) expect(() => nearestRank(values, percent)).toThrow(RangeError)
  })
})

describe('mean', () => {
  it('is the sum over the count, exactly 1 for values that are all 1 and exactly 0 for all 0', () => {
    expect(mean([0, 1])).toBe(0.5)
    expect(mean([1, 1, 1])).toBe(1)
    expect(mean([0, 0, 0])).toBe(0)
    expect(mean([5])).toBe(5)
  })

  it('refuses no value', () => {
    expect(() => mean([])).toThrow(RangeError)
  })
})
