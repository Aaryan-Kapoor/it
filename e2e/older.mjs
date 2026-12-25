// The database of an earlier release, opened by the It that was just built: what a person's
// upgrade comes to, seen before a change is merged. No database is kept for it. Each release's
// own program is fetched from GitHub, sets itself up in a folder of its own, and is used as a
// person uses it: a page in two versions, its state, a notification, a paired browser, and a
// click that waits. It is then stopped, and the program under test is started on that folder.
//
//   node e2e/older.mjs     with the command IT_BIN or IT_CLI names, or the bundle that is built
//
// It has to load its own functions into that database, which the backend refuses where one
// stored row does not fit the new schema, and everything made before has to be there and work.
// The releases are one from before much of what is stored today was, and the one marked Latest,
// which is what a person upgrades from. It is made for Linux: whether a row fits does not
// depend on the system.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { version } from '../scripts/version.mjs'
import { COMMAND, itEnv, reachesAnApp, sleep, stopped } from './lib.mjs'
import { redact } from './logs.mjs'

const RELEASES = 'https://github.com/Aaryan-Kapoor/it/releases'
const OLDER = 'v0.1.36'
/** The first port of the two Its this starts, away from those of a stack that may be running beside it. Each has two, and two more forty above them. */
const PORT = Number(process.env.IT_PORT ?? 4700) + 100

const folder = mkdtempSync(path.join(os.tmpdir(), 'it-older-'))
process.env.IT_E2E_APPS = path.join(folder, 'apps')
const reaches = reachesAnApp(itEnv(folder))
if (reaches) throw new Error(reaches)

/** Asks GitHub for something, three times at most: it does not answer now and then, before anything of It has run. */
async function fromGitHub(asking) {
  for (let n = 1; ; n++)
    try {
      return await asking()
    } catch (err) {
      if (n === 3) throw err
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

async function upgraded(tag, port, browser) {
  const home = path.join(folder, tag)
  const log = path.join(folder, `${tag}.log`)
  const old = [path.join(folder, `it-${tag}`)]
  const env = { ...itEnv(home), IT_PORT: String(port), DO_NOT_TRACK: '1' }
  let child
  const context = await browser.newContext()
  try {
    await fromGitHub(async () => {
      const answer = await fetch(`${RELEASES}/download/${tag}/it-linux-${process.arch}`, { signal: AbortSignal.timeout(60_000) })
      if (!answer.ok) throw new Error(`GitHub answered ${answer.status} for the program of ${tag}`)
      writeFileSync(old[0], Buffer.from(await answer.arrayBuffer()), { mode: 0o755 })
    })
    mkdirSync(home, { mode: 0o700 })
    await run(old, env, 'setup', '--none', '--no-service', '--json')
    let status
    ;({ child, status } = await serve(old, env, log, () => true))
    assert.equal(status.version, tag.slice(1))

    await run(old, env, 'create', 'Before', '--id', 'before', '--html', page('The first version'))
    await run(old, env, 'update', 'before', '--html', page('The second version'))
    await run(old, env, 'set', 'before', 'kept', 'Kept from before')
    const tab = await context.newPage()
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
    console.log(`  ok   the database of ${tag}: the functions of ${version()} are in it, and its page, state, clicks and pairing are as they were`)
    return true
  } catch (err) {
    console.log(`  FAIL the database of ${tag}: ${redact(err?.message ?? String(err))}`)
    await stopped(child, 60_000)
    try {
      console.log(redact(readFileSync(log, 'utf8').split('\n').slice(-40).join('\n')))
    } catch {}
    return false
  } finally {
    await context.close().catch(() => {})
  }
}

const latest = await fromGitHub(async () => {
  const { ok, url } = await fetch(`${RELEASES}/latest`, { method: 'HEAD', signal: AbortSignal.timeout(20_000) })
  const tag = url.split('/').at(-1)
  if (!ok || !/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error('GitHub did not say which release is marked Latest')
  return tag
})
const browser = await chromium.launch()
try {
  const went = await Promise.all([OLDER, latest].map((tag, n) => upgraded(tag, PORT + n * 2, browser)))
  if (!went.every(Boolean)) process.exitCode = 1
} finally {
  await browser.close()
  rmSync(folder, { recursive: true, force: true })
}
