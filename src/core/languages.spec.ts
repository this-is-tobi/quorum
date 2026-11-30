import { describe, expect, it } from 'vitest'
import { blanked, commentRows, definedName, headerName, indentOf, isImportRow, languageOf, LANGUAGES, MAX_ROW_LENGTH, startsComment } from './languages.ts'
import type { Language, LanguageId } from './languages.ts'

function language(id: LanguageId): Language {
  const found = LANGUAGES.find(entry => entry.id === id)
  if (found === undefined) throw new Error(`no language ${id}`)
  return found
}

describe('languageOf', () => {
  it.each<[string, LanguageId | undefined]>([
    ['src/a.ts', 'typescript'],
    ['a.TSX', 'typescript'],
    ['a.mjs', 'javascript'],
    ['a.py', 'python'],
    ['a.pyi', 'python'],
    ['a.go', 'go'],
    ['a.php', 'php'],
    ['a.rb', 'ruby'],
    ['a.rs', 'rust'],
    ['a.java', 'java'],
    ['a.cs', 'csharp'],
    ['a.c', undefined],
    ['Makefile', undefined],
    ['a.d.ts', 'typescript'],
    // The extension is the last name's, never a directory's.
    ['lib.ts/Makefile', undefined],
  ])('reads %s as %s', (path, id) => {
    expect(languageOf(path)?.id).toBe(id)
  })
})

describe('the language table', () => {
  it('gives each pattern one capture group, the name, and no two languages one extension', () => {
    const extensions = LANGUAGES.flatMap(entry => entry.extensions)
    expect(new Set(extensions).size).toBe(extensions.length)
    expect(LANGUAGES.map(entry => entry.id)).toHaveLength(9)
    for (const entry of LANGUAGES) {
      for (const pattern of [
        ...entry.definitions,
        ...entry.headers,
      ]) {
        const groups = new RegExp(`${pattern.source}|`).exec('')?.length
        expect(groups, `${entry.id}: ${pattern.source}`).toBe(2)
      }
      // An import pattern says whether a row imports, so it captures nothing.
      expect(entry.imports.length, entry.id).toBeGreaterThan(0)
      for (const pattern of entry.imports) {
        const groups = new RegExp(`${pattern.source}|`).exec('')?.length
        expect(groups, `${entry.id}: ${pattern.source}`).toBe(1)
      }
    }
  })
})

describe('isImportRow', () => {
  // The rows each language writes to import or re-export a name, which are no call of it.
  const IMPORTS: readonly (readonly [LanguageId, string])[] = [
    ['typescript', 'import { serve } from \'./server\''],
    ['typescript', '  import type { Serve } from \'./server\''],
    ['typescript', 'import serve, { other } from \'./server\''],
    ['typescript', 'import * as server from \'./server\''],
    ['typescript', 'import \'./polyfill\''],
    ['typescript', 'import serve = require(\'./server\')'],
    ['typescript', 'import {'],
    ['typescript', 'export { serve } from \'./server\''],
    ['typescript', 'export type { Serve } from \'./server\''],
    ['typescript', 'export * from \'./server\''],
    ['typescript', 'export * as server from \'./server\''],
    ['typescript', '} from \'./server\''],
    ['typescript', 'const { serve } = require(\'./server\')'],
    ['javascript', 'import { serve } from \'./server.js\''],
    ['javascript', 'export { serve } from \'./server.js\''],
    ['javascript', '} from \'./server.js\''],
    ['javascript', 'const { serve } = require(\'./server\')'],
    ['javascript', '  let { serve, other } = require(\'./server\')'],
    ['javascript', 'const { serve } = await import(\'./server.js\')'],
    ['python', 'from server import serve'],
    ['python', 'from .server import serve as run'],
    ['python', 'from . import server'],
    ['python', '    import server'],
    ['python', 'from server import ('],
    ['go', 'import "example.com/project/server"'],
    ['go', 'import ('],
    ['go', '\t"example.com/project/server"'],
    ['go', '\tserver "example.com/project/server"'],
    ['go', '\t_ "example.com/project/server" // for its init'],
    ['php', 'use App\\Server\\Serve;'],
    ['php', 'use function App\\Server\\serve;'],
    ['php', '    use HasServer;'],
    ['ruby', 'require \'server\''],
    ['ruby', 'require_relative \'./server\''],
    ['ruby', '  require("server")'],
    ['rust', 'use crate::server::serve;'],
    ['rust', 'pub use crate::server::serve;'],
    ['rust', 'pub(crate) use crate::server::{serve, other};'],
    ['java', 'import example.server.Serve;'],
    ['java', 'import static example.server.Serve.serve;'],
    ['csharp', 'using System;'],
    ['csharp', 'using System.Collections.Generic;'],
    ['csharp', 'using static System.Math;'],
    ['csharp', 'global using System.Linq;'],
    ['csharp', 'using Server = Example.Server;'],
  ]

  // Rows that name an import's words and are code: a statement, a declaration, a call, a definition.
  const NOT_IMPORTS: readonly (readonly [LanguageId, string])[] = [
    ['typescript', '  return serve(root, name)'],
    ['typescript', 'import(\'./server\').then(({ serve }) => serve())'],
    ['typescript', '  const server = await import(\'./server\')'],
    ['typescript', 'import.meta.hot?.accept(() => serve())'],
    ['typescript', 'export { serve }'],
    ['typescript', 'export function serve() {'],
    ['typescript', 'const { serve } = app'],
    ['typescript', '  important(serve)'],
    ['javascript', 'const server = require(\'./server\')'],
    ['python', '    return serve(root)'],
    ['python', '    value = important(serve)'],
    ['python', 'x = from_cache(serve)'],
    ['go', '\tserve("example.com/project/server")'],
    ['go', '\t"serve",'],
    ['go', '\tvalue := "serve"'],
    ['php', '    $run = function () use ($serve) {'],
    ['php', '    return serve($root);'],
    ['ruby', '  return serve(root)'],
    ['ruby', '  requirement = serve(root)'],
    ['rust', 'let used = serve();'],
    ['rust', '    user.serve()'],
    ['java', '    return serve(root);'],
    ['java', '    important(serve);'],
    ['csharp', '    using (var stream = Open(path))'],
    ['csharp', '    using var stream = Open(path);'],
    ['csharp', '    using Stream stream = Open(path);'],
    ['csharp', '    using System.IO.Stream stream = Open(path);'],
    ['csharp', '        using (serve)'],
    ['csharp', '    return Serve(root);'],
  ]

  it.each(IMPORTS)('reads a %s row as an import: %s', (id, row) => {
    expect(isImportRow(row, language(id))).toBe(true)
  })

  it.each(NOT_IMPORTS)('reads a %s row as no import: %s', (id, row) => {
    expect(isImportRow(row, language(id))).toBe(false)
  })

  it('has a row that each import pattern reads, in every language', () => {
    for (const entry of LANGUAGES) {
      for (const pattern of entry.imports) {
        const rows = IMPORTS.filter(([id]) => id === entry.id).map(([, row]) => row)
        expect(rows.some(row => pattern.test(row)), `${entry.id}: ${pattern.source}`).toBe(true)
      }
    }
  })

  it('reads no row over its cap, as no definition or header is read', () => {
    const typescript = language('typescript')
    const row = `import ${'x'.repeat(MAX_ROW_LENGTH - 'import '.length)}`
    expect(row).toHaveLength(MAX_ROW_LENGTH)
    expect(isImportRow(row, typescript)).toBe(true)
    expect(isImportRow(`${row}x`, typescript)).toBe(false)
  })
})

describe('definedName', () => {
  it.each<[LanguageId, string, string | undefined]>([
    ['typescript', 'export async function safeJoin(base: string, name: string): string {', 'safeJoin'],
    // A capture of under 3 characters, and a keyword, define nothing.
    ['typescript', '  if (ready) {', undefined],
    ['typescript', '  switch (kind) {', undefined],
    ['typescript', '  readonly handler = async (request) => {', 'handler'],
    ['javascript', 'const cache = new Map()', 'cache'],
    ['javascript', 'class Store extends Base {', 'Store'],
    ['javascript', '  async load(path) {', 'load'],
    ['javascript', '  return load(path)', undefined],
    ['python', 'def safe_join(base, name):', 'safe_join'],
    ['python', '    x = 1', undefined],
    ['python', '        self.root = root', 'root'],
    ['python', 'class Store(Base):', 'Store'],
    ['python', 'async def fetch(url):', 'fetch'],
    ['go', 'func (s *Store) Get(key string) []byte {', 'Get'],
    ['go', 'type Store struct {', 'Store'],
    ['go', 'const maxRetries = 3', 'maxRetries'],
    ['go', '\thandler := compute(input)', undefined],
    ['php', '    public static function safeJoin(string $base): string', 'safeJoin'],
    ['php', 'final class Store extends Base', 'Store'],
    ['php', '    public const LIMIT = 3;', 'LIMIT'],
    ['php', 'define(\'MAX_ITEMS\', 10);', 'MAX_ITEMS'],
    // PHP's property pattern is dropped: its `$` never meets a boundary the attribution reads.
    ['php', '    private ?string $root;', undefined],
    ['ruby', '  def self.safe_join(base, name)', 'safe_join'],
    ['ruby', 'class Store < Base', 'Store'],
    ['ruby', '  MAX_RETRIES = 3', 'MAX_RETRIES'],
    ['ruby', '  attr_reader :root', 'root'],
    ['rust', 'pub(crate) fn safe_join(base: &Path) -> PathBuf {', 'safe_join'],
    ['rust', 'pub struct Store {', 'Store'],
    ['rust', 'const MAX_RETRIES: u32 = 3;', 'MAX_RETRIES'],
    ['rust', 'macro_rules! check_all {', 'check_all'],
    ['java', 'public class Store extends Base {', 'Store'],
    ['java', '    public static String safeJoin(String base, String name) {', 'safeJoin'],
    ['java', '    private final Map<String, Path> cache = new HashMap<>();', 'cache'],
    ['java', '        return safeJoin(a, b);', undefined],
    ['csharp', '    public string Root { get; init; }', 'Root'],
    ['csharp', '    public sealed class Store : Base', 'Store'],
    ['csharp', '    public static string SafeJoin(string baseDir, string name)', 'SafeJoin'],
    ['csharp', '    private readonly int limit = 3;', 'limit'],
    ['csharp', '        return SafeJoin(a, b);', undefined],
  ])('reads the %s row %j as defining %j', (id, row, name) => {
    expect(definedName(row, language(id))).toBe(name)
  })
})

describe('headerName', () => {
  it.each<[LanguageId, string, string | undefined]>([
    ['typescript', '  async serve(request: Request): Promise<Response> {', 'serve'],
    ['typescript', '  if (x) {', undefined],
    ['python', '    def handle(self, event):', 'handle'],
    ['go', 'func Serve(w http.ResponseWriter, r *http.Request) {', 'Serve'],
    ['ruby', '  def self.safe_join(base)', 'safe_join'],
    // Java's constructors, which carry no return type, read as headers beside its methods.
    ['java', '    public Store(Path root) {', 'Store'],
    ['csharp', '    public async Task<Response> Serve(Request request)', 'Serve'],
  ])('reads the %s row %j as the header of %j', (id, row, name) => {
    expect(headerName(row, language(id))).toBe(name)
  })
})

// Eight rows a language, each with whether the scanner reads it as a comment row.
function slashRows(lineMarker: string): readonly (readonly [string, boolean])[] {
  return [
    [`${lineMarker} note`, true],
    ['/* start', true],
    ['   end */', true],
    [' * star', true],
    [`x = 1 ${lineMarker} note`, false],
    ['x = 2 /* start', false],
    ['   end */ y = 3', false],
    ['z = 4', false],
  ]
}

const COMMENT_ROWS: Record<LanguageId, readonly (readonly [string, boolean])[]> = {
  typescript: slashRows('//'),
  javascript: slashRows('//'),
  go: slashRows('//'),
  rust: slashRows('//'),
  java: slashRows('//'),
  csharp: slashRows('//'),
  php: slashRows('#'),
  // Its blocks open at the start of a row alone, and a quote after code opens a literal.
  python: [
    ['# note', true],
    ['"""start', true],
    ['   end"""', true],
    ['    * star', false],
    ['x = 1  # note', false],
    ['s = """', false],
    ['\'\'\'text\'\'\'', true],
    ['z = 4', false],
  ],
  // Its blocks open at column 0 alone, and the one left open runs to the last row.
  ruby: [
    ['# note', true],
    ['=begin', true],
    ['=end', true],
    ['  * star', false],
    ['x = 1 # note', false],
    ['  =begin', false],
    ['=begin', true],
    ['x = 2', true],
  ],
}

describe('commentRows', () => {
  it('marks the comment rows of each language and keeps a code row\'s trailing comment', () => {
    for (const entry of LANGUAGES) {
      const rows = COMMENT_ROWS[entry.id]
      expect(commentRows(rows.map(([text]) => text), entry), entry.id).toEqual(rows.map(([, flag]) => flag))
    }
  })

  it('opens no block inside a literal, and reads PHP\'s #[ as no comment', () => {
    expect(commentRows([
      'const a = "/*"',
      'const b = 1',
      'const c = `//` + \'/*\'',
      'const d = 2',
    ], language('typescript')))
      .toEqual([false, false, false, false])
    // An escaped quote leaves the literal open, and an escaped backslash closes it.
    expect(commentRows([
      'const a = "\\"/*"',
      'const b = 1',
      'const c = "\\\\" /* start',
      'inside',
    ], language('typescript')))
      .toEqual([false, false, false, true])
    expect(commentRows([
      '#[Route("/x")]',
      '    #[Attr] // note',
      '# note',
      'x = 1 # note',
    ], language('php')))
      .toEqual([false, false, true, false])
    expect(startsComment('#[Route("/x")]', language('php'))).toBe(false)
    expect(startsComment('  # note', language('php'))).toBe(true)
  })
})

describe('startsComment', () => {
  it('reads one row alone as the scanner reads a row after a closed block', () => {
    const typescript = language('typescript')
    expect(startsComment('  // note', typescript)).toBe(true)
    expect(startsComment('\t/* note */', typescript)).toBe(true)
    expect(startsComment('  /* start', typescript)).toBe(true)
    expect(startsComment('   * of a block', typescript)).toBe(true)
    expect(startsComment('   end */', typescript)).toBe(true)
    expect(startsComment('/* note */ call()', typescript)).toBe(false)
    expect(startsComment('call() // note', typescript)).toBe(false)
    expect(startsComment('', typescript)).toBe(false)
    expect(startsComment('   ', typescript)).toBe(false)
  })
})

describe('blanked', () => {
  const spaces = (count: number): string => ' '.repeat(count)

  it('blanks a row\'s literals and comments, keeping its length', () => {
    const typescript = language('typescript')
    expect(blanked('call("a", \'b\') // note', typescript)).toBe(`call(${spaces(3)}, ${spaces(3)})${spaces(8)}`)
    expect(blanked('const x = `a b` /* c */ + d', typescript)).toBe(`const x = ${spaces(13)} + d`)
    // An unclosed literal, and a block left open, take the rest of the row.
    expect(blanked('call("a, b)', typescript)).toBe(`call(${spaces(6)}`)
    expect(blanked('call(a) /* b', typescript)).toBe(`call(a)${spaces(5)}`)
    expect(blanked('x = "\\"" + y', typescript)).toBe(`x = ${spaces(4)} + y`)
    expect(blanked('x = 1  # note', language('python'))).toBe(`x = 1${spaces(8)}`)
    // A row with nothing to blank comes back as it is, and PHP's attributes are no comments.
    expect(blanked('call(a, b)', typescript)).toBe('call(a, b)')
    expect(blanked('#[Route("/x")]', language('php'))).toBe(`#[Route(${spaces(4)})]`)
    for (const row of [
      '',
      '"',
      '// x',
      'a /* b */ c',
      'f("a" + \'b\')',
    ]) expect(blanked(row, typescript)).toHaveLength(row.length)
  })
})

describe('indentOf', () => {
  it('counts the leading spaces and tabs, a tab as one', () => {
    expect(indentOf('x')).toBe(0)
    expect(indentOf('    x')).toBe(4)
    expect(indentOf('\t  x')).toBe(3)
    expect(indentOf('   ')).toBe(3)
    expect(indentOf('')).toBe(0)
  })
})

describe('a row an attacker made long', () => {
  const HOSTILE_LENGTH = 200_000
  const LIMIT_MS = 2000
  const spaces = ' '.repeat(HOSTILE_LENGTH)

  // Rows that between them each pattern of a language reads, which the shapes below stretch.
  const SEEDS: Record<LanguageId, readonly string[]> = {
    typescript: [
      'export async function safeJoin(base: string): string {',
      'export const MAX_RETRIES = 3',
      'export const load = async (path) => {',
      'export abstract class Store {',
      '  public async load<T>(path: string): Promise<T> {',
      '  load<T>(',
      '  readonly handler = async (request: Request): Response => {',
      '  load<T>(path: string): Promise<T>;',
    ],
    javascript: [
      'export async function safeJoin(base) {',
      'const cache = new Map()',
      'const load = async (path) => {',
      'class Store extends Base {',
      '  async load(path) {',
      '  load(',
      '  handler = async (request) => {',
      '  load(path): Promise<T>;',
    ],
    python: [
      'async def fetch(url):',
      'class Store(Base):',
      'limit: int = 3',
      '        self.root: Path = root',
    ],
    go: [
      'func (s *Store) Get(key string) []byte {',
      'type Store struct {',
      'const maxRetries = 3',
      '\tHandler interface {',
    ],
    php: [
      '    public static function &safeJoin(string $base): string',
      'final class Store extends Base',
      '    public const string LIMIT = 3;',
      'define(\'MAX_ITEMS\', 10);',
    ],
    ruby: [
      '  def self.safe_join(base, name)',
      'class Safe::Store < Base',
      '  MAX_RETRIES = 3',
      '  attr_reader :root',
    ],
    rust: [
      'pub(crate) async fn safe_join(base: &Path) -> PathBuf {',
      'pub(crate) struct Store {',
      'pub const MAX_RETRIES: u32 = 3;',
      'macro_rules! check_all {',
      'pub extern "C" fn serve() {',
    ],
    java: [
      'public abstract class Store extends Base {',
      '    @Override public static <T> List<T> safeJoin(String base, String name) {',
      '    private final Map<String, Path> cache = new HashMap<>();',
      '    public Store(Path root) {',
    ],
    csharp: [
      '    [Obsolete] public sealed class Store : Base',
      '    [Obsolete] public static async Task<Response> Serve(Request request)',
      '    public string Root { get; init; }',
      '    private readonly int limit = 3;',
    ],
  }

  // Rows that between them each import pattern of a language reads.
  const SCRIPT_IMPORT_SEEDS = [
    'import { serve } from \'./server\'',
    'export type * as server from \'./server\'',
    '} from \'./server\'',
    'const { serve } = await import(\'./server\')',
  ]
  const IMPORT_SEEDS: Record<LanguageId, readonly string[]> = {
    typescript: SCRIPT_IMPORT_SEEDS,
    javascript: SCRIPT_IMPORT_SEEDS,
    python: ['from .server import serve'],
    go: ['import "example.com/server"', '\tserver "example.com/server" // init'],
    php: ['use function App\\Server\\serve;'],
    ruby: ['require_relative \'./server\''],
    rust: ['pub(crate) use crate::server::serve;'],
    java: ['import static example.Server.serve;'],
    csharp: ['global using static System.Math;', 'using Server = Example.Server;'],
  }

  // The spaces can sit between any two tokens of a row, in front of a tail no pattern reads.
  function hostileRows(seed: string): string[] {
    const isWord = (char: string): boolean => /[\w$]/.test(char)
    const rows: string[] = []
    for (let at = 0; at <= seed.length; at++) {
      if (at > 0 && at < seed.length && isWord(seed.charAt(at - 1)) && isWord(seed.charAt(at))) continue
      for (const tail of ['x(', 'x', '!']) rows.push(seed.slice(0, at) + spaces + tail)
      rows.push(`${seed.slice(0, at)}${spaces}${seed.slice(at)}!`)
    }
    return rows
  }

  function expectLinear(pattern: RegExp, row: string): void {
    const started = performance.now()
    pattern.exec(row)
    const elapsed = performance.now() - started
    expect(elapsed, `${pattern.source} on ${JSON.stringify(row.slice(0, 40))}`).toBeLessThan(LIMIT_MS)
  }

  function patternsOf(entry: Language): Set<RegExp> {
    return new Set([
      ...entry.definitions,
      ...entry.headers,
    ])
  }

  it.each(LANGUAGES.map(entry => entry.id))('reads a 200000-character row of %s in linear time through each of its patterns', (id) => {
    for (const pattern of patternsOf(language(id))) {
      const seeds = SEEDS[id].filter(seed => pattern.test(seed))
      expect(seeds, `no seed row is read by ${pattern.source}`).not.toHaveLength(0)
      for (const row of seeds.flatMap(hostileRows)) expectLinear(pattern, row)
    }
  }, 120_000)

  it.each(LANGUAGES.map(entry => entry.id))('reads a 200000-character row of %s in linear time through each of its import patterns', (id) => {
    for (const pattern of language(id).imports) {
      const seeds = IMPORT_SEEDS[id].filter(seed => pattern.test(seed))
      expect(seeds, `no seed row is read by ${pattern.source}`).not.toHaveLength(0)
      for (const row of seeds.flatMap(hostileRows)) expectLinear(pattern, row)
    }
  }, 120_000)

  // The rows a review of the first version found quadratic: the spaces between a name and its parenthesis,
  // after a return type, and after a C# type.
  it.each<[LanguageId, string, string]>([
    ['typescript', 'a name, spaces and a call', `  foo${spaces}x(`],
    ['javascript', 'a name, spaces and a call', `  foo${spaces}x(`],
    ['typescript', 'a return type and spaces', `  foo(a): T${spaces}x`],
    ['csharp', 'a type and spaces', `public Task${spaces}`],
  ])('reads %s with %s in linear time through each of its patterns', (id, _shape, row) => {
    for (const pattern of patternsOf(language(id))) expectLinear(pattern, row)
  })

  it('reads no row over its cap as a definition or a header, however it is shaped', () => {
    const long = `  foo${spaces}x(`
    const definition = `const ${'a'.repeat(MAX_ROW_LENGTH - 'const '.length)}`
    for (const entry of LANGUAGES) {
      const started = performance.now()
      expect(definedName(long, entry)).toBeUndefined()
      expect(headerName(long, entry)).toBeUndefined()
      expect(performance.now() - started).toBeLessThan(100)
    }
    // The cap is the row's length, and a row of exactly that many characters is read.
    const typescript = language('typescript')
    expect(definition).toHaveLength(MAX_ROW_LENGTH)
    expect(definedName(definition, typescript)).toBe('a'.repeat(MAX_ROW_LENGTH - 'const '.length))
    expect(definedName(`${definition}a`, typescript)).toBeUndefined()
    expect(headerName(`function f${'a'.repeat(MAX_ROW_LENGTH)}() {`, typescript)).toBeUndefined()
  })
})
