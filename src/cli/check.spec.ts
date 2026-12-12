import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CHECK_LIST_TEXT, CHECK_OK_TEXT, CHECK_SYSTEM, checkProvider } from '../core/check.ts'
import { progressLineSchema } from '../core/event-schema.ts'
import { providerCheck } from '../testing/check.ts'
import { harness } from '../testing/cli.ts'
import { fakeClock } from '../testing/clock.ts'
import type { FakeClock } from '../testing/clock.ts'
import { fakeServer } from '../testing/server.ts'
import { fakeTerminal } from '../testing/terminal.ts'
import type { FakeTerminal } from '../testing/terminal.ts'
import { CHECK_USAGE, checkFragment } from './check.ts'
import { EXIT, runCli } from './main.ts'
import { CURSOR_SHOW, ERASE_TO_END, ESC } from './view/terminal.ts'

/** What a fake llama.cpp server does: the window it loaded, its slots, and whether it refuses the JSON mode of a request. */
interface Llama {
  readonly loaded?: number
  readonly slots?: number
  readonly refuseJsonMode?: boolean
  readonly counts?: number
  /** Holds each chat reply until it settles. */
  readonly gate?: Promise<void>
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
    await behaviour.gate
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

/** A promise a test settles when it chooses: what holds a server's reply until then. */
function deferred(): { readonly promise: Promise<void>, readonly release: () => void } {
  let release = (): void => {}
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

/** A config of `research` and `local`, each on a server of its own, with `local` as the voter, written to a directory of its own. */
function configOf(urls: { readonly research: string, readonly local: string }): { cwd: string, path: string } {
  const cwd = directory()
  const provider = (url: string): string => `{preset: llamacpp, baseUrl: "${url}/v1", model: local-model, contextTokens: 32768, stream: false, retries: 0}`
  const path = join(cwd, 'quorum.yaml')
  writeFileSync(path, [
    'providers:',
    `  local: ${provider(urls.local)}`,
    `  research: ${provider(urls.research)}`,
    'roles: {research: research, voter: local}',
    '',
  ].join('\n'))
  return { cwd, path }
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
    // Each provider's lines are written together as its check ends, and the two checks end in whichever order the replies come.
    const lines = stderr.split('\n')
    expect(lines.slice(0, 1)).toEqual(['checking 2 provider(s): research, local'])
    expect([
      [
        ...own('research'),
        ...own('local'),
      ],
      [
        ...own('local'),
        ...own('research'),
      ],
    ]).toContainEqual(lines.slice(1, -2))
    expect(lines.slice(-2)).toEqual([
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
    const held = deferred()
    const quiet = await fakeServer(async (request, response) => {
      if (request.method === 'GET') {
        response.writeHead(404).end()
        return
      }
      stop.abort()
      await held.promise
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
    held.release()
    expect(stdout()).toBe('')
    expect(stderr().endsWith('\ninterrupted\n')).toBe(true)
    expect(stderr()).not.toContain('Error:')
  })

  it('exits 130, not 3, when its signal aborts while every check resolves without meeting it', async () => {
    const server = await llama()
    const { cwd, path } = configFor(server.url)
    const stop = new AbortController()
    // A check that ends as one capped before its first request does: it resolves with its record, never meets the signal and sends no `check:end`.
    const capped = providerCheck({ capped: true })
    const resolves = async (): Promise<typeof capped> => {
      stop.abort()
      return capped
    }
    vi.mocked(checkProvider).mockImplementationOnce(resolves).mockImplementationOnce(resolves)
    const { io, stdout, stderr } = harness({
      argv: ['check', '-c', path, '-p', 'security'],
      cwd,
      signal: stop.signal,
      clock: fakeClock(),
    })
    expect(await runCli(io)).toBe(EXIT.interrupted)
    expect(stdout()).toBe('')
    expect(stderr()).toBe('checking 2 provider(s): research, local\ninterrupted\n')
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
    // A config error is an `Error:` line as the mode writes it, with no usage: the usage follows an error of the arguments alone.
    expect(broken.stderr).not.toContain('Usage:')

    const extra = await check(['-c', path, 'diff.patch'], cwd)
    expect(extra.code).toBe(EXIT.usage)
    expect(extra.stdout).toBe('')
    expect(extra.stderr).toBe(`Error: takes no argument, and 1 were given\n${CHECK_USAGE}`)

    const help = await check(['--help'], cwd)
    expect(help.code).toBe(EXIT.ok)
    expect(help.stdout).toBe(CHECK_USAGE)
    expect(help.stderr).toBe('')
  })

  it('refuses an empty --config with the usage, as a review does', async () => {
    const cwd = directory()
    const { code, stdout, stderr } = await check(['-c', ''], cwd)
    expect(code).toBe(EXIT.usage)
    expect(stdout).toBe('')
    expect(stderr).toBe(`Error: --config: must name a file\n${CHECK_USAGE}`)

    // It is an error of the arguments in every mode: the usage follows it as text, before any progress is shown.
    for (const mode of [
      'auto',
      'live',
      'plain',
      'json',
      'none',
    ]) {
      const refused = await check(['--progress', mode, '--config', ''], cwd)
      expect(refused.code).toBe(EXIT.usage)
      expect(refused.stdout).toBe('')
      expect(refused.stderr).toBe(`Error: --config: must name a file\n${CHECK_USAGE}`)
    }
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
    const record = providerCheck({
      provider: { id: hidden, model: 'local-model' },
      settings: { contextTokens: 8192 },
      passed: true,
    })
    // The mock ends as a check does: its record is told to the sink, and returned.
    vi.mocked(checkProvider).mockImplementationOnce(async (_provider, options) => {
      options?.events?.({ type: 'check:end', check: record })
      return record
    })
    const { stderr, stdout } = await check(['-c', path, '-p', 'security'], cwd)
    expect(stderr).not.toContain(String.fromCharCode(0x202E))
    expect(stderr).toContain('lo<U+202E>cal: reached, its key accepted\n')
    expect(stderr).toContain('lo<U+202E>cal: passed (0.0s)\n')
    expect(stdout).not.toContain(String.fromCharCode(0x202E))
    expect(stdout).toContain('lo<U+202E>cal:')
  })
})

/** `local` on a server that answers, and `research` on one that holds each chat reply until `release`: the check of `local` ends first. */
async function slowResearch(): Promise<{ cwd: string, path: string, held: Running, release: () => void }> {
  const gate = deferred()
  const fast = await llama()
  const held = await llama({ gate: gate.promise })
  return {
    ...configOf({ research: held.url, local: fast.url }),
    held,
    release: gate.release,
  }
}

/** Fires the fake clock's timers until it reads at least `time`: the live block's first frame, then each tick. */
function runUntil(clock: FakeClock, time: number): void {
  while (clock.now() < time) expect(clock.fireNext()).toBe(true)
}

/** The rows of the screen that hold text. */
const rowsOf = (terminal: FakeTerminal): string[] => terminal.screen().filter(row => row !== '')

/** What the panel draws: its rule, and a row for each provider that waits. */
const PANEL_ROW = /^─+ \d|^(?:research|local) {2,}\S/

/** The own lines of a provider that passed on the fake llama.cpp server, with a glyph before the verdict. */
function passedLines(id: string): Array<string | RegExp> {
  return [
    `${id}: reached, its key accepted`,
    `${id}: JSON mode works`,
    `${id}: answers in its reply`,
    `${id}: the reply limit is honoured`,
    `${id}: the server loaded a window of 32768 tokens, and contextTokens 32768 fits it`,
    `${id}: the server serves 4 calls at once`,
    new RegExp(`^${id}: the server counts 41 tokens for a request the byte bound puts at \\d+ or less$`),
    `✓ ${id}: passed (0.0s)`,
  ]
}

describe('quorum check\'s view', () => {
  const LIVE = { LANG: 'en_US.UTF-8' }
  /** The width of the terminals here: wide enough that no log line wraps, as the panel's own lines at 80 and 40 columns are the frame's specs. */
  const WIDTH = 100

  it('writes each provider\'s lines as its check ends, before a slower one\'s', async () => {
    const { cwd, path, held, release } = await slowResearch()
    const clock = fakeClock()
    const terminal = fakeTerminal({ columns: WIDTH, rows: 24 })
    const { io, stdout } = harness({
      argv: ['check', '-c', path, '-p', 'security'],
      cwd,
      env: LIVE,
      terminal,
      clock,
    })
    const exit = runCli(io)
    // `research` has sent its first request and waits on it: `local`'s check has ended.
    await vi.waitFor(() => expect(held.chats).toHaveLength(1))
    await vi.waitFor(() => expect(terminal.written()).toContain('local: passed (0.0s)'))
    expect(rowsOf(terminal)).toEqual([
      'checking 2 provider(s): research, local',
      ...passedLines('local').map(line => typeof line === 'string'
        ? line
        : expect.stringMatching(line)),
    ])
    // The panel names what `research` waits on, 72 s in, as Decision 17 draws it.
    runUntil(clock, 71_500)
    const waiting = rowsOf(terminal)
    expect(waiting.slice(-2)).toEqual([
      `${'─'.repeat(WIDTH - 10)} 1m12s ──`,
      'research  first request, 1m12s of 5m00s',
    ])
    expect(waiting.join('\n')).not.toContain('research: ')
    expect(terminal.cursorVisible()).toBe(false)
    release()
    expect(await exit).toBe(EXIT.ok)
    // The panel is gone, `research`'s lines follow `local`'s, the summary ends them, and the cursor shows.
    expect(rowsOf(terminal)).toEqual([
      'checking 2 provider(s): research, local',
      ...passedLines('local').map(line => typeof line === 'string'
        ? line
        : expect.stringMatching(line)),
      ...passedLines('research').map(line => typeof line === 'string'
        ? line.replace('0.0s', '1m12s')
        : expect.stringMatching(line)),
      'checked 2 provider(s): 2 passed, 0 did not',
    ])
    expect(stdout()).toBe('')
    expect(terminal.cursorVisible()).toBe(true)
    expect(clock.pending()).toBe(0)
  })

  it('erases the panel and shows the cursor before interrupted, exit 130', async () => {
    const { cwd, path, held, release } = await slowResearch()
    const clock = fakeClock()
    const terminal = fakeTerminal({ columns: WIDTH, rows: 24 })
    const stop = new AbortController()
    const hooks = new Set<() => void>()
    const { io, stdout } = harness({
      argv: ['check', '-c', path, '-p', 'security'],
      cwd,
      env: LIVE,
      terminal,
      clock,
      signal: stop.signal,
      exitHooks: hooks,
    })
    const exit = runCli(io)
    await vi.waitFor(() => expect(held.chats).toHaveLength(1))
    await vi.waitFor(() => expect(terminal.written()).toContain('local: passed (0.0s)'))
    runUntil(clock, 71_500)
    expect(rowsOf(terminal).filter(row => PANEL_ROW.test(row))).toHaveLength(2)
    expect(terminal.cursorVisible()).toBe(false)
    // The writer's restorer is among the exit hooks while the check runs.
    expect(hooks.size).toBe(1)
    stop.abort()
    expect(await exit).toBe(EXIT.interrupted)
    expect(hooks.size).toBe(0)
    // No `check:end` came for `research`: its row goes with the panel, which is erased before `interrupted`, with the cursor shown.
    const rows = rowsOf(terminal)
    expect(rows.filter(row => PANEL_ROW.test(row))).toEqual([])
    expect(rows.at(-1)).toBe('interrupted')
    expect(rows.join('\n')).not.toContain('checked')
    expect(rows.filter(row => row.startsWith('research'))).toEqual([])
    expect(terminal.cursorVisible()).toBe(true)
    const written = terminal.written()
    expect(written.lastIndexOf(ERASE_TO_END)).toBeLessThan(written.lastIndexOf('interrupted'))
    expect(written.lastIndexOf(CURSOR_SHOW)).toBeLessThan(written.lastIndexOf('interrupted'))
    expect(stdout()).toBe('')
    expect(clock.pending()).toBe(0)
    // The held handler ends too, so no server is left waiting on a reply.
    release()
  })

  it('colours the verdict\'s glyph on a terminal unless NO_COLOR is set', async () => {
    const server = await llama()
    const { cwd, path } = configFor(server.url)
    const run = async (env: Record<string, string>): Promise<string> => {
      const terminal = fakeTerminal({ columns: WIDTH, rows: 24 })
      const { io } = harness({
        argv: ['check', '-c', path, '-p', 'security'],
        cwd,
        env,
        terminal,
        clock: fakeClock(),
      })
      expect(await runCli(io)).toBe(EXIT.ok)
      return terminal.written()
    }
    // A check that ends before the first frame writes its lines straight: the glyph is the only thing coloured.
    expect(await run(LIVE)).toContain(`${ESC}[32m✓${ESC}[0m local: passed (0.0s)\n`)
    const plain = await run({ ...LIVE, NO_COLOR: '1' })
    expect(plain).toContain('✓ local: passed (0.0s)\n')
    expect(plain).not.toContain(ESC)
  })

  it('writes no escape code off a terminal, and a heartbeat only after 60 s', async () => {
    // Both providers wait on their first request: `local`'s check ends at 50 s, `research`'s after a long time.
    const localGate = deferred()
    const researchGate = deferred()
    const fast = await llama({ gate: localGate.promise })
    const slow = await llama({ gate: researchGate.promise })
    const { cwd, path } = configOf({ research: slow.url, local: fast.url })
    const clock = fakeClock()
    const { io, stderr } = harness({
      argv: ['check', '-c', path, '-p', 'security'],
      cwd,
      env: LIVE,
      clock,
    })
    const heartbeats = (): string[] => stderr().split('\n').filter(line => line.startsWith('['))
    const exit = runCli(io)
    await vi.waitFor(() => expect(slow.chats).toHaveLength(1))
    await vi.waitFor(() => expect(fast.chats).toHaveLength(1))
    expect(stderr()).toBe('checking 2 provider(s): research, local\n')
    expect(clock.pending()).toBeGreaterThan(0)
    // At 50 s `local`'s check ends. Its lines are written with no glyph, and they push the heartbeat back: the quiet minute starts again.
    clock.timer(50_000, () => {})
    expect(clock.fireNext()).toBe(true)
    expect(clock.now()).toBe(50_000)
    expect(heartbeats()).toEqual([])
    localGate.release()
    await vi.waitFor(() => expect(stderr()).toContain('local: passed (50s)\n'))
    expect(stderr().split('\n').slice(0, 2)).toEqual([
      'checking 2 provider(s): research, local',
      'local: reached, its key accepted',
    ])
    expect(stderr().split('\n').filter(line => line.startsWith('research'))).toEqual([])
    expect(heartbeats()).toEqual([])
    // The heartbeat comes a minute after the last line, at 110 s, and not at 60 s.
    expect(clock.fireNext()).toBe(true)
    expect(clock.now()).toBe(110_000)
    expect(heartbeats()).toEqual([
      '[1m50s] checking 1 of 2 provider(s): research (first request, 1m50s)',
    ])
    // It comes again after each quiet minute while a provider waits.
    expect(clock.fireNext()).toBe(true)
    expect(heartbeats().at(-1)).toBe('[2m50s] checking 1 of 2 provider(s): research (first request, 2m50s)')
    researchGate.release()
    expect(await exit).toBe(EXIT.ok)
    expect(stderr()).not.toContain(ESC)
    expect(heartbeats()).toHaveLength(2)
    expect(stderr()).not.toContain('✓')
    expect(stderr().split('\n').slice(-2)).toEqual(['checked 2 provider(s): 2 passed, 0 did not', ''])
    // The heartbeat's timer is cancelled with the check.
    expect(clock.pending()).toBe(0)
  })

  it('writes events that each parse as a progress line under --progress json', async () => {
    const server = await llama()
    const { cwd, path } = configFor(server.url)
    const { io, stdout, stderr } = harness({
      argv: [
        'check',
        '-c',
        path,
        '-p',
        'security',
        '--progress',
        'json',
      ],
      cwd,
      clock: fakeClock(),
    })
    expect(await runCli(io)).toBe(EXIT.ok)
    expect(stdout()).toBe('')
    const lines = stderr().split('\n').filter(line => line !== '')
    const parsed = lines.map(line => progressLineSchema.parse(JSON.parse(line)))
    // `check:start` is the first line, each provider's requests follow it, and each ends with its record.
    expect(parsed[0]).toEqual({
      type: 'check:start',
      providers: ['research', 'local'],
    })
    expect(parsed.filter(line => line.type === 'check:end').map(line => line.type === 'check:end' && line.check.provider.id).sort()).toEqual(['local', 'research'])
    expect(parsed.filter(line => line.type === 'check:request').map(line => line.type === 'check:request' && `${line.provider} ${line.request}`).sort()).toEqual([
      'local count',
      'local first',
      'local limit',
      'local read',
      'research count',
      'research first',
      'research limit',
      'research read',
    ])
    // No line is a line of text, and none is the summary or the start line, which are the events' words.
    expect(parsed.every(line => line.type.startsWith('check:'))).toBe(true)
    expect(stderr()).not.toContain('checked')
    expect(stderr()).not.toContain(ESC)
  })

  it('writes no word of a reply or an error under --progress json, whatever the server sent', async () => {
    const reply = 'PLANTED-REPLY-TEXT'
    const error = 'PLANTED-ERROR-TEXT'
    const sent = { reply: 0, error: 0 }
    // A server that refuses the JSON mode and the count with a message of its own, and answers in prompt mode with text that is no JSON.
    const server = await fakeServer(async (request, response) => {
      const route = (request.url ?? '').split('?')[0]
      if (request.method === 'GET' && route === '/props') {
        json(response, 200, {
          default_generation_settings: { n_ctx: 32768 },
          total_slots: 4,
        })
        return
      }
      const body = await bodyOf(request)
      if (route === '/v1/chat/completions/input_tokens' || body.response_format !== undefined) {
        sent.error += 1
        json(response, 400, {
          error: { message: `response_format is not supported: ${error}` },
        })
        return
      }
      sent.reply += 1
      json(response, 200, chat(`${reply} {"ok": tru`, 'stop', 8))
    })
    closers.push(server.close)
    const { cwd, path } = configFor(server.url)
    const { io, stdout, stderr } = harness({
      argv: [
        'check',
        '-c',
        path,
        '-p',
        'security',
        '--progress',
        'json',
      ],
      cwd,
      clock: fakeClock(),
    })
    expect(await runCli(io)).toBe(EXIT.runtime)
    // Both texts were sent, and the checks that read them failed.
    expect(sent.reply).toBeGreaterThan(0)
    expect(sent.error).toBeGreaterThan(0)
    const parsed = stderr().split('\n').filter(line => line !== '').map(line => progressLineSchema.parse(JSON.parse(line)))
    const records = parsed.flatMap(line => line.type === 'check:end'
      ? [line.check]
      : [])
    expect(records.map(record => `${record.provider.id} ${record.json} ${record.passed}`).sort()).toEqual(['local fails false', 'research fails false'])
    // No line, in either stream, holds a word of either.
    for (const text of [
      stderr(),
      stdout(),
    ]) {
      expect(text).not.toContain(reply)
      expect(text).not.toContain(error)
      expect(text).not.toContain('PLANTED')
    }
  })

  it('writes interrupted as a cli:line, and no summary, under --progress json', async () => {
    const { cwd, path, held, release } = await slowResearch()
    const stop = new AbortController()
    const { io, stderr } = harness({
      argv: [
        'check',
        '-c',
        path,
        '-p',
        'security',
        '--progress',
        'json',
      ],
      cwd,
      clock: fakeClock(),
      signal: stop.signal,
    })
    const exit = runCli(io)
    await vi.waitFor(() => expect(held.chats).toHaveLength(1))
    stop.abort()
    expect(await exit).toBe(EXIT.interrupted)
    const parsed = stderr().split('\n').filter(line => line !== '').map(line => progressLineSchema.parse(JSON.parse(line)))
    expect(parsed.at(-1)).toEqual({ type: 'cli:line', level: 'notice', text: 'interrupted' })
    expect(parsed.filter(line => line.type === 'check:end')).toHaveLength(1)
    release()
  })

  it('writes warnings and errors alone under --progress none, and the fragment on stdout', async () => {
    const server = await llama({ refuseJsonMode: true })
    const { cwd, path } = configFor(server.url)
    const quiet = harness({
      argv: [
        'check',
        '-c',
        path,
        '-p',
        'security',
        '--progress',
        'none',
      ],
      cwd,
      clock: fakeClock(),
    })
    expect(await runCli(quiet.io)).toBe(EXIT.runtime)
    expect(quiet.stderr()).toBe('')
    expect(quiet.stdout()).toContain('    structuredOutput: prompt\n')

    // A warning of the config is written, and an error is: the lines of the check are not.
    const gateway = directory()
    const gatewayPath = join(gateway, 'quorum.yaml')
    writeFileSync(gatewayPath, [
      'providers:',
      '  api: {protocol: openai-compatible, baseUrl: "http://gateway.example.com/v1", model: local-model, contextTokens: 32768, apiKeyEnv: GATEWAY_KEY, stream: false, retries: 0, loadedWindow: off}',
      '',
    ].join('\n'))
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('fetch failed')
    }))
    const warned = harness({
      argv: [
        'check',
        '-c',
        gatewayPath,
        '--progress',
        'none',
      ],
      cwd: gateway,
      env: { GATEWAY_KEY: 'local-key' },
      clock: fakeClock(),
    })
    expect(await runCli(warned.io)).toBe(EXIT.runtime)
    expect(warned.stderr().split('\n')).toEqual([
      expect.stringMatching(/^warning: .*sends the key over plain http to a host other than this machine$/),
      '',
    ])
    expect(warned.stdout()).toBe('')

    const failed = harness({
      argv: [
        'check',
        '-c',
        join(gateway, 'missing.yaml'),
        '--progress',
        'none',
      ],
      cwd: gateway,
      clock: fakeClock(),
    })
    expect(await runCli(failed.io)).toBe(EXIT.usage)
    expect(failed.stderr()).toMatch(/^Error: /)
  })

  it('writes a config error as one cli:line, with no usage, under --progress json', async () => {
    const cwd = directory()
    const { io, stdout, stderr } = harness({
      argv: [
        'check',
        '-c',
        join(cwd, 'missing.yaml'),
        '--progress',
        'json',
      ],
      cwd,
      clock: fakeClock(),
    })
    expect(await runCli(io)).toBe(EXIT.usage)
    expect(stdout()).toBe('')
    const lines = stderr().split('\n').filter(line => line !== '')
    expect(lines).toHaveLength(1)
    const parsed = progressLineSchema.parse(JSON.parse(lines[0]!))
    expect(parsed).toEqual({
      type: 'cli:line',
      level: 'error',
      text: expect.stringMatching(/^Error: /),
    })
    expect(stderr()).not.toContain('Usage:')
  })

  it('writes no interrupted under --progress none, and a cli:line under --progress json, for an interrupt before the config is read', async () => {
    const cwd = directory()
    const stop = new AbortController()
    stop.abort()
    const run = async (mode: string): Promise<{ code: number, stdout: string, stderr: string }> => {
      const { io, stdout, stderr } = harness({
        argv: [
          'check',
          '-c',
          join(cwd, 'missing.yaml'),
          '--progress',
          mode,
        ],
        cwd,
        clock: fakeClock(),
        signal: stop.signal,
      })
      const code = await runCli(io)
      return {
        code,
        stdout: stdout(),
        stderr: stderr(),
      }
    }
    expect(await run('none')).toEqual({ code: EXIT.interrupted, stdout: '', stderr: '' })
    const json = await run('json')
    expect(json).toEqual({
      code: EXIT.interrupted,
      stdout: '',
      stderr: '{"type":"cli:line","level":"notice","text":"interrupted"}\n',
    })
    expect(await run('plain')).toEqual({ code: EXIT.interrupted, stdout: '', stderr: 'interrupted\n' })
  })

  it('refuses --progress live off a terminal, exit 2, before any config is read', async () => {
    const cwd = directory()
    const { code, stdout, stderr } = await check([
      '-c',
      join(cwd, 'missing.yaml'),
      '--progress',
      'live',
    ], cwd)
    expect(code).toBe(EXIT.usage)
    expect(stdout).toBe('')
    expect(stderr).toBe(`Error: --progress: live needs stderr to be a terminal: use plain\n${CHECK_USAGE}`)
    const unknown = await check(['--progress', 'loud'], cwd)
    expect(unknown.code).toBe(EXIT.usage)
    expect(unknown.stderr).toBe(`Error: --progress: must be auto, live, plain, json or none\n${CHECK_USAGE}`)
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
