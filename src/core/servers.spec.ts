import { describe, expect, it, vi } from 'vitest'
import { securityProfile } from '../profiles/security.ts'
import { fakeClock, settle } from '../testing/clock.ts'
import { profileBudgets } from './budgets.ts'
import type { BudgetSettings } from './budgets.ts'
import type { CompletionRequest, Discovery, Provider } from './ports.ts'
import { thresholdsFor } from './profile.ts'
import { renderTemplate } from './prompts.ts'
import { loadedRuns, loadedTarget, OLLAMA_OPENAI_WORDS, READ_GRACE_MS, READ_TIMEOUT_MS, readServer, readServers } from './servers.ts'
import { targetOf } from './stages/context.ts'
import type { ProfileRun } from './stages/context.ts'
import { replyLimit, requestTokens } from './tokens.ts'

const settings: BudgetSettings = { partTokens: 32_768, maxReviewTokens: 2_000_000 }

/** A provider that states its window, and a room and a worst case as a size guard counts them at the window the request carries, when it carries one. */
function guarded(id: string, window: number, discover?: Provider['discover']): Provider {
  const reply = (request: CompletionRequest): number => replyLimit(request, undefined) ?? 16_000
  const at = (request: CompletionRequest): number => request.window ?? window
  return {
    id,
    model: 'local-model',
    window,
    room: request => at(request) - requestTokens(request) - 512 - reply(request),
    worstCase: request => requestTokens(request) + 512 + reply(request),
    complete: () => Promise.reject(new Error('never called')),
    ...discover === undefined
      ? {}
      : { discover },
  }
}

/** The security profile with its real instructions, research by `research` and every lens by `voter`. */
function runOf(research: Provider, voter: Provider = research): ProfileRun {
  const panel = String(securityProfile.lenses.length)
  return {
    id: securityProfile.id,
    research: {
      instructions: securityProfile.prompts.research,
      ...targetOf(research),
    },
    lenses: securityProfile.lenses.map(lens => ({
      id: lens.id,
      instructions: renderTemplate(securityProfile.prompts.vote, { 'lens.id': lens.id, 'lens.question': lens.question, 'panel.size': panel }),
      testCoverage: false,
      relatedCode: false,
      ...targetOf(voter),
    })),
    thresholds: thresholdsFor(securityProfile),
    failOn: 'high',
    gating: true,
    texts: {
      prompt: securityProfile.prompts.research,
      guidelines: [],
      doNotReport: [],
      rules: [],
      records: [],
    },
    rules: [],
    requireRule: false,
    maxFindings: 50,
    ownMaxFindings: false,
    changedLinesOnly: false,
    testCoverage: false,
  }
}

/** A promise settled from outside. */
function deferred<T>(): { readonly promise: Promise<T>, readonly resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function read(window?: number, slots?: number): Discovery {
  return {
    kind: 'read',
    ...window === undefined
      ? {}
      : { window },
    ...slots === undefined
      ? {}
      : { slots },
  }
}

describe('loadedTarget', () => {
  it('lowers a target to a smaller loaded window, and its room, worst case and requests carry it', () => {
    const room = vi.fn((_request: CompletionRequest) => 1500)
    const worstCase = vi.fn((_request: CompletionRequest) => 9000)
    const provider: Provider = {
      ...guarded('local', 32_768),
      room,
      worstCase,
    }
    const stated = targetOf(provider)
    const lowered = loadedTarget(stated, read(8192))
    expect(lowered).not.toBe(stated)
    expect(lowered.window).toBe(8192)
    expect(lowered.loaded).toBe(8192)
    expect(lowered.provider).toBe(provider)
    expect(lowered.ref).toBe(stated.ref)
    const request: CompletionRequest = {
      system: 's',
      messages: [
        { role: 'user', content: 'u' },
      ],
      output: { name: 'o', schema: {} },
    }
    expect(lowered.room?.(request)).toBe(1500)
    expect(room).toHaveBeenCalledWith({ ...request, window: 8192 })
    expect(lowered.worstCase?.(request)).toBe(9000)
    expect(worstCase).toHaveBeenCalledWith({ ...request, window: 8192 })
    // The stated target is not touched, and the provider is called as a method of itself.
    expect(stated.window).toBe(32_768)
    expect(stated).not.toHaveProperty('loaded')
    expect(room.mock.contexts.every(context => context === provider)).toBe(true)
  })

  it.each<[string, Discovery | undefined]>([
    [
      'equal',
      read(32_768),
    ],
    [
      'higher',
      read(65_536),
    ],
    [
      'with no window',
      read(),
    ],
    [
      'a failure',
      { kind: 'unread', failure: 'http', status: 404 },
    ],
    [
      'not loaded',
      { kind: 'unread', failure: 'not-loaded' },
    ],
    [
      'a refusal',
      { kind: 'refused', reason: 'ollama-openai' },
    ],
    ['absent', undefined],
  ])('keeps the stated window for a read that is %s', (_name, discovery) => {
    const stated = targetOf(guarded('local', 32_768))
    expect(loadedTarget(stated, discovery)).toBe(stated)
  })

  it('keeps a target that states no window, whatever the server loaded', () => {
    const stated = targetOf({
      id: 'local',
      model: 'local-model',
      complete: () => Promise.reject(new Error('never called')),
    })
    expect(loadedTarget(stated, read(4096))).toBe(stated)
  })
})

describe('loadedTarget slots', () => {
  it('takes the read\'s slots, or the lesser of the stated and the read\'s', () => {
    const provider = (slots?: number): Provider => ({
      ...guarded('local', 32_768),
      ...slots === undefined
        ? {}
        : { slots },
    })
    const stated = targetOf(provider())
    // No slots stated: the read's own number, with the window untouched.
    const taken = loadedTarget(stated, read(undefined, 40))
    expect(taken).not.toBe(stated)
    expect(taken.slots).toBe(40)
    expect(taken.window).toBe(32_768)
    expect(taken).not.toHaveProperty('loaded')
    // Slots stated: the lesser of the two, whichever states it.
    expect(loadedTarget(targetOf(provider(8)), read(undefined, 40)).slots).toBe(8)
    expect(loadedTarget(targetOf(provider(40)), read(undefined, 2)).slots).toBe(2)
    // A lower window and slots together move both.
    const both = loadedTarget(stated, read(8192, 4))
    expect(both.window).toBe(8192)
    expect(both.loaded).toBe(8192)
    expect(both.slots).toBe(4)
    // A read with no slots, a read that failed, and equal slots change nothing.
    const eight = targetOf(provider(8))
    expect(loadedTarget(eight, read(32_768))).toBe(eight)
    expect(loadedTarget(eight, read(undefined, 8))).toBe(eight)
    expect(loadedTarget(eight, { kind: 'unread', failure: 'timeout' })).toBe(eight)
    // A target that states no window still takes the read's slots.
    const bare = targetOf({
      id: 'local',
      model: 'local-model',
      complete: () => Promise.reject(new Error('never called')),
    })
    expect(loadedTarget(bare, read(4096, 3)).slots).toBe(3)
  })
})

describe('readServer and readServers', () => {
  it('reads each provider object once though research and two lenses use it, and all at once', async () => {
    const first = deferred<Discovery>()
    const second = deferred<Discovery>()
    const shared = vi.fn(async (_signal: AbortSignal) => first.promise)
    const own = vi.fn(async (_signal: AbortSignal) => second.promise)
    const research = guarded('local', 32_768, shared)
    const voter = guarded('api', 32_768, own)
    const run: ProfileRun = {
      ...runOf(research, research),
      lenses: runOf(research, voter).lenses.map((lens, index) => index === 0
        ? {
            ...lens,
            ...targetOf(research),
          }
        : lens),
    }
    const clock = fakeClock()
    const pending = readServers([run, run], { stop: new AbortController().signal, clock })
    await new Promise<void>(resolve => setImmediate(resolve))
    // Both servers are being read before either answered, once each.
    expect(shared).toHaveBeenCalledTimes(1)
    expect(own).toHaveBeenCalledTimes(1)
    first.resolve(read(8192))
    second.resolve(read(4096))
    const reads = await pending
    expect([...reads]).toEqual([
      [
        research,
        read(8192),
      ],
      [
        voter,
        read(4096),
      ],
    ])
    expect(clock.pending()).toBe(0)
  })

  it('reads no provider that states no discover', async () => {
    const reads = await readServers([
      runOf(guarded('local', 32_768)),
    ], {
      stop: new AbortController().signal,
      clock: fakeClock(),
    })
    expect(reads.size).toBe(0)
  })

  it('ends every read at 10 s on the clock, as timeout, whatever the provider does with its signal', async () => {
    const signals: AbortSignal[] = []
    const silent = (): Provider['discover'] => async (signal) => {
      signals.push(signal)
      return new Promise<Discovery>(() => {})
    }
    const research = guarded('local', 32_768, silent())
    const voter = guarded('api', 32_768, silent())
    const clock = fakeClock()
    const reads = await settle(clock, readServers([
      runOf(research, voter),
    ], { stop: new AbortController().signal, clock }))
    expect(clock.armed).toEqual([
      READ_TIMEOUT_MS - READ_GRACE_MS,
      READ_TIMEOUT_MS,
      READ_TIMEOUT_MS - READ_GRACE_MS,
      READ_TIMEOUT_MS,
    ])
    expect(READ_TIMEOUT_MS).toBe(10_000)
    expect(READ_GRACE_MS).toBe(1000)
    expect([
      ...reads.values(),
    ]).toEqual([
      { kind: 'unread', failure: 'timeout' },
      { kind: 'unread', failure: 'timeout' },
    ])
    // The bound aborts the signal each provider was handed, which a provider that listens to it ends on.
    expect(signals.map(signal => signal.aborted)).toEqual([true, true])
    expect(clock.pending()).toBe(0)
  })

  it('hears a provider that answers from the abort of its signal, within the grace', async () => {
    const onAbort = (answer: () => Promise<Discovery>): Provider['discover'] => async signal => new Promise<Discovery>((resolve, reject) => {
      signal.addEventListener('abort', () => answer().then(resolve, reject), { once: true })
    })
    const run = async (discover: Provider['discover']): Promise<{ readonly discovery: Discovery, readonly clock: ReturnType<typeof fakeClock> }> => {
      const clock = fakeClock()
      const discovery = await settle(clock, readServer(targetOf(guarded('local', 32_768, discover)), { stop: new AbortController().signal, clock }))
      return { discovery, clock }
    }
    // A read that names no gap answers `read` on the abort and stays silent, at the abort and not at the bound.
    const silent = await run(onAbort(async () => ({ kind: 'read' })))
    expect(silent.discovery).toEqual({ kind: 'read' })
    expect(silent.clock.now()).toBe(READ_TIMEOUT_MS - READ_GRACE_MS)
    expect(silent.clock.pending()).toBe(0)
    // A window read answers `timeout` on the abort; a provider that rejects on it is a timeout too, not unreadable.
    expect((await run(onAbort(async () => ({ kind: 'unread', failure: 'timeout' })))).discovery).toEqual({ kind: 'unread', failure: 'timeout' })
    expect((await run(onAbort(async () => Promise.reject(new Error('aborted'))))).discovery).toEqual({ kind: 'unread', failure: 'timeout' })
    // The answer is read as any answer is: one that is no discovery is unreadable.
    expect((await run(onAbort(async () => 'a server\'s words' as unknown as Discovery))).discovery).toEqual({ kind: 'unread', failure: 'unreadable' })
  })

  it('ends at the bound as a timeout when the provider answers only after the grace', async () => {
    const late = deferred<Discovery>()
    const clock = fakeClock()
    const pending = readServer(targetOf(guarded('local', 32_768, async () => late.promise)), { stop: new AbortController().signal, clock })
    await new Promise<void>(resolve => setImmediate(resolve))
    // The abort fires, and the provider has not answered: the read waits out the grace.
    expect(clock.fireNext()).toBe(true)
    expect(clock.now()).toBe(READ_TIMEOUT_MS - READ_GRACE_MS)
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(clock.pending()).toBe(1)
    expect(clock.fireNext()).toBe(true)
    expect(clock.now()).toBe(READ_TIMEOUT_MS)
    late.resolve({ kind: 'read', window: 8192 })
    expect(await pending).toEqual({ kind: 'unread', failure: 'timeout' })
    expect(clock.pending()).toBe(0)
  })

  it('still rejects with the review\'s stop when it comes within the grace', async () => {
    const stop = new AbortController()
    const clock = fakeClock()
    const pending = readServer(targetOf(guarded('local', 32_768, async signal => new Promise<Discovery>((resolve) => {
      signal.addEventListener('abort', () => resolve({ kind: 'read' }), { once: true })
    }))), { stop: stop.signal, clock })
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(clock.fireNext()).toBe(true)
    const reason = new Error('the review stopped')
    stop.abort(reason)
    await expect(pending).rejects.toBe(reason)
    expect(clock.pending()).toBe(0)
  })

  it('reads the discover the targets captured, not the one a provider holds when the read starts', async () => {
    const captured = vi.fn(async () => read(8192))
    const later = vi.fn(async () => read(4096))
    const provider = guarded('local', 32_768, captured)
    const run = runOf(provider)
    Object.defineProperty(provider, 'discover', { value: later })
    const reads = await readServers([run], {
      stop: new AbortController().signal,
      clock: fakeClock(),
    })
    expect([...reads]).toEqual([
      [
        provider,
        read(8192),
      ],
    ])
    expect(captured).toHaveBeenCalledTimes(1)
    expect(later).not.toHaveBeenCalled()
  })

  it('rejects with the stop when the answer arrives as the stop fires', async () => {
    const stop = new AbortController()
    const answer = deferred<Discovery>()
    const clock = fakeClock()
    const pending = readServer(targetOf(guarded('local', 32_768, () => answer.promise)), { stop: stop.signal, clock })
    await new Promise<void>(resolve => setImmediate(resolve))
    const reason = new Error('the review stopped')
    // The answer settles the read first, and the stop fires before the read's caller hears it: the answer is not trusted.
    answer.resolve(read(8192))
    queueMicrotask(() => stop.abort(reason))
    await expect(pending).rejects.toBe(reason)
    expect(clock.pending()).toBe(0)
  })

  it('reads a rejection, a throw and an answer that is no discovery as unreadable', async () => {
    const unreadable = { kind: 'unread', failure: 'unreadable' }
    const clock = fakeClock()
    const read = async (discover: Provider['discover']): Promise<Discovery> => readServer(targetOf(guarded('local', 32_768, discover)), { stop: new AbortController().signal, clock })
    expect(await read(async () => Promise.reject(new Error('boom')))).toEqual(unreadable)
    expect(await read(() => {
      throw new Error('boom')
    })).toEqual(unreadable)
    expect(await read((async () => 'a server\'s words') as unknown as Provider['discover'])).toEqual(unreadable)
    expect(await read((async () => ({ kind: 'read', window: '8192' })) as unknown as Provider['discover'])).toEqual(unreadable)
    expect(await read((async () => ({ kind: 'unread', failure: 'a server\'s words' })) as unknown as Provider['discover'])).toEqual(unreadable)
    expect(clock.pending()).toBe(0)
  })

  it('never turns the review\'s own stop into a gap: a read the stop cut is left out, and a stop that is already set reads nothing', async () => {
    const stop = new AbortController()
    const discover = vi.fn(async (signal: AbortSignal) => new Promise<Discovery>((resolve) => {
      // A provider that reports its own abort as a timeout, as the adapters do.
      signal.addEventListener('abort', () => resolve({ kind: 'unread', failure: 'timeout' }), { once: true })
    }))
    const clock = fakeClock()
    const run = runOf(guarded('local', 32_768, discover))
    const pending = readServers([run], { stop: stop.signal, clock })
    await new Promise<void>(resolve => setImmediate(resolve))
    const reason = new Error('the review stopped')
    stop.abort(reason)
    expect((await pending).size).toBe(0)
    expect(clock.pending()).toBe(0)
    await expect(readServer(targetOf(guarded('local', 32_768, discover)), { stop: stop.signal, clock })).rejects.toBe(reason)
    expect(discover).toHaveBeenCalledTimes(1)
  })

  it('keeps a read that ended before the stop', async () => {
    const stop = new AbortController()
    const quick = guarded('local', 32_768, async () => read(8192))
    const hung = guarded('api', 32_768, async () => new Promise<Discovery>(() => {}))
    const pending = readServers([
      runOf(quick, hung),
    ], {
      stop: stop.signal,
      clock: fakeClock(),
    })
    await new Promise<void>(resolve => setImmediate(resolve))
    stop.abort(new Error('the review stopped'))
    expect([
      ...await pending,
    ]).toEqual([
      [
        quick,
        read(8192),
      ],
    ])
  })
})

describe('loadedRuns', () => {
  it('computes every profile\'s budgets again at the effective windows', () => {
    const run = runOf(guarded('local', 32_768))
    const loaded = loadedRuns([run], new Map([
      [
        run.research.provider,
        read(8192),
      ],
    ]), settings)
    const expected = profileBudgets(runOf(guarded('local', 8192)), target => target.window, settings)
    expect(loaded.budgets[run.id].research.replyTokens).toBe(2048)
    expect(loaded.budgets[run.id]).toEqual(expected)
    expect(loaded.budgets[run.id].research.rooms).toEqual(expected.research.rooms)
    expect(loaded.issues).toEqual([])
    // Every target of the provider, research and lens, holds the lower window and sends it.
    expect([loaded.runs[0].research, ...loaded.runs[0].lenses].map(target => [target.window, target.loaded])).toEqual(Array.from({ length: 4 }, () => [8192, 8192]))
  })

  it('lowers the targets of the providers that were read lower and keeps every other', () => {
    const lowered = guarded('local', 32_768)
    const kept = guarded('api', 32_768)
    const run = runOf(lowered, kept)
    const other = runOf(kept)
    const reads = new Map<Provider, Discovery>([
      [
        lowered,
        read(8192),
      ],
      [
        kept,
        read(65_536),
      ],
    ])
    const loaded = loadedRuns([run, other], reads, settings)
    expect(loaded.runs[0].research.loaded).toBe(8192)
    expect(loaded.runs[0].lenses.map(lens => lens.window)).toEqual([32_768, 32_768, 32_768])
    expect(loaded.runs[1]).toBe(other)
    expect(loaded.budgets[other.id]).toEqual(profileBudgets(other, target => target.window, settings))
    expect(loaded.runs[0].research.provider).toBe(lowered)
  })

  it('records one adaptation for each provider object that was lowered, and one line for each read that failed', () => {
    const lowered = guarded('local', 32_768)
    const missing = guarded('research', 32_768)
    const unloaded = guarded('api', 16_384)
    const refused = guarded('other', 32_768)
    const run: ProfileRun = {
      ...runOf(lowered, missing),
      lenses: runOf(lowered, missing).lenses.map((lens, index) => index === 0
        ? lens
        : {
            ...lens,
            ...targetOf(index === 1
              ? unloaded
              : refused),
          }),
    }
    const loaded = loadedRuns([run], new Map<Provider, Discovery>([
      [
        lowered,
        read(8192),
      ],
      [
        missing,
        { kind: 'unread', failure: 'http', status: 404 },
      ],
      [
        unloaded,
        { kind: 'unread', failure: 'not-loaded' },
      ],
      [
        refused,
        { kind: 'refused', reason: 'ollama-openai' },
      ],
    ]), settings)
    expect(loaded.adaptations).toEqual([
      {
        provider: 'local',
        setting: 'window',
        from: '32768',
        to: '8192',
        cause: 'loaded-window',
      },
    ])
    expect(loaded.unread).toEqual([
      {
        provider: { id: 'research', model: 'local-model' },
        window: 32_768,
        failure: 'http',
        status: 404,
      },
      {
        provider: { id: 'api', model: 'local-model' },
        window: 16_384,
        failure: 'not-loaded',
      },
    ])
  })

  it('marks the window adaptation of a trained read as trained, and no other', () => {
    const trained = guarded('local', 32_768)
    const loaded = guarded('research', 32_768)
    const roomy = guarded('api', 4096)
    const run: ProfileRun = {
      ...runOf(trained, loaded),
      lenses: runOf(trained, loaded).lenses.map((lens, index) => index === 0
        ? lens
        : {
            ...lens,
            ...targetOf(roomy),
          }),
    }
    const loadedRun = loadedRuns([run], new Map<Provider, Discovery>([
      [
        trained,
        { kind: 'read', window: 8192, trained: true },
      ],
      [
        loaded,
        read(8192),
      ],
      [
        roomy,
        { kind: 'read', window: 8192, trained: true },
      ],
    ]), settings)
    expect(loadedRun.adaptations).toStrictEqual([
      {
        provider: 'local',
        setting: 'window',
        from: '32768',
        to: '8192',
        cause: 'loaded-window',
        trained: true,
      },
      {
        provider: 'research',
        setting: 'window',
        from: '32768',
        to: '8192',
        cause: 'loaded-window',
      },
    ])
  })

  it('says nothing of a read that failed for a provider that states no window', () => {
    const bare: Provider = {
      id: 'bare',
      model: 'local-model',
      complete: () => Promise.reject(new Error('never called')),
    }
    const run = runOf(bare)
    const loaded = loadedRuns([run], new Map<Provider, Discovery>([
      [
        bare,
        { kind: 'unread', failure: 'timeout' },
      ],
    ]), settings)
    expect(loaded.unread).toEqual([])
    expect(loaded.adaptations).toEqual([])
    expect(loaded.runs[0]).toBe(run)
  })

  it('refuses a profile a lower window leaves no room, naming the loaded window first', () => {
    const run = runOf(guarded('local', 32_768), guarded('api', 32_768))
    const loaded = loadedRuns([run], new Map<Provider, Discovery>([
      [
        run.research.provider,
        read(2048),
      ],
    ]), settings)
    expect(loaded.issues.map(issue => `${issue.path}: ${issue.message}`)).toEqual([
      'providers.local: the server loaded a window of 2048 tokens, less than contextTokens 32768: load the model with a larger window; one of 32768 tokens, as contextTokens states, is enough',
      'profiles.security: the research request on local leaves no tokens for the diff, its other tokens 767 over the window, where a hunk may need 1024: the server\'s loaded window 2048 counts 1791 for the instructions, 512 for the chat template and 512 for the reply: lower maxTokens, or load the model with a larger window',
    ])
  })

  it('reads a server that reports slots and no window: its slots are the target\'s, and nothing else changes', () => {
    const slotted = guarded('local', 32_768)
    const run = runOf(slotted)
    const loaded = loadedRuns([run], new Map<Provider, Discovery>([
      [
        slotted,
        read(undefined, 3),
      ],
    ]), settings)
    const targets = [loaded.runs[0].research, ...loaded.runs[0].lenses]
    expect(targets.map(target => [target.slots, target.window, target.loaded])).toEqual(Array.from({ length: 4 }, () => [3, 32_768, undefined]))
    expect(loaded.budgets[run.id]).toEqual(profileBudgets(run, target => target.window, settings))
    expect(loaded.adaptations).toEqual([])
    expect(loaded.unread).toEqual([])
    expect(loaded.issues).toEqual([])
  })

  it('names only the lowered provider whose room fails', () => {
    const providersOf = (loaded: ReturnType<typeof loadedRuns>): string[] => loaded.issues.map(issue => issue.path).filter(path => path.startsWith('providers.'))
    // Research is lowered with room to spare and the lenses' provider is lowered short: the lenses' provider alone is named.
    const research = guarded('research', 32_768)
    const api = guarded('api', 32_768)
    const lensShort = loadedRuns([
      runOf(research, api),
    ], new Map<Provider, Discovery>([
      [
        research,
        read(16_384),
      ],
      [
        api,
        read(2048),
      ],
    ]), settings)
    expect(providersOf(lensShort)).toEqual(['providers.api'])
    expect(lensShort.issues.find(issue => issue.path === 'providers.api')?.message).toBe('the server loaded a window of 2048 tokens, less than contextTokens 32768: load the model with a larger window; one of 32768 tokens, as contextTokens states, is enough')
    expect(lensShort.issues.some(issue => issue.path === 'profiles.security' && issue.message.startsWith('the vote request on api '))).toBe(true)
    // The other way round: research is short and the lenses' provider keeps its room.
    const local = guarded('local', 32_768)
    const voter = guarded('api', 32_768)
    const researchShort = loadedRuns([
      runOf(local, voter),
    ], new Map<Provider, Discovery>([
      [
        local,
        read(2048),
      ],
      [
        voter,
        read(16_384),
      ],
    ]), settings)
    expect(providersOf(researchShort)).toEqual(['providers.local'])
    expect(researchShort.issues.some(issue => issue.path === 'profiles.security' && issue.message.startsWith('the research request on local '))).toBe(true)
  })

  it('says the stated window is enough, never at least it', () => {
    const local = guarded('local', 32_768)
    const run = runOf(local, guarded('api', 32_768))
    const loaded = loadedRuns([run], new Map<Provider, Discovery>([
      [
        local,
        read(2048),
      ],
    ]), settings)
    const [issue] = loaded.issues
    expect(`${issue.path}: ${issue.message}`).toBe('providers.local: the server loaded a window of 2048 tokens, less than contextTokens 32768: load the model with a larger window; one of 32768 tokens, as contextTokens states, is enough')
    expect(loaded.issues.map(({ message }) => message).join('\n')).not.toContain('at least')
  })

  it('words a trained read as the model\'s trained context, in the refusal and in the room\'s own', () => {
    // A reply of 5500 and the fixed text leave 8192 - 1791 - 512 - 5500 = 389 tokens, short and not negative.
    const local: Provider = {
      ...guarded('local', 32_768),
      maxTokens: 5500,
    }
    const run = runOf(local, guarded('api', 32_768))
    const trained = loadedRuns([run], new Map<Provider, Discovery>([
      [
        local,
        { kind: 'read', window: 8192, trained: true },
      ],
    ]), settings)
    expect(trained.issues.map(issue => `${issue.path}: ${issue.message}`)).toEqual([
      'providers.local: the model\'s trained context is 8192 tokens, less than contextTokens 32768: use a model trained on a larger context; one of 32768 tokens, as contextTokens states, is enough',
      'profiles.security: the research request on local leaves 389 tokens for the diff, less than the 1024 a hunk may need: the model\'s trained context 8192 counts 1791 for the instructions, 512 for the chat template and 5500 for the reply: lower maxTokens, or use a model trained on a larger context',
    ])
    // The same window from a server that loaded it keeps the words of a loaded window.
    const loaded = loadedRuns([run], new Map<Provider, Discovery>([
      [
        local,
        read(8192),
      ],
    ]), settings)
    expect(loaded.issues.map(issue => `${issue.path}: ${issue.message}`)).toEqual([
      'providers.local: the server loaded a window of 8192 tokens, less than contextTokens 32768: load the model with a larger window; one of 32768 tokens, as contextTokens states, is enough',
      'profiles.security: the research request on local leaves 389 tokens for the diff, less than the 1024 a hunk may need: the server\'s loaded window 8192 counts 1791 for the instructions, 512 for the chat template and 5500 for the reply: lower maxTokens, or load the model with a larger window',
    ])
  })

  it('refuses a provider whose server is Ollama behind its OpenAI-compatible API, before any room issue', () => {
    const behind = guarded('local', 32_768)
    const other = guarded('api', 32_768)
    const run = runOf(other, behind)
    const loaded = loadedRuns([run], new Map<Provider, Discovery>([
      [
        behind,
        { kind: 'refused', reason: 'ollama-openai' },
      ],
      [
        other,
        read(2048),
      ],
    ]), settings)
    const messages = loaded.issues.map(issue => `${issue.path}: ${issue.message}`)
    // One issue for the provider though its object serves every lens, then the loaded window of the other.
    expect(messages[0]).toBe(`providers.local: ${OLLAMA_OPENAI_WORDS}`)
    expect(messages.filter(message => message.includes(OLLAMA_OPENAI_WORDS))).toHaveLength(1)
    expect(messages[1]).toContain('providers.api: the server loaded a window of 2048 tokens')
    expect(OLLAMA_OPENAI_WORDS).toBe('answers as an Ollama server on its OpenAI-compatible API, which cuts a prompt past its context in silence and takes no num_ctx: use preset: ollama, its native API, or set loadedWindow: off once OLLAMA_CONTEXT_LENGTH is at least contextTokens')
    expect(loaded.unread).toEqual([])
  })

  it('refuses a provider alone with its one issue, and refuses nothing for a read that found no Ollama', () => {
    const behind = guarded('local', 32_768)
    const run = runOf(behind)
    expect(loadedRuns([run], new Map<Provider, Discovery>([
      [
        behind,
        { kind: 'refused', reason: 'ollama-openai' },
      ],
    ]), settings).issues).toEqual([
      { path: 'providers.local', message: OLLAMA_OPENAI_WORDS },
    ])
    expect(loadedRuns([run], new Map<Provider, Discovery>([
      [
        behind,
        { kind: 'read' },
      ],
    ]), settings).issues).toEqual([])
  })

  it('refuses nothing at the stated windows, and nothing a read that lowered no window', () => {
    const run = runOf(guarded('local', 32_768))
    expect(loadedRuns([run], new Map(), settings).issues).toEqual([])
    expect(loadedRuns([run], new Map([
      [
        run.research.provider,
        read(32_768),
      ],
    ]), settings).issues).toEqual([])
  })
})
