/**
 * The `quorum check` subcommand: it reads the config as a review does, checks each provider the selected profiles use with a few
 * fixed requests (`checkProvider`), says what it found in code words and numbers (the view's `checkLines`), and prints the settings
 * that fix what failed as YAML on stdout. It sends no text of a repository or a review, writes no file, and no line quotes a word of
 * a server or a model.
 */

import { stringify } from 'yaml'
import { loadConfig } from '../config/load.ts'
import { buildProviders } from '../config/from-config.ts'
import { checkProvider } from '../core/check.ts'
import type { CheckEvent, ProviderCheck } from '../core/check.ts'
import { systemClock } from '../core/clock.ts'
import { ConfigError } from '../core/errors.ts'
import type { Provider } from '../core/ports.ts'
import { inertLine } from '../core/sanitize.ts'
import { errorLines, EXIT, parseFlags } from './io.ts'
import type { CliIO } from './io.ts'
import { checkLines } from './view/check-lines.ts'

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

/** The settings the checks confirmed, as the YAML a config takes: `providers:` and each provider with a setting to write. Empty when none has one. */
export function checkFragment(checks: readonly ProviderCheck[]): string {
  const providers = Object.fromEntries(checks.filter(check => Object.keys(check.settings).length > 0).map(check => [check.provider.id, check.settings]))
  return Object.keys(providers).length === 0
    ? ''
    : stringify({ providers }).split('\n').map(line => inertLine(line)).join('\n')
}

/** Where the check's events go until the view that renders them: nowhere. */
function dropEvents(_event: CheckEvent): void {}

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
 * Run `quorum check` and return the process exit code. It reads the config as a review does (`--config`, `QUORUM_CONFIG`,
 * `--profile` or `QUORUM_PROFILES`), writes the config's warnings, then checks every provider the selected profiles use once, all
 * at once. Its lines are written on stderr: `checking <n> provider(s): <ids>` before the checks run, then, once every check ended,
 * each provider's lines in that order and `checked <n> provider(s): <p> passed, <f> did not`. The settings the checks confirmed are
 * written on stdout as YAML. No file is written, and no text of a repository or a review is sent. It states its progress as events
 * (`check:start`, then each provider's `check:request`s and `check:end`), which a sink drops until the view that renders them.
 *
 * It exits 0 when every provider passed, 3 when any did not or the run failed, 2 for a usage or config error, and 130 with
 * `interrupted` on stderr when its signal is aborted, as a review and the bench do.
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
    dropEvents({ type: 'check:start', providers: names })
    // Resolution kept every provider a profile uses, so each name is found.
    const checks = await Promise.all(names.map(async name => checkProvider(built.get(name) as Provider, {
      signal: io.signal,
      clock: io.clock ?? systemClock,
      events: dropEvents,
    })))
    for (const check of checks) {
      for (const line of checkLines(check)) write(line.text)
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
