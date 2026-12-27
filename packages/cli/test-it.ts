// An It that a test stands in for, asked by the native program itself: the backend's calls and its
// live protocol, the door, and the connector. Each answers as the real one does, unless the test
// says otherwise, and keeps what it was asked.
import { type ChildProcess, spawn } from 'node:child_process'
import { createHash, createHmac, generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { Duplex } from 'node:stream'
import { TAKES } from '@it/protocol'
import { textOf } from './src/lib'
import { native } from './test-native'

/** An action as It lists it. */
export const action = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  artifact: 'board',
  title: 'Board',
  name: 'press',
  payload: '{}',
  at: 1,
  attended: true as boolean | null,
  session: null as { harness: string; id: string } | null,
  ...more,
})
export type Action = ReturnType<typeof action> & { cursor?: string }

/**
 * What a function answers: a value, a refusal of It's own, a failure it keeps the reason of to
 * itself, another status than the good one, or a connection that is cut off or never answered.
 */
export type Answer =
  | { value: unknown; cut?: boolean }
  | { refuse: { code: string; message: string; [more: string]: unknown } }
  | { error: string }
  | { status: number; text: string }
  | 'never'

const KEY = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' })
const SECRET = 'a'.repeat(48)
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
/** Waits until something is so, or says what was waited for. */
export async function until(what: string, ok: () => boolean, ms = 20_000) {
  for (const by = Date.now() + ms; !ok(); await sleep(10)) if (Date.now() > by) throw new Error(`Waited ${ms} ms for ${what}.`)
}

/** An agent app whose program is one that Node runs, as OpenCode's is, and which runs the command it is given, called by the name in `CALLED` where there is one and it is no other app: what to put before that command. */
export function agentApp(home: string, name: string): string[] {
  const program = path.join(home, 'bin', name)
  mkdirSync(path.dirname(program), { recursive: true })
  const runs = `const { status } = require('node:child_process').spawnSync(process.argv[2], process.argv.slice(3), { argv0: process.argv[2] === process.execPath ? undefined : process.env.CALLED, stdio: 'inherit' })`
  // Written once: one that is being written anew is empty for a moment, and what is started then does nothing and ends well
  if (!existsSync(program)) writeFileSync(program, `${runs}\nprocess.exit(status ?? 1)\n`)
  return [process.execPath, program]
}
/** A timestamp of the live protocol: a number of eight bytes, low first, in base64. */
const u64 = (n: number) => {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(BigInt(n))
  return b.toString('base64')
}
/** The messages of one WebSocket, written and read by hand. */
function messages(socket: Duplex, onText: (text: string) => void) {
  let got = Buffer.alloc(0)
  socket.on('data', (piece: Buffer) => {
    got = Buffer.concat([got, piece])
    while (got.length >= 6) {
      const short = got[1]! & 127
      const from = short === 126 ? 4 : 2
      const length = short === 126 ? got.readUInt16BE(2) : short
      if (got.length < from + 4 + length) return
      const mask = got.subarray(from, from + 4)
      const body = got.subarray(from + 4, from + 4 + length).map((b, i) => b ^ mask[i % 4]!)
      if ((got[0]! & 15) === 1) onText(Buffer.from(body).toString())
      got = got.subarray(from + 4 + length)
    }
  })
  return (message: unknown) => {
    const body = Buffer.from(JSON.stringify(message))
    const long = Buffer.alloc(8)
    long.writeBigUInt64BE(BigInt(body.length))
    if (!socket.destroyed)
      socket.write(Buffer.concat([Buffer.from([0x81, body.length < 126 ? body.length : 127]), body.length < 126 ? Buffer.alloc(0) : long, body]))
  }
}

export interface Live {
  /** Every token it was shown. */
  tokens: string[]
  queries: Map<number, { name: string; args: any }>
  /** Tells what each of its queries answers now. */
  tell: () => void
  send: (message: unknown) => void
  cut: () => void
}

/** What the connector says to being told of a wait: nothing where it is late or silent, and `cut` or `forged` where what it says is not to be believed. */
export type Said = { ok?: boolean; clicks?: unknown[]; sessions?: unknown[]; late?: number; cut?: boolean; forged?: boolean }

export class StandIn {
  readonly home = mkdtempSync(path.join(os.tmpdir(), 'it-stand-in-'))
  readonly folder = path.join(this.home, '.it')
  /** What waits to be answered. */
  waiting: Action[] = []
  /** The receipt each action that was taken is held by, with the action. */
  readonly held = new Map<string, { receipt?: string; action: Action }>()
  /** What was asked of the backend. */
  readonly asked: { name: string; kind: string; args: any }[] = []
  readonly lives: Live[] = []
  /** What the connector was told, and what its door was asked beside that. */
  readonly told: any[] = []
  readonly heard: { url: string; body: any }[] = []
  /** The functions that answer otherwise than the real ones. `n` is how many times one was asked. */
  answers: Record<string, (args: any, n: number) => Answer | undefined> = {}
  connector: (body: any, n: number) => Said | undefined = () => undefined
  takes: string[] | null = Object.values(TAKES)
  /** What the door says to a file sent to it. */
  upload: (path: string) => number | 'never' = () => 200
  /** How long a token lasts, in seconds, and what is said instead of giving one. */
  lifetime = 300
  noToken: { status: number; body: unknown } | undefined
  /** The record of the page under the id `board`: another once the page is deleted and made again. */
  page = 'pg1'
  tokens = 0
  #ts = 0
  #backend = http.createServer()
  #connector: http.Server | undefined
  #port = 0

  static async start(more: Partial<StandIn> = {}, { reporting = false, connected = true } = {}) {
    const s = Object.assign(new StandIn(), more)
    mkdirSync(s.folder)
    await s.up()
    writeFileSync(path.join(s.folder, 'machine.json'), JSON.stringify({ id: 'machine-1', name: 'test', key: KEY, at: s.url }))
    if (reporting) writeFileSync(path.join(s.folder, 'telemetry.json'), JSON.stringify({ told: 1, installation: '11111111-1111-4111-8111-111111111111' }))
    else writeFileSync(path.join(s.folder, 'telemetry-off'), '')
    if (connected) await s.connect()
    return s
  }
  get url() {
    return `http://127.0.0.1:${this.#port}`
  }
  /** What was asked of one function. */
  of = (name: string) => this.asked.filter((c) => c.name === name).map((c) => c.args)
  /** The actions that It was told were handed over. */
  handedOff = () => this.of('delivery:handedOff').map((a) => a.id)
  /** Adds what the person did, and tells whoever watches. */
  act(...actions: Action[]) {
    this.waiting.push(...actions)
    this.changed()
  }
  changed() {
    for (const live of this.lives) live.tell()
  }

  #usual(name: string, args: any): Answer {
    const cursor = (c: string) => Number(c.split('.')[1] ?? 0)
    switch (name) {
      case 'artifacts:get':
        return { value: { slug: 'board', title: 'Board' } }
      case 'delivery:waiting':
        return { value: this.waiting.slice(0, 50).map(({ cursor: _, ...x }) => x) }
      case 'delivery:waitingFor':
        return { value: this.waiting.filter((x) => x.session?.id === args.session.id && x.session?.harness === args.session.harness) }
      case 'delivery:waitingPage': {
        if (args.after === undefined) {
          const left = this.waiting.length - 50
          return {
            value: { actions: this.waiting.slice(-50), from: left > 0 ? this.waiting[left - 1]!.cursor : `${this.page}.0`, more: false, earlier: left > 0 },
          }
        }
        if (args.after !== '0' && args.after.split('.')[0] !== this.page)
          return { refuse: { code: 'conflict', staleCursor: true, message: 'That cursor is of a page that was deleted. Start again without --after.' } }
        const later = this.waiting.filter((x) => cursor(x.cursor!) > cursor(args.after))
        return { value: { actions: later.slice(0, 50), from: args.after === '0' ? `${this.page}.0` : args.after, more: later.length > 50, earlier: false } }
      }
      case 'delivery:claim': {
        const free = this.waiting.filter((x) => args.ids.includes(x.id))
        for (const x of free) this.held.set(x.id, { receipt: args.receipt, action: x })
        this.waiting = this.waiting.filter((x) => !free.includes(x))
        this.changed()
        return { value: args.ids.filter((id: string) => free.some((x) => x.id === id) || (args.receipt && this.held.get(id)?.receipt === args.receipt)) }
      }
      case 'delivery:renew':
        return { value: args.receipts.filter((r: any) => this.held.get(r.id)?.receipt === r.receipt).map((r: any) => r.id) }
      case 'delivery:handedOff':
        return { value: { already: !this.held.delete(args.id), at: 1, harness: null } }
      case 'delivery:release': {
        const back = this.held.get(args.id)
        this.held.delete(args.id)
        if (back) this.act(back.action)
        return { value: null }
      }
      default:
        return { value: null }
    }
  }
  #answer(name: string, args: any): Answer {
    return this.answers[name]?.(args, this.of(name).length) ?? this.#usual(name, args)
  }

  /** The backend and the door, on one port. Started again it has the same one. */
  async up() {
    this.#backend = http.createServer(async (req, res) => {
      const json = (value: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
      const sent = await textOf(req)
      // A file of a page that is published
      if (req.method === 'PUT') {
        const said = this.upload(req.url!)
        return said === 'never' ? undefined : json({}, said)
      }
      const body = JSON.parse(sent || '{}')
      if (req.url === '/cli/config') return this.takes ? json({ protocol: 1, issuer: this.url, takes: this.takes, now: Date.now() }) : json({}, 500)
      if (req.url === '/bridge/token')
        return this.noToken ? json(this.noToken.body, this.noToken.status) : json({ token: `t${++this.tokens}`, expires_in: this.lifetime })
      // On a computer with much else on it, a port that was just given to this one may still be asked by whoever knew the program before it
      if (!req.url?.startsWith('/api/')) return json({}, 404)
      const args = body.args[0]
      this.asked.push({ name: body.path, kind: req.url!.slice(5), args })
      const said = this.#answer(body.path, args)
      if (said === 'never') return
      if ('status' in said) return res.writeHead(said.status).end(said.text)
      if ('error' in said) return json({ status: 'error', errorMessage: said.error }, 560)
      if ('refuse' in said) return json({ status: 'error', errorMessage: 'Uncaught ConvexError', errorData: said.refuse }, 560)
      const whole = JSON.stringify({ status: 'success', value: said.value ?? null, logLines: ['what the function wrote down'] })
      if (!said.cut) return res.writeHead(200, { 'content-type': 'application/json' }).end(whole)
      res.writeHead(200, { 'content-length': whole.length }).write(whole.slice(0, 20), () => req.socket.destroy())
    })
    this.#backend.on('upgrade', (req, socket) => {
      const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
      socket.on('error', () => {})
      this.#live(socket)
    })
    await new Promise<void>((resolve) => this.#backend.listen(this.#port, '127.0.0.1', resolve))
    this.#port = (this.#backend.address() as AddressInfo).port
  }
  down() {
    this.#backend.close()
    this.#backend.closeAllConnections()
    for (const live of this.lives) live.cut()
  }
  #live(socket: Duplex) {
    let at = { querySet: 0, identity: 0, ts: 0 }
    const change = (to: object, modifications: unknown[]) => {
      const from = at
      at = { ...at, ts: ++this.#ts, ...to }
      send({ type: 'Transition', startVersion: { ...from, ts: u64(from.ts) }, endVersion: { ...at, ts: u64(at.ts) }, modifications })
    }
    const answers = () =>
      [...live.queries].map(([queryId, q]) => {
        const said = this.#answer(q.name, q.args)
        const more = { queryId, logLines: [], journal: null }
        if (said !== 'never' && 'value' in said) return { type: 'QueryUpdated', value: said.value, ...more }
        return {
          type: 'QueryFailed',
          ...more,
          ...(said !== 'never' && 'refuse' in said ? { errorMessage: 'x', errorData: said.refuse } : { errorMessage: (said as { error: string }).error }),
        }
      })
    const send = messages(socket, (text) => {
      const m = JSON.parse(text)
      if (m.type === 'Authenticate') {
        live.tokens.push(m.value)
        change({ identity: m.baseVersion + 1 }, [])
      }
      if (m.type === 'ModifyQuerySet') {
        for (const q of m.modifications) live.queries.set(q.queryId, { name: q.udfPath, args: q.args[0] })
        change({ querySet: m.newVersion }, answers())
      }
    })
    const live: Live = {
      tokens: [],
      queries: new Map(),
      send,
      tell: () => live.queries.size && !socket.destroyed && change({}, answers()),
      cut: () => socket.destroy(),
    }
    this.lives.push(live)
  }

  /** The connector, at a socket where there are such things, or at a port, where what it says is sealed. */
  async connect(socket = false) {
    this.#connector = http.createServer(async (req, res) => {
      const body = JSON.parse((await textOf(req)) || '{}')
      if (req.url !== '/waiting') this.heard.push({ url: req.url!, body })
      else this.told.push(body)
      const usual: Said = { ok: true, ...(body.session ? { sessions: [body.session] } : {}) }
      const { late, cut, forged, ...said } = (req.url === '/waiting' && this.connector(body, this.told.length)) || usual
      if (late) await sleep(late)
      const text = JSON.stringify(said)
      const seal = createHmac('sha256', SECRET).update(`${req.headers['x-it-nonce']}\n200\n${text}`).digest('hex')
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), 'x-it-mac': forged ? 'ab'.repeat(32) : seal })
      if (cut) res.write(text.slice(0, 10), () => req.socket.destroy())
      else res.end(text)
    })
    const at = path.join(this.folder, 'connector.sock')
    await new Promise<void>((resolve) => (socket ? this.#connector!.listen(at, resolve) : this.#connector!.listen(0, '127.0.0.1', resolve)))
    const where = socket ? { socket: at } : { port: (this.#connector.address() as AddressInfo).port }
    writeFileSync(path.join(this.folder, 'connector.json'), JSON.stringify({ ...where, token: SECRET, pid: process.pid, version: 'x', startedAt: 1 }))
  }
  disconnect() {
    this.#connector?.close()
    this.#connector?.closeAllConnections()
  }

  /** Starts `it` with these words, as this stand-in's machine, or has another program start it. */
  it(words: string[], env: Record<string, string> = {}, stdio: ('ignore' | 'pipe' | number)[] = ['ignore', 'pipe', 'pipe'], by: string[] = []) {
    const system = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot! } : { PATH: '/usr/bin:/bin' }
    const [file, ...all] = [...by, native, ...words]
    const child = spawn(file!, all, { cwd: this.home, env: { ...system, HOME: this.home, USERPROFILE: this.home, IT_HOME: this.folder, ...env }, stdio })
    return new Started(child)
  }
  stop() {
    this.down()
    this.disconnect()
    rmSync(this.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}

/** A program that was started, with each line it prints as it prints it. */
export class Started {
  out = ''
  err = ''
  code: number | null | undefined
  signal: NodeJS.Signals | null | undefined
  readonly ended: Promise<this>
  constructor(readonly child: ChildProcess) {
    child.stdout?.on('data', (piece) => {
      this.out += piece
    })
    child.stderr?.on('data', (piece) => {
      this.err += piece
    })
    this.ended = new Promise((resolve) =>
      child.on('close', (code, signal) => {
        Object.assign(this, { code, signal })
        resolve(this)
      }),
    )
  }
  /** The whole lines so far. */
  get lines(): any[] {
    return this.out
      .split('\n')
      .slice(0, -1)
      .map((line) => JSON.parse(line))
  }
  get ids(): string[] {
    return this.lines.map((line) => line.id ?? line)
  }
  /** The error it ended with, as it says one to a program. */
  get error(): { code: string; message: string; hint?: string } {
    return JSON.parse(this.err.trim().split('\n').pop()!).error
  }
  async stop(signal: NodeJS.Signals = 'SIGTERM') {
    this.child.kill(signal)
    return this.ended
  }
}
