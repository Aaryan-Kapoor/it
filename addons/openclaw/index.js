// Copyright (c) 2026 Aaryan Kapoor. Part of It, which is source-available under the Sustainable Use License 1.0 (SUL-1.0).
// The terms are in LICENSE.md beside this add-on.
//
// The It add-on for OpenClaw. It runs inside the OpenClaw gateway and brings the user's clicks
// on pages a conversation made into that conversation:
//   - conversation idle  -> a turn starts with the click
//   - turn running       -> OpenClaw's own queue decides, as it does for any message that
//                           arrives mid-turn. Unless the user changed it, the click waits in
//                           line behind the running turn, and starts a turn when that one ends.
//
// Both go through one call, `api.runtime.channel.inbound.dispatch`, which is how a message from
// any channel enters a conversation. The agent's answer goes where that conversation's answers
// already go (the Telegram chat, the Slack thread), because the click is handed over with the
// address OpenClaw has on record for the conversation and with nothing else about where it
// came from, so that record is left as it was.
//
// One gateway holds many conversations. Commands the agent runs are told which conversation
// they are in through OpenClaw's `resolve_exec_env` hook, and each conversation seen there is
// asked about from then on. Once there is nothing for them, the connector is had to hold one
// request open for them all that is answered when there is (`/ring`), and those it names are
// asked about then. A connector from before it could do that is asked about each once a second.
// Ownership, retries and receipts live in the connector.
//
// OpenClaw names a conversation by a key that /new and /reset do not change, so the connector
// is never told that an id has changed.
import { createHash, createHmac, randomBytes } from 'node:crypto'
import net from 'node:net'
import { connectorInfo, homeAtSetup, loadSessions, saveSessions } from './home.js'

const ADDON_VERSION = 'IT_ADDON_BUILD'
const INSTANCE = randomBytes(12).toString('hex')
const HARNESS = 'openclaw'
const EVERY_MS = 1000 // the connector stops counting a conversation as listening after 5 seconds
const ANSWER_MS = 1500 // how long the connector may stay silent before it is given up on
const DEADLINE_MS = 3000 // how long one question may take from start to finish, however its answer arrives
const RING_MS = 25_000 // how long the connector is asked to hold a request open while it has nothing for the conversations asked about
const RING_FIRST_MS = 2000 // and how long the first time, and after one that was not answered: only once that is seen to work is one held for longer
const RINGS_FAILED_MOST = 3 // how many of those in a row may fail: past that this add-on asks every second for as long as the app runs
const RUNG_MOST = 10 // how many times in one second such a request may be answered and asked anew: past that the next check does it
const MOST_BYTES = 256 * 1024 // an answer longer than this is not read to its end, and counts as no answer
const QUIET_MS = 30 * 24 * 60 * 60 * 1000 // a conversation that has run no command for this long is not asked about any more: a month, which is as long as a click waits for anyone. A gateway is always there, and a page left up for a week is still answered
const MOST = 40 // how many conversations are asked about at once, which is as many as the connector watches
const AGAIN_MS = [5_000, 15_000] // how long to wait before trying a refused click again
const REFUSALS = 3 // after this many refusals in a row a conversation is not asked about for a while
const LEFT_ALONE_MS = [60 * 1000, 10 * 60 * 1000] // how long that while is: a minute the first time, which is as long as a gateway takes to restart, and ten minutes each time after. A command it runs in that time does not start the asking again, and when the time is up it is asked about again by itself
const HANDING_MS = 10 * 60 * 1000 // how long OpenClaw is given to say that the agent has a click
const SAVE_MS = 10 * 60 * 1000 // how often the list of conversations is written down when only times have changed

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

/**
 * Asks the connector one thing. Null when there was no answer to be believed: none at all, one
 * that took too long or was too long, or one over a port that was not sealed with the token.
 */
async function ask(c, route, body, held) {
  const text = body === undefined ? undefined : JSON.stringify(body)
  const method = text ? 'POST' : 'GET'
  // Over the socket, which only this user can open, the token is shown. Over a port it never
  // is: the request and the answer are each sealed with it, so a program that took the
  // connector's port after a crash learns nothing, and nothing it answers is believed.
  const nonce = randomBytes(16).toString('hex')
  const proof = c.socket ? { 'x-it-token': c.token } : { 'x-it-nonce': nonce, 'x-it-mac': seal(c.token, nonce, `${method}\n${route}\n${text ?? ''}`) }
  const got = await exchange(c, method, route, { ...proof, 'content-type': 'application/json' }, text, held)
  if (!got) return null
  if (!c.socket && got.status === 200 && got.headers['x-it-mac'] !== seal(c.token, nonce, `200\n${got.text}`)) return null
  let json = null
  try {
    json = JSON.parse(got.text)
  } catch {}
  return { status: got.status, json }
}

/**
 * A conversation as it is named in OpenClaw's log: a few letters made from its key, the same
 * few the connector's own log names it by. The key itself can hold a telephone number or the
 * name of a chat, and is never written down.
 */
const short = (key) => createHash('sha256').update(key).digest('hex').slice(0, 8)

/** OpenClaw's keys look like `agent:<agent>:<the rest>`. */
const agentOf = (key) => /^agent:([^:]+):/.exec(key)?.[1]

/**
 * Whether a key is that of a helper the agent started (a subagent) or of a scheduled run. Each
 * of those is taken to work under a key of its own, with a part that says what it is, as in
 * `agent:main:subagent:<id>` and `agent:main:cron:<job>`. Nobody is in such a conversation, and
 * a subagent's is over when its task is done, so a click must never start a turn there. This
 * add-on is not told which conversation started a subagent, so a page one makes belongs to no
 * conversation at all, and its clicks wait where the person can see them.
 *
 * These shapes of key have not been checked against a running OpenClaw. A key wrongly taken
 * for one of them costs a conversation its clicks, which then wait on the page. A key wrongly
 * let through would let a click start a turn where nobody is, which is the worse of the two.
 */
const unattended = (key) =>
  key
    .toLowerCase()
    .split(':')
    .some((part) => part === 'subagent' || part === 'cron')

/**
 * The working copy of this add-on: what it knows of the conversations, and what it does about
 * them. There is one for a gateway, made by the load that has the running gateway behind it.
 */
function make(api) {
  /**
   * Conversations to ask about: key -> { agent, seen, handing, tries, notBefore, leftUntil, lefts, quiet }. `handing` is
   * null, or says since when a click has been on its way to the agent, how to stop waiting for it,
   * and whether OpenClaw has said that it took the message. `quiet` says that the connector had
   * nothing for it when it was last asked, and can say when it has.
   */
  const sessions = new Map()
  const given = new Set() // clicks the agent already has, which must never be handed over a second time
  let connector = null // { socket | port, token }, read from the connector's own file
  let lookedAt = 0
  let timer
  let checking = false
  let owed = false // the connector has said meanwhile that there is something, so another check follows that one
  let ring = null // the request the connector holds open now: what it is about, and how to hang up
  let unheld = 0 // how many of those in a row were not held and answered
  let ringMs = RING_FIRST_MS // how long the next is to be held open
  let rung = 0 // how many of those were answered since the last tick of the timer
  let unsaved = false // a conversation was added or dropped since the list was last written down
  let moved = false // only times have changed
  let savedAt = 0

  const say = (line) => {
    try {
      api.logger?.warn?.(`It: ${line}`)
    } catch {}
  }

  /** The parts of OpenClaw this add-on needs. Without all of them it does nothing at all. */
  function host() {
    try {
      const rt = api.runtime
      if (typeof rt?.channel?.inbound?.dispatch !== 'function') return null
      if (typeof rt?.agent?.session?.getSessionEntry !== 'function' || typeof rt?.config?.current !== 'function') return null
      return rt
    } catch {
      return null
    }
  }

  function find() {
    if (Date.now() - lookedAt < (connector ? 30_000 : 3000)) return connector
    lookedAt = Date.now()
    connector = connectorInfo()
    return connector
  }

  const addon = () => ({
    api: 1,
    version: ADDON_VERSION,
    delivery: host() !== null,
    idle: true,
    missing: [
      ...(typeof api.runtime?.channel?.inbound?.dispatch === 'function' ? [] : ['dispatch']),
      ...(typeof api.runtime?.agent?.session?.getSessionEntry === 'function' ? [] : ['session']),
      ...(typeof api.runtime?.config?.current === 'function' ? [] : ['settings']),
    ],
  })
  async function tell(route, body, held) {
    if (route === '/session' || route === '/ring' || route.startsWith('/clicks?')) body = { ...body, instance: INSTANCE, addon: addon() }

    const c = find()
    if (!c) return null
    const answer = await ask(c, route, body, held)
    // No answer, or an answer that says the word is wrong: the connector restarted, so its file is read again
    if (!answer || answer.status === 401) lookedAt = 0
    return answer?.status === 200 ? answer.json : null
  }

  function learn(key, agent, seen) {
    const known = sessions.get(key)
    if (known) {
      known.agent = agent
      if (seen > known.seen) {
        known.seen = seen
        moved = true
      }
      return
    }
    sessions.set(key, { agent, seen, handing: null, tries: 0, notBefore: 0, leftUntil: 0, lefts: 0, quiet: false })
    unsaved = true
    // Past the most the connector watches, the conversation that has been quiet longest gives way
    while (sessions.size > MOST) {
      const [oldest] = [...sessions].filter(([, s]) => !s.handing).sort((a, b) => a[1].seen - b[1].seen)[0] ?? []
      if (oldest === undefined) break
      sessions.delete(oldest)
    }
  }

  function save() {
    saveSessions([...sessions].map(([key, s]) => [key, s.agent, s.seen]))
    unsaved = false
    moved = false
    savedAt = Date.now()
  }

  /** The agent has these now. The connector is told, and told again on a later check if that fails. */
  function gave(clicks) {
    for (const c of clicks) given.add(c.id)
    if (given.size > 2000) for (const id of [...given].slice(0, 1000)) given.delete(id)
    void tell('/ack', acked(clicks))
  }
  // Each click is said to be with the agent by the receipt the connector offered it with: it
  // takes a click anew each time it holds it, and a word of an earlier taking, come late, is
  // then not taken for a word of a later one. A connector from before receipts offers none.
  const acked = (clicks) => ({ ids: clicks.map((c) => c.id), receipts: clicks.map((c) => (typeof c.receipt === 'string' ? c.receipt : null)) })

  /**
   * Puts clicks into the conversation, in the connector's own words. Null when the conversation
   * is gone: a click must never start a conversation of its own.
   */
  function deliver(rt, key, s, clicks, started) {
    const entry = rt.agent.session.getSessionEntry({ agentId: s.agent, sessionKey: key })
    if (!entry) return null
    // Where this conversation's answers go, as OpenClaw has it on record. A conversation held
    // in OpenClaw's own window has no such address, and its answer appears in that window.
    const to = entry.delivery?.kind === 'external' ? entry.delivery.context : null
    const address =
      to && typeof to.channel === 'string' && to.channel && typeof to.to === 'string' && to.to
        ? {
            OriginatingChannel: to.channel,
            OriginatingTo: to.to,
            ...(to.accountId ? { AccountId: to.accountId } : {}),
            ...(to.threadId !== undefined && to.threadId !== null ? { MessageThreadId: to.threadId } : {}),
          }
        : {}
    // One wording, made by the connector, which names each click so a repeat can be told apart
    const text = clicks.map((c) => c.text).join('\n')
    return rt.channel.inbound.dispatch({
      cfg: rt.config.current(),
      channel: 'it',
      route: { agentId: s.agent, sessionKey: key },
      ctxPayload: {
        Body: text,
        RawBody: text,
        BodyForAgent: text,
        // A click is never a command to OpenClaw, even if a page's text begins with a slash
        CommandAuthorized: false,
        CommandInterpretationSuppressed: true,
        SessionKey: key,
        AgentId: s.agent,
        // Who brought this message, and a name for it. OpenClaw needs both of any message it is
        // to put into a turn that is already running: without them it fails there, and the
        // click has to be tried again. The name is made from the first click's own id and from
        // how often this hand-over has been tried, so that a second try is a second message to
        // OpenClaw and is never taken for one it has had. Neither says where an answer goes.
        Provider: 'it',
        Surface: 'it',
        MessageSid: `it-${clicks[0].id}-${s.tries}`,
        ...address,
      },
      record: { createIfMissing: false },
      // Only answers that have no address reach here. They are already in the conversation,
      // where the user reads them, so there is nothing to send and nothing is sent.
      delivery: { deliver: async () => ({ visibleReplySent: false }), onError: () => {} },
      replyOptions: { onAgentRunStart: started },
    })
  }

  function handOver(rt, key, s, clicks) {
    // 'open' while OpenClaw has not said what became of the click, 'unsure' once this add-on has
    // stopped waiting to hear, and 'done' when there is nothing more to learn
    let state = 'open'
    const accepted = () => {
      if (state === 'unsure') {
        // OpenClaw started the agent's turn after this add-on had stopped waiting for it. The
        // agent has the click all the same, so it is remembered and reported, and not given again.
        state = 'done'
        if (!s.handing) {
          s.tries = 0
          s.notBefore = 0
          s.lefts = 0
        }
        gave(clicks)
        return
      }
      if (state !== 'open') return
      state = 'done'
      s.handing = null
      s.tries = 0
      s.notBefore = 0
      s.lefts = 0
      s.seen = Date.now()
      moved = true
      gave(clicks)
    }
    // `kind` is one of a few fixed words, and is all the log is told of why. What OpenClaw
    // itself said, in an error or in its answer, can repeat what a page or a person sent.
    const refused = (kind) => {
      if (state !== 'open') return
      state = 'unsure'
      s.handing = null
      s.tries++
      if (s.tries >= REFUSALS) {
        // A conversation that takes nothing is left alone for a while. Asking about it would
        // keep its clicks set aside for this add-on, where nothing else can have them: once the
        // asking has stopped, the connector lets them wait where the person can see them. It
        // is not forgotten. What stood in the way may be over in a moment (a gateway that is
        // restarting takes no work), so when the while is up it is asked about again by
        // itself, and its click is tried again, with nobody having to say anything to it.
        s.tries = 0
        s.leftUntil = Date.now() + LEFT_ALONE_MS[Math.min(s.lefts, LEFT_ALONE_MS.length - 1)]
        s.lefts++
        say(`a click could not be given to a conversation (${short(key)}), ${REFUSALS} times in a row, and waits: ${kind}`)
        return
      }
      s.notBefore = Date.now() + AGAIN_MS[Math.min(s.tries - 1, AGAIN_MS.length - 1)]
      say(`a click could not be given to a conversation (${short(key)}) and will be tried again: ${kind}`)
    }
    const gone = () => {
      state = 'done'
      s.handing = null
      // Nothing is asked about it any more, so the connector lets its clicks wait where the user can see them
      sessions.delete(key)
      unsaved = true
    }
    const waiting = { since: Date.now(), taken: false, giveUp: () => refused('no_word') }
    s.handing = waiting
    let turn
    try {
      turn = deliver(rt, key, s, clicks, accepted)
    } catch {
      refused('dispatch_threw')
      return
    }
    if (turn === null) {
      gone()
      return
    }
    // The agent has the click once OpenClaw says its turn has started, and that is the only
    // thing taken as proof. What OpenClaw answers to the call itself says less than it seems.
    // Run against a real gateway: where the conversation is idle, the turn starts and the call
    // answers when the turn is over. Where the conversation is busy, the call answers at once
    // that the message was dispatched, and no turn has started: OpenClaw either puts the
    // message into the running turn, and says so, or keeps it in line behind that turn and
    // starts a turn with it when that one ends. So an answer that the message was taken, with
    // no turn yet, is not a refusal. The click is on its
    // way, nothing more is handed to this conversation until its turn starts, and it is given up
    // on, and tried again, only if OpenClaw says nothing of a turn for as long as HANDING_MS.
    // Were it tried again sooner, the agent would be sent the same click once for each try.
    // A message OpenClaw took is in line behind a turn that may itself run for longer than
    // that, so for one of those the time is counted from the last command the conversation
    // ran: while its agent goes on running them, the turn in front is still at work (see `check`).
    Promise.resolve(turn).then(
      (result) => {
        if (result?.dispatched === false) return refused('not_taken')
        // Put into the turn that is running, which is what OpenClaw does with a message for a
        // conversation busy with a turn of the same kind: the agent reads it at its next step.
        // OpenClaw starts no turn for it, and so never says that one started. Its own word that
        // the message was steered into the running turn is the proof here. Left waiting for a
        // start that never comes, the conversation would be handed nothing more for ten minutes.
        if (result?.dispatchResult?.deferredToActiveRun === 'steer') accepted()
        else if (state === 'open') waiting.taken = true
      },
      () => refused('dispatch_failed'),
    )
  }

  async function checkOne(rt, key, s) {
    const got = await tell(`/clicks?harness=${HARNESS}&session=${encodeURIComponent(key)}&receipts=1`)
    // The conversation may have been dropped, or dropped and seen again, while the connector was answering
    if (!got || !Array.isArray(got.clicks) || sessions.get(key) !== s) return
    // Whatever is offered is asked about again every second, until it is with the agent or gone
    s.quiet = got.ring === true && unheld < RINGS_FAILED_MOST && !got.clicks.length
    const clicks = got.clicks.filter((c) => c && typeof c.id === 'string' && typeof c.text === 'string' && c.text)
    const again = clicks.filter((c) => given.has(c.id))
    // Offered something the agent already has: the earlier report of it was lost, so it is sent again
    if (again.length) void tell('/ack', acked(again))
    const fresh = clicks.filter((c) => !given.has(c.id))
    if (fresh.length && !s.handing && Date.now() >= s.notBefore) handOver(rt, key, s, fresh)
  }

  /**
   * Has the connector hold one request open until it has something for one of these
   * conversations, or where there are none for as long as the gateway is there. It tells the
   * connector what asking every second does: that OpenClaw is open, and that each of them is
   * listening. A request that is held open already is left open while it is about the same, and
   * hung up on once it is not. One that is not answered, or that the connector will not hold,
   * is not asked for again before the connector has answered an ordinary question.
   */
  function hold(some) {
    const about = JSON.stringify([some.map(([key]) => key).sort(), addon()])
    if (ring?.about === about) return
    drop()
    const mine = { about, ms: ringMs, stop: () => {} }
    ring = mine
    void tell('/ring', { harness: HARNESS, wait: ringMs, talks: some.map(([key]) => ({ session: key })) }, mine).then((got) => {
      if (ring !== mine) return
      ring = null
      const there = got?.ok === true && Array.isArray(got.rang)
      unheld = there ? 0 : unheld + 1
      // One that was answered at once shows nothing of an answer that comes late
      if (!there) ringMs = RING_FIRST_MS
      else if (!got.rang.length) ringMs = RING_MS
      for (const [key, s] of some) if (!there || got.rang.includes(key)) s.quiet = false
      if (!there || ++rung > RUNG_MOST) return
      owed = true
      check().catch(() => {})
    })
  }
  /** Hangs up on the request that is held open. */
  function drop() {
    const was = ring
    ring = null
    was?.stop()
  }

  /**
   * Hangs up where another connector has taken the place of the one that holds the request, as
   * its file then says: that one may not know it yet, or be stopped where it stands, and hands
   * over nothing of what the new one has.
   */
  function follow() {
    const now = ring && connector ? connectorInfo() : null
    if (!now || now.token === connector.token) return
    connector = now
    lookedAt = Date.now()
    drop()
    for (const s of sessions.values()) s.quiet = false
  }

  async function check() {
    if (checking) return
    checking = true
    try {
      follow()
      do {
        owed = false
        await look()
      } while (owed)
    } finally {
      checking = false
    }
  }

  async function look() {
    const now = Date.now()
    // OpenClaw has had long enough to say what became of a click. From here on it counts as
    // refused: the conversation is treated like any other again, and the click is tried again.
    // One that OpenClaw took waits behind a running turn, and is given that long from the
    // conversation's last command: tried again while the turn was still at work, it would
    // be a second message in line behind it, and the agent would be given the click twice.
    for (const s of sessions.values())
      if (s.handing && now - (s.handing.taken ? Math.max(s.handing.since, s.seen) : s.handing.since) > HANDING_MS) s.handing.giveUp()
    for (const [key, s] of sessions) {
      if (s.handing || now - s.seen <= QUIET_MS) continue
      sessions.delete(key)
      unsaved = true
    }
    if (unsaved || (moved && now - savedAt > SAVE_MS)) save()
    // Asking tells the connector that someone is listening, so nothing is asked unless a click could be handed over
    const rt = host()
    // One that is being left alone is not asked about until its while is up
    const eligible = rt ? [...sessions].filter(([, s]) => now >= s.leftUntil) : []
    await Promise.all(eligible.filter(([, s]) => !s.quiet).map(([key, s]) => checkOne(rt, key, s).catch(() => {})))
    const quiet = eligible.filter(([key, s]) => s.quiet && sessions.get(key) === s && now >= s.leftUntil)
    // Where there is none to ask about, that the gateway is there is still said
    const holds = eligible.length
      ? quiet.length > 0
      : ring !== null || (await tell('/addon', { harness: HARNESS, instance: INSTANCE, addon: addon() }))?.ring === true
    if (holds && timer && unheld < RINGS_FAILED_MOST) hold(quiet)
    else drop()
  }

  // Every shell command the agent runs is told which conversation it belongs to. That is how a
  // page comes to belong to a conversation, and how this add-on learns which ones to ask about.
  const execEnv = (event, ctx) => {
    const key = event?.sessionKey ?? ctx?.sessionKey
    // The connector cuts a longer id short, and the two sides would then disagree about it
    if (typeof key !== 'string' || !key || key.length > 200) return undefined
    // A subagent's commands, and a scheduled run's, are told nothing: see `unattended`
    if (unattended(key)) return undefined
    const agent = typeof ctx?.agentId === 'string' && ctx.agentId ? ctx.agentId : agentOf(key)
    if (!agent) return undefined
    // Its commands are always told which conversation they are in. One that is being left alone
    // after refusing is not asked about any sooner for running one.
    learn(key, agent, Date.now())
    // The commands the agent runs are told where It's folder is too, when it is not the usual place: the `it` command they run must use the same one as this add-on
    const elsewhere = homeAtSetup()
    return { IT_HARNESS: HARNESS, IT_SESSION: key, ...(elsewhere ? { IT_HOME: elsewhere } : {}) }
  }

  const service = {
    id: 'it-clicks',
    start() {
      clearInterval(timer)
      const now = Date.now()
      let already = unsaved
      for (const [key, agent, seen] of loadSessions()) {
        // What the file holds is held to what is asked of a key OpenClaw gives: a subagent's or
        // a scheduled run's is not taken, and is left out of the file when it is next written
        if (unattended(key)) already = true
        else if (now - seen <= QUIET_MS && seen <= now) learn(key, agent, seen)
      }
      // What was just read is what is written down already
      unsaved = already
      timer = setInterval(() => {
        rung = 0
        void check().catch(() => {})
      }, EVERY_MS)
      timer.unref?.()
    },
    stop() {
      clearInterval(timer)
      timer = undefined
      drop()
      if (unsaved || moved) save()
    },
  }
  return { execEnv, service }
}

/** Where the one working copy is kept, for every load of this plugin in the same gateway to find. */
const ONE = Symbol.for('it-bridge.openclaw')

/**
 * OpenClaw loads a plugin more than once in one gateway: in full when the gateway starts, and
 * again, afresh, to list what the plugin offers. It then asks the hooks of whichever load it
 * made last, and starts the services of the full one only. So every load registers the hook,
 * and each answers through the one working copy, which the full load makes: were each load to
 * keep its own, the one that is told which conversation a command belongs to would not be the
 * one that asks for that conversation's clicks, and no click would ever arrive.
 */
function register(api) {
  const full = typeof api?.registrationMode !== 'string' || api.registrationMode === 'full'
  if (full) {
    // A gateway that loads its plugins again, in full, has the copy made again: the one before is stopped first
    try {
      globalThis[ONE]?.service.stop()
    } catch {}
    globalThis[ONE] = make(api)
  }
  try {
    api.on('resolve_exec_env', (event, ctx) => globalThis[ONE]?.execEnv(event, ctx))
  } catch {}
  if (full) api.registerService(globalThis[ONE].service)
}

export default {
  id: 'it-bridge',
  name: 'It',
  description: 'Brings what the user does on It pages into the OpenClaw conversation that made the page.',
  register,
}
