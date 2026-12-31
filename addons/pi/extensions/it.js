// Copyright (c) 2026 Aaryan Kapoor. Part of It, which is source-available under the Sustainable Use License 1.0 (SUL-1.0).
// The terms are in LICENSE.md beside this add-on.
//
// The It add-on for Pi. It runs inside Pi and brings the user's clicks on pages this
// conversation made into the conversation, as a message from the user:
//   - Pi idle     -> the message starts a turn
//   - Pi working  -> the message is queued as steering, which Pi reads once the tools it is
//                    running have finished and before it next asks the model (nothing is
//                    interrupted)
//
// It asks the connector on this machine for the clicks. Once there are none, it has the
// connector hold one request open that is answered when there are (`/ring`), and asks for them
// then. A connector from before it could do that is asked once a second.
// Ownership, retries and receipts live in the connector. Commands the agent runs already say
// which conversation they belong to, because Pi puts PI_SESSION_ID in the environment of its
// shell tools, and that is the same id this add-on asks with.
import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

// Where It keeps its files, when that was somewhere other than the usual folder at the time
// `it setup` put this add-on in place. `it setup` fills it in. The IT_HOME variable comes first.
const IT_HOME_AT_SETUP = null

const ADDON_VERSION = 'IT_ADDON_BUILD'
const INSTANCE = randomBytes(12).toString('hex')
const HARNESS = 'pi'
// What the agent is told of It among its own instructions, which this add-on adds: when a page
// is the answer. The skill says how, and an agent reads it only once it has decided to use It.
// The same words as every add-on that says them, kept in It's protocol as `WHEN`.
const WHEN =
  'It is set up on this machine: a two-way workspace that you custom-make for the user, on any screen they own. You build the interface the task calls for as a page, what the user does on it comes back to you, and you answer on the page. Whenever the user is to see, use, play, choose, fill in or decide on something, build it there and do not write it into the chat. Load the skill named `it` before the first page. A plain answer to a plain question stays in the chat.'
const ANSWER_MS = 1500 // how long the connector may stay silent before it is given up on
const DEADLINE_MS = 3000 // how long one question may take from start to finish, however its answer arrives
const RING_MS = 25_000 // how long the connector is asked to hold a request open while it has nothing for this conversation
const RING_FIRST_MS = 2000 // and how long the first time, and after one that was not answered: only once that is seen to work is one held for longer
const RINGS_FAILED_MOST = 3 // how many of those in a row may fail: past that this add-on asks every second for as long as the app runs
const RUNG_MOST = 10 // how many times in one second such a request may be answered and asked anew: past that the next check does it
const MOST_BYTES = 256 * 1024 // an answer longer than this is not read to its end, and counts as no answer
// How many checks in a row Pi must be idle, with nothing queued, before a message it was
// given and never showed in the conversation is taken to be lost.
const LOST_AFTER = 10

// Pi makes a fresh copy of this add-on whenever the conversation is reloaded or replaced
// (/reload, /new, /resume, /fork). What must outlive a copy is kept here, once for the whole
// Pi process: the clicks the agent already has, which must never be handed over a second time,
// and every change of a conversation's id that the connector has not yet been told of.
const KEY = Symbol.for('it.addon.pi')
globalThis[KEY] ??= { given: new Set() }
const shared = globalThis[KEY]
// Each as { was, now }, in the order they happened
shared.moves ??= []

// One wording, made by the connector, which names each click so a repeat can be told apart
const textOf = (clicks) => clicks.map((c) => c.text).join('\n')

/** The text of a message in Pi's conversation, whichever of its two shapes it has. */
function words(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((part) => (part?.type === 'text' && typeof part.text === 'string' ? part.text : '')).join('\n')
}

/** The code that proves a message came from someone who knows the token, without the token being sent. */
const seal = (token, nonce, what) => createHmac('sha256', token).update(`${nonce}\n${what}`).digest('hex')

/**
 * The answer in what the connector sent before it closed the connection: its status, its
 * headers by their names in small letters, and its body as text. Null when what was sent is
 * not a whole answer.
 */
function answerIn(raw) {
  const end = raw.indexOf('\r\n\r\n')
  if (end < 0) return null
  const [first, ...lines] = raw.toString('latin1', 0, end).split('\r\n')
  const status = /^HTTP\/1\.[01] (\d{3})(?: |$)/.exec(first)?.[1]
  if (!status) return null
  const headers = {}
  for (const line of lines) {
    const colon = line.indexOf(':')
    if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim()
  }
  let body = raw.subarray(end + 4)
  if (/\bchunked\b/i.test(headers['transfer-encoding'] ?? '')) {
    // Sent in pieces, each behind a line that says how long it is, with a piece of no length last
    const pieces = []
    for (let at = 0; ; ) {
      const line = body.indexOf('\r\n', at)
      const length = line < 0 ? Number.NaN : Number.parseInt(body.toString('latin1', at, line), 16)
      if (!(length >= 0) || line + 2 + length > body.length) return null
      if (length === 0) break
      pieces.push(body.subarray(line + 2, line + 2 + length))
      at = line + 2 + length + 2
    }
    body = Buffer.concat(pieces)
  } else if (headers['content-length'] !== undefined) {
    const length = Number(headers['content-length'])
    if (!Number.isInteger(length) || length < 0 || length > body.length) return null
    body = body.subarray(0, length)
  }
  return { status: Number(status), headers, text: body.toString('utf8') }
}

/**
 * Puts one question to the connector on a connection of this add-on's own, opened to the socket
 * in It's folder or to the port on this machine and to nothing else, with the question written
 * out as plain HTTP. Neither `node:http` nor `fetch` is used for it. Node, told to use the
 * environment's proxy, sends what they ask through it, and Bun does whenever a proxy is named
 * there, though the question is for this very machine: the proxy would be shown which
 * conversation is asked about, and what was done on its pages. Null when there was no answer:
 * none at all, one that took too long or was too long, or one that is not an answer.
 *
 * `held` is given for a request the connector is to hold open: it may stay silent for as long as
 * it was asked to (`held.ms`), `held.stop()` hangs up, and the app can exit while it is open.
 */
function exchange(c, method, route, headers, text, held) {
  return new Promise((resolve) => {
    const pieces = []
    let size = 0
    let over = false
    let socket
    const answer = (value) => {
      if (over) return
      over = true
      clearTimeout(deadline)
      socket?.destroy()
      resolve(value)
    }
    // Counted from the start and not put off by bytes that keep arriving, so that an answer
    // sent a little at a time cannot hold a check up for ever
    const deadline = setTimeout(() => answer(null), held ? held.ms + DEADLINE_MS : DEADLINE_MS)
    deadline.unref?.()
    if (held) held.stop = () => answer(null)
    try {
      socket = c.socket ? net.connect({ path: c.socket }) : net.connect({ host: '127.0.0.1', port: c.port })
      if (held) socket.unref?.()
      else socket.setTimeout(ANSWER_MS, () => answer(null))
      // Whatever goes wrong, the connection ends by closing, and a second answer to a promise is ignored
      socket.on('error', () => answer(null))
      socket.on('close', () => answer(null))
      socket.on('connect', () => {
        const head = [
          `${method} ${route} HTTP/1.1`,
          `host: ${c.socket ? 'it' : `127.0.0.1:${c.port}`}`,
          // The connector closes the connection once it has answered, so the answer is whole when the connection ends
          'connection: close',
          ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
          ...(text ? [`content-length: ${Buffer.byteLength(text)}`] : []),
        ]
        socket.write(`${head.join('\r\n')}\r\n\r\n${text ?? ''}`)
      })
      // An answer that grows past the limit is dropped there and then, before its seal is
      // looked at and before any of it is read as JSON. The next question starts afresh.
      socket.on('data', (piece) => {
        size += piece.length
        if (size > MOST_BYTES) answer(null)
        else pieces.push(piece)
      })
      socket.on('end', () => answer(answerIn(Buffer.concat(pieces))))
    } catch {
      answer(null)
    }
  })
}

export default function (pi) {
  // The commands the agent runs are told where It's folder is too, when it is not the usual place: the `it` command they run must use the same one as this add-on
  if (!process.env.IT_HOME && typeof IT_HOME_AT_SETUP === 'string' && IT_HOME_AT_SETUP) process.env.IT_HOME = IT_HOME_AT_SETUP
  // And where the `it` command is. A Pi that was started from the terminal It was installed in,
  // or that was already open, has a PATH from before It was on it, and its agent's first `it`
  // would not be found. Put last, so that an `it` the person has put on their PATH themselves comes first.
  try {
    const bin = path.join(process.env.IT_HOME || path.join(os.homedir(), '.it'), 'bin')
    const now = process.env.PATH ?? ''
    if (!now.split(path.delimiter).includes(bin)) process.env.PATH = now ? `${now}${path.delimiter}${bin}` : bin
  } catch {}
  let connector = null // { socket | port, token }, read from the connector's own file
  let lookedAt = 0
  let ctx = null // Pi's handle on this conversation, from when it starts until it is shut down
  let timer = null
  let checking = false // a check is under way, so the next one waits its turn
  let running = false // the agent is working
  let session = null // this conversation's id
  // When this window came to the conversation it is in, by a clock that only goes forward and by the
  // clock of the day, and the run of It's own that this Pi is, where It started it. The connector
  // goes by them to tell a window that had the conversation open all along from one that came to it
  // while a run of It's own went on there.
  let entered = null
  const there = () => (entered ? { ms: Math.round(performance.now() - entered.on), at: entered.at, run: process.env.IT_RUN ?? '' } : undefined)
  let file = null // the file Pi keeps this conversation in, which is how the same conversation is known under a new id
  let sent = [] // clicks given to Pi, which has not yet shown them in the conversation
  let quiet = 0 // how many checks in a row Pi has been idle with those still not shown
  let retryAt = 0 // after a message was lost, nothing is handed over before this time
  let retryWait = 0
  let ring = null // the request the connector holds open now: which conversation it is about ('' for none), and how to hang up
  let unheld = 0 // how many of those in a row were not held and answered
  let ringMs = RING_FIRST_MS // how long the next is to be held open
  let rung = 0 // how many of those were answered since the last tick of the timer

  function find() {
    if (Date.now() - lookedAt < (connector ? 30000 : 3000)) return connector
    lookedAt = Date.now()
    connector = null
    try {
      const home = process.env.IT_HOME || (typeof IT_HOME_AT_SETUP === 'string' && IT_HOME_AT_SETUP ? IT_HOME_AT_SETUP : path.join(os.homedir(), '.it'))
      const c = JSON.parse(readFileSync(path.join(home, 'connector.json'), 'utf8'))
      // Only a token and a port number are taken from the file. The socket is always the one in
      // that same folder, whatever the file says, so nothing in it can point anywhere else.
      const socket = typeof c.socket === 'string' && c.socket ? path.join(home, 'connector.sock') : null
      const port = Number.isInteger(c.port) && c.port > 0 && c.port < 65536 ? c.port : null
      if (typeof c.token === 'string' && /^[0-9a-f]{16,128}$/.test(c.token) && (socket || port)) connector = { socket, port, token: c.token }
    } catch {}
    return connector
  }

  /**
   * Asks the connector one thing. The answer, or null if there was none to be believed: none at
   * all, one that took too long or was too long, or one over a port that was not sealed with the
   * token. This never throws.
   */
  const addon = () => ({
    api: 1,
    version: ADDON_VERSION,
    delivery: typeof pi.sendUserMessage === 'function' && typeof ctx?.sessionManager?.getSessionId === 'function',
    idle: true,
    missing: [...(typeof pi.sendUserMessage === 'function' ? [] : ['submit']), ...(typeof ctx?.sessionManager?.getSessionId === 'function' ? [] : ['session'])],
  })
  async function ask(route, body, held) {
    if (route === '/session' || route.startsWith('/clicks?')) body = { ...body, instance: INSTANCE, addon: addon(), there: there() }
    else if (route === '/ring') body = { ...body, instance: INSTANCE, addon: addon() }

    const c = find()
    if (!c) return null
    const text = body === undefined ? undefined : JSON.stringify(body)
    const method = text ? 'POST' : 'GET'
    // Over the socket, which only this user can open, the token is shown. Over a port it never
    // is: the request and the answer are each sealed with it, so a program that took the
    // connector's port after a crash learns nothing, and nothing it answers is believed.
    const nonce = randomBytes(16).toString('hex')
    const proof = c.socket ? { 'x-it-token': c.token } : { 'x-it-nonce': nonce, 'x-it-mac': seal(c.token, nonce, `${method}\n${route}\n${text ?? ''}`) }
    const got = await exchange(c, method, route, { ...proof, 'content-type': 'application/json' }, text, held)
    // No answer, or an answer that says the word is wrong: the connector restarted, so its file is read again
    if (!got || got.status === 401) lookedAt = 0
    if (got?.status !== 200) return null
    if (!c.socket && got.headers['x-it-mac'] !== seal(c.token, nonce, `200\n${got.text}`)) return null
    try {
      return JSON.parse(got.text)
    } catch {
      return null
    }
  }

  /** The agent has these now. The connector is told, and told again on a later check if that fails. */
  function gave(clicks) {
    for (const c of clicks) shared.given.add(c.id)
    if (shared.given.size > 2000) for (const id of [...shared.given].slice(0, 1000)) shared.given.delete(id)
    retryWait = 0
    retryAt = 0
    void ask('/ack', acked(clicks))
  }
  // Each click is said to be with the agent by the receipt the connector offered it with: it
  // takes a click anew each time it holds it, and a word of an earlier taking, come late, is
  // then not taken for a word of a later one. A connector from before receipts offers none.
  const acked = (clicks) => ({ ids: clicks.map((c) => c.id), receipts: clicks.map((c) => (typeof c.receipt === 'string' ? c.receipt : null)) })

  /**
   * Pi takes a message without saying whether it got in, so the proof is the conversation
   * itself: a click counts as handed over only once a message from the user that carries its
   * text has appeared there.
   */
  function saw(event) {
    if (!sent.length || event?.message?.role !== 'user') return
    const text = words(event.message)
    const landed = sent.filter((c) => text.includes(c.text))
    if (!landed.length) return
    sent = sent.filter((c) => !landed.includes(c))
    gave(landed)
  }

  /** Notices when a message Pi was given never reached the conversation, so it can be given again. */
  function settle() {
    if (!sent.length) return
    // While Pi is working, or still has the message queued, it is on its way and there is nothing to decide
    if (!ctx.isIdle() || ctx.hasPendingMessages()) {
      quiet = 0
      return
    }
    quiet += 1
    if (quiet < LOST_AFTER) return
    // Pi refused it (no model, or no key for one), or the user stopped the turn that was to
    // carry it. The clicks were never reported as handed over, so the connector still offers
    // them. They are tried again, less and less often, so that a refusal Pi shows the user is
    // not shown every few seconds.
    sent = []
    quiet = 0
    retryWait = Math.min(retryWait ? retryWait * 2 : 5000, 60000)
    retryAt = Date.now() + retryWait
  }

  /**
   * Whether a click could be handed to Pi now, or will be once what Pi is doing has finished.
   * While it could not, only the loaded host is reported. Asking for clicks tells the connector that this
   * conversation is listening, and it then sets the conversation's clicks aside for this
   * add-on, where nothing else (`it wait`, for one) can have them.
   */
  function open() {
    // A click is on its way into the conversation, and stays this add-on's to report
    if (sent.length) return true
    // After a message was lost, nothing is handed over for a while
    if (Date.now() < retryAt) return false
    // Working: the click is queued as steering, or waits a moment for Pi to finish what it is busy with
    if (!ctx.isIdle()) return true
    // A one-shot run (pi -p, pi --mode json) ends when its agent stops, so a turn started now
    // would be cut off. The click stays with the connector for whoever listens next.
    if (ctx.mode === 'print' || ctx.mode === 'json') return false
    // With no model chosen Pi would refuse the message
    return Boolean(ctx.model)
  }

  function handOver(clicks) {
    // Pi may have changed while the connector was answering
    if (!clicks.length || !open()) return
    if (ctx.isIdle()) {
      // The message that starts a turn is still on its way in; a second one now would collide with it
      if (sent.length) return
    } else if (!running) {
      // Pi is busy with something that is not the agent (shortening its history, for one) and
      // would refuse a message now
      return
    }
    sent.push(...clicks)
    quiet = 0
    try {
      pi.sendUserMessage(textOf(clicks), { deliverAs: 'steer' })
    } catch {
      // Pi did not take it. Nothing was handed over, so nothing is remembered as handed over.
      sent = sent.filter((c) => !clicks.includes(c))
    }
  }

  /** What a request that is held open is about: this conversation or none, and what this add-on says of itself with it. */
  const about = (id) => `${id} ${JSON.stringify(addon())}`

  /**
   * Has the connector hold a request open until it has something for this conversation, or
   * where no id is given for as long as Pi is open. It tells the connector what asking every
   * second does: that Pi is open, and that this conversation is listening. One that is not
   * answered, or that the connector will not hold, is not asked for again before the connector
   * has answered an ordinary question.
   */
  function hold(id) {
    drop()
    if (unheld >= RINGS_FAILED_MOST) return
    const mine = { about: about(id), ms: ringMs, stop: () => {} }
    ring = mine
    void ask('/ring', { harness: HARNESS, wait: ringMs, talks: id ? [{ session: id, there: there() }] : [] }, mine)
      .then((got) => {
        if (ring !== mine) return
        ring = null
        const there = got?.ok === true && Array.isArray(got.rang)
        unheld = there ? 0 : unheld + 1
        // One that was answered at once shows nothing of an answer that comes late
        if (!there) ringMs = RING_FIRST_MS
        else if (!got.rang.length) ringMs = RING_MS
        if (!there || ++rung > RUNG_MOST) return
        if (got.rang.length || mine.about !== about(id)) void check()
        else hold(id)
      })
      // Pi has replaced this conversation, and what this copy of the add-on holds of it is of no use any more
      .catch(() => {})
  }
  /** Hangs up on the request that is held open, which is about something that is not so any more. */
  function drop() {
    const was = ring
    ring = null
    was?.stop()
  }

  /**
   * Hangs up where another connector has taken the place of the one that holds the request, as
   * its file then says: that one may not know it yet, or be stopped where it stands, and the new
   * one takes a conversation it has not heard from within seconds to be closed.
   */
  function follow() {
    const was = connector
    if (!ring || !was) return
    lookedAt = 0
    if (!find()) connector = was
    if (connector.token !== was.token) drop()
  }

  /** Tells the connector that Pi is open, while there is no conversation a click could be handed to. */
  async function here() {
    if (ring?.about === about('')) return
    drop()
    const got = await ask('/addon', { harness: HARNESS, instance: INSTANCE, addon: addon() })
    if (ctx && got?.ring === true) hold('')
  }

  /** `second`: that a second has gone by, as the timer says, by which it is told whether Pi lost a message. */
  async function check(second) {
    if (!ctx || checking) return
    checking = true
    try {
      follow()
      if (!addon().delivery) {
        await here()
        return
      }
      const id = ctx.sessionManager.getSessionId()
      const kept = ctx.sessionManager.getSessionFile?.() ?? null
      // The same conversation under a new id: Pi still keeps it in the same file. Pages made
      // under the old id follow it to the new one. An id that changes together with the file
      // is a different conversation, and the pages of the one that was here stay its own.
      if (session && id !== session && file && kept === file) shared.moves.push({ was: session, now: id })
      session = id
      file = kept
      named(id)
      if (second) settle()
      if (!open()) {
        await here()
        return
      }
      // The connector is told of each change of id, in the order they happened. One is
      // forgotten only once the connector has taken it, so it is told on a later check if not
      // now, and an id that changes again meanwhile takes nothing away from the one before.
      while (shared.moves.length) {
        const move = shared.moves[0]
        if (!(await ask('/session', { harness: HARNESS, session: move.now, was: move.was }))) return
        if (shared.moves[0] === move) shared.moves.shift()
      }
      // The connector had nothing for this conversation, and says so the moment it has
      if (ring?.about === about(id)) return
      drop()
      const got = await ask(`/clicks?harness=${HARNESS}&session=${encodeURIComponent(id)}&receipts=1`)
      // Pi may have shut this conversation down while the connector was answering, or gone to
      // another one: what was asked for the first is not handed to the second
      if (!ctx || !got || !Array.isArray(got.clicks) || ctx.sessionManager.getSessionId() !== id) return
      const clicks = got.clicks.filter((c) => c && typeof c.id === 'string' && c.id && typeof c.text === 'string' && c.text)
      const again = clicks.filter((c) => shared.given.has(c.id))
      // Offered something the agent already has: the earlier report of it was lost, so it is sent again
      if (again.length) void ask('/ack', acked(again))
      // Only what the connector offers this very moment is handed over. A click it has stopped
      // offering may have gone to someone else.
      handOver(clicks.filter((c) => !shared.given.has(c.id) && !sent.some((s) => s.id === c.id)))
      // Whatever is offered is asked for again every second, until it is with the agent or gone
      if (got.ring === true && !got.clicks.length) hold(id)
    } catch {
      // Pi has replaced this conversation, and this copy of the add-on with it
    } finally {
      checking = false
    }
  }

  // The commands the agent runs are told that this add-on runs in their conversation, by its id,
  // which Pi passes on to them beside its own PI_SESSION_ID. A conversation that was open before
  // the add-on was installed names none, and It then knows it is open without the add-on: a click
  // on its pages waits for /reload, where reopening it would start a second copy beside it.
  function named(id) {
    try {
      if (typeof id === 'string' && id) process.env.IT_PI_SESSION = id
      else delete process.env.IT_PI_SESSION
    } catch {}
  }

  function stop() {
    if (timer) clearInterval(timer)
    timer = null
    ctx = null
    drop()
  }

  // Pi asks add-ons not to start timers until a conversation has started, because it also
  // loads them for commands that have no conversation (pi list, pi install).
  pi.on('session_start', (_event, context) => {
    // It started this Pi only to ask which models it has: nobody is in it, and nothing is to come back to it
    if (process.env.IT_ONLY_ASKED) return
    stop()
    ctx = context
    running = false
    entered = { on: performance.now(), at: Date.now() }
    // Whatever conversation was in this window before (/new, /resume and /fork each put another
    // one in its place) still exists and can be opened again. Its pages stay its own: the
    // connector is not told that it became this one, and a click on one of its pages waits
    // until that conversation is open again.
    try {
      session = ctx.sessionManager.getSessionId()
      file = ctx.sessionManager.getSessionFile?.() ?? null
      named(session)
    } catch {}
    timer = setInterval(() => {
      rung = 0
      void check(true)
    }, 1000)
    // The timer alone must never keep Pi from exiting
    timer.unref?.()
    void check()
  })
  // Said among the guidelines Pi gives its agent, once, as a turn is about to begin. A Pi from
  // before it gave an add-on those has nothing to add to, and is left as it is.
  pi.on('before_agent_start', (event) => {
    const guidelines = event?.systemPromptOptions?.promptGuidelines
    if (Array.isArray(guidelines) && !guidelines.includes(WHEN)) guidelines.push(WHEN)
  })
  pi.on('session_shutdown', () => {
    // Clicks given to Pi and not yet shown in the conversation were never reported as handed
    // over, so the connector offers them again to whoever listens next.
    stop()
    named(null)
  })
  pi.on('agent_start', () => {
    running = true
  })
  pi.on('agent_end', () => {
    running = false
  })
  pi.on('message_start', (event) => {
    saw(event)
  })
  pi.on('message_end', (event) => {
    saw(event)
  })
}
