import { describe, expect, it } from 'vitest'
import { INERT_TEXT_FORMAT, INERT_TEXT_INPUTS, inertTextVectors, VECTOR_CODE_POINTS } from './inert-vectors.ts'
import { HIDDEN_CLASS, inertLine, inertPlain, showHidden } from './sanitize.ts'

/** A string of the code points, built in code: no hidden character is written in this file. */
const cp = (...points: number[]): string => String.fromCodePoint(...points)

const NAMES = [
  'plain',
  'bidi-override',
  'bidi-isolates',
  'zero-width',
  'byte-order-mark',
  'c0-controls',
  'c1-control',
  'delete',
  'line-separators',
  'tag-characters',
  'variation-selector',
  'soft-hyphen',
  'mongolian-vowel-separator',
  'hangul-filler',
  'interlinear-annotation',
  'lone-high-surrogate',
  'lone-low-surrogate',
  'workflow-command',
  'workflow-command-indented',
  'workflow-command-no-break-space',
  'workflow-command-ideographic-space',
  'workflow-command-after-tab',
  'legacy-command',
  'mention',
  'mention-after-word',
  'reference',
  'reference-after-word',
  'autolink',
  'html',
  'markdown-image',
  'emoji-joiner',
  'right-to-left',
  'combining-mark',
  'no-break-space',
  'private-use',
  'cap-exact',
  'cap-over',
  'cap-pair',
  'cap-hidden',
]

/** The vector a file of this release holds for the input of `name`. */
function vectorOf(name: string): ReturnType<typeof inertTextVectors>['vectors'][number] {
  const found = inertTextVectors().vectors.find(vector => vector.name === name)
  if (found === undefined) throw new Error(`no vector named ${name}`)
  return found
}

describe('the inert-text inputs', () => {
  it('lists its 39 inputs by name, in the order the file publishes them, and gives a cap to the four cap inputs alone', () => {
    expect(INERT_TEXT_INPUTS.map(({ name }) => name)).toEqual(NAMES)
    expect(INERT_TEXT_INPUTS.filter(({ max }) => max !== undefined).map(({ name, max }) => [name, max])).toEqual([
      ['cap-exact', 8],
      ['cap-over', 8],
      ['cap-pair', 8],
      ['cap-hidden', 8],
    ])
  })

  it('names each vector once, in kebab case', () => {
    const names = INERT_TEXT_INPUTS.map(({ name }) => name)
    expect(new Set(names).size).toBe(names.length)
    for (const name of names) expect(name).toMatch(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
  })

  it('covers each part of the hidden class: Cc, Cf, Cs, Default_Ignorable_Code_Point, Zl and Zp', () => {
    const properties = [
      ...HIDDEN_CLASS.matchAll(/\\p\{(\w+)\}/g),
    ].map(([, property]) => property)
    expect(properties).toEqual([
      'Cc',
      'Cf',
      'Cs',
      'Default_Ignorable_Code_Point',
      'Zl',
      'Zp',
    ])
    for (const property of properties) {
      const part = new RegExp(String.raw`\p{${property}}`, 'u')
      expect(INERT_TEXT_INPUTS.some(({ input }) => part.test(input)), property).toBe(true)
    }
  })

  it('marks the inputs that are no well-formed UTF-16, which a port of UTF-8 strings reads as U+FFFD', () => {
    const lone = inertTextVectors().vectors.filter(({ wellFormed }) => !wellFormed).map(({ name }) => name)
    expect(lone).toEqual(['lone-high-surrogate', 'lone-low-surrogate'])
    for (const { input, wellFormed } of inertTextVectors().vectors) expect(wellFormed).toBe(input.isWellFormed())
  })

  it('lists every code point above U+007F an input holds in VECTOR_CODE_POINTS, none unassigned in this engine', () => {
    const held = new Set<number>()
    for (const { input } of INERT_TEXT_INPUTS) {
      for (const char of input) {
        const point = char.codePointAt(0)!
        if (point > 0x7F) held.add(point)
      }
    }
    const sorted = (points: Iterable<number>): number[] => [...points].toSorted((a, b) => a - b)
    expect(sorted(VECTOR_CODE_POINTS)).toEqual(sorted(held))
    for (const point of VECTOR_CODE_POINTS) expect(cp(point), `U+${point.toString(16).toUpperCase()}`).not.toMatch(/\p{Cn}/u)
  })
})

describe('the file of vectors', () => {
  it.each(INERT_TEXT_INPUTS.map(entry => [entry.name, entry] as const))('%s: the vector holds what showHidden, inertLine and inertPlain make of its input', (name, entry) => {
    const vector = vectorOf(name)
    expect(vector.input).toBe(entry.input)
    expect(vector.showHidden).toBe(showHidden(entry.input))
    expect(vector.inertLine).toBe(inertLine(entry.input))
    expect(vector.inertPlain).toBe(entry.max === undefined
      ? inertPlain(entry.input)
      : inertPlain(entry.input, entry.max))
  })

  it('holds the format, the class, the cap of inertPlain and one vector for each input, its keys in the order a reader sees them', () => {
    const file = inertTextVectors()
    expect(Object.keys(file)).toEqual([
      'format',
      'hiddenClass',
      'plainMax',
      'vectors',
    ])
    expect(file.format).toBe(INERT_TEXT_FORMAT)
    expect(INERT_TEXT_FORMAT).toBe('quorum-inert-text/1')
    expect(file.hiddenClass).toBe(HIDDEN_CLASS)
    expect(file.vectors.map(({ name }) => name)).toEqual(NAMES)
    for (const vector of file.vectors) {
      expect(Object.keys(vector), vector.name).toEqual(vector.name.startsWith('cap-')
        ? [
            'name',
            'input',
            'wellFormed',
            'max',
            'showHidden',
            'inertLine',
            'inertPlain',
          ]
        : [
            'name',
            'input',
            'wellFormed',
            'showHidden',
            'inertLine',
            'inertPlain',
          ])
    }
    // plainMax is inertPlain's default: the 1,000th code point is kept, the 1,001st is cut.
    expect(file.plainMax).toBe(1000)
    expect(inertPlain('a'.repeat(1000))).toBe('a'.repeat(1000))
    expect(inertPlain('a'.repeat(1001))).toBe(`${'a'.repeat(1000)}${cp(0x2026)}`)
  })

  it('shows a tab before a command as a label first, so the line no longer starts with the command and stays whole', () => {
    expect(vectorOf('workflow-command-after-tab')).toMatchObject({
      input: `${cp(0x09)}::error::x`,
      showHidden: '<U+0009>::error::x',
      inertLine: '<U+0009>::error::x',
    })
  })

  it('leaves an @ after a letter alone and breaks a # before a digit after a letter', () => {
    expect(vectorOf('mention-after-word')).toMatchObject({
      input: 'a@b',
      showHidden: 'a@b',
      inertPlain: 'a@b',
    })
    expect(vectorOf('reference-after-word')).toMatchObject({
      input: 'a#1',
      showHidden: 'a#1',
      inertPlain: 'a<U+0023>1',
    })
  })

  it('shows bidi-override as <U+202E>, cuts cap-pair after its emoji, and breaks a mention with <U+0040>', () => {
    expect(vectorOf('bidi-override')).toMatchObject({
      showHidden: 'a<U+202E>b',
      inertLine: 'a<U+202E>b',
      inertPlain: 'a<U+202E>b',
    })
    expect(vectorOf('cap-pair').inertPlain).toBe(`abcdefg${cp(0x1F600)}${cp(0x2026)}`)
    expect(vectorOf('mention')).toMatchObject({
      showHidden: `@octocat caf${cp(0xE9)}@x ${cp(0x4F60)}@y`,
      inertPlain: `<U+0040>octocat caf${cp(0xE9)}<U+0040>x ${cp(0x4F60)}<U+0040>y`,
    })
  })

  it('breaks a workflow command at the start of a line, after its white space, and a legacy command anywhere', () => {
    expect(vectorOf('workflow-command').inertLine).toBe('<U+003A>:set-output name=x::y')
    expect(vectorOf('workflow-command-indented').inertLine).toBe('  <U+003A>:error::x')
    expect(vectorOf('workflow-command-no-break-space').inertLine).toBe(`${cp(0xA0)}<U+003A>:error::x`)
    expect(vectorOf('workflow-command-ideographic-space').inertLine).toBe(`${cp(0x3000)}<U+003A>:error::x`)
    expect(vectorOf('legacy-command').inertLine).toBe('a ##<U+005B>group] b')
    expect(vectorOf('workflow-command').showHidden).toBe('::set-output name=x::y')
  })
})
