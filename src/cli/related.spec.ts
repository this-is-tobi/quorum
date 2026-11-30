import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FindingDetails } from '../core/types.ts'
import { stubModels } from '../testing/bench.ts'
import type { StubbedModel } from '../testing/bench.ts'
import { harness } from '../testing/cli.ts'
import { buildRepository } from '../testing/repository.ts'
import type { BuiltRepository } from '../testing/repository.ts'
import { EXIT, runCli } from './main.ts'

const lines = (...rows: readonly string[]): string => `${rows.join('\n')}\n`

const PATHS_FILE = lines(
  'import { resolve, sep } from \'node:path\'',
  '',
  'export function safeJoin(base: string, name: string): string {',
  '  const full = resolve(base, name)',
  '  if (!full.startsWith(base + sep)) throw new Error(\'outside\')',
  '  return full',
  '}',
)
const LEGACY_FILE = lines('export function legacyPath(name: string): string {', '  return name', '}')
const ROUTES_FILE = lines(
  'import * as files from \'./files.ts\'',
  '',
  'export function register(app: App): void {',
  '  app.get(\'/files\', request => files.serveUpload(\'/srv/uploads\', request.name))',
  '}',
)
const FILES_BASE = lines(
  'import { readFile } from \'node:fs/promises\'',
  'import { safeJoin } from \'../lib/paths.ts\'',
  '',
  'export async function serveUpload(uploads: string, name: string): Promise<Buffer> {',
  '  return Buffer.alloc(0)',
  '}',
)
const CITED = '  const data = await readFile(safeJoin(uploads, name))'
const FILES_HEAD = FILES_BASE.replace('  return Buffer.alloc(0)', `${CITED}\n  return data`)
const EXTRA_FILE = lines('export function extra(): number {', '  return 1', '}')

/** The finding every review reports: the row the change adds to `serveUpload`, at line 5 of its file. */
const FINDING: FindingDetails = {
  file: 'src/api/files.ts',
  line: 5,
  category: 'CWE-22',
  quote: CITED.trim(),
  summary: 'the name reaches readFile',
}
const MODEL = {
  QUORUM_RESEARCH_MODEL: 'm',
  QUORUM_RESEARCH_BASE_URL: 'http://localhost:11434/v1',
  QUORUM_RESEARCH_CONTEXT_TOKENS: '131072',
}
const CONFIG = 'providers:\n  local: {protocol: openai-compatible, baseUrl: "http://localhost:11434/v1", model: m, contextTokens: 131072}\n'
const START = 'related code: on for security\'s reachability and defenses, read at'
const OFF_DIFF = 'warning: related code: off for this review, since a diff names no commit to read it at'
const EXCERPTS = 'untrusted-related-code-'
/** The question of each lens under test, which a vote's system message holds. */
const QUESTIONS: Readonly<Record<string, string>> = {
  reachability: 'Is this sink actually reachable',
  impact: 'If reached, is the impact real',
  defenses: 'Do existing checks elsewhere already neutralize this?',
  real: 'Does the quoted code, as written, misbehave',
}

let built: BuiltRepository
/** The commits, oldest first: the merge base the range reviews read at, the one the change lands in, the one that adds a file, and the one that deletes another. */
let first = ''
let second = ''
let third = ''
let fourth = ''
/** A partial clone of the repository, checked out at the last commit. */
let partial = ''

const git = (...args: string[]): string => built.git(built.top, ...args)
function write(name: string, text: string): string {
  const path = join(built.root, name)
  writeFileSync(path, text)
  return path
}

beforeAll(() => {
  built = buildRepository([
    {
      'src/lib/paths.ts': PATHS_FILE,
      'src/lib/legacy.ts': LEGACY_FILE,
      'src/api/routes.ts': ROUTES_FILE,
      'src/api/files.ts': FILES_BASE,
    },
    { 'src/api/files.ts': FILES_HEAD },
    { 'src/api/extra.ts': EXTRA_FILE },
    { 'src/lib/legacy.ts': null },
  ])
  ;[first, second, third, fourth] = built.commits
  git('config', 'uploadpack.allowFilter', 'true')
  git('config', 'uploadpack.allowAnySHA1InWant', 'true')
  // The clone's checkout, the last commit, holds no blob of the file the last commit deleted: it was never fetched, and nothing fetches it later.
  partial = join(built.root, 'partial')
  built.git(built.root, 'clone', '-q', '--filter=blob:none', pathToFileURL(built.top).href, partial)
}, 120_000)

// Every adapter retries by default, and the system clock reads this at each wait: pinned, no backoff takes time.
beforeEach(() => {
  vi.spyOn(Math, 'random').mockReturnValue(0)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
afterAll(() => {
  rmSync(built.root, { recursive: true, force: true })
})

/** A request the fake models received: whether it is a vote, the lens it asks, and its whole body. */
interface Sent {
  readonly vote: boolean
  readonly lens: string | undefined
  readonly body: string
}

/** Run quorum with `argv` in the repository, the models of `models` behind `fetch`. */
async function review(argv: string[], options: { readonly cwd?: string, readonly models?: Readonly<Record<string, StubbedModel>> } = {}) {
  const fetchMock = stubModels(options.models ?? {
    m: {
      findings: [FINDING],
    },
  })
  const run = harness({
    argv,
    cwd: options.cwd ?? built.top,
    env: {
      ...built.env,
      ...MODEL,
    },
  })
  const code = await runCli(run.io)
  const sent: Sent[] = (fetchMock.mock.calls as Array<[unknown, { body: string }]>).map(([, init]) => ({
    vote: init.body.includes('<untrusted-claim-'),
    lens: Object.entries(QUESTIONS).find(([, question]) => init.body.includes(question))?.[0],
    body: init.body,
  }))
  return {
    code,
    stdout: run.stdout(),
    stderr: run.stderr(),
    sent,
  }
}

/** The requests of `sent` that carry a block of related code. */
const withBlock = (sent: readonly Sent[]): Sent[] => sent.filter(({ body }) => body.includes(EXCERPTS))

/** A request's body as its digest sees it: each fence's random nonce left out, as `requestDigest` does. */
const unnonced = (sent: readonly Sent[]): string[] => sent.map(({ body }) => body.replaceAll(/untrusted-([a-z-]+)-[0-9a-f]{8}\b/g, 'untrusted-$1-N')).toSorted()

describe('quorum with related code', () => {
  it('reviews a range with --related-code, the votes of the lenses that ask given related code', async () => {
    const { code, stdout, stderr, sent } = await review([
      '--range',
      `${first}...${second}`,
      '--related-code',
      '-f',
      'json',
    ])

    expect(code).toBe(EXIT.finding)
    const start = `${START} ${first.slice(0, 7)}, the merge base`
    expect(stderr).toContain(`\n${start}\n`)
    // Before any call: the first line of a call is the research part's.
    expect(stderr.indexOf(start)).toBeLessThan(stderr.indexOf('part 1 of 1: answered'))
    const votes = sent.filter(({ vote }) => vote)
    expect(votes.map(({ lens }) => lens).toSorted()).toEqual(['defenses', 'impact', 'reachability'])
    expect(withBlock(sent).map(({ lens }) => lens).toSorted()).toEqual(['defenses', 'reachability'])
    const result = JSON.parse(stdout)
    expect(result.meta.relatedCode).toMatchObject({
      status: 'on',
      commit: first,
      findings: 1,
      given: 1,
    })
    expect(result.kept[0].relatedCode.excerpts.map(({ file, kind, name }: { file: string, kind: string, name: string }) => [file, kind, name])).toEqual([
      ['src/lib/paths.ts', 'definition', 'safeJoin'],
      ['src/api/routes.ts', 'caller', 'serveUpload'],
    ])
    // The block holds the excerpts' header and rows as the review read them at the merge base.
    for (const { body } of withBlock(sent)) expect(body).toContain('src/lib/paths.ts:3-7, the definition of safeJoin')
  })

  it('turns a config\'s relatedCode off with --no-related-code', async () => {
    const config = write('on.yaml', `${CONFIG}relatedCode: true\n`)
    const range = [
      '--range',
      `${first}...${second}`,
      '-c',
      config,
      '-f',
      'json',
    ]

    const configured = await review(range)
    expect(JSON.parse(configured.stdout).meta.relatedCode.status).toBe('on')
    expect(withBlock(configured.sent)).toHaveLength(2)

    const off = await review([...range, '--no-related-code'])
    expect(off.code).toBe(EXIT.finding)
    expect(withBlock(off.sent)).toEqual([])
    expect(off.stdout).not.toContain('relatedCode')
    expect(off.stderr).not.toContain('related code')
    // Every request is the one the config would send with the switch off.
    expect(off.sent.some(({ vote }) => vote)).toBe(true)
  })

  it('refuses --related-code with --no-related-code, with the usage', async () => {
    const { code, stdout, stderr, sent } = await review([
      '--range',
      `${first}...${second}`,
      '--related-code',
      '--no-related-code',
    ])

    expect(code).toBe(EXIT.usage)
    expect(stdout).toBe('')
    expect(stderr).toMatch(/^Error: --related-code: cannot be given with --no-related-code\nUsage: quorum \[options\] \[diff-file\]\n/)
    expect(stderr).toContain('      --related-code       Give the votes of the lenses that ask the repository\'s code a finding\'s line names, read at a commit quorum resolves\n      --no-related-code    Turn related code off for this review, over the config\'s relatedCode\n')
    expect(sent).toEqual([])
  })

  it('reviews a diff file with related code on as before, and warns that a diff names no commit', async () => {
    const diff = write('change.diff', `${git('diff', '--no-renames', '--no-color', first, second)}\n`)

    const flagged = await review([diff, '--related-code', '-f', 'json'])
    expect(flagged.code).toBe(EXIT.finding)
    expect(flagged.stderr).toContain(`\n${OFF_DIFF}\n`)
    expect(flagged.stderr).not.toContain(START)
    expect(JSON.parse(flagged.stdout).meta.relatedCode).toEqual({ status: 'off', reason: 'diff' })

    const plain = await review([diff, '-f', 'json'])
    expect(plain.stderr).not.toContain('related code')
    expect(JSON.parse(plain.stdout).meta).not.toHaveProperty('relatedCode')
    // The votes are the ones the review sends with no flag: each request, nonces aside.
    expect(withBlock(flagged.sent)).toEqual([])
    expect(unnonced(flagged.sent)).toEqual(unnonced(plain.sent))
  })

  it('writes what a person reads of related code in the report and on stderr, from the result and the events', async () => {
    const range = ['--range', `${first}...${second}`, '--related-code']
    const merge = first.slice(0, 7)
    const plain = await review([
      ...range,
      '-f',
      'text',
      '--progress',
      'plain',
    ])
    expect(plain.code).toBe(EXIT.finding)
    // The report: the finding's line after its claim and before its evidence, and the totals after the profiles.
    expect(plain.stdout).toContain([
      '  the name reaches readFile',
      '  related code: src/lib/paths.ts:3-7, the definition of safeJoin;',
      '  src/api/routes.ts:1-5, a caller of serveUpload',
      '      4   export async function serveUpload(uploads: string, name: string): Promise<Buffer> {',
    ].join('\n'))
    expect(plain.stdout).toContain(`\n  research: 1 part(s), 1 finding(s) listed, 1 to the panel\nrelated code at ${merge}, the merge base: 1 of 1 finding given some; 2 excerpts,\n`)
    // The log: the start line before any call, and the summary's line with the others.
    expect(plain.stderr).toContain(`\n${START} ${merge}, the merge base\n`)
    expect(plain.stderr).toContain('\nrelated code: 1 of 1 finding, 2 excerpts\nresult: text on stdout\n')
    // The same of the Markdown summary.
    const markdown = await review([...range, '-f', 'markdown'])
    expect(markdown.stdout).toContain(' · kept by 3 of 3 lenses · related code: `src/lib/paths.ts:3-7`, `src/api/routes.ts:1-5`\n')
    expect(markdown.stdout).toContain(`\n#### Related code\n\n- read at \`${merge}\`, the merge base: 1 of 1 finding given some; 2 excerpts, `)
    // A tool reads the event of each finding.
    const events = (await review([
      ...range,
      '-f',
      'json',
      '--progress',
      'json',
    ])).stderr.split('\n').filter(line => line !== '').map(line => JSON.parse(line) as { type: string, excerpts?: number, failed?: boolean })
    expect(events.filter(({ type }) => type === 'related-code')).toEqual([
      expect.objectContaining({ excerpts: 2 }),
    ])
  })

  it('writes the warnings of related code in the quiet mode, and no other line of it', async () => {
    const range = ['--range', `${first}...${second}`]
    // A range with related code on has nothing to warn of: the quiet mode writes none of the start line.
    const reading = await review([
      ...range,
      '--related-code',
      '-f',
      'json',
      '--progress',
      'none',
    ])
    expect(reading.code).toBe(EXIT.finding)
    expect(reading.stderr).toBe('')
    // A diff names no commit: the review runs as it would with it off, and says so, also under --progress none.
    const diff = write('quiet.diff', `${git('diff', '--no-renames', '--no-color', first, second)}\n`)
    const quiet = await review([
      diff,
      '--related-code',
      '-f',
      'json',
      '--progress',
      'none',
    ])
    expect(quiet.code).toBe(EXIT.finding)
    expect(quiet.stderr).toBe(`${OFF_DIFF}\n`)
    expect(JSON.parse(quiet.stdout).meta.relatedCode).toEqual({ status: 'off', reason: 'diff' })
    // With the switch off the quiet mode says nothing of it.
    expect((await review([
      diff,
      '-f',
      'json',
      '--progress',
      'none',
    ])).stderr).toBe('')
    // The warning of a profile that has no lens that asks is the CLI's own line, which the quiet mode writes as it writes every warning.
    const advice = await review([
      ...range,
      '--profile',
      'best-practices',
      '--related-code',
      '-f',
      'text',
      '--progress',
      'none',
    ], {
      models: {
        m: {
          findings: [
            { ...FINDING, category: 'tests', rule: 'tests-for-new-code' },
          ],
        },
      },
    })
    expect(advice.stderr).toBe('warning: relatedCode: is on, and no lens of the quorum\'s profiles asks for related code: set relatedCode on a lens\n')
    // Its finding has no related code line of its own, and the report's totals count no finding of a profile that asks for none.
    expect(advice.stdout).not.toContain('  related code:')
    expect(advice.stdout).toContain(`\nrelated code at ${first.slice(0, 7)}, the merge base: 0 of 0 findings given some; 0 excerpts,\n  0 bytes\n`)
  })

  it('refuses, exit 2 before the banner, a reader that cannot read its commit', async () => {
    const { code, stdout, stderr, sent } = await review([
      '--range',
      `${second}...${third}`,
      '--related-code',
      '-f',
      'json',
    ], { cwd: partial })

    // The range adds a file the clone holds, so its diff reads whole; the merge base lists a file the clone never fetched, which quorum fetches no more than it fetches anything.
    expect(code).toBe(EXIT.usage)
    expect(stdout).toBe('')
    expect(stderr).toMatch(new RegExp(`^Error: --range: related code cannot read the commit ${second.slice(0, 7)} it is read at \\([^\\n]*\\): review with --no-related-code\\n$`))
    expect(stderr).not.toContain('Research (')
    expect(stderr).not.toContain('Panel will use')
    expect(sent).toEqual([])
  })

  it('derives a path review\'s cap with related code counted', async () => {
    const config = write('cap.yaml', `${CONFIG}relatedCode: true\nfindingsCap: 400\n`)
    const path = [
      '--path',
      'src',
      '-c',
      config,
      '--progress',
      'json',
      '-f',
      'json',
    ]
    const lineOf = (stderr: string, level: string, start: string): string | undefined => stderr.split('\n').filter(line => line !== '').map(line => JSON.parse(line) as { type: string, level?: string, text?: string }).find(({ type, level: at, text }) => type === 'cli:line' && at === level && text?.startsWith(start))?.text
    const capOf = (stderr: string): number => Number(/the token cap (\d+)/.exec(lineOf(stderr, 'estimate', 'bounds: the token cap') ?? '')?.[1])

    const counted = await review(path, {
      models: { m: {} },
    })
    const without = await review([...path, '--no-related-code'], {
      models: { m: {} },
    })

    expect(counted.code).toBe(EXIT.ok)
    expect(without.code).toBe(EXIT.ok)
    expect(capOf(counted.stderr)).toBeGreaterThan(capOf(without.stderr))
    // The reader is opened at the commit the path review names, before any call.
    const started = counted.stderr.split('\n').filter(line => line !== '').map(line => JSON.parse(line) as { type: string, relatedCode?: unknown }).find(({ type }) => type === 'run:start')
    expect(started?.relatedCode).toEqual({
      status: 'on',
      commit: fourth,
      basis: 'commit',
      lenses: {
        security: ['reachability', 'defenses'],
      },
    })
  })

  it('reads the staged changes at HEAD', async () => {
    writeFileSync(join(built.top, 'src/api/files.ts'), FILES_HEAD.replace('  return data', '  return Buffer.from(data)'))
    git('add', 'src/api/files.ts')
    try {
      const { code, stdout, stderr, sent } = await review([
        '--staged',
        '--related-code',
        '-f',
        'json',
      ], {
        models: {
          m: {
            findings: [
              { ...FINDING, line: 6, quote: 'return Buffer.from(data)' },
            ],
          },
        },
      })

      expect(code).toBe(EXIT.finding)
      expect(stderr).toContain(`\n${START} ${fourth.slice(0, 7)}, HEAD\n`)
      expect(JSON.parse(stdout).meta.relatedCode).toMatchObject({ status: 'on', commit: fourth })
      expect(withBlock(sent)).toHaveLength(2)
    } finally {
      git('reset', '-q', '--hard', 'HEAD')
    }
  })

  it('prints the switch with --print-config --related-code', async () => {
    const run = harness({
      argv: ['--print-config', '--related-code'],
      cwd: built.top,
      env: {
        ...built.env,
        ...MODEL,
      },
    })

    expect(await runCli(run.io)).toBe(EXIT.ok)
    expect(run.stdout()).toContain('\nstrict: false\nrelatedCode: true\n')
    expect(run.stdout()).toMatch(/\n {4}relatedCode:\n {6}lenses:\n {8}- reachability\n {8}- defenses\n/)

    const off = harness({
      argv: ['--print-config'],
      cwd: built.top,
      env: {
        ...built.env,
        ...MODEL,
      },
    })
    expect(await runCli(off.io)).toBe(EXIT.ok)
    expect(off.stdout()).not.toContain('relatedCode')
  })

  it('gives the votes of code-review\'s real lens related code, and no other lens', async () => {
    const { code, stderr, sent } = await review([
      '--range',
      `${first}...${second}`,
      '--profile',
      'code-review',
      '--related-code',
      '-f',
      'json',
    ], {
      models: {
        m: {
          findings: [
            { ...FINDING, category: 'bug' },
          ],
        },
      },
    })

    expect(code).toBe(EXIT.ok)
    expect(stderr).toContain(`\nrelated code: on for code-review's real, read at ${first.slice(0, 7)}, the merge base\n`)
    const votes = sent.filter(({ vote }) => vote)
    expect(votes.length).toBeGreaterThan(1)
    expect(withBlock(sent).map(({ lens }) => lens)).toEqual(['real'])
  })

  it('gives best-practices\' votes none, and warns once that no lens asks', async () => {
    const { code, stdout, stderr, sent } = await review([
      '--range',
      `${first}...${second}`,
      '--profile',
      'best-practices',
      '--related-code',
      '-f',
      'json',
    ], {
      models: {
        m: {
          findings: [
            { ...FINDING, category: 'tests', rule: 'tests-for-new-code' },
          ],
        },
      },
    })

    expect(code).toBe(EXIT.ok)
    const warning = 'warning: relatedCode: is on, and no lens of the quorum\'s profiles asks for related code: set relatedCode on a lens\n'
    expect(stderr.split(warning)).toHaveLength(2)
    expect(stderr).toContain(`\nrelated code: on, read at ${first.slice(0, 7)}, the merge base, and no lens of the profiles that run asks for it\n`)
    expect(sent.some(({ vote }) => vote)).toBe(true)
    expect(withBlock(sent)).toEqual([])
    expect(JSON.parse(stdout).meta.relatedCode).toMatchObject({ status: 'on', given: 0, excerpts: 0 })
  })
})
