/**
 * The event file of a GitHub `pull_request` run, in the shape GitHub's webhook documentation gives
 * (https://docs.github.com/en/webhooks/webhook-events-and-payloads#pull_request), trimmed to the fields `quorum post` reads
 * and the few that sit beside them. The repository is `example/project`, and no login, host or link is kept.
 */

/** The head commit of the pull request: 40 lowercase hex digits. */
export const HEAD_COMMIT = '4b1d0c3e5f7a9b2c4d6e8f0a1b3c5d7e9f102a3b'

/** The base branch's commit the pull request was opened or last updated against. */
export const BASE_COMMIT = '9e8d7c6b5a49382716051f2e3d4c5b6a79880a1b'

/** A `synchronize` event of pull request 7, whose head is a branch of the repository the workflow runs in. */
export const pullRequestEvent = {
  action: 'synchronize',
  number: 7,
  pull_request: {
    number: 7,
    state: 'open',
    head: {
      ref: 'feature',
      sha: HEAD_COMMIT,
      repo: { full_name: 'example/project' },
    },
    base: {
      ref: 'main',
      sha: BASE_COMMIT,
      repo: { full_name: 'example/project' },
    },
  },
  repository: { full_name: 'example/project' },
}
