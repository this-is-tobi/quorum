/**
 * The event file of a GitHub `pull_request` run, read by its own fields alone: the pull request's number, the commit
 * of its head, and the repositories its head and base sit in. The number comes from the event, never from a review's result.
 * What else the file holds is dropped unread, and a refusal says one fixed sentence, never a word of the file.
 */

import { z } from 'zod'
import { ConfigError } from '../core/errors.ts'

/** The largest event file the CLI reads, in bytes: it stops its read one byte past it, and `readEvent` takes the text that read gave. */
export const MAX_EVENT_BYTES = 32 * 1024 * 1024

const REFUSAL = 'the event file is not a pull request event quorum post reads'

/** A commit of a SHA-1 repository, or of a SHA-256 one: lowercase hex, as GitHub writes it. */
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

const repository = z.object({
  full_name: z.string().min(1),
})

const EVENT = z.object({
  pull_request: z.object({
    number: z.int().positive(),
    head: z.object({
      sha: z.string().regex(COMMIT),
      /** `null` for a pull request whose head repository was deleted. */
      repo: repository.nullable(),
    }),
    base: z.object({
      repo: repository,
    }),
  }),
})

/** The fields of a `pull_request` event that `quorum post` reads. */
export interface PullEvent {
  readonly number: number
  readonly head: string
  /** `owner/name` of the head's repository, or `null` when it is gone. */
  readonly headRepository: string | null
  readonly baseRepository: string
}

/**
 * The pull request an event file names.
 *
 * @throws ConfigError when `text` is no JSON, or holds no pull request of these fields. Its message is fixed.
 */
export function readEvent(text: string): PullEvent {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw refusal()
  }
  const event = EVENT.safeParse(json)
  if (!event.success) throw refusal()
  const { number, head, base } = event.data.pull_request
  return {
    number,
    head: head.sha,
    headRepository: head.repo?.full_name ?? null,
    baseRepository: base.repo.full_name,
  }
}

function refusal(): ConfigError {
  return new ConfigError([
    { path: '', message: REFUSAL },
  ])
}
