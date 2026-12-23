import { describe, expect, it } from 'vitest'
import { profileIssues, profileWarnings } from '../core/profile.ts'
import type { Profile } from '../core/types.ts'
import { flagged } from '../testing/related.ts'
import { accessControlProfile } from './access-control.ts'
import { bestPracticesProfile } from './best-practices.ts'
import { ciWorkflowsProfile } from './ci-workflows.ts'
import { codeReviewProfile } from './code-review.ts'
import { BUILT_IN, BUILT_IN_IDS, BUILT_IN_PROFILES, UNMEASURED } from './index.ts'
import { llmAppsProfile } from './llm-apps.ts'
import { performanceProfile } from './performance.ts'
import { securityProfile } from './security.ts'
import { REFUTATION_VOTE } from './vote.ts'

describe('the built-in profiles', () => {
  it('lists security, code-review, best-practices, performance, access-control, ci-workflows and llm-apps by their own ids, security alone measured', () => {
    expect(BUILT_IN_IDS).toEqual([
      'security',
      'code-review',
      'best-practices',
      'performance',
      'access-control',
      'ci-workflows',
      'llm-apps',
    ])
    expect(UNMEASURED).toEqual(new Set([
      'code-review',
      'best-practices',
      'performance',
      'access-control',
      'ci-workflows',
      'llm-apps',
    ]))
    expect(BUILT_IN.get('code-review')).toBe(codeReviewProfile)
    expect([
      ...BUILT_IN.keys(),
    ]).toEqual(BUILT_IN_IDS)
    expect(BUILT_IN_PROFILES.map(({ profile, measured }) => [profile, measured])).toEqual([
      [securityProfile, true],
      [codeReviewProfile, false],
      [bestPracticesProfile, false],
      [performanceProfile, false],
      [accessControlProfile, false],
      [ciWorkflowsProfile, false],
      [llmAppsProfile, false],
    ])
    expect(Object.isFrozen(BUILT_IN_PROFILES)).toBe(true)
    expect(BUILT_IN_PROFILES.every(entry => Object.isFrozen(entry))).toBe(true)
  })

  it.each([...BUILT_IN_IDS])('holds %s as a valid profile that warns of nothing, frozen down to its rules', (id) => {
    const profile = BUILT_IN.get(id)
    expect(profile).toBeDefined()
    expect(profileIssues(profile!)).toEqual([])
    expect(profileWarnings(profile!)).toEqual([])
    expect(Object.isFrozen(profile)).toBe(true)
    expect(Object.isFrozen(profile!.prompts)).toBe(true)
    expect(Object.isFrozen(profile!.lenses)).toBe(true)
    expect(profile!.lenses.every(lens => Object.isFrozen(lens))).toBe(true)
    expect(Object.isFrozen(profile!.policy)).toBe(true)
    if (profile!.paths !== undefined) expect(Object.isFrozen(profile!.paths)).toBe(true)
    if (profile!.rules !== undefined) {
      expect(Object.isFrozen(profile!.rules)).toBe(true)
      expect(profile!.rules.every(rule => Object.isFrozen(rule))).toBe(true)
    }
  })

  it('reads test coverage in best-practices alone, and sends it to the votes of its absent lens alone', () => {
    expect([
      ...BUILT_IN.values(),
    ].filter(profile => profile.testCoverage === true).map(profile => profile.id)).toEqual(['best-practices'])
    expect(bestPracticesProfile.lenses.filter(lens => lens.testCoverage === true).map(lens => lens.id)).toEqual(['absent'])
    for (const profile of [
      securityProfile,
      codeReviewProfile,
      performanceProfile,
      accessControlProfile,
      ciWorkflowsProfile,
      llmAppsProfile,
    ]) {
      expect(Object.hasOwn(profile, 'testCoverage')).toBe(false)
      expect(profile.lenses.some(lens => Object.hasOwn(lens, 'testCoverage'))).toBe(false)
    }
  })

  it('reads the whole change in every profile but ci-workflows, which reads the files a CI system runs', () => {
    expect(BUILT_IN_PROFILES.filter(({ profile }) => profile.paths !== undefined).map(({ profile }) => profile.id)).toEqual(['ci-workflows'])
  })

  it('flags the eight built-in lenses and no other', () => {
    expect([
      ...BUILT_IN.values(),
    ].flatMap(profile => profile.lenses.filter(lens => lens.relatedCode === true).map(lens => `${profile.id}/${lens.id}`))).toEqual([
      'security/reachability',
      'security/defenses',
      'code-review/real',
      'performance/hot',
      'access-control/unguarded',
      'access-control/exposed',
      'llm-apps/steered',
      'llm-apps/unguarded',
    ])
    // A lens that does not ask holds no key, so a profile that spreads one and a record that lists its fields read what they did.
    for (const profile of BUILT_IN.values()) {
      for (const lens of profile.lenses.filter(lens => lens.relatedCode !== true)) expect(Object.hasOwn(lens, 'relatedCode'), `${profile.id}/${lens.id}`).toBe(false)
    }
    // No profile asks as a whole: the switch is the config's.
    for (const profile of BUILT_IN.values()) expect(Object.hasOwn(profile, 'relatedCode')).toBe(false)
  })

  // The core's specs of related code run on these copies, so each shipped profile must be the copy it was tested as.
  it.each<[string, Profile, Profile]>([
    [
      'security',
      securityProfile,
      flagged(securityProfile, 'reachability', 'defenses'),
    ],
    [
      'code-review',
      codeReviewProfile,
      flagged(codeReviewProfile, 'real'),
    ],
    [
      'performance',
      performanceProfile,
      flagged(performanceProfile, 'hot'),
    ],
    [
      'access-control',
      accessControlProfile,
      flagged(accessControlProfile, 'unguarded', 'exposed'),
    ],
    [
      'best-practices',
      bestPracticesProfile,
      flagged(bestPracticesProfile),
    ],
    [
      'ci-workflows',
      ciWorkflowsProfile,
      flagged(ciWorkflowsProfile),
    ],
    [
      'llm-apps',
      llmAppsProfile,
      flagged(llmAppsProfile, 'steered', 'unguarded'),
    ],
  ])('holds %s as the flagged copy the core\'s specs of related code run on', (_id, shipped, copy) => {
    expect(shipped).toStrictEqual(copy)
  })

  it('shares one vote template across every profile', () => {
    expect([
      ...BUILT_IN.values(),
    ].map(profile => profile.prompts.vote)).toEqual(BUILT_IN_IDS.map(() => REFUTATION_VOTE))
    expect(REFUTATION_VOTE).toBe(securityProfile.prompts.vote)
  })
})
