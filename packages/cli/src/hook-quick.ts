// How a hook hears and asks in the standalone program: with what Bun has built in, since what
// has to be loaded for Node's streams and connections takes longer than all a hook does, and
// nearly every hook has nothing to say.
import { existsSync, fstatSync } from 'node:fs'
import { asking } from './asking'
import { inHome } from './home'
import type { Way } from './hooks'

declare const Bun: {
  stdin: { arrayBuffer: () => Promise<ArrayBuffer> }
  CryptoHasher: new (algorithm: 'sha256', key: string) => { update: (text: string) => { digest: (as: 'hex') => string } }
}
const mac = (token: string, nonce: string, what: string) => new Bun.CryptoHasher('sha256', token).update(`${nonce}\n${what}`).digest('hex')

const local = asking({
  mac,
  // Which characters of a seal are wrong says nothing here: each is asked for once, for a nonce of its own
  macOk: (token, nonce, what, given) => given === mac(token, nonce, what),
  send: async (where, sent) => {
    const url = new URL(`http://${'path' in where ? 'localhost' : `${where.host}:${where.port}`}${sent.path}`)
    // The path is sealed as it was written, so one that an address would write otherwise goes the ordinary way
    if (url.pathname + url.search !== sent.path) return (await import('./lib')).ask(where, sent)
    const answer = await fetch(url, {
      method: sent.method,
      headers: sent.headers,
      body: sent.body,
      signal: sent.signal,
      redirect: 'manual',
      keepalive: false,
      decompress: false,
      // Whatever BUN_CONFIG_VERBOSE_FETCH says: over the socket the token is in the headers it would print
      verbose: false,
      ...('path' in where ? { unix: where.path } : {}),
    } as RequestInit)
    const pieces: Uint8Array[] = []
    let size = 0
    for await (const piece of (answer.body as unknown as AsyncIterable<Uint8Array> | null) ?? []) {
      size += piece.length
      if (size > sent.most) throw new Error('That is more than an answer of the connector is.')
      pieces.push(piece)
    }
    return { status: answer.status, headers: answer.headers, body: Buffer.concat(pieces) }
  },
})

/**
 * Whether this hook has to go the ordinary way. It does where a proxy is named, which `fetch`
 * would ask through, and where a variable turns usage reporting off and the file that says so
 * for the background service is not there yet (`heed` in `usage.ts`), so that only the first does.
 */
function unusual(): boolean {
  const { IT_TELEMETRY_ENABLED, DO_NOT_TRACK, CI } = process.env
  if (['http_proxy', 'https_proxy', 'all_proxy'].some((name) => process.env[name] || process.env[name.toUpperCase()])) return true
  return Boolean(IT_TELEMETRY_ENABLED || DO_NOT_TRACK || CI) && !existsSync(inHome('telemetry-off'))
}

/** A hook's own way, or nothing where it is to go the ordinary one, which is settled before anything is heard or asked. */
export const quick: Way | undefined =
  'Bun' in globalThis && !unusual()
    ? {
        // A terminal says nothing, and neither does the system's own nothing: both are devices, and an agent app gives a pipe
        told: async () => (fstatSync(0).isCharacterDevice() ? '' : Buffer.from(await Bun.stdin.arrayBuffer()).toString('utf8')),
        local,
        // Something to print is printed as the rest of the program prints, which is loaded only then
        handed: async (text) => (await import('./lib')).handed(process.stdout, text),
      }
    : undefined
