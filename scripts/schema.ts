import { mkdirSync, writeFileSync } from 'node:fs'
import { CONTRACTS, contractText } from './contracts.ts'

// Every file of schema/: the config's JSON Schema, which editors read for a YAML or JSON config, and the
// contracts of scripts/contracts.ts. scripts/contracts.spec.ts fails when a committed file differs from what
// this writes, so run `bun run schema` after changing a zod schema a file is made from.
const root = new URL('../', import.meta.url)
mkdirSync(new URL('schema/', root), { recursive: true })
for (const contract of CONTRACTS) writeFileSync(new URL(contract.file, root), contractText(contract))
console.log(`wrote ${CONTRACTS.length} files to schema/`)
