import { describe, expect, it } from 'vitest'
import { bestPracticesProfile } from '../profiles/best-practices.ts'
import { securityProfile } from '../profiles/security.ts'
import { flagged } from '../testing/related.ts'
import { splitDiff } from './diff.ts'
import { ConfigError } from './errors.ts'
import type { CompletionRequest, Provider, QuorumPorts } from './ports.ts'
import { doNotReportInstructions, researchRequest, voteRequest } from './prompts.ts'
import type { PartOf } from './prompts.ts'
import { createQuorum } from './quorum.ts'
import { rulesBlock } from './rules.ts'
import { MAX_VOTE_COVERAGE, mergeCoverage, testCoverageBlock } from './test-coverage.ts'
import { DEFAULT_REPLY_TOKENS, expectedOf, requestTokens, tokenBound } from './tokens.ts'
import type { CoverageReport, Estimate, Finding, Profile, Quorum, QuorumEvent, QuorumOptions, ReviewRule, ScannerIssue, ScannerReport } from './types.ts'
import { MAX_SCANNER_RULE } from './candidates.ts'
import { longestCandidate, longestFinding } from './verify.ts'

/** What a provider keeps over a request's own bound: 512 tokens for the chat template and 16000 for the reply, which the providers here state as an attempt's worst case. */
const RESERVE = 512 + 16_000

const sum = (numbers: readonly number[]): number => numbers.reduce((total, number) => total + number, 0)

/** A provider that states a window, and no usage: the room a request leaves it, and what one attempt of it may cost. */
function windowed(window: number, answer: (request: CompletionRequest) => string): Provider & { readonly requests: CompletionRequest[] } {
  const requests: CompletionRequest[] = []
  return {
    id: 'windowed',
    model: 'windowed-model',
    requests,
    room: request => window - (requestTokens(request) + RESERVE),
    worstCase: request => requestTokens(request) + RESERVE,
    async complete(request) {
      requests.push(request)
      return {
        text: answer(request),
        model: 'windowed-model',
      }
    },
  }
}

/** A provider that states nothing about its window and what an attempt costs: `worstCase` is its own, when it has one. */
function silent(worstCase?: (request: CompletionRequest) => number): Provider {
  return {
    id: 'silent',
    model: 'silent-model',
    ...worstCase === undefined
      ? {}
      : { worstCase },
    async complete() {
      return { text: '{"findings":[]}', model: 'silent-model' }
    },
  }
}

/** One provider for the research and for every lens of the profile. */
function portsFor(profile: Profile, provider: Provider, events?: (event: QuorumEvent) => void): QuorumPorts {
  return {
    profiles: {
      [profile.id]: {
        research: provider,
        voters: Object.fromEntries(profile.lenses.map(lens => [lens.id, provider])),
      },
    },
    ...events === undefined
      ? {}
      : { events },
  }
}

/** A file added whole, in hunks of 50 lines as the all-added writer cuts one, each line some 50 bytes. */
function addedFile(name: string, lines: number): string {
  const hunks: string[] = []
  for (let first = 1; first <= lines; first += 50) {
    const count = Math.min(50, lines - first + 1)
    hunks.push(
      `@@ -0,0 +${first},${count} @@`,
      ...Array.from({ length: count }, (_, index) => `+export const value${first + index} = compute(${first + index}) // ${name}`),
    )
  }
  return [
    `diff --git a/${name} b/${name}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${name}`,
    ...hunks,
  ].join('\n')
}

/** Four files of 300, 40, 700 and 5 lines: a diff of some 55 KB. */
const DIFF = [
  addedFile('a.js', 300),
  addedFile('b.js', 40),
  addedFile('c.js', 700),
  addedFile('d.js', 5),
].join('\n')

const FINDINGS = JSON.stringify({
  findings: [
    {
      file: 'a.js',
      line: 1,
      category: 'CWE-78',
      quote: 'compute(1)',
      summary: 'command injection',
    },
    {
      file: 'c.js',
      line: 350,
      category: 'CWE-89',
      quote: 'compute(350)',
      summary: 'sql injection',
    },
    {
      file: 'd.js',
      line: 5,
      category: 'CWE-22',
      quote: 'compute(5)',
      summary: 'path traversal',
    },
  ],
})

const KEEP = JSON.stringify({ keep: true, reasoning: 'r' })

/** The review of `DIFF` with every voter keeping what research reports once, and its events. */
async function reviewed(window: number): Promise<{ quorum: Quorum, events: QuorumEvent[] }> {
  const events: QuorumEvent[] = []
  let researched = 0
  const finder = windowed(window, (request) => {
    if (request.output.name === 'panel_vote') return KEEP
    researched += 1
    return researched === 1
      ? FINDINGS
      : '{"findings":[]}'
  })
  const quorum = createQuorum({
    profiles: [securityProfile],
    concurrency: 1,
  }, portsFor(securityProfile, finder, event => events.push(event)))
  await quorum.review({ diff: DIFF })
  return { quorum, events }
}

/** The reservations in the order the review sends the parts, the largest first. */
const largestFirst = (reservations: readonly number[]): number[] => reservations.toSorted((a, b) => b - a)

describe('estimate', () => {
  it.each([
    [32_768, 4],
    [200_000, 2],
  ])('states each research part as the review reserves it, and bounds every vote, at a window of %i', async (window, parts) => {
    const { quorum, events } = await reviewed(window)
    const estimate = quorum.estimate({ diff: DIFF })
    const { security } = estimate.profiles
    const calls = events.filter(event => event.type === 'call')
    const research = calls.filter(call => call.role === 'research')
    const votes = calls.filter(call => call.role === 'vote')

    expect(security.parts).toHaveLength(parts)
    // The review sends the parts largest first, and the estimate states them in the plan's order.
    expect(research.map(call => call.spent)).toEqual(largestFirst(security.parts))
    // Three findings, each voted by the three lenses: a vote is as large as its section lets it be, and no larger than its lens's bound.
    expect(votes).toHaveLength(9)
    for (const call of votes) expect(call.spent).toBeLessThanOrEqual(security.vote[call.lens ?? ''])
    expect(sum(calls.map(call => call.spent))).toBeLessThanOrEqual(estimate.worst)
  })

  it('builds each request at the reply budget and the findings its provider\'s window gives, as the review does, so each reservation is the one the review takes', async () => {
    const asked: CompletionRequest[] = []
    const reserve = (request: CompletionRequest): number => requestTokens(request) + 512 + (request.replyTokens ?? 16_000)
    const events: QuorumEvent[] = []
    const finder: Provider & { readonly requests: CompletionRequest[] } = {
      ...windowed(32_768, request => request.output.name === 'panel_vote'
        ? KEEP
        : '{"findings":[]}'),
      window: 32_768,
      worstCase: (request) => {
        asked.push(request)
        return reserve(request)
      },
      room: request => 32_768 - reserve(request),
    }
    const quorum = createQuorum({
      profiles: [securityProfile],
      concurrency: 1,
    }, portsFor(securityProfile, finder, event => events.push(event)))
    // Creating the quorum asked the worst case of a part for its budgets, with N at maxFindings: only the estimate's requests are read here.
    asked.length = 0
    const estimate = quorum.estimate({ diff: DIFF })
    const research = asked.filter(request => request.output.name === 'research_findings')
    const votes = asked.filter(request => request.output.name === 'panel_vote')
    // A window of 32768 gives research 8192 tokens and 15 findings, and a vote the 8192 a quarter of the window holds.
    expect(research.length).toBeGreaterThan(1)
    expect(research.map(request => [
      request.replyTokens,
      request.system.includes('List at most 15 findings,'),
    ])).toEqual(research.map(() => [8192, true]))
    expect(votes.length).toBeGreaterThan(0)
    expect(new Set(votes.map(request => request.replyTokens))).toEqual(new Set([8192]))
    await quorum.review({ diff: DIFF })
    expect(events.filter(event => event.type === 'call').map(call => call.spent)).toEqual(largestFirst(estimate.profiles.security.parts))
  })

  it('counts the research parts at a third of their input and a reply at its usual size, and the votes in the worst case only', () => {
    const finder = windowed(32_768, () => '{"findings":[]}')
    const quorum = createQuorum({
      profiles: [securityProfile],
      maxFindings: 7,
    }, portsFor(securityProfile, finder))
    const estimate = quorum.estimate({ diff: DIFF })
    const { security } = estimate.profiles

    expect(security.parts.length).toBeGreaterThan(1)
    expect(Object.keys(security.vote)).toEqual(['reachability', 'impact', 'defenses'])
    expect(security.votes).toBe(7 * 3)
    // A provider that states no window nor maxTokens is reserved the 16000 tokens of the core's own reply budget.
    expect(security.expected).toBe(sum(security.parts.map(part => Math.ceil((part - 16_000) / 3) + 4096)))
    expect(security.worst).toBeGreaterThan(sum(security.parts) + 7 * sum(Object.values(security.vote)))
    expect(estimate.expected).toBe(security.expected)
    expect(estimate.worst).toBeGreaterThanOrEqual(security.worst)
    expect(finder.requests).toEqual([])
  })

  it('expects a research reply at the lesser of its budget and 4096, not a third of maxTokens', () => {
    const diff = Array.from({ length: 8 }, (_, index) => addedFile(`f${index}.js`, 120)).join('\n')
    const reserve = (request: CompletionRequest): number => requestTokens(request) + 512 + (request.replyTokens ?? 16_000)
    const expectedOf = (parts: readonly number[], reply: number): number => sum(parts.map(part => Math.ceil((part - reply) / 3) + Math.min(reply, 4096)))
    const estimateFor = (provider: Provider): Estimate => createQuorum({
      profiles: [securityProfile],
      partTokens: 10_000,
    }, portsFor(securityProfile, provider)).estimate({ diff })

    for (const maxTokens of [100_000, 2000]) {
      const finder: Provider = {
        ...windowed(240_000, () => '{"findings":[]}'),
        window: 240_000,
        maxTokens,
        worstCase: reserve,
        room: request => 240_000 - reserve(request),
      }
      const { parts, expected } = estimateFor(finder).profiles.security
      expect(parts).toHaveLength(8)
      // Each part's input at a third, and its reply at the lesser of its budget and 4096: a larger maxTokens is headroom.
      expect(expected).toBe(expectedOf(parts, maxTokens))
      if (maxTokens === 100_000) expect(expected).toBeLessThan(sum(parts.map(part => Math.ceil(part / 3))))
    }
    // With nothing stated to size a reply by, the reply is the core's 16000.
    const silentFinder = silent(reserve)
    const alone = estimateFor(silentFinder).profiles.security
    expect(alone.expected).toBe(expectedOf(alone.parts, 16_000))
  })

  it('counts recovery\'s bound for each part, and concurrency of each provider\'s largest reservations for each of its two settings, in worst', () => {
    /** What recovery may spend beyond a part's own reservation: each of three depths holds the diff once, and its 14 pieces repeat one header and the part's fixed text each, with what a piece's position adds. */
    const recoveryBound = (reservation: number, d: number, h: number, extra: number): number => 3 * d + 14 * h + 14 * (reservation - d + extra)
    const headerOf = (section: string): number => tokenBound(section.slice(0, section.indexOf('@@') - 1)) + 1
    const topSum = (bounds: readonly number[], count: number): number => sum([...bounds].sort((a, b) => b - a).slice(0, count))
    const lone: Profile = {
      id: 'lone',
      prompts: { research: 'Find bugs.', vote: 'Judge as {{lens.id}}.' },
      lenses: [
        { id: 'only', question: 'Is it real?' },
      ],
      policy: { high: 'unanimous', medium: 'off', low: 'off' },
    }
    const reserve = (request: CompletionRequest): number => requestTokens(request) + RESERVE
    const ports = (research: Provider, voter: Provider): QuorumPorts => ({
      profiles: {
        lone: {
          research,
          voters: { only: voter },
        },
      },
    })

    // A research of one request: the part is the whole diff, and a piece adds a parts block with a position line alone.
    const small = addedFile('a.js', 3)
    const ask = { findings: 3 }
    const oneRequest = researchRequest('Find bugs.', '', undefined, undefined, ask)
    const asPiece = researchRequest('Find bugs.', '', undefined, {
      piece: { index: 8, count: 8 },
      files: [],
      unlisted: 0,
    }, ask)
    const pieceExtra = requestTokens(asPiece) - requestTokens(oneRequest)
    expect(pieceExtra).toBeGreaterThan(0)
    const researcher: Provider = {
      ...silent(reserve),
      adapts: { thinking: 'low', prompt: true },
    }
    const voter: Provider = {
      ...silent(reserve),
      adapts: { prompt: true },
    }
    const single = createQuorum({
      profiles: [lone],
      maxFindings: 3,
      concurrency: 2,
    }, ports(researcher, voter)).estimate({ diff: small })
    const [reservation] = single.profiles.lone.parts
    const vote = single.profiles.lone.vote.only
    const d = tokenBound(small)
    const bound = recoveryBound(reservation, d, headerOf(small), pieceExtra)
    // The profile counts the part, its recovery and its three votes; the review adds each provider's calls sent once more: the researcher's two settings over its one call (as a piece, its position included), the voter's one over two of its three votes.
    expect(single.profiles.lone.worst).toBe(reservation + bound + 3 * vote)
    expect(single.worst).toBe(single.profiles.lone.worst + 2 * topSum([reservation + pieceExtra], 2) + topSum([vote, vote, vote], 2))

    // A provider that states no adapts sends no probe: nothing is added.
    const plain = createQuorum({
      profiles: [lone],
      maxFindings: 3,
      concurrency: 2,
    }, ports(silent(reserve), silent(reserve))).estimate({ diff: small })
    expect(plain.worst).toBe(plain.profiles.lone.worst)

    // A research in parts, one file to a part: each part's own diff, header and position (the parts block lists the files).
    const files = ['f1.js', 'f2.js', 'f3.js']
    const diff = files.map(name => addedFile(name, 100)).join('\n')
    const sections = files.map(name => splitDiff(diff).get(name) ?? '')
    const partTokens = tokenBound(sections[0]) + 100
    const solo: Provider = {
      ...windowed(200_000, () => '{"findings":[]}'),
      adapts: { thinking: 'low' },
    }
    const profile = securityProfile
    const packed = createQuorum({
      profiles: [profile],
      partTokens,
      concurrency: 2,
    }, portsFor(profile, solo)).estimate({ diff })
    const { security } = packed.profiles
    expect(security.parts).toHaveLength(3)
    const asked = { findings: 50 }
    const instructions = profile.prompts.research
    const partOf = {
      index: 1,
      count: 3,
      files,
      unlisted: 0,
    }
    const partExtra = requestTokens(researchRequest(instructions, '', undefined, {
      ...partOf,
      piece: { index: 8, count: 8 },
    }, asked)) - requestTokens(researchRequest(instructions, '', undefined, partOf, asked))
    expect(partExtra).toBeGreaterThan(0)
    const recovery = sum(security.parts.map((part, index) => part + recoveryBound(part, tokenBound(sections[index]), headerOf(sections[index]), partExtra)))
    expect(security.worst).toBe(recovery + 50 * sum(Object.values(security.vote)))
    // One setting over the two largest of the provider's calls, whether research parts or the votes each lens may cast.
    const calls = [
      ...security.parts.map(part => part + partExtra),
      ...Object.values(security.vote).flatMap(bound => Array.from<number>({ length: 50 }).fill(bound)),
    ]
    expect(packed.worst).toBe(security.worst + topSum(calls, 2))
  })

  it('counts a provider\'s stream setting as two in the adaptation bound', () => {
    const lone: Profile = {
      id: 'lone',
      prompts: { research: 'Find bugs.', vote: 'Judge as {{lens.id}}.' },
      lenses: [
        { id: 'only', question: 'Is it real?' },
      ],
      policy: { high: 'unanimous', medium: 'off', low: 'off' },
    }
    const reserve = (request: CompletionRequest): number => requestTokens(request) + RESERVE
    /** The worst case of a review whose researcher states `adapts`, and whose voter states none. */
    const worstWith = (adapts: Provider['adapts']): number => createQuorum({
      profiles: [lone],
      maxFindings: 3,
      concurrency: 2,
    }, {
      profiles: {
        lone: {
          research: {
            ...silent(reserve),
            ...adapts === undefined
              ? {}
              : { adapts },
          },
          voters: {
            only: silent(reserve),
          },
        },
      },
    }).estimate({
      diff: addedFile('a.js', 3),
    }).worst
    const none = worstWith(undefined)
    const one = worstWith({ thinking: 'low' })
    // A stream steps down twice, a bare stream and whole replies, so it bounds two sends of each call, as two settings do.
    expect(one).toBeGreaterThan(none)
    expect(worstWith({ stream: true })).toBe(none + 2 * (one - none))
    expect(worstWith({ stream: true })).toBe(worstWith({ thinking: 'low', prompt: true }))
    expect(worstWith({ thinking: 'low', stream: true })).toBe(none + 3 * (one - none))
  })

  it('counts each call once more, in the review\'s worst alone, for every provider that states a retry, whatever its thinking', () => {
    const lone: Profile = {
      id: 'lone',
      prompts: { research: 'Find bugs.', vote: 'Judge as {{lens.id}}.' },
      lenses: [
        { id: 'only', question: 'Is it real?' },
      ],
      policy: { high: 'unanimous', medium: 'off', low: 'off' },
    }
    const reserve = (request: CompletionRequest): number => requestTokens(request) + RESERVE
    const estimateOf = (research: Partial<Provider>, voter: Partial<Provider>): Estimate => createQuorum({
      profiles: [lone],
      maxFindings: 3,
      concurrency: 2,
    }, {
      profiles: {
        lone: {
          research: {
            ...silent(reserve),
            ...research,
          },
          voters: {
            only: {
              ...silent(reserve),
              ...voter,
            },
          },
        },
      },
    }).estimate({
      diff: addedFile('a.js', 3),
    })
    const plain = estimateOf({}, {})
    const { worst: profileWorst, vote } = plain.profiles.lone
    expect(plain.worst).toBe(profileWorst)

    const both = estimateOf({ retries: 2 }, { retries: 2 })
    expect(both.profiles.lone.worst).toBe(profileWorst)
    expect(both.worst).toBe(plain.worst + profileWorst)
    // The researcher alone adds its part and its recovery, the voter alone the votes at their bound: the finding cap of 3 each.
    expect(estimateOf({ retries: 2 }, {}).worst).toBe(plain.worst + profileWorst - 3 * vote.only)
    expect(estimateOf({}, { retries: 1 }).worst).toBe(plain.worst + 3 * vote.only)

    // A provider whose thinking the review may lower sends a call once more too, after the adaptation's own try.
    const lowers = {
      adapts: { thinking: 'low' as const },
    }
    const lowered = estimateOf(lowers, lowers)
    expect(estimateOf({ retries: 2, ...lowers }, { retries: 2, ...lowers }).worst).toBe(lowered.worst + lowered.profiles.lone.worst)
    expect(estimateOf({ retries: 0 }, { retries: 0 }).worst).toBe(plain.worst)
    for (const estimate of [
      both,
      estimateOf({ retries: 2 }, {}),
    ]) {
      expect(estimate.inFlight).toBe(plain.inFlight)
      expect(estimate.expected).toBe(plain.expected)
    }
  })

  it('counts the once-more sends of two profiles, each by its own providers\' retries', () => {
    const naming: Profile = { ...securityProfile, id: 'naming' }
    const reserve = (request: CompletionRequest): number => requestTokens(request) + RESERVE
    const estimateOf = (retries: Partial<Provider>): Estimate => createQuorum({
      profiles: [securityProfile, naming],
      maxFindings: 3,
      concurrency: 2,
    }, {
      profiles: Object.fromEntries([securityProfile, naming].map(profile => [
        profile.id,
        {
          research: {
            ...silent(reserve),
            ...profile.id === 'naming'
              ? retries
              : {},
          },
          voters: Object.fromEntries(profile.lenses.map(lens => [
            lens.id,
            {
              ...silent(reserve),
              ...profile.id === 'naming'
                ? retries
                : {},
            },
          ])),
        },
      ])),
    }).estimate({
      diff: addedFile('a.js', 3),
    })
    const plain = estimateOf({})
    expect(plain.worst).toBe(plain.profiles.security.worst + plain.profiles.naming.worst)
    const retried = estimateOf({ retries: 2 })
    expect(retried.worst).toBe(plain.worst + plain.profiles.naming.worst)
    expect(retried.profiles.naming.worst).toBe(plain.profiles.naming.worst)
  })

  it('counts a provider object that serves research and votes once in the adaptations\' bound', () => {
    const lone: Profile = {
      id: 'lone',
      prompts: { research: 'Find bugs.', vote: 'Judge as {{lens.id}}.' },
      lenses: [
        { id: 'only', question: 'Is it real?' },
      ],
      policy: { high: 'unanimous', medium: 'off', low: 'off' },
    }
    const reserve = (request: CompletionRequest): number => requestTokens(request) + RESERVE
    const topSum = (bounds: readonly number[], count: number): number => sum([...bounds].sort((a, b) => b - a).slice(0, count))
    const small = addedFile('a.js', 3)
    const pieceExtra = requestTokens(researchRequest('Find bugs.', '', undefined, {
      piece: { index: 8, count: 8 },
      files: [],
      unlisted: 0,
    }, { findings: 3 })) - requestTokens(researchRequest('Find bugs.', '', undefined, undefined, { findings: 3 }))
    const adapts = { thinking: 'low' as const, prompt: true as const }
    const options = {
      profiles: [lone],
      maxFindings: 3,
      concurrency: 2,
    }
    // The owner's own configuration: one provider object is the research and every voter.
    const one: Provider = {
      ...silent(reserve),
      adapts,
    }
    const shared = createQuorum(options, portsFor(lone, one)).estimate({ diff: small })
    const [reservation] = shared.profiles.lone.parts
    const vote = shared.profiles.lone.vote.only
    // Its two settings count once over its research part (as a piece) and its three votes together, `concurrency` of the largest in all.
    expect(shared.worst).toBe(shared.profiles.lone.worst + 2 * topSum([
      reservation + pieceExtra,
      vote,
      vote,
      vote,
    ], 2))
    // Two objects of the same states, as two providers would be, each count their own calls: more than the one object does.
    const separate = createQuorum(options, {
      profiles: {
        lone: {
          research: {
            ...silent(reserve),
            adapts,
          },
          voters: {
            only: {
              ...silent(reserve),
              adapts,
            },
          },
        },
      },
    }).estimate({ diff: small })
    expect(separate.worst).toBe(separate.profiles.lone.worst + 2 * topSum([reservation + pieceExtra], 2) + 2 * topSum([vote, vote, vote], 2))
    expect(separate.worst).toBeGreaterThan(shared.worst)
  })

  it('states the N each profile\'s research asks for, and its provider', () => {
    const profile = (id: string): Profile => ({
      id,
      prompts: { research: 'Find bugs.', vote: 'Judge as {{lens.id}}.' },
      lenses: [
        { id: 'only', question: 'Is it real?' },
      ],
      policy: { high: 'unanimous', medium: 'off', low: 'off' },
    })
    const small: Provider = {
      ...windowed(32_768, () => '{"findings":[]}'),
      window: 32_768,
    }
    const estimate = createQuorum({
      profiles: [
        profile('tight'),
        profile('free'),
      ],
    }, {
      profiles: {
        tight: {
          research: small,
          voters: { only: small },
        },
        free: {
          research: silent(),
          voters: {
            only: silent(),
          },
        },
      },
    }).estimate({
      diff: addedFile('a.js', 3),
    })

    // A window of 32768 gives research 8192 tokens and 15 findings; a provider that states none asks for maxFindings.
    expect(estimate.maxFindings).toBe(50)
    expect(estimate.profiles.tight).toMatchObject({ findings: 15, provider: 'windowed' })
    expect(estimate.profiles.free).toMatchObject({ findings: 50, provider: 'silent' })
  })

  it('states each profile\'s own maxFindings beside the findings its requests ask for', () => {
    const naming: Profile = {
      id: 'naming',
      prompts: { research: 'Review this diff for names that mislead.', vote: 'Judge as {{lens.id}}.' },
      lenses: [
        { id: 'only', question: 'Does the name mislead?' },
      ],
      policy: { high: 'unanimous', medium: 'off', low: 'off' },
    }
    const model = silent()
    const estimate = createQuorum({
      profiles: [
        securityProfile,
        { ...naming, maxFindings: 20 },
      ],
    }, {
      profiles: {
        ...portsFor(securityProfile, model).profiles,
        ...portsFor(naming, model).profiles,
      },
    }).estimate({
      diff: addedFile('a.js', 3),
    })

    expect(estimate.profiles.naming).toMatchObject({ findings: 20, maxFindings: 20 })
    expect(estimate.profiles.security).toMatchObject({ findings: 50, maxFindings: 50 })
    expect(estimate.maxFindings).toBe(50)
  })

  it('keeps fits to expected and inFlight within the cap', () => {
    const diff = Array.from({ length: 8 }, (_, index) => addedFile(`f${index}.js`, 120)).join('\n')
    const reserve = (request: CompletionRequest): number => requestTokens(request) + 512 + (request.replyTokens ?? 16_000)
    const finder: Provider = {
      ...windowed(240_000, () => '{"findings":[]}'),
      window: 240_000,
      maxTokens: 100_000,
      worstCase: reserve,
      room: request => 240_000 - reserve(request),
      adapts: { thinking: 'low', prompt: true },
    }
    const estimateAt = (maxReviewTokens: number): Estimate => createQuorum({
      profiles: [securityProfile],
      partTokens: 10_000,
      maxReviewTokens,
    }, portsFor(securityProfile, finder)).estimate({ diff })
    const { expected, inFlight, worst } = estimateAt(2_000_000)
    const needed = expected + inFlight

    // The worst case, which counts every part recovered, is many times the cap, and `fits` leaves it out.
    expect(worst).toBeGreaterThan(5 * needed)
    expect(estimateAt(needed)).toMatchObject({ fits: true, worst })
    expect(estimateAt(needed - 1).fits).toBe(false)
  })

  it('estimates a blank diff, and one whose every file is excluded, as no call', () => {
    const finder = windowed(32_768, () => '{"findings":[]}')
    const none: Estimate = {
      profiles: {
        security: {
          parts: [],
          votes: 0,
          candidates: 0,
          vote: {},
          expected: 0,
          worst: 0,
          findings: 50,
          maxFindings: 50,
          provider: 'windowed',
          documents: { research: 0, vote: 0 },
        },
      },
      expected: 0,
      worst: 0,
      inFlight: 0,
      maxFindings: 50,
      findingsCap: 50,
      maxReviewTokens: 2_000_000,
      reviewTimeoutMs: 1_800_000,
      fits: true,
      held: 0,
    }
    const quorum = createQuorum({
      profiles: [securityProfile],
    }, portsFor(securityProfile, finder))
    expect(quorum.estimate({ diff: '' })).toEqual(none)
    expect(quorum.estimate({ diff: '  \n' })).toEqual(none)
    const excluding = createQuorum({
      profiles: [securityProfile],
      exclude: ['*.js'],
    }, portsFor(securityProfile, finder))
    expect(excluding.estimate({ diff: DIFF })).toEqual(none)
    expect(finder.requests).toEqual([])
  })

  it('reserves the concurrency largest bounds as what is in flight at once', () => {
    const lone: Profile = {
      id: 'lone',
      prompts: { research: 'Find bugs.', vote: 'Judge as {{lens.id}}.' },
      lenses: [
        { id: 'only', question: 'Is it real?' },
      ],
      policy: { high: 'unanimous', medium: 'off', low: 'off' },
    }
    const other: Profile = { ...lone, id: 'other' }
    const inFlight = (profiles: Profile[], concurrency: number): number => createQuorum({ profiles, concurrency, maxFindings: 3 }, {
      profiles: Object.fromEntries(profiles.map(profile => [
        profile.id,
        {
          research: silent(() => 10),
          voters: {
            only: silent(() => 50),
          },
        },
      ])),
    }).estimate({
      diff: addedFile('a.js', 3),
    }).inFlight

    // One research part of 10, and one lens's vote of 50 counted three times, as three findings may be voted at once.
    expect(inFlight([lone], 1)).toBe(50)
    expect(inFlight([lone], 3)).toBe(150)
    expect(inFlight([lone], 4)).toBe(160)
    expect(inFlight([lone], 100)).toBe(160)
    // The limit is the review's, so the profiles share it.
    expect(inFlight([lone, other], 4)).toBe(200)
    expect(inFlight([lone, other], 100)).toBe(320)
  })

  it('counts each lens\'s votes at the findingsCap its limits give, in votes, worst and inFlight, and sizes its requests by maxFindings', () => {
    const finder = windowed(32_768, () => '{"findings":[]}')
    const quorum = createQuorum({
      profiles: [securityProfile],
    }, portsFor(securityProfile, finder))
    const plain = quorum.estimate({ diff: DIFF })
    const capped = quorum.estimate({ diff: DIFF }, { findingsCap: 60 })
    const bounds = sum(Object.values(plain.profiles.security.vote))

    expect(plain.findingsCap).toBe(50)
    expect(capped.findingsCap).toBe(60)
    expect(capped.maxFindings).toBe(50)
    expect(plain.profiles.security.votes).toBe(50 * 3)
    expect(capped.profiles.security.votes).toBe(60 * 3)
    expect(capped.worst).toBe(plain.worst + (60 - 50) * bounds)
    // The requests are sized by maxFindings: the parts' reservations, the findings they ask for and the expected spend do not move.
    expect(capped.profiles.security.parts).toEqual(plain.profiles.security.parts)
    expect(capped.profiles.security.findings).toBe(plain.profiles.security.findings)
    expect(capped.expected).toBe(plain.expected)
    expect(capped.profiles.security.vote).toEqual(plain.profiles.security.vote)

    // With few findings asked, a lens's vote counts up to the cap in what runs at once: one research part of 10, and a vote of 50 counted findingsCap times.
    const lone: Profile = {
      id: 'lone',
      prompts: { research: 'Find bugs.', vote: 'Judge as {{lens.id}}.' },
      lenses: [
        { id: 'only', question: 'Is it real?' },
      ],
      policy: { high: 'unanimous', medium: 'off', low: 'off' },
    }
    const small = createQuorum({
      profiles: [lone],
      maxFindings: 1,
      concurrency: 4,
    }, {
      profiles: {
        lone: {
          research: silent(() => 10),
          voters: {
            only: silent(() => 50),
          },
        },
      },
    })
    const input = {
      diff: addedFile('a.js', 3),
    }
    expect(small.estimate(input).inFlight).toBe(10 + 50)
    expect(small.estimate(input, { findingsCap: 3 }).inFlight).toBe(10 + 3 * 50)
    expect(small.estimate(input, { findingsCap: 3 }).findingsCap).toBe(3)
    expect(small.estimate(input).findingsCap).toBe(1)
    expect(small.estimate(input, { findingsCap: 3 }).profiles.lone.parts).toEqual(small.estimate(input).profiles.lone.parts)
  })

  it('counts in flight each provider\'s start of its largest bounds, at most 16 in all, and the adaptations at the ceiling', () => {
    const wide: Profile = {
      id: 'wide',
      prompts: { research: 'Find bugs.', vote: 'Judge as {{lens.id}}.' },
      lenses: ['l1', 'l2', 'l3', 'l4', 'l5'].map(id => ({ id, question: 'Is it real?' })),
      policy: { high: 'unanimous', medium: 'off', low: 'off' },
    }
    /** The bound of each lens's vote: 10 for l1 up to 50 for l5, and 5 for the research part. */
    const portsOf = (voters: Partial<Provider> = {}): QuorumPorts => ({
      profiles: {
        wide: {
          research: silent(() => 5),
          voters: Object.fromEntries(wide.lenses.map((lens, index) => [
            lens.id,
            {
              ...silent(() => 10 * (index + 1)),
              ...lens.id === 'l5'
                ? voters
                : {},
            },
          ])),
        },
      },
    })
    const estimateOf = (options: Partial<QuorumOptions>, ports: QuorumPorts = portsOf()): Estimate => createQuorum({
      profiles: [wide],
      ...options,
    }, ports).estimate({
      diff: addedFile('a.js', 3),
    })

    // Each lens may cast 4 votes: each provider's lane starts at 4, so each counts its four calls, and the 16 largest of the 21 are in flight: 50, 40, 30 and 20, four times each.
    expect(estimateOf({ maxFindings: 4 }).inFlight).toBe(4 * (50 + 40 + 30 + 20))
    // With one vote of each lens there are 6 calls, all in flight: a provider of one call counts it once.
    expect(estimateOf({ maxFindings: 1 }).inFlight).toBe(5 + 10 + 20 + 30 + 40 + 50)
    // A lane at the slots the server states starts there: l5's two calls, then the 14 largest of the rest.
    expect(estimateOf({ maxFindings: 4 }, portsOf({ slots: 2 })).inFlight).toBe(2 * 50 + 4 * 40 + 4 * 30 + 4 * 20 + 2 * 10)
    // concurrency set is today's one limit over every provider.
    expect(estimateOf({ maxFindings: 4, concurrency: 3 }).inFlight).toBe(3 * 50)
    expect(estimateOf({ maxFindings: 4, concurrency: 100 }).inFlight).toBe(4 * (50 + 40 + 30 + 20 + 10) + 5)

    // The adaptations of a provider that states one are bounded at the ceiling of 16 of its calls, not at a lane's start.
    const worstOf = (options: Partial<QuorumOptions>): number => estimateOf({ maxFindings: 30, ...options }, portsOf({
      adapts: { prompt: true },
    })).worst
    expect(worstOf({})).toBe(worstOf({ concurrency: 16 }))
    expect(worstOf({})).toBeGreaterThan(worstOf({ concurrency: 4 }))
    expect(worstOf({ concurrency: 4 })).toBeGreaterThan(estimateOf({ maxFindings: 30 }, portsOf()).worst)
  })

  it('takes the largest section for a voter that states no room, and fills the room of one whose room it exceeds', () => {
    const style: Profile = {
      id: 'style',
      prompts: { research: 'Find style issues.', vote: 'Judge as {{lens.id}}.' },
      lenses: [
        { id: 'free', question: 'Is it real?' },
        { id: 'roomy', question: 'Is it real?' },
        { id: 'tight', question: 'Is it real?' },
      ],
      policy: { high: 'unanimous', medium: 'off', low: 'off' },
    }
    const diff = [
      addedFile('small.js', 3),
      addedFile('big.js', 200),
    ].join('\n')
    const big = splitDiff(diff).get('big.js') ?? ''
    const quorum = createQuorum({
      profiles: [style],
    }, {
      profiles: {
        style: {
          research: silent(),
          voters: {
            free: silent(request => requestTokens(request) + RESERVE),
            roomy: windowed(200_000, () => KEEP),
            tight: windowed(25_000, () => KEEP),
          },
        },
      },
    })
    const cited: Finding = {
      id: 'finding',
      fingerprint: 'a1b2c3d4e5f60718:1',
      profile: 'style',
      file: 'big.js',
      line: Number.MAX_SAFE_INTEGER,
      category: 'x'.repeat(80),
      summary: 'x'.repeat(500),
      evidence: 'x'.repeat(2000),
      quoteMatched: true,
      foundBy: { kind: 'model' },
    }
    const whole = (lens: string): number => requestTokens(voteRequest(`Judge as ${lens}.`, cited, big)) + RESERVE
    const { vote } = quorum.estimate({ diff }).profiles.style

    // The finding at the caps with the largest section in full: a voter with no room, and one whose room holds it.
    expect(vote.free).toBe(whole('free'))
    expect(vote.roomy).toBe(whole('roomy'))
    // The section exceeds the room of `tight`, so its vote is the partial request filled to that room: the window it states.
    expect(vote.tight).toBe(25_000)
    expect(vote.tight).toBeLessThan(whole('tight'))
  })

  it('reads the whole diff as one part for a research provider that states no room', () => {
    const quorum = createQuorum({
      profiles: [securityProfile],
    }, portsFor(securityProfile, silent(request => requestTokens(request) + RESERVE)))
    const { parts } = quorum.estimate({ diff: DIFF }).profiles.security
    expect(parts).toEqual([requestTokens(researchRequest(securityProfile.prompts.research, DIFF)) + RESERVE])
  })

  it('estimates the diff less its held files, and counts a file the input sends', () => {
    const quorum = createQuorum({
      profiles: [securityProfile],
    }, portsFor(securityProfile, silent(request => requestTokens(request) + RESERVE)))
    const whole = `${addedFile('.env', 40)}\n${DIFF}`
    const reservation = (diff: string): number => requestTokens(researchRequest(securityProfile.prompts.research, diff)) + RESERVE
    expect(quorum.estimate({ diff: whole }).profiles.security.parts).toEqual([
      reservation(DIFF),
    ])
    expect(quorum.estimate({ diff: whole })).toEqual(quorum.estimate({ diff: DIFF }))
    expect(quorum.estimate({
      diff: whole,
      send: ['.env'],
    }).profiles.security.parts).toEqual([
      reservation(whole),
    ])
    expect(quorum.estimate({
      diff: whole,
      send: ['./.env'],
    }).profiles.security.parts).toEqual([
      reservation(DIFF),
    ])
  })

  it('fits exactly when the expected spend and what is in flight are at most the cap', () => {
    const finder = windowed(32_768, () => '{"findings":[]}')
    const estimateAt = (maxReviewTokens: number): Estimate => createQuorum({
      profiles: [securityProfile],
      maxReviewTokens,
    }, portsFor(securityProfile, finder)).estimate({ diff: DIFF })
    const { expected, inFlight } = estimateAt(2_000_000)
    expect(expected).toBeGreaterThan(0)
    expect(inFlight).toBeGreaterThan(0)

    expect(estimateAt(expected + inFlight)).toMatchObject({ fits: true, maxReviewTokens: expected + inFlight })
    expect(estimateAt(expected + inFlight - 1)).toMatchObject({ fits: false, maxReviewTokens: expected + inFlight - 1 })
  })

  it('estimates with the limits it is given, and counts the research parts the cap holds', () => {
    const finder = windowed(32_768, () => '{"findings":[]}')
    const quorum = createQuorum({
      profiles: [securityProfile],
    }, portsFor(securityProfile, finder))
    const input = { diff: DIFF }
    const { expected, inFlight, profiles } = quorum.estimate(input)
    const parts = profiles.security.parts.length
    expect(parts).toBeGreaterThan(1)

    // The quorum's limits when none are given, the limits given when they are.
    expect(quorum.estimate(input)).toMatchObject({
      maxReviewTokens: 2_000_000,
      reviewTimeoutMs: 1_800_000,
      fits: true,
      held: parts,
    })
    expect(quorum.estimate(input, { maxReviewTokens: Number.MAX_SAFE_INTEGER, reviewTimeoutMs: 5000 })).toMatchObject({
      maxReviewTokens: Number.MAX_SAFE_INTEGER,
      reviewTimeoutMs: 5000,
      fits: true,
      held: parts,
    })
    expect(quorum.estimate(input, { reviewTimeoutMs: 5000 })).toMatchObject({ maxReviewTokens: 2_000_000, reviewTimeoutMs: 5000 })
    expect(quorum.estimate(input, { maxReviewTokens: expected + inFlight - 1 })).toMatchObject({ fits: false, held: parts - 1 })
    // A cap below what the calls in flight reserve holds no part.
    expect(quorum.estimate(input, { maxReviewTokens: inFlight - 1 })).toMatchObject({ fits: false, held: 0 })

    // The prefix that fits in between: each part adds its expected spend to what is in flight, in the order they are sent.
    const heldAt = (maxReviewTokens: number): number => quorum.estimate(input, { maxReviewTokens }).held
    const needed = Array.from({ length: parts }, (_, index) => {
      let low = inFlight
      let high = inFlight + expected
      while (low < high) {
        const middle = Math.floor((low + high) / 2)
        if (heldAt(middle) > index) high = middle
        else low = middle + 1
      }
      return low
    })
    expect(needed.at(-1)).toBe(expected + inFlight)
    expect(needed[0]).toBeGreaterThan(inFlight)
    expect(needed).toEqual([...needed].sort((a, b) => a - b))
    expect(new Set(needed).size).toBe(parts)
    for (const [index, cap] of needed.entries()) {
      expect(heldAt(cap)).toBe(index + 1)
      expect(heldAt(cap - 1)).toBe(index)
    }
  })

  it('counts the parts the cap holds in the order they are sent', () => {
    const finder = windowed(32_768, () => '{"findings":[]}')
    const quorum = createQuorum({
      profiles: [securityProfile],
    }, portsFor(securityProfile, finder))
    const { profiles, inFlight } = quorum.estimate({ diff: DIFF })
    const { parts } = profiles.security
    // The parts keep the plan's order; the first is not the largest, so the order they are sent in differs from it.
    const largest = Math.max(...parts)
    expect(parts[0]).toBeLessThan(largest)
    const first = expectedOf(largest, DEFAULT_REPLY_TOKENS)
    const heldAt = (maxReviewTokens: number): number => quorum.estimate({ diff: DIFF }, { maxReviewTokens }).held
    expect(heldAt(inFlight + first - 1)).toBe(0)
    expect(heldAt(inFlight + first)).toBe(1)
    // The smallest is sent last: the cap that holds all but one holds all the parts but it.
    const all = sum(parts.map(part => expectedOf(part, DEFAULT_REPLY_TOKENS)))
    const last = expectedOf(Math.min(...parts), DEFAULT_REPLY_TOKENS)
    expect(heldAt(inFlight + all)).toBe(parts.length)
    expect(heldAt(inFlight + all - last)).toBe(parts.length - 1)
    expect(heldAt(inFlight + all - 1)).toBe(parts.length - 1)
  })

  it('counts the research parts of every profile, in profile order', () => {
    const other: Profile = { ...securityProfile, id: 'other' }
    const finder = windowed(32_768, () => '{"findings":[]}')
    const quorum = createQuorum({
      profiles: [securityProfile, other],
    }, {
      profiles: {
        ...portsFor(securityProfile, finder).profiles,
        ...portsFor(other, finder).profiles,
      },
    })
    const { profiles, expected, inFlight, held } = quorum.estimate({ diff: DIFF }, { maxReviewTokens: Number.MAX_SAFE_INTEGER })
    expect(held).toBe(profiles.security.parts.length + profiles.other.parts.length)
    // One expected spend short of the whole holds every part but the last profile's last.
    expect(quorum.estimate({ diff: DIFF }, { maxReviewTokens: expected + inFlight - 1 }).held).toBe(held - 1)
  })

  it('makes the same worst case whatever the cap', () => {
    const finder = windowed(32_768, () => '{"findings":[]}')
    const quorum = createQuorum({
      profiles: [securityProfile],
    }, portsFor(securityProfile, finder))
    const { maxReviewTokens, fits, held, ...usual } = quorum.estimate({ diff: DIFF })
    for (const cap of [1, 1_000_000, Number.MAX_SAFE_INTEGER]) {
      const { maxReviewTokens: given, fits: _fits, held: _held, ...same } = quorum.estimate({ diff: DIFF }, { maxReviewTokens: cap })
      expect(given).toBe(cap)
      expect(same).toEqual(usual)
    }
    expect(maxReviewTokens).toBe(2_000_000)
    expect(fits && held > 0).toBe(true)
  })

  it('counts a review\'s repository guidelines in each research part and vote', () => {
    const naming: Profile = {
      id: 'naming',
      prompts: { research: 'Review this diff for names that mislead.', vote: 'Judge {{lens.id}}: {{lens.question}}' },
      lenses: [
        { id: 'clarity', question: 'Does the name mislead?' },
        { id: 'brevity', question: 'Is the name longer than it needs to be?' },
      ],
    }
    const finder = windowed(200_000, () => '{"findings":[]}')
    const quorum = createQuorum({
      profiles: [naming],
    }, portsFor(naming, finder))
    const guideline = (text: string): NonNullable<Parameters<Quorum['estimate']>[0]['context']> => ({
      documents: [
        {
          profile: 'naming',
          kind: 'guidelines',
          origin: {
            kind: 'repository',
            path: 'REVIEW.md',
            commit: 'c'.repeat(40),
          },
          text,
        },
      ],
    })
    const none = quorum.estimate({ diff: DIFF }).profiles.naming
    const given = quorum.estimate({
      diff: DIFF,
      context: guideline('g'.repeat(4096)),
    }).profiles.naming
    expect(none.parts.length).toBeGreaterThan(1)
    expect(given.parts).toHaveLength(none.parts.length)
    // A byte of the guideline is a token of the bound, and its block's description line and fence come with it.
    const deltas = given.parts.map((part, index) => part - none.parts[index])
    expect(new Set(deltas).size).toBe(1)
    expect(deltas[0]).toBeGreaterThan(4096)
    expect(deltas[0]).toBeLessThan(4096 + 600)
    const voteDeltas = Object.entries(given.vote).map(([lens, bound]) => bound - none.vote[lens])
    expect(voteDeltas).toHaveLength(2)
    expect(new Set(voteDeltas).size).toBe(1)
    expect(voteDeltas[0]).toBeGreaterThan(4096)
    expect(voteDeltas[0]).toBeLessThan(4096 + 600)
    expect(given.worst).toBeGreaterThan(none.worst)
    // A blank document, and one that is missing, add nothing, and the quorum's own estimate is unchanged by them.
    expect(quorum.estimate({
      diff: DIFF,
      context: guideline('  \n'),
    }).profiles.naming).toEqual(none)
    expect(quorum.estimate({
      diff: DIFF,
      context: { documents: [] },
    }).profiles.naming).toEqual(none)
    expect(finder.requests).toEqual([])
  })

  it('states what a profile\'s documents add to each research request and each vote', () => {
    const naming: Profile = {
      id: 'naming',
      prompts: { research: 'Review this diff for names that mislead.', vote: 'Judge {{lens.id}}: {{lens.question}}' },
      lenses: [
        { id: 'clarity', question: 'Does the name mislead?' },
        { id: 'brevity', question: 'Is the name longer than it needs to be?' },
      ],
    }
    const estimateOf = (profile: Profile, input: Parameters<Quorum['estimate']>[0] = { diff: DIFF }): Estimate['profiles'][string] => createQuorum({
      profiles: [profile],
    }, portsFor(profile, windowed(200_000, () => '{"findings":[]}'))).estimate(input).profiles[profile.id]
    // The reservation of a request is its own bound and the provider's reserve, so what a document adds is the difference of the requests built with and without it.
    const reserved = (request: CompletionRequest): number => requestTokens(request) + RESERVE
    const ask = { findings: 50, replyTokens: 21_024 }
    const research = (guidelines?: string, doNotReport?: string): number => reserved(researchRequest(doNotReportInstructions(naming.prompts.research, doNotReport), '', guidelines, undefined, ask))
    const vote = (guidelines?: string): number => reserved(voteRequest('Judge', longestFinding(''), '', guidelines, false, { replyTokens: 9216 }))
    const guidelines = 'g'.repeat(4096)
    const doNotReport = 'd'.repeat(1000)

    // No document adds nothing, for a profile of any kind.
    expect(estimateOf(naming).documents).toEqual({ research: 0, vote: 0 })
    expect(estimateOf(securityProfile).documents).toEqual({ research: 0, vote: 0 })
    // A guideline adds its bytes and its block's own words to a research request and to a vote.
    const guided = estimateOf({ ...naming, guidelines }).documents
    expect(guided).toEqual({ research: research(guidelines) - research(), vote: vote(guidelines) - vote() })
    expect(guided.research).toBeGreaterThan(4096)
    expect(guided.research).toBeLessThan(4096 + 600)
    expect(guided.vote).toBeGreaterThan(4096)
    expect(guided.vote).toBeLessThan(4096 + 600)
    // The do-not-report text reaches the research alone: it adds to the request and never to a vote.
    const both = estimateOf({ ...naming, guidelines, doNotReport }).documents
    expect(both).toEqual({ research: research(guidelines, doNotReport) - research(), vote: guided.vote })
    expect(both.research).toBeGreaterThan(guided.research + 1000)
    expect(estimateOf({ ...naming, doNotReport }).documents).toEqual({ research: research(undefined, doNotReport) - research(), vote: 0 })
    // A document a review brings counts as the profile's own does.
    expect(estimateOf(naming, {
      diff: DIFF,
      context: {
        documents: [
          {
            profile: 'naming',
            kind: 'guidelines',
            origin: {
              kind: 'repository',
              path: 'REVIEW.md',
              commit: 'c'.repeat(40),
            },
            text: guidelines,
          },
        ],
      },
    }).documents).toEqual(guided)
    // A profile whose research makes no call adds nothing to any.
    expect(estimateOf({ ...naming, guidelines }, { diff: '' }).documents).toEqual({ research: 0, vote: 0 })
  })

  it('counts the rules sent in each research part, and in documents.research', () => {
    const rules: ReviewRule[] = [
      {
        id: 'no-any',
        text: 'No any outside tests.',
        paths: ['src/**'],
      },
      { id: 'license', text: 'Each file starts with the license header.' },
    ]
    const bare: Profile = {
      id: 'naming',
      prompts: { research: 'Review this diff for names that mislead.', vote: 'Judge {{lens.id}}: {{lens.question}}' },
      lenses: [
        { id: 'clarity', question: 'Does the name mislead?' },
        { id: 'brevity', question: 'Is the name longer than it needs to be?' },
      ],
    }
    const listed: Profile = { ...bare, rules }
    // A window that holds a part by `partTokens` alone, so rules or none, a diff is packed into the same parts.
    const estimateOf = (profile: Profile, diff: string): Estimate['profiles'][string] => createQuorum({
      profiles: [profile],
      partTokens: 8192,
    }, portsFor(profile, windowed(200_000, () => '{"findings":[]}'))).estimate({ diff }).profiles[profile.id]
    const reserved = (request: CompletionRequest): number => requestTokens(request) + RESERVE
    const ask = { findings: 50, replyTokens: 21_024 }
    /** The request over no diff of a profile that sends `sent`, or of one that lists none, whole or as a part of a change. */
    const research = (sent?: readonly ReviewRule[], part?: PartOf): number => reserved(researchRequest(bare.prompts.research, '', undefined, part, ask, sent))
    // A part's request holds a parts block, so the rules block is a third block beside it, where a whole request's is a second.
    const inPart = {
      index: 1,
      count: 2,
      files: [],
      unlisted: 0,
    }
    const mixed = [
      addedFile('src/x.ts', 400),
      addedFile('docs/a.md', 200),
    ].join('\n')
    const docs = addedFile('docs/a.md', 200)

    const both = estimateOf(listed, mixed)
    const plain = estimateOf(bare, mixed)
    expect(plain.parts.length).toBeGreaterThan(1)
    expect(both.parts).toHaveLength(plain.parts.length)
    // A change of both kinds of file sends both rules in every part, whatever the part holds: the same block, so the same bound over the parts' own.
    const added = research(rules, inPart) - research(undefined, inPart)
    expect(added).toBeGreaterThan(Buffer.byteLength(rulesBlock(rules)))
    expect(both.parts.map((part, index) => part - plain.parts[index])).toEqual(plain.parts.map(() => added))
    // A change of docs alone sends the license rule alone.
    const onlyDocs = estimateOf(listed, docs)
    const plainDocs = estimateOf(bare, docs)
    expect(plainDocs.parts.length).toBeGreaterThan(1)
    const addedDocs = research([rules[1]], inPart) - research(undefined, inPart)
    expect(addedDocs).toBeLessThan(added)
    expect(onlyDocs.parts.map((part, index) => part - plainDocs.parts[index])).toEqual(plainDocs.parts.map(() => addedDocs))
    // documents.research is the block alone, the sixth field being part of the instructions: the request with the rules sent less the one with an empty block.
    // A vote carries the largest rule sent, as the vote of a finding that cites it does, so documents.vote is what that one rule adds to a vote.
    const voteAdd = (rule: ReviewRule): number => reserved(voteRequest('Judge', longestFinding(''), '', undefined, false, { replyTokens: 9216 }, rule)) - reserved(voteRequest('Judge', longestFinding(''), '', undefined, false, { replyTokens: 9216 }))
    expect(both.documents).toEqual({
      research: research(rules) - research([]),
      vote: voteAdd(rules[1]),
    })
    expect(onlyDocs.documents).toEqual({
      research: research([rules[1]]) - research([]),
      vote: voteAdd(rules[1]),
    })
    expect(plain.documents).toEqual({ research: 0, vote: 0 })
    expect(both.documents.research).toBeGreaterThan(Buffer.byteLength(rulesBlock(rules)))
    // Each vote's bound holds that one rule more than the profile with none: the license rule, the longer of the two.
    expect(voteAdd(rules[1])).toBeGreaterThan(voteAdd(rules[0]))
    for (const lens of ['clarity', 'brevity']) {
      expect(both.vote[lens] - plain.vote[lens]).toBe(voteAdd(rules[1]))
      expect(onlyDocs.vote[lens] - plainDocs.vote[lens]).toBe(voteAdd(rules[1]))
    }
    // A profile whose research makes no call adds nothing to any.
    expect(estimateOf(listed, '').documents).toEqual({ research: 0, vote: 0 })
  })

  it('states no call for a profile that requires a rule and sends none, and counts the largest rule sent in each vote', () => {
    const rules: ReviewRule[] = [
      {
        id: 'no-any',
        text: 'No any outside tests.',
        paths: ['src/**'],
      },
      {
        id: 'license',
        text: 'Each file starts with the license header, and the notice names its year.',
        paths: ['src/**', 'docs/**'],
      },
    ]
    const naming: Profile = {
      id: 'naming',
      prompts: { research: 'Review this diff for names that mislead.', vote: 'Judge {{lens.id}}: {{lens.question}}' },
      lenses: [
        { id: 'clarity', question: 'Does the name mislead?' },
        { id: 'brevity', question: 'Is the name longer than it needs to be?' },
      ],
    }
    const estimateOf = (profile: Profile, diff: string): Estimate => createQuorum({
      profiles: [profile],
      partTokens: 8192,
    }, portsFor(profile, windowed(200_000, () => '{"findings":[]}'))).estimate({ diff })
    const docs = addedFile('docs/a.md', 200)
    const source = addedFile('src/x.ts', 200)
    const required: Profile = {
      ...naming,
      rules: [rules[0]],
      requireRule: true,
    }
    // A change of docs and the rule of src alone: it sends none, so the profile's research makes no call and nothing is reserved.
    const none = estimateOf(required, docs)
    expect(none.profiles.naming).toEqual({
      parts: [],
      votes: 0,
      candidates: 0,
      vote: {},
      expected: 0,
      worst: 0,
      findings: 50,
      maxFindings: 50,
      provider: 'windowed',
      documents: { research: 0, vote: 0 },
    })
    expect(none).toMatchObject({
      expected: 0,
      worst: 0,
      inFlight: 0,
      held: 0,
      fits: true,
    })
    // The same profile, as it states it, with no requireRule, or with a change the rule applies to, makes calls.
    expect(estimateOf({ ...required, requireRule: false }, docs).profiles.naming.parts.length).toBeGreaterThan(0)
    expect(estimateOf(required, source).profiles.naming.parts.length).toBeGreaterThan(0)
    // A profile that requires a rule and lists none sends none, too.
    expect(estimateOf({ ...naming, requireRule: true }, source).profiles.naming.parts).toEqual([])
    // A review that sends a rule counts the largest one sent in each lens's vote: the change of src sends both, whose longer is the license's.
    const listed = estimateOf({ ...naming, rules }, source)
    const plain = estimateOf(naming, source)
    const reserved = (request: CompletionRequest): number => requestTokens(request) + RESERVE
    const add = (rule: ReviewRule): number => reserved(voteRequest('Judge', longestFinding(''), '', undefined, false, { replyTokens: 9216 }, rule)) - reserved(voteRequest('Judge', longestFinding(''), '', undefined, false, { replyTokens: 9216 }))
    expect(add(rules[1])).toBeGreaterThan(add(rules[0]))
    for (const lens of ['clarity', 'brevity']) expect(listed.profiles.naming.vote[lens] - plain.profiles.naming.vote[lens]).toBe(add(rules[1]))
    expect(listed.profiles.naming.documents.vote).toBe(add(rules[1]))
    // A change of docs sends the license rule alone, and a change that sends none counts no rule in a vote.
    const license = estimateOf({ ...naming, rules }, docs)
    expect(license.profiles.naming.documents.vote).toBe(add(rules[1]))
    const lone = estimateOf({
      ...naming,
      rules: [rules[0]],
    }, docs)
    expect(lone.profiles.naming.vote).toEqual(estimateOf(naming, docs).profiles.naming.vote)
    expect(lone.profiles.naming.documents).toEqual({ research: 0, vote: 0 })
  })

  describe('a review that reads test coverage', () => {
    const bare: Profile = {
      id: 'naming',
      prompts: { research: 'Review this diff for names that mislead.', vote: 'Judge {{lens.id}}: {{lens.question}}' },
      lenses: [
        { id: 'absent', question: 'Is a test missing?', testCoverage: true },
        { id: 'clarity', question: 'Does the name mislead?' },
      ],
      policy: { high: 'unanimous', medium: 'off', low: 'off' },
    }
    const reading: Profile = { ...bare, testCoverage: true }
    /** A report that lists each odd line of both files with no hit and each even one with a hit: a block of many ranges for each file. */
    const report: CoverageReport = {
      problems: [],
      unreadable: 0,
      unmapped: 0,
      files: ['a.js', 'b.js'].map(path => ({
        path,
        lines: Array.from({ length: 100 }, (_, index) => ({ line: index + 1, hits: index % 2 })),
      })),
    }
    const states = mergeCoverage([report])
    const estimateOf = (profile: Profile, diff: string, coverage?: readonly CoverageReport[]): Estimate['profiles'][string] => createQuorum({
      profiles: [profile],
      partTokens: 8192,
    }, portsFor(profile, windowed(200_000, () => '{"findings":[]}'))).estimate({
      diff,
      ...coverage === undefined
        ? {}
        : {
            context: { testCoverage: coverage },
          },
    }).profiles[profile.id]
    const reserved = (request: CompletionRequest): number => requestTokens(request) + RESERVE
    const ask = { findings: 50, replyTokens: 21_024 }
    /** The tokens of a quarter of the lesser of partTokens and the room, which a 200000 window leaves partTokens' 8192 the lesser of. */
    const BUDGET = 2048

    it('counts the test-coverage block in each part and the line in each flagged lens\'s votes', () => {
      const one = addedFile('a.js', 100)
      const mixed = [
        addedFile('a.js', 100),
        addedFile('b.js', 100),
      ].join('\n')
      const plainOne = estimateOf(bare, one)
      const readOne = estimateOf(reading, one, [report])
      // A change within one request: the request holds the block of its files, as the review builds it.
      expect(plainOne.parts).toHaveLength(1)
      const block = testCoverageBlock(splitDiff(one), states, BUDGET)
      expect(block).toBeDefined()
      const request = (text: string, coverage?: string, part?: PartOf): number => reserved(researchRequest(bare.prompts.research, text, undefined, part, ask, undefined, coverage))
      expect(readOne.parts).toEqual([
        request(one, block),
      ])
      expect(readOne.parts[0]).toBeGreaterThan(plainOne.parts[0] + tokenBound(block!))
      // Each part of a larger change holds the block of the files of its own part.
      const plainParts = estimateOf(bare, mixed)
      const readParts = estimateOf(reading, mixed, [report])
      expect(plainParts.parts).toHaveLength(2)
      expect(readParts.parts).toHaveLength(2)
      const files = ['a.js', 'b.js']
      expect(readParts.parts).toEqual(files.map((file, index) => request(splitDiff(mixed).get(file)!, testCoverageBlock(splitDiff(splitDiff(mixed).get(file)!), states, BUDGET), {
        index: index + 1,
        count: 2,
        files,
        unlisted: 0,
      })))
      // The flagged lens's vote holds a line of the most a vote reads, a block of its own: the other lens's is the one it was.
      const line = 'x'.repeat(MAX_VOTE_COVERAGE)
      const vote = (instructions: string, coverage?: string): number => reserved(voteRequest(instructions, longestFinding(''), '', undefined, false, { replyTokens: 9216 }, undefined, coverage === undefined
        ? {}
        : { testCoverage: coverage }))
      const added = vote('Judge absent: Is a test missing?', line) - vote('Judge absent: Is a test missing?')
      expect(added).toBeGreaterThan(MAX_VOTE_COVERAGE)
      expect(readOne.vote.absent - plainOne.vote.absent).toBe(added)
      expect(readOne.vote.clarity).toBe(plainOne.vote.clarity)
      expect(readOne.worst - plainOne.worst).toBeGreaterThan(50 * added)
      expect(readOne.documents).toEqual(plainOne.documents)
    })

    it('estimates a profile that reads none, a review that read none and a report that could not be read as it was', () => {
      const diff = [
        addedFile('a.js', 100),
        addedFile('b.js', 100),
      ].join('\n')
      const plain = estimateOf(bare, diff)
      // A profile that reads none is given a report, beside one that reads it, and counts none of it.
      const other: Profile = { ...reading, id: 'other' }
      const beside = createQuorum({
        profiles: [bare, other],
        partTokens: 8192,
      }, {
        profiles: {
          ...portsFor(bare, windowed(200_000, () => '{"findings":[]}')).profiles,
          ...portsFor(other, windowed(200_000, () => '{"findings":[]}')).profiles,
        },
      }).estimate({
        diff,
        context: {
          testCoverage: [report],
        },
      }).profiles
      expect(beside.naming).toEqual(plain)
      expect(beside.other).not.toEqual(estimateOf(other, diff))
      expect(estimateOf({ ...reading, testCoverage: undefined }, diff)).toEqual(plain)
      // A profile that reads it, in a review with no report, or none that could be used, is counted as it was.
      const unflagged = estimateOf({
        ...bare,
        lenses: bare.lenses.map(({ id, question }) => ({ id, question })),
      }, diff)
      expect(estimateOf(reading, diff)).toEqual(unflagged)
      expect(estimateOf(reading, diff, [])).toEqual(unflagged)
      expect(estimateOf(reading, diff, [
        {
          problems: ['not-the-format'],
          unreadable: 0,
          unmapped: 0,
          files: [],
        },
      ])).toEqual(unflagged)
      expect(estimateOf(reading, diff, [report])).not.toEqual(unflagged)
    })
  })

  describe('a review that reads scanner reports', () => {
    /** Three lenses, so a candidate's votes are three, each by a voter whose reservation is its request's tokens alone. */
    const three: Profile = {
      id: 'three',
      prompts: { research: 'Find bugs.', vote: 'Judge as {{lens.id}}.' },
      lenses: ['a', 'b', 'c'].map(id => ({ id, question: 'Is it real?' })),
      policy: { high: 'unanimous', medium: 'off', low: 'off' },
    }
    const issue = (line: number, changes: Partial<ScannerIssue> = {}): ScannerIssue => ({
      path: 'a.js',
      line,
      scanner: 'Semgrep',
      ruleId: 'js.exec',
      message: 'user input reaches a command',
      level: 'warning',
      ...changes,
    })
    const report = (profile: string, ...issues: ScannerIssue[]): ScannerReport => ({
      format: 'sarif',
      profile,
      problems: [],
      skipped: 0,
      unreadable: 0,
      issues,
    })
    const largest = splitDiff(DIFF).get('c.js') ?? ''
    /** What a candidate's vote of `lens` reserves at its bound: the longest candidate, citing the largest section, with the longest rule text. */
    const bound = (lens: string): number => requestTokens(voteRequest(`Judge as ${lens}.`, longestCandidate('c.js'), largest, undefined, false, {}, undefined, {
      scannerRule: 'x'.repeat(MAX_SCANNER_RULE),
    }))
    const quorumOf = (profile: Profile, options: Omit<QuorumOptions, 'profiles'> = {}): Quorum => createQuorum({
      profiles: [profile],
      ...options,
    }, {
      profiles: {
        [profile.id]: {
          research: silent(() => 10),
          voters: Object.fromEntries(profile.lenses.map(lens => [
            lens.id,
            silent(request => requestTokens(request)),
          ])),
        },
      },
    })

    it('counts a profile\'s candidates in its votes and its worst case, at most maxScannerIssues', () => {
      const quorum = quorumOf(three, { maxScannerIssues: 1, concurrency: 3 })
      const context = {
        reports: [
          report('three', issue(1), issue(2, { level: 'note' })),
        ],
      }
      const plain = quorum.estimate({ diff: DIFF })
      const read = quorum.estimate({ diff: DIFF, context })
      const bounds = sum(['a', 'b', 'c'].map(bound))

      expect(plain.profiles.three.candidates).toBe(0)
      expect(read.profiles.three.candidates).toBe(1)
      expect(read.profiles.three.votes).toBe((50 + 1) * 3)
      expect(plain.profiles.three.votes).toBe(50 * 3)
      // Each lens's vote of the candidate, at the candidate's bound, is a call of the largest bounds in flight, and the finding cap does not take it.
      expect(read.profiles.three.worst - plain.profiles.three.worst).toBe(bounds)
      expect(read.profiles.three.worst - plain.profiles.three.worst).toBeGreaterThanOrEqual(3 * Math.max(...Object.values(plain.profiles.three.vote)))
      expect(read.worst).toBeGreaterThanOrEqual(plain.worst + bounds)
      expect(read.inFlight).toBe(bounds)
      expect(read.inFlight).toBeGreaterThan(plain.inFlight)
      // The requests are sized as they were: the parts, and the expected spend, which counts no vote.
      expect(read.profiles.three.parts).toEqual(plain.profiles.three.parts)
      expect(read.expected).toBe(plain.expected)
    })

    it('bounds a candidate\'s vote of a lens that asks with its block too', () => {
      const quorum = quorumOf(flagged(three, 'a'), { concurrency: 3 })
      const context = {
        reports: [
          report('three', issue(1)),
        ],
      }
      const plain = quorum.estimate({ diff: DIFF, relatedCode: true })
      const read = quorum.estimate({ diff: DIFF, relatedCode: true, context })
      const withBlock = (lens: string): number => requestTokens(voteRequest(`Judge as ${lens}.`, longestCandidate('c.js'), largest, undefined, false, {}, undefined, {
        scannerRule: 'x'.repeat(MAX_SCANNER_RULE),
        ...lens === 'a'
          ? {
              relatedCode: 'x'.repeat(8192),
            }
          : {},
      }))

      // The candidate's vote of the lens that asks holds the block, and the votes of the other lenses are the candidate's as before.
      expect(withBlock('a')).toBeGreaterThan(bound('a'))
      expect(read.profiles.three.worst - plain.profiles.three.worst).toBe(sum(['a', 'b', 'c'].map(withBlock)))
      expect(read.profiles.three.vote.a).toBe(withBlock('a'))
      expect(read.profiles.three.vote.b).toBe(bound('b'))
      expect(read.profiles.three.relatedCode).toEqual({ a: 8192 })
    })

    it('counts nothing for a report no issue of which falls on the change, and for one the review would not place', () => {
      const quorum = quorumOf(three)
      const elsewhere = report('three', issue(1, { path: 'other.js' }), issue(900, { path: 'b.js' }), issue(1, { unmapped: true }))
      expect(quorum.estimate({
        diff: DIFF,
        context: {
          reports: [elsewhere],
        },
      })).toEqual(quorum.estimate({ diff: DIFF }))
      // A file the estimate leaves out (a held file, an excluded one) is no place for an issue.
      const held = quorumOf(three, {
        exclude: ['a.js'],
      })
      expect(held.estimate({
        diff: DIFF,
        context: {
          reports: [
            report('three', issue(1)),
          ],
        },
      }).profiles.three.candidates).toBe(0)
    })

    it('counts the candidates of a profile whose research asks nothing, which makes no call and still judges them', () => {
      const asking: Profile = { ...three, id: 'asking', requireRule: true }
      const quorum = quorumOf(asking, { concurrency: 3 })
      const plain = quorum.estimate({ diff: DIFF })
      const read = quorum.estimate({
        diff: DIFF,
        context: {
          reports: [
            report('asking', issue(1), issue(2)),
          ],
        },
      })
      expect(plain.profiles.asking).toMatchObject({
        parts: [],
        votes: 0,
        vote: {},
        worst: 0,
        candidates: 0,
      })
      expect(read.profiles.asking).toMatchObject({
        parts: [],
        expected: 0,
        candidates: 2,
        votes: 2 * 3,
        worst: 2 * sum(['a', 'b', 'c'].map(bound)),
      })
      expect(Object.keys(read.profiles.asking.vote)).toEqual(['a', 'b', 'c'])
      expect(read.expected).toBe(0)
      expect(read.inFlight).toBe(sum(['a', 'b', 'c'].map(bound)))
    })

    it('counts a candidate for the profile its report names alone, and gives the same estimate for the same reports twice', () => {
      const other: Profile = { ...three, id: 'other' }
      const quorum = createQuorum({
        profiles: [three, other],
      }, {
        profiles: Object.fromEntries([three, other].map(profile => [
          profile.id,
          {
            research: silent(() => 10),
            voters: Object.fromEntries(profile.lenses.map(lens => [
              lens.id,
              silent(request => requestTokens(request)),
            ])),
          },
        ])),
      })
      const reports = [
        report('other', issue(1)),
      ]
      const first = quorum.estimate({
        diff: DIFF,
        context: { reports },
      })
      expect(first.profiles.three.candidates).toBe(0)
      expect(first.profiles.other.candidates).toBe(1)
      expect(quorum.estimate({
        diff: DIFF,
        context: { reports },
      })).toEqual(first)
    })

    it('refuses a report of a profile the quorum does not run, as a review does', () => {
      expect(() => quorumOf(three).estimate({
        diff: DIFF,
        context: {
          reports: [
            report('nope', issue(1)),
          ],
        },
      })).toThrow('context.reports.0.profile: names no profile of the quorum')
    })
  })

  describe('a review that counts related code', () => {
    /** The block of the most related code a vote carries: `MAX_RELATED_CODE_BYTES`. */
    const WHOLE = 8192
    const ask = { replyTokens: 9216 }
    const style: Profile = {
      id: 'style',
      prompts: { research: 'Find style issues.', vote: 'Judge as {{lens.id}}.' },
      lenses: ['asks', 'plain'].map(id => ({ id, question: 'Is it real?' })),
      policy: { high: 'unanimous', medium: 'off', low: 'off' },
    }
    const reservedOf = (request: CompletionRequest): number => requestTokens(request) + RESERVE
    /** What a block of `bytes` bytes adds to the request of a vote, whatever the vote is: its fence, its description and the notice that names it, with its text. */
    const added = (bytes: number): number => requestTokens(voteRequest('Judge', longestFinding(''), '', undefined, false, ask, undefined, {
      relatedCode: 'x'.repeat(bytes),
    })) - requestTokens(voteRequest('Judge', longestFinding(''), '', undefined, false, ask))
    /** A quorum of `profile` whose research and every voter state a window of `window` tokens, its switch as given. */
    const quorumOf = (profile: Profile, window = 200_000, relatedCode?: boolean): Quorum => createQuorum({
      profiles: [profile],
      ...relatedCode === undefined
        ? {}
        : { relatedCode },
    }, portsFor(profile, windowed(window, () => KEEP)))
    const given = {
      profile: 'security',
      file: 'a.js',
      line: 1,
      category: 'CWE-78',
      summary: 'command injection',
    }

    it('bounds each vote of a lens that asks with its block, and every other vote as before', () => {
      const profile = flagged(securityProfile, 'reachability', 'defenses')
      const quorum = quorumOf(profile)
      const off = quorum.estimate({ diff: DIFF, relatedCode: false }).profiles.security
      const on = quorum.estimate({ diff: DIFF, relatedCode: true }).profiles.security

      // The voters state a room that holds the block: each vote of a lens that asks gains the block's reservation, the others none.
      expect(on.vote.reachability - off.vote.reachability).toBe(added(WHOLE))
      expect(on.vote.defenses - off.vote.defenses).toBe(added(WHOLE))
      expect(on.vote.defenses).toBeGreaterThan(off.vote.defenses)
      expect(on.vote.impact).toBe(off.vote.impact)
      expect(on.relatedCode).toEqual({ reachability: WHOLE, defenses: WHOLE })
      expect(off.relatedCode).toBeUndefined()
      // The research is sent none, and the votes are as many as they were.
      expect(on.parts).toEqual(off.parts)
      expect(on.votes).toBe(off.votes)
      expect(on.worst - off.worst).toBe(50 * 2 * added(WHOLE))
      // With the switch off and the input saying nothing, the estimate is the one that counts none.
      expect(quorum.estimate({ diff: DIFF })).toEqual(quorum.estimate({ diff: DIFF, relatedCode: false }))
      expect(quorum.estimate({ diff: DIFF }).profiles.security.relatedCode).toBeUndefined()
    })

    it('gives a voter of a small room a quarter of it', () => {
      const window = 40_000
      const voter = windowed(window, () => KEEP)
      const quorum = createQuorum({
        profiles: [
          flagged(style, 'asks'),
        ],
      }, {
        profiles: {
          style: {
            research: silent(),
            voters: { asks: voter, plain: voter },
          },
        },
      })
      const diff = addedFile('small.js', 3)
      const section = splitDiff(diff).get('small.js') ?? ''
      const cited = longestFinding('small.js')
      // The quarter of the room of the request with an empty diff block and no related block, as the shared budget reads it.
      const quarter = Math.floor((window - reservedOf(voteRequest('Judge as asks.', cited, ''))) / 4)
      const { vote, relatedCode } = quorum.estimate({ diff, relatedCode: true }).profiles.style
      const off = quorum.estimate({ diff }).profiles.style

      expect(quarter).toBeGreaterThan(0)
      expect(quarter).toBeLessThan(WHOLE)
      expect(relatedCode).toEqual({ asks: quarter })
      expect(vote.asks).toBe(reservedOf(voteRequest('Judge as asks.', cited, section, undefined, false, ask, undefined, {
        relatedCode: 'x'.repeat(quarter),
      })))
      expect(vote.plain).toBe(off.vote.plain)
    })

    it('gives a voter no more than the room its diff leaves, and none when the diff fills the room', () => {
      const window = 40_000
      const voter = windowed(window, () => KEEP)
      const quorum = createQuorum({
        profiles: [
          flagged(style, 'asks'),
        ],
      }, {
        profiles: {
          style: {
            research: silent(),
            voters: { asks: voter, plain: voter },
          },
        },
      })
      // A section that fits whole, and leaves the block less than a quarter of the room of the empty request.
      const fits = addedFile('fits.js', 385)
      const fitsSection = splitDiff(fits).get('fits.js') ?? ''
      const empty = window - reservedOf(voteRequest('Judge as asks.', longestFinding('fits.js'), ''))
      const sent = window - reservedOf(voteRequest('Judge as asks.', longestFinding('fits.js'), fitsSection, undefined, false, ask, undefined, { relatedCode: '' }))
      expect(tokenBound(fitsSection)).toBeLessThanOrEqual(empty)
      expect(sent).toBeGreaterThanOrEqual(0)
      expect(sent).toBeLessThan(Math.floor(empty / 4))
      const left = quorum.estimate({ diff: fits, relatedCode: true }).profiles.style
      expect(left.relatedCode).toEqual({ asks: sent })
      expect(left.vote.asks).toBe(reservedOf(voteRequest('Judge as asks.', longestFinding('fits.js'), fitsSection, undefined, false, ask, undefined, {
        relatedCode: 'x'.repeat(sent),
      })))

      // A section the room does not hold is cut to fill it, so no room is left, and the vote is the one with no related code.
      const big = addedFile('big.js', 800)
      const filled = quorum.estimate({ diff: big, relatedCode: true }).profiles.style
      expect(tokenBound(splitDiff(big).get('big.js') ?? '')).toBeGreaterThan(empty)
      expect(filled.relatedCode).toEqual({ asks: 0 })
      expect(filled.vote).toEqual(quorum.estimate({ diff: big }).profiles.style.vote)
    })

    it('counts related code when the quorum\'s switch is on and the input says nothing', () => {
      const profile = flagged(securityProfile, 'reachability', 'defenses')
      const counted = quorumOf(profile, 200_000, true).estimate({ diff: DIFF })
      const off = quorumOf(profile).estimate({ diff: DIFF })

      expect(counted).toEqual(quorumOf(profile).estimate({ diff: DIFF, relatedCode: true }))
      expect(counted.profiles.security.relatedCode).toEqual({ reachability: WHOLE, defenses: WHOLE })
      expect(counted.worst).toBeGreaterThan(off.worst)
      // The input's own word counts over the switch's: false counts no block, and true counts them whatever the switch.
      expect(quorumOf(profile, 200_000, true).estimate({ diff: DIFF, relatedCode: false })).toEqual(off)
      expect(quorumOf(profile, 200_000, false).estimate({ diff: DIFF, relatedCode: true })).toEqual(counted)
    })

    it('refuses a relatedCode that is no boolean, as the quorum option is', () => {
      expect(() => quorumOf(style).estimate({ diff: DIFF, relatedCode: 'yes' } as unknown as { diff: string })).toThrow('relatedCode: must be true or false')
    })

    it('has no relatedCode for a profile with no lens that asks, and counts its votes as they were', () => {
      const profile = flagged(bestPracticesProfile)
      const quorum = quorumOf(profile)
      const on = quorum.estimate({ diff: DIFF, relatedCode: true })

      expect(on).toEqual(quorum.estimate({ diff: DIFF }))
      expect(on.profiles['best-practices'].relatedCode).toBeUndefined()
      // Another profile of the quorum that asks has its own, and counts none for this one.
      const both = createQuorum({
        profiles: [
          profile,
          securityProfile,
        ],
      }, {
        profiles: Object.fromEntries([profile, securityProfile].map(each => [
          each.id,
          {
            research: windowed(200_000, () => KEEP),
            voters: Object.fromEntries(each.lenses.map(lens => [
              lens.id,
              windowed(200_000, () => KEEP),
            ])),
          },
        ])),
      }).estimate({ diff: DIFF, relatedCode: true })
      expect(both.profiles['best-practices'].relatedCode).toBeUndefined()
      expect(both.profiles.security.relatedCode).toEqual({ reachability: WHOLE, defenses: WHOLE })
    })

    it('counts no block when the input says false, even with the quorum\'s switch on', () => {
      const profile = flagged(securityProfile, 'reachability', 'defenses')
      const quorum = quorumOf(profile, 200_000, true)
      const none = quorum.estimate({ diff: DIFF, relatedCode: false })

      expect(none).toEqual(quorumOf(profile).estimate({ diff: DIFF }))
      expect(none.profiles.security.relatedCode).toBeUndefined()
    })

    it('estimates a judgment with related code', () => {
      const profile = flagged(securityProfile, 'reachability', 'defenses')
      const quorum = quorumOf(profile)
      const off = quorum.estimate({
        diff: DIFF,
        findings: [given],
      }).profiles.security
      const on = quorum.estimate({
        diff: DIFF,
        findings: [given],
        relatedCode: true,
      }).profiles.security

      expect(on.parts).toEqual([])
      expect(on.votes).toBe(3)
      expect(on.relatedCode).toEqual({ reachability: WHOLE, defenses: WHOLE })
      expect(on.vote.reachability - off.vote.reachability).toBe(added(WHOLE))
      expect(on.vote.defenses - off.vote.defenses).toBe(added(WHOLE))
      expect(on.vote.impact).toBe(off.vote.impact)
      expect(on.worst).toBe(on.vote.reachability + on.vote.impact + on.vote.defenses)
      expect(off.relatedCode).toBeUndefined()
      // Two findings are twice the blocks.
      const two = quorum.estimate({
        diff: DIFF,
        findings: [
          given,
          { ...given, category: 'CWE-79' },
        ],
        relatedCode: true,
      }).profiles.security
      expect(two.worst).toBe(2 * on.worst)
    })

    it('counts a judged profile\'s documents in its vote', () => {
      const naming: Profile = {
        id: 'naming',
        prompts: { research: 'Review this diff for names that mislead.', vote: 'Judge {{lens.id}}: {{lens.question}}' },
        lenses: [
          { id: 'clarity', question: 'Does the name mislead?' },
          { id: 'brevity', question: 'Is the name longer than it needs to be?' },
        ],
        guidelines: 'g'.repeat(4096),
      }
      const quorum = quorumOf(naming)
      const review = quorum.estimate({ diff: DIFF }).profiles.naming
      const judged = quorum.estimate({
        diff: DIFF,
        findings: [
          {
            profile: 'naming',
            file: 'a.js',
            line: 1,
            category: 'naming',
            summary: 'a misleading name',
          },
        ],
      }).profiles.naming

      // The votes carry the guidelines as a review's do, and a judgment's research makes no call.
      expect(review.documents.vote).toBeGreaterThan(4096)
      expect(judged.documents).toEqual({ research: 0, vote: review.documents.vote })
      expect(judged.parts).toEqual([])
    })

    it('reads the bounded votes in the worst case and in flight', () => {
      const profile = flagged(securityProfile, 'reachability', 'defenses')
      const quorum = createQuorum({
        profiles: [profile],
        concurrency: 64,
      }, portsFor(profile, windowed(200_000, () => KEEP)))
      const limits = { findingsCap: 3 }
      const off = quorum.estimate({ diff: DIFF, relatedCode: false }, limits)
      const on = quorum.estimate({ diff: DIFF, relatedCode: true }, limits)

      // Three findings of two lenses that ask, each vote gaining its block, whether the calls are counted in all or at once.
      expect(on.worst - off.worst).toBe(3 * 2 * added(WHOLE))
      expect(on.inFlight - off.inFlight).toBe(3 * 2 * added(WHOLE))
      expect(on.expected).toBe(off.expected)
    })
  })

  it('refuses an input a review would refuse, as a ConfigError', () => {
    const quorum = createQuorum({
      profiles: [securityProfile],
    }, portsFor(securityProfile, silent()))
    for (const input of [
      'diff text',
      { diff: 5 },
      undefined,
    ]) {
      expect(() => quorum.estimate(input as unknown as { diff: string })).toThrow(ConfigError)
    }
    expect(() => quorum.estimate({ diff: 5 } as unknown as { diff: string })).toThrow('diff: must be a string')
    expect(() => quorum.estimate('diff text' as unknown as { diff: string })).toThrow('input: must be an object holding the diff string')
  })
})

describe('estimate for a provider that counts', () => {
  /** A file whose one hunk adds `lines` rows, which no 50-line cut splits. */
  const oneHunk = (name: string, lines: number): string => [
    `diff --git a/${name} b/${name}`,
    '--- /dev/null',
    `+++ b/${name}`,
    `@@ -0,0 +1,${lines} @@`,
    ...Array.from({ length: lines }, (_, index) => `+export const value${index} = compute(${index})`),
  ].join('\n')
  const WINDOW = 40_000
  const diff = [
    addedFile('a.js', 5),
    oneHunk('big.js', 2400),
  ].join('\n')
  const providerOf = (counting: boolean): Provider => ({
    ...windowed(WINDOW, () => '{"findings":[]}'),
    window: WINDOW,
    ...counting
      ? {
          counts: () => Promise.resolve(1),
        }
      : {},
  })
  const estimateFor = (provider: Provider): Estimate => createQuorum({
    profiles: [securityProfile],
    partTokens: 10_000,
  }, portsFor(securityProfile, provider)).estimate({ diff })

  it('plans the counted part and reserves it at its byte bound', () => {
    const plain = estimateFor(providerOf(false)).profiles.security
    const counted = estimateFor(providerOf(true)).profiles.security
    // The hunk no part's room holds is no part for a provider that counts nothing, and a part of its own for one that counts.
    expect(counted.parts).toHaveLength(plain.parts.length + 1)
    const [largest] = counted.parts.toSorted((a, b) => b - a)
    // Its reservation is its byte bound and the reserve, past the window itself: the server's count settles it at its usage.
    expect(largest).toBeGreaterThan(WINDOW)
    expect(largest).toBeGreaterThan(tokenBound(oneHunk('big.js', 2400)) + RESERVE)
    expect(largest).toBeLessThanOrEqual(4 * WINDOW + RESERVE)
    // The small file stays a part of its own, within the window.
    expect(counted.parts.toSorted((a, b) => a - b)[0]).toBeLessThan(WINDOW)
  })
})

describe('the estimate of a profile with paths', () => {
  const open: Profile = {
    id: 'ci',
    prompts: { research: 'Review the workflows.', vote: 'Judge {{lens.id}}: {{lens.question}}' },
    lenses: [
      { id: 'outsider', question: 'Can someone with no write access control it?' },
    ],
  }
  const scoped: Profile = {
    ...open,
    paths: ['.github/workflows/*'],
  }
  const workflow = addedFile('.github/workflows/ci.yml', 100)
  const source = addedFile('src/a.ts', 400)
  const both = [source, workflow].join('\n')
  const quorumOf = (profile: Profile): Quorum => createQuorum({
    profiles: [profile],
    partTokens: 8192,
  }, portsFor(profile, windowed(200_000, () => '{"findings":[]}')))
  const report: ScannerReport = {
    format: 'sarif',
    profile: 'ci',
    scanner: 'Semgrep',
    problems: [],
    skipped: 0,
    unreadable: 0,
    issues: [
      {
        path: 'src/a.ts',
        line: 1,
        scanner: 'Semgrep',
        ruleId: 'js.exec',
        ruleText: 'Runs its input.',
        message: 'runs its input',
        level: 'warning',
      },
    ],
  }

  it('is the estimate of a change of its files alone, the votes of its finder\'s findings included', () => {
    expect(quorumOf(scoped).estimate({ diff: both })).toEqual(quorumOf(open).estimate({ diff: workflow }))
    expect(quorumOf(open).estimate({ diff: both }).worst).toBeGreaterThan(quorumOf(scoped).estimate({ diff: both }).worst)
  })

  it('states no call for a change with none of its files', () => {
    expect(quorumOf(scoped).estimate({ diff: source })).toMatchObject({
      profiles: {
        ci: { parts: [], votes: 0, worst: 0 },
      },
      worst: 0,
      fits: true,
    })
  })

  it('bounds the vote on a scanner\'s issue by the whole change, since its panel judges one on any file', () => {
    const context = {
      reports: [report],
    }
    const [own, whole] = [scoped, open].map(profile => quorumOf(profile).estimate({ diff: both, context }).profiles.ci)
    expect(own.candidates).toBe(1)
    expect(own.vote).toEqual(whole.vote)
    // The finder's own votes keep the bound of the files it reads, so the panel's come to less in all.
    expect(own.worst).toBeLessThan(whole.worst)
    // A change with none of its files still reserves for the candidate it judges.
    expect(quorumOf(scoped).estimate({ diff: source, context }).profiles.ci).toMatchObject({ parts: [], votes: 1, candidates: 1 })
  })

  it('is the estimate of the same judgment without them, for the findings it is given', () => {
    const input = {
      diff: both,
      findings: [
        {
          profile: 'ci',
          file: 'src/a.ts',
          line: 1,
          category: 'injection',
          summary: 'runs its input',
        },
      ],
    }
    expect(quorumOf(scoped).estimate(input)).toEqual(quorumOf(open).estimate(input))
  })
})
