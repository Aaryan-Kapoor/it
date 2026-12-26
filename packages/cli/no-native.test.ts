// That the program looks for no native code to load (src/no-native.ts). `ws` looks for it in the
// folder the program was built in, which Bun writes into a standalone program and esbuild does
// not. So the program is bundled here with such a folder written into it, a file is put there in
// the place `ws` looks for one, and every file the program goes to load as native code is noted.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { VERSION } from './src/lib'

const scratch = mkdtempSync(path.join(os.tmpdir(), 'it-no-native-'))
const builtIn = path.join(scratch, 'built-in')
const program = path.join(scratch, 'it.mjs')
const noting = path.join(scratch, 'noting.mjs')
const notes = path.join(scratch, 'notes')
const planted = path.join(builtIn, 'prebuilds', `${process.platform}-${process.arch}`, 'node.napi.node')

beforeAll(async () => {
  mkdirSync(path.dirname(planted), { recursive: true })
  writeFileSync(planted, '')
  writeFileSync(
    noting,
    `import { appendFileSync } from 'node:fs'
process.dlopen = (_, file) => {
  appendFileSync(${JSON.stringify(notes)}, file + '\\n')
  throw new Error('noted, and not loaded')
}
`,
  )
  await build({
    entryPoints: [path.join(__dirname, 'src/main.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile: program,
    external: ['bun:ffi'],
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    define: { __dirname: JSON.stringify(builtIn) },
    loader: { '.md': 'text', '.txt': 'text' },
    logLevel: 'silent',
  })
}, 60_000)
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

/** Asks the program for its help, which says its version, and gives the files it went to load as native code. */
function loadedBy(settings: Record<string, string>): string[] {
  rmSync(notes, { force: true })
  const env: NodeJS.ProcessEnv = { ...process.env, IT_HOME: path.join(scratch, 'home'), DO_NOT_TRACK: '1' }
  delete env.WS_NO_BUFFER_UTIL
  delete env.WS_NO_UTF_8_VALIDATE
  const ran = spawnSync(process.execPath, ['--import', pathToFileURL(noting).href, program, 'help'], { env: { ...env, ...settings }, encoding: 'utf8' })
  expect(ran.status, ran.stderr).toBe(0)
  expect(ran.stdout).toContain(`it ${VERSION}:`)
  return existsSync(notes) ? readFileSync(notes, 'utf8').trim().split('\n') : []
}

test('the program loads no native code from the folder it was built in', () => {
  expect(loadedBy({})).toEqual([])
})

test('a setting of `ws` that is there already is left as it is, and with the lookup turned back on the file is found', () => {
  // Node loads a file by its real path, which on a Mac is not the one the system gives for its
  // temporary folder, and on Windows by the long form of it, which begins with `\\?\`
  expect(loadedBy({ WS_NO_BUFFER_UTIL: '' })).toEqual([path.toNamespacedPath(realpathSync(planted))])
})
