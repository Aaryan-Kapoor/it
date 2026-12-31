// How a command or a hook on this machine asks the connector something, whatever it is sent
// with: `connector.ts` sends it as the rest of the program sends what it asks, and
// `hook-quick.ts` with Bun's own `fetch`.
import { readFileSync } from 'node:fs'
import { inHome } from './home'

export interface ConnectorInfo {
  /** A socket only this user can open, where the system has them. */
  socket?: string
  port?: number
  token: string
  pid: number
  version: string
  startedAt: number
}

export const infoFile = () => inHome('connector.json')

/**
 * Bytes as the text they are, or null when they are not UTF-8. Read loosely, a byte that is no
 * character becomes a mark that stands for any such byte: the text would then not be what was
 * sent, and a seal made over the text would hold for bytes it was never made over.
 */
export function textOfBytes(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return null
  }
}

/** What asking takes of the runtime: a seal, whether a seal is the one it should be, and one request on a connection of its own. */
export interface Means {
  mac: (token: string, nonce: string, what: string) => string
  macOk: (token: string, nonce: string, what: string, given: string) => boolean
  send: (
    where: { host: string; port: number } | { path: string },
    sent: { method: string; path: string; headers: Record<string, string>; body?: string; signal: AbortSignal; most: number },
  ) => Promise<{ status: number; headers: { get: (name: string) => string | null }; body: Uint8Array }>
}

/**
 * How `it hook` and `it wait` reach the connector on this machine. Null when it is not running.
 * The request is sent to the connector itself, on a connection of this program's own: over a
 * port, a runtime's own way of asking could be sent through a proxy named in the environment,
 * and what is asked and answered here is a person's clicks.
 */
export const asking =
  ({ mac, macOk, send }: Means) =>
  async <T>(path: string, init: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<T | null> => {
    try {
      const info: ConnectorInfo | null = JSON.parse(readFileSync(infoFile(), 'utf8'))
      if (!info || typeof info.token !== 'string') return null
      const where =
        typeof info.socket === 'string'
          ? { path: info.socket }
          : Number.isInteger(info.port) && info.port! > 0 && info.port! < 65536
            ? { host: '127.0.0.1', port: info.port! }
            : null
      if (!where) return null
      const body = init.body === undefined ? undefined : JSON.stringify(init.body)
      const method = init.method ?? 'GET'
      // Over the socket the token is shown. Over a port it never is: the request and the answer
      // are each sealed with it instead, so a program that took the port learns nothing and can
      // answer nothing that will be believed.
      const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex')
      const proof: Record<string, string> =
        'path' in where ? { 'x-it-token': info.token } : { 'x-it-nonce': nonce, 'x-it-mac': mac(info.token, nonce, `${method}\n${path}\n${body ?? ''}`) }
      const answered = await send(where, {
        method,
        path,
        // With when it was asked, since a connector that is busy hears it late (`/route`)
        headers: { ...proof, 'content-type': 'application/json', 'x-it-at': String(Date.now()) },
        body,
        // The whole exchange has this long, however slowly an answer trickles in, and an answer may
        // be only so large: over a port, whatever is answering may not be the connector at all
        signal: AbortSignal.timeout(init.timeoutMs ?? 1500),
        most: 1_000_000,
      })
      // Read as text once it is all there: its seal is over the text as it was sent
      const text = textOfBytes(answered.body)
      const genuine = text !== null && ('path' in where || macOk(info.token, nonce, `${answered.status}\n${text}`, answered.headers.get('x-it-mac') ?? ''))
      return answered.status === 200 && genuine ? (JSON.parse(text) as T | null) : null
    } catch {
      // It is not running, it was not reached, or what answered is not JSON
      return null
    }
  }
