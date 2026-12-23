import type { Profile } from '../core/types.ts'
import { REFUTATION_VOTE } from './vote.ts'

/**
 * Broken access control that the changed lines bring in, as an advisory review: a caller who can read or do what they should not be
 * allowed to. It is one class of what `securityProfile` looks for, asked for alone, since a missing check is a gap in the code's logic
 * and not a pattern a scanner matches. It fails nothing (`failOn: none`), asks for 20 findings a request and keeps a finding only near a
 * line the change adds or removes, and it is deep-frozen data as the other built-in profiles are. Its labelled set is
 * `bench/access-control/`, of which no figure is published yet: it is design intent, not measured precision.
 *
 * Its `unguarded` and `exposed` lenses set `relatedCode`: the check and the route often live in another file, which a review with related
 * code on gives their votes; `restricted` judges from the finding and sets none. It lists no review rule, since `requireRule` would drop a
 * true finding that cites none and the rules would only repeat the template.
 */
export const accessControlProfile: Profile = Object.freeze({
  id: 'access-control',
  prompts: Object.freeze({
    research: [
      'Review this diff for broken access control and nothing else: code the change adds or alters that lets a caller read or do what they should not be allowed to. Look for:',
      '- a route, a handler, a job or an exported action that never checks who the caller is, or what they may do',
      '- an object read, changed or deleted by an id the caller supplies, with no check that it is theirs',
      '- a query or a write that is not limited to the caller\'s own tenant, organization or workspace',
      '- a role, an owner or a permission taken from the request itself',
      '- a check that tests the wrong thing, runs after the act or lets a case through',
      '- a check the change removes or weakens',
      '',
      'Compare each entry point the diff adds with the checks its neighbours make. A finding\'s quote is the code that acts without the check, or the check that is wrong, and its category is its CWE id: CWE-862 for a missing check, CWE-863 for a wrong one, CWE-639 for an object reached by an id the caller controls, CWE-306 for a critical function that asks for no login, or CWE-269 for a privilege the caller can give themselves.',
    ].join('\n'),
    vote: REFUTATION_VOTE,
  }),
  lenses: Object.freeze([
    Object.freeze({
      id: 'unguarded',
      question: 'Is the access check really missing or wrong where this code runs? Keep=false when a middleware, a decorator, a route group, a policy, a query limited to the caller, or the code that calls this one, in any block you receive, already makes it.',
      relatedCode: true,
    }),
    Object.freeze({
      id: 'exposed',
      question: 'Can a caller who lacks that right reach this code: does a route, a message, a job or an exported action run it on their input or on their behalf? Keep=false for code that only an operator, a test or a trusted internal caller runs.',
      relatedCode: true,
    }),
    Object.freeze({
      id: 'restricted',
      question: 'Is what the code gives away meant to be restricted: the data of another user, tenant or role, or an action only they may take? Keep=false for what is public by design or already belongs to the caller.',
    }),
  ]),
  policy: Object.freeze({ high: 'unanimous', medium: 'majority', low: 'off' }),
  failOn: 'none',
  maxFindings: 20,
  changedLinesOnly: true,
  doNotReport: [
    '- injection, cross-site scripting, path traversal, memory safety and cryptography, which the security profile reviews',
    '- hardening that stops no caller from gaining access, such as a rate limit, an audit log or a shorter token lifetime',
    '- code that only an operator, a migration or a test runs',
    '- code whose access check the diff shows on the way to it',
    '- issues in code the change does not touch',
  ].join('\n'),
})
