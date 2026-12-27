// Writes It's native program (packages/it) into the source of this one, which carries it
// (`src/native.ts`), or that it carries none. A build for giving out has it written for each
// system in its turn (`release.mjs`), and one for this computer alone names the program:
//   node packages/cli/native.mjs [packages/it/dist/it]
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'

const here = path.dirname(fileURLToPath(import.meta.url))
export const packed = (program) => gzipSync(program, { level: 9 }).toString('base64')
export function carry(program) {
  writeFileSync(
    path.join(here, 'src/native.generated.ts'),
    `// Written by packages/cli/native.mjs. Do not edit.\n// The native program for this system, compressed, in base64, or nothing.\nexport const NATIVE: string | null = ${program ? JSON.stringify(packed(program)) : 'null'}\n`,
  )
}
const named = import.meta.url === pathToFileURL(process.argv[1] ?? '').href ? process.argv[2] : undefined
carry(named && readFileSync(named))
