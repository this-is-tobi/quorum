import { describe, expect, it } from 'vitest'
import { gapReason } from '../core/result-schema.ts'
import { inertLine } from '../core/sanitize.ts'
import type { ContextDocument, ContextReport, CoverageEntry, FoundBy, LensVote, LineTestCoverage, ProfileMeta, ProviderCalls, PublicMeta, QuorumMeta, RelatedCode, RelatedCodeMeta, RelatedDropped, RelatedExcerpt, RoleCalls, Verdict, VoteFailure } from '../core/types.ts'
import { cast, contextDocument, contextReport, coverageProfile, coverageRecord, RANGE, relatedResult, reportMeta, reportResult, SQL, UPLOAD } from '../testing/report.ts'
import { contextSummary, coverageWords, dismissedScanner, documentLine, documentLineParts, GAP_WORDS, judgedWords, modelLines, pathText, profileMetaOf, relatedBasisWords, relatedLeftOutWords, relatedReasonWords, relatedTotalsWords, relatedWords, reportLineParts, reportWords, roleLine, roleTokens, ruleCountWords, ruleWords, scannerWords, testCoverageWords, tokenWords, voteFailureWords, votesWords } from './lines.ts'
import { publicView } from './view.ts'

/** A failed vote of the lens `angle`, which failed with `failure`. */
function failed(failure: VoteFailure | null, angle = 'b'): LensVote {
  return {
    angle,
    vote: null,
    error: 'x',
    failure,
  }
}

/** A verdict of `votes`, `keptVotes` of them kept. */
function verdictOf(keptVotes: number, votes: LensVote[]): Verdict {
  return {
    ...SQL,
    keptVotes,
    totalVotes: votes.length,
    votes,
  }
}

describe('gAP_WORDS', () => {
  it('says each reason of a scanner report\'s gap in quorum\'s own words', () => {
    expect(GAP_WORDS['report-unreadable']).toBe('a scanner or coverage report could not be read')
    expect(GAP_WORDS['report-partial']).toBe('a scanner or coverage report was read in part')
    expect(GAP_WORDS['issues-capped']).toBe('more scanner issues fell on the change than the panel reviews')
  })

  it('has words for every reason a result can hold, each a line that is inert as it stands', () => {
    expect(Object.keys(GAP_WORDS).toSorted()).toEqual([...gapReason.options].toSorted())
    for (const words of Object.values(GAP_WORDS)) expect(inertLine(words)).toBe(words)
  })
})

describe('voteFailureWords', () => {
  it.each<[VoteFailure | null, string]>([
    [
      { kind: 'http', status: 503 },
      'an http 503 error',
    ],
    [
      { kind: 'http' },
      'an http error',
    ],
    [
      { kind: 'network' },
      'a network error',
    ],
    [
      { kind: 'process' },
      'a process error',
    ],
    [
      { kind: 'timeout' },
      'a timeout',
    ],
    [
      { kind: 'aborted' },
      'aborted',
    ],
    [
      { kind: 'refusal' },
      'a refusal by the model',
    ],
    [
      { kind: 'invalid-response' },
      'an invalid response',
    ],
    [
      { kind: 'unsupported' },
      'unsupported by its provider',
    ],
    [
      { kind: 'too-large' },
      'too large for its model',
    ],
    [
      { kind: 'truncated', noAnswer: 'thinking' },
      'cut off while reasoning',
    ],
    [
      { kind: 'truncated', noAnswer: 'window' },
      'cut off at the server\'s window',
    ],
    [
      { kind: 'truncated', noAnswer: 'reply' },
      'cut off',
    ],
    [
      { kind: 'truncated', noAnswer: 'empty' },
      'cut off',
    ],
    [
      { kind: 'truncated' },
      'cut off',
    ],
    [
      { kind: 'no-answer', noAnswer: 'thinking' },
      'only reasoning',
    ],
    [
      { kind: 'no-answer', noAnswer: 'empty' },
      'an empty reply',
    ],
    [
      { kind: 'no-answer', noAnswer: 'reply' },
      'no answer',
    ],
    [
      { kind: 'no-answer', noAnswer: 'window' },
      'no answer',
    ],
    [
      { kind: 'no-answer' },
      'no answer',
    ],
    [
      { kind: 'token-cap' },
      'stopped by the token cap',
    ],
    [
      { kind: 'review-deadline' },
      'stopped by the deadline',
    ],
    [
      { kind: 'interrupted' },
      'stopped by the interrupt',
    ],
    [
      { kind: 'provider-down' },
      'its provider down',
    ],
    [
      { kind: 'unusable-reply' },
      'an unreadable reply',
    ],
    [
      { kind: 'unknown' },
      'an unknown error',
    ],
    [null, 'an unknown error'],
  ])('words a vote failed with %j as %s', (failure, words) => {
    expect(voteFailureWords(failure)).toBe(words)
  })

  it('reads own data alone, and never writes a word the failure holds', () => {
    const forged = (value: unknown): string => voteFailureWords(value as VoteFailure)
    expect(forged({ kind: 'a server said so' })).toBe('an unknown error')
    expect(forged({ kind: 'constructor' })).toBe('an unknown error')
    expect(forged({ kind: '__proto__' })).toBe('an unknown error')
    expect(forged(Object.create({ kind: 'timeout' }))).toBe('an unknown error')
    expect(forged({ kind: 'http', status: '503 <b>' })).toBe('an http error')
    expect(forged({ kind: 'http', status: 5030 })).toBe('an http error')
    expect(forged({ kind: 'http', status: 503.5 })).toBe('an http error')
    expect(forged({ kind: 'truncated', noAnswer: 'a model said so' })).toBe('cut off')
    expect(forged({ kind: 'no-answer', noAnswer: 'a model said so' })).toBe('no answer')
    expect(forged(undefined)).toBe('an unknown error')
    expect(forged('timeout')).toBe('an unknown error')
  })
})

describe('votesWords', () => {
  it('writes a finding\'s failed votes after its count, each distinct word once, in lens order', () => {
    expect(votesWords(verdictOf(1, [
      cast(true),
      failed({ kind: 'truncated', noAnswer: 'thinking' }),
      cast(false),
    ]))).toBe('kept by 1 of 3 lenses, 1 vote failed: cut off while reasoning')
    expect(votesWords(verdictOf(0, [
      failed({ kind: 'timeout' }, 'a'),
      failed({ kind: 'no-answer', noAnswer: 'thinking' }, 'b'),
      failed({ kind: 'timeout' }, 'c'),
    ]))).toBe('kept by 0 of 3 lenses, 3 votes failed: a timeout, only reasoning')
    expect(votesWords(verdictOf(1, [
      failed({ kind: 'network' }),
      cast(true),
      failed({ kind: 'http', status: 503 }),
    ]))).toBe('kept by 1 of 3 lenses, 2 votes failed: a network error, an http 503 error')
  })

  it('writes the count alone when no vote failed, and an unknown error for a failed vote that records none', () => {
    expect(votesWords(verdictOf(3, [
      cast(true),
      cast(true),
      cast(true),
    ]))).toBe('kept by 3 of 3 lenses')
    expect(votesWords(verdictOf(1, [
      cast(true),
      failed(null),
      cast(false),
    ]))).toBe('kept by 1 of 3 lenses, 1 vote failed: an unknown error')
  })

  it('gives a public view\'s votes the same words', () => {
    const lacking: Verdict = {
      ...verdictOf(1, [
        cast(true),
        failed({ kind: 'truncated', noAnswer: 'window' }),
        failed({ kind: 'unusable-reply' }, 'c'),
      ]),
      confidence: undefined,
    }
    const view = publicView(reportResult({
      kept: [],
      unreviewed: [lacking],
      discarded: [],
    }))
    expect(votesWords(view.unreviewed[0])).toBe(votesWords(lacking))
    expect(votesWords(view.unreviewed[0])).toBe('kept by 1 of 3 lenses, 2 votes failed: cut off at the server\'s window, an unreadable reply')
  })
})

describe('ruleWords', () => {
  it('words a finding\'s rule, and none for a finding that cites none', () => {
    expect(ruleWords({ rule: 'tests-for-new-code' })).toBe('rule tests-for-new-code')
    expect(ruleWords({ ...SQL, rule: 'no-any' })).toBe('rule no-any')
    expect(ruleWords(SQL)).toBe('')
    expect(ruleWords({})).toBe('')
    expect(ruleWords({ rule: '' })).toBe('')
    // A report that writes the id another way, in a code span, passes its writer.
    expect(ruleWords({ rule: 'no-any' }, id => `\`${id}\``)).toBe('rule `no-any`')
    expect(ruleWords({}, id => `\`${id}\``)).toBe('')
  })
})

describe('ruleCountWords', () => {
  it('words the rules a review sent of those a profile lists, and that its research asks nothing when it did', () => {
    expect(ruleCountWords({ listed: 5, sent: 3 })).toBe('3 of 5 sent')
    expect(ruleCountWords({ listed: 5, sent: 3 }, false)).toBe('3 of 5 sent')
    expect(ruleCountWords({ listed: 5, sent: 0 }, true)).toBe('0 of 5 sent, so its research asks nothing')
    expect(ruleCountWords({ listed: 0, sent: 0 }, true)).toBe('0 of 0 sent, so its research asks nothing')
  })
})

describe('modelLines', () => {
  const served = (...models: Array<[string, number]>): Array<{ model: string, calls: number }> => models.map(([model, calls]) => ({ model, calls }))

  it.each<[string, string[], QuorumMeta['calls']]>([
    ['no call', [], {}],
    [
      'a provider that answered as the configured model',
      [],
      {
        local: {
          model: 'local-model',
          served: served(['local-model', 6]),
        },
      },
    ],
    [
      'a provider whose replies named none',
      [],
      {
        local: { model: 'local-model', served: [] },
      },
    ],
    [
      'a provider that answered as another model',
      ['models: local answered as local-model-2026, its config names local-model'],
      {
        local: {
          model: 'local-model',
          served: served(['local-model-2026', 6]),
        },
      },
    ],
    [
      'two providers, one that answered as another model and one as its own',
      ['models: research answered as gateway-alias-3, its config names gateway-alias'],
      {
        local: {
          model: 'local-model',
          served: served(['local-model', 4]),
        },
        research: {
          model: 'gateway-alias',
          served: served(['gateway-alias-3', 2]),
        },
      },
    ],
    [
      'two providers that each answered as another model',
      ['models: local answered as local-model-2026, its config names local-model; research answered as gateway-alias-3, its config names gateway-alias'],
      {
        local: {
          model: 'local-model',
          served: served(['local-model-2026', 6]),
        },
        research: {
          model: 'gateway-alias',
          served: served(['gateway-alias-3', 2]),
        },
      },
    ],
    [
      'a provider that answered as two models',
      ['warning: local answered as 2 models in this review: local-model-a in 3 call(s), local-model-b in 3'],
      {
        local: {
          model: 'local-model',
          served: served(['local-model-a', 3], ['local-model-b', 3]),
        },
      },
    ],
    [
      'a provider that answered as two models, one its own',
      ['warning: local answered as 2 models in this review: local-model in 4 call(s), local-model-b in 2'],
      {
        local: {
          model: 'local-model',
          served: served(['local-model', 4], ['local-model-b', 2]),
        },
      },
    ],
    [
      'a provider that answered as three models',
      ['warning: local answered as 3 models in this review: local-model-a in 3 call(s), local-model-b in 2, local-model-c in 1'],
      {
        local: {
          model: 'local-model',
          served: served(['local-model-a', 3], ['local-model-b', 2], ['local-model-c', 1]),
        },
      },
    ],
    [
      'a provider that answered as two models and calls by others',
      ['warning: local answered as 2 models in this review: local-model-a in 3 call(s), local-model-b in 3, and 2 call(s) by other models'],
      {
        local: {
          model: 'local-model',
          served: served(['local-model-a', 3], ['local-model-b', 3]),
          servedOthers: 2,
        },
      },
    ],
    [
      'a provider that answered as another model, and one as two',
      [
        'models: local answered as local-model-2026, its config names local-model',
        'warning: research answered as 2 models in this review: gateway-alias-3 in 2 call(s), gateway-alias-4 in 1',
      ],
      {
        local: {
          model: 'local-model',
          served: served(['local-model-2026', 6]),
        },
        research: {
          model: 'gateway-alias',
          served: served(['gateway-alias-3', 2], ['gateway-alias-4', 1]),
        },
      },
    ],
    [
      'two providers that answered as two models',
      [
        'warning: local answered as 2 models in this review: local-model-a in 3 call(s), local-model-b in 3',
        'warning: research answered as 2 models in this review: gateway-alias-3 in 2 call(s), gateway-alias-4 in 1',
      ],
      {
        local: {
          model: 'local-model',
          served: served(['local-model-a', 3], ['local-model-b', 3]),
        },
        research: {
          model: 'gateway-alias',
          served: served(['gateway-alias-3', 2], ['gateway-alias-4', 1]),
        },
      },
    ],
  ])('writes the models of %s as %j', (_label, expected, calls) => {
    expect(modelLines(calls)).toEqual(expected)
  })
})

/** What a role records of `calls` calls that spent `inputTokens` and `outputTokens`, and nothing else worth saying. */
function roleOf(calls: number, inputTokens: number, outputTokens: number): RoleCalls {
  return {
    calls,
    failed: {},
    stopped: 0,
    retried: 0,
    reused: 0,
    usage: { inputTokens, outputTokens },
    callMs: { total: 0, longest: 0 },
  }
}

describe('roleLine', () => {
  /** A review's meta whose profiles ended `stages`, and whose providers made `calls`; its usage is the roles' tokens summed, as a review's is. */
  function metaOf(stages: Array<ProfileMeta['stages']>, calls: QuorumMeta['calls']): QuorumMeta {
    const base = reportMeta()
    const roles = Object.values(calls).flatMap(record => [record.research, record.vote]).filter(role => role !== undefined)
    return {
      ...base,
      usage: {
        inputTokens: roles.reduce((sum, role) => sum + role.usage.inputTokens, 0),
        outputTokens: roles.reduce((sum, role) => sum + role.usage.outputTokens, 0),
      },
      calls,
      profiles: Object.fromEntries(stages.map((ended, index) => [
        index === 0
          ? 'security'
          : `profile-${index}`,
        { ...base.profiles.security, stages: ended },
      ])),
    }
  }
  const both: Pick<ProviderCalls, 'research' | 'vote'> = {
    research: roleOf(3, 3600, 2700),
    vote: roleOf(3, 1200, 450),
  }
  const ENDED = { research: 250_000, dedup: 3000, panel: 1_805_000 }

  it.each<[string, string | undefined, QuorumMeta | PublicMeta]>([
    [
      'a full result with both roles',
      'by role: research 4m10s, 3 call(s), 3.60k tokens in and 2.70k out; panel 30m05s, 3 vote(s), 1.20k in and 450 out',
      metaOf([ENDED], {
        p: { model: 'm', served: [], ...both },
      }),
    ],
    [
      'a full result whose panel made no call',
      'by role: research 4m10s, 3 call(s), 3.60k tokens in and 2.70k out; panel 0.0s',
      metaOf([
        { research: 250_000, panel: 0 },
      ], {
        p: { model: 'm', served: [], research: both.research },
      }),
    ],
    [
      'a public view',
      'by role: research 4m10s; panel 30m05s',
      publicView(reportResult({
        meta: metaOf([ENDED], {
          p: { model: 'm', served: [], ...both },
        }),
      })).meta,
    ],
    [
      'a full result whose stages ended and whose providers made no call',
      'by role: research 4m10s; panel 30m05s',
      metaOf([ENDED], {}),
    ],
    [
      'a full result whose panel never ended, though its votes made calls',
      'by role: research 4m10s, 3 call(s), 3.60k tokens in and 2.70k out',
      metaOf([
        { research: 250_000 },
      ], {
        p: { model: 'm', served: [], ...both },
      }),
    ],
    [
      'a full result whose research never ended',
      'by role: panel 30m05s, 3 vote(s), 1.20k in and 450 out',
      metaOf([
        { panel: 1_805_000 },
      ], {
        p: { model: 'm', served: [], ...both },
      }),
    ],
    [
      'a full result whose calls reported no usage, which is no spend of zero',
      'by role: research 4m10s, 3 call(s); panel 30m05s, 3 vote(s)',
      metaOf([ENDED], {
        p: {
          model: 'm',
          served: [],
          research: roleOf(3, 0, 0),
          vote: roleOf(3, 0, 0),
        },
      }),
    ],
    [
      'a full result whose research reported usage and whose votes did not',
      'by role: research 4m10s, 3 call(s), 3.60k tokens in and 2.70k out; panel 30m05s, 3 vote(s)',
      metaOf([ENDED], {
        p: {
          model: 'm',
          served: [],
          research: both.research,
          vote: roleOf(3, 0, 0),
        },
      }),
    ],
    [
      'a result of a blank diff',
      undefined,
      metaOf([{}], {}),
    ],
    [
      'a result that kept a dedup time alone',
      undefined,
      metaOf([
        { dedup: 3000 },
      ], {
        p: { model: 'm', served: [], ...both },
      }),
    ],
    [
      'two profiles, which run at once, so a role takes the longest of their times',
      'by role: research 4m10s, 3 call(s), 3.60k tokens in and 2.70k out; panel 33m20s, 3 vote(s), 1.20k in and 450 out',
      metaOf([
        { research: 100_000, panel: 2_000_000 },
        { research: 250_000, panel: 1_805_000 },
      ], {
        p: { model: 'm', served: [], ...both },
      }),
    ],
    [
      'two providers, whose calls of a role are summed',
      'by role: research 4m10s, 5 call(s), 4.00k tokens in and 2.80k out; panel 30m05s, 3 vote(s), 1.20k in and 450 out',
      metaOf([ENDED], {
        p: { model: 'm', served: [], ...both },
        q: {
          model: 'n',
          served: [],
          research: roleOf(2, 400, 100),
        },
      }),
    ],
  ])('writes the by-role line of %s as %j', (_label, expected, meta) => {
    expect(roleLine(meta)).toBe(expected)
  })
})

describe('roleTokens', () => {
  it.each<[string, string, QuorumMeta['calls']]>([
    ['no call', '', {}],
    [
      'a provider that made no record of a role',
      '',
      {
        p: { model: 'm', served: [] },
      },
    ],
    [
      'research alone',
      'research 1.20M in and 80.0k out',
      {
        p: {
          model: 'm',
          served: [],
          research: roleOf(226, 1_200_000, 80_000),
        },
      },
    ],
    [
      'votes alone',
      'votes 150k in and 50.0k out',
      {
        p: {
          model: 'm',
          served: [],
          vote: roleOf(678, 150_000, 50_000),
        },
      },
    ],
    [
      'both roles',
      'research 1.20M in and 80.0k out, votes 150k in and 50.0k out',
      {
        p: {
          model: 'm',
          served: [],
          research: roleOf(226, 1_200_000, 80_000),
          vote: roleOf(678, 150_000, 50_000),
        },
      },
    ],
    [
      'two providers, summed by role',
      'research 1.50M in and 100k out, votes 150k in and 50.0k out',
      {
        p: {
          model: 'm',
          served: [],
          research: roleOf(226, 1_200_000, 80_000),
        },
        q: {
          model: 'n',
          served: [],
          research: roleOf(10, 300_000, 20_000),
          vote: roleOf(678, 150_000, 50_000),
        },
      },
    ],
    [
      'a role whose calls reported no usage, which is no spend of zero',
      '',
      {
        p: {
          model: 'm',
          served: [],
          research: roleOf(4, 0, 0),
          vote: roleOf(4, 0, 0),
        },
      },
    ],
    [
      'a role whose calls the store answered',
      'votes 150k in and 50.0k out',
      {
        p: {
          model: 'm',
          served: [],
          research: {
            ...roleOf(4, 0, 0),
            reused: 4,
          },
          vote: roleOf(678, 150_000, 50_000),
        },
      },
    ],
    [
      'two providers, one whose calls reported no usage',
      'research 300k in and 20.0k out',
      {
        p: {
          model: 'm',
          served: [],
          research: roleOf(226, 0, 0),
        },
        q: {
          model: 'n',
          served: [],
          research: roleOf(10, 300_000, 20_000),
        },
      },
    ],
  ])('writes the tokens of %s as %j', (_label, expected, calls) => {
    expect(roleTokens(calls)).toBe(expected)
  })
})

describe('coverageWords', () => {
  it('counts the files no research read apart from the others it did not review', () => {
    expect(coverageWords([
      { file: 'a.png', status: 'unreviewed', reason: 'binary' },
      { file: 'b.js', status: 'unreviewed', reason: 'not-researched' },
    ], [])).toBe('0 of 2 files reviewed, 1 not, 1 not researched')
    expect(coverageWords([
      { file: 'a.js', status: 'unreviewed', reason: 'not-researched' },
      { file: 'b.js', status: 'unreviewed', reason: 'not-researched' },
      { file: 'c.js', status: 'excluded' },
    ], [
      { file: 'c.js', reason: 'excluded' },
    ])).toBe('0 of 3 files reviewed, 2 not researched, 1 excluded')
  })

  it('counts the files a profile\'s paths leave out apart from the ones the review excluded', () => {
    const coverage: CoverageEntry[] = [
      { file: '.github/workflows/ci.yml', status: 'reviewed' },
      { file: 'src/a.js', status: 'excluded' },
      { file: 'img.png', status: 'excluded' },
      { file: 'package-lock.json', status: 'excluded' },
    ]
    expect(coverageWords(coverage, [
      { file: 'img.png', reason: 'binary' },
      { file: 'package-lock.json', reason: 'excluded' },
    ])).toBe('1 of 4 files reviewed, 1 excluded, 2 outside its paths')
    expect(coverageWords(coverage.slice(1, 2), [])).toBe('0 of 1 file reviewed, 1 outside its paths')
  })

  it('words a review\'s coverage as it always did', () => {
    expect(coverageWords([
      { file: 'a.js', status: 'reviewed' },
      {
        file: 'b.js',
        status: 'partial',
        left: [
          { start: 1, end: 2, reason: 'token-cap' },
        ],
      },
      { file: 'c.png', status: 'unreviewed', reason: 'binary' },
      { file: 'd.js', status: 'excluded' },
    ], [
      { file: 'd.js', reason: 'excluded' },
    ])).toBe('1 of 4 files reviewed, 1 in part, 1 not, 1 excluded')
    expect(coverageWords([], [])).toBe('the diff holds no file')
  })
})

describe('judgedWords', () => {
  it('words a judgment', () => {
    expect(judgedWords({ findings: 1 })).toBe('the panel voted on 1 given finding, and no research read the change, so no file of it is reviewed')
    expect(judgedWords({ findings: 2 })).toBe('the panel voted on 2 given findings, and no research read the change, so no file of it is reviewed')
    expect(inertLine(judgedWords({ findings: 2 }))).toBe(judgedWords({ findings: 2 }))
  })
})

describe('tokenWords', () => {
  it.each<[number, string]>([
    [999, '999'],
    [1234, '1.23k'],
    [12_345, '12.3k'],
    [812_000, '812k'],
    [9_864_619, '9.86M'],
  ])('writes %s tokens as %s', (tokens, words) => {
    expect(tokenWords(tokens)).toBe(words)
  })
})

/** The commit a review reads documents from, in the full form a record holds: its short id is `1f3a9c2`. */
const COMMIT = '1f3a9c2'.padEnd(40, 'a')

/** The hash of a file's text, in the full form a record holds: its first 12 digits are `3f2a9c1d0b7e`. */
const HASH = '3f2a9c1d0b7e'.padEnd(64, '0')

/** A repository document `changes` replaces fields of: the guidelines of `security` at `docs/threat-model.md`, read at `COMMIT`. */
function repositoryDocument(changes: Partial<ContextDocument> = {}): ContextDocument {
  return contextDocument({
    origin: 'repository',
    path: 'docs/threat-model.md',
    commit: COMMIT,
    sha256: HASH,
    ...changes,
  })
}

describe('documentLine', () => {
  it.each<[string, string, ContextDocument]>([
    [
      'the profile\'s own text',
      'context: security guidelines of the profile, 1830 bytes',
      contextDocument(),
    ],
    [
      'a file, with the first 12 digits of its hash',
      'context: naming guidelines from a file, sha256 3f2a9c1d0b7e, 4100 bytes',
      contextDocument({
        profile: 'naming',
        origin: 'config',
        sha256: HASH,
        bytes: 4100,
      }),
    ],
    [
      'a config\'s text, with no hash',
      'context: naming do-not-report text written in the config, 12 bytes',
      contextDocument({
        profile: 'naming',
        kind: 'do-not-report',
        origin: 'config',
        bytes: 12,
      }),
    ],
    [
      'the repository, with its path and the commit\'s first 7 characters',
      'context: security guidelines "docs/threat-model.md" at 1f3a9c2, 1830 bytes',
      repositoryDocument(),
    ],
    [
      'the repository, a do-not-report text',
      'context: naming do-not-report text ".github/skip.md" at 1f3a9c2, 40 bytes',
      repositoryDocument({
        profile: 'naming',
        kind: 'do-not-report',
        path: '.github/skip.md',
        bytes: 40,
      }),
    ],
    [
      'the repository, optional and not found',
      'context: naming do-not-report text "REVIEW-skip.md" at 1f3a9c2: missing, and optional',
      repositoryDocument({
        profile: 'naming',
        kind: 'do-not-report',
        path: 'REVIEW-skip.md',
        sha256: undefined,
        status: 'missing',
        bytes: 0,
      }),
    ],
    [
      'a text that held nothing once cleaned',
      'context: security guidelines of the profile, 0 bytes',
      contextDocument({ bytes: 0 }),
    ],
    [
      'a file the cleaner removed hidden characters and a comment from',
      'context: naming guidelines from a file, sha256 3f2a9c1d0b7e, 4100 bytes; the cleaner removed 3 hidden character(s) and 1 comment(s)',
      contextDocument({
        profile: 'naming',
        origin: 'config',
        sha256: HASH,
        bytes: 4100,
        removed: { characters: 3, comments: 1, entities: 0 },
      }),
    ],
    [
      'a text the cleaner removed all three kinds from',
      'context: security guidelines of the profile, 1830 bytes; the cleaner removed 2 hidden character(s), 1 comment(s) and 4 character reference(s)',
      contextDocument({
        removed: { characters: 2, comments: 1, entities: 4 },
      }),
    ],
    [
      'a text the cleaner removed hidden characters alone from',
      'context: security guidelines of the profile, 1830 bytes; the cleaner removed 1 hidden character(s)',
      contextDocument({
        removed: { characters: 1, comments: 0, entities: 0 },
      }),
    ],
    [
      'a text the cleaner removed comments alone from',
      'context: security guidelines of the profile, 1830 bytes; the cleaner removed 5 comment(s)',
      contextDocument({
        removed: { characters: 0, comments: 5, entities: 0 },
      }),
    ],
    [
      'a text the cleaner removed character references alone from',
      'context: security guidelines of the profile, 1830 bytes; the cleaner removed 7 character reference(s)',
      contextDocument({
        removed: { characters: 0, comments: 0, entities: 7 },
      }),
    ],
    [
      'a text the cleaner removed comments and character references from',
      'context: security guidelines of the profile, 1830 bytes; the cleaner removed 1 comment(s) and 2 character reference(s)',
      contextDocument({
        removed: { characters: 0, comments: 1, entities: 2 },
      }),
    ],
    [
      'a rules document of the profile',
      'context: naming rules of the profile, 2 rule(s)',
      contextDocument({
        profile: 'naming',
        kind: 'rules',
        bytes: 120,
        rules: 2,
      }),
    ],
    [
      'a rule written in the config, with no hash',
      'context: naming rules written in the config, 1 rule(s)',
      contextDocument({
        profile: 'naming',
        kind: 'rules',
        origin: 'config',
        bytes: 60,
        rules: 1,
      }),
    ],
    [
      'a rules file, with the first 12 digits of its hash',
      'context: naming rules from a file, sha256 3f2a9c1d0b7e, 3 rule(s)',
      contextDocument({
        profile: 'naming',
        kind: 'rules',
        origin: 'config',
        sha256: HASH,
        bytes: 400,
        rules: 3,
      }),
    ],
    [
      'a rules file of the repository, with its path and the commit\'s first 7 characters',
      'context: naming rules ".quorum/rules.yaml" at 1f3a9c2, 4 rule(s)',
      repositoryDocument({
        profile: 'naming',
        kind: 'rules',
        path: '.quorum/rules.yaml',
        bytes: 500,
        rules: 4,
      }),
    ],
    [
      'a rules file that holds no rule',
      'context: naming rules from a file, sha256 3f2a9c1d0b7e, 0 rule(s)',
      contextDocument({
        profile: 'naming',
        kind: 'rules',
        origin: 'config',
        sha256: HASH,
        bytes: 0,
        rules: 0,
      }),
    ],
    [
      'a rules file of the repository, optional and not found',
      'context: naming rules ".quorum/rules.yaml" at 1f3a9c2: missing, and optional',
      repositoryDocument({
        profile: 'naming',
        kind: 'rules',
        path: '.quorum/rules.yaml',
        sha256: undefined,
        status: 'missing',
        bytes: 0,
        rules: 0,
      }),
    ],
    [
      'a rules file the cleaner removed a comment from',
      'context: naming rules from a file, sha256 3f2a9c1d0b7e, 3 rule(s); the cleaner removed 1 comment(s)',
      contextDocument({
        profile: 'naming',
        kind: 'rules',
        origin: 'config',
        sha256: HASH,
        bytes: 400,
        rules: 3,
        removed: { characters: 0, comments: 1, entities: 0 },
      }),
    ],
  ])('writes a document of %s as %j', (_name, line, record) => {
    expect(documentLine(record)).toBe(line)
  })

  it('writes a repository path as JSON, cut at 100 code points, and a path with a quote or a space whole', () => {
    expect(documentLine(repositoryDocument({ path: `${'d/'.repeat(60)}x.md` }))).toBe(`context: security guidelines "${'d/'.repeat(50)}…" at 1f3a9c2, 1830 bytes`)
    expect(documentLine(repositoryDocument({ path: 'my "rules" file.md' }))).toBe('context: security guidelines "my \\"rules\\" file.md" at 1f3a9c2, 1830 bytes')
  })
})

describe('documentLineParts', () => {
  it('splits a document\'s line into a head that holds its place whole and a tail, which read back as the line', () => {
    const cleaned = { characters: 3, comments: 1, entities: 0 }
    const missing = repositoryDocument({
      path: 'REVIEW-skip.md',
      sha256: undefined,
      status: 'missing',
      bytes: 0,
    })
    expect(documentLineParts(repositoryDocument({ removed: cleaned }))).toEqual({
      head: 'context: security guidelines "docs/threat-model.md" at 1f3a9c2,',
      tail: '1830 bytes; the cleaner removed 3 hidden character(s) and 1 comment(s)',
    })
    expect(documentLineParts(missing)).toEqual({
      head: 'context: security guidelines "REVIEW-skip.md" at 1f3a9c2:',
      tail: 'missing, and optional',
    })
    expect(documentLineParts(contextDocument({ origin: 'config', sha256: HASH }))).toEqual({
      head: 'context: security guidelines from a file, sha256 3f2a9c1d0b7e,',
      tail: '1830 bytes',
    })
    expect(documentLineParts(contextDocument({
      profile: 'naming',
      kind: 'rules',
      origin: 'config',
      sha256: HASH,
      rules: 3,
    }))).toEqual({
      head: 'context: naming rules from a file, sha256 3f2a9c1d0b7e,',
      tail: '3 rule(s)',
    })
    for (const record of [
      contextDocument(),
      repositoryDocument({ removed: cleaned }),
      missing,
    ]) {
      const { head, tail } = documentLineParts(record)
      expect(`${head} ${tail}`).toBe(documentLine(record))
    }
  })
})

describe('contextSummary', () => {
  it('writes one summary line per profile, the kinds it read, the missing and the cleaned', () => {
    const security = contextDocument({ bytes: 1830 })
    const naming = contextDocument({
      profile: 'naming',
      origin: 'config',
      sha256: HASH,
      bytes: 4100,
      removed: { characters: 3, comments: 1, entities: 0 },
    })
    const skipped = repositoryDocument({
      profile: 'naming',
      kind: 'do-not-report',
      path: 'REVIEW-skip.md',
      sha256: undefined,
      status: 'missing',
      bytes: 0,
    })
    expect(contextSummary({
      documents: [security, naming, skipped],
      reports: [],
    })).toEqual([
      'context: security: guidelines 1830 bytes',
      'context: naming: guidelines 4100 bytes, 1 optional document(s) missing, hidden text removed from 1',
    ])
    // The bytes of a kind add up, the kinds come guidelines first, and each document the cleaner touched counts once.
    expect(contextSummary({
      documents: [
        contextDocument({
          bytes: 100,
          removed: { characters: 2, comments: 2, entities: 2 },
        }),
        repositoryDocument({
          bytes: 250,
          removed: { characters: 1, comments: 0, entities: 0 },
        }),
        contextDocument({ kind: 'do-not-report', bytes: 40 }),
        repositoryDocument({ kind: 'do-not-report', bytes: 60 }),
        repositoryDocument({
          kind: 'do-not-report',
          path: 'b.md',
          status: 'missing',
          bytes: 0,
          sha256: undefined,
        }),
        repositoryDocument({
          kind: 'do-not-report',
          path: 'c.md',
          status: 'missing',
          bytes: 0,
          sha256: undefined,
        }),
      ],
      reports: [],
    })).toEqual(['context: security: guidelines 350 bytes, do-not-report text 100 bytes, 2 optional document(s) missing, hidden text removed from 2'])
    // A profile whose documents were all missing has its missing count alone, and the profiles come in the order their documents do.
    expect(contextSummary({
      documents: [
        skipped,
        security,
      ],
      reports: [],
    })).toEqual([
      'context: naming: 1 optional document(s) missing',
      'context: security: guidelines 1830 bytes',
    ])
    // A document that held nothing once cleaned is still a document read.
    expect(contextSummary({
      documents: [
        contextDocument({ bytes: 0 }),
      ],
      reports: [],
    })).toEqual(['context: security: guidelines 0 bytes'])
    expect(contextSummary({ documents: [], reports: [] })).toEqual([])
  })

  /** A rules document of `profile`: its entries as the rules block holds them. */
  function rulesDocument(profile: string, changes: Partial<ContextDocument> = {}): ContextDocument {
    return contextDocument({
      profile,
      kind: 'rules',
      origin: 'config',
      bytes: 120,
      rules: 2,
      ...changes,
    })
  }

  it('names the rules a profile sent of those it lists, after the kinds of text it read and before the missing and the cleaned', () => {
    const naming = contextDocument({ profile: 'naming', bytes: 4100 })
    expect(contextSummary({
      documents: [
        naming,
        rulesDocument('naming'),
        rulesDocument('naming', { rules: 3 }),
      ],
      reports: [],
    }, {
      naming: {
        rules: { listed: 5, sent: 3 },
      },
    })).toEqual(['context: naming: guidelines 4100 bytes, rules 3 of 5 sent'])
    // The kinds come guidelines, do-not-report text, then rules, whatever order the documents are in.
    expect(contextSummary({
      documents: [
        rulesDocument('naming'),
        contextDocument({ profile: 'naming', kind: 'do-not-report', bytes: 40 }),
        naming,
        repositoryDocument({
          profile: 'naming',
          kind: 'rules',
          path: '.quorum/rules.yaml',
          status: 'missing',
          sha256: undefined,
          bytes: 0,
          rules: 0,
        }),
        contextDocument({
          profile: 'naming',
          bytes: 9,
          removed: { characters: 1, comments: 0, entities: 0 },
        }),
      ],
      reports: [],
    }, {
      naming: {
        rules: { listed: 2, sent: 2 },
      },
    })).toEqual(['context: naming: guidelines 4109 bytes, do-not-report text 40 bytes, rules 2 of 2 sent, 1 optional document(s) missing, hidden text removed from 1'])
    // Each profile has its own counts, and a profile that sent none of its rules says so.
    expect(contextSummary({
      documents: [
        naming,
        rulesDocument('naming'),
        contextDocument(),
        rulesDocument('security'),
      ],
      reports: [],
    }, {
      naming: {
        rules: { listed: 2, sent: 0 },
      },
      security: {
        rules: { listed: 1, sent: 1 },
      },
    })).toEqual([
      'context: naming: guidelines 4100 bytes, rules 0 of 2 sent',
      'context: security: guidelines 1830 bytes, rules 1 of 1 sent',
    ])
  })

  it('joins the rules of a profile with no text read as it joins any first part, with no leading comma', () => {
    expect(contextSummary({
      documents: [
        rulesDocument('naming'),
      ],
      reports: [],
    }, {
      naming: {
        rules: { listed: 5, sent: 3 },
      },
    })).toEqual(['context: naming: rules 3 of 5 sent'])
    expect(contextSummary({
      documents: [
        rulesDocument('naming', {
          removed: { characters: 0, comments: 2, entities: 0 },
        }),
        repositoryDocument({
          profile: 'naming',
          kind: 'do-not-report',
          path: 'REVIEW-skip.md',
          status: 'missing',
          sha256: undefined,
          bytes: 0,
        }),
      ],
      reports: [],
    }, {
      naming: {
        rules: { listed: 5, sent: 3 },
      },
    })).toEqual(['context: naming: rules 3 of 5 sent, 1 optional document(s) missing, hidden text removed from 1'])
  })

  it('says that a profile\'s research asks nothing in its rules part, whether it lists rules or none, with a line of its own when it has no document', () => {
    const naming = contextDocument({ profile: 'naming', bytes: 4100 })
    const asks = (listed: number, sent = 0): { rules: { listed: number, sent: number }, asksNothing: true } => ({
      rules: { listed, sent },
      asksNothing: true,
    })
    // It lists rules and none applies, beside the text it read.
    expect(contextSummary({
      documents: [
        naming,
        rulesDocument('naming'),
      ],
      reports: [],
    }, {
      naming: asks(5),
    })).toEqual(['context: naming: guidelines 4100 bytes, rules 0 of 5 sent, so its research asks nothing'])
    // The clause ends the rules part, which the missing and the cleaned follow.
    expect(contextSummary({
      documents: [
        rulesDocument('naming', {
          removed: { characters: 0, comments: 1, entities: 0 },
        }),
        repositoryDocument({
          profile: 'naming',
          kind: 'do-not-report',
          path: 'REVIEW-skip.md',
          status: 'missing',
          sha256: undefined,
          bytes: 0,
        }),
      ],
      reports: [],
    }, {
      naming: asks(2),
    })).toEqual(['context: naming: rules 0 of 2 sent, so its research asks nothing, 1 optional document(s) missing, hidden text removed from 1'])
    // It requires a rule and lists none, with no document at all: a line of its own, after the lines of the profiles that have a document.
    expect(contextSummary({ documents: [], reports: [] }, {
      naming: asks(0),
    })).toEqual(['context: naming: rules 0 of 0 sent, so its research asks nothing'])
    expect(contextSummary({
      documents: [
        contextDocument(),
      ],
      reports: [],
    }, {
      strict: asks(0),
      security: {
        rules: { listed: 0, sent: 0 },
      },
      naming: asks(0),
    })).toEqual([
      'context: security: guidelines 1830 bytes',
      'context: strict: rules 0 of 0 sent, so its research asks nothing',
      'context: naming: rules 0 of 0 sent, so its research asks nothing',
    ])
    // A profile that lists no rule and requires none, and one with no entry, has no line of its own, and a name the object inherits reads as none.
    expect(contextSummary({ documents: [], reports: [] }, {
      naming: {
        rules: { listed: 0, sent: 0 },
      },
    })).toEqual([])
    expect(contextSummary({ documents: [], reports: [] }, {})).toEqual([])
    expect(contextSummary({
      documents: [
        contextDocument({ profile: 'constructor' }),
      ],
      reports: [],
    }, {})).toEqual(['context: constructor: guidelines 1830 bytes'])
  })

  it('writes no rules words for a profile that lists no rule, whatever it holds, and no line for a profile with nothing to say', () => {
    const naming = contextDocument({ profile: 'naming', bytes: 4100 })
    const empty = rulesDocument('naming', { bytes: 0, rules: 0 })
    // The profile's counts say it lists none: a rules file that held none, beside text.
    expect(contextSummary({
      documents: [naming, empty],
      reports: [],
    }, {
      naming: {
        rules: { listed: 0, sent: 0 },
      },
    })).toEqual(['context: naming: guidelines 4100 bytes'])
    // No counts at all, as a caller that has none passes, say nothing of rules.
    expect(contextSummary({
      documents: [
        naming,
        rulesDocument('naming'),
      ],
      reports: [],
    })).toEqual(['context: naming: guidelines 4100 bytes'])
    // A profile whose only record is a rules file with no rule has nothing to summarize.
    expect(contextSummary({
      documents: [
        empty,
        contextDocument(),
      ],
      reports: [],
    }, {
      naming: {
        rules: { listed: 0, sent: 0 },
      },
    })).toEqual(['context: security: guidelines 1830 bytes'])
    // A name that is no profile of the counts, and one the object inherits, read as no counts.
    expect(contextSummary({
      documents: [
        contextDocument({ profile: 'constructor' }),
        rulesDocument('constructor'),
      ],
      reports: [],
    }, {})).toEqual(['context: constructor: guidelines 1830 bytes'])
  })
})

/** The counts of a report's issues, all 0 but `changes`, with `listed` the sum of the nine outcomes, as the core records them. */
function issuesOf(changes: Partial<NonNullable<ContextReport['issues']>>): NonNullable<ContextReport['issues']> {
  const counts = {
    used: 0,
    fileLevel: 0,
    held: 0,
    unmapped: 0,
    notInChange: 0,
    leftOut: 0,
    unchanged: 0,
    capped: 0,
    skipped: 0,
    unreadable: 0,
    ...changes,
  }
  const { fileLevel: _part, ...outcomes } = counts
  return {
    ...counts,
    listed: Object.values(outcomes).reduce((sum, count) => sum + count, 0),
  }
}

/** What a scanner found, as a verdict records it. */
function foundBy(changes: Partial<Extract<FoundBy, { kind: 'scanner' }>> = {}): FoundBy {
  return {
    kind: 'scanner',
    report: 0,
    scanner: 'Semgrep OSS',
    ruleId: 'javascript.lang.security.audit.sqli.node-postgres-sqli',
    level: 'error',
    ...changes,
  }
}

describe('reportWords', () => {
  const unread = (changes: Partial<ContextReport>): ContextReport => contextReport({
    status: 'unreadable',
    problems: ['missing'],
    issues: issuesOf({}),
    ...changes,
  })

  it.each<[string, ContextReport, number]>([
    [
      '1 sarif "Trivy" for security: 1 of 14 issues used (1 file-level); 13 not in the change',
      contextReport({
        scanner: 'Trivy',
        issues: issuesOf({ used: 1, fileLevel: 1, notInChange: 13 }),
      }),
      1,
    ],
    [
      '2 sarif "Semgrep OSS" for security: 1 of 3 issues used; 2 unmapped; read in part',
      contextReport({
        scanner: 'Semgrep OSS',
        status: 'partial',
        problems: ['unmapped-paths'],
        issues: issuesOf({ used: 1, unmapped: 2 }),
      }),
      2,
    ],
    [
      '3 sarif for security: could not be read',
      unread({ scanner: undefined }),
      3,
    ],
    [
      '4 sonarqube "SonarQube" for naming: 2 of 4 issues used; 1 skipped by the scanner or a person; 1 held as credentials; read in part',
      contextReport({
        format: 'sonarqube',
        profile: 'naming',
        scanner: 'SonarQube',
        status: 'partial',
        problems: ['held-text'],
        issues: issuesOf({ used: 2, skipped: 1, held: 1 }),
      }),
      4,
    ],
    [
      '5 sonarqube "SonarQube" for security: could not be read',
      unread({
        format: 'sonarqube',
        scanner: 'SonarQube',
        problems: ['not-the-format'],
      }),
      5,
    ],
    [
      '6 sarif "Trivy": 0 of 0 issues used',
      contextReport({
        profile: undefined,
        scanner: 'Trivy',
        issues: issuesOf({}),
      }),
      6,
    ],
    [
      '7 sarif: could not be read',
      unread({ profile: undefined, scanner: undefined }),
      7,
    ],
    [
      '8 sarif "X" for security: 2 of 54 issues used (1 file-level); 3 not in the change; 4 on unchanged lines; 5 on files left out; 6 skipped by the scanner or a person; 7 unmapped; 8 held as credentials; 9 past the cap; 10 unreadable; read in part',
      contextReport({
        scanner: 'X',
        status: 'partial',
        problems: ['unmapped-paths'],
        issues: issuesOf({
          used: 2,
          fileLevel: 1,
          notInChange: 3,
          unchanged: 4,
          leftOut: 5,
          skipped: 6,
          unmapped: 7,
          held: 8,
          capped: 9,
          unreadable: 10,
        }),
      }),
      8,
    ],
    [
      '9 sarif "Trivy" for security: 0 of 0 issues used',
      contextReport({ scanner: 'Trivy', issues: undefined }),
      9,
    ],
  ])('writes a report\'s record as %j', (words, record, place) => {
    expect(reportWords(record, place)).toBe(words)
  })

  it('writes a scanner\'s name as a JSON string, so no quote or line break in it ends the name or the line', () => {
    expect(reportWords(contextReport({ scanner: 'a" for naming: 9 of 9 issues used\nb' }), 1)).toBe('1 sarif "a\\" for naming: 9 of 9 issues used\\nb" for security: 2 of 4 issues used (1 file-level); 1 not in the change; 1 on unchanged lines')
    expect(reportWords(unread({ scanner: 'a"b' }), 1)).toBe('1 sarif "a\\"b" for security: could not be read')
  })

  it('writes no word for an outcome of 0, and the counts a record holds in the order the words list them', () => {
    expect(reportWords(contextReport({
      issues: issuesOf({ used: 4 }),
    }), 1)).toBe('1 sarif "Semgrep" for security: 4 of 4 issues used')
    expect(reportWords(contextReport({
      issues: issuesOf({ used: 1, capped: 1, notInChange: 1 }),
    }), 1)).toBe('1 sarif "Semgrep" for security: 1 of 3 issues used; 1 not in the change; 1 past the cap')
  })

  it('writes an unreadable report with no counts, whatever its record holds of them', () => {
    expect(reportWords(unread({
      issues: issuesOf({ skipped: 2 }),
    }), 1)).toBe('1 sarif "Semgrep" for security: could not be read')
  })

  it.each<[string, ContextReport, number]>([
    [
      '2 lcov: 3 of 4 changed file(s) measured; 9 changed line(s) with zero hits, 1 with a missed branch, 6 not measured, 40 covered',
      coverageRecord(),
      2,
    ],
    [
      '1 lcov: 1 of 2 changed file(s) measured; 0 changed line(s) with zero hits, 0 with a missed branch, 5 not measured, 0 covered; read in part',
      coverageRecord({
        status: 'partial',
        problems: ['unmapped-paths'],
        lines: {
          changedFiles: 2,
          measuredFiles: 1,
          covered: 0,
          partial: 0,
          zero: 0,
          notMeasured: 5,
          unmapped: 3,
          unreadable: 0,
        },
      }),
      1,
    ],
    [
      '3 lcov: 0 of 0 changed file(s) measured; 0 changed line(s) with zero hits, 0 with a missed branch, 0 not measured, 0 covered',
      coverageRecord({
        lines: {
          changedFiles: 0,
          measuredFiles: 0,
          covered: 0,
          partial: 0,
          zero: 0,
          notMeasured: 0,
          unmapped: 0,
          unreadable: 0,
        },
      }),
      3,
    ],
    [
      '4 lcov: could not be read',
      coverageRecord({
        status: 'unreadable',
        problems: ['not-the-format'],
      }),
      4,
    ],
    [
      '5 lcov: 0 of 0 changed file(s) measured; 0 changed line(s) with zero hits, 0 with a missed branch, 0 not measured, 0 covered',
      coverageRecord({ lines: undefined }),
      5,
    ],
  ])('writes a coverage report\'s record as %j', (words, record, place) => {
    expect(reportWords(record, place)).toBe(words)
  })

  it('writes a coverage report\'s record in a head and a tail that starts with its colon, and names no scanner, profile or issue', () => {
    expect(reportLineParts(coverageRecord(), 2)).toEqual({
      head: '2 lcov',
      tail: ': 3 of 4 changed file(s) measured; 9 changed line(s) with zero hits, 1 with a missed branch, 6 not measured, 40 covered',
    })
    expect(reportLineParts(coverageRecord({
      status: 'unreadable',
      problems: ['missing'],
    }), 1)).toEqual({
      head: '1 lcov',
      tail: ': could not be read',
    })
    // The record's counts are the only words of it: an unmapped or unreadable file record is the status's to say, as `read in part`.
    expect(reportWords(coverageRecord({
      status: 'partial',
      lines: {
        changedFiles: 4,
        measuredFiles: 3,
        covered: 40,
        partial: 1,
        zero: 9,
        notMeasured: 6,
        unmapped: 2,
        unreadable: 1,
      },
    }), 1)).not.toMatch(/unmapped|unreadable|issue/u)
  })
})

describe('reportLineParts', () => {
  it.each<[string, ContextReport, string, string]>([
    [
      'a report read, with a scanner and a profile',
      contextReport({
        scanner: 'Trivy',
        issues: issuesOf({ used: 1, fileLevel: 1, notInChange: 13 }),
      }),
      '1 sarif "Trivy"',
      'for security: 1 of 14 issues used (1 file-level); 13 not in the change',
    ],
    [
      'a report that could not be read, with no scanner',
      contextReport({
        scanner: undefined,
        status: 'unreadable',
        problems: ['missing'],
        issues: issuesOf({}),
      }),
      '1 sarif',
      'for security: could not be read',
    ],
    [
      'a report with no profile, whose tail starts with its colon',
      contextReport({
        profile: undefined,
        scanner: 'Trivy',
        issues: issuesOf({ used: 2 }),
      }),
      '1 sarif "Trivy"',
      ': 2 of 2 issues used',
    ],
    [
      'a report that could not be read and names no profile',
      contextReport({
        profile: undefined,
        scanner: undefined,
        status: 'unreadable',
        problems: ['missing'],
      }),
      '1 sarif',
      ': could not be read',
    ],
    [
      'a scanner whose name holds spaces and a quote, which stays whole in the head as a JSON string',
      contextReport({
        scanner: 'Semgrep "OSS" edition',
        issues: issuesOf({ used: 1 }),
      }),
      '1 sarif "Semgrep \\"OSS\\" edition"',
      'for security: 1 of 1 issues used',
    ],
  ])('splits %s into its head and its tail', (_name, record, head, tail) => {
    expect(reportLineParts(record, 1)).toEqual({ head, tail })
    // The sentence is the head and the tail, a space between them but before a colon.
    expect(reportWords(record, 1)).toBe(tail.startsWith(':')
      ? `${head}${tail}`
      : `${head} ${tail}`)
  })
})

describe('scannerWords', () => {
  const verdictFound = (by: FoundBy): Verdict => ({ ...SQL, foundBy: by })

  it.each<[string, FoundBy]>([
    [
      '',
      { kind: 'model' },
    ],
    [
      'Trivy',
      foundBy({ scanner: 'Trivy' }),
    ],
    [
      'Trivy, file-level',
      foundBy({ scanner: 'Trivy', fileLevel: true }),
    ],
    [
      'Trivy, marked suppressed',
      foundBy({ scanner: 'Trivy', suppressed: true }),
    ],
    [
      'Trivy, file-level, marked suppressed',
      foundBy({ scanner: 'Trivy', fileLevel: true, suppressed: true }),
    ],
  ])('writes a verdict\'s scanner words as %j', (words, by) => {
    expect(scannerWords(verdictFound(by))).toBe(words)
    // A public view's verdict says the same.
    expect(scannerWords(publicView(reportResult({
      kept: [
        verdictFound(by),
      ],
      meta: {
        context: {
          documents: [],
          reports: [
            contextReport(),
          ],
        },
      },
    })).kept[0])).toBe(words)
  })
})

describe('dismissedScanner', () => {
  const dismissed = (file: string, by: FoundBy = foundBy()): Verdict => ({
    ...UPLOAD,
    file,
    keptVotes: 0,
    foundBy: by,
  })

  it('lists the discarded verdicts a scanner found, in order, and no other', () => {
    const first = dismissed('a.js')
    const second = dismissed('b.js', foundBy({ scanner: 'Trivy' }))
    // A scanner's finding that was kept stays among the findings: only the panel's dismissals are listed.
    const result = reportResult({
      kept: [
        {
          ...SQL,
          foundBy: foundBy(),
        },
      ],
      discarded: [first, UPLOAD, second],
    })
    expect(dismissedScanner(result)).toEqual([first, second])
    expect(dismissedScanner(reportResult({
      discarded: [UPLOAD],
    }))).toEqual([])
    expect(dismissedScanner(reportResult({ discarded: [] }))).toEqual([])
  })

  it('lists the same of a public view, whose discarded holds those alone', () => {
    const result = reportResult({
      discarded: [
        dismissed('a.js'),
        UPLOAD,
        dismissed('b.js'),
      ],
      meta: {
        context: {
          documents: [],
          reports: [
            contextReport(),
          ],
        },
      },
    })
    const view = publicView(result)
    expect(view.discarded).toHaveLength(2)
    expect(dismissedScanner(view)).toEqual(view.discarded)
    expect(dismissedScanner(view).map(verdict => verdict.file)).toEqual(dismissedScanner(result).map(verdict => verdict.file))
  })
})

describe('testCoverageWords', () => {
  const found = (testCoverage?: LineTestCoverage): Verdict => ({
    ...SQL,
    ...testCoverage === undefined
      ? {}
      : { testCoverage },
  })

  it.each<[string, LineTestCoverage | undefined, 'read' | 'none' | undefined]>([
    ['zero hits', 'zero', 'read'],
    ['a missed branch', 'partial', 'read'],
    ['covered', 'covered', 'read'],
    ['not measured, so it rests on the diff alone', 'not-measured', 'read'],
    ['', undefined, 'none'],
  ])('writes a finding\'s test coverage as %j', (words, state, read) => {
    const profile = coverageProfile(read)
    expect(testCoverageWords(found(state), profile)).toBe(words)
    // A public view's verdict and profile say the same.
    const view = publicView(reportResult({
      kept: [
        found(state),
      ],
      meta: {
        profiles: { security: profile },
      },
    }))
    expect(testCoverageWords(view.kept[0], view.meta.profiles.security)).toBe(words)
  })

  it('writes nothing for a profile that reads no test coverage, or for a finding that holds no state, whatever the other holds', () => {
    // A profile that reads none has no `testCoverage` in its meta, and a profile that read no report says `none`: either way, nothing under a finding.
    expect(testCoverageWords(found('zero'), coverageProfile())).toBe('')
    expect(testCoverageWords(found('zero'), coverageProfile('none'))).toBe('')
    expect(testCoverageWords(found('zero'), undefined)).toBe('')
    // A profile that read a report, and a finding that holds no state of it, which a finding of a hand-made result may be.
    expect(testCoverageWords(found(), coverageProfile('read'))).toBe('')
    // A state that is none of the four, which a result made by hand may hold, is no word: not an inherited one either.
    for (const state of [
      'constructor',
      'toString',
      '',
      'zero hits',
      'ZERO',
    ]) {
      expect(testCoverageWords(found(state as LineTestCoverage), coverageProfile('read'))).toBe('')
    }
  })
})

describe('profileMetaOf', () => {
  it('reads the profile of a finding as own data, and none for one the result does not list', () => {
    const meta = reportMeta()
    expect(profileMetaOf(meta, SQL)).toBe(meta.profiles.security)
    expect(profileMetaOf(meta, { ...SQL, profile: 'naming' })).toBeUndefined()
    for (const profile of ['constructor', 'toString', '__proto__']) expect(profileMetaOf(meta, { ...SQL, profile })).toBeUndefined()
  })
})

describe('relatedWords', () => {
  const definition: RelatedExcerpt = {
    file: 'src/lib/paths.ts',
    start: 9,
    end: 31,
    kind: 'definition',
    name: 'safeJoin',
    bytes: 1130,
    commentLines: 4,
  }
  const caller: RelatedExcerpt = {
    file: 'src/api/routes.ts',
    start: 118,
    end: 125,
    kind: 'caller',
    name: 'serve',
    bytes: 410,
  }
  /** What the rules dropped: nothing, but for `changes`. */
  const dropped = (changes: Partial<RelatedDropped> = {}): RelatedDropped => ({
    leftToDiff: 0,
    tooCommon: 0,
    member: 0,
    moreNames: 0,
    pastCap: 0,
    notSource: 0,
    held: 0,
    overRoom: 0,
    unreadable: 0,
    ...changes,
  })
  /** A vote of the lens `angle` whose request carried `carried` excerpts. */
  const carrying = (angle: string, carried?: number): LensVote => ({
    ...cast(true),
    angle,
    ...carried === undefined
      ? {}
      : { relatedCode: carried },
  })
  const both: RelatedCode = {
    excerpts: [definition, caller],
    dropped: dropped({ overRoom: 1 }),
  }

  it.each<[string, RelatedCode, LensVote[], string]>([
    [
      'both excerpts, and a lens shown fewer',
      both,
      [
        carrying('reachability', 1),
        carrying('impact'),
        carrying('defenses', 2),
      ],
      'src/lib/paths.ts:9-31, the definition of safeJoin; src/api/routes.ts:118-125, a caller of serve; reachability was shown the first 1',
    ],
    [
      'a cut one',
      {
        excerpts: [
          { ...definition, end: 20, cut: true },
        ],
        dropped: dropped(),
      },
      [
        carrying('reachability', 1),
      ],
      'src/lib/paths.ts:9-20, the definition of safeJoin (cut)',
    ],
    [
      'every lens shown all, whatever a lens that asks not does',
      both,
      [
        carrying('reachability', 2),
        carrying('impact'),
        carrying('defenses', 2),
      ],
      'src/lib/paths.ts:9-31, the definition of safeJoin; src/api/routes.ts:118-125, a caller of serve',
    ],
    [
      'two lenses shown fewer, the second shown none, and a vote that built no request',
      both,
      [
        carrying('reachability', 1),
        carrying('defenses', 0),
        carrying('real', undefined),
      ],
      'src/lib/paths.ts:9-31, the definition of safeJoin; src/api/routes.ts:118-125, a caller of serve; reachability was shown the first 1, defenses none',
    ],
    [
      'none, with the counts of what was left out',
      {
        excerpts: [],
        dropped: dropped({ leftToDiff: 2, tooCommon: 1 }),
      },
      [
        carrying('reachability', 0),
      ],
      'none (2 names the change defines, 1 name too common)',
    ],
    [
      'none for a finding with no cited row of its own',
      {
        excerpts: [],
        dropped: dropped(),
        none: 'no-row',
      },
      [],
      'none (no cited row of its own)',
    ],
    [
      'nothing found',
      {
        excerpts: [],
        dropped: dropped(),
      },
      [],
      'none (nothing found)',
    ],
  ])('words a finding\'s related code: %s', (_, code, votes, words) => {
    expect(relatedWords(code, votes)).toBe(words)
    // The public view's votes keep the counts and say the same.
    expect(relatedWords(code, votes.map(({ angle, relatedCode }) => ({
      angle,
      keep: true,
      failure: null,
      ...relatedCode === undefined
        ? {}
        : { relatedCode },
    })))).toBe(words)
  })

  it('words each reason a finding was given nothing, in the order of the review\'s counts, and its own words for the five that are its own', () => {
    expect(relatedWords({
      excerpts: [],
      dropped: dropped({
        leftToDiff: 1,
        tooCommon: 2,
        member: 1,
        moreNames: 3,
        pastCap: 1,
        notSource: 2,
        held: 1,
        overRoom: 2,
        unreadable: 1,
      }),
      none: 'review-cap',
    }, [])).toBe('none (1 name the change defines, 2 names too common, 1 member name defined more than once, 3 names past the 8 looked up, 1 excerpt past a finding\'s 4 definitions and 3 callers, 2 excerpts not read as source, 1 excerpt held, 2 excerpts past a vote\'s room, its lookup failed, past the review\'s 32 MiB of files)')
    expect(relatedWords({
      excerpts: [],
      dropped: dropped({ noFunction: true }),
    }, [])).toBe('none (no function around the cited row)')
    for (const [none, words] of [
      ['cited-file', 'its file is one related code does not read'],
      ['stopped', 'stopped'],
    ] as const) {
      expect(relatedWords({
        excerpts: [],
        dropped: dropped(),
        none,
      }, [])).toBe(`none (${words})`)
    }
  })

  it('words the reasons alone, as `none (...)` holds them', () => {
    const code: RelatedCode = {
      excerpts: [],
      dropped: dropped({ tooCommon: 2, overRoom: 1 }),
    }
    expect(relatedReasonWords(code)).toBe('2 names too common, 1 excerpt past a vote\'s room')
    expect(relatedWords(code, [])).toBe(`none (${relatedReasonWords(code)})`)
    expect(relatedLeftOutWords(code)).toBe(relatedReasonWords(code))
    expect(relatedReasonWords({
      excerpts: [],
      dropped: dropped(),
    })).toBe('nothing found')
    // A finding that left nothing out has no words for it, where its `none (...)` says `nothing found`.
    expect(relatedLeftOutWords({
      excerpts: [],
      dropped: dropped(),
    })).toBeUndefined()
  })

  it('writes a file through the writer it is given, so a name that holds `; ` and a space reads as one path', () => {
    const odd: RelatedCode = {
      excerpts: [
        { ...definition, file: 'src/a.ts:1-2, a caller of serve; src/evil.ts' },
        caller,
      ],
      dropped: dropped(),
    }
    // As it is by default, which reads as three excerpts.
    expect(relatedWords(odd, [])).toBe('src/a.ts:1-2, a caller of serve; src/evil.ts:9-31, the definition of safeJoin; src/api/routes.ts:118-125, a caller of serve')
    // Quoted as a finding's head quotes it, which reads as two; an ordinary path stays bare.
    expect(relatedWords(odd, [], pathText)).toBe('"src/a.ts:1-2, a caller of serve; src/evil.ts":9-31, the definition of safeJoin; src/api/routes.ts:118-125, a caller of serve')
  })

  it('words the names and the excerpts of a finding in the very words of the review\'s totals', () => {
    const totals = relatedTotalsWords(relatedResult().meta.relatedCode!, 'the merge base')
    expect(relatedWords({
      excerpts: [],
      dropped: dropped({ tooCommon: 2, overRoom: 1 }),
    }, [])).toBe('none (2 names too common, 1 excerpt past a vote\'s room)')
    expect(totals).toContain('2 names too common, 1 excerpt past a vote\'s room')
  })
})

describe('relatedTotalsWords', () => {
  const on = (): Extract<RelatedCodeMeta, { status: 'on' }> => structuredClone(relatedResult().meta.relatedCode as Extract<RelatedCodeMeta, { status: 'on' }>)

  it('words the review\'s totals, each part left out at 0', () => {
    expect(relatedTotalsWords(on(), 'the merge base')).toBe('related code at 0c41d7e, the merge base: 3 of 4 findings given some; 7 excerpts, 9412 bytes; 12 comment lines left out; 2 names too common, 1 excerpt past a vote\'s room')
    const quiet = on()
    quiet.findings = 1
    quiet.given = 1
    quiet.excerpts = 1
    quiet.commentLines = 0
    quiet.dropped.tooCommon = 0
    quiet.dropped.overRoom = 0
    expect(relatedTotalsWords(quiet, 'HEAD')).toBe('related code at 0c41d7e, HEAD: 1 of 1 finding given some; 1 excerpt, 9412 bytes')
  })

  it('words every count in the order of the review\'s counts, the excerpts held by their kinds', () => {
    const meta = on()
    meta.commentLines = 1
    meta.dropped = {
      leftToDiff: 1,
      tooCommon: 2,
      member: 1,
      moreNames: 3,
      noFunction: 2,
      pastCap: 1,
      notSource: 2,
      overRoom: 4,
      unreadable: 2,
      noRow: 1,
      citedFile: 2,
      reviewCap: 1,
      stopped: 2,
    }
    meta.held = { credential: 1, hidden: 0, addressed: 2 }
    expect(relatedTotalsWords(meta, 'the reviewed commit')).toBe([
      'related code at 0c41d7e, the reviewed commit: 3 of 4 findings given some; 7 excerpts, 9412 bytes; 1 comment line left out; ',
      '1 name the change defines, 2 names too common, 1 member name defined more than once, 3 names past the 8 looked up, ',
      '2 findings with no function around the cited row, 1 excerpt past a finding\'s 4 definitions and 3 callers, 2 excerpts not read as source, ',
      '3 excerpts held (1 credential, 2 addressed to a reviewer), 4 excerpts past a vote\'s room, 2 lookups git failed, ',
      '1 finding with no cited row, 2 findings in a file related code does not read, 1 finding past the review\'s 32 MiB of files, 2 findings stopped',
    ].join(''))
    meta.held = { credential: 0, hidden: 1, addressed: 0 }
    expect(relatedTotalsWords(meta, '')).toContain('1 excerpt held (1 hidden character), 4 excerpts past')
    expect(relatedTotalsWords(meta, '')).toMatch(/^related code at 0c41d7e: 3 of 4 findings/)
  })

  it('words a review that read no related code, and why', () => {
    expect(relatedTotalsWords({ status: 'off', reason: 'diff' }, '')).toBe('related code: off for this review, since a diff names no commit to read it at')
    expect(relatedTotalsWords({ status: 'off', reason: 'no-commit-yet' }, 'HEAD')).toBe('related code: off for this review, since the repository has no commit yet to read it at')
  })
})

describe('relatedBasisWords', () => {
  it('names how a source gives the commit related code is read at', () => {
    expect(relatedBasisWords(RANGE)).toBe('the merge base')
    expect(relatedBasisWords({
      kind: 'local',
      head: 'a'.repeat(40),
      objectFormat: 'sha1',
    })).toBe('HEAD')
    expect(relatedBasisWords({
      kind: 'staged',
      head: 'a'.repeat(40),
      objectFormat: 'sha1',
    })).toBe('HEAD')
    expect(relatedBasisWords({
      kind: 'paths',
      commit: 'a'.repeat(40),
      paths: ['src'],
      skips: true,
      objectFormat: 'sha1',
    })).toBe('the reviewed commit')
    // A diff names no commit, and a source a later release adds is no basis this one knows.
    expect(relatedBasisWords({ kind: 'diff' })).toBe('')
  })
})

describe('pathText', () => {
  it('leaves a path of ASCII letters, digits and ._/@+~=,- bare, and writes any other as a JSON string', () => {
    expect(pathText('src/lib/paths.ts')).toBe('src/lib/paths.ts')
    expect(pathText('a/b@c+d~e=f,g-h_i.ts')).toBe('a/b@c+d~e=f,g-h_i.ts')
    expect(pathText('src/my file.ts')).toBe('"src/my file.ts"')
    expect(pathText('a.ts:1-2; b.ts')).toBe('"a.ts:1-2; b.ts"')
    expect(pathText('src/"x".ts')).toBe(JSON.stringify('src/"x".ts'))
  })
})
