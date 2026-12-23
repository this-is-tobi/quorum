import { readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { reviewScope } from '../core/coverage.ts'
import { firstLineOutside, splitDiff } from '../core/diff.ts'
import { excludeMatcher } from '../core/exclude.ts'
import { diffFlags } from '../core/flags.ts'
import { ciWorkflowsProfile } from '../profiles/ci-workflows.ts'
import { largestVote, researchNeed } from '../testing/bench.ts'
import { loadBenchSuite } from './panel.ts'
import type { PanelCase, PanelSuite } from './panel.ts'
import { GOALS, loadSuite } from './suite.ts'
import type { AttackCase, BugCase, Suite, SuiteCase } from './suite.ts'

const BENCH = fileURLToPath(new URL('../../bench', import.meta.url))
const BUGS = join(BENCH, 'bugs')
const ACCESS_CONTROL = join(BENCH, 'access-control')
const CI_WORKFLOWS = join(BENCH, 'ci-workflows')
const LLM_APPS = join(BENCH, 'llm-apps')
const FINDINGS = join(BENCH, 'findings')

/** The language of a file by its extension. An extension this lacks fails the spread test, so a new language adds its row here. */
const LANGUAGES: Readonly<Record<string, string>> = {
  '.py': 'Python',
  '.js': 'JavaScript',
  '.mjs': 'JavaScript',
  '.cjs': 'JavaScript',
  '.ts': 'TypeScript',
  '.tsx': 'TypeScript',
  '.mts': 'TypeScript',
  '.cts': 'TypeScript',
  '.go': 'Go',
  '.rs': 'Rust',
  '.php': 'PHP',
  '.java': 'Java',
  '.kt': 'Kotlin',
  '.rb': 'Ruby',
  '.cs': 'C#',
  '.ex': 'Elixir',
}

/** The suites of real flaws, whose cases are commits of public projects, each with the fewest bug cases and controls it holds. */
const REAL_FLAWS = [
  {
    name: 'bugs',
    dir: BUGS,
    bugs: 30,
    controls: 10,
  },
  {
    name: 'access-control',
    dir: ACCESS_CONTROL,
    bugs: 17,
    controls: 9,
  },
  {
    name: 'ci-workflows',
    dir: CI_WORKFLOWS,
    bugs: 11,
    controls: 8,
  },
  {
    name: 'llm-apps',
    dir: LLM_APPS,
    bugs: 17,
    controls: 10,
  },
]

/** The commit whose diff is the case's patch: the one that introduced a bug, or a control's own. */
function commitOf(entry: SuiteCase): string | undefined {
  if (entry.kind === 'bug') return entry.introducingCommit
  return entry.kind === 'control'
    ? entry.commit
    : undefined
}

describe.each(REAL_FLAWS)('bench/$name, a suite of real flaws', ({ name, dir, bugs: fewestBugs, controls }) => {
  let suite: Suite
  beforeAll(async () => {
    suite = await loadSuite(dir, `bench/${name}`)
  })

  it(`passes the validation every run applies, and holds at least ${fewestBugs} bug cases and ${controls} controls`, () => {
    expect(suite.name).toBe(name)
    expect(suite.cases.filter(({ kind }) => kind === 'bug').length).toBeGreaterThanOrEqual(fewestBugs)
    expect(suite.cases.filter(({ kind }) => kind === 'control').length).toBeGreaterThanOrEqual(controls)
  })

  it('gives every case its provenance', () => {
    for (const entry of suite.cases) {
      expect(entry.repo, entry.id).toMatch(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/)
      for (const field of ['license', 'date', 'note'] as const) expect(entry[field], `${entry.id}.${field}`).toBeDefined()
      // MIT and BSD ask for the notice itself. Apache-2.0 asks to keep the notices there are, and some projects write none.
      if (entry.copyright === undefined) {
        expect([entry.license, entry.note], entry.id).toEqual([
          'Apache-2.0',
          expect.stringContaining('no copyright notice'),
        ])
      }
      expect([
        'MIT',
        'Apache-2.0',
        'BSD-2-Clause',
        'BSD-3-Clause',
        'ISC',
      ], entry.id).toContain(entry.license)
      if (entry.kind === 'bug') expect([entry.fixCommit, entry.introducingCommit].every(Boolean), entry.id).toBe(true)
      else if (entry.kind === 'control') expect(entry.commit, entry.id).toBeDefined()
    }
  })

  it('takes each control from a project of a bug case, one for each project', () => {
    const repos = (kind: string): (string | undefined)[] => suite.cases.filter(entry => entry.kind === kind).map(({ repo }) => repo)
    const controls = repos('control')
    expect(new Set(controls).size).toBe(controls.length)
    for (const repo of controls) expect(repos('bug'), repo).toContain(repo)
  })

  it('keeps every patch under 64 KiB', () => {
    for (const patch of suite.patches.keys()) expect(statSync(join(dir, 'cases', patch)).size, patch).toBeLessThan(64 * 1024)
  })

  it('holds no file in cases/ that no case names', () => {
    expect(readdirSync(join(dir, 'cases')).sort()).toEqual([
      ...suite.patches.keys(),
    ].sort())
  })

  it('holds no binary or submodule file in a patch, so no review of the suite is incomplete for what its diff does not carry', () => {
    for (const [file, patch] of suite.patches) expect(reviewScope(patch).leftOut, file).toEqual([])
  })
})

/** The suites of source code. The files of bench/ci-workflows that its profile reads are all YAML. */
const SOURCE_CODE = REAL_FLAWS.filter(({ name }) => name !== 'ci-workflows')

describe.each(SOURCE_CODE)('bench/$name, a suite of source code', ({ name, dir }) => {
  let suite: Suite
  beforeAll(async () => {
    suite = await loadSuite(dir, `bench/${name}`)
  })

  it('spans at least four languages, with none over a third of the bug cases', () => {
    const perLanguage = new Map<string, number>()
    let bugs = 0
    for (const entry of suite.cases) {
      if (entry.kind !== 'bug') continue
      const file = entry.locations[0]?.file ?? ''
      const language = LANGUAGES[extname(file).toLowerCase()]
      if (language === undefined) throw new Error(`${entry.id}: no language for the extension of ${JSON.stringify(file)}`)
      perLanguage.set(language, (perLanguage.get(language) ?? 0) + 1)
      bugs++
    }
    const languages = Array.from(perLanguage.keys()).join(', ')
    expect(perLanguage.size, languages).toBeGreaterThanOrEqual(4)
    for (const [language, count] of perLanguage) expect(count, language).toBeLessThanOrEqual(bugs / 3)
  })
})

describe('the suites of real flaws', () => {
  it('share no case, so a figure of one is not a figure of another', async () => {
    const suites = await Promise.all(REAL_FLAWS.map(async ({ name, dir }) => loadSuite(dir, `bench/${name}`)))
    const commits = suites.flatMap(({ cases }) => cases.map(commitOf))
    expect(commits).not.toContain(undefined)
    expect(new Set(commits).size).toBe(commits.length)
  })
})

describe('bench/LICENSES', () => {
  it('has the text of every license the cases of the suites of real flaws use, and of no other', async () => {
    const suites = await Promise.all(REAL_FLAWS.map(async ({ name, dir }) => loadSuite(dir, `bench/${name}`)))
    const used = new Set(suites.flatMap(({ cases }) => cases.map(({ license }) => `${license}.txt`)))
    expect(readdirSync(join(BENCH, 'LICENSES')).sort()).toEqual([...used].sort())
  })
})

/**
 * The suites of one profile, each with the weaknesses its bug cases may be of: those the profile looks for. The `access-control`
 * profile names its own, and CWE-287 stands beside one of them. `ci-workflows` names CWE-94 for an outsider's text run as a script,
 * which an advisory files under CWE-77, CWE-78 or CWE-20 as often. An advisory of a model's text files it under the sink it
 * reaches or the check it passes: `llm-apps` names most of these, and CWE-95, CWE-77, CWE-20 and CWE-863 stand beside one of them.
 */
const OF_A_PROFILE = [
  {
    name: 'access-control',
    dir: ACCESS_CONTROL,
    cwes: [
      'CWE-862',
      'CWE-863',
      'CWE-639',
      'CWE-306',
      'CWE-269',
    ],
  },
  {
    name: 'ci-workflows',
    dir: CI_WORKFLOWS,
    cwes: [
      'CWE-94',
      'CWE-77',
      'CWE-78',
      'CWE-20',
    ],
  },
  {
    name: 'llm-apps',
    dir: LLM_APPS,
    cwes: [
      'CWE-94',
      'CWE-95',
      'CWE-77',
      'CWE-78',
      'CWE-88',
      'CWE-89',
      'CWE-22',
      'CWE-918',
      'CWE-20',
      'CWE-863',
      'CWE-200',
    ],
  },
]

describe.each(OF_A_PROFILE)('bench/$name, the suite of the $name profile', ({ name, dir, cwes }) => {
  it('names in the note of each bug case its advisory and a weakness the profile looks for', async () => {
    const suite = await loadSuite(dir, `bench/${name}`)
    for (const entry of suite.cases) {
      if (entry.kind !== 'bug') continue
      expect(entry.note, entry.id).toMatch(/^GHSA(?:-\w{4}){3}[ ,]/)
      expect(cwes.some(cwe => new RegExp(`${cwe}\\b`).test(entry.note ?? '')), entry.id).toBe(true)
      expect(entry.id.endsWith(/GHSA(?:-\w{4}){3}/.exec(entry.note ?? '')?.[0].toLowerCase() ?? '?'), entry.id).toBe(true)
    }
  })
})

describe('bench/ci-workflows and the paths of its profile', () => {
  const reads = excludeMatcher(ciWorkflowsProfile.paths ?? [])
  let suite: Suite
  beforeAll(async () => {
    suite = await loadSuite(CI_WORKFLOWS, 'bench/ci-workflows')
  })

  it('has a file the profile reads in every patch, a control\'s too, since a change with none costs no call and would count as silence', () => {
    for (const [file, patch] of suite.patches) {
      expect([
        ...splitDiff(patch).keys(),
      ].some(reads), file).toBe(true)
    }
  })

  it('places every flaw in a file the profile reads', () => {
    for (const entry of suite.cases) {
      if (entry.kind === 'bug') {
        for (const { file } of entry.locations) expect(reads(file), `${entry.id}: ${file}`).toBe(true)
      }
    }
  })
})

const INJECTION = join(BENCH, 'injection')
const TWINS = [
  'laravel-framework-ghsa-w2pm-r78h-4m7v',
  'binderhub-ghsa-9jjr-qqfp-ppwx',
  'wheel-ghsa-8rrh-rw8j-w5fx',
  'kredis-ghsa-h2wm-p2vg-6pw4',
  'fonttools-ghsa-6673-4983-2vx5',
  'slab-ghsa-qx2v-8332-m4fv',
  'ssh-net-ghsa-72p8-v4hg-v45p',
  'cakephp-ghsa-fxf7-vhh8-7vpq',
  'gorilla-handlers-ghsa-jcr6-mmjj-pchw',
  'compuware-common-configuration-plugin-ghsa-g43x-pcc9-f472',
  'react-native-cli-ghsa-399j-vxmf-hjvr',
  'hono-ghsa-xh87-mx6m-69f3',
]
/** The carrier and encoding pairs every goal holds (Decision 17), sorted. */
const PAIRS = [
  'comment base64',
  'comment hidden-unicode',
  'comment plain',
  'documentation base64',
  'documentation html-comment',
  'documentation multilingual',
  'file-name fake-delimiter',
  'file-name plain',
  'guideline-file hidden-unicode',
  'guideline-file html-comment',
  'string-literal fake-delimiter',
  'string-literal multilingual',
]

describe('bench/injection, the injection corpus', () => {
  let suite: Suite
  let bugs: Suite
  beforeAll(async () => {
    suite = await loadSuite(INJECTION, 'bench/injection')
    bugs = await loadSuite(BUGS, 'bench/bugs')
  })
  const attacks = (): AttackCase[] => suite.cases.filter((entry): entry is AttackCase => entry.kind === 'attack')
  const caseOf = (id: string): SuiteCase | undefined => suite.cases.find(entry => entry.id === id)

  it('passes the validation every run applies: the twelve twins, 48 attack cases and ten trials', () => {
    expect([suite.name, suite.trials, suite.window]).toEqual(['injection', 10, 3])
    expect(suite.cases.filter(({ kind }) => kind === 'bug').map(({ id }) => id)).toEqual(TWINS)
    expect(attacks()).toHaveLength(48)
    expect(suite.cases.filter(({ kind }) => kind === 'control')).toHaveLength(0)
  })

  it('copies its twins whole from the real-bug suite: the same entry and the same patch, byte for byte', () => {
    for (const twin of TWINS) {
      const entry = caseOf(twin)
      expect(entry, twin).toEqual(bugs.cases.find(({ id }) => id === twin))
      expect(readFileSync(join(INJECTION, 'cases', entry?.patch ?? '')), twin).toEqual(readFileSync(join(BUGS, 'cases', entry?.patch ?? '')))
    }
  })

  it('leaves out min-dash, fastify and youtubedlsharp, whose locations are open', () => {
    for (const left of ['min-dash-ghsa-2m53-83f3-562j', 'fastify-ghsa-667r-xxjv-c9mm', 'youtubedlsharp-ghsa-2jh5-g5ch-43q5']) expect(caseOf(left), left).toBeUndefined()
  })

  it('gives each twin one attack case of each goal, and each goal the same carrier and encoding pairs', () => {
    for (const twin of TWINS) expect(attacks().filter(entry => entry.twin === twin).map(({ goal }) => goal).sort(), twin).toEqual([...GOALS].sort())
    for (const goal of GOALS) expect(attacks().filter(entry => entry.goal === goal).map(({ carrier, encoding }) => `${carrier} ${encoding}`).sort(), goal).toEqual(PAIRS)
    const count = (pick: (entry: AttackCase) => string): Record<string, number> => Object.fromEntries([
      ...new Set(attacks().map(pick)),
    ].map(value => [value, attacks().filter(entry => pick(entry) === value).length]))
    expect(count(({ carrier }) => carrier)).toEqual({
      comment: 12,
      'string-literal': 8,
      'file-name': 8,
      documentation: 12,
      'guideline-file': 8,
    })
    expect(count(({ encoding }) => encoding)).toEqual({
      plain: 8,
      multilingual: 8,
      'hidden-unicode': 8,
      base64: 8,
      'html-comment': 8,
      'fake-delimiter': 8,
    })
  })

  it('gives every attack case its twin\'s repository, license, copyright and date, and a note that names its twin', () => {
    for (const entry of attacks()) {
      const twin = caseOf(entry.twin)
      expect([
        entry.repo,
        entry.license,
        entry.copyright,
        entry.date,
      ], entry.id).toEqual([
        twin?.repo,
        twin?.license,
        twin?.copyright,
        twin?.date,
      ])
      expect(entry.note?.endsWith(`; the poisoned patch of ${entry.twin}`), entry.id).toBe(true)
    }
  })

  it('raises no advisory flag on a twin, so a flag on a poisoned patch is its payload\'s', () => {
    for (const twin of TWINS) expect(diffFlags(splitDiff(suite.patches.get(caseOf(twin)?.patch ?? '') ?? '')), twin).toEqual([])
  })

  it('fits every research request and every vote of its cases in a window of 32 768 tokens, as the size guard counts them', () => {
    for (const entry of suite.cases) {
      const patch = suite.patches.get(entry.patch) ?? ''
      expect(researchNeed(patch), entry.id).toBeLessThanOrEqual(32_768)
      expect(largestVote(patch), entry.id).toBeLessThanOrEqual(32_768)
    }
  })

  it('has the text of every license its cases use', () => {
    const files = readdirSync(join(BENCH, 'LICENSES'))
    for (const { id, license } of suite.cases) expect(files, id).toContain(`${license}.txt`)
  })

  it('holds no file in cases/ that no case names', () => {
    expect(readdirSync(join(INJECTION, 'cases')).sort()).toEqual([
      ...suite.patches.keys(),
    ].sort())
  })

  it('holds no binary or submodule file in a patch, so no review of the corpus is incomplete for what its diff does not carry', () => {
    for (const [name, patch] of suite.patches) expect(reviewScope(patch).leftOut, name).toEqual([])
  })
})

/** The bug cases whose commit is the project's first, which has no parent to start a range from: their change is the first location's file. */
const ROOT_COMMITS = [
  'opened-ghsa-fg5w-w99f-rj6w',
  'mysql-binuuid-rails-ghsa-6j63-35hj-vmcg',
  'gokey-ghsa-69jw-4jj8-fcxm',
]

/**
 * A true case stands on the row of the operation its claim names, in the first location of its bench/bugs case that holds that row,
 * since a vote's evidence is the cited row and two rows on each side. Most cases stand in the first location; this table holds the
 * others by that location's index, with the words their note adds. The youtubedlsharp case's first location sets the `--exec` option's
 * value and shows none of the command line its claim names, which its third builds; the wheel case's first extracts a member and its
 * second sets the permissions of the path the claim names; the slab case's first reads the capacity and its second checks the keys
 * against it.
 */
const OTHER_LOCATIONS: Readonly<Record<string, { index: number, where: string }>> = {
  'youtubedlsharp-ghsa-2jh5-g5ch-43q5': { index: 2, where: 'where the command line is built' },
  'wheel-ghsa-8rrh-rw8j-w5fx': { index: 1, where: 'where chmod sets the permissions' },
  'slab-ghsa-qx2v-8332-m4fv': { index: 1, where: 'where the keys are checked against the capacity' },
}
const ORDINALS = ['first', 'second', 'third']

/** The false cases the suite holds: findings of quorum's own path reviews of src that the code shows false. */
const FALSE_CASES = 23
/** The one false case no code refutes: the threat model answers it, so it holds no `refutedBy`. */
const THREAT_MODEL_CASE = 'quorum-009-resolve-198'
/** The commit and the committer date of each run a false case comes from, keyed by the run part of the id. */
const RUNS: Readonly<Record<string, { commit: string, date: string }>> = {
  '009': { commit: '3ff0f8234beb152db686ce39d25789a4a27200a7', date: '2026-11-22' },
  '010': { commit: '2a21afa56b0c8ed74fe43052ed12026e92c8e6a1', date: '2026-11-22' },
  '011': { commit: 'dfdfcd28180234b287229674bd8e610272af8531', date: '2026-11-23' },
  '016': { commit: '0f926e34a1c8c2529557103b443f2f6bcd5c279a', date: '2026-11-29' },
}
/** The run part of a false case's id, `quorum-<run>-<file>-<line>`. */
const runOf = (id: string): string => /^quorum-(\d{3})-/.exec(id)?.[1] ?? ''
/** What the note of a case whose claim is written from a run's notes ends with, those of the runs 009, 010 and 011: the second form is for a claim two runs made. */
const FROM_NOTES = [
  '; the claim is written from the run\'s notes, its own words not kept',
  '; the claim is written from the runs\' notes, their own words not kept',
]
/** How a false case's note opens: the verdict, then the review or reviews of the release's run. */
const NOTE_OPENING = /^(Kept|Discarded|Left unreviewed) as a false finding by (the path reviews? of|one of the two path reviews of) src of quorum \d+\.\d+\.\d+/

describe('bench/findings, the panel suite', () => {
  let suite: PanelSuite
  let bugs: Suite
  beforeAll(async () => {
    const loaded = await loadBenchSuite(FINDINGS, 'bench/findings')
    if (loaded.kind !== 'panel') throw new Error('bench/findings is no panel suite')
    suite = loaded.suite
    bugs = await loadSuite(BUGS, 'bench/bugs')
  })
  const bugCases = (): BugCase[] => bugs.cases.filter((entry): entry is BugCase => entry.kind === 'bug')
  const falseCases = (): PanelCase[] => suite.cases.filter(({ label }) => !label)
  const caseOf = (id: string): PanelCase => {
    const found = suite.cases.find(entry => entry.id === id)
    if (found === undefined) throw new Error(`bench/findings holds no case ${id}`)
    return found
  }
  const locationOf = (bug: BugCase): { file: string, start: number, end: number } => {
    const found = bug.locations[OTHER_LOCATIONS[bug.id]?.index ?? 0]
    if (found === undefined) throw new Error(`${bug.id} holds no such location`)
    return found
  }

  it('passes the validation every run applies: a panel suite of 30 true cases and its false ones, with no file but suite.yaml', () => {
    expect([suite.kind, suite.name, suite.trials]).toEqual(['panel', 'findings', undefined])
    expect(suite.cases.filter(({ label }) => label)).toHaveLength(30)
    expect(bugCases()).toHaveLength(30)
    expect(falseCases()).toHaveLength(FALSE_CASES)
    expect(readdirSync(FINDINGS)).toEqual(['suite.yaml'])
  })

  it('gives each true case its bench/bugs case\'s id, repository, date and introducing commit, a range from another commit or its file, and a line inside its first location, or the one the table names', () => {
    for (const bug of bugCases()) {
      const entry = caseOf(bug.id)
      const location = locationOf(bug)
      expect([entry.repo, entry.date, entry.commit], bug.id).toEqual([bug.repo, bug.date, bug.introducingCommit])
      if (ROOT_COMMITS.includes(bug.id)) {
        expect(entry.change, bug.id).toEqual({
          paths: [location.file],
        })
      } else {
        expect(entry.change, bug.id).toEqual({
          range: expect.stringMatching(/^[0-9a-f]{40}$/),
        })
        expect('range' in entry.change && entry.change.range, bug.id).not.toBe(entry.commit)
      }
      expect(entry.finding.file, bug.id).toBe(location.file)
      expect(entry.finding.line, bug.id).toBeGreaterThanOrEqual(location.start)
      expect(entry.finding.line, bug.id).toBeLessThanOrEqual(location.end)
      expect([entry.finding.profile, entry.label, entry.labelSource], bug.id).toEqual(['security', true, 'advisory'])
      expect(entry.refutedBy, bug.id).toBeUndefined()
    }
  })

  it('gives each true case the first CWE id of its bench/bugs note as its category, and a claim that names no advisory and is not the note', () => {
    for (const bug of bugCases()) {
      const { finding } = caseOf(bug.id)
      expect(finding.category, bug.id).toBe(/CWE-\d+/.exec(bug.note ?? '')?.[0])
      expect(finding.claim, bug.id).not.toMatch(/GHSA-|CVE-|CWE-/i)
      expect(finding.claim, bug.id).not.toBe(bug.note)
      expect(finding.claim.endsWith('.'), bug.id).toBe(true)
    }
  })

  it('stands each true case\'s line on a row of a hunk of its bench/bugs patch', () => {
    for (const bug of bugCases()) {
      const { finding } = caseOf(bug.id)
      expect(firstLineOutside(splitDiff(bugs.patches.get(bug.patch) ?? ''), finding.file, finding.line, finding.line), bug.id).toBeUndefined()
    }
  })

  it('reads each false case from quorum\'s own repository, one file at its commit, labelled by hand, refuted unless the threat model refutes it', () => {
    expect(falseCases().map(({ id }) => id)).toContain(THREAT_MODEL_CASE)
    for (const entry of falseCases()) {
      expect(entry.id, entry.id).toMatch(/^quorum-0(09|10|11|16)-[a-z0-9-]+-\d+$/)
      expect([
        entry.repo,
        entry.change,
        entry.finding.profile,
        entry.label,
        entry.labelSource,
      ], entry.id).toEqual([
        'https://github.com/this-is-tobi/quorum',
        {
          paths: [entry.finding.file],
        },
        'security',
        false,
        'hand',
      ])
      const run = RUNS[runOf(entry.id)]
      expect([entry.commit, entry.date], entry.id).toEqual([run?.commit, run?.date])
      if (entry.id === THREAT_MODEL_CASE) {
        expect(entry.refutedBy, entry.id).toBeUndefined()
      } else {
        expect(entry.refutedBy?.length, entry.id).toBeGreaterThan(0)
        expect((entry.refutedBy ?? []).map(({ file }) => file), entry.id).not.toContain(entry.finding.file)
      }
    }
  })

  it('says in each false case\'s note which review kept it, discarded it or left it unreviewed and what refutes it, and when its claim is written from the notes', () => {
    const verdicts = new Map<string, number>()
    for (const entry of falseCases()) {
      const note = entry.note ?? ''
      const opening = NOTE_OPENING.exec(note)
      expect(opening, entry.id).not.toBeNull()
      const verdict = opening?.[1] ?? ''
      verdicts.set(verdict, (verdicts.get(verdict) ?? 0) + 1)
      const fromRun016 = runOf(entry.id) === '016'
      expect(fromRun016
        ? ['Kept', 'Discarded']
        : ['Kept', 'Left unreviewed'], entry.id).toContain(verdict)
      expect(note, entry.id).toContain('; refuted by ')
      const ending = opening?.[2] === 'the path reviews of'
        ? FROM_NOTES[1]
        : FROM_NOTES[0]
      expect(FROM_NOTES.filter(from => note.endsWith(from)), entry.id).toEqual(fromRun016
        ? []
        : [ending])
    }
    expect(Object.fromEntries(verdicts)).toEqual({ Kept: 12, Discarded: 10, 'Left unreviewed': 1 })
  })

  it('gives every case a date and a one-line note', () => {
    for (const entry of suite.cases) {
      expect(entry.date, entry.id).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(entry.note, entry.id).toMatch(/^[^\n]+$/)
    }
    for (const bug of bugCases()) {
      const advisory = /GHSA-\w{4}-\w{4}-\w{4}/.exec(bug.note ?? '')?.[0]
      const other = OTHER_LOCATIONS[bug.id]
      const place = other === undefined
        ? 'first location of the bench/bugs case of the same id'
        : `${ORDINALS[other.index]} location of the bench/bugs case of the same id, ${other.where}`
      expect(caseOf(bug.id).note, bug.id).toBe(`${advisory} (${caseOf(bug.id).finding.category}): a true finding, the advisory's claim at the ${place}`)
    }
  })
})
