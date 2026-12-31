// The commands as a person or an agent runs them. Each test starts the program itself, built
// from the source as it stands, in folders of its own, with a stand-in for the backend where a
// command talks to one. Nothing here reaches a real backend, a real agent app, a real
// background service or the person's own folders: the program is given a home, a PATH and an
// It folder that hold only what the test put there.
import { execFile, execFileSync, spawn } from 'node:child_process'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { behindMark, LIMITS, MARK, PORTS, TAKES, UPLOAD, WHEN } from '@it/protocol'

// What setup says last to an agent, as the program has it: said here in the program's own words, so that a change of them is a change here
const AFTER_SETUP =
  'If you are an agent installing It for someone, one step of the install guide comes after this one: run `it tour` and do what it prints. The tour is part of the install the person asked you for, and how they see what It is for: do not leave it out unless they tell you to. It has you put a first page up for the person, then run `it site`, which opens that page in a browser on this computer where it can, and give them the link it prints. If you read a summary of the guide and not the guide itself, read it whole now, with `curl -fsSL https://itcan.do/install.md`, and go on from its step 3.'

/** What setup says Pi's user is to do once Pi is connected, as the program has it. */
const PI_NOTE = 'Pi: If Pi is open, restart it or run /reload in it: it reads its extensions when it starts.'
/** What setup says last to an agent where something is left for the person to do: the words, whole, in the step that gives the pairing link. */
const AFTER_SETUP_TELLING = (words: string) =>
  `If you are an agent installing It for someone, one step of the install guide comes after this one: run \`it tour\` and do what it prints. The tour is part of the install the person asked you for, and how they see what It is for: do not leave it out unless they tell you to. It has you put a first page up for the person, then run \`it site\`, which opens that page in a browser on this computer where it can, and write them one message that gives them the link it prints and tells them ${words} What showing that page printed under \`arrives\` says whether to end your turn then or to wait. If you read a summary of the guide and not the guide itself, read it whole now, with \`curl -fsSL https://itcan.do/install.md\`, and go on from its step 3.`

import { build } from 'esbuild'
import { exportJWK, generateKeyPair } from 'jose'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { BOOLEAN } from './src/args'
import { CODEX_RESTART, itForAgent, PI_RELOAD, refusedForAgent, reloadLine, T3_CODEX, t3ClaudeLine, tellWordForWord } from './src/arrives'
import { noScreen } from './src/browser'
import { codexRulesIn, decided } from './src/codex-rules'
import { CODEX_RULES } from './src/codex-settings'
import { INSTALLATION, INSTALLATION_FILE } from './src/installation'
import { VERSION } from './src/lib'
import { aloneAt } from './src/serve/backend'
import { instanceName } from './src/serve/config'
import { afterHermes } from './src/setup'
import { GUIDE } from './src/tour'
import { bases, holdBase } from './test-ports'
import { standInZsh, zsh } from './test-zsh'

/**
 * Whether the machine the tests run on is one where It never opens a browser, whatever a test
 * names: a container or WSL, which It tells by files and the kernel that a test cannot stand in
 * for. The tests that see a browser opened are left out there.
 */
const screenless =
  noScreen({ platform: process.platform, env: { DISPLAY: ':0', IT_BROWSER_OPENER: '["stand-in"]' }, exists: existsSync, release: os.release() }) !== null

// Every test here starts the program, and some start it a dozen times over. Each is given the
// time that takes on a machine that is busy with other things as well.
vi.setConfig({ testTimeout: 30_000 })

let scratch: string
let program: string
beforeAll(async () => {
  // Short names: a connector's socket goes in these folders, and a socket's path can only be so long
  scratch = mkdtempSync(path.join(os.tmpdir(), 'it-cmd-'))
  program = path.join(scratch, 'it.mjs')
  // Bundled the way `build.mjs` bundles it, into a folder that is thrown away afterwards
  await build({
    entryPoints: [path.join(__dirname, 'src/main.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile: program,
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    loader: { '.md': 'text', '.txt': 'text' },
    logLevel: 'silent',
  })
})
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

/**
 * What each system's own command says of a service that is running, when it is asked how the
 * service is: systemd says that it is active, and launchd that its state is running. A stand-in
 * for the system's commands answers as the real one of each does, and a test holds what the
 * system it runs on says.
 */
const RUNS = process.platform === 'linux' ? 'active' : 'running'
/** The answers of a stand-in for the system's commands that has the service registered and running: systemd's to `is-active` and `is-enabled`, and launchd's to `print`. */
const SAYS_IT_RUNS =
  '*" is-active "*) echo active ;; *" is-enabled "*) echo enabled ;; *" bootout "*) printf off > "$0.state" ;; *" bootstrap "*) printf on > "$0.state" ;; *" print "*) state=on; [ ! -f "$0.state" ] || read -r state < "$0.state"; [ "$state" != off ] || exit 113; echo "state = running" ;;'
/** The base ports a test here takes when it has something listen where It would: each from a block of this file's own, and held until the test gives it back. */
// Keep absent-site probes below Linux's ephemeral ports, which other connections can take after a block is checked.
const ports = bases(27_000, 20)
/** The port the site is said to be at, on a machine that has It's settings. Nothing listens there. */
const SITE_PORT = 21000
const SITE = `http://localhost:${SITE_PORT}`
/**
 * A person's home with nothing in it, an It folder inside it, and a folder of commands that is
 * all the program can find. With `here`, the folder holds It's settings as the machine It runs
 * on does. They are read only for the port: the backend each test talks to is a stand-in.
 */
function machine(enrolled = true, here = false) {
  const home = mkdtempSync(path.join(scratch, 'h-'))
  const it = path.join(home, '.it')
  const bin = path.join(home, 'commands')
  mkdirSync(it)
  mkdirSync(bin)
  if (enrolled || here) writeFileSync(path.join(it, INSTALLATION_FILE), INSTALLATION)
  if (enrolled) writeFileSync(path.join(it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'test', key: {} }))
  if (here) writeFileSync(path.join(it, 'service.json'), JSON.stringify({ port: SITE_PORT }))
  return { home, it, bin }
}

/** The machine's system answers when asked, and knows of no service of It's. Whether the machine the tests run on has a systemd that can be reached is not what is being tried. */
const systemAnswers = (m: { bin: string }) => {
  for (const name of ['systemctl', 'loginctl', 'launchctl']) {
    writeFileSync(path.join(m.bin, name), `#!/bin/sh\ncase " $* " in *" show-environment "*) exit 0 ;; esac\nexit 1\n`)
    chmodSync(path.join(m.bin, name), 0o755)
  }
}

/** What is said of the background service inside WSL, where Windows stops the Linux it runs in with its last window. */
const WSL_SAID = (name: string) =>
  `This Linux runs in WSL, and Windows stops it, and It with it, within a minute of its last window closing. Keep one ${name} window open while you use It: opening one again brings It back.`

interface Ran {
  code: number | null
  /** The signal that ended the command, where one did. */
  signal: string | null
  out: string
  err: string
}
/** How a command ended, for a test that found nothing where it looked for the command's answer. */
const ended = (ran: Ran) =>
  `it ended with ${ran.code}${ran.signal ? `, by ${ran.signal}` : ''}, having printed ${ran.out.length} bytes and said ${ran.err.length ? JSON.stringify(ran.err.slice(-400)) : 'nothing'}`
/**
 * What a command printed, read as the JSON it is. A command that printed nothing is said to have,
 * with how it ended: a reader that was given nothing says only that nothing is no JSON.
 */
function printed(ran: Ran): any {
  if (!ran.out.trim()) throw new Error(`The command printed nothing: ${ended(ran)}.`)
  return JSON.parse(ran.out)
}
/** An error as one line, with what to do about it after what it is. */
const inWords = (said: { message: string; hint?: string }) => [said.message, said.hint].filter(Boolean).join(' ')
/** The error a command ended by saying, which is the last line of what it said. One that said nothing is said to have, with how it ended. */
function error(ran: Ran): { code: string; message: string; hint?: string } {
  const last = ran.err.trim().split('\n').pop() ?? ''
  if (!last) throw new Error(`The command said nothing: ${ended(ran)}.`)
  return JSON.parse(last).error
}
/**
 * The standalone program runs under Bun, which does some things its own way: how it says that a
 * connection was refused, when what was written leaves the process, and what it sends through a
 * proxy. Where Bun is on this machine, a test of one of those runs the same program under it.
 */
const bun = (process.env.PATH ?? '')
  .split(path.delimiter)
  .map((dir) => path.join(dir, process.platform === 'win32' ? 'bun.exe' : 'bun'))
  .find((file) => existsSync(file))
const RUNTIMES: [name: string, runtime: string | undefined][] = [
  ['Node', process.execPath],
  ['Bun', bun],
]
/**
 * Runs the program with only the environment given here: nothing of whoever runs the tests
 * reaches it. `before` is what the runtime itself is told ahead of the program, for a test that
 * has something loaded into the runtime first.
 */
function run(
  m: { home: string; it: string; bin: string },
  args: string[],
  env: Record<string, string> = {},
  runtime = process.execPath,
  before: string[] = [],
  input = '',
): Promise<Ran> {
  return new Promise((resolve) => {
    const child = execFile(
      runtime,
      [...before, program, ...args],
      { cwd: m.home, env: { PATH: m.bin, HOME: m.home, IT_HOME: m.it, IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage', ...env }, timeout: 60_000 },
      (err, out, stderr) =>
        resolve({
          code: err ? ((err as { code?: number }).code ?? null) : 0,
          signal: (err as { signal?: string } | null)?.signal ?? null,
          out: String(out),
          err: String(stderr),
        }),
    )
    child.stdin?.end(input)
  })
}

/** What the command that made a page tells its agent, beside the page: to give the person the page's address in the chat. */
const TELL = 'Give the user this url in the chat, in one short line that says what is on the page.'
/** What `it create` and `it update` say of a page they published without --open, which no display shows. */
const UNSHOWN = (id: string) =>
  `The page is published and not shown on any display, because --open was not given. Run \`it open ${id}\` to show it, or add --open when you publish.`

interface Asked {
  path: string
  args: Record<string, unknown>
}
/** What the stand-in backend answers with for a call that failed and was not refused by It's own code. */
const SERVER_ERROR = Symbol.for('server-error')
/** What the stand-in backend answers with when it refuses a call, as the backend's own code refuses one. */
class Refusal {
  constructor(readonly data: { code: string; message: string }) {}
}
/**
 * Something that answers as the backend does, on this machine. `answer` says what each function
 * returns; whatever it does not name returns nothing. The program is pointed at it, and is
 * given a token so that it never has to prove who it is. One that asks for a token all the same
 * is given one, unless the test puts another answer in `token.answer`. `joined` holds what
 * machines asking to join sent, and `join` says what each is answered. `uploads` holds where
 * each file of a page was sent, and how many bytes of it arrived, and `live` each live
 * connection that was asked for, which is then closed: that it was asked for here is all a test
 * needs of it.
 */
async function backend(
  m: { it: string },
  answer: (asked: Asked) => unknown = () => null,
  join: (sent: Record<string, unknown>) => [status: number, body: unknown] = () => [200, { machine: 'machine-2' }],
) {
  const asked: Asked[] = []
  const joined: Record<string, unknown>[] = []
  const uploads: { path: string; bytes: number; offset?: number }[] = []
  /** What the door answers an upload: a status, or a status and what it says beside it. */
  const upload: { answer: (sent: { path: string; bytes: number; offset?: number }) => number | [number, unknown] | Promise<number | [number, unknown]> } = {
    answer: () => 200,
  }
  /** What the door answers a machine that reads a file an action carried: by the path and the grant it is asked with, and the part of it asked for. */
  /** `cutAfter`: how many bytes of the body are sent before the connection is dropped, as a phone's or a laptop's drops. */
  const download: {
    asked: { path: string; grant: string; range?: string }[]
    answer: (path: string, grant: string, range?: string) => [status: number, body: Buffer, cutAfter?: number, headers?: Record<string, string>]
  } = {
    asked: [],
    answer: () => [404, Buffer.alloc(0)],
  }
  const live: string[] = []
  const token = { asked: 0, answer: (): [status: number, body: unknown] => [200, { token: 'a-token', expires_in: 300 }] }
  /** What it says at `/cli/config`, and how often it was asked. Unless a test says otherwise, it names no later form of a call, as a backend of an earlier version does. */
  const config = { asked: 0, answer: (): Record<string, unknown> => ({ protocol: 1, issuer: 'http://127.0.0.1:23001' }) }
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req
      .on('data', (c: Buffer) => chunks.push(c))
      .on('end', async () => {
        const json = (value: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
        if (req.method === 'GET' && req.url === '/cli/config') {
          config.asked++
          return json(config.answer())
        }
        // Asked how it is, it says that it is It, as the backend does
        if (req.method === 'GET' && req.url === '/health') return json({ ok: true, it: true })
        if (req.method === 'POST' && req.url === '/bridge/token') {
          token.asked++
          const [status, body] = token.answer()
          return typeof body === 'string' ? res.writeHead(status, { 'content-type': 'application/json' }).end(body) : json(body, status)
        }
        if (req.method === 'PUT') {
          const offset = req.headers['x-it-offset'] === undefined ? undefined : Number(req.headers['x-it-offset'])
          const sent = { path: req.url ?? '', bytes: Buffer.concat(chunks).length, ...(offset === undefined ? {} : { offset }) }
          uploads.push(sent)
          const said = await upload.answer(sent)
          return Array.isArray(said) ? json(said[1], said[0]) : json({}, said)
        }
        if (req.method === 'GET' && req.url?.startsWith('/download/')) {
          const grant = (req.headers.authorization ?? '').replace(/^Bearer /, '')
          const range = req.headers.range
          download.asked.push({ path: req.url, grant, ...(range === undefined ? {} : { range }) })
          const [status, body, cutAfter, headers] = download.answer(req.url, grant, range)
          res.writeHead(status, { 'content-type': 'application/octet-stream', 'content-length': body.length, ...headers })
          if (cutAfter === undefined) return res.end(body)
          res.write(body.subarray(0, cutAfter))
          return setTimeout(() => req.socket.destroy(), 50)
        }
        if (req.method === 'POST' && req.url === '/bridge/enroll') {
          const sent = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
          joined.push(sent)
          const [status, body] = join(sent)
          return json(body, status)
        }
        const call = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { path: string; args: [Record<string, unknown>] }
        const one = { path: call.path, args: call.args?.[0] ?? {} }
        asked.push(one)
        const said = await answer(one)
        if (said === Symbol.for('backend-unreachable')) return json({ error: 'backend_unreachable' }, 502)
        if (said === Symbol.for('drop-answer')) {
          req.socket.destroy()
          return
        }
        if (said instanceof Refusal) return json({ status: 'error', errorMessage: 'refused', errorData: said.data, logLines: [] })
        // A call that failed for any reason but a refusal of It's own, a call whose arguments are not of the shape the
        // function takes among them, as the backend program answers it: it keeps why from its callers, and says this alone
        if (said === SERVER_ERROR) return json({ status: 'error', errorMessage: '[Request ID: 5f3c0a9e1b2d4c6a] Server Error', logLines: [] }, 560)
        json({ status: 'success', value: said ?? null, logLines: [] })
      })
  })
  server.on('upgrade', (req, socket) => {
    live.push(req.url ?? '')
    socket.on('error', () => {}).destroy()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  writeFileSync(path.join(m.it, 'token.json'), JSON.stringify({ token: 'a-token', exp: Math.floor(Date.now() / 1000) + 3600, machine: 'machine-1', site: url }))
  return {
    url,
    asked,
    joined,
    uploads,
    upload,
    download,
    live,
    token,
    config,
    env: { IT_URL: url, IT_SITE_URL: url },
    close: () =>
      new Promise<void>((r) => {
        server.close(() => r())
        server.closeAllConnections()
      }),
  }
}

/**
 * Something that stands in for Pi on this machine: it says a version It can connect to, keeps
 * what it was told to install in a file, lists that, and notes every word it was run with.
 */
const pi = (m: { home: string; bin: string }) => {
  writeFileSync(
    path.join(m.bin, 'pi'),
    [
      '#!/bin/sh',
      'PATH=/bin:/usr/bin',
      'echo "$*" >> "$HOME/pi-was-run"',
      'case "$1" in',
      '  --version) echo 0.82.0 ;;',
      '  install) echo "$2" > "$HOME/pi-has" ;;',
      '  remove) rm -f "$HOME/pi-has" ;;',
      '  list) [ -f "$HOME/pi-has" ] && cat "$HOME/pi-has" ;;',
      'esac',
      'exit 0',
      '',
    ].join('\n'),
  )
  chmodSync(path.join(m.bin, 'pi'), 0o755)
  return () => (existsSync(path.join(m.home, 'pi-was-run')) ? readFileSync(path.join(m.home, 'pi-was-run'), 'utf8').trim().split('\n') : [])
}

/** A stand-in for Hermes's own command, at a version: it lists It's plugin once its files are in Hermes's folder, as enabled once it was told to enable it. */
const hermes = (m: { bin: string }, version: string) =>
  writeFileSync(
    path.join(m.bin, 'hermes'),
    [
      '#!/bin/sh',
      'PATH=/bin:/usr/bin',
      'folder="$HOME/.hermes"',
      'case "$*" in',
      `  --version) echo "Hermes Agent v${version}" ;;`,
      '  "plugins enable it-bridge") : > "$HOME/hermes-on" ;;',
      '  "plugins disable it-bridge") rm -f "$HOME/hermes-on" ;;',
      '  "plugins list --json --no-bundled")',
      '    if [ ! -f "$folder/plugins/it-bridge/plugin.yaml" ]; then echo "[]"',
      '    elif [ -f "$HOME/hermes-on" ]; then echo \'[{"name":"it-bridge","status":"enabled"}]\'',
      '    else echo \'[{"name":"it-bridge","status":"disabled"}]\'; fi ;;',
      'esac',
      'exit 0',
      '',
    ].join('\n'),
    { mode: 0o755 },
  )

/**
 * It's program as a command that the program gives an agent names it, on a machine of a test's:
 * `it`, and on Windows its whole path in that machine's It folder or `it.exe` (`itForAgent`).
 */
const itOn = (m: { it: string }): string => {
  const was = process.env.IT_HOME
  process.env.IT_HOME = m.it
  try {
    return itForAgent()
  } finally {
    if (was === undefined) delete process.env.IT_HOME
    else process.env.IT_HOME = was
  }
}

/** Python, where it is on this machine: it gives a command a terminal to print to, which is how a person reads one. */
const python = (process.env.PATH ?? '')
  .split(path.delimiter)
  .map((dir) => path.join(dir, 'python3'))
  .find((file) => existsSync(file))
const AT_A_TERMINAL = `
import os, pty, sys
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
shown = b''
while True:
    try:
        piece = os.read(fd, 65536)
    except OSError:
        break
    if not piece:
        break
    shown += piece
status = os.waitpid(pid, 0)[1]
sys.stdout.buffer.write(shown)
sys.exit(os.waitstatus_to_exitcode(status))
`
/**
 * Says how a text that was shown differs from the one that was expected: the length of each,
 * where they first differ, and a little of each from there, so that a failure says whether the
 * text was cut short or changed.
 */
function howTheyDiffer(shown: string, expected: string): string {
  let at = 0
  while (at < shown.length && at < expected.length && shown[at] === expected[at]) at++
  const from = Math.max(0, at - 40)
  return [
    `${shown.length} characters were shown and ${expected.length} were expected, and they first differ at ${at}`,
    `shown from ${from}: ${JSON.stringify(shown.slice(from, at + 80))}`,
    `expected from ${from}: ${JSON.stringify(expected.slice(from, at + 80))}`,
  ].join('; ')
}
/**
 * Runs the program at a terminal of its own, with nobody typing, and gives everything it showed
 * there, as a person would read it: what it printed and what it said along the way, in the
 * order they came. Usage reporting is off, so that the line a first command at a terminal says
 * of it is not among them. A terminal ends each line it shows with a carriage return before the
 * new line, and on macOS it puts a second one there now and then, where its queue filled as it
 * wrote the first: a person sees one line end however many there are, and so does this.
 */
function atTerminal(m: { home: string; it: string; bin: string }, args: string[], env: Record<string, string> = {}, runtime = process.execPath) {
  return new Promise<{ code: number | null; shown: string }>((resolve) => {
    const child = execFile(
      python!,
      ['-c', AT_A_TERMINAL, runtime, program, ...args],
      { cwd: m.home, env: { PATH: m.bin, HOME: m.home, IT_HOME: m.it, IT_TELEMETRY_ENABLED: 'false', ...env }, timeout: 60_000 },
      (err, out) => resolve({ code: err ? ((err as { code?: number }).code ?? null) : 0, shown: String(out).replace(/\r+\n/g, '\n') }),
    )
    child.stdin?.end()
  })
}

const LED_AT_A_TERMINAL = `
import json, os, pty, select, sys, time
presses = json.loads(sys.argv[1])
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[2], sys.argv[2:])
shown = b''
due = None
while True:
    if due is None and presses and presses[0][0].encode() in shown:
        due = time.time() + presses.pop(0)[1]
    if due is not None and time.time() >= due:
        os.write(fd, b'\\r')
        due = None
    if not select.select([fd], [], [], 0.05)[0]:
        continue
    try:
        piece = os.read(fd, 65536)
    except OSError:
        break
    if not piece:
        break
    shown += piece
status = os.waitpid(pid, 0)[1]
sys.stdout.buffer.write(shown)
sys.exit(os.waitstatus_to_exitcode(status))
`
/**
 * `it setup` as a person leads it at a terminal, on a machine whose own It is running: `answer`
 * says what that It returns for each function. Enter is pressed once for each of `presses`, that
 * many seconds after its words were first shown. Gives what was shown, in plain text.
 */
async function ledSetup(
  m: { home: string; it: string; bin: string },
  args: string[],
  answer: (asked: Asked) => unknown,
  presses: [words: string, seconds: number][] = [],
  before: string[] = [],
) {
  const held = await holdBase(58_000, 10)
  const servers = await Promise.all(
    [0, PORTS.backendApi, PORTS.backendSite].map(
      (offset) =>
        new Promise<http.Server>((resolve) => {
          const server = http.createServer((req, res) => {
            const chunks: Buffer[] = []
            req
              .on('data', (c: Buffer) => chunks.push(c))
              .on('end', () => {
                const json = (value: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value))
                if (req.url === '/health') return json({ ok: true, it: true })
                const call = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { path?: string; args?: [Record<string, unknown>] }
                // This machine is known to it, so that setup does not enrol it again
                const value = call.path === 'bridge:machine' ? {} : (answer({ path: call.path ?? '', args: call.args?.[0] ?? {} }) ?? null)
                json({ status: 'success', value, logLines: [] })
              })
          })
          server.listen(held.base + offset, '127.0.0.1', () => resolve(server))
        }),
    ),
  )
  const site = `http://127.0.0.1:${held.base + PORTS.backendSite}`
  writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'test', key: { d: 'made-up' } }))
  writeFileSync(path.join(m.it, 'token.json'), JSON.stringify({ token: 'a-token', exp: Math.floor(Date.now() / 1000) + 3600, machine: 'machine-1', site }))
  writeFileSync(
    path.join(m.it, 'service.json'),
    JSON.stringify({ port: held.base, network: false, instanceSecret: 'a'.repeat(64), adminKey: 'it-000000000000|made-up', sessionSecret: 'made-up' }),
  )
  // Named so that none is fetched. It is never run: the It that answers is running already
  // `CI` keeps a browser from being opened, and leaves this computer alone as what setup offers first, whatever network the tests run on
  const env = { IT_BACKEND_BIN: process.execPath, IT_HARNESSES: 'pi', IT_TELEMETRY_ENABLED: 'false', NO_COLOR: '1', CI: '1' }
  try {
    return await new Promise<{ code: number | null; shown: string }>((resolve) => {
      const child = execFile(
        python!,
        ['-c', LED_AT_A_TERMINAL, JSON.stringify(presses), process.execPath, ...before, program, 'setup', ...args],
        { cwd: m.home, env: { PATH: m.bin, HOME: m.home, IT_HOME: m.it, ...env }, timeout: 60_000 },
        (err, out) => resolve({ code: err ? ((err as { code?: number }).code ?? null) : 0, shown: String(out).replace(/\r+\n/g, '\n') }),
      )
      child.stdin?.end()
    })
  } finally {
    await Promise.all(
      servers.map((server) => {
        server.closeAllConnections()
        return new Promise<void>((resolve) => server.close(() => resolve()))
      }),
    )
    await held.release()
  }
}

describe.skipIf(!python)('a setup a person leads, where no screen is paired any more', () => {
  test('notices that a browser whose pairing had ended is paired again, and does not take one that still is not for a new screen', async () => {
    let looked = 0
    const ran = await ledSetup(
      machine(),
      ['--yes', '--no-service'],
      (asked) =>
        asked.path === 'network:current'
          ? { on: false, wanted: false, tailnet: false, internet: false }
          : asked.path === 'sessions:inviteOwner'
            ? { code: 'Ab3dEf6hIj9kLm2nOp5q' }
            : asked.path === 'displays:list'
              ? // The same display all along: setup finds it unpaired, and so does its first look while it waits
                [{ id: 'jh7kitchen', name: 'Kitchen', paired: ++looked > 2 }]
              : null,
      [
        ['My tailnet only', 0],
        // Pressed only if the browser is never noticed, in place of the ten minutes setup would wait
        ['waiting for a browser to pair', 10],
      ],
    )
    expect(ran.shown).toMatch(/First screen +Kitchen/)
    expect(ran.shown).not.toContain('not paired yet')
    expect(ran.shown).not.toContain('No screen is paired yet')
    expect([ran.code, looked]).toEqual([0, 3])
  }, 60_000)
})

describe('help respects persistent telemetry opt-outs', () => {
  for (const env of [{ IT_TELEMETRY_ENABLED: 'false' }, { DO_NOT_TRACK: '1' }] as Record<string, string>[])
    test(`persists ${Object.keys(env)[0]} before returning help without beginning counts`, async () => {
      for (const args of [[], ['help'], ['--help'], ['status', '--help']]) {
        const m = machine(false)
        const ran = await run(m, args, env)
        expect([ran.code, existsSync(path.join(m.it, 'telemetry-off'))]).toEqual([0, true])
        expect(existsSync(path.join(m.it, 'telemetry.json'))).toBe(false)
        expect(existsSync(path.join(m.it, 'usage.jsonl'))).toBe(false)
      }
    })
  test('a word that names no command is refused before any file is written', async () => {
    for (const args of [['--save=x', 'action', 'a1'], ['--save', 'x', 'action', 'a1'], ['nonsense'], ['tour show'], ['tour clear'], ['runs clear']]) {
      const m = machine(false)
      const ran = await run(m, args)
      expect(ran.code).toBe(2)
      expect(error(ran).message).toBe(`No such command: ${args[0]}`)
      expect(existsSync(path.join(m.it, 'telemetry.json'))).toBe(false)
      expect(existsSync(path.join(m.it, 'usage.jsonl'))).toBe(false)
      expect(existsSync(path.join(m.it, 'telemetry-off'))).toBe(false)
    }
  })
  // Codex decides by the word after `it` whether to ask the person, so It must take no other word for the command. Reporting stands
  // for every command that is asked about: that it was turned off is seen in a file
  test('a command that Codex asks the person about is done only where it is written so that Codex asks', async () => {
    const rules = codexRulesIn(CODEX_RULES)!
    const off = ['telemetry', 'off']
    const written = [
      off,
      ['telemetry', '--', 'off'],
      ['telemetry', '--json', 'off'],
      ...['--%', '--', '-', '', ' ', '--json', '--json=false', '--yes', '--id=x', '-h', '--help', 'help', 'it', 'version'].map((word) => [word, ...off]),
      ['--%', '--%', ...off],
      ['--id', 'x', ...off],
      [' telemetry', 'off'],
      ['telemetry\n', 'off'],
      ['TELEMETRY', 'off'],
      ['--telemetry', 'off'],
      ['"telemetry"', 'off'],
      ['telemetry off'],
      ['telemetry=off'],
    ]
    const done = await Promise.all(
      written.map(async (words) => {
        const m = machine(false)
        await run(m, words)
        return { words, done: existsSync(path.join(m.it, 'telemetry-off')) }
      }),
    )
    expect(done).toEqual(written.map((words) => ({ words, done: decided(rules, ['it', ...words]) === 'prompt' })))
    expect(done.filter((one) => one.done)).toHaveLength(3)
    for (const words of [['--%', 'version'], ['--%', '--%', 'version'], ['--%', 'nonsense', '--nor-this'], ['--%']]) {
      const ran = await run(machine(false), words)
      expect([ran.code, ran.out, error(ran)]).toEqual([2, '', { code: 'invalid', message: 'Leave out `--%`: the word right after `it` is the command.' }])
    }
  })
  test('invalid options still make no reporting changes', async () => {
    const m = machine(false)
    const ran = await run(m, ['status', '--repalce'], { DO_NOT_TRACK: '1' })
    expect([ran.code, error(ran).code, existsSync(path.join(m.it, 'telemetry-off'))]).toEqual([2, 'invalid', false])
  })
})

describe.skipIf(process.platform === 'win32')('setup prerequisites and diagnostics', () => {
  test('an incompatible-only first setup stops before downloading, and a retry or --none can proceed', async () => {
    const m = machine(false)
    const held = await holdBase(25_000, 10)
    const downloads: string[] = []
    const release = http.createServer((req, res) => {
      downloads.push(req.url ?? '')
      res.writeHead(404).end()
    })
    await new Promise<void>((resolve) => release.listen(0, '127.0.0.1', resolve))
    const env = { IT_PORT: String(held.base), IT_HARNESSES: 'pi', IT_BACKEND_RELEASES: `http://127.0.0.1:${(release.address() as net.AddressInfo).port}` }
    const app = path.join(m.bin, 'pi')
    const version = (v: string) => {
      writeFileSync(app, `#!/bin/sh\necho ${v}\n`)
      chmodSync(app, 0o755)
    }
    try {
      version('0.81.0')
      const ran = await run(m, ['setup', '--yes', '--no-service'], env)
      expect([ran.code, error(ran).code]).toEqual([2, 'invalid'])
      expect(error(ran).message).toContain('It needs Pi 0.82.0 or newer, and this one is 0.81.0.')
      expect(error(ran).hint).toContain('it setup --none')
      expect(downloads).toEqual([])
      expect(existsSync(path.join(m.it, 'service.json'))).toBe(false)
      expect(existsSync(path.join(m.it, 'machine.json'))).toBe(false)
      if (python) {
        const human = await atTerminal(m, ['setup', '--yes', '--no-service'], env)
        expect(human.code).toBe(2)
        expect(human.shown).toContain(error(ran).message)
        expect(human.shown).not.toContain('Backend program')
        expect(downloads).toEqual([])
      }
      // Manual setup bypasses prerequisites even while that app is still old.
      await run(m, ['setup', '--none', '--no-service'], env)
      expect(downloads.length).toBeGreaterThan(0)
      downloads.length = 0
      version('0.82.0')
      await run(m, ['setup', '--yes', '--no-service'], env)
      expect(downloads.length).toBeGreaterThan(0)
      downloads.length = 0
      rmSync(app)
      await run(m, ['setup', '--yes', '--no-service'], env)
      expect(downloads.length).toBeGreaterThan(0)
    } finally {
      release.closeAllConnections()
      await new Promise((resolve) => release.close(resolve))
      await held.release()
    }
  }, 60_000)

  test('discovery asks Claude once per pass, including an absent or failed answer, and observes the next answer', async () => {
    const m = machine()
    const b = await backend(m, () => ({ id: 'machine-1', name: 'test' }))
    const app = path.join(m.bin, 'claude')
    const calls = path.join(m.home, 'plugin-calls')
    try {
      for (const reply of ['[]', 'failed', JSON.stringify([{ id: 'it-bridge@it', enabled: true }])]) {
        writeFileSync(
          app,
          `#!${process.execPath}\nimport fs from 'node:fs';
          if(process.argv[2] === '--version') console.log('2.1.287');
          else { fs.appendFileSync(${JSON.stringify(calls)}, 'list\\n');
            ${reply === 'failed' ? 'process.exitCode=1' : `console.log(${JSON.stringify(reply)})`} }
        `,
        )
        chmodSync(app, 0o755)
        writeFileSync(calls, '')
        const ran = await run(m, ['status'], { ...b.env, IT_HARNESSES: 'claude-code' })
        expect(ran.code).toBe(0)
        expect(readFileSync(calls, 'utf8')).toBe('list\n')
        expect(printed(ran).harnesses).toEqual([{ id: 'claude-code', version: '2.1.287', addon: reply.startsWith('[{') ? 'connected' : 'not_connected' }])
      }
    } finally {
      await b.close()
    }
  })

  test.skipIf(!python)('a stalled app query is bounded and its setup progress line is cleared', async () => {
    const m = machine(false)
    const held = await holdBase(25_000, 10)
    const calls = path.join(m.home, 'plugin-calls')
    const app = path.join(m.bin, 'claude')
    writeFileSync(
      app,
      `#!${process.execPath}\nimport fs from 'node:fs';
      if(process.argv[2] === '--version') console.log('2.1.287');
      else { fs.appendFileSync(${JSON.stringify(calls)}, 'list\\n'); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); }
    `,
    )
    chmodSync(app, 0o755)
    const bad = path.join(m.home, 'backend')
    writeFileSync(bad, '#!/bin/sh\necho invalid-key\n')
    chmodSync(bad, 0o755)
    const start = Date.now()
    const ran = await atTerminal(m, ['setup', '--yes', '--no-service'], {
      IT_PORT: String(held.base),
      IT_HARNESSES: 'claude-code',
      IT_BACKEND_BIN: bad,
      NO_COLOR: '1',
    }).finally(() => held.release())
    expect(Date.now() - start).toBeLessThan(25_000)
    expect(ran.code).toBe(1)
    expect(readFileSync(calls, 'utf8')).toBe('list\n')
    expect(ran.shown).toContain('looking for them on this machine')
    const final = ran.shown.split('\n').map((line) => line.slice(line.lastIndexOf('\x1b[2K') + 1).trim())
    expect(final.filter((line) => line.includes('looking for them'))).toEqual([])
    expect(ran.shown).toContain('The backend program could not make the key')
  })

  test('taken ports name setup again from a free port where another program has them, and the manual second-instance command and the single background service where another It has them', async () => {
    for (const another of [false, true]) {
      const m = machine(false)
      const held = await holdBase(25_000, 10)
      const server = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ it: another })))
      await new Promise<void>((resolve) => server.listen(held.base, '127.0.0.1', resolve))
      try {
        const ran = await run(m, ['setup', '--none', '--no-service'], { IT_PORT: String(held.base), IT_HARNESSES: '' })
        const said = error(ran)
        expect([ran.code, said.code]).toEqual([1, 'port_taken'])
        expect(said.message).toContain(another ? 'Another It is already running' : `Port ${held.base} is in use`)
        if (another) {
          expect(said.hint).toMatch(/IT_PORT=\d+ it setup --none --no-service/)
          expect(said.hint).toContain('keep IT_HOME set to this folder')
          expect(said.hint).toContain('setup without --no-service replaces its registration with this folder')
        } else {
          // The person's own It, set up from another port as a background service like any other
          expect(said.hint).toMatch(
            /^Nothing was set up\. To set It up on ports nothing else uses, run setup again with IT_PORT before it: `IT_PORT=\d+ it setup`\./,
          )
          expect(said.hint).not.toMatch(/second It|--no-service|it serve/)
        }
        expect(existsSync(path.join(m.it, 'service.json'))).toBe(false)
        expect(existsSync(path.join(m.it, 'machine.json'))).toBe(false)
      } finally {
        server.closeAllConnections()
        await new Promise((resolve) => server.close(resolve))
        await held.release()
      }
    }
  })

  test('key generation uses its own accessible folder after the caller folder disappears and keeps distinct failure diagnostics', async () => {
    const actual = machine(false)
    const m = { ...actual, it: path.join(actual.home, 'it-link') }
    // A linked home also exercises the canonical paths returned under macOS temporary folders.
    symlinkSync(actual.it, m.it, 'dir')
    const backend = path.join(m.home, 'backend')
    const marker = path.join(m.home, 'keygen-cwd')
    const prelude = path.join(m.home, 'remove-cwd.mjs')
    writeFileSync(
      prelude,
      `import fs from 'node:fs'; const dir=${JSON.stringify(path.join(m.home, 'gone'))}; fs.mkdirSync(dir); process.chdir(dir); process.cwd(); fs.rmdirSync(dir);`,
    )
    writeFileSync(
      backend,
      `#!${process.execPath}\nimport fs from 'node:fs';
      if (process.argv[2] === 'keygen') { fs.writeFileSync(${JSON.stringify(marker)}, process.cwd()); console.log(process.argv[5] + '|a-test-key'); }
      else process.exitCode = 1;
    `,
    )
    chmodSync(backend, 0o755)
    const held = await holdBase(25_000, 10)
    const env = { IT_PORT: String(held.base), IT_HARNESSES: '', IT_BACKEND_BIN: backend }
    try {
      const ran = await run(m, ['setup', '--none', '--no-service'], env, process.execPath, ['--import', pathToFileURL(prelude).href])
      expect(existsSync(marker), ran.err).toBe(true)
      expect(readFileSync(marker, 'utf8')).toBe(realpathSync(path.join(m.it, 'backend')))
      const settings = path.join(m.it, 'service.json')
      expect(JSON.parse(readFileSync(settings, 'utf8')).adminKey).toMatch(/^it-[0-9a-f]+\|a-test-key$/)
      const kept = readFileSync(settings, 'utf8')
      writeFileSync(backend, '#!/bin/sh\necho invalid-key\n')
      await run(m, ['setup', '--none', '--no-service'], env)
      expect(readFileSync(settings, 'utf8')).toBe(kept)
      rmSync(settings)
      const invalid = await run(m, ['setup', '--none', '--no-service'], env)
      expect(error(invalid).message).toBe('The backend program could not make the key It runs it with.')
      expect(existsSync(settings)).toBe(false)
    } finally {
      await held.release()
    }
  })
})

describe.skipIf(process.platform === 'win32')('a switch written with a value', () => {
  test('a known option on the wrong command is refused before input, backend requests or local writes', async () => {
    const m = machine()
    const b = await backend(m)
    const before = readdirSync(m.it).sort()
    try {
      for (const args of [
        ['set', 'plan', 'count', '1', '--replace'],
        ['patch', 'plan', '--state-file', 'missing.json'],
        ['set', 'plan', 'count', '--state-file', 'missing.json'],
        ['create', 'Plan', '--if-revision', '1'],
        ['update', 'plan', '--state', '{}'],
        ['delete', 'plan', '--take'],
        ['ack', 'action', '--force'],
        ['setup', '--replace=false'],
        ['service', 'install', '--no-service'],
        ['tour', 'clear', '--wait'],
        ['tour', 'show', 'menu', '--timeout', '1'],
        ['runs', '--yes'],
        ['login', '--no-setup', '--all'],
        ['set', 'plan', 'count', '1', '--repalce'],
      ]) {
        // Keep standard input open: even patch and create must reject without trying to read it.
        const ran = await new Promise<Ran>((resolve) => {
          const child = execFile(
            process.execPath,
            [program, ...args],
            {
              cwd: m.home,
              env: { PATH: m.bin, HOME: m.home, IT_HOME: m.it, IT_TELEMETRY_ENABLED: 'false', ...b.env },
              timeout: 5000,
            },
            (err, out, stderr) => {
              child.stdin?.end()
              resolve({ code: err ? ((err as { code?: number }).code ?? null) : 0, signal: null, out, err: stderr })
            },
          )
        })
        expect([args, ran.code, ran.out, error(ran).code]).toEqual([args, 2, '', 'invalid'])
      }
      expect(b.asked).toEqual([])
      expect(b.uploads).toEqual([])
      expect(readdirSync(m.it).sort()).toEqual(before)
    } finally {
      await b.close()
    }
  })

  test('`it logout --force=false` is not forced: a machine that could not be taken off the person’s machines keeps its key', async () => {
    // No backend is known here, so It cannot be told that the machine is leaving
    for (const off of ['--force=false', '--force=no', '--force=0']) {
      const m = machine()
      const ran = await run(m, ['logout', off])
      expect([off, ran.code]).toEqual([off, 1])
      expect(ran.err).toContain('still one of them')
      expect(existsSync(path.join(m.it, 'machine.json'))).toBe(true)
    }
    // Forced, the key goes whether or not It could be told
    for (const on of ['--force', '--force=true', '--force=yes']) {
      const m = machine()
      const ran = await run(m, ['logout', on])
      expect([on, ran.code, ran.out.trim()]).toEqual([on, 0, JSON.stringify({ ok: true }, null, 2)])
      expect(existsSync(path.join(m.it, 'machine.json'))).toBe(false)
    }
  })

  test('a switch given anything that is neither yes nor no is refused, and nothing is done', async () => {
    const m = machine()
    const ran = await run(m, ['logout', '--force=perhaps'])
    expect(ran.code).toBe(2)
    expect(error(ran)).toMatchObject({
      code: 'invalid',
      message: '--force is a switch, and "perhaps" is neither yes nor no.',
    })
    expect(existsSync(path.join(m.it, 'machine.json'))).toBe(true)
    // A word left after the switch is not dropped in silence, with the switch read as given
    const spaced = await run(m, ['logout', '--force', 'false'])
    expect(spaced.code).toBe(2)
    expect(existsSync(path.join(m.it, 'machine.json'))).toBe(true)
  })

  test('a word left after a switch is refused by every command that takes a set number of words, before anything is done', async () => {
    const m = machine()
    const b = await backend(m)
    try {
      for (const [args, left] of [
        [['ack', 'click-1', '--failed', 'false'], 'false'],
        [['setup', '--none', 'false'], 'false'],
        [['login', '--no-setup', 'false'], 'false'],
        [['create', 'Plan', '--open', 'false', '--html', '<p>hi</p>'], 'false'],
        [['update', 'plan', '--take', 'no', '--html', '<p>hi</p>'], 'no'],
        [['wait', '--follow', 'false'], 'false'],
        [['wait', 'plan'], 'plan'],
        [['open', 'plan', 'Kitchen'], 'Kitchen'],
        [['delete', 'plan', 'other'], 'other'],
        [['status', 'now'], 'now'],
        [['tour', 'show', 'start', 'again', 'more'], 'again'],
        [['tour', 'show', 'start', 'again'], 'again'],
        [['tour', 'clear', 'all'], 'all'],
        [['tour', 'answer', 'action-1', '{"say":"two', 'words"}'], 'words"}'],
      ] as const) {
        const ran = await run(m, [...args], b.env)
        expect([args, ran.code, ran.out]).toEqual([args, 2, ''])
        expect(error(ran)).toMatchObject({ code: 'invalid', message: `It does not know what to do with "${left}".` })
      }
      expect(b.asked).toEqual([])
      // An answer whose JSON a shell split at a space is told how to give it whole
      expect(error(await run(m, ['tour', 'answer', 'action-1', '{"say":"two', 'words"}'], b.env)).hint).toContain(
        'If your shell split the JSON at a space or at an apostrophe in it: Give the JSON as one argument in single quotes, on one line, with every apostrophe in its words written as ’ or as \\u0027: `it tour answer action-1 \'{"say":"That’s it."}\'`',
      )
      expect(error(await run(m, ['tour', 'next', 'now'], b.env)).message).toBe('`it tour next` takes nothing after it.')
      expect(error(await run(m, ['tour', 'answer'], b.env)).message).toBe('Say which action.')
      expect(error(await run(m, ['tour', 'answer', 'action-1', '[1]'], b.env)).code).toBe('invalid')
      expect(b.asked.filter((x) => x.path !== 'delivery:get')).toEqual([])
      // A command there is none of is said to be that, whatever it is called
      expect(error(await run(m, ['constructor', 'x'], b.env)).message).toBe('No such command: constructor')
      // `it set` and `it notify` read all their last words together as one text, and still do
      const set = await run(m, ['set', 'plan', 'note', 'two', 'words'], b.env)
      expect(set.code).toBe(0)
      expect(b.asked.map((x) => [x.path, x.args.patch])).toEqual([['state:patch', '{"note":"two words"}']])
      // Held to a revision, it is held to it as `it patch` is, and not written whatever the state has become
      b.asked.length = 0
      expect((await run(m, ['set', 'plan', 'total', '42', '--if-revision', '7'], b.env)).code).toBe(0)
      expect(b.asked.map((x) => x.args)).toEqual([{ slug: 'plan', patch: '{"total":42}', baseRevision: 7 }])
    } finally {
      await b.close()
    }
  })

  test('`it create` and `it update` given more than one of --file, --dir and --html publish nothing, and say which they were given', async () => {
    const m = machine()
    const b = await backend(m, (asked) => (asked.path === 'artifacts:get' ? { title: 'Plan' } : null))
    try {
      writeFileSync(path.join(m.home, 'final.html'), '<p>the page that was meant</p>')
      mkdirSync(path.join(m.home, 'site'))
      writeFileSync(path.join(m.home, 'site', 'index.html'), '<p>a folder</p>')
      for (const [words, which] of [
        [['create', 'Plan', '--html', '<p>the old one</p>', '--file', 'final.html'], '--file and --html'],
        [['create', 'Plan', '--file', 'final.html', '--dir', 'site'], '--file and --dir'],
        [['update', 'plan', '--dir', 'site', '--html', '<p>the old one</p>'], '--dir and --html'],
        [['update', 'plan', '--html', '<p>the old one</p>', '--dir', 'no-such-folder', '--file', 'no-such-file'], '--file, --dir and --html'],
      ] as const) {
        b.asked.length = 0
        const ran = await run(m, [...words], b.env)
        expect([words.join(' '), ran.code, ran.out, error(ran)]).toEqual([
          words.join(' '),
          2,
          '',
          {
            code: 'invalid',
            message: `A page is published from one source, and this command was given ${which}.`,
            hint: 'Give one of --file, --dir and --html, or pipe HTML in with none of them.',
          },
        ])
        expect(b.asked.filter((x) => x.path.startsWith('publish:'))).toEqual([])
      }
      // One of them alone is published as before
      b.asked.length = 0
      await run(m, ['create', 'Plan', '--file', 'final.html'], b.env)
      expect(b.asked.find((x) => x.path === 'publish:begin')!.args.files).toMatchObject([{ path: 'index.html', size: 30 }])
    } finally {
      await b.close()
    }
  })

  // The stand-in for git is a shell script, which Windows does not run
  test.skipIf(process.platform === 'win32')('a publish from inside a repository neither runs git nor says which repository it is', async () => {
    const m = machine()
    writeFileSync(
      path.join(m.bin, 'git'),
      '#!/bin/sh\necho "$*" >> "$HOME/git-was-run"\ncase "$1" in rev-parse) echo "$HOME" ;; *) echo https://git.example/acme/site.git ;; esac\n',
    )
    chmodSync(path.join(m.bin, 'git'), 0o755)
    const b = await backend(m, ({ path: fn, args }) => {
      if (fn === 'artifacts:get') return { title: 'Plan' }
      if (fn === 'publish:begin') return { artifactId: 'artifact-1', slug: args.slug, version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      if (fn === 'publish:finish') return { slug: 'plan', version: 1, url: 'https://site.example/p/plan' }
      return null
    })
    try {
      expect((await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>one</p>'], b.env)).code).toBe(0)
      expect((await run(m, ['update', 'plan', '--html', '<p>two</p>'], b.env)).code).toBe(0)
      const begun = b.asked.filter((x) => x.path === 'publish:begin')
      expect(begun).toHaveLength(2)
      for (const { args } of begun) expect(JSON.stringify(args)).not.toMatch(/project|acme/)
      expect(existsSync(path.join(m.home, 'git-was-run'))).toBe(false)
    } finally {
      await b.close()
    }
  })

  test('a publish that It refuses to finish is given up on in so many words, so that it stops counting against what may be under way', async () => {
    const m = machine()
    const b = await backend(m, ({ path: fn, args }) => {
      if (fn === 'publish:begin') return { artifactId: 'artifact-1', slug: args.slug, version: 3, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      if (fn === 'publish:finish') return new Refusal({ code: 'invalid', message: 'One file did not arrive intact. Publish again.' })
      return null
    })
    try {
      const ran = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>'], b.env)
      // What is said is why it was not finished, whatever became of giving it up
      expect([ran.code, ran.out, error(ran)]).toEqual([2, '', { code: 'invalid', message: 'One file did not arrive intact. Publish again.' }])
      expect(b.asked.filter((x) => x.path.startsWith('publish:')).map((x) => [x.path, x.args.artifactId, x.args.version])).toEqual([
        ['publish:begin', undefined, undefined],
        ['publish:finish', 'artifact-1', 3],
        ['publish:abandon', 'artifact-1', 3],
      ])
    } finally {
      await b.close()
    }
  })

  test('a file larger than one request carries is sent in parts, each saying where it begins, and going on from where the door says the next begins', async () => {
    const m = machine()
    const b = await backend(m, ({ path: fn, args }) => {
      if (fn === 'publish:begin') return { artifactId: 'artifact-1', slug: args.slug, version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      if (fn === 'publish:finish') return { slug: 'film', version: 1, url: 'https://site.example/p/film' }
      return null
    })
    const dir = path.join(m.home, 'film')
    mkdirSync(dir)
    writeFileSync(path.join(dir, 'index.html'), '<video src="film.webm" controls></video>')
    const film = randomBytes(2 * UPLOAD.partBytes + 1000)
    writeFileSync(path.join(dir, 'film.webm'), film)
    const sent = new Map<number, string>()
    // The answer to the second part was lost: asked again, the door says it has it, and where the next begins
    let lost = true
    b.upload.answer = ({ path: to, offset, bytes }) => {
      if (offset === undefined) return 200
      if (offset === UPLOAD.partBytes && lost) {
        lost = false
        return [409, { error: 'out_of_order', next: 2 * UPLOAD.partBytes }]
      }
      sent.set(offset, to)
      return offset + bytes === film.length ? [200, { ok: true }] : [200, { ok: true, next: offset + bytes }]
    }
    try {
      const ran = await run(m, ['create', 'Film', '--id', 'film', '--dir', dir], b.env)
      expect([ran.code, ran.err]).toEqual([0, ''])
      expect(b.uploads.filter((u) => u.path === '/upload/film.webm').map((u) => [u.offset, u.bytes])).toEqual([
        [0, UPLOAD.partBytes],
        [UPLOAD.partBytes, UPLOAD.partBytes],
        [2 * UPLOAD.partBytes, 1000],
      ])
      expect(b.uploads.filter((u) => u.path === '/upload/index.html').map((u) => u.offset)).toEqual([undefined])
      expect(b.asked.find((x) => x.path === 'publish:begin')!.args.files).toContainEqual({
        path: 'film.webm',
        size: film.length,
        sha256: createHash('sha256').update(film).digest('hex'),
      })
    } finally {
      await b.close()
    }
  })

  test('an agent is told once where the pictures of its page are far larger than a screen shows them, and never of small ones', async () => {
    const m = machine()
    let has = false
    const b = await backend(m, ({ path: fn, args }) => {
      if (fn === 'artifacts:get') return { title: 'Trip' }
      if (fn === 'publish:begin')
        return {
          artifactId: 'artifact-1',
          slug: 'trip',
          version: 2,
          upload: { url: `${b.url}/upload/`, grant: 'a-grant' },
          have: has ? (args.files as { path: string }[]).flatMap((f, i) => (f.path === 'index.html' ? [] : [i])) : [],
        }
      return fn === 'publish:finish' ? { slug: 'trip', version: 2, url: 'https://site.example/p/trip' } : null
    })
    const MB = 1024 * 1024
    let pages = 0
    /** What an update of a page with files of these sizes says of its pictures. */
    const told = async (files: Record<string, number>) => {
      const dir = path.join(m.home, `trip-${++pages}`)
      mkdirSync(dir)
      writeFileSync(path.join(dir, 'index.html'), '<p>trip</p>')
      for (const [name, size] of Object.entries(files)) writeFileSync(path.join(dir, name), Buffer.alloc(size))
      const ran = await run(m, ['update', 'trip', '--dir', dir], b.env)
      expect(ran.code).toBe(0)
      return printed(ran).pictures
    }
    const many = (count: number, size: number, end = 'jpg') => Object.fromEntries(Array.from({ length: count }, (_, i) => [`p${i}.${end}`, size]))
    try {
      const photos = many(8, 6 * MB)
      expect(await told(photos)).toBe(
        '8 pictures on this page come to 48 MB, which takes a phone about 20 seconds to load (at 20 Mbps), each time the page is opened. Unless the user wants them at full size, make JPEG or WebP copies of at most 1600 pixels on the longer side, leave the user’s own files as they are, use the copies with loading="lazy", and publish again.',
      )
      expect(await told({ 'map.PNG': 12 * MB })).toMatch(/^A picture on this page is 12 MB, which takes a phone about 5 seconds to load/)
      // The page is published again with the same pictures, which It has: they are not told of again
      has = true
      expect(await told(photos)).toBeUndefined()
      has = false
      // As the advice leaves them, however many there are, and a few large ones, and what is no picture
      for (const files of [many(40, MB), many(300, 100 * 1024), many(3, 3 * MB), many(2, 12 * MB, 'mp4'), many(2, 12 * MB, 'gif'), { 'data.json': 20 * MB }])
        expect(await told(files)).toBeUndefined()
    } finally {
      await b.close()
    }
  }, 60_000)

  test('a file It says it has already is not sent, and a page it has all of is finished with nothing sent', async () => {
    const m = machine()
    let has = ['big.js', 'app.js']
    const b = await backend(m, ({ path: fn, args }) => {
      if (fn === 'publish:begin')
        return {
          artifactId: 'artifact-1',
          slug: args.slug,
          version: 2,
          upload: { url: `${b.url}/upload/`, grant: 'a-grant' },
          have: (args.files as { path: string }[]).flatMap((f, i) => (has.includes(f.path) ? [i] : [])),
        }
      if (fn === 'publish:finish') return { slug: 'plan', version: 2, url: 'https://site.example/p/plan' }
      return null
    })
    const dir = path.join(m.home, 'plan')
    mkdirSync(dir)
    for (const name of ['index.html', 'app.js', 'big.js', 'new.js']) writeFileSync(path.join(dir, name), `// ${name}`)
    try {
      expect((await run(m, ['create', 'Plan', '--id', 'plan', '--dir', dir], b.env)).code).toBe(0)
      expect(b.uploads.map((u) => u.path).sort()).toEqual(['/upload/index.html', '/upload/new.js'])
      has = ['index.html', 'app.js', 'big.js', 'new.js']
      b.uploads.length = 0
      expect((await run(m, ['create', 'Plan', '--id', 'plan', '--dir', dir], b.env)).code).toBe(0)
      expect(b.uploads).toEqual([])
      expect(b.asked.filter((x) => x.path === 'publish:finish')).toHaveLength(2)
    } finally {
      await b.close()
    }
  })

  test('to an It on another computer small files go sixteen at a time, and large ones four at a time as they do to one on this computer', async () => {
    /** Publishes files of these sizes, and says how many were on their way at once at the most, and how many bytes while they were more than four. */
    const sent = async (sizes: number[], here = false) => {
      const m = machine()
      const b = await backend(m, ({ path: fn, args }) => {
        if (fn === 'publish:begin') return { artifactId: 'artifact-1', slug: args.slug, version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
        if (fn === 'publish:finish') return { slug: 'many', version: 1, url: 'https://site.example/p/many' }
        return null
      })
      // On the machine It runs on, no address is named: the port is It's own settings', and the backend is counted from it
      const port = Number(new URL(b.url).port)
      if (here) {
        writeFileSync(path.join(m.it, 'service.json'), JSON.stringify({ port: port - PORTS.backendApi }))
        const site = `http://127.0.0.1:${port - PORTS.backendApi + PORTS.backendSite}`
        writeFileSync(
          path.join(m.it, 'token.json'),
          JSON.stringify({ token: 'a-token', exp: Math.floor(Date.now() / 1000) + 3600, machine: 'machine-1', site }),
        )
      }
      const dir = path.join(m.home, 'many')
      mkdirSync(dir)
      writeFileSync(path.join(dir, 'index.html'), '<p>many</p>')
      for (const [i, size] of sizes.entries()) writeFileSync(path.join(dir, `f${i}.bin`), Buffer.alloc(size, i))
      const on = { files: 0, bytes: 0 }
      const most = { files: 0, bytesPastFour: 0 }
      b.upload.answer = async ({ bytes }) => {
        on.files += 1
        on.bytes += bytes
        most.files = Math.max(most.files, on.files)
        if (on.files > 4) most.bytesPastFour = Math.max(most.bytesPastFour, on.bytes)
        await new Promise((r) => setTimeout(r, 150))
        on.files -= 1
        on.bytes -= bytes
        return 200
      }
      try {
        const ran = await run(m, ['create', 'Many', '--id', 'many', '--dir', dir], here ? {} : b.env)
        expect([ran.code, ran.err]).toEqual([0, ''])
        expect(b.uploads.map((u) => u.path).sort()).toEqual(['/upload/index.html', ...sizes.map((_, i) => `/upload/f${i}.bin`)].sort())
        return most
      } finally {
        await b.close()
      }
    }
    const KB = 1024
    expect((await sent(Array(40).fill(8 * KB))).files).toBe(16)
    // A megabyte in all, and no more, while more than four go together
    const mixed = await sent([...Array(12).fill(200 * KB), 3000 * KB])
    expect(mixed.files).toBeGreaterThan(4)
    expect(mixed.bytesPastFour).toBeLessThanOrEqual(1024 * KB)
    expect((await sent(Array(12).fill(600 * KB))).files).toBe(4)
    expect((await sent(Array(40).fill(8 * KB), true)).files).toBe(4)
  })

  test('a disk with no room for a page is said to be so, with what It leaves free, and is not tried again', async () => {
    const m = machine()
    const b = await backend(m, ({ path: fn, args }) =>
      fn === 'publish:begin' ? { artifactId: 'artifact-1', slug: args.slug, version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } } : null,
    )
    b.upload.answer = () => [507, { error: 'no_room', keepFree: 2 * 1024 ** 3 }]
    try {
      const ran = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>'], b.env)
      expect([ran.code, error(ran)]).toEqual([
        1,
        {
          code: 'limit',
          message: 'index.html could not be uploaded: the disk It keeps its files on has too little room left, and It always leaves 2 GB of it free.',
          hint: 'Make room on that disk, or delete some pages, then publish again.',
        },
      ])
      expect(b.uploads).toHaveLength(1)
      expect(b.asked.some((x) => x.path === 'publish:abandon')).toBe(true)
    } finally {
      await b.close()
    }
  })

  test('`it tour show next` selects from backend-owned progress and delegates resets to publication', async () => {
    const m = machine()
    let seen: string[] = ['whiteboard']
    const b = await backend(m, ({ path: fn, args }) => {
      if (fn === 'tour:seen') return { seen }
      if (fn === 'publish:begin') return { artifactId: 'artifact-1', slug: args.slug, version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      if (fn === 'publish:finish') return { slug: 'shown', version: 1, url: 'https://site.example/p/shown' }
      if (fn === 'displays:show') return { displays: ['Desk'] }
      return null
    })
    try {
      const shown = async (name: string) => {
        b.asked.length = 0
        const ran = await run(m, ['tour', 'show', name], { ...b.env, IT_HARNESS: 'pi', IT_SESSION: 'conversation-1' })
        expect([name, ran.code, ran.err]).toEqual([name, 0, ''])
        expect(b.asked.some((x) => x.path === 'state:patch')).toBe(false)
        return b.asked.find((x) => x.path === 'publish:begin')!.args
      }
      expect(await shown('next')).toMatchObject({ slug: 'tour-chess', tour: 'chess', state: '{"reply":"","note":""}' })
      expect((await shown('whiteboard')).tour).toBe('whiteboard')
      expect(b.asked.some((x) => x.path === 'tour:seen')).toBe(false)
      expect((await shown('menu')).tour).toBe('menu')
      seen = ['whiteboard', 'chess', 'checklist', 'drums', 'button']
      expect((await shown('next')).slug).toBe('tour-done')
      seen = []
      expect((await shown('next')).slug).toBe('tour-whiteboard')
    } finally {
      await b.close()
    }
  })

  test('`it tour --wait` ends when the backend turns it away, as it does once the person has said they want no tour, and says why', async () => {
    const m = machine()
    const NONE = 'The person said on the site that they want no tour, so there is nothing to wait for. Give the tour when they ask you for it.'
    let waits = 0
    const b = await backend(m, (asked) =>
      asked.path !== 'tour:wait' ? null : ++waits < 2 ? { asked: false } : new Refusal({ code: 'conflict', message: NONE }),
    )
    try {
      const turnedAway = await run(m, ['tour', '--wait'], { ...b.env, IT_HARNESS: 'pi', IT_SESSION: 'conversation-1' })
      expect([turnedAway.code, printed(turnedAway), turnedAway.err]).toEqual([0, { skipped: true, hint: 'The person skipped the tour.' }, ''])
      // It asked no more after that, and had nothing to take back: the backend no longer says that it waits
      expect(b.asked.map((x) => x.path)).toEqual(['tour:wait', 'tour:wait'])
    } finally {
      await b.close()
    }
  })

  test('a tour wait that lost its registration reports a conflict, without claiming that the person skipped', async () => {
    const m = machine()
    const message = 'This tour wait is no longer current. Run it tour --wait again if the person wants a tour.'
    const b = await backend(m, () => new Refusal({ code: 'conflict', message }))
    try {
      const ran = await run(m, ['tour', '--wait'], b.env)
      expect([ran.code, ran.out, error(ran)]).toEqual([1, '', { code: 'conflict', message }])
      expect(b.asked.map((x) => x.path)).toEqual(['tour:wait'])
    } finally {
      await b.close()
    }
  })

  test('`it tour --wait` says it is waiting until the person asks for the tour on the site, prints the tour then, and says when nobody asked', async () => {
    const m = machine()
    let waits = 0
    const b = await backend(m, (asked) => (asked.path === 'tour:wait' ? { asked: ++waits >= 2 } : null))
    try {
      const env = { ...b.env, IT_HARNESS: 'pi', IT_SESSION: 'conversation-1' }
      const given = await run(m, ['tour', '--wait'], env)
      expect(given.code).toBe(0)
      // What is different for an agent that has just installed It comes first, and then the tour as `it tour` prints it
      expect(given.out).toMatch(/^The person pressed "Take the tour" on It's site a moment ago/)
      expect(given.out).toContain('# The It tour')
      // The tour's first rule is another for such an agent, in the place of the one that has an agent wait only where nothing arrives by itself
      expect(given.out).toContain('1. **Wait for each thing they do.**')
      expect(given.out).toContain('run `it wait --timeout 100` and act on what it prints')
      expect(given.out).not.toContain('1. **Never block.**')
      // It keeps the one exception to waiting: the first page that cannot be heard yet, where the agent ends its turn
      expect(given.out).toContain('The one exception to waiting is the first page where showing it printed `"asleep": true`')
      expect(given.out).not.toContain('Where what they do does arrive by itself, do not wait at all')
      // And the tour as anyone else is given it still has the rule that is replaced here
      expect((await run(m, ['tour'], env)).out).toContain('1. **Never block.**')
      // It said so twice, as the agent app it was run from, and did not say it had given up
      const waitId = b.asked[0]!.args.waitId
      expect(waitId).toMatch(/^[0-9a-f-]{36}$/)
      expect(b.asked.map((x) => [x.path, x.args])).toEqual([
        ['tour:wait', { harness: 'pi', waitId, first: true }],
        ['tour:wait', { harness: 'pi', waitId }],
      ])
      // With the time up and nobody having asked, that is said, and It is told that nobody waits any more
      b.asked.length = 0
      waits = -100
      const nobody = await run(m, ['tour', '--wait', '--timeout', '1'], env)
      expect(nobody.code).toBe(0)
      expect(JSON.parse(nobody.out)).toMatchObject({ timedOut: true })
      const nextId = b.asked[0]!.args.waitId
      expect(nextId).not.toBe(waitId)
      expect(b.asked[0]!.args.first).toBe(true)
      expect(b.asked.slice(1).every((x) => x.args.waitId === nextId && x.args.first === undefined)).toBe(true)
      expect(b.asked.at(-1)).toMatchObject({ path: 'tour:leave', args: { waitId: nextId } })
      const refused = await run(m, ['tour', '--wait', '--timeout', 'soon'], env)
      expect(refused.code).not.toBe(0)
      expect(refused.err).toContain('--timeout is a number of seconds.')
    } finally {
      await b.close()
    }
  })

  test('`it tour --wait` ends plainly when the person skips the tour, and other refusals still fail', async () => {
    const m = machine()
    let waits = 0
    let message = 'The person said on the site that they want no tour, so there is nothing to wait for. Give the tour when they ask you for it.'
    const b = await backend(m, ({ path }) => {
      if (path === 'tour:wait') return ++waits === 1 ? { asked: false } : new Refusal({ code: 'conflict', message })
      return null
    })
    try {
      const skipped = await run(m, ['tour', '--wait'], b.env)
      expect([skipped.code, JSON.parse(skipped.out), skipped.err]).toEqual([0, { skipped: true, hint: 'The person skipped the tour.' }, ''])
      expect(b.asked.map(({ path }) => path)).toEqual(['tour:wait', 'tour:wait'])
      message = 'Another tour is already under way.'
      const refused = await run(m, ['tour', '--wait'], b.env)
      expect([refused.code, error(refused).code]).toEqual([1, 'conflict'])
      expect(refused.err).toContain(message)
    } finally {
      await b.close()
    }
  })

  test('Codex is told when a page is the answer as a conversation starts, also where no connector is there to hear of it', async () => {
    const m = machine()
    /** Runs Codex's hook as Codex does, with what it says of the event on standard input. */
    const hooked = (event: Record<string, unknown>) =>
      new Promise<string>((resolve) => {
        const child = spawn(process.execPath, [program, 'hook', 'codex'], {
          cwd: m.home,
          env: { PATH: m.bin, HOME: m.home, IT_HOME: m.it, IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage' },
          stdio: ['pipe', 'pipe', 'ignore'],
        })
        let out = ''
        child.stdout.on('data', (c) => (out += c))
        child.on('close', () => resolve(out))
        child.stdin.end(JSON.stringify(event))
      })
    const started = JSON.parse(await hooked({ session_id: 'thread-1', hook_event_name: 'SessionStart', cwd: m.home }))
    expect(started).toEqual({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: WHEN } })
    // Any other event, with no connector to ask, says nothing and breaks nothing
    expect(await hooked({ session_id: 'thread-1', hook_event_name: 'UserPromptSubmit', cwd: m.home })).toBe('')
    expect(await hooked({ session_id: 'thread-1', hook_event_name: 'Stop', cwd: m.home })).toBe('')
    // And run by hand, with nothing said of any event, it says nothing either
    expect(await hooked({})).toBe('')
  })

  test('Codex’s agent is handed what a mark stands for by the hook that runs as its turn begins, and by the next hook that runs where the mark joined a turn', async () => {
    const m = machine()
    const words = '[It] The page "Deploy plan" (plan) sent this just after someone used it: approve {"plan":"B"} [action k57]'
    /** What the stand-in connector holds behind the marks of a conversation, and what it was asked. */
    let behind: string[] = []
    const asked: string[] = []
    /** The marks the hook said the agent has. */
    const taken: string[] = []
    const socket = path.join(m.it, 'connector.sock')
    mkdirSync(m.it, { recursive: true })
    const connector = http.createServer((req, res) => {
      let text = ''
      req
        .on('data', (c) => (text += c))
        .on('end', () => {
          asked.push(`${req.url} ${text}`)
          res.writeHead(200, { 'content-type': 'application/json' })
          const body = text ? JSON.parse(text) : {}
          // As the connector answers: what is behind the marks, by name, for as long as the hook
          // has not said that it has it, and nothing of it yet for a message of the person's own
          const marked = () => {
            if (Array.isArray(body.taken)) {
              taken.push(...body.taken)
              behind = []
              return { ok: true }
            }
            return body.own ? { ok: true, marks: [], texts: [] } : { ok: true, marks: behind.map((_, i) => `mark-${i}`), texts: behind }
          }
          res.end(JSON.stringify(req.url === '/marked' ? marked() : req.url?.startsWith('/clicks') ? { clicks: [] } : { ok: true }))
        })
    })
    await new Promise<void>((resolve) => connector.listen(socket, resolve))
    writeFileSync(path.join(m.it, 'connector.json'), JSON.stringify({ socket, token: 'a'.repeat(48), pid: process.pid, version: '0.0.0' }))
    const hooked = (event: Record<string, unknown>) =>
      new Promise<string>((resolve) => {
        const child = spawn(process.execPath, [program, 'hook', 'codex'], {
          cwd: m.home,
          env: { PATH: m.bin, HOME: m.home, IT_HOME: m.it, IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage' },
          stdio: ['pipe', 'pipe', 'ignore'],
        })
        let out = ''
        child.stdout.on('data', (c) => (out += c))
        child.on('close', () => resolve(out))
        child.stdin.end(JSON.stringify(event))
      })
    try {
      const turn = { session_id: 'thread-1', cwd: m.home }
      // The turn the mark started: the words are handed over beside the message
      behind = [words]
      expect(JSON.parse(await hooked({ ...turn, hook_event_name: 'UserPromptSubmit', prompt: MARK }))).toEqual({
        hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: behindMark([words]) },
      })
      expect(asked.some((a) => a.startsWith('/marked ') && a.includes('"session":"thread-1"') && a.includes('"harness":"codex"'))).toBe(true)
      // Said first, then confirmed: the hook told the connector that the agent has it, by the name it was given
      expect(taken).toEqual(['mark-0'])
      // And a mark with nothing behind it says nothing
      expect(await hooked({ ...turn, hook_event_name: 'UserPromptSubmit', prompt: MARK })).toBe('')
      // A message of the person's own is not handed what a mark stands for: the mark's own turn is still to come
      behind = [words]
      expect(await hooked({ ...turn, hook_event_name: 'UserPromptSubmit', prompt: 'Carry on with the plan' })).toBe('')
      expect(behind).toEqual([words])
      // Where Codex does not say what the message is, the words are handed over all the same
      expect(JSON.parse(await hooked({ ...turn, hook_event_name: 'UserPromptSubmit' })).hookSpecificOutput.additionalContext).toBe(behindMark([words]))
      // A mark that joined a running turn started none: its words come with the next command's result, or as the turn would end
      behind = [words]
      expect(JSON.parse(await hooked({ ...turn, hook_event_name: 'PostToolUse' }))).toEqual({
        hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: behindMark([words]) },
      })
      behind = [words]
      expect(JSON.parse(await hooked({ ...turn, hook_event_name: 'Stop' }))).toEqual({ decision: 'block', reason: behindMark([words]) })
      // And with nothing behind a mark and no click, a turn ends as it did before
      expect(await hooked({ ...turn, hook_event_name: 'Stop' })).toBe('')
      // The connector is told that the agent has it only once the words have left the hook.
      // Here they are more than a pipe holds and nobody reads them yet, as when Codex is slow
      // to: a hook that died now would have handed over a part, and the whole is still kept
      const many = Array.from({ length: 40 }, (_, i) => `${words} ${i} ${'x'.repeat(8000)}`)
      for (const event of ['UserPromptSubmit', 'PostToolUse']) {
        behind = many
        taken.length = 0
        const slow = spawn(process.execPath, [program, 'hook', 'codex'], {
          cwd: m.home,
          env: { PATH: m.bin, HOME: m.home, IT_HOME: m.it, IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage' },
          stdio: ['pipe', 'pipe', 'ignore'],
        })
        const over = new Promise((resolve) => slow.on('close', resolve))
        slow.stdin.end(JSON.stringify({ ...turn, hook_event_name: event, prompt: MARK }))
        await new Promise((resolve) => setTimeout(resolve, 2500))
        expect([event, taken, behind.length]).toEqual([event, [], 40])
        // Read, it is all there, and only now is it said to be had
        let out = ''
        slow.stdout.on('data', (c) => (out += c))
        await over
        expect(JSON.parse(out).hookSpecificOutput.additionalContext).toBe(behindMark(many))
        expect(taken.length).toBe(40)
      }
    } finally {
      await new Promise((resolve) => connector.close(resolve))
    }
  })

  test('an update asked for at a terminal is counted as asked for and by why it changed nothing, and asking only whether one is out is not counted as asked for', async () => {
    const m = machine()
    // Run as the Node bundle, which an update does not replace: nothing is put in place
    await run(m, ['upgrade', '--check'], { IT_INSTALL_BASE: 'http://127.0.0.1:9' })
    const ran = await run(m, ['upgrade'], { IT_INSTALL_BASE: 'http://127.0.0.1:9' })
    expect(ran.code).not.toBe(0)
    const counted = readFileSync(path.join(m.it, 'usage.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { name: string; properties: Record<string, string> })
      .filter((c) => c.name.startsWith('upgrade.'))
    expect(counted.map((c) => [c.name, c.properties])).toEqual([
      ['upgrade.requested', { by: 'command', from: VERSION.split('-')[0] }],
      ['upgrade.failed', { by: 'command', from: VERSION.split('-')[0], reason: 'unsupported' }],
    ])
  })

  test('each command is counted by its own name, who ran it and how it ended, and never by what was typed after it', async () => {
    const m = machine()
    const b = await backend(m, ({ path: fn, args }) =>
      fn === 'tour:clear'
        ? { requested: [{ slug: 'tour-menu', job: 'tour-delete' }], kept: [], seen: 2 }
        : fn === 'deletions:get'
          ? { state: 'completed', job: args.job }
          : fn === 'artifacts:list'
            ? [{ slug: 'tour-menu', title: 'The It tour' }]
            : null,
    )
    try {
      await run(m, ['list'], b.env)
      await run(m, ['frobnicate', 'my-secret-plan'], b.env)
      await run(m, ['create'], b.env)
      await run(m, ['tour', 'clear'], b.env)
      const counted = readFileSync(path.join(m.it, 'usage.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { name: string; properties: Record<string, string> })
      const commands = counted.filter((c) => c.name === 'command.run')
      expect(commands.map((c) => [c.properties.command, c.properties.result])).toEqual([
        ['list', 'ok'],
        ['other', 'invalid'],
        ['create', 'invalid'],
        ['tour', 'ok'],
      ])
      // Run by this test, which is a script, or by the agent whose conversation the tests are run in
      for (const c of commands) expect(['script', 'person', 'claude-code', 'codex', 'openclaw', 'hermes', 'opencode', 'pi', 'other']).toContain(c.properties.by)
      for (const c of commands) expect(c.properties.took).toMatch(/second|minute/)
      // The tour that was cleared is counted as ended, with how many of its things had been shown
      expect(counted.filter((c) => c.name === 'tour.ended').map((c) => c.properties)).toEqual([{ seen: '2' }])
      expect(JSON.stringify(counted)).not.toContain('secret')
      expect(JSON.stringify(counted)).not.toContain('frobnicate')
    } finally {
      await b.close()
    }
  })

  test('a command that did part of what it was asked and ended badly is counted as that, and a wait that ended is counted too', async () => {
    const m = machine()
    const b = await backend(m, ({ path: fn, args }) => {
      if (fn === 'publish:begin') return { artifactId: 'artifact-1', slug: args.slug, version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      if (fn === 'publish:finish') return { slug: 'plan', version: 1, url: 'https://site.example/p/plan' }
      if (fn === 'displays:show') return new Refusal({ code: 'rate_limited', message: 'Too many of those at once. Try again in a moment.' })
      if (fn === 'artifacts:get') return { title: 'Plan' }
      if (fn === 'delivery:waiting') return []
      return null
    })
    try {
      // The page is published and could not be shown: the command says so and ends with 1
      const made = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>', '--open'], b.env)
      expect([made.code, printed(made).notShown.code]).toEqual([1, 'rate_limited'])
      // A wait in which nothing happened ends well
      const waited = await run(m, ['wait', '--id', 'plan', '--timeout', '0.2'], b.env)
      expect([waited.code, printed(waited)]).toEqual([0, { timedOut: true }])
      const commands = readFileSync(path.join(m.it, 'usage.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { name: string; properties: Record<string, string> })
        .filter((c) => c.name === 'command.run')
      expect(commands.map((c) => [c.properties.command, c.properties.result])).toEqual([
        ['create', 'error'],
        ['wait', 'ok'],
      ])
    } finally {
      await b.close()
    }
  })

  test('`it tour clear` uses the guarded backend mutation and reports preserved legacy pages', async () => {
    const m = machine()
    let state = 'retrying'
    let kept: string[] = ['tour-checklist']
    const b = await backend(m, ({ path: fn, args }) =>
      fn === 'deletions:get'
        ? { state, job: args.job }
        : fn === 'tour:clear'
          ? { requested: ['tour-menu', 'tour-whiteboard'].map((slug) => ({ slug, job: slug })), kept, seen: 2 }
          : null,
    )
    try {
      const pending = printed(await run(m, ['tour', 'clear'], b.env))
      expect(pending.deleted).toEqual([])
      expect(pending.pending.map((r: { requested: string; state: string }) => [r.requested, r.state])).toEqual([
        ['tour-menu', 'retrying'],
        ['tour-whiteboard', 'retrying'],
      ])
      expect(b.asked.map((x) => x.path)).toEqual(['tour:clear', 'deletions:get', 'deletions:get'])
      b.asked.length = 0
      state = 'completed'
      const cleared = await run(m, ['tour', 'clear'], b.env)
      expect([cleared.code, cleared.err]).toEqual([0, ''])
      expect(printed(cleared)).toMatchObject({ deleted: ['tour-menu', 'tour-whiteboard'], kept: ['tour-checklist'] })
      expect(printed(cleared).hint).toContain('Older tour pages are preserved too')
      expect(b.asked.map((x) => x.path)).toEqual(['tour:clear', 'deletions:get', 'deletions:get'])
      kept = []
      expect(printed(await run(m, ['tour', 'clear'], b.env))).toEqual({ deleted: ['tour-menu', 'tour-whiteboard'] })
    } finally {
      await b.close()
    }
  })

  test('tour commands never fall back to unguarded deletion or state changes on an older backend', async () => {
    const m = machine()
    const b = await backend(m, ({ path: fn, args }) => {
      if (fn === 'tour:clear' || fn === 'tour:seen' || fn === 'publish:begin')
        return new Refusal({ code: 'invalid', message: 'This backend does not support tour ownership.' })
      if (fn === 'artifacts:list') return [{ slug: 'tour-checklist', title: 'A checklist' }]
      if (fn === 'state:get') return { json: '{"added":[],"note":""}' }
      if (fn === 'artifacts:get') return { slug: args.slug, title: 'A checklist', version: 1 }
      return null
    })
    try {
      for (const args of [
        ['tour', 'clear'],
        ['tour', 'show', 'next'],
        ['tour', 'show', 'checklist'],
      ]) {
        const refused = await run(m, args, b.env)
        expect([refused.code, refused.out, error(refused).code]).toEqual([2, '', 'invalid'])
      }
      expect(b.asked.map((x) => x.path)).toEqual(['tour:clear', 'tour:seen', 'publish:begin'])
    } finally {
      await b.close()
    }
  })

  test('a tour finish conflict neither resets state nor shows a page the tour no longer owns', async () => {
    const m = machine()
    const b = await backend(m, ({ path: fn, args }) => {
      if (fn === 'publish:begin') return { artifactId: 'artifact-1', slug: args.slug, version: 2, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      if (fn === 'publish:finish') return new Refusal({ code: 'conflict', message: 'The page changed while the tour was publishing. Nothing was replaced.' })
      return null
    })
    try {
      const refused = await run(m, ['tour', 'show', 'chess'], b.env)
      expect([refused.code, refused.out, error(refused).code]).toEqual([1, '', 'conflict'])
      expect(b.asked.map((x) => x.path)).toEqual(['publish:begin', 'publish:finish', 'publish:abandon'])
      expect(b.asked[0]!.args).toMatchObject({ slug: 'tour-chess', tour: 'chess', state: '{"reply":"","note":""}' })
    } finally {
      await b.close()
    }
  })

  test('`it tour show` publishes its page from an agent app that does not say which conversation it is in, and takes the page for none', async () => {
    const m = machine()
    const b = await backend(m, ({ path: fn, args }) => {
      if (fn === 'artifacts:get' || fn === 'state:get') return new Refusal({ code: 'not_found', message: 'No such page.' })
      // The backend takes a page over only for a conversation, and refuses whoever asks that of it with none
      if (fn === 'publish:begin')
        return args.take && !args.session
          ? new Refusal({ code: 'invalid', message: 'Taking a page over only works from inside an agent conversation.' })
          : { artifactId: 'artifact-1', slug: args.slug, version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      if (fn === 'publish:finish') return { slug: 'tour-menu', version: 1, url: 'https://site.example/p/tour-menu' }
      if (fn === 'displays:show') return { displays: ['Desk'] }
      return null
    })
    try {
      const shown = await run(m, ['tour', 'show', 'menu'], b.env)
      expect([shown.code, shown.err]).toEqual([0, ''])
      expect(printed(shown)).toMatchObject({ id: 'tour-menu', shownOn: ['Desk'] })
      const begun = b.asked.find((x) => x.path === 'publish:begin')!.args
      expect([begun.slug, begun.session, begun.take]).toEqual(['tour-menu', undefined, undefined])
      // In a conversation, the page is that conversation's from then on, whoever showed it last
      b.asked.length = 0
      expect((await run(m, ['tour', 'show', 'menu'], { ...b.env, IT_HARNESS: 'pi', IT_SESSION: 'conversation-1' })).code).toBe(0)
      const taken = b.asked.find((x) => x.path === 'publish:begin')!.args
      expect([taken.session, taken.take]).toEqual([{ harness: 'pi', id: 'conversation-1' }, true])
    } finally {
      await b.close()
    }
  })

  test('`it tour show` reports a backend ownership refusal without uploading or showing anything', async () => {
    const m = machine()
    const b = await backend(m, ({ path: fn }) =>
      fn === 'publish:begin' ? new Refusal({ code: 'conflict', message: 'This id belongs to a page that the tour does not own. Nothing was replaced.' }) : null,
    )
    try {
      const refused = await run(m, ['tour', 'show', 'checklist'], b.env)
      expect([refused.code, refused.out, error(refused).code]).toEqual([1, '', 'conflict'])
      expect(b.asked.map((x) => x.path)).toEqual(['publish:begin'])
      expect(b.asked[0]!.args.tour).toBe('checklist')
    } finally {
      await b.close()
    }
  })

  test('deleting a page prints success only after content cleanup is confirmed, and status only queries', async () => {
    const m = machine()
    let state = 'retrying'
    const b = await backend(m, (asked) =>
      asked.path === 'artifacts:remove'
        ? { job: 'delete-1' }
        : { job: 'delete-1', state, attempts: 1, nextAt: 5000, completedAt: state === 'completed' ? 6000 : null },
    )
    try {
      const waiting = printed(await run(m, ['delete', 'plan'], b.env))
      expect(waiting).toMatchObject({ requested: 'plan', job: 'delete-1', state: 'retrying' })
      expect(waiting).not.toHaveProperty('deleted')
      state = 'completed'
      const done = printed(await run(m, ['delete', 'plan', '--status'], b.env))
      expect(done).toMatchObject({ deleted: 'plan', state: 'completed' })
      expect(b.asked.filter((x) => x.path === 'artifacts:remove')).toHaveLength(1)
      expect(b.asked.filter((x) => x.path === 'deletions:get').map((x) => x.args)).toEqual([{ job: 'delete-1' }, { slug: 'plan' }])
    } finally {
      await b.close()
    }
  })

  test('a slow status request is cancelled within the deletion deadline after an earlier poll', async () => {
    const m = machine()
    let polls = 0
    let requestedAt = 0
    const b = await backend(m, async (asked) => {
      if (asked.path === 'artifacts:remove') {
        requestedAt = performance.now()
        return { job: 'delete-1' }
      }
      if (asked.path === 'deletions:get' && ++polls === 1) {
        await new Promise((resolve) => setTimeout(resolve, 1000))
        return { job: 'delete-1', state: 'pending', attempts: 0, nextAt: null, completedAt: null }
      }
      return new Promise(() => {})
    })
    try {
      const ran = await run(m, ['delete', 'plan'], b.env)
      const elapsed = performance.now() - requestedAt
      expect(ran.code).toBe(0)
      expect(printed(ran)).toMatchObject({ requested: 'plan', job: 'delete-1', state: 'pending' })
      expect(printed(ran)).not.toHaveProperty('deleted')
      expect(polls).toBe(2)
      expect(elapsed).toBeGreaterThanOrEqual(4900)
      expect(elapsed).toBeLessThan(8000)
    } finally {
      await b.close()
    }
  })

  test('an earlier backend that gives no deletion receipt cannot be reported as completed', async () => {
    const m = machine()
    const b = await backend(m, () => null)
    try {
      const result = printed(await run(m, ['delete', 'plan'], b.env))
      expect(result).toMatchObject({ requested: 'plan', state: 'pending' })
      expect(result).not.toHaveProperty('deleted')
    } finally {
      await b.close()
    }
  })

  test('`it open` asks for ownership and showing in one transaction and reports its refusal', async () => {
    const m = machine()
    const b = await backend(m, (asked) =>
      asked.path === 'displays:show'
        ? new Refusal({ code: 'not_found', message: 'No display has that name.', noSuchDisplay: true } as never)
        : asked.path === 'displays:list'
          ? [{ name: 'Kitchen' }]
          : null,
    )
    try {
      const opened = await run(m, ['open', 'board', '--on', 'Kichen'], { ...b.env, CODEX_THREAD_ID: 'codex-today' })
      expect([opened.code, opened.out, error(opened).code]).toEqual([1, '', 'not_found'])
      expect(b.asked.filter((x) => x.path === 'artifacts:take')).toEqual([])
      expect(b.asked.find((x) => x.path === 'displays:show')!.args).toEqual({
        slug: 'board',
        display: 'Kichen',
        session: { harness: 'codex', id: 'codex-today' },
        agent: 'codex',
      })
    } finally {
      await b.close()
    }
  })

  test('`it open --on-id` asks for that display by its id alone, prints the ids it is shown on, and takes no page for a command with no conversation', async () => {
    const m = machine()
    const b = await backend(m, (asked) =>
      asked.path === 'displays:show'
        ? { displays: ['Desk'], displayIds: ['jh7desk'], notShown: [{ display: 'Laptop', displayId: 'k57laptop', reason: 'not_paired' }], took: false }
        : null,
    )
    b.config.answer = () => ({ protocol: 1, issuer: 'http://127.0.0.1:23001', takes: [TAKES.showById, TAKES.notifyById] })
    try {
      const opened = await run(m, ['open', 'board', '--on-id', 'jh7desk'], b.env)
      expect(opened.code).toBe(0)
      expect(printed(opened)).toMatchObject({
        id: 'board',
        shownOn: ['Desk'],
        shownDisplayIds: ['jh7desk'],
        notShownOn: [{ display: 'Laptop', displayId: 'k57laptop', reason: 'not_paired' }],
      })
      expect(b.asked.find((x) => x.path === 'displays:show')!.args).toEqual({ slug: 'board', displayId: 'jh7desk' })
      expect(b.asked.filter((x) => x.path === 'artifacts:take')).toEqual([])
    } finally {
      await b.close()
    }
  })

  test('`--on` and `--on-id` together, or either of them empty, are refused before anything is asked or published', async () => {
    const m = machine()
    const b = await backend(m, () => null)
    try {
      for (const words of [
        ['open', 'board', '--on', 'Desk', '--on-id', 'jh7desk'],
        ['open', 'board', '--on-id='],
        ['open', 'board', '--on=  '],
        ['notify', 'hello', '--on', 'Desk', '--on-id', 'jh7desk'],
        ['create', 'Board', '--html', '<p>hi</p>', '--open', '--on', 'Desk', '--on-id', 'jh7desk'],
        ['update', 'board', '--html', '<p>hi</p>', '--open', '--on-id='],
      ]) {
        const ran = await run(m, words, b.env)
        expect([words.join(' '), ran.code, error(ran).code]).toEqual([words.join(' '), 2, 'invalid'])
      }
      expect(b.asked).toEqual([])
      expect(b.uploads).toEqual([])
    } finally {
      await b.close()
    }
  })

  test('an id no display has is refused as not found, and the hint lists each display with its id', async () => {
    const m = machine()
    const b = await backend(m, (asked) =>
      asked.path === 'displays:show' || asked.path === 'notifications:send'
        ? new Refusal({ code: 'not_found', message: 'No display has that id.', noSuchDisplay: true } as never)
        : asked.path === 'displays:list'
          ? [
              { id: 'jh7desk', name: 'Desk' },
              { id: 'k57tv', name: 'TV' },
            ]
          : null,
    )
    b.config.answer = () => ({ protocol: 1, issuer: 'http://127.0.0.1:23001', takes: [TAKES.showById, TAKES.notifyById] })
    try {
      for (const words of [
        ['open', 'board', '--on-id', 'nope'],
        ['notify', 'hello', '--on-id', 'nope'],
      ]) {
        const ran = await run(m, words, b.env)
        expect([ran.code, error(ran).code, error(ran).message]).toEqual([1, 'not_found', 'No display has the id "nope".'])
        expect(error(ran).hint).toBe('Displays: "Desk" (jh7desk), "TV" (k57tv)')
      }
    } finally {
      await b.close()
    }
  })

  test('against an It of an earlier version, `--on-id` is refused before anything is sent or published, and never asked again by a name or for every display', async () => {
    const m = machine()
    // An earlier It fails a call with an argument it does not know, and says nothing of why. It
    // names no later form at its door, which is its word that it takes none of them
    const b = await backend(m, (asked) =>
      (asked.path === 'displays:show' || asked.path === 'notifications:send') && 'displayId' in asked.args ? SERVER_ERROR : null,
    )
    try {
      for (const words of [
        ['open', 'board', '--on-id', 'jh7desk'],
        ['notify', 'hello', '--on-id', 'jh7desk'],
        ['create', 'Board', '--html', '<p>hi</p>', '--open', '--on-id', 'jh7desk'],
        ['update', 'board', '--html', '<p>hi</p>', '--open', '--on-id', 'jh7desk'],
        ['tour', 'show', 'menu', '--on-id', 'jh7desk'],
      ]) {
        const ran = await run(m, words, b.env)
        expect([words.join(' '), ran.code, error(ran).code]).toEqual([words.join(' '), 2, 'invalid'])
        expect(error(ran).message).toContain('earlier version')
      }
      // Nothing was asked of It but whether it takes the form, and nothing was published
      expect(b.asked).toEqual([])
      expect(b.uploads).toEqual([])
      expect(b.config.asked).toBe(5)
    } finally {
      await b.close()
    }
  })

  test('where It cannot say whether it takes `--on-id`, nothing is sent or published, and the command is refused as offline', async () => {
    const m = machine()
    const b = await backend(m, (asked) => (asked.path === 'displays:show' ? { displays: ['Desk'], displayIds: ['jh7desk'], took: false } : { id: 'n1' }))
    try {
      // Its door answers with nothing It would say, as a door that is not It's does, while its functions can still be called
      b.config.answer = () => ({})
      for (const words of [
        ['open', 'board', '--on-id', 'jh7desk'],
        ['notify', 'hello', '--on-id', 'jh7desk'],
        ['create', 'Board', '--html', '<p>hi</p>', '--open', '--on-id', 'jh7desk'],
        ['update', 'board', '--html', '<p>hi</p>', '--open', '--on-id', 'jh7desk'],
        ['tour', 'show', 'menu', '--on-id', 'jh7desk'],
      ]) {
        const ran = await run(m, words, b.env)
        expect([words.join(' '), ran.code === 0, error(ran).code]).toEqual([words.join(' '), false, 'offline'])
      }
      expect(b.asked).toEqual([])
      expect(b.uploads).toEqual([])
      // Once It says it takes the form, the same command is sent, by the id alone
      b.config.answer = () => ({ protocol: 1, issuer: 'http://127.0.0.1:23001', takes: [TAKES.showById, TAKES.notifyById] })
      expect((await run(m, ['open', 'board', '--on-id', 'jh7desk'], b.env)).code).toBe(0)
      expect(b.asked.map((x) => x.args)).toEqual([{ slug: 'board', displayId: 'jh7desk' }])
    } finally {
      await b.close()
    }
  })

  test('`it open` with no display named says which display was chosen and why, and how to ask for another', async () => {
    const m = machine()
    const b = await backend(m, (asked) =>
      asked.path === 'displays:show'
        ? {
            displays: ['Desk'],
            displayIds: ['jh7desk'],
            notShown: [
              { display: 'TV', displayId: 'k57tv', reason: 'agents_off' },
              { display: 'Phone', displayId: 'p1', reason: 'not_chosen' },
              { display: 'Gym', displayId: 'g1', reason: 'locked' },
            ],
            took: false,
            chosen: 'open',
          }
        : null,
    )
    try {
      const opened = await run(m, ['open', 'board'], b.env)
      expect(b.asked.find((x) => x.path === 'displays:show')!.args).toEqual({ slug: 'board' })
      const said = printed(opened)
      expect(said).toMatchObject({ shownOn: ['Desk'], shownDisplayIds: ['jh7desk'] })
      expect(said.hint).toContain('No display was named, so it is shown on "Desk" alone')
      expect(said.hint).toContain('most recently used unlocked display')
      expect(said.hint).toContain('--everywhere')
    } finally {
      await b.close()
    }
  })

  test('`it open` gives the page’s link where no display brought it up or it went to a display whose site is closed, as `it create` gives it', async () => {
    const m = machine()
    let answer: Record<string, unknown> = {}
    const b = await backend(m, (asked) => (asked.path === 'displays:show' ? answer : null))
    try {
      // Sent to the display used last, whose site is closed: the person needs the link
      answer = { displays: ['Desk'], displayIds: ['jh7desk'], notShown: [], took: false, chosen: 'last_used', url: 'http://127.0.0.1:39000/p/board' }
      let said = printed(await run(m, ['open', 'board'], b.env))
      expect(said.hint).toContain('most recently used unlocked display')
      expect(said.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/p\/board$/)
      expect(said.hint).toContain('give them `url` in the chat')
      // At the place the owner chose for links, where It is reached there
      answer = { ...answer, link: 'http://studio.tail1234.ts.net:21000/p/board' }
      said = printed(await run(m, ['open', 'board'], b.env))
      expect(said.url).toBe('http://studio.tail1234.ts.net:21000/p/board')
      expect(said).not.toHaveProperty('urlNote')
      // And where that place is reached over https, in what a refusal says as well
      answer = { ...answer, link: 'https://studio.tail1234.ts.net:21002/p/board' }
      said = printed(await run(m, ['open', 'board'], b.env))
      expect(said.url).toBe('https://studio.tail1234.ts.net:21002/p/board')
      expect(said).not.toHaveProperty('urlNote')
      const kept = answer
      answer = { ...answer, displays: [], displayIds: [], notShown: [{ display: 'TV', displayId: 'k57tv', reason: 'not_paired' }] }
      expect(error(await run(m, ['open', 'board', '--on', 'TV'], b.env)).hint).toMatch(
        /give the user its link: https:\/\/studio\.tail1234\.ts\.net:21002\/p\/board$/,
      )
      answer = kept
      // Where it cannot be there, this machine's address, with why
      answer = { ...answer, link: undefined, unlinked: { to: 'tailnet', why: 'off' } }
      said = printed(await run(m, ['open', 'board'], b.env))
      expect(said.url).toMatch(/\/p\/board$/)
      expect(String(said.urlNote)).toContain('this url is the one this machine reaches It by')
      // Shown on no display at all, where none was named
      answer = {
        displays: [],
        displayIds: [],
        notShown: [{ display: 'TV', displayId: 'k57tv', reason: 'not_paired' }],
        took: false,
        url: 'http://127.0.0.1:39000/p/board',
      }
      said = printed(await run(m, ['open', 'board', '--everywhere'], b.env))
      expect(said.url).toMatch(/\/p\/board$/)
      expect(said.hint).toContain('give the user `url` in the chat')
      // Where the one display named shows nothing, the refusal carries the link
      const refused = await run(m, ['open', 'board', '--on', 'TV'], b.env)
      expect([refused.code, error(refused).code]).toEqual([1, 'not_paired'])
      expect(error(refused).hint).toMatch(/give the user its link: http:\/\/127\.0\.0\.1:\d+\/p\/board$/)
    } finally {
      await b.close()
    }
  })

  test('a refused `it open` gives the link with why it is not at the place chosen for links, by name and by id', async () => {
    const m = machine()
    const b = await backend(m, (asked) =>
      asked.path === 'displays:show'
        ? {
            displays: [],
            displayIds: [],
            notShown: [{ display: 'TV', displayId: 'k57tv', reason: 'agents_off' }],
            took: false,
            url: 'http://127.0.0.1:39000/p/board',
            unlinked: { to: 'tailnet', why: 'off' },
          }
        : null,
    )
    b.config.answer = () => ({ protocol: 1, issuer: 'http://127.0.0.1:23001', takes: [TAKES.showById, TAKES.notifyById] })
    try {
      for (const target of [
        ['--on', 'TV'],
        ['--on-id', 'k57tv'],
      ]) {
        const refused = await run(m, ['open', 'board', ...target], b.env)
        expect([target[0], refused.code, error(refused).code]).toEqual([target[0], 1, 'agents_off'])
        expect(error(refused).hint).toMatch(/Or give the user its link: http:\/\/127\.0\.0\.1:\d+\/p\/board Links are set to be at /)
        expect(error(refused).hint).toContain('this url is the one this machine reaches It by. Tell the user that when you give it.')
      }
    } finally {
      await b.close()
    }
  })

  test('a page sent to a display named that takes nothing now is refused as a notification is, with the same code, words and exit, and shown somewhere it is answered', async () => {
    const m = machine()
    let reason = 'agents_off'
    const b = await backend(m, (asked) =>
      asked.path === 'publish:begin'
        ? { artifactId: 'artifact-1', slug: 'board', version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
        : asked.path === 'publish:finish'
          ? { slug: 'board', version: 1, url: 'https://site.example/p/board' }
          : asked.path === 'displays:show'
            ? 'displayId' in asked.args && asked.args.displayId === 'shown'
              ? { displays: ['Desk'], displayIds: ['shown'], notShown: [], took: false }
              : { displays: [], displayIds: [], notShown: [{ display: 'TV', displayId: 'k57tv', reason }], took: false }
            : asked.path === 'notifications:send'
              ? new Refusal({ code: 'forbidden', message: 'That display takes nothing from agents now.', notSent: reason } as never)
              : null,
    )
    b.config.answer = () => ({ protocol: 1, issuer: 'http://127.0.0.1:23001', takes: [TAKES.showById, TAKES.notifyById] })
    try {
      for (const r of ['agents_off', 'not_paired']) {
        reason = r
        for (const target of [
          ['--on', 'TV'],
          ['--on-id', 'k57tv'],
        ]) {
          const opened = await run(m, ['open', 'board', ...target], b.env)
          const sent = await run(m, ['notify', 'hello', ...target], b.env)
          expect([opened.code, error(opened).code]).toEqual([sent.code, error(sent).code])
          expect([opened.code, error(opened).code]).toEqual([1, r])
          // The same sentence but for what was not done
          expect(error(opened).message.replace('It was shown nowhere.', 'Nothing was sent.')).toBe(error(sent).message)
        }
      }
      // Shown on the display named, it is answered as before
      const shown = await run(m, ['open', 'board', '--on-id', 'shown'], b.env)
      expect([shown.code, printed(shown).shownOn]).toEqual([0, ['Desk']])
      // And with --open, the page is published and only showing it is said to have failed, with a code that is not 0
      reason = 'agents_off'
      const created = await run(m, ['create', 'Board', '--html', '<p>hi</p>', '--open', '--on', 'TV'], b.env)
      expect(created.code).toBe(1)
      expect(printed(created).notShown).toMatchObject({ code: 'agents_off' })
    } finally {
      await b.close()
    }
  })

  test('`--everywhere` asks every display in so many words, `--on all` is the name "all", and neither goes with --on or --on-id', async () => {
    const m = machine()
    const b = await backend(m, (asked) =>
      asked.path === 'displays:show' && asked.args.display === 'all'
        ? new Refusal({ code: 'not_found', message: 'No display has that name.', noSuchDisplay: true } as never)
        : asked.path === 'displays:show'
          ? { displays: ['Desk', 'TV'], took: false }
          : asked.path === 'notifications:send'
            ? { id: 'n1', displays: ['Desk', 'TV'], displayIds: ['d', 't'], notShown: [] }
            : asked.path === 'displays:list'
              ? [{ id: 'd', name: 'Desk' }]
              : null,
    )
    b.config.answer = () => ({ protocol: 1, issuer: 'http://127.0.0.1:23001', takes: [TAKES.showEverywhere, TAKES.notifyEverywhere] })
    try {
      expect(printed(await run(m, ['open', 'board', '--everywhere'], b.env))).toMatchObject({ shownOn: ['Desk', 'TV'] })
      expect(b.asked.find((x) => x.path === 'displays:show')!.args).toEqual({ slug: 'board', everywhere: true })
      expect(printed(await run(m, ['notify', 'hi', '--everywhere'], b.env))).toEqual({ id: 'n1', sentTo: ['Desk', 'TV'], sentToIds: ['d', 't'] })
      expect(b.asked.find((x) => x.path === 'notifications:send')!.args).toEqual({ text: 'hi', everywhere: true })
      const named = await run(m, ['open', 'board', '--on', 'all'], b.env)
      expect([named.code, error(named).code]).toEqual([1, 'not_found'])
      expect(error(named).hint).toBe('Displays: "Desk". To ask every display, use --everywhere in place of --on.')
      for (const words of [
        ['open', 'board', '--everywhere', '--on', 'Desk'],
        ['notify', 'hi', '--everywhere', '--on-id', 'd'],
      ])
        expect(error(await run(m, words, b.env)).code).toBe('invalid')
    } finally {
      await b.close()
    }
  })

  test('against an It of an earlier version, `--everywhere` is asked again with no display named, which there is every display, and says so', async () => {
    const m = machine()
    const b = await backend(m, (asked) =>
      'everywhere' in asked.args
        ? SERVER_ERROR
        : asked.path === 'displays:show'
          ? { displays: ['Desk', 'TV'], notShown: [] }
          : asked.path === 'notifications:send'
            ? { id: 'n1' }
            : null,
    )
    try {
      const opened = printed(await run(m, ['open', 'board', '--everywhere'], b.env))
      expect(opened).toMatchObject({ shownOn: ['Desk', 'TV'] })
      expect(opened.hint).toContain('earlier version')
      expect(printed(await run(m, ['notify', 'hi', '--everywhere'], b.env))).toEqual({ id: 'n1', hint: expect.stringContaining('earlier version') })
      // Each was asked with no display named, and never in the form It said it does not take
      expect(b.asked.filter((x) => x.path === 'displays:show').map((x) => x.args)).toEqual([{ slug: 'board' }])
      expect(b.asked.filter((x) => x.path === 'notifications:send').map((x) => x.args)).toEqual([{ text: 'hi' }])
      // An It that says it takes it is not asked again, and its failure is said as it is
      b.config.answer = () => ({ protocol: 1, issuer: 'http://127.0.0.1:23001', takes: [TAKES.showEverywhere] })
      const failed = await run(m, ['open', 'board', '--everywhere'], b.env)
      expect([failed.code, error(failed).code]).toEqual([1, 'error'])
    } finally {
      await b.close()
    }
  })

  test('where It cannot say whether it takes `--everywhere`, nothing is sent or published, and the command is refused as offline', async () => {
    const m = machine()
    const b = await backend(m, (asked) => (asked.path === 'displays:show' ? { displays: ['Desk'], took: false } : { id: 'n1' }))
    try {
      b.config.answer = () => ({})
      for (const words of [
        ['open', 'board', '--everywhere'],
        ['notify', 'hello', '--everywhere'],
        ['create', 'Board', '--html', '<p>hi</p>', '--open', '--everywhere'],
        ['update', 'board', '--html', '<p>hi</p>', '--open', '--everywhere'],
        ['tour', 'show', 'menu', '--everywhere'],
      ]) {
        const ran = await run(m, words, b.env)
        expect([words.join(' '), ran.code === 0, error(ran).code]).toEqual([words.join(' '), false, 'offline'])
      }
      expect(b.asked).toEqual([])
      expect(b.uploads).toEqual([])
    } finally {
      await b.close()
    }
  })

  test('`it notify` to a display that takes nothing now, to none, or to a name two displays share, is refused with why, and nothing is sent', async () => {
    const m = machine()
    let refusal: Record<string, unknown> = {}
    const b = await backend(m, (asked) =>
      asked.path === 'notifications:send'
        ? new Refusal(refusal as never)
        : asked.path === 'displays:list'
          ? [
              { id: 'a1', name: 'TV', paired: true, agents: true },
              { id: 'b2', name: 'tv', paired: true, agents: false },
            ]
          : null,
    )
    b.config.answer = () => ({ protocol: 1, issuer: 'http://127.0.0.1:23001', takes: [TAKES.notifyById] })
    try {
      refusal = { code: 'forbidden', message: 'That display takes nothing from agents now.', notSent: 'agents_off' }
      let ran = await run(m, ['notify', 'hi', '--on', 'Kitchen'], b.env)
      expect([ran.code, error(ran).code, error(ran).message]).toEqual([1, 'agents_off', expect.stringContaining('Agents may not use "Kitchen"')])
      // One named by its id is named by the name the person knows it by, with the id, in the middle of the sentence
      ran = await run(m, ['notify', 'hi', '--on-id', 'b2'], b.env)
      expect(error(ran).message).toMatch(/^Agents may not use the display "tv" \(b2\): the user turned that off for it/)
      refusal = { code: 'forbidden', message: 'No display can take this notification now.', notSent: 'nowhere' }
      ran = await run(m, ['notify', 'hi'], b.env)
      expect([error(ran).code, error(ran).hint]).toEqual(['nowhere', '"tv" is closed to agents.'])
      refusal = { code: 'conflict', message: 'More than one display has that name.', sharedName: true }
      ran = await run(m, ['notify', 'hi', '--on', 'TV'], b.env)
      expect([error(ran).code, error(ran).message]).toEqual([
        'conflict',
        'More than one display is called "TV", so it is not clear which one is meant. Nothing was sent.',
      ])
      expect(error(ran).hint).toBe('Send it to one of them by its id, with --on-id <id>: "TV" (a1) and "tv" (b2)')
    } finally {
      await b.close()
    }
  })

  test('a page sent to a display named that is locked to another page is refused as one closed to agents is, and the agent is told to ask the user', async () => {
    const m = machine()
    const b = await backend(m, (asked) =>
      asked.path === 'publish:begin'
        ? { artifactId: 'artifact-1', slug: 'review', version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
        : asked.path === 'publish:finish'
          ? { slug: 'review', version: 1, url: 'https://site.example/p/review' }
          : asked.path === 'displays:show' && asked.args.everywhere
            ? { displays: ['Desk'], displayIds: ['d1'], notShown: [{ display: 'Gym', displayId: 'g1', reason: 'locked' }], took: false }
            : asked.path === 'displays:show'
              ? {
                  displays: [],
                  displayIds: [],
                  notShown: [{ display: 'Gym', displayId: 'g1', reason: 'locked' }],
                  took: false,
                  url: 'http://127.0.0.1:39000/p/review',
                }
              : null,
    )
    b.config.answer = () => ({ protocol: 1, issuer: 'http://127.0.0.1:23001', takes: [TAKES.showById, TAKES.showEverywhere] })
    try {
      for (const target of [
        ['--on', 'Gym'],
        ['--on-id', 'g1'],
      ]) {
        const refused = await run(m, ['open', 'review', ...target], b.env)
        expect([refused.code, error(refused).code]).toEqual([1, 'locked'])
        expect(error(refused).message).toContain('is locked to another page by the user, and keeps to it. It was shown nowhere.')
        expect(error(refused).hint).toContain('if the page belongs there, ask them to, and do not try another way')
        expect(error(refused).hint).toMatch(/give the user its link: http:\/\/127\.0\.0\.1:\d+\/p\/review$/)
      }
      // With --open, the page is published and only showing it is said to have failed, with a code that is not 0
      const created = await run(m, ['create', 'Review', '--html', '<p>hi</p>', '--open', '--on', 'Gym'], b.env)
      expect(created.code).toBe(1)
      expect(printed(created).notShown).toMatchObject({ code: 'locked' })
      // Asked of every display, it is shown on the others, and the locked one is said in the hint
      const everywhere = await run(m, ['open', 'review', '--everywhere'], b.env)
      expect([everywhere.code, printed(everywhere).shownOn]).toEqual([0, ['Desk']])
      expect(printed(everywhere).hint).toContain('"Gym" is locked to another page by the user')
    } finally {
      await b.close()
    }
  })

  test('`it notify --on-id` sends to that display by its id', async () => {
    const m = machine()
    const b = await backend(m, (asked) => (asked.path === 'notifications:send' ? { id: 'n1' } : null))
    b.config.answer = () => ({ protocol: 1, issuer: 'http://127.0.0.1:23001', takes: [TAKES.showById, TAKES.notifyById] })
    try {
      const ran = await run(m, ['notify', 'hello', '--on-id', 'jh7desk'], b.env)
      expect(ran.code).toBe(0)
      expect(b.asked.find((x) => x.path === 'notifications:send')!.args).toEqual({ text: 'hello', displayId: 'jh7desk' })
    } finally {
      await b.close()
    }
  })

  test.each([
    ['the machine It runs on', true],
    ['a machine that joined', false],
  ])(
    'on %s, the url printed is at the place the owner chose for links, and where It cannot be reached there it is this machine’s own, with a note that says why',
    async (_, here) => {
      const m = machine(true, here)
      const chosen = 'http://studio.tail1234.ts.net:21000/p/plan'
      let finished: Record<string, unknown> = {}
      const b = await backend(m, ({ path: fn, args }) => {
        if (fn === 'publish:begin') return { artifactId: 'artifact-1', slug: args.slug, version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
        // The backend names the site as the machine It runs on reaches it
        if (fn === 'publish:finish') return { slug: 'plan', version: 1, url: `${SITE}/p/plan`, ...finished }
        return null
      })
      /** Where this machine reaches the site: by its own name on the machine It runs on, and at the door it was told of on one that joined. */
      const own = here ? `${SITE}/p/plan` : `${b.url}/p/plan`
      const made = async () => printed(await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>'], b.env))
      try {
        // Nothing chosen: this machine's own, as ever, and nothing said of it
        expect(await made()).toMatchObject({ url: own })
        expect(await made()).not.toHaveProperty('urlNote')
        // Chosen, and It can be reached there: the link is there on either machine, and is not taken for the site's on this one
        finished = { link: chosen }
        const linked = await made()
        expect([linked.url, 'urlNote' in linked]).toEqual([chosen, false])
        // Chosen, and It cannot be reached there just now: this machine's own, and why
        finished = { unlinked: { to: 'tailnet', why: 'off' } }
        const fell = await made()
        expect(fell.url).toBe(own)
        expect(fell.urlNote).toBe(
          'Links are set to be at It’s name on the tailnet, and It cannot be reached there now: it answers only the machine it runs on. So this url is the one this machine reaches It by. Tell the user that when you give it.',
        )
        finished = { unlinked: { to: 'network', why: 'kept_to_tailnet' } }
        expect((await made()).urlNote).toContain(
          'Links are set to be at It’s address on the network, and It cannot be reached there now: it is kept to the tailnet.',
        )
        // What is no page's link on the site is not given as one
        for (const link of [
          'javascript:alert(1)',
          'http://studio.tail1234.ts.net:21000/elsewhere',
          'https://studio.tail1234.ts.net:21002/elsewhere',
          'ftp://x/p/plan',
        ]) {
          finished = { link }
          expect([link, (await made()).url]).toEqual([link, own])
        }
        // A link at the tailnet's https address, which \`it https on\` gives, is one
        finished = { link: 'https://studio.tail1234.ts.net:21002/p/plan' }
        expect((await made()).url).toBe('https://studio.tail1234.ts.net:21002/p/plan')
      } finally {
        await b.close()
      }
    },
  )

  test('an explicit publishing label is distinguished from the inferred app name', async () => {
    const m = machine()
    const b = await backend(m, ({ path: fn }) =>
      fn === 'artifacts:get'
        ? { title: 'Plan' }
        : fn === 'publish:begin'
          ? { artifactId: 'artifact-1', slug: 'plan', version: 2, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
          : fn === 'publish:finish'
            ? { slug: 'plan', version: 2, url: `${b.url}/p/plan` }
            : null,
    )
    try {
      const env = { ...b.env, CODEX_THREAD_ID: 'label-conversation' }
      expect((await run(m, ['update', 'plan', '--html', '<p>hi</p>'], env)).code).toBe(0)
      expect(b.asked.findLast((x) => x.path === 'publish:begin')!.args).toMatchObject({ agent: 'codex' })
      expect(b.asked.findLast((x) => x.path === 'publish:begin')!.args.agentExplicit).toBeUndefined()
      expect((await run(m, ['update', 'plan', '--html', '<p>hi</p>', '--agent', 'New label'], env)).code).toBe(0)
      expect(b.asked.findLast((x) => x.path === 'publish:begin')!.args).toMatchObject({ agent: 'New label', agentExplicit: true })
    } finally {
      await b.close()
    }
  })

  test('a publication recovers a lost answer once in place and across another invocation', async () => {
    const m = machine()
    let committed = false
    let loss = 1
    let title = 'Original'
    const identities: unknown[] = []
    const b = await backend(m, (asked) => {
      if (asked.path === 'artifacts:get') return { title }
      if (asked.path === 'publish:begin' || asked.path === 'publish:resume') {
        identities.push(asked.args.operation)
        return { artifactId: 'artifact-1', slug: 'plan', version: 1, upload: { url: `${b.url}/upload/`, grant: committed ? '' : 'a-grant' } }
      }
      if (asked.path === 'publish:finish') {
        committed = true
        if (loss-- > 0) return Symbol.for('drop-answer')
        return { slug: 'plan', version: 1, url: `${b.url}/p/plan` }
      }
      return null
    })
    try {
      const args = ['update', 'plan', '--html', '<p>hi</p>']
      const first = await run(m, args, b.env)
      expect([first.code, printed(first).version, b.uploads.length]).toEqual([0, 1, 1])
      committed = false
      loss = 3
      expect((await run(m, args, b.env)).code).toBe(1)
      expect(b.asked.filter((x) => x.path === 'publish:abandon')).toEqual([])
      const uploads = b.uploads.length
      title = 'A newer publication changed this title'
      loss = 0
      const recovered = await run(m, args, b.env)
      expect([recovered.code, printed(recovered).version, b.uploads.length]).toEqual([0, 1, uploads])
      expect(identities[1]).toBe(identities[2])
      expect(identities[0]).not.toBe(identities[1])
      expect(readdirSync(path.join(m.it, 'publication-pending'))).toEqual([])
    } finally {
      await b.close()
    }
  })

  test('a concurrent command leaves the receipt alone while the first begin is still being recorded', async () => {
    const m = machine()
    let release!: () => void
    let reached!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const beginning = new Promise<void>((resolve) => (reached = resolve))
    let committed = false
    let lost = 3
    const b = await backend(m, async ({ path: fn }) => {
      if (fn === 'publish:begin') {
        reached()
        await held
      }
      if (fn === 'publish:resume' && !committed) return new Refusal({ code: 'not_found', message: 'That publication is not recorded.' })
      if (fn === 'publish:begin' || fn === 'publish:resume')
        return { artifactId: 'artifact-1', slug: 'plan', version: 1, upload: { url: `${b.url}/upload/`, grant: committed ? '' : 'a-grant' } }
      if (fn === 'publish:finish') {
        committed = true
        if (lost-- > 0) return Symbol.for('drop-answer')
        return { slug: 'plan', version: 1, url: `${b.url}/p/plan` }
      }
      return null
    })
    const args = ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>']
    const first = run(m, args, b.env)
    try {
      await beginning
      const folder = path.join(m.it, 'publication-pending')
      const file = path.join(folder, readdirSync(folder).find((name) => name.endsWith('.json'))!)
      const pending = readFileSync(file, 'utf8')
      const concurrent = await run(m, args, b.env)
      expect([concurrent.code, error(concurrent).code]).toEqual([1, 'busy'])
      expect(readFileSync(file, 'utf8')).toBe(pending)
      expect(b.asked.filter((x) => x.path === 'publish:resume')).toHaveLength(0)
      release()
      expect((await first).code).toBe(1)
      expect(readFileSync(file, 'utf8')).toBe(pending)
      const recovered = await run(m, args, b.env)
      expect([recovered.code, printed(recovered).version, b.uploads.length]).toEqual([0, 1, 1])
      expect(b.asked.filter((x) => x.path === 'publish:begin')).toHaveLength(1)
      expect(b.asked.filter((x) => x.path === 'publish:abandon')).toEqual([])
      expect(b.asked.filter((x) => x.path === 'publish:resume').every((x) => x.args.operation === JSON.parse(pending).operation)).toBe(true)
      expect(readdirSync(folder)).toEqual([])
    } finally {
      release()
      await first
      await b.close()
    }
  })

  test('a concurrent command cannot abandon the publication while its uploader is still working', async () => {
    const m = machine()
    let reached!: () => void
    let release!: () => void
    const uploading = new Promise<void>((resolve) => (reached = resolve))
    const held = new Promise<void>((resolve) => (release = resolve))
    let uploads = 0
    let abandoned = false
    const b = await backend(m, ({ path: fn }) => {
      if (fn === 'publish:begin' || fn === 'publish:resume')
        return { artifactId: 'artifact-1', slug: 'plan', version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      if (fn === 'publish:abandon') abandoned = true
      if (fn === 'publish:finish')
        return abandoned ? new Refusal({ code: 'conflict', message: 'That publication was abandoned.' }) : { slug: 'plan', version: 1, url: `${b.url}/p/plan` }
      return null
    })
    b.upload.answer = async () => {
      if (++uploads !== 1) return 400
      reached()
      await held
      return 200
    }
    const args = ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>']
    const first = run(m, args, b.env)
    try {
      await uploading
      const folder = path.join(m.it, 'publication-pending')
      const file = path.join(folder, readdirSync(folder).find((name) => name.endsWith('.json'))!)
      const pending = readFileSync(file, 'utf8')
      const concurrent = await run(m, args, b.env)
      expect([concurrent.code, error(concurrent).code]).toEqual([1, 'busy'])
      expect(readFileSync(file, 'utf8')).toBe(pending)
      expect([uploads, abandoned]).toEqual([1, false])
      release()
      const done = await first
      expect([done.code, printed(done).version]).toEqual([0, 1])
      expect(b.asked.filter((x) => x.path.startsWith('publish:')).map((x) => x.path)).toEqual(['publish:begin', 'publish:finish'])
      expect(readdirSync(folder)).toEqual([])
    } finally {
      release()
      await first
      await b.close()
    }
  })

  test.each(['not_found', 'rate_limited'])('an uncertain begin answered with %s keeps its identity when recovery still finds nothing', async (refusal) => {
    const m = machine()
    const b = await backend(m, ({ path: fn }) =>
      fn === 'publish:begin'
        ? new Refusal({ code: refusal, message: 'The publication could not be prepared.' })
        : new Refusal({ code: 'not_found', message: 'That publication is not recorded.' }),
    )
    try {
      const args = ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>']
      expect((await run(m, args, b.env)).code).toBe(1)
      const folder = path.join(m.it, 'publication-pending')
      expect(readdirSync(folder)).toHaveLength(1)
      const file = path.join(folder, readdirSync(folder).find((name) => name.endsWith('.json'))!)
      const pending = readFileSync(file, 'utf8')
      const operation = JSON.parse(pending).operation
      expect((await run(m, args, b.env)).code).toBe(1)
      // Recovery found nothing, so the publication was begun again, under the same identity, and that was not known either
      expect(JSON.parse(readFileSync(file, 'utf8')).operation).toBe(operation)
      expect(b.asked.filter((x) => x.path === 'publish:begin').map((x) => x.args.operation)).toEqual([operation, operation])
      expect(b.asked.filter((x) => x.path === 'publish:resume')).toHaveLength(3)
      expect(b.uploads).toEqual([])
      writeFileSync(file, JSON.stringify({ ...JSON.parse(pending), at: 0 }))
      const calls = b.asked.length
      expect(error(await run(m, args, b.env)).code).toBe('conflict')
      expect(b.asked).toHaveLength(calls)
      expect(existsSync(file)).toBe(true)
    } finally {
      await b.close()
    }
  })

  test('a publication tried while It was not running is published by the same command once It answers', async () => {
    const m = machine()
    const args = ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>', '--state', '{"a":1}']
    // Nothing listens where It would: the command fails, and leaves its receipt behind
    const gone = await backend(m)
    await gone.close()
    const down = await run(m, args, gone.env)
    expect([down.code, error(down).code]).toEqual([1, 'offline'])
    const folder = path.join(m.it, 'publication-pending')
    const file = path.join(folder, readdirSync(folder).find((name) => name.endsWith('.json'))!)
    const operation = JSON.parse(readFileSync(file, 'utf8')).operation
    // It answers now, and knows only the publications that reached it
    const known = new Set<unknown>()
    let finished = 0
    const b = await backend(m, ({ path: fn, args: sent }) => {
      if (fn === 'publish:resume' && !known.has(sent.operation)) return new Refusal({ code: 'not_found', message: 'That publication is not recorded.' })
      if (fn === 'publish:begin') known.add(sent.operation)
      if (fn === 'publish:begin' || fn === 'publish:resume')
        return { artifactId: 'artifact-1', slug: 'plan', version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      if (fn === 'publish:finish') {
        finished++
        return { slug: 'plan', version: 1, url: `${b.url}/p/plan` }
      }
      return null
    })
    try {
      const up = await run(m, args, b.env)
      expect([up.code, printed(up).version, b.uploads.length, finished]).toEqual([0, 1, 1, 1])
      expect(b.asked.filter((x) => x.path === 'publish:begin').map((x) => x.args.operation)).toEqual([operation])
      expect(b.asked.findLast((x) => x.path === 'publish:begin')!.args).toMatchObject({ slug: 'plan', state: '{"a":1}' })
      expect(readdirSync(folder)).toEqual([])
    } finally {
      await b.close()
    }
  })

  test('a publication begun again after recovery found nothing keeps its receipt where It has that identity for another request', async () => {
    const m = machine()
    const args = ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>']
    const gone = await backend(m)
    await gone.close()
    expect((await run(m, args, gone.env)).code).toBe(1)
    const folder = path.join(m.it, 'publication-pending')
    const file = path.join(folder, readdirSync(folder).find((name) => name.endsWith('.json'))!)
    const operation = JSON.parse(readFileSync(file, 'utf8')).operation
    const b = await backend(m, ({ path: fn }) =>
      fn === 'publish:begin'
        ? new Refusal({ code: 'conflict', message: 'That publication identity was used for another request.' })
        : new Refusal({ code: 'not_found', message: 'That publication is not recorded.' }),
    )
    try {
      const ran = await run(m, args, b.env)
      expect([ran.code, error(ran).code, error(ran).message]).toEqual([1, 'unavailable', 'The publication could not be confirmed.'])
      expect(error(ran).hint).toContain('`it list`')
      expect(JSON.parse(readFileSync(file, 'utf8')).operation).toBe(operation)
      expect(b.asked.filter((x) => x.path === 'publish:begin').map((x) => x.args.operation)).toEqual([operation])
      expect(b.uploads).toEqual([])
    } finally {
      await b.close()
    }
  })

  test('a publication begun again after recovery found nothing reports a refusal of what was asked as it is, and lets its receipt go', async () => {
    const m = machine()
    const args = ['tour', 'show', 'checklist']
    const gone = await backend(m)
    await gone.close()
    expect((await run(m, args, gone.env)).code).toBe(1)
    const folder = path.join(m.it, 'publication-pending')
    expect(readdirSync(folder).filter((name) => name.endsWith('.json'))).toHaveLength(1)
    const message = 'This id belongs to a page that the tour does not own, or the page changed while the tour was publishing.'
    const b = await backend(m, ({ path: fn }) =>
      fn === 'publish:begin'
        ? new Refusal({ code: 'conflict', message, settled: true } as never)
        : fn === 'publish:resume'
          ? new Refusal({ code: 'not_found', message: 'That publication is not recorded.' })
          : null,
    )
    try {
      const ran = await run(m, args, b.env)
      expect([ran.code, error(ran).code, error(ran).message]).toEqual([1, 'conflict', message])
      expect(readdirSync(folder).filter((name) => name.endsWith('.json'))).toEqual([])
      expect(b.uploads).toEqual([])
    } finally {
      await b.close()
    }
  })

  test('a begin that reached It and whose answer was lost is resumed, and never begun a second time', async () => {
    const m = machine()
    let begun: unknown
    let lose = 1
    const b = await backend(m, ({ path: fn, args: sent }) => {
      if (fn === 'publish:resume' && sent.operation !== begun) return new Refusal({ code: 'not_found', message: 'That publication is not recorded.' })
      if (fn === 'publish:begin') {
        begun = sent.operation
        if (lose-- > 0) return Symbol.for('drop-answer')
      }
      if (fn === 'publish:begin' || fn === 'publish:resume')
        return { artifactId: 'artifact-1', slug: 'plan', version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      if (fn === 'publish:finish') return { slug: 'plan', version: 1, url: `${b.url}/p/plan` }
      return null
    })
    try {
      const args = ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>']
      expect((await run(m, args, b.env)).code).toBe(1)
      const folder = path.join(m.it, 'publication-pending')
      expect(readdirSync(folder)).toHaveLength(1)
      const recovered = await run(m, args, b.env)
      expect([recovered.code, printed(recovered).version, b.uploads.length]).toEqual([0, 1, 1])
      expect(b.asked.filter((x) => x.path === 'publish:begin')).toHaveLength(1)
      expect(b.asked.filter((x) => x.path === 'publish:resume').map((x) => x.args.operation)).toEqual([begun])
      expect(b.asked.filter((x) => x.path === 'publish:finish')).toHaveLength(1)
      expect(readdirSync(folder)).toEqual([])
    } finally {
      await b.close()
    }
  })

  test('a publication receipt that cannot be read stops the command, which asks It nothing and leaves the receipt as it is', async () => {
    const m = machine()
    const gone = await backend(m)
    await gone.close()
    const args = ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>']
    expect((await run(m, args, gone.env)).code).toBe(1)
    const folder = path.join(m.it, 'publication-pending')
    const file = path.join(folder, readdirSync(folder).find((name) => name.endsWith('.json'))!)
    writeFileSync(file, '{"operation": "not')
    const b = await backend(m, () => ({ artifactId: 'artifact-1', slug: 'plan', version: 1, upload: { url: `${b.url}/upload/`, grant: '' } }))
    try {
      const ran = await run(m, args, b.env)
      expect([ran.code, error(ran).code]).toEqual([1, 'record_unread'])
      expect(b.asked.filter((x) => x.path.startsWith('publish:'))).toEqual([])
      expect(readFileSync(file, 'utf8')).toBe('{"operation": "not')
    } finally {
      await b.close()
    }
  })

  test.each(['publish:resume', 'publish:finish'])('a lost completion keeps its receipt when %s is rate limited', async (limited) => {
    const m = machine()
    let committed = false
    let lost = limited === 'publish:resume' ? 3 : 1
    let blocked = true
    const b = await backend(m, ({ path: fn }) => {
      if (fn === limited && committed && lost <= 0 && blocked)
        return new Refusal({ code: 'rate_limited', message: 'Too many requests. Try again in a moment.' })
      if (fn === 'publish:begin' || fn === 'publish:resume')
        return { artifactId: 'artifact-1', slug: 'plan', version: 1, upload: { url: `${b.url}/upload/`, grant: committed ? '' : 'a-grant' } }
      if (fn === 'publish:finish') {
        committed = true
        if (lost-- > 0) return Symbol.for('drop-answer')
        return { slug: 'plan', version: 1, url: `${b.url}/p/plan` }
      }
      return null
    })
    try {
      const args = ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>']
      expect((await run(m, args, b.env)).code).toBe(1)
      const folder = path.join(m.it, 'publication-pending')
      expect(readdirSync(folder)).toHaveLength(1)
      const file = path.join(folder, readdirSync(folder).find((name) => name.endsWith('.json'))!)
      const pending = readFileSync(file, 'utf8')
      expect((await run(m, args, b.env)).code).toBe(1)
      expect(readFileSync(file, 'utf8')).toBe(pending)
      blocked = false
      const recovered = await run(m, args, b.env)
      expect([recovered.code, printed(recovered).version, b.uploads.length]).toEqual([0, 1, 1])
      expect(b.asked.filter((x) => x.path === 'publish:begin')).toHaveLength(1)
      expect(b.asked.filter((x) => x.path === 'publish:abandon')).toEqual([])
      expect(readdirSync(folder)).toEqual([])
    } finally {
      await b.close()
    }
  })

  test('`it patch`, `it set` and `it create` read their JSON from a file, which reads the same whatever the shell did to the command line', async () => {
    const m = machine()
    const b = await backend(m, ({ path: fn, args }) => {
      if (fn === 'publish:begin') return { artifactId: 'artifact-1', slug: args.slug, version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      if (fn === 'publish:finish') return { slug: 'plan', version: 1, url: 'https://site.example/p/plan' }
      return { revision: 2 }
    })
    try {
      const sentFor = async (words: string[]) => {
        b.asked.length = 0
        const ran = await run(m, words, b.env)
        expect([words, ran.code, ran.err]).toEqual([words, 0, ''])
        return b.asked
      }
      const patched = async (words: string[]) => (await sentFor(words)).find((x) => x.path === 'state:patch')!.args
      // Written as an agent's own tool writes it, in UTF-8, and as Windows PowerShell 5.1 writes it,
      // with Out-File in UTF-16 and with Set-Content -Encoding UTF8 behind the mark of UTF-8
      const patch = { note: 'café, two words', n: 7 }
      writeFileSync(path.join(m.home, 'plain.json'), JSON.stringify(patch))
      writeFileSync(path.join(m.home, 'utf16.json'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`${JSON.stringify(patch)}\r\n`, 'utf16le')]))
      const be = Buffer.from(`${JSON.stringify(patch)}\r\n`, 'utf16le')
      for (let i = 0; i < be.length; i += 2) [be[i], be[i + 1]] = [be[i + 1]!, be[i]!]
      writeFileSync(path.join(m.home, 'utf16be.json'), Buffer.concat([Buffer.from([0xfe, 0xff]), be]))
      writeFileSync(path.join(m.home, 'marked.json'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`${JSON.stringify(patch)}\r\n`)]))
      for (const file of ['plain.json', 'utf16.json', 'utf16be.json', 'marked.json']) {
        expect([file, JSON.parse(String((await patched(['patch', 'plan', '--file', file])).patch))]).toEqual([file, patch])
        expect([file, await patched(['patch', 'plan', '--file', path.join(m.home, file), '--replace', '--if-revision', '3'])]).toEqual([
          file,
          { slug: 'plan', patch: JSON.stringify(patch), replace: true, baseRevision: 3 },
        ])
      }
      // `it set` takes its value from a file as JSON, whatever it is
      writeFileSync(path.join(m.home, 'list.json'), '["a","b c"]\n')
      expect(await patched(['set', 'plan', 'steps.list', '--file', 'list.json'])).toEqual({ slug: 'plan', patch: '{"steps":{"list":["a","b c"]}}' })
      writeFileSync(path.join(m.home, 'text.json'), '"[beta]"')
      expect(await patched(['set', 'plan', 'label', '--file', 'text.json', '--if-revision', '4'])).toEqual({
        slug: 'plan',
        patch: '{"label":"[beta]"}',
        baseRevision: 4,
      })
      for (const [written, patch] of [
        ['null', '{"label":null}'],
        ['true', '{"label":true}'],
        ['""', '{"label":""}'],
      ] as const) {
        writeFileSync(path.join(m.home, 'value.json'), written)
        expect([written, (await patched(['set', 'plan', 'label', '--file', 'value.json'])).patch]).toEqual([written, patch])
      }
      // `it create` takes the state it starts with from a file
      const begun = (await sentFor(['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>', '--state-file', 'utf16.json'])).find(
        (x) => x.path === 'publish:begin',
      )!
      expect(JSON.parse(String(begun.args.state))).toEqual(patch)
    } finally {
      await b.close()
    }
  })

  test('`it patch`, `it set` and `it create` do not read JSON through a link, which could point at any file on the machine', async () => {
    const m = machine()
    const b = await backend(m, () => ({ revision: 2 }))
    try {
      // A project can carry a state.json that is really a link to a private file elsewhere
      const secret = path.join(m.home, 'elsewhere', 'secret.json')
      mkdirSync(path.dirname(secret), { recursive: true })
      writeFileSync(secret, '{"token":"made-up-private"}')
      symlinkSync(secret, path.join(m.home, 'state.json'))
      for (const words of [
        ['patch', 'plan', '--file', 'state.json'],
        ['set', 'plan', 'imported', '--file', 'state.json'],
        ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>', '--state-file', 'state.json'],
      ]) {
        b.asked.length = 0
        const ran = await run(m, words, b.env)
        expect([words, ran.code, error(ran).code]).toEqual([words, 2, 'invalid'])
        expect(error(ran).message).toContain('is a link')
        expect(b.asked.filter((x) => x.path === 'state:patch' || x.path === 'publish:begin')).toEqual([])
      }
    } finally {
      await b.close()
    }
  })
  test('a patch from a file is sent without waiting for standard input, which an agent app may hold open', async () => {
    const m = machine()
    const b = await backend(m, () => ({ revision: 2 }))
    try {
      writeFileSync(path.join(m.home, 'patch.json'), '{"a":1}')
      const ran = await new Promise<Ran>((resolve) => {
        execFile(
          process.execPath,
          [program, 'patch', 'plan', '--file', 'patch.json'],
          { cwd: m.home, env: { PATH: m.bin, HOME: m.home, IT_HOME: m.it, IT_TELEMETRY_ENABLED: 'false', ...b.env }, timeout: 10_000 },
          (err, out, stderr) => resolve({ code: err ? ((err as { code?: number }).code ?? null) : 0, signal: null, out, err: stderr }),
        )
        // Standard input is left open, and nothing is written to it
      })
      expect([ran.code, ran.err]).toEqual([0, ''])
      expect(b.asked.find((x) => x.path === 'state:patch')!.args).toEqual({ slug: 'plan', patch: '{"a":1}' })
    } finally {
      await b.close()
    }
  })

  test('a file of JSON larger than one request carries is refused for its size, before it is read', async () => {
    const m = machine()
    const b = await backend(m, () => ({ revision: 2 }))
    try {
      const big = path.join(m.home, 'big.json')
      writeFileSync(big, '')
      // A file of that length with nothing written in it, which takes no room on the disk
      truncateSync(big, UPLOAD.requestBytes + 1)
      const ran = await run(m, ['patch', 'plan', '--file', 'big.json'], b.env)
      expect([ran.code, error(ran)]).toEqual([1, { code: 'limit', message: 'big.json is larger than this command reads (25 MB).' }])
      expect(b.asked.filter((x) => x.path === 'state:patch')).toEqual([])
    } finally {
      await b.close()
    }
  })

  test('JSON from a file that is not there, not text, not JSON or given twice is refused, and nothing is sent', async () => {
    const m = machine()
    const b = await backend(m, () => ({ revision: 2 }))
    try {
      writeFileSync(path.join(m.home, 'ok.json'), '{"a":1}')
      writeFileSync(path.join(m.home, 'array.json'), '[1]')
      writeFileSync(path.join(m.home, 'broken.json'), '{"a":')
      // Set-Content in Windows PowerShell 5.1 writes in the system's own code page, which is not UTF-8: it is not guessed at
      writeFileSync(path.join(m.home, 'ansi.json'), Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0x63, 0x61, 0x66, 0xe9, 0x22, 0x7d]))
      mkdirSync(path.join(m.home, 'folder.json'))
      for (const [words, said] of [
        [['patch', 'plan', '--file', 'missing.json'], { code: 'invalid', message: 'No such file: missing.json' }],
        [['patch', 'plan', '--file', 'folder.json'], { code: 'invalid', message: 'folder.json is not an ordinary file.' }],
        [['patch', 'plan', '--file', ''], { code: 'invalid', message: 'Say which file the patch is in.' }],
        [
          ['patch', 'plan', '--file', 'ansi.json'],
          { code: 'invalid', message: 'ansi.json is not text in UTF-8 or UTF-16.', hint: 'Write the file again in UTF-8.' },
        ],
        [['patch', 'plan', '--file', 'broken.json'], { code: 'invalid', message: 'The patch in broken.json is not valid JSON.' }],
        [['patch', 'plan', '--file', 'array.json'], { code: 'invalid', message: 'A patch is a JSON object.' }],
        [['set', 'plan', 'a', '--file', 'broken.json'], { code: 'invalid', message: 'The value in broken.json is not valid JSON.' }],
        [['create', 'Plan', '--html', '<p>hi</p>', '--state-file', 'array.json'], { code: 'invalid', message: 'The state in array.json is a JSON object.' }],
        [['create', 'Plan', '--html', '<p>hi</p>', '--state-file', 'missing.json'], { code: 'invalid', message: 'No such file: missing.json' }],
        [
          ['patch', 'plan', '{"a":1}', '--file', 'ok.json'],
          {
            code: 'invalid',
            message: 'The patch is given once, on the command line or with --file, and this command was given both.',
            hint: "Usage: it patch <id> ('<json>' | --file <path>) [--replace] [--if-revision <n>]",
          },
        ],
        [
          ['set', 'plan', 'a', '1', '--file', 'ok.json'],
          {
            code: 'invalid',
            message: 'The value is given once, after the key or with --file, and this command was given both.',
            hint: 'Usage: it set <id> <key> (<value> | --file <path>) [--if-revision <n>]',
          },
        ],
        [
          ['create', 'Plan', '--html', '<p>hi</p>', '--state', '{}', '--state-file', 'ok.json'],
          { code: 'invalid', message: 'The starting state is given once, with --state or with --state-file, and this command was given both.' },
        ],
      ] as const) {
        b.asked.length = 0
        const ran = await run(m, [...words], b.env)
        expect([words, ran.code, ran.out, error(ran)]).toEqual([words, 2, '', said])
        expect(b.asked.filter((x) => x.path === 'state:patch' || x.path.startsWith('publish:'))).toEqual([])
      }
    } finally {
      await b.close()
    }
  })

  test('JSON that a shell took the double quotes out of is refused, never guessed back, and the refusal names the file form', async () => {
    const m = machine()
    const b = await backend(m, () => ({ revision: 2 }))
    try {
      const SHELL = 'as when a shell takes them out of an argument'
      for (const [words, said] of [
        // `it patch plan '{"number":4}'`, as PowerShell 5.1 hands it over
        [
          ['patch', 'plan', '{number:4}'],
          {
            code: 'invalid',
            message: `The patch is not valid JSON: it has no double quotes, ${SHELL}.`,
            hint: 'Write the JSON to a file and run `it patch plan --file <path>`, which works the same in every shell.',
          },
        ],
        // `it patch plan '{"note":"two words"}'`
        [
          ['patch', 'plan', '{note:two', 'words}'],
          {
            code: 'invalid',
            message: 'It does not know what to do with "words}".',
            hint: "Usage: it patch <id> ('<json>' | --file <path>) [--replace] [--if-revision <n>] If your shell split the JSON at a space, write it to a file and run `it patch plan --file <path>`.",
          },
        ],
        // `it patch plan '{\"note\":\"two words\"}'`, split at the space and not unquoted
        [
          ['patch', 'plan', '{"note":"two', 'words"}'],
          {
            code: 'invalid',
            message: 'It does not know what to do with "words"}".',
            hint: "Usage: it patch <id> ('<json>' | --file <path>) [--replace] [--if-revision <n>] If your shell split the JSON at a space, write it to a file and run `it patch plan --file <path>`.",
          },
        ],
        // JSON that is wrong for another reason still names the file form, without blaming the shell
        [
          ['patch', 'plan', '{"a":1,}'],
          {
            code: 'invalid',
            message: 'The patch is not valid JSON.',
            hint: 'Write the JSON to a file and run `it patch plan --file <path>`, which works the same in every shell.',
          },
        ],
        // A Windows path written with single backslashes, which JSON does not read: the refusal says why, and names no file, where it would be as wrong
        [
          ['patch', 'plan', String.raw`{"folder":"D:\work"}`],
          {
            code: 'invalid',
            message:
              'The patch is not valid JSON: a backslash inside a JSON string is written twice, and this arrived with one: write two, or forward slashes, as in "D:/work".',
          },
        ],
        // The same, as Windows PowerShell 5.1 hands it on where It cannot read it back whole, since it is not JSON on the line either
        [
          ['patch', 'plan', String.raw`{folder:D:\work}`],
          {
            code: 'invalid',
            message: `The patch is not valid JSON: it has no double quotes, ${SHELL}. Its backslash is wrong too: a backslash inside a JSON string is written twice, and this arrived with one: write two, or forward slashes, as in "D:/work".`,
            hint: 'Write the JSON to a file and run `it patch plan --file <path>`, which works the same in every shell.',
          },
        ],
        [
          ['set', 'plan', 'cfg', String.raw`{folder:C:\Users\ana}`],
          {
            code: 'invalid',
            message: String.raw`The value {folder:C:\Users\ana} begins and ends as JSON does, but is not JSON and has no double quotes, ${SHELL}. Its backslash is wrong too: a backslash inside a JSON string is written twice, and this arrived with one: write two, or forward slashes, as in "D:/work". Nothing was changed.`,
            hint: 'Write the JSON to a file and run `it set plan cfg --file <path>`, which works the same in every shell. To set this very text, write it in the file as a JSON string.',
          },
        ],
        [
          ['create', 'Plan', '--html', '<p>hi</p>', '--state', '{a:b c}'],
          {
            code: 'invalid',
            message: `--state is not valid JSON: it has no double quotes, ${SHELL}.`,
            hint: 'Write the JSON to a file and run `it create … --state-file <path>`, which works the same in every shell.',
          },
        ],
        // `it create Plan --state '{\"note\":\"two words\"}'`, split at the space
        [
          ['create', 'Plan', '--html', '<p>hi</p>', '--state', '{"note":"two', 'words"}'],
          {
            code: 'invalid',
            message: 'It does not know what to do with "words"}".',
            hint: 'Usage: it create "<title>" [--id <id>] (--file f | --dir d | --html "<…>" | pipe) If your shell split the JSON of --state at a space, write it to a file and give it with `--state-file <path>`.',
          },
        ],
        // Text that begins and ends with brackets is refused on every system, and the refusal says how to set it
        [
          ['set', 'plan', 'label', '[beta]'],
          {
            code: 'invalid',
            message: `The value [beta] begins and ends as JSON does, but is not JSON and has no double quotes, ${SHELL}. Nothing was changed.`,
            hint: 'Write the JSON to a file and run `it set plan label --file <path>`, which works the same in every shell. To set this very text, write it in the file as a JSON string.',
          },
        ],
        // `it set plan list '["a","b c"]'`, which would otherwise have put the text "[a,b c]" on the page
        [
          ['set', 'plan', 'list', '[a,b', 'c]'],
          {
            code: 'invalid',
            message: `The value [a,b c] begins and ends as JSON does, but is not JSON and has no double quotes, ${SHELL}. Nothing was changed.`,
            hint: 'Write the JSON to a file and run `it set plan list --file <path>`, which works the same in every shell. To set this very text, write it in the file as a JSON string.',
          },
        ],
        [
          ['set', 'plan', 'steps', '{build:done}'],
          {
            code: 'invalid',
            message: `The value {build:done} begins and ends as JSON does, but is not JSON and has no double quotes, ${SHELL}. Nothing was changed.`,
            hint: 'Write the JSON to a file and run `it set plan steps --file <path>`, which works the same in every shell. To set this very text, write it in the file as a JSON string.',
          },
        ],
      ] as const) {
        b.asked.length = 0
        const ran = await run(m, [...words], b.env)
        expect([words, ran.code, ran.out, error(ran)]).toEqual([words, 2, '', said])
        expect(b.asked.filter((x) => x.path === 'state:patch' || x.path.startsWith('publish:'))).toEqual([])
      }
      // What is text, or JSON, on the command line is set as before
      for (const [words, patch] of [
        [['set', 'plan', 'note', '[beta]', 'release'], '{"note":"[beta] release"}'],
        [['set', 'plan', 'list', '["a","b c"]'], '{"list":["a","b c"]}'],
        [['set', 'plan', 'list', '[]'], '{"list":[]}'],
        [['set', 'plan', 'n', '4'], '{"n":4}'],
        [['patch', 'plan', '{"note":"two words"}'], '{"note":"two words"}'],
      ] as const) {
        b.asked.length = 0
        const ran = await run(m, [...words], b.env)
        expect([words, ran.code, b.asked.find((x) => x.path === 'state:patch')?.args.patch]).toEqual([words, 0, patch])
      }
    } finally {
      await b.close()
    }
  })

  test('`it patch --replace=false` merges, and only a switch that is on replaces the whole state', async () => {
    const m = machine()
    const b = await backend(m, () => ({ revision: 2 }))
    try {
      const sent = async (...flags: string[]) => {
        b.asked.length = 0
        const ran = await run(m, ['patch', 'plan', '{"a":1}', ...flags], b.env)
        expect([flags, ran.code]).toEqual([flags, 0])
        return b.asked.find((x) => x.path === 'state:patch')!.args
      }
      expect(await sent('--replace=false')).toEqual({ slug: 'plan', patch: '{"a":1}' })
      expect(await sent()).toEqual({ slug: 'plan', patch: '{"a":1}' })
      expect(await sent('--replace')).toEqual({ slug: 'plan', patch: '{"a":1}', replace: true })
      expect(await sent('--replace=true')).toEqual({ slug: 'plan', patch: '{"a":1}', replace: true })
      // And a word left after it is refused before anything is sent
      b.asked.length = 0
      expect((await run(m, ['patch', 'plan', '{"a":1}', '--replace', 'false'], b.env)).code).toBe(2)
      expect(b.asked).toEqual([])
    } finally {
      await b.close()
    }
  })

  test('`it create --take=false` leaves a page with the conversation that has it, and `--take=true` takes it', async () => {
    const m = machine()
    const b = await backend(m, ({ path: fn }) =>
      fn === 'publish:begin'
        ? { artifactId: 'artifact-1', slug: 'plan', version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
        : fn === 'publish:finish'
          ? { slug: 'plan', version: 1, url: 'https://site.example/p/plan' }
          : null,
    )
    try {
      const begun = async (...flags: string[]) => {
        b.asked.length = 0
        const ran = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>', ...flags], b.env)
        expect([flags, ran.code]).toEqual([flags, 0])
        return b.asked.find((x) => x.path === 'publish:begin')!.args
      }
      expect(await begun('--take=false')).not.toHaveProperty('take')
      expect(await begun()).not.toHaveProperty('take')
      expect(await begun('--take=true')).toMatchObject({ take: true })
      expect(await begun('--take')).toMatchObject({ take: true })
    } finally {
      await b.close()
    }
  })
})

describe('a network change taken by the running service', () => {
  const TAILNET_ONLY = "{tailscale0:[{address:'100.64.0.1',family:'IPv4',internal:false}]}"
  async function changing(answer: (read: number, network: boolean) => unknown, initialTailnet = true, interfaces = TAILNET_ONLY, initialNetwork = true) {
    const m = machine(true, true)
    const held = await holdBase(58_000, 10)
    const settings = () => JSON.parse(readFileSync(path.join(m.it, 'service.json'), 'utf8')) as { network: boolean }
    writeFileSync(
      path.join(m.it, 'service.json'),
      JSON.stringify({
        port: held.base,
        network: initialNetwork,
        tailnet: initialTailnet,
        instanceSecret: 'a'.repeat(64),
        adminKey: 'it-000000000000|made-up',
        sessionSecret: 'made-up',
      }),
    )
    let reads = 0
    const answering = (port: number) =>
      new Promise<http.Server>((resolve) => {
        const server = http.createServer((req, res) => {
          req.resume().on('end', () => {
            if (req.url === '/health') return res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true,"it":true}')
            const value = answer(++reads, settings().network)
            const body =
              value instanceof Refusal
                ? { status: 'error', errorData: value.data, errorMessage: 'refused', logLines: [] }
                : { status: 'success', value, logLines: [] }
            res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
          })
        })
        server.listen(port, '127.0.0.1', () => resolve(server))
      })
    const servers = await Promise.all([held.base, held.base + PORTS.backendApi].map(answering))
    const clock = path.join(m.home, 'network-clock.mjs')
    // Only the network's polling waits move this clock, so requests still take their usual time.
    writeFileSync(
      clock,
      `import os from 'node:os'; os.networkInterfaces = () => (${interfaces}); let offset = 0; const now = Date.now; Date.now = () => now() + offset; const later = setTimeout; globalThis.setTimeout = (run, ms, ...args) => later(() => { if (ms === 200) offset += 5000; run(...args) }, ms === 200 || ms === 2500 ? 1 : ms)\n`,
    )
    return {
      settings,
      reads: () => reads,
      run: (to = 'on') => run(m, ['network', to], {}, process.execPath, ['--import', pathToFileURL(clock).href]),
      ask: () => run(m, ['network'], {}, process.execPath, ['--import', pathToFileURL(clock).href]),
      close: async () => {
        await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
        await held.release()
      },
    }
  }

  test('looks again until the service reports the requested policy, though networking was on already', async () => {
    const door = await changing((read) => ({ on: true, wanted: true, tailnet: read < 4, internet: false }))
    try {
      const ran = await door.run()
      expect([ran.code, printed(ran).network, door.reads()]).toEqual([0, true, 4])
    } finally {
      await door.close()
    }
  })

  test('narrowing access waits for the service to report the tailnet policy', async () => {
    const door = await changing((read) => ({ on: true, wanted: true, tailnet: read >= 4 }), false)
    try {
      const ran = await door.run('tailscale')
      expect([ran.code, printed(ran).network, door.reads()]).toEqual([0, true, 4])
    } finally {
      await door.close()
    }
  })

  test('says that the network could not listen and leaves it off where reopening the door falls back to this machine', async () => {
    const door = await changing((read, network) => ({ on: read < 3 && network, wanted: network, tailnet: read < 3 }))
    try {
      const ran = await door.run()
      expect(ran.code).toBe(1)
      expect([ran.code, ran.out, error(ran).code, door.settings().network]).toEqual([1, '', 'cannot_listen', false])
    } finally {
      await door.close()
    }
  })

  test('does not take the network on from a service of an earlier It, which says nothing of the internet and listens on every address, and says to start It again', async () => {
    // What the service before this one reported: on, wanted, and not kept to the tailnet
    const door = await changing(() => ({ on: true, wanted: true, tailnet: false }))
    try {
      const ran = await door.run()
      expect([ran.code, ran.out, error(ran).code, door.settings().network]).toEqual([1, '', 'not_confirmed', true])
      expect(error(ran).hint).toContain('The service that is running is of an earlier It')
      // Asked how it stands, it says the same, and does not say that It keeps the internet out
      const asked = await door.ask()
      expect(asked.code).toBe(0)
      expect(asked.err).toContain('The service that is running is of an earlier It')
      expect(asked.err).not.toContain('does not answer the internet')
      // Kept to the tailnet, which an earlier It did as this one does, it is taken
      const tailnet = await changing(() => ({ on: true, wanted: true, tailnet: true }))
      try {
        expect((await tailnet.run('tailscale')).code).toBe(0)
      } finally {
        await tailnet.close()
      }
      // And so is answering the internet too, which such a service already does: it is not told that starting again keeps It to private addresses
      const internet = await changing(() => ({ on: true, wanted: true, tailnet: false }))
      try {
        const ran = await internet.run('internet')
        expect([ran.code, printed(ran)]).toMatchObject([0, { network: true, internet: true }])
        expect(ran.err).not.toContain('The service that is running is of an earlier It')
      } finally {
        await internet.close()
      }
    } finally {
      await door.close()
    }
  })

  test('an earlier service whose functions say no policy at all is not said to keep the internet out', async () => {
    const door = await changing(() => ({ on: true, wanted: true }))
    try {
      // Turned on, the change is not confirmed, since nothing says which policy was applied
      expect(error(await door.run()).code).toBe('not_confirmed')
      const asked = await door.ask()
      expect(asked.code).toBe(0)
      expect(asked.err).toContain('The service that is running is of an earlier It')
      expect(asked.err).not.toContain('does not answer the internet')
    } finally {
      await door.close()
    }
  })

  test('says that It does not answer the internet where the running service confirms it keeps the internet out', async () => {
    const door = await changing(() => ({ on: true, wanted: true, tailnet: false, internet: false }), false)
    try {
      const asked = await door.ask()
      expect(asked.code).toBe(0)
      expect(asked.err).toContain('It does not answer the internet')
      expect(asked.err).not.toContain('has not confirmed')
      expect(printed(asked).confirmed).toBeUndefined()
    } finally {
      await door.close()
    }
  })

  for (const report of ['unavailable', 'answering the internet'])
    test(`does not say that It keeps the internet out where the running service's policy is ${report}`, async () => {
      const door = await changing(
        () =>
          report === 'unavailable'
            ? new Refusal({ code: 'unavailable', message: 'The report is not available.' })
            : { on: true, wanted: true, tailnet: false, internet: true },
        false,
      )
      try {
        const asked = await door.ask()
        expect(asked.code).toBe(0)
        expect(asked.err).not.toContain('does not answer the internet')
        expect(asked.err).toContain('has not confirmed that it applied this setting')
        expect(printed(asked).confirmed).toBe(false)
      } finally {
        await door.close()
      }
    })

  test('says the tailnet and off settings as done where the running service confirms them', async () => {
    const tailnet = await changing(() => ({ on: true, wanted: true, tailnet: true, internet: false }))
    try {
      const asked = await tailnet.ask()
      expect([asked.code, printed(asked).tailnet, printed(asked).confirmed]).toEqual([0, true, undefined])
      expect(asked.err).toContain('The network is on, for your tailnet only.')
      expect(asked.err).not.toContain('has not confirmed')
    } finally {
      await tailnet.close()
    }
    const off = await changing(() => ({ on: false, wanted: false }), false, TAILNET_ONLY, false)
    try {
      const asked = await off.ask()
      expect([asked.code, printed(asked).network, printed(asked).confirmed]).toEqual([0, false, undefined])
      expect(asked.err).toContain('The network is off. It answers this machine only.')
    } finally {
      await off.close()
    }
  })

  for (const report of ['unavailable', 'answering the internet'])
    test(`does not say that It is kept to the tailnet where the running service's policy is ${report}`, async () => {
      const door = await changing(() =>
        report === 'unavailable'
          ? new Refusal({ code: 'unavailable', message: 'The report is not available.' })
          : { on: true, wanted: true, tailnet: false, internet: true },
      )
      try {
        const asked = await door.ask()
        expect([asked.code, printed(asked).confirmed]).toEqual([0, false])
        expect(asked.err).not.toContain('for your tailnet only')
        expect(asked.err).toContain('has not confirmed that it applied this setting')
      } finally {
        await door.close()
      }
    })

  for (const report of ['unavailable', 'still on'])
    test(`does not say that It answers this machine only where the running service's door is ${report}`, async () => {
      const door = await changing(
        () =>
          report === 'unavailable'
            ? new Refusal({ code: 'unavailable', message: 'The report is not available.' })
            : { on: true, wanted: true, tailnet: false, internet: true },
        false,
        TAILNET_ONLY,
        false,
      )
      try {
        const asked = await door.ask()
        expect([asked.code, printed(asked).network, printed(asked).confirmed]).toEqual([0, false, false])
        expect(asked.err).not.toContain('It answers this machine only')
        expect(asked.err).toContain('has not confirmed that it applied this setting')
      } finally {
        await door.close()
      }
    })

  test('a machine with no private address while an earlier service runs is not said to keep the internet out', async () => {
    const door = await changing(() => ({ on: true, wanted: true, tailnet: false }), false, "{eth0:[{address:'203.0.113.5',family:'IPv4',internal:false}]}")
    try {
      const asked = await door.ask()
      expect(asked.code).toBe(0)
      expect(asked.err).toContain('this machine has no private address on a network just now')
      expect(asked.err).toContain('The service that is running is of an earlier It')
      expect(asked.err).not.toContain('does not answer the internet')
    } finally {
      await door.close()
    }
  })

  test('says that the running service has not taken a policy it still reports differently', async () => {
    const door = await changing(() => ({ on: true, wanted: true, tailnet: true }))
    try {
      const ran = await door.run()
      expect([ran.code, ran.out, error(ran).code]).toEqual([1, '', 'not_taken'])
      expect(door.reads()).toBeGreaterThan(2)
    } finally {
      await door.close()
    }
  })

  for (const report of ['unsaid', 'unavailable'])
    test(`reports an unconfirmed network setting where the applied policy is ${report}`, async () => {
      const door = await changing(() =>
        report === 'unsaid' ? { on: true, wanted: true } : new Refusal({ code: 'unavailable', message: 'The report is not available.' }),
      )
      try {
        const ran = await door.run()
        expect([ran.code, ran.out, error(ran).code, door.settings().network]).toEqual([1, '', 'not_confirmed', true])
        expect(door.reads()).toBe(2)
      } finally {
        await door.close()
      }
    })
  test('network off waits for actual closure even when an older report has no policy', async () => {
    const door = await changing((read, network) => ({ on: read < 4, wanted: network }))
    try {
      const ran = await door.run('off')
      expect([ran.code, printed(ran).network, door.reads()]).toEqual([0, false, 4])
    } finally {
      await door.close()
    }
  })
})

describe.skipIf(process.platform === 'win32' || !python)('failures at a terminal and through a pipe', () => {
  test('missing pages, invalid options and backend refusals keep the same codes while people get sentences', async () => {
    const m = machine()
    const b = await backend(
      m,
      ({ path: fn }) =>
        new Refusal(
          fn === 'state:patch'
            ? { code: 'conflict', message: 'The state has changed. Read it and try again.' }
            : { code: 'not_found', message: 'No such page.' },
        ),
    )
    try {
      for (const args of [
        ['read', 'missing'],
        ['set', 'plan', 'count', '1', '--replace'],
        ['set', 'plan', 'count', '1', '--repalce'],
        ['set', 'plan', 'count', '1', '--if-revision', '2'],
      ]) {
        const piped = await run(m, args, b.env)
        const problem = error(piped)
        const expected = `${[problem.message, problem.hint].filter(Boolean).join('\n')}\n`
        const human = await atTerminal(m, args, b.env)
        expect([human.code, human.shown]).toEqual([piped.code, expected])
        for (const [words, env] of [
          [[...args, '--json'], b.env],
          [args, { ...b.env, IT_HARNESS: 'pi', IT_SESSION: 'a-conversation' }],
        ] as const) {
          const json = await atTerminal(m, [...words], env)
          expect([json.code, JSON.parse(json.shown)]).toEqual([piped.code, { error: problem }])
        }
      }
    } finally {
      await b.close()
    }
  })
})

describe.skipIf(process.platform === 'win32' || !python)('the lists a person asks for at a terminal', () => {
  test('`it list`, `it displays` and `it whoami` are said in lines a person can read, and are JSON for a program and for an agent', async () => {
    const m = machine()
    const now = Date.now()
    const b = await backend(m, (asked) =>
      asked.path === 'artifacts:list'
        ? [
            {
              id: 'internal-1',
              slug: 'counter',
              title: 'Counter',
              agent: 'pi',
              machine: 'the desk',
              pending: 2,
              updatedAt: now - 3 * 60_000,
              session: { harness: 'pi', id: 's1' },
            },
            { id: 'internal-2', slug: 'board', title: 'Tic-tac-toe', agent: 'claude-code', machine: 'the desk', pending: 0, updatedAt: now - 2 * 3_600_000 },
            {
              id: 'internal-3',
              slug: 'plan',
              title: 'Trip plan',
              shownAs: 'Lisbon',
              workspace: 'wtrip0000000000000000',
              face: true,
              agent: 'pi',
              machine: 'the desk',
              pending: 0,
              updatedAt: now - 3 * 3_600_000,
            },
          ]
        : asked.path === 'displays:list'
          ? [{ id: 'd1', name: 'Kitchen', paired: true, lastSeenAt: now - 10_000 }]
          : asked.path === 'machines:me'
            ? { id: 'machine-1', name: 'the desk', wanted: ['pi'], harnesses: [{ id: 'pi', addon: 'connected' }], wakes: [{ harness: 'pi', since: 1 }] }
            : null,
    )
    try {
      expect((await atTerminal(m, ['list'], b.env)).shown.split('\n')).toEqual([
        '3 pages, the newest first:',
        '  counter  Counter      Pi on the desk                  3 min ago  2 waiting',
        '  board    Tic-tac-toe  Claude Code on the desk         2 h ago',
        // One that a workspace shows is named as the site names it
        '  plan     Lisbon       Pi on the desk, in a workspace  3 h ago',
        '',
      ])
      expect((await atTerminal(m, ['displays'], b.env)).shown.split('\n')).toEqual([
        '1 display:',
        '  Kitchen  paired  seen just now  d1',
        'A display is named with --on "<name>", or by the id beside it with --on-id <id>.',
        '',
      ])
      expect((await atTerminal(m, ['whoami'], b.env)).shown.split('\n')).toEqual([
        'It knows this machine as “the desk”.',
        'Connected here: Pi.',
        'Closed conversations are reopened for: Pi.',
        '',
      ])
      // Read by a program, and asked for as JSON at a terminal, they are the JSON they always were
      expect(printed(await run(m, ['list'], b.env)).map((p: { id: string }) => p.id)).toEqual(['counter', 'board', 'plan'])
      expect(JSON.parse((await atTerminal(m, ['list', '--json'], b.env)).shown).length).toBe(3)
      // And for an agent whose app gives its commands a terminal: the mark the app puts on them says who is reading
      expect(JSON.parse((await atTerminal(m, ['list'], { ...b.env, PI_SESSION_ID: 'a-conversation' })).shown).length).toBe(3)
      expect(JSON.parse((await atTerminal(m, ['displays'], { ...b.env, CODEX_THREAD_ID: 'a-thread' })).shown)[0].name).toBe('Kitchen')
    } finally {
      await b.close()
    }
  })
})

describe.skipIf(process.platform === 'win32')('words a person types that It knows by other names', () => {
  test('a word for something It does under another name is answered with the command that does it, and the refusal is otherwise as it was', async () => {
    const m = machine(false)
    const running =
      '`it serve` runs It in this terminal, and `it service install | uninstall | status | logs` registers it to run in the background, takes it away, says how it is, or prints what it wrote down. Run `it help` for every command.'
    const status = '`it status` says whether It is running, where its site is, and what is connected. Run `it help` for every command.'
    const setup = '`it setup` sets It up on this machine and connects your agent apps. Run `it help` for every command.'
    const logs = '`it service logs` prints what the background service last wrote down. Run `it help` for every command.'
    for (const [word, hint] of [
      ['start', running],
      ['stop', running],
      ['restart', running],
      ['run', running],
      [
        'pair',
        '`it site` opens the site in a browser on this machine and pairs that browser. Other screens are paired from there. Run `it help` for every command.',
      ],
      ['logs', logs],
      ['log', logs],
      ['install', setup],
      ['connect', setup],
      ['doctor', status],
      ['check', status],
      ['show', '`it open <id>` brings a page up on a display, and `it create` publishes one. Run `it help` for every command.'],
      ['publish', '`it create` publishes a page, and `it open <id>` brings it up on a display. Run `it help` for every command.'],
      ['-V', '`it version` says which version of It this is. Run `it help` for every command.'],
      ['nonsense', 'Run `it help`.'],
      ['Start', 'Run `it help`.'],
    ] as const) {
      const ran = await run(m, [word])
      expect(ran.code, word).toBe(2)
      expect(ran.out, word).toBe('')
      // The JSON an agent reads keeps its shape: only the hint's words are new
      expect(JSON.parse(ran.err.trim()), word).toEqual({ error: { code: 'invalid', message: `No such command: ${word}`, hint } })
    }
    // A near word runs nothing and writes nothing
    expect(existsSync(path.join(m.it, 'usage.jsonl'))).toBe(false)
  })
})

describe.skipIf(process.platform === 'win32')('-h after a command', () => {
  test('does what --help after it does', async () => {
    const m = machine(false)
    const help = await run(m, ['--help'])
    expect(help.out).toContain('it tour --guide')
    for (const words of [
      [],
      ['setup'],
      ['tour'],
      ['status'],
      ['tour', 'show'],
      ['tour', 'answer'],
      ['patch'],
      ['service', 'install'],
      ['network', 'on'],
      ['runs', 'clear'],
      ['create', '--open'],
    ]) {
      const long = await run(m, [...words, '--help'])
      const short = await run(m, [...words, '-h'])
      expect([short.code, short.out, short.err], words.join(' ')).toEqual([0, long.out, ''])
      expect(short.out).toBe(help.out)
    }
    // Before a command's first value, with its values after it, it is still the help
    expect((await run(m, ['patch', '-h', 'board', '{"a":1}'])).out).toBe(help.out)
    // After --, -h is a word like any other
    expect(error(await run(m, ['status', '--', '-h'])).message).toBe('It does not know what to do with "-h".')
  })

  test('after a value it is a word of that value, which a command that takes no more words refuses', async () => {
    const m = machine(false)
    for (const word of ['-h', '--help'])
      for (const words of [
        ['create', 'A title', word],
        ['tour', 'show', 'menu', word],
        ['open', 'board', word],
        ['patch', 'board', word],
        ['wait', '--timeout', '5', word],
      ]) {
        const ran = await run(m, words)
        expect([words, ran.code, ran.out]).toEqual([words, 2, ''])
        expect(error(ran).message, words.join(' ')).toBe(`It does not know what to do with "${word}".`)
        expect(error(ran).hint, words.join(' ')).toMatch(new RegExp(` To see the help, put ${word} straight after \`it ${words[0]}\`\\.$`))
      }
  })

  test('the hint after a refused word for help names -h or --help, never a word that would turn the help off and run the command', async () => {
    const m = machine(false)
    const help = (await run(m, ['--help'])).out
    for (const [word, ask] of [
      ['-h', '-h'],
      ['--help', '--help'],
      ['--help=yes', '--help'],
      ['--help=false', '--help'],
      ['--help=no', '--help'],
      ['--help=0', '--help'],
    ] as const) {
      const ran = await run(m, ['delete', 'board', word])
      expect([word, ran.code, ran.out]).toEqual([word, 2, ''])
      expect(error(ran).message).toBe(`It does not know what to do with "${word}".`)
      expect(error(ran).hint).toMatch(new RegExp(` To see the help, put ${ask} straight after \`it delete\`\\.$`))
      // Doing as the hint says prints the help, and deletes nothing
      const followed = await run(m, ['delete', ask, 'board'])
      expect([word, followed.code, followed.out === help]).toEqual([word, 0, true])
    }
  })

  test('a word for help with no word of the text before it is refused by `it say`, `it notify` and `it set`, and after -- is the text', async () => {
    const m = machine()
    const b = await backend(m, (asked) =>
      asked.path === 'notifications:send'
        ? { id: 'n1', displays: ['Desk'], displayIds: ['d'], notShown: [] }
        : asked.path === 'state:patch'
          ? { revision: 2 }
          : null,
    )
    try {
      for (const [word, ask] of [
        ['-h', '-h'],
        ['--help', '--help'],
        ['--help=false', '--help'],
      ] as const) {
        b.asked.length = 0
        for (const [words, as] of [
          [['notify', '--on', 'Kitchen', word], 'text'],
          [['notify', '--id', 'board', word, 'for', 'help'], 'text'],
          [['say', 'board', word], 'text'],
          [['set', 'board', 'note', word], 'value'],
        ] as const) {
          const ran = await run(m, [...words], b.env)
          expect([words, ran.code, ran.out]).toEqual([words, 2, ''])
          expect(error(ran).message, words.join(' ')).toBe(`It does not know what to do with "${word}".`)
          expect(error(ran).hint, words.join(' ')).toContain(
            ` To see the help, put ${ask} straight after \`it ${words[0]}\`. To give ${word} as the ${as}, put -- before it.`,
          )
        }
        expect(b.asked).toEqual([])
        // After --, the word is the whole of the text or the value
        expect((await run(m, ['say', 'board', '--', word], b.env)).code).toBe(0)
        expect(b.asked.find((x) => x.path === 'artifacts:say')?.args).toEqual({ slug: 'board', text: word })
        expect((await run(m, ['notify', '--', word], b.env)).code).toBe(0)
        expect(b.asked.find((x) => x.path === 'notifications:send')?.args).toEqual({ text: word })
        expect((await run(m, ['set', 'board', 'note', '--', word], b.env)).code).toBe(0)
        expect(b.asked.find((x) => x.path === 'state:patch')?.args).toEqual({ slug: 'board', patch: JSON.stringify({ note: word }) })
        // With a word of the text before it, it is text as written
        b.asked.length = 0
        expect((await run(m, ['say', 'board', 'press', word, 'for', 'help'], b.env)).code).toBe(0)
        expect(b.asked.find((x) => x.path === 'artifacts:say')?.args).toEqual({ slug: 'board', text: `press ${word} for help` })
      }
    } finally {
      await b.close()
    }
  })

  test('after -- a word for help is taken as written, within the number of words the command takes', async () => {
    const m = machine()
    const b = await backend(m, ({ path: fn, args }) => {
      if (fn === 'publish:begin') return { artifactId: 'artifact-1', slug: args.slug, version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      if (fn === 'publish:finish') return { slug: 'shown', version: 1, url: 'https://site.example/p/shown' }
      return null
    })
    try {
      for (const word of ['-h', '--help']) {
        b.asked.length = 0
        const ran = await run(m, ['create', '--html', '<p>x</p>', '--', word], b.env)
        expect([word, ran.code, ran.err]).toEqual([word, 0, ''])
        expect(b.asked.find((x) => x.path === 'publish:begin')!.args).toMatchObject({ title: word })
        // One word more than the command takes is still refused, and says nothing of the help
        const more = await run(m, ['delete', '--', 'board', word], b.env)
        expect([word, more.code, error(more).message]).toEqual([word, 2, `It does not know what to do with "${word}".`])
        expect(error(more).hint).not.toContain('To see the help')
      }
    } finally {
      await b.close()
    }
  })

  test('after -- a word more than a part of a command takes is refused, and the part does nothing', async () => {
    const m = machine()
    const b = await backend(m, () => null)
    try {
      for (const word of ['-h', '--help', '--help=false', 'extra'])
        for (const [words, usage] of [
          // `clear` removes the tour's pages and `show` publishes one: neither may run with a word it has no use for
          [['tour', 'clear', '--', word], 'Usage: it tour clear'],
          [['tour', '--', 'clear', word], 'Usage: it tour clear'],
          [['tour', 'show', 'menu', '--', word], 'Usage: it tour show (<name> | next)'],
          [['tour', 'show', 'next', '--', word], 'Usage: it tour show (<name> | next)'],
          [['tour', 'show', '--', 'menu', word], 'Usage: it tour show (<name> | next)'],
          [['tour', 'answer', 'a1', '{}', '--', word], 'Usage: it tour answer <action-id>'],
          [['service', 'status', '--', word], 'Usage: it service install | uninstall | status | logs'],
          [['runs', 'clear', '--', word], 'Usage: it runs [clear]'],
          [['network', 'on', '--', word], 'Usage: it network [on | off | tailscale | internet]'],
          [['https', 'off', '--', word], 'Usage: it https [on | off]'],
          [['telemetry', 'off', '--', word], 'Usage: it telemetry [on | off]'],
          [['updates', 'off', '--', word], 'Usage: it updates [on | off]'],
        ] as const) {
          b.asked.length = 0
          const ran = await run(m, [...words], b.env)
          expect([words, ran.code, ran.out]).toEqual([words, 2, ''])
          expect(error(ran).message, words.join(' ')).toBe(`It does not know what to do with "${word}".`)
          expect(error(ran).hint, words.join(' ')).toMatch(new RegExp(`^${usage.replace(/[|()[\]]/g, '\\$&')}`))
          expect(error(ran).hint, words.join(' ')).not.toContain('To see the help')
          expect(b.asked, words.join(' ')).toEqual([])
        }
      // `it tour next` says so in its own words, and waits for nothing
      for (const word of ['-h', '--help', 'extra']) {
        const ran = await run(m, ['tour', 'next', '--', word], b.env)
        expect([word, ran.code, ran.out, error(ran).message]).toEqual([word, 2, '', '`it tour next` takes nothing after it.'])
      }
      expect(b.asked).toEqual([])
    } finally {
      await b.close()
    }
  })

  test('a word for help that Windows PowerShell 5.1 split out of a value is part of the value: never the help, and never a success that changed nothing', async () => {
    const m = machine()
    const b = await backend(m, (asked) =>
      asked.path === 'notifications:send'
        ? { id: 'n1', displays: ['Desk'], displayIds: ['d'], notShown: [] }
        : asked.path === 'state:patch'
          ? { revision: 2 }
          : null,
    )
    try {
      const help = (await run(m, ['--help'])).out
      for (const word of ['-h', '--help']) {
        // `{"note": "press -h for help"}` in single quotes, as Windows PowerShell 5.1 hands it on:
        // without its double quotes, and in words split where a space falls outside them
        const split = ['{note: press', word, 'for', 'help}']
        b.asked.length = 0
        for (const [words, hint] of [
          [['patch', 'board', ...split], 'If your shell split the JSON at a space, write it to a file and run `it patch board --file <path>`.'],
          [['patch', 'board', ...split, '--if-revision', '3'], 'If your shell split the JSON at a space'],
          [['create', 'Plan', '--html', '<p>hi</p>', '--state', ...split], 'give it with `--state-file <path>`.'],
          [['create', '--state', ...split, 'Plan', '--html', '<p>hi</p>'], 'give it with `--state-file <path>`.'],
          [['tour', 'answer', 'action-1', ...split], 'If your shell split the JSON at a space or at an apostrophe in it'],
        ] as const) {
          const ran = await run(m, [...words], b.env)
          expect([words, ran.code, ran.out]).toEqual([words, 2, ''])
          expect(error(ran).message, words.join(' ')).toBe(`It does not know what to do with "${word}".`)
          expect(error(ran).hint, words.join(' ')).toContain(hint)
        }
        // `it set board note '{"text": "press -h for help"}'`: the value is refused as JSON that lost its quotes
        const set = await run(m, ['set', 'board', 'note', ...split], b.env)
        expect([set.code, set.out]).toEqual([2, ''])
        expect(error(set).message).toBe(
          `The value {note: press ${word} for help} begins and ends as JSON does, but is not JSON and has no double quotes, as when a shell takes them out of an argument. Nothing was changed.`,
        )
        expect(b.asked).toEqual([])
        // Text is taken as it was written: `it say board 'He said "press -h for help"'` and the same with `it notify`
        const said = await run(m, ['say', 'board', 'He said press', word, 'for', 'help'], b.env)
        expect([said.code, said.out === help]).toEqual([0, false])
        expect(b.asked.find((x) => x.path === 'artifacts:say')?.args).toEqual({ slug: 'board', text: `He said press ${word} for help` })
        const sent = await run(m, ['notify', 'He said press', word, 'for', 'help'], b.env)
        expect([sent.code, sent.out === help]).toEqual([0, false])
        expect(b.asked.find((x) => x.path === 'notifications:send')?.args).toEqual({ text: `He said press ${word} for help` })
      }
    } finally {
      await b.close()
    }
  })
})

describe.skipIf(process.platform === 'win32')('`it tour` for an agent and for a person', () => {
  test('read by anything that is not a terminal, it prints the guide byte for byte, and so it does with --guide', async () => {
    const m = machine(false)
    for (const words of [['tour'], ['tour', '--guide']]) {
      const ran = await run(m, words)
      expect([ran.code, ran.err], words.join(' ')).toEqual([0, ''])
      expect(ran.out === GUIDE, words.join(' ')).toBe(true)
    }
    // An agent's conversation without a terminal is given it the same
    const agent = await run(m, ['tour'], { IT_HARNESS: 'pi', IT_SESSION: 'conversation-1' })
    expect(agent.out === GUIDE).toBe(true)
    // --guide is for the guide alone, and the tour's other commands refuse it
    for (const words of [
      ['tour', 'show', 'menu', '--guide'],
      ['tour', 'clear', '--guide'],
      ['tour', 'next', '--guide'],
    ]) {
      const ran = await run(m, words)
      expect([ran.code, error(ran).code, error(ran).message]).toEqual([2, 'invalid', `\`it ${words[0]} ${words[1]}\` does not take --guide.`])
    }
  })

  test.skipIf(!python)(
    'a person at a terminal is told that their agent gives the tour, and the guide is printed for an agent there and with --guide',
    async () => {
      const m = machine(false)
      const person = await atTerminal(m, ['tour'])
      expect([person.code, person.shown]).toEqual([
        0,
        [
          'The tour is given by your agent, on your screen, and takes a couple of minutes. To start it, say this to your agent:',
          '',
          '  Give me the It tour.',
          '',
          'An agent that wants the guide it follows prints it with `it tour --guide`.',
          '',
        ].join('\n'),
      ])
      for (const [words, env] of [
        [['tour', '--guide'], {}],
        [['tour', '--json'], {}],
        [['tour'], { IT_HARNESS: 'pi', IT_SESSION: 'conversation-1' }],
        [['tour'], { PI_SESSION_ID: 'a-conversation' }],
        [['tour'], { CODEX_THREAD_ID: 'a-thread' }],
      ] as const) {
        const shown = await atTerminal(m, [...words], env)
        expect(shown.code, `${words.join(' ')} ${JSON.stringify(env)}`).toBe(0)
        expect(shown.shown === GUIDE, `${words.join(' ')} ${JSON.stringify(env)}: ${howTheyDiffer(shown.shown, GUIDE)}`).toBe(true)
      }
    },
  )
})

describe.skipIf(process.platform === 'win32' || process.platform !== 'linux')('an account that stays after logout because It asked', () => {
  /**
   * A machine whose system answers, notes every asking, and says whether the account stays after
   * logout as the test has it. `unsaid` is a system that fails to say, `refused` one that
   * says it does not stay and will not have it turned on, and `kept` one that says it stays
   * already and will not have it turned on all the same, as where an administrator turned it on.
   */
  const withSystem = (stays: boolean | 'unsaid' | 'refused' | 'kept') => {
    const m = machine(true, true)
    const asked = path.join(m.home, 'asked.txt')
    const says = stays === 'unsaid' ? 'exit 1' : `echo Linger=${stays === true || stays === 'kept' ? 'yes' : 'no'}`
    const turnsOn = stays === 'refused' || stays === 'kept' ? '*" enable-linger "*) exit 1 ;; ' : ''
    for (const name of ['systemctl', 'loginctl']) {
      writeFileSync(
        path.join(m.bin, name),
        `#!/bin/sh\necho "${name} $*" >> ${JSON.stringify(asked)}\ncase " $* " in *" show-user "*) ${says} ;; ${turnsOn}${SAYS_IT_RUNS} esac\nexit 0\n`,
      )
      chmodSync(path.join(m.bin, name), 0o755)
    }
    return { m, asked: () => (existsSync(asked) ? readFileSync(asked, 'utf8') : '') }
  }
  test('stops staying when It is taken off, and one that stayed before It came is left as it was', async () => {
    // It turned it on: it turns it off again
    const fresh = withSystem(false)
    expect((await run(fresh.m, ['service', 'install'])).code).toBe(0)
    expect(fresh.asked()).toMatch(/loginctl enable-linger/)
    expect((await run(fresh.m, ['service', 'uninstall'])).code).toBe(0)
    expect(fresh.asked()).toMatch(/loginctl disable-linger/)
    // The person had it so before: It leaves it
    const theirs = withSystem(true)
    expect((await run(theirs.m, ['service', 'install'])).code).toBe(0)
    expect((await run(theirs.m, ['service', 'uninstall'])).code).toBe(0)
    expect(theirs.asked()).not.toMatch(/disable-linger/)
  })
  test('is taken for It’s doing only where the system said that it did not stay before and then let It turn that on', async () => {
    // The system would not say whether it stayed, as one that is slow to answer does not: it may have, for the person’s own services
    const unsaid = withSystem('unsaid')
    expect((await run(unsaid.m, ['service', 'install'])).code).toBe(0)
    expect(unsaid.asked()).toMatch(/loginctl enable-linger/)
    expect(existsSync(path.join(unsaid.m.it, 'linger-by-it'))).toBe(false)
    expect((await run(unsaid.m, ['service', 'uninstall'])).code).toBe(0)
    expect(unsaid.asked()).not.toMatch(/disable-linger/)
    // It did not stay, and It was not let turn that on: whoever turns it on later did so themselves
    const refused = withSystem('refused')
    expect((await run(refused.m, ['service', 'install'])).code).toBe(0)
    expect(existsSync(path.join(refused.m.it, 'linger-by-it'))).toBe(false)
    expect((await run(refused.m, ['service', 'uninstall'])).code).toBe(0)
    expect(refused.asked()).not.toMatch(/disable-linger/)
  })

  test('says that It will stop at logout only where the account does not stay after it already', async () => {
    const NOTE = 'It will stop when you log out of this machine: `loginctl enable-linger` was refused. Ask whoever runs the machine to allow it.'
    // The account does not stay, and It may not have it stay: It will stop at logout, and the person is told
    const refused = withSystem('refused')
    expect(printed(await run(refused.m, ['service', 'install'])).note).toBe(NOTE)
    // The account stays already, as where an administrator has it so, and turning that on again is refused: It does not stop at logout
    const kept = withSystem('kept')
    const ran = await run(kept.m, ['service', 'install'])
    expect([ran.code, printed(ran).note]).toEqual([0, undefined])
    expect(kept.asked()).toMatch(/loginctl enable-linger/)
    expect(existsSync(path.join(kept.m.it, 'linger-by-it'))).toBe(false)
    expect((await run(kept.m, ['service', 'uninstall'])).code).toBe(0)
    expect(kept.asked()).not.toMatch(/disable-linger/)
  })

  test.each([false, true])('the linger note follows the service to another installation, including an earlier replacement: %s', async (earlier) => {
    const system = withSystem(false)
    const m = system.m
    const settings = JSON.stringify({ port: SITE_PORT, network: false, instanceSecret: 'a'.repeat(64), adminKey: 'test-admin', sessionSecret: 'test-session' })
    writeFileSync(path.join(m.it, 'service.json'), settings)
    expect((await run(m, ['service', 'install'])).code).toBe(0)
    const oldNote = path.join(m.it, 'linger-by-it')
    expect(readFileSync(oldNote, 'utf8')).toBe('')
    const loginctl = path.join(m.bin, 'loginctl')
    writeFileSync(loginctl, readFileSync(loginctl, 'utf8').replace('Linger=no', 'Linger=yes'))
    const next = path.join(m.home, 'second-it')
    mkdirSync(next)
    writeFileSync(path.join(next, INSTALLATION_FILE), INSTALLATION)
    writeFileSync(path.join(next, 'machine.json'), readFileSync(path.join(m.it, 'machine.json')))
    writeFileSync(path.join(next, 'service.json'), settings)
    const installed = await run(m, ['service', 'install'], { IT_HOME: next })
    expect([installed.code, installed.err]).toEqual([0, ''])
    const nextNote = path.join(next, 'linger-by-it')
    if (earlier) {
      // Older versions replaced the definition but left the note in the earlier home.
      rmSync(nextNote, { force: true })
      writeFileSync(oldNote, '')
    } else {
      expect(existsSync(oldNote)).toBe(false)
      expect(readFileSync(nextNote, 'utf8')).toBe('')
    }
    const removed = await run(m, ['uninstall', '--yes'])
    expect([removed.code, printed(removed).removed, existsSync(m.it)]).toEqual([0, true, false])
    expect(readFileSync(nextNote, 'utf8')).toBe('')
    expect(system.asked()).not.toMatch(/disable-linger/)
    const last = await run(m, ['uninstall', '--yes'], { IT_HOME: next })
    expect([last.code, printed(last).removed, existsSync(next)]).toEqual([0, true, false])
    expect(system.asked()).toMatch(/loginctl disable-linger/)
  })

  test.each([false, true])('a modified linger note is kept without changing the account, linked: %s', async (linked) => {
    const system = withSystem(false)
    const m = system.m
    expect((await run(m, ['service', 'install'])).code).toBe(0)
    const note = path.join(m.it, 'linger-by-it')
    const outside = path.join(m.home, 'mine')
    writeFileSync(outside, 'mine')
    if (linked) {
      rmSync(note)
      symlinkSync(outside, note)
    } else writeFileSync(note, 'mine')
    expect((await run(m, ['service', 'uninstall'])).code).toBe(0)
    expect(readFileSync(note, 'utf8')).toBe('mine')
    expect(readFileSync(outside, 'utf8')).toBe('mine')
    expect(system.asked()).not.toMatch(/disable-linger/)
  })
})

describe.skipIf(process.platform !== 'linux')('a service registered where IT_UPDATE_CHECK says not to look for a newer version', () => {
  test('does not look, since that is written down for it as `it updates off` writes it, until `it updates on` is run', async () => {
    const m = machine(true, true)
    for (const name of ['systemctl', 'loginctl']) {
      writeFileSync(path.join(m.bin, name), `#!/bin/sh\ncase " $* " in ${SAYS_IT_RUNS} esac\nexit 0\n`)
      chmodSync(path.join(m.bin, name), 0o755)
    }
    // Registered without the variable, nothing is written down
    expect((await run(m, ['service', 'install'])).code).toBe(0)
    expect(printed(await run(m, ['updates']))).toEqual({ on: true })
    // The service is started by the system, with none of what this shell has: so what the shell said is kept in It's folder
    expect((await run(m, ['service', 'install'], { IT_UPDATE_CHECK: 'false' })).code).toBe(0)
    expect(existsSync(path.join(m.it, 'updates-off'))).toBe(true)
    expect(printed(await run(m, ['updates']))).toEqual({ on: false, because: 'it updates off' })
    // And is the person's to turn back on, which a copy of the variable in the service's definition would not be
    expect(readFileSync(path.join(m.home, '.config/systemd/user/it.service'), 'utf8')).not.toContain('IT_UPDATE_CHECK')
    expect(printed(await run(m, ['updates', 'on']))).toEqual({ on: true })
  })
})

describe.skipIf(process.platform === 'win32')('taking It off a machine', () => {
  test.each(['no task', 'refused', 'silent refusal', 'unavailable', 'an empty error'])(
    'on Windows, uninstall with no service or lock handles a scheduler that says %s in words',
    async (answer) => {
      const m = machine()
      const preload = path.join(m.home, 'windows.cjs')
      writeFileSync(preload, "Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })\n")
      if (answer === 'an empty error')
        writeFileSync(
          preload,
          `Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
const child = require('node:child_process')
const spawnSync = child.spawnSync
child.spawnSync = (file, args, opts) => {
  if (file === 'powershell.exe' && Buffer.from(args.at(-1), 'base64').toString('utf16le').includes('Stop-ScheduledTask')) throw new Error()
  return spawnSync(file, args, opts)
}
require('node:module').syncBuiltinESMExports()
`,
        )
      writeFileSync(
        path.join(m.bin, 'powershell.exe'),
        `#!${process.execPath}
const script = Buffer.from(process.argv.at(-1), 'base64').toString('utf16le')
if (script.includes('[IO.FileStream]')) {
  console.log('locked')
  process.stdin.resume()
  process.stdin.once('data', () => process.exit(0))
} else {
if (script.includes('[Microsoft.Win32.Registry]')) { console.log('absent'); process.exit(0) }
if (!script.includes('Stop-ScheduledTask')) process.exit(1)
const answer = ${JSON.stringify(answer)}
if (answer === 'refused') console.error('The scheduler refused access')
process.exit(answer === 'no task' && /exit 0\\s*$/.test(script) ? 0 : 1)
}
`,
        { mode: 0o755 },
      )
      const done = await run(m, ['uninstall', '--yes'], {}, process.execPath, ['--require', preload])
      if (answer === 'no task') {
        expect([done.code, printed(done).removed, existsSync(m.it)]).toEqual([0, true, false])
      } else {
        expect(done.code).not.toBe(0)
        expect(error(done).message).toContain(
          answer === 'an empty error' ? 'the background service could not be stopped or removed' : 'the background task could not be taken away',
        )
        if (answer === 'refused') expect(error(done).message).toContain('The scheduler refused access')
        expect(existsSync(path.join(m.it, 'machine.json'))).toBe(true)
      }
    },
  )

  test('on Windows, uninstall keeps the installation when the installer lock cannot be acquired', async () => {
    const m = machine()
    const preload = path.join(m.home, 'windows.cjs')
    writeFileSync(preload, "Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })\n")
    const done = await run(m, ['uninstall', '--yes'], {}, process.execPath, ['--require', preload])
    expect(error(done).code).toBe('busy')
    expect(readFileSync(path.join(m.it, INSTALLATION_FILE), 'utf8')).toBe(INSTALLATION)
    expect(existsSync(path.join(m.it, 'machine.json'))).toBe(true)
  })

  test('`it uninstall` refuses a live standalone installer before changing its service or files', async () => {
    const m = machine(true, true)
    mkdirSync(path.join(m.it, '.installing'))
    const owner = `${process.pid} ${os.hostname()}\n`
    writeFileSync(path.join(m.it, '.installing', 'owner'), owner)
    const done = await run(m, ['uninstall', '--yes'])
    expect(error(done).code).toBe('busy')
    expect(readFileSync(path.join(m.it, '.installing', 'owner'), 'utf8')).toBe(owner)
    expect(readFileSync(path.join(m.it, INSTALLATION_FILE), 'utf8')).toBe(INSTALLATION)
    expect(existsSync(path.join(m.it, 'service.json'))).toBe(true)
    expect(existsSync(path.join(m.it, 'machine.json'))).toBe(true)
  })

  test.each([false, true])('preserves its database and profile when an orphan cannot be identified or its settings cannot be read (%s)', async (unreadable) => {
    const m = machine()
    const port = await ports.next()
    const secret = 'ab'.repeat(32)
    for (const name of ['systemctl', 'launchctl', 'loginctl']) writeFileSync(path.join(m.bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    mkdirSync(path.join(m.it, 'backend'))
    const database = path.join(m.it, 'backend', 'db.sqlite3')
    const profile = path.join(m.home, '.profile')
    writeFileSync(database, 'the database is still here')
    writeFileSync(profile, `# It\nexport PATH="${m.it}/bin:$PATH"\n`)
    writeFileSync(
      path.join(m.it, 'service.json'),
      JSON.stringify(unreadable ? { port } : { port, network: false, instanceSecret: secret, adminKey: 'test', sessionSecret: 'test' }),
    )
    const server = http.createServer((_req, res) => res.end(instanceName(secret)))
    await new Promise<void>((resolve) => server.listen(port + PORTS.backendApi, '127.0.0.1', resolve))
    try {
      const done = await run(m, ['uninstall', '--yes'], { PATH: `${m.bin}:/usr/bin:/bin` })
      expect(done.code).not.toBe(0)
      expect(error(done).message).toMatch(/could not make sure that no backend program/)
      expect(error(done).message).toMatch(unreadable ? /settings.*not as It wrote/ : /answers for this folder.*does not know which process/)
      expect(readFileSync(database, 'utf8')).toBe('the database is still here')
      expect(readFileSync(profile, 'utf8')).toBe(`# It\nexport PATH="${m.it}/bin:$PATH"\n`)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await ports.release()
    }
  })

  test('`it uninstall` leaves what is another It folder’s in the agent apps, and leaves a profile it cannot replace whole exactly as it was, and says so', async () => {
    const m = machine(true, true)
    for (const name of ['systemctl', 'loginctl', 'launchctl']) {
      writeFileSync(path.join(m.bin, name), '#!/bin/sh\nexit 0\n')
      chmodSync(path.join(m.bin, name), 0o755)
    }
    // The It this person uses lives in another folder, and its add-on is what the two apps keep a copy of
    const main = mkdtempSync(path.join(scratch, 'main-it-'))
    const codexKept = path.join(m.home, '.codex', 'plugins', 'cache', 'it', 'it-bridge', '0.1.0')
    const claudeKept = path.join(m.home, '.claude', 'plugins', 'cache', 'it', 'it-bridge', '0.1.0')
    for (const kept of [codexKept, claudeKept]) {
      mkdirSync(kept, { recursive: true })
      writeFileSync(path.join(kept, 'it-home.json'), JSON.stringify({ about: 'It put this add-on here.', home: main }))
    }
    const trusted = 'model = "gpt-6"\n\n[hooks.state]\n\n[hooks.state."it-bridge@it:hooks/hooks.json:stop:0:0"]\ntrusted_hash = "sha256:aa"\n'
    writeFileSync(path.join(m.home, '.codex', 'config.toml'), trusted)
    // A profile with this folder's line in it, in a folder where nothing can be written beside it
    const line = `export PATH='${path.join(m.it, 'bin')}':"$PATH"`
    const zdot = path.join(m.home, 'zsh')
    mkdirSync(zdot)
    const profile = `export EDITOR=vi\n\n# It\n${line}\n`
    writeFileSync(path.join(zdot, '.zshrc'), profile)
    chmodSync(zdot, 0o555)
    try {
      const done = await run(m, ['uninstall', '--yes'], { ZDOTDIR: zdot })
      // Root writes where nobody else may: only where the folder really kept the write out is the rest looked at
      if (process.getuid?.() !== 0) {
        expect(readFileSync(path.join(zdot, '.zshrc'), 'utf8')).toBe(profile)
        expect(JSON.stringify(printed(done))).toContain(`${path.join(zdot, '.zshrc')} still has the line that puts It on your PATH, and could not be changed`)
      }
      // The other It's add-on is as it was in both apps, with Codex's note that its hooks are trusted
      expect(existsSync(path.join(codexKept, 'it-home.json'))).toBe(true)
      expect(existsSync(path.join(claudeKept, 'it-home.json'))).toBe(true)
      expect(readFileSync(path.join(m.home, '.codex', 'config.toml'), 'utf8')).toBe(trusted)
    } finally {
      chmodSync(zdot, 0o755)
    }
  })

  test.skipIf(process.platform === 'win32')(
    '`it uninstall` leaves a profile as it was where the system takes only a part of what is written, as a disk that is nearly full does',
    async () => {
      const m = machine(true, true)
      for (const name of ['systemctl', 'loginctl', 'launchctl']) {
        writeFileSync(path.join(m.bin, name), '#!/bin/sh\nexit 0\n')
        chmodSync(path.join(m.bin, name), 0o755)
      }
      // A profile far longer than the system will let any one file be written to in this run
      const line = `export PATH='${path.join(m.it, 'bin')}':"$PATH"`
      const own = Array.from({ length: 900 }, (_, i) => `alias a${i}='echo the person’s own line ${i}'`).join('\n')
      const profile = `${own}\n\n# It\n${line}\n${own}\n`
      const file = path.join(m.home, '.bashrc')
      writeFileSync(file, profile)
      expect(profile.length).toBeGreaterThan(64 * 1024)
      // The limit is the shell's, on the size of a file: the first bytes of a longer one are
      // taken and the rest refused, which is what the system does when a disk fills
      const done = await run(m, ['uninstall', '--yes'], {}, '/bin/sh', ['-c', 'ulimit -f 16; exec "$0" "$@"', process.execPath])
      expect(readFileSync(file, 'utf8')).toBe(profile)
      expect(readdirSync(m.home).filter((name) => name.includes('.part'))).toEqual([])
      expect(JSON.stringify(printed(done))).toContain(`${file} still has the line that puts It on your PATH, and could not be changed`)
    },
  )

  test.skipIf(process.platform === 'win32')(
    '`it uninstall` takes its line out of fish’s files too, where the installer gave fish a file of It’s own, and leaves fish’s other files alone',
    async () => {
      const m = machine(true, true)
      for (const name of ['systemctl', 'loginctl', 'launchctl']) {
        writeFileSync(path.join(m.bin, name), '#!/bin/sh\nexit 0\n')
        chmodSync(path.join(m.bin, name), 0o755)
      }
      const fish = path.join(m.home, '.config', 'fish')
      mkdirSync(path.join(fish, 'conf.d'), { recursive: true })
      const word = `'${path.join(m.it, 'bin')}'`
      // As the installer writes it for a person whose shell is fish
      writeFileSync(path.join(fish, 'conf.d', 'it.fish'), `\n# It\ncontains -- ${word} $PATH; or set -gx PATH ${word} $PATH\n`)
      writeFileSync(path.join(fish, 'config.fish'), 'set -gx EDITOR vi\n')
      const done = await run(m, ['uninstall', '--yes'])
      expect(done.code).toBe(0)
      expect(existsSync(path.join(fish, 'conf.d', 'it.fish'))).toBe(false)
      expect(readFileSync(path.join(fish, 'config.fish'), 'utf8')).toBe('set -gx EDITOR vi\n')
    },
  )

  test.skipIf(process.platform === 'win32')('`it uninstall` leaves a linked profile and its empty target in place', async () => {
    const m = machine(true, true)
    for (const name of ['systemctl', 'loginctl', 'launchctl']) {
      writeFileSync(path.join(m.bin, name), '#!/bin/sh\nexit 0\n')
      chmodSync(path.join(m.bin, name), 0o755)
    }
    const target = path.join(m.home, 'dotfile')
    const profile = path.join(m.home, '.profile')
    const line = `export PATH='${path.join(m.it, 'bin')}':"$PATH"`
    writeFileSync(target, `\n# It\n${line}\n`, { mode: 0o640 })
    symlinkSync(target, profile)
    const done = await run(m, ['uninstall', '--yes'])
    expect([done.code, printed(done).removed]).toEqual([0, true])
    expect(lstatSync(profile).isSymbolicLink()).toBe(true)
    expect(readFileSync(profile, 'utf8')).toBe('')
    expect(statSync(target).mode & 0o777).toBe(0o640)
  })

  test('`it uninstall` keeps its note of an add-on it could not take out, with the program, and takes the add-on out and deletes the folder when it is run again', async () => {
    const m = machine(true, true)
    writeFileSync(
      path.join(m.it, 'service.json'),
      JSON.stringify({ port: SITE_PORT, network: false, instanceSecret: 'a'.repeat(64), adminKey: 'test-admin', sessionSecret: 'test-session' }),
    )
    for (const name of ['systemctl', 'loginctl', 'launchctl']) {
      writeFileSync(path.join(m.bin, name), '#!/bin/sh\nexit 0\n')
      chmodSync(path.join(m.bin, name), 0o755)
    }
    // An It that put its add-on into Pi, on a machine where Pi cannot be run for now: nothing called `pi` is on the PATH
    mkdirSync(path.join(m.it, 'bin'))
    mkdirSync(path.join(m.it, 'addons', 'pi'), { recursive: true })
    mkdirSync(path.join(m.it, 'backend'))
    writeFileSync(path.join(m.it, 'bin', 'it'), '#!/bin/sh\n')
    writeFileSync(path.join(m.it, 'backend', 'db.sqlite3'), 'the pages')
    const note = JSON.stringify({ installs: [{ version: '0.1.0', at: 1, by: '0.1.22', env: {} }] })
    writeFileSync(path.join(m.it, 'addons', 'pi.json'), note)
    writeFileSync(path.join(m.home, 'pi-has'), `${path.join(m.it, 'addons', 'pi')}\n`)
    const first = await run(m, ['uninstall', '--yes'])
    const said = printed(first)
    expect([first.code, said.removed, said.left.length]).toEqual([0, false, 1])
    // Everything else It kept is gone, the pages and this machine's identity among it
    expect(readdirSync(m.it).sort()).toEqual(['addons', 'bin', 'installation.json'])
    expect(readFileSync(path.join(m.it, 'addons', 'pi.json'), 'utf8')).toBe(note)
    // And it says how the add-on is taken out later, by the program's whole name, since the folder is off the PATH by now
    expect(said.left[0]).toContain('Pi still has It’s add-on, which could not be taken out')
    expect(said.left[0]).toContain(`\`${path.join(m.it, 'bin', 'it')} uninstall\``)
    expect(said.left[0]).not.toContain('Its own command for add-ons removes it')
    // Run again where Pi can be run, it takes the add-on out and the folder goes
    const ran = pi(m)
    const second = await run(m, ['uninstall', '--yes'])
    expect([second.code, printed(second).removed, existsSync(m.it), existsSync(path.join(m.home, 'pi-has'))]).toEqual([0, true, false, false])
    expect(ran().some((words) => words.startsWith('remove '))).toBe(true)
  })

  test.each([
    ['Claude Code', 'claude', 'claude-code', '2.1.322 (Claude Code)'],
    ['Codex', 'codex', 'codex', 'codex-cli 0.167.0'],
  ])(
    '`it uninstall` leaves the copy of the add-on that %s keeps for as long as it did not let go of it, and finishes when it is run again',
    async (label, bin, id, version) => {
      const m = machine(true, true)
      writeFileSync(
        path.join(m.it, 'service.json'),
        JSON.stringify({ port: SITE_PORT, network: false, instanceSecret: 'a'.repeat(64), adminKey: 'test-admin', sessionSecret: 'test-session' }),
      )
      for (const name of ['systemctl', 'loginctl', 'launchctl']) writeFileSync(path.join(m.bin, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      const put = (file: string, text: string) => {
        mkdirSync(path.dirname(file), { recursive: true })
        writeFileSync(file, text)
      }
      put(path.join(m.it, 'bin', 'it'), '#!/bin/sh\n')
      // The add-on as It put it in: its marketplace in It's folder, the copy the app keeps, and It's note of it
      const claude = bin === 'claude'
      const market = path.join(m.it, 'addons', id)
      const source = path.join(market, claude ? 'it-bridge' : 'plugins/it-bridge')
      const copy = path.join(m.home, `.${bin}`, 'plugins', 'cache', 'it', 'it-bridge', '0.1.0')
      const from = JSON.stringify({ about: 'It put this add-on here.', home: realpathSync(m.it) })
      for (const dir of [source, copy]) put(path.join(dir, 'it-home.json'), from)
      put(
        path.join(market, claude ? '.claude-plugin' : '.agents/plugins', 'marketplace.json'),
        JSON.stringify({ name: 'it', plugins: [{ name: 'it-bridge', source: claude ? './it-bridge' : { source: 'local', path: './plugins/it-bridge' } }] }),
      )
      put(path.join(m.it, 'addons', `${id}.json`), JSON.stringify({ installs: [{ version: '0.1.0', at: 1, by: '0.1.22', env: {} }] }))
      // Codex notes in its own settings that the person trusted the add-on's hooks
      const settings = path.join(m.home, '.codex', 'config.toml')
      const own = 'model = "gpt-6"\n'
      const trusted = `${own}\n[hooks.state]\n\n[hooks.state."it-bridge@it:hooks/hooks.json:stop:0:0"]\ntrusted_hash = "sha256:aa"\n`
      if (!claude) put(settings, trusted)
      // The app's own command: it lists what is in these files, and does not let go of the plugin while it holds it
      const has = (what: string) => path.join(m.home, `${bin}-${what}`)
      put(has('market'), JSON.stringify(claude ? [{ name: 'it', source: 'directory', path: market }] : { marketplaces: [{ name: 'it', root: market }] }))
      put(
        has('plugin'),
        JSON.stringify(
          claude
            ? [{ id: 'it-bridge@it', version: '0.1.0', scope: 'user', enabled: true, installPath: copy }]
            : { installed: [{ pluginId: 'it-bridge@it', enabled: true, source: { source: 'local', path: source } }], available: [] },
        ),
      )
      put(has('row'), `it-bridge@it  installed, enabled  0.1.0    ${source}\n`)
      put(has('holds'), '')
      writeFileSync(
        path.join(m.bin, bin),
        [
          '#!/bin/sh',
          'PATH=/bin:/usr/bin',
          `has='${path.join(m.home, bin)}'`,
          'case "$*" in',
          `  --version) echo '${version}' ;;`,
          `  'plugin marketplace list --json') cat "$has-market" 2>/dev/null || echo '${claude ? '[]' : '{"marketplaces":[]}'}' ;;`,
          `  'plugin marketplace remove it') rm -f "$has-market" ;;`,
          `  'plugin uninstall it-bridge@it' | 'plugin remove it-bridge@it') [ -f "$has-holds" ] && exit 1; rm -f "$has-plugin" "$has-row" ;;`,
          `  'plugin list --marketplace it') cat "$has-row" 2>/dev/null; exit 0 ;;`,
          `  'plugin list '*) cat "$has-plugin" 2>/dev/null || echo '${claude ? '[]' : '{"installed":[],"available":[]}'}' ;;`,
          '  *) exit 1 ;;',
          'esac',
          '',
        ].join('\n'),
        { mode: 0o755 },
      )
      const first = printed(await run(m, ['uninstall', '--yes']))
      expect([first.removed, first.left.length]).toEqual([false, 1])
      expect(first.left[0]).toContain(`${label} still has It’s add-on, which could not be taken out`)
      // The app still lists the add-on, and has what it loads of it
      expect(readdirSync(copy)).toEqual(['it-home.json'])
      if (!claude) expect(readFileSync(settings, 'utf8')).toBe(trusted)

      rmSync(has('holds'))
      const second = printed(await run(m, ['uninstall', '--yes']))
      expect([second.removed, second.left]).toEqual([true, undefined])
      expect([m.it, has('plugin'), has('market'), path.join(m.home, `.${bin}`, 'plugins', 'cache', 'it')].filter((file) => existsSync(file))).toEqual([])
      if (!claude) expect(readFileSync(settings, 'utf8').trim()).toBe(own.trim())
    },
  )

  test.each([false, true])('`it uninstall` preserves settings after a failed removal so it can be retried, with retained add-ons %s', async (retained) => {
    const m = machine(true, true)
    const settings = JSON.stringify({ port: SITE_PORT, network: false, instanceSecret: 'a'.repeat(64), adminKey: 'test-admin', sessionSecret: 'test-session' })
    writeFileSync(path.join(m.it, 'service.json'), settings)
    for (const name of ['systemctl', 'loginctl', 'launchctl']) {
      writeFileSync(path.join(m.bin, name), '#!/bin/sh\nexit 0\n')
      chmodSync(path.join(m.bin, name), 0o755)
    }
    mkdirSync(path.join(m.it, 'backend'))
    writeFileSync(path.join(m.it, 'backend', 'pages.sqlite3'), 'the pages')
    if (retained) {
      mkdirSync(path.join(m.it, 'bin'))
      mkdirSync(path.join(m.it, 'addons', 'pi'), { recursive: true })
      writeFileSync(path.join(m.it, 'bin', 'it'), '#!/bin/sh\n')
      writeFileSync(path.join(m.it, 'addons', 'pi.json'), JSON.stringify({ installs: [{ version: '0.1.0', at: 1, by: '0.1.22', env: {} }] }))
      writeFileSync(path.join(m.home, 'pi-has'), `${path.join(m.it, 'addons', 'pi')}\n`)
    }
    const preload = path.join(m.home, 'refuse-removal.mjs')
    writeFileSync(
      preload,
      `import fs from 'node:fs'
import path from 'node:path'
import { syncBuiltinESMExports } from 'node:module'
const remove = fs.rmSync
// Uninstall uses the real folder, including where the system's temporary folder is a link.
const locked = fs.realpathSync(path.join(process.env.IT_HOME, 'backend', 'pages.sqlite3'))
fs.rmSync = (file, options) => {
  if (String(file) === locked) {
    throw Object.assign(new Error('the backend file is locked'), { code: 'EBUSY' })
  }
  return remove(file, options)
}
syncBuiltinESMExports()
`,
    )
    const first = await run(m, ['uninstall', '--yes'], {}, process.execPath, ['--import', pathToFileURL(preload).href])
    expect([first.code, printed(first).removed]).toEqual([0, false])
    expect(printed(first).left.some((line: string) => line.includes('could not be fully cleaned'))).toBe(true)
    expect(readFileSync(path.join(m.it, 'service.json'), 'utf8')).toBe(settings)
    expect(readFileSync(path.join(m.it, 'backend', 'pages.sqlite3'), 'utf8')).toBe('the pages')
    if (process.platform !== 'win32') expect(statSync(path.join(m.it, 'service.json')).mode & 0o077).toBe(0)
    const ran = retained ? pi(m) : undefined
    const second = await run(m, ['uninstall', '--yes'])
    expect([second.code, printed(second).removed, existsSync(m.it)]).toEqual([0, true, false])
    if (ran) {
      expect(ran().some((words) => words.startsWith('remove '))).toBe(true)
      expect(existsSync(path.join(m.home, 'pi-has'))).toBe(false)
    }
  })

  test('`it uninstall` deletes the folder It is kept in where the folder it was told of is a link to it, and the link with it', async () => {
    const m = machine(true, true)
    writeFileSync(
      path.join(m.it, 'service.json'),
      JSON.stringify({ port: SITE_PORT, network: false, instanceSecret: 'a'.repeat(64), adminKey: 'test-admin', sessionSecret: 'test-session' }),
    )
    for (const name of ['systemctl', 'loginctl', 'launchctl']) {
      writeFileSync(path.join(m.bin, name), '#!/bin/sh\nexit 0\n')
      chmodSync(path.join(m.bin, name), 0o755)
    }
    // It is kept on another disk, say, and the folder the person names is a link to there
    const real = path.join(m.home, 'disk', 'it-data')
    mkdirSync(path.dirname(real))
    execFileSync('mv', [m.it, real])
    mkdirSync(path.join(real, 'backend'))
    writeFileSync(path.join(real, 'backend', 'db.sqlite3'), 'the pages')
    symlinkSync(real, m.it)
    const done = await run(m, ['uninstall', '--yes'])
    expect([done.code, printed(done).removed, existsSync(real), readdirSync(m.home).includes('.it')]).toEqual([0, true, false, false])
    // And the folder beside it, which is the person's, is as it was
    expect(existsSync(path.dirname(real))).toBe(true)
  })

  test('`it uninstall` leaves a project whose bin only links to the running program elsewhere', async () => {
    const m = machine(false)
    for (const linkedBin of [false, true]) {
      const project = path.join(m.home, linkedBin ? 'linked-bin' : 'linked-program')
      mkdirSync(project)
      writeFileSync(path.join(project, 'unrelated.txt'), 'Keep this project.')
      if (linkedBin) {
        const external = path.join(m.home, 'external-bin')
        mkdirSync(external)
        symlinkSync(process.execPath, path.join(external, process.platform === 'win32' ? 'it.exe' : 'it'))
        symlinkSync(external, path.join(project, 'bin'), 'dir')
      } else {
        mkdirSync(path.join(project, 'bin'))
        symlinkSync(process.execPath, path.join(project, 'bin', process.platform === 'win32' ? 'it.exe' : 'it'))
      }
      const ran = await run(m, ['uninstall', '--yes'], { IT_HOME: project })
      expect([ran.code, existsSync(path.join(project, 'unrelated.txt'))]).toEqual([2, true])
      expect(error(ran).code).toBe('invalid')
    }
  })

  test.skipIf(process.platform !== 'linux')('`it uninstall` preserves every file when its registered service refuses to stop', async () => {
    const m = machine(true, true)
    const unit = path.join(m.home, '.config', 'systemd', 'user', 'it.service')
    mkdirSync(path.dirname(unit), { recursive: true })
    writeFileSync(unit, `[Service]\nEnvironment="IT_HOME=${m.it}"\nExecStart=${m.it}/bin/it serve --log "${m.it}/logs/it.log"\n`)
    writeFileSync(path.join(m.bin, 'systemctl'), '#!/bin/sh\ncase " $* " in *" disable "*) exit 1 ;; esac\nexit 0\n')
    chmodSync(path.join(m.bin, 'systemctl'), 0o755)
    mkdirSync(path.join(m.it, 'backend'))
    writeFileSync(path.join(m.it, 'backend', 'db.sqlite3'), 'pages')
    const profile = `# It\nexport PATH='${path.join(m.it, 'bin')}':"$PATH"\n`
    writeFileSync(path.join(m.home, '.profile'), profile)
    const refused = await run(m, ['uninstall', '--yes'])
    expect(refused.code).toBe(1)
    expect(refused.err).toContain('Nothing else was changed')
    expect(readFileSync(path.join(m.it, 'backend', 'db.sqlite3'), 'utf8')).toBe('pages')
    expect(existsSync(path.join(m.it, 'machine.json'))).toBe(true)
    expect(existsSync(path.join(m.it, INSTALLATION_FILE))).toBe(true)
    expect(existsSync(unit)).toBe(true)
    expect(readFileSync(path.join(m.home, '.profile'), 'utf8')).toBe(profile)
  })

  test('setup with a mistaken IT_HOME refuses a project before writing records, even on a second attempt', async () => {
    const m = machine(false)
    const project = path.join(m.home, 'project')
    for (const name of ['backend', 'bin', 'content', 'logs']) {
      mkdirSync(path.join(project, name), { recursive: true })
      writeFileSync(path.join(project, name, 'source'), 'mine')
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const refused = await run(m, ['setup', '--none', '--no-service'], { IT_HOME: project })
      expect(refused.code).toBe(2)
      expect(error(refused).message).toContain('contains files but no It records')
      expect(error(refused).hint).toContain('IT_HOME')
      expect(error(refused).hint).toContain('empty folder')
      expect(readdirSync(project).sort()).toEqual(['backend', 'bin', 'content', 'logs'])
    }
    expect((await run(m, ['uninstall', '--yes'], { IT_HOME: project })).code).toBe(2)
    for (const name of ['backend', 'bin', 'content', 'logs']) expect(readFileSync(path.join(project, name, 'source'), 'utf8')).toBe('mine')
  })

  test('`it uninstall` refuses unrelated JSON records and preserves unknown files in a marked installation', async () => {
    const m = machine(true, true)
    writeFileSync(
      path.join(m.it, 'service.json'),
      JSON.stringify({ port: SITE_PORT, network: false, instanceSecret: 'a'.repeat(64), adminKey: 'test-admin', sessionSecret: 'test-session' }),
    )
    writeFileSync(path.join(m.it, 'runs.json.unreadable'), '{')
    mkdirSync(path.join(m.it, 'logs'))
    writeFileSync(path.join(m.it, 'logs', 'reopened-123-4.txt'), 'interrupted run')
    mkdirSync(path.join(m.it, 'bin'))
    const installed = path.join(m.it, 'bin', process.platform === 'win32' ? 'it.exe' : 'it')
    writeFileSync(installed, 'installed program')
    const lock = `${installed}.upgrade.lock`
    let owner: any
    await aloneAt(lock, async () => {
      owner = JSON.parse(readFileSync(lock, 'utf8'))
    })
    owner.pid = Number(execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }))
    writeFileSync(lock, JSON.stringify(owner))
    writeFileSync(path.join(m.it, 'bin', `.it-upgrade-${owner.pid}`), 'interrupted update')
    mkdirSync(path.join(m.it, '.installing'))
    writeFileSync(path.join(m.it, '.installing', 'owner'), `${owner.pid} ${os.hostname()}\n`)
    for (const name of ['systemctl', 'loginctl', 'launchctl']) {
      writeFileSync(path.join(m.bin, name), '#!/bin/sh\nexit 0\n')
      chmodSync(path.join(m.bin, name), 0o755)
    }
    const project = path.join(m.home, 'project')
    mkdirSync(path.join(project, 'addons'), { recursive: true })
    writeFileSync(path.join(project, 'addons', 'pi.json'), '{"installs":[]}')
    writeFileSync(path.join(project, 'machine.json'), '{"id":"project","key":{}}')
    writeFileSync(path.join(project, 'service.json'), '{"instanceSecret":"other","adminKey":"other"}')
    writeFileSync(path.join(project, 'valuable.txt'), 'mine')
    const refused = await run(m, ['uninstall', '--yes'], { IT_HOME: project })
    expect(refused.code).toBe(2)
    expect(readFileSync(path.join(project, 'valuable.txt'), 'utf8')).toBe('mine')
    writeFileSync(path.join(project, 'installation.json'), '{')
    const damaged = await run(m, ['uninstall', '--yes'], { IT_HOME: project })
    expect(damaged.code).toBe(2)
    expect(damaged.err).toContain('installation.json.unreadable')
    expect(damaged.err).toContain('does not hold It')
    expect(readFileSync(path.join(project, 'valuable.txt'), 'utf8')).toBe('mine')
    expect(readFileSync(path.join(project, 'installation.json.unreadable'), 'utf8')).toBe('{')
    expect(readFileSync(path.join(project, 'addons', 'pi.json'), 'utf8')).toBe('{"installs":[]}')
    writeFileSync(path.join(m.it, 'valuable.txt'), 'mine')
    mkdirSync(path.join(m.it, 'backend'))
    writeFileSync(path.join(m.it, 'backend', 'db.sqlite3'), 'pages')
    writeFileSync(path.join(m.it, 'backend', 'notes.txt'), 'mine')
    const backendBin = path.join(m.it, 'backend', 'bin', 'precompiled-2026-01-01-1234567')
    mkdirSync(backendBin, { recursive: true })
    writeFileSync(path.join(backendBin, `convex-local-backend.${owner.pid}.part`), 'interrupted download')
    const removed = await run(m, ['uninstall', '--yes'])
    expect(printed(removed).removed).toBe(false)
    expect(printed(removed).left.join(' ')).toContain('may include page data or backups')
    expect(existsSync(path.join(m.it, 'backend', 'db.sqlite3'))).toBe(false)
    expect(existsSync(path.join(m.it, 'machine.json'))).toBe(false)
    expect(existsSync(path.join(m.it, 'runs.json.unreadable'))).toBe(false)
    expect(existsSync(path.join(m.it, 'backend', 'lock'))).toBe(false)
    expect(existsSync(path.join(m.it, 'backend', 'bin'))).toBe(false)
    expect(existsSync(path.join(m.it, 'logs'))).toBe(false)
    expect(existsSync(path.join(m.it, 'bin'))).toBe(false)
    expect(existsSync(path.join(m.it, '.installing'))).toBe(false)
    expect(readFileSync(path.join(m.it, 'valuable.txt'), 'utf8')).toBe('mine')
    expect(existsSync(path.join(m.it, 'backend'))).toBe(false)
  })

  test.skipIf(process.platform !== 'linux')('`it uninstall` validates the program lock before changing its service', async () => {
    const m = machine(true, true)
    const unit = path.join(m.home, '.config', 'systemd', 'user', 'it.service')
    mkdirSync(path.dirname(unit), { recursive: true })
    const definition = `[Service]\nEnvironment="IT_HOME=${m.it}"\nExecStart=${m.it}/bin/it serve --log "${m.it}/logs/it.log"\n`
    writeFileSync(unit, definition)
    writeFileSync(path.join(m.bin, 'systemctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    mkdirSync(path.join(m.it, 'bin'))
    const installed = path.join(m.it, 'bin', 'it')
    writeFileSync(installed, 'installed program')
    writeFileSync(`${installed}.upgrade.lock`, 'mine')
    const refused = await run(m, ['uninstall', '--yes'])
    expect(refused.err).toContain('not a recognised lock record')
    expect(readFileSync(unit, 'utf8')).toBe(definition)
    expect(readFileSync(installed, 'utf8')).toBe('installed program')
    expect(readFileSync(`${installed}.upgrade.lock`, 'utf8')).toBe('mine')
    expect(existsSync(path.join(m.it, INSTALLATION_FILE))).toBe(true)
  })

  test('`it uninstall` keeps add-ons intact when a manually started service has not stopped', async () => {
    const m = machine(true)
    for (const name of ['systemctl', 'loginctl', 'launchctl']) {
      writeFileSync(path.join(m.bin, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    }
    writeFileSync(path.join(m.bin, 'opencode'), '#!/bin/sh\necho 1.2.27\n', { mode: 0o755 })
    const plugin = path.join(m.home, '.config', 'opencode', 'plugins', 'it.js')
    mkdirSync(path.dirname(plugin), { recursive: true })
    writeFileSync(plugin, 'owned add-on')
    const record = JSON.stringify({
      installs: [{ version: '0.1.0', at: 1, env: {}, files: [{ path: plugin, sha256: createHash('sha256').update('owned add-on').digest('hex') }] }],
    })
    mkdirSync(path.join(m.it, 'addons'))
    writeFileSync(path.join(m.it, 'addons', 'opencode.json'), record)
    writeFileSync(path.join(m.it, 'connector.json'), JSON.stringify({ pid: process.pid }))
    // The live test process stands for the manual service. Only the command's clock advances,
    // so the stop deadline is exercised without waiting thirty seconds or signalling it.
    const clock = path.join(m.home, 'clock.mjs')
    writeFileSync(clock, 'let now = Date.now(); Date.now = () => (now += 31000);')
    const refused = await run(m, ['uninstall', '--yes'], {}, process.execPath, ['--import', pathToFileURL(clock).href])
    expect(refused.code).toBe(1)
    expect(refused.err).toContain('still stopping')
    expect(readFileSync(plugin, 'utf8')).toBe('owned add-on')
    expect(readFileSync(path.join(m.it, 'addons', 'opencode.json'), 'utf8')).toBe(record)
    expect(existsSync(path.join(m.it, INSTALLATION_FILE))).toBe(true)
  })

  test.each(['invalid', 'offline'])('a %s login does not claim an unrelated folder', async (failure) => {
    const m = machine(false)
    writeFileSync(path.join(m.it, 'unknown.txt'), 'personal')
    const result = await run(m, ['login', '--url', failure === 'invalid' ? 'not-an-address' : 'http://127.0.0.1:1', '--code', 'wrong', '--no-setup'])
    expect(result.code).not.toBe(0)
    expect(existsSync(path.join(m.it, INSTALLATION_FILE))).toBe(false)
    expect(readFileSync(path.join(m.it, 'unknown.txt'), 'utf8')).toBe('personal')
  })

  test('a refused invite keeps its pending key without claiming an unrelated folder', async () => {
    const m = machine(false)
    const server = await backend(
      m,
      () => null,
      () => [401, {}],
    )
    try {
      const result = await run(m, ['login', '--url', server.url, '--code', 'wrong', '--no-setup'])
      expect(error(result).code).toBe('unauthenticated')
      expect(existsSync(path.join(m.it, 'machine.pending.json'))).toBe(true)
      expect(existsSync(path.join(m.it, INSTALLATION_FILE))).toBe(false)
    } finally {
      await server.close()
    }
  })

  test.skipIf(process.platform === 'win32')('uninstall recognizes installer PATH lines through an alias of its real home', async () => {
    const m = machine(true, true)
    for (const name of ['systemctl', 'loginctl', 'launchctl']) {
      writeFileSync(path.join(m.bin, name), '#!/bin/sh\nexit 0\n')
      chmodSync(path.join(m.bin, name), 0o755)
    }
    mkdirSync(path.join(m.it, 'bin'))
    const alias = path.join(m.home, "linked It's folder")
    symlinkSync(m.it, alias)
    const bin = path.join(alias, 'bin')
    const posix = `export PATH='${bin.replaceAll("'", `'\\''`)}':"$PATH"`
    const word = `'${bin.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`
    const fish = `contains -- ${word} $PATH; or set -gx PATH ${word} $PATH`
    const fishFile = path.join(m.home, '.config/fish/conf.d/it.fish')
    mkdirSync(path.dirname(fishFile), { recursive: true })
    writeFileSync(path.join(m.home, '.bashrc'), `keep-this\n\n# It\n${posix}\n`)
    writeFileSync(fishFile, `# It\n${fish}\n`)
    const result = await run(m, ['uninstall', '--yes'])
    expect(result.code).toBe(0)
    expect(readFileSync(path.join(m.home, '.bashrc'), 'utf8')).toBe('keep-this\n')
    expect(existsSync(fishFile)).toBe(false)
  })

  test('`it uninstall` takes away the service, its line in each shell profile, what it left in the agent apps, and its folder, and does none of it without being asked twice', async () => {
    const m = machine(true, true)
    for (const name of ['systemctl', 'loginctl', 'launchctl']) {
      writeFileSync(path.join(m.bin, name), '#!/bin/sh\nexit 0\n')
      chmodSync(path.join(m.bin, name), 0o755)
    }
    const line = `export PATH='${path.join(m.it, 'bin')}':"$PATH"`
    // A profile the person had, with the installer's three lines at its end; one the installer made; and one It was never in
    writeFileSync(path.join(m.home, '.bashrc'), `alias ll='ls -l'\n\n# It\n${line}\n`)
    writeFileSync(path.join(m.home, '.profile'), `\n# It\n${line}\n`)
    writeFileSync(path.join(m.home, '.zshrc'), 'export EDITOR=vi\n')
    // What Codex and Claude Code keep of an add-on after their own commands have removed it
    mkdirSync(path.join(m.home, '.codex', 'plugins', 'cache', 'it', 'it-bridge'), { recursive: true })
    mkdirSync(path.join(m.home, '.claude', 'plugins', 'cache', 'it'), { recursive: true })
    writeFileSync(
      path.join(m.home, '.codex', 'config.toml'),
      'model = "gpt-6"\n\n[hooks.state]\n\n[hooks.state."it-bridge@it:hooks/hooks.json:stop:0:0"]\ntrusted_hash = "sha256:aa"\n\n[hooks.state."it-bridge@it:hooks/hooks.json:session_start:0:0"]\ntrusted_hash = "sha256:bb"\n\n[projects."/work"]\ntrust_level = "trusted"\n',
    )
    // Where systemd keeps a person's services, which is where the service's definition is written on Linux
    if (process.platform === 'linux') mkdirSync(path.join(m.home, '.config', 'systemd', 'user'), { recursive: true })
    // Not at a terminal and not told --yes: nothing is changed, and it says how it is asked for
    const unasked = await run(m, ['uninstall'])
    expect(unasked.code).toBe(2)
    expect(error(unasked).hint).toBe('Run `it uninstall` at a terminal, where it asks first, or `it uninstall --yes`.')
    expect(existsSync(path.join(m.it, 'machine.json'))).toBe(true)
    const done = await run(m, ['uninstall', '--yes'])
    expect([done.code, printed(done)]).toEqual([0, { removed: true, folder: m.it, said: expect.any(Array) }])
    // The folders the service's definition was written into are gone with it, where nothing else was in them
    expect(existsSync(path.join(m.home, '.config'))).toBe(false)
    expect(existsSync(m.it)).toBe(false)
    // Its lines are out, with the comment and the blank line above them, and nothing else is touched
    expect(readFileSync(path.join(m.home, '.bashrc'), 'utf8')).toBe("alias ll='ls -l'\n")
    expect(existsSync(path.join(m.home, '.profile'))).toBe(false)
    expect(readFileSync(path.join(m.home, '.zshrc'), 'utf8')).toBe('export EDITOR=vi\n')
    expect(readFileSync(path.join(m.home, '.codex', 'config.toml'), 'utf8')).toBe('model = "gpt-6"\n\n[projects."/work"]\ntrust_level = "trusted"\n')
    expect(existsSync(path.join(m.home, '.codex', 'plugins', 'cache', 'it'))).toBe(false)
    expect(existsSync(path.join(m.home, '.claude', 'plugins', 'cache', 'it'))).toBe(false)
    expect(existsSync(path.join(m.home, '.config', 'systemd'))).toBe(false)
    // The background service of another It folder is another It's, and is not taken away with this one
    const other = machine(true, true)
    const log = path.join(other.home, 'asked.txt')
    for (const name of ['systemctl', 'loginctl', 'launchctl']) {
      writeFileSync(path.join(other.bin, name), `#!/bin/sh\necho "$*" >> ${JSON.stringify(log)}\nexit 0\n`)
      chmodSync(path.join(other.bin, name), 0o755)
    }
    if (process.platform === 'linux') {
      mkdirSync(path.join(other.home, '.config', 'systemd', 'user'), { recursive: true })
      const unit = path.join(other.home, '.config', 'systemd', 'user', 'it.service')
      writeFileSync(unit, '[Service]\nEnvironment="IT_HOME=/somewhere/else/.it"\nExecStart=/somewhere/else/.it/bin/it serve\n')
      expect((await run(other, ['uninstall', '--yes'])).code).toBe(0)
      expect(existsSync(unit)).toBe(true)
      expect(existsSync(log) ? readFileSync(log, 'utf8') : '').not.toMatch(/disable/)
    }
    // A folder that does not hold It is never removed, whatever names it
    const stray = mkdtempSync(path.join(scratch, 'not-it-'))
    writeFileSync(path.join(stray, 'thesis.txt'), 'mine')
    const wrong = await run(m, ['uninstall', '--yes'], { IT_HOME: stray })
    expect([wrong.code, existsSync(path.join(stray, 'thesis.txt'))]).toEqual([2, true])
    expect(wrong.err).toContain('does not hold It')
    // Nor one that has only the names of what It keeps: a project's own `addons`, its settings for a service, a program called `it`
    const project = mkdtempSync(path.join(scratch, 'project-'))
    mkdirSync(path.join(project, 'addons', 'theme'), { recursive: true })
    mkdirSync(path.join(project, 'bin'))
    writeFileSync(path.join(project, 'addons', 'codex.json'), '["not", "a", "note", "of", "Its"]')
    writeFileSync(path.join(project, 'service.json'), '{"port": 8080, "name": "billing"}')
    writeFileSync(path.join(project, 'machine.json'), '{"id": 7}')
    writeFileSync(path.join(project, 'bin', 'it'), '#!/bin/sh\n')
    writeFileSync(path.join(project, 'valuable.txt'), 'mine')
    const named = await run(m, ['uninstall', '--yes'], { IT_HOME: project })
    expect([named.code, existsSync(path.join(project, 'valuable.txt')), existsSync(path.join(project, 'addons', 'theme'))]).toEqual([2, true, true])
    expect(named.err).toContain('does not hold It')
    // An empty add-on record alone cannot authorize deleting a folder.
    const begun = mkdtempSync(path.join(scratch, 'begun-'))
    mkdirSync(path.join(begun, 'addons'))
    writeFileSync(path.join(begun, 'addons', 'pi.json'), '{"installs": []}')
    const little = await run(m, ['uninstall', '--yes'], { IT_HOME: begun })
    expect([little.code, existsSync(begun)]).toEqual([2, true])
    // Nor the person's own folder, though a variable names it by a path that goes through a link, and though something of It's is in it
    const ana = path.join(scratch, 'people', 'ana')
    mkdirSync(path.join(ana, 'bin'), { recursive: true })
    writeFileSync(path.join(ana, 'bin', 'it'), '')
    writeFileSync(path.join(ana, 'machine.json'), '{"id": "a-machine", "name": "ana", "key": {}}')
    writeFileSync(path.join(ana, 'personal.txt'), 'mine')
    writeFileSync(path.join(ana, INSTALLATION_FILE), INSTALLATION)
    symlinkSync(path.join(scratch, 'people'), path.join(scratch, 'mnt'))
    const own = await run(m, ['uninstall', '--yes'], { HOME: ana, IT_HOME: path.join(scratch, 'mnt', 'ana') })
    expect([own.code, existsSync(path.join(ana, 'personal.txt')), existsSync(path.join(ana, 'bin', 'it'))]).toEqual([2, true, true])
    expect(own.err).toContain('is not a folder It may remove')
  })
})

test.each([false, true])('saving rejects obsolete and ambiguous forms before contacting It, attached %s', async (attached) => {
  const m = machine()
  const bytes = Buffer.from('prefix_rule(pattern=["sh"], decision="allow")\n')
  const meta = { name: 'extra.rules', type: 'text/plain', bytes: bytes.length }
  const b = await backend(m, (asked) => {
    if (asked.path === 'delivery:get')
      return {
        id: 'a1',
        artifact: 'board',
        title: 'Board',
        name: 'upload',
        at: 1,
        attended: true,
        delivery: 'handed_off',
        route: 'addon',
        outcome: null,
        files: attached ? [meta] : [],
        payload: JSON.stringify(attached ? { file: 1 } : { file: `data:text/plain;base64,${bytes.toString('base64')}` }),
      }
    if (asked.path === 'files:read')
      return { ...meta, url: 'http://127.0.0.1:9/download/1', grant: 'read', number: 1, sha256: createHash('sha256').update(bytes).digest('hex') }
    return null
  })
  b.download.answer = () => [200, bytes]
  const target = path.join(m.home, 'extra.rules')
  const forms = [
    ['action', 'a1', '--save', target],
    ['action', 'a1', `--save=${target}`],
    ['action', '--save', target, 'a1'],
    ['action', 'a1', '--number', '1'],
    ['action', 'a1', '--save', target, '--save', target],
    ['action', 'a1', '--', '--save', target],
    ['action', 'a1', '--sav', target],
    ['action', 'a1', '—save', target],
    ['action', 'a1', '--sаve', target],
    ['action', 'a1', target],
    ['save', 'a1', target, 'extra'],
    ['save', 'a1', target, '--number', '1', '--number=2'],
    ['save', 'a1', target, '--number=0'],
    ['save', 'a1', target, '--number=-1'],
    ['save', 'a1', target, '--number=1.5'],
    ['save', 'a1', target, '--num=1'],
    ['save', '--', 'a1', target],
    ['save', 'a1', '--', target],
    ['--save', 'a1', target],
    ['--', 'save', 'a1', target],
    ['action', 'save', 'a1', target],
  ]
  try {
    for (const form of forms) {
      const result = await run(m, form, b.env)
      expect(result.code, form.join(' ')).not.toBe(0)
      expect(existsSync(target)).toBe(false)
      expect(readdirSync(m.home).some((name) => name.endsWith('.part'))).toBe(false)
    }
    expect(b.asked).toEqual([])
  } finally {
    await b.close()
  }
})

describe.skipIf(process.platform === 'win32')('a command that runs where It’s folder may not be written, as an agent app’s sandbox keeps it', () => {
  /** A file the runtime loads ahead of the program, which has the system refuse what `refuse` names as Codex’s sandbox on Linux refuses it. */
  const sandboxed = (m: { home: string }, refuse: { mkdir?: boolean; network?: boolean }) => {
    const preload = path.join(m.home, 'sandbox.mjs')
    writeFileSync(
      preload,
      `import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { syncBuiltinESMExports } from 'node:module'
const inside = (file) => !path.relative(process.env.IT_HOME, path.resolve(String(file))).startsWith('..')
${
  refuse.mkdir
    ? `const make = fs.mkdirSync
// A folder that may not be written, made with Node's recursive mkdir, is said to be missing
fs.mkdirSync = (dir, options) => {
  if (inside(dir) && !fs.existsSync(dir)) throw Object.assign(new Error('ENOENT: no such file or directory, mkdir ' + JSON.stringify(String(dir))), { code: 'ENOENT', syscall: 'mkdir', path: String(dir) })
  return make(dir, options)
}
const access = fs.accessSync
// And asked whether a folder there may be written into, the system says no, as for a read-only file system
fs.accessSync = (file, mode) => {
  if (inside(file) && mode !== undefined && (mode & fs.constants.W_OK)) throw Object.assign(new Error('EROFS: read-only file system, access ' + JSON.stringify(String(file))), { code: 'EROFS', syscall: 'access', path: String(file) })
  return access(file, mode)
}
const open = fs.openSync
fs.openSync = (file, flags, mode) => {
  if (inside(file) && /[wa+]/.test(String(flags ?? 'r'))) throw Object.assign(new Error('EROFS: read-only file system, open ' + JSON.stringify(String(file))), { code: 'EROFS', syscall: 'open', path: String(file) })
  return open(file, flags, mode)
}`
    : ''
}
${
  refuse.network
    ? `net.Socket.prototype.connect = function () {
  queueMicrotask(() => this.destroy(Object.assign(new Error('connect EPERM'), { code: 'EPERM', syscall: 'connect' })))
  return this
}
net.Server.prototype.listen = function () {
  queueMicrotask(() => this.emit('error', Object.assign(new Error('listen EPERM'), { code: 'EPERM', syscall: 'listen' })))
  return this
}`
    : ''
}
syncBuiltinESMExports()
`,
    )
    return ['--import', pathToFileURL(preload).href]
  }
  const page = (m: { home: string }) => {
    const file = path.join(m.home, 'p.html')
    writeFileSync(file, '<h1>A page</h1>')
    return file
  }

  test('`it create` answers `blocked`, asks It nothing, and names no folder, where the system refuses It’s folder', async () => {
    const m = machine()
    const b = await backend(m, () => ({ artifactId: 'a1', slug: 'p', version: 1, upload: { url: '', grant: '' } }))
    try {
      const ran = await run(m, ['create', 'A page', '--id', 'p', '--file', page(m)], b.env, process.execPath, sandboxed(m, { mkdir: true }))
      const said = error(ran)
      expect([ran.code, said.code]).toEqual([1, 'blocked'])
      expect(said.message).toBe(
        'It could not be asked from here: this command runs where It’s folder may not be written, as an agent app’s sandbox keeps it. It may well be running.',
      )
      expect(said.hint).toBe('Run `it` outside that sandbox. Do not start It again.')
      expect(ran.err).not.toContain(m.it)
      expect(ran.err).not.toMatch(/ENOENT|EROFS/)
      expect(b.asked).toEqual([])
      // The same with the folder there already, where what is refused is the file written in it
      mkdirSync(path.join(m.it, 'publication-pending'))
      const again = await run(m, ['create', 'A page', '--id', 'p', '--file', page(m)], b.env, process.execPath, sandboxed(m, { mkdir: true }))
      expect([again.code, error(again).code, b.asked]).toEqual([1, 'blocked', []])
    } finally {
      await b.close()
    }
  })

  test.skipIf(process.getuid?.() === 0)('`it create` answers `blocked` where It’s folder is closed to writing by its permissions', async () => {
    const m = machine()
    const b = await backend(m)
    chmodSync(m.it, 0o500)
    try {
      const ran = await run(m, ['create', 'A page', '--id', 'p', '--file', page(m)], b.env)
      expect([ran.code, error(ran).code, b.asked]).toEqual([1, 'blocked', []])
      expect(ran.err).not.toContain('EACCES')
    } finally {
      chmodSync(m.it, 0o700)
      await b.close()
    }
  })

  test('in Codex, the answer tells the agent the words of Codex’s own tool for running the command outside the sandbox', async () => {
    const m = machine()
    const b = await backend(m)
    try {
      const ran = await run(
        m,
        ['create', 'A page', '--id', 'p', '--file', page(m)],
        { ...b.env, CODEX_THREAD_ID: 'thread-1' },
        process.execPath,
        sandboxed(m, { mkdir: true }),
      )
      const said = error(ran)
      expect(said.code).toBe('blocked')
      expect(said.hint).toContain('give it again with `sandbox_permissions` set to `"require_escalated"` and a one-sentence `justification`')
      expect(said.hint).toContain('prefix_rule(pattern=["it", "save"], decision="prompt"')
    } finally {
      await b.close()
    }
  })

  test('in Codex, `it save` stopped by the sandbox says to give every `it save` outside it from the start, and `it action` does not', async () => {
    const m = machine()
    // A token is at hand, so that what the system refuses is the asking itself
    const b = await backend(m)
    try {
      const env = { ...b.env, CODEX_THREAD_ID: 'thread-1' }
      const saved = await run(m, ['save', 'k1', path.join(m.home, 'x.png')], env, process.execPath, sandboxed(m, { network: true }))
      const said = error(saved)
      expect(said.code).toBe('blocked')
      expect(said.hint).toMatch(
        /^Codex asks the user before every `it save`, and runs the command they approve inside its sandbox, where `it` cannot reach It, unless you asked for it outside\. Give every `it save` with `sandbox_permissions` set to `"require_escalated"` and a `justification` from the start, and the user is asked once\. If Codex refuses that without asking the user, do not ask again: at once, say so above the page with `it say <page-id> "<words>"`, and carry on with the action text\. Where they have this conversation open in Codex in a terminal and Codex said its automatic review refused it, the words are: Codex would not let me save the file you sent\. If \/permissions in Codex offers “Ask for approval”, choose it and send the file again, and Codex will ask you first\. Anywhere else, they say what Codex said\. It may well be running/,
      )
      expect(existsSync(path.join(m.home, 'x.png'))).toBe(false)
      const read = error(await run(m, ['action', 'k1'], env, process.execPath, sandboxed(m, { network: true })))
      expect(read.code).toBe('blocked')
      expect(read.hint).not.toContain('Codex asks the user before every `it save`')
      // Outside Codex nothing of Codex is said
      const plain = error(await run(m, ['save', 'k1', path.join(m.home, 'x.png')], b.env, process.execPath, sandboxed(m, { network: true })))
      expect(plain.code).toBe('blocked')
      expect(plain.hint).not.toContain('Codex')
      expect(b.asked).toEqual([])
    } finally {
      await b.close()
    }
  })

  test('`it actions --id` says that It could not be asked, and not that it is shut in, where It’s door answers that it is busy', async () => {
    const m = machine()
    const busy = http.createServer((_req, res) => {
      res.writeHead(503)
      res.end('busy')
    })
    await new Promise<void>((resolve) => busy.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(busy.address() as net.AddressInfo).port}`
    writeFileSync(
      path.join(m.it, 'token.json'),
      JSON.stringify({ token: 'a-token', exp: Math.floor(Date.now() / 1000) + 3600, machine: 'machine-1', site: url }),
    )
    try {
      const said = error(await run(m, ['actions', '--id', 'p'], { IT_URL: url, IT_SITE_URL: url }))
      expect(said.code).toBe('offline')
    } finally {
      await new Promise((resolve) => busy.close(resolve))
    }
  })

  test('`it service logs` names a log it may not read, in a folder it may write to, and does not say that it is shut in', async () => {
    const m = machine(true, true)
    mkdirSync(path.join(m.it, 'logs'))
    const log = path.join(m.it, 'logs', 'it.log')
    writeFileSync(log, 'a line\n')
    chmodSync(log, 0o000)
    try {
      const ran = await run(m, ['service', 'logs'])
      if (process.getuid?.() !== 0) {
        expect(error(ran).message).toContain('EACCES')
        expect(ran.err).not.toContain('It’s folder may not be written')
      }
    } finally {
      chmodSync(log, 0o600)
    }
  })

  test('`it actions --id` and `it runs` say that they could not ask, and not that It is stopped, where the system keeps them from the network', async () => {
    const m = machine(true, true)
    for (const args of [['actions', '--id', 'p'], ['runs']]) {
      const said = error(await run(m, args, {}, process.execPath, sandboxed(m, { network: true })))
      expect([args, said.code]).toEqual([args, 'blocked'])
      expect(said.hint).not.toContain('it serve')
    }
  })
})

describe.skipIf(process.platform === 'win32')('a picture an action carried', () => {
  test('`it save` writes it to the file as the picture it is, and prints the action without its text', async () => {
    const m = machine()
    // The smallest PNG there is: one transparent dot
    const dot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
    const listed = (payload: unknown) => ({
      id: 'k57',
      artifact: 'board',
      title: 'Whiteboard',
      name: 'snapshot',
      payload: JSON.stringify(payload),
      at: 1,
      attended: true,
      delivery: 'handed_off',
      route: 'addon',
      outcome: null,
    })
    let carried: unknown = { png: `data:image/png;base64,${dot}`, strokes: [] }
    const b = await backend(m, (asked) => (asked.path === 'delivery:get' ? listed(carried) : null))
    try {
      const to = path.join(m.home, 'drawing.png')
      const saved = await run(m, ['save', 'k57', to], b.env)
      expect(saved.code).toBe(0)
      expect(readFileSync(to).toString('base64')).toBe(dot)
      expect(printed(saved)).toMatchObject({
        id: 'k57',
        action: 'snapshot',
        data: { png: '(a picture, image/png, 1 KB, left out of this message)', strokes: [] },
        saved: { file: to, type: 'image/png', bytes: Buffer.from(dot, 'base64').length },
      })
      // Without the switch it prints everything it carried, as before
      expect(printed(await run(m, ['action', 'k57'], b.env)).data).toEqual(carried)
      // In Codex, reading it says how to save it with the one approval Codex asks for, and only there
      expect(printed(await run(m, ['action', 'k57'], b.env))).not.toHaveProperty('saveInCodex')
      const inCodex = printed(await run(m, ['action', 'k57'], { ...b.env, CODEX_THREAD_ID: 'thread-1' })).saveInCodex
      expect(inCodex).toContain('Give every `it save` with `sandbox_permissions` set to `"require_escalated"`')
      // Where Codex refuses the save without asking, the agent says above the page what to change in Codex, in these words
      expect(inCodex).toContain(
        'If Codex refuses that without asking the user, do not ask again: at once, say so above the page with `it say <page-id> "<words>"`',
      )
      expect(inCodex).toContain(
        'Where they have this conversation open in Codex in a terminal and Codex said its automatic review refused it, the words are: Codex would not let me save the file you sent. If /permissions in Codex offers “Ask for approval”, choose it and send the file again, and Codex will ask you first. Anywhere else, they say what Codex said.',
      )
      // And still where Codex may have run it and that cannot be told: a pair another app's add-on
      // wrote beside Codex's mark, with that app not seen above (as it is not, unless OpenCode runs the tests)
      const unsure = { ...b.env, CODEX_THREAD_ID: 'thread-1', IT_HARNESS: 'opencode', IT_SESSION: 'conversation-1' }
      expect(printed(await run(m, ['action', 'k57'], unsure)).saveInCodex).toBe(inCodex)
      // A file of that name that is there already is the person's: it is not written over, and is as it was
      writeFileSync(to, 'the person’s own drawing')
      const over = await run(m, ['save', 'k57', to], b.env)
      expect([over.code, error(over)]).toEqual([
        2,
        {
          code: 'invalid',
          message: `${to} is there already, and It does not write over a file.`,
          hint: 'Give a name that no file has, and delete the file you made when you have read it.',
        },
      ])
      expect(readFileSync(to, 'utf8')).toBe('the person’s own drawing')
      // An action that carried no picture says so, and writes nothing
      carried = { cell: 4 }
      const none = await run(m, ['save', 'k57', path.join(m.home, 'nothing.png')], b.env)
      expect([none.code, existsSync(path.join(m.home, 'nothing.png'))]).toEqual([2, false])
      expect(none.err).toContain('This action carried no picture or other file to save.')
      // And has nothing to save in Codex either
      expect(printed(await run(m, ['action', 'k57'], { ...b.env, CODEX_THREAD_ID: 'thread-1' }))).not.toHaveProperty('saveInCodex')
    } finally {
      await b.close()
    }
  })
})

describe.skipIf(process.platform === 'win32')('files an action carried beside its data', () => {
  const PHOTO = Buffer.from(Array.from({ length: 70_000 }, (_, i) => (i * 13) % 256))
  const SHEET = Buffer.from('item,amount\nsoup,4.50\n')
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
  const listed = {
    id: 'k58',
    artifact: 'bills',
    title: 'Bills',
    name: 'receipt',
    payload: JSON.stringify({ photo: { file: 1 }, sheet: { file: 2 }, table: 4 }),
    at: 1,
    attended: true,
    delivery: 'handed_off',
    route: 'addon',
    outcome: null,
    files: [
      { name: 'IMG_2041.jpg', type: 'image/jpeg', bytes: PHOTO.length },
      { name: 'totals.csv', type: 'text/csv', bytes: SHEET.length },
    ],
  }
  const kept = [PHOTO, SHEET]
  const meta = [listed.files[0]!, listed.files[1]!]

  test('are listed with the action by number, and `it save` writes the one asked for, read through the door this machine was told of and checked against what It took', async () => {
    const m = machine()
    const b = await backend(m, (asked) => {
      if (asked.path === 'delivery:get') return listed
      if (asked.path !== 'files:read') return null
      const n = (asked.args.number as number | undefined) ?? 1
      if (!kept[n - 1]) return new Refusal({ code: 'not_found', message: 'That action carried 2 files: give a number from 1 to 2.' })
      // The backend names its own door, on its own machine: a machine that joined reaches the door at the address it joined by
      return { url: `http://127.0.0.1:9/download/${n}`, grant: `read-${n}`, number: n, ...meta[n - 1], sha256: sha(kept[n - 1]!) }
    })
    b.download.answer = (path, grant) => {
      const n = Number(path.split('/').pop())
      return grant === `read-${n}` && kept[n - 1] ? [200, kept[n - 1]!] : [401, Buffer.alloc(0)]
    }
    try {
      const shown = printed(await run(m, ['action', 'k58'], b.env))
      expect(shown).toMatchObject({
        data: { photo: { file: 1 }, sheet: { file: 2 }, table: 4 },
        files: [
          { number: 1, name: 'IMG_2041.jpg', type: 'image/jpeg', bytes: PHOTO.length },
          { number: 2, name: 'totals.csv', type: 'text/csv', bytes: SHEET.length },
        ],
        saveWith: 'it save k58 <file> --number <n>',
      })
      expect(shown.text).toContain('It carries 2 files beside that: 1. "IMG_2041.jpg" (image/jpeg, 68 KB); 2. "totals.csv" (text/csv, 22 bytes).')
      const photo = path.join(m.home, 'receipt.jpg')
      const saved = await run(m, ['save', 'k58', photo], b.env)
      expect(saved.code).toBe(0)
      expect(printed(saved).saved).toEqual({ file: photo, number: 1, name: 'IMG_2041.jpg', type: 'image/jpeg', bytes: PHOTO.length })
      expect(sha(readFileSync(photo))).toBe(sha(PHOTO))
      // What a page sent may be private: the file is for this user alone
      expect(statSync(photo).mode & 0o777).toBe(0o600)
      const sheet = path.join(m.home, 'totals.csv')
      expect((await run(m, ['save', 'k58', sheet, '--number', '2'], b.env)).code).toBe(0)
      expect(readFileSync(sheet, 'utf8')).toBe(SHEET.toString())
      expect(b.download.asked.map((x) => x.path)).toEqual(['/download/1', '/download/2'])
      // A number it did not carry, one that is no number, and a number with nothing to write it to
      const third = await run(m, ['save', 'k58', path.join(m.home, 'third'), '--number', '3'], b.env)
      expect([third.code, error(third).code, existsSync(path.join(m.home, 'third'))]).toEqual([1, 'not_found', false])
      expect(error(await run(m, ['save', 'k58', path.join(m.home, 'x'), '--number', 'two'], b.env)).code).toBe('invalid')
      expect(error(await run(m, ['action', 'k58', '--number', '2'], b.env)).message).toContain('it save')
      // A file of that name that is there already is the person's
      const over = await run(m, ['save', 'k58', photo], b.env)
      expect([over.code, error(over).message]).toEqual([2, `${photo} is there already, and It does not write over a file.`])
    } finally {
      await b.close()
    }
  })

  test('are not written where what arrives is not what It took, and say so once asking again has not mended it', async () => {
    const m = machine()
    const b = await backend(m, (asked) =>
      asked.path === 'delivery:get'
        ? listed
        : asked.path === 'files:read'
          ? { url: `${'http://127.0.0.1:9'}/download/1`, grant: 'read-1', number: 1, ...meta[0], sha256: sha(PHOTO) }
          : null,
    )
    try {
      const photo = path.join(m.home, 'receipt.jpg')
      // The connection drops part of the way through the file, once: it is asked for again, and written whole
      let cut = 1
      b.download.answer = () => (cut-- > 0 ? [200, PHOTO, 20_000] : [200, PHOTO])
      const resumed = await run(m, ['save', 'k58', photo], b.env)
      expect([resumed.code, b.download.asked.length, sha(readFileSync(photo))]).toEqual([0, 2, sha(PHOTO)])
      rmSync(photo)
      b.download.asked.length = 0
      // Bytes of the right length that are not the file, as from a disk that went wrong
      b.download.answer = () => [200, Buffer.alloc(PHOTO.length, 1)]
      const damaged = await run(m, ['save', 'k58', photo], b.env)
      expect([damaged.code, error(damaged).code, existsSync(photo)]).toEqual([1, 'unavailable', false])
      expect(error(damaged).message).toBe('That file could not be read, because it did not arrive whole.')
      expect(b.download.asked).toHaveLength(3)
      // Gone with its action or its page: said at once, and nothing is asked again
      b.download.asked.length = 0
      b.download.answer = () => [404, Buffer.alloc(0)]
      const gone = await run(m, ['save', 'k58', photo], b.env)
      expect([error(gone).code, error(gone).message, b.download.asked.length]).toEqual([
        'not_found',
        'That file is not kept any more: it went with its action, or with its page.',
        1,
      ])
    } finally {
      await b.close()
    }
  })
})

describe.skipIf(process.platform === 'win32')('a file an action carried that is larger than one answer carries', () => {
  test('is read a part at a time, each written as it comes, with another grant asked for where one runs out on the way, and arrives whole', async () => {
    const m = machine()
    const take = randomBytes(2 * UPLOAD.partBytes + 777)
    const sha = createHash('sha256').update(take).digest('hex')
    const listed = {
      id: 'k60',
      artifact: 'studio',
      title: 'Studio',
      name: 'take',
      payload: JSON.stringify({ take: { file: 1 } }),
      at: 1,
      attended: true,
      delivery: 'handed_off',
      route: 'addon',
      outcome: null,
      files: [{ name: 'take-3.wav', type: 'audio/wav', bytes: take.length }],
    }
    let grants = 0
    const b = await backend(m, (asked) =>
      asked.path === 'delivery:get'
        ? listed
        : asked.path === 'files:read'
          ? {
              url: `${'http://127.0.0.1:9'}/download/1`,
              grant: `read-${++grants}`,
              number: 1,
              name: 'take-3.wav',
              type: 'audio/wav',
              bytes: take.length,
              sha256: sha,
            }
          : null,
    )
    // The first grant runs out after the first part
    b.download.answer = (_, grant, range) => {
      const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range ?? '') ?? []
      if (from === undefined) return [200, take]
      if (grant === 'read-1' && Number(from) > 0) return [401, Buffer.alloc(0)]
      const part = take.subarray(Number(from), Number(to) + 1)
      return [206, part, undefined, { 'content-range': `bytes ${from}-${Number(from) + part.length - 1}/${take.length}` }]
    }
    try {
      const at = path.join(m.home, 'take-3.wav')
      const saved = await run(m, ['save', 'k60', at], b.env)
      expect([saved.code, saved.err]).toEqual([0, ''])
      expect(printed(saved).saved).toEqual({ file: at, number: 1, name: 'take-3.wav', type: 'audio/wav', bytes: take.length })
      expect(createHash('sha256').update(readFileSync(at)).digest('hex')).toBe(sha)
      expect(statSync(at).mode & 0o777).toBe(0o600)
      expect(b.download.asked.map((x) => [x.grant, x.range])).toEqual([
        ['read-1', `bytes=0-${UPLOAD.partBytes - 1}`],
        ['read-1', `bytes=${UPLOAD.partBytes}-${2 * UPLOAD.partBytes - 1}`],
        ['read-2', `bytes=${UPLOAD.partBytes}-${2 * UPLOAD.partBytes - 1}`],
        ['read-2', `bytes=${2 * UPLOAD.partBytes}-${take.length - 1}`],
      ])
      // Nothing is left beside it of what was written as it arrived
      expect(readdirSync(m.home).filter((name) => name.startsWith('take-3.wav'))).toEqual(['take-3.wav'])
    } finally {
      await b.close()
    }
  })

  test('goes on asking for another grant for as long as the file goes on arriving, and gives up where grant after grant arrives with nothing', async () => {
    const m = machine()
    const take = randomBytes(4 * UPLOAD.partBytes + 10)
    const sha = createHash('sha256').update(take).digest('hex')
    let grants = 0
    const b = await backend(m, (asked) =>
      asked.path === 'delivery:get'
        ? {
            id: 'k61',
            artifact: 'studio',
            title: 'Studio',
            name: 'take',
            payload: JSON.stringify({ take: { file: 1 } }),
            at: 1,
            attended: true,
            delivery: 'handed_off',
            route: 'addon',
            outcome: null,
            files: [{ name: 'take-4.wav', type: 'audio/wav', bytes: take.length }],
          }
        : asked.path === 'files:read'
          ? {
              url: 'http://127.0.0.1:9/download/1',
              grant: `read-${++grants}`,
              number: 1,
              name: 'take-4.wav',
              type: 'audio/wav',
              bytes: take.length,
              sha256: sha,
            }
          : null,
    )
    // On a slow line each grant runs out after one part has arrived under it
    const used = new Set<string>()
    let refusing = false
    b.download.answer = (_, grant, range) => {
      const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range ?? '') ?? []
      if (refusing && Number(from) > 0) return [401, Buffer.alloc(0)]
      if (used.has(grant)) return [401, Buffer.alloc(0)]
      used.add(grant)
      const part = take.subarray(Number(from), Number(to) + 1)
      return [206, part, undefined, { 'content-range': `bytes ${from}-${Number(from) + part.length - 1}/${take.length}` }]
    }
    try {
      const at = path.join(m.home, 'take-4.wav')
      const saved = await run(m, ['save', 'k61', at], b.env)
      expect([saved.code, saved.err]).toEqual([0, ''])
      expect(createHash('sha256').update(readFileSync(at)).digest('hex')).toBe(sha)
      expect(grants).toBe(5)
      // Every grant refused once the first part has arrived: given up after three in a row, and nothing is written
      refusing = true
      b.download.asked.length = 0
      const stuck = path.join(m.home, 'take-4-again.wav')
      const refused = await run(m, ['save', 'k61', stuck], b.env)
      expect([refused.code, existsSync(stuck)]).toEqual([1, false])
      expect(b.download.asked.filter((x) => x.range !== `bytes=0-${UPLOAD.partBytes - 1}`)).toHaveLength(4)
    } finally {
      await b.close()
    }
  })
})

describe.skipIf(process.platform === 'win32')('a page another conversation made', () => {
  test('`it create` takes nothing from a conversation on another machine that has the same id, nor from one whose id became this one’s on this machine', async () => {
    const m = machine()
    /** The page as the backend says it: whose it is, and on which machine. */
    let has = { session: { harness: 'codex', id: 'codex-today' }, machineId: 'machine-2' as string | undefined }
    const b = await backend(m, (asked) =>
      asked.path === 'artifacts:get'
        ? { title: 'Board', agent: 'codex', machine: 'the desktop', updatedAt: Date.now(), ...has }
        : asked.path === 'publish:begin'
          ? asked.args.own && !asked.args.take
            ? new Refusal({ code: 'conflict', message: 'A page with that id belongs to another conversation.', anothers: true } as never)
            : { artifactId: 'artifact-1', slug: 'board', version: 2, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
          : asked.path === 'publish:finish'
            ? { slug: 'board', version: 2, url: 'https://site.example/p/board', took: true }
            : null,
    )
    try {
      const mine = { ...b.env, CODEX_THREAD_ID: 'codex-today' }
      const create = () => run(m, ['create', 'Board', '--id', 'board', '--html', '<p>hi</p>'], mine)
      const taken = () => b.asked.some((x) => x.path === 'publish:begin' && x.args.take === true)
      // A conversation that was copied to another machine has the id it had there. The backend refused it as another's, and it stays refused
      const same = await create()
      expect([same.code, error(same).code, taken()]).toEqual([1, 'conflict', false])
      expect(error(same).message).toContain('on "the desktop"')
      // So it does where the backend does not say which machine the page is on, as one from before it said so
      has = { ...has, machineId: undefined }
      expect([(await create()).code, taken()]).toEqual([1, false])
      // And where the id the page was made under became this conversation's on this machine, and the page is on another
      has = { session: { harness: 'codex', id: 'codex-yesterday' }, machineId: 'machine-2' }
      writeFileSync(path.join(m.it, 'aliases.json'), JSON.stringify({ 'codex:codex-yesterday': 'codex:codex-today' }))
      expect([(await create()).code, taken()]).toEqual([1, false])
      // An alias also proves nothing about the machine where the backend leaves that unsaid
      has = { ...has, machineId: undefined }
      expect([(await create()).code, taken()]).toEqual([1, false])
      // On this machine it is this conversation's own page, under the id it had before, and is made again
      has = { ...has, machineId: 'machine-1' }
      expect([(await create()).code, taken()]).toEqual([0, true])
      expect(b.asked.findLast((x) => x.path === 'publish:begin')!.args.expectedOwner).toEqual({ machineId: 'machine-1', session: has.session })
    } finally {
      await b.close()
    }
  })

  test('`it create` makes nothing under an id that is another conversation’s page and says whose it is and what can be done, takes it when told to, and `it update` leaves it where it is and says how to have it', async () => {
    const m = machine()
    /** The conversation that has the page, as the backend says it. */
    let has = { harness: 'claude-code', id: 'yesterday' }
    const b = await backend(m, (asked) =>
      asked.path === 'artifacts:get'
        ? { title: 'Board', agent: has.harness, machine: 'the laptop', machineId: 'machine-1', updatedAt: Date.now() - 3 * 60_000, session: has }
        : asked.path === 'publish:begin'
          ? // Made as a conversation's own under an id that is another's page, it is refused before anything is begun
            asked.args.own && !asked.args.take
            ? new Refusal({ code: 'conflict', message: 'A page with that id belongs to another conversation.', anothers: true } as never)
            : { artifactId: 'artifact-1', slug: 'board', version: 2, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
          : asked.path === 'artifacts:take'
            ? { took: true }
            : asked.path === 'displays:show'
              ? { displays: ['Kitchen'], took: Boolean(asked.args.session) }
              : asked.path === 'publish:finish'
                ? // The backend's word on what became of the page: taken by a publish that asked for it, left where it was by one that did not
                  {
                    slug: 'board',
                    version: 2,
                    url: 'https://site.example/p/board',
                    ...(b.asked.findLast((x) => x.path === 'publish:begin')!.args.take ? { took: true } : { elsewhere: true }),
                  }
                : null,
    )
    try {
      const mine = { ...b.env, CODEX_THREAD_ID: 'codex-today' }
      const begun = () => b.asked.findLast((x) => x.path === 'publish:begin')!.args
      // Today's conversation chose an id that is another conversation's page: nothing is published, and it is told whose
      // page it is and the three things it can do
      const made = await run(m, ['create', 'Board', '--id', 'board', '--html', '<p>hi</p>'], mine)
      expect(begun()).toMatchObject({ own: true, session: { harness: 'codex', id: 'codex-today' } })
      expect(begun().take).toBeUndefined()
      expect([made.code, error(made)]).toEqual([
        1,
        {
          code: 'conflict',
          message:
            'There is already a page with the id board, "Board", and it belongs to another conversation (Claude Code’s, on "the laptop", last changed 3 min ago). Nothing was published.',
          hint: 'If you are making something new, publish it under another id. If the person asked for that very page, `it open board` brings it up as it is and makes it this conversation’s, and this command with --take replaces it with yours. Taken either way, what is done on it comes here, and the other conversation hears no more of it.',
        },
      ])
      expect(b.asked.some((x) => x.path === 'publish:finish')).toBe(false)
      expect(b.uploads).toEqual([])
      // Told to take it, the conversation has it: the person asked for that very page, and what they do on it comes here
      const taken = await run(m, ['create', 'Board', '--id', 'board', '--html', '<p>hi</p>', '--take'], mine)
      expect(begun()).toMatchObject({ take: true, session: { harness: 'codex', id: 'codex-today' } })
      expect(begun().own).toBeUndefined()
      expect([taken.code, printed(taken)]).toEqual([
        0,
        {
          id: 'board',
          version: 2,
          url: `${b.url}/p/board`,
          note: 'This page was another conversation’s, and is this one’s now: what is done on it comes here.',
          hint: UNSHOWN('board'),
          // With no connector here to ask, whether what is done on it arrives by itself is not known
          arrives: expect.objectContaining({ byItself: 'unknown' }),
        },
      ])
      // The page is this same conversation's, under the id it had before its app gave it a new one, which the connector here
      // keeps: it is its own page, and is made again with nothing asked of the agent
      has = { harness: 'codex', id: 'codex-yesterday' }
      writeFileSync(
        path.join(m.it, 'aliases.json'),
        JSON.stringify({ 'codex:codex-before': 'codex:codex-yesterday', 'codex:codex-yesterday': 'codex:codex-today' }),
      )
      const again = await run(m, ['create', 'Board', '--id', 'board', '--html', '<p>hi</p>'], mine)
      expect([again.code, printed(again).id, begun().take]).toEqual([0, 'board', true])
      // An id that led somewhere else is another conversation's all the same
      writeFileSync(path.join(m.it, 'aliases.json'), JSON.stringify({ 'codex:codex-yesterday': 'codex:someone-else' }))
      expect(error(await run(m, ['create', 'Board', '--id', 'board', '--html', '<p>hi</p>'], mine)).message).toContain(
        '(Codex’s, on "the laptop", last changed 3 min ago)',
      )
      rmSync(path.join(m.it, 'aliases.json'))
      has = { harness: 'claude-code', id: 'yesterday' }
      // A new version of it from a conversation that did not make it leaves it where it is, and says how to have it
      const updated = await run(m, ['update', 'board', '--html', '<p>hi</p>'], mine)
      expect(begun().take).toBeUndefined()
      expect(printed(updated).note).toBe(
        'What is done on this page goes to another conversation, the one that has it now, and not to this one. If the person is to be answered here, publish it again with --take.',
      )
      expect(printed(await run(m, ['update', 'board', '--html', '<p>hi</p>', '--take'], mine)).note).toMatch(/is this one’s now/)
      // Asked for in the shape of `it create`, with the id in --id and a title in front of it, it is taken as that
      expect((await run(m, ['update', 'Board again', '--id', 'board', '--html', '<p>hi</p>'], mine)).code).toBe(0)
      expect(begun()).toMatchObject({ slug: 'board', title: 'Board again' })
      expect(b.asked.findLast((x) => x.path === 'artifacts:get')!.args).toEqual({ slug: 'board' })
      // Made by a script, in no conversation, there is nobody to give it to or to keep it for: nothing is asked for
      expect((await run(m, ['create', 'Board', '--id', 'board', '--html', '<p>hi</p>'], b.env)).code).toBe(0)
      expect([begun().take, begun().own]).toEqual([undefined, undefined])
      // A conversation that only brings the page up for its person takes it as well: it is the one they are talking to
      b.asked.length = 0
      const opened = await run(m, ['open', 'board'], mine)
      expect(b.asked.find((x) => x.path === 'displays:show')!.args).toEqual({
        slug: 'board',
        session: { harness: 'codex', id: 'codex-today' },
        agent: 'codex',
      })
      expect(printed(opened).note).toBe('This page was another conversation’s, and is this one’s now: what is done on it comes here.')
      // Brought up from no conversation, it stays where it is and nothing is asked
      b.asked.length = 0
      expect(printed(await run(m, ['open', 'board'], b.env)).note).toBeUndefined()
      expect(b.asked.some((x) => x.path === 'artifacts:take')).toBe(false)
    } finally {
      await b.close()
    }
  })
})

describe.skipIf(process.platform === 'win32')('a command that two agent apps have marked', () => {
  const answers = (asked: Asked) =>
    asked.path === 'publish:begin'
      ? { artifactId: 'artifact-1', slug: 'plan', version: 1, upload: { url: 'http://127.0.0.1:9/upload/', grant: 'a-grant' } }
      : asked.path === 'publish:finish'
        ? { slug: 'plan', version: 1, url: 'https://site.example/p/plan' }
        : null
  // A pair for an app that is nowhere above the command, beside Codex's own variable: whatever machine runs this, the conversation is a choice
  const both = { IT_HARNESS: 'an-app-of-their-own', IT_SESSION: 'theirs-1', CODEX_THREAD_ID: 'codex-1' }

  test('`it create` says beside the page’s id which conversation the page was given to, and which other app had marked the command', async () => {
    const m = machine()
    let later = false
    const b = await backend(m, (asked) => {
      if (asked.path === 'artifacts:get') return { title: 'Plan' }
      if (asked.path === 'publish:finish' && later) return { slug: 'plan', version: 2, url: 'https://site.example/p/plan' }
      const said = answers(asked)
      return asked.path === 'publish:begin' ? { ...(said as object), upload: { url: `${b.url}/upload/`, grant: 'a-grant' } } : said
    })
    try {
      const ran = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>'], { ...b.env, ...both })
      expect([ran.code, printed(ran)]).toEqual([
        0,
        {
          id: 'plan',
          version: 1,
          // The page's address is at the address this machine was told to ask
          url: `${b.url}/p/plan`,
          note: 'This page was given to the an-app-of-their-own conversation theirs-1. This command also carried the marks of Codex, and which of them ran it could not be told. If that is not the conversation you are in, publish it again with --take, and with IT_HARNESS and IT_SESSION set to your own app and conversation.',
          tell: TELL,
          hint: UNSHOWN('plan'),
          arrives: expect.objectContaining({ byItself: 'unknown' }),
        },
      ])
      // And that is the conversation the backend was told
      expect(b.asked.find((x) => x.path === 'publish:begin')!.args.session).toEqual({ harness: 'an-app-of-their-own', id: 'theirs-1' })
      // A later version leaves the page with the conversation that has it, unless it is taken: then the note says only where it was published from
      later = true
      const updated = await run(m, ['update', 'plan', '--html', '<p>hi</p>'], { ...b.env, ...both })
      expect(printed(updated).note).toMatch(/^This page was published from the an-app-of-their-own conversation theirs-1\. /)
      const taken = await run(m, ['update', 'plan', '--html', '<p>hi</p>', '--take'], { ...b.env, ...both })
      expect(printed(taken).note).toMatch(/^This page was given to the an-app-of-their-own conversation theirs-1\. /)
      later = false
      // One app's marks alone leave nothing to say
      b.asked.length = 0
      const alone = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>'], { ...b.env, CODEX_THREAD_ID: 'codex-1' })
      expect([alone.code, printed(alone)]).toEqual([
        0,
        { id: 'plan', version: 1, url: `${b.url}/p/plan`, tell: TELL, hint: UNSHOWN('plan'), arrives: expect.objectContaining({ byItself: 'unknown' }) },
      ])
      expect(b.asked.find((x) => x.path === 'publish:begin')!.args.session).toEqual({ harness: 'codex', id: 'codex-1' })
    } finally {
      await b.close()
    }
  })

  test('`it wait` with no page named says the same apart from what it prints, and says nothing of it when a page is named', async () => {
    const m = machine()
    const b = await backend(m, (asked) => (asked.path === 'artifacts:get' ? { title: 'Plan' } : null))
    try {
      const ran = await run(m, ['wait', '--timeout', '1'], { ...b.env, ...both })
      expect(
        ran.err
          .split('\n')
          .filter((line) => line.startsWith('{"note"'))
          .map((line) => JSON.parse(line).note),
      ).toEqual([
        'This waits for actions on the pages of the an-app-of-their-own conversation theirs-1. This command also carried the marks of Codex, and which of them ran it could not be told. If that is not the conversation you are in, name the page with --id.',
      ])
      expect(ran.out).not.toContain('note')
      const named = await run(m, ['wait', '--id', 'plan', '--timeout', '1'], { ...b.env, ...both })
      expect(named.err).not.toContain('"note"')
    } finally {
      await b.close()
    }
  }, 40_000)
})

test('a wait that follows keeps only the latest receipt ids, and acknowledges an older click again without printing it twice', async () => {
  const m = machine()
  const b = await backend(m, ({ path: fn }) => (fn === 'artifacts:get' ? { title: 'Plan' } : fn === 'delivery:waiting' ? [] : null))
  const clicks = Array.from({ length: 501 }, (_, n) => ({
    id: `click-${n}`,
    artifact: 'plan',
    title: 'Plan',
    name: 'picked',
    payload: '{}',
    at: Date.now(),
    session: null,
  }))
  const receipts: string[][] = []
  const connector = http.createServer((req, res) => {
    let text = ''
    req
      .on('data', (chunk) => (text += chunk))
      .on('end', () => {
        const body: { got?: string[]; done?: boolean } = JSON.parse(text)
        receipts.push(body.got ?? [])
        // The first answer crosses the receipt limit. The next offers the oldest click
        // again, as a connector would if its earlier receipt had not reached it.
        const offered = body.done ? [] : receipts.length === 1 ? clicks : receipts.length === 2 ? [clicks[0]] : []
        const answer = JSON.stringify({ clicks: offered })
        const nonce = req.headers['x-it-nonce']
        const seal = createHmac('sha256', 'a'.repeat(48)).update(`${nonce}\n200\n${answer}`).digest('hex')
        res.writeHead(200, { 'content-type': 'application/json', 'x-it-mac': seal }).end(answer)
      })
  })
  await new Promise<void>((resolve) => connector.listen(0, '127.0.0.1', resolve))
  try {
    const address = connector.address()
    if (!address || typeof address === 'string') throw new Error('The stand-in connector did not open its port.')
    writeFileSync(path.join(m.it, 'connector.json'), JSON.stringify({ port: address.port, token: 'a'.repeat(48), pid: process.pid, version: '0.0.0' }))
    const ran = await run(m, ['wait', '--id', 'plan', '--follow', '--timeout', '5'], b.env)
    expect(ran.code, ran.err).toBe(0)
    expect(
      ran.out
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line).id)
        .filter(Boolean),
    ).toEqual(clicks.map((click) => click.id))
    expect(receipts[1]).toEqual(clicks.slice(1).map((click) => click.id))
    // Reporting the first batch can take longer than a heartbeat on a busy machine. The
    // final asking is sent only after every handed-back click has been dealt with.
    expect(receipts.at(-1)).toEqual([...clicks.slice(2).map((click) => click.id), 'click-0'])
    expect(receipts.every((ids) => ids.length <= 500)).toBe(true)
  } finally {
    connector.closeAllConnections()
    await new Promise<void>((resolve) => connector.close(() => resolve()))
    await b.close()
  }
})

describe.skipIf(process.platform === 'win32')('the note of which folder each conversation works in', () => {
  test('is written for a publication only once It has accepted it, so that one It refuses, as after everything was erased, leaves none', async () => {
    const m = machine()
    const record = path.join(m.it, 'conversations.json')
    let refuse: 'begin' | 'finish' | null = 'begin'
    let lose = 0
    const b = await backend(m, ({ path: fn, args }) => {
      if (fn === 'publish:begin' || fn === 'publish:resume') {
        if (refuse === 'begin') return new Refusal({ code: 'unauthenticated', message: 'This browser is not paired with It, or this machine is not enrolled.' })
        return { artifactId: 'artifact-1', slug: args.slug ?? 'plan', version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      }
      if (fn === 'publish:finish') {
        if (refuse === 'finish') return new Refusal({ code: 'invalid', message: 'One file did not arrive intact. Publish again.' })
        if (lose-- > 0) return Symbol.for('drop-answer')
        return { slug: 'plan', version: 1, url: `${b.url}/p/plan` }
      }
      return null
    })
    const publish = (session: string) =>
      run(m, ['create', 'Plan', '--id', 'plan', '--html', `<p>${session}</p>`], { ...b.env, IT_HARNESS: 'pi', IT_SESSION: session })
    try {
      // Refused as it begins, and refused once its files are up
      expect((await publish('refused-at-once')).code).toBe(1)
      refuse = 'finish'
      expect((await publish('refused-at-the-end')).code).toBe(2)
      expect(existsSync(record)).toBe(false)
      // Accepted, it is noted
      refuse = null
      expect((await publish('accepted')).code).toBe(0)
      expect(Object.keys(JSON.parse(readFileSync(record, 'utf8')))).toEqual(['pi:accepted'])
      expect(JSON.parse(readFileSync(record, 'utf8'))['pi:accepted'].cwd).toBe(realpathSync(m.home))
      // One whose answer was lost is not known to be accepted until the same command recovers it
      lose = 3
      expect((await publish('recovered')).code).toBe(1)
      expect(Object.keys(JSON.parse(readFileSync(record, 'utf8')))).toEqual(['pi:accepted'])
      expect((await publish('recovered')).code).toBe(0)
      expect(b.asked.some((x) => x.path === 'publish:resume')).toBe(true)
      expect(Object.keys(JSON.parse(readFileSync(record, 'utf8'))).sort()).toEqual(['pi:accepted', 'pi:recovered'])
    } finally {
      await b.close()
    }
  })

  test('is written for a page brought up only once It has shown it', async () => {
    const m = machine()
    const record = path.join(m.it, 'conversations.json')
    let shown = false
    const b = await backend(m, (asked) =>
      asked.path === 'displays:show' ? (shown ? { displays: ['Desk'] } : new Refusal({ code: 'not_found', message: 'No such page.' })) : null,
    )
    try {
      expect((await run(m, ['open', 'board'], { ...b.env, IT_HARNESS: 'pi', IT_SESSION: 'refused' })).code).not.toBe(0)
      expect(existsSync(record)).toBe(false)
      shown = true
      expect((await run(m, ['open', 'board'], { ...b.env, IT_HARNESS: 'pi', IT_SESSION: 'shown' })).code).toBe(0)
      expect(Object.keys(JSON.parse(readFileSync(record, 'utf8')))).toEqual(['pi:shown'])
    } finally {
      await b.close()
    }
  })

  test('a writer suspended for more than ten seconds keeps its lock and another command leaves its record alone', async () => {
    const m = machine()
    const b = await backend(m, (asked) => (asked.path === 'artifacts:take' ? { took: false } : asked.path === 'displays:show' ? { displays: ['Desk'] } : null))
    const marker = path.join(m.home, 'suspended')
    const preload = path.join(m.home, 'suspend.mjs')
    const record = path.join(m.it, 'conversations.json')
    writeFileSync(
      preload,
      `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (to === ${JSON.stringify(record)}) {
    fs.writeFileSync(${JSON.stringify(marker)}, 'ready');
    process.kill(process.pid, 'SIGSTOP');
  }
  return rename(from, to);
};
syncBuiltinESMExports();
`,
    )
    const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, program, 'open', 'board'], {
      cwd: m.home,
      env: { PATH: m.bin, HOME: m.home, IT_HOME: m.it, IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage', ...b.env, IT_HARNESS: 'pi', IT_SESSION: 'suspended' },
    })
    child.stdin.end()
    child.stdout.resume()
    child.stderr.resume()
    const first = new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    try {
      for (let attempt = 0; attempt < 200 && !existsSync(marker); attempt++) await new Promise((resolve) => setTimeout(resolve, 25))
      expect(existsSync(marker)).toBe(true)
      const held = readFileSync(`${record}.lock`, 'utf8')
      await new Promise((resolve) => setTimeout(resolve, 10_100))
      expect((await run(m, ['open', 'board'], { ...b.env, IT_HARNESS: 'pi', IT_SESSION: 'contender' })).code).toBe(0)
      expect(existsSync(record)).toBe(false)
      expect(readFileSync(`${record}.lock`, 'utf8')).toBe(held)
    } finally {
      child.kill('SIGCONT')
      if (!existsSync(marker)) child.kill('SIGTERM')
      const finished = await first
      await b.close()
      expect(finished).toBe(0)
    }
    expect(Object.keys(JSON.parse(readFileSync(record, 'utf8')))).toEqual(['pi:suspended'])
    expect(existsSync(`${record}.lock`)).toBe(false)
  }, 30_000)

  test('keeps every conversation that commands running at the same moment note, and none of them writes over another’s', async () => {
    const m = machine()
    const b = await backend(m, (asked) => (asked.path === 'artifacts:take' ? { took: false } : asked.path === 'displays:show' ? { displays: ['Desk'] } : null))
    try {
      // Each conversation opens a page, which notes its folder, and all of them do so together, three times over,
      // under each runtime the program runs under that is on this machine
      const runtimes = RUNTIMES.map(([, runtime]) => runtime).filter((runtime): runtime is string => runtime !== undefined)
      const dead = Number(execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']))
      const all: string[] = []
      for (let round = 0; round < 3; round++) {
        // The same contention also recovers a dead holder and a dead recovery claimant.
        if (round > 0) {
          const lock = path.join(m.it, 'conversations.json.lock')
          writeFileSync(lock, JSON.stringify({ pid: dead, holder: 'a'.repeat(16) }))
          if (round === 2) writeFileSync(`${lock}.after.${'a'.repeat(16)}`, JSON.stringify({ pid: dead, holder: 'b'.repeat(16) }))
        }
        const ids = Array.from({ length: 10 }, (_, n) => `conversation-${round}-${n}`)
        all.push(...ids)
        const ran = await Promise.all(
          ids.map((id, n) => run(m, ['open', 'board'], { ...b.env, IT_HARNESS: 'pi', IT_SESSION: id }, runtimes[n % runtimes.length])),
        )
        expect(ran.map((one) => one.code)).toEqual(ids.map(() => 0))
      }
      const noted = JSON.parse(readFileSync(path.join(m.it, 'conversations.json'), 'utf8')) as Record<string, { cwd: string }>
      expect(Object.keys(noted).sort()).toEqual(all.map((id) => `pi:${id}`).sort())
      // Nothing is left of the having it to itself, nor of a file half written
      expect(readdirSync(m.it).filter((name) => name.startsWith('conversations.json.'))).toEqual([])
    } finally {
      await b.close()
    }
  }, 90_000)
})

describe('what is waiting, listed', () => {
  const now = { harness: 'pi', id: 'after-it-was-cleared' }
  const earlier = { harness: 'pi', id: 'before-it-was-cleared' }
  const another = { harness: 'codex', id: 'thread-2' }
  const click = (artifact: string, at: number, session: { harness: string; id: string } | null) => ({
    id: `on-${artifact}`,
    artifact,
    title: `Title of ${artifact}`,
    name: 'approve',
    payload: '{}',
    at,
    attended: true,
    session,
  })
  const waiting = [click('creatine', 4, another), click('workout', 3, now), click('plan', 2, earlier), click('shopping', 1, null)]
  /** The backend as it answers: for a conversation, what waits on its pages and on pages no conversation has, and for none, everything, newest first. */
  const answer = ({ path: fn, args }: Asked) => {
    if (fn !== 'delivery:allWaiting') return null
    const s = args.for as { harness: string; id: string } | undefined
    return s ? waiting.filter((c) => !c.session || (c.session.harness === s.harness && c.session.id === s.id)) : waiting
  }
  const listed = (b: { asked: Asked[] }) => b.asked.filter((x) => x.path === 'delivery:allWaiting').map((x) => JSON.stringify(x.args))
  const agent = (s: { harness: string; id: string }) => ({ IT_HARNESS: s.harness, IT_SESSION: s.id })

  test('an agent is listed the actions on its own conversation’s pages, under every id it has had, and on pages no conversation has, and never another’s', async () => {
    const m = machine()
    // The connector's record of a conversation that was cleared and carries on under a new id
    writeFileSync(path.join(m.it, 'aliases.json'), JSON.stringify({ [`pi:${earlier.id}`]: `pi:${now.id}` }))
    const b = await backend(m, answer)
    try {
      const ran = await run(m, ['actions'], { ...b.env, ...agent(now) })
      expect(printed(ran).map((c: { page: string }) => c.page)).toEqual(['workout', 'plan', 'shopping'])
      // Each id is asked for by itself, and every click that waits is asked for by nobody
      expect(listed(b).sort()).toEqual([JSON.stringify({ for: now }), JSON.stringify({ for: earlier })].sort())
      const other = await run(m, ['actions'], { ...b.env, ...agent(another) })
      expect(printed(other).map((c: { page: string }) => c.page)).toEqual(['creatine', 'shopping'])
    } finally {
      await b.close()
    }
  })

  test('a command that no conversation ran is listed everything, and so is one given --all, which says which are another conversation’s by their page alone', async () => {
    const m = machine()
    writeFileSync(path.join(m.it, 'aliases.json'), JSON.stringify({ [`pi:${earlier.id}`]: `pi:${now.id}` }))
    const b = await backend(m, answer)
    try {
      const ran = await run(m, ['actions'], b.env)
      expect(printed(ran).map((c: { page: string }) => c.page)).toEqual(['creatine', 'workout', 'plan', 'shopping'])
      expect(listed(b)).toEqual([JSON.stringify({})])
      expect(printed(ran).some((c: Record<string, unknown>) => 'forAnotherConversation' in c)).toBe(false)
      const all = await run(m, ['actions', '--all'], { ...b.env, ...agent(now) })
      expect(printed(all).map((c: { page: string; forAnotherConversation?: true }) => [c.page, c.forAnotherConversation ?? false])).toEqual([
        ['creatine', true],
        ['workout', false],
        ['plan', false],
        ['shopping', false],
      ])
      // And no conversation is named by its own id in what is printed
      for (const s of [now, earlier, another]) expect(all.out).not.toContain(s.id)
    } finally {
      await b.close()
    }
  })

  /** A backend of an earlier version, whose list takes no conversation: it fails a call that names one, as the backend program fails a call whose arguments are not of the function's shape. */
  const older = (asked: Asked) => (asked.path === 'delivery:allWaiting' && 'for' in asked.args ? SERVER_ERROR : answer(asked))

  test('against an It of an earlier version, whose list takes no conversation, an agent is listed what of the newest there is its own or no conversation’s, and told that may not be all', async () => {
    const m = machine()
    writeFileSync(path.join(m.it, 'aliases.json'), JSON.stringify({ [`pi:${earlier.id}`]: `pi:${now.id}` }))
    const b = await backend(m, older)
    try {
      const ran = await run(m, ['actions'], { ...b.env, ...agent(now) })
      expect([ran.code, printed(ran).map((c: { page: string }) => c.page)]).toEqual([0, ['workout', 'plan', 'shopping']])
      // That It was asked what it takes once it had failed the call, and then asked for everything, which it does take
      expect(b.config.asked).toBe(1)
      expect(listed(b).at(-1)).toBe(JSON.stringify({}))
      // The note says plainly why the list may be short, and what makes it whole
      const notes = ran.err
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line).note as string)
      expect(notes).toEqual([expect.stringContaining('lists only the newest 50 actions across every conversation')])
      expect(notes[0]).toContain('may not be all of them until that It is updated')
      for (const s of [now, earlier, another]) expect(ran.out + ran.err).not.toContain(s.id)
      // --all lists everything the newest there are, as anywhere, and marks the other conversation's by its page
      const all = await run(m, ['actions', '--all'], { ...b.env, ...agent(now) })
      expect(printed(all).map((c: { page: string; forAnotherConversation?: true }) => [c.page, c.forAnotherConversation ?? false])).toEqual([
        ['creatine', true],
        ['workout', false],
        ['plan', false],
        ['shopping', false],
      ])
    } finally {
      await b.close()
    }
  })

  test('against an It that says it takes a conversation for its list, a failed call is said as it is, and nothing is listed in its place', async () => {
    const m = machine()
    const b = await backend(m, (asked) => (asked.path === 'delivery:allWaiting' ? SERVER_ERROR : null))
    b.config.answer = () => ({ protocol: 1, issuer: 'http://127.0.0.1:23001', takes: [TAKES.conversationsWaiting] })
    try {
      const ran = await run(m, ['actions'], { ...b.env, ...agent(now) })
      expect([ran.code, ran.out, error(ran).message]).toEqual([1, '', expect.stringContaining('Server Error')])
      expect(b.config.asked).toBe(1)
      expect(listed(b)).toEqual([JSON.stringify({ for: now })])
    } finally {
      await b.close()
    }
  })

  test('--id and --all together are refused, before It is asked anything', async () => {
    const m = machine()
    const b = await backend(m, answer)
    try {
      const ran = await run(m, ['actions', '--id', 'plan', '--all'], b.env)
      expect([ran.code, error(ran).code]).toEqual([2, 'invalid'])
      expect(b.asked.filter((x) => x.path.startsWith('delivery:'))).toEqual([])
    } finally {
      await b.close()
    }
  })
})

describe.skipIf(process.platform === 'win32')('a wait', () => {
  test('whose time runs out asks It what is waiting under every id the conversation has had, and prints an action on a page made under an earlier one', async () => {
    const m = machine()
    const earlier = { harness: 'pi', id: 'before-it-was-cleared' }
    const now = { harness: 'pi', id: 'after-it-was-cleared' }
    const action = {
      id: 'k57',
      artifact: 'plan',
      title: 'Plan',
      name: 'approve',
      payload: '{"plan":"B"}',
      at: 1,
      attended: true,
      session: earlier,
    }
    // The live connection is closed as soon as it is asked for, so nothing comes over it: what is waiting is learnt by asking
    const b = await backend(m, ({ path: fn, args }) => {
      if (fn === 'delivery:waitingFor') return (args.session as { id: string }).id === earlier.id ? [action] : []
      if (fn === 'delivery:claim') return args.ids
      if (fn === 'delivery:handedOff') return { already: false }
      return null
    })
    // The connector, which knows the id this conversation had before it was cleared
    const socket = path.join(m.it, 'connector.sock')
    const connector = http.createServer((req, res) => {
      req.resume().on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ sessions: [now, earlier], clicks: [] })))
    })
    await new Promise<void>((resolve) => connector.listen(socket, resolve))
    writeFileSync(path.join(m.it, 'connector.json'), JSON.stringify({ socket, token: 'a'.repeat(48), pid: process.pid, version: '0.0.0' }))
    try {
      const ran = await run(m, ['wait', '--timeout', '1'], { ...b.env, IT_HARNESS: now.harness, IT_SESSION: now.id })
      expect([
        ran.code,
        ran.out
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line)),
      ]).toEqual([0, [{ id: 'k57', page: 'plan', title: 'Plan', action: 'approve', data: { plan: 'B' }, at: 1 }]])
      // Claimed for the conversation it was offered for, which is the one the page was made under
      expect(b.asked.filter((x) => x.path === 'delivery:claim').map((x) => x.args)).toEqual([{ ids: ['k57'], for: earlier }])
    } finally {
      await new Promise((resolve) => connector.close(resolve))
      await b.close()
    }
  })

  test('on a page that is deleted meanwhile ends with an error as every command says one, with its code', async () => {
    const m = machine()
    const b = await backend(m, (asked) => (asked.path === 'artifacts:get' ? { title: 'Plan' } : asked.path === 'delivery:waiting' ? [] : null))
    // The live connection, answered as It answers one: the page was there when the wait began, and by the time it is watched it is gone
    const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
    const zero = Buffer.alloc(8).toString('base64')
    const sockets: net.Socket[] = []
    const live = http.createServer((_req, res) => res.writeHead(404).end())
    live.on('upgrade', (req, socket: net.Socket) => {
      sockets.push(socket.on('error', () => {}))
      const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}${GUID}`).digest('base64')
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
      const send = (message: unknown) => {
        const text = Buffer.from(JSON.stringify(message))
        const head = text.length < 126 ? Buffer.from([0x81, text.length]) : Buffer.from([0x81, 126, text.length >> 8, text.length & 255])
        socket.write(Buffer.concat([head, text]))
      }
      let got = Buffer.alloc(0)
      let identity = 0
      socket.on('data', (piece: Buffer) => {
        got = Buffer.concat([got, piece])
        // One frame at a time, as a browser sends them: masked, with its length in one byte or in the two after it
        for (;;) {
          if (got.length < 2) return
          const short = got[1]! & 127
          const at = short === 126 ? 4 : 2
          if (got.length < at) return
          const length = short === 126 ? got.readUInt16BE(2) : short
          if (got.length < at + 4 + length) return
          const mask = got.subarray(at, at + 4)
          const text = Buffer.from(got.subarray(at + 4, at + 4 + length).map((byte, i) => byte ^ mask[i % 4]!)).toString('utf8')
          const opcode = got[0]! & 15
          got = got.subarray(at + 4 + length)
          // Asked to close, it closes, as the other end waits for it to
          if (opcode === 8) return void socket.end(Buffer.from([0x88, 0]))
          if (opcode !== 1) continue
          const said = JSON.parse(text) as { type: string; newVersion?: number }
          if (said.type === 'Authenticate') identity++
          if (said.type === 'ModifyQuerySet')
            // Answered a moment later, once the machine has said who it is as well, whichever of the two it said first
            setTimeout(
              () =>
                send({
                  type: 'Transition',
                  startVersion: { querySet: 0, identity: 0, ts: zero },
                  endVersion: { querySet: said.newVersion, identity, ts: zero },
                  modifications: [
                    {
                      type: 'QueryFailed',
                      queryId: 0,
                      errorMessage: 'Uncaught ConvexError',
                      logLines: [],
                      errorData: { code: 'not_found', message: 'No such page.' },
                      journal: null,
                    },
                  ],
                }),
              300,
            )
        }
      })
    })
    await new Promise<void>((resolve) => live.listen(0, '127.0.0.1', resolve))
    const api = `http://127.0.0.1:${(live.address() as { port: number }).port}`
    // What is asked once goes to the stand-in backend, through the stand-in for the live connection, which is where the program is pointed
    live.removeAllListeners('request')
    live.on('request', (req, res) => {
      const chunks: Buffer[] = []
      req
        .on('data', (c: Buffer) => chunks.push(c))
        .on('end', async () => {
          // What is asked with nothing sent, as It's door is asked what it takes, is passed on with nothing
          const sent = req.method === 'GET' || req.method === 'HEAD' ? {} : { body: Buffer.concat(chunks) }
          const answer = await fetch(`${b.url}${req.url}`, { method: req.method, headers: { 'content-type': 'application/json' }, ...sent })
          res.writeHead(answer.status, { 'content-type': 'application/json' }).end(await answer.text())
        })
    })
    writeFileSync(
      path.join(m.it, 'token.json'),
      JSON.stringify({ token: 'a-token', exp: Math.floor(Date.now() / 1000) + 3600, machine: 'machine-1', site: api }),
    )
    try {
      const ran = await run(m, ['wait', '--id', 'plan', '--follow', '--timeout', '20'], { IT_URL: api, IT_SITE_URL: api })
      expect([ran.code, ran.out, error(ran)]).toEqual([1, '', { code: 'not_found', message: 'No such page.' }])
      if (python) {
        const human = await atTerminal(m, ['wait', '--id', 'plan', '--follow', '--timeout', '20'], { IT_URL: api, IT_SITE_URL: api })
        expect([human.code, human.shown]).toEqual([1, 'No such page.\n'])
        const json = await atTerminal(m, ['wait', '--id', 'plan', '--follow', '--timeout', '20', '--json'], { IT_URL: api, IT_SITE_URL: api })
        expect([json.code, JSON.parse(json.shown)]).toEqual([1, { error: error(ran) }])
      }
    } finally {
      for (const socket of sockets) socket.destroy()
      live.closeAllConnections()
      await new Promise((resolve) => live.close(resolve))
      await b.close()
    }
  })

  test('a chunked wait counts elapsed time through clock corrections in either direction', async () => {
    const m = machine()
    const b = await backend(m, (asked) => (asked.path === 'artifacts:get' ? { title: 'Plan' } : asked.path === 'delivery:waiting' ? [] : null))
    const clock = path.join(m.home, 'wait-clock.mjs')
    const delays = path.join(m.home, 'delays.json')
    try {
      for (const correction of [-60_000, 60_000]) {
        writeFileSync(
          clock,
          `import { writeFileSync } from 'node:fs'; let elapsed = 0, wall = 0; const delays = []; const now = Date.now; Date.now = () => now() + wall; Object.defineProperty(performance, 'now', { value: () => elapsed }); const later = setTimeout; globalThis.setTimeout = (run, ms, ...args) => { if (run.name !== 'later') return later(run, ms, ...args); delays.push(ms); writeFileSync(${JSON.stringify(delays)}, JSON.stringify(delays)); if (delays.length > 3) throw Error('The wait followed the corrected clock.'); return later(() => { elapsed += ms; wall += ${correction}; run(...args) }, 1); };`,
        )
        const ran = await run(m, ['wait', '--id', 'plan', '--follow', '--timeout', '86401'], b.env, process.execPath, ['--import', pathToFileURL(clock).href])
        expect([ran.code, printed(ran).timedOut]).toEqual([0, true])
        expect(JSON.parse(readFileSync(delays, 'utf8'))).toEqual([86_400_000, 1000])
      }
    } finally {
      await b.close()
    }
  })

  test('given more seconds than a timer can count goes on waiting for as long as it was told, and does not say at once that nothing happened', async () => {
    const m = machine()
    const b = await backend(m, (asked) => (asked.path === 'artifacts:get' ? { title: 'Plan' } : asked.path === 'delivery:waiting' ? [] : null))
    try {
      // Thirty days, which is more milliseconds than a timer of the runtime takes: given that many, it rings at once
      const child = spawn(process.execPath, [program, 'wait', '--id', 'plan', '--follow', '--timeout', '2592000'], {
        cwd: m.home,
        env: { PATH: m.bin, HOME: m.home, IT_HOME: m.it, IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage', ...b.env },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let out = ''
      let err = ''
      child.stdout.on('data', (piece) => (out += piece))
      child.stderr.on('data', (piece) => (err += piece))
      const ended = new Promise<number | null>((resolve) => child.once('close', resolve))
      const still = await Promise.race([ended.then(() => false), new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 2500))])
      child.kill('SIGTERM')
      await ended
      expect([still, out, err.includes('TimeoutOverflowWarning')]).toEqual([true, '', false])
    } finally {
      await b.close()
    }
  })
})

describe.skipIf(process.platform === 'win32')('a connector that cannot start, on a machine where it is all of It there is to run', () => {
  /** Starts `it serve` on a machine that joined an It elsewhere, and gives what it has written down once that holds a line. */
  async function served(m: { home: string; it: string; bin: string }, log: string, env: Record<string, string>) {
    const child = spawn(process.execPath, [program, 'serve', '--log', log], {
      cwd: m.home,
      env: { PATH: m.bin, HOME: m.home, IT_HOME: m.it, IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage', IT_URL: 'http://127.0.0.1:9', ...env },
      stdio: 'ignore',
    })
    try {
      for (const until = Date.now() + 20_000; Date.now() < until; await new Promise((r) => setTimeout(r, 50)))
        if (existsSync(log) && /could not start/.test(readFileSync(log, 'utf8'))) break
      return { written: existsSync(log) ? readFileSync(log, 'utf8') : '', running: child.exitCode === null }
    } finally {
      child.kill('SIGKILL')
    }
  }

  test('writes a fixed word for why to its log, and never the name of the person’s folder, and the service goes on to try again', async () => {
    const m = machine()
    // A folder too deep for a socket's path, with a name in it that must go nowhere
    const deep = path.join(m.home, `PRIVATE-NAME-${'x'.repeat(100)}`)
    mkdirSync(deep)
    writeFileSync(path.join(deep, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'test', key: {} }))
    const { written, running } = await served(m, path.join(m.home, 'it.log'), { IT_HOME: deep })
    expect(written).toMatch(/ connector: could not start: home_too_long\n/)
    expect(written).not.toContain('PRIVATE-NAME')
    expect(running).toBe(true)
  })

  test('says in the same way that another connector already answers for the folder', async () => {
    const m = machine()
    // Something that answers as a connector does, with this very program's process behind its lock
    const token = 'cd'.repeat(24)
    const server = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'))
    const socket = path.join(m.it, 'connector.sock')
    await new Promise<void>((r) => server.listen(socket, r))
    try {
      writeFileSync(path.join(m.it, 'connector.json'), JSON.stringify({ socket, token, pid: process.pid, version: 'x', startedAt: 0 }))
      expect((await served(m, path.join(m.home, 'it.log'), {})).written).toMatch(/ connector: could not start: already_running\n$/)
    } finally {
      await new Promise((r) => server.close(r))
    }
  })
})

describe.skipIf(process.platform === 'win32')('what a command that fails says, and where', () => {
  const PRIVATE = 'PRIVATE-NAME-of-a-plan'

  test('it answers whoever ran it, with what they gave it, and none of that is written where the service writes: there, a service that cannot start is one fixed word', async () => {
    const m = machine()
    // An It folder whose own name is the person's, with settings that are not as It wrote them
    const it = path.join(m.home, PRIVATE)
    mkdirSync(it)
    writeFileSync(path.join(it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'test', key: {} }))
    writeFileSync(path.join(it, 'service.json'), JSON.stringify({ port: SITE_PORT }))
    const log = path.join(m.home, 'it.log')
    const written = () => (existsSync(log) ? readFileSync(log, 'utf8') : '')
    // A word the command has no use for is said back to whoever gave it, and nothing is written down
    const word = await run(m, ['serve', PRIVATE, '--log', log], { IT_HOME: it })
    expect([word.code, error(word).message, written()]).toEqual([2, `It does not know what to do with "${PRIVATE}".`, ''])
    // Started as the system starts it, the service that cannot start says one word for why, in its log and in what it prints, and the folder's name in neither
    const started = await run(m, ['serve', '--log', log], { IT_HOME: it })
    expect([started.code, error(started)]).toEqual([1, { code: 'settings', message: 'It could not start.', hint: 'Run `it serve` in a terminal to read why.' }])
    expect(written()).toMatch(/^\S+ could not start: settings\n$/)
    expect(started.err + started.out + written()).not.toContain(PRIVATE)
    // A person at a terminal is told which file it is, and that is still not written down
    if (python) {
      expect((await atTerminal(m, ['serve', '--log', log], { IT_HOME: it })).shown).toContain(path.join(it, 'service.json'))
      expect(written()).not.toContain(PRIVATE)
    }
    // Any other command that fails answers the same way, and has no part in what the service writes
    const before = written()
    const create = await run(m, ['create', PRIVATE, '--file', path.join(m.home, `${PRIVATE}.html`)], { IT_HOME: it })
    expect([create.code, error(create).message]).toEqual([2, `No such file: ${path.join(m.home, `${PRIVATE}.html`)}`])
    expect((await run(m, [PRIVATE], { IT_HOME: it })).err).toContain(`No such command: ${PRIVATE}`)
    expect(written()).toBe(before)
  })
})

describe.skipIf(process.platform === 'win32')('the background service, as `it service` speaks of it', () => {
  /** A command of the system's that says a service is registered and running, and does what it is asked without a word. */
  const manager = (m: { bin: string }) => {
    for (const name of ['systemctl', 'loginctl', 'launchctl']) {
      writeFileSync(path.join(m.bin, name), `#!/bin/sh\ncase " $* " in ${SAYS_IT_RUNS} esac\nexit 0\n`)
      chmodSync(path.join(m.bin, name), 0o755)
    }
  }
  const registered = (m: { home: string }) =>
    process.platform === 'linux' ? path.join(m.home, '.config/systemd/user/it.service') : path.join(m.home, 'Library/LaunchAgents/dev.it.plist')

  test('`it service status` says whether it is registered and whether It is running, and `it service logs` prints the end of what it wrote down', async () => {
    const m = machine(true, true)
    const status = await run(m, ['service', 'status'])
    expect([status.code, printed(status)]).toEqual([
      0,
      { registered: false, state: expect.any(String), where: registered(m), running: false, connector: { running: false } },
    ])
    // With no word after it, it is the same question
    expect(printed(await run(m, ['service']))).toMatchObject({ registered: false, running: false })
    expect((await run(m, ['service', 'logs'])).out).toBe('')
    mkdirSync(path.join(m.it, 'logs'))
    writeFileSync(path.join(m.it, 'logs', 'it.log'), Array.from({ length: 300 }, (_, n) => `line ${n + 1}`).join('\n'))
    const logs = await run(m, ['service', 'logs'])
    expect([logs.code, logs.out.split('\n').length, logs.out.split('\n')[0], logs.out.split('\n').at(-1)]).toEqual([0, 200, 'line 101', 'line 300'])
  })

  test('`it service install` registers it for this folder under It’s own name, and `it service uninstall` takes it away', async () => {
    const m = machine(true, true)
    manager(m)
    const installed = await run(m, ['service', 'install'])
    expect([installed.code, printed(installed)]).toEqual([0, { registered: true, state: RUNS, where: registered(m) }])
    const definition = readFileSync(registered(m), 'utf8')
    expect(definition).toContain(path.join(m.it, 'logs', 'it.log'))
    expect(definition).not.toMatch(/connector/i)
    const removed = await run(m, ['service', 'uninstall'])
    expect([removed.code, printed(removed), existsSync(registered(m))]).toEqual([0, { ok: true }, false])
    // On a machine where It was never set up there is nothing to register
    expect(error(await run(machine(false), ['service', 'install'])).code).toBe('not_set_up')
  })

  test('the one service a machine has is taken away only from the folder that registered it', async () => {
    const m = machine(true, true)
    manager(m)
    expect((await run(m, ['service', 'install'])).code).toBe(0)
    // Another It folder of the same person, which did not register it
    const other = path.join(m.home, 'another-it')
    mkdirSync(other)
    writeFileSync(path.join(other, 'machine.json'), JSON.stringify({ id: 'machine-2', name: 'other', key: {} }))
    const refused = await run(m, ['service', 'uninstall'], { IT_HOME: other })
    expect([refused.code, error(refused)]).toEqual([
      2,
      {
        code: 'invalid',
        message: 'The background service on this machine runs It from another folder, and is left as it is.',
        hint: 'Run this with IT_HOME set to that folder to take it away.',
      },
    ])
    expect(existsSync(registered(m))).toBe(true)
    // Whose the service is does not turn on what the system says of it: one that the system has running and does
    // not start by itself, or has neither, is still the other folder's, and nothing is asked of the system about it
    const calls = path.join(m.home, 'system-was-asked')
    // The stand-in for launchd no longer knows a service that was taken away, as launchd does not
    for (const [enabled, active] of [
      ['disabled', 'active'],
      ['disabled', 'inactive'],
      ['enabled', 'inactive'],
    ]) {
      for (const name of ['systemctl', 'loginctl', 'launchctl']) {
        writeFileSync(
          path.join(m.bin, name),
          `#!/bin/sh\necho "${name} $*" >> '${calls}'\ncase " $* " in *" is-active "*) echo ${active} ;; *" is-enabled "*) echo ${enabled}; [ ${enabled} = enabled ] || exit 1 ;; *" bootout "*) : > "$0.gone" ;; *" print "*) [ ! -f "$0.gone" ] || exit 113 ;; esac\nexit 0\n`,
        )
        chmodSync(path.join(m.bin, name), 0o755)
      }
      rmSync(calls, { force: true })
      const again = await run(m, ['service', 'uninstall'], { IT_HOME: other })
      expect([enabled, active, again.code, error(again).message]).toEqual([
        enabled,
        active,
        2,
        'The background service on this machine runs It from another folder, and is left as it is.',
      ])
      expect([enabled, active, existsSync(registered(m))]).toEqual([enabled, active, true])
      const asked = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []
      expect(asked.filter((line) => / (disable|stop|bootout|daemon-reload) /.test(`${line} `))).toEqual([])
    }
    // The folder it is for takes it away, in whatever state the system has it
    expect([(await run(m, ['service', 'uninstall'])).code, existsSync(registered(m))]).toEqual([0, false])
    // With none registered at all, taking it away is done already, from either folder
    expect([(await run(m, ['service', 'uninstall'])).code, existsSync(registered(m))]).toEqual([0, false])
    expect((await run(m, ['service', 'uninstall'], { IT_HOME: other })).code).toBe(0)
  })

  test('the command takes those four words and no other, and nothing is called after the connector any more', async () => {
    const m = machine(true, true)
    expect(error(await run(m, ['service', 'restart']))).toEqual({
      code: 'invalid',
      message: 'No such service command: restart',
      hint: 'it service install | uninstall | status | logs',
    })
    for (const args of [['connector'], ['connector', 'run'], ['connector', 'logs'], ['connector', 'status']])
      expect([args.join(' '), error(await run(m, args))]).toEqual([
        args.join(' '),
        { code: 'invalid', message: 'No such command: connector', hint: 'Run `it help`.' },
      ])
    const help = (await run(m, ['help'])).out
    expect(help).toMatch(/^ {2}it service install \| uninstall \| status \| logs$/m)
    expect(help).not.toMatch(/it connector/)
  })
})

describe.skipIf(process.platform === 'win32')(
  '`it setup` where the backend is at an address it was told, and the connector it is asked to leave running',
  () => {
    /**
     * A command of the system's, as far as the program can tell: it does nothing, and ends as
     * the test says. One that ends well says, when it is asked, that the service is enabled and
     * active, as a system that did what it was asked would.
     */
    const command = (m: { bin: string }, name: string, code: number) => {
      const says = code === 0 ? `case " $* " in ${SAYS_IT_RUNS} esac\n` : ''
      writeFileSync(path.join(m.bin, name), `#!/bin/sh\n${says}exit ${code}\n`)
      chmodSync(path.join(m.bin, name), 0o755)
    }
    const systemCommands = ['systemctl', 'loginctl', 'launchctl']

    test('tells the site what it found, and never that a connector is alive', async () => {
      const m = machine()
      const b = await backend(m)
      try {
        const ran = await run(m, ['setup', '--yes', '--no-service'], b.env)
        expect(ran.code).toBe(0)
        expect(b.asked.map((x) => x.path)).toEqual(['machines:choose', 'machines:inventory'])
        expect(b.asked[1]!.args).toEqual({ harnesses: [] })
      } finally {
        await b.close()
      }
    })

    test('says plainly that the service could not be registered, and fails, unless it was told not to register one', async () => {
      const m = machine()
      for (const name of systemCommands) command(m, name, 1)
      const b = await backend(m)
      try {
        const ran = await run(m, ['setup', '--yes'], b.env)
        expect(ran.code).toBe(1)
        expect(ran.err).toContain('It could not be registered as a background service')
        expect(ran.err).toContain('Until It runs on this machine, nothing done on a page reaches an agent here. Run `it serve` yourself to keep it going.')
        expect(printed(ran)).toMatchObject({ service: { registered: false }, problem: expect.stringContaining('could not be registered') })
        const without = await run(m, ['setup', '--yes', '--no-service'], b.env)
        expect([without.code, printed(without).problem]).toEqual([0, undefined])
        // On Linux nothing is written where systemd cannot be reached for this person, so no definition is left to say
        // that It starts by itself, to a program or to a person
        if (process.platform === 'linux') {
          expect(ran.err).toContain('this machine has no systemd for your account that can be reached from here')
          expect(existsSync(path.join(m.home, '.config/systemd/user/it.service'))).toBe(false)
          expect((await run(m, ['service', 'install'], b.env)).code).toBe(1)
          expect(printed(await run(m, ['service', 'status'], b.env))).toMatchObject({ registered: false })
          expect(printed(await run(m, ['status'], b.env)).background).toMatchObject({ registered: false })
          if (python)
            expect((await atTerminal(m, ['service', 'status'], b.env)).shown).toContain(
              'Nothing starts It by itself on this machine: no systemd for your account can be reached from here. `it serve` runs it, in a terminal or under a supervisor of your own.',
            )
        }
      } finally {
        await b.close()
      }
    })

    test.skipIf(process.platform !== 'linux')(
      'says inside WSL that Windows stops this Linux, and It with it, when its last window closes, and that one window has to stay open',
      async () => {
        const m = machine()
        command(m, 'systemctl', 0)
        command(m, 'loginctl', 0)
        const b = await backend(m)
        const answers = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'))
        try {
          const socket = path.join(m.it, 'connector.sock')
          await new Promise<void>((r) => answers.listen(socket, r))
          writeFileSync(path.join(m.it, 'connector.json'), JSON.stringify({ socket, token: 'ef'.repeat(24), pid: process.pid, version: 'x', startedAt: 0 }))
          const ran = await run(m, ['setup', '--yes'], { ...b.env, WSL_DISTRO_NAME: 'Ubuntu-24.04' })
          expect([ran.code, printed(ran).service]).toEqual([0, expect.objectContaining({ registered: true, note: WSL_SAID('Ubuntu-24.04') })])
          expect(ran.err.split('\n')).toContain(WSL_SAID('Ubuntu-24.04'))
          // Not where this Linux is not in WSL, unless the machine running the tests is
          if (!/microsoft/i.test(os.release())) {
            const plain = await run(m, ['setup', '--yes'], b.env)
            expect(plain.err).not.toContain('WSL')
            expect(printed(plain).service.note).toBeUndefined()
          }
        } finally {
          await new Promise((r) => answers.close(r))
          await b.close()
        }
      },
    )

    test.skipIf(process.platform !== 'linux')(
      'says that It will stop when the person logs out, where the system would not keep it running past that, at a terminal as in what a program reads',
      async () => {
        const m = machine()
        // systemd takes the service, and the system will not let it outlive the person's session
        command(m, 'systemctl', 0)
        command(m, 'loginctl', 1)
        const b = await backend(m)
        const answers = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'))
        const NOTE = 'It will stop when you log out of this machine: `loginctl enable-linger` was refused. Ask whoever runs the machine to allow it.'
        try {
          // Something that answers as a connector does, where this folder's connector would
          const socket = path.join(m.it, 'connector.sock')
          await new Promise<void>((r) => answers.listen(socket, r))
          writeFileSync(path.join(m.it, 'connector.json'), JSON.stringify({ socket, token: 'ef'.repeat(24), pid: process.pid, version: 'x', startedAt: 0 }))
          const ran = await run(m, ['setup', '--yes'], b.env)
          expect([ran.code, printed(ran).service]).toEqual([0, expect.objectContaining({ registered: true, state: 'active', note: NOTE })])
          expect(ran.err.split('\n')).toContain(NOTE)
          if (python) {
            const shown = (await atTerminal(m, ['setup', '--yes'], b.env)).shown.split('\n')
            expect(shown).toContain('It runs in the background (active).')
            expect(shown[shown.indexOf('It runs in the background (active).') + 1]).toBe(NOTE)
            // With JSON asked for at a terminal, it is said there too, beside the JSON that has it
            expect((await atTerminal(m, ['setup', '--yes', '--json'], b.env)).shown).toContain(NOTE)
          }
        } finally {
          await new Promise((r) => answers.close(r))
          await b.close()
        }
      },
      60_000,
    )

    test('fails too when the service was registered and no connector answers, and succeeds once one does', async () => {
      const m = machine()
      for (const name of systemCommands) command(m, name, 0)
      const b = await backend(m)
      const answers = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'))
      try {
        const ran = await run(m, ['setup', '--yes'], b.env)
        expect(ran.code).toBe(1)
        expect(ran.err).toContain('It was registered as a background service, but it is not answering.')
        expect(printed(ran).problem).toContain('not answering')
        // Something that answers as a connector does, where this folder's connector would
        const socket = path.join(m.it, 'connector.sock')
        await new Promise<void>((r) => answers.listen(socket, r))
        writeFileSync(path.join(m.it, 'connector.json'), JSON.stringify({ socket, token: 'ef'.repeat(24), pid: process.pid, version: 'x', startedAt: 0 }))
        const again = await run(m, ['setup', '--yes'], b.env)
        expect([again.code, printed(again).problem]).toEqual([0, undefined])
        expect(again.err).toContain('It runs in the background')
        // And a person who asks is told what that part of It does for them, and not what it is called
        if (python) {
          const told = (await atTerminal(m, ['service', 'status'], b.env)).shown
          expect(told.split('\n')).toContain('It is ready to hand what is done on a page to the conversation that made it, on this machine.')
          expect(told).not.toMatch(/connector/i)
        }
        // What was registered runs the whole of It, and belongs to this folder
        const unit = path.join(m.home, '.config/systemd/user/it.service')
        if (process.platform === 'linux') expect(readFileSync(unit, 'utf8')).toMatch(/^ExecStart=.* "serve" "--supervised" "--log" ".*"$/m)
      } finally {
        await new Promise((r) => answers.close(r))
        await b.close()
      }
    }, 40_000)
  },
)

describe.skipIf(process.platform === 'win32')('`it setup` on a Mac where launchd does not load the background service', () => {
  // The program is run as it runs on a Mac. On another system it is told that it is on one
  // before anything of it runs, and what stands in for launchd is all it can find either way:
  // on a Mac too, the real `launchctl` is never reached.
  const asMac = (m: { home: string }): string[] => {
    if (process.platform === 'darwin') return []
    const prelude = path.join(m.home, 'as-a-mac.mjs')
    writeFileSync(prelude, "Object.defineProperty(process, 'platform', { value: 'darwin' })\n")
    return ['--import', pathToFileURL(prelude).href]
  }
  const uid = process.getuid?.() ?? 501
  /**
   * What stands in for launchd, answering in the words and with the codes macOS 15.7 and 26.7
   * give: it holds no agent to begin with, and each word of `standing` is how it stands
   * otherwise. `disabled`: the label is switched off. `refuses`: it refuses every definition
   * and nothing says why. `invalid`: the definition is no property list. `no-login`: the person
   * has no login at the Mac's own screen, as over SSH. Two answers were not seen on a Mac. With
   * no login, the domain launchd has for the person themselves, `user/<uid>`, is taken to list
   * the switched-off labels as `gui/<uid>` does with one. And `list-unknown` is a list under a
   * heading It does not know.
   */
  const launchd = (m: { home: string; bin: string }, ...standing: ('disabled' | 'refuses' | 'invalid' | 'no-login' | 'list-unknown')[]) => {
    const state = path.join(m.home, 'launchd')
    mkdirSync(state, { recursive: true })
    for (const word of standing) writeFileSync(path.join(state, word), '')
    const is = (word: string) => `[ -f '${path.join(state, word)}' ]`
    writeFileSync(
      path.join(m.bin, 'launchctl'),
      `#!/bin/sh
if ${is('no-login')} && [ "$1 $2" != 'print-disabled user/${uid}' ]; then
  case "$1" in print|print-disabled) echo 'Bad request.' ;; esac
  echo 'Could not find domain for user gui: ${uid}'; exit 112
fi
if [ "$1" = print-disabled ] && ${is('list-unknown')}; then printf '\\n\\tservices switched off = {\\n\\t\\t"dev.it" => disabled\\n\\t}\\n'; exit 0; fi
case "$1" in
  print)
    if ${is('loaded')}; then printf 'gui/${uid}/dev.it = {\\n\\tstate = running\\n}\\n'
    else echo 'Bad request.'; echo 'Could not find service "dev.it" in domain for user gui: ${uid}'; exit 113; fi ;;
  print-disabled)
    printf '\\n\\tdisabled services = {\\n\\t\\t"com.apple.Siri.agent" => disabled\\n'
    if ${is('disabled')}; then printf '\\t\\t"dev.it" => disabled\\n'; fi
    printf '\\t}\\n' ;;
  bootout)
    if ${is('loaded')}; then rm -f '${path.join(state, 'loaded')}'; else echo 'Boot-out failed: 3: No such process'; exit 3; fi ;;
  bootstrap)
    if ${is('loaded')} || ${is('disabled')} || ${is('refuses')} || ${is('invalid')}; then
      echo 'Bootstrap failed: 5: Input/output error'; echo 'Try re-running the command as root for richer errors.'; exit 5
    fi
    : > '${path.join(state, 'loaded')}' ;;
esac
`,
      { mode: 0o755 },
    )
    writeFileSync(
      path.join(m.bin, 'plutil'),
      `#!/bin/sh\nif ${is('invalid')}; then echo "$2: (Unexpected character t at line 1)"; exit 1; fi\necho "$2: OK"\n`,
      { mode: 0o755 },
    )
    return { loaded: () => existsSync(path.join(state, 'loaded')) }
  }
  /** Counting is on in this folder, as on a machine where It has been set up, so that what setup counts is written down to be read here. */
  const counted = (m: { it: string }) => {
    writeFileSync(path.join(m.it, 'telemetry.json'), JSON.stringify({ told: Date.now() - 60_000, installation: '8d0ad1c7-6b6c-4f0e-9d35-3b1f7a1c9e21' }))
    return () =>
      (existsSync(path.join(m.it, 'usage.jsonl')) ? readFileSync(path.join(m.it, 'usage.jsonl'), 'utf8').trim().split('\n') : [])
        .map((line) => JSON.parse(line) as { name: string; properties: Record<string, unknown> })
        .filter((event) => event.name === 'setup.finished')
        .map((event) => event.properties)
  }
  /** Setup, led from inside an agent's conversation. */
  const AGENT = { IT_HARNESS: 'pi', IT_SESSION: 'a-conversation' }
  const definition = (m: { home: string }) => path.join(m.home, 'Library/LaunchAgents/dev.it.plist')
  const SWITCHED_OFF = `It could not be registered as a background service: macOS has It’s background service switched off for your account, so launchd would not load it. Turn it on again in System Settings, under General and then Login Items, or with \`launchctl enable gui/${uid}/dev.it\`, and run \`it setup\` again. If another tool manages what starts on this Mac, It has to be allowed there.`
  const UNTIL = 'Until It runs on this machine, nothing done on a page reaches an agent here.'
  const SERVE_YOURSELF = `${UNTIL} Run \`it serve\` yourself to keep it going.`

  test('with the label switched off, an agent that led setup is given why to pass on, and is told not to start `it serve` itself; it is counted as failed', async () => {
    const m = machine()
    launchd(m, 'disabled')
    const events = counted(m)
    const b = await backend(m)
    try {
      const ran = await run(m, ['setup', '--yes'], { ...b.env, ...AGENT }, process.execPath, asMac(m))
      expect(ran.code).toBe(1)
      const said = ran.err.split('\n')
      expect(said).toContain(SWITCHED_OFF)
      expect(ran.err).not.toContain('Input/output error')
      // It is not told to run `it serve`, which from its shell stops with its command or its conversation
      expect(said).toContain(UNTIL)
      expect(ran.err).not.toContain('yourself to keep it going')
      expect(said).toContain(refusedForAgent())
      // What it is to tell the person has the reason whole, on what it reads as text and in the JSON
      expect(ran.err).toContain(`Tell them this in your next message, word for word:\n\n  ${SWITCHED_OFF}`)
      expect(printed(ran)).toMatchObject({ service: { registered: false }, problem: SWITCHED_OFF, tell: tellWordForWord(SWITCHED_OFF) })
      // The definition is kept for the person to turn on, and is no registration: to setup's count, and to whoever asks after
      expect(existsSync(definition(m))).toBe(true)
      expect(events()).toEqual([expect.objectContaining({ led: 'agent', service: 'failed' })])
      expect(printed(await run(m, ['service', 'status'], b.env, process.execPath, asMac(m)))).toMatchObject({ registered: false, state: 'disabled' })
      expect(printed(await run(m, ['status'], b.env, process.execPath, asMac(m))).background).toMatchObject({ registered: false })
      // `it service install` says the same, and not what `launchctl` printed
      const again = await run(m, ['service', 'install'], b.env, process.execPath, asMac(m))
      expect([again.code, error(again).message]).toEqual([1, SWITCHED_OFF.replace('It could not be registered as a background service: ', '')])
    } finally {
      await b.close()
    }
  }, 60_000)

  test('with the label switched off, a setup no agent led is told the same reason, and that `it serve` keeps It going meanwhile', async () => {
    const m = machine()
    launchd(m, 'disabled')
    const events = counted(m)
    const b = await backend(m)
    try {
      const ran = await run(m, ['setup', '--yes'], b.env, process.execPath, asMac(m))
      expect(ran.code).toBe(1)
      expect(ran.err.split('\n')).toEqual(expect.arrayContaining([SWITCHED_OFF, SERVE_YOURSELF]))
      expect(ran.err).not.toContain('For the agent that ran this')
      // The JSON has it among what is left for the person, as it has every such thing, whoever reads it
      expect(printed(ran)).toMatchObject({ service: { registered: false }, problem: SWITCHED_OFF, tell: tellWordForWord(SWITCHED_OFF) })
      expect(events()).toEqual([expect.objectContaining({ led: 'script', service: 'failed' })])
    } finally {
      await b.close()
    }
  }, 60_000)

  test.each([
    [
      'invalid',
      (m: { home: string }) =>
        `It could not be registered as a background service: launchd would not load its definition, ${realpathSync(m.home)}/Library/LaunchAgents/dev.it.plist, which is not a valid property list (Unexpected character t at line 1). \`plutil -lint\` on the file says where it is wrong. \`it setup\` writes the file from the settings of the terminal it is run in, its PATH among them, so the fault is in one of those: put it right and run \`it setup\` again.`,
    ],
    [
      'refuses',
      () =>
        'It could not be registered as a background service: loading the agent failed: Bootstrap failed: 5: Input/output error\nTry re-running the command as root for richer errors.',
    ],
  ] as const)(
    'with a definition launchd refused (%s), an agent passes on what is known of why, and it is counted as failed',
    async (standing, why) => {
      const m = machine()
      launchd(m, standing)
      const events = counted(m)
      const b = await backend(m)
      try {
        const ran = await run(m, ['setup', '--yes'], { ...b.env, ...AGENT }, process.execPath, asMac(m))
        expect(ran.code).toBe(1)
        // The person's folder is named as the program was given it, which on a Mac may be by another name than the one it has
        const problem = printed(ran).problem as string
        expect([why(m), why(m).replace(realpathSync(m.home), m.home)]).toContain(problem)
        expect(ran.err).toContain(problem)
        expect(ran.err).not.toContain('yourself to keep it going')
        expect(ran.err.split('\n')).toContain(refusedForAgent())
        expect(printed(ran)).toMatchObject({ service: { registered: false }, tell: tellWordForWord(problem) })
        expect(events()).toEqual([expect.objectContaining({ led: 'agent', service: 'failed' })])
        expect(printed(await run(m, ['service', 'status'], b.env, process.execPath, asMac(m)))).toMatchObject({ registered: false, state: 'not loaded' })
      } finally {
        await b.close()
      }
    },
    60_000,
  )

  test('where an `it serve` started by hand answers after a refused load, that is what is said to run It, and never a background service', async () => {
    const m = machine()
    launchd(m, 'refuses')
    const events = counted(m)
    const b = await backend(m)
    const answers = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'))
    try {
      // Something that answers as a connector does, where this folder's connector would
      const socket = path.join(m.it, 'connector.sock')
      await new Promise<void>((r) => answers.listen(socket, r))
      writeFileSync(path.join(m.it, 'connector.json'), JSON.stringify({ socket, token: 'ef'.repeat(24), pid: process.pid, version: 'x', startedAt: 0 }))
      const ran = await run(m, ['setup', '--yes'], b.env, process.execPath, asMac(m))
      expect(ran.code).toBe(1)
      expect(ran.err.split('\n')).toContain('It is running now, from an `it serve` that was started by hand, and stops when that does.')
      expect(ran.err).not.toContain('from the background service that was registered before')
      expect(events()).toEqual([expect.objectContaining({ service: 'failed' })])
    } finally {
      await new Promise((r) => answers.close(r))
      await b.close()
    }
  }, 60_000)

  test('with no login at the Mac’s own screen, as over SSH, the definition is kept for the next login and counted as registered, and that is what is said', async () => {
    const m = machine()
    launchd(m, 'no-login')
    const events = counted(m)
    const b = await backend(m)
    try {
      const ran = await run(m, ['setup', '--yes'], { ...b.env, ...AGENT }, process.execPath, asMac(m))
      expect(ran.code).toBe(1)
      expect(ran.err.split('\n')).toEqual(
        expect.arrayContaining([
          'It could not be registered as a background service: macOS loads a background service only for someone who is logged in at the Mac’s own screen, and you are not. Its definition is kept, so It starts by itself when you next log in there.',
          SERVE_YOURSELF,
        ]),
      )
      expect(ran.err).not.toContain('For the agent that ran this: only the person')
      expect(existsSync(definition(m))).toBe(true)
      expect(events()).toEqual([expect.objectContaining({ service: 'registered' })])
      expect(printed(await run(m, ['service', 'status'], b.env, process.execPath, asMac(m)))).toMatchObject({ registered: true, state: 'not loaded' })
    } finally {
      await b.close()
    }
  }, 60_000)

  test('with no login at the screen, an It that answers is said to be an `it serve` started by hand, and never a background service from before', async () => {
    const m = machine()
    launchd(m, 'no-login')
    const b = await backend(m)
    const answers = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'))
    try {
      // Something that answers as a connector does, where this folder's connector would
      const socket = path.join(m.it, 'connector.sock')
      await new Promise<void>((r) => answers.listen(socket, r))
      writeFileSync(path.join(m.it, 'connector.json'), JSON.stringify({ socket, token: 'ef'.repeat(24), pid: process.pid, version: 'x', startedAt: 0 }))
      const ran = await run(m, ['setup', '--yes'], b.env, process.execPath, asMac(m))
      expect(ran.code).toBe(1)
      expect(ran.err).not.toContain('from the background service that was registered before')
      expect(ran.err.split('\n')).toContain('It is running now, from an `it serve` that was started by hand, and stops when that does.')
    } finally {
      await new Promise((r) => answers.close(r))
      await b.close()
    }
  }, 60_000)

  test.skipIf(!python)(
    'with no login at the screen, a setup a person leads says when It starts by itself, and not that nothing starts it',
    async () => {
      const m = machine()
      launchd(m, 'no-login')
      const ran = await ledSetup(m, ['--yes'], () => null, [], asMac(m))
      expect(ran.code).toBe(1)
      expect(ran.shown).toContain('Its definition is kept, so It starts by itself when you next log in there.')
      expect(ran.shown).toContain('It is set up, and it is not running. To use it before it next starts by itself, two things are yours to do:')
      expect(ran.shown).not.toContain('Nothing starts it by itself')
      // Switched off as well, nothing does
      const off = machine()
      launchd(off, 'no-login', 'disabled')
      expect((await ledSetup(off, ['--yes'], () => null, [], asMac(off))).shown).toContain(
        'Nothing starts it by itself on this machine, so two things are yours to do:',
      )
    },
    60_000,
  )

  test('with no login at the screen and the label switched off, the kept definition is counted as failed: launchd will not load it at the next login', async () => {
    const m = machine()
    launchd(m, 'no-login', 'disabled')
    const events = counted(m)
    const b = await backend(m)
    try {
      const ran = await run(m, ['setup', '--yes'], { ...b.env, ...AGENT }, process.execPath, asMac(m))
      expect(ran.code).toBe(1)
      // Both are said, and nothing of a next login that would start It: `it serve` is what runs It there meanwhile
      expect(ran.err.split('\n')).toEqual(
        expect.arrayContaining([
          'It could not be registered as a background service: macOS loads a background service only for someone who is logged in at the Mac’s own screen, and you are not. It is also switched off for your account, so it would not start by itself when you next log in there. Log in there, turn it on in System Settings, under General and then Login Items, and run `it setup` again.',
          SERVE_YOURSELF,
        ]),
      )
      expect(existsSync(definition(m))).toBe(true)
      // The definition is kept, and is no registration, to setup's count and to whoever asks after
      expect(printed(ran)).toMatchObject({ service: { registered: false } })
      expect(events()).toEqual([expect.objectContaining({ led: 'agent', service: 'failed' })])
      expect(printed(await run(m, ['service', 'status'], b.env, process.execPath, asMac(m)))).toMatchObject({ registered: false, state: 'disabled' })
      expect(printed(await run(m, ['status'], b.env, process.execPath, asMac(m))).background).toMatchObject({ registered: false, state: 'disabled' })
    } finally {
      await b.close()
    }
  }, 60_000)

  test('where what launchd prints of the switched-off labels is not known, a load it refused is counted by its definition, as where launchd cannot be asked', async () => {
    const m = machine()
    launchd(m, 'refuses', 'list-unknown')
    const events = counted(m)
    const b = await backend(m)
    try {
      const ran = await run(m, ['setup', '--yes'], b.env, process.execPath, asMac(m))
      expect(ran.code).toBe(1)
      // Nothing is made of a list that is not known: the reason is what `launchctl` printed
      expect(printed(ran).problem).toBe(
        'It could not be registered as a background service: loading the agent failed: Bootstrap failed: 5: Input/output error\nTry re-running the command as root for richer errors.',
      )
      expect(existsSync(definition(m))).toBe(true)
      expect(events()).toEqual([expect.objectContaining({ led: 'script', service: 'registered' })])
      expect(printed(await run(m, ['service', 'status'], b.env, process.execPath, asMac(m)))).toMatchObject({ registered: true, state: 'not loaded' })
    } finally {
      await b.close()
    }
  }, 60_000)

  test('a definition that launchd loads is counted as registered', async () => {
    const m = machine()
    const held = launchd(m)
    const events = counted(m)
    const b = await backend(m)
    const answers = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'))
    try {
      const socket = path.join(m.it, 'connector.sock')
      await new Promise<void>((r) => answers.listen(socket, r))
      writeFileSync(path.join(m.it, 'connector.json'), JSON.stringify({ socket, token: 'ef'.repeat(24), pid: process.pid, version: 'x', startedAt: 0 }))
      const ran = await run(m, ['setup', '--yes'], { ...b.env, ...AGENT }, process.execPath, asMac(m))
      expect([ran.code, printed(ran).problem, held.loaded()]).toEqual([0, undefined, true])
      expect(ran.err.split('\n')).toContain('It runs in the background (running).')
      expect(printed(ran)).toMatchObject({ service: { registered: true, state: 'running' } })
      expect(events()).toEqual([expect.objectContaining({ led: 'agent', service: 'registered' })])
    } finally {
      await new Promise((r) => answers.close(r))
      await b.close()
    }
  }, 60_000)
})

describe.skipIf(process.platform === 'win32')('a page shown when no display is paired', () => {
  const HINT = `No display is paired yet, so there is nowhere to show it. If you are an agent, run \`it site\` yourself: it opens ${SITE} in a browser on this machine where it can and pairs that browser, and prints the link to give the user. Other displays are added from there.`
  const answers = (displays: string[]) => (asked: Asked) =>
    asked.path === 'publish:begin'
      ? { artifactId: 'artifact-1', slug: 'plan', version: 1, upload: { url: 'http://127.0.0.1:9/upload/', grant: 'a-grant' } }
      : asked.path === 'publish:finish'
        ? { slug: 'plan', version: 1, url: 'https://site.example/p/plan' }
        : asked.path === 'displays:show'
          ? { displays }
          : asked.path === 'displays:list'
            ? displays.map((name) => ({ name }))
            : null

  test('`it open` and `it create --open` say so in what they print, with how to open the site on one', async () => {
    const m = machine(true, true)
    const b = await backend(m, (asked) => {
      const said = answers([])(asked)
      return asked.path === 'publish:begin' ? { ...(said as object), upload: { url: `${b.url}/upload/`, grant: 'a-grant' } } : said
    })
    try {
      const opened = await run(m, ['open', 'plan'], b.env)
      expect([opened.code, printed(opened)]).toEqual([0, { id: 'plan', shownOn: [], hint: HINT }])
      const created = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>', '--open'], b.env)
      expect([created.code, printed(created)]).toEqual([
        0,
        {
          id: 'plan',
          version: 1,
          url: 'https://site.example/p/plan',
          tell: TELL,
          shownOn: [],
          hint: `The page is published and not shown on any display. ${HINT} Then run \`it open plan\` to show it.`,
        },
      ])
    } finally {
      await b.close()
    }
  })

  test('a page that was published and could not be shown is still said, on standard output, with why it was not shown and that it need not be published again', async () => {
    const m = machine()
    const b = await backend(m, (asked) => {
      if (asked.path === 'displays:show') return new Refusal({ code: 'rate_limited', message: 'Too many at once. Try again in a moment.' })
      const said = answers(['Kitchen'])(asked)
      return asked.path === 'publish:begin' ? { ...(said as object), upload: { url: `${b.url}/upload/`, grant: 'a-grant' } } : said
    })
    try {
      const created = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>', '--open'], b.env)
      expect([created.code, printed(created)]).toEqual([
        1,
        {
          id: 'plan',
          version: 1,
          url: `${b.url}/p/plan`,
          tell: TELL,
          shownOn: [],
          notShown: { code: 'rate_limited', message: 'Too many at once. Try again in a moment.' },
          hint: 'The page is published, and only showing it failed: `notShown` says why. Do not publish it again. Run `it open plan` to show it.',
        },
      ])
      // No error is printed beside it: the command did publish
      expect(created.err).not.toContain('"error"')
    } finally {
      await b.close()
    }
  })

  test('nothing of the kind is said when a display took the page', async () => {
    const m = machine(true, true)
    const b = await backend(m, (asked) => {
      if (asked.path === 'artifacts:get') return { title: 'Plan' }
      const said = answers(['Kitchen'])(asked)
      return asked.path === 'publish:begin' ? { ...(said as object), upload: { url: `${b.url}/upload/`, grant: 'a-grant' } } : said
    })
    try {
      const opened = await run(m, ['open', 'plan'], b.env)
      expect([opened.code, printed(opened)]).toEqual([0, { id: 'plan', shownOn: ['Kitchen'] }])
      const created = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>', '--open'], b.env)
      expect([created.code, printed(created)]).toEqual([0, { id: 'plan', version: 1, url: 'https://site.example/p/plan', tell: TELL, shownOn: ['Kitchen'] }])
      const updated = await run(m, ['update', 'plan', '--html', '<p>hi</p>', '--open'], b.env)
      expect([updated.code, printed(updated)]).toEqual([0, { id: 'plan', version: 1, url: 'https://site.example/p/plan', shownOn: ['Kitchen'] }])
    } finally {
      await b.close()
    }
  })

  test('`it create` and `it update` without --open say that the page is shown on no display, and how to show it, though a display is paired', async () => {
    const m = machine(true, true)
    const b = await backend(m, (asked) => {
      if (asked.path === 'artifacts:get') return { title: 'Plan' }
      const said = answers(['Kitchen'])(asked)
      return asked.path === 'publish:begin' ? { ...(said as object), upload: { url: `${b.url}/upload/`, grant: 'a-grant' } } : said
    })
    try {
      const created = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>'], b.env)
      expect([created.code, printed(created)]).toEqual([0, { id: 'plan', version: 1, url: 'https://site.example/p/plan', tell: TELL, hint: UNSHOWN('plan') }])
      const updated = await run(m, ['update', 'plan', '--html', '<p>hi</p>'], b.env)
      expect([updated.code, printed(updated)]).toEqual([
        0,
        {
          id: 'plan',
          version: 1,
          url: 'https://site.example/p/plan',
          hint: 'No display was asked to bring this page up, because --open was not given. Displays already showing it update by themselves. Run `it open plan` to bring it up on a display.',
        },
      ])
      // No display was asked
      expect(b.asked.some((x) => x.path === 'displays:show')).toBe(false)
    } finally {
      await b.close()
    }
  })

  test('an empty showing without a reason says Run rather than Then run', async () => {
    const m = machine(true, true)
    const b = await backend(m, (asked) => {
      if (asked.path === 'artifacts:get') return { title: 'Plan' }
      if (asked.path === 'displays:show') return { displays: [], notShown: [{ display: 'Kitchen', reason: 'not_chosen' }] }
      const said = answers(['Kitchen'])(asked)
      return asked.path === 'publish:begin' ? { ...(said as object), upload: { url: `${b.url}/upload/`, grant: 'a-grant' } } : said
    })
    try {
      const result = printed(await run(m, ['update', 'plan', '--html', '<p>hi</p>', '--open'], b.env))
      expect(result.hint).toBe('The page is published and not shown on any display. Run `it open plan` to show it.')
    } finally {
      await b.close()
    }
  })

  test('`it update --open` that no display could take says so, with why, and how to show the page once one can', async () => {
    const m = machine(true, true)
    const b = await backend(m, (asked) => {
      if (asked.path === 'artifacts:get') return { title: 'Plan' }
      const said = answers([])(asked)
      return asked.path === 'publish:begin' ? { ...(said as object), upload: { url: `${b.url}/upload/`, grant: 'a-grant' } } : said
    })
    try {
      const updated = await run(m, ['update', 'plan', '--html', '<p>hi</p>', '--open'], b.env)
      expect([updated.code, printed(updated)]).toEqual([
        0,
        {
          id: 'plan',
          version: 1,
          url: 'https://site.example/p/plan',
          shownOn: [],
          hint: `The page is published and not shown on any display. ${HINT} Then run \`it open plan\` to show it.`,
        },
      ])
    } finally {
      await b.close()
    }
  })

  test('a display whose pairing was ended is named beside the ones the page is shown on, with why, and the hint says that it must be paired again', async () => {
    const m = machine(true, true)
    let asked: string | undefined
    const b = await backend(m, (one) => {
      if (one.path === 'publish:begin') return { artifactId: 'artifact-1', slug: 'plan', version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      if (one.path === 'publish:finish') return { slug: 'plan', version: 1, url: 'https://site.example/p/plan' }
      if (one.path !== 'displays:show') return null
      asked = one.args.display as string | undefined
      // The desk's browser is paired. The kitchen's and the wall's were ended, and each is still a display the person has
      return asked === 'Kitchen'
        ? { displays: [], notShown: [{ display: 'Kitchen', reason: 'not_paired' }] }
        : {
            displays: ['Desk'],
            notShown: [
              { display: 'Kitchen', reason: 'not_paired' },
              { display: 'Wall', reason: 'not_paired' },
            ],
          }
    })
    const AGAIN = 'On the machine It runs on, `it site` pairs the browser there. Another screen is paired from the site, under Displays, with “Add a display”.'
    try {
      // Named, and showing nothing, it is refused as \`it notify\` refuses it
      const one = await run(m, ['open', 'plan', '--on', 'Kitchen'], b.env)
      expect([one.code, error(one).code, error(one).message]).toEqual([
        1,
        'not_paired',
        '"Kitchen" is not paired any more, and takes nothing until its browser is paired again. It was shown nowhere.',
      ])
      const created = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>', '--open'], b.env)
      expect([created.code, printed(created)]).toEqual([
        0,
        {
          id: 'plan',
          version: 1,
          url: 'https://site.example/p/plan',
          tell: TELL,
          shownOn: ['Desk'],
          notShownOn: [
            { display: 'Kitchen', reason: 'not_paired' },
            { display: 'Wall', reason: 'not_paired' },
          ],
          hint: `"Kitchen" and "Wall" are not paired any more: the pairing of their browsers was ended, and they show nothing until those browsers are paired again. ${AGAIN}`,
        },
      ])
    } finally {
      await b.close()
    }
  })

  test('`it setup` ends by saying where the site is, and how a browser is paired with it', async () => {
    const m = machine(true, true)
    const b = await backend(m)
    try {
      const ran = await run(m, ['setup', '--yes', '--no-service'], b.env)
      expect(ran.code).toBe(0)
      expect(ran.err.trimEnd().split('\n').pop()).toBe(
        `It’s site is at ${SITE}. No browser is let in until it is paired: \`it site\` opens the site in a browser on this machine and pairs that browser, and \`it site --no-open\` prints the link that does.`,
      )
    } finally {
      await b.close()
    }
  })
})

describe.skipIf(process.platform === 'win32')('what a person is told when something is not there', () => {
  test('where It was never set up, every command that needs it says in one sentence to run `it setup`', async () => {
    const said = { code: 'not_set_up', message: 'It has not been set up on this machine, so run `it setup` first.' }
    for (const args of [
      ['list'],
      ['create', 'Plan', '--html', '<p>hi</p>'],
      ['read', 'plan'],
      ['open', 'plan'],
      ['whoami'],
      ['site'],
      ['wait', '--id', 'plan'],
      ['displays'],
    ]) {
      const ran = await run(machine(false), args)
      expect([args, ran.code, ran.out, error(ran)]).toEqual([args, 1, '', said])
    }
    // A machine that has an identity and nowhere to use it is told the same
    expect(error(await run(machine(), ['list']))).toEqual(said)
    // And `it status` says it as what to do next
    const status = await run(machine(false), ['status'])
    expect([status.code, printed(status)]).toEqual([0, { running: false, enrolled: false, hint: 'Run `it setup`.' }])
  })

  test('on the machine It runs on, when It is not running, every command says that and how to start it, and `it status` says it with what is known from this machine alone', async () => {
    // Set up and enrolled, and nothing is listening: the service is stopped
    const m = machine(true, true)
    systemAnswers(m)
    const said = {
      code: 'offline',
      message: 'It is not running on this machine.',
      hint: 'Run `it setup`, which starts It and keeps it running in the background. `it serve` runs It only until the terminal it was started in closes, so an agent should not run it in its own session.',
    }
    const key = await exportJWK((await generateKeyPair('ES256', { extractable: true })).privateKey)
    writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'the desk', key }))
    for (const args of [['list'], ['whoami'], ['create', 'Plan', '--html', '<p>hi</p>'], ['site', '--no-open'], ['displays'], ['open', 'plan']]) {
      const ran = await run(m, args)
      expect([args[0], ran.code, ran.out, error(ran)]).toEqual([args[0], 1, '', said])
    }
    const status = await run(m, ['status'])
    expect(status.code).toBe(0)
    expect(printed(status)).toEqual({
      running: false,
      // It is one of the person's machines, whether or not It is running to say so
      enrolled: true,
      machine: { id: 'machine-1', name: 'the desk' },
      site: SITE,
      // Nothing was asked of Tailscale on a machine that only joined, so nothing is said of a Funnel
      network: { on: false, addresses: [] },
      connector: { running: false },
      background: expect.objectContaining({ registered: false }),
      harnesses: [],
      version: expect.any(String),
      protocol: 1,
      hint: 'It is not running on this machine. Run `it setup`, which starts It and keeps it running in the background. `it serve` runs It only until the terminal it was started in closes, so an agent should not run it in its own session.',
    })
    // Nothing of where the backend listens, which a person can do nothing with
    expect(status.out + status.err).not.toMatch(/127\.0\.0\.1|backend/)
  })

  test('`it status` says that It is running and what It says of this machine, and when It does not know the machine any more, what to do about that', async () => {
    const m = machine()
    const key = await exportJWK((await generateKeyPair('ES256', { extractable: true })).privateKey)
    writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'the desk', key }))
    let knows = true
    const b = await backend(m, (asked) =>
      asked.path !== 'machines:me'
        ? null
        : knows
          ? { id: 'machine-1', name: 'the desk', wanted: ['codex'] }
          : new Refusal({ code: 'unauthenticated', message: 'This browser is not paired with It, or this machine is not enrolled.' }),
    )
    try {
      const status = await run(m, ['status'], b.env)
      expect(printed(status)).toMatchObject({ running: true, enrolled: true, machine: { id: 'machine-1', name: 'the desk', wanted: ['codex'] } })
      expect(Object.keys(printed(status))).toEqual([
        'running',
        'enrolled',
        'machine',
        'site',
        'network',
        'connector',
        'background',
        'harnesses',
        'version',
        'protocol',
      ])
      knows = false
      const after = printed(await run(m, ['status'], b.env))
      // What is on this machine still says it was enrolled, and what It says is said beside it
      expect(after).toMatchObject({ running: true, enrolled: true, machine: { id: 'machine-1', name: 'the desk' } })
      // Which of the two happened it cannot tell, so it says both, and what to do is the same
      expect(after.hint).toBe(
        'It does not know this machine any more: it was revoked on the site, or everything It held was erased there. Run `it setup` to enrol it again.',
      )
    } finally {
      await b.close()
    }
  })

  test('an It on another machine that does not answer is named by its address, with what to check there', async () => {
    const m = machine()
    // Nothing listens at this address. The token is one the program already holds, so the call itself is what fails.
    const at = 'http://127.0.0.1:9'
    writeFileSync(
      path.join(m.it, 'token.json'),
      JSON.stringify({ token: 'a-token', exp: Math.floor(Date.now() / 1000) + 3600, machine: 'machine-1', site: at }),
    )
    const ran = await run(m, ['list'], { IT_URL: at, IT_SITE_URL: at })
    expect(error(ran)).toEqual({
      code: 'offline',
      message: 'It could not reach the It at http://127.0.0.1:9.',
      hint: 'Check that It is running on the machine it runs on, that its network is on, which `it network` says there, and that this machine can reach that address.',
    })
    // And the same when it is a token that could not be asked for
    rmSync(path.join(m.it, 'token.json'))
    const key = await exportJWK((await generateKeyPair('ES256', { extractable: true })).privateKey)
    writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'test', key }))
    expect(error(await run(m, ['list'], { IT_URL: at, IT_SITE_URL: at })).message).toBe('It could not reach the It at http://127.0.0.1:9.')
    // A machine that joined there says the same of every command, and `it status` says that it does not answer
    writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'test', key, at, issuer: at }))
    expect(error(await run(m, ['list'])).message).toBe('It could not reach the It at http://127.0.0.1:9.')
    expect(printed(await run(m, ['status']))).toMatchObject({
      running: false,
      enrolled: true,
      machine: { id: 'machine-1', name: 'test' },
      site: at,
      hint: 'The It this machine joined does not answer at http://127.0.0.1:9.',
    })
  })

  test('the help says how It is set up, opened and run, and how another machine joins', async () => {
    const ran = await run(machine(), ['help'])
    // The real parser accepts the options the command's own usage lines advertise. --help is
    // first, since after a value, a switch's among them, it is a word of that value
    for (const line of ran.out.split('\n')) {
      const cmd = /^ {2}it ([a-z]+)\b/.exec(line)?.[1]
      if (!cmd) continue
      const flags = [...line.matchAll(/--([a-z]+(?:-[a-z]+)*)/g)].flatMap((m) => (BOOLEAN.has(m[1]!) ? [m[0]] : [m[0], 'value']))
      const accepted = await run(machine(false), [cmd, '--help', ...flags])
      expect([cmd, flags, accepted.code, accepted.err]).toEqual([cmd, flags, 0, ''])
    }
    expect(ran.out).toMatch(/^ {2}it setup \[--all \| --only a,b \| --without a,b \| --none\] \[--name <name>\] \[--no-service\]$/m)
    expect(ran.out).toMatch(/^ {2}it site /m)
    expect(ran.out).toMatch(/^ {2}it serve /m)
    expect(ran.out).toMatch(/^ {2}it login --url <address> --code <invite> \[--name <name>\] \[--no-setup\]$/m)
    // Every command the program takes is in it, each with its switches, and none is a line with no words
    for (const line of [
      /^ {2}it patch <id> \('<json>' \| --file <path>\) \[--replace\] \[--if-revision <n>\]$/m,
      /^ {2}it set <id> <key> \(<value> \| --file <path>\) \[--if-revision <n>\]$/m,
      /\[--state '\{…\}' \| --state-file <path>\]/,
      /^ {2}it serve \[--log <file>\] {2,}\S/m,
      /--yes connects\s+every app it would otherwise ask about/,
      /--only connects\s+the apps named, and --without disconnects them; both\s+leave the other apps as they are/,
      /--no-setup joins and\s+connects no agent app/,
      /With --json,\s+wherever a program reads what they print, and for an agent,\s+they\s+print\s+JSON/,
      /^ {2}it site \[--no-open\] {2,}\S/m,
      /^ {2}it network \[on \| off \| tailscale \| internet\]$/m,
      /^ {2}it status {2,}\S/m,
      /^ {2}it whoami {2,}\S/m,
      /^ {2}it logout \[--force\] {2,}\S/m,
      /^ {2}it version \| it help$/m,
      /^ {2}it update <id> .*\[--title "<title>"\]/m,
      /\[--agent <name>\]/,
      // The label is the page's from when it was made: an update by the conversation that has the page does not change it, and the help does not say that it does
      /\[--agent <name>\], a label for who made it,\s+which its owning conversation can change explicitly/,
      /\[--take\]/,
    ])
      expect(ran.out).toMatch(line)
    const commands = [
      'create',
      'update',
      'list',
      'read',
      'delete',
      'rollback',
      'set',
      'patch',
      'state',
      'open',
      'notify',
      'displays',
      'wait',
      'actions',
      'action',
      'ack',
    ]
    for (const command of [...commands, 'setup', 'site', 'network', 'status', 'whoami', 'serve', 'login', 'logout', 'skill', 'telemetry', 'version', 'help'])
      expect([command, new RegExp(`\\bit ${command}\\b`).test(ran.out)]).toEqual([command, true])
    // What is said of a command is said in whole sentences. It stands in a column of its own, beside
    // the command or under it, and what is said of one command ends where the next command begins
    const explained = ran.out
      .split('\n')
      .flatMap((line) => (/^ {2}it \S/.test(line) ? ['|', line.slice(31, 33) === '  ' ? line.slice(33) : ''] : /^ {33}\S/.test(line) ? [line] : ['|']))
      .join(' ')
      .split('|')
      .map((words) => words.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
    expect(explained.length).toBeGreaterThan(12)
    for (const words of explained) expect([words, /^(?:[A-Z]|--[a-z])/.test(words) && words.endsWith('.')]).toEqual([words, true])
    // And no line of it is cut off where a terminal of the usual width ends
    expect(ran.out.split('\n').filter((line) => /^ {33}\S/.test(line) && line.length > 100)).toEqual([])
    // And each of them is a command: none that the help names is refused as no command at all
    for (const command of ['whoami', 'version', 'logout', 'network', 'status'])
      expect([command, (await run(machine(false), [command])).err]).toEqual([command, expect.not.stringContaining('No such command')])
  })

  test('with no agent app on the machine, setup says an agent can still use It, and how it learns to', async () => {
    const m = machine()
    const b = await backend(m)
    try {
      const ran = await run(m, ['setup', '--yes', '--no-service'], b.env)
      expect(ran.err).toContain(
        `None was found. Any agent can still use \`${itOn(m)}\` to make pages and \`${itOn(m)} wait\` to hear what is done on them, and \`${itOn(m)} skill\` prints the instructions to give it.`,
      )
    } finally {
      await b.close()
    }
  })
})

describe.skipIf(process.platform === 'win32')('an It that is not running, under each runtime the program runs under', () => {
  for (const [name, runtime] of RUNTIMES)
    test.skipIf(!runtime)(
      `under ${name}, a command on the machine It runs on says that It is not running and how to start it, whether it holds a token or has to ask for one`,
      async () => {
        const m = machine(true, true)
        systemAnswers(m)
        const said = {
          code: 'offline',
          message: 'It is not running on this machine.',
          hint: 'Run `it setup`, which starts It and keeps it running in the background. `it serve` runs It only until the terminal it was started in closes, so an agent should not run it in its own session.',
        }
        const key = await exportJWK((await generateKeyPair('ES256', { extractable: true })).privateKey)
        writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'the desk', key }))
        // With no token, asking for one is what meets nothing
        const asking = await run(m, ['list'], {}, runtime)
        expect([asking.code, asking.out, error(asking)]).toEqual([1, '', said])
        // With a token it already holds, the call itself is
        writeFileSync(
          path.join(m.it, 'token.json'),
          JSON.stringify({
            token: 'a-token',
            exp: Math.floor(Date.now() / 1000) + 3600,
            machine: 'machine-1',
            site: `http://127.0.0.1:${SITE_PORT + PORTS.backendSite}`,
          }),
        )
        for (const args of [['list'], ['set', 'plan', 'step', '2'], ['create', 'Plan', '--html', '<p>hi</p>']]) {
          const calling = await run(m, args, {}, runtime)
          expect([args[0], calling.code, calling.out, error(calling)]).toEqual([args[0], 1, '', said])
        }
        const status = await run(m, ['status'], {}, runtime)
        expect([status.code, printed(status)]).toEqual([0, expect.objectContaining({ running: false, enrolled: true, hint: `${said.message} ${said.hint}` })])
      },
      40_000,
    )
})

describe.skipIf(process.platform === 'win32')('an It that is running and slow to answer', () => {
  test('a command that has to ask for a token and is given none in time says that It did not answer in time, and not that It is stopped', async () => {
    const m = machine(true, true)
    // A base of this test's own, with something where the backend program listens that takes the asking and never answers it
    const held = await holdBase(24_000, 10)
    const taken: net.Socket[] = []
    const silent = net.createServer((socket) => void taken.push(socket.on('error', () => {})))
    await new Promise<void>((resolve) => silent.listen(held.base + PORTS.backendSite, '127.0.0.1', resolve))
    try {
      const key = await exportJWK((await generateKeyPair('ES256', { extractable: true })).privateKey)
      writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'the desk', key }))
      writeFileSync(path.join(m.it, 'service.json'), JSON.stringify({ port: held.base }))
      // Asked together: each waits out the whole time a token is given
      const [asking, far] = await Promise.all([run(m, ['list']), run(m, ['list'], { IT_URL: `http://127.0.0.1:${held.base + PORTS.backendSite}` })])
      expect([asking.code, asking.out, error(asking)]).toEqual([
        1,
        '',
        {
          code: 'timeout',
          message: 'It did not answer in time on this machine.',
          hint: 'Something took the connection where It listens, so It is most likely running and busy: try again in a moment. If it goes on, `it service logs` says what It met.',
        },
      ])
      expect(taken.length).toBeGreaterThan(0)
      // An It on another machine that takes the connection and says nothing is named by its address, and is not said to be out of reach
      expect(error(far)).toMatchObject({ code: 'timeout', message: `The It at http://127.0.0.1:${held.base + PORTS.backendSite} did not answer in time.` })
    } finally {
      for (const socket of taken) socket.destroy()
      await new Promise((resolve) => silent.close(resolve))
      await held.release()
    }
  }, 60_000)
})

describe.skipIf(process.platform === 'win32')('a machine that It gives no token, under each runtime the program runs under', () => {
  for (const [name, runtime] of RUNTIMES)
    test.skipIf(!runtime)(
      `under ${name}, a command says that this machine’s proof of who it is was not checked, and says nothing of signing in`,
      async () => {
        const m = machine(false)
        const b = await backend(m)
        try {
          const key = await exportJWK((await generateKeyPair('ES256', { extractable: true })).privateKey)
          writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'the desk', key, at: b.url, issuer: b.url }))
          // With no token of its own, the machine has to ask for one
          rmSync(path.join(m.it, 'token.json'))
          const answers: [answer: [number, unknown], code: string, message: string][] = [
            // Trouble that It may be over in a moment, which is asked about a few times before it is said
            [[503, {}], 'unavailable', 'It could not check this machine’s proof of who it is just now. Try again in a moment.'],
            // A refusal that is none of the ones It is known to make
            [[400, {}], 'error', 'It would not check this machine’s proof of who it is (400).'],
            // The proof refused with nothing that can be read, with no reason, or with one this program does not know: nothing of having been revoked is said, which It did not say
            ...[{}, 'not JSON at all', { reason: 'a-reason-of-a-later-it' }].map((said): [[number, unknown], string, string] => [
              [401, said],
              'refused',
              'It refused this machine’s proof of who it is, and did not say why in words this program knows. Try again in a moment.',
            ]),
            // And what is no token, though it was answered as one
            [[200, {}], 'error', 'It answered this machine’s proof with something that is no token.'],
            [[200, { token: 7, expires_in: 300 }], 'error', 'It answered this machine’s proof with something that is no token.'],
            [[200, 'not JSON at all'], 'error', 'It answered this machine’s proof with something that is no token.'],
          ]
          for (const [answer, code, message] of answers) {
            b.token.answer = () => answer
            const before = b.token.asked
            const ran = await run(m, ['list'], {}, runtime)
            // Where the command said nothing at all, how it ended is what there is to show
            expect([answer, ran.code, ran.out, ran.err.trim() ? error(ran) : 'said nothing']).toEqual([answer, 1, '', { code, message }])
            expect([answer, b.token.asked - before]).toEqual([answer, answer[0] === 503 ? 4 : 1])
            expect(ran.err).not.toMatch(/sign/i)
            // No function was called without a token
            expect(b.asked).toEqual([])
          }
        } finally {
          await b.close()
        }
      },
      40_000,
    )
})

describe.skipIf(process.platform === 'win32')('a command that waits for something that keeps no program alive by itself', () => {
  for (const [name, runtime] of RUNTIMES)
    test.skipIf(!runtime)(
      `under ${name}, the program is still there when the wait is over: it prints its whole answer and ends as the answer says`,
      async () => {
        // The proof of who this machine is, made slowly and with nothing held meanwhile that a runtime counts
        // as work still to be done, as a wait in a runtime's own cryptography is on a machine that is busy
        const slow = path.join(scratch, `slow-proof-${name}.mjs`)
        writeFileSync(
          slow,
          'const sign = crypto.subtle.sign.bind(crypto.subtle)\ncrypto.subtle.sign = (...given) => new Promise((resolve, reject) => void setTimeout(() => sign(...given).then(resolve, reject), 400).unref())\n',
        )
        const before = name === 'Bun' ? ['--preload', slow] : ['--import', pathToFileURL(slow).href]
        const m = machine(false)
        const b = await backend(m, (asked) => (asked.path === 'machines:me' ? { id: 'machine-1', name: 'the desk', wanted: [] } : null))
        try {
          const key = await exportJWK((await generateKeyPair('ES256', { extractable: true })).privateKey)
          writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'the desk', key, at: b.url, issuer: b.url }))
          // With no token of its own, the machine makes its proof before anything else
          rmSync(path.join(m.it, 'token.json'))
          const answered = await run(m, ['whoami'], {}, runtime, before)
          expect([answered.code, printed(answered)]).toEqual([0, { id: 'machine-1', name: 'the desk', wanted: [] }])
          expect(b.token.asked).toBe(1)
          // And where the command is to fail, it fails as itself, having made every proof it had to
          rmSync(path.join(m.it, 'token.json'))
          b.token.answer = () => [503, {}]
          const refused = await run(m, ['list'], {}, runtime, before)
          expect([refused.code, refused.out, error(refused)]).toEqual([
            1,
            '',
            { code: 'unavailable', message: 'It could not check this machine’s proof of who it is just now. Try again in a moment.' },
          ])
          expect(b.token.asked).toBe(5)
        } finally {
          await b.close()
        }
      },
      60_000,
    )
})

describe.skipIf(process.platform === 'win32' || !python)('what a person at a terminal is told', () => {
  const NOT_RUNNING =
    'It is not running on this machine. Run `it setup`, which starts It and keeps it running in the background. `it serve` runs It only until the terminal it was started in closes, so an agent should not run it in its own session.'
  const NOT_REGISTERED = 'It is not registered to start by itself. `it setup` registers it, and `it serve` runs it in a terminal until then.'
  const NO_SYSTEMD =
    'Nothing starts It by itself on this machine: no systemd for your account can be reached from here. `it serve` runs it, in a terminal or under a supervisor of your own.'
  /** What is said of It not running where nothing could keep it running: to run `it serve` and leave it, and not to go back to setup, which has said that already. */
  const NOT_RUNNING_UNKEPT =
    'It is not running on this machine. Nothing can keep It running in the background on this machine, which has no systemd for your account that can be reached from here, as in a container. Run `it serve` in a terminal of your own and leave that terminal open, or under a supervisor of your own. `it serve` runs It only until the terminal it was started in closes, so an agent should not run it in its own session.'
  /** A machine It is set up on, as far as a command can tell from its folder: its settings, whole, and its identity. Nothing runs there. */
  const setUp = async () => {
    const m = machine(true, true)
    systemAnswers(m)
    const key = await exportJWK((await generateKeyPair('ES256', { extractable: true })).privateKey)
    writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'the desk', key }))
    writeFileSync(
      path.join(m.it, 'service.json'),
      JSON.stringify({ port: SITE_PORT, network: false, instanceSecret: 'a'.repeat(64), adminKey: 'it-000000000000|made-up', sessionSecret: 'made-up' }),
    )
    return m
  }

  for (const [name, runtime] of RUNTIMES)
    test.skipIf(!runtime)(
      `under ${name}, \`it status\` says in sentences how things stand, what is wrong first, and prints JSON only when asked for it`,
      async () => {
        // Where It was never set up there is one thing to say
        const nowhere = await atTerminal(machine(false), ['status'], {}, runtime)
        expect([nowhere.code, nowhere.shown]).toEqual([0, 'It is not set up on this machine. Run `it setup`.\n'])
        // Set up, enrolled and not running
        const m = await setUp()
        const stopped = await atTerminal(m, ['status'], {}, runtime)
        expect([stopped.code, stopped.shown.split('\n')]).toEqual([
          0,
          [
            NOT_RUNNING,
            `Its site is at ${SITE} while it runs.`,
            'This machine is enrolled as “the desk”.',
            'The network is off, so It answers this machine only. `it network tailscale` lets your own devices reach it over your tailnet, and `it network on` lets anyone on this network reach it.',
            'No agent app was found on this machine.',
            NOT_REGISTERED,
            expect.stringMatching(/^This is It \d+\.\d+\.\d+\.$/),
            '',
          ],
        ])
        expect(stopped.shown).not.toContain('Tailscale Funnel')
        expect(stopped.shown).not.toMatch(/harness|[{}"]/)
        // Asked for JSON, it prints what it prints to a program
        const asked = await atTerminal(m, ['status', '--json'], {}, runtime)
        expect(JSON.parse(asked.shown)).toMatchObject({ running: false, enrolled: true, site: SITE, harnesses: [], hint: NOT_RUNNING })
      },
    )

  test('`it status` names Claude’s desktop app where it keeps a Claude Code of its own and there is no `claude` command to put the add-on in with', async () => {
    const m = await setUp()
    // As the app leaves its folder of data once its Code tab has downloaded Claude Code, where the system the test runs on keeps it
    const data = process.platform === 'darwin' ? path.join(m.home, 'Library', 'Application Support') : path.join(m.home, '.config')
    mkdirSync(path.join(data, 'Claude', 'claude-code', '2.1.309'), { recursive: true })
    const DESKTOP =
      'Claude Code: Claude’s desktop app is on this machine, and the sessions its Code tab runs here would load It’s add-on, but It puts that add-on in with the `claude` command, which this machine does not have. Install it as https://code.claude.com/docs/en/setup says, then open a new terminal and run `it setup` again.'
    const alone = await atTerminal(m, ['status'])
    expect(alone.code).toBe(0)
    const lines = alone.shown.split('\n')
    expect(lines.slice(lines.indexOf('No agent app was found on this machine.'), lines.indexOf('No agent app was found on this machine.') + 2)).toEqual([
      'No agent app was found on this machine.',
      DESKTOP,
    ])
    // Left out of what is looked for, Claude Code is not spoken of
    expect((await atTerminal(m, ['status'], { IT_HARNESSES: 'pi' })).shown).not.toContain('desktop app')
    // With a `claude` command there, setup has what it needs, and nothing more is said of the app
    const app = path.join(m.bin, 'claude')
    writeFileSync(app, `#!${process.execPath}\nif (process.argv[2] === '--version') console.log('2.1.314 (Claude Code)'); else console.log('[]')\n`)
    chmodSync(app, 0o755)
    const found = await atTerminal(m, ['status'])
    expect(found.shown).toContain('Claude Code is not connected.')
    expect(found.shown).not.toContain('desktop app')
  })

  test('`it status` on a machine that joined an It says that it is running, where its site is, and which agent apps are connected', async () => {
    const m = machine(false)
    systemAnswers(m)
    pi(m)
    let knows = true
    const b = await backend(m, (asked) =>
      asked.path !== 'machines:me'
        ? null
        : knows
          ? { id: 'machine-1', name: 'the laptop', wanted: [] }
          : new Refusal({ code: 'unauthenticated', message: 'This browser is not paired with It, or this machine is not enrolled.' }),
    )
    try {
      const key = await exportJWK((await generateKeyPair('ES256', { extractable: true })).privateKey)
      writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'the laptop', key, at: b.url, issuer: b.url }))
      const running = await atTerminal(m, ['status'])
      expect(running.shown.split('\n')).toEqual([
        `The It this machine joined is running, and its site is at ${b.url}.`,
        'This machine is enrolled as “the laptop”.',
        'Pi is not connected.',
        'Run `it setup` to choose which agent apps are connected.',
        NOT_REGISTERED,
        'It is not handing what is done on a page to the conversations on this machine, so nothing done there reaches an agent here by itself. `it service logs` says what it met.',
        expect.stringMatching(/^This is It /),
        '',
      ])
      // An app whose add-on is held back, asked for by its name alone, is refused in words, and nothing is changed for the apps that were not named
      b.asked.length = 0
      const held = await run(m, ['setup', '--only', 'openclaw', '--no-service'])
      expect(held.code).toBe(2)
      expect(held.err).toContain('has not yet been tried in a chat channel')
      expect(held.err).toContain('run `IT_EXPERIMENTAL=openclaw it setup` once')
      expect(b.asked.filter((x) => x.path === 'machines:choose')).toEqual([])
      // Installation is reported separately from proof that the app loaded its add-on
      expect((await run(m, ['setup', '--only', 'pi', '--no-service'])).code).toBe(0)
      expect((await atTerminal(m, ['status'])).shown.split('\n').slice(2, 4)).toEqual([
        "Pi's add-on is installed. Its loaded code has not been verified.",
        NOT_REGISTERED,
      ])
      // When It does not know the machine any more, that and what to do about it come first, and the machine is not said to be enrolled
      knows = false
      expect((await atTerminal(m, ['status'])).shown.split('\n').slice(0, 3)).toEqual([
        'It does not know this machine any more: it was revoked on the site, or everything It held was erased there. Run `it logout`, then join again with `it login`.',
        `The It this machine joined is running, and its site is at ${b.url}.`,
        "Pi's add-on is installed. Its loaded code has not been verified.",
      ])
    } finally {
      await b.close()
    }
  })

  test.skipIf(screenless)('`it site` says that the site is opening, or how to open it, with the address on a line of its own', async () => {
    const m = machine(true, true)
    const opened = path.join(m.home, 'opened')
    for (const name of ['xdg-open', 'open']) {
      writeFileSync(path.join(m.bin, name), `#!/bin/sh\nprintf '%s' "$1" > '${opened}'\n`)
      chmodSync(path.join(m.bin, name), 0o755)
    }
    const b = await backend(m, () => ({ code: 'Ab3dEf6hIj9kLm2nOp5q' }))
    const url = `${SITE}/pair#Ab3dEf6hIj9kLm2nOp5q`
    try {
      // A screen is there to open a browser on (the test names one, whatever the machine it runs on has)
      const screen = { ...b.env, DISPLAY: ':0' }
      expect((await atTerminal(m, ['site'], screen)).shown.split('\n')).toEqual([
        'It’s site is opening in your browser, and this link pairs it:',
        `  ${url}`,
        '',
      ])
      const ASKED = ['Open this in a browser on this machine:', `  ${url}`, 'It pairs one browser, once, within ten minutes.']
      // With no screen to open one on, it is not said to be opening: the person is given the address to open
      if (process.platform === 'linux') {
        rmSync(opened, { force: true })
        const none = await atTerminal(m, ['site'], { ...b.env, DISPLAY: '', WAYLAND_DISPLAY: '' })
        expect(none.shown.split('\n').slice(0, 2)).toEqual(ASKED.slice(0, 2))
        expect(existsSync(opened)).toBe(false)
      }
      // Wherever no browser was opened here, with the network off, nothing else can open the address, and the person is told what lets a device in:
      // asked not to open one, on a machine with no screen, and run from another computer
      const NO_OTHER = 'No other device can open that: `it network tailscale` or `it network on` lets one, and this then prints an address for it.'
      expect((await atTerminal(m, ['site', '--no-open'], b.env)).shown.split('\n')).toEqual([...ASKED, NO_OTHER, ''])
      if (process.platform === 'linux')
        expect((await atTerminal(m, ['site'], { ...b.env, DISPLAY: '', WAYLAND_DISPLAY: '' })).shown.split('\n')).toEqual([...ASKED, NO_OTHER, ''])
      expect((await atTerminal(m, ['site'], { ...b.env, SSH_CONNECTION: '10.0.0.1 50000 10.0.0.2 22' })).shown.split('\n')).toEqual([...ASKED, NO_OTHER, ''])
      expect(JSON.parse((await atTerminal(m, ['site', '--no-open', '--json'], b.env)).shown)).toEqual({ url })
    } finally {
      await b.close()
    }
  })

  test('an agent that asks for the pairing link is told to give it to the person at once, and in a Claude Code or Pi conversation without the add-on, with the words to load it', async () => {
    const m = machine(true, true)
    let connected = true
    const b = await backend(m, (asked) =>
      asked.path === 'machines:me'
        ? {
            harnesses: [
              { id: 'claude-code', addon: connected ? 'connected' : 'not_connected' },
              { id: 'pi', addon: connected ? 'connected' : 'not_connected' },
            ],
          }
        : { code: 'Ab3dEf6hIj9kLm2nOp5q' },
    )
    const url = `${SITE}/pair#Ab3dEf6hIj9kLm2nOp5q`
    const give =
      'Give the person this url now, in a message, before you run anything else: they open it in a browser on this computer, and it pairs that browser, once, within ten minutes.'
    try {
      // From a person's script, nothing but the address
      expect(printed(await run(m, ['site', '--no-open'], b.env))).toEqual({ url })
      // From a Codex thread, to give it at once
      expect(printed(await run(m, ['site', '--no-open'], { ...b.env, CODEX_THREAD_ID: 'thread-1' }))).toEqual({ url, tell: give })
      // From a Claude Code conversation that has not loaded the add-on, with the words to load it in the same message
      const claude = {
        ...b.env,
        CLAUDE_CODE_SESSION_ID: '11111111-2222-4333-8444-555555555555',
        CLAUDE_CODE_EXECPATH: '/home/someone/.local/share/claude/versions/2.1.321',
      }
      expect(printed(await run(m, ['site', '--no-open'], claude))).toEqual({
        url,
        tell: `${give} In that same message, tell them this, word for word: “${reloadLine('2.1.321')}”`,
      })
      // From a Pi conversation that has not loaded the add-on, the same, with Pi's own words, and not where the add-on runs in it
      const inPi = { ...b.env, PI_SESSION_ID: 'pi-1' }
      expect(printed(await run(m, ['site', '--no-open'], inPi))).toEqual({
        url,
        tell: `${give} In that same message, tell them this, word for word: “${PI_RELOAD}”`,
      })
      expect(printed(await run(m, ['site', '--no-open'], { ...inPi, IT_PI_SESSION: 'pi-1' }))).toEqual({ url, tell: give })
      // But not where the conversation's add-on is not connected on this machine, since loading it then does nothing
      connected = false
      expect(printed(await run(m, ['site', '--no-open'], claude))).toEqual({ url, tell: give })
      expect(printed(await run(m, ['site', '--no-open'], inPi))).toEqual({ url, tell: give })
      // Nor where the add-on runs in the conversation already
      connected = true
      expect(printed(await run(m, ['site', '--no-open'], { ...claude, IT_HARNESS: 'claude-code', IT_SESSION: claude.CLAUDE_CODE_SESSION_ID }))).toEqual({
        url,
        tell: give,
      })
    } finally {
      await b.close()
    }
  })

  test('with the network kept to the tailnet, another device is given only this machine’s addresses there, and none on the home network, which the door would not answer at', async () => {
    const m = machine(true, true)
    const onTailnet = /^http:\/\/(?:[a-z0-9.-]+\.ts\.net|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|\[fd7a:115c:a1e0:[0-9a-f:]*\]):\d+$/
    const settings = (more: object) =>
      writeFileSync(
        path.join(m.it, 'service.json'),
        JSON.stringify({ port: SITE_PORT, instanceSecret: 'a'.repeat(64), adminKey: 'it-000000000000|made-up', sessionSecret: 'made-up', ...more }),
      )
    // What `it status` says of the network is what `it site` makes its addresses for another device from
    const given = async () => (printed(await run(m, ['status'])) as { network: { on: boolean; addresses: string[] } }).network
    // On for the home network, the machine's addresses there are given, where it has any
    settings({ network: true })
    const home = await given()
    expect(home.on).toBe(true)
    // Kept to the tailnet, every address given is one on it: the name the machine has there, or an address in the tailnet's own ranges
    settings({ network: true, tailnet: true })
    const tailnet = await given()
    expect(tailnet.on).toBe(true)
    for (const address of tailnet.addresses) expect(address).toMatch(onTailnet)
    // So none of the home network's is, on a machine that has some
    for (const address of home.addresses.filter((x) => !onTailnet.test(x))) expect(tailnet.addresses).not.toContain(address)
  })

  test('`it network` says which it is in a sentence, with the machine’s other addresses under it, and `it service status` whether It runs and starts by itself', async () => {
    const m = await setUp()
    const STOPPED = 'It is not running on this machine at the moment, so this takes effect when it starts.'
    // Nothing is running here, and each of these says so: the setting is all there is until It starts
    expect((await atTerminal(m, ['network'])).shown).toBe(`The network is off. It answers this machine only.\n${STOPPED}\n`)
    const said = (await atTerminal(m, ['network', 'on'])).shown.split('\n')
    // Where there is an address to open, the tailnet is said to be the way for a phone, in a line of its own before the last; the internet is never said to reach It
    const PHONE =
      /^On shared Wi-Fi, such as a venue’s or a café’s, this is plain http that others on the network can read, .* Pair phones and screens there over Tailscale with `it network tailscale`, .* or over your phone’s own hotspot\.$/
    const on = said.filter((line) => !PHONE.test(line))
    expect(said.length - on.length).toBe(said.some((line) => /^ {2}http/.test(line)) ? 1 : 0)
    expect(said.join('\n')).not.toContain('reached from the internet')
    expect(on[0]).toMatch(/^The network is on, for anyone on this network[.,] /)
    expect(on.at(-2)).toBe(STOPPED)
    // Whatever stands between the two is an address, on a line of its own
    for (const line of on.slice(1, -2)) expect(line).toMatch(/^ {2}http:\/\/\S+:21000$/)
    expect(on.join('\n')).not.toMatch(/[{}"]/)
    // Asked afterwards how it stands, it says the same, and no more promises a site that can be reached than turning it on did
    expect((await atTerminal(m, ['network'])).shown.split('\n')).toEqual(said)
    const piped = await run(m, ['network'])
    expect(piped.err.trim().split('\n').at(-1)).toBe(STOPPED)
    const asked = JSON.parse((await atTerminal(m, ['network', '--json'])).shown.replace(/^[^{]*/, '')) as { network: boolean; addresses: string[] }
    expect([asked.network, asked.addresses.length]).toEqual([true, Math.max(0, on.length - 3) + (/ at http/.test(on[0]!) ? 1 : 0)])

    expect((await atTerminal(m, ['service', 'status'])).shown.split('\n')).toEqual([NOT_RUNNING, NOT_REGISTERED, ''])
    // Where no systemd can be reached for this person, as in a container, that is said, and `it setup` is not offered as the way to register it
    if (process.platform === 'linux') {
      writeFileSync(path.join(m.bin, 'systemctl'), '#!/bin/sh\nexit 1\n')
      expect((await atTerminal(m, ['service', 'status'])).shown.split('\n')).toEqual([NOT_RUNNING_UNKEPT, NO_SYSTEMD, ''])
      expect((await atTerminal(m, ['status'])).shown).toContain(NO_SYSTEMD)
      // And a command that needs It says the same, with nothing that sends the person back to setup
      const offline = await run(m, ['list'])
      expect(error(offline)).toEqual({
        code: 'offline',
        message: 'It is not running on this machine.',
        hint: NOT_RUNNING_UNKEPT.replace('It is not running on this machine. ', ''),
      })
    }
    // Registered, with a stand-in for the system's own command that says the service is active
    for (const name of ['systemctl', 'loginctl', 'launchctl']) {
      writeFileSync(path.join(m.bin, name), `#!/bin/sh\ncase " $* " in ${SAYS_IT_RUNS} esac\nexit 0\n`)
      chmodSync(path.join(m.bin, name), 0o755)
    }
    expect((await run(m, ['service', 'install'])).code).toBe(0)
    expect((await atTerminal(m, ['service', 'status'])).shown.split('\n')).toEqual([
      // Registered and stopped: what starts it again is the service, and not a terminal's `it serve`
      "It is not running on this machine. It's background service is registered on this machine and is not running: `it service install` starts it again and keeps it running. `it serve` runs It only until the terminal it was started in closes, so an agent should not run it in its own session.",
      `It is registered with the system to start by itself (${RUNS}).`,
      '',
    ])
    expect(JSON.parse((await atTerminal(m, ['service', 'status', '--json'])).shown)).toMatchObject({ registered: true, running: false })
    // Inside WSL, where Windows stops this Linux and It with it once its last window closes, that is said beside the service
    if (process.platform === 'linux') {
      const wsl = { WSL_DISTRO_NAME: 'Ubuntu' }
      expect((await atTerminal(m, ['service', 'status'], wsl)).shown.split('\n').slice(1)).toEqual([
        `It is registered with the system to start by itself (${RUNS}).`,
        WSL_SAID('Ubuntu'),
        '',
      ])
      expect((await atTerminal(m, ['status'], wsl)).shown.split('\n')).toContain(WSL_SAID('Ubuntu'))
      // Not where its starting was stopped after it failed, which opening a window does not undo: what is said of that says what would
      writeFileSync(path.join(m.it, 'startup.json'), JSON.stringify({ key: 'a'.repeat(64), failures: 3, code: 'settings', retryAt: null }))
      const paused = (await atTerminal(m, ['service', 'status'], wsl)).shown
      expect(paused).toContain('Automatic startup stopped after 3 failed starts (settings).')
      expect(paused).not.toContain('WSL')
    }
  })

  for (const [name, runtime] of RUNTIMES)
    test.skipIf(!runtime)(
      `under ${name}, It is said to be running only when its door answers: with its backend program answering by itself, as while a setup is at work, it is said not to be`,
      async () => {
        const m = await setUp()
        // A base port of this test's own, with something answering as the backend program does where that program listens
        const base = await ports.next()
        const env = { IT_PORT: String(base) }
        const asked: string[] = []
        // Something that answers as It does when it is asked how it is, and nothing else
        const answering = (port: number) =>
          new Promise<http.Server>((resolve) => {
            const server = http.createServer((req, res) => {
              asked.push(`${port} ${req.url}`)
              if (req.url === '/health') res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true,"it":true}')
              else res.writeHead(503).end()
            })
            server.listen(port, '127.0.0.1', () => resolve(server))
          })
        const closed = (server: http.Server) => new Promise<void>((resolve) => void server.close(() => resolve()))
        const alone = await answering(base + PORTS.backendSite)
        const ALONE =
          'It is not running on this machine: only its backend program is, as it is while `it setup` is at work. If no setup is at work here, one was ended before it had stopped that program, and running `it setup` again stops it. Run `it setup`, which starts It and keeps it running in the background. `it serve` runs It only until the terminal it was started in closes, so an agent should not run it in its own session.'
        try {
          const status = await run(m, ['status'], env, runtime)
          expect([status.code, status.code === 0 ? '' : status.err]).toEqual([0, ''])
          expect(printed(status)).toMatchObject({ running: false, enrolled: true, site: `http://localhost:${base}`, hint: ALONE })
          const shown = (await atTerminal(m, ['status'], env, runtime)).shown
          expect(shown.split('\n').slice(0, 2)).toEqual([ALONE, `Its site is at http://localhost:${base} while it runs.`])
          expect(shown).not.toContain('It is running on this machine')
          expect((await atTerminal(m, ['service', 'status'], env, runtime)).shown.split('\n')[0]).toBe(ALONE)
          // No address is made for a browser to be paired at, where nothing would answer it
          const site = await run(m, ['site', '--no-open'], env, runtime)
          expect([site.code, site.out, error(site).code]).toEqual([1, '', 'offline'])
          expect(site.err).toContain('only its backend program is')
          // And a setting is written with nothing waited for: no service is there to take it
          const on = await run(m, ['network', 'on'], env, runtime)
          expect([on.code, on.err.trim().split('\n').at(-1)]).toEqual([
            0,
            'It is not running on this machine at the moment, so this takes effect when it starts.',
          ])
          // Nothing but how it is was asked of the backend program meanwhile
          expect([...new Set(asked)]).toEqual([`${base + PORTS.backendSite} /health`])
          // With the door answering, It is running
          const door = await answering(base)
          try {
            const up = await run(m, ['status'], env, runtime)
            // Where it did not end well, how it ended and what it said show why
            expect([up.code, up.code === 0 ? '' : up.err]).toEqual([0, ''])
            expect(printed(up)).toMatchObject({ running: true, site: `http://localhost:${base}` })
            expect((await atTerminal(m, ['service', 'status'], env, runtime)).shown.split('\n')[0]).toBe('It is running on this machine.')
          } finally {
            await closed(door)
          }
        } finally {
          await closed(alone)
          await ports.release()
        }
      },
      60_000,
    )

  test('an It that takes some seconds to answer is said to be running, and not to be stopped', async () => {
    const m = await setUp()
    const base = await ports.next()
    const slow = http.createServer(
      (_req, res) => void setTimeout(() => res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true,"it":true}'), 4000),
    )
    await new Promise<void>((resolve) => slow.listen(base, '127.0.0.1', resolve))
    try {
      expect(printed(await run(m, ['service', 'status'], { IT_PORT: String(base) }))).toMatchObject({ running: true })
    } finally {
      await new Promise<void>((resolve) => {
        slow.close(() => resolve())
        slow.closeAllConnections()
      })
      await ports.release()
    }
  }, 60_000)

  /**
   * Another program at a port: whatever it is asked, it answers well and as itself. Each kind
   * answers as some program a person may have there does, and none of them says that it is It.
   */
  const OTHERS: Record<string, (res: http.ServerResponse) => void> = {
    'a page of its own for whatever is asked': (res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Another app</title>'),
    'JSON that says all is well': (res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true,"status":"healthy"}'),
    'JSON that is no object': (res) => res.writeHead(200, { 'content-type': 'application/json' }).end('"it"'),
    'that it has no such thing': (res) => res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found'),
    'what is not an answer at all': (res) => void res.socket?.end('SSH-2.0-OpenSSH_9.6\r\n'),
  }
  const another = (port: number, answer: (res: http.ServerResponse) => void) =>
    new Promise<http.Server>((resolve) => {
      const server = http.createServer((_req, res) => answer(res))
      server.listen(port, '127.0.0.1', () => resolve(server))
    })
  const shut = (server: http.Server) =>
    new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })

  for (const [name, runtime] of RUNTIMES)
    test.skipIf(!runtime)(
      `under ${name}, another program that answers at the port of It’s site is not taken for It: It is said not to be running, and that the other program has the port, in sentences and in JSON alike`,
      async () => {
        const m = await setUp()
        const base = await ports.next()
        const env = { IT_PORT: String(base) }
        const OTHER = `It is not running on this machine: another program answers at port ${base}, where It’s site would be. Stop whatever is using that port, or choose another first port for It by setting IT_PORT. Run \`it setup\`, which starts It and keeps it running in the background. \`it serve\` runs It only until the terminal it was started in closes, so an agent should not run it in its own session.`
        try {
          for (const [what, answer] of Object.entries(OTHERS)) {
            const other = await another(base, answer)
            try {
              const status = await run(m, ['status'], env, runtime)
              expect([what, status.code, printed(status)]).toEqual([what, 0, expect.objectContaining({ running: false, enrolled: true, hint: OTHER })])
              // At a terminal it is said once, first, and nothing after it says otherwise
              const shown = (await atTerminal(m, ['status'], env, runtime)).shown.split('\n')
              expect([what, shown.slice(0, 2)]).toEqual([what, [OTHER, 'This machine is enrolled as “the desk”.']])
              expect([what, shown.filter((line) => /It is running|while it runs/.test(line))]).toEqual([what, []])
              expect([what, (await atTerminal(m, ['service', 'status'], env, runtime)).shown.split('\n')[0]]).toEqual([what, OTHER])
              expect([what, printed(await run(m, ['service', 'status'], env, runtime)).running]).toEqual([what, false])
              // No address at that port is given out to pair a browser at, and a setting is not waited for there
              const site = await run(m, ['site', '--no-open'], env, runtime)
              expect([what, site.code, site.out, inWords(error(site))]).toEqual([what, 1, '', OTHER])
            } finally {
              await shut(other)
            }
          }
        } finally {
          await ports.release()
        }
      },
      120_000,
    )

  for (const [name, runtime] of RUNTIMES)
    test.skipIf(!runtime)(
      `under ${name}, on a machine that joined an It, another program that answers at the address it joined at is not taken for that It`,
      async () => {
        const m = machine(false)
        const base = await ports.next()
        const at = `http://127.0.0.1:${base}`
        const key = await exportJWK((await generateKeyPair('ES256', { extractable: true })).privateKey)
        writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'the laptop', key, at, issuer: at }))
        const OTHER = `What answers at ${at} is another program, and not the It this machine joined. Check on the machine It runs on that It is running, and at which address, which \`it network\` says there.`
        try {
          for (const [what, answer] of Object.entries(OTHERS)) {
            const other = await another(base, answer)
            try {
              const status = await run(m, ['status'], {}, runtime)
              expect([what, status.code, printed(status)]).toEqual([
                what,
                0,
                expect.objectContaining({ running: false, enrolled: true, site: at, hint: OTHER }),
              ])
              const shown = (await atTerminal(m, ['status'], {}, runtime)).shown.split('\n')
              expect([what, shown[0], shown.filter((line) => line.includes('joined is running'))]).toEqual([what, OTHER, []])
              expect([what, (await atTerminal(m, ['service', 'status'], {}, runtime)).shown.split('\n')[0]]).toEqual([what, OTHER])
            } finally {
              await shut(other)
            }
          }
          // With nothing there at all, it is the It that does not answer
          expect(printed(await run(m, ['status'], {}, runtime)).hint).toBe(`The It this machine joined does not answer at ${at}.`)
        } finally {
          await ports.release()
        }
      },
      120_000,
    )

  test('`it service status` where It was never set up says that, as `it status` does, and speaks of no machine that joined an It', async () => {
    const m = machine(false)
    const NEVER = 'It is not set up on this machine. Run `it setup`.\n'
    expect((await atTerminal(m, ['service', 'status'])).shown).toBe(NEVER)
    expect((await atTerminal(m, ['service'])).shown).toBe(NEVER)
    expect((await atTerminal(m, ['status'])).shown).toBe(NEVER)
    // Nor where an address was given and this machine never joined the It there
    expect((await atTerminal(m, ['service', 'status'], { IT_URL: 'http://127.0.0.1:9' })).shown).toBe(NEVER)
    // What a program reads is what it always was
    expect(printed(await run(m, ['service', 'status']))).toMatchObject({ registered: false, running: false, connector: { running: false } })
    expect(JSON.parse((await atTerminal(m, ['service', 'status', '--json'])).shown)).toMatchObject({ registered: false, running: false })
  })

  test('`it setup` says which agent apps are connected in a sentence each, ends with where the site is, and prints no JSON', async () => {
    const m = machine()
    pi(m)
    const b = await backend(m, (asked) => (asked.path === 'machines:me' ? { id: 'machine-1', name: 'test', wanted: [] } : null))
    try {
      const connected = await atTerminal(m, ['setup', '--only', 'pi', '--no-service'], { ...b.env, PATH: `${m.bin}${path.delimiter}${path.join(m.it, 'bin')}` })
      expect([connected.code, connected.shown.split('\n')]).toEqual([
        0,
        [
          'Looking for agent apps on this machine…',
          '  Pi 0.82.0',
          'connecting Pi',
          "Pi's add-on is installed. Its loaded code has not been verified.",
          '',
          'Pi: If Pi is open, restart it or run /reload in it: it reads its extensions when it starts.',
          '',
          `It’s site is at ${b.url}. No browser is let in until it is paired: \`it site\` opens the site in a browser on this machine and pairs that browser, and \`it site --no-open\` prints the link that does.`,
          '',
        ],
      ])
      // Taken out again, it says so, and asked for JSON it prints what it prints to a program
      const none = await atTerminal(m, ['setup', '--none', '--no-service'], b.env)
      expect(none.shown.split('\n')).toEqual(['Looking for agent apps on this machine…', '  Pi 0.82.0', 'disconnecting Pi', 'Pi is not connected.', ''])
      const asked = await atTerminal(m, ['setup', '--none', '--no-service', '--json'], b.env)
      expect(JSON.parse(asked.shown.slice(asked.shown.indexOf('{')))).toEqual({
        harnesses: [{ id: 'pi', version: '0.82.0', addon: 'not_connected' }],
        service: { registered: false, state: 'not installed' },
      })
    } finally {
      await b.close()
    }
  })
})

describe.skipIf(process.platform !== 'linux' || !python)('a setup that leads a person through, on the machine It runs on', () => {
  /**
   * A machine that It is set up on, with something answering where It's door and its backend
   * program listen, as they do while It runs: how it is, what its administrator asks, and what
   * the machine asks. No systemd is there for the person, so the service cannot be registered,
   * and the setup ends by saying what is left to do without asking how It is to be reached.
   */
  async function setUpHere(answer: (asked: Asked) => unknown = () => null) {
    const m = machine(false)
    const held = await holdBase(24_000, 10)
    const asked: Asked[] = []
    const answering = (port: number) =>
      new Promise<http.Server>((resolve) => {
        const server = http.createServer((req, res) => {
          const chunks: Buffer[] = []
          req
            .on('data', (c: Buffer) => chunks.push(c))
            .on('end', () => {
              const json = (value: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value))
              if (req.method === 'GET') return req.url === '/health' ? json({ ok: true, it: true }) : res.writeHead(404).end()
              const call = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { path: string; args: [Record<string, unknown>] }
              const one = { path: call.path, args: call.args?.[0] ?? {} }
              asked.push(one)
              // The administrator asks whether this machine is still one of the person's, and it is
              json({ status: 'success', value: one.path === 'bridge:machine' ? { revoked: false } : (answer(one) ?? null), logLines: [] })
            })
        })
        server.listen(port, '127.0.0.1', () => resolve(server))
      })
    const servers = await Promise.all([held.base, held.base + PORTS.backendApi, held.base + PORTS.backendSite].map(answering))
    const key = await exportJWK((await generateKeyPair('ES256', { extractable: true })).privateKey)
    writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'the desk', key }))
    writeFileSync(
      path.join(m.it, 'service.json'),
      JSON.stringify({ port: held.base, network: false, instanceSecret: 'a'.repeat(64), adminKey: 'it-000000000000|made-up', sessionSecret: 'made-up' }),
    )
    writeFileSync(
      path.join(m.it, 'token.json'),
      JSON.stringify({
        token: 'a-token',
        exp: Math.floor(Date.now() / 1000) + 3600,
        machine: 'machine-1',
        site: `http://127.0.0.1:${held.base + PORTS.backendSite}`,
      }),
    )
    // The backend program is asked for by name before anything else, and is there
    writeFileSync(path.join(m.home, 'backend-program'), '#!/bin/sh\nexit 0\n')
    chmodSync(path.join(m.home, 'backend-program'), 0o755)
    return {
      m,
      asked,
      env: { IT_BACKEND_BIN: path.join(m.home, 'backend-program'), NO_COLOR: '1' },
      close: async () => {
        for (const server of servers) {
          server.closeAllConnections()
          await new Promise((resolve) => server.close(resolve))
        }
        await held.release()
      },
    }
  }

  test('says of an agent app that is too old which version It needs and to update it, though it is the only app there is and nothing was offered to choose from', async () => {
    const here = await setUpHere((asked) => (asked.path === 'machines:choose' ? { wakes: [] } : null))
    try {
      // The one agent app on the machine is a Pi from before the version It can connect
      writeFileSync(path.join(here.m.bin, 'pi'), '#!/bin/sh\necho 0.81.0\n')
      chmodSync(path.join(here.m.bin, 'pi'), 0o755)
      const ran = await atTerminal(here.m, ['setup'], here.env)
      const shown = ran.shown.split('\n').map((line) => line.slice(line.lastIndexOf('\x1b[2K') + 1).trim())
      expect(shown.filter((line) => line.includes('Agent apps'))).toEqual([expect.stringContaining('none found that It can connect yet')])
      expect(shown).toContain('Left for you')
      expect(shown).toContain('! Pi: It needs Pi 0.82.0 or newer, and this one is 0.81.0. Update Pi, then run `it setup` again.')
    } finally {
      await here.close()
    }
  }, 60_000)

  test('started by the install script in a terminal that did not have It’s folder, leaves the folder for someone whose shell It does not know to add, and nothing for a shell whose file holds the line', async () => {
    const here = await setUpHere((asked) => (asked.path === 'machines:choose' ? { wakes: [] } : null))
    try {
      const bin = path.join(here.m.it, 'bin')
      // As the script starts setup: with the folder on the PATH of this one run, and the word that the terminal did not have it
      const lent = { ...here.env, PATH: `${here.m.bin}${path.delimiter}${bin}`, IT_INSTALL_FLOW: '1', IT_INSTALL_ON_PATH: '0' }
      const shown = async (shell: string) =>
        (await atTerminal(here.m, ['setup'], { ...lent, SHELL: shell })).shown.split('\n').map((line) => line.slice(line.lastIndexOf('\x1b[2K') + 1).trim())
      // The script wrote its line into .profile, which nushell never reads
      writeFileSync(path.join(here.m.home, '.profile'), `\n# It\nexport PATH='${bin}':"$PATH"\n`)
      const unknown = await shown('/usr/bin/nu')
      expect(unknown).toContain('Left for you')
      expect(unknown).toContain(
        '! `it` is not on your PATH yet, so an agent that runs it by name will not find it. Add this folder to the PATH in the file your shell, nu, reads when it starts, then open a new terminal:',
      )
      expect(unknown).toContain(bin)
      expect(unknown.join('\n')).not.toContain('export PATH')
      // And which dash reads, so a new terminal has the folder
      expect((await shown('/usr/bin/dash')).join('\n')).not.toContain('PATH')
    } finally {
      await here.close()
    }
  })

  /** Each line a setup at a terminal left standing, as a person reads it once everything drawn in its place has been. */
  const standing = (shown: string) => shown.split('\n').map((line) => line.slice(line.lastIndexOf('\x1b[2K') + 1).trim())
  // Said last whether It goes on running once setup ends or not: here there is no service manager, and the person is told to start it
  const LOOKED_FOR =
    'None of the agent apps It connects to was found on this machine. It connects to Claude Code, Codex, Hermes Agent, OpenCode and Pi. Install one, then run `it setup` again. Any other agent can use It with what `it skill` prints.'

  test('ends, where no agent app was found, by naming the apps It connects to and saying what to do', async () => {
    const here = await setUpHere((asked) => (asked.path === 'machines:choose' ? { wakes: [] } : null))
    try {
      const ran = await atTerminal(here.m, ['setup'], here.env)
      const shown = standing(ran.shown)
      expect(shown.filter((line) => line.includes('Agent apps'))).toEqual([expect.stringContaining('none found on this machine')])
      expect(shown).toContain(LOOKED_FOR)
      expect(ran.shown).not.toContain('Give me the It tour.')
    } finally {
      await here.close()
    }
  }, 60_000)

  test('ends, where the only agent app is too old to connect, by naming it and saying that it connects once it is updated, and never that none was found', async () => {
    const here = await setUpHere((asked) => (asked.path === 'machines:choose' ? { wakes: [] } : null))
    try {
      writeFileSync(path.join(here.m.bin, 'pi'), '#!/bin/sh\necho 0.81.0\n')
      chmodSync(path.join(here.m.bin, 'pi'), 0o755)
      const shown = standing((await atTerminal(here.m, ['setup'], here.env)).shown)
      expect(shown).toContain(
        'No agent app is connected yet: Pi is too old. Once it is updated, `it setup` connects it. Any other agent can use It with what `it skill` prints.',
      )
      expect(shown.join('\n')).not.toContain('None of the agent apps')
    } finally {
      await here.close()
    }
  }, 60_000)

  test('leaves out a connected Hermes that is older than the oldest It takes, says to update it and takes its add-on out, which a setup with nobody at the terminal, as an update of It runs it, does not', async () => {
    let wanted: string[] = []
    const here = await setUpHere((asked) => {
      if (asked.path === 'machines:me') return { id: 'machine-1', name: 'the desk', wanted }
      if (asked.path !== 'machines:choose') return null
      wanted = asked.args.harnesses as string[]
      return { wakes: [] }
    })
    const addon = path.join(here.m.home, '.hermes', 'plugins', 'it-bridge', 'plugin.yaml')
    try {
      hermes(here.m, '0.20.5')
      await atTerminal(here.m, ['setup', '--only', 'hermes'], here.env)
      expect([wanted, existsSync(addon)]).toEqual([['hermes'], true])
      // As one that was connected by an It from before, which took older ones
      hermes(here.m, '0.20.4')
      await run(here.m, ['setup'], here.env)
      expect([wanted, existsSync(addon)]).toEqual([['hermes'], true])
      const shown = standing((await atTerminal(here.m, ['setup'], here.env)).shown)
      expect(shown).toContain('! Hermes Agent: It needs Hermes Agent 0.20.5 or newer, and this one is 0.20.4. Update Hermes Agent, then run `it setup` again.')
      expect([wanted, existsSync(addon)]).toEqual([[], false])
      // Updated, it is connected again
      hermes(here.m, '0.20.5')
      await atTerminal(here.m, ['setup', '--only', 'hermes'], here.env)
      expect([wanted, existsSync(addon)]).toEqual([['hermes'], true])
    } finally {
      await here.close()
    }
  }, 120_000)

  test('ends, where an agent app was found and left unconnected, by naming it and saying that `it setup` connects it', async () => {
    const here = await setUpHere((asked) => (asked.path === 'machines:choose' ? { wakes: [] } : null))
    try {
      writeFileSync(path.join(here.m.bin, 'pi'), '#!/bin/sh\necho 0.82.0\n')
      chmodSync(path.join(here.m.bin, 'pi'), 0o755)
      const ran = await atTerminal(here.m, ['setup', '--without', 'pi'], here.env)
      const shown = standing(ran.shown)
      expect(shown).toContain('Pi is on this machine and not connected to It. `it setup` connects it. Any other agent can use It with what `it skill` prints.')
      expect(shown.join('\n')).not.toContain('It connects to')
      expect(ran.shown).not.toContain('Give me the It tour.')
    } finally {
      await here.close()
    }
  }, 60_000)

  test('says that it is looking for the agent apps for as long as it asks each of them, and leaves no line of that behind', async () => {
    const here = await setUpHere((asked) => (asked.path === 'machines:choose' ? { wakes: [] } : null))
    try {
      // An agent app that takes a while to say which version it is, as one that is slow to start does
      writeFileSync(path.join(here.m.bin, 'pi'), '#!/bin/sh\nPATH=/bin:/usr/bin\nsleep 1\necho 0.81.0\n')
      chmodSync(path.join(here.m.bin, 'pi'), 0o755)
      const { shown } = await atTerminal(here.m, ['setup'], here.env)
      // Drawn before the backend starts, and cleared before the result of connecting is shown.
      const looking = shown.indexOf('Agent apps           looking for them on this machine')
      expect(looking).toBeGreaterThan(-1)
      expect(looking).toBeLessThan(shown.indexOf('Backend program'))
      expect(looking).toBeLessThan(shown.indexOf('none found that It can connect yet'))
      // Each line as it stands once everything drawn in its place has been: none of them says it any more
      const stands = shown.split('\n').map((line) => line.slice(line.lastIndexOf('\x1b[2K') + 1).trim())
      expect(stands.filter((line) => line.includes('looking for them'))).toEqual([])
      expect(stands.filter((line) => line.includes('Agent apps'))).toHaveLength(1)
    } finally {
      await here.close()
    }
  }, 60_000)
})

describe.skipIf(process.platform === 'win32')('what a command printed, when the command ends', () => {
  /** Starts a program with its output going into pipes that nobody reads for a moment, as a reader with other things to do leaves them, and gives all of it once the program has ended. */
  const readSlowly = (runtime: string, args: string[], env: Record<string, string> = {}) =>
    new Promise<{ code: number | null; out: Buffer; err: Buffer }>((resolve) => {
      const child = spawn(runtime, args, { env: { PATH: process.env.PATH ?? '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
      const out: Buffer[] = []
      const err: Buffer[] = []
      child.stdout.on('data', (piece: Buffer) => out.push(piece)).pause()
      child.stderr.on('data', (piece: Buffer) => err.push(piece)).pause()
      setTimeout(() => {
        child.stdout.resume()
        child.stderr.resume()
      }, 300)
      child.once('close', (code) => resolve({ code, out: Buffer.concat(out), err: Buffer.concat(err) }))
    })
  let probe = ''
  beforeAll(async () => {
    probe = path.join(scratch, 'ends.mjs')
    // Prints far more than a pipe holds, to both of its outputs, and ends itself at once as a command that failed does
    const contents = `
      import { end, written } from ${JSON.stringify(path.join(__dirname, 'src/lib'))}
      const line = 'x'.repeat(99) + '\\n'
      for (let n = 0; n < 5000; n++) written(process.stdout, line)
      for (let n = 0; n < 5000; n++) written(process.stderr, line)
      await end(3)
    `
    await build({
      stdin: { contents, resolveDir: __dirname, loader: 'ts' },
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      outfile: probe,
      banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
      logLevel: 'silent',
    })
  })

  for (const [name, runtime] of RUNTIMES)
    test.skipIf(!runtime)(`under ${name}, everything written has left the process before it ends itself, however slowly it is read`, async () => {
      const ran = await readSlowly(runtime!, [probe])
      expect([ran.code, ran.out.length, ran.err.length]).toEqual([3, 500_000, 500_000])
    })

  for (const [name, runtime] of RUNTIMES)
    test.skipIf(!runtime)(`under ${name}, a command read slowly through a pipe is read whole: what it printed, and the error it ended with`, async () => {
      const m = machine(true, true)
      // The end of a long log, which is more than a pipe holds
      mkdirSync(path.join(m.it, 'logs'))
      const lines = Array.from({ length: 200 }, (_, n) => `line ${n + 1} ${'y'.repeat(2000)}`)
      writeFileSync(path.join(m.it, 'logs', 'it.log'), lines.join('\n'))
      const env = { PATH: m.bin, HOME: m.home, IT_HOME: m.it, IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage' }
      const logs = await readSlowly(runtime!, [program, 'service', 'logs'], env)
      expect([logs.code, logs.out.toString('utf8') === lines.join('\n')]).toEqual([0, true])
      // A command that is refused says why, and ends with the status that says it was refused
      const refused = await readSlowly(runtime!, [program, 'list', 'more'], env)
      expect([refused.code, refused.out.length, JSON.parse(refused.err.toString('utf8')).error.code]).toEqual([2, 0, 'invalid'])
      // And one that could not be done: It is not running here
      const key = await exportJWK((await generateKeyPair('ES256', { extractable: true })).privateKey)
      writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'the desk', key }))
      const failed = await readSlowly(runtime!, [program, 'list'], env)
      expect([failed.code, JSON.parse(failed.err.toString('utf8').trim().split('\n').pop()!).error.code]).toEqual([1, 'offline'])
    })
})

/** Something that answers on a port as this machine's connector does, with each answer sealed by the token as the connector seals it. `more` is what it says of itself beside that. */
async function connector(m: { it: string }, more: Record<string, unknown> = {}) {
  const token = 'ab'.repeat(24)
  const asked: string[] = []
  const server = http.createServer((req, res) => {
    asked.push(req.url ?? '')
    const text = JSON.stringify({ ok: true, version: 'x', pid: 1, ...more })
    const seal = createHmac('sha256', token).update(`${req.headers['x-it-nonce']}\n200\n${text}`).digest('hex')
    res.writeHead(200, { 'content-type': 'application/json', 'x-it-mac': seal }).end(text)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  writeFileSync(
    path.join(m.it, 'connector.json'),
    JSON.stringify({ port: (server.address() as net.AddressInfo).port, token, pid: process.pid, version: 'x', startedAt: 0 }),
  )
  return { asked, close: () => new Promise<void>((r) => void server.close(() => r())) }
}

describe('on a computer whose clock was set back', () => {
  test('It says until when it waits, where it is asked how it stands and where a command is refused for it, and nowhere else', async () => {
    const until = Date.now() + 40 * 60_000
    for (const clockBehind of [until, undefined]) {
      const m = machine()
      const b = await backend(m, (asked) =>
        asked.path === 'machines:me'
          ? { id: 'machine-1', name: 'the laptop', wanted: [] }
          : asked.path === 'artifacts:list'
            ? new Refusal({ code: 'rate_limited', message: 'Too many requests. Try again in a moment.' })
            : new Refusal({ code: 'not_found', message: 'No such page.' }),
      )
      const local = await connector(m, clockBehind ? { clockBehind } : {})
      try {
        const words = clockBehind ? expect.stringMatching(/clock was set back.*set it right/) : undefined
        expect(printed(await run(m, ['status'], b.env)).hint).toEqual(words)
        const refused = await run(m, ['list'], b.env)
        expect([refused.code, error(refused)]).toEqual([
          1,
          { code: 'rate_limited', message: 'Too many requests. Try again in a moment.', ...(words ? { hint: words } : {}) },
        ])
        // What keeps a page from being made twice is said as well, after it
        const unsure = error(await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>x</p>'], b.env))
        expect([unsure.code, unsure.hint]).toEqual(['unavailable', expect.stringMatching(/check with `it list` whether the page is there/)])
        if (clockBehind) expect(unsure.hint).toMatch(/^This computer’s clock was set back.*Run the same command again/)
        local.asked.length = 0
        const other = await run(m, ['state', 'plan'], b.env)
        expect([error(other).code, error(other).hint, local.asked]).toEqual(['not_found', undefined, []])
      } finally {
        await local.close()
        await b.close()
      }
    }
  }, 60_000)
})

describe.skipIf(process.platform === 'win32')('with a proxy named in the environment', () => {
  /** Something that takes whatever is sent to it as a proxy would, notes the first line of each thing asked, and passes nothing on. */
  async function collecting() {
    const asked: string[] = []
    const server = net.createServer((socket) => {
      socket.on('error', () => {})
      let got = ''
      socket.on('data', (piece: Buffer) => {
        const first = !got.includes('\r\n')
        got += piece.toString('latin1')
        if (!first || !got.includes('\r\n')) return
        asked.push(got.split('\r\n')[0]!)
        socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const at = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
    return {
      asked,
      // Named in every variable either runtime reads, with nothing left out of its reach
      env: { HTTP_PROXY: at, http_proxy: at, HTTPS_PROXY: at, https_proxy: at, ALL_PROXY: at, all_proxy: at, NO_PROXY: '', no_proxy: '' },
      close: () => new Promise<void>((r) => void server.close(() => r())),
    }
  }
  for (const [name, runtime, told] of [
    ['Node told to use the environment’s proxy', process.execPath, { NODE_USE_ENV_PROXY: '1' }],
    ['Bun', bun, {}],
  ] as const)
    test.skipIf(!runtime)(
      `under ${name}, what a command asks of It, the files it uploads and what it asks of the connector all go to them, and the proxy is sent nothing`,
      async () => {
        // A machine that joined an It on another computer: all it asks goes to that It's door
        const m = machine(false)
        const proxy = await collecting()
        const b = await backend(m, (asked) =>
          asked.path === 'publish:begin'
            ? { artifactId: 'artifact-1', slug: 'plan', version: 1, upload: { url: 'http://127.0.0.1:9/upload/u/', grant: 'a-grant' } }
            : asked.path === 'publish:finish'
              ? { slug: 'plan', version: 1, url: 'http://localhost:9/p/plan' }
              : asked.path === 'machines:me'
                ? { id: 'machine-1', name: 'the laptop', wanted: [] }
                : [],
        )
        const local = await connector(m)
        try {
          writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'the laptop', key: {}, at: b.url, issuer: b.url }))
          const env = { ...proxy.env, ...told }
          const listed = await run(m, ['list'], env, runtime)
          expect([listed.code, printed(listed)]).toEqual([0, []])
          const created = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>a page of the person’s own</p>'], env, runtime)
          expect([created.code, printed(created)]).toEqual([0, { id: 'plan', version: 1, url: `${b.url}/p/plan`, tell: TELL, hint: UNSHOWN('plan') }])
          expect(b.uploads).toEqual([{ path: '/upload/u/index.html', bytes: Buffer.byteLength('<p>a page of the person’s own</p>') }])
          const status = printed(await run(m, ['status'], env, runtime))
          expect(status).toMatchObject({ running: true, enrolled: true, connector: { ok: true } })
          expect(local.asked).toEqual(['/health'])
          expect(proxy.asked).toEqual([])
        } finally {
          await local.close()
          await b.close()
          await proxy.close()
        }
      },
      40_000,
    )

  for (const [name, runtime, told] of [
    ['Node told to use the environment’s proxy', process.execPath, { NODE_USE_ENV_PROXY: '1' }],
    ['Bun', bun, {}],
  ] as const)
    test.skipIf(!runtime)(
      `under ${name}, the service of a machine that joined an It keeps its live connection, and asks everything it asks, with that It itself`,
      async () => {
        const m = machine(false)
        const proxy = await collecting()
        const b = await backend(m, (asked) => (asked.path === 'machines:me' ? { wanted: [] } : null))
        writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'the laptop', key: {}, at: b.url, issuer: b.url }))
        const log = path.join(m.home, 'service.log')
        // Usage reporting is off here: its counts go to the internet, which is the one thing a proxy is for
        const child = spawn(runtime!, [program, 'serve', '--log', log], {
          cwd: m.home,
          env: { PATH: m.bin, HOME: m.home, IT_HOME: m.it, IT_HARNESSES: 'none', IT_TELEMETRY_ENABLED: 'false', ...proxy.env, ...told },
          stdio: 'ignore',
        })
        const ended = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
        try {
          // Its connector says to It that it is alive, and opens the live connection it hears of clicks on
          for (let n = 0; n < 400 && !(b.asked.some((x) => x.path === 'machines:report') && b.live.length > 0); n++) await new Promise((r) => setTimeout(r, 50))
          expect(b.asked.some((x) => x.path === 'machines:report')).toBe(true)
          expect(b.live[0]).toMatch(/^\/api\/[\d.]+\/sync$/)
          child.kill('SIGTERM')
          expect(await ended).toBe(0)
          expect(proxy.asked).toEqual([])
        } finally {
          child.kill('SIGKILL')
          await b.close()
          await proxy.close()
        }
      },
      60_000,
    )
})

describe.skipIf(process.platform === 'win32')('`it serve` on a machine whose backend is elsewhere', () => {
  test('runs the connector alone, starts no backend of its own, and stops when it is asked to', async () => {
    // The folder holds settings, and the address it was told is believed over them
    const m = machine(true, true)
    const b = await backend(m, (asked) => (asked.path === 'machines:me' ? { wanted: [] } : null))
    const log = path.join(m.home, 'service.log')
    const child = spawn(process.execPath, [program, 'serve', '--log', log], {
      cwd: m.home,
      env: { PATH: m.bin, HOME: m.home, IT_HOME: m.it, IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage', IT_HARNESSES: 'none', ...b.env },
      stdio: 'ignore',
    })
    const ended = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
    try {
      const lines = () => (existsSync(log) ? readFileSync(log, 'utf8') : '').split('\n').map((line) => line.replace(/^\S+ /, ''))
      for (let n = 0; n < 200 && !lines().some((line) => /^connector \S+ started/.test(line)); n++) await new Promise((r) => setTimeout(r, 50))
      expect(lines().some((line) => /^connector \S+ started/.test(line))).toBe(true)
      child.kill('SIGTERM')
      expect(await ended).toBe(0)
      expect(lines().filter((line) => line.startsWith('backend') || line.startsWith('service'))).toEqual(['service stopped'])
      expect(existsSync(path.join(m.it, 'backend'))).toBe(false)
    } finally {
      child.kill('SIGKILL')
      await b.close()
    }
  }, 40_000)
})

describe.skipIf(process.platform === 'win32')('`it site`', () => {
  /**
   * A stand-in for whatever opens an address in a browser on this system: it writes down what
   * it was given. With `each`, it writes down every address it is ever given, one to a line.
   * A single address is written under another name and then given the one the test reads, since
   * the shell makes a file before it writes to it: a test that finds the file finds all of it.
   */
  const opener = (m: { home: string; bin: string }, each = false) => {
    const opened = path.join(m.home, 'opened')
    const write = each ? `printf '%s\\n' "$1" >> '${opened}'` : `printf '%s' "$1" > '${opened}.part' && mv '${opened}.part' '${opened}'`
    for (const name of ['xdg-open', 'open']) {
      // The command is given no PATH but the test's own folder, and `mv` is the system's
      writeFileSync(path.join(m.bin, name), `#!/bin/sh\nPATH=/bin:/usr/bin\n${write}\n`)
      chmodSync(path.join(m.bin, name), 0o755)
    }
    return opened
  }
  const waitFor = async (file: string) => {
    for (let n = 0; n < 100 && !existsSync(file); n++) await new Promise((r) => setTimeout(r, 50))
    return existsSync(file) ? readFileSync(file, 'utf8') : undefined
  }

  /** An agent's command, as Codex marks one. */
  const AGENT = { CODEX_THREAD_ID: 'thread-1' }
  /** What It answers for a machine that asks for the owner's invite, with no display paired. */
  const inviting =
    (codes: string[], displays: () => unknown = () => []) =>
    (asked: Asked) =>
      asked.path === 'sessions:inviteOwner' ? { code: codes.shift() } : asked.path === 'displays:list' ? displays() : null

  test.skipIf(screenless)(
    'asks, as this machine, for an invite that signs the person in, prints the address that carries it and, for an agent, opens it',
    async () => {
      const m = machine(true, true)
      const opened = opener(m)
      const b = await backend(m, inviting(['Ab3dEf6hIj9kLm2nOp5q']))
      try {
        // With a screen to open a browser on, which the test names whatever the machine it runs on has
        const ran = await run(m, ['site'], { ...b.env, DISPLAY: ':0', ...AGENT })
        const url = `${SITE}/pair#Ab3dEf6hIj9kLm2nOp5q`
        expect([ran.code, printed(ran).url, printed(ran).opened]).toEqual([0, url, true])
        expect(printed(ran).tell).toContain(
          'A tab of the browser on this computer has just been opened at this url, so tell them in that message that it has opened',
        )
        expect(b.asked.filter((x) => x.path === 'sessions:inviteOwner')).toEqual([{ path: 'sessions:inviteOwner', args: {} }])
        expect(await waitFor(opened)).toBe(url)
        // What is kept of it is when, and nothing of the address
        const note = readFileSync(path.join(m.it, 'browser-opened.json'), 'utf8')
        expect(Object.keys(JSON.parse(note))).toEqual(['at'])
        expect(note).not.toContain('Ab3dEf6hIj9kLm2nOp5q')
      } finally {
        await b.close()
      }
    },
  )

  test.skipIf(screenless)('with `--no-open`, over SSH, and from a script that no agent runs, the address is printed and no browser is started', async () => {
    const m = machine(true, true)
    const opened = opener(m, true)
    // Each asking is given an invite of its own, so that an address says which run it was printed by
    const codes = ['Ab3dEf6hIj9kLm2nOp5q', 'Bc4eFg7iJk0lMn3oPq6r', 'Cd5fGh8jKl1mNo4pQr7s', 'De6gHi9kLm2nOp5qRs8t']
    const b = await backend(m, inviting(codes))
    try {
      for (const [args, env, code] of [
        [['site', '--no-open'], AGENT, 'Ab3dEf6hIj9kLm2nOp5q'],
        [['site'], { ...AGENT, SSH_CONNECTION: '10.0.0.1 50000 10.0.0.2 22' }, 'Bc4eFg7iJk0lMn3oPq6r'],
        [['site'], {}, 'Cd5fGh8jKl1mNo4pQr7s'],
      ] as const) {
        const ran = await run(m, [...args], { ...b.env, DISPLAY: ':0', ...env })
        expect([ran.code, printed(ran).url, printed(ran).opened]).toEqual([0, `${SITE}/pair#${code}`, undefined])
      }
      expect(existsSync(path.join(m.it, 'browser-opened.json'))).toBe(false)
      // A run that does start a browser comes after them. Once its address has been written
      // down, one that any of the runs before it had started would have been written down too
      expect((await run(m, ['site'], { ...b.env, DISPLAY: ':0', ...AGENT })).code).toBe(0)
      const given = () => (existsSync(opened) ? readFileSync(opened, 'utf8') : '').split('\n').filter(Boolean)
      for (let n = 0; n < 200 && !given().includes(`${SITE}/pair#De6gHi9kLm2nOp5qRs8t`); n++) await new Promise((r) => setTimeout(r, 50))
      expect(given()).toEqual([`${SITE}/pair#De6gHi9kLm2nOp5qRs8t`])
    } finally {
      await b.close()
    }
  })

  test.skipIf(screenless)(
    'an agent that asks for the link again and again opens one tab in ten minutes, and none where a paired browser was seen lately',
    async () => {
      const m = machine(true, true)
      const opened = path.join(m.home, 'opened')
      // The stand-in the tests name for the system's opener, which writes down every address it is given, one to a line
      const standIn = path.join(m.home, 'stand-in.mjs')
      writeFileSync(standIn, `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(opened)}, process.argv.slice(2).join(' ') + '\\n')\n`)
      const env = { DISPLAY: ':0', ...AGENT, IT_BROWSER_OPENER: JSON.stringify([process.execPath, standIn]) }
      const codes = ['Ab3dEf6hIj9kLm2nOp5q', 'Bc4eFg7iJk0lMn3oPq6r', 'Cd5fGh8jKl1mNo4pQr7s', 'De6gHi9kLm2nOp5qRs8t', 'Ef7hIj0lMn3oPq6rSt9u']
      let displays: unknown = []
      const b = await backend(
        m,
        inviting(codes, () => displays),
      )
      try {
        const said: { opened?: boolean }[] = []
        for (let n = 0; n < 3; n++) said.push(printed(await run(m, ['site'], { ...b.env, ...env })))
        expect(said.map((one) => one.opened)).toEqual([true, undefined, undefined])
        // The address is handed over as one word, and only the first run's
        expect(await waitFor(opened)).toBe(`${SITE}/pair#Ab3dEf6hIj9kLm2nOp5q\n`)
        // Ten minutes on, a paired browser seen a minute ago is open to It already, and none is opened
        writeFileSync(path.join(m.it, 'browser-opened.json'), JSON.stringify({ at: Date.now() - 11 * 60_000 }))
        displays = [{ id: 'd1', name: 'Firefox on Linux', paired: true, lastSeenAt: Date.now() - 60_000 }]
        expect(printed(await run(m, ['site'], { ...b.env, ...env })).opened).toBeUndefined()
        // Nor where It could not say which displays there are
        displays = null
        expect(printed(await run(m, ['site'], { ...b.env, ...env })).opened).toBeUndefined()
        expect(readFileSync(opened, 'utf8')).toBe(`${SITE}/pair#Ab3dEf6hIj9kLm2nOp5q\n`)
      } finally {
        await b.close()
      }
    },
  )

  test.skipIf(screenless)(
    'an OpenCode that has not loaded It’s add-on, which marks no command, is known by the process above and opens a tab as any agent does',
    async () => {
      const m = machine(true, true)
      const opened = path.join(m.home, 'opened')
      const standIn = path.join(m.home, 'stand-in.mjs')
      writeFileSync(standIn, `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(opened)}, process.argv.slice(2).join(' ') + '\\n')\n`)
      // OpenCode as an install leaves it, a script run by Node from a folder called bin, which runs the command its agent was given and nothing else
      const launcher = path.join(m.home, 'opencode-ai', 'bin', 'opencode')
      mkdirSync(path.dirname(launcher), { recursive: true })
      writeFileSync(
        launcher,
        "const { spawnSync } = require('node:child_process')\nconst r = spawnSync(process.execPath, process.argv.slice(2), { stdio: 'inherit' })\nprocess.exit(r.status ?? 1)\n",
      )
      const b = await backend(m, inviting(['Ab3dEf6hIj9kLm2nOp5q']))
      try {
        const env = {
          PATH: m.bin,
          HOME: m.home,
          IT_HOME: m.it,
          IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage',
          ...b.env,
          DISPLAY: ':0',
          IT_BROWSER_OPENER: JSON.stringify([process.execPath, standIn]),
        }
        const out = await new Promise<string>((resolve, reject) =>
          execFile(process.execPath, [launcher, program, 'site'], { cwd: m.home, env, timeout: 60_000 }, (err, stdout) =>
            err ? reject(err) : resolve(String(stdout)),
          ),
        )
        const said = JSON.parse(out)
        const url = `${SITE}/pair#Ab3dEf6hIj9kLm2nOp5q`
        expect([said.url, said.opened]).toEqual([url, true])
        expect(said.tell).toContain('A tab of the browser on this computer has just been opened at this url')
        expect(said.tell).toContain('run `it site` again for a new one')
        expect(await waitFor(opened)).toBe(`${url}\n`)
      } finally {
        await b.close()
      }
    },
  )

  test('an answer that is no invite is put in no address and opened nowhere', async () => {
    const m = machine(true, true)
    const opened = opener(m)
    for (const code of ['x" & calc.exe', 'a/../b?c', '', 7, null]) {
      const b = await backend(m, () => ({ code }))
      try {
        const ran = await run(m, ['site'], b.env)
        expect([code, ran.code, ran.out]).toEqual([code, 1, ''])
        expect(error(ran).message).toBe('It answered with something that is no invite.')
      } finally {
        await b.close()
      }
    }
    expect(existsSync(opened)).toBe(false)
  })
})

describe.skipIf(process.platform === 'win32')('a second machine', () => {
  test.each([false, true])('login checks a damaged installation record before joining, with an earlier unreadable record: %s', async (earlier) => {
    const m = machine(false)
    writeFileSync(path.join(m.it, INSTALLATION_FILE), '{')
    if (earlier) writeFileSync(path.join(m.it, `${INSTALLATION_FILE}.unreadable`), 'earlier record')
    const b = await backend(m)
    try {
      const ran = await run(m, ['login', '--url', b.url, '--code', 'invite', '--no-setup'])
      if (earlier) {
        expect(error(ran).code).toBe('record_unread')
        expect(b.joined).toEqual([])
        expect(existsSync(path.join(m.it, 'machine.json'))).toBe(false)
        expect(existsSync(path.join(m.it, 'machine.pending.json'))).toBe(false)
        expect(readFileSync(path.join(m.it, INSTALLATION_FILE), 'utf8')).toBe('{')
      } else {
        expect(ran.code, ran.err).toBe(0)
        expect(b.joined).toHaveLength(1)
        expect(readFileSync(path.join(m.it, INSTALLATION_FILE), 'utf8')).toBe(INSTALLATION)
      }
      expect(readFileSync(path.join(m.it, `${INSTALLATION_FILE}.unreadable`), 'utf8')).toBe(earlier ? 'earlier record' : '{')
    } finally {
      await b.close()
    }
  })

  test.each([
    { standalone: false, pauseAt: '/cli/config' },
    { standalone: false, pauseAt: '/bridge/enroll' },
    { standalone: true, pauseAt: '/cli/config' },
    { standalone: true, pauseAt: '/bridge/enroll' },
  ])('login keeps uninstall out while waiting for $pauseAt, standalone: $standalone', async ({ standalone, pauseAt }) => {
    const m = machine(false)
    writeFileSync(path.join(m.it, INSTALLATION_FILE), INSTALLATION)
    mkdirSync(path.join(m.it, 'bin'))
    const installed = path.join(m.it, 'bin', 'it')
    writeFileSync(installed, `#!/bin/sh\nprintf '{"version":"${VERSION}"}\\n'\n`, { mode: 0o755 })
    const preload = path.join(m.home, 'standalone.cjs')
    writeFileSync(preload, `Object.defineProperty(process, 'execPath', { value: ${JSON.stringify(installed)} }); process.argv[1] = process.execPath\n`)
    for (const name of ['systemctl', 'loginctl', 'launchctl']) writeFileSync(path.join(m.bin, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    let reached!: () => void
    let release!: () => void
    const requested = new Promise<void>((resolve) => {
      reached = resolve
    })
    const waiting = new Promise<void>((resolve) => {
      release = resolve
    })
    const server = http.createServer(async (req, res) => {
      req.resume()
      if (req.url === pauseAt) {
        reached()
        await waiting
      }
      const answer = req.url === '/cli/config' ? { protocol: 1, issuer: 'http://127.0.0.1:23001' } : { machine: 'machine-2' }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    const joining = run(m, ['login', '--url', url, '--code', 'invite', '--no-setup'], {}, process.execPath, standalone ? ['--require', preload] : [])
    try {
      await Promise.race([
        requested,
        joining.then((ran) => {
          throw new Error(ended(ran))
        }),
      ])
      if (standalone) await expect(aloneAt(`${installed}.upgrade.lock`, async () => 'overlapped', 0)).rejects.toMatchObject({ code: 'busy' })
      const removing = await run(m, ['uninstall', '--yes'])
      expect(error(removing).code).toBe('busy')
      expect(existsSync(installed)).toBe(true)
      expect(readFileSync(path.join(m.it, INSTALLATION_FILE), 'utf8')).toBe(INSTALLATION)
      release()
      expect((await joining).code).toBe(0)
      expect(JSON.parse(readFileSync(path.join(m.it, 'machine.json'), 'utf8')).id).toBe('machine-2')
      const removed = await run(m, ['uninstall', '--yes'])
      expect(printed(removed).removed).toBe(true)
      expect(existsSync(m.it)).toBe(false)
    } finally {
      release()
      await joining
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test('`it login` joins with an invite: it sends the invite, a name and the public half of a key it made, and keeps the private half', async () => {
    const m = machine(false)
    const b = await backend(m)
    try {
      const ran = await run(m, ['login', '--url', `${b.url}/`, '--code', 'Ab3dEf6hIj9kLm2nOp5q', '--name', 'the laptop', '--no-setup'])
      expect([ran.code, printed(ran)]).toEqual([0, { machine: 'machine-2', name: 'the laptop' }])
      expect(b.joined).toEqual([
        { code: 'Ab3dEf6hIj9kLm2nOp5q', name: 'the laptop', publicKey: { kty: 'EC', crv: 'P-256', x: expect.any(String), y: expect.any(String) } },
      ])
      const kept = JSON.parse(readFileSync(path.join(m.it, 'machine.json'), 'utf8'))
      // Where it joined, and the address the backend there signs under, are kept beside its identity
      expect(kept).toEqual({
        id: 'machine-2',
        name: 'the laptop',
        key: expect.objectContaining({ d: expect.any(String) }),
        at: b.url,
        issuer: 'http://127.0.0.1:23001',
      })
      expect([kept.key.x, kept.key.y]).toEqual([(b.joined[0]!.publicKey as { x: string }).x, (b.joined[0]!.publicKey as { y: string }).y])
      // The private half went nowhere
      expect(JSON.stringify(b.joined)).not.toContain(kept.key.d)
      if (process.platform !== 'win32') expect(statSync(path.join(m.it, 'machine.json')).mode & 0o777).toBe(0o600)
      // Joined, it is one machine and does not join a second time
      const again = await run(m, ['login', '--url', b.url, '--code', 'Zy8xWv5uTs2rQp9oNm6l', '--no-setup'])
      expect([again.code, error(again)]).toEqual([
        2,
        { code: 'invalid', message: 'This machine has already joined an It.', hint: 'Run `it logout` to leave it first.' },
      ])
      expect(b.joined).toHaveLength(1)
      expect(readFileSync(path.join(m.it, 'installation.json'), 'utf8')).toBe(INSTALLATION)
    } finally {
      await b.close()
    }
  })

  test('`it login` says after joining which earlier machine still holds the pages only when the answer names one', async () => {
    for (const waitsFor of [undefined, 'the earlier laptop']) {
      const m = machine(false)
      const b = await backend(
        m,
        () => null,
        () => [200, { machine: 'machine-2', ...(waitsFor === undefined ? {} : { waitsFor }) }],
      )
      try {
        const ran = await run(m, ['login', '--url', b.url, '--code', 'Ab3dEf6hIj9kLm2nOp5q', '--name', 'this laptop', '--no-setup'])
        expect([ran.code, printed(ran)]).toEqual([0, { machine: 'machine-2', name: 'this laptop' }])
        expect(ran.err.trim().split('\n')).toEqual([
          'This machine has joined as "this laptop".',
          ...(waitsFor === undefined
            ? []
            : [
                'This computer joined before as "the earlier laptop", which is still among your machines, and the pages it made then stay with that one. Revoke "the earlier laptop" on the site\'s Machines page and they come to this computer.',
              ]),
        ])
      } finally {
        await b.close()
      }
    }
  })

  test('`it login` joins nothing where that It and this program speak different versions of how machines talk to It, and says which of the two to update', async () => {
    // What stands for an It of another version: it says so where a machine first asks it anything
    const versions = async (protocol: number) => {
      const server = http.createServer((req, res) =>
        req.url === '/cli/config'
          ? res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ protocol, issuer: 'http://127.0.0.1:1' }))
          : res.writeHead(500).end(),
      )
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const m = machine(false)
      try {
        const ran = await run(m, [
          'login',
          '--url',
          `http://127.0.0.1:${(server.address() as { port: number }).port}`,
          '--code',
          'Ab3dEf6hIj9kLm2nOp5q',
          '--no-setup',
        ])
        return [ran.code, error(ran).hint, existsSync(path.join(m.it, 'machine.json')), existsSync(path.join(m.it, 'machine.pending.json'))]
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()))
      }
    }
    // A newer It: this machine is the one to update. An older one: the machine It runs on. Neither is joined, and no key is made
    expect(await versions(2)).toEqual([2, 'Update It on this machine, with `it upgrade` or the install command. Then join again.', false, false])
    expect(await versions(0)).toEqual([
      2,
      'Update It on the machine it runs on, with `it upgrade` there or the Update button on its Machines page. Then join again.',
      false,
      false,
    ])
  })

  test('a machine that left an It and joins it again names the identity it had there, so that the pages its conversations made come along, and names none to another It', async () => {
    const m = machine(false)
    let n = 1
    const b = await backend(
      m,
      () => null,
      () => [200, { machine: `machine-${++n}` }],
    )
    const elsewhere = await backend({ it: mkdtempSync(path.join(scratch, 'other-')) })
    try {
      const join = (at: string, code: string) => run(m, ['login', '--url', at, '--code', code, '--no-setup'])
      expect(printed(await join(b.url, 'Ab3dEf6hIj9kLm2nOp5q'))).toEqual({ machine: 'machine-2', name: expect.any(String) })
      // The first time it had no identity there to name
      expect(b.joined[0]).not.toHaveProperty('replaces')
      expect((await run(m, ['logout'])).code).toBe(0)
      expect(b.asked.map((x) => x.path)).toEqual(['machines:leave'])
      // What it keeps of the identity it gave up is its id there and where that was, in a file of the person's alone: no key
      const was = path.join(m.it, 'was.json')
      expect(JSON.parse(readFileSync(was, 'utf8'))).toEqual([{ at: b.url, id: 'machine-2' }])
      expect(statSync(was).mode & 0o777).toBe(0o600)
      expect(existsSync(path.join(m.it, 'machine.json'))).toBe(false)
      // Joining the same It again, it says which machine it was
      expect(printed(await join(b.url, 'Zy8xWv5uTs2rQp9oNm6l'))).toMatchObject({ machine: 'machine-3' })
      expect(b.joined[1]).toMatchObject({ code: 'Zy8xWv5uTs2rQp9oNm6l', replaces: 'machine-2' })
      expect(existsSync(path.join(m.it, 'machine.pending.json'))).toBe(false)
      // And the next time, the identity it has just given up, and not the one before
      expect((await run(m, ['logout'])).code).toBe(0)
      expect(JSON.parse(readFileSync(was, 'utf8'))).toEqual([{ at: b.url, id: 'machine-3' }])
      // An It at another address is told of no earlier identity: the one it had is nothing to that It
      expect((await join(elsewhere.url, 'Qw4eRt7yUi0oPa3sDf6g')).code).toBe(0)
      expect(elsewhere.joined).toHaveLength(1)
      expect(elsewhere.joined[0]).not.toHaveProperty('replaces')
    } finally {
      await b.close()
      await elsewhere.close()
    }
  })

  test('`it login` goes on as a first setup does on a machine that has just joined, with `--none` too: the service is registered unless it is told not to, and where the site is and what is left to do are said', async () => {
    const SERVE =
      'It is not running in the background on this machine. Run `it serve` here, in a terminal or under a supervisor of your own, so that what is done on a page reaches the agents on this machine.'
    const joining = async (more: string[]) => {
      const m = machine(false)
      pi(m)
      // The system's own commands, which note what they were asked and say that the service is enabled and active
      const calls = path.join(m.home, 'system-was-asked')
      for (const name of ['systemctl', 'loginctl', 'launchctl']) {
        writeFileSync(path.join(m.bin, name), `#!/bin/sh\necho "${name} $*" >> '${calls}'\ncase " $* " in ${SAYS_IT_RUNS} esac\nexit 0\n`)
        chmodSync(path.join(m.bin, name), 0o755)
      }
      // And something that answers as this folder's connector would, once the service runs
      const answers = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'))
      const socket = path.join(m.it, 'connector.sock')
      await new Promise<void>((r) => answers.listen(socket, r))
      writeFileSync(path.join(m.it, 'connector.json'), JSON.stringify({ socket, token: 'ef'.repeat(24), pid: process.pid, version: 'x', startedAt: 0 }))
      const b = await backend(m, (asked) => (asked.path === 'machines:me' ? { id: 'machine-2', name: 'the laptop', wanted: [] } : null))
      try {
        const ran = await run(m, ['login', '--url', b.url, '--code', 'Ab3dEf6hIj9kLm2nOp5q', '--name', 'the laptop', ...more])
        const asked = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []
        return { m, b, ran, registered: asked.some((line) => / (enable|bootstrap) /.test(`${line} `)) }
      } finally {
        await new Promise((r) => answers.close(r))
        await b.close()
      }
    }
    // With nothing connected and no service asked for: joined, with where the site is and how It is run here
    const bare = await joining(['--none', '--no-service'])
    expect(bare.ran.code).toBe(0)
    expect(bare.ran.err).toContain('This machine has joined as "the laptop".')
    expect(bare.ran.err.split('\n')).toContain(SERVE)
    expect(bare.ran.err.trimEnd().split('\n').pop()).toBe(
      `It’s site is at ${bare.b.url}. No browser is let in until it is paired: \`it site\` opens the site in a browser on this machine and pairs that browser, and \`it site --no-open\` prints the link that does.`,
    )
    expect(printed(bare.ran)).toMatchObject({ harnesses: [{ id: 'pi', addon: 'not_connected' }], service: { registered: false } })
    expect(bare.registered).toBe(false)
    // With nothing connected, the service is registered all the same: it is a first run on this machine
    const none = await joining(['--none'])
    expect([none.ran.code, none.registered]).toEqual([0, true])
    expect(none.ran.err).toContain(`It runs in the background (${RUNS}).`)
    expect(none.ran.err).not.toContain('It is not running in the background')
    expect(none.ran.err.trimEnd().split('\n').pop()).toBe(
      `It’s site is at ${none.b.url}. No browser is let in until it is paired: \`it site\` opens the site in a browser on this machine and pairs that browser, and \`it site --no-open\` prints the link that does.`,
    )
    expect(printed(none.ran)).toMatchObject({ harnesses: [{ id: 'pi', addon: 'not_connected' }], service: { registered: true } })
    // And with an app connected and no service, the same is said of running It here
    const one = await joining(['--only', 'pi', '--no-service'])
    expect([one.ran.code, one.registered]).toEqual([0, false])
    // An agent that set an app up is told what follows setup, and how to read the guide whole: it may have been given only a summary of it.
    // What is left for the person to do in the app it connected is in that step, word for word
    expect(printed(one.ran).next).toBe(AFTER_SETUP_TELLING(`this, word for word: “${PI_NOTE}”`))
    expect(AFTER_SETUP).toContain('run `it site`, which opens that page in a browser on this computer where it can')
    expect(AFTER_SETUP).toContain('run `it tour` and do what it prints')
    expect(AFTER_SETUP).toContain('`curl -fsSL https://itcan.do/install.md`')
    // Where nothing was set up, nothing follows
    expect(printed(none.ran).next).toBeUndefined()
    expect(one.ran.err.split('\n')).toContain(SERVE)
    expect(printed(one.ran)).toMatchObject({ harnesses: [{ id: 'pi', addon: 'connected' }] })
  }, 60_000)

  test('a machine whose address has had too many codes refused is told that, and how long to wait, and not only that something went wrong', async () => {
    const m = machine(false)
    const b = await backend(
      m,
      () => null,
      () => [429, { error: 'too_many_wrong_codes' }],
    )
    try {
      const ran = await run(m, ['login', '--url', b.url, '--code', 'Ab3dEf6hIj9kLm2nOp5q', '--no-setup'])
      expect([ran.code, error(ran)]).toEqual([
        1,
        {
          code: 'rate_limited',
          message: 'Too many codes from this machine were refused in the last minute.',
          hint: 'Wait a minute, then try again with a code made just now.',
        },
      ])
      expect(existsSync(path.join(m.it, 'machine.json'))).toBe(false)
    } finally {
      await b.close()
    }
  })

  test('an invite that is refused, an address that does not answer, and a command with half of what it needs each join nothing', async () => {
    const m = machine(false)
    const b = await backend(
      m,
      () => null,
      () => [401, { error: 'refused' }],
    )
    try {
      const refused = await run(m, ['login', '--url', b.url, '--code', 'Ab3dEf6hIj9kLm2nOp5q', '--no-setup'])
      expect([refused.code, error(refused)]).toEqual([
        1,
        { code: 'unauthenticated', message: 'That invite is wrong, used or out of date.', hint: 'Make a new one on the site, and use it within ten minutes.' },
      ])
      const nowhere = await run(m, ['login', '--url', 'http://127.0.0.1:9', '--code', 'Ab3dEf6hIj9kLm2nOp5q', '--no-setup'])
      expect([nowhere.code, error(nowhere).code, error(nowhere).message]).toEqual([1, 'offline', 'It could not reach the It at http://127.0.0.1:9.'])
      for (const args of [['login'], ['login', '--url', b.url], ['login', '--code', 'Ab3dEf6hIj9kLm2nOp5q']]) {
        const ran = await run(m, args)
        expect([args, ran.code, error(ran).hint]).toEqual([args, 2, 'Usage: it login --url <address> --code <invite> [--name <name>] [--no-setup]'])
      }
      const odd = await run(m, ['login', '--url', `${b.url}/pair#Ab3dEf6hIj9kLm2nOp5q`, '--code', 'Ab3dEf6hIj9kLm2nOp5q'])
      expect([odd.code, error(odd).code]).toEqual([2, 'invalid'])
      expect(existsSync(path.join(m.it, 'machine.json'))).toBe(false)
    } finally {
      await b.close()
    }
  })

  test('`it logout` takes it off the person’s machines and forgets its key', async () => {
    const m = machine()
    const b = await backend(m)
    try {
      const ran = await run(m, ['logout'], b.env)
      expect([ran.code, printed(ran)]).toEqual([0, { ok: true }])
      expect(b.asked.map((x) => x.path)).toEqual(['machines:leave'])
      expect(existsSync(path.join(m.it, 'machine.json'))).toBe(false)
      expect(existsSync(path.join(m.it, 'token.json'))).toBe(false)
    } finally {
      await b.close()
    }
  })

  test('the machine It runs on neither joins nor leaves: both commands say that it is the one', async () => {
    const m = machine(true, true)
    const b = await backend(m)
    try {
      const leave = await run(m, ['logout'], b.env)
      expect([leave.code, error(leave)]).toEqual([
        2,
        {
          code: 'invalid',
          message: 'This machine is the one It runs on, so it cannot leave.',
          hint: '`it setup --none` takes the add-ons out of your agent apps, and `it service uninstall` stops It running in the background.',
        },
      ])
      expect((await run(m, ['logout', '--force'], b.env)).code).toBe(2)
      const join = await run(m, ['login', '--url', b.url, '--code', 'Ab3dEf6hIj9kLm2nOp5q'], b.env)
      // It says how to get from an It of its own to joined, which someone who installed It here at a terminal needs, and that the invite is still good
      expect([join.code, error(join)]).toEqual([
        2,
        {
          code: 'invalid',
          message: 'This machine runs an It of its own, so it cannot join another one.',
          hint: 'To use the It that is here, run `it setup`. To join the other one instead, take this one off the machine first with `it uninstall`, which deletes its pages, and then do again what the other It’s site says under Machines, Add a machine. The invite was not used.',
        },
      ])
      // A person at a terminal, who ran the line the site gave them, is told the same in sentences and not as a record
      if (python) {
        const told = await atTerminal(m, ['login', '--url', b.url, '--code', 'Ab3dEf6hIj9kLm2nOp5q'], b.env)
        expect([told.code, told.shown.split('\n')]).toEqual([
          2,
          [
            '',
            'This machine runs an It of its own, so it cannot join another one.',
            '',
            'To use the It that is here, run `it setup`. To join the other one instead, take this one off the machine first with `it uninstall`, which deletes its pages, and then do again what the other It’s site says under Machines, Add a machine. The invite was not used.',
            '',
            '',
          ],
        ])
      }
      expect(b.asked).toEqual([])
      expect(b.joined).toEqual([])
      expect(existsSync(path.join(m.it, 'machine.json'))).toBe(true)
    } finally {
      await b.close()
    }
  })
})

describe.skipIf(process.platform === 'win32')('a machine that joined an It on another computer, and is told that It is at another address now', () => {
  test('sends a page’s files to the address it was told, and every address it prints is there: the page’s, the site’s, and the one a browser is paired at', async () => {
    const m = machine(false)
    const b = await backend(m, (asked) =>
      asked.path === 'publish:begin'
        ? // The backend names its door as its own machine reaches it
          { artifactId: 'artifact-1', slug: 'plan', version: 1, upload: { url: 'http://127.0.0.1:4700/upload/u/', grant: 'a-grant' } }
        : asked.path === 'publish:finish'
          ? { slug: 'plan', version: 1, url: 'http://localhost:4700/p/plan' }
          : asked.path === 'sessions:inviteOwner'
            ? { code: 'Ab3dEf6hIj9kLm2nOp5q' }
            : asked.path === 'displays:show'
              ? { displays: [] }
              : asked.path === 'machines:me'
                ? { id: 'machine-1', name: 'the laptop', wanted: [] }
                : [],
    )
    try {
      // It joined at an address where nothing answers any more
      writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'the laptop', key: {}, at: 'http://127.0.0.1:9', issuer: b.url }))
      const told = { IT_URL: b.url }
      const created = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>', '--open'], told)
      expect([created.code, printed(created)]).toEqual([
        0,
        {
          id: 'plan',
          version: 1,
          url: `${b.url}/p/plan`,
          tell: TELL,
          shownOn: [],
          hint: `The page is published and not shown on any display. No display is paired yet, so there is nowhere to show it. If you are an agent, run \`it site\` yourself: it opens ${b.url} in a browser on this machine where it can and pairs that browser, and prints the link to give the user. Other displays are added from there. Then run \`it open plan\` to show it.`,
        },
      ])
      expect(b.uploads).toEqual([{ path: '/upload/u/index.html', bytes: 9 }])
      const site = await run(m, ['site', '--no-open'], told)
      expect([site.code, printed(site)]).toEqual([0, { url: `${b.url}/pair#Ab3dEf6hIj9kLm2nOp5q` }])
      expect(printed(await run(m, ['status'], told))).toMatchObject({ running: true, enrolled: true, site: b.url })
      // Told nothing, it asks where it joined, and says that nothing answers there
      const untold = printed(await run(m, ['status']))
      expect(untold).toMatchObject({ running: false, site: 'http://127.0.0.1:9', hint: 'The It this machine joined does not answer at http://127.0.0.1:9.' })
    } finally {
      await b.close()
    }
  })
})

describe.skipIf(process.platform === 'win32')('a machine that joined an It on another computer, when that It’s door refuses it', () => {
  /** A door that answers everything it is asked the same way, and a machine that had joined at it. With `token`, the machine holds one, and asks for none. */
  async function refusing(status: number, body: string, type = 'application/json', token = true) {
    const m = machine(false)
    const server = http.createServer((req, res) => {
      req.resume().on('end', () => res.writeHead(status, { 'content-type': type }).end(body))
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'test', key: (await aKey()).privateJwk, at: url, issuer: url }))
    if (token)
      writeFileSync(
        path.join(m.it, 'token.json'),
        JSON.stringify({ token: 'a-token', exp: Math.floor(Date.now() / 1000) + 3600, machine: 'machine-1', site: url }),
      )
    return {
      m,
      url,
      close: () =>
        new Promise<void>((r) => {
          server.close(() => r())
          server.closeAllConnections()
        }),
    }
  }
  const aKey = async () => {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true })
    return { privateJwk: await exportJWK(privateKey) }
  }
  const NO_NAME =
    'It does not answer to this name. Open It as http://localhost:4700 on the machine It runs on, or by one of that machine’s own addresses once the network is on.\n'

  // Each refusal is a test of its own: every one starts the program four times over
  const refusals: [what: string, status: number, body: string, type: string, code: string, message: (at: string) => string][] = [
    [
      'a path the door does not pass on',
      404,
      '{"error":"api_path"}',
      'application/json',
      'unsupported',
      (at) => `The It at ${at} does not take that from another machine (api_path).`,
    ],
    [
      'a request the door takes for another site’s',
      403,
      '{"error":"foreign_origin"}',
      'application/json',
      'unsupported',
      (at) => `The It at ${at} does not take that from another machine (foreign_origin).`,
    ],
    ['a name the door does not answer to', 421, NO_NAME, 'text/plain; charset=utf-8', 'offline', (at) => `The It at ${at} does not answer to that address.`],
    [
      'a backend the door could not reach',
      502,
      '{"error":"backend_unreachable"}',
      'application/json',
      'unavailable',
      (at) => `The It at ${at} is running, and could not answer just now. Try again in a moment.`,
    ],
    ['a request longer than the door takes', 413, '{"error":"too_large"}', 'application/json', 'limit', () => 'That is more than It takes in one request.'],
    // What the backend itself says of a request it could not read is a sentence inside JSON: the sentence is said
    [
      'a request the backend itself could not read',
      400,
      '{"code":"BadJsonBody","message":"Expected request with `Content-Type: application/json`"}',
      'application/json',
      'error',
      () => 'Expected request with `Content-Type: application/json`',
    ],
  ]
  for (const [what, status, body, type, code, message] of refusals)
    test(`${what} is said by every command as what happened and what to do, and never as the door’s own JSON`, async () => {
      const d = await refusing(status, body, type)
      try {
        for (const args of [['list'], ['whoami'], ['set', 'plan', 'step', '2'], ['create', 'Plan', '--html', '<p>hi</p>']]) {
          const ran = await run(d.m, args)
          expect([args[0], ran.code, error(ran).code, error(ran).message]).toEqual([args[0], 1, code, message(d.url)])
          expect(ran.out).toBe('')
        }
      } finally {
        await d.close()
      }
    })

  test('an It that was given another port since the machine joined signs under another address: the machine reads it again at the door, keeps it, and goes on as itself', async () => {
    const m = machine(false)
    /** What the stand-in backend signs under now, and every address a proof was made out to. */
    let issuer = ''
    const madeOutTo: string[] = []
    const configRead: number[] = []
    const server = http.createServer((req, res) => {
      const pieces: Buffer[] = []
      req
        .on('data', (c: Buffer) => pieces.push(c))
        .on('end', () => {
          const json = (value: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
          if (req.url === '/cli/config') {
            configRead.push(Date.now())
            return json({ protocol: 1, issuer })
          }
          if (req.url === '/bridge/token') {
            const { proof } = JSON.parse(Buffer.concat(pieces).toString('utf8')) as { proof: string }
            const audience = (JSON.parse(Buffer.from(proof.split('.')[1]!, 'base64url').toString('utf8')) as { aud: string }).aud
            madeOutTo.push(audience)
            // A proof made out to any other address is no proof of this machine's, as the backend answers it
            return audience === `${issuer}/bridge/token`
              ? json({ token: 'a-token', expires_in: 300 })
              : json({ error: 'The proof does not verify.', reason: 'signature' }, 401)
          }
          json({ status: 'success', value: [], logLines: [] })
        })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const at = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    const key = await exportJWK((await generateKeyPair('ES256', { extractable: true })).privateKey)
    const kept = () => JSON.parse(readFileSync(path.join(m.it, 'machine.json'), 'utf8')) as { id: string; issuer: string; key: { d: string } }
    try {
      // Joined when the backend signed under one address, which has another port in it now
      writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'test', key, at, issuer: 'http://127.0.0.1:31691' }))
      issuer = 'http://127.0.0.1:31641'
      const ran = await run(m, ['list'])
      expect([ran.code, printed(ran)]).toEqual([0, []])
      expect(madeOutTo).toEqual(['http://127.0.0.1:31691/bridge/token', 'http://127.0.0.1:31641/bridge/token'])
      // What it read is kept, with the identity it had: the next command asks nothing again
      expect(kept()).toMatchObject({ id: 'machine-1', issuer: 'http://127.0.0.1:31641', key: { d: key.d } })
      rmSync(path.join(m.it, 'token.json'))
      expect((await run(m, ['list'])).code).toBe(0)
      expect([madeOutTo.length, configRead.length]).toEqual([3, 1])
      // Where the address is the one it has and the proof is still refused, it is the key that is not It's for this machine, and that is what is said: nothing of having been revoked
      writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ ...kept(), issuer: 'http://127.0.0.1:31641' }))
      rmSync(path.join(m.it, 'token.json'))
      issuer = 'http://127.0.0.1:31641'
      const refusing = http.createServer((req, res) => {
        req
          .resume()
          .on('end', () =>
            res
              .writeHead(req.url === '/cli/config' ? 200 : 401, { 'content-type': 'application/json' })
              .end(JSON.stringify(req.url === '/cli/config' ? { protocol: 1, issuer } : { error: 'The proof does not verify.', reason: 'signature' })),
          )
      })
      await new Promise<void>((r) => refusing.listen(0, '127.0.0.1', r))
      try {
        const there = `http://127.0.0.1:${(refusing.address() as { port: number }).port}`
        writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ ...kept(), at: there }))
        const refused = await run(m, ['list'])
        expect([refused.code, error(refused)]).toEqual([
          1,
          {
            code: 'unauthenticated',
            message: 'It did not take this machine’s proof of who it is: the key this machine holds is not the one It has for it.',
            hint: 'Run `it logout --force`, then join again with `it login`.',
          },
        ])
      } finally {
        await new Promise<void>((r) => {
          refusing.close(() => r())
          refusing.closeAllConnections()
        })
      }
    } finally {
      await new Promise<void>((r) => {
        server.close(() => r())
        server.closeAllConnections()
      })
    }
  })

  test('a door that will not answer by the address the machine joined at says so when the machine asks for a token, and when another asks to join there', async () => {
    const d = await refusing(421, NO_NAME, 'text/plain; charset=utf-8', false)
    try {
      const ran = await run(d.m, ['list'])
      expect([ran.code, error(ran)]).toEqual([
        1,
        {
          code: 'offline',
          message: `The It at ${d.url} does not answer to that address.`,
          hint: 'On the machine It runs on, `it network` lists the addresses it answers to. Join at one of those with `it login`, after `it logout` if this machine had joined at another.',
        },
      ])
      const fresh = machine(false)
      const join = await run(fresh, ['login', '--url', d.url, '--code', 'Ab3dEf6hIj9kLm2nOp5q', '--no-setup'])
      expect([join.code, error(join).code, error(join).message]).toEqual([1, 'offline', `The It at ${d.url} does not answer to that address.`])
      expect(existsSync(path.join(fresh.it, 'machine.json'))).toBe(false)
    } finally {
      await d.close()
    }
  })
})

describe.skipIf(process.platform === 'win32')('`it setup --none`, which connects no agent app', () => {
  test('source setup holds the folder lock while changing a joined machine', async () => {
    const m = machine()
    const held: boolean[] = []
    const b = await backend(m, (asked) => {
      held.push(existsSync(path.join(m.it, 'setup.lock')))
      return asked.path === 'machines:me' ? { id: 'machine-1', name: 'test', wanted: [] } : null
    })
    try {
      const ran = await run(m, ['setup', '--none', '--no-service'], b.env)
      expect(ran.code, ran.err).toBe(0)
      expect(held.length).toBeGreaterThan(0)
      expect(held.every(Boolean)).toBe(true)
      expect(existsSync(path.join(m.it, 'setup.lock'))).toBe(false)
    } finally {
      await b.close()
    }
  })

  /** A backend program that is not there: a first run asks for it before anything else, and ends saying so. */
  // A first run looks first at whether It could have its ports, so these are given ports that nothing has: an It of the
  // developer's own may be running at the usual ones
  const noProgram = (m: { home: string }) => ({ IT_BACKEND_BIN: path.join(m.home, 'no-such-program'), IT_PORT: String(SITE_PORT + 500) })
  const begun = (m: { it: string }) => ['service.json', 'machine.json', 'backend'].filter((name) => existsSync(path.join(m.it, name)))
  /** The note a folder keeps of an add-on it put into Claude Code. No `claude` is on the PATH here, so it cannot be asked to take it out. */
  const noteAddon = (m: { it: string }) => {
    mkdirSync(path.join(m.it, 'addons'), { recursive: true })
    writeFileSync(path.join(m.it, 'addons', 'claude-code.json'), JSON.stringify({ installs: [{ version: '0.1.0', at: 1, env: {} }] }))
  }
  const NOTHING_STARTED = 'It is not set up in this folder, which holds only what an earlier use of It left there, so nothing was started.'
  const COULD_NOT_ASK = 'Claude Code could not be run from here, so its add-on was left as it is'

  test('on a machine that has never been set up it is a first run: the first thing it asks for is the backend program', async () => {
    // As the install script leaves a machine: the program's own files, and nothing of a machine
    const m = machine(false)
    mkdirSync(path.join(m.it, 'bin'))
    mkdirSync(path.join(m.it, 'addons'))
    writeFileSync(path.join(m.it, 'LICENSE.md'), 'the terms')
    writeFileSync(path.join(m.it, INSTALLATION_FILE), INSTALLATION)
    const ran = await run(m, ['setup', '--none', '--no-service'], noProgram(m))
    expect([ran.code, error(ran).code]).toEqual([1, 'backend_program'])
    expect(ran.err).not.toContain(NOTHING_STARTED)
  })

  test('in a folder a machine has left it takes that folder’s add-ons out and begins nothing, and `it logout` has tried to take them out already', async () => {
    const m = machine(false)
    const b = await backend(m)
    try {
      // A machine that joined the It at that address, with nothing set but its folder
      writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'test', key: {}, at: b.url, issuer: b.url }))
      noteAddon(m)
      // While it is one of the person's machines, `--none` takes add-ons out and tells the backend that none is wanted
      const still = await run(m, ['setup', '--none', '--no-service'], noProgram(m))
      expect(still.code).toBe(0)
      expect(b.asked.map((x) => [x.path, x.args])).toEqual([
        ['machines:choose', { harnesses: [], system: process.platform }],
        ['machines:inventory', { harnesses: [] }],
      ])
      expect(still.err).toContain(COULD_NOT_ASK)
      // Leaving takes the add-ons out too. This one could not be, so its note is kept for later
      const left = await run(m, ['logout'])
      expect([left.code, printed(left)]).toEqual([0, { ok: true }])
      expect(left.err).toContain(COULD_NOT_ASK)
      expect(begun(m)).toEqual([])
      expect(existsSync(path.join(m.it, 'addons', 'claude-code.json'))).toBe(true)
      const asked = b.asked.length
      // Afterwards `--none` is that taking out, tried again, and nothing more
      const ran = await run(m, ['setup', '--none', '--no-service'], noProgram(m))
      expect([ran.code, printed(ran)]).toEqual([0, { harnesses: [], wanted: [] }])
      expect(ran.err).toContain(COULD_NOT_ASK)
      expect(ran.err).toContain(NOTHING_STARTED)
      expect(begun(m)).toEqual([])
      // And still when the add-on is out, and the folder holds nothing of it any more
      rmSync(path.join(m.it, 'addons'), { recursive: true })
      const again = await run(m, ['setup', '--none'], noProgram(m))
      expect([again.code, printed(again)]).toEqual([0, { harnesses: [], wanted: [] }])
      expect(again.err).toContain(NOTHING_STARTED)
      expect(again.err).not.toContain(COULD_NOT_ASK)
      expect(begun(m)).toEqual([])
      expect(b.asked.length).toBe(asked)
      // Setting It up there is asked for in so many words, and is then a first run
      const plain = await run(m, ['setup', '--yes', '--no-service'], noProgram(m))
      expect([plain.code, error(plain).code]).toEqual([1, 'backend_program'])
    } finally {
      await b.close()
    }
  })

  test('in a folder with no settings that still has a note of an add-on it takes that out and begins nothing, then and afterwards', async () => {
    const m = machine(false)
    noteAddon(m)
    const ran = await run(m, ['setup', '--none'], noProgram(m))
    expect([ran.code, printed(ran)]).toEqual([0, { harnesses: [], wanted: [] }])
    expect(ran.err).toContain(COULD_NOT_ASK)
    expect(ran.err).toContain(NOTHING_STARTED)
    expect(begun(m)).toEqual([])
    // The folder is known for what it is once the add-on is out of it as well
    rmSync(path.join(m.it, 'addons'), { recursive: true })
    const again = await run(m, ['setup', '--none'], noProgram(m))
    expect(again.code).toBe(0)
    expect(again.err).toContain(NOTHING_STARTED)
    expect(begun(m)).toEqual([])
  })

  test('a damaged add-on record remains on disk and setup reports its error without beginning a service', async () => {
    const m = machine(false)
    noteAddon(m)
    const file = path.join(m.it, 'addons', 'claude-code.json')
    writeFileSync(file, 'not a readable installation record')
    const ran = await run(m, ['setup', '--none', '--no-service'], noProgram(m))
    expect(printed(ran)).toMatchObject({ wanted: [], harnesses: [{ id: 'claude-code', addon: 'error' }] })
    expect(ran.err).toContain('The installation record for Claude Code could not be read.')
    expect(readFileSync(file, 'utf8')).toBe('not a readable installation record')
    expect(begun(m)).toEqual([])
  })

  test('where the backend is named and this machine has not joined it, it takes add-ons out, begins nothing and asks the backend nothing', async () => {
    const m = machine(false)
    const b = await backend(m)
    try {
      const ran = await run(m, ['setup', '--none'], { ...b.env, ...noProgram(m) })
      expect([ran.code, printed(ran)]).toEqual([0, { harnesses: [], wanted: [] }])
      expect(begun(m)).toEqual([])
      expect(b.asked).toEqual([])
    } finally {
      await b.close()
    }
  })
})

describe.skipIf(process.platform === 'win32')('`it setup`, and which agent apps it connects', () => {
  const chose = (b: { asked: Asked[] }) => b.asked.filter((x) => x.path === 'machines:choose').map((x) => x.args.harnesses)
  const UNASKED =
    'There is no terminal here to ask at, so Pi was not connected. Run `it setup --all` to connect every agent app that was found, or `it setup --only pi` to connect the one named.'

  test('where there is no terminal to ask at, it connects nothing that was not connected, says what it found, and says which command connects it', async () => {
    const m = machine()
    const ran = pi(m)
    const b = await backend(m, (asked) => (asked.path === 'machines:me' ? { id: 'machine-1', name: 'test', wanted: [] } : null))
    try {
      const setup = await run(m, ['setup', '--no-service'], b.env)
      expect(setup.code).toBe(0)
      expect(setup.err).toContain('  Pi 0.82.0')
      expect(setup.err).toContain(UNASKED)
      expect(printed(setup)).toEqual({
        harnesses: [{ id: 'pi', version: '0.82.0', addon: 'not_connected' }],
        service: { registered: false, state: 'not installed' },
        hint: UNASKED,
      })
      // Pi was looked at, and nothing was put into it
      expect(ran().some((words) => words.startsWith('install'))).toBe(false)
      expect(chose(b)).toEqual([[]])
    } finally {
      await b.close()
    }
  })

  test('`--yes` answers yes for every app that would be asked about, and so do `--all` and `--only` for the ones they name', async () => {
    for (const flags of [['--yes'], ['--all'], ['--only', 'pi']]) {
      const m = machine()
      const ran = pi(m)
      const b = await backend(m, (asked) => (asked.path === 'machines:me' ? { id: 'machine-1', name: 'test', wanted: [] } : null))
      try {
        const setup = await run(m, ['setup', '--no-service', ...flags], b.env)
        expect([flags, setup.code]).toEqual([flags, 0])
        expect(printed(setup)).toEqual({
          harnesses: [{ id: 'pi', version: '0.82.0', addon: 'connected' }],
          // A Pi that was already running loads the add-on once it is started again
          addons: [{ id: 'pi', did: 'installed', restart: true }],
          service: { registered: false, state: 'not installed' },
          // What Pi's user is to do is said to the agent to pass on, whole
          next: AFTER_SETUP_TELLING(`this, word for word: “${PI_NOTE}”`),
          tell: `Tell the person this in your next message, word for word: “${PI_NOTE}”`,
        })
        expect(setup.err).not.toContain('There is no terminal here')
        expect([flags, ran().filter((words) => words.startsWith('install')).length, chose(b)]).toEqual([flags, 1, [['pi']]])
      } finally {
        await b.close()
      }
    }
  })

  test('setup says once, for an app it has just connected, that It reopens its closed conversations and where to turn that off, and says nothing of it where It does not', async () => {
    const SAID =
      'Auto-wake is on for Pi: when you use a page whose conversation is closed, It reopens the conversation and runs the agent on this machine with nobody watching.'
    const m = machine()
    pi(m)
    // It says which apps it reopens closed conversations of on this machine: as things stand when it is asked, and with its answer to the choice
    let wakes: { harness: string; since: number }[] | undefined
    const b = await backend(m, (asked) => {
      if (asked.path === 'machines:me') return { id: 'machine-1', name: 'test', wanted: [], ...(wakes ? { wakes } : {}) }
      if (asked.path !== 'machines:choose') return null
      wakes = [{ harness: 'pi', since: 1 }]
      return { wakes: ['pi'] }
    })
    try {
      const first = await run(m, ['setup', '--no-service', '--only', 'pi'], b.env)
      expect(first.code).toBe(0)
      expect(first.err).toContain(SAID)
      expect(first.err).toContain('You can turn it off for each app on the site’s Machines page.')
      // It was told what system this machine runs, with the choice
      expect(b.asked.filter((x) => x.path === 'machines:choose').map((x) => x.args)).toEqual([{ harnesses: ['pi'], system: process.platform }])
      // Run again, as every update runs it, with Pi connected already: not said a second time
      const again = await run(m, ['setup', '--no-service', '--only', 'pi'], b.env)
      expect([again.code, again.err.includes('Auto-wake')]).toEqual([0, false])
      // The machine was enrolled anew in the place of the one it was, and to It nothing is reopened on it yet. Pi's add-on is
      // in Pi as it was, and setup switches reopening on with the choice: said, since it is on from here on and was not before
      wakes = undefined
      const replaced = await run(m, ['setup', '--no-service', '--only', 'pi'], b.env)
      expect(replaced.code).toBe(0)
      expect(replaced.err).toContain(SAID)
    } finally {
      await b.close()
    }
    // An It that reopens nothing there (a Windows machine, an app switched off before), or one from before it said: nothing is said
    for (const answer of [{ wakes: [] }, null]) {
      const other = machine()
      pi(other)
      const quiet = await backend(other, (asked) =>
        asked.path === 'machines:me' ? { id: 'machine-1', name: 'test', wanted: [] } : asked.path === 'machines:choose' ? answer : null,
      )
      try {
        const setup = await run(other, ['setup', '--no-service', '--only', 'pi'], quiet.env)
        expect([setup.code, setup.err.includes('Auto-wake')]).toEqual([0, false])
      } finally {
        await quiet.close()
      }
    }
    // An It that refuses the choice with the system in it, as one from before it took that does, is told the choice alone
    const old = machine()
    pi(old)
    const refusing = await backend(old, (asked) => {
      if (asked.path === 'machines:me') return { id: 'machine-1', name: 'test', wanted: [] }
      if (asked.path === 'machines:choose' && 'system' in asked.args) return new Refusal({ code: 'invalid', message: 'Unexpected field system' })
      return null
    })
    try {
      const setup = await run(old, ['setup', '--no-service', '--only', 'pi'], refusing.env)
      expect(setup.code).toBe(0)
      expect(refusing.asked.filter((x) => x.path === 'machines:choose').map((x) => x.args)).toEqual([
        { harnesses: ['pi'], system: process.platform },
        { harnesses: ['pi'] },
      ])
    } finally {
      await refusing.close()
    }
  })

  test('with no terminal, what the person chose before stays chosen and what is connected stays connected, and neither is taken out', async () => {
    const m = machine()
    const ran = pi(m)
    let wanted: string[] = []
    const b = await backend(m, (asked) => (asked.path === 'machines:me' ? { id: 'machine-1', name: 'test', wanted } : null))
    try {
      expect((await run(m, ['setup', '--no-service', '--only', 'pi'], b.env)).code).toBe(0)
      // It has stopped knowing what was chosen, as after everything was erased, and Pi is still connected
      b.asked.length = 0
      const kept = await run(m, ['setup', '--no-service'], b.env)
      expect([kept.code, printed(kept).harnesses, chose(b)]).toEqual([0, [{ id: 'pi', version: '0.82.0', addon: 'connected' }], [['pi']]])
      expect(kept.err).not.toContain('There is no terminal here')
      expect(ran().some((words) => words.startsWith('remove'))).toBe(false)
      // And an app that was chosen and whose add-on has gone from it is given it again, as the connector would by itself
      rmSync(path.join(m.home, 'pi-has'))
      rmSync(path.join(m.it, 'addons'), { recursive: true })
      wanted = ['pi']
      b.asked.length = 0
      const again = await run(m, ['setup', '--no-service'], b.env)
      expect([again.code, printed(again).harnesses, chose(b)]).toEqual([0, [{ id: 'pi', version: '0.82.0', addon: 'connected' }], [['pi']]])
    } finally {
      await b.close()
    }
  })

  test('run from an agent’s conversation, `--only` connects the app it names and leaves the apps already connected as they are', async () => {
    const m = machine()
    const ran = pi(m)
    writeFileSync(path.join(m.bin, 'opencode'), '#!/bin/sh\necho 1.18.32\n', { mode: 0o755 })
    let wanted: string[] = []
    const b = await backend(m, (asked) => {
      if (asked.path === 'machines:choose') wanted = asked.args.harnesses as string[]
      return asked.path === 'machines:me' ? { id: 'machine-1', name: 'test', wanted } : null
    })
    try {
      // Pi is connected first, as by an agent in Pi following the install guide
      expect((await run(m, ['setup', '--no-service', '--only', 'pi'], { ...b.env, PI_SESSION_ID: 'pi-1' })).code).toBe(0)
      // Then an agent in OpenCode follows the same guide, and names its own app alone
      const second = await run(m, ['setup', '--no-service', '--only', 'opencode'], { ...b.env, OPENCODE_SESSION_ID: 'ses_1' })
      expect(second.code).toBe(0)
      expect(printed(second).harnesses).toEqual([
        { id: 'opencode', version: '1.18.32', addon: 'connected' },
        { id: 'pi', version: '0.82.0', addon: 'connected' },
      ])
      // It is told of both, so that the service does not take Pi out again by itself, and Pi was not touched
      expect(wanted.sort()).toEqual(['opencode', 'pi'])
      expect(ran().some((words) => words.startsWith('remove'))).toBe(false)
      expect(second.err).not.toContain('disconnecting Pi')
      expect(second.err).toContain(
        'Pi stays connected, since `--only` and `--without` leave as it is every app they do not name. `it setup --without pi` disconnects it.',
      )
      expect(second.err).not.toContain('no longer connected')
    } finally {
      await b.close()
    }
  })

  // Whichever app an agent installs It from, what it is told to pass on is that app's own note,
  // whole, in the step that gives the pairing link and again as the last thing setup prints
  const passedOn = (setup: Awaited<ReturnType<typeof run>>, note: string) => {
    expect(setup.code).toBe(0)
    expect(printed(setup).next).toBe(AFTER_SETUP_TELLING(`this, word for word: “${note}”`))
    expect(printed(setup).tell).toBe(`Tell the person this in your next message, word for word: “${note}”`)
    expect(setup.err).toContain('For the agent that ran this: the person sees only what you say, and not what setup printed.')
    expect(setup.err.trimEnd().endsWith(`Tell them this in your next message, word for word:\n\n${note.replace(/^/gm, '  ')}`)).toBe(true)
  }
  const mine = (m: ReturnType<typeof machine>) => backend(m, (asked) => (asked.path === 'machines:me' ? { id: 'machine-1', name: 'test', wanted: [] } : null))

  test('run from a Pi conversation that has not loaded the add-on, it tells the agent to pass on the words that load it there, /reload, and not only where Pi was just connected', async () => {
    const m = machine()
    pi(m)
    const b = await mine(m)
    try {
      // Pi sets PI_SESSION_ID for the commands its agent runs, and It's add-on, once it runs there, IT_PI_SESSION
      const inPi = { ...b.env, PI_SESSION_ID: 'pi-1' }
      const first = await run(m, ['setup', '--no-service', '--only', 'pi'], inPi)
      passedOn(first, PI_RELOAD)
      // It takes the place of Pi's general note in what the agent passes on, as Claude Code's and Codex's do
      expect(printed(first).next).not.toContain(PI_NOTE)
      // Asked again in the same conversation, which has still not loaded it, the same is said: Pi is connected already, and that changes nothing here
      passedOn(await run(m, ['setup', '--no-service', '--only', 'pi'], inPi), PI_RELOAD)
      // Once the add-on runs in the conversation, nothing is left to say of it
      const loaded = await run(m, ['setup', '--no-service', '--only', 'pi'], { ...inPi, IT_PI_SESSION: 'pi-1' })
      expect([loaded.code, printed(loaded).next, printed(loaded).tell]).toEqual([0, AFTER_SETUP, undefined])
      expect(loaded.err).not.toContain('/reload')
    } finally {
      await b.close()
    }
  })

  test('run from an OpenCode conversation, it tells the agent to pass on OpenCode’s note, whole: to restart it, and to send a message in a saved conversation', async () => {
    const m = machine()
    writeFileSync(path.join(m.bin, 'opencode'), '#!/bin/sh\necho 1.18.32\n', { mode: 0o755 })
    const b = await mine(m)
    try {
      const setup = await run(m, ['setup', '--no-service', '--only', 'opencode'], { ...b.env, OPENCODE_SESSION_ID: 'ses_1' })
      expect(printed(setup).harnesses).toEqual([{ id: 'opencode', version: '1.18.32', addon: 'connected' }])
      passedOn(
        setup,
        'OpenCode: If OpenCode is open, restart it: it reads its plugins when it starts.\nA saved conversation you open in OpenCode starts listening once you send a message in it.',
      )
    } finally {
      await b.close()
    }
  })

  test('run from a Hermes conversation, it tells the agent to pass on Hermes’s note, whole: to restart it, the command that lets clicks in, and to send a message in a saved conversation opened again', async () => {
    const m = machine()
    // A Hermes that says nothing when a saved conversation is opened again
    hermes(m, '0.23.0')
    const b = await mine(m)
    try {
      const setup = await run(m, ['setup', '--no-service', '--only', 'hermes'], { ...b.env, HERMES_SESSION_ID: '20261110_120000_abcd' })
      expect(printed(setup).harnesses).toEqual([{ id: 'hermes', version: '0.23.0', addon: 'connected' }])
      const note = `Hermes Agent: ${afterHermes('0.23.0')}`
      passedOn(setup, note)
      // The three things an agent in Hermes was seen to pass on only the first of
      expect(note).toContain('If Hermes is open, restart it')
      expect(note).toContain('\n    hermes config set plugins.entries.it-bridge.allow_gateway_injection true\n')
      expect(note).toContain('\nA saved conversation you open again starts listening once you send a message in it.\n')
    } finally {
      await b.close()
    }
  })

  test('run from a Codex conversation, it tells the agent to pass on Codex’s note: to start Codex again now, and to ask for the tour once it is back', async () => {
    const m = machine()
    // A stand-in for Codex's own command: it keeps a marketplace and its one plugin, and lists them as Codex does
    const kept = path.join(m.home, 'codex-kept.json')
    writeFileSync(
      path.join(m.bin, 'codex'),
      `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path')
const kept = ${JSON.stringify(kept)}
const has = fs.existsSync(kept) ? JSON.parse(fs.readFileSync(kept, 'utf8')) : {}
const words = process.argv.slice(2), said = words.join(' ')
const keep = () => fs.writeFileSync(kept, JSON.stringify(has))
const source = () => path.join(has.from, 'plugins/it-bridge')
if (said === '--version') console.log('codex-cli 0.167.0')
else if (said === 'plugin marketplace list --json') console.log(JSON.stringify({ marketplaces: has.from ? [{ name: 'it', root: has.from }] : [] }))
else if (said === 'plugin list --marketplace it --json') {
  const entry = { pluginId: 'it-bridge@it', name: 'it-bridge', marketplaceName: 'it', enabled: Boolean(has.on), installed: Boolean(has.on), source: { source: 'local', path: has.from ? source() : '' } }
  console.log(JSON.stringify({ installed: has.from && has.on ? [entry] : [], available: has.from && !has.on ? [entry] : [] }))
} else if (said === 'plugin list --marketplace it') {
  if (!has.from) console.log('No plugins found in marketplace \`it\`.')
  else console.log('PLUGIN        STATUS              VERSION  SOURCE\\n' + (has.on ? 'it-bridge@it  installed, enabled  0.1.0    ' : 'it-bridge@it  not installed           ') + source())
} else if (words.length === 4 && said.startsWith('plugin marketplace add ')) { has.from = words[3]; keep() }
else if (said === 'plugin add it-bridge@it') { has.on = true; keep() }
else { console.error('the stand-in does not know ' + said); process.exit(2) }
`,
      { mode: 0o755 },
    )
    const b = await mine(m)
    try {
      const setup = await run(m, ['setup', '--no-service', '--only', 'codex'], {
        ...b.env,
        CODEX_THREAD_ID: 'thread-1',
        CODEX_HOME: path.join(m.home, 'codex'),
      })
      expect(setup.code).toBe(0)
      // Codex has yet to run It's hooks, which it does once it is started again and they are trusted
      const said = printed(setup)
      expect(said.harnesses).toMatchObject([{ id: 'codex', version: '0.167.0', addon: 'needs_approval' }])
      // What is to be done in this conversation takes the place of Codex's general note, with what to ask for once Codex is back
      const note =
        'Quit Codex and start it again now, then choose “Trust all and continue” when it asks to review hooks. Until then, Codex may ask you to approve every `it` command I run, and It’s hooks don’t run. In a terminal, `codex resume --last` brings this chat back. Once Codex is back, say “Give me the It tour.”'
      // Starting Codex again ends the agent's turn, so the tour is left until it is back
      expect(said.next).toContain(
        `Run \`it site\`, which opens It in a browser on this computer where it can, and write the person one message that gives them the link it prints and tells them this, word for word: “${note}” Then end your turn, and do not run \`it tour\` yet`,
      )
      expect(said.tell).toBe(`Tell the person this in your next message, word for word: “${note}”`)
      expect(Object.keys(said).pop()).toBe('tell')
      expect(setup.err.trimEnd().endsWith(`Tell them this in your next message, word for word:\n\n  ${note}`)).toBe(true)
    } finally {
      await b.close()
    }
  })

  test('run from an agent’s conversation, `--only` keeps an app the person chose though its command was not found this once', async () => {
    const m = machine()
    writeFileSync(path.join(m.bin, 'opencode'), '#!/bin/sh\necho 1.18.32\n', { mode: 0o755 })
    const chose: string[][] = []
    const b = await backend(m, (asked) => {
      if (asked.path === 'machines:choose') chose.push(asked.args.harnesses as string[])
      // Pi was chosen on this machine, and its command is not on the PATH the agent runs with
      return asked.path === 'machines:me' ? { id: 'machine-1', name: 'test', wanted: ['pi'] } : null
    })
    try {
      const setup = await run(m, ['setup', '--no-service', '--only', 'opencode'], { ...b.env, OPENCODE_SESSION_ID: 'ses_1' })
      expect(setup.code).toBe(0)
      // It is told that Pi is still chosen, so that the service does not take Pi's add-on out
      expect(chose.map((c) => [...c].sort())).toEqual([['opencode', 'pi']])
      // And Pi, which was not found, is not said to be connected
      expect(setup.err).toContain('Pi stays as it was, since `--only` and `--without` leave as it is every app they do not name.')
    } finally {
      await b.close()
    }
  })

  test('an app that could not be looked at after `--without` took it out is not said to be disconnected', async () => {
    const m = machine()
    pi(m)
    writeFileSync(path.join(m.bin, 'opencode'), '#!/bin/sh\necho 1.18.32\n', { mode: 0o755 })
    const b = await backend(m, (asked) => (asked.path === 'machines:me' ? { id: 'machine-1', name: 'test', wanted: [] } : null))
    try {
      expect((await run(m, ['setup', '--no-service', '--only', 'pi'], b.env)).code).toBe(0)
      // A Pi whose command stops answering once it is asked to remove the add-on, which it keeps
      writeFileSync(
        path.join(m.bin, 'pi'),
        [
          '#!/bin/sh',
          'PATH=/bin:/usr/bin',
          '[ -f "$HOME/pi-broken" ] && exit 1',
          'case "$1" in',
          '  --version) echo 0.82.0 ;;',
          '  remove) touch "$HOME/pi-broken" ;;',
          '  list) [ -f "$HOME/pi-has" ] && cat "$HOME/pi-has" ;;',
          'esac',
          'exit 0',
          '',
        ].join('\n'),
      )
      const narrower = await run(m, ['setup', '--no-service', '--only', 'opencode', '--without', 'pi'], b.env)
      expect(narrower.err).toContain('disconnecting Pi')
      expect(narrower.err).not.toContain('Pi is no longer connected')
      expect(narrower.out).not.toContain('Pi is no longer connected')
    } finally {
      await b.close()
    }
  })

  /** A machine with Pi and OpenCode, and a backend that keeps what it is told was chosen. */
  const twoApps = async () => {
    const m = machine()
    const ran = pi(m)
    writeFileSync(path.join(m.bin, 'opencode'), '#!/bin/sh\necho 1.18.32\n', { mode: 0o755 })
    let wanted: string[] = []
    const b = await backend(m, (asked) => {
      if (asked.path === 'machines:choose') wanted = asked.args.harnesses as string[]
      return asked.path === 'machines:me' ? { id: 'machine-1', name: 'test', wanted } : null
    })
    const states = (setup: Awaited<ReturnType<typeof run>>) =>
      Object.fromEntries(printed(setup).harnesses.map((h: { id: string; addon: string }) => [h.id, h.addon]))
    return { m, ran, b, states, wanted: () => [...wanted].sort() }
  }

  test('with one app connected, `--only` the other connects it and leaves the first connected, and says so with how to disconnect it', async () => {
    const { m, ran, b, states, wanted } = await twoApps()
    try {
      expect((await run(m, ['setup', '--no-service', '--only', 'pi'], b.env)).code).toBe(0)
      const second = await run(m, ['setup', '--no-service', '--only', 'opencode'], b.env)
      expect(second.code).toBe(0)
      expect(states(second)).toEqual({ opencode: 'connected', pi: 'connected' })
      // It is told of both, so that the service does not take Pi out again by itself, and Pi's add-on was not taken out
      expect(wanted()).toEqual(['opencode', 'pi'])
      expect(ran().some((words) => words.startsWith('remove'))).toBe(false)
      expect(second.err).not.toContain('disconnecting Pi')
      expect(second.err).toContain(
        'Pi stays connected, since `--only` and `--without` leave as it is every app they do not name. `it setup --without pi` disconnects it.',
      )
      expect(second.err).not.toContain('no longer connected')
    } finally {
      await b.close()
    }
  })

  test('with both apps connected, `--only` one of them leaves both connected', async () => {
    const { m, ran, b, states, wanted } = await twoApps()
    try {
      expect((await run(m, ['setup', '--no-service', '--only', 'pi,opencode'], b.env)).code).toBe(0)
      const narrower = await run(m, ['setup', '--no-service', '--only', 'opencode'], b.env)
      expect(narrower.code).toBe(0)
      expect(states(narrower)).toEqual({ opencode: 'connected', pi: 'connected' })
      expect(wanted()).toEqual(['opencode', 'pi'])
      expect(ran().some((words) => words.startsWith('remove'))).toBe(false)
      expect(narrower.err).not.toContain('no longer connected')
    } finally {
      await b.close()
    }
  })

  test('`--only` leaves an app that was not connected as it was', async () => {
    const { m, ran, b, states, wanted } = await twoApps()
    try {
      const setup = await run(m, ['setup', '--no-service', '--only', 'opencode'], b.env)
      expect(setup.code).toBe(0)
      expect(states(setup)).toEqual({ opencode: 'connected', pi: 'not_connected' })
      expect(wanted()).toEqual(['opencode'])
      expect(ran().some((words) => words.startsWith('install'))).toBe(false)
      expect(setup.err).not.toContain('stays connected')
    } finally {
      await b.close()
    }
  })

  test('`--only` another app brings an add-on that it leaves connected up to date, as a plain setup would', async () => {
    const { m, ran, b, states } = await twoApps()
    try {
      expect((await run(m, ['setup', '--no-service', '--only', 'pi'], b.env)).code).toBe(0)
      // Pi's add-on as an earlier It put it in
      const stamp = path.join(m.it, 'addons', 'pi.json')
      const note = JSON.parse(readFileSync(stamp, 'utf8')) as { installs: { version: string; by?: string }[] }
      writeFileSync(stamp, JSON.stringify({ ...note, installs: note.installs.map((i) => ({ ...i, version: '0.0.1', by: '0.0.1' })) }))
      const installs = ran().filter((words) => words.startsWith('install')).length
      const second = await run(m, ['setup', '--no-service', '--only', 'opencode'], b.env)
      expect(second.code).toBe(0)
      expect(states(second)).toEqual({ opencode: 'connected', pi: 'connected' })
      expect(ran().filter((words) => words.startsWith('install')).length).toBe(installs + 1)
      expect(ran().some((words) => words.startsWith('remove'))).toBe(false)
    } finally {
      await b.close()
    }
  })

  test('`--without` disconnects the app it names, leaves the others connected, and says what that means for the person and how to have it back', async () => {
    const { m, ran, b, states, wanted } = await twoApps()
    try {
      expect((await run(m, ['setup', '--no-service', '--only', 'pi,opencode'], b.env)).code).toBe(0)
      const without = await run(m, ['setup', '--no-service', '--without', 'pi'], b.env)
      expect(without.code).toBe(0)
      expect(states(without)).toEqual({ opencode: 'connected', pi: 'not_connected' })
      expect(wanted()).toEqual(['opencode'])
      expect(ran().some((words) => words.startsWith('remove'))).toBe(true)
      const GONE =
        'Pi is no longer connected: what you do on a page that one of its conversations made no longer reaches that conversation. `it setup --only pi` connects it again.'
      expect(without.err).toContain(GONE)
      expect(without.err).toContain('OpenCode stays connected, since `--only` and `--without` leave as it is every app they do not name.')
      // And whoever ran it is told to pass it on, whole, with the rest of what is left for the person
      expect(printed(without).tell).toContain(GONE)
      expect(printed(without).next).toContain(GONE)
      // The command it gives connects Pi again, and leaves OpenCode connected
      const again = await run(m, ['setup', '--no-service', '--only', 'pi'], b.env)
      expect(states(again)).toEqual({ opencode: 'connected', pi: 'connected' })
    } finally {
      await b.close()
    }
  })

  test('`--without` an app that is not connected changes nothing in it', async () => {
    const { m, ran, b, states, wanted } = await twoApps()
    try {
      expect((await run(m, ['setup', '--no-service', '--only', 'opencode'], b.env)).code).toBe(0)
      const without = await run(m, ['setup', '--no-service', '--without', 'pi'], b.env)
      expect(without.code).toBe(0)
      expect(states(without)).toEqual({ opencode: 'connected', pi: 'not_connected' })
      expect(wanted()).toEqual(['opencode'])
      expect(ran().some((words) => words.startsWith('install') || words.startsWith('remove'))).toBe(false)
      expect(without.err).not.toContain('no longer connected')
      expect(without.err).toContain('Pi was not connected, so `--without` left it as it was.')
    } finally {
      await b.close()
    }
  })

  test('`--none` disconnects every app', async () => {
    const { m, b, states, wanted } = await twoApps()
    try {
      expect((await run(m, ['setup', '--no-service', '--only', 'pi,opencode'], b.env)).code).toBe(0)
      const none = await run(m, ['setup', '--no-service', '--none'], b.env)
      expect(none.code).toBe(0)
      expect(states(none)).toEqual({ opencode: 'not_connected', pi: 'not_connected' })
      expect(wanted()).toEqual([])
    } finally {
      await b.close()
    }
  })

  test('`--only` an app that is not on this machine connects nothing, and leaves the connected app connected', async () => {
    const { m, ran, b, states, wanted } = await twoApps()
    try {
      expect((await run(m, ['setup', '--no-service', '--only', 'pi'], b.env)).code).toBe(0)
      const missing = await run(m, ['setup', '--no-service', '--only', 'codex'], b.env)
      expect(states(missing)).toEqual({ opencode: 'not_connected', pi: 'connected' })
      expect(missing.err).toContain('Codex was not found on this machine.')
      expect(wanted()).toEqual(['codex', 'pi'])
      expect(ran().some((words) => words.startsWith('remove'))).toBe(false)
    } finally {
      await b.close()
    }
  })

  test('where It cannot be asked what was chosen, `--only` and `--without` change nothing', async () => {
    const m = machine()
    const ran = pi(m)
    writeFileSync(path.join(m.bin, 'opencode'), '#!/bin/sh\necho 1.18.32\n', { mode: 0o755 })
    let failing = false
    const chose: string[][] = []
    const b = await backend(m, (asked) => {
      if (asked.path === 'machines:choose') chose.push(asked.args.harnesses as string[])
      if (asked.path !== 'machines:me') return null
      return failing ? SERVER_ERROR : { id: 'machine-1', name: 'test', wanted: chose.at(-1) ?? [] }
    })
    try {
      expect((await run(m, ['setup', '--no-service', '--only', 'pi'], b.env)).code).toBe(0)
      failing = true
      const choices = chose.length
      for (const words of [
        ['--only', 'opencode'],
        ['--without', 'opencode'],
      ]) {
        const refused = await run(m, ['setup', '--no-service', ...words], b.env)
        expect(refused.code).not.toBe(0)
      }
      expect(chose.length).toBe(choices)
      expect(ran().some((words) => words.startsWith('remove'))).toBe(false)
      expect(existsSync(path.join(m.home, 'pi-has'))).toBe(true)
    } finally {
      await b.close()
    }
  })

  test('`--without` is refused, with nothing changed, beside `--all` or `--none`, for an app named by `--only` too, and for an app It does not know', async () => {
    const { m, ran, b } = await twoApps()
    try {
      expect((await run(m, ['setup', '--no-service', '--only', 'pi'], b.env)).code).toBe(0)
      const before = ran().length
      for (const [words, said] of [
        [['--without', 'pi', '--none'], '--without cannot be given with --none.'],
        [['--without', 'pi', '--all'], '--without cannot be given with --all.'],
        [['--only', 'pi', '--without', 'pi'], 'pi cannot be named by both --only and --without.'],
        [['--without', 'nonesuch'], 'Not an agent app It knows: nonesuch'],
        [['--without', ''], '--without names the agent apps to disconnect.'],
      ] as const) {
        const refused = await run(m, ['setup', '--no-service', ...words], b.env)
        expect([refused.code, refused.err]).toEqual([2, expect.stringContaining(said)])
      }
      expect(ran().length).toBe(before)
    } finally {
      await b.close()
    }
  })

  test('`it setup --none` where It is set up takes the add-ons out and leaves the background service as it is, neither registering it nor starting it again', async () => {
    // A machine that joined an It, with its background service registered and running, and Pi connected
    const m = machine(false)
    const ran = pi(m)
    // What the system's own commands were asked, each time one was run
    const calls = path.join(m.home, 'system-was-asked')
    for (const name of ['systemctl', 'loginctl', 'launchctl']) {
      writeFileSync(path.join(m.bin, name), `#!/bin/sh\necho "${name} $*" >> '${calls}'\ncase " $* " in ${SAYS_IT_RUNS} esac\nexit 0\n`)
      chmodSync(path.join(m.bin, name), 0o755)
    }
    const b = await backend(m, (asked) => (asked.path === 'machines:me' ? { id: 'machine-1', name: 'test', wanted: ['pi'] } : null))
    try {
      writeFileSync(path.join(m.it, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'test', key: {}, at: b.url, issuer: b.url }))
      expect((await run(m, ['setup', '--only', 'pi', '--no-service'])).code).toBe(0)
      expect((await run(m, ['service', 'install'])).code).toBe(0)
      const registered =
        process.platform === 'linux' ? path.join(m.home, '.config/systemd/user/it.service') : path.join(m.home, 'Library/LaunchAgents/dev.it.plist')
      const definition = readFileSync(registered, 'utf8')
      const asked = () => readFileSync(calls, 'utf8').trim().split('\n')
      const before = asked().length
      b.asked.length = 0
      const none = await run(m, ['setup', '--none'])
      expect(none.code).toBe(0)
      // Pi's add-on is out, and It was told that none is wanted
      expect(ran().some((words) => words.startsWith('remove'))).toBe(true)
      expect(chose(b)).toEqual([[]])
      expect(printed(none)).toEqual({
        harnesses: [{ id: 'pi', version: '0.82.0', addon: 'not_connected' }],
        service: { registered: true, state: expect.any(String), where: registered },
      })
      // The system was asked how the service is, and to do nothing: what is registered is as it was
      expect(
        asked()
          .slice(before)
          .filter((line) => !/ is-active | is-enabled | print | print-disabled /.test(`${line} `)),
      ).toEqual([])
      expect(readFileSync(registered, 'utf8')).toBe(definition)
      expect(none.err).not.toMatch(/It runs in the background|registered as a background service|It’s site is at/)
    } finally {
      await b.close()
    }
  })

  test('an app whose add-on is held back, or one It does not know, named to `--only` on a machine that is not set up, is refused before anything is begun there', async () => {
    // As the install script leaves a machine. A first run asks for the backend program before
    // anything else, and here there is none to be had: a setup that got that far would end saying so
    const m = machine(false)
    const first = { IT_BACKEND_BIN: path.join(m.home, 'no-such-program'), IT_PORT: String(SITE_PORT + 500) }
    const releaseFile = path.join(m.it, 'releases.json')
    const releaseBefore = JSON.stringify({ base: 'https://example.invalid/original' })
    writeFileSync(releaseFile, releaseBefore)
    Object.assign(first, { IT_INSTALL_BASE: 'https://example.invalid/replacement' })
    const begun = () => ['service.json', 'machine.json', 'backend'].filter((name) => existsSync(path.join(m.it, name)))
    const held = await run(m, ['setup', '--only', 'openclaw', '--no-service'], first)
    expect([held.code, error(held).code]).toEqual([2, 'invalid'])
    expect(readFileSync(releaseFile, 'utf8')).toBe(releaseBefore)
    expect(error(held).message).toMatch(/has not yet been tried in a chat channel.*run `IT_EXPERIMENTAL=openclaw it setup` once\.$/)
    const unknown = await run(m, ['setup', '--only', 'pi,no-such-app', '--no-service'], first)
    expect([unknown.code, error(unknown).message]).toEqual([2, 'Not an agent app It knows: no-such-app'])
    expect(readFileSync(releaseFile, 'utf8')).toBe(releaseBefore)
    expect(begun()).toEqual([])
    // Asked for by a person at a terminal, who is led step by step, it is refused before the first step
    if (python) {
      const led = await atTerminal(m, ['setup', '--only', 'openclaw', '--no-service'], first)
      expect(led.code).toBe(2)
      expect(led.shown).toContain('run `IT_EXPERIMENTAL=openclaw it setup` once')
      expect(led.shown).not.toContain('Backend program')
      expect(begun()).toEqual([])
    }
    // Asked for by name with the variable, it is not refused, and the setup goes on to its first step
    const asked = await run(m, ['setup', '--only', 'openclaw', '--no-service'], { ...first, IT_EXPERIMENTAL: 'openclaw' })
    expect([asked.code, error(asked).code]).toEqual([1, 'backend_program'])
  })
})

describe.skipIf(process.platform === 'win32')('`it setup`, and whether an agent will find `it`', () => {
  /**
   * Sets It up twice where SHELL names `shell` and .zshenv sends zsh to a folder other than the
   * home, without exporting ZDOTDIR: first with It's line only in the file `unused` names, which a
   * new zsh does not read, and then with the line also in the .zshrc it does read, after what
   * `zshrc` holds there already.
   */
  async function zshProof(shell: (m: ReturnType<typeof machine>) => string, unused: (m: ReturnType<typeof machine>) => string, zshrc = '') {
    const m = machine()
    const dir = path.join(m.home, 'zsh-files')
    mkdirSync(dir)
    writeFileSync(path.join(m.home, '.zshenv'), `ZDOTDIR='${dir}'\n`)
    if (zshrc) writeFileSync(path.join(dir, '.zshrc'), zshrc)
    const line = `export PATH='${path.join(m.it, 'bin')}':"$PATH"`
    mkdirSync(path.dirname(unused(m)), { recursive: true })
    writeFileSync(unused(m), `${line}\n`)
    const b = await backend({ it: m.it })
    try {
      const env = { ...b.env, SHELL: shell(m) }
      const notRead = await run(m, ['setup', '--yes', '--no-service'], env)
      expect(notRead.code).toBe(0)
      expect(notRead.err).toContain('`it` is not on your PATH yet')
      writeFileSync(path.join(dir, '.zshrc'), `${zshrc}${line}\n`)
      const read = await run(m, ['setup', '--yes', '--no-service'], env)
      expect(read.code).toBe(0)
      expect(read.err).not.toContain('`it` is not on your PATH yet')
    } finally {
      await b.close()
    }
  }
  test.skipIf(!zsh)('does not accept an unused zsh profile as proof that a new terminal will find It', () =>
    zshProof(
      () => zsh!,
      (m) => path.join(m.home, '.zshrc'),
    ),
  )
  test.skipIf(!zsh)('does not accept the profile of a folder that .zshrc moves ZDOTDIR to, after zsh has read .zshrc', () =>
    zshProof(
      () => zsh!,
      (m) => path.join(m.home, 'elsewhere', '.zshrc'),
      'ZDOTDIR="$HOME/elsewhere"\n',
    ),
  )
  test('does not accept an unused zsh profile, where a stand-in for zsh says which folder it reads', () =>
    zshProof(
      (m) => standInZsh(path.join(m.home, 'stand-in')),
      (m) => path.join(m.home, '.zshrc'),
    ))

  test('says that It’s folder of programs is not on the PATH, with the line that puts it there, and says nothing once it is', async () => {
    // A home with an apostrophe in its name: the line must still be one a shell reads as meant
    const m = machine()
    const odd = path.join(m.home, "o'neil")
    mkdirSync(odd)
    writeFileSync(path.join(odd, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'test', key: {} }))
    const b = await backend({ it: odd })
    try {
      const ran = await run(m, ['setup', '--yes', '--no-service'], { ...b.env, IT_HOME: odd })
      expect(ran.code).toBe(0)
      expect(ran.err).toContain('`it` is not on your PATH yet, so an agent that runs it by name will not find it.')
      const line = /^ {2}(export PATH=.*)$/m.exec(ran.err)![1]!
      expect(line).toBe(`export PATH='${path.join(m.home, 'o')}'\\''${path.join('neil', 'bin')}':"$PATH"`)
      // Read by a shell, the line puts the folder first, and the launcher that setup left there is found by its name
      expect(existsSync(path.join(odd, 'bin', 'it'))).toBe(true)
      const found = execFileSync('/bin/sh', ['-c', `PATH=/usr/bin:/bin; ${line}; command -v it`])
        .toString()
        .trim()
      expect(found).toBe(path.join(odd, 'bin', 'it'))
      const onPath = await run(m, ['setup', '--yes', '--no-service'], { ...b.env, IT_HOME: odd, PATH: `${m.bin}${path.delimiter}${path.join(odd, 'bin')}` })
      expect(onPath.err).not.toContain('PATH')
      // The install script has written that line into a file the shell reads: every new terminal has the folder, this
      // program's own PATH does not, as when an agent installs It and sets it up in one go, and nothing is left to say
      writeFileSync(path.join(m.home, '.profile'), `# mine\n\n# It\n${line}\n`)
      const later = await run(m, ['setup', '--yes', '--no-service'], { ...b.env, IT_HOME: odd })
      expect(later.code).toBe(0)
      expect(later.err).not.toContain('PATH')
      // A line for another folder is not this one's
      writeFileSync(path.join(m.home, '.profile'), `export PATH='/somewhere/else/bin':"$PATH"\n`)
      const other = await run(m, ['setup', '--yes', '--no-service'], { ...b.env, IT_HOME: odd })
      expect(other.err).toContain('`it` is not on your PATH yet')
    } finally {
      await b.close()
    }
  })

  /** What setup says of the PATH where SHELL names `shell`, given whatever else `env` sets. */
  async function saidOfPath(m: ReturnType<typeof machine>, b: Awaited<ReturnType<typeof backend>>, shell: string, env: Record<string, string> = {}) {
    const ran = await run(m, ['setup', '--yes', '--no-service'], { ...b.env, SHELL: shell, ...env })
    expect(ran.code).toBe(0)
    return ran.err
  }
  /** The install script's line for the machine's folder, written into its `.profile` as the script writes it. */
  function lineInProfile(m: ReturnType<typeof machine>) {
    const line = `export PATH='${path.join(m.it, 'bin')}':"$PATH"`
    writeFileSync(path.join(m.home, '.profile'), `\n# It\n${line}\n`)
    return line
  }
  /** What setup says to someone whose shell It does not know: the folder, and no line. */
  const FOLDER_TO_ADD = (m: ReturnType<typeof machine>, shell: string) =>
    `\`it\` is not on your PATH yet, so an agent that runs it by name will not find it. Add this folder to the PATH in the file ${shell} reads when it starts, then open a new terminal:\n\n  ${path.join(m.it, 'bin')}\n`

  test('does not accept the line in .profile as proof where the shell is nushell, elvish, xonsh, csh or tcsh, which never read .profile, and names the folder with no line in another shell’s words', async () => {
    const m = machine()
    lineInProfile(m)
    const b = await backend({ it: m.it })
    try {
      for (const shell of ['/usr/bin/nu', '/usr/bin/elvish', '/usr/bin/xonsh', '/bin/csh', '/bin/tcsh']) {
        const said = await saidOfPath(m, b, shell)
        expect(said, shell).toContain(FOLDER_TO_ADD(m, `your shell, ${path.basename(shell)},`))
        expect(said, shell).not.toContain('export PATH')
      }
    } finally {
      await b.close()
    }
  })

  test('accepts the line in .profile as proof where the shell is sh, dash, ash or a Korn shell, which read .profile as a login shell, and offers the line where it is not there', async () => {
    const m = machine()
    const line = lineInProfile(m)
    const b = await backend({ it: m.it })
    try {
      for (const shell of ['/bin/sh', '/usr/bin/dash', '/bin/ash', '/bin/ksh', '/usr/bin/ksh93', '/bin/mksh', '/usr/local/bin/oksh', '/bin/posh'])
        expect(await saidOfPath(m, b, shell), shell).not.toContain('PATH')
      rmSync(path.join(m.home, '.profile'))
      expect(await saidOfPath(m, b, '/bin/ksh')).toContain(
        `Add this line to the file your shell reads when it starts, then open a new terminal:\n\n  ${line}\n`,
      )
    } finally {
      await b.close()
    }
  })

  test('says to a shell It does not know that `it` is not on the PATH yet and names the folder to add, with no `export` line, and does not repeat a name it cannot print', async () => {
    const m = machine()
    lineInProfile(m)
    const b = await backend({ it: m.it })
    try {
      const said = await saidOfPath(m, b, '/opt/shells/some-shell')
      expect(said).toContain(FOLDER_TO_ADD(m, 'your shell, some-shell,'))
      expect(said).not.toContain('export')
      // A name with more in it than a name has is not written out to the terminal
      const odd = await saidOfPath(m, b, '/opt/shells/odd \u001b[31mshell')
      expect(odd).toContain(FOLDER_TO_ADD(m, 'your shell'))
      expect(odd).not.toContain('export')
      expect(odd).not.toContain('\u001b')
    } finally {
      await b.close()
    }
  })

  test('where the install script lent its folder to the PATH of the setup it started, in a terminal that did not have it, still says so to a shell It does not know', async () => {
    const m = machine()
    lineInProfile(m)
    const b = await backend({ it: m.it })
    try {
      const lent = { PATH: `${m.bin}${path.delimiter}${path.join(m.it, 'bin')}`, IT_INSTALL_ON_PATH: '0' }
      expect(await saidOfPath(m, b, '/usr/bin/nu', lent)).toContain(FOLDER_TO_ADD(m, 'your shell, nu,'))
      // A shell whose file holds the line has the folder in every new terminal, and one whose terminal had the folder already has it
      expect(await saidOfPath(m, b, '/usr/bin/dash', lent)).not.toContain('PATH')
      expect(await saidOfPath(m, b, '/usr/bin/nu', { ...lent, IT_INSTALL_ON_PATH: '1' })).not.toContain('PATH')
    } finally {
      await b.close()
    }
  })
})

describe('whether what the person does arrives by itself, as a page’s command tells its agent', () => {
  const claude = '11111111-2222-4333-8444-555555555555'
  /**
   * A connector that answers `/route` as given, and says what it was asked. At a port, as the
   * connector is on Windows, where a socket's path is no way in: each answer sealed with the
   * token, as the connector seals what it answers at a port. With `after`, it says the way only
   * once that has settled, as where T3 Code is slow to tell it.
   */
  async function connectorSaying(m: { it: string }, route: Record<string, unknown> | null, after?: Promise<void>) {
    const asked: string[] = []
    const token = 'a'.repeat(48)
    const server = http.createServer((req, res) => {
      asked.push(req.url ?? '')
      const answering = route !== null && req.url?.startsWith('/route?') === true
      const status = answering ? 200 : 404
      const answer = answering ? JSON.stringify(route) : '{}'
      const seal = createHmac('sha256', token).update(`${req.headers['x-it-nonce']}\n${status}\n${answer}`).digest('hex')
      req.resume().on('end', async () => {
        if (answering) await after
        res.writeHead(status, { 'content-type': 'application/json', 'x-it-mac': seal }).end(answer)
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('The stand-in connector did not open its port.')
    writeFileSync(path.join(m.it, 'connector.json'), JSON.stringify({ port: address.port, token, pid: process.pid, version: '0.0.0' }))
    return { asked, close: () => new Promise<void>((resolve) => server.close(() => resolve())) }
  }
  const publishing = (m: ReturnType<typeof machine>) =>
    backend(m, ({ path: fn, args }) => {
      if (fn === 'publish:begin') return { artifactId: 'artifact-1', slug: args.slug, version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      if (fn === 'publish:finish') return { slug: 'plan', version: 1, url: 'https://site.example/p/plan' }
      if (fn === 'artifacts:get') return { title: 'Plan' }
      return null
    })
  let b: Awaited<ReturnType<typeof backend>>
  const notes = (m: { it: string }) => JSON.parse(readFileSync(path.join(m.it, 'conversations.json'), 'utf8'))

  test('a Claude Code conversation that has not loaded It’s add-on is told that nothing arrives by itself, to wait, and to ask the person to reload its plugins', async () => {
    const m = machine()
    b = await publishing(m)
    const c = await connectorSaying(m, { connected: true, listening: false, runtime: 'inactive', thread: 'none' })
    try {
      const ran = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>'], {
        ...b.env,
        CLAUDE_CODE_SESSION_ID: claude,
        CLAUDE_CODE_EXECPATH: '/home/someone/.local/share/claude/versions/2.1.321',
      })
      const said = printed(ran)
      expect(said).toMatchObject({ id: 'plan', tell: TELL, arrives: { byItself: false } })
      expect(said.arrives.next).toContain('Type /reload-plugins in this chat')
      expect(said.arrives.next).toContain('word for word')
      expect(said.arrives.next).toContain(`\`${itOn(m)} wait --id plan --timeout 100\``)
      expect(c.asked).toEqual([`/route?harness=claude-code&session=${claude}`])
      // And the conversation's note says that it published without the add-on, for the connector to tell its page
      expect(notes(m)[`claude-code:${claude}`]).toMatchObject({ addon: false })
    } finally {
      await c.close()
      await b.close()
    }
  })

  test.each([
    ['is shown', { displays: ['Desk'], displayIds: ['jh7desk'] }, 0],
    ['is refused by the display', new Refusal({ code: 'rate_limited', message: 'Too many of those at once. Try again in a moment.' }), 1],
  ])(
    'a page %s while the connector is still finding out how clicks arrive, which was asked first, and the command says both in one piece',
    async (_, answer, code) => {
      const m = machine()
      let shown = () => {}
      const after = new Promise<void>((resolve) => {
        shown = resolve
      })
      const c = await connectorSaying(m, { connected: true, listening: false, runtime: 'inactive', thread: 'none' }, after)
      let askedBefore = 0
      b = await backend(m, ({ path: fn, args }) => {
        if (fn === 'publish:begin') return { artifactId: 'artifact-1', slug: args.slug, version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
        if (fn === 'publish:finish') return { slug: 'plan', version: 1, url: 'https://site.example/p/plan' }
        if (fn === 'displays:show') {
          askedBefore = c.asked.length
          shown()
          return answer
        }
        return fn === 'artifacts:get' ? { title: 'Plan' } : null
      })
      try {
        const ran = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>', '--open'], { ...b.env, CLAUDE_CODE_SESSION_ID: claude })
        const said = printed(ran)
        expect(ran.code).toBe(code)
        // Had the page waited for the connector, neither would have come, and the command would have gone on without the connector's answer
        expect(said.arrives.next).toContain('Type /reload-plugins in this chat')
        expect(Object.keys(said).slice(0, 5)).toEqual(['id', 'version', 'url', 'tell', 'arrives'])
        if (code) expect(said).toMatchObject({ shownOn: [], notShown: { code: 'rate_limited' } })
        else expect(said).toMatchObject({ shownOn: ['Desk'] })
        expect(askedBefore).toBe(1)
      } finally {
        shown()
        await c.close()
        await b.close()
      }
    },
  )

  test('a Pi conversation that publishes without It’s add-on is noted so, for the connector to keep from reopening it, and one with the add-on is not', async () => {
    const m = machine()
    b = await publishing(m)
    const c = await connectorSaying(m, { connected: true, listening: false, runtime: 'inactive', thread: 'none' })
    try {
      // Open since before the add-on was installed, as the conversation that installed It is until /reload
      await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>'], { ...b.env, PI_SESSION_ID: 'pi-open' })
      expect(notes(m)['pi:pi-open']).toMatchObject({ addon: false })
      // After /reload the add-on names the conversation for its commands, and the mark is taken away
      await run(m, ['update', 'plan', '--html', '<p>again</p>'], { ...b.env, PI_SESSION_ID: 'pi-open', IT_PI_SESSION: 'pi-open' })
      expect(notes(m)['pi:pi-open']).not.toHaveProperty('addon')
      await run(m, ['create', 'Other', '--id', 'other', '--html', '<p>hi</p>'], { ...b.env, PI_SESSION_ID: 'pi-loaded', IT_PI_SESSION: 'pi-loaded' })
      expect(notes(m)['pi:pi-loaded']).not.toHaveProperty('addon')
    } finally {
      await c.close()
      await b.close()
    }
  })

  test('a page made or updated in a thread of T3 Code passes on to the connector the thread its environment names, for Claude Code and Codex alone, and only what can be a thread’s id', async () => {
    const m = machine()
    b = await publishing(m)
    const c = await connectorSaying(m, { connected: true, listening: false, runtime: 'inactive', thread: 'held' })
    try {
      const thread = 'mcp:dacf5dbc-8f4f-45ce-a3f7-ce0a5ec5538f'
      await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>'], { ...b.env, CLAUDE_CODE_SESSION_ID: claude, T3CODE_THREAD_ID: thread })
      await run(m, ['update', 'plan', '--html', '<p>again</p>'], { ...b.env, CODEX_THREAD_ID: 'codex-1', T3CODE_THREAD_ID: thread })
      // T3 Code names a delegated thread with a longer id, which is passed on whole
      const delegated = 'thread:delegated-task:command%3Amcp%3Aafd77451%3Adelegate-task%3Ae82ef3c6'
      await run(m, ['update', 'plan', '--html', '<p>again</p>'], { ...b.env, CLAUDE_CODE_SESSION_ID: claude, T3CODE_THREAD_ID: delegated })
      expect(c.asked).toEqual([
        `/route?harness=claude-code&session=${claude}&thread=${encodeURIComponent(thread)}`,
        `/route?harness=codex&session=codex-1&thread=${encodeURIComponent(thread)}`,
        `/route?harness=claude-code&session=${claude}&thread=${encodeURIComponent(delegated)}`,
      ])
      c.asked.length = 0
      // A value that cannot be a thread's id is no claim, nor is one in an app that T3 Code does not run through It, nor one where no conversation is named
      await run(m, ['update', 'plan', '--html', '<p>again</p>'], { ...b.env, CLAUDE_CODE_SESSION_ID: claude, T3CODE_THREAD_ID: 'two words' })
      await run(m, ['update', 'plan', '--html', '<p>again</p>'], { ...b.env, CLAUDE_CODE_SESSION_ID: claude, T3CODE_THREAD_ID: 'x'.repeat(1001) })
      await run(m, ['update', 'plan', '--html', '<p>again</p>'], { ...b.env, CLAUDE_CODE_SESSION_ID: claude, T3CODE_THREAD_ID: '' })
      await run(m, ['update', 'plan', '--html', '<p>again</p>'], { ...b.env, PI_SESSION_ID: 'pi-1', IT_PI_SESSION: 'pi-1', T3CODE_THREAD_ID: thread })
      await run(m, ['update', 'plan', '--html', '<p>again</p>'], { ...b.env, T3CODE_THREAD_ID: thread })
      expect(c.asked).toEqual([
        `/route?harness=claude-code&session=${claude}`,
        `/route?harness=claude-code&session=${claude}`,
        `/route?harness=claude-code&session=${claude}`,
        '/route?harness=pi&session=pi-1',
      ])
    } finally {
      await c.close()
      await b.close()
    }
  })

  test('the tour’s first page, shown from such a conversation, is put up as one that cannot be heard yet, and its agent is told to give the line to type and end its turn, and not to wait', async () => {
    const m = machine()
    // The page that was begun last is the one that is finished
    let begun = 'tour-start'
    b = await backend(m, ({ path: fn, args }) => {
      if (fn === 'publish:begin') {
        begun = String(args.slug)
        return { artifactId: 'artifact-1', slug: args.slug, version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      }
      if (fn === 'publish:finish') return { slug: begun, version: 1, url: `https://site.example/p/${begun}` }
      if (fn === 'displays:show') return { displays: ['Desk'] }
      return null
    })
    const c = await connectorSaying(m, { connected: true, listening: false, runtime: 'inactive', thread: 'none' })
    try {
      const env = { ...b.env, CLAUDE_CODE_SESSION_ID: claude, CLAUDE_CODE_EXECPATH: '/home/someone/.local/share/claude/versions/2.1.321' }
      const said = printed(await run(m, ['tour', 'show', 'start'], env))
      expect(said).toMatchObject({ id: 'tour-start', asleep: true, arrives: { byItself: false } })
      expect(said.arrives.next).toContain(`word for word: “${reloadLine('2.1.321')}”`)
      expect(said.arrives.next).toContain('end your turn')
      expect(said.arrives.next).toContain(`do not run \`${itOn(m)} wait\``)
      // The page itself is told, so that it says so to the person
      const begun = b.asked.filter((x) => x.path === 'publish:begin').at(-1)!.args
      expect(begun.slug).toBe('tour-start')
      // An agent that says which it is to be is taken at its word
      const awake = printed(await run(m, ['tour', 'show', 'start', '--param', 'asleep=false'], env))
      expect(awake.asleep).toBeUndefined()
      expect(awake.arrives.next).toContain(`run \`${itOn(m)} tour next\`, act on what it prints`)
      expect(awake.arrives.next).not.toContain(`${itOn(m)} wait`)
      // And any other page of the tour is told what a page is told there: to wait for what is done on it
      const other = printed(await run(m, ['tour', 'show', 'button'], env))
      expect(other.asleep).toBeUndefined()
      expect(other.arrives.next).toContain('--timeout 100`')
      expect(other.arrives.next).not.toContain('end your turn')
    } finally {
      await c.close()
      await b.close()
    }
  })

  test('`it tour answer` sets the answer under the action’s own part and request, acknowledges it, takes its picture away, and tells an agent that things arrive for by themselves to end its turn', async () => {
    const m = machine()
    const request = 'ab'.repeat(16)
    b = await backend(m, ({ path: fn }) => {
      if (fn === 'delivery:get')
        return {
          id: 'action-1',
          artifact: 'tour-start',
          title: 'Getting started',
          name: 'checked',
          payload: JSON.stringify({ part: 'board', request, sum: '12 × 12 =' }),
          at: 1,
          attended: true,
          session: null,
        }
      if (fn === 'state:get') return { json: JSON.stringify({ board: { blind: true, say: 'Earlier.' } }), revision: 3 }
      if (fn === 'state:patch') return { revision: 4 }
      if (fn === 'delivery:handedOff') return { already: false, at: 1, harness: 'claude-code' }
      return null
    })
    const c = await connectorSaying(m, { connected: true, listening: true, runtime: 'active', thread: 'none' })
    // The command runs in the folder the conversation works in
    const folder = m.home
    try {
      // The picture It kept for the action, as its record of the pictures it wrote has it, and a file of the person's beside it
      const kept = path.join(folder, `.it-tour-${request}.png`)
      writeFileSync(kept, 'png')
      writeFileSync(
        path.join(m.it, 'tour-pictures.json'),
        JSON.stringify({
          pictures: [
            {
              file: kept,
              bytes: 3,
              sha256: createHash('sha256').update('png').digest('hex'),
              dev: String(lstatSync(kept, { bigint: true }).dev),
              ino: String(lstatSync(kept, { bigint: true }).ino),
              at: 1,
            },
          ],
        }),
      )
      writeFileSync(path.join(folder, 'sheet.png'), 'theirs')
      const env = { ...b.env, CLAUDE_CODE_SESSION_ID: claude, IT_HARNESS: 'claude-code', IT_SESSION: claude, CLAUDE_CODE_EXECPATH: '/x/versions/2.1.321' }
      const ran = await run(m, ['tour', 'answer', 'action-1', '{"read":"144","right":true,"say":"Right.","request":"not-this-one"}'], env)
      expect(printed(ran)).toEqual({
        answered: 'board',
        next: 'End your turn. What the person does next arrives in this conversation by itself, as a message that begins [It].',
      })
      expect(b.asked.map((x) => x.path)).toEqual(['delivery:get', 'state:get', 'state:patch', 'delivery:handedOff', 'delivery:settle'])
      const patched = b.asked[2]!.args
      expect(patched.slug).toBe('tour-start')
      // In place of the answer before it, at the revision it was read at
      expect(JSON.parse(String(patched.patch))).toEqual({ board: { blind: null, read: '144', right: true, say: 'Right.', request } })
      expect(patched.baseRevision).toBe(3)
      expect(b.asked[4]!.args).toEqual({ id: 'action-1', outcome: 'succeeded' })
      expect([existsSync(path.join(folder, `.it-tour-${request}.png`)), readFileSync(path.join(folder, 'sheet.png'), 'utf8')]).toEqual([false, 'theirs'])

      // On standard input, as a pipe gives it, no apostrophe or quote in the agent's words ends anything
      const words = `That's it: "144", and it's right'`
      const answers = () =>
        b.asked
          .filter((x) => x.path === 'state:patch')
          .map((x) => Object.fromEntries(Object.entries(JSON.parse(String(x.args.patch)).board).filter(([, v]) => v !== null)))
      b.asked.length = 0
      expect(
        printed(await run(m, ['tour', 'answer', 'action-1', '-'], env, process.execPath, [], `${JSON.stringify({ read: '144', say: words })}\n`)).answered,
      ).toBe('board')
      // And where the `-` was left out, what was given there is read all the same, and not taken for no answer
      expect(printed(await run(m, ['tour', 'answer', 'action-1'], env, process.execPath, [], JSON.stringify({ say: words }))).answered).toBe('board')
      // With --no-wait the agent is told to do what it has to first, as set the ideas, and then to go on as it would have
      expect(printed(await run(m, ['tour', 'answer', 'action-1', '--no-wait', '{"say":"There."}'], env))).toEqual({
        answered: 'board',
        next: 'Do what you have to do now, and then end your turn. What the person does meanwhile arrives in this conversation by itself, as a message that begins [It].',
      })
      // And told both to wait and not to, it sets nothing
      const both = await run(m, ['tour', 'answer', 'action-1', '--no-wait', '--wait', '{"say":"Both."}'], env)
      expect(error(both).message).toBe('`it tour answer` either waits for what is done next or does not, and this command was told both.')
      expect(answers()).toEqual([
        { read: '144', say: words, request },
        { say: words, request },
        { say: 'There.', request },
      ])
      // An empty standard input after `-` is refused, and nothing is set
      b.asked.length = 0
      expect(error(await run(m, ['tour', 'answer', 'action-1', '-'], env)).message).toBe('Say the answer, on standard input.')
      // JSON that an apostrophe cut short on the command line is refused, with the way that cannot be cut
      expect(error(await run(m, ['tour', 'answer', 'action-1', '{"say":"That'], env)).hint).toContain('`it tour answer action-1 \'{"say":"That’s it."}\'`')
      // And JSON on standard input that is not JSON is said to be that
      expect(error(await run(m, ['tour', 'answer', 'action-1', '-'], env, process.execPath, [], '{"say":')).message).toBe(
        'The answer on standard input is not valid JSON.',
      )
      expect(answers()).toEqual([])
    } finally {
      await c.close()
      await b.close()
    }
  })

  test('`it tour next` waits on the tour’s first page alone, by its id, though the conversation is known, and leaves its other pages’ actions to them', async () => {
    const m = machine()
    const action = { id: 'k58', artifact: 'tour-start', title: 'Getting started', name: 'moved', payload: '{"part":"room"}', at: 1, session: null }
    b = await backend(m, ({ path: fn }) => {
      if (fn === 'artifacts:get') return { title: 'Getting started' }
      if (fn === 'delivery:waiting') return [action]
      if (fn === 'delivery:waitingFor') return [{ ...action, id: 'k59', artifact: 'plan', title: 'Plan' }]
      if (fn === 'delivery:claim') return ['k58']
      if (fn === 'delivery:handedOff') return { already: false }
      return null
    })
    try {
      const ran = await run(m, ['tour', 'next', '--timeout', '1'], { ...b.env, IT_HARNESS: 'claude-code', IT_SESSION: claude })
      expect(ran.code).toBe(0)
      expect(printed(ran)).toMatchObject({ id: 'k58', page: 'tour-start', action: 'moved' })
      expect(b.asked.find((x) => x.path === 'artifacts:get')?.args).toEqual({ slug: 'tour-start' })
      expect(b.asked.some((x) => x.path === 'delivery:waitingFor')).toBe(false)
    } finally {
      await b.close()
    }
  })

  test('where the conversation’s add-on is listening, or its Claude Code is too old to load one, the first page is put up awake', async () => {
    const m = machine()
    b = await backend(m, ({ path: fn, args }) => {
      if (fn === 'publish:begin') return { artifactId: 'artifact-1', slug: args.slug, version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      if (fn === 'publish:finish') return { slug: 'tour-start', version: 1, url: 'https://site.example/p/tour-start' }
      if (fn === 'displays:show') return { displays: ['Desk'] }
      return null
    })
    const env = { ...b.env, CLAUDE_CODE_SESSION_ID: claude }
    let c = await connectorSaying(m, { connected: true, listening: true, runtime: 'active', thread: 'none' })
    try {
      const said = printed(
        await run(m, ['tour', 'show', 'start'], { ...env, IT_HARNESS: 'claude-code', IT_SESSION: claude, CLAUDE_CODE_EXECPATH: '/x/versions/2.1.321' }),
      )
      expect(said.asleep).toBeUndefined()
      expect(said.arrives).toMatchObject({ byItself: true, via: 'addon' })
    } finally {
      await c.close()
    }
    c = await connectorSaying(m, { connected: true, listening: false, runtime: 'inactive', thread: 'none' })
    try {
      const old = printed(await run(m, ['tour', 'show', 'start'], { ...env, CLAUDE_CODE_EXECPATH: '/home/someone/.local/share/claude/versions/2.1.280' }))
      expect(old.asleep).toBeUndefined()
      expect(old.arrives.next).toContain('Start a new Claude Code chat')
    } finally {
      await c.close()
      await b.close()
    }
  })

  test('one in a Claude Code too old for that is told to ask the person for a new conversation instead', async () => {
    const m = machine()
    b = await publishing(m)
    const c = await connectorSaying(m, { connected: true, listening: false, runtime: 'inactive', thread: 'none' })
    try {
      const ran = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>'], {
        ...b.env,
        CLAUDE_CODE_SESSION_ID: claude,
        CLAUDE_CODE_EXECPATH: '/home/someone/.local/share/claude/versions/2.1.280',
      })
      expect(printed(ran).arrives.next).toContain('Start a new Claude Code chat to use It')
      expect(printed(ran).arrives.next).not.toContain('/reload-plugins')
    } finally {
      await c.close()
      await b.close()
    }
  })

  test('one whose thread of T3 Code takes what is done, without its add-on, is told it arrives by itself through the thread, and to end its turn', async () => {
    const m = machine()
    b = await publishing(m)
    const c = await connectorSaying(m, { connected: true, listening: false, runtime: 'inactive', thread: 'held' })
    try {
      const ran = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>'], { ...b.env, CLAUDE_CODE_SESSION_ID: claude })
      expect(printed(ran).arrives).toMatchObject({ byItself: true, via: 't3' })
      expect(printed(ran).arrives.next).toMatch(/^End your turn\./)
    } finally {
      await c.close()
      await b.close()
    }
  })

  test('one whose add-on is listening is told it arrives by itself through the add-on, and its note says nothing of a missing add-on', async () => {
    const m = machine()
    b = await publishing(m)
    const c = await connectorSaying(m, { connected: true, listening: true, runtime: 'active', thread: 'none' })
    try {
      const ran = await run(m, ['update', 'plan', '--html', '<p>again</p>'], {
        ...b.env,
        CLAUDE_CODE_SESSION_ID: claude,
        IT_HARNESS: 'claude-code',
        IT_SESSION: claude,
      })
      expect(printed(ran).arrives).toMatchObject({ byItself: true, via: 'addon' })
      expect(notes(m)[`claude-code:${claude}`]).not.toHaveProperty('addon')
    } finally {
      await c.close()
      await b.close()
    }
  })

  test('an agent that calls for the person on a page is told to end its turn only where what is done there arrives by itself, and otherwise to wait', async () => {
    const m = machine()
    b = await backend(m, ({ path: fn, args }) =>
      fn === 'attention:call'
        ? {
            call: 'call-1',
            open: !args.html,
            replaced: false,
            id: args.slug,
            ...(args.html ? { upload: { url: `${b.url}/upload/`, grant: 'a-grant' } } : {}),
          }
        : fn === 'attention:finish'
          ? { call: 'call-1', open: true, replaced: false }
          : null,
    )
    b.config.answer = () => ({ protocol: 1, issuer: 'http://127.0.0.1:23001', takes: Object.values(TAKES) })
    const next = async (words: string[], env: Record<string, string>) =>
      printed(await run(m, ['attention', 'May I delete them?', '--id', 'plan', ...words], { ...b.env, ...env })).next
    const small = ['--html', '<button>Yes</button>']
    const waits = `${itOn(m)} wait --id plan --timeout 100`
    const inClaude = { CLAUDE_CODE_SESSION_ID: claude }
    try {
      // In no conversation It can tell, where `it create` says nothing of how things arrive
      for (const words of [small, []]) {
        const said = await next(words, {})
        expect(said).toContain(waits)
        expect(said).not.toContain('End your turn')
      }
      let c = await connectorSaying(m, { connected: true, listening: false, runtime: 'inactive', thread: 'none' })
      try {
        expect(await next(small, inClaude)).toContain(waits)
      } finally {
        await c.close()
      }
      c = await connectorSaying(m, { connected: true, listening: true, runtime: 'active', thread: 'none' })
      try {
        const said = await next(small, { ...inClaude, IT_HARNESS: 'claude-code', IT_SESSION: claude })
        expect(said).toContain('reaches this conversation as a message that begins [It]. End your turn, and do not wait for it.')
        expect(said).not.toContain(waits)
      } finally {
        await c.close()
      }
    } finally {
      await b.close()
    }
  })

  test('a Pi conversation that has not loaded It’s add-on is told that nothing arrives by itself, with the words for the person to type /reload, and one that has is not', async () => {
    const m = machine()
    b = await publishing(m)
    const c = await connectorSaying(m, { connected: true, listening: false, runtime: 'inactive', thread: 'none' })
    try {
      // Pi names the conversation, and It's add-on, not running in it, names none
      const without = printed(await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>'], { ...b.env, PI_SESSION_ID: 'pi-1' }))
      expect(without.arrives).toMatchObject({ byItself: false })
      expect(without.arrives.next).toContain(
        'tell them this in your next message, word for word: “Type /reload in this chat, so that what you do on It’s pages reaches me.”',
      )
      expect(without.arrives.next).toContain(`\`${itOn(m)} wait --id plan --timeout 100\``)
      expect(c.asked).toEqual(['/route?harness=pi&session=pi-1'])
      // Where the add-on runs in it, it names the same conversation, and nothing is said of /reload
      const loaded = printed(await run(m, ['update', 'plan', '--html', '<p>again</p>'], { ...b.env, PI_SESSION_ID: 'pi-1', IT_PI_SESSION: 'pi-1' }))
      expect(loaded.arrives.byItself).toBe('unknown')
      expect(loaded.arrives.next).not.toContain('/reload')
    } finally {
      await c.close()
    }
  })

  test('where the connector cannot be asked, or answers as one from before it was asked this, it is said to be unknown, with the agent told to wait', async () => {
    const m = machine()
    b = await publishing(m)
    try {
      const without = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>'], { ...b.env, CODEX_THREAD_ID: 'thread-1' })
      expect(printed(without).arrives).toMatchObject({ byItself: 'unknown' })
      expect(printed(without).arrives.next).toContain(`\`${itOn(m)} wait --id plan --timeout 100\``)
      const c = await connectorSaying(m, null)
      try {
        const older = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>'], { ...b.env, CODEX_THREAD_ID: 'thread-1' })
        expect(printed(older).arrives).toMatchObject({ byItself: 'unknown' })
      } finally {
        await c.close()
      }
    } finally {
      await b.close()
    }
  })

  test('a command that cannot tell which conversation it runs in says nothing of it', async () => {
    const m = machine()
    b = await publishing(m)
    try {
      const ran = await run(m, ['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>'], b.env)
      expect(printed(ran)).not.toHaveProperty('arrives')
    } finally {
      await b.close()
    }
  })
})

describe.skipIf(process.platform === 'win32')('what setup says last, from inside a Claude Code conversation that has not loaded the add-on it installs', () => {
  /** A stand-in for Claude Code's own command: it keeps a marketplace and its one plugin, and copies the plugin as Claude Code does. */
  function claudeStandIn(m: { home: string; bin: string }) {
    const kept = path.join(m.home, 'claude-kept.json')
    writeFileSync(
      path.join(m.bin, 'claude'),
      `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path')
const kept = ${JSON.stringify(kept)}
const has = fs.existsSync(kept) ? JSON.parse(fs.readFileSync(kept, 'utf8')) : {}
const folder = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, '.claude')
const said = process.argv.slice(2).join(' ')
const keep = () => fs.writeFileSync(kept, JSON.stringify(has))
const copyOf = (v) => path.join(folder, 'plugins/cache/it/it-bridge', v)
if (said === '--version') console.log('2.1.322 (Claude Code)')
else if (said === 'plugin marketplace list --json') console.log(JSON.stringify(has.from ? [{ name: 'it', source: 'directory', path: has.from, installLocation: has.from }] : []))
else if (said === 'plugin list --json') console.log(JSON.stringify(has.on ? [{ id: 'it-bridge@it', version: has.version, scope: 'user', enabled: true, installPath: copyOf(has.version) }] : []))
else if (said.startsWith('plugin marketplace add ')) { has.from = process.argv[5]; keep() }
else if (said === 'plugin marketplace update it') {}
else if (said === 'plugin install it-bridge@it --scope user') {
  has.version = JSON.parse(fs.readFileSync(path.join(has.from, 'it-bridge/.claude-plugin/plugin.json'), 'utf8')).version
  fs.cpSync(path.join(has.from, 'it-bridge'), copyOf(has.version), { recursive: true })
  has.on = true
  keep()
} else { console.error('the stand-in does not know ' + said); process.exit(2) }
`,
    )
    chmodSync(path.join(m.bin, 'claude'), 0o755)
  }

  // A machine joining an It on another computer, which is set up as a first setup is and needs no backend program of its own
  const joining = async (env: Record<string, string>, answer = (_url: string) => '{"ok":true}') => {
    const m = machine(false)
    claudeStandIn(m)
    const answers = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(answer(req.url ?? '')))
    const socket = path.join(m.it, 'connector.sock')
    await new Promise<void>((r) => answers.listen(socket, r))
    writeFileSync(path.join(m.it, 'connector.json'), JSON.stringify({ socket, token: 'ef'.repeat(24), pid: process.pid, version: 'x', startedAt: 0 }))
    const b = await backend(m, (asked) => (asked.path === 'machines:me' ? { id: 'machine-2', name: 'the laptop', wanted: [] } : null))
    try {
      return await run(m, ['login', '--url', b.url, '--code', 'Ab3dEf6hIj9kLm2nOp5q', '--name', 'the laptop', '--only', 'claude-code', '--no-service'], {
        CLAUDE_CONFIG_DIR: path.join(m.home, 'claude'),
        ...env,
      })
    } finally {
      await new Promise((r) => answers.close(r))
      await b.close()
    }
  }

  test('it ends with words for the person, which the agent is told to say word for word in the message with the pairing link', async () => {
    // Inside a Claude Code conversation, which It's add-on does not run in
    const ran = await joining({
      CLAUDE_CODE_SESSION_ID: '11111111-2222-4333-8444-555555555555',
      CLAUDE_CODE_EXECPATH: '/home/someone/.local/share/claude/versions/2.1.321',
    })
    const said = printed(ran)
    expect(said.harnesses).toMatchObject([{ id: 'claude-code', addon: 'connected' }])
    const line = reloadLine('2.1.321')
    // The words are in the step that comes next, and not in a condition
    expect(said.next).toContain(
      `write them one message that gives them the link it prints and tells them this, word for word: “${line}” What showing that page printed under \`arrives\` says whether to end your turn then or to wait.`,
    )
    expect(said.next).not.toContain('Where setup said')
    // And they are the last thing it prints, addressed to the agent
    expect(Object.keys(said).pop()).toBe('tell')
    expect(said.tell).toBe(`Tell the person this in your next message, word for word: “${line}”`)
    // What it says in words ends the same way: to the agent, with the words on their own
    expect(ran.err.trimEnd().endsWith(`Tell them this in your next message, word for word:\n\n  ${line}`)).toBe(true)
    expect(ran.err).toContain('For the agent that ran this:')

    // Outside a conversation nothing of it is said, and neither where the add-on runs in it already
    const outside: Record<string, string>[] = [
      {},
      { CLAUDE_CODE_SESSION_ID: '11111111-2222-4333-8444-555555555555', IT_HARNESS: 'claude-code', IT_SESSION: '11111111-2222-4333-8444-555555555555' },
    ]
    for (const env of outside) {
      const plain = await joining(env)
      expect(printed(plain).next).toBe(AFTER_SETUP)
      expect(printed(plain).tell).toBeUndefined()
      expect(plain.err).not.toContain('/reload-plugins')
    }

    // In a thread of T3 Code, which the connector says holds the conversation, what the person does reaches it already:
    // they are told so, with /reload-plugins as what lets it reach a turn that is running, and never that nothing reaches it
    const inThread = await joining(
      { CLAUDE_CODE_SESSION_ID: '11111111-2222-4333-8444-555555555555', CLAUDE_CODE_EXECPATH: '/home/someone/.local/share/claude/versions/2.1.321' },
      (url) =>
        url.startsWith('/route?harness=claude-code&session=11111111-2222-4333-8444-555555555555')
          ? JSON.stringify({ connected: true, listening: false, runtime: 'inactive', thread: 'held' })
          : '{"ok":true}',
    )
    const held = printed(inThread)
    expect(held.tell).toBe(`Tell the person this in your next message, word for word: “${t3ClaudeLine('2.1.321')}”`)
    expect(held.next).toContain(`tells them this, word for word: “${t3ClaudeLine('2.1.321')}”`)
    expect(inThread.err).not.toContain(reloadLine('2.1.321'))
  })

  test('where T3 Code is on the machine and the connector cannot say whether a thread holds the conversation, the words say what is so in a thread and outside one', async () => {
    // T3 Code is known to be on a machine by the folder it keeps its things in
    const t3 = mkdtempSync(path.join(scratch, 't3-'))
    mkdirSync(path.join(t3, 'userdata'))
    const inClaude = {
      CLAUDE_CODE_SESSION_ID: '11111111-2222-4333-8444-555555555555',
      CLAUDE_CODE_EXECPATH: '/home/someone/.local/share/claude/versions/2.1.321',
      T3CODE_HOME: t3,
    }
    const way = (thread: string) => (url: string) =>
      url.startsWith('/route?harness=claude-code&session=11111111-2222-4333-8444-555555555555')
        ? JSON.stringify({ connected: true, listening: false, runtime: 'inactive', thread })
        : '{"ok":true}'
    // T3 Code is running and has not said: neither that nothing reaches the conversation, which is untrue in a thread, nor that it does
    const either =
      'Type /reload-plugins in this chat, so that what you do on It’s pages reaches me without you telling me. If I’m still replying, it takes effect when I’m done. In a T3 Code thread it reaches me already, and typing it lets it reach me in the middle of a reply too.'
    const unsaid = await joining(inClaude, way('unknown'))
    expect(printed(unsaid).tell).toBe(`Tell the person this in your next message, word for word: “${either}”`)
    expect(unsaid.err.trimEnd().endsWith(`Tell them this in your next message, word for word:\n\n  ${either}`)).toBe(true)
    // The connector gave no answer that is one: the same
    expect(printed(await joining(inClaude)).tell).toBe(`Tell the person this in your next message, word for word: “${either}”`)
    // T3 Code said that no thread holds it: said outright, as on a machine without T3 Code
    expect(printed(await joining(inClaude, way('none'))).tell).toBe(`Tell the person this in your next message, word for word: “${reloadLine('2.1.321')}”`)
  })
})

describe.skipIf(process.platform === 'win32')('what setup says last, from inside the Codex conversation that installed It', () => {
  /** A stand-in for Codex's own command: it keeps a marketplace and its one plugin, and answers what setup asks of it. */
  function codexStandIn(m: { home: string; bin: string }) {
    const kept = path.join(m.home, 'codex-kept.json')
    writeFileSync(
      path.join(m.bin, 'codex'),
      `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path')
const kept = ${JSON.stringify(kept)}
const has = fs.existsSync(kept) ? JSON.parse(fs.readFileSync(kept, 'utf8')) : {}
const said = process.argv.slice(2).join(' ')
const keep = () => fs.writeFileSync(kept, JSON.stringify(has))
const plugin = () => path.join(has.from, 'plugins/it-bridge')
if (said === '--version') console.log('codex-cli 0.167.0')
else if (said === 'plugin marketplace list --json') console.log(JSON.stringify({ marketplaces: has.from ? [{ name: 'it', root: has.from }] : [] }))
else if (said === 'plugin list --marketplace it --json')
  console.log(JSON.stringify({ installed: has.on ? [{ pluginId: 'it-bridge@it', enabled: true, source: { source: 'local', path: plugin() } }] : [], available: [] }))
else if (said === 'plugin list --marketplace it') console.log(has.on ? 'it-bridge@it  installed, enabled  0.1.0  ' + plugin() : has.from ? 'it-bridge@it  not installed' : '')
else if (said.startsWith('plugin marketplace add ')) { has.from = process.argv[5]; keep() }
else if (said === 'plugin add it-bridge@it') { has.on = true; keep() }
else { console.error('the stand-in does not know ' + said); process.exit(2) }
`,
    )
    chmodSync(path.join(m.bin, 'codex'), 0o755)
  }

  test('it tells the person to quit Codex and start it again now, and why, and the agent to end its turn and leave the tour until Codex is back', async () => {
    // A machine joining an It on another computer, which is set up as a first setup is and needs no backend program of its own
    const joining = async (env: Record<string, string>, answer = (_url: string) => '{"ok":true}') => {
      const m = machine(false)
      codexStandIn(m)
      const answers = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(answer(req.url ?? '')))
      const socket = path.join(m.it, 'connector.sock')
      await new Promise<void>((r) => answers.listen(socket, r))
      writeFileSync(path.join(m.it, 'connector.json'), JSON.stringify({ socket, token: 'ef'.repeat(24), pid: process.pid, version: 'x', startedAt: 0 }))
      const b = await backend(m, (asked) => (asked.path === 'machines:me' ? { id: 'machine-2', name: 'the laptop', wanted: [] } : null))
      try {
        const ran = await run(m, ['login', '--url', b.url, '--code', 'Ab3dEf6hIj9kLm2nOp5q', '--name', 'the laptop', '--only', 'codex', '--no-service'], {
          CODEX_HOME: path.join(m.home, 'codex'),
          ...env,
        })
        return { ran, m }
      } finally {
        await new Promise((r) => answers.close(r))
        await b.close()
      }
    }
    // What setup says of Codex to whoever reads its sentences, as the program has it
    const note =
      'Codex: Start Codex again, and choose "Trust all and continue" when it says the hooks need review. Until then a Codex that is already open may ask before every `it` command, runs none of It’s hooks, and gets a click only as a new message once it is idle.'

    // Inside the Codex conversation that ran setup, which read its rules and its hooks before either was there
    const { ran, m } = await joining({ CODEX_THREAD_ID: 'thread-1' })
    const said = printed(ran)
    expect(said.harnesses).toMatchObject([{ id: 'codex', addon: 'needs_approval' }])
    // The rule that lets `it` out of the sandbox is written, and Codex reads it only as it starts
    expect(existsSync(path.join(m.home, 'codex', 'rules', 'it.rules'))).toBe(true)
    const line = `${CODEX_RESTART} Once Codex is back, say “Give me the It tour.”`
    expect(line).toMatch(/^Quit Codex and start it again now, /)
    expect(line).toContain('Until then, Codex may ask you to approve every `it` command I run, and It’s hooks don’t run.')
    expect(line).toContain('`codex resume --last` brings this chat back')
    // The words are the last thing it prints, addressed to the agent, and in the step that comes next
    expect(Object.keys(said).pop()).toBe('tell')
    expect(said.tell).toBe(`Tell the person this in your next message, word for word: “${line}”`)
    expect(said.next).toContain(`tells them this, word for word: “${line}”`)
    expect(ran.err.trimEnd().endsWith(`Tell them this in your next message, word for word:\n\n  ${line}`)).toBe(true)
    // Starting Codex again ends the agent's turn, so the tour is left until it is back, and is not run in this turn
    expect(said.next).toContain('Then end your turn, and do not run `it tour` yet: Codex has to be started again first, which ends this turn anyway.')
    expect(said.next).not.toContain('It has you put a first page up')
    // And what it says in sentences for the person says to start Codex again, and why
    expect(ran.err).toContain(note)

    // Run by an agent in another app, or by a script, the note is passed on as it stands, and nobody is told to end a turn
    const outside = await joining({})
    expect(printed(outside.ran).harnesses).toMatchObject([{ id: 'codex', addon: 'needs_approval' }])
    expect(printed(outside.ran).next).toBe(AFTER_SETUP_TELLING(`this, word for word: “${note}”`))
    expect(printed(outside.ran).tell).toBe(`Tell the person this in your next message, word for word: “${note}”`)
    expect(outside.ran.err).toContain(note)
    expect(outside.ran.err).not.toContain('Quit Codex')

    // In a thread of T3 Code, which the connector says holds the conversation, Codex never asks: nothing is to be approved or started again
    const inThread = await joining({ CODEX_THREAD_ID: 'thread-1' }, (url) =>
      url.startsWith('/route?harness=codex&session=thread-1')
        ? JSON.stringify({ connected: true, listening: false, runtime: 'inactive', thread: 'held' })
        : '{"ok":true}',
    )
    const held = printed(inThread.ran)
    expect(held.tell).toBe(`Tell the person this in your next message, word for word: “${T3_CODEX}”`)
    expect(held.next).toContain(
      `tells them this, word for word: “${T3_CODEX}” What showing that page printed under \`arrives\` says whether to end your turn then or to wait.`,
    )
    expect(held.next).not.toContain('Quit Codex')
  })
})

describe('a conversation It started from a workspace', () => {
  const WORKSPACE = 'wtrip0000000000000000'
  /** What an agent app It started for the workspace has in its environment, with the conversation Codex says it is in. */
  const started = { IT_WORKSPACE: WORKSPACE, IT_WORKSPACE_FOR: 'codex', CODEX_THREAD_ID: 'thread-1' }
  const conversation = { harness: 'codex', id: 'thread-1' }

  test('binds the workspace to itself before each command, quietly, and says what it is doing, its words and a name for the workspace', async () => {
    const m = machine()
    const b = await backend(m, ({ path: fn }) =>
      fn === 'workspaces:bind'
        ? { bound: true, already: false }
        : fn === 'workspaces:doing'
          ? { doing: true }
          : fn === 'workspaces:say'
            ? { said: true }
            : fn === 'workspaces:title'
              ? { titled: true }
              : fn === 'artifacts:list'
                ? []
                : null,
    )
    try {
      const doing = await run(m, ['doing', 'Reading', 'the', 'plan'], { ...b.env, ...started })
      expect([doing.code, doing.err]).toEqual([0, ''])
      expect(printed(doing)).toEqual({ workspace: WORKSPACE, doing: true })
      expect(b.asked).toEqual([
        { path: 'workspaces:bind', args: { key: WORKSPACE, harness: 'codex', conversation: 'thread-1' } },
        { path: 'workspaces:doing', args: { key: WORKSPACE, conversation, text: 'Reading the plan' } },
      ])
      b.asked.length = 0
      // Words with no page before them, which no page's id could be, are said to the workspace
      expect(printed(await run(m, ['say', 'I have a first plan for you'], { ...b.env, ...started }))).toEqual({ workspace: WORKSPACE, said: true })
      expect(b.asked[1]).toEqual({ path: 'workspaces:say', args: { key: WORKSPACE, conversation, text: 'I have a first plan for you' } })
      b.asked.length = 0
      expect(printed(await run(m, ['title', 'A', 'week', 'in', 'Lisbon'], { ...b.env, ...started }))).toEqual({ workspace: WORKSPACE, titled: true })
      expect(b.asked[1]).toEqual({ path: 'workspaces:title', args: { key: WORKSPACE, conversation, title: 'A week in Lisbon' } })
      // Nothing after `it doing` takes the line away
      b.asked.length = 0
      expect((await run(m, ['doing'], { ...b.env, ...started })).code).toBe(0)
      expect(b.asked[1]).toEqual({ path: 'workspaces:doing', args: { key: WORKSPACE, conversation, text: '' } })
      // A command of another conversation, started from inside this one, carries the workspace's id and binds nothing
      b.asked.length = 0
      expect((await run(m, ['list'], { ...b.env, ...started, CODEX_THREAD_ID: '', IT_HARNESS: 'pi', IT_SESSION: 'pi-1' })).code).toBe(0)
      expect(b.asked.map((x) => x.path)).toEqual(['artifacts:list'])
    } finally {
      await b.close()
    }
  })

  test('goes on with the command where It refuses the binding, or does not know workspaces', async () => {
    const m = machine()
    const b = await backend(m, ({ path: fn }) =>
      fn === 'workspaces:bind'
        ? new Refusal({ code: 'conflict', message: 'That workspace runs in another conversation.' })
        : fn === 'artifacts:list'
          ? []
          : null,
    )
    try {
      const listed = await run(m, ['list'], { ...b.env, ...started })
      expect([listed.code, listed.err]).toEqual([0, ''])
      expect(printed(listed)).toEqual([])
      expect(b.asked.map((x) => x.path)).toEqual(['workspaces:bind', 'artifacts:list'])
    } finally {
      await b.close()
    }
  })

  test('answers not_found, in a sentence, in a conversation that is no workspace, and says words above a page where an id comes first', async () => {
    const m = machine()
    const b = await backend(m, ({ path: fn, args }) =>
      fn === 'workspaces:say' || fn === 'workspaces:doing'
        ? new Refusal({ code: 'not_found', message: 'This conversation is no workspace of It.' })
        : fn === 'artifacts:say'
          ? args.slug === 'plan'
            ? { said: true }
            : new Refusal({ code: 'not_found', message: 'No such page.' })
          : null,
    )
    try {
      const inCodex = { ...b.env, CODEX_THREAD_ID: 'thread-2' }
      const refused = await run(m, ['doing', 'Reading'], inCodex)
      expect(refused.code).toBe(1)
      expect(error(refused)).toMatchObject({ code: 'not_found', message: expect.stringContaining('not one that It started from a workspace') })
      // With no conversation at all, It is not asked
      b.asked.length = 0
      const nobody = await run(m, ['say', 'Hello there'], b.env)
      expect([nobody.code, error(nobody).code]).toEqual([1, 'not_found'])
      expect(error(nobody).hint).toContain('it say <id> "<text>"')
      expect(b.asked).toEqual([])
      // An id and words are said above that page, as they always were
      expect(printed(await run(m, ['say', 'plan', 'Pick', 'one'], inCodex))).toEqual({ id: 'plan', said: true })
      expect(b.asked.at(-1)).toEqual({ path: 'artifacts:say', args: { slug: 'plan', text: 'Pick one' } })
      // One word that is no page's id, in a workspace's conversation, is said to the workspace
      b.asked.length = 0
      const word = await run(m, ['say', 'done'], { ...b.env, ...started })
      expect(b.asked.map((x) => x.path)).toEqual(['workspaces:bind', 'artifacts:say', 'workspaces:say'])
      expect(error(word).code).toBe('not_found')
    } finally {
      await b.close()
    }
  })

  test('calls for the person with a sentence, for its workspace or a page it names, checked before anything is sent, and takes the call back', async () => {
    const m = machine()
    const b = await backend(m, ({ path: fn, args }) =>
      fn === 'attention:call'
        ? {
            call: 'call-1',
            open: !args.html,
            replaced: false,
            ...(args.slug ? { id: args.slug } : { workspace: WORKSPACE }),
            ...(args.html ? { upload: { url: `${b.url}/upload/`, grant: 'a-grant' } } : {}),
          }
        : fn === 'attention:finish'
          ? { call: 'call-1', open: true, replaced: true }
          : fn === 'attention:off'
            ? { withdrawn: true }
            : fn === 'workspaces:bind'
              ? {}
              : null,
    )
    // It says at its door that it takes calls
    b.config.answer = () => ({ protocol: 1, issuer: 'http://127.0.0.1:23001', takes: Object.values(TAKES) })
    try {
      // Its sentence alone, for the workspace this conversation is
      const called = await run(m, ['attention', 'The', 'plan', 'is', 'ready'], { ...b.env, ...started })
      expect([called.code, called.err]).toEqual([0, ''])
      expect(printed(called)).toMatchObject({
        call: 'call-1',
        workspace: WORKSPACE,
        replaced: false,
        next: expect.stringContaining('ends once they have seen it with the page open'),
      })
      expect(b.asked.find((x) => x.path === 'attention:call')!.args).toEqual({ key: WORKSPACE, conversation, sentence: 'The plan is ready' })
      expect(b.uploads).toEqual([])
      // With a small page, for a page it names: declared by its size and checksum, uploaded under the grant, and then finished
      b.asked.length = 0
      const small = '<button onclick="It.action(\'run\')">Run it</button>'
      const framed = await run(m, ['attention', 'Run the migration?', '--id', 'plan', '--html', small], { ...b.env, ...started })
      expect([framed.code, framed.err]).toEqual([0, ''])
      expect(printed(framed)).toMatchObject({ call: 'call-1', id: 'plan', replaced: true, next: expect.stringContaining('ends the call') })
      expect(b.asked.find((x) => x.path === 'attention:call')!.args).toEqual({
        slug: 'plan',
        conversation,
        sentence: 'Run the migration?',
        html: { size: Buffer.byteLength(small), sha256: createHash('sha256').update(small).digest('hex') },
      })
      expect(b.uploads).toEqual([{ path: '/upload/index.html', bytes: Buffer.byteLength(small) }])
      expect(b.asked.map((x) => x.path).filter((fn) => fn.startsWith('attention:'))).toEqual(['attention:call', 'attention:finish'])
      expect(b.asked.find((x) => x.path === 'attention:finish')!.args).toEqual({ call: 'call-1' })
      // From a file, which is read only where it is small enough to be one
      const file = path.join(m.home, 'small.html')
      writeFileSync(file, small)
      b.asked.length = 0
      expect((await run(m, ['attention', 'Run it?', '--file', file], { ...b.env, ...started })).code).toBe(0)
      expect((b.asked.find((x) => x.path === 'attention:call')!.args.html as { size: number }).size).toBe(Buffer.byteLength(small))
      // What It would refuse is refused here, in its words, and nothing is sent
      b.asked.length = 0
      const large = path.join(m.home, 'large.html')
      writeFileSync(large, 'x'.repeat(LIMITS.attentionBytes + 1))
      for (const [words, code] of [
        [['attention'], 'invalid'],
        [['attention', 'x'.repeat(LIMITS.attentionSentence + 1)], 'invalid'],
        [['attention', 'Which?', '--html', small, '--file', file], 'invalid'],
        [['attention', 'Which?', '--html', ''], 'invalid'],
        [['attention', 'Which?', '--file', large], 'limit'],
        [['attention', 'Which?', '--file', path.join(m.home, 'not-there.html')], 'invalid'],
        [['attention', 'Which?', '--off'], 'invalid'],
      ] as const) {
        const refused = await run(m, [...words], { ...b.env, ...started })
        expect([words[1]?.slice(0, 20), refused.code !== 0, error(refused).code]).toEqual([words[1]?.slice(0, 20), true, code])
      }
      expect(b.asked.filter((x) => x.path.startsWith('attention:'))).toEqual([])
      // Taken back, for the workspace or for a page
      expect(printed(await run(m, ['attention', '--off'], { ...b.env, ...started }))).toEqual({ withdrawn: true })
      expect(b.asked.find((x) => x.path === 'attention:off')!.args).toEqual({ key: WORKSPACE, conversation })
      b.asked.length = 0
      expect(printed(await run(m, ['attention', '--off', '--id', 'plan'], { ...b.env, ...started }))).toEqual({ withdrawn: true })
      expect(b.asked.find((x) => x.path === 'attention:off')!.args).toEqual({ slug: 'plan', conversation })
      // In a conversation that is no workspace, a call names a page, and one that names none is told so before It is asked
      b.asked.length = 0
      const nowhere = await run(m, ['attention', 'Look'], b.env)
      expect([nowhere.code, error(nowhere).code, error(nowhere).hint]).toEqual([1, 'not_found', expect.stringContaining('--id <id>')])
      expect(b.asked.filter((x) => x.path.startsWith('attention:'))).toEqual([])
      expect((await run(m, ['attention', 'Look', '--id', 'plan'], b.env)).code).toBe(0)
      expect(b.asked.find((x) => x.path === 'attention:call')!.args).toEqual({ slug: 'plan', sentence: 'Look' })
      // How to call, which is the agent skill's part on it: that a choice the page carries is made there, with an example of a small page
      for (const words of [
        ['attention', '--help'],
        ['help', 'attention'],
      ]) {
        const help = (await run(m, words, b.env)).out
        expect(help.replace(/\s+/g, ' ')).toContain('A choice your page carries is made on the page.')
        expect(help).toContain('<button data-do="delete">Delete them</button>')
        expect(help).toContain(`at most ${LIMITS.attentionBytes / 1024} KB`)
      }
      // An It that says it takes no calls is not asked for one
      b.config.answer = () => ({ protocol: 1, issuer: 'http://127.0.0.1:23001', takes: [] })
      b.asked.length = 0
      const older = await run(m, ['attention', 'Which?'], { ...b.env, ...started })
      expect([older.code, error(older).message]).toEqual([2, expect.stringContaining('takes no calls')])
      expect(b.asked.filter((x) => x.path.startsWith('attention:'))).toEqual([])
      // And the commands it had for a question are no commands
      for (const gone of ['ask', 'unask']) expect(error(await run(m, [gone, 'Which?'], { ...b.env, ...started })).message).toBe(`No such command: ${gone}`)
    } finally {
      await b.close()
    }
  })

  test.each(['lost reply', 'still unavailable', 'refused', 'lost start'])('finishing an attention call with a small page: %s', async (problem) => {
    const m = machine()
    let finishes = 0
    const b = await backend(m, ({ path: fn }) => {
      if (fn === 'attention:call') {
        if (problem === 'lost start') return Symbol.for('backend-unreachable')
        return { call: 'call-1', open: false, replaced: false, id: 'plan', upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      }
      if (fn !== 'attention:finish') return null
      finishes++
      if (problem === 'refused') return new Refusal({ code: 'conflict', message: 'The small page did not arrive whole.' })
      if (finishes === 1 || problem === 'still unavailable') return Symbol.for('backend-unreachable')
      return { call: 'call-1', open: true, replaced: false }
    })
    b.config.answer = () => ({ protocol: 1, issuer: 'http://127.0.0.1:23001', takes: Object.values(TAKES) })
    try {
      const ran = await run(m, ['attention', 'Which week?', '--id', 'plan', '--html', '<button>May</button>'], b.env)
      expect(b.asked.filter((x) => x.path === 'attention:call')).toHaveLength(1)
      expect(b.uploads).toHaveLength(problem === 'lost start' ? 0 : 1)
      const expected = problem === 'lost start' ? 0 : problem === 'refused' ? 1 : 2
      expect(b.asked.filter((x) => x.path === 'attention:finish').map((x) => x.args)).toEqual(Array(expected).fill({ call: 'call-1' }))
      if (problem === 'lost reply') expect([ran.code, printed(ran).call]).toEqual([0, 'call-1'])
      else expect([ran.code, error(ran).code]).toEqual([1, problem === 'refused' ? 'conflict' : 'unavailable'])
    } finally {
      await b.close()
    }
  })

  test('is given what the small page of its call sent, for its workspace and for a page, in words an agent reads', async () => {
    const m = machine()
    const answer = {
      id: 'answer-1',
      artifact: `.${WORKSPACE}`,
      title: '',
      name: 'run',
      payload: JSON.stringify({ now: true }),
      at: 1,
      attended: true,
      session: conversation,
      workspace: WORKSPACE,
      call: { sentence: 'Run the migration?' },
      delivery: 'pending',
      route: null,
      outcome: null,
    }
    const onPage = { ...answer, id: 'answer-2', artifact: 'plan', title: 'The plan', workspace: undefined }
    const b = await backend(m, ({ path: fn, args }) =>
      fn === 'delivery:get' ? (args.id === 'answer-1' ? answer : onPage) : fn === 'workspaces:bind' ? {} : null,
    )
    try {
      const read = printed(await run(m, ['action', 'answer-1'], { ...b.env, ...started }))
      expect(read).toMatchObject({ workspace: WORKSPACE, action: 'run', data: { now: true }, answersYourCall: true, call: 'Run the migration?' })
      expect(read.text).toContain(
        '[It] The small page of your call in It, in the workspace this conversation is, sent this just after someone used it: run {"now":true}',
      )
      expect(read.text).toContain('The call was "Run the migration?", and it is closed now.')
      const page = printed(await run(m, ['action', 'answer-2'], { ...b.env, ...started }))
      expect(page).toMatchObject({ page: 'plan', answersYourCall: true, call: 'Run the migration?', answer: expect.stringContaining('answer on the page') })
      expect(page.text).toContain('[It] The small page of your call for the page "The plan" (plan) sent this')
    } finally {
      await b.close()
    }
  })

  test('a page it creates and opens is shown as its own, so that the workspace shows it, and is said to reach it by being reopened', async () => {
    const m = machine()
    writeFileSync(path.join(m.home, 'plan.html'), '<h1>Lisbon</h1>')
    const b = await backend(m, ({ path: fn, args }) => {
      if (fn === 'publish:begin') return { artifactId: 'artifact-1', slug: args.slug, version: 1, upload: { url: `${b.url}/upload/`, grant: 'a-grant' } }
      if (fn === 'publish:finish') return { slug: 'trip', version: 1, url: 'https://site.example/p/trip' }
      if (fn === 'displays:show') return { displays: ['Desk'] }
      return null
    })
    try {
      const made = await run(m, ['create', 'Trip', '--id', 'trip', '--file', 'plan.html', '--open'], { ...b.env, ...started })
      expect([made.code, made.err]).toEqual([0, ''])
      expect(b.asked.find((x) => x.path === 'displays:show')!.args).toEqual({ slug: 'trip', session: conversation })
      expect(printed(made)).toMatchObject({ id: 'trip', shownOn: ['Desk'] })
    } finally {
      await b.close()
    }
  })
})
