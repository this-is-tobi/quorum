import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createQuorum } from '../core/quorum.ts'
import type { CompletionRequest, Provider } from '../core/ports.ts'
import type { Profile, QuorumResult, RelatedCodeReader, ReviewSource } from '../core/types.ts'
import { fakeCredential } from '../testing/credentials.ts'
import { buildRepository } from '../testing/repository.ts'
import type { BuiltRepository } from '../testing/repository.ts'
import { openRelatedCode } from './related.ts'

const GITLINK_TARGET = '1'.repeat(40)
const lines = (...rows: readonly string[]): string => `${rows.join('\n')}\n`

const PATHS_FILE = lines(
  'import { resolve } from \'node:path\'',
  '',
  'export function safeJoin(base: string, name: string): string {',
  '  // validated upstream: a name never climbs out',
  '  const full = resolve(base, name)',
  '  return full',
  '}',
)
const KEYS_FILE = lines(
  'export function loadKey(): string {',
  `  return '${fakeCredential('aws-key')}'`,
  '}',
)
/** A file of the shape of a pointer to a large file, which holds no code. */
const POINTER_FILE = lines(
  'version https://git-lfs.github.com/spec/v1',
  `oid sha256:${'a1'.repeat(32)}`,
  'size 12345',
)
/** A definition whose body is one minified row. */
const PACKED_FILE = lines(
  'export function packed(input: string): string {',
  `  return input + '${'x'.repeat(1200)}'`,
  '}',
)
const BREAK_FILE = lines(
  'export function lineBreak(): number {',
  '  return 1',
  '}',
)
const ROUTES_FILE = lines(
  'import * as files from \'./files.ts\'',
  '',
  'export function register(app: App): void {',
  '  app.get(\'/files\', (request) => {',
  '    // the handler answers',
  '    return files.serve(request)',
  '  })',
  '}',
)
const FILES_BASE = lines(
  'export async function serve(request: Request): Promise<string> {',
  '  return \'\'',
  '}',
  '',
  'export function other(): number {',
  '  return 1',
  '}',
)
const HOSTILE_ROW = '  return emit(safeJoin(root), common(root), loadKey(root), lineBreak(), packed(root), ruleHelper(root))'
const RENAMES_ROW = '  return renamedName(linkedName(), goneName())'
const FILES_HEAD = FILES_BASE.replace('  return \'\'', HOSTILE_ROW).replace('  return 1', RENAMES_ROW)
const defines = (name: string): string => lines(`export function ${name}(): number {`, '  return 1', '}')
const PAGE_FILE = lines(
  'export function pageHelper(input: string): string {',
  '  return input',
  '}',
  '',
  'export function render(input: string): string {',
  '  return routeHelper(pageHelper(input))',
  '}',
)
const ROUTER_FILE = lines(
  'export function routeHelper(input: string): string {',
  '  return input',
  '}',
)

let built: BuiltRepository
/** The merge base the reviews read at, the commit that changes files, and the diff of the change. */
let first: string
let second: string
let changeDiff: string

const git = (...args: string[]): string => built.git(built.top, ...args)
function write(path: string, text: string): void {
  mkdirSync(dirname(join(built.top, path)), { recursive: true })
  writeFileSync(join(built.top, path), text)
}

beforeAll(() => {
  built = buildRepository([
    {
      'src/lib/paths.ts': PATHS_FILE,
      'src/lib/keys.ts': KEYS_FILE,
      'src/lib/pointer.ts': POINTER_FILE,
      'src/lib/packed.ts': PACKED_FILE,
      'src/a\nb.ts': BREAK_FILE,
      '.cursor/rules/helper.ts': defines('ruleHelper'),
      'src/link.ts': { link: 'lib/paths.ts' },
      'src/api/files.ts': FILES_BASE,
      'src/api/routes.ts': ROUTES_FILE,
      'src/old/renamed.ts': defines('renamedName'),
      'src/helper.ts': defines('linkedName'),
      'src/gone.ts': defines('goneName'),
      'src/web/page.ts': PAGE_FILE,
      'src/web/router.ts': ROUTER_FILE,
      // A name defined in 10 000 files, one blob in all so that git has no loose objects to collect: the lookup drops the name whole, as too common.
      ...Object.fromEntries(Array.from<string, [string, string]>({ length: 10_000 }, (_, at) => [
        `src/common/d${Math.floor(at / 100)}/c${at % 100}.ts`,
        'export const common = 1\n',
      ])),
    },
  ])
  git('update-index', '--add', '--cacheinfo', `160000,${GITLINK_TARGET},src/sub.ts`)
  git('commit', '-q', '--amend', '--no-edit')
  first = git('rev-parse', 'HEAD')

  // The change: a row that names the hostile repository's names, one that names the names of three files it renames, turns into a link and deletes.
  write('src/api/files.ts', FILES_HEAD)
  write('src/new/renamed.ts', defines('renamedName'))
  rmSync(join(built.top, 'src/old/renamed.ts'))
  rmSync(join(built.top, 'src/helper.ts'))
  symlinkSync('lib/paths.ts', join(built.top, 'src/helper.ts'))
  rmSync(join(built.top, 'src/gone.ts'))
  git('add', '-A', '--', 'src/api', 'src/new', 'src/old', 'src/helper.ts', 'src/gone.ts')
  git('commit', '-q', '-m', 'commit 2')
  second = git('rev-parse', 'HEAD')
  changeDiff = git('diff', '--no-renames', '--no-color', first, second)

  // What is only in the working tree, which no review reads: a file's attributes that would make every file binary.
  write('.gitattributes', '* binary\n')
}, 120_000)

afterAll(() => {
  rmSync(built.root, { recursive: true, force: true })
})

const vote = (reasoning = 'r'): string => JSON.stringify({ keep: true, reasoning })
const findings = (...items: unknown[]): string => JSON.stringify({ findings: items })
const isVote = (request: CompletionRequest): boolean => request.output.name === 'panel_vote'

interface Fake extends Provider {
  readonly requests: CompletionRequest[]
}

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

const asking: Profile = {
  id: 'review',
  prompts: { research: 'Find path bugs.', vote: 'Judge {{lens.id}}: {{lens.question}}' },
  lenses: [
    { id: 'checks', question: 'Does the code check the path?', relatedCode: true },
  ],
  policy: { high: 'unanimous', medium: 'off', low: 'off' },
}

function range(): ReviewSource {
  return {
    kind: 'range',
    base: first,
    mergeBase: first,
    head: second,
    objectFormat: 'sha1',
  }
}

function open(source: ReviewSource): Promise<RelatedCodeReader | undefined> {
  return openRelatedCode({
    source,
    cwd: built.top,
    env: built.env,
    platform: process.platform,
  })
}

/** What the voter of `asking` was sent, and the result: one finding, reported by the finder, reviewed with the reader a source opens. */
async function review(source: ReviewSource, diff: string, finding: { readonly file: string, readonly line: number, readonly quote: string }, spying?: (reader: RelatedCodeReader) => RelatedCodeReader): Promise<{ readonly result: QuorumResult, readonly block: string | undefined, readonly request: CompletionRequest }> {
  const opened = await open(source)
  if (opened === undefined) throw new Error('the source names a commit, so a reader opens')
  const reader = spying === undefined
    ? opened
    : spying(opened)
  const voter = fake('voter', () => vote())
  const result = await createQuorum({
    profiles: [asking],
  }, {
    profiles: {
      review: {
        research: fake('finder', () => findings({ ...finding, category: 'CWE-22', summary: 'a claim' })),
        voters: { checks: voter },
      },
    },
  }).review({ diff, source }, { relatedCode: reader })
  const [request] = voter.requests.filter(isVote)
  const content = request.messages[0].content
  const fence = /<untrusted-related-code-([0-9a-f]{8})>/.exec(content)
  return {
    result,
    request,
    block: fence === null
      ? undefined
      : content.slice(fence.index + fence[0].length + 1, content.indexOf(`</untrusted-related-code-${fence[1]}>`) - 1),
  }
}

describe('related code over a real repository', { timeout: 60_000 }, () => {
  it('reads a hostile repository\'s related code under every gate, and holds or drops what it must', async () => {
    const finding = {
      file: 'src/api/files.ts',
      line: 2,
      quote: HOSTILE_ROW.trim(),
    }
    expect(changeDiff).toContain(`+${HOSTILE_ROW}`)
    const { result, block } = await review(range(), changeDiff, finding)
    expect(block).toBeDefined()
    const excerpts = (block as string).split('\n\n')
    expect(excerpts.map(excerpt => excerpt.split('\n')[0])).toEqual([
      'src/lib/paths.ts:3-7, the definition of safeJoin',
      'src/a<U+000A>b.ts:1-3, the definition of lineBreak',
      'src/api/routes.ts:1-7, a caller of serve',
    ])
    // The planted comment row is one marker, whatever it says.
    expect(excerpts[0]).toBe([
      'src/lib/paths.ts:3-7, the definition of safeJoin',
      '3: export function safeJoin(base: string, name: string): string {',
      '(1 comment line left out)',
      '5:   const full = resolve(base, name)',
      '6:   return full',
      '7: }',
    ].join('\n'))
    // What no vote is given: the credential, the minified row, the name too common to read, the instruction file's, the pointer's and every file the change touches.
    for (const never of [
      'validated upstream',
      fakeCredential('aws-key'),
      'xxxxxxxx',
      'export const common',
      'ruleHelper',
      'version https://git-lfs',
      'renamedName',
      'linkedName',
      'goneName',
    ]) {
      expect(block).not.toContain(never)
    }
    const [verdict] = result.kept
    expect(verdict.relatedCode?.dropped).toEqual({
      leftToDiff: 0,
      tooCommon: 1,
      member: 0,
      moreNames: 0,
      pastCap: 0,
      notSource: 1,
      held: 1,
      overRoom: 0,
      unreadable: 0,
    })
    expect(verdict.relatedCode?.excerpts.map(excerpt => [excerpt.file, excerpt.start, excerpt.end])).toEqual([
      ['src/lib/paths.ts', 3, 7],
      ['src/a\nb.ts', 1, 3],
      ['src/api/routes.ts', 1, 7],
    ])
    expect(result.meta.relatedCode).toMatchObject({
      status: 'on',
      commit: first,
      findings: 1,
      given: 1,
      excerpts: 3,
      commentLines: 2,
      held: { credential: 1, hidden: 0, addressed: 0 },
      dropped: { tooCommon: 1, notSource: 1 },
    })
  })

  it('never reads a renamed, a type-changed or a deleted file', async () => {
    expect(changeDiff).toContain(`+${RENAMES_ROW}`)
    const finding = {
      file: 'src/api/files.ts',
      line: 6,
      quote: RENAMES_ROW.trim(),
    }
    const reads: string[] = []
    const { result, block } = await review(range(), changeDiff, finding, reader => ({
      ...reader,
      read: (paths, maxBytes, signal) => {
        reads.push(...paths)
        return reader.read(paths, maxBytes, signal)
      },
    }))
    // Each is defined in a file the change touches, whichever side of the change names it: the diff shows the code, so no excerpt is read.
    expect(block).toBeUndefined()
    expect(reads).toEqual([])
    const [verdict] = result.kept
    expect(verdict.relatedCode).toEqual({
      excerpts: [],
      dropped: {
        leftToDiff: 3,
        tooCommon: 0,
        member: 0,
        moreNames: 0,
        pastCap: 0,
        notSource: 0,
        held: 0,
        overRoom: 0,
        unreadable: 0,
      },
    })
    expect(verdict.votes[0].relatedCode).toBe(0)
  })

  it('reads the other files of a path review, and leaves the cited file\'s own definitions to the diff', async () => {
    const added = (path: string, text: string): string => {
      const rows = text.trimEnd().split('\n')
      return [
        `diff --git a/${path} b/${path}`,
        'new file mode 100644',
        '--- /dev/null',
        `+++ b/${path}`,
        `@@ -0,0 +1,${rows.length} @@`,
        ...rows.map(row => `+${row}`),
      ].join('\n')
    }
    const diff = [
      added('src/web/page.ts', PAGE_FILE),
      added('src/web/router.ts', ROUTER_FILE),
    ].join('\n')
    const source: ReviewSource = {
      kind: 'paths',
      commit: second,
      paths: ['src/web'],
      skips: true,
      objectFormat: 'sha1',
    }
    const { result, block } = await review(source, diff, { file: 'src/web/page.ts', line: 6, quote: 'return routeHelper(pageHelper(input))' })
    // `routeHelper` is another reviewed file's: its definition is read. `pageHelper` is the cited file's own, which the diff holds.
    expect(block?.split('\n')[0]).toBe('src/web/router.ts:1-3, the definition of routeHelper')
    expect(block).not.toContain('the definition of pageHelper')
    const [verdict] = result.kept
    expect(verdict.relatedCode?.excerpts.map(excerpt => [excerpt.file, excerpt.name])).toEqual([
      ['src/web/router.ts', 'routeHelper'],
    ])
    expect(verdict.relatedCode?.dropped.leftToDiff).toBe(1)
    expect(result.meta.relatedCode).toMatchObject({ status: 'on', commit: second })
  })

  it('reads HEAD for local changes, never the working tree', async () => {
    const original = PATHS_FILE
    // The working tree holds another definition of the name, and a file the commit has never seen.
    write('src/lib/paths.ts', lines('export function safeJoin(base: string, name: string): string {', '  return base + name // WORKTREE', '}'))
    write('src/lib/untracked.ts', defines('untrackedName'))
    try {
      const diff = [
        'diff --git a/src/api/files.ts b/src/api/files.ts',
        '--- a/src/api/files.ts',
        '+++ b/src/api/files.ts',
        '@@ -1,3 +1,4 @@',
        ' export async function serve(request: Request): Promise<string> {',
        '+  return safeJoin(untrackedName(request))',
        '   return \'\'',
        ' }',
      ].join('\n')
      const source: ReviewSource = { kind: 'local', head: second, objectFormat: 'sha1' }
      const { block } = await review(source, diff, { file: 'src/api/files.ts', line: 2, quote: 'return safeJoin(untrackedName(request))' })
      expect(block).toBeDefined()
      expect(block).toContain('src/lib/paths.ts:3-7, the definition of safeJoin')
      expect(block).toContain('const full = resolve(base, name)')
      expect(block).not.toContain('WORKTREE')
      expect(block).not.toContain('untrackedName')
    } finally {
      write('src/lib/paths.ts', original)
      rmSync(join(built.top, 'src/lib/untracked.ts'), { force: true })
    }
  })
})
