import { afterEach, describe, expect, it } from 'vitest'
import { fakeServer } from '../testing/server.ts'
import { READ_REPLY_BYTES, readWindow, serverRoot } from './window.ts'
import type { ServerAccess, ServerKind } from './window.ts'

interface Seen {
  readonly method?: string
  readonly url?: string
  readonly authorization?: string
  readonly contentType?: string
  readonly body: string
}

const open: Array<{ close: () => Promise<void> }> = []
const signal = new AbortController().signal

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
      body,
    })
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(typeof reply === 'string'
      ? reply
      : JSON.stringify(reply))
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

describe('serverRoot', () => {
  it.each([
    ['http://127.0.0.1:8080/v1', 'http://127.0.0.1:8080'],
    ['http://127.0.0.1:8080/v1/', 'http://127.0.0.1:8080'],
    ['http://127.0.0.1:8080', 'http://127.0.0.1:8080'],
    ['http://127.0.0.1:8080/api/v1', 'http://127.0.0.1:8080/api'],
    ['http://127.0.0.1:8080/v10', 'http://127.0.0.1:8080/v10'],
  ])('serverRoot(%s) is %s', (baseUrl, root) => {
    expect(serverRoot(baseUrl)).toBe(root)
  })
})

describe('readWindow', () => {
  it('caps a read reply at 1 MiB', () => {
    expect(READ_REPLY_BYTES).toBe(1_048_576)
  })

  it('reads llama.cpp\'s per-slot window and slots from /props at the root, asking for the configured model', async () => {
    const server = await serve({
      default_generation_settings: { n_ctx: 8192 },
      total_slots: 4,
    })
    await expect(readWindow('llamacpp', accessOf(`${server.url}/v1`), signal)).resolves.toEqual({ kind: 'read', window: 8192, slots: 4 })
    expect(server.seen).toEqual([
      {
        method: 'GET',
        url: '/props?model=local-model',
        authorization: 'Bearer local-key',
        body: '',
      },
    ])
    expect(server.seen[0]!.contentType).toBeUndefined()
  })

  it('reads a llama.cpp window with no slots as a window alone, and drops slots that are no whole number', async () => {
    const bare = await serve({
      default_generation_settings: { n_ctx: 8192 },
    })
    await expect(readWindow('llamacpp', accessOf(bare.url), signal)).resolves.toEqual({ kind: 'read', window: 8192 })
    const odd = await serve({
      default_generation_settings: { n_ctx: 8192 },
      total_slots: 0,
    })
    await expect(readWindow('llamacpp', accessOf(odd.url), signal)).resolves.toEqual({ kind: 'read', window: 8192 })
  })

  it('reads a llama.cpp router with no instance, n_ctx 0, as not-loaded', async () => {
    const server = await serve({
      role: 'router',
      default_generation_settings: { n_ctx: 0 },
      total_slots: 0,
    })
    await expect(readWindow('llamacpp', accessOf(`${server.url}/v1`), signal)).resolves.toEqual({ kind: 'unread', failure: 'not-loaded' })
  })

  it('reads vLLM\'s max_model_len for the configured model from <baseUrl>/models, and a list without it as not-loaded', async () => {
    const listed = await serve({
      data: [
        { id: 'other-model', max_model_len: 2048 },
        { id: 'local-model', max_model_len: 4096 },
      ],
    })
    await expect(readWindow('vllm', accessOf(`${listed.url}/v1`), signal)).resolves.toEqual({ kind: 'read', window: 4096 })
    expect(listed.seen).toEqual([
      {
        method: 'GET',
        url: '/v1/models',
        authorization: 'Bearer local-key',
        body: '',
      },
    ])
    const missing = await serve({
      data: [
        { id: 'other-model', max_model_len: 2048 },
      ],
    })
    await expect(readWindow('vllm', accessOf(`${missing.url}/v1`), signal)).resolves.toEqual({ kind: 'unread', failure: 'not-loaded' })
    const unknown = await serve({
      data: [
        { id: 'local-model', max_model_len: null },
      ],
    })
    await expect(readWindow('vllm', accessOf(`${unknown.url}/v1`), signal)).resolves.toEqual({ kind: 'unread', failure: 'unreadable' })
  })

  it('reads the least context_length among LM Studio\'s loaded instances of the model, and parallel as slots for one instance', async () => {
    const one = await serve({
      models: [
        {
          key: 'local-model',
          loaded_instances: [
            {
              id: 'local-model',
              config: { context_length: 8192, parallel: 4 },
            },
          ],
        },
      ],
    })
    await expect(readWindow('lmstudio', accessOf(`${one.url}/v1`), signal)).resolves.toEqual({ kind: 'read', window: 8192, slots: 4 })
    expect(one.seen).toEqual([
      {
        method: 'GET',
        url: '/api/v1/models',
        authorization: 'Bearer local-key',
        body: '',
      },
    ])
    const two = await serve({
      models: [
        {
          key: 'local-model',
          loaded_instances: [
            {
              id: 'local-model',
              config: { context_length: 8192, parallel: 4 },
            },
            {
              id: 'local-model:2',
              config: { context_length: 4096, parallel: 2 },
            },
          ],
        },
      ],
    })
    await expect(readWindow('lmstudio', accessOf(`${two.url}/v1`), signal)).resolves.toEqual({ kind: 'read', window: 4096 })
    const byInstance = await serve({
      models: [
        {
          key: 'other-model',
          loaded_instances: [
            {
              id: 'local-model',
              config: { context_length: 2048 },
            },
          ],
        },
        {
          key: 'unrelated',
          loaded_instances: [
            {
              id: 'unrelated',
              config: { context_length: 1024 },
            },
          ],
        },
      ],
    })
    await expect(readWindow('lmstudio', accessOf(`${byInstance.url}/v1`), signal)).resolves.toEqual({ kind: 'read', window: 2048 })
  })

  it('reads LM Studio with the model listed and no instance loaded as not-loaded', async () => {
    const server = await serve({
      models: [
        { key: 'local-model', max_context_length: 32768, loaded_instances: [] },
      ],
    })
    await expect(readWindow('lmstudio', accessOf(`${server.url}/v1`), signal)).resolves.toEqual({ kind: 'unread', failure: 'not-loaded' })
  })

  it('reads LM Studio with an instance that states no context length as unreadable', async () => {
    const server = await serve({
      models: [
        {
          key: 'local-model',
          loaded_instances: [
            { id: 'local-model', config: {} },
          ],
        },
      ],
    })
    await expect(readWindow('lmstudio', accessOf(`${server.url}/v1`), signal)).resolves.toEqual({ kind: 'unread', failure: 'unreadable' })
  })

  it.each(['x', 7, null, undefined])('reads the model\'s entry whose loaded_instances is %j as unreadable', async (loaded) => {
    const server = await serve({
      models: [
        { key: 'local-model', loaded_instances: loaded },
      ],
    })
    await expect(readWindow('lmstudio', accessOf(`${server.url}/v1`), signal)).resolves.toEqual({ kind: 'unread', failure: 'unreadable' })
  })

  it('skips another model\'s entry whose loaded_instances is malformed', async () => {
    const server = await serve({
      models: [
        { key: 'other-model', loaded_instances: 'x' },
        { key: 'unrelated' },
        {
          key: 'local-model',
          loaded_instances: [
            {
              id: 'local-model',
              config: { context_length: 4096 },
            },
          ],
        },
      ],
    })
    await expect(readWindow('lmstudio', accessOf(`${server.url}/v1`), signal)).resolves.toEqual({ kind: 'read', window: 4096 })
  })

  it('reads an entry of 25 000 loaded instances, the least window among them, under the read\'s cap', async () => {
    const instances = Array.from({ length: 25_000 }, (_, index) => ({
      config: {
        context_length: index === 12_345
          ? 4096
          : 8192,
      },
    }))
    const reply = JSON.stringify({
      models: [
        { key: 'local-model', loaded_instances: instances },
      ],
    })
    expect(reply.length).toBeLessThan(READ_REPLY_BYTES)
    const server = await serve(reply)
    await expect(readWindow('lmstudio', accessOf(`${server.url}/v1`), signal)).resolves.toEqual({ kind: 'read', window: 4096 })
  })

  it('reads Ollama\'s trained context from /api/show under the model\'s architecture key', async () => {
    const server = await serve({
      model_info: { 'general.architecture': 'llama', 'llama.context_length': 8192 },
    })
    await expect(readWindow('ollama', accessOf(server.url), signal)).resolves.toEqual({ kind: 'read', window: 8192, trained: true })
    expect(server.seen).toEqual([
      {
        method: 'POST',
        url: '/api/show',
        authorization: 'Bearer local-key',
        contentType: 'application/json',
        body: '{"model":"local-model"}',
      },
    ])
  })

  it('reads an Ollama show with no architecture, or none of its context length, as unreadable', async () => {
    const unreadable = { kind: 'unread', failure: 'unreadable' }
    const noArchitecture = await serve({
      model_info: { 'llama.context_length': 8192 },
    })
    await expect(readWindow('ollama', accessOf(noArchitecture.url), signal)).resolves.toEqual(unreadable)
    const noLength = await serve({
      model_info: { 'general.architecture': 'llama', 'qwen.context_length': 8192 },
    })
    await expect(readWindow('ollama', accessOf(noLength.url), signal)).resolves.toEqual(unreadable)
    const oddArchitecture = await serve({
      model_info: { 'general.architecture': 'a.b', 'a.b.context_length': 8192 },
    })
    await expect(readWindow('ollama', accessOf(oddArchitecture.url), signal)).resolves.toEqual(unreadable)
    const noInfo = await serve({})
    await expect(readWindow('ollama', accessOf(noInfo.url), signal)).resolves.toEqual(unreadable)
  })

  it('marks Ollama\'s trained context as trained, and no other server\'s window', async () => {
    const show = await serve({
      model_info: { 'general.architecture': 'llama', 'llama.context_length': 8192 },
    })
    expect(accessOf(show.url).baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    await expect(readWindow('ollama', accessOf(show.url), signal)).resolves.toStrictEqual({ kind: 'read', window: 8192, trained: true })
    const props = await serve({
      default_generation_settings: { n_ctx: 8192 },
      total_slots: 2,
    })
    const models = await serve({
      data: [
        { id: 'local-model', max_model_len: 4096 },
      ],
      models: [
        {
          key: 'local-model',
          loaded_instances: [
            {
              id: 'local-model',
              config: { context_length: 2048, parallel: 4 },
            },
          ],
        },
      ],
    })
    for (const [kind, url] of [
      ['llamacpp', props.url],
      ['vllm', models.url],
      ['lmstudio', models.url],
    ] as const) {
      const discovery = await readWindow(kind, accessOf(url), signal)
      expect(discovery.kind, kind).toBe('read')
      expect(discovery, kind).not.toHaveProperty('trained')
    }
  })

  it.each([-1, 1.5, '8192', null, 2 ** 53])('keeps no window of %j', async (value) => {
    const server = await serve({
      default_generation_settings: { n_ctx: value },
      total_slots: 4,
    })
    await expect(readWindow('llamacpp', accessOf(server.url), signal)).resolves.toEqual({ kind: 'unread', failure: 'unreadable' })
  })

  it('maps an HTTP 404 to http with its status, a closed port to network, and an abort to timeout', async () => {
    const missing = await serve({ error: 'not found' }, 404)
    await expect(readWindow('llamacpp', accessOf(missing.url), signal)).resolves.toEqual({ kind: 'unread', failure: 'http', status: 404 })

    const closed = await fakeServer(() => {})
    const gone = closed.url
    await closed.close()
    await expect(readWindow('llamacpp', accessOf(gone), signal)).resolves.toEqual({ kind: 'unread', failure: 'network' })

    const live = await serve({
      default_generation_settings: { n_ctx: 8192 },
    })
    await expect(readWindow('llamacpp', accessOf(live.url), AbortSignal.abort())).resolves.toEqual({ kind: 'unread', failure: 'timeout' })
    expect(live.seen).toEqual([])
  })

  it('refuses a redirect on a read as http 302, following none', async () => {
    const target = await serve({
      default_generation_settings: { n_ctx: 8192 },
    })
    const moved = await fakeServer((_incoming, response) => {
      response.writeHead(302, { location: `${target.url}/props` })
      response.end()
    })
    open.push(moved)
    await expect(readWindow('llamacpp', accessOf(moved.url), signal)).resolves.toEqual({ kind: 'unread', failure: 'http', status: 302 })
    expect(target.seen).toEqual([])
  })

  it('reads a reply that is no JSON, or is over its cap, as unreadable', async () => {
    const plain = await serve('not json')
    await expect(readWindow('llamacpp', accessOf(plain.url), signal)).resolves.toEqual({ kind: 'unread', failure: 'unreadable' })
    const long = await serve(JSON.stringify({
      padding: 'x'.repeat(READ_REPLY_BYTES),
    }))
    await expect(readWindow('llamacpp', accessOf(long.url), signal)).resolves.toEqual({ kind: 'unread', failure: 'unreadable' })
  })

  it('names no key in what it returns when the server echoes it', async () => {
    const server = await serve({ error: 'bad key local-key' }, 401)
    const discovery = await readWindow('llamacpp', accessOf(server.url), signal)
    expect(discovery).toEqual({ kind: 'unread', failure: 'http', status: 401 })
    expect(JSON.stringify(discovery)).not.toContain('local-key')
  })

  it.each(['0.12.6', '0.12.6-rc1'])('refuses an unnamed OpenAI-compatible server whose /api/version answers as Ollama: %s', async (version) => {
    const server = await serve({ version })
    await expect(readWindow('unnamed', accessOf(`${server.url}/v1`), signal)).resolves.toEqual({ kind: 'refused', reason: 'ollama-openai' })
    expect(server.seen).toEqual([
      {
        method: 'GET',
        url: '/api/version',
        authorization: 'Bearer local-key',
        body: '',
      },
    ])
    expect(server.seen[0]!.contentType).toBeUndefined()
  })

  it('asks /api/version at the root of a base URL with no /v1, with the provider\'s query parameters', async () => {
    const server = await serve({ version: '0.12.6' })
    await readWindow('unnamed', accessOf(`${server.url}/`, {
      query: { region: 'eu' },
    }), signal)
    expect(server.seen.map(seen => seen.url)).toEqual(['/api/version?region=eu'])
  })

  it.each<[string, unknown, number?]>([
    [
      'a 404',
      { error: 'not found' },
      404,
    ],
    [
      'a 500',
      { version: '0.12.6' },
      500,
    ],
    [
      'a version of v1',
      { version: 'v1' },
    ],
    [
      'a version of 7',
      { version: 7 },
    ],
    [
      'a version of 1.2',
      { version: '1.2' },
    ],
    [
      'a version of 1.2.3 and a space',
      { version: '1.2.3 x' },
    ],
    [
      'no version',
      { name: 'gateway' },
    ],
    ['no JSON', 'not json'],
    [
      'a list',
      ['0.12.6'],
    ],
  ])('reads %s from /api/version as no signal', async (_name, reply, status) => {
    const server = await serve(reply, status)
    await expect(readWindow('unnamed', accessOf(server.url), signal)).resolves.toEqual({ kind: 'read' })
  })

  it('reads a closed port, an abort and an inherited version from /api/version as no signal', async () => {
    const closed = await fakeServer(() => {})
    const gone = closed.url
    await closed.close()
    await expect(readWindow('unnamed', accessOf(gone), signal)).resolves.toEqual({ kind: 'read' })
    const live = await serve({ version: '0.12.6' })
    await expect(readWindow('unnamed', accessOf(live.url), AbortSignal.abort())).resolves.toEqual({ kind: 'read' })
    expect(live.seen).toEqual([])
    const inherited = await serve('{"__proto__":{"version":"0.12.6"}}')
    await expect(readWindow('unnamed', accessOf(inherited.url), signal)).resolves.toEqual({ kind: 'read' })
  })

  it.each<[ServerKind, string, string, unknown]>([
    [
      'llamacpp',
      '/v1',
      '/props?region=eu&model=local-model',
      {
        default_generation_settings: { n_ctx: 8192 },
      },
    ],
    [
      'vllm',
      '/v1',
      '/v1/models?region=eu',
      {
        data: [
          { id: 'local-model', max_model_len: 4096 },
        ],
      },
    ],
    [
      'lmstudio',
      '/v1',
      '/api/v1/models?region=eu',
      { models: [] },
    ],
    [
      'ollama',
      '',
      '/api/show?region=eu',
      { model_info: {} },
    ],
  ])('sends the provider\'s query parameters on every read: %s', async (kind, base, path, reply) => {
    const server = await serve(reply)
    await readWindow(kind, accessOf(`${server.url}${base}`, {
      query: { region: 'eu' },
    }), signal)
    expect(server.seen.map(seen => seen.url)).toEqual([path])
  })
})
