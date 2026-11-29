// Run on macOS or Linux after npm run generate, with omp and pi on PATH.
// IT_BROWSER, IT_BACKEND_BIN and IT_PORT are optional.
import { deepEqual, equal, match, ok } from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { promisify } from 'node:util'
import { CLI } from '../lib.mjs'
import { launch, pairAsOwner } from '../site.mjs'
import { shellTool, standInModel, textOf } from './pi/model.mjs'
import { startPi } from './pi/rpc.mjs'

const run = promisify(execFile)
const root = mkdtempSync(path.join(os.tmpdir(), 'it-omp-'))
const itHome = path.join(root, 'it')
const ompHome = path.join(root, 'home')
const cli = process.env.IT_CLI ?? CLI
const node = process.execPath
const piAgent = path.join(root, 'pi')
const bin = path.join(root, 'bin')
const busyFile = path.join(root, 'busy')
const withoutAddonResult = path.join(root, 'without-addon.json')
const quote = (s) => `'${s.replaceAll("'", "'\"'\"'")}'`
for (const dir of [piAgent, ompHome, bin]) mkdirSync(dir, { recursive: true })
writeFileSync(path.join(bin, 'it'), `#!/bin/sh\nexec ${quote(node)} ${quote(cli)} "$@"\n`, { mode: 0o755 })
async function freePort() {
  const server = createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return port
}
const port = process.env.IT_PORT ? Number(process.env.IT_PORT) : await freePort()
const site = `http://localhost:${port}`
const env = {
  PATH: bin + path.delimiter + process.env.PATH,
  HOME: ompHome,
  LANG: 'en_US.UTF-8',
  IT_HOME: itHome,
  IT_PORT: String(port),
  IT_HARNESSES: 'pi,omp',
  OMP_PROFILE: 'it-proof.dev',
  OMP_DAEMON_IDLE_GRACE_MS: '0',
  PI_CONFIG_DIR: path.relative(ompHome, path.join(root, 'omp-config')),
  ...(process.env.IT_BACKEND_BIN ? { IT_BACKEND_BIN: process.env.IT_BACKEND_BIN } : {}),
  IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage',
  T3CODE_HOME: path.join(root, 't3'),
  PI_CODING_AGENT_DIR: piAgent,
  PI_OFFLINE: '1',
  XDG_CONFIG_HOME: path.join(root, 'config'),
  XDG_DATA_HOME: path.join(root, 'data'),
  XDG_STATE_HOME: path.join(root, 'state'),
  XDG_CACHE_HOME: path.join(root, 'cache'),
}
const sessions = path.join(root, 'custom-sessions')
const it = async (args, overrides) => {
  const r = await run(node, [cli, ...args], { cwd: root, env: { ...env, ...overrides }, timeout: 30_000 })
  return JSON.parse(r.stdout)
}
async function until(test, why, ms = 12_000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const value = await test()
    if (value) return value
    await pause(200)
  }
  throw new Error(why)
}
const id = 'omp-roundtrip'
const contextMarker = 'IT_OMP_CONTEXT_PROBE'
const ruleMarker = 'IT_OMP_RULE_PROBE'
const messageText = ({ body }) => body.messages.map(textOf).join('\n')
const savedProfile = (session) => JSON.parse(readFileSync(path.join(itHome, 'conversations.json'), 'utf8'))[`omp:${session}`]?.profile
const countAction = (file, action) =>
  readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .filter(({ type, message }) => type === 'message' && message?.role === 'user' && textOf(message).includes(`[action ${action}]`)).length
const html = `
<button id="idle" disabled onclick="It.action('idle_probe')">Idle</button>
<button id="busy" disabled onclick="It.action('busy_probe')">Busy</button>
<button id="wake" disabled onclick="It.action('wake_probe')">Wake</button>
<p id="said" data-it-bind="result"></p>
<script>It.onState(() => document.querySelectorAll('button').forEach(button => button.disabled = false))</script>`
const call = (request, command) => {
  const tool = shellTool(request)
  ok(tool, 'OMP did not offer the bash tool')
  return { call: { name: tool.name, arguments: { [tool.param]: command } } }
}
let serve, browser, host, withoutAddon, model
let serveExit
let logs = ''
let failure
const answered = new Set()
let published = false
let publishedWithoutAddon = false
let busyStarted = false
try {
  const version = (await run('omp', ['--version'], { cwd: root, env })).stdout.trim()
  const help = (await run('omp', ['--help'], { cwd: root, env })).stdout
  const offline = /\s--offline(?:\s|=)/.test(help) ? ['--offline'] : []
  console.log(`Testing ${version}`)
  const location = (await run('omp', ['config', 'path'], { cwd: root, env })).stdout.trim()
  const relative = path.relative(realpathSync(root), realpathSync(location))
  ok(relative && !path.isAbsolute(relative) && !relative.startsWith('..'), 'OMP must use the temporary profile')
  const setup = await it(['setup', '--only', 'pi', '--no-service'])
  equal(setup.harnesses?.find((h) => h.id === 'pi')?.addon, 'connected', 'Isolated Pi package did not connect')
  const piSettings = path.join(piAgent, 'settings.json')
  const beforeShared = readFileSync(piSettings, 'utf8')
  const shared = await it(['setup', '--only', 'omp', '--no-service'], { OMP_PROFILE: 'default' })
  match(shared.harnesses?.find((h) => h.id === 'omp')?.detail, /same agent directory as Pi/)
  ok(!existsSync(path.join(piAgent, 'extensions/it-omp.js')))
  equal(readFileSync(piSettings, 'utf8'), beforeShared, 'The OMP overlap check must not migrate Pi settings')
  ok(!existsSync(path.join(piAgent, 'settings.json.bak')))
  ok(!existsSync(path.join(piAgent, 'config.yml')))
  console.log('PASS setup refuses to install the OMP bridge in Pi’s agent directory')
  const ompSetup = await it(['setup', '--only', 'omp', '--no-service'])
  equal(ompSetup.harnesses?.find((h) => h.id === 'omp')?.addon, 'connected', JSON.stringify(ompSetup.harnesses))
  equal(ompSetup.harnesses?.find((h) => h.id === 'pi')?.addon, 'connected')
  ok(existsSync(path.join(location, 'extensions/it-omp.js')))
  ok(existsSync(path.join(location, 'skills/it/SKILL.md')))
  console.log('PASS native OMP installation in a named profile, alongside Pi')
  await run('omp', ['config', 'set', 'disabledExtensions', '["extension-module:it-omp"]'], { cwd: root, env })
  const disabled = await it(['status'])
  const disabledOmp = disabled.harnesses?.find((h) => h.id === 'omp')
  equal(disabledOmp?.addon, 'disabled')
  match(disabledOmp?.detail, /\/extensions/)
  await run('omp', ['config', 'reset', 'disabledExtensions'], { cwd: root, env })
  console.log('PASS setup reports the extension as disabled after OMP turns it off')
  mkdirSync(path.join(root, '.omp'))
  writeFileSync(path.join(root, '.omp', 'AGENTS.md'), `${contextMarker}\n`)
  writeFileSync(path.join(root, '.omp', 'RULES.md'), `${ruleMarker}\n`)
  serve = spawn(node, [cli, 'serve'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
  serveExit = new Promise((resolve) => serve.once('exit', resolve))
  for (const output of [serve.stdout, serve.stderr])
    output.on('data', (chunk) => {
      logs = (logs + chunk).slice(-1800)
    })
  await until(async () => (await fetch(site).catch(() => null))?.ok, 'It site did not start', 25_000)
  model = await standInModel({
    port: await freePort(),
    script(request) {
      const users = request.messages.filter((message) => message.role === 'user').map(textOf)
      if (!published && users.some((user) => user.includes('Publish the proof page'))) {
        published = true
        return call(request, `it create "OMP round trip" --id ${id} --open --html ${quote(html)}`)
      }
      if (!publishedWithoutAddon && users.some((user) => user.includes('Publish a page without the add-on'))) {
        publishedWithoutAddon = true
        return call(request, `it create 'OMP without add-on' --id omp-without-addon --html ${quote(html)} > ${quote(withoutAddonResult)}`)
      }
      for (const phase of ['idle_probe', 'busy_probe', 'wake_probe']) {
        const user = users.find((message) => message.includes('[It]') && message.includes(phase) && /\[action [^\]\s]+\]/.test(message))
        if (user && !answered.has(phase)) {
          answered.add(phase)
          return call(request, `it patch ${id} ${quote(JSON.stringify({ result: phase }))}`)
        }
      }
      if (!busyStarted && users.some((user) => user.includes('Start the busy probe'))) {
        busyStarted = true
        return call(request, `touch ${quote(busyFile)} && sleep 4`)
      }
      return { text: 'Done.' }
    },
  })
  const actualPort = Number(new URL(model.url).port)
  if (!actualPort) throw new Error('Stand-in needs a nonzero port')
  writeFileSync(
    path.join(location, 'models.yml'),
    'providers:\n  standin:\n    baseUrl: ' +
      model.url +
      '\n    api: openai-completions\n    apiKey: local-test-key\n    models:\n      - id: script\n        name: It proof\n        contextWindow: 32768\n        maxTokens: 2048\n',
  )
  const opened = await launch({ kind: process.env.IT_BROWSER ?? (process.platform === 'darwin' ? 'chrome' : 'chromium') })
  browser = opened.browser
  await pairAsOwner(opened.page, { home: itHome, run: (_home, args) => it(args) })
  host = startPi('omp', ['--session-dir', sessions, '--model', 'standin/script', ...offline, '--no-title'], {
    cwd: root,
    env,
  })
  const state = await host.command('get_state', {}, 15_000)
  equal(state?.data?.model?.provider, 'standin')
  console.log('Real OMP started with local stand-in')
  const prompt = await host.command('prompt', { message: 'Publish the proof page' })
  equal(prompt?.success, true, prompt?.error)
  ok(await host.until((r) => r.type === 'agent_end', 15_000), 'Publish did not finish')
  const made = await it(['read', id])
  equal(made.session?.harness, 'omp')
  const recorded = await until(
    () => savedProfile(made.session.id)?.paths.PI_SESSION_FILE && savedProfile(made.session.id),
    'OMP did not report the persisted session path',
  )
  equal(recorded.ompProfile, 'it-proof.dev')
  deepEqual(recorded.ompFlags, offline)
  ok(recorded.paths.PI_SESSION_FILE.includes('/custom-sessions/'))
  const transcript = recorded.paths.PI_SESSION_FILE
  equal(made.session?.id, state.data.sessionId)
  const original = model.requests.find((request) => messageText(request).includes('Publish the proof page'))
  ok(original && messageText(original).includes(contextMarker), 'The unrestricted launch must discover project context')
  ok(messageText(original).includes(ruleMarker), 'The unrestricted launch must discover project rules')
  await opened.page.waitForURL(`${site}/p/${id}`, { timeout: 30_000 })
  const frame = opened.page.frameLocator('.mount iframe')
  await frame.locator('#idle').click({ timeout: 15_000 })
  await frame.locator('#said', { hasText: 'idle_probe' }).waitFor({ timeout: 15_000 })
  const handed = await until(
    async () => (await it(['read', id])).recentActions?.find((a) => a.delivery === 'handed_off' && a.route === 'addon'),
    'Missing idle delivery receipt',
  )
  console.log('PASS idle browser click, OMP tool response, and addon receipt')
  const afterIdle = host.records.length
  const busy = await host.command('prompt', { message: 'Start the busy probe' })
  equal(busy?.success, true, busy?.error)
  await until(async () => existsSync(busyFile), 'OMP did not start the blocking tool')
  await frame.locator('#busy').click({ timeout: 2000 })
  await frame.locator('#said', { hasText: 'busy_probe' }).waitFor({ timeout: 20_000 })
  const handedBusy = await until(
    async () => (await it(['read', id])).recentActions?.find((a) => a.id !== handed.id && a.delivery === 'handed_off' && a.route === 'addon'),
    'Missing busy delivery receipt',
  )
  ok(await host.until((r) => r.type === 'agent_end', 15_000, afterIdle))
  equal((await host.command('get_state')).data.sessionId, state.data.sessionId)
  console.log('PASS browser click during OMP bash, same session, OMP response, and addon receipt')
  equal((await host.close()).code, 0)
  equal(countAction(transcript, handed.id), 1)
  equal(countAction(transcript, handedBusy.id), 1)
  host = startPi('omp', ['--resume', transcript, '--no-rules', '--no-context-files', ...offline], { cwd: root, env })
  equal((await host.command('get_state')).data.sessionId, state.data.sessionId)
  await until(
    () => savedProfile(made.session.id)?.ompFlags?.includes('--no-context-files'),
    'The new launch should replace the old snapshot without republishing',
  )
  deepEqual(savedProfile(made.session.id).ompFlags, ['--no-rules', '--no-context-files', ...offline])
  equal((await host.close()).code, 0)
  await frame.locator('#wake').click({ timeout: 3000 })
  await frame.locator('#said', { hasText: 'wake_probe' }).waitFor({ timeout: 45_000 })
  const reopened = await until(
    async () => (await it(['read', id])).recentActions?.find((a) => a.delivery === 'handed_off' && a.route === 'queue'),
    'Missing Auto-wake delivery receipt',
  )
  const resumed = model.requests.find((request) => messageText(request).includes(`[action ${reopened.id}]`))
  ok(resumed && messageText(resumed).includes('Publish the proof page'), 'The reopened OMP run must retain the original session history')
  ok(!messageText(resumed).includes(contextMarker), 'Auto-wake must preserve --no-context-files')
  ok(!messageText(resumed).includes(ruleMarker), 'Auto-wake must preserve --no-rules')
  await until(() => countAction(transcript, reopened.id) > 0, 'The original OMP transcript did not receive the wake action')
  equal(countAction(transcript, reopened.id), 1)
  console.log('PASS Auto-wake resumed the exact session and preserved its discovery restrictions')

  withoutAddon = startPi('omp', ['--no-extensions', '--model', 'standin/script', ...offline], { cwd: root, env })
  const madeWithoutAddon = await withoutAddon.command('prompt', { message: 'Publish a page without the add-on' })
  equal(madeWithoutAddon?.success, true)
  ok(await withoutAddon.until((r) => r.type === 'agent_end', 15_000), 'Publish without the add-on did not finish')
  const waiting = JSON.parse(readFileSync(withoutAddonResult, 'utf8'))
  equal(waiting.arrives?.byItself, false)
  match(waiting.arrives.next, /Restart Oh My Pi/)
  await opened.page.goto(`${site}/p/omp-without-addon`)
  await frame.locator('#idle').click({ timeout: 15_000 })
  await until(
    async () => {
      const page = await it(['read', 'omp-without-addon'])
      return page.recentActions.find((action) => action.delivery === 'pending' && action.heldBack?.includes('open without'))
    },
    'Clicks should stay pending when OMP is open without the add-on',
    20_000,
  )
  console.log('PASS an open OMP session without the add-on is held for restart')

  const prior = new Set((await it(['read', id])).recentActions.map(({ id }) => id))
  await opened.page.goto(`${site}/machines`)
  const toggle = opened.page.getByRole('switch', { name: 'Auto-wake Oh My Pi' })
  equal(await toggle.getAttribute('aria-checked', { timeout: 15_000 }), 'true')
  await toggle.click()
  await until(async () => (await toggle.getAttribute('aria-checked', { timeout: 2000 })) === 'false', 'The Auto-wake switch did not turn off')
  await opened.page.goto(`${site}/p/${id}`)
  await frame.locator('#wake').click({ timeout: 15_000 })
  const pending = await until(async () => (await it(['read', id])).recentActions.find((action) => !prior.has(action.id)), 'Click was not recorded')
  await pause(7500)
  const remaining = (await it(['read', id])).recentActions.find((action) => action.id === pending.id)
  equal(remaining?.delivery, 'pending')
  ok(!model.requests.some(({ body }) => body.messages.some((message) => textOf(message).includes(`[action ${pending.id}]`))))
  console.log('PASS Auto-wake off leaves a closed session’s click pending')

  host = startPi('omp', ['--resume', transcript, '--approval-mode', 'always-ask', ...offline], { cwd: root, env })
  equal((await host.command('get_state')).data.sessionId, state.data.sessionId)
  await until(() => savedProfile(made.session.id)?.unsupported, 'The restricted relaunch did not replace the wakeable snapshot')
  await until(
    async () => (await it(['read', id])).recentActions.find((a) => a.id === pending.id)?.delivery === 'handed_off',
    'The open session did not receive the click left pending with Auto-wake off',
  )
  equal((await host.close()).code, 0)
  await opened.page.goto(`${site}/machines`)
  await toggle.click()
  await until(async () => (await toggle.getAttribute('aria-checked', { timeout: 2000 })) === 'true', 'The Auto-wake switch did not turn on')
  await opened.page.goto(`${site}/p/${id}`)
  await frame.locator('#wake').click({ timeout: 15_000 })
  const unsupported = await until(
    async () =>
      (await it(['read', id])).recentActions.find(
        (a) => a.id !== pending.id && !prior.has(a.id) && a.delivery === 'pending' && a.heldBack?.includes('cannot safely restore'),
      ),
    'An unsupported relaunch should keep the action pending with its reason',
    20_000,
  )
  equal(countAction(transcript, unsupported.id), 0)
  equal(countAction(transcript, reopened.id), 1)
  console.log('PASS an unsupported newer launch invalidates Auto-wake and leaves its click pending')

  const disconnected = await it(['setup', '--without', 'omp', '--no-service'])
  equal(disconnected.harnesses?.find((h) => h.id === 'pi')?.addon, 'connected')
  ok(!existsSync(path.join(location, 'extensions/it-omp.js')))
  ok(!existsSync(path.join(location, 'skills/it/SKILL.md')))
  console.log('PASS disconnect removes OMP files and leaves Pi connected')
} catch (error) {
  failure = error
  console.error(error.stack)
  if (host)
    console.error(
      'OMP event kinds:',
      host.records
        .map((e) => e.type)
        .slice(-18)
        .join(', '),
    )
  if (host?.stderr()) console.error('OMP errors:', host.stderr().slice(-1200))
  if (model?.faults.length) console.error(model.faults)
  if (model)
    console.error(
      'Model request shape:',
      model.requests
        .slice(0, 7)
        .map(({ body }) =>
          body.messages.map((m) => ({ role: m.role, publish: textOf(m).includes('Publish the proof page'), action: /\[action [^\]\s]+\]/.test(textOf(m)) })),
        ),
    )
  if (logs)
    console.error(
      'It service:',
      logs
        .split('\n')
        .filter((l) => !/token|key|code|https?:/i.test(l))
        .slice(-10)
        .join('\n'),
    )
} finally {
  await withoutAddon?.close(3000)
  await host?.close(3000)
  if (serve && serve.exitCode === null && serve.signalCode === null) {
    serve.kill('SIGTERM')
    const bounded = pause(5000, false, { ref: false })
    if ((await Promise.race([serveExit.then(() => true), bounded])) === false) {
      failure ??= new Error('The isolated service did not stop')
      serve.kill('SIGKILL')
      await serveExit
    }
  }
  await Promise.all([browser?.close(), model?.close()])
  if (!serve || serve.exitCode !== null || serve.signalCode !== null) rmSync(root, { recursive: true, force: true })
  else console.error('Isolated proof files kept at', root)
}
if (failure) process.exitCode = 1
