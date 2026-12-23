import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { SCANNER_FILES } from './core/flags.ts'
import { hiddenLabels } from './core/sanitize.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** Every page under docs/, as a path from the repository root, in sorted order. */
const pages: string[] = (readdirSync(join(ROOT, 'docs'), { recursive: true }) as string[])
  .filter(name => name.endsWith('.md'))
  .map(name => join('docs', name))
  .sort()
const START = join('docs', '01-readme.md')
const files = ['README.md', ...pages]
const text = (file: string): string => readFileSync(join(ROOT, file), 'utf8')

/** The text without fenced code blocks, where a heading or a bracket is code. */
const withoutFences = (markdown: string): string => markdown.replace(/^```[\s\S]+?^```/gm, '')

/** A heading's anchor, the way GitHub and docpress make it: lower case, punctuation dropped, spaces to dashes. */
const slug = (heading: string): string => heading.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-')

function anchorsOf(file: string): Set<string> {
  return new Set([
    ...withoutFences(text(file)).matchAll(/^#{1,6} (.+)$/gm),
  ].map(match => slug(match[1])))
}

/** Every link target in the prose of a file that is not a URL (inline code is code, not a link). */
function links(file: string): string[] {
  const prose = withoutFences(text(file)).replace(/`[^`\n]*`/g, '')
  return [
    ...prose.matchAll(/\]\(([^)\s]+)\)/g),
  ].map(match => match[1]).filter(target => !/^[a-z][a-z0-9+.-]*:/i.test(target))
}

/** The code points of the sanitizer's hidden class that a line holds, the tab aside, as `U+XXXX` labels. */
const hiddenIn = (line: string): string[] => hiddenLabels(line.replaceAll('\t', ''))

interface Step { id?: string, name?: string, if?: string, uses?: string, with?: Record<string, unknown>, env?: Record<string, string>, run?: string, 'continue-on-error'?: boolean }
interface Job { if?: string, needs?: string, concurrency?: { group: string, 'cancel-in-progress': boolean }, 'timeout-minutes'?: number, permissions: Record<string, string>, outputs?: Record<string, string>, steps: Step[] }
interface Workflow { on: Record<string, unknown>, permissions: unknown, env?: Record<string, string>, jobs: Record<string, Job> }

/** The one YAML block of a page's `## <heading>` section before its first subsection, read as a workflow: the subsections after it may add jobs of their own. */
function workflowOf(file: string, heading: string): Workflow {
  const section = text(file).split(`\n## ${heading}\n`)[1]?.split(/^#{2,3} /m)[0] ?? ''
  const blocks = [
    ...section.matchAll(/^```yaml\n([\s\S]*?)^```/gm),
  ]
  expect(blocks).toHaveLength(1)
  return parse(blocks[0][1]) as Workflow
}

/** The jobs of the one YAML block of a page's `### <heading>` subsection before its first sub-subsection: jobs to add to the section's workflow. */
function jobsOf(file: string, heading: string): Record<string, Job> {
  const subsection = text(file).split(`\n### ${heading}\n`)[1]?.split(/^#{2,4} /m)[0] ?? ''
  const blocks = [
    ...subsection.matchAll(/^```yaml\n([\s\S]*?)^```/gm),
  ]
  expect(blocks).toHaveLength(1)
  return (parse(blocks[0][1]) as { jobs: Record<string, Job> }).jobs
}

function runs(job: Job): string[] {
  return job.steps.flatMap(step => step.run === undefined
    ? []
    : [step.run])
}
const mentions = (job: Job, word: string): boolean => JSON.stringify(job).includes(word)

/**
 * That the post job takes the review job's result by the id of its artifact and never by a name: a job that ran before the review job, the scan job of the
 * recipe, can create an artifact of any name, so a download by `quorum-result` could hand the post job a forged result. The review job's upload step has an
 * `id` and the job exports its `artifact-id`, the post job's one download names that output alone, and an empty output skips the download, since an empty
 * `artifact-ids` makes the action download every artifact of the run. No job of the workflow downloads the result's name, and the download fails on a digest
 * that is not the one GitHub recorded at the upload (`digest-mismatch: error`), before `quorum post` reads the file.
 */
function expectResultById(workflow: Workflow): void {
  const { review, post } = workflow.jobs
  const uploads = review.steps.filter(step => step.uses?.startsWith('actions/upload-artifact@'))
  expect(uploads.map(step => step.with?.name)).toEqual(['quorum-result'])
  const [upload] = uploads
  expect(typeof upload.id).toBe('string')
  expect(upload.id).not.toBe('')
  expect(review.outputs).toEqual({ 'result-id': '$' + `{{ steps.${upload.id}.outputs.artifact-id }}` })

  const downloads = post.steps.filter(step => step.uses?.startsWith('actions/download-artifact@'))
  expect(downloads).toHaveLength(1)
  const [download] = downloads
  expect(download.with).toEqual({
    'artifact-ids': '$' + '{{ needs.review.outputs.result-id }}',
    path: '$' + '{{ runner.temp }}',
    'digest-mismatch': 'error',
  })
  expect(download.if).toBe('$' + '{{ needs.review.outputs.result-id != \'\' }}')
  expect(post.steps.indexOf(download)).toBeLessThan(post.steps.findIndex(step => step.run?.includes('quorum post') === true))
  for (const job of Object.values(workflow.jobs)) {
    for (const step of job.steps.filter(each => each.uses?.startsWith('actions/download-artifact@'))) expect(step.with?.name).not.toBe('quorum-result')
  }
}

/** The pathspec the scan job gives git for one of `SCANNER_FILES`' patterns: a name with no `/` stands in any directory, as `exclude` reads it. */
function pathspec(pattern: string): string {
  return `:(glob)${pattern.includes('/')
    ? pattern
    : `**/${pattern}`}`
}

describe('the documentation', () => {
  it('resolves every relative link to a file, and every anchor to a heading of that file', () => {
    const broken: string[] = []
    for (const file of files) {
      for (const target of links(file)) {
        const [path, anchor] = target.split('#')
        const resolved = path === ''
          ? file
          : relative(ROOT, join(ROOT, dirname(file), path))
        if (!existsSync(join(ROOT, resolved))) broken.push(`${file}: ${target}`)
        else if (anchor !== undefined && resolved.endsWith('.md') && !anchorsOf(resolved).has(anchor)) broken.push(`${file}: ${target}`)
      }
    }
    expect(broken).toEqual([])
  })

  it('ends every page outside the start page and the reference section with a Next section naming one page', () => {
    const next = /\n## Next\n\n\[[^\]]+\]\([^)\s]+\.md(?:#[^)\s]*)?\) — .+\n$/
    expect(pages.filter(page => page !== START && !page.startsWith(join('docs', '95-reference')) && !next.test(text(page)))).toEqual([])
  })

  it('opens the start page with the README\'s title, as the website\'s introduction page of every repository does', () => {
    const title = (file: string): string | undefined => /^# (.+)$/m.exec(withoutFences(text(file)))?.[1]
    expect(title(START)).toBe(title('README.md'))
  })

  it('lists every page in the README table of contents', () => {
    const contents = withoutFences(text('README.md')).split(/^## Documentation$/m)[1]?.split(/^## /m)[0] ?? ''
    const listed = new Set([
      ...contents.replace(/`[^`\n]*`/g, '').matchAll(/\]\(([^)\s]+)\)/g),
    ].map(match => match[1].split('#')[0].replace(/^\.\//, '')))
    expect(pages.filter(page => page !== START && !listed.has(page))).toEqual([])
  })

  it('holds no hidden character in the README or any page, but line feeds and tabs', () => {
    const found = files.flatMap(file => text(file).split('\n').flatMap((line, index) => {
      const labels = hiddenIn(line)
      return labels.length > 0
        ? [`${file}:${index + 1} holds ${labels.join(', ')}`]
        : []
    }))
    expect(found).toEqual([])
  })

  it('holds a reference workflow that keeps the model key, the write token and the pull request\'s code apart', () => {
    const workflow = workflowOf(join('docs', '20-using', '80-reports.md'), 'A GitHub workflow')
    const { review, post } = workflow.jobs

    expect(Object.keys(workflow.on)).toEqual(['pull_request'])
    expect(workflow.permissions).toEqual({})

    expect(review.if).toContain('github.event.pull_request.head.repo.full_name')
    expect(review.if).toContain('github.repository')
    expect(review.permissions).toEqual({ contents: 'read' })
    const checkout = review.steps.find(step => step.uses?.startsWith('actions/checkout@'))
    expect(checkout?.with).toEqual({
      ref: '$' + '{{ github.event.pull_request.base.sha }}',
      'fetch-depth': 0,
      'persist-credentials': false,
    })
    const reviewRun = runs(review).find(run => run.includes('quorum --range')) ?? ''
    expect(reviewRun).toContain('--view public')
    expect(reviewRun).toMatch(/--output json="\$RUNNER_TEMP\//)

    expect(post.needs).toBe('review')
    expect(post.permissions['pull-requests']).toBe('write')
    expect(post.permissions['security-events']).toBe('write')
    const writes = Object.entries(post.permissions).filter(([, value]) => value === 'write')
    expect(writes.map(([name]) => name)).toEqual(['pull-requests', 'security-events'])
    expect(runs(post).some(run => run.includes('quorum post'))).toBe(true)
    expect(runs(post).some(run => run.includes('quorum report'))).toBe(false)
    const upload = post.steps.find(step => step.uses?.startsWith('github/codeql-action/upload-sarif@'))
    expect(upload?.with?.sha).toBe('$' + '{{ github.event.pull_request.head.sha }}')
    expect(upload?.with?.ref).toBe('refs/pull/$' + '{{ github.event.pull_request.number }}/head')
    expect(post.permissions).toMatchObject({ actions: 'read', contents: 'read' })

    expect(mentions(review, 'secrets.')).toBe(true)
    expect(mentions(post, 'secrets.')).toBe(false)
    expect(mentions(post, '_API_KEY')).toBe(false)
    expect([
      ...runs(review),
      ...runs(post),
    ].filter(run => run.includes('${{'))).toEqual([])
    expectResultById(workflow)
  })

  it('queues the post jobs of one pull request, so two overlapping runs never look before either has written', () => {
    for (const [file, heading] of [
      [
        join('docs', '20-using', '80-reports.md'),
        'A GitHub workflow',
      ],
      [
        join('docs', '20-using', '85-scanner-reports.md'),
        'A workflow with a scan job',
      ],
    ]) {
      const { post } = workflowOf(file, heading).jobs
      expect(post.concurrency, file).toEqual({
        group: 'quorum-post-$' + '{{ github.event.pull_request.number }}',
        'cancel-in-progress': false,
      })
    }
  })

  it('pins each action of a workflow to copy to a commit, since a tag can be moved to other code', () => {
    const files = [
      join('docs', '20-using', '80-reports.md'),
      join('docs', '20-using', '85-scanner-reports.md'),
    ]
    const uses = files.flatMap(file => [
      ...text(file).matchAll(/^[ +-]*uses: (.+)$/gm),
    ].map(match => match[1]))
    expect(uses.length).toBeGreaterThan(0)
    expect(uses.filter(action => !/^[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(action))).toEqual([])
    // one release of an action, whichever page or job names it
    expect(new Set(uses).size).toBe(new Set(uses.map(action => action.split('@')[0])).size)
  })

  it('posts no result when the review wrote none, and uploads no SARIF', () => {
    const { post } = workflowOf(join('docs', '20-using', '80-reports.md'), 'A GitHub workflow').jobs
    const hasResult = '$' + '{{ needs.review.outputs.result-id != \'\' }}'
    const posts = post.steps.filter(step => step.run?.includes('quorum post') === true)
    expect(posts).toHaveLength(1)
    const [step] = posts
    const run = step.run ?? ''

    // the token is the job's own, given to the one step that posts, and the id says whether the review wrote a result
    expect(step.env).toEqual({
      GITHUB_TOKEN: '$' + '{{ github.token }}',
      RESULT_ID: '$' + '{{ needs.review.outputs.result-id }}',
    })
    expect(post.steps.filter(each => JSON.stringify(each).includes('github.token'))).toEqual([step])

    // no id means no file: the step says so on the pull request and ends there, before it names a file
    expect(run).toContain('if [ -z "$RESULT_ID" ]; then exec quorum post --no-result; fi\n')
    expect(run.indexOf('--no-result')).toBeLessThan(run.indexOf('"$RUNNER_TEMP/quorum-result.json"'))
    expect(run.match(/--no-result/g)).toHaveLength(1)

    // a refused or failed post keeps its exit status, and still hands the job summary and the SARIF on: the outputs are written before the first request
    expect(step.id).toBe('post')
    expect(run).toContain('status=0\nquorum post "$RUNNER_TEMP/quorum-result.json"')
    expect(run).toContain('|| status=$?\n')
    expect(run).toContain('if [ -f "$RUNNER_TEMP/quorum-summary.md" ]; then cat "$RUNNER_TEMP/quorum-summary.md" >> "$GITHUB_STEP_SUMMARY"; fi\n')
    expect(run).toContain('if [ -f "$RUNNER_TEMP/quorum.sarif" ]; then echo "sarif=true" >> "$GITHUB_OUTPUT"; fi\n')
    expect(run.endsWith('exit "$status"\n')).toBe(true)

    // and no result means no SARIF: the upload runs when the step found one, even after a failed post
    const upload = post.steps.find(each => each.uses?.startsWith('github/codeql-action/upload-sarif@'))
    expect(post.steps.indexOf(upload as Step)).toBeGreaterThan(post.steps.indexOf(step))
    expect(upload?.if).toBe('$' + '{{ !cancelled() && steps.post.outputs.sarif == \'true\' }}')
    expect(post.steps.find(each => each.uses?.startsWith('actions/download-artifact@'))?.if).toBe(hasResult)
  })

  it('holds a submit job that holds the token for the platform alone, and downloads the result as the post job does', () => {
    const file = join('docs', '20-using', '80-reports.md')
    const { post } = workflowOf(file, 'A GitHub workflow').jobs
    const jobs = jobsOf(file, 'Results to quorum-platform')
    expect(Object.keys(jobs)).toEqual(['submit'])
    const { submit } = jobs
    const downloads = (job: Job): Step[] => job.steps.filter(step => step.uses?.startsWith('actions/download-artifact@'))

    // it follows the review job as the post job does, and holds the permission that asks GitHub for a token and no other
    expect(submit.needs).toBe('review')
    expect(submit.if).toBe(post.if)
    expect(submit.permissions).toEqual({ 'id-token': 'write' })

    // it holds no code, no key and no write token: no checkout, no secret, no model key through a variable, and the job's own token is named nowhere
    expect(submit.steps.some(step => step.uses?.startsWith('actions/checkout@'))).toBe(false)
    expect(mentions(submit, 'secrets.')).toBe(false)
    expect(mentions(submit, '_API_KEY')).toBe(false)
    expect(mentions(submit, 'github.token')).toBe(false)

    // it has two steps and no other: its download is the post job's, by the review job's artifact id, and comes before the one command it runs
    expect(submit.steps).toHaveLength(2)
    expect(downloads(submit)).toHaveLength(1)
    expect(downloads(submit)).toEqual(downloads(post))
    const [command, ...others] = runs(submit)
    expect(others).toEqual([])
    expect(command).toMatch(/^quorum-runner submit --url \S+ --project \S+ "\$RUNNER_TEMP\/quorum-result\.json"$/)
    expect(command).not.toContain('${{')
    expect(submit.steps.indexOf(downloads(submit)[0])).toBeLessThan(submit.steps.findIndex(step => step.run !== undefined))
  })

  it('holds a scan job that runs the pull request\'s code with no secret, and a review job that reads its reports as data', () => {
    const reference = workflowOf(join('docs', '20-using', '80-reports.md'), 'A GitHub workflow')
    const workflow = workflowOf(join('docs', '20-using', '85-scanner-reports.md'), 'A workflow with a scan job')
    const { scan, review, post } = workflow.jobs
    const runner = '$' + '{{ runner.temp }}'
    const stepUsing = (job: Job, action: string): Step | undefined => job.steps.find(step => step.uses?.startsWith(`${action}@`))

    expect(Object.keys(workflow.on)).toEqual(['pull_request'])
    expect(workflow.permissions).toEqual({})
    expect(Object.keys(workflow.jobs)).toEqual(['scan', 'review', 'post'])

    expect(scan.if).toContain('github.event.pull_request.head.repo.full_name')
    expect(scan.if).toContain('github.repository')
    expect(scan.permissions).toEqual({ contents: 'read' })
    expect(stepUsing(scan, 'actions/checkout')?.with).toEqual({
      ref: '$' + '{{ github.event.pull_request.head.sha }}',
      'fetch-depth': 0,
      'persist-credentials': false,
    })
    expect(mentions(scan, 'secrets.')).toBe(false)
    expect(mentions(scan, 'github.token')).toBe(false)
    expect(mentions(scan, 'GITHUB_TOKEN')).toBe(false)
    expect(scan['timeout-minutes']).toBeGreaterThan(0)
    expect(scan['timeout-minutes']).toBeLessThanOrEqual(60)
    for (const step of scan.steps.filter(({ uses }) => uses !== undefined && !uses.startsWith('actions/'))) expect(step.uses).toMatch(/^[\w-]+\/[\w.-]+@[0-9a-f]{40}$/)
    expect(scan.steps.some(step => step.uses?.startsWith('aquasecurity/setup-trivy@'))).toBe(true)
    const upload = stepUsing(scan, 'actions/upload-artifact')
    expect(upload?.if).toBe('$' + '{{ !cancelled() }}')
    expect(upload?.with?.path).toBe(`${runner}/scan`)

    const stepIndex = (word: string): number => scan.steps.findIndex(step => step.run?.includes(word) === true)
    const restore = stepIndex('--diff-filter=A')
    const tests = stepIndex('--coverage.reporter=lcovonly')
    const trivy = stepIndex('trivy fs --format sarif')
    const install = stepIndex('npm ci')
    const copy = stepIndex('lcov.info')
    expect(restore).toBeGreaterThanOrEqual(0)
    expect(tests).toBeGreaterThan(restore)
    expect(trivy).toBeGreaterThan(restore)
    // every scanner runs before the install and the tests, which can write an ignore file after the restore step
    expect(install).toBeGreaterThan(trivy)
    expect(tests).toBeGreaterThan(install)
    expect(scan.steps[tests].run).toContain('--coverage.reportOnFailure')
    expect(scan.steps[trivy].run).toContain('--output "$RUNNER_TEMP/scan/trivy.sarif"')
    const settings = scan.steps[restore].run ?? ''
    const specs = SCANNER_FILES.flatMap(({ patterns }) => patterns).map(pathspec)
    for (const spec of specs) expect(settings).toContain(`'${spec}'`)
    expect(settings.match(/':\(glob\)/g)).toHaveLength(specs.length)
    expect(settings).toMatch(/^set -euo pipefail\n/)
    const specsArgument = '"$' + '{specs[@]}"'
    const changed = (filter: string): string => `git diff --name-only -z --no-renames --no-ext-diff --diff-filter=${filter} "$BASE" HEAD -- ${specsArgument}`
    expect(settings).toContain(`${changed('A')} | xargs -0 -r rm --\n`)
    expect(settings).toContain(`${changed('DMT')} | xargs -0 -r git checkout "$BASE" --\n`)

    // the tests write to a directory of their own, which Vitest empties first, and a step that runs on a failure copies the tracefile into the scan directory
    expect(scan.steps[tests].run).toMatch(/--coverage\.reportsDirectory="\$RUNNER_TEMP\/coverage"/)
    expect(scan.steps[tests].run).not.toContain('$RUNNER_TEMP/scan')
    expect(copy).toBeGreaterThan(tests)
    expect(scan.steps[copy].if).toBe('$' + '{{ !cancelled() }}')
    expect(scan.steps[copy].run).toContain('cp "$RUNNER_TEMP/coverage/lcov.info" "$RUNNER_TEMP/scan/lcov.info"')
    expect(scan.steps.indexOf(upload as Step)).toBeGreaterThan(copy)
    expect(new Set(runs(scan).join('\n').match(/\$RUNNER_TEMP\/scan\/[\w.-]+/g))).toEqual(new Set(['$RUNNER_TEMP/scan/trivy.sarif', '$RUNNER_TEMP/scan/lcov.info']))

    expect(review.needs).toBe('scan')
    expect(review.if).toContain('!cancelled()')
    expect(review.if).toContain('github.event.pull_request.head.repo.full_name')
    expect(review.permissions).toEqual({ contents: 'read' })
    expect(stepUsing(review, 'actions/checkout')?.with).toEqual(stepUsing(reference.jobs.review, 'actions/checkout')?.with)
    const download = stepUsing(review, 'actions/download-artifact')
    expect(download?.with?.path).toBe(`${runner}/scan`)
    expect(download?.with?.name).toBe(upload?.with?.name)
    expect(download?.['continue-on-error']).toBe(true)
    const reviewRun = runs(review).find(run => run.includes('quorum --range')) ?? ''
    expect(reviewRun).toContain('--profile security --profile best-practices')
    expect(reviewRun).toContain('--sarif security="$RUNNER_TEMP/scan/trivy.sarif"')
    expect(reviewRun).toContain('--lcov "$RUNNER_TEMP/scan/lcov.info"')
    expect(reviewRun).toContain('--view public')
    expect(reviewRun).toMatch(/--output json="\$RUNNER_TEMP\//)
    expect(mentions(review, 'secrets.')).toBe(true)

    expect(post).toEqual(reference.jobs.post)
    // both pages name a release, and the same one
    expect(reference.env?.QUORUM_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
    expect(workflow.env?.QUORUM_VERSION).toBe(reference.env?.QUORUM_VERSION)
    expectResultById(workflow)
    expectResultById(reference)
    expect([
      ...runs(scan),
      ...runs(review),
      ...runs(post),
    ].filter(run => run.includes('${{'))).toEqual([])
  })
})
