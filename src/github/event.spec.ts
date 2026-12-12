import { describe, expect, it } from 'vitest'
import { ConfigError } from '../core/errors.ts'
import { BASE_COMMIT, HEAD_COMMIT, pullRequestEvent } from '../testing/fixtures/github-event.ts'
import { MAX_EVENT_BYTES, readEvent } from './event.ts'

const REFUSAL = 'the event file is not a pull request event quorum post reads'

/** The fixture's event with `change` applied to its `pull_request`, as the text of an event file. */
function eventWith(change: (pull: Record<string, unknown>) => Record<string, unknown>): string {
  return JSON.stringify({
    ...pullRequestEvent,
    pull_request: change({ ...pullRequestEvent.pull_request }),
  })
}

describe('readEvent', () => {
  it('reads the numbers, the commits and the repositories of a pull_request event', () => {
    expect(readEvent(JSON.stringify(pullRequestEvent))).toEqual({
      number: 7,
      head: HEAD_COMMIT,
      headRepository: 'example/project',
      baseRepository: 'example/project',
    })
  })

  it('reads a pull request of a fork by its own repositories', () => {
    const text = eventWith(pull => ({
      ...pull,
      head: {
        ...pullRequestEvent.pull_request.head,
        repo: { full_name: 'someone/project' },
      },
    }))
    expect(readEvent(text)).toMatchObject({ headRepository: 'someone/project', baseRepository: 'example/project' })
  })

  it('reads a commit of 64 hex digits, a repository that keeps its objects in SHA-256', () => {
    const long = 'c'.repeat(64)
    const text = eventWith(pull => ({
      ...pull,
      head: { ...pullRequestEvent.pull_request.head, sha: long },
    }))
    expect(readEvent(text).head).toBe(long)
  })

  it('reads no commit of the base, which no check of the post needs: a base with no commit is no refusal', () => {
    const text = eventWith(pull => ({
      ...pull,
      base: {
        ref: 'main',
        repo: { full_name: 'example/project' },
      },
    }))
    expect(readEvent(text)).toEqual({
      number: 7,
      head: HEAD_COMMIT,
      headRepository: 'example/project',
      baseRepository: 'example/project',
    })
  })

  it('reads a gone head repository as null', () => {
    const text = eventWith(pull => ({
      ...pull,
      head: { ref: 'feature', sha: HEAD_COMMIT, repo: null },
    }))
    expect(readEvent(text)).toMatchObject({ number: 7, headRepository: null, baseRepository: 'example/project' })
  })

  it('reads a __proto__ key as no field', () => {
    const { head, base } = pullRequestEvent.pull_request
    // A JSON text makes `__proto__` an own key, which a merge of the parsed value into another object would turn into a prototype.
    const asWholeEvent = `{"__proto__":{"pull_request":${JSON.stringify(pullRequestEvent.pull_request)}}}`
    const asNumber = `{"pull_request":{"head":${JSON.stringify(head)},"base":${JSON.stringify(base)},"__proto__":{"number":7}}}`
    const asHeadCommit = `{"pull_request":{"number":7,"base":${JSON.stringify(base)},"head":{"repo":null,"__proto__":{"sha":"${HEAD_COMMIT}"}}}}`
    for (const text of [asWholeEvent, asNumber, asHeadCommit]) expect(() => readEvent(text)).toThrow(ConfigError)

    const beside = `{"__proto__":{"number":99},"pull_request":${JSON.stringify(pullRequestEvent.pull_request).replace('"number":7', '"__proto__":{"number":99},"number":7')}}`
    expect(readEvent(beside).number).toBe(7)
  })

  it.each([
    [
      'a number as a string',
      eventWith(pull => ({ ...pull, number: '7' })),
    ],
    [
      'a number of zero',
      eventWith(pull => ({ ...pull, number: 0 })),
    ],
    [
      'a number that is no whole one',
      eventWith(pull => ({ ...pull, number: 7.5 })),
    ],
    [
      'a short head',
      eventWith(pull => ({
        ...pull,
        head: {
          ...pullRequestEvent.pull_request.head,
          sha: HEAD_COMMIT.slice(0, 7),
        },
      })),
    ],
    [
      'a head in capitals',
      eventWith(pull => ({
        ...pull,
        head: {
          ...pullRequestEvent.pull_request.head,
          sha: HEAD_COMMIT.toUpperCase(),
        },
      })),
    ],
    [
      'a head that is not hex',
      eventWith(pull => ({
        ...pull,
        head: {
          ...pullRequestEvent.pull_request.head,
          sha: 'g'.repeat(40),
        },
      })),
    ],
    [
      'a head repository with no name',
      eventWith(pull => ({
        ...pull,
        head: { ...pullRequestEvent.pull_request.head, repo: {} },
      })),
    ],
    [
      'no head repository field',
      eventWith(pull => ({
        ...pull,
        head: { ref: 'feature', sha: HEAD_COMMIT },
      })),
    ],
    [
      'no base repository',
      eventWith(pull => ({
        ...pull,
        base: { ref: 'main', sha: BASE_COMMIT, repo: null },
      })),
    ],
    [
      'no pull_request',
      JSON.stringify({ action: 'created', number: 7, repository: pullRequestEvent.repository }),
    ],
    [
      'a pull_request of null',
      JSON.stringify({ pull_request: null }),
    ],
    [
      'an array',
      JSON.stringify([pullRequestEvent]),
    ],
    [
      'a string',
      JSON.stringify('pull_request'),
    ],
    ['text that is not JSON', '{"pull_request": '],
    ['no text', ''],
  ])('refuses an event with %s', (_name, text) => {
    expect(() => readEvent(text)).toThrow(new ConfigError([
      { path: '', message: REFUSAL },
    ]))
  })

  it('says nothing of the text it refuses', () => {
    const secret = 'sentinel-token-value'
    let message = ''
    try {
      readEvent(`{"pull_request": "${secret}`)
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toBe(REFUSAL)
  })

  it('bounds the file the CLI reads at 32 MiB', () => {
    expect(MAX_EVENT_BYTES).toBe(32 * 1024 * 1024)
  })
})
