import { readdirSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { Ajv } from 'ajv'
import { describe, expect, it } from 'vitest'
import { inertJson } from '../src/core/sanitize.ts'
import { publicView } from '../src/report/view.ts'
import { corpusResult } from '../src/testing/github-corpus.ts'
import { blankResult, judgedResult, relatedResult, reportResult } from '../src/testing/report.ts'
import { CONTRACTS, contractText } from './contracts.ts'

const DRAFT_07 = 'http://json-schema.org/draft-07/schema#'
const RESULT_FILE = 'schema/result.schema.json'
const VIEW_FILE = 'schema/public-view.schema.json'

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

  it('writes the text of a build with its hidden characters escaped and a line feed at its end', () => {
    const backslash = String.fromCharCode(0x5C)
    const text = contractText({
      file: 'x',
      build: () => ({ a: `##[${String.fromCharCode(0x202E)}` }),
    })
    expect(text).toBe(`{\n  "a": "##${backslash}u005b${backslash}u202e"\n}\n`)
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
    const hidden = [
      String.fromCharCode(0x1B),
      String.fromCharCode(0x9B),
      String.fromCharCode(0x202E),
      String.fromCodePoint(0xE0041),
      String.fromCharCode(0xD800),
      String.fromCharCode(0x2028),
      '##[',
    ]
    const text = `a ${hidden.join(' b ')} c`
    const [verdict] = reportResult().kept
    const [vote] = verdict.votes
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
    expect(saved(written).kept[0].votes[0].vote.reasoning).toBe(text)
    const result = compile(RESULT_FILE)
    const view = compile(VIEW_FILE)
    for (const document of [
      saved(written),
      JSON.parse(inertJson(written)) as Json,
    ]) {
      expect(document.kept[0].evidence).toBe(text)
      expect(result(document)).toBe(true)
    }
    expect(view(saved(publicView(written)))).toBe(true)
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
