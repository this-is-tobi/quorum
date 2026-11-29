import { ConfigError, issuePath } from '../errors.ts'
import type { ConfigIssue } from '../errors.ts'
import { isRecord } from '../output.ts'
import type { Finding, FindingDetails, GivenFinding } from '../types.ts'
import { MAX_SUMMARY, plainText } from '../verify.ts'
import type { ProfileRun } from './context.ts'
import { dedupKey } from './dedup.ts'
import { checkFindings, readPolicyOf } from './research.ts'

/** The fields of a given finding, in the order `givenIssues` reads them. */
const FIELDS: readonly string[] = [
  'profile',
  'file',
  'line',
  'category',
  'summary',
  'rule',
]

/**
 * The problems of the findings `Quorum.judge` is given, as fields, before the diff is read: they are an array of at least one finding, each an
 * object of the known fields alone, whose `profile` names a profile of `runs`, whose `file` is a non-empty string, `line` a whole number of at
 * least 1, `category` a string and `summary` a string that holds a claim once cleaned as a finder's is, and whose `rule`, when it names one, is
 * a string and belongs to a profile that lists rules. Each is an issue at `findings` or `findings.<index>` and below, and an unknown field's
 * path never prints a key that is no safe name.
 */
export function givenIssues(findings: unknown, runs: readonly ProfileRun[]): ConfigIssue[] {
  if (!Array.isArray(findings)) {
    return [
      { path: 'findings', message: 'must be an array of the findings to judge' },
    ]
  }
  if (findings.length === 0) {
    return [
      { path: 'findings', message: 'must hold at least one finding' },
    ]
  }
  // `Array.from` reads a hole as `undefined`, so it is reported like any other finding that is not an object.
  return Array.from<unknown>(findings).flatMap((finding, index) => findingIssues(finding, index, runs))
}

/** The problems of one given finding, the one at `index`. */
function findingIssues(finding: unknown, index: number, runs: readonly ProfileRun[]): ConfigIssue[] {
  const at = `findings.${index}`
  if (!isRecord(finding)) {
    return [
      { path: at, message: 'must be a finding to judge: an object with profile, file, line, category and summary' },
    ]
  }
  const issues: ConfigIssue[] = Object.keys(finding).filter(key => !FIELDS.includes(key)).map(key => ({
    path: issuePath(['findings', index, key]),
    message: 'is not a known field',
  }))
  const { profile, file, line, category, summary, rule } = finding
  const run = typeof profile === 'string'
    ? runs.find(each => each.id === profile)
    : undefined
  if (typeof profile !== 'string') issues.push({ path: `${at}.profile`, message: 'must be a string' })
  else if (run === undefined) issues.push({ path: `${at}.profile`, message: 'names no profile of the quorum' })
  if (typeof file !== 'string' || file === '') issues.push({ path: `${at}.file`, message: 'must be a non-empty string' })
  if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1) issues.push({ path: `${at}.line`, message: 'must be a whole number of at least 1' })
  if (typeof category !== 'string') issues.push({ path: `${at}.category`, message: 'must be a string' })
  if (typeof summary !== 'string' || plainText(summary, MAX_SUMMARY) === '') issues.push({ path: `${at}.summary`, message: 'must be a string that holds the claim' })
  if (rule !== undefined && typeof rule !== 'string') {
    issues.push({ path: `${at}.rule`, message: 'must be a string' })
  } else if (typeof rule === 'string' && rule.trim() !== '' && run !== undefined && run.rules.length === 0) {
    issues.push({ path: `${at}.rule`, message: `names a rule, and ${run.id} lists none` })
  }
  return issues
}

/** A given finding as a finder's reply states one: it has no quote, so no check can move it. */
function detailsOf(finding: GivenFinding): FindingDetails {
  return {
    file: finding.file,
    line: finding.line,
    category: finding.category,
    quote: '',
    summary: finding.summary,
    ...finding.rule === undefined
      ? {}
      : { rule: finding.rule },
  }
}

/**
 * Check the findings `Quorum.judge` is given by the code that checks a finder's (`checkFindings`), against the filtered diff's `sections` and
 * each profile's `runs` as the review sends them (`withSent`), and name them. A finder's finding a check drops or changes is dropped and counted;
 * a given one is the caller's input, so the call is refused instead, before any call is made, as a `ConfigError` with one issue per finding at
 * `findings.<index>`: its reason is the one research writes (outside the diff, away from the change of a profile that reviews changed lines only,
 * a citation the review does not send or that a profile that requires a rule lacks), or that it repeats an earlier finding of its profile, which
 * `dedup` would drop. Each finding is checked alone, with no anchor, since it has no quote to move it to, for its own issue; the findings of each
 * profile are then named together, so their ids and their fingerprints rank as research ranks a finder's. A profile given more than `cap`
 * findings is one issue at `findings`, and refuses the call before any finding is read.
 *
 * The result holds the profiles that were given findings, in the order of `runs`, each with its findings in the order they were given.
 * `findings` must have passed `givenIssues`, and name profiles of `runs`.
 *
 * @throws ConfigError listing every issue of the stage it fails: the profiles given more than `cap` findings, else the findings a check refuses
 */
export function checkGiven(findings: readonly GivenFinding[], runs: readonly ProfileRun[], sections: ReadonlyMap<string, string>, cap: number): ReadonlyMap<string, Finding[]> {
  const counts = new Map<string, number>()
  for (const { profile } of findings) counts.set(profile, (counts.get(profile) ?? 0) + 1)
  const capped: ConfigIssue[] = runs.flatMap(run => (counts.get(run.id) ?? 0) > cap
    ? [
        { path: 'findings', message: `holds ${counts.get(run.id)} findings of ${run.id}, past the findings cap of ${cap}` },
      ]
    : [])
  if (capped.length > 0) throw new ConfigError(capped)
  const issues: ConfigIssue[] = []
  const seen = new Map<string, number>()
  for (const [index, finding] of findings.entries()) {
    const run = runs.find(each => each.id === finding.profile)!
    const checked = checkFindings([
      detailsOf(finding),
    ], sections, run.id, readPolicyOf(run), { anchor: false })
    const [reason] = [
      ...checked.invalid,
      ...checked.away,
      ...checked.invalidRules,
    ]
    if (reason !== undefined) {
      issues.push({ path: `findings.${index}`, message: reason })
      continue
    }
    const key = JSON.stringify([
      run.id,
      dedupKey(checked.findings[0]),
    ])
    const earlier = seen.get(key)
    if (earlier === undefined) seen.set(key, index)
    else issues.push({ path: `findings.${index}`, message: `repeats findings.${earlier}: the same profile, file, line and category` })
  }
  if (issues.length > 0) throw new ConfigError(issues)
  return new Map(runs.flatMap((run) => {
    const own = findings.filter(({ profile }) => profile === run.id)
    return own.length === 0
      ? []
      : [
          [run.id, checkFindings(own.map(detailsOf), sections, run.id, readPolicyOf(run), { anchor: false }).findings] as const,
        ]
  }))
}
