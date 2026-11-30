/**
 * The two files of a bench run directory, as data: `run.json`, which holds what makes the run one run
 * (the quorum version, the suite's name and two hashes, the salt, and the fingerprints of its configurations,
 * and, for a panel suite's run, its kind), and `results.jsonl`, which holds one line per review, or, in a panel
 * suite's run, one line per judgment, the same line with its `arm` after its `trial`. Both are read as untrusted: another run or a
 * person may have written them, so each is parsed with `JSON.parse` and a strict schema at every level,
 * and anything the schema does not describe is refused. The result's schema is the core's (`resultSchema`),
 * shared with `readResult`; its comment says what it drops and why.
 *
 * A record keeps the facts of a review, not its scores: the report scores every record with the suite's
 * locations when it is built, so a score never goes stale. It keeps the review's result, which holds the
 * gap of every profile whose research reply could not be used, never the reply itself.
 */

import { basename } from 'node:path'
import { z } from 'zod'
import { resultSchema, usageSchema } from '../core/result-schema.ts'
import { inertJsonLine } from '../core/sanitize.ts'
import type { QuorumResult, Usage } from '../core/types.ts'
import { MAX_TRIALS, SUITE_ID } from './suite.ts'

/**
 * What a judgment is made under: `off` is the panel as it is today, `off again` its requests built alike, digest for digest, which measures the panel's
 * own noise, and `on` the same finding judged with the related code read at the case's read commit. They are judged in this order, so the three
 * judgments of one case, configuration and trial run back to back. A later arm is appended.
 */
export const ARMS = ['off', 'off-again', 'on'] as const
export type Arm = typeof ARMS[number]
/** Each arm as every line writes it. */
export const ARM_WORDS: Readonly<Record<Arm, string>> = {
  off: 'off',
  'off-again': 'off again',
  on: 'on',
}

/** The `format` of the run file this quorum writes and reads. */
export const RUN_FORMAT = 2
/** The most one line of `results.jsonl` may hold, its line break not counted, in bytes. */
export const MAX_RECORD_BYTES = 16 * 1024 * 1024
/** The most `run.json` may hold, in bytes. */
export const MAX_RUN_FILE_BYTES = 1024 * 1024

/** The most configurations a run holds. */
export const MAX_CONFIGURATIONS = 16

const MAX_ID = 64
const MAX_QUORUM_VERSION = 64
const MAX_CONFIG_PATH = 4096

/** One configuration of a run: the path as given (null for the usual resolution) and its fingerprint. */
export interface RunConfiguration {
  readonly path: string | null
  readonly fingerprint: string
}

/** The suite a run was made under: its name and the two hashes of `loadSuite`, and the scoring hash the run began with. */
export interface RunSuite {
  readonly name: string
  readonly reviewHash: string
  readonly scoringHash: string
  /** The scoring hash of the suite when the run began, which a later scoring hash is told apart from. */
  readonly firstScoringHash: string
}

/** What `run.json` holds. */
export interface RunFile {
  readonly format: 2
  /** `panel` for the run of a panel suite; absent for a patch suite's, whose `run.json` holds no such field. */
  readonly kind?: 'panel'
  /** The version of the quorum that began the run. */
  readonly quorum: string
  readonly suite: RunSuite
  /** The key the fingerprints are keyed with: 32 random bytes as 64 lowercase hex digits. */
  readonly salt: string
  readonly configurations: readonly RunConfiguration[]
}

/** What every line of `results.jsonl` holds of a review or a judgment, as the bench saw it, whatever came back. */
interface RecordFacts {
  readonly fingerprint: string
  /** The id of the suite's case. */
  readonly case: string
  readonly trial: number
  readonly latencyMs: number
  /** The provider calls the review made, failed ones included. */
  readonly calls: number
  readonly failedCalls: number
  /** The usage of the calls that reported one; absent when none did. */
  readonly usage?: Usage
  /** Whether every call reported a cost. */
  readonly costComplete: boolean
}

/** A review that resolved: its facts and its full result. */
export type ResultRecord = RecordFacts & { readonly result: QuorumResult }

/** What one line of `results.jsonl` holds: every review is recorded with its result. */
export type ReviewRecord = ResultRecord

/**
 * What one line of a panel suite's `results.jsonl` holds: a review's record with the `arm` the judgment was made under
 * after its `trial`, and the result of `Quorum.judge`, which holds its verdicts as a review's does.
 */
export type JudgmentRecord = RecordFacts & { readonly arm: Arm, readonly result: QuorumResult }

const digest = z.string().regex(/^[0-9a-f]{64}$/)
const identifier = z.string().max(MAX_ID).regex(SUITE_ID)
const count = z.int().min(0)

/** What names a record, which an arm follows in a judgment's. */
const identity = {
  fingerprint: digest,
  case: identifier,
  trial: z.int().min(1).max(MAX_TRIALS),
}

/** What was measured, which the result follows. */
const measures = {
  latencyMs: count,
  calls: count,
  failedCalls: count,
  usage: usageSchema.optional(),
  costComplete: z.boolean(),
}

const failedWithinCalls = ({ calls, failedCalls }: Pick<RecordFacts, 'calls' | 'failedCalls'>): boolean => failedCalls <= calls

/** A record is strict: a line with a field the schema does not describe, or with no result, is refused: a judgment's, which holds an `arm`, among them. */
const recordSchema: z.ZodType<ReviewRecord> = z.strictObject({
  ...identity,
  ...measures,
  result: resultSchema,
})
  .refine(failedWithinCalls)

/** A judgment's record is as strict, and holds an `arm` a review's does not: a review's line, with none, is refused. */
const judgmentSchema: z.ZodType<JudgmentRecord> = z.strictObject({
  ...identity,
  arm: z.enum(ARMS),
  ...measures,
  result: resultSchema,
})
  .refine(failedWithinCalls)

const hash = z.string().regex(/^sha256:[0-9a-f]{64}$/)

const runFileSchema: z.ZodType<RunFile> = z.strictObject({
  format: z.literal(RUN_FORMAT),
  kind: z.literal('panel').optional(),
  quorum: z.string().min(1).max(MAX_QUORUM_VERSION),
  suite: z.strictObject({
    name: identifier,
    reviewHash: hash,
    scoringHash: hash,
    firstScoringHash: hash,
  }),
  salt: digest,
  configurations: z.array(z.strictObject({
    path: z.string().min(1).max(MAX_CONFIG_PATH).nullable(),
    fingerprint: digest,
  })).min(1).max(MAX_CONFIGURATIONS),
})

/** `text` as JSON checked by `schema`; any failure, of the syntax or of the schema, is undefined. */
function parseWith<T>(schema: z.ZodType<T>, text: string): T | undefined {
  try {
    const parsed = schema.safeParse(JSON.parse(text))
    return parsed.success
      ? parsed.data
      : undefined
  } catch {
    return undefined
  }
}

/**
 * How a progress line, an issue and a warning name the configuration at `index`: its number, then the base name of
 * its file in parentheses, so a reader of four configurations knows which is which. The number stays since
 * two paths can share a base name, and the usual resolution, which has no file, is named by its number alone.
 */
export function configurationLabel(index: number, path: string | undefined): string {
  return path === undefined
    ? `configuration ${index + 1}`
    : `configuration ${index + 1} (${basename(path)})`
}

/** The key of a planned review: the fingerprint, the case and the trial, as a JSON array. */
export function reviewKey(fingerprint: string, caseId: string, trial: number): string {
  return JSON.stringify([fingerprint, caseId, trial])
}

/** The key of a planned judgment: the fingerprint, the case, the trial and the arm, as a JSON array. */
export function judgmentKey(fingerprint: string, caseId: string, trial: number, arm: Arm): string {
  return JSON.stringify([fingerprint, caseId, trial, arm])
}

/** One line of `results.jsonl`: the record, a review's or a judgment's, as inert JSON, on one line, and a line break. */
export function recordLine(record: ReviewRecord | JudgmentRecord): string {
  return `${inertJsonLine(record)}\n`
}

/** The review's record a line of `results.jsonl` holds (without its line break), or undefined when the line is no record of this format: a judgment's line, which holds an `arm`, is none. */
export function parseRecord(line: string): ReviewRecord | undefined {
  return parseWith(recordSchema, line)
}

/** The judgment's record a line of a panel run's `results.jsonl` holds (without its line break), or undefined when the line is none: a review's line, with no `arm`, and a line of an arm this quorum does not know are none. */
export function parseJudgment(line: string): JudgmentRecord | undefined {
  return parseWith(judgmentSchema, line)
}

/** The run file `text` holds, or undefined when it is no run file of this format. */
export function parseRunFile(text: string): RunFile | undefined {
  return parseWith(runFileSchema, text)
}
