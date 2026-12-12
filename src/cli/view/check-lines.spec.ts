import { describe, expect, it } from 'vitest'
import type { ProviderCheck } from '../../core/check.ts'
import { OLLAMA_OPENAI_WORDS } from '../../core/servers.ts'
import { providerCheck } from '../../testing/check.ts'
import { checkLines } from './check-lines.ts'

const texts = (check: ProviderCheck): string[] => checkLines(check).map(line => line.text)

describe('checkLines', () => {
  it.each<[string, Partial<ProviderCheck>, string]>([
    ['reached', {}, 'local: reached, its key accepted'],
    [
      'unreached',
      {
        reached: {
          outcome: 'unreachable',
          failure: { kind: 'network' },
        },
      },
      'local: not reached (network): check baseUrl, and that the server runs',
    ],
    [
      'a refused key',
      {
        reached: {
          outcome: 'key-refused',
          failure: { kind: 'http', status: 401 },
        },
      },
      'local: its key was refused (http 401): check apiKey or its variable',
    ],
    [
      'a timeout',
      {
        reached: {
          outcome: 'failed',
          failure: { kind: 'timeout' },
        },
      },
      'local: failed (timeout): check that the server runs, or raise timeoutMs',
    ],
    [
      'a failure',
      {
        reached: {
          outcome: 'failed',
          failure: { kind: 'http', status: 404 },
        },
      },
      'local: failed (http 404): check model and baseUrl',
    ],
    [
      'a check capped before its first request',
      {
        reached: { outcome: 'unsent' },
        capped: true,
      },
      'local: not checked: its first request\'s worst case is over the check\'s cap of 20000 tokens',
    ],
    [
      'JSON mode in a mode quorum may move',
      { json: 'works' },
      'local: JSON mode works',
    ],
    [
      'the structured output of a mode quorum never moves',
      { mode: 'own', json: 'works' },
      'local: its structured output works',
    ],
    [
      'prompt mode',
      { json: 'prompt-works' },
      'local: JSON mode failed, prompt mode works: set structuredOutput: prompt',
    ],
    [
      'no object in a mode quorum never moves',
      { mode: 'own', json: 'fails' },
      'local: its structured output failed: no JSON object came back',
    ],
    [
      'no object in either mode',
      { json: 'fails' },
      'local: JSON mode failed, and prompt mode did too',
    ],
    [
      'a prompt mode request that failed as a call',
      {
        json: 'fails',
        failed: {
          request: 'prompt',
          failure: { kind: 'http', status: 503 },
        },
      },
      'local: JSON mode failed, and the prompt mode request failed (http 503)',
    ],
    [
      'an answer in the reply',
      { answer: 'reply' },
      'local: answers in its reply',
    ],
    [
      'an answer that thinking moved',
      { answer: 'reply-with-thinking-lowered', lowered: 'off' },
      'local: answers only in its reasoning, and in its reply with thinking lowered to off: set thinking: off',
    ],
    [
      'an answer in reasoning',
      { answer: 'reasoning-only' },
      'local: answers only in its reasoning',
    ],
    [
      'an answer in reasoning, and a request with thinking lowered that failed',
      {
        answer: 'reasoning-only',
        failed: {
          request: 'thinking',
          failure: { kind: 'timeout' },
        },
      },
      'local: answers only in its reasoning, and the request with thinking lowered failed (timeout)',
    ],
    [
      'a limit honoured',
      {
        limit: { outcome: 'honoured', outputTokens: 64 },
      },
      'local: the reply limit is honoured',
    ],
    [
      'a limit ignored',
      {
        limit: { outcome: 'ignored', outputTokens: 210 },
      },
      'local: the reply limit is ignored: 210 tokens came back for a limit of 64',
    ],
    [
      'a limit ignored with no count',
      {
        limit: { outcome: 'ignored' },
      },
      'local: the reply limit is ignored: a reply past the limit of 64 tokens came back',
    ],
    [
      'a limit misreported',
      {
        limit: { outcome: 'misreported' },
      },
      'local: the reply limit is reported wrongly: the reply was cut with no cut-off reported',
    ],
    [
      'a limit unknown',
      {
        limit: { outcome: 'unknown' },
      },
      'local: the reply limit could not be checked',
    ],
    [
      'a limit request that failed',
      {
        limit: {
          outcome: 'unknown',
          failure: { kind: 'http', status: 500 },
        },
      },
      'local: the reply limit could not be checked: its request failed (http 500)',
    ],
    [
      'a window below the stated one',
      {
        window: {
          stated: 32768,
          discovery: { kind: 'read', window: 8192 },
        },
      },
      'local: the server loaded a window of 8192 tokens, less than contextTokens 32768: set contextTokens: 8192',
    ],
    [
      'a window that fits',
      {
        window: {
          stated: 32768,
          discovery: { kind: 'read', window: 32768 },
        },
      },
      'local: the server loaded a window of 32768 tokens, and contextTokens 32768 fits it',
    ],
    [
      'a window with no stated one',
      {
        window: {
          discovery: { kind: 'read', window: 8192 },
        },
      },
      'local: the server loaded a window of 8192 tokens',
    ],
    [
      'a trained context below the stated window',
      {
        window: {
          stated: 32768,
          discovery: { kind: 'read', window: 8192, trained: true },
        },
      },
      'local: the model\'s trained context is 8192 tokens, less than contextTokens 32768: set contextTokens: 8192',
    ],
    [
      'a trained context the stated window fits',
      {
        window: {
          stated: 32768,
          discovery: { kind: 'read', window: 131072, trained: true },
        },
      },
      'local: the model\'s trained context is 131072 tokens, and contextTokens 32768 fits it, sent as num_ctx',
    ],
    [
      'a trained context equal to the stated window',
      {
        window: {
          stated: 32768,
          discovery: { kind: 'read', window: 32768, trained: true },
        },
      },
      'local: the model\'s trained context is 32768 tokens, and contextTokens 32768 fits it, sent as num_ctx',
    ],
    [
      'a trained context with no stated window',
      {
        window: {
          discovery: { kind: 'read', window: 8192, trained: true },
        },
      },
      'local: the model\'s trained context is 8192 tokens',
    ],
    [
      'a window unread',
      {
        window: {
          stated: 32768,
          discovery: { kind: 'unread', failure: 'http', status: 404 },
        },
      },
      'local: the server\'s loaded window could not be read (http 404): set loadedWindow: off to skip the read',
    ],
    [
      'a window unread by a timeout',
      {
        window: {
          stated: 32768,
          discovery: { kind: 'unread', failure: 'timeout' },
        },
      },
      'local: the server\'s loaded window could not be read (timeout): set loadedWindow: off to skip the read',
    ],
    [
      'a model not loaded',
      {
        window: {
          stated: 32768,
          discovery: { kind: 'unread', failure: 'not-loaded' },
        },
      },
      'local: the model is not loaded on the server, so its window could not be read: load it with a window of at least 32768 tokens',
    ],
    [
      'a model not loaded, with no stated window',
      {
        window: {
          discovery: { kind: 'unread', failure: 'not-loaded' },
        },
      },
      'local: the model is not loaded on the server, so its window could not be read: load it',
    ],
    [
      'a refused endpoint',
      {
        window: {
          stated: 32768,
          discovery: { kind: 'refused', reason: 'ollama-openai' },
        },
      },
      `local: ${OLLAMA_OPENAI_WORDS}`,
    ],
    [
      'slots',
      {
        window: {
          stated: 32768,
          discovery: { kind: 'read', window: 32768, slots: 4 },
        },
      },
      'local: the server serves 4 calls at once',
    ],
    [
      'a count within the bound',
      {
        count: { tokens: 41, bound: 160 },
      },
      'local: the server counts 41 tokens for a request the byte bound puts at 160 or less',
    ],
    [
      'a count past the bound',
      {
        count: { tokens: 200, bound: 160 },
      },
      'local: the server counted 200 tokens, more than the byte bound\'s 160',
    ],
    [
      'a count that failed',
      {
        count: {
          failure: { kind: 'http', status: 404 },
        },
      },
      'local: the server\'s count failed (http 404): set tokenCount: bytes, or update the server',
    ],
    [
      'the cap',
      { capped: true },
      'local: stopped at the check\'s cap of 20000 tokens',
    ],
    [
      'a pass',
      { passed: true, durationMs: 4200 },
      'local: passed (4.2s)',
    ],
    [
      'no pass',
      { durationMs: 62_000 },
      'local: did not pass (1m02s)',
    ],
    [
      'a pass in a fraction of a second',
      { passed: true, durationMs: 40 },
      'local: passed (0.0s)',
    ],
    [
      'a long check',
      { durationMs: 3_725_000 },
      'local: did not pass (1h02m05s)',
    ],
  ])('words %s', (_name, over, line) => {
    expect(texts(providerCheck(over))).toContain(line)
  })

  it('writes a check capped before its first request as not checked, with no cap line and no reached line', () => {
    expect(texts(providerCheck({
      reached: { outcome: 'unsent' },
      capped: true,
      durationMs: 3,
    }))).toEqual([
      'local: not checked: its first request\'s worst case is over the check\'s cap of 20000 tokens',
      'local: did not pass (0.0s)',
    ])
  })

  it('writes the verdict as the one line with a glyph: answered for a pass, failed for none', () => {
    expect(checkLines(providerCheck({ passed: true, durationMs: 4200 })).at(-1)).toEqual({ glyph: 'answered', text: 'local: passed (4.2s)' })
    expect(checkLines(providerCheck({ durationMs: 62_000 })).at(-1)).toEqual({ glyph: 'failed', text: 'local: did not pass (1m02s)' })
    const lines = checkLines(providerCheck({
      json: 'works',
      answer: 'reply',
      limit: { outcome: 'honoured', outputTokens: 64 },
      capped: true,
      passed: true,
    }))
    expect(lines.slice(0, -1).every(line => line.glyph === undefined)).toBe(true)
  })

  it('writes no window line for a read that names no window', () => {
    const lines = texts(providerCheck({
      window: {
        stated: 32768,
        discovery: { kind: 'read', slots: 4 },
      },
    }))
    expect(lines).toContain('local: the server serves 4 calls at once')
    expect(lines.filter(line => line.includes('window'))).toEqual([])
    const none = texts(providerCheck({
      window: {
        stated: 32768,
        discovery: { kind: 'read' },
      },
    }))
    expect(none.filter(line => line.includes('window') || line.includes('context'))).toEqual([])
  })

  it('writes the lines of a check in the order of its requests', () => {
    expect(texts(providerCheck({
      json: 'prompt-works',
      answer: 'reply',
      limit: { outcome: 'honoured', outputTokens: 64 },
      window: {
        stated: 32768,
        discovery: { kind: 'read', window: 8192, slots: 4 },
      },
      count: { tokens: 41, bound: 160 },
      capped: true,
      durationMs: 4200,
    }))).toEqual([
      'local: reached, its key accepted',
      'local: JSON mode failed, prompt mode works: set structuredOutput: prompt',
      'local: answers in its reply',
      'local: the reply limit is honoured',
      'local: the server loaded a window of 8192 tokens, less than contextTokens 32768: set contextTokens: 8192',
      'local: the server serves 4 calls at once',
      'local: the server counts 41 tokens for a request the byte bound puts at 160 or less',
      'local: stopped at the check\'s cap of 20000 tokens',
      'local: did not pass (4.2s)',
    ])
  })

  it('writes every line inert, whatever the provider\'s id holds', () => {
    const hidden = `lo${String.fromCharCode(0x202E)}cal`
    const lines = texts(providerCheck({
      provider: { id: hidden, model: 'local-model' },
      json: 'works',
      passed: true,
    }))
    expect(lines).toEqual([
      'lo<U+202E>cal: reached, its key accepted',
      'lo<U+202E>cal: JSON mode works',
      'lo<U+202E>cal: passed (0.0s)',
    ])
    const command = texts(providerCheck({
      provider: { id: '::error', model: 'local-model' },
    }))
    expect(command.every(line => !line.startsWith('::'))).toBe(true)
  })
})
