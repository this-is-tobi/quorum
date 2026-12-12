import { describe, expect, expectTypeOf, it } from 'vitest'
import type { z } from 'zod'
import { BUILT_IN_PROFILES } from '../profiles/index.ts'
import { EVENT_SAMPLES, interrupted, longReview, providerDown, slowResearch, streamedReview, twoProfiles } from '../testing/events.ts'
import type { Timed } from '../testing/events.ts'
import { providerCheck } from '../testing/check.ts'
import { memoryReader } from '../testing/related.ts'
import { MAX_MODEL } from './verify.ts'
import type { CheckEvent, CheckRequest, ProviderCheck } from './check.ts'
import { CHECK_REQUESTS, checkEventSchema, cliLineSchema, eventSchema, progressLineSchema, providerCheckSchema } from './event-schema.ts'
import type { CompletionRequest, Provider, QuorumPorts } from './ports.ts'
import { createQuorum } from './quorum.ts'
import type { Profile, QuorumEvent, ReviewSource } from './types.ts'

/** `T` with no `readonly` at any depth, its optional fields still optional and its tuples tuples: the shape a JSON parse gives. */
type Mutable<T> = T extends readonly unknown[]
  ? { -readonly [Key in keyof T]: Mutable<T[Key]> }
  : T extends object
    ? { -readonly [Key in keyof T]: Mutable<T[Key]> }
    : T

/** What a JSON line holds once read back: the data a sink's consumer reads. */
const wire = (event: unknown): unknown => JSON.parse(JSON.stringify(event))

/** The event of `type` in the samples, as a value a test may change. */
function sample<Type extends QuorumEvent['type']>(type: Type): Record<string, unknown> {
  return wire(EVENT_SAMPLES[type]) as Record<string, unknown>
}

/** The messages of the issues `value` is refused with, with the path of each. */
function issuesOf(value: unknown): string[] {
  const parsed = eventSchema.safeParse(value)
  return parsed.success
    ? []
    : parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.code}`)
}

/** The identifiers an event names that hold a pattern, each with a value that breaks it: a profile's id and a finding's. */
const IDENTIFIERS = [
  ['profile', 'Security'],
  ['findingId', '0123'],
] as const

/** The record or the object at the dotted `path` of `event`. */
function at(event: Record<string, unknown>, path: string): Record<string, unknown> {
  return path === ''
    ? event
    : path.split('.').reduce<Record<string, unknown>>((object, key) => object[key] as Record<string, unknown>, event)
}

/** A change of an event that breaks the value at the dotted `path` of it. */
function breakValue(path: string, broken: unknown) {
  return (event: Record<string, unknown>): void => {
    const keys = path.split('.')
    const last = keys.pop() as string
    at(event, keys.join('.'))[last] = broken
  }
}

/** A change of an event that moves the entry `from` of the record at `path` under the key `Security`, which is no profile's id. */
function breakKey(path: string, from: string) {
  return (event: Record<string, unknown>): void => {
    const record = at(event, path)
    record.Security = record[from]
    Reflect.deleteProperty(record, from)
  }
}

/** What each event's identifiers are refused with: the event's type, the field, the issue it makes, and the change that breaks it. */
type Break = readonly [type: QuorumEvent['type'], field: string, issue: string, forge: (event: Record<string, unknown>) => void]

/** A change of a call's sample that makes it a lens's vote on the finding `finding`: the samples are research calls, which name no finding. */
function voteOn(finding: string) {
  return (event: Record<string, unknown>): void => {
    event.role = 'vote'
    event.lens = 'reachability'
    event.finding = finding
    Reflect.deleteProperty(event, 'part')
  }
}

const BROKEN: readonly Break[] = [
  ...Object.values(EVENT_SAMPLES).flatMap(event => IDENTIFIERS.filter(([key]) => key in event).map(([key, broken]): Break => [
    event.type,
    key,
    `${key}: invalid_format`,
    breakValue(key, broken),
  ])),
  // A vote's call names its finding by the id a verdict holds: the IDENTIFIERS above never reach it, as the samples are research calls.
  ...(['call:start', 'call'] as const).map((type): Break => [
    type,
    'vote finding',
    'finding: invalid_format',
    voteOn('0123'),
  ]),
  [
    'run:start',
    'relatedCode.commit',
    'relatedCode.commit: invalid_format',
    breakValue('relatedCode.commit', 'abc'),
  ],
  [
    'run:start',
    'profiles',
    'profiles.0: invalid_format',
    breakValue('profiles', ['Security']),
  ],
  [
    'run:start',
    'providers key',
    'providers.Security: invalid_key',
    breakKey('providers', 'security'),
  ],
  [
    'run:start',
    'relatedCode.lenses key',
    'relatedCode.lenses.Security: invalid_key',
    breakKey('relatedCode.lenses', 'security'),
  ],
  [
    'context',
    'rules key',
    'rules.Security: invalid_key',
    breakKey('rules', 'security'),
  ],
]

describe('eventSchema', () => {
  it('reads exactly the events the core sends, so an event the core adds, drops or retypes fails the typecheck', () => {
    expectTypeOf<z.output<typeof eventSchema>>().toEqualTypeOf<Mutable<QuorumEvent>>()
  })

  it.each<[string, Timed[]]>([
    [
      'longReview',
      longReview(),
    ],
    [
      'streamedReview',
      streamedReview(),
    ],
    [
      'interrupted',
      interrupted(),
    ],
    [
      'twoProfiles',
      twoProfiles(),
    ],
    [
      'slowResearch(3)',
      slowResearch(3),
    ],
    [
      'providerDown',
      providerDown(),
    ],
  ])('reads every event of the recorded review %s', (_name, review) => {
    expect(review.length).toBeGreaterThan(0)
    for (const { event } of review) {
      const sent = wire(event)
      expect(eventSchema.parse(sent)).toEqual(sent)
    }
  })

  it.each(Object.values(EVENT_SAMPLES).map(event => [event.type, event] as const))('reads a %s event, and refuses it with an unknown key', (_type, event) => {
    const sent = wire(event)
    expect(eventSchema.parse(sent)).toEqual(sent)
    expect(issuesOf({ ...(sent as object), extra: 1 })).toEqual([': unrecognized_keys'])
  })

  it.each(BROKEN)('refuses a %s event whose %s breaks its pattern', (type, _name, issue, forge) => {
    const event = sample(type)
    forge(event)
    expect(issuesOf(event)).toEqual([issue])
  })

  it.each(['call:start', 'call'] as const)('reads a vote %s event that names its finding by a verdict\'s id', (type) => {
    const event = sample(type)
    voteOn('0123456789ab')(event)
    expect(issuesOf(event)).toEqual([])
  })

  it('holds one sample of each of the 26 types, each of the type it is named by', () => {
    expect(Object.keys(EVENT_SAMPLES)).toHaveLength(26)
    expect(Object.entries(EVENT_SAMPLES).every(([type, event]) => event.type === type)).toBe(true)
  })

  it('refuses an unknown type, an unknown key, and a count that is no whole number', () => {
    expect(issuesOf({ type: 'run:paused' })).toEqual(['type: invalid_union'])
    expect(issuesOf({})).toEqual(['type: invalid_union'])
    expect(issuesOf({
      ...sample('run:end'),
      kept: 1.5,
    })).toEqual(['kept: invalid_type'])
    expect(issuesOf({
      ...sample('run:end'),
      kept: -1,
    })).toEqual(['kept: too_small'])
    expect(issuesOf({
      ...sample('run:end'),
      durationMs: 0.5,
    })).toEqual(['durationMs: invalid_type'])
    expect(issuesOf({
      ...sample('run:end'),
      discarded: '0',
    })).toEqual(['discarded: invalid_type'])
    expect(issuesOf({
      ...sample('stage:end'),
      count: Number.NaN,
    })).toEqual(['count: invalid_type'])
    expect(issuesOf({
      ...sample('call:progress'),
      outputTokens: Infinity,
    })).toEqual(['outputTokens: invalid_type'])
    // A key the core does not send is refused at every depth, in a provider's ref as in a position.
    const start = sample('run:start') as { providers: { security: { research: object } } }
    start.providers.security.research = { id: 'local', model: 'local-model', host: 'x' }
    expect(issuesOf(start)).toEqual(['providers.security.research: unrecognized_keys'])
    const called = sample('call:start') as { part: { piece: object } }
    called.part.piece = { index: 1, count: 2, extra: 1 }
    expect(issuesOf(called)).toEqual(['part.piece: unrecognized_keys'])
  })

  it('refuses a value outside the closed lists of an event', () => {
    for (const forged of [
      {
        ...sample('stage:start'),
        stage: 'finish',
      },
      {
        ...sample('call:start'),
        role: 'judge',
      },
      {
        ...sample('call:progress'),
        signal: 'idle',
      },
      {
        ...sample('verdict'),
        status: 'withdrawn',
      },
      {
        ...sample('verdict'),
        confidence: 'certain',
      },
      {
        ...sample('part'),
        outcome: 'lost',
      },
      // A piece that was read is not one of the unread, which count by the outcome that lost them.
      {
        ...sample('part'),
        pieces: {
          count: 2,
          read: 1,
          unread: { reviewed: 1 },
        },
      },
      {
        ...sample('provider-down'),
        kind: 'unknown',
      },
      {
        ...sample('reply-lacked'),
        noAnswer: 'nothing',
      },
      {
        ...sample('run:stopping'),
        cause: 'crash',
      },
      {
        ...sample('concurrency'),
        cause: 'doubled',
      },
      {
        ...sample('window-unread'),
        failure: 'down',
      },
      {
        ...sample('window-unread'),
        window: 0,
      },
      {
        ...sample('window-unread'),
        status: 99,
      },
      {
        ...sample('window-unread'),
        extra: 1,
      },
      {
        ...sample('finding:invalid'),
        cause: 'late',
      },
      {
        ...sample('related-code'),
        none: 'unread',
      },
    ]) expect(eventSchema.safeParse(forged).success, JSON.stringify(forged)).toBe(false)
  })

  it('reads a reply-lacked event that marks the window as the one the server loaded, and no other mark', () => {
    expect(issuesOf({
      ...sample('reply-lacked'),
      loaded: true,
    })).toEqual([])
    expect(eventSchema.safeParse({
      ...sample('reply-lacked'),
      loaded: false,
    }).success).toBe(false)
    expect(eventSchema.safeParse({
      ...sample('reply-lacked'),
      loaded: 'yes',
    }).success).toBe(false)
  })

  it('reads an adapted event whose window entry is a trained context, as true alone', () => {
    const trained = {
      provider: 'api',
      setting: 'window',
      from: '32768',
      to: '8192',
      cause: 'loaded-window',
    }
    expect(issuesOf({
      type: 'adapted',
      adaptation: { ...trained, trained: true },
    })).toEqual([])
    for (const forged of [false, 'yes', 1, null]) {
      expect(eventSchema.safeParse({
        type: 'adapted',
        adaptation: { ...trained, trained: forged },
      }).success, JSON.stringify(forged)).toBe(false)
    }
  })

  it('reads a window-unread event of every failure, with a status only where the sample holds one', () => {
    for (const failure of [
      'network',
      'timeout',
      'http',
      'unreadable',
      'not-loaded',
    ] as const) {
      expect(issuesOf({
        type: 'window-unread',
        provider: { id: 'local', model: 'local-model' },
        window: 8192,
        failure,
      })).toEqual([])
    }
    expect(issuesOf(sample('window-unread'))).toEqual([])
  })

  it('reads a failed call\'s failure as a provider failure or an unreadable reply, and no mixture of the two', () => {
    const called = sample('call')
    for (const failure of [
      { kind: 'unusable-reply' },
      { kind: 'http', status: 429, exhausted: true },
      { kind: 'timeout', stalledMs: 120_000, ceilingMs: 600_000 },
      { kind: 'network', cutAfterMs: 60_000 },
      { kind: 'http', status: 400, refused: 'stream' },
    ]) expect(eventSchema.safeParse({ ...called, ok: false, failure }).success, JSON.stringify(failure)).toBe(true)
    for (const failure of [
      { kind: 'unusable-reply', status: 500 },
      { kind: 'token-cap' },
      { kind: 'http', status: 503, extra: 1 },
      { kind: 'http', status: 99 },
      { kind: 'http', status: 600 },
      { kind: 'http', refused: 'tools' },
    ]) expect(eventSchema.safeParse({ ...called, ok: false, failure }).success, JSON.stringify(failure)).toBe(false)
    // A part's failure is a provider failure alone: a reply it could not read is the stage's word, not the part's.
    const part = sample('part')
    expect(eventSchema.safeParse({
      ...part,
      failure: { kind: 'unusable-reply' },
    }).success).toBe(false)
  })

  it('holds the served model of a call to the cap the core cuts it at', () => {
    const called = sample('call')
    expect(eventSchema.safeParse({
      ...called,
      model: 'm'.repeat(MAX_MODEL),
    }).success).toBe(true)
    expect(issuesOf({
      ...called,
      model: 'm'.repeat(MAX_MODEL + 1),
    })).toEqual(['model: too_big'])
  })
})

/** One sample of each event of a check, over the record `providerCheck` builds. */
const CHECK_SAMPLES = {
  'check:start': {
    type: 'check:start',
    providers: ['local', 'api'],
  },
  'check:request': {
    type: 'check:request',
    provider: 'local',
    request: 'first',
    deadlineMs: 300_000,
  },
  'check:end': {
    type: 'check:end',
    check: providerCheck({
      json: 'works',
      answer: 'reply',
      requests: 1,
      spent: 48,
      durationMs: 1200,
    }),
  },
} as const satisfies Record<CheckEvent['type'], CheckEvent>

/** The failure a call ends with, as a check records it. */
const FAILURE = { kind: 'http', status: 503 } as const

/** A record of each outcome `core/check.spec.ts` builds, by what it is: every field the record holds is set by one of them. */
const OUTCOMES: ReadonlyArray<readonly [string, ProviderCheck]> = [
  [
    'answered in the provider\'s own mode',
    providerCheck({
      mode: 'own',
      json: 'works',
      answer: 'reply',
      limit: { outcome: 'honoured', outputTokens: 64 },
      requests: 2,
      spent: 130.5,
      durationMs: 840,
      passed: true,
    }),
  ],
  [
    'answered in prompt mode',
    providerCheck({
      json: 'prompt-works',
      answer: 'reply',
      limit: { outcome: 'ignored', outputTokens: 400 },
      requests: 3,
      settings: { structuredOutput: 'prompt' },
    }),
  ],
  [
    'failed in both modes, the prompt request as a failed call',
    providerCheck({
      json: 'fails',
      failed: { request: 'prompt', failure: FAILURE },
      requests: 2,
    }),
  ],
  [
    'answered only in reasoning, with nothing to lower',
    providerCheck({ answer: 'reasoning-only', requests: 1 }),
  ],
  [
    'answered once thinking was lowered',
    providerCheck({
      json: 'works',
      answer: 'reply-with-thinking-lowered',
      lowered: 'low',
      requests: 3,
      settings: { thinking: 'low' },
    }),
  ],
  [
    'lowered thinking that failed as a call',
    providerCheck({
      answer: 'reasoning-only',
      failed: {
        request: 'thinking',
        failure: { kind: 'timeout', stalledMs: 60_000 },
      },
      requests: 2,
    }),
  ],
  [
    'a limit the server misreported',
    providerCheck({
      json: 'works',
      answer: 'reply',
      limit: { outcome: 'misreported' },
      requests: 2,
    }),
  ],
  [
    'a limit request that failed',
    providerCheck({
      json: 'works',
      answer: 'reply',
      limit: {
        outcome: 'unknown',
        failure: { kind: 'network' },
      },
      requests: 2,
    }),
  ],
  [
    'an unreachable server',
    providerCheck({
      reached: {
        outcome: 'unreachable',
        failure: { kind: 'network' },
      },
      requests: 1,
    }),
  ],
  [
    'a refused key',
    providerCheck({
      reached: {
        outcome: 'key-refused',
        failure: { kind: 'http', status: 401 },
      },
      requests: 1,
    }),
  ],
  [
    'a first request that failed',
    providerCheck({
      reached: {
        outcome: 'failed',
        failure: { kind: 'timeout' },
      },
      requests: 1,
    }),
  ],
  [
    'a check the cap stopped before its first request',
    providerCheck({
      reached: { outcome: 'unsent' },
      capped: true,
    }),
  ],
  [
    'a window the server read, trained and with slots',
    providerCheck({
      window: {
        stated: 32_768,
        discovery: {
          kind: 'read',
          window: 8192,
          slots: 4,
          trained: true,
        },
      },
      settings: { contextTokens: 8192 },
    }),
  ],
  [
    'a read that found nothing',
    providerCheck({
      window: {
        discovery: { kind: 'read' },
      },
    }),
  ],
  [
    'a read that failed with a status',
    providerCheck({
      window: {
        stated: 8192,
        discovery: { kind: 'unread', failure: 'http', status: 404 },
      },
    }),
  ],
  [
    'a read the check refused',
    providerCheck({
      window: {
        discovery: { kind: 'refused', reason: 'ollama-openai' },
      },
    }),
  ],
  [
    'a count within its bound',
    providerCheck({
      count: { tokens: 900, bound: 1000 },
    }),
  ],
  [
    'a count that failed',
    providerCheck({
      count: {
        failure: { kind: 'too-large' },
      },
    }),
  ],
]

describe('checkEventSchema and providerCheckSchema', () => {
  it('reads exactly the events a check sends, so an event it adds, drops or retypes fails the typecheck', () => {
    expectTypeOf<z.output<typeof checkEventSchema>>().toEqualTypeOf<Mutable<CheckEvent>>()
    expectTypeOf<z.output<typeof providerCheckSchema>>().toEqualTypeOf<Mutable<ProviderCheck>>()
    expectTypeOf<(typeof CHECK_REQUESTS)[number]>().toEqualTypeOf<CheckRequest>()
    expect(CHECK_REQUESTS).toEqual([
      'read',
      'first',
      'prompt',
      'thinking',
      'limit',
      'count',
    ])
  })

  it('parses each check event, and refuses an unknown field', () => {
    for (const event of Object.values(CHECK_SAMPLES)) {
      const sent = wire(event)
      expect(checkEventSchema.parse(sent), event.type).toEqual(sent)
      expect(checkEventSchema.safeParse({ ...(sent as object), extra: 1 }).success, event.type).toBe(false)
    }
    for (const request of CHECK_REQUESTS) expect(checkEventSchema.safeParse({ ...CHECK_SAMPLES['check:request'], request }).success, request).toBe(true)
    const refused = (event: unknown): boolean => !checkEventSchema.safeParse(wire(event)).success
    expect(refused({ type: 'check:start', providers: [] })).toBe(true)
    expect(refused({ type: 'check:start' })).toBe(true)
    expect(refused({ ...CHECK_SAMPLES['check:request'], request: 'mode' })).toBe(true)
    expect(refused({ ...CHECK_SAMPLES['check:request'], deadlineMs: -1 })).toBe(true)
    expect(refused({ ...CHECK_SAMPLES['check:request'], deadlineMs: 1.5 })).toBe(true)
    expect(refused({ type: 'check:end' })).toBe(true)
    expect(refused({
      type: 'check:end',
      check: {
        ...providerCheck(),
        extra: 1,
      },
    })).toBe(true)
    expect(refused({ type: 'check:stop' })).toBe(true)
  })

  it.each(OUTCOMES)('parses a check:end of every outcome core/check.spec.ts records: %s', (_, record) => {
    const sent = wire({ type: 'check:end', check: record })
    expect(checkEventSchema.parse(sent)).toEqual(sent)
    expect(progressLineSchema.parse(sent)).toEqual(sent)
    expect(providerCheckSchema.parse(wire(record))).toEqual(wire(record))
  })

  it('refuses a record that holds a field of another shape', () => {
    const refused = (check: unknown): boolean => !providerCheckSchema.safeParse(wire(check)).success
    expect(refused(providerCheck())).toBe(false)
    expect(refused({
      ...providerCheck(),
      extra: 1,
    })).toBe(true)
    expect(refused({
      ...providerCheck(),
      mode: 'prompt',
    })).toBe(true)
    expect(refused({
      ...providerCheck(),
      reached: { outcome: 'sent' },
    })).toBe(true)
    expect(refused({
      ...providerCheck(),
      reached: { outcome: 'unsent', extra: 1 },
    })).toBe(true)
    expect(refused({
      ...providerCheck(),
      durationMs: 1.5,
    })).toBe(true)
    expect(refused({
      ...providerCheck(),
      requests: -1,
    })).toBe(true)
    expect(refused({
      ...providerCheck(),
      settings: { thinking: 'default' },
    })).toBe(true)
    expect(refused({
      ...providerCheck(),
      settings: { structuredOutput: 'json' },
    })).toBe(true)
    expect(refused({
      ...providerCheck(),
      settings: { contextTokens: 0 },
    })).toBe(true)
    expect(refused({
      ...providerCheck(),
      count: { tokens: 1 },
    })).toBe(true)
    expect(refused({
      ...providerCheck(),
      count: { tokens: 1, bound: 2, failure: FAILURE },
    })).toBe(true)
    expect(refused({
      ...providerCheck(),
      failed: { request: 'limit', failure: FAILURE },
    })).toBe(true)
    expect(refused({
      ...providerCheck(),
      window: {
        discovery: { kind: 'unread', failure: 'gone' },
      },
    })).toBe(true)
    expect(refused({
      ...providerCheck(),
      window: {
        discovery: { kind: 'read', trained: false },
      },
    })).toBe(true)
    expect(refused({
      ...providerCheck(),
      window: {
        discovery: { kind: 'refused', reason: 'other' },
      },
    })).toBe(true)
    expect(refused({
      ...providerCheck(),
      limit: { outcome: 'ignored', outputTokens: -1 },
    })).toBe(true)
    expect(refused({
      ...providerCheck(),
      provider: { id: 'local' },
    })).toBe(true)
  })
})

describe('cliLineSchema and progressLineSchema', () => {
  const LINE = { type: 'cli:line', level: 'notice', text: 'a line' }

  it('reads a line of the CLI, strict, and the levels the CLI writes alone', () => {
    expect(cliLineSchema.parse(LINE)).toEqual(LINE)
    expect(cliLineSchema.safeParse({ ...LINE, level: 'debug' }).success).toBe(false)
    expect(cliLineSchema.safeParse({ ...LINE, extra: 1 }).success).toBe(false)
    expect(cliLineSchema.safeParse({ type: 'cli:line', level: 'notice' }).success).toBe(false)
    expect(cliLineSchema.safeParse({ ...LINE, text: 1 }).success).toBe(false)
  })

  it('reads an event or a line of the CLI, and nothing else', () => {
    expect(progressLineSchema.parse(LINE)).toEqual(LINE)
    for (const event of Object.values(EVENT_SAMPLES)) expect(progressLineSchema.safeParse(wire(event)).success, event.type).toBe(true)
    for (const event of Object.values(CHECK_SAMPLES)) expect(progressLineSchema.safeParse(wire(event)).success, event.type).toBe(true)
    expect(progressLineSchema.safeParse({ type: 'cli:status' }).success).toBe(false)
    expect(progressLineSchema.safeParse({ ...LINE, level: 'debug' }).success).toBe(false)
    expect(progressLineSchema.safeParse('{}').success).toBe(false)
    expect(progressLineSchema.safeParse(null).success).toBe(false)
  })
})

const RANGE: ReviewSource = {
  kind: 'range',
  base: 'a'.repeat(40),
  mergeBase: 'c'.repeat(40),
  head: 'b'.repeat(40),
  objectFormat: 'sha1',
}

const ADDED = '  const data = await readFile(safeJoin(uploads, name))'

/** A diff of two files: the one the finding cites, and one beside it. */
const DIFF = [
  'diff --git a/src/api/files.ts b/src/api/files.ts',
  '--- a/src/api/files.ts',
  '+++ b/src/api/files.ts',
  '@@ -40,3 +40,4 @@',
  ' async function serve(request) {',
  '   const uploads = config.uploads',
  `+${ADDED}`,
  '   return respond(data)',
  'diff --git a/src/api/limits.ts b/src/api/limits.ts',
  '--- a/src/api/limits.ts',
  '+++ b/src/api/limits.ts',
  '@@ -1,1 +1,2 @@',
  ' export const LIMIT = 10',
  '+export const WINDOW = 60',
].join('\n')

const lines = (...rows: readonly string[]): string => `${rows.join('\n')}\n`

/** What the repository holds at the merge base, besides the changed files: the definition of `safeJoin`, and the caller of `serve`. */
const FILES: Readonly<Record<string, string>> = {
  'src/lib/paths.ts': lines(
    'export function safeJoin(base: string, name: string): string {',
    '  const full = resolve(base, name)',
    '  return full',
    '}',
  ),
  'src/api/routes.ts': lines(
    'export function register(app: App): void {',
    '  app.get(\'/files\', (request) => {',
    '    return serve(request)',
    '  })',
    '}',
  ),
  'src/api/files.ts': lines(
    ...Array.from<string, string>({ length: 39 }, (_, at) => `const base${at} = ${at}`),
    'async function serve(request) {',
    '  const uploads = config.uploads',
    '  return respond(data)',
  ),
}

/** A provider that answers every request with `answer`'s text. */
function fake(id: string, answer: (request: CompletionRequest) => string): Provider {
  return {
    id,
    model: `${id}-model`,
    complete: async request => ({
      text: answer(request),
      model: `${id}-model`,
    }),
  }
}

/** The finder's finding for a profile: one that lists review rules cites the first. */
function found(profile: Profile): string {
  return JSON.stringify({
    findings: [
      {
        file: 'src/api/files.ts',
        line: 42,
        category: 'CWE-22',
        quote: ADDED.trim(),
        summary: 'the name reaches the file system unchecked',
        ...profile.rules === undefined || profile.rules.length === 0
          ? {}
          : { rule: profile.rules[0].id },
      },
    ],
  })
}

describe('a fake review', () => {
  it('reads every event a fake review of the four built-in profiles sends, related code on', async () => {
    const profiles = BUILT_IN_PROFILES.map(({ profile }) => profile)
    expect(profiles).toHaveLength(4)
    const events: QuorumEvent[] = []
    const ports: QuorumPorts = {
      profiles: Object.fromEntries(profiles.map(profile => [
        profile.id,
        {
          research: fake(`${profile.id}-research`, () => found(profile)),
          voters: Object.fromEntries(profile.lenses.map(lens => [
            lens.id,
            fake(`${profile.id}-${lens.id}`, () => JSON.stringify({ keep: true, reasoning: 'it holds' })),
          ])),
        },
      ])),
      events: event => events.push(event),
    }
    const quorum = createQuorum({ profiles }, ports)
    await quorum.review({ diff: DIFF, source: RANGE }, {
      relatedCode: memoryReader(FILES, 'c'.repeat(40)),
    })

    const types = new Set(events.map(event => event.type))
    for (const type of [
      'run:start',
      'stage:start',
      'call:start',
      'call',
      'related-code',
      'vote',
      'verdict',
      'stage:end',
      'run:end',
    ] as const) expect(types.has(type), type).toBe(true)
    const started = events.find(event => event.type === 'run:start')
    expect(started?.type === 'run:start' && started.relatedCode?.status).toBe('on')
    for (const event of events) {
      const sent = wire(event)
      expect(eventSchema.parse(sent), event.type).toEqual(sent)
      expect(JSON.stringify(eventSchema.parse(sent)), event.type).toBe(JSON.stringify(sent))
    }
  })
})
