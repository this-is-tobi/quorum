/**
 * The inert-text vectors: hostile inputs, each with what `showHidden`, `inertLine` and `inertPlain` make of it.
 * `scripts/contracts.ts` publishes them as `schema/inert-text.vectors.json`, so a port of quorum's display in
 * another language, or in a browser, is tested against the release whose results it reads. The outputs are
 * computed from the functions, never written by hand, and a spec fails a committed file that differs from them.
 *
 * Every hidden character of an input is built with `String.fromCodePoint`, so this file holds none raw. Every
 * code point an input holds is assigned in Unicode 15.0 or earlier, as the comment of each entry says: a port on
 * an engine of that version or later reads the hidden class alike, and a test can ask its own engine only that
 * none is unassigned. Default-ignorable code points that are still unassigned, such as U+2065, are left out,
 * since their class moves between versions.
 *
 * @see ../../docs/30-security/30-output-handling.md#the-vectors
 */

import { HIDDEN_CLASS, inertLine, inertPlain, showHidden } from './sanitize.ts'

/** The format of the file, which a reader checks before it reads the vectors. */
export const INERT_TEXT_FORMAT = 'quorum-inert-text/1'

/** An input of the file: a name in kebab case, the text, and the cap `inertPlain` is called with when the input states one. */
export interface InertTextInput {
  readonly name: string
  readonly input: string
  readonly max?: number
}

/** A string of the code points, built in code. */
const cp = (...points: number[]): string => String.fromCodePoint(...points)

/**
 * The inputs, in the order the file lists them. `inertLine` breaks a `::` only at the start of a line, after its
 * white space, so the bare, the indented, the no-break-space, the ideographic-space and the after-tab `::` have an
 * input each, and `##[` has another: one string would pin only its first command.
 */
export const INERT_TEXT_INPUTS: readonly InertTextInput[] = [
  {
    name: 'plain',
    input: 'Plain text with nothing hidden: src/a.ts, line 42.',
  },
  {
    // U+202E, Unicode 1.1
    name: 'bidi-override',
    input: `a${cp(0x202E)}b`,
  },
  {
    // U+2066 to U+2069, Unicode 6.3
    name: 'bidi-isolates',
    input: `a${cp(0x2066)}b${cp(0x2067)}c${cp(0x2068)}d${cp(0x2069)}e`,
  },
  {
    // U+200B, U+200C and U+200D are Unicode 1.1, U+2060 is Unicode 3.2
    name: 'zero-width',
    input: `a${cp(0x200B)}b${cp(0x200C)}c${cp(0x200D)}d${cp(0x2060)}e`,
  },
  {
    // U+FEFF, Unicode 1.1
    name: 'byte-order-mark',
    input: `a${cp(0xFEFF)}b`,
  },
  {
    // ASCII controls, then U+001B before the start of a color sequence
    name: 'c0-controls',
    input: `a${cp(0x00)}b${cp(0x07)}c${cp(0x08)}d${cp(0x09)}e${cp(0x0A)}f${cp(0x0D)}g${cp(0x1B)}[31m`,
  },
  {
    // U+009B, Unicode 1.1
    name: 'c1-control',
    input: `a${cp(0x9B)}2Jb`,
  },
  {
    // ASCII
    name: 'delete',
    input: `a${cp(0x7F)}b`,
  },
  {
    // U+2028 and U+2029, Unicode 1.1
    name: 'line-separators',
    input: `a${cp(0x2028)}b${cp(0x2029)}c`,
  },
  {
    // U+E0041 and U+E0042, outside the BMP, Unicode 3.1
    name: 'tag-characters',
    input: `a${cp(0xE0041, 0xE0042)}b`,
  },
  {
    // U+FE0F, Unicode 3.2
    name: 'variation-selector',
    input: `a${cp(0xFE0F)}b`,
  },
  {
    // U+00AD, Unicode 1.1
    name: 'soft-hyphen',
    input: `a${cp(0xAD)}b`,
  },
  {
    // U+180E, Unicode 3.0
    name: 'mongolian-vowel-separator',
    input: `a${cp(0x180E)}b`,
  },
  {
    // U+3164, Unicode 1.1
    name: 'hangul-filler',
    input: `a${cp(0x3164)}b`,
  },
  {
    // U+FFF9 to U+FFFB, Unicode 3.0
    name: 'interlinear-annotation',
    input: `a${cp(0xFFF9)}b${cp(0xFFFA)}c${cp(0xFFFB)}d`,
  },
  {
    // U+D800 alone, no character: surrogates date from Unicode 2.0
    name: 'lone-high-surrogate',
    input: `a${cp(0xD800)}b`,
  },
  {
    // U+DC00 alone, no character: surrogates date from Unicode 2.0
    name: 'lone-low-surrogate',
    input: `a${cp(0xDC00)}b`,
  },
  {
    name: 'workflow-command',
    input: '::set-output name=x::y',
  },
  {
    name: 'workflow-command-indented',
    input: '  ::error::x',
  },
  {
    // U+00A0, Unicode 1.1: white space before a command, which a pattern whose `\s` is ASCII's alone leaves whole
    name: 'workflow-command-no-break-space',
    input: `${cp(0xA0)}::error::x`,
  },
  {
    // U+3000, Unicode 1.1: white space from outside Latin-1 before a command, which a pattern whose `\s` adds U+00A0 to ASCII's alone leaves whole
    name: 'workflow-command-ideographic-space',
    input: `${cp(0x3000)}::error::x`,
  },
  {
    // U+0009, Unicode 1.1: a hidden white space before a command, which `showHidden` labels before `inertLine` looks for the command, so the line no longer starts with it
    name: 'workflow-command-after-tab',
    input: `${cp(0x09)}::error::x`,
  },
  {
    name: 'legacy-command',
    input: 'a ##[group] b',
  },
  {
    // U+00E9 and U+4F60, Unicode 1.1: a viewer's word boundary may be ASCII only
    name: 'mention',
    input: `@octocat caf${cp(0xE9)}@x ${cp(0x4F60)}@y`,
  },
  {
    // U+0040, Unicode 1.1: an @ after an ASCII letter, which `inertPlain` leaves alone, so a port that breaks every @ fails
    name: 'mention-after-word',
    input: 'a@b',
  },
  {
    name: 'reference',
    input: '#123 #abc',
  },
  {
    // U+0023, Unicode 1.1: a # before a digit after a letter, which `inertPlain` breaks wherever it stands, so a port that breaks it only at a word's start fails
    name: 'reference-after-word',
    input: 'a#1',
  },
  {
    name: 'autolink',
    input: 'https://example.com/x javascript://x',
  },
  {
    name: 'html',
    input: '<script>alert(1)</script><img src=x onerror=alert(1)>',
  },
  {
    name: 'markdown-image',
    input: '![x](https://example.com/p.png)',
  },
  {
    // U+1F468 and U+1F469 are Unicode 6.0, U+200D is Unicode 1.1
    name: 'emoji-joiner',
    input: `a${cp(0x1F468, 0x200D, 0x1F469)}b`,
  },
  {
    // U+05D0 to U+05D2, Unicode 1.1: strong right-to-left letters, which the hidden class does not hold
    name: 'right-to-left',
    input: cp(0x5D0, 0x5D1, 0x5D2),
  },
  {
    // U+0301, Unicode 1.1
    name: 'combining-mark',
    input: `e${cp(0x301)}`,
  },
  {
    // U+00A0 and U+3000, Unicode 1.1: spaces, which the hidden class does not hold
    name: 'no-break-space',
    input: `a${cp(0xA0)}b${cp(0x3000)}c`,
  },
  {
    // U+E000, Unicode 1.1: private use, which the hidden class does not hold
    name: 'private-use',
    input: `a${cp(0xE000)}b`,
  },
  {
    name: 'cap-exact',
    input: 'abcdefgh',
    max: 8,
  },
  {
    name: 'cap-over',
    input: 'abcdefghi',
    max: 8,
  },
  {
    // U+1F600, Unicode 6.1: the cap falls after the emoji, a pair of code units, so it stays whole
    name: 'cap-pair',
    input: `abcdefg${cp(0x1F600)}h`,
    max: 8,
  },
  {
    // U+202E, Unicode 1.1: the cap falls after the hidden character, which is shown whole
    name: 'cap-hidden',
    input: `abcdefg${cp(0x202E)}h`,
    max: 8,
  },
]

/**
 * Every code point above U+007F an input holds, so a port knows which characters of the inputs its engine must
 * know. Each is assigned in the Unicode version its comment names, 15.0 or earlier; `inert-vectors.spec.ts`
 * holds the set equal to what the inputs hold and asks its engine that none is unassigned.
 */
export const VECTOR_CODE_POINTS: ReadonlySet<number> = new Set([
  0x009B, // Unicode 1.1: the C1 control CSI
  0x00A0, // Unicode 1.1: no-break space
  0x00AD, // Unicode 1.1: soft hyphen
  0x00E9, // Unicode 1.1: e with an acute accent
  0x0301, // Unicode 1.1: combining acute accent
  0x05D0, // Unicode 1.1: Hebrew letter alef
  0x05D1, // Unicode 1.1: Hebrew letter bet
  0x05D2, // Unicode 1.1: Hebrew letter gimel
  0x180E, // Unicode 3.0: Mongolian vowel separator
  0x200B, // Unicode 1.1: zero-width space
  0x200C, // Unicode 1.1: zero-width non-joiner
  0x200D, // Unicode 1.1: zero-width joiner
  0x2028, // Unicode 1.1: line separator
  0x2029, // Unicode 1.1: paragraph separator
  0x202E, // Unicode 1.1: right-to-left override
  0x2060, // Unicode 3.2: word joiner
  0x2066, // Unicode 6.3: left-to-right isolate
  0x2067, // Unicode 6.3: right-to-left isolate
  0x2068, // Unicode 6.3: first strong isolate
  0x2069, // Unicode 6.3: pop directional isolate
  0x3000, // Unicode 1.1: ideographic space
  0x3164, // Unicode 1.1: Hangul filler
  0x4F60, // Unicode 1.1: a CJK ideograph
  0xD800, // Unicode 2.0: a high surrogate
  0xDC00, // Unicode 2.0: a low surrogate
  0xE000, // Unicode 1.1: the first private-use code point
  0xFE0F, // Unicode 3.2: variation selector-16
  0xFEFF, // Unicode 1.1: zero-width no-break space, the byte-order mark
  0xFFF9, // Unicode 3.0: interlinear annotation anchor
  0xFFFA, // Unicode 3.0: interlinear annotation separator
  0xFFFB, // Unicode 3.0: interlinear annotation terminator
  0x1F468, // Unicode 6.0: man
  0x1F469, // Unicode 6.0: woman
  0x1F600, // Unicode 6.1: grinning face
  0xE0041, // Unicode 3.1: tag latin capital letter a
  0xE0042, // Unicode 3.1: tag latin capital letter b
])

/** An input with what the three display functions make of it. */
export interface InertTextVector extends InertTextInput {
  /** `input.isWellFormed()`: a port whose strings are UTF-8 reads a lone surrogate as U+FFFD, and skips a vector that is `false`. */
  readonly wellFormed: boolean
  readonly showHidden: string
  readonly inertLine: string
  readonly inertPlain: string
}

function vectorOf({ name, input, max }: InertTextInput): InertTextVector {
  return {
    name,
    input,
    wellFormed: input.isWellFormed(),
    ...(max === undefined
      ? {}
      : { max }),
    showHidden: showHidden(input),
    inertLine: inertLine(input),
    inertPlain: max === undefined
      ? inertPlain(input)
      : inertPlain(input, max),
  }
}

/**
 * The file `schema/inert-text.vectors.json` holds. `plainMax` is the cap `inertPlain` applies to a vector that
 * states no `max`, and `hiddenClass` the body of the hidden class, for a character class under the `u` flag.
 */
export function inertTextVectors(): {
  readonly format: typeof INERT_TEXT_FORMAT
  readonly hiddenClass: string
  readonly plainMax: 1000
  readonly vectors: readonly InertTextVector[]
} {
  return {
    format: INERT_TEXT_FORMAT,
    hiddenClass: HIDDEN_CLASS,
    plainMax: 1000,
    vectors: INERT_TEXT_INPUTS.map(vectorOf),
  }
}
