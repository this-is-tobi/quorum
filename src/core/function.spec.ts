import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { bestPracticesProfile } from '../profiles/best-practices.ts'
import { codeReviewProfile } from '../profiles/code-review.ts'
import { accessControlProfile } from '../profiles/access-control.ts'
import { llmAppsProfile } from '../profiles/llm-apps.ts'
import { performanceProfile } from '../profiles/performance.ts'
import { securityProfile } from '../profiles/security.ts'
import { renderReport, REPORT_FORMATS } from '../report/registry.ts'
import { publicView } from '../report/view.ts'
import { flagged, memoryReader } from '../testing/related.ts'
import { splitDiff } from './diff.ts'
import type { CompletionRequest, Provider, QuorumPorts, ReplyStore } from './ports.ts'
import { createQuorum } from './quorum.ts'
import { FUNCTION_NAME, FUNCTION_TEXT_CUT_BYTES, functionName, functionOf, rowsAround } from './related.ts'
import type { Profile, QuorumOptions, QuorumResult, RelatedCodeReader, ReviewInput, ReviewSource, ScannerReport, Verdict } from './types.ts'

const COMMIT = 'c'.repeat(40)
const SOURCE: ReviewSource = {
  kind: 'range',
  base: 'a'.repeat(40),
  mergeBase: COMMIT,
  head: 'b'.repeat(40),
  objectFormat: 'sha1',
}
const PATHS_SOURCE: ReviewSource = {
  kind: 'paths',
  commit: COMMIT,
  paths: ['src'],
  skips: true,
  objectFormat: 'sha1',
}

const lines = (...rows: readonly string[]): string => `${rows.join('\n')}\n`

/** A one-hunk diff of `path`, whose `rows` carry their markers and begin at line `start`; `text` is the function text git writes after the hunk's `@@`. */
function diffOf(path: string, start: number, rows: readonly string[], text = ''): string {
  const old = rows.filter(row => !row.startsWith('+')).length
  const next = rows.filter(row => !row.startsWith('-')).length
  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${start},${old} +${start},${next} @@${text}`,
    ...rows,
  ].join('\n')
}

/** A new file, every row of which is added: what a path review reads. */
function addedFile(path: string, rows: readonly string[]): string {
  return [
    `diff --git a/${path} b/${path}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${path}`,
    `@@ -0,0 +1,${rows.length} @@`,
    ...rows.map(row => `+${row}`),
  ].join('\n')
}

const READ = '  const data = await readFile(safeJoin(uploads, request.name))'
const SEND = '  const sent = await deliver(request, data)'
const FINISH = '  const done = await finish(request, sent)'

/** A change to `serveUpload`: its added rows are lines 42, 43 and 44 of `src/api/files.ts`. */
const SERVE = diffOf('src/api/files.ts', 40, [
  ' async function serveUpload(request) {',
  '   const uploads = config.uploads',
  `+${READ}`,
  `+${SEND}`,
  `+${FINISH}`,
  '   return respond(request, done)',
])

const FILES: Readonly<Record<string, string>> = {
  'src/lib/paths.ts': lines('export function safeJoin(base: string, name: string): string {', '  return base + name', '}'),
  'src/api/routes.ts': lines('export function register(app: App): void {', '  app.get(\'/files\', request => serveUpload(request))', '}'),
  'src/api/files.ts': lines('async function serveUpload(request) {', '  const uploads = config.uploads', '  return respond(data)'),
}

const vote = (keep: boolean, reasoning = 'r'): string => JSON.stringify({ keep, reasoning })
const findings = (...items: unknown[]): string => JSON.stringify({ findings: items })

/** The three findings of `SERVE`, one for each of its added rows. */
const IN_SERVE = [
  {
    file: 'src/api/files.ts',
    line: 42,
    category: 'CWE-22',
    quote: READ.trim(),
    summary: 'the name reaches the file system unchecked',
  },
  {
    file: 'src/api/files.ts',
    line: 43,
    category: 'CWE-23',
    quote: SEND.trim(),
    summary: 'the data is sent as it was read',
  },
  {
    file: 'src/api/files.ts',
    line: 44,
    category: 'CWE-36',
    quote: FINISH.trim(),
    summary: 'the transfer ends without a check',
  },
]

interface Fake extends Provider {
  readonly requests: CompletionRequest[]
}

/** A provider that answers from the request, which may throw, and records every request it receives. */
function fake(id: string, answer: (request: CompletionRequest) => string): Fake {
  const requests: CompletionRequest[] = []
  return {
    id,
    model: `${id}-model`,
    requests,
    async complete(request) {
      requests.push(request)
      return {
        text: answer(request),
        model: `${id}-model`,
      }
    },
  }
}

/** The finder's finding for a profile: one that lists review rules cites the first, as its six fields ask. */
function reportedFor(profile: Profile, changes: Partial<(typeof IN_SERVE)[number]> = {}): Record<string, unknown> {
  return {
    ...IN_SERVE[0],
    ...changes,
    ...profile.rules === undefined || profile.rules.length === 0
      ? {}
      : { rule: profile.rules[0].id },
  }
}

interface Run {
  readonly result: QuorumResult
  readonly finders: Readonly<Record<string, Fake>>
  readonly voters: Readonly<Record<string, Fake>>
}

interface RunOptions {
  readonly diff?: string
  readonly source?: ReviewSource
  readonly reader?: RelatedCodeReader
  readonly store?: ReplyStore
  /** What each finder reports, by profile id: the finding of line 42 unless it says otherwise. */
  readonly found?: (profile: Profile) => readonly unknown[]
  readonly quorum?: Omit<QuorumOptions, 'profiles'>
  /** What each voter says, by the lens it judges as: every vote keeps unless it says otherwise. */
  readonly answer?: (request: CompletionRequest, lens: string) => string
  readonly input?: Partial<ReviewInput>
}

async function run(profiles: Profile | readonly Profile[], options: RunOptions = {}): Promise<Run> {
  const list: readonly Profile[] = Array.isArray(profiles)
    ? profiles
    : [profiles as Profile]
  const finders: Record<string, Fake> = {}
  const voters: Record<string, Fake> = {}
  const ports: QuorumPorts = {
    profiles: Object.fromEntries(list.map((profile) => {
      finders[profile.id] = fake(`${profile.id}-finder`, () => findings(...options.found?.(profile) ?? [
        reportedFor(profile),
      ]))
      return [
        profile.id,
        {
          research: finders[profile.id],
          voters: Object.fromEntries(profile.lenses.map((lens) => {
            voters[lens.id] = fake(`${profile.id}-${lens.id}`, request => options.answer?.(request, lens.id) ?? vote(true))
            return [lens.id, voters[lens.id]]
          })),
        },
      ]
    })),
  }
  const result = await createQuorum({ ...options.quorum, profiles: list }, ports).review({
    diff: options.diff ?? SERVE,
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
  return { result, finders, voters }
}

function everyVerdict(result: QuorumResult): Verdict[] {
  return [
    ...result.kept,
    ...result.discarded,
    ...result.unreviewed,
  ]
}

/** The line a vote request's claim cites. */
const lineOf = (request: CompletionRequest): number => Number(/^Finding: \S+:(\d+) /m.exec(request.messages[0].content)?.[1])

/**
 * The votes that put the three findings of `IN_SERVE` in each list of a security review: the first is kept by every lens, the second
 * rejected by every lens, and the third kept by one while the other two fail, which leaves it undecided.
 */
function splitVotes(request: CompletionRequest, lens: string): string {
  const line = lineOf(request)
  if (line === 42) return vote(true)
  if (line === 43) return vote(false)
  if (lens === 'reachability') return vote(true)
  throw new Error('endpoint down')
}

/** A review whose three findings land in `kept`, `discarded` and `unreviewed`, one each. */
async function serveReview(options: RunOptions = {}): Promise<Run> {
  return run(securityProfile, {
    found: () => IN_SERVE,
    answer: splitVotes,
    ...options,
  })
}

/** The verdict of a review of one finding, line 3 of a one-hunk diff of `path` whose `@@` line ends with `text`, the function text a diff tool writes. */
async function reviewedUnder(path: string, text: string): Promise<Verdict> {
  const body = '  const first = await readFile(request.name)'
  const { result } = await run(securityProfile, {
    diff: diffOf(path, 2, [` ${body}`, `+${body}`, ' }'], ` ${text}`),
    found: () => [
      {
        ...IN_SERVE[0],
        file: path,
        line: 3,
        quote: body.trim(),
      },
    ],
  })
  return result.kept[0]
}

/** `value` as a person's program reads it back from the JSON a review wrote. */
const saved = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

/** The verdicts of a result or a view, less `function`, the key a reader that does not know it never meets. */
function withoutFunction<T extends { readonly kept: readonly object[], readonly discarded: readonly object[], readonly unreviewed: readonly object[] }>(value: T): T {
  const copy = structuredClone(value)
  for (const verdict of [
    ...copy.kept,
    ...copy.discarded,
    ...copy.unreviewed,
  ]) delete (verdict as { function?: string }).function
  return copy
}

const style: Profile = {
  id: 'style',
  prompts: { research: 'Find style issues.', vote: 'Judge {{lens.id}} as one of {{panel.size}}: {{lens.question}}' },
  lenses: [
    { id: 'naming', question: 'Is the name wrong?' },
    { id: 'layout', question: 'Is the layout wrong?', relatedCode: true },
  ],
  policy: { high: 'unanimous', medium: 'off', low: 'off' },
}

describe('a verdict\'s function', () => {
  it('records the function around the cited row in every verdict, kept, discarded and unreviewed', async () => {
    const { result } = await serveReview()
    expect(result.kept.map(verdict => verdict.line)).toEqual([42])
    expect(result.discarded.map(verdict => verdict.line)).toEqual([43])
    expect(result.unreviewed.map(verdict => verdict.line)).toEqual([44])
    for (const verdict of everyVerdict(result)) {
      expect(verdict.function).toBe('serveUpload')
      // It follows the finding's last field and precedes the votes' count, in the result's JSON as in the object.
      for (const keys of [
        Object.keys(saved(verdict)),
        Object.keys(verdict),
      ]) {
        expect(keys.slice(keys.indexOf('foundBy'), keys.indexOf('keptVotes') + 1)).toEqual(['foundBy', 'function', 'keptVotes'])
      }
    }
  })

  it.each<[string, Profile]>([
    ['security', securityProfile],
    ['code-review', codeReviewProfile],
    ['best-practices', bestPracticesProfile],
    ['performance', performanceProfile],
    ['access-control', accessControlProfile],
    ['llm-apps', llmAppsProfile],
    ['a profile of the user\'s', style],
    [
      'a copy of security under another id',
      { ...securityProfile, id: 'team' },
    ],
  ])('names the function for every verdict of %s', async (_label, profile) => {
    const { result } = await run(profile)
    const verdicts = everyVerdict(result)
    expect(verdicts).toHaveLength(1)
    expect(verdicts[0].profile).toBe(profile.id)
    expect(verdicts[0].function).toBe('serveUpload')
  })

  it('records none for top-level code, a file the table does not know, a file-level scanner candidate and a deletion-only hunk', async () => {
    const diff = [
      SERVE,
      addedFile('src/api/config.ts', ['export const limit = compute(10)', 'export const label = name(\'upload\')']),
      addedFile('notes/changelog.txt', ['uploads are served from the files directory', 'a name is joined below it']),
      'diff --git a/src/api/old.ts b/src/api/old.ts',
      '--- a/src/api/old.ts',
      '+++ b/src/api/old.ts',
      '@@ -10,2 +9,0 @@',
      '-const stale = 1',
      '-const gone = 2',
    ].join('\n')
    const report: ScannerReport = {
      format: 'sarif',
      profile: 'security',
      scanner: 'Semgrep',
      problems: [],
      skipped: 0,
      unreadable: 0,
      issues: [
        {
          path: 'src/api/files.ts',
          line: 0,
          scanner: 'Semgrep',
          ruleId: 'js.path-join-of-input',
          ruleText: 'A path built from input lets the input choose the file.',
          message: 'a path is built from input',
          level: 'warning',
        },
      ],
    }
    const found = (file: string, line: number, quote: string, category: string): Record<string, unknown> => ({
      file,
      line,
      category,
      quote,
      summary: `a claim about ${file}`,
    })
    const { result } = await run(securityProfile, {
      diff,
      found: () => [
        found('src/api/files.ts', 42, READ.trim(), 'CWE-22'),
        found('src/api/config.ts', 1, 'export const limit = compute(10)', 'CWE-1'),
        found('notes/changelog.txt', 1, 'uploads are served from the files directory', 'CWE-2'),
        found('src/api/old.ts', 9, 'const stale = 1', 'CWE-3'),
      ],
      input: {
        context: {
          reports: [report],
        },
      },
    })
    const byFile = (file: string): Verdict[] => result.kept.filter(verdict => verdict.file === file)
    const [named] = byFile('src/api/files.ts').filter(verdict => verdict.foundBy.kind === 'model')
    const candidate = byFile('src/api/files.ts').find(verdict => verdict.foundBy.kind === 'scanner')
    expect(named.function).toBe('serveUpload')
    expect(candidate?.foundBy).toMatchObject({ kind: 'scanner', fileLevel: true })
    expect(result.kept).toHaveLength(5)
    for (const verdict of result.kept.filter(each => each !== named)) {
      expect(verdict, `${verdict.file}:${verdict.line}`).not.toHaveProperty('function')
      expect(Object.keys(verdict)).not.toContain('function')
      expect(JSON.stringify(verdict)).not.toContain('"function"')
    }
  })

  it('names the function of a test file, which related code never reads', async () => {
    const diff = diffOf('test/files.test.ts', 10, [
      ' async function checkUpload(request) {',
      '   const uploads = config.uploads',
      `+${READ}`,
      '   return respond(data)',
    ])
    const { result } = await run(flagged(securityProfile, 'reachability', 'defenses'), {
      diff,
      reader: memoryReader({
        ...FILES,
        'test/files.test.ts': lines('// a test'),
      }, COMMIT),
      found: () => [
        {
          ...IN_SERVE[0],
          file: 'test/files.test.ts',
          line: 12,
        },
      ],
    })
    const [verdict] = result.kept
    expect(verdict.function).toBe('checkUpload')
    expect(verdict.relatedCode).toMatchObject({ excerpts: [], none: 'cited-file' })
  })

  it('reads a path review\'s whole section, and a change review\'s hunk then its @@ line', async () => {
    const rows = [
      'export async function serveUpload(request) {',
      '  const uploads = config.uploads',
      READ,
      '  return respond(data)',
      '}',
    ]
    const found = (): unknown[] => [
      {
        ...IN_SERVE[0],
        file: 'src/api/uploads.ts',
        line: 3,
        quote: READ.trim(),
      },
    ]
    // The whole section is the path review's rows, so a header in an earlier hunk of the file is among them; a change review reads the cited hunk alone.
    const split = [
      'diff --git a/src/api/uploads.ts b/src/api/uploads.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/api/uploads.ts',
      '@@ -0,0 +1,2 @@',
      ...rows.slice(0, 2).map(row => `+${row}`),
      '@@ -0,0 +3,3 @@',
      ...rows.slice(2).map(row => `+${row}`),
    ].join('\n')
    const paths = await run(securityProfile, { diff: split, source: PATHS_SOURCE, found })
    expect(paths.result.kept[0].function).toBe('serveUpload')
    const alone = await run(securityProfile, { diff: split, found })
    expect(alone.result.kept[0]).not.toHaveProperty('function')
    // A change review's hunk starts below the header, which only the `@@` line's function text names.
    const hunk = [` ${rows[1]}`, `+${READ}`, ` ${rows[3]}`]
    const named = await run(securityProfile, {
      diff: diffOf('src/api/uploads.ts', 2, hunk, ` ${rows[0]}`),
      found,
    })
    expect(named.result.kept[0].function).toBe('serveUpload')
    const unnamed = await run(securityProfile, {
      diff: diffOf('src/api/uploads.ts', 2, hunk),
      found,
    })
    expect(unnamed.result.kept[0]).not.toHaveProperty('function')
  })

  describe('of a row that only closes a block', () => {
    /** The function of line `line` of a hunk that begins at line 1, with the function text its `@@` line carries. */
    const functionAt = (path: string, rows: readonly string[], line: number, text = ''): string | undefined =>
      functionOf(splitDiff(diffOf(path, 1, rows.map(row => `+${row}`), text)), {
        file: path,
        line,
        foundBy: { kind: 'model' },
      }, 'change')

    it.each([
      [
        'the brace that ends a top-level function',
        'a.ts',
        ['export function findUser(request) {', '  return db.query(request)', '}'],
        3,
        'findUser',
      ],
      [
        'the brace that ends a method, not the function around its class',
        'a.ts',
        [
          'function makeStore() {',
          '  return class {',
          '    async load(id) {',
          '      return id',
          '    }',
          '  }',
          '}',
        ],
        5,
        'load',
      ],
      [
        'the brace that ends a function after a block of its own',
        'a.ts',
        [
          'function findUser(request) {',
          '  if (request) {',
          '    return request',
          '  }',
          '}',
        ],
        5,
        'findUser',
      ],
      [
        'a brace alone that opens a body',
        'a.cs',
        [
          'public Response ServeUpload(Request request)',
          '{',
          '    return Send(request);',
          '}',
        ],
        2,
        'ServeUpload',
      ],
      [
        'the brace that ends a body opened by a brace alone',
        'a.cs',
        [
          'public Response ServeUpload(Request request)',
          '{',
          '    return Send(request);',
          '}',
        ],
        4,
        'ServeUpload',
      ],
      [
        'an `end`',
        'a.rb',
        ['def serve_upload(request)', '  send(request)', 'end'],
        3,
        'serve_upload',
      ],
    ] as const)('names the function of %s', (_name, path, rows, line, expected) => {
      expect(functionAt(path, rows, line)).toBe(expected)
    })

    it('names the function of the @@ line for a brace whose opening row is above the hunk', () => {
      expect(functionAt('a.ts', ['  return db.query(request)', '}'], 2, ' export function findUser(request) {')).toBe('findUser')
    })

    it.each([
      [
        'the brace that ends a top-level object',
        [
          'function findUser(request) {',
          '  return request',
          '}',
          'const LIMITS = {',
          '  rows: 10,',
          '}',
        ],
        6,
      ],
      [
        'the brace that ends a class',
        [
          'class Store {',
          '  load(id) {',
          '    return id',
          '  }',
          '}',
        ],
        5,
      ],
      [
        'a top-level row after a function',
        [
          'function findUser(request) {',
          '  return request',
          '}',
          'start()',
        ],
        4,
      ],
    ] as const)('names none for %s', (_name, rows, line) => {
      expect(functionAt('a.ts', rows, line)).toBeUndefined()
    })

    it('keeps the function around a block inside it', () => {
      expect(functionAt('a.ts', [
        'function findUser(request) {',
        '  if (request) {',
        '    return request',
        '  }',
        '}',
      ], 4)).toBe('findUser')
    })

    it('leaves the name related code looks up as it was', () => {
      const rows = ['export function findUser(request) {', '  return db.query(request)', '}']
      const cited = rowsAround(splitDiff(diffOf('a.ts', 1, rows.map(row => `+${row}`))), {
        file: 'a.ts',
        line: 3,
        foundBy: { kind: 'model' },
      }, 'change')
      expect(typeof cited === 'string'
        ? cited
        : functionName(cited)).toBeUndefined()
    })
  })

  it('leaves function out for a name over 64 characters, and writes only names FUNCTION_NAME holds', async () => {
    const long = 'n'.repeat(64)
    const longer = 'n'.repeat(65)
    const body = '  const first = await readFile(request.name)'
    const { result } = await run(securityProfile, {
      diff: addedFile('src/api/names.ts', [
        `async function ${long}(request) {`,
        body,
        '}',
        `async function ${longer}(request) {`,
        body,
        '}',
      ]),
      found: () => [
        {
          ...IN_SERVE[0],
          file: 'src/api/names.ts',
          line: 2,
          quote: body.trim(),
        },
        {
          ...IN_SERVE[1],
          file: 'src/api/names.ts',
          line: 5,
          quote: body.trim(),
        },
      ],
    })
    expect(result.kept.map(verdict => verdict.function)).toEqual([long, undefined])
    expect(result.kept[1]).not.toHaveProperty('function')
    for (const verdict of result.kept) expect(verdict.function === undefined || FUNCTION_NAME.test(verdict.function)).toBe(true)

    // Every language of the table names its functions with letters, digits, `_` and `$` alone, so a name a verdict holds is one the pattern holds.
    const body2 = '    run(request)'
    for (const [path, header, name] of [
      ['a.ts', 'export function $handler(request) {', '$handler'],
      ['a.js', 'const make_Upload = (request) => {', 'make_Upload'],
      ['a.py', 'def serve_upload(request):', 'serve_upload'],
      ['a.go', 'func (s *Server) ServeUpload(request Request) {', 'ServeUpload'],
      ['a.php', 'function serveUpload($request) {', 'serveUpload'],
      ['a.rb', 'def serve_upload(request)', 'serve_upload'],
      ['a.rs', 'pub fn serve_upload(request: Request) {', 'serve_upload'],
      ['a.java', 'public Response serveUpload(Request request) {', 'serveUpload'],
      ['a.cs', 'public Response ServeUpload(Request request) {', 'ServeUpload'],
    ] as const) {
      const sections = splitDiff(addedFile(path, [header, body2]))
      const found = functionOf(sections, {
        file: path,
        line: 2,
        foundBy: { kind: 'model' },
      }, 'change')
      expect(found, path).toBe(name)
      expect(FUNCTION_NAME.test(found as string), path).toBe(true)
    }
  })

  it('leaves function out when the name read is the start of a longer identifier', async () => {
    const accent = String.fromCharCode(0xE9)
    const body = '  const first = await readFile(request.name)'
    const { result } = await run(securityProfile, {
      diff: addedFile('src/api/names.ts', [
        `export function caf${accent}_handler(request) {`,
        body,
        '}',
        'export function serveUpload(request) {',
        body,
        '}',
      ]),
      found: () => [
        {
          ...IN_SERVE[0],
          file: 'src/api/names.ts',
          line: 2,
          quote: body.trim(),
        },
        {
          ...IN_SERVE[1],
          file: 'src/api/names.ts',
          line: 5,
          quote: body.trim(),
        },
      ],
    })
    expect(result.kept.map(verdict => verdict.function)).toEqual([undefined, 'serveUpload'])
    expect(result.kept[0]).not.toHaveProperty('function')

    // A character that continues an identifier, whichever it is: a letter, a mark, an ideograph, a Greek letter, `$`, and a replacement character a cut left.
    const continued = [0xE9, 0x301, 0x4E2D, 0x3B1, 0xFFFD].map(point => String.fromCodePoint(point))
    for (const [path, header] of [
      ['a.ts', 'export function handle'],
      ['a.rs', 'pub fn handle'],
      ['a.rb', '  def handle'],
    ] as const) {
      // TypeScript takes `$` into a name, so a `$` goes on one there.
      for (const next of path === 'a.ts'
        ? continued
        : [
            ...continued,
            '$',
            ...path === 'a.rb'
              ? ['?', '!', '=', '.']
              : [],
          ]) {
        const sections = splitDiff(addedFile(path, [`${header}${next}x`, '    run(request)']))
        const found = functionOf(sections, {
          file: path,
          line: 2,
          foundBy: { kind: 'model' },
        }, 'change')
        expect(found, `${path} ${next.codePointAt(0)?.toString(16)}`).toBeUndefined()
      }
    }

    // A name followed by what ends a name keeps working: a parenthesis, white space, a colon, a brace, an angle bracket or the end of the row.
    for (const [path, header, name] of [
      ['a.ts', 'export function serveUpload(request) {', 'serveUpload'],
      ['a.ts', 'export function serveUpload (request) {', 'serveUpload'],
      ['a.ts', 'export function serveUpload<T>(request: T) {', 'serveUpload'],
      ['a.rs', 'pub fn serve_upload<T>(request: T) {', 'serve_upload'],
      ['a.rb', 'def serve_upload', 'serve_upload'],
      ['a.rb', 'def serve_upload ', 'serve_upload'],
    ] as const) {
      const sections = splitDiff(addedFile(path, [header, '    run(request)']))
      const found = functionOf(sections, {
        file: path,
        line: 2,
        foundBy: { kind: 'model' },
      }, 'change')
      expect(found, header).toBe(name)
    }
  })

  it('leaves function out for a name that ends a hunk text of 40 bytes or more, which the diff tool may have cut', async () => {
    // Mercurial's git-style diffs cut the text at 40 bytes and git at 80: the shortest cut of a known tool is the bound, whatever tool wrote the diff.
    expect(FUNCTION_TEXT_CUT_BYTES).toBe(40)
    const prefix = 'export function '
    // Git: 70 characters of name, of which git kept 64: the text is the 80 bytes git writes, and the name is its prefix.
    const git = `${prefix}${'n'.repeat(80 - prefix.length)}`
    expect(git).toHaveLength(80)
    expect(await reviewedUnder('src/api/names.ts', git)).not.toHaveProperty('function')
    // Mercurial: `handleIncomingUploadRequestFromOutside` cut to the 40 bytes it writes.
    const mercurial = 'export async function handleIncomingUplo'
    expect(mercurial).toHaveLength(40)
    expect(await reviewedUnder('src/api/names.ts', mercurial)).not.toHaveProperty('function')
    // A text between the two, a byte short of git's, is refused as well: no tool is known to cut there, but none says it did not.
    const between = `${prefix}${'n'.repeat(79 - prefix.length)}`
    expect(between).toHaveLength(79)
    expect(await reviewedUnder('src/api/names.ts', between)).not.toHaveProperty('function')
    // A text one byte short of the shortest cut was not cut by a known tool, so the name that ends it is whole.
    const whole = `${prefix}${'n'.repeat(39 - prefix.length)}`
    expect(whole).toHaveLength(39)
    expect((await reviewedUnder('src/api/names.ts', whole)).function).toBe('n'.repeat(23))
    // Ruby's `def handle_request` ends the text with a whole name, and names it.
    expect((await reviewedUnder('src/api/handler.rb', 'def handle_request')).function).toBe('handle_request')
    // A name that stands before the end of a full text is whole: the cut fell after it, whichever tool cut.
    for (const bytes of [40, 80]) {
      const signature = `${prefix}serveUpload(${'a'.repeat(bytes - prefix.length - 'serveUpload('.length)}`
      expect(signature).toHaveLength(bytes)
      expect((await reviewedUnder('src/api/names.ts', signature)).function, `${bytes}`).toBe('serveUpload')
    }
  })

  it('leaves function out for a Ruby method whose name ends in ?, ! or =, or that is defined on a receiver, which the header pattern stops before, and names the rest', async () => {
    const named = (header: string, line = 2): string | undefined => functionOf(splitDiff(addedFile('a.rb', [header, '    run(request)'])), {
      file: 'a.rb',
      line,
      foundBy: { kind: 'model' },
    }, 'change')
    // A predicate, a bang method and a setter, on an instance or on `self`: the name goes on past the one the pattern reads. So does the receiver
    // of a method defined on an object or a class, whose `.` follows the capture: `config` and `Foo` are no function.
    for (const header of [
      'def authorized?(user)',
      'def authorized?',
      'def save!',
      'def name=(value)',
      'def self.admin?',
      'def self.reset!',
      'def self.name=(value)',
      '  def valid?',
      'def config.load',
      'def config.load(path)',
      'def Foo.build',
    ]) expect(named(header), header).toBeUndefined()
    // A method with no suffix, an endless method, whose name a space ends, and one with parameters keep their names.
    expect(named('def save')).toBe('save')
    expect(named('def self.build')).toBe('build')
    expect(named('def self.load')).toBe('load')
    expect(named('def save (user)')).toBe('save')
    expect(named('def full_name = first_name', 1)).toBe('full_name')
    expect(named('def full_name() = first_name', 1)).toBe('full_name')
    // The same from the function text of a `@@` line, where the method's header ends the text.
    for (const text of [
      'def authorized?(user)',
      'def save!',
      'def name=(value)',
      'def self.admin?',
      'def config.load',
      'def Foo.build',
    ]) expect(await reviewedUnder('src/api/handler.rb', text), text).not.toHaveProperty('function')
    expect((await reviewedUnder('src/api/handler.rb', 'def save')).function).toBe('save')
    expect((await reviewedUnder('src/api/handler.rb', 'def self.load')).function).toBe('load')
    // The suffix is Ruby's alone: after a name in another language, a `?` that marks an optional property or an `=` that assigns ends the name.
    for (const [path, header, name] of [
      ['a.js', 'const makeUpload=(request) => {', 'makeUpload'],
      ['a.ts', '  handler?: (request) => void', 'handler'],
    ] as const) {
      const sections = splitDiff(addedFile(path, [header, '    run(request)']))
      expect(functionOf(sections, {
        file: path,
        line: 2,
        foundBy: { kind: 'model' },
      }, 'change'), path).toBe(name)
    }
  })

  it('gives the same function with related code on and off', async () => {
    const asking = flagged(securityProfile, 'reachability', 'defenses')
    const options = {
      found: () => IN_SERVE,
      answer: splitVotes,
    }
    const off = await run(asking, options)
    const given = await run(asking, {
      ...options,
      reader: memoryReader(FILES, COMMIT),
    })
    // The switch on over a diff, which names no commit to read: related code is off, with its reason.
    const switched = await run(asking, {
      ...options,
      source: { kind: 'diff' },
      quorum: { relatedCode: true },
    })
    const named = (made: Run): Array<[number, string | undefined]> => everyVerdict(made.result).map(verdict => [verdict.line, verdict.function])
    expect(named(off)).toEqual([
      [42, 'serveUpload'],
      [43, 'serveUpload'],
      [44, 'serveUpload'],
    ])
    expect(named(given)).toEqual(named(off))
    expect(named(switched)).toEqual(named(off))
    expect(given.result.meta.relatedCode).toMatchObject({ status: 'on' })
    expect(switched.result.meta.relatedCode).toEqual({ status: 'off', reason: 'diff' })
    expect(off.result.meta).not.toHaveProperty('relatedCode')
  })

  it('names the function of a judgment\'s verdicts as a review\'s', async () => {
    const voter = fake('voter', () => vote(true))
    const quorum = createQuorum({
      profiles: [securityProfile],
    }, {
      profiles: {
        security: {
          research: fake('finder', () => findings()),
          voters: Object.fromEntries(securityProfile.lenses.map(lens => [lens.id, voter])),
        },
      },
    })
    const given = {
      profile: 'security',
      file: 'src/api/files.ts',
      line: 42,
      category: 'CWE-22',
      summary: 'the name reaches the file system unchecked',
    }
    const judged = await quorum.judge({
      diff: SERVE,
      source: SOURCE,
      findings: [given],
    })
    expect(judged.kept.map(verdict => verdict.function)).toEqual(['serveUpload'])
    expect((await run(securityProfile)).result.kept[0].id).toBe(judged.kept[0].id)
  })

  it('keeps every request digest, store key and fingerprint of a review', async () => {
    const keyOf = (role: 'research' | 'vote', digest: string, sent: CompletionRequest): string => createHash('sha256').update(JSON.stringify([
      role,
      digest,
      sent.replyTokens ?? null,
      sent.thinking ?? null,
      sent.structuredOutput ?? null,
    ])).digest('hex')
    /** A review kept in a store, and the keys its calls were looked up under. */
    async function keysOf(options: RunOptions): Promise<{ readonly keys: string[], readonly made: Run }> {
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
      const made = await run(securityProfile, { ...options, store })
      return { keys, made }
    }
    // The two pins of the security profile, over the diff they are pinned on.
    const pinned = await keysOf({
      diff: 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -0,0 +1 @@\n+exec(cmd)\n',
      source: { kind: 'diff' },
      found: () => [
        {
          file: 'a.js',
          line: 1,
          category: 'CWE-78',
          quote: 'exec(cmd)',
          summary: 'command injection',
        },
      ],
    })
    expect(pinned.keys).toHaveLength(4)
    expect(pinned.keys).toContain(keyOf('research', '9332a0a8136fce260d587532024e35f86770b01eca89c4fbf8f5467d327ea63f', pinned.made.finders.security.requests[0]))
    expect(pinned.keys).toContain(keyOf('vote', 'fe469cddd24059068c2f23e261a56dce57d0d262ba03bb18040463909015542d', pinned.made.voters.reachability.requests[0]))
    // A review whose verdicts hold a function: the keys of every call, and each verdict's id and fingerprint, are what the review wrote before the field.
    const served = await keysOf({
      found: () => IN_SERVE,
      answer: splitVotes,
    })
    expect(createHash('sha256').update(served.keys.toSorted().join('\n')).digest('hex')).toBe('83d321e29112d53d7681c7712254855fd32da6967510294f94938807dfb0aa4b')
    expect(everyVerdict(served.made.result).map(verdict => [verdict.id, verdict.fingerprint])).toEqual([
      ['1680cb3de0bf', '7d859c4058300fb6:1'],
      ['0c19b053d3a5', 'c55b008a22ef9f6d:1'],
      ['0ff3cf9f9022', 'f16cbfd50cba2b20:1'],
    ])
  })

  it('keeps function in the public view, and prints nothing of it in the text report, Markdown or SARIF', async () => {
    const { result } = await serveReview()
    const view = publicView(result)
    const withFunction = [
      ...view.kept,
      ...view.unreviewed,
    ]
    expect(withFunction).toHaveLength(2)
    for (const verdict of withFunction) expect(verdict.function).toBe('serveUpload')
    expect(JSON.parse(renderReport(view, { format: 'json' })).kept[0].function).toBe('serveUpload')
    expect(JSON.parse(renderReport(result, { format: 'json' })).discarded[0].function).toBe('serveUpload')
    // Each other format of a result, and of its view, is byte for byte the format of the same result with no function.
    for (const format of REPORT_FORMATS.filter(format => format !== 'json')) {
      const written = renderReport(result, { format })
      expect(written, format).toBe(renderReport(withoutFunction(result), { format }))
      expect(renderReport(view, { format }), format).toBe(renderReport(withoutFunction(view), { format }))
    }
  })
})
