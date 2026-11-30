import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { openClones } from '../cli/clones.ts'
import { blockText } from '../core/related.ts'
import { relatedCodeOf } from '../core/stages/related.ts'
import { tokenBound } from '../core/tokens.ts'
import type { Estimate, RelatedCodeReader } from '../core/types.ts'
import { fakeProvider, resolvedConfig } from '../testing/bench.ts'
import { buildOrigin } from '../testing/clones.ts'
import type { Origin } from '../testing/clones.ts'
import { LIB } from '../testing/panel.ts'
import { givenOf } from './panel.ts'
import type { CaseChange, PanelCase } from './panel.ts'
import { dryRunRetrieval, retrievalOf, retrievalTotals } from './retrieval.ts'
import type { RetrievalConfiguration } from './retrieval.ts'
import type { Location } from './suite.ts'

const PROJECT = 'https://github.com/example/project'
/** The file the cases cite, which the change leaves defining `read` and calling `clean`; `src/lib.js` defines `clean` at lines 1 to 3. */
const APP = 'src/app.js'

/** A false case of the origin's paths at its child commit, whose finding stands on the row that calls `clean`, refuted by `refutedBy`, `LIB` by default. */
function falseCase(id: string, origin: Origin, more: Partial<PanelCase> = {}): PanelCase {
  return {
    id,
    repo: PROJECT,
    commit: origin.commits.child,
    change: {
      paths: [APP],
    },
    finding: {
      profile: 'security',
      file: APP,
      line: 4,
      category: 'CWE-22',
      claim: 'The name is joined to the directory with no check.',
    },
    label: false,
    labelSource: 'hand',
    refutedBy: [LIB],
    ...more,
  }
}

/** The case as `retrievalOf` reads it, which needs a label, a refutation and nothing a repository holds. */
function bare(refutedBy?: readonly Location[]): PanelCase {
  return {
    id: 'f1',
    repo: PROJECT,
    commit: '2'.repeat(40),
    change: {
      paths: [APP],
    },
    finding: {
      profile: 'security',
      file: APP,
      line: 4,
      category: 'CWE-22',
      claim: 'c',
    },
    label: false,
    labelSource: 'hand',
    ...refutedBy === undefined
      ? {}
      : { refutedBy },
  }
}

describe('retrievalOf', () => {
  it('reaches a refutation an excerpt shown to a lens that asks overlaps', () => {
    expect(retrievalOf(bare([LIB]), [
      { file: 'src/lib.js', start: 1, end: 3 },
    ], () => false)).toEqual({
      status: 'reached',
      reached: [LIB],
      outside: [LIB],
    })
    // One line of the refutation is enough, from either side, and a file that is another is not.
    for (const shown of [
      { file: 'src/lib.js', start: 3, end: 9 },
      { file: 'src/lib.js', start: 1, end: 1 },
      { file: 'src/lib.js', start: 2, end: 2 },
    ]) expect(retrievalOf(bare([LIB]), [shown], () => false).status).toBe('reached')
    expect(retrievalOf(bare([LIB]), [
      { file: 'src/lib.js', start: 5, end: 9 },
    ], () => false)).toEqual({
      status: 'not-reached',
      reached: [],
      outside: [LIB],
    })
    expect(retrievalOf(bare([LIB]), [
      { file: 'src/other.js', start: 1, end: 3 },
    ], () => false).status).toBe('not-reached')
    expect(retrievalOf(bare([LIB]), [], () => false).status).toBe('not-reached')
  })

  it('counts a case with no refutation, and one refuted in the change, apart', () => {
    const shown = [
      { file: 'src/lib.js', start: 1, end: 3 },
    ]
    expect(retrievalOf(bare(), shown, () => false)).toEqual({ status: 'no-code', reached: [], outside: [] })
    const inApp = { file: APP, start: 4, end: 4 }
    expect(retrievalOf(bare([inApp]), shown, file => file === APP)).toEqual({
      status: 'in-change',
      reached: [],
      outside: [],
    })
  })

  it('counts only the locations outside the change when the refutation has some in it, and some out', () => {
    const inApp = { file: APP, start: 4, end: 4 }
    const retrieval = retrievalOf(bare([inApp, LIB]), [
      { file: 'src/lib.js', start: 1, end: 3 },
      { file: APP, start: 1, end: 9 },
    ], file => file === APP)
    expect(retrieval).toEqual({
      status: 'reached',
      reached: [LIB],
      outside: [LIB],
    })
    expect(retrievalOf(bare([inApp, LIB]), [
      { file: APP, start: 1, end: 9 },
    ], file => file === APP).status).toBe('not-reached')
  })
})

describe('retrievalTotals', () => {
  it('adds the cases that can be reached and their locations, and counts the others apart', () => {
    const more = { file: 'src/more.js', start: 2, end: 4 }
    expect(retrievalTotals([
      {
        status: 'reached',
        reached: [LIB],
        outside: [LIB, more],
      },
      {
        status: 'not-reached',
        reached: [],
        outside: [more],
      },
      { status: 'no-code', reached: [], outside: [] },
      { status: 'in-change', reached: [], outside: [] },
      { status: 'in-change', reached: [], outside: [] },
    ])).toEqual({
      eligible: 2,
      reached: 1,
      locations: 3,
      reachedLocations: 1,
      noCode: 1,
      inChange: 2,
    })
    expect(retrievalTotals([])).toEqual({
      eligible: 0,
      reached: 0,
      locations: 0,
      reachedLocations: 0,
      noCode: 0,
      inChange: 0,
    })
  })
})

describe('dryRunRetrieval', () => {
  let origin: Origin
  let root = ''
  let reached: CaseChange

  /** The estimate of a quorum whose profiles give their lenses that ask these budgets: `undefined` for a profile with none. */
  function quorumWith(budgets: Readonly<Record<string, Readonly<Record<string, number>> | undefined>>): RetrievalConfiguration['quorum'] {
    return {
      estimate: vi.fn(() => ({
        profiles: Object.fromEntries(Object.entries(budgets).map(([id, relatedCode]) => [
          id,
          relatedCode === undefined
            ? {}
            : { relatedCode },
        ])),
      }) as unknown as Estimate),
    }
  }

  const configuration = (budgets: Readonly<Record<string, Readonly<Record<string, number>> | undefined>>, config: Parameters<typeof resolvedConfig>[0] = {
    providers: {
      fake: fakeProvider(),
    },
  }): RetrievalConfiguration => ({
    config: resolvedConfig(config),
    quorum: quorumWith(budgets),
  })

  const withReader = (change: CaseChange, reader: RelatedCodeReader): CaseChange => ({ ...change, related: reader })

  beforeAll(async () => {
    origin = buildOrigin()
    root = realpathSync(mkdtempSync(join(tmpdir(), 'quorum-retrieval-')))
    origin.cloneInto(join(root, 'clones'), 'project')
    const read = openClones(join(root, 'clones'), { env: origin.env, platform: process.platform })
    reached = await read(falseCase('f1', origin))
  })

  afterAll(() => {
    rmSync(origin.root, { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  })

  it('shows the dry run up to the largest budget the estimate gives a lens that asks', async () => {
    const suiteCase = falseCase('f1', origin)
    const { related } = reached
    if (related === undefined) throw new Error('the origin opens a reader')
    const picked = await relatedCodeOf({
      diff: reached.diff,
      source: reached.source,
      leftOut: reached.leftOut,
      finding: suiteCase.finding,
    }, { reader: related })
    expect(picked.excerpts.map(excerpt => `${excerpt.kind} ${excerpt.name} ${excerpt.file}:${excerpt.start}-${excerpt.end}`)).toEqual(['definition clean src/lib.js:1-3'])
    const fits = tokenBound(blockText(picked.excerpts, 1))

    // The lens with the larger budget holds the excerpt, whichever other lens asks for less.
    const [[holds]] = await dryRunRetrieval([suiteCase], new Map([
      ['f1', reached],
    ]), [
      configuration({
        security: { reachability: fits - 1, defenses: fits },
      }),
    ])
    expect(holds).toMatchObject({
      id: 'f1',
      status: 'reached',
      reached: [LIB],
      outside: [LIB],
      shown: [LIB],
    })
    expect(holds.code).toEqual({
      excerpts: [
        expect.objectContaining({
          file: 'src/lib.js',
          start: 1,
          end: 3,
          kind: 'definition',
          name: 'clean',
        }),
      ],
      dropped: expect.objectContaining({ overRoom: 0 }),
    })

    // No lens holds it: nothing is shown, the excerpt is counted past a vote's room, and the case is not reached.
    const [[short]] = await dryRunRetrieval([suiteCase], new Map([
      ['f1', reached],
    ]), [
      configuration({
        security: { reachability: fits - 1, defenses: 0 },
      }),
    ])
    expect(short).toMatchObject({
      id: 'f1',
      status: 'not-reached',
      reached: [],
      shown: [],
    })
    expect(short.code).toEqual({
      excerpts: [],
      dropped: expect.objectContaining({ overRoom: 1 }),
    })
  })

  it('works each configuration out under its own exclude, send and estimate, in order', async () => {
    const suiteCase = falseCase('f1', origin)
    const first = configuration({
      security: { defenses: 8192 },
    })
    const second = configuration({
      security: { defenses: 8192 },
    }, {
      providers: {
        fake: fakeProvider(),
      },
      exclude: ['src/lib.js'],
      send: ['.env'],
    })
    const [open, excluded] = await dryRunRetrieval([suiteCase], new Map([
      ['f1', reached],
    ]), [first, second])
    expect(open.map(({ id, status }) => [id, status])).toEqual([
      ['f1', 'reached'],
    ])
    // The excluded definition is no excerpt, so nothing reaches the refutation, and the finding is given none.
    expect(excluded.map(({ id, status, shown }) => [id, status, shown])).toEqual([
      ['f1', 'not-reached', []],
    ])
    expect(excluded[0].code).toEqual({
      excerpts: [],
      dropped: expect.objectContaining({ overRoom: 0 }),
    })
    // The estimate is the judgment's, of the case's finding and the configuration's send, counting related code.
    expect(second.quorum.estimate).toHaveBeenCalledWith({
      diff: reached.diff,
      send: ['.env'],
      findings: [
        givenOf(suiteCase.finding),
      ],
      relatedCode: true,
    })
    expect(first.quorum.estimate).toHaveBeenCalledTimes(1)
  })

  it('counts a case that names no refuting code, and one refuted in the change, without working its related code out', async () => {
    const { related } = reached
    if (related === undefined) throw new Error('the origin opens a reader')
    const lookup = vi.fn(related.lookup)
    const watched = withReader(reached, { ...related, lookup })
    const none = falseCase('f2', origin, { refutedBy: undefined })
    const inChange = falseCase('f3', origin, {
      refutedBy: [
        { file: APP, start: 4, end: 5 },
      ],
    })
    const [entries] = await dryRunRetrieval([none, inChange], new Map([
      ['f2', watched],
      ['f3', watched],
    ]), [
      configuration({
        security: { defenses: 8192 },
      }),
    ])
    expect(entries.map(({ id, status, shown }) => [id, status, shown])).toEqual([
      ['f2', 'no-code', []],
      ['f3', 'in-change', []],
    ])
    expect(entries.map(entry => entry.code)).toEqual([undefined, undefined])
    expect(lookup).not.toHaveBeenCalled()
    expect(retrievalTotals(entries)).toMatchObject({ eligible: 0, noCode: 1, inChange: 1 })
  })

  it('gives no entry for a true case, a case whose change was not read, one with no reader, or a profile with no lens that asks', async () => {
    const lens = configuration({
      security: { defenses: 8192 },
      'code-review': undefined,
    })
    const cases = [
      falseCase('t1', origin, { label: true, labelSource: 'advisory', refutedBy: undefined }),
      falseCase('unread', origin),
      falseCase('bare', origin),
      falseCase('quiet', origin, {
        finding: {
          ...falseCase('f1', origin).finding,
          profile: 'code-review',
        },
      }),
      falseCase('f1', origin),
    ]
    const { related: _related, ...unreadable } = reached
    const [entries] = await dryRunRetrieval(cases, new Map([
      ['t1', reached],
      ['bare', unreadable],
      ['quiet', reached],
      ['f1', reached],
    ]), [lens])
    expect(entries.map(({ id }) => id)).toEqual(['f1'])
    expect(await dryRunRetrieval(cases, new Map(), [lens])).toEqual([[]])
  })

  it('stops at the signal it is given', async () => {
    const stop = new AbortController()
    stop.abort(new Error('stopped by the person'))
    await expect(dryRunRetrieval([
      falseCase('f1', origin),
    ], new Map([
      ['f1', reached],
    ]), [
      configuration({
        security: { defenses: 8192 },
      }),
    ], stop.signal)).rejects.toThrow('stopped by the person')
  })
})
