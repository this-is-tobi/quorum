import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { ResolvedConfig } from '../config/resolve.ts'
import type { ConfigInput } from '../config/schema.ts'
import { documentSha256 } from '../core/documents.ts'
import { RELATED_RULES_VERSION } from '../core/related.ts'
import { BUILT_IN, BUILT_IN_IDS } from '../profiles/index.ts'
import { resolvedConfig } from '../testing/bench.ts'
import { canonicalSettings, fingerprint, newSalt, providerIdentity } from './fingerprint.ts'

const PROVIDER = {
  protocol: 'openai-compatible',
  baseUrl: 'https://gw.example/team-a/v1',
  model: 'm',
  contextTokens: 32768,
} as const
const SALT = 'a'.repeat(64)
function of(provider: Record<string, unknown>, name = 'p'): ResolvedConfig {
  return resolvedConfig({
    providers: { [name]: provider },
  } as ConfigInput)
}
const same = (a: ResolvedConfig, b: ResolvedConfig): boolean => fingerprint(a, SALT) === fingerprint(b, SALT)
function object(model: string) {
  return {
    model,
    complete: async () => ({ text: '{}', model }),
  }
}

describe('fingerprint', () => {
  it('is 64 hex digits, the same for the same settings and salt', () => {
    expect(fingerprint(of(PROVIDER), SALT)).toMatch(/^[0-9a-f]{64}$/)
    expect(same(of(PROVIDER), of({ ...PROVIDER }))).toBe(true)
  })

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    [
      'an extraBody value',
      {
        extraBody: { reasoning_effort: 'low' },
      },
      {
        extraBody: { reasoning_effort: 'high' },
      },
    ],
    [
      'the base URL\'s path',
      { baseUrl: 'https://gw.example/team-a/v1' },
      { baseUrl: 'https://gw.example/team-b/v1' },
    ],
    [
      'a header value',
      {
        headers: { 'x-team': 'a' },
      },
      {
        headers: { 'x-team': 'b' },
      },
    ],
    [
      'a query value',
      {
        query: { tier: 'a' },
      },
      {
        query: { tier: 'b' },
      },
    ],
    [
      'the model',
      { model: 'm' },
      { model: 'n' },
    ],
  ])('sees a change of %s', (_name, a, b) => {
    expect(same(of({
      ...PROVIDER,
      ...a,
    }), of({
      ...PROVIDER,
      ...b,
    }))).toBe(false)
  })

  it('leaves the key out, so a rotated key keeps the run', () => {
    expect(same(of({ ...PROVIDER, apiKey: 'sk-one' }), of({ ...PROVIDER, apiKey: 'sk-two' }))).toBe(true)
  })

  it('names no provider: the same settings under another name are the same configuration', () => {
    expect(same(of(PROVIDER, 'local'), of(PROVIDER, 'remote'))).toBe(true)
  })

  it('sees configurations that a QUORUM_* variable makes alike as alike', () => {
    const env = { QUORUM_RESEARCH_MODEL: 'x', QUORUM_RESEARCH_CONTEXT_TOKENS: '32768' }
    expect(same(resolvedConfig({
      providers: { a: PROVIDER },
    }, env), resolvedConfig({
      providers: {
        b: { ...PROVIDER, model: 'other' },
      },
    }, env))).toBe(true)
  })

  it('leaves the warnings out', () => {
    const warned = resolvedConfig({
      providers: { p: PROVIDER },
    }, { QUORUM_NOPE: '1' })
    expect(warned.warnings).not.toEqual([])
    expect(same(warned, of(PROVIDER))).toBe(true)
  })

  it('sees the profiles that run and their prompts', () => {
    const team = {
      prompts: { research: 'Find style issues.', vote: 'Judge {{lens.id}}: {{lens.question}}' },
      lenses: [
        { id: 'grounded', question: 'Backed by a convention?' },
      ],
    }
    expect(same(resolvedConfig({
      providers: { p: PROVIDER },
      profiles: { security: {}, team },
    }), of(PROVIDER))).toBe(false)
    expect(same(resolvedConfig({
      providers: { p: PROVIDER },
      profiles: {
        security: {
          prompts: { research: 'Another prompt.' },
        },
      },
    }), of(PROVIDER))).toBe(false)
  })

  it('tells code-review from security, and a code-review that sets paths, maxFindings or changedLinesOnly from the built-in one', () => {
    const configured = (profiles: Record<string, unknown>): ResolvedConfig => resolvedConfig({
      providers: { p: PROVIDER },
      profiles,
    } as ConfigInput)
    const review = configured({ 'code-review': {} })
    expect(same(review, of(PROVIDER))).toBe(false)
    expect(same(configured({
      'code-review': { maxFindings: 30 },
    }), review)).toBe(false)
    expect(same(configured({
      'code-review': { changedLinesOnly: false },
    }), review)).toBe(false)
    // A value the built-in profile already holds is no change, and the form holds the two fields only when the profile does.
    expect(same(configured({
      'code-review': { maxFindings: 20 },
    }), review)).toBe(true)
    expect(canonicalSettings(review)).toContain('"maxFindings":20')
    expect(canonicalSettings(review)).toContain('"changedLinesOnly":true')
    expect(canonicalSettings(of(PROVIDER))).not.toContain('"changedLinesOnly"')
    // The files a profile's finder reads change what it sends, and the form holds them only when the profile does.
    expect(same(configured({
      'code-review': {
        paths: ['src/**'],
      },
    }), review)).toBe(false)
    expect(canonicalSettings(review)).not.toContain('"paths"')
    // The base a profile starts from is no part of the form: a profile that extends one is the one it resolves to.
    expect(canonicalSettings(of(PROVIDER))).not.toContain('"base"')
    // A configuration of security alone and one of a profile of its own keep the fingerprints they had.
    expect(fingerprint(of(PROVIDER), SALT)).toBe('f55669a5bb98cb55e4416cdaf20ca6aa12a3154a45df7b0cfea145478a3d81a8')
    expect(fingerprint(configured({
      team: {
        prompts: { research: 'Find style issues.', vote: 'Judge {{lens.id}}: {{lens.question}}' },
        lenses: [
          { id: 'grounded', question: 'Backed by a convention?' },
        ],
      },
    }), SALT)).toBe('a420b59732101ceda4e6e9b3645f35183a944adcb7dd11339a4ab85837a874ad')
  })

  it('leaves testCoverage and maxScannerIssues out of the form, so a best-practices configuration keeps its fingerprint', () => {
    const practices = (fields: Record<string, unknown>, rest: Record<string, unknown> = {}): ResolvedConfig => resolvedConfig({
      providers: { p: PROVIDER },
      profiles: { 'best-practices': fields },
      ...rest,
    } as ConfigInput)
    const plain = practices({}, { maxScannerIssues: 9 })
    expect(canonicalSettings(plain)).not.toContain('testCoverage')
    expect(canonicalSettings(plain)).not.toContain('maxScannerIssues')
    expect(canonicalSettings(plain)).toBe(canonicalSettings(practices({ testCoverage: false })))
    expect(canonicalSettings(plain)).toBe(canonicalSettings(practices({})))
    // A bench review sends no report, so neither setting changes what it sends: the fingerprint is the one 0.15.0 gave.
    expect(fingerprint(plain, SALT)).toBe('c1baf4e04fe4186f4d9f8ca210e9545f886122b891d96e8dc0fe5ae64bd1a83e')
    expect(fingerprint(practices({ testCoverage: false }), SALT)).toBe('c1baf4e04fe4186f4d9f8ca210e9545f886122b891d96e8dc0fe5ae64bd1a83e')
    // The form still holds what changes a bench review: the lens's question and the profile's other fields.
    expect(same(plain, practices({ maxFindings: 30 }))).toBe(false)
    expect(same(plain, practices({
      lenses: [
        { id: 'absent', question: 'Is it missing?', testCoverage: true },
      ],
    }))).toBe(false)
    // A lens's own flag is no part of the form either, on a profile whose lenses the config writes.
    const written = (flag: boolean): ResolvedConfig => practices({
      testCoverage: flag,
      lenses: [
        { id: 'absent', question: 'Is it missing?', testCoverage: flag },
      ],
    })
    expect(canonicalSettings(written(true))).not.toContain('testCoverage')
    expect(same(written(true), written(false))).toBe(true)
    // The 0.12.0 pins hold.
    expect(fingerprint(of(PROVIDER), SALT)).toBe('f55669a5bb98cb55e4416cdaf20ca6aa12a3154a45df7b0cfea145478a3d81a8')
  })

  it('keeps every patch fingerprint, the flags left out of its form', () => {
    const configured = (fields: Record<string, unknown>): ResolvedConfig => resolvedConfig({
      providers: { p: PROVIDER },
      ...fields,
    } as ConfigInput)
    const TEAM = {
      prompts: { research: 'Find style issues.', vote: 'Judge {{lens.id}}: {{lens.question}}' },
    }
    // The built-in security profile flags two of its lenses, and its fingerprint is the one it was.
    const security = of(PROVIDER)
    expect(security.profiles[0].profile.lenses.filter(({ relatedCode }) => relatedCode === true)).toHaveLength(2)
    expect(canonicalSettings(security)).not.toContain('relatedCode')
    expect(fingerprint(security, SALT)).toBe('f55669a5bb98cb55e4416cdaf20ca6aa12a3154a45df7b0cfea145478a3d81a8')
    // A lens the config flags, and the config's switch, move nothing of the form.
    const team = (flag?: boolean): ResolvedConfig => configured({
      profiles: {
        team: {
          ...TEAM,
          lenses: [
            {
              id: 'grounded',
              question: 'Backed by a convention?',
              ...flag === undefined
                ? {}
                : { relatedCode: flag },
            },
          ],
        },
      },
    })
    for (const config of [
      team(),
      team(false),
      team(true),
      configured({
        relatedCode: true,
        profiles: {
          team: {
            ...TEAM,
            lenses: [
              { id: 'grounded', question: 'Backed by a convention?', relatedCode: true },
            ],
          },
        },
      }),
    ]) {
      expect(canonicalSettings(config)).not.toContain('relatedCode')
      expect(fingerprint(config, SALT)).toBe('a420b59732101ceda4e6e9b3645f35183a944adcb7dd11339a4ab85837a874ad')
    }
    expect(canonicalSettings(configured({ relatedCode: true }))).toBe(canonicalSettings(security))
    // Every built-in profile as it ships, its own flags left out too: only the profile's other fields are in the form.
    const shipped = configured({
      profiles: {
        security: {},
        'code-review': {},
        'best-practices': {},
        performance: {},
      },
    })
    expect(canonicalSettings(shipped)).not.toContain('relatedCode')
    const practices = configured({
      maxScannerIssues: 9,
      profiles: { 'best-practices': {} },
    })
    expect(fingerprint(practices, SALT)).toBe('c1baf4e04fe4186f4d9f8ca210e9545f886122b891d96e8dc0fe5ae64bd1a83e')
  })

  it('holds failOn in the form, so gating false and failOn none fingerprint alike', () => {
    const security = (fields: Record<string, unknown>): ResolvedConfig => resolvedConfig({
      providers: { p: PROVIDER },
      profiles: { security: fields },
    } as ConfigInput)
    expect(same(security({ gating: false }), security({ failOn: 'none' }))).toBe(true)
    expect(same(security({ gating: true }), security({ failOn: 'high' }))).toBe(true)
    expect(same(security({ failOn: 'high' }), of(PROVIDER))).toBe(true)
    expect(same(security({ failOn: 'medium' }), of(PROVIDER))).toBe(false)
    expect(same(security({ failOn: 'none' }), of(PROVIDER))).toBe(false)
    expect(canonicalSettings(security({ gating: false }))).toContain('"failOn":"none"')
  })

  it('moves a configuration\'s fingerprint with a file guideline\'s text, and keeps it for one that names none', () => {
    const team = {
      prompts: { research: 'Find style issues.', vote: 'Judge {{lens.id}}: {{lens.question}}' },
      lenses: [
        { id: 'grounded', question: 'Backed by a convention?' },
      ],
    }
    const configured = (fields: Record<string, unknown>): ResolvedConfig => resolvedConfig({
      providers: { p: PROVIDER },
      profiles: {
        team: {
          ...team,
          ...fields,
        },
      },
    } as ConfigInput)
    const none = configured({})
    // The form of a configuration with no document holds no key for one, so its fingerprint is the one 0.12.0 gave it.
    expect(canonicalSettings(none)).not.toContain('"documents"')
    expect(canonicalSettings(none)).not.toContain('"doNotReport"')
    expect(fingerprint(none, SALT)).toBe('a420b59732101ceda4e6e9b3645f35183a944adcb7dd11339a4ab85837a874ad')
    expect(same(configured({ guidelines: [], doNotReport: [] }), none)).toBe(true)

    const guided = configured({
      guidelines: [
        { text: 'Use parameters.' },
      ],
    })
    expect(same(guided, none)).toBe(false)
    expect(canonicalSettings(guided)).toContain(documentSha256('Use parameters.'))
    expect(same(guided, configured({
      guidelines: [
        { text: 'Use parameters.' },
      ],
    }))).toBe(true)
    expect(same(configured({
      guidelines: [
        { text: 'Use named parameters.' },
      ],
    }), guided)).toBe(false)
    expect(same(configured({
      doNotReport: [
        { text: 'Use parameters.' },
      ],
    }), guided)).toBe(false)
  })

  it('moves a configuration\'s fingerprint with a rule\'s id, text or paths and with requireRule, and keeps it for one that lists no rule', () => {
    const team = {
      prompts: { research: 'Find style issues.', vote: 'Judge {{lens.id}}: {{lens.question}}' },
      lenses: [
        { id: 'grounded', question: 'Backed by a convention?' },
      ],
    }
    const configured = (fields: Record<string, unknown>): ResolvedConfig => resolvedConfig({
      providers: { p: PROVIDER },
      profiles: {
        team: {
          ...team,
          ...fields,
        },
      },
    } as ConfigInput)
    const none = configured({})
    // The form of a configuration that lists no rule holds no key for one, so its fingerprint is the one it had before rules.
    expect(canonicalSettings(none)).not.toContain('"rules"')
    expect(canonicalSettings(none)).not.toContain('"requireRule"')
    expect(fingerprint(none, SALT)).toBe('a420b59732101ceda4e6e9b3645f35183a944adcb7dd11339a4ab85837a874ad')
    expect(same(configured({ rules: [], requireRule: false, builtInRules: false }), none)).toBe(true)

    const rule = {
      id: 'no-any',
      text: 'No any outside tests.',
      paths: ['src/**'],
    }
    const ruled = configured({
      rules: [rule],
    })
    expect(same(ruled, none)).toBe(false)
    expect(canonicalSettings(ruled)).toContain('"id":"no-any"')
    expect(same(ruled, configured({
      rules: [
        { ...rule },
      ],
    }))).toBe(true)
    // Each part of a rule moves it: its id, its text, its paths, and a rule written as a file by the hash and the rules of its text.
    for (const changed of [
      { ...rule, id: 'no-any-type' },
      { ...rule, text: 'No any anywhere.' },
      {
        ...rule,
        paths: ['lib/**'],
      },
      { id: rule.id, text: rule.text },
    ]) {
      expect(same(configured({
        rules: [changed],
      }), ruled)).toBe(false)
    }
    const file = configured({
      rules: [
        {
          text: JSON.stringify([rule]),
          format: 'json',
        },
      ],
    })
    expect(same(file, ruled)).toBe(false)
    expect(canonicalSettings(file)).toContain(documentSha256(JSON.stringify([rule])))
    expect(same(file, configured({
      rules: [
        {
          text: JSON.stringify([
            { ...rule, text: 'No any anywhere.' },
          ]),
          format: 'json',
        },
      ],
    }))).toBe(false)
    // requireRule moves it, and a value that changes nothing does not.
    const required = configured({
      rules: [rule],
      requireRule: true,
    })
    expect(same(required, ruled)).toBe(false)
    expect(canonicalSettings(required)).toContain('"requireRule":true')
    expect(same(configured({
      rules: [rule],
      requireRule: false,
    }), ruled)).toBe(true)
    expect(same(configured({ requireRule: true }), none)).toBe(false)
  })

  it('fills the defaults, so an unset limit and its default are alike', () => {
    expect(same(resolvedConfig({
      providers: { p: PROVIDER },
      maxFindings: 50,
    }), of(PROVIDER))).toBe(true)
    expect(same(resolvedConfig({
      providers: { p: PROVIDER },
      concurrency: 2,
    }), of(PROVIDER))).toBe(false)
  })

  it('holds concurrency auto when unset, so a set one, 4 included, is another configuration', () => {
    expect(JSON.parse(canonicalSettings(of(PROVIDER)))).toMatchObject({ concurrency: 'auto' })
    expect(JSON.parse(canonicalSettings(resolvedConfig({
      providers: { p: PROVIDER },
      concurrency: 4,
    })))).toMatchObject({ concurrency: 4 })
    expect(same(resolvedConfig({
      providers: { p: PROVIDER },
      concurrency: 4,
    }), of(PROVIDER))).toBe(false)
  })

  it('changes with the review\'s limits, and holds their defaults when unset', () => {
    const providers = { p: PROVIDER }
    const plain = resolvedConfig({ providers })
    expect(same(resolvedConfig({ providers, maxReviewTokens: 500000 }), plain)).toBe(false)
    expect(same(resolvedConfig({ providers, reviewTimeoutMs: 600000 }), plain)).toBe(false)
    expect(same(resolvedConfig({ providers, maxReviewTokens: 2000000, reviewTimeoutMs: 1800000 }), plain)).toBe(true)
  })

  it('holds findingsCap only when the config sets it, so a configuration that sets none keeps its fingerprint', () => {
    const providers = { p: PROVIDER }
    const plain = resolvedConfig({ providers })
    expect(canonicalSettings(plain)).not.toContain('findingsCap')
    expect(canonicalSettings(resolvedConfig({ providers, maxFindings: 50 }))).toBe(canonicalSettings(plain))
    const capped = resolvedConfig({ providers, findingsCap: 300 })
    expect((JSON.parse(canonicalSettings(capped)) as { findingsCap: unknown }).findingsCap).toBe(300)
    expect(same(capped, plain)).toBe(false)
    expect(same(capped, resolvedConfig({ providers, findingsCap: 301 }))).toBe(false)
    // Equal to the default is still a setting: the form names it, as a set concurrency of 4 is another configuration.
    expect(same(resolvedConfig({ providers, findingsCap: 50 }), plain)).toBe(false)
  })

  it('changes with partTokens, and holds its default when unset', () => {
    const providers = { p: PROVIDER }
    const plain = resolvedConfig({ providers })
    expect(same(resolvedConfig({ providers, partTokens: 4096 }), plain)).toBe(false)
    expect(same(resolvedConfig({ providers, partTokens: 32768 }), plain)).toBe(true)
  })

  it('holds exclude when the config lists a pattern, and leaves a config without one as it was', () => {
    const plain = resolvedConfig({
      providers: { p: PROVIDER },
    })
    const none = resolvedConfig({
      providers: { p: PROVIDER },
      exclude: [],
    })
    const one = resolvedConfig({
      providers: { p: PROVIDER },
      exclude: ['*.lock'],
    })
    expect(canonicalSettings(none)).toBe(canonicalSettings(plain))
    expect(canonicalSettings(plain)).not.toContain('exclude')
    expect(same(one, plain)).toBe(false)
    expect((JSON.parse(canonicalSettings(one)) as { exclude: unknown }).exclude).toEqual(['*.lock'])
  })

  it('holds send in the form when the config lists a file, and keeps the form of a config that lists none', () => {
    const plain = resolvedConfig({
      providers: { p: PROVIDER },
    })
    const none = resolvedConfig({
      providers: { p: PROVIDER },
      send: [],
    })
    const one = resolvedConfig({
      providers: { p: PROVIDER },
      send: ['src/.env'],
    })
    const other = resolvedConfig({
      providers: { p: PROVIDER },
      send: ['src/.env.production'],
    })
    expect(canonicalSettings(none)).toBe(canonicalSettings(plain))
    expect(Object.hasOwn(JSON.parse(canonicalSettings(plain)) as object, 'send')).toBe(false)
    expect(same(one, plain)).toBe(false)
    expect(same(one, other)).toBe(false)
    expect((JSON.parse(canonicalSettings(one)) as { send: unknown }).send).toEqual(['src/.env'])
  })

  it('reads a provider object by its config key and its model, never its code', () => {
    expect(same(of(object('m'), 'fake'), of(object('m'), 'fake'))).toBe(true)
    expect(same(of(object('m'), 'fake'), of(object('m'), 'other'))).toBe(false)
    expect(same(of(object('m'), 'fake'), of(object('n'), 'fake'))).toBe(false)
  })

  it('holds a provider object\'s stated deadline and retries beside its key and model, and leaves one that states none as it was', () => {
    const stated = of({
      ...object('m'),
      timeoutMs: 120000,
    }, 'fake')
    const unstated = of(object('m'), 'fake')
    expect(same(stated, unstated)).toBe(false)
    const researchOf = (config: ResolvedConfig): unknown => (JSON.parse(canonicalSettings(config)) as { profiles: Array<{ research: unknown }> }).profiles[0].research
    expect(researchOf(stated)).toEqual({ model: 'm', object: 'fake', timeoutMs: 120000 })
    expect(researchOf(unstated)).toEqual({ model: 'm', object: 'fake' })
  })

  it('holds the window, the maxTokens and the thinking a provider object states beside its deadline', () => {
    const stated = of({
      ...object('m'),
      window: 8192,
      maxTokens: 700,
      thinking: 'low',
    }, 'fake')
    const researchOf = (config: ResolvedConfig): unknown => (JSON.parse(canonicalSettings(config)) as { profiles: Array<{ research: unknown }> }).profiles[0].research
    expect(researchOf(stated)).toEqual({
      model: 'm',
      object: 'fake',
      window: 8192,
      maxTokens: 700,
      thinking: 'low',
    })
    expect(same(stated, of(object('m'), 'fake'))).toBe(false)
    expect(same(stated, of({
      ...object('m'),
      window: 8192,
      maxTokens: 700,
      thinking: 'off',
    }, 'fake'))).toBe(false)
  })

  it('never holds the worstCase a provider object states: one that states it is the same configuration as one that does not', () => {
    const stated = of({
      ...object('m'),
      worstCase: () => 123456,
    }, 'fake')
    const unstated = of(object('m'), 'fake')
    expect(same(stated, unstated)).toBe(true)
  })

  it('never holds the room a provider object states: one that states it is the same configuration as one that does not', () => {
    const stated = of({
      ...object('m'),
      room: () => 123456,
    }, 'fake')
    const unstated = of(object('m'), 'fake')
    expect(same(stated, unstated)).toBe(true)
  })

  it('changes with a provider\'s timeoutMs or retries', () => {
    expect(same(of({ ...PROVIDER, retries: 0 }), of(PROVIDER))).toBe(false)
    expect(same(of({ ...PROVIDER, timeoutMs: 120000 }), of(PROVIDER))).toBe(false)
    expect(same(of({ ...PROVIDER, stallTimeoutMs: 300000 }), of(PROVIDER))).toBe(false)
  })

  it('moves the fingerprint when thinking is set, and keeps it when it is not', () => {
    expect(same(of({ ...PROVIDER, thinking: 'low' }), of(PROVIDER))).toBe(false)
    expect(same(of({ ...PROVIDER, thinking: 'off' }), of({ ...PROVIDER, thinking: 'low' }))).toBe(false)
    expect(same(of({ ...PROVIDER, thinking: undefined }), of(PROVIDER))).toBe(true)
  })

  it('changes with the salt', () => {
    expect(fingerprint(of(PROVIDER), SALT)).not.toBe(fingerprint(of(PROVIDER), 'b'.repeat(64)))
  })

  it.each([
    '',
    'a'.repeat(63),
    'a'.repeat(65),
    'A'.repeat(64),
    `g${'a'.repeat(63)}`,
    `${'a'.repeat(64)}\n`,
  ])('refuses the salt %j, in a message that never holds it', (salt) => {
    let thrown: unknown
    try {
      fingerprint(of(PROVIDER), salt)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(RangeError)
    expect((thrown as RangeError).message).toBe('the salt must be 64 lowercase hex digits')
  })
})

describe('canonicalSettings', () => {
  it('holds every setting a review uses, providers written out, keys sorted, and never the key', () => {
    const config = of({ ...PROVIDER, apiKey: 'sk-SECRET' })
    const text = canonicalSettings(config)
    expect(text).not.toContain('sk-SECRET')
    expect(text.startsWith('{"concurrency":"auto","maxFindings":50,"maxReviewTokens":2000000,"partTokens":32768,"profiles":[{"profile":{')).toBe(true)
    expect(text.endsWith(',"reviewTimeoutMs":1800000}')).toBe(true)
    const provider = {
      baseUrl: PROVIDER.baseUrl,
      contextTokens: 32768,
      model: 'm',
      protocol: 'openai-compatible',
    }
    // The form holds the profile as it resolves, less each lens's `relatedCode`, which a patch review never reads.
    const { lenses, ...resolved } = JSON.parse(JSON.stringify(config.profiles[0].profile))
    expect(JSON.parse(text)).toEqual({
      concurrency: 'auto',
      maxFindings: 50,
      maxReviewTokens: 2000000,
      partTokens: 32768,
      profiles: [
        {
          profile: {
            ...resolved,
            lenses: lenses.map(({ relatedCode: _asks, ...lens }: { relatedCode?: true }) => lens),
          },
          research: provider,
          voters: { reachability: provider, impact: provider, defenses: provider },
        },
      ],
      reviewTimeoutMs: 1800000,
    })
  })

  it('is the same whatever order the config writes its keys in, and sorts them at every depth', () => {
    const written = {
      model: 'm',
      protocol: 'openai-compatible',
      baseUrl: PROVIDER.baseUrl,
      contextTokens: 32768,
      headers: { 'x-a': '1', 'x-b': '2' },
      query: { alpha: 'a', beta: 'b' },
      extraBody: {
        reasoning: { effort: 'low', budget: 3 },
        seed: 7,
      },
    }
    const reversed = {
      extraBody: {
        seed: 7,
        reasoning: { budget: 3, effort: 'low' },
      },
      query: { beta: 'b', alpha: 'a' },
      headers: { 'x-b': '2', 'x-a': '1' },
      contextTokens: 32768,
      baseUrl: PROVIDER.baseUrl,
      protocol: 'openai-compatible',
      model: 'm',
    }
    expect(Object.keys(written)).not.toEqual(Object.keys(reversed))
    const policy = {
      high: { minVotes: 2 },
      medium: 'any',
      low: 'off',
    } as const
    const first = resolvedConfig({
      providers: { p: written },
      profiles: {
        security: { policy },
      },
    } as ConfigInput)
    const second = resolvedConfig({
      providers: { p: reversed },
      profiles: {
        security: {
          policy: {
            low: 'off',
            medium: 'any',
            high: { minVotes: 2 },
          },
        },
      },
    } as ConfigInput)
    expect(canonicalSettings(first)).toBe(canonicalSettings(second))
    expect(same(first, second)).toBe(true)
    const research = JSON.parse(canonicalSettings(first)).profiles[0].research
    const keysAt = (value: object): string[] => Object.keys(value)
    for (const level of [
      research,
      research.headers,
      research.query,
      research.extraBody,
      research.extraBody.reasoning,
    ]) {
      expect(keysAt(level)).toEqual(keysAt(level).sort())
    }
    expect(keysAt(research)).toEqual([
      'baseUrl',
      'contextTokens',
      'extraBody',
      'headers',
      'model',
      'protocol',
      'query',
    ])
  })

  it('never holds a key, whether the config wrote it, a variable it names or a QUORUM_* variable supplied it', () => {
    const named = resolvedConfig({
      providers: {
        p: { ...PROVIDER, apiKeyEnv: 'GW_KEY' },
      },
    }, { GW_KEY: 'sk-NAMED' })
    expect(Object.values(named.providers).some(provider => 'apiKey' in provider)).toBe(true)
    expect(canonicalSettings(named)).not.toMatch(/sk-NAMED|apiKey/)
    const voter = { QUORUM_VOTER_MODEL: 'v', QUORUM_VOTER_CONTEXT_TOKENS: '32768', QUORUM_VOTER_API_KEY: 'sk-VOTER' }
    const derived = resolvedConfig({
      providers: { p: PROVIDER },
    }, voter)
    expect(Object.values(derived.providers).some(provider => 'apiKey' in provider)).toBe(true)
    expect(canonicalSettings(derived)).not.toMatch(/sk-VOTER|apiKey/)
  })

  it('refuses a profile that names a provider the config does not hold, rather than leave a gap', () => {
    const config = of(PROVIDER)
    const broken = {
      ...config,
      profiles: [
        { ...config.profiles[0], research: 'missing' },
      ],
    }
    expect(() => canonicalSettings(broken)).toThrow(RangeError)
    expect(() => canonicalSettings({ ...config, providers: {} })).toThrow(RangeError)
  })
})

describe('a panel suite\'s fingerprint', () => {
  const FINDER = { ...PROVIDER, model: 'finder-9f3' }
  const VOTER = { ...PROVIDER, model: 'voter' }
  const OTHER = { ...PROVIDER, model: 'other' }
  /** A config of the built-in `code-review`, which holds a `doNotReport` and a `maxFindings` of its own, a finder on `finder` and voters on `voter`, `fields` over it. */
  const configured = (fields: Record<string, unknown> = {}): ResolvedConfig => resolvedConfig({
    providers: { finder: FINDER, voter: VOTER, other: OTHER },
    roles: { research: 'finder', voter: 'voter' },
    profiles: { 'code-review': {} },
    ...fields,
  } as ConfigInput)
  const panelOf = (config: ResolvedConfig): string => fingerprint(config, SALT, 'panel')
  const alike = (first: ResolvedConfig, second: ResolvedConfig): boolean => panelOf(first) === panelOf(second)
  /** The form of `config`'s panel fingerprint, as data. */
  const formOf = (config: ResolvedConfig): { profiles: Array<{ profile: Record<string, any>, voters: Record<string, unknown> }> } & Record<string, unknown> => JSON.parse(canonicalSettings(config, 'panel'))
  const codeReview = BUILT_IN.get('code-review')!
  const asData = (value: unknown): Record<string, any> => JSON.parse(JSON.stringify(value))

  it('fingerprints a panel configuration by its panel alone', () => {
    const base = configured()
    const finderOnly: Array<[string, Record<string, unknown>]> = [
      [
        'the research provider',
        {
          roles: { research: 'other', voter: 'voter' },
        },
      ],
      [
        'the research prompt',
        {
          profiles: {
            'code-review': {
              prompts: { research: 'Find other things.' },
            },
          },
        },
      ],
      [
        'the do-not-report text',
        {
          profiles: {
            'code-review': {
              doNotReport: [
                { text: 'Skip the tests.' },
              ],
            },
          },
        },
      ],
      [
        'the do-not-report text the profile starts from',
        {
          profiles: {
            'code-review': { builtInDoNotReport: false },
          },
        },
      ],
      [
        'the profile\'s maxFindings',
        {
          profiles: {
            'code-review': { maxFindings: 30 },
          },
        },
      ],
      [
        'the profile\'s paths',
        {
          profiles: {
            'code-review': {
              paths: ['src/**'],
            },
          },
        },
      ],
      [
        'maxFindings',
        { maxFindings: 30 },
      ],
      [
        'findingsCap',
        { findingsCap: 300 },
      ],
      [
        'partTokens',
        { partTokens: 4096 },
      ],
    ]
    for (const [name, fields] of finderOnly) {
      const changed = configured(fields)
      expect(alike(changed, base), `a panel fingerprint leaves out ${name}`).toBe(true)
      expect(same(changed, base), `a patch fingerprint holds ${name}`).toBe(false)
    }
  })

  it('moves a panel fingerprint with a lens\'s question, a voter, the vote template, the guidelines, the policy, exclude, send, maxReviewTokens or reviewTimeoutMs', () => {
    const base = configured()
    const panelChanges: Array<[string, Record<string, unknown>]> = [
      [
        'a lens\'s question',
        {
          profiles: {
            'code-review': {
              lenses: codeReview.lenses.map(({ id, question }, index) => ({
                id,
                question: index === 0
                  ? `${question} Say why.`
                  : question,
              })),
            },
          },
        },
      ],
      [
        'a voter',
        {
          roles: { research: 'finder', voter: 'other' },
        },
      ],
      [
        'the vote template',
        {
          profiles: {
            'code-review': {
              prompts: { vote: 'Judge {{lens.id}} of {{panel.size}}: {{lens.question}}' },
            },
          },
        },
      ],
      [
        'the guidelines',
        {
          profiles: {
            'code-review': {
              guidelines: [
                { text: 'Use parameters.' },
              ],
            },
          },
        },
      ],
      [
        'the policy',
        {
          profiles: {
            'code-review': {
              policy: {
                high: { minVotes: 2 },
              },
            },
          },
        },
      ],
      [
        'the failOn level',
        {
          profiles: {
            'code-review': { failOn: 'medium' },
          },
        },
      ],
      [
        'exclude',
        {
          exclude: ['*.lock'],
        },
      ],
      [
        'send',
        {
          send: ['src/.env'],
        },
      ],
      [
        'maxReviewTokens',
        { maxReviewTokens: 500000 },
      ],
      [
        'reviewTimeoutMs',
        { reviewTimeoutMs: 600000 },
      ],
      [
        'concurrency',
        { concurrency: 2 },
      ],
    ]
    for (const [name, fields] of panelChanges) {
      expect(alike(configured(fields), base), `a panel fingerprint moves with ${name}`).toBe(false)
    }
    expect(alike(configured({
      exclude: ['*.lock'],
    }), configured({
      exclude: ['*.md'],
    }))).toBe(false)
    expect(alike(configured({
      send: ['src/.env'],
    }), configured({
      send: ['src/.env.production'],
    }))).toBe(false)
    expect(alike(configured({ exclude: [], send: [] }), base)).toBe(true)
    expect(alike(configured({ maxReviewTokens: 2000000, reviewTimeoutMs: 1800000 }), base)).toBe(true)
  })

  it('gives one configuration a panel fingerprint unlike its patch one', () => {
    const config = configured()
    expect(panelOf(config)).toMatch(/^[0-9a-f]{64}$/)
    expect(panelOf(config)).not.toBe(fingerprint(config, SALT))
    expect(canonicalSettings(config, 'panel')).not.toBe(canonicalSettings(config))
    // The patch kind is the default, and its text and fingerprint are the ones they were.
    expect(canonicalSettings(config, 'patch')).toBe(canonicalSettings(config))
    expect(fingerprint(config, SALT, 'patch')).toBe(fingerprint(config, SALT))
    const team = resolvedConfig({
      providers: { p: PROVIDER },
      profiles: {
        team: {
          prompts: { research: 'Find style issues.', vote: 'Judge {{lens.id}}: {{lens.question}}' },
          lenses: [
            { id: 'grounded', question: 'Backed by a convention?' },
          ],
        },
      },
    } as ConfigInput)
    expect(fingerprint(team, SALT, 'patch')).toBe('a420b59732101ceda4e6e9b3645f35183a944adcb7dd11339a4ab85837a874ad')
    expect(fingerprint(team, SALT)).toBe('a420b59732101ceda4e6e9b3645f35183a944adcb7dd11339a4ab85837a874ad')
    expect(panelOf(team)).not.toBe(fingerprint(team, SALT))
  })

  it('holds the kind, the limits a judgment is made under and each profile\'s panel, and nothing of the finder', () => {
    const form = formOf(configured())
    expect(Object.keys(form)).toEqual([
      'concurrency',
      'kind',
      'maxReviewTokens',
      'profiles',
      'relatedRules',
      'reviewTimeoutMs',
    ])
    expect(form).toMatchObject({
      kind: 'panel',
      concurrency: 'auto',
      maxReviewTokens: 2000000,
      relatedRules: RELATED_RULES_VERSION,
      reviewTimeoutMs: 1800000,
    })
    expect(form.profiles).toHaveLength(1)
    expect(Object.keys(form.profiles[0])).toEqual(['profile', 'voters'])
    // A voter is its provider written out, by the lens it votes for, and the finder's is nowhere.
    expect(Object.keys(form.profiles[0].voters)).toEqual(codeReview.lenses.map(({ id }) => id).toSorted())
    for (const voter of Object.values(form.profiles[0].voters)) {
      expect(voter).toEqual({
        baseUrl: PROVIDER.baseUrl,
        contextTokens: 32768,
        model: 'voter',
        protocol: 'openai-compatible',
      })
    }
    const text = canonicalSettings(configured({
      exclude: ['*.lock'],
      send: ['src/.env'],
      findingsCap: 300,
    }), 'panel')
    expect(text).not.toMatch(/"(?:research|maxFindings|findingsCap|partTokens|doNotReport|testCoverage)":/)
    expect(text).not.toContain('finder-9f3')
    const set = formOf(configured({
      exclude: ['*.lock'],
      send: ['src/.env'],
    }))
    expect(set.exclude).toEqual(['*.lock'])
    expect(set.send).toEqual(['src/.env'])
    expect(Object.hasOwn(form, 'exclude')).toBe(false)
    expect(Object.hasOwn(form, 'send')).toBe(false)
  })

  it('fingerprints a panel configuration with its lenses\' flags and the rules\' version', () => {
    const config = of(PROVIDER)
    const text = canonicalSettings(config, 'panel')
    const form = formOf(config)
    // The built-in security profile flags two of its lenses, and the form holds them.
    expect(form.profiles[0].profile.lenses.map(({ id, relatedCode }: { id: string, relatedCode?: true }) => [id, relatedCode])).toEqual([
      ['reachability', true],
      ['impact', undefined],
      ['defenses', true],
    ])
    // The version of the rules that pick the code is one more key of the form, and it is in what the HMAC covers.
    expect(RELATED_RULES_VERSION).toMatch(/^[0-9a-f]{64}$/)
    expect(form.relatedRules).toBe(RELATED_RULES_VERSION)
    const keyed = (settings: string): string => createHmac('sha256', Buffer.from(SALT, 'hex')).update(settings).digest('hex')
    expect(panelOf(config)).toBe(keyed(text))
    expect(panelOf(config)).not.toBe(keyed(text.replace(RELATED_RULES_VERSION, 'f'.repeat(64))))
    // The same profile with no lens asking is another panel, as a vote that asks for related code is another request.
    const unflagged = resolvedConfig({
      providers: { p: PROVIDER },
      profiles: {
        security: {
          lenses: BUILT_IN.get('security')!.lenses.map(({ id, question }) => ({ id, question, relatedCode: false })),
        },
      },
    } as ConfigInput)
    expect(formOf(unflagged).relatedRules).toBe(RELATED_RULES_VERSION)
    expect(alike(unflagged, config)).toBe(false)
  })

  it('keeps a patch run as before', () => {
    const config = of(PROVIDER)
    expect(canonicalSettings(config)).not.toMatch(/relatedCode|relatedRules/)
    expect(canonicalSettings(config, 'patch')).toBe(canonicalSettings(config))
    expect(fingerprint(config, SALT)).toBe('f55669a5bb98cb55e4416cdaf20ca6aa12a3154a45df7b0cfea145478a3d81a8')
  })

  it('never holds a key, and refuses a salt as a patch fingerprint does', () => {
    const keyed = of({ ...PROVIDER, apiKey: 'sk-SECRET' })
    expect(canonicalSettings(keyed, 'panel')).not.toMatch(/sk-SECRET|apiKey/)
    expect(() => fingerprint(keyed, 'a'.repeat(63), 'panel')).toThrow(new RangeError('the salt must be 64 lowercase hex digits'))
  })

  it('names no research provider, so a config whose finder is missing has a panel form, and refuses a missing voter', () => {
    const config = of(PROVIDER)
    const unfound = {
      ...config,
      profiles: [
        { ...config.profiles[0], research: 'missing' },
      ],
    }
    expect(() => canonicalSettings(unfound)).toThrow(RangeError)
    expect(() => canonicalSettings(unfound, 'panel')).not.toThrow()
    expect(canonicalSettings(unfound, 'panel')).toBe(canonicalSettings(config, 'panel'))
    expect(() => canonicalSettings({ ...config, providers: {} }, 'panel')).toThrow(RangeError)
  })

  it.each([...BUILT_IN_IDS])('holds the built-in %s as it resolves, less the finder\'s fields', (id) => {
    const config = configured({
      profiles: { [id]: {} },
    })
    const resolved = asData(config.profiles[0].profile)
    const form = formOf(config).profiles[0].profile
    const kept = (resolved.documents ?? []).filter(({ kind }: { kind: string }) => kind !== 'do-not-report')
    const left = [
      'testCoverage',
      'doNotReport',
      'maxFindings',
      'paths',
    ]
    expect(Object.keys(form).toSorted()).toEqual(Object.keys(resolved).filter(key => !left.includes(key) && (key !== 'documents' || kept.length > 0)).toSorted())
    for (const key of Object.keys(form).filter(key => !['prompts', 'lenses', 'documents'].includes(key))) {
      expect(form[key], key).toEqual(resolved[key])
    }
    expect(form.prompts).toEqual({ vote: resolved.prompts.vote })
    expect(form.lenses).toEqual(resolved.lenses.map(({ id, question, relatedCode }: { id: string, question: string, relatedCode?: true }) => ({ id, question, relatedCode })))
    if (kept.length > 0) expect(form.documents).toEqual(kept)
  })

  it('holds a profile of the user\'s as it resolves: its guidelines and its lenses, and none of the finder\'s text', () => {
    const config = configured({
      profiles: {
        team: {
          prompts: { research: 'Find style issues.', vote: 'Judge {{lens.id}}: {{lens.question}}' },
          guidelines: [
            { text: 'Use parameters.' },
          ],
          doNotReport: [
            { text: 'Skip the tests.' },
          ],
          maxFindings: 25,
          failOn: 'medium',
          lenses: [
            { id: 'grounded', question: 'Backed by a convention?' },
            { id: 'sound', question: 'Is the code right?' },
          ],
        },
      },
    })
    const form = formOf(config).profiles[0].profile
    expect(form).toMatchObject({
      id: 'team',
      failOn: 'medium',
      prompts: { vote: 'Judge {{lens.id}}: {{lens.question}}' },
      lenses: [
        { id: 'grounded', question: 'Backed by a convention?' },
        { id: 'sound', question: 'Is the code right?' },
      ],
    })
    expect(Object.keys(form.prompts)).toEqual(['vote'])
    expect(form.documents).toHaveLength(1)
    expect(form.documents[0]).toMatchObject({ kind: 'guidelines', text: 'Use parameters.' })
    expect(canonicalSettings(config, 'panel')).toContain(documentSha256('Use parameters.'))
    expect(canonicalSettings(config, 'panel')).not.toContain('Skip the tests.')
    expect(canonicalSettings(config, 'panel')).not.toContain('Find style issues.')
    expect(Object.hasOwn(form, 'maxFindings')).toBe(false)
    expect(Object.hasOwn(form, 'doNotReport')).toBe(false)
  })

  it('leaves out the documents of a profile that are all do-not-report text, and keeps no key for them', () => {
    const form = formOf(configured({
      profiles: {
        team: {
          prompts: { research: 'Find style issues.', vote: 'Judge {{lens.id}}: {{lens.question}}' },
          doNotReport: [
            { text: 'Skip the tests.' },
          ],
          lenses: [
            { id: 'grounded', question: 'Backed by a convention?' },
          ],
        },
      },
    })).profiles[0].profile
    expect(Object.hasOwn(form, 'documents')).toBe(false)
  })

  it('holds a profile that extends a built-in one as it resolves, its lenses inherited', () => {
    const security = BUILT_IN.get('security')!
    const config = configured({
      profiles: {
        mine: {
          extends: 'security',
          policy: {
            high: { minVotes: 2 },
          },
        },
      },
    })
    const form = formOf(config).profiles[0].profile
    expect(form.id).toBe('mine')
    expect(form.lenses).toEqual(security.lenses.map(({ id, question, relatedCode }) => ({ id, question, relatedCode })))
    expect(form.prompts).toEqual({ vote: security.prompts.vote })
    expect(form.policy).toEqual(asData(config.profiles[0].profile).policy)
    expect(Object.hasOwn(form, 'base')).toBe(false)
    expect(Object.keys(formOf(config).profiles[0].voters)).toEqual(security.lenses.map(({ id }) => id).toSorted())
    // The extended profile's vote is the built-in one's, so extending it and changing nothing else leaves the voters' text alone.
    expect(alike(configured({
      profiles: {
        mine: { extends: 'security' },
      },
    }), configured({
      profiles: {
        mine: { extends: 'security', maxFindings: 30 },
      },
    }))).toBe(true)
    expect(alike(configured({
      profiles: {
        mine: { extends: 'security' },
      },
    }), configured({
      profiles: {
        mine: {
          extends: 'security',
          policy: {
            high: { minVotes: 2 },
          },
        },
      },
    }))).toBe(false)
  })

  it('holds the flags in the panel form', () => {
    const security = of(PROVIDER)
    const text = canonicalSettings(security, 'panel')
    // The two lenses of security that ask carry the flag, each once, and the lens that does not holds no key.
    expect(text.match(/"relatedCode":true/g)).toHaveLength(2)
    expect(text).not.toContain('"relatedCode":false')
    const lenses = formOf(security).profiles[0].profile.lenses as Array<Record<string, unknown>>
    expect(lenses.map(lens => [lens.id, lens.relatedCode])).toEqual([
      ['reachability', true],
      ['impact', undefined],
      ['defenses', true],
    ])
    expect(Object.hasOwn(lenses[1], 'relatedCode')).toBe(false)
    // Another profile's flags are in it too, and best-practices asks none.
    expect(canonicalSettings(configured(), 'panel').match(/"relatedCode":true/g)).toHaveLength(1)
    const practices = resolvedConfig({
      providers: { p: PROVIDER },
      profiles: { 'best-practices': {} },
    } as ConfigInput)
    expect(canonicalSettings(practices, 'panel')).not.toContain('relatedCode')
    // The flag reaches a vote, so it moves the fingerprint, where the patch form leaves it out.
    const unflagged = resolvedConfig({
      providers: { p: PROVIDER },
      profiles: {
        security: {
          lenses: BUILT_IN.get('security')!.lenses.map(({ id, question }) => ({ id, question })),
        },
      },
    } as ConfigInput)
    expect(alike(security, unflagged)).toBe(false)
    expect(fingerprint(security, SALT, 'patch')).toBe(fingerprint(unflagged, SALT, 'patch'))
    expect(canonicalSettings(unflagged, 'panel')).not.toContain('relatedCode')
    // A config that flags a lens of its own is another panel from one that does not.
    const written = (flag: boolean): ResolvedConfig => configured({
      profiles: {
        team: {
          prompts: { research: 'Find style issues.', vote: 'Judge {{lens.id}}: {{lens.question}}' },
          lenses: [
            {
              id: 'grounded',
              question: 'Backed by a convention?',
              ...flag
                ? { relatedCode: true }
                : {},
            },
          ],
        },
      },
    })
    expect(alike(written(true), written(false))).toBe(false)
    expect(alike(written(true), written(true))).toBe(true)
  })

  it('holds best-practices less its testCoverage, and a lens\'s flag, as a patch fingerprint does', () => {
    const practices = (fields: Record<string, unknown>, rest: Record<string, unknown> = {}): ResolvedConfig => resolvedConfig({
      providers: { p: PROVIDER },
      profiles: { 'best-practices': fields },
      ...rest,
    } as ConfigInput)
    const plain = practices({}, { maxScannerIssues: 9 })
    expect(canonicalSettings(plain, 'panel')).not.toContain('testCoverage')
    expect(canonicalSettings(plain, 'panel')).not.toContain('maxScannerIssues')
    expect(canonicalSettings(plain, 'panel')).toBe(canonicalSettings(practices({ testCoverage: false }), 'panel'))
    expect(canonicalSettings(plain, 'panel')).toBe(canonicalSettings(practices({}), 'panel'))
    expect(alike(plain, practices({ testCoverage: true }))).toBe(true)
    // The finder's own fields are no part of it: a best-practices that asks for 30 findings is one panel.
    expect(alike(plain, practices({ maxFindings: 30 }))).toBe(true)
    // What a vote reads still moves it.
    expect(alike(plain, practices({
      lenses: [
        { id: 'absent', question: 'Is it missing?', testCoverage: true },
      ],
    }))).toBe(false)
    const written = (flag: boolean): ResolvedConfig => practices({
      testCoverage: flag,
      lenses: [
        { id: 'absent', question: 'Is it missing?', testCoverage: flag },
      ],
    })
    expect(canonicalSettings(written(true), 'panel')).not.toContain('testCoverage')
    expect(alike(written(true), written(false))).toBe(true)
    const lenses = formOf(plain).profiles[0].profile.lenses as Array<Record<string, unknown>>
    expect(lenses.length).toBeGreaterThan(0)
    for (const lens of lenses) expect(Object.keys(lens).toSorted()).toEqual(['id', 'question'])
    // A patch fingerprint of the same configuration is the one 0.15.0 gave, as it was.
    expect(fingerprint(plain, SALT, 'patch')).toBe('c1baf4e04fe4186f4d9f8ca210e9545f886122b891d96e8dc0fe5ae64bd1a83e')
  })
})

describe('providerIdentity', () => {
  const identityOf = (provider: Record<string, unknown>, name = 'p'): string => providerIdentity(of(provider, name).providers[name])

  it('leaves out the key, timeoutMs and retries of a spec, and the bench fingerprint keeps them', () => {
    const base = identityOf(PROVIDER)
    expect(identityOf({ ...PROVIDER, timeoutMs: 120000 })).toBe(base)
    expect(identityOf({ ...PROVIDER, retries: 5 })).toBe(base)
    expect(identityOf({ ...PROVIDER, stallTimeoutMs: 300000 })).toBe(base)
    expect(identityOf({
      ...PROVIDER,
      timeoutMs: 120000,
      retries: 0,
      apiKey: 'a-secret',
    })).toBe(base)
    expect(base).not.toContain('timeoutMs')
    expect(same(of({ ...PROVIDER, timeoutMs: 120000 }), of(PROVIDER))).toBe(false)
    expect(same(of({ ...PROVIDER, stallTimeoutMs: 300000 }), of(PROVIDER))).toBe(false)
  })

  it('leaves out the timeoutMs and retries a provider object states, and keeps every other field', () => {
    const base = identityOf(object('m'), 'fake')
    expect(identityOf({
      ...object('m'),
      timeoutMs: 120000,
      stallTimeoutMs: 300000,
      retries: 4,
    }, 'fake')).toBe(base)
    expect(identityOf({
      ...object('n'),
    }, 'fake')).not.toBe(base)
    expect(identityOf({
      ...object('m'),
      window: 8192,
    }, 'fake')).not.toBe(base)
    expect(identityOf({
      ...object('m'),
      maxTokens: 700,
    }, 'fake')).not.toBe(base)
    expect(identityOf({
      ...object('m'),
      thinking: 'low',
    }, 'fake')).not.toBe(base)
    expect(identityOf(object('m'), 'other')).not.toBe(base)
  })

  it('moves the fingerprint when a configuration sets loadedWindow, and keeps the state identity', () => {
    const base = identityOf(PROVIDER)
    expect(identityOf({ ...PROVIDER, loadedWindow: 'off' })).toBe(base)
    expect(identityOf({ ...PROVIDER, loadedWindow: 'auto' })).toBe(base)
    expect(base).not.toContain('loadedWindow')
    expect(same(of({ ...PROVIDER, loadedWindow: 'off' }), of(PROVIDER))).toBe(false)
    expect(same(of({ ...PROVIDER, loadedWindow: 'auto' }), of(PROVIDER))).toBe(false)
    expect(same(of({ ...PROVIDER, loadedWindow: 'off' }), of({ ...PROVIDER, loadedWindow: 'off' }))).toBe(true)
  })

  it('moves the fingerprint when a configuration sets tokenCount, and keeps the state identity', () => {
    const counting = {
      preset: 'llamacpp',
      baseUrl: 'http://127.0.0.1:8080/v1',
      model: 'local-model',
      contextTokens: 32768,
    } as const
    const base = identityOf(PROVIDER)
    expect(identityOf({ ...PROVIDER, tokenCount: 'bytes' })).toBe(base)
    expect(identityOf({ ...counting, tokenCount: 'server' })).toBe(identityOf(counting))
    expect(base).not.toContain('tokenCount')
    expect(same(of({ ...PROVIDER, tokenCount: 'bytes' }), of(PROVIDER))).toBe(false)
    expect(same(of({ ...counting, tokenCount: 'server' }), of(counting))).toBe(false)
    expect(same(of({ ...counting, tokenCount: 'server' }), of({ ...counting, tokenCount: 'bytes' }))).toBe(false)
    expect(same(of({ ...counting, tokenCount: 'server' }), of({ ...counting, tokenCount: 'server' }))).toBe(true)
  })

  it('leaves stream out of a provider\'s identity and keeps it in the fingerprint', () => {
    const base = identityOf(PROVIDER)
    for (const stream of [true, false]) {
      expect(identityOf({ ...PROVIDER, stream }), String(stream)).toBe(base)
      expect(same(of({ ...PROVIDER, stream }), of(PROVIDER)), String(stream)).toBe(false)
    }
    expect(same(of({ ...PROVIDER, stream: true }), of({ ...PROVIDER, stream: false }))).toBe(false)
    expect(base).not.toContain('stream')
    // A provider object that states it streams is the same provider as one that states nothing: the stream decides whether a reply arrives, never what it says.
    const objectBase = identityOf(object('m'), 'fake')
    expect(identityOf({
      ...object('m'),
      streams: true,
    }, 'fake')).toBe(objectBase)
    expect(same(of({
      ...object('m'),
      streams: true,
    }, 'fake'), of(object('m'), 'fake'))).toBe(false)
    // Nor do the slots it states: they decide how many calls it takes at once, never what a reply says, and the fingerprint keeps them.
    expect(identityOf({
      ...object('m'),
      slots: 2,
    }, 'fake')).toBe(objectBase)
    expect(same(of({
      ...object('m'),
      slots: 2,
    }, 'fake'), of(object('m'), 'fake'))).toBe(false)
  })

  it.each([
    [
      'the model',
      { model: 'n' },
    ],
    [
      'the context size',
      { contextTokens: 8192 },
    ],
    [
      'the base URL',
      { baseUrl: 'https://gw.example/team-b/v1' },
    ],
    [
      'a header value',
      {
        headers: { 'x-team': 'b' },
      },
    ],
    [
      'the thinking level',
      { thinking: 'low' },
    ],
  ])('still changes with %s of a spec', (_name, change) => {
    expect(identityOf({
      ...PROVIDER,
      ...change,
    })).not.toBe(identityOf(PROVIDER))
  })
})

describe('newSalt', () => {
  it('is 64 random hex digits', () => {
    expect(newSalt()).toMatch(/^[0-9a-f]{64}$/)
    expect(newSalt()).not.toBe(newSalt())
  })
})
