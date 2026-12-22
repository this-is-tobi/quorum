import { readdirSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { Ajv } from 'ajv'
import { describe, expect, it } from 'vitest'
import { jsonWriter } from '../src/cli/view/json.ts'
import type { LineLevel } from '../src/cli/view/writer.ts'
import { panelSuiteSchema } from '../src/bench/panel.ts'
import { parseYaml } from '../src/config/load.ts'
import { INERT_TEXT_INPUTS } from '../src/core/inert-vectors.ts'
import { FUNCTION_NAME } from '../src/core/related.ts'
import { hiddenLabels, inertJson } from '../src/core/sanitize.ts'
import { publicView } from '../src/report/view.ts'
import { EVENT_SAMPLES, interrupted, longReview, providerDown, slowResearch, streamedReview, twoProfiles } from '../src/testing/events.ts'
import { providerCheck } from '../src/testing/check.ts'
import { corpusResult } from '../src/testing/github-corpus.ts'
import { blankResult, judgedResult, relatedResult, reportResult } from '../src/testing/report.ts'
import type { ResultContracts } from './contracts.ts'
import { changesWithAMinor, CONTRACTS, contractText, RESULT_CONTRACTS_FILE, resultContracts } from './contracts.ts'

const DRAFT_07 = 'http://json-schema.org/draft-07/schema#'
const RESULT_FILE = 'schema/result.schema.json'
const VIEW_FILE = 'schema/public-view.schema.json'
const PROGRESS_FILE = 'schema/progress.schema.json'
const SUITE_FILE = 'schema/panel-suite.schema.json'
const VECTORS_FILE = 'schema/inert-text.vectors.json'

type Json = Record<string, any>

const read = (file: string): string => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const published = (file: string): Json => JSON.parse(read(file)) as Json

/** What a file the review writes holds once read back: the data a saved result is. */
const saved = <T>(value: T): Json => JSON.parse(JSON.stringify(value)) as Json

/** The validator of a published file, which fails the test when the file does not compile. */
const compile = (file: string): ((data: unknown) => boolean) => new Ajv().compile(published(file))

const description = (what: string): string => `The structure of ${what} of this quorum release: a strict, draft-07 schema of its fields. Code checks the rest, which docs/95-reference/60-contracts.md lists: readResult reads ${what} whole.`

const SCHEMAS = [
  [
    RESULT_FILE,
    'quorum result',
    description('a result'),
  ],
  [
    VIEW_FILE,
    'quorum public view',
    description('a public view'),
  ],
] as const

const LINE_LEVELS: readonly LineLevel[] = [
  'warning',
  'banner',
  'estimate',
  'notice',
  'error',
]

const STRICT_AND_CODE = 'a strict, draft-07 schema of its fields. Code checks the rest, which docs/95-reference/60-contracts.md lists'

const FILES = [
  [
    PROGRESS_FILE,
    'quorum progress line',
    `One JSON line of --progress json of this quorum release, an event of the review, an event of quorum check (check:start, check:request or check:end) or a cli:line: ${STRICT_AND_CODE}.`,
  ],
  [
    SUITE_FILE,
    'quorum panel suite',
    `A panel suite's suite.yaml for quorum bench of this release: ${STRICT_AND_CODE}: quorum bench --dry-run reads a suite whole.`,
  ],
] as const

describe('the contract files', () => {
  it.each(CONTRACTS.map(contract => [contract.file, contract] as const))('%s is what bun run schema writes, byte for byte', (file, contract) => {
    expect(read(file), `${file} differs from the code: run bun run schema`).toBe(contractText(contract))
  })

  it('lists each file of schema/ once, and holds no other', () => {
    expect(readdirSync(new URL('../schema', import.meta.url)).toSorted()).toEqual(CONTRACTS.map(({ file }) => basename(file)).toSorted())
  })

  it.each(SCHEMAS)('%s is a draft-07 schema of the input side, strict, its title and description first', (file, title, text) => {
    const schema = published(file)
    expect(Object.keys(schema).slice(0, 3)).toEqual(['$schema', 'title', 'description'])
    expect(schema.$schema).toBe(DRAFT_07)
    expect(schema.title).toBe(title)
    expect(schema.description).toBe(text)
    expect(schema.additionalProperties).toBe(false)
    expect(schema.properties.meta.additionalProperties).toBe(false)
    expect(schema.properties.kept.items.additionalProperties).toBe(false)
  })

  it.each(FILES)('%s is a draft-07 schema of the input side, its title and description first', (file, title, text) => {
    const schema = JSON.parse(read(file)) as Record<string, unknown>
    expect(Object.keys(schema).slice(0, 3)).toEqual(['$schema', 'title', 'description'])
    expect(schema.$schema).toBe(DRAFT_07)
    expect(schema.title).toBe(title)
    expect(schema.description).toBe(text)
  })

  it('writes the text of a build with its hidden characters escaped and a line feed at its end', () => {
    const backslash = String.fromCharCode(0x5C)
    const text = contractText({
      file: 'x',
      build: () => ({ a: `##[${String.fromCharCode(0x202E)}` }),
    })
    expect(text).toBe(`{\n  "a": "##${backslash}u005b${backslash}u202e"\n}\n`)
  })

  it('writes every character above U+007E as an escape, one for each UTF-16 code unit, in the case inertJson uses', () => {
    const backslash = String.fromCharCode(0x5C)
    const text = contractText({
      file: 'x',
      build: () => ({ a: `~${String.fromCharCode(0xE9)}${String.fromCharCode(0x3000)}${String.fromCodePoint(0x1F600)}${String.fromCharCode(0xD800)}${String.fromCharCode(0x7F)}` }),
    })
    expect(text).toBe(`{\n  "a": "~${backslash}u00e9${backslash}u3000${backslash}ud83d${backslash}ude00${backslash}ud800${backslash}u007f"\n}\n`)
  })

  it('holds every file of the table in ASCII: every character at most U+007E, the line feeds too', () => {
    for (const { file } of CONTRACTS) {
      const above = [
        ...read(file),
      ].filter(char => char.codePointAt(0)! > 0x7E).map(char => char.codePointAt(0)!.toString(16))
      expect(above, file).toEqual([])
    }
  })
})

describe('the releases that change the schemas of a result', () => {
  const recorded = JSON.parse(read(RESULT_CONTRACTS_FILE)) as ResultContracts
  const { version } = JSON.parse(read('package.json')) as { version: string }

  it('records the schemas of a result and of its public view as they are committed', () => {
    expect(recorded, `${RESULT_CONTRACTS_FILE} differs from the code: run bun run schema`).toEqual(resultContracts(recorded, version))
    expect(Object.keys(recorded.files)).toEqual([
      RESULT_FILE,
      VIEW_FILE,
    ])
  })

  it('releases a change of them as a minor or a major, never as a patch', () => {
    expect(changesWithAMinor(recorded, version), `the schemas of a result changed after ${recorded.changedAfter}, and ${version} is a patch of it: release them as a minor, with a feat commit`).toBe(true)
  })

  it.each([
    ['the release they changed after, while the change is unreleased', '0.21.1', true],
    ['a patch', '0.21.2', false],
    ['a patch with more digits', '0.21.10', false],
    ['the next minor', '0.22.0', true],
    ['a patch of a later minor', '0.22.3', true],
    ['the next major', '1.0.0', true],
    ['a minor with fewer digits', '0.3.0', false],
  ])('tells whether a release may hold schemas that changed after 0.21.1: %s', (_, release, may) => {
    expect(changesWithAMinor({ changedAfter: '0.21.1', files: {} }, release)).toBe(may)
  })

  it('moves the release they changed after only when a schema changes', () => {
    const before = resultContracts({ changedAfter: '0.19.0', files: recorded.files }, '0.21.1')
    expect(before).toEqual({ changedAfter: '0.19.0', files: recorded.files })
    const other = {
      ...recorded.files,
      [VIEW_FILE]: '0'.repeat(64),
    }
    expect(resultContracts({ changedAfter: '0.19.0', files: other }, '0.21.1')).toEqual({ changedAfter: '0.21.1', files: recorded.files })
  })
})

describe('the published inert-text vectors', () => {
  it('writes the vectors with every hidden character escaped, so the file holds none raw', () => {
    expect(hiddenLabels(read(VECTORS_FILE).replaceAll('\n', ''))).toEqual([])
  })

  it('gives back every input exactly through JSON.parse of the file', () => {
    const file = published(VECTORS_FILE)
    expect(file.vectors.map(({ input }: Json) => input)).toEqual(INERT_TEXT_INPUTS.map(({ input }) => input))
  })
})

describe('the published schemas of a result and of its public view', () => {
  it('accept every result a review writes, and the public view of each, once Ajv has compiled every schema file', () => {
    for (const { file } of CONTRACTS.filter(contract => contract.file.endsWith('.schema.json')))
      expect(() => compile(file), file).not.toThrow()
    const result = compile(RESULT_FILE)
    const view = compile(VIEW_FILE)
    for (const written of [
      reportResult(),
      blankResult(),
      corpusResult(),
      relatedResult(),
      judgedResult(),
    ]) {
      expect(result(saved(written))).toBe(true)
      expect(view(saved(publicView(written)))).toBe(true)
    }
  })

  it('accept a result whose summary, evidence and reasoning hold each vector input, as the review writes it and as a program reads it', () => {
    const result = compile(RESULT_FILE)
    const view = compile(VIEW_FILE)
    const [verdict] = reportResult().kept
    const [vote] = verdict.votes
    for (const { name, input } of INERT_TEXT_INPUTS) {
      const text = `a ${input} c`
      const written = reportResult({
        kept: [
          {
            ...verdict,
            summary: text,
            evidence: text,
            votes: [
              {
                ...vote,
                vote: { keep: true, reasoning: text },
              },
            ],
          },
        ],
      })
      expect(saved(written).kept[0].votes[0].vote.reasoning, name).toBe(text)
      for (const document of [
        saved(written),
        JSON.parse(inertJson(written)) as Json,
      ]) {
        expect(document.kept[0].evidence, name).toBe(text)
        expect(result(document), name).toBe(true)
      }
      expect(view(saved(publicView(written))), name).toBe(true)
    }
  })

  it('holds function to FUNCTION_NAME in both published files', () => {
    for (const file of [RESULT_FILE, VIEW_FILE]) {
      const validate = compile(file)
      const document = (name?: unknown): Json => {
        const written = saved(file === RESULT_FILE
          ? reportResult()
          : publicView(reportResult()))
        if (name !== undefined) written.kept[0].function = name
        return written
      }
      expect(validate(document()), file).toBe(true)
      for (const name of [
        'serveUpload',
        '_serve',
        '$el',
        'abc',
        'x'.repeat(64),
      ]) expect(validate(document(name)), `${file} ${name}`).toBe(true)
      for (const name of [
        'ab',
        '',
        'x'.repeat(65),
        '1abc',
        'a-b',
        'a b',
        7,
        null,
      ]) expect(validate(document(name)), `${file} ${JSON.stringify(name)}`).toBe(false)
      expect(published(file).properties.kept.items.properties.function.pattern, file).toBe(FUNCTION_NAME.source)
    }
  })

  it('refuse a full result read as a view, and a view read as a full result', () => {
    const written = reportResult()
    expect(compile(VIEW_FILE)(saved(written))).toBe(false)
    expect(compile(RESULT_FILE)(saved(publicView(written)))).toBe(false)
  })

  it.each(SCHEMAS)('%s refuses an unknown key at the top, in meta and in a verdict, and a list value outside its enum', (file) => {
    const validate = compile(file)
    const document = (): Json => saved(file === RESULT_FILE
      ? reportResult()
      : publicView(reportResult()))
    expect(validate(document())).toBe(true)
    const forged: Array<[string, (value: Json) => void]> = [
      [
        'an unknown key at the top',
        (value) => { value.extra = 1 },
      ],
      [
        'an unknown key in meta',
        (value) => { value.meta.extra = 1 },
      ],
      [
        'an unknown key in a verdict',
        (value) => { value.kept[0].extra = 1 },
      ],
      [
        'a confidence outside its list',
        (value) => { value.kept[0].confidence = 'certain' },
      ],
      [
        'a flag code outside its list',
        (value) => { value.meta.flags[0].code = 'unknown' },
      ],
      [
        'a finder outside its kinds',
        (value) => { value.kept[0].foundBy.kind = 'tool' },
      ],
      [
        'a source outside its kinds',
        (value) => { value.meta.source.kind = 'unknown' },
      ],
    ]
    for (const [name, forge] of forged) {
      const value = document()
      forge(value)
      expect(validate(value), name).toBe(false)
    }
  })
})

describe('the published schema of a progress line', () => {
  /** Every line `--progress json` writes for the recorded reviews, the samples of each event, and one line of the CLI's own at each level, as the writer writes them. */
  function written(): unknown[] {
    const lines: string[] = []
    const writer = jsonWriter(line => lines.push(line))
    for (const review of [
      longReview(),
      streamedReview(),
      interrupted(),
      twoProfiles(),
      slowResearch(3),
      providerDown(),
    ]) {
      for (const { event } of review) writer.sink(event)
    }
    for (const event of Object.values(EVENT_SAMPLES)) writer.sink(event)
    for (const level of LINE_LEVELS) writer.line(level, `a ${level} line`)
    return lines.map(line => JSON.parse(line) as unknown)
  }

  /** The sample of an event type as a line holds it, a value a test may spread into a forged line. */
  const sample = (type: keyof typeof EVENT_SAMPLES): Record<string, unknown> => JSON.parse(JSON.stringify(EVENT_SAMPLES[type])) as Record<string, unknown>

  /** The sample of a call event made a lens's vote on `finding`: the samples are research calls, which name no finding. */
  const voteCall = (type: 'call:start' | 'call', finding: string): Record<string, unknown> => {
    const line = {
      ...sample(type),
      role: 'vote',
      lens: 'reachability',
      finding,
    }
    Reflect.deleteProperty(line, 'part')
    return line
  }

  it('accepts every line a --progress json review writes, through the published schema', () => {
    const validate = compile(PROGRESS_FILE)
    const lines = written()
    expect(lines.length).toBeGreaterThan(Object.keys(EVENT_SAMPLES).length + LINE_LEVELS.length)
    for (const line of lines) expect(validate(line), JSON.stringify(line)).toBe(true)
  })

  it('refuses an unknown type, an unknown key, a value outside a list, a count that is no whole number and a model past its cap', () => {
    const validate = compile(PROGRESS_FILE)
    const cliLine = {
      type: 'cli:line',
      level: 'notice',
      text: 'a line',
    }
    expect(validate(cliLine)).toBe(true)
    expect(validate({
      ...sample('call'),
      model: 'm'.repeat(100),
    })).toBe(true)
    expect(validate(voteCall('call:start', '0123456789ab'))).toBe(true)
    expect(validate(voteCall('call', '0123456789ab'))).toBe(true)
    const forged: Array<[string, unknown]> = [
      [
        'an unknown type',
        { type: 'run:paused' },
      ],
      [
        'an unknown key of an event',
        {
          ...sample('run:end'),
          extra: 1,
        },
      ],
      [
        'an unknown key of a line of the CLI',
        { ...cliLine, extra: 1 },
      ],
      [
        'a level the CLI does not write',
        { ...cliLine, level: 'debug' },
      ],
      [
        'a stage outside its list',
        {
          ...sample('stage:start'),
          stage: 'finish',
        },
      ],
      [
        'a read piece counted among the unread',
        {
          ...sample('part'),
          pieces: {
            count: 2,
            read: 1,
            unread: { reviewed: 1 },
          },
        },
      ],
      [
        'a status that is no HTTP status',
        {
          ...sample('call:retry'),
          failure: { kind: 'http', status: 600 },
        },
      ],
      [
        'a profile id that breaks its pattern',
        {
          ...sample('vote'),
          profile: 'Security',
        },
      ],
      [
        'a finding id that breaks its pattern',
        {
          ...sample('vote'),
          findingId: '0123',
        },
      ],
      [
        'a finding id of a vote call:start that breaks its pattern',
        voteCall('call:start', '0123'),
      ],
      [
        'a finding id of a vote call that breaks its pattern',
        voteCall('call', '0123'),
      ],
      [
        'a profile id of a run:start list that breaks its pattern',
        {
          ...sample('run:start'),
          profiles: ['Security'],
        },
      ],
      [
        'a profile id of a run:start record that breaks its pattern',
        {
          ...sample('run:start'),
          providers: {
            Security: {
              research: { id: 'research', model: 'research-model' },
              lenses: {},
            },
          },
        },
      ],
      [
        'a count that is no whole number',
        {
          ...sample('run:end'),
          kept: 1.5,
        },
      ],
      [
        'a negative count',
        {
          ...sample('run:end'),
          kept: -1,
        },
      ],
      [
        'a model past its cap',
        {
          ...sample('call'),
          model: 'm'.repeat(101),
        },
      ],
      [
        'a call failure of no kind',
        {
          ...sample('call'),
          failure: { kind: 'token-cap' },
        },
      ],
      [
        'an unusable reply with a status',
        {
          ...sample('call'),
          failure: { kind: 'unusable-reply', status: 500 },
        },
      ],
    ]
    for (const [name, line] of forged) expect(validate(line), name).toBe(false)
  })

  it('accepts the events of a check through the published schema, and refuses a forged one', () => {
    const validate = compile(PROGRESS_FILE)
    const record = providerCheck({
      json: 'works',
      answer: 'reply',
      limit: { outcome: 'honoured', outputTokens: 64 },
      window: {
        stated: 8192,
        discovery: { kind: 'read', window: 4096, trained: true },
      },
      count: { tokens: 40, bound: 100 },
      requests: 2,
      spent: 130.5,
      settings: { contextTokens: 4096 },
    })
    const request = {
      type: 'check:request',
      provider: 'local',
      request: 'first',
      deadlineMs: 10_000,
    }
    const events = [
      {
        type: 'check:start',
        providers: ['local', 'api'],
      },
      ...[
        'read',
        'first',
        'prompt',
        'thinking',
        'limit',
        'count',
      ].map(name => ({ ...request, request: name })),
      { type: 'check:end', check: record },
    ]
    for (const event of events) expect(validate(saved(event)), JSON.stringify(event)).toBe(true)
    const forged: Array<[string, unknown]> = [
      [
        'a check:start of no provider',
        { type: 'check:start', providers: [] },
      ],
      [
        'a first request named for its mode',
        { ...request, request: 'mode' },
      ],
      [
        'a deadline that is no whole number',
        { ...request, deadlineMs: 1.5 },
      ],
      [
        'an unknown key of a request',
        { ...request, extra: 1 },
      ],
      [
        'an unknown key of a record',
        {
          type: 'check:end',
          check: { ...record, extra: 1 },
        },
      ],
      [
        'a record with no mode',
        {
          type: 'check:end',
          check: { ...record, mode: undefined },
        },
      ],
      [
        'a setting of no value',
        {
          type: 'check:end',
          check: {
            ...record,
            settings: { thinking: 'default' },
          },
        },
      ],
      [
        'a count with no bound',
        {
          type: 'check:end',
          check: {
            ...record,
            count: { tokens: 40 },
          },
        },
      ],
      [
        'a discovery of no kind',
        {
          type: 'check:end',
          check: {
            ...record,
            window: {
              discovery: { kind: 'lost' },
            },
          },
        },
      ],
      [
        'a duration that is no whole number',
        {
          type: 'check:end',
          check: { ...record, durationMs: 1.5 },
        },
      ],
    ]
    for (const [name, line] of forged) expect(validate(saved(line)), name).toBe(false)
  })
})

/** A case of `bench/findings/suite.yaml`, as data: the keys the tests read are typed. */
type SuiteCase = Record<string, unknown> & { readonly finding: Record<string, unknown>, readonly change: Record<string, unknown> }

describe('the published schema of a panel suite', () => {
  const suite = (): Record<string, unknown> & { readonly cases: readonly SuiteCase[] } => {
    const read = parseYaml(readFileSync(new URL('../bench/findings/suite.yaml', import.meta.url), 'utf8'))
    if (!('value' in read)) throw new Error(read.problem)
    return read.value as Record<string, unknown> & { readonly cases: readonly SuiteCase[] }
  }

  it('accepts bench/findings/suite.yaml through the published schema, and refuses a case with an unknown key or no finding', () => {
    const validate = compile(SUITE_FILE)
    const whole = suite()
    expect(validate(whole)).toBe(true)
    const [first, ...others] = whole.cases
    const { finding: _finding, ...bare } = first
    const withFirst = (changed: Record<string, unknown>): unknown => ({
      ...whole,
      cases: [changed, ...others],
    })
    const forged: Array<[string, unknown]> = [
      [
        'an unknown key of a case',
        withFirst({ ...first, extra: 1 }),
      ],
      [
        'a case with no finding',
        withFirst(bare),
      ],
      [
        'an unknown key of the suite',
        { ...whole, window: 3 },
      ],
      [
        'an unknown key of a finding',
        withFirst({
          ...first,
          finding: { ...first.finding, extra: 1 },
        }),
      ],
      [
        'a kind other than panel',
        { ...whole, kind: 'patch' },
      ],
      [
        'a label that is no boolean',
        withFirst({ ...first, label: 'yes' }),
      ],
      [
        'a label source outside its list',
        withFirst({ ...first, labelSource: 'model' }),
      ],
      [
        'a line below 1',
        withFirst({
          ...first,
          finding: { ...first.finding, line: 0 },
        }),
      ],
      [
        'no case',
        { ...whole, cases: [] },
      ],
    ]
    for (const [name, value] of forged) expect(validate(value), name).toBe(false)
  })

  it('leaves a case\'s rules to code: a change that holds a range and paths passes the schema, and quorum bench refuses it', () => {
    const whole = suite()
    const [first, ...others] = whole.cases
    const both = {
      ...whole,
      cases: [
        {
          ...first,
          change: {
            ...first.change,
            paths: ['src/a.ts'],
          },
        },
        ...others,
      ],
    }
    expect(compile(SUITE_FILE)(both)).toBe(true)
    expect(panelSuiteSchema.safeParse(both).success).toBe(false)
  })
})
