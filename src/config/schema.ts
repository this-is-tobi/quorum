import { z } from 'zod'
import { MAX_DOCUMENTS, repositoryPathProblem } from '../core/documents.ts'
import { ConfigError, isSafeSegment, issuePath } from '../core/errors.ts'
import type { ConfigIssue } from '../core/errors.ts'
import { MAX_PATTERNS, patternProblem, TOO_MANY_PATTERNS } from '../core/exclude.ts'
import { MIN_PART_TOKENS } from '../core/parts.ts'
import type { Adapts, CompletionRequest, CompletionResponse, Discovery, JsonSchema, Provider } from '../core/ports.ts'
import { adaptsProblem, MAX_RETRIES, MAX_STATED_TIMEOUT_MS, MAX_TIMEOUT_MS, MIN_TIMEOUT_MS, retriesProblem, slotsProblem, streamsProblem, thinkingProblem, timeoutProblem, tokensProblem } from '../core/ports.ts'
import { FAIL_ON_LEVELS, idLengthProblem, MAX_LENSES, MAX_PROFILE_ID, MAX_PROFILES } from '../core/profile.ts'
import { ownData } from '../core/facts.ts'
import { MAX_RULES, RULE_ID } from '../core/rules.ts'
import { BUILT_IN_IDS } from '../profiles/index.ts'
import type { ProviderProtocol } from '../providers/build.ts'
import { wordList } from '../providers/options.ts'
import type { StructuredOutput } from '../providers/options.ts'
import { presets, withoutPrototype } from '../providers/presets.ts'
import type { PresetName } from '../providers/presets.ts'

/** A provider name, a profile id or a lens id: the pattern of every id the core takes. */
const NAME = /^[a-z][a-z0-9_-]*$/
/** An environment variable name, as a POSIX shell takes one. A JSON Schema pattern takes no flags, and messages print it as written. */
// eslint-disable-next-line regexp/use-ignore-case, regexp/prefer-w
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Every protocol, as a record, so the type checker reports a protocol this list misses. */
const PROTOCOLS: Readonly<Record<ProviderProtocol, true>> = {
  'openai-compatible': true,
  anthropic: true,
  gemini: true,
  ollama: true,
  'claude-code': true,
}
const STRUCTURED_OUTPUTS: Readonly<Record<StructuredOutput, true>> = { prompt: true, json: true, schema: true }

const VERSION = 'must be 1, the only config version this quorum reads: upgrade quorum to read a later one'
const TOO_MANY_DOCUMENTS = `must hold at most ${MAX_DOCUMENTS} documents`
const TOO_MANY_RULES = `must hold at most ${MAX_RULES} rules`
const TOO_MANY_RULE_FILES = `must hold at most ${MAX_DOCUMENTS} rules files`
const TOO_MANY_PROFILES = `must hold at most ${MAX_PROFILES} profiles`
const TOO_MANY_LENSES = `must hold at most ${MAX_LENSES} lenses`

const name = z.string().regex(NAME)

/** A profile's id or a lens's: a name of at most `MAX_PROFILE_ID` characters, refused by its length as `createQuorum` refuses it, so the refusal names the file and never repeats the id. */
const identifier = name.max(MAX_PROFILE_ID, {
  error: issue => idLengthProblem(String(issue.input).length),
})

/** A path pattern of `exclude`, refused in the words `createQuorum` uses, since both ask `patternProblem`. */
const pattern = z.string().check((ctx) => {
  const problem = patternProblem(ctx.value)
  if (problem !== undefined) ctx.issues.push({ code: 'custom', message: problem, input: ctx.value })
})

/** A path of `send`: a non-empty string, in the words `review` refuses it with, since the empty name is no file of a diff. */
const file = z.string({ error: 'must name a file' }).min(1, { error: 'must name a file' })

const roles = z.strictObject({
  research: name.optional().describe('The provider that looks for candidate findings'),
  voter: name.optional().describe('The provider every lens votes with, unless the lens names its own'),
})

const auth = z.union([
  z.enum([
    'bearer',
    'x-api-key',
    'none',
    'inherit',
    'login',
    'api-key',
  ]),
  z.strictObject({
    header: z.string().describe('The header that carries the key'),
    prefix: z.string().optional().describe('The text sent before the key in that header'),
  }),
], { error: 'must be bearer, x-api-key, none, inherit, login, api-key or { header, prefix }' })

const providerShape = {
  preset: z.enum(Object.keys(presets) as [PresetName, ...PresetName[]]).optional().describe('A preset: the defaults of a vendor\'s documented endpoint, which the fields set here override'),
  protocol: z.enum(Object.keys(PROTOCOLS) as [ProviderProtocol, ...ProviderProtocol[]]).optional().describe('The wire protocol, or claude-code for the installed Claude Code CLI; required without a preset, and the preset\'s own when both are set'),
  baseUrl: z.string().optional().describe('The http(s) URL of the endpoint, with no credentials, query or fragment; required without a preset, or with one that has none'),
  model: z.string().optional().describe('The model id sent with every request'),
  // The most QUORUM_<ROLE>_CONTEXT_TOKENS takes (src/config/env.ts): a window a server could never have.
  contextTokens: z.int().min(1).max(999_999_999).optional().describe('The context window of the model in tokens, prompt and reply together: quorum sends no request that may not fit it. Set here or in QUORUM_<ROLE>_CONTEXT_TOKENS'),
  apiKeyEnv: z.string().regex(ENV_NAME).optional().describe('The environment variable that holds the key; a preset names its vendor\'s own, which is read only while the base URL keeps the preset\'s origin'),
  auth: auth.optional().describe('How the key is sent: bearer, x-api-key, none, or in a header of its own after an optional prefix; on claude-code, inherit, login or api-key: whose credentials the CLI uses'),
  headers: z.record(z.string(), z.string()).optional().describe('Extra request headers; their values are redacted from error messages, as the key is'),
  query: z.record(z.string(), z.string()).optional().describe('Query parameters added to every request URL; they are not redacted, so never put a key here'),
  extraBody: z.record(z.string(), z.json()).optional().describe('JSON values deep-merged into the request body last'),
  structuredOutput: z.enum(Object.keys(STRUCTURED_OUTPUTS) as [StructuredOutput, ...StructuredOutput[]]).optional().describe('How the reply shape reaches the endpoint: described in the prompt, as a JSON object, or as a strict schema'),
  thinking: z.enum(['off', 'low']).optional().describe('The model\'s thinking: off or low; unset, the server\'s default, which quorum lowers by itself when a reply runs out of room while reasoning'),
  temperature: z.number().nullable().optional().describe('The sampling temperature; null leaves the field out'),
  maxTokens: z.int().min(1).optional().describe('The most tokens a reply may hold, thinking included: the ceiling of every reply, sent as the server\'s limit; with it unset, each request is sent the reply budget derived from the window, else 16000. On claude-code, Claude Code\'s own limit on each reply'),
  maxTokensField: z.enum(['max_tokens', 'max_completion_tokens']).optional().describe('The body field that carries maxTokens, on the openai-compatible protocol'),
  systemPrompt: z.enum(['native', 'inline']).optional().describe('Where the instructions go: the protocol\'s system field, or inline in the first message'),
  stream: z.boolean().optional().describe('Whether each reply is streamed: unset, it is, and quorum steps down by itself when the server refuses a stream\'s options, refuses streaming or answers a stream whole; true pins the stream, so a refusal fails the call; false asks for whole replies'),
  timeoutMs: z.int().min(MIN_TIMEOUT_MS).max(MAX_TIMEOUT_MS).optional().describe('The deadline of one attempt of a call, in milliseconds; unset, it grows with the reply budget, from 600000 up to a day. On claude-code, Claude Code\'s wait for each attempt\'s response headers, and the whole run\'s deadline is timeoutMs times retries plus one (600000 when unset)'),
  stallTimeoutMs: z.int().min(MIN_TIMEOUT_MS).max(MAX_TIMEOUT_MS).optional().describe('How long a streamed attempt may show no progress before it fails as a timeout, in milliseconds; unset, it is learned from the provider\'s own streams in the review: 600000 until one answered, then three times its longest silence, at least 300000'),
  retries: z.int().min(0).max(MAX_RETRIES).optional().describe('How many times a call that failed in passing is tried again; 2 when unset'),
  loadedWindow: z.enum(['auto', 'off']).optional().describe('Whether a review reads the window the provider\'s server loaded, where its preset or protocol names a server that reports one, and counts the lesser of it and contextTokens: auto, the default, or off, which keeps contextTokens alone'),
  tokenCount: z.enum(['bytes', 'server']).optional().describe('How a request the byte bound refuses is counted: unset, by the server where its count is authoritative (the llamacpp and vllm presets, and the anthropic and gemini protocols at their own origins); server, by the server wherever the protocol or preset has a count; bytes, never'),
  args: z.array(z.string()).optional().describe('On claude-code, extra claude flags, each with its value: --effort, --fallback-model, --max-budget-usd, or --betas with auth api-key'),
}

const prompt = z.union([
  z.string(),
  z.strictObject({
    file: z.string().describe('The file that holds the template, relative to the directory of the config file'),
  }),
], { error: 'must be a string or { file }' })

/** A document of a file or a code config: the file that holds its text, read when the config loads. */
const documentFile = z.strictObject({
  file: z.string().describe('The file that holds the text, relative to the directory of the config file'),
})

/** A document of the input a program hands over, which reads no file: the text itself, as the loader gives it. */
const documentText = z.strictObject({
  text: z.string().describe('The text itself, as a program that loaded it hands it over'),
})

/** A path of the repository, refused in the words `resolveProfiles` uses, since both ask `repositoryPathProblem`. */
const repositoryPath = z.string().check((ctx) => {
  const problem = repositoryPathProblem(ctx.value)
  if (problem !== undefined) ctx.issues.push({ code: 'custom', message: problem, input: ctx.value })
})

/** A document of the repository, in every variant: a file read at the commit the review's source names, never from the working tree or the change under review. */
const documentRepository = z.strictObject({
  repository: repositoryPath.describe('The file, as a path from the top level of the repository, read at the commit the review reads its documents from: a range\'s base, a path review\'s commit, HEAD for local changes; never the working tree'),
  optional: z.boolean().optional().describe('true records the file as missing when that commit has none, and the review goes on; false, the default, refuses a review whose commit lacks it'),
})

/** One entry of a document list: the variant's own form, or a file of the repository. `own` is how the variant's form is written in the message of an entry that is neither. */
function documentOf<D extends z.ZodType>(form: D, own: string) {
  return z.union([form, documentRepository], { error: `must be ${own} or { repository }` })
}

/** A rule written in the config: its id, its text and the files it applies to. The id's pattern is checked here for an editor, and the text, the patterns' count and the caps with every other rule of the profile once it resolves. */
const reviewRule = z.strictObject({
  id: z.string().regex(RULE_ID).describe('The rule\'s id, which a finding names to cite it: a lowercase letter, then lowercase letters, digits, dots, underscores or hyphens, at most 64 characters, unique across the rules of the profile'),
  text: z.string().describe('The rule: the criterion a finding that cites it breaks, 1 to 1024 characters once cleaned'),
  paths: z.array(pattern.describe('A path pattern: * and ? within a name, ** for whole directories, no / to match a file name in any directory, a leading / for the root')).optional().describe('The files the rule applies to, by path pattern as exclude takes them, 1 to 20 of them; a rule with none applies to every file'),
})

/** A rules file of the input a program hands over, which reads no file: its text and the format it is written in, as the loader gives them. */
const rulesText = z.strictObject({
  text: z.string().describe('The text of the rules file, as a program that loaded it hands it over'),
  format: z.enum(['yaml', 'json']).describe('The format the text is written in: yaml or json'),
})

/** The entries of a profile's `rules`: a rule, the variant's form of a rules file, or a rules file of the repository. `own` is how the variant's form is written in the message of an entry that is none of them. */
function ruleEntryOf<D extends z.ZodType>(form: D, own: string) {
  return z.union([reviewRule, form, documentRepository], { error: `must be a rule, ${own} or { repository }` })
}

/** The rules of a profile: at most `MAX_RULES` entries, of which at most `MAX_DOCUMENTS` name a file, in the config or the repository. */
function ruleList<D extends z.ZodType>(entry: D) {
  return z.array(entry).max(MAX_RULES, { error: TOO_MANY_RULES }).check((ctx) => {
    const files = (ctx.value as readonly unknown[]).filter(item => typeof item === 'object' && item !== null && ('file' in item || 'format' in item || 'repository' in item))
    if (files.length > MAX_DOCUMENTS) ctx.issues.push({ code: 'custom', message: TOO_MANY_RULE_FILES, input: ctx.value })
  })
}

const rule = z.union([
  z.enum(['unanimous', 'majority', 'any', 'off']),
  z.literal(false),
  z.strictObject({
    minVotes: z.int().min(1).describe('The kept votes the level needs'),
  }),
  z.strictObject({
    minRatio: z.number().gt(0).lte(1).describe('The share of the lenses whose kept votes the level needs, above 0 and at most 1'),
  }),
], { error: 'must be unanimous, majority, any, off, false, { minVotes } or { minRatio }' })

/** The documents of one kind, at most `MAX_DOCUMENTS` entries of the variant's form. */
function documentList<D extends z.ZodType>(documentForm: D) {
  return z.array(documentForm).max(MAX_DOCUMENTS, { error: TOO_MANY_DOCUMENTS })
}

/** A profile entry, around the schema of one prompt, of one document and of one rules file: a string or `{ file }`, `{ file }` and `{ file }` in a file, a string, `{ text }` and `{ text, format }` in what a program hands over. */
function profileSchema<R extends z.ZodType, D extends z.ZodType, F extends z.ZodType>(promptForm: R, documentForm: D, rulesFileForm: F, rulesFileWords: string) {
  return z.strictObject({
    extends: z.enum(BUILT_IN_IDS).optional().describe('The built-in profile this one starts from'),
    failOn: z.enum(FAIL_ON_LEVELS).optional().describe('The confidence at or above which a kept finding fails the review with exit 1: high, medium or low; none for an advisory profile, whose findings and gaps change no exit code. high when unset'),
    gating: z.boolean().optional().describe('Deprecated: set failOn. true reads as failOn high and false as none, with a warning; setting both is refused'),
    roles: roles.optional().describe('The providers of this profile, over the top-level roles'),
    prompts: z.strictObject({
      research: promptForm.optional().describe('The research instructions: a template, or { file }'),
      vote: promptForm.optional().describe('The vote instructions, which take {{lens.id}}, {{lens.question}} and {{panel.size}}: a template, or { file }'),
    }).optional().describe('The instruction templates of the profile'),
    guidelines: documentList(documentForm).optional().describe('The guidelines the review judges by, each a { file } read when the config loads or a { repository } file read at the commit the review reads its documents from: at most 16 KiB each and in all once cleaned, sent in every request of the profile'),
    doNotReport: documentList(documentForm).optional().describe('What the research is told not to report, each a { file } read when the config loads or a { repository } file read at the commit the review reads its documents from: at most 8 KiB each and in all once cleaned, sent in the research requests alone'),
    builtInDoNotReport: z.boolean().optional().describe('false drops the do-not-report text of the built-in profile this one starts from; true, the default, keeps it ahead of the documents'),
    rules: ruleList(ruleEntryOf(rulesFileForm, rulesFileWords)).optional().describe('The review rules a finding may cite, at most 100 in all: each a rule written here, a { file } of rules read when the config loads (.yaml, .yml or .json), or a { repository } file of rules read at the commit the review reads its documents from; at most 16 of them name a file. Ids are unique across the profile'),
    builtInRules: z.boolean().optional().describe('false drops the rules of the built-in profile this one starts from; true, the default, keeps them ahead of the entries'),
    requireRule: z.boolean().optional().describe('true makes every finding cite a rule the review sent, and drops one that cites none or whose citation fails its check; false, the default, keeps a finding whose citation fails and drops the citation'),
    paths: z.array(pattern.describe('A path pattern: * and ? within a name, ** for whole directories, no / to match a file name in any directory, a leading / for the root')).optional().describe('The files this profile\'s research reads, by path pattern as exclude takes them, 1 to 20 of them, over the ones of the built-in profile it starts from; every file when neither names any. The panel still judges a scanner\'s issues on any file'),
    maxFindings: z.int().min(1).optional().describe('The findings each research request of this profile asks for, over the top-level maxFindings; the panel\'s cap is findingsCap'),
    changedLinesOnly: z.boolean().optional().describe('true keeps a finding only within two rows of a row the change adds or removes'),
    testCoverage: z.boolean().optional().describe('true reads the test coverage a review\'s --lcov reports give, in research and in the votes of the lenses that ask for it'),
    lenses: z.array(z.strictObject({
      id: identifier.describe('Names the lens'),
      question: z.string().describe('What the voter judging from this lens is asked'),
      provider: name.optional().describe('The provider of this lens, over the roles'),
      testCoverage: z.boolean().optional().describe('true gives this lens\'s votes the cited file\'s test coverage, when its profile reads it'),
      relatedCode: z.boolean().optional().describe('true gives this lens\'s votes related code, when the review reads it'),
    })).min(1).max(MAX_LENSES, { error: TOO_MANY_LENSES }).optional().describe('The angles of the panel: at least one, at most 256'),
    policy: z.strictObject({
      high: rule.optional().describe('The kept votes a high finding needs'),
      medium: rule.optional().describe('The kept votes a medium finding needs'),
      low: rule.optional().describe('The kept votes a low finding needs'),
    }).optional().describe('How many kept votes each confidence level needs: unanimous, majority, any, off or false, { minVotes } or { minRatio }'),
  })
}

/** A config of either variant, around the schema of one provider entry, of one prompt, of one document and of one rules file, in the order editors show the fields. */
function configSchema<P extends z.ZodType, R extends z.ZodType, D extends z.ZodType, F extends z.ZodType>(provider: P, promptForm: R, documentForm: D, rulesFileForm: F, rulesFileWords: string) {
  return z.strictObject({
    $schema: z.string().optional().describe('The JSON Schema of this file, for editors; quorum does not read it'),
    version: z.literal(1, { error: VERSION }).optional().describe('The version of the config format: 1'),
    providers: z.record(name, provider).optional().describe('The model endpoints, by name'),
    roles: roles.optional().describe('The providers every profile uses, unless it names its own. research is required once several providers are defined; voter is research when unset'),
    concurrency: z.int().min(1).optional().describe('The most provider calls in flight at once in one review, shared by every profile, with no lane and no adaptation; unset, each provider has a lane of its own that follows its rate-limit headers, from 4 calls at once up to 16 in all'),
    maxFindings: z.int().min(1).optional().describe('The most findings each research request asks a reply to list, which sizes its reply budget; the panel\'s own cap is findingsCap, which is maxFindings when unset'),
    findingsCap: z.int().min(1).optional().describe('The most findings of the research each profile sends to its panel in one review; maxFindings when unset, and for a --path review four per research part, at least 50. Set here or in QUORUM_FINDINGS_CAP'),
    maxScannerIssues: z.int().min(1).optional().describe('The scanner issues on the change each profile\'s panel judges in one review; the rest is an issues-capped gap. 50 when unset'),
    partTokens: z.int().min(MIN_PART_TOKENS).optional().describe('The most tokens of diff text, at one token per byte, one research request of a large change holds; 32768 when unset'),
    maxReviewTokens: z.int().min(1).optional().describe('The most tokens, input and output, one review may spend; 2000000 when unset. Set here or in QUORUM_MAX_REVIEW_TOKENS'),
    reviewTimeoutMs: z.int().min(MIN_TIMEOUT_MS).max(MAX_TIMEOUT_MS).optional().describe('The deadline of one review, in milliseconds; 1800000 when unset. Set here or in QUORUM_REVIEW_TIMEOUT_MS'),
    strict: z.boolean().optional().describe('Refuse, before any call, what is otherwise a warning that a key may be exposed: today, a key sent over plain http to a host other than this machine. QUORUM_STRICT=true turns it on too; neither turns the other off'),
    relatedCode: z.boolean().optional().describe('true gives the votes of the lenses that ask the code of the repository outside the diff that a finding\'s cited row names, read at a commit quorum resolves; off when unset'),
    exclude: z.array(pattern.describe('A path pattern: * and ? within a name, ** for whole directories, no / to match a file name in any directory, a leading / for the root')).max(MAX_PATTERNS, { error: TOO_MANY_PATTERNS }).optional().describe('The files left out of every request, by path pattern, each listed as excluded in meta.leftOut; nothing is excluded by default'),
    send: z.array(file.describe('A file\'s path as the diff writes it, decoded')).optional().describe('The files sent to the models though held as secrets, each the path as the diff writes it and meta.leftOut lists it; none by default'),
    profiles: z.record(identifier, profileSchema(promptForm, documentForm, rulesFileForm, rulesFileWords)).refine(profiles => Object.keys(profiles).length <= MAX_PROFILES, { error: TOO_MANY_PROFILES }).optional().describe('The review profiles, at most 256, by id: a built-in profile, one that extends it, or one of your own. The ones --profile names run, else the ones QUORUM_PROFILES names, else every one listed here, else the security profile alone'),
  })
}

/** Whether `value` implements `Provider` as a code config can hand one over: an object whose `complete` is a function. */
export function isProvider(value: unknown): value is Readonly<Provider> {
  return typeof value === 'object' && value !== null && typeof (value as { complete?: unknown }).complete === 'function'
}

/** The snapshots the schema made of provider objects, recognised by identity: a settings object is never taken for one, whatever its prototype holds. */
const SNAPSHOTS = new WeakSet<object>()

/** The facts a provider object states of its calls, as the port names them. */
interface StatedFacts {
  readonly timeoutMs?: number
  readonly stallTimeoutMs?: number
  readonly retries?: number
  readonly window?: number
  readonly maxTokens?: number
  readonly thinking?: NonNullable<Provider['thinking']>
  readonly adapts?: Adapts
  readonly streams?: true
  readonly slots?: number
}

/** Each fact a provider states, with the check of its value: a deadline up to what a provider may state, which is more than an option takes, and the window, the `maxTokens` and the thinking level the core sizes replies from, what it lets the core adapt, whether it streams and how many calls its server serves at once. */
const FACTS: ReadonlyArray<{ readonly field: keyof StatedFacts, readonly problem: (value: unknown) => string | undefined }> = [
  {
    field: 'timeoutMs',
    problem: value => timeoutProblem(value, MAX_STATED_TIMEOUT_MS),
  },
  {
    field: 'stallTimeoutMs',
    problem: value => timeoutProblem(value),
  },
  { field: 'retries', problem: retriesProblem },
  { field: 'window', problem: tokensProblem },
  { field: 'maxTokens', problem: tokensProblem },
  { field: 'thinking', problem: thinkingProblem },
  { field: 'adapts', problem: adaptsProblem },
  { field: 'streams', problem: streamsProblem },
  { field: 'slots', problem: slotsProblem },
]

/** The `adapts` a provider states, copied once from its own data into a frozen object with no prototype that holds the stated fields alone. */
function adaptsCopy(value: unknown): Adapts {
  const thinking = ownData(value, 'thinking')
  const prompt = ownData(value, 'prompt')
  const stream = ownData(value, 'stream')
  return Object.freeze(withoutPrototype<Adapts>(Object.entries({
    ...thinking === undefined
      ? {}
      : { thinking },
    ...prompt === undefined
      ? {}
      : { prompt },
    ...stream === undefined
      ? {}
      : { stream },
  })))
}

/**
 * The facts `provider` states, each read as own data, so a getter never runs and an inherited property
 * or a proxy that throws states nothing: `stated` holds those that pass their check, and `problems` the
 * field and wording of each that does not. A value is never quoted.
 */
export function statedFacts(provider: unknown): { readonly stated: StatedFacts, readonly problems: ReadonlyArray<{ readonly field: keyof StatedFacts, readonly message: string }> } {
  // No prototype, so a reader of `stated` never finds a fact on `Object.prototype`.
  const stated: Record<string, number | string | Adapts> = Object.create(null)
  const problems: Array<{ field: keyof StatedFacts, message: string }> = []
  for (const { field, problem } of FACTS) {
    const value = ownData(provider, field)
    if (value === undefined) continue
    const message = problem(value)
    if (message !== undefined) {
      problems.push({ field, message })
    } else {
      stated[field] = field === 'adapts'
        ? adaptsCopy(value)
        : value as number | string
    }
  }
  return { stated: stated as StatedFacts, problems }
}

/**
 * The `worstCase` a provider states, as own data: a function, else undefined. It is no fact of `FACTS`: a
 * function is no number to check or to hash, so the fingerprint and the printed config never see it, and a
 * value that is no function is an issue of `providerObject` and is never read here.
 */
export function statedWorstCase(provider: unknown): Provider['worstCase'] {
  const worstCase = ownData(provider, 'worstCase')
  return typeof worstCase === 'function'
    ? worstCase as Provider['worstCase']
    : undefined
}

/**
 * The `room` a provider states, as own data: a function, else undefined, as `statedWorstCase` reads the worst
 * case. It is no fact of `FACTS` either, so the fingerprint and the printed config never see it.
 */
export function statedRoom(provider: unknown): Provider['room'] {
  const room = ownData(provider, 'room')
  return typeof room === 'function'
    ? room as Provider['room']
    : undefined
}

/**
 * The `discover` a provider states, as own data: a function, else undefined, as `statedRoom` reads the room. It is no fact of
 * `FACTS` either, so the fingerprint and the printed config never see it.
 */
export function statedDiscover(provider: unknown): Provider['discover'] {
  const discover = ownData(provider, 'discover')
  return typeof discover === 'function'
    ? discover as Provider['discover']
    : undefined
}

/**
 * The `counts` a provider states, as own data: a function, else undefined, as `statedDiscover` reads the discover. It is no fact of
 * `FACTS` either, so the fingerprint and the printed config never see it.
 */
export function statedCounts(provider: unknown): Provider['counts'] {
  const counts = ownData(provider, 'counts')
  return typeof counts === 'function'
    ? counts as Provider['counts']
    : undefined
}

/** A provider object as a snapshot: its fields as plain data, frozen, with no prototype. A `worstCase`, a `room`, a `discover` or a `counts` it states is kept as a field, and one it does not state leaves no field. */
function snapshot({ worstCase, room, discover, counts, ...fields }: { readonly id?: string, readonly model: unknown, readonly complete: Provider['complete'], readonly worstCase?: Provider['worstCase'], readonly room?: Provider['room'], readonly discover?: Provider['discover'], readonly counts?: Provider['counts'] } & StatedFacts): Provider {
  const made = Object.freeze(withoutPrototype<Provider>(Object.entries({
    ...fields,
    ...worstCase === undefined
      ? {}
      : { worstCase },
    ...room === undefined
      ? {}
      : { room },
    ...discover === undefined
      ? {}
      : { discover },
    ...counts === undefined
      ? {}
      : { counts },
  })))
  SNAPSHOTS.add(made)
  return made
}

/**
 * The provider-object form of a code config's provider: an object whose `complete` is a function, read once
 * into a snapshot. The check reads `model` and `complete` one time each, and nothing reads the object again,
 * so a getter of the program's cannot run outside the guard that hides what it throws. The snapshot calls the
 * method read here on the object itself, through `Reflect.apply`, which reads nothing off the function. The
 * `timeoutMs`, `stallTimeoutMs`, `retries`, `window`, `maxTokens` and `thinking` it states are read as own data, so no getter runs
 * for them; the snapshot keeps each that is in range, and a value out of range is an issue at its field. The `worstCase` it states is read
 * as own data too and kept as a function that calls it on the object, so the review's token cap counts
 * what the object says one call may cost; a value that is no function is an issue at its field. So is the
 * `room` it states, which the review reads to know how much one request of the object may hold, and the `discover` it states,
 * which the review runs to read the window its server loaded, and the `counts` it states, which the review's guard asks for the server's own count.
 */
const providerObject = z.custom<Provider>(value => typeof value === 'object' && value !== null).transform((object, ctx) => {
  const { model, complete } = object
  if (typeof complete !== 'function') {
    ctx.issues.push({ code: 'custom', message: 'complete is not a function', input: object })
    return z.NEVER
  }
  const { stated, problems } = statedFacts(object)
  const worstCase = ownData(object, 'worstCase')
  const room = ownData(object, 'room')
  const discover = ownData(object, 'discover')
  const counts = ownData(object, 'counts')
  const issues = [
    ...problems,
    ...worstCase === undefined || typeof worstCase === 'function'
      ? []
      : [
          { field: 'worstCase', message: 'must be a function' },
        ],
    ...room === undefined || typeof room === 'function'
      ? []
      : [
          { field: 'room', message: 'must be a function' },
        ],
    ...discover === undefined || typeof discover === 'function'
      ? []
      : [
          { field: 'discover', message: 'must be a function' },
        ],
    ...counts === undefined || typeof counts === 'function'
      ? []
      : [
          { field: 'counts', message: 'must be a function' },
        ],
  ]
  // `continue` keeps the union from setting this form aside as aborted: the object took its shape, so its issues are the ones reported.
  for (const { field, message } of issues) {
    ctx.issues.push({
      code: 'custom',
      message,
      input: object,
      path: [field],
      continue: true,
    })
  }
  if (issues.length > 0) return z.NEVER
  return snapshot({
    model,
    complete: request => Reflect.apply(complete, object, [request]) as Promise<CompletionResponse>,
    ...stated,
    ...typeof worstCase === 'function'
      ? {
          worstCase: (request: CompletionRequest) => Reflect.apply(worstCase, object, [request]) as number,
        }
      : {},
    ...typeof room === 'function'
      ? {
          room: (request: CompletionRequest) => Reflect.apply(room, object, [request]) as number,
        }
      : {},
    ...typeof discover === 'function'
      ? {
          discover: (signal: AbortSignal) => Reflect.apply(discover, object, [signal]) as Promise<Discovery>,
        }
      : {},
    ...typeof counts === 'function'
      ? {
          counts: (request: CompletionRequest) => Reflect.apply(counts, object, [request]) as Promise<number>,
        }
      : {},
  })
})

/**
 * `entry` named `id`, the config's key for it, when it is a snapshot the schema made of a provider object: a
 * copy that holds `id` as well, built from the snapshot's own data, the facts and the `worstCase`, the
 * `room`, the `discover` and the `counts` it states included. Anything else is returned as it is.
 */
export function nameSnapshot(id: string, entry: unknown): unknown {
  if (typeof entry !== 'object' || entry === null || !SNAPSHOTS.has(entry)) return entry
  const { model, complete } = entry as { readonly model: unknown, readonly complete: Provider['complete'] }
  return snapshot({
    id,
    model,
    complete,
    ...statedFacts(entry).stated,
    worstCase: statedWorstCase(entry),
    room: statedRoom(entry),
    discover: statedDiscover(entry),
    counts: statedCounts(entry),
  })
}

/**
 * A YAML or JSON config: data only, so a provider names the variable that holds its key and never holds
 * one. Every object is strict, so a typo is an issue. It checks shapes only: a field a later layer can
 * fill is optional, and the references between fields are checked once the layers are merged.
 */
export const configFileSchema = configSchema(z.strictObject(providerShape), prompt, documentOf(documentFile, '{ file }'), documentFile, '{ file }')

/** The settings of a provider in a code config: those of a file, which may also hold the key itself and the executable. */
const codeSettings = z.strictObject({
  ...providerShape,
  apiKey: z.string().optional().describe('The key itself, which only a code config may hold'),
  command: z.string().optional().describe('On claude-code, the claude executable: an absolute path, or a name found on PATH; only a code config may name it'),
})

/**
 * Whether `value` may be the settings of a provider: anything but an object that holds a `complete`, unless
 * that is plain data and no function, which the settings form reports as a field it does not know. An object
 * that holds one is a provider object, read once, by `providerObject` alone; the settings form reads every
 * field it knows through the object, a getter's included, so it is never offered one. Only the key and its
 * descriptor are looked at here, so no getter of the object runs.
 */
function isSettings(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || !('complete' in value)) return true
  const descriptor = Object.getOwnPropertyDescriptor(value, 'complete')
  return descriptor !== undefined && Object.hasOwn(descriptor, 'value') && typeof descriptor.value !== 'function'
}

/** What a code config may hold as a provider: settings that may hold their key, or an object implementing `Provider`. */
const codeProvider = z.union([
  providerObject,
  z.custom<z.input<typeof codeSettings>>(isSettings).pipe(codeSettings),
], { error: 'must be the settings of a provider, or an object whose complete is a function' })

/** A TS or JS config: the file variant, where a provider may also hold its key, or be an object implementing `Provider`. */
export const configCodeSchema = configSchema(codeProvider, prompt, documentOf(documentFile, '{ file }'), documentFile, '{ file }')

/** The code variant a program hands over, which reads no file: a prompt is its text, never a `{ file }`, a document is `{ text }` and a rules file `{ text, format }`. */
export const configInputSchema = configSchema(codeProvider, z.string(), documentOf(documentText, '{ text }'), rulesText, '{ text, format }')

/**
 * The JSON Schema of a YAML or JSON config, for editors: draft-07, which the YAML language server and
 * VS Code read in full, and the input side, so a field with a default is never required. `bun run schema`
 * writes it to `schema/quorum.schema.json`.
 */
export function configJsonSchema(): JsonSchema {
  return z.toJSONSchema(configFileSchema, { target: 'draft-07', io: 'input' }) as JsonSchema
}

/** What a TS or JS config exports as its default. */
export type QuorumConfig = z.input<typeof configCodeSchema>
/** A config whose prompts are strings and whose documents are `{ text }`: what a program hands to `fromConfig`, and what `readConfigFile` returns once it has read every prompt and document file. */
export type ConfigInput = z.input<typeof configInputSchema>
/** What a YAML or JSON config holds. */
export type QuorumConfigFile = z.input<typeof configFileSchema>
/** One provider of a config as data: its fields, as opposed to an object implementing `Provider`. */
export type ProviderSettings = Exclude<NonNullable<QuorumConfig['providers']>[string], Provider>

/** What each type zod expects is called in a message. */
const TYPE_WORDS: Readonly<Record<string, string>> = {
  string: 'a string',
  number: 'a number',
  int: 'an integer',
  boolean: 'true or false',
  object: 'an object',
  record: 'an object',
  array: 'an array',
}

/**
 * The project's wording of a zod issue, as `safeParse` takes it in its `error` option. A schema's own
 * message (the version, a union) comes first, since zod applies it before this one. Unknown keys are
 * worded by `configIssues`. Nothing here repeats the value: zod hands it over, and only its type is read.
 */
function wording(issue: z.core.$ZodRawIssue): string | undefined {
  switch (issue.code) {
    case 'invalid_type':
      if (issue.input === undefined) return 'is required'
      if (issue.expected === 'number' && typeof issue.input === 'number') return 'must be a finite number'
      return Object.hasOwn(TYPE_WORDS, issue.expected)
        ? `must be ${TYPE_WORDS[issue.expected]}`
        : undefined
    case 'invalid_value':
      return `must be ${issue.values.length > 1
        ? 'one of '
        : ''}${wordList(issue.values.map(String))}`
    case 'too_small':
      // The one bound on a list is the lenses' one entry.
      if (issue.origin === 'array') return 'must not be empty'
      return issue.inclusive
        ? `must be at least ${issue.minimum}`
        : `must be greater than ${issue.minimum}`
    case 'too_big':
      return issue.inclusive
        ? `must be at most ${issue.maximum}`
        : `must be less than ${issue.maximum}`
    case 'invalid_format':
      // No pattern of the schema has flags, so the pattern is the text between its slashes.
      return issue.format === 'regex' && typeof issue.pattern === 'string'
        ? `must match ${issue.pattern.slice(1, -1)}`
        : undefined
    case 'invalid_key':
      return `is a key that ${issue.issues[0]?.message ?? 'is not allowed'}`
    case 'invalid_union':
      return 'matches none of the forms it can take'
    default:
      return undefined
  }
}

/** A path as an issue names it: its segments joined with `.`, each one that is not a safe name or an index printed as `*`, after `prefix` and `: `. */
export function configPath(segments: readonly PropertyKey[], prefix?: string): string {
  const path = issuePath(segments)
  if (prefix === undefined) return path
  return path === ''
    ? prefix
    : `${prefix}: ${path}`
}

const belowRoot = (issue: z.core.$ZodIssue): boolean => issue.path.length > 0
const belowRootOrUnknown = (issue: z.core.$ZodIssue): boolean => belowRoot(issue) || issue.code === 'unrecognized_keys'

/**
 * The issues of the one option of a failed union that took the value's shape: the one whose issues all
 * lie below its root, or else the one whose only issues at its root are fields it does not know.
 * Undefined when no option, or several, did.
 */
function shapedOption(options: readonly (readonly z.core.$ZodIssue[])[]): readonly z.core.$ZodIssue[] | undefined {
  for (const took of [belowRoot, belowRootOrUnknown]) {
    const shaped = options.filter(issues => issues.every(took))
    if (shaped.length === 1) return shaped[0]
  }
  return undefined
}

function issuesOf(issue: z.core.$ZodIssue, base: readonly PropertyKey[], prefix: string | undefined): ConfigIssue[] {
  const path = [
    ...base,
    ...issue.path,
  ]
  if (issue.code === 'unrecognized_keys') {
    const known = issue.keys.filter(key => isSafeSegment(key)).map(key => ({
      path: configPath([...path, key], prefix),
      message: 'is not a known field',
    }))
    return known.length < issue.keys.length
      ? [
          ...known,
          {
            path: configPath(path, prefix),
            message: 'holds a field that is not known',
          },
        ]
      : known
  }
  const shaped = issue.code === 'invalid_union'
    ? shapedOption(issue.errors)
    : undefined
  if (shaped !== undefined) return shaped.flatMap(nested => issuesOf(nested, path, prefix))
  return [
    {
      path: configPath(path, prefix),
      message: issue.message,
    },
  ]
}

/**
 * The issues of a failed parse, each at its path after `prefix`. An unknown key is one issue per key at
 * `<path>.<key>`, or one at `<path>` for the keys that are not safe names. A union that no option matched
 * is reported by the one option that took the value's shape, when there is one, so a typo inside
 * `{ file }` is reported at its field. No message repeats a value.
 */
export function configIssues(error: z.ZodError, prefix?: string): ConfigIssue[] {
  return error.issues.flatMap(issue => issuesOf(issue, [], prefix))
}

/**
 * Check `value` against a config schema, with the project's wording, and hand back the checked config or
 * every issue at once, each at its path after `prefix`, without throwing them: a caller that guards the
 * read of a value whose code can throw keeps the issues it builds out of that guard.
 */
export function checkConfig<T>(schema: z.ZodType<T>, value: unknown, prefix?: string): { readonly config: T } | { readonly issues: ConfigIssue[] } {
  const result = schema.safeParse(value, { error: wording })
  return result.success
    ? { config: result.data }
    : {
        issues: configIssues(result.error, prefix),
      }
}

/**
 * Check `value` against a config schema, with the project's wording.
 *
 * @throws ConfigError with every issue at once, each at its path after `prefix`
 */
export function parseConfig<T>(schema: z.ZodType<T>, value: unknown, prefix?: string): T {
  const checked = checkConfig(schema, value, prefix)
  if ('issues' in checked) throw new ConfigError(checked.issues)
  return checked.config
}

/** The most edits a defined name may be from an unknown one and still be suggested. */
const SUGGESTED_EDITS = 2

/** The edits (insertions, deletions and substitutions) that turn one name into another. Both are safe names, at most 64 characters, so the table stays small. */
function editDistance(from: string, to: string): number {
  let previous = Array.from({ length: to.length + 1 }, (_, column) => column)
  for (let row = 1; row <= from.length; row++) {
    const current = [row]
    for (let column = 1; column <= to.length; column++) {
      const substitution = previous[column - 1] + (from[row - 1] === to[column - 1]
        ? 0
        : 1)
      current.push(Math.min(previous[column] + 1, current[column - 1] + 1, substitution))
    }
    previous = current
  }
  return previous[to.length]
}

/** The defined safe name nearest to `name` within two edits, the first of the nearest ones on a tie. */
function closestName(name: string, defined: readonly string[]): string | undefined {
  let closest: { readonly name: string, readonly edits: number } | undefined
  for (const candidate of defined) {
    if (!isSafeSegment(candidate) || Math.abs(candidate.length - name.length) > SUGGESTED_EDITS) continue
    const edits = editDistance(name, candidate)
    if (edits <= SUGGESTED_EDITS && (closest === undefined || edits < closest.edits)) closest = { name: candidate, edits }
  }
  return closest?.name
}

/**
 * The issue of a reference to a provider or a profile that is not defined, at `path`. A name that is a safe
 * name is quoted, with the defined name one or two edits away when there is one, or else with the defined
 * names. A name that is not a safe name is never repeated, nor listed: a mistyped reference can be a
 * secret pasted in the wrong place.
 */
export function unknownName(path: string, kind: 'provider' | 'profile', name: string, defined: readonly string[]): ConfigIssue {
  const safe = isSafeSegment(name)
  const suggestion = safe
    ? closestName(name, defined)
    : undefined
  if (suggestion !== undefined) return { path, message: `unknown ${kind} "${name}" (did you mean "${suggestion}"?)` }
  const subject = safe
    ? `unknown ${kind} "${name}"`
    : `names an unknown ${kind}`
  if (defined.length === 0) return { path, message: subject }
  return { path, message: `${subject}: the ${kind}s are ${wordList(defined.map(known => isSafeSegment(known)
    ? known
    : '*'), 'and')}` }
}
