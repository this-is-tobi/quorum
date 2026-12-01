import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CONTRACTS } from './contracts.ts'

// The files a release attaches: `bun run compile:release` compiles one binary per target, copies every file
// of schema/ beside them (scripts/contracts.ts lists them) and writes a SHA256SUMS file of all of them into
// bin/release, beside the bin/quorum of `bun run compile`; bin/ is git-ignored and outside the npm
// package's `files`. Bun cross-compiles, so one machine builds all four (it downloads the other targets'
// runtimes on the first run), and the CD builds them on Linux from the tagged commit. Each binary keeps the
// flags `bun run compile` uses, so none reads a .env or a bunfig.toml from the directory it runs in. A
// contract is copied as committed: scripts/contracts.spec.ts holds each equal to the code. Nothing here is
// published: the CD attaches and attests the files.

export const RELEASE_TARGETS = [
  'linux-x64',
  'linux-arm64',
  'darwin-x64',
  'darwin-arm64',
] as const

const RELEASE_DIR = 'bin/release'
const ROOT = fileURLToPath(new URL('..', import.meta.url))

export interface ReleaseBuild {
  target: string
  /** Where the binary is written, relative to the repository root. */
  outfile: string
  /** The arguments `bun` runs with, from the repository root. */
  args: string[]
}

/** One `bun build` per target, in `RELEASE_TARGETS` order. */
export function releaseBuilds(): ReleaseBuild[] {
  return RELEASE_TARGETS.map((target) => {
    const outfile = `${RELEASE_DIR}/quorum-${target}`
    return {
      target,
      outfile,
      args: [
        'build',
        '--compile',
        '--no-compile-autoload-dotenv',
        '--no-compile-autoload-bunfig',
        `--target=bun-${target}`,
        './src/cli/bin.ts',
        '--outfile',
        outfile,
      ],
    }
  })
}

/** Each file of schema/ a release attaches, from its committed file to the release directory, flat, in the order of `CONTRACTS`. */
export function releaseContracts(): ReadonlyArray<{ readonly from: string, readonly to: string }> {
  return CONTRACTS.map(({ file }) => ({ from: file, to: `${RELEASE_DIR}/${basename(file)}` }))
}

/** The line `sha256sum -c` reads for a file: the lowercase hex digest, two spaces, the name. */
export function sha256sumLine(name: string, content: Uint8Array): string {
  return `${createHash('sha256').update(content).digest('hex')}  ${name}`
}

function fail(message: string): never {
  console.error(`Error: ${message}`)
  process.exit(1)
}

function buildRelease(): void {
  if (!process.versions.bun)
    fail('this script compiles with the Bun that runs it: run `bun run compile:release`')
  const builds = releaseBuilds()
  const contracts = releaseContracts()
  // The directory ends up holding exactly the binaries, the contract files and SHA256SUMS, never a leftover of an earlier run.
  rmSync(join(ROOT, RELEASE_DIR), { recursive: true, force: true })
  mkdirSync(join(ROOT, RELEASE_DIR), { recursive: true })
  for (const { target, args } of builds) {
    console.error(`Compiling quorum-${target}...`)
    const result = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' })
    if (result.error)
      fail(`cannot run ${process.execPath} for ${target}: ${result.error.message}`)
    if (result.status !== 0) {
      fail(`the build for ${target} failed, ${result.status === null
        ? `stopped by ${result.signal}`
        : `exit code ${result.status}`}`)
    }
  }
  for (const { from, to } of contracts) {
    try {
      copyFileSync(join(ROOT, from), join(ROOT, to))
    } catch (error) {
      fail(`cannot copy ${from}: ${error instanceof Error
        ? error.message
        : String(error)}`)
    }
  }
  // Written only once every file is there, so an incomplete set has no checksums to vouch for it.
  const sums = [
    ...builds.map(({ outfile }) => outfile),
    ...contracts.map(({ to }) => to),
  ]
    .map(path => `${sha256sumLine(basename(path), readFileSync(join(ROOT, path)))}\n`)
  writeFileSync(join(ROOT, RELEASE_DIR, 'SHA256SUMS'), sums.join(''))
  console.error(`Wrote ${builds.length} binaries, ${contracts.length} contract files and SHA256SUMS to ${RELEASE_DIR}`)
}

if (import.meta.main) buildRelease()
