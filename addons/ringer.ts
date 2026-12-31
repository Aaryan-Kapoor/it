// A stand-in for a connector that holds an add-on's request open until it has something for one
// of its conversations (`/ring`), for the tests of each add-on that asks it to. It listens on a
// port of this machine, as the connector does on Windows, so these tests run on every system:
// the token is never sent, and each request and each answer carries a code made from it.
import { createHmac } from 'node:crypto'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'

export const TOKEN = 'ab'.repeat(24)
export interface Click {
  id: string
  text: string
  receipt?: string
}
interface Held {
  body: any
  answer: (rang: string[] | null) => void
}

/** Given another's folder, and a word of its own, it takes that one's place there, which goes on as it was and is not told. */
export async function ringer(home = mkdtempSync(path.join(os.tmpdir(), 'it-ring-')), token = TOKEN) {
  const state = {
    /** False stands for a connector from before it could hold a request open, which knows nothing of `/ring`. */
    rings: true,
    /** True stands for one that says it can and then will not. */
    full: false,
    /** True has it name every conversation it is asked to hold a request open for, though it has nothing for any. */
    restless: false,
    /** What it has for each conversation, by its id. */
    offered: {} as Record<string, Click[]>,
    asked: [] as { path: string; session: string | null; body: any }[],
    held: new Set<Held>(),
    /** How many of the requests it held were hung up on. */
    left: 0,
    /** How many connections to it are open, those of the requests it holds among them. */
    open: 0,
    /** How many connections were begun in this process and have not reached it yet. */
    coming: 0,
  }
  // An add-on that has begun one is busy, though nothing of it is seen at the other end yet
  const begun = (message: unknown) => {
    state.coming++
    // One that was refused never comes
    let came = false
    const { socket } = message as { socket: Socket }
    socket.once('connect', () => (came = true)).once('close', () => came || state.coming--)
  }
  subscribe('net.client.socket', begun)
  const make = () =>
    http.createServer((req, res) => {
      let text = ''
      req
        .on('data', (piece) => (text += piece))
        .on('end', () => {
          const nonce = String(req.headers['x-it-nonce'])
          const sealed = (what: string) => createHmac('sha256', token).update(`${nonce}\n${what}`).digest('hex')
          const answer = (value: unknown, status = 200) => {
            const said = JSON.stringify(value)
            res.writeHead(status, { 'content-type': 'application/json', 'x-it-mac': sealed(`${status}\n${said}`) }).end(said)
          }
          if (req.headers['x-it-mac'] !== sealed(`${req.method}\n${req.url}\n${text}`)) return void answer({}, 401)
          const url = new URL(req.url ?? '/', 'http://it')
          const body = text ? JSON.parse(text) : undefined
          const session = url.searchParams.get('session')
          state.asked.push({ path: url.pathname, session, body })
          const may = state.rings ? { ring: true, turns: true } : {}
          if (url.pathname === '/clicks') return void answer({ clicks: state.offered[session ?? ''] ?? [], ...may })
          if (url.pathname === '/ack') {
            for (const id of Object.keys(state.offered)) state.offered[id] = state.offered[id]!.filter((c) => !body.ids.includes(c.id))
            return void answer({ ok: true })
          }
          if (url.pathname !== '/ring') return void answer({ ok: true, ...may })
          if (!state.rings) return void answer({ error: 'no such thing' }, 404)
          if (state.full) return void answer({ ok: false })
          // One that waits for nothing ends the one before
          if (!body.wait) for (const before of [...state.held]) if (before.body.instance === body.instance) before.answer([])
          const ids: string[] = body.talks.map((t: { session: string }) => t.session)
          const there = ids.filter((id) => state.restless || state.offered[id]?.length)
          if (there.length || !body.wait) return void answer({ ok: true, rang: there })
          const held: Held = {
            body,
            answer: (rang) => {
              if (state.held.delete(held)) answer(rang === null ? { ok: false } : { ok: true, rang })
            },
          }
          state.held.add(held)
          res.on('close', () => {
            if (state.held.delete(held)) state.left++
          })
        })
    })
  let server: http.Server
  const listen = async () => {
    server = make().on('connection', (socket) => {
      state.open++
      state.coming = Math.max(0, state.coming - 1)
      socket.on('close', () => state.open--)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    writeFileSync(path.join(home, 'connector.json'), JSON.stringify({ port: (server.address() as { port: number }).port, token }))
  }
  const gone = () => {
    server.closeAllConnections()
    return new Promise((resolve) => server.close(resolve))
  }
  await listen()
  return {
    home,
    state,
    asked: (what: string) => state.asked.filter((a) => a.path === what),
    /** The conversations of each request that is held open now. */
    holding: () => [...state.held].map((h) => h.body.talks.map((t: { session: string }) => t.session) as string[]),
    /** Everything that was asked of it has been answered, but for what it holds, and nothing more is asked for it. */
    settled: async () => {
      const end = performance.now() + 8000
      // Looked at a few times over: what an answer sets off may be another question
      for (let calm = 0; calm < 4 && performance.now() < end; ) {
        await pause(4)
        calm = state.coming > 0 || state.open > state.held.size ? 0 : calm + 1
      }
    },
    /** Has something for a conversation from now on, and says so to whoever holds a request open for it. */
    offer: (session: string, ...clicks: Click[]) => {
      state.offered[session] = [...(state.offered[session] ?? []), ...clicks]
      for (const h of [...state.held]) if (h.body.talks.some((t: { session: string }) => t.session === session)) h.answer([session])
    },
    /** The connector stops where it stands, and one starts again in its place, which has nothing yet and is told of nothing. */
    gone,
    again: listen,
    close: async () => {
      unsubscribe('net.client.socket', begun)
      await gone()
      rmSync(home, { recursive: true, force: true })
    },
  }
}
export type Ringer = Awaited<ReturnType<typeof ringer>>

// The real clock, kept from before any test puts a stand-in in its place
const really = setTimeout
export const pause = (ms: number) => new Promise((r) => really(r, ms))
/**
 * Waits on the real clock for something to have come about, and says what was waited for when it
 * has not. Given `seconds`, seconds pass on the add-on's own clock meanwhile, as they do in
 * life: an add-on that is still busy with what one second set off lets the next one go by.
 */
export async function until(what: () => boolean, name: string, seconds?: (n: number) => Promise<void>) {
  const end = performance.now() + 8000
  while (!what()) {
    if (performance.now() > end) throw new Error(`Eight seconds went by, and this had not come about: ${name}`)
    await (seconds ? seconds(1) : pause(5))
  }
}
