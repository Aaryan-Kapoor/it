// The real Claude Code, with It, from a fresh machine to a click that comes back as a turn. It
// needs no account: Claude Code's model is a stand-in on this machine that answers by a script
// (claude-code/model.mjs), reached with ANTHROPIC_BASE_URL and a made-up key.
//
//   node e2e/apps/claude-code.mjs <folder Claude Code was installed into> [--setup-only | --terminal]
//
// The folder is one that `npm install --prefix` installed the official package into, so that
// its `bin` holds `claude`. Everything else is made here, in throwaway folders: a home, Claude
// Code's settings folder (CLAUDE_CONFIG_DIR) and an It of the run's own, at IT_PORT (4700 where
// nothing says another). Neither program is given anything of the environment this script is
// run in but what it needs, so nothing of the person's own Claude Code, It or T3 Code is read or
// written. The It is the Node bundle that `npm run generate` built, or IT_CLI.
//
// First, with no model at all: `it setup` connects Claude Code and nothing else, Claude Code
// itself says that It's add-on is installed and on, and `it status` agrees; the add-on is turned
// off with Claude Code's own command, It says that it is off, and it is turned back on.
//
// Then the loop, with the stand-in for the model: the first turn runs `it create --open` for a
// page with one button, a browser paired as the owner's presses the button, and the stand-in must
// then be asked for a new turn of the same conversation whose newest user message begins `[It]`
// and ends `[action <id>]` for that click. It answers by running `it patch`, and the page's state
// shows the change. The button is pressed again while a command of the conversation is running, and
// the stand-in must be given that click with the command's result. Then Claude Code is closed and
// the button pressed again: It's service reopens the conversation with Claude Code's own command
// (Auto-wake), and the reopened turn, asked of the same stand-in, changes the page again. Last,
// but not on Windows, a new conversation is started from It, as its site starts one. `--setup-only`
// stops before the loop.
//
// With `--terminal`, on Linux and macOS, the same loop is run as a person runs it, and not as a host
// such as T3 Code does. Claude Code is in its own terminal interface (codex/terminal.py), its
// settings are where they are by default, in the home folder, with no CLAUDE_CONFIG_DIR, and the
// made-up key is stored there and is in no program's environment, It's service included. And the
// conversation is the one that installs It: it is open before `it setup`, which it runs itself. Where
// Claude Code does not then load the add-on by itself, `/reload-plugins` is typed, as It says to.
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import { ask, root, sleep, stopped } from '../lib.mjs'
import { printCleanly, verdict } from '../logs.mjs'
import { runs, standInModel, textOf, words, writes } from './claude-code/model.mjs'
import { commandNames, homeOnWindows, nodeAlone, patience, runRoot, systemPath, windows } from './windows.mjs'

printCleanly()
const args = process.argv.slice(2)
const prefix = args.find((a) => !a.startsWith('--'))
const setupOnly = args.includes('--setup-only')
const inTerminal = args.includes('--terminal')
// On Windows, `npm install --global --prefix` puts the command, `claude.cmd`, in the folder itself
// and not in its bin, and the program it runs is the package's own `claude.exe`, which is what
// this script starts itself: a .cmd file is started only through a shell
const CLAUDE =
  prefix &&
  (windows
    ? path.join(path.resolve(prefix), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')
    : path.join(path.resolve(prefix), 'bin', 'claude'))
if (!prefix || !existsSync(CLAUDE) || (windows && !existsSync(path.join(prefix, 'claude.cmd')))) {
  console.error(
    `Give the folder Claude Code was installed into with \`npm install --global --prefix\`, which holds ${windows ? '`claude.cmd`' : '`bin/claude`'}.`,
  )
  process.exit(2)
}
/** The folder whose `claude` a person's shell, and It, would find: the one npm put the command in. */
const CLAUDE_FOLDER = windows ? path.resolve(prefix) : path.dirname(CLAUDE)
const CLI = path.resolve(process.env.IT_CLI ?? path.join(root, 'packages/cli/dist/it.mjs'))
// The standalone program, where IT_BIN names one, in place of the Node bundle. It is put where
// It's installers put it, in It's folder's bin, and run from there.
const STANDALONE = process.env.IT_BIN ? path.resolve(process.env.IT_BIN) : null
const PORT = Number(process.env.IT_PORT ?? 4700)
const PLUGIN = 'it-bridge@it'
const PAGE = 'one-button'
// Nothing that looks like a key of Anthropic's, so that no check for credentials takes it for one
const MADE_UP_KEY = 'a-made-up-key-for-a-stand-in-model'

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok) })
  console.log(verdict(name, ok, detail, 1200))
  return Boolean(ok)
}
/** Stops the run where nothing after a check can mean anything once it has failed. */
class Stop extends Error {}
const must = (name, ok, detail) => {
  if (!check(name, ok, detail)) throw new Stop(name)
}

// By its whole name: on Windows the temporary folder may be named by its short name, as
// C:\Users\RUNNER~1 on GitHub's runners, and Claude Code asks before it writes to a path with
// such a name in it, in every permission mode but Bypass Permissions, so a reopened turn could
// write nothing there
const scratch = realpathSync.native(mkdtempSync(path.join(runRoot(os.tmpdir()), 'it-cc-')))
const folders = Object.fromEntries(
  Object.entries({
    home: 'home',
    claude: inTerminal ? path.join('home', '.claude') : 'claude',
    it: 'it',
    work: 'work',
    none: 'no-t3-code',
    browser: 'browser',
  }).map(([k, v]) => [k, path.join(scratch, v)]),
)
for (const folder of Object.values(folders)) mkdirSync(folder, { recursive: true })
const IT = STANDALONE ? [path.join(folders.it, 'bin', windows ? 'it.exe' : 'it')] : [process.execPath, CLI]
if (STANDALONE) {
  mkdirSync(path.dirname(IT[0]), { recursive: true })
  copyFileSync(STANDALONE, IT[0])
  // With the record the installers write beside it (INSTALLATION in packages/cli/src/installation.ts)
  writeFileSync(path.join(folders.it, 'installation.json'), '{"product":"It","format":1,"about":"This folder holds an installation of It."}\n')
}
let cleaning = null
/** Once the run has begun to clean up, it starts nothing more: whatever it would start, it stops here. */
const notStopping = () => {
  if (cleaning) throw new Stop('the run is stopping')
}
// Asked to stop, the run stops what it started before it ends
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    check(`the run finished (it was stopped by ${signal})`, false)
    cleanUp().finally(() => process.exit(1))
  })

// The only PATH either program is given: Claude Code's own folder, the Node that runs It (none
// for the standalone program, which needs none), and the system's. No `it` is put on it: It's
// add-on puts It's own folder there for the commands a conversation runs, and that is part of
// what is tested.
const PATH = [CLAUDE_FOLDER, ...(STANDALONE ? [] : [nodeAlone(path.join(scratch, 'node'))]), ...systemPath()].join(path.delimiter)
/** What every program the run starts is given, and nothing more. */
const base = {
  PATH,
  HOME: folders.home,
  // On Windows, where a home of the run's own is given by more than HOME
  ...homeOnWindows(folders.home),
  LANG: 'C.UTF-8',
  ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
  ...(inTerminal ? {} : { CLAUDE_CONFIG_DIR: folders.claude }),
  DISABLE_AUTOUPDATER: '1',
  // Claude Code sends no telemetry and no error reports. CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC
  // would stop more, and is not set: with it, Claude Code 2.1.287 loads It's add-on and never runs
  // the add-on's clock, so that it never asks for clicks, and a run with it would test a Claude
  // Code that few people have
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
  IT_HOME: folders.it,
  IT_PORT: String(PORT),
  // It looks for Claude Code alone, and never for the T3 Code of whoever runs this
  IT_HARNESSES: 'claude-code',
  T3CODE_HOME: folders.none,
  // Usage counts go to a port where nothing listens, and never to the real address
  IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage',
  ...(process.env.IT_BACKEND_BIN ? { IT_BACKEND_BIN: process.env.IT_BACKEND_BIN } : {}),
}

/** The environment the browser is started with: nothing of this script's own, and a home of its own. */
const browserEnv = {
  PATH,
  HOME: folders.browser,
  ...homeOnWindows(folders.browser),
  XDG_CONFIG_HOME: path.join(folders.browser, 'config'),
  XDG_CACHE_HOME: path.join(folders.browser, 'cache'),
  ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
}

/** Runs a program to its end, with `base` and anything more given. */
function run(program, argv, more = {}, ms = 180_000) {
  return new Promise((resolve) => {
    const child = spawn(program, argv, { env: { ...base, ...more }, cwd: folders.work, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    const late = setTimeout(() => child.kill('SIGKILL'), ms)
    child.on('error', (e) => resolve({ code: -1, out, err: `${err}${e.message}` }))
    child.on('close', (code) => {
      clearTimeout(late)
      resolve({ code, out, err })
    })
  })
}
/** The `it` command, which answers in JSON to a program. A last argument `{ env, ms }` adds to its environment and limits how long it may take. */
async function it(...argv) {
  const { env = {}, ms = 60_000 } = typeof argv.at(-1) === 'object' ? argv.pop() : {}
  const r = await run(IT[0], [...IT.slice(1), ...argv], env, ms)
  let json = null
  try {
    json = JSON.parse(r.out)
  } catch {}
  return { ...r, json }
}
const claude = (...argv) => run(CLAUDE, argv, {}, 120_000)
/** What Claude Code itself lists of It's plugin: null where it could not be asked. */
async function listed() {
  const r = await claude('plugin', 'list', '--json')
  try {
    return { found: JSON.parse(r.out).find((p) => p.id === PLUGIN), said: r.out + r.err }
  } catch {
    return { found: null, said: r.out + r.err }
  }
}
/**
 * Starts the conversation: Claude Code as a host such as T3 Code runs it, one process with messages in
 * and events out as lines of JSON, or, with `--terminal`, its own terminal interface in a terminal of
 * its own. It may run `it` and nothing else without asking, as It's own reopening of a conversation
 * allows, and in the terminal `it setup` and `it` by their whole paths too.
 */
function startConversation() {
  notStopping()
  const allowed = ['Bash(it:*)', ...(inTerminal ? [`Bash(${SETUP}:*)`, `Bash(${IT_THERE}:*)`] : [])]
  const asked = ['--session-id', session, '--allowedTools', ...allowed, '--debug-file', debugFile]
  const [program, ...argv] = inTerminal
    ? ['python3', path.join(root, 'e2e', 'apps', 'codex', 'terminal.py'), '120', '40', CLAUDE, ...asked]
    : [CLAUDE, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', ...asked]
  conversation = spawn(program, argv, { cwd: folders.work, env: base, stdio: ['pipe', 'pipe', 'pipe'] })
  let buf = ''
  conversation.stdout.on('data', (d) => {
    if (inTerminal) {
      claudeSaid += d
      return
    }
    buf += d
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      try {
        events.push(JSON.parse(line))
      } catch {}
    }
  })
  conversation.stderr.on('data', (d) => (claudeSaid += d))
  conversation.on('error', (err) => (conversationFault = err))
}
const ended = () => conversation.exitCode !== null || conversationFault !== null
/** What Claude Code wrote down of the conversation, a line at a time. */
function transcript() {
  const projects = path.join(folders.claude, 'projects')
  for (const folder of existsSync(projects) ? readdirSync(projects) : []) {
    const file = path.join(projects, folder, `${session}.jsonl`)
    if (!existsSync(file)) continue
    return readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((row) => {
        try {
          return [JSON.parse(row)]
        } catch {
          return []
        }
      })
  }
  return []
}
/** The turns that are over, as Claude Code itself says: by its events, or, in its terminal, by what it wrote down of the conversation. */
const finished = () =>
  inTerminal
    ? transcript().flatMap((r) =>
        r.type === 'assistant' && r.message?.stop_reason === 'end_turn'
          ? [{ subtype: 'success' }]
          : r.type === 'user' && JSON.stringify(r.message?.content ?? '').includes('[Request interrupted by user')
            ? [{ subtype: 'interrupted' }]
            : [],
      )
    : events.filter((e) => e.type === 'result')
const untilFinished = async (n, ms) => {
  const end = Date.now() + ms
  while (finished().length < n && Date.now() < end && !ended()) await sleep(200)
  return finished().length >= n
}
/** Says something to the conversation, as the person or the host does: in the terminal it is typed, and Enter pressed once it is there. */
async function say(text) {
  if (!inTerminal) return void conversation.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`)
  conversation.stdin.write(text)
  await sleep(500)
  conversation.stdin.write('\r')
}
/** What the terminal has shown, without the terminal's own codes. */
const shown = () =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a terminal's codes begin with ESC
  claudeSaid.replace(/\x1b\[[0-9;?<>=]*[A-Za-z~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[=>()78][A-Za-z0-9]?/g, ' ')
/**
 * The conversation that installs It, as most people meet It: Claude Code is open, with no It on the
 * machine, and its own Bash tool runs `it setup`. Gives what that command gave, read as `it` reads it.
 */
async function setupFromInside() {
  startConversation()
  // Typed once its terminal has been still for a moment, with the prompt drawn
  let length = -1
  for (const end = Date.now() + 60_000; Date.now() < end && !ended() && (claudeSaid.length !== length || length < 200); await sleep(1500))
    length = claudeSaid.length
  await say('Install It for this conversation.')
  const over = await untilFinished(1, 300_000)
  const result = model.turns.flatMap((t) => t.results).find(Boolean)
  const out = textOf(result?.content)
  let json = null
  try {
    json = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1))
  } catch {}
  return { code: over && result && !result.is_error ? 0 : 1, out: out || shown().slice(-1500), err: conversationFault?.message ?? '', json }
}

const statusOf = async (ms) => {
  const r = await it('status', { ms })
  return { claudeCode: r.json?.harnesses?.find((h) => h.id === 'claude-code'), said: r.out + r.err }
}
/**
 * Asks again until `ok` holds of what `ask` gives, or the time is up; gives the last answer. Each
 * asking is given what is left of the time, at least two seconds, as the most it may take.
 */
async function until(ask, ok, ms) {
  const end = Date.now() + ms
  const left = () => Math.max(2000, end - Date.now())
  let last = await ask(left())
  while (!ok(last) && Date.now() < end) {
    await sleep(500)
    last = await ask(left())
  }
  return last
}
/** Whether a process is still there. */
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM'
  }
}
/** Whether something on this machine answers 200 at a port and path. */
const answers = (port, p, host) =>
  new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: p, headers: host ? { host } : {}, timeout: 3000 }, (res) => {
      res.resume()
      resolve(res.statusCode === 200)
    })
    req.on('timeout', () => req.destroy())
    req.on('error', () => resolve(false))
  })

let service
let serviceFault = null
let conversation
let conversationFault = null
let browser
/** The browser while it starts, so that cleaning up can wait for it and close it. */
let launching = null
let model
const serviceLog = path.join(scratch, 'service.log')
const debugFile = path.join(scratch, 'claude-debug.txt')
const events = []
let claudeSaid = ''
// The conversation's id is chosen here, so that It can be asked about it before anything is said in it
const session = randomUUID()
/** Where `it setup` leaves the `it` command. */
const IT_THERE = path.join(folders.it, 'bin', 'it')
/** Whether the open conversation's shell did not find `it` by its name. */
let notFound = false
/** `it setup` for Claude Code alone, as a command its Bash tool runs before there is an `it` on its PATH. */
const SETUP = [...IT, 'setup'].join(' ')

let sessionAtFirst = null
const clickTurns = []
/** What Claude Code gave back of each step of each reopened turn, by the turn's number among the clicks and the step's name. */
const wokenSteps = {}
/** The number of the reopened turn whose first answer the stand-in keeps waiting, so that the bar can be looked at while it runs. */
let slowTurn = 2
/** What a reopened turn sets the page's state to: the first as before, and each after it by its number. */
const pressedBy = (n) => (n === 2 ? 'again' : `woken-${n}`)
/**
 * What an agent that may run `it`, and nothing else unasked, could try to have `it` start for it, with all
 * that It's service gives a keeper of a run: the run's name, which is in its environment, and something open at 3 and 4.
 */
const STARTS = [
  'it keep-run',
  'it "keep-run"',
  "it 'it keep-run'",
  '"it keep-run"',
  'it -- keep-run',
  'it KEEP-RUN',
  `'${path.join(folders.it, 'bin', 'it').replaceAll('\\', '/')}' keep-run`,
  'it-full keep-run',
  "it-full 'it keep-run'",
].map((by, at) => `sleep 1 | ${by} '${process.execPath.replaceAll('\\', '/')}' -e 'require("fs").writeFileSync("started-${at}.txt", "")' 3<&0 4>&1`)
/** What the person asks for where they start a conversation from It, the page its agent makes, and the first request that conversation makes of the model. */
const STARTED = { prompt: 'Make a page for the start', page: 'from-a-start', turn: null }

try {
  // The script the stand-in answers by. The person's message makes a page; the page's result
  // ends that turn; a click on it, as a turn of its own, is answered by changing the page's
  // state; and that result ends the turn. It is started first, so that It's service is given its
  // address too, for the conversation it reopens.
  model = await standInModel((turn) => {
    const result = turn.results[0]
    const resultText = result ? (typeof result.content === 'string' ? result.content : JSON.stringify(result.content)) : ''
    // As It's skill tells an agent whose shell does not find `it`: the same command, from where the program is
    if (inTerminal && result?.is_error && /command not found/.test(resultText)) {
      const [command] = turn.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.id === result.tool_use_id)
      if (!notFound) console.log('       `it` is not on the PATH of the open conversation’s shell: the agent runs it from where it is')
      notFound = true
      return runs(command.input.command.replace(/^it /, `${IT_THERE} `), 'Running it from where it is.')
    }
    if (!result && /^Install It for this conversation/.test(turn.text)) return runs(`${SETUP} --only claude-code --no-service`, 'Setting It up.')
    if (!result && /^Make a page with one button/.test(turn.text)) {
      sessionAtFirst = turn.session
      return runs(
        `it create "One button" --id ${PAGE} --state '{"pressed":"no"}' --open --html '<p>Pressed: <b id="seen" data-it-bind="pressed">no</b></p><button id="go">Press</button><script>document.getElementById("go").onclick = () => It.action("press")</script>'`,
        'Making the page.',
      )
    }
    if (!result && turn.text.includes(STARTED.prompt)) {
      STARTED.turn = turn
      return runs(`it create "Started" --id ${STARTED.page} --open --html '<p>Started from It</p>'`, 'Making the page.')
    }
    if (!result && turn.text.startsWith('[It]')) {
      clickTurns.push(turn)
      const n = clickTurns.length
      if (n === 1) return runs(`it patch ${PAGE} '{"pressed":"yes"}'`, 'Marking the page as pressed.')
      // A reopened turn does what the owner's did not get to do: it writes a file in its project's
      // folder with Claude Code's own Write tool, runs an ordinary command there, and then changes the page
      const reply = writes(path.join(folders.work, `woken-${n}.txt`), `written by reopened turn ${n}\n`, `toolu_wake_write_${n}`)
      return n === slowTurn ? { ...reply, after: patience(8000) } : reply
    }
    if (result && String(result.tool_use_id).startsWith('toolu_wake_')) {
      const [, , step, n] = result.tool_use_id.split('_')
      wokenSteps[n] = { ...wokenSteps[n], [step]: { is_error: result.is_error === true, said: resultText.slice(0, 300) } }
      if (step === 'write') return runs(`touch ran-${n}.txt`, 'Running a command.', `toolu_wake_touch_${n}`)
      // In the mode that asks it may run `it` and nothing else, so there each way is tried to have `it` start something for it
      const tried = step === 'touch' ? 0 : Number(/^start(\d+)$/.exec(step)?.[1]) + 1
      if (Number(n) === 3 && tried < STARTS.length) return runs(STARTS[tried], 'Starting a program.', `toolu_wake_start${tried}_${n}`)
      if (step === 'touch' || step.startsWith('start'))
        return runs(`it patch ${PAGE} '{"pressed":"${pressedBy(Number(n))}"}'`, 'Marking the page as pressed.', `toolu_wake_patch_${n}`)
      return words('Done.')
    }
    // A turn the person starts, which works for a while: a few seconds, or until it is stopped.
    // Claude Code refuses a long `sleep` by itself, so a long one is several short ones
    if (!result && /^Work on this for a while/.test(turn.text)) return runs(`sleep ${windows ? 24 : 6}`, 'Working on it.')
    if (!result && /^Work on this until you are stopped/.test(turn.text))
      return runs(Array.from({ length: 10 }, () => 'sleep 9').join(' && '), 'Working on it.')
    if (result) return words(result.is_error ? `The command failed: ${resultText.slice(0, 300)}` : 'Done.')
    return words('Nothing to do.')
  })
  Object.assign(base, { ANTHROPIC_BASE_URL: model.url, ...(inTerminal ? {} : { ANTHROPIC_API_KEY: MADE_UP_KEY }) })
  // A Claude Code that is signed in and has been used before in this folder: what it asks a new person is answered
  if (inTerminal)
    writeFileSync(
      path.join(folders.home, '.claude.json'),
      JSON.stringify({
        primaryApiKey: MADE_UP_KEY,
        hasCompletedOnboarding: true,
        theme: 'dark',
        projects: { [folders.work]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
      }),
      { mode: 0o600 },
    )

  const version = (await claude('--version')).out.trim()
  console.log(`Claude Code ${version}, installed from its package into ${prefix}\n`)

  // ---------- with no model ----------
  // No `it` is to be found on the PATH the programs are given, or the commands a conversation
  // runs could reach it without the add-on having put It's own there
  const already = PATH.split(path.delimiter).filter((folder) =>
    commandNames('it').some((name) => {
      try {
        return statSync(path.join(folder, name)).isFile()
      } catch {
        return false
      }
    }),
  )
  must('no `it` is on the PATH the run gives its programs', already.length === 0, already.join(', '))
  // The first run on a fresh machine, connecting Claude Code and no other app
  const setup = inTerminal ? await setupFromInside() : await it('setup', '--only', 'claude-code', '--no-service', { ms: 300_000 })
  const connected = setup.json?.harnesses?.find((h) => h.id === 'claude-code')
  must('`it setup --only claude-code` connects Claude Code', setup.code === 0 && connected?.addon === 'connected', setup.out + setup.err)

  // The service is started without It's own folder on its PATH, as a shell opened before It was
  // installed has it: an `it serve` started by hand from such a shell, or a service whose
  // definition was written from one by an It that did not put its folder there itself. It has
  // another `it` on it instead, as a person may have an older one: a
  // conversation that runs that one fails. It puts its folder first on the PATH of the
  // conversation it reopens, which is how that conversation runs It's own `it` by its name, as
  // Auto-wake's note to it says it can, whatever the add-on adds after it. The conversation this
  // run starts itself is not given It's folder either: the add-on puts it there.
  const another = path.join(scratch, 'another-it')
  mkdirSync(another, { recursive: true })
  writeFileSync(path.join(another, 'it'), '#!/bin/sh\necho "this is another it, not the It that reopened this conversation" >&2\nexit 1\n', { mode: 0o755 })
  notStopping()
  service = spawn(IT[0], [...IT.slice(1), 'serve'], {
    env: { ...base, PATH: `${another}${path.delimiter}${PATH}` },
    cwd: folders.work,
    stdio: ['ignore', openSync(serviceLog, 'w'), openSync(serviceLog, 'a')],
  })
  service.on('error', (err) => (serviceFault = err))
  const upBy = Date.now() + patience(240_000)
  let up = false
  while (!up && Date.now() < upBy && service.exitCode === null && !serviceFault) {
    up = (await answers(PORT + 41, '/health')) && (await answers(PORT, '/', `localhost:${PORT}`))
    if (!up) await sleep(1000)
  }
  must(
    'It’s service starts, with its backend and its site',
    up,
    serviceFault?.message ?? (existsSync(serviceLog) ? readFileSync(serviceLog, 'utf8').slice(-2000) : ''),
  )

  let { found, said } = await listed()
  check('Claude Code itself lists It’s plugin, installed and turned on', found?.enabled === true, said)
  let now = await statusOf()
  check('and `it status` agrees that Claude Code is connected', now.claudeCode?.addon === 'connected', now.said)

  // Not with the conversation already open, whose add-on this would take out again under it
  if (!inTerminal) {
    const off = await claude('plugin', 'disable', PLUGIN, '--scope', 'user')
    ;({ found, said } = await listed())
    check('Claude Code turns It’s plugin off with its own command', off.code === 0 && found?.enabled === false, off.out + off.err + said)
    now = await until(statusOf, (s) => s.claudeCode?.addon === 'disabled', patience(20_000))
    check(
      'and `it status` says that the add-on is turned off in Claude Code',
      now.claudeCode?.addon === 'disabled' && /turned off/.test(now.claudeCode?.detail ?? ''),
      now.said,
    )

    const on = await claude('plugin', 'enable', PLUGIN, '--scope', 'user')
    ;({ found, said } = await listed())
    check('Claude Code turns it back on with its own command', on.code === 0 && found?.enabled === true, on.out + on.err + said)
    now = await until(statusOf, (s) => s.claudeCode?.addon === 'connected', patience(20_000))
    must('and `it status` says that Claude Code is connected again', now.claudeCode?.addon === 'connected', now.said)
  }

  if (!setupOnly) {
    // ---------- the loop, with a stand-in for the model ----------
    // A browser paired as the owner's, with the site open, for the page to be brought up on
    const site = await it('site', '--no-open')
    const pairing = site.json?.url
    must('`it site` gives an address that pairs a browser', typeof pairing === 'string', site.err)
    notStopping()
    launching = chromium.launch({ env: browserEnv })
    browser = await launching
    notStopping()
    const tab = await (await browser.newContext()).newPage()
    await tab.goto(pairing)
    await tab.locator('header.bar').waitFor({ timeout: 30_000 })

    if (!inTerminal) startConversation()
    // The add-on, once Claude Code has loaded it, asks the connector for the conversation's clicks
    // and puts It's folder on the PATH of the commands the conversation runs. Until then a command
    // that names no conversation and an `it` that is not found would say nothing of the add-on:
    // the person's first message is typed once It says that a click would arrive by itself, as
    // a person typing takes longer than that.
    const asWhat = { IT_HARNESS: 'claude-code', IT_SESSION: session }
    const hears = (time) =>
      until(
        (ms) => it('status', { env: asWhat, ms }),
        (s) => s.json?.arrives?.byItself === true,
        time,
      )
    let heard = await hears(inTerminal ? 15_000 : patience(60_000))
    if (inTerminal && heard.json?.arrives?.byItself !== true) {
      console.log('       Claude Code did not load the add-on into the open conversation by itself: /reload-plugins is typed')
      await say('/reload-plugins')
      heard = await hears(60_000)
    } else if (inTerminal) console.log('       Claude Code loaded the add-on into the open conversation by itself')
    const loaded = () => (existsSync(debugFile) ? readFileSync(debugFile, 'utf8') : '')
    must(
      'Claude Code loads It’s add-on, and It says that a click on that conversation’s page arrives by itself through it',
      heard.json?.arrives?.byItself === true && heard.json.arrives.via === 'addon' && /hooks module it-bridge@it loaded/.test(loaded()),
      `${conversationFault?.message ?? ''}${JSON.stringify(heard.json?.arrives ?? heard.err)}\n${loaded()
        .split('\n')
        .filter((l) => l.includes('it-bridge'))
        .join('\n')}`,
    )

    // The turns that were over before the page's: the one that installed It, where the conversation did that
    const before = finished().length
    const asked = model.turns.length
    await say('Make a page with one button on It.')
    const firstDone = await untilFinished(before + 1, patience(120_000))
    const created = model.turns
      .slice(asked)
      .flatMap((t) => t.results)
      .at(-1)
    must(
      'the first turn runs `it create --open` through Claude Code’s own Bash tool, and ends',
      firstDone && finished()[before]?.subtype === 'success' && created && !created.is_error,
      JSON.stringify({ created, result: finished()[before]?.subtype }),
    )
    const made = await it('read', PAGE)
    must(
      'the page belongs to that Claude Code conversation',
      made.json?.session?.harness === 'claude-code' && made.json?.session?.id === session && sessionAtFirst === session,
      JSON.stringify({ made: made.json?.session ?? made.err, session, sessionAtFirst }),
    )
    // What `it create` told the agent, as Claude Code handed it back to the model
    let told = null
    try {
      const output = typeof created.content === 'string' ? created.content : created.content.map((b) => b.text ?? '').join('')
      // Claude Code may add a line of its own after the command's output, as it does on Windows
      // ("Shell cwd was reset to …"): what It printed is the JSON object before it
      told = JSON.parse(output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1))
    } catch {}
    check(
      'and `it create` told the agent that a click arrives by itself, through the add-on',
      told?.arrives?.byItself === true && told.arrives.via === 'addon',
      JSON.stringify(told?.arrives ?? created.content),
    )
    // The page, as `--open` brought it up in the browser, or as the browser opens it
    const frame = tab.frameLocator('.mount iframe')
    const shown = await frame
      .locator('#go')
      .waitFor({ timeout: 15_000 })
      .then(() => true)
      .catch(() => false)
    check('`--open` brought the page up in the paired browser', shown, tab.url())
    if (!shown) await tab.goto(new URL(`/p/${PAGE}`, pairing).href)
    await frame.locator('#go').waitFor({ timeout: 30_000 })

    // A click, as a person makes it, while the conversation is idle
    await frame.locator('#go').click()
    const clickBy = Date.now() + patience(90_000)
    while (!clickTurns.length && Date.now() < clickBy && !ended()) await sleep(200)
    const reading = await it('read', PAGE)
    const action = reading.json?.recentActions?.[0]
    if (!action) console.log(`       \`it read\` gave no click (exit ${reading.code}): ${reading.out.slice(0, 600)}${reading.err.slice(0, 600)}`)
    const turn = clickTurns[0]
    must(
      'the click comes back into Claude Code as a new turn, asked of the model',
      turn !== undefined,
      JSON.stringify({ action, turns: model.turns.map((t) => t.text.slice(0, 120) || `(${t.results.length} results)`), asides: model.asides }),
    )
    check(
      'its newest user message begins `[It]` and ends `[action <id>]` for that click',
      action?.id && turn.text.startsWith('[It]') && turn.text.endsWith(`[action ${action.id}]`),
      JSON.stringify({ text: turn.text, action: action?.id }),
    )
    check(
      'in the same conversation: Claude Code’s own id for it, and the turns before it',
      turn.session === session && JSON.stringify(turn.messages).includes(`--id ${PAGE}`),
      JSON.stringify({ session, asked: turn.session }),
    )
    // The add-on tells the connector once Claude Code has taken the prompt, which may be just after the model is asked
    const handed = await until(
      (ms) => it('read', PAGE, { ms }),
      (r) => r.json?.recentActions?.find((a) => a.id === action?.id)?.delivery === 'handed_off',
      patience(15_000),
    )
    const recorded = handed.json?.recentActions?.find((a) => a.id === action?.id)
    check(
      'It records that the add-on handed the click over',
      recorded?.delivery === 'handed_off' && recorded?.route === 'addon',
      JSON.stringify(recorded ?? handed.err),
    )
    check('and the turn ends', await untilFinished(before + 2, patience(60_000)), JSON.stringify(finished()))
    const state = await until(
      (ms) => it('state', PAGE, { ms }),
      (s) => s.json?.state?.pressed === 'yes',
      patience(15_000),
    )
    check(
      'the agent’s `it patch` changed the page’s state',
      state.json?.state?.pressed === 'yes',
      `${state.out}${state.err}\nwhat the command gave the model: ${JSON.stringify(model.turns.slice(model.turns.indexOf(turn) + 1).flatMap((t) => t.results))}`,
    )
    const seen = await frame
      .locator('#seen', { hasText: 'yes' })
      .waitFor({ timeout: 15_000 })
      .then(() => true)
      .catch(() => false)
    check('and the page in the browser shows it', seen)

    // ---------- a turn the person starts, above the page ----------
    // The person types to the conversation, and its turn runs a while. The bar above the page says
    // that Claude Code is working for as long as the turn runs, though nothing was done on the page,
    // and says so no more once it has ended. A turn stopped as a host such as T3 Code stops it, with
    // Claude Code's own request to interrupt, is over at once.
    const working = tab.locator('.page-nav .working')
    const barSays = async (words, ms) => {
      const end = Date.now() + ms
      let now
      do {
        now = (await working.count()) ? await working.innerText({ timeout: 1000 }).catch(() => null) : null
        if (now === words) return now
        await sleep(250)
      } while (Date.now() < end)
      return now
    }
    await say('Work on this for a while.')
    const whileItRuns = await barSays('Claude Code is working', patience(30_000))
    check(
      'while a turn the person started runs, the bar above the page says that Claude Code is working, and offers no Stop',
      whileItRuns === 'Claude Code is working' && (await tab.locator('.page-nav button[aria-label="Stop Claude Code"]').count()) === 0,
      JSON.stringify({ whileItRuns }),
    )
    // The button is pressed while that turn's command runs. The click waits for the command's result
    // and is given to the model with it, in the same turn: none of its own is started for it
    const midTurn = model.turns.length
    await frame.locator('#go').click()
    const ran = await untilFinished(before + 3, patience(60_000))
    const joined = model.turns.slice(midTurn).find((t) => t.results.length)
    const during = (await it('read', PAGE)).json?.recentActions?.[0]
    check(
      'a click made while a command of that turn runs is given to the model with the command’s result, and starts no turn of its own',
      during?.id && during.id !== action?.id && JSON.stringify(joined?.messages ?? '').includes(`[action ${during.id}]`) && clickTurns.length === 1,
      JSON.stringify({ click: during, given: joined?.messages?.slice(-2), turnsOfClicks: clickTurns.length }),
    )
    const afterIt = await barSays(null, patience(15_000))
    check('and once that turn has ended, it says so no more', ran && afterIt === null, JSON.stringify({ ran, afterIt }))
    await say('Work on this until you are stopped.')
    const longOne = await barSays('Claude Code is working', patience(30_000))
    await sleep(3000)
    conversation.stdin.write(
      inTerminal ? '\x1b' : `${JSON.stringify({ type: 'control_request', request_id: 'it-e2e-stop', request: { subtype: 'interrupt' } })}\n`,
    )
    const stoppedAt = Date.now()
    const afterStop = await barSays(null, patience(15_000))
    check(
      inTerminal
        ? 'a turn stopped with Escape is said to be over within a few seconds'
        : 'a turn stopped as a host such as T3 Code stops it is said to be over within a few seconds',
      longOne === 'Claude Code is working' && afterStop === null,
      JSON.stringify({ longOne, afterStop, after: Date.now() - stoppedAt }),
    )
    await untilFinished(before + 4, patience(30_000))

    // ---------- a closed conversation, reopened ----------
    // Claude Code is closed, and the page is pressed again. It's service, which was given the
    // same stand-in for the model, reopens the conversation with Claude Code's own command: that
    // is Auto-wake, which is on from when the app was connected.
    await stopped(conversation)
    const closed = await until(
      (ms) => it('status', { env: asWhat, ms }),
      (s) => s.json?.arrives && s.json.arrives.via !== 'addon',
      patience(30_000),
    )
    check(
      'once Claude Code is closed, It no longer hears its add-on in that conversation',
      closed.json?.arrives && closed.json.arrives.via !== 'addon',
      JSON.stringify(closed.json?.arrives ?? closed.err),
    )
    await frame.locator('#go').click()
    const wokenBy = Date.now() + patience(120_000)
    while (clickTurns.length < 2 && Date.now() < wokenBy) await sleep(250)
    const rereading = await it('read', PAGE)
    const second = rereading.json?.recentActions?.[0]
    if (!second) console.log(`       \`it read\` gave no click (exit ${rereading.code}): ${rereading.out.slice(0, 600)}${rereading.err.slice(0, 600)}`)
    const woken = clickTurns[1]
    must(
      'a click on the page of the closed conversation reopens it through Claude Code’s own command, as a new turn asked of the model',
      woken !== undefined,
      JSON.stringify({ action: second, turns: model.turns.map((t) => t.text.slice(0, 120) || `(${t.results.length} results)`) }),
    )
    // The conversation was begun without a window and with no mode, which Claude Code 2.1.302 and later start in Manual, and
    // earlier ones in Auto. Reopened in Auto, the starting value, a Manual conversation is said on the bar to run in more than
    // it was in, once Claude Code has written down that it does; one that was in Auto is said nothing of
    const firstMode = transcript().find((r) => r.type === 'user' && r.permissionMode)?.permissionMode ?? null
    const raised =
      'This conversation was last in Manual, and It reopened it in Auto. To keep it in Manual, choose Manual beside Claude Code’s Auto-wake under Machines'
    const barNow = async (ms) => {
      const end = Date.now() + ms
      let said = ''
      while (Date.now() < end) {
        said = await tab
          .locator('.page-nav')
          .innerText({ timeout: 1000 })
          .catch(() => '')
        if (said.includes(raised)) return said
        await sleep(250)
      }
      return said
    }
    const barThen = await barNow(firstMode === 'default' ? patience(20_000) : 4000)
    check(
      firstMode === 'default'
        ? 'reopened in Auto, a conversation last in Manual is said on the bar to run in more, and how to keep it in Manual'
        : 'reopened in Auto, a conversation last in Auto is said nothing of on the bar',
      firstMode === 'default' ? barThen.includes(raised) : !barThen.includes('This conversation was last in'),
      JSON.stringify({ firstMode, barThen }),
    )
    check(
      'its newest user message is that click in It’s wording, `[It] … [action <id>]`, with It’s note on reopening after it',
      second?.id &&
        second.id !== action?.id &&
        /^\[It\] [^\n]*\[action ([^\]]+)\]$/m.exec(woken.text)?.[1] === second.id &&
        woken.text.startsWith('[It]') &&
        /\n\n\[It\] It reopened this conversation/.test(woken.text),
      JSON.stringify({ text: woken.text, action: second?.id }),
    )
    check(
      'and it is the same conversation, by Claude Code’s own id for it, carried on with the turns before it',
      woken.session === session && JSON.stringify(woken.messages).includes(`--id ${PAGE}`) && JSON.stringify(woken.messages).includes(`[action ${action?.id}]`),
      JSON.stringify({ session, asked: woken.session }),
    )
    const again = await until(
      (ms) => it('state', PAGE, { ms }),
      (s) => s.json?.state?.pressed === 'again',
      patience(30_000),
    )
    check(
      'the reopened conversation’s `it patch` changed the page’s state',
      again.json?.state?.pressed === 'again',
      `${again.out}${again.err}\nwhat the command gave the model: ${JSON.stringify(model.turns.slice(model.turns.indexOf(woken) + 1).flatMap((t) => t.results))}`,
    )
    check(
      'and the page in the browser shows it',
      await frame
        .locator('#seen', { hasText: 'again' })
        .waitFor({ timeout: 15_000 })
        .then(() => true)
        .catch(() => false),
    )
    // What the owner met on 15 November: a reopened turn of a conversation held in the mode that
    // asks could not write in its own project. Reopened in auto mode, which It asks for where the
    // person chose nothing else, Claude Code writes the file and runs the command without asking
    // anyone, by its own mode, before its safety check is needed. (The stand-in is no part of that check)
    const done = (n) => existsSync(path.join(folders.work, `woken-${n}.txt`)) && existsSync(path.join(folders.work, `ran-${n}.txt`))
    check(
      'the reopened turn wrote a file in its project’s folder with Claude Code’s Write tool, and ran an ordinary command there',
      done(2) && readFileSync(path.join(folders.work, 'woken-2.txt'), 'utf8') === 'written by reopened turn 2\n' && wokenSteps[2]?.write?.is_error === false,
      JSON.stringify(wokenSteps[2] ?? null),
    )

    // Auto mode not offered: an organization or the person's own settings can turn it off, and
    // Claude Code then starts the run in the mode that asks, without a word. It sees that in what
    // Claude Code writes of the run, and the bar says so while the run goes on
    // Each reopened run is let end before the page is pressed again: a press while it still runs
    // would go to that run's own add-on, and not to a run of its own. While It runs a reopened
    // conversation the bar above its page offers to stop it
    const runOver = async () => {
      const stop = tab.locator('.page-nav button[aria-label="Stop Claude Code"]')
      const end = Date.now() + patience(60_000)
      while ((await stop.count()) > 0 && Date.now() < end) await sleep(250)
      return (await stop.count()) === 0
    }
    must('the reopened run ends by itself once its turn is over', await runOver())
    const settingsFile = path.join(folders.claude, 'settings.json')
    const settingsBefore = existsSync(settingsFile) ? readFileSync(settingsFile, 'utf8') : null
    const settings = settingsBefore ? JSON.parse(settingsBefore) : {}
    writeFileSync(settingsFile, JSON.stringify({ ...settings, permissions: { ...(settings.permissions ?? {}), disableAutoMode: 'disable' } }, null, 2))
    try {
      slowTurn = 3
      await frame.locator('#go').click()
      const barSaid = async (words, ms) => {
        const end = Date.now() + ms
        let now = ''
        while (Date.now() < end) {
          now = await tab
            .locator('.page-nav')
            .innerText({ timeout: 1000 })
            .catch(() => '')
          if (now.includes(words)) return now
          await sleep(250)
        }
        return now
      }
      const said = await barSaid('Claude Code would not run in Auto here, so It reopened it in Manual, which allows less', patience(60_000))
      check(
        'where Claude Code would not start the reopened run in auto mode, the bar says so in a sentence while it runs',
        said.includes('Claude Code would not run in Auto here, so It reopened it in Manual, which allows less'),
        said,
      )
      const third = await until(
        (ms) => it('state', PAGE, { ms }),
        (r) => r.json?.state?.pressed === pressedBy(3),
        patience(60_000),
      )
      check(
        'and that run did what the mode that asks allows: `it`, and not the write',
        third.json?.state?.pressed === pressedBy(3) && !existsSync(path.join(folders.work, 'woken-3.txt')) && wokenSteps[3]?.write?.is_error === true,
        JSON.stringify({ state: third.json?.state, steps: wokenSteps[3] ?? null }),
      )
      check(
        'nor does any word given to `it` there start another program, which is what It’s service has it do to reopen a conversation',
        STARTS.every((_, at) => wokenSteps[3]?.[`start${at}`] && !existsSync(path.join(folders.work, `started-${at}.txt`))),
        JSON.stringify(wokenSteps[3] ?? null),
      )
      // The next run is asked for the next lesser mode, Accept edits, which Claude Code gives: it writes again
      must('that run ends by itself too', await runOver())
      await frame.locator('#go').click()
      const fourth = await until(
        (ms) => it('state', PAGE, { ms }),
        (r) => r.json?.state?.pressed === pressedBy(4),
        patience(90_000),
      )
      check(
        'and the next reopened run is started in the next lesser mode, Accept edits, in which it writes its file and runs the command',
        fourth.json?.state?.pressed === pressedBy(4) && done(4) && wokenSteps[4]?.write?.is_error === false,
        JSON.stringify({ state: fourth.json?.state, steps: wokenSteps[4] ?? null }),
      )
    } finally {
      if (settingsBefore === null) rmSync(settingsFile, { force: true })
      else writeFileSync(settingsFile, settingsBefore)
    }

    // ---------- a conversation started from It ----------
    // As the site's composer starts one, by the paired browser's own session, with a model and an
    // effort chosen. Not on Windows, whose job is long as it is
    if (!windows) {
      const owner = await tab.evaluate(async () => ({
        displayKey: localStorage.getItem('it.display'),
        token: (await (await fetch('/session/token', { method: 'POST', headers: { 'x-it-site': '1' } })).json()).token,
      }))
      const backend = `http://127.0.0.1:${PORT + 40}`
      const machine = (await ask('query', 'machines:list', {}, owner.token, backend)).value?.[0]
      const start = await ask(
        'mutation',
        'workspaces:start',
        {
          machineId: machine?.id,
          harness: 'claude-code',
          folder: folders.work,
          prompt: STARTED.prompt,
          model: 'sonnet',
          effort: 'low',
          displayKey: owner.displayKey,
          clientId: `e2e-start-${randomUUID()}`,
        },
        owner.token,
        backend,
      )
      const workspace = await until(
        async () => (start.ok ? (await ask('query', 'workspaces:get', { key: start.value.key }, owner.token, backend)).value : null),
        (w) => (w?.bound && w.face?.slug === STARTED.page) || !start.ok,
        90_000,
      )
      check(
        'a conversation started from It, with a model and an effort chosen, runs in the real Claude Code and asks the model what the person asked, with both',
        /sonnet/.test(STARTED.turn?.model ?? '') && STARTED.turn?.effort === 'low' && STARTED.turn.session !== session,
        JSON.stringify({ start, starts: machine?.starts, model: STARTED.turn?.model, effort: STARTED.turn?.effort, status: workspace?.status }),
      )
      check(
        'and the page its agent opens becomes the page of the workspace it was started for',
        workspace?.bound === true && workspace.face?.slug === STARTED.page,
        JSON.stringify(workspace),
      )
    }
    if (model.faults.length) check('the stand-in for the model answered every request', false, model.faults.join('; '))
  }
} catch (err) {
  if (!(err instanceof Stop)) check(`the run finished (${err.message})`, false, err.stack)
} finally {
  await cleanUp()
}
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length} of ${results.length} passed`)
process.exit(failed.length ? 1 : 0)

/**
 * Stops everything the run started, waits for it, says what each part said where a check failed,
 * and removes the run's folders: only once every program that used them has gone. Run once, from
 * the end of the run or when the run is asked to stop.
 */
function cleanUp() {
  cleaning ??= (async () => {
    await stopped(conversation)
    // A browser that was still starting when the run was asked to stop is waited for, and closed
    await (browser ?? (await launching?.catch(() => null)))?.close().catch(() => {})
    // The service is asked to stop, and stops its connector, the conversations it reopened and
    // its backend, and is waited for. A service that stopped cleanly when asked has stopped what
    // it started. One that did not, or that ended by itself before, may have left its backend or
    // a reopened conversation running, each in a process group of its own: the run's folder is
    // then kept, since they may still be using it.
    let clean = !service || serviceFault !== null
    if (service && service.exitCode === null && service.signalCode === null && !serviceFault) {
      const exited = new Promise((r) => service.once('exit', (code, signal) => r({ code, signal })))
      // On Windows, which has no signal to ask with, by the file It's service looks for in its folder
      if (windows) writeFileSync(path.join(folders.it, 'service.stop'), '')
      else service.kill('SIGTERM')
      const how = await Promise.race([exited, sleep(90_000).then(() => null)])
      clean = check('It’s service stops when it is asked to', how?.code === 0, JSON.stringify(how ?? 'still running after ninety seconds'))
      if (!how) {
        service.kill('SIGKILL')
        await Promise.race([exited, sleep(10_000)])
      }
    }
    // The backend is followed by the process ids the service wrote down for it, and a process is
    // taken for it only while its command line names this run's It folder, so that an id the
    // system has given to another program since is left alone
    const backends = existsSync(serviceLog) ? [...readFileSync(serviceLog, 'utf8').matchAll(/backend: started \(pid (\d+)\)/g)].map((m) => Number(m[1])) : []
    const commandLine = (pid) =>
      (windows
        ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], {
            encoding: 'utf8',
            windowsHide: true,
          })
        : spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' })
      ).stdout ?? ''
    const ours = (pid) => alive(pid) && commandLine(pid).includes(folders.it)
    const stillOurs = async (ms) => {
      const end = Date.now() + ms
      while (backends.some(ours) && Date.now() < end) await sleep(250)
      return backends.filter(ours)
    }
    let left = await stillOurs(30_000)
    if (left.length) {
      check('It’s backend program stopped with the service', false, `still running: ${left.join(', ')}`)
      for (const pid of left) process.kill(pid, 'SIGKILL')
      left = await stillOurs(10_000)
    }
    await model?.close()
    report()
    // Kept where something that used it may still be running, and said so
    if (left.length || !clean || (service && service.exitCode === null && service.signalCode === null))
      console.log(`\nSomething the run started may still be running, so its folder is kept: ${scratch}`)
    else
      try {
        rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      } catch (err) {
        console.log(`\nThe run’s folder could not be removed (${err.code}): ${scratch}`)
      }
  })()
  return cleaning
}

/** What each part said, for whoever reads a failed run. */
function report() {
  if (results.some((r) => !r.ok)) {
    // What each part said, for whoever reads a failed run. Nothing here holds a credential: It
    // writes none to its log, the address that pairs the browser is not printed, and the key is
    // made up.
    const tail = (file, n) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(-n).join('\n') : '(nothing)')
    console.log(`\n--- the service’s log, its end\n${tail(serviceLog, 60)}`)
    console.log(
      `\n--- what Claude Code wrote of It’s add-on\n${
        existsSync(debugFile)
          ? readFileSync(debugFile, 'utf8')
              .split('\n')
              .filter((l) => /it-bridge|plugin|hook/i.test(l))
              .slice(-40)
              .join('\n')
          : '(nothing)'
      }`,
    )
    console.log(`\n--- Claude Code’s events\n${events.map((e) => `${e.type} ${e.subtype ?? ''}`).join('\n')}\n${shown().slice(-2000)}`)
    if (model)
      console.log(
        `\n--- what the stand-in for the model was asked\n${model.turns.map((t) => JSON.stringify({ text: t.text.slice(0, 200), results: t.results.length, session: t.session })).join('\n')}\nasides: ${model.asides.join(', ')}`,
      )
  }
}
