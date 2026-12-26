// The content service: private viewing, uploads, and the few things the backend asks of it.
//
// Every page is shown from one port, the one after the site's, and nothing that port sends is
// given an origin in a browser. Every answer from it, of every kind, tells the browser to treat
// what it carries as a sandboxed document: one whose origin is its own and is shared with
// nothing. So a page has no cookies and none of the browser's storage, and cannot read the
// site, another page, or an earlier document of itself, however long that document stays open.
//
// With no origin to tell showings apart by, each showing's files are served under a path that
// holds a token nobody can guess. The site frames `/open/<ticket>`, where the ticket is signed
// by the backend and works once. The service checks it, makes the token, remembers what it is
// for, and sends the frame on to the page under `/s/<token>/`. From there the token in the
// path is all that is asked of a request: no cookie is ever set or read, and nothing a request
// says of where it came from is believed or needed.
//
// A token is remembered in memory and nowhere else, so a showing ends when the service stops.
// It also ends when nothing has asked under it for ten minutes, when it is a day old, when its
// display is signed out, and when what it shows is deleted. The script It puts in a page asks
// every few minutes, which keeps the showing of a page that sits still, and tells the site
// when it is over.
//
// The backend and this service share no secret. Everything the backend sends (tickets, upload
// grants, control messages) is signed, and checked here against the backend's public keys.
import { createHash, randomBytes } from 'node:crypto'
import { statfs } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import {
  ATTENTION,
  AUDIENCE,
  contentPort,
  contentType,
  httpsPort,
  isSafePath,
  LIMITS,
  onThisMachine,
  PICTURE,
  policyHost,
  SANDBOX,
  STILL_POLICY,
  STILL_SANDBOX,
  STORAGE,
  UPLOAD,
} from '@it/protocol'
import { createRemoteJWKSet, customFetch, errors, jwtVerify } from 'jose'
import { createFiles, type Declared, type Files, nameOf } from './files'
import { createLimits, type Limits } from './limits'
import { createLog, kind, type Log } from './log'
import { withTags } from './page'
import { createRecords, type Records } from './records'
import { RUNTIME, RUNTIME_VERSION, STILL, STILL_VERSION } from './runtime.generated'
import { type Prepared, prepareStill, STILL_MOST } from './still'

export { removeAbandonedUploads } from './files'
// What the service draws pictures of pages with, on the machine It runs on: It's script, as it is put in a page
export { withTags } from './page'
export { RUNTIME } from './runtime.generated'

export interface ContentSettings {
  /** Where page files are kept. */
  dir: string
  /** A folder for the service's own small database. */
  data: string
  /**
   * How much of the disk the files are kept on is left free whatever else is asked, in bytes, so
   * that what else It writes there always has room. Without it, what It leaves free by itself.
   */
  keepFree?: number
  /** The port the site is on. Pages are shown from the one after it. */
  basePort: number
  /** The backend's own address for HTTP: where its public keys are read, and the issuer of everything it signs. */
  backendSite: string
  /**
   * How the backend is asked for its public keys, taken and answered as `fetch` is. The backend
   * is on this machine, so whoever runs the service gives a way that no proxy named in the
   * environment is ever part of.
   */
  fetch: (address: string, init: { headers: Headers; signal: AbortSignal }) => Promise<Response>
  /** Takes each line the service writes down, to put it where a person can read it. */
  say: (line: string) => void
  /**
   * Told when everything of one person's has been deleted here, with that person's id, so that
   * whoever runs the service can remove what else it keeps of theirs. It is waited for, and
   * the backend is answered that the deletion is done only once it has ended well: a deletion
   * is asked for again until it is, so this may be told of the same person more than once.
   */
  erased?: (person: string) => void | Promise<void>
}
/** The port a request came in on, and the address of whoever sent it. */
export interface Asked {
  port: number
  address: string
}

/** One showing of a page, or of the small page of a call for one: what its ticket said, and when it was opened and last asked under. */
interface Showing {
  mount: string
  person: string
  display: string
  /** The display's sign-out number when the ticket was made. */
  epoch: number
  /** The page's id, for the page's own use. */
  page: string
  /** Where this version's bytes are kept, or those of the call's small page. */
  prefix: string
  version: string
  /**
   * The versions this showing was of before it was moved on (`advance`). The document it was
   * opened with is still the one in the frame, and names its files under the version it was
   * loaded as: each of those addresses gives the file of that path in the version it is of now.
   */
  was?: Set<string>
  /**
   * A still copy of the page, made only to draw its card's picture: its first document is It's
   * own (`stillDocument`) and not the page, everything of it is served under `stillPolicy`,
   * which keeps every request it makes on this service, and it lasts `STILL_S`.
   */
  still?: true
  made: number
  used: number
}

interface Service {
  settings: ContentSettings
  /** How much of the disk is left free, in bytes. */
  keepFree: number
  files: Files
  records: Records
  limits: Limits
  log: Log
  keys: ReturnType<typeof createRemoteJWKSet>
  /** Every live showing, by the SHA-256 of its token: the tokens themselves are kept nowhere. */
  showings: Map<string, Showing>
  /** When the showings that have ended were last cleared away. */
  swept: number
}

// Where bytes are kept: u/<person>/<page>/<version>/ for a version of a page, and beside the
// versions u/<person>/<page>/f<id>/ for the files that were sent with one action on the page and
// u/<person>/<page>/c<id>/ for the small page of one call for the page (`it attention`), which
// are declared, uploaded, checked and deleted as a version's are. Each part is a plain id, so a
// prefix can never mean more than it says, and deleting a page or everything of a person's takes
// every kind with it.
const VERSION_PREFIX = /^u\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/[0-9]+\/$/
const FILE_PREFIX = /^u\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/f[A-Za-z0-9_-]+\/$/
/** The small page of a call: one file, `ATTENTION.file`, which is shown as a page is and from nowhere else. */
const CALL_PREFIX = /^u\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/c[A-Za-z0-9_-]+\/$/
/** What may be declared and uploaded: a version, a file sent with an action, or the small page of a call. */
const UPLOADED_PREFIX = (prefix: string) => VERSION_PREFIX.test(prefix) || FILE_PREFIX.test(prefix) || CALL_PREFIX.test(prefix)
/** What a showing may be of: a version of a page, or the small page of a call for one. */
const SHOWN_PREFIX = (prefix: string) => VERSION_PREFIX.test(prefix) || CALL_PREFIX.test(prefix)
const ANY_PREFIX = /^u\/[A-Za-z0-9_-]+\/([A-Za-z0-9_-]+\/([0-9]+\/|[fc][A-Za-z0-9_-]+\/)?)?$/
/** The names the files sent with one action are declared under, in their order: 1, 2 and so on. */
const ATTACHED = /^[1-9][0-9]?$/
/** Everything of one person's. */
const PERSON_PREFIX = /^u\/([A-Za-z0-9_-]+)\/$/
const MOUNT = /^[0-9a-f]{32}$/
/** A token as it is written in a path: 32 random bytes. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/
/** How long a showing lasts, however often it is asked under. */
const LIFE_S = 24 * 3600
/** How long a still copy's showing lasts: long enough to load and draw itself, and no longer. */
const STILL_S = 120
/** The longest a ticket may say it is good for, with the few seconds two clocks may differ by. */
const TICKET_S = 65
/**
 * How long a showing lasts with nothing asked under it. Never less than ten minutes: the script
 * in a page asks every three, and a tab in the background may ask a minute late. A shorter time
 * would run out under a page that is doing everything right, and what was typed into it would
 * be lost.
 */
const IDLE_S = 600
/** How often the showings that have ended are cleared out of memory. */
const SWEEP_S = 60
/** How many files one request to delete removes at most. The backend asks again while there are more. */
const REMOVED_AT_ONCE = 10_000
const now = () => Math.floor(Date.now() / 1000)
const enc = new TextEncoder()

// ---------- replies ----------

/** Headers for every reply on the site's port: nothing to cache, sniff, embed or frame. */
const PLAIN: Record<string, string> = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...PLAIN, 'content-type': 'application/json', ...headers } })
/** A refusal never carries bytes, and never says why in a way that helps a guesser. */
const deny = (status = 401, headers: Record<string, string> = {}) => new Response(null, { status, headers: { ...PLAIN, 'content-length': '0', ...headers } })

// ---------- what the pages' port tells a browser ----------
//
// The sandbox is the whole of what keeps one page from another, so it is said on every answer
// the pages' port gives: a file, a refusal, a redirect, a fault. A document that arrives with it
// has an origin of its own, in the site's frame or in a tab by itself, and so does every
// document it loads. A window it opens leaves the sandbox as an ordinary tab, so a window of
// another site is that site's own, and one of the pages' files is sandboxed by this all the same.
//
// A sandboxed document is another origin even to its own files. A page's module scripts, its
// fonts and what it fetches are only given to it if the answer says any origin may read them,
// and its plain scripts, styles and pictures only if the answer says another origin may embed
// them. Both are said on every answer. Neither gives anything away: there is no cookie for a
// browser to send along, and whoever asks under a token already holds everything the token is
// good for.

/** A host as a `Host` header names it, without its port: a name, an address, or an address in brackets. */
const HOST = /^(\[[0-9a-f:.]+\]|[a-z0-9_](?:[a-z0-9._-]*[a-z0-9_])?)(?::[0-9]{1,5})?$/i
/**
 * The site's own address as the browser that sent a request knows it: the host name the request
 * was sent to, on the site's port. Null when what was sent is no host name, since it is about
 * to be written into a header and into a page.
 *
 * `inPolicy` asks for the address as a policy can name it. A policy can name a host only in
 * letters, digits, dots and hyphens. An IPv6 address is none of those, and neither is a
 * machine's name with an underscore in it: no browser takes either as a source, and with one
 * written there nothing may frame the answer, the site included. Where the site was reached by
 * such a name, the site's port is named on every host under the longest ending of the name
 * that a policy can say, or on any host where it can say none of it, which is as near as a
 * policy comes to it.
 */
function siteAt(basePort: number, named: string | null, secure: boolean, inPolicy = false): string | null {
  const host = named !== null && named.length <= 260 ? HOST.exec(named)?.[1]?.toLowerCase() : undefined
  if (!host) return null
  try {
    // Over https the site is at the port Tailscale takes https at for the door's, and not at the door's own
    const site = new URL(`${secure ? 'https' : 'http'}://${host}:${secure ? httpsPort(basePort) : basePort}`)
    const said = policyHost(site.hostname)
    return inPolicy && said !== site.hostname ? `${site.protocol}//${said}${site.port ? `:${site.port}` : ''}` : site.origin
  } catch {
    return null
  }
}
/**
 * The policy every answer from the pages' port carries: the sandbox, and that only the site may
 * frame it. The site's address is worked out from the `Host` header of the request being
 * answered, and with none that can be read nothing may frame the answer at all.
 */
export function pagePolicy(basePort: number, host: string | null, secure = false): string {
  return `sandbox ${SANDBOX}; frame-ancestors ${siteAt(basePort, host, secure, true) ?? "'none'"}`
}
/** A value an answer names It's own script by, made afresh for each still copy's document. */
const NONCE = /^[A-Za-z0-9_-]{22,64}$/
/**
 * The policy a still copy is served under: a sandbox that lets a script run and no more, the one
 * script It's own document names with `nonce` and no other, and every request it can make kept on
 * this service, as `STILL_POLICY` says. Without a nonce, as for any of its files but its first
 * document, or with one that is not one, no script at all. This service is named by its own address
 * beside `'self'`: a sandboxed document is of no origin, and Safari takes `'self'` for nothing there.
 */
export function stillPolicy(basePort: number, host: string | null, secure = false, nonce?: string | null): string {
  const script = nonce && NONCE.test(nonce) ? `'nonce-${nonce}'` : "'none'"
  const name = host !== null && host.length <= 260 ? HOST.exec(host)?.[1]?.toLowerCase() : undefined
  const policy = name && policyHost(name) === name ? STILL_POLICY.replaceAll("'self'", `'self' ${secure ? 'https' : 'http'}://${host}`) : STILL_POLICY
  return `sandbox ${STILL_SANDBOX}; script-src ${script}; ${policy}; frame-ancestors ${siteAt(basePort, host, secure, true) ?? "'none'"}`
}
/**
 * The header that marks an answer as a still copy's, for whoever passes the content service's
 * answers on and says their policy itself: it is to say `stillPolicy` there, with the nonce the
 * mark holds where it holds one, and send the mark no further.
 */
export const STILL_MARK = 'x-it-still'
/**
 * It's own document for a still copy, in the place of the page's first one: the one script that
 * draws the page's picture (still.ts), named with the answer's nonce, and what it is told of
 * where the site is and the picture's size. Nothing of the page is in it.
 */
export function stillDocument(site: string, nonce: string): string {
  const said = JSON.stringify({ app: site, width: PICTURE.width, height: PICTURE.height, across: PICTURE.across })
    .replace(/&/g, '&amp;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
  return `<!doctype html><html data-it='${said}'><head><meta charset="utf-8"><script nonce="${nonce}" src="/__it/still.${STILL_VERSION}.js"></script></head><body></body></html>`
}
/** Headers for every answer on the pages' port. */
const paged = (policy: string): Record<string, string> => ({
  'content-security-policy': policy,
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'cross-origin',
  'access-control-allow-origin': '*',
})

// ---------- signatures ----------

/** Something this service depends on did not answer. The caller is told to try again, and it is logged by its reason. */
class Unavailable extends Error {
  constructor(
    readonly reason: 'backend_keys' | 'storage',
    /** What kind of trouble it was, when the system gave it a code. */
    readonly kind?: string,
  ) {
    super(reason)
  }
}
/** What the checker says of a token when the trouble is fetching the backend's keys, and not the token. */
const KEYS_TROUBLE = new Set(['ERR_JWKS_TIMEOUT', 'ERR_JWKS_INVALID', 'ERR_JOSE_GENERIC'])
/** Checks something the backend signed: its signature, who signed it, who it is for, and that it is unexpired. */
async function fromBackend(
  it: Service,
  token: string | null | undefined,
  audience: string,
  /** Told why a token was refused, for the log: the checker's own code for it, never the token. */
  why: (reason: string) => void = () => {},
): Promise<Record<string, unknown> | null> {
  if (!token) {
    why('none_sent')
    return null
  }
  try {
    const { payload } = await jwtVerify(token, it.keys, {
      issuer: it.settings.backendSite,
      audience,
      algorithms: ['ES256'],
      requiredClaims: ['exp', 'iat', 'jti', 'sub'],
      clockTolerance: 5,
    })
    return payload
  } catch (err) {
    // A token that is not good is refused. Not being able to fetch the backend's keys is this
    // side's trouble, not the caller's, and is answered as such, so that the caller tries again.
    if (!(err instanceof errors.JOSEError) || KEYS_TROUBLE.has(err.code)) throw new Unavailable('backend_keys', kind(err))
    why(err.code)
    return null
  }
}
const bearer = (request: Request) => (request.headers.get('authorization') ?? '').match(/^Bearer (\S+)$/)?.[1] ?? null

// ---------- showings ----------

/** What a token is remembered under. */
const under = (token: string) => createHash('sha256').update(token).digest('base64url')
const ended = (s: Showing, at: number) => at - s.used >= IDLE_S || at - s.made >= (s.still ? STILL_S : LIFE_S)

/**
 * Counts one request against a limit. The key is written down beside the limit's name, and is
 * always something this service or the backend signed, never anything a caller chose.
 */
function limited(it: Service, name: keyof Limits, key: string): boolean {
  if (!it.limits[name](key)) return false
  it.log.seldom('rate_limited', `${name}:${key}`, { limiter: name, key })
  return true
}

/**
 * Whether everything of a person's was deleted, which the records say for as long as anything
 * signed for them before that could still be good. From then on nothing is counted under
 * their id and nothing is remembered of having been said about them: what is refused for it
 * is said under one name for all such refusals, with no id in it.
 */
const erased = (it: Service, person: string): boolean => it.records.wasDeleted(`u/${person}/`)
/** Lets go of what this service counted under a person's id, and of what it remembers having said about them. */
function forgetPerson(it: Service, person: string): void {
  for (const limit of Object.values(it.limits)) limit.forget(person)
  it.log.forget(person)
}

/** The showing a token is for, if it is still going: checked against the clock, against sign-outs, and against what was deleted. */
function showingOf(it: Service, token: string): Showing | 'slow down' | null {
  if (!TOKEN.test(token)) return null
  const key = under(token)
  const s = it.showings.get(key)
  if (!s) return null
  const at = now()
  if (ended(s, at)) {
    it.showings.delete(key)
    return null
  }
  // Counted before anything is looked up: a page that asks without end is slowed down, for that
  // showing only, and costs the records nothing
  if (limited(it, 'READS', `${s.person}:${s.display}:${s.mount}`)) return 'slow down'
  // And by person: any number of showings together may ask only so much
  if (limited(it, 'READS_PERSON', s.person)) return 'slow down'
  // Signed out since it was opened
  if (s.epoch < it.records.signedOut(s.person, s.display)) {
    it.showings.delete(key)
    it.log.seldom('showing.refused', `${s.person}:${s.display}`, { reason: 'signed_out', u: s.person, d: s.display }, 'info')
    return null
  }
  // What it shows was deleted since. The service that was told so ended its own showings then;
  // this is how one that was not told, with the same folder open, learns of it
  if (it.records.wasDeleted(s.prefix)) {
    it.showings.delete(key)
    // Where it was everything of the person's, this is how this service hears of it, and it lets go of what it held under their id as the one that was told did
    if (erased(it, s.person)) {
      forgetPerson(it, s.person)
      it.log.seldom('showing.refused', 'deleted', { reason: 'deleted' }, 'info')
    } else it.log.seldom('showing.refused', `${s.person}:${s.display}`, { reason: 'deleted', u: s.person, d: s.display }, 'info')
    return null
  }
  s.used = at
  return s
}

/** Reads a small body as text, refusing one that is larger than it has any reason to be. */
async function smallBody(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (!Number.isFinite(declared) || declared > max || !request.body) return null
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const all = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    all.set(c, at)
    at += c.byteLength
  }
  return new TextDecoder().decode(all)
}

// ---------- bytes ----------

/** One range: "bytes=a-b", "bytes=a-" or "bytes=-n". Anything else is ignored, which the standard allows. */
function parseRange(header: string | null, size: number): { offset: number; length: number } | 'unsatisfiable' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '')
  if (!m || (m[1] === '' && m[2] === '')) return null
  let start: number
  let end: number
  if (m[1] === '') {
    const n = Number(m[2])
    if (n === 0) return 'unsatisfiable'
    start = Math.max(size - n, 0)
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  }
  if (start >= size || start > end) return 'unsatisfiable'
  return { offset: start, length: end - start + 1 }
}

/** An answer on the pages' port that carries no bytes. */
type Bare = (status: number, headers?: Record<string, string>) => Response

/** The two tags that put `It` in a page: what the page is, and the script itself. */
function itTags(site: string, token: string, s: Showing): Uint8Array {
  const config = JSON.stringify({ app: site, id: s.page, version: Number(s.version), keep: `/s/${token}/__it/keep` }).replace(/</g, '\\u003c')
  return enc.encode(`<script>window.__IT__=${config}</script><script src="/__it/runtime.${RUNTIME_VERSION}.js"></script>`)
}

/** Whether a request is of a browser that opens what it asks for as a document, as it says by taking HTML. */
const opensDocument = (request: Request): boolean => (request.headers.get('accept') ?? '').includes('text/html')
/** What stands in a page's frame where the page led to a file it has not got, with the way back to its first document. Nothing of the address asked for is in it. */
const noSuchFile = (
  back: string,
): string => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>No such file</title>
<style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-content:center;justify-items:center;gap:12px;padding:16px;box-sizing:border-box;font:15px/1.5 system-ui,sans-serif;text-align:center}p{margin:0}</style></head>
<body><p>This page has no such file.</p><a href="${back}">Back to the page</a></body></html>`

/** One of a showing's files, or as much of it as was asked for. */
async function serveBytes(
  it: Service,
  request: Request,
  at: { site: string; token: string; showing: Showing; says: Record<string, string>; bare: Bare },
  version: string,
  rawPath: string,
): Promise<Response> {
  const s = at.showing
  // A showing is of one version at a time: the one its ticket named, or the one it was moved on
  // to since. An address under a version it was of before gives what that path holds now
  if (version !== s.version && !s.was?.has(version)) return at.bare(404)
  let file: string
  try {
    file = decodeURIComponent(rawPath)
  } catch {
    return at.bare(404)
  }
  if (!isSafePath(file)) return at.bare(404)
  const stored = await it.files.open(s.prefix, file)
  // A link in the page to a file it has not got leaves the page's frame with nothing in it, so what a browser opens there says so
  if (!stored)
    return !s.still && opensDocument(request)
      ? new Response(request.method === 'HEAD' ? null : noSuchFile(`/s/${at.token}/v/${version}/index.html`), {
          status: 404,
          headers: { ...at.says, 'content-type': 'text/html; charset=utf-8' },
        })
      : at.bare(404)
  const type = contentType(file)
  const html = type.startsWith('text/html')
  const headers: Record<string, string> = { ...at.says, 'content-type': type, 'accept-ranges': html ? 'none' : 'bytes', etag: stored.etag }
  /** The answer itself, or for a request that asks only what the answer would be, its headers and no bytes. */
  const give = async (status: number, bytes: () => ReadableStream<Uint8Array>) => {
    if (request.method !== 'HEAD') return new Response(bytes(), { status, headers })
    await stored.close()
    return new Response(null, { status, headers })
  }
  // A page's HTML is given whole or not at all. What a browser opens as a document is not the
  // file as it is stored, since It is put into it, and a part of the one is no part of the other.
  // A part of any other file is given only of the file as it is: a request that says which
  // file it has the rest of, and has another, is given the whole of this one.
  const sameFile = (request.headers.get('if-range') ?? stored.etag) === stored.etag
  const range = html || !sameFile ? null : parseRange(request.headers.get('range'), stored.size)
  if (range === 'unsatisfiable') {
    await stored.close()
    return at.bare(416, { 'content-range': `bytes */${stored.size}` })
  }
  if (range) {
    headers['content-range'] = `bytes ${range.offset}-${range.offset + range.length - 1}/${stored.size}`
    headers['content-length'] = String(range.length)
    return give(206, () => stored.bytes(range))
  }
  // A browser opening a document says that it will take HTML, and that is when It is put in the
  // page. A page that fetches one of its own HTML files is given the file as it was published.
  // A still copy opens no document of the page's: it is given It's own, which reads the page as
  // text, under a policy that lets that document's one script run, by a value made for this answer
  if (html && s.still && opensDocument(request)) {
    await stored.close()
    const nonce = randomBytes(24).toString('base64url')
    const stillHeaders = {
      ...at.says,
      'content-security-policy': stillPolicy(
        it.settings.basePort,
        request.headers.get('host') ?? new URL(request.url).host,
        new URL(request.url).protocol === 'https:',
        nonce,
      ),
      [STILL_MARK]: nonce,
      'content-type': 'text/html; charset=utf-8',
      'x-dns-prefetch-control': 'off',
    }
    return new Response(request.method === 'HEAD' ? null : stillDocument(at.site, nonce), { status: 200, headers: stillHeaders })
  }
  if (html && opensDocument(request)) {
    const tags = itTags(at.site, at.token, s)
    // What is sent is the file with It in it, which the file's own mark does not describe. Nor is
    // it said how long it is: that is known only once the whole page has been read.
    delete headers.etag
    return give(200, () => withTags(stored.bytes(), tags))
  }
  headers['content-length'] = String(stored.size)
  return give(200, () => stored.bytes())
}

// ---------- the pages' port ----------

/** Trades a ticket for a showing, and sends whoever asked on to the page under its token. */
async function open(it: Service, ticket: string, bare: Bare): Promise<Response> {
  // A ticket is under two kilobytes. Nothing larger is looked at.
  let reason = 'shape'
  const t =
    ticket.length > 4000
      ? null
      : await fromBackend(it, ticket, AUDIENCE.ticket, (code) => {
          reason = code
        })
  const ok =
    t &&
    typeof t.m === 'string' &&
    MOUNT.test(t.m) &&
    t.sub === t.m &&
    (t.exp as number) - (t.iat as number) <= TICKET_S &&
    ['a', 'v', 's', 'u', 'd', 'p'].every((k) => typeof t[k] === 'string') &&
    /^[0-9]+$/.test(t.v as string) &&
    Number.isInteger(t.e) &&
    (t.e as number) >= 0 &&
    SHOWN_PREFIX(t.p as string) &&
    // A still copy is only ever of a version of a page
    (t.k === undefined || (t.k === 'still' && VERSION_PREFIX.test(t.p as string)))
  if (!ok) {
    // Not a ticket the backend made for a showing: forged, altered or expired. Anyone can send
    // one as often as they like, so it is said by its reason alone
    it.log.seldom('ticket.refused', reason, { reason })
    return bare(401)
  }
  const mount = t.m as string
  const who = { u: t.u as string, d: t.d as string }
  const epoch = t.e as number
  // Both at once, so that nothing can come between: the ticket is spent, and what it says of
  // sign-outs is taken in.
  const traded = it.records.together(() => {
    const known = it.records.signedOut(who.u, who.d)
    if (epoch < known) return { is: 'from_before_a_sign_out' as const, known }
    // A ticket made after a sign-out carries the new number. If word of that sign-out never
    // arrived here, this is how it arrives: showings from before it end now.
    if (epoch > known) it.records.raise(who.u, who.d, epoch)
    // A ticket made before its page was deleted opens nothing after
    if (it.records.wasDeleted(t.p as string)) return { is: 'deleted' as const, known }
    return { is: it.records.spend(t.jti as string, t.exp as number), known }
  })
  // With a lower number remembered, word of a sign-out was lost on its way here. With none, the
  // sign-out was long enough ago to be remembered no more, or its word was lost: either way
  // the ticket has now said it.
  if (traded.is !== 'from_before_a_sign_out' && epoch > traded.known)
    it.log.log('revocation.learned', { ...who, from: traded.known, to: epoch, by: 'ticket' }, traded.known > 0 ? 'warn' : 'info')
  if (traded.is !== 'ok') {
    // From before a sign-out; for something deleted; or presented a second time, which is a retry whose first answer was lost, or a copy
    const why = traded.is === 'spent' ? 'already_used' : traded.is
    if (erased(it, who.u)) it.log.seldom('ticket.refused', 'deleted', { reason: 'deleted' })
    else it.log.seldom('ticket.refused', `${who.u}:${who.d}:${traded.is}`, { mount, ...who, reason: why })
    return bare(401)
  }
  const at = now()
  if (at - it.swept >= SWEEP_S) {
    it.swept = at
    for (const [key, s] of it.showings) if (ended(s, at)) it.showings.delete(key)
  }
  const token = randomBytes(32).toString('base64url')
  it.showings.set(under(token), {
    mount,
    person: who.u,
    display: who.d,
    epoch,
    page: t.s as string,
    prefix: t.p as string,
    version: t.v as string,
    ...(t.k === 'still' ? { still: true as const } : {}),
    made: at,
    used: at,
  })
  // The one line that says a display opened a page, or the small page of a call for it
  it.log.log('showing.opened', {
    ...who,
    page: t.a as string,
    version: t.v as string,
    mount,
    ...(CALL_PREFIX.test(t.p as string) ? { call: true } : {}),
    ...(t.k === 'still' ? { still: true } : {}),
  })
  return bare(303, { location: `/s/${token}/v/${t.v}/index.html` })
}

/** The largest document that is compared with the version of it before. A larger one is shown afresh. */
const RESTYLED_MOST = 4 * 1024 * 1024
/** The elements whose words a browser reads as they stand, starting nothing in them, up to the tag that ends them. */
const READ_AS_WORDS = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript'])
const isSpace = (c: string | undefined) => c === ' ' || c === '\n' || c === '\t' || c === '\f'

/** Where a tag ends, from just past its name: the place after its `>`, or -1 where it has none. Its attributes are read as a browser reads them, so that a `>` inside one in quotes ends nothing. */
function tagEnd(s: string, from: number): number {
  let i = from
  for (;;) {
    while (isSpace(s[i])) i++
    if (i >= s.length) return -1
    if (s[i] === '>') return i + 1
    if (s[i] === '/') {
      i++
      continue
    }
    // A name, which may begin with anything, an `=` too, and ends at a space, `/`, `>` or `=`
    i++
    while (i < s.length && !isSpace(s[i]) && s[i] !== '/' && s[i] !== '>' && s[i] !== '=') i++
    while (isSpace(s[i])) i++
    if (s[i] !== '=') continue
    i++
    while (isSpace(s[i])) i++
    if (i >= s.length) return -1
    if (s[i] === '"' || s[i] === "'") {
      const end = s.indexOf(s[i] as string, i + 1)
      if (end < 0) return -1
      i = end + 1
    } else while (i < s.length && !isSpace(s[i]) && s[i] !== '>') i++
  }
}

/**
 * A document's file with the words of its `<style>` elements taken out of it, and those words,
 * in order: two files that are the same but for what was taken out of them are the same
 * document but for the words of its styles. Null for a file this cannot be sure of.
 *
 * The file is read as a browser reads it, as far as that takes to know where its tags, its
 * comments and its scripts are, so that what is taken out is never part of any of them. Only a
 * `<style>` whose words hold no `<` is taken out: such words can start no element and end none,
 * whatever they stand in. What a browser reads differently by where it stands is not gone into.
 * Inside a drawing (`<svg>`), a formula (`<math>`) and, in some browsers, a list to choose from
 * (`<select>`), a `<title>`, a `<script>` and the rest of these hold elements and not words, so
 * that a tag written in one of them is a tag, with attributes of its own, and a `&` in a
 * `<style>` there begins a character written by its number or name. So in a file that has any
 * of those three anywhere, nothing read here as words may hold a `<` at all, and no `<style>` a
 * `&`: without them, it is the same words whichever way it is read. A file is also refused where anything read as
 * words holds what could begin a script, where a script holds what could begin a comment, where
 * one of these elements is written as closing itself or is never ended, where it writes a
 * shadow root of its own (`<template shadowrootmode>`), and where the file has something read
 * in a way of its own.
 * Line ends are read as a browser reads them.
 *
 * What is refused is shown afresh, which is always right. So this errs that way wherever it is
 * not certain, and a page with a drawing in it and a script written into its file is one it is
 * not certain of.
 */
export function apartFromStyles(html: string): { rest: string; styles: string[] } | null {
  const s = html.replace(/\r\n?/g, '\n')
  if (/<plaintext|<!\[CDATA\[|<frameset/i.test(s)) return null
  // Whether anything in the file could be read as a drawing, a formula or a list to choose from, wherever it stands
  const strict = /<(svg|math|select)(?=[\t\n\f />])/i.test(s)
  const styles: string[] = []
  let rest = ''
  let kept = 0
  let i = 0
  for (;;) {
    const lt = s.indexOf('<', i)
    if (lt < 0) break
    const next = s[lt + 1] ?? ''
    if (s.startsWith('<!--', lt)) {
      // Ended by the first `-->`. One that a browser would end in another way is not gone into
      const end = s.indexOf('-->', lt + 4)
      const words = s.slice(lt + 4, end < 0 ? s.length : end)
      if (end < 0 || /^-?>/.test(words) || words.includes('--!>') || words.includes('<!--')) return null
      i = end + 3
    } else if (next === '!' || next === '?' || (next === '/' && !/[a-zA-Z>]/.test(s[lt + 2] ?? ''))) {
      // A doctype, or what a browser takes for a comment: up to the first `>`
      const end = s.indexOf('>', lt)
      if (end < 0) return null
      i = end + 1
    } else if (next === '/' && s[lt + 2] === '>') i = lt + 3
    else if (/[a-zA-Z]/.test(next) || next === '/') {
      const ending = next === '/'
      let at = lt + (ending ? 2 : 1)
      const from = at
      while (at < s.length && !isSpace(s[at]) && s[at] !== '/' && s[at] !== '>') at++
      const name = s.slice(from, at).toLowerCase()
      const end = tagEnd(s, at)
      if (end < 0) return null
      i = end
      // A shadow root written into the file, whose styles a page's script cannot always reach, to tell them from a copy made of them
      if (name === 'template' && !ending && /shadowroot/i.test(s.slice(at, end))) return null
      if (ending || !READ_AS_WORDS.has(name)) continue
      // Written as closing itself, it holds nothing where it stands in a drawing, and what follows it is the page's words
      if (s[end - 2] === '/') return null
      // Read as words up to the tag that ends it, and where there is none, to the end of the file
      const close = new RegExp(`</${name}(?=[\\t\\n\\f />])`, 'gi')
      close.lastIndex = end
      const found = close.exec(s)
      const words = s.slice(end, found ? found.index : s.length)
      if (name === 'script' ? words.includes('<!--') : /<script/i.test(words)) return null
      if (strict && words.includes('<')) return null
      // Inside a drawing, a `<style>` is not read as it stands: what is written `&#114;` there is an `r`, and the page's script would look for the one and find the other
      if (strict && name === 'style' && words.includes('&')) return null
      // Not ended, it holds the rest of the file, which a browser may read otherwise than this does
      if (!found) return null
      if (name === 'style' && !words.includes('<')) {
        styles.push(words)
        rest += s.slice(kept, end)
        kept = found.index
      }
      i = found.index
    } else i = lt + 1
  }
  return { rest: rest + s.slice(kept), styles }
}

/**
 * The `<style>` elements that differ between two versions of one of a page's documents, each as
 * it was and as it is, where nothing else in the document differs. Otherwise why not:
 * `more_than_styles` where something else differs, or one of the two is missing, is larger than
 * is compared, or is not UTF-8.
 *
 * Or `styles_alike`, where a `<style>` that differs had the same words as another `<style>` of
 * the file. The page's script finds each `<style>` by the words it had, and a browser does not
 * put every `<style>` of a file in the document: one in a `<template>` or a shadow root is
 * elsewhere, one a browser does not take where it stands is not made at all, and a script
 * written into the page can turn one into words. So where two are alike, the one the page's
 * script would find may be the other, and it would change a style that did not.
 *
 * Or `styles_too_long`, where more `<style>` elements differ than are answered with.
 */
async function restyled(
  it: Service,
  from: string,
  to: string,
  file: string,
): Promise<[string, string][] | 'more_than_styles' | 'styles_alike' | 'styles_too_long'> {
  const read = async (prefix: string): Promise<{ rest: string; styles: string[] } | null> => {
    const stored = await it.files.open(prefix, file)
    if (!stored) return null
    if (stored.size > RESTYLED_MOST) {
      await stored.close()
      return null
    }
    try {
      return apartFromStyles(new TextDecoder('utf-8', { fatal: true }).decode(await new Response(stored.bytes()).arrayBuffer()))
    } catch {
      return null
    }
  }
  const [was, now] = [await read(from), await read(to)]
  if (!was || !now || was.rest !== now.rest || was.styles.length !== now.styles.length) return 'more_than_styles'
  const differ = was.styles.flatMap((words, i): [string, string][] => (words === now.styles[i] ? [] : [[words, now.styles[i] as string]]))
  if (differ.length > STYLES_DIFFER_MOST) return 'styles_too_long'
  const times = new Map<string, number>()
  for (const words of was.styles) times.set(words, (times.get(words) ?? 0) + 1)
  if (differ.some(([words]) => times.get(words) !== 1)) return 'styles_alike'
  return differ
}

/** The most that is answered of the styles that differ between two versions, in all and in how many. A page with more than that is shown afresh. */
const STYLES_MOST = 512 * 1024
const STYLES_DIFFER_MOST = 500

/**
 * Moves an open showing on to the next version of its page, on the backend's word, and answers
 * with the styles that differ. From then on the showing is of that version: the addresses its
 * document was loaded from give that version's files, and a document opened under it is that
 * version's.
 *
 * It is done only where the document that is open can become the new version by its styles
 * alone, and the page has no say in it: it is the backend that asks, never the page, and what it
 * is answered is the only way a site learns that a showing moved. The backend asks only where
 * nothing differs between the two versions but stylesheets and at most one document (`h`). Here
 * that document is compared with the version of it before, and unless they are the same but
 * for the words of their `<style>` elements, nothing is moved. So a page whose script, elements
 * or words differ in the new version is never left on the screen by this.
 */
async function advance(
  it: Service,
  body: Record<string, unknown>,
): Promise<{ moved: true; styles: [string, string][] } | { moved: false; why: string } | null> {
  const { mount, userId, displayId, epoch, from, prefix: to, h } = body
  const page = (prefix: string) => prefix.split('/').slice(0, 3).join('/')
  if (
    typeof mount !== 'string' ||
    !MOUNT.test(mount) ||
    typeof userId !== 'string' ||
    typeof displayId !== 'string' ||
    !Number.isInteger(epoch) ||
    typeof from !== 'string' ||
    typeof to !== 'string' ||
    !VERSION_PREFIX.test(from) ||
    !VERSION_PREFIX.test(to) ||
    // The same person's, and the same page's: only the version differs, and it is a later one
    page(from) !== page(to) ||
    Number(to.split('/')[3]) <= Number(from.split('/')[3]) ||
    (h !== undefined && (!isSafePath(h) || !contentType(h).startsWith('text/html')))
  )
    return null
  const not = (why: string) => {
    it.log.seldom('advance.refused', `${userId}:${displayId}:${why}`, { mount, reason: why }, 'info')
    return { moved: false as const, why }
  }
  let s: Showing | undefined
  for (const open of it.showings.values()) if (open.mount === mount) s = open
  // The showing the backend means, as it knows it: of that person and display, from before no sign-out, and of the version it is to be moved on from
  if (!s || ended(s, now())) return not('no_showing')
  if (s.person !== userId || s.display !== displayId || s.epoch !== epoch || s.epoch < it.records.signedOut(s.person, s.display)) return not('not_that_showing')
  if (s.prefix !== from) return not('of_another_version')
  const styles = h === undefined ? [] : await restyled(it, from, to, h)
  if (typeof styles === 'string') return not(styles)
  if (styles.reduce((n, [was, is]) => n + Buffer.byteLength(was) + Buffer.byteLength(is), 0) > STYLES_MOST) return not('styles_too_long')
  // The showing may have been moved on, or its page deleted, while the files were read
  const still = it.records.together(() => (it.records.wasDeleted(to) ? 'deleted' : s.prefix !== from ? 'of_another_version' : 'ok'))
  if (still !== 'ok') return not(still)
  s.was = new Set([...(s.was ?? []), s.version])
  it.log.log('showing.advanced', { u: s.person, d: s.display, mount: s.mount, from: s.version, to: to.split('/')[3] })
  s.version = to.split('/')[3] as string
  s.prefix = to
  return { moved: true, styles }
}

/** Whether a caller says that it takes gzip: by its name or by `*`, and not with a weight of nothing. */
const takesGzip = (said: string | null): boolean => {
  const weights = new Map(
    (said ?? '')
      .split(',')
      .map((one) => one.toLowerCase().split(';'))
      .map(([name, weight]) => [name!.trim(), weight]),
  )
  const weight = weights.has('gzip') ? weights.get('gzip') : weights.has('*') ? weights.get('*') : 'q=0'
  return !/^\s*q\s*=\s*0(\.0*)?\s*$/.test(weight ?? '')
}

/**
 * One of It's own scripts, as it is answered. It is the same for every page, and named after what
 * is in it: the one answer a browser may keep. A browser keeps nothing for a sandboxed page all
 * the same, and asks for it again with every page that is opened. So it goes out packed, two fifths
 * of its size, to whoever takes that. It is packed once, as it is first asked for. Nothing of a
 * page or a person is in it, so its length tells nobody anything.
 */
const ownScript = (text: string) => {
  let packed: Uint8Array<ArrayBuffer> | undefined
  return (request: Request, says: Record<string, string>): Response => {
    const headers: Record<string, string> = {
      ...says,
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'public, max-age=31536000, immutable',
      vary: 'accept-encoding',
    }
    const gzip = takesGzip(request.headers.get('accept-encoding'))
    if (gzip) headers['content-encoding'] = 'gzip'
    if (request.method === 'HEAD') return new Response(null, { headers })
    if (gzip) packed ??= new Uint8Array(gzipSync(text))
    return new Response(gzip ? packed : text, { headers })
  }
}
const runtimeScript = ownScript(RUNTIME)
const stillScript = ownScript(STILL)

async function showing(it: Service, request: Request, asked: Asked, bare: Bare, says: Record<string, string>, site: string | null): Promise<Response> {
  // A page is told where the site is, from the name the request was sent to. What is no host
  // name is written nowhere, so a request without one is answered with nothing.
  if (asked.port !== contentPort(it.settings.basePort) || !site) return bare(404)
  const { method } = request
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') return bare(405, { allow: 'GET, HEAD, OPTIONS' })
  const path = new URL(request.url).pathname
  const reads = method !== 'OPTIONS'

  if (reads && path === `/__it/runtime.${RUNTIME_VERSION}.js`) return runtimeScript(request, says)
  // The script of a still copy's document, kept as the script It puts in a page is
  if (reads && path === `/__it/still.${STILL_VERSION}.js`) return stillScript(request, says)

  const ticket = method === 'GET' ? path.match(/^\/open\/([^/]+)$/)?.[1] : undefined
  if (ticket) return open(it, ticket, bare)

  const held = path.match(/^\/s\/([^/]+)\/(.+)$/)
  if (!held) return bare(404)
  const token = held[1]!
  const rest = held[2]!
  const s = showingOf(it, token)
  if (s === 'slow down') return bare(429)
  if (!s) return bare(401)

  // A page's script that sends a header of its own makes the browser ask first whether it may.
  // It may read: nothing here is ever changed by a request.
  if (method === 'OPTIONS')
    return bare(204, { 'access-control-allow-methods': 'GET, HEAD', 'access-control-allow-headers': '*', 'access-control-max-age': '600' })

  // The script in the page asks this every few minutes while the page is open, so a page that
  // sits still keeps its showing. A refusal tells it the showing is over, and the site shows the
  // page again.
  if (rest === '__it/keep') return bare(204)

  // A still copy's files carry its own policy, which keeps whatever they load on this service and
  // runs no script from them: the mark holds no nonce. Its first document is It's own (`serveBytes`)
  const policy = s.still
    ? {
        ...says,
        'content-security-policy': stillPolicy(
          it.settings.basePort,
          request.headers.get('host') ?? new URL(request.url).host,
          new URL(request.url).protocol === 'https:',
        ),
        [STILL_MARK]: '1',
      }
    : says
  // What of the page a still copy draws, read here (still.ts): only a still copy is given it
  if (rest === '__it/still') {
    if (!s.still) return bare(404)
    const stored = await it.files.open(s.prefix, 'index.html')
    if (!stored) return bare(404)
    let prepared: Prepared = { why: 'large' }
    if (stored.size <= STILL_MOST.bytes) prepared = prepareStill(await new Response(stored.bytes()).text())
    else await stored.close()
    return new Response(method === 'HEAD' ? null : JSON.stringify(prepared), { headers: { ...policy, 'content-type': 'application/json' } })
  }

  const file = rest.match(/^v\/([0-9]+)\/(.+)$/)
  if (file) return serveBytes(it, request, { site, token, showing: s, says: policy, bare }, file[1]!, file[2]!)
  return bare(404)
}

// ---------- room on the disk ----------

/**
 * Whether so many more bytes can be written to the disk the files are kept on and leave it with
 * as much free as It keeps. A disk that cannot say how much is free is taken to have room, and
 * that it could not say is written down: It refuses nothing it cannot tell is too much.
 *
 * An answer that cannot be right says nothing either: a block size that is no positive number,
 * free blocks that are no number or less than none, or free space that comes to none. Bun before
 * the fix for oven-sh/bun#31133 reads the answer on an Intel Mac in another layout than macOS
 * writes it, with a block size of 0, so that every disk there would be taken for a full one and
 * every write refused.
 *
 * The numbers are asked for as bigints: before the fix for oven-sh/bun#31510, Bun cuts a plain
 * count to 32 bits, so that a disk with 9 TB free can seem to have less than nothing free.
 */
async function room(it: Service, bytes: number): Promise<boolean> {
  if (bytes <= 0) return true
  try {
    const disk = await statfs(it.settings.dir, { bigint: true })
    const [blocks, size] = [Number(disk.bavail), Number(disk.bsize)]
    const free = blocks * size
    if (!Number.isFinite(blocks) || blocks < 0 || !Number.isFinite(size) || size <= 0 || !Number.isFinite(free)) {
      it.log.seldom('disk.unknown', 'statfs_shape', { kind: 'statfs_shape' }, 'warn')
      return true
    }
    return free - bytes >= it.keepFree
  } catch (err) {
    it.log.seldom('disk.unknown', kind(err), { kind: kind(err) }, 'warn')
    return true
  }
}
/** Whether there is, once what waits here for the rest of some other file has made way where there is not. */
const roomFor = async (it: Service, prefix: string, bytes: number): Promise<boolean> =>
  (await room(it, bytes)) || ((await it.files.makeRoom(prefix)) && room(it, bytes))
/** The answer where there is not: it says how much It leaves free, for whoever asked to say so. */
const noRoom = (it: Service, prefix: string, bytes: number) => {
  it.log.seldom('disk.full', prefix.split('/')[1] ?? '', { prefix, bytes, keepFree: it.keepFree }, 'warn')
  return json(507, { error: 'no_room', keepFree: it.keepFree })
}

// ---------- uploads, for machines ----------

async function upload(it: Service, request: Request): Promise<Response> {
  const named = new URL(request.url).pathname.match(/^\/upload\/(.+)$/)
  if (request.method !== 'PUT' || !named) return deny(404)
  let reason = 'shape'
  const grant = await fromBackend(it, bearer(request), AUDIENCE.upload, (code) => {
    reason = code
  })
  if (!grant || typeof grant.p !== 'string' || grant.sub !== grant.p || !UPLOADED_PREFIX(grant.p)) {
    // Anyone can send an upload with no grant, or a made-up one, as often as they like
    it.log.seldom('upload.refused', `grant:${reason}`, { reason: `grant:${reason}` })
    return deny()
  }
  const prefix = grant.p
  const person = prefix.split('/')[1]!
  /** Refuses the upload and says why, with where it was going and never which file: or with neither, once everything of the person's was deleted. */
  const refuse = (status: number, why: string) => {
    if (erased(it, person)) it.log.seldom('upload.refused', 'deleted', { reason: 'deleted' })
    else it.log.seldom('upload.refused', `${prefix}:${why}`, { prefix, reason: why })
    return deny(status)
  }
  // A grant lasts for the publication budget, and may outlast the person it was made for. What
  // marks their files as removed is looked at first, before anything is counted under their id
  if (erased(it, person)) return refuse(403, 'deleted')
  // By person before anything is looked up, and by version: many versions at once must not
  // add up to more than one person may ask of the disk
  if (limited(it, 'UPLOADS_PERSON', `upload:${person}`)) return deny(429)
  if (limited(it, 'UPLOADS', `upload:${prefix}`)) return deny(429)
  let file: string
  try {
    file = decodeURIComponent(named[1]!)
  } catch {
    return refuse(400, 'bad_path')
  }
  // The grant allows exactly the files the backend declared for this version: each at its
  // declared path, with its declared size and its declared checksum. So nothing undeclared can
  // be stored, the total is what was counted against the quota, and writing a file a second
  // time, even after the version went live, can only write the same bytes again. What was
  // declared is read each time: once a version is deleted its declaration goes too, and from
  // that moment nothing more may be written under it.
  const declared = isSafePath(file) ? (await it.files.declared(prefix))?.get(file) : undefined
  if (!declared) return refuse(403, 'not_declared')
  const length = request.headers.get('content-length')
  if (length === null || request.headers.get('x-it-sha256') !== declared.sha256) return refuse(400, 'not_as_declared')
  // A file is sent whole, or in parts that each say where in it they begin, and are no larger than
  // one request carries
  const offset = request.headers.get('x-it-offset')
  const part = offset === null ? null : { offset: /^\d{1,15}$/.test(offset) ? Number(offset) : -1, length: Number(length) }
  if (
    part === null
      ? Number(length) !== declared.size
      : part.offset < 0 || !(part.length > 0) || part.length > UPLOAD.requestBytes || part.offset + part.length > declared.size
  )
    return refuse(400, 'not_as_declared')
  // A file may be empty, and a request for one may arrive with no body at all
  if (!request.body && declared.size !== 0) return refuse(400, 'no_body')
  // What is still to come of the file has to fit on the disk beside what It leaves free
  if (!(await roomFor(it, prefix, declared.size - (part?.offset ?? 0)))) return noRoom(it, prefix, declared.size - (part?.offset ?? 0))
  // The bytes are checked against the size and the checksum as they arrive, and a file is put
  // in place only when it is whole and right. Bytes that are not what was declared are the
  // caller's mistake. Anything else is the disk's trouble, and the caller is told to try again.
  // The deletion record and the move share the database's write lock, including with another
  // service. A deletion either precedes the move and refuses it, or follows it and finds the
  // file. An upload cannot put bytes back after deletion, even if another upload remade its
  // folder. Its grant must still be good, since deletion records are eventually forgotten.
  // Which of the two it was where the file is not put in place: its version or its page deleted
  // meanwhile, which is for good, or the grant run out while the bytes were arriving, which a
  // fresh grant mends. A file is given a minute and its size at 20,000 bytes a second, and the
  // files sent with one action share one grant, so a slow line can outlast it with a good file
  let expired = false
  const allowed = (move: () => void) =>
    it.records.together(() => {
      if (it.records.wasDeleted(prefix)) return false
      if (typeof grant.exp !== 'number' || grant.exp <= now() - 5) {
        expired = true
        return false
      }
      move()
      return true
    })
  if (part) return uploadPart(it, request, { prefix, file, declared, part, allowed, refuse, expired: () => expired })
  const written = await it.files.write(prefix, file, request.body, declared, allowed).catch((err) => {
    throw new Unavailable('storage', kind(err))
  })
  // If the version was deleted while this was arriving, its declaration is gone, and what was
  // just written would be left behind with nothing pointing at it. It is taken out again.
  // Only where what was declared is still there does a fresh grant mend it: a version deleted
  // since, whose record of that has been let go of, is gone all the same
  if (written === 'no_folder')
    return expired && (await it.files.declared(prefix)) ? refuse(401, 'grant_expired_meanwhile') : refuse(403, 'version_deleted_meanwhile')
  if (written !== 'ok') return refuse(faultOf(written), written)
  if (!(await it.files.declared(prefix))) {
    await it.files.remove(prefix, file)
    return refuse(403, 'version_deleted_meanwhile')
  }
  return json(200, { ok: true })
}

/**
 * What a sender is told of bytes that were not taken. Bytes that are not what was declared are its
 * mistake, however often it sends them. A body that did not all arrive in the time it had, or was
 * cut off, says nothing of the file: a line that stood still for a minute is told so by a 408, for
 * which every sender sends it again.
 */
const faultOf = (why: 'bytes_differ' | 'size_differs' | 'cut_short'): number => (why === 'cut_short' ? 408 : 400)

/**
 * One part of a file that is sent in parts. Each is answered with where the next is to begin; a
 * part that does not begin there, or that comes while another of the same file is arriving, is
 * answered with where that is, for the sender to go on from. The last is answered as a file
 * sent whole is.
 */
async function uploadPart(
  it: Service,
  request: Request,
  at: {
    prefix: string
    file: string
    declared: Declared
    part: { offset: number; length: number }
    allowed: (move: () => void) => boolean
    refuse: (status: number, why: string) => Response
    expired: () => boolean
  },
): Promise<Response> {
  const { prefix, file } = at
  const written = await it.files.writePart(prefix, file, request.body, at.declared, at.part, at.allowed).catch((err) => {
    throw new Unavailable('storage', kind(err))
  })
  if (written === 'more') return json(200, { ok: true, next: it.files.nextPart(prefix, file) })
  if (written === 'out_of_order') {
    it.log.seldom('upload.refused', `${prefix}:out_of_order`, { prefix, reason: 'out_of_order' }, 'info')
    return json(409, { error: 'out_of_order', next: it.files.nextPart(prefix, file) })
  }
  if (written === 'no_folder')
    return at.expired() && (await it.files.declared(prefix)) ? at.refuse(401, 'grant_expired_meanwhile') : at.refuse(403, 'version_deleted_meanwhile')
  if (written !== 'ok') return at.refuse(faultOf(written), written)
  if (!(await it.files.declared(prefix))) {
    await it.files.remove(prefix, file)
    return at.refuse(403, 'version_deleted_meanwhile')
  }
  return json(200, { ok: true })
}

// ---------- files sent with actions, for machines ----------

/**
 * One file that was sent with an action, for a machine of the person's that the backend gave a
 * grant to read it. It is answered as bytes to be saved and never as something to be shown: a
 * page chose them, and they leave from the site's port, so the answer says that it is no
 * document, that nothing in it may run or be framed, and that it is not to be kept.
 */
async function download(it: Service, request: Request): Promise<Response> {
  const named = new URL(request.url).pathname.match(/^\/download\/(.+)$/)
  if (request.method !== 'GET' || !named) return deny(404)
  let reason = 'shape'
  const grant = await fromBackend(it, bearer(request), AUDIENCE.download, (code) => {
    reason = code
  })
  if (!grant || typeof grant.p !== 'string' || grant.sub !== grant.p || !FILE_PREFIX.test(grant.p) || !ATTACHED.test(named[1]!)) {
    // Anyone can ask with no grant, or a made-up one, as often as they like
    it.log.seldom('download.refused', `grant:${reason}`, { reason: `grant:${reason}` })
    return deny()
  }
  const prefix = grant.p
  const person = prefix.split('/')[1]!
  const refuse = (status: number, why: string) => {
    if (erased(it, person)) it.log.seldom('download.refused', 'deleted', { reason: 'deleted' })
    else it.log.seldom('download.refused', `${prefix}:${why}`, { prefix, reason: why })
    return deny(status)
  }
  if (erased(it, person)) return refuse(404, 'deleted')
  if (limited(it, 'DOWNLOADS_PERSON', `download:${person}`)) return deny(429)
  // Deleted since the grant was made: its action, its page, or everything of the person's
  if (it.records.wasDeleted(prefix)) return refuse(404, 'deleted')
  const stored = await it.files.open(prefix, named[1]!).catch((err) => {
    throw new Unavailable('storage', kind(err))
  })
  if (!stored) return refuse(404, 'not_there')
  const headers: Record<string, string> = {
    ...PLAIN,
    'content-security-policy': "default-src 'none'; sandbox; frame-ancestors 'none'",
    'content-type': 'application/octet-stream',
    'content-disposition': 'attachment',
    'accept-ranges': 'bytes',
  }
  // A large file is read in parts, each asked for by where it begins and ends: the door gives
  // out no more than it is given at once, whoever is reading
  const range = parseRange(request.headers.get('range'), stored.size)
  if (range === 'unsatisfiable') {
    await stored.close()
    return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${stored.size}`, 'content-length': '0' } })
  }
  if (range)
    return new Response(stored.bytes(range), {
      status: 206,
      headers: {
        ...headers,
        'content-range': `bytes ${range.offset}-${range.offset + range.length - 1}/${stored.size}`,
        'content-length': String(range.length),
      },
    })
  return new Response(stored.bytes(), { status: 200, headers: { ...headers, 'content-length': String(stored.size) } })
}

// ---------- what the backend asks ----------

async function control(it: Service, request: Request, asked: Asked): Promise<Response> {
  const op = new URL(request.url).pathname.match(/^\/control\/(revoke|stage|verify|delete|advance)$/)?.[1]
  if (request.method !== 'POST' || !op) return deny(404)
  // Only the backend sends these. One that does not check out is either someone trying the
  // door or a fault between the two halves of the service, and either way wants looking at.
  const refuse = (status: number, reason: string) => {
    // And anyone can send one of these with no signature at all, as often as they like
    it.log.seldom('control.refused', `${op}:${reason}`, { op, reason }, 'error')
    return deny(status)
  }
  // The backend runs on this machine, and asks from it. Nothing from anywhere else is looked at.
  if (!onThisMachine(asked.address)) return refuse(404, 'not_this_machine')
  let reason = 'for_another_operation'
  const signed = await fromBackend(it, bearer(request), AUDIENCE.control, (code) => {
    reason = code
  })
  if (!signed || signed.sub !== op) return refuse(401, reason)
  // The signature covers the body too: a message cannot be replayed with different contents
  const text = await smallBody(request, 512 * 1024)
  if (text === null) return refuse(400, 'body_too_long')
  if (signed.h !== createHash('sha256').update(text).digest('hex')) return refuse(401, 'body_not_the_one_signed')
  let body: Record<string, unknown> | null = null
  try {
    const parsed = JSON.parse(text) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed as Record<string, unknown>
  } catch {}
  if (!body) return refuse(400, 'malformed')

  if (op === 'revoke') {
    if (typeof body.userId !== 'string' || typeof body.displayId !== 'string' || !Number.isInteger(body.epoch)) return refuse(400, 'malformed')
    const epoch = it.records.raise(body.userId, body.displayId, body.epoch as number)
    it.log.log('control.revoke', { u: body.userId, d: body.displayId, epoch })
    return json(200, { epoch })
  }
  if (op === 'advance') {
    const answer = await advance(it, body)
    return answer ? json(200, answer) : refuse(400, 'malformed')
  }
  if (typeof body.prefix !== 'string' || !ANY_PREFIX.test(body.prefix)) return refuse(400, 'malformed')
  const prefix = body.prefix
  const files = Array.isArray(body.files) ? (body.files as { path: unknown; size: unknown; sha256: unknown }[]) : []

  if (op === 'stage') {
    // The backend declares a version's files before it gives anyone a grant to upload them. The
    // files sent with one action are declared by their numbers in order, and held to what one
    // action may carry
    if (!UPLOADED_PREFIX(prefix) || files.length === 0 || files.length > LIMITS.filesPerVersion) return refuse(400, 'malformed')
    if (FILE_PREFIX.test(prefix)) {
      const total = files.reduce((n, f) => n + (Number.isInteger(f.size) ? (f.size as number) : 0), 0)
      if (files.length > LIMITS.actionFiles || total > LIMITS.actionFilesBytes) return refuse(400, 'malformed')
      if (files.some((f, i) => f.path !== String(i + 1) || (f.size as number) > LIMITS.actionFileBytes)) return refuse(400, 'malformed')
    }
    // The small page of a call is one file under one name, and no larger than a call may carry
    if (CALL_PREFIX.test(prefix) && (files.length !== 1 || files[0]!.path !== ATTENTION.file || !((files[0]!.size as number) <= LIMITS.attentionBytes)))
      return refuse(400, 'malformed')
    const clean: { path: string; size: number; sha256: string }[] = []
    for (const f of files) {
      if (!isSafePath(f.path) || !Number.isInteger(f.size) || (f.size as number) < 0 || (f.size as number) > LIMITS.fileBytes) return refuse(400, 'malformed')
      if (typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256)) return refuse(400, 'malformed')
      clean.push({ path: f.path, size: f.size as number, sha256: f.sha256 })
    }
    // A version that was deleted stays deleted: a message to declare its files that arrives
    // after, late or sent a second time, declares nothing. It is asked again once the files are
    // declared, in case the version was deleted in between: the deletion is noted before
    // anything is removed, so one of the two always finds the other.
    if (it.records.wasDeleted(prefix)) return refuse(409, 'version_deleted')
    // Nothing is declared that the disk has no room for beside what It leaves free. What is there
    // already takes no more room: a file declared before that arrived whole, and what has arrived
    // of one that is coming in parts, as it is when the same files are declared again for a fresh grant
    const there = await it.files.stored(prefix)
    const toCome = clean.reduce((n, f) => n + (there.get(nameOf(f.path)) === f.size ? 0 : f.size - it.files.nextPart(prefix, f.path, f)), 0)
    if (!(await roomFor(it, prefix, toCome))) return noRoom(it, prefix, toCome)
    await it.files
      .declare(prefix, clean, (move) =>
        it.records.together(() => {
          if (it.records.wasDeleted(prefix)) return false
          move()
          return true
        }),
      )
      .catch((err) => {
        if (!it.records.wasDeleted(prefix)) throw err
      })
    if (it.records.wasDeleted(prefix)) {
      await it.files.clear(prefix, REMOVED_AT_ONCE)
      return refuse(409, 'version_deleted')
    }
    // A version is declared once, before anything of it is uploaded, so a file that lies under
    // it now and is not among those declared is no part of it. One can be there where the
    // backend's database was put back from an earlier copy, which the files are no part of: the
    // next publish is then given a number that was used before. Left there, such a file would
    // make the version fail its check, though every file of it had arrived whole.
    const left = await it.files.only(prefix, new Set(clean.map((f) => nameOf(f.path))), (remove) =>
      it.records.together(() => {
        remove()
        return true
      }),
    )
    // What the page's versions before this one have already need not be sent. Which of the files
    // those are is said by their places among the ones declared
    const have = VERSION_PREFIX.test(prefix)
      ? await it.files.reuse(prefix, clean, (move) =>
          it.records.together(() => {
            if (it.records.wasDeleted(prefix)) return false
            move()
            return true
          }),
        )
      : new Set<string>()
    it.log.log('control.stage', { prefix, files: clean.length, ...(left ? { left } : {}), ...(have.size > 0 ? { have: have.size } : {}) })
    return json(200, { ok: true, have: clean.flatMap((f, i) => (have.has(f.path) ? [i] : [])) })
  }

  if (op === 'verify') {
    if (!UPLOADED_PREFIX(prefix)) return refuse(400, 'malformed')
    // What is stored under the version is read back from the disk: every file there, its size,
    // and the checksum of the bytes it holds now
    const stored = await it.files.stored(prefix)
    const wanted = new Set<string>()
    const missing: string[] = []
    for (const f of files.slice(0, LIMITS.filesPerVersion)) {
      const name = isSafePath(f.path) ? nameOf(f.path) : null
      if (name) wanted.add(name)
      const intact = name !== null && stored.get(name) === f.size && (await it.files.checksum(prefix, name)) === f.sha256
      if (!intact) missing.push(String(f.path))
    }
    // Nothing may be there that was not declared. What is there is known by the path it was declared under
    const extra = [...stored.keys()].filter((name) => !wanted.has(name))
    const paths = new Map<string, string>()
    if (extra.length > 0) for (const path of (await it.files.declared(prefix))?.keys() ?? []) paths.set(nameOf(path), path)
    it.log.log('control.verify', { prefix, ok: missing.length === 0 && extra.length === 0, missing: missing.length, notDeclared: extra.length })
    return json(200, {
      ok: missing.length === 0 && extra.length === 0,
      missing: [...missing, ...extra.map((name) => `(not declared) ${paths.get(name) ?? 'a file declared earlier'}`)].slice(0, 50),
    })
  }

  // delete: everything under the prefix, so many at a time, and what was declared for it. The
  // backend asks again while `more` is true. That it was deleted is noted first, so that
  // nothing is declared under it again and no ticket opens it, and every showing of it ends at
  // once: a document that is still open is told so the next time it asks to be kept.
  it.records.deleted(prefix)
  let ended = 0
  for (const [key, s] of it.showings) if (s.prefix.startsWith(prefix) && it.showings.delete(key)) ended += 1
  const { removed, more } = await it.files.clear(prefix, REMOVED_AT_ONCE)
  it.log.log('control.delete', { prefix, removed, more, showings: ended })
  // With the last of a whole person's files gone, what this service counted and remembered
  // saying under their id is let go of, and whoever runs the service is told
  const person = more ? undefined : PERSON_PREFIX.exec(prefix)?.[1]
  if (person !== undefined) {
    forgetPerson(it, person)
    await it.settings.erased?.(person)
  }
  return json(200, { removed, more })
}

// ---------- entry ----------

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'])
/** Answers a request, and whatever goes wrong while doing so. */
async function answer(
  it: Service,
  part: 'a showing' | 'upload' | 'download' | 'control',
  request: Request,
  work: () => Promise<Response>,
  /** The answer when it cannot be done: one that carries no bytes, in the headers of the port it is given on. */
  cannot: (status: number) => Response = deny,
): Promise<Response> {
  try {
    return await work()
  } catch (err) {
    // Said in the log, so that a wrong setting does not look the same as a forged token: which
    // part and which method, and what kind of trouble it was. Never the address asked for,
    // and never the error's own words, which can quote what was sent.
    const method = METHODS.has(request.method) ? request.method : 'other'
    const unavailable = err instanceof Unavailable
    it.log.seldom(
      unavailable ? 'unavailable' : 'unexpected',
      `${part}:${method}:${unavailable ? err.reason : kind(err)}`,
      { part, method, ...(unavailable ? { reason: err.reason, kind: err.kind } : { kind: kind(err) }) },
      'error',
    )
    return cannot(unavailable ? 503 : 500)
  }
}

/**
 * The content service, for whoever listens on its ports. A request that came in on the pages'
 * port is `showing`'s; `PUT /upload/...`, `GET /download/...` and `POST /control/...` on the
 * site's port are `upload`'s, `download`'s and `control`'s. Each is told the port the request came in on and the address it
 * came from, which no header is trusted to say.
 */
export function createContent(settings: ContentSettings): {
  showing(request: Request, asked: Asked): Promise<Response>
  upload(request: Request, asked: Asked): Promise<Response>
  download(request: Request, asked: Asked): Promise<Response>
  control(request: Request, asked: Asked): Promise<Response>
  /** One of a version's files, whole, where it is there and no larger than `most` bytes: for the pictures the service draws of pages. */
  read(prefix: string, file: string, most: number): Promise<Uint8Array | null>
  close(): Promise<void>
} {
  if (!Number.isInteger(settings.basePort) || settings.basePort < 1) throw new Error('The content service needs the port the site is on.')
  const backendSite = settings.backendSite.replace(/\/+$/, '')
  const it: Service = {
    settings: { ...settings, backendSite },
    keepFree: settings.keepFree ?? STORAGE.keepFree.bytes,
    files: createFiles(settings.dir),
    records: createRecords(settings.data, LIFE_S + TICKET_S),
    limits: createLimits(),
    log: createLog(settings.say),
    keys: createRemoteJWKSet(new URL(`${backendSite}/.well-known/jwks.json`), {
      cooldownDuration: 10_000,
      cacheMaxAge: 600_000,
      [customFetch]: (address, init) => settings.fetch(address, { headers: init.headers, signal: init.signal }),
    }),
    showings: new Map(),
    swept: now(),
  }
  return {
    showing(request, asked) {
      // Worked out before anything else, and put on whatever is answered, a fault included
      const url = new URL(request.url)
      const secure = url.protocol === 'https:'
      const host = request.headers.get('host') ?? url.host
      const says = paged(pagePolicy(settings.basePort, host, secure))
      // An answer with no bytes says so, but for the one status that by its nature has none
      const bare: Bare = (status, headers = {}) =>
        new Response(null, { status, headers: { ...says, ...(status === 204 ? {} : { 'content-length': '0' }), ...headers } })
      return answer(it, 'a showing', request, () => showing(it, request, asked, bare, says, siteAt(settings.basePort, host, secure)), bare)
    },
    upload: (request) => answer(it, 'upload', request, () => upload(it, request)),
    download: (request) => answer(it, 'download', request, () => download(it, request)),
    control: (request, asked) => answer(it, 'control', request, () => control(it, request, asked)),
    async read(prefix, file, most) {
      if (!VERSION_PREFIX.test(prefix) || !isSafePath(file)) return null
      const stored = await it.files.open(prefix, file)
      if (!stored) return null
      if (stored.size > most) {
        await stored.close()
        return null
      }
      return new Uint8Array(await new Response(stored.bytes()).arrayBuffer())
    },
    async close() {
      it.showings.clear()
      it.files.close()
      it.records.close()
    },
  }
}
