/**
 * The live writer: it draws the block of `frame.ts` under the log lines of a review on a terminal. The terminal's part
 * (the first frame, the frame rate, synchronized output, the cursor, the erase and redraw, the fall back to straight
 * lines and the restore) is the live block's, in `block.ts`, which this writer draws through; what stays here is the
 * review's.
 *
 * The writer folds each event into the state of `model.ts` and hands the block the log lines of the event, each with its
 * glyph, coloured when colour is on. Before the first frame, 500 ms after `run:start`, and for a review that ends
 * sooner, the block writes each straight. The frame it draws is the block of `frame.ts` for the state at the time of the
 * draw, and the time left in it is recomputed at most every 5 s. The summary is written straight, after the block is
 * closed.
 *
 * A failure of the view never ends a review: a throw while folding an event turns the block off for the rest of the
 * review, and so does one in the block's own drawing. The writer then writes the remaining lines straight, as it does
 * before the first frame, and a failure of the summary changes nothing of the review's outcome.
 */

import type { Clock } from '../../core/clock.ts'
import { inertLine } from '../../core/sanitize.ts'
import type { ReportView } from '../../report/view.ts'
import { CSI, liveBlock, writeStraight } from './block.ts'
import { timeLeft } from './eta.ts'
import type { TimeLeft } from './eta.ts'
import { frameLines } from './frame.ts'
import type { Glyphs } from './glyphs.ts'
import { logLines } from './lines.ts'
import type { GlyphName, Line } from './lines.ts'
import { DEFAULT_FACTS, fold, startState } from './model.ts'
import { summaryLines } from './summary.ts'
import type { ViewStream, ViewWriter } from './writer.ts'

export { CARRIAGE_RETURN, CSI, CURSOR_HIDE, CURSOR_SHOW, cursorUp, ERASE_TO_END, ESC, FIRST_FRAME_MS, FRAME_MS, SYNC_BEGIN, SYNC_END, TICK_MS } from './block.ts'

/** How often the time left is recomputed. */
export const ETA_MS = 5000

/** The colour of each glyph a log line starts with, from the 16-colour palette. */
const GLYPH_COLOURS: Readonly<Record<GlyphName, number>> = {
  answered: 32,
  retry: 33,
  adapted: 33,
  failed: 31,
}

/** A log line as a terminal shows it: its glyph before it, coloured when `color` is set. */
export function formatLine({ glyph, text }: Line, glyphs: Glyphs, color: boolean): string {
  if (glyph === undefined) return text
  const mark = glyphs[glyph]
  return `${color
    ? `${CSI}${GLYPH_COLOURS[glyph]}m${mark}${CSI}0m`
    : mark} ${text}`
}

/**
 * The live writer on `stream`: the glyphs and the colour flag are the CLI's choice, and every timer runs on `clock`.
 * `begin` sets the facts of the review, `sink` folds its events, `line` takes the CLI's lines.
 */
export function liveWriter(stream: ViewStream, options: { readonly clock: Clock, readonly glyphs: Glyphs, readonly color: boolean, readonly view: ReportView }): ViewWriter {
  const { clock, glyphs, color, view } = options
  let state = startState(DEFAULT_FACTS)
  let summarized = false
  let left: { readonly at: number, readonly value: TimeLeft } | undefined

  const block = liveBlock(stream, {
    clock,
    frame: (now, size) => {
      if (left === undefined || now - left.at >= ETA_MS) {
        left = {
          at: now,
          value: timeLeft(state, now),
        }
      }
      return frameLines(state, now, {
        ...size,
        glyphs,
        color,
        view,
        timeLeft: left.value,
      })
    },
  })

  return {
    sink: (event) => {
      let lines: string[] = []
      try {
        state = fold(state, event, clock.now())
        lines = logLines(event, state, view).map(line => formatLine(line, glyphs, color))
      } catch {
        block.degrade()
      }
      if (event.type === 'run:start') block.start()
      block.log(lines)
      if (event.type === 'run:end') block.end()
    },
    line: (_level, text) => {
      block.log([
        inertLine(text),
      ])
    },
    begin: (facts) => {
      state = startState(facts)
      summarized = false
      left = undefined
    },
    summary: (facts) => {
      if (summarized) return
      summarized = true
      try {
        writeStraight(stream, summaryLines(state, facts, view, glyphs.range))
      } catch {
        // The summary is the view's, and a failure of it never changes the review's outcome.
      }
    },
    close: block.close,
    restore: block.restore,
  }
}
