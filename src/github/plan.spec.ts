import { describe, expect, it } from 'vitest'
import type { ActionComment } from '../report/payload.ts'
import { planComments } from './plan.ts'
import type { PlanInput } from './plan.ts'

type Candidate = PlanInput['candidates'][number]

/** A finding's comment on `src/a.ts` line 10, which the files below list as commentable. */
function candidate(fingerprint: string, overrides: Partial<ActionComment> = {}, gating = false): Candidate {
  return {
    comment: {
      fingerprint,
      profile: 'security',
      confidence: 'high',
      path: 'src/a.ts',
      line: 10,
      side: 'RIGHT',
      subject: 'line',
      body: `body of ${fingerprint}`,
      ...overrides,
    },
    gating,
  }
}

const FILES: ReadonlyMap<string, ReadonlySet<number>> = new Map([
  [
    'src/a.ts',
    new Set([10, 11, 12]),
  ],
  [
    'src/b.ts',
    new Set([1, 2]),
  ],
  [
    'src/empty.ts',
    new Set<number>(),
  ],
])

/** A plan input with the cap out of the way, every comment wanted and nothing posted yet. */
function input(candidates: readonly Candidate[], overrides: Partial<PlanInput> = {}): PlanInput {
  return {
    candidates,
    unplaced: 0,
    posted: new Set(),
    files: FILES,
    comments: 'both',
    maxComments: 25,
    ...overrides,
  }
}

const fingerprints = (comments: readonly ActionComment[]): string[] => comments.map(comment => comment.fingerprint)

describe('planComments', () => {
  it('posts a finding on a commentable line in the review', () => {
    const plan = planComments(input([
      candidate('a'),
    ]))
    expect(fingerprints(plan.review)).toEqual(['a'])
    expect(plan.onFile).toEqual([])
    expect(plan.counts).toEqual({
      inReview: 1,
      onFile: 0,
      alreadyPosted: 0,
      summaryAlone: 0,
    })
  })

  it('counts a fingerprint already posted and posts it no more, whatever a filter says', () => {
    const posted = new Set(['a'])
    const outsideProfile = candidate('a', { profile: 'style' })
    const outsideConfidence = candidate('a', { confidence: 'low' })
    const outsideFiles = candidate('a', { path: 'src/unlisted.ts' })
    const onceMore = (extra: Partial<PlanInput>, one: Candidate): ReturnType<typeof planComments> => planComments(input([one], { posted, ...extra }))
    const expected = {
      inReview: 0,
      onFile: 0,
      alreadyPosted: 1,
      summaryAlone: 0,
    }

    expect(onceMore({
      profiles: new Set(['security']),
    }, outsideProfile).counts).toEqual(expected)
    expect(onceMore({
      confidences: new Set(['high']),
    }, outsideConfidence).counts).toEqual(expected)
    expect(onceMore({ comments: 'summary' }, candidate('a')).counts).toEqual(expected)
    expect(onceMore({}, outsideFiles).counts).toEqual(expected)
    expect(onceMore({ maxComments: 0 }, candidate('a')).counts).toEqual(expected)
    for (const plan of [
      onceMore({}, candidate('a')),
      onceMore({}, outsideFiles),
    ]) {
      expect(plan.review).toEqual([])
      expect(plan.onFile).toEqual([])
    }
  })

  it('does not count a fingerprint already posted as a finding to post, nor give it a place under the cap', () => {
    const plan = planComments(input([
      candidate('a'),
      candidate('b'),
      candidate('c'),
    ], {
      posted: new Set(['a']),
      maxComments: 2,
    }))
    expect(fingerprints(plan.review)).toEqual(['b', 'c'])
    expect(plan.counts).toEqual({
      inReview: 2,
      onFile: 0,
      alreadyPosted: 1,
      summaryAlone: 0,
    })
  })

  it('leaves in the summary alone a finding of a profile the filter does not name', () => {
    const plan = planComments(input([
      candidate('a', { profile: 'security' }),
      candidate('b', { profile: 'style' }),
    ], {
      profiles: new Set(['style']),
    }))
    expect(fingerprints(plan.review)).toEqual(['b'])
    expect(plan.counts).toEqual({
      inReview: 1,
      onFile: 0,
      alreadyPosted: 0,
      summaryAlone: 1,
    })
  })

  it('leaves in the summary alone a finding of a confidence the filter does not name', () => {
    const plan = planComments(input([
      candidate('a', { confidence: 'high' }),
      candidate('b', { confidence: 'unreviewed' }),
      candidate('c', { confidence: 'low' }),
    ], {
      confidences: new Set(['unreviewed', 'low']),
    }))
    expect(fingerprints(plan.review)).toEqual(['b', 'c'])
    expect(plan.counts.summaryAlone).toBe(1)
  })

  it('holds a finding to both filters at once', () => {
    const plan = planComments(input([
      candidate('a', { profile: 'security', confidence: 'high' }),
      candidate('b', { profile: 'security', confidence: 'low' }),
      candidate('c', { profile: 'style', confidence: 'high' }),
    ], {
      profiles: new Set(['security']),
      confidences: new Set(['high']),
    }))
    expect(fingerprints(plan.review)).toEqual(['a'])
    expect(plan.counts.summaryAlone).toBe(2)
  })

  it('takes a filter that names nothing as one that lets nothing through', () => {
    const plan = planComments(input([
      candidate('a'),
    ], {
      profiles: new Set(),
    }))
    expect(plan.review).toEqual([])
    expect(plan.counts.summaryAlone).toBe(1)
  })

  it('posts no comment under summary, and leaves every finding in the summary alone', () => {
    const plan = planComments(input([
      candidate('a'),
      candidate('b', { subject: 'file' }),
    ], { comments: 'summary' }))
    expect(plan.review).toEqual([])
    expect(plan.onFile).toEqual([])
    expect(plan.counts).toEqual({
      inReview: 0,
      onFile: 0,
      alreadyPosted: 0,
      summaryAlone: 2,
    })
  })

  it('plans under lines as under both', () => {
    const candidates = [
      candidate('a'),
      candidate('b', { subject: 'file' }),
      candidate('c', { path: 'src/unlisted.ts' }),
    ]
    expect(planComments(input(candidates, { comments: 'lines' }))).toEqual(planComments(input(candidates, { comments: 'both' })))
  })

  it('leaves in the summary alone a finding of a file the pull request does not list', () => {
    const plan = planComments(input([
      candidate('a', { path: 'src/unlisted.ts' }),
    ]))
    expect(plan.review).toEqual([])
    expect(plan.onFile).toEqual([])
    expect(plan.counts).toEqual({
      inReview: 0,
      onFile: 0,
      alreadyPosted: 0,
      summaryAlone: 1,
    })
  })

  it('gives a finding of an unlisted file no place under the cap', () => {
    const plan = planComments(input([
      candidate('a', { path: 'src/unlisted.ts' }),
      candidate('b'),
      candidate('c'),
    ], { maxComments: 2 }))
    expect(fingerprints(plan.review)).toEqual(['b', 'c'])
    expect(plan.counts.summaryAlone).toBe(1)
  })

  it('puts a gating finding before a high one', () => {
    const plan = planComments(input([
      candidate('high', { confidence: 'high' }),
      candidate('gating-low', { confidence: 'low' }, true),
    ]))
    expect(fingerprints(plan.review)).toEqual(['gating-low', 'high'])
  })

  it('orders the gating findings by level, then by the payload\'s order', () => {
    const plan = planComments(input([
      candidate('gating-low', { confidence: 'low' }, true),
      candidate('gating-medium-1', { confidence: 'medium' }, true),
      candidate('high', { confidence: 'high' }),
      candidate('gating-medium-2', { confidence: 'medium' }, true),
      candidate('gating-high', { confidence: 'high' }, true),
    ]))
    expect(fingerprints(plan.review)).toEqual([
      'gating-high',
      'gating-medium-1',
      'gating-medium-2',
      'gating-low',
      'high',
    ])
  })

  it('orders the rest high, unreviewed, medium, then low, and keeps the payload\'s order among equals', () => {
    const plan = planComments(input([
      candidate('low-1', { confidence: 'low' }),
      candidate('medium-1', { confidence: 'medium' }),
      candidate('unreviewed-1', { confidence: 'unreviewed' }),
      candidate('high-1', { confidence: 'high' }),
      candidate('low-2', { confidence: 'low' }),
      candidate('high-2', { confidence: 'high' }),
      candidate('medium-2', { confidence: 'medium' }),
      candidate('unreviewed-2', { confidence: 'unreviewed' }),
    ]))
    expect(fingerprints(plan.review)).toEqual([
      'high-1',
      'high-2',
      'unreviewed-1',
      'unreviewed-2',
      'medium-1',
      'medium-2',
      'low-1',
      'low-2',
    ])
  })

  it('keeps the first maxComments in that order and counts the rest in the summary alone', () => {
    const plan = planComments(input([
      candidate('low', { confidence: 'low' }),
      candidate('high', { confidence: 'high' }),
      candidate('gating', { confidence: 'medium' }, true),
      candidate('medium', { confidence: 'medium' }),
    ], { maxComments: 2 }))
    expect(fingerprints(plan.review)).toEqual(['gating', 'high'])
    expect(plan.counts).toEqual({
      inReview: 2,
      onFile: 0,
      alreadyPosted: 0,
      summaryAlone: 2,
    })
  })

  it('holds the review and the comments on files to one cap', () => {
    const plan = planComments(input([
      candidate('line'),
      candidate('file', { subject: 'file' }),
      candidate('extra'),
    ], { maxComments: 2 }))
    expect(fingerprints(plan.review)).toEqual(['line'])
    expect(fingerprints(plan.onFile)).toEqual(['file'])
    expect(plan.counts).toEqual({
      inReview: 1,
      onFile: 1,
      alreadyPosted: 0,
      summaryAlone: 1,
    })
  })

  it('counts a filtered finding in the summary alone before the cap, so it takes no place', () => {
    const plan = planComments(input([
      candidate('style', { profile: 'style' }),
      candidate('a'),
      candidate('b'),
    ], {
      maxComments: 2,
      profiles: new Set(['security']),
    }))
    expect(fingerprints(plan.review)).toEqual(['a', 'b'])
    expect(plan.counts.summaryAlone).toBe(1)
  })

  it.each([0, -1, Number.NaN])('posts none under a cap of %d, and counts every finding in the summary alone', (maxComments) => {
    const plan = planComments(input([
      candidate('a'),
      candidate('b'),
    ], { maxComments }))
    expect(plan.review).toEqual([])
    expect(plan.onFile).toEqual([])
    expect(plan.counts).toEqual({
      inReview: 0,
      onFile: 0,
      alreadyPosted: 0,
      summaryAlone: 2,
    })
  })

  it('puts a finding on a line that is no commentable one on its file', () => {
    const plan = planComments(input([
      candidate('a', { line: 99 }),
    ]))
    expect(plan.review).toEqual([])
    expect(fingerprints(plan.onFile)).toEqual(['a'])
    expect(plan.counts).toEqual({
      inReview: 0,
      onFile: 1,
      alreadyPosted: 0,
      summaryAlone: 0,
    })
  })

  it('puts a finding of line 0 on its file, even where the file lists a line 0', () => {
    const files = new Map([
      [
        'src/a.ts',
        new Set([0, 1, 10]),
      ],
    ])
    const plan = planComments(input([
      candidate('a', { line: 0 }),
    ], { files }))
    expect(plan.review).toEqual([])
    expect(fingerprints(plan.onFile)).toEqual(['a'])
  })

  it('puts a finding about a file on its file, whatever its line', () => {
    const plan = planComments(input([
      candidate('a', { subject: 'file', line: 10 }),
    ]))
    expect(plan.review).toEqual([])
    expect(fingerprints(plan.onFile)).toEqual(['a'])
  })

  it('puts a line finding of a file with no patch on its file', () => {
    const plan = planComments(input([
      candidate('a', { path: 'src/empty.ts' }),
    ]))
    expect(fingerprints(plan.onFile)).toEqual(['a'])
    expect(plan.counts.summaryAlone).toBe(0)
  })

  it('adds the payload\'s unplaced findings to the summary alone', () => {
    const plan = planComments(input([
      candidate('a'),
      candidate('b', { path: 'src/unlisted.ts' }),
    ], { unplaced: 3 }))
    expect(plan.counts).toEqual({
      inReview: 1,
      onFile: 0,
      alreadyPosted: 0,
      summaryAlone: 4,
    })
  })

  it('counts each finding once, in the place its rule gives it', () => {
    const candidates = [
      candidate('posted'),
      candidate('filtered', { profile: 'style' }),
      candidate('unlisted', { path: 'src/unlisted.ts' }),
      candidate('line'),
      candidate('file', { subject: 'file' }),
      candidate('capped-1'),
      candidate('capped-2'),
    ]
    const plan = planComments(input(candidates, {
      posted: new Set(['posted']),
      profiles: new Set(['security']),
      maxComments: 2,
      unplaced: 5,
    }))
    const { inReview, onFile, alreadyPosted, summaryAlone } = plan.counts
    expect(plan.counts).toEqual({
      inReview: 1,
      onFile: 1,
      alreadyPosted: 1,
      summaryAlone: 4 + 5,
    })
    expect(inReview + onFile + alreadyPosted + summaryAlone - 5).toBe(candidates.length)
    expect(inReview).toBe(plan.review.length)
    expect(onFile).toBe(plan.onFile.length)
  })

  it('changes nothing of what it is given', () => {
    const candidates = [
      candidate('low', { confidence: 'low' }),
      candidate('high', { confidence: 'high' }),
    ]
    planComments(input(candidates))
    expect(candidates.map(({ comment }) => comment.fingerprint)).toEqual(['low', 'high'])
  })

  it('plans nothing for nothing', () => {
    const plan = planComments(input([]))
    expect(plan).toEqual({
      review: [],
      onFile: [],
      counts: {
        inReview: 0,
        onFile: 0,
        alreadyPosted: 0,
        summaryAlone: 0,
      },
    })
  })
})
