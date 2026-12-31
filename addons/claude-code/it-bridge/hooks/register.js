// Copyright (c) 2026 Aaryan Kapoor. Part of It, which is source-available under the Sustainable Use License 1.0 (SUL-1.0).
// The terms are in LICENSE.md beside this add-on.
//
// The It add-on for Claude Code. It runs inside the session and brings the user's clicks on
// pages this session made into the conversation:
//   - session idle  -> a turn starts with the click
//   - turn running  -> the click is attached to the next tool result (nothing is interrupted),
//                      or starts a turn when this one ends if no tool ran
//
// A click that starts a turn is shown in the conversation as one short line, as the person's
// own message, since it was the person who acted: which page, what was done, and the id by
// which Claude reads the rest with `it action`. Nothing the page sent is put into those words.
//
// It asks the connector on this machine for the clicks. Once there are none, and while no turn
// runs, it has the connector hold one request open that is answered when there are (`/ring`),
// and asks for them then. While a turn runs it asks once a second and holds none open: in Claude
// Code 2.1.287, and in 2.1.354 still, a call left open when a turn ends delays the host's next
// message, by five seconds. So the one that is open as a turn begins is ended there and then. A
// connector from before it could hold one is asked once a second throughout.
// Ownership, retries and receipts live in the connector.
const HARNESS = 'claude-code'
const ADDON_VERSION = 'IT_ADDON_BUILD'
const INSTANCE = Math.random().toString(36).slice(2)
// Claude Code loads a mod only where `$` is written as `$.noun.event(...)` at a call site, and
// refuses the whole module where it is read in any other way, a `typeof` look at one among
// them. So what this Claude Code has of what a click needs (the conversation's id, a way to
// submit a prompt, and a clock) is never looked at: each is called as it is needed. One whose
// last call failed as a call to something that is not there fails, with a TypeError, is noted
// here, and the connector is told that this add-on cannot take clicks. None is taken to be
// missing for good: a TypeError may as well come from inside what was called, once. Each is
// called again in its turn, and is taken off the list as soon as a call to it works.
const lacking = new Set()
/** Whether a call failed as a call to something that is not there fails, rather than for a reason of its own. */
const absent = (err) => err?.name === 'TypeError'
const addon = () => ({ api: 1, version: ADDON_VERSION, delivery: lacking.size === 0, idle: true, missing: [...lacking] })
// A way to submit a prompt cannot be tried without a click to submit, and while it is missing the
// connector is asked for none. So once found missing it is let be for a while and then taken
// off the list, and the next click tries it: after 5 seconds, then 30, 2 minutes, and then every
// 10 minutes for as long as it is missing each time.
const SUBMIT_AGAIN = [5_000, 30_000, 120_000, 600_000]
let submitMisses = 0
let submitAgainAt = 0
// Counted each time this add-on lets go of the clicks it holds. A submission that was under way
// then, and is refused afterwards, does not put its clicks back: the connector may have given
// them elsewhere by then.
let letGo = 0
// The clicks the connector offered in its last answer, which are the ones still this add-on's to
// give. A submission refused after the connector stopped offering one of its clicks, its hold
// on it having run out, puts that one back no more than `letGo` lets it.
let offeredNow = new Set()
// What Claude is told of It as a part of its own instructions, which this add-on adds: when a
// page is the answer. The skill says how, and Claude reads it only once it has decided to use
// It. The same words as every add-on that says them, kept in It's protocol as `WHEN`.
const WHEN =
  'It is set up on this machine: a two-way workspace that you custom-make for the user, on any screen they own. You build the interface the task calls for as a page, what the user does on it comes back to you, and you answer on the page. Whenever the user is to see, use, play, choose, fill in or decide on something, build it there and do not write it into the chat. Load the skill named `it` before the first page. A plain answer to a plain question stays in the chat.'
// What It puts into a conversation to start a turn where the words for the agent can be
// handed over beside the message, and what stands before those words. The same as in It's
// protocol, as `MARK` and `behindMark`.
const MARK = '[It]'
const behindMark = (texts) =>
  `The message "${MARK}" is a mark that It put into this conversation in place of what follows, which the user is not shown here. It is what has just happened on a page of yours, and this turn was started for it: act on it now, as you would had it arrived as a message, and answer on the page.\n${texts.join('\n')}`
// Where It's folder was when this add-on was set up, if not the usual place. Filled in by `it setup`.
const IT_HOME_AT_SETUP = null
let connector = null // { socket | port, token }, read from the connector's own file
let lookedAt = 0
let throughProxy = null // whether Claude Code would send what is asked of a port on this machine through a proxy, once that has been looked at
let running = false // a turn is in progress
let turns = 0 // how many turns of the conversation have begun
let talks = 0 // how many times another conversation has taken this one's place: /clear does not, and anything else that ends one does
let starting = false // a click was submitted as a prompt and taken, and the turn it starts has not begun yet
let startingAt = 0 // when that prompt was taken
let session = null // this conversation's id, which /clear changes
// When this window came to the conversation it is in, by a clock that only goes forward and by the
// clock of the day. The connector goes by it to tell a window that had the conversation open all
// along from one that came to it while a run of It's own went on there. /clear changes nothing of
// it, and /resume does. It is counted from when it was first seen here, and so never too early.
let entered = null
// The run of It's own that this Claude Code is, where It started it: empty in a window
let itsRun = null
const there = () => (entered && itsRun !== null ? { ms: Math.round(performance.now() - entered.on), at: entered.at, run: itsRun } : undefined)
const pending = [] // clicks taken from the connector, not yet handed to Claude
const given = new Set() // clicks Claude already has, which must never be handed over a second time
// The receipt each click was last offered with: the connector takes a click anew each time it
// holds it, under a receipt of that taking, and is told by that receipt that Claude has the
// click. A word of an earlier taking, come late, is then not taken for a word of a later one.
// A connector from before receipts offers none, and is told by the click's id alone.
const receipts = new Map()

/**
 * The person's own folder, found as the `it` command finds it, so that both look for It's folder
 * in the same place. On Windows that is USERPROFILE, whatever a shell has put in HOME, and
 * anywhere else it is HOME. A variable that is set and empty names no folder.
 */
async function ownFolder($) {
  // Each name is written out where it is asked for: Claude Code loads a module only if every
  // variable it reads is named plainly, and refuses the whole module otherwise
  const home = await $.env.get('HOME')
  const profile = await $.env.get('USERPROFILE')
  return ((await $.env.get('OS')) === 'Windows_NT' ? profile || home : home || profile) || ''
}

/** It's folder: the environment's word first, then what setup wrote down, then the usual place. */
async function itFolder($) {
  return (await $.env.get('IT_HOME')) || (typeof IT_HOME_AT_SETUP === 'string' && IT_HOME_AT_SETUP ? IT_HOME_AT_SETUP : `${await ownFolder($)}/.it`)
}

async function find($) {
  if (Date.now() - lookedAt < (connector ? 30000 : 3000)) return connector
  lookedAt = Date.now()
  connector = await noted($)
  return connector
}
/** How to reach the connector, as its file says now. */
async function noted($) {
  const home = await itFolder($)
  try {
    const c = JSON.parse(await $.fs.read(`${home}/connector.json`))
    // Only a token and a port number are taken from the file. The socket is always the one in
    // that same folder, whatever the file says, so nothing in it can point anywhere else.
    const socket = typeof c.socket === 'string' && c.socket ? `${home}/connector.sock` : null
    const port = Number.isInteger(c.port) && c.port > 0 && c.port < 65536 ? c.port : null
    if (typeof c.token === 'string' && /^[0-9a-f]{16,128}$/.test(c.token) && (socket || port)) return { socket, port, token: c.token }
  } catch {}
  return null
}

const hex = (bytes) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
/**
 * The code that proves a message came from someone who knows the token, without the token being
 * sent: HMAC with SHA-256, as the connector makes it. Claude Code gives a module one way of
 * hashing and no way of making a keyed code, so the keyed code is put together here from that
 * hashing, as it is defined: the key fills one block of 64 bytes (hashed first when it is
 * longer), and the message is hashed with that block inside and then outside.
 */
async function seal(token, nonce, what) {
  const enc = new TextEncoder()
  const sha = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const key = enc.encode(token)
  const block = new Uint8Array(64)
  block.set(key.length > 64 ? await sha(key) : key)
  const keyed = (pad, rest) => {
    const all = new Uint8Array(64 + rest.length)
    all.set(block.map((b) => b ^ pad))
    all.set(rest, 64)
    return sha(all)
  }
  return hex(await keyed(0x5c, await keyed(0x36, enc.encode(`${nonce}\n${what}`))))
}

/**
 * Gives up on a call that takes too long, so that nothing here is left open when a turn ends.
 * Timed with Claude Code's own clock: a mod has no timers of its own (no `setTimeout`).
 */
function within($, ms, promise) {
  return new Promise((resolve) => {
    let over = false
    let timer
    const finish = (value) => {
      if (over) return
      over = true
      try {
        timer?.cancel?.()
      } catch {}
      resolve(value)
    }
    try {
      timer = $.clock.after(ms, () => finish(null))
    } catch {
      // No such clock: the call is simply waited for
    }
    promise.then(finish, () => finish(null))
  })
}

/**
 * Whether Claude Code would send what is asked of a port on this machine through a proxy. A
 * module has no connection of its own: all it asks goes through Claude Code, which over a
 * socket uses no proxy, and over a port uses the one the environment names, in any of the six
 * variables below, unless the environment also says that this machine's own address, or every
 * address, is asked directly. So Claude Code 2.1.296 was seen to do. The connector is on this
 * machine. A proxy would be shown which conversation is asked about, once a second, and could
 * give no answer for it, so where there is one, nothing is asked over a port at all: a click
 * waits where the person sees it, and `it wait` takes it. The environment is the one Claude
 * Code was started with, and is looked at once.
 */
async function proxied($) {
  if (throughProxy !== null) return throughProxy
  // Each name is written out where it is asked for: Claude Code loads a module only if every
  // variable it reads is named plainly, and refuses the whole module otherwise
  const named =
    (await $.env.get('HTTP_PROXY')) ||
    (await $.env.get('http_proxy')) ||
    (await $.env.get('HTTPS_PROXY')) ||
    (await $.env.get('https_proxy')) ||
    (await $.env.get('ALL_PROXY')) ||
    (await $.env.get('all_proxy'))
  // Where both lists are there, both must say so: which of the two is believed is Claude Code's own business
  const direct = [await $.env.get('NO_PROXY'), await $.env.get('no_proxy')].filter(Boolean)
  const spared = direct.length > 0 && direct.every((list) => list.split(',').some((entry) => ['127.0.0.1', '*'].includes(entry.trim())))
  throughProxy = Boolean(named) && !spared
  return throughProxy
}

const ask = ($, path, body, ms = 3000) => within($, ms, asking($, path, body))
async function asking($, path, body) {
  if (path === '/session' || path.startsWith('/clicks?')) body = { ...body, instance: INSTANCE, addon: addon(), there: there() }
  else if (path === '/ring') body = { ...body, instance: INSTANCE, addon: addon() }
  const c = await find($)
  if (!c) return null
  try {
    if (!c.socket && (await proxied($))) return null
    const method = body ? 'POST' : 'GET'
    const text = body ? JSON.stringify(body) : undefined
    // Over the socket, which only this user can open, the token is shown. Over a port it never
    // is: the request and the answer are each sealed with it, so a program that took the
    // connector's port after a crash learns nothing, and nothing it answers is believed.
    const nonce = hex(crypto.getRandomValues(new Uint8Array(16)))
    const proof = c.socket ? { 'x-it-token': c.token } : { 'x-it-nonce': nonce, 'x-it-mac': await seal(c.token, nonce, `${method}\n${path}\n${text ?? ''}`) }
    const r = await $.http.fetch(c.socket ? `http://it${path}` : `http://127.0.0.1:${c.port}${path}`, {
      method,
      headers: { ...proof, 'content-type': 'application/json' },
      body: text,
      ...(c.socket ? { socketPath: c.socket } : {}),
    })
    if (r.status === 401) lookedAt = 0 // the connector restarted: read its file again
    // The connector's largest honest answer is well under this
    if (!r.ok || !r.text || r.text.length > 262_144) return null
    if (!c.socket) {
      const headers = r.headers ?? {}
      const given = typeof headers.get === 'function' ? headers.get('x-it-mac') : headers['x-it-mac']
      if (given !== (await seal(c.token, nonce, `${r.status}\n${r.text}`))) return null
    }
    return JSON.parse(r.text)
  } catch {
    lookedAt = 0
  }
  return null
}

// One wording, made by the connector, which names each click so a repeat can be told apart
const textOf = (clicks) => clicks.map((c) => c.text).join('\n')
// The few words that stand in the conversation for each click, where the connector gives them.
// A connector from before it gave them gives the whole wording, and that is what is shown.
const briefOf = (clicks) => clicks.map((c) => (typeof c.brief === 'string' && c.brief ? c.brief : c.text)).join('\n')

/**
 * Told to the connector, and told again on a later check if that fails. `woke` says whether the
 * click started a turn (true) or joined one that was running (false); it is left out when that
 * is not known, as when an earlier report is repeated. Each click is told by the receipt it was
 * handed over under (`by`): the one it is offered with now, unless whoever hands it over took
 * the receipts earlier, as a prompt does that is answered for only once Claude Code has taken it.
 */
const receiptsOf = (ids) => ids.map((id) => receipts.get(id) ?? null)
const report = ($, ids, woke, turnOver, by = receiptsOf(ids)) =>
  void ask($, '/ack', {
    ids,
    receipts: by,
    ...(woke === undefined ? {} : { woke }),
    turn: working(),
    ...(turnOver ? { turnOver: true } : {}),
  })
/**
 * Whether the conversation is at work, as the connector is told with everything it is asked
 * and every receipt: a turn of its own is running, or a click was taken as a prompt a moment
 * ago and its turn is about to begin. The page the click was made on shows its agent at work
 * for as long as this says so. It has no part in when a click is handed over.
 */
const working = () => running || (starting && Date.now() - startingAt < STARTING_MS)
/** How long a prompt that was taken is said to begin a turn, where no turn is seen to begin: one that has not begun by then is not said to be at work, since the page would say so for as long as this conversation stays open. */
const STARTING_MS = 30_000

// Being submitted this moment. Neither new (so not submitted a second time) nor yet Claude's
// (so not reported): a prompt can still be refused, by one of the person's own hooks say.
const submitting = new Set()
// A prompt that was refused is tried again less and less often, so that the person's hooks are
// not run once a second for as long as they go on refusing
const WAITS = [1000, 5000, 30_000, 120_000, 600_000]
let refusals = 0
let refusedAt = 0
// Claude Code takes no prompt of an add-on's in a conversation whose last turn the person stopped,
// until they send something themselves, and says so in these very words. Trying again brings
// nothing then, and what brings it on is theirs to do. So the connector is told, by a word of this
// add-on's own, and says it on the page of whatever was done. Meanwhile no click is held here: the
// connector gives each back, and hands them over once this add-on stops saying it.
const REFUSALS = { 'the session was stopped and nobody has sent input since': 'stopped' }
let refusing = null // { why, at } while Claude Code refuses for one of these
// It ends as a turn begins, and as a conversation ends. Claude Code can also stop refusing with neither, as after /compact: so it is tried again now and then
const REFUSING_MS = 30_000

function handOver($) {
  if (!pending.length || submitting.size || !addon().delivery) return
  if (refusals && Date.now() - refusedAt < WAITS[Math.min(refusals, WAITS.length) - 1]) return
  const clicks = pending.splice(0)
  for (const c of clicks) submitting.add(c.id)
  // The receipt each goes off under, taken now: by the time Claude Code answers for the prompt
  // the connector may have taken a click anew and offered it under another receipt, to this
  // conversation or to one that has taken its place, and that later taking has handed nothing over
  const by = receiptsOf(clicks.map((c) => c.id))
  const began = generation
  const before = turns
  const talk = talks
  const held = letGo
  const refused = (words) => {
    for (const c of clicks) submitting.delete(c.id)
    // Only for the conversation they were taken for. If another has taken its place since,
    // they are not this one's to hand over, and its refusal says nothing about how soon the
    // new conversation may be tried. Nor once this add-on has let go of what it held since
    // they went off (see `letGo`).
    if (began !== generation || held !== letGo) return
    const why = typeof words === 'string' && Object.hasOwn(REFUSALS, words) ? REFUSALS[words] : null
    // Not where a turn has begun since it went off, which ends what it was refused for
    if (why && before === turns) {
      refusing = { why, at: Date.now() }
      pending.length = 0
      return
    }
    refusals += 1
    refusedAt = Date.now()
    pending.unshift(...clicks.filter((c) => offeredNow.has(c.id)))
  }
  // As the person's own message, in a few words. Claude Code shows a prompt submitted that way
  // as it is; one submitted any other way it wraps in several lines of its own, each time.
  let submitted
  try {
    submitted = $.prompt.submit({ text: briefOf(clicks), asUser: true })
  } catch (err) {
    // Refused for a reason of its own, it is tried again as any refused prompt is
    if (!absent(err)) return refused()
    // Not there to submit with: the clicks are let go of, every one this add-on holds, and come
    // back from the connector once a prompt can be submitted. Kept here while the connector is
    // asked for none, one could be handed over long after the connector had given it elsewhere.
    for (const c of clicks) submitting.delete(c.id)
    letGo += 1
    pending.length = 0
    lacking.add('submit')
    submitAgainAt = Date.now() + SUBMIT_AGAIN[Math.min(submitMisses, SUBMIT_AGAIN.length - 1)]
    submitMisses += 1
    return
  }
  Promise.resolve(submitted).then(
    (result) => {
      // A prompt that another hook refused never reached Claude, so it is not reported as given
      if (result && result.drop !== undefined) return refused(result.drop)
      submitMisses = 0
      if (began === generation) refusals = 0
      // Taken, and its turn has not begun: the conversation is at work from here, and not only once the turn says it has begun
      if (began === generation && before === turns && !running) {
        starting = true
        startingAt = Date.now()
      }
      for (const c of clicks) {
        submitting.delete(c.id)
        given.add(c.id)
      }
      if (given.size > 2000) for (const id of [...given].slice(0, 1000)) given.delete(id)
      report(
        $,
        clicks.map((c) => c.id),
        true,
        // A short turn can begin and end before it is known here that its prompt was taken: said
        // as that, so that it is not waited for as one that is still to begin. Also where the
        // conversation was cleared meanwhile, which is the same conversation going on. Not where
        // another conversation has taken its place: the turns since then are that one's
        talk === talks && before !== turns && !running,
        by,
      )
    },
    () => refused(),
  )
}

/**
 * Tells the connector what this Claude Code lacks, so that it gives this add-on no clicks, and
 * lets go of every click held here: the connector gives each back to be delivered another way
 * once its hold on it runs out, and one kept here could be handed over after that.
 */
async function lacks($) {
  letGo += 1
  pending.length = 0
  await ask($, '/addon', { harness: HARNESS, instance: INSTANCE, addon: addon() })
}

/**
 * Has the clock ask the connector once a second, where it does not yet: as the session starts,
 * and with each hook after it where the clock could not be set going before. Whatever kept it
 * from being set going, nothing asks the connector until it is, so the connector is told.
 */
function tickFrom($) {
  if (ticking) return true
  try {
    $.clock.every(1000, () => {
      rung = 0
      return check($).catch(() => {})
    })
    ticking = true
    lacking.delete('clock')
    return true
  } catch {
    lacking.add('clock')
    return false
  }
}

const RING_MS = 25_000 // how long the connector is asked to hold a request open while it has nothing for this conversation
const RING_FIRST_MS = 2000 // and how long the first time, and after one that was not answered: only once that is seen to work is one held for longer
const RINGS_FAILED_MOST = 3 // how many of those in a row may fail: past that this add-on asks every second for as long as the app runs
const RUNG_MOST = 10 // how many times in one second such a request may be answered and asked anew: past that the next check does it
let ring = null // the request the connector holds open now: which conversation it is about
let unheld = 0 // how many of those in a row were not held and answered
let ringMs = RING_FIRST_MS // how long the next is to be held open
let rung = 0 // how many of those were answered since the clock last asked
/**
 * Has the connector hold a request open until it has something for this conversation. It tells
 * the connector what asking every second does: that the conversation is listening, and that no
 * turn of it runs. One that is not answered, or that the connector will not hold, is not asked
 * for again before the connector has answered an ordinary question.
 */
function hold($, id) {
  const mine = { id }
  ring = mine
  void ask($, '/ring', { harness: HARNESS, wait: ringMs, talks: [{ session: id, turn: false, there: there() }] }, ringMs + 3000).then((got) => {
    if (ring !== mine) return
    ring = null
    const there = got?.ok === true && Array.isArray(got.rang)
    unheld = there ? 0 : unheld + 1
    // One that was answered at once shows nothing of an answer that comes late
    if (!there) ringMs = RING_FIRST_MS
    else if (!got.rang.length) ringMs = RING_MS
    if (!there || ++rung > RUNG_MOST) return
    if (got.rang.length) check($).catch(() => {})
    else hold($, id)
  })
}
/**
 * Ends the request that is held open. A module cannot hang up on what it has asked, so the
 * connector is asked to answer it: an add-on holds one open at a time, and one that is asked to
 * be held for no time at all takes its place. It also says whether a turn runs now.
 */
function drop($) {
  if (!ring) return
  const { id } = ring
  ring = null
  void ask($, '/ring', { harness: HARNESS, wait: 0, talks: [{ session: id, turn: working() }] })
}

/**
 * Ends it where another connector has taken the place of the one that holds it, as its file then
 * says: that one may not know it yet, or be stopped where it stands, and the new one takes a
 * conversation it has not heard from within seconds to be closed.
 */
async function follow($) {
  const was = connector
  if (!ring || !was) return
  const now = await noted($)
  if (!now || now.token === was.token || connector !== was) return
  // Asked of the one that holds it, before the new one is asked anything
  lookedAt = Date.now()
  drop($)
  connector = now
}

// One check at a time: a slow answer must not let them pile up, one more every second
let checking = false
async function check($) {
  if (checking) return
  checking = true
  try {
    await checkOnce($)
  } finally {
    checking = false
  }
}

async function checkOnce($) {
  // A way to submit a prompt that was found missing is tried again in its time: the connector
  // is asked for clicks again, and the next one tries it
  if (lacking.has('submit') && Date.now() >= submitAgainAt) lacking.delete('submit')
  const began = generation
  // The conversation's id is asked for at every check, which is how it is tried again
  let id
  try {
    id = await $.session.id()
    lacking.delete('session')
  } catch (err) {
    if (!absent(err)) throw err
    lacking.add('session')
  }
  if (!addon().delivery) {
    drop($)
    return lacks($)
  }
  // The same conversation after /clear carries on under a new id, and pages made under the old
  // id follow it there
  const carriedOn = cleared !== null && id !== cleared
  if (carriedOn) {
    moves.push({ was: cleared, now: id })
    cleared = null
  }
  if (id !== session) {
    // Commands run from here on say which conversation they belong to
    await $.env.set('IT_HARNESS', HARNESS)
    await $.env.set('IT_SESSION', id)
    // And where It's folder is, when it is not the usual place: the `it` command they run must
    // use the same one as this add-on
    if (typeof IT_HOME_AT_SETUP === 'string' && IT_HOME_AT_SETUP && !(await $.env.get('IT_HOME'))) await $.env.set('IT_HOME', IT_HOME_AT_SETUP)
    // And where the `it` command is. A Claude Code started from the terminal It was installed
    // in has a PATH from before It was on it, and the agent's first `it` is not found. Put
    // last, so that an `it` the person has put on their PATH themselves comes first.
    try {
      const windows = (await $.env.get('OS')) === 'Windows_NT'
      const bin = `${await itFolder($)}${windows ? '\\' : '/'}bin`
      const now = (await $.env.get('PATH')) || ''
      if (now && !now.split(windows ? ';' : ':').includes(bin)) await $.env.set('PATH', `${now}${windows ? ';' : ':'}${bin}`)
    } catch {}
    // Anything but /clear that changes the id (the person resumed another conversation in this
    // window) is a different conversation: the first one keeps its pages, and what was taken
    // for it is not handed to this one.
    if (!carriedOn) {
      pending.length = 0
      if (session !== null) talks += 1
      if (itsRun === null) itsRun = (await $.env.get('IT_RUN')) || ''
      entered = { on: performance.now(), at: Date.now() }
    }
    session = id
  }
  // The connector is told of each change of id, in the order they happened. Nothing is asked
  // for under the new id until it has taken them all: it would not yet know that the pages
  // made under the old ids are this conversation's.
  while (moves.length) {
    const move = moves[0]
    if (!(await ask($, '/session', { harness: HARNESS, session: move.now, was: move.was }))) return
    if (moves[0] === move) moves.shift()
  }
  if (refusing && Date.now() - refusing.at > REFUSING_MS) refusing = null
  await follow($)
  // The connector had nothing for this conversation, and says so the moment it has
  if (ring?.id === id && !working()) return
  drop($)
  const got = await ask($, `/clicks?harness=${HARNESS}&session=${encodeURIComponent(id)}&receipts=1`, {
    turn: working(),
    ...(refusing ? { refuses: refusing.why } : {}),
  })
  if (!got || !Array.isArray(got.clicks)) return
  // Something was found missing while the connector was answering: nothing is taken for now
  if (!addon().delivery) return lacks($)
  // A click is its id and the words for it. One without either is not handed over: Claude Code
  // takes no empty message, and no empty note beside what a tool gave back.
  got.clicks = got.clicks.filter((c) => c && typeof c.id === 'string' && c.id && typeof c.text === 'string' && c.text)
  // The conversation ended while the connector was answering, and another may be here now:
  // what was asked for the first is not handed to the second
  const now = await $.session.id()
  if (now !== id || began !== generation) return
  // Nothing is taken while Claude Code refuses it. (A connector from before it was told of that goes on offering it, and it is taken once a turn has begun)
  if (refusing) return
  // What the connector no longer offers is no longer this add-on's to give: its lease may have
  // run out and something else may have delivered it
  const offered = new Set(got.clicks.map((c) => c.id))
  offeredNow = offered
  // Each is said to be with Claude by the receipt it is offered with now, and no earlier one
  for (const c of got.clicks) {
    receipts.delete(c.id)
    if (typeof c.receipt === 'string') receipts.set(c.id, c.receipt)
  }
  if (receipts.size > 2000) for (const old of [...receipts.keys()].slice(0, 1000)) receipts.delete(old)
  for (let i = pending.length - 1; i >= 0; i--) if (!offered.has(pending[i].id)) pending.splice(i, 1)
  const again = got.clicks.filter((c) => given.has(c.id))
  // Offered something Claude already has: the earlier report of it was lost, so it is sent again
  if (again.length)
    report(
      $,
      again.map((c) => c.id),
    )
  for (const c of got.clicks) if (!given.has(c.id) && !submitting.has(c.id) && !pending.some((p) => p.id === c.id)) pending.push(c)
  if (!running) handOver($)
  // Whatever is offered is asked for again every second, until Claude has it or it is gone
  if (got.ring === true && got.turns === true && unheld < RINGS_FAILED_MOST && !offered.size && !working() && !ring) hold($, id)
}

// The id of a conversation that Claude Code said was ended by /clear, until the id it carries
// on under is known
let cleared = null
// Every change of id that /clear made, as { was, now }, in the order they happened. Each stays
// here until the connector has taken it, so that none is lost while the connector cannot be
// reached, or when the conversation is cleared again before the connector was told of the last time.
const moves = []
// Goes up each time a conversation ends, so that an answer that was asked for before can be told from one asked for since
let generation = 0
let ticking = false

/**
 * Whether Claude may never see what is put beside what a tool gave back. Claude Code drops it where
 * the person stopped the tool, or said no to it: a command, a helper, a question to them. It gives
 * each of those back as an error, in words of its own for each, which may change. So nothing is put
 * beside any error: a click waits for what the next tool gives back, or for the end of the turn.
 */
const unread = (result) => Boolean(result.deny) || result.isError === true || result.result?.interrupted === true

export function register(on) {
  // Said last among Claude's instructions, on the side of them that is this session's own.
  // Only to an agent that can act on it: one with a shell to run `it` in and the skill to read,
  // which leaves out the helpers a conversation starts for a search or a review.
  on('prompt.compose', async (_$, e, next) => {
    const made = await next(e)
    const tools = Array.isArray(e?.tools) ? e.tools : []
    if (!made || !Array.isArray(made.sections) || !tools.includes('Bash') || !tools.includes('Skill')) return made
    return { ...made, sections: [...made.sections.filter((s) => s?.id !== 'it-bridge:when'), { id: 'it-bridge:when', text: WHEN, scope: 'session' }] }
  })
  // A turn that It started with its mark alone, through a thread of T3 Code that had let this
  // program go: Claude is handed what the mark stands for beside the message, where the person
  // does not see it. Anything else that is submitted goes on as it is.
  on('prompt.submit', async ($, e, next) => {
    if (typeof e?.text !== 'string' || e.text.trim() !== MARK) return next(e)
    let texts = []
    let marks = []
    let who = null
    try {
      who = { harness: HARNESS, session: await $.session.id() }
      const got = await ask($, '/marked', who)
      texts = Array.isArray(got?.texts) ? got.texts.filter((t) => typeof t === 'string' && t) : []
      marks = Array.isArray(got?.marks) ? got.marks : []
    } catch {}
    if (!texts.length) return next(e)
    const entered = await next({ ...e, context: [...(e.context ?? []), behindMark(texts)] })
    // The connector keeps what a mark stands for until it is told that Claude has it: only once
    // the prompt has gone in with it. One that another hook refused has not, and nothing is said.
    if (marks.length && !(entered && entered.drop !== undefined)) void ask($, '/marked', { ...who, taken: marks })
    return entered
  })
  on('session.start', async ($, e, next) => {
    // The clock asks the connector, and keeps telling it of anything missing for as long as this process stays open
    tickFrom($)
    if (!addon().delivery) {
      await lacks($)
      return next(e)
    }
    running = false
    starting = false
    return next(e)
  })
  on('session.end', async ($, e, next) => {
    drop($)
    const id = e?.sessionId ?? e?.session_id
    const ending = typeof id === 'string' && id ? id : null
    // A conversation that was cleared, and ends again before the connector was next asked: the
    // id it ends under is the one it carried on under
    if (cleared !== null && ending !== null && ending !== cleared) moves.push({ was: cleared, now: ending })
    // How it ended, as Claude Code said: "clear" for /clear
    cleared = e?.reason === 'clear' ? ending : null
    // Whatever is being asked or handed over was for the conversation that has just ended.
    // After a clear it goes on as the same conversation and keeps what was taken for it;
    // after anything else, what was taken is dropped.
    generation += 1
    // And no turn of the one that ended runs any more, whether or not its end was heard
    starting = false
    running = false
    if (e?.reason !== 'clear') {
      talks += 1
      pending.length = 0
      submitting.clear()
      // Another conversation starts with a clean slate: how often the last one refused is its own affair
      refusals = 0
      refusedAt = 0
    }
    // After /clear as well: Claude Code takes a prompt in the conversation that follows
    refusing = null
    return next(e)
  })
  // Only the conversation's own turns say whether it is working. A subagent has turns of its
  // own inside one of them: when a helper finishes, the conversation is still in its turn, and
  // a click handed over then would start a turn of its own instead of joining this one.
  on('turn.start', async ($, e, next) => {
    // A clock that could not be set going as the session started is tried again with each turn
    if (!tickFrom($)) void lacks($)
    if (e?.agentId === undefined) {
      running = true
      turns += 1
      starting = false
      // Whatever a prompt was refused for may be over: a click that waits is tried again as soon as it can be, and not after the pause its refusals had grown to
      refusals = 0
      refusing = null
      drop($)
    }
    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    if (!tickFrom($)) void lacks($)
    try {
      return await next(e)
    } finally {
      if (e?.agentId === undefined) {
        running = false
        handOver($)
      }
    }
  })
  on('tool.call', async ($, e, next) => {
    if (!tickFrom($)) void lacks($)
    const result = await next(e)
    // Only the main conversation is given a click. A tool call made by a subagent belongs to
    // the subagent, which knows nothing of the page; the click waits for the conversation itself.
    // Nor while this add-on has told the connector that it cannot take clicks: none is held then.
    // Nor beside a result with which Claude would not see it.
    if (e.agentId !== undefined || !pending.length || !addon().delivery || unread(result)) return result
    const clicks = pending.splice(0)
    for (const c of clicks) given.add(c.id)
    report(
      $,
      clicks.map((c) => c.id),
      false,
    )
    return { ...result, context: [...(result.context ?? []), textOf(clicks)] }
  })
}
