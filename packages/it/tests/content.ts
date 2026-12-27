// The native content service as its tests ask it: `lab.ts` says how.
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { hand, type Lab, PROGRAM, pure, start } from './lab'

export interface ContentSettings {
  dir: string
  data: string
  keepFree?: number
  /** The port the site is on, and pages on the one after it. */
  basePort: number
  /** The backend's own address for HTTP: where its public keys are read, and the issuer of everything it signs. */
  backendSite: string
  /** How the backend is asked for its keys, where a test stands in for that. */
  fetch?: (address: string, init: RequestInit) => Promise<Response>
  say: (line: string) => void
  erased?: (person: string) => void | Promise<void>
  /** After how many milliseconds an upload on which nothing arrives is given up on. */
  still?: number
}
/** The port a request came in on, and the address of whoever sent it. */
export interface Asked {
  port: number
  address: string
}
export const pagePolicy = (port: number, host: string | null, secure = false): string => pure('pagePolicy', [port, host, secure])
export const stillPolicy = (port: number, host: string | null, secure = false, nonce?: string | null): string =>
  pure('stillPolicy', [port, host, secure, nonce ?? null])
export const stillDocument = (site: string, nonce: string): string => pure('stillDocument', [site, nonce])
export const apartFromStyles = (html: string): { rest: string; styles: string[] } | null => pure('apartFromStyles', [html])

/** So many in a minute for each key. */
export function limit(most: number) {
  const steps: Record<string, unknown>[] = []
  const step = (what: Record<string, unknown>) => {
    steps.push({ ...what, now: Date.now() })
    return pure('limit', [most, steps])
  }
  return Object.assign((key: string): boolean => step({ key }), { forget: (id: string) => void step({ forget: id }) })
}
export function createLog(say: (line: string) => void) {
  const steps: Record<string, unknown>[] = []
  let heard = 0
  const step = (what: Record<string, unknown>) => {
    steps.push({ ...what, now: Date.now() })
    const said: string[] = pure('log', [steps])
    for (const line of said.slice(heard)) say(line)
    heard = said.length
  }
  const pairs = (fields: Record<string, unknown> = {}) => Object.entries(fields).filter(([, v]) => v !== undefined)
  return {
    log: (event: string, fields?: Record<string, unknown>, level?: string) => step({ do: 'log', event, fields: pairs(fields), level }),
    seldom: (event: string, about: string, fields: Record<string, unknown>, level?: string) =>
      step({ do: 'seldom', event, about, fields: pairs(fields), level: level ?? 'warn' }),
    forget: (id: string) => step({ do: 'forget', id }),
  }
}

let turning: ReturnType<typeof spawn> | undefined
let next = 1
const turned = new Map<number, (is: string) => void>()
/** The page with `tags` put first in it, a piece at a time. */
export function withTags(page: ReadableStream<Uint8Array>, tags: Uint8Array): ReadableStream<Uint8Array> {
  if (!turning) {
    turning = spawn(PROGRAM, ['lab', 'pure'], { stdio: ['pipe', 'pipe', 'inherit'] })
    let rest = ''
    turning.stdout!.setEncoding('utf8').on('data', (piece: string) => {
      rest += piece
      for (let cut = rest.indexOf('\n'); cut >= 0; cut = rest.indexOf('\n')) {
        const line = JSON.parse(rest.slice(0, cut))
        rest = rest.slice(cut + 1)
        turned.get(line.n)!(line.is)
        turned.delete(line.n)
      }
    })
  }
  const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')
  const turn = (args: unknown[]) =>
    new Promise<Uint8Array<ArrayBuffer>>((resolve) => {
      const n = next++
      turned.set(n, (is) => resolve(new Uint8Array(Buffer.from(is, 'base64url'))))
      turning!.stdin!.write(`${JSON.stringify({ n, fn: 'tags', args })}\n`)
    })
  const reader = page.getReader()
  const id = next++
  let began = false
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        const { done, value } = await reader.read()
        const out = await turn([id, began ? null : text(tags), done ? null : text(value)])
        began = true
        if (out.length > 0) controller.enqueue(out)
        if (done) return controller.close()
        if (out.length > 0) return
      }
    },
    cancel: (reason) => reader.cancel(reason),
  })
}

/** The folders for what is arriving that this program's services have open. */
const own = new Set<string>()
/**
 * Ports where the program asks for the backend's keys, each answered as one test has them asked for.
 * They listen before any of them is needed, since a service that a test opens is there at once.
 */
const ports: { port: number; ask: ContentSettings['fetch'] & {}; site: string }[] = []
async function another(): Promise<void> {
  const mine = { port: 0, site: '', ask: (() => Promise.reject(new Error('nobody asks yet'))) as ContentSettings['fetch'] & {} }
  const server = http.createServer((req, res) => {
    mine
      .ask(`${mine.site}${req.url}`, { headers: new Headers({ accept: 'application/json' }), signal: AbortSignal.timeout(5000) })
      .then(async (r) => void res.writeHead(r.status).end(Buffer.from(await r.arrayBuffer())))
      .catch(() => res.destroy())
  })
  server.unref()
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  mine.port = (server.address() as { port: number }).port
  ports.push(mine)
}
await Promise.all(Array.from({ length: 8 }, another))
function keyPort(settings: ContentSettings): number | undefined {
  if (!settings.fetch) return undefined
  const mine = ports.shift()!
  mine.ask = settings.fetch
  mine.site = settings.backendSite.replace(/\/$/, '')
  void another()
  return mine.port
}

export function createContent(settings: ContentSettings) {
  if (!(settings.basePort >= 1)) throw new Error('The content service needs the port the site is on.')
  const home = mkdtempSync(path.join(os.tmpdir(), 'it-lab-home-'))
  writeFileSync(path.join(home, 'service.json'), JSON.stringify({ port: settings.basePort, network: false, sessionSecret: 'x' }))
  const { dir, data, keepFree } = settings
  const issuer = settings.backendSite.replace(/\/$/, '')
  /** Every count and every line remembered, as the program last said, in maps: what a test looks for in memory is found here. */
  const kept = Array.from({ length: 6 }, () => new Map<string, unknown>())
  const lab: Lab = start(
    home,
    {
      still: settings.still,
      backend: Number(new URL(issuer).port),
      content: { dir, data, keepFree, issuer, pid: process.pid, here: [...own], keys: keyPort(settings) },
    },
    { log: settings.say, erased: settings.erased },
  )
  own.add(lab.own)
  const over =
    (part: string) =>
    async (request: Request, asked: Asked): Promise<Response> => {
      const url = new URL(request.url)
      const headers = new Headers(request.headers)
      if (!headers.has('host')) headers.set('host', url.host)
      const response = await hand(lab, part, {
        method: request.method,
        target: url.pathname + url.search,
        headers,
        body: request.body,
        port: asked.port,
        address: asked.address,
        scheme: url.protocol.replace(':', ''),
      })
      const { remembers = [] } = await lab.tell('sync')
      remembers.forEach((names: string[], i: number) => {
        for (const name of [...kept[i]!.keys()]) if (!names.includes(name)) kept[i]!.delete(name)
        for (const name of names) kept[i]!.set(name, i < 5 ? { count: 1 } : { held: 0 })
      })
      return response
    }
  return {
    showing: over('showing'),
    upload: (request: Request, asked?: Asked) => over('upload')(request, asked ?? { port: settings.basePort, address: '127.0.0.1' }),
    download: (request: Request, asked?: Asked) => over('download')(request, asked ?? { port: settings.basePort, address: '127.0.0.1' }),
    control: over('control'),
    /** The same service asked through the door before it. */
    door: over('door'),
    /** How much of each kind is remembered now. */
    noted: async (): Promise<Record<'signed_out' | 'spent' | 'deleted', number>> => (await lab.tell('sync')).records,
    async close(): Promise<void> {
      // The program goes on, and says of whatever it is still asked that it cannot
      await lab.tell('close')
      own.delete(lab.own)
    },
  }
}
