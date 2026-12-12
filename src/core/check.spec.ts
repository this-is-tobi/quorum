import { describe, expect, it } from 'vitest'
import { fakeClock, settle } from '../testing/clock.ts'
import { CHECK_CAP_TOKENS, CHECK_LIMIT_TOKENS, CHECK_LIST_TEXT, CHECK_OK_TEXT, CHECK_REPLY_TOKENS, CHECK_SYSTEM, CHECK_TIMEOUT_MS, checkProvider as run } from './check.ts'
import type { CheckEvent, CheckRequest, ProviderCheck } from './check.ts'
import { ProviderError } from './errors.ts'
import { checkEventSchema, providerCheckSchema } from './event-schema.ts'
import type { CompletionRequest, CompletionResponse, Provider } from './ports.ts'
import { READ_TIMEOUT_MS } from './servers.ts'

/** What a JSON line holds once read back: the data a program reads. */
const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

/**
 * `checkProvider`, with every event it sends and the record it returns read back through their schemas, as a program reads them off
 * a JSON line: each is one the schema holds, written in the order the schema lists, so no record these tests build is one it refuses.
 */
async function checkProvider(provider: Provider, options: Parameters<typeof run>[1] = {}): Promise<ProviderCheck> {
  const sent: CheckEvent[] = []
  const check = await run(provider, {
    ...options,
    events: (event) => {
      sent.push(event)
      options.events?.(event)
    },
  })
  for (const event of sent) {
    expect(checkEventSchema.parse(wire(event)), event.type).toEqual(wire(event))
    expect(JSON.stringify(checkEventSchema.parse(wire(event))), event.type).toBe(JSON.stringify(wire(event)))
  }
  expect(providerCheckSchema.parse(wire(check))).toEqual(wire(check))
  expect(JSON.stringify(providerCheckSchema.parse(wire(check)))).toBe(JSON.stringify(check))
  return check
}

const OK = JSON.stringify({ ok: true })
function items(count: number): string {
  return JSON.stringify({
    items: Array.from({ length: count }, (_, index) => index + 1),
  })
}

/** What a scripted provider does with one request: a reply, or an error to throw. */
type Script = (request: CompletionRequest, index: number) => CompletionResponse | Error | Promise<CompletionResponse>

interface Fake extends Provider {
  readonly requests: CompletionRequest[]
}

/** A provider `local` that answers each request from `script`, and records them. */
function fake(script: Script, stated: Partial<Provider> = {}): Fake {
  const requests: CompletionRequest[] = []
  return {
    id: 'local',
    model: 'local-model',
    requests,
    ...stated,
    complete: async (request) => {
      requests.push(request)
      const answer = await script(request, requests.length - 1)
      if (answer instanceof Error) throw answer
      return answer
    },
  }
}

const reply = (text: string, extra: Partial<CompletionResponse> = {}): CompletionResponse => ({ text, model: 'local-model', ...extra })
const usage = (outputTokens: number): CompletionResponse['usage'] => ({ inputTokens: 40, outputTokens })
const isList = (request: CompletionRequest): boolean => request.output.name === 'list'

/** The failure of a server that cannot hold the structured format. */
function refusedFormat(): ProviderError {
  return new ProviderError({
    providerId: 'local',
    kind: 'http',
    status: 400,
    message: 'refused',
    refused: 'structuredOutput',
  })
}
function onlyReasoning(): ProviderError {
  return new ProviderError({
    providerId: 'local',
    kind: 'no-answer',
    message: 'reasoning only',
    noAnswer: 'thinking',
  })
}
function cutAt(outputTokens: number): ProviderError {
  return new ProviderError({
    providerId: 'local',
    kind: 'truncated',
    message: 'cut',
    noAnswer: 'reply',
    usage: { inputTokens: 40, outputTokens },
  })
}

describe('checkProvider', () => {
  it('sends the mode request alone to a provider that answers it, then the limit request', async () => {
    const local = fake(request => isList(request)
      ? cutAt(CHECK_LIMIT_TOKENS)
      : reply(OK, {
          usage: usage(8),
        }))
    const check = await checkProvider(local, {
      clock: fakeClock(),
    })
    expect(local.requests).toHaveLength(2)
    expect(local.requests.map(request => request.system)).toEqual([CHECK_SYSTEM, CHECK_SYSTEM])
    expect(local.requests.map(request => request.messages)).toEqual([
      [
        { role: 'user', content: CHECK_OK_TEXT },
      ],
      [
        { role: 'user', content: CHECK_LIST_TEXT },
      ],
    ])
    expect(local.requests.map(request => request.replyTokens)).toEqual([CHECK_REPLY_TOKENS, CHECK_LIMIT_TOKENS])
    expect(local.requests.map(request => request.output.name)).toEqual(['check', 'list'])
    expect(local.requests.every(request => request.structuredOutput === undefined && request.thinking === undefined)).toBe(true)
    expect(check).toMatchObject({
      provider: { id: 'local', model: 'local-model' },
      reached: { outcome: 'answered' },
      json: 'works',
      answer: 'reply',
      limit: { outcome: 'honoured', outputTokens: CHECK_LIMIT_TOKENS },
      requests: 2,
      capped: false,
      settings: {},
      passed: true,
    })
  })

  it('moves to prompt mode only when the format failed and the provider states it may', async () => {
    const script: Script = request => request.structuredOutput === 'prompt'
      ? (isList(request)
          ? cutAt(60)
          : reply(OK))
      : refusedFormat()
    const adapting = fake(script, {
      adapts: { prompt: true },
    })
    const check = await checkProvider(adapting, {
      clock: fakeClock(),
    })
    expect(adapting.requests.map(request => request.structuredOutput)).toEqual([undefined, 'prompt', 'prompt'])
    expect(check).toMatchObject({
      requests: 3,
      json: 'prompt-works',
      answer: 'reply',
      settings: { structuredOutput: 'prompt' },
      passed: false,
    })

    const fixed = fake(script)
    const stuck = await checkProvider(fixed, {
      clock: fakeClock(),
    })
    expect(fixed.requests).toHaveLength(1)
    expect(stuck).toMatchObject({
      requests: 1,
      json: 'fails',
      reached: { outcome: 'answered' },
      settings: {},
      passed: false,
    })
    expect(stuck.limit).toBeUndefined()
  })

  it('reports a format that fails in both modes, with nothing to set', async () => {
    const adapting = fake(() => refusedFormat(), {
      adapts: { prompt: true },
    })
    const check = await checkProvider(adapting, {
      clock: fakeClock(),
    })
    expect(adapting.requests).toHaveLength(2)
    expect(check).toMatchObject({ json: 'fails', settings: {}, passed: false })
  })

  it('lowers thinking when the answer sat only in reasoning, and suggests the level that answered', async () => {
    const local = fake(request => request.thinking === 'low'
      ? (isList(request)
          ? cutAt(64)
          : reply(OK))
      : onlyReasoning(), {
      thinking: 'default',
      adapts: { thinking: 'low' },
    })
    const check = await checkProvider(local, {
      clock: fakeClock(),
    })
    expect(local.requests.map(request => request.thinking)).toEqual([undefined, 'low', 'low'])
    expect(check).toMatchObject({
      answer: 'reply-with-thinking-lowered',
      lowered: 'low',
      json: 'works',
      settings: { thinking: 'low' },
      requests: 3,
      passed: false,
    })

    const none = fake(() => onlyReasoning())
    const stuck = await checkProvider(none, {
      clock: fakeClock(),
    })
    expect(none.requests).toHaveLength(1)
    expect(stuck).toMatchObject({ answer: 'reasoning-only', settings: {}, passed: false })
    expect(stuck.json).toBeUndefined()

    const still = fake(() => onlyReasoning(), {
      thinking: 'default',
      adapts: { thinking: 'off' },
    })
    const unmoved = await checkProvider(still, {
      clock: fakeClock(),
    })
    expect(still.requests.map(request => request.thinking)).toEqual([undefined, 'off'])
    expect(unmoved).toMatchObject({ answer: 'reasoning-only', settings: {} })
    expect(unmoved.lowered).toBeUndefined()
  })

  it.each([
    [
      'a cut-off at 64',
      cutAt(64),
      'honoured',
    ],
    [
      'a cut-off with no usage reported',
      new ProviderError({
        providerId: 'local',
        kind: 'truncated',
        message: 'cut',
        noAnswer: 'reply',
      }),
      'honoured',
    ],
    [
      '210 output tokens',
      reply(items(100), {
        usage: usage(210),
      }),
      'ignored',
    ],
    [
      'a whole list of 400',
      reply(items(400)),
      'ignored',
    ],
    [
      'an unflagged cut list',
      reply('{"items": [1, 2, 3, 4'),
      'misreported',
    ],
    [
      'a short list under the limit',
      reply(items(20), {
        usage: usage(40),
      }),
      'unknown',
    ],
    [
      'a refused request',
      new ProviderError({
        providerId: 'local',
        kind: 'http',
        status: 500,
        message: 'down',
      }),
      'unknown',
    ],
  ])('reads %s as a limit %s', async (_name, answer, outcome) => {
    const local = fake(request => isList(request)
      ? answer
      : reply(OK))
    const check = await checkProvider(local, {
      clock: fakeClock(),
    })
    expect(check.limit?.outcome).toBe(outcome)
    expect(check.passed).toBe(outcome === 'honoured' || (outcome === 'unknown' && check.limit?.failure === undefined))
  })

  it('fails a check whose limit request failed, with the failure on the limit', async () => {
    const local = fake(request => isList(request)
      ? new ProviderError({
          providerId: 'local',
          kind: 'http',
          status: 500,
          message: 'down',
        })
      : reply(OK))
    const check = await checkProvider(local, {
      clock: fakeClock(),
    })
    expect(check.limit).toEqual({
      outcome: 'unknown',
      failure: { kind: 'http', status: 500 },
    })
    expect(check.passed).toBe(false)
  })

  it('reads a list that abbreviates itself in few tokens as a limit it could not check, and passes it', async () => {
    const abbreviated = '{"items": [1, 2, 3, ..., 400]}'
    const local = fake(request => isList(request)
      ? reply(abbreviated, {
          usage: usage(18),
        })
      : reply(OK))
    const check = await checkProvider(local, {
      clock: fakeClock(),
    })
    expect(check.limit).toEqual({ outcome: 'unknown', outputTokens: 18 })
    expect(check.passed).toBe(true)

    const unreported = fake(request => isList(request)
      ? reply(abbreviated)
      : reply(OK))
    const accused = await checkProvider(unreported, {
      clock: fakeClock(),
    })
    expect(accused.limit).toEqual({ outcome: 'misreported' })
    expect(accused.passed).toBe(false)
  })

  it('reads a mode request cut at its budget with no object as a format that failed, not a failed connection', async () => {
    const script: Script = request => request.structuredOutput === 'prompt'
      ? (isList(request)
          ? cutAt(60)
          : reply(OK))
      : cutAt(CHECK_REPLY_TOKENS)
    const adapting = fake(script, {
      adapts: { prompt: true },
    })
    const moved = await checkProvider(adapting, {
      clock: fakeClock(),
    })
    expect(adapting.requests.map(request => request.structuredOutput)).toEqual([undefined, 'prompt', 'prompt'])
    expect(moved).toMatchObject({
      reached: { outcome: 'answered' },
      json: 'prompt-works',
      settings: { structuredOutput: 'prompt' },
    })

    const fixed = fake(script)
    const stuck = await checkProvider(fixed, {
      clock: fakeClock(),
    })
    expect(fixed.requests).toHaveLength(1)
    expect(stuck).toMatchObject({
      reached: { outcome: 'answered' },
      json: 'fails',
      settings: {},
      passed: false,
    })
    expect(stuck.limit).toBeUndefined()
  })

  it('stops at the first request for an unreachable server or a refused key, naming each', async () => {
    const down = fake(() => new ProviderError({ providerId: 'local', kind: 'network', message: 'down' }))
    expect(await checkProvider(down, {
      clock: fakeClock(),
    })).toMatchObject({
      reached: {
        outcome: 'unreachable',
        failure: { kind: 'network' },
      },
      requests: 1,
      passed: false,
    })
    expect(down.requests).toHaveLength(1)
    for (const status of [401, 403]) {
      const refused = fake(() => new ProviderError({
        providerId: 'local',
        kind: 'http',
        status,
        message: 'no',
      }))
      expect(await checkProvider(refused, {
        clock: fakeClock(),
      })).toMatchObject({
        reached: {
          outcome: 'key-refused',
          failure: { kind: 'http', status },
        },
        requests: 1,
        passed: false,
      })
      expect(refused.requests).toHaveLength(1)
    }
    const failing = fake(() => new ProviderError({
      providerId: 'local',
      kind: 'http',
      status: 500,
      message: 'down',
    }))
    expect(await checkProvider(failing, {
      clock: fakeClock(),
    })).toMatchObject({
      reached: {
        outcome: 'failed',
        failure: { kind: 'http', status: 500 },
      },
      requests: 1,
    })
  })

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['an empty object', {}],
    [
      'a text that is no string',
      { text: 7, model: 'local-model' },
    ],
  ])('reports a provider that resolves %s as an invalid response, and stops', async (_name, resolved) => {
    const local = fake(() => resolved as unknown as CompletionResponse, {
      adapts: { prompt: true },
    })
    const check = await checkProvider(local, {
      clock: fakeClock(),
    })
    expect(local.requests).toHaveLength(1)
    expect(check).toMatchObject({
      reached: {
        outcome: 'failed',
        failure: { kind: 'invalid-response' },
      },
      requests: 1,
      passed: false,
    })
    expect(check.json).toBeUndefined()
    expect(check.settings).toEqual({})
  })

  it('emits a check:request per request in the order sent, then check:end with the record', async () => {
    const local = fake(request => request.structuredOutput === 'prompt'
      ? (isList(request)
          ? cutAt(60)
          : reply(OK))
      : refusedFormat(), {
      adapts: { prompt: true },
      timeoutMs: 20_000,
      discover: () => Promise.resolve({ kind: 'read', window: 8192 }),
      counts: () => Promise.resolve(40),
    })
    const events: CheckEvent[] = []
    const check = await checkProvider(local, {
      clock: fakeClock(),
      events: event => events.push(event),
    })
    const request = (name: CheckRequest, deadlineMs: number): CheckEvent => ({
      type: 'check:request',
      provider: 'local',
      request: name,
      deadlineMs,
    })
    expect(events).toEqual([
      request('read', READ_TIMEOUT_MS),
      request('first', 20_000),
      request('prompt', 20_000),
      request('limit', 20_000),
      request('count', READ_TIMEOUT_MS),
      { type: 'check:end', check },
    ])
    expect(check).toMatchObject({
      json: 'prompt-works',
      limit: { outcome: 'honoured' },
      count: { tokens: 40 },
    })
    expect(local.requests.map(sent => sent.structuredOutput)).toEqual([undefined, 'prompt', 'prompt'])
  })

  it('emits no request for a read or a count the provider does not make', async () => {
    const quiet = fake(request => isList(request)
      ? cutAt(64)
      : reply(OK))
    const events: CheckEvent[] = []
    await checkProvider(quiet, {
      clock: fakeClock(),
      events: event => events.push(event),
    })
    expect(events.map(event => event.type === 'check:request'
      ? event.request
      : event.type)).toEqual(['first', 'limit', 'check:end'])
    expect(events.map(event => event.type === 'check:request'
      ? event.deadlineMs
      : undefined)).toEqual([CHECK_TIMEOUT_MS, CHECK_TIMEOUT_MS, undefined])
  })

  it('emits the thinking request between the first and the limit request when it is sent', async () => {
    const thinking = fake(request => request.thinking === 'low'
      ? (isList(request)
          ? cutAt(64)
          : reply(OK))
      : onlyReasoning(), {
      thinking: 'default',
      adapts: { thinking: 'low' },
    })
    const lowered: CheckEvent[] = []
    await checkProvider(thinking, {
      clock: fakeClock(),
      events: event => lowered.push(event),
    })
    expect(lowered.map(event => event.type === 'check:request'
      ? event.request
      : event.type)).toEqual([
      'first',
      'thinking',
      'limit',
      'check:end',
    ])
  })

  it('emits no request the cap stopped, so a check capped before its first request sends only check:end', async () => {
    const huge = fake(() => reply(OK), {
      worstCase: () => CHECK_CAP_TOKENS + 1,
    })
    const capped: CheckEvent[] = []
    await checkProvider(huge, {
      clock: fakeClock(),
      events: event => capped.push(event),
    })
    expect(capped.map(event => event.type)).toEqual(['check:end'])
  })

  it('hands each event as a copy, so a sink that changes one changes nothing else', async () => {
    const events: CheckEvent[] = []
    const check = await checkProvider(fake(request => isList(request)
      ? cutAt(64)
      : reply(OK)), {
      clock: fakeClock(),
      events: (event) => {
        events.push(event)
        if (event.type === 'check:end') Reflect.set(event.check, 'reached', { outcome: 'failed' })
      },
    })
    expect(check.reached).toEqual({ outcome: 'answered' })
    expect(events.at(-1)).toMatchObject({
      type: 'check:end',
      check: {
        reached: { outcome: 'failed' },
      },
    })
  })

  it('delivers no event once its signal is aborted', async () => {
    const stop = new AbortController()
    stop.abort(new Error('interrupted'))
    const aborted: CheckEvent[] = []
    await expect(run(fake(() => reply(OK)), {
      signal: stop.signal,
      clock: fakeClock(),
      events: event => aborted.push(event),
    })).rejects.toThrow('interrupted')
    expect(aborted).toEqual([])
  })

  it('ends with the error of a sink that throws', async () => {
    await expect(run(fake(() => reply(OK)), {
      clock: fakeClock(),
      events: () => {
        throw new Error('the sink broke')
      },
    })).rejects.toThrow('the sink broke')
  })

  it('holds spent at a finite number when a server reports usage past it, so check:end still parses', async () => {
    const local = fake(() => reply(OK, {
      usage: { inputTokens: 1e308, outputTokens: 1e308 },
    }))
    const events: CheckEvent[] = []
    const check = await checkProvider(local, {
      clock: fakeClock(),
      events: event => events.push(event),
    })
    expect(Number.isFinite(check.spent)).toBe(true)
    expect(check.spent).toBe(Number.MAX_VALUE)
    expect(check.capped).toBe(true)
    const end = events.at(-1)
    expect(end).toMatchObject({ type: 'check:end' })
    expect(checkEventSchema.parse(wire(end))).toEqual(wire(end))
    expect(providerCheckSchema.parse(wire(check))).toEqual(wire(check))
  })

  it('ends a request at the provider\'s deadline, or five minutes when it states none', async () => {
    for (const [stated, deadline] of [
      [undefined, CHECK_TIMEOUT_MS],
      [20_000, 20_000],
    ] as const) {
      const clock = fakeClock()
      const local = fake(() => new Promise<CompletionResponse>(() => {}), stated === undefined
        ? {}
        : { timeoutMs: stated })
      const check = await settle(clock, checkProvider(local, { clock }))
      expect(clock.armed).toEqual([deadline])
      expect(check).toMatchObject({
        reached: {
          outcome: 'failed',
          failure: { kind: 'timeout' },
        },
        requests: 1,
      })
      expect(local.requests[0].signal?.aborted).toBe(true)
    }
  })

  it('ends with the reason of an abort of its signal', async () => {
    const stop = new AbortController()
    const local = fake(() => new Promise<CompletionResponse>(() => {}))
    const running = checkProvider(local, {
      signal: stop.signal,
      clock: fakeClock(),
    })
    await new Promise<void>(resolve => setImmediate(resolve))
    stop.abort(new Error('interrupted'))
    await expect(running).rejects.toThrow('interrupted')
  })

  it('reports the read window, suggests contextTokens when it is lower, and never suggests what it did not confirm', async () => {
    const answers: Script = request => isList(request)
      ? cutAt(64)
      : reply(OK)
    const lowered = fake(answers, {
      window: 32_768,
      discover: () => Promise.resolve({ kind: 'read', window: 8192 }),
    })
    const check = await checkProvider(lowered, {
      clock: fakeClock(),
    })
    expect(check.window).toEqual({
      stated: 32_768,
      discovery: { kind: 'read', window: 8192 },
    })
    expect(check.settings).toEqual({ contextTokens: 8192 })
    expect(check.passed).toBe(false)

    const higher = fake(answers, {
      window: 4096,
      discover: () => Promise.resolve({ kind: 'read', window: 8192 }),
    })
    const same = await checkProvider(higher, {
      clock: fakeClock(),
    })
    expect(same.settings).toEqual({})
    expect(same.passed).toBe(true)

    const unread = fake(answers, {
      window: 4096,
      discover: () => Promise.reject(new Error('no')),
    })
    const gap = await checkProvider(unread, {
      clock: fakeClock(),
    })
    expect(gap.window).toEqual({
      stated: 4096,
      discovery: { kind: 'unread', failure: 'unreadable' },
    })
    expect(gap.settings).toEqual({})

    const silent = fake(answers, {
      discover: () => new Promise(() => {}),
    })
    const clock = fakeClock()
    const late = await settle(clock, checkProvider(silent, { clock }))
    expect(late.window.discovery).toEqual({ kind: 'unread', failure: 'timeout' })
    expect(clock.armed.slice(0, 2)).toEqual([READ_TIMEOUT_MS - 1000, READ_TIMEOUT_MS])

    const plain = await checkProvider(fake(answers), {
      clock: fakeClock(),
    })
    expect(plain.window).toEqual({})

    const refusing = fake(answers, {
      discover: () => Promise.resolve({ kind: 'refused', reason: 'ollama-openai' }),
    })
    const refused = await checkProvider(refusing, {
      clock: fakeClock(),
    })
    expect(refused.window.discovery).toEqual({ kind: 'refused', reason: 'ollama-openai' })
    expect(refused.passed).toBe(false)
  })

  it('asks one count of a counting provider and says whether it is within the byte bound', async () => {
    const answers: Script = request => isList(request)
      ? cutAt(64)
      : reply(OK)
    const worstCase = (request: CompletionRequest): number => 1000 + (request.replyTokens ?? 0)
    const seen: CompletionRequest[] = []
    const within = fake(answers, {
      worstCase,
      counts: (request) => {
        seen.push(request)
        return Promise.resolve(900)
      },
    })
    const agreeing = await checkProvider(within, {
      clock: fakeClock(),
    })
    expect(seen).toHaveLength(1)
    expect(seen[0].messages).toEqual([
      { role: 'user', content: CHECK_OK_TEXT },
    ])
    expect(agreeing.count).toEqual({ tokens: 900, bound: 1000 })
    expect(agreeing.passed).toBe(true)
    expect(within.requests).toHaveLength(2)

    const over = fake(answers, {
      worstCase,
      counts: () => Promise.resolve(1001),
    })
    const past = await checkProvider(over, {
      clock: fakeClock(),
    })
    expect(past.count).toEqual({ tokens: 1001, bound: 1000 })
    expect(past.passed).toBe(false)

    const refusing = fake(answers, {
      worstCase,
      counts: () => Promise.reject(new ProviderError({ providerId: 'local', kind: 'too-large', message: 'big' })),
    })
    const failed = await checkProvider(refusing, {
      clock: fakeClock(),
    })
    expect(failed.count).toEqual({
      failure: { kind: 'too-large' },
    })
    expect(failed.passed).toBe(false)

    const unreachable = fake(() => new ProviderError({ providerId: 'local', kind: 'network', message: 'down' }), {
      counts: () => Promise.resolve(1),
    })
    expect((await checkProvider(unreachable, {
      clock: fakeClock(),
    })).count).toBeUndefined()
  })

  it('stops before a request that would pass 20 000 tokens, as capped', async () => {
    const local = fake(request => isList(request)
      ? cutAt(64)
      : reply(OK), {
      worstCase: () => 12_000,
    })
    const check = await checkProvider(local, {
      clock: fakeClock(),
    })
    expect(local.requests).toHaveLength(1)
    expect(check).toMatchObject({
      capped: true,
      requests: 1,
      spent: 12_000,
      answer: 'reply',
      json: 'works',
      passed: false,
    })
    expect(check.limit).toBeUndefined()

    const reported = fake(request => isList(request)
      ? cutAt(64)
      : reply(OK, {
          usage: usage(8),
        }), {
      worstCase: () => 12_000,
    })
    const fits = await checkProvider(reported, {
      clock: fakeClock(),
    })
    expect(fits).toMatchObject({ capped: false, requests: 2, spent: 48 + 104 })

    const huge = fake(() => reply(OK), {
      worstCase: () => CHECK_CAP_TOKENS + 1,
    })
    expect(await checkProvider(huge, {
      clock: fakeClock(),
    })).toMatchObject({
      capped: true,
      requests: 0,
      spent: 0,
      reached: { outcome: 'unsent' },
    })
    expect(huge.requests).toHaveLength(0)
  })

  it('records a check capped before its first request as unsent, with no request', async () => {
    const huge = fake(() => reply(OK), {
      worstCase: () => CHECK_CAP_TOKENS + 1,
    })
    const check = await checkProvider(huge, {
      clock: fakeClock(),
    })
    expect(huge.requests).toHaveLength(0)
    expect(check.reached).toEqual({ outcome: 'unsent' })
    expect(check).toMatchObject({
      capped: true,
      requests: 0,
      spent: 0,
      passed: false,
    })
    expect(check.json).toBeUndefined()
    expect(check.answer).toBeUndefined()
    expect(check.limit).toBeUndefined()
    expect(check.failed).toBeUndefined()
  })

  it('records the mode as own for a provider quorum cannot move to prompt mode', async () => {
    const modes = async (stated: Partial<Provider>): Promise<string> => (await checkProvider(fake(() => reply(OK), stated), {
      clock: fakeClock(),
    })).mode
    expect(await modes({})).toBe('own')
    expect(await modes({ adapts: {} })).toBe('own')
    expect(await modes({
      adapts: { thinking: 'low' },
      thinking: 'default',
    })).toBe('own')
    expect(await modes({
      adapts: { prompt: true },
    })).toBe('json')
  })

  it('records which later request failed, and how', async () => {
    const down = fake(request => request.structuredOutput === 'prompt'
      ? new ProviderError({
          providerId: 'local',
          kind: 'http',
          status: 503,
          message: 'down',
        })
      : refusedFormat(), {
      adapts: { prompt: true },
    })
    const prompt = await checkProvider(down, {
      clock: fakeClock(),
    })
    expect(down.requests.map(request => request.structuredOutput)).toEqual([undefined, 'prompt'])
    expect(prompt).toMatchObject({
      json: 'fails',
      failed: {
        request: 'prompt',
        failure: { kind: 'http', status: 503 },
      },
      reached: { outcome: 'answered' },
      passed: false,
    })

    const clock = fakeClock()
    const slow = fake(request => request.thinking === 'low'
      ? new Promise<CompletionResponse>(() => {})
      : onlyReasoning(), {
      thinking: 'default',
      adapts: { thinking: 'low' },
      timeoutMs: 20_000,
    })
    const thinking = await settle(clock, checkProvider(slow, { clock }))
    expect(slow.requests.map(request => request.thinking)).toEqual([undefined, 'low'])
    expect(thinking).toMatchObject({
      answer: 'reasoning-only',
      failed: {
        request: 'thinking',
        failure: { kind: 'timeout' },
      },
      settings: {},
      passed: false,
    })
    expect(thinking.lowered).toBeUndefined()

    const both = fake(() => refusedFormat(), {
      adapts: { prompt: true },
    })
    expect((await checkProvider(both, {
      clock: fakeClock(),
    })).failed).toBeUndefined()
    const answered = await checkProvider(fake(request => isList(request)
      ? cutAt(64)
      : reply(OK)), {
      clock: fakeClock(),
    })
    expect(answered.failed).toBeUndefined()
  })

  it('records a later request that failed as its kind and status, never as the text of the error', async () => {
    const marker = 'SERVER-CANARY'
    const prompted = fake(request => request.structuredOutput === 'prompt'
      ? new ProviderError({
          providerId: 'local',
          kind: 'http',
          status: 503,
          message: `HTTP 503: ${marker}`,
        })
      : refusedFormat(), {
      adapts: { prompt: true },
    })
    const prompt = await checkProvider(prompted, {
      clock: fakeClock(),
    })
    expect(prompt.failed).toEqual({
      request: 'prompt',
      failure: { kind: 'http', status: 503 },
    })
    expect(JSON.stringify(prompt)).not.toContain(marker)

    const lowered = fake(request => request.thinking === 'low'
      ? new ProviderError({
          providerId: 'local',
          kind: 'http',
          status: 500,
          message: `HTTP 500: ${marker}`,
        })
      : onlyReasoning(), {
      thinking: 'default',
      adapts: { thinking: 'low' },
    })
    const thinking = await checkProvider(lowered, {
      clock: fakeClock(),
    })
    expect(thinking.failed).toEqual({
      request: 'thinking',
      failure: { kind: 'http', status: 500 },
    })
    expect(JSON.stringify(thinking)).not.toContain(marker)
  })

  it('reads a plain Error thrown by complete as invalid-response', async () => {
    const local = fake(() => new Error('boom'))
    const check = await checkProvider(local, {
      clock: fakeClock(),
    })
    expect(local.requests).toHaveLength(1)
    expect(check).toMatchObject({
      reached: {
        outcome: 'failed',
        failure: { kind: 'invalid-response' },
      },
      requests: 1,
      passed: false,
    })
    expect(JSON.stringify(check)).not.toContain('boom')

    const later = fake(request => isList(request)
      ? new Error('boom')
      : reply(OK))
    expect((await checkProvider(later, {
      clock: fakeClock(),
    })).limit).toEqual({
      outcome: 'unknown',
      failure: { kind: 'invalid-response' },
    })
  })

  it('records a count that timed out', async () => {
    const clock = fakeClock()
    const local = fake(request => isList(request)
      ? cutAt(64)
      : reply(OK), {
      counts: () => new Promise<number>(() => {}),
    })
    const check = await settle(clock, checkProvider(local, { clock }))
    expect(check.count).toEqual({
      failure: { kind: 'timeout' },
    })
    expect(clock.armed.at(-1)).toBe(READ_TIMEOUT_MS)
    expect(check).toMatchObject({ requests: 2, passed: false })
  })

  it('asks its count after a format refusal', async () => {
    const seen: CompletionRequest[] = []
    const refusing = fake(() => refusedFormat(), {
      worstCase: (request: CompletionRequest) => 1000 + (request.replyTokens ?? 0),
      counts: (request) => {
        seen.push(request)
        return Promise.resolve(900)
      },
    })
    const check = await checkProvider(refusing, {
      clock: fakeClock(),
    })
    expect(refusing.requests).toHaveLength(1)
    expect(seen).toHaveLength(1)
    expect(check.json).toBe('fails')
    expect(check.count).toEqual({ tokens: 900, bound: 1000 })
    expect(check.passed).toBe(false)
  })

  it('sends the thinking-lowered request at the level the provider lowers to, within the cap', async () => {
    const lowering = (cost: number): Fake => fake(request => request.thinking === 'off'
      ? (isList(request)
          ? cutAt(64)
          : reply(OK))
      : onlyReasoning(), {
      thinking: 'default',
      adapts: { thinking: 'off' },
      worstCase: () => cost,
    })
    const fits = lowering(9000)
    const lowered = await checkProvider(fits, {
      clock: fakeClock(),
    })
    expect(fits.requests.map(request => request.thinking)).toEqual([undefined, 'off'])
    expect(lowered).toMatchObject({
      answer: 'reply-with-thinking-lowered',
      lowered: 'off',
      settings: { thinking: 'off' },
      requests: 2,
      spent: 18_000,
      capped: true,
    })
    expect(lowered.limit).toBeUndefined()

    const over = lowering(11_000)
    const held = await checkProvider(over, {
      clock: fakeClock(),
    })
    expect(over.requests).toHaveLength(1)
    expect(held).toMatchObject({
      answer: 'reasoning-only',
      requests: 1,
      spent: 11_000,
      capped: true,
      settings: {},
      passed: false,
    })
    expect(held.lowered).toBeUndefined()
    expect(held.failed).toBeUndefined()
  })

  it('records how long the check took on its clock', async () => {
    const clock = fakeClock()
    const hung = fake(() => new Promise<CompletionResponse>(() => {}), {
      timeoutMs: 20_000,
    })
    const slow = await settle(clock, checkProvider(hung, { clock }))
    expect(slow.durationMs).toBe(20_000)

    const quick = await checkProvider(fake(request => isList(request)
      ? cutAt(64)
      : reply(OK)), {
      clock: fakeClock(),
    })
    expect(quick.durationMs).toBe(0)

    const reading = fakeClock()
    const silent = fake(request => isList(request)
      ? cutAt(64)
      : reply(OK), {
      discover: () => new Promise(() => {}),
    })
    expect((await settle(reading, checkProvider(silent, { clock: reading }))).durationMs).toBe(READ_TIMEOUT_MS)
  })

  it('never puts model text in its report', async () => {
    const local = fake(request => isList(request)
      ? reply('local-key-marker {"items": [1, 2')
      : reply(`local-key-marker ${OK}`, { model: 'local-key-marker' }))
    const check = await checkProvider(local, {
      clock: fakeClock(),
    })
    expect(check.limit?.outcome).toBe('misreported')
    expect(JSON.stringify(check)).not.toContain('local-key-marker')

    const failing = fake(() => new ProviderError({
      providerId: 'local',
      kind: 'http',
      status: 500,
      message: 'local-key-marker',
    }))
    expect(JSON.stringify(await checkProvider(failing, {
      clock: fakeClock(),
    }))).not.toContain('local-key-marker')
  })

  it('passes only when every check passed', async () => {
    const good: Script = request => isList(request)
      ? cutAt(64)
      : reply(OK)
    expect((await checkProvider(fake(good), {
      clock: fakeClock(),
    })).passed).toBe(true)
    expect((await checkProvider(fake(request => isList(request)
      ? reply(items(400))
      : reply(OK)), {
      clock: fakeClock(),
    })).passed).toBe(false)
    expect((await checkProvider(fake(() => refusedFormat()), {
      clock: fakeClock(),
    })).passed).toBe(false)
  })
})
