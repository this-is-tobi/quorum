import { describe, expect, it } from 'vitest'
import { namesIn } from '../git/grep.ts'
import { GREP_NAME } from '../git/run.ts'
import { splitDiff } from './diff.ts'
import { LANGUAGES, MAX_ROW_LENGTH } from './languages.ts'
import { changeDefines, citedRowOf, climb, isInstructionsName, lookupNames, readableForRelated, RELATED_VALUES, relatedCommit, rowNames, selectRelated, touchedPaths } from './related.ts'
import type { Language, LanguageId } from './languages.ts'
import type { CitedRow, Name, RelatedScope } from './related.ts'
import type { Finding, RelatedHit, ReviewSource } from './types.ts'

describe('readableForRelated', () => {
  it.each<[string, boolean]>([
    ['src/lib.ts', true],
    ['vendor/lib.ts', false],
    ['src/lib.test.ts', false],
    ['CLAUDE.md', false],
    ['.cursor/rules/helper.ts', false],
    ['docs/Review.MD', false],
    ['src/.env.local.ts', false],
    ['src/lib.c', false],
  ])('admits %s to the listing: %s', (path, admitted) => {
    expect(readableForRelated(path)).toBe(admitted)
  })
})

describe('isInstructionsName', () => {
  it.each<[string, boolean]>([
    ['AGENTS.md', true],
    ['.github/copilot-instructions.md', true],
    ['x.instructions.md', true],
    ['.windsurfrules', true],
    // Whatever the case, and a directory of rules however deep.
    ['docs/Review.MD', true],
    ['web/.cursor/rules/style.mdc', true],
    // Only GitHub's own directory holds the file Copilot reads.
    ['src/copilot-instructions.md', false],
  ])('reads %s as a name like instructions: %s', (path, instructions) => {
    expect(isInstructionsName(path)).toBe(instructions)
  })
})

describe('relatedCommit', () => {
  const sha1 = 'sha1'

  it('gives a range\'s merge base, local changes\' HEAD, a path review\'s commit, none for a diff and null before a first commit', () => {
    const range: ReviewSource = {
      kind: 'range',
      base: '1'.repeat(40),
      mergeBase: '2'.repeat(40),
      head: '3'.repeat(40),
      objectFormat: sha1,
    }
    const local: ReviewSource = {
      kind: 'local',
      head: '4'.repeat(40),
      objectFormat: sha1,
    }
    const staged: ReviewSource = {
      kind: 'staged',
      head: '5'.repeat(40),
      objectFormat: sha1,
    }
    const paths: ReviewSource = {
      kind: 'paths',
      commit: '6'.repeat(40),
      paths: ['src'],
      skips: true,
      objectFormat: sha1,
    }
    const unborn: ReviewSource = { kind: 'staged', head: null, objectFormat: sha1 }
    expect(relatedCommit(range)).toBe('2'.repeat(40))
    expect(relatedCommit(local)).toBe('4'.repeat(40))
    expect(relatedCommit(staged)).toBe('5'.repeat(40))
    expect(relatedCommit(paths)).toBe('6'.repeat(40))
    expect(relatedCommit({ kind: 'diff' })).toBeUndefined()
    expect(relatedCommit(unborn)).toBeNull()
  })
})

describe('rELATED_VALUES', () => {
  it('lets the definition rules read every row a lookup keeps', () => {
    // A hit of at most rowBytes bytes is at most that many UTF-16 code units, so the row cap never refuses one.
    expect(MAX_ROW_LENGTH).toBeGreaterThanOrEqual(RELATED_VALUES.rowBytes)
  })
})

function language(id: LanguageId): Language {
  const found = LANGUAGES.find(entry => entry.id === id)
  if (found === undefined) throw new Error(`no language ${id}`)
  return found
}

const TS = language('typescript')

/** The names as a person reads them: a member with a dot before it. */
function shown(names: readonly Name[]): string[] {
  return names.map(name => name.member
    ? `.${name.text}`
    : name.text)
}

/** A cited row of `file`, written by hand: the row at `index` of `rows`. */
function cited(rows: readonly string[], index: number, options: { readonly language?: Language, readonly file?: string, readonly header?: string } = {}): CitedRow {
  return {
    file: options.file ?? 'src/a/z.ts',
    line: index + 1,
    text: rows[index] as string,
    language: options.language ?? TS,
    rows,
    index,
    ...options.header === undefined
      ? {}
      : { header: options.header },
  }
}

describe('rowNames', () => {
  it('names a row\'s identifiers in order, bare before members, less literals, comments, keywords and short ones', () => {
    const row = '  const data = await fs.readFile(safeJoin(uploads, name), \'utf8\') // safeJoin checks'
    const { names, more } = rowNames(row, TS)
    expect(shown(names)).toEqual([
      'data',
      'safeJoin',
      'uploads',
      'name',
      '.readFile',
    ])
    expect(more).toBe(0)
  })

  it('looks up at most 8 names and counts the rest', () => {
    const { names, more } = rowNames('run(alpha, bravo, charlie, delta, echo, foxtrot, golf, hotel, india, juliet)', TS)
    expect(shown(names)).toEqual([
      'run',
      'alpha',
      'bravo',
      'charlie',
      'delta',
      'echo',
      'foxtrot',
      'golf',
    ])
    expect(more).toBe(3)
  })

  it('names nothing of a number\'s tail or of a word that goes on past ASCII', () => {
    const acute = String.fromCharCode(0xE9)
    expect(rowNames('0x1Fab', TS).names).toEqual([])
    expect(rowNames(`caf${acute}`, TS).names).toEqual([])
  })

  it('reads a member after one dot, spaces skipped, and a spread as bare', () => {
    const { names } = rowNames('  run(cfg?.retries, ...extras, base . offset)', TS)
    expect(shown(names)).toEqual([
      'run',
      'cfg',
      'extras',
      'base',
      '.retries',
      '.offset',
    ])
  })

  it('keeps a name that is both bare and member once, as bare', () => {
    expect(shown(rowNames('items.total + total', TS).names)).toEqual(['items', 'total'])
    expect(shown(rowNames('total + items.total', TS).names)).toEqual(['total', 'items'])
  })

  it('keeps a name of 64 characters, drops one of 65, and every name is one a lookup accepts', () => {
    const { names } = rowNames(`  ${'a'.repeat(65)}(${'b'.repeat(64)}, short_name)`, TS)
    expect(shown(names)).toEqual([
      'b'.repeat(64),
      'short_name',
    ])
    for (const name of names) expect(GREP_NAME.test(name.text)).toBe(true)
  })

  // A row of each other language, with a member, a keyword and, for PHP, the variables that are never looked up.
  it.each<[LanguageId, string, string[]]>([
    [
      'python',
      '    result = self.store.fetch_value(user_key) if ready else None',
      [
        'result',
        'user_key',
        'ready',
        '.store',
        '.fetch_value',
      ],
    ],
    [
      'go',
      '\treturn store.Fetch(ctx, key), nil',
      ['store', 'ctx', 'key', '.Fetch'],
    ],
    [
      'php',
      '        return array_filter($this->items, \'strlen\') ?: static::build($input);',
      ['array_filter', '.items', '.build'],
    ],
    [
      'ruby',
      '    result = store.fetch_value(user_key) unless ready? || nil',
      [
        'result',
        'store',
        'user_key',
        'ready',
        '.fetch_value',
      ],
    ],
    [
      'rust',
      '    let result = store::load(&user_key)?.parse_value(Self::DEFAULT);',
      [
        'result',
        'store',
        'user_key',
        '.load',
        '.parse_value',
        '.DEFAULT',
      ],
    ],
    [
      'java',
      '        final Result result = this.store.fetchValue(userKey);',
      [
        'Result',
        'result',
        'userKey',
        '.store',
        '.fetchValue',
      ],
    ],
    [
      'csharp',
      '        var result = await _store.FetchValue(userKey);',
      [
        'result',
        '_store',
        'userKey',
        '.FetchValue',
      ],
    ],
    [
      'javascript',
      '  const result = await store?.fetchValue(userKey) ?? defaults.result',
      [
        'result',
        'store',
        'userKey',
        'defaults',
        '.fetchValue',
      ],
    ],
  ])('names a %s row', (id, row, expected) => {
    const { names } = rowNames(row, language(id))
    expect(shown(names)).toEqual(expected)
    for (const name of names) expect(GREP_NAME.test(name.text)).toBe(true)
  })
})

describe('rowNames and the attribution of a lookup\'s records', () => {
  const acute = String.fromCharCode(0xE9)
  const mathX = String.fromCodePoint(0x1D465)
  const arabicThree = String.fromCharCode(0x663)
  const combining = String.fromCharCode(0x301)
  const emoji = String.fromCodePoint(0x1F600)

  // Each row: the names it gives, and the words it drops for the character right before or after them.
  it.each<[string, string, string[], string[]]>([
    [
      'a non-ASCII letter after',
      `alpha${acute} beta`,
      ['beta'],
      ['alpha'],
    ],
    [
      'a non-ASCII letter before',
      `${acute}gamma delta`,
      ['delta'],
      ['gamma'],
    ],
    [
      'an astral letter after',
      `epsilon${mathX} zeta`,
      ['zeta'],
      ['epsilon'],
    ],
    [
      'an astral letter before',
      `${mathX}theta iota`,
      ['iota'],
      ['theta'],
    ],
    [
      'a non-ASCII digit after',
      `kappa${arabicThree} lambda`,
      ['lambda'],
      ['kappa'],
    ],
    [
      'a non-ASCII digit before',
      `${arabicThree}sigma tau`,
      ['tau'],
      ['sigma'],
    ],
    [
      'a combining mark after',
      `gamma${combining} delta`,
      ['gamma', 'delta'],
      [],
    ],
    [
      'an emoji before',
      `${emoji}omega`,
      ['omega'],
      [],
    ],
    [
      'a dollar sign that ends a name',
      'price$ cost',
      ['price$', 'cost'],
      [],
    ],
    [
      'ASCII digits',
      '0x1Fab zebra7 7alpha',
      ['zebra7'],
      ['x1Fab', 'alpha'],
    ],
  ])('gives the names a lookup attributes to the row, none it does not: %s', (_label, row, kept, dropped) => {
    const { names } = rowNames(row, TS)
    expect(names.map(name => name.text)).toEqual(kept)
    for (const name of kept) expect(namesIn(row, [name])).toEqual([name])
    for (const word of dropped) expect(namesIn(row, [word])).toEqual([])
    // Every word of the row that is no keyword and fits the length bounds is a name or one of the dropped.
    const words = [
      ...row.matchAll(/[A-Z_$][\w$]*/gi),
    ].map(match => match[0]).filter(word => word.length >= 3 && !TS.keywords.has(word))
    expect(words.toSorted()).toEqual([
      ...kept,
      ...dropped,
    ].toSorted())
  })
})

/** A change of `src/store.ts` with three hunks: one that adds, one whose `@@` line names the function, one that only deletes. */
const STORE_DIFF = [
  'diff --git a/src/store.ts b/src/store.ts',
  'index 1111111..2222222 100644',
  '--- a/src/store.ts',
  '+++ b/src/store.ts',
  '@@ -10,4 +10,5 @@ export class Store {',
  '   async fetchValue(key: string): Promise<string> {',
  '-    const data = await load(key)',
  '+    const data = await load(safeJoin(root, key))',
  '+    log(data)',
  '     return data',
  '   }',
  '@@ -50,3 +51,3 @@ export function outerFn(a, b) {',
  '   prepare(a)',
  '-  old()',
  '+  fresh(b)',
  '   done(a)',
  '@@ -70,2 +70,0 @@',
  '-  gone()',
  '-  alsoGone()',
  'diff --git a/vendor/lib.ts b/vendor/lib.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/vendor/lib.ts',
  '@@ -0,0 +1 @@',
  '+export const vendored = 1',
  '',
].join('\n')

const MODEL: Pick<Finding, 'foundBy'> = {
  foundBy: { kind: 'model' },
}

describe('citedRowOf', () => {
  const sections = splitDiff(STORE_DIFF)

  it('finds the cited row on the new side, with the rows around it and the hunk\'s function text', () => {
    const row = citedRowOf(sections, { file: 'src/store.ts', line: 11, ...MODEL }, 'change')
    expect(row).toEqual({
      file: 'src/store.ts',
      line: 11,
      text: '    const data = await load(safeJoin(root, key))',
      language: TS,
      rows: [
        '  async fetchValue(key: string): Promise<string> {',
        '    const data = await load(safeJoin(root, key))',
        '    log(data)',
        '    return data',
        '  }',
      ],
      index: 1,
      header: 'export class Store {',
    })
    // A context row is a new-side row too, and a hunk with no function text has no header.
    expect(citedRowOf(sections, { file: 'src/store.ts', line: 13, ...MODEL }, 'change')).toMatchObject({ text: '    return data', index: 3 })
    expect(citedRowOf(sections, { file: 'src/store.ts', line: 52, ...MODEL }, 'change')).toMatchObject({ text: '  fresh(b)', header: 'export function outerFn(a, b) {' })
  })

  it('reads a CRLF diff\'s rows without their carriage return', () => {
    const crlf = splitDiff(STORE_DIFF.replaceAll('\n', '\r\n'))
    const row = citedRowOf(crlf, { file: 'src/store.ts', line: 11, ...MODEL }, 'change')
    expect(row).toMatchObject({ text: '    const data = await load(safeJoin(root, key))', header: 'export class Store {' })
    expect((row as CitedRow).rows.some(text => text.includes('\r'))).toBe(false)
  })

  it('finds none for a file-level candidate, a deletion-only hunk, a line no hunk shows, and a file the diff lacks', () => {
    const scanner: Pick<Finding, 'foundBy'> = {
      foundBy: {
        kind: 'scanner',
        report: 0,
        scanner: 'lint',
        ruleId: 'rule',
        level: 'warning',
        fileLevel: true,
      },
    }
    expect(citedRowOf(sections, { file: 'src/store.ts', line: 11, ...scanner }, 'change')).toBe('no-row')
    expect(citedRowOf(sections, { file: 'src/store.ts', line: 70, ...MODEL }, 'change')).toBe('no-row')
    expect(citedRowOf(sections, { file: 'src/store.ts', line: 40, ...MODEL }, 'change')).toBe('no-row')
    expect(citedRowOf(sections, { file: 'src/missing.ts', line: 1, ...MODEL }, 'change')).toBe('no-row')
  })

  it('finds none past the count a hunk\'s header promises, as locating a finding reads it', () => {
    const lying = splitDiff([
      'diff --git a/src/lie.ts b/src/lie.ts',
      '--- a/src/lie.ts',
      '+++ b/src/lie.ts',
      '@@ -1,3 +1,1 @@',
      '+  first()',
      '+  second()',
      '-a',
      '-b',
      '-c',
    ].join('\n'))
    expect(citedRowOf(lying, { file: 'src/lie.ts', line: 1, ...MODEL }, 'change')).toMatchObject({ text: '  first()' })
    expect(citedRowOf(lying, { file: 'src/lie.ts', line: 2, ...MODEL }, 'change')).toBe('no-row')
  })

  it('finds none for a file the listing refuses, whatever its row', () => {
    expect(citedRowOf(sections, { file: 'vendor/lib.ts', line: 1, ...MODEL }, 'change')).toBe('cited-file')
    const notes = splitDiff('diff --git a/docs/notes.md b/docs/notes.md\n--- a/docs/notes.md\n+++ b/docs/notes.md\n@@ -1 +1 @@\n-old\n+new')
    expect(citedRowOf(notes, { file: 'docs/notes.md', line: 1, ...MODEL }, 'change')).toBe('cited-file')
  })

  it('takes every row of the cited file in a path review, whatever hunk holds it', () => {
    const added = splitDiff([
      'diff --git a/src/walk.ts b/src/walk.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/walk.ts',
      '@@ -0,0 +1,2 @@',
      '+export function walk(node: Node): void {',
      '+  visit(node)',
      '@@ -0,0 +3,2 @@',
      '+  walk(node.next)',
      '+}',
    ].join('\n'))
    const row = citedRowOf(added, { file: 'src/walk.ts', line: 3, ...MODEL }, 'paths')
    expect(row).toEqual({
      file: 'src/walk.ts',
      line: 3,
      text: '  walk(node.next)',
      language: TS,
      rows: [
        'export function walk(node: Node): void {',
        '  visit(node)',
        '  walk(node.next)',
        '}',
      ],
      index: 2,
    })
  })
})

describe('touchedPaths', () => {
  const diff = [
    'diff --git a/src/old.ts b/src/new.ts',
    'similarity index 90%',
    'rename from src/old.ts',
    'rename to src/new.ts',
    '--- a/src/old.ts',
    '+++ b/src/new.ts',
    '@@ -1 +1 @@',
    '-x',
    '+y',
    'diff --git a/src/store.ts b/src/store.ts',
    'deleted file mode 100644',
    '--- a/src/store.ts',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-z',
    '',
  ].join('\n')

  it('touches every path a change names, both sides of a rename and the files left out', () => {
    const touched = touchedPaths({
      diff,
      leftOut: [
        { file: 'src/gen.ts', reason: 'excluded' },
        { file: 'src/.env', reason: 'secret', rule: 'name' },
      ],
      review: 'change',
      cited: 'src/new.ts',
    })
    for (const path of [
      'src/old.ts',
      'src/new.ts',
      'src/store.ts',
      'a/src/old.ts',
      'b/src/new.ts',
      'src/gen.ts',
      'src/.env',
    ]) {
      expect(touched.has(path), path).toBe(true)
    }
    expect(touched.has('src/other.ts')).toBe(false)
  })

  it('touches the cited file alone in a path review', () => {
    const touched = touchedPaths({
      diff,
      leftOut: [
        { file: 'src/gen.ts', reason: 'excluded' },
      ],
      review: 'paths',
      cited: 'src/store.ts',
    })
    expect([...touched]).toEqual(['src/store.ts'])
  })
})

describe('changeDefines', () => {
  const diff = [
    'diff --git a/src/store.ts b/src/store.ts',
    '--- a/src/store.ts',
    '+++ b/src/store.ts',
    '@@ -1,4 +1,4 @@',
    ' export class Store {',
    '   async fetchValue(key: string): Promise<string> {',
    '-export function oldName() {',
    '+export function safeJoin(base: string): string {',
    '   }',
    'diff --git a/lib/paths.go b/lib/paths.go',
    '--- a/lib/paths.go',
    '+++ b/lib/paths.go',
    '@@ -1 +1 @@',
    '-x',
    '+func goOnly(a string) string {',
    '',
  ].join('\n')
  const sections = splitDiff(diff)

  it('reads the names a change\'s new-side rows define, in every section of a change and the cited file\'s alone in a path review', () => {
    const change = changeDefines(sections, 'change', 'src/store.ts')
    expect(['safeJoin', 'fetchValue', 'goOnly'].map(change)).toEqual([true, true, true])
    // A removed row defines nothing, and a name no row defines is the repository's.
    expect(['oldName', 'load'].map(change)).toEqual([false, false])
    const paths = changeDefines(sections, 'paths', 'src/store.ts')
    expect(['safeJoin', 'fetchValue', 'goOnly'].map(paths)).toEqual([true, true, false])
  })
})

/** A function around a cited row in each language: its label, the language, the rows, the cited index and the function's name. */
type ClimbCase = [string, LanguageId, readonly string[], number, string]

const CLIMBS: ClimbCase[] = [
  [
    'TypeScript method',
    'typescript',
    [
      'export class Store {',
      '  async fetchValue(key: string): Promise<string> {',
      '    const data = await load(key)',
      '    if (data === undefined) {',
      '      return fallback',
      '    }',
      '    return data',
      '  }',
      '}',
    ],
    4,
    'fetchValue',
  ],
  [
    'Python method',
    'python',
    [
      'class Store:',
      '    def fetch_value(self, key):',
      '        data = load(key)',
      '        if data is None:',
      '            return fallback',
      '        return data',
    ],
    4,
    'fetch_value',
  ],
  [
    'Go method at column 0',
    'go',
    [
      'func (s *Store) FetchValue(key string) (string, error) {',
      '\tdata, err := s.load(key)',
      '\tif err != nil {',
      '\t\treturn "", err',
      '\t}',
      '\treturn data, nil',
      '}',
    ],
    3,
    'FetchValue',
  ],
  [
    'Ruby def',
    'ruby',
    [
      'class Store',
      '  def fetch_value(key)',
      '    data = load(key)',
      '    if data.nil?',
      '      return fallback',
      '    end',
      '    data',
      '  end',
      'end',
    ],
    4,
    'fetch_value',
  ],
  // The Allman layout: a method's brace on a row of its own, as high as its header.
  [
    'C# method, braces on their own rows',
    'csharp',
    [
      'namespace Example',
      '{',
      '    public class Store',
      '    {',
      '        public async Task<byte[]> FetchValue(string key)',
      '        {',
      '            var data = await Load(key);',
      '            return data;',
      '        }',
      '    }',
      '}',
    ],
    7,
    'FetchValue',
  ],
  [
    'PHP method, PSR-12',
    'php',
    [
      'class Store',
      '{',
      '    public function fetchValue(string $key): string',
      '    {',
      '        $data = $this->load($key);',
      '        return $data;',
      '    }',
      '}',
    ],
    5,
    'fetchValue',
  ],
  [
    'Java method',
    'java',
    [
      'public class Store {',
      '    public String fetchValue(String key) {',
      '        String data = load(key);',
      '        return data;',
      '    }',
      '}',
    ],
    3,
    'fetchValue',
  ],
  // A closing row above the cited row, even one lower than it, is passed over: the function is the header above.
  [
    'Ruby def past a closing row',
    'ruby',
    [
      'def build(key)',
      '  cache.fetch(key) do',
      '    compute',
      'end',
      '    cited_call(key)',
    ],
    4,
    'build',
  ],
]

describe('climb', () => {
  it.each(CLIMBS)('climbs to the %s function around the cited row', (_label, id, rows, index, expected) => {
    expect(climb(rows, index, language(id))).toBe(expected)
  })

  it('names the function when the cited row is its header', () => {
    expect(climb(['function fetchValue(key) {'], 0, TS)).toBe('fetchValue')
  })

  it('stops at top-level code, finding no function', () => {
    const rows = [
      'const config = load()',
      'export class Store {',
      '  limit = 3',
      '}',
      'run(config)',
    ]
    expect(climb(rows, 4, TS)).toBeUndefined()
    // A class is no function: the climb stops at its header, and no function text above it is read.
    expect(climb(rows, 2, TS, 'export function outerFn() {')).toBeUndefined()
    expect(climb(rows, 4, TS, 'export function outerFn() {')).toBeUndefined()
  })

  it('reads the hunk header\'s function text when the climb runs out of the hunk', () => {
    const rows = ['    const data = load(key)', '    return data']
    expect(climb(rows, 1, TS, 'export function fetchValue(key) {')).toBe('fetchValue')
    // A header text that reads as no function names none, and with no header text there is none to read.
    expect(climb(rows, 1, TS, 'export class Store {')).toBeUndefined()
    expect(climb(rows, 1, TS)).toBeUndefined()
  })
})

describe('lookupNames', () => {
  const store = [
    'export class Store {',
    '  async fetchValue(key: string): Promise<string> {',
    '    return fallback',
    '  }',
    '}',
  ]

  it('gives the row\'s names and the function around it', () => {
    expect(lookupNames(cited(store, 2))).toEqual({
      names: [
        { text: 'fallback', member: false },
      ],
      more: 0,
      fn: 'fetchValue',
    })
  })

  it.each(CLIMBS)('asks only names a lookup accepts, the function around a %s included', (_label, id, rows, index, expected) => {
    const asked = lookupNames(cited(rows, index, {
      language: language(id),
    }))
    expect(asked.fn).toBe(expected)
    for (const text of [
      ...asked.names.map(name => name.text),
      expected,
    ]) expect(GREP_NAME.test(text), text).toBe(true)
  })

  it('gives no function when the cited row stands in none', () => {
    const asked = lookupNames(cited(['const config = load(path)'], 0))
    expect(asked.fn).toBeUndefined()
    expect(shown(asked.names)).toEqual(['config', 'load', 'path'])
  })

  it('gives a recursive function once among the names, and as the function', () => {
    const asked = lookupNames(cited(['export function walk(node: Node): void {', '  walk(node.next)', '}'], 1))
    expect(shown(asked.names)).toEqual(['walk', 'node', '.next'])
    expect(asked.fn).toBe('walk')
  })

  it('gives no function for a name of two letters, a Go method among them, and one of over 64 characters', () => {
    const go = language('go')
    const method = lookupNames(cited(['func (s *Store) Do(ctx context.Context) error {', '\treturn s.run(ctx)', '}'], 1, { language: go, file: 'src/store.go' }))
    expect(method.fn).toBeUndefined()
    expect(shown(method.names)).toEqual(['ctx', '.run'])
    expect(lookupNames(cited([`function ${'f'.repeat(65)}() {`, '  step()'], 1)).fn).toBeUndefined()
    const longest = lookupNames(cited([`function ${'f'.repeat(64)}() {`, '  step()'], 1))
    expect(longest.fn).toBe('f'.repeat(64))
    expect(GREP_NAME.test(longest.fn as string)).toBe(true)
  })

  it('names the outer function when a function of two letters is nested in it', () => {
    const rows = [
      'function outerName() {',
      '  const go = () => {',
      '    work(input)',
      '  }',
      '}',
    ]
    expect(lookupNames(cited(rows, 2)).fn).toBe('outerName')
  })
})

/** A hit by hand. */
function hit(path: string, line: number, text: string): RelatedHit {
  return { path, line, text }
}

/** The names a lookup asked: bare, unless said otherwise. */
function asked(names: readonly (string | Name)[], fn?: string): ReturnType<typeof lookupNames> {
  return {
    names: names.map(name => typeof name === 'string'
      ? { text: name, member: false }
      : name),
    more: 0,
    ...fn === undefined
      ? {}
      : { fn },
  }
}

function scopeOf(row: CitedRow, extra: Partial<RelatedScope> = {}): RelatedScope {
  return {
    row,
    touched: new Set([row.file]),
    excluded: () => false,
    changeDefines: () => false,
    ...extra,
  }
}

function hitsOf(...entries: readonly (readonly [string, readonly RelatedHit[] | 'over'])[]): ReadonlyMap<string, readonly RelatedHit[] | 'over'> {
  return new Map(entries)
}

const SAFE_JOIN = 'export function safeJoin(base: string, name: string): string {'

describe('selectRelated', () => {
  const row = cited(['  return safeJoin(base, name)'], 0)

  it('leaves a name the change defines to the diff, from a touched file\'s hit or a new-side row', () => {
    const elsewhere = hit('src/lib/paths.ts', 4, SAFE_JOIN)
    const touchedDefinition = hit('src/b/y.ts', 9, SAFE_JOIN)
    const touched = scopeOf(row, {
      touched: new Set([row.file, 'src/b/y.ts']),
    })
    const fromHit = selectRelated(touched, asked(['safeJoin']), hitsOf([
      'safeJoin',
      [touchedDefinition, elsewhere],
    ]))
    expect(fromHit.candidates).toEqual([])
    expect(fromHit.dropped.leftToDiff).toBe(1)

    const defined = scopeOf(row, {
      changeDefines: name => name === 'safeJoin',
    })
    const fromRow = selectRelated(defined, asked(['safeJoin']), hitsOf([
      'safeJoin',
      [elsewhere],
    ]))
    expect(fromRow.candidates).toEqual([])
    expect(fromRow.dropped.leftToDiff).toBe(1)

    // The change defines it even when its lookup was over, before the lookup's answer is read.
    expect(selectRelated(defined, asked(['safeJoin']), hitsOf(['safeJoin', 'over'])).dropped).toMatchObject({ leftToDiff: 1, tooCommon: 0 })
  })

  it('takes a definition elsewhere when a touched file only calls the name', () => {
    const call = hit('src/b/y.ts', 9, '  return safeJoin(a, b)')
    const elsewhere = hit('src/lib/paths.ts', 4, SAFE_JOIN)
    const scope = scopeOf(row, {
      touched: new Set([row.file, 'src/b/y.ts']),
    })
    const selection = selectRelated(scope, asked(['safeJoin']), hitsOf([
      'safeJoin',
      [call, elsewhere],
    ]))
    expect(selection.candidates).toEqual([
      {
        kind: 'definition',
        name: 'safeJoin',
        path: 'src/lib/paths.ts',
        line: 4,
      },
    ])
    expect(selection.dropped.leftToDiff).toBe(0)
  })

  it('drops a name of more than 20 definitions, or over its cap, as too common', () => {
    const definitions = (count: number): RelatedHit[] => Array.from({ length: count }, (_, at) => hit(`src/m${at}/x.ts`, 1, SAFE_JOIN))
    const over = selectRelated(scopeOf(row), asked(['safeJoin']), hitsOf(['safeJoin', 'over']))
    expect(over.candidates).toEqual([])
    expect(over.dropped.tooCommon).toBe(1)
    const many = selectRelated(scopeOf(row), asked(['safeJoin']), hitsOf([
      'safeJoin',
      definitions(21),
    ]))
    expect(many.candidates).toEqual([])
    expect(many.dropped.tooCommon).toBe(1)
    const enough = selectRelated(scopeOf(row), asked(['safeJoin']), hitsOf([
      'safeJoin',
      definitions(20),
    ]))
    expect(enough.candidates).toHaveLength(1)
    expect(enough.dropped.tooCommon).toBe(0)
  })

  it('counts nothing for a name the repository does not define', () => {
    const call = hit('src/b/y.ts', 9, '  return safeJoin(a, b)')
    const selection = selectRelated(scopeOf(row), asked(['safeJoin', 'unknownName']), hitsOf([
      'safeJoin',
      [call],
    ], ['unknownName', []]))
    expect(selection.candidates).toEqual([])
    expect(selection.dropped).toMatchObject({
      leftToDiff: 0,
      tooCommon: 0,
      member: 0,
      pastCap: 0,
    })
  })

  it('takes a member defined exactly once, and drops one defined twice', () => {
    const member: Name = { text: 'readFile', member: true }
    const method = (path: string): RelatedHit => hit(path, 3, '  readFile(path: string) {')
    const once = selectRelated(scopeOf(row), asked([member]), hitsOf([
      'readFile',
      [
        method('src/lib/fs.ts'),
      ],
    ]))
    expect(once.candidates).toEqual([
      {
        kind: 'definition',
        name: 'readFile',
        path: 'src/lib/fs.ts',
        line: 3,
      },
    ])
    expect(once.dropped.member).toBe(0)
    const twice = selectRelated(scopeOf(row), asked([member]), hitsOf([
      'readFile',
      [
        method('src/lib/fs.ts'),
        method('src/lib/disk.ts'),
      ],
    ]))
    expect(twice.candidates).toEqual([])
    expect(twice.dropped.member).toBe(1)
    // A bare name defined twice keeps the best ranked of its definitions.
    const bare = selectRelated(scopeOf(row), asked(['readFile']), hitsOf([
      'readFile',
      [
        method('src/lib/fs.ts'),
        method('src/a/disk.ts'),
      ],
    ]))
    expect(bare.candidates.map(candidate => candidate.path)).toEqual(['src/a/disk.ts'])
  })

  it.each<[string, string, readonly string[], string]>([
    [
      'the cited file\'s directory first',
      'src/a/z.ts',
      ['src/b/y.ts', 'src/a/x.ts'],
      'src/a/x.ts',
    ],
    [
      'the nearer directory, when none is the cited file\'s',
      'src/b/z.ts',
      ['lib/y.ts', 'src/b/c/y.ts'],
      'src/b/c/y.ts',
    ],
    [
      'the path in code-unit order, at one distance',
      'src/a/z.ts',
      ['src/a/y.ts', 'src/a/x.ts', 'src/a/B.ts'],
      'src/a/B.ts',
    ],
  ])('ranks a definition in %s', (_label, file, paths, expected) => {
    const scope = scopeOf(cited(['  parse(input)'], 0, { file }))
    const hits = paths.map(path => hit(path, 1, 'export function parse(input: string) {'))
    const selection = selectRelated(scope, asked(['parse']), hitsOf(['parse', hits]))
    expect(selection.candidates.map(candidate => candidate.path)).toEqual([expected])
  })

  it('ranks the lines of one file, the first first', () => {
    const hits = [
      hit('src/a/x.ts', 9, 'export function parse(input: string) {'),
      hit('src/a/x.ts', 3, 'export function parse(input: string) {'),
    ]
    const selection = selectRelated(scopeOf(row), asked(['parse']), hitsOf(['parse', hits]))
    expect(selection.candidates).toEqual([
      {
        kind: 'definition',
        name: 'parse',
        path: 'src/a/x.ts',
        line: 3,
      },
    ])
  })

  it('ignores a hit on a comment row, on an excluded file, and on a file of another family', () => {
    const hits = [
      hit('src/b/commented.ts', 2, 'export function safeJoin(a) { return a } */'),
      hit('gen/paths.ts', 2, SAFE_JOIN),
      hit('lib/paths.go', 2, 'func safeJoin(base string, name string) string {'),
    ]
    const scope = scopeOf(row, {
      excluded: path => path.startsWith('gen/'),
    })
    expect(selectRelated(scope, asked(['safeJoin']), hitsOf(['safeJoin', hits])).candidates).toEqual([])
    // A script of the cited file's family answers, whatever its extension and the line ends of its file.
    const script = hit('lib/paths.js', 2, 'export function safeJoin(base, name) {\r')
    expect(selectRelated(scope, asked(['safeJoin']), hitsOf([
      'safeJoin',
      [...hits, script],
    ])).candidates).toEqual([
      {
        kind: 'definition',
        name: 'safeJoin',
        path: 'lib/paths.js',
        line: 2,
      },
    ])
  })

  it('keeps the first 4 definitions in the names\' order and counts the rest past the cap', () => {
    const names = [
      'alpha',
      'bravo',
      'charlie',
      'delta',
      'echo',
      'foxtrot',
    ]
    const hits = names.map(name => [
      name,
      [
        hit(`src/lib/${name}.ts`, 1, `export function ${name}(a: string) {`),
      ],
    ] as const)
    const selection = selectRelated(scopeOf(row), asked(names), hitsOf(...hits))
    expect(selection.candidates.map(candidate => candidate.name)).toEqual(['alpha', 'bravo', 'charlie', 'delta'])
    expect(selection.dropped).toEqual({
      leftToDiff: 0,
      tooCommon: 0,
      member: 0,
      moreNames: 0,
      pastCap: 2,
      noFunction: true,
    })
  })

  it('counts the names past the 8 a row gave', () => {
    const selection = selectRelated(scopeOf(row), {
      ...asked(['safeJoin']),
      more: 3,
    }, hitsOf(['safeJoin', []]))
    expect(selection.dropped.moreNames).toBe(3)
  })

  describe('callers', () => {
    const body = cited(['  async fetchValue(key: string) {', '    return fallback', '  }'], 1)
    const call = (path: string, line: number): RelatedHit => hit(path, line, '  const value = await store.fetchValue(key)')

    it('takes the first call site of each of the first 3 files as callers, none in a touched file, and counts the rest', () => {
      const scope = scopeOf(body, {
        touched: new Set([body.file, 'src/a/touched.ts']),
      })
      const hits = [
        call('src/a/touched.ts', 5),
        call('src/b/five.ts', 5),
        call('src/b/five.ts', 2),
        call('src/b/four.ts', 8),
        hit('src/a/own.ts', 1, '  async fetchValue(key: string) {'),
        call('lib/three.ts', 7),
        call('lib/two.ts', 7),
        call('lib/one.ts', 7),
      ]
      const selection = selectRelated(scope, asked([], 'fetchValue'), hitsOf(['fetchValue', hits]))
      expect(selection.candidates).toEqual([
        {
          kind: 'caller',
          name: 'fetchValue',
          path: 'src/b/five.ts',
          line: 2,
        },
        {
          kind: 'caller',
          name: 'fetchValue',
          path: 'src/b/four.ts',
          line: 8,
        },
        {
          kind: 'caller',
          name: 'fetchValue',
          path: 'lib/one.ts',
          line: 7,
        },
      ])
      // The two files past the cap, and the definition of the function, which is no call site.
      expect(selection.dropped.pastCap).toBe(2)
      expect(selection.dropped.noFunction).toBeUndefined()
    })

    it('skips a call on a comment row, in an excluded file or in another family', () => {
      const hits = [
        hit('src/b/note.ts', 1, '  // store.fetchValue(key) is slow'),
        hit('src/b/doc.ts', 1, '   * store.fetchValue(key)'),
        call('gen/use.ts', 1),
        hit('lib/use.go', 1, '\tvalue := store.fetchValue(key)'),
        call('src/b/use.ts', 1),
      ]
      const scope = scopeOf(body, {
        excluded: path => path.startsWith('gen/'),
      })
      const selection = selectRelated(scope, asked([], 'fetchValue'), hitsOf(['fetchValue', hits]))
      expect(selection.candidates.map(candidate => candidate.path)).toEqual(['src/b/use.ts'])
    })

    it('drops a function of more than 20 call sites, or over its cap, as too common', () => {
      const sites = (count: number): RelatedHit[] => Array.from({ length: count }, (_, at) => call(`src/m${at}/use.ts`, 1))
      const many = selectRelated(scopeOf(body), asked([], 'fetchValue'), hitsOf([
        'fetchValue',
        sites(21),
      ]))
      expect(many.candidates).toEqual([])
      expect(many.dropped.tooCommon).toBe(1)
      const over = selectRelated(scopeOf(body), asked([], 'fetchValue'), hitsOf(['fetchValue', 'over']))
      expect(over.candidates).toEqual([])
      expect(over.dropped.tooCommon).toBe(1)
      const enough = selectRelated(scopeOf(body), asked([], 'fetchValue'), hitsOf([
        'fetchValue',
        sites(20),
      ]))
      expect(enough.candidates).toHaveLength(3)
      expect(enough.dropped).toMatchObject({ tooCommon: 0, pastCap: 17 })
    })

    it('counts no function when the climb finds none, and looks up no caller', () => {
      const selection = selectRelated(scopeOf(body), asked([]), hitsOf([
        'fetchValue',
        [
          call('src/b/use.ts', 1),
        ],
      ]))
      expect(selection.candidates).toEqual([])
      expect(selection.dropped.noFunction).toBe(true)
    })

    it('answers a recursive function\'s name once for both roles', () => {
      const walk = cited(['export function walk(node: Node): void {', '  walk(node.next)', '}'], 1, { file: 'src/walk.ts' })
      const hits = [
        hit('src/walk.ts', 1, 'export function walk(node: Node): void {'),
        hit('src/walk.ts', 2, '  walk(node.next)'),
        hit('src/b/use.ts', 5, '  walk(root)'),
      ]
      const names = lookupNames(walk)
      const selection = selectRelated(scopeOf(walk), names, hitsOf(['walk', hits]))
      // The cited file defines the name, so its definition is the diff's; the caller is found in the other file.
      expect(selection.candidates).toEqual([
        {
          kind: 'caller',
          name: 'walk',
          path: 'src/b/use.ts',
          line: 5,
        },
      ])
      expect(selection.dropped.leftToDiff).toBe(1)
    })

    describe('a function the cited row names too', () => {
      const walk = cited(['export function walk(node: Node): void {', '  walk(node.next)', '}'], 1, { file: 'src/walk.ts' })
      const names = lookupNames(walk)

      it('counts a recursive function once as too common when its hits are over', () => {
        expect(shown(names.names)).toEqual(['walk', 'node', '.next'])
        expect(names.fn).toBe('walk')
        const selection = selectRelated(scopeOf(walk), names, hitsOf(['walk', 'over']))
        expect(selection.candidates).toEqual([])
        expect(selection.dropped.tooCommon).toBe(1)
      })

      it('counts it once when it has more than 20 definitions and more than 20 call sites', () => {
        const definitions = Array.from({ length: 21 }, (_, at) => hit(`src/d${at}/walk.ts`, 1, 'export function walk(node: Node): void {'))
        const calls = Array.from({ length: 21 }, (_, at) => hit(`src/c${at}/use.ts`, 5, '  walk(root)'))
        const selection = selectRelated(scopeOf(walk), names, hitsOf([
          'walk',
          [
            ...definitions,
            ...calls,
          ],
        ]))
        expect(selection.candidates).toEqual([])
        expect(selection.dropped.tooCommon).toBe(1)
      })
    })

    it('counts the function and a name of the row as two when they are two names', () => {
      const names = asked(['fallback'], 'fetchValue')
      const selection = selectRelated(scopeOf(body), names, hitsOf(['fallback', 'over'], ['fetchValue', 'over']))
      expect(selection.dropped.tooCommon).toBe(2)
    })

    // An import row names the function and calls nothing, in each language that has the form. Each case holds the file's import row and its call.
    const FORMS: readonly (readonly [LanguageId, string, string, string])[] = [
      [
        'typescript',
        'import { fetchValue } from \'./store\'',
        '  const value = await fetchValue(key)',
        'ts',
      ],
      [
        'typescript',
        'export { fetchValue } from \'./store\'',
        '  const value = await fetchValue(key)',
        'ts',
      ],
      [
        'typescript',
        'export * from \'./fetchValue\'',
        '  const value = await fetchValue(key)',
        'ts',
      ],
      [
        'typescript',
        '} from \'./fetchValue\'',
        '  const value = await fetchValue(key)',
        'ts',
      ],
      [
        'javascript',
        'const { fetchValue } = require(\'./store\')',
        '  const value = await fetchValue(key)',
        'js',
      ],
      [
        'javascript',
        'import fetchValue from \'./store.js\'',
        '  const value = await fetchValue(key)',
        'js',
      ],
      [
        'python',
        'from store import fetchValue',
        '    value = fetchValue(key)',
        'py',
      ],
      [
        'python',
        'import fetchValue',
        '    value = fetchValue(key)',
        'py',
      ],
      [
        'go',
        'import "example.com/project/fetchValue"',
        '\tvalue := store.fetchValue(key)',
        'go',
      ],
      [
        'go',
        '\t"example.com/project/fetchValue"',
        '\tvalue := store.fetchValue(key)',
        'go',
      ],
      [
        'go',
        '\tstore "example.com/project/fetchValue" // the store',
        '\tvalue := store.fetchValue(key)',
        'go',
      ],
      [
        'php',
        'use function App\\Store\\fetchValue;',
        '    $value = fetchValue($key);',
        'php',
      ],
      [
        'ruby',
        'require_relative \'./fetchValue\'',
        '  value = fetchValue(key)',
        'rb',
      ],
      [
        'ruby',
        'require \'store/fetchValue\'',
        '  value = fetchValue(key)',
        'rb',
      ],
      [
        'rust',
        'use crate::store::fetchValue;',
        '    let value = fetchValue(key);',
        'rs',
      ],
      [
        'rust',
        'pub(crate) use crate::store::fetchValue;',
        '    let value = fetchValue(key);',
        'rs',
      ],
      [
        'java',
        'import static example.Store.fetchValue;',
        '    String value = fetchValue(key);',
        'java',
      ],
      [
        'csharp',
        'using static Example.Store.fetchValue;',
        '        var value = fetchValue(key);',
        'cs',
      ],
      [
        'csharp',
        'using Store = Example.Store.fetchValue;',
        '        var value = fetchValue(key);',
        'cs',
      ],
    ]

    it.each(FORMS)('leaves a %s import row (%s) out of the call sites, and takes the call below it', (id, importRow, callRow, extension) => {
      const file = `src/b/use.${extension}`
      const scope = scopeOf(cited(['  value'], 0, {
        file: `src/a/z.${extension}`,
        language: language(id),
      }))
      const imported = hit(file, 1, importRow)
      const called = hit(file, 12, callRow)
      expect(selectRelated(scope, asked([], 'fetchValue'), hitsOf([
        'fetchValue',
        [imported],
      ]))).toEqual({
        candidates: [],
        dropped: {
          leftToDiff: 0,
          tooCommon: 0,
          member: 0,
          moreNames: 0,
          pastCap: 0,
        },
      })
      expect(selectRelated(scope, asked([], 'fetchValue'), hitsOf([
        'fetchValue',
        [imported, called],
      ])).candidates).toEqual([
        {
          kind: 'caller',
          name: 'fetchValue',
          path: file,
          line: 12,
        },
      ])
    })

    it('counts no import row among the 20 call sites', () => {
      const imports = Array.from({ length: 5 }, (_, at) => hit(`src/i${at}/use.ts`, 1, 'import { fetchValue } from \'../store\''))
      const sites = Array.from({ length: 20 }, (_, at) => call(`src/m${at}/use.ts`, 9))
      const selection = selectRelated(scopeOf(body), asked([], 'fetchValue'), hitsOf([
        'fetchValue',
        [
          ...imports,
          ...sites,
        ],
      ]))
      expect(selection.dropped.tooCommon).toBe(0)
      expect(selection.candidates).toHaveLength(3)
      // Still too common with one site more, as before.
      const over = selectRelated(scopeOf(body), asked([], 'fetchValue'), hitsOf([
        'fetchValue',
        [
          ...imports,
          ...sites,
          call('src/m20/use.ts', 9),
        ],
      ]))
      expect(over.dropped.tooCommon).toBe(1)
    })

    it('reads a dynamic import as a call site, since it runs', () => {
      const dynamic = hit('src/b/use.ts', 1, 'import(\'./store\').then(({ fetchValue }) => fetchValue(key))')
      const selection = selectRelated(scopeOf(body), asked([], 'fetchValue'), hitsOf([
        'fetchValue',
        [dynamic],
      ]))
      expect(selection.candidates.map(candidate => candidate.line)).toEqual([1])
    })

    it('takes a call over the name row of a multi-line import above it', () => {
      const hits = [
        hit('src/b/use.ts', 2, '  fetchValue,'),
        hit('src/b/use.ts', 30, '  const value = await fetchValue(key)'),
      ]
      const selection = selectRelated(scopeOf(body), asked([], 'fetchValue'), hitsOf(['fetchValue', hits]))
      expect(selection.candidates.map(candidate => candidate.line)).toEqual([30])
    })

    it('takes a file\'s first call-shaped row before its other sites, and its first site when it has none', () => {
      const hits = [
        hit('src/b/use.ts', 3, '  handlers.push(fetchValue)'),
        hit('src/b/use.ts', 8, '  return fetchValue(key)'),
        hit('src/b/use.ts', 12, '  return fetchValue(other)'),
        hit('src/c/use.ts', 5, '  const run = fetchValue<Map<string, number>>(key)'),
        hit('src/c/use.ts', 2, '  const alias = fetchValue'),
        hit('src/d/use.ts', 7, '  const second = fetchValue'),
        hit('src/d/use.ts', 4, '  const first = fetchValue'),
      ]
      const selection = selectRelated(scopeOf(body), asked([], 'fetchValue'), hitsOf(['fetchValue', hits]))
      // The files keep the order of their distance and path; the file's own rows alone are ranked by what they hold, then by line.
      expect(selection.candidates.map(candidate => [candidate.path, candidate.line])).toEqual([
        ['src/b/use.ts', 8],
        ['src/c/use.ts', 5],
        ['src/d/use.ts', 4],
      ])
    })

    it.each([
      ['a name and a space, then a parenthesis', '  return fetchValue (key)', true],
      ['a generic list, then a parenthesis', '  return fetchValue<string>(key)', true],
      ['a member call', '  return store.fetchValue(key)', true],
      ['a longer name that starts with it', '  return fetchValueNow(key) || fetchValue', false],
      ['a longer name that ends with it', '  return prefetchValue(key) || fetchValue', false],
      ['a comparison', '  if (fetchValue < limit && other > (rest)) {', false],
      ['a name in a string and in a comment', '  note(\'fetchValue(key)\') // fetchValue(key)', false],
      ['a reference', '  handlers.push(fetchValue)', false],
    ])('ranks %s as a call-shaped row: %s', (_label, text, shaped) => {
      // The call-shaped row comes first among a file's rows, though it stands below the other.
      const hits = [
        hit('src/b/use.ts', 3, '  const alias = fetchValue'),
        hit('src/b/use.ts', 9, text),
      ]
      const selection = selectRelated(scopeOf(body), asked([], 'fetchValue'), hitsOf(['fetchValue', hits]))
      expect(selection.candidates.map(candidate => candidate.line)).toEqual([
        shaped
          ? 9
          : 3,
      ])
    })

    it('ranks a far file\'s call-shaped row after a near file\'s other site', () => {
      const hits = [
        hit('lib/far.ts', 1, '  return fetchValue(key)'),
        hit('src/a/near.ts', 1, '  const alias = fetchValue'),
      ]
      const selection = selectRelated(scopeOf(body), asked([], 'fetchValue'), hitsOf(['fetchValue', hits]))
      expect(selection.candidates.map(candidate => candidate.path)).toEqual(['src/a/near.ts', 'lib/far.ts'])
    })
  })
})
