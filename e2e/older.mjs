// The database of an earlier release, opened by the It that was just built: what a person's
// upgrade comes to, seen before a change is merged. No database is kept for it. The release's
// own program sets itself up in a folder of its own, and is used as a person uses it: a page in
// two versions, its state, a notification, a paired browser, and a click that waits. It is then
// stopped, and the program under test is started on that folder.
//
//   node e2e/older.mjs [folder]     with the command IT_BIN or IT_CLI names, or the bundle that is built
//
// It has to load its own functions into that database, which the backend refuses where one
// stored row does not fit the new schema, and everything made before has to be there and work.
// The release is one from before much of what is stored today was. What later ones could have
// stored is held to the schema by scripts/schema.mjs, which needs no program.
//
// The program is looked for in the folder that is named, and fetched into it only where it is
// not there whole, so that a workflow that keeps the folder does not fetch it for every run.
// It is made for Linux on x64: whether a row fits does not depend on the system.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { version } from '../scripts/version.mjs'
import { COMMAND, itEnv, reachesAnApp, sleep, stopped } from './lib.mjs'
import { redact } from './logs.mjs'

const TAG = 'v0.1.36'
/** What the release's own SHA256SUMS says of it-linux-x64. */
const SHA256 = '821365a62e58be6c8aeb5fdb481e14b72547152d60ef21cae3637eec238c1a84'
/** Away from the ports of a stack that may be running beside it. */
const PORT = Number(process.env.IT_PORT ?? 4700) + 100

const folder = mkdtempSync(path.join(os.tmpdir(), 'it-older-'))
process.env.IT_E2E_APPS = path.join(folder, 'apps')
const reaches = reachesAnApp(itEnv(folder))
if (reaches) throw new Error(reaches)

/** The release's program, whole by its checksum before it is started: from the folder it is kept in, or fetched into it. */
async function program(kept) {
  const file = path.join(kept, `it-${TAG}`)
  const whole = (bytes) => createHash('sha256').update(bytes).digest('hex') === SHA256
  try {
    if (whole(readFileSync(file))) {
      chmodSync(file, 0o755)
      return file
    }
  } catch {}
  for (let n = 1; ; n++)
    try {
      const answer = await fetch(`https://github.com/Aaryan-Kapoor/it/releases/download/${TAG}/it-linux-x64`, { signal: AbortSignal.timeout(60_000) })
      if (!answer.ok) throw new Error(`GitHub answered ${answer.status}`)
      const bytes = Buffer.from(await answer.arrayBuffer())
      if (!whole(bytes)) throw new Error('what came does not match its checksum')
      mkdirSync(kept, { recursive: true })
      writeFileSync(file, bytes, { mode: 0o755 })
      return file
    } catch (err) {
      // GitHub does not answer now and then
      if (n === 3) throw new Error(`The program of ${TAG} could not be fetched, so nothing of It was tried: ${err.message}`)
      await sleep(10_000)
    }
}

/** Runs an It's command and gives what it printed, as JSON where it is that. */
const run = async (command, env, ...args) => {
  const { stdout } = await promisify(execFile)(command[0], [...command.slice(1), ...args], { env, timeout: 120_000 }).catch((err) => {
    throw new Error(`\`it ${args[0]}\` failed: ${err.stderr || err.message}`)
  })
  try {
    return JSON.parse(stdout)
  } catch {
    return stdout
  }
}

/** Starts an It on a folder and waits until its status is as asked. */
async function serve(command, env, log, ready) {
  const out = openSync(log, 'a')
  const child = spawn(command[0], [...command.slice(1), 'serve'], { env, stdio: ['ignore', out, out] })
  closeSync(out)
  let status
  for (const end = Date.now() + 120_000; Date.now() < end && child.exitCode === null; await sleep(250)) {
    status = await run(command, env, 'status', '--json').catch(() => undefined)
    if (status?.running && ready(status)) return { child, status }
    // The functions were refused, and it goes on with the older ones: waiting changes nothing
    if (status?.database?.behind) break
  }
  await stopped(child, 60_000)
  throw new Error(`It did not come up as it should (its database: ${JSON.stringify(status?.database)})`)
}
/** Asks an It to stop, and holds it to having done so by itself. */
async function stop(child) {
  await stopped(child, 60_000)
  assert.equal(child.exitCode, 0, 'It did not stop when it was asked to')
}

const page = (
  words,
) => `<!doctype html><title>Before</title><h1>${words}</h1><p id="kept"></p><button onclick="It.action('pick', { from: 'the page' })">Pick</button>
  <script>It.onState((s) => { document.querySelector('#kept').textContent = s.kept ?? '' })</script>`

const browser = await chromium.launch()
let child
try {
  const home = path.join(folder, 'home')
  const log = path.join(folder, 'it.log')
  const old = [await program(process.argv[2] ?? folder)]
  const env = { ...itEnv(home), IT_PORT: String(PORT), DO_NOT_TRACK: '1' }
  try {
    mkdirSync(home, { mode: 0o700 })
    await run(old, env, 'setup', '--none', '--no-service', '--json')
    let status
    ;({ child, status } = await serve(old, env, log, () => true))
    assert.equal(status.version, TAG.slice(1))

    await run(old, env, 'create', 'Before', '--id', 'before', '--html', page('The first version'))
    await run(old, env, 'update', 'before', '--html', page('The second version'))
    await run(old, env, 'set', 'before', 'kept', 'Kept from before')
    const tab = await browser.newPage()
    await tab.goto((await run(old, env, 'site', '--no-open', '--json')).url)
    await tab.locator('header.bar').waitFor()
    // Taken only where a display is there for it
    await run(old, env, 'notify', 'Said before the upgrade', '--id', 'before')
    /** The page as the paired browser is shown it, with a click on it that is then one of those that wait. */
    const shown = async (command, words, waiting) => {
      await tab.goto(`${status.site}/p/before`)
      const inside = tab.frameLocator('iframe').first()
      await inside.getByText(words).waitFor()
      await inside.getByText('Kept from before').waitFor()
      await inside.getByRole('button', { name: 'Pick' }).click()
      let actions
      for (const end = Date.now() + 20_000; Date.now() < end; await sleep(250)) {
        actions = await run(command, env, 'actions', '--id', 'before')
        if (actions.length >= waiting) break
      }
      assert.equal(actions.length, waiting, 'the clicks that wait are not those that were made')
    }
    await shown(old, 'The second version', 1)
    await stop(child)

    ;({ child, status } = await serve(COMMAND, env, log, (s) => s.database?.functionsOf === version() && !s.database.behind))
    await shown(COMMAND, 'The second version', 2)
    await run(COMMAND, env, 'rollback', 'before', '1')
    await shown(COMMAND, 'The first version', 3)
    await run(COMMAND, env, 'create', 'After', '--id', 'after', '--html', page('Made after'))
    await stop(child)
    console.log(`  ok   the database of ${TAG}: the functions of ${version()} are in it, and its page, state, clicks and pairing are as they were`)
  } catch (err) {
    await stopped(child, 60_000)
    try {
      console.log(redact(readFileSync(log, 'utf8').split('\n').slice(-40).join('\n')))
    } catch {}
    throw err
  }
} catch (err) {
  console.log(`  FAIL the database of ${TAG}: ${redact(err?.message ?? String(err))}`)
  process.exitCode = 1
} finally {
  await browser.close()
  rmSync(folder, { recursive: true, force: true })
}
