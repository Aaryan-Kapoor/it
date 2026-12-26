// A database that the build before calls wrote, taken on by this build, with the real backend
// program. That build let a workspace's agent ask a question with answers to choose from, and
// kept an open one with the workspace and a chosen answer among its messages. Its schema is
// kept here as it was (`fixtures/before-calls/convex/schema.ts`), beside one function that
// writes what it kept (`seed.ts`). The test loads that schema into a backend of its own, writes
// through it, and then starts the service on the same folder as an update does: this build's
// functions have to go onto that data, and what is left of the questions has to be settled.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { FUNCTIONS_HASH } from './src/functions.generated'
import { asAdmin, type Running, startBackend } from './src/serve/backend'
import { makeConfig, RELEASE, readConfig, type ServiceConfig } from './src/serve/config'
import { bases } from './test-ports'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '../..')
/** The backend program on this machine: the one IT_BACKEND_BIN names, or the one the `convex` package keeps. */
const program = [process.env.IT_BACKEND_BIN, path.join(os.homedir(), '.cache/convex/binaries', RELEASE, 'convex-local-backend')].find(
  (file): file is string => Boolean(file) && existsSync(file!),
)
const ports = bases(29_000, 4)

/**
 * The functions under a folder's `convex/`, bundled as `scripts/functions.mjs` bundles It's own:
 * what the backend program takes when functions are loaded into it, as text, with no key in it.
 */
function bundled(from: string, work: string): string {
  cpSync(path.join(from, 'convex'), path.join(work, 'convex'), { recursive: true })
  symlinkSync(path.join(root, 'node_modules'), path.join(work, 'node_modules'), 'dir')
  writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: 'before-calls', private: true, dependencies: { convex: '*' } }))
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('CONVEX_')))
  execFileSync(
    'node',
    [
      path.join(root, 'node_modules/convex/bin/main.js'),
      'deploy',
      '--write-push-request',
      path.join(work, 'functions'),
      '--push-all-modules',
      '--typecheck',
      'disable',
      '--codegen',
      'disable',
      '--url',
      'http://127.0.0.1:9',
      '--admin-key',
      'none',
    ],
    { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const request = JSON.parse(readFileSync(path.join(work, 'functions.json'), 'utf8')) as Record<string, unknown>
  delete request.adminKey
  return JSON.stringify(request)
}

/** Loads functions into a backend with the three requests it takes them in, as the service loads its own. Says how the schema's check ended. */
async function load(backend: Running, config: ServiceConfig, functions: string): Promise<string> {
  const ask = async (route: string, body: unknown) => {
    const answer = await fetch(`${backend.api}/api/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const text = await answer.text()
    if (!answer.ok) throw new Error(`the backend refused ${route}: ${answer.status} ${text.slice(0, 300)}`)
    return (text ? JSON.parse(text) : {}) as Record<string, any>
  }
  const started = await ask('deploy2/start_push', { ...JSON.parse(functions), adminKey: config.adminKey })
  for (;;) {
    const schema = await ask('deploy2/wait_for_schema', { adminKey: config.adminKey, schemaChange: started.schemaChange, timeoutMs: 10_000, dryRun: false })
    if (schema.type === 'inProgress') continue
    if (schema.type !== 'complete') return String(schema.type)
    break
  }
  await ask('deploy2/finish_push', { adminKey: config.adminKey, startPush: started, dryRun: false, message: null })
  return 'complete'
}

/** Every record of a table, oldest first, as the backend program gives them to whoever holds its key. */
async function rows(backend: Running, table: string): Promise<Record<string, any>[]> {
  const answer = await fetch(`${backend.api}/api/list_snapshot?tableName=${table}&format=json`, { headers: { authorization: `Convex ${backend.adminKey}` } })
  if (!answer.ok) throw new Error(`the backend would not list ${table}: ${answer.status} ${(await answer.text()).slice(0, 300)}`)
  const said = (await answer.json()) as { values: Record<string, any>[] }
  return said.values.sort((x, y) => x._creationTime - y._creationTime)
}

if (!program) console.log('  skip  the database of the build before calls: the backend program is not on this machine, and IT_BACKEND_BIN names none')
else if (process.platform === 'win32')
  console.log('  skip  the database of the build before calls: its functions are bundled by a program these tests do not run on Windows')
describe.skipIf(!program || process.platform === 'win32')('a database the build before calls wrote questions into', () => {
  const KEPT = ['IT_HOME', 'IT_PORT', 'IT_BACKEND_BIN', 'IT_URL', 'IT_SITE_URL', 'XDG_CONFIG_HOME'] as const
  let before: Record<string, string | undefined>
  let folder: string
  let work: string
  let running: Running[]
  let said: string[]
  const start = async (config: ServiceConfig) => {
    const backend = await startBackend(config, (line) => void (line.startsWith('timing: ') || said.push(line)))
    running.push(backend)
    return backend
  }
  beforeEach(async () => {
    before = Object.fromEntries(KEPT.map((name) => [name, process.env[name]]))
    folder = mkdtempSync(path.join(os.tmpdir(), 'it-before-calls-'))
    work = mkdtempSync(path.join(os.tmpdir(), 'it-before-calls-functions-'))
    process.env.IT_HOME = folder
    process.env.XDG_CONFIG_HOME = path.join(folder, 'config')
    process.env.IT_PORT = String(await ports.next())
    process.env.IT_BACKEND_BIN = program
    delete process.env.IT_URL
    delete process.env.IT_SITE_URL
    running = []
    said = []
  })
  afterEach(async () => {
    for (const backend of running) await backend.stop()
    for (const name of KEPT)
      if (before[name] === undefined) delete process.env[name]
      else process.env[name] = before[name]
    rmSync(folder, { recursive: true, force: true })
    rmSync(work, { recursive: true, force: true })
    await ports.release()
  }, 120_000)

  test('takes this build’s functions as an update does, keeps a copy first, closes the question that was open and keeps the answer that was chosen as what was asked and what was answered', async () => {
    const config = makeConfig()
    const first = await start(config)
    // The schema of the build before calls goes into the backend, and what that build kept is written through it
    const earlier = bundled(path.join(here, 'fixtures/before-calls'), work)
    expect(await load(first, config, earlier)).toBe('complete')
    const made = (await asAdmin(first, 'seed:questions', {})) as { open: string; asked: string; answered: string; said: string }
    const then = { now: await rows(first, 'workspaceNow'), messages: await rows(first, 'workspaceMessages') }
    expect(then.now).toMatchObject([{ _id: made.open, ask: { id: 'qopenopenopenopen', question: 'May I move 312 files to the Trash?' } }])
    expect(then.messages.find((m) => m._id === made.answered)!.answers).toEqual({
      ask: 'qearlierearlier0',
      question: 'Where do the invoices go?',
      value: 'documents',
    })
    await first.stop()
    // Beside the database that build noted its own functions, which are not this build's
    const note = path.join(folder, 'backend', 'data.json')
    const noted = JSON.parse(readFileSync(note, 'utf8')) as { functions: string }
    expect(noted.functions).toBe(FUNCTIONS_HASH)
    writeFileSync(note, JSON.stringify({ ...noted, functions: createHash('sha256').update(earlier).digest('hex') }))

    // The update: the service starts on that folder, and loads this build's functions onto what is there
    said = []
    const next = await start(readConfig()!)
    expect(said.filter((line) => /refused|not loaded|functions_kept/.test(line))).toEqual([])
    expect(said).toContainEqual(`backend: functions loaded (${FUNCTIONS_HASH.slice(0, 12)})`)
    // A copy of the database as it was is kept first, and the database itself is where it was
    expect(said).toContainEqual('backend: a copy of the database was kept before it is changed (database_copied)')
    expect(readdirSync(path.join(folder, 'backend')).filter((name) => name.startsWith('before-functions-'))).toHaveLength(1)
    expect(await fetch(`${next.site}/health`).then((r) => r.json())).toMatchObject({ ok: true, it: true })
    // Loaded, with everything that build wrote still there. Its open question may be settled already,
    // by the job the backend runs by itself as soon as the functions are in
    expect((await rows(next, 'workspaceMessages')).map((m) => m._id)).toEqual([made.asked, made.answered, made.said])

    // Settled by that job, which nobody asks for here: it comes as the functions are loaded, and not a minute later
    for (let n = 0; n < 100 && (await rows(next, 'workspaceNow'))[0]?.ask; n++) await new Promise((r) => setTimeout(r, 200))
    const [now] = await rows(next, 'workspaceNow')
    expect(now).not.toHaveProperty('ask')
    // What its agent last said, and how many messages it has, are as they were
    expect(now).toMatchObject({ _id: made.open, said: { text: 'I found 312 old files.' }, messages: 3 })
    const messages = await rows(next, 'workspaceMessages')
    expect(messages.map((m) => [m._id, m.who, m.text, m.answers ?? null])).toEqual([
      [made.asked, 'person', 'Tidy my downloads', null],
      [made.answered, 'person', 'In the Documents folder', { call: 'qearlierearlier0', sentence: 'Where do the invoices go?' }],
      [made.said, 'agent', 'I found 312 old files.', null],
    ])
    // Asked again, it finds nothing left and changes nothing
    await asAdmin(next, 'workspaces:settleOld', {})
    expect(JSON.stringify(await rows(next, 'workspaceMessages'))).toBe(JSON.stringify(messages))
  }, 300_000)
})
