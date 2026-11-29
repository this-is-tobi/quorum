/**
 * A fixture origin repository for the specs of the clone reader: two commits, made in a temporary directory
 * with an isolated git environment (its own `HOME`, no user or system config, fixed authors and dates, so the
 * ids hold), and clones of it over `file://`, which no network reaches. The caller removes `root`.
 */

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { findExecutable } from '../config/command.ts'

/** A repository to clone: its two commits, the environment a reader of a clone runs in, and the real git. */
export interface Origin {
  /** The temporary directory that holds the origin and a `HOME` of its own: the caller removes it. */
  readonly root: string
  /** The environment a context holds: what a reader of a clone of the origin would pass. */
  readonly env: Record<string, string>
  readonly commits: {
    /** The commit `add the reader`, which holds `src/app.js`, `src/lib.js` and `src/app.test.js`. */
    readonly root: string
    /** The commit `serve the request's file`, which edits `src/app.js` and adds `src/link.js`, a link to `lib.js`. */
    readonly child: string
  }
  /** Runs the real git in `cwd` as the builder of a repository would, and returns its trimmed stdout. */
  readonly git: (cwd: string, ...args: string[]) => string
  /** Clones the origin over `file://` to `<clones>/github.com/example/<name>`, shallow or partial when asked, and returns that directory. */
  readonly cloneInto: (clones: string, name: string, options?: { readonly depth?: number, readonly filter?: string }) => string
}

const APP_ROOT = [
  'const fs = require(\'node:fs\')',
  'const path = require(\'node:path\')',
  'function read(base, name) {',
  '  return fs.readFileSync(path.join(base, name))',
  '}',
  'module.exports = { read }',
]

const APP_CHILD = [
  ...APP_ROOT.slice(0, 5),
  'function serve(request) {',
  '  return read(\'/srv\', request.query.file)',
  '}',
  'module.exports = { read, serve }',
]

const LIB = [
  'function clean(name) {',
  '  return name.replaceAll(\'..\', \'\')',
  '}',
  'module.exports = { clean }',
]

const APP_TEST = [
  'const { read } = require(\'./app.js\')',
  'read(\'/tmp\', \'a.txt\')',
]

const text = (lines: readonly string[]): string => `${lines.join('\n')}\n`

/**
 * Builds the origin: a repository whose root commit holds `src/app.js` (six lines), `src/lib.js` (four) and
 * `src/app.test.js` (two), and whose child commit adds three lines to `src/app.js` and a symbolic link,
 * `src/link.js`, to `lib.js`. It allows a fetch of any commit and a partial clone, as a host a person clones
 * from may.
 */
export function buildOrigin(): Origin {
  const git = findExecutable('git', process.env, process.platform)
  if (git === undefined) throw new Error('the clone specs run the real git, and none was found on PATH')
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'quorum-origin-')))
  mkdirSync(join(root, 'home'))
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: join(root, 'home'),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  }
  const building = {
    ...env,
    GIT_AUTHOR_NAME: 'Quorum Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z',
    GIT_COMMITTER_NAME: 'Quorum Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
    GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z',
  }
  const run = (cwd: string, ...args: string[]): string => execFileSync(git, args, {
    cwd,
    env: building,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

  const origin = join(root, 'origin')
  mkdirSync(join(origin, 'src'), { recursive: true })
  run(origin, 'init', '-q', '-b', 'main')
  run(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
  run(origin, 'config', 'uploadpack.allowFilter', 'true')
  const commit = (message: string): string => {
    run(origin, 'add', '-A')
    run(origin, 'commit', '-q', '-m', message)
    return run(origin, 'rev-parse', 'HEAD')
  }

  writeFileSync(join(origin, 'src', 'app.js'), text(APP_ROOT))
  writeFileSync(join(origin, 'src', 'lib.js'), text(LIB))
  writeFileSync(join(origin, 'src', 'app.test.js'), text(APP_TEST))
  const first = commit('add the reader')
  writeFileSync(join(origin, 'src', 'app.js'), text(APP_CHILD))
  symlinkSync('lib.js', join(origin, 'src', 'link.js'))
  const second = commit('serve the request\'s file')

  return {
    root,
    env,
    commits: { root: first, child: second },
    git: run,
    cloneInto: (clones, name, options = {}) => {
      const directory = join(clones, 'github.com', 'example', name)
      mkdirSync(dirname(directory), { recursive: true })
      const flags = [
        ...options.depth === undefined
          ? []
          : [
              '--depth',
              String(options.depth),
            ],
        ...options.filter === undefined
          ? []
          : [
              '--filter',
              options.filter,
            ],
      ]
      run(root, 'clone', '-q', ...flags, pathToFileURL(origin).href, directory)
      return directory
    },
  }
}
