// It's Codex add-on, against the real Codex program, with no account and no real model.
//
//   node e2e/apps/codex.mjs <the codex program> [--version <x.y.z>] [--no-daemon]
//
// Everything runs in a folder of its own: a home, a CODEX_HOME and an It folder that nothing
// else uses, so that the Codex and the It of whoever runs it are never read or written. It is
// started on IT_PORT, or 5700, and the stand-in model listens on the port 90 above it.
//
// What it proves, in this order:
//
// 1. With no model. The real `it setup --only codex` installs the add-on with Codex's own
//    commands, and Codex itself then says that the plugin is installed and on, and that its four
//    hooks are there and not yet approved: `codex plugin list`, and `hooks/list` asked of Codex's
//    own app server. `it status` says the same. Turned off in Codex's own settings, both say it is
//    off, and turned on again, both say it is on. Then the person's own step is taken in Codex's
//    own terminal interface, run in a terminal of its own: it says the hooks need review, and
//    "Trust all and continue" is chosen. Codex then says the hooks are trusted, and `it status`
//    says the add-on is connected. The approval is then taken out of Codex's settings again, and
//    the same step taken on It's own site: with a conversation open in Codex's terminal, in which
//    Codex runs no hook, the person presses "Review and approve" for Codex on the Machines page of
//    the paired browser, is shown the command Codex lists, and approves. Codex says that It's four
//    hooks are trusted, has the very same noted in its settings as after its own question, and
//    leaves a hook of the person's own unapproved, which never runs. With a file of the plugin
//    changed by another program while the person reads, Approve approves nothing; changed in It's
//    folder too, or with a hook switched off in Codex, there is nothing to approve, and the page
//    says why. An app server that was running before the approval, as T3 Code and Codex's desktop
//    app each run one, runs the hooks in a conversation begun after it. Step 2 then goes
//    on in the terminal that was open all along, where It's hooks now run. Where Codex's terminals
//    share no server, as with `--no-daemon` and where Windows runs Codex as an administrator, as
//    GitHub's runners do, the page says that such a conversation has to be opened again: it is seen
//    to go on without the hooks until it is, and to run them then.
// 2. With a stand-in for the model. Codex is pointed at a stand-in on this machine through its
//    own settings (`model_providers.<id>.base_url`, with a made-up key), and a prompt is typed into
//    that same terminal. The stand-in answers with a command that runs `it create --open`, and the
//    page comes up on a browser paired as the owner's. The page is clicked as a person clicks it.
//    The check passes only when the stand-in is then asked again, in the same conversation, in a
//    new turn whose newest message from the person is It's mark, `[It]`, followed by what It's
//    own `UserPromptSubmit` hook adds to the turn: the click's line, which begins `[It]` and ends
//    with `[action <id>]` for that click. (That is how It hands a click to a Codex conversation
//    in which a hook of its own has run: the mark goes through Codex's queue, and the hook gives
//    the agent the rest.) It answers with `it patch`, and the page's state shows it.
// 3. A click on a page whose conversation is closed: Codex's terminal is left and its background
//    server stopped, the page is clicked again, and It reopens the conversation through the real
//    Codex (`codex exec resume`, which is Auto-wake), which asks the stand-in in the same
//    conversation with a newest message from the person that begins `[It]` and holds the
//    click's line, ending with its `[action <id>]`. It reopens Codex under Codex's automatic
//    reviewer, so the stand-in then asks for one command that It's rule does not let through,
//    outside the sandbox. The check passes only when Codex sends that to its reviewer, which is
//    the stand-in here too and allows it, and then runs it. That shows that Codex consulted its
//    reviewer and acted on the answer, and nothing of what a real reviewer would decide.
// 4. What setup says of a conversation It reopens. Codex is given full access in its own
//    settings, and the rules file is replaced by one of the person's own without the rule that
//    lets `it` out. `it setup` is run again, with Auto-wake on for Codex as it is from the start.
//    On Windows it says that a conversation It reopens runs in the mode chosen for it, where
//    `it` reaches It only through that rule, and gives the rules. On Linux and macOS, where the
//    sandbox of that mode is given what `it` needs, it says nothing of that.
//
// It runs on Linux, and on macOS too (where, with Codex 0.160.0 and 0.169.0, the click in step 2
// was not handed over while Codex's terminal had the conversation open). On Windows, which has
// no pseudo-terminal Python can make, Codex's terminal interface is run in a pseudo console of
// Windows's own (codex/terminal-windows.py, which needs pywinpty in the Python IT_E2E_PYTHON
// names, or else `python`). What it does not prove: anything a real model
// does, Codex's desktop app, or Codex inside T3 Code. The approval is chosen in Codex's own
// terminal interface, which is the step a person takes there; where Codex shows no such question
// (its desktop app, T3 Code) nothing here stands for what a person does.
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { standInModel, stillRunning, textOf } from './codex/model.mjs'
import { goneByItself, homeOnWindows, nodeAlone, patience, runRoot, startedFrom, systemPath, windows } from './windows.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..', '..')
const args = process.argv.slice(2)
const program = args[0] && !args[0].startsWith('--') ? path.resolve(args[0]) : null
const option = (name) => {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : undefined
}
if (!program || !existsSync(program)) {
  console.error('Give the path of the codex program to test: node e2e/apps/codex.mjs <codex> [--version <x.y.z>]')
  process.exit(2)
}
// On Windows, npm's `codex` is a .cmd file that runs the package's own script under Node, which
// is what this script starts itself: a .cmd file is started only through a shell. The folder the
// command is in is the one put on the PATH, as npm puts it on a person's.
const CODEX = windows ? [process.execPath, path.join(path.dirname(program), '..', '@openai', 'codex', 'bin', 'codex.js')] : [program]
/** The folder the Codex under test is installed in: each of its programs is in it. */
const codexPackages = path.resolve(path.dirname(program), '..', '@openai')
const wanted = option('--version')
/** With `--no-daemon`, Codex's terminal is given that: it then holds its conversation itself, and shares no server, as where Windows runs Codex as an administrator. */
const ALONE = args.includes('--no-daemon') ? ['--no-daemon'] : []
const base = Number(process.env.IT_PORT || 5700)
const modelPort = base + 90
const CLI = process.env.IT_CLI ? path.resolve(process.env.IT_CLI) : path.join(root, 'packages', 'cli', 'dist', 'it.mjs')
// The standalone program, where IT_BIN names one, in place of the Node bundle: put where It's
// installers put it, in It's folder's bin, with the record they write beside it
const STANDALONE = process.env.IT_BIN ? path.resolve(process.env.IT_BIN) : null
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const results = []
/** Linux's own record of how long programs have waited for the processor, the disk and memory: whether the machine stood still when a check failed. Nothing elsewhere. */
const waited = () => {
  const of = (what) => {
    try {
      return `${what}: ${readFileSync(`/proc/pressure/${what}`, 'utf8')
        .replace(/ total=\d+/g, ',')
        .replace(/\s+/g, ' ')
        .replace(/,\s*$/, '')}`
    } catch {
      return ''
    }
  }
  const said = ['cpu', 'io', 'memory'].map(of).filter(Boolean).join('; ')
  return said && `\n      Waited for, in percent of the time: ${said}`
}
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok) })
  const said = ok ? '' : `\n      ${String(detail).replace(/\s+/g, ' ').slice(0, 900)}${waited()}`
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${said}`)
  return Boolean(ok)
}

// The run's own folder. Codex refuses to put its helper programs under a temporary folder and
// says so, which changes nothing here.
const top = mkdtempSync(path.join(runRoot(process.env.RUNNER_TEMP || os.tmpdir()), 'it-codex-'))
const home = path.join(top, 'home')
const codexHome = path.join(home, '.codex')
const itHome = path.join(home, '.it')
const work = path.join(home, 'work')
for (const folder of [codexHome, work, path.join(top, 'no-t3-code')]) mkdirSync(folder, { recursive: true })
const IT = STANDALONE ? [path.join(itHome, 'bin', windows ? 'it.exe' : 'it')] : [process.execPath, CLI]
if (STANDALONE) {
  mkdirSync(path.dirname(IT[0]), { recursive: true })
  cpSync(STANDALONE, IT[0])
  // INSTALLATION in packages/cli/src/installation.ts
  writeFileSync(path.join(itHome, 'installation.json'), '{"product":"It","format":1,"about":"This folder holds an installation of It."}\n')
}
const logs = path.join(top, 'logs')
mkdirSync(logs)

// What every program the run starts is given, and nothing else of this process's surroundings:
// the agent apps of whoever runs it, and their It, are not to be found from here.
const env = {
  PATH: [path.join(itHome, 'bin'), path.dirname(program), nodeAlone(path.join(top, 'node')), ...(windows ? [] : ['/opt/homebrew/bin']), ...systemPath()].join(
    path.delimiter,
  ),
  HOME: home,
  // On Windows, where a home of the run's own is given by more than HOME
  ...homeOnWindows(home),
  CODEX_HOME: codexHome,
  IT_HOME: itHome,
  IT_PORT: String(base),
  T3CODE_HOME: path.join(top, 'no-t3-code'),
  XDG_CONFIG_HOME: path.join(home, '.config'),
  XDG_DATA_HOME: path.join(home, '.local', 'share'),
  XDG_STATE_HOME: path.join(home, '.local', 'state'),
  IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage',
  LANG: 'C.UTF-8',
  // The made-up key that Codex sends the stand-in model, as its settings below tell it to
  IT_E2E_MODEL_KEY: 'made-up-key-for-a-stand-in',
  ...(process.env.IT_BACKEND_BIN ? { IT_BACKEND_BIN: process.env.IT_BACKEND_BIN } : {}),
}

/** Runs a program to its end, within `ms`, and resolves with its exit code and what it printed. */
function run(command, argv, { input, ms = 120_000, cwd = home } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, argv, { env, cwd, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    if (input !== undefined) child.stdin.end(input)
    const late = setTimeout(() => child.kill('SIGKILL'), ms)
    child.on('error', (e) => {
      clearTimeout(late)
      resolve({ code: null, out, err: `${err}${e.message}` })
    })
    child.on('close', (code) => {
      clearTimeout(late)
      resolve({ code, out, err })
    })
  })
}
const codex = (argv, opts) => run(CODEX[0], [...CODEX.slice(1), ...argv], opts)
/** Runs `it` as the machine of this run, and resolves with what it answered, read as JSON where it is. */
async function it(argv, opts) {
  const r = await run(IT[0], [...IT.slice(1), ...argv], opts)
  let json
  try {
    json = JSON.parse(r.out)
  } catch {}
  return { ...r, json }
}
const codexState = async () => (await it(['status'])).json?.harnesses?.find((h) => h.id === 'codex')

/** Asks a program to stop and waits for it, ending it outright after `ms`. */
function stopped(child, ms = 10_000) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return resolve()
    const hard = setTimeout(() => child.kill('SIGKILL'), ms)
    const never = setTimeout(resolve, ms + 4000)
    child.once('close', () => {
      clearTimeout(hard)
      clearTimeout(never)
      resolve()
    })
    child.kill('SIGTERM')
  })
}

/**
 * Codex's own app server, spoken to over its standard input and output as its clients speak to
 * it, for what Codex itself says about its hooks and to change its settings as its clients do.
 */
async function appServer() {
  const child = spawn(CODEX[0], [...CODEX.slice(1), 'app-server', '--listen', 'stdio://'], { env, cwd: work, stdio: ['pipe', 'pipe', 'pipe'] })
  let buf = ''
  let next = 1
  const waiting = new Map()
  /** What it says unasked, in order. */
  const notes = []
  child.stderr.on('data', () => {})
  child.stdout.on('data', (d) => {
    buf += d
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      let m
      try {
        m = JSON.parse(line)
      } catch {
        continue
      }
      if (m.id === undefined) notes.push(m)
      else if (waiting.has(m.id)) {
        const { resolve, reject } = waiting.get(m.id)
        waiting.delete(m.id)
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result)
      }
    }
  })
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = next++
      const late = setTimeout(() => waiting.delete(id) && reject(new Error(`Codex's app server did not answer ${method} within a minute`)), 60_000)
      waiting.set(id, {
        resolve: (v) => {
          clearTimeout(late)
          resolve(v)
        },
        reject: (e) => {
          clearTimeout(late)
          reject(e)
        },
      })
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`)
    })
  child.on('close', () => {
    for (const [id, { reject }] of waiting) {
      waiting.delete(id)
      reject(new Error('Codex’s app server ended'))
    }
  })
  try {
    await request('initialize', { clientInfo: { name: 'it-ci', title: 'It CI', version: '0' }, capabilities: { experimentalApi: true } })
  } catch (err) {
    // An app server that will not begin is stopped here, since nobody is given a way to close it
    await stopped(child, 5000)
    throw err
  }
  child.stdin.write(`${JSON.stringify({ method: 'initialized', params: {} })}\n`)
  return {
    request,
    notes,
    close: async () => {
      child.stdin.end()
      await stopped(child, 5000)
    },
  }
}
/** It's hooks, as Codex's own app server lists them for the work folder. */
async function itsHooks() {
  const server = await appServer()
  try {
    const listed = await server.request('hooks/list', { cwds: [work] })
    return (listed?.data ?? []).flatMap((entry) => entry.hooks ?? []).filter((h) => h.pluginId === 'it-bridge@it')
  } finally {
    await server.close()
  }
}
const pluginLine = async () => {
  const r = await codex(['plugin', 'list', '--marketplace', 'it'])
  return r.out.split('\n').find((line) => line.startsWith('it-bridge@it')) ?? `(no line for it-bridge@it) ${r.out} ${r.err}`
}

/**
 * Codex's own terminal interface, in a terminal of its own, as a person runs `codex` in a
 * window. What it shows is kept, and read with its terminal's codes taken out.
 */
function terminal(words = []) {
  const python = process.env.IT_E2E_PYTHON || (windows ? 'python' : 'python3')
  const child = spawn(python, [path.join(here, 'codex', windows ? 'terminal-windows.py' : 'terminal.py'), '120', '40', ...CODEX, ...ALONE, ...words], {
    env,
    cwd: work,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let shown = ''
  child.stdout.on('data', (d) => (shown += d))
  child.stderr.on('data', (d) => (shown += d))
  const plain = (from = 0) =>
    shown
      .slice(from)
      // biome-ignore lint/suspicious/noControlCharactersInRegex: a terminal's codes begin with ESC
      .replace(/\x1b\[[0-9;?<>=]*[A-Za-z~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[=>()78][A-Za-z0-9]?/g, '')
  return {
    child,
    mark: () => shown.length,
    plain,
    type: (keys) => child.stdin.write(keys),
    until: async (pattern, ms, from = 0) => {
      const end = Date.now() + ms
      while (Date.now() < end) {
        if (pattern.test(plain(from).replace(/\s+/g, ''))) return true
        if (child.exitCode !== null) return false
        await sleep(200)
      }
      return false
    },
  }
}

/**
 * The processes this run started, found by what they were given: every program the run starts
 * is given its CODEX_HOME and IT_HOME, which are folders made for this run alone, and Codex and
 * It hand them on to what they start in turn. `which` picks one of the two. Only processes of
 * the same user can be read, which is all this run starts.
 */
function ours(which = 'IT_HOME') {
  const folder = which === 'IT_HOME' ? itHome : codexHome
  const found = []
  // Windows shows no other process's environment. A process is this run's there when it was
  // started by this process, or names this run's folder in its program's path or its command line,
  // as Codex's background server, kept in this run's CODEX_HOME, does. For CODEX_HOME, only those
  // that are Codex's own programs. A Codex of the same installation that another program started
  // is not this run's. A listing that could not be made is said as one, so that no check passes on it.
  if (windows) {
    const listing = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine,@{n='Started';e={$_.CreationDate.ToFileTimeUtc()}} | ConvertTo-Json -Compress",
      ],
      { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
    )
    let all = null
    try {
      if (listing.status === 0) all = [JSON.parse(listing.stdout)].flat()
    } catch {}
    if (!all) return [{ pid: null, command: ['(the processes on this machine could not be listed)'] }]
    const lower = (s) => String(s ?? '').toLowerCase()
    // Codex's own programs: those of the package under test, and the copies of them Codex keeps in its CODEX_HOME
    const codexs = (p) => [codexPackages, codexHome].some((at) => lower(p.ExecutablePath).startsWith(lower(at)) || lower(p.CommandLine).includes(lower(at)))
    // The listing itself, and the console Windows gives it, are not the run's
    const listed = (p) => /Get-CimInstance Win32_Process/.test(p.CommandLine ?? '') || /[\\/]conhost\.exe$/i.test(p.ExecutablePath ?? '')
    const mine = startedFrom(all, process.pid)
    for (const p of all) {
      if (p.ProcessId === process.pid || listed(p)) continue
      const ours = mine.has(p.ProcessId) || lower(p.ExecutablePath).startsWith(lower(top)) || lower(p.CommandLine).includes(lower(top))
      if (ours && (which === 'IT_HOME' || codexs(p))) found.push({ pid: p.ProcessId, command: (p.CommandLine ?? p.ExecutablePath ?? '').split(' ') })
    }
    return found
  }
  // A Mac has no /proc. Its `ps` shows each process's environment after its command, for the
  // processes of the same user, and a folder of this run's names nothing else
  if (process.platform === 'darwin') {
    const listed = spawnSync('ps', ['-E', '-ww', '-o', 'pid=,command='], { encoding: 'utf8' }).stdout ?? ''
    for (const line of listed.split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(line)
      if (!m || Number(m[1]) === process.pid) continue
      if (!` ${m[2]} `.includes(` ${which}=${folder} `)) continue
      found.push({ pid: Number(m[1]), command: m[2].split(' ') })
    }
    return found
  }
  const mark = `${which}=${folder}\0`
  let pids = []
  try {
    pids = readdirSync('/proc').filter((name) => /^\d+$/.test(name))
  } catch {
    return found
  }
  for (const pid of pids.map(Number)) {
    if (pid === process.pid) continue
    try {
      if (!`${readFileSync(`/proc/${pid}/environ`, 'latin1')}\0`.includes(mark)) continue
      found.push({ pid, command: readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean) })
    } catch {}
  }
  return found
}
/** Asks each process to stop, waits up to `ms` for all of them, ends those left outright, and says which were. */
async function ended(list, ms = 10_000) {
  const alive = (pid) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  for (const { pid } of list) {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {}
  }
  for (const end = Date.now() + ms; Date.now() < end && list.some(({ pid }) => alive(pid)); ) await sleep(200)
  const left = list.filter(({ pid }) => alive(pid))
  for (const { pid } of left) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
  return left
}
/**
 * The git that Codex runs by itself, to fetch its list of plugins, for a while after a command of
 * its own has ended. It runs git too, but waits for it, so a git that is left is never It's.
 */
const isGit = ({ command }) => /(^|[\\/])git(-remote-https?)?(\.exe)?$/i.test(/^"([^"]*)"/.exec(command.join(' '))?.[1] ?? command[0] ?? '')
/** Codex's own servers of this run: its shared background server and the updater beside it. */
const codexServers = () => ours('CODEX_HOME').filter(({ command }) => command.includes('app-server'))
/**
 * Stops Codex's shared background server, and its updater, by Codex's own command first and
 * then each by its process id, waited for. Resolves with what was still running after Codex's
 * command, and what had to be ended outright.
 */
async function stopCodexServer() {
  await codex(['app-server', 'daemon', 'stop'], { ms: 30_000 })
  const after = codexServers()
  return { after, forced: await ended(after) }
}

// The run's slug and the prompt the person types. The stand-in model goes by them.
const slug = `codex-ci-${Date.now().toString(36)}`
const PROMPT = `Put up a page that asks me to approve the deploy (${slug}).`
const page = `<h1>Deploy</h1><button id="go" onclick="It.action(\`approve\`)">Approve</button>`
// On Windows Codex runs a command in PowerShell (PowerShell 7 where it is installed, as on GitHub's
// runners, and Windows PowerShell 5.1 elsewhere), and the agent does as It's skill says there
// (addons/skill/more/page.md, "On Windows"): it runs It as `it.exe`, since a bare `it` there may be
// Pester's own command, and gives JSON in single quotes as anywhere else, which Codex reads as
// plain words and so lets its rule for `it` run, in a conversation It reopened too, where nobody
// can approve anything. The patch's value has spaces and letters outside ASCII in it. The Node
// bundle has no it.exe, only It's it.cmd, which is `it`.
const itCommand = windows && STANDALONE ? 'it.exe' : 'it'
/** What the patch puts beside the click it answers: words with spaces, and letters outside ASCII, which must arrive whole. */
const NOTE = 'answered on the page, × and é whole'
/**
 * A command that takes a few seconds and that Codex runs without asking. On Windows Codex asks
 * before running anything but what It's rules let out, so there it is It's own `it wait`, which
 * waits that long for a click on the page and prints that none came.
 */
const waiting = (seconds) => (windows ? `${itCommand} wait --id ${slug} --timeout ${seconds}` : `sleep ${seconds}`)
const created = `${itCommand} create "Approve the deploy" --id ${slug} --html '${page}' --open`
const patching = (patch) => `${itCommand} patch ${slug} '${JSON.stringify(patch)}'`
/**
 * The click a turn was started for, by its id: the line It wrote for it, which begins `[It]` and
 * ends with `[action <id>]`. It is in the person's newest message where It put the whole line
 * there, as it does when it reopens a conversation, or where no hook of It's has run in the
 * conversation. Where one has, It puts only the mark `[It]` into Codex's queue, and its
 * `UserPromptSubmit` hook adds the line to the turn as context for the agent, after the mark.
 */
const clickOf = (asked) => {
  const lines = [asked.newest, ...asked.since.filter((item) => item?.type === 'message').map(textOf)].flatMap((text) => text.split('\n'))
  return lines.map((line) => /^\[It\] .*\[action ([^\]\s]+)\]$/.exec(line.trim())?.[1]).find(Boolean)
}
/**
 * A file the reopened conversation writes by a command that It's rule does not let through, and
 * that asks to run outside Codex's sandbox: in the run's home, outside the conversation's folder
 * and It's. Codex runs it only where something approves it, which in a conversation It reopens
 * is Codex's automatic reviewer, here answered by the stand-in.
 */
const outside = path.join(home, 'written-outside-the-sandbox.txt')
const writeOutside = windows ? `Set-Content -LiteralPath '${outside}' -Value reviewed` : `printf reviewed > '${outside}'`
/** What Codex's reviewer answers, as its instructions ask: here, always that the command may run. */
const ALLOWED = JSON.stringify({ risk_level: 'low', user_authorization: 'high', outcome: 'allow', rationale: 'The stand-in for the reviewer allows it.' })
const model = await standInModel({
  port: modelPort,
  script: (asked) => {
    // Codex's automatic reviewer, asking in the person's place: allowed, so that the check sees
    // that Codex asked it and then ran the command. No reviewer's judgement is tried here
    if (asked.review) return { say: ALLOWED }
    if (asked.newest.startsWith('[It]')) {
      const action = clickOf(asked)
      // A click: the page is answered once, by a patch that names the click it answers
      if (action && asked.outputs === 0) return { run: patching({ answered: action, note: NOTE }) }
      // And in the conversation It reopened, with `codex exec`, one command more that It's rule
      // does not let through, asked outside the sandbox: Codex's reviewer decides it there
      if (action && asked.outputs === 1 && asked.trigger === 'exec')
        return { run: writeOutside, escalate: 'Writes one note outside the sandbox, which the check looks for.' }
      return { say: 'Answered on the page.' }
    }
    if (asked.newest.trim() === PROMPT) {
      if (asked.outputs === 0) return { run: created }
      // On a machine that stands still for a moment Codex hands the command back before it has ended: it is waited for
      const running = stillRunning(asked)
      return running !== null && asked.outputs < 10 ? { wait: running } : { say: 'The page is up, and I will wait for you to use it.' }
    }
    // A turn the person starts, which works for a while: a few seconds, or until it is stopped.
    // Codex hands a command that runs for more than ten seconds back to its model still running,
    // so a long one is many short ones, one after another
    if (asked.newest.trim() === 'Work on this for a while.') return asked.outputs < 2 ? { run: waiting(4) } : { say: 'Done working.' }
    if (asked.newest.trim() === 'Work on this until you are stopped.') return asked.outputs < 15 ? { run: waiting(8) } : { say: 'Done working.' }
    return { say: 'OK' }
  },
})
/** The newest of the page's actions, once It has a delivery for it, or what it last had of it. */
async function handed(id, ms) {
  let action
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
    action = (await it(['read', slug])).json?.recentActions?.find((a) => a.id === id)
    if (action?.delivery === 'handed_off') break
  }
  return action
}

let serve
let tui
let running
let browser
try {
  // ---------------------------------------------------------------------------------------
  // 1. The add-on, installed and approved, as Codex itself says
  const version = /(\d+\.\d+\.\d+)/.exec((await codex(['--version'])).out)?.[1]
  check(`the Codex under test is ${wanted ?? 'the one given'}`, version && (!wanted || version === wanted), version)

  // The person's own settings, as one who uses another model provider has them: the stand-in,
  // with a made-up key. Codex's analytics and its look for a newer version are turned off, so
  // that nothing of the run goes anywhere but this machine. The work folder is one the person
  // has already said they trust, so that Codex does not ask that first.
  writeFileSync(
    path.join(codexHome, 'config.toml'),
    `model = "stand-in"
model_provider = "standin"
check_for_update_on_startup = false
${
  // Where IT_E2E_CODEX_SANDBOX is `off`, Codex runs commands outside its sandbox: on Windows its
  // sandbox changes who may open folders, which a run on someone's own computer is to leave alone
  process.env.IT_E2E_CODEX_SANDBOX === 'off' ? 'sandbox_mode = "danger-full-access"\n' : ''
}
[analytics]
enabled = false

[model_providers.standin]
name = "A stand-in model on this machine"
base_url = "${model.url}"
env_key = "IT_E2E_MODEL_KEY"
wire_api = "responses"

[projects.${JSON.stringify(work)}]
trust_level = "trusted"
`,
  )

  const setup = await it(['setup', '--only', 'codex', '--no-service'], { ms: 300_000 })
  writeFileSync(path.join(logs, 'setup.txt'), `${setup.out}\n${setup.err}`)
  const set = setup.json?.harnesses?.find((h) => h.id === 'codex')
  check(
    'it setup installs the add-on into this Codex',
    setup.code === 0 && set?.version === version && setup.json?.addons?.some((a) => a.id === 'codex' && a.did === 'installed'),
    setup.out || setup.err,
  )
  check(
    'and says the hooks still need the person’s approval in Codex',
    set?.addon === 'needs_approval' && /Trust all and continue/.test(set?.detail ?? ''),
    JSON.stringify(set),
  )

  const listed = await pluginLine()
  check('Codex itself lists It’s plugin as installed and on', /^it-bridge@it\s+installed, enabled\b/.test(listed), listed)
  let hooks = await itsHooks().catch((e) => e)
  const events = Array.isArray(hooks)
    ? hooks
        .map((h) => h.eventName)
        .sort()
        .join()
    : ''
  check(
    'Codex itself lists It’s four hooks, each running `it hook codex`',
    events === 'postToolUse,sessionStart,stop,userPromptSubmit' &&
      hooks.every((h) => h.enabled && (windows ? /(^|[\\/])it(-here)?(\.cmd|\.exe)?"? hook codex$/i : /(^|\/)it hook codex$/).test(h.command)),
    Array.isArray(hooks) ? JSON.stringify(hooks) : hooks.message,
  )
  check(
    'and says none of them is trusted yet',
    Array.isArray(hooks) && hooks.length === 4 && hooks.every((h) => h.trustStatus === 'untrusted'),
    Array.isArray(hooks) ? hooks.map((h) => h.trustStatus).join() : '',
  )
  check('it status says the same: the hooks need approval', (await codexState())?.addon === 'needs_approval', JSON.stringify(await codexState()))

  // Turned off in Codex's own settings, written as Codex's clients write them
  const settings = await appServer()
  const enabled = (value) => settings.request('config/value/write', { keyPath: 'plugins.it-bridge@it.enabled', value, mergeStrategy: 'replace' })
  const off = await enabled(false).then(
    () => null,
    (e) => e.message,
  )
  const offLine = await pluginLine()
  check('turned off in Codex’s settings, Codex lists It’s plugin as off', !off && /^it-bridge@it\s+installed, disabled\b/.test(offLine), off ?? offLine)
  check('and it status says it is turned off', (await codexState())?.addon === 'disabled', JSON.stringify(await codexState()))
  await enabled(true).catch(() => {})
  await settings.close()
  check(
    'turned on again, both say it is on and its hooks still need approval',
    /^it-bridge@it\s+installed, enabled\b/.test(await pluginLine()) && (await codexState())?.addon === 'needs_approval',
    JSON.stringify(await codexState()),
  )

  /** Codex's terminal as it says, as it starts, that hooks need review, once `choice` is the one of its answers that is shown chosen, and then taken. */
  const answered = async (choice, chosen) => {
    // Windows's pseudo console draws a letter it has drawn before by moving the cursor past it, so
    // there the first letter of "need" may not be in what it shows
    const asked = await tui.until(windows ? /Hooksn?eedreview.*Trustallandcontinue/ : /Hooksneedreview.*Trustallandcontinue/, 60_000)
    check('Codex’s terminal says that hooks need review as it starts', asked, tui.plain().slice(-1500))
    // A choice below the first, as a person makes it: down, and Enter once the terminal shows it
    // chosen. A key pressed before the question takes keys is lost, so Down is pressed again until it shows
    let on = false
    for (let tries = 0; tries < 10 && !on; tries++) {
      const from = tui.mark()
      tui.type('\x1b[B')
      on = await tui.until(chosen, 1500, from)
    }
    check(`Codex’s terminal shows “${choice}” chosen`, on, tui.plain().slice(-1500))
    tui.type('\r')
    return tui.until(/AskCodextodoanything|Implement\{feature\}|Explainthiscodebase/, 30_000, tui.mark())
  }
  /** Codex's terminal is left as a person leaves it. */
  const left = async () => {
    tui.type('\x03')
    await sleep(500)
    tui.type('\x03')
    // On Windows Codex keeps a terminal of its own running for the commands it ran, and Codex 0.169.0
    // then takes Ctrl-C for that terminal and stays open: it is left with its own command, /quit
    if (windows) {
      for (let end = Date.now() + 5000; Date.now() < end && tui.child.exitCode === null; ) await sleep(200)
      if (tui.child.exitCode === null) {
        tui.type('/quit')
        await sleep(700)
        tui.type('\r')
      }
    }
    await stopped(tui.child, 15_000)
  }

  // The person's own step in Codex: its terminal interface says the hooks need review as it
  // starts, and "Trust all and continue" is chosen
  tui = terminal()
  await answered('Trust all and continue', /›2\.Trustallandcontinue/)
  hooks = await itsHooks().catch((e) => e)
  check(
    'chosen “Trust all and continue”, Codex says It’s four hooks are trusted',
    Array.isArray(hooks) && hooks.length === 4 && hooks.every((h) => h.trustStatus === 'trusted'),
    Array.isArray(hooks) ? hooks.map((h) => h.trustStatus).join() : hooks.message,
  )
  check('and it status says the add-on is connected', (await codexState())?.addon === 'connected', JSON.stringify(await codexState()))
  // And then all as before it: what Codex noted of the approval is taken out of its settings, for
  // the same to be done from It's site. What Codex wrote for it is kept, for that to be held to
  await left()
  await stopCodexServer()
  const settingsFile = path.join(codexHome, 'config.toml')
  const approvals = (text) => [...text.matchAll(/^\[hooks\.state(?:\."([^"]+)")?\]\n((?:(?!\[).*\n?)*)/gm)]
  const noted = (text) =>
    approvals(text)
      .filter((m) => m[1])
      .map((m) => `${m[1]}\n${m[2].trim()}`)
      .sort()
  const without = (text) => approvals(text).reduce((rest, m) => rest.replace(m[0], ''), text)
  const byCodex = noted(readFileSync(settingsFile, 'utf8'))
  writeFileSync(settingsFile, without(readFileSync(settingsFile, 'utf8')))
  const hookSeen = path.join(itHome, 'addons', 'codex.hooks-seen')
  rmSync(hookSeen, { force: true })
  // With a hook of the person's own beside It's, which nobody approves from here on
  const theirs = path.join(home, 'a-hook-of-the-persons-own-ran.txt')
  const theirHook = windows ? `Set-Content -LiteralPath '${theirs}' -Value ran` : `touch '${theirs}'`
  writeFileSync(path.join(codexHome, 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: theirHook }] }] } }))
  check(
    'with the approval taken out of its settings, Codex asks for it again, and It says so',
    byCodex.length === 4 && (await itsHooks()).every((h) => h.trustStatus === 'untrusted') && (await codexState())?.addon === 'needs_approval',
    JSON.stringify({ byCodex, state: await codexState() }),
  )

  // It's own It, and a browser paired as the owner's, for the page to come up on. Started before
  // Codex's terminal is, so that the conversation's first turn finds them there. It is started
  // without It's own folder on its PATH, as a shell opened before It was installed has it: an
  // `it serve` started by hand from such a shell, or a service whose definition was written from
  // one by an It that did not put its folder there itself. Codex's terminal below is one opened after the install, and has it. So the
  // conversation It reopens in step 3 runs `it` by its name only where It itself puts its folder
  // on that conversation's PATH.
  const serviceEnv = {
    ...env,
    PATH: env.PATH.split(path.delimiter)
      .filter((dir) => dir !== path.join(itHome, 'bin'))
      .join(path.delimiter),
  }
  serve = spawn(IT[0], [...IT.slice(1), 'serve'], { env: serviceEnv, cwd: home, stdio: ['ignore', 'ignore', 'pipe'] })
  let served = ''
  serve.stderr.on('data', (d) => (served += d))
  let site
  for (const end = Date.now() + patience(90_000); Date.now() < end && !site; await sleep(1000)) {
    const r = await it(['site', '--no-open'], { ms: 20_000 })
    if (r.code === 0 && r.json?.url) site = r.json.url
  }
  check('It starts, and gives the address that pairs a browser', site, served.slice(-600))
  // On Windows with a home of its own, as every other program of the run has
  browser = await chromium.launch(windows ? { env: { PATH: env.PATH, ...homeOnWindows(path.join(top, 'browser')) } } : {})
  const tab = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage()
  await tab.goto(site)
  const paired = await tab
    .locator('header.bar')
    .waitFor({ timeout: 30_000 })
    .then(
      () => true,
      () => false,
    )
  check('a browser is paired as the owner’s, and is a display the page can come up on', paired)
  const siteAt = new URL(site).origin

  // Codex's terminal is opened, and the person goes on without trusting any hook: the conversation
  // is open, and Codex runs none of It's hooks in it
  tui = terminal()
  const ready = await answered('Continue without trusting', /›3\.Continuewithouttrusting/)
  check('Codex’s terminal is ready for a prompt', ready, tui.plain().slice(-1500))
  // Windows's pseudo console can draw a prompt back only after about 700 ms, and an Enter that
  // comes before it may be taken as part of a paste. There, Enter waits until the words are
  // shown, for up to ten seconds, and a moment after it.
  const say = async (text, shown) => {
    const typedAt = tui.mark()
    tui.type(text)
    if (windows) {
      await tui.until(shown, 10_000, typedAt)
      await sleep(300)
    } else await sleep(700)
    tui.type('\r')
  }
  const HELLO = 'Say when you are there.'
  await say(HELLO, /Saywhenyouarethere/)
  const hello = await model.until((r) => r.newest.trim() === HELLO, 60_000)
  await tui.until(/•OK/, 30_000)
  await sleep(2000)
  check('in a conversation opened without trusting them, Codex runs none of It’s hooks', hello?.thread && !existsSync(hookSeen), JSON.stringify(hello))

  // Beside it, an app server with a conversation open in it, as T3 Code and Codex's desktop app each
  // run one: which of It's hooks, and of the person's own, Codex says it ran in a turn there
  running = await appServer()
  const begun = async () => (await running.request('thread/start', { cwd: work })).thread.id
  const ranIn = async (threadId) => {
    const from = running.notes.length
    const said = () => running.notes.slice(from).filter((n) => n.params?.threadId === threadId)
    await running.request('turn/start', { threadId, input: [{ type: 'text', text: 'Say when you are here.' }] })
    for (const end = Date.now() + 60_000; Date.now() < end && !said().some((n) => n.method === 'turn/completed'); ) await sleep(200)
    await sleep(500)
    return said()
      .filter((n) => n.method === 'hook/completed')
      .map((n) => `${n.params.run.source} ${n.params.run.eventName}`)
      .join()
  }
  const openThere = await begun()
  const ranBefore = await ranIn(openThere)
  check('nor in one opened in an app server, as T3 Code and Codex’s desktop app run one', ranBefore === '' && !existsSync(hookSeen), ranBefore)
  // Whether the conversation is in the server Codex's terminals share, or in the terminal's own
  const sharing = codexServers().some(({ command }) => command.includes('--listen') && !command.includes('stdio://'))
  if (ALONE.length) check('and Codex’s terminal holds that conversation itself', !sharing, JSON.stringify(codexServers()))

  // The person's own step on It's site, with that conversation left open: Codex on the Machines
  // page needs their approval, and what they press shows them what it is of
  await tab.goto(`${siteAt}/machines`)
  const row = tab.locator('li.row', { has: tab.locator('.row-name', { hasText: /^Codex/ }) })
  const dialog = tab.getByRole('dialog')
  const words = (locator, ms = 2000) => locator.innerText({ timeout: ms }).catch((err) => `(${err.message.split('\n')[0]})`)
  const review = async () => {
    const button = row.getByRole('button', { name: /^Review/ })
    await button.click({ timeout: 45_000 })
    await dialog.waitFor({ timeout: 5000 })
  }
  /** Approve is pressed, once the question takes a press. */
  const approve = async (ms = 10_000) => dialog.locator('button.primary:not([aria-disabled="true"])').click({ timeout: ms })
  const shownAs = async (pattern, ms) => {
    let now = ''
    for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
      now = await words(row)
      if (pattern.test(now)) return now
    }
    return `(never) ${now}`
  }
  const says = async () => {
    const server = await appServer()
    try {
      const all = (await server.request('hooks/list', { cwds: [work] })).data.flatMap((entry) => entry.hooks ?? [])
      const of = (list) => list.map((h) => h.trustStatus).join()
      return { its: of(all.filter((h) => h.pluginId === 'it-bridge@it')), theirs: of(all.filter((h) => h.pluginId !== 'it-bridge@it')) }
    } finally {
      await server.close()
    }
  }
  const NONE = JSON.stringify({ its: 'untrusted,untrusted,untrusted,untrusted', theirs: 'untrusted' })
  await review()
  const asks = await words(dialog)
  const commands = await dialog.locator('.approve-command').allInnerTexts()
  const told = (await it(['status'])).json?.machine
  check(
    'the Machines page shows what Codex asks to have approved: on which machine, the very command Codex lists, and when it runs',
    asks.includes(`Let Codex run It’s hooks on ${told?.name}?`) &&
      commands.length === 1 &&
      commands[0] === hooks[0]?.command &&
      ['When a conversation starts', 'When you send a message', 'After each tool its agent uses', 'When a turn ends'].every((when) => asks.includes(when)),
    JSON.stringify({ asks, commands, listed: hooks[0]?.command, name: told?.name }),
  )
  // A file of the plugin that Codex runs is changed while the person reads: what they were shown is
  // no longer what would run, and pressing Approve approves nothing
  const copies = path.join(codexHome, 'plugins', 'cache', 'it', 'it-bridge')
  const changedFile = path.join(copies, readdirSync(copies)[0], 'LICENSE.md')
  const whole = readFileSync(changedFile)
  await dialog.locator('button.primary:not([aria-disabled="true"])').waitFor({ timeout: 10_000 })
  writeFileSync(changedFile, `${whole}\nchanged by another program\n`)
  // Pressed at once, before the machine has looked again: a press that did not land is a failure here
  await approve(1500)
  // Said in red, as what became of an approval that was given, and not only of what waits
  const inRed = await row
    .locator('.approve[data-tone="bad"]', { hasText: 'is not as It wrote it' })
    .waitFor({ timeout: 60_000 })
    .then(
      () => true,
      () => false,
    )
  const afterChange = JSON.stringify(await says())
  check(
    'with the plugin Codex runs changed by another program, Approve is pressed and approves nothing, and the page says that it is not as It wrote it',
    inRed && afterChange === NONE && noted(readFileSync(settingsFile, 'utf8')).length === 0,
    JSON.stringify({ row: await words(row), afterChange }),
  )
  /** What the page says to do about it, done: `it setup` on that machine. Whether the hooks can then be looked at again. */
  const putRight = async () => {
    const r = await it(['setup', '--only', 'codex', '--no-service'], { ms: 300_000 })
    return (
      r.code === 0 &&
      (await row
        .getByRole('button', { name: /^Review/ })
        .waitFor({ timeout: 45_000 })
        .then(
          () => true,
          () => false,
        ))
    )
  }
  check(
    'which `it setup` puts right, as the page says, without approving anything',
    (await putRight()) && readFileSync(changedFile).equals(whole) && JSON.stringify(await says()) === NONE,
    await words(row),
  )
  // Changed in It's own folder as well, and taken from there by Codex's own command, the two are
  // the same, and neither is what It writes: it is not even offered
  const source = path.join(itHome, 'addons', 'codex', 'plugins', 'it-bridge', 'hooks', 'hooks.json')
  const written = readFileSync(source)
  writeFileSync(source, String(written).replaceAll(' hook codex', ' hook codex --changed'))
  await codex(['plugin', 'add', 'it-bridge@it'])
  const both = await itsHooks()
  const notOffered = await shownAs(/is not as It wrote it/, 60_000)
  check(
    'changed in It’s own folder too, so that Codex has just what is there, it is still not as It writes it, and there is nothing to press',
    both.every((h) => h.command.endsWith('--changed')) &&
      notOffered.includes('is not as It wrote it') &&
      (await row.getByRole('button', { name: /^Review/ }).count()) === 0,
    JSON.stringify({ commands: both.map((h) => h.command), notOffered }),
  )
  check(
    'and `it setup` puts both right as well',
    (await putRight()) && readFileSync(source).equals(written) && (await itsHooks()).every((h) => h.command === hooks[0].command),
    await words(row),
  )
  // One that the person switched off in Codex would not run though it were approved: the page says so
  const switchedOn = readFileSync(settingsFile, 'utf8')
  const stop = both.find((h) => h.eventName === 'stop').key
  await running.request('config/batchWrite', { edits: [{ keyPath: 'hooks.state', value: { [stop]: { enabled: false } }, mergeStrategy: 'upsert' }] })
  const oneOff = await shownAs(/One of the hooks of It’s is switched off in Codex there/, 60_000)
  // Also once the machine has looked at Codex again, which it does within seconds of its settings changing
  await sleep(8000)
  check(
    'with one of them switched off in Codex, the page says that it would not run though it were approved, and goes on saying so',
    !oneOff.startsWith('(never)') && (await words(row)).includes('is switched off in Codex there') && (await codexState())?.addon === 'needs_approval',
    JSON.stringify({ oneOff, now: await words(row), state: await codexState() }),
  )
  writeFileSync(settingsFile, switchedOn)
  // Approved one by one in Codex, and one left out: it is not said to be approved
  const some = Object.fromEntries((await itsHooks()).slice(1).map((h) => [h.key, { trusted_hash: h.currentHash }]))
  await running.request('config/batchWrite', { edits: [{ keyPath: 'hooks.state', value: some, mergeStrategy: 'upsert' }] })
  const partly = await codexState()
  check('with three of the four approved in Codex itself, It says that it still needs approval', partly?.addon === 'needs_approval', JSON.stringify(partly))
  writeFileSync(settingsFile, switchedOn)
  // As It wrote it again, it is looked at again, and approved
  const settingsBefore = readFileSync(settingsFile, 'utf8')
  await review()
  check('looking at them approves nothing', JSON.stringify(await says()) === NONE)
  await approve()
  const taken = await shownAs(/Approved\. New Codex conversations/, 60_000)
  const settingsAfter = readFileSync(settingsFile, 'utf8')
  check(
    'approved on the Machines page, Codex itself says It’s four hooks are trusted, and the person’s own hook is not',
    JSON.stringify(await says()) === JSON.stringify({ its: 'trusted,trusted,trusted,trusted', theirs: 'untrusted' }),
    JSON.stringify({ taken, says: await says() }),
  )
  check(
    'Codex noted in its settings just what it notes for “Trust all and continue” in its terminal, and nothing else there changed',
    JSON.stringify(noted(settingsAfter)) === JSON.stringify(byCodex) && without(settingsAfter).trim() === without(settingsBefore).trim(),
    JSON.stringify({ site: noted(settingsAfter), byCodex }),
  )
  check(
    sharing
      ? 'the page says that conversations open in a terminal took it up, and it status that the add-on is connected'
      : 'the page says that a conversation that was already open has to be opened again, and it status that the add-on is connected',
    (sharing ? /those open in a terminal do from their next step/ : /One that was already open does once you open it again/).test(taken) &&
      (await codexState())?.addon === 'connected',
    JSON.stringify({ sharing, taken, state: await codexState() }),
  )
  // What the page says of a conversation that no shared server holds is so: it goes on without the
  // hooks, and runs them once it is opened again
  if (!sharing) {
    const STILL = 'Say when you are still there.'
    await say(STILL, /Saywhenyouarestillthere/)
    const still = await model.until((r) => r.newest.trim() === STILL, 60_000)
    await sleep(3000)
    check('and until then Codex runs none of them in it', still?.thread === hello?.thread && !existsSync(hookSeen), JSON.stringify(still))
    await left()
    // Codex asks again as it starts, for the hook of the person's own, and it is again not approved
    tui = terminal(['resume', '--last'])
    await answered('Continue without trusting', /›3\.Continuewithouttrusting/)
    await sleep(2000)
  }

  // ---------------------------------------------------------------------------------------
  // 2. A click comes back into the conversation as a new turn
  await say(PROMPT, new RegExp(slug))
  const first = await model.until((r) => r.newest.trim() === PROMPT, 60_000)
  const thread = first?.thread
  check('the prompt reaches the stand-in model, in a conversation Codex names', first && thread, JSON.stringify(model.seen.slice(-3)))
  // Where a server is shared, nothing of Codex was started again since the approval: this is the conversation that was open all along
  check(
    `in the conversation that was open before the approval, Codex runs It’s hooks from its next turn, ${sharing ? 'with nothing started again' : 'once it is opened again'}`,
    thread === hello?.thread && existsSync(hookSeen),
    JSON.stringify({ thread, before: hello?.thread, ran: existsSync(hookSeen) }),
  )
  // The app server was running before the approval and was not told of it: a new conversation there runs them
  const [ranOpen, ranNew] = [await ranIn(openThere), await ranIn(await begun())]
  check(
    'in an app server that was running before the approval, a new conversation runs It’s hooks and not the person’s own, and one that was open goes on without',
    ranOpen === '' && ranNew === 'plugin sessionStart,plugin userPromptSubmit,plugin stop',
    JSON.stringify({ ranOpen, ranNew }),
  )
  await running.close()
  running = undefined
  const made = await model.until((r) => r.newest.trim() === PROMPT && r.answered?.say, 120_000)
  const printed = (made?.since ?? []).filter((item) => item?.type === 'function_call_output').map((item) => item.output)
  check(
    'Codex runs the `it create --open` the stand-in asked for, and gives back what it printed',
    /"version":\s*1\b/.test(printed.join('\n')),
    printed.join('\n').slice(0, 600),
  )
  const read = (await it(['read', slug])).json
  check(
    'the page is published, and remembers the Codex conversation that made it',
    read?.session?.harness === 'codex' && read?.session?.id === thread,
    JSON.stringify(read?.session ?? read),
  )
  const shown = await tab.waitForURL(`${siteAt}/p/${slug}`, { timeout: 30_000 }).then(
    () => true,
    () => false,
  )
  check('and comes up on the paired browser by itself', shown, tab.url())
  const frame = tab.frameLocator('.mount iframe')
  await frame.locator('#go').waitFor({ timeout: 30_000 })
  // Codex is idle again once its terminal shows the words the stand-in ended the turn with
  check('Codex’s terminal shows the stand-in’s answer, and the turn is over', await tui.until(/Thepageisup,andIwillwait/, 60_000), tui.plain().slice(-1500))
  await sleep(2000)
  const before = model.seen.length
  await frame.locator('#go').click()
  const clicked = await model.until((r) => r.n > before && r.newest.startsWith('[It]'), 90_000)
  const newestAction = (await it(['read', slug])).json?.recentActions?.[0]
  const action = newestAction ? await handed(newestAction.id, 30_000) : undefined
  check(
    'the click comes back to the stand-in as a new turn, whose newest message from the person is It’s mark, [It]',
    clicked?.newest === '[It]' && clicked.outputs === 0,
    JSON.stringify({ newest: clicked?.newest, since: clicked?.since }),
  )
  check(
    'and It’s own hook adds to that turn the click’s line, which begins [It] and ends with that click’s [action id]',
    clicked && action?.id && clickOf(clicked) === action.id,
    JSON.stringify({ since: clicked?.since, action }),
  )
  check('in the same conversation that made the page', clicked?.thread === thread, JSON.stringify({ clicked: clicked?.thread, thread }))
  // Codex says what started each turn, in the metadata it sends the model with it
  check(
    'handed to that conversation through Codex’s own queue, as It records and as Codex says it started the turn',
    action?.delivery === 'handed_off' && action?.route === 'queue' && clicked?.trigger === 'queue',
    JSON.stringify({ action, trigger: clicked?.trigger }),
  )
  const patched = await model.until((r) => r.n > before && r.newest === clicked?.newest && r.outputs > 0, 60_000)
  const state = (await it(['state', slug])).json
  check(
    'Codex runs the `it patch` the stand-in answered with, and the page’s state shows it',
    patched && state?.state?.answered === action?.id && state?.state?.note === NOTE,
    JSON.stringify(state),
  )

  // ---------------------------------------------------------------------------------------
  // 3. A click on a page whose conversation is closed. Codex's terminal is left as a person
  // leaves it, and its background server, which keeps a conversation open after the terminal
  // is gone, is stopped: then no Codex has the conversation open
  check('and Codex’s terminal shows the turn the click started, to its end', await tui.until(/Answeredonthepage/, 60_000), tui.plain().slice(-1500))
  // A hook that Codex could not run is said in its terminal, at every event, as "Hook failed"
  // and "hook exited with code 1": as on Windows where It's folder had a space in its path
  const failed = /Hook\s*failed|hook\s*exited\s*with\s*code/i.exec(tui.plain())
  check(
    'and Codex’s terminal never says that one of It’s hooks failed',
    !failed,
    tui.plain().slice(Math.max(0, (failed?.index ?? 0) - 300), (failed?.index ?? 0) + 300),
  )
  // A turn the person starts: the bar above the page says that Codex is working for as long as it
  // runs, though nothing was done on the page, and says so no more once it has ended. One the
  // person interrupts with Escape runs no hook to say so, and Codex stays open with the
  // conversation: it is over all the same, as Codex's own file of the conversation says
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
  const ask = async (text) => {
    await sleep(1000)
    await say(text, new RegExp(text.replace(/[ .]/g, '')))
  }
  await ask('Work on this for a while.')
  const whileItRuns = await barSays('Codex is working', patience(30_000))
  check(
    'while a turn the person started runs, the bar above the page says that Codex is working, and offers no Stop',
    whileItRuns === 'Codex is working' && (await tab.locator('.page-nav button[aria-label="Stop Codex"]').count()) === 0,
    JSON.stringify({ whileItRuns }),
  )
  const ran = await tui.until(/Doneworking/, 60_000)
  const afterIt = await barSays(null, patience(15_000))
  check('and once that turn has ended, it says so no more', ran && afterIt === null, JSON.stringify({ ran, afterIt }))
  await ask('Work on this until you are stopped.')
  const longOne = await barSays('Codex is working', patience(30_000))
  await sleep(3000)
  tui.type('\x1b')
  const stoppedAt = Date.now()
  const afterStop = await barSays(null, patience(20_000))
  check(
    'a turn the person interrupts in Codex’s terminal is said to be over within a few seconds, though no hook says so and Codex stays open',
    longOne === 'Codex is working' && afterStop === null,
    JSON.stringify({ longOne, afterStop, after: Date.now() - stoppedAt }),
  )

  await sleep(2000)
  await left()
  const stopping = await stopCodexServer()
  const anyCodex = ours('CODEX_HOME').filter(({ command }) => command.slice(0, 2).some((word) => /(^|[\\/])codex(\.exe|\.js)?"?$/i.test(word)))
  check(
    // Codex's own `app-server daemon stop` is what stops the server, the process that listens.
    // It leaves the updater beside it running, which the run then ends itself
    'Codex’s terminal is left and Codex’s own command stops its background server, so that no Codex has the conversation open',
    tui.child.exitCode !== null && !stopping.after.some(({ command }) => command.includes('--listen')) && stopping.forced.length === 0 && anyCodex.length === 0,
    JSON.stringify({ terminal: tui.child.exitCode, afterStop: stopping.after, forced: stopping.forced, anyCodex }),
  )
  await sleep(2000)
  const beforeWake = model.seen.length
  await frame.locator('#go').click()
  const woken = await model.until((r) => r.n > beforeWake && r.newest.startsWith('[It]'), 120_000)
  const latest = (await it(['read', slug])).json?.recentActions?.[0]
  const second = latest && latest.id !== action?.id ? await handed(latest.id, 60_000) : latest
  check(
    'with Codex closed, a click reopens the conversation through the real Codex, which asks the stand-in with the click’s line in the person’s message',
    woken?.newest.startsWith('[It]') && second?.id && second.id !== action?.id && clickOf({ newest: woken.newest, since: [] }) === second.id,
    JSON.stringify({ woken: woken?.newest, second }),
  )
  check('in the same conversation', woken?.thread === thread, JSON.stringify({ woken: woken?.thread, thread }))
  // The click's turn in the open conversation came from Codex's queue, and this one from a
  // `codex exec` run, which nothing but It's reopening started
  check(
    'and Codex says a `codex exec` run started that turn',
    woken?.trigger === 'exec' && clicked?.trigger === 'queue',
    JSON.stringify({ woken: woken?.trigger, clicked: clicked?.trigger, first: first?.trigger }),
  )
  check('It records the click as handed to that conversation', second?.delivery === 'handed_off', JSON.stringify(second))
  const wokePatched = await model.until((r) => r.n > beforeWake && r.newest === woken?.newest && r.outputs > 0, 90_000)
  const after = (await it(['state', slug])).json
  check(
    'and Codex, reopened, runs the `it patch` the stand-in answered with',
    wokePatched && after?.state?.answered === second?.id && after?.state?.note === NOTE,
    JSON.stringify(after),
  )
  // It reopens Codex under Codex's automatic reviewer: a command that It's rule does not let
  // through and that asks to run outside the sandbox goes to the reviewer, which here is the
  // stand-in and allows it, and Codex then runs it. What a real reviewer would decide is not tried
  const askedOutside = await model.until((r) => r.n > beforeWake && r.answered?.escalate, 60_000)
  const reviewed = await model.until((r) => r.n > (askedOutside?.n ?? Number.POSITIVE_INFINITY) && r.review, 60_000)
  const ranOutside = await model.until((r) => r.n > (askedOutside?.n ?? Number.POSITIVE_INFINITY) && !r.review && r.outputs >= 2, 60_000)
  check(
    'and a command outside It’s rule, asked outside the sandbox, goes to Codex’s automatic reviewer, and runs once it allows it',
    askedOutside && reviewed && ranOutside && existsSync(outside) && readFileSync(outside, 'utf8').trim() === 'reviewed',
    JSON.stringify({ askedOutside: askedOutside?.answered, reviewed: reviewed?.n, ranOutside: ranOutside?.n, written: existsSync(outside) }),
  )
  writeFileSync(path.join(logs, 'runs.txt'), (await it(['runs'])).out)

  check('and in all of this Codex never ran the hook of the person’s own, which nobody approved', !existsSync(theirs))

  // 4. Full access in Codex's own window says nothing of a conversation that It reopens, which
  // runs in the mode chosen for Codex under Machines: Approve for me where nothing was chosen,
  // or Ask for approval where this Codex has no reviewer
  const codexSettings = readFileSync(path.join(codexHome, 'config.toml'), 'utf8')
  if (!/^sandbox_mode\s*=/m.test(codexSettings))
    writeFileSync(
      path.join(codexHome, 'config.toml'),
      codexSettings.replace('check_for_update_on_startup = false\n', (line) => `${line}sandbox_mode = "danger-full-access"\n`),
    )
  // A rules file of the person's own, which setup leaves as it is, without the rule that lets `it` out
  writeFileSync(path.join(codexHome, 'rules', 'it.rules'), '# My own rules.\nprefix_rule(pattern=["git", "status"], decision="allow")\n')
  const again = await it(['setup', '--only', 'codex', '--no-service'], { ms: 300_000 })
  writeFileSync(path.join(logs, 'setup-again.txt'), `${again.out}\n${again.err}`)
  const reopenedSaid =
    /Auto-wake is on for Codex, and a conversation that It reopens runs in (Approve for me|Ask for approval), the mode chosen for Codex/.test(again.err)
  check(
    windows
      ? 'with full access in Codex’s own settings and no rule for `it`, setup says that a conversation It reopens on Windows reaches It only through the rule'
      : 'with full access in Codex’s own settings and no rule for `it`, setup says nothing of a reopened conversation here, where its sandbox is given what `it` needs',
    again.code === 0 &&
      reopenedSaid === windows &&
      (windows ? again.err.includes('prefix_rule(pattern=["it"], decision="allow")') : true) &&
      // Said once, where connecting Codex says it, and not again among what is left to do
      (again.err.match(/your rules file was left unchanged/g) ?? []).length === 1,
    again.err || again.out,
  )
  // Codex's own commands, which setup runs, leave Codex asking the internet about its plugins for
  // a while after they have ended. That is waited for, so that the run ends with nothing of its own left
  for (const until = Date.now() + 60_000; Date.now() < until && ours().some(isGit); ) await sleep(1000)
} catch (err) {
  check(`the run finished (${err.message})`, false, err.stack)
} finally {
  if (tui) await stopped(tui.child, 5000)
  await running?.close().catch(() => {})
  await stopCodexServer().catch(() => {})
  await browser?.close().catch(() => {})
  // On Windows, which has no signal to ask with, It's service is asked to stop by the file it
  // looks for in its folder, and waited for; SIGTERM there would end it before it stops its backend
  if (windows && serve && serve.exitCode === null) {
    const exited = new Promise((r) => serve.once('close', r))
    writeFileSync(path.join(itHome, 'service.stop'), '')
    await Promise.race([exited, sleep(60_000)])
  }
  await stopped(serve, 60_000)
  await model.close()
  // Everything the run started has been asked to stop and waited for. Anything that was given
  // this run's It folder and does not go by itself is a fault: it is said, and ended. Codex's own
  // git is no fault of It's, and is only ended
  await ended(ours().filter(isGit))
  const left = await goneByItself(() => ours().filter((p) => !isGit(p)))
  check('nothing the run started is left running', left.length === 0, JSON.stringify(left))
  await ended(left)
  writeFileSync(path.join(logs, 'model.json'), JSON.stringify({ seen: model.seen, others: model.others }, null, 1))
  if (tui) writeFileSync(path.join(logs, 'terminal.txt'), tui.plain())
  // What the run wrote down is copied where IT_E2E_CODEX_LOGS says, for CI to keep: what setup
  // printed, every request the stand-in model was sent and what it answered, and what Codex's
  // terminal showed. None of it holds a credential: the model's key is a made-up one, and the
  // address that pairs a browser is never written down.
  if (process.env.IT_E2E_CODEX_LOGS) cpSync(logs, process.env.IT_E2E_CODEX_LOGS, { recursive: true })
  if (process.env.IT_E2E_KEEP) console.log(`\nKept: ${top}`)
  else
    try {
      // Windows lets go of a file a little after the program that had it open has ended
      rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
    } catch (err) {
      console.log(`\nThe run's own folder could not be taken away, which says nothing of It: ${err.message}`)
    }
}
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length} of ${results.length} passed`)
process.exit(failed.length ? 1 : 0)
