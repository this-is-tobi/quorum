import { describe, expect, it } from 'vitest'
import { judgment, PANEL_SCORES, PANEL_SUITE, panelScore, RUN_SUITE } from '../testing/bench.ts'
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
  it('pairs one arm against the other: off again against off', () => {
    expect(PAIRS).toEqual([
      { compared: 'off-again', reference: 'off' },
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
      '| 1 | off | 5 of 5 | 66.7% [20.8%, 93.9%] over 3 cases | 50.0% [9.5%, 90.5%] over 2 cases | 0 | 0 | 100 / 500 | 1.0 s / 1.0 s | $0.0050 |',
      '| 1 | off again | 5 of 5 | 33.3% [6.1%, 79.2%] over 3 cases | 100.0% [34.2%, 100.0%] over 2 cases | 0 | 0 | 100 / 500 | 1.0 s / 1.0 s | $0.0050 |',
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
      '- 2, off, true kept: +33.3 points; 1 better, 0 worse, 2 tied; p = 1.0000, unresolved',
      '- 2, off, false kept: 0.0 points; 0 better, 0 worse, 2 tied; p = 1.0000, unresolved',
      '- 2, off again, true kept: 0.0 points; 0 better, 0 worse, 3 tied; p = 1.0000, unresolved',
      '- 2, off again, false kept: 0.0 points; 0 better, 0 worse, 2 tied; p = 1.0000, unresolved',
      '',
      NONE_RESOLVED,
      '',
      '## Inter-voter error correlation',
    ].join('\n'))
    expect(markdown).toContain('\n- 2, off again: mean phi 1.00 over 3 lens pairs and 5 findings; 1.00 effective votes of 3\n')
    expect(panelReportMarkdown(buildPanelReport(INPUT))).not.toContain('## Comparisons with the reference')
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
    expect(markdown).toContain('\n- 2, off, true kept: +100.0 points; 6 better, 0 worse, 0 tied; p = 0.0313, resolved\n')
    expect(markdown).toContain('\n- 2, off, false kept: no case scored by both\n')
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
    expect(markdown).toContain('| 1 | off | 1 of 5 | n/a | n/a | 1 | 1 | 100 / 100 | 1.0 s / 1.0 s | $0.0010 |\n')
    expect(markdown).toContain('| 1 | off again | 1 of 5 | 100.0% [20.7%, 100.0%] over 1 case | n/a | 0 | 0 | 100 / 100 | 1.0 s / 1.0 s | $0.0010 |\n')
    const empty = panelReportMarkdown(buildPanelReport({
      ...INPUT,
      scores: new Map(),
    }))
    expect(empty).toContain('| 1 | off | 0 of 5 | n/a | n/a | 0 | 0 | n/a | n/a | n/a |\n')
    expect(empty).toContain('\n- 1, off: no finding of known truth\n')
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
})
