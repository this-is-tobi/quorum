/**
 * The live block: it draws a block of lines under a log on a terminal, and leaves the terminal as it found it on every
 * way out. It knows nothing of what the lines say: a view hands it a frame, a function of the time and the terminal's
 * size, and the log lines it formatted, and the block does the terminal's part.
 *
 * Before the first frame, 500 ms after `start`, and for a block that ends sooner, each log line is written straight, with
 * no block and no cursor movement. From then on each frame is one write, so a terminal never shows half of one: `CSI ?
 * 2026 h` opens synchronized output; the first frame then hides the cursor, a later one returns to the line's start (a
 * carriage return, since a typed Ctrl-C is echoed as `^C` where the cursor rests), moves up over the last block (`CSI <n>
 * A`, only when that block drew `n > 0` rows) and erases to the end of the screen (`CSI J`); the log lines due follow,
 * each with its line feed, then the block's lines, each with its own, then `CSI ? 2026 l`. The cursor rests at the start
 * of the row below the block. A frame is drawn at most every 100 ms and only when its text, or the terminal's size,
 * changed or a log line is due; a tick each second redraws it for its timers. The size, the block's only input from the
 * terminal, is read afresh at every frame and tick, and the stream's `'resize'` event redraws at once, so a missed event
 * costs a second at most, and no `SIGWINCH` handler is needed, whose size Bun reads stale.
 *
 * A shrinking terminal: the next erase moves up as many rows as the old lines take at the new width, each line's width
 * over the new columns rounded up. A terminal that re-flows its rows (nearly all in use) wrapped each old line into
 * exactly that many, so the old block is erased whole; the rule leaves its tail above only when the re-flowed block
 * passed the top of the screen. One that does not re-flow (xterm, rxvt, st, GNU screen) cut each line, so the rows the
 * wrap would have added are erased above the block, once: a few log lines of the screen, never of the history. The
 * next frame is whole either way.
 *
 * `close` is the end of the block: one write of the erase, the log lines still due and the cursor's return, whose `done`
 * resolves it, so what is written on stdout after starts on the row the block left and nothing of the block is between.
 * `restore` is the same without the wait, plus the end of synchronized output, and runs on every way out. Each cancels
 * every timer the block armed, since an aborted run sends no end; each runs once, and a second call writes nothing.
 *
 * A failure of the view never ends a run: a throw while drawing a frame, ticking or writing turns the block off for the
 * rest of the run, and `degrade` does the same on a view's own failure. The block erases what it drew as best it can,
 * shows the cursor, cancels its timers, and writes the remaining lines straight, as it does before the first frame.
 */

import type { Clock } from '../../core/clock.ts'
import { widthOf } from './width.ts'
import type { ViewStream } from './writer.ts'

/** When the first frame is drawn after `start`, how often a redraw is allowed, and the tick of the timers. */
export const FIRST_FRAME_MS = 500
export const FRAME_MS = 100
export const TICK_MS = 1000

/** The sequences quorum writes to a terminal, and no others: `ESC` is a character code, so no escape is written in a source. */
export const ESC = String.fromCharCode(0x1B)
export const CSI = `${ESC}[`
export const SYNC_BEGIN = `${CSI}?2026h`
export const SYNC_END = `${CSI}?2026l`
export const CURSOR_HIDE = `${CSI}?25l`
export const CURSOR_SHOW = `${CSI}?25h`
export const ERASE_TO_END = `${CSI}J`
export const cursorUp = (rows: number): string => `${CSI}${rows}A`
/** Cursor movement too: a Ctrl-C typed at the terminal is echoed where the cursor rests, so an erase starts at the line's start. */
export const CARRIAGE_RETURN = String.fromCharCode(13)
/** The return to the line's start, the move up over the last block and the erase to the end of the screen. */
const eraseBlock = (up: number): string => `${CARRIAGE_RETURN}${cursorUp(up)}${ERASE_TO_END}`

/** The terminal's size when its stream gives none. */
const DEFAULT_COLUMNS = 80
const DEFAULT_ROWS = 24

/** The colour sequences a line may hold, which take no column. */
const COLOUR_CODES = new RegExp(`${ESC}\\[\\d+m`, 'g')

/** The size of a terminal, in columns and rows. */
export interface TerminalSize {
  readonly columns: number
  readonly rows: number
}

/** The rows lines of these widths take on a terminal of `columns`, a line wrapping at its last column: each its width over them, rounded up, at least one. */
function rowsTaken(widths: readonly number[], columns: number): number {
  return widths.reduce((rows, width) => rows + Math.max(1, Math.ceil(width / columns)), 0)
}

/** Writes each of `lines` on `stream` with its line feed, in one write; nothing for no line. */
export function writeStraight(stream: ViewStream, lines: readonly string[]): void {
  if (lines.length > 0) stream.write(lines.map(text => `${text}\n`).join(''))
}

export interface LiveBlock {
  /** Arms the first frame, `FIRST_FRAME_MS` from now; nothing once the block is live, finished or turned off. */
  readonly start: () => void
  /** Queues formatted lines for the next frame once the block is live, else writes them straight, and asks for a frame while the block is live: `log([])` is how a view says its block changed. */
  readonly log: (lines: readonly string[]) => void
  /** Draws the last frame at once, and stops the timers: the lines logged after are still drawn, with no tick. */
  readonly end: () => void
  /** Whether the block was turned off, by `degrade` or by a failure of a frame, a tick or a write. */
  readonly broken: () => boolean
  /** Turns the block off for the rest of the run: the block erased as best the terminal allows, the cursor shown, the timers cancelled; it never throws. */
  readonly degrade: () => void
  /** Cancels every timer and erases the block; the promise resolves once what it wrote has drained. */
  readonly close: () => Promise<void>
  /** Cancels every timer and leaves the terminal as it found it; idempotent and synchronous. */
  readonly restore: () => void
}

/**
 * The block on `stream`, every timer on `clock`. `frame` gives the block's lines for a time and the terminal's size:
 * no line, or one empty line (a line cut to nothing), draws nothing, and a throw turns the block off.
 */
export function liveBlock(stream: ViewStream, options: { readonly clock: Clock, readonly frame: (now: number, size: TerminalSize) => readonly string[] }): LiveBlock {
  const { clock, frame } = options
  /** Whether the first frame's time has come, and whether `close` or `restore` ran. */
  let live = false
  let finished = false
  /** Whether the block was turned off by a failure of the view: the lines go on, straight. */
  let broken = false
  let hidden = false
  /** The widths of the block's lines on the screen, and what the last frame was drawn from. */
  let drawn: readonly number[] = []
  let lastText: string | undefined
  let lastColumns = 0
  let lastRows = 0
  let lastWriteAt: number | undefined
  /** The log lines due, formatted, for the next frame. */
  let due: string[] = []
  let listening = false
  let cancelFirst: (() => void) | undefined
  let cancelRedraw: (() => void) | undefined
  let cancelTick: (() => void) | undefined

  const size = (): TerminalSize => ({
    columns: stream.columns !== undefined && stream.columns > 0
      ? stream.columns
      : DEFAULT_COLUMNS,
    rows: stream.rows !== undefined && stream.rows > 0
      ? stream.rows
      : DEFAULT_ROWS,
  })

  const disarmRedraw = (): void => {
    cancelRedraw?.()
    cancelRedraw = undefined
  }
  const disarmAll = (): void => {
    cancelFirst?.()
    cancelFirst = undefined
    cancelTick?.()
    cancelTick = undefined
    disarmRedraw()
    if (listening) stream.off?.('resize', onResize)
    listening = false
  }

  /** What leaves the terminal as it was: the erase of the block, the log lines due, the cursor shown, and for `restore` the end of synchronized output. */
  const farewell = (restoring: boolean): string => {
    // A stream whose size cannot be read is erased at the width of the last frame.
    let columns = lastColumns > 0
      ? lastColumns
      : DEFAULT_COLUMNS
    try {
      columns = size().columns
    } catch {
      // The width of the last frame stands.
    }
    const up = rowsTaken(drawn, columns)
    let out = up > 0
      ? eraseBlock(up)
      : ''
    out += due.map(line => `${line}\n`).join('')
    if (hidden) out += CURSOR_SHOW
    if (restoring && (hidden || drawn.length > 0)) out += SYNC_END
    due = []
    drawn = []
    hidden = false
    return out
  }

  const degrade = (): void => {
    if (broken) return
    broken = true
    live = false
    try {
      disarmAll()
    } catch {
      // A stream that cannot drop its listener keeps it, and the block ignores what it hears.
    }
    try {
      const out = farewell(true)
      if (out !== '') stream.write(out)
    } catch {
      // The terminal cannot be written to: there is nothing more to restore.
    }
  }

  /** Runs `action`, and turns the block off when it throws: the run goes on. */
  const guarded = (action: () => void): void => {
    try {
      action()
    } catch {
      degrade()
    }
  }

  /** Draws the frame, with the log lines due, in one write; nothing when there is nothing to say. */
  const draw = (): void => {
    disarmRedraw()
    if (!live || finished) return
    const now = clock.now()
    const { columns, rows } = size()
    const lines = frame(now, { columns, rows })
    // A frame that restored, closed or turned off this block has left the terminal as it should be: nothing is drawn after it.
    if (!live || finished) return
    // A frame cuts each line to the columns less one, so a glyph set's ellipsis (three columns in ASCII, one in Unicode)
    // leaves one empty line at 3 columns or fewer (ASCII) or at 1 (Unicode): that block is cut to nothing, and there is nothing to draw.
    const block = lines.length === 1 && lines[0] === ''
      ? []
      : lines
    if (due.length === 0 && drawn.length === 0 && block.length === 0) return
    const text = block.join('\n')
    if (due.length === 0 && text === lastText && columns === lastColumns && rows === lastRows) return
    const up = rowsTaken(drawn, columns)
    const written = [
      ...due,
      ...block,
    ].map(line => `${line}\n`).join('')
    if (block.length === 0 && up === 0) {
      // Nothing is drawn and nothing is erased: the log lines are written as they are.
      stream.write(written)
    } else {
      let out = SYNC_BEGIN
      if (block.length > 0 && !hidden) {
        out += CURSOR_HIDE
        hidden = true
      }
      if (up > 0) out += eraseBlock(up)
      stream.write(`${out}${written}${SYNC_END}`)
    }
    due = []
    drawn = block.map(line => widthOf(line.replace(COLOUR_CODES, '')))
    lastText = text
    lastColumns = columns
    lastRows = rows
    lastWriteAt = now
  }

  /** Draws now when the last frame is a tenth of a second old, else at that time: any number of changes in between make one frame. */
  const schedule = (): void => {
    if (!live || finished || cancelRedraw !== undefined) return
    const wait = lastWriteAt === undefined
      ? 0
      : FRAME_MS - (clock.now() - lastWriteAt)
    if (wait <= 0) {
      draw()
      return
    }
    cancelRedraw = clock.timer(wait, () => {
      cancelRedraw = undefined
      guarded(draw)
    })
  }

  function onResize(): void {
    guarded(draw)
  }

  const armTick = (): void => {
    cancelTick = clock.timer(TICK_MS, () => {
      cancelTick = undefined
      if (finished) return
      guarded(() => {
        schedule()
        armTick()
      })
    })
  }

  const goLive = (): void => {
    cancelFirst = undefined
    if (finished || broken) return
    guarded(() => {
      live = true
      stream.on?.('resize', onResize)
      listening = stream.on !== undefined
      armTick()
      draw()
    })
  }

  const finish = (restoring: boolean): string => {
    if (finished) return ''
    finished = true
    disarmAll()
    return farewell(restoring)
  }

  /** Writes `lines` straight, once the block is off; a stream that throws loses them, and the run goes on. */
  const straightGuarded = (lines: readonly string[]): void => {
    try {
      writeStraight(stream, lines)
    } catch {
      // The terminal cannot be written to: the lines are lost, never the run.
    }
  }

  return {
    start: () => {
      if (broken || live || finished) return
      guarded(() => {
        cancelFirst?.()
        cancelFirst = clock.timer(FIRST_FRAME_MS, goLive)
      })
    },
    log: (lines) => {
      if (broken) {
        straightGuarded(lines)
        return
      }
      guarded(() => {
        if (live && !finished) due.push(...lines)
        else writeStraight(stream, lines)
        schedule()
      })
    },
    end: () => {
      guarded(() => {
        cancelFirst?.()
        cancelFirst = undefined
        cancelTick?.()
        cancelTick = undefined
        draw()
      })
    },
    broken: () => broken,
    degrade,
    close: () => {
      const out = finish(false)
      if (out === '') return Promise.resolve()
      return new Promise((resolve) => {
        try {
          stream.write(out, () => {
            resolve()
          })
        } catch {
          resolve()
        }
      })
    },
    restore: () => {
      const out = finish(true)
      try {
        if (out !== '') stream.write(out)
      } catch {
        // The terminal cannot be written to: there is nothing more to restore.
      }
    },
  }
}
