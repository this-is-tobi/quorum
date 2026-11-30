import type { Env } from '../config/env.ts'
import { ConfigError } from '../core/errors.ts'
import { readableForRelated, RELATED_VALUES, relatedCommit } from '../core/related.ts'
import type { RelatedCodeReader, ReviewSource } from '../core/types.ts'
import { grepNames } from '../git/grep.ts'
import { GitError, MAX_GIT_OUTPUT_BYTES } from '../git/run.ts'
import type { Repository } from '../git/run.ts'
import { listTree, readBlobs } from '../git/tree.ts'
import type { TreeEntry } from '../git/tree.ts'
import type { GitSeam } from '../sources/read.ts'
import { openSourceRepository } from '../sources/repository.ts'
import { pathOf } from './documents.ts'
import { flagOf } from './read.ts'

/** What `openRelatedCode` reads from the machine: the review's source, which names the commit related code is read at, the working directory, the environment, the platform (the layer reads no `process`), an abort signal and the git to run, as `ContextOptions` names them. */
export interface RelatedCodeOptions {
  readonly source: ReviewSource
  readonly cwd: string
  readonly env: Env
  readonly platform: NodeJS.Platform
  readonly signal?: AbortSignal
  readonly git?: GitSeam
  /** The flag a refusal names: the source's own (`--range`, `--local`, `--staged` or `--path`) when unset, and `--clones` for a reader of a clone. */
  readonly flag?: string
}

/** What the reader's caps are, which a spec lowers: the most bytes of file names the listing may keep. */
interface ReaderCaps {
  readonly listingBytes: number
}

const FLAG_OF_CLONES = '--clones'
const MIB = 1_048_576
/** The modes of a regular file: a link and a gitlink are never read. */
const FILE_MODES: ReadonlySet<string> = new Set(['100644', '100755'])
const NOT_LISTED = 'a path to read must be a file the listing holds'

/**
 * What a person does about a commit the reader cannot read: a clone's reader needs the objects whole, any other review can go without
 * related code. A listing over its cap is no object a fetch brings, so a clone's case is left out instead.
 */
function fixOf(flag: string, listingOver: boolean): string {
  if (flag !== FLAG_OF_CLONES) return 'review with --no-related-code'
  return listingOver
    ? 'leave the case out with --case'
    : 'fetch the commit\'s objects whole'
}

/** A size in the words of a message: whole MiB as MiB, else bytes. */
function sizeWords(bytes: number): string {
  return bytes % MIB === 0
    ? `${bytes / MIB} MiB`
    : `${bytes} bytes`
}

/** A listed file the reader holds: its entry, which names its blob by id, and its size, known from the listing. */
interface ListedFile {
  readonly entry: TreeEntry
  readonly size: number
}

/** The files of a listing the reader reads, by path: regular files of at most `fileBytes`, whose paths are strict UTF-8 (the listing's own gate admitted them). */
function filesOf(listing: readonly TreeEntry[]): Map<string, ListedFile> {
  const files = new Map<string, ListedFile>()
  for (const entry of listing) {
    const path = pathOf(entry.path)
    if (path !== undefined && FILE_MODES.has(entry.mode) && entry.size !== undefined && entry.size <= RELATED_VALUES.fileBytes) {
      files.set(path, { entry, size: entry.size })
    }
  }
  return files
}

/** `repository`, its calls stopped by `signal` as well as by its own, with the reason of whichever aborts first. */
function listeningTo(repository: Repository, signal: AbortSignal | undefined): Repository {
  if (signal === undefined) return repository
  const own = repository.context.signal
  return {
    ...repository,
    context: {
      ...repository.context,
      signal: own === undefined
        ? signal
        : AbortSignal.any([own, signal]),
    },
  }
}

/** What listing a commit came to: the commit resolved and its files, a commit the repository does not hold, or a listing over its cap. */
type Listing
  = | { readonly commit: string, readonly files: Map<string, ListedFile> }
    | 'missing'
    | 'over'

/** Resolves `named` to itself and lists it once, keeping the files the gates admit: by path through `readableForRelated`, then by mode and size. */
async function listCommit(repository: Repository, named: string, listingBytes: number): Promise<Listing> {
  const commit = await repository.resolveCommit(named)
  if (commit === undefined) return 'missing'
  const listing = await listTree(repository, commit, (path) => {
    const text = pathOf(path)
    return text !== undefined && readableForRelated(text)
  }, listingBytes)
  return listing === undefined
    ? 'over'
    : {
        commit,
        files: filesOf(listing),
      }
}

/**
 * Opens the reader of `openRelatedCode` with its caps, the seam of the specs. The repository is opened as the source's flag opens
 * it, the read commit resolved to itself, and the commit listed once: only the files `readableForRelated` admits by path are kept,
 * and of those the regular files of at most `fileBytes`, so a link, a gitlink and a file over the cap are never looked up or read.
 *
 * @throws ConfigError at the flag when the commit does not resolve, git fails to list it (a partial clone's missing blob among
 * them, which nothing is fetched for) or the kept names pass `caps.listingBytes`
 */
export async function openRelatedCodeWith(options: RelatedCodeOptions, caps: ReaderCaps): Promise<RelatedCodeReader | undefined> {
  const named = relatedCommit(options.source)
  if (typeof named !== 'string') return undefined
  const flag = options.flag ?? flagOf(options.source)
  const short = named.slice(0, 7)
  const refusal = (words: string, listingOver = false): ConfigError => new ConfigError([
    { path: flag, message: `related code ${words}: ${fixOf(flag, listingOver)}` },
  ])
  const unreadable = (why: string): ConfigError => refusal(`cannot read the commit ${short} it is read at (${why})`)

  const repository = await openSourceRepository({
    cwd: options.cwd,
    env: options.env,
    platform: options.platform,
    signal: options.signal,
    git: options.git,
  }, flag)
  const found = await listCommit(repository, named, caps.listingBytes).catch((error: unknown) => {
    throw error instanceof GitError
      ? unreadable(error.message)
      : error
  })
  if (found === 'missing') throw unreadable('the repository does not hold it')
  if (found === 'over') throw refusal(`would list more than ${sizeWords(caps.listingBytes)} of file names at ${short}, more than quorum reads`, true)
  const { commit, files } = found

  return {
    commit,
    lookup: (names, signal) => grepNames(listeningTo(repository, signal), commit, names, path => files.has(path), {
      nameBytes: RELATED_VALUES.nameHitsBytes,
      rowBytes: RELATED_VALUES.rowBytes,
    }),
    read: async (paths, maxBytes, signal) => {
      const asked = [
        ...new Set(paths),
      ].map((path) => {
        const file = files.get(path)
        if (file === undefined) throw new RangeError(NOT_LISTED)
        return { path, ...file }
      })
      // The sizes are the listing's, so a read that passes the bytes asked is refused before git is asked for a blob.
      if (asked.reduce((sum, { size }) => sum + size, 0) > maxBytes) return undefined
      if (asked.length === 0) return new Map()
      const blobs = await readBlobs(listeningTo(repository, signal), asked.map(({ entry }) => entry), maxBytes)
      return new Map(asked.map(({ path }, index) => [path, blobs[index]]))
    },
  }
}

/**
 * The reader of related code: what a review looks names up in and reads files from, at the commit its source reads related code at
 * (`relatedCommit`: a range's merge base, the HEAD of local and staged changes, a path review's commit), or none for a source that names
 * no commit, a diff and local changes before a first commit. The repository is opened once, as the source's flag opens it (`options.flag`
 * says another), the commit listed once with `ls-tree` and the files the gates admit kept (`readableForRelated`, regular files of at most
 * 1 MiB), names looked up through one `git grep` of the commit and files read by id, never through the working tree or a path git reads
 * as a revision. Nothing is cached: a caller keeps what it reads.
 *
 * @throws ConfigError at the flag, before any call, when the commit cannot be read (it does not resolve, or git cannot list it: a
 * partial clone lacking a blob is one, and nothing is fetched for it) or its listing holds more than 16 MiB of file names; the message
 * says how to review without related code, or at `--clones` how to fetch the commit whole, or to leave the case out when the listing is over
 * @throws GitError when git cannot be run to open the repository
 */
export function openRelatedCode(options: RelatedCodeOptions): Promise<RelatedCodeReader | undefined> {
  return openRelatedCodeWith(options, { listingBytes: MAX_GIT_OUTPUT_BYTES })
}
