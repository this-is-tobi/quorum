/**
 * A fixture origin repository for the specs of the clone reader: two commits, made in a temporary directory
 * with an isolated git environment (its own `HOME`, no user or system config, fixed authors and dates, so the
 * ids hold), and clones of it over `file://`, which no network reaches. The caller removes `root`.
 */

import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildRepository } from './repository.ts'

/** A repository to clone: its two commits, the environment a reader of a clone runs in, and the real git. */
export interface Origin {
  /** The temporary directory that holds the origin and a `HOME` of its own: the caller removes it. */
  readonly root: string
  /** The environment a context holds: what a reader of a clone of the origin would pass. */
  readonly env: Record<string, string>
  readonly commits: {
    /** The root commit, which holds `src/app.js`, `src/lib.js` and `src/app.test.js`. */
    readonly root: string
    /** The child commit, which edits `src/app.js` and adds `src/link.js`, a link to `lib.js`. */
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
  '  return fs.readFileSync(path.join(base, clean(name)))',
  '}',
  'module.exports = { read }',
]

const APP_CHILD = [
  ...APP_ROOT.slice(0, 5),
  'function serve(request) {',
  '  return read(\'/srv\', clean(request.query.file))',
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
 * `src/link.js`, to `lib.js`. The two rows a panel case cites, line 4 and line 7 of `src/app.js`, each name
 * `clean`, which `src/lib.js` defines at lines 1 to 3 and the changes leave alone, so a finding on either gets
 * related code. The files are text for the readers, and no spec runs them. It allows a fetch of any commit and
 * a partial clone, as a host a person clones from may.
 */
export function buildOrigin(): Origin {
  const built = buildRepository([
    {
      'src/app.js': text(APP_ROOT),
      'src/lib.js': text(LIB),
      'src/app.test.js': text(APP_TEST),
    },
    {
      'src/app.js': text(APP_CHILD),
      'src/link.js': { link: 'lib.js' },
    },
  ])
  built.git(built.top, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
  built.git(built.top, 'config', 'uploadpack.allowFilter', 'true')

  return {
    root: built.root,
    env: built.env,
    commits: { root: built.commits[0], child: built.commits[1] },
    git: built.git,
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
      built.git(built.root, 'clone', '-q', ...flags, pathToFileURL(built.top).href, directory)
      return directory
    },
  }
}
