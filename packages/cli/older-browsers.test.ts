// That a browser older than most can read what It is built into: the site, what it runs beside
// itself, and the script in every page. A browser refuses the whole of a script for one thing in it
// that it does not know, and then nothing of the site is there. This reads the built files
// (`npm run generate`), as what a library brings is in no source of ours.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { transform } from 'esbuild'
import { expect, test } from 'vitest'

const root = path.join(__dirname, '../..')
const site = path.join(root, 'web/dist')
if (!existsSync(site)) throw new Error('There is no built site to read. Run `npm run generate` first.')
const built = [
  ...readdirSync(site, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.js'))
    .map((name) => path.join(site, name)),
  path.join(root, 'packages/runtime/dist/it.js'),
  path.join(root, 'packages/runtime/dist/still.js'),
]
/** What is told of each: those that a browser of its age would refuse, and what for. */
const OLD = ['safari16.0', 'chrome103', 'firefox104']

/** What a regular expression may have that Safari 16.0 refuses, by how it is written. esbuild sees the first alone, and that only outside a string. */
const IN_PATTERNS = {
  'a look behind': /\(\?<[=!]/,
  'flags for a part': /\(\?(?:[ims]+(?:-[ims]*)?|-[ims]+):/,
  // One expression has no bare slash in it, so two of them side by side are not taken for one
  'two groups of one name': /\(\?<([\w$]+)>(?:[^/\n]|\\\/)*\(\?<\1>/,
}
/** What of a script those browsers do not know: where writing it for them changes it, the first place that changes. */
async function unknown(code: string): Promise<string | undefined> {
  // In a string too, where it is refused only as it is come to
  for (const [what, how] of Object.entries(IN_PATTERNS)) {
    const found = how.exec(code)
    if (found) return `${what}: ${code.slice(Math.max(0, found.index - 60), found.index + 40)}`
  }
  const written = async (target: string | string[]) => (await transform(code, { target, minifySyntax: true, logLevel: 'silent' })).code.split('\n')
  const [now, then] = await Promise.all([written('esnext'), written(OLD)])
  return now
    .find((line, i) => line !== then[i])
    ?.trim()
    .slice(0, 160)
}

test('the built site, its workers and the script in every page have nothing that Safari 16.0 refuses to read', async () => {
  const names = built.map((file) => path.relative(root, file).replaceAll('\\', '/'))
  // The site's own script, what stands beside it, and the two for pages: none is passed over
  for (const name of ['web/dist/sw.js', 'web/dist/sound-worklet.js', 'web/dist/picture-clock.js']) expect(names).toContain(name)
  expect(names.some((name) => /^web\/dist\/assets\/index-.*\.js$/.test(name))).toBe(true)
  const refused = await Promise.all(built.map(async (file, i) => [names[i], await unknown(readFileSync(file, 'utf8'))] as const))
  expect(refused.filter(([, what]) => what)).toEqual([])
})

test('what such a browser refuses is seen, whichever way it is written', async () => {
  for (const code of [
    'a.split(/(?<=b)c/)',
    'new RegExp("(?<!b)c")',
    'class A { static { a() } }',
    '/[a--b]/v.test(a)',
    '/(?i:a)b/',
    '/(?-i:a)b/',
    '/(?<a>x\\/)|(?<a>y)/',
  ])
    expect(await unknown(code), code).toBeTruthy()
  for (const code of ['a.match(/(?<name>b)c/)', 'class A { static a = 1; #b = 2 }', 'a ??= b?.c', '/(?<a>x)(?:b)/.test(c), /(?<a>y)/.test(c)'])
    expect(await unknown(code), code).toBeUndefined()
})
