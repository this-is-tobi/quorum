import { describe, expect, it } from 'vitest'
import { isScanRoot, reportPath, reportPathsOf } from './paths.ts'

const CHECKOUT = '/home/runner/work/app/app'

describe('isScanRoot', () => {
  it.each([
    '/',
    '/src',
    '/src/',
    '/home/runner/work/app/app',
    '/repo/packages/app//',
    '/a...b/c',
    '/a b/c',
  ])('takes %j, an absolute directory with no empty, . or .. segment', (root) => {
    expect(isScanRoot(root)).toBe(true)
  })

  it.each([
    '',
    'src',
    './src',
    '../src',
    'C:/src',
    '/a//b',
    '//a',
    '/a/./b',
    '/./a',
    '/a/../b',
    '/a/..',
    '/..',
    '/.',
  ])('refuses %j', (root) => {
    expect(isScanRoot(root)).toBe(false)
  })
})

describe('reportPathsOf', () => {
  it('takes the scan root, else the top level, with its trailing slash dropped', () => {
    expect(reportPathsOf(undefined, '/repo/')).toEqual({ root: '/repo', place: '' })
    expect(reportPathsOf('/scan//', '/repo')).toEqual({ root: '/scan', place: '' })
    expect(reportPathsOf(undefined, undefined)).toEqual({ place: '' })
  })

  it('names the root\'s place below the top level with a trailing slash, and no place at the top, outside it or with no top level', () => {
    expect(reportPathsOf('/repo/packages/app/', '/repo/')).toEqual({ root: '/repo/packages/app', place: 'packages/app/' })
    expect(reportPathsOf('/repo', '/repo')).toEqual({ root: '/repo', place: '' })
    expect(reportPathsOf('/repository/app', '/repo')).toEqual({ root: '/repository/app', place: '' })
    expect(reportPathsOf('/src', '/repo')).toEqual({ root: '/src', place: '' })
    expect(reportPathsOf('/repo/app', undefined)).toEqual({ root: '/repo/app', place: '' })
  })
})

describe('reportPath', () => {
  const checkout = reportPathsOf(CHECKOUT, CHECKOUT)

  it.each([
    ['src/a.js', 'src/a.js', 'path'],
    ['./src/a.js', 'src/a.js', 'path'],
    [`${CHECKOUT}/src/a.js`, 'src/a.js', 'path'],
    ['/elsewhere/src/a.js', undefined, 'path'],
    [CHECKOUT, undefined, 'path'],
    [`${CHECKOUT}/`, undefined, 'path'],
    [`${CHECKOUT}-other/src/a.js`, undefined, 'path'],
    ['src/../a.js', undefined, 'path'],
    ['src/./a.js', undefined, 'path'],
    ['../a.js', undefined, 'path'],
    ['././a.js', undefined, 'path'],
    ['src/a.js/', undefined, 'path'],
    ['src//a.js', undefined, 'path'],
    ['//src/a.js', undefined, 'path'],
    ['', undefined, 'path'],
    ['.', undefined, 'path'],
    ['./', undefined, 'path'],
    ['src/.../a.js', 'src/.../a.js', 'path'],
    ['src/..a.js', 'src/..a.js', 'path'],
    ['src/.hidden', 'src/.hidden', 'path'],
    ['src\\a.js', 'src\\a.js', 'path'],
    ['src/a%20b.js', 'src/a%20b.js', 'path'],
    ['file:///home/runner/work/app/app/src/a%20b.js', 'src/a b.js', 'uri'],
    ['file://localhost/home/runner/work/app/app/src/a.js', 'src/a.js', 'uri'],
    ['FILE://LOCALHOST/home/runner/work/app/app/src/a.js', 'src/a.js', 'uri'],
    ['file://LocalHost/home/runner/work/app/app/src/a.js', 'src/a.js', 'uri'],
    ['FILE:///home/runner/work/app/app/src/a.js', 'src/a.js', 'uri'],
    ['file:/home/runner/work/app/app/src/a.js', 'src/a.js', 'uri'],
    ['file://host/src/a.js', undefined, 'uri'],
    ['file:///elsewhere/src/a.js', undefined, 'uri'],
    ['file:src/a.js', undefined, 'uri'],
    ['file:', undefined, 'uri'],
    ['https://example.invalid/a.js', undefined, 'uri'],
    ['C:/a.js', undefined, 'uri'],
    ['src/%E0%A4%A.js', undefined, 'uri'],
    ['src/%252e%252e/a.js', 'src/%2e%2e/a.js', 'uri'],
    ['src/%2e%2e/a.js', undefined, 'uri'],
    ['src%2Fa.js', 'src/a.js', 'uri'],
    ['src/a%20b.js', 'src/a b.js', 'uri'],
    ['src/a%7E.js', 'src/a~.js', 'uri'],
    ['src/a.js', 'src/a.js', 'uri'],
  ] as const)('maps %s to %j', (written, mapped, kind) => {
    expect(reportPath(written, checkout, kind)).toBe(mapped)
  })

  it.each([
    ['a decoded NUL', 'src/a%00.js', 'uri'],
    ['a decoded tab', 'src/a%09.js', 'uri'],
    ['a decoded line feed', 'src/a%0A.js', 'uri'],
    ['the last C0 control, decoded', 'src/a%1F.js', 'uri'],
    ['a decoded DEL', 'src/a%7F.js', 'uri'],
    ['a decoded control in a file URI', 'file:///home/runner/work/app/app/src/a%0D.js', 'uri'],
    ['a decoded control at the start', '%00src/a.js', 'uri'],
    ['a decoded control after the scan root', `${CHECKOUT}/src/%1Bz.js`, 'uri'],
    ['a NUL the report wrote', 'src/a\x00.js', 'path'],
    ['a NUL a URI wrote', 'src/a\x00.js', 'uri'],
    ['a line feed the report wrote', 'src/a\n.js', 'path'],
    ['a DEL the report wrote', 'src/a\x7F.js', 'path'],
    ['a control in an absolute path under the scan root', `${CHECKOUT}/src/a\x1B.js`, 'path'],
  ] as const)('maps no path with %s', (_words, written, kind) => {
    expect(reportPath(written, checkout, kind)).toBeUndefined()
    // The scan root's place does not change that.
    expect(reportPath(written, reportPathsOf('/repo/app', '/repo'), kind)).toBeUndefined()
  })

  it('maps a path with the characters next to the controls: a space, a tilde and text past DEL', () => {
    expect(reportPath('src/a b.js', checkout, 'path')).toBe('src/a b.js')
    expect(reportPath('src/a~.js', checkout, 'path')).toBe('src/a~.js')
    expect(reportPath('src/%C3%A9.js', checkout, 'uri')).toBe('src/é.js')
  })

  it('puts a scan root\'s place below the top level in front of every path it maps', () => {
    const app = reportPathsOf('/repo/packages/app', '/repo')
    expect(reportPath('src/a.ts', app, 'path')).toBe('packages/app/src/a.ts')
    expect(reportPath('./src/a.ts', app, 'path')).toBe('packages/app/src/a.ts')
    expect(reportPath('/repo/packages/app/src/a.ts', app, 'path')).toBe('packages/app/src/a.ts')
    expect(reportPath('file:///repo/packages/app/src/a.ts', app, 'uri')).toBe('packages/app/src/a.ts')
    expect(reportPath('/repo/src/a.ts', app, 'path')).toBeUndefined()
    expect(reportPath('src/../a.ts', app, 'path')).toBeUndefined()
    const container = reportPathsOf('/src', '/repo')
    expect(reportPath('/src/a.ts', container, 'path')).toBe('a.ts')
    expect(reportPath('b/a.ts', container, 'path')).toBe('b/a.ts')
  })

  it('maps no absolute path with no scan root and no top level', () => {
    const none = reportPathsOf(undefined, undefined)
    expect(reportPath('/x/a.js', none, 'path')).toBeUndefined()
    expect(reportPath('file:///x/a.js', none, 'uri')).toBeUndefined()
    expect(reportPath('a.js', none, 'path')).toBe('a.js')
  })

  it('reads a root of / as the root of every absolute path', () => {
    const everything = reportPathsOf('/', '/repo')
    expect(reportPath('/x/a.js', everything, 'path')).toBe('x/a.js')
    expect(reportPath('//a.js', everything, 'path')).toBeUndefined()
  })

  it('decodes a URI once, so an encoded percent sign stays one', () => {
    expect(reportPath('src/a%2523.js', checkout, 'uri')).toBe('src/a%23.js')
  })

  it('refuses a path of a million slashes', () => {
    const slashes = '/'.repeat(1_000_000)
    expect(reportPath(`a${slashes}b`, checkout, 'path')).toBeUndefined()
    expect(reportPath(`${CHECKOUT}${slashes}`, checkout, 'path')).toBeUndefined()
  })
})
