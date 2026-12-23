/**
 * The fingerprint of a configuration: the HMAC-SHA-256, under a salt the run keeps, of a canonical form
 * of the resolved settings that names no provider. The bench keys its records by it, and refuses two
 * configurations that resolve alike.
 *
 * The form holds every setting a review uses but the key: the profiles that run, in run order, each with
 * its id, prompts, lenses, policy and failOn, the do-not-report text it starts from, the documents its
 * config names (each its cleaned text and the hash of the text as read, and no key when it has none, so a
 * profile with no document keeps the form it had), its review rules (each its id, text and paths, a rules
 * file's with the hash of its text as read) and `requireRule` when it is set, so a profile with no rule keeps
 * the form it had, its `paths`, `maxFindings` and `changedLinesOnly` when it holds them (a built-in profile's own included), so a
 * profile that sets none keeps the form it had and a `code-review` that asks for another `maxFindings` is another
 * configuration, and its research provider and each lens's provider written
 * out in place of their names; every field of a provider defined as data but its key, the values of
 * `headers`, `query` and `extraBody` and the whole base URL included, `timeoutMs` and `retries` among them;
 * a provider object as its config key, its model and the `timeoutMs` and `retries` it states, so one that
 * states none keeps the form it had, and never the `worstCase` or the `room` it states, which are code like its
 * `complete`; `concurrency` (`auto` when unset), `maxFindings`, `partTokens`, `maxReviewTokens` and `reviewTimeoutMs` as the review applies
 * them, defaults filled in, `findingsCap` when the config sets one, so a configuration that sets none keeps the form it had, `exclude` when the config lists a pattern, and `send` when it lists a file. It
 * holds no `maxScannerIssues`, and no profile's `testCoverage` or lens's `testCoverage`: a bench review reads no report (no suite case carries one),
 * so none of the three changes what it sends, and a configuration that names `best-practices` keeps the fingerprint it had before the profile read test
 * coverage. Once a case carries a report, they go in. It holds no lens's `relatedCode` either: a patch review reads no related code, so the flags of
 * the built-in profiles and the config's `relatedCode` change nothing it sends, and every patch fingerprint is the one it was. It
 * holds no config-file path, no warning and no provider name, so the same settings under other names are one
 * configuration, and a rotated key keeps a run. A `claude-code` provider's resolved command path is one of its
 * settings, so it is in the form.
 *
 * The form can hold a secret (a credential kept in a header, a query parameter or the base path), so it
 * never leaves this module but through a hash: not written, not logged, not put in an error message. Only the HMAC
 * does, and `providerIdentity`, the same form of one provider less its `timeoutMs` and `retries`, whose text the state layer hashes into the name of an entry and never keeps.
 *
 * What it cannot see: a provider object's code (a changed implementation under the same key and model
 * needs a new run directory), and the environment a `claude-code` provider inherits.
 *
 * A panel suite's configuration is fingerprinted by another form (`kind` `panel`), of what reaches a vote alone: a
 * judgment runs no research, so the form holds no research provider, no `maxFindings` (the config's or a profile's),
 * no `findingsCap` and no `partTokens`, and per profile it leaves out `prompts.research`, `doNotReport`, the
 * profile's `do-not-report` documents (and the key of `documents` when none is left) and `testCoverage`, and each
 * lens's. It holds `kind: panel`, `concurrency`, `maxReviewTokens`, `reviewTimeoutMs`, `exclude` and `send` as the
 * patch form does, and each profile that runs as it resolves otherwise, every lens field but `testCoverage` among
 * them (a lens's `relatedCode` included, so a vote that asks for related code is another panel from one that does not), with each lens's provider
 * written out; so two configurations that differ only in what the finder does are one
 * configuration for a panel suite. It holds `relatedRules`, the version of the rules that pick related code, which the `on` arm's votes depend on: a
 * rule changed between two runs of one build moves every panel fingerprint, so `on` records of two rule sets never mix. The patch form, and every
 * fingerprint it gives, is as it was: it holds neither the flags nor the version, since a patch review reads no related code.
 */

import { createHmac, randomBytes } from 'node:crypto'
import { isPlainObject } from '../config/load.ts'
import type { ResolvedConfig, ResolvedProvider } from '../config/resolve.ts'
import { isProvider, statedFacts } from '../config/schema.ts'
import { DEFAULT_MAX_REVIEW_TOKENS, DEFAULT_REVIEW_TIMEOUT_MS } from '../core/limits.ts'
import { DEFAULT_PART_TOKENS } from '../core/parts.ts'
import { RELATED_RULES_VERSION } from '../core/related.ts'
import { DEFAULT_MAX_FINDINGS } from '../core/stages/research.ts'
import type { Profile } from '../core/types.ts'

const SALT = /^[0-9a-f]{64}$/

/** A fresh salt: 32 random bytes as 64 lowercase hex digits. */
export function newSalt(): string {
  return randomBytes(32).toString('hex')
}

/** A provider as the form holds it: a provider object by its config key, its model and the facts it states, a spec by its fields less the key. */
function providerForm(provider: ResolvedProvider): Record<string, unknown> {
  if (isProvider(provider)) {
    return {
      object: provider.id,
      model: provider.model,
      ...statedFacts(provider).stated,
    }
  }
  return Object.fromEntries(Object.entries(provider).filter(([field]) => field !== 'apiKey'))
}

/**
 * The fields of a provider's form that are no part of its identity: how long a call waits, how long a stream may show no
 * progress, how often it is tried again and whether its replies stream, which the provider states as `streams` too, and how many calls
 * its server serves at once, which it states as `slots`, and whether a review reads the window its server loaded, `loadedWindow`, and whether a request the byte bound refuses is counted by its server, `tokenCount`, each decides
 * whether or how big a request is sent, or whether a reply arrives, never what it says, so a call stored under one setting is reused under another.
 */
const OUT_OF_IDENTITY = new Set([
  'timeoutMs',
  'stallTimeoutMs',
  'retries',
  'stream',
  'streams',
  'slots',
  'loadedWindow',
  'tokenCount',
])

/**
 * A provider's identity, as the saved state keys its entries by: the form `providerForm` gives it, less `timeoutMs`,
 * `stallTimeoutMs`, `retries`, `stream`, `streams`, `slots`, `loadedWindow` and `tokenCount` (a call stored under one deadline is reused under another; every other field still moves it), as JSON with the keys
 * of every object sorted, so the same provider written in another order is one. The bench's fingerprint keeps them all.
 * It can hold a secret: only ever hash it.
 */
export function providerIdentity(provider: ResolvedProvider): string {
  const form = Object.fromEntries(Object.entries(providerForm(provider)).filter(([field]) => !OUT_OF_IDENTITY.has(field)))
  return JSON.stringify(form, sortKeys)
}

/**
 * A profile as the form holds it: less its `testCoverage` and each lens's, which no bench review reads (it passes no report), so the form of a
 * profile that reads test coverage is the one it had before, and less each lens's `relatedCode`, which a patch review never reads (a patch names
 * no commit to read related code at), so the form of a built-in profile whose lenses ask for it is the one it had before.
 */
function profileForm(profile: Profile): Omit<Profile, 'testCoverage'> {
  const { testCoverage: _read, ...rest } = profile
  return {
    ...rest,
    lenses: profile.lenses.map(({ testCoverage: _asked, relatedCode: _related, ...lens }) => lens),
  }
}

/**
 * A profile as a panel suite's form holds it: what reaches a vote. Less what only the finder reads, its research prompt, its
 * `doNotReport` text and its `do-not-report` documents (no `documents` key when none is left), its `paths` and its `maxFindings`, and less the
 * `testCoverage` of the profile and of each lens, as `profileForm` leaves it. Every other field is held as the profile resolves.
 */
function panelProfileForm(profile: Profile): object {
  const { testCoverage: _read, doNotReport: _unread, paths: _finders, maxFindings: _asked, prompts, documents, ...rest } = profile
  const kept = documents?.filter(({ kind }) => kind !== 'do-not-report') ?? []
  return {
    ...rest,
    prompts: { vote: prompts.vote },
    ...kept.length === 0
      ? {}
      : { documents: kept },
    lenses: profile.lenses.map(({ testCoverage: _asks, ...lens }) => lens),
  }
}

/** The form of the provider a profile binds by `name`; a name the config holds no provider under is a RangeError, never a silent gap. */
function boundForm(config: ResolvedConfig, name: string): unknown {
  if (!Object.hasOwn(config.providers, name)) throw new RangeError('a profile names a provider the config does not hold')
  return providerForm(config.providers[name])
}

/** The form of each lens's provider, by the lens's id. */
function votersForm(config: ResolvedConfig, voters: Readonly<Record<string, string>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(voters).map(([lens, name]) => [
    lens,
    boundForm(config, name),
  ]))
}

/** A plain object with its keys in code-unit order, so the text does not depend on the order the config wrote. */
function sortKeys(_key: string, value: unknown): unknown {
  return isPlainObject(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
    : value
}

/** What a fingerprint is of: a patch suite's configuration, whose review runs the finder and the panel, or a panel suite's, whose judgment runs the panel alone. */
export type SuiteKind = 'patch' | 'panel'

/**
 * What both forms hold of a configuration's limits and what it reads: `concurrency`, `maxReviewTokens` and `reviewTimeoutMs` as the
 * review applies them, defaults filled in, and `exclude` and `send` when the config lists any.
 */
function limitsForm(config: ResolvedConfig): Record<string, unknown> {
  return {
    concurrency: config.concurrency ?? 'auto',
    maxReviewTokens: config.maxReviewTokens ?? DEFAULT_MAX_REVIEW_TOKENS,
    reviewTimeoutMs: config.reviewTimeoutMs ?? DEFAULT_REVIEW_TIMEOUT_MS,
    ...config.exclude === undefined
      ? {}
      : { exclude: config.exclude },
    ...config.send === undefined
      ? {}
      : { send: config.send },
  }
}

/** A panel suite's form of a configuration (see the header): what reaches a vote, and nothing of the finder. */
function panelSettings(config: ResolvedConfig): string {
  return JSON.stringify({
    kind: 'panel',
    relatedRules: RELATED_RULES_VERSION,
    ...limitsForm(config),
    profiles: config.profiles.map(({ profile, voters }) => ({
      profile: panelProfileForm(profile),
      voters: votersForm(config, voters),
    })),
  }, sortKeys)
}

/**
 * The canonical text of a configuration's settings: JSON with the keys of every object sorted, arrays in
 * their order. `kind` picks the form: a patch suite's, the default, or a panel suite's, which holds what reaches
 * a vote alone. It can hold a secret: hash it with `fingerprint`, and never write, log or print it.
 *
 * @throws {RangeError} when a profile names a provider the config does not hold: its research provider too, for a patch suite.
 */
export function canonicalSettings(config: ResolvedConfig, kind: SuiteKind = 'patch'): string {
  if (kind === 'panel') return panelSettings(config)
  const profiles = config.profiles.map(({ profile, research, voters }) => ({
    profile: profileForm(profile),
    research: boundForm(config, research),
    voters: votersForm(config, voters),
  }))
  return JSON.stringify({
    ...limitsForm(config),
    maxFindings: config.maxFindings ?? DEFAULT_MAX_FINDINGS,
    ...config.findingsCap === undefined
      ? {}
      : { findingsCap: config.findingsCap },
    partTokens: config.partTokens ?? DEFAULT_PART_TOKENS,
    profiles,
  }, sortKeys)
}

/**
 * The fingerprint of a configuration under a run's salt: the HMAC-SHA-256 of its canonical settings (of the
 * form `kind` picks, a patch suite's by default), as 64 lowercase hex digits.
 *
 * @throws {RangeError} when `salt` is not 64 lowercase hex digits (the message never holds it), or a profile names a provider the config does not hold.
 */
export function fingerprint(config: ResolvedConfig, salt: string, kind: SuiteKind = 'patch'): string {
  if (!SALT.test(salt)) throw new RangeError('the salt must be 64 lowercase hex digits')
  return createHmac('sha256', Buffer.from(salt, 'hex')).update(canonicalSettings(config, kind)).digest('hex')
}
