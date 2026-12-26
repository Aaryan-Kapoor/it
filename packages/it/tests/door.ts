// The native door as its tests ask it: `lab.ts` says how. What a test stands in for behind the door
// (the content service, and what sends notifications) is asked by the program from here.
import { createHmac, randomBytes } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { inHome, Problem } from '../../cli/src/lib'
import type { Backend } from '../../cli/src/serve/backend'
import type { ServiceConfig } from '../../cli/src/serve/config'
import type { Push } from '../../cli/src/serve/push'
import { tailnetName } from '../../cli/src/serve/tailnet'
import type { Site } from './assets'
import { hand, type Lab, type Line, pairs, pure, start } from './lab'

/** The content service as a test stands in for it. */
export type Content = Record<'showing' | 'upload' | 'download' | 'control', (request: Request, asked: { port: number; address: string }) => Promise<Response>>
/** What a test stands in for. What is not given is the real one. */
export interface DoorParts {
  content?: Content
  site?: Site
  push?: Push
  erased?: (person: string) => void | Promise<void>
  /** How long a request's body is waited for, in milliseconds. */
  patience?: number
  /** What time it is, in milliseconds. */
  now?: () => number
  /** What is put into the program's environment beside this one's. */
  env?: Record<string, string>
}
/** A request as though it had arrived. */
export interface Arrival {
  method: string
  /** What was asked for, as it was sent: a path and query, or an address written out in full. */
  target: string
  headers: Headers
  body: ReadableStream<Uint8Array> | null
  port: number
  address: string
  signal?: AbortSignal
}

export type { Site } from './assets'

/** The site's answers, as the program gives them. */
export function answerSite(site: Site, method: string, path: string, headers: Headers, secure = false): Response {
  const { status, headers: says, body } = pure('answerSite', [site, method, path, pairs(headers), secure])
  return new Response(body === null ? null : Buffer.from(body, 'base64url'), { status, headers: says })
}

/** Answers as the content service does that a test gave, each request rebuilt as it was handed on. */
async function standIn(content: Content): Promise<{ port: number; key: string; stop(): void }> {
  const key = randomBytes(24).toString('hex')
  const server = http.createServer({ maxHeaderSize: 256 * 1024 }, async (req, res) => {
    const said = JSON.parse(String(req.headers['x-it-handed'] ?? '{}'))
    if (said.key !== key) return void res.writeHead(403).end()
    const headers = new Headers()
    for (let i = 0; i < req.rawHeaders.length; i += 2)
      if (!/^(x-it-handed|transfer-encoding|connection)$/i.test(req.rawHeaders[i]!)) headers.append(req.rawHeaders[i]!, req.rawHeaders[i + 1]!)
    if (said.length !== null) headers.set('content-length', said.length)
    const request = new Request(`${said.scheme}://${req.headers.host}${req.url}`, {
      method: req.method,
      headers,
      ...(said.body ? { body: Readable.toWeb(req) as ReadableStream<Uint8Array>, duplex: 'half' } : {}),
    } as RequestInit)
    try {
      const response = await content[said.part as keyof Content](request, { port: said.port, address: said.address })
      const out: [string, string][] = []
      response.headers.forEach((value, name) => {
        if (name !== 'set-cookie') out.push([name, value])
      })
      for (const cookie of response.headers.getSetCookie()) out.push(['set-cookie', cookie])
      res.writeHead(response.status, out.flat())
      const reader = response.body?.getReader()
      res.once('close', () => void reader?.cancel().catch(() => {}))
      while (reader) {
        const { done, value } = await reader.read()
        if (done || res.destroyed) break
        if (!res.write(value)) await new Promise<void>((r) => void res.once('drain', r).once('close', r))
      }
      res.end()
    } catch {
      res.destroy()
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: (server.address() as { port: number }).port,
    key,
    stop: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}

/** The connector, as far as the door asks it anything: `/push`, over a port with every question and answer sealed. */
async function connector(home: string, push: Push): Promise<{ stop(): void }> {
  const token = randomBytes(24).toString('hex')
  const seal = (nonce: string, what: string) => createHmac('sha256', token).update(`${nonce}\n${what}`).digest('hex')
  const server = http.createServer((req, res) => {
    let text = ''
    req.setEncoding('utf8').on('data', (piece) => {
      text += piece
    })
    req.on('end', async () => {
      const nonce = String(req.headers['x-it-nonce'])
      const known = req.headers['x-it-mac'] === seal(nonce, `${req.method}\n${req.url}\n${text}`)
      const said = JSON.parse(text)
      const asked = new Request(`http://localhost${said.path}`, {
        method: said.method,
        headers: { authorization: said.authorization },
        ...(said.method === 'GET' ? {} : { body: said.body }),
      })
      const answer = known && req.url === '/push' ? await push.answer(asked, { address: '127.0.0.1' }) : new Response('{}', { status: 401 })
      const body = JSON.stringify({ status: answer.status, body: await answer.json() })
      res.writeHead(200, { 'content-type': 'application/json', 'x-it-mac': seal(nonce, `200\n${body}`) }).end(body)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  writeFileSync(path.join(home, 'connector.json'), JSON.stringify({ port, token, pid: process.pid, version: 'test', startedAt: Date.now() }))
  return {
    stop: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}

const interfaces = () =>
  Object.entries(os.networkInterfaces()).flatMap(([name, all]) =>
    (all ?? []).map((a) => ({ name, address: a.address.split('%')[0], internal: a.internal, link: (a as { scopeid?: number }).scopeid ?? 0 })),
  )

interface Made {
  lab: Lab
  /** Writes the settings as the whole program does, with the name it last heard from Tailscale. */
  settle(config?: ServiceConfig): void
  stop(): Promise<void>
}
async function made(config: ServiceConfig, backend: Backend, say: (line: string) => void, parts: DoorParts): Promise<Made> {
  const home = mkdtempSync(path.join(os.tmpdir(), 'it-door-home-'))
  let settled = config
  let written = ''
  const settle = (config = settled) => {
    settled = config
    const name = config.network ? tailnetName() : undefined
    const text = JSON.stringify({ ...config, ...(name ? { tailnetName: name } : {}) })
    // Written again for each request, the program could find the file half written as it reads it for the one before
    if (text !== written) writeFileSync(path.join(home, 'service.json'), text)
    written = text
  }
  settle()
  if (backend.behind) {
    const { mkdirSync } = await import('node:fs')
    mkdirSync(path.join(home, 'backend'))
    writeFileSync(path.join(home, 'backend', 'data.json'), JSON.stringify({ behind: backend.behind }))
  }
  const away = parts.content && (await standIn(parts.content))
  const channel = parts.push && (await connector(home, parts.push))
  const port = (address: string) => Number(new URL(address).port)
  const settings: Line = {
    api: port(backend.api),
    backend: port(backend.site),
    patience: parts.patience,
    site: parts.site,
    away: away && { port: away.port, key: away.key },
    content: away ? {} : { dir: inHome('content'), data: inHome('content-data') },
  }
  const lab = start(home, settings, { log: say, erased: parts.erased }, parts.env, parts.now)
  return {
    lab,
    settle,
    stop: async () => {
      await lab.tell('close')
      lab.end()
      away?.stop()
      channel?.stop()
    },
  }
}

const HINT = 'It listens on one port and on the one after it. Stop whatever is using this one, or choose another first port by setting IT_PORT.'

/** Opens a door on the ports the settings name, and answers once it is open. */
export async function startDoor(config: ServiceConfig, backend: Backend, say: (line: string) => void, parts: DoorParts = {}) {
  const door = await made(config, backend, say, parts)
  const look = async (changed?: ServiceConfig) => {
    door.settle(changed)
    return (await door.lab.tell('look', { interfaces: interfaces() })).stands as Line
  }
  const stands = await look()
  if (!stands?.open) {
    await door.stop()
    throw new Problem(
      `Port ${stands?.cannot?.port} is already in use on this machine, so It cannot listen on it.`,
      stands?.cannot?.code === 'EADDRINUSE' ? 'port_taken' : 'cannot_listen',
      HINT,
    )
  }
  /** What `it network`, `it https` and the site do: they change the settings, and the door follows. */
  const change = (to: ServiceConfig) => look(to)
  return { stop: door.stop, refresh: async () => void (await look()), change, stands }
}

/** A door that listens nowhere, and is asked as though requests had arrived. */
export function makeDoor(config: ServiceConfig, backend: Backend, say: (line: string) => void, parts: DoorParts = {}) {
  const door = made(config, backend, say, parts)
  door.catch(() => {})
  return {
    async answer(a: Arrival): Promise<Response> {
      const { lab, settle } = await door
      settle()
      await lab.tell('stand', { interfaces: interfaces() })
      return hand(lab, 'door', a)
    },
    /** Has it take the time of the test's own clock while it is still answering: each request that is handed to it brings that with it. */
    time: async () => void (await (await door).lab.tell('stand', { interfaces: interfaces() })),
    /** How many codes of an address are sent on, or still arriving, and not yet answered. */
    codes: async (address: string) => (await (await door).lab.tell('codes', { address })).codes as number,
    close: async () => (await door).stop(),
  }
}
