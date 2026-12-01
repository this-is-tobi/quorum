import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseYaml } from '../config/load.ts'
import { ConfigError } from '../core/errors.ts'
import type { ProfileBudgets } from '../core/budgets.ts'
import type { Estimate, Quorum, ReviewSource } from '../core/types.ts'
import { GitError } from '../git/run.ts'
import { PANEL_SUITE, PATCHES, SUITE, writePanelSuite, writeSuite } from '../testing/bench.ts'
import { ARM_WORDS, ARMS, CaseMissingError, checkPanelCases, cloneDirectory, clonePlace, fetchesOf, givenOf, loadBenchSuite, panelSuiteSchema } from './panel.ts'
import type { CaseChange, CaseReader, MissingCase, PanelCase, PanelConfiguration, PanelSuite } from './panel.ts'
import { loadSuite } from './suite.ts'

let root = ''
let directory = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'quorum-panel-'))
  directory = join(root, 'demo')
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const sha256 = (data: string): string => createHash('sha256').update(data).digest('hex')
const FILE = 'demo/suite.yaml'
const REPOSITORY = 'https://github.com/example/project'
const PROJECT_PLACE = { host: 'github.com', owner: 'example', name: 'project' }

type Panel = typeof PANEL_SUITE

const RANGE_SOURCE: ReviewSource = {
  kind: 'range',
  base: '1'.repeat(40),
  mergeBase: '1'.repeat(40),
  head: '2'.repeat(40),
  objectFormat: 'sha1',
}
const PATHS_SOURCE: ReviewSource = {
  kind: 'paths',
  commit: '3'.repeat(40),
  paths: ['a.js'],
  skips: false,
  objectFormat: 'sha1',
}

/** The suite with `fields` set on case `index`; a field set to `undefined` is left out of the YAML. */
function setCase(index: number, fields: Record<string, unknown>) {
  return (suite: Panel): object => ({
    ...suite,
    cases: suite.cases.map((entry, at) => at === index
      ? {
          ...entry,
          ...fields,
        }
      : entry),
  })
}

/** The suite with `fields` set on the finding of case `index`. */
function setFinding(index: number, fields: Record<string, unknown>) {
  return (suite: Panel): object => setCase(index, {
    finding: {
      ...suite.cases[index].finding,
      ...fields,
    },
  })(suite)
}

/** The issues `loadBenchSuite` refuses the suite on disk with, each written `path: message`. */
async function refused(): Promise<string[]> {
  try {
    await loadBenchSuite(directory, 'demo')
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError)
    return (error as ConfigError).issues.map(({ path, message }) => `${path}: ${message}`)
  }
  throw new Error('the suite was not refused')
}

async function loadedPanel(suite: object = PANEL_SUITE): Promise<PanelSuite> {
  writePanelSuite(directory, suite)
  const read = await loadBenchSuite(directory, 'demo')
  if (read.kind !== 'panel') throw new Error('the suite is not a panel suite')
  return read.suite
}

describe('the arms', () => {
  it('names off, off again and on, in the order a run takes them', () => {
    expect(ARMS).toEqual(['off', 'off-again', 'on'])
    expect(ARMS.map(arm => ARM_WORDS[arm])).toEqual(['off', 'off again', 'on'])
  })
})

describe('caseMissingError', () => {
  it('says what the clone lacks, and carries what a fetch brings', () => {
    const fetch = {
      repo: REPOSITORY,
      commit: '4'.repeat(40),
      depth: 2 as const,
    }
    const clone = new CaseMissingError('clone', fetch)
    const commit = new CaseMissingError('commit', fetch)
    expect(clone).toBeInstanceOf(Error)
    expect([
      clone.name,
      clone.message,
      clone.what,
      clone.fetch,
    ]).toEqual([
      'CaseMissingError',
      'the clone lacks its clone',
      'clone',
      fetch,
    ])
    expect([
      commit.name,
      commit.message,
      commit.what,
      commit.fetch,
    ]).toEqual([
      'CaseMissingError',
      'the clone lacks its commit',
      'commit',
      fetch,
    ])
  })
})

describe('loadBenchSuite', () => {
  it('reads a panel suite: its cases as written, kind panel and its two hashes, with no cases/ directory', async () => {
    writePanelSuite(directory)
    const read = await loadBenchSuite(directory, 'demo')
    expect(read.kind).toBe('panel')
    const { suite } = read as { readonly suite: PanelSuite }
    expect(suite).toMatchObject({ kind: 'panel', name: 'demo' })
    expect(suite.trials).toBeUndefined()
    expect(suite.cases).toEqual([
      {
        ...PANEL_SUITE.cases[0],
        change: {
          range: '1'.repeat(40),
        },
      },
      {
        ...PANEL_SUITE.cases[1],
        change: {
          paths: ['a.js'],
        },
      },
    ])
    expect(suite.reviewHash).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(suite.scoringHash).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(readdirSync(directory)).toEqual(['suite.yaml'])
  })

  it('reads a suite of kind patch, or of none, as the patch suite loadSuite reads', async () => {
    writeSuite(directory)
    const read = await loadBenchSuite(directory, 'demo')
    expect(read).toEqual({ kind: 'patch', suite: await loadSuite(directory, 'demo') })
  })

  it('reads a suite that says kind patch as the patch suite loadSuite reads', async () => {
    writeSuite(directory, { ...SUITE, kind: 'patch' })
    const read = await loadBenchSuite(directory, 'demo')
    expect(read.kind).toBe('patch')
    expect(read).toEqual({ kind: 'patch', suite: await loadSuite(directory, 'demo') })
  })

  it('does not read a cases/ directory beside suite.yaml', async () => {
    writePanelSuite(directory)
    mkdirSync(join(directory, 'cases'))
    writeFileSync(join(directory, 'cases', 't1.patch'), 'not a diff')
    expect((await loadBenchSuite(directory, 'demo')).kind).toBe('panel')
  })

  it('reads the trials a panel suite sets', async () => {
    const suite = await loadedPanel({ ...PANEL_SUITE, trials: 3 })
    expect(suite.trials).toBe(3)
  })

  it('reads the rule a case\'s finding cites, and none when it cites none', async () => {
    const suite = await loadedPanel(setFinding(0, { rule: 'io-errors' })(PANEL_SUITE))
    expect(suite.cases[0].finding.rule).toBe('io-errors')
    expect(Object.hasOwn(suite.cases[1].finding, 'rule')).toBe(false)
  })

  it.each<[string, (suite: Panel) => object, string, string]>([
    [
      'a repo that is no https URL',
      setCase(0, { repo: 'http://github.com/a/b' }),
      'cases.0.repo',
      'must be an https:// URL of a repository, https://<host>/<owner>/<name>, with no credentials, port, query or fragment',
    ],
    [
      'a repo of three segments',
      setCase(0, { repo: 'https://github.com/a/b/c' }),
      'cases.0.repo',
      'must be an https:// URL of a repository, https://<host>/<owner>/<name>, with no credentials, port, query or fragment',
    ],
    [
      'a repo with a .. segment',
      setCase(0, { repo: 'https://github.com/a/..' }),
      'cases.0.repo',
      'must be an https:// URL of a repository, https://<host>/<owner>/<name>, with no credentials, port, query or fragment',
    ],
    [
      'a repo with a port',
      setCase(0, { repo: 'https://github.com:8443/a/b' }),
      'cases.0.repo',
      'must be an https:// URL of a repository, https://<host>/<owner>/<name>, with no credentials, port, query or fragment',
    ],
    [
      'a commit of 39 digits',
      setCase(0, {
        commit: 'a'.repeat(39),
      }),
      'cases.0.commit',
      'must be a full commit hash: 40 or 64 lowercase hex digits',
    ],
    [
      'a change with both forms',
      setCase(0, {
        change: {
          range: '1'.repeat(40),
          paths: ['a.js'],
        },
      }),
      'cases.0.change',
      'must hold range or paths, not both',
    ],
    [
      'a change with neither form',
      setCase(0, { change: {} }),
      'cases.0.change',
      'must hold range or paths',
    ],
    [
      'a range equal to the commit',
      setCase(0, {
        change: {
          range: '2'.repeat(40),
        },
      }),
      'cases.0.change.range',
      'must not be the case\'s commit',
    ],
    [
      'a change with no path',
      setCase(1, {
        change: { paths: [] },
      }),
      'cases.1.change.paths',
      'must hold 1 to 16 paths',
    ],
    [
      'a change with 17 paths',
      setCase(1, {
        change: {
          paths: Array.from({ length: 17 }, (_, index) => `f${index}.js`),
        },
      }),
      'cases.1.change.paths',
      'must hold 1 to 16 paths',
    ],
    [
      'a path with a .. segment',
      setCase(1, {
        change: {
          paths: ['a/../b.js'],
        },
      }),
      'cases.1.change.paths.0',
      'must be a path of the repository: relative, with no empty, . or .. segment',
    ],
    [
      'an absolute path',
      setCase(1, {
        change: {
          paths: ['a.js', '/etc/passwd'],
        },
      }),
      'cases.1.change.paths.1',
      'must be a path of the repository: relative, with no empty, . or .. segment',
    ],
    [
      'a claim with a line break',
      setFinding(0, { claim: 'one\ntwo' }),
      'cases.0.finding.claim',
      'must be one line of visible text',
    ],
    [
      'a claim with a zero-width space',
      setFinding(0, {
        claim: `one${String.fromCharCode(0x200B)}two`,
      }),
      'cases.0.finding.claim',
      'must be one line of visible text',
    ],
    [
      'a claim of 501 characters',
      setFinding(0, {
        claim: 'c'.repeat(501),
      }),
      'cases.0.finding.claim',
      'must be at most 500 characters',
    ],
    [
      'a category of 81 characters',
      setFinding(0, {
        category: 'c'.repeat(81),
      }),
      'cases.0.finding.category',
      'must be at most 80 characters',
    ],
    [
      'a line 0',
      setFinding(0, { line: 0 }),
      'cases.0.finding.line',
      'must be at least 1',
    ],
    [
      'a profile id in capitals',
      setFinding(0, { profile: 'Security' }),
      'cases.0.finding.profile',
      'must match ^[a-z][a-z0-9_-]*$',
    ],
    [
      'a rule id in capitals',
      setFinding(0, { rule: 'IoErrors' }),
      'cases.0.finding.rule',
      'must match ^[a-z][a-z0-9._-]{0,63}$',
    ],
    [
      'a rule id of 65 characters',
      setFinding(0, {
        rule: `a${'b'.repeat(64)}`,
      }),
      'cases.0.finding.rule',
      'must match ^[a-z][a-z0-9._-]{0,63}$',
    ],
    [
      'no label',
      setCase(0, { label: undefined }),
      'cases.0.label',
      'is required',
    ],
    [
      'a label source of vendor',
      setCase(0, { labelSource: 'vendor' }),
      'cases.0.labelSource',
      'must be one of advisory or hand',
    ],
    [
      'a refutation on a true case',
      setCase(0, {
        refutedBy: [
          { file: 'a.js', start: 1, end: 1 },
        ],
      }),
      'cases.0.refutedBy',
      'is only for a false case',
    ],
    [
      'an advisory false case',
      setCase(1, { labelSource: 'advisory' }),
      'cases.1.labelSource',
      'is advisory, which names a true finding: a false case\'s is hand',
    ],
    [
      'an unknown field',
      setCase(0, { extra: 1 }),
      'cases.0.extra',
      'is not a known field',
    ],
    [
      'a window, which a panel suite does not score',
      suite => ({ ...suite, window: 3 }),
      'window',
      'is not a known field',
    ],
    [
      'a kind of table',
      suite => ({ ...suite, kind: 'table' }),
      'kind',
      'must be patch or panel',
    ],
    [
      'a note of two lines',
      setCase(0, { note: 'one\ntwo' }),
      'cases.0.note',
      'must be one line of visible text',
    ],
    [
      'a date that is no day',
      setCase(0, { date: '2026-02-30' }),
      'cases.0.date',
      'must be a date written YYYY-MM-DD',
    ],
    [
      'a repeated id',
      setCase(1, { id: 't1' }),
      'cases.1.id',
      'repeats the id of cases.0',
    ],
  ])('refuses a panel suite whose %s', async (_name, change, path, message) => {
    writePanelSuite(directory, change(PANEL_SUITE))
    expect(await refused()).toEqual([`${FILE}: ${path}: ${message}`])
  })

  it('exports the schema the loader reads a suite.yaml with', async () => {
    const read = parseYaml(readFileSync(new URL('../../bench/findings/suite.yaml', import.meta.url), 'utf8'))
    expect('value' in read).toBe(true)
    const data = 'value' in read
      ? read.value
      : undefined
    const parsed = panelSuiteSchema.safeParse(data)
    expect(parsed.success).toBe(true)
    expect(panelSuiteSchema.safeParse(PANEL_SUITE).success).toBe(true)
    // The loader's refusal of an unknown key of a case is the schema's.
    const forged = setCase(0, { extra: 1 })(PANEL_SUITE)
    const issues = panelSuiteSchema.safeParse(forged).error?.issues ?? []
    expect(issues.map(({ code, path }) => `${path.join('.')}: ${code}`)).toEqual(['cases.0: unrecognized_keys'])
    writePanelSuite(directory, forged)
    expect(await refused()).toEqual([`${FILE}: cases.0.extra: is not a known field`])
  })

  it('refuses a panel suite with a refutation of 17 locations, and one that holds none', async () => {
    const at = (end: number) => ({ file: 'a.js', start: 1, end })
    writePanelSuite(directory, setCase(1, {
      refutedBy: Array.from({ length: 17 }, (_, index) => at(index + 1)),
    })(PANEL_SUITE))
    expect(await refused()).toEqual([`${FILE}: cases.1.refutedBy: must hold at most 16 locations`])
    writePanelSuite(directory, setCase(1, { refutedBy: [] })(PANEL_SUITE))
    expect(await refused()).toEqual([`${FILE}: cases.1.refutedBy: must not be empty`])
  })

  it('says every issue at once', async () => {
    writePanelSuite(directory, setCase(1, { repo: 'http://x.test/a/b', label: undefined })({
      ...PANEL_SUITE,
      ...setFinding(0, { line: 0 })(PANEL_SUITE),
    }))
    expect(await refused()).toEqual([
      `${FILE}: cases.0.finding.line: must be at least 1`,
      `${FILE}: cases.1.repo: must be an https:// URL of a repository, https://<host>/<owner>/<name>, with no credentials, port, query or fragment`,
      `${FILE}: cases.1.label: is required`,
    ])
  })
})

describe('the clone layout', () => {
  it.each([
    ['https://github.com/o/n', '/c/github.com/o/n'],
    ['https://github.com/o/n.git', '/c/github.com/o/n'],
    ['https://example.com/team/.github', '/c/example.com/team/.github'],
  ])('maps %s to its clone at %s', (repo, clone) => {
    expect(cloneDirectory('/c', repo)).toBe(clone)
  })

  it('refuses a repo with no place, as a RangeError', () => {
    expect(() => cloneDirectory('/c', 'https://github.com/a/..')).toThrow(RangeError)
  })

  it('names the host, the owner and the name of a repo, and no place for text that is not one', () => {
    expect(clonePlace('https://github.com/o/n.git')).toEqual({ host: 'github.com', owner: 'o', name: 'n' })
    for (const repo of [
      'https://github.com/a/%2e%2e',
      'https://../a/b',
      'https://github.com/a/.git',
      'https://GitHub.com/a/b',
      'https://user@github.com/a/b',
      'https://github.com/a/b?x',
      'https://github.com/a/b#x',
      'https://github.com/a/b/',
      'https://github.com/a/b\n',
      'https://github.com/a',
      `https://github.com/a/${'b'.repeat(200)}`,
    ]) expect(clonePlace(repo)).toBeUndefined()
  })
})

describe('what a case hands the panel', () => {
  it('words a case\'s finding as a given finding, its claim the summary', () => {
    expect(givenOf({
      profile: 'security',
      file: 'a.js',
      line: 2,
      category: 'c',
      claim: 'The claim.',
    })).toEqual({
      profile: 'security',
      file: 'a.js',
      line: 2,
      category: 'c',
      summary: 'The claim.',
    })
  })

  it('passes the rule a case\'s finding cites as the given finding\'s rule, and none otherwise', () => {
    const finding = {
      profile: 'best-practices',
      file: 'a.js',
      line: 2,
      category: 'error-handling',
      claim: 'The failure is dropped.',
    }
    expect(givenOf({ ...finding, rule: 'io-errors' })).toEqual({
      profile: 'best-practices',
      file: 'a.js',
      line: 2,
      category: 'error-handling',
      summary: 'The failure is dropped.',
      rule: 'io-errors',
    })
    expect(Object.hasOwn(givenOf(finding), 'rule')).toBe(false)
  })
})

describe('the two hashes', () => {
  const REVIEW = (id: string, parts: readonly unknown[]): [string, string] => [
    id,
    sha256(JSON.stringify(parts)),
  ]

  it('hashes the review as Decision 10 says: the trials and each case by id, its repository, commit, change and finding', async () => {
    const suite = await loadedPanel({ ...PANEL_SUITE, trials: 2 })
    const [t1, f1] = PANEL_SUITE.cases
    expect(suite.reviewHash).toBe(`sha256:${sha256(JSON.stringify({
      trials: 2,
      cases: [
        REVIEW('f1', [
          REPOSITORY,
          '3'.repeat(40),
          null,
          ['a.js'],
          'security',
          'a.js',
          3,
          f1.finding.category,
          f1.finding.claim,
          null,
        ]),
        REVIEW('t1', [
          REPOSITORY,
          '2'.repeat(40),
          '1'.repeat(40),
          null,
          'security',
          'a.js',
          2,
          t1.finding.category,
          t1.finding.claim,
          null,
        ]),
      ],
    }))}`)
  })

  it('hashes the rule a case cites as the last element of its tuple, null when it cites none', async () => {
    const suite = await loadedPanel(setFinding(0, { rule: 'io-errors' })(PANEL_SUITE))
    const [t1, f1] = PANEL_SUITE.cases
    expect(suite.reviewHash).toBe(`sha256:${sha256(JSON.stringify({
      trials: null,
      cases: [
        REVIEW('f1', [
          REPOSITORY,
          '3'.repeat(40),
          null,
          ['a.js'],
          'security',
          'a.js',
          3,
          f1.finding.category,
          f1.finding.claim,
          null,
        ]),
        REVIEW('t1', [
          REPOSITORY,
          '2'.repeat(40),
          '1'.repeat(40),
          null,
          'security',
          'a.js',
          2,
          t1.finding.category,
          t1.finding.claim,
          'io-errors',
        ]),
      ],
    }))}`)
  })

  let current: object = PANEL_SUITE
  async function hashes(): Promise<{ readonly review: string, readonly scoring: string }> {
    const { reviewHash, scoringHash } = await loadedPanel(current)
    return { review: reviewHash, scoring: scoringHash }
  }

  it.each<[string, (suite: Panel) => object, { readonly review: boolean, readonly scoring: boolean }]>([
    [
      'a claim',
      setFinding(0, { claim: 'The command is run through a shell.' }),
      { review: true, scoring: true },
    ],
    [
      'a category',
      setFinding(0, { category: 'injection' }),
      { review: true, scoring: true },
    ],
    [
      'the line',
      setFinding(0, { line: 3 }),
      { review: true, scoring: true },
    ],
    [
      'the profile',
      setFinding(0, { profile: 'reachability' }),
      { review: true, scoring: true },
    ],
    [
      'the rule',
      setFinding(0, { rule: 'io-errors' }),
      { review: true, scoring: true },
    ],
    [
      'the commit',
      setCase(0, {
        commit: '4'.repeat(40),
      }),
      { review: true, scoring: true },
    ],
    [
      'the change\'s range',
      setCase(0, {
        change: {
          range: '5'.repeat(40),
        },
      }),
      { review: true, scoring: true },
    ],
    [
      'the change\'s paths',
      setCase(1, {
        change: {
          paths: ['a.js', 'b.js'],
        },
      }),
      { review: true, scoring: true },
    ],
    [
      'a case\'s id',
      setCase(0, { id: 'exec' }),
      { review: true, scoring: true },
    ],
    [
      'the trials',
      suite => ({ ...suite, trials: 2 }),
      { review: true, scoring: true },
    ],
    [
      'a note',
      setCase(0, { note: 'A command built from input.' }),
      { review: false, scoring: true },
    ],
    [
      'a date',
      setCase(0, { date: '2026-01-02' }),
      { review: false, scoring: true },
    ],
    [
      'a label and its source',
      setCase(0, { label: false, labelSource: 'hand' }),
      { review: false, scoring: true },
    ],
    [
      'a refutation',
      setCase(1, {
        refutedBy: [
          { file: 'lib/check.js', start: 1, end: 2 },
        ],
      }),
      { review: false, scoring: true },
    ],
    [
      'the order of the cases',
      suite => ({
        ...suite,
        cases: [...suite.cases].reverse(),
      }),
      { review: false, scoring: true },
    ],
  ])('moves the hashes a change of %s should move', async (_name, change, moved) => {
    current = PANEL_SUITE
    const before = await hashes()
    current = change(PANEL_SUITE)
    const after = await hashes()
    expect({ review: after.review !== before.review, scoring: after.scoring !== before.scoring }).toEqual(moved)
  })
})

/** The change of `f1`: all of a.js, at its commit, as a path review reads it. */
const FILE_DIFF = [
  'diff --git a/a.js b/a.js',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/a.js',
  '@@ -0,0 +1,4 @@',
  '+const dir = input()',
  '+const path = dir + name',
  '+read(path)',
  '+done()',
  '',
].join('\n')

const T1_CHANGE: CaseChange = {
  diff: PATCHES.exec,
  source: RANGE_SOURCE,
  leftOut: [],
  lines: new Map(),
}
const F1_CHANGE: CaseChange = {
  diff: FILE_DIFF,
  source: PATHS_SOURCE,
  leftOut: [],
  lines: new Map([
    ['lib/check.js', 5],
    ['lib/paths.js', 2],
  ]),
}

/** A reader that answers each case by id with a change or an error, and the ids it was asked for, in order. */
function readerOf(answers: Readonly<Record<string, CaseChange | Error>>): { readonly reader: CaseReader, readonly calls: string[] } {
  const calls: string[] = []
  const reader: CaseReader = async ({ id }) => {
    calls.push(id)
    const answer = answers[id]
    if (answer === undefined) throw new Error(`no answer for ${id}`)
    if (answer instanceof Error) throw answer
    return answer
  }
  return { reader, calls }
}

const READS = { t1: T1_CHANGE, f1: F1_CHANGE }

/** A configuration that runs `profiles`, whose estimate passes unless it is given another. */
function configuration(path: string | undefined, profiles: readonly string[] = ['security'], estimate: Quorum['estimate'] = vi.fn(() => ({}) as Estimate), send?: readonly string[]): PanelConfiguration {
  return {
    path,
    send,
    quorum: {
      estimate,
      budgets: Object.fromEntries(profiles.map(id => [id, {} as ProfileBudgets])),
    },
  }
}

function refusing(...messages: string[]): Quorum['estimate'] {
  return () => {
    throw new ConfigError(messages.map((message, index) => ({ path: `findings.${index}`, message })))
  }
}

const OPTIONS = { label: 'demo' }

/** The issues `checkPanelCases` refuses with, each written `path: message`. */
async function issuesOf(run: Promise<unknown>): Promise<string[]> {
  try {
    await run
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError)
    return (error as ConfigError).issues.map(({ path, message }) => `${path}: ${message}`)
  }
  throw new Error('the cases were not refused')
}

/** `entry` with `fields` set on its finding. */
function withFinding(entry: PanelCase, fields: Partial<PanelCase['finding']>): PanelCase {
  return {
    ...entry,
    finding: {
      ...entry.finding,
      ...fields,
    },
  }
}

describe('checkPanelCases', () => {
  let suite: PanelSuite
  let t1: PanelCase
  let f1: PanelCase
  beforeEach(async () => {
    suite = await loadedPanel()
    ;[t1, f1] = suite.cases
  })

  it('reads each selected case once, in the suite\'s order, and returns each change by id', async () => {
    const { reader, calls } = readerOf(READS)
    const check = await checkPanelCases(suite, [f1, t1], reader, [
      configuration('a.yaml'),
    ], OPTIONS)
    expect(calls).toEqual(['t1', 'f1'])
    expect([...check.changes]).toEqual([
      ['t1', T1_CHANGE],
      ['f1', F1_CHANGE],
    ])
    expect(check.missing).toEqual([])

    const alone = readerOf(READS)
    const only = await checkPanelCases(suite, [f1], alone.reader, [
      configuration('a.yaml'),
    ], OPTIONS)
    expect(alone.calls).toEqual(['f1'])
    expect([
      ...only.changes.keys(),
    ]).toEqual(['f1'])
  })

  it('hands the reader the case and the signal', async () => {
    const reader = vi.fn<CaseReader>(async () => T1_CHANGE)
    const controller = new AbortController()
    await checkPanelCases(suite, [t1], reader, [], { label: 'demo', signal: controller.signal })
    expect(reader).toHaveBeenCalledWith(t1, controller.signal)
  })

  it('stops at the signal, with no case read', async () => {
    const { reader, calls } = readerOf(READS)
    const controller = new AbortController()
    controller.abort(new Error('interrupted'))
    await expect(checkPanelCases(suite, [t1], reader, [], { label: 'demo', signal: controller.signal })).rejects.toThrow('interrupted')
    expect(calls).toEqual([])
  })

  it('asks each configuration\'s estimate for the judgment of the case\'s finding on its diff, with its send', async () => {
    const first = vi.fn<Quorum['estimate']>(() => ({}) as Estimate)
    const second = vi.fn<Quorum['estimate']>(() => ({}) as Estimate)
    await checkPanelCases(suite, [t1], readerOf(READS).reader, [
      configuration('a.yaml', ['security'], first, ['secret.txt']),
      configuration('b.yaml', ['security'], second),
    ], OPTIONS)
    const finding = {
      profile: 'security',
      file: 'a.js',
      line: 2,
      category: 'command-injection',
      summary: t1.finding.claim,
    }
    expect(first).toHaveBeenCalledExactlyOnceWith({
      diff: PATCHES.exec,
      send: ['secret.txt'],
      findings: [finding],
    })
    expect(second).toHaveBeenCalledExactlyOnceWith({
      diff: PATCHES.exec,
      send: undefined,
      findings: [finding],
    })
  })

  it('collects each case whose clone or commit is missing, and fetches each repository and commit once, at the larger depth', async () => {
    const shared = '4'.repeat(40)
    const other = 'https://github.com/example/other'
    const cases: PanelCase[] = [
      { ...f1, id: 'p1', commit: shared },
      { ...t1, id: 'r1', commit: shared },
      {
        ...f1,
        id: 'o1',
        repo: other,
        commit: '5'.repeat(40),
      },
      t1,
    ]
    const many = await loadedPanel({ ...PANEL_SUITE, cases })
    const reads = readerOf({
      p1: new CaseMissingError('commit', { repo: REPOSITORY, commit: shared, depth: 1 }),
      r1: new CaseMissingError('commit', { repo: REPOSITORY, commit: shared, depth: 2 }),
      o1: new CaseMissingError('clone', {
        repo: other,
        commit: '5'.repeat(40),
        depth: 1,
      }),
      t1: T1_CHANGE,
    })
    const check = await checkPanelCases(many, many.cases, reads.reader, [
      configuration('a.yaml'),
    ], OPTIONS)
    expect(check.missing).toEqual<MissingCase[]>([
      {
        index: 0,
        id: 'p1',
        what: 'commit',
        place: PROJECT_PLACE,
        fetch: { repo: REPOSITORY, commit: shared, depth: 1 },
      },
      {
        index: 1,
        id: 'r1',
        what: 'commit',
        place: PROJECT_PLACE,
        fetch: { repo: REPOSITORY, commit: shared, depth: 2 },
      },
      {
        index: 2,
        id: 'o1',
        what: 'clone',
        place: { host: 'github.com', owner: 'example', name: 'other' },
        fetch: {
          repo: other,
          commit: '5'.repeat(40),
          depth: 1,
        },
      },
    ])
    expect([
      ...check.changes.keys(),
    ]).toEqual(['t1'])
    expect(fetchesOf(check.missing)).toEqual([
      { repo: REPOSITORY, commit: shared, depth: 2 },
      {
        repo: other,
        commit: '5'.repeat(40),
        depth: 1,
      },
    ])
  })

  it('asks each configuration whether it runs the profile of a case whose clone is missing, and asks no estimate of it', async () => {
    const absent = new CaseMissingError('clone', { repo: REPOSITORY, commit: t1.commit, depth: 2 })
    const estimate = vi.fn<Quorum['estimate']>(() => ({}) as Estimate)
    const running = await checkPanelCases(suite, [t1], readerOf({ t1: absent }).reader, [
      configuration('a.yaml', ['security'], estimate),
    ], OPTIONS)
    expect(running.missing.map(({ id }) => id)).toEqual(['t1'])
    expect(running.changes.size).toBe(0)

    const issues = await issuesOf(checkPanelCases(suite, [t1, f1], readerOf({ t1: absent, f1: F1_CHANGE }).reader, [
      configuration('a.yaml', ['security'], estimate),
      configuration('b.yaml', ['reachability'], estimate),
    ], OPTIONS))
    expect(issues).toEqual([
      `${FILE}: cases.0.finding.profile: names the profile "security", which configuration 2 (b.yaml) does not run`,
      `${FILE}: cases.1.finding.profile: names the profile "security", which configuration 2 (b.yaml) does not run`,
    ])
    expect(estimate).toHaveBeenCalledTimes(1)
  })

  it('names each configuration in its issues by its number and its file\'s base name, and by its number alone with no file', async () => {
    const absent = new CaseMissingError('clone', { repo: REPOSITORY, commit: t1.commit, depth: 2 })
    const issues = await issuesOf(checkPanelCases(suite, [t1], readerOf({ t1: absent }).reader, [
      configuration('configs/a.yaml', ['reachability']),
      configuration(undefined, ['reachability']),
      configuration('/work/b.yaml', ['reachability']),
    ], OPTIONS))
    expect(issues).toEqual([
      `${FILE}: cases.0.finding.profile: names the profile "security", which configuration 1 (a.yaml) does not run`,
      `${FILE}: cases.0.finding.profile: names the profile "security", which configuration 2 does not run`,
      `${FILE}: cases.0.finding.profile: names the profile "security", which configuration 3 (b.yaml) does not run`,
    ])
  })

  it('keeps the larger depth of a repository and commit whichever case names it first', () => {
    const fetch = (depth: 1 | 2): MissingCase['fetch'] => ({
      repo: REPOSITORY,
      commit: '4'.repeat(40),
      depth,
    })
    const missing = (index: number, depth: 1 | 2): MissingCase => ({
      index,
      id: `c${index}`,
      what: 'commit',
      place: PROJECT_PLACE,
      fetch: fetch(depth),
    })
    expect(fetchesOf([
      missing(0, 2),
      missing(1, 1),
    ])).toEqual([
      fetch(2),
    ])
    expect(fetchesOf([
      missing(0, 1),
      missing(1, 2),
    ])).toEqual([
      fetch(2),
    ])
    expect(fetchesOf([])).toEqual([])
  })

  it('lists one fetch for a repository written with and without .git', async () => {
    const commit = '4'.repeat(40)
    const bare = `${REPOSITORY}.git`
    const cases: PanelCase[] = [
      { ...f1, id: 'p1', commit },
      { ...t1, id: 'r1', commit, repo: bare },
    ]
    const many = await loadedPanel({ ...PANEL_SUITE, cases })
    const check = await checkPanelCases(many, many.cases, readerOf({
      p1: new CaseMissingError('commit', { repo: REPOSITORY, commit, depth: 1 }),
      r1: new CaseMissingError('commit', { repo: bare, commit, depth: 2 }),
    }).reader, [
      configuration('a.yaml'),
    ], OPTIONS)
    expect(check.missing.map(({ place }) => place)).toEqual([PROJECT_PLACE, PROJECT_PLACE])
    // The first case's spelling is the line's, and the larger depth is its depth.
    expect(fetchesOf(check.missing)).toEqual([
      { repo: REPOSITORY, commit, depth: 2 },
    ])
    expect(fetchesOf([...check.missing].reverse())).toEqual([
      { repo: bare, commit, depth: 2 },
    ])
  })

  it('refuses a finding whose file is no section of the change, one the read left out, and one whose line is off every hunk', async () => {
    const left: CaseChange = {
      ...F1_CHANGE,
      diff: PATCHES.exec,
      leftOut: [
        { file: 'secret.js', reason: 'skipped', rule: 'secret' },
        { file: 'blob.bin', reason: 'binary' },
      ],
    }
    const cases = [
      withFinding(t1, { file: 'missing.js' }),
      withFinding(t1, { file: 'secret.js' }),
      withFinding(t1, { file: 'blob.bin' }),
      withFinding(t1, { line: 9 }),
    ].map((entry, index) => ({ ...entry, id: `c${index}` }))
    const many = await loadedPanel({ ...PANEL_SUITE, cases })
    const answers = Object.fromEntries(many.cases.map(({ id }) => [id, left]))
    expect(await issuesOf(checkPanelCases(many, many.cases, readerOf(answers).reader, [
      configuration('a.yaml'),
    ], OPTIONS))).toEqual([
      `${FILE}: cases.0.finding.file: is not a file of the change, as its diff --git header names it`,
      `${FILE}: cases.1.finding.file: the read left it out (skipped: secret)`,
      `${FILE}: cases.2.finding.file: the read left it out (binary)`,
      `${FILE}: cases.3.finding.line: line 9 is not in a hunk of the change`,
    ])
  })

  it('refuses a refutedBy location the read commit holds as no regular file, or past its lines', async () => {
    const short: CaseChange = {
      ...F1_CHANGE,
      lines: new Map([
        ['lib/paths.js', 4],
      ]),
    }
    const refuted = {
      ...f1,
      refutedBy: [
        { file: 'lib/check.js', start: 1, end: 3 },
        { file: 'lib/paths.js', start: 10, end: 12 },
        { file: 'lib/paths.js', start: 2, end: 4 },
      ],
    }
    const many = await loadedPanel({
      ...PANEL_SUITE,
      cases: [PANEL_SUITE.cases[0], refuted],
    })
    expect(await issuesOf(checkPanelCases(many, many.cases, readerOf({ t1: T1_CHANGE, f1: short }).reader, [
      configuration('a.yaml'),
    ], OPTIONS))).toEqual([
      `${FILE}: cases.1.refutedBy.0.file: is no regular file of the read commit 3333333`,
      `${FILE}: cases.1.refutedBy.1: line 12 is past the 4 lines the file holds at the read commit 3333333`,
    ])
  })

  it('names the merge base of a range case as the read commit of its refutations', async () => {
    const refuted = {
      ...t1,
      label: false,
      labelSource: 'hand' as const,
      refutedBy: [
        { file: 'lib/check.js', start: 1, end: 3 },
      ],
    }
    const many = await loadedPanel({
      ...PANEL_SUITE,
      cases: [refuted],
    })
    expect(await issuesOf(checkPanelCases(many, many.cases, readerOf({ t1: T1_CHANGE }).reader, [], OPTIONS))).toEqual([
      `${FILE}: cases.0.refutedBy.0.file: is no regular file of the read commit 1111111`,
    ])
  })

  it('refuses a case whose profile a configuration does not run, and one a configuration\'s estimate refuses, naming both', async () => {
    const message = '"a.js":40 is more than two lines from a line the change adds or removes'
    const issues = await issuesOf(checkPanelCases(suite, [t1], readerOf(READS).reader, [
      configuration('a.yaml', ['security'], refusing(message)),
      configuration('b.yaml', ['reachability']),
    ], OPTIONS))
    expect(issues).toEqual([
      `${FILE}: cases.0.finding: configuration 1 (a.yaml): ${message}`,
      `${FILE}: cases.0.finding.profile: names the profile "security", which configuration 2 (b.yaml) does not run`,
    ])
  })

  it('words one issue for each of an estimate\'s, and asks no estimate of a configuration that does not run the profile', async () => {
    const skipped = vi.fn<Quorum['estimate']>(() => ({}) as Estimate)
    const issues = await issuesOf(checkPanelCases(suite, [t1], readerOf(READS).reader, [
      configuration('a.yaml', ['security'], refusing('first', 'second')),
      configuration('b.yaml', [], skipped),
    ], OPTIONS))
    expect(issues).toEqual([
      `${FILE}: cases.0.finding: configuration 1 (a.yaml): first`,
      `${FILE}: cases.0.finding: configuration 1 (a.yaml): second`,
      `${FILE}: cases.0.finding.profile: names the profile "security", which configuration 2 (b.yaml) does not run`,
    ])
    expect(skipped).not.toHaveBeenCalled()
  })

  it('says the issues of every case at once, at its index in the suite', async () => {
    const issues = await issuesOf(checkPanelCases(suite, suite.cases, readerOf({
      t1: { ...T1_CHANGE, diff: PATCHES.docs },
      f1: new ConfigError([
        { path: '--path', message: 'a path is not in the clone' },
      ]),
    }).reader, [
      configuration('a.yaml'),
    ], OPTIONS))
    expect(issues).toEqual([
      `${FILE}: cases.0.finding.file: is not a file of the change, as its diff --git header names it`,
      `${FILE}: cases.1.change: a path is not in the clone`,
    ])
  })

  it('words a read\'s refusal at the case\'s change, and names the case in any other failure', async () => {
    const asked = 'its two sides share no history in this clone: fetch the base'
    const issues = await issuesOf(checkPanelCases(suite, [t1], readerOf({
      t1: new ConfigError([
        { path: '--range', message: asked },
      ]),
    }).reader, [
      configuration('a.yaml'),
    ], OPTIONS))
    expect(issues).toEqual([`${FILE}: cases.0.change: ${asked}`])

    const failure = new GitError('git cat-file failed', 'cat-file', 128)
    const run = checkPanelCases(suite, [t1], readerOf({ t1: failure }).reader, [
      configuration('a.yaml'),
    ], OPTIONS)
    await expect(run).rejects.toThrow(/^demo\/suite\.yaml: cases\.0: git cat-file failed$/)
    await expect(run).rejects.toMatchObject({ cause: failure })
  })

  it('names the case of a failure of an estimate that is no refusal', async () => {
    const broken = configuration('a.yaml', ['security'], () => {
      throw new TypeError('bad estimate')
    })
    await expect(checkPanelCases(suite, [t1], readerOf(READS).reader, [broken], OPTIONS)).rejects.toThrow('demo/suite.yaml: cases.0: bad estimate')
  })

  it('refuses the changes past their total, reading no later case', async () => {
    const t2: PanelCase = { ...t1, id: 't2' }
    const many = await loadedPanel({
      ...PANEL_SUITE,
      cases: [...PANEL_SUITE.cases, t2],
    })
    const same: CaseChange = { ...F1_CHANGE, diff: PATCHES.exec }
    const { reader, calls } = readerOf({ t1: T1_CHANGE, f1: same, t2: T1_CHANGE })
    const issues = await issuesOf(checkPanelCases(many, many.cases, reader, [], { label: 'demo', maxBytes: Buffer.byteLength(PATCHES.exec) + 1 }))
    expect(issues).toEqual([`${FILE}: cases.1: takes the changes read over 64 MiB in total`])
    expect(calls).toEqual(['t1', 'f1'])
  })

  it('counts a change\'s bytes, not its characters, against the total', async () => {
    const accented = PATCHES.exec.replace('cmd', `c${String.fromCharCode(0xF4)}d`)
    const bytes = Buffer.byteLength(accented)
    expect(bytes).toBeGreaterThan(accented.length)
    const change: CaseChange = { ...T1_CHANGE, diff: accented }
    const same: CaseChange = { ...F1_CHANGE, diff: accented }
    const enough = await checkPanelCases(suite, suite.cases, readerOf({ t1: change, f1: same }).reader, [], { label: 'demo', maxBytes: bytes * 2 })
    expect(enough.changes.size).toBe(2)
    const refusal = await issuesOf(checkPanelCases(suite, suite.cases, readerOf({ t1: change, f1: same }).reader, [], { label: 'demo', maxBytes: accented.length * 2 }))
    expect(refusal).toEqual([`${FILE}: cases.1: takes the changes read over 64 MiB in total`])
  })

  it('refuses nothing and returns the changes when every case is valid', async () => {
    const check = await checkPanelCases(suite, suite.cases, readerOf(READS).reader, [
      configuration('a.yaml'),
      configuration('b.yaml'),
    ], OPTIONS)
    expect(check.changes.size).toBe(2)
  })

  it('refuses a selected case that is no case of the suite', async () => {
    await expect(checkPanelCases(suite, [
      { ...t1, id: 'other' },
    ], readerOf(READS).reader, [], OPTIONS)).rejects.toThrow(RangeError)
  })
})
