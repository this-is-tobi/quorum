/**
 * The `quorum post` subcommand: it posts a review a job saved on the GitHub pull request of the run's own `pull_request` event,
 * and is the one command that holds a write token. It reads the token, the repository, the event and the API URL from the
 * environment GitHub gives a job, the result from a file, and nothing else: it calls no model, reads no config and runs no git.
 * Everything it does to GitHub is `post` of `src/github/`, which reads no environment; this module reads it all, refuses what
 * it should not run on before any request, and says what happened in fixed words.
 */

import { createReadStream } from 'node:fs'
import { resolve } from 'node:path'
import { deadlineRule, envValue, KEY_VARIABLES, PROFILE_ID } from '../config/env.ts'
import type { Env } from '../config/env.ts'
import { systemClock, wait } from '../core/clock.ts'
import { decodeDiff } from '../core/diff.ts'
import { ConfigError } from '../core/errors.ts'
import { outcome } from '../core/outcome.ts'
import { inertLine } from '../core/sanitize.ts'
import type { ReviewSource } from '../core/types.ts'
import { VERSION } from '../core/version.ts'
import { GitHubFailure } from '../github/client.ts'
import { MAX_EVENT_BYTES, readEvent } from '../github/event.ts'
import type { PullEvent } from '../github/event.ts'
import { post } from '../github/post.ts'
import type { PostOptions, PostWork } from '../github/post.ts'
import { postedAsAnotherLogin, PostStopped, recordLines, stoppedLines, waitLine } from '../github/words.ts'
import { CLAUDE_TOKEN_VARIABLES } from '../providers/claude-code.ts'
import { presets } from '../providers/presets.ts'
import type { ActionComment } from '../report/payload.ts'
import { readResult } from '../report/read.ts'
import { publicView } from '../report/view.ts'
import { errorLines, EXIT, parseFlags } from './io.ts'
import type { CliIO } from './io.ts'
import { checkOutputs, reportPlan, writeOutputs } from './outputs.ts'
import type { OutputFile } from './outputs.ts'
import { readResultText } from './report.ts'

export const POST_USAGE = [
  'Usage: quorum post [options] [result]',
  '',
  'Post a saved review on the GitHub pull request of this run\'s event: the summary comment, updated in place, and one review of line comments.',
  '',
  'Options:',
  '      --comments <which>            both, summary or lines (both by default); it has no effect with --no-result',
  '      --comment-profile <id>        Post line comments of this profile only; repeat it for several',
  '      --comment-confidence <level>  Post line comments at this confidence only: high, medium, low or unreviewed; repeat it',
  '      --max-comments <n>            Post at most this many line and file comments, 20 by default; the others stay in the summary',
  '      --author <login>              The login the token posts as, github-actions[bot] by default; any other token needs it',
  '      --allow-incomplete            Conclude pass, as the review would with it, when every gap is a vote that failed in passing',
  '      --no-result                   Say on the pull request that its head\'s review wrote no result',
  '  -o, --output <format>=<path>      Also write a report of the result: markdown or sarif; repeat it',
  '      --dry-run                     Read the pull request and say what would be posted, and post nothing',
  '  -h, --help                        Print this help and exit',
  '',
].join('\n')

const OPTIONS = {
  comments: { type: 'string', multiple: true },
  'comment-profile': { type: 'string', multiple: true },
  'comment-confidence': { type: 'string', multiple: true },
  'max-comments': { type: 'string', multiple: true },
  author: { type: 'string', multiple: true },
  'allow-incomplete': { type: 'boolean' },
  'no-result': { type: 'boolean' },
  output: { type: 'string', short: 'o', multiple: true },
  'dry-run': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const

/** The variables that hold a model's key: the roles' and their aliases, each preset's own, and Claude Code's tokens. Sorted, each once. */
export const MODEL_KEY_VARIABLES: readonly string[] = [
  ...new Set([
    ...KEY_VARIABLES,
    ...Object.values(presets).flatMap(preset => preset.apiKeyEnv ?? []),
    ...CLAUDE_TOKEN_VARIABLES,
  ]),
].sort()

const DEFAULT_API_URL = 'https://api.github.com'
const DEFAULT_DEADLINE_MS = 600_000
const DEFAULT_MAX_COMMENTS = 20
/** The most line and file comments one review carries: GitHub answers a review of 50 only after its time limit, and refuses one of 100. */
const MAX_COMMENTS = 25
/** The login the token of a workflow's job posts as. */
const DEFAULT_AUTHOR = 'github-actions[bot]'
const COMMENT_WHICH = ['both', 'summary', 'lines'] as const
const CONFIDENCES: readonly ActionComment['confidence'][] = ['high', 'medium', 'low', 'unreviewed']
const OUTPUT_FORMATS: readonly string[] = ['markdown', 'sarif']
/** A GitHub login: letters, digits and single hyphens, none at either end, 39 characters at most, and the `[bot]` an app's login ends in. */
const LOGIN = /^(?=[A-Za-z0-9-]{1,39}(?:\[bot\])?$)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?:\[bot\])?$/
/** `owner/name`, as GitHub names a repository: a name that is `.` or `..` would change the path of every request. */
const REPOSITORY = /^[A-Z0-9][A-Z0-9-]{0,38}\/(?!\.{1,2}$)[\w.-]{1,100}$/i
/** The name of an event, as GitHub writes one. */
const EVENT_NAME = /^[a-z_]{1,64}$/
const MAX_COMMENTS_FORM = /^[1-9]\d{0,2}$/
/** The hosts a plain `http` API URL may name: this machine, where the specs and a local forge run. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '[::1]', 'localhost'])

const NOT_EVENT_FILE = 'GITHUB_EVENT_PATH is not set, or names no file quorum post can read'
const NOT_PULL_REQUEST_EVENT = 'the event file is not a pull request event quorum post reads'
const COMMENTS_WORDS = '--comments takes both, summary or lines'
const MAX_COMMENTS_WORDS = '--max-comments takes a whole number from 1 to 25'
const AUTHOR_WORDS = '--author takes a GitHub login'

/** Why a result whose source is no range of commits is no review of a pull request's head: a diff names no commit, and the others hold changes no commit of the pull request does. */
const NOT_RANGE: Readonly<Record<Exclude<ReviewSource['kind'], 'range'>, string>> = {
  diff: 'the result names no commit, so it is no review of this pull request\'s head',
  local: 'the result is of a local review, so it is no review of this pull request\'s head',
  staged: 'the result is of a staged review, so it is no review of this pull request\'s head',
  paths: 'the result is of a path review, so it is no review of this pull request\'s head',
}

/** A refusal of this subcommand: it names a flag or a variable and holds no part of what the user typed. */
function problem(message: string): ConfigError {
  return new ConfigError([
    { path: '', message },
  ])
}

type Values = ReturnType<typeof parseFlags<typeof OPTIONS>>['values']

/** What the flags ask, each checked. */
interface Flags {
  readonly comments: typeof COMMENT_WHICH[number]
  readonly profiles?: ReadonlySet<string>
  readonly confidences?: ReadonlySet<ActionComment['confidence']>
  readonly maxComments: number
  readonly author: string
  readonly allowIncomplete: boolean
  /** The result file, or `undefined` for `--no-result`. */
  readonly result?: string
  readonly outputs: readonly OutputFile[]
  readonly dryRun: boolean
}

function oneOf<T extends string>(allowed: readonly T[], value: string): value is T {
  return (allowed as readonly string[]).includes(value)
}

/** The value of a flag that takes one, `fallback` when it is not given; a flag given twice is refused with `words`. */
function single(given: readonly string[] | undefined, fallback: string, words: string): string {
  if (given === undefined) return fallback
  if (given.length !== 1) throw problem(words)
  return given[0]!
}

/** Every value of a repeatable flag, each checked by `read`, or `undefined` when it is not given. */
function every<T>(given: readonly string[] | undefined, read: (value: string) => T): ReadonlySet<T> | undefined {
  return given === undefined
    ? undefined
    : new Set(given.map(read))
}

/** The `--output` files, which are a markdown or a SARIF report of the result. */
function outputsOf(values: Values, io: CliIO): readonly OutputFile[] {
  const { outputs } = reportPlan({ output: values.output }, io)
  if (outputs.some(({ format }) => !OUTPUT_FORMATS.includes(format))) throw problem('quorum post writes markdown or sarif with --output')
  return outputs
}

/**
 * The flags, checked in the order of the refusals' table, the first that fails speaking. A result file is the one argument, and is
 * given exactly when `--no-result` is not.
 *
 * @throws ConfigError a flag error, which `runPost` prints with the usage
 */
function flagsOf(values: Values, positionals: readonly string[], io: CliIO): Flags {
  const comments = single(values.comments, 'both', COMMENTS_WORDS)
  if (!oneOf(COMMENT_WHICH, comments)) throw problem(COMMENTS_WORDS)
  const confidences = every(values['comment-confidence'], (value) => {
    if (!oneOf(CONFIDENCES, value)) throw problem('--comment-confidence takes high, medium, low or unreviewed')
    return value
  })
  const profiles = every(values['comment-profile'], (value) => {
    if (!PROFILE_ID.test(value)) throw problem('--comment-profile takes a profile id')
    return value
  })
  const maxComments = single(values['max-comments'], String(DEFAULT_MAX_COMMENTS), MAX_COMMENTS_WORDS)
  if (!MAX_COMMENTS_FORM.test(maxComments) || Number(maxComments) > MAX_COMMENTS) throw problem(MAX_COMMENTS_WORDS)
  const author = single(values.author, DEFAULT_AUTHOR, AUTHOR_WORDS)
  if (!LOGIN.test(author)) throw problem(AUTHOR_WORDS)
  const outputs = outputsOf(values, io)
  if (values['no-result'] === true) {
    if (positionals.length > 0) throw problem('--no-result takes no result file')
    if (outputs.length > 0) throw problem('--output needs a result: --no-result writes no report')
  } else if (positionals.length === 0) {
    throw problem('quorum post needs a result file, or --no-result')
  } else if (positionals.length > 1) {
    throw problem(`takes one result file, and ${positionals.length - 1} more argument(s) were given`)
  }
  return {
    comments,
    profiles,
    confidences,
    maxComments: Number(maxComments),
    author,
    allowIncomplete: values['allow-incomplete'] === true,
    result: positionals[0],
    outputs,
    dryRun: values['dry-run'] === true,
  }
}

/** The model key the environment holds, if it holds one: the variable that is set to anything but blank. */
function modelKeyIn(env: Env): string | undefined {
  return MODEL_KEY_VARIABLES.find(name => envValue(env, name) !== undefined)
}

/** The event's name checked: only a `pull_request` event is one this command posts on. */
function requirePullRequestEvent(env: Env): void {
  const name = envValue(env, 'GITHUB_EVENT_NAME')
  if (name === undefined || !EVENT_NAME.test(name)) throw problem('quorum post runs on a pull_request event, and GITHUB_EVENT_NAME names none')
  if (name !== 'pull_request') throw problem(`quorum post runs on a pull_request event, and this run's event is ${name}`)
}

/** The event file the run names, read under `MAX_EVENT_BYTES`, one byte past which the read stops, and checked by its own fields alone. */
async function readEventFile(io: CliIO): Promise<PullEvent> {
  const path = envValue(io.env, 'GITHUB_EVENT_PATH')
  if (path === undefined) throw problem(NOT_EVENT_FILE)
  let text: string | undefined
  try {
    text = await decodeDiff(createReadStream(resolve(io.cwd, path), { end: MAX_EVENT_BYTES }), MAX_EVENT_BYTES)
  } catch {
    throw problem(NOT_EVENT_FILE)
  }
  if (text === undefined) throw problem(NOT_PULL_REQUEST_EVENT)
  return readEvent(text)
}

/** The characters that start a query or a fragment: the paths of the requests are appended to the URL, so neither may be in it. */
const QUERY_OR_FRAGMENT = /[?#]/

/** Whether `value` is an API URL a token may be sent to: `https`, or `http` to this machine, with no user information, no query and no fragment. */
function isApiUrl(value: string): boolean {
  if (QUERY_OR_FRAGMENT.test(value) || !URL.canParse(value)) return false
  const url = new URL(value)
  if (url.username !== '' || url.password !== '') return false
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
}

/** The API URL: `QUORUM_GITHUB_API_URL`, else `GITHUB_API_URL`, else GitHub's own. The variable that holds one that is refused is named. */
function apiUrlOf(env: Env): string {
  for (const name of ['QUORUM_GITHUB_API_URL', 'GITHUB_API_URL']) {
    const value = envValue(env, name)
    if (value === undefined) continue
    if (!isApiUrl(value)) throw problem(`${name} must be an https URL, or http to 127.0.0.1, ::1 or localhost`)
    return value
  }
  return DEFAULT_API_URL
}

/** The command's deadline in milliseconds: `QUORUM_POST_TIMEOUT_MS` as a deadline variable is read, else ten minutes. */
function deadlineOf(env: Env): number {
  const name = 'QUORUM_POST_TIMEOUT_MS'
  const value = envValue(env, name)
  if (value === undefined) return DEFAULT_DEADLINE_MS
  const read = deadlineRule(name, value)
  if ('issue' in read) throw problem(`${name} ${read.issue.message}`)
  return read.number
}

/** What the run posts: the review's result, once it is read and found to be of this pull request's head, or the word that it wrote none. */
async function workOf(io: CliIO, flags: Flags, event: PullEvent): Promise<PostWork> {
  if (flags.result === undefined) return { kind: 'no-result' }
  const view = publicView(readResult(await readResultText(io.cwd, flags.result, io.stdin)))
  const { source } = view.meta
  if (source.kind !== 'range') throw problem(NOT_RANGE[source.kind])
  if (source.head !== event.head) throw problem('the result is of another commit than this pull request\'s head')
  for (const id of flags.profiles ?? []) {
    if (!Object.hasOwn(view.meta.profiles, id)) throw problem(`--comment-profile names ${id}, which is no profile of the result`)
  }
  return {
    kind: 'result',
    view,
    outcome: outcome(view, { allowIncomplete: flags.allowIncomplete }),
  }
}

/** A line of stderr: fixed words and numbers, passed through `inertLine` whole. */
function say(io: CliIO, line: string): void {
  io.stderr.write(`${inertLine(line)}\n`)
}

/** What a run holds once every refusal has passed: what to post, how, and on what. */
interface Ready {
  readonly options: PostOptions
  readonly work: PostWork
}

/**
 * Every refusal, in order, and then the `--output` files: the checks of the flags are `flagsOf`'s, so the first is the model key
 * the environment must not hold, then the token, the repository, the event, its file, the fork, the API URL, the deadline, the
 * result, its head and the profile filter. Nothing is sent before the last one has passed, and the files are written before the
 * first request, so a job summary holds the Markdown whatever GitHub does.
 *
 * @throws ConfigError a refusal, which names a variable or a flag and never a value
 */
async function prepare(io: CliIO, flags: Flags): Promise<Ready> {
  const { env } = io
  const key = modelKeyIn(env)
  if (key !== undefined) throw problem(`quorum post holds no model key, and ${key} is set: move it to the review job`)
  const token = envValue(env, 'GITHUB_TOKEN')
  if (token === undefined) throw problem('GITHUB_TOKEN is not set: quorum post posts with the token given there')
  const repository = envValue(env, 'GITHUB_REPOSITORY')
  if (repository === undefined || !REPOSITORY.test(repository)) throw problem('GITHUB_REPOSITORY is not set, or is not owner/name')
  requirePullRequestEvent(env)
  const event = await readEventFile(io)
  if (event.baseRepository !== repository) throw problem('the event is of another repository than GITHUB_REPOSITORY')
  if (event.headRepository !== repository) throw problem('the pull request comes from a fork, and quorum post does not post on one')
  const apiUrl = apiUrlOf(env)
  const deadlineMs = deadlineOf(env)
  const work = await workOf(io, flags, event)
  await checkOutputs(flags.outputs)
  if (work.kind === 'result') await writeOutputs(flags.outputs, work.view, work.outcome)
  const clock = io.clock ?? systemClock
  return {
    work,
    options: {
      apiUrl,
      token,
      userAgent: `quorum/${VERSION}`,
      time: {
        clock,
        pause: async (ms, signal) => wait(clock, ms, signal),
      },
      deadlineMs,
      signal: io.signal ?? new AbortController().signal,
      onWait: record => say(io, waitLine(record)),
      repository,
      pull: event.number,
      head: event.head,
      author: flags.author,
      comments: flags.comments,
      profiles: flags.profiles,
      confidences: flags.confidences,
      maxComments: flags.maxComments,
      dryRun: flags.dryRun,
    },
  }
}

/** The stop a failure of GitHub's is, which names what had been posted: `post` ends in a `PostStopped`, and a bare `GitHubFailure` is one that posted nothing. */
function stopOf(error: unknown, options: PostOptions): PostStopped | undefined {
  if (error instanceof PostStopped) return error
  return error instanceof GitHubFailure
    ? new PostStopped({
        failure: error,
        head: options.head,
        deadlineMs: options.deadlineMs,
        posted: undefined,
      })
    : undefined
}

/**
 * The exit code of a run that ended with `error`, and its lines. The class of the error decides, never its message: an aborted
 * signal is `interrupted` and 130, a refusal is its line and 2, a stop of GitHub's is its fixed words and 3, and any other failure
 * is a bug, written as the CLI's other commands write one. No line holds a word of a reply or the token.
 */
function ended(io: CliIO, error: unknown, options?: PostOptions): number {
  if (io.signal?.aborted) {
    say(io, 'interrupted')
    return EXIT.interrupted
  }
  if (error instanceof ConfigError) {
    io.stderr.write(`${errorLines(error)}\n`)
    return EXIT.usage
  }
  const stop = options === undefined
    ? undefined
    : stopOf(error, options)
  if (stop === undefined) {
    io.stderr.write(`${errorLines(error)}\n`)
  } else {
    for (const line of stoppedLines(stop)) say(io, line)
  }
  return EXIT.runtime
}

/**
 * Run `quorum post` and return the process exit code: the flags, then every refusal before any request, the `--output` files,
 * and `post`. It posts on the pull request of `GITHUB_EVENT_PATH`'s `pull_request` event with `GITHUB_TOKEN`: the summary
 * comment, updated in place, and the line comments of a review, as `post` of `src/github/` does it. Its settings are the flags
 * and these variables, none of them a model's: `GITHUB_TOKEN`, `GITHUB_REPOSITORY`, `GITHUB_EVENT_NAME`, `GITHUB_EVENT_PATH`, the
 * API URL (`QUORUM_GITHUB_API_URL`, else `GITHUB_API_URL`, else GitHub's) and `QUORUM_POST_TIMEOUT_MS`. It holds no model key and
 * refuses a run whose environment does, so the write token and a model's key are never in one job.
 *
 * stdout stays empty. Every line is on stderr, as fixed words, numbers, short commits and the validated `--author`, each through
 * `inertLine`: no line holds a word of a reply of GitHub's, and the token is written nowhere. It exits 0 for a post, a dry run or
 * nothing to post (a closed pull request, one that moved past the head), 2 for a usage error or a refusal, with the usage for a
 * flag's alone, 3 when GitHub refused, failed or ran out the deadline (what was posted stands, and a re-run finishes it) or when
 * what it posted is by another login than `--author`, and 130 with `interrupted` when its signal aborts.
 *
 * `argv` is what follows `post`.
 */
export async function runPost(io: CliIO, argv: readonly string[] = io.argv.slice(1)): Promise<number> {
  let flags: Flags
  try {
    const { values, positionals } = parseFlags(argv, OPTIONS)
    if (values.help) {
      io.stdout.write(POST_USAGE)
      return EXIT.ok
    }
    flags = flagsOf(values, positionals, io)
  } catch (error) {
    if (!(error instanceof ConfigError)) return ended(io, error)
    io.stderr.write(`${errorLines(error)}\n${POST_USAGE}`)
    return EXIT.usage
  }
  let ready: Ready
  try {
    ready = await prepare(io, flags)
  } catch (error) {
    return ended(io, error)
  }
  try {
    const record = await post(ready.options, ready.work)
    for (const line of recordLines(record)) say(io, line)
    return postedAsAnotherLogin(record)
      ? EXIT.runtime
      : EXIT.ok
  } catch (error) {
    return ended(io, error, ready.options)
  }
}
