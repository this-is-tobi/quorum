/**
 * The panel suite: a `suite.yaml` of `kind: panel`, whose cases are findings with known answers in a
 * repository's history. A case names a repository, a commit, the change the panel reads (a range of
 * commits, or paths at the commit), one finding and its label, and ships no code, so a panel suite is
 * `suite.yaml` alone. It is read as every suite is (`suite.ts`): the file once, checked as plain data and
 * by a strict schema, no message quoting it.
 *
 * What a case's change holds is read from a clone the person made: quorum never fetches. The bench runs
 * no git, so it validates a case through a `CaseReader` its caller hands it (the CLI's `src/cli/clones.ts`
 * is its one implementation), and asks each configuration whether it runs the case's profile and its
 * estimate keeps the finding, with the checks a judgment runs and no model.
 */

import { join } from 'node:path'
import { z } from 'zod'
import { configPath, parseConfig } from '../config/schema.ts'
import { firstLineOutside, splitDiff } from '../core/diff.ts'
import { repositoryPathProblem } from '../core/documents.ts'
import { ConfigError } from '../core/errors.ts'
import type { ConfigIssue } from '../core/errors.ts'
import { PROFILE_ID_PATTERN } from '../core/profile.ts'
import { relatedCommit } from '../core/related.ts'
import { RULE_ID } from '../core/rules.ts'
import type { GivenFinding, LeftOutFile, Quorum, RelatedCodeReader, ReviewSource } from '../core/types.ts'
import { configurationLabel } from './records.ts'
import { commitSchema, idSchema, isDay, loadPatchSuite, locationSchema, MAX_CASES, MAX_FILE, MAX_PATCH_TOTAL_BYTES, MAX_REPO, MAX_TRIALS, readSuiteData, repeatedIds, sha256, textOf, textSchema } from './suite.ts'
import type { CasePath, Location, Suite, SuiteData } from './suite.ts'

/** The arms a judgment is made under, which a record of a judgment names: `records.ts` holds them, so that it need not import this module, which imports it for `configurationLabel`. */
export { ARM_WORDS, ARMS } from './records.ts'
export type { Arm } from './records.ts'

/** The most characters of a finding's category: a finder's own cap. */
const MAX_CATEGORY = 80
/** The most paths a case's change may name, and the most locations a false case's refutations may hold. */
const MAX_PATHS = 16
const MAX_REFUTATIONS = 16

/** The finding a case holds, which the panel judges: what a finder's reply says of a finding, less its quote. */
export interface CaseFinding {
  readonly profile: string
  /** The file the finding cites, as the change's diff names it. */
  readonly file: string
  readonly line: number
  readonly category: string
  /** The finding's summary, which the voters read. */
  readonly claim: string
  /** The id of the rule the finding cites, which a profile that lists rules sends for the file and one that requires a rule asks for. */
  readonly rule?: string
}

/** The change a case's panel reads: the commits `<range>...<commit>`, or the files `paths` at the commit. */
export type CaseChangeSpec = { readonly range: string } | { readonly paths: readonly string[] }

/** A finding with a known answer, in the history of a repository. */
export interface PanelCase {
  readonly id: string
  readonly date?: string
  /** For people: it never reaches a model. */
  readonly note?: string
  readonly repo: string
  readonly commit: string
  readonly change: CaseChangeSpec
  readonly finding: CaseFinding
  /** Whether the finding is true: what the panel should keep. */
  readonly label: boolean
  /** Where the label comes from: an advisory, which names a true finding, or a person's own reading. */
  readonly labelSource: 'advisory' | 'hand'
  /** Where code the case's change does not show refutes the finding: a false case's alone. */
  readonly refutedBy?: readonly Location[]
}

/** A panel suite once read: its cases as written and its two hashes. */
export interface PanelSuite {
  readonly kind: 'panel'
  readonly name: string
  readonly trials?: number
  readonly cases: readonly PanelCase[]
  /**
   * `sha256:` and the hex SHA-256 of what a judgment depends on: the `trials`, and each case's id with the hex
   * SHA-256 of its repository, commit, change and finding. A note, a date, a label or a refutation is not in
   * it, so a change of one re-scores a run and sends no other judgment.
   */
  readonly reviewHash: string
  /** `sha256:` and the hex SHA-256 of the bytes of `suite.yaml`, so it moves with any byte of the file. */
  readonly scoringHash: string
}

/** A suite of either kind, once read. */
export type BenchSuite
  = | { readonly kind: 'patch', readonly suite: Suite }
    | { readonly kind: 'panel', readonly suite: PanelSuite }

/** Where a repository's clone sits under the directory of the clones: `<host>/<owner>/<name>`. */
export interface ClonePlace {
  readonly host: string
  readonly owner: string
  readonly name: string
}

/** `https://`, a host of dot-separated labels of lowercase letters, digits and dashes, and two more segments: no credentials, port, query or fragment. */
const REPOSITORY = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)*)\/([\w.-]+)\/([\w.-]+)$/
const DOT_GIT = /\.git$/

/**
 * Where the clone of `repo` sits: the host, the owner and the name of `https://<host>/<owner>/<name>`, the
 * name less a trailing `.git`, or undefined for any other text. The text is read as written, never through
 * `URL`, whose path normalization would turn `/a/%2e%2e/b` into `/b`: no segment is `.` or `..`, so no
 * place leaves the directory of the clones.
 */
export function clonePlace(repo: string): ClonePlace | undefined {
  const match = repo.length > MAX_REPO
    ? null
    : REPOSITORY.exec(repo)
  if (match === null) return undefined
  const [, host, owner, written] = match
  const name = written.replace(DOT_GIT, '')
  return [owner, name].some(segment => segment === '' || segment === '.' || segment === '..')
    ? undefined
    : { host, owner, name }
}

/**
 * The place of `repo`'s clone, for a repository a case names, which the suite's schema held to one.
 *
 * @throws {RangeError} when `repo` has no place
 */
function placeOf(repo: string): ClonePlace {
  const place = clonePlace(repo)
  if (place === undefined) throw new RangeError('repo must be an https:// URL of a repository: https://<host>/<owner>/<name>')
  return place
}

/**
 * The directory of `repo`'s clone under `clones`: `<clones>/<host>/<owner>/<name>`.
 *
 * @throws {RangeError} when `repo` has no place
 */
export function cloneDirectory(clones: string, repo: string): string {
  const { host, owner, name } = placeOf(repo)
  return join(clones, host, owner, name)
}

/** The finding a case holds, as `Quorum.judge` takes it: its claim is the summary, and its rule is the finding's, when it cites one. */
export function givenOf(finding: CaseFinding): GivenFinding {
  return {
    profile: finding.profile,
    file: finding.file,
    line: finding.line,
    category: finding.category,
    summary: finding.claim,
    ...finding.rule === undefined
      ? {}
      : { rule: finding.rule },
  }
}

const REPOSITORY_WORDS = 'must be an https:// URL of a repository, https://<host>/<owner>/<name>, with no credentials, port, query or fragment'
const PATH_WORDS = 'must be a path of the repository: relative, with no empty, . or .. segment'
const PATHS_WORDS = `must hold 1 to ${MAX_PATHS} paths`

const changeSchema = z.strictObject({
  range: commitSchema.optional(),
  paths: z.array(z.string().refine(path => repositoryPathProblem(path) === undefined, { error: PATH_WORDS })).min(1, { error: PATHS_WORDS }).max(MAX_PATHS, { error: PATHS_WORDS }).optional(),
}).superRefine((change, context) => {
  const has = [change.range, change.paths].filter(field => field !== undefined).length
  if (has !== 1) {
    context.addIssue({
      code: 'custom',
      message: has === 0
        ? 'must hold range or paths'
        : 'must hold range or paths, not both',
    })
  }
}).transform((change): CaseChangeSpec => change.range === undefined
  ? { paths: change.paths ?? [] }
  : { range: change.range })

const findingSchema = z.strictObject({
  profile: z.string().regex(PROFILE_ID_PATTERN),
  file: textOf(MAX_FILE),
  line: z.int().min(1),
  category: textOf(MAX_CATEGORY),
  claim: textSchema,
  rule: z.string().regex(RULE_ID).optional(),
})

const caseSchema = z.strictObject({
  id: idSchema,
  date: z.string().refine(isDay, { error: 'must be a date written YYYY-MM-DD' }).optional(),
  note: textSchema.optional(),
  repo: z.string().refine(repo => clonePlace(repo) !== undefined, { error: REPOSITORY_WORDS }),
  commit: commitSchema,
  change: changeSchema,
  finding: findingSchema,
  label: z.boolean(),
  labelSource: z.enum(['advisory', 'hand']),
  refutedBy: z.array(locationSchema).min(1).max(MAX_REFUTATIONS, { error: `must hold at most ${MAX_REFUTATIONS} locations` }).optional(),
}).superRefine((entry, context) => {
  const flag = (path: string[], message: string): void => {
    context.addIssue({ code: 'custom', path, message })
  }
  if ('range' in entry.change && entry.change.range === entry.commit) flag(['change', 'range'], 'must not be the case\'s commit')
  if (entry.label && entry.refutedBy !== undefined) flag(['refutedBy'], 'is only for a false case')
  if (!entry.label && entry.labelSource === 'advisory') flag(['labelSource'], 'is advisory, which names a true finding: a false case\'s is hand')
})

export const panelSuiteSchema = z.strictObject({
  name: idSchema,
  kind: z.literal('panel'),
  trials: z.int().min(1).max(MAX_TRIALS).optional(),
  cases: z.array(caseSchema).min(1).max(MAX_CASES, { error: `must hold at most ${MAX_CASES} cases` }),
})

/**
 * The review hash: `sha256:` and the hex SHA-256 of the JSON of the `trials` (null when none) and the cases,
 * each as its id and the hex SHA-256 of the JSON of what a judgment of it depends on, in the code-unit order
 * of the ids, which are unique.
 */
function reviewHashOf(trials: number | undefined, cases: readonly PanelCase[]): string {
  const hashed = cases.map(({ id, repo, commit, change, finding }): [string, string] => [
    id,
    sha256(JSON.stringify([
      repo,
      commit,
      'range' in change
        ? change.range
        : null,
      'paths' in change
        ? change.paths
        : null,
      finding.profile,
      finding.file,
      finding.line,
      finding.category,
      finding.claim,
      finding.rule ?? null,
    ])),
  ]).sort(([first], [second]) => first < second
    ? -1
    : 1)
  return `sha256:${sha256(JSON.stringify({ trials: trials ?? null, cases: hashed }))}`
}

/** A panel suite from the `suite.yaml` read: its schema, then its repeated ids. */
function panelSuiteOf({ data, bytes, file }: SuiteData): PanelSuite {
  const header = parseConfig(panelSuiteSchema, data, file)
  const at: CasePath = (index, ...segments) => configPath(['cases', index, ...segments], file)
  const ids = repeatedIds(header.cases, at)
  if (ids.length > 0) throw new ConfigError(ids)
  return {
    kind: 'panel',
    name: header.name,
    trials: header.trials,
    cases: header.cases,
    reviewHash: reviewHashOf(header.trials, header.cases),
    scoringHash: `sha256:${sha256(bytes)}`,
  }
}

/**
 * Read the suite in `directory`, whichever its kind: `suite.yaml` is read once, and a `kind` of `panel`
 * is a panel suite, which holds `suite.yaml` alone (a `cases/` directory beside it is not read), while no
 * `kind` or `patch` is the patch suite `loadSuite` reads. `label` stands for the directory in the issues.
 *
 * @throws ConfigError as `loadSuite` does, with every issue the file's data has or the first problem of
 * its bytes; a `kind` that is neither is `kind: must be patch or panel`
 */
export async function loadBenchSuite(directory: string, label = directory): Promise<BenchSuite> {
  const read = await readSuiteData(directory, label)
  return read.data.kind === 'panel'
    ? {
        kind: 'panel',
        suite: panelSuiteOf(read),
      }
    : { kind: 'patch', suite: await loadPatchSuite(directory, label, read) }
}

/** What a reader made of a case's change: the diff the panel reads, where it came from, what the read left out, the lines of each refuting file at the read commit, and the reader of its related code. */
export interface CaseChange {
  readonly diff: string
  readonly source: ReviewSource
  readonly leftOut: readonly LeftOutFile[]
  /** The line count of each file of the case's `refutedBy` that the read commit holds as a regular file. */
  readonly lines: ReadonlyMap<string, number>
  /**
   * The reader of the clone at the case's read commit, which the judgments of the `on` arm give the votes of the lenses that ask. The bench runs no
   * git, so the caller that reads the change opens it; a case with none has an `on` judgment that fails, and a reader of 8a's, which gives none, still reads.
   */
  readonly related?: RelatedCodeReader
}

/** What a fetch brings: `commit` of `repo`, its history `depth` commits deep (2 gives a range case its base's side). */
export interface Fetch {
  readonly repo: string
  readonly commit: string
  readonly depth: 1 | 2
}

/** The clone lacks what a case needs, which a fetch brings: the clone itself, or the case's commit. */
export class CaseMissingError extends Error {
  readonly what: 'clone' | 'commit'
  readonly fetch: Fetch

  constructor(what: 'clone' | 'commit', fetch: Fetch) {
    super(`the clone lacks its ${what}`)
    this.name = 'CaseMissingError'
    this.what = what
    this.fetch = fetch
  }
}

/**
 * Reads a case's change from its clone and never fetches.
 *
 * @throws CaseMissingError for what a fetch brings
 * @throws ConfigError for a clone or a change that cannot be read as the case asks
 */
export type CaseReader = (suiteCase: PanelCase, signal?: AbortSignal) => Promise<CaseChange>

/** A configuration as the validation sees it: the path of its file as given, none for the usual resolution, and the quorum and the `send` its estimate runs under. */
export interface PanelConfiguration {
  readonly path?: string
  readonly quorum: Pick<Quorum, 'estimate' | 'budgets'>
  readonly send?: readonly string[]
}

/** A selected case whose clone lacks something: its index in the suite, its id, what a fetch brings, and the place of its clone, where a repository's `.git` and non-`.git` spellings meet. */
export interface MissingCase {
  readonly index: number
  readonly id: string
  readonly what: 'clone' | 'commit'
  readonly place: ClonePlace
  readonly fetch: Fetch
}

/** What validating the cases read: the change of each case that could be read, by case id, and each case that could not. */
export interface PanelCheck {
  readonly changes: ReadonlyMap<string, CaseChange>
  readonly missing: readonly MissingCase[]
}

/**
 * The fetches that bring what `missing` lacks: one for each clone's place and commit, so a repository written with and without `.git` is one, at the
 * larger depth, in the order of the first case that needs it and with the spelling of its repository.
 */
export function fetchesOf(missing: readonly MissingCase[]): Fetch[] {
  const fetches = new Map<string, Fetch>()
  for (const { place, fetch } of missing) {
    const key = `${place.host}/${place.owner}/${place.name} ${fetch.commit}`
    const earlier = fetches.get(key)
    if (earlier === undefined) {
      fetches.set(key, fetch)
    } else if (earlier.depth < fetch.depth) {
      fetches.set(key, { ...earlier, depth: fetch.depth })
    }
  }
  return [
    ...fetches.values(),
  ]
}

/** The path of an issue in `suite.yaml`, at the case it is about: `cases.<n>` and the segments after it. */
type IssuePath = (...segments: PropertyKey[]) => string

/** Why the read left a file out, as an issue words it: the reason, and the rule of a skipped or a held file. */
function leftOutWords(entry: LeftOutFile): string {
  return 'rule' in entry
    ? `${entry.reason}: ${entry.rule}`
    : entry.reason
}

/** The issues a case's finding has against the change read: its file must be a section of the diff, and its line in a hunk. */
function findingIssues(finding: CaseFinding, change: CaseChange, at: IssuePath): ConfigIssue[] {
  const sections = splitDiff(change.diff)
  if (!sections.has(finding.file)) {
    const left = change.leftOut.find(({ file }) => file === finding.file)
    return [
      {
        path: at('finding', 'file'),
        message: left === undefined
          ? 'is not a file of the change, as its diff --git header names it'
          : `the read left it out (${leftOutWords(left)})`,
      },
    ]
  }
  const outside = firstLineOutside(sections, finding.file, finding.line, finding.line)
  return outside === undefined
    ? []
    : [
        {
          path: at('finding', 'line'),
          message: `line ${outside} is not in a hunk of the change`,
        },
      ]
}

/** The issues the refutations of a case have against the read commit's files: each a regular file, holding its lines. */
function refutationIssues(suiteCase: PanelCase, change: CaseChange, at: IssuePath): ConfigIssue[] {
  const short = (relatedCommit(change.source) ?? suiteCase.commit).slice(0, 7)
  const issues: ConfigIssue[] = []
  for (const [position, { file, end }] of (suiteCase.refutedBy ?? []).entries()) {
    const held = change.lines.get(file)
    if (held === undefined) {
      issues.push({
        path: at('refutedBy', position, 'file'),
        message: `is no regular file of the read commit ${short}`,
      })
    } else if (end > held) {
      issues.push({
        path: at('refutedBy', position),
        message: `line ${end} is past the ${held} lines the file holds at the read commit ${short}`,
      })
    }
  }
  return issues
}

/**
 * The issues of a configuration against a case: it must run the case's profile, and its estimate of the judgment must pass.
 * A case whose clone is missing has no `change` yet, so its configurations are asked the first half alone.
 */
function configurationIssues(finding: CaseFinding, change: CaseChange | undefined, configurations: readonly PanelConfiguration[], at: IssuePath): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  for (const [position, { path, quorum, send }] of configurations.entries()) {
    // The label a progress line gives it.
    const label = configurationLabel(position, path)
    if (!Object.hasOwn(quorum.budgets, finding.profile)) {
      issues.push({
        path: at('finding', 'profile'),
        message: `names the profile "${finding.profile}", which ${label} does not run`,
      })
      continue
    }
    if (change === undefined) continue
    try {
      quorum.estimate({
        diff: change.diff,
        send,
        findings: [
          givenOf(finding),
        ],
      })
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error
      for (const { message } of error.issues) {
        issues.push({
          path: at('finding'),
          message: `${label}: ${message}`,
        })
      }
    }
  }
  return issues
}

/**
 * Validate the `selected` cases of `suite` through `reader`, which reads each case's change from its clone,
 * and ask each configuration about each case. For each case, in the suite's order:
 *
 * 1. its change is read, once: a `CaseMissingError` is collected in `missing` and is no issue (each configuration
 *    is still asked whether it runs the finding's profile, which needs no change), a `ConfigError`
 *    becomes an issue at `cases.<n>.change` for each of its messages, and any other failure rejects with an
 *    error that names the case;
 * 2. the changes read are held to `maxBytes` (64 MiB by default) in all: the case that passes it gets that
 *    issue, and no later case is read;
 * 3. the finding's file must be a section of the change as its `diff --git` header names it, and its line a
 *    row of a hunk, and each location of `refutedBy` a regular file of the read commit holding its lines;
 * 4. each configuration must run the finding's profile, and its estimate of judging the finding must pass.
 *
 * `label` stands for the directory in the issues, each at `<label>/suite.yaml: cases.<n>`, `n` the case's
 * index in the suite. Every issue is thrown at once.
 *
 * @throws ConfigError with every issue found
 * @throws Error naming the case, for a failure of the reader that is neither of the two it reports
 */
export async function checkPanelCases(suite: PanelSuite, selected: readonly PanelCase[], reader: CaseReader, configurations: readonly PanelConfiguration[], options: { readonly label: string, readonly signal?: AbortSignal, readonly maxBytes?: number }): Promise<PanelCheck> {
  const { signal, maxBytes = MAX_PATCH_TOTAL_BYTES } = options
  const file = `${options.label}/suite.yaml`
  const indexOf = new Map(suite.cases.map(({ id }, index) => [id, index]))
  const ordered = selected.map((suiteCase) => {
    const index = indexOf.get(suiteCase.id)
    if (index === undefined) throw new RangeError('a selected case is no case of the suite')
    return { suiteCase, index }
  }).sort((first, second) => first.index - second.index)

  const issues: ConfigIssue[] = []
  const changes = new Map<string, CaseChange>()
  const missing: MissingCase[] = []
  let total = 0
  for (const { suiteCase, index } of ordered) {
    signal?.throwIfAborted()
    const at: IssuePath = (...segments) => configPath(['cases', index, ...segments], file)
    const named = (error: unknown): Error => new Error(`${at()}: ${error instanceof Error
      ? error.message
      : String(error)}`, { cause: error })
    let change: CaseChange
    try {
      change = await reader(suiteCase, signal)
    } catch (error) {
      if (error instanceof CaseMissingError) {
        missing.push({
          index,
          id: suiteCase.id,
          what: error.what,
          place: placeOf(suiteCase.repo),
          fetch: error.fetch,
        })
        issues.push(...configurationIssues(suiteCase.finding, undefined, configurations, at))
      } else if (error instanceof ConfigError) {
        for (const { message } of error.issues) {
          issues.push({
            path: at('change'),
            message,
          })
        }
      } else {
        throw signal?.aborted
          ? error
          : named(error)
      }
      continue
    }
    total += Buffer.byteLength(change.diff)
    if (total > maxBytes) {
      issues.push({
        path: at(),
        message: 'takes the changes read over 64 MiB in total',
      })
      break
    }
    changes.set(suiteCase.id, change)
    issues.push(...findingIssues(suiteCase.finding, change, at), ...refutationIssues(suiteCase, change, at))
    try {
      issues.push(...configurationIssues(suiteCase.finding, change, configurations, at))
    } catch (error) {
      throw named(error)
    }
  }
  if (issues.length > 0) throw new ConfigError(issues)
  return { changes, missing }
}
