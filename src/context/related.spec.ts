import { spawn } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findExecutable } from '../config/command.ts'
import { RELATED_VALUES } from '../core/related.ts'
import type { RelatedCodeReader, ReviewSource } from '../core/types.ts'
import { DEFAULT_NAME_BYTES, DEFAULT_ROW_BYTES } from '../git/grep.ts'
import type { SpawnGit } from '../git/run.ts'
import type { GitSeam } from '../sources/read.ts'
import { buildRepository } from '../testing/repository.ts'
import type { BuiltRepository } from '../testing/repository.ts'
import { openRelatedCode, openRelatedCodeWith } from './related.ts'
import type { RelatedCodeOptions } from './related.ts'

const GIT = findExecutable('git', process.env, process.platform) as string
const GITLINK_TARGET = '1'.repeat(40)
const NO_RELATED_CODE = 'review with --no-related-code'
const CLONE_FIX = 'fetch the commit\'s objects whole'
const CLONE_LISTING_FIX = 'leave the case out with --case'

const LIB = [
  'export function safeJoin(base: string, name: string): string {',
  '  return [base, name].join(\'/\')',
  '}',
]
const APP = [
  'import { safeJoin } from \'./lib/paths.ts\'',
  '',
  'export function serve(name: string): string {',
  '  return safeJoin(\'/srv\', name)',
  '}',
]
const LINE_BREAK = [
  'export function lineBreak(): number {',
  '  return 1',
  '}',
]
const text = (lines: readonly string[]): string => `${lines.join('\n')}\n`
/** The app as the second commit leaves it, which a name `limit` defines. */
const APP_AT_HEAD = [...APP, '', 'export const limit = 8']
/** A file of one more byte than a file may hold to be read, each row a comment that holds `safeJoin`: were it listed, the name would pass its cap. */
const OVERSIZE = '// safeJoin\n'.repeat(Math.floor(RELATED_VALUES.fileBytes / 12) + 1)
/** A file of exactly the bytes a file may hold. */
const AT_THE_LIMIT = 'x\n'.repeat(RELATED_VALUES.fileBytes / 2)

let built: BuiltRepository
/** The first commit, the one the range's change starts from, and the last, which adds a gitlink. */
let first: string
let second: string
let head: string
let clone: string

beforeAll(() => {
  built = buildRepository([
    {
      'src/lib/paths.ts': text(LIB),
      'src/app.ts': text(APP),
      'src/link.ts': { link: 'lib/safeJoin' },
      'src/a\nb.ts': text(LINE_BREAK),
      'src/big.ts': OVERSIZE,
      'src/edge.ts': AT_THE_LIMIT,
      'vendor/x.ts': text(LIB),
      'test/a.test.ts': text(LIB),
      '.cursor/rules/helper.ts': text(LIB),
    },
    {
      'src/app.ts': text(APP_AT_HEAD),
    },
  ])
  const git = (...args: string[]): string => built.git(built.top, ...args)
  git('update-index', '--add', '--cacheinfo', `160000,${GITLINK_TARGET},src/sub.ts`)
  git('commit', '-q', '-m', 'commit 3')
  ;[first, second] = built.commits
  head = git('rev-parse', 'HEAD')
  // The origin of a partial clone: the clone has every commit and tree, and no blob.
  git('config', 'uploadpack.allowFilter', 'true')
  clone = join(built.root, 'clone')
  built.git(built.root, 'clone', '-q', '--no-checkout', '--filter=blob:none', pathToFileURL(built.top).href, clone)
})

afterAll(() => {
  rmSync(built.root, { recursive: true, force: true })
})

function range(): ReviewSource {
  return {
    kind: 'range',
    base: first,
    mergeBase: first,
    head: second,
    objectFormat: 'sha1',
  }
}
const local = (commit: string | null = head): ReviewSource => ({ kind: 'local', head: commit, objectFormat: 'sha1' })

function optionsFor(source: ReviewSource, extra: Partial<RelatedCodeOptions> = {}): RelatedCodeOptions {
  return {
    source,
    cwd: built.top,
    env: built.env,
    platform: process.platform,
    ...extra,
  }
}

async function opened(source: ReviewSource = local(), extra: Partial<RelatedCodeOptions> = {}): Promise<RelatedCodeReader> {
  const reader = await openRelatedCode(optionsFor(source, extra))
  if (reader === undefined) throw new Error('the source names a commit, so a reader opens')
  return reader
}

/** A git seam that runs the real git and counts the processes it spawns. */
function counted(): { readonly git: GitSeam, readonly spawned: () => number } {
  let count = 0
  const counting: SpawnGit = (command, args, options) => {
    count += 1
    return spawn(command, args, options)
  }
  return {
    git: { executable: GIT, spawn: counting },
    spawned: () => count,
  }
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(() => undefined, (error: unknown) => error)
}

const decoded = (bytes: Uint8Array | undefined): string => new TextDecoder().decode(bytes)

describe('openRelatedCode', () => {
  it('opens a reader at a range\'s merge base, HEAD for local changes and a path review\'s commit, and none for a diff or before a first commit', async () => {
    expect((await opened(range())).commit).toBe(first)
    expect((await opened(local())).commit).toBe(head)
    expect((await opened({ kind: 'staged', head: second, objectFormat: 'sha1' })).commit).toBe(second)
    expect((await opened({
      kind: 'paths',
      commit: second,
      paths: ['src'],
      skips: true,
      objectFormat: 'sha1',
    })).commit).toBe(second)

    // A source that names no commit gives no reader and opens no repository: the working directory is no repository at all.
    const nowhere = {
      cwd: join(built.root, 'nowhere'),
      git: {
        executable: '/nonexistent/git',
        spawn: (() => { throw new Error('no git runs') }) as SpawnGit,
      },
    }
    await expect(openRelatedCode(optionsFor({ kind: 'diff' }, nowhere))).resolves.toBeUndefined()
    await expect(openRelatedCode(optionsFor(local(null), nowhere))).resolves.toBeUndefined()
  })

  it('looks names up on the listed files alone: no link, gitlink, vendored, test, instructions or oversize file', async () => {
    const reader = await opened()
    const hits = await reader.lookup(['safeJoin', 'limit'])
    // git's own order: path, then line.
    expect(hits.get('safeJoin')).toEqual([
      { path: 'src/app.ts', line: 1, text: 'import { safeJoin } from \'./lib/paths.ts\'' },
      { path: 'src/app.ts', line: 4, text: '  return safeJoin(\'/srv\', name)' },
      { path: 'src/lib/paths.ts', line: 1, text: LIB[0] },
    ])
    expect(hits.get('limit')).toEqual([
      { path: 'src/app.ts', line: 7, text: 'export const limit = 8' },
    ])
  })

  it('reads a file name that holds a line break', async () => {
    const reader = await opened()
    const hits = await reader.lookup(['lineBreak'])
    expect(hits.get('lineBreak')).toEqual([
      { path: 'src/a\nb.ts', line: 1, text: LINE_BREAK[0] },
    ])
    const read = await reader.read(['src/a\nb.ts'], 1000)
    expect(decoded(read?.get('src/a\nb.ts'))).toBe(text(LINE_BREAK))
  })

  it('keeps the read commit\'s attributes, an uncommitted .gitattributes of * binary changing nothing', async () => {
    const reader = await opened()
    const before = await reader.lookup(['safeJoin'])
    const attributes = join(built.top, '.gitattributes')
    writeFileSync(attributes, '* binary\n')
    try {
      // The control: a plain git grep of the same tree reads the work tree's attributes, and finds nothing.
      expect(() => built.git(built.top, 'grep', '-I', '-F', '-w', 'safeJoin', head)).toThrow()
      expect(await reader.lookup(['safeJoin'])).toEqual(before)
      expect(before.get('safeJoin')).toHaveLength(3)
    } finally {
      rmSync(attributes)
    }
  })

  it('reads the listed files by id, and none when their sizes pass the bytes asked', async () => {
    const { git, spawned } = counted()
    const reader = await opened(local(), { git })
    const total = text(APP_AT_HEAD).length + text(LIB).length
    const opening = spawned()
    // A path asked twice is read once and counted once.
    const read = await reader.read(['src/app.ts', 'src/lib/paths.ts', 'src/app.ts'], total)
    expect(spawned() - opening).toBe(1)
    expect([
      ...read?.keys() ?? [],
    ]).toEqual(['src/app.ts', 'src/lib/paths.ts'])
    expect(decoded(read?.get('src/app.ts'))).toBe(text(APP_AT_HEAD))
    expect(decoded(read?.get('src/lib/paths.ts'))).toBe(text(LIB))

    // The sizes are the listing's: one byte under the total is none, and no process is spawned for it.
    const settled = spawned()
    await expect(reader.read(['src/app.ts', 'src/lib/paths.ts'], total - 1)).resolves.toBeUndefined()
    expect(spawned()).toBe(settled)
    // A file of exactly the bytes a file may hold is listed, and a read of nothing spawns nothing.
    const edge = await reader.read(['src/edge.ts'], RELATED_VALUES.fileBytes)
    expect(edge?.get('src/edge.ts')?.length).toBe(RELATED_VALUES.fileBytes)
    const idle = spawned()
    await expect(reader.read([], 0)).resolves.toEqual(new Map())
    expect(spawned()).toBe(idle)
  })

  it('refuses a path the listing does not hold', async () => {
    const reader = await opened()
    for (const path of [
      'src/link.ts',
      'src/sub.ts',
      'vendor/x.ts',
      'test/a.test.ts',
      '.cursor/rules/helper.ts',
      'src/big.ts',
      'src/missing.ts',
      'src',
    ]) {
      const refused = await failure(reader.read(['src/app.ts', path], 1_000_000))
      expect(refused).toBeInstanceOf(RangeError)
      expect((refused as RangeError).message).toBe('a path to read must be a file the listing holds')
    }
  })

  it('refuses a read commit the repository lacks, naming the flag and --no-related-code', async () => {
    const refused = await failure(openRelatedCode(optionsFor(local('a'.repeat(40)))))
    expect(refused).toMatchObject({
      name: 'ConfigError',
      issues: [
        { path: '--local', message: `related code cannot read the commit aaaaaaa it is read at (the repository does not hold it): ${NO_RELATED_CODE}` },
      ],
    })
    // Each source names its own flag, and a reader's caller may name another.
    expect(await failure(openRelatedCode(optionsFor({
      kind: 'paths',
      commit: 'b'.repeat(40),
      paths: [],
      skips: true,
      objectFormat: 'sha1',
    })))).toMatchObject({
      issues: [
        {
          path: '--path',
          message: expect.stringContaining(NO_RELATED_CODE),
        },
      ],
    })
  })

  it('refuses a listing over its cap before any call, naming --no-related-code', async () => {
    const refused = await failure(openRelatedCodeWith(optionsFor(local()), { listingBytes: 64 }))
    expect(refused).toMatchObject({
      name: 'ConfigError',
      issues: [
        { path: '--local', message: `related code would list more than 64 bytes of file names at ${head.slice(0, 7)}, more than quorum reads: ${NO_RELATED_CODE}` },
      ],
    })
    // The cap is the runner's own 16 MiB, which a listing of this repository does not reach.
    expect(await openRelatedCode(optionsFor(local()))).toBeDefined()
    expect(await failure(openRelatedCodeWith(optionsFor(local()), { listingBytes: 1_048_576 }))).toBeUndefined()
  })

  it('refuses a partial clone that lacks a blob, and fetches nothing', async () => {
    const before = built.git(clone, 'count-objects', '-v')
    const refused = await failure(openRelatedCode(optionsFor(local(), { cwd: clone })))
    expect(refused).toMatchObject({
      name: 'ConfigError',
      issues: [
        {
          path: '--local',
          message: `related code cannot read the commit ${head.slice(0, 7)} it is read at (git ls-tree could not size an object the commit names: the repository lacks it, as a partial clone does): ${NO_RELATED_CODE}`,
        },
      ],
    })
    expect(built.git(clone, 'count-objects', '-v')).toBe(before)
    // The control: a plain git fetches the blob it lacks, as the count says.
    built.git(clone, 'cat-file', '-p', `${head}:src/app.ts`)
    expect(built.git(clone, 'count-objects', '-v')).not.toBe(before)
  })

  it('words the fix of a clone\'s reader for --clones: fetch what a clone lacks, leave out a case no fetch can cure', async () => {
    const lacking = await failure(openRelatedCode(optionsFor(local('a'.repeat(40)), { flag: '--clones' })))
    expect(lacking).toMatchObject({
      issues: [
        { path: '--clones', message: `related code cannot read the commit aaaaaaa it is read at (the repository does not hold it): ${CLONE_FIX}` },
      ],
    })
    const partial = await failure(openRelatedCode(optionsFor(local(), { cwd: clone, flag: '--clones' })))
    expect(partial).toMatchObject({
      issues: [
        {
          path: '--clones',
          message: expect.stringMatching(/ it is read at \(git ls-tree could not size .*\): fetch the commit's objects whole$/),
        },
      ],
    })
    const listing = await failure(openRelatedCodeWith(optionsFor(local(), { flag: '--clones' }), { listingBytes: 64 }))
    expect(listing).toMatchObject({
      issues: [
        {
          path: '--clones',
          message: `related code would list more than 64 bytes of file names at ${head.slice(0, 7)}, more than quorum reads: ${CLONE_LISTING_FIX}`,
        },
      ],
    })
  })

  it('asks the lookup for the caps the rules name, which the grep\'s own defaults are', () => {
    expect(RELATED_VALUES.nameHitsBytes).toBe(DEFAULT_NAME_BYTES)
    expect(RELATED_VALUES.rowBytes).toBe(DEFAULT_ROW_BYTES)
  })

  it('stops a lookup and a read with the reason of the signal given', async () => {
    const reader = await opened()
    const stop = new AbortController()
    stop.abort(new Error('stopped'))
    await expect(reader.lookup(['safeJoin'], stop.signal)).rejects.toThrow('stopped')
    await expect(reader.read(['src/app.ts'], 1000, stop.signal)).rejects.toThrow('stopped')
    // The reader itself is the same after.
    expect((await reader.lookup(['safeJoin'])).get('safeJoin')).toHaveLength(3)
  })
})
