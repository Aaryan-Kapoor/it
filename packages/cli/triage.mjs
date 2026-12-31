// Packs the guide an agent follows when something in It does not work, triage/TRIAGE.md, into
// the CLI, as tour.mjs packs the tour's. `it triage` fills in the places the guide marks with the
// facts of the installation it runs in. A place that is marked nowhere, or more than once, stops
// the build, so that the guide and what fills it in cannot drift apart unseen.
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const guide = readFileSync(path.join(here, 'triage', 'TRIAGE.md'), 'utf8')
// Each place but the version is marked once. The version is marked wherever it is needed
const ONCE = ['{{installation}}', '{{folder}}', '{{log}}']
for (const mark of ONCE)
  if (guide.split(mark).length !== 2)
    throw new Error(`triage/TRIAGE.md has to mark the place for ${mark} once, and marks it ${guide.split(mark).length - 1} times`)
if (!guide.includes('{{version}}')) throw new Error('triage/TRIAGE.md no longer marks the place for {{version}}')
const unknown = [...guide.matchAll(/\{\{([a-z]+)\}\}/g)].map((m) => m[0]).filter((mark) => mark !== '{{version}}' && !ONCE.includes(mark))
if (unknown.length) throw new Error(`triage/TRIAGE.md marks ${unknown.join(', ')}, which nothing fills in`)
writeFileSync(
  path.join(here, 'src/triage.generated.ts'),
  `// Written by packages/cli/triage.mjs. Do not edit.\nexport const GUIDE: string = ${JSON.stringify(guide)}\n`,
)
console.log('triage: the guide')
