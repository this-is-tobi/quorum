import { describe, expect, it } from 'vitest'
import { excludeMatcher } from '../core/exclude.ts'
import { ciWorkflowsProfile } from './ci-workflows.ts'
import { REFUTATION_VOTE } from './vote.ts'

describe('ciWorkflowsProfile', () => {
  it('judges each finding from outsider, gains and unguarded, none with related code', () => {
    expect(ciWorkflowsProfile.id).toBe('ci-workflows')
    expect(ciWorkflowsProfile.prompts.vote).toBe(REFUTATION_VOTE)
    expect(ciWorkflowsProfile.lenses).toEqual([
      { id: 'outsider', question: 'Can someone with no write access to the repository choose this text or code, or start this run: through a pull request from a fork, an issue, a comment, what a run of their code left behind, or an action\'s input that workflows fill with any of these? Keep=false for what only a maintainer sets, such as a tag, a release, a manual run\'s input or a branch of the repository itself.' },
      { id: 'gains', question: 'Does it give that person something they lack: a secret, a write token, a release, a deployment, or a self-hosted runner to run their code on? Keep=false when the workflow runs only on `pull_request` and on hosted runners, since a fork\'s run then has a read-only token and no secret, and when all they change is the result of their own run.' },
      { id: 'unguarded', question: 'Is it open as the file stands? Keep=false when something in the blocks you receive already stops it: the text reaches the shell through a quoted environment variable, the checkout takes the base branch, the job waits for a maintainer to approve that exact commit, or a condition limits it to trusted people.' },
    ])
  })

  it('is advisory, and asks for no more than the other unmeasured profiles do', () => {
    expect(ciWorkflowsProfile).toMatchObject({
      policy: { high: 'unanimous', medium: 'majority', low: 'off' },
      failOn: 'none',
      maxFindings: 20,
      changedLinesOnly: true,
    })
    for (const unset of [
      'rules',
      'requireRule',
      'testCoverage',
      'guidelines',
    ]) expect(Object.hasOwn(ciWorkflowsProfile, unset), unset).toBe(false)
  })

  const reads = excludeMatcher(ciWorkflowsProfile.paths ?? [])

  it.each([
    '.github/workflows/ci.yml',
    '.github/workflows/release.yaml',
    '.gitea/workflows/ci.yml',
    '.forgejo/workflows/ci.yaml',
    'action.yml',
    '.github/actions/setup/action.yaml',
    '.gitlab-ci.yml',
    'templates/build.gitlab-ci.yml',
    '.gitlab/ci/jobs/test.yml',
    '.circleci/config.yml',
    'azure-pipelines.yml',
    'build/azure-pipelines-release.yaml',
    '.azure-pipelines/steps/test.yml',
    '.azuredevops/pipelines/ci.yml',
    'bitbucket-pipelines.yml',
    '.woodpecker.yml',
    '.woodpecker.yaml',
    '.woodpecker/test.yaml',
    'Jenkinsfile',
    'ci/Jenkinsfile.release',
    'ci/deploy.jenkinsfile',
  ])('reads %s', (path) => {
    expect(reads(path)).toBe(true)
  })

  it.each([
    'src/action.ts',
    'src/workflows/ci.yml',
    '.github/dependabot.yml',
    '.github/workflows/scripts/build.sh',
    '.woodpecker/scripts/build.sh',
    'docs/azure-pipelines.md',
    'charts/app/values.yaml',
    'docker-compose.yml',
    'Dockerfile',
  ])('leaves %s to the other profiles', (path) => {
    expect(reads(path)).toBe(false)
  })

  it('names each kind of flaw it looks for by its CWE id', () => {
    for (const id of [
      'CWE-94',
      'CWE-829',
      'CWE-200',
      'CWE-345',
      'CWE-863',
    ]) expect(ciWorkflowsProfile.prompts.research).toContain(id)
  })

  it('leaves to a workflow linter what code finds on every line', () => {
    expect(ciWorkflowsProfile.doNotReport?.split('\n')).toEqual([
      '- an action pinned to no commit, or a job that sets no `permissions`, which a workflow linter finds by code',
      '- text or code that only a maintainer chooses, such as a tag, a release, a manual run\'s input or a repository variable',
      '- text that reaches the shell through an environment variable, quoted where the script uses it',
      '- a fork\'s `pull_request` run on a hosted runner, which has a read-only token and no secret',
      '- a job that is slow, that fails or that is badly written',
      '- issues in code the change does not touch',
    ])
  })

  it('says what its quote and its category hold, and leaves the fields to quorum\'s request', () => {
    expect(ciWorkflowsProfile.prompts.research).toMatch(/A finding's quote is the line that lets them in/)
    expect(ciWorkflowsProfile.prompts.research).not.toContain('`summary`')
    expect(ciWorkflowsProfile.prompts.research).not.toContain('verbatim')
    expect(ciWorkflowsProfile.prompts.research).not.toContain('{{')
  })
})
