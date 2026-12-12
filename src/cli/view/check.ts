/**
 * The view of `quorum check`, the way the review's is: each provider's lines are written as its check ends, and while a
 * provider waits, on a terminal, a panel under them names the request it is on and for how long; off a terminal a heartbeat
 * says the same after a quiet minute. The state is a fold of the check's events (`CheckEvent`), the frame and the heartbeat are
 * pure functions of it and the time, and every line a person reads is rendered from an event or a record field, the
 * provider's own lines by `checkLines`, so no line quotes a word of a reply, an error or a server.
 *
 * The panel is the live block's (`block.ts`) and a frame of at most 8 lines, at most the terminal's rows less two and
 * none under 4 rows: the review's rule with the time in, then a row for each waiting provider, its label, the request's
 * words and its time, which from 60 columns is `<time> of <deadline>`; past the rows the last row is `+<n> more`; below
 * 40 columns one line. The label is the provider's whole id when the column can hold it: as wide as the longest waiting id
 * and one more, from 10 columns to a third of the terminal's, so ids that share a prefix stay apart. A check an abort ends
 * sends no `check:end`, so the view never waits for one: the writer's `close` and `restore` erase the panel.
 */

import type { CheckEvent, CheckRequest, ProviderCheck } from '../../core/check.ts'
import type { Clock } from '../../core/clock.ts'
import { durationText, elapsedWords } from '../../core/duration.ts'
import { inertJsonLine, inertLine } from '../../core/sanitize.ts'
import { liveBlock, writeStraight } from './block.ts'
import { checkLines } from './check-lines.ts'
import { finish, ruleRow } from './frame.ts'
import type { Row } from './frame.ts'
import { glyphsFor } from './glyphs.ts'
import type { Glyphs } from './glyphs.ts'
import { jsonWriter, NOTHING, quietWriter } from './json.ts'
import type { Line } from './lines.ts'
import { HEARTBEAT_MS } from './plain.ts'
import type { ProgressMode } from './progress.ts'
import { formatLine } from './terminal.ts'
import { cut, widthOf } from './width.ts'
import type { LineLevel, ViewStream } from './writer.ts'

/** The words of each request, for the panel and the heartbeat. */
export const REQUEST_WORDS: Readonly<Record<CheckRequest, string>> = {
  read: 'server read',
  first: 'first request',
  prompt: 'prompt mode',
  thinking: 'thinking lowered',
  limit: 'reply limit',
  count: 'token count',
}

/** The request a provider's check is waiting on, since when and with what deadline. */
export interface WaitingRequest {
  readonly request: CheckRequest
  readonly since: number
  readonly deadlineMs: number
}

/**
 * What the view knows of a check: the providers `check:start` named, in order, the request each one that has named one waits
 * on, the records of those that ended, in the order they ended, and the time of the start. A provider that reads no server and
 * counts nothing never names those requests, so the view expects no request of any kind.
 */
export interface CheckViewState {
  readonly providers: readonly string[]
  readonly waiting: ReadonlyMap<string, WaitingRequest>
  readonly ended: readonly ProviderCheck[]
  readonly startedAt: number | undefined
}

/** The state before `check:start`. */
export function startCheckState(): CheckViewState {
  return {
    providers: [],
    waiting: new Map(),
    ended: [],
    startedAt: undefined,
  }
}

/** The state after `event`, at `now`; the state it folds from is left as it was. */
export function foldCheck(state: CheckViewState, event: CheckEvent, now: number): CheckViewState {
  switch (event.type) {
    case 'check:start':
      return {
        ...startCheckState(),
        providers: [...event.providers],
        startedAt: now,
      }
    case 'check:request':
      return {
        ...state,
        waiting: new Map(state.waiting).set(event.provider, {
          request: event.request,
          since: now,
          deadlineMs: event.deadlineMs,
        }),
      }
    case 'check:end': {
      const waiting = new Map(state.waiting)
      waiting.delete(event.check.provider.id)
      return {
        ...state,
        waiting,
        ended: [...state.ended, event.check],
      }
    }
  }
}

/** The providers whose check has not ended, in the order `check:start` named them. */
function waitingOn(state: CheckViewState): string[] {
  const ended = new Set(state.ended.map(check => check.provider.id))
  return state.providers.filter(id => !ended.has(id))
}

/** The most lines the panel takes, the rows of the terminal it leaves to the log, and the fewest rows it is drawn in. */
const MAX_LINES = 8
const LOG_ROWS = 2
const MIN_ROWS = 4
/** The columns from which a row says the deadline too, and below which the panel is one line. */
const DEADLINE_COLUMNS = 60
const ONE_LINE_COLUMNS = 40

function row(text: string): Row {
  return [
    { text },
  ]
}

/** The fewest columns of the label column, and the share of the terminal's columns that is the most. */
const MIN_LABEL = 10
const LABEL_SHARE = 3

/** The width of the label column for the waiting `ids` on `columns`: the longest id and one column more, at least 10 and at most a third of the columns. */
function labelWidth(ids: readonly string[], columns: number): number {
  const longest = ids.reduce((most, id) => Math.max(most, widthOf(inertLine(id))), 0)
  return Math.min(Math.max(longest + 1, MIN_LABEL), Math.floor(columns / LABEL_SHARE))
}

/** A provider's id for the label column: inert, then cut to the column less one with the ellipsis and padded to it. */
function labelOf(id: string, width: number, glyphs: Glyphs): string {
  const name = cut(inertLine(id), width - 1, glyphs.ellipsis)
  return `${name}${' '.repeat(width - widthOf(name))}`
}

/** The row of a waiting provider: its label, the words of its request and its time. */
function providerRow(id: string, waiting: WaitingRequest, now: number, options: { readonly columns: number, readonly label: number, readonly glyphs: Glyphs }): Row {
  const time = elapsedWords(now - waiting.since)
  return row(`${labelOf(id, options.label, options.glyphs)}${REQUEST_WORDS[waiting.request]}, ${options.columns >= DEADLINE_COLUMNS
    ? `${time} of ${elapsedWords(waiting.deadlineMs)}`
    : time}`)
}

/**
 * The panel's lines for `state` at `now`: the rule with the time in and a row for each provider waiting on a request, none
 * once no provider waits and none under 4 rows. Past the room the last row is `+<n> more`, which counts each provider that
 * waits and has no row, one that has named no request included, so the rows shown and the `n` add up to the providers that
 * wait, and at 4 rows, where the room is one row, it stands alone for any number of providers past the first. Each line is
 * cut to the columns less one.
 */
export function checkFrame(state: CheckViewState, now: number, options: { readonly columns: number, readonly rows: number, readonly glyphs: Glyphs }): string[] {
  const { columns, rows, glyphs } = options
  const waiting = waitingOn(state)
  if (state.startedAt === undefined || waiting.length === 0 || rows < MIN_ROWS) return []
  const elapsed = now - state.startedAt
  const cutting = { columns, glyphs, color: false }
  if (columns < ONE_LINE_COLUMNS) {
    return [
      finish(row(`checking ${waiting.length} of ${state.providers.length}, ${elapsedWords(elapsed)}`), cutting),
    ]
  }
  const label = labelWidth(waiting, columns)
  const named = waiting.flatMap((id) => {
    const request = state.waiting.get(id)
    return request === undefined
      ? []
      : [
          providerRow(id, request, now, { columns, label, glyphs }),
        ]
  })
  const room = Math.min(MAX_LINES, rows - LOG_ROWS) - 1
  // The last row stands for each waiting provider that has no row, whether the room ran out or it has named no request; where every provider has a row it is not drawn.
  const shown = named.slice(0, waiting.length <= room
    ? room
    : room - 1)
  const more = waiting.length - shown.length
  return [
    ruleRow(elapsed, columns, glyphs),
    ...shown,
    ...more > 0
      ? [
          row(`+${more} more`),
        ]
      : [],
  ].map(line => finish(line, cutting))
}

/** The line off a terminal says after a quiet minute: the time in, how many providers wait, and each one's request and time. */
export function checkHeartbeat(state: CheckViewState, now: number): string {
  const waiting = waitingOn(state)
  const named = waiting.map((id) => {
    const request = state.waiting.get(id)
    return request === undefined
      ? id
      : `${id} (${REQUEST_WORDS[request.request]}, ${elapsedWords(now - request.since)})`
  })
  return inertLine(`[${durationText(now - (state.startedAt ?? now))}] checking ${waiting.length} of ${state.providers.length} provider(s): ${named.join(', ')}`)
}

/** The line that ends a check: how many providers passed, of those whose check ended. */
function checkedLine(state: CheckViewState): string {
  const passed = state.ended.filter(check => check.passed).length
  return `checked ${state.ended.length} provider(s): ${passed} passed, ${state.ended.length - passed} did not`
}

/** What the log says of an event: the start line, and a provider's lines once its check ends. */
function logLines(event: CheckEvent): Line[] {
  switch (event.type) {
    case 'check:start':
      return [
        {
          text: inertLine(`checking ${event.providers.length} provider(s): ${event.providers.join(', ')}`),
        },
      ]
    case 'check:request':
      return []
    case 'check:end':
      return checkLines(event.check)
  }
}

/**
 * What every way of showing a check shares: the sink the check's events go to, the CLI's own lines at a level, the
 * summary line, and the two ways out. `close` stops the timers, erases the panel and resolves once what it wrote has
 * drained, and writes no line; `restore` leaves the terminal as it found it, synchronously and any number of times.
 */
export interface CheckWriter {
  readonly sink: (event: CheckEvent) => void
  readonly line: (level: LineLevel, text: string) => void
  /** Writes `checked <n> provider(s): ...` once the checks have ended, in every mode but `json` and `none`. */
  readonly summary: () => void
  readonly close: () => Promise<void>
  readonly restore: () => void
}

/** What the writers of `json` and `none` do to end, which they share with the review's: nothing. */
const { summary: NO_SUMMARY, close: NO_CLOSE, restore: NO_RESTORE } = NOTHING

/**
 * Plain mode: each line as it comes, no glyph and no control sequence, and, as the review's plain mode does, a heartbeat after
 * a quiet minute: a timer of `HEARTBEAT_MS` is armed at each line written while a provider waits (after `check:start`, before
 * the last `check:end`), so a line pushes it back, and written when it fires, which arms it again.
 */
function plainCheckWriter(write: (line: string) => void, clock: Clock): CheckWriter {
  let state = startCheckState()
  let stopped = false
  let cancel: (() => void) | undefined
  const disarm = (): void => {
    cancel?.()
    cancel = undefined
  }
  const arm = (): void => {
    disarm()
    if (stopped || waitingOn(state).length === 0) return
    cancel = clock.timer(HEARTBEAT_MS, () => {
      cancel = undefined
      write(checkHeartbeat(state, clock.now()))
      arm()
    })
  }
  const emit = (text: string): void => {
    write(text)
    arm()
  }
  const stop = (): void => {
    stopped = true
    disarm()
  }
  return {
    sink: (event) => {
      state = foldCheck(state, event, clock.now())
      for (const { text } of logLines(event)) emit(text)
    },
    line: (_level, text) => {
      emit(inertLine(text))
    },
    summary: () => {
      write(checkedLine(state))
    },
    close: () => {
      stop()
      return Promise.resolve()
    },
    restore: stop,
  }
}

/**
 * The live writer: the provider's lines in their glyphs, coloured when `color` is set, as its check ends, and the panel
 * under them through the live block. A failure of the view never ends a check: a throw while folding an event turns the
 * block off for the rest of the check, and the lines are written straight, as before its first frame.
 */
function liveCheckWriter(stream: ViewStream, options: { readonly clock: Clock, readonly glyphs: Glyphs, readonly color: boolean }): CheckWriter {
  const { clock, glyphs, color } = options
  let state = startCheckState()
  const block = liveBlock(stream, {
    clock,
    frame: (now, size) => checkFrame(state, now, { ...size, glyphs }),
  })
  return {
    sink: (event) => {
      let lines: string[] = []
      try {
        state = foldCheck(state, event, clock.now())
        lines = logLines(event).map(line => formatLine(line, glyphs, color))
      } catch {
        block.degrade()
      }
      if (event.type === 'check:start') block.start()
      block.log(lines)
      if (event.type === 'check:end' && waitingOn(state).length === 0) block.end()
    },
    line: (_level, text) => {
      block.log([
        inertLine(text),
      ])
    },
    summary: () => {
      try {
        writeStraight(stream, [
          checkedLine(state),
        ])
      } catch {
        // The summary is the view's, and a failure of it never changes the check's outcome.
      }
    },
    close: block.close,
    restore: block.restore,
  }
}

/**
 * The writer of a mode for `quorum check`: the live one on a terminal, with the glyphs of `glyphsFor(env, platform)` and
 * `color`; plain lines with a heartbeat; JSON lines, each event as the check tells it and each CLI line as a `cli:line`;
 * or the warnings and the errors alone.
 */
export function checkWriter(mode: ProgressMode, facts: { readonly stderr: ViewStream, readonly env: Readonly<Record<string, string | undefined>>, readonly platform: string, readonly clock: Clock, readonly color: boolean }): CheckWriter {
  const { stderr, clock } = facts
  const write = (line: string): void => {
    stderr.write(`${line}\n`)
  }
  switch (mode) {
    case 'live':
      return liveCheckWriter(stderr, {
        clock,
        glyphs: glyphsFor(facts.env, facts.platform),
        color: facts.color,
      })
    case 'plain':
      return plainCheckWriter(write, clock)
    case 'json':
      return {
        sink: (event) => {
          write(inertJsonLine(event))
        },
        line: jsonWriter(write).line,
        summary: NO_SUMMARY,
        close: NO_CLOSE,
        restore: NO_RESTORE,
      }
    case 'none':
      return {
        sink: (): void => {},
        line: quietWriter(write).line,
        summary: NO_SUMMARY,
        close: NO_CLOSE,
        restore: NO_RESTORE,
      }
  }
}
