/**
 * Panel scores written by hand for the specs of the `on` arm: what a judgment earned when its votes were given related code, without a run, a
 * clone or a model. `panelScore` (`bench.ts`) is the score of the arms that read none; these add what the third arm's records score.
 */

import type { JudgmentScore } from '../bench/panel-report.ts'
import type { Location } from '../bench/suite.ts'
import { panelScore } from './bench.ts'

/** The place the fixtures' related code is read from, and the code of a false case's refutation. */
export const LIB: Location = { file: 'src/lib.js', start: 1, end: 3 }

/** What a judgment of the `on` arm scores of its related code: the fields of `JudgmentScore.related`, each given or left to the default of `onScore`. */
export type OnRelated = NonNullable<JudgmentScore['related']>

/**
 * What one judgment of the `on` arm of a finding of `label` earned when the panel `kept` it or discarded it, its three lenses voting alike
 * as `panelScore`'s do: the votes of the two lenses that ask were given the one excerpt `LIB` names, and each discarding vote of them
 * quotes it once for every two, so a discarded finding has two discards by a lens that asks, one of them quoting; a false case's excerpt
 * reaches its refutation, which `LIB` locates, outside the change. `related` lays its fields over these.
 */
export function onScore(kept: boolean, label: boolean, related: Partial<OnRelated> = {}): JudgmentScore {
  return {
    ...panelScore(kept, label),
    related: {
      given: true,
      shown: [LIB],
      flagged: kept
        ? 0
        : 2,
      quoting: kept
        ? 0
        : 1,
      ...label
        ? {}
        : {
            retrieval: {
              status: 'reached',
              reached: [LIB],
              outside: [LIB],
            },
          },
      ...related,
    },
  }
}

/** What a judgment of the `on` arm earned when its votes were given no related code: `onScore`'s, with nothing shown, no excerpt reached and no vote quoting one. */
export function onScoreWithNone(kept: boolean, label: boolean): JudgmentScore {
  return onScore(kept, label, {
    given: false,
    shown: [],
    quoting: 0,
    ...label
      ? {}
      : {
          retrieval: {
            status: 'not-reached',
            reached: [],
            outside: [LIB],
          },
        },
  })
}
