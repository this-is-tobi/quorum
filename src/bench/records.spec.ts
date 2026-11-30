import { describe, expect, it } from 'vitest'
import { hiddenLabels } from '../core/sanitize.ts'
import type { CoverageEntry, ReviewSource } from '../core/types.ts'
import { judgment, record, RESULT, resultWith, RUN_SUITE, verdict } from '../testing/bench.ts'
import { configurationLabel, judgmentKey, parseJudgment, parseRecord, parseRunFile, recordLine, reviewKey } from './records.ts'
import type { ResultRecord, RunFile } from './records.ts'

const RECORD = record()
const RUN: RunFile = {
  format: 2,
  quorum: '0.2.0',
  suite: RUN_SUITE,
  salt: 'a'.repeat(64),
  configurations: [
    {
      path: 'a.yaml',
      fingerprint: 'f'.repeat(64),
    },
    {
      path: null,
      fingerprint: 'e'.repeat(64),
    },
  ],
}

describe('recordLine', () => {
  it('writes one line of inert JSON that parses back to the record', () => {
    const line = recordLine(RECORD)
    expect(line.endsWith('\n')).toBe(true)
    expect(hiddenLabels(line.slice(0, -1))).toEqual([])
    expect(line).not.toContain('##[')
    expect(JSON.parse(line)).toEqual(RECORD)
  })
})

describe('parseRecord', () => {
  it('reads back what recordLine writes, every field of the result included', () => {
    expect(parseRecord(recordLine(RECORD).slice(0, -1))).toEqual(RECORD)
  })

  it('reads a record whose votes carry their failure, a status included', () => {
    const [cast, , failed] = RECORD.result.kept[0].votes
    expect(cast.failure).toBeNull()
    expect(failed.failure).toEqual({ kind: 'http', status: 503 })
    expect(parseRecord(recordLine(RECORD).slice(0, -1))).toEqual(RECORD)
    const withFailure = (failure: unknown): string => JSON.stringify({
      ...RECORD,
      result: {
        ...RESULT,
        kept: [
          {
            ...RESULT.kept[0],
            votes: [
              { ...failed, failure },
            ],
          },
        ],
      },
    })
    expect(parseRecord(withFailure({ kind: 'later' }))).toBeUndefined()
    expect(parseRecord(withFailure({ kind: 'http', status: 999 }))).toBeUndefined()
    expect(parseRecord(withFailure({ kind: 'http', status: '503' }))).toBeUndefined()
    expect(parseRecord(withFailure({ kind: 'http', status: 503, extra: 1 }))).toBeUndefined()
    expect(parseRecord(withFailure({ kind: 'http', status: 503 }))).toBeDefined()
  })

  it('reads a verdict with an evidenceRow, and refuses one that is not a whole number of at least 0', () => {
    const withRow = (evidenceRow: unknown): string => JSON.stringify({
      ...RECORD,
      result: {
        ...RESULT,
        kept: [
          { ...RESULT.kept[0], evidenceRow },
        ],
      },
    })
    expect(parseRecord(withRow(2))).toMatchObject({
      result: {
        kept: [
          { evidenceRow: 2 },
        ],
      },
    })
    expect(parseRecord(withRow(-1))).toBeUndefined()
    expect(parseRecord(withRow(1.5))).toBeUndefined()
  })

  it('reads a verdict with a fingerprint, and refuses one without or of another form', () => {
    const withFingerprint = (fingerprint: unknown): string => JSON.stringify({
      ...RECORD,
      result: {
        ...RESULT,
        kept: [
          { ...RESULT.kept[0], fingerprint },
        ],
      },
    })
    const { fingerprint: _fingerprint, ...unnamed } = RESULT.kept[0]
    expect(parseRecord(withFingerprint('a1b2c3d4e5f60718:2'))).toMatchObject({
      result: {
        kept: [
          { fingerprint: 'a1b2c3d4e5f60718:2' },
        ],
      },
    })
    expect(parseRecord(JSON.stringify({
      ...RECORD,
      result: {
        ...RESULT,
        kept: [unnamed],
      },
    }))).toBeUndefined()
    expect(parseRecord(withFingerprint('a1b2:1'))).toBeUndefined()
    expect(parseRecord(withFingerprint('a1b2c3d4e5f60718:0'))).toBeUndefined()
    expect(parseRecord(withFingerprint('A1B2C3D4E5F60718:2'))).toBeUndefined()
    expect(parseRecord(withFingerprint('a1b2c3d4e5f60718:01'))).toBeUndefined()
  })

  it('reads a profile\'s failOn, and refuses a record whose profile has none', () => {
    const recorded = RESULT.meta.profiles.security
    const withProfile = (profile: Record<string, unknown>): string => JSON.stringify({
      ...RECORD,
      result: {
        ...RESULT,
        meta: {
          ...RESULT.meta,
          profiles: { security: profile },
        },
      },
    })
    const older = Object.fromEntries(Object.entries(recorded).filter(([key]) => key !== 'failOn'))
    expect(parseRecord(withProfile({ ...recorded, failOn: 'none', gating: false }))).toMatchObject({
      result: {
        meta: {
          profiles: {
            security: { failOn: 'none', gating: false },
          },
        },
      },
    })
    expect(parseRecord(withProfile(older))).toBeUndefined()
    expect(parseRecord(withProfile({ ...older, failOn: 'critical' }))).toBeUndefined()
  })

  it.each<[string, string]>([
    ['text that is not JSON', '{'],
    ['an array', '[]'],
    [
      'an unknown field',
      JSON.stringify({ ...RECORD, extra: 1 }),
    ],
    [
      'an unknown field of a verdict',
      JSON.stringify({
        ...RECORD,
        result: {
          ...RESULT,
          kept: [
            { ...RESULT.kept[0], extra: 1 },
          ],
        },
      }),
    ],
    [
      'trial 0',
      JSON.stringify({ ...RECORD, trial: 0 }),
    ],
    [
      'trial 101',
      JSON.stringify({ ...RECORD, trial: 101 }),
    ],
    [
      'a short fingerprint',
      JSON.stringify({ ...RECORD, fingerprint: 'f' }),
    ],
    [
      'more failed calls than calls',
      JSON.stringify({ ...RECORD, failedCalls: 5 }),
    ],
    [
      'a case id outside the pattern',
      JSON.stringify({ ...RECORD, case: '../x' }),
    ],
    [
      'a negative latency',
      JSON.stringify({ ...RECORD, latencyMs: -1 }),
    ],
  ])('refuses %s', (_name, line) => {
    expect(parseRecord(line)).toBeUndefined()
  })
})

describe('a record without a result', () => {
  const { result: _result, ...facts } = record()

  it.each<[string, object]>([
    [
      'a record with a result and a denial',
      {
        ...record(),
        denied: 'refusal',
      },
    ],
    [
      'a denial in place of a result',
      { ...facts, denied: 'unusable-reply' },
    ],
    ['a record with neither', facts],
  ])('refuses %s', (_name, value) => {
    expect(parseRecord(JSON.stringify(value))).toBeUndefined()
  })
})

describe('parseRecord, level by level', () => {
  const withResult = (result: object): string => JSON.stringify({ ...RECORD, result })
  const withMeta = (meta: object): string => withResult({
    ...RESULT,
    meta: {
      ...RESULT.meta,
      ...meta,
    },
  })

  it.each<[string, string]>([
    [
      'a confidence outside the three',
      withResult({
        ...RESULT,
        kept: [
          { ...RESULT.kept[0], confidence: 'certain' },
        ],
      }),
    ],
    [
      'a vote without its reasoning',
      withResult({
        ...RESULT,
        kept: [
          {
            ...RESULT.kept[0],
            votes: [
              {
                angle: 'impact',
                vote: { keep: true },
                error: null,
                failure: null,
              },
            ],
          },
        ],
      }),
    ],
    [
      'a negative line',
      withResult({
        ...RESULT,
        kept: [
          { ...RESULT.kept[0], line: -1 },
        ],
      }),
    ],
    [
      'a result without its meta',
      withResult({ kept: [], discarded: [], unreviewed: [] }),
    ],
    [
      'an unknown field of the meta',
      withMeta({ extra: 1 }),
    ],
    [
      'a gap for a reason outside the seven',
      withMeta({
        incomplete: [
          { profile: 'security', reason: 'other', detail: 'x' },
        ],
      }),
    ],
    [
      'a meta without leftOut',
      withResult({
        ...RESULT,
        meta: Object.fromEntries(Object.entries(RESULT.meta).filter(([key]) => key !== 'leftOut')),
      }),
    ],
    [
      'a meta without source',
      withResult({
        ...RESULT,
        meta: Object.fromEntries(Object.entries(RESULT.meta).filter(([key]) => key !== 'source')),
      }),
    ],
    [
      'a file left out for a reason the core has none of',
      withMeta({
        leftOut: [
          { file: 'a.png', reason: 'ignored' },
        ],
      }),
    ],
    [
      'a file left out with a field it does not know',
      withMeta({
        leftOut: [
          { file: 'a.png', reason: 'binary', profile: 'security' },
        ],
      }),
    ],
    [
      'a flag with a code outside the three',
      withMeta({
        flags: [
          { code: 'other', detail: 'x' },
        ],
      }),
    ],
    [
      'a threshold that is not a count',
      withMeta({
        profiles: {
          security: {
            ...RESULT.meta.profiles.security,
            policy: { high: 1.5, medium: null, low: null },
          },
        },
      }),
    ],
    [
      'a provider with an unknown field',
      withMeta({
        profiles: {
          security: {
            ...RESULT.meta.profiles.security,
            providers: {
              ...RESULT.meta.profiles.security.providers,
              research: { id: 'fake', model: 'm', key: 'k' },
            },
          },
        },
      }),
    ],
    [
      'a negative token count',
      JSON.stringify({
        ...RECORD,
        usage: { inputTokens: -1, outputTokens: 0 },
      }),
    ],
    [
      'usage with an unknown field',
      JSON.stringify({
        ...RECORD,
        usage: { inputTokens: 1, outputTokens: 0, extra: 1 },
      }),
    ],
    [
      'a fractional trial',
      JSON.stringify({ ...RECORD, trial: 1.5 }),
    ],
    [
      'a cost flag that is no boolean',
      JSON.stringify({ ...RECORD, costComplete: 'yes' }),
    ],
  ])('refuses %s', (_name, line) => {
    expect(parseRecord(line)).toBeUndefined()
  })

  it('reads a record without usage, and a result without verdicts', () => {
    const bare = record({
      usage: undefined,
      result: {
        ...RESULT,
        kept: [],
        discarded: [],
        unreviewed: [],
        meta: {
          ...RESULT.meta,
          usage: undefined,
          incomplete: [],
          flags: [],
        },
      },
    })
    expect(parseRecord(recordLine(bare).slice(0, -1))).toEqual(bare)
  })

  it('reads a record whose meta holds each kind of source, and refuses an unknown kind or a short id', () => {
    const sha1 = 'a'.repeat(40)
    const sha256 = 'b'.repeat(64)
    const sources: ReviewSource[] = [
      { kind: 'diff' },
      {
        kind: 'range',
        base: sha1,
        mergeBase: sha1,
        head: sha1,
        objectFormat: 'sha1',
      },
      { kind: 'local', head: null, objectFormat: 'sha256' },
      { kind: 'staged', head: sha256, objectFormat: 'sha256' },
      {
        kind: 'paths',
        commit: sha1,
        paths: ['src', 'docs'],
        skips: false,
        objectFormat: 'sha1',
      },
    ]
    for (const source of sources) {
      const stored = record({
        result: {
          ...RESULT,
          meta: { ...RESULT.meta, source },
        },
      })
      expect(parseRecord(recordLine(stored).slice(0, -1))).toEqual(stored)
    }
    expect(parseRecord(withMeta({
      source: { kind: 'tree' },
    }))).toBeUndefined()
    expect(parseRecord(withMeta({
      source: {
        kind: 'range',
        base: sha1,
        mergeBase: sha1,
        head: 'a'.repeat(39),
        objectFormat: 'sha1',
      },
    }))).toBeUndefined()
  })

  it('reads a record holding a skipped file and a secret-file flag, and refuses a skip with no rule', () => {
    const rules = [
      'vendored',
      'lockfile',
      'minified',
      'secret',
      'binary',
      'submodule',
      'lfs',
    ] as const
    const skipped = record({
      result: {
        ...RESULT,
        meta: {
          ...RESULT.meta,
          leftOut: [
            ...rules.map(rule => ({ file: `${rule}.x`, reason: 'skipped' as const, rule })),
            { file: 'a.png', reason: 'binary' },
          ],
          flags: [
            {
              code: 'secret-file',
              file: 'secret.x',
              detail: 'named as a secret, so a path review sent none of it: check that it belongs in the repository',
            },
          ],
        },
      },
    })
    expect(parseRecord(recordLine(skipped).slice(0, -1))).toEqual(skipped)

    const refused = (leftOut: object[]): string => withMeta({ leftOut })
    expect(parseRecord(refused([
      { file: 'a.x', reason: 'skipped' },
    ]))).toBeUndefined()
    expect(parseRecord(refused([
      { file: 'a.x', reason: 'skipped', rule: 'huge' },
    ]))).toBeUndefined()
    expect(parseRecord(refused([
      { file: 'a.x', reason: 'excluded', rule: 'secret' },
    ]))).toBeUndefined()
    expect(parseRecord(refused([
      {
        file: 'a.x',
        reason: 'skipped',
        rule: 'secret',
        extra: 1,
      },
    ]))).toBeUndefined()
    expect(parseRecord(refused([
      { file: 'a.x', reason: 'skipped', rule: 'secret' },
    ]))).toBeDefined()
  })

  it('reads a record holding a held file, a secret gap and a held file\'s coverage, and refuses a secret with a skip rule', () => {
    const rules = [
      'name',
      'private-key',
      'aws-key',
      'github-token',
      'slack-token',
      'google-key',
      'stripe-key',
      'anthropic-key',
      'openai-key',
    ] as const
    const held = record({
      result: {
        ...RESULT,
        meta: {
          ...RESULT.meta,
          profiles: {
            security: {
              ...RESULT.meta.profiles.security,
              coverage: [
                { file: '.env', status: 'unreviewed', reason: 'secret' },
                { file: 'old/.env', status: 'unreviewed', reason: 'deleted-secret' },
              ],
            },
          },
          incomplete: [
            { profile: 'security', reason: 'secret', detail: 'no model was sent 1 file(s) held as secrets, listed in meta.leftOut' },
          ],
          leftOut: [
            ...rules.map(rule => ({ file: `${rule}.x`, reason: 'secret' as const, rule })),
            { file: 'old/.env', reason: 'deleted-secret', rule: 'name' },
          ],
          flags: [
            {
              code: 'secret-file',
              file: 'name.x',
              detail: 'named as a secret, so no model was sent any of it: check that it belongs in the change',
            },
          ],
        },
      },
    })
    expect(parseRecord(recordLine(held).slice(0, -1))).toEqual(held)

    const refused = (leftOut: object[]): string => withMeta({ leftOut })
    for (const entry of [
      { file: 'a.x', reason: 'secret' },
      { file: 'a.x', reason: 'secret', rule: 'lockfile' },
      { file: 'a.x', reason: 'deleted-secret', rule: 'secret' },
      { file: 'a.x', reason: 'skipped', rule: 'aws-key' },
      {
        file: 'a.x',
        reason: 'secret',
        rule: 'name',
        extra: 1,
      },
    ]) {
      expect(parseRecord(refused([entry]))).toBeUndefined()
    }
    expect(parseRecord(refused([
      { file: 'a.x', reason: 'secret', rule: 'name' },
    ]))).toBeDefined()
  })

  it('reads a record whose result holds a research-failed gap', () => {
    const failed = record({
      result: resultWith({
        incomplete: [
          { profile: 'security', reason: 'research-failed', detail: 'the research call failed (http 503) after 3 attempts' },
        ],
      }),
    })
    expect(parseRecord(recordLine(failed).slice(0, -1))).toEqual(failed)
  })

  it('reads a record with a profile\'s coverage and a too-large gap, and refuses a coverage entry of an unknown status', () => {
    const coverage: CoverageEntry[] = [
      {
        file: 'a.js',
        status: 'partial',
        left: [
          { start: 1, end: 2, reason: 'token-cap' },
        ],
      },
      { file: 'b.js', status: 'reviewed' },
      { file: 'c.js', status: 'unreviewed', reason: 'too-large' },
      { file: 'd.js', status: 'excluded' },
    ]
    /** A record whose profile holds `entries` as its coverage, whatever they are, and a too-large gap. */
    const holding = (entries: unknown): ResultRecord => record({
      result: {
        ...RESULT,
        meta: {
          ...RESULT.meta,
          profiles: {
            security: { ...RESULT.meta.profiles.security, coverage: entries as CoverageEntry[] },
          },
          incomplete: [
            { profile: 'security', reason: 'too-large', detail: 'x' },
          ],
        },
      },
    })
    const stored = holding(coverage)
    expect(parseRecord(recordLine(stored).slice(0, -1))).toEqual(stored)
    expect(parseRecord(recordLine(holding([])).slice(0, -1))).toEqual(holding([]))
    for (const entry of [
      { file: 'a.js', status: 'skipped' },
      { file: 'a.js', status: 'unreviewed', reason: 'later' },
      {
        file: 'a.js',
        status: 'partial',
        left: [
          { start: 1, end: 2, reason: 'later' },
        ],
      },
      {
        file: 'a.js',
        status: 'partial',
        left: [
          { start: 1, end: 2 },
        ],
      },
      { file: 'a.js', status: 'reviewed', extra: 1 },
      { status: 'reviewed' },
    ]) {
      expect(parseRecord(JSON.stringify(holding([entry])))).toBeUndefined()
    }
  })

  it('reads a record with a token-cap gap and a vote that failed with it', () => {
    const capped = record({
      result: resultWith({
        unreviewed: [
          {
            ...verdict('c.js', 9),
            keptVotes: 1,
            totalVotes: 2,
            votes: [
              {
                angle: 'reachability',
                vote: { keep: true, reasoning: 'It is reachable.' },
                error: null,
                failure: null,
              },
              {
                angle: 'impact',
                vote: null,
                error: 'the review\'s token cap of 100 tokens leaves no room for this call',
                failure: { kind: 'token-cap' },
              },
            ],
          },
        ],
        incomplete: [
          { profile: 'security', reason: 'token-cap', detail: 'the review\'s token cap of 100 tokens stopped 1 vote(s)' },
        ],
      }),
    })
    expect(parseRecord(recordLine(capped).slice(0, -1))).toEqual(capped)
  })

  it('reads a record with a review-deadline gap and a vote that failed with it', () => {
    const late = record({
      result: resultWith({
        unreviewed: [
          {
            ...verdict('c.js', 9),
            keptVotes: 1,
            totalVotes: 2,
            votes: [
              {
                angle: 'reachability',
                vote: { keep: true, reasoning: 'It is reachable.' },
                error: null,
                failure: null,
              },
              {
                angle: 'impact',
                vote: null,
                error: 'the review reached its deadline of 1800000 ms',
                failure: { kind: 'review-deadline' },
              },
            ],
          },
        ],
        incomplete: [
          { profile: 'security', reason: 'review-deadline', detail: 'the review\'s deadline of 1800000 ms stopped 1 vote(s)' },
        ],
      }),
    })
    expect(parseRecord(recordLine(late).slice(0, -1))).toEqual(late)
  })

  it('drops a __proto__ key of a record without letting it reach a prototype', () => {
    const line = recordLine(RECORD).replace('"profiles":{', '"profiles":{"__proto__":{"polluted":true},')
    const parsed = parseRecord(line.slice(0, -1)) as ResultRecord | undefined
    expect(parsed).toBeDefined()
    expect(Object.getPrototypeOf(parsed?.result.meta.profiles)).toBe(Object.prototype)
    expect(Object.hasOwn(parsed?.result.meta.profiles ?? {}, '__proto__')).toBe(false)
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()
  })
})

describe('parseRunFile', () => {
  it('reads back a run file', () => {
    expect(parseRunFile(JSON.stringify(RUN))).toEqual(RUN)
  })

  it('reads a panel run\'s run.json with its kind after its format, and a patch run\'s with none, as before', () => {
    const { format, ...rest } = RUN
    const panel = { format, kind: 'panel', ...rest }
    expect(Object.keys(parseRunFile(JSON.stringify(panel))!)).toEqual([
      'format',
      'kind',
      'quorum',
      'suite',
      'salt',
      'configurations',
    ])
    expect(parseRunFile(JSON.stringify(panel))).toEqual({ ...RUN, kind: 'panel' })
    expect(Object.keys(parseRunFile(JSON.stringify(RUN))!)).toEqual([
      'format',
      'quorum',
      'suite',
      'salt',
      'configurations',
    ])
    expect(Object.hasOwn(parseRunFile(JSON.stringify(RUN))!, 'kind')).toBe(false)
  })

  it.each<[string, unknown]>([
    ['patch', 'patch'],
    ['a number', 1],
    ['null', null],
    ['an empty text', ''],
  ])('refuses a run file whose kind is %s, since a patch run\'s holds none', (_name, kind) => {
    expect(parseRunFile(JSON.stringify({ ...RUN, kind }))).toBeUndefined()
  })

  it.each<[string, object]>([
    [
      'the format before this one',
      { ...RUN, format: 1 },
    ],
    [
      'a salt of 63 digits',
      {
        ...RUN,
        salt: 'a'.repeat(63),
      },
    ],
    [
      'no configuration',
      { ...RUN, configurations: [] },
    ],
    [
      'an unknown field',
      { ...RUN, extra: 1 },
    ],
    [
      'a review hash without its prefix',
      {
        ...RUN,
        suite: {
          ...RUN.suite,
          reviewHash: '1'.repeat(64),
        },
      },
    ],
    [
      'a run file of format 1, with its one content hash',
      {
        ...RUN,
        format: 1,
        suite: { name: 'demo', hash: `sha256:${'1'.repeat(64)}` },
      },
    ],
    [
      'a suite without the scoring hash the run began with',
      {
        ...RUN,
        suite: {
          name: RUN_SUITE.name,
          reviewHash: RUN_SUITE.reviewHash,
          scoringHash: RUN_SUITE.scoringHash,
        },
      },
    ],
    [
      'a first scoring hash without its prefix',
      {
        ...RUN,
        suite: {
          ...RUN.suite,
          firstScoringHash: '2'.repeat(64),
        },
      },
    ],
    [
      'a scoring hash in upper case',
      {
        ...RUN,
        suite: {
          ...RUN.suite,
          scoringHash: `sha256:${'A'.repeat(64)}`,
        },
      },
    ],
    [
      'a suite name with a separator',
      {
        ...RUN,
        suite: { ...RUN.suite, name: 'a/b' },
      },
    ],
    [
      'an empty quorum version',
      { ...RUN, quorum: '' },
    ],
    [
      'a quorum version of 65 characters',
      {
        ...RUN,
        quorum: '1'.repeat(65),
      },
    ],
    [
      '17 configurations',
      {
        ...RUN,
        configurations: Array.from({ length: 17 }).fill(RUN.configurations[0]),
      },
    ],
    [
      'a configuration path of 4097 characters',
      {
        ...RUN,
        configurations: [
          {
            path: 'a'.repeat(4097),
            fingerprint: 'f'.repeat(64),
          },
        ],
      },
    ],
    [
      'an empty configuration path',
      {
        ...RUN,
        configurations: [
          {
            path: '',
            fingerprint: 'f'.repeat(64),
          },
        ],
      },
    ],
    [
      'a fingerprint in upper case',
      {
        ...RUN,
        configurations: [
          {
            path: null,
            fingerprint: 'F'.repeat(64),
          },
        ],
      },
    ],
  ])('refuses %s', (_name, value) => {
    expect(parseRunFile(JSON.stringify(value))).toBeUndefined()
  })
})

describe('reviewKey', () => {
  it('is the fingerprint, the case and the trial as a JSON array', () => {
    expect(reviewKey('f', 'exec', 2)).toBe('["f","exec",2]')
  })
})

describe('judgmentKey', () => {
  it('keys a judgment by its fingerprint, case, trial and arm', () => {
    expect(judgmentKey('f'.repeat(64), 'c', 2, 'off-again')).toBe(JSON.stringify([
      'f'.repeat(64),
      'c',
      2,
      'off-again',
    ]))
  })

  it('is no review\'s key, and tells the two arms of one judgment apart', () => {
    expect(judgmentKey('f', 'c', 1, 'off')).not.toBe(reviewKey('f', 'c', 1))
    expect(judgmentKey('f', 'c', 1, 'off')).not.toBe(judgmentKey('f', 'c', 1, 'off-again'))
  })
})

describe('a judgment\'s record', () => {
  const JUDGMENT = judgment()
  const line = (value: object): string => JSON.stringify(value)

  it('reads a judgment\'s record, its arm after its trial', () => {
    expect(Object.keys(parseJudgment(recordLine(judgment()).trimEnd())!)).toEqual([
      'fingerprint',
      'case',
      'trial',
      'arm',
      'latencyMs',
      'calls',
      'failedCalls',
      'usage',
      'costComplete',
      'result',
    ])
  })

  it('writes a judgment as one line of inert JSON, as it writes a review, and reads back what it wrote', () => {
    const written = recordLine(JUDGMENT)
    expect(written.endsWith('\n')).toBe(true)
    expect(written.indexOf('\n')).toBe(written.length - 1)
    expect(hiddenLabels(written.slice(0, -1))).toEqual([])
    expect(written).not.toContain('##[')
    expect(parseJudgment(written.slice(0, -1))).toEqual(JUDGMENT)
    expect(parseJudgment(recordLine(judgment({ arm: 'off-again', trial: 3 })).slice(0, -1))).toMatchObject({ arm: 'off-again', trial: 3 })
    expect(parseJudgment(recordLine(judgment({ arm: 'on' })).slice(0, -1))).toMatchObject({ arm: 'on', trial: 1 })
  })

  it('reads a judgment with no usage, as it reads a review\'s', () => {
    const bare = judgment({ usage: undefined })
    expect(parseJudgment(recordLine(bare).slice(0, -1))).toEqual(bare)
  })

  it('refuses a review\'s record as a judgment, a judgment as a review\'s record, and an arm it does not know', () => {
    expect(parseJudgment(recordLine(record()).trimEnd())).toBeUndefined()
    expect(parseRecord(recordLine(JUDGMENT).trimEnd())).toBeUndefined()
    expect(parseJudgment(line({ ...JUDGMENT, arm: 'sampled' }))).toBeUndefined()
  })

  it.each<[string, object]>([
    [
      'an arm that is no code word of the three',
      { ...JUDGMENT, arm: 'off again' },
    ],
    [
      'an arm that is no string',
      { ...JUDGMENT, arm: 1 },
    ],
    [
      'an unknown field',
      { ...JUDGMENT, extra: 1 },
    ],
    [
      'trial 0',
      { ...JUDGMENT, trial: 0 },
    ],
    [
      'more failed calls than calls',
      { ...JUDGMENT, failedCalls: 5 },
    ],
    [
      'a case id outside the pattern',
      { ...JUDGMENT, case: '../x' },
    ],
    [
      'a short fingerprint',
      { ...JUDGMENT, fingerprint: 'f' },
    ],
    [
      'no result',
      Object.fromEntries(Object.entries(JUDGMENT).filter(([key]) => key !== 'result')),
    ],
    [
      'a result whose meta holds an unknown field',
      {
        ...JUDGMENT,
        result: {
          ...JUDGMENT.result,
          meta: { ...JUDGMENT.result.meta, extra: 1 },
        },
      },
    ],
  ])('refuses %s', (_name, value) => {
    expect(parseJudgment(line(value))).toBeUndefined()
  })

  it.each<[string]>([
    ['{'],
    ['[]'],
  ])('refuses the text %s', (text) => {
    expect(parseJudgment(text)).toBeUndefined()
  })

  it('keeps a judge\'s own meta, the findings it was given, which a review\'s result never holds', () => {
    expect(parseJudgment(recordLine(JUDGMENT).trimEnd())?.result.meta.judged).toEqual({ findings: 1 })
  })
})

describe('the result of a record', () => {
  it('drops a __proto__ key of the profiles or the lenses, value unread, and reads the rest of the record', () => {
    const line = recordLine(RECORD).slice(0, -1).replace('"profiles":{', '"profiles":{"__proto__":5,').replace('"lenses":{', '"lenses":{"__proto__":{"id":1},')
    const parsed = parseRecord(line) as ResultRecord | undefined
    expect(Object.keys(parsed?.result.meta.profiles ?? {})).toEqual(['security'])
    expect(Object.getPrototypeOf(parsed?.result.meta.profiles)).toBe(Object.prototype)
    expect(Object.keys(parsed?.result.meta.profiles.security.providers.lenses ?? {})).toEqual(['reachability', 'impact', 'defenses'])
  })
})

describe('configurationLabel', () => {
  it('names a configuration by its number and its file\'s base name in one place', () => {
    expect(configurationLabel(0, 'a.yaml')).toBe('configuration 1 (a.yaml)')
    expect(configurationLabel(1, '/work/configs/b.yaml')).toBe('configuration 2 (b.yaml)')
    expect(configurationLabel(2, 'x/a.yaml')).toBe('configuration 3 (a.yaml)')
    expect(configurationLabel(0, undefined)).toBe('configuration 1')
  })
})
