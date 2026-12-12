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
import type { ProviderCheck } from '../core/check.ts'
import { systemClock } from '../core/clock.ts'
import { ConfigError } from '../core/errors.ts'
import type { Provider } from '../core/ports.ts'
import { inertLine } from '../core/sanitize.ts'
import { errorLines, EXIT, parseFlags } from './io.ts'
import type { CliIO } from './io.ts'
import { colorFor } from './outputs.ts'
import { checkWriter } from './view/check.ts'
import { progressMode } from './view/progress.ts'
import type { ProgressMode } from './view/progress.ts'

export const CHECK_USAGE = [
  'Usage: quorum check [options]',
  '',
  'Check each provider the selected profiles use with a few fixed requests, and print the settings that fix what failed.',
  '',
  'Options:',
  '  -c, --config <path>      Read this config file, over QUORUM_CONFIG',
  '  -p, --profile <id>       Check the providers of only this profile; repeat it to check several',
  '      --progress <mode>    How progress is shown: auto, live, plain, json or none, over QUORUM_PROGRESS',
  '  -h, --help               Print this help and exit',
  '',
].join('\n')

const OPTIONS = {
  config: { type: 'string', short: 'c' },
  profile: { type: 'string', short: 'p', multiple: true },
  progress: { type: 'string', multiple: true },
  help: { type: 'boolean', short: 'h' },
} as const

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
 * Run `quorum check` and return the process exit code. It reads the config as a review does (`--config`, `QUORUM_CONFIG`,
 * `--profile` or `QUORUM_PROFILES`), then checks every provider the selected profiles use once, all at once, and shows the
 * check as a review is shown (`--progress`, `QUORUM_PROGRESS`): on stderr, the config's warnings, then `checking <n>
 * provider(s): <ids>`, then each provider's lines as its check ends and `checked <n> provider(s): <p> passed, <f> did not`;
 * on a terminal a panel under them names the request each waiting provider is on and for how long, and off one a line says
 * so after a quiet minute; under `--progress json` the events. The settings the checks confirmed are written on stdout as YAML. No
 * file is written, and no text of a repository or a review is sent. It states its progress as events (`check:start`, then each
 * provider's `check:request`s and `check:end`), which the writer of the mode renders.
 *
 * It exits 0 when every provider passed, 3 when any did not or the run failed, 2 for a usage or config error, and 130 with
 * `interrupted` on stderr when its signal is aborted, as a review and the bench do: the panel is erased, and the cursor shown,
 * before it. The writer is made once the arguments are read, as a review's is, so a config error and an interrupt are written
 * as the mode writes a line (a `cli:line` under `--progress json`, no `interrupted` under `none`); only an error of the
 * arguments, a refused `--progress` included, is text with the usage, since it comes before the check is shown.
 */
export async function runCheck(io: CliIO, argv: readonly string[]): Promise<number> {
  let mode: ProgressMode
  let configPath: string | undefined
  let profiles: string[] | undefined
  try {
    const { values, positionals } = parseFlags(argv, OPTIONS)
    if (values.help) {
      io.stdout.write(CHECK_USAGE)
      return EXIT.ok
    }
    if (values.config === '') {
      throw new ConfigError([
        { path: '--config', message: 'must name a file' },
      ])
    }
    if (positionals.length > 0) throw problem(`takes no argument, and ${positionals.length} were given`)
    mode = progressMode({
      flag: values.progress,
      env: io.env,
      terminal: io.stderr.isTTY === true,
      view: 'full',
    })
    configPath = values.config
    profiles = values.profile
  } catch (error) {
    io.stderr.write(`${errorLines(error)}\n${CHECK_USAGE}`)
    return EXIT.usage
  }
  const clock = io.clock ?? systemClock
  const writer = checkWriter(mode, {
    stderr: io.stderr,
    env: io.env,
    platform: io.platform ?? process.platform,
    clock,
    // The live view's colour is a review's `auto` over a terminal, which `live` being the mode says stderr is: `NO_COLOR` removes it.
    color: colorFor('auto', true, io.env.NO_COLOR),
  })
  io.exitHooks?.add(writer.restore)
  try {
    const { config, warnings } = await loadConfig({
      cwd: io.cwd,
      env: io.env,
      configPath,
      selection: profiles === undefined
        ? undefined
        : { ids: profiles, path: '--profile' },
    })
    const built = buildProviders(config.providers, io.env)
    const names = providersUsed(config.profiles)
    for (const warning of warnings) writer.line('warning', `warning: ${warning}`)
    writer.sink({ type: 'check:start', providers: names })
    // Resolution kept every provider a profile uses, so each name is found.
    const checks = await Promise.all(names.map(async name => checkProvider(built.get(name) as Provider, {
      signal: io.signal,
      clock,
      events: writer.sink,
    })))
    // A provider that never met the signal resolves, and its `check:end` is dropped: an abort is no finished check.
    io.signal?.throwIfAborted()
    await writer.close()
    writer.summary()
    io.stdout.write(checkFragment(checks))
    return checks.every(check => check.passed)
      ? EXIT.ok
      : EXIT.runtime
  } catch (error) {
    await writer.close()
    if (io.signal?.aborted) {
      writer.line('notice', 'interrupted')
      return EXIT.interrupted
    }
    for (const line of errorLines(error).split('\n')) writer.line('error', line)
    return error instanceof ConfigError
      ? EXIT.usage
      : EXIT.runtime
  } finally {
    writer.restore()
    io.exitHooks?.delete(writer.restore)
  }
}
