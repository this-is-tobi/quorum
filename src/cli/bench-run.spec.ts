import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fingerprint } from '../bench/fingerprint.ts'
import { parseJudgment, parseRecord, recordLine, configurationLabel as recordsLabel, RUN_FORMAT } from '../bench/records.ts'
import type { RunFile } from '../bench/records.ts'
import { createRun, RUN_FILE } from '../bench/run-dir.ts'
import type { RunState } from '../bench/run-dir.ts'
import type { RunReviewsOutcome } from '../bench/runner.ts'
import { ConfigError, ProviderDownError } from '../core/errors.ts'
import type { ConfigIssue } from '../core/errors.ts'
import { inertLine } from '../core/sanitize.ts'
import { VERSION } from '../core/version.ts'
import { judgment, record, RUN_SUITE } from '../testing/bench.ts'
import { harness } from '../testing/cli.ts'
import { checkRun, configurationLabel, failedLines, loadConfigurations, readRunScores, runSteps, UNKNOWN_CASE, writeLines } from './bench-run.ts'
import type { BenchOptions, RunCheck } from './bench-run.ts'

const config = (model: string): string => `providers:\n  local: {protocol: openai-compatible, baseUrl: "http://localhost:11434/v1", model: ${model}, contextTokens: 131072}\n`
const SUITE = {
  name: 'demo',
  reviewHash: RUN_SUITE.reviewHash,
  scoringHash: RUN_SUITE.scoringHash,
}
/** What a run says of a configuration it refuses: its `{ repository }` document, and its related code turned on. */
const REFUSALS = { repository: 'names a document', related: 'turns related code on' }
const SALT = 'a'.repeat(64)
const FINGERPRINT = 'f'.repeat(64)
const TORN = 'warning: results.jsonl: its last line was cut short'
const CLEAN: RunReviewsOutcome = {
  recorded: 1,
  failed: 0,
  notRun: 0,
  spent: 0,
  interrupted: false,
}

let root = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'quorum-bench-run-'))
  writeFileSync(join(root, 'a.yaml'), config('m1'))
  writeFileSync(join(root, 'b.yaml'), config('m2'))
  writeFileSync(join(root, 'c.yaml'), config('m1'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

/** The options of a bench run of `demo` with the configurations of `configs`, `fields` laid over them. */
function options(configs: readonly string[] = ['a.yaml', 'b.yaml'], fields: Partial<BenchOptions> = {}): BenchOptions {
  return {
    suite: 'demo',
    configs,
    profiles: undefined,
    trials: undefined,
    cases: [],
    jobs: 1,
    maxRunTokens: undefined,
    out: undefined,
    clones: undefined,
    retryIncomplete: false,
    reportOnly: false,
    dryRun: false,
    ...fields,
  }
}

const out = (): string => join(root, 'quorum-bench', 'demo')

/** The issues `run` is refused with. */
async function refusedWith(run: Promise<unknown>): Promise<readonly ConfigIssue[]> {
  try {
    await run
  } catch (error) {
    if (error instanceof ConfigError) return error.issues
    throw error
  }
  throw new Error('the run was not refused')
}

/** A run checked as `checkRun` leaves it, its run file holding `fields` over a one-configuration run of `demo`. */
function runCheck(state: RunState['kind'] = 'none', fields: Partial<RunFile> = {}): RunCheck {
  const runFile: RunFile = {
    format: RUN_FORMAT,
    quorum: VERSION,
    suite: RUN_SUITE,
    salt: SALT,
    configurations: [
      {
        path: null,
        fingerprint: FINGERPRINT,
      },
    ],
    ...fields,
  }
  return {
    directory: 'quorum-bench/demo',
    out: out(),
    state: state === 'run'
      ? { kind: 'run', run: runFile }
      : { kind: state },
    runFile,
  }
}

describe('loadConfigurations', () => {
  it('refuses a configuration that names a repository document, and one that turns related code on, each in the words it is given', async () => {
    const { io } = harness({ cwd: root })
    writeFileSync(join(root, 'document.yaml'), `${config('m1')}profiles:\n  security:\n    guidelines: [{repository: REVIEW.md}]\n`)
    writeFileSync(join(root, 'related.yaml'), `${config('m1')}relatedCode: true\n`)

    expect(await refusedWith(loadConfigurations(io, options(['a.yaml', 'document.yaml']), REFUSALS))).toEqual([
      { path: 'profiles.security.guidelines.0.repository', message: 'names a document' },
    ])
    expect(await refusedWith(loadConfigurations(io, options(['a.yaml', 'related.yaml']), REFUSALS))).toEqual([
      { path: 'relatedCode', message: 'turns related code on' },
    ])
    const loaded = await loadConfigurations(io, options(['a.yaml', 'b.yaml']), REFUSALS)
    expect(loaded.map(({ path }) => path)).toEqual(['a.yaml', 'b.yaml'])
  })
})

describe('checkRun', () => {
  it('checks a run of either kind through one chain, and refuses a duplicate in each kind\'s words', async () => {
    const { io } = harness({ cwd: root })
    const loaded = await loadConfigurations(io, options(), REFUSALS)

    const patch = await checkRun(io, options(), SUITE, loaded, 'patch')
    const { salt } = patch.runFile
    expect(patch).toMatchObject({
      directory: 'quorum-bench/demo',
      out: out(),
      state: { kind: 'none' },
    })
    expect(patch.runFile).toEqual({
      format: RUN_FORMAT,
      quorum: VERSION,
      suite: { ...SUITE, firstScoringHash: SUITE.scoringHash },
      salt,
      configurations: loaded.map(({ path, config: resolved }) => ({
        path: path ?? null,
        fingerprint: fingerprint(resolved, salt),
      })),
    })
    expect(Object.keys(patch.runFile)).toEqual([
      'format',
      'quorum',
      'suite',
      'salt',
      'configurations',
    ])

    const panel = await checkRun(io, options(), SUITE, loaded, 'panel')
    expect(panel.runFile.configurations).toEqual(loaded.map(({ path, config: resolved }) => ({
      path: path ?? null,
      fingerprint: fingerprint(resolved, panel.runFile.salt, 'panel'),
    })))
    expect(Object.keys(panel.runFile)).toEqual([
      'format',
      'kind',
      'quorum',
      'suite',
      'salt',
      'configurations',
    ])
    expect(panel.runFile.kind).toBe('panel')
    expect(panel.runFile.configurations[0].fingerprint).not.toBe(patch.runFile.configurations[0].fingerprint)

    const twins = await loadConfigurations(io, options(['a.yaml', 'c.yaml']), REFUSALS)
    expect(await refusedWith(checkRun(io, options(), SUITE, twins, 'patch'))).toEqual([
      {
        path: '--config',
        message: 'c.yaml resolves to the same settings as a.yaml: a QUORUM_* variable overrides every configuration alike',
      },
    ])
    expect(await refusedWith(checkRun(io, options(), SUITE, twins, 'panel', (name, earlier) => `${name} is the panel of ${earlier}`))).toEqual([
      {
        path: '--config',
        message: 'c.yaml is the panel of a.yaml',
      },
    ])
    expect(existsSync(join(root, 'quorum-bench'))).toBe(false)
  })

  it('resumes a run under its own salt, and refuses a directory that is another run or holds none to report', async () => {
    const { io } = harness({ cwd: root })
    const loaded = await loadConfigurations(io, options(), REFUSALS)
    const first = await checkRun(io, options(), SUITE, loaded, 'patch')
    await createRun(first.out, first.runFile)

    const again = await checkRun(io, options(), { ...SUITE, scoringHash: `sha256:${'3'.repeat(64)}` }, loaded, 'patch')
    expect(again.state.kind).toBe('run')
    expect(again.runFile.salt).toBe(first.runFile.salt)
    expect(again.runFile.suite).toEqual({
      ...SUITE,
      scoringHash: `sha256:${'3'.repeat(64)}`,
      firstScoringHash: SUITE.scoringHash,
    })
    expect(again.runFile.configurations).toEqual(first.runFile.configurations)

    expect(await refusedWith(checkRun(io, options(), SUITE, loaded, 'panel'))).toEqual([
      {
        path: RUN_FILE,
        message: 'is a run of a patch suite, and demo is a panel suite: name a new --out',
      },
    ])
    expect(await refusedWith(checkRun(io, options(['a.yaml', 'b.yaml'], { out: 'quorum-bench/demo' }), { ...SUITE, name: 'other' }, loaded, 'patch'))).toEqual([
      {
        path: RUN_FILE,
        message: 'is a run of the suite demo, not other: name a new --out',
      },
    ])

    const elsewhere = options(['a.yaml', 'b.yaml'], { out: 'runs/other', reportOnly: true })
    expect(await refusedWith(checkRun(io, elsewhere, SUITE, loaded, 'patch'))).toEqual([
      {
        path: '--out',
        message: 'holds no run, so --report-only has nothing to report',
      },
    ])
    expect(existsSync(join(root, 'runs'))).toBe(false)
    expect((await checkRun(io, options(['a.yaml', 'b.yaml'], { out: 'runs/other' }), SUITE, loaded, 'patch')).directory).toBe('runs/other')
  })
})

describe('readRunScores', () => {
  /** Write `lines` to the results of the run being checked, as given. */
  function writeResults(...lines: string[]): void {
    mkdirSync(out(), { recursive: true })
    writeFileSync(join(out(), 'results.jsonl'), lines.join(''))
  }

  it('reads each kind\'s records through one reader, warning of a torn line in its words', async () => {
    const { io, stderr } = harness({ cwd: root })
    const kept: string[] = []
    const reviews = {
      parse: parseRecord,
      keep: (entry: { case: string }) => {
        if (entry.case !== 'exec') return UNKNOWN_CASE
        kept.push(entry.case)
        return undefined
      },
      torn: TORN,
    }

    expect(await readRunScores(io, runCheck('none'), reviews)).toEqual({ validBytes: 0, bytes: 0 })
    expect(await readRunScores(io, runCheck('empty'), reviews)).toEqual({ validBytes: 0, bytes: 0 })
    expect([
      kept,
      stderr(),
    ]).toEqual([[], ''])

    const whole = recordLine(record({ fingerprint: FINGERPRINT }))
    writeResults(whole, whole)
    expect(await readRunScores(io, runCheck('run'), reviews)).toEqual({ validBytes: Buffer.byteLength(whole) * 2, bytes: Buffer.byteLength(whole) * 2 })
    expect([
      kept,
      stderr(),
    ]).toEqual([
      ['exec', 'exec'],
      '',
    ])

    const judged = recordLine(judgment({ fingerprint: FINGERPRINT }))
    writeResults(judged, judged, '{"fingerprint":"ff')
    const arms: string[] = []
    const read = await readRunScores(io, runCheck('run'), {
      parse: parseJudgment,
      keep: (entry) => {
        arms.push(`${entry.case} ${entry.arm}`)
        return undefined
      },
      torn: 'warning: results.jsonl: cut short, as a judgment\'s',
    })
    expect(read).toEqual({ validBytes: Buffer.byteLength(judged) * 2, bytes: Buffer.byteLength(judged) * 2 + '{"fingerprint":"ff'.length })
    expect(arms).toEqual(['t1 off', 't1 off'])
    expect(stderr()).toBe('warning: results.jsonl: cut short, as a judgment\'s\n')
  })

  it('refuses a record of a configuration the run does not have, a case the kind\'s check names, or the other kind', async () => {
    const { io } = harness({ cwd: root })
    const read = <R extends { readonly fingerprint: string, readonly case: string }>(parse: (line: string) => R | undefined, keep: (entry: R) => string | undefined): Promise<unknown> => readRunScores(io, runCheck('run'), { parse, keep, torn: TORN })

    writeResults(recordLine(record({
      fingerprint: 'e'.repeat(64),
    })))
    expect(await refusedWith(read(parseRecord, () => undefined))).toEqual([
      {
        path: 'results.jsonl',
        message: 'line 1 names a configuration this run does not have',
      },
    ])

    writeResults(recordLine(record({ fingerprint: FINGERPRINT })), recordLine(record({ fingerprint: FINGERPRINT, case: 'sql' })))
    const unknown = vi.fn((entry: { case: string }) => entry.case === 'sql'
      ? UNKNOWN_CASE
      : undefined)
    expect(await refusedWith(read(parseRecord, unknown))).toEqual([
      {
        path: 'results.jsonl',
        message: 'line 2 names a case the suite does not have',
      },
    ])
    expect(unknown).toHaveBeenCalledTimes(2)

    expect(await refusedWith(read(parseJudgment, () => undefined))).toEqual([
      {
        path: 'results.jsonl',
        message: 'line 1 is not a record of this run',
      },
    ])
  })
})

describe('runSteps', () => {
  /** The steps of a run whose every part is a spy, the order of their calls in `calls`. */
  function stepsOf(run: RunCheck, calls: string[], outcome: RunReviewsOutcome = CLEAN) {
    return {
      run,
      warnings: ['warning: configuration 1: a warning'],
      plan: ['The plan'],
      dryRun: 'Dry run: no review was run, and nothing was written.',
      noun: 'review' as const,
      refuse: () => {
        calls.push('refuse')
      },
      execute: async () => {
        calls.push('execute')
        return outcome
      },
      reports: async () => {
        calls.push('reports')
      },
    }
  }

  it('prints the warnings and the plan, stops at a dry run or an interrupt, and runs the reviews then the reports otherwise', async () => {
    const calls: string[] = []
    const dry = harness({ cwd: root })
    expect(await runSteps(dry.io, options(['a.yaml'], { dryRun: true }), stepsOf(runCheck(), calls))).toBe(0)
    expect([
      dry.stdout(),
      dry.stderr(),
      calls,
    ]).toEqual([
      'The plan\nDry run: no review was run, and nothing was written.\n',
      'warning: configuration 1: a warning\n',
      [],
    ])

    const aborted = harness({
      cwd: root,
      signal: AbortSignal.abort(),
    })
    expect(await runSteps(aborted.io, options(['a.yaml'], { reportOnly: true }), stepsOf(runCheck('run'), calls))).toBe(130)
    expect([
      aborted.stdout(),
      aborted.stderr(),
      calls,
    ]).toEqual(['', 'warning: configuration 1: a warning\nThe plan\ninterrupted\n', []])

    const run = harness({ cwd: root })
    expect(await runSteps(run.io, options(['a.yaml']), stepsOf(runCheck(), calls))).toBe(0)
    expect([
      run.stdout(),
      run.stderr(),
      calls,
    ]).toEqual([
      '',
      'warning: configuration 1: a warning\nThe plan\n',
      ['refuse', 'execute', 'reports'],
    ])

    const failed = harness({ cwd: root })
    const failing = { ...CLEAN, failed: 2 }
    expect(await runSteps(failed.io, options(['a.yaml']), stepsOf(runCheck(), [], failing))).toBe(4)
    const capped = harness({ cwd: root })
    expect(await runSteps(capped.io, options(['a.yaml'], { maxRunTokens: 10 }), {
      ...stepsOf(runCheck(), []),
      noun: 'judgment',
      execute: async () => ({ ...CLEAN, notRun: 3, spent: 12 }),
    })).toBe(4)
    expect(capped.stderr()).toContain('--max-run-tokens: the run reached its cap of 10 tokens (it spent 12), so 3 judgment(s) were not run; the next run runs them\n')
    expect(existsSync(out())).toBe(false)
  })

  it('writes run.json again and the reports of a report-only run, which runs and refuses nothing', async () => {
    const calls: string[] = []
    const rescored = `sha256:${'4'.repeat(64)}`
    const recorded = runCheck('run')
    await createRun(out(), recorded.runFile)
    const target: RunCheck = {
      ...recorded,
      runFile: {
        ...recorded.runFile,
        suite: { ...RUN_SUITE, scoringHash: rescored },
      },
    }
    const { io, stdout } = harness({ cwd: root })

    expect(await runSteps(io, options(['a.yaml'], { reportOnly: true }), stepsOf(target, calls))).toBe(0)
    expect(calls).toEqual(['reports'])
    expect(stdout()).toBe('')
    expect(JSON.parse(readFileSync(join(out(), RUN_FILE), 'utf8')).suite).toEqual({ ...RUN_SUITE, scoringHash: rescored })
  })

  it('refuses before the first review when the steps say so, and writes nothing', async () => {
    const calls: string[] = []
    const { io } = harness({ cwd: root })
    const steps = {
      ...stepsOf(runCheck(), calls),
      refuse: () => {
        throw new ConfigError([
          { path: 'demo/suite.yaml: cases.0.change', message: 'the clone lacks its commit' },
        ])
      },
    }
    expect(await refusedWith(runSteps(io, options(['a.yaml']), steps))).toEqual([
      { path: 'demo/suite.yaml: cases.0.change', message: 'the clone lacks its commit' },
    ])
    expect(calls).toEqual([])
    expect(existsSync(join(root, 'quorum-bench'))).toBe(false)
  })
})

describe('configurationLabel', () => {
  it('is the one the records name, which every progress line and issue of the bench uses', () => {
    expect(configurationLabel).toBe(recordsLabel)
    expect(configurationLabel(1, 'configs/b.yaml')).toBe('configuration 2 (b.yaml)')
  })
})

describe('failedLines', () => {
  it('writes the cause of a provider found down on a line of its own, and a cause that opens with :: inert', () => {
    const down = new ProviderDownError({
      providerId: 'local',
      kind: 'http',
      status: 500,
      count: 3,
      streak: true,
      cause: new Error('::set-output name=x::y'),
    })
    const cause = inertLine('::set-output name=x::y')
    const [first, ...rest] = failedLines(down)
    expect(first).toBe(`failed: ${down.message}`)
    expect(rest).toEqual([cause])
    expect(cause.startsWith('::')).toBe(false)
    const written: string[] = []
    writeLines({
      write: (text: string) => written.push(text),
    }, failedLines(down))
    expect(written).toEqual([`${first}\n`, `${cause}\n`])
  })
})
