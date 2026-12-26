// `entry.ts`, which the standalone program starts with: a hook goes straight to its own code, and
// is to do there exactly what it does by way of `main.ts`. Both are built and run as an agent app
// runs them, under Bun, against one stand-in for the connector, and compared in all they print,
// ask and leave. Without a Bun on the PATH only what a hook loads is looked at.
import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { MARK } from '@it/protocol'
import { build, type Metafile } from 'esbuild'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

vi.setConfig({ testTimeout: 60_000 })

const TOKEN = 'a'.repeat(48)
let scratch: string
let connector: http.Server
/** What the connector was asked, in order, with what is made anew each time left out, and what it answers by the start of an address. */
let asked: string[] = []
let answers: Record<string, unknown> = {}
/** How an answer is sent: as the connector sends it, with its length said beforehand, a few bytes at a time, sealed by one who has not the token, or not at all. */
let sends: 'pieces' | 'length' | 'bytes' | 'unsealed' | 'never' = 'pieces'
let inputs: Metafile['inputs']
const bun = (process.env.PATH ?? '')
  .split(path.delimiter)
  .map((dir) => path.join(dir, process.platform === 'win32' ? 'bun.exe' : 'bun'))
  .find((file) => existsSync(file))
/** The connector, as far as a hook goes. */
const answer: http.RequestListener = (req, res) => {
  let text = ''
  req
    .on('data', (c) => (text += c))
    .on('end', () => {
      const seal = (what: string) => createHmac('sha256', TOKEN).update(`${req.headers['x-it-nonce']}\n${what}`).digest('hex')
      // Over a port the token itself is never shown, and what is asked is sealed with it
      const proven = req.headers['x-it-token'] === undefined && req.headers['x-it-mac'] === seal(`${req.method}\n${req.url}\n${text}`)
      const shown = req.headers['x-it-token'] === TOKEN && req.headers['x-it-mac'] === undefined
      asked.push(`${req.method} ${req.url} ${text}${req.socket.remoteAddress ? (proven ? '' : ' UNPROVEN') : shown ? ' shown' : ' UNPROVEN'}`)
      if (sends === 'never') return
      const answer = JSON.stringify(Object.entries(answers).find(([start]) => req.url!.startsWith(start))?.[1] ?? { ok: true })
      const mac = sends === 'unsealed' ? 'b'.repeat(64) : seal(`200\n${answer}`)
      const length = { 'content-length': Buffer.byteLength(answer) }
      if (sends !== 'bytes')
        return res.writeHead(200, { 'content-type': 'application/json', 'x-it-mac': mac, ...(sends === 'length' ? length : {}) }).end(answer)
      req.socket.setNoDelay(true)
      const bytes = [
        ...Buffer.from(
          `HTTP/1.1 200 OK\r\nx-it-mac: ${mac}\r\nconnection: close\r\ntransfer-encoding: chunked\r\n\r\n${Buffer.byteLength(answer).toString(16)}\r\n${answer}\r\n0\r\n\r\n`,
        ),
      ]
      const next = () => (bytes.length ? req.socket.write(Buffer.from(bytes.splice(0, 7)), () => setImmediate(next)) : req.socket.end())
      next()
    })
}
beforeAll(async () => {
  scratch = mkdtempSync(path.join(os.tmpdir(), 'it-entry-'))
  const made = await build({
    entryPoints: { entry: path.join(__dirname, 'src/entry.ts'), main: path.join(__dirname, 'src/main.ts') },
    bundle: true,
    metafile: true,
    absWorkingDir: path.join(__dirname, '../..'),
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outdir: scratch,
    outExtension: { '.js': '.mjs' },
    external: ['bun:ffi'],
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    logLevel: 'silent',
  })
  inputs = made.metafile.inputs
  connector = http.createServer(answer)
  await new Promise<void>((resolve) => connector.listen(0, '127.0.0.1', resolve))
}, 60_000)
afterAll(async () => {
  await new Promise((resolve) => connector.close(resolve))
  rmSync(scratch, { recursive: true, force: true })
})
beforeEach(() => {
  answers = {}
  sends = 'pieces'
})

test('a hook loads its own code and nothing else, until it has something to hand over', () => {
  const files = new Set<string>()
  const next = ['entry', 'hook-quick', 'hooks'].map((name) => `packages/cli/src/${name}.ts`)
  const own = new Set<string>()
  for (let file = next.pop(); file; file = next.pop()) {
    if (files.has(file)) continue
    files.add(file)
    for (const one of inputs[file]!.imports)
      if (one.external) own.add(one.path)
      else if (one.kind !== 'dynamic-import') next.push(one.path)
  }
  // Each of these is small, and none of them is what the commands share, the protocol, or anyone else's package
  expect([...files].map((file) => path.posix.basename(file)).sort()).toEqual([
    'addon-runtime.ts',
    'asking.ts',
    'carried.generated.ts',
    'entry.ts',
    'home.ts',
    'hook-quick.ts',
    'hooks.ts',
    'installation-home.ts',
    'no-native.ts',
    'profiles.ts',
  ])
  // What it prints with brings `ws` along, which is kept from looking for native code before anything else is loaded (`no-native.ts`)
  expect(inputs['packages/cli/src/entry.ts']!.imports[0]?.path).toBe('packages/cli/src/no-native.ts')
  // Nor anything of the runtime's that brings connections or streams with it
  expect([...own].sort()).toEqual(['node:fs', 'node:os', 'node:path'])
})

describe.skipIf(!bun)('under Bun', () => {
  /** Runs one of the two with these words, in a folder of its own, and gives everything that can be seen of it from outside. */
  async function ran(program: 'entry' | 'main', words: string[], said = '', env: Record<string, string> = {}, running: boolean | string = true) {
    const home = mkdtempSync(path.join(scratch, 'home-'))
    const it = path.join(home, '.it')
    mkdirSync(it)
    if (running)
      writeFileSync(
        path.join(it, 'connector.json'),
        JSON.stringify({
          ...(typeof running === 'string' ? { socket: running } : { port: (connector.address() as AddressInfo).port }),
          token: TOKEN,
          pid: process.pid,
          version: '0.0.0',
        }),
      )
    asked = []
    const child = spawn(bun!, [path.join(scratch, `${program}.mjs`), ...words], {
      cwd: home,
      env: {
        PATH: process.env.PATH!,
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        HOME: home,
        USERPROFILE: home,
        IT_HOME: it,
        IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage',
        ...env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (c) => (out += c))
    child.stderr.on('data', (c) => (err += c))
    child.stdin.on('error', () => {})
    child.stdin.end(said)
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve))
    const left = (readdirSync(it, { recursive: true }) as string[]).map((file) => file.replaceAll('\\', '/')).sort()
    // Its folder is another each time, and is named the same in all that is compared
    const plain = (text: string) => text.replaceAll(JSON.stringify(home).slice(1, -1), 'HOME').replaceAll(home, 'HOME')
    return { code, out: plain(out), err: plain(err), asked: asked.map(plain), left, it }
  }
  /** What the first of the two did, held to being all that the second did. */
  async function both(words: string[], said = '', env: Record<string, string> = {}, running: boolean | string = true) {
    const [short, long] = [await ran('entry', words, said, env, running), await ran('main', words, said, env, running)]
    const { it: _, ...seen } = short
    const { it: __, ...expected } = long
    expect(seen).toEqual(expected)
    return short
  }
  const event = (name: string, more: Record<string, unknown> = {}) =>
    JSON.stringify({ session_id: 'thread-1', cwd: path.resolve('/a/project'), hook_event_name: name, ...more })

  test('a hook does by itself what it does by way of the whole program, at each moment Codex runs one', async () => {
    const started = await both(['hook', 'codex'], event('SessionStart'))
    expect([started.code, JSON.parse(started.out).hookSpecificOutput.hookEventName, started.err]).toEqual([0, 'SessionStart', ''])
    expect(started.asked).toHaveLength(1)
    // It leaves its note that the person approved the hook, as it always has
    expect(started.left.some((file) => file.includes('codex'))).toBe(true)

    // A click that waits is handed over, and only then confirmed
    answers = {
      '/clicks': { clicks: [{ id: 'k1', text: '[It] pressed yes', receipt: 'r1' }] },
      '/marked': { ok: true, marks: ['m1'], texts: ['[It] what a mark stood for'] },
    }
    for (const name of ['PostToolUse', 'Stop']) {
      const handed = await both(['hook', 'codex'], event(name))
      expect(handed.code).toBe(0)
      expect(handed.out).toContain('[It] pressed yes')
      expect(handed.asked.at(-1)).toBe('POST /ack {"ids":["k1"],"receipts":["r1"],"woke":false}')
    }
    const turn = await both(['hook', 'codex'], event('UserPromptSubmit', { prompt: MARK }))
    expect(turn.out).toContain('what a mark stood for')
    expect(turn.asked.at(-1)).toContain('"taken":["m1"]')
  })

  test('a hook breaks nothing where nothing answers, nothing is said, or the app is one with no hook', async () => {
    for (const [words, said, running] of [
      [['hook', 'codex'], event('PostToolUse'), false],
      [['hook', 'codex'], '', true],
      [['hook', 'codex'], 'not json', true],
      [['hook', 'claude-code'], event('Stop'), true],
    ] as const) {
      const quiet = await both([...words], said, {}, running)
      expect([quiet.code, quiet.out, quiet.err]).toEqual([0, '', ''])
    }
  })

  test('a hook reads what the connector answers however it is sent, and takes nothing from anything else', async () => {
    answers = { '/clicks': { clicks: [{ id: 'k1', text: '[It] pressed “ja”', receipt: 'r1' }] } }
    for (sends of ['length', 'bytes'] as const) expect((await both(['hook', 'codex'], event('PostToolUse'))).out).toContain('pressed “ja”')
    // Something else took its port, and answers without the token
    sends = 'unsealed'
    expect((await both(['hook', 'codex'], event('PostToolUse'))).out).toBe('')
    // And one that never answers is given up on, so that the agent goes on
    sends = 'never'
    const began = Date.now()
    expect((await ran('entry', ['hook', 'codex'], event('PostToolUse'))).out).toBe('')
    expect(Date.now() - began).toBeLessThan(15_000)
  })

  test('an answer longer than any the connector gives is not read', async () => {
    answers = { '/clicks': { clicks: [{ id: 'k1', text: 'x'.repeat(1_100_000), receipt: 'r1' }] } }
    expect((await both(['hook', 'codex'], event('PostToolUse'))).out).toBe('')
  })

  test('a hook asks the connector itself, whatever proxy its environment names', async () => {
    // Each by itself: a runtime may show one of them and not another
    for (const name of ['http_proxy', 'https_proxy', 'all_proxy'])
      for (const as of [name, name.toUpperCase()])
        expect((await ran('entry', ['hook', 'codex'], event('PostToolUse'), { [as]: 'http://127.0.0.1:9' })).asked, as).toHaveLength(2)
  })

  test('a hook prints nothing of what it asks, whatever Bun is told to print', async () => {
    const quiet = await ran('entry', ['hook', 'codex'], event('PostToolUse'), { BUN_CONFIG_VERBOSE_FETCH: '1' })
    expect([quiet.asked.length, quiet.out, quiet.err]).toEqual([2, '', ''])
  })

  // Windows has no socket of this kind, and the connector is reached over a port there
  test.skipIf(process.platform === 'win32')('a hook shows the token over the socket that only this user can open', async () => {
    const socket = path.join(mkdtempSync(path.join(os.tmpdir(), 'it-')), 's')
    const there = http.createServer(answer)
    await new Promise<void>((resolve) => there.listen(socket, resolve))
    try {
      answers = { '/clicks': { clicks: [{ id: 'k1', text: '[It] pressed yes', receipt: 'r1' }] } }
      const seen = await both(['hook', 'codex'], event('PostToolUse'), {}, socket)
      expect(seen.out).toContain('[It] pressed yes')
      expect(seen.asked).toHaveLength(3)
      for (const one of seen.asked) expect(one).toMatch(/ shown$/)
    } finally {
      await new Promise((resolve) => there.close(resolve))
      rmSync(path.dirname(socket), { recursive: true, force: true })
    }
  })

  test('a hook that finds reporting turned off in its environment turns it off, and still does its work', async () => {
    const off = await both(['hook', 'codex'], event('SessionStart'), { DO_NOT_TRACK: '1' })
    expect(existsSync(path.join(off.it, 'telemetry-off'))).toBe(true)
    expect(off.out).toContain('SessionStart')
  })

  test('every other line is the whole program’s, a hook’s that is written otherwise among them', async () => {
    for (const words of [['version'], ['help'], ['--%', 'hook', 'codex'], ['hook'], ['hook', 'codex', 'more'], ['hook', '--help'], ['no-such-command'], []])
      await both(words, event('SessionStart'))
    const version = await ran('entry', ['version'])
    expect([version.code, typeof JSON.parse(version.out).version]).toEqual([0, 'string'])
    expect((await ran('entry', ['no-such-command'])).code).toBe(2)
  })
})
