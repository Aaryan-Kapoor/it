// The one way to ask this machine's connector something: by the add-ons in agent apps, by the
// commands, and by the door (`it serve`), for what only this program can do. Where it is opened and
// how it is asked is written into `connector.json`, which this person alone can read.
//
// On systems that have them it is a socket in It's own folder, which only this user can open: no
// other user of the machine can take its place if this program stops, and knowing the token is
// enough there. Elsewhere it is a port on this machine only, which any program on the machine can
// connect to. The token itself is never sent over that: the question carries a code made from it,
// and so does the answer, so whoever asked can tell that it came from the real connector and not
// from something else that took its port.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, renameSync, rmSync } from 'node:fs'
import http from 'node:http'
import { type ConnectorInfo, infoFile, textOfBytes } from './asking'
import { home, inHome, Problem, readJson, VERSION, why, writePrivate } from './lib'

/** Answers one question: a status, and what is said. `gone` is whether whoever asked has hung up since. */
export type Handle = (req: http.IncomingMessage, body: string, gone: () => boolean) => Promise<[number, unknown]>
export interface Channel {
  /** Where it listens, said by kind: the socket's own address would name the person's home folder. */
  at: string
  /** Asks no more of it. What is still being answered is answered. */
  close(): void
}

/** The code that proves a message came from someone who knows the token, without the token being sent. */
export const mac = (token: string, nonce: string, what: string) => createHmac('sha256', token).update(`${nonce}\n${what}`).digest('hex')
export function macOk(token: string, nonce: string, what: string, given: string): boolean {
  if (!/^[0-9a-f]{16,64}$/.test(nonce) || !/^[0-9a-f]{64}$/.test(given)) return false
  return timingSafeEqual(Buffer.from(mac(token, nonce, what)), Buffer.from(given))
}

/** Everything that is asked over it. */
const ROUTES = ['/health', '/addon', '/session', '/clicks', '/waiting', '/ack', '/runs', '/route', '/heard', '/push', '/erased']
/** What was asked for, as it may be written down: one of the routes, or one fixed word for anything else. */
const routeOf = (asked: string | undefined): string => {
  const route = (asked ?? '').split('?')[0]!
  return ROUTES.includes(route) ? route : 'unknown_route'
}
const socketFile = () => inHome('connector.sock')
/** Where the socket is opened, before it is given the name add-ons ask at. No longer than that name, since a socket's path can only be so long. */
const openingFile = () => inHome('connector.new')

/** Opens the channel. `mine` throws where this program is not the one to be found there, and `seldom` writes a thing down once in a while. */
export async function openChannel(handle: Handle, mine: () => void, seldom: (key: string, line: string) => void): Promise<Channel> {
  const token = randomBytes(24).toString('hex')
  const info: ConnectorInfo = { token, pid: process.pid, version: VERSION, startedAt: Date.now() }
  const known = (req: http.IncomingMessage, body: string) =>
    info.socket
      ? req.headers['x-it-token'] === token
      : macOk(token, String(req.headers['x-it-nonce'] ?? ''), `${req.method}\n${req.url}\n${body}`, String(req.headers['x-it-mac'] ?? ''))
  const answer: Handle = async (req, body, gone) => {
    // Who is asking comes first: nothing about the request is looked at before that
    if (known(req, body)) return handle(req, body, gone)
    // Something on this machine that does not know the token: an add-on from before a
    // restart, for a moment, or something that should not be asking at all
    seldom('stranger', 'a request to the connector without its token was refused')
    return [401, { error: 'not for you' }]
  }
  const server = http.createServer((req, res) => {
    // What is sent is kept as bytes and read as text once it is all here. It arrives in pieces
    // that can end in the middle of a character, and a piece read by itself would turn that
    // character into another: the text would then be neither what was sent nor what was sealed.
    const pieces: Buffer[] = []
    let size = 0
    let tooLarge = false
    // Whoever asked hung up before being answered
    let hungUp = false
    res.on('close', () => {
      if (!res.writableFinished) hungUp = true
    })
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > 65_536) tooLarge = true
      else pieces.push(chunk)
    })
    req.on('end', () => {
      const sent = tooLarge ? null : textOfBytes(Buffer.concat(pieces))
      ;(tooLarge
        ? Promise.resolve<[number, unknown]>([413, { error: 'too large' }])
        : sent === null
          ? Promise.resolve<[number, unknown]>([400, { error: 'send text' }])
          : answer(req, sent, () => hungUp)
      )
        .catch((err): [number, unknown] => {
          // A fault of the connector's own, and the only trace of it: whoever asked is told nothing more than "that did not work".
          // What was asked for is written as one of the connector's own words for it, and never as the caller wrote it
          const asked = `${req.method === 'GET' || req.method === 'POST' ? req.method : 'other'} ${routeOf(req.url)}`
          seldom(`fault:${asked}`, `a request to the connector failed (${asked}: ${why(err)})`)
          return [500, { error: 'that did not work' }]
        })
        .then(([status, body]) => {
          const text = JSON.stringify(body)
          const nonce = String(req.headers['x-it-nonce'] ?? '')
          res.writeHead(status, {
            'content-type': 'application/json',
            ...(status !== 401 && nonce ? { 'x-it-mac': mac(token, nonce, `${status}\n${text}`) } : {}),
          })
          res.end(text)
        })
    })
  })
  server.on('clientError', (_err, socket) => socket.destroy())

  // IT_CONNECTOR_PORT=1 is for testing the port on a system that has sockets
  const useSocket = process.platform !== 'win32' && process.env.IT_CONNECTOR_PORT !== '1'
  // A socket's path can only be so long. Falling back to a port would give up what the socket
  // is for, so a folder too deep for one is refused instead.
  if (useSocket && Buffer.byteLength(socketFile()) > 100)
    throw new Problem(`${home()} is too long a path for the connector's socket.`, 'home_too_long', 'Set IT_HOME to a shorter one.')
  if (useSocket) rmSync(openingFile(), { force: true })
  // Where the socket is, is where add-ons ask: only the one it is for may be found there
  mine()
  // Closing a listener takes away the file it was told to listen at, whoever's that is by
  // then. So it is told another name than the one add-ons ask at: this one may close
  // because another has taken its place, and that one's socket has to stay
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    if (useSocket) server.listen(openingFile(), resolve)
    else server.listen(0, '127.0.0.1', resolve)
  })
  if (useSocket) chmodSync(openingFile(), 0o600)
  else info.port = (server.address() as { port: number }).port
  const close = () => {
    server.close()
    if (useSocket) rmSync(openingFile(), { force: true })
    // Only what is still this program's own: another may have started meanwhile and written its own file and socket in the same places
    if (readJson<ConnectorInfo>(infoFile())?.token !== token) return
    rmSync(infoFile(), { force: true })
    if (info.socket) rmSync(info.socket, { force: true })
  }
  try {
    // The note says to every add-on and command where the folder's connector is. One that has
    // come to be another's meanwhile is not written over: this one closes what it opened and stops
    mine()
    if (useSocket) {
      renameSync(openingFile(), socketFile())
      info.socket = socketFile()
    }
    writePrivate(infoFile(), info)
  } catch (err) {
    // Where the note cannot be written, on a disk that is full say, nothing can find this one. What
    // it opened is closed, so that the next try does not leave one more listener open each time
    close()
    if (info.socket) rmSync(info.socket, { force: true })
    throw err
  }
  return { at: info.socket ? 'its socket' : `127.0.0.1:${info.port}`, close }
}
