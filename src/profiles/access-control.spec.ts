import { describe, expect, it } from 'vitest'
import { accessControlProfile } from './access-control.ts'
import { REFUTATION_VOTE } from './vote.ts'

describe('accessControlProfile', () => {
  it('judges each finding from unguarded, exposed and restricted, the first two with related code', () => {
    expect(accessControlProfile.id).toBe('access-control')
    expect(accessControlProfile.prompts.vote).toBe(REFUTATION_VOTE)
    expect(accessControlProfile.lenses).toEqual([
      { id: 'unguarded', question: 'Is the access check really missing or wrong where this code runs? Keep=false when a middleware, a decorator, a route group, a policy, a query limited to the caller, or the code that calls this one, in any block you receive, already makes it.', relatedCode: true },
      { id: 'exposed', question: 'Can a caller who lacks that right reach this code: does a route, a message, a job or an exported action run it on their input or on their behalf? Keep=false for code that only an operator, a test or a trusted internal caller runs.', relatedCode: true },
      { id: 'restricted', question: 'Is what the code gives away meant to be restricted: the data of another user, tenant or role, or an action only they may take? Keep=false for what is public by design or already belongs to the caller.' },
    ])
  })

  it('is advisory, and asks for no more than the other unmeasured profiles do', () => {
    expect(accessControlProfile).toMatchObject({
      policy: { high: 'unanimous', medium: 'majority', low: 'off' },
      failOn: 'none',
      maxFindings: 20,
      changedLinesOnly: true,
    })
    for (const unset of [
      'rules',
      'requireRule',
      'testCoverage',
      'guidelines',
    ]) expect(Object.hasOwn(accessControlProfile, unset), unset).toBe(false)
  })

  it('names each kind of broken access control it looks for by its CWE id', () => {
    for (const id of [
      'CWE-862',
      'CWE-863',
      'CWE-639',
      'CWE-306',
      'CWE-269',
    ]) expect(accessControlProfile.prompts.research).toContain(id)
  })

  it('leaves to the security profile what that profile reviews', () => {
    expect(accessControlProfile.doNotReport?.split('\n')).toEqual([
      '- injection, cross-site scripting, path traversal, memory safety and cryptography, which the security profile reviews',
      '- hardening that stops no caller from gaining access, such as a rate limit, an audit log or a shorter token lifetime',
      '- code that only an operator, a migration or a test runs',
      '- code whose access check the diff shows on the way to it',
      '- issues in code the change does not touch',
    ])
  })

  it('says what its quote and its category hold, and leaves the fields to quorum\'s request', () => {
    expect(accessControlProfile.prompts.research).toMatch(/A finding's quote is the code that acts without the check/)
    expect(accessControlProfile.prompts.research).not.toContain('`summary`')
    expect(accessControlProfile.prompts.research).not.toContain('verbatim')
    expect(accessControlProfile.prompts.research).not.toContain('{{')
  })
})
