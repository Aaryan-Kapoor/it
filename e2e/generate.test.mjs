// That `npm run generate` leaves the site and the backend functions as they are only where they
// would come out the same (scripts/kept.mjs).
import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { kept, MADE_FROM } from '../scripts/kept.mjs'

const repository = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('what the site and the functions are made from', () => {
  /** Those of these files that lie in no folder that counts, nor at the root. */
  const missed = (files) =>
    files
      .map((file) => path.relative(repository, path.resolve(repository, file)).split(path.sep).join('/'))
      .filter((file) => !file.includes('node_modules/') && file.includes('/') && !MADE_FROM.some((folder) => file.startsWith(`${folder}/`)))

  test('every file that the check of the site’s types reads counts', () => {
    const tsc = path.join(repository, 'node_modules/typescript/bin/tsc')
    const read = execFileSync(process.execPath, [tsc, '-p', 'web', '--noEmit', '--listFilesOnly'], { cwd: repository, encoding: 'utf8' }).trim().split(/\r?\n/)
    expect(read.length).toBeGreaterThan(100)
    expect(missed(read)).toEqual([])
  })

  test('every file that the site is given beside its own counts', () => {
    const beside = [...readFileSync(path.join(repository, 'web/vite.config.ts'), 'utf8').matchAll(/'\.\.\/([^']+)'/g)].map((found) => found[1])
    expect(beside).toContain('LICENSE.md')
    expect(beside.filter((file) => !existsSync(path.join(repository, file)))).toEqual([])
    expect(missed(beside)).toEqual([])
  })

  test('every file that the site’s own files import from outside them counts, as text or as anything else', () => {
    const own = readdirSync(path.join(repository, 'web/src'), { recursive: true })
      .filter((file) => /\.(tsx?|css)$/.test(file))
      .map((file) => path.join(repository, 'web/src', file))
    const taken = own.flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(/(?:from|import|url)\s*\(?\s*['"](\.\.?\/[^'"?]+)/g)].map((found) => path.resolve(path.dirname(file), found[1])),
    )
    expect(taken.length).toBeGreaterThan(100)
    expect(missed(taken)).toEqual([])
  })

  test('every file that the backend functions take in counts', async () => {
    const entryPoints = readdirSync(path.join(repository, 'convex'), { recursive: true })
      .filter((file) => /^[^.]+\.ts$/.test(path.basename(file)))
      .map((file) => path.join(repository, 'convex', file))
    const { metafile } = await build({
      absWorkingDir: repository,
      entryPoints,
      bundle: true,
      write: false,
      metafile: true,
      platform: 'node',
      format: 'esm',
      outdir: 'out',
      logLevel: 'silent',
    })
    expect(Object.keys(metafile.inputs).length).toBeGreaterThan(40)
    expect(missed(Object.keys(metafile.inputs))).toEqual([])
  })
})

describe('whether they are left as they are', () => {
  let root
  const at = (file) => path.join(root, file)
  const write = (file, text) => {
    mkdirSync(path.dirname(at(file)), { recursive: true })
    writeFileSync(at(file), text)
  }
  const make = async () => {
    write('web/dist/index.html', 'the site')
    write('packages/cli/src/functions.generated.ts', 'the functions')
  }
  const leaves = async (making = make, fresh = false) => {
    // Linux tells the time of a change in steps of up to ten milliseconds. What is changed in the
    // step a run begins in is taken for changed during it, and is not to be remembered
    await new Promise((resolve) => setTimeout(resolve, 30))
    return kept(root, fresh, making)
  }

  beforeEach(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'it-kept-'))
    write('web/src/app.tsx', 'the app')
    write('convex/pages.ts', 'the pages')
    write('package.json', '{}')
    write('node_modules/.package-lock.json', '{}')
    mkdirSync(at('web/src/empty'))
    expect(await leaves()).toBe(false)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  test('they are where nothing changed, also after a file was changed and put back', async () => {
    expect(await leaves()).toBe(true)
    write('web/src/app.tsx', 'another')
    write('web/src/app.tsx', 'the app')
    expect(await leaves()).toBe(true)
  })

  test.each([
    [
      'a file that says something else and gives an old date',
      () => {
        write('web/src/app.tsx', 'the ape')
        utimesSync(at('web/src/app.tsx'), new Date(0), new Date(0))
      },
    ],
    ['a new file in a folder that was empty', () => write('web/src/empty/new.ts', '')],
    ['a new folder with a file in it', () => write('convex/new/more.ts', '')],
    ['a file in a folder named as what is built is', () => write('web/src/dist/new.ts', '')],
    ['a file in a folder of what is generated', () => write('convex/_generated/api.js', '')],
    ['a file that is gone', () => rmSync(at('convex/pages.ts'))],
    ['a file with another name', () => renameSync(at('convex/pages.ts'), at('convex/page.ts'))],
    ['a settings file at the root', () => write('postcss.config.cjs', '')],
    ['a file of settings that git ignores', () => write('web/.env.local', 'VITE_X=1')],
    ['other packages installed', () => write('node_modules/.package-lock.json', '{"x":1}')],
    ['a setting in the environment', () => vi.stubEnv('VITE_X', '1')],
    ['a file that was made and then edited', () => write('web/dist/index.html', 'by hand')],
    ['a file that was made and then deleted', () => rmSync(at('packages/cli/src/functions.generated.ts'))],
    ['a file beside those that were made', () => write('web/dist/more.txt', '')],
    ['a record that was cut short', () => writeFileSync(at('node_modules/.cache/generate/record.json'), '{"from":')],
  ])('they are not after %s, and then are again', async (_what, change) => {
    change()
    const again = async () => {
      rmSync(at('web/dist'), { recursive: true })
      await make()
    }
    expect(await leaves(again)).toBe(false)
    expect(await leaves()).toBe(true)
  })

  test('they are always made where everything is asked for', async () => {
    expect(await leaves(make, true)).toBe(false)
  })

  test('a run that failed is not gone by, though all is as it was before it', async () => {
    write('web/src/app.tsx', 'broken')
    await expect(leaves(() => Promise.reject(new Error('no')))).rejects.toThrow('no')
    write('web/src/app.tsx', 'the app')
    expect(await leaves()).toBe(false)
  })

  test.each([
    ['changed', () => write('web/src/app.tsx', 'two')],
    [
      'changed and was put back, with its date',
      () => {
        write('web/src/app.tsx', 'two')
        write('web/src/app.tsx', 'one')
        utimesSync(at('web/src/app.tsx'), new Date(0), new Date(0))
      },
    ],
    [
      'came and went',
      () => {
        write('convex/more.ts', '')
        rmSync(at('convex/more.ts'))
      },
    ],
  ])('a run in which a source %s is not gone by', async (_what, change) => {
    write('web/src/app.tsx', 'one')
    await leaves(async () => {
      change()
      await make()
    })
    expect(await leaves()).toBe(false)
    expect(await leaves()).toBe(true)
  })

  test('a run that began while another was at work, or soon after one was stopped, is not gone by', async () => {
    write('web/src/app.tsx', 'one')
    await leaves(async () => {
      write('web/src/app.tsx', 'two')
      expect(await leaves()).toBe(false)
      // The first to begin ends last, and what it made from the older source is what is there
      await make()
    })
    expect(await leaves()).toBe(false)
    expect(await leaves()).toBe(true)

    write('node_modules/.cache/generate/run-stopped', '')
    write('web/src/app.tsx', 'three')
    expect(await leaves()).toBe(false)
    expect(await leaves()).toBe(false)
    utimesSync(at('node_modules/.cache/generate/run-stopped'), new Date(0), new Date(0))
    expect(await leaves()).toBe(false)
    expect(await leaves()).toBe(true)
  })

  test('nothing is left as it is where It’s own packages are those of another checkout', async () => {
    write('packages/protocol/index.ts', '')
    mkdirSync(at('node_modules/@it'))
    symlinkSync(at('packages/protocol'), at('node_modules/@it/protocol'), 'junction')
    expect(await leaves()).toBe(false)
    expect(await leaves()).toBe(true)
    const other = mkdtempSync(path.join(os.tmpdir(), 'it-kept-other-'))
    rmSync(at('node_modules/@it/protocol'), { recursive: true })
    symlinkSync(other, at('node_modules/@it/protocol'), 'junction')
    expect(await leaves()).toBe(false)
    expect(await leaves()).toBe(false)
    rmSync(other, { recursive: true })
  })

  test('what a run says may be put into a file at the root', async () => {
    write('web/src/app.tsx', 'one')
    await leaves(async () => {
      write('generate.log', 'at work')
      await make()
    })
    expect(await leaves()).toBe(true)
  })
})

// The command itself, in a small checkout whose parts are made by scripts of a line or two
describe('npm run generate', () => {
  let root
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  /** What makes a part out of its source, or fails where that says it is wrong; and notes, beside the checkout, that it was at work. */
  const part = (from, to) => `
    const fs = await import('node:fs')
    fs.appendFileSync(${JSON.stringify(`${root}.work`)}, ${JSON.stringify(`${to} `)})
    const source = fs.readFileSync(${JSON.stringify(path.join(root, from))}, 'utf8')
    if (source === 'wrong') process.exit(3)
    fs.mkdirSync(${JSON.stringify(path.dirname(path.join(root, to)))}, { recursive: true })
    fs.writeFileSync(${JSON.stringify(path.join(root, to))}, source)
  `
  const run = (args = [], env = {}) => {
    writeFileSync(`${root}.work`, '')
    const ran = spawnSync(process.execPath, [path.join(root, 'scripts/generate.mjs'), ...args], {
      cwd: root,
      env: { ...process.env, CI: '', ...env },
      encoding: 'utf8',
    })
    const work = readFileSync(`${root}.work`, 'utf8').trim().split(' ').sort().join(' ')
    return { status: ran.status, work, said: ran.stdout + ran.stderr }
  }
  const everything = 'packages/cli/dist/it.mjs packages/cli/src/functions.generated.ts web/dist/index.html'

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'it-generate-'))
    write('package.json', '{"private":true,"workspaces":["web"]}')
    write('web/package.json', '{"name":"web","scripts":{"build":"node build.mjs"}}')
    write('web/build.mjs', part('web/app.txt', 'web/dist/index.html'))
    write('web/app.txt', 'the site')
    write('convex/pages.txt', 'the pages')
    write('scripts/functions.mjs', part('convex/pages.txt', 'packages/cli/src/functions.generated.ts'))
    write('packages/runtime/build.mjs', '')
    write('packages/cli/command.txt', 'the command')
    write(
      'packages/cli/build.mjs',
      `if (!import.meta.url.endsWith('?functions=written')) throw new Error('the functions are made twice')\n${part('packages/cli/command.txt', 'packages/cli/dist/it.mjs')}`,
    )
    for (const file of ['generate.mjs', 'kept.mjs']) copyFileSync(path.join(repository, 'scripts', file), path.join(root, 'scripts', file))
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(`${root}.work`, { force: true })
  })

  test('makes everything the first time, then only the command, and everything again with --fresh and on CI', () => {
    expect(run()).toMatchObject({ status: 0, work: everything })
    const again = run()
    expect(again).toMatchObject({ status: 0, work: 'packages/cli/dist/it.mjs' })
    expect(again.said).toContain('nothing they are made from has changed')
    expect(run(['--fresh'])).toMatchObject({ status: 0, work: everything })
    expect(run([], { CI: 'true' })).toMatchObject({ status: 0, work: everything })
  })

  test('fails where the site or the functions fail, says which, does not go on to the command, and fails again', () => {
    expect(run().status).toBe(0)
    write('web/app.txt', 'wrong')
    for (let n = 0; n < 2; n++) {
      const ran = run()
      expect(ran.status).toBe(1)
      expect(ran.said).toContain('`npm run -s build -w web` failed')
      expect(ran.work).not.toContain('it.mjs')
    }
    write('web/app.txt', 'the site')
    write('convex/pages.txt', 'wrong')
    expect(run()).toMatchObject({ status: 1, said: expect.stringContaining('`node scripts/functions.mjs` failed') })
  })
})
