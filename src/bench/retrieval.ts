/**
 * Retrieval recall: how often the related code a lens that asks was shown held the code that refutes a false finding. It is measured from places alone,
 * the file and the lines of each excerpt against the locations a case's `refutedBy` names, so it needs no model: the scorer reads it from a run's records,
 * and the dry run works it out from the clone, with the rules and the budgets a run would give each configuration, so the rules can be tuned on a
 * suite's false cases before a run. A refutation is only measurable when the related code can reach it: one in the change is the diff's, and a case
 * that names none has nothing to reach, so both are counted apart.
 */

import type { ResolvedConfig } from '../config/resolve.ts'
import { fitted, touchedPaths } from '../core/related.ts'
import { relatedCodeOf, relatedRecord } from '../core/stages/related.ts'
import type { Quorum, RelatedCode, RelatedExcerpt } from '../core/types.ts'
import { givenOf } from './panel.ts'
import type { CaseChange, PanelCase } from './panel.ts'
import type { Location } from './suite.ts'

/** Where a false case's refutation stands against the related code: `reached` by an excerpt shown, `not-reached`, in the `change` the related code never reads, or named by no code (`no-code`). */
export type RetrievalStatus = 'reached' | 'not-reached' | 'no-code' | 'in-change'

/** The places an excerpt covers: its file and its lines. */
type Place = Pick<RelatedExcerpt, 'file' | 'start' | 'end'>

/** What the excerpts shown came to against a case's refutation. */
export interface Retrieval {
  readonly status: RetrievalStatus
  /** The locations of the refutation that a shown excerpt overlaps, in the case's order: `reached` holds at least one. */
  readonly reached: readonly Location[]
  /** The locations of the refutation outside the change, which the related code can reach and a recall counts: empty for `no-code` and `in-change`. */
  readonly outside: readonly Location[]
}

/** Whether an excerpt shows a line of a location: the same file, and lines that overlap. */
function overlaps(excerpt: Place, location: Location): boolean {
  return excerpt.file === location.file && excerpt.start <= location.end && location.start <= excerpt.end
}

/**
 * Where the refutation of `suiteCase` stands against the excerpts `shown` to a lens that asks, `inChange` saying which files the related code never reads
 * for the case. A case that names no location is `no-code`, one whose every location is in the change `in-change`, and any other `reached`, when a shown
 * excerpt overlaps a location outside the change, or `not-reached`. The locations in the change count toward neither.
 */
export function retrievalOf(suiteCase: PanelCase, shown: readonly Place[], inChange: (file: string) => boolean): Retrieval {
  const locations = suiteCase.refutedBy ?? []
  if (locations.length === 0) {
    return {
      status: 'no-code',
      reached: [],
      outside: [],
    }
  }
  const outside = locations.filter(({ file }) => !inChange(file))
  if (outside.length === 0) {
    return {
      status: 'in-change',
      reached: [],
      outside,
    }
  }
  const reached = outside.filter(location => shown.some(excerpt => overlaps(excerpt, location)))
  return {
    status: reached.length > 0
      ? 'reached'
      : 'not-reached',
    reached,
    outside,
  }
}

/** The recall of a set of false cases: the cases and the locations that can be reached, and those reached, and the cases counted apart. */
export interface RetrievalTotals {
  /** The false cases whose refutation has a location outside the change. */
  readonly eligible: number
  /** Those that a shown excerpt reached. */
  readonly reached: number
  /** The locations outside the change, of the eligible cases. */
  readonly locations: number
  /** Those that a shown excerpt overlaps. */
  readonly reachedLocations: number
  /** The false cases that name no refuting code. */
  readonly noCode: number
  /** The false cases whose every refuting location is in the change. */
  readonly inChange: number
}

/** What `retrievals`, one for each false case, add up to. */
export function retrievalTotals(retrievals: Iterable<Pick<Retrieval, 'status' | 'reached' | 'outside'>>): RetrievalTotals {
  const totals = {
    eligible: 0,
    reached: 0,
    locations: 0,
    reachedLocations: 0,
    noCode: 0,
    inChange: 0,
  }
  for (const { status, reached, outside } of retrievals) {
    if (status === 'no-code') {
      totals.noCode++
    } else if (status === 'in-change') {
      totals.inChange++
    } else {
      totals.eligible++
      totals.locations += outside.length
      totals.reachedLocations += reached.length
      if (status === 'reached') totals.reached++
    }
  }
  return totals
}

/** A configuration as the dry run needs it: its resolved config, whose `exclude` and `send` the related code is worked out under, and the quorum whose estimate gives each lens's budget. */
export interface RetrievalConfiguration {
  readonly config: ResolvedConfig
  readonly quorum: Pick<Quorum, 'estimate'>
}

/** What the dry run worked out for one false case under one configuration. */
export interface CaseRetrieval extends Retrieval {
  readonly id: string
  /** The excerpts the case's votes would be shown: as many as the largest budget of a lens that asks holds. */
  readonly shown: readonly Location[]
  /**
   * What the finding was given: the excerpts shown, the counts of what the rules left out, with the excerpts past the budget counted as `overRoom`, and the reason
   * when they read none. Absent for a case that names no refuting code and for one refuted in the change, whose related code is not worked out.
   */
  readonly code?: RelatedCode
}

/** The largest budget `B` that the estimate gives a lens of the case's profile that asks, or undefined for a profile with none. */
function largestBudget(configuration: RetrievalConfiguration, suiteCase: PanelCase, change: CaseChange): number | undefined {
  const { finding } = suiteCase
  const estimate = configuration.quorum.estimate({
    diff: change.diff,
    send: configuration.config.send,
    findings: [
      givenOf(finding),
    ],
    relatedCode: true,
  })
  const budgets = Object.values(estimate.profiles[finding.profile]?.relatedCode ?? {})
  return budgets.length === 0
    ? undefined
    : Math.max(...budgets)
}

/**
 * Work out, with no model, how far the related code of each false case of `cases` reaches its refutation, for each of `configurations`, in order. A false
 * case is worked out when its change was read (`changes`, by case id) with a reader of related code, and its profile has a lens that asks under the
 * configuration, so a profile with none gives no entry. The rules are the review's own (`relatedCodeOf`, under the configuration's `exclude` and `send`),
 * and the excerpts shown are those a vote of the lens with the largest budget the estimate gives would carry: the first ones whose block fits it. That
 * budget is the estimate's, which counts the largest section and the longest finding, so at a voter's stated room it is a lower bound of the run's: the dry
 * run can read lower than a run, never higher. A true case, and a case whose change was not read, give none. A case that names no refuting code, or whose
 * refutation is in the change, is counted without its related code worked out.
 *
 * @throws the reason of `signal` when it aborts
 */
export async function dryRunRetrieval(cases: readonly PanelCase[], changes: ReadonlyMap<string, CaseChange>, configurations: readonly RetrievalConfiguration[], signal?: AbortSignal): Promise<ReadonlyArray<readonly CaseRetrieval[]>> {
  const found: CaseRetrieval[][] = []
  for (const configuration of configurations) {
    const entries: CaseRetrieval[] = []
    for (const suiteCase of cases) {
      signal?.throwIfAborted()
      const change = changes.get(suiteCase.id)
      if (suiteCase.label || change?.related === undefined) continue
      const budget = largestBudget(configuration, suiteCase, change)
      if (budget === undefined) continue
      const touched = touchedPaths({
        diff: change.diff,
        leftOut: change.leftOut,
        review: change.source.kind === 'paths'
          ? 'paths'
          : 'change',
        cited: suiteCase.finding.file,
      })
      const inChange = (file: string): boolean => touched.has(file)
      const apart = retrievalOf(suiteCase, [], inChange)
      if (apart.status === 'no-code' || apart.status === 'in-change') {
        entries.push({ id: suiteCase.id, ...apart, shown: [] })
        continue
      }
      const picked = await relatedCodeOf({
        diff: change.diff,
        source: change.source,
        leftOut: change.leftOut,
        send: configuration.config.send,
        finding: suiteCase.finding,
      }, {
        reader: change.related,
        exclude: configuration.config.exclude,
        signal,
      })
      const count = fitted(picked.excerpts, budget)
      const record = relatedRecord(picked, picked.excerpts.length - count)
      const shown = record.excerpts.slice(0, count).map(({ file, start, end }): Location => ({ file, start, end }))
      entries.push({
        id: suiteCase.id,
        ...retrievalOf(suiteCase, shown, inChange),
        shown,
        code: {
          ...record,
          excerpts: record.excerpts.slice(0, count),
        },
      })
    }
    found.push(entries)
  }
  return found
}
