/**
 * What a review reads of its providers' servers before it starts: the window each loaded, read once per provider object,
 * all at once, each for at most `READ_TIMEOUT_MS`. A read only lowers: the effective window of a provider is the lesser of
 * the one it states and the one its server loaded, and a read that fails, or reports a window that is not lower, changes
 * nothing. The effective runs size, plan and send every request of a lowered provider at that window.
 *
 * Every field of what the reads produce is a code word, a number or a provider's id: no word of a server's or a provider
 * object's reaches a line.
 */

import { profileBudgets, roomIssues, shortRooms } from './budgets.ts'
import type { BudgetSettings, ProfileBudgets } from './budgets.ts'
import type { Clock } from './clock.ts'
import { issuePath } from './errors.ts'
import type { ConfigIssue } from './errors.ts'
import { discoveryOf } from './ports.ts'
import type { Discovery, Provider, WindowFailure } from './ports.ts'
import type { ProfileRun, Target } from './stages/context.ts'
import type { Adaptation, ProviderRef } from './types.ts'

/** What a provider whose server answers as Ollama behind its OpenAI-compatible API is told, after its id: the words of the refusal, code words only. */
export const OLLAMA_OPENAI_WORDS = 'answers as an Ollama server on its OpenAI-compatible API, which cuts a prompt past its context in silence and takes no num_ctx: use preset: ollama, its native API, or set loadedWindow: off once OLLAMA_CONTEXT_LENGTH is at least contextTokens'

/** How long a read of a server may take, in milliseconds, on the review's clock: a server that is down or silent delays the review's start by this much at most. */
export const READ_TIMEOUT_MS = 10_000

/** How long a provider has, once its read's signal is aborted, to answer from the abort before the read ends as a timeout: the last second of `READ_TIMEOUT_MS`. */
export const READ_GRACE_MS = 1_000

/** The read of a provider that rejected: a `timeout` when it rejected on the bound's abort, else `unreadable`. */
function unanswered(bound: AbortSignal): Discovery {
  return {
    kind: 'unread',
    failure: bound.aborted ? 'timeout' : 'unreadable',
  }
}

/**
 * One read of `target`'s server: the `discover` the target captured when the quorum was created, called once as its provider's own,
 * with a signal that aborts `READ_GRACE_MS` before `READ_TIMEOUT_MS` on `clock` and with `options.stop`, as `discoveryOf` reads the
 * answer. A provider that answers from its signal's abort within the grace is heard, so a read that names no gap stays silent when
 * its server hangs, and a window read answers `timeout`. A read that outlasts `READ_TIMEOUT_MS` is `unread` as a `timeout`, whatever
 * the provider does with its signal; one that rejects or throws before the abort, or answers what is no discovery, is `unreadable`.
 * A target that captured no `discover` has nothing to read: `{ kind: 'read' }`. Nothing is retried.
 *
 * The review's own stop is not a failed read: when `options.stop` aborts before the read ends, or is aborted as it ends, the read
 * rejects with its reason, so an abort is never turned into a gap.
 */
export async function readServer(target: Pick<Target, 'provider' | 'discover'>, options: { readonly stop: AbortSignal, readonly clock: Clock }): Promise<Discovery> {
  const { stop, clock } = options
  const { provider, discover } = target
  stop.throwIfAborted()
  if (discover === undefined) return { kind: 'read' }
  const bound = new AbortController()
  let cancel = (): void => {}
  let onStop = (): void => {}
  const ended = new Promise<Discovery>((resolve, reject) => {
    const cancelAbort = clock.timer(READ_TIMEOUT_MS - READ_GRACE_MS, () => bound.abort())
    const cancelEnd = clock.timer(READ_TIMEOUT_MS, () => {
      bound.abort()
      resolve({ kind: 'unread', failure: 'timeout' })
    })
    cancel = () => {
      cancelAbort()
      cancelEnd()
    }
    onStop = () => reject(stop.reason)
    stop.addEventListener('abort', onStop, { once: true })
  })
  const answered = new Promise<Discovery>((resolve) => {
    try {
      Promise.resolve(Reflect.apply(discover, provider, [
        AbortSignal.any([stop, bound.signal]),
      ])).then(
        answer => resolve(discoveryOf(answer)),
        () => resolve(unanswered(bound.signal)),
      )
    } catch {
      resolve({ kind: 'unread', failure: 'unreadable' })
    }
  })
  try {
    const discovery = await Promise.race([answered, ended])
    // An answer that came as the review stopped is not trusted: the provider saw the stop as its own abort.
    stop.throwIfAborted()
    return discovery
  } finally {
    cancel()
    stop.removeEventListener('abort', onStop)
  }
}

/** The first target of each distinct provider object of `runs` that captured a `discover`, research first and each lens after it, in the order a run first uses them. */
function readers(runs: readonly ProfileRun[]): Target[] {
  const found = new Map<Provider, Target>()
  for (const run of runs) {
    for (const target of [run.research, ...run.lenses]) {
      if (target.discover !== undefined && !found.has(target.provider)) found.set(target.provider, target)
    }
  }
  return [
    ...found.values(),
  ]
}

/**
 * Reads the server of every distinct provider object of `runs` that captured a `discover`, once each though research and several
 * lenses use it, all at once, each under `READ_TIMEOUT_MS` (`readServer`). The map holds each read that ended: a read the review's own
 * stop cut (`options.stop` aborted: the deadline, an interrupt or the caller's abort) is left out, so the stop is never a gap, and the
 * caller reads the stop itself.
 */
export async function readServers(runs: readonly ProfileRun[], options: { readonly stop: AbortSignal, readonly clock: Clock }): Promise<ReadonlyMap<Provider, Discovery>> {
  const targets = readers(runs)
  const settled = await Promise.allSettled(targets.map(target => readServer(target, options)))
  const reads = new Map<Provider, Discovery>()
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') reads.set(targets[index].provider, result.value)
  })
  return reads
}

/** A read that failed for a provider that states a window: what the review counts instead, and why. Code words and numbers only. */
export interface WindowUnread {
  readonly provider: Readonly<ProviderRef>
  /** The window the provider states, which the review counts. */
  readonly window: number
  readonly failure: WindowFailure
  /** The status of the reply, for a failure `http`. */
  readonly status?: number
}

/** What a review's reads made of its runs. */
export interface Loaded {
  /** The runs the review runs: a run with a lowered provider is a copy whose targets of it hold the lower window; every other run is the one given. */
  readonly runs: readonly ProfileRun[]
  /** The budgets and rooms of each run at its effective windows, by profile id. */
  readonly budgets: Readonly<Record<string, ProfileBudgets>>
  /** One adaptation for each provider object whose window was lowered, in the order a run first uses it. */
  readonly adaptations: readonly Adaptation[]
  /** One line for each provider object that states a window and whose read failed. */
  readonly unread: readonly WindowUnread[]
  /** The refusals: a profile a lower window leaves no room, the loaded window named first. None when every run keeps its room. */
  readonly issues: readonly ConfigIssue[]
}

/** The slots of a target once `discovery` is read: the read's, or the lesser of the stated and the read's, and the stated when the read reports none. */
function loadedSlots(stated: number | undefined, read: number | undefined): number | undefined {
  if (read === undefined) return stated
  return stated === undefined
    ? read
    : Math.min(stated, read)
}

/**
 * A copy of `target` at what `discovery` reports. A window lower than the one the target states is its `window` and `loaded`, and its
 * `room` and `worstCase` are asked for requests that carry it, and it is `trained` when the read says the window is the model's trained
 * context. The slots the read reports are its `slots`, or the lesser of them and the ones it states. It keeps its provider, so the lanes
 * and the adaptations that key on the provider see one. The target itself for any other read, a higher or equal window, slots that are
 * not fewer, a target that states no window and no read at all: a read only lowers.
 */
export function loadedTarget<T extends Target>(target: T, discovery: Discovery | undefined): T {
  if (discovery?.kind !== 'read') return target
  const slots = loadedSlots(target.slots, discovery.slots)
  const lowered = discovery.window !== undefined && target.window !== undefined && discovery.window < target.window
    ? discovery.window
    : undefined
  if (lowered === undefined && slots === target.slots) return target
  if (lowered === undefined) return { ...target, slots }
  const atLoaded = (stating: Target['room']): Target['room'] => stating === undefined
    ? undefined
    : request => Reflect.apply(stating, target.provider, [
      { ...request, window: lowered },
    ])
  return {
    ...target,
    slots,
    window: lowered,
    loaded: lowered,
    ...discovery.trained === true
      ? { trained: true as const }
      : {},
    room: atLoaded(target.room),
    worstCase: atLoaded(target.worstCase),
  }
}

/** The refusal of a lowered target whose room is short: the window its server loaded, or the model's trained context, and the one `stated` states, then what is enough: the stated window, since a review at it passed the room check. */
function loadedWords(stated: number, loaded: number, trained: boolean): string {
  const head = trained
    ? `the model's trained context is ${loaded} tokens, less than contextTokens ${stated}: use a model trained on a larger context`
    : `the server loaded a window of ${loaded} tokens, less than contextTokens ${stated}: load the model with a larger window`
  return `${head}; one of ${stated} tokens, as contextTokens states, is enough`
}

/** The refusals of `effective`'s lowered targets whose room is `short`, research first: each names the window the target was lowered to and the one `stated` states, at the provider's id. */
function loadedIssues(stated: ProfileRun, effective: ProfileRun, short: ReturnType<typeof shortRooms>): ConfigIssue[] {
  const pairs = [
    [stated.research, effective.research, short.research] as const,
    ...stated.lenses.map((lens, index) => [
      lens,
      effective.lenses[index],
      short.lenses.has(lens.id),
    ] as const),
  ]
  return pairs.flatMap(([from, to, isShort]) => from.window === undefined || to.loaded === undefined || !isShort
    ? []
    : [
        {
          path: issuePath(['providers', to.ref.id]),
          message: loadedWords(from.window, to.loaded, to.trained === true),
        },
      ])
}

/** The refusals of the providers whose server answered as Ollama on its OpenAI-compatible API: one at each provider's id, in the order a run first uses them. */
function refusedIssues(runs: readonly ProfileRun[], reads: ReadonlyMap<Provider, Discovery>): ConfigIssue[] {
  const seen = new Set<Provider>()
  const issues: ConfigIssue[] = []
  for (const run of runs) {
    for (const target of [run.research, ...run.lenses]) {
      if (seen.has(target.provider)) continue
      seen.add(target.provider)
      if (reads.get(target.provider)?.kind === 'refused') {
        issues.push({
          path: issuePath(['providers', target.ref.id]),
          message: OLLAMA_OPENAI_WORDS,
        })
      }
    }
  }
  return issues
}

/**
 * The runs of a review at the windows its reads found: each provider object's read lowers the targets that use it, the budgets and rooms
 * of every run are computed again at the effective windows (`profileBudgets`, with the same signature `createQuorum` uses at the stated
 * ones), and a run whose room the lower window leaves under what a hunk may need is a refusal: first an issue at each lowered provider
 * whose room fails, and at no other, that names its loaded window and says the stated one is enough (the room's own words name
 * `contextTokens`, which the operator set high enough), then the room's issues. A read that refused, failed or
 * found nothing lowers nothing; one that refused, because the server answers as Ollama behind its OpenAI-compatible API, is an issue
 * of its own at the provider's id, before every other.
 */
export function loadedRuns(runs: readonly ProfileRun[], reads: ReadonlyMap<Provider, Discovery>, settings: BudgetSettings): Loaded {
  const effective = runs.map((run) => {
    const research = loadedTarget(run.research, reads.get(run.research.provider))
    const lenses = run.lenses.map(lens => loadedTarget(lens, reads.get(lens.provider)))
    return research === run.research && lenses.every((lens, index) => lens === run.lenses[index])
      ? run
      : Object.freeze({ ...run, research, lenses })
  })
  const adaptations: Adaptation[] = []
  const unread: WindowUnread[] = []
  const seen = new Set<Provider>()
  for (const run of runs) {
    for (const target of [run.research, ...run.lenses]) {
      if (seen.has(target.provider)) continue
      seen.add(target.provider)
      const discovery = reads.get(target.provider)
      const lowered = loadedTarget(target, discovery)
      if (lowered !== target && target.window !== undefined && lowered.loaded !== undefined) {
        adaptations.push({
          provider: target.ref.id,
          setting: 'window',
          from: String(target.window),
          to: String(lowered.loaded),
          cause: 'loaded-window',
          ...discovery?.kind === 'read' && discovery.trained === true
            ? { trained: true as const }
            : {},
        })
      } else if (discovery?.kind === 'unread' && target.window !== undefined) {
        unread.push({
          provider: target.ref,
          window: target.window,
          failure: discovery.failure,
          ...discovery.status === undefined
            ? {}
            : { status: discovery.status },
        })
      }
    }
  }
  const budgets = Object.fromEntries(effective.map(run => [
    run.id,
    profileBudgets(run, target => target.window, settings),
  ]))
  const messages = new Set<string>()
  const issues: ConfigIssue[] = refusedIssues(runs, reads)
  effective.forEach((run, index) => {
    const room = roomIssues(run.id, budgets[run.id], run, run.maxFindings)
    if (room.length === 0) return
    for (const issue of loadedIssues(runs[index], run, shortRooms(budgets[run.id]))) {
      const key = `${issue.path}\n${issue.message}`
      if (messages.has(key)) continue
      messages.add(key)
      issues.push(issue)
    }
    issues.push(...room)
  })
  return Object.freeze({
    runs: effective,
    budgets: Object.freeze(budgets),
    adaptations,
    unread,
    issues,
  })
}
