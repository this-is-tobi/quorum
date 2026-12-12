import { afterEach, describe, expect, it } from 'vitest'
import { ProviderError } from '../core/errors.ts'
import { COUNT_FACTOR } from '../core/ports.ts'
import { fakeClock, settle } from '../testing/clock.ts'
import { fakeServer } from '../testing/server.ts'
import { ANTHROPIC_COUNT_FIELDS, countingOf, fitOrCount, serverCount, VENDOR_ORIGINS } from './count.ts'
import type { CountServer } from './count.ts'
import { presets } from './presets.ts'
import { contextBudget, needOf } from './size.ts'
import type { ContextBudget } from './size.ts'
import type { ServerAccess } from './window.ts'

interface Seen {
  readonly method?: string
  readonly url?: string
  readonly authorization?: string
  readonly contentType?: string
  readonly body: unknown
}

const open: Array<{ close: () => Promise<void> }> = []
const signal = new AbortController().signal
const output = {
  name: 'panel_vote',
  schema: { type: 'object' },
}

afterEach(async () => {
  await Promise.all(open.splice(0).map(async server => server.close()))
})

/** A server on the loopback that answers every request with `status` and `reply` as JSON, and records each request. */
async function serve(reply: unknown, status = 200): Promise<{ url: string, seen: Seen[] }> {
  const seen: Seen[] = []
  const server = await fakeServer(async (incoming, response) => {
    let body = ''
    for await (const part of incoming) body += String(part)
    seen.push({
      method: incoming.method,
      url: incoming.url,
      authorization: incoming.headers.authorization,
      contentType: incoming.headers['content-type'],
      body: body === ''
        ? undefined
        : JSON.parse(body),
    })
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(reply))
  })
  open.push(server)
  return { url: server.url, seen }
}

function accessOf(baseUrl: string, more: Partial<ServerAccess> = {}): ServerAccess {
  return {
    providerId: 'local',
    baseUrl,
    model: 'local-model',
    headers: { authorization: 'Bearer local-key' },
    redact: ['local-key'],
    ...more,
  }
}

const chatBody = {
  model: 'local-model',
  messages: [
    { role: 'system', content: 'instructions' },
    { role: 'user', content: 'data' },
  ],
  response_format: { type: 'json_object' },
  temperature: 0,
  reasoning_effort: 'low',
  max_tokens: 256,
  stream: true,
  stream_options: { include_usage: true },
  chat_template_kwargs: { enable_thinking: false },
}

/** The text of a request whose bytes are `bytes` long, as the guard counts it. */
function textOf(bytes: number): { system: string, messages: Array<{ role: 'user', content: string }> } {
  return {
    system: '',
    messages: [
      {
        role: 'user',
        content: 'a'.repeat(bytes),
      },
    ],
  }
}

const window = 4096
const budget = contextBudget(window, 256)
/** A count asked once: no retry. */
const once = { retries: 0 }

describe('serverCount', () => {
  it('asks llama.cpp\'s input_tokens with the chat body as it would be sent', async () => {
    const server = await serve({ object: 'response.input_tokens', input_tokens: 321 })
    await expect(serverCount('llamacpp', accessOf(`${server.url}/v1`), chatBody, signal)).resolves.toBe(321)
    expect(server.seen).toEqual([
      {
        method: 'POST',
        url: '/v1/chat/completions/input_tokens',
        authorization: 'Bearer local-key',
        contentType: 'application/json',
        body: chatBody,
      },
    ])
  })

  it('asks vLLM\'s /tokenize at the root with the model, the messages, the generation prompt and the body\'s template fields', async () => {
    const server = await serve({
      count: 77,
      max_model_len: 4096,
      tokens: [1, 2, 3],
    })
    await expect(serverCount('vllm', accessOf(`${server.url}/v1`), chatBody, signal)).resolves.toBe(77)
    expect(server.seen).toHaveLength(1)
    expect(server.seen[0]).toMatchObject({ method: 'POST', url: '/tokenize' })
    expect(server.seen[0]!.body).toEqual({
      model: 'local-model',
      messages: chatBody.messages,
      add_generation_prompt: true,
      chat_template_kwargs: { enable_thinking: false },
      reasoning_effort: 'low',
      response_format: { type: 'json_object' },
    })
    const bare = await serve({ count: 5 })
    await serverCount('vllm', accessOf(`${bare.url}/v1`), {
      model: 'local-model',
      messages: chatBody.messages,
      temperature: 0,
      max_tokens: 8,
    }, signal)
    expect(bare.seen[0]!.body).toEqual({ model: 'local-model', messages: chatBody.messages, add_generation_prompt: true })
  })

  it('sends Anthropic only the count\'s own fields of the body', async () => {
    const server = await serve({ input_tokens: 40 })
    const sent = {
      model: 'local-model',
      max_tokens: 256,
      system: 'instructions',
      messages: [
        { role: 'user', content: 'data' },
      ],
      temperature: 0,
      output_config: { effort: 'low' },
      stream: true,
      thinking: { type: 'enabled', budget_tokens: 1024 },
    }
    await expect(serverCount('anthropic', accessOf(server.url), sent, signal)).resolves.toBe(40)
    expect(server.seen[0]).toMatchObject({ method: 'POST', url: '/v1/messages/count_tokens' })
    expect(server.seen[0]!.body).toEqual({
      model: 'local-model',
      system: 'instructions',
      messages: sent.messages,
      output_config: { effort: 'low' },
      thinking: { type: 'enabled', budget_tokens: 1024 },
    })
    expect(ANTHROPIC_COUNT_FIELDS).toEqual([
      'model',
      'messages',
      'system',
      'output_config',
      'thinking',
      'tool_choice',
      'tools',
      'cache_control',
      'speed',
    ])
  })

  it('wraps a Gemini body as generateContentRequest with models/<id>', async () => {
    const server = await serve({ totalTokens: 12 })
    const sent = {
      contents: [
        {
          role: 'user',
          parts: [
            { text: 'data' },
          ],
        },
      ],
      generationConfig: { maxOutputTokens: 256 },
    }
    await expect(serverCount('gemini', accessOf(server.url, {
      query: { version: 'test' },
    }), sent, signal)).resolves.toBe(12)
    expect(server.seen[0]).toMatchObject({ method: 'POST', url: '/v1beta/models/local-model:countTokens?version=test' })
    expect(server.seen[0]!.body).toEqual({
      generateContentRequest: { model: 'models/local-model', ...sent },
    })
  })

  it.each<[CountServer, string, unknown]>([
    [
      'llamacpp',
      '/v1',
      { input_tokens: 0 },
    ],
    [
      'vllm',
      '/v1',
      { count: 0 },
    ],
    [
      'anthropic',
      '',
      { input_tokens: 0 },
    ],
    [
      'gemini',
      '',
      { totalTokens: 0 },
    ],
  ])('reads the count of %s as a whole number from 0', async (kind, path, reply) => {
    const server = await serve(reply)
    await expect(serverCount(kind, accessOf(`${server.url}${path}`), chatBody, signal)).resolves.toBe(0)
  })

  it.each<[CountServer, string, unknown]>([
    [
      'llamacpp',
      '/v1',
      { input_tokens: 1.5 },
    ],
    [
      'llamacpp',
      '/v1',
      { input_tokens: '12' },
    ],
    [
      'llamacpp',
      '/v1',
      { input_tokens: -1 },
    ],
    [
      'llamacpp',
      '/v1',
      { input_tokens: 1e300 },
    ],
    [
      'llamacpp',
      '/v1',
      { count: 12 },
    ],
    [
      'vllm',
      '/v1',
      { count: null },
    ],
    ['vllm', '/v1', []],
    [
      'anthropic',
      '',
      { input_tokens: Number.MAX_SAFE_INTEGER + 2 },
    ],
    [
      'gemini',
      '',
      { totalTokens: '12' },
    ],
    ['gemini', '', 'text'],
  ])('refuses the count of %s that is no whole number: %j', async (kind, path, reply) => {
    const server = await serve(reply)
    await expect(serverCount(kind, accessOf(`${server.url}${path}`), chatBody, signal)).rejects.toMatchObject({ name: 'ProviderError', kind: 'invalid-response' })
  })

  it('fails with the call\'s own ProviderError when the server answers an error, and redacts the key', async () => {
    const server = await serve({ error: 'local-key is wrong' }, 500)
    const error: unknown = await serverCount('llamacpp', accessOf(`${server.url}/v1`), chatBody, signal).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ProviderError)
    expect(error).toMatchObject({ kind: 'http', status: 500 })
    expect((error as Error).message).not.toContain('local-key')
  })
})

describe('the origins of the vendors, VENDOR_ORIGINS', () => {
  it('is read from the presets, so no origin is written twice', () => {
    expect(VENDOR_ORIGINS).toEqual({
      anthropic: new URL(presets.anthropic.baseUrl!).origin,
      gemini: new URL(presets.gemini.baseUrl!).origin,
    })
  })
})

describe('countingOf', () => {
  it.each([
    [undefined, true, 'auto'],
    [undefined, false, undefined],
    ['server', false, 'set'],
    ['bytes', true, undefined],
  ] as const)('countingOf(%s, %s) is %s', (tokenCount, automatic, expected) => {
    expect(countingOf(tokenCount, automatic)).toBe(expected)
  })

  it('counts as set when the option asks for it, wherever the count is automatic too', () => {
    expect(countingOf('server', true)).toBe('set')
    expect(countingOf('bytes', false)).toBeUndefined()
  })
})

describe('fitOrCount', () => {
  /** A count that answers `tokens` and records its calls. */
  function counting(tokens: number): { count: () => Promise<number>, calls: () => number } {
    let calls = 0
    return {
      count: async () => {
        calls++
        return tokens
      },
      calls: () => calls,
    }
  }

  it('sends on the bytes when they fit, and asks no count', async () => {
    const counter = counting(1)
    const need = needOf(textOf(3000), output, budget)
    expect(need.need).toBeLessThanOrEqual(window)
    await expect(fitOrCount('local', need, budget, counter.count, signal, once)).resolves.toBe(false)
    expect(counter.calls()).toBe(0)
  })

  it('sends on a count that fits where the bytes do not', async () => {
    const counter = counting(1500)
    const need = needOf(textOf(6000), output, budget)
    expect(need.need).toBeGreaterThan(window)
    await expect(fitOrCount('local', need, budget, counter.count, signal, once)).resolves.toBe(true)
    expect(counter.calls()).toBe(1)
  })

  it('sends at a count that fills the window exactly, and refuses one token more', async () => {
    const need = needOf(textOf(6000), output, budget)
    await expect(fitOrCount('local', need, budget, counting(window - 512 - 256).count, signal, once)).resolves.toBe(true)
    await expect(fitOrCount('local', need, budget, counting(window - 512 - 256 + 1).count, signal, once)).rejects.toMatchObject({ kind: 'too-large' })
  })

  it('refuses as too-large a count that does not fit, naming its tokens', async () => {
    const need = needOf(textOf(6000), output, budget)
    const error: unknown = await fitOrCount('local', need, budget, counting(3500).count, signal, once).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ProviderError)
    expect(error).toMatchObject({
      kind: 'too-large',
      retryable: false,
      message: 'local: may need 4268 tokens by the server\'s count, more than contextTokens (4096): 3500 for its text, 512 for the chat template and 256 for the reply',
    })
  })

  it('names the server\'s loaded window in the refusal of a count against a lowered window', async () => {
    const loaded: ContextBudget = { ...budget, contextTokens: 2048, loaded: true }
    const need = needOf(textOf(3000), output, loaded)
    await expect(fitOrCount('local', need, loaded, counting(2000).count, signal, once)).rejects.toThrow('more than the server\'s loaded window (2048)')
  })

  it('refuses as the byte bound when no count is stated', async () => {
    const need = needOf(textOf(6000), output, budget)
    await expect(fitOrCount('local', need, budget, undefined, signal, once)).rejects.toThrow(/^local: may need \d+ tokens, more than contextTokens \(4096\): \d+ for its text at one token per byte, 512 for the chat template and 256 for the reply$/)
  })

  it('refuses as too-large when the count fails, and rethrows an abort as it is', async () => {
    const server = await serve({ error: 'busy' }, 500)
    const need = needOf(textOf(6000), output, budget)
    const failing = async (): Promise<number> => serverCount('llamacpp', accessOf(`${server.url}/v1`), chatBody, signal)
    const refused: unknown = await fitOrCount('local', need, budget, failing, signal, once).catch((caught: unknown) => caught)
    expect(refused).toMatchObject({ kind: 'too-large' })
    expect((refused as Error).message).toMatch(/; the server's count failed \(http 500\)$/)
    expect((refused as Error).message).not.toContain('busy')
    expect(server.seen).toHaveLength(1)

    const lost = await fitOrCount('local', need, budget, async () => Promise.reject(new ProviderError({ providerId: 'local', kind: 'network', message: 'lost' })), signal, once).catch((caught: unknown) => caught)
    expect((lost as Error).message).toMatch(/; the server's count failed \(network\)$/)
    const odd = await fitOrCount('local', need, budget, async () => Promise.reject(new TypeError('odd')), signal, once).catch((caught: unknown) => caught)
    expect((odd as Error).message).toMatch(/; the server's count failed \(unreadable\)$/)

    const abort = new AbortController()
    const aborted = new ProviderError({ providerId: 'local', kind: 'aborted', message: 'local: the request was aborted' })
    const stopped = await fitOrCount('local', need, budget, async () => {
      abort.abort()
      throw aborted
    }, abort.signal, once).catch((caught: unknown) => caught)
    expect(stopped).toBe(aborted)
    const own = new ProviderError({ providerId: 'local', kind: 'aborted', message: 'local: aborted' })
    await expect(fitOrCount('local', need, budget, async () => Promise.reject(own), undefined, once)).rejects.toBe(own)
    const quiet = new AbortController()
    quiet.abort()
    const unrelated = new TypeError('stopped')
    await expect(fitOrCount('local', need, budget, async () => Promise.reject(unrelated), quiet.signal, once)).rejects.toBe(unrelated)
  })

  describe('on a count that fails', () => {
    const need = needOf(textOf(6000), output, budget)
    const failureOf = (status: number, more: Partial<ConstructorParameters<typeof ProviderError>[0]> = {}): ProviderError => new ProviderError({
      providerId: 'local',
      kind: 'http',
      status,
      message: `local: http ${status}`,
      ...more,
    })
    const networkFailure = (): ProviderError => new ProviderError({ providerId: 'local', kind: 'network', message: 'lost' })

    /** A count that answers or fails as `answers` say, one per ask, the last one for every ask after, and records its asks. */
    function scripted(...answers: Array<number | Error>): { count: () => Promise<number>, calls: () => number } {
      let calls = 0
      return {
        count: async () => {
          const answer = answers[Math.min(calls, answers.length - 1)]
          calls++
          return answer instanceof Error
            ? Promise.reject(answer)
            : answer
        },
        calls: () => calls,
      }
    }

    /** Lets the code under test run to its next wait. */
    async function untilWaiting(): Promise<void> {
      await new Promise<void>(resolve => setImmediate(resolve))
    }

    it('asks a count again after a 503, and sends the request on its count when the second answers', async () => {
      const clock = fakeClock()
      const counter = scripted(failureOf(503), 1500)
      await expect(settle(clock, fitOrCount('local', need, budget, counter.count, signal, { retries: 2, clock }))).resolves.toBe(true)
      expect(counter.calls()).toBe(2)
      expect(clock.armed).toEqual([250])
      expect(clock.now()).toBe(250)
    })

    it('asks a count again after a dropped connection', async () => {
      const clock = fakeClock()
      const counter = scripted(networkFailure(), 1500)
      await expect(settle(clock, fitOrCount('local', need, budget, counter.count, signal, { retries: 2, clock }))).resolves.toBe(true)
      expect(counter.calls()).toBe(2)
    })

    it('asks a count again with no signal, whose wait is then one that never aborts', async () => {
      const clock = fakeClock()
      const counter = scripted(failureOf(429), 1500)
      await expect(settle(clock, fitOrCount('local', need, budget, counter.count, undefined, { retries: 1, clock }))).resolves.toBe(true)
      expect(counter.calls()).toBe(2)
    })

    it.each([400, 401, 404])('falls back to the byte bound at once after an http %i', async (status) => {
      const clock = fakeClock()
      const counter = scripted(failureOf(status), 1500)
      const refused: unknown = await settle(clock, fitOrCount('local', need, budget, counter.count, signal, { retries: 2, clock }).catch((caught: unknown) => caught))
      expect(refused).toMatchObject({ kind: 'too-large' })
      expect((refused as Error).message).toMatch(new RegExp(`; the server's count failed \\(http ${status}\\)$`))
      expect(counter.calls()).toBe(1)
      expect(clock.armed).toEqual([])
    })

    it.each([
      [
        'a failure that says it is not to be retried',
        failureOf(503, { retryable: false }),
      ],
      [
        'an answer that is no whole number',
        new ProviderError({ providerId: 'local', kind: 'invalid-response', message: 'local: bad' }),
      ],
      [
        'a value that is no ProviderError',
        new TypeError('odd'),
      ],
    ])('falls back to the byte bound at once after %s', async (_name, failure) => {
      const clock = fakeClock()
      const counter = scripted(failure, 1500)
      await expect(settle(clock, fitOrCount('local', need, budget, counter.count, signal, { retries: 2, clock }).catch((caught: unknown) => caught))).resolves.toMatchObject({ kind: 'too-large' })
      expect(counter.calls()).toBe(1)
      expect(clock.armed).toEqual([])
    })

    it('falls back to the byte bound after retries + 1 failed counts, naming the last failure', async () => {
      const clock = fakeClock()
      const counter = scripted(networkFailure(), failureOf(502), failureOf(503), 1500)
      const refused: unknown = await settle(clock, fitOrCount('local', need, budget, counter.count, signal, { retries: 2, clock }).catch((caught: unknown) => caught))
      expect(refused).toMatchObject({ kind: 'too-large' })
      expect((refused as Error).message).toMatch(/; the server's count failed \(http 503\)$/)
      expect(counter.calls()).toBe(3)
      expect(clock.armed).toEqual([250, 500])
    })

    it('waits a count\'s Retry-After, and asks no more past 60 s', async () => {
      const clock = fakeClock()
      const counter = scripted(failureOf(429, { retryAfterMs: 2000 }), 1500)
      await expect(settle(clock, fitOrCount('local', need, budget, counter.count, signal, { retries: 2, clock }))).resolves.toBe(true)
      expect(clock.now()).toBeGreaterThanOrEqual(2000)
      expect(clock.now()).toBeLessThanOrEqual(3000)

      const patient = fakeClock()
      const tooLong = scripted(failureOf(429, { retryAfterMs: 61_000 }), 1500)
      const refused: unknown = await settle(patient, fitOrCount('local', need, budget, tooLong.count, signal, { retries: 2, clock: patient }).catch((caught: unknown) => caught))
      expect(refused).toMatchObject({ kind: 'too-large' })
      expect((refused as Error).message).toMatch(/; the server's count failed \(http 429\)$/)
      expect(tooLong.calls()).toBe(1)
      expect(patient.armed).toEqual([])
    })

    it('rethrows the abort that ends a count\'s wait, never a refusal', async () => {
      const clock = fakeClock()
      const stop = new AbortController()
      const counter = scripted(failureOf(503), 1500)
      const running = fitOrCount('local', need, budget, counter.count, stop.signal, { retries: 2, clock }).catch((caught: unknown) => caught)
      await untilWaiting()
      expect(clock.pending()).toBe(1)
      const reason = new Error('the review stopped')
      stop.abort(reason)
      const ended = await running
      expect(ended).toBe(reason)
      expect(ended).not.toMatchObject({ kind: 'too-large' })
      expect(counter.calls()).toBe(1)
      expect(clock.pending()).toBe(0)
    })

    it('asks no count again when the abort comes as the wait ends', async () => {
      const clock = fakeClock()
      const stop = new AbortController()
      const counter = scripted(failureOf(503), 1500)
      const running = fitOrCount('local', need, budget, counter.count, stop.signal, { retries: 2, clock }).catch((caught: unknown) => caught)
      await untilWaiting()
      const reason = new Error('the review stopped')
      expect(clock.fireNext()).toBe(true)
      stop.abort(reason)
      await expect(running).resolves.toBe(reason)
      expect(counter.calls()).toBe(1)
    })

    it('asks no count again once the signal is aborted, whatever the failure said', async () => {
      const clock = fakeClock()
      const stop = new AbortController()
      const lost = networkFailure()
      const counter = {
        calls: 0,
        count: async (): Promise<number> => {
          counter.calls++
          stop.abort()
          throw lost
        },
      }
      await expect(fitOrCount('local', need, budget, counter.count, stop.signal, { retries: 2, clock })).rejects.toBe(lost)
      expect(counter.calls).toBe(1)
      expect(clock.armed).toEqual([])
    })
  })

  it('asks no count past four times the window', async () => {
    const server = await serve({ input_tokens: 10 })
    const count = async (): Promise<number> => serverCount('llamacpp', accessOf(`${server.url}/v1`), chatBody, signal)
    expect(COUNT_FACTOR).toBe(4)
    const over = needOf(textOf(17_000), output, budget)
    expect(over.need).toBeGreaterThan(COUNT_FACTOR * window)
    await expect(fitOrCount('local', over, budget, count, signal, once)).rejects.toThrow('may need')
    expect(server.seen).toHaveLength(0)
    const within = needOf(textOf(12_000), output, budget)
    expect(within.need).toBeLessThanOrEqual(COUNT_FACTOR * window)
    await expect(fitOrCount('local', within, budget, count, signal, once)).resolves.toBe(true)
    expect(server.seen).toHaveLength(1)
  })
})
