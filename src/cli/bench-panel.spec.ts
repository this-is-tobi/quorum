import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { EXEC_FINDING, stubModels, SUITE, writePanelSuite, writeSuite } from '../testing/bench.ts'
import { buildOrigin } from '../testing/clones.ts'
import type { Origin } from '../testing/clones.ts'
import { harness } from '../testing/cli.ts'
import { jsonReply } from '../testing/http.ts'
import { BENCH_USAGE } from './bench.ts'
import { runCli } from './main.ts'

const PROJECT = 'https://github.com/example/project'
const ABSENT = 'https://github.com/example/absent'
/** m1 keeps every finding it is asked about, and m2 discards each. */
const MODELS = {
  m1: {},
  m2: { keep: false },
}
const config = (model: string, more = ''): string => `providers:\n  local: {protocol: openai-compatible, baseUrl: "http://localhost:11434/v1", model: ${model}, contextTokens: 131072}\n${more}`
/** A panel run of `demo` with `a.yaml`, its clones under `clones`. */
const RUN = [
  'bench',
  '-c',
  'a.yaml',
  '--clones',
  'clones',
  'demo',
]
const DURATION = '(?:\\d+\\.\\ds|\\d+s|\\d+m\\d\\ds)'
const FETCH_COMMAND = 'quorum bench --dry-run lists what to fetch'

let origin: Origin
/** The directory every spec works in, with the clone of the origin under `clones`: the clone is made once. */
let root = ''
/** The two cases of `demo` and a third, whose repository no clone holds. */
let cases: { t1: object, f1: object, absent: object }

beforeAll(() => {
  origin = buildOrigin()
  root = realpathSync(mkdtempSync(join(tmpdir(), 'quorum-bench-panel-')))
  origin.cloneInto(join(root, 'clones'), 'project')
  const { child, root: first } = origin.commits
  cases = {
    t1: {
      id: 't1',
      repo: PROJECT,
      commit: child,
      change: { range: first },
      finding: {
        profile: 'security',
        file: 'src/app.js',
        line: 7,
        category: 'CWE-22',
        claim: 'The file name comes from the request and is joined to the directory with no check.',
      },
      label: true,
      labelSource: 'advisory',
    },
    f1: {
      id: 'f1',
      repo: PROJECT,
      commit: child,
      change: {
        paths: ['src/app.js'],
      },
      finding: {
        profile: 'security',
        file: 'src/app.js',
        line: 4,
        category: 'CWE-22',
        claim: 'The name is joined to the directory with no check that it stays inside it.',
      },
      label: false,
      labelSource: 'hand',
      refutedBy: [
        { file: 'src/lib.js', start: 1, end: 3 },
      ],
    },
    absent: {
      id: 'm1',
      repo: ABSENT,
      commit: '1'.repeat(40),
      change: {
        paths: ['src/app.js'],
      },
      finding: {
        profile: 'security',
        file: 'src/app.js',
        line: 4,
        category: 'CWE-22',
        claim: 'The name is joined to the directory with no check that it stays inside it.',
      },
      label: false,
      labelSource: 'hand',
    },
  }
})

afterAll(() => {
  rmSync(origin.root, { recursive: true, force: true })
  rmSync(root, { recursive: true, force: true })
})

/** A panel suite named `demo` of `entries`, written to `demo` in the working directory. */
function writeDemo(entries: readonly object[] = [cases.t1, cases.f1]): void {
  writePanelSuite(join(root, 'demo'), { name: 'demo', kind: 'panel', cases: entries })
}

beforeEach(() => {
  // Every adapter retries by default, and the system clock reads this at each wait: pinned, no backoff takes time.
  vi.spyOn(Math, 'random').mockReturnValue(0)
  writeDemo()
  writeFileSync(join(root, 'a.yaml'), config('m1'))
  writeFileSync(join(root, 'b.yaml'), config('m2'))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const entry of readdirSync(root)) {
    if (entry !== 'clones') rmSync(join(root, entry), { recursive: true, force: true })
  }
})

const out = (name = 'demo'): string => join(root, 'quorum-bench', name)
const lines = (): string[] => readFileSync(join(out(), 'results.jsonl'), 'utf8').split('\n').filter(line => line !== '')

/** What a recorded judgment holds of its finding, as the specs below read it. */
interface RecordedVerdict {
  readonly relatedCode?: { readonly excerpts: object[] }
  readonly votes: ReadonlyArray<{ readonly angle: string, readonly relatedCode?: number }>
}
interface Recorded {
  readonly case: string
  readonly arm: string
  readonly result: { readonly kept: RecordedVerdict[] }
}
const recorded = (): Recorded[] => lines().map(line => JSON.parse(line) as Recorded)

/** The bodies of the votes a run sent, in the order sent, each with its fences' nonces made alike, so two requests built alike are equal. */
function votesSent(fetch: ReturnType<typeof stubModels>): string[] {
  return fetch.mock.calls
    .map(([, init]) => (init as { body: string }).body)
    .filter(body => body.includes('<untrusted-claim-'))
    .map(body => body.replaceAll(/untrusted-([a-z-]+)-[0-9a-f]{8}/g, 'untrusted-$1-N'))
}

/** Run quorum with `argv` in the working directory, the models of `models` behind fetch, and the isolated git environment of the origin. */
async function bench(argv: string[], options: { models?: Parameters<typeof stubModels>[0], env?: Record<string, string>, signal?: AbortSignal, onStderr?: (text: string) => void, onFetch?: (fetch: ReturnType<typeof stubModels>) => void } = {}) {
  const fetch = stubModels(options.models ?? MODELS)
  options.onFetch?.(fetch)
  const run = harness({
    argv,
    cwd: root,
    env: {
      ...origin.env,
      ...options.env,
    },
    signal: options.signal,
    onStderr: options.onStderr,
  })
  const code = await runCli(run.io)
  return {
    code,
    stdout: run.stdout(),
    stderr: run.stderr(),
    fetch,
  }
}

describe('quorum bench --clones, the plan', () => {
  it('plans three arms in a dry run', async () => {
    const { code, stdout, stderr, fetch } = await bench([
      ...RUN.slice(0, -1),
      '--dry-run',
      'demo',
    ])
    expect(code).toBe(0)
    expect(stdout).toBe([
      'Suite demo (a panel suite): 2 of 2 cases, 1 true finding and 1 false one',
      'Clones under clones: 2 of 2 cases ready',
      'Configurations:',
      '  1. a.yaml',
      '     security: panel m1 @ http://localhost:11434',
      'Arms: off, off again, on',
      'Trials: 1',
      'Judgments: 6 planned, 0 recorded, 6 to run, at most 1 at a time',
      'Retrieval recall, with no model, at each configuration\'s budgets:',
      '  configuration 1 (a.yaml): 1 of 1 false case reached, 1 of 1 location; 0 refuted by no code, 0 in the change',
      '    f1: reached src/lib.js:1-3; shown src/lib.js:1-3, the definition of clean; left out 1 name the change defines',
      'Run directory: quorum-bench/demo',
      'Dry run: no judgment was run, and nothing was written.',
      '',
    ].join('\n'))
    expect(stderr).toBe('')
    expect(fetch).not.toHaveBeenCalled()
    expect(existsSync(join(root, 'quorum-bench'))).toBe(false)
  })

  it('prints retrieval recall in a dry run, each case reached or not with what it was shown', async () => {
    const { code, stdout, stderr, fetch } = await bench([
      ...RUN.slice(0, -1),
      '--dry-run',
      'demo',
    ])
    expect(code).toBe(0)
    expect(stdout).toContain([
      'Judgments: 6 planned, 0 recorded, 6 to run, at most 1 at a time',
      'Retrieval recall, with no model, at each configuration\'s budgets:',
      '  configuration 1 (a.yaml): 1 of 1 false case reached, 1 of 1 location; 0 refuted by no code, 0 in the change',
      '    f1: reached src/lib.js:1-3',
    ].join('\n'))
    expect(stderr).toBe('')
    // No model is asked for it, and nothing is written.
    expect(fetch).not.toHaveBeenCalled()
    expect(existsSync(join(root, 'quorum-bench'))).toBe(false)
  })

  it('prints one retrieval line per configuration in a run\'s plan', async () => {
    const { code, stderr } = await bench([
      'bench',
      '-c',
      'a.yaml',
      '-c',
      'b.yaml',
      '--clones',
      'clones',
      'demo',
    ])
    expect(code).toBe(0)
    expect(stderr).toContain([
      'Judgments: 12 planned, 0 recorded, 12 to run, at most 1 at a time',
      'Retrieval recall, with no model, at each configuration\'s budgets:',
      '  configuration 1 (a.yaml): 1 of 1 false case reached, 1 of 1 location; 0 refuted by no code, 0 in the change',
      '  configuration 2 (b.yaml): 1 of 1 false case reached, 1 of 1 location; 0 refuted by no code, 0 in the change',
      'Run directory: quorum-bench/demo',
      '',
    ].join('\n'))
    // A case's own line is the dry run's.
    expect(stderr).not.toContain('    f1:')
  })

  it('says, for each case not reached, what it was shown, and counts a case with no refutation and one refuted in the change apart', async () => {
    const refuted = (id: string, refutedBy?: object[]): object => ({
      ...cases.f1,
      id,
      ...refutedBy === undefined
        ? { refutedBy: undefined }
        : { refutedBy },
    })
    writeDemo([
      cases.t1,
      cases.f1,
      // Test files are no related code: the definition of clean is shown, and the refutation is not it.
      refuted('f2', [
        { file: 'src/app.test.js', start: 1, end: 2 },
      ]),
      refuted('f3'),
      // The cited file is the change's own, and left to the diff.
      refuted('f4', [
        { file: 'src/app.js', start: 1, end: 2 },
      ]),
    ])
    const { code, stdout } = await bench([
      ...RUN.slice(0, -1),
      '--dry-run',
      'demo',
    ])
    expect(code).toBe(0)
    expect(stdout).toContain([
      'Retrieval recall, with no model, at each configuration\'s budgets:',
      '  configuration 1 (a.yaml): 1 of 2 false cases reached, 1 of 2 locations; 1 refuted by no code, 1 in the change',
      '    f1: reached src/lib.js:1-3; shown src/lib.js:1-3, the definition of clean; left out 1 name the change defines',
      '    f2: not reached; shown src/lib.js:1-3, the definition of clean; left out 1 name the change defines',
      'Run directory: quorum-bench/demo',
    ].join('\n'))
  })

  it('says what a case was shown when nothing was, and why', async () => {
    // The configuration leaves src/lib.js out, so the definition of clean is no excerpt; the only other name with a definition is path, which the change's own file defines.
    writeFileSync(join(root, 'a.yaml'), config('m1', 'exclude:\n  - src/lib.js\n'))
    const { code, stdout } = await bench([
      ...RUN.slice(0, -1),
      '--dry-run',
      'demo',
    ])
    expect(code).toBe(0)
    expect(stdout).toContain([
      'Retrieval recall, with no model, at each configuration\'s budgets:',
      '  configuration 1 (a.yaml): 0 of 1 false case reached, 0 of 1 location; 0 refuted by no code, 0 in the change',
      '    f1: not reached; shown nothing (1 name the change defines)',
      'Run directory: quorum-bench/demo',
    ].join('\n'))
  })

  it('says, for a case that was shown something, what the rules left out beside it', async () => {
    // The change's own file defines path, so the rules leave that name to the diff and show only the definition of clean.
    const { code, stdout } = await bench([
      ...RUN.slice(0, -1),
      '--dry-run',
      'demo',
    ])
    expect(code).toBe(0)
    expect(stdout).toContain('    f1: reached src/lib.js:1-3; shown src/lib.js:1-3, the definition of clean; left out 1 name the change defines\n')
  })

  it('prints no retrieval line for a selection that holds no false case with a refutation, nor for --report-only', async () => {
    const only = await bench([
      ...RUN.slice(0, -1),
      '--dry-run',
      '--case',
      't1',
      'demo',
    ])
    expect(only.code).toBe(0)
    expect(only.stdout).not.toContain('Retrieval recall')
    expect((await bench(RUN)).code).toBe(0)
    const report = await bench([
      'bench',
      '-c',
      'a.yaml',
      '--report-only',
      'demo',
    ])
    expect(report.code).toBe(0)
    expect(report.stderr).toContain('Judgments: 6 planned, 6 recorded, 0 to run, at most 1 at a time\n')
    expect(report.stderr).not.toContain('Retrieval recall')
  })

  it('names the reference of several configurations, and the panel of each', async () => {
    const { code, stdout } = await bench([
      'bench',
      '-c',
      'a.yaml',
      '-c',
      'b.yaml',
      '--clones',
      'clones',
      '--dry-run',
      '--trials',
      '2',
      'demo',
    ])
    expect(code).toBe(0)
    expect(stdout).toContain([
      'Configurations:',
      '  1. a.yaml (reference)',
      '     security: panel m1 @ http://localhost:11434',
      '  2. b.yaml',
      '     security: panel m2 @ http://localhost:11434',
      'Arms: off, off again, on',
      'Trials: 2',
      'Judgments: 24 planned, 0 recorded, 24 to run, at most 1 at a time',
      '',
    ].join('\n'))
  })

  it('lists what to fetch in a dry run, and exits 0', async () => {
    writeDemo([cases.t1, cases.f1, cases.absent])
    const { code, stdout } = await bench([
      ...RUN.slice(0, -1),
      '--dry-run',
      'demo',
    ])
    expect(code).toBe(0)
    expect(stdout).toContain([
      'Suite demo (a panel suite): 3 of 3 cases, 1 true finding and 2 false ones',
      'Clones under clones: 2 of 3 cases ready; to fetch:',
      `  ${ABSENT} ${'1'.repeat(40)} 1`,
      'Configurations:',
      '',
    ].join('\n'))
    expect(stdout.endsWith('Dry run: no judgment was run, and nothing was written.\n')).toBe(true)
  })

  it('refuses a run while a selected case\'s clone is missing, naming it and the dry run, and judges the cases --case selects', async () => {
    writeDemo([cases.t1, cases.f1, cases.absent])
    const refused = await bench(RUN)
    expect(refused.code).toBe(2)
    expect(refused.stderr.endsWith(`Error: demo/suite.yaml: cases.2: no clone of ${ABSENT} at github.com/example/absent under --clones: ${FETCH_COMMAND}\n`)).toBe(true)
    expect(refused.fetch).not.toHaveBeenCalled()
    expect(existsSync(join(root, 'quorum-bench'))).toBe(false)

    const selected = await bench([
      ...RUN.slice(0, -1),
      '--case',
      't1',
      '--case',
      'f1',
      'demo',
    ])
    expect(selected.code).toBe(0)
    expect(selected.stderr).toContain('Suite demo (a panel suite): 2 of 3 cases, 1 true finding and 1 false one\nClones under clones: 2 of 2 cases ready\n')
    expect(lines()).toHaveLength(6)
  })

  it('refuses a run while a clone lacks a selected case\'s commit, naming it and the dry run', async () => {
    writeDemo([
      cases.t1,
      {
        ...cases.absent,
        repo: PROJECT,
        commit: '4'.repeat(40),
      },
    ])
    const { code, stderr } = await bench(RUN)
    expect(code).toBe(2)
    expect(stderr).toContain(`  ${PROJECT} ${'4'.repeat(40)} 1\n`)
    expect(stderr.endsWith(`Error: demo/suite.yaml: cases.1: the clone of ${PROJECT} lacks the commit ${'4'.repeat(40)}: ${FETCH_COMMAND}\n`)).toBe(true)
  })

  it('words a range case\'s missing commit as the commit or its parent, since a shallow clone may hold the one and lack the other', async () => {
    writeDemo([
      cases.t1,
      {
        ...cases.t1,
        id: 'r2',
        commit: '4'.repeat(40),
      },
    ])
    const { code, stderr } = await bench(RUN)
    expect(code).toBe(2)
    expect(stderr).toContain(`  ${PROJECT} ${'4'.repeat(40)} 2\n`)
    expect(stderr.endsWith(`Error: demo/suite.yaml: cases.1: the clone of ${PROJECT} lacks the commit ${'4'.repeat(40)} or its parent: ${FETCH_COMMAND}\n`)).toBe(true)
  })

  it('refuses a case whose profile a configuration does not run, naming the case and the configuration', async () => {
    writeFileSync(join(root, 'b.yaml'), config('m2', 'profiles:\n  code-review: {}\n'))
    const { code, stdout, stderr, fetch } = await bench([
      'bench',
      '-c',
      'a.yaml',
      '-c',
      'b.yaml',
      '--clones',
      'clones',
      'demo',
    ])
    expect([code, stdout, stderr]).toEqual([
      2,
      '',
      [
        'Error: demo/suite.yaml: cases.0.finding.profile: names the profile "security", which configuration 2 (b.yaml) does not run',
        'demo/suite.yaml: cases.1.finding.profile: names the profile "security", which configuration 2 (b.yaml) does not run',
        '',
      ].join('\n'),
    ])
    expect(fetch).not.toHaveBeenCalled()
    expect(existsSync(join(root, 'quorum-bench'))).toBe(false)
  })

  it('names a configuration of no file as the progress lines do, by its number alone', async () => {
    const team = (entry: object): object => ({
      ...entry,
      finding: { ...(entry as { finding: object }).finding, profile: 'code-review' },
    })
    writeDemo([
      team(cases.t1),
    ])
    const { code, stderr } = await bench([
      'bench',
      '--clones',
      'clones',
      '--dry-run',
      'demo',
    ], {
      env: { QUORUM_RESEARCH_MODEL: 'm', QUORUM_RESEARCH_CONTEXT_TOKENS: '131072' },
    })
    expect([code, stderr]).toEqual([2, 'Error: demo/suite.yaml: cases.0.finding.profile: names the profile "code-review", which configuration 1 does not run\n'])
  })

  it('refuses a configuration that names a repository document, which a panel suite does not read', async () => {
    writeFileSync(join(root, 'c.yaml'), config('m1', 'profiles:\n  security:\n    guidelines: [{repository: REVIEW.md}]\n'))
    const { code, stderr } = await bench([
      'bench',
      '-c',
      'c.yaml',
      '--clones',
      'clones',
      'demo',
    ])
    expect([code, stderr]).toEqual([2, 'Error: profiles.security.guidelines.0.repository: names a document of the repository, which a panel suite does not read: name the file with { file }\n'])
    expect(existsSync(join(root, 'quorum-bench'))).toBe(false)
  })

  it('refuses a configuration that turns related code on', async () => {
    writeFileSync(join(root, 'c.yaml'), config('m1', 'relatedCode: true\n'))
    const { code, stdout, stderr, fetch } = await bench([
      'bench',
      '-c',
      'c.yaml',
      '--clones',
      'clones',
      'demo',
    ])
    expect([code, stdout, stderr]).toEqual([
      2,
      '',
      'Error: relatedCode: is on in the configuration, and a panel suite\'s arms turn related code on and off themselves: turn it off in the configuration\n',
    ])
    expect(fetch).not.toHaveBeenCalled()
    expect(existsSync(join(root, 'quorum-bench'))).toBe(false)
  })

  it('writes a hostile --clones value inertly in the clones line', async () => {
    const hostile = `evil${String.fromCharCode(0x1B)}[2J\n::error::forged`
    const { code, stdout } = await bench([
      'bench',
      '-c',
      'a.yaml',
      '--clones',
      hostile,
      '--dry-run',
      'demo',
    ])
    expect(code).toBe(0)
    expect(stdout).toContain('Clones under evil<U+001B>[2J<U+000A>::error::forged: 0 of 2 cases ready; to fetch:\n')
    expect(stdout).not.toContain(String.fromCharCode(0x1B))
    expect(stdout.split('\n').some(line => line.startsWith('::'))).toBe(false)
  })

  it('refuses configurations that differ only in their research provider as one panel, and says why', async () => {
    const researched = (model: string): string => `providers:\n  local: {protocol: openai-compatible, baseUrl: "http://localhost:11434/v1", model: m1, contextTokens: 131072}\n  research: {protocol: openai-compatible, baseUrl: "http://localhost:11434/v1", model: ${model}, contextTokens: 131072}\nroles:\n  research: research\n  voter: local\n`
    writeFileSync(join(root, 'c.yaml'), researched('r1'))
    writeFileSync(join(root, 'd.yaml'), researched('r2'))
    const { code, stdout, stderr, fetch } = await bench([
      'bench',
      '-c',
      'c.yaml',
      '-c',
      'd.yaml',
      '--clones',
      'clones',
      'demo',
    ])
    expect([code, stdout, stderr]).toEqual([
      2,
      '',
      'Error: --config: d.yaml has the same panel as c.yaml: a panel suite runs no research, so the finder\'s settings do not count, and a QUORUM_* variable overrides every configuration alike\n',
    ])
    expect(fetch).not.toHaveBeenCalled()
    expect(existsSync(join(root, 'quorum-bench'))).toBe(false)
  })

  it('reads a case that cites a rule of a profile that requires one, and refuses one that cites none, with the estimate\'s words', async () => {
    writeFileSync(join(root, 'c.yaml'), config('m1', 'profiles:\n  best-practices: {}\n'))
    const cited = {
      ...cases.t1,
      id: 'bp',
      finding: {
        profile: 'best-practices',
        file: 'src/app.js',
        line: 7,
        category: 'error-handling',
        rule: 'io-errors',
        claim: 'The failure of the read is dropped, so a caller never learns the file was not read.',
      },
    }
    const DRY = [
      'bench',
      '-c',
      'c.yaml',
      '--clones',
      'clones',
      '--dry-run',
      'demo',
    ]
    writeDemo([cited])
    const ready = await bench(DRY)
    expect(ready.code).toBe(0)
    expect(ready.stdout).toContain('Clones under clones: 1 of 1 cases ready\n')
    expect(ready.stdout).toContain('     best-practices: panel m1 @ http://localhost:11434\n')

    const { rule: _cited, ...finding } = cited.finding
    writeDemo([
      { ...cited, finding },
    ])
    const refused = await bench(DRY)
    expect([refused.code, refused.stdout, refused.stderr]).toEqual([
      2,
      '',
      'Error: demo/suite.yaml: cases.0.finding: configuration 1 (c.yaml): "src/app.js":7 cites no rule, which the profile requires\n',
    ])
  })
})

describe('quorum bench --clones, a run', () => {
  it('judges every case in each of three arms, records a line per judgment with its arm, and writes the paired report', async () => {
    const { code, stdout, stderr } = await bench(RUN)
    expect(code).toBe(0)
    // The plan and the progress are on stderr, and stdout holds the report alone.
    expect(stderr.startsWith([
      'Suite demo (a panel suite): 2 of 2 cases, 1 true finding and 1 false one',
      'Clones under clones: 2 of 2 cases ready',
      'Configurations:',
      '  1. a.yaml',
      '     security: panel m1 @ http://localhost:11434',
      'Arms: off, off again, on',
      'Trials: 1',
      'Judgments: 6 planned, 0 recorded, 6 to run, at most 1 at a time',
      'Retrieval recall, with no model, at each configuration\'s budgets:',
      '  configuration 1 (a.yaml): 1 of 1 false case reached, 1 of 1 location; 0 refuted by no code, 0 in the change',
      'Run directory: quorum-bench/demo',
      '[1/6] ',
    ].join('\n'))).toBe(true)
    expect(stdout.startsWith('# quorum bench: demo\n')).toBe(true)
    const records = lines().map(line => JSON.parse(line) as { case: string, arm: string })
    expect(records.map(record => `${record.case} ${record.arm}`)).toEqual([
      't1 off',
      't1 off-again',
      't1 on',
      'f1 off',
      'f1 off-again',
      'f1 on',
    ])
    expect(JSON.parse(readFileSync(join(out(), 'run.json'), 'utf8'))).toMatchObject({ format: 2, kind: 'panel' })
    expect(stdout).toBe(readFileSync(join(out(), 'report.md'), 'utf8'))
    expect(stdout).toContain('- 1, off again against off, true findings: 0.0 points [-79.3, +79.3]; 0 lost, 0 gained, 1 tied; p = 1.0000, mid-p 1.0000')
    expect(JSON.parse(readFileSync(join(out(), 'report.json'), 'utf8'))).toMatchObject({ kind: 'panel', suite: 'demo' })
  })

  it('writes a configuration whose base name holds a line break inert, in the plan, the progress lines and the report', async () => {
    const lineBreak = String.fromCharCode(0x0A)
    writeFileSync(join(root, `two${lineBreak}.yaml`), config('m2'))
    const ran = await bench([
      'bench',
      '-c',
      'a.yaml',
      '-c',
      `two${lineBreak}.yaml`,
      '--clones',
      'clones',
      'demo',
    ])
    expect(ran.code).toBe(0)
    expect(ran.stderr).toContain('\n  2. two<U+000A>.yaml\n')
    expect(ran.stderr).toContain('\n  configuration 2 (two<U+000A>.yaml): 1 of 1 false case reached')
    expect(ran.stderr).toContain('[4/12] trial 1, case t1, configuration 2 (two<U+000A>.yaml), arm off: ')
    expect(ran.stdout).toContain('\n2. two<U+000A>.yaml\n')
    expect(ran.stdout).toContain('\n- configuration 2 (two<U+000A>.yaml), off, true kept: ')
    expect(ran.stderr).not.toContain(`two${lineBreak}`)
    expect(ran.stdout).not.toContain(`two${lineBreak}`)
  })

  it('judges each case in three arms, giving the votes of the on arm related code from the clone', async () => {
    const { code, stderr, fetch } = await bench(RUN)
    expect(code).toBe(0)
    expect(stderr).toMatch(new RegExp(`^\\[6/6\\] trial 1, case f1, configuration 1 \\(a\\.yaml\\), arm on: a false finding, kept by 3 of 3 lenses; ${DURATION}$`, 'm'))
    const records = recorded()
    expect(records.map(({ case: id, arm }) => `${id} ${arm}`)).toEqual([
      't1 off',
      't1 off-again',
      't1 on',
      'f1 off',
      'f1 off-again',
      'f1 on',
    ])
    // Both cited rows name clean, which src/lib.js defines and neither change touches, so each case's on verdict holds its definition.
    for (const { arm, result } of records) {
      const [verdict] = result.kept
      const asking = verdict.votes.filter(({ relatedCode }) => relatedCode !== undefined).map(({ angle }) => angle).toSorted()
      if (arm === 'on') {
        expect(verdict.relatedCode?.excerpts).toEqual([
          {
            file: 'src/lib.js',
            start: 1,
            end: 3,
            kind: 'definition',
            name: 'clean',
            bytes: expect.any(Number),
          },
        ])
        expect(asking).toEqual(['defenses', 'reachability'])
      } else {
        expect(verdict.relatedCode).toBeUndefined()
        expect(asking).toEqual([])
      }
    }
    // The requests: the votes of a judgment go together (one job at a time), three each in the order of the plan, and only the on arm's carry the block.
    const votes = votesSent(fetch)
    expect(votes).toHaveLength(18)
    const judgments = [0, 3, 6, 9, 12, 15].map(from => votes.slice(from, from + 3))
    expect(judgments.map(group => group.filter(body => body.includes('untrusted-related-code-N')).length)).toEqual([0, 0, 2, 0, 0, 2])
    // The off arms' votes are 8a's, digest for digest: those of off again are built alike, and the on arm's lens that does not ask sends the same request.
    for (const [off, again, on] of [
      judgments.slice(0, 3),
      judgments.slice(3),
    ]) {
      expect(again.toSorted()).toEqual(off.toSorted())
      expect(on.filter(body => off.includes(body))).toHaveLength(1)
    }
  })

  it('reports on against off, retrieval recall and the discards that quote related code, from the records of a run', async () => {
    const quoted = 'return name.replaceAll(\'..\', \'\')'
    // The panel keeps every finding it reads as it is and discards each whose vote holds related code, the lens that checks elsewhere quoting a row of it.
    const models = {
      m1: {
        decide: ({ system, user }: { readonly system: string, readonly user: string }) => user.includes('<untrusted-related-code-')
          ? {
              keep: false,
              reasoning: system.includes('Do existing checks elsewhere')
                ? `The code holds ${quoted}, which cleans the name.`
                : 'The code shows a check.',
            }
          : { keep: true, reasoning: 'r' },
      },
    }
    const { code, stdout } = await bench(RUN, { models })
    expect(code).toBe(0)
    const report = stdout.split('\n')
    expect(report).toContainEqual(expect.stringMatching(/^- 1, on against off, true findings: -100\.0 points \[-100\.0, \+\d+\.\d\]; 1 lost, 0 gained, 0 tied; p = 1\.0000, mid-p 0\.5000$/))
    expect(report).toContainEqual(expect.stringMatching(/^- 1, on against off, false findings: -100\.0 points \[-100\.0, \+\d+\.\d\]; 1 cleared, 0 newly kept, 0 tied; p = 1\.0000, mid-p 0\.5000$/))
    expect(report).toContainEqual(expect.stringMatching(/^- 1, on against off, false findings, given related code: -100\.0 points \[-100\.0, \+\d+\.\d\]; 1 cleared, 0 newly kept, 0 tied; p = 1\.0000, mid-p 0\.5000$/))
    expect(stdout).toContain('\n## Related code\n\nThe related code was picked by the rules ')
    expect(report).toContain('- 1, retrieval recall: 1 of 1 false case, 1 of 1 location; 0 refuted by no code, 0 in the change')
    expect(report).toContain('- 1, given related code: 2 of 2 cases, 1 true and 1 false')
    expect(report).toContain('- 1, discards that quote related code: 2 of 4 discards by a vote that was shown related code')
    // report.json holds each of those as a number, and none of the reasoning the stub wrote.
    const json = readFileSync(join(out(), 'report.json'), 'utf8')
    expect(JSON.parse(json)).toMatchObject({
      relatedRules: expect.stringMatching(/^[0-9a-f]{64}$/),
      configurations: [
        {
          relatedCode: {
            retrieval: {
              eligible: 1,
              reached: 1,
              locations: 1,
              reachedLocations: 1,
              noCode: 0,
              inChange: 0,
            },
            given: { cases: 2, trueCases: 1, falseCases: 1 },
            discards: { flagged: 4, quoting: 2 },
          },
        },
      ],
    })
    expect(json).not.toContain('which cleans the name')
    expect(json).not.toContain(quoted)
  })

  it('keeps run.json\'s kind right after its format', async () => {
    await bench(RUN)
    expect(Object.keys(JSON.parse(readFileSync(join(out(), 'run.json'), 'utf8'))).slice(0, 3)).toEqual(['format', 'kind', 'quorum'])
  })

  it('prints a progress line per judgment: the arm, the label and the verdict', async () => {
    const { code, stderr } = await bench([
      'bench',
      '-c',
      'b.yaml',
      '--clones',
      'clones',
      'demo',
    ])
    expect(code).toBe(0)
    expect(stderr).toMatch(new RegExp(`^\\[1/6\\] trial 1, case t1, configuration 1 \\(b\\.yaml\\), arm off: a true finding, discarded, kept by 0 of 3 lenses; ${DURATION}$`, 'm'))
    expect(stderr).toMatch(new RegExp(`^\\[2/6\\] trial 1, case t1, configuration 1 \\(b\\.yaml\\), arm off again: a true finding, discarded, kept by 0 of 3 lenses; ${DURATION}$`, 'm'))
    expect(stderr).toMatch(new RegExp(`^\\[3/6\\] trial 1, case t1, configuration 1 \\(b\\.yaml\\), arm on: a true finding, discarded, kept by 0 of 3 lenses; ${DURATION}$`, 'm'))
    expect(stderr).toMatch(new RegExp(`^\\[4/6\\] trial 1, case f1, configuration 1 \\(b\\.yaml\\), arm off: a false finding, discarded, kept by 0 of 3 lenses; ${DURATION}$`, 'm'))
    const kept = await bench([...RUN, '--out', 'again'])
    expect(kept.stderr).toMatch(new RegExp(`^\\[1/6\\] trial 1, case t1, configuration 1 \\(a\\.yaml\\), arm off: a true finding, kept by 3 of 3 lenses; ${DURATION}$`, 'm'))
    expect(kept.stderr).toMatch(new RegExp(`^\\[2/6\\] trial 1, case t1, configuration 1 \\(a\\.yaml\\), arm off again: a true finding, kept by 3 of 3 lenses; ${DURATION}$`, 'm'))
    expect(kept.stderr).toMatch(new RegExp(`^\\[3/6\\] trial 1, case t1, configuration 1 \\(a\\.yaml\\), arm on: a true finding, kept by 3 of 3 lenses; ${DURATION}$`, 'm'))
  })

  it('judges a case of a profile that extends security in its configuration', async () => {
    writeFileSync(join(root, 'c.yaml'), config('m1', 'profiles:\n  team:\n    extends: security\n'))
    const team = (entry: object): object => ({
      ...entry,
      finding: { ...(entry as { finding: object }).finding, profile: 'team' },
    })
    writeDemo([
      team(cases.t1),
      team(cases.f1),
    ])
    const { code, stdout, stderr } = await bench([
      'bench',
      '-c',
      'c.yaml',
      '--clones',
      'clones',
      'demo',
    ])
    expect(code).toBe(0)
    expect(stderr).toContain('     team: panel m1 @ http://localhost:11434\n')
    expect(stdout).toContain('- 1, off again against off, true findings:')
    const profiles = lines().map(line => Object.keys((JSON.parse(line) as { result: { meta: { profiles: object } } }).result.meta.profiles))
    expect(profiles).toEqual([
      ['team'],
      ['team'],
      ['team'],
      ['team'],
      ['team'],
      ['team'],
    ])
    // The inherited lenses ask for related code, so the votes of the on arm carry it.
    const given = lines().map(line => JSON.parse(line) as { arm: string, result: { kept: Array<{ relatedCode?: unknown }> } })
    expect(given.map(({ arm, result }) => [arm, result.kept[0].relatedCode !== undefined])).toEqual([
      ['off', false],
      ['off-again', false],
      ['on', true],
      ['off', false],
      ['off-again', false],
      ['on', true],
    ])
  })

  it('resumes: the same command judges nothing more, and more trials add to the run', async () => {
    await bench(RUN)
    const again = await bench(RUN)
    expect(again.code).toBe(0)
    expect(again.fetch).not.toHaveBeenCalled()
    expect(again.stderr).toContain('Judgments: 6 planned, 6 recorded, 0 to run, at most 1 at a time\n')
    const more = await bench([
      ...RUN.slice(0, -1),
      '--trials',
      '2',
      'demo',
    ])
    expect(more.code).toBe(0)
    expect(lines()).toHaveLength(12)
  })

  it('runs again the judgments that came back incomplete with --retry-incomplete', async () => {
    // The second vote of the run is refused, so the first judgment records a gap, and the next ones are whole.
    const refuseSecondVote = (fetch: ReturnType<typeof stubModels>): void => {
      const answer = fetch.getMockImplementation() as (url: unknown, init: { body: string }) => Promise<Response>
      let votes = 0
      fetch.mockImplementation(async (url: unknown, init: { body: string }) => {
        votes += 1
        return votes === 2
          ? jsonReply({
              error: { message: 'refused' },
            }, 400)
          : answer(url, init)
      })
    }
    const first = await bench(RUN, { onFetch: refuseSecondVote })
    expect(first.code).toBe(0)
    expect(first.stderr).toMatch(new RegExp(`^\\[1/6\\] trial 1, case t1, configuration 1 \\(a\\.yaml\\), arm off: a true finding, kept by 2 of 3 lenses; 1 gap; ${DURATION}$`, 'm'))
    expect(lines()).toHaveLength(6)
    expect((await bench([...RUN, '--retry-incomplete', '--dry-run'])).stdout).toContain('Judgments: 6 planned, 6 recorded, 1 to run (1 of them again), at most 1 at a time\n')
    const retried = await bench([...RUN, '--retry-incomplete'])
    expect(retried.code).toBe(0)
    expect(lines()).toHaveLength(7)
    expect(retried.stderr).toMatch(new RegExp(`^\\[1/1\\] trial 1, case t1, configuration 1 \\(a\\.yaml\\), arm off: a true finding, kept by 3 of 3 lenses; ${DURATION}$`, 'm'))
  })

  it('drops a last line a stopped run cut short, says so, and runs that judgment again', async () => {
    await bench(RUN)
    const results = join(out(), 'results.jsonl')
    truncateSync(results, statSync(results).size - 10)
    const { code, stderr } = await bench(RUN)
    expect(code).toBe(0)
    expect(stderr).toContain('warning: results.jsonl: its last line was cut short, as a stopped run leaves it: that judgment runs again\n')
    expect(stderr).toContain('Judgments: 6 planned, 5 recorded, 1 to run, at most 1 at a time\n')
    expect(lines()).toHaveLength(6)
    for (const line of lines()) expect(() => JSON.parse(line)).not.toThrow()
  })

  it('writes the reports of what is recorded with --report-only, reading no clone and needing no --clones', async () => {
    await bench(RUN)
    const results = join(out(), 'results.jsonl')
    const kept = readFileSync(results, 'utf8')
    for (const argv of [
      [
        'bench',
        '-c',
        'a.yaml',
        '--report-only',
        'demo',
      ],
      [
        'bench',
        '-c',
        'a.yaml',
        '--clones',
        'nowhere',
        '--report-only',
        'demo',
      ],
    ]) {
      const { code, stdout, stderr, fetch } = await bench(argv)
      expect(code).toBe(0)
      expect(fetch).not.toHaveBeenCalled()
      expect(stderr).not.toContain('Clones under')
      expect(stderr).toContain('Judgments: 6 planned, 6 recorded, 0 to run, at most 1 at a time\n')
      expect(stdout).toBe(readFileSync(join(out(), 'report.md'), 'utf8'))
      expect(readFileSync(results, 'utf8')).toBe(kept)
    }
    truncateSync(results, statSync(results).size - 10)
    const cut = await bench([
      'bench',
      '-c',
      'a.yaml',
      '--report-only',
      'demo',
    ])
    expect(cut.code).toBe(0)
    expect(cut.stderr).toContain('warning: results.jsonl: its last line was cut short, as a stopped run leaves it: that judgment runs again\n')
    expect(cut.stderr).toContain('Judgments: 6 planned, 5 recorded, 0 to run, at most 1 at a time\n')
    expect(cut.stdout).toContain('| 1 | off | 2 of 2 |')
    expect(cut.stdout).toContain('| 1 | off again | 2 of 2 |')
    expect(cut.stdout).toContain('| 1 | on | 1 of 2 |')
  })

  it('refuses --report-only where --out holds no run, writing nothing', async () => {
    const { code, stderr } = await bench([
      'bench',
      '-c',
      'a.yaml',
      '--report-only',
      'demo',
    ])
    expect([code, stderr]).toEqual([2, 'Error: --out: holds no run, so --report-only has nothing to report\n'])
    expect(existsSync(join(root, 'quorum-bench'))).toBe(false)
  })

  it('stops starting judgments at --max-run-tokens, writes the reports, and exits 4', async () => {
    const capped = await bench([
      ...RUN.slice(0, -1),
      '--max-run-tokens',
      '1',
      'demo',
    ])
    expect(capped.code).toBe(4)
    expect(lines()).toHaveLength(1)
    expect(capped.stderr).toMatch(/^--max-run-tokens: the run reached its cap of 1 tokens \(it spent \d+\), so 5 judgment\(s\) were not run; the next run runs them$/m)
    expect(capped.stdout).toBe(readFileSync(join(out(), 'report.md'), 'utf8'))
    const next = await bench(RUN)
    expect(next.code).toBe(0)
    expect(lines()).toHaveLength(6)
    expect(next.stderr).not.toContain('--max-run-tokens')
  })

  it('exits 4 when a judgment failed, records the others, and runs the failed one on the next run', async () => {
    const failed = await bench(RUN, {
      models: {
        m1: { status: 500 },
      },
    })
    expect(failed.code).toBe(4)
    expect(lines()).toHaveLength(0)
    expect(failed.stderr).toMatch(/^\[1\/6\] trial 1, case t1, configuration 1 \(a\.yaml\), arm off: failed: /m)
    expect(failed.stderr).toMatch(/^\[1\/6\] trial 1, case t1, configuration 1 \(a\.yaml\), arm off: failed: local: 3 calls in a row failed \(http 500\): no more calls go to it in this review: lower concurrency or wait\nlocal: HTTP 500: .*\n\[2\/6\]/m)
    expect(failed.stdout).toBe(readFileSync(join(out(), 'report.md'), 'utf8'))
    const next = await bench(RUN)
    expect(next.code).toBe(0)
    expect(lines()).toHaveLength(6)
  })

  it('exits 130 on an interrupt, keeping the records and writing the reports', async () => {
    const controller = new AbortController()
    const { code, stderr } = await bench(RUN, {
      signal: controller.signal,
      onStderr: (text) => {
        if (text.startsWith('[1/6]')) controller.abort()
      },
    })
    expect(code).toBe(130)
    expect(stderr.endsWith('interrupted\n')).toBe(true)
    expect(lines()).toHaveLength(1)
    expect(existsSync(join(out(), 'report.md'))).toBe(true)
  })

  it('exits 130, calling no model and writing nothing, when the signal was aborted before the run began', async () => {
    const controller = new AbortController()
    controller.abort()
    const { code, stderr, fetch } = await bench(RUN, { signal: controller.signal })
    expect(code).toBe(130)
    expect(stderr.endsWith('interrupted\n')).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
    expect(existsSync(join(root, 'quorum-bench'))).toBe(false)
  })
})

describe('quorum bench --clones, the two kinds of suite', () => {
  it('refuses --clones for a patch suite, a panel suite without it, and an empty value', async () => {
    writeSuite(join(root, 'patch'), { ...SUITE, name: 'patched' })
    const patch = await bench([
      'bench',
      '-c',
      'a.yaml',
      '--clones',
      'clones',
      'patch',
    ])
    expect([patch.code, patch.stderr]).toEqual([2, 'Error: --clones: is for a panel suite, and patched is a patch suite\n'])
    const missing = await bench(['bench', '-c', 'a.yaml', 'demo'])
    expect([missing.code, missing.stderr]).toEqual([2, 'Error: --clones: a panel suite reads its cases from clones: name the directory that holds them\n'])
    const empty = await bench([
      'bench',
      '-c',
      'a.yaml',
      '--clones',
      '',
      'demo',
    ])
    expect([empty.code, empty.stderr]).toEqual([2, `Error: --clones: must name a directory\n${BENCH_USAGE}`])
    for (const { fetch } of [patch, missing, empty]) expect(fetch).not.toHaveBeenCalled()
    expect(existsSync(join(root, 'quorum-bench'))).toBe(false)
  })

  it('refuses a patch run\'s directory for a panel suite, and a panel run\'s for a patch suite', async () => {
    writeSuite(join(root, 'patch'), { ...SUITE, name: 'patched' })
    const patchModels = {
      m1: {
        findings: [EXEC_FINDING],
      },
    }
    expect((await bench([
      'bench',
      '-c',
      'a.yaml',
      '--out',
      'shared',
      'patch',
    ], { models: patchModels })).code).toBe(0)
    const panel = await bench([
      ...RUN.slice(0, -1),
      '--out',
      'shared',
      'demo',
    ])
    expect([panel.code, panel.stderr]).toEqual([2, 'Error: run.json: is a run of a patch suite, and demo is a panel suite: name a new --out\n'])
    expect(panel.fetch).not.toHaveBeenCalled()

    expect((await bench([
      ...RUN.slice(0, -1),
      '--out',
      'other',
      'demo',
    ])).code).toBe(0)
    const patch = await bench([
      'bench',
      '-c',
      'a.yaml',
      '--out',
      'other',
      'patch',
    ], { models: patchModels })
    expect([patch.code, patch.stderr]).toEqual([2, 'Error: run.json: is a run of a panel suite, and patched is a patch suite: name a new --out\n'])
    expect(patch.fetch).not.toHaveBeenCalled()
    expect(readdirSync(join(root, 'other')).toSorted()).toEqual([
      'report.json',
      'report.md',
      'results.jsonl',
      'run.json',
    ])
  })

  it('prints the usage of --clones with --help', async () => {
    const { code, stdout } = await bench(['bench', '--help'])
    expect(code).toBe(0)
    expect(stdout).toContain('      --case <id>           Run only this case; repeat it to run several\n      --clones <dir>        Read a panel suite\'s cases from the clones under <dir>\n')
  })
})

describe('quorum bench --clones, a directory of clones that is not there', () => {
  it('lists every case to fetch in a dry run, from a directory that does not exist', async () => {
    mkdirSync(join(root, 'empty'))
    const { code, stdout } = await bench([
      'bench',
      '-c',
      'a.yaml',
      '--clones',
      'empty',
      '--dry-run',
      'demo',
    ])
    expect(code).toBe(0)
    expect(stdout).toContain(`Clones under empty: 0 of 2 cases ready; to fetch:\n  ${PROJECT} ${origin.commits.child} 2\n`)
  })
})
