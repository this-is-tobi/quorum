import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { resolveProfiles } from '../config/profiles.ts'
import type { ResolvedConfig } from '../config/resolve.ts'
import type { ConfigInput } from '../config/schema.ts'
import { MAX_REPORT_BYTES } from '../core/reports.ts'
import type { ScannerReport } from '../core/types.ts'
import { securityProfile } from '../profiles/security.ts'
import { reportPathsOf } from './paths.ts'
import { isReportRequest, readReports, reportRequestIssues } from './reports.ts'
import type { ReportRequest } from './reports.ts'

/** How many files the bounded reader has open at once, counted through a spy that calls through to it. */
const reading = vi.hoisted(() => ({ now: 0, peak: 0 }))
vi.mock('../config/load.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../config/load.ts')>()
  return {
    ...actual,
    readBounded: async (...given: Parameters<typeof actual.readBounded>) => {
      reading.now += 1
      reading.peak = Math.max(reading.peak, reading.now)
      try {
        return await actual.readBounded(...given)
      } finally {
        reading.now -= 1
      }
    },
  }
})

const FIXTURES = new URL('./fixtures/', import.meta.url)
const TRIVY = new URL('trivy.sarif', FIXTURES)
const NAMING = {
  prompts: { research: 'Find naming issues.', vote: 'Judge from {{lens.id}}: {{lens.question}}' },
  lenses: [
    { id: 'grounded', question: 'Is it backed by a stated convention?' },
  ],
}

/** A resolved config that runs the profiles `profiles` holds, the built-in `security` among them. */
function configOf(profiles: ConfigInput['profiles']): ResolvedConfig {
  const result = resolveProfiles({
    profiles,
    roles: { research: 'main', voter: 'main' },
    providers: ['main'],
    builtIn: new Map([
      [securityProfile.id, securityProfile],
    ]),
  })
  expect(result.issues).toEqual([])
  return { providers: {}, profiles: result.profiles, warnings: [] }
}

const ONE = configOf({ security: {} })
const TWO = configOf({ security: {}, naming: NAMING })

/** A directory of its own for the files these tests read. */
let dir = ''
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'quorum-reports-'))
  writeFileSync(join(dir, 'big.sarif'), Buffer.alloc(MAX_REPORT_BYTES + 1, 0x20))
  writeFileSync(join(dir, 'exact.sarif'), Buffer.alloc(MAX_REPORT_BYTES, 0x20))
  writeFileSync(join(dir, 'binary.sarif'), Buffer.from([0x7B, 0xFF, 0xFE, 0x7D]))
  writeFileSync(join(dir, 'prose.json'), 'not a log')
  mkdirSync(join(dir, 'folder.sarif'))
  symlinkSync(TRIVY, join(dir, 'link.sarif'))
})
afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

const REPO = reportPathsOf(undefined, '/repo')

/** What `readReports` makes of one request, the file in the temporary directory. */
async function readOne(request: ReportRequest): Promise<ScannerReport> {
  const { reports: [report] } = await readReports([request], {
    cwd: dir,
    paths: REPO,
    profiles: ['security'],
  })
  return report
}

describe('readReports', () => {
  it.each([
    [
      'does not exist',
      'missing',
      'missing.sarif',
      undefined,
    ],
    [
      'is a symbolic link to a fixture',
      'not-a-file',
      'link.sarif',
      undefined,
    ],
    [
      'is a directory',
      'not-a-file',
      'folder.sarif',
      undefined,
    ],
    [
      'is 16 MiB and one byte',
      'too-large',
      'big.sarif',
      undefined,
    ],
    [
      'holds bytes that are no UTF-8 text',
      'not-the-format',
      'binary.sarif',
      createHash('sha256').update(Buffer.from([0x7B, 0xFF, 0xFE, 0x7D])).digest('hex'),
    ],
    [
      'is named by a path that holds a NUL, which the runtime refuses with a message of its own',
      'cannot-read',
      'nul\x00.sarif',
      undefined,
    ],
  ] as const)('reads a report file that %s as %s', async (_words, problem, file, sha256) => {
    for (const format of ['sarif', 'sonarqube'] as const) {
      expect(await readOne({ format, path: file })).toEqual({
        format,
        profile: 'security',
        ...(sha256 === undefined
          ? {}
          : { sha256 }),
        problems: [problem],
        skipped: 0,
        unreadable: 0,
        issues: [],
      })
    }
  })

  it('reads a file of exactly 16 MiB as the format\'s reader reads its text, never as too large', async () => {
    expect((await readOne({ format: 'sarif', path: 'exact.sarif' })).problems).toEqual(['not-the-format'])
  })

  it('reads a text that is in no known format as not the format, with the hash of its bytes', async () => {
    expect(await readOne({ format: 'sonarqube', path: 'prose.json' })).toMatchObject({
      problems: ['not-the-format'],
      sha256: createHash('sha256').update('not a log').digest('hex'),
    })
  })

  it('hashes the bytes of the file as read, a byte-order mark included, though the reader reads the text without it', async () => {
    const bytes = Buffer.concat([
      Buffer.from([0xEF, 0xBB, 0xBF]),
      Buffer.from(JSON.stringify({
        version: '2.1.0',
        runs: [
          {
            tool: {
              driver: { name: 'Scanner' },
            },
            results: [],
          },
        ],
      })),
    ])
    writeFileSync(join(dir, 'bom.sarif'), bytes)
    expect(await readOne({ format: 'sarif', path: 'bom.sarif' })).toMatchObject({
      sha256: createHash('sha256').update(bytes).digest('hex'),
      scanner: 'Scanner',
      problems: [],
    })
  })

  it('reads one file at a time, so 16 reports never hold 16 buffers of 16 MiB at once', async () => {
    reading.peak = 0
    const request: ReportRequest = { format: 'sarif', path: 'log.sarif' }
    writeFileSync(join(dir, 'log.sarif'), JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: { name: 'Scanner' },
          },
          results: [],
        },
      ],
    }))
    const { reports } = await readReports(Array.from<ReportRequest>({ length: 8 }).fill(request), {
      cwd: dir,
      paths: REPO,
      profiles: ['security'],
    })
    expect(reports).toHaveLength(8)
    expect(reading.peak).toBe(1)
  })

  it('reads trivy.sarif with the SHA-256 of its bytes, the issues its reader reads and the profile that runs', async () => {
    const bytes = readFileSync(TRIVY)
    const report = await readOne({ format: 'sarif', path: TRIVY.pathname })
    expect(report.sha256).toBe(createHash('sha256').update(bytes).digest('hex'))
    expect(report).toMatchObject({
      format: 'sarif',
      profile: 'security',
      scanner: 'Trivy',
      problems: [],
      skipped: 0,
      unreadable: 0,
    })
    expect(report.issues.map(issue => [issue.path, issue.line])).toEqual([
      ['package-lock.json', 1],
      ['Dockerfile', 1],
      ['Dockerfile', 3],
    ])
  })

  it('reads a relative path from the working directory, and gives each request the profile it names, else the one that runs', async () => {
    writeFileSync(join(dir, 'log.sarif'), JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: { name: 'Scanner' },
          },
          results: [],
        },
      ],
    }))
    const { reports } = await readReports([
      { format: 'sarif', path: 'log.sarif', profile: 'naming' },
      { format: 'sonarqube', path: 'log.sarif' },
      {
        format: 'sarif',
        path: join(dir, 'log.sarif'),
        profile: 'security',
      },
    ], {
      cwd: dir,
      paths: REPO,
      profiles: ['naming'],
    })
    expect(reports.map(report => [report.format, report.profile, report.problems])).toEqual([
      ['sarif', 'naming', []],
      [
        'sonarqube',
        'naming',
        ['not-the-format'],
      ],
      ['sarif', 'security', []],
    ])
  })

  it('places each issue by the paths it is given', async () => {
    writeFileSync(join(dir, 'abs.sarif'), JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: { name: 'Scanner' },
          },
          results: [
            {
              ruleId: 'R',
              message: { text: 'm' },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: 'file:///repo/src/a.js' },
                    region: { startLine: 4 },
                  },
                },
              ],
            },
            {
              ruleId: 'R',
              message: { text: 'm' },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: 'file:///elsewhere/a.js' },
                    region: { startLine: 4 },
                  },
                },
              ],
            },
          ],
        },
      ],
    }))
    const request = { format: 'sarif', path: 'abs.sarif' } as const
    const { reports: [top] } = await readReports([request], {
      cwd: dir,
      paths: reportPathsOf(undefined, '/repo'),
      profiles: ['security'],
    })
    expect(top.issues.map(({ path, unmapped }) => [path, unmapped])).toEqual([
      ['src/a.js', undefined],
      [undefined, true],
    ])
    const { reports: [none] } = await readReports([request], {
      cwd: dir,
      paths: reportPathsOf(undefined, undefined),
      profiles: ['security'],
    })
    expect(none.issues.map(({ path, unmapped }) => [path, unmapped])).toEqual([
      [undefined, true],
      [undefined, true],
    ])
  })

  it('reads every request, in the order given, and none when given none', async () => {
    expect(await readReports([], {
      cwd: dir,
      paths: REPO,
      profiles: ['security'],
    })).toEqual({ reports: [], testCoverage: [] })
    const { reports } = await readReports([
      { format: 'sarif', path: 'missing.sarif' },
      { format: 'sonarqube', path: 'folder.sarif' },
      { format: 'sarif', path: 'log.sarif' },
    ], {
      cwd: dir,
      paths: REPO,
      profiles: ['security'],
    })
    expect(reports.map(report => report.problems)).toEqual([
      ['missing'],
      ['not-a-file'],
      [],
    ])
  })
})

describe('an lcov report', () => {
  const READS = configOf({
    security: {},
    reading: { ...NAMING, testCoverage: true },
  })
  const TRACEFILE = 'TN:\nSF:src/a.js\nDA:1,1\nDA:2,0\nDA:3,2\nBRDA:3,0,0,0\nend_of_record\nSF:/elsewhere/b.js\nDA:1,1\nend_of_record\n'
  const options = (): { cwd: string, paths: typeof REPO, profiles: string[] } => ({
    cwd: dir,
    paths: REPO,
    profiles: ['security'],
  })
  const sha256Of = (text: string): string => createHash('sha256').update(text).digest('hex')

  it('reads an lcov report, and refuses --lcov while no profile that runs reads test coverage', async () => {
    writeFileSync(join(dir, 'coverage.info'), TRACEFILE)
    // The file is read as the scanner reports are, and its result is a coverage report, which no profile is named for: it is in `testCoverage` and not in `reports`.
    const read = await readReports([
      { format: 'lcov', path: 'coverage.info' },
    ], options())
    expect(read.reports).toEqual([])
    expect(read.testCoverage).toEqual([
      {
        sha256: sha256Of(TRACEFILE),
        problems: [],
        unreadable: 0,
        unmapped: 1,
        files: [
          {
            path: 'src/a.js',
            lines: [
              { line: 1, hits: 1 },
              { line: 2, hits: 0 },
              { line: 3, hits: 2, missedBranch: true },
            ],
          },
        ],
      },
    ])
    // The review that runs no profile that reads test coverage is refused at the flag, once, and one that runs a profile that reads it is not.
    const refused = [
      { path: '--lcov', message: 'no profile that runs reads test coverage, as best-practices does' },
    ]
    expect(reportRequestIssues(ONE, [
      { format: 'lcov', path: 'coverage.info' },
    ])).toEqual(refused)
    expect(reportRequestIssues(ONE, [
      { format: 'lcov', path: 'a.info' },
      { format: 'lcov', path: 'b.info' },
    ])).toEqual(refused)
    expect(reportRequestIssues(READS, [
      { format: 'lcov', path: 'coverage.info' },
    ])).toEqual([])
    // A profile that reads none among profiles that do is no refusal, and no profile need be named while several run.
    expect(reportRequestIssues(configOf({
      security: {},
      naming: NAMING,
      reading: { ...NAMING, testCoverage: true },
    }), [
      { format: 'lcov', path: 'coverage.info' },
    ])).toEqual([])
    // The other flags' checks stand beside it: an lcov report is no scanner report, so it never names a profile and none is asked of it.
    expect(reportRequestIssues(ONE, [
      { format: 'sarif', path: 'a.sarif', profile: 'securty' },
      { format: 'lcov', path: 'coverage.info' },
    ])).toEqual([
      { path: '--sarif', message: 'names the profile "securty", which does not run' },
      ...refused,
    ])
    expect(reportRequestIssues(READS, [
      { format: 'sarif', path: 'a.sarif' },
    ])).toEqual([
      { path: '--sarif', message: 'must name a profile when several run' },
    ])
    // A profile that turned the reading off by testCoverage: false does not count.
    expect(reportRequestIssues(configOf({
      security: {},
      off: { ...NAMING, testCoverage: false },
    }), [
      { format: 'lcov', path: 'coverage.info' },
    ])).toEqual(refused)
  })

  it('reads each report in the order given and keeps the scanner reports and the coverage reports apart, each in its own order', async () => {
    writeFileSync(join(dir, 'first.info'), TRACEFILE)
    writeFileSync(join(dir, 'second.info'), 'SF:src/b.js\nDA:4,0\nend_of_record\n')
    const read = await readReports([
      { format: 'sarif', path: 'missing.sarif' },
      { format: 'lcov', path: 'first.info' },
      { format: 'sonarqube', path: 'folder.sarif' },
      { format: 'lcov', path: 'second.info' },
    ], options())
    expect(read.reports.map(report => [report.format, report.problems])).toEqual([
      [
        'sarif',
        ['missing'],
      ],
      [
        'sonarqube',
        ['not-a-file'],
      ],
    ])
    expect(read.testCoverage.map(report => report.files.map(file => file.path))).toEqual([
      ['src/a.js'],
      ['src/b.js'],
    ])
  })

  it.each([
    [
      'does not exist',
      'missing',
      'missing.info',
      undefined,
    ],
    [
      'is a symbolic link to a fixture',
      'not-a-file',
      'link.sarif',
      undefined,
    ],
    [
      'is a directory',
      'not-a-file',
      'folder.sarif',
      undefined,
    ],
    [
      'is 16 MiB and one byte',
      'too-large',
      'big.sarif',
      undefined,
    ],
    [
      'holds bytes that are no UTF-8 text',
      'not-the-format',
      'binary.sarif',
      createHash('sha256').update(Buffer.from([0x7B, 0xFF, 0xFE, 0x7D])).digest('hex'),
    ],
    [
      'is named by a path that holds a NUL, which the runtime refuses with a message of its own',
      'cannot-read',
      'nul\x00.info',
      undefined,
    ],
  ] as const)('reads an lcov file that %s as %s, with the checks of every report file', async (_words, problem, file, sha256) => {
    const { reports, testCoverage } = await readReports([
      { format: 'lcov', path: file },
    ], options())
    expect(reports).toEqual([])
    expect(testCoverage).toEqual([
      {
        ...sha256 === undefined
          ? {}
          : { sha256 },
        problems: [problem],
        unreadable: 0,
        unmapped: 0,
        files: [],
      },
    ])
  })

  it('reads a text that is no tracefile as not the format, with the hash of its bytes', async () => {
    writeFileSync(join(dir, 'prose.info'), 'not a tracefile')
    const [report] = (await readReports([
      { format: 'lcov', path: 'prose.info' },
    ], options())).testCoverage
    expect(report).toEqual({
      sha256: sha256Of('not a tracefile'),
      problems: ['not-the-format'],
      unreadable: 0,
      unmapped: 0,
      files: [],
    })
  })

  it('places each file by the paths it is given', async () => {
    writeFileSync(join(dir, 'absolute.info'), 'SF:/repo/src/a.js\nDA:1,1\nend_of_record\n')
    const placed = async (paths: ReturnType<typeof reportPathsOf>): Promise<string[]> => (await readReports([
      { format: 'lcov', path: 'absolute.info' },
    ], {
      cwd: dir,
      paths,
      profiles: ['security'],
    })).testCoverage.flatMap(report => report.files.map(file => file.path))
    expect(await placed(reportPathsOf(undefined, '/repo'))).toEqual(['src/a.js'])
    expect(await placed(reportPathsOf('/repo/packages/app', '/repo'))).toEqual([])
    expect(await placed(reportPathsOf(undefined, undefined))).toEqual([])
  })
})

describe('reportRequestIssues', () => {
  it('refuses a report for a profile that does not run, and one with no profile while several run', () => {
    expect(reportRequestIssues(TWO, [
      { format: 'sarif', path: 'a.sarif', profile: 'securty' },
      { format: 'sonarqube', path: 'b.json' },
    ])).toEqual([
      { path: '--sarif', message: 'names the profile "securty", which does not run' },
      { path: '--sonarqube', message: 'must name a profile when several run' },
    ])
  })

  it('takes a report that names any running profile, the built-in ones and a user\'s alike, and one with no profile while one runs', () => {
    expect(reportRequestIssues(TWO, [
      { format: 'sarif', path: 'a.sarif', profile: 'security' },
      { format: 'sonarqube', path: 'b.json', profile: 'naming' },
    ])).toEqual([])
    expect(reportRequestIssues(ONE, [
      { format: 'sarif', path: 'a.sarif' },
      { format: 'sonarqube', path: 'b.json', profile: 'security' },
    ])).toEqual([])
    expect(reportRequestIssues(ONE, [])).toEqual([])
  })

  it('says each problem once for each flag, and names a profile only when it is safe to print', () => {
    expect(reportRequestIssues(TWO, [
      { format: 'sarif', path: 'a.sarif' },
      { format: 'sarif', path: 'b.sarif' },
      { format: 'sarif', path: 'c.sarif', profile: 'team' },
      { format: 'sarif', path: 'd.sarif', profile: 'team' },
      { format: 'sonarqube', path: 'e.json' },
      {
        format: 'sonarqube',
        path: 'f.json',
        profile: 'a'.repeat(65),
      },
    ])).toEqual([
      { path: '--sarif', message: 'must name a profile when several run' },
      { path: '--sarif', message: 'names the profile "team", which does not run' },
      { path: '--sonarqube', message: 'must name a profile when several run' },
      { path: '--sonarqube', message: 'names a profile that does not run' },
    ])
  })
})

describe('isReportRequest', () => {
  it('takes an object of data with a format there is a reader for and a path that is a string, with a profile or none', () => {
    expect(isReportRequest({ format: 'sarif', path: 'a.sarif' })).toBe(true)
    expect(isReportRequest({ format: 'sonarqube', path: '', profile: 'security' })).toBe(true)
    expect(isReportRequest({ format: 'sarif', path: 'a.sarif', profile: 4 })).toBe(true)
    expect(isReportRequest(Object.assign(Object.create(null), { format: 'sarif', path: 'a.sarif' }))).toBe(true)
    expect(isReportRequest({ format: 'lcov', path: 'coverage/lcov.info' })).toBe(true)
    expect(isReportRequest({ format: 'lcov', path: 'a.info', profile: undefined })).toBe(true)
  })

  it.each([
    [
      'a format that is none of the readers\'',
      { format: 'tap', path: 'a.tap' },
    ],
    [
      'an lcov report that names a profile, which no coverage report feeds',
      { format: 'lcov', path: 'a.info', profile: 'security' },
    ],
    [
      'a format in another case',
      { format: 'SARIF', path: 'a.sarif' },
    ],
    [
      'a format every object has a property of',
      { format: 'hasOwnProperty', path: 'a.sarif' },
    ],
    [
      'a format that is no string',
      {
        format: ['sarif'],
        path: 'a.sarif',
      },
    ],
    [
      'no format',
      { path: 'a.sarif' },
    ],
    [
      'a path that is no string',
      { format: 'sarif', path: 7 },
    ],
    [
      'no path',
      { format: 'sarif' },
    ],
    ['null', null],
    ['undefined', undefined],
    ['a string', 'sarif'],
    ['an array', []],
  ])('refuses %s', (_words, request) => {
    expect(isReportRequest(request)).toBe(false)
  })
})
