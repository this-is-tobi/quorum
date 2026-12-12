/** The record of one provider's check that the specs of its lines and of its fragment read. */

import type { ProviderCheck } from '../core/check.ts'

/** A record of `local` that reached its server, in a mode quorum may move, and did not pass, over which `over` sets what a case needs. */
export function providerCheck(over: Partial<ProviderCheck> = {}): ProviderCheck {
  return {
    provider: { id: 'local', model: 'local-model' },
    reached: { outcome: 'answered' },
    mode: 'json',
    window: {},
    requests: 0,
    spent: 0,
    capped: false,
    durationMs: 0,
    settings: {},
    passed: false,
    ...over,
  }
}
