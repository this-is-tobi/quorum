import { describe, expect, expectTypeOf, it } from 'vitest'
import type { z } from 'zod'
import { cliLineSchema, progressLineSchema } from '../../core/event-schema.ts'
import type { QuorumEvent } from '../../core/types.ts'
import { EVENT_SAMPLES, streamedReview } from '../../testing/events.ts'
import { contextReport, reportResult } from '../../testing/report.ts'
import { DEFAULT_FACTS } from './model.ts'
import { jsonWriter, quietWriter } from './json.ts'
import type { LineLevel } from './writer.ts'

const ESC = String.fromCharCode(0x1B)
const OVERRIDE = String.fromCharCode(0x202E)
/** Every hidden class the sanitizer knows, a line feed included, since a line holds none. */
const ANY_HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/u

const LEVELS: LineLevel[] = [
  'warning',
  'banner',
  'estimate',
  'notice',
  'error',
]

/** The `run:start` event of a review of `security` whose related code is `relatedCode`: on at a commit, or off. */
function started(relatedCode?: Extract<QuorumEvent, { type: 'run:start' }>['relatedCode']): QuorumEvent {
  return {
    type: 'run:start',
    profiles: ['security'],
    providers: {},
    ...relatedCode === undefined
      ? {}
      : { relatedCode },
  }
}

/** The `related-code` event of the finding at `file:42`, which git failed the lookup of when `failed`. */
function looked(file: string, failed: boolean): QuorumEvent {
  return {
    type: 'related-code',
    profile: 'security',
    findingId: 'f',
    file,
    line: 42,
    excerpts: 0,
    bytes: 0,
    commentLines: 0,
    held: { credential: 0, hidden: 0, addressed: 0 },
    durationMs: 3,
    ...failed
      ? { failed: true as const }
      : {},
  }
}

describe('jsonWriter', () => {
  it('writes each event as one line that JSON.parse reads back, its hidden characters escaped', () => {
    const lines: string[] = []
    const { sink } = jsonWriter(line => lines.push(line))
    const events: QuorumEvent[] = [
      {
        type: 'run:start',
        profiles: [`sec${ESC}[31m${OVERRIDE}\nurity`],
        providers: {},
      },
      {
        type: 'stage:start',
        profile: 'security',
        stage: 'research',
        parts: 44,
      },
      {
        type: 'part',
        profile: 'security',
        part: { index: 1, count: 44 },
        outcome: 'reviewed',
        durationMs: 1000,
        spent: 100,
        listed: 1,
      },
      {
        type: 'run:end',
        kept: 1,
        discarded: 0,
        unreviewed: 0,
        incomplete: 0,
        durationMs: 1,
      },
    ]
    for (const event of events) sink(event)
    expect(lines).toHaveLength(4)
    for (const [index, line] of lines.entries()) {
      expect(line).not.toMatch(ANY_HIDDEN)
      expect(JSON.parse(line)).toEqual(events[index])
    }
    // The escape and the override are in the line as text, and the line feed as an escape.
    expect(lines[0]).toContain('\\u001b[31m\\u202e\\nurity')
  })

  it('writes a context event\'s reports as they are, a scanner\'s name escaped', () => {
    const lines: string[] = []
    const { sink } = jsonWriter(line => lines.push(line))
    const trivy = contextReport({ scanner: 'Trivy' })
    const hostile = contextReport({ scanner: `a${ESC}[31m${OVERRIDE}b` })
    const event: QuorumEvent = {
      type: 'context',
      context: {
        documents: [],
        reports: [trivy, hostile],
      },
    }
    sink(event)
    expect(lines).toHaveLength(1)
    expect(lines[0]).not.toMatch(ANY_HIDDEN)
    expect(JSON.parse(lines[0])).toEqual(event)
    // The escape and the override are in the line as JSON escapes, which are text.
    const slash = String.fromCharCode(0x5C)
    expect(lines[0]).toContain(`a${slash}u001b[31m${slash}u202eb`)
  })

  it('writes each line of the CLI as a cli:line of its level', () => {
    const lines: string[] = []
    const writer = jsonWriter(line => lines.push(line))
    for (const level of LEVELS) writer.line(level, `a ${level} line`)
    writer.line('error', `Error: bad${ESC}[2Jname${OVERRIDE}`)
    expect(lines.map(line => JSON.parse(line))).toEqual([
      ...LEVELS.map(level => ({ type: 'cli:line', level, text: `a ${level} line` })),
      // The text is the inert line: the escape and the override are shown, never written.
      { type: 'cli:line', level: 'error', text: 'Error: bad<U+001B>[2Jname<U+202E>' },
    ])
    for (const line of lines) expect(line).not.toMatch(ANY_HIDDEN)
  })

  it('writes no summary and nothing else', async () => {
    const lines: string[] = []
    const writer = jsonWriter(line => lines.push(line))
    writer.begin(DEFAULT_FACTS)
    writer.sink({
      type: 'stage:start',
      profile: 'security',
      stage: 'research',
      parts: 1,
    })
    const before = lines.length
    writer.summary({
      stdout: { format: 'json', terminal: false },
      stderr: { terminal: false },
      outputs: [],
      state: { kind: 'none', kept: 0 },
      result: reportResult({}),
    })
    await writer.close()
    writer.restore()
    expect(lines).toHaveLength(before)

    // The quiet mode writes the warnings and the errors, as plain text, and nothing else.
    const quiet: string[] = []
    const none = quietWriter(line => quiet.push(line))
    none.begin(DEFAULT_FACTS)
    none.sink({
      type: 'stage:start',
      profile: 'security',
      stage: 'research',
      parts: 1,
    })
    for (const level of LEVELS) none.line(level, `a ${level} line${ESC}`)
    none.summary({
      stdout: { format: 'json', terminal: false },
      stderr: { terminal: false },
      outputs: [],
      state: { kind: 'none', kept: 0 },
      result: reportResult({}),
    })
    await none.close()
    none.restore()
    expect(quiet).toEqual(['a warning line<U+001B>', 'a error line<U+001B>'])
  })
})

describe('jsonWriter and progressLineSchema', () => {
  it('writes only lines progressLineSchema reads, under --progress json', () => {
    const lines: string[] = []
    const writer = jsonWriter(line => lines.push(line))
    const events: QuorumEvent[] = [
      ...streamedReview().map(({ event }) => event),
      ...Object.values(EVENT_SAMPLES),
      started({ status: 'off', reason: 'diff' }),
      {
        ...EVENT_SAMPLES['related-code'],
        file: `src/${ESC}[2J${OVERRIDE}.ts`,
        failed: true,
      },
    ]
    for (const event of events) writer.sink(event)
    for (const level of LEVELS) writer.line(level, `a ${level} line`)
    writer.line('error', `Error: bad${ESC}[2Jname${OVERRIDE}`)
    expect(lines).toHaveLength(events.length + LEVELS.length + 1)
    for (const line of lines) {
      const parsed = progressLineSchema.safeParse(JSON.parse(line))
      expect(parsed.success, line).toBe(true)
    }
    // A line parses back to what the writer was given, whatever the schema keeps of it.
    expect(JSON.parse(lines[0])).toEqual(progressLineSchema.parse(JSON.parse(lines[0])))
    expect(progressLineSchema.parse(JSON.parse(lines.at(-1) as string))).toEqual({ type: 'cli:line', level: 'error', text: 'Error: bad<U+001B>[2Jname<U+202E>' })
  })

  it('refuses a line of an unknown type, which a later release may send', () => {
    const lines: string[] = []
    const writer = jsonWriter(line => lines.push(line))
    // The writer hands on whatever event the library sends, a type of a later release included.
    writer.sink({ type: 'run:paused', reason: 'quota' } as unknown as QuorumEvent)
    expect(lines).toHaveLength(1)
    expect(progressLineSchema.safeParse(JSON.parse(lines[0])).success).toBe(false)
    expect(progressLineSchema.safeParse({ type: 'cli:line', level: 'debug', text: 'x' }).success).toBe(false)
  })

  it('holds cliLineSchema\'s levels equal to LineLevel', () => {
    expectTypeOf<z.output<typeof cliLineSchema>['level']>().toEqualTypeOf<LineLevel>()
    expect(cliLineSchema.shape.level.options.toSorted()).toEqual([...LEVELS].toSorted())
  })
})

describe('quietWriter', () => {
  it('writes the two related-code warnings in the quiet mode, and no other line of the review\'s events', () => {
    const quiet: string[] = []
    const none = quietWriter(line => quiet.push(line))
    none.begin(DEFAULT_FACTS)
    // A review of a diff that was asked for related code reads none: the one line a person who chose the quiet mode still needs, before any call.
    none.sink(started({ status: 'off', reason: 'diff' }))
    // What a review that reads some says before its first call is no warning, so the quiet mode keeps it back.
    none.sink(started({
      status: 'on',
      commit: 'a'.repeat(40),
      basis: 'merge-base',
      lenses: {
        security: ['reachability'],
      },
    }))
    none.sink(started())
    none.sink(looked('src/api/files.ts', false))
    none.sink(looked('src/api/files.ts', true))
    // A name the repository wrote cannot act on a terminal.
    none.sink(looked(`src/${ESC}[2J${OVERRIDE}.ts`, true))
    none.sink(started({ status: 'off', reason: 'no-commit-yet' }))
    none.sink({
      type: 'run:end',
      kept: 1,
      discarded: 0,
      unreviewed: 0,
      incomplete: 0,
      durationMs: 1,
    })
    expect(quiet).toEqual([
      'warning: related code: off for this review, since a diff names no commit to read it at',
      'warning: related code: the lookup of src/api/files.ts:42 failed, so its finding goes without related code',
      // A name that holds a control character is quoted, as a finding's head quotes it, its escape written as the JSON text of one.
      `warning: related code: the lookup of "src/${String.fromCharCode(0x5C)}u001b[2J<U+202E>.ts":42 failed, so its finding goes without related code`,
      'warning: related code: off for this review, since the repository has no commit yet to read it at',
    ])
    for (const line of quiet) expect(line).not.toMatch(ANY_HIDDEN)
  })

  it('writes a failed lookup\'s warning without the finding\'s file and line under the public view', () => {
    const quiet: string[] = []
    const none = quietWriter(line => quiet.push(line), 'public')
    none.sink(started({ status: 'off', reason: 'diff' }))
    none.sink(looked('src/api/files.ts', true))
    none.sink(looked('src/api/files.ts', false))
    expect(quiet).toEqual([
      'warning: related code: off for this review, since a diff names no commit to read it at',
      'warning: related code: a lookup failed, so its finding goes without related code',
    ])
    expect(quiet.join('\n')).not.toContain('src/api/files.ts')
  })
})
