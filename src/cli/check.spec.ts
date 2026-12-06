import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CHECK_LIST_TEXT, CHECK_OK_TEXT, CHECK_SYSTEM, checkProvider } from '../core/check.ts'
import type { ProviderCheck } from '../core/check.ts'
import { OLLAMA_OPENAI_WORDS } from '../core/servers.ts'
import { harness } from '../testing/cli.ts'
import { fakeServer } from '../testing/server.ts'
import { CHECK_USAGE, checkFragment, checkLines } from './check.ts'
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
      `${id}: passed`,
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
    expect(stderr).toContain('local: did not pass\n')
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
    expect(lines).toContain('api: did not pass')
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
    vi.mocked(checkProvider).mockResolvedValueOnce(report({
      provider: { id: hidden, model: 'local-model' },
      settings: { contextTokens: 8192 },
      passed: true,
    }))
    const { stderr, stdout } = await check(['-c', path, '-p', 'security'], cwd)
    expect(stderr).not.toContain(String.fromCharCode(0x202E))
    expect(stderr).toContain('lo<U+202E>cal: reached, its key accepted\n')
    expect(stderr).toContain('lo<U+202E>cal: passed\n')
    expect(stdout).not.toContain(String.fromCharCode(0x202E))
    expect(stdout).toContain('lo<U+202E>cal:')
  })
})

/** A report of `local` that held what `over` says, over a plain pass. */
function report(over: Partial<ProviderCheck> = {}): ProviderCheck {
  return {
    provider: { id: 'local', model: 'local-model' },
    reached: { outcome: 'answered' },
    window: {},
    requests: 0,
    spent: 0,
    capped: false,
    settings: {},
    passed: false,
    ...over,
  }
}

describe('checkLines', () => {
  it.each<[string, Partial<ProviderCheck>, string]>([
    ['reached', {}, 'local: reached, its key accepted'],
    [
      'unreached',
      {
        reached: {
          outcome: 'unreachable',
          failure: { kind: 'network' },
        },
      },
      'local: not reached (network): check baseUrl, and that the server runs',
    ],
    [
      'a refused key',
      {
        reached: {
          outcome: 'key-refused',
          failure: { kind: 'http', status: 401 },
        },
      },
      'local: its key was refused (http 401): check apiKey or its variable',
    ],
    [
      'a timeout',
      {
        reached: {
          outcome: 'failed',
          failure: { kind: 'timeout' },
        },
      },
      'local: failed (timeout): check that the server runs, or raise timeoutMs',
    ],
    [
      'a failure',
      {
        reached: {
          outcome: 'failed',
          failure: { kind: 'http', status: 404 },
        },
      },
      'local: failed (http 404): check model and baseUrl',
    ],
    [
      'JSON mode',
      { json: 'works' },
      'local: JSON mode works',
    ],
    [
      'prompt mode',
      { json: 'prompt-works' },
      'local: JSON mode failed, prompt mode works: set structuredOutput: prompt',
    ],
    [
      'JSON mode failing',
      { json: 'fails' },
      'local: JSON mode failed',
    ],
    [
      'an answer in the reply',
      { answer: 'reply' },
      'local: answers in its reply',
    ],
    [
      'an answer that thinking moved',
      { answer: 'reply-with-thinking-lowered', lowered: 'off' },
      'local: answers only in its reasoning, and in its reply with thinking lowered to off: set thinking: off',
    ],
    [
      'an answer in reasoning',
      { answer: 'reasoning-only' },
      'local: answers only in its reasoning',
    ],
    [
      'a limit honoured',
      {
        limit: { outcome: 'honoured', outputTokens: 64 },
      },
      'local: the reply limit is honoured',
    ],
    [
      'a limit ignored',
      {
        limit: { outcome: 'ignored', outputTokens: 210 },
      },
      'local: the reply limit is ignored: 210 tokens came back for a limit of 64',
    ],
    [
      'a limit misreported',
      {
        limit: { outcome: 'misreported' },
      },
      'local: the reply limit is reported wrongly: the reply was cut with no cut-off reported',
    ],
    [
      'a limit unknown',
      {
        limit: { outcome: 'unknown' },
      },
      'local: the reply limit could not be checked',
    ],
    [
      'a limit request that failed',
      {
        limit: {
          outcome: 'unknown',
          failure: { kind: 'http', status: 500 },
        },
      },
      'local: the reply limit could not be checked: its request failed (http 500)',
    ],
    [
      'a window below the stated one',
      {
        window: {
          stated: 32768,
          discovery: { kind: 'read', window: 8192 },
        },
      },
      'local: the server loaded a window of 8192 tokens, less than contextTokens 32768: set contextTokens: 8192',
    ],
    [
      'a window that fits',
      {
        window: {
          stated: 32768,
          discovery: { kind: 'read', window: 32768 },
        },
      },
      'local: the server loaded a window of 32768 tokens, and contextTokens 32768 fits it',
    ],
    [
      'a window unread',
      {
        window: {
          stated: 32768,
          discovery: { kind: 'unread', failure: 'http', status: 404 },
        },
      },
      'local: the server\'s loaded window could not be read (http 404): set loadedWindow: off to skip the read',
    ],
    [
      'a window unread by a timeout',
      {
        window: {
          stated: 32768,
          discovery: { kind: 'unread', failure: 'timeout' },
        },
      },
      'local: the server\'s loaded window could not be read (timeout): set loadedWindow: off to skip the read',
    ],
    [
      'a model not loaded',
      {
        window: {
          stated: 32768,
          discovery: { kind: 'unread', failure: 'not-loaded' },
        },
      },
      'local: the model is not loaded on the server, so its window could not be read: load it with a window of at least 32768 tokens',
    ],
    [
      'a refused endpoint',
      {
        window: {
          stated: 32768,
          discovery: { kind: 'refused', reason: 'ollama-openai' },
        },
      },
      `local: ${OLLAMA_OPENAI_WORDS}`,
    ],
    [
      'slots',
      {
        window: {
          stated: 32768,
          discovery: { kind: 'read', window: 32768, slots: 4 },
        },
      },
      'local: the server serves 4 calls at once',
    ],
    [
      'a count within the bound',
      {
        count: { tokens: 41, bound: 160 },
      },
      'local: the server counts 41 tokens for a request the byte bound puts at 160 or less',
    ],
    [
      'a count past the bound',
      {
        count: { tokens: 200, bound: 160 },
      },
      'local: the server counted 200 tokens, more than the byte bound\'s 160',
    ],
    [
      'a count that failed',
      {
        count: {
          failure: { kind: 'http', status: 404 },
        },
      },
      'local: the server\'s count failed (http 404): set tokenCount: bytes, or update the server',
    ],
    [
      'the cap',
      { capped: true },
      'local: stopped at the check\'s cap of 20000 tokens',
    ],
    [
      'a pass',
      { passed: true },
      'local: passed',
    ],
    ['no pass', {}, 'local: did not pass'],
  ])('words %s', (_name, over, line) => {
    expect(checkLines(report(over))).toContain(line)
  })

  it('writes no window line for a read that names no window', () => {
    const lines = checkLines(report({
      window: {
        stated: 32768,
        discovery: { kind: 'read', slots: 4 },
      },
    }))
    expect(lines).toContain('local: the server serves 4 calls at once')
    expect(lines.filter(line => line.includes('window'))).toEqual([])
    const none = checkLines(report({
      window: {
        stated: 32768,
        discovery: { kind: 'read' },
      },
    }))
    expect(none.filter(line => line.includes('window'))).toEqual([])
  })

  it('writes the lines of a check in the order of its requests', () => {
    expect(checkLines(report({
      json: 'prompt-works',
      answer: 'reply',
      limit: { outcome: 'honoured', outputTokens: 64 },
      window: {
        stated: 32768,
        discovery: { kind: 'read', window: 8192, slots: 4 },
      },
      count: { tokens: 41, bound: 160 },
      capped: true,
    }))).toEqual([
      'local: reached, its key accepted',
      'local: JSON mode failed, prompt mode works: set structuredOutput: prompt',
      'local: answers in its reply',
      'local: the reply limit is honoured',
      'local: the server loaded a window of 8192 tokens, less than contextTokens 32768: set contextTokens: 8192',
      'local: the server serves 4 calls at once',
      'local: the server counts 41 tokens for a request the byte bound puts at 160 or less',
      'local: stopped at the check\'s cap of 20000 tokens',
      'local: did not pass',
    ])
  })
})

describe('checkFragment', () => {
  it('writes the settings of the providers that have some, and nothing when none does', () => {
    expect(checkFragment([
      report(),
      report({
        provider: { id: 'research', model: 'm' },
      }),
    ])).toBe('')
    expect(checkFragment([
      report({
        settings: { structuredOutput: 'prompt', contextTokens: 8192 },
      }),
      report({
        provider: { id: 'research', model: 'm' },
      }),
    ])).toBe('providers:\n  local:\n    structuredOutput: prompt\n    contextTokens: 8192\n')
  })
})
