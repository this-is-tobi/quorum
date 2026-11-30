import type { ChildProcess } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { fakeGit } from '../testing/git.ts'
import type { GitReply } from '../testing/git.ts'
import { grepNames, namesIn } from './grep.ts'
import type { GrepHit } from './grep.ts'
import { GitError, openRepository } from './run.ts'
import type { GitContext, Repository, SpawnGit } from './run.ts'

const C = 'c'.repeat(40)
const UNREADABLE = 'git grep printed something quorum cannot read'
const E_ACUTE = String.fromCharCode(0xE9)
const I_DIAERESIS = String.fromCharCode(0xEF)
const JAPANESE = String.fromCharCode(0x65E5, 0x672C)
const SCRIPT_CAPITAL_U = String.fromCodePoint(0x1D4B0)
const GRINNING_FACE = String.fromCodePoint(0x1F600)

function bytesOf(part: string | Uint8Array): Uint8Array {
  return typeof part === 'string'
    ? Buffer.from(part)
    : part
}

/** One record of `git grep -n -z`: `<commit>:<path>` NUL `<line>` NUL `<text>` LF. */
function record(path: string | Uint8Array, line: number | string, text: string | Uint8Array, commit = C): Uint8Array {
  return Buffer.concat([
    Buffer.from(`${commit}:`),
    bytesOf(path),
    Buffer.from(`\0${line}\0`),
    bytesOf(text),
    Buffer.from('\n'),
  ])
}

/** `parts` as the reads a fake git prints them in, each `size` bytes but the last, so a record is cut wherever a size falls. */
function chunked(parts: ReadonlyArray<string | Uint8Array>, size: number): Uint8Array[] {
  const bytes = Buffer.concat(parts.map(bytesOf))
  const chunks: Uint8Array[] = []
  for (let at = 0; at < bytes.length; at += size) chunks.push(bytes.subarray(at, at + size))
  return chunks
}

/** A record of `bytes` bytes in all, counted as the cap counts a hit (its path and its text), whose text holds `name` as an identifier. */
function hit(name: string, line: number, bytes: number): Uint8Array {
  const path = 'src/a.ts'
  return record(path, line, `${name} `.padEnd(bytes - path.length, '.'))
}

const count = (total: number): number[] => Array.from<number>({ length: total }).map((_, index) => index)

/** A repository whose git prints `answer` for a grep, with each child it spawned kept for the spec to look at. */
async function opened(answer: GitReply, extra: Partial<GitContext> = {}): Promise<{ repository: Repository, children: ChildProcess[], greps: () => number }> {
  const fake = fakeGit(call => call.command.includes('grep')
    ? answer
    : undefined)
  const children: ChildProcess[] = []
  const spawn: SpawnGit = (file, args, options) => {
    const child = fake.spawn(file, args, options)
    children.push(child)
    return child
  }
  const repository = await openRepository({
    git: '/usr/bin/git',
    cwd: '/repo',
    env: { PATH: '/bin' },
    flag: '--range',
    spawn,
    ...extra,
  })
  children.splice(0)
  fake.calls.splice(0)
  return {
    repository,
    children,
    greps: () => fake.calls.filter(call => call.command.includes('grep')).length,
  }
}

/** What `grepNames` gives for a git that prints `stdout`, in reads of `size` bytes. */
async function grepped(
  stdout: ReadonlyArray<string | Uint8Array>,
  names: readonly string[],
  keep: (path: string) => boolean = () => true,
  options: { readonly size?: number, readonly nameBytes?: number, readonly rowBytes?: number } = {},
): Promise<{ result: ReadonlyMap<string, readonly GrepHit[] | 'over'>, children: ChildProcess[] }> {
  const { size = 4096, ...limits } = options
  const { repository, children } = await opened({
    stdout: chunked(stdout, size),
  })
  return { result: await grepNames(repository, C, names, keep, limits), children }
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(() => {
    throw new Error('the promise resolved')
  }, (error: unknown) => error)
}

describe('grepNames', () => {
  it('attributes each record to every name it holds as a whole identifier, and to no other', async () => {
    const { result } = await grepped([
      record('src/a.ts', 3, 'return safeJoin(base, name)'),
      record('src/b.ts', 9, 'path.join(a, b)'),
      record('src/c.php', 4, '$user = 1'),
    ], [
      'safeJoin',
      'join',
      'user',
    ], () => true, { size: 5 })

    expect(result).toEqual(new Map([
      [
        'safeJoin',
        [
          { path: 'src/a.ts', line: 3, text: 'return safeJoin(base, name)' },
        ],
      ],
      [
        'join',
        [
          { path: 'src/b.ts', line: 9, text: 'path.join(a, b)' },
        ],
      ],
      ['user', []],
    ]))
    expect([
      ...result.keys(),
    ]).toEqual(['safeJoin', 'join', 'user'])
  })

  it('leaves out a record of a path keep refuses, a row over 1000 bytes, and one that is no UTF-8', async () => {
    const word = 'safeJoin '
    const { result } = await grepped([
      record('src/kept.ts', 1, 'safeJoin(a)'),
      record('vendor/lib.ts', 2, 'safeJoin(refused)'),
      record('src/edge.ts', 3, `${word}${'x'.repeat(1000 - word.length)}`),
      record('src/long.ts', 4, `${word}${'x'.repeat(1001 - word.length)}`),
      record('src/wide.ts', 5, `${word}${E_ACUTE.repeat(495)} `),
      record('src/wider.ts', 6, `${word}${E_ACUTE.repeat(496)} `),
      record('src/bad-text.ts', 7, Buffer.concat([
        Buffer.from('safeJoin('),
        Buffer.from([0xFF]),
        Buffer.from(')'),
      ])),
      record(Buffer.concat([
        Buffer.from('src/'),
        Buffer.from([0xFF]),
        Buffer.from('.ts'),
      ]), 8, 'safeJoin(a)'),
      record(`src/${'d/'.repeat(2100)}deep.ts`, 9, 'safeJoin(a)'),
      record('src/last.ts', 10, 'safeJoin(z)'),
    ], ['safeJoin'], path => !path.startsWith('vendor/'), { size: 7 })

    expect((result.get('safeJoin') as readonly GrepHit[]).map(found => [found.path, found.line])).toEqual([
      ['src/kept.ts', 1],
      ['src/edge.ts', 3],
      ['src/wide.ts', 5],
      ['src/last.ts', 10],
    ])
  })

  it('keeps a path of exactly 4096 bytes and drops one of 4097', async () => {
    const long = (bytes: number): string => `${'d/'.repeat(2000)}${'f'.repeat(bytes - 4003)}.ts`
    const edge = long(4096)
    const past = long(4097)
    const { result } = await grepped([
      record(edge, 1, 'safeJoin(a)'),
      record(past, 2, 'safeJoin(a)'),
    ], ['safeJoin'])

    expect(Buffer.byteLength(edge)).toBe(4096)
    expect(Buffer.byteLength(past)).toBe(4097)
    expect((result.get('safeJoin') as readonly GrepHit[]).map(found => found.path)).toEqual([edge])
  })

  it('marks a name over 256 KiB of kept hits as over, drops its hits, and stops git once every name is over', async () => {
    const both = count(900).flatMap(index => [
      hit('x1a', (2 * index) + 1, 300),
      hit('x2b', (2 * index) + 2, 300),
    ])
    const filled = await grepped(both, ['x1a', 'x2b'])
    expect(filled.result).toEqual(new Map([
      ['x1a', 'over'],
      ['x2b', 'over'],
    ]))
    expect(filled.children[0].killed).toBe(true)
    expect(filled.children[0].signalCode).toBe('SIGKILL')

    // One name over leaves git running for the other, which keeps its few hits.
    const one = await grepped([
      ...count(900).map(index => hit('x1a', index + 1, 300)),
      ...count(3).map(index => hit('x2b', 901 + index, 300)),
    ], ['x1a', 'x2b'])
    expect(one.result.get('x1a')).toBe('over')
    expect((one.result.get('x2b') as readonly GrepHit[]).map(found => found.line)).toEqual([901, 902, 903])
    expect(one.children[0].killed).toBe(false)

    // The cap counts the path with the text, and a hit that reaches it exactly is kept.
    const capped = async (total: number, bytes: number) => (await grepped(count(total).map(index => hit('x1a', index + 1, bytes)), ['x1a'], () => true, { nameBytes: 4096 })).result.get('x1a')
    expect(await capped(13, 300)).toHaveLength(13)
    expect(await capped(14, 300)).toBe('over')
    expect(await capped(16, 256)).toHaveLength(16)
    expect(await capped(17, 256)).toBe('over')
  })

  it('drops a long line of a refused file as it arrives, and keeps the name its listed files hold', async () => {
    const bundle = 'safeJoin(a, b);'.repeat(200_000).padEnd(3 * 1024 * 1024, ' ')
    const definition = 'export function safeJoin(base: string, name: string): string {'
    const { result } = await grepped([
      record('vendor/app.bundle.js', 1, bundle),
      ...count(1000).map(index => record('vendor/copy.js', index + 1, `safeJoin ${'-'.repeat(290)}`)),
      ...count(300).map(index => record('src/generated.js', index + 1, `safeJoin ${'-'.repeat(2000)}`)),
      record('src/lib/paths.ts', 12, definition),
    ], ['safeJoin'], path => !path.startsWith('vendor/'), { size: 65_536 })

    expect(Buffer.byteLength(bundle)).toBe(3 * 1024 * 1024)
    expect(result.get('safeJoin')).toEqual([
      { path: 'src/lib/paths.ts', line: 12, text: definition },
    ])
  })

  it('reads exit 1 as no hit, and any other exit or an unreadable record as a GitError', async () => {
    const none = await opened({ code: 1 })
    expect(await grepNames(none.repository, C, ['abc', 'def'], () => true)).toEqual(new Map([
      ['abc', []],
      ['def', []],
    ]))

    const failed = await opened({ code: 128, stderr: 'fatal: bad object\n' })
    const error = await failure(grepNames(failed.repository, C, ['abc'], () => true))
    expect(error).toBeInstanceOf(GitError)
    expect(error).toMatchObject({
      message: 'git grep failed (exit 128): "fatal: bad object"',
      operation: 'grep',
      exitCode: 128,
    })

    const whole = record('src/a.ts', 1, 'abc(1)')
    for (const stdout of [
      // No NUL after the path: the output of a grep that was not run with -z.
      `${C}:src/a.ts:3:abc(1)\n`,
      `${C}:src/a.ts\n`,
      // A prefix that is another commit's, or is cut short, or is not followed by a colon.
      record('src/a.ts', 3, 'abc(1)', 'd'.repeat(40)),
      record('src/a.ts', 3, 'abc(1)', 'c'.repeat(39)),
      record('src/a.ts', 3, 'abc(1)', 'c'.repeat(64)),
      `${C}/src/a.ts\x003\0abc(1)\n`,
      // A path with nothing in it, and a line number that is no number, none, or longer than 20 digits.
      record('', 3, 'abc(1)'),
      record('src/a.ts', 'x3', 'abc(1)'),
      record('src/a.ts', '', 'abc(1)'),
      record('src/a.ts', '1'.repeat(21), 'abc(1)'),
      record('src/a.ts', '9'.repeat(20), 'abc(1)'),
      // A last record cut after its path, after its line number and inside its text, behind a whole one.
      Buffer.concat([
        whole,
        Buffer.from(`${C}:src/b.ts\0`),
      ]),
      Buffer.concat([
        whole,
        Buffer.from(`${C}:src/b.ts\x004\0`),
      ]),
      Buffer.concat([
        whole,
        Buffer.from(`${C}:src/b.ts\x004\0abc(2`),
      ]),
      Buffer.concat([
        whole,
        Buffer.from(`${C}:src/b`),
      ]),
    ]) {
      const unreadable = await opened({
        stdout: chunked([stdout], 6),
      })
      const refused = await failure(grepNames(unreadable.repository, C, ['abc'], () => true))
      expect(refused).toBeInstanceOf(GitError)
      expect(refused).toMatchObject({ message: UNREADABLE, operation: 'grep', exitCode: 0 })
    }
  })

  it('refuses a name that is no identifier, before any call', async () => {
    const { repository, greps } = await opened({ code: 1 })

    expect(await failure(grepNames(repository, C, ['-e'], () => true))).toBeInstanceOf(RangeError)
    expect(await failure(grepNames(repository, C, [], () => true))).toBeInstanceOf(RangeError)
    expect(await failure(grepNames(repository, 'abc', ['abc'], () => true))).toBeInstanceOf(RangeError)
    expect(greps()).toBe(0)
  })

  it('stops with the reason of the repository\'s signal or of the call\'s', async () => {
    const reason = new Error('stopped')
    const own = new AbortController()
    const { repository } = await opened({ hang: true }, { signal: own.signal })
    const first = grepNames(repository, C, ['abc'], () => true)
    own.abort(reason)
    expect(await failure(first)).toBe(reason)

    const call = new AbortController()
    const free = await opened({ hang: true })
    const second = grepNames(free.repository, C, ['abc'], () => true, { signal: call.signal })
    call.abort(reason)
    expect(await failure(second)).toBe(reason)
    expect(free.children[0].killed).toBe(true)
  })
})

describe('namesIn', () => {
  it('holds a name only as a whole identifier, with a non-ASCII letter or digit part of one', () => {
    const names = ['user']

    for (const text of [
      'user',
      'x = user.name',
      'f(user)',
      '{user}',
      'a-user-b',
      `caf${E_ACUTE} user`,
      `${JAPANESE} user`,
      `${GRINNING_FACE}user`,
      'ab\nuser',
    ]) expect(namesIn(text, names), text).toEqual(['user'])
    for (const text of [
      '$user',
      'user1',
      'users',
      'user_',
      'myuser',
      'user$',
      '_user',
      '1user',
      `na${I_DIAERESIS}veuser`,
      `user${E_ACUTE}`,
      `${JAPANESE}user`,
      `${SCRIPT_CAPITAL_U}user`,
      'USER',
      '',
    ]) expect(namesIn(text, names), text).toEqual([])
  })

  it('finds a later occurrence past an earlier one that is part of a longer identifier', () => {
    expect(namesIn('users + user', ['user'])).toEqual(['user'])
    expect(namesIn('$join, a.join()', ['join', '$join'])).toEqual(['join', '$join'])
  })

  it('gives the names in the order they are asked, each once', () => {
    expect(namesIn('beta alpha beta', ['gamma', 'beta', 'alpha'])).toEqual(['beta', 'alpha'])
  })
})
