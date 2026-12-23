import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { ConfigError } from '../core/errors.ts'
import type { ConfigIssue } from '../core/errors.ts'
import type { CompletionResponse, Provider } from '../core/ports.ts'
import { MAX_PROFILE_ID } from '../core/profile.ts'
import { configCodeSchema, configFileSchema, configInputSchema, configIssues, configJsonSchema, nameSnapshot, parseConfig, statedFacts, unknownName } from './schema.ts'
import type { QuorumConfigFile } from './schema.ts'

/** The issues of the ConfigError that parsing `value` with `schema` throws, each after the file name; none when it parses. */
function issuesOf(value: unknown, schema: z.ZodType = configFileSchema): readonly ConfigIssue[] {
  try {
    parseConfig(schema, value, 'q.yaml')
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError)
    return (error as ConfigError).issues
  }
  return []
}

/** One issue at `path` inside the file. */
const at = (path: string, message: string): ConfigIssue => ({ path: `q.yaml: ${path}`, message })

const RULES = 'must be unanimous, majority, any, off, false, { minVotes } or { minRatio }'
const PRESETS = 'must be one of ollama, ollama-cloud, lmstudio, llamacpp, vllm, openai, azure-openai, openrouter, groq, mistral, deepseek, together, fireworks, xai, anthropic or gemini'
const NAME = 'must match ^[a-z][a-z0-9_-]*$'
const AUTHS = 'must be bearer, x-api-key, none, inherit, login, api-key or { header, prefix }'

/** Every field of the file variant, each with a valid value. */
const FULL: QuorumConfigFile = {
  $schema: 'https://example.test/quorum.schema.json',
  version: 1,
  providers: {
    local: { preset: 'ollama', model: 'qwen3.6:27b' },
    hosted_2: {
      protocol: 'openai-compatible',
      baseUrl: 'https://gateway.example/v1',
      model: 'gpt-5',
      contextTokens: 200000,
      apiKeyEnv: 'GATEWAY_KEY',
      auth: { header: 'x-gateway-key', prefix: 'Key ' },
      headers: { 'x-team': 'review' },
      query: { 'api-version': '2026-10-01' },
      extraBody: {
        reasoning: {
          effort: 'low',
          budget: [1, null, true],
        },
      },
      structuredOutput: 'schema',
      temperature: null,
      maxTokens: 4096,
      maxTokensField: 'max_completion_tokens',
      systemPrompt: 'inline',
      stream: false,
    },
    'x-api': { preset: 'anthropic', auth: 'x-api-key', temperature: 0.2 },
    claude: {
      protocol: 'claude-code',
      model: 'sonnet',
      contextTokens: 1000000,
      apiKeyEnv: 'CLAUDE_KEY',
      auth: 'api-key',
      structuredOutput: 'prompt',
      args: ['--effort', 'high'],
    },
  },
  roles: { research: 'local', voter: 'hosted_2' },
  concurrency: 4,
  maxFindings: 50,
  maxReviewTokens: 500000,
  reviewTimeoutMs: 600000,
  strict: true,
  relatedCode: true,
  exclude: [
    'package-lock.json',
    '*.min.js',
    'vendor/**',
    '/docs/images/**',
  ],
  send: [
    'config/firebase.ts',
    'web/.env.production',
  ],
  profiles: {
    security: {},
    'review-strict': {
      extends: 'code-review',
      maxFindings: 30,
      changedLinesOnly: false,
    },
    'security-strict': {
      extends: 'security',
      gating: true,
      policy: { high: 'unanimous', medium: 'unanimous', low: 'off' },
    },
    'team-style': {
      failOn: 'none',
      roles: { research: 'local', voter: 'local' },
      prompts: {
        research: { file: './prompts/research.md' },
        vote: 'Judge from {{lens.id}}: {{lens.question}}',
      },
      guidelines: [
        { file: './guidelines/style.md' },
        { file: '/etc/team/naming.md' },
      ],
      doNotReport: [
        { file: './guidelines/skip.md' },
      ],
      builtInDoNotReport: false,
      rules: [
        {
          id: 'no-any',
          text: 'No any outside tests.',
          paths: ['src/**', '*.test.ts'],
        },
        { file: './rules/license.yaml' },
        { repository: '.quorum/rules.yaml', optional: true },
      ],
      builtInRules: false,
      requireRule: true,
      paths: ['src/**', '*.md'],
      maxFindings: 20,
      changedLinesOnly: true,
      lenses: [
        { id: 'grounded', question: 'Is it backed by a convention?' },
        {
          id: 'significant',
          question: 'Would a maintainer block on it?',
          provider: 'x-api',
          relatedCode: true,
        },
      ],
      policy: {
        high: { minVotes: 2 },
        medium: { minRatio: 0.5 },
        low: false,
      },
    },
  },
}

function provider(fields: Record<string, unknown>): unknown {
  return {
    providers: { p: fields },
  }
}
function profile(fields: Record<string, unknown>): unknown {
  return {
    profiles: { team: fields },
  }
}

/** A provider object, as a code config can hand one over. */
const fakeProvider: Provider = {
  id: 'mine',
  model: 'm',
  complete: async (): Promise<CompletionResponse> => ({ text: '{"findings":[]}', model: 'm' }),
}

describe('configFileSchema', () => {
  it('parses a config that sets every field, and returns its data', () => {
    expect(parseConfig(configFileSchema, FULL)).toEqual(FULL)
  })

  it('parses an empty config: every field is optional, since a later layer can fill it', () => {
    expect(parseConfig(configFileSchema, {})).toEqual({})
  })

  it('refuses a misleading pattern of exclude at its index, in the core\'s words, once each', () => {
    expect(issuesOf({
      exclude: [
        '*.lock',
        'vendor/',
        7,
        'a'.repeat(300),
      ],
    })).toEqual([
      at('exclude.1', 'ends with /, so it matches no file: end it with /** to match what the directory holds'),
      at('exclude.2', 'must be a string'),
      at('exclude.3', 'must be at most 256 characters long'),
    ])
  })

  it('takes send as a list of file paths, and refuses an empty one', () => {
    expect(issuesOf({
      send: ['src/.env', 'config/firebase.ts'],
    })).toEqual([])
    expect(issuesOf({ send: [] })).toEqual([])
    for (const schema of [configFileSchema, configCodeSchema, configInputSchema]) {
      expect(issuesOf({
        send: [
          'src/.env',
          '',
          7,
        ],
      }, schema)).toEqual([
        at('send.1', 'must name a file'),
        at('send.2', 'must name a file'),
      ])
      expect(issuesOf({ send: '.env' }, schema)).toEqual([
        at('send', 'must be an array'),
      ])
    }
  })

  it('refuses more than 100 patterns in the core\'s words', () => {
    expect(issuesOf({
      exclude: Array.from({ length: 101 }).fill('*.lock'),
    })).toEqual([
      at('exclude', 'must hold at most 100 patterns'),
    ])
  })

  it('takes contextTokens as a whole number of at least 1', () => {
    expect(issuesOf({
      providers: {
        local: { preset: 'ollama', model: 'q', contextTokens: 131072 },
      },
    })).toEqual([])
  })

  it('takes a provider\'s timeoutMs, stallTimeoutMs and retries in range', () => {
    for (const fields of [
      { timeoutMs: 1000, retries: 0 },
      { timeoutMs: 86_400_000, retries: 5 },
      { stallTimeoutMs: 1000 },
      { stallTimeoutMs: 86_400_000 },
    ]) {
      expect(issuesOf({
        providers: {
          local: {
            preset: 'ollama',
            model: 'q',
            contextTokens: 131072,
            ...fields,
          },
        },
      })).toEqual([])
    }
  })

  it.each<[string, string, unknown, string]>([
    [
      'stallTimeoutMs 999',
      'stallTimeoutMs',
      999,
      'must be at least 1000',
    ],
    [
      'stallTimeoutMs 86400001',
      'stallTimeoutMs',
      86_400_001,
      'must be at most 86400000',
    ],
    [
      'timeoutMs 999',
      'timeoutMs',
      999,
      'must be at least 1000',
    ],
    [
      'timeoutMs 86400001',
      'timeoutMs',
      86_400_001,
      'must be at most 86400000',
    ],
    [
      'timeoutMs 1.5',
      'timeoutMs',
      1.5,
      'must be an integer',
    ],
    [
      'retries -1',
      'retries',
      -1,
      'must be at least 0',
    ],
    [
      'retries 6',
      'retries',
      6,
      'must be at most 5',
    ],
    [
      'retries \'2\'',
      'retries',
      '2',
      'must be a number',
    ],
  ])('refuses %s', (_name, field, value, message) => {
    expect(issuesOf({
      providers: {
        local: {
          preset: 'ollama',
          model: 'q',
          contextTokens: 131072,
          [field]: value,
        },
      },
    })).toEqual([
      at(`providers.local.${field}`, message),
    ])
  })

  it('takes maxReviewTokens and reviewTimeoutMs in range', () => {
    for (const fields of [
      { maxReviewTokens: 1, reviewTimeoutMs: 1000 },
      { maxReviewTokens: 9_007_199_254_740_991, reviewTimeoutMs: 86_400_000 },
    ]) {
      expect(issuesOf(fields)).toEqual([])
    }
  })

  it.each<[string, string, unknown, string]>([
    [
      'maxReviewTokens 0',
      'maxReviewTokens',
      0,
      'must be at least 1',
    ],
    [
      'maxReviewTokens 1.5',
      'maxReviewTokens',
      1.5,
      'must be an integer',
    ],
    [
      'maxReviewTokens \'5\'',
      'maxReviewTokens',
      '5',
      'must be a number',
    ],
    [
      'reviewTimeoutMs 999',
      'reviewTimeoutMs',
      999,
      'must be at least 1000',
    ],
    [
      'reviewTimeoutMs 86400001',
      'reviewTimeoutMs',
      86_400_001,
      'must be at most 86400000',
    ],
  ])('refuses %s', (_name, field, value, message) => {
    expect(issuesOf({ [field]: value })).toEqual([
      at(field, message),
    ])
  })

  it('takes findingsCap, a whole number of at least 1', () => {
    for (const findingsCap of [1, 300, 9_007_199_254_740_991]) {
      expect(issuesOf({ findingsCap })).toEqual([])
    }
    expect(issuesOf({ findingsCap: 0 })).toEqual([
      at('findingsCap', 'must be at least 1'),
    ])
    expect(issuesOf({ findingsCap: 1.5 })).toEqual([
      at('findingsCap', 'must be an integer'),
    ])
    expect(issuesOf({ findingsCap: '300' })).toEqual([
      at('findingsCap', 'must be a number'),
    ])
  })

  it('takes maxScannerIssues as a positive integer', () => {
    for (const maxScannerIssues of [1, 50, 9_007_199_254_740_991]) {
      expect(issuesOf({ maxScannerIssues })).toEqual([])
    }
    expect(issuesOf({ maxScannerIssues: 0 })).toEqual([
      at('maxScannerIssues', 'must be at least 1'),
    ])
    expect(issuesOf({ maxScannerIssues: 1.5 })).toEqual([
      at('maxScannerIssues', 'must be an integer'),
    ])
    expect(issuesOf({ maxScannerIssues: '50' })).toEqual([
      at('maxScannerIssues', 'must be a number'),
    ])
    expect(issuesOf({ maxScannerIssues: 9_007_199_254_740_992 })).not.toEqual([])
  })

  it.each([
    'security',
    'code-review',
    'best-practices',
    'performance',
    'access-control',
    'ci-workflows',
    'llm-apps',
  ])('accepts extends: %s', (id) => {
    expect(issuesOf(profile({ extends: id }))).toEqual([])
  })

  it('refuses a profile\'s paths that are no list of patterns, each pattern at its index', () => {
    expect(issuesOf(profile({ paths: 'src/**' }))).toEqual([
      at('profiles.team.paths', 'must be an array'),
    ])
    expect(issuesOf(profile({
      paths: ['src/**', '!src/a.ts', 'dist/'],
    }))).toEqual([
      at('profiles.team.paths.1', 'holds !, which negates nothing here: list only the paths to match'),
      at('profiles.team.paths.2', 'ends with /, so it matches no file: end it with /** to match what the directory holds'),
    ])
  })

  it('refuses an extends that names no built-in profile, and a maxFindings or changedLinesOnly of the wrong shape, at the entry', () => {
    expect(issuesOf({
      profiles: {
        team: { extends: 'style' },
        'code-review': { maxFindings: 0, changedLinesOnly: 'yes' },
      },
    })).toEqual([
      at('profiles.team.extends', 'must be one of security, code-review, best-practices, performance, access-control, ci-workflows or llm-apps'),
      at('profiles.code-review.maxFindings', 'must be at least 1'),
      at('profiles.code-review.changedLinesOnly', 'must be true or false'),
    ])
    expect(issuesOf(profile({ maxFindings: 1.5 }))).toEqual([
      at('profiles.team.maxFindings', 'must be an integer'),
    ])
    expect(issuesOf(profile({ maxFindings: 20, changedLinesOnly: true }))).toEqual([])
  })

  it('takes testCoverage on a profile and on a lens as a boolean', () => {
    const lens = (fields: Record<string, unknown>): unknown => profile({
      lenses: [
        { id: 'absent', question: 'Is it missing?', ...fields },
      ],
    })
    for (const testCoverage of [true, false]) {
      expect(issuesOf(profile({ testCoverage }))).toEqual([])
      expect(issuesOf(lens({ testCoverage }))).toEqual([])
    }
    expect(issuesOf(profile({ extends: 'best-practices', testCoverage: false }))).toEqual([])
    expect(issuesOf(profile({ testCoverage: 'yes' }))).toEqual([
      at('profiles.team.testCoverage', 'must be true or false'),
    ])
    expect(issuesOf(lens({ testCoverage: 1 }))).toEqual([
      at('profiles.team.lenses.0.testCoverage', 'must be true or false'),
    ])
    const profileFields = [
      'properties',
      'profiles',
      'additionalProperties',
      'properties',
    ]
    expect(node(...profileFields, 'testCoverage')).toMatchObject({
      type: 'boolean',
      description: 'true reads the test coverage a review\'s --lcov reports give, in research and in the votes of the lenses that ask for it',
    })
    expect(node(...profileFields, 'lenses', 'items', 'properties', 'testCoverage')).toMatchObject({
      type: 'boolean',
      description: 'true gives this lens\'s votes the cited file\'s test coverage, when its profile reads it',
    })
  })

  it('reads relatedCode at the top and on a lens, and refuses a value that is no boolean', () => {
    const lens = (fields: Record<string, unknown>): unknown => profile({
      lenses: [
        { id: 'real', question: 'Is it real?', ...fields },
      ],
    })
    for (const relatedCode of [true, false]) {
      expect(issuesOf({ relatedCode })).toEqual([])
      expect(issuesOf(lens({ relatedCode }))).toEqual([])
    }
    expect(issuesOf({ relatedCode: 'yes' })).toEqual([
      at('relatedCode', 'must be true or false'),
    ])
    expect(issuesOf(lens({ relatedCode: 'yes' }))).toEqual([
      at('profiles.team.lenses.0.relatedCode', 'must be true or false'),
    ])
    expect(issuesOf({
      relatedCode: 'yes',
      ...lens({ relatedCode: 1 }) as object,
    })).toEqual([
      at('relatedCode', 'must be true or false'),
      at('profiles.team.lenses.0.relatedCode', 'must be true or false'),
    ])
  })

  it('takes a partTokens from 1024', () => {
    for (const partTokens of [1024, 9_007_199_254_740_991]) {
      expect(issuesOf({ partTokens })).toEqual([])
    }
  })

  it.each<[unknown, string]>([
    [1023, 'must be at least 1024'],
    [1.5, 'must be an integer'],
    ['32768', 'must be a number'],
  ])('refuses a partTokens of %j, at its field', (partTokens, message) => {
    expect(issuesOf({ partTokens })).toEqual([
      at('partTokens', message),
    ])
  })

  it.each<[unknown, string]>([
    [0, 'must be at least 1'],
    [1.5, 'must be an integer'],
    ['32768', 'must be a number'],
    [1_000_000_000, 'must be at most 999999999'],
  ])('refuses contextTokens %j: %s', (contextTokens, message) => {
    expect(issuesOf({
      providers: {
        local: { preset: 'ollama', model: 'q', contextTokens },
      },
    })).toEqual([
      at('providers.local.contextTokens', message),
    ])
  })

  it('stops contextTokens at 999999999 in a config file and in a code config, as the variable does', () => {
    const config = (contextTokens: number): unknown => ({
      providers: {
        local: { preset: 'ollama', model: 'q', contextTokens },
      },
    })
    expect(issuesOf(config(999_999_999))).toEqual([])
    expect(issuesOf(config(999_999_999), configCodeSchema)).toEqual([])
    expect(issuesOf(config(1_000_000_000), configCodeSchema)).toEqual([
      at('providers.local.contextTokens', 'must be at most 999999999'),
    ])
  })

  it.each<[string, unknown, ConfigIssue[]]>([
    [
      '$schema',
      { $schema: 7 },
      [
        at('$schema', 'must be a string'),
      ],
    ],
    [
      'concurrency',
      { concurrency: '4' },
      [
        at('concurrency', 'must be a number'),
      ],
    ],
    [
      'maxFindings',
      { maxFindings: true },
      [
        at('maxFindings', 'must be a number'),
      ],
    ],
    [
      'providers',
      {
        providers: ['local'],
      },
      [
        at('providers', 'must be an object'),
      ],
    ],
    [
      'a provider',
      {
        providers: { p: 'ollama' },
      },
      [
        at('providers.p', 'must be an object'),
      ],
    ],
    [
      'roles',
      { roles: 'local' },
      [
        at('roles', 'must be an object'),
      ],
    ],
    [
      'roles.voter',
      {
        roles: { voter: 1 },
      },
      [
        at('roles.voter', 'must be a string'),
      ],
    ],
    [
      'profiles',
      { profiles: 'security' },
      [
        at('profiles', 'must be an object'),
      ],
    ],
    [
      'a profile',
      {
        profiles: { team: [] },
      },
      [
        at('profiles.team', 'must be an object'),
      ],
    ],
    [
      'preset',
      provider({ preset: 1 }),
      [
        at('providers.p.preset', PRESETS),
      ],
    ],
    [
      'protocol',
      provider({ protocol: 'openai' }),
      [
        at('providers.p.protocol', 'must be one of openai-compatible, anthropic, gemini, ollama or claude-code'),
      ],
    ],
    [
      'baseUrl',
      provider({ baseUrl: 8080 }),
      [
        at('providers.p.baseUrl', 'must be a string'),
      ],
    ],
    [
      'model',
      provider({ model: null }),
      [
        at('providers.p.model', 'must be a string'),
      ],
    ],
    [
      'apiKeyEnv',
      provider({
        apiKeyEnv: ['KEY'],
      }),
      [
        at('providers.p.apiKeyEnv', 'must be a string'),
      ],
    ],
    [
      'auth',
      provider({ auth: 'basic' }),
      [
        at('providers.p.auth', AUTHS),
      ],
    ],
    [
      'auth.header',
      provider({
        auth: { header: 1 },
      }),
      [
        at('providers.p.auth.header', 'must be a string'),
      ],
    ],
    [
      'auth.prefix',
      provider({
        auth: { header: 'h', prefix: false },
      }),
      [
        at('providers.p.auth.prefix', 'must be a string'),
      ],
    ],
    [
      'headers',
      provider({ headers: 'x-team: review' }),
      [
        at('providers.p.headers', 'must be an object'),
      ],
    ],
    [
      'a header value',
      provider({
        headers: { 'x-team': 1 },
      }),
      [
        at('providers.p.headers.x-team', 'must be a string'),
      ],
    ],
    [
      'a query value',
      provider({
        query: { v: 2 },
      }),
      [
        at('providers.p.query.v', 'must be a string'),
      ],
    ],
    [
      'extraBody',
      provider({
        extraBody: [1],
      }),
      [
        at('providers.p.extraBody', 'must be an object'),
      ],
    ],
    [
      'structuredOutput',
      provider({ structuredOutput: 'xml' }),
      [
        at('providers.p.structuredOutput', 'must be one of prompt, json or schema'),
      ],
    ],
    [
      'thinking',
      provider({ thinking: 'medium' }),
      [
        at('providers.p.thinking', 'must be one of off or low'),
      ],
    ],
    [
      'loadedWindow',
      provider({ loadedWindow: 'sometimes' }),
      [
        at('providers.p.loadedWindow', 'must be one of auto or off'),
      ],
    ],
    [
      'temperature',
      provider({ temperature: '0' }),
      [
        at('providers.p.temperature', 'must be a number'),
      ],
    ],
    [
      'maxTokens',
      provider({ maxTokens: 1.5 }),
      [
        at('providers.p.maxTokens', 'must be an integer'),
      ],
    ],
    [
      'maxTokensField',
      provider({ maxTokensField: 'max_output_tokens' }),
      [
        at('providers.p.maxTokensField', 'must be one of max_tokens or max_completion_tokens'),
      ],
    ],
    [
      'systemPrompt',
      provider({ systemPrompt: 'system' }),
      [
        at('providers.p.systemPrompt', 'must be one of native or inline'),
      ],
    ],
    [
      'extends',
      profile({ extends: 'team-base' }),
      [
        at('profiles.team.extends', 'must be one of security, code-review, best-practices, performance, access-control, ci-workflows or llm-apps'),
      ],
    ],
    [
      'gating',
      profile({ gating: 'yes' }),
      [
        at('profiles.team.gating', 'must be true or false'),
      ],
    ],
    [
      'failOn',
      profile({ failOn: 'critical' }),
      [
        at('profiles.team.failOn', 'must be one of high, medium, low or none'),
      ],
    ],
    [
      'a profile\'s roles',
      profile({
        roles: { research: 2 },
      }),
      [
        at('profiles.team.roles.research', 'must be a string'),
      ],
    ],
    [
      'prompts',
      profile({ prompts: 'review it' }),
      [
        at('profiles.team.prompts', 'must be an object'),
      ],
    ],
    [
      'a prompt',
      profile({
        prompts: { research: 1 },
      }),
      [
        at('profiles.team.prompts.research', 'must be a string or { file }'),
      ],
    ],
    [
      'a prompt file',
      profile({
        prompts: {
          vote: { file: 1 },
        },
      }),
      [
        at('profiles.team.prompts.vote.file', 'must be a string'),
      ],
    ],
    [
      'lenses',
      profile({
        lenses: { id: 'a' },
      }),
      [
        at('profiles.team.lenses', 'must be an array'),
      ],
    ],
    [
      'a lens',
      profile({
        lenses: ['a'],
      }),
      [
        at('profiles.team.lenses.0', 'must be an object'),
      ],
    ],
    [
      'a lens question',
      profile({
        lenses: [
          { id: 'a', question: 1 },
        ],
      }),
      [
        at('profiles.team.lenses.0.question', 'must be a string'),
      ],
    ],
    [
      'policy',
      profile({ policy: 'strict' }),
      [
        at('profiles.team.policy', 'must be an object'),
      ],
    ],
  ])('reports a wrong type for %s at its path', (_name, value, issues) => {
    expect(issuesOf(value)).toEqual(issues)
  })

  it('reports a required field that is missing, and a number that is not finite, in words of their own', () => {
    expect(issuesOf(profile({
      lenses: [{}],
      prompts: { research: {} },
    }))).toEqual([
      at('profiles.team.prompts.research.file', 'is required'),
      at('profiles.team.lenses.0.id', 'is required'),
      at('profiles.team.lenses.0.question', 'is required'),
    ])
    expect(issuesOf(provider({
      auth: { prefix: 'Key ' },
      temperature: Number.POSITIVE_INFINITY,
    }))).toEqual([
      at('providers.p.auth.header', 'is required'),
      at('providers.p.temperature', 'must be a finite number'),
    ])
  })

  it.each<[string, unknown, string]>([
    [
      'the root',
      { colour: 'blue' },
      'colour',
    ],
    [
      'a provider',
      provider({ modle: 'm' }),
      'providers.p.modle',
    ],
    [
      'an auth header',
      provider({
        auth: { header: 'h', suffix: 'x' },
      }),
      'providers.p.auth.suffix',
    ],
    [
      'the roles',
      {
        roles: { reviewer: 'local' },
      },
      'roles.reviewer',
    ],
    [
      'a profile',
      profile({ guideline: 'be kind' }),
      'profiles.team.guideline',
    ],
    [
      'a profile\'s roles',
      profile({
        roles: { voters: 'local' },
      }),
      'profiles.team.roles.voters',
    ],
    [
      'the prompts',
      profile({
        prompts: { panel: 'x' },
      }),
      'profiles.team.prompts.panel',
    ],
    [
      'a prompt file',
      profile({
        prompts: {
          vote: { file: 'v.md', encoding: 'utf8' },
        },
      }),
      'profiles.team.prompts.vote.encoding',
    ],
    [
      'a lens',
      profile({
        lenses: [
          { id: 'a', question: 'q', weight: 2 },
        ],
      }),
      'profiles.team.lenses.0.weight',
    ],
    [
      'the policy',
      profile({
        policy: { critical: 'any' },
      }),
      'profiles.team.policy.critical',
    ],
    [
      'a minVotes rule',
      profile({
        policy: {
          high: { minVotes: 2, of: 3 },
        },
      }),
      'profiles.team.policy.high.of',
    ],
  ])('reports an unknown key in %s at its own path', (_name, value, path) => {
    expect(issuesOf(value)).toEqual([
      at(path, 'is not a known field'),
    ])
  })

  it('reports an own __proto__ key in a strict object as an unknown key, at the top level and in a provider', () => {
    expect(issuesOf(JSON.parse('{"__proto__": {"polluted": true}}'))).toEqual([
      at('__proto__', 'is not a known field'),
    ])
    expect(issuesOf(JSON.parse('{"providers": {"p": {"__proto__": {"model": "m"}}}}'))).toEqual([
      at('providers.p.__proto__', 'is not a known field'),
    ])
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('prints a key that is not a safe name as *, once for every such key of an object, since a record key is the user\'s text', () => {
    const secret = 'sk planted secret'
    expect(issuesOf({ [secret]: 1, 'other key': 2, colour: 3 })).toEqual([
      at('colour', 'is not a known field'),
      { path: 'q.yaml', message: 'holds a field that is not known' },
    ])
    expect(issuesOf({
      providers: { [secret]: {} },
    })).toEqual([
      at('providers.*', `is a key that ${NAME}`),
    ])
    expect(issuesOf(provider({
      headers: { [secret]: 1 },
    }))).toEqual([
      at('providers.p.headers.*', 'must be a string'),
    ])
    expect(issuesOf(provider({
      headers: { [`x-${'a'.repeat(63)}`]: 1 },
    }))).toEqual([
      at('providers.p.headers.*', 'must be a string'),
    ])
    expect(issuesOf(provider({
      headers: { [`x-${'a'.repeat(62)}`]: 1 },
    }))).toEqual([
      at(`providers.p.headers.x-${'a'.repeat(62)}`, 'must be a string'),
    ])
  })

  it.each<[string, unknown, ConfigIssue[]]>([
    [
      'a provider name',
      {
        providers: { Local: {} },
      },
      [
        at('providers.Local', `is a key that ${NAME}`),
      ],
    ],
    [
      'a profile id',
      {
        profiles: { 'team style': {} },
      },
      [
        at('profiles.*', `is a key that ${NAME}`),
      ],
    ],
    [
      'a role',
      {
        roles: { research: 'Local' },
      },
      [
        at('roles.research', NAME),
      ],
    ],
    [
      'a profile role',
      profile({
        roles: { voter: '1st' },
      }),
      [
        at('profiles.team.roles.voter', NAME),
      ],
    ],
    [
      'a lens id',
      profile({
        lenses: [
          { id: 'Grounded', question: 'q' },
        ],
      }),
      [
        at('profiles.team.lenses.0.id', NAME),
      ],
    ],
    [
      'a lens provider',
      profile({
        lenses: [
          { id: 'a', question: 'q', provider: 'my provider' },
        ],
      }),
      [
        at('profiles.team.lenses.0.provider', NAME),
      ],
    ],
    [
      'a variable name',
      provider({ apiKeyEnv: '1KEY' }),
      [
        at('providers.p.apiKeyEnv', 'must match ^[A-Za-z_][A-Za-z0-9_]*$'),
      ],
    ],
  ])('holds %s to its pattern', (_name, value, issues) => {
    expect(issuesOf(value)).toEqual(issues)
  })

  it('accepts names and variable names at the edges of their patterns', () => {
    expect(issuesOf({
      providers: { a: {}, 'a-b_c9': {}, constructor: {} },
      roles: { research: 'constructor' },
    })).toEqual([])
    expect(issuesOf(provider({ apiKeyEnv: '_lower_Case_9' }))).toEqual([])
  })

  it('refuses any version but 1, and says to upgrade quorum', () => {
    const message = 'must be 1, the only config version this quorum reads: upgrade quorum to read a later one'
    expect(issuesOf({ version: 2 })).toEqual([
      at('version', message),
    ])
    expect(issuesOf({ version: '1' })).toEqual([
      at('version', message),
    ])
    expect(issuesOf({ version: 1 })).toEqual([])
  })

  it.each<[string, Record<string, unknown>, ConfigIssue[]]>([
    [
      'guidelines list of 17',
      {
        guidelines: Array.from({ length: 17 }, (_, index) => ({ file: `g${index}.md` })),
      },
      [
        at('profiles.team.guidelines', 'must hold at most 16 documents'),
      ],
    ],
    [
      'do-not-report list of 17',
      {
        doNotReport: Array.from({ length: 17 }, (_, index) => ({ file: `d${index}.md` })),
      },
      [
        at('profiles.team.doNotReport', 'must hold at most 16 documents'),
      ],
    ],
    [
      'guidelines entry that holds a text, which a file config has no place for',
      {
        guidelines: [
          { text: 'Use parameters.' },
        ],
      },
      [
        at('profiles.team.guidelines.0', 'must be { file } or { repository }'),
      ],
    ],
    [
      'do-not-report entry that holds both file and another key',
      {
        doNotReport: [
          { file: 'd.md', text: 'x' },
        ],
      },
      [
        at('profiles.team.doNotReport.0.text', 'is not a known field'),
      ],
    ],
    [
      'guidelines entry that is a string',
      {
        guidelines: ['g.md'],
      },
      [
        at('profiles.team.guidelines.0', 'must be { file } or { repository }'),
      ],
    ],
    [
      'guidelines entry that is empty',
      {
        guidelines: [{}],
      },
      [
        at('profiles.team.guidelines.0', 'must be { file } or { repository }'),
      ],
    ],
    [
      'do-not-report entry that adds optional to a { file }',
      {
        doNotReport: [
          { file: 'd.md', optional: true },
        ],
      },
      [
        at('profiles.team.doNotReport.0.optional', 'is not a known field'),
      ],
    ],
    [
      'guidelines entry whose repository is no string',
      {
        guidelines: [
          { repository: 5 },
        ],
      },
      [
        at('profiles.team.guidelines.0.repository', 'must be a string'),
      ],
    ],
    [
      'do-not-report entry whose optional is no boolean',
      {
        doNotReport: [
          { repository: 'SKIP.md', optional: 'yes' },
        ],
      },
      [
        at('profiles.team.doNotReport.0.optional', 'must be true or false'),
      ],
    ],
    [
      'guidelines entry that names a file and a repository path',
      {
        guidelines: [
          { file: 'g.md', repository: 'REVIEW.md' },
        ],
      },
      [
        at('profiles.team.guidelines.0', 'must be { file } or { repository }'),
      ],
    ],
    ...[
      '/abs',
      'a//b',
      './a',
      'a/../b',
      '',
      'a/',
      'a'.repeat(4097),
    ].map((path): [string, Record<string, unknown>, ConfigIssue[]] => [
      `guidelines entry whose repository path is ${path.length > 20
        ? `${path.length} characters long`
        : JSON.stringify(path)}`,
      {
        guidelines: [
          { repository: path },
        ],
      },
      [
        at('profiles.team.guidelines.0.repository', 'must be a path of the repository: relative to its top level, /-separated, with no empty, . or .. segment, and at most 4096 characters'),
      ],
    ]),
    [
      'guidelines value that is no list',
      {
        guidelines: { file: 'g.md' },
      },
      [
        at('profiles.team.guidelines', 'must be an array'),
      ],
    ],
    [
      'builtInDoNotReport that is no boolean',
      { builtInDoNotReport: 'no' },
      [
        at('profiles.team.builtInDoNotReport', 'must be true or false'),
      ],
    ],
    [
      'rules value that is no list',
      {
        rules: { id: 'a', text: 'x' },
      },
      [
        at('profiles.team.rules', 'must be an array'),
      ],
    ],
  ])('refuses a %s', (_name, fields, issues) => {
    expect(issuesOf(profile(fields))).toEqual(issues)
    expect(issuesOf(profile(fields), configCodeSchema)).toEqual(issues)
  })

  it('takes a { repository } entry, optional or not, beside { file } ones, in a file config and a code config', () => {
    const mixed = {
      guidelines: [
        { file: 'g.md' },
        { repository: 'REVIEW.md' },
        { repository: 'docs/review/RULES.md', optional: true },
        {
          repository: 'a'.repeat(4096),
          optional: false,
        },
      ],
      doNotReport: [
        { repository: '.github/SKIP.md', optional: true },
      ],
    }
    expect(issuesOf(profile(mixed))).toEqual([])
    expect(issuesOf(profile(mixed), configCodeSchema)).toEqual([])
  })

  it('takes 16 guidelines and 16 do-not-report entries, each { file }, in a file config and a code config', () => {
    const full = {
      guidelines: Array.from({ length: 16 }, (_, index) => ({ file: `g${index}.md` })),
      doNotReport: Array.from({ length: 16 }, (_, index) => ({ file: `d${index}.md` })),
      builtInDoNotReport: true,
    }
    expect(issuesOf(profile(full))).toEqual([])
    expect(issuesOf(profile(full), configCodeSchema)).toEqual([])
    expect(issuesOf(profile({ guidelines: [], doNotReport: [] }))).toEqual([])
  })

  it.each<[string, Record<string, unknown>, ConfigIssue[]]>([
    [
      '101 entries',
      {
        rules: Array.from({ length: 101 }, (_, index) => ({ id: `r${index}`, text: 'x' })),
      },
      [
        at('profiles.team.rules', 'must hold at most 100 rules'),
      ],
    ],
    [
      'inline rule with an unknown key',
      {
        rules: [
          { id: 'no-any', text: 'x', colour: 'blue' },
        ],
      },
      [
        at('profiles.team.rules.0.colour', 'is not a known field'),
      ],
    ],
    [
      'inline rule whose id is no id',
      {
        rules: [
          { id: 'No Any', text: 'x' },
        ],
      },
      [
        at('profiles.team.rules.0.id', 'must match ^[a-z][a-z0-9._-]{0,63}$'),
      ],
    ],
    [
      'inline rule with no text',
      {
        rules: [
          { id: 'no-any' },
        ],
      },
      [
        at('profiles.team.rules.0.text', 'is required'),
      ],
    ],
    [
      'inline rule whose paths hold a pattern that negates',
      {
        rules: [
          {
            id: 'no-any',
            text: 'x',
            paths: ['src/**', '!src/a.ts'],
          },
        ],
      },
      [
        at('profiles.team.rules.0.paths.1', 'holds !, which negates nothing here: list only the paths to match'),
      ],
    ],
    [
      'entry that names a file and a repository path',
      {
        rules: [
          { file: 'r.yaml', repository: 'RULES.yaml' },
        ],
      },
      [
        at('profiles.team.rules.0', 'must be a rule, { file } or { repository }'),
      ],
    ],
    [
      'entry that adds optional to a { file }',
      {
        rules: [
          { file: 'r.yaml', optional: true },
        ],
      },
      [
        at('profiles.team.rules.0.optional', 'is not a known field'),
      ],
    ],
    [
      'entry whose repository path is no path',
      {
        rules: [
          { repository: '/abs/RULES.yaml' },
        ],
      },
      [
        at('profiles.team.rules.0.repository', 'must be a path of the repository: relative to its top level, /-separated, with no empty, . or .. segment, and at most 4096 characters'),
      ],
    ],
    [
      '17 files',
      {
        rules: Array.from({ length: 17 }, (_, index) => ({ file: `r${index}.yaml` })),
      },
      [
        at('profiles.team.rules', 'must hold at most 16 rules files'),
      ],
    ],
    [
      'builtInRules that is no boolean',
      { builtInRules: 'no' },
      [
        at('profiles.team.builtInRules', 'must be true or false'),
      ],
    ],
    [
      'requireRule that is no boolean',
      { requireRule: 'yes' },
      [
        at('profiles.team.requireRule', 'must be true or false'),
      ],
    ],
  ])('refuses a %s rules entry', (_name, fields, issues) => {
    expect(issuesOf(profile(fields))).toEqual(issues)
    expect(issuesOf(profile(fields), configCodeSchema)).toEqual(issues)
  })

  it('takes 100 inline rules, or 16 files among them, and a repository entry, optional or not, in a file config and a code config', () => {
    const inline = Array.from({ length: 100 }, (_, index) => ({ id: `r${index}`, text: 'x' }))
    expect(issuesOf(profile({ rules: inline }))).toEqual([])
    expect(issuesOf(profile({ rules: inline }), configCodeSchema)).toEqual([])
    const mixed = {
      rules: [
        ...Array.from({ length: 14 }, (_, index) => ({ file: `r${index}.yaml` })),
        { repository: 'RULES.yaml' },
        { repository: '.quorum/rules.json', optional: true },
        ...inline,
      ].slice(0, 100),
      builtInRules: true,
      requireRule: false,
    }
    expect(issuesOf(profile(mixed))).toEqual([])
    expect(issuesOf(profile(mixed), configCodeSchema)).toEqual([])
    expect(issuesOf(profile({ rules: [] }))).toEqual([])
  })

  it('refuses a lens list that is empty', () => {
    expect(issuesOf(profile({ lenses: [] }))).toEqual([
      at('profiles.team.lenses', 'must not be empty'),
    ])
  })

  it('refuses a profile of 257 lenses, and 257 profiles, each in its words', () => {
    const lens = (_: unknown, index: number): { id: string, question: string } => ({ id: `lens${index}`, question: 'Is it sound?' })
    expect(issuesOf(profile({
      lenses: Array.from({ length: 256 }, lens),
    }))).toEqual([])
    expect(issuesOf(profile({
      lenses: Array.from({ length: 257 }, lens),
    }))).toEqual([
      at('profiles.team.lenses', 'must hold at most 256 lenses'),
    ])
    const profiles = (count: number): unknown => ({
      profiles: Object.fromEntries(Array.from({ length: count }, (_, index) => [`team${index}`, {}])),
    })
    expect(issuesOf(profiles(256))).toEqual([])
    expect(issuesOf(profiles(257))).toEqual([
      at('profiles', 'must hold at most 256 profiles'),
    ])
  })

  it('refuses a profile id and a lens id of 4097 characters by their length, and never repeats either', () => {
    const id = 'a'.repeat(MAX_PROFILE_ID)
    expect(issuesOf({
      profiles: {
        [id]: {
          lenses: [
            { id, question: 'Is it sound?' },
          ],
        },
      },
    })).toEqual([])
    const long = `${id}a`
    expect(issuesOf({
      profiles: {
        [long]: {},
      },
    })).toEqual([
      at('profiles.*', 'is a key that must be at most 4096 characters, got 4097'),
    ])
    expect(issuesOf(profile({
      lenses: [
        { id: long, question: 'Is it sound?' },
      ],
    }))).toEqual([
      at('profiles.team.lenses.0.id', 'must be at most 4096 characters, got 4097'),
    ])
  })

  it.each<[string, unknown]>([
    ['unanimous', 'unanimous'],
    ['majority', 'majority'],
    ['any', 'any'],
    ['off', 'off'],
    ['false', false],
    [
      '{ minVotes: 1 }',
      { minVotes: 1 },
    ],
    [
      '{ minRatio: 1 }',
      { minRatio: 1 },
    ],
    [
      '{ minRatio: 0.01 }',
      { minRatio: 0.01 },
    ],
  ])('accepts the rule %s', (_name, rule) => {
    expect(issuesOf(profile({
      policy: { high: rule },
    }))).toEqual([])
  })

  it.each<[string, unknown, ConfigIssue]>([
    [
      'a word it does not know',
      'sometimes',
      at('profiles.team.policy.high', RULES),
    ],
    [
      'true',
      true,
      at('profiles.team.policy.high', RULES),
    ],
    [
      'both minVotes and minRatio',
      { minVotes: 1, minRatio: 0.5 },
      at('profiles.team.policy.high', RULES),
    ],
    [
      'minVotes of 0',
      { minVotes: 0 },
      at('profiles.team.policy.high.minVotes', 'must be at least 1'),
    ],
    [
      'minVotes of 1.5',
      { minVotes: 1.5 },
      at('profiles.team.policy.high.minVotes', 'must be an integer'),
    ],
    [
      'minRatio of 0',
      { minRatio: 0 },
      at('profiles.team.policy.high.minRatio', 'must be greater than 0'),
    ],
    [
      'minRatio of 1.5',
      { minRatio: 1.5 },
      at('profiles.team.policy.high.minRatio', 'must be at most 1'),
    ],
  ])('refuses the rule %s', (_name, rule, issue) => {
    expect(issuesOf(profile({
      policy: { high: rule },
    }))).toEqual([issue])
  })

  it('reports a value of a field that takes several forms by the one form it took, and by the field\'s own message when it took none or several', () => {
    expect(issuesOf(profile({
      prompts: {
        vote: { fil: 'v.md' },
      },
    }))).toEqual([
      at('profiles.team.prompts.vote.file', 'is required'),
      at('profiles.team.prompts.vote.fil', 'is not a known field'),
    ])
    expect(issuesOf(profile({
      policy: {
        high: { minVotes: 'two' },
      },
    }))).toEqual([
      at('profiles.team.policy.high.minVotes', 'must be a number'),
    ])
    expect(issuesOf(profile({
      policy: {
        high: { minVotes: 2, of: 3 },
      },
    }))).toEqual([
      at('profiles.team.policy.high.of', 'is not a known field'),
    ])
    expect(issuesOf(profile({
      policy: {
        high: { minVotes: 2, minRatio: 3 },
      },
    }))).toEqual([
      at('profiles.team.policy.high', RULES),
    ])
    expect(issuesOf(provider({
      auth: ['bearer'],
    }))).toEqual([
      at('providers.p.auth', AUTHS),
    ])
  })

  it.each<[string, unknown, ConfigIssue]>([
    [
      'concurrency of 0',
      { concurrency: 0 },
      at('concurrency', 'must be at least 1'),
    ],
    [
      'concurrency of 2.5',
      { concurrency: 2.5 },
      at('concurrency', 'must be an integer'),
    ],
    [
      'maxFindings of -1',
      { maxFindings: -1 },
      at('maxFindings', 'must be at least 1'),
    ],
    [
      'maxFindings past the safe integers',
      { maxFindings: 2 ** 53 },
      at('maxFindings', 'must be at most 9007199254740991'),
    ],
    [
      'maxTokens of 0',
      provider({ maxTokens: 0 }),
      at('providers.p.maxTokens', 'must be at least 1'),
    ],
  ])('holds a count to the bounds createQuorum checks: %s', (_name, value, issue) => {
    expect(issuesOf(value)).toEqual([issue])
  })

  it('accepts the smallest counts', () => {
    expect(issuesOf({
      concurrency: 1,
      maxFindings: 1,
      providers: {
        p: { maxTokens: 1 },
      },
    })).toEqual([])
  })

  it('reports every issue at once', () => {
    expect(issuesOf({
      version: 2,
      concurrency: 0,
      providers: {
        p: { preset: 'gpt' },
      },
    })).toEqual([
      at('version', 'must be 1, the only config version this quorum reads: upgrade quorum to read a later one'),
      at('providers.p.preset', PRESETS),
      at('concurrency', 'must be at least 1'),
    ])
  })

  it('refuses a key and a provider object, which only a code config may hold', () => {
    expect(issuesOf(provider({ preset: 'openai', apiKey: 'sk-k' }))).toEqual([
      at('providers.p.apiKey', 'is not a known field'),
    ])
    expect(issuesOf({
      providers: { p: fakeProvider },
    })).toEqual([
      at('providers.p.id', 'is not a known field'),
      at('providers.p.complete', 'is not a known field'),
    ])
  })

  it('takes a claude-code provider: its protocol, an auth mode and its args', () => {
    const cc = {
      protocol: 'claude-code',
      model: 'sonnet',
      contextTokens: 1000000,
      auth: 'login',
      structuredOutput: 'prompt',
      args: ['--effort', 'high'],
    }
    expect(parseConfig(configFileSchema, {
      providers: { cc },
    })).toEqual({
      providers: { cc },
    })
    expect(issuesOf(provider({ protocol: 'claude-code', auth: 'inherit' }))).toEqual([])
    expect(issuesOf(provider({ protocol: 'claude-code', auth: 'api-key', apiKeyEnv: 'MY_KEY' }))).toEqual([])
  })

  it('refuses a command in a YAML or JSON config, and takes one in a code config', () => {
    expect(issuesOf(provider({ protocol: 'claude-code', command: '/bin/sh' }))).toEqual([
      at('providers.p.command', 'is not a known field'),
    ])
    expect(issuesOf(provider({ protocol: 'claude-code', command: '/opt/claude/bin/claude' }), configCodeSchema)).toEqual([])
  })

  it.each<[string, unknown, ConfigIssue[]]>([
    [
      'a string',
      '--effort high',
      [
        at('providers.p.args', 'must be an array'),
      ],
    ],
    [
      'a list that holds a number',
      ['--effort', 1],
      [
        at('providers.p.args.1', 'must be a string'),
      ],
    ],
  ])('refuses args that are %s', (_, args, issues) => {
    expect(issuesOf(provider({ protocol: 'claude-code', args }))).toEqual(issues)
  })

  it('leaves the pairing of a protocol with its auth and its args to the builder, since a later layer can set the protocol', () => {
    expect(issuesOf(provider({ protocol: 'claude-code', auth: 'bearer' }))).toEqual([])
    expect(issuesOf(provider({
      protocol: 'ollama',
      auth: 'login',
      args: ['--effort', 'high'],
    }))).toEqual([])
  })

  it('repeats no value in a message', () => {
    const secret = 'sk-planted-secret'
    const values = [
      { version: secret },
      {
        $schema: [secret],
      },
      provider({
        preset: secret,
        protocol: secret,
        model: [secret],
        apiKeyEnv: secret,
        auth: secret,
        temperature: secret,
        maxTokens: secret,
      }),
      provider({
        auth: {
          header: [secret],
        },
        headers: {
          h: [secret],
        },
        query: secret,
      }),
      provider({ args: secret }),
      provider({
        args: [
          [secret],
        ],
      }),
      profile({
        extends: secret,
        gating: secret,
        failOn: secret,
        prompts: {
          research: [secret],
        },
        lenses: [
          {
            id: secret,
            question: [secret],
          },
        ],
        policy: {
          high: secret,
          medium: { minVotes: secret },
        },
      }),
      {
        roles: { research: secret },
        concurrency: secret,
        maxFindings: secret,
      },
    ]
    for (const value of values) {
      const issues = issuesOf(value)
      expect(issues.length).toBeGreaterThan(0)
      expect(JSON.stringify(issues)).not.toContain('planted')
    }
  })
})

describe('configCodeSchema', () => {
  it('accepts a key on a provider, and a provider object, which it reads once into a frozen snapshot with no prototype', () => {
    const parsed = parseConfig(configCodeSchema, {
      providers: {
        keyed: { preset: 'openai', apiKey: 'sk-k' },
        mine: fakeProvider,
      },
    })
    expect(parsed.providers?.keyed).toEqual({ preset: 'openai', apiKey: 'sk-k' })
    const mine = parsed.providers?.mine as Provider
    expect(mine).not.toBe(fakeProvider)
    expect(Object.isFrozen(mine) && Object.getPrototypeOf(mine) === null).toBe(true)
    expect(Object.keys(mine)).toEqual(['model', 'complete'])
    expect(mine.model).toBe('m')
  })

  it('accepts a provider object whose complete comes from its class, which its snapshot calls on the object itself', async () => {
    class Echo {
      readonly id = 'echo'
      readonly model = 'm'
      async complete(): Promise<CompletionResponse> {
        return { text: this.id, model: this.model }
      }
    }
    const echo = parseConfig(configCodeSchema, {
      providers: {
        echo: new Echo(),
      },
    }).providers?.echo as Provider
    expect(await echo.complete({
      system: '',
      messages: [],
      output: { name: 'x', schema: {} },
    })).toEqual({ text: 'echo', model: 'm' })
  })

  it('reads the model and the complete of a provider object once each, and nothing off the function it calls', async () => {
    const reads = { model: 0, complete: 0 }
    const object: { value?: unknown } = {}
    let calledOnObject = false
    async function complete(this: unknown): Promise<CompletionResponse> {
      calledOnObject = this === object.value
      return { text: '{}', model: 'm' }
    }
    Object.defineProperty(complete, 'call', {
      get: () => {
        throw new Error('SECRET')
      },
    })
    object.value = {
      get model() {
        reads.model += 1
        return 'm'
      },
      get complete() {
        reads.complete += 1
        return complete
      },
    }
    const snapshot = parseConfig(configCodeSchema, {
      providers: { mine: object.value },
    }).providers?.mine as Provider
    await snapshot.complete({
      system: '',
      messages: [],
      output: { name: 'x', schema: {} },
    })
    await snapshot.complete({
      system: '',
      messages: [],
      output: { name: 'x', schema: {} },
    })
    expect(reads).toEqual({ model: 1, complete: 1 })
    expect(calledOnObject).toBe(true)
  })

  it('keeps a provider object\'s stated timeoutMs and retries in its snapshot, as own data, never running a getter', () => {
    const snapshotOf = (object: unknown): Provider => parseConfig(configCodeSchema, {
      providers: { mine: object },
    }).providers?.mine as Provider
    const stated = snapshotOf({ ...fakeProvider, timeoutMs: 120_000, retries: 3 })
    expect(Object.keys(stated)).toEqual([
      'model',
      'complete',
      'timeoutMs',
      'retries',
    ])
    expect(stated).toMatchObject({ timeoutMs: 120_000, retries: 3 })
    let ran = false
    const read = snapshotOf({
      ...fakeProvider,
      timeoutMs: 120_000,
      get retries() {
        ran = true
        return 3
      },
    })
    expect(Object.keys(read)).toEqual(['model', 'complete', 'timeoutMs'])
    expect(ran).toBe(false)
  })

  it('keeps a provider object\'s stated stallTimeoutMs in its snapshot, and refuses one out of range at its field', () => {
    const snapshotOf = (object: unknown): Provider => parseConfig(configCodeSchema, {
      providers: { mine: object },
    }).providers?.mine as Provider
    expect(snapshotOf({ ...fakeProvider, stallTimeoutMs: 300_000 })).toMatchObject({ stallTimeoutMs: 300_000 })
    for (const bad of [999, 86_400_001, '300000']) {
      expect(issuesOf({
        providers: {
          mine: { ...fakeProvider, stallTimeoutMs: bad },
        },
      }, configCodeSchema)).toEqual([
        at('providers.mine.stallTimeoutMs', 'must be a whole number of milliseconds from 1000 to 86400000'),
      ])
    }
  })

  it('refuses a provider object\'s stated timeoutMs or retries out of range at its field', () => {
    expect(issuesOf({
      providers: {
        mine: { ...fakeProvider, timeoutMs: 5 },
      },
    }, configCodeSchema)).toEqual([
      at('providers.mine.timeoutMs', 'must be a whole number of milliseconds from 1000 to 518400000'),
    ])
    expect(issuesOf({
      providers: {
        mine: { ...fakeProvider, retries: 9 },
      },
    }, configCodeSchema)).toEqual([
      at('providers.mine.retries', 'must be a whole number from 0 to 5'),
    ])
  })

  it.each<[string, string, unknown, string]>([
    [
      'a timeoutMs that is a string',
      'timeoutMs',
      '1000',
      'must be a whole number of milliseconds from 1000 to 518400000',
    ],
    [
      'a retries that is NaN',
      'retries',
      Number.NaN,
      'must be a whole number from 0 to 5',
    ],
  ])('refuses a provider object with %s at its field', (_name, field, value, message) => {
    expect(issuesOf({
      providers: {
        mine: { ...fakeProvider, [field]: value },
      },
    }, configCodeSchema)).toEqual([
      at(`providers.mine.${field}`, message),
    ])
  })

  it('keeps the window, maxTokens, thinking, adapts, streams and slots a provider object states in its snapshot, and refuses one out of range', () => {
    const snapshotOf = (object: unknown): Provider => parseConfig(configCodeSchema, {
      providers: { mine: object },
    }).providers?.mine as Provider
    const stated = snapshotOf({
      ...fakeProvider,
      window: 8192,
      maxTokens: 500,
      thinking: 'low',
      adapts: { thinking: 'off', prompt: true, stream: true },
      streams: true,
      slots: 2,
    })
    expect(Object.keys(stated)).toEqual([
      'model',
      'complete',
      'window',
      'maxTokens',
      'thinking',
      'adapts',
      'streams',
      'slots',
    ])
    expect(stated).toMatchObject({
      window: 8192,
      maxTokens: 500,
      thinking: 'low',
      adapts: { thinking: 'off', prompt: true, stream: true },
      streams: true,
      slots: 2,
    })
    // The named copy and the facts read of it carry them too.
    expect(nameSnapshot('mine', stated)).toMatchObject({
      id: 'mine',
      window: 8192,
      maxTokens: 500,
      thinking: 'low',
      adapts: { thinking: 'off', prompt: true, stream: true },
      streams: true,
      slots: 2,
    })
    expect(statedFacts(stated).stated).toEqual({
      window: 8192,
      maxTokens: 500,
      thinking: 'low',
      adapts: { thinking: 'off', prompt: true, stream: true },
      streams: true,
      slots: 2,
    })
    let ran = false
    const read = snapshotOf({
      ...fakeProvider,
      window: 8192,
      get thinking() {
        ran = true
        return 'off'
      },
    })
    expect(Object.keys(read)).toEqual(['model', 'complete', 'window'])
    expect(ran).toBe(false)
    for (const [field, value, message] of [
      ['window', 0, 'must be a whole number of tokens of at least 1'],
      ['window', '8192', 'must be a whole number of tokens of at least 1'],
      ['maxTokens', 1.5, 'must be a whole number of tokens of at least 1'],
      ['thinking', 'high', 'must be default, low or off'],
      ['streams', 'yes', 'must be true'],
      ['streams', false, 'must be true'],
      ['slots', 0, 'must be a whole number of at least 1'],
      ['slots', 1.5, 'must be a whole number of at least 1'],
      ['slots', '2', 'must be a whole number of at least 1'],
      ['adapts', 'low', 'must be an object whose thinking is low or off and whose prompt and stream are true, each optional'],
      [
        'adapts',
        { thinking: 'high' },
        'must be an object whose thinking is low or off and whose prompt and stream are true, each optional',
      ],
    ] as const) {
      expect(issuesOf({
        providers: {
          mine: { ...fakeProvider, [field]: value },
        },
      }, configCodeSchema), field).toEqual([
        at(`providers.mine.${field}`, message),
      ])
    }
  })

  it('keeps a provider object\'s stated worstCase in its snapshot, calling it on the object, and refuses one that is no function', () => {
    const snapshotOf = (object: unknown): Provider => parseConfig(configCodeSchema, {
      providers: { mine: object },
    }).providers?.mine as Provider
    const request = {
      system: '',
      messages: [],
      output: { name: 'x', schema: {} },
    }
    let calls = 0
    const stated = snapshotOf({
      ...fakeProvider,
      worstCase(this: { model: string }) {
        calls += 1
        return this.model.length + 99
      },
    })
    expect(Object.keys(stated)).toEqual(['model', 'complete', 'worstCase'])
    expect(stated.worstCase?.(request)).toBe(100)
    expect(calls).toBe(1)
    expect(issuesOf({
      providers: {
        mine: { ...fakeProvider, worstCase: 5 },
      },
    }, configCodeSchema)).toEqual([
      at('providers.mine.worstCase', 'must be a function'),
    ])
    let ran = false
    const read = snapshotOf({
      ...fakeProvider,
      get worstCase() {
        ran = true
        return () => 5
      },
    })
    expect(Object.keys(read)).toEqual(['model', 'complete'])
    expect(ran).toBe(false)
  })

  it('keeps a provider object\'s stated room in its snapshot, calling it on the object, and refuses one that is no function', () => {
    const snapshotOf = (object: unknown): Provider => parseConfig(configCodeSchema, {
      providers: { mine: object },
    }).providers?.mine as Provider
    const request = {
      system: '',
      messages: [],
      output: { name: 'x', schema: {} },
    }
    let calls = 0
    const stated = snapshotOf({
      ...fakeProvider,
      room(this: { model: string }) {
        calls += 1
        return this.model.length + 99
      },
    })
    expect(Object.keys(stated)).toEqual(['model', 'complete', 'room'])
    expect(stated.room?.(request)).toBe(100)
    expect(calls).toBe(1)
    expect(issuesOf({
      providers: {
        mine: { ...fakeProvider, room: 5 },
      },
    }, configCodeSchema)).toEqual([
      at('providers.mine.room', 'must be a function'),
    ])
    let ran = false
    const read = snapshotOf({
      ...fakeProvider,
      get room() {
        ran = true
        return () => 5
      },
    })
    expect(Object.keys(read)).toEqual(['model', 'complete'])
    expect(ran).toBe(false)
  })

  it('keeps a provider object\'s stated discover in its snapshot, calling it on the object, and refuses one that is no function', async () => {
    const snapshotOf = (object: unknown): Provider => parseConfig(configCodeSchema, {
      providers: { mine: object },
    }).providers?.mine as Provider
    const signal = new AbortController().signal
    const seen: AbortSignal[] = []
    const stated = snapshotOf({
      ...fakeProvider,
      async discover(this: { model: string }, aborts: AbortSignal) {
        seen.push(aborts)
        return { kind: 'read' as const, window: this.model.length + 99 }
      },
    })
    expect(Object.keys(stated)).toEqual(['model', 'complete', 'discover'])
    expect(await stated.discover?.(signal)).toEqual({ kind: 'read', window: 100 })
    expect(seen).toEqual([signal])
    expect(Object.keys(nameSnapshot('mine', stated) as object)).toEqual(['id', 'model', 'complete', 'discover'])
    expect(issuesOf({
      providers: {
        mine: { ...fakeProvider, discover: 5 },
      },
    }, configCodeSchema)).toEqual([
      at('providers.mine.discover', 'must be a function'),
    ])
    let ran = false
    const read = snapshotOf({
      ...fakeProvider,
      get discover() {
        ran = true
        return async () => ({ kind: 'read' as const })
      },
    })
    expect(Object.keys(read)).toEqual(['model', 'complete'])
    expect(ran).toBe(false)
  })

  it('keeps a provider object\'s counts as a function the snapshot calls on the object', async () => {
    const snapshotOf = (object: unknown): Provider => parseConfig(configCodeSchema, {
      providers: { mine: object },
    }).providers?.mine as Provider
    const seen: unknown[] = []
    const stated = snapshotOf({
      ...fakeProvider,
      async counts(this: { model: string }, request: unknown) {
        seen.push(request)
        return this.model.length + 99
      },
    })
    expect(Object.keys(stated)).toEqual(['model', 'complete', 'counts'])
    const request = { instructions: 'i', blocks: [] } as never
    expect(await stated.counts?.(request)).toBe(100)
    expect(seen).toEqual([request])
    expect(Object.keys(nameSnapshot('mine', stated) as object)).toEqual(['id', 'model', 'complete', 'counts'])
    expect(issuesOf({
      providers: {
        mine: { ...fakeProvider, counts: 5 },
      },
    }, configCodeSchema)).toEqual([
      at('providers.mine.counts', 'must be a function'),
    ])
    let ran = false
    const read = snapshotOf({
      ...fakeProvider,
      get counts() {
        ran = true
        return async () => 1
      },
    })
    expect(Object.keys(read)).toEqual(['model', 'complete'])
    expect(ran).toBe(false)
  })

  it('accepts tokenCount bytes or server on a provider, and refuses another value', () => {
    for (const tokenCount of ['bytes', 'server']) {
      expect(parseConfig(configFileSchema, {
        providers: {
          p: { preset: 'llamacpp', tokenCount },
        },
      })).toEqual({
        providers: {
          p: { preset: 'llamacpp', tokenCount },
        },
      })
      expect(parseConfig(configCodeSchema, {
        providers: {
          p: { preset: 'llamacpp', tokenCount },
        },
      }).providers?.p).toEqual({ preset: 'llamacpp', tokenCount })
    }
    for (const tokenCount of ['auto', true, 0, null]) {
      expect(issuesOf({
        providers: {
          p: { tokenCount },
        },
      })).toHaveLength(1)
    }
    expect(issuesOf({
      providers: {
        p: { tokenCount: 'auto' },
      },
    })).toEqual([
      at('providers.p.tokenCount', 'must be one of bytes or server'),
    ])
  })

  it('accepts loadedWindow auto or off on a provider, and refuses another value', () => {
    for (const loadedWindow of ['auto', 'off']) {
      expect(parseConfig(configFileSchema, {
        providers: {
          p: { preset: 'llamacpp', loadedWindow },
        },
      })).toEqual({
        providers: {
          p: { preset: 'llamacpp', loadedWindow },
        },
      })
      expect(parseConfig(configCodeSchema, {
        providers: {
          p: { preset: 'llamacpp', loadedWindow },
        },
      }).providers?.p).toEqual({ preset: 'llamacpp', loadedWindow })
    }
    for (const loadedWindow of ['on', true, 0, null]) {
      expect(issuesOf({
        providers: {
          p: { loadedWindow },
        },
      })).toHaveLength(1)
    }
    expect(issuesOf({
      providers: {
        p: { loadedWindow: 'on' },
      },
    })).toEqual([
      at('providers.p.loadedWindow', 'must be one of auto or off'),
    ])
  })

  it('reads a provider object whose stated timeoutMs is refused once, never offering it to the settings form', () => {
    const reads = { model: 0, retries: 0, preset: 0 }
    const object = {
      complete: fakeProvider.complete,
      timeoutMs: 5,
      get model() {
        reads.model += 1
        return 'm'
      },
      get retries() {
        reads.retries += 1
        return 3
      },
      get preset() {
        reads.preset += 1
        return 'ollama'
      },
    }
    expect(issuesOf({
      providers: { mine: object },
    }, configCodeSchema)).toEqual([
      at('providers.mine.timeoutMs', 'must be a whole number of milliseconds from 1000 to 518400000'),
    ])
    expect(reads).toEqual({ model: 1, retries: 0, preset: 0 })
  })

  it('reports a provider\'s settings at their field, and a value that is neither form at the entry', () => {
    expect(issuesOf({
      providers: {
        p: { preset: 'gpt', apiKey: 1 },
      },
    }, configCodeSchema)).toEqual([
      at('providers.p.preset', PRESETS),
      at('providers.p.apiKey', 'must be a string'),
    ])
    expect(issuesOf({
      providers: {
        p: { maxTokens: 0 },
      },
    }, configCodeSchema)).toEqual([
      at('providers.p.maxTokens', 'must be at least 1'),
    ])
    expect(issuesOf({
      providers: {
        p: { complete: 'not a function' },
      },
    }, configCodeSchema)).toEqual([
      at('providers.p.complete', 'is not a known field'),
    ])
    expect(issuesOf({
      providers: { p: 'openai' },
    }, configCodeSchema)).toEqual([
      at('providers.p', 'must be the settings of a provider, or an object whose complete is a function'),
    ])
  })

  it('reports a value in extraBody that is no JSON value, which only code can hand over', () => {
    expect(issuesOf({
      providers: {
        p: {
          extraBody: {
            think: () => false,
          },
        },
      },
    }, configCodeSchema)).toEqual([
      at('providers.p.extraBody.think', 'matches none of the forms it can take'),
    ])
  })

  it('checks every other field as the file variant does', () => {
    expect(issuesOf({
      version: 2,
      colour: 1,
      profiles: {
        team: { lenses: [] },
      },
    }, configCodeSchema)).toEqual(issuesOf({
      version: 2,
      colour: 1,
      profiles: {
        team: { lenses: [] },
      },
    }))
  })
})

describe('configInputSchema', () => {
  it('takes a prompt as a string only, since a program\'s config is read from no file', () => {
    expect(issuesOf({
      profiles: {
        team: {
          prompts: {
            research: { file: 'r.md' },
          },
        },
      },
    }, configInputSchema)).toEqual([
      at('profiles.team.prompts.research', 'must be a string'),
    ])
    expect(parseConfig(configInputSchema, {
      providers: {
        mine: fakeProvider,
        key: { preset: 'openai', apiKey: 'sk-k' },
      },
      profiles: {
        team: {
          prompts: { research: 'Find it.' },
        },
      },
    })).toEqual({
      providers: {
        mine: {
          model: 'm',
          complete: expect.any(Function),
        },
        key: { preset: 'openai', apiKey: 'sk-k' },
      },
      profiles: {
        team: {
          prompts: { research: 'Find it.' },
        },
      },
    })
  })

  it('takes a document as { text } only, since a program\'s config is read from no file', () => {
    const entry = (fields: Record<string, unknown>): unknown => ({
      profiles: {
        team: {
          guidelines: [fields],
          doNotReport: [fields],
        },
      },
    })
    expect(issuesOf(entry({ text: 'Use parameters.' }), configInputSchema)).toEqual([])
    expect(issuesOf(entry({ file: 'g.md' }), configInputSchema)).toEqual([
      at('profiles.team.guidelines.0', 'must be { text } or { repository }'),
      at('profiles.team.doNotReport.0', 'must be { text } or { repository }'),
    ])
    // A document of the repository is read at the commit of a review, so a program hands it over as the entry itself.
    expect(issuesOf(entry({ repository: 'REVIEW.md', optional: true }), configInputSchema)).toEqual([])
    expect(issuesOf(entry({ repository: '/abs' }), configInputSchema)).toEqual([
      at('profiles.team.guidelines.0.repository', 'must be a path of the repository: relative to its top level, /-separated, with no empty, . or .. segment, and at most 4096 characters'),
      at('profiles.team.doNotReport.0.repository', 'must be a path of the repository: relative to its top level, /-separated, with no empty, . or .. segment, and at most 4096 characters'),
    ])
    expect(issuesOf(entry({ text: 7 }), configInputSchema)).toEqual([
      at('profiles.team.guidelines.0.text', 'must be a string'),
      at('profiles.team.doNotReport.0.text', 'must be a string'),
    ])
    expect(issuesOf({
      profiles: {
        team: {
          guidelines: Array.from({ length: 17 }, () => ({ text: 'x' })),
        },
      },
    }, configInputSchema)).toEqual([
      at('profiles.team.guidelines', 'must hold at most 16 documents'),
    ])
  })

  it('takes a rules file as { text, format } only, an inline rule and a repository entry as the file variants do', () => {
    const entry = (fields: Record<string, unknown>): unknown => ({
      profiles: {
        team: {
          rules: [fields],
        },
      },
    })
    expect(issuesOf(entry({ text: '- id: a\n  text: x\n', format: 'yaml' }), configInputSchema)).toEqual([])
    expect(issuesOf(entry({ text: '[]', format: 'json' }), configInputSchema)).toEqual([])
    expect(issuesOf(entry({
      id: 'no-any',
      text: 'x',
      paths: ['src/**'],
    }), configInputSchema)).toEqual([])
    expect(issuesOf(entry({ repository: 'RULES.yaml', optional: true }), configInputSchema)).toEqual([])
    expect(issuesOf(entry({ file: 'r.yaml' }), configInputSchema)).toEqual([
      at('profiles.team.rules.0', 'must be a rule, { text, format } or { repository }'),
    ])
    expect(issuesOf(entry({ text: 'x', format: 'toml' }), configInputSchema)).toEqual([
      at('profiles.team.rules.0.format', 'must be one of yaml or json'),
    ])
    expect(issuesOf(entry({ text: 'x' }), configInputSchema)).toEqual([
      at('profiles.team.rules.0', 'must be a rule, { text, format } or { repository }'),
    ])
    expect(issuesOf({
      profiles: {
        team: {
          rules: Array.from({ length: 17 }, () => ({ text: '[]', format: 'json' })),
        },
      },
    }, configInputSchema)).toEqual([
      at('profiles.team.rules', 'must hold at most 16 rules files'),
    ])
  })
})

describe('unknownName', () => {
  it('suggests a defined name one or two edits away, the first on a tie', () => {
    expect(unknownName('roles.voter', 'provider', 'claud', ['local', 'claude'])).toEqual({ path: 'roles.voter', message: 'unknown provider "claud" (did you mean "claude"?)' })
    expect(unknownName('p', 'provider', 'mian', ['main'])).toEqual({ path: 'p', message: 'unknown provider "mian" (did you mean "main"?)' })
    expect(unknownName('p', 'provider', 'ab', ['ac', 'ad'])).toEqual({ path: 'p', message: 'unknown provider "ab" (did you mean "ac"?)' })
  })

  it('lists the defined names when none is close', () => {
    expect(unknownName('QUORUM_PROFILES', 'profile', 'style', ['team-style', 'security'])).toEqual({ path: 'QUORUM_PROFILES', message: 'unknown profile "style": the profiles are team-style and security' })
  })

  it('never repeats a name that is not a safe name, nor lists one', () => {
    const long = `sk-${'a'.repeat(70)}`
    expect(unknownName('roles.research', 'provider', long, ['local', long])).toEqual({ path: 'roles.research', message: 'names an unknown provider: the providers are local and *' })
  })
})

describe('configIssues', () => {
  it('turns the issues of a plain safeParse into issues, one per unknown key, never naming a key that is not a safe name', () => {
    const result = configFileSchema.safeParse({
      colour: 1,
      [String.fromCharCode(0x200B)]: 2,
      providers: {
        p: { modle: 'm' },
      },
    })
    expect(result.success).toBe(false)
    expect(configIssues(result.error!)).toEqual([
      { path: 'providers.p.modle', message: 'is not a known field' },
      { path: 'colour', message: 'is not a known field' },
      { path: '', message: 'holds a field that is not known' },
    ])
  })

  it('puts the prefix and a colon before every path, and the prefix alone for the root', () => {
    const result = configFileSchema.safeParse({ colour: 1, 'a b': 2 })
    expect(configIssues(result.error!, 'q.json')).toEqual([
      { path: 'q.json: colour', message: 'is not a known field' },
      { path: 'q.json', message: 'holds a field that is not known' },
    ])
  })
})

/** The node of the generated JSON Schema at `keys`. */
function node(...keys: string[]): unknown {
  return keys.reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], configJsonSchema())
}

/** The path of every property of a JSON Schema node, at any depth, that has no description. */
function undescribed(value: unknown, path: string): string[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => undescribed(item, `${path}.${index}`))
  if (typeof value !== 'object' || value === null) return []
  const record = value as Record<string, unknown>
  const own = typeof record.properties === 'object' && record.properties !== null
    ? Object.entries(record.properties).filter(([, field]) => typeof (field as Record<string, unknown>).description !== 'string').map(([name]) => `${path}.properties.${name}`)
    : []
  return [
    ...own,
    ...Object.entries(record).flatMap(([key, field]) => undescribed(field, `${path}.${key}`)),
  ]
}

describe('configJsonSchema', () => {
  it('is a draft-07 schema that requires no field of the root', () => {
    expect(node('$schema')).toBe('http://json-schema.org/draft-07/schema#')
    expect(node('type')).toBe('object')
    expect(node('required')).toBeUndefined()
  })

  it('refuses a key it does not know on the root, a provider and a profile', () => {
    expect(node('additionalProperties')).toBe(false)
    expect(node('properties', 'providers', 'additionalProperties', 'additionalProperties')).toBe(false)
    expect(node('properties', 'profiles', 'additionalProperties', 'additionalProperties')).toBe(false)
  })

  it('holds the names of providers and the ids of profiles and lenses to the name pattern, and an id to 4096 characters', () => {
    expect(node('properties', 'providers', 'propertyNames')).toEqual({ type: 'string', pattern: '^[a-z][a-z0-9_-]*$' })
    expect(node('properties', 'profiles', 'propertyNames')).toEqual({ type: 'string', maxLength: 4096, pattern: '^[a-z][a-z0-9_-]*$' })
    expect(node('properties', 'profiles', 'additionalProperties', 'properties', 'lenses', 'items', 'properties', 'id')).toMatchObject({ type: 'string', maxLength: 4096, pattern: '^[a-z][a-z0-9_-]*$' })
  })

  it('describes every field, for an editor to show, and offers no key field', () => {
    expect(undescribed(configJsonSchema(), '#')).toEqual([])
    expect(Object.keys(node('properties', 'providers', 'additionalProperties', 'properties') as object)).not.toContain('apiKey')
  })

  it('names args in the JSON Schema, and never command', () => {
    const fields = Object.keys(node('properties', 'providers', 'additionalProperties', 'properties') as object)
    expect(fields).toContain('args')
    expect(fields).not.toContain('command')
  })

  it('advertises the bounds of contextTokens, 1 to 999999999, as the variable takes them', () => {
    expect(node('properties', 'providers', 'additionalProperties', 'properties', 'contextTokens')).toMatchObject({ type: 'integer', minimum: 1, maximum: 999_999_999 })
  })

  it('advertises thinking as off or low, described', () => {
    expect(node('properties', 'providers', 'additionalProperties', 'properties', 'thinking')).toMatchObject({
      type: 'string',
      enum: ['off', 'low'],
      description: 'The model\'s thinking: off or low; unset, the server\'s default, which quorum lowers by itself when a reply runs out of room while reasoning',
    })
  })

  it('advertises loadedWindow as auto or off, described', () => {
    expect(node('properties', 'providers', 'additionalProperties', 'properties', 'loadedWindow')).toMatchObject({
      type: 'string',
      enum: ['auto', 'off'],
      description: expect.stringContaining('the lesser of it and contextTokens'),
    })
  })

  it('advertises tokenCount as bytes or server, described', () => {
    expect(node('properties', 'providers', 'additionalProperties', 'properties', 'tokenCount')).toMatchObject({
      type: 'string',
      enum: ['bytes', 'server'],
      description: expect.stringContaining('the byte bound refuses'),
    })
  })

  it('advertises failOn as one of four levels', () => {
    expect(node('properties', 'profiles', 'additionalProperties', 'properties', 'failOn')).toMatchObject({
      type: 'string',
      enum: ['high', 'medium', 'low', 'none'],
    })
  })

  it('advertises send as a list of described, non-empty strings', () => {
    expect(node('properties', 'send')).toMatchObject({
      type: 'array',
      items: { type: 'string', minLength: 1 },
    })
  })

  it('advertises exclude as at most 100 described strings', () => {
    expect(node('properties', 'exclude')).toMatchObject({
      type: 'array',
      maxItems: 100,
      items: { type: 'string' },
    })
  })

  it('advertises guidelines and doNotReport as at most 16 described entries, each a { file } or a { repository } with optional, and builtInDoNotReport as a boolean', () => {
    const profile = [
      'properties',
      'profiles',
      'additionalProperties',
      'properties',
    ]
    for (const field of ['guidelines', 'doNotReport']) {
      expect(node(...profile, field)).toMatchObject({
        type: 'array',
        maxItems: 16,
        items: {
          anyOf: [
            {
              type: 'object',
              properties: {
                file: { type: 'string' },
              },
              required: ['file'],
              additionalProperties: false,
            },
            {
              type: 'object',
              properties: {
                repository: { type: 'string' },
                optional: { type: 'boolean' },
              },
              required: ['repository'],
              additionalProperties: false,
            },
          ],
        },
      })
    }
    expect(node(...profile, 'builtInDoNotReport')).toMatchObject({ type: 'boolean' })
  })

  it('advertises rules as at most 100 described entries, each an inline rule, a { file } or a { repository } with optional, and builtInRules and requireRule as booleans', () => {
    const profile = [
      'properties',
      'profiles',
      'additionalProperties',
      'properties',
    ]
    expect(node(...profile, 'rules')).toMatchObject({
      type: 'array',
      maxItems: 100,
      items: {
        anyOf: [
          {
            type: 'object',
            properties: {
              id: { type: 'string', pattern: '^[a-z][a-z0-9._-]{0,63}$' },
              text: { type: 'string' },
              paths: {
                type: 'array',
                items: { type: 'string' },
              },
            },
            required: ['id', 'text'],
            additionalProperties: false,
          },
          {
            type: 'object',
            properties: {
              file: { type: 'string' },
            },
            required: ['file'],
            additionalProperties: false,
          },
          {
            type: 'object',
            properties: {
              repository: { type: 'string' },
              optional: { type: 'boolean' },
            },
            required: ['repository'],
            additionalProperties: false,
          },
        ],
      },
    })
    expect(node(...profile, 'builtInRules')).toMatchObject({ type: 'boolean' })
    expect(node(...profile, 'requireRule')).toMatchObject({ type: 'boolean' })
  })

  it('writes both fields into the JSON Schema', () => {
    const top = {
      type: 'boolean',
      description: 'true gives the votes of the lenses that ask the code of the repository outside the diff that a finding\'s cited row names, read at a commit quorum resolves; off when unset',
    }
    const lens = {
      type: 'boolean',
      description: 'true gives this lens\'s votes related code, when the review reads it',
    }
    const lensFields = [
      'properties',
      'profiles',
      'additionalProperties',
      'properties',
      'lenses',
      'items',
      'properties',
      'relatedCode',
    ]
    expect(node('properties', 'relatedCode')).toEqual(top)
    expect(node(...lensFields)).toEqual(lens)
    // The editor reads the committed file, which holds both as the zod schema writes them.
    const committed = JSON.parse(readFileSync(new URL('../../schema/quorum.schema.json', import.meta.url), 'utf8')) as unknown
    const read = (...keys: string[]): unknown => keys.reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], committed)
    expect(read('properties', 'relatedCode')).toEqual(top)
    expect(read(...lensFields)).toEqual(lens)
  })
})
