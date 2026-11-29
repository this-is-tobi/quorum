import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { bestPracticesProfile } from '../profiles/best-practices.ts'
import { codeReviewProfile } from '../profiles/code-review.ts'
import { performanceProfile } from '../profiles/performance.ts'
import { securityProfile } from '../profiles/security.ts'
import { fakeClock, settle } from '../testing/clock.ts'
import { ConfigError, ProviderDownError, ProviderError } from './errors.ts'
import type { ConfigIssue } from './errors.ts'
import type { CompletionRequest, Provider, QuorumPorts, ReplyStore } from './ports.ts'
import { createQuorum, createQuorumWith } from './quorum.ts'
import type { CoverageReport, GivenFinding, Profile, Quorum, QuorumEvent, QuorumOptions, ReviewDocument, ReviewSource } from './types.ts'

/** The one-file change every judgment below reads: line 1 of a.js is the code the finding cites. */
const PINNED = 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -0,0 +1 @@\n+exec(cmd)\n'

/** What a person gives a judge: the finding a finder reports on `PINNED`, less its quote. */
const GIVEN: GivenFinding = {
  profile: 'security',
  file: 'a.js',
  line: 1,
  category: 'CWE-78',
  summary: 'command injection',
}

/** The same finding as a finder's reply lists it, with its quote. */
const REPORTED = {
  file: 'a.js',
  line: 1,
  category: 'CWE-78',
  quote: 'exec(cmd)',
  summary: 'command injection',
}

const vote = (keep: boolean, reasoning = 'r'): string => JSON.stringify({ keep, reasoning })
const findings = (...items: unknown[]): string => JSON.stringify({ findings: items })
const isVote = (request: CompletionRequest): boolean => request.output.name === 'panel_vote'
const userText = (request: CompletionRequest): string => request.messages.map(message => message.content).join('\n')

interface Fake extends Provider {
  readonly requests: CompletionRequest[]
}

/** A provider that answers from the request and records every request it receives. */
function fake(id: string, answer: (request: CompletionRequest) => string | Promise<string>): Fake {
  const requests: CompletionRequest[] = []
  return {
    id,
    model: `${id}-model`,
    requests,
    async complete(request) {
      requests.push(request)
      return { text: await answer(request), model: `${id}-model` }
    },
  }
}

/** The ports of `profiles`, the one provider `research` playing their research and `voter` each of their lenses. */
function portsFor(profiles: readonly Profile[], research: Provider, voter: Provider = research): QuorumPorts {
  return {
    profiles: Object.fromEntries(profiles.map(profile => [
      profile.id,
      {
        research,
        voters: Object.fromEntries(profile.lenses.map(lens => [lens.id, voter])),
      },
    ])),
  }
}

/** A quorum of `profiles` whose providers are `research` and `voter`. */
function quorumOf(profiles: readonly Profile[], research: Provider, voter: Provider = research, options: Omit<QuorumOptions, 'profiles'> = {}): Quorum {
  return createQuorum({ ...options, profiles }, portsFor(profiles, research, voter))
}

/** A store that keeps nothing and records the key of each call that is looked up. */
function lookups(): { readonly store: ReplyStore, readonly looked: string[] } {
  const looked: string[] = []
  return {
    looked,
    store: {
      get: async (entry) => {
        looked.push(entry.key)
        return undefined
      },
      put: async () => {},
    },
  }
}

/** The key a call is kept under: the SHA-256 of its role, its request's digest and what it was sent with (`storeKey`). */
function keyOf(role: 'research' | 'vote', digest: string, sent: CompletionRequest): string {
  return createHash('sha256').update(JSON.stringify([
    role,
    digest,
    sent.replyTokens ?? null,
    sent.thinking ?? null,
    sent.structuredOutput ?? null,
  ])).digest('hex')
}

/** The issues of the ConfigError `promise` rejects with. */
async function issuesOf(promise: Promise<unknown>): Promise<readonly ConfigIssue[]> {
  const error = await promise.then(() => undefined, (thrown: unknown) => thrown)
  expect(error).toBeInstanceOf(ConfigError)
  return (error as ConfigError).issues
}

/** The issues of the ConfigError `create` throws. */
function thrownIssues(create: () => unknown): readonly ConfigIssue[] {
  try {
    create()
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError)
    return (error as ConfigError).issues
  }
  throw new Error('expected a ConfigError')
}

describe('quorum.judge', () => {
  it('judges a given finding with every lens of its profile, and makes no research call', async () => {
    const both = fake('both', request => isVote(request)
      ? vote(true)
      : findings(REPORTED))
    const reviewed = await quorumOf([securityProfile], both).review({ diff: PINNED })
    const alone = fake('alone', request => isVote(request)
      ? vote(true)
      : findings())
    const judged = await quorumOf([securityProfile], alone).judge({
      diff: PINNED,
      findings: [GIVEN],
    })
    expect(alone.requests).toHaveLength(3)
    expect(alone.requests.every(isVote)).toBe(true)
    expect(judged.kept).toHaveLength(1)
    expect(judged.discarded).toEqual([])
    expect(judged.unreviewed).toEqual([])
    expect(reviewed.kept).toHaveLength(1)
    // The finding is a review's but for its quote, which a given finding has none of, so it never moves and its quote never matched.
    expect(judged.kept[0]).toEqual({ ...reviewed.kept[0], quoteMatched: false })
    expect(judged.kept[0].foundBy).toEqual({ kind: 'model' })
    expect(judged.kept[0]).not.toHaveProperty('citedLine')
    const { meta } = judged
    expect(meta.profiles.security.research).toEqual({
      parts: 0,
      listed: 0,
      panel: 1,
      capped: 0,
      saturated: 0,
    })
    expect(Object.keys(meta.profiles.security.stages)).toEqual(['dedup', 'panel'])
    expect(meta.judged).toEqual({ findings: 1 })
    expect(meta.calls.alone.research).toBeUndefined()
    expect(meta.calls.alone.vote?.calls).toBe(3)
    expect(reviewed.meta).not.toHaveProperty('judged')
    expect(meta.incomplete).toEqual([])
  })

  it('asks each vote digest for digest as a review asks it of the same finding', async () => {
    const both = fake('both', request => isVote(request)
      ? vote(true)
      : findings(REPORTED))
    const reviewing = lookups()
    await quorumOf([securityProfile], both).review({ diff: PINNED }, { store: reviewing.store })
    const research = both.requests.find(request => !isVote(request))
    const researchKey = keyOf('research', '9332a0a8136fce260d587532024e35f86770b01eca89c4fbf8f5467d327ea63f', research!)
    expect(reviewing.looked).toContain(researchKey)
    const voters = fake('voters', () => vote(true))
    const judging = lookups()
    await quorumOf([securityProfile], voters).judge({
      diff: PINNED,
      findings: [GIVEN],
    }, { store: judging.store })
    const reachability = voters.requests.find(request => request.system.includes('Refutation angle: reachability.'))
    expect(judging.looked).toHaveLength(3)
    expect(judging.looked).toContain(keyOf('vote', 'fe469cddd24059068c2f23e261a56dce57d0d262ba03bb18040463909015542d', reachability!))
    expect(judging.looked.toSorted()).toEqual(reviewing.looked.filter(key => key !== researchKey).toSorted())
  })

  /** What `a.js` has of the tests: line 1 not run, in the shape of a coverage reader's report. */
  const COVERED: CoverageReport = {
    problems: [],
    unreadable: 0,
    unmapped: 0,
    files: [
      {
        path: 'a.js',
        lines: [
          { line: 1, hits: 0 },
        ],
      },
    ],
  }
  /** `security` as a user's profile: another id and one lens of its own. */
  const team: Profile = {
    ...securityProfile,
    id: 'team',
    lenses: [
      { id: 'defenses', question: 'Do existing checks elsewhere already neutralize this?' },
    ],
  }
  const ROWS: ReadonlyArray<[string, Profile, Record<string, string>]> = [
    [
      'security',
      securityProfile,
      { category: 'CWE-78' },
    ],
    [
      'code-review',
      codeReviewProfile,
      { category: 'bug' },
    ],
    [
      'performance',
      performanceProfile,
      { category: 'perf', rule: 'query-in-loop' },
    ],
    [
      'best-practices',
      bestPracticesProfile,
      { category: 'error-handling', rule: 'io-errors' },
    ],
    [
      'a user\'s profile',
      team,
      { category: 'CWE-78' },
    ],
  ]

  it.each(ROWS)('asks %s\'s votes digest for digest as a review of the same finding', async (_name, profile, cited) => {
    const context = profile.testCoverage === true
      ? {
          testCoverage: [COVERED],
        }
      : undefined
    const both = fake('both', request => isVote(request)
      ? vote(true)
      : findings({
          ...REPORTED,
          summary: 'one finding',
          ...cited,
        }))
    const reviewing = lookups()
    await quorumOf([profile], both).review({
      diff: PINNED,
      ...context === undefined
        ? {}
        : { context },
    }, { store: reviewing.store })
    const voters = fake('voters', () => vote(true))
    const judging = lookups()
    const result = await quorumOf([profile], voters).judge({
      diff: PINNED,
      findings: [
        {
          ...GIVEN,
          profile: profile.id,
          summary: 'one finding',
          ...cited,
        },
      ],
      ...context === undefined
        ? {}
        : { context },
    }, { store: judging.store })
    expect(result.meta.incomplete).toEqual([])
    expect(voters.requests).toHaveLength(profile.lenses.length)
    // The review looks up its research request first, then the votes, which are the judge's lookups key for key.
    expect(reviewing.looked).toHaveLength(1 + profile.lenses.length)
    expect(judging.looked.toSorted()).toEqual(reviewing.looked.slice(1).toSorted())
    if (profile.rules !== undefined) {
      for (const request of voters.requests) expect(userText(request)).toContain(`${cited.rule}, for every file:`)
    }
    if (profile.testCoverage === true) {
      const absent = voters.requests.filter(request => request.system.includes('Refutation angle: absent.'))
      expect(absent).toHaveLength(1)
      expect(userText(absent[0])).toContain('a.js: zero hits 1')
      const others = voters.requests.filter(request => !request.system.includes('Refutation angle: absent.'))
      for (const request of others) expect(userText(request)).not.toContain('zero hits')
    }
  })

  it('keeps a rule of the repository as a rule the profile lists, and sends it to the vote of a finding that cites it', async () => {
    const COMMIT = 'c'.repeat(40)
    const source: ReviewSource = {
      kind: 'paths',
      commit: COMMIT,
      paths: ['a.js'],
      skips: true,
      objectFormat: 'sha1',
    }
    const documents: ReviewDocument[] = [
      {
        profile: 'security',
        kind: 'rules',
        origin: { kind: 'repository', path: 'RULES.yaml', commit: COMMIT },
        rules: [
          { id: 'no-eval', text: 'Input is never evaluated.' },
        ],
      },
    ]
    const voters = fake('voters', () => vote(true))
    const result = await quorumOf([securityProfile], voters).judge({
      diff: PINNED,
      source,
      findings: [
        { ...GIVEN, rule: 'no-eval' },
      ],
      context: { documents },
    })
    expect(result.kept).toHaveLength(1)
    expect(result.kept[0].rule).toBe('no-eval')
    expect(voters.requests).toHaveLength(3)
    for (const request of voters.requests) expect(userText(request)).toContain('no-eval, for every file:\nInput is never evaluated.')
    // The profile lists none of its own, and the repository's rules are the ones it lists in this judgment alone.
    const bare = await issuesOf(quorumOf([securityProfile], voters).judge({
      diff: PINNED,
      findings: [
        { ...GIVEN, rule: 'no-eval' },
      ],
    }))
    expect(bare).toEqual([
      { path: 'findings.0.rule', message: 'names a rule, and security lists none' },
    ])
  })

  it('records a file left out under its own reason, an excluded one as excluded, and every other as not researched, with no gap for any', async () => {
    const diff = [
      'diff --git a/a.js b/a.js',
      '--- a/a.js',
      '+++ b/a.js',
      '@@ -0,0 +1 @@',
      '+exec(cmd)',
      'diff --git a/logo.png b/logo.png',
      'Binary files a/logo.png and b/logo.png differ',
      'diff --git a/vendor/x.js b/vendor/x.js',
      '--- a/vendor/x.js',
      '+++ b/vendor/x.js',
      '@@ -0,0 +1 @@',
      '+x()',
      '',
    ].join('\n')
    const voters = fake('voters', () => vote(true))
    const events: QuorumEvent[] = []
    const quorum = createQuorum({
      profiles: [securityProfile],
      exclude: ['vendor/**'],
    }, {
      ...portsFor([securityProfile], voters),
      events: event => events.push(event),
    })
    const result = await quorum.judge({
      diff,
      findings: [GIVEN],
    })
    expect(result.meta.profiles.security.coverage).toEqual([
      { file: 'a.js', status: 'unreviewed', reason: 'not-researched' },
      { file: 'logo.png', status: 'unreviewed', reason: 'binary' },
      { file: 'vendor/x.js', status: 'excluded' },
    ])
    expect(result.meta.leftOut.map(entry => [entry.file, entry.reason])).toEqual([
      ['logo.png', 'binary'],
      ['vendor/x.js', 'excluded'],
    ])
    expect(result.meta.incomplete).toEqual([])
    expect(events.filter(event => event.type === 'incomplete')).toEqual([])
    expect(events.filter(event => event.type === 'left-out')).toHaveLength(1)
    expect(result.kept).toHaveLength(1)
  })

  /** A change whose second hunk holds context rows more than two rows from the line it adds: line 40 of a.js. */
  const CHANGE = [
    'diff --git a/a.js b/a.js',
    '--- a/a.js',
    '+++ b/a.js',
    '@@ -0,0 +1 @@',
    '+exec(cmd)',
    '@@ -36,4 +37,5 @@',
    '+changed()',
    ' ctx38()',
    ' ctx39()',
    ' ctx40()',
    ' ctx41()',
    '',
  ].join('\n')

  it('refuses, before any call, a finding outside the diff, away from a changed-lines profile\'s change, citing a rule it would not send, or repeated', async () => {
    const both = fake('both', request => isVote(request)
      ? vote(true)
      : findings(REPORTED))
    const profiles = [securityProfile, codeReviewProfile, performanceProfile]
    const quorum = quorumOf(profiles, both)
    const issues = await issuesOf(quorum.judge({
      diff: CHANGE,
      findings: [
        GIVEN,
        { ...GIVEN, file: 'b.js', line: 9 },
        {
          profile: 'code-review',
          file: 'a.js',
          line: 40,
          category: 'bug',
          summary: 'a defect on a context row',
        },
        {
          profile: 'performance',
          file: 'a.js',
          line: 1,
          category: 'perf',
          summary: 'a call per item',
          rule: 'other',
        },
        { ...GIVEN },
      ],
    }))
    expect(issues).toEqual([
      { path: 'findings.1', message: 'b.js:9 is not in the diff' },
      { path: 'findings.2', message: '"a.js":40 is more than two lines from a line the change adds or removes' },
      { path: 'findings.3', message: '"a.js":1 cites no rule this review sent' },
      { path: 'findings.4', message: 'repeats findings.0: the same profile, file, line and category' },
    ])
    expect(both.requests).toEqual([])
    // A profile that requires a rule refuses a finding that cites none, as research drops it.
    expect(await issuesOf(quorum.judge({
      diff: CHANGE,
      findings: [
        {
          profile: 'performance',
          file: 'a.js',
          line: 1,
          category: 'perf',
          summary: 'a call per item',
        },
      ],
    }))).toEqual([
      { path: 'findings.0', message: '"a.js":1 cites no rule, which the profile requires' },
    ])
    expect(both.requests).toEqual([])
  })

  it('refuses no finding, a finding that is not one, an unknown field, an unknown profile, a rule for a profile with none, a scanner report, and findings past the cap', async () => {
    const both = fake('both', () => vote(true))
    const quorum = quorumOf([securityProfile], both)
    const refused = async (input: unknown, options?: object): Promise<readonly ConfigIssue[]> => issuesOf(quorum.judge(input as Parameters<Quorum['judge']>[0], options))
    const at = (path: string, message: string): ConfigIssue[] => [
      { path, message },
    ]
    expect(await refused({ diff: PINNED })).toEqual(at('findings', 'must be an array of the findings to judge'))
    expect(await refused({ diff: PINNED, findings: 'x' })).toEqual(at('findings', 'must be an array of the findings to judge'))
    expect(await refused({ diff: PINNED, findings: [] })).toEqual(at('findings', 'must hold at least one finding'))
    for (const bad of [null, 'a finding', 3, [], undefined]) {
      expect(await refused({
        diff: PINNED,
        findings: [GIVEN, bad],
      })).toEqual(at('findings.1', 'must be a finding to judge: an object with profile, file, line, category and summary'))
    }
    expect(await refused({
      diff: PINNED,
      findings: [
        { ...GIVEN, quote: 'exec(cmd)' },
      ],
    })).toEqual(at('findings.0.quote', 'is not a known field'))
    expect(await refused({
      diff: PINNED,
      findings: [
        { ...GIVEN, 'a key that is no safe name': 1 },
      ],
    })).toEqual(at('findings.0.*', 'is not a known field'))
    expect(await refused({
      diff: PINNED,
      findings: [
        { ...GIVEN, profile: 'ghost' },
      ],
    })).toEqual(at('findings.0.profile', 'names no profile of the quorum'))
    expect(await refused({
      diff: PINNED,
      findings: [
        { ...GIVEN, profile: 4 },
      ],
    })).toEqual(at('findings.0.profile', 'must be a string'))
    for (const file of ['', 7, undefined]) {
      expect(await refused({
        diff: PINNED,
        findings: [
          { ...GIVEN, file },
        ],
      })).toEqual(at('findings.0.file', 'must be a non-empty string'))
    }
    for (const line of [
      0,
      -1,
      1.5,
      '1',
      Number.NaN,
      2 ** 60,
      undefined,
    ]) {
      expect(await refused({
        diff: PINNED,
        findings: [
          { ...GIVEN, line },
        ],
      })).toEqual(at('findings.0.line', 'must be a whole number of at least 1'))
    }
    expect(await refused({
      diff: PINNED,
      findings: [
        { ...GIVEN, category: 3 },
      ],
    })).toEqual(at('findings.0.category', 'must be a string'))
    for (const summary of [3, '', '   ', undefined]) {
      expect(await refused({
        diff: PINNED,
        findings: [
          { ...GIVEN, summary },
        ],
      })).toEqual(at('findings.0.summary', 'must be a string that holds the claim'))
    }
    expect(await refused({
      diff: PINNED,
      findings: [
        { ...GIVEN, rule: 3 },
      ],
    })).toEqual(at('findings.0.rule', 'must be a string'))
    expect(await refused({
      diff: PINNED,
      findings: [
        { ...GIVEN, rule: 'no-eval' },
      ],
    })).toEqual(at('findings.0.rule', 'names a rule, and security lists none'))
    expect(await refused({
      diff: PINNED,
      findings: [GIVEN],
      context: {
        reports: [
          {
            problems: [],
            unreadable: 0,
            unmapped: 0,
            files: [],
          },
        ],
      },
    })).toEqual(at('context.reports', 'Quorum.judge judges the findings it is given, and reads no scanner report'))
    expect(await refused({
      diff: PINNED,
      findings: [
        GIVEN,
        { ...GIVEN, line: 1, category: 'CWE-79' },
      ],
    }, { findingsCap: 1 })).toEqual(at('findings', 'holds 2 findings of security, past the findings cap of 1'))
    // An input that is not an object, and the options of a review, are checked as a review checks them.
    expect(await refused('diff')).toEqual(at('input', 'must be an object holding the diff string'))
    expect(await refused({
      diff: PINNED,
      findings: [GIVEN],
    }, { findingsCap: 0 })).toEqual(at('findingsCap', 'must be a positive integer'))
    expect(both.requests).toEqual([])
  })

  it('keeps a review\'s own limits on its votes: the token cap and the deadline are a review\'s gaps', async () => {
    const voters = fake('voters', () => vote(true))
    const capped = await quorumOf([securityProfile], voters).judge({
      diff: PINNED,
      findings: [GIVEN],
    }, { maxReviewTokens: 1 })
    expect(voters.requests).toEqual([])
    expect(capped.kept).toEqual([])
    expect(capped.unreviewed).toHaveLength(1)
    expect(capped.unreviewed[0].votes.map(lensVote => lensVote.failure)).toEqual(Array.from({ length: 3 }).fill({ kind: 'token-cap' }))
    expect(capped.meta.incomplete).toEqual([
      { profile: 'security', reason: 'token-cap', detail: 'the review\'s token cap of 1 tokens stopped 3 vote(s)' },
    ])
    expect(capped.meta.judged).toEqual({ findings: 1 })

    const clock = fakeClock()
    const slow = createQuorumWith({
      profiles: [securityProfile],
    }, portsFor([securityProfile], {
      ...fake('slow', () => new Promise<string>(() => {})),
      timeoutMs: 600_000,
    }), clock)
    const late = await settle(clock, slow.judge({
      diff: PINNED,
      findings: [GIVEN],
    }, { reviewTimeoutMs: 1000 }))
    expect(clock.now()).toBe(1000)
    expect(late.unreviewed[0].votes.map(lensVote => lensVote.failure)).toEqual(Array.from({ length: 3 }).fill({ kind: 'review-deadline' }))
    expect(late.meta.incomplete).toEqual([
      { profile: 'security', reason: 'review-deadline', detail: 'the review\'s deadline of 1000 ms stopped 3 vote(s)' },
    ])
    expect(clock.pending()).toBe(0)
  })

  it('rejects with the voters\' ProviderDownError when no vote was cast and a voter was found down, and resolves when one was cast', async () => {
    const failing = (id: string): Fake => fake(id, () => {
      throw new ProviderError({
        providerId: id,
        kind: 'http',
        status: 500,
        message: 'the server failed',
      })
    })
    const down = failing('down')
    const error = await quorumOf([securityProfile], fake('research', () => findings()), down).judge({
      diff: PINNED,
      findings: [GIVEN],
    }).catch((thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(ProviderDownError)
    expect(error).toMatchObject({
      message: expect.stringContaining('down'),
    })
    expect(down.requests).toHaveLength(3)
    // One voter that answers is a vote cast: the judgment resolves with the verdict and the failed votes.
    const answering = fake('answering', () => vote(true))
    const mixed = failing('mixed')
    const result = await createQuorum({
      profiles: [securityProfile],
    }, {
      profiles: {
        security: {
          research: answering,
          voters: { reachability: mixed, impact: answering, defenses: mixed },
        },
      },
    }).judge({
      diff: PINNED,
      findings: [GIVEN],
    })
    const [verdict] = [
      ...result.kept,
      ...result.discarded,
      ...result.unreviewed,
    ]
    expect(verdict.votes.map(lensVote => lensVote.vote === null)).toEqual([true, false, true])
    expect(answering.requests).toHaveLength(1)
  })

  it('estimates a judgment: no research part, the given findings\' votes, and the refusals of judge', () => {
    const quorum = quorumOf([securityProfile], fake('both', () => ''))
    const review = quorum.estimate({ diff: PINNED })
    const estimate = quorum.estimate({
      diff: PINNED,
      findings: [GIVEN],
    })
    const { security } = estimate.profiles
    expect(security.parts).toEqual([])
    expect(security.expected).toBe(0)
    expect(security.candidates).toBe(0)
    expect(security.votes).toBe(3)
    expect(security.vote).toEqual(review.profiles.security.vote)
    expect(Object.keys(security.vote)).toEqual(['reachability', 'impact', 'defenses'])
    expect(security.worst).toBe(Object.values(review.profiles.security.vote).reduce((sum, bound) => sum + bound, 0))
    expect(estimate.expected).toBe(0)
    expect(estimate.worst).toBe(security.worst)
    // Two findings of a profile are twice the votes, and a cap of the estimate's own bounds them.
    const two = quorum.estimate({
      diff: PINNED,
      findings: [
        GIVEN,
        { ...GIVEN, category: 'CWE-79' },
      ],
    })
    expect(two.profiles.security.votes).toBe(6)
    expect(two.profiles.security.worst).toBe(2 * security.worst)
    expect(thrownIssues(() => quorum.estimate({
      diff: PINNED,
      findings: [
        { ...GIVEN, file: 'b.js', line: 9 },
      ],
    }))).toEqual([
      { path: 'findings.0', message: 'b.js:9 is not in the diff' },
    ])
    expect(thrownIssues(() => quorum.estimate({
      diff: PINNED,
      findings: [
        GIVEN,
        { ...GIVEN, category: 'CWE-79' },
      ],
    }, { findingsCap: 1 }))).toEqual([
      { path: 'findings', message: 'holds 2 findings of security, past the findings cap of 1' },
    ])
    expect(thrownIssues(() => quorum.estimate({ diff: PINNED, findings: [] }))).toEqual([
      { path: 'findings', message: 'must hold at least one finding' },
    ])
    // The estimate of a review is as it was: it names no findings.
    expect(review.profiles.security.parts).toHaveLength(1)
  })
})
