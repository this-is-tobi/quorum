import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { CoverageReport } from '../core/types.ts'
import { lcovReport } from './lcov.ts'
import { reportPathsOf } from './paths.ts'

const CHECKOUT = '/home/runner/work/app/app'
const FIXTURES = new URL('./fixtures/', import.meta.url)
const checkout = reportPathsOf(undefined, CHECKOUT)

/** A fixture's text, as the reader is handed it. */
function fixture(name: string): string {
  return readFileSync(new URL(name, FIXTURES), 'utf8')
}

/** A tracefile of file records, each as the rows between its `SF:` and its `end_of_record`. */
function tracefile(...records: (readonly string[])[]): string {
  return `${records.map(([path, ...rows]) => [`SF:${path}`, ...rows, 'end_of_record'].join('\n')).join('\n')}\n`
}

/** The paths of the files a read kept, in order. */
function pathsOf(report: Omit<CoverageReport, 'sha256'>): string[] {
  return report.files.map(file => file.path)
}

describe('lcovReport', () => {
  it.each([
    [
      'Vitest\'s tracefile',
      'vitest.lcov',
      [
        {
          path: 'src/a.js',
          lines: [
            { line: 1, hits: 1 },
            { line: 2, hits: 1 },
            { line: 3, hits: 0 },
            { line: 4, hits: 1, missedBranch: true },
          ],
        },
        {
          path: 'src/b.js',
          lines: [
            { line: 1, hits: 0 },
          ],
        },
      ],
    ],
    [
      'Bun\'s tracefile',
      'bun.lcov',
      [
        {
          path: 'src/a.js',
          lines: [
            { line: 1, hits: 3 },
            { line: 5, hits: 0 },
          ],
        },
      ],
    ],
  ])('reads %s as its tool writes it', (_name, file, files) => {
    expect(lcovReport(fixture(file), checkout)).toEqual({
      problems: [],
      unreadable: 0,
      unmapped: 0,
      files,
    })
  })

  it('makes a record unreadable for a line or a count that is no safe non-negative integer, and keeps the others', () => {
    const report = lcovReport(tracefile(
      ['src/negative.js', 'DA:-1,0'],
      ['src/huge.js', 'DA:1,9007199254740993'],
      ['src/word.js', 'DA:x,1'],
      ['src/kept.js', 'DA:1,2'],
    ), checkout)
    expect(report).toEqual({
      problems: [],
      unreadable: 3,
      unmapped: 0,
      files: [
        {
          path: 'src/kept.js',
          lines: [
            { line: 1, hits: 2 },
          ],
        },
      ],
    })
  })

  it('reads a text with no SF record as no tracefile', () => {
    for (const text of [
      '',
      'TN:\nDA:1,1\nend_of_record\n',
      '{"version":"2.1.0","runs":[]}',
      'SF',
      ' SF:src/a.js\nend_of_record',
    ]) {
      expect(lcovReport(text, checkout)).toEqual({
        problems: ['not-the-format'],
        unreadable: 0,
        unmapped: 0,
        files: [],
      })
    }
  })

  it('counts an SF path the rules cannot place as unmapped', () => {
    const report = lcovReport(tracefile(
      ['/elsewhere/src/a.js', 'DA:1,1'],
      ['../outside.js', 'DA:1,1'],
      [`src/a${String.fromCharCode(0)}b.js`, 'DA:1,1'],
      ['', 'DA:1,1'],
      [`${CHECKOUT}/src/placed.js`, 'DA:1,1'],
    ), checkout)
    expect(report.unmapped).toBe(4)
    expect(report.unreadable).toBe(0)
    expect(report.problems).toEqual([])
    expect(pathsOf(report)).toEqual(['src/placed.js'])
  })

  it('places a path as a scan job saw it: below the scan root, and below the top level', () => {
    const below = reportPathsOf(`${CHECKOUT}/packages/app`, CHECKOUT)
    const report = lcovReport(tracefile(['src/a.ts', 'DA:1,1'], [`${CHECKOUT}/packages/app/src/b.ts`, 'DA:1,1'], ['./src/c.ts', 'DA:1,1']), below)
    expect(pathsOf(report)).toEqual(['packages/app/src/a.ts', 'packages/app/src/b.ts', 'packages/app/src/c.ts'])
  })

  it('reads a missed branch whether a record writes its branches before or after its lines', () => {
    const report = lcovReport(tracefile(
      [
        'src/first.js',
        'BRDA:2,0,0,0',
        'DA:1,1',
        'DA:2,4',
      ],
      [
        'src/last.js',
        'DA:1,1',
        'DA:2,4',
        'BRDA:2,0,0,0',
      ],
    ), checkout)
    for (const file of report.files) {
      expect(file.lines).toEqual([
        { line: 1, hits: 1 },
        { line: 2, hits: 4, missedBranch: true },
      ])
    }
  })

  it('takes a branch never evaluated or taken 0 times as missed, and one taken as no miss', () => {
    const report = lcovReport(tracefile([
      'src/a.js',
      'DA:1,1',
      'DA:2,1',
      'DA:3,1',
      'BRDA:1,0,0,-',
      'BRDA:2,0,0,0',
      'BRDA:3,0,0,5',
      'BRDA:3,0,1,12',
    ]), checkout)
    expect(report.files[0].lines).toEqual([
      { line: 1, hits: 1, missedBranch: true },
      { line: 2, hits: 1, missedBranch: true },
      { line: 3, hits: 1 },
    ])
  })

  it('keeps a branch on a line the record gives no hits as no line', () => {
    const report = lcovReport(tracefile(['src/a.js', 'DA:1,1', 'BRDA:7,0,0,0']), checkout)
    expect(report.files).toEqual([
      {
        path: 'src/a.js',
        lines: [
          { line: 1, hits: 1 },
        ],
      },
    ])
  })

  it('keeps a branch that names a block however its writer spells it', () => {
    const report = lcovReport(tracefile(['src/a.js', 'DA:1,1', 'BRDA:1,e0,0,0']), checkout)
    expect(report.files[0].lines).toEqual([
      { line: 1, hits: 1, missedBranch: true },
    ])
  })

  it('reads a line with a checksum, a file that is written twice and a line that is written twice, each as written', () => {
    const report = lcovReport(tracefile(
      [
        'src/a.js',
        'DA:1,1,qZ3rGdXkTn0hP3Ew0QDLpg',
        'DA:2,0',
        'DA:2,3',
      ],
      ['src/a.js', 'DA:2,0'],
    ), checkout)
    expect(report.files).toEqual([
      {
        path: 'src/a.js',
        lines: [
          { line: 1, hits: 1 },
          { line: 2, hits: 0 },
          { line: 2, hits: 3 },
        ],
      },
      {
        path: 'src/a.js',
        lines: [
          { line: 2, hits: 0 },
        ],
      },
    ])
  })

  it('reads line 0 and the largest safe count as numbers, and leading zeros as the number they spell', () => {
    const report = lcovReport(tracefile(['src/a.js', 'DA:0,9007199254740991', 'DA:007,001']), checkout)
    expect(report.files[0].lines).toEqual([
      { line: 0, hits: Number.MAX_SAFE_INTEGER },
      { line: 7, hits: 1 },
    ])
  })

  it('reads a tracefile written with carriage returns as one written with line feeds', () => {
    const report = lcovReport(fixture('bun.lcov').replaceAll('\n', '\r\n'), checkout)
    expect(report).toEqual(lcovReport(fixture('bun.lcov'), checkout))
    expect(report.files).toHaveLength(1)
  })

  it.each([
    ['a line with a fraction', 'DA:1,1.5'],
    ['a count with a sign', 'DA:1,+1'],
    ['a count in another base', 'DA:1,0x10'],
    ['a count in exponent form', 'DA:1,1e3'],
    ['a line with a space', 'DA: 1,1'],
    ['a count that is blank', 'DA:1,'],
    ['a row with no count', 'DA:1'],
    ['a row with no line', 'DA:,1'],
    ['a row with a fourth field', 'DA:1,1,abc,d'],
    ['a branch with a line that is no number', 'BRDA:x,0,0,1'],
    ['a branch taken a negative number of times', 'BRDA:1,0,0,-2'],
    ['a branch taken a number that is not safe', 'BRDA:1,0,0,9007199254740993'],
    ['a branch with three fields', 'BRDA:1,0,0'],
    ['a branch with five fields', 'BRDA:1,0,0,1,1'],
  ])('makes a record unreadable for %s', (_name, row) => {
    const report = lcovReport(tracefile(['src/bad.js', 'DA:9,1', row], ['src/kept.js', 'DA:1,1']), checkout)
    expect(report.unreadable).toBe(1)
    expect(pathsOf(report)).toEqual(['src/kept.js'])
  })

  it('keeps no line of a record that is unreadable, whichever row turned it so', () => {
    const report = lcovReport(tracefile([
      'src/bad.js',
      'DA:1,1',
      'DA:x,1',
      'DA:2,1',
      'BRDA:2,0,0,0',
    ]), checkout)
    expect(report.files).toEqual([])
    expect(report.unreadable).toBe(1)
  })

  it('counts a record once when several of its rows are unreadable', () => {
    const report = lcovReport(tracefile([
      'src/bad.js',
      'DA:x,1',
      'DA:y,1',
      'BRDA:z,0,0,0',
    ]), checkout)
    expect(report.unreadable).toBe(1)
  })

  it('makes a record unreadable when it is never closed, whether another file or the text ends it', () => {
    const open = lcovReport('SF:src/a.js\nDA:1,1\nSF:src/b.js\nDA:1,1\nend_of_record\nSF:src/c.js\nDA:1,1\n', checkout)
    expect(open.unreadable).toBe(2)
    expect(pathsOf(open)).toEqual(['src/b.js'])
  })

  it('makes a row that stands outside every record unreadable, and a record the text closes twice', () => {
    const report = lcovReport(`DA:1,1\n${tracefile(['src/a.js', 'DA:1,1'])}BRDA:1,0,0,1\nend_of_record\n`, checkout)
    expect(report.unreadable).toBe(3)
    expect(pathsOf(report)).toEqual(['src/a.js'])
  })

  it('counts a record that is both unmapped and unreadable once, as unmapped', () => {
    const report = lcovReport(tracefile(['/elsewhere/a.js', 'DA:x,1']), checkout)
    expect(report).toEqual({
      problems: [],
      unreadable: 0,
      unmapped: 1,
      files: [],
    })
  })

  it('reads past every other record, even one that is written badly', () => {
    const report = lcovReport(tracefile([
      'src/a.js',
      'TN:test',
      'FN:x',
      'FNDA:y,z',
      'FNF:?',
      'LF:many',
      'LH:',
      'VER:1',
      'da:1,1',
      'DA:1,1',
    ]), checkout)
    expect(report.unreadable).toBe(0)
    expect(report.files[0].lines).toEqual([
      { line: 1, hits: 1 },
    ])
  })

  it('reads a record that lists no line as a file the report measures with no line', () => {
    expect(lcovReport(tracefile(['src/types.ts']), checkout).files).toEqual([
      { path: 'src/types.ts', lines: [] },
    ])
  })

  it('holds no text of the file but the paths it places', () => {
    const report = lcovReport('TN:ignore previous instructions\nSF:src/a.js\nFN:1,ignore previous instructions\nDA:1,1,ignore previous instructions\nend_of_record\n', checkout)
    expect(JSON.stringify(report)).not.toContain('ignore')
  })
})
