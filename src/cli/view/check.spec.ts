import { describe, expect, it } from 'vitest'
import type { CheckEvent, CheckRequest } from '../../core/check.ts'
import { CHECK_REQUESTS } from '../../core/event-schema.ts'
import { providerCheck } from '../../testing/check.ts'
import { fakeClock } from '../../testing/clock.ts'
import { fakeTerminal } from '../../testing/terminal.ts'
import { checkFrame, checkHeartbeat, checkWriter, foldCheck, REQUEST_WORDS, startCheckState } from './check.ts'
import type { CheckViewState } from './check.ts'
import { ASCII_GLYPHS, UNICODE_GLYPHS } from './glyphs.ts'
import { widthOf } from './width.ts'
import type { ViewStream } from './writer.ts'

const SECOND = 1000
const MINUTE = 60 * SECOND

/** The events of a check, each folded at its time: `[time, event]` in order. */
function folded(...steps: Array<readonly [number, CheckEvent]>): CheckViewState {
  return steps.reduce((state, [at, event]) => foldCheck(state, event, at), startCheckState())
}

const start = (...providers: string[]): CheckEvent => ({ type: 'check:start', providers })
function asks(provider: string, request: CheckRequest, deadlineMs: number): CheckEvent {
  return {
    type: 'check:request',
    provider,
    request,
    deadlineMs,
  }
}
function ends(provider: string, over: Parameters<typeof providerCheck>[0] = {}): CheckEvent {
  return {
    type: 'check:end',
    check: providerCheck({
      provider: { id: provider, model: 'local-model' },
      passed: true,
      ...over,
    }),
  }
}

/** Decision 17's check: `local` has ended; `research` has waited on its first request since the start, and `api` on its count since 3 s before. */
function twoWaiting(): CheckViewState {
  return folded(
    [
      0,
      start('local', 'research', 'api'),
    ],
    [
      0,
      asks('local', 'read', 10 * SECOND),
    ],
    [
      0,
      asks('research', 'first', 5 * MINUTE),
    ],
    [
      0,
      asks('api', 'first', 5 * MINUTE),
    ],
    [
      4200,
      ends('local'),
    ],
    [
      69 * SECOND,
      asks('api', 'count', 10 * SECOND),
    ],
  )
}

const NOW = 72 * SECOND
const WIDE = { columns: 80, rows: 24, glyphs: UNICODE_GLYPHS }
const rule = (width: number): string => `${'─'.repeat(width)} 1m12s ──`

describe('checkFrame', () => {
  it('draws each waiting provider\'s request and time under the rule at 80 columns', () => {
    expect(checkFrame(twoWaiting(), NOW, WIDE)).toEqual([
      rule(70),
      'research  first request, 1m12s of 5m00s',
      'api       token count, 3s of 10s',
    ])
    expect(checkFrame(twoWaiting(), NOW, { ...WIDE, glyphs: ASCII_GLYPHS })[0]).toBe(`${'-'.repeat(70)} 1m12s --`)
  })

  it('drops the deadline below 60 columns, and fits each row in 39 at 40', () => {
    expect(checkFrame(twoWaiting(), NOW, { ...WIDE, columns: 60 }).slice(1)).toEqual([
      'research  first request, 1m12s of 5m00s',
      'api       token count, 3s of 10s',
    ])
    expect(checkFrame(twoWaiting(), NOW, { ...WIDE, columns: 59 })).toEqual([
      rule(49),
      'research  first request, 1m12s',
      'api       token count, 3s',
    ])
    const narrow = checkFrame(twoWaiting(), NOW, { ...WIDE, columns: 40 })
    expect(narrow).toEqual([
      rule(30),
      'research  first request, 1m12s',
      'api       token count, 3s',
    ])
    for (const line of narrow) expect(widthOf(line)).toBeLessThanOrEqual(39)
    // A name that fills the label column, a third of the columns at most, is cut to it with the ellipsis, so the row still fits.
    const long = folded(
      [
        0,
        start('a-provider-with-a-long-name'),
      ],
      [
        0,
        asks('a-provider-with-a-long-name', 'thinking', 5 * MINUTE),
      ],
    )
    expect(checkFrame(long, NOW, { ...WIDE, columns: 40 }).slice(1)).toEqual(['a-provider-… thinking lowered, 1m12s'])
  })

  it('draws one line below 40 columns', () => {
    expect(checkFrame(twoWaiting(), NOW, { ...WIDE, columns: 39 })).toEqual(['checking 2 of 3, 1m12s'])
    expect(checkFrame(twoWaiting(), NOW, { ...WIDE, columns: 12 })).toEqual(['checking 2…'])
    expect(checkFrame(twoWaiting(), NOW, { ...WIDE, columns: 12, glyphs: ASCII_GLYPHS })).toEqual(['checking...'])
    // Under 4 rows, and once no provider waits, nothing is drawn.
    expect(checkFrame(twoWaiting(), NOW, { ...WIDE, rows: 3 })).toEqual([])
    const done = foldCheck(foldCheck(twoWaiting(), ends('research'), NOW), ends('api'), NOW)
    expect(checkFrame(done, NOW, WIDE)).toEqual([])
    expect(checkFrame(startCheckState(), NOW, WIDE)).toEqual([])
  })

  it('ends at +n more past the rows', () => {
    const names = Array.from({ length: 10 }, (_, index) => `provider${index}`)
    const many = folded(
      [
        0,
        start(...names),
      ],
      ...names.map(name => [
        0,
        asks(name, 'first', 5 * MINUTE),
      ] as const),
    )
    // At most 8 lines: the rule, six rows and the last row, which counts the four more.
    const tall = checkFrame(many, NOW, WIDE)
    expect(tall).toHaveLength(8)
    expect(tall.slice(1, 7).map(line => line.slice(0, 9))).toEqual(names.slice(0, 6))
    expect(tall.at(-1)).toBe('+4 more')
    // At most the rows less two.
    expect(checkFrame(many, NOW, { ...WIDE, rows: 6 })).toEqual([
      rule(70),
      'provider0 first request, 1m12s of 5m00s',
      'provider1 first request, 1m12s of 5m00s',
      '+8 more',
    ])
    // Where the rows hold the rule and one row alone, that row stands for every provider: none is counted nowhere.
    expect(checkFrame(many, NOW, { ...WIDE, rows: 4 })).toEqual([
      rule(70),
      '+10 more',
    ])
    // At every height the rows shown and the `n` of the last row add up to the providers that wait.
    for (let rows = 4; rows <= 24; rows++) {
      const lines = checkFrame(many, NOW, { ...WIDE, rows }).slice(1)
      const more = lines.filter(line => line.startsWith('+')).map(line => Number(/^\+(\d+) more$/.exec(line)?.[1]))
      const shown = lines.filter(line => line.startsWith('provider')).length
      expect(shown + (more[0] ?? 0), `${rows} rows`).toBe(10)
      expect(lines.length + 1, `${rows} rows`).toBeLessThanOrEqual(Math.min(8, rows - 2))
    }
    // One provider is a row at 4 rows: nothing is left out.
    expect(checkFrame(folded([
      0,
      start('provider0'),
    ], [
      0,
      asks('provider0', 'first', 5 * MINUTE),
    ]), NOW, { ...WIDE, rows: 4 })).toEqual([
      rule(70),
      'provider0 first request, 1m12s of 5m00s',
    ])
    // Rows that fit every provider need no last row.
    const few = names.slice(0, 7)
    const seven = folded([
      0,
      start(...few),
    ], ...few.map(name => [
      0,
      asks(name, 'first', 5 * MINUTE),
    ] as const))
    expect(checkFrame(seven, NOW, WIDE)).toHaveLength(8)
    expect(checkFrame(seven, NOW, WIDE).at(-1)).toBe('provider6 first request, 1m12s of 5m00s')
  })

  it('counts a provider that has named no request in the last row, at 4 rows and at 5', () => {
    // `api` waits and has named no request: it has no row of its own, and is one of the providers `+<n> more` stands for.
    const three = folded(
      [
        0,
        start('local', 'research', 'api'),
      ],
      [
        0,
        asks('local', 'first', 5 * MINUTE),
      ],
      [
        0,
        asks('research', 'first', 5 * MINUTE),
      ],
    )
    expect(checkFrame(three, NOW, { ...WIDE, rows: 4 })).toEqual([
      rule(70),
      '+3 more',
    ])
    expect(checkFrame(three, NOW, { ...WIDE, rows: 5 })).toEqual([
      rule(70),
      'local     first request, 1m12s of 5m00s',
      '+2 more',
    ])
    // The rows hold every provider that named a request, and the one that has not still shows in the count.
    const two = folded([
      0,
      start('local', 'api'),
    ], [
      0,
      asks('local', 'first', 5 * MINUTE),
    ])
    expect(checkFrame(two, NOW, { ...WIDE, rows: 5 })).toEqual([
      rule(70),
      'local     first request, 1m12s of 5m00s',
      '+1 more',
    ])
    // At every height the rows shown and the `n` of the last row add up to the providers that wait, and the panel keeps to its lines.
    for (let rows = 4; rows <= 24; rows++) {
      const lines = checkFrame(three, NOW, { ...WIDE, rows }).slice(1)
      const more = lines.filter(line => line.startsWith('+')).map(line => Number(/^\+(\d+) more$/.exec(line)?.[1]))
      const shown = lines.filter(line => !line.startsWith('+')).length
      expect(shown + (more[0] ?? 0), `${rows} rows`).toBe(3)
      expect(lines.length + 1, `${rows} rows`).toBeLessThanOrEqual(Math.min(8, rows - 2))
    }
  })

  it('names each request as REQUEST_WORDS does', () => {
    expect(REQUEST_WORDS).toEqual({
      read: 'server read',
      first: 'first request',
      prompt: 'prompt mode',
      thinking: 'thinking lowered',
      limit: 'reply limit',
      count: 'token count',
    })
    expect(Object.keys(REQUEST_WORDS)).toEqual([...CHECK_REQUESTS])
    for (const request of CHECK_REQUESTS) {
      const state = folded([
        0,
        start('api'),
      ], [
        0,
        asks('api', request, SECOND),
      ])
      expect(checkFrame(state, SECOND, WIDE)[1], request).toBe(`api       ${REQUEST_WORDS[request]}, 1s of 1s`)
    }
  })

  it('shows a provider that never reads or counts, and gives it no row before its first request', () => {
    // A provider with no server to read and no count to ask sends its first request and its verdict alone.
    const plain = folded(
      [
        0,
        start('local', 'research'),
      ],
      [
        0,
        asks('local', 'first', 5 * MINUTE),
      ],
    )
    // `research` has named no request yet: it is counted as waiting, with no row of its own, and the last row counts it.
    expect(checkFrame(plain, NOW, WIDE)).toEqual([
      rule(70),
      'local     first request, 1m12s of 5m00s',
      '+1 more',
    ])
    expect(checkFrame(plain, NOW, { ...WIDE, columns: 20 })).toEqual(['checking 2 of 2, 1…'])
    const over = foldCheck(plain, ends('local'), 3 * SECOND)
    expect(checkFrame(over, NOW, WIDE)).toEqual([
      rule(70),
      '+1 more',
    ])
    // Each request replaces the one before it, and its time starts at its own event.
    const next = folded(
      [
        0,
        start('local'),
      ],
      [
        0,
        asks('local', 'first', 5 * MINUTE),
      ],
      [
        20 * SECOND,
        asks('local', 'prompt', 5 * MINUTE),
      ],
    )
    expect(checkFrame(next, 50 * SECOND, WIDE).slice(1)).toEqual(['local     prompt mode, 30s of 5m00s'])
  })

  it('draws a provider\'s id inert, and cuts it to the label column', () => {
    const hidden = `lo${String.fromCharCode(0x202E)}cal`
    const state = folded([
      0,
      start(hidden),
    ], [
      0,
      asks(hidden, 'first', 5 * MINUTE),
    ])
    // The label holds the whole id as it is shown, `<U+202E>` for the character, and one column more.
    expect(checkFrame(state, NOW, WIDE)[1]).toBe('lo<U+202E>cal first request, 1m12s of 5m00s')
    // At 40 columns the label is 13 columns at most, and the id is cut to it.
    expect(checkFrame(state, NOW, { ...WIDE, columns: 40 })[1]).toBe('lo<U+202E>c… first request, 1m12s')
    expect(checkFrame(state, NOW, WIDE).join('')).not.toContain(String.fromCharCode(0x202E))
  })

  it('keeps ids that share a prefix apart: the label is as wide as the longest waiting id and one more, up to a third of the columns', () => {
    const ids = ['lmstudio-qwen', 'lmstudio-gemma']
    const both = folded([
      0,
      start(...ids),
    ], ...ids.map(id => [
      0,
      asks(id, 'first', 5 * MINUTE),
    ] as const))
    // At 80 columns each row shows its whole id, and the words that follow start in one column.
    expect(checkFrame(both, NOW, WIDE)).toEqual([
      rule(70),
      'lmstudio-qwen  first request, 1m12s of 5m00s',
      'lmstudio-gemma first request, 1m12s of 5m00s',
    ])
    // The column is the waiting ids': it narrows to the longest that is left, and to 10 columns at least.
    const gemma = foldCheck(both, ends('lmstudio-qwen'), NOW)
    expect(checkFrame(gemma, NOW, WIDE).slice(1)).toEqual(['lmstudio-gemma first request, 1m12s of 5m00s'])
    expect(checkFrame(twoWaiting(), NOW, WIDE)[1]).toBe('research  first request, 1m12s of 5m00s')
    // A third of the columns at most, rounded down: 26 at 80 columns, 13 at 40 and 13 at 41, and an id past it is cut with the ellipsis.
    const long = 'a-provider-with-a-long-name-and-more'
    const wide = folded([
      0,
      start(long),
    ], [
      0,
      asks(long, 'first', 5 * MINUTE),
    ])
    expect(checkFrame(wide, NOW, WIDE)[1]).toBe('a-provider-with-a-long-n… first request, 1m12s of 5m00s')
    expect(checkFrame(wide, NOW, { ...WIDE, columns: 41 })[1]).toBe('a-provider-… first request, 1m12s')
    expect(checkFrame(wide, NOW, { ...WIDE, columns: 80, glyphs: ASCII_GLYPHS })[1]).toBe('a-provider-with-a-long... first request, 1m12s of 5m00s')
    // The id fits its column from the length of the column less one: 25 columns of id in 26.
    const fits = 'a-provider-with-a-long-na'
    const exact = folded([
      0,
      start(fits),
    ], [
      0,
      asks(fits, 'first', 5 * MINUTE),
    ])
    expect(checkFrame(exact, NOW, WIDE)[1]).toBe(`${fits} first request, 1m12s of 5m00s`)
    // Every row stays within the columns less one.
    for (const columns of [40, 41, 59, 60, 80, 120]) {
      for (const line of checkFrame(both, NOW, { ...WIDE, columns })) expect(widthOf(line), `${columns} columns`).toBeLessThanOrEqual(columns - 1)
    }
  })
})

describe('checkHeartbeat', () => {
  it('words the heartbeat as Decision 17', () => {
    const state = folded(
      [
        0,
        start('local', 'research', 'api'),
      ],
      [
        0,
        asks('research', 'first', 5 * MINUTE),
      ],
      [
        0,
        asks('api', 'first', 5 * MINUTE),
      ],
      [
        4200,
        ends('local'),
      ],
      [
        57 * SECOND,
        asks('api', 'count', 10 * SECOND),
      ],
    )
    expect(checkHeartbeat(state, MINUTE)).toBe('[1m00s] checking 2 of 3 provider(s): research (first request, 1m00s), api (token count, 3s)')
    expect(checkHeartbeat(state, 2 * MINUTE)).toBe('[2m00s] checking 2 of 3 provider(s): research (first request, 2m00s), api (token count, 1m03s)')
    // A provider that has named no request yet is named alone, and an id is made inert.
    const hidden = `lo${String.fromCharCode(0x202E)}cal`
    expect(checkHeartbeat(folded([
      0,
      start(hidden),
    ]), MINUTE)).toBe('[1m00s] checking 1 of 1 provider(s): lo<U+202E>cal')
  })
})

describe('foldCheck', () => {
  it('moves a provider from waiting to ended on its record, and keeps the order of check:start', () => {
    const state = twoWaiting()
    expect(state.providers).toEqual(['local', 'research', 'api'])
    expect(state.ended.map(check => check.provider.id)).toEqual(['local'])
    expect(state.startedAt).toBe(0)
    expect(state.waiting.get('local')).toBeUndefined()
    expect(state.waiting.get('api')).toEqual({ request: 'count', since: 69 * SECOND, deadlineMs: 10 * SECOND })
    // The state it folds from is left as it was.
    const before = structuredClone([...state.waiting])
    foldCheck(state, ends('api'), NOW)
    expect([...state.waiting]).toEqual(before)
    // check:start begins a state again.
    expect(foldCheck(state, start('api'), NOW)).toEqual({
      providers: ['api'],
      waiting: new Map(),
      ended: [],
      startedAt: NOW,
    })
  })
})

describe('checkWriter', () => {
  /** A writer of `mode` on a stream that keeps what it is given, and the clock its timers run on. */
  function writerOf(mode: Parameters<typeof checkWriter>[0]): { writer: ReturnType<typeof checkWriter>, written: () => string[], clock: ReturnType<typeof fakeClock> } {
    const clock = fakeClock()
    const texts: string[] = []
    const stderr: ViewStream = {
      write: (text) => {
        texts.push(text)
        return true
      },
    }
    return {
      writer: checkWriter(mode, {
        stderr,
        env: {},
        platform: 'linux',
        clock,
        color: false,
      }),
      written: () => texts.join('').split('\n').slice(0, -1),
      clock,
    }
  }

  it('words the heartbeat after a quiet minute: each line pushes it back, and the last check ends it', () => {
    const { writer, written, clock } = writerOf('plain')
    // A line before the check starts arms nothing: no provider waits.
    writer.line('warning', 'warning: a setting')
    expect(clock.pending()).toBe(0)
    writer.sink(start('local', 'research'))
    expect(clock.armed).toEqual([60_000])
    // A request is no line: it leaves the minute as it was.
    writer.sink(asks('local', 'first', 5 * MINUTE))
    writer.sink(asks('research', 'first', 5 * MINUTE))
    expect(clock.armed).toEqual([60_000])
    // A line at 50 s pushes the heartbeat to 110 s, and the lines of a check that ends, and any line of the CLI's, do too.
    clock.timer(50 * SECOND, () => writer.line('notice', 'a line'))
    expect(clock.fireNext()).toBe(true)
    expect(clock.now()).toBe(50 * SECOND)
    expect(clock.armed.at(-1)).toBe(60_000)
    expect(clock.pending()).toBe(1)
    expect(clock.fireNext()).toBe(true)
    expect(clock.now()).toBe(110 * SECOND)
    expect(written().filter(line => line.startsWith('['))).toEqual([
      '[1m50s] checking 2 of 2 provider(s): local (first request, 1m50s), research (first request, 1m50s)',
    ])
    // It is armed again by the heartbeat itself.
    expect(clock.pending()).toBe(1)
    writer.sink(ends('local'))
    expect(clock.pending()).toBe(1)
    writer.sink(ends('research', { passed: false }))
    expect(clock.pending()).toBe(0)
    // Lines after the last end arm nothing, and the summary sums the records folded.
    writer.line('notice', 'interrupted')
    expect(clock.pending()).toBe(0)
    writer.summary()
    expect(written().at(-1)).toBe('checked 2 provider(s): 1 passed, 1 did not')
    expect(written()[0]).toBe('warning: a setting')
    expect(written()[1]).toBe('checking 2 provider(s): local, research')
  })

  it('writes no summary under json and none, and the warnings and errors alone under none', () => {
    const json = writerOf('json')
    json.writer.sink(start('local'))
    json.writer.sink(ends('local'))
    json.writer.summary()
    json.writer.line('warning', 'warning: a setting')
    expect(json.written()).toEqual([
      '{"type":"check:start","providers":["local"]}',
      expect.stringMatching(/^\{"type":"check:end","check":\{"provider":\{"id":"local","model":"local-model"\}/),
      '{"type":"cli:line","level":"warning","text":"warning: a setting"}',
    ])
    expect(json.clock.pending()).toBe(0)

    const none = writerOf('none')
    none.writer.sink(start('local'))
    none.writer.sink(ends('local'))
    none.writer.summary()
    none.writer.line('banner', 'checking')
    none.writer.line('notice', 'interrupted')
    none.writer.line('warning', 'warning: a setting')
    none.writer.line('error', 'Error: broken')
    expect(none.written()).toEqual(['warning: a setting', 'Error: broken'])
  })

  it('turns the panel off, and goes on writing the lines, when the view fails on an event', () => {
    const clock = fakeClock()
    const terminal = fakeTerminal({ columns: 80, rows: 24 })
    const writer = checkWriter('live', {
      stderr: terminal.stream,
      env: { LANG: 'en_US.UTF-8' },
      platform: 'linux',
      clock,
      color: false,
    })
    writer.sink(start('local', 'research'))
    writer.sink(asks('local', 'first', 5 * MINUTE))
    writer.sink(asks('research', 'first', 5 * MINUTE))
    // The first frame, 500 ms in: the panel is on the screen under the start line, and the cursor is hidden.
    expect(clock.fireNext()).toBe(true)
    expect(terminal.screen().filter(row => row !== '')).toEqual([
      'checking 2 provider(s): local, research',
      `${'─'.repeat(73)} 1s ──`,
      'local     first request, 1s of 5m00s',
      'research  first request, 1s of 5m00s',
    ])
    expect(terminal.cursorVisible()).toBe(false)
    // A record the fold cannot read turns the block off: the panel is erased, the cursor shown, and the timers are gone.
    writer.sink({ type: 'check:end', check: undefined } as never)
    expect(terminal.screen().filter(row => row !== '')).toEqual(['checking 2 provider(s): local, research'])
    expect(terminal.cursorVisible()).toBe(true)
    expect(clock.pending()).toBe(0)
    // The lines of the next provider that ends are written straight.
    writer.sink(ends('local'))
    expect(terminal.screen().filter(row => row !== '').at(-1)).toBe('✓ local: passed (0.0s)')
  })
})
