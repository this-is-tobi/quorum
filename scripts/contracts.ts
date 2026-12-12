import { z } from 'zod'
import { panelSuiteSchema } from '../src/bench/panel.ts'
import { configJsonSchema } from '../src/config/schema.ts'
import { progressLineSchema } from '../src/core/event-schema.ts'
import { inertTextVectors } from '../src/core/inert-vectors.ts'
import { publicViewSchema, resultSchema } from '../src/core/result-schema.ts'
import { inertJson } from '../src/core/sanitize.ts'

// The files of schema/, the contracts a program in another language reads: each is committed, written by
// `bun run schema` (scripts/schema.ts) and attached to every release (scripts/build-binaries.ts).
// scripts/contracts.spec.ts fails a committed file that differs from what its entry builds. Build tooling,
// not product code: nothing under src/ imports it.

/** A file of schema/ and the function that builds its content. */
export interface Contract {
  /** Where the file is committed, relative to the repository root. */
  readonly file: string
  /** The value the file holds, as JSON. */
  readonly build: () => unknown
}

/**
 * The draft-07 JSON Schema of the input side of `schema`, which holds no transform's output, its `$schema`,
 * `title` and `description` first. A schema states structure alone: zod's refinements stay in the code.
 */
export function contractJsonSchema(schema: z.ZodType, title: string, description: string): Record<string, unknown> {
  const { $schema, ...rest } = z.toJSONSchema(schema, { target: 'draft-07', io: 'input' })
  return { $schema, title, description, ...rest }
}

/**
 * What the description of a file says: `subject`, what the file describes, then the sentence every file shares, and, when a program
 * reads the whole document, which `check` does.
 */
function structureOf(subject: string, check?: string): string {
  const shared = 'a strict, draft-07 schema of its fields. Code checks the rest, which docs/95-reference/60-contracts.md lists'
  const whole = check === undefined
    ? ''
    : `: ${check}`
  return `${subject}: ${shared}${whole}.`
}

/** The description of the result's file and of the public view's, `what` being the document `readResult` reads whole. */
function documentOf(what: string): string {
  return structureOf(`The structure of ${what} of this quorum release`, `readResult reads ${what} whole`)
}

/** Every file of schema/, in the order a release lists them after its binaries. */
export const CONTRACTS: readonly Contract[] = [
  {
    file: 'schema/quorum.schema.json',
    build: configJsonSchema,
  },
  {
    file: 'schema/result.schema.json',
    build: () => contractJsonSchema(resultSchema, 'quorum result', documentOf('a result')),
  },
  {
    file: 'schema/public-view.schema.json',
    build: () => contractJsonSchema(publicViewSchema, 'quorum public view', documentOf('a public view')),
  },
  {
    file: 'schema/progress.schema.json',
    build: () => contractJsonSchema(progressLineSchema, 'quorum progress line', structureOf('One JSON line of --progress json of this quorum release, an event of the review, an event of quorum check (check:start, check:request or check:end) or a cli:line')),
  },
  {
    file: 'schema/panel-suite.schema.json',
    build: () => contractJsonSchema(panelSuiteSchema, 'quorum panel suite', structureOf('A panel suite\'s suite.yaml for quorum bench of this release', 'quorum bench --dry-run reads a suite whole')),
  },
  {
    // No JSON Schema: the file is data, the hostile inputs of src/core/inert-vectors.ts and what the display functions make of each.
    file: 'schema/inert-text.vectors.json',
    build: inertTextVectors,
  },
]

/** Everything but a line feed and a printable ASCII character, one UTF-16 code unit at a time: what a file of schema/ must not hold raw. */
const NOT_ASCII = /[^\n\x20-\x7E]/g

/**
 * The text of a contract's file: its JSON with every hidden character escaped, as `inertJson` writes it, and
 * every character above U+007E escaped too, a character outside the BMP as the escapes of its two UTF-16 halves,
 * so each file is ASCII and no editor, transcoder or normalizer can change a string of it. A final line feed follows.
 */
export function contractText(contract: Contract): string {
  const backslash = String.fromCharCode(0x5C)
  const escaped = inertJson(contract.build()).replace(NOT_ASCII, unit => `${backslash}u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`)
  return `${escaped}\n`
}
