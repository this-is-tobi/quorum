import { describe, expect, it } from 'vitest'
import { discoveryOf, MAX_STATED_TIMEOUT_MS, retriesProblem, timeoutProblem } from './ports.ts'

describe('timeoutProblem', () => {
  it('takes a deadline of whole milliseconds from 1000 to the maximum it is given, and words any other value with what to write', () => {
    expect(timeoutProblem(1000)).toBeUndefined()
    expect(timeoutProblem(86_400_000)).toBeUndefined()
    for (const value of [
      86_400_001,
      999,
      1.5,
      '1000',
      Number.NaN,
      undefined,
    ]) {
      expect(timeoutProblem(value)).toBe('must be a whole number of milliseconds from 1000 to 86400000')
    }
    expect(timeoutProblem(518_400_000, MAX_STATED_TIMEOUT_MS)).toBeUndefined()
    expect(timeoutProblem(518_400_001, MAX_STATED_TIMEOUT_MS)).toBe('must be a whole number of milliseconds from 1000 to 518400000')
  })
})

describe('retriesProblem', () => {
  it('takes retries that are a whole number from 0 to 5, and words any other value with what to write', () => {
    expect(retriesProblem(0)).toBeUndefined()
    expect(retriesProblem(5)).toBeUndefined()
    for (const value of [
      -1,
      6,
      1.5,
      '2',
      undefined,
    ]) {
      expect(retriesProblem(value)).toBe('must be a whole number from 0 to 5')
    }
  })
})

describe('discoveryOf', () => {
  it('reads a discovery as own data, keeping a window and slots only when each is a whole number of at least 1', () => {
    expect(discoveryOf({ kind: 'read', window: 8192, slots: 4 })).toEqual({ kind: 'read', window: 8192, slots: 4 })
    expect(discoveryOf({ kind: 'read', window: 8192 })).toEqual({ kind: 'read', window: 8192 })
    expect(discoveryOf({ kind: 'read', slots: 2 })).toEqual({ kind: 'read', slots: 2 })
    expect(discoveryOf({ kind: 'read' })).toEqual({ kind: 'read' })
    expect(discoveryOf({
      kind: 'read',
      window: undefined,
      slots: undefined,
      extra: 'ignored',
    })).toEqual({ kind: 'read' })
    for (const bad of [
      0,
      -1,
      1.5,
      '8192',
      null,
      Number.NaN,
      2 ** 53,
    ]) {
      expect(discoveryOf({ kind: 'read', window: bad })).toEqual({ kind: 'unread', failure: 'unreadable' })
      expect(discoveryOf({ kind: 'read', window: 8192, slots: bad })).toEqual({ kind: 'unread', failure: 'unreadable' })
    }
    expect(discoveryOf({ kind: 'unread', failure: 'http', status: 404 })).toEqual({ kind: 'unread', failure: 'http', status: 404 })
    for (const failure of [
      'network',
      'timeout',
      'unreadable',
      'not-loaded',
    ]) {
      expect(discoveryOf({ kind: 'unread', failure })).toEqual({ kind: 'unread', failure })
    }
    for (const status of [
      99,
      600,
      404.5,
      '404',
      null,
    ]) {
      expect(discoveryOf({ kind: 'unread', failure: 'http', status })).toEqual({ kind: 'unread', failure: 'unreadable' })
    }
    expect(discoveryOf({ kind: 'refused', reason: 'ollama-openai' })).toEqual({ kind: 'refused', reason: 'ollama-openai' })
  })

  it.each([
    null,
    'read',
    [],
    { kind: 'read', window: 0 },
    { kind: 'refused', reason: 'other' },
    { kind: 'unread', failure: 'gone' },
  ])('reads %j as unreadable', (value) => {
    expect(discoveryOf(value)).toEqual({ kind: 'unread', failure: 'unreadable' })
  })

  it('keeps trained only when it is own data, exactly true, on a read with a window', () => {
    const unreadable = { kind: 'unread', failure: 'unreadable' }
    expect(discoveryOf({ kind: 'read', window: 8192, trained: true })).toStrictEqual({ kind: 'read', window: 8192, trained: true })
    expect(discoveryOf({
      kind: 'read',
      window: 8192,
      slots: 2,
      trained: true,
    })).toStrictEqual({
      kind: 'read',
      window: 8192,
      slots: 2,
      trained: true,
    })
    expect(discoveryOf({ kind: 'read', window: 8192, trained: undefined })).toStrictEqual({ kind: 'read', window: 8192 })
    for (const bad of ['yes', 'true', 1, false, null, {}]) {
      expect(discoveryOf({ kind: 'read', window: 8192, trained: bad }), JSON.stringify(bad)).toEqual(unreadable)
    }
    expect(discoveryOf(Object.defineProperty({ kind: 'read', window: 8192 }, 'trained', {
      get: () => true,
      enumerable: true,
    }))).toEqual(unreadable)
    expect(discoveryOf(Object.create({ trained: true }, {
      kind: { value: 'read', enumerable: true },
      window: { value: 8192, enumerable: true },
    }) as unknown)).toStrictEqual({ kind: 'read', window: 8192 })
    expect(discoveryOf({ kind: 'read', trained: true })).toEqual(unreadable)
    expect(discoveryOf({ kind: 'read', slots: 2, trained: true })).toEqual(unreadable)
  })

  it('never runs a getter of a discovery', () => {
    let ran = 0
    const getter = {
      get: () => {
        ran += 1
        return 8192
      },
      enumerable: true,
    }
    expect(discoveryOf(Object.defineProperty({ kind: 'read' }, 'window', getter))).toEqual({ kind: 'unread', failure: 'unreadable' })
    expect(discoveryOf(Object.defineProperty({}, 'kind', {
      get: () => {
        ran += 1
        return 'read'
      },
    }))).toEqual({ kind: 'unread', failure: 'unreadable' })
    expect(discoveryOf(Object.create({ kind: 'read', window: 8192 }) as unknown)).toEqual({ kind: 'unread', failure: 'unreadable' })
    expect(ran).toBe(0)
  })
})
