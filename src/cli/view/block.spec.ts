import { describe, expect, it } from 'vitest'
import { fakeClock } from '../../testing/clock.ts'
import type { FakeClock } from '../../testing/clock.ts'
import { CARRIAGE_RETURN, CURSOR_HIDE, CURSOR_SHOW, cursorUp, ERASE_TO_END, ESC, FIRST_FRAME_MS, FRAME_MS, liveBlock, SYNC_BEGIN, SYNC_END, TICK_MS } from './block.ts'
import type { LiveBlock, TerminalSize } from './block.ts'
import type { ViewStream } from './writer.ts'

interface Rig {
  readonly block: LiveBlock
  readonly clock: FakeClock
  readonly writes: string[]
  readonly size: { columns: number, rows: number }
  /** Whether the stream refuses what it is given, as a closed pipe does. */
  readonly refuse: { write: boolean }
  /** The sizes and times the frame was asked for. */
  readonly asked: Array<{ readonly now: number, readonly size: TerminalSize }>
  readonly listeners: Set<() => void>
  readonly resize: (columns: number, rows: number) => void
}

/** A block on a stream that keeps its writes, with a frame of the lines `frame` answers; one fixed line by default. */
function rig(frame: () => readonly string[] = () => ['block']): Rig {
  const clock = fakeClock()
  const writes: string[] = []
  const size = { columns: 80, rows: 24 }
  const refuse = { write: false }
  const asked: Rig['asked'] = []
  const listeners = new Set<() => void>()
  const stream: ViewStream = {
    write: (text, done) => {
      if (refuse.write) throw new Error('EPIPE')
      writes.push(text)
      done?.()
    },
    get columns() {
      return size.columns
    },
    get rows() {
      return size.rows
    },
    on: (_event, listener) => {
      listeners.add(listener)
    },
    off: (_event, listener) => {
      listeners.delete(listener)
    },
  }
  const block = liveBlock(stream, {
    clock,
    frame: (now, given) => {
      asked.push({ now, size: given })
      return frame()
    },
  })
  return {
    block,
    clock,
    writes,
    size,
    refuse,
    asked,
    listeners,
    resize: (columns, rows) => {
      size.columns = columns
      size.rows = rows
      for (const listener of [...listeners]) listener()
    },
  }
}

/** Moves the clock `ms` on, firing each timer on the way in its order. */
function advance(clock: FakeClock, ms: number): void {
  const marker = { reached: false }
  clock.timer(ms, () => {
    marker.reached = true
  })
  while (!marker.reached && clock.fireNext());
}

/** The write that erases a block of `rows` rows. */
const erase = (rows: number): string => `${CARRIAGE_RETURN}${cursorUp(rows)}${ERASE_TO_END}`

describe('liveBlock', () => {
  it('draws nothing before the first frame\'s time, and writes the lines it is given straight', () => {
    const { block, clock, writes, asked } = rig()
    block.start()
    expect(clock.armed).toEqual([FIRST_FRAME_MS])
    advance(clock, FIRST_FRAME_MS - 1)
    block.log(['early'])
    expect(writes).toEqual(['early\n'])
    expect(asked).toEqual([])
    advance(clock, 1)
    // The first frame moves nowhere: no block is there to erase.
    expect(writes).toEqual([
      'early\n',
      `${SYNC_BEGIN}${CURSOR_HIDE}block\n${SYNC_END}`,
    ])
    expect(asked).toEqual([
      {
        now: FIRST_FRAME_MS,
        size: { columns: 80, rows: 24 },
      },
    ])
  })

  it('draws one synchronized write per frame, the log lines above the block', () => {
    const { block, clock, writes } = rig()
    block.start()
    advance(clock, FIRST_FRAME_MS)
    block.log(['one', 'two'])
    block.log(['three'])
    expect(writes).toHaveLength(1)
    advance(clock, FRAME_MS)
    // The return to the line's start, the move up over the old block and its erase, the lines due, the block.
    expect(writes.slice(1)).toEqual([`${SYNC_BEGIN}${erase(1)}one\ntwo\nthree\nblock\n${SYNC_END}`])
    // The cursor was hidden once, by the first frame.
    expect(writes.join('').split(CURSOR_HIDE)).toHaveLength(2)
  })

  it('redraws at most every frame, and only when the frame changed or a line is due, and at each tick', () => {
    let text = 'a'
    const { block, clock, writes } = rig(() => [text])
    block.start()
    advance(clock, FIRST_FRAME_MS)
    expect(writes).toHaveLength(1)
    // Three changes within a frame make one write, at the end of it.
    for (const next of ['b', 'c', 'd']) {
      text = next
      block.log([])
    }
    expect(writes).toHaveLength(1)
    advance(clock, FRAME_MS)
    expect(writes).toHaveLength(2)
    expect(writes[1]).toBe(`${SYNC_BEGIN}${erase(1)}d\n${SYNC_END}`)
    // Nothing changed: nothing is written.
    block.log([])
    advance(clock, FRAME_MS)
    expect(writes).toHaveLength(2)
    // No event for a second: the tick asks for a frame, and the changed text is drawn.
    text = 'e'
    advance(clock, TICK_MS)
    expect(writes).toHaveLength(3)
    expect(writes[2]).toBe(`${SYNC_BEGIN}${erase(1)}e\n${SYNC_END}`)
  })

  it('draws the last frame at once on end, and stops the timers', () => {
    let text = 'a'
    const { block, clock, writes } = rig(() => [text])
    block.start()
    advance(clock, FIRST_FRAME_MS)
    text = 'last'
    block.end()
    // At once, with no wait for the frame's time.
    expect(writes).toHaveLength(2)
    expect(writes[1]).toBe(`${SYNC_BEGIN}${erase(1)}last\n${SYNC_END}`)
    expect(clock.pending()).toBe(0)
    advance(clock, 5 * TICK_MS)
    expect(writes).toHaveLength(2)

    // Before the first frame it only cancels it.
    const early = rig()
    early.block.start()
    expect(early.clock.pending()).toBe(1)
    early.block.end()
    expect(early.clock.pending()).toBe(0)
    expect(early.writes).toEqual([])
  })

  it('erases the block and shows the cursor on restore, once, and waits for the write on close', async () => {
    const restored = rig()
    restored.block.start()
    advance(restored.clock, FIRST_FRAME_MS)
    restored.block.log(['due'])
    restored.block.restore()
    // The block erased, the line still due, the cursor and the end of synchronized output.
    expect(restored.writes.slice(1)).toEqual([`${erase(1)}due\n${CURSOR_SHOW}${SYNC_END}`])
    expect(restored.clock.pending()).toBe(0)
    expect(restored.listeners.size).toBe(0)
    restored.block.restore()
    await restored.block.close()
    restored.block.log(['after'])
    advance(restored.clock, 3 * TICK_MS)
    // Nothing is drawn again: a line after the restore is written straight.
    expect(restored.writes.slice(2)).toEqual(['after\n'])

    const closed = rig()
    closed.block.start()
    advance(closed.clock, FIRST_FRAME_MS)
    await closed.block.close()
    expect(closed.writes.slice(1)).toEqual([`${erase(1)}${CURSOR_SHOW}`])
    expect(closed.clock.pending()).toBe(0)
  })

  it('hands the frame the time and the size, and follows a resize at once', () => {
    const { block, clock, writes, asked, resize, listeners } = rig()
    block.start()
    advance(clock, FIRST_FRAME_MS)
    expect(listeners.size).toBe(1)
    resize(50, 10)
    // At once: no timer has fired.
    expect(writes).toHaveLength(2)
    expect(asked.at(-1)).toEqual({
      now: FIRST_FRAME_MS,
      size: { columns: 50, rows: 10 },
    })
    block.restore()
    expect(listeners.size).toBe(0)
  })

  it.each<[string, (rig: Rig, fail: { frame: boolean }) => void]>([
    [
      'a frame throws',
      ({ clock }, fail) => {
        fail.frame = true
        advance(clock, TICK_MS)
      },
    ],
    [
      'the block is turned off by hand',
      ({ block }) => {
        block.degrade()
      },
    ],
  ])('writes straight once %s', (_name, turnOff) => {
    const fail = { frame: false }
    const made = rig(() => {
      if (fail.frame) throw new Error('no frame')
      return ['block']
    })
    const { block, clock, writes } = made
    block.start()
    advance(clock, FIRST_FRAME_MS)
    expect(block.broken()).toBe(false)
    block.log(['still due'])
    turnOff(made, fail)
    // The block is erased, the line still due is written once, the cursor is shown, and no timer is left.
    expect(block.broken()).toBe(true)
    expect(writes.slice(1)).toEqual([`${erase(1)}still due\n${CURSOR_SHOW}${SYNC_END}`])
    expect(clock.pending()).toBe(0)
    expect(made.listeners.size).toBe(0)

    // The lines that come after are written as they are, and nothing is armed or drawn again.
    block.start()
    block.log(['later'])
    advance(clock, 3 * TICK_MS)
    block.end()
    expect(writes.slice(2)).toEqual(['later\n'])
    expect(writes.slice(2).join('')).not.toContain(ESC)
    expect(clock.pending()).toBe(0)
  })

  it.each<[string, readonly string[]]>([
    [
      'one empty line',
      [''],
    ],
    [
      'no line',
      [],
    ],
  ])('draws nothing for a frame of %s, and erases the block drawn before it', (_name, empty) => {
    let lines: readonly string[] = empty
    const { block, clock, writes } = rig(() => lines)
    block.start()
    advance(clock, FIRST_FRAME_MS)
    // Nothing is written, and the cursor stays where it is.
    expect(writes).toEqual([])
    block.log([])
    advance(clock, TICK_MS)
    expect(writes).toEqual([])

    // A block that shrinks to nothing is erased, once, and the next empty frame writes nothing.
    lines = ['block']
    block.log([])
    advance(clock, FRAME_MS)
    expect(writes).toEqual([`${SYNC_BEGIN}${CURSOR_HIDE}block\n${SYNC_END}`])
    lines = empty
    advance(clock, TICK_MS)
    expect(writes.slice(1)).toEqual([`${SYNC_BEGIN}${erase(1)}${SYNC_END}`])
    advance(clock, TICK_MS)
    expect(writes).toHaveLength(2)
  })

  it('turns the block off when a straight write throws, and writes straight after', () => {
    const { block, clock, writes, refuse } = rig()
    block.start()
    expect(block.broken()).toBe(false)
    refuse.write = true
    expect(() => block.log(['lost'])).not.toThrow()
    // The line is lost, the first frame's timer is gone, and the block is off.
    expect(block.broken()).toBe(true)
    expect(clock.pending()).toBe(0)
    refuse.write = false
    block.log(['kept'])
    advance(clock, FIRST_FRAME_MS + TICK_MS)
    expect(writes).toEqual(['kept\n'])

    // A write that throws once the block is off is lost, and nothing more is turned off or armed.
    refuse.write = true
    expect(() => block.log(['lost too'])).not.toThrow()
    expect(() => block.end()).not.toThrow()
    expect(writes).toEqual(['kept\n'])
  })

  it.each<[string, (block: LiveBlock) => unknown, string]>([
    [
      'restore',
      block => block.restore(),
      `${CURSOR_SHOW}${SYNC_END}`,
    ],
    [
      'close',
      block => block.close(),
      CURSOR_SHOW,
    ],
    [
      'degrade',
      block => block.degrade(),
      `${CURSOR_SHOW}${SYNC_END}`,
    ],
  ])('draws no block after a frame that calls %s on it, and leaves the cursor shown', (_name, leave, tail) => {
    let leaving = false
    // The leaving frame is a new one, which the block would draw if it were still on.
    const made = rig(() => {
      if (!leaving) return ['block']
      leave(made.block)
      return ['changed']
    })
    const { block, clock, writes } = made
    block.start()
    advance(clock, FIRST_FRAME_MS)
    expect(writes).toEqual([`${SYNC_BEGIN}${CURSOR_HIDE}block\n${SYNC_END}`])
    // The next frame leaves the block: what it wrote is the block's own farewell, and nothing is drawn after it.
    leaving = true
    block.log(['due'])
    advance(clock, FRAME_MS)
    expect(writes.slice(1)).toEqual([`${erase(1)}due\n${tail}`])
    const last = writes.join('')
    expect(last.lastIndexOf(CURSOR_SHOW)).toBeGreaterThan(last.lastIndexOf(CURSOR_HIDE))
    expect(clock.pending()).toBe(0)
    advance(clock, 3 * TICK_MS)
    expect(writes).toHaveLength(2)
  })
})
