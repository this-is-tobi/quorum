import { profileDocumentIssues } from './documents.ts'
import type { ConfigIssue } from './errors.ts'
import { isRecord } from './output.ts'
import { defaultPolicy, resolvePolicy } from './policy.ts'
import { templateParts } from './prompts.ts'
import { pathsIssues } from './rules.ts'
import type { FailOn, Profile, Thresholds } from './types.ts'

/** What a profile id matches: the core's own pattern. */
export const PROFILE_ID_PATTERN = /^[a-z][a-z0-9_-]*$/

/** The most profiles a run, or a config, holds: the bound of the settings record's profiles, which `meta.budgets` shares. */
export const MAX_PROFILES = 256
/** The most lenses a profile holds: the bound of the settings record's lenses, which `meta.budgets` shares. */
export const MAX_LENSES = 256
/** The most characters of a profile id or a lens id: the bound of a key of the settings record, which `meta.budgets` shares, so a result a review wrote is one `readResult` reads. */
export const MAX_PROFILE_ID = 4096

/** The fail-on levels, strictest first: `high`, `medium` and `low` are the confidences a kept finding reaches, and `none` is the advisory profile. */
export const FAIL_ON_LEVELS = ['high', 'medium', 'low', 'none'] as const satisfies readonly FailOn[]

const VOTE_VARIABLES: ReadonlySet<string> = new Set(['lens.id', 'lens.question', 'panel.size'])

/** The most code points of a refused placeholder name an issue prints. */
const NAME_CODE_POINTS = 64

const OPEN_PART_ISSUE = 'holds a {{ that opens no placeholder: write \\{{ for a literal {{'

/**
 * Every problem that keeps a profile from running, all at once. Each field is checked by shape
 * first, because an untyped caller can hand over anything and a `TypeError` is no report: the
 * profile itself, the id, the lenses (at most `MAX_LENSES`, refused before any is read, and each lens, its `testCoverage` and its `relatedCode` too), the policy, both prompts, `failOn`, `gating`, `requireRule`, `paths`, `changedLinesOnly`, `testCoverage`, `maxFindings` and
 * the documents (`guidelines`, `doNotReport`, `rules` and `documents`, which are cleaned as a review sends them and refused
 * over their caps, too deep to clean or, for the rules, a repeated id: see `profileDocumentIssues`). What follows the shape
 * is the policy for the lens count and both templates, so a library caller gets the checks a config file gets, and a typo
 * in a template is refused here instead of reaching a model as literal text. A profile that sets both `failOn` and the deprecated `gating`
 * is refused at `gating`, since each says what the other does. Paths start at the profile id, or at `fallbackRoot`
 * (the profile's place in a larger input, `profile` by default) while the id is invalid.
 */
export function profileIssues(profile: Profile, fallbackRoot = 'profile'): ConfigIssue[] {
  if (!isRecord(profile)) {
    return [
      { path: fallbackRoot, message: 'must be an object' },
    ]
  }
  const issues: ConfigIssue[] = []
  const idIssue = idProblem(profile.id)
  if (idIssue) issues.push({ path: `${fallbackRoot}.id`, message: idIssue })
  const root = isValidId(profile.id)
    ? profile.id
    : fallbackRoot

  issues.push(...lensIssues(profile.lenses, root))
  issues.push(...policyIssues(profile, root))
  issues.push(...promptIssues(profile.prompts, root))
  if (profile.failOn !== undefined && !FAIL_ON_LEVELS.includes(profile.failOn)) issues.push({ path: `${root}.failOn`, message: 'must be one of high, medium, low or none' })
  if (profile.gating !== undefined && typeof profile.gating !== 'boolean') issues.push({ path: `${root}.gating`, message: 'must be true or false' })
  else if (profile.gating !== undefined && profile.failOn !== undefined) issues.push({ path: `${root}.gating`, message: 'is deprecated and cannot be set with failOn: remove it' })
  if (profile.requireRule !== undefined && typeof profile.requireRule !== 'boolean') issues.push({ path: `${root}.requireRule`, message: 'must be true or false' })
  issues.push(...pathsIssues(profile.paths, `${root}.paths`))
  if (profile.changedLinesOnly !== undefined && typeof profile.changedLinesOnly !== 'boolean') issues.push({ path: `${root}.changedLinesOnly`, message: 'must be true or false' })
  if (profile.testCoverage !== undefined && typeof profile.testCoverage !== 'boolean') issues.push({ path: `${root}.testCoverage`, message: 'must be true or false' })
  const maxFindings = positiveIntegerProblem(profile.maxFindings)
  if (maxFindings !== undefined) issues.push({ path: `${root}.maxFindings`, message: maxFindings })
  issues.push(...profileDocumentIssues(profile, root))
  return issues
}

/**
 * What a profile `profileIssues` accepts still cannot take full effect: a policy level that never
 * applies with its lens count, a vote template that gives every lens the same instructions, the
 * deprecated `gating`, a `failOn` of `low` while the policy's `low` is off, which then acts as
 * `medium`: no kept finding is `low`, and a lens that asks for test coverage in a profile that reads none. The profile must be one `profileIssues` accepts: nothing is
 * re-validated here. Each warning starts at the profile id.
 */
export function profileWarnings(profile: Profile): string[] {
  const resolved = resolvePolicy(profile.policy ?? defaultPolicy, profile.lenses.length)
  const warnings = resolved.warnings.map(warning => `${profile.id}.${warning}`)
  const usesLensVariable = placeholderNames(profile.prompts.vote).some(name => name === 'lens.id' || name === 'lens.question')
  if (profile.lenses.length > 1 && !usesLensVariable) {
    warnings.push(`${profile.id}.prompts.vote uses neither {{lens.id}} nor {{lens.question}}, so every lens gets the same instructions`)
  }
  if (profile.gating !== undefined) warnings.push(`${profile.id}.gating is deprecated: set failOn instead, high for true and none for false`)
  if (profile.failOn === 'low' && resolved.thresholds.low === null) warnings.push(`${profile.id}.failOn is low, but policy.low is off, so it acts as medium`)
  if (profile.testCoverage !== true) {
    for (const [index, lens] of profile.lenses.entries()) {
      if (lens.testCoverage === true) warnings.push(`${profile.id}.lenses.${index}.testCoverage: has no effect while the profile reads no test coverage`)
    }
  }
  return warnings
}

/**
 * The level at or above which a profile's kept findings fail the review: its `failOn`, else `none` for the
 * deprecated `gating: false`, else `high`. The profile must be one `profileIssues` accepts.
 */
export function failOnOf(profile: Profile): FailOn {
  if (profile.failOn !== undefined) return profile.failOn
  return profile.gating === false
    ? 'none'
    : 'high'
}

/**
 * The vote thresholds of a profile: its policy, or the default one, resolved for its lens count.
 * The profile must be one `profileIssues` accepts: the policy's own problems are not reported here.
 *
 * @example
 * thresholdsFor(securityProfile) // -> { high: 3, medium: 2, low: null }
 */
export function thresholdsFor(profile: Profile): Thresholds {
  return resolvePolicy(profile.policy ?? defaultPolicy, profile.lenses.length).thresholds
}

/**
 * The problem of a setting that must be a whole number from 1 to 9007199254740991 when set, as a profile's `maxFindings` and the
 * quorum's limits are: a number is quoted, anything else is described by the rule alone. None for an unset value.
 */
export function positiveIntegerProblem(value: unknown): string | undefined {
  if (value === undefined || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1)) return undefined
  return typeof value === 'number'
    ? `must be a positive integer, got ${value}`
    : 'must be a positive integer'
}

function isValidId(id: unknown): id is string {
  return typeof id === 'string' && id.length <= MAX_PROFILE_ID && PROFILE_ID_PATTERN.test(id)
}

/** The refusal of an id of `length` characters, over `MAX_PROFILE_ID`: its length alone, so the refusal never repeats the id. */
export function idLengthProblem(length: number): string {
  return `must be at most ${MAX_PROFILE_ID} characters, got ${length}`
}

/**
 * `unknown` on purpose: an untyped caller can hand over a missing id, and `RegExp.test` would read it as the text "undefined".
 * An id over `MAX_PROFILE_ID` is refused by its length alone, so the refusal never repeats it.
 */
function idProblem(id: unknown): string | undefined {
  if (isValidId(id)) return undefined
  return typeof id === 'string' && id.length > MAX_PROFILE_ID
    ? idLengthProblem(id.length)
    : `must match ${PROFILE_ID_PATTERN.source}, got ${JSON.stringify(id)}`
}

/** `Array.from` reads a hole in an untyped array as `undefined`, so it is reported like any other lens that is not an object. More than `MAX_LENSES` are refused before any is read. */
function lensIssues(lenses: unknown, root: string): ConfigIssue[] {
  if (!Array.isArray(lenses)) {
    return [
      { path: `${root}.lenses`, message: 'must be an array of lenses' },
    ]
  }
  if (lenses.length > MAX_LENSES) {
    return [
      { path: `${root}.lenses`, message: `must hold at most ${MAX_LENSES} lenses` },
    ]
  }
  const issues: ConfigIssue[] = []
  const seen = new Set<unknown>()
  Array.from<unknown>(lenses).forEach((lens, index) => {
    const path = `${root}.lenses.${index}`
    if (!isRecord(lens)) {
      issues.push({ path, message: 'must be an object with an id and a question' })
      return
    }
    const lensIssue = idProblem(lens.id) ?? (seen.has(lens.id)
      ? `repeats the lens id ${JSON.stringify(lens.id)}`
      : undefined)
    if (lensIssue) issues.push({ path: `${path}.id`, message: lensIssue })
    seen.add(lens.id)
    if (typeof lens.question !== 'string') issues.push({ path: `${path}.question`, message: 'must be a string' })
    else if (lens.question.trim() === '') issues.push({ path: `${path}.question`, message: 'must not be empty' })
    if (lens.testCoverage !== undefined && typeof lens.testCoverage !== 'boolean') issues.push({ path: `${path}.testCoverage`, message: 'must be true or false' })
    if (lens.relatedCode !== undefined && typeof lens.relatedCode !== 'boolean') issues.push({ path: `${path}.relatedCode`, message: 'must be true or false' })
  })
  return issues
}

/** The policy is resolved only when its shape is right and the lenses give it a count to resolve against. */
function policyIssues(profile: Profile, root: string): ConfigIssue[] {
  if (profile.policy !== undefined && !isRecord(profile.policy)) {
    return [
      { path: `${root}.policy`, message: 'must be an object with high, medium and low rules' },
    ]
  }
  if (!Array.isArray(profile.lenses)) return []
  return resolvePolicy(profile.policy ?? defaultPolicy, profile.lenses.length).issues.map(issue => ({ path: `${root}.${issue.path}`, message: issue.message }))
}

function promptIssues(prompts: unknown, root: string): ConfigIssue[] {
  if (!isRecord(prompts)) {
    return [
      { path: `${root}.prompts`, message: 'must be an object holding the research and vote templates' },
    ]
  }
  const templates = [
    { name: 'research', problem: researchVariableProblem },
    { name: 'vote', problem: voteVariableProblem },
  ]
  return templates.flatMap(({ name, problem }) => {
    const path = `${root}.prompts.${name}`
    const template = prompts[name]
    return typeof template === 'string'
      ? templateIssues(path, template, problem)
      : [
          { path, message: 'must be a string' },
        ]
  })
}

function researchVariableProblem(name: string): string {
  return name === 'diff'
    ? 'the diff is appended automatically as fenced data'
    : 'the research template takes no variables'
}

function voteVariableProblem(name: string): string | undefined {
  return VOTE_VARIABLES.has(name)
    ? undefined
    : 'the vote template takes {{lens.id}}, {{lens.question}} and {{panel.size}}'
}

/**
 * A blank template is one issue; otherwise one issue for its first `{{` that opens no placeholder, then one per
 * distinct refused name, in order of first appearance.
 */
function templateIssues(path: string, template: string, problem: (name: string) => string | undefined): ConfigIssue[] {
  if (template.trim() === '') {
    return [
      { path, message: 'must not be empty' },
    ]
  }
  const parts = templateParts(template)
  const issues: ConfigIssue[] = []
  if (parts.some(part => part.kind === 'open')) issues.push({ path, message: OPEN_PART_ISSUE })
  const reported = new Set<string>()
  for (const part of parts) {
    if (part.kind !== 'placeholder' || reported.has(part.name)) continue
    reported.add(part.name)
    const reason = problem(part.name)
    if (reason) issues.push({ path, message: `the placeholder ${quotedName(part.name)} is not allowed: ${reason}` })
  }
  return issues
}

/** A refused name is the author's text: JSON-quoted, and cut at 64 code points with a `…` inside the quotes. */
function quotedName(name: string): string {
  const points = Array.from(name)
  return JSON.stringify(points.length > NAME_CODE_POINTS
    ? `${points.slice(0, NAME_CODE_POINTS).join('')}…`
    : name)
}

/** The trimmed name of every placeholder, in order, repeats included. */
function placeholderNames(template: string): string[] {
  return templateParts(template).flatMap(part => part.kind === 'placeholder'
    ? [part.name]
    : [])
}
