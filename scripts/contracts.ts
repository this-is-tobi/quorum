import { createHash } from 'node:crypto'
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

/** Where the schemas of a result are recorded with the release they changed after, relative to the repository root. */
export const RESULT_CONTRACTS_FILE = 'scripts/result-contracts.json'

/** The files a program reads a result with, and the release they last changed after. */
export interface ResultContracts {
  /** The version of package.json when one of the files last changed: the release before the one that ships the change. */
  readonly changedAfter: string
  /** The SHA-256 of each file, by its path. */
  readonly files: Readonly<Record<string, string>>
}

/** The schemas of a result and of its public view, by which a program tells whether it reads a release's results. */
const RESULT_SCHEMAS: readonly string[] = [
  'schema/result.schema.json',
  'schema/public-view.schema.json',
]

/** The record of the schemas as the code builds them: `recorded` when none changed, else that they changed after `version`. */
export function resultContracts(recorded: ResultContracts, version: string): ResultContracts {
  const files = Object.fromEntries(CONTRACTS
    .filter(({ file }) => RESULT_SCHEMAS.includes(file))
    .map(contract => [
      contract.file,
      createHash('sha256').update(contractText(contract)).digest('hex'),
    ]))
  const changed = Object.entries(files).some(([file, digest]) => recorded.files[file] !== digest)
  return {
    changedAfter: changed
      ? version
      : recorded.changedAfter,
    files,
  }
}

/**
 * Whether `version` may hold the schemas `recorded` describes: the release they changed after, whose next one is not
 * chosen yet, or a release of a later minor or major. A program reads the results of a patch with the schemas of an
 * earlier patch, as docs/95-reference/60-contracts.md promises, so no patch changes them.
 */
export function changesWithAMinor(recorded: ResultContracts, version: string): boolean {
  if (version === recorded.changedAfter) return true
  const [major, minor] = version.split('.').map(Number)
  const [changedMajor, changedMinor] = recorded.changedAfter.split('.').map(Number)
  return major > changedMajor || (major === changedMajor && minor > changedMinor)
}
