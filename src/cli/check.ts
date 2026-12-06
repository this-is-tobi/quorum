/**
 * The `quorum check` subcommand: it reads the config as a review does, checks each provider the selected profiles use with a few
 * fixed requests (`checkProvider`), says what it found in code words and numbers, and prints the settings that fix what failed
 * as YAML on stdout. It sends no text of a repository or a review, writes no file, and no line quotes a word of a server or a model.
 */

import { stringify } from 'yaml'
import { loadConfig } from '../config/load.ts'
import { buildProviders } from '../config/from-config.ts'
import { CHECK_CAP_TOKENS, CHECK_LIMIT_TOKENS, checkProvider } from '../core/check.ts'
import type { ProviderCheck } from '../core/check.ts'
import { systemClock } from '../core/clock.ts'
import { ConfigError } from '../core/errors.ts'
import type { Provider } from '../core/ports.ts'
import { inertLine } from '../core/sanitize.ts'
import { OLLAMA_OPENAI_WORDS } from '../core/servers.ts'
import { errorLines, EXIT, parseFlags } from './io.ts'
import type { CliIO } from './io.ts'
import { kindWords, loadedWindowHead, unreadFailureWords } from './view/lines.ts'

export const CHECK_USAGE = [
  'Usage: quorum check [options]',
  '',
  'Check each provider the selected profiles use with a few fixed requests, and print the settings that fix what failed.',
  '',
  'Options:',
  '  -c, --config <path>      Read this config file, over QUORUM_CONFIG',
  '  -p, --profile <id>       Check the providers of only this profile; repeat it to check several',
  '  -h, --help               Print this help and exit',
  '',
].join('\n')

const OPTIONS = {
  config: { type: 'string', short: 'c' },
  profile: { type: 'string', short: 'p', multiple: true },
  help: { type: 'boolean', short: 'h' },
} as const

/** The lines of the first request: whether the server was reached, and what to look at when it was not. */
function reachedLine(id: string, { reached }: ProviderCheck): string {
  const failure = reached.failure === undefined
    ? ''
    : ` (${kindWords(reached.failure)})`
  switch (reached.outcome) {
    case 'answered':
      return `${id}: reached, its key accepted`
    case 'unreachable':
      return `${id}: not reached${failure}: check baseUrl, and that the server runs`
    case 'key-refused':
      return `${id}: its key was refused${failure}: check apiKey or its variable`
    case 'failed':
      return reached.failure?.kind === 'timeout'
        ? `${id}: failed${failure}: check that the server runs, or raise timeoutMs`
        : `${id}: failed${failure}: check model and baseUrl`
  }
}

function jsonLine(id: string, { json }: ProviderCheck): string | undefined {
  switch (json) {
    case 'works':
      return `${id}: JSON mode works`
    case 'prompt-works':
      return `${id}: JSON mode failed, prompt mode works: set structuredOutput: prompt`
    case 'fails':
      return `${id}: JSON mode failed`
    case undefined:
      return undefined
  }
}

function answerLine(id: string, { answer, lowered }: ProviderCheck): string | undefined {
  switch (answer) {
    case 'reply':
      return `${id}: answers in its reply`
    case 'reply-with-thinking-lowered':
      return `${id}: answers only in its reasoning, and in its reply with thinking lowered to ${lowered ?? 'off'}: set thinking: ${lowered ?? 'off'}`
    case 'reasoning-only':
      return `${id}: answers only in its reasoning`
    case undefined:
      return undefined
  }
}

function limitLine(id: string, { limit }: ProviderCheck): string | undefined {
  if (limit === undefined) return undefined
  switch (limit.outcome) {
    case 'honoured':
      return `${id}: the reply limit is honoured`
    case 'ignored':
      return limit.outputTokens === undefined
        ? `${id}: the reply limit is ignored: a reply past the limit of ${CHECK_LIMIT_TOKENS} tokens came back`
        : `${id}: the reply limit is ignored: ${limit.outputTokens} tokens came back for a limit of ${CHECK_LIMIT_TOKENS}`
    case 'misreported':
      return `${id}: the reply limit is reported wrongly: the reply was cut with no cut-off reported`
    case 'unknown':
      return limit.failure === undefined
        ? `${id}: the reply limit could not be checked`
        : `${id}: the reply limit could not be checked: its request failed (${kindWords(limit.failure)})`
  }
}

/** The line of what the server said of its window: the head and the failure words are the review's own, the tail is the check's. */
function windowLine(id: string, { window }: ProviderCheck): string | undefined {
  const { stated, discovery } = window
  if (discovery === undefined) return undefined
  if (discovery.kind === 'refused') return `${id}: ${OLLAMA_OPENAI_WORDS}`
  if (discovery.kind === 'unread') {
    if (discovery.failure === 'not-loaded') {
      return `${id}: the model is not loaded on the server, so its window could not be read: load it${stated === undefined
        ? ''
        : ` with a window of at least ${stated} tokens`}`
    }
    return `${id}: the server's loaded window could not be read (${unreadFailureWords(discovery.failure, discovery.status)}): set loadedWindow: off to skip the read`
  }
  const { window: loaded } = discovery
  // A read that names no window names nothing to fix: for a provider with no preset it is only the check for an Ollama server.
  if (loaded === undefined) return undefined
  if (stated === undefined) return `${id}: the server loaded a window of ${loaded} tokens`
  return loaded < stated
    ? `${loadedWindowHead(id, loaded, stated)}: set contextTokens: ${loaded}`
    : `${id}: the server loaded a window of ${loaded} tokens, and contextTokens ${stated} fits it`
}

function slotsLine(id: string, { window }: ProviderCheck): string | undefined {
  const { discovery } = window
  return discovery?.kind === 'read' && discovery.slots !== undefined
    ? `${id}: the server serves ${discovery.slots} calls at once`
    : undefined
}

function countLine(id: string, { count }: ProviderCheck): string | undefined {
  if (count === undefined) return undefined
  if ('failure' in count) return `${id}: the server's count failed (${kindWords(count.failure)}): set tokenCount: bytes, or update the server`
  if (count.bound === undefined || count.tokens <= count.bound) {
    return `${id}: the server counts ${count.tokens} tokens for a request the byte bound puts at ${count.bound ?? 0} or less`
  }
  return `${id}: the server counted ${count.tokens} tokens, more than the byte bound's ${count.bound}`
}

/**
 * The lines of one provider's check, each only when its request ran, in the order the requests settle them: the server reached, the
 * JSON mode, where the answer sat, the reply limit, the loaded window, the slots, the count, the cap, and the verdict. Each is the
 * provider's id, code words and numbers; none holds a word of a reply, an error or a server.
 */
export function checkLines(check: ProviderCheck): string[] {
  const id = check.provider.id
  return [
    reachedLine(id, check),
    jsonLine(id, check),
    answerLine(id, check),
    limitLine(id, check),
    windowLine(id, check),
    slotsLine(id, check),
    countLine(id, check),
    check.capped
      ? `${id}: stopped at the check's cap of ${CHECK_CAP_TOKENS} tokens`
      : undefined,
    check.passed
      ? `${id}: passed`
      : `${id}: did not pass`,
  ].filter(line => line !== undefined)
}

/** The settings the checks confirmed, as the YAML a config takes: `providers:` and each provider with a setting to write. Empty when none has one. */
export function checkFragment(checks: readonly ProviderCheck[]): string {
  const providers = Object.fromEntries(checks.filter(check => Object.keys(check.settings).length > 0).map(check => [check.provider.id, check.settings]))
  return Object.keys(providers).length === 0
    ? ''
    : stringify({ providers }).split('\n').map(line => inertLine(line)).join('\n')
}

/** A usage error of this subcommand: it names no flag and holds no part of what the user typed. */
function problem(message: string): ConfigError {
  return new ConfigError([
    { path: '', message },
  ])
}

/** The names of the providers the profiles use, research first then voters, each once, in first-use order. */
function providersUsed(profiles: ReadonlyArray<{ readonly research: string, readonly voters: Readonly<Record<string, string>> }>): string[] {
  return [
    ...new Set(profiles.flatMap(({ research, voters }) => [
      research,
      ...Object.values(voters),
    ])),
  ]
}

/**
 * Run `quorum check` and return the process exit code. It reads the config as a review does (`--config`, `QUORUM_CONFIG`, `--profile`
 * or `QUORUM_PROFILES`), writes the config's warnings, then checks every provider the selected profiles use once, all at once. Its
 * lines are written on stderr: `checking <n> provider(s): <ids>` before the checks run, then, once every check ended, each
 * provider's lines in that order and `checked <n> provider(s): <p> passed, <f> did not`. The settings the checks confirmed are written on stdout as YAML. No file is
 * written, and no text of a repository or a review is sent.
 *
 * It exits 0 when every provider passed, 3 when any did not or the run failed, 2 for a usage or config error, and 130 with `interrupted`
 * on stderr when its signal is aborted, as a review and the bench do.
 */
export async function runCheck(io: CliIO, argv: readonly string[]): Promise<number> {
  try {
    const { values, positionals } = parseFlags(argv, OPTIONS)
    if (values.help) {
      io.stdout.write(CHECK_USAGE)
      return EXIT.ok
    }
    if (positionals.length > 0) throw problem(`takes no argument, and ${positionals.length} were given`)
    const { config, warnings } = await loadConfig({
      cwd: io.cwd,
      env: io.env,
      configPath: values.config,
      selection: values.profile === undefined
        ? undefined
        : { ids: values.profile, path: '--profile' },
    })
    const built = buildProviders(config.providers, io.env)
    const names = providersUsed(config.profiles)
    const write = (line: string): void => {
      io.stderr.write(`${inertLine(line)}\n`)
    }
    for (const warning of warnings) write(`warning: ${warning}`)
    write(`checking ${names.length} provider(s): ${names.join(', ')}`)
    // Resolution kept every provider a profile uses, so each name is found.
    const checks = await Promise.all(names.map(async name => checkProvider(built.get(name) as Provider, {
      signal: io.signal,
      clock: io.clock ?? systemClock,
    })))
    for (const check of checks) {
      for (const line of checkLines(check)) write(line)
    }
    const passed = checks.filter(check => check.passed).length
    write(`checked ${checks.length} provider(s): ${passed} passed, ${checks.length - passed} did not`)
    io.stdout.write(checkFragment(checks))
    return passed === checks.length
      ? EXIT.ok
      : EXIT.runtime
  } catch (error) {
    if (io.signal?.aborted) {
      io.stderr.write('interrupted\n')
      return EXIT.interrupted
    }
    if (error instanceof ConfigError) {
      io.stderr.write(`${errorLines(error)}\n${CHECK_USAGE}`)
      return EXIT.usage
    }
    io.stderr.write(`${errorLines(error)}\n`)
    return EXIT.runtime
  }
}
