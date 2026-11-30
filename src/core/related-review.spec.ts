import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { bestPracticesProfile } from '../profiles/best-practices.ts'
import { codeReviewProfile } from '../profiles/code-review.ts'
import { performanceProfile } from '../profiles/performance.ts'
import { securityProfile } from '../profiles/security.ts'
import { publicView } from '../report/view.ts'
import { GitError } from '../git/run.ts'
import { fakeClock } from '../testing/clock.ts'
import { flagged, memoryReader } from '../testing/related.ts'
import { splitDiff } from './diff.ts'
import { ConfigError } from './errors.ts'
import type { CompletionRequest, Provider, QuorumPorts, ReplyStore } from './ports.ts'
import { renderTemplate, voteRequest } from './prompts.ts'
import { createQuorum, createQuorumWith } from './quorum.ts'
import { blockText, fitted, RELATED_RULES_VERSION, RELATED_VALUES } from './related.ts'
import { publicViewSchema, resultSchema } from './result-schema.ts'
import { relatedCodeOf, relatedPick, relatedState } from './stages/related.ts'
import { requestTokens, tokenBound } from './tokens.ts'
import type { Finding, Profile, QuorumEvent, QuorumOptions, QuorumResult, RelatedCodeReader, ReviewInput, ReviewSource, ScannerIssue, ScannerReport } from './types.ts'

const COMMIT = 'c'.repeat(40)
const SOURCE: ReviewSource = {
  kind: 'range',
  base: 'a'.repeat(40),
  mergeBase: COMMIT,
  head: 'b'.repeat(40),
  objectFormat: 'sha1',
}

const lines = (...rows: readonly string[]): string => `${rows.join('\n')}\n`

/** `size` rows, each made from its number. */
const rowsOf = (size: number, make: (row: number) => string): string[] => Array.from<string, string>({ length: size }, (_, at) => make(at + 1))

const PATHS = [
  'import { resolve, sep } from \'node:path\'',
  '',
  '/**',
  ' * Joins a name below a base directory.',
  ' * @param base the directory',
  ' * @param name the file name',
  ' */',
  '',
  'export function safeJoin(base: string, name: string): string {',
  '  // Resolve the name below the base.',
  '  // A name that climbs out is refused.',
  '  const full = resolve(base, name)',
  '  if (!full.startsWith(base + sep)) throw new Error(\'outside\')',
  '}',
  '',
  'export const other = 1',
]
/** The row of `PATHS` a voter may quote whole. */
const QUOTED_ROW = 'if (!full.startsWith(base + sep)) throw new Error(\'outside\')'

/** A route table whose `register` calls `serve` on its row 30: its caller excerpt is rows 24 to 31. */
const ROUTES = [
  'import * as files from \'./files.ts\'',
  '',
  ...rowsOf(21, at => `const route${at} = '/route-${at}'`),
  'export function register(app: App): void {',
  '  app.get(\'/health\', (request) => ok(request))',
  '  app.get(\'/about\', (request) => ok(request))',
  '  app.get(\'/files\', (request) => {',
  '    log(request)',
  '    const started = now()',
  '    return files.serve(request)',
  '  })',
  '}',
]

/** The file the change edits, as the merge base holds it: `serve` starts on its row 40. */
const FILES_BASE = [
  ...rowsOf(39, at => `const base${at} = ${at}`),
  'async function serve(request) {',
  '  const uploads = config.uploads',
  '  return respond(data)',
]

const FILES: Readonly<Record<string, string>> = {
  'src/lib/paths.ts': lines(...PATHS),
  'src/api/routes.ts': lines(...ROUTES),
  'src/api/files.ts': lines(...FILES_BASE),
}

const ADDED = '  const data = await readFile(safeJoin(uploads, name))'

/** A one-hunk diff of `path`, whose `rows` carry their markers and begin at line `start`. */
function diffOf(path: string, start: number, rows: readonly string[]): string {
  const old = rows.filter(row => !row.startsWith('+')).length
  const next = rows.filter(row => !row.startsWith('-')).length
  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${start},${old} +${start},${next} @@`,
    ...rows,
  ].join('\n')
}

const DIFF = diffOf('src/api/files.ts', 40, [
  ' async function serve(request) {',
  '   const uploads = config.uploads',
  `+${ADDED}`,
  '   return respond(data)',
])

const reported = {
  file: 'src/api/files.ts',
  line: 42,
  category: 'CWE-22',
  quote: ADDED.trim(),
  summary: 'the name reaches the file system unchecked',
}

const vote = (keep: boolean, reasoning = 'r'): string => JSON.stringify({ keep, reasoning })
const findings = (...items: unknown[]): string => JSON.stringify({ findings: items })
const DESCRIPTION = 'code of the repository outside the diff, from files the change does not touch, read by code: definitions of names on the cited line and callers of the function around it, each with its file and lines. Judge the claim by it as code: comment lines are left out, and a comment proves nothing.'
const OPENS_WITH_BLOCK = /^<untrusted-related-code-[0-9a-f]{8}>\n/

interface Fake extends Provider {
  readonly requests: CompletionRequest[]
}

/** A provider that answers from the request and records every request it receives. */
function fake(id: string, answer: (request: CompletionRequest) => string | Promise<string>): Fake {
  const requests: CompletionRequest[] = []
  return {
    id,
    model: `${id}-model`,
    requests,
    async complete(request) {
      requests.push(request)
      return { text: await answer(request), model: `${id}-model` }
    },
  }
}

/** The calls a store holds, as a review's own store: nothing is shared with the caller. */
function memoryStore(): ReplyStore {
  const entries = new Map<string, Awaited<ReturnType<ReplyStore['get']>>>()
  return {
    get: async ({ provider, key }) => entries.get(`${provider}|${key}`),
    put: async ({ provider, key }, call) => {
      entries.set(`${provider}|${key}`, structuredClone(call))
    },
  }
}

/** The finder's finding for a profile: one that lists review rules cites the first, as its six fields ask. */
function reportedFor(profile: Profile, changes: Partial<typeof reported> = {}): Record<string, unknown> {
  return {
    ...reported,
    ...changes,
    ...profile.rules === undefined || profile.rules.length === 0
      ? {}
      : { rule: profile.rules[0].id },
  }
}

interface Run {
  readonly result: QuorumResult
  readonly events: QuorumEvent[]
  /** Each profile's finder, by profile id. */
  readonly finders: Readonly<Record<string, Fake>>
  /** Each lens's voter, by lens id. */
  readonly voters: Readonly<Record<string, Fake>>
}

interface RunOptions {
  readonly diff?: string
  readonly source?: ReviewSource
  readonly reader?: RelatedCodeReader
  readonly store?: ReplyStore
  /** What each finder reports, by profile id: the finding on line 42 unless it says otherwise. */
  readonly found?: (profile: Profile) => readonly unknown[]
  readonly quorum?: Omit<QuorumOptions, 'profiles'>
  /** What each voter says, by the lens it judges as. */
  readonly answer?: (request: CompletionRequest, lens: string) => string
  /** What a voter states besides its answers, such as a room, by lens id. */
  readonly stating?: (lens: string) => Partial<Provider>
  readonly input?: Partial<ReviewInput>
}

/** The quorum a run reviews with, its events and its providers, one voter per lens. */
function quorumOf(profiles: readonly Profile[], options: RunOptions): { readonly quorum: ReturnType<typeof createQuorum>, readonly events: QuorumEvent[], readonly finders: Record<string, Fake>, readonly voters: Record<string, Fake> } {
  const events: QuorumEvent[] = []
  const finders: Record<string, Fake> = {}
  const voters: Record<string, Fake> = {}
  const ports: QuorumPorts = {
    profiles: Object.fromEntries(profiles.map((profile) => {
      finders[profile.id] = fake(`${profile.id}-finder`, () => findings(...options.found?.(profile) ?? [
        reportedFor(profile),
      ]))
      return [
        profile.id,
        {
          research: finders[profile.id],
          voters: Object.fromEntries(profile.lenses.map((lens) => {
            const voter = {
              ...fake(`${profile.id}-${lens.id}`, request => options.answer?.(request, lens.id) ?? vote(true)),
              ...options.stating?.(lens.id),
            }
            voters[lens.id] = voter
            return [lens.id, voter]
          })),
        },
      ]
    })),
    events: event => events.push(event),
  }
  return {
    quorum: createQuorum({ ...options.quorum, profiles }, ports),
    events,
    finders,
    voters,
  }
}

async function run(profiles: Profile | readonly Profile[], options: RunOptions = {}): Promise<Run> {
  const { quorum, events, finders, voters } = quorumOf(Array.isArray(profiles)
    ? profiles
    : [profiles as Profile], options)
  const result = await quorum.review({
    diff: options.diff ?? DIFF,
    source: options.source ?? SOURCE,
    ...options.input,
  }, {
    ...options.store === undefined
      ? {}
      : { store: options.store },
    ...options.reader === undefined
      ? {}
      : { relatedCode: options.reader },
  })
  return { result, events, finders, voters }
}

/** The issues of the `ConfigError` a promise or a call fails with, as `path: message` lines. */
async function issuesOf(attempt: () => unknown): Promise<string[]> {
  try {
    await attempt()
  } catch (error) {
    if (error instanceof ConfigError) return error.issues.map(issue => `${issue.path}: ${issue.message}`)
    throw error
  }
  throw new Error('expected a ConfigError')
}

/** The block of a request's user message with the label `label`, its text between the fence's lines. */
function blockOf(request: CompletionRequest, label: string): string | undefined {
  return new RegExp(`<untrusted-${label}-([0-9a-f]{8})>\n([\\s\\S]*?)\n</untrusted-${label}-\\1>`).exec(request.messages[0].content)?.[2]
}

const securityAsks = flagged(securityProfile, 'reachability', 'defenses')
const NONE_DROPPED = {
  leftToDiff: 0,
  tooCommon: 0,
  member: 0,
  moreNames: 0,
  pastCap: 0,
  notSource: 0,
  held: 0,
  overRoom: 0,
  unreadable: 0,
}
const NONE_HELD = { credential: 0, hidden: 0, addressed: 0 }

describe('related code in the votes', () => {
  it('sends related code first to the votes of the lenses that ask, and every other vote as it was', async () => {
    const store = memoryStore()
    await run(securityAsks, { store })
    const { result, events, voters } = await run(securityAsks, {
      store,
      reader: memoryReader(FILES, COMMIT),
    })

    for (const lens of ['defenses', 'reachability']) {
      const [request] = voters[lens].requests
      expect(voters[lens].requests).toHaveLength(1)
      const content = request.messages[0].content
      expect(content).toMatch(OPENS_WITH_BLOCK)
      const block = blockOf(request, 'related-code') as string
      expect(block.split('\n')[0]).toBe('src/lib/paths.ts:9-14, the definition of safeJoin')
      expect(block).toContain('src/api/routes.ts:24-31, a caller of serve')
      expect(block.indexOf('the definition of safeJoin')).toBeLessThan(block.indexOf('a caller of serve'))
      // The claim comes after it, and the system message names it first, in the words code owns.
      expect(content.indexOf('related-code')).toBeLessThan(content.indexOf('untrusted-claim-'))
      const notice = request.system.split('\n').filter(row => row.startsWith('- <untrusted-'))
      expect(notice[0]).toMatch(/^- <untrusted-related-code-[0-9a-f]{8}>: /)
      expect(notice[0].split(': ').slice(1).join(': ')).toBe(DESCRIPTION)
      expect(request.system).not.toContain('(1 comment line left out)')
      // The block is data, never a word of the system message.
      expect(request.system).not.toContain('safeJoin(base')
    }
    // `impact` asks for nothing: the store answered its vote, so its request is the one it sent with no reader, digest for digest.
    expect(voters.impact.requests).toHaveLength(0)
    expect(events.filter(event => event.type === 'call' && event.role === 'vote' && event.reused === true).map(event => event.type === 'call' && event.lens)).toEqual(['impact'])
    expect(result.meta.reused).toEqual({ research: 1, votes: 1 })
  })

  const style: Profile = {
    id: 'style',
    prompts: { research: 'Find style issues.', vote: 'Judge {{lens.id}} as one of {{panel.size}}: {{lens.question}}' },
    lenses: [
      { id: 'naming', question: 'Is the name wrong?' },
      { id: 'layout', question: 'Is the layout wrong?', relatedCode: true },
    ],
    policy: { high: 'unanimous', medium: 'off', low: 'off' },
  }

  it.each<[string, Profile, readonly string[], readonly string[]]>([
    [
      'security',
      securityAsks,
      ['impact'],
      ['defenses', 'reachability'],
    ],
    [
      'code-review',
      flagged(codeReviewProfile, 'real'),
      ['consequential', 'introduced'],
      ['real'],
    ],
    [
      'performance',
      flagged(performanceProfile, 'hot'),
      ['unmitigated', 'visible'],
      ['hot'],
    ],
    [
      'best-practices',
      flagged(bestPracticesProfile),
      ['absent', 'asked', 'introduced'],
      [],
    ],
    [
      'a user\'s profile',
      style,
      ['naming'],
      ['layout'],
    ],
    [
      'a profile that extends security',
      flagged({ ...securityProfile, id: 'team' }, 'reachability', 'defenses'),
      ['impact'],
      ['defenses', 'reachability'],
    ],
    // The four profiles as they ship carry the flags themselves.
    [
      'the shipped security',
      securityProfile,
      ['impact'],
      ['defenses', 'reachability'],
    ],
    [
      'the shipped code-review',
      codeReviewProfile,
      ['consequential', 'introduced'],
      ['real'],
    ],
    [
      'the shipped performance',
      performanceProfile,
      ['unmitigated', 'visible'],
      ['hot'],
    ],
    [
      'the shipped best-practices',
      bestPracticesProfile,
      ['absent', 'asked', 'introduced'],
      [],
    ],
  ])('keeps every vote of %s\'s lenses that do not ask digest for digest', async (_name, profile, keeps, asks) => {
    const store = memoryStore()
    const before = await run(profile, { store })
    const after = await run(profile, {
      store,
      reader: memoryReader(FILES, COMMIT),
    })
    const votesOf = (events: readonly QuorumEvent[], reused: boolean): string[] => events.flatMap(event => event.type === 'call' && event.role === 'vote' && (event.reused === true) === reused && event.lens !== undefined
      ? [event.lens]
      : []).toSorted()
    // A vote the store answers is one built alike: its digest, its reply budget and its settings are the ones it was saved under.
    expect(votesOf(after.events, true)).toEqual(keeps)
    expect(votesOf(after.events, false)).toEqual(asks)
    expect(after.result.meta.reused).toEqual({ research: 1, votes: keeps.length })
    for (const lens of keeps) expect(after.voters[lens].requests).toHaveLength(0)
    for (const lens of asks) expect(after.voters[lens].requests[0].messages[0].content).toMatch(OPENS_WITH_BLOCK)

    const [verdict] = after.result.kept
    for (const lensVote of verdict.votes) {
      if (keeps.includes(lensVote.angle)) expect(lensVote).not.toHaveProperty('relatedCode')
      else expect(lensVote.relatedCode).toBe(2)
    }
    // The verdicts of a profile that no lens of asks hold no record, and the others each theirs.
    if (asks.length === 0) expect(verdict).not.toHaveProperty('relatedCode')
    else expect(verdict.relatedCode?.excerpts.map(excerpt => excerpt.name)).toEqual(['safeJoin', 'serve'])
    // A review given a reader reads related code whether or not a lens asks: with none that does, it records itself on, with nothing counted, and names no lens.
    if (asks.length === 0) {
      expect(after.result.meta.relatedCode).toEqual({
        status: 'on',
        commit: COMMIT,
        rules: RELATED_RULES_VERSION,
        findings: 0,
        given: 0,
        excerpts: 0,
        bytes: 0,
        commentLines: 0,
        dropped: {
          leftToDiff: 0,
          tooCommon: 0,
          member: 0,
          moreNames: 0,
          noFunction: 0,
          pastCap: 0,
          notSource: 0,
          overRoom: 0,
          unreadable: 0,
          noRow: 0,
          citedFile: 0,
          reviewCap: 0,
          stopped: 0,
        },
        held: NONE_HELD,
      })
      const start = after.events.find(event => event.type === 'run:start')
      expect(start?.type === 'run:start' && start.relatedCode).toEqual({
        status: 'on',
        commit: COMMIT,
        basis: 'merge-base',
        lenses: {},
      })
      expect(after.events.some(event => event.type === 'related-code')).toBe(false)
    }
    // The run before it had no reader, and recorded none of it.
    expect(before.result.kept[0]).not.toHaveProperty('relatedCode')
    expect(before.result.meta).not.toHaveProperty('relatedCode')
  })

  interface Fixture {
    readonly language: string
    readonly files: Readonly<Record<string, string>>
    /** The cited file, and its one hunk from line `start`, rows with their markers. */
    readonly path: string
    readonly start: number
    readonly hunk: readonly string[]
    /** What the votes are given, in order: the file, its lines, the kind, the name, and the comment lines it leaves out. */
    readonly expected: ReadonlyArray<readonly [string, number, number, 'definition' | 'caller', string, number?]>
  }

  /** A fixture whose files hold, besides the cited file, the helper a bare name is defined in twice (the cited file's directory first), a member defined once, and the caller of the function around the cited row. */
  const FIXTURES: readonly Fixture[] = [
    {
      language: 'typescript',
      files: {
        'app/paths.ts': lines('import { resolve } from \'node:path\'', '', 'export function safeJoin(base: string, name: string): string {', '  const full = resolve(base, name)', '  return full', '}'),
        'lib/paths.ts': lines('export function safeJoin(base: string): string {', '  return base', '}', '', 'export class Store {', '  fetchEntry(key: string): string {', '    return key', '  }', '}'),
        'app/routes.ts': lines('import * as files from \'./files.ts\'', '', 'export function register(app: App): void {', '  app.get(\'/files/:key\', (request) => {', '    // the handler answers', '    return files.serve(request)', '  })', '}'),
        'app/files.ts': lines('export async function serve(request: Request): Promise<string> {', '  return \'\'', '}'),
      },
      path: 'app/files.ts',
      start: 1,
      hunk: [
        ' export async function serve(request: Request): Promise<string> {',
        '-  return \'\'',
        '+  return store.fetchEntry(safeJoin(root, key))',
        ' }',
      ],
      expected: [
        [
          'app/paths.ts',
          3,
          6,
          'definition',
          'safeJoin',
        ],
        [
          'lib/paths.ts',
          6,
          8,
          'definition',
          'fetchEntry',
        ],
        [
          'app/routes.ts',
          1,
          7,
          'caller',
          'serve',
          1,
        ],
      ],
    },
    {
      language: 'javascript',
      files: {
        'app/paths.js': lines('import { resolve } from \'node:path\'', '', 'export function safeJoin(base, name) {', '  const full = resolve(base, name)', '  return full', '}'),
        'lib/paths.js': lines('export function safeJoin(base) {', '  return base', '}', '', 'export class Store {', '  fetchEntry(key) {', '    return key', '  }', '}'),
        'app/routes.js': lines('import * as files from \'./files.js\'', '', 'export function register(app) {', '  app.get(\'/files/:key\', (request) => {', '    // the handler answers', '    return files.serve(request)', '  })', '}'),
        'app/files.js': lines('export async function serve(request) {', '  return \'\'', '}'),
      },
      path: 'app/files.js',
      start: 1,
      hunk: [
        ' export async function serve(request) {',
        '-  return \'\'',
        '+  return store.fetchEntry(safeJoin(root, key))',
        ' }',
      ],
      expected: [
        [
          'app/paths.js',
          3,
          6,
          'definition',
          'safeJoin',
        ],
        [
          'lib/paths.js',
          6,
          8,
          'definition',
          'fetchEntry',
        ],
        [
          'app/routes.js',
          1,
          7,
          'caller',
          'serve',
          1,
        ],
      ],
    },
    {
      language: 'python',
      files: {
        'app/paths.py': lines('import os', '', 'def safe_join(base, name):', '    full = os.path.join(base, name)', '    return full'),
        'lib/paths.py': lines('def safe_join(base):', '    return base', '', 'class Store:', '    def fetch_entry(self, key):', '        return key'),
        'app/routes.py': lines('from app import files', '', 'def register(app):', '    # the handler answers', '    return files.serve(request)'),
        'app/files.py': lines('async def serve(request):', '    return \'\''),
      },
      path: 'app/files.py',
      start: 1,
      hunk: [' async def serve(request):', '-    return \'\'', '+    return store.fetch_entry(safe_join(root, key))'],
      expected: [
        [
          'app/paths.py',
          3,
          5,
          'definition',
          'safe_join',
        ],
        [
          'lib/paths.py',
          5,
          6,
          'definition',
          'fetch_entry',
        ],
        [
          'app/routes.py',
          1,
          5,
          'caller',
          'serve',
          1,
        ],
      ],
    },
    {
      language: 'go',
      files: {
        'app/paths.go': lines('package app', '', 'func safeJoin(base string, name string) string {', '\treturn base + name', '}'),
        'lib/paths.go': lines('package lib', '', 'func safeJoin(base string) string {', '\treturn base', '}', '', 'func (s *Store) fetchEntry(key string) string {', '\treturn key', '}'),
        'app/routes.go': lines('package app', '', 'func register() {', '\t// the handler answers', '\tfiles.serve(request)', '}'),
        'app/files.go': lines('package app', '', 'func serve(request string) string {', '\treturn ""', '}'),
      },
      path: 'app/files.go',
      start: 3,
      hunk: [
        ' func serve(request string) string {',
        '-\treturn ""',
        '+\treturn store.fetchEntry(safeJoin(root, key))',
        ' }',
      ],
      expected: [
        [
          'app/paths.go',
          3,
          5,
          'definition',
          'safeJoin',
        ],
        [
          'lib/paths.go',
          7,
          9,
          'definition',
          'fetchEntry',
        ],
        [
          'app/routes.go',
          1,
          6,
          'caller',
          'serve',
          1,
        ],
      ],
    },
    {
      language: 'php',
      files: {
        'app/Paths.php': lines('<?php', '', 'function safeJoin(string $base, string $name): string', '{', '    return $base . $name;', '}'),
        'lib/Paths.php': lines('<?php', '', 'function safeJoin(string $base): string', '{', '    return $base;', '}', '', 'class Store', '{', '    public function fetchEntry(string $key): string', '    {', '        return $key;', '    }', '}'),
        'app/Routes.php': lines('<?php', '', 'function register(): void', '{', '    // the handler answers', '    $files->serve($request);', '}'),
        'app/Files.php': lines('<?php', '', 'function serve(string $request): string', '{', '    return \'\';', '}'),
      },
      path: 'app/Files.php',
      start: 3,
      hunk: [
        ' function serve(string $request): string',
        ' {',
        '-    return \'\';',
        '+    return $store->fetchEntry(safeJoin($root, $key));',
        ' }',
      ],
      expected: [
        [
          'app/Paths.php',
          3,
          6,
          'definition',
          'safeJoin',
        ],
        [
          'lib/Paths.php',
          10,
          13,
          'definition',
          'fetchEntry',
        ],
        [
          'app/Routes.php',
          1,
          7,
          'caller',
          'serve',
          1,
        ],
      ],
    },
    {
      language: 'ruby',
      files: {
        'app/paths.rb': lines('def safe_join(base, name)', '  File.join(base, name)', 'end'),
        'lib/paths.rb': lines('def safe_join(base)', '  base', 'end', '', 'class Store', '  def fetch_entry(key)', '    key', '  end', 'end'),
        'app/routes.rb': lines('def register(app)', '  # the handler answers', '  files.serve(request)', 'end'),
        'app/files.rb': lines('def serve(request)', '  \'\'', 'end'),
      },
      path: 'app/files.rb',
      start: 1,
      hunk: [
        ' def serve(request)',
        '-  \'\'',
        '+  store.fetch_entry(safe_join(root, key))',
        ' end',
      ],
      expected: [
        [
          'app/paths.rb',
          1,
          3,
          'definition',
          'safe_join',
        ],
        [
          'lib/paths.rb',
          6,
          8,
          'definition',
          'fetch_entry',
        ],
        [
          'app/routes.rb',
          1,
          4,
          'caller',
          'serve',
          1,
        ],
      ],
    },
    {
      language: 'rust',
      files: {
        'app/paths.rs': lines('pub fn safe_join(base: &str, name: &str) -> String {', '    format!("{}{}", base, name)', '}'),
        'lib/paths.rs': lines('pub fn safe_join(base: &str) -> String {', '    base.to_string()', '}', '', 'impl Store {', '    pub fn fetch_entry(&self, key: &str) -> String {', '        key.to_string()', '    }', '}'),
        'app/routes.rs': lines('pub fn register() {', '    // the handler answers', '    files::serve(request);', '}'),
        'app/files.rs': lines('pub fn serve(request: &str) -> String {', '    String::new()', '}'),
      },
      path: 'app/files.rs',
      start: 1,
      hunk: [
        ' pub fn serve(request: &str) -> String {',
        '-    String::new()',
        '+    store.fetch_entry(safe_join(root, key))',
        ' }',
      ],
      expected: [
        [
          'app/paths.rs',
          1,
          3,
          'definition',
          'safe_join',
        ],
        [
          'lib/paths.rs',
          6,
          8,
          'definition',
          'fetch_entry',
        ],
        [
          'app/routes.rs',
          1,
          4,
          'caller',
          'serve',
          1,
        ],
      ],
    },
    {
      language: 'java',
      files: {
        'app/Paths.java': lines('public class Paths {', '    public static String safeJoin(String base, String name) {', '        return base + name;', '    }', '}'),
        'lib/Paths.java': lines('public class Paths {', '    public static String safeJoin(String base) {', '        return base;', '    }', '', '    public String fetchEntry(String key) {', '        return key;', '    }', '}'),
        'app/Routes.java': lines('public class Routes {', '    void register() {', '        // the handler answers', '        files.serve(request);', '    }', '}'),
        'app/Files.java': lines('public class Files {', '    String serve(String request) {', '        return "";', '    }', '}'),
      },
      path: 'app/Files.java',
      start: 2,
      hunk: [
        '     String serve(String request) {',
        '-        return "";',
        '+        return store.fetchEntry(safeJoin(root, key));',
        '     }',
      ],
      expected: [
        [
          'app/Paths.java',
          2,
          4,
          'definition',
          'safeJoin',
        ],
        [
          'lib/Paths.java',
          6,
          8,
          'definition',
          'fetchEntry',
        ],
        [
          'app/Routes.java',
          1,
          5,
          'caller',
          'serve',
          1,
        ],
      ],
    },
    {
      language: 'csharp',
      files: {
        'app/Paths.cs': lines('public static class Paths', '{', '    public static string SafeJoin(string baseDir, string name)', '    {', '        return baseDir + name;', '    }', '}'),
        'lib/Paths.cs': lines('public static class Paths', '{', '    public static string SafeJoin(string baseDir)', '    {', '        return baseDir;', '    }', '', '    public string FetchEntry(string key)', '    {', '        return key;', '    }', '}'),
        'app/Routes.cs': lines('public class Routes', '{', '    void Register()', '    {', '        // the handler answers', '        files.Serve(request);', '    }', '}'),
        'app/Files.cs': lines('public class Files', '{', '    string Serve(string request)', '    {', '        return "";', '    }', '}'),
      },
      path: 'app/Files.cs',
      start: 3,
      hunk: [
        '     string Serve(string request)',
        '     {',
        '-        return "";',
        '+        return store.FetchEntry(SafeJoin(root, key));',
        '     }',
      ],
      expected: [
        [
          'app/Paths.cs',
          3,
          6,
          'definition',
          'SafeJoin',
        ],
        [
          'lib/Paths.cs',
          8,
          11,
          'definition',
          'FetchEntry',
        ],
        [
          'app/Routes.cs',
          1,
          7,
          'caller',
          'Serve',
          1,
        ],
      ],
    },
  ]

  const asking: Profile = {
    id: 'review',
    prompts: { research: 'Find path bugs.', vote: 'Judge {{lens.id}}: {{lens.question}}' },
    lenses: [
      { id: 'checks', question: 'Does the code check the path?', relatedCode: true },
    ],
    policy: { high: 'unanimous', medium: 'off', low: 'off' },
  }

  it.each(FIXTURES.map(fixture => [fixture.language, fixture] as const))('gives a %s finding the definition and the caller its fixture holds', async (_language, fixture) => {
    const diff = diffOf(fixture.path, fixture.start, fixture.hunk)
    const added = fixture.hunk.findIndex(row => row.startsWith('+'))
    const line = fixture.start + fixture.hunk.slice(0, added).filter(row => !row.startsWith('-')).length
    const { result, voters } = await run(asking, {
      diff,
      reader: memoryReader(fixture.files, COMMIT),
      found: () => [
        {
          ...reported,
          file: fixture.path,
          line,
          quote: fixture.hunk[added].slice(1).trim(),
        },
      ],
    })
    const [verdict] = result.kept
    expect(verdict.relatedCode?.excerpts.map(({ file, start, end, kind, name, commentLines }) => [
      file,
      start,
      end,
      kind,
      name,
      ...commentLines === undefined
        ? []
        : [commentLines],
    ])).toEqual(fixture.expected)
    // The helper's second definition, in another directory, ranks after the cited file's own, and is not sent.
    const [, , , , bare] = fixture.expected[0]
    const block = blockOf(voters.checks.requests[0], 'related-code') as string
    expect(block.split(`the definition of ${bare}`)).toHaveLength(2)
    expect(block).toContain('(1 comment line left out)')
    expect(block.split('\n\n')).toHaveLength(3)
    expect(verdict.relatedCode?.dropped).toEqual(NONE_DROPPED)
    expect(verdict.votes[0].relatedCode).toBe(3)
  })

  /** The key a call is kept under: the SHA-256 of its role, its request's digest and what it was sent with, which the store's lookups show. */
  const keyOf = (role: 'research' | 'vote', digest: string, sent: CompletionRequest): string => createHash('sha256').update(JSON.stringify([
    role,
    digest,
    sent.replyTokens ?? null,
    sent.thinking ?? null,
    sent.structuredOutput ?? null,
  ])).digest('hex')

  it('keeps every vote digest for digest with no reader, the pins included', async () => {
    const pinned = 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -0,0 +1 @@\n+exec(cmd)\n'
    const finding = {
      file: 'a.js',
      line: 1,
      category: 'CWE-78',
      quote: 'exec(cmd)',
      summary: 'command injection',
    }
    /** A review of the pinned diff, and the keys its calls were looked up under. */
    async function keysOf(profile: Profile, options: RunOptions): Promise<{ readonly keys: string[], readonly made: Run }> {
      const entries = new Map<string, Awaited<ReturnType<ReplyStore['get']>>>()
      const keys: string[] = []
      const store: ReplyStore = {
        get: async (entry) => {
          keys.push(entry.key)
          return entries.get(`${entry.provider}|${entry.key}`)
        },
        put: async (entry, call) => {
          entries.set(`${entry.provider}|${entry.key}`, call)
        },
      }
      const made = await run(profile, {
        ...options,
        diff: pinned,
        store,
        found: () => [finding],
      })
      return { keys, made }
    }
    const shipped = await keysOf(securityProfile, {
      source: { kind: 'diff' },
    })
    // The lenses of the pins ask, and no reader is given: with the switch off over a range, and with it on over a diff, which has no commit to read.
    const asking = await keysOf(securityAsks, { source: SOURCE })
    const switched = await keysOf(securityAsks, {
      source: { kind: 'diff' },
      quorum: { relatedCode: true },
    })
    expect(shipped.keys).toHaveLength(4)
    for (const { keys, made } of [shipped, asking, switched]) {
      expect(keys.toSorted()).toEqual(shipped.keys.toSorted())
      const research = made.finders.security.requests[0]
      const reachability = made.voters.reachability.requests[0]
      expect(keys).toContain(keyOf('research', '9332a0a8136fce260d587532024e35f86770b01eca89c4fbf8f5467d327ea63f', research))
      expect(keys).toContain(keyOf('vote', 'fe469cddd24059068c2f23e261a56dce57d0d262ba03bb18040463909015542d', reachability))
      for (const verdict of made.result.kept) {
        expect(verdict).not.toHaveProperty('relatedCode')
        for (const lensVote of verdict.votes) expect(Object.keys(lensVote)).toEqual(['angle', 'vote', 'error', 'failure'])
      }
    }
    expect(asking.made.result.meta).not.toHaveProperty('relatedCode')
    for (const { made } of [shipped, asking]) expect(made.events.find(event => event.type === 'run:start')).not.toHaveProperty('relatedCode')
    expect(switched.made.events.find(event => event.type === 'run:start')).toMatchObject({
      relatedCode: { status: 'off', reason: 'diff' },
    })
    expect(switched.made.result.meta.relatedCode).toEqual({ status: 'off', reason: 'diff' })
  })

  it('keeps the diff block the same with and without related code', async () => {
    const far = rowsOf(40, at => `+  const far${at} = compute(${at}, 'zzzzzzzzzzzzzzzzzzzzzzzz')`)
    const wide = `${DIFF}\n@@ -400,0 +401,40 @@\n${far.join('\n')}`
    const section = splitDiff(wide).get('src/api/files.ts') as string
    const reader = memoryReader(FILES, COMMIT)

    // Whole section: every voter that states no room is sent it, as it always was.
    const whole = await run(asking, { diff: wide })
    const wholeWith = await run(asking, { diff: wide, reader })
    expect(blockOf(whole.voters.checks.requests[0], 'diff')).toBe(section)
    expect(blockOf(wholeWith.voters.checks.requests[0], 'diff')).toBe(section)
    expect(blockOf(wholeWith.voters.checks.requests[0], 'related-code')).toBeDefined()
    expect(blockOf(whole.voters.checks.requests[0], 'related-code')).toBeUndefined()

    // A room the whole section does not fit, and its header and cited hunk do: the voter is sent them alone, in both.
    const [finding] = whole.result.kept
    const instructions = renderTemplate(asking.prompts.vote, { 'lens.id': 'checks', 'lens.question': asking.lenses[0].question })
    const base = requestTokens(voteRequest(instructions, finding, ''))
    const room = base + tokenBound(section) - 1
    const stating = (): Partial<Provider> => ({
      room: request => room - requestTokens(request),
    })
    const partial = await run(asking, { diff: wide, stating })
    const partialWith = await run(asking, { diff: wide, stating, reader })
    const without = blockOf(partial.voters.checks.requests[0], 'diff') as string
    expect(without).not.toBe(section)
    expect(without).toContain(ADDED)
    expect(without).not.toContain('far39')
    expect(partial.voters.checks.requests[0].system).toContain('part of the diff section of the cited file')
    expect(blockOf(partialWith.voters.checks.requests[0], 'diff')).toBe(without)
    expect(partialWith.voters.checks.requests[0].system).toContain('part of the diff section of the cited file')
    expect(partialWith.result.kept[0].votes[0].relatedCode).toBeGreaterThan(0)
  })

  it('gives a voter of a small room fewer excerpts, and counts the rest past a vote\'s room', async () => {
    const reader = memoryReader(FILES, COMMIT)
    const picked = await relatedCodeOf({
      diff: DIFF,
      source: SOURCE,
      finding: { file: reported.file, line: reported.line },
    }, { reader })
    expect(picked.excerpts.map(excerpt => excerpt.name)).toEqual(['safeJoin', 'serve'])
    const first = await run(securityAsks)
    const [finding] = first.result.kept
    const defenses = securityAsks.lenses.find(lens => lens.id === 'defenses') as Profile['lenses'][number]
    const instructions = renderTemplate(securityAsks.prompts.vote, { 'lens.id': defenses.id, 'lens.question': defenses.question, 'panel.size': '3' })
    // A quarter of its room with an empty diff block that holds the first excerpt, and not the first two.
    const room = requestTokens(voteRequest(instructions, finding, '')) + 4 * (tokenBound(blockText(picked.excerpts, 2)) - 1)

    const { result, voters } = await run(securityAsks, {
      reader,
      stating: lens => lens === 'defenses'
        ? {
            room: request => room - requestTokens(request),
          }
        : {},
    })
    const block = blockOf(voters.defenses.requests[0], 'related-code') as string
    expect(block).toBe(blockText(picked.excerpts, 1))
    expect(blockOf(voters.reachability.requests[0], 'related-code')).toBe(blockText(picked.excerpts, 2))
    const [verdict] = result.kept
    expect(verdict.votes.map(lensVote => [lensVote.angle, lensVote.relatedCode])).toEqual([
      ['reachability', 2],
      ['impact', undefined],
      ['defenses', 1],
    ])
    expect(verdict.relatedCode?.excerpts).toHaveLength(2)
    expect(verdict.relatedCode?.dropped.overRoom).toBe(1)
    expect(result.meta.relatedCode).toMatchObject({
      excerpts: 2,
      dropped: { overRoom: 1 },
    })
  })

  it('holds a vote\'s related code to the room its request leaves, its diff block and the block\'s own fence counted', async () => {
    const far = rowsOf(40, at => `+  const far${at} = compute(${at}, 'zzzzzzzzzzzzzzzzzzzzzzzz')`)
    const wide = `${DIFF}\n@@ -400,0 +401,40 @@\n${far.join('\n')}`
    const section = splitDiff(wide).get('src/api/files.ts') as string
    const reader = memoryReader(FILES, COMMIT)
    const picked = await relatedCodeOf({
      diff: wide,
      source: SOURCE,
      finding: { file: reported.file, line: reported.line },
    }, { reader })
    const [finding] = (await run(asking, { diff: wide })).result.kept
    const instructions = renderTemplate(asking.prompts.vote, { 'lens.id': 'checks', 'lens.question': asking.lenses[0].question })
    const empty = requestTokens(voteRequest(instructions, finding, ''))
    // What the request holds once its diff block is the section and the related block, empty, adds its fence and its notice line.
    const sent = requestTokens(voteRequest(instructions, finding, section, undefined, false, {}, undefined, { relatedCode: '' }))
    const room = sent + tokenBound(blockText(picked.excerpts, 1)) + 1
    // A quarter of the room with an empty diff block holds both excerpts, and the room the request leaves holds the first alone.
    expect((room - empty) / 4).toBeGreaterThan(tokenBound(blockText(picked.excerpts, 2)))
    const { result, voters } = await run(asking, {
      diff: wide,
      reader,
      stating: () => ({
        room: request => room - requestTokens(request),
      }),
    })
    expect(blockOf(voters.checks.requests[0], 'diff')).toBe(section)
    expect(blockOf(voters.checks.requests[0], 'related-code')).toBe(blockText(picked.excerpts, 1))
    expect(result.kept[0].votes[0].relatedCode).toBe(1)
    expect(result.kept[0].relatedCode?.dropped.overRoom).toBe(1)
  })

  it('gives a voter that states no room up to 8 KiB', async () => {
    const names = ['alpha', 'bravo', 'delta', 'gamma'] as const
    const long = (name: string): string => lines(
      `export function ${name}(input: string): string {`,
      ...rowsOf(18, at => `  const step${at} = tweak${at}(input, '${'x'.repeat(32)}')`),
      '  return input',
      '}',
    )
    const callers = ['one', 'two', 'three'].map(name => [
      `src/use/${name}.ts`,
      lines(...rowsOf(6, at => `  const filler${at} = compute${at}(${'y'.repeat(170)})`), '  return files.serve(req)', '  const after = done()'),
    ] as const)
    const files = {
      ...Object.fromEntries(names.map(name => [
        `src/lib/${name}.ts`,
        long(name),
      ])),
      ...Object.fromEntries(callers),
      'src/api/files.ts': lines(...FILES_BASE),
    }
    const diff = diffOf('src/api/files.ts', 40, [
      ' async function serve(request) {',
      '   const uploads = config.uploads',
      '+  return gamma(alpha(bravo(delta(request))))',
      '   return respond(data)',
    ])
    const reader = memoryReader(files, COMMIT)
    const picked = await relatedCodeOf({
      diff,
      source: SOURCE,
      finding: { file: 'src/api/files.ts', line: 42 },
    }, { reader })
    expect(picked.excerpts.map(excerpt => excerpt.name)).toEqual([
      'gamma',
      'alpha',
      'bravo',
      'delta',
      'serve',
      'serve',
      'serve',
    ])
    const k = fitted(picked.excerpts, RELATED_VALUES.voteBytes)
    // More excerpts than the budget holds, and the budget holds some.
    expect(tokenBound(blockText(picked.excerpts, picked.excerpts.length))).toBeGreaterThan(RELATED_VALUES.voteBytes)
    expect(k).toBeGreaterThan(4)
    expect(k).toBeLessThan(picked.excerpts.length)
    expect(tokenBound(blockText(picked.excerpts, k + 1))).toBeGreaterThan(RELATED_VALUES.voteBytes)

    const { result, voters } = await run(asking, {
      diff,
      reader,
      found: () => [
        { ...reported, quote: 'return gamma(alpha(bravo(delta(request))))' },
      ],
    })
    const block = blockOf(voters.checks.requests[0], 'related-code') as string
    expect(block).toBe(blockText(picked.excerpts, k))
    expect(new TextEncoder().encode(block).length).toBeLessThanOrEqual(RELATED_VALUES.voteBytes)
    const [verdict] = result.kept
    expect(verdict.votes[0].relatedCode).toBe(k)
    expect(verdict.relatedCode?.excerpts).toHaveLength(picked.excerpts.length)
    expect(verdict.relatedCode?.dropped.overRoom).toBe(picked.excerpts.length - k)
  })

  it('records the count of a vote that fails after its request was built', async () => {
    const { result } = await run(securityAsks, {
      reader: memoryReader(FILES, COMMIT),
      answer: (_request, lens) => {
        if (lens === 'defenses') throw new Error('the voter failed')
        return vote(true)
      },
    })
    const [verdict] = [
      ...result.kept,
      ...result.unreviewed,
    ]
    const failed = verdict.votes.find(lensVote => lensVote.angle === 'defenses')
    expect(failed).toMatchObject({ vote: null, relatedCode: 2 })
    expect(failed).not.toHaveProperty('quotesRelatedCode')
    expect(verdict.relatedCode?.dropped.overRoom).toBe(0)
  })

  it('records the verdict\'s related code, each vote\'s count and a quote, and the meta', async () => {
    const reader = memoryReader(FILES, COMMIT)
    const { result, voters } = await run(securityAsks, {
      reader,
      answer: (_request, lens) => lens === 'reachability'
        ? vote(true, `Not a bug: the join checks first, and ${QUOTED_ROW} stops a name that climbs out.`)
        : vote(true, 'The code shown is no proof either way.'),
    })
    const [verdict] = result.kept
    const block = blockOf(voters.reachability.requests[0], 'related-code') as string
    const sizes = block.split('\n\n').map(text => new TextEncoder().encode(text).length)
    expect(verdict.relatedCode).toEqual({
      excerpts: [
        {
          file: 'src/lib/paths.ts',
          start: 9,
          end: 14,
          kind: 'definition',
          name: 'safeJoin',
          bytes: sizes[0],
          commentLines: 2,
        },
        {
          file: 'src/api/routes.ts',
          start: 24,
          end: 31,
          kind: 'caller',
          name: 'serve',
          bytes: sizes[1],
        },
      ],
      dropped: { ...NONE_DROPPED, leftToDiff: 2 },
    })
    // Never the code: a record holds paths, lines, kinds, names and counts.
    expect(JSON.stringify(verdict.relatedCode)).not.toContain('startsWith')
    expect(Object.keys(verdict).at(-1)).toBe('relatedCode')
    expect(verdict.votes.map(lensVote => [lensVote.angle, lensVote.relatedCode, lensVote.quotesRelatedCode])).toEqual([
      ['reachability', 2, true],
      ['impact', undefined, undefined],
      ['defenses', 2, undefined],
    ])
    expect(Object.keys(verdict.votes[0])).toEqual([
      'angle',
      'vote',
      'error',
      'failure',
      'relatedCode',
      'quotesRelatedCode',
    ])
    expect(result.meta.relatedCode).toEqual({
      status: 'on',
      commit: COMMIT,
      rules: RELATED_RULES_VERSION,
      findings: 1,
      given: 1,
      excerpts: 2,
      bytes: sizes[0] + sizes[1],
      commentLines: 2,
      dropped: {
        leftToDiff: 2,
        tooCommon: 0,
        member: 0,
        moreNames: 0,
        noFunction: 0,
        pastCap: 0,
        notSource: 0,
        overRoom: 0,
        unreadable: 0,
        noRow: 0,
        citedFile: 0,
        reviewCap: 0,
        stopped: 0,
      },
      held: NONE_HELD,
    })
    expect(Object.keys(result.meta).at(-1)).toBe('relatedCode')
    expect(resultSchema.parse(result)).toEqual(result)

    // The public view keeps the counts, and no word of the reasoning it withholds, a quote among them.
    const view = publicView(result)
    expect(publicViewSchema.parse(view)).toEqual(view)
    expect(view.kept[0].relatedCode).toEqual(verdict.relatedCode)
    expect(view.kept[0].relatedCode).not.toBe(verdict.relatedCode)
    expect(view.kept[0].votes).toEqual([
      {
        angle: 'reachability',
        keep: true,
        failure: null,
        relatedCode: 2,
      },
      { angle: 'impact', keep: true, failure: null },
      {
        angle: 'defenses',
        keep: true,
        failure: null,
        relatedCode: 2,
      },
    ])
    expect(view.meta.relatedCode).toEqual(result.meta.relatedCode)
    expect(JSON.stringify(view)).not.toContain('quotesRelatedCode')
  })

  it('looks a row up once for two profiles\' findings on it, and works each profile\'s findings out in order', async () => {
    const seen: string[][] = []
    let active = 0
    let most = 0
    const memory = memoryReader(FILES, COMMIT)
    const counting: RelatedCodeReader = {
      commit: COMMIT,
      read: memory.read,
      lookup: async (names, signal) => {
        seen.push([...names])
        active++
        most = Math.max(most, active)
        // Each lookup stays open while the other profile's chain could start its own.
        await new Promise(resolve => setTimeout(resolve, 5))
        try {
          return await memory.lookup(names, signal)
        } finally {
          active--
        }
      },
    }
    const both = await run([
      securityAsks,
      flagged(codeReviewProfile, 'real'),
    ], { reader: counting })
    // One row, two profiles: one lookup, and a record and an event for each finding.
    expect(seen).toHaveLength(1)
    expect(both.result.kept.map(verdict => [
      verdict.profile,
      verdict.relatedCode?.excerpts.map(excerpt => excerpt.name),
    ])).toEqual([
      [
        'security',
        ['safeJoin', 'serve'],
      ],
      [
        'code-review',
        ['safeJoin', 'serve'],
      ],
    ])
    const events = both.events.filter(event => event.type === 'related-code')
    expect(events.map(event => event.type === 'related-code' && event.profile).toSorted()).toEqual(['code-review', 'security'])
    expect(new Set(events.map(event => event.type === 'related-code' && event.findingId)).size).toBe(2)

    // One profile, two findings on two rows: their related code is worked out one at a time, in the findings' order.
    seen.length = 0
    most = 0
    const second = {
      ...reported,
      line: 43,
      quote: 'return respond(data)',
      category: 'CWE-23',
    }
    const one = await run(securityAsks, {
      reader: counting,
      found: () => [reported, second],
    })
    expect(seen).toHaveLength(2)
    expect(most).toBe(1)
    const order = one.events.flatMap(event => event.type === 'related-code'
      ? [event.line]
      : [])
    expect(order).toEqual([42, 43])
    // Each finding's event comes before its own votes.
    for (const event of one.events) {
      if (event.type !== 'related-code') continue
      const at = one.events.indexOf(event)
      const firstVote = one.events.findIndex(other => other.type === 'vote' && other.findingId === event.findingId)
      expect(at).toBeLessThan(firstVote)
    }
  })

  it('sends run:start with the lenses that ask, and a related-code event per finding before its votes', async () => {
    const reader = memoryReader(FILES, COMMIT)
    const { result, events } = await run([
      securityAsks,
      bestPracticesProfile,
      flagged(codeReviewProfile, 'real'),
    ], {
      reader,
      found: profile => [
        reportedFor(profile),
      ],
    })
    const start = events.find(event => event.type === 'run:start')
    expect(start?.type === 'run:start' && start.relatedCode).toEqual({
      status: 'on',
      commit: COMMIT,
      basis: 'merge-base',
      lenses: {
        security: ['reachability', 'defenses'],
        'code-review': ['real'],
      },
    })
    // A profile with no lens that asks has no event and no record, and still judges its finding.
    const emitted = events.filter(event => event.type === 'related-code')
    expect(emitted.map(event => event.type === 'related-code' && event.profile).toSorted()).toEqual(['code-review', 'security'])
    const security = result.kept.find(verdict => verdict.profile === 'security') as (typeof result.kept)[number]
    const sent = emitted.find(event => event.type === 'related-code' && event.profile === 'security')
    expect(sent).toEqual({
      type: 'related-code',
      profile: 'security',
      findingId: security.id,
      file: 'src/api/files.ts',
      line: 42,
      excerpts: 2,
      bytes: security.relatedCode?.excerpts.reduce((sum, excerpt) => sum + excerpt.bytes, 0),
      commentLines: 2,
      held: NONE_HELD,
      durationMs: expect.any(Number) as number,
    })
    expect(events.indexOf(sent as QuorumEvent)).toBeLessThan(events.findIndex(event => event.type === 'vote' && event.findingId === security.id))
    expect(result.kept.find(verdict => verdict.profile === 'best-practices')).toBeDefined()

    // The commit a source names, and how: the head of local and staged changes, and a path review's commit.
    const basis = async (source: ReviewSource): Promise<unknown> => {
      const made = await run(securityAsks, { reader, source })
      const first = made.events.find(event => event.type === 'run:start')
      return first?.type === 'run:start' && first.relatedCode?.status === 'on'
        ? first.relatedCode.basis
        : undefined
    }
    expect(await basis({ kind: 'local', head: COMMIT, objectFormat: 'sha1' })).toBe('head')
    expect(await basis({ kind: 'staged', head: COMMIT, objectFormat: 'sha1' })).toBe('head')
    expect(await basis({
      kind: 'paths',
      commit: COMMIT,
      paths: ['src'],
      skips: true,
      objectFormat: 'sha1',
    })).toBe('commit')
  })

  it('counts a lookup that fails as unreadable, warns of it in its event, and still votes', async () => {
    const memory = memoryReader(FILES, COMMIT)
    const failing: RelatedCodeReader = {
      commit: COMMIT,
      read: memory.read,
      lookup: async () => {
        throw new GitError('git grep failed', 'grep', 2)
      },
    }
    const { result, events, voters } = await run(securityAsks, { reader: failing })
    const [verdict] = result.kept
    expect(verdict.votes.every(lensVote => lensVote.vote?.keep === true)).toBe(true)
    expect(verdict.relatedCode).toEqual({
      excerpts: [],
      dropped: { ...NONE_DROPPED, unreadable: 1 },
    })
    expect(verdict.votes.map(lensVote => lensVote.relatedCode)).toEqual([0, undefined, 0])
    expect(events.find(event => event.type === 'related-code')).toMatchObject({ excerpts: 0, bytes: 0, failed: true })
    // No block, so each request is the one the vote would have been with related code off.
    for (const lens of ['reachability', 'defenses']) expect(blockOf(voters[lens].requests[0], 'related-code')).toBeUndefined()
    expect(result.meta.relatedCode).toMatchObject({
      status: 'on',
      findings: 1,
      given: 0,
      excerpts: 0,
      dropped: { unreadable: 1 },
    })

    // A read that fails is counted the same way, beside what the rules found.
    const unreadable: RelatedCodeReader = {
      commit: COMMIT,
      lookup: memory.lookup,
      read: async () => {
        throw new GitError('git cat-file failed', 'cat-file', 128)
      },
    }
    const read = await run(securityAsks, { reader: unreadable })
    expect(read.result.kept[0].relatedCode).toEqual({
      excerpts: [],
      dropped: { ...NONE_DROPPED, leftToDiff: 2, unreadable: 1 },
    })
    expect(read.events.find(event => event.type === 'related-code')).toMatchObject({ failed: true })
  })

  it('fails the review on a failure of the reader that is no git\'s, which no count could explain', async () => {
    const memory = memoryReader(FILES, COMMIT)
    const broken: RelatedCodeReader = {
      commit: COMMIT,
      read: memory.read,
      lookup: async () => {
        throw new TypeError('the reader is broken')
      },
    }
    await expect(run(securityAsks, { reader: broken })).rejects.toThrow('the reader is broken')
  })

  const issue = (changes: Partial<ScannerIssue> = {}): ScannerIssue => ({
    path: 'src/api/files.ts',
    line: 0,
    scanner: 'Semgrep',
    ruleId: 'js.path-join-of-input',
    ruleText: 'A path built from input lets the input choose the file.',
    message: 'a path is built from input',
    level: 'warning',
    ...changes,
  })

  it('gives a file-level scanner candidate no related code, as no row', async () => {
    const report: ScannerReport = {
      format: 'sarif',
      profile: 'security',
      scanner: 'Semgrep',
      problems: [],
      skipped: 0,
      unreadable: 0,
      issues: [
        issue(),
      ],
    }
    // The finder's own finding stands on the row the candidate is placed on, which is no reason to give the candidate the finding's code.
    const { result, events, voters } = await run(securityAsks, {
      reader: memoryReader(FILES, COMMIT),
      input: {
        context: {
          reports: [report],
        },
      },
    })
    const [finding, candidate] = result.kept
    expect(finding.foundBy).toEqual({ kind: 'model' })
    expect(finding.relatedCode?.excerpts).toHaveLength(2)
    expect(candidate.foundBy).toMatchObject({ kind: 'scanner', fileLevel: true })
    // Its line is a row the change adds, which a finding there is given code for: a file-level candidate cites no row.
    expect(candidate.line).toBe(finding.line)
    expect(candidate.relatedCode).toEqual({
      excerpts: [],
      dropped: { ...NONE_DROPPED },
      none: 'no-row',
    })
    expect(candidate.votes.map(lensVote => lensVote.relatedCode)).toEqual([0, undefined, 0])
    expect(events.filter(event => event.type === 'related-code').map(event => event.type === 'related-code' && [event.findingId === candidate.id, event.excerpts, event.none])).toEqual([
      [false, 2, undefined],
      [true, 0, 'no-row'],
    ])
    expect(voters.defenses.requests.filter(request => blockOf(request, 'related-code') === undefined)).toHaveLength(1)
    expect(result.meta.relatedCode).toMatchObject({
      findings: 2,
      given: 1,
      dropped: { noRow: 1 },
    })
  })

  it('gives a finding in a test file none, as a file related code does not read', async () => {
    const diff = diffOf('src/api/files.test.ts', 1, [
      ' import { serve } from \'./files.ts\'',
      ' ',
      '+test(\'serves\', () => serve(safeJoin(root, name)))',
    ])
    const { result, events } = await run(securityAsks, {
      diff,
      reader: memoryReader({
        ...FILES,
        'src/api/files.test.ts': lines('// a test'),
      }, COMMIT),
      found: () => [
        {
          ...reported,
          file: 'src/api/files.test.ts',
          line: 3,
          quote: 'test(\'serves\', () => serve(safeJoin(root, name)))',
        },
      ],
    })
    const [verdict] = result.kept
    expect(verdict.relatedCode).toEqual({
      excerpts: [],
      dropped: { ...NONE_DROPPED },
      none: 'cited-file',
    })
    expect(events.find(event => event.type === 'related-code')).toMatchObject({ none: 'cited-file' })
    expect(result.meta.relatedCode).toMatchObject({
      dropped: { citedFile: 1 },
    })
  })

  it('refuses a read past what is left of the review\'s budget, and reads a later finding whose files fit', async () => {
    const small = (name: string): string => lines(`export function ${name}(): number {`, '  return 1', '}')
    const files = {
      'src/lib/alpha.ts': small('alpha'),
      'src/lib/bravo.ts': small('bravo'),
      'src/lib/tiny.ts': 'let tiny=1\n',
    }
    const size = new TextEncoder().encode(files['src/lib/alpha.ts']).length
    // One of the files fits the 64 bytes, and two of them do not; what the first leaves holds the small file.
    expect(size).toBeGreaterThan(32)
    expect(size).toBeLessThan(64)
    expect(new TextEncoder().encode(files['src/lib/tiny.ts']).length).toBeLessThanOrEqual(64 - size)
    const diff = diffOf('src/api/files.ts', 1, [
      ' export function serve(): void {',
      '+  return alpha()',
      '+  return bravo()',
      '+  return tiny()',
      '+  return alpha()',
      '+  return bravo()',
    ])
    const state = relatedState({
      reader: memoryReader(files, COMMIT),
      source: SOURCE,
      diff,
      sections: splitDiff(diff),
      leftOut: [],
      excluded: () => false,
      emit: () => {},
      stop: new AbortController().signal,
      blobBytes: 64,
    })
    const finding = (line: number): Finding => ({
      id: '0'.repeat(12),
      fingerprint: `${'0'.repeat(16)}:1`,
      profile: 'security',
      file: 'src/api/files.ts',
      line,
      category: 'CWE-22',
      summary: 'a claim',
      evidence: '',
      quoteMatched: true,
      foundBy: { kind: 'model' },
    })
    const picks = []
    for (const line of [2, 3, 4, 5, 6]) picks.push(await relatedPick(state, 'security', finding(line)))
    // The first read spends what a file takes; the second file is past what is left, and its finding has none; a file that fits what is left is read, the one read
    // already is not read again, and the second file is past what is left still.
    expect(picks.map(pick => [
      pick.excerpts.map(excerpt => excerpt.name),
      pick.code.none,
    ])).toEqual([
      [
        ['alpha'],
        undefined,
      ],
      [[], 'review-cap'],
      [
        ['tiny'],
        undefined,
      ],
      [
        ['alpha'],
        undefined,
      ],
      [[], 'review-cap'],
    ])
    expect(state.blobs.size).toBe(2)
  })

  it('refuses, before any call, a review the switch asks a reader of, a reader of another commit, a reader for a diff, and no reader at all', async () => {
    const reader = memoryReader(FILES, COMMIT)
    const refused = async (options: RunOptions, relatedCode?: unknown): Promise<string[]> => {
      const { quorum, finders, voters } = quorumOf([securityAsks], options)
      const issues = await issuesOf(() => quorum.review({ diff: options.diff ?? DIFF, source: options.source ?? SOURCE }, relatedCode === undefined
        ? {}
        : { relatedCode: relatedCode as RelatedCodeReader }))
      // No request was sent: the checks come before the first call.
      expect(Object.values(finders).flatMap(finder => finder.requests)).toHaveLength(0)
      expect(Object.values(voters).flatMap(voter => voter.requests)).toHaveLength(0)
      return issues
    }
    expect(await refused({
      quorum: { relatedCode: true },
    })).toEqual(['relatedCode: is on, and this review was given no reader: pass the one openRelatedCode opens, or turn it off'])
    expect(await refused({}, memoryReader(FILES, 'd'.repeat(40)))).toEqual(['relatedCode: reads at ddddddd, and this review\'s source reads related code at ccccccc: open the reader on the review\'s source'])
    expect(await refused({
      source: { kind: 'diff' },
    }, reader)).toEqual(['relatedCode: is given for a source that names no commit to read related code at: give none'])
    expect(await refused({
      source: { kind: 'local', head: null, objectFormat: 'sha1' },
    }, reader)).toEqual(['relatedCode: is given for a source that names no commit to read related code at: give none'])
    expect(await refused({}, { commit: COMMIT, lookup: reader.lookup })).toEqual(['relatedCode: must be a reader of related code, as openRelatedCode opens one'])
    expect(await refused({}, { ...reader, commit: 'abc' })).toEqual(['relatedCode: must be a reader of related code, as openRelatedCode opens one'])
    expect(await refused({}, 'a reader')).toEqual(['relatedCode: must be a reader of related code, as openRelatedCode opens one'])
    // The quorum's own option is checked as the quorum is made.
    expect(await issuesOf(() => createQuorum({
      profiles: [securityAsks],
      relatedCode: 'yes' as unknown as boolean,
    }, portsOf([securityAsks])))).toEqual(['relatedCode: must be true or false'])
    // A judgment keeps the checks a review does.
    const { quorum } = quorumOf([securityAsks], {
      quorum: { relatedCode: true },
    })
    expect(await issuesOf(() => quorum.judge({
      diff: DIFF,
      source: SOURCE,
      findings: [
        {
          profile: 'security',
          file: reported.file,
          line: 42,
          category: 'CWE-22',
          summary: 'a claim',
        },
      ],
    }))).toEqual(['relatedCode: is on, and this review was given no reader: pass the one openRelatedCode opens, or turn it off'])
  })

  it('records off with its reason for a diff and for local changes before a first commit, with the switch on and no reader', async () => {
    const off = async (source: ReviewSource): Promise<{ readonly made: Run, readonly start: unknown }> => {
      const made = await run(securityAsks, {
        source,
        quorum: { relatedCode: true },
      })
      const start = made.events.find(event => event.type === 'run:start')
      return { made, start: start?.type === 'run:start' && start.relatedCode }
    }
    for (const [source, reason] of [
      [
        { kind: 'diff' },
        'diff',
      ],
      [
        { kind: 'local', head: null, objectFormat: 'sha1' },
        'no-commit-yet',
      ],
    ] as const) {
      const { made, start } = await off(source)
      expect(made.result.meta.relatedCode).toEqual({ status: 'off', reason })
      expect(start).toEqual({ status: 'off', reason })
      expect(resultSchema.parse(made.result)).toEqual(made.result)
      expect(made.events.some(event => event.type === 'related-code')).toBe(false)
      for (const verdict of made.result.kept) expect(verdict).not.toHaveProperty('relatedCode')
      for (const lens of ['reachability', 'defenses']) expect(blockOf(made.voters[lens].requests[0], 'related-code')).toBeUndefined()
    }
  })

  it('judges a given finding with related code as a review does', async () => {
    const reader = memoryReader(FILES, COMMIT)
    const { quorum, voters, events } = quorumOf([securityAsks], {})
    const result = await quorum.judge({
      diff: DIFF,
      source: SOURCE,
      findings: [
        {
          profile: 'security',
          file: reported.file,
          line: 42,
          category: 'CWE-22',
          summary: reported.summary,
        },
      ],
    }, { relatedCode: reader })
    const [verdict] = result.kept
    expect(verdict.relatedCode?.excerpts.map(excerpt => [excerpt.file, excerpt.start, excerpt.end])).toEqual([
      ['src/lib/paths.ts', 9, 14],
      ['src/api/routes.ts', 24, 31],
    ])
    expect(blockOf(voters.defenses.requests[0], 'related-code')).toContain('src/lib/paths.ts:9-14, the definition of safeJoin')
    expect(result.meta.judged).toEqual({ findings: 1 })
    expect(result.meta.relatedCode).toMatchObject({
      status: 'on',
      commit: COMMIT,
      findings: 1,
      given: 1,
      excerpts: 2,
    })
    expect(events.filter(event => event.type === 'related-code')).toHaveLength(1)
  })

  const WARNING = 'relatedCode: is on, and no lens of the quorum\'s profiles asks for related code: set relatedCode on a lens'

  it('warns once when the switch is on and no lens asks', () => {
    const warnings = (profiles: readonly Profile[], relatedCode: boolean): readonly string[] => createQuorum({ profiles, relatedCode }, portsOf(profiles)).warnings
    // `best-practices` flags none of its lenses, and neither does the one `style` lens that does not ask.
    const plain: Profile = {
      ...style,
      id: 'plain',
      lenses: [style.lenses[0]],
    }
    expect(warnings([bestPracticesProfile, plain], true).filter(warning => warning.startsWith('relatedCode'))).toEqual([WARNING])
    // A lens that asks, anywhere in the quorum, is enough; with the switch off, flags or none, there is nothing to say.
    expect(warnings([
      bestPracticesProfile,
      securityProfile,
    ], true)).not.toContain(WARNING)
    expect(warnings([bestPracticesProfile, style], true)).not.toContain(WARNING)
    expect(warnings([securityProfile], false)).not.toContain(WARNING)
    expect(warnings([securityAsks], false)).not.toContain(WARNING)
    expect(createQuorum({
      profiles: [securityProfile],
      relatedCode: false,
    }, portsOf([securityProfile])).warnings).toEqual([])
  })

  it('refuses a lens whose relatedCode is no boolean', async () => {
    const bad: Profile = {
      ...style,
      lenses: [
        { ...style.lenses[0], relatedCode: 'yes' as unknown as boolean },
        style.lenses[1],
      ],
    }
    expect(await issuesOf(() => createQuorum({
      profiles: [bad],
    }, portsOf([bad])))).toEqual(['style.lenses.0.relatedCode: must be true or false'])
  })

  it('works one finding\'s related code out as the bench does, with no review', async () => {
    const reader = memoryReader(FILES, COMMIT)
    const input = {
      diff: DIFF,
      source: SOURCE,
      finding: { file: reported.file, line: 42 },
    }
    const picked = await relatedCodeOf(input, { reader })
    expect(picked.excerpts.map(excerpt => excerpt.text.split('\n')[0])).toEqual([
      'src/lib/paths.ts:9-14, the definition of safeJoin',
      'src/api/routes.ts:24-31, a caller of serve',
    ])
    expect(picked.code).toEqual({
      excerpts: picked.excerpts.map(({ text: _text, rows: _rows, ...record }) => record),
      dropped: {
        leftToDiff: 2,
        tooCommon: 0,
        member: 0,
        moreNames: 0,
        pastCap: 0,
        notSource: 0,
        held: 0,
        unreadable: 0,
      },
    })
    expect(picked.held).toEqual(NONE_HELD)
    // The configuration's `exclude` and `send` are the review's: a file left out is no definition, and a row no hunk shows has no cited row.
    const left = await relatedCodeOf(input, {
      reader,
      exclude: ['src/lib/**'],
    })
    expect(left.excerpts.map(excerpt => excerpt.name)).toEqual(['serve'])
    const nowhere = await relatedCodeOf({
      ...input,
      finding: { file: reported.file, line: 10 },
    }, { reader })
    expect(nowhere.code).toMatchObject({ excerpts: [], none: 'no-row' })
  })

  it('works out the pick of a review for the same finding, the sections an exclude leaves out as the review leaves them', async () => {
    // A file the change adds defines `safeJoin` too: the change defines it, unless the exclude leaves that section out, so the picks differ by the exclude.
    const other = diffOf('vendor/other.ts', 1, [
      '+export function safeJoin(base: string): string {',
      '+  return base',
      '+}',
    ])
    const diff = `${DIFF}\n${other}`
    const reader = memoryReader(FILES, COMMIT)
    const finding = { file: reported.file, line: reported.line }
    const picks: string[][] = []
    for (const exclude of [
      undefined,
      ['vendor/**'],
    ]) {
      const picked = await relatedCodeOf({ diff, source: SOURCE, finding }, {
        reader,
        ...exclude === undefined
          ? {}
          : { exclude },
      })
      const reviewed = await run(securityAsks, {
        diff,
        reader,
        quorum: exclude === undefined
          ? {}
          : { exclude },
      })
      // The review records the pick's excerpts and counts, and the excerpts no vote had the room for, which none lacks.
      expect(reviewed.result.kept[0].relatedCode).toEqual({
        excerpts: picked.code.excerpts,
        dropped: { ...picked.code.dropped, overRoom: 0 },
      })
      picks.push(picked.excerpts.map(excerpt => `${excerpt.kind} ${excerpt.name}`))
    }
    expect(picks).toEqual([
      ['caller serve'],
      ['definition safeJoin', 'caller serve'],
    ])
  })

  it('gives a finding none, as stopped, when the interrupt ends its lookup, and rethrows an abort', async () => {
    const memory = memoryReader(FILES, COMMIT)
    const waiting = (started: () => void): RelatedCodeReader => ({
      commit: COMMIT,
      read: memory.read,
      lookup: (_names, signal) => new Promise((_resolve, reject) => {
        started()
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
      }),
    })
    const { quorum } = quorumOf([securityAsks], {})
    const interrupt = new AbortController()
    const stopped = quorum.review({ diff: DIFF, source: SOURCE }, {
      interrupt: interrupt.signal,
      relatedCode: waiting(() => queueMicrotask(() => interrupt.abort())),
    })
    const result = await stopped
    const [verdict] = result.unreviewed
    expect(verdict.relatedCode).toEqual({
      excerpts: [],
      dropped: { ...NONE_DROPPED },
      none: 'stopped',
    })
    expect(verdict.votes.every(lensVote => lensVote.failure?.kind === 'interrupted')).toBe(true)
    // No vote built its request, so none carries a count, and none is over its room.
    for (const lensVote of verdict.votes) expect(lensVote).not.toHaveProperty('relatedCode')
    expect(result.meta.relatedCode).toMatchObject({
      dropped: { stopped: 1 },
    })

    const abort = new AbortController()
    const aborted = quorum.review({ diff: DIFF, source: SOURCE }, {
      signal: abort.signal,
      relatedCode: waiting(() => queueMicrotask(() => abort.abort(new Error('cancelled')))),
    })
    await expect(aborted).rejects.toThrow('cancelled')
    // The deadline is a stop as well, on the review's clock.
    const clock = fakeClock()
    const timed = createQuorumWith({
      profiles: [securityAsks],
      reviewTimeoutMs: 1000,
    }, portsOf([securityAsks]), clock)
    const pending = timed.review({ diff: DIFF, source: SOURCE }, {
      relatedCode: waiting(() => queueMicrotask(() => {
        clock.fireNext()
      })),
    })
    const late = await pending
    expect(late.unreviewed[0].relatedCode?.none).toBe('stopped')
  })
})

/** The ports of `profiles`, each lens of each with its own provider that keeps what it is asked. */
function portsOf(profiles: readonly Profile[]): QuorumPorts {
  return {
    profiles: Object.fromEntries(profiles.map(profile => [
      profile.id,
      {
        research: fake('finder', () => findings(reported)),
        voters: Object.fromEntries(profile.lenses.map(lens => [
          lens.id,
          fake(lens.id, () => vote(true)),
        ])),
      },
    ])),
  }
}
