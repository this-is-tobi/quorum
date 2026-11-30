/**
 * The one reader of a clone: where the bench, which runs no git, gets each panel case's change and the reader
 * of its related code. A case's repository names a clone the person made, at `<clones>/<host>/<owner>/<name>`,
 * and this module reads that clone with quorum's own range and path sources, the tree reader and the reader of
 * related code, every call through the hardened git runner (no protocol, no lazy fetch), so it never fetches:
 * an object a clone lacks fails the read closed.
 *
 * @see ../../docs/20-using/70-bench.md#clones for the layout and the script that makes a clone.
 */

import type { Stats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { CaseMissingError, cloneDirectory } from '../bench/panel.ts'
import type { CaseReader, Fetch, PanelCase } from '../bench/panel.ts'
import { codeSuffix, errorCode } from '../config/load.ts'
import type { Env } from '../config/env.ts'
import { openRelatedCode } from '../context/related.ts'
import { MAX_DIFF_BYTES } from '../core/diff.ts'
import { ConfigError } from '../core/errors.ts'
import { relatedCommit } from '../core/related.ts'
import { ID_DIGITS, REPOSITORY_VARIABLES } from '../git/run.ts'
import type { Repository } from '../git/run.ts'
import { listTree, readBlobs } from '../git/tree.ts'
import { pathName } from '../sources/added.ts'
import { readSource } from '../sources/read.ts'
import type { GitSeam, SourceContext, SourceSpec } from '../sources/read.ts'
import { openSourceRepository } from '../sources/repository.ts'

const FLAG = '--clones'
const LINE_FEED = 0x0A
/** What a person does about a layout whose directory is no clone of the usual shape. */
const SCRIPT_ADVICE = 'make the clone with the bench page\'s script'

/** What the reader takes from the machine: the environment and platform the sources read, the run's abort signal, and the git seam of a spec. */
export interface ClonesContext {
  readonly env: Env
  readonly platform: NodeJS.Platform
  readonly signal?: AbortSignal
  readonly git?: GitSeam
}

function refusal(message: string): ConfigError {
  return new ConfigError([
    { path: FLAG, message },
  ])
}

/** What `lstat` finds at `path`, which it asks without following a link, or undefined when nothing is there (or a file stands where a directory should). */
async function lstatOf(path: string, place: string): Promise<Stats | undefined> {
  try {
    return await lstat(path)
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined
    throw refusal(`${place} cannot be read${codeSuffix(error)}`)
  }
}

/**
 * Whether the layout path holds a `.git` of its own: the repository above a layout path is never the case's. A layout directory that is a
 * link, which would read whichever repository the link names, and a `.git` that is a file, as a worktree's and a submodule's are, whose
 * gitfile names a repository elsewhere on the disk, are refused, so that the layout path alone is the clone.
 */
async function holdsGit(directory: string, place: string): Promise<boolean> {
  const layout = await lstatOf(directory, place)
  if (layout?.isSymbolicLink()) throw refusal(`${place} is a symbolic link: ${SCRIPT_ADVICE}`)
  const git = await lstatOf(join(directory, '.git'), place)
  if (git?.isFile()) throw refusal(`${place}'s .git is a file, as a worktree's or a submodule's is: ${SCRIPT_ADVICE}`)
  return git !== undefined
}

/** The signal of a read: the run's and the call's, whichever are given. */
function stopOf(...signals: readonly (AbortSignal | undefined)[]): AbortSignal | undefined {
  const given = signals.filter(signal => signal !== undefined)
  return given.length > 1
    ? AbortSignal.any(given)
    : given[0]
}

/** The lines of a file: its line feeds, and one more when its last byte is not one. */
function countLines(content: Uint8Array): number {
  let lines = 0
  for (const byte of content) {
    if (byte === LINE_FEED) lines++
  }
  return content.length > 0 && content.at(-1) !== LINE_FEED
    ? lines + 1
    : lines
}

/**
 * The line count of each file the case's `refutedBy` names that the read commit holds as a regular file: the
 * commit's tree is listed once, keeping those paths as the diff names them, and the blobs are read through
 * one `cat-file`. A link, a gitlink and a path the commit does not hold are not in the map.
 */
async function refutationLines(repository: Repository, suiteCase: PanelCase, commit: string | undefined): Promise<Map<string, number>> {
  const lines = new Map<string, number>()
  const named = new Set((suiteCase.refutedBy ?? []).map(({ file }) => file))
  if (named.size === 0 || commit === undefined) return lines
  // At most 16 locations of at most 4096 characters, so the listing never passes the cap that would make it `undefined`.
  const listed = await listTree(repository, commit, path => named.has(pathName(path))) ?? []
  const files = listed.filter(({ mode }) => mode === '100644' || mode === '100755')
  const contents = files.length === 0
    ? []
    : await readBlobs(repository, files, MAX_DIFF_BYTES)
  for (const [position, file] of files.entries()) lines.set(pathName(file.path), countLines(contents[position]))
  return lines
}

/**
 * Reads each case's change from the clone under `clones`, an absolute path, at the layout `<host>/<owner>/<name>`
 * of the case's repository, and never fetches. For each case:
 *
 * 1. a layout path with no `.git` of its own is a missing clone, before any git runs, so the repository above
 *    it is never read; a layout directory that is a link, and a `.git` that is a file, are refused first;
 * 2. the repository is opened by the sources' opener at `--clones`, with none of the environment's variables
 *    that name a repository (`GIT_DIR` and its kin), and refused unless the layout path is its top level and
 *    its object format matches the length of the case's commit;
 * 3. the case's commit must resolve to itself, else it is missing (depth 2 for a range case, 1 for a paths
 *    case). A range case's base the clone lacks is a missing commit at depth 2 when the commit has no parent in
 *    the clone, a shallow boundary, and a refusal when the commit has one that is not the base;
 * 4. the change is read by `readSource`, as a range `<base>...<commit>` or the paths at the commit with the
 *    default skips off, with no `exclude` and no `send`, since the core applies each configuration's;
 * 5. the lines of each file `refutedBy` names are counted at the read commit;
 * 6. the reader of related code is opened on the clone at the read commit (`openRelatedCode`, which lists the commit's files once), so
 *    the judgments of the `on` arm read the clone again by id, and a commit it cannot read is refused here, before any call.
 *
 * @throws CaseMissingError for a clone or a commit a fetch brings
 * @throws ConfigError for a clone or a change that cannot be read as the case asks, as the sources, the reader of related code and the git
 * runner word it
 * @throws GitError when a git call fails, as one does for an object a partial clone lacks
 */
export function openClones(clones: string, context: ClonesContext): CaseReader {
  const env = Object.fromEntries(Object.entries(context.env).filter(([name]) => !REPOSITORY_VARIABLES.includes(name)))
  return async (suiteCase, signal) => {
    const directory = cloneDirectory(clones, suiteCase.repo)
    const place = relative(clones, directory)
    const { change } = suiteCase
    const base = 'range' in change
      ? change.range
      : undefined
    const fetch: Fetch = {
      repo: suiteCase.repo,
      commit: suiteCase.commit,
      depth: base === undefined
        ? 1
        : 2,
    }

    if (!await holdsGit(directory, place)) throw new CaseMissingError('clone', fetch)

    const source: SourceContext = {
      cwd: directory,
      env,
      platform: context.platform,
      signal: stopOf(context.signal, signal),
      git: context.git,
    }
    const repository = await openSourceRepository(source, FLAG)
    if (repository.prefix !== '') throw refusal(`${place} is not the top level of a repository: ${SCRIPT_ADVICE}`)
    if (suiteCase.commit.length !== ID_DIGITS[repository.objectFormat]) {
      throw refusal(`${place} names its objects with ${repository.objectFormat}, and the case's commit has ${suiteCase.commit.length} hex digits`)
    }

    if (await repository.resolveCommit(suiteCase.commit) !== suiteCase.commit) throw new CaseMissingError('commit', fetch)
    if (base !== undefined && await repository.resolveCommit(base) !== base) {
      if (await repository.resolveCommit(`${suiteCase.commit}^`) === undefined) throw new CaseMissingError('commit', fetch)
      throw refusal(`the base ${base.slice(0, 7)} of the case is not in the clone of ${suiteCase.repo}, and is not the parent of ${suiteCase.commit.slice(0, 7)}: fetch the history between them by hand`)
    }

    const spec: SourceSpec = 'range' in change
      ? { kind: 'range', range: `${change.range}...${suiteCase.commit}` }
      : {
          kind: 'paths',
          paths: change.paths,
          at: suiteCase.commit,
          skips: false,
        }
    const read = await readSource(spec, source)
    const related = await openRelatedCode({ ...source, source: read.source, flag: FLAG })
    return {
      diff: read.diff,
      source: read.source,
      leftOut: read.leftOut,
      lines: await refutationLines(repository, suiteCase, relatedCommit(read.source) ?? undefined),
      ...related === undefined
        ? {}
        : { related },
    }
  }
}
