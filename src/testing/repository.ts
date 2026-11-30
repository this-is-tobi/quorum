/**
 * A fixture repository for the specs that run the real git: its commits, made in a temporary directory with
 * an isolated git environment (its own `HOME`, no user or system config, fixed authors and dates, so the ids
 * hold). The caller removes `root`.
 */

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { findExecutable } from '../config/command.ts'

/** What a commit does to a path: writes a file's text or bytes, makes a symbolic link to `link`, or removes the path (`null`). */
export type RepositoryFile = string | Uint8Array | { readonly link: string } | null

/** A repository built by `buildRepository`. */
export interface BuiltRepository {
  /** The temporary directory that holds the repository and a `HOME` of its own: the caller removes it. */
  readonly root: string
  /** The top level of the repository, `<root>/origin`, as git prints it. */
  readonly top: string
  /** The environment a context holds: what a reader of this repository passes. */
  readonly env: Record<string, string>
  /** The full id of each commit, oldest first. */
  readonly commits: readonly string[]
  /** Runs the real git in `cwd` as the builder of a repository would, and returns its trimmed stdout. */
  readonly git: (cwd: string, ...args: string[]) => string
}

function writeFiles(top: string, files: Readonly<Record<string, RepositoryFile>>): void {
  for (const [path, file] of Object.entries(files)) {
    const target = join(top, path)
    // A path that held a file or a link before is replaced, never written through.
    rmSync(target, { recursive: true, force: true })
    if (file === null) continue
    mkdirSync(dirname(target), { recursive: true })
    if (typeof file === 'string' || file instanceof Uint8Array) writeFileSync(target, file)
    else symlinkSync(file.link, target)
  }
}

/**
 * Builds a repository on `main` in a temporary directory, one commit for each element of `commits`: its files
 * are written over the last commit's, a `null` removes a path, and the commit takes everything (an empty one
 * is allowed). `options.worktree` is written after the last commit and left uncommitted; `objectFormat`
 * makes a sha256 repository.
 */
export function buildRepository(
  commits: ReadonlyArray<Readonly<Record<string, RepositoryFile>>>,
  options: {
    readonly objectFormat?: 'sha1' | 'sha256'
    readonly worktree?: Readonly<Record<string, RepositoryFile>>
  } = {},
): BuiltRepository {
  const git = findExecutable('git', process.env, process.platform)
  if (git === undefined) throw new Error('the git specs run the real git, and none was found on PATH')
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'quorum-repository-')))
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

  const top = join(root, 'origin')
  mkdirSync(top)
  run(top, 'init', '-q', '-b', 'main', ...options.objectFormat === undefined
    ? []
    : [`--object-format=${options.objectFormat}`])
  const ids = commits.map((files, index) => {
    writeFiles(top, files)
    run(top, 'add', '-A')
    run(top, 'commit', '-q', '--allow-empty', '-m', `commit ${index + 1}`)
    return run(top, 'rev-parse', 'HEAD')
  })
  writeFiles(top, options.worktree ?? {})

  return {
    root,
    top,
    env,
    commits: ids,
    git: run,
  }
}
