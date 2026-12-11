// Bundles the in-page script and writes it where the content service can serve it. The service
// puts the script first in every page, pinned by the version in its address.
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = path.dirname(fileURLToPath(import.meta.url))
// The script is sent to every browser that shows a page, so it says whose it is and under what
// terms in its own first line, which minifying keeps. It says where the terms that came with
// this very copy can be read, and names no address that could later hold other terms
const NOTICE =
  '/*! It. Copyright (c) 2026 Aaryan Kapoor. Source-available under the Sustainable Use License 1.0 (SUL-1.0). This notice stays with the script. The terms are in LICENSE.md: the site that shows this page serves it at /LICENSE.md, and it is in the folder It is installed in. */'
const out = await build({
  entryPoints: [path.join(here, 'src/it.ts')],
  bundle: true,
  format: 'iife',
  minify: true,
  target: 'es2020',
  write: false,
  banner: { js: NOTICE },
})
// What draws a picture of a document, as a module of its own that a document fetches only when it
// is asked for a picture
const shot = await build({
  entryPoints: [path.join(here, 'src/shoot.ts')],
  bundle: true,
  format: 'esm',
  minify: true,
  target: 'es2020',
  write: false,
  legalComments: 'inline',
  banner: { js: NOTICE },
})
const shooter = shot.outputFiles[0].text
const shooterVersion = createHash('sha256').update(shooter).digest('hex').slice(0, 12)
const code = out.outputFiles[0].text
// The script is written into every page inside a <script> element, which the words below would
// end or change the reading of
if (/<\/script|<!--|<script/i.test(code)) throw new Error('The in-page script holds words that would end the element it is written into a page in.')
const version = createHash('sha256').update(code).digest('hex').slice(0, 12)
mkdirSync(path.join(here, 'dist'), { recursive: true })
writeFileSync(path.join(here, 'dist/it.js'), code)
writeFileSync(
  path.join(here, '../content/src/runtime.generated.ts'),
  `// Written by packages/runtime/build.mjs. Do not edit.\nexport const RUNTIME_VERSION = ${JSON.stringify(version)}\nexport const RUNTIME = ${JSON.stringify(code)}\nexport const SHOOTER_VERSION = ${JSON.stringify(shooterVersion)}\nexport const SHOOTER = ${JSON.stringify(shooter)}\n`,
)
writeFileSync(path.join(here, 'dist/shoot.js'), shooter)
console.log(`shooter ${shooterVersion}, ${shooter.length} bytes`)
console.log(`runtime ${version}, ${code.length} bytes`)
