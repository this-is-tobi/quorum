/** The results the reporters' specs render: a review of a range with one kept, one unreviewed and one discarded finding, a blank one, and a judge's. */

import type { Outcome } from '../core/outcome.ts'
import type { ContextDocument, ContextReport, LensVote, ProfileMeta, QuorumMeta, QuorumResult, ReviewSettings, ReviewSource, ScannerFound, Verdict } from '../core/types.ts'

const id = (start: string, length = 40): string => start.padEnd(length, 'a')
export function cast(keep: boolean): LensVote {
  return {
    angle: 'a',
    vote: { keep, reasoning: 'r' },
    error: null,
    failure: null,
  }
}
export const FAILED: LensVote = {
  angle: 'b',
  vote: null,
  error: 'x',
  failure: { kind: 'network' },
}
export const RANGE: ReviewSource = {
  kind: 'range',
  base: id('1f3a9c2'),
  mergeBase: id('0e2b8a1'),
  head: id('7b2e4d0'),
  objectFormat: 'sha1',
}
export const SQL: Verdict = {
  id: 'a1b2c3d4e5f6',
  fingerprint: 'a1b2c3d4e5f60718:1',
  profile: 'security',
  file: 'src/auth/login.ts',
  line: 42,
  category: 'CWE-89',
  summary: 'SQL built from the request\'s id parameter reaches db.query',
  evidence: ' const sql = \'SELECT * FROM users WHERE id = \' + id\n+db.query(sql)\n return rows',
  evidenceRow: 1,
  quoteMatched: true,
  foundBy: { kind: 'model' },
  keptVotes: 3,
  totalVotes: 3,
  confidence: 'high',
  votes: [
    cast(true),
    cast(true),
    cast(true),
  ],
}
export const TOKEN: Verdict = {
  id: 'b1c2d3e4f506',
  fingerprint: 'b1c2d3e4f5061728:1',
  profile: 'security',
  file: 'src/session.js',
  line: 20,
  category: 'CWE-338',
  summary: 'Session tokens come from Math.random, which is not a cryptographic generator.',
  evidence: '-  return crypto.randomBytes(32).toString(\'hex\')\n+  return Math.random().toString(36).slice(2)\n }',
  evidenceRow: 1,
  quoteMatched: true,
  foundBy: { kind: 'model' },
  keptVotes: 1,
  totalVotes: 3,
  votes: [
    cast(true),
    FAILED,
    cast(false),
  ],
}
export const UPLOAD: Verdict = {
  ...SQL,
  id: 'c1d2e3f40516',
  fingerprint: 'c1d2e3f405162738:1',
  file: 'src/upload.js',
  line: 5,
  keptVotes: 1,
  confidence: undefined,
}

/**
 * The calls a review records when its provider `p`, which its config names `m`, answered as two other models: one named for its 3
 * research calls and one for its 2 votes. The roles' tokens sum to the usage `reportMeta` records, as a review's do.
 */
export const SERVED_AS_TWO: QuorumMeta['calls'] = {
  p: {
    model: 'm',
    served: [
      { model: 'local-model-2026', calls: 3 },
      { model: 'local-model-2027', calls: 2 },
    ],
    research: {
      calls: 3,
      failed: {},
      stopped: 0,
      retried: 0,
      reused: 0,
      usage: { inputTokens: 40_000, outputTokens: 3000 },
      callMs: { total: 9000, longest: 4000 },
    },
    vote: {
      calls: 2,
      failed: {},
      stopped: 0,
      retried: 0,
      reused: 0,
      usage: { inputTokens: 8120, outputTokens: 1190 },
      callMs: { total: 5000, longest: 3000 },
    },
  },
}

/** A prompt or a lens question as a record writes it: `sha256:` and 64 hexadecimal digits, `digit` repeated. */
const hash = (digit: string): string => `sha256:${digit.repeat(64)}`

/**
 * The settings record of a review of the profile `security` through one provider `p`, as `reviewSettings` builds it from a
 * config that sets nothing but the provider: every bound its default, a header, a query and a body of safe values.
 */
export const SETTINGS: ReviewSettings = {
  runtime: {
    name: 'node',
    version: '26.12.0',
    platform: 'linux',
    arch: 'x64',
  },
  strict: false,
  concurrency: 'auto',
  exclude: [],
  partTokens: { value: 32_768, origin: 'default' },
  maxFindings: { value: 50, origin: 'default' },
  findingsCap: { value: 50, origin: 'default' },
  maxScannerIssues: { value: 50, origin: 'default' },
  maxReviewTokens: { value: 2_000_000, origin: 'default' },
  reviewTimeoutMs: { value: 1_800_000, origin: 'default' },
  providers: {
    p: {
      preset: 'ollama',
      model: 'm',
      contextTokens: 131_072,
      headers: { 'x-team': '[redacted]' },
      query: { v: '[redacted]' },
      extraBody: { reasoning_effort: 'low', api_token: '[redacted]' },
    },
  },
  profiles: {
    security: {
      research: 'p',
      lenses: {
        reachability: {
          provider: 'p',
          question: hash('1'),
        },
        impact: {
          provider: 'p',
          question: hash('2'),
        },
        defenses: {
          provider: 'p',
          question: hash('3'),
        },
      },
      prompts: {
        research: hash('a'),
        vote: hash('b'),
      },
      findings: 50,
      replyTokens: {
        research: 21_024,
        votes: { reachability: 9216, impact: 9216, defenses: null },
      },
    },
  },
}

/** The meta of `reportResult`: a profile `security` at fail-on high over three files, one binary file left out, its gap and one flag. */
export function reportMeta(): QuorumMeta {
  return {
    version: '0.6.0',
    startedAt: '2026-11-16T00:00:00.000Z',
    durationMs: 41_000,
    source: RANGE,
    settings: null,
    profiles: {
      security: {
        providers: {
          research: { id: 'p', model: 'm' },
          lenses: {},
        },
        policy: { high: 3, medium: 2, low: null },
        failOn: 'high',
        gating: true,
        invalidFindings: 0,
        rules: { listed: 0, sent: 0 },
        invalidRules: 0,
        research: {
          parts: 1,
          listed: 3,
          panel: 3,
          capped: 0,
          saturated: 0,
        },
        stages: {},
        coverage: [
          { file: 'src/auth/login.ts', status: 'reviewed' },
          {
            file: 'src/session.js',
            status: 'partial',
            left: [
              { start: 30, end: 34, reason: 'token-cap' },
            ],
          },
          { file: 'assets/logo.png', status: 'unreviewed', reason: 'binary' },
        ],
      },
    },
    usage: { inputTokens: 48_120, outputTokens: 4190 },
    calls: {},
    incomplete: [
      { profile: 'security', reason: 'binary', detail: 'the diff carries no content for 1 binary file(s), listed in meta.leftOut' },
    ],
    leftOut: [
      { file: 'assets/logo.png', reason: 'binary' },
    ],
    flags: [
      {
        code: 'hidden-characters',
        file: 'src/session.js',
        line: 20,
        detail: 'U+202E on 1 added line(s)',
      },
    ],
    context: { documents: [], reports: [] },
    adaptations: [],
  }
}

/** `kept: [SQL]`, `unreviewed: [TOKEN]`, `discarded: [UPLOAD]` and `reportMeta()`, each part replaced by `changes`, meta field by field. */
export function reportResult(changes: { readonly kept?: Verdict[], readonly unreviewed?: Verdict[], readonly discarded?: Verdict[], readonly meta?: Partial<QuorumMeta> } = {}): QuorumResult {
  return {
    kept: changes.kept ?? [SQL],
    discarded: changes.discarded ?? [UPLOAD],
    unreviewed: changes.unreviewed ?? [TOKEN],
    meta: {
      ...reportMeta(),
      ...changes.meta,
    },
  }
}

/**
 * The result of `Quorum.judge` over the finding `SQL` (its quote not matched, as a given finding has none), which `security`'s panel kept
 * `high` by 3 of 3 lenses: no research part, the one file no research read, no gap, and `meta.judged` the one finding it was given.
 */
export function judgedResult(): QuorumResult {
  const { security } = reportMeta().profiles
  return reportResult({
    kept: [
      { ...SQL, quoteMatched: false },
    ],
    unreviewed: [],
    discarded: [],
    meta: {
      profiles: {
        security: {
          ...security,
          research: {
            parts: 0,
            listed: 0,
            panel: 1,
            capped: 0,
            saturated: 0,
          },
          stages: { dedup: 2, panel: 18_000 },
          coverage: [
            { file: 'src/auth/login.ts', status: 'unreviewed', reason: 'not-researched' },
          ],
        },
      },
      incomplete: [],
      leftOut: [],
      flags: [],
      judged: { findings: 1 },
    },
  })
}

/**
 * A review with related code on, at `0c41d7e`, the merge base: its one kept `security` finding at `src/api/files.ts:42` was given the definition of
 * `safeJoin` (`src/lib/paths.ts:9-31`) and a caller of `serve` (`src/api/routes.ts:118-125`), of which its `reachability` vote carried the first and its
 * `defenses` vote both, the `impact` lens asking for none. The review worked out 4 findings' related code and gave 3 some: 7 excerpts of 9412 bytes, 12
 * comment lines left out, 2 names too common and 1 excerpt past a vote's room.
 */
export function relatedResult(): QuorumResult {
  const commit = id('0c41d7e')
  const { security } = reportMeta().profiles
  return reportResult({
    kept: [
      {
        ...SQL,
        file: 'src/api/files.ts',
        line: 42,
        category: 'CWE-22',
        summary: 'The requested name reaches the file system through safeJoin without a check.',
        evidence: ' export function serve(root, name) {\n+  const target = safeJoin(root, name)\n   return readFile(target)',
        evidenceRow: 1,
        votes: [
          {
            ...cast(true),
            angle: 'reachability',
            relatedCode: 1,
          },
          {
            ...cast(true),
            angle: 'impact',
          },
          {
            ...cast(true),
            angle: 'defenses',
            relatedCode: 2,
          },
        ],
        relatedCode: {
          excerpts: [
            {
              file: 'src/lib/paths.ts',
              start: 9,
              end: 31,
              kind: 'definition',
              name: 'safeJoin',
              bytes: 1130,
              commentLines: 4,
            },
            {
              file: 'src/api/routes.ts',
              start: 118,
              end: 125,
              kind: 'caller',
              name: 'serve',
              bytes: 410,
            },
          ],
          dropped: {
            leftToDiff: 0,
            tooCommon: 0,
            member: 0,
            moreNames: 0,
            pastCap: 0,
            notSource: 0,
            held: 0,
            overRoom: 1,
            unreadable: 0,
          },
        },
      },
    ],
    unreviewed: [],
    discarded: [],
    meta: {
      source: {
        kind: 'range',
        base: id('1f3a9c2'),
        mergeBase: commit,
        head: id('7b2e4d0'),
        objectFormat: 'sha1',
      },
      profiles: {
        security: {
          ...security,
          coverage: [
            { file: 'src/api/files.ts', status: 'reviewed' },
          ],
        },
      },
      incomplete: [],
      leftOut: [],
      flags: [],
      relatedCode: {
        status: 'on',
        commit,
        rules: 'b'.repeat(64),
        findings: 4,
        given: 3,
        excerpts: 7,
        bytes: 9412,
        commentLines: 12,
        dropped: {
          leftToDiff: 0,
          tooCommon: 2,
          member: 0,
          moreNames: 0,
          noFunction: 0,
          pastCap: 0,
          notSource: 0,
          overRoom: 1,
          unreadable: 0,
          noRow: 0,
          citedFile: 0,
          reviewCap: 0,
          stopped: 0,
        },
        held: { credential: 0, hidden: 0, addressed: 0 },
      },
    },
  })
}

/** `result` as a review with related code off records it: no `relatedCode` on a finding, on a vote or in the meta, the rest as it was. */
export function withoutRelatedCode(result: QuorumResult): QuorumResult {
  const bare = (verdict: Verdict): Verdict => {
    const { relatedCode: _code, votes, ...rest } = verdict
    return {
      ...rest,
      votes: votes.map(({ relatedCode: _count, quotesRelatedCode: _quotes, ...vote }) => vote),
    }
  }
  const { relatedCode: _meta, ...meta } = result.meta
  return {
    kept: result.kept.map(bare),
    discarded: result.discarded.map(bare),
    unreviewed: result.unreviewed.map(bare),
    meta,
  }
}

/** A document the review read: `security`'s guidelines as its own text, 1830 bytes, nothing removed from it; `changes` replaces its fields. */
export function contextDocument(changes: Partial<ContextDocument> = {}): ContextDocument {
  return {
    profile: 'security',
    kind: 'guidelines',
    origin: 'profile',
    status: 'read',
    bytes: 1830,
    removed: { characters: 0, comments: 0, entities: 0 },
    ...changes,
  }
}

/** A scanner report the review read for `security`: a SARIF log of Semgrep's, read whole, whose four issues ended as two candidates (one file-level), one outside the change and one on an unchanged line; `changes` replaces its fields. */
export function contextReport(changes: Partial<ContextReport> = {}): ContextReport {
  return {
    format: 'sarif',
    profile: 'security',
    scanner: 'Semgrep',
    sha256: 'e'.repeat(64),
    status: 'read',
    problems: [],
    issues: {
      listed: 4,
      used: 2,
      fileLevel: 1,
      held: 0,
      unmapped: 0,
      notInChange: 1,
      leftOut: 0,
      unchanged: 1,
      capped: 0,
      skipped: 0,
      unreadable: 0,
    },
    ...changes,
  }
}

/** A coverage report the review read: an lcov tracefile that lists 3 of the change's 4 files, whose changed lines ended 9 with zero hits, 1 with a missed branch, 6 not measured and 40 covered; `changes` replaces its fields. */
export function coverageRecord(changes: Partial<ContextReport> = {}): ContextReport {
  return {
    format: 'lcov',
    sha256: 'f'.repeat(64),
    status: 'read',
    problems: [],
    lines: {
      changedFiles: 4,
      measuredFiles: 3,
      covered: 40,
      partial: 1,
      zero: 9,
      notMeasured: 6,
      unmapped: 0,
      unreadable: 0,
    },
    ...changes,
  }
}

/** The meta of the profile `security` of `reportMeta`, as a review that read test coverage records it: `testCoverage` is `read` or `none`, or absent for a profile that reads none. */
export function coverageProfile(testCoverage?: 'read' | 'none'): ProfileMeta {
  return {
    ...reportMeta().profiles.security,
    ...testCoverage === undefined
      ? {}
      : { testCoverage },
  }
}

/** What a scanner found, as a verdict records it, over the fixture's finding `base`: Trivy's, report 0, rule `CVE-0000-0001`, level `error`; `changes` replaces the scanner's fields. */
export function foundByScanner(base: Verdict, changes: Partial<ScannerFound> = {}): Verdict {
  return {
    ...base,
    foundBy: {
      kind: 'scanner',
      report: 0,
      scanner: 'Trivy',
      ruleId: 'CVE-0000-0001',
      level: 'error',
      ...changes,
    },
  }
}

/** A finding Trivy gave on a lock file, which its report gives no line for, so it stands on the file's first changed line, 300. */
export const TRIVY: Verdict = foundByScanner({
  ...SQL,
  id: 'd1e2f3040516',
  fingerprint: 'd1e2f30405162738:1',
  file: 'package-lock.json',
  line: 300,
  category: 'CVE-0000-0001',
  summary: 'The locked version of a library is affected by CVE-0000-0001.',
  evidence: ' a\n+b\n c',
}, { fileLevel: true })

export const SQLI = 'javascript.lang.security.audit.sqli.node-postgres-sqli'

/** An issue Semgrep gave that the panel dismissed: no lens kept it. */
export function dismissedAt(file: string, line: number, changes: Partial<Verdict> = {}, rule = SQLI): Verdict {
  return foundByScanner({
    ...UPLOAD,
    file,
    line,
    category: rule,
    keptVotes: 0,
    totalVotes: 3,
    votes: [
      cast(false),
      cast(false),
      cast(false),
    ],
    ...changes,
  }, {
    report: 1,
    scanner: 'Semgrep OSS',
    ruleId: rule,
    level: 'warning',
  })
}

/** The two reports of the scanner fixtures: Trivy's, read whole, and Semgrep's, read in part. */
export const SCANNER_REPORTS: ContextReport[] = [
  contextReport({
    scanner: 'Trivy',
    issues: {
      listed: 14,
      used: 1,
      fileLevel: 1,
      held: 0,
      unmapped: 0,
      notInChange: 13,
      leftOut: 0,
      unchanged: 0,
      capped: 0,
      skipped: 0,
      unreadable: 0,
    },
  }),
  contextReport({
    scanner: 'Semgrep OSS',
    status: 'partial',
    problems: ['unmapped-paths'],
    issues: {
      listed: 3,
      used: 1,
      fileLevel: 0,
      held: 0,
      unmapped: 2,
      notInChange: 0,
      leftOut: 0,
      unchanged: 0,
      capped: 0,
      skipped: 0,
      unreadable: 0,
    },
  }),
]

/** The context of a review that read the two reports, which a verdict a scanner found names by the place of its report. */
export const SCANNED_CONTEXT: QuorumMeta['context'] = { documents: [], reports: SCANNER_REPORTS }

/** A review of the two reports: Trivy's finding kept and `discarded`, by default Semgrep's issue at `src/db.js:12`, dismissed. */
export function scannedResult(discarded: Verdict[] = [
  dismissedAt('src/db.js', 12),
]): QuorumResult {
  return reportResult({
    kept: [TRIVY],
    unreviewed: [],
    discarded,
    meta: { context: SCANNED_CONTEXT },
  })
}

/** A review of a blank diff: no finding, no file, no gap, no usage, 3 ms; `meta` replaces its fields. */
export function blankResult(meta: Partial<QuorumMeta> = {}): QuorumResult {
  const { usage: _usage, ...base } = reportMeta()
  return {
    kept: [],
    discarded: [],
    unreviewed: [],
    meta: {
      ...base,
      durationMs: 3,
      source: { kind: 'diff' },
      profiles: {
        security: {
          ...base.profiles.security,
          research: {
            parts: 0,
            listed: 0,
            panel: 0,
            capped: 0,
            saturated: 0,
          },
          coverage: [],
        },
      },
      incomplete: [],
      leftOut: [],
      flags: [],
      ...meta,
    },
  }
}

export const FINDINGS: Outcome = { status: 'findings', exitCode: 1, lifted: false }
export const INCOMPLETE: Outcome = { status: 'incomplete', exitCode: 4, lifted: false }
export const INTERRUPTED: Outcome = { status: 'interrupted', exitCode: 130, lifted: false }
export const PASS: Outcome = { status: 'pass', exitCode: 0, lifted: false }
export const LIFTED: Outcome = { status: 'pass', exitCode: 0, lifted: true }
