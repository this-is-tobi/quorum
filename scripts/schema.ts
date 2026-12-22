import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { ResultContracts } from './contracts.ts'
import { CONTRACTS, contractText, RESULT_CONTRACTS_FILE, resultContracts } from './contracts.ts'

// Every file of schema/: the config's JSON Schema, which editors read for a YAML or JSON config, and the
// contracts of scripts/contracts.ts. scripts/contracts.spec.ts fails when a committed file differs from what
// this writes, so run `bun run schema` after changing a zod schema a file is made from. It records the release the
// schemas of a result changed after too, which the same spec holds the next release to: a minor, never a patch.
const root = new URL('../', import.meta.url)
mkdirSync(new URL('schema/', root), { recursive: true })
for (const contract of CONTRACTS) writeFileSync(new URL(contract.file, root), contractText(contract))
console.log(`wrote ${CONTRACTS.length} files to schema/`)

const read = (file: string): unknown => JSON.parse(readFileSync(new URL(file, root), 'utf8'))
const recorded = read(RESULT_CONTRACTS_FILE) as ResultContracts
const { version } = read('package.json') as { version: string }
const contracts = resultContracts(recorded, version)
writeFileSync(new URL(RESULT_CONTRACTS_FILE, root), `${JSON.stringify(contracts, null, 2)}\n`)
if (contracts.changedAfter !== recorded.changedAfter)
  console.log(`the schemas of a result changed after ${version}: release them as a minor, with a feat commit`)
