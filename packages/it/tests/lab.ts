// The native door and content service as the repository's tests ask them: `it lab`, a build of the
// program that has in it what only a test needs (the feature `lab` of the crate). Nothing the
// program decides is decided here.
//
// What a test does to the service from inside, this does to the program from outside: the clock a
// test moves is sent with each request, and the few calls to the disk that a test stands in for are
// asked of this module by the program at the moment it is about to make them, so that the test's
// own stand-in runs. The program is the one every test starts, which `npm run generate` builds with
// that in it; what is given out has nothing of it.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { constants, existsSync, linkSync, readFileSync, writeFileSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterAll } from 'vitest'
import { native } from '../../cli/test-native'

export const PROGRAM = native
const RealDate = Date
/** The time where a test holds the clock, and nought where it runs by itself. */
export const held = () => (globalThis.Date === RealDate ? 0 : Date.now())

/** Asks the program to work one thing out. */
export function pure(fn: string, args: unknown[]): any {
  const ran = spawnSync(PROGRAM, ['lab', 'pure'], { input: `${JSON.stringify({ fn, args })}\n`, encoding: 'utf8', maxBuffer: 1 << 28 })
  if (ran.status !== 0) throw new Error(`${fn}: ${ran.status} ${ran.stderr} ${ran.error ?? ''}`)
  return JSON.parse(ran.stdout).is
}

export interface Line {
  [name: string]: any
}
export interface Lab {
  /** Where it takes requests that are handed to it as though they had come from anywhere. */
  port: number
  key: string
  own: string
  /** The time it is told with everything that is said to it, so that two things said at once never have it at two times. */
  now: () => number
  /** Tells it something, and answers once it is done. */
  tell(what: string, more?: Line): Promise<Line>
  end(): void
}
const agent = new http.Agent({ keepAlive: true, maxSockets: 256 })
/** As it is before a test puts another clock in its place. */
const inTurn = setImmediate
/** The connections of which it is known that they may end as they like. */
const quiet = new WeakSet<object>()
const handles = new Map<number, any>()
let handle = 1

/** What a test stands in for at the disk, asked by the program. An answer without `done` leaves the call to the program itself. */
async function disk(line: Line): Promise<Line> {
  switch (line.ask) {
    case 'mkdir':
      await fsp.mkdir(line.path, { recursive: true, mode: 0o700 })
      return { done: true }
    case 'link':
      linkSync(line.path, line.to)
      return { done: true }
    case 'statfs': {
      const s: any = await fsp.statfs(line.path, { bigint: true })
      const free = Number(s.bavail) * Number(s.bsize)
      return { free: s.bavail >= 0n && s.bsize > 0n && Number.isFinite(free) ? free : null }
    }
    case 'open': {
      const flags = line.how === 'read' ? constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) : line.how
      let h: any
      try {
        h = line.how === 'wx' ? await fsp.open(line.path, flags, 0o600) : await fsp.open(line.path, flags)
      } catch (err: any) {
        // What the system itself refuses, the program is left to find out by its own call
        if (err?.syscall && line.how !== 'wx') return {}
        throw err
      }
      // Of one that is only read nothing more is asked
      const fails = ['sync', 'close', 'write'].filter((what) => Object.hasOwn(h, what))
      if (line.how !== 'wx' || fails.length === 0) {
        await h.close()
        return {}
      }
      handles.set(handle, h)
      return { handle: handle++, fails }
    }
    case 'handle': {
      const h = handles.get(line.handle)
      if (line.what === 'close') handles.delete(line.handle)
      await h[line.what](Buffer.alloc(0), 0, 0, 0)
      return {}
    }
  }
  throw new Error(`asked for ${line.ask}`)
}

const running = new Set<ChildProcess>()
// Told to end, each takes its folder with it. One whose test is broken off is told so by the end of its stdin, but not on Windows, where it dies with whoever started it.
afterAll(() => Promise.all([...running].map((child) => new Promise((ended) => child.once('exit', ended).stdin!.end()))))

/**
 * Starts a door or a content service, and answers with it at once: its folders are there then, and what others left is gone. `home`
 * is a folder made for it alone, which the program takes away as it ends.
 */
export function start(
  home: string,
  settings: Line,
  heard: { log(line: string): void; erased?(person: string): void | Promise<void> },
  env: Record<string, string> = {},
  now: () => number = held,
): Lab {
  const [file, ready] = [path.join(home, 'lab.json'), path.join(home, 'ready.json')]
  writeFileSync(file, JSON.stringify({ ...settings, ready }))
  const child: ChildProcess = spawn(PROGRAM, ['lab', file], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env, IT_HOME: home } })
  const wait = new Int32Array(new SharedArrayBuffer(4))
  for (let i = 0; !existsSync(ready); i++) {
    let gone = child.pid === undefined
    try {
      process.kill(child.pid!, 0)
      // One that has ended and was not yet asked about still has its number, on Linux as a letter of its state
      if (i > 20 && process.platform === 'linux') gone = /^State:\s+Z/m.test(readFileSync(`/proc/${child.pid}/status`, 'utf8'))
    } catch {
      gone = true
    }
    if (gone || i > 12_000) throw new Error('the native program did not start')
    Atomics.wait(wait, 0, 0, 5)
  }
  running.add(child)
  const said = JSON.parse(readFileSync(ready, 'utf8')) as Line
  let next = 1
  const waiting = new Map<number, (line: Line) => void>()
  const write = (line: Line) => child.stdin!.write(`${JSON.stringify({ now: now(), ...line })}\n`)
  const answer = async (line: Line): Promise<Line> => {
    if (line.ask === 'log') {
      try {
        heard.log(line.line)
      } catch {}
      return {}
    }
    if (line.ask === 'erased') {
      await heard.erased?.(line.person)
      return {}
    }
    return disk(line)
  }
  let rest = ''
  child.stdout!.setEncoding('utf8').on('data', (piece: string) => {
    rest += piece
    for (let cut = rest.indexOf('\n'); cut >= 0; cut = rest.indexOf('\n')) {
      const line = JSON.parse(rest.slice(0, cut)) as Line
      rest = rest.slice(cut + 1)
      if (line.ask)
        answer(line).then(
          (is) => write({ ...is, n: line.n }),
          (err) => write({ error: String(err?.code ?? err?.name ?? 'unknown'), n: line.n }),
        )
      else if (line.done !== undefined) {
        waiting.get(line.done)?.(line)
        waiting.delete(line.done)
      }
    }
  })
  child.on('error', () => {})
  child.on('exit', () => {
    running.delete(child)
    for (const done of waiting.values()) done({ ended: true })
    waiting.clear()
  })
  child.stdin!.on('error', () => {})
  for (const it of [child, child.stdin, child.stdout] as any[]) it.unref?.()
  return {
    port: said.port,
    key: said.key,
    own: said.own,
    now,
    tell: (what, more = {}) =>
      new Promise((resolve) => {
        if (child.exitCode !== null) return resolve({ ended: true })
        const id = next++
        waiting.set(id, resolve)
        write({ do: what, id, ...more })
      }),
    end: () => void child.stdin!.end(),
  }
}

/** Headers as pairs of a name and what it says. */
export function pairs(headers: Headers): [string, string][] {
  const all: [string, string][] = []
  headers.forEach((value, name) => {
    all.push([name, value])
  })
  return all
}

/** One request, handed to the program as though it had come to a port from an address, and its answer. */
export async function hand(
  lab: Lab,
  part: string,
  asked: {
    method: string
    target: string
    headers: Headers
    body: ReadableStream<Uint8Array> | null
    port: number
    address: string
    scheme?: string
  },
): Promise<Response> {
  const { method, target, port, address, scheme, body } = asked
  const handed = JSON.stringify({
    key: lab.key,
    part,
    method,
    target,
    port,
    address,
    scheme,
    body: body !== null,
    headers: pairs(asked.headers),
    now: lab.now(),
  })
  const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
    let answered = false
    const reader = body?.getReader()
    const sent = http.request(
      {
        agent,
        host: '127.0.0.1',
        port: lab.port,
        method: method === 'HEAD' ? 'HEAD' : body ? 'POST' : 'GET',
        path: '/',
        headers: {
          'x-it-handed': handed.replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`),
          ...(body ? { 'transfer-encoding': 'chunked' } : {}),
        },
      },
      (res) => {
        answered = true
        // What it has answered without reading to the end, it is not sent the rest of
        void reader?.cancel().catch(() => {})
        resolve(res)
      },
    )
    sent.on('error', (err) => (answered ? undefined : reject(err)))
    sent.on('socket', (s) => {
      if (quiet.has(s)) return
      quiet.add(s)
      s.on('error', () => {})
    })
    if (!reader) return void sent.end()
    sent.flushHeaders()
    void (async () => {
      let unheard = 0
      for (;;) {
        // A body that is always ready, on a connection that takes it all, would never let Node read the answer that has come meanwhile
        if (unheard >= 65_536) {
          unheard = 0
          await new Promise((resolve) => inTurn(resolve))
        }
        const { done, value } = await reader.read()
        if (answered || sent.destroyed) return
        if (done) return void sent.end()
        unheard += value.length
        if (!sent.write(value))
          await new Promise<void>((r) =>
            sent
              .once('drain', r)
              .once('close', r)
              .once('response', () => r()),
          )
      }
      // Whoever was sending it stopped: so does this, part of the way through, and goes on listening for the answer
    })().catch(async () => {
      while (!sent.socket || sent.socket.connecting) await new Promise((r) => setTimeout(r, 5))
      // What was sent before goes first
      setTimeout(() => sent.socket?.end(), 50)
    })
  })
  const says = new Headers()
  for (let i = 0; i < response.rawHeaders.length; i += 2)
    if (!/^(connection|transfer-encoding|keep-alive|date)$/i.test(response.rawHeaders[i]!)) says.append(response.rawHeaders[i]!, response.rawHeaders[i + 1]!)
  const empty = method === 'HEAD' || [204, 205, 304].includes(response.statusCode!)
  if (empty) response.resume()
  return new Response(empty ? null : (Readable.toWeb(response) as ReadableStream<Uint8Array>), { status: response.statusCode, headers: says })
}
