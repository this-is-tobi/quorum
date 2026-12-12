import { describe, expect, it } from 'vitest'
import { RELATED_RULES_VERSION } from '../core/related.ts'
import { judgment, PANEL_SCORES, PANEL_SUITE, panelScore, RUN_SUITE } from '../testing/bench.ts'
import { LIB, onScore, onScoreWithNone } from '../testing/panel.ts'
import { independence } from './independence.ts'
import type { Arm, PanelCase } from './panel.ts'
import { buildPanelReport, judgmentScore, PAIRS, panelReportMarkdown } from './panel-report.ts'
import type { JudgmentScore, PanelReportInput } from './panel-report.ts'
import { judgmentKey } from './records.ts'
import { reportJson } from './report.ts'
import { wilson } from './stats.ts'

const NONE_RESOLVED = 'No comparison resolved, so no difference above is told from chance: a sign test needs at least 6 cases that differ, all one way, so more cases give it more to count, and more trials steady each case\'s score.'
const A = 'f'.repeat(64)
const B = 'b'.repeat(64)
const [TRUE_CASE, FALSE_CASE] = PANEL_SUITE.cases as unknown as PanelCase[]
const CASES: PanelCase[] = [
  { ...TRUE_CASE, id: 't1' },
  { ...TRUE_CASE, id: 't2' },
  { ...TRUE_CASE, id: 't3' },
  { ...FALSE_CASE, id: 'f1' },
  { ...FALSE_CASE, id: 'f2' },
]
const INPUT: PanelReportInput = {
  suite: RUN_SUITE,
  quorum: '0.0.0-test',
  cases: CASES,
  trials: 1,
  // The fixture's scores are those of the two arms that read no related code; the `on` arm's come with its own scores.
  arms: ['off', 'off-again'],
  configurations: [
    { path: 'a.yaml', fingerprint: A },
  ],
  scores: PANEL_SCORES,
}

/** The fixture's scores of one configuration, the fingerprint of `A` swapped for `fingerprint`, then `changes` laid over them. */
function scoresOf(fingerprint: string, changes: ReadonlyArray<readonly [string, number, Arm, JudgmentScore]> = []): Map<string, JudgmentScore> {
  const scores = new Map([...PANEL_SCORES].map(([key, score]) => [
    key.replace(A, fingerprint),
    score,
  ] as const))
  for (const [caseId, trial, arm, score] of changes) scores.set(judgmentKey(fingerprint, caseId, trial, arm), score)
  return scores
}

/** A judgment the panel left unreviewed: no verdict held, a gap in the review. */
function unreviewedScore(): JudgmentScore {
  return {
    ...panelScore(false, true),
    status: 'unreviewed',
    keptVotes: 0,
    incomplete: true,
    judged: [],
  }
}

describe('judgmentScore', () => {
  it('scores a record: its outcome, its latency, its tokens, and its cost when every call reported one', () => {
    const score = judgmentScore(judgment(), TRUE_CASE)
    expect(score).toMatchObject({
      status: 'kept',
      keptVotes: 1,
      totalVotes: 1,
      failedVotes: 0,
      incomplete: false,
      latencyMs: 900,
      tokens: 15,
      costUsd: 0.001,
    })
    expect(score.judged).toHaveLength(1)
    const withoutUsage = judgment()
    const { usage: _usage, ...rest } = withoutUsage
    const bare = judgmentScore({ ...rest, costComplete: false }, TRUE_CASE)
    expect(bare).not.toHaveProperty('tokens')
    expect(bare).not.toHaveProperty('costUsd')
    expect(judgmentScore({ ...rest, costComplete: true }, TRUE_CASE)).toHaveProperty('costUsd', 0)
  })
})

describe('buildPanelReport', () => {
  it('pairs off again against off, and on against off on every case and on the cases given related code', () => {
    expect(PAIRS).toEqual([
      { compared: 'off-again', reference: 'off' },
      { compared: 'on', reference: 'off' },
      { compared: 'on', reference: 'off', subset: 'given' },
    ])
  })

  it('scores each case per arm over its counted trials, an unreviewed trial left out', () => {
    const report = buildPanelReport({
      ...INPUT,
      trials: 2,
      scores: new Map([
        [
          judgmentKey(A, 't1', 1, 'off'),
          panelScore(true, true),
        ],
        [
          judgmentKey(A, 't1', 2, 'off'),
          unreviewedScore(),
        ],
        [
          judgmentKey(A, 't1', 3, 'off'),
          panelScore(false, true),
        ],
        [
          judgmentKey(A, 't2', 1, 'off'),
          unreviewedScore(),
        ],
        [
          judgmentKey(A, 'f1', 1, 'off-again'),
          panelScore(false, false),
        ],
      ]),
    })
    expect(report.cases[0]).toEqual({
      id: 't1',
      label: true,
      configurations: [
        {
          off: {
            recorded: 2,
            counted: 1,
            kept: 1,
            incomplete: 0.5,
            tokens: 100,
          },
          'off-again': null,
          on: null,
        },
      ],
    })
    expect(report.cases[1].configurations[0].off).toEqual({
      recorded: 1,
      counted: 0,
      kept: null,
      incomplete: 1,
      tokens: 100,
    })
    expect(report.cases[2].configurations[0]).toEqual({ off: null, 'off-again': null, on: null })
    expect(report.cases[3].configurations[0]['off-again']).toEqual({
      recorded: 1,
      counted: 1,
      kept: 0,
      incomplete: 0,
      tokens: 100,
    })
    const [off] = report.configurations[0].arms
    expect(off).toMatchObject({
      judgments: 3,
      planned: 10,
      unreviewed: 2,
      incomplete: 2,
    })
    expect(off.trueKept).toEqual({
      value: 1,
      ...wilson(1, 1),
      cases: 1,
    })
    expect(off.falseKept).toBeNull()
  })

  it('rates true kept and false kept per configuration and arm, each over its cases with its Wilson interval', () => {
    const report = buildPanelReport(INPUT)
    expect(report).toMatchObject({
      kind: 'panel',
      trueCases: 3,
      falseCases: 2,
      arms: ['off', 'off-again'],
    })
    const [off, again] = report.configurations[0].arms
    expect(report.configurations[0]).toMatchObject({ index: 1, path: 'a.yaml' })
    expect(off).toMatchObject({
      arm: 'off',
      judgments: 5,
      planned: 5,
      unreviewed: 0,
      incomplete: 0,
    })
    expect(off.trueKept).toEqual({
      value: 2 / 3,
      ...wilson(2 / 3, 3),
      cases: 3,
    })
    expect(off.falseKept).toEqual({
      value: 0.5,
      ...wilson(0.5, 2),
      cases: 2,
    })
    expect(again.arm).toBe('off-again')
    expect(again.trueKept).toEqual({
      value: 1 / 3,
      ...wilson(1 / 3, 3),
      cases: 3,
    })
    expect(again.falseKept).toEqual({
      value: 1,
      ...wilson(1, 2),
      cases: 2,
    })
    expect(off.tokens).toEqual({ median: 100, total: 500 })
    expect(off.latencyMs).toEqual({ p50: 1000, p95: 1000 })
    expect(off.costUsd).toBeCloseTo(0.005, 12)
  })

  it('pairs off again against off for each label: the difference, Newcombe\'s interval, the cases each way, p and mid-p', () => {
    const { paired } = buildPanelReport(INPUT)
    expect(paired).toHaveLength(2)
    expect(paired[0]).toMatchObject({
      configuration: 1,
      compared: 'off-again',
      reference: 'off',
      label: true,
      cases: 3,
      lower: 1,
      higher: 0,
      tied: 2,
      p: 1,
      midP: 0.5,
    })
    expect(paired[0].difference).toBeCloseTo(-1 / 3, 12)
    expect(paired[0].low).toBeCloseTo(-0.717775111924084, 12)
    expect(paired[0].high).toBeCloseTo(0.3158006844374914, 12)
    expect(paired[1]).toMatchObject({
      configuration: 1,
      label: false,
      cases: 2,
      difference: 0.5,
      lower: 0,
      higher: 1,
      tied: 1,
      p: 1,
      midP: 0.5,
    })
    expect(paired[1].low).toBeCloseTo(-0.2725727851131816, 12)
    expect(paired[1].high).toBeCloseTo(0.9054687942657693, 12)
  })

  it('compares each configuration with the reference, per arm, for true kept and false kept', () => {
    const report = buildPanelReport({
      ...INPUT,
      configurations: [
        ...INPUT.configurations,
        { path: 'b.yaml', fingerprint: B },
      ],
      scores: new Map([
        ...PANEL_SCORES,
        ...scoresOf(B, [
          [
            't3',
            1,
            'off',
            panelScore(true, true),
          ],
          [
            'f1',
            1,
            'off',
            panelScore(false, false),
          ],
        ]),
      ]),
    })
    expect(report.comparisons).toHaveLength(4)
    expect(report.comparisons.map(({ configuration, arm, measure }) => [configuration, arm, measure])).toEqual([
      [2, 'off', 'true-kept'],
      [2, 'off', 'false-kept'],
      [2, 'off-again', 'true-kept'],
      [2, 'off-again', 'false-kept'],
    ])
    expect(report.comparisons[0]).toMatchObject({
      configuration: 2,
      arm: 'off',
      measure: 'true-kept',
      better: 1,
      worse: 0,
      tied: 2,
      p: 1,
      resolved: false,
    })
    expect(report.comparisons[0].difference).toBeCloseTo(1 / 3, 12)
    expect(report.comparisons[1]).toMatchObject({
      measure: 'false-kept',
      better: 1,
      worse: 0,
      tied: 1,
      p: 1,
      resolved: false,
    })
    expect(report.comparisons[1].difference).toBeCloseTo(-0.5, 12)
    expect(report.comparisons[2]).toMatchObject({
      arm: 'off-again',
      measure: 'true-kept',
      better: 0,
      worse: 0,
      tied: 3,
      difference: 0,
    })
  })

  it('measures the lenses\' error correlation per configuration and arm, every finding of known truth', () => {
    const report = buildPanelReport(INPUT)
    const judgedIn = (arm: Arm) => CASES.flatMap(({ id }) => PANEL_SCORES.get(judgmentKey(A, id, 1, arm))?.judged ?? [])
    expect(report.independence).toEqual([
      {
        configuration: 1,
        arm: 'off',
        ...independence(judgedIn('off')),
      },
      {
        configuration: 1,
        arm: 'off-again',
        ...independence(judgedIn('off-again')),
      },
    ])
    expect(report.independence.map(({ findings }) => findings)).toEqual([5, 5])
    expect(report.independence[0]).toMatchObject({
      pairs: 3,
      meanPhi: 1,
      lenses: 3,
      effectiveVotes: 1,
    })
  })
})

describe('panelReportMarkdown', () => {
  it('writes report.md: the counts, the hashes, the per-arm table, the paired lines and the correlation, every line inert', () => {
    expect(panelReportMarkdown(buildPanelReport(INPUT))).toBe([
      '# quorum bench: demo',
      '',
      'quorum 0.0.0-test; a panel suite of 3 true findings and 2 false ones; trial 1; arms off and off again.',
      '',
      `Scored under the review hash sha256:${'1'.repeat(64)} and the scoring hash sha256:${'2'.repeat(64)}.`,
      '',
      'A judgment counts when it is recorded for one of these cases, trials and arms; one whose verdict is unreviewed is left out of its case\'s score. A case scores, per arm, the share of its counted trials that kept its finding. True kept is the mean over the true cases and false kept over the false ones, each with its 95% Wilson interval over the cases scored.',
      '',
      '## Configurations',
      '',
      '1. a.yaml',
      '',
      '| Configuration | Arm | Judgments | True kept | False kept | Unreviewed | Incomplete | Tokens per judgment, median / total | Latency, p50 / p95 | Cost |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
      '| 1 | off | 5 of 5 | 66.7% [20.8%, 93.9%] over 3 cases | 50.0% [9.5%, 90.5%] over 2 cases | 0 | 0 | 100 / 500 | 1.0s / 1.0s | $0.0050 |',
      '| 1 | off again | 5 of 5 | 33.3% [6.1%, 79.2%] over 3 cases | 100.0% [34.2%, 100.0%] over 2 cases | 0 | 0 | 100 / 500 | 1.0s / 1.0s | $0.0050 |',
      '',
      '## Paired arms',
      '',
      'Each line pairs two arms of one configuration on the cases both scored: the second\'s rate less the first\'s, in points, with its 95% interval (Newcombe\'s method 10, on the cases\' mean scores when a run holds several trials), the cases whose score fell, rose or tied, and the exact two-sided sign test over the cases that moved, with its mid-p. Off again against off judges each finding twice with nothing changed: its lines are the panel\'s own noise, the floor any effect must clear.',
      '',
      '- 1, off again against off, true findings: -33.3 points [-71.8, +31.6]; 1 lost, 0 gained, 2 tied; p = 1.0000, mid-p 0.5000',
      '- 1, off again against off, false findings: +50.0 points [-27.3, +90.5]; 0 cleared, 1 newly kept, 1 tied; p = 1.0000, mid-p 0.5000',
      '',
      '## Inter-voter error correlation',
      '',
      'Every finding of a panel suite is of known truth: a true case\'s finding is true and a false case\'s false. A lens errs when it discards a true finding or keeps a false one. The mean phi is the correlation of two lenses\' errors over the findings both voted on, a failed vote left out, averaged over the pairs whose errors both vary, per configuration and arm; k lenses whose errors correlate that much are worth k / (1 + (k - 1) x the mean phi) votes.',
      '',
      '- 1, off: mean phi 1.00 over 3 lens pairs and 5 findings; 1.00 effective votes of 3',
      '- 1, off again: mean phi 1.00 over 3 lens pairs and 5 findings; 1.00 effective votes of 3',
      '',
    ].join('\n'))
  })

  it('writes a line to every path and id inertly, and never a hidden character', () => {
    const escape = String.fromCharCode(0x1B)
    const path = `a${String.fromCharCode(0x0A)}b${escape}.yaml`
    const hostile = `t1${escape}[31m`
    const report = buildPanelReport({
      ...INPUT,
      cases: [
        { ...CASES[0], id: hostile },
        ...CASES.slice(1),
      ],
      configurations: [
        { path, fingerprint: A },
      ],
      scores: new Map([
        ...PANEL_SCORES,
        [
          judgmentKey(A, hostile, 1, 'off'),
          panelScore(true, true),
        ],
      ]),
    })
    const markdown = panelReportMarkdown(report)
    expect(markdown).toContain('\n1. a<U+000A>b<U+001B>.yaml\n')
    expect(markdown).not.toContain(escape)
    const json = reportJson(report)
    expect(json).not.toContain(escape)
    expect(json).toContain(`"id": "t1${String.fromCharCode(0x5C)}u001b[31m"`)
  })

  it('writes the singular counts, and trials 1 to n', () => {
    const markdown = panelReportMarkdown(buildPanelReport({
      ...INPUT,
      cases: [CASES[0], CASES[3]],
      trials: 3,
      arms: ['off'],
    }))
    expect(markdown).toContain('\nquorum 0.0.0-test; a panel suite of 1 true finding and 1 false one; trials 1 to 3; arm off.\n')
    expect(markdown).not.toContain('## Paired arms')
  })

  it('names the scoring hash a re-scored run began under, and nothing of it otherwise', () => {
    const first = `sha256:${'3'.repeat(64)}`
    const report = buildPanelReport({
      ...INPUT,
      suite: { ...RUN_SUITE, firstScoringHash: first },
    })
    expect(report.firstScoringHash).toBe(first)
    const markdown = panelReportMarkdown(report)
    expect(markdown).toContain([
      `Scored under the review hash ${RUN_SUITE.reviewHash} and the scoring hash ${RUN_SUITE.scoringHash}.`,
      '',
      `Re-scored: the run began under the scoring hash ${first}; its judgments, of the same findings, are scored here under the scoring hash above.`,
      '',
      'A judgment counts when',
    ].join('\n'))
    expect(markdown).not.toContain('its reviews')
    expect(markdown).not.toContain('same patches')
    expect(panelReportMarkdown(buildPanelReport(INPUT))).not.toContain('Re-scored')
  })

  it('writes the comparisons with the reference for two configurations or more, and says when none resolved', () => {
    const configurations = [
      ...INPUT.configurations,
      { path: 'b.yaml', fingerprint: B },
    ]
    const markdown = panelReportMarkdown(buildPanelReport({
      ...INPUT,
      configurations,
      scores: new Map([
        ...PANEL_SCORES,
        ...scoresOf(B, [
          [
            't3',
            1,
            'off',
            panelScore(true, true),
          ],
        ]),
      ]),
    }))
    expect(markdown).toContain([
      '1. a.yaml (reference)',
      '2. b.yaml',
      '',
    ].join('\n'))
    expect(markdown).toContain([
      '## Comparisons with the reference',
      '',
      'Each line pairs the cases both configurations scored and is its own exact sign test, so with several lines some can resolve by chance.',
      '',
      '- configuration 2 (b.yaml), off, true kept: +33.3 points; 1 better, 0 worse, 2 tied; p = 1.0000, unresolved',
      '- configuration 2 (b.yaml), off, false kept: 0.0 points; 0 better, 0 worse, 2 tied; p = 1.0000, unresolved',
      '- configuration 2 (b.yaml), off again, true kept: 0.0 points; 0 better, 0 worse, 3 tied; p = 1.0000, unresolved',
      '- configuration 2 (b.yaml), off again, false kept: 0.0 points; 0 better, 0 worse, 2 tied; p = 1.0000, unresolved',
      '',
      NONE_RESOLVED,
      '',
      '## Inter-voter error correlation',
    ].join('\n'))
    expect(markdown).toContain('\n- 2, off again: mean phi 1.00 over 3 lens pairs and 5 findings; 1.00 effective votes of 3\n')
    expect(panelReportMarkdown(buildPanelReport(INPUT))).not.toContain('## Comparisons with the reference')
  })

  it('names each comparison\'s configuration as its label', () => {
    const markdown = panelReportMarkdown(buildPanelReport({
      ...INPUT,
      arms: ['off'],
      configurations: [
        ...INPUT.configurations,
        { path: 'dir/second.yaml', fingerprint: B },
        {
          path: null,
          fingerprint: 'c'.repeat(64),
        },
      ],
      scores: new Map([
        ...PANEL_SCORES,
        ...scoresOf(B),
      ]),
    }))
    expect(markdown).toContain('\n- configuration 2 (second.yaml), off, true kept: 0.0 points; 0 better, 0 worse, 3 tied; p = 1.0000, unresolved\n')
    expect(markdown).toContain('\n- configuration 3, off, true kept: no case scored by both\n')
    expect(markdown).not.toMatch(/^- \d, off, /m)
  })

  it('writes the latency as durations', () => {
    const judged = (latencyMs: number): JudgmentScore => ({
      ...panelScore(true, true),
      latencyMs,
    })
    const markdown = panelReportMarkdown(buildPanelReport({
      ...INPUT,
      cases: [CASES[0]],
      trials: 2,
      arms: ['off'],
      configurations: [
        ...INPUT.configurations,
        { path: 'b.yaml', fingerprint: B },
      ],
      scores: new Map([
        [
          judgmentKey(A, 't1', 1, 'off'),
          judged(106400),
        ],
        [
          judgmentKey(A, 't1', 2, 'off'),
          judged(121900),
        ],
        [
          judgmentKey(B, 't1', 1, 'off'),
          judged(8400),
        ],
        [
          judgmentKey(B, 't1', 2, 'off'),
          judged(9900),
        ],
      ]),
    }))
    expect(markdown).toMatch(/^\| 1 \| off \| 2 of 2 \|.* \| 1m46s \/ 2m02s \| /m)
    expect(markdown).toMatch(/^\| 2 \| off \| 2 of 2 \|.* \| 8\.4s \/ 9\.9s \| /m)
    expect(markdown).not.toMatch(/\d s \//)
  })

  it('writes a resolved comparison and no sentence about none resolved', () => {
    const cases: PanelCase[] = Array.from({ length: 6 }, (_, index) => ({ ...TRUE_CASE, id: `t${index + 1}` }))
    const scores = new Map<string, JudgmentScore>()
    for (const { id } of cases) {
      scores.set(judgmentKey(A, id, 1, 'off'), panelScore(false, true))
      scores.set(judgmentKey(B, id, 1, 'off'), panelScore(true, true))
    }
    const markdown = panelReportMarkdown(buildPanelReport({
      ...INPUT,
      cases,
      arms: ['off'],
      configurations: [
        { path: 'a.yaml', fingerprint: A },
        { path: 'b.yaml', fingerprint: B },
      ],
      scores,
    }))
    expect(markdown).toContain('\n- configuration 2 (b.yaml), off, true kept: +100.0 points; 6 better, 0 worse, 0 tied; p = 0.0313, resolved\n')
    expect(markdown).toContain('\n- configuration 2 (b.yaml), off, false kept: no case scored by both\n')
    expect(markdown).not.toContain('No comparison resolved')
  })

  it('writes a noise floor whose cases all tied with an interval wider than 0', () => {
    const kept = new Map([
      [
        judgmentKey(A, 't1', 1, 'off'),
        panelScore(true, true),
      ],
      [
        judgmentKey(A, 't2', 1, 'off'),
        panelScore(true, true),
      ],
      [
        judgmentKey(A, 't1', 1, 'off-again'),
        panelScore(true, true),
      ],
      [
        judgmentKey(A, 't2', 1, 'off-again'),
        panelScore(true, true),
      ],
    ])
    const report = buildPanelReport({
      ...INPUT,
      cases: [CASES[0], CASES[1]],
      scores: kept,
    })
    expect(report.paired[0].low).toBeLessThan(0)
    expect(report.paired[0].high).toBeGreaterThan(0)
    const markdown = panelReportMarkdown(report)
    expect(markdown).toContain('\n- 1, off again against off, true findings: 0.0 points [-65.8, +65.8]; 0 lost, 0 gained, 2 tied; p = 1.0000, mid-p 1.0000\n')
    expect(markdown).toContain('\n- 1, off again against off, false findings: no case scored in both arms\n')
  })

  it('writes a p and a mid-p below 0.0001 as such', () => {
    const cases: PanelCase[] = Array.from({ length: 20 }, (_, index) => ({ ...TRUE_CASE, id: `t${index + 1}` }))
    const scores = new Map<string, JudgmentScore>()
    for (const { id } of cases) {
      scores.set(judgmentKey(A, id, 1, 'off'), panelScore(true, true))
      scores.set(judgmentKey(A, id, 1, 'off-again'), panelScore(false, true))
    }
    const markdown = panelReportMarkdown(buildPanelReport({ ...INPUT, cases, scores }))
    expect(markdown).toContain('; 20 lost, 0 gained, 0 tied; p < 0.0001, mid-p < 0.0001\n')
  })

  it('says no case was scored in both arms when none was', () => {
    const report = buildPanelReport({
      ...INPUT,
      scores: new Map([
        [
          judgmentKey(A, 't1', 1, 'off'),
          panelScore(true, true),
        ],
        [
          judgmentKey(A, 't1', 1, 'off-again'),
          panelScore(true, true),
        ],
        [
          judgmentKey(A, 'f1', 1, 'off'),
          panelScore(true, false),
        ],
        [
          judgmentKey(A, 'f2', 1, 'off-again'),
          panelScore(true, false),
        ],
      ]),
    })
    expect(report.paired[1]).toEqual({
      configuration: 1,
      compared: 'off-again',
      reference: 'off',
      label: false,
      cases: 0,
      difference: null,
      low: null,
      high: null,
      lower: 0,
      higher: 0,
      tied: 0,
      p: 1,
      midP: 1,
    })
    expect(panelReportMarkdown(report)).toContain('\n- 1, off again against off, false findings: no case scored in both arms\n')
  })

  it('leaves a case with every trial unreviewed out of the pairs, and writes n/a for what no judgment gave', () => {
    const report = buildPanelReport({
      ...INPUT,
      scores: new Map([
        [
          judgmentKey(A, 't1', 1, 'off'),
          unreviewedScore(),
        ],
        [
          judgmentKey(A, 't1', 1, 'off-again'),
          panelScore(true, true),
        ],
      ]),
    })
    expect(report.paired[0]).toMatchObject({ cases: 0, difference: null })
    const markdown = panelReportMarkdown(report)
    expect(markdown).toContain('| 1 | off | 1 of 5 | n/a | n/a | 1 | 1 | 100 / 100 | 1.0s / 1.0s | $0.0010 |\n')
    expect(markdown).toContain('| 1 | off again | 1 of 5 | 100.0% [20.7%, 100.0%] over 1 case | n/a | 0 | 0 | 100 / 100 | 1.0s / 1.0s | $0.0010 |\n')
    const empty = panelReportMarkdown(buildPanelReport({
      ...INPUT,
      scores: new Map(),
    }))
    expect(empty).toContain('| 1 | off | 0 of 5 | n/a | n/a | 0 | 0 | n/a | n/a | n/a |\n')
    expect(empty).toContain('\n- 1, off: no finding of known truth\n')
  })
})

/** `t1` and `t2`, true, and `f1`, false and refuted by `LIB`, the cases of the third arm's fixtures. */
const ON_CASES: PanelCase[] = [
  { ...TRUE_CASE, id: 't1' },
  { ...TRUE_CASE, id: 't2' },
  {
    ...FALSE_CASE,
    id: 'f1',
    refutedBy: [LIB],
  },
]
const THREE_ARMS: readonly Arm[] = ['off', 'off-again', 'on']

/**
 * Three judgments to an arm: in `off` and `off again` the panel keeps all three findings; in `on` it discards `t1` and `f1`, whose votes were
 * given the excerpt that reaches `f1`'s refutation, two of its discards quoting it, and keeps `t2`, given none.
 */
function onScores(): Map<string, JudgmentScore> {
  const scores = new Map<string, JudgmentScore>()
  for (const { id, label } of ON_CASES) {
    for (const arm of ['off', 'off-again'] as const) scores.set(judgmentKey(A, id, 1, arm), panelScore(true, label))
  }
  scores.set(judgmentKey(A, 't1', 1, 'on'), onScore(false, true))
  scores.set(judgmentKey(A, 't2', 1, 'on'), onScoreWithNone(true, true))
  scores.set(judgmentKey(A, 'f1', 1, 'on'), onScore(false, false))
  return scores
}

const ON_INPUT: PanelReportInput = {
  ...INPUT,
  cases: ON_CASES,
  arms: THREE_ARMS,
  scores: onScores(),
}

describe('the report of the on arm', () => {
  it('writes on against off on every case and on the cases given related code', () => {
    const lines = panelReportMarkdown(buildPanelReport(ON_INPUT)).split('\n')
    // On every case: t2 kept in both arms ties, and the two others moved.
    expect(lines).toContainEqual(expect.stringMatching(/^- 1, on against off, true findings: -50\.0 points \[-\d+\.\d, \+\d+\.\d\]; 1 lost, 0 gained, 1 tied; p = 1\.0000, mid-p 0\.5000$/))
    expect(lines).toContainEqual(expect.stringMatching(/^- 1, on against off, false findings: -100\.0 points \[-100\.0, \+\d+\.\d\]; 1 cleared, 0 newly kept, 0 tied; p = 1\.0000, mid-p 0\.5000$/))
    // On the cases given related code: t2, which was given none, is left out.
    expect(lines).toContainEqual(expect.stringMatching(/^- 1, on against off, true findings, given related code: -100\.0 points \[-100\.0, \+\d+\.\d\]; 1 lost, 0 gained, 0 tied; p = 1\.0000, mid-p 0\.5000$/))
    expect(lines).toContainEqual(expect.stringMatching(/^- 1, on against off, false findings, given related code: -100\.0 points \[-100\.0, \+\d+\.\d\]; 1 cleared, 0 newly kept, 0 tied; p = 1\.0000, mid-p 0\.5000$/))
    expect(lines.filter(line => line.includes(', off again against off, '))).toHaveLength(2)
  })

  it('keeps the subset in the paired lines of the report, after the lines on every case, and in no other pair', () => {
    const { paired, cases } = buildPanelReport(ON_INPUT)
    expect(paired.map(({ compared, label, subset, cases: scored }) => [compared, label, subset, scored])).toEqual([
      ['off-again', true, undefined, 2],
      ['off-again', false, undefined, 1],
      ['on', true, undefined, 2],
      ['on', false, undefined, 1],
      ['on', true, 'given', 1],
      ['on', false, 'given', 1],
    ])
    for (const line of paired.slice(0, 4)) expect(line).not.toHaveProperty('subset')
    expect(cases.map(({ configurations }) => configurations[0].on)).toEqual([
      expect.objectContaining({ given: true }),
      expect.objectContaining({ given: false }),
      expect.objectContaining({ given: true, reached: true }),
    ])
    // The arms that read no related code score as they did.
    expect(cases[0].configurations[0].off).not.toHaveProperty('given')
    expect(cases[2].configurations[0]['off-again']).not.toHaveProperty('reached')
  })

  it('says no case was scored in both arms for a subset no case was given', () => {
    const scores = onScores()
    for (const { id, label } of ON_CASES) scores.set(judgmentKey(A, id, 1, 'on'), onScoreWithNone(false, label))
    const markdown = panelReportMarkdown(buildPanelReport({ ...ON_INPUT, scores }))
    expect(markdown).toContain('\n- 1, on against off, true findings, given related code: no case scored in both arms\n')
    expect(markdown).toContain('\n- 1, on against off, false findings, given related code: no case scored in both arms\n')
    expect(markdown).toContain('\n- 1, given related code: 0 of 3 cases, 0 true and 0 false\n')
  })

  it('writes the related code section, its tuning sentence and its three lines per configuration', () => {
    const cases = [ON_CASES[0], ON_CASES[2]]
    const markdown = panelReportMarkdown(buildPanelReport({ ...ON_INPUT, cases }))
    const section = markdown.slice(markdown.indexOf('## Related code'), markdown.indexOf('## Inter-voter error correlation'))
    expect(markdown.indexOf('## Paired arms')).toBeLessThan(markdown.indexOf('## Related code'))
    expect(section).toContain(`\nThe related code was picked by the rules ${RELATED_RULES_VERSION.slice(0, 12)}, at their starting values; no case of this suite set them.\n`)
    expect(section).toContain('\nRetrieval recall counts')
    expect(section.split('\n').filter(line => line.startsWith('- '))).toEqual([
      '- 1, retrieval recall: 1 of 1 false case, 1 of 1 location; 0 refuted by no code, 0 in the change',
      '- 1, given related code: 2 of 2 cases, 1 true and 1 false',
      '- 1, discards that quote related code: 2 of 4 discards by a vote that was shown related code',
    ])
  })

  it('says the rules are their starting values, measured on the repository of the findings suite and read as optimistic on it, and set by no case of another suite', () => {
    const picked = `The related code was picked by the rules ${RELATED_RULES_VERSION.slice(0, 12)}, at their starting values`
    const findings = panelReportMarkdown(buildPanelReport({
      ...ON_INPUT,
      suite: { ...RUN_SUITE, name: 'findings' },
    }))
    expect(findings).toContain(`\n${picked}, which were written from measurements on quorum's own TypeScript, the repository of these false cases, and checked unchanged on them by a dry run before the first run of the on arm: read this recall as optimistic.\n`)
    expect(findings).not.toContain('no case of this suite set them')
    expect(findings).not.toContain('tuned')
    const other = panelReportMarkdown(buildPanelReport(ON_INPUT))
    expect(other).toContain(`\n${picked}; no case of this suite set them.\n`)
    expect(other).not.toContain('optimistic')
    expect(other).not.toContain('tuned')
  })

  it('counts a false case with no refutation, and one refuted in the change, apart, and counts only the locations outside it', () => {
    const { refutedBy: _refuted, ...unrefuted } = FALSE_CASE
    const cases: PanelCase[] = [
      {
        ...FALSE_CASE,
        id: 'f1',
        refutedBy: [LIB],
      },
      { ...unrefuted, id: 'f2' },
      {
        ...FALSE_CASE,
        id: 'f3',
        refutedBy: [LIB],
      },
      {
        ...FALSE_CASE,
        id: 'f4',
        refutedBy: [LIB],
      },
    ]
    const outside = [
      LIB,
      { file: 'src/more.js', start: 4, end: 9 },
    ]
    const scores = new Map<string, JudgmentScore>()
    for (const { id } of cases) {
      for (const arm of ['off', 'off-again'] as const) scores.set(judgmentKey(A, id, 1, arm), panelScore(true, false))
    }
    scores.set(judgmentKey(A, 'f1', 1, 'on'), onScore(true, false, {
      retrieval: {
        status: 'reached',
        reached: [LIB],
        outside,
      },
    }))
    scores.set(judgmentKey(A, 'f2', 1, 'on'), onScore(true, false, {
      retrieval: { status: 'no-code', reached: [], outside: [] },
    }))
    scores.set(judgmentKey(A, 'f3', 1, 'on'), onScore(true, false, {
      retrieval: { status: 'in-change', reached: [], outside: [] },
    }))
    scores.set(judgmentKey(A, 'f4', 1, 'on'), onScore(true, false, {
      retrieval: {
        status: 'not-reached',
        reached: [],
        outside: [LIB],
      },
    }))
    const report = buildPanelReport({ ...ON_INPUT, cases, scores })
    expect(report.configurations[0].relatedCode?.retrieval).toEqual({
      eligible: 2,
      reached: 1,
      locations: 3,
      reachedLocations: 1,
      noCode: 1,
      inChange: 1,
    })
    expect(panelReportMarkdown(report)).toContain('\n- 1, retrieval recall: 1 of 2 false cases, 1 of 3 locations; 1 refuted by no code, 1 in the change\n')
    // A case whose profile has no lens that asks has no related code to say, and the section is not written.
    for (const { id } of cases) scores.set(judgmentKey(A, id, 1, 'on'), panelScore(true, false))
    const none = buildPanelReport({ ...ON_INPUT, cases, scores })
    expect(none.configurations[0].relatedCode).toBeNull()
    expect(panelReportMarkdown(none)).not.toContain('## Related code')
  })

  it('reads a case across its trials: given in any, reached in any, and every discard counted', () => {
    const cases = [ON_CASES[2]]
    const scores = new Map<string, JudgmentScore>()
    for (const trial of [1, 2]) {
      for (const arm of ['off', 'off-again'] as const) scores.set(judgmentKey(A, 'f1', trial, arm), panelScore(true, false))
    }
    scores.set(judgmentKey(A, 'f1', 1, 'on'), onScore(false, false, {
      given: false,
      shown: [],
      quoting: 0,
      retrieval: {
        status: 'not-reached',
        reached: [],
        outside: [LIB],
      },
    }))
    scores.set(judgmentKey(A, 'f1', 2, 'on'), onScore(false, false))
    const report = buildPanelReport({
      ...ON_INPUT,
      cases,
      trials: 2,
      scores,
    })
    expect(report.cases[0].configurations[0].on).toMatchObject({ recorded: 2, given: true, reached: true })
    expect(report.configurations[0].relatedCode).toEqual({
      retrieval: {
        eligible: 1,
        reached: 1,
        locations: 1,
        reachedLocations: 1,
        noCode: 0,
        inChange: 0,
      },
      given: { cases: 1, trueCases: 0, falseCases: 1 },
      discards: { flagged: 4, quoting: 1 },
    })
  })

  it('writes a fractional multi-trial score through a paired line', () => {
    const cases = [ON_CASES[0]]
    const scores = new Map<string, JudgmentScore>([
      [
        judgmentKey(A, 't1', 1, 'off'),
        panelScore(true, true),
      ],
      [
        judgmentKey(A, 't1', 2, 'off'),
        panelScore(false, true),
      ],
      [
        judgmentKey(A, 't1', 1, 'off-again'),
        panelScore(true, true),
      ],
      [
        judgmentKey(A, 't1', 2, 'off-again'),
        panelScore(true, true),
      ],
    ])
    const report = buildPanelReport({ ...INPUT, cases, trials: 2, scores })
    // The case's two trials average first: 0.5 in `off`, 1 in `off again`.
    expect(report.cases[0].configurations[0].off?.kept).toBe(0.5)
    expect(report.paired[0].difference).toBeCloseTo(0.5, 12)
    expect(panelReportMarkdown(report)).toMatch(/\n- 1, off again against off, true findings: \+50\.0 points \[-\d+\.\d, \+\d+\.\d\]; 0 lost, 1 gained, 0 tied; p = 1\.0000, mid-p 0\.5000\n/)
  })

  it('explains on against off and its subset beside the paired lines, for a report that holds the arm', () => {
    const markdown = panelReportMarkdown(buildPanelReport(ON_INPUT))
    expect(markdown).toContain('quorum 0.0.0-test; a panel suite of 2 true findings and 1 false one; trial 1; arms off, off again and on.')
    expect(markdown).toContain('On against off sets the same findings judged with related code against the panel as it is')
    expect(markdown).toContain('| 1 | on | 3 of 3 |')
    expect(panelReportMarkdown(buildPanelReport(INPUT))).not.toContain('On against off')
  })
})

describe('reportJson', () => {
  it('writes report.json with kind panel and every number, never a model\'s text', () => {
    const report = buildPanelReport({
      ...INPUT,
      scores: new Map([
        ...PANEL_SCORES,
        [
          judgmentKey(A, 't1', 1, 'off'),
          judgmentScore(judgment({ fingerprint: A }), CASES[0]),
        ],
      ]),
    })
    const json = reportJson(report)
    expect(json.endsWith('}\n')).toBe(true)
    const parsed = JSON.parse(json) as Record<string, unknown>
    expect(parsed).toEqual(report)
    expect(parsed).toMatchObject({
      kind: 'panel',
      suite: 'demo',
      trials: 1,
      arms: ['off', 'off-again'],
      trueCases: 3,
      falseCases: 2,
    })
    expect(parsed.paired).toEqual(report.paired)
    expect(report.paired[0].low).toBeCloseTo(-0.717775111924084, 12)
    expect(json).not.toContain('reasoning')
    expect(json).not.toContain('It is reachable.')
  })

  it('holds every number of the on arm in report.json, and no model\'s text', () => {
    const report = buildPanelReport({
      ...ON_INPUT,
      scores: new Map([
        ...onScores(),
        [
          judgmentKey(A, 'f1', 1, 'on'),
          judgmentScore(judgment({ fingerprint: A, arm: 'on' }), ON_CASES[2]),
        ],
      ]),
    })
    const json = reportJson(report)
    const parsed = JSON.parse(json) as Record<string, unknown>
    expect(parsed).toEqual(report)
    expect(parsed).toMatchObject({ relatedRules: RELATED_RULES_VERSION })
    expect(report.configurations[0].relatedCode).not.toBeNull()
    expect(parsed.paired).toContainEqual(expect.objectContaining({ compared: 'on', subset: 'given' }))
    expect(json).not.toContain('reasoning')
    expect(json).not.toContain('It is reachable.')
  })
})
