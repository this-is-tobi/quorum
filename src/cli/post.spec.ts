import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KEY_VARIABLES } from '../config/env.ts'
import { outcome } from '../core/outcome.ts'
import { inertJson } from '../core/sanitize.ts'
import type { QuorumResult, ReviewSource } from '../core/types.ts'
import { VERSION } from '../core/version.ts'
import { GitHubFailure } from '../github/client.ts'
import { MAX_EVENT_BYTES } from '../github/event.ts'
import { post } from '../github/post.ts'
import { SUMMARY_MARKER } from '../report/markdown.ts'
import { actionPayload } from '../report/payload.ts'
import { publicView } from '../report/view.ts'
import { CLAUDE_TOKEN_VARIABLES } from '../providers/claude-code.ts'
import { presets } from '../providers/presets.ts'
import { harness } from '../testing/cli.ts'
import { fakeClock } from '../testing/clock.ts'
import type { FakeClock } from '../testing/clock.ts'
import { fakeGitHub } from '../testing/github.ts'
import type { FakeFile, FakeGitHub, FakeGitHubState, FakeReply, FakeRequest } from '../testing/github.ts'
import { reportResult, SQL, TOKEN as UNREVIEWED } from '../testing/report.ts'
import { fakeJsonServer } from '../testing/server.ts'
import { EXIT, runCli } from './main.ts'
import { MODEL_KEY_VARIABLES, POST_USAGE } from './post.ts'

vi.mock('../github/post.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../github/post.ts')>()
  return {
    ...actual,
    post: vi.fn(actual.post),
  }
})

/** The write token's sentinel: no line, file or error message may hold it. */
const TOKEN = 'test-token-sentinel'
const REPOSITORY = 'example/project'
/** The head of the fixtures' range, which the pull request, the event and the result all name. */
const HEAD = '7b2e4d0'.padEnd(40, 'a')
const SHORT = HEAD.slice(0, 7)
const BASE = 'b'.repeat(40)
const ELSEWHERE = 'c'.repeat(40)
/** The login the fake gives what it creates: the post's default `--author`. */
const LOGIN = 'github-actions[bot]'
const REPLY = 'a reply the command must never quote'

const NOT_FILE = 'GITHUB_EVENT_PATH is not set, or names no file quorum post can read'
const NOT_EVENT = 'the event file is not a pull request event quorum post reads'
const API_URL_WORDS = 'must be an https URL, or http to 127.0.0.1, ::1 or localhost'
const DEADLINE_WORDS = 'QUORUM_POST_TIMEOUT_MS must be a whole number of milliseconds, from 1000 to 86400000'
const FORBIDDEN = 'quorum post stopped at the pull request read (http 403): the token may not do this: the post job needs pull-requests: write, and GitHub refuses a comment on a locked conversation'
const PASS_LINE = `posted on ${SHORT}: the summary posted, 0 line comments in a review, 0 already posted, 0 on its file, 0 in the summary alone\n`

/** What every line of stderr is: printable ASCII, with no backtick, since `inertLine` leaves one. */
const ASCII_LINES = /^[\x20-\x7E\n]*$/

const closers: Array<() => Promise<void>> = []
let directory = ''

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'quorum-post-'))
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.mocked(post).mockClear()
  await Promise.all(closers.splice(0).map(async close => close()))
  rmSync(directory, { recursive: true, force: true, maxRetries: 2 })
})

/** The result of a review of the pull request's head: a finding on `src/auth/login.ts` line 42, an unreviewed one, and a discarded one. */
const FINDINGS: QuorumResult = reportResult({
  meta: { version: VERSION },
})

/** A review that found nothing and left nothing out. */
const PASS: QuorumResult = reportResult({
  kept: [],
  unreviewed: [],
  discarded: [],
  meta: {
    version: VERSION,
    incomplete: [],
    leftOut: [],
    flags: [],
  },
})

/** A result that only an unreviewed finding keeps from a pass: `--allow-incomplete` concludes it as a pass. */
const LIFTABLE: QuorumResult = reportResult({
  kept: [],
  unreviewed: [UNREVIEWED],
  discarded: [],
  meta: {
    version: VERSION,
    incomplete: [],
    leftOut: [],
    flags: [],
  },
})

/** The source of a review of the commits from `BASE` to `head`. */
function rangeAt(head: string): ReviewSource {
  return {
    kind: 'range',
    base: BASE,
    mergeBase: BASE,
    head,
    objectFormat: 'sha1',
  }
}

/** `FINDINGS` of the source named. */
function reviewOf(source: QuorumResult['meta']['source']): QuorumResult {
  return reportResult({
    meta: { version: VERSION, source },
  })
}

function patchOf(start: number, count: number): string {
  return [
    `@@ -${start},${count} +${start},${count} @@`,
    ...Array.from({ length: count }, (_, index) => ` line ${start + index}`),
  ].join('\n')
}

/** The pull request changes one file, and GitHub takes a comment on each of its five lines: the one finding of `FINDINGS` sits on line 42. */
function diffFiles(): FakeFile[] {
  return [
    {
      filename: 'src/auth/login.ts',
      status: 'modified',
      patch: patchOf(40, 5),
      commentable: [40, 41, 42, 43, 44],
    },
  ]
}

function stateOf(changes: Partial<FakeGitHubState> = {}): FakeGitHubState {
  return {
    pull: { state: 'open', head: HEAD },
    files: diffFiles(),
    issueComments: [],
    reviewComments: [],
    reviews: [],
    ...changes,
  }
}

/** A `pull_request` event of this repository, with whatever else GitHub puts in one. */
function eventOf(changes: { head?: string, headRepository?: string | null, baseRepository?: string, number?: number } = {}): unknown {
  return {
    action: 'synchronize',
    number: changes.number ?? 1,
    pull_request: {
      number: changes.number ?? 1,
      title: REPLY,
      head: {
        sha: changes.head ?? HEAD,
        repo: changes.headRepository === null
          ? null
          : { full_name: changes.headRepository ?? REPOSITORY, private: false },
      },
      base: {
        sha: BASE,
        repo: { full_name: changes.baseRepository ?? REPOSITORY },
      },
    },
  }
}

function writeFile(name: string, text: string): string {
  const path = join(directory, name)
  writeFileSync(path, text)
  return path
}
const writeResult = (result: QuorumResult, name = 'result.json'): string => writeFile(name, inertJson(result))
const readFile = (name: string): string => readFileSync(join(directory, name), 'utf8')

interface Ran {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

interface RunOptions {
  /** Variables set over the run's own, or the model keys added. */
  readonly env?: Record<string, string>
  /** Variables the run does not have. */
  readonly without?: readonly string[]
  readonly signal?: AbortSignal
  /** What stdin holds, for a result given as `-`. */
  readonly stdin?: string
}

interface Setup {
  readonly github: FakeGitHub
  readonly state: FakeGitHubState
  readonly clock: FakeClock
  readonly url: string
  readonly eventPath: string
  readonly run: (argv: string[], options?: RunOptions) => Promise<Ran>
}

/**
 * A fake GitHub on 127.0.0.1 whose pull request is open at `HEAD`, its event file, and a `quorum post` that runs against both
 * with the variables a `pull_request` job holds: the token's sentinel, the repository, the event and the API URL.
 */
async function setup(changes: { state?: Partial<FakeGitHubState>, event?: unknown, number?: number, onRequest?: (request: FakeRequest) => void } = {}): Promise<Setup> {
  const state = stateOf(changes.state)
  const github = fakeGitHub(state, { login: LOGIN, number: changes.number })
  const server = await fakeJsonServer(async (request, origin) => {
    changes.onRequest?.(request)
    return github.handle(request, origin)
  })
  closers.push(server.close)
  const eventPath = writeFile('event.json', typeof changes.event === 'string'
    ? changes.event
    : JSON.stringify(changes.event ?? eventOf()))
  const clock = fakeClock()
  const env: Record<string, string> = {
    GITHUB_TOKEN: TOKEN,
    GITHUB_REPOSITORY: REPOSITORY,
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_EVENT_PATH: eventPath,
    QUORUM_GITHUB_API_URL: server.url,
  }
  return {
    github,
    state,
    clock,
    url: server.url,
    eventPath,
    run: async (argv, options = {}) => {
      const given = {
        ...env,
        ...options.env,
      }
      for (const name of options.without ?? []) delete given[name]
      const { io, stdout, stderr } = harness({
        argv: ['post', ...argv],
        cwd: directory,
        env: given,
        clock,
        signal: options.signal,
        stdin: options.stdin,
      })
      // The client's waits (the second between two writes, a rate limit's, a retry's) are timers of the fake clock: a pause is the one
      // moment exactly one timer is pending, since a request holds two, and that timer is fired as it is armed.
      const progress = { settled: false }
      const running = runCli(io).finally(() => {
        progress.settled = true
      })
      while (!progress.settled) {
        await new Promise(resolve => setImmediate(resolve))
        if (clock.pending() === 1) clock.fireNext()
      }
      return {
        code: await running,
        stdout: stdout(),
        stderr: stderr(),
      }
    },
  }
}

/** What a request is, as a spec compares it: its method and its path without the query. */
const requestsOf = (github: FakeGitHub): string[] => github.requests.map(({ method, path }) => `${method} ${path.split('?')[0]}`)

const READS = [
  'GET /repos/example/project/pulls/1',
  'GET /repos/example/project/issues/1/comments',
  'GET /repos/example/project/pulls/1/comments',
  'GET /repos/example/project/pulls/1/files',
]
const SUMMARY_POST = 'POST /repos/example/project/issues/1/comments'

describe('quorum post', () => {
  it('prints the usage for -h and --help on stdout, and exits 0', async () => {
    const { run, github } = await setup()
    for (const flag of ['-h', '--help']) {
      expect(await run([flag])).toEqual({ code: EXIT.ok, stdout: POST_USAGE, stderr: '' })
    }
    // The help comes before every check of the environment.
    expect(await run(['--help'], {
      without: ['GITHUB_TOKEN', 'GITHUB_REPOSITORY'],
    })).toMatchObject({ code: EXIT.ok, stdout: POST_USAGE })
    expect(github.requests).toHaveLength(0)
  })

  it('words its usage as the plan does, and tells that --comments does nothing with --no-result', () => {
    expect(POST_USAGE).toBe([
      'Usage: quorum post [options] [result]',
      '',
      'Post a saved review on the GitHub pull request of this run\'s event: the summary comment, updated in place, and one review of line comments.',
      '',
      'Options:',
      '      --comments <which>            both, summary or lines (both by default); it has no effect with --no-result',
      '      --comment-profile <id>        Post line comments of this profile only; repeat it for several',
      '      --comment-confidence <level>  Post line comments at this confidence only: high, medium, low or unreviewed; repeat it',
      '      --max-comments <n>            Post at most this many line and file comments, 20 by default; the others stay in the summary',
      '      --author <login>              The login the token posts as, github-actions[bot] by default; any other token needs it',
      '      --allow-incomplete            Conclude pass, as the review would with it, when every gap is a vote that failed in passing',
      '      --no-result                   Say on the pull request that its head\'s review wrote no result',
      '  -o, --output <format>=<path>      Also write a report of the result: markdown or sarif; repeat it',
      '      --dry-run                     Read the pull request and say what would be posted, and post nothing',
      '  -h, --help                        Print this help and exit',
      '',
    ].join('\n'))
    expect(POST_USAGE).toMatch(ASCII_LINES)
    for (const line of POST_USAGE.split('\n').slice(5, -1)) expect(line.slice(36, 37), line).not.toBe(' ')
  })

  describe('the refusals before any request', () => {
    interface Refusal {
      readonly name: string
      readonly argv?: string[]
      readonly env?: Record<string, string>
      readonly without?: string[]
      readonly event?: unknown
      /** Written to the event path in place of the event, given the path. */
      readonly eventFile?: (path: string) => void
      readonly result?: QuorumResult | string
      readonly line: string
      /** Whether the usage follows the line, which a flag error's does and no other's. */
      readonly usage?: boolean
    }

    async function refuses(refusal: Refusal): Promise<void> {
      const { run, github, eventPath } = await setup({ event: refusal.event })
      refusal.eventFile?.(eventPath)
      const result = refusal.result ?? FINDINGS
      if (typeof result === 'string') writeFile('result.json', result)
      else writeResult(result)
      const done = await run(refusal.argv ?? ['result.json'], { env: refusal.env, without: refusal.without })
      expect(done).toEqual({
        code: EXIT.usage,
        stdout: '',
        stderr: `Error: ${refusal.line}\n${refusal.usage === true
          ? POST_USAGE
          : ''}`,
      })
      expect(done.stderr).toMatch(ASCII_LINES)
      expect(github.requests).toHaveLength(0)
    }

    const FLAGS: Refusal[] = [
      {
        name: '--comments that is none of the three',
        argv: ['result.json', '--comments', 'everything'],
        line: '--comments takes both, summary or lines',
      },
      {
        name: '--comments given twice',
        argv: [
          'result.json',
          '--comments',
          'both',
          '--comments',
          'lines',
        ],
        line: '--comments takes both, summary or lines',
      },
      {
        name: '--comment-confidence that is no level',
        argv: ['result.json', '--comment-confidence', 'certain'],
        line: '--comment-confidence takes high, medium, low or unreviewed',
      },
      {
        name: '--comment-profile that is no profile id',
        argv: ['result.json', '--comment-profile', 'Not_An_Id'],
        line: '--comment-profile takes a profile id',
      },
      {
        name: '--comment-profile of an id with a backtick',
        argv: ['result.json', '--comment-profile', 'a`b'],
        line: '--comment-profile takes a profile id',
      },
      ...[
        '0',
        '26',
        '100',
        '101',
        '999',
        '1000',
        '-1',
        'ten',
        '1.5',
        '007',
        '',
      ].map(value => ({
        name: `--max-comments ${JSON.stringify(value)}`,
        argv: ['result.json', `--max-comments=${value}`],
        line: '--max-comments takes a whole number from 1 to 25',
      })),
      {
        name: '--max-comments given twice',
        argv: [
          'result.json',
          '--max-comments',
          '5',
          '--max-comments',
          '6',
        ],
        line: '--max-comments takes a whole number from 1 to 25',
      },
      ...[
        ['a backtick', 'ev`il'],
        ['a space', 'a b'],
        ['a double hyphen', 'a--b'],
        ['a leading hyphen', '-a'],
        ['a trailing hyphen', 'a-'],
        [
          '40 characters',
          'a'.repeat(40),
        ],
        ['no name', ''],
        ['another suffix', 'a[bots]'],
        ['a suffix alone', '[bot]'],
        ['a non-ASCII letter', `caf${String.fromCharCode(0xE9)}`],
      ].map(([why, login]) => ({
        name: `--author with ${why}`,
        argv: ['result.json', `--author=${login}`],
        line: '--author takes a GitHub login',
      })),
      {
        name: '--author given twice',
        argv: [
          'result.json',
          '--author',
          'a',
          '--author',
          'b',
        ],
        line: '--author takes a GitHub login',
      },
      {
        name: '--output of the text format',
        argv: ['result.json', '-o', 'text=out.txt'],
        line: 'quorum post writes markdown or sarif with --output',
      },
      {
        name: '--output of the json format',
        argv: ['result.json', '--output', 'json=out.json'],
        line: 'quorum post writes markdown or sarif with --output',
      },
      {
        name: '--output written wrongly',
        argv: ['result.json', '-o', 'markdown'],
        line: '--output: must be written <format>=<path>, the format text, json, brief, markdown, payload or sarif',
      },
      {
        name: '--output naming one file twice',
        argv: [
          'result.json',
          '-o',
          'markdown=a',
          '-o',
          'sarif=a',
        ],
        line: '--output: names one file twice',
      },
      {
        name: '--no-result with a result file',
        argv: ['--no-result', 'result.json'],
        line: '--no-result takes no result file',
      },
      {
        name: '--no-result with --output',
        argv: ['--no-result', '-o', 'markdown=m.md'],
        line: '--output needs a result: --no-result writes no report',
      },
      { name: 'no result file and no --no-result', argv: [], line: 'quorum post needs a result file, or --no-result' },
      {
        name: 'a second result file',
        argv: ['result.json', 'other.json'],
        line: 'takes one result file, and 1 more argument(s) were given',
      },
    ].map(refusal => ({ ...refusal, usage: true }))

    it.each(FLAGS)('refuses $name, with the usage', refuses)

    it('refuses a flag quorum post does not have, with the usage', async () => {
      const { run, github } = await setup()
      const done = await run(['--bogus'])
      expect(done.code).toBe(EXIT.usage)
      expect(done.stderr).toMatch(/^Error: Unknown option '--bogus'/)
      expect(done.stderr.endsWith(POST_USAGE)).toBe(true)
      expect(github.requests).toHaveLength(0)
    })

    it('accepts a login of 39 characters, a hyphen inside it and the [bot] suffix', async () => {
      const { run } = await setup()
      writeResult(PASS)
      for (const login of [
        'a'.repeat(39),
        'a-b',
        'github-actions[bot]',
        'dependabot[bot]',
        'A1',
      ]) {
        expect(await run(['result.json', '--dry-run', `--author=${login}`])).toMatchObject({ code: EXIT.ok, stdout: '' })
      }
    })

    it.each(MODEL_KEY_VARIABLES)('refuses a run whose environment holds %s, before any request', async (name) => {
      await refuses({
        name,
        env: { [name]: 'a-key-the-run-must-not-hold' },
        line: `quorum post holds no model key, and ${name} is set: move it to the review job`,
      })
    })

    it('lets a model key that is empty or blank pass', async () => {
      const { run, github } = await setup()
      writeResult(PASS)
      const done = await run(['result.json', '--dry-run'], {
        env: { OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '  ' },
      })
      expect(done.code).toBe(EXIT.ok)
      expect(github.requests.length).toBeGreaterThan(0)
    })

    it('lists every preset\'s key variable, the role keys and their aliases, and Claude Code\'s tokens, sorted and once', () => {
      const presetKeys = Object.values(presets).flatMap(preset => preset.apiKeyEnv ?? [])
      expect(presetKeys.length).toBeGreaterThan(5)
      expect(MODEL_KEY_VARIABLES).toEqual([
        ...new Set([
          ...KEY_VARIABLES,
          ...presetKeys,
          ...CLAUDE_TOKEN_VARIABLES,
        ]),
      ].sort())
      expect(MODEL_KEY_VARIABLES).toEqual(expect.arrayContaining([
        'QUORUM_RESEARCH_API_KEY',
        'QUORUM_VOTER_API_KEY',
        'RESEARCH_API_KEY',
        'VOTER_API_KEY',
        'OPENAI_API_KEY',
        'ANTHROPIC_API_KEY',
        'GEMINI_API_KEY',
        'ANTHROPIC_AUTH_TOKEN',
        'CLAUDE_CODE_OAUTH_TOKEN',
        'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
      ]))
      expect(MODEL_KEY_VARIABLES).not.toContain('GITHUB_TOKEN')
    })

    const ENVIRONMENT: Refusal[] = [
      {
        name: 'a token that is not set',
        without: ['GITHUB_TOKEN'],
        line: 'GITHUB_TOKEN is not set: quorum post posts with the token given there',
      },
      {
        name: 'a token that is blank',
        env: { GITHUB_TOKEN: '  ' },
        line: 'GITHUB_TOKEN is not set: quorum post posts with the token given there',
      },
      ...[
        ['not set', undefined],
        ['one name', 'example'],
        ['three names', 'example/project/more'],
        ['a dot name', 'example/..'],
        ['a leading hyphen', '-example/project'],
        ['a space', 'example/pro ject'],
      ].map(([why, value]) => ({
        name: `a repository that is ${why}`,
        ...value === undefined
          ? {
              without: ['GITHUB_REPOSITORY'],
            }
          : {
              env: { GITHUB_REPOSITORY: value },
            },
        line: 'GITHUB_REPOSITORY is not set, or is not owner/name',
      })),
      {
        name: 'a push event',
        env: { GITHUB_EVENT_NAME: 'push' },
        line: 'quorum post runs on a pull_request event, and this run\'s event is push',
      },
      {
        name: 'a pull_request_target event',
        env: { GITHUB_EVENT_NAME: 'pull_request_target' },
        line: 'quorum post runs on a pull_request event, and this run\'s event is pull_request_target',
      },
      {
        name: 'an event name that is not set',
        without: ['GITHUB_EVENT_NAME'],
        line: 'quorum post runs on a pull_request event, and GITHUB_EVENT_NAME names none',
      },
      {
        name: 'an event name with a capital',
        env: { GITHUB_EVENT_NAME: 'Push' },
        line: 'quorum post runs on a pull_request event, and GITHUB_EVENT_NAME names none',
      },
      {
        name: 'an event name with a backtick',
        env: { GITHUB_EVENT_NAME: 'pu`sh' },
        line: 'quorum post runs on a pull_request event, and GITHUB_EVENT_NAME names none',
      },
      {
        name: 'an event name of 65 letters',
        env: {
          GITHUB_EVENT_NAME: 'a'.repeat(65),
        },
        line: 'quorum post runs on a pull_request event, and GITHUB_EVENT_NAME names none',
      },
      {
        name: 'an event path that is not set',
        without: ['GITHUB_EVENT_PATH'],
        line: NOT_FILE,
      },
      {
        name: 'an event path of no file',
        env: { GITHUB_EVENT_PATH: '/nowhere/event.json' },
        line: NOT_FILE,
      },
      {
        name: 'an event path of a directory',
        env: { GITHUB_EVENT_PATH: '.' },
        line: NOT_FILE,
      },
      { name: 'an event file that is no JSON', event: 'not json', line: NOT_EVENT },
      { name: 'an event file that is a list', event: [], line: NOT_EVENT },
      {
        name: 'an event file with no pull request',
        event: { action: 'opened' },
        line: NOT_EVENT,
      },
      {
        name: 'an event file whose head is no commit',
        event: eventOf({ head: 'ABC' }),
        line: NOT_EVENT,
      },
      {
        name: 'an event file whose number is zero',
        event: eventOf({ number: 0 }),
        line: NOT_EVENT,
      },
      {
        name: 'an event file of one byte over the cap',
        eventFile: (path) => {
          writeFileSync(path, '')
          truncateSync(path, MAX_EVENT_BYTES + 1)
        },
        line: NOT_EVENT,
      },
      {
        name: 'an event of another repository',
        event: eventOf({ baseRepository: 'example/other' }),
        line: 'the event is of another repository than GITHUB_REPOSITORY',
      },
      {
        name: 'a fork\'s pull request',
        event: eventOf({ headRepository: 'someone/project' }),
        line: 'the pull request comes from a fork, and quorum post does not post on one',
      },
      {
        name: 'a pull request whose head repository is gone',
        event: eventOf({ headRepository: null }),
        line: 'the pull request comes from a fork, and quorum post does not post on one',
      },
    ]

    it.each(ENVIRONMENT)('refuses $name', refuses)

    it('names the one variable that holds the API URL, and never its value', async () => {
      const refused = [
        'http://example.com',
        'ftp://127.0.0.1',
        'https://user:pass@example.com',
        'not a url',
        'http://127.0.0.1.example.com',
        'http://127.0.0.2',
        'http://user@127.0.0.1:8080',
        'file:///etc/passwd',
        'https://ghe.example.com/api/v3?a=b',
        'https://ghe.example.com/api/v3?',
        'https://ghe.example.com/api/v3#top',
        'https://ghe.example.com/api/v3#',
        'http://127.0.0.1:8080/?a=b',
      ]
      for (const url of refused) {
        for (const [variable, other] of [
          ['QUORUM_GITHUB_API_URL', 'GITHUB_API_URL'],
          ['GITHUB_API_URL', 'QUORUM_GITHUB_API_URL'],
        ] as const) {
          const { run, github } = await setup()
          writeResult(PASS)
          const done = await run(['result.json'], {
            env: { [variable]: url },
            without: variable === 'GITHUB_API_URL'
              ? [other]
              : [],
          })
          expect(done, url).toEqual({ code: EXIT.usage, stdout: '', stderr: `Error: ${variable} ${API_URL_WORDS}\n` })
          expect(github.requests).toHaveLength(0)
        }
      }
    })

    it('reads GITHUB_API_URL when QUORUM_GITHUB_API_URL is not set, and QUORUM_GITHUB_API_URL over it', async () => {
      const { run, github, url } = await setup()
      writeResult(PASS)
      const over = await run(['result.json', '--dry-run'], {
        env: { GITHUB_API_URL: 'http://example.com' },
      })
      expect(over.code).toBe(EXIT.ok)
      const only = await run(['result.json', '--dry-run'], {
        env: { GITHUB_API_URL: url },
        without: ['QUORUM_GITHUB_API_URL'],
      })
      expect(only.code).toBe(EXIT.ok)
      expect(github.requests.length).toBeGreaterThan(0)
    })

    it.each([
      'http://[::1]:8443',
      'http://localhost:8443',
      'https://ghe.example.com/api/v3',
      'https://api.github.com',
    ])('accepts the API URL %s, and sends its requests there', async (url) => {
      const urls: string[] = []
      vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
        urls.push(String(input))
        return new Response(JSON.stringify({
          state: 'closed',
          head: { sha: HEAD },
        }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }))
      const { run } = await setup()
      writeResult(PASS)
      const done = await run(['result.json'], {
        env: { QUORUM_GITHUB_API_URL: url },
      })
      expect(done).toEqual({ code: EXIT.ok, stdout: '', stderr: 'the pull request is closed: nothing was posted\n' })
      expect(urls).toEqual([`${url}/repos/example/project/pulls/1`])
    })

    it('accepts http to 127.0.0.1, the fake server of these specs', async () => {
      const { run, url } = await setup()
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
      writeResult(PASS)
      expect((await run(['result.json', '--dry-run'])).code).toBe(EXIT.ok)
    })

    const DEADLINES: Refusal[] = [
      '86400001',
      '2147483648',
      '0',
      '-5',
      'abc',
      '1.5',
      '999',
      '0600000',
      '1e5',
    ].map(value => ({
      name: `a QUORUM_POST_TIMEOUT_MS of ${JSON.stringify(value)}`,
      env: { QUORUM_POST_TIMEOUT_MS: value },
      line: DEADLINE_WORDS,
    }))

    it.each(DEADLINES)('refuses $name', refuses)

    it('runs under a deadline of 600000 milliseconds, or the one QUORUM_POST_TIMEOUT_MS sets', async () => {
      const { run, clock } = await setup()
      writeResult(PASS)
      expect((await run(['result.json', '--dry-run'])).code).toBe(EXIT.ok)
      expect(clock.armed[0]).toBe(600_000)
      expect((await run(['result.json', '--dry-run'], {
        env: { QUORUM_POST_TIMEOUT_MS: '90000' },
      })).code).toBe(EXIT.ok)
      expect(clock.armed.filter(ms => ms === 90_000).length).toBeGreaterThan(0)
    })

    const RESULTS: Refusal[] = [
      {
        name: 'a result file that does not exist',
        argv: ['missing.json'],
        line: 'the result file does not exist',
      },
      { name: 'a result that is no JSON', result: 'not json', line: 'the result is not JSON' },
      {
        name: 'a result of another release',
        result: reportResult({
          meta: { version: '0.0.1' },
        }),
        line: 'the result was written by another release of quorum: render it with the release that wrote it',
      },
      { name: 'a result quorum does not write', result: `{"meta":{"version":"${VERSION}"}}`, line: 'the result is not one quorum writes, at kept' },
      {
        name: 'a result of a diff, which names no commit',
        result: reviewOf({ kind: 'diff' }),
        line: 'the result names no commit, so it is no review of this pull request\'s head',
      },
      ...[
        [
          'a result of local changes before a first commit',
          { kind: 'local', head: null, objectFormat: 'sha1' },
          'a local review',
        ],
        [
          'a result of local changes on the pull request\'s head',
          { kind: 'local', head: HEAD, objectFormat: 'sha1' },
          'a local review',
        ],
        [
          'a result of staged changes on the pull request\'s head',
          { kind: 'staged', head: HEAD, objectFormat: 'sha1' },
          'a staged review',
        ],
        [
          'a result of staged changes before a first commit',
          { kind: 'staged', head: null, objectFormat: 'sha1' },
          'a staged review',
        ],
        [
          'a result of paths at the pull request\'s head',
          {
            kind: 'paths',
            commit: HEAD,
            paths: ['src'],
            skips: false,
            objectFormat: 'sha1',
          },
          'a path review',
        ],
      ].map(([name, source, review]) => ({
        name: name as string,
        result: reviewOf(source as ReviewSource),
        line: `the result is of ${review as string}, so it is no review of this pull request's head`,
      })),
      {
        name: 'a result of another commit',
        result: reviewOf(rangeAt(ELSEWHERE)),
        line: 'the result is of another commit than this pull request\'s head',
      },
      {
        name: 'a --comment-profile that is no profile of the result',
        argv: ['result.json', '--comment-profile', 'style'],
        line: '--comment-profile names style, which is no profile of the result',
      },
      {
        name: 'a --comment-profile one of two is not',
        argv: [
          'result.json',
          '--comment-profile',
          'security',
          '--comment-profile',
          'style',
        ],
        line: '--comment-profile names style, which is no profile of the result',
      },
      {
        name: 'an --output in a directory that does not exist',
        argv: ['result.json', '-o', 'markdown=gone/m.md'],
        line: '--output markdown: is in no directory',
      },
    ]

    it.each(RESULTS)('refuses $name', refuses)

    it('refuses a result of another head before any request', async () => {
      const { run, github } = await setup()
      writeResult(reviewOf(rangeAt(ELSEWHERE)))
      const done = await run(['result.json', '--dry-run'])
      expect(done).toEqual({ code: EXIT.usage, stdout: '', stderr: 'Error: the result is of another commit than this pull request\'s head\n' })
      expect(github.requests).toHaveLength(0)
    })

    it('speaks the first refusal of its order, whatever fails after it', async () => {
      const ORDER: Array<[string, Refusal, Refusal]> = [
        [
          'a flag before a model key',
          {
            name: '',
            argv: ['result.json', '--comments', 'x'],
            env: { OPENAI_API_KEY: 'k' },
            line: '--comments takes both, summary or lines',
            usage: true,
          },
          {
            name: '',
            env: { OPENAI_API_KEY: 'k' },
            line: 'quorum post holds no model key, and OPENAI_API_KEY is set: move it to the review job',
          },
        ],
        [
          'a model key before the token',
          {
            name: '',
            env: { OPENAI_API_KEY: 'k' },
            without: ['GITHUB_TOKEN'],
            line: 'quorum post holds no model key, and OPENAI_API_KEY is set: move it to the review job',
          },
          {
            name: '',
            without: ['GITHUB_TOKEN'],
            line: 'GITHUB_TOKEN is not set: quorum post posts with the token given there',
          },
        ],
        [
          'the token before the repository',
          {
            name: '',
            without: ['GITHUB_TOKEN', 'GITHUB_REPOSITORY'],
            line: 'GITHUB_TOKEN is not set: quorum post posts with the token given there',
          },
          {
            name: '',
            without: ['GITHUB_REPOSITORY'],
            line: 'GITHUB_REPOSITORY is not set, or is not owner/name',
          },
        ],
        [
          'the repository before the event',
          {
            name: '',
            without: ['GITHUB_REPOSITORY'],
            env: { GITHUB_EVENT_NAME: 'push' },
            line: 'GITHUB_REPOSITORY is not set, or is not owner/name',
          },
          {
            name: '',
            env: { GITHUB_EVENT_NAME: 'push' },
            line: 'quorum post runs on a pull_request event, and this run\'s event is push',
          },
        ],
        [
          'the event before its file',
          {
            name: '',
            without: ['GITHUB_EVENT_PATH'],
            env: { GITHUB_EVENT_NAME: 'push' },
            line: 'quorum post runs on a pull_request event, and this run\'s event is push',
          },
          {
            name: '',
            without: ['GITHUB_EVENT_PATH'],
            line: NOT_FILE,
          },
        ],
        [
          'the event file\'s repository before the fork',
          {
            name: '',
            event: eventOf({ baseRepository: 'example/other', headRepository: 'someone/project' }),
            line: 'the event is of another repository than GITHUB_REPOSITORY',
          },
          {
            name: '',
            event: eventOf({ headRepository: 'someone/project' }),
            line: 'the pull request comes from a fork, and quorum post does not post on one',
          },
        ],
        [
          'the fork before the API URL',
          {
            name: '',
            event: eventOf({ headRepository: 'someone/project' }),
            env: { QUORUM_GITHUB_API_URL: 'http://example.com' },
            line: 'the pull request comes from a fork, and quorum post does not post on one',
          },
          {
            name: '',
            env: { QUORUM_GITHUB_API_URL: 'http://example.com' },
            line: `QUORUM_GITHUB_API_URL ${API_URL_WORDS}`,
          },
        ],
        [
          'the API URL before the deadline',
          {
            name: '',
            env: { QUORUM_GITHUB_API_URL: 'http://example.com', QUORUM_POST_TIMEOUT_MS: '1' },
            line: `QUORUM_GITHUB_API_URL ${API_URL_WORDS}`,
          },
          {
            name: '',
            env: { QUORUM_POST_TIMEOUT_MS: '1' },
            line: DEADLINE_WORDS,
          },
        ],
        [
          'the deadline before the result',
          {
            name: '',
            env: { QUORUM_POST_TIMEOUT_MS: '1' },
            argv: ['missing.json'],
            line: DEADLINE_WORDS,
          },
          {
            name: '',
            argv: ['missing.json'],
            line: 'the result file does not exist',
          },
        ],
        [
          'the result before its head',
          { name: '', result: 'not json', line: 'the result is not JSON' },
          {
            name: '',
            result: reviewOf({ kind: 'diff' }),
            line: 'the result names no commit, so it is no review of this pull request\'s head',
          },
        ],
        [
          'the head before the profile filter',
          {
            name: '',
            result: reviewOf({ kind: 'diff' }),
            argv: ['result.json', '--comment-profile', 'style'],
            line: 'the result names no commit, so it is no review of this pull request\'s head',
          },
          {
            name: '',
            argv: ['result.json', '--comment-profile', 'style'],
            line: '--comment-profile names style, which is no profile of the result',
          },
        ],
      ]
      for (const [, first, second] of ORDER) {
        await refuses(first)
        await refuses(second)
      }
    })
  })

  describe('posting', () => {
    it('posts a pass with no finding: one summary POST, the posted line, exit 0', async () => {
      const { run, github, state } = await setup()
      writeResult(PASS)
      const done = await run(['result.json'])
      expect(done).toEqual({ code: EXIT.ok, stdout: '', stderr: PASS_LINE })
      expect(requestsOf(github)).toEqual([...READS, SUMMARY_POST])
      expect(state.issueComments).toHaveLength(1)
      expect(state.issueComments[0]!.body.startsWith(SUMMARY_MARKER)).toBe(true)
      expect(state.reviews).toHaveLength(0)
    })

    it('posts on the pull request the event names', async () => {
      const { run, github } = await setup({
        event: eventOf({ number: 7 }),
        number: 7,
      })
      writeResult(PASS)
      expect((await run(['result.json'])).stderr).toBe(PASS_LINE)
      expect(requestsOf(github)).toEqual([
        'GET /repos/example/project/pulls/7',
        'GET /repos/example/project/issues/7/comments',
        'GET /repos/example/project/pulls/7/comments',
        'GET /repos/example/project/pulls/7/files',
        'POST /repos/example/project/issues/7/comments',
      ])
    })

    it('sends the token in the authorization header, and quorum\'s version as its user agent', async () => {
      const { run, github } = await setup()
      writeResult(PASS)
      await run(['result.json'])
      for (const request of github.requests) {
        expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`)
        expect(request.headers['user-agent']).toBe(`quorum/${VERSION}`)
      }
    })

    it('posts a finding as one review, and says where each went', async () => {
      const { run, github, state } = await setup()
      writeResult(FINDINGS)
      const done = await run(['result.json'])
      expect(done.code).toBe(EXIT.ok)
      expect(done.stdout).toBe('')
      expect(done.stderr).toBe(`posted on ${SHORT}: the summary posted, 1 line comment in a review, 0 already posted, 0 on its file, 1 in the summary alone\n`)
      expect(requestsOf(github)).toEqual([
        ...READS,
        'POST /repos/example/project/pulls/1/reviews',
        SUMMARY_POST,
      ])
      expect(state.reviewComments).toHaveLength(1)
      expect(state.reviewComments[0]).toMatchObject({ path: SQL.file, line: SQL.line })
    })

    it('posts a finding once: a second run finds its fingerprint and updates the summary in place', async () => {
      const { run, github, state } = await setup()
      writeResult(FINDINGS)
      await run(['result.json'])
      const before = github.requests.length
      const done = await run(['result.json'])
      expect(done.stderr).toBe(`posted on ${SHORT}: the summary updated, 0 line comments in a review, 1 already posted, 0 on its file, 1 in the summary alone\n`)
      expect(requestsOf(github).slice(before)).toEqual([...READS, `PATCH /repos/example/project/issues/comments/${state.issueComments[0]!.id}`])
      expect(state.reviewComments).toHaveLength(1)
      expect(state.issueComments).toHaveLength(1)
    })

    it('reads, and posts nothing, under --dry-run: it says what would be posted', async () => {
      const { run, github, state } = await setup()
      writeResult(FINDINGS)
      const done = await run(['result.json', '--dry-run'])
      expect(done).toEqual({
        code: EXIT.ok,
        stdout: '',
        stderr: `would post on ${SHORT}: the summary to post, 1 line comment in a review, 0 already posted, 0 on its file, 1 in the summary alone\n`,
      })
      expect(requestsOf(github)).toEqual(READS)
      expect(state.issueComments).toHaveLength(0)
      expect(state.reviews).toHaveLength(0)
    })

    it('posts no summary comment for --comments lines, and the line says so', async () => {
      const { run, github } = await setup()
      writeResult(FINDINGS)
      const done = await run(['result.json', '--comments', 'lines'])
      expect(done.stderr).toBe(`posted on ${SHORT}: 1 line comment in a review, 0 already posted, 0 on its file, 1 in the summary alone\n`)
      expect(requestsOf(github)).toEqual([
        'GET /repos/example/project/pulls/1',
        'GET /repos/example/project/pulls/1/comments',
        'GET /repos/example/project/pulls/1/files',
        'POST /repos/example/project/pulls/1/reviews',
      ])
    })

    it('posts no line comment for --comments summary', async () => {
      const { run, state } = await setup()
      writeResult(FINDINGS)
      const done = await run(['result.json', '--comments', 'summary'])
      expect(done.stderr).toBe(`posted on ${SHORT}: the summary posted, 0 line comments in a review, 0 already posted, 0 on its file, 2 in the summary alone\n`)
      expect(state.reviewComments).toHaveLength(0)
    })

    it('passes the profiles and the confidences it was given to the plan', async () => {
      const { run, github } = await setup()
      writeResult(FINDINGS)
      const says = async (...flags: string[]): Promise<string> => (await run(['result.json', '--dry-run', ...flags])).stderr
      const none = `would post on ${SHORT}: the summary to post, 0 line comments in a review, 0 already posted, 0 on its file, 2 in the summary alone\n`
      const one = `would post on ${SHORT}: the summary to post, 1 line comment in a review, 0 already posted, 0 on its file, 1 in the summary alone\n`
      expect(await says('--comment-confidence', 'medium', '--comment-confidence', 'low')).toBe(none)
      expect(await says('--comment-confidence', 'medium', '--comment-confidence', 'high')).toBe(one)
      expect(await says('--comment-profile', 'security')).toBe(one)
      expect(await says('--comment-profile', 'security', '--max-comments', '1')).toBe(one)
      expect(requestsOf(github).filter(request => !request.startsWith('GET'))).toEqual([])
    })

    it('caps the comments at 20 by default, and at the --max-comments it is given, 25 at most', async () => {
      const { run } = await setup()
      writeResult(PASS)
      const capOf = async (...flags: string[]): Promise<number | undefined> => {
        vi.mocked(post).mockClear()
        const done = await run(['result.json', '--dry-run', ...flags])
        expect(done.code).toBe(EXIT.ok)
        return vi.mocked(post).mock.calls[0]?.[0].maxComments
      }
      expect(await capOf()).toBe(20)
      expect(await capOf('--max-comments', '1')).toBe(1)
      expect(await capOf('--max-comments', '25')).toBe(25)
    })

    it('concludes as the review does with --allow-incomplete', async () => {
      const { run, state } = await setup()
      writeResult(LIFTABLE)
      const view = publicView(LIFTABLE)
      await run(['result.json'])
      const plain = state.issueComments[0]!.body
      await run(['result.json', '--allow-incomplete'])
      const lifted = state.issueComments[0]!.body
      expect(plain.startsWith(actionPayload(view, outcome(view)).summary)).toBe(true)
      expect(lifted.startsWith(actionPayload(view, outcome(view, { allowIncomplete: true })).summary)).toBe(true)
      expect(lifted).not.toBe(plain)
    })

    it('says how many other summary comments of the author it leaves as they are', async () => {
      const mine = (id: number): { id: number, user: { login: string }, body: string } => ({
        id,
        user: { login: LOGIN },
        body: `${SUMMARY_MARKER}\nan older summary`,
      })
      const { run, state } = await setup({
        state: {
          issueComments: [
            mine(7),
            mine(9),
            {
              id: 8,
              user: { login: 'someone-else' },
              body: `${SUMMARY_MARKER}\nnot the author's`,
            },
          ],
        },
      })
      writeResult(PASS)
      const done = await run(['result.json'])
      expect(done).toEqual({
        code: EXIT.ok,
        stdout: '',
        stderr: `posted on ${SHORT}: the summary updated, 0 line comments in a review, 0 already posted, 0 on its file, 0 in the summary alone\n1 other summary comment of ${LOGIN} left as they are\n`,
      })
      expect(state.issueComments.find(({ id }) => id === 7)!.body).not.toContain('older summary')
      expect(state.issueComments.find(({ id }) => id === 9)!.body).toContain('older summary')
    })

    it('reads --author as the login the summary was written by', async () => {
      const { run } = await setup({
        state: {
          issueComments: [
            {
              id: 4,
              user: { login: 'quorum-bot' },
              body: `${SUMMARY_MARKER}\nan older summary`,
            },
          ],
        },
      })
      writeResult(PASS)
      const done = await run([
        'result.json',
        '--author',
        'quorum-bot',
        '--dry-run',
      ])
      expect(done.stderr).toBe(`would post on ${SHORT}: the summary to update, 0 line comments in a review, 0 already posted, 0 on its file, 0 in the summary alone\n`)
    })

    it('says that the review wrote no result, posting no more than that summary, whatever --comments says', async () => {
      const { run, github, state } = await setup()
      const done = await run([
        '--no-result',
        '--comments',
        'lines',
        '--comment-profile',
        'any',
      ])
      expect(done).toEqual({ code: EXIT.ok, stdout: '', stderr: `posted on ${SHORT}: the summary says the review wrote no result\n` })
      expect(requestsOf(github)).toEqual([
        'GET /repos/example/project/pulls/1',
        'GET /repos/example/project/issues/1/comments',
        SUMMARY_POST,
      ])
      expect(state.issueComments[0]!.body).toContain(`No result for \`${SHORT}\``)
      const dry = await run(['--no-result', '--dry-run'])
      expect(dry.stderr).toBe(`would post on ${SHORT}: the summary that says the review wrote no result\n`)
    })

    it('posts nothing on a closed pull request, after one request: --no-result or a result', async () => {
      const { run, github } = await setup({
        state: {
          pull: { state: 'closed', head: HEAD },
        },
      })
      writeResult(FINDINGS)
      for (const argv of [
        ['--no-result'],
        ['result.json'],
      ]) {
        const before = github.requests.length
        expect(await run(argv)).toEqual({ code: EXIT.ok, stdout: '', stderr: 'the pull request is closed: nothing was posted\n' })
        expect(requestsOf(github).slice(before)).toEqual(['GET /repos/example/project/pulls/1'])
      }
    })

    it('posts nothing on a pull request that moved past the head, after one request', async () => {
      const { run, github } = await setup({
        state: {
          pull: { state: 'open', head: ELSEWHERE },
        },
      })
      writeResult(FINDINGS)
      for (const argv of [
        ['--no-result'],
        ['result.json'],
      ]) {
        const before = github.requests.length
        expect(await run(argv)).toEqual({ code: EXIT.ok, stdout: '', stderr: `the pull request has moved past ${SHORT}: nothing was posted\n` })
        expect(requestsOf(github).slice(before)).toEqual(['GET /repos/example/project/pulls/1'])
      }
    })

    it('reads the result from stdin for -', async () => {
      const { run, github } = await setup()
      const done = await run(['-', '--dry-run'], {
        stdin: inertJson(PASS),
      })
      expect(done).toEqual({
        code: EXIT.ok,
        stdout: '',
        stderr: `would post on ${SHORT}: the summary to post, 0 line comments in a review, 0 already posted, 0 on its file, 0 in the summary alone\n`,
      })
      expect(requestsOf(github)).toEqual(READS)
    })
  })

  describe('a token of another login than --author', () => {
    const ANOTHER = 'the token posts as another login than --author, so the next run cannot find what this one posted: set --author to the token\'s login\n'

    it('posts it all, says so in one fixed line that quotes no login, and exits 3', async () => {
      const { run, github, state } = await setup()
      writeResult(FINDINGS)
      const done = await run(['result.json', '--author', 'someone-else'])
      expect(done).toEqual({
        code: EXIT.runtime,
        stdout: '',
        stderr: `posted on ${SHORT}: the summary posted, 1 line comment in a review, 0 already posted, 0 on its file, 1 in the summary alone\n${ANOTHER}`,
      })
      expect(requestsOf(github)).toEqual([
        ...READS,
        'POST /repos/example/project/pulls/1/reviews',
        SUMMARY_POST,
      ])
      expect(state.reviewComments).toHaveLength(1)
      expect(done.stderr).not.toContain('someone-else')
      expect(done.stderr).not.toContain(LOGIN)
      expect(done.stderr).toMatch(ASCII_LINES)
      expect(done.stderr).not.toContain('`')
    })

    it('says it after the summary of a review that wrote no result too', async () => {
      const { run } = await setup()
      expect(await run(['--no-result', '--author', 'someone-else'])).toEqual({
        code: EXIT.runtime,
        stdout: '',
        stderr: `posted on ${SHORT}: the summary says the review wrote no result\n${ANOTHER}`,
      })
    })

    it('says it for a run of --comments lines, whose only write is the review', async () => {
      const { run } = await setup()
      writeResult(FINDINGS)
      const done = await run([
        'result.json',
        '--comments',
        'lines',
        '--author',
        'someone-else',
      ])
      expect(done.code).toBe(EXIT.runtime)
      expect(done.stderr.endsWith(ANOTHER)).toBe(true)
    })

    it('takes the login of the token in another case, and finds what it posted before', async () => {
      const { run, state } = await setup()
      writeResult(FINDINGS)
      expect((await run(['result.json', '--author', 'GitHub-Actions[bot]'])).code).toBe(EXIT.ok)
      expect(state.reviewComments).toHaveLength(1)
      const again = await run(['result.json', '--author', 'github-ACTIONS[bot]'])
      expect(again).toEqual({
        code: EXIT.ok,
        stdout: '',
        stderr: `posted on ${SHORT}: the summary updated, 0 line comments in a review, 1 already posted, 0 on its file, 1 in the summary alone\n`,
      })
      expect(state.reviewComments).toHaveLength(1)
      expect(state.issueComments).toHaveLength(1)
    })

    it('writes nothing in a dry run, so it checks nothing and exits 0', async () => {
      const { run, github } = await setup()
      writeResult(FINDINGS)
      expect(await run([
        'result.json',
        '--dry-run',
        '--author',
        'someone-else',
      ])).toEqual({
        code: EXIT.ok,
        stdout: '',
        stderr: `would post on ${SHORT}: the summary to post, 1 line comment in a review, 0 already posted, 0 on its file, 1 in the summary alone\n`,
      })
      expect(requestsOf(github)).toEqual(READS)
    })

    it('says nothing of it when GitHub stopped the post, which exits 3 by its own line', async () => {
      const { run, github } = await setup()
      github.failNext('issueComment', { status: 500 })
      writeResult(FINDINGS)
      const done = await run(['result.json', '--author', 'someone-else'])
      expect(done.code).toBe(EXIT.runtime)
      expect(done.stderr).not.toContain('another login')
    })
  })

  describe('the --output files', () => {
    it('writes the markdown and the SARIF of the result, from its public view, and posts', async () => {
      const { run } = await setup()
      writeResult(FINDINGS)
      const done = await run([
        'result.json',
        '-o',
        'markdown=summary.md',
        '--output',
        'sarif=quorum.sarif',
      ])
      expect(done.code).toBe(EXIT.ok)
      expect(readFile('summary.md')).toContain('quorum review')
      expect(JSON.parse(readFile('quorum.sarif'))).toMatchObject({ version: '2.1.0' })
      expect(done.stdout).toBe('')
    })

    it('writes the --output files before the first request, and keeps them when GitHub refuses', async () => {
      let before: boolean | undefined
      const { run, github } = await setup({
        onRequest: () => {
          before ??= existsSync(join(directory, 'summary.md')) && existsSync(join(directory, 'quorum.sarif'))
        },
      })
      github.failNext('pull', {
        status: 403,
        body: { message: 'Resource not accessible by integration' },
      })
      writeResult(FINDINGS)
      const done = await run([
        'result.json',
        '-o',
        'markdown=summary.md',
        '-o',
        'sarif=quorum.sarif',
      ])
      expect(done).toEqual({ code: EXIT.runtime, stdout: '', stderr: `${FORBIDDEN}\n` })
      expect(before).toBe(true)
      expect(readFile('summary.md')).toContain('quorum review')
      expect(JSON.parse(readFile('quorum.sarif'))).toMatchObject({ version: '2.1.0' })
      expect(requestsOf(github)).toEqual(['GET /repos/example/project/pulls/1'])
    })

    it('writes them under --dry-run too, and refuses a symbolic link before any request', async () => {
      const { run, github } = await setup()
      writeResult(PASS)
      expect((await run([
        'result.json',
        '--dry-run',
        '-o',
        'markdown=dry.md',
      ])).code).toBe(EXIT.ok)
      expect(existsSync(join(directory, 'dry.md'))).toBe(true)
      const before = github.requests.length
      const link = join(directory, 'link.md')
      symlinkSync(join(directory, 'dry.md'), link)
      expect(await run(['result.json', '-o', 'markdown=link.md'])).toEqual({
        code: EXIT.usage,
        stdout: '',
        stderr: 'Error: --output markdown: is a symbolic link\n',
      })
      expect(github.requests).toHaveLength(before)
    })

    // A process of root writes into a directory without write permission, so the file can be written and nothing is refused.
    it.skipIf(process.getuid?.() === 0)('exits 3 before any request when a file cannot be written', async () => {
      const { run, github } = await setup()
      writeResult(PASS)
      const closed = join(directory, 'closed')
      mkdirSync(closed)
      chmodSync(closed, 0o555)
      try {
        const done = await run(['result.json', '-o', 'markdown=closed/m.md'])
        expect(done).toEqual({ code: EXIT.runtime, stdout: '', stderr: 'Error: --output markdown: cannot be written (EACCES)\n' })
        expect(github.requests).toHaveLength(0)
      } finally {
        chmodSync(closed, 0o755)
      }
    })
  })

  describe('what GitHub does', () => {
    it('stops with exit 3 and the line of the step and the code, and names a post that was made', async () => {
      const { run, github, state } = await setup()
      github.failNext('issueComment', {
        status: 500,
        body: { message: REPLY },
      })
      writeResult(FINDINGS)
      const done = await run(['result.json'])
      expect(done).toEqual({
        code: EXIT.runtime,
        stdout: '',
        stderr: `quorum post stopped at the summary comment (http 500): GitHub failed: a re-run finishes the post\nposted on ${SHORT} before the stop: 1 line comment in a review, 0 on its file\nGitHub may have taken the summary comment all the same: a re-run finds it and posts nothing twice\n`,
      })
      expect(state.reviewComments).toHaveLength(1)
    })

    it('says too many pages to read, and exits 3', async () => {
      const { run, github, url } = await setup()
      const more = {
        status: 200,
        headers: { link: `<${url}/repos/example/project/issues/1/comments?per_page=100&page=2>; rel="next"` },
        body: [],
      }
      github.failNext('issueComments', ...Array.from<FakeReply>({ length: 50 }).fill(more))
      writeResult(PASS)
      const done = await run(['result.json'])
      expect(done).toEqual({ code: EXIT.runtime, stdout: '', stderr: 'too many issue comments to read (over 50 pages): nothing was posted\n' })
      expect(github.requests).toHaveLength(51)
    })

    it('says each wait as the client makes it: a rate limit, then a retry', async () => {
      const { run, github } = await setup()
      github.failNext('pull', {
        status: 429,
        headers: { 'retry-after': '2' },
        body: { message: REPLY },
      }, {
        status: 502,
        body: { message: REPLY },
      })
      writeResult(PASS)
      const done = await run(['result.json', '--dry-run'])
      expect(done.code).toBe(EXIT.ok)
      expect(done.stderr.split('\n').slice(0, 2)).toEqual([
        'GitHub\'s rate limit: waiting 2.0s, then try 2 of 5',
        'GitHub failed (http 502): trying again in 0.3s, try 2 of 4',
      ])
      expect(done.stderr).not.toContain(REPLY)
    })

    it('quotes no word of a reply and writes the token nowhere', async () => {
      const { run, github } = await setup()
      // A reply that holds a sentinel and echoes the token it was sent.
      const echoed = {
        message: `${REPLY} ${TOKEN}`,
        documentation_url: REPLY,
        errors: [REPLY],
      }
      github.failNext('pull', {
        status: 403,
        headers: { 'x-github-request-id': REPLY },
        body: echoed,
      })
      writeResult(FINDINGS)
      const done = await run([
        'result.json',
        '-o',
        'markdown=summary.md',
        '-o',
        'sarif=quorum.sarif',
      ])
      expect(done).toEqual({ code: EXIT.runtime, stdout: '', stderr: `${FORBIDDEN}\n` })
      for (const text of [
        done.stdout,
        done.stderr,
        readFile('summary.md'),
        readFile('quorum.sarif'),
      ]) {
        expect(text).not.toContain(TOKEN)
        expect(text).not.toContain(REPLY)
      }
      expect(done.stderr).toMatch(ASCII_LINES)
      expect(done.stderr).not.toContain('`')
    })

    it('keeps every line of a post it makes ASCII with no backtick', async () => {
      const { run } = await setup({
        state: {
          issueComments: [
            {
              id: 4,
              user: { login: LOGIN },
              body: `${SUMMARY_MARKER}\n${REPLY}`,
            },
            {
              id: 5,
              user: { login: LOGIN },
              body: `${SUMMARY_MARKER}\n${REPLY}`,
            },
          ],
        },
      })
      writeResult(FINDINGS)
      const done = await run(['result.json'])
      expect(done.stderr).toMatch(ASCII_LINES)
      expect(done.stderr).not.toContain('`')
      expect(done.stderr).not.toContain(REPLY)
    })

    it('maps a stop that is no PostStopped and no failure of GitHub\'s to its own line', async () => {
      const { run } = await setup()
      writeResult(PASS)
      vi.mocked(post).mockRejectedValueOnce(new GitHubFailure('files read', 'network'))
      expect(await run(['result.json'])).toEqual({
        code: EXIT.runtime,
        stdout: '',
        stderr: 'quorum post stopped at the files read (network): the connection to GitHub failed: a re-run finishes the post\n',
      })
      vi.mocked(post).mockRejectedValueOnce(new Error('a bug'))
      expect(await run(['result.json'])).toEqual({ code: EXIT.runtime, stdout: '', stderr: 'Error: a bug\n' })
    })

    it('exits 130 with interrupted when its signal aborts mid-request', async () => {
      const { run, github } = await setup()
      let release = (): void => {}
      github.failNext('pull', new Promise<FakeReply>((resolve) => {
        release = () => resolve({ status: 200, body: {} })
      }))
      writeResult(PASS)
      const abort = new AbortController()
      const running = run(['result.json'], { signal: abort.signal })
      await github.arrived(1)
      abort.abort()
      const done = await running
      release()
      expect(done).toEqual({ code: EXIT.interrupted, stdout: '', stderr: 'interrupted\n' })
      expect(github.requests).toHaveLength(1)
    })

    it('exits 130 for a signal already aborted, with no request', async () => {
      const { run, github } = await setup()
      writeResult(PASS)
      const abort = new AbortController()
      abort.abort()
      expect(await run(['result.json'], { signal: abort.signal })).toEqual({ code: EXIT.interrupted, stdout: '', stderr: 'interrupted\n' })
      expect(github.requests).toHaveLength(0)
    })
  })
})
