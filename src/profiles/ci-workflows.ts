import type { Profile } from '../core/types.ts'
import { REFUTATION_VOTE } from './vote.ts'

/**
 * What an outsider, someone with no write access to the repository, can do through the CI workflow files a change touches, as an
 * advisory review: text of theirs run as a script, code of theirs run with a secret or a write token. It is the one built-in profile
 * with `paths`: its research reads the files a CI system runs and no other, and a change that holds none costs no call. It fails nothing
 * (`failOn: none`), asks for 20 findings a request and keeps a finding only near a line the change adds or removes, and it is deep-frozen
 * data as the other built-in profiles are. Its labelled set is `bench/ci-workflows/`, of which no figure is published yet: it is design
 * intent, not measured precision.
 *
 * Unpinned actions and missing `permissions` are on its do-not-report list: a workflow linter finds each by code, and one on every line
 * would fill the 20. No lens sets `relatedCode`, which reads programming languages and no YAML. It lists no review rule, since
 * `requireRule` would drop a true finding that cites none and the rules would only repeat the template.
 */
export const ciWorkflowsProfile: Profile = Object.freeze({
  id: 'ci-workflows',
  prompts: Object.freeze({
    research: [
      'Review this diff of CI workflow files for one thing: what an outsider, someone with no write access to the repository, can make them do. An outsider opens a pull request from a fork, files an issue or writes a comment, so its title, body, branch name, commit messages, file names and code are theirs. Look for:',
      '- their text put into a script before the shell reads it: a `github.event` or `github.head_ref` expression in a `run` step or in a script an action takes, an Azure Pipelines `$( )` macro, a double-quoted Groovy string in a Jenkinsfile, or a line written to `$GITHUB_ENV` or `$GITHUB_PATH`',
      '- their code run with rights a fork\'s pull request lacks: a workflow on `pull_request_target`, `workflow_run`, `issue_comment` or the like that checks out the pull request, then installs, builds, tests or runs any of it',
      '- a secret, a write token, a deployment or a self-hosted runner that a run they can start reaches',
      '- an artifact, a cache or an output that a run of their code wrote and a run with more rights trusts',
      '- a check of who started the run, or of what they sent, that they can pass',
      '',
      'An action\'s own input counts as theirs when a workflow would naturally pass it such text. A finding\'s quote is the line that lets them in: the expression, the checkout, the download or the check, or, when another line of the change is what opens it, such as a new trigger, that line. Its category is its CWE id: CWE-94 for text run as a script, CWE-829 for their code run with those rights, CWE-200 for a secret they can read, CWE-345 for an artifact or a cache trusted without a check, or CWE-863 for a check they can pass.',
    ].join('\n'),
    vote: REFUTATION_VOTE,
  }),
  lenses: Object.freeze([
    Object.freeze({
      id: 'outsider',
      question: 'Can someone with no write access to the repository choose this text or code, or start this run: through a pull request from a fork, an issue, a comment, what a run of their code left behind, or an action\'s input that workflows fill with any of these? Keep=false for what only a maintainer sets, such as a tag, a release, a manual run\'s input or a branch of the repository itself.',
    }),
    Object.freeze({
      id: 'gains',
      question: 'Does it give that person something they lack: a secret, a write token, a release, a deployment, or a self-hosted runner to run their code on? Keep=false when the workflow runs only on `pull_request` and on hosted runners, since a fork\'s run then has a read-only token and no secret, and when all they change is the result of their own run.',
    }),
    Object.freeze({
      id: 'unguarded',
      question: 'Is it open as the file stands? Keep=false when something in the blocks you receive already stops it: the text reaches the shell through a quoted environment variable, the checkout takes the base branch, the job waits for a maintainer to approve that exact commit, or a condition limits it to trusted people.',
    }),
  ]),
  policy: Object.freeze({ high: 'unanimous', medium: 'majority', low: 'off' }),
  failOn: 'none',
  maxFindings: 20,
  changedLinesOnly: true,
  paths: Object.freeze([
    '.github/workflows/*',
    '.gitea/workflows/*',
    '.forgejo/workflows/*',
    'action.yml',
    'action.yaml',
    '*.gitlab-ci.yml',
    '.gitlab/ci/**',
    '.circleci/**',
    'azure-pipelines*.yml',
    'azure-pipelines*.yaml',
    '.azure-pipelines/**',
    '.azuredevops/**',
    'bitbucket-pipelines.yml',
    '.woodpecker.yml',
    '.woodpecker.yaml',
    '.woodpecker/*',
    'Jenkinsfile*',
    '*.jenkinsfile',
  ]),
  doNotReport: [
    '- an action pinned to no commit, or a job that sets no `permissions`, which a workflow linter finds by code',
    '- text or code that only a maintainer chooses, such as a tag, a release, a manual run\'s input or a repository variable',
    '- text that reaches the shell through an environment variable, quoted where the script uses it',
    '- a fork\'s `pull_request` run on a hosted runner, which has a read-only token and no secret',
    '- a job that is slow, that fails or that is badly written',
    '- issues in code the change does not touch',
  ].join('\n'),
})
