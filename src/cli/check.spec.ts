import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CHECK_LIST_TEXT, CHECK_OK_TEXT, CHECK_SYSTEM, checkProvider } from '../core/check.ts'
import { providerCheck } from '../testing/check.ts'
import { harness } from '../testing/cli.ts'
import { fakeClock } from '../testing/clock.ts'
import { fakeServer } from '../testing/server.ts'
import { CHECK_USAGE, checkFragment } from './check.ts'
import { EXIT, runCli } from './main.ts'

/** What a fake llama.cpp server does: the window it loaded, its slots, and whether it refuses the JSON mode of a request. */
interface Llama {
  readonly loaded?: number
  readonly slots?: number
  readonly refuseJsonMode?: boolean
  readonly counts?: number
}

interface Running {
  readonly url: string
  /** The body of each chat request the server received, in order. */
  readonly chats: Array<Record<string, any>>
  readonly counted: number[]
  readonly close: () => Promise<void>
}

vi.mock('../core/check.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/check.ts')>()
  return {
    ...actual,
    checkProvider: vi.fn(actual.checkProvider),
  }
})

const closers: Array<() => Promise<void>> = []
const directories: string[] = []

afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(closers.splice(0).map(async close => close()))
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

async function bodyOf(request: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, any>
}

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(value))
}

/** A chat reply of `content`, finished as `finish`, with `completion` tokens reported. */
function chat(content: string, finish: 'stop' | 'length', completion: number): unknown {
  return {
    model: 'local-model',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: finish,
      },
    ],
    usage: { prompt_tokens: 30, completion_tokens: completion, total_tokens: 30 + completion },
  }
}

/** A server on 127.0.0.1 that imitates llama.cpp: `/props`, the chat route and the route that counts a chat request. */
async function llama(behaviour: Llama = {}): Promise<Running> {
  const chats: Array<Record<string, any>> = []
  const counted: number[] = []
  const server = await fakeServer(async (request, response) => {
    const path = (request.url ?? '').split('?')[0]
    if (request.method === 'GET' && path === '/props') {
      json(response, 200, {
        default_generation_settings: { n_ctx: behaviour.loaded ?? 32768 },
        total_slots: behaviour.slots ?? 4,
      })
      return
    }
    const body = await bodyOf(request)
    if (path === '/v1/chat/completions/input_tokens') {
      counted.push(1)
      json(response, 200, { input_tokens: behaviour.counts ?? 41 })
      return
    }
    chats.push(body)
    if (behaviour.refuseJsonMode === true && body.response_format !== undefined) {
      json(response, 400, {
        error: { message: 'response_format is not supported' },
      })
      return
    }
    json(response, 200, body.max_tokens === 64
      ? chat('{"items": [1, 2, 3', 'length', 64)
      : chat('{"ok": true}', 'stop', 8))
  })
  closers.push(server.close)
  return {
    url: server.url,
    chats,
    counted,
    close: server.close,
  }
}

/** What a fake Ollama server does: the trained context its `/api/show` reports. */
interface OllamaServer {
  readonly trained: number
}

/** A server on 127.0.0.1 that imitates Ollama's native API: `/api/show` and `/api/chat`. */
async function ollama(behaviour: OllamaServer): Promise<Running> {
  const chats: Array<Record<string, any>> = []
  const server = await fakeServer(async (request, response) => {
    const path = (request.url ?? '').split('?')[0]
    const body = await bodyOf(request)
    if (path === '/api/show') {
      json(response, 200, {
        model_info: { 'general.architecture': 'llama', 'llama.context_length': behaviour.trained },
      })
      return
    }
    chats.push(body)
    const limited = body.options?.num_predict === 64
    json(response, 200, {
      model: 'local-model',
      message: {
        role: 'assistant',
        content: limited ? '{"items": [1, 2, 3' : '{"ok": true}',
      },
      done: true,
      done_reason: limited ? 'length' : 'stop',
      prompt_eval_count: 30,
      eval_count: limited ? 64 : 8,
    })
  })
  closers.push(server.close)
  return {
    url: server.url,
    chats,
    counted: [],
    close: server.close,
  }
}

/** A config of the Ollama providers `local` and `research` on the server at `url`, with `local` as the voter, written to a directory of its own. */
function ollamaConfigFor(url: string, contextTokens: number): { cwd: string, path: string } {
  const cwd = directory()
  const provider = `{preset: ollama, baseUrl: "${url}", model: local-model, contextTokens: ${contextTokens}, stream: false, retries: 0}`
  const path = join(cwd, 'quorum.yaml')
  writeFileSync(path, [
    'providers:',
    `  local: ${provider}`,
    `  research: ${provider}`,
    'roles: {research: research, voter: local}',
    '',
  ].join('\n'))
  return { cwd, path }
}

/** A directory of its own. */
function directory(): string {
  const path = mkdtempSync(join(tmpdir(), 'quorum-check-'))
  directories.push(path)
  return path
}

/** A config of the providers `local` and `research` on the server at `url`, with `local` as the voter, written to a directory of its own. */
function configFor(url: string, extra = ''): { cwd: string, path: string } {
  const cwd = directory()
  const provider = `{preset: llamacpp, baseUrl: "${url}/v1", model: local-model, contextTokens: 32768, stream: false, retries: 0${extra}}`
  const path = join(cwd, 'quorum.yaml')
  writeFileSync(path, [
    'providers:',
    `  local: ${provider}`,
    `  research: ${provider}`,
    'roles: {research: research, voter: local}',
    '',
  ].join('\n'))
  return { cwd, path }
}

async function check(argv: string[], cwd: string, env: Record<string, string> = {}): Promise<{ code: number, stdout: string, stderr: string }> {
  const { io, stdout, stderr } = harness({
    argv: ['check', ...argv],
    cwd,
    env,
    clock: fakeClock(),
  })
  const code = await runCli(io)
  return {
    code,
    stdout: stdout(),
    stderr: stderr(),
  }
}

describe('quorum check', () => {
  it('checks each provider the selected profiles use, once, and exits 0 when all passed', async () => {
    const server = await llama()
    const { cwd, path } = configFor(server.url)
    const { code, stdout, stderr } = await check(['-c', path], cwd)
    expect(code).toBe(EXIT.ok)
    expect(stdout).toBe('')
    const own = (id: string): string[] => [
      `${id}: reached, its key accepted`,
      `${id}: JSON mode works`,
      `${id}: answers in its reply`,
      `${id}: the reply limit is honoured`,
      `${id}: the server loaded a window of 32768 tokens, and contextTokens 32768 fits it`,
      `${id}: the server serves 4 calls at once`,
      expect.stringMatching(new RegExp(`^${id}: the server counts 41 tokens for a request the byte bound puts at \\d+ or less$`)),
      `${id}: passed (0.0s)`,
    ]
    expect(stderr.split('\n')).toEqual([
      'checking 2 provider(s): research, local',
      ...own('research'),
      ...own('local'),
      'checked 2 provider(s): 2 passed, 0 did not',
      '',
    ])
    expect(server.chats).toHaveLength(4)
    expect(server.counted).toHaveLength(2)
  })

  it('words an Ollama server\'s trained context as the model\'s own, never as a loaded window, and ends with how long the check took', async () => {
    const low = await ollama({ trained: 8192 })
    const small = ollamaConfigFor(low.url, 32768)
    const below = await check(['-c', small.path, '-p', 'security'], small.cwd)
    expect(below.code).toBe(EXIT.runtime)
    expect(below.stderr).toContain('local: the model\'s trained context is 8192 tokens, less than contextTokens 32768: set contextTokens: 8192\n')
    expect(below.stderr).toContain('local: did not pass (0.0s)\n')
    expect(below.stderr).not.toContain('the server loaded a window')
    expect(below.stdout).toContain('    contextTokens: 8192\n')

    const high = await ollama({ trained: 131072 })
    const large = ollamaConfigFor(high.url, 32768)
    const fits = await check(['-c', large.path, '-p', 'security'], large.cwd)
    expect(fits.code).toBe(EXIT.ok)
    expect(fits.stderr).toContain('local: JSON mode works\n')
    expect(fits.stderr).toContain('local: the model\'s trained context is 131072 tokens, and contextTokens 32768 fits it, sent as num_ctx\n')
    expect(fits.stderr).toContain('local: passed (0.0s)\n')
    expect(fits.stdout).toBe('')
    expect(high.chats.length).toBeGreaterThan(0)
    // The line says the window is sent as `num_ctx`: every chat request of the check carries the stated one.
    expect(high.chats.map(chat => chat.options?.num_ctx)).toEqual(high.chats.map(() => 32768))
  })

  it('checks the providers of the profile --profile selects, and refuses a profile that does not exist', async () => {
    const server = await llama()
    const { cwd, path } = configFor(server.url)
    const { code, stdout, stderr } = await check(['-c', path, '-p', 'security'], cwd)
    expect(code).toBe(EXIT.ok)
    expect(stdout).toBe('')
    expect(stderr).toMatch(/^checking 2 provider\(s\): research, local\n/)
    const none = await check(['-c', path, '-p', 'nope'], cwd)
    expect(none.code).toBe(EXIT.usage)
    expect(none.stdout).toBe('')
  })

  it('prints the fragment of the settings it confirmed on stdout, and exits 3', async () => {
    const server = await llama({ loaded: 8192, refuseJsonMode: true })
    const { cwd, path } = configFor(server.url)
    const { code, stdout, stderr } = await check(['-c', path], cwd)
    expect(code).toBe(EXIT.runtime)
    expect(stdout).toBe([
      'providers:',
      '  research:',
      '    structuredOutput: prompt',
      '    contextTokens: 8192',
      '  local:',
      '    structuredOutput: prompt',
      '    contextTokens: 8192',
      '',
    ].join('\n'))
    expect(stderr).toContain('local: JSON mode failed, prompt mode works: set structuredOutput: prompt\n')
    expect(stderr).toContain('local: the server loaded a window of 8192 tokens, less than contextTokens 32768: set contextTokens: 8192\n')
    expect(stderr).toContain('local: did not pass (0.0s)\n')
    expect(stderr.endsWith('checked 2 provider(s): 0 passed, 2 did not\n')).toBe(true)
  })

  it('writes the config\'s warnings first, before the start line, and checks as a review reads the config', async () => {
    const cwd = directory()
    const path = join(cwd, 'quorum.yaml')
    writeFileSync(path, [
      'providers:',
      '  api: {protocol: openai-compatible, baseUrl: "http://gateway.example.com/v1", model: local-model, contextTokens: 32768, apiKeyEnv: GATEWAY_KEY, stream: false, retries: 0, loadedWindow: off}',
      '',
    ].join('\n'))
    const fetchMock = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    vi.stubGlobal('fetch', fetchMock)
    const { code, stderr } = await check(['-c', path], cwd, { GATEWAY_KEY: 'local-key' })
    expect(code).toBe(EXIT.runtime)
    const lines = stderr.split('\n')
    expect(lines[0]).toMatch(/^warning: .*sends the key over plain http to a host other than this machine$/)
    expect(lines[1]).toBe('checking 1 provider(s): api')
    expect(lines).toContain('api: not reached (network): check baseUrl, and that the server runs')
    expect(lines).toContain('api: did not pass (0.0s)')
  })

  it('writes interrupted and exits 130 when its signal is aborted', async () => {
    const stop = new AbortController()
    const quiet = await fakeServer(async (request, response) => {
      if (request.method === 'GET') {
        response.writeHead(404).end()
        return
      }
      stop.abort()
      await new Promise(() => {})
      response.end()
    })
    closers.push(quiet.close)
    const { cwd, path } = configFor(quiet.url)
    const { io, stdout, stderr } = harness({
      argv: ['check', '-c', path, '-p', 'security'],
      cwd,
      signal: stop.signal,
    })
    expect(await runCli(io)).toBe(EXIT.interrupted)
    expect(stdout()).toBe('')
    expect(stderr().endsWith('\ninterrupted\n')).toBe(true)
    expect(stderr()).not.toContain('Error:')
  })

  it('exits 2 for a config that cannot be built, and for a positional argument', async () => {
    const cwd = directory()
    const path = join(cwd, 'quorum.yaml')
    writeFileSync(path, 'providers:\n  local: {protocol: openai-compatible, baseUrl: "http://127.0.0.1:9/v1"}\n')
    const broken = await check(['-c', path], cwd)
    expect(broken.code).toBe(EXIT.usage)
    expect(broken.stdout).toBe('')
    expect(broken.stderr).toMatch(/^Error: /)
    expect(broken.stderr).not.toContain('checking')

    const extra = await check(['-c', path, 'diff.patch'], cwd)
    expect(extra.code).toBe(EXIT.usage)
    expect(extra.stdout).toBe('')
    expect(extra.stderr).toBe(`Error: takes no argument, and 1 were given\n${CHECK_USAGE}`)

    const help = await check(['--help'], cwd)
    expect(help.code).toBe(EXIT.ok)
    expect(help.stdout).toBe(CHECK_USAGE)
    expect(help.stderr).toBe('')
  })

  it('sends at most four chat requests per provider, of the fixed texts alone', async () => {
    const server = await llama({ refuseJsonMode: true })
    const { cwd, path } = configFor(server.url)
    writeFileSync(join(cwd, 'secret.diff'), '+REPOSITORY_TEXT\n')
    const { code } = await check(['-c', path, '-p', 'security'], cwd)
    expect(code).toBe(EXIT.runtime)
    expect(server.chats.length).toBeGreaterThan(0)
    expect(server.chats.length).toBeLessThanOrEqual(4 * 2)
    const fixed = new Set([CHECK_SYSTEM, CHECK_OK_TEXT, CHECK_LIST_TEXT])
    for (const body of server.chats) {
      expect(body.messages.every((message: { content: string }) => fixed.has(message.content))).toBe(true)
      expect(JSON.stringify(body)).not.toContain('REPOSITORY_TEXT')
    }
  })

  it('writes every line through inertLine', async () => {
    const server = await llama()
    const { cwd, path } = configFor(server.url)
    const hidden = `lo${String.fromCharCode(0x202E)}cal`
    vi.mocked(checkProvider).mockResolvedValueOnce(providerCheck({
      provider: { id: hidden, model: 'local-model' },
      settings: { contextTokens: 8192 },
      passed: true,
    }))
    const { stderr, stdout } = await check(['-c', path, '-p', 'security'], cwd)
    expect(stderr).not.toContain(String.fromCharCode(0x202E))
    expect(stderr).toContain('lo<U+202E>cal: reached, its key accepted\n')
    expect(stderr).toContain('lo<U+202E>cal: passed (0.0s)\n')
    expect(stdout).not.toContain(String.fromCharCode(0x202E))
    expect(stdout).toContain('lo<U+202E>cal:')
  })
})

describe('checkFragment', () => {
  it('writes the settings of the providers that have some, and nothing when none does', () => {
    expect(checkFragment([
      providerCheck(),
      providerCheck({
        provider: { id: 'research', model: 'm' },
      }),
    ])).toBe('')
    expect(checkFragment([
      providerCheck({
        settings: { structuredOutput: 'prompt', contextTokens: 8192 },
      }),
      providerCheck({
        provider: { id: 'research', model: 'm' },
      }),
    ])).toBe('providers:\n  local:\n    structuredOutput: prompt\n    contextTokens: 8192\n')
  })
})
