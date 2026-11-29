import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { CaseMissingError } from '../bench/panel.ts'
import type { PanelCase } from '../bench/panel.ts'
import { splitDiff } from '../core/diff.ts'
import { ConfigError } from '../core/errors.ts'
import { GitError } from '../git/run.ts'
import { readSource } from '../sources/read.ts'
import { buildOrigin } from '../testing/clones.ts'
import type { Origin } from '../testing/clones.ts'
import { fakeGit, treeReply } from '../testing/git.ts'
import { openClones } from './clones.ts'

const PROJECT = 'https://github.com/example/project'

/** What a case holds besides its repository, commit and change: a finding, which the reader never reads. */
const FINDING: PanelCase['finding'] = {
  profile: 'security',
  file: 'src/app.js',
  line: 7,
  category: 'path-traversal',
  claim: 'The name is joined to the directory with no check.',
}

let origin: Origin
const made: string[] = []

beforeAll(() => {
  origin = buildOrigin()
})

afterEach(() => {
  for (const directory of made.splice(0)) rmSync(directory, { recursive: true, force: true })
})

afterAll(() => {
  rmSync(origin.root, { recursive: true, force: true })
})

/** A directory for one test's clones, removed after it. */
function clonesDirectory(): string {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'quorum-clones-')))
  made.push(directory)
  return directory
}

function rangeCase(range: string, commit: string, more: Partial<PanelCase> = {}): PanelCase {
  return {
    id: 'case-1',
    repo: PROJECT,
    commit,
    change: { range },
    finding: FINDING,
    label: true,
    labelSource: 'hand',
    ...more,
  }
}

function pathsCase(paths: readonly string[], commit: string, more: Partial<PanelCase> = {}): PanelCase {
  return {
    id: 'case-2',
    repo: PROJECT,
    commit,
    change: { paths },
    finding: FINDING,
    label: true,
    labelSource: 'hand',
    ...more,
  }
}

function context(): { readonly env: Record<string, string>, readonly platform: NodeJS.Platform } {
  return {
    env: origin.env,
    platform: process.platform,
  }
}

/** What a promise rejects with, which a test then reads. */
async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('the promise was expected to reject')
}

describe('openClones', () => {
  it('reads a range case\'s change as --range <base>...<commit> reads it, from the clone at its layout path', async () => {
    const { root: R, child: C } = origin.commits
    const clones = clonesDirectory()
    const directory = origin.cloneInto(clones, 'project')

    const change = await openClones(clones, context())(rangeCase(R, C))

    expect(change.source).toEqual({
      kind: 'range',
      base: R,
      mergeBase: R,
      head: C,
      objectFormat: 'sha1',
    })
    expect(change.diff).toContain('+  return read(\'/srv\', request.query.file)')
    expect(change.leftOut).toEqual([])
    const direct = await readSource({ kind: 'range', range: `${R}...${C}` }, {
      cwd: directory,
      ...context(),
    })
    expect(change.diff).toBe(direct.diff)
  })

  it('reads a paths case at its commit with the default skips off', async () => {
    const { child: C } = origin.commits
    const clones = clonesDirectory()
    origin.cloneInto(clones, 'project')

    const change = await openClones(clones, context())(pathsCase(['src'], C))

    expect([
      ...splitDiff(change.diff).keys(),
    ]).toContain('src/app.test.js')
    expect(change.source).toMatchObject({
      kind: 'paths',
      commit: C,
      paths: ['src'],
      skips: false,
      objectFormat: 'sha1',
    })
  })

  it('counts the lines of each refutedBy file at the read commit, and leaves out a link', async () => {
    const { child: C } = origin.commits
    const clones = clonesDirectory()
    origin.cloneInto(clones, 'project')

    const change = await openClones(clones, context())(pathsCase(['src'], C, {
      label: false,
      refutedBy: [
        { file: 'src/lib.js', start: 1, end: 3 },
        { file: 'src/link.js', start: 1, end: 1 },
      ],
    }))

    expect(change.lines).toEqual(new Map([
      ['src/lib.js', 4],
    ]))
  })

  it('counts a last line with no line feed, none for an empty file, and leaves out what is no regular file', async () => {
    const clones = clonesDirectory()
    mkdirSync(join(clones, 'github.com', 'example', 'project', '.git'), { recursive: true })
    const head = '4'.repeat(40)
    const fake = fakeGit((call) => {
      const tree = treeReply([
        { path: 'src/a.js', content: 'one\ntwo' },
        { path: 'src/b.js', content: 'one\ntwo\n' },
        { path: 'src/c.js', content: 'one\r\ntwo\r\n' },
        { path: 'src/empty.js', content: '' },
        { path: 'src/link.js', content: 'a.js', mode: '120000' },
        { path: 'src/module', mode: '160000' },
      ])(call)
      if (tree !== undefined) return tree
      return call.command[0] === 'rev-parse' && call.command[4] === `${head}^{commit}`
        ? { stdout: `${head}\n` }
        : undefined
    }, {
      top: join(clones, 'github.com', 'example', 'project'),
    })
    const reader = openClones(clones, {
      env: origin.env,
      platform: 'linux',
      git: { executable: '/usr/bin/git', spawn: fake.spawn },
    })

    const change = await reader(pathsCase(['src'], head, {
      label: false,
      refutedBy: [
        'src/a.js',
        'src/b.js',
        'src/c.js',
        'src/empty.js',
        'src/link.js',
        'src/module',
        'src/absent.js',
      ].map(file => ({ file, start: 1, end: 1 })),
    }))

    expect(change.lines).toEqual(new Map([
      ['src/a.js', 2],
      ['src/b.js', 2],
      ['src/c.js', 2],
      ['src/empty.js', 0],
    ]))
    // One listing and one read for the refutations, after the path source's own.
    expect(fake.calls.filter(({ command }) => command[0] === 'ls-tree')).toHaveLength(2)
    expect(fake.calls.filter(({ command }) => command[0] === 'cat-file')).toHaveLength(2)
  })

  it('reports a missing clone with what to fetch, before any git runs', async () => {
    const { child: C } = origin.commits
    const clones = clonesDirectory()
    const fake = fakeGit(() => undefined)
    const reader = openClones(clones, {
      env: origin.env,
      platform: 'linux',
      git: { executable: '/usr/bin/git', spawn: fake.spawn },
    })

    const error = await failure(reader(rangeCase(origin.commits.root, C)))

    expect(error).toBeInstanceOf(CaseMissingError)
    expect(error).toMatchObject({
      what: 'clone',
      fetch: { repo: PROJECT, commit: C, depth: 2 },
    })
    expect(fake.calls).toEqual([])
    const paths = await failure(reader(pathsCase(['src'], C)))
    expect(paths).toMatchObject({
      what: 'clone',
      fetch: { repo: PROJECT, commit: C, depth: 1 },
    })
    expect(fake.calls).toEqual([])
  })

  it('reports a missing commit with what to fetch: depth 2 for a range case, 1 for a paths case', async () => {
    const clones = clonesDirectory()
    origin.cloneInto(clones, 'project')
    const absent = '1'.repeat(40)
    const reader = openClones(clones, context())

    const range = await failure(reader(rangeCase(origin.commits.root, absent)))
    const paths = await failure(reader(pathsCase(['src'], absent)))

    expect(range).toBeInstanceOf(CaseMissingError)
    expect(range).toMatchObject({
      what: 'commit',
      fetch: { repo: PROJECT, commit: absent, depth: 2 },
    })
    expect(paths).toBeInstanceOf(CaseMissingError)
    expect(paths).toMatchObject({
      what: 'commit',
      fetch: { repo: PROJECT, commit: absent, depth: 1 },
    })
  })

  it('asks a shallow clone of a range case for its commit at depth 2, and reads the case once deepened', async () => {
    const { root: R, child: C } = origin.commits
    const clones = clonesDirectory()
    const directory = origin.cloneInto(clones, 'project', { depth: 1 })
    const reader = openClones(clones, context())

    const missing = await failure(reader(rangeCase(R, C)))

    expect(missing).toBeInstanceOf(CaseMissingError)
    expect(missing).toMatchObject({
      what: 'commit',
      fetch: { repo: PROJECT, commit: C, depth: 2 },
    })
    origin.git(directory, 'fetch', '-q', '--depth', '2', 'origin', C)
    const change = await reader(rangeCase(R, C))
    expect(change.source).toEqual({
      kind: 'range',
      base: R,
      mergeBase: R,
      head: C,
      objectFormat: 'sha1',
    })
    expect(change.diff).toContain('+  return read(\'/srv\', request.query.file)')
  })

  it('refuses a range case whose base the clone lacks and is not the commit\'s parent', async () => {
    const { child: C } = origin.commits
    const clones = clonesDirectory()
    origin.cloneInto(clones, 'project')

    const error = await failure(openClones(clones, context())(rangeCase('2'.repeat(40), C)))

    expect(error).toBeInstanceOf(ConfigError)
    expect((error as ConfigError).issues).toEqual([
      {
        path: '--clones',
        message: `the base 2222222 of the case is not in the clone of ${PROJECT}, and is not the parent of ${C.slice(0, 7)}: fetch the history between them by hand`,
      },
    ])
  })

  it('reads no repository above a layout path: one with no .git of its own is a missing clone, and one below its repository\'s top level is refused', async () => {
    const { root: R, child: C } = origin.commits
    const clones = clonesDirectory()
    origin.git(clones, 'init', '-q', '-b', 'main')
    mkdirSync(join(clones, 'github.com', 'example', 'stray'), { recursive: true })
    mkdirSync(join(clones, 'github.com', 'example', 'plain', '.git'), { recursive: true })

    const fake = fakeGit(() => undefined)
    const unread = openClones(clones, {
      env: origin.env,
      platform: 'linux',
      git: { executable: '/usr/bin/git', spawn: fake.spawn },
    })
    const stray = await failure(unread(rangeCase(R, C, { repo: 'https://github.com/example/stray' })))
    expect(stray).toMatchObject({
      what: 'clone',
      fetch: { repo: 'https://github.com/example/stray', commit: C, depth: 2 },
    })
    expect(fake.calls).toEqual([])

    const plain = await failure(openClones(clones, context())(rangeCase(R, C, { repo: 'https://github.com/example/plain' })))
    expect(plain).toBeInstanceOf(ConfigError)
    expect((plain as ConfigError).message).toBe('--clones: github.com/example/plain is not the top level of a repository: make the clone with the bench page\'s script')
  })

  it('never fetches: a partial clone that lacks a blob fails the read closed, and holds no more objects after', async () => {
    const { root: R, child: C } = origin.commits
    const clones = clonesDirectory()
    const directory = origin.cloneInto(clones, 'project', { filter: 'blob:none' })
    const before = origin.git(directory, 'count-objects', '-v')

    const error = await failure(openClones(clones, context())(rangeCase(R, C)))

    expect(error).toBeInstanceOf(GitError)
    expect(origin.git(directory, 'count-objects', '-v')).toBe(before)
  })

  it('refuses a clone whose object format does not match the case\'s commit', async () => {
    const { root: R, child: C } = origin.commits
    const clones = clonesDirectory()
    const directory = join(clones, 'github.com', 'example', 'hashed')
    mkdirSync(directory, { recursive: true })
    origin.git(directory, 'init', '-q', '-b', 'main', '--object-format=sha256')

    const error = await failure(openClones(clones, context())(rangeCase(R, C, { repo: 'https://github.com/example/hashed' })))

    expect(error).toBeInstanceOf(ConfigError)
    expect((error as ConfigError).message).toBe('--clones: github.com/example/hashed names its objects with sha256, and the case\'s commit has 40 hex digits')
  })

  it('reads the clone at the layout path whatever repository the environment names', async () => {
    const { root: R, child: C } = origin.commits
    const clones = clonesDirectory()
    origin.cloneInto(clones, 'project', { depth: 1 })
    const env = {
      ...context().env,
      GIT_DIR: join(origin.root, 'origin', '.git'),
      GIT_WORK_TREE: origin.root,
    }

    const error = await failure(openClones(clones, { env, platform: process.platform })(rangeCase(R, C)))

    expect(error).toMatchObject({
      what: 'commit',
      fetch: { repo: PROJECT, commit: C, depth: 2 },
    })
  })

  it('keeps the words of the sources\' opener at --clones', async () => {
    const { root: R, child: C } = origin.commits
    const clones = clonesDirectory()
    mkdirSync(join(clones, 'github.com', 'example', 'project', '.git'), { recursive: true })

    const error = await failure(openClones(clones, { env: origin.env, platform: 'win32' })(rangeCase(R, C)))

    expect(error).toBeInstanceOf(ConfigError)
    expect((error as ConfigError).issues).toEqual([
      { path: '--clones', message: 'the git sources run on Linux and macOS: on Windows, pipe a diff in' },
    ])
  })
})
