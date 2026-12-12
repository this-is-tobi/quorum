import { ConfigError } from '../core/errors.ts'
import type { ConfigIssue } from '../core/errors.ts'
import type { Provider } from '../core/ports.ts'
import { anthropic } from './anthropic.ts'
import { claudeCode } from './claude-code.ts'
import type { ClaudeCodeAuth, ClaudeCodeOptions } from './claude-code.ts'
import { gemini } from './gemini.ts'
import { httpOrigin } from './http.ts'
import { ollama } from './ollama.ts'
import { openaiCompatible } from './openai-compatible.ts'
import type { OpenAICompatibleOptions } from './openai-compatible.ts'
import { isRecord, NOT_VISIBLE_ASCII, tokenCountIssues, wordList } from './options.ts'
import type { Auth } from './options.ts'
import { presetOf, presets, withoutPrototype } from './presets.ts'
import type { Preset, Protocol } from './presets.ts'

/** Every protocol a provider can name: the wire protocol of an HTTP adapter, or `claude-code` for the installed Claude Code CLI. */
export type ProviderProtocol = Protocol | 'claude-code'

/** Whether `protocol` names the `claude-code` adapter, which runs a CLI: it has no endpoint, so no base URL, preset or HTTP option. */
export function isClaudeCode(protocol: unknown): protocol is 'claude-code' {
  return protocol === 'claude-code'
}

/** What building a provider takes besides its spec. */
export interface BuildContext {
  /** The environment a `claude-code` provider's CLI inherits, less what its auth mode removes. Default: the adapter's own, `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>
}

/** A provider described as data: a preset, or a protocol, and the options of that protocol's adapter. */
export interface ProviderSpec extends Omit<OpenAICompatibleOptions, 'baseUrl' | 'contextTokens' | 'auth' | 'lowersThinkingTo' | 'server'> {
  preset?: string
  protocol?: string
  /** Required when the preset has no default, or without a preset; not an option of `claude-code`. */
  baseUrl?: string
  /** The adapter requires it: a spec without one is built to the adapter's issue, not refused here. */
  contextTokens?: number
  /** `Auth` on an HTTP protocol, `ClaudeCodeAuth` on `claude-code`: the adapter refuses the other kind. */
  auth?: Auth | ClaudeCodeAuth
  /** `claude-code` only: flags passed to `claude`. */
  args?: readonly string[]
  /** `claude-code` only: the executable. */
  command?: string
}

/** Each HTTP protocol's adapter. Only `openaiCompatible` is handed `maxTokensField`. */
const ADAPTERS: Readonly<Record<Protocol, (options: OpenAICompatibleOptions) => Provider>> = {
  'openai-compatible': openaiCompatible,
  anthropic,
  gemini,
  ollama,
}
const PROTOCOLS: readonly string[] = [
  ...Object.keys(ADAPTERS),
  'claude-code',
]
const TOOL_MODEL = 'runs tools on the server by itself, which quorum never allows'

/** The spec's value, or the preset's when the spec leaves it unset: a field set to `undefined` is unset, `null` is set. */
function filled<T>(value: T | undefined, preset: T | undefined): T | undefined {
  return value === undefined
    ? preset
    : value
}

/**
 * Whether `pattern` matches the whole of `model`, a visible ASCII id, in any ASCII letter case: `*` stands
 * for any text, possibly empty, and every other character for itself. No pattern holds a regular-expression
 * character today, and the escape keeps a future one literal.
 */
function matchesModel(pattern: string, model: string): boolean {
  const literals = pattern.split('*').map(part => part.replace(/[$()+.?[\\\]^{|}]/g, '\\$&'))
  return new RegExp(`^${literals.join('.*')}$`, 'i').test(model)
}

/** The tool-model patterns of the presets whose default base URL has an origin, by that origin, computed once. */
const TOOL_MODELS_AT_ORIGIN = new Map<string, string[]>()
for (const { baseUrl, toolModels } of Object.values(presets)) {
  const origin = httpOrigin(baseUrl)
  if (origin !== undefined) {
    TOOL_MODELS_AT_ORIGIN.set(origin, [
      ...TOOL_MODELS_AT_ORIGIN.get(origin) ?? [],
      ...toolModels,
    ])
  }
}

/** The patterns that hold a model: the named preset's, and those of every preset whose base URL has the origin of `baseUrl`. */
function toolModelPatterns(preset: Preset | undefined, baseUrl: unknown): readonly string[] {
  const origin = httpOrigin(baseUrl)
  return [
    ...preset?.toolModels ?? [],
    ...origin === undefined
      ? []
      : TOOL_MODELS_AT_ORIGIN.get(origin) ?? [],
  ]
}

/** `value` as an object with no prototype when it is a record, so its fields are its own; any other value as it is, for the adapter to refuse. */
function ownRecord(value: unknown): unknown {
  return isRecord(value)
    ? withoutPrototype<Record<string, unknown>>(Object.entries(value))
    : value
}

/** The fields of a spec as the builder reads them: whatever a caller or a config put in each, but the id, which is the name the spec is built under. */
type Fields = Readonly<Partial<Record<Exclude<keyof ProviderSpec, 'id'>, unknown>> & Pick<ProviderSpec, 'id'>>

/** The fields that make the builder's own decisions: the adapter is handed the others, `maxTokensField` and `lowersThinkingTo` (the preset's, never the spec's) and `server` (the preset's, `unnamed` for an openai-compatible provider with no preset, or the ollama protocol's own, never the spec's) only when it takes them. */
const BUILDER_FIELDS: ReadonlySet<string> = new Set([
  'preset',
  'protocol',
  'maxTokensField',
  'lowersThinkingTo',
  'server',
])
/** The fields of the `claude-code` adapter alone. */
const CLAUDE_CODE_FIELDS = ['args', 'command'] as const
/** The fields no HTTP adapter is handed: the builder's own, and those of the `claude-code` adapter. */
const NOT_FOR_HTTP: ReadonlySet<string> = new Set([
  ...BUILDER_FIELDS,
  ...CLAUDE_CODE_FIELDS,
])

/** The HTTP options the `claude-code` adapter is never handed: it has no server to read. */
const NOT_FOR_CLAUDE_CODE: ReadonlySet<string> = new Set([
  ...BUILDER_FIELDS,
  'env',
  'loadedWindow',
  'tokenCount',
])

/** The options of a `claude-code` adapter: the spec's own fields, and an environment from the context alone. */
function claudeCodeFields(entries: Array<[string, unknown]>, env: BuildContext['env']): Array<[string, unknown]> {
  const fields = entries.filter(([key]) => !NOT_FOR_CLAUDE_CODE.has(key))
  if (env !== undefined) fields.push(['env', env])
  return fields
}

/** The adapter of `protocol`, made from its options `fields`. */
function makeAdapter(protocol: ProviderProtocol, fields: ReadonlyArray<readonly [string, unknown]>): Provider {
  if (isClaudeCode(protocol)) return claudeCode(withoutPrototype<ClaudeCodeOptions>(fields))
  return ADAPTERS[protocol](withoutPrototype<OpenAICompatibleOptions>(fields))
}

/**
 * Build a provider from a spec: the preset fills in `baseUrl`, `auth`, `structuredOutput`, `temperature`
 * and, for `openai-compatible`, `maxTokensField`, and any of them set on the spec wins. A preset's `structuredOutput`
 * is handed over only when it is not `json`: a `json` preset is the adapter's own automatic start, which it may
 * move to prompt mode, while a `prompt` or `schema` preset's mode is explicit and never moves. The preset's
 * `lowersThinkingTo` is the level an automatic lowering of thinking sends on `openai-compatible`; no spec sets it. The preset's
 * `server` is the one whose own API an adapter reads the window it loaded from, the `ollama` protocol with no preset names `ollama`, and `openai-compatible` with no preset names `unnamed`; no spec sets it either. The `claude-code`
 * protocol has no base URL and no preset: its own fields reach its adapter as they are, and `args` and
 * `command` are refused on every other protocol. The model must be a visible ASCII id, and is refused when
 * a pattern of its preset, or of any preset whose base URL has the spec's origin, says the model runs tools
 * on the server by itself. No message repeats a value of the spec. Only the spec's own fields are read, once
 * each, so a polluted `Object.prototype` fills none of them and a getter cannot show the checks one value
 * and the adapter another; `auth`, the user's or the preset's, reaches an HTTP adapter as a copy of its
 * own fields. `context.env`, when it holds one, is the environment a `claude-code` adapter runs its CLI
 * with, read from the context's own fields as the spec's are; an HTTP adapter has no use for it.
 *
 * @throws ConfigError with every problem of the spec and of the adapter's options, before any request; the
 * spec's problems alone while the protocol, the base URL or the model is unusable
 */
export function buildProvider(spec: ProviderSpec, context: BuildContext = {}): Provider {
  const entries = Object.entries(spec)
  const own = withoutPrototype<Fields>(entries)
  const { id, model, preset: name, protocol: named, maxTokensField } = own
  const preset = name === undefined
    ? undefined
    : presetOf(name)
  const issues: ConfigIssue[] = []
  if (name !== undefined && preset === undefined) issues.push({ path: `${id}.preset`, message: `must be one of ${wordList(Object.keys(presets))}` })

  let protocol: ProviderProtocol | undefined = named === undefined
    ? preset?.protocol
    : undefined
  if (named === undefined && name === undefined) issues.push({ path: `${id}.protocol`, message: 'is required without a preset' })
  else if (named !== undefined && !(typeof named === 'string' && PROTOCOLS.includes(named))) issues.push({ path: `${id}.protocol`, message: `must be ${wordList(PROTOCOLS)}` })
  else if (named !== undefined && preset !== undefined && named !== preset.protocol) issues.push({ path: `${id}.protocol`, message: `must be ${preset.protocol}, the protocol of the ${name} preset` })
  else if (named !== undefined) protocol = named as ProviderProtocol

  const cli = isClaudeCode(protocol)
  const baseUrl = filled(own.baseUrl, preset?.baseUrl)
  // A base URL is no option of the CLI: its adapter refuses one.
  if (!cli) {
    if (baseUrl === undefined && name === undefined) issues.push({ path: `${id}.baseUrl`, message: 'is required without a preset' })
    else if (baseUrl === undefined && preset !== undefined) issues.push({ path: `${id}.baseUrl`, message: `is required: the ${name} preset has none` })
    else if (baseUrl !== undefined && typeof baseUrl !== 'string') issues.push({ path: `${id}.baseUrl`, message: 'must be a string' })
  }

  if (maxTokensField !== undefined && protocol !== undefined && protocol !== 'openai-compatible') {
    issues.push({ path: `${id}.maxTokensField`, message: 'is only for the openai-compatible protocol' })
  }
  if (protocol !== undefined && !cli) {
    for (const field of CLAUDE_CODE_FIELDS) {
      if (own[field] !== undefined) issues.push({ path: `${id}.${field}`, message: 'is only for the claude-code protocol' })
    }
  }
  // The CLI has no token count, and no adapter of it to say so: a value is checked here, then dropped with the other options it takes none of.
  if (cli) issues.push(...tokenCountIssues(id, own.tokenCount, 'the claude-code protocol has no token count: set bytes, or remove it'))
  const usableModel = typeof model === 'string' && model !== '' && !NOT_VISIBLE_ASCII.test(model)
  if (model === undefined) issues.push({ path: `${id}.model`, message: 'is required' })
  else if (!usableModel) issues.push({ path: `${id}.model`, message: 'must be a model id of visible ASCII characters, with no space' })
  else if (toolModelPatterns(preset, baseUrl).some(pattern => matchesModel(pattern, model))) issues.push({ path: `${id}.model`, message: TOOL_MODEL })
  if (protocol === undefined || (!cli && typeof baseUrl !== 'string') || !usableModel) throw new ConfigError(issues)

  const fields: Array<[string, unknown]> = cli
    ? claudeCodeFields(entries, Object.hasOwn(context, 'env')
        ? context.env
        : undefined)
    : [
        ...entries.filter(([key]) => !NOT_FOR_HTTP.has(key)),
        ['baseUrl', baseUrl],
        [
          'auth',
          ownRecord(filled(own.auth, preset?.auth)),
        ],
        [
          'structuredOutput',
          filled(own.structuredOutput, preset?.structuredOutput === 'json'
            ? undefined
            : preset?.structuredOutput),
        ],
        [
          'temperature',
          filled(own.temperature, preset?.temperature),
        ],
      ]
  if (protocol === 'openai-compatible') {
    fields.push([
      'maxTokensField',
      filled(maxTokensField, preset?.maxTokensField),
    ], [
      'lowersThinkingTo',
      preset?.lowersThinkingTo,
    ], [
      'server',
      // A provider with no preset is asked only whether its server is Ollama behind `/v1`, which the review refuses.
      preset === undefined
        ? 'unnamed'
        : preset.server,
    ])
  } else if (protocol === 'ollama') {
    // A self-hosted Ollama when no preset says otherwise: `ollama-cloud` names no server, since a hosted server's show is not the generating runner's.
    fields.push([
      'server',
      preset === undefined
        ? 'ollama'
        : preset.server,
    ])
  }
  let adapterIssues: readonly ConfigIssue[] = []
  try {
    const provider = makeAdapter(protocol, fields)
    if (issues.length === 0) return provider
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error
    adapterIssues = error.issues
  }
  throw new ConfigError([
    ...issues,
    ...adapterIssues,
  ])
}
