// The whole product, end to end, on one machine: the `it` command, the service it runs (the
// backend program, the door, and what shows pages), the site in a real browser, and the
// connector. It needs the stack running (node e2e/stack.mjs).
//
//   node e2e/run.mjs            everything, which takes about ten minutes
//   node e2e/run.mjs --quick    skips what takes longest, and says so where it does: turning
//                               usage reporting off on a machine whose connector is running;
//                               the checks that wait out a lease, which are the connector
//                               killed while it holds a click and the one that takes its place
//                               and listens on a port; and the connector of a machine that is
//                               enrolled anew
//   node e2e/run.mjs --part=pages   one part alone, by its name in PARTS, on a stack of its own: the
//                               parts need nothing of each other, so CI runs them side by side
//
// It opens the stack to this machine's network for a moment, to be reached from there, only
// where CI is set or IT_E2E_NETWORK=1 says it may.
import { execFileSync, spawn } from 'node:child_process'
import { createHash, createHmac, generateKeyPairSync, randomBytes } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { neverMade, onScreen } from './evidence.mjs'
import {
  appCalls,
  ask,
  askStack,
  backendLeftOn,
  COMMAND,
  connectorTokenIn,
  couldNotKeep,
  couldNotNote,
  isBackendOn,
  it,
  itEnv,
  machineToken,
  needsStack,
  noteFound,
  noteHome,
  noteSecret,
  noteWhenSeen,
  patiently,
  reachesAnApp,
  root,
  STACK_LOGS,
  STACK_MACHINE,
  sleep,
  stack,
  standInApps,
  stopped,
  toldAboutUsage,
  usageReceiver,
  within,
  wrongWithBatch,
  wrongWithUsage,
} from './lib.mjs'
import { inviteMachine, join } from './login.mjs'
import { leaks, PRIVATE_MARK, printCleanly, redact, stackLogs, verdict } from './logs.mjs'
import {
  APP,
  againstPolicy,
  againstPolicyBeginning,
  BROWSER,
  becomeAScreen,
  consoleLog,
  cookieOf,
  exactly,
  expectations,
  launch,
  machineCommand,
  mayNotLeave,
  namingsHeld,
  noConnectionTo,
  notAsked,
  notificationsRanOutOfTime,
  notLetRead,
  notMade,
  open,
  openingLostAsBackendClosed,
  ownerAddress,
  pairAsOwner,
  pairAsScreen,
  paired,
  refusedWith,
  SENT_AS_IT_CLOSED,
  screenCode,
  sentAsBackendClosed,
  showingOf,
  showsItsView,
  under,
} from './site.mjs'

printCleanly()
const QUICK = process.argv.includes('--quick')
// On Windows, on a processor with AVX-512, the Chromium 149 of Playwright 1.61 crashes a tab that
// records a stream drawn in the page, which is what It.camera gives it. Some of GitHub's runners
// have such a processor and some do not. It is a fault of that Chromium: Chrome and Edge 159
// record the same on the same machines. So where a page records the camera, the run on Windows
// is made in the machine's own Chrome.
const RECORDS_IN_CHROME = process.platform === 'win32' && /^chromium/.test(BROWSER)
/** The parts of the run, in the order a run of everything makes them. Each begins from what `begin` leaves, and needs nothing of the others. */
const PARTS = { pages, pairing, agents }
const askedFor = process.argv.find((arg) => arg.startsWith('--part='))?.slice('--part='.length)
if (askedFor !== undefined && !Object.hasOwn(PARTS, askedFor)) {
  console.error(`The end-to-end run has no part called "${askedFor}". Its parts are ${Object.keys(PARTS).join(', ')}.`)
  process.exit(2)
}
/** Whether this run makes a part: every one, unless it was asked for one. */
const makes = (part) => askedFor === undefined || askedFor === part
const STACK = needsStack('The end-to-end run')
// Where the stack stands in for the release the backend program is fetched from, an It that
// the run sets up beside the stack's fetches its program there as well, unless this run was
// told of a program to use as it is
if (STACK.release && !process.env.IT_BACKEND_BIN) process.env.IT_BACKEND_RELEASES = STACK.release
const results = []
// What a failed check says is printed where nothing scans it afterwards (a CI step's own log),
// so anything in it that is, or is shaped like, a credential is taken out first
function check(name, ok, detail = '') {
  results.push({ name: redact(name), ok: Boolean(ok) })
  // Whole, as far as any check here finds: a fault that comes once in a while has to be readable from the one run it came in
  console.log(verdict(name, ok, detail, 20_000))
  if (!ok) looks.push(look())
}
/** The title of what is under way. */
let titleNow = ''
const section = (title) => {
  titleNow = title
  console.log(`\n${title}`)
}
/** What is being read of the screens since a check failed. */
const looks = []
const screensRead = () => Promise.all(looks)
/** Has a browser, or a tab of one, closed only once what a check that failed just before wants to read there has been read. */
const closedOnceLooked = (one) => {
  const close = one.close.bind(one)
  one.close = async (...how) => {
    await screensRead()
    return close(...how)
  }
}
let lastSeen = ''
/** Prints what every tab of the run shows, which is asked for at once and answered a moment later, while the run goes on. */
async function look() {
  const after = results.length
  const seen = (await onScreen(browsers, { names, held: inFull }).catch((err) => [redact(err.message)])).map((line) => `         ${line}`).join('\n')
  if (seen)
    console.log(`  on the screens as check ${after} failed${seen === lastSeen ? ': as before' : `, “${results[after - 1].name.split('\n')[0]}”:\n${seen}`}`)
  lastSeen = seen
}
/**
 * Answers the site's own question before a step that cannot be taken back, as the person does,
 * with the button named for the step, and gives back what it said: its title and its words.
 */
async function answerAsked(page, act) {
  const box = page.locator('.modal-panel.asking')
  await box.waitFor({ timeout: 15_000 })
  const said = `${await box.locator('.modal-title').innerText()} ${await box.locator('.modal-lede').innerText()}`
  await box.locator('.modal-actions').getByRole('button', { name: act, exact: true }).click()
  return said
}
async function until(fn, ms = 10_000, every = 200) {
  const end = Date.now() + ms
  for (;;) {
    const v = await Promise.resolve()
      .then(fn)
      .catch(() => undefined)
    if (v) return v
    if (Date.now() > end) return undefined
    await sleep(every)
  }
}
/**
 * Waits for something the run cannot go on without. When it does not come, the run stops there
 * with a sentence that says what was waited for, which is then the check that failed: nothing
 * after it is read from where it never came to be.
 */
async function awaited(what, fn, ms = 10_000, every = 200) {
  const v = await until(fn, ms, every)
  if (!v) throw new Error(`${what} within ${Math.round(ms / 1000)} seconds`)
  return v
}
const refused = (p) =>
  p.then(
    () => 'ok',
    (e) => e.code ?? `threw: ${e.message}`,
  )
/**
 * One request as a program that is no browser makes it: what is given is sent, and nothing is
 * added to it. Answers with the status, how many bytes came, and what they say.
 */
const plain = (url, { method = 'GET', headers = {}, body, localAddress } = {}) =>
  new Promise((resolve, reject) => {
    const sent = {
      method,
      // A connection of its own for each request. One kept from an earlier request may be closed by the door, for having
      // stood idle, in the moment the next request is written to it, and the request then fails with nothing of It's wrong:
      // a browser asks again by itself on a new connection, and this does not
      agent: false,
      headers: { ...headers, ...(body === undefined ? {} : { 'content-length': Buffer.byteLength(body) }) },
      ...(localAddress ? { localAddress } : {}),
    }
    const req = http.request(url, sent, (res) => {
      const pieces = []
      res
        .on('data', (d) => pieces.push(d))
        .on('end', () => {
          const all = Buffer.concat(pieces)
          resolve({ status: res.statusCode, bytes: all.length, text: all.toString('utf8'), headers: res.headers })
        })
    })
    req.setTimeout(10_000, () => req.destroy(new Error('no answer in ten seconds')))
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })

const tmp = mkdtempSync(path.join(os.tmpdir(), 'it-e2e-'))
/**
 * A recording as a WAV file: samples one after another behind a header of 44 bytes, which a
 * browser plays, and skips through by where each second of it begins. Each second is a tone of
 * its own, so that no part of the file is another part of it.
 */
function recording(seconds, rate = 48_000, channels = 2) {
  const each = rate * channels * 2
  const data = seconds * each
  const b = Buffer.alloc(44 + data)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + data, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(channels, 22)
  b.writeUInt32LE(rate, 24)
  b.writeUInt32LE(each, 28)
  b.writeUInt16LE(channels * 2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(data, 40)
  const samples = new Int16Array(b.buffer, b.byteOffset + 44, data / 2)
  for (let i = 0; i < samples.length; i++) samples[i] = Math.round(Math.sin((i * (1 + (Math.floor(i / (rate * channels)) % 7))) / 40) * 8000)
  return b
}
/** What a showing's address answers when it is asked for one of the page's files, and when it is asked to keep the showing alive, as the page itself asks. */
const servedAt = async (url) => [(await plain(new URL('app.js', url).href)).status, (await plain(new URL('../../__it/keep', url).href)).status].join()
const home = (name) => path.join(tmp, name)
// The machine It runs on, which the stack set up, and the folder it lives in
const A = STACK.home
const fixture = path.join(root, 'e2e/fixtures/plan')
const slug = `plan-${Date.now().toString(36)}`
// Named for this run, so that a machine left behind by an earlier run is never mistaken for it
// It carries the mark that the check of the logs looks for, as every name and title the run
// chooses does: a log that repeats a name a person typed is caught by it
const names = []
const marked = (text) => {
  const name = `${text} ${PRIVATE_MARK}${slug.slice(-5)}`
  if (!names.includes(name)) names.push(name)
  return name
}
const BOX = marked('e2e agent box')
const OTHER = marked('e2e other')
// And so are the displays the run names: one left behind by an earlier run is never taken for them
const WALL = marked('Test wall')
const SCREEN = marked('Test screen')
// What the run sets a page's state to, and what the fixture's own buttons send (e2e/fixtures/plan)
const DEPLOYING = `Deploying 3 of 7 ${PRIVATE_MARK}status`
const PLAN = `${PRIVATE_MARK}B`
const children = []
/** The programs that hold a file as an agent app does (holdAsCodex): stopped with the connectors, and with no log of their own to keep. */
const holders = []
const browsers = []
// Where what each test machine wrote down is kept: for CI to keep, and for the checks at the end
const KEPT = process.env.IT_E2E_LOGS ?? path.join(tmp, 'logs')
mkdirSync(KEPT, { recursive: true })
// Everything the CLI prints in the run is kept there too (e2e/lib.mjs)
process.env.IT_E2E_SAID = KEPT
// Whatever the run's own programs ask of Claude Code or Codex is asked of stand-ins for them,
// which keep what they are given in made-up folders: never of the apps, or of the settings, of
// whoever runs the suite (e2e/lib.mjs)
process.env.IT_E2E_APPS = path.join(tmp, 'apps')
mkdirSync(process.env.IT_E2E_APPS)
// The usage counts the run's programs report go to a stand-in here, and what it is sent is kept
// with everything else the run wrote down, where the same check reads it
const usage = await usageReceiver(path.join(KEPT, 'usage.received.jsonl'))
process.env.IT_E2E_USAGE_URL = usage.url
// What the folders of the run's machines come to hold is noted as it appears, for as long as
// the run goes on: a token each time one is earned, a connector's token when it starts
const noting = setInterval(() => {
  for (const folder of [A, home('b'), home('c'), home('d')]) noteHome(folder, noteWhenSeen)
}, 500)
/** What the run's own programs and browsers wrote is put where it is read back, and where CI keeps it. Done however the run ends. */
function keep() {
  children.forEach((c, i) => {
    writeFileSync(path.join(KEPT, `connector-${i + 1}.log`), c.log)
  })
  opened.forEach((b, i) => {
    writeFileSync(path.join(KEPT, `browser-${i + 1}.console.log`), consoleLog(b.said))
    // What is kept of a console has been cleaned, so a credential that was in it is said here, for whoever reads the kept files afterwards
    noteFound(`the console of browser ${i + 1}`, b.leaked)
  })
  for (const [h, folder] of [
    ['a', A],
    ['b', home('b')],
    ['c', home('c')],
  ])
    if (existsSync(path.join(folder, 'journal.jsonl'))) writeFileSync(path.join(KEPT, `journal-${h}.jsonl`), readFileSync(path.join(folder, 'journal.jsonl')))
}
/** Whether that could be done at the run's end: what could not be kept was never read. */
let keptAll = true
/** Whether everything the run started had ended by the time what it wrote was read: one still running can write more. */
let allStopped = false
/** Every browser the run opened, in order. */
const opened = []
const began = (b) => {
  opened.push(b)
  browsers.push(b.browser)
  // The whiles in which the run takes this browser's pairing to be ending or over
  b.notPaired = []
  // The sessions of this browser that the run knows to be over before the browser can, each from when it knew
  b.over = []
  for (const one of [b.browser, b.context, b.page]) closedOnceLooked(one)
  b.context.on('page', closedOnceLooked)
  namesSessionsAt(b, APP)
  return b
}

// What a browser says by itself that the run expects of it, foreseen at the step that provokes
// it and held against what each browser reported when the run is done (e2e/site.mjs).
const { foresee, during, provoking, heldToAccount } = expectations()
// The site has one way to learn whether its browser is paired, which is to ask for a token: a
// cookie no script can read is all that says so, and a browser that is not paired is refused,
// which it writes down. And a browser that learns its pairing has ended names the session it
// held, once in each of its tabs, so that the backend clears that session's cookie, which no
// script can do: there is nothing left to end by then, and that is answered with a refusal too.
// A refused token is not foreseen of a browser the run takes to be paired. It is foreseen of
// one browser from the step that leaves it not paired until the step that pairs it or closes
// it, and no oftener than that step and what the run asks of the browser meanwhile can account
// for. A naming that is refused is foreseen of a browser as often as it named a session in a
// way the site may, with that answer, and not once more: every naming is held to that
// (`namingsHeld`, e2e/site.mjs), by what the browser sent and by these same whiles.
const notPairedNow = new Map()
/** Every naming of a session by a browser so far, held to what the site may do. */
const namingsOf = (b) => namingsHeld(b.exchanges, b.notPaired, b.over)
/** Foresees of a browser that it says by itself each refusal of a naming the site may make, at the site as that browser reaches it. */
function namesSessionsAt(b, site) {
  for (const status of [401, 409])
    foresee(b, {
      says: refusedWith(status),
      of: exactly(`${site}/session/end`),
      may: true,
      times: () => namingsOf(b).refused(site, status),
      because: 'a browser named a session to the site, to end it or to have its cookie cleared again',
    })
}
/**
 * Says that a browser is not paired from here on, and what left it so. `asks` is how often it
 * may be refused a token until it is paired or closed, and `at` the site as that browser
 * reaches it. What is given waits until the browser has found that out: a tab of it was
 * refused a token since, and has named a session after that and been answered, which is the
 * last thing a tab does on finding that its browser is not paired.
 */
function nowNotPaired(b, because, { asks = 6, at = APP } = {}) {
  notPairedNow.get(b)?.()
  const whilst = { from: Date.now(), until: Number.POSITIVE_INFINITY }
  b.notPaired.push(whilst)
  notPairedNow.set(
    b,
    during(b, [{ says: refusedWith(401), of: exactly(`${at}/session/token`), times: asks, because: `${because}, and it was refused a token` }]),
  )
  const named = (refusal) => b.exchanges.some((x) => x.path === '/session/end' && x.tab === refusal.tab && x.sent >= refusal.answered && x.answered !== null)
  return {
    foundOut: async () =>
      Boolean(await until(() => b.exchanges.some((x) => x.path === '/session/token' && x.status === 401 && x.sent >= whilst.from && named(x)), 20_000, 50)),
  }
}
/** Says that a browser is paired from here on, or closed: from then on it is foreseen to be refused nothing. */
function nowPairedOrClosed(b) {
  notPairedNow.get(b)?.()
  notPairedNow.delete(b)
  for (const whilst of b.notPaired) whilst.until = Math.min(whilst.until, Date.now())
}
/** What the client of the live connection writes of a still copy of a page that was asked for on a connection that was then cut. */
const STILL_LOST = /^\[CONVEX A\(pictures:still\)\] Connection lost while action was in flight$/
/**
 * What a browser may say while the door, or the whole service, is closed and opened again under a
 * site that is open in it: that its live connection was closing as it sent something on it, that a
 * new one could not be made, that a request to the site or to the pages could not, and, as often as
 * the run saw one go unanswered (`lost`), that a still copy it had asked for was lost.
 */
const closedUnder = (site, itsPages, because, lost) => [
  { says: STILL_LOST, written: true, may: true, times: lost, because },
  { says: SENT_AS_IT_CLOSED, may: true, times: 3, because },
  { says: noConnectionTo(site), may: true, times: 20, because },
  { says: notMade('ERR_CONNECTION_REFUSED', 'ERR_CONNECTION_RESET', 'ERR_EMPTY_RESPONSE'), of: under(`${site}/`), may: true, times: 20, because },
  { says: notMade('ERR_CONNECTION_REFUSED', 'ERR_CONNECTION_RESET', 'ERR_EMPTY_RESPONSE'), of: under(`${itsPages}/`), may: true, times: 20, because },
]

/**
 * Whether a tab shows again, ready to use, the view that belongs to it (`showsItsView`): the
 * site with its bar, signed in and registered, or the page at its address in a frame the site
 * has called shown. For a page, the frame also has to hold It's script for that very page, as
 * `pageIn` asks. That is what a tab whose query of its notifications the backend ran out of time
 * on has to come back to by itself, after the site has loaded itself again.
 */
const siteBack = async (tab) => {
  if ((await tab.evaluate(showsItsView).catch(() => false)) !== true) return false
  const slug = /^\/p\/([^/]+)$/.exec(new URL(tab.url()).pathname)?.[1]
  if (slug === undefined) return true
  const frame = await shownFrame(tab)
  const id = await frame?.evaluate(() => (typeof window.It?.action === 'function' ? window.It.id : null)).catch(() => null)
  return typeof id === 'string' && id === decodeURIComponent(slug)
}

const stackSent = path.join(STACK_LOGS, 'usage.received.jsonl')
/** Every batch the stack's It has sent so far: each request is three lines, of which the third is what it carried. */
const fromTheStack = () =>
  readFileSync(stackSent, 'utf8')
    .split('\n')
    .filter((_, n) => n % 3 === 2)
    .flatMap((text) => {
      try {
        return [JSON.parse(text)]
      } catch {
        return []
      }
    })

// How much the stack's log held when this run began. The stack may have served runs before
// this one, and what one of those left in it is not to stand in for what this one must have caused.
const serviceLog = path.join(STACK_LOGS, 'service.log')
const begun = statSync(serviceLog, { throwIfNoEntry: false })?.size ?? 0
/** The events in a piece of a log: each is one line of JSON that begins with its name. */
const eventsIn = (text) => {
  const events = []
  for (const line of text.split('\n')) {
    const at = line.indexOf('{"event":')
    if (at < 0) continue
    // The backend's lines are printed quoted, and the service's as they are
    const said = line.slice(at).replace(/'$/, '')
    try {
      events.push(JSON.parse(said.slice(0, said.lastIndexOf('}') + 1)))
    } catch {}
  }
  return events
}
/** What the part of the service that shows pages has written down since this run began, read back from the stack's log. */
const shown = () => (existsSync(serviceLog) ? eventsIn(readFileSync(serviceLog).subarray(begun).toString('utf8')) : [])
/** How often that part has been told that a display's showings are over, by the display's id: it writes down each time it is. */
const toldItIsOver = (display) => shown().filter((e) => e.event === 'control.revoke' && e.d === display).length
/**
 * What a showing's address gives at the first asking after the part of It that shows pages was
 * told that its display's showings are over. `before` is how often it had been told so before
 * whatever ended them. A showing ends at once, so nothing is waited for but the telling, and
 * the address is asked once: an address that still gave something then is not asked again
 * until it does not.
 */
async function onceToldItIsOver(display, before, url, ms = 20_000) {
  const told = Boolean(display && (await until(() => toldItIsOver(display) > before, ms, 50)))
  return { told, gives: await servedAt(url) }
}

// The backend program keeps what It's functions write down, and what each of them failed with,
// where only its administrator can read it. The run reads it as that, with the key in It's
// settings, all the while: it is kept with everything else the run wrote down, where the same
// check reads it, and what it says happened is looked at when the run is done.
const adminKey = JSON.parse(readFileSync(path.join(A, 'service.json'), 'utf8')).adminKey
const backendLog = path.join(KEPT, 'backend.log')
const backendSaid = []
/** Every function the backend has run since the run began, by its name, with when: its own record says each, a question that only read something among them. */
const backendRan = []
/**
 * Every function the backend ran that failed, by its name, the id of the request it ran for and
 * what it failed with, as its own record says. That is what shows that a query the site wrote
 * of as a failure was one the backend ran out of time on, and not something else.
 */
const backendFailed = []
let backendFrom = Date.now()
let backendKept = true
let readingBackend = false
async function readBackend() {
  if (readingBackend) return
  readingBackend = true
  try {
    const answered = await fetch(`${STACK.api}/api/stream_function_logs?cursor=${backendFrom}`, {
      headers: { authorization: `Convex ${adminKey}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (!answered.ok) return
    const { entries, newCursor } = await answered.json()
    let text = ''
    // As it is kept, each line begins with when it was written
    let dated = ''
    const wrote = (e, line) => {
      text += line
      dated += `${typeof e.timestamp === 'number' ? new Date(e.timestamp * 1000).toISOString() : '(no time)'} ${line}`
    }
    for (const e of entries ?? []) {
      if (typeof e.timestamp === 'number') backendRan.push({ ran: String(e.identifier ?? e.udfPath ?? ''), at: e.timestamp * 1000 })
      for (const line of e.logLines ?? []) wrote(e, `${e.identifier ?? e.udfPath ?? ''}: ${typeof line === 'string' ? line : JSON.stringify(line)}\n`)
      if (e.error) {
        wrote(e, `${e.identifier ?? e.udfPath ?? ''}: failed: ${String(e.error).replace(/\n/g, ' ')}\n`)
        backendFailed.push({ ran: String(e.identifier ?? e.udfPath ?? ''), requestId: String(e.requestId ?? ''), error: String(e.error) })
      }
    }
    if (text) {
      try {
        appendFileSync(backendLog, dated)
      } catch {
        backendKept = false
      }
      backendSaid.push(...eventsIn(text))
    }
    if (typeof newCursor === 'number') backendFrom = newCursor
  } catch {
    // The service is stopped and started again in the run: what the backend says next is read then
  } finally {
    readingBackend = false
  }
}
const backendReader = setInterval(() => void readBackend(), 1500)
/**
 * Whether the backend has run a function since a moment, by its own record of what it ran.
 * That is how the run knows that something it started has got as far as asking the backend.
 */
async function ranSince(name, since) {
  await readBackend()
  return backendRan.some((one) => one.ran === name && one.at >= since)
}
/**
 * Starts an agent waiting, as `it wait` does, and gives it back once it is there to be given a
 * click: it has told the connector of its machine what it waits for, and has asked the backend
 * what is waiting, which is the last thing it does before it waits. A click made before that
 * could go another way than the check means. `answered` is what it prints when a click
 * comes, or how it failed: it is given its handler the moment it is started, so that one that
 * failed before it was looked at does not end the run where it stood. One that has ended
 * before it came to wait is given back as it is, for the check that reads what it answered.
 */
async function waitingAgent(folder, words, options) {
  const since = Date.now()
  let ended = false
  const answered = it(folder, ['wait', ...words], options)
    .catch((e) => ({ failed: e.message }))
    .finally(() => {
      ended = true
    })
  // With a page named it asks what waits on that page, and with none what waits for its own conversation
  const asks = words.includes('--id') ? 'delivery:waiting' : 'delivery:waitingFor'
  await awaited(
    'an agent that was started to wait did not get as far as asking what was waiting',
    async () => ended || (await ranSince(asks, since)),
    30_000,
    50,
  )
  return { answered }
}
/**
 * When the backend last wrote down that a code was refused, if it did within the last minute.
 * It writes that down once a minute at most, however many codes it refuses. A stack that
 * served a run a moment ago may have written one down in that minute, and the first code this
 * run is refused would then go unwritten, with why.
 */
async function codeLastRefusedAt() {
  let last
  const asked = Date.now()
  let from = asked - 60_000
  // What it wrote down is read in pieces, up to the moment it was asked: the service asks the
  // backend something every second, so there is always something newer
  for (let piece = 0; piece < 20; piece++) {
    const read = await fetch(`${STACK.api}/api/stream_function_logs?cursor=${from}`, {
      headers: { authorization: `Convex ${adminKey}` },
      signal: AbortSignal.timeout(3000),
    })
      .then((answered) => (answered.ok ? answered.json() : null))
      .catch(() => null)
    for (const entry of read?.entries ?? [])
      if ((entry.logLines ?? []).some((line) => String(line).includes('"event":"code.refused"'))) last = Math.max(last ?? 0, entry.timestamp * 1000)
    if (!read?.entries?.length || !(read.newCursor > from)) break
    from = read.newCursor
    if (from >= asked) break
  }
  return last
}

// Codex, wherever one of the run's programs looks for it, is a stand-in that notes how it was
// called. So a click meant for Codex's own queue never reaches a real Codex, and what the
// connector put on its command line can be read back: the words of each call, in order.
const codexCalls = () =>
  appCalls()
    .filter((call) => call.app === 'codex')
    .map((call) => call.args)
/** The words Codex's own queue was called with, each time it was. */
const queuedInCodex = () => codexCalls().filter((args) => args[0] === 'queue')

/** Starts the service of a machine that joined, which is its connector and nothing else: It itself runs on the machine it joined. */
function startConnector(h, extraEnv = {}) {
  const child = spawn(COMMAND[0], [...COMMAND.slice(1), 'serve'], {
    env: { ...itEnv(h), ...extraEnv },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  child.log = ''
  child.stderr.on('data', (d) => (child.log += d))
  children.push(child)
  return child
}
/**
 * Takes the lock Codex takes on a conversation's file on Windows, as Rust's File::try_lock takes
 * it: the file opened for reading and writing and shared with every program for all three, and
 * then LockFileEx, to itself and without waiting, over every byte from the first. The program
 * that holds it is one of the run's, stopped with the connectors at the end. Resolves once it holds
 * the lock.
 */
const HOLDS_AS_CODEX = `$ErrorActionPreference = 'Stop'
$file = [System.IO.File]::Open($env:E2E_LOCK_FILE, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]'ReadWrite, Delete')
Add-Type -Namespace ItE2e -Name Kernel32 -MemberDefinition '[DllImport("kernel32.dll", SetLastError = true)] public static extern bool LockFileEx(Microsoft.Win32.SafeHandles.SafeFileHandle file, uint flags, uint reserved, uint lengthLow, uint lengthHigh, ref System.Threading.NativeOverlapped overlapped);'
$overlapped = New-Object System.Threading.NativeOverlapped
if (-not [ItE2e.Kernel32]::LockFileEx($file.SafeFileHandle, 3, 0, [uint32]::MaxValue, [uint32]::MaxValue, [ref]$overlapped)) { exit 3 }
[Console]::Out.WriteLine('holding')
[Console]::Out.Flush()
Start-Sleep -Seconds 3600
`
function holdAsCodex(file) {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(HOLDS_AS_CODEX, 'utf16le').toString('base64')], {
      env: { ...process.env, E2E_LOCK_FILE: file },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    holders.push(child)
    let said = ''
    child.stdout.on('data', (bytes) => {
      said += bytes
      if (said.includes('holding')) resolve(child)
    })
    child.stderr.on('data', (bytes) => {
      said += bytes
    })
    child.once('error', reject)
    child.once('exit', (code) => reject(new Error(`what takes the lock Codex takes ended with ${code} before it held it: ${said.slice(-300)}`)))
  })
}
/** Asks the connector something the way an add-on does: over its socket (or port), with its token. */
function askConnector(h, p, body, { token } = {}) {
  const c = JSON.parse(readFileSync(path.join(h, 'connector.json'), 'utf8'))
  const where = c.socket ? { socketPath: c.socket } : { host: '127.0.0.1', port: c.port }
  const text = body ? JSON.stringify(body) : undefined
  const method = body ? 'POST' : 'GET'
  // Over the socket the token is shown; over a port it never is, and the request is sealed with it
  const nonce = randomBytes(16).toString('hex')
  const proof = c.socket
    ? { 'x-it-token': token ?? c.token }
    : {
        'x-it-nonce': nonce,
        'x-it-mac': createHmac('sha256', token ?? c.token)
          .update(`${nonce}\n${method}\n${p}\n${text ?? ''}`)
          .digest('hex'),
      }
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        ...where,
        path: p,
        method,
        headers: { ...proof, 'content-type': 'application/json', ...(text ? { 'content-length': Buffer.byteLength(text) } : {}) },
      },
      (res) => {
        let out = ''
        res
          .on('data', (d) => (out += d))
          .on('end', () => {
            // Over a port the answer is sealed too: whether this one was is noted for the checks
            if (!c.socket)
              sealedAnswers.push(res.headers['x-it-mac'] === createHmac('sha256', c.token).update(`${nonce}\n${res.statusCode}\n${out}`).digest('hex'))
            resolve(res.statusCode === 200 ? JSON.parse(out) : { status: res.statusCode })
          })
      },
    )
    req.on('error', reject)
    if (text) req.write(text)
    req.end()
  })
}
const sealedAnswers = []
/** Stands in for an add-on: asks the connector for one conversation's clicks, as the real ones do. */
function addon(h, harness, session) {
  /** The receipt each click was last offered with. */
  const receipts = new Map()
  return {
    // With receipts, as the add-ons ask: each click comes with the receipt of the taking the
    // connector holds it by, and is said to be with the agent by the receipt it was last offered with
    clicks: async () => {
      const answer = await askConnector(h, `/clicks?harness=${harness}&session=${encodeURIComponent(session)}&receipts=1`)
      for (const c of answer?.clicks ?? []) if (typeof c.receipt === 'string') receipts.set(c.id, c.receipt)
      return answer
    },
    ack: (ids) => askConnector(h, '/ack', { ids, receipts: ids.map((id) => receipts.get(id) ?? null) }),
    became: (next) => askConnector(h, '/session', { harness, session: next, was: session }),
    health: () => askConnector(h, '/health'),
  }
}
/**
 * An add-on that goes on asking its connector for clicks, once a second as a real one does,
 * and keeps what each asking was answered: when it was sent, and the clicks it was given. An
 * asking that could not be made is not kept, and the next is made all the same.
 * `given` is every click it has been given, each once, by its id. `askedSince` waits until it
 * has asked a number of times after a moment and been answered each time, which is how the
 * run knows that a click on its way to the add-on at that moment has been handed to it by
 * now: an asking sets the connector to look for the conversation's clicks, and the one after
 * it is given whatever that found.
 */
function asking(mod) {
  const askings = []
  let stopped = false
  let next
  let underWay = Promise.resolve()
  const ask = () => {
    const sent = Date.now()
    underWay = Promise.resolve()
      .then(() => mod.clicks())
      .then(
        (answered) =>
          askings.push({ sent, clicks: Array.isArray(answered?.clicks) ? answered.clicks : [], ...(Array.isArray(answered?.clicks) ? {} : { odd: answered }) }),
        () => {},
      )
      .finally(() => {
        if (!stopped) next = setTimeout(ask, 1000)
      })
  }
  ask()
  return {
    askings,
    given: () => [...new Map(askings.flatMap((one) => one.clicks).map((click) => [click.id, click])).values()],
    /** Every answer that was no list of clicks. */
    odd: () => askings.filter((one) => 'odd' in one).map((one) => one.odd),
    /** The first asking, of those sent after a moment, that was given a click: with every click it was given. */
    firstGiven: (since = 0) => askings.find((one) => one.sent >= since && one.clicks.length > 0),
    askedSince: (since, times = 2) =>
      awaited('an add-on that was asking its connector was not answered', () => askings.filter((one) => one.sent >= since).length >= times, 20_000, 50),
    /** Asks no more, once the asking that is under way has been answered. */
    stop: async () => {
      stopped = true
      clearTimeout(next)
      await underWay
    },
  }
}
/**
 * Listens to what a tab and the backend say to each other over the tab's live connection,
 * from now on, and tells when the tab has been given the answer to a question it keeps asked
 * there, by the question's name. The site has then got what it asked to be kept told of, and
 * hears of whatever changes it from that moment. It is begun before the tab is taken to the site.
 */
function keptToldOf(tab) {
  const answered = new Set()
  const read = (text) => {
    try {
      return JSON.parse(String(text))
    } catch {
      return undefined
    }
  }
  const onConnection = (connection) => {
    if (!new URL(connection.url()).pathname.endsWith('/sync')) return
    const asked = new Map()
    const parts = []
    const told = (said) => {
      if (said?.type !== 'Transition') return
      for (const change of said.modifications ?? []) if (change.type === 'QueryUpdated' && asked.has(change.queryId)) answered.add(asked.get(change.queryId))
    }
    connection.on('framesent', ({ payload }) => {
      const said = read(payload)
      if (said?.type === 'ModifyQuerySet') for (const change of said.modifications ?? []) if (change.type === 'Add') asked.set(change.queryId, change.udfPath)
    })
    connection.on('framereceived', ({ payload }) => {
      const said = read(payload)
      // A long answer comes in parts, which are read once the last of them is there
      if (said?.type !== 'TransitionChunk') return told(said)
      parts.push(said.chunk)
      if (said.partNumber === said.totalParts - 1) told(read(parts.splice(0).join('')))
    })
  }
  tab.on('websocket', onConnection)
  return { has: (name) => answered.has(name), stop: () => tab.off('websocket', onConnection) }
}
/**
 * Listens to a tab's live connection from now on, and tells how many deadlines for sending a click
 * again the tab has been given: asked for, answered, and the answer in hand, which the tab has
 * once the backend has told it of everything up to the moment of that answer. Begun before the
 * tab is taken to the site.
 */
function deadlinesGiven(tab) {
  const read = (text) => {
    try {
      return JSON.parse(String(text))
    } catch {
      return undefined
    }
  }
  const at = (ts) => Buffer.from(String(ts), 'base64').readBigUInt64LE(0)
  let given = 0
  const onConnection = (connection) => {
    if (!new URL(connection.url()).pathname.endsWith('/sync')) return
    const asked = new Set()
    const answered = []
    const parts = []
    let reached = -1n
    const settle = () => {
      for (let i = answered.length - 1; i >= 0; i--) if (answered[i] <= reached) given += answered.splice(i, 1).length
    }
    connection.on('framesent', ({ payload }) => {
      const said = read(payload)
      if (said?.type === 'Mutation' && /replayGrant$/.test(String(said.udfPath))) asked.add(said.requestId)
    })
    connection.on('framereceived', ({ payload }) => {
      let said = read(payload)
      if (said?.type === 'TransitionChunk') {
        parts.push(said.chunk)
        if (said.partNumber !== said.totalParts - 1) return
        said = read(parts.splice(0).join(''))
      }
      if (said?.type === 'MutationResponse' && asked.delete(said.requestId) && said.success) answered.push(at(said.ts))
      if (said?.type === 'Transition') reached = at(said.endVersion.ts)
      settle()
    })
  }
  tab.on('websocket', onConnection)
  return { count: () => given, stop: () => tab.off('websocket', onConnection) }
}
/** Keeps every address a tab is taken to from now on, in the order it went there, by its path on the site. */
function addressesOf(tab) {
  const went = []
  const note = (frame) => {
    if (frame === tab.mainFrame()) went.push(new URL(frame.url()).pathname)
  }
  tab.on('framenavigated', note)
  return { went, stop: () => tab.off('framenavigated', note) }
}
const reachable = (i) => Boolean(i.socket) || i.port > 0

/**
 * The frame a tab has a page in, if it has one at this moment. Its address is read off the
 * frame: it is whatever the site gave the frame, away from the site's own, and ends in the
 * version and the page's first file.
 */
const shownFrame = async (p, site = APP) => {
  // Of the page that is in sight. The one that was open before it may be kept in the tab, out of
  // sight, and the still copy the site draws a page's picture from is in no page's place
  const boxes = await p.$$('.mount iframe:not([data-away])').catch(() => [])
  for (const box of boxes.reverse()) {
    const f = await box.contentFrame().catch(() => null)
    if (f && /^https?:\/\//.test(f.url()) && new URL(f.url()).origin !== site && /\/v\/\d+\/index\.html$/.test(new URL(f.url()).pathname)) return f
  }
  return undefined
}
/** The same, for where a page has already been seen to be shown: a tab that has none stops the run with a sentence. */
const frameOf = async (p, site = APP) => {
  const frame = await shownFrame(p, site)
  if (!frame) throw new Error(`no page is shown in the tab at ${new URL(p.url()).pathname}`)
  return frame
}
/**
 * The frame a tab is showing a page in, waited for. A page is shown once the site has put its
 * frame there and called it shown, which it does when It's script in the page has said hello;
 * the page has loaded in that frame at its showing's own address; and it is the page, and the
 * version, that was asked for. Nothing short of that proves there is a frame to read: the site
 * says other things about a page, such as how its last action fared, before it has shown it.
 * A page that is not shown in time stops the run with a sentence that says how far it got.
 */
async function pageIn(p, { id, version, site = APP, ms = 20_000 } = {}) {
  let got = 'the site had put no frame there'
  const frame = await until(async () => {
    if ((await p.locator('.mount iframe[data-shown="true"]:not([data-away])').count()) !== 1) return undefined
    got = 'the site called its frame shown, and no page had loaded in it at a showing’s address'
    const f = await shownFrame(p, site)
    if (!f) return undefined
    got = 'a page had loaded in the frame, and It was not there in it'
    const is = await f.evaluate(() => (typeof window.It?.action === 'function' ? { id: window.It.id, version: window.It.version } : null))
    if (!is) return undefined
    got = `the frame held version ${is.version} of the page ${is.id}`
    if ((id !== undefined && is.id !== id) || (version !== undefined && is.version !== version)) return undefined
    // During an update the old frame can be the one marked shown while the new one already
    // knows its version. Wait for the handover before checking the replacement's controls.
    if (
      version !== undefined &&
      !(await p.locator('.mount iframe:not([data-away])').evaluateAll((frames) => frames.length === 1 && frames[0].dataset.shown === 'true'))
    ) {
      got += ', but the site had not finished replacing the previous frame'
      return undefined
    }
    return f
  }, ms)
  if (!frame)
    throw new Error(
      `${id ? `the page ${id}${version === undefined ? '' : `, at version ${version},`}` : 'a page'} was not shown in the tab at ${new URL(p.url()).pathname} within ${Math.round(ms / 1000)} seconds: ${got}`,
    )
  return frame
}
/** A content policy as its directives, each with what it allows. */
const policyOf = (header) =>
  Object.fromEntries(
    String(header ?? '')
      .split(';')
      .map((directive) => directive.trim().split(/\s+/))
      .filter(([name]) => name)
      .map(([name, ...allowed]) => [name, allowed]),
  )
/** A policy written out with its directives in order and what each allows in order, so that two that say the same read the same. */
const spelled = (policy) =>
  Object.keys(policy)
    .sort()
    .map((name) => [name, ...[...policy[name]].sort()].join(' '))
    .join('; ')
/** Whether a policy says exactly what it is meant to: every directive that is meant, each allowing exactly what is meant, and no other directive. */
const saysExactly = (header, meant) => spelled(policyOf(header)) === spelled(meant)
/**
 * Everything a port of this machine says to bytes sent to it just as they are, down to what is
 * no request at all: the status and the headers of each answer it gives, in order, until it
 * closes the connection or has said nothing more for a while. None, where it says nothing.
 */
const saidTo = (port, bytes, ms = 2500) =>
  new Promise((resolve) => {
    const pieces = []
    const socket = net.connect(port, '127.0.0.1')
    let over = false
    const done = () => {
      if (over) return
      over = true
      socket.destroy()
      const answers = []
      // An answer begins where a line says its status, and its headers run to the first empty line
      for (const [, status, lines] of Buffer.concat(pieces)
        .toString('latin1')
        .matchAll(/(?:^|\r\n)HTTP\/1\.[01] (\d{3})[^\r\n]*\r\n((?:[^\r\n]+\r\n)*)\r\n/g))
        answers.push({
          status: Number(status),
          headers: Object.fromEntries(
            lines
              .split('\r\n')
              .filter(Boolean)
              .map((line) => [line.slice(0, line.indexOf(':')).toLowerCase(), line.slice(line.indexOf(':') + 1).trim()]),
          ),
        })
      resolve(answers)
    }
    socket.setTimeout(ms, done)
    socket.on('connect', () => socket.write(bytes))
    socket.on('data', (piece) => pieces.push(piece))
    for (const ending of ['end', 'close', 'error']) socket.on(ending, done)
  })
/** What a page's frame is allowed, and nothing else: its scripts, its forms, its dialogs, windows it opens, which leave the sandbox as ordinary tabs, downloads, and holding the pointer. */
const PAGE_MAY = ['allow-scripts', 'allow-forms', 'allow-modals', 'allow-popups', 'allow-popups-to-escape-sandbox', 'allow-downloads', 'allow-pointer-lock']
/** The whole policy every answer from where pages are shown carries, for a site reached at this address: the box a page is kept in, and that only that site may frame it. */
const pagesPolicy = (site) => ({ sandbox: PAGE_MAY, 'frame-ancestors': [site] })
/** The hosts of the players and maps the site hosts over a page, each named exactly and over https: It's fixed list of them. */
const PLAYERS = [
  'https://www.youtube.com',
  'https://www.youtube-nocookie.com',
  'https://player.vimeo.com',
  'https://open.spotify.com',
  'https://w.soundcloud.com',
  'https://www.google.com',
  'https://maps.google.com',
  'https://www.openstreetmap.org',
  'https://player.twitch.tv',
]
/** The whole policy every answer of the site carries, for a site reached at this address whose pages are shown at that one. */
const sitePolicy = (site, pages) => ({
  'default-src': ["'self'"],
  'script-src': ["'self'"],
  'style-src': ["'self'"],
  'img-src': ["'self'"],
  'connect-src': ["'self'", site.replace(/^http/, 'ws')],
  'frame-src': [pages, ...PLAYERS],
  'worker-src': ["'self'"],
  'manifest-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'none'"],
  'form-action': ["'none'"],
  'frame-ancestors': ["'none'"],
})
/**
 * The live connections that a listener of the run's own passes through, and the closing of that
 * listener. Its server waits for each of them and ends none by itself. So one that is still there
 * when whoever asked for it is long gone is ended here, and it is said what each of its ends had
 * heard by then: a run once stood still at such a moment until its time was up.
 */
function carriedBy(server) {
  const live = new Set()
  return {
    add(socket, through) {
      const ends = { socket, through }
      live.add(ends)
      for (const end of [socket, through])
        end
          .on('error', () => {
            socket.destroy()
            through.destroy()
          })
          .on('close', () => socket.destroyed && through.destroyed && live.delete(ends))
    },
    async close(ms = 5000) {
      const closed = new Promise((resolve) => server.close(resolve))
      server.closeAllConnections()
      await until(() => live.size === 0, ms, 20)
      const heard = (end) => (end.destroyed ? 'was closed' : end.readableEnded ? 'had heard its end' : 'had heard nothing')
      for (const { socket, through } of live) {
        console.log(
          `  note  a live connection was still passed through ${ms / 1000} seconds after that was to end: the end of whoever asked ${heard(socket)}, the door's ${heard(through)}`,
        )
        socket.destroy()
        through.destroy()
      }
      await Promise.race([closed, sleep(ms)])
    },
  }
}
/**
 * A way through to the door on which the run can keep an answer back: a listener of the run's
 * own on this machine that passes on to the door whatever it is asked, and passes back whatever
 * the door answers. Told to, it keeps back the answer to the next request that names a given
 * function, until it is told to let it go: the door has answered by then, and whoever asked has
 * not heard. A machine that is told to reach It there is none the wiser.
 */
async function wayThrough(door) {
  const to = new URL(door)
  let wanted = null
  const server = http.createServer((req, res) => {
    const asked = []
    req
      .on('data', (piece) => asked.push(piece))
      .on('end', () => {
        const body = Buffer.concat(asked)
        const passedOn = http.request(
          { host: to.hostname, port: to.port, path: req.url, method: req.method, headers: { ...req.headers, host: to.host } },
          (answer) => {
            const answered = []
            answer
              .on('data', (piece) => answered.push(piece))
              .on('end', () => {
                const give = () => res.writeHead(answer.statusCode, answer.headers).end(Buffer.concat(answered))
                if (wanted && !wanted.kept && body.includes(wanted.names)) wanted.kept = give
                else give()
              })
          },
        )
        passedOn.on('error', () => res.destroy())
        passedOn.end(body)
      })
  })
  const carried = carriedBy(server)
  // A live connection is passed through as it is, byte for byte, once it has been asked for by the door's own name
  server.on('upgrade', (req, socket, head) => {
    const through = net.connect(Number(to.port), to.hostname, () => {
      const lines = Object.entries({ ...req.headers, host: to.host }).map(([name, value]) => `${name}: ${value}`)
      through.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`)
      through.write(head)
      socket.pipe(through).pipe(socket)
    })
    carried.add(socket, through)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    /** Keeps back the answer to the next request whose body names this function. */
    keepBack: (names) => {
      wanted = { names, kept: null }
    },
    /** Whether that answer has come from the door, and is being kept. */
    keeping: () => Boolean(wanted?.kept),
    /** Lets the answer go to whoever asked, if one is kept, and keeps none back from then on. */
    letGo: () => {
      const give = wanted?.kept
      wanted = null
      give?.()
    },
    close: () => carried.close(),
  }
}
/**
 * A way to the door from another of this machine's own addresses: a listener of the run's own
 * that a browser is told to make its requests through, and that makes each of them from the
 * address given. To the door, that browser is somebody at another address than everything else
 * the run sends from, and what the door counts against it is counted against nothing else.
 */
async function wayFrom(localAddress) {
  /** Where a request goes: to this machine at the address every address of its own reaches it by, and from the address given. */
  const to = (host, port) => ({ host: ['localhost', '127.0.0.1'].includes(host) ? '127.0.0.1' : host, port: Number(port), localAddress })
  const server = http.createServer((req, res) => {
    const asked = new URL(req.url)
    const passedOn = http.request(
      { ...to(asked.hostname, asked.port || 80), path: `${asked.pathname}${asked.search}`, method: req.method, headers: req.headers },
      (answer) => {
        res.writeHead(answer.statusCode, answer.headers)
        answer.pipe(res)
      },
    )
    passedOn.on('error', () => res.destroy())
    req.pipe(passedOn)
  })
  const carried = carriedBy(server)
  // A live connection is asked for as a tunnel, and passed through as it is
  server.on('connect', (req, socket, head) => {
    const [host, port] = req.url.split(':')
    const through = net.connect(to(host, port), () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      through.write(head)
      socket.pipe(through).pipe(socket)
    })
    carried.add(socket, through)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    /** What a browser is told to make its requests through, this machine's own names among them. */
    proxy: { server: `http://127.0.0.1:${server.address().port}`, bypass: '<-loopback>' },
    close: () => carried.close(),
  }
}
/**
 * A listener of the run's own at another address of this machine, which is another site to a
 * browser. It notes everything it is asked for. Asked for `/frames?<address>`, it answers with
 * a page that frames that address; asked for a script, with one that would leave a mark.
 */
async function anotherSite() {
  const asked = []
  const server = http.createServer((req, res) => {
    asked.push(req.url)
    const url = new URL(req.url, 'http://another.site')
    if (url.pathname === '/frames')
      return res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(`<!doctype html><title>Another site</title><iframe id="framed" src="${url.search.slice(1).replace(/"/g, '')}"></iframe>`)
    if (url.pathname.endsWith('.js')) return res.writeHead(200, { 'content-type': 'text/javascript' }).end('window.ranFromAnotherSite = true\n')
    res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' }).end('from another site\n')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    asked,
    close: () => {
      server.closeAllConnections()
      return new Promise((resolve) => server.close(resolve))
    },
  }
}
/**
 * What becomes of an address when a page of another site frames it, in a tab of a browser: how
 * the address answered the browser, how much of what it answered with is shown in the frame,
 * and whether the browser said that it kept the answer out of the frame, in the words given.
 * The browser has done with the frame once it has said so, or has put the answer there.
 */
async function framedBy(other, browser, address, shows, keepsOut) {
  const since = Date.now()
  const saidSo = () => browser.problems.some((problem) => problem.own && problem.at >= since && keepsOut.test(problem.says))
  const tab = await browser.context.newPage()
  try {
    const answered = tab
      .waitForResponse((r) => r.url() === address, { timeout: 15_000 })
      .then(
        (r) => r.status(),
        () => 'no answer',
      )
    await tab.goto(`${other.origin}/frames?${address}`)
    const status = await answered
    const inTheFrame = () => tab.frameLocator('#framed').locator(shows).count()
    await until(async () => saidSo() || (await inTheFrame()) > 0, 15_000, 50)
    return { answered: status, shown: await inTheFrame(), keptOut: saidSo() }
  } finally {
    await tab.close()
  }
}
/**
 * The token a paired browser is given, asked for as the site asks, with what it says of the
 * session: one of the credentials a run holds. A tab that has not answered in half a minute is
 * waited for no more: the run stops there, and says what its browser had asked for and not
 * been answered, which is what the tab is waiting on.
 */
// The door gives one session thirty tokens at once and one more each second, and tells a
// browser that asks for more to wait. The site's own pages ask for theirs as they load. So the
// run's own askings, which are many where it looks at one browser again and again, are kept to
// a part of that: ten in any twenty seconds for one browser, and an asking that would be the
// eleventh waits its turn. Without this a run on a fast machine was once told to wait in the
// middle of a check, which then read the browser as not paired.
const askedOf = new WeakMap()
async function unhurried(context) {
  const times = askedOf.get(context) ?? []
  askedOf.set(context, times)
  for (;;) {
    const now = Date.now()
    while (times.length && now - times[0] > 20_000) times.shift()
    if (times.length < 10) break
    await sleep(times[0] + 20_050 - now)
  }
  times.push(Date.now())
}
async function sessionOf(p) {
  await unhurried(p.context())
  const late = Symbol('late')
  const s = await Promise.race([
    p.evaluate(() => fetch('/session/token', { method: 'POST', headers: { 'x-it-site': '1' } }).then(async (r) => ({ status: r.status, ...(await r.json()) }))),
    sleep(30_000).then(() => late),
  ])
  if (s === late) {
    const its = opened.find((b) => b.context === p.context())
    throw new Error(
      `a tab at ${new URL(p.url()).pathname} that was asked whether its browser is paired did not answer in half a minute. Its browser had asked for, and not been answered: ${its?.unanswered().join('; ') || 'nothing'}`,
    )
  }
  noteSecret('a browser’s token', s.token)
  return s
}
/**
 * What a browser's cookies earn when a token is asked for with them, as the site asks: one
 * cookie, or all that a browser holds. The token is one of the credentials a run holds.
 * `answer` is the whole of what was answered, for what it does to the browser's cookies.
 */
async function tokenWith(cookies) {
  const answer = await plain(`${APP}/session/token`, { method: 'POST', headers: { 'x-it-site': '1', origin: APP, cookie: [cookies].flat().join('; ') } })
  const said = answer.status === 200 ? JSON.parse(answer.text) : {}
  noteSecret('a browser’s token', said.token)
  return { status: answer.status, token: said.token, session: said.session, role: said.role, answer }
}
/** Asks for a session to be ended as the site asks when a browser signs out: with the cookies the browser holds, and naming the session. */
const ending = (cookies, body) =>
  plain(`${APP}/session/end`, {
    method: 'POST',
    headers: { 'x-it-site': '1', origin: APP, 'content-type': 'application/json', cookie: [cookies].flat().join('; ') },
    body: JSON.stringify(body),
  })
/**
 * A browser that is only a script: the code in a pairing address is redeemed over HTTP, as the
 * site redeems it, and the cookie it is answered with is kept here. It holds a session, and
 * never opens the site or registers as a display. `holding` is the cookies the browser held
 * when it was paired, which it sends as a browser would. `redeemed` is the whole of what the
 * code was answered with.
 */
async function pairedByScript(address, { holding = [] } = {}) {
  const redeemed = await plain(`${APP}/session/redeem`, {
    method: 'POST',
    headers: { 'x-it-site': '1', origin: APP, 'content-type': 'application/json', ...(holding.length ? { cookie: holding.join('; ') } : {}) },
    body: JSON.stringify({ code: new URL(address).hash.slice(1) }),
  })
  // The new session's cookie is the first the answer sets. After it come the clearings of those that are over
  const cookie = String(redeemed.headers['set-cookie']?.[0] ?? '').split(';')[0]
  noteSecret('a browser’s session', cookie.slice(cookie.indexOf('=') + 1))
  return redeemed.status === 200 ? { cookie, redeemed, ...(await tokenWith(cookie)) } : { cookie, redeemed, status: redeemed.status }
}
/** A code a paired browser asks for, as the owner's does on its Displays and Machines pages: one that pairs a screen, or one that joins a machine. One of the credentials a run holds. */
async function codeFrom(browser, forWhat) {
  const made = await patiently(() => ask('mutation', forWhat === 'a machine' ? 'sessions:inviteMachine' : 'sessions:inviteScreen', {}, browser.token))
  if (typeof made.value?.code !== 'string') throw new Error(`a paired browser was given no code for ${forWhat} (${made.code ?? 'the answer held none'})`)
  noteSecret(forWhat === 'a machine' ? 'an invite for a machine' : 'a code that pairs a browser', made.value.code)
  return made.value.code
}
/**
 * What a code is said to be for, asked as the site asks before it uses one that came in its
 * address: the status, and with it `owner` or `screen` for a code that would pair a browser.
 * `at` is the site as whoever asks reaches it.
 */
const isFor = (code, at = APP) =>
  plain(`${at}/session/code`, {
    method: 'POST',
    headers: { 'x-it-site': '1', origin: at, 'content-type': 'application/json' },
    body: JSON.stringify(code === undefined ? {} : { code }),
  }).then((r) => `${r.status}${r.status === 200 ? ` ${JSON.parse(r.text).role}` : ''}`)
/** The name of the cookie one session is held in: every session's begins alike, and ends in the session's own id. */
/** How a session's cookie is kept, as the answer that sets it says: sent to the routes for a session and no others, out of any script's reach, never sent with a request another site caused, for a year. And how one is cleared. */
const SET_AS = 'HttpOnly; SameSite=Strict; Path=/session; Max-Age=31536000'
const CLEARED_AS = 'HttpOnly; SameSite=Strict; Path=/session; Max-Age=0'
/**
 * What an answer does to a browser's cookies, line by line: which session's cookie a line is
 * about, by the name the run gives that session, and whether the line sets it as a session's
 * cookie is set, or clears it. Nothing of what a cookie holds.
 */
const cookiesIn = (answer, sessions) =>
  (answer.headers['set-cookie'] ?? []).map((line) => {
    const [pair, ...kept] = line.split('; ')
    const [name, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]
    const whose = Object.keys(sessions).find((who) => cookieOf(sessions[who].session) === name) ?? 'a cookie under another name'
    if (value === '' && kept.join('; ') === CLEARED_AS) return `${whose} cleared`
    return /^[A-Za-z0-9_-]{43}$/.test(value) && kept.join('; ') === SET_AS ? `${whose} set` : `${whose} written in another way`
  })
/** What the backend answers a caller it refuses, or 'answered' when it does what was asked. */
const answerTo = async (kind, name, args, token) => {
  const said = await ask(kind, name, args, token)
  return said.ok ? 'answered' : said.code
}

/** What nothing but the CLI's own output may hold in full: a conversation's id is the agent's own to see, so the CLI may print it. */
const inFull = {}
/** Every place where what the run wrote down holds what it should not: each test machine's and browser's own record, what the CLI printed, what the backend kept, what was reported as usage, and the stack's log as it stands. */
async function whatIsHeld() {
  const held = await leaks([KEPT, ...stackLogs()])
  const notTheCli = readdirSync(KEPT)
    .filter((name) => !name.startsWith('cli.'))
    .map((name) => path.join(KEPT, name))
  held.found.push(
    ...(await leaks([...notTheCli, ...stackLogs().filter((file) => !path.basename(file).startsWith('cli.'))], inFull)).found.filter((f) =>
      Object.hasOwn(inFull, f.what),
    ),
  )
  return held
}
/** What a find of that kind is said as, when a check fails on it. */
const saidOf = (held) =>
  held.found
    .slice(0, 8)
    .map((f) => `${path.basename(f.file)}:${f.line} holds ${f.what}`)
    .join('; ')
/**
 * What a page or the site wrote to a browser's console that it should not have, by browser and
 * by kind. It was looked for in each thing as it was written, before the console was kept:
 * what is kept has had it taken out, and would not show it.
 */
const writtenToAConsole = () => opened.flatMap((b, i) => [...new Set(b.leaked)].map((what) => `the console of browser ${i + 1} was written ${what}`))

// What more than one part of the run uses
/** A showing's own address: where pages are shown, under a path made for that showing alone. */
const SHOWING = /^http:\/\/[^/]+:\d+\/s\/[A-Za-z0-9_-]{43}\/v\/(\d+)\/index\.html$/
/** An address at this machine's own name, by another of this machine's names. */
const byItsAddress = (url) => url.replace('//localhost:', '//127.0.0.1:')
/** The policies a set of answers carried, each once. */
const toldOf = (answers) => [...new Set(answers.map((r) => String(r.headers?.['content-security-policy'] ?? r.policy)))]
/** Where a machine's connector says add-ons can reach it, in the file it leaves for them, once it answers there. */
const connectorOf = async (h) => {
  const says = (await it(h, ['status'])).connector
  return says?.ok === true ? { ...JSON.parse(readFileSync(path.join(h, 'connector.json'), 'utf8')), says } : undefined
}
// The page that takes the microphone and the camera (e2e/fixtures/recorder)
const recSlug = `${slug}-recorder`
const recorderDir = path.join(root, 'e2e/fixtures/recorder')
const recOut = (tab) => tab.frameLocator('.mount iframe:not([data-away])').locator('#out')
/** Presses one of the page's buttons, as a person does, and says what the page then shows. */
const recPressed = async (tab, button, shows) => {
  await tab.frameLocator('.mount iframe:not([data-away])').locator(button).click()
  await recOut(tab).filter({ hasText: shows }).waitFor({ timeout: 30_000 })
  return recOut(tab).textContent()
}
// WebM begins with its own four bytes, Ogg, as Firefox records sound, with its own four letters, and an MP4, as Safari records, says so in its first box
const isRecordingFile = (bytes) =>
  bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) ||
  bytes.subarray(0, 4).toString('latin1') === 'OggS' ||
  bytes.subarray(4, 8).toString('latin1') === 'ftyp'

console.log(`site ${APP}, backend ${STACK.api}, browser ${BROWSER}`)
/** What became of a while with usage reporting turned off on a machine whose connector was running: how much had arrived before it and after, and what was kept to be sent. Null when that was not tried. */
let quietSince = null
// The agent whose conversation publishes in that while, and nowhere else in the run: whatever
// is reported of a page that agent published was counted while reporting was off
const QUIET_AGENT = 'hermes'
/** Every error the part of the service that shows pages has written down since the run began, which holds ids and codes only. */
const errorsOfTheService = () =>
  shown()
    .filter((e) => e.level === 'error')
    .map((e) => JSON.stringify(e))
/** What a run that stopped early did not try, for its last lines. */
let untried = ''

/** What every part begins from: a second machine that has joined, a page that is published, the owner's browser, and one that is not paired. */
async function begin() {
  // Before anything is started: a program of the run's that looks for Claude Code or for Codex
  // finds the stand-in, and the app itself is in no folder it looks in. Were that not so, the
  // run would be about to run the apps of whoever started it, and it stops here instead.
  const reaches = reachesAnApp(itEnv(STACK.home))
  if (reaches) throw new Error(`The run starts nothing: ${reaches}.`)
  check('whatever the run starts finds a stand-in where it looks for Claude Code or for Codex, and neither app itself in any folder it looks in', !reaches)
  // The first code this run is refused is one that was used, and the run asks at its end that
  // the backend wrote that down. Where the stack wrote one down within the last minute, for a
  // run before this one, the rest of that minute is waited out first.
  const refusedLately = await codeLastRefusedAt()
  const quietIn = refusedLately ? refusedLately + 61_000 - Date.now() : 0
  if (quietIn > 0) {
    console.log(
      `  wait  ${Math.ceil(quietIn / 1000)} seconds: the stack was refused a code a moment ago, by a run before this one, and writes that down once a minute`,
    )
    await sleep(quietIn)
  }
  // The run's machines are installed by no script and run by no person at a terminal, so the
  // note the install script leaves is left for them: without it they would count nothing
  for (const h of ['b', 'c']) toldAboutUsage(home(h))
  // ------------------------------------------------------------------
  section('This machine, and one that joins')
  const B = home('b')
  const a = JSON.parse(readFileSync(path.join(A, 'machine.json'), 'utf8'))
  check(
    'the machine It runs on was enrolled when It was set up, and keeps only its own key',
    typeof a.id === 'string' && typeof a.key?.d === 'string' && Object.keys(a).sort().join() === 'id,key,name' && existsSync(path.join(A, 'service.json')),
    Object.keys(a).join(),
  )
  const me = await it(A, ['whoami'])
  check('the machine knows who it is', me.name === STACK_MACHINE && me.id === a.id)
  const invite = await inviteMachine()
  const b = await join(B, OTHER, { invite: async () => invite })
  const joined = JSON.parse(readFileSync(path.join(B, 'machine.json'), 'utf8'))
  check(
    'a second machine joins with an invite, with a key of its own, as another of the person’s machines',
    b.machine &&
      b.machine !== a.id &&
      joined.at === APP &&
      typeof joined.key?.d === 'string' &&
      joined.key.d !== a.key.d &&
      !existsSync(path.join(B, 'service.json')),
    JSON.stringify(b),
  )
  const late = await it(home('late'), ['login', '--url', APP, '--code', invite, '--name', marked('e2e late'), '--no-setup']).then(
    () => 'joined',
    (e) => e.code,
  )
  check('and an invite joins one machine, once', late === 'unauthenticated' && !existsSync(path.join(home('late'), 'machine.json')), late)
  const throughTheDoor = await it(B, ['whoami']).then(
    (m) => m.name,
    (e) => `refused: ${e.message}`,
  )
  check('a machine that joined reaches It through the door, with nothing but its own folder', throughTheDoor === OTHER, throughTheDoor)
  check('a folder where It was never set up is told to run setup', (await refused(it(home('nobody'), ['list']))) === 'not_set_up')
  const version = await it(A, ['version'], { raw: true })
  const help = await it(A, ['help'], { raw: true })
  const unknown = await it(A, ['no-such-command'], { raw: true })
  check(
    'the program says its version, lists its commands, and refuses one it does not have',
    version.code === 0 &&
      /^\d+\.\d+\.\d+$/.test(JSON.parse(version.out).version) &&
      help.code === 0 &&
      /it create/.test(help.out + help.err) &&
      unknown.code === 2 &&
      /"code":"invalid"/.test(unknown.err),
    JSON.stringify({ version: version.out.slice(0, 80), help: help.code, unknown: unknown.err.slice(0, 120) }),
  )

  // ------------------------------------------------------------------
  section('Publishing')
  const made = await it(A, [
    'create',
    marked('Deploy plan'),
    '--id',
    slug,
    '--dir',
    fixture,
    '--state',
    `{"status":"${PRIVATE_MARK}waiting","kept":"${PRIVATE_MARK}state"}`,
  ])
  check('a folder is published as a page', made.id === slug && made.version === 1 && made.url === `${APP}/p/${slug}`, JSON.stringify(made))
  const listed = await it(A, ['list'])
  check(
    'the page is listed by the id the agent chose',
    listed.some((p) => p.id === slug && p.title === marked('Deploy plan')),
  )
  // What is uploaded for a file is held to what was declared for it. A version is begun as the
  // command begins one, with one file declared, and the service is then sent, under the grant
  // it gave: other bytes of the declared length under the declared checksum, a file that was
  // not declared, and the declared bytes with no grant. Each is refused, and a version whose
  // file never arrived as declared is not published. The declared bytes are then taken.
  const uslug = `${slug}-up`
  const declared = Buffer.from(`<h1>What was declared ${PRIVATE_MARK}bytes</h1>`)
  const tampered = Buffer.from(declared.toString().replace('declared', 'tampered'))
  const checksum = (bytes) => createHash('sha256').update(bytes).digest('hex')
  const asTheMachine = await machineToken(A)
  const begunByHand = await ask(
    'action',
    'publish:begin',
    { slug: uslug, title: marked('Uploaded by hand'), files: [{ path: 'index.html', size: declared.length, sha256: checksum(declared) }] },
    asTheMachine,
  )
  const grant = begunByHand.value?.upload?.grant
  noteSecret('a grant to upload a page’s files', grant)
  const sentUp = (name, bytes, by = grant) =>
    plain(`${begunByHand.value?.upload?.url}${name}`, {
      method: 'PUT',
      headers: { ...(by ? { authorization: `Bearer ${by}` } : {}), 'x-it-sha256': checksum(declared) },
      body: bytes,
    }).then(
      (r) => r.status,
      () => 'no answer',
    )
  const finishing = () => answerTo('action', 'publish:finish', { artifactId: begunByHand.value?.artifactId, version: begunByHand.value?.version }, asTheMachine)
  const uploads = {
    otherBytes: await sentUp('index.html', tampered),
    notDeclared: await sentUp('other.html', declared),
    noGrant: await sentUp('index.html', declared, null),
    finishedWithout: await finishing(),
    asDeclared: await sentUp('index.html', declared),
    finished: await finishing(),
  }
  check(
    'a file’s bytes are held to what was declared for it: other bytes of the same length, a file that was not declared, and an upload with no grant are each refused, a version whose file did not arrive as declared is not published, and the declared bytes are taken',
    begunByHand.ok &&
      tampered.length === declared.length &&
      JSON.stringify(uploads) ===
        JSON.stringify({ otherBytes: 400, notDeclared: 403, noGrant: 401, finishedWithout: 'invalid', asDeclared: 200, finished: 'answered' }) &&
      (await it(A, ['read', uslug])).version === 1,
    JSON.stringify({ begun: begunByHand.ok ? 'begun' : begunByHand.code, ...uploads }),
  )
  await it(A, ['delete', uslug])

  // ------------------------------------------------------------------
  section('A browser that is not paired')
  const one = began(await launch())
  const page = one.page
  // Each time it loads the site before it is paired, and each time the run asks as the site does
  nowNotPaired(one, 'a browser was opened that had not been paired yet', { asks: 8 })
  await page.goto(APP)
  const door = page.locator('main.door')
  check(
    'a browser that is not paired is shown how to pair it, and nothing else',
    (await until(() => door.isVisible())) && /it site/.test(await door.innerText()) && !(await paired(page)),
    (await page.evaluate(() => document.body.innerText).catch(() => '')).replace(/\s+/g, ' ').slice(0, 200),
  )
  await page.goto(`${APP}/p/${slug}`)
  check(
    'and is shown no page at a page’s address',
    (await until(() => door.isVisible())) && (await page.locator('iframe').count()) === 0 && !(await page.content()).includes('Deploy plan'),
  )
  const asNobody = await page.evaluate(
    async (id) => ({
      token: await fetch('/session/token', { method: 'POST', headers: { 'x-it-site': '1' } }).then((r) => r.status),
      throughTheDoor: await fetch('/api/query', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: 'artifacts:get', args: { slug: id }, format: 'json' }),
      }).then(
        async (r) => (r.ok && (await r.json()).status === 'success' ? 'answered' : `refused (${r.status})`),
        () => 'refused (blocked)',
      ),
    }),
    slug,
  )
  const atTheBackend = [
    await answerTo('query', 'artifacts:list'),
    await answerTo('query', 'artifacts:get', { slug }),
    await answerTo('mutation', 'sessions:inviteOwner'),
    // Nor the one that gives the ticket a page is opened with
    await answerTo('action', 'mounts:ticket', { mountId: '0'.repeat(32) }),
  ]
  check(
    'it is given no session, and no function answers it: not through the door, and not at the backend itself',
    asNobody.token === 401 && asNobody.throughTheDoor.startsWith('refused') && atTheBackend.every((said) => said === 'unauthenticated'),
    JSON.stringify({ asNobody, atTheBackend }),
  )
  const SAYS_NO = 'That code is wrong, has already been used, or has run out.'
  await page.goto(APP)
  await page.getByLabel('Pairing code').fill('abcd efgh ijkl mnop qrst')
  // The code is put to the door, which answers that it is refused
  await provoking(one, [{ says: refusedWith(401), of: exactly(`${APP}/session/redeem`), because: 'a wrong code was typed' }], async () => {
    await page.getByRole('button', { name: 'Pair this browser' }).click()
    check('a wrong code is refused, and the browser is told so', (await until(() => page.getByText(SAYS_NO).isVisible())) && !(await paired(page)))
  })
  // An agent's `it site`, with no browser paired yet, opens the pairing address in a browser on
  // this machine. The run names a stand-in for the system's opener, which writes down the words it
  // was given, so that no real browser is opened. Where this machine is one It takes to have
  // nobody at its screen, as a container or WSL is, nothing is to be opened.
  const opener = path.join(tmp, 'opener.mjs')
  const handedTo = path.join(tmp, 'opener-given.jsonl')
  writeFileSync(
    opener,
    `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(handedTo)}, JSON.stringify(process.argv.slice(2)) + '\\n')\n`,
  )
  const asAnAgent = {
    CODEX_THREAD_ID: 'e2e-opens-a-browser',
    IT_BROWSER_OPENER: JSON.stringify([process.execPath, opener]),
    // A run in CI is still to be taken for a person's machine here, and one started over SSH for one with a person at it
    ...Object.fromEntries(
      ['CI', 'CONTINUOUS_INTEGRATION', 'GITHUB_ACTIONS', 'GITLAB_CI', 'BUILDKITE', 'CIRCLECI', 'TF_BUILD', 'JENKINS_URL', 'TEAMCITY_VERSION'].map((name) => [
        name,
        '',
      ]),
    ),
    SSH_CONNECTION: '',
    SSH_TTY: '',
    SSH_CLIENT: '',
    ...(process.platform === 'linux' ? { DISPLAY: ':0' } : {}),
  }
  const screenless =
    process.platform === 'linux' &&
    Boolean(
      existsSync('/.dockerenv') ||
        existsSync('/run/.containerenv') ||
        process.env.container ||
        process.env.WSL_DISTRO_NAME ||
        /microsoft/i.test(os.release()) ||
        process.env.CODESPACES ||
        process.env.REMOTE_CONTAINERS ||
        process.env.GITPOD_WORKSPACE_ID ||
        process.env.CLOUD_SHELL,
    )
  const opening = await patiently(() => it(STACK.home, ['site'], { extraEnv: asAnAgent }))
  const askedAgain = await patiently(() => it(STACK.home, ['site'], { extraEnv: asAnAgent }))
  const openerGiven = () =>
    existsSync(handedTo)
      ? readFileSync(handedTo, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : []
  if (!screenless) await until(() => openerGiven().length > 0, 10_000)
  check(
    screenless
      ? 'an agent’s `it site` opens no browser where nobody is taken to be at the screen'
      : 'an agent’s `it site`, with no browser paired, opens the pairing address once, handed to the opener as one word, and says so, and asked again at once it opens nothing',
    screenless
      ? opening.opened === undefined && openerGiven().length === 0
      : opening.opened === true &&
          askedAgain.opened === undefined &&
          JSON.stringify(openerGiven()) === JSON.stringify([[opening.url]]) &&
          typeof opening.tell === 'string' &&
          opening.tell.includes('has just been opened at this url'),
    JSON.stringify({ opened: [opening.opened, askedAgain.opened], handed: openerGiven().map((words) => words.length) }),
  )
  // The browser opens the address it was given, as the person's browser would
  const pairs = screenless ? await ownerAddress() : opening.url
  await page.goto(pairs)
  check(
    'the address `it site` prints pairs the browser as the owner’s, and the code is gone from its address bar',
    (await until(() => paired(page), 20_000)) &&
      page.url() === `${APP}/` &&
      (await page.locator('header.bar nav a').allInnerTexts()).join() === 'Pages,Machines,Displays' &&
      (await sessionOf(page)).role === 'owner',
    (await page.evaluate(() => document.body.innerText).catch(() => '')).replace(/\s+/g, ' ').slice(0, 200),
  )
  nowPairedOrClosed(one)
  const stranger = began(await launch())
  // It is never paired: it loads the site twice, and the run asks as the site does
  nowNotPaired(stranger, 'a second browser was opened and never paired', { asks: 8 })
  // The site asks what the code in its address is for, and is answered that it is refused
  await provoking(
    stranger,
    [{ says: refusedWith(401), of: exactly(`${APP}/session/code`), because: 'an address whose code was used was opened' }],
    async () => {
      await stranger.page.goto(pairs)
      check(
        'and the code works once: the same address pairs no second browser',
        (await until(() => stranger.page.getByText(SAYS_NO).isVisible(), 15_000)) &&
          !(await paired(stranger.page)) &&
          (await sessionOf(stranger.page)).status === 401,
      )
    },
  )
  // Where the browser has been is looked at: the address it is at, the one before and the one after
  const strangerWas = [stranger.page.url()]
  await stranger.page.goBack().catch(() => {})
  strangerWas.push(stranger.page.url())
  await stranger.page.goForward().catch(() => {})
  strangerWas.push(stranger.page.url())
  check(
    'and a refused code is left neither in the address nor in the browser’s history',
    !strangerWas.some((url) => url.includes('#')),
    strangerWas.map((url) => url.replace(/#.*/, '#…')).join(', '),
  )
  await stranger.page.goto(APP)
  return { B, a, b, one, page, stranger, SAYS_NO }
}

/** Pages: how they are shown, what they may do, what is done on them, and how they change. */
async function pages({ B, one, page, stranger }) {
  // ------------------------------------------------------------------
  section('Showing')
  await page.goto(`${APP}/`)
  check('the site lists the page', await until(() => page.locator(`a.cover[href="/p/${slug}"]`).isVisible()))
  // Everything the first tab is answered from where pages are shown is noted, with the policy each answer carried
  const fromPages = []
  page.on('response', (r) => {
    if (new URL(r.url()).origin === APP) return
    void r.headerValue('content-security-policy').then(
      (policy) => fromPages.push({ origin: new URL(r.url()).origin, status: r.status(), policy: policy ?? '' }),
      () => {},
    )
  })
  await page.goto(`${APP}/p/${slug}`)
  const frame = page.frameLocator('.mount iframe:not([data-away])')
  const frameUrl = (await pageIn(page, { id: slug })).url()
  check('the page shows inside the site', await frame.locator('h1').isVisible())
  // Where pages are shown, as the site was reached: read off the frame the page is in
  const pages = new URL(frameUrl).origin
  check(
    'at an address of its own, away from the site’s, under a path that cannot be guessed and is that showing’s alone',
    SHOWING.test(frameUrl) && pages !== APP && SHOWING.exec(frameUrl)[1] === '1',
    frameUrl,
  )
  /** Runs something in whichever frame the first tab is showing a page in now. */
  const inShown = async (fn, arg) => (await frameOf(page)).evaluate(fn, arg)
  check(
    'its own script, stylesheet and image load',
    await until(() =>
      inShown(() => window.scriptLoaded === true && document.getElementById('logo').naturalWidth > 0 && getComputedStyle(document.body).marginLeft === '40px'),
    ),
  )
  check(
    'It is there before the page’s own script runs',
    await inShown(() => typeof window.It?.action === 'function' && window.It.id.startsWith('plan-') && window.It.version === 1),
  )
  check(
    'the starting state is bound into the page',
    await until(() => inShown((first) => document.getElementById('status').textContent === first, `${PRIVATE_MARK}waiting`)),
  )
  // The frame the site made, and what the browser was told with each answer for it
  const framed = await page.locator('.mount iframe:not([data-away])').evaluate((f) => ({ src: f.src, sandbox: f.getAttribute('sandbox') ?? '' }))
  const refusedThere = [
    await plain(`${pages}/`),
    await plain(`${pages}/v/1/index.html`),
    await plain(frameUrl.replace(/\/s\/[^/]+\//, `/s/${'A'.repeat(43)}/`)),
    await plain(`${pages}/open/not-a-ticket`),
  ]
  // The same four, and the page's own first file, asked for by another of this machine's names
  const byTheOtherName = [...[`${pages}/`, `${pages}/v/1/index.html`, `${pages}/open/not-a-ticket`].map(byItsAddress), byItsAddress(frameUrl)]
  const answeredThere = []
  for (const url of byTheOtherName) answeredThere.push(await plain(url))
  check(
    'every answer from where pages are shown carries one policy, whole: the page is kept in a box of its own, which is never the site’s origin and can never move the tab, and only the site may frame it. A page’s files carry it, and each refusal',
    fromPages.length >= 5 &&
      fromPages.every((r) => r.origin === pages && saysExactly(r.policy, pagesPolicy(APP))) &&
      refusedThere.every((r) => saysExactly(r.headers['content-security-policy'], pagesPolicy(APP))) &&
      spelled({ sandbox: framed.sandbox.split(/\s+/) }) === spelled({ sandbox: PAGE_MAY }),
    JSON.stringify([...toldOf(fromPages), ...toldOf(refusedThere), framed.sandbox]),
  )
  check(
    'and reached by another of this machine’s names, they carry the same, naming the site by that name',
    answeredThere.at(-1).status === 200 && answeredThere.every((r) => saysExactly(r.headers['content-security-policy'], pagesPolicy(byItsAddress(APP)))),
    JSON.stringify(toldOf(answeredThere)),
  )
  // What the door answers by itself where pages are shown, to whatever is sent there: a request
  // to a name that is not the machine's, one that names nobody, one with more headers than are
  // taken, a WebSocket, a tunnel, a method there is none of, and what is no request at all. A
  // browser would show any answer from that port as a document at the pages' own address, so
  // each one says that it is a sandboxed document, or nothing is answered at all.
  const pagesAt = new URL(pages)
  const named = `Host: ${pagesAt.host}\r\n`
  const sentThere = {
    'a request to another name': `GET / HTTP/1.1\r\nHost: other.invalid:${pagesAt.port}\r\nConnection: close\r\n\r\n`,
    'a request that names nobody': 'GET / HTTP/1.1\r\nConnection: close\r\n\r\n',
    'a request of the older kind that names nobody': 'GET / HTTP/1.0\r\n\r\n',
    'headers longer than are taken': `GET / HTTP/1.1\r\n${named}Cookie: x=${'A'.repeat(18_000)}\r\nConnection: close\r\n\r\n`,
    'a WebSocket asked for': `GET / HTTP/1.1\r\n${named}Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n\r\n`,
    'a body far longer than any is taken': `POST / HTTP/1.1\r\n${named}Content-Length: 1000000000\r\nConnection: close\r\n\r\n`,
    'a request that waits to be told to go on': `POST / HTTP/1.1\r\n${named}Expect: 100-continue\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
    'a tunnel asked for': `CONNECT ${pagesAt.host} HTTP/1.1\r\n${named}\r\n`,
    'a method there is none of': `XXXXX / HTTP/1.1\r\n${named}\r\n`,
    'a method the door does not take': `TRACE / HTTP/1.1\r\n${named}Connection: close\r\n\r\n`,
    'a header that is none': `GET / HTTP/1.1\r\n${named}Bad Header: x\r\n\r\n`,
    'a version there is none of': `GET / HTTP/9.9\r\n${named}\r\n`,
    'what is no request at all': Buffer.from([0x16, 0x03, 0x01, 0x02, 0x00, 0x01, 0x00, 0x01, 0xfc, 0x03, 0x03, 0x0d, 0x0a, 0x0d, 0x0a]),
  }
  const saidThere = await Promise.all(Object.entries(sentThere).map(async ([kind, bytes]) => [kind, await saidTo(Number(pagesAt.port), bytes)]))
  /** Whether an answer says it is a sandboxed document, allowed what a page's frame is and no more, that nothing but one site may frame, and sets no cookie. */
  const saysItIsBoxed = ({ headers }) => {
    const says = policyOf(headers['content-security-policy'])
    return spelled({ sandbox: says.sandbox ?? [] }) === spelled({ sandbox: PAGE_MAY }) && says['frame-ancestors']?.length === 1 && !('set-cookie' in headers)
  }
  // Nobody is told to go on before they are answered: what is said there carries no policy, so
  // a request that waits for it is answered as it stands, once, like any other
  const statusesThere = Object.fromEntries(saidThere.map(([kind, answers]) => [kind, answers.map((answer) => answer.status).join() || 'nothing']))
  check(
    'whatever is sent to where pages are shown, down to what is no request at all, the door answers once at most, and an answer says it is a sandboxed document that sets no cookie: a request to another name, a method the door does not take and a request that waits to be told to go on are answered so, and what it cannot answer so it answers with nothing',
    saidThere.every(([, answers]) => answers.length <= 1 && answers.every(saysItIsBoxed)) &&
      statusesThere['a request to another name'] === '421' &&
      statusesThere['a method the door does not take'] === '405' &&
      /^[2-5]\d\d$/.test(statusesThere['a request that waits to be told to go on']),
    JSON.stringify({
      statuses: statusesThere,
      notBoxed: saidThere
        .filter(([, answers]) => !answers.every(saysItIsBoxed))
        .map(([kind, answers]) => [kind, answers[0]?.headers['content-security-policy'] ?? 'no policy']),
    }),
  )
  // And a browser holds a page to it. A page of another site frames the address the page is
  // shown at, which answers it as it answers anyone who has the address, and nothing of the
  // page is put in that frame
  const anotherOne = await anotherSite()
  // The browser keeps what the address answers out of that frame, and says that it did
  const keepsAPageOut = againstPolicy(`Framing '${pages}/'`, `frame-ancestors ${APP}`)
  const framedElsewhere = await provoking(stranger, [{ says: keepsAPageOut, because: 'another site framed the address a page is shown at' }], () =>
    framedBy(anotherOne, stranger, frameUrl, 'h1', keepsAPageOut),
  )
  check(
    'a page of another site that frames the address a page is shown at is answered, and is shown nothing of the page: the browser keeps it out of that frame',
    framedElsewhere.answered === 200 && framedElsewhere.shown === 0 && framedElsewhere.keptOut,
    JSON.stringify(framedElsewhere),
  )
  await anotherOne.close()
  // What a page has of the browser's, asked from inside it. Each thing is tried, and what became of the try is noted
  // The page asks the site for the browser's session and for a function's answer, which the
  // browser will not let it read, and for the live connection, which the door refuses it
  const askedOfTheSite = during(one, [
    { says: notLetRead(`${APP}/session/token`), because: 'a page asked the site for the browser’s session' },
    { says: notMade('ERR_FAILED'), of: exactly(`${APP}/session/token`), because: 'the browser gave the page no answer about the session' },
    { says: notLetRead(`${APP}/api/query`), because: 'a page asked the site for a function’s answer' },
    { says: notMade('ERR_FAILED'), of: exactly(`${APP}/api/query`), because: 'the browser gave the page no answer from a function' },
    { says: noConnectionTo(APP), because: 'a page asked the door for the live connection' },
  ])
  const has = await inShown(async (site) => {
    const tried = (fn) => {
      try {
        return String(fn())
      } catch (e) {
        return `refused: ${e.name}`
      }
    }
    const asked = (ask) =>
      ask().then(
        (r) => (typeof r === 'string' ? r : `answered ${r.status}`),
        (e) => `refused: ${e.name}`,
      )
    localStorage.setItem('kept', 'by the page')
    return {
      origin: self.origin,
      cookie: tried(() => document.cookie),
      settingOne: tried(() => {
        // biome-ignore lint/suspicious/noDocumentCookie: setting one this way is the very thing a page is to be refused
        document.cookie = 'mine=1'
        return document.cookie
      }),
      databases: tried(() => typeof indexedDB.open('mine')),
      caches: await asked(async () => `answered ${(await caches.keys()).length}`),
      leaving: await asked(async () => navigator.serviceWorker.register('left-behind.js').then(() => 'registered')),
      keptForNow: localStorage.getItem('kept'),
      inItsAddress: /[?#]/.test(location.href),
      theSite: tried(() => window.parent.location.href),
      theSitesStorage: tried(() => window.parent.localStorage.length),
      referrer: document.referrer,
      session: await asked(() => fetch(`${site}/session/token`, { method: 'POST', headers: { 'x-it-site': '1' }, credentials: 'include' })),
      call: await asked(() =>
        fetch(`${site}/api/query`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'include',
          body: '{"path":"artifacts:list","args":{},"format":"json"}',
        }),
      ),
      live: await new Promise((resolve) => {
        const ws = new WebSocket(`${site.replace(/^http/, 'ws')}/api/1.0.0/sync`)
        ws.onopen = () => resolve('opened')
        ws.onerror = () => resolve('refused')
        setTimeout(() => resolve('no answer'), 5000)
      }),
    }
  }, APP).catch((e) => ({ threw: String(e) }))
  askedOfTheSite()
  check(
    'a page’s origin is nobody’s: it cannot read or set a cookie, and has no database, cache or script of the browser’s to leave anything in',
    has.origin === 'null' &&
      has.cookie?.startsWith('refused') &&
      has.settingOne.startsWith('refused') &&
      has.databases.startsWith('refused') &&
      has.caches.startsWith('refused') &&
      has.leaving.startsWith('refused') &&
      has.inItsAddress === false,
    JSON.stringify(has),
  )
  check(
    'it cannot read the site that frames it, ask for the browser’s session, call a function or open the live connection',
    has.theSite?.startsWith('refused') &&
      has.theSitesStorage.startsWith('refused') &&
      has.referrer === '' &&
      has.session.startsWith('refused') &&
      has.call.startsWith('refused') &&
      has.live === 'refused',
    JSON.stringify(has),
  )
  const itsSession = (await sessionOf(page)).session
  const aYearOn = Date.now() / 1000 + 31_536_000
  const browsersCookies = (await one.context.cookies()).map((c) =>
    [
      c.name === cookieOf(itsSession) ? 'the cookie named for its session' : 'a cookie under another name',
      /^[A-Za-z0-9_-]{43}$/.test(c.value) ? 'which holds a session’s secret' : 'which holds something else',
      `for ${c.path}`,
      c.httpOnly ? 'out of any script’s reach' : 'in reach of a script',
      c.sameSite,
      Math.abs(c.expires - aYearOn) < 86_400 ? 'kept for a year' : 'kept for another while',
    ].join(', '),
  )
  check(
    'showing a page leaves no cookie: the only one the browser holds is its own session’s, named for that session, which goes to the routes for it and nowhere else',
    browsersCookies.length === 1 &&
      browsersCookies[0] ===
        'the cookie named for its session, which holds a session’s secret, for /session, out of any script’s reach, Strict, kept for a year',
    browsersCookies.join('; '),
  )
  const again = await plain(framed.src)
  check(
    'the ticket that opened the page opens nothing a second time',
    /\/open\/[^/]+$/.test(framed.src) && again.status === 401 && again.bytes === 0,
    again.status,
  )
  check(
    'and the service wrote down that it was tried twice',
    await until(() => shown().some((e) => e.event === 'ticket.refused' && e.reason === 'already_used'), 15_000),
  )
  // The page asks for a file of another version, which is not at its showing's address, and
  // tries to take its tab elsewhere, which the browser does not let a page in that frame do
  const triedFromInside = during(one, [
    {
      says: refusedWith(404),
      of: exactly(`${pages}/s/[a showing’s address]/v/2/index.html`),
      showing: showingOf((await frameOf(page)).url()),
      because: 'a page asked for the first file of another version',
    },
    { says: mayNotLeave(`${APP}/p/${slug}`), because: 'a page tried to take its tab elsewhere' },
  ])
  const inside = await inShown(async () => ({
    big: await window.It.action('too-big', { text: 'x'.repeat(40_000) }).then(
      () => 'accepted',
      () => 'refused',
    ),
    otherVersion: await fetch('../2/index.html').then(
      (r) => r.status,
      () => 'refused',
    ),
    part: await fetch('img/e2e-private-logo.svg', { headers: { range: 'bytes=0-9' } }).then(async (r) => `${r.status} ${(await r.arrayBuffer()).byteLength}`),
    away: (() => {
      try {
        // An address on this machine where nothing listens: a tab that did leave would reach nobody
        window.top.location = 'http://127.0.0.1:9/'
        return 'allowed'
      } catch {
        return 'refused'
      }
    })(),
  })).catch((e) => ({ threw: String(e) }))
  // The browser says by itself that it refused each of the two, and the tab is looked at once it has
  const saidItRefused = await triedFromInside.said()
  triedFromInside()
  check(
    'from inside, a page cannot send more than an action may carry, read another version, or take the tab elsewhere',
    inside.big === 'refused' && inside.otherVersion === 404 && inside.away === 'refused' && saidItRefused && page.url() === `${APP}/p/${slug}`,
    JSON.stringify({ ...inside, saidItRefused, tabAt: new URL(page.url()).pathname }),
  )
  check('and may ask for part of a file', inside.part === '206 10', inside.part)
  // The same page shown again is another showing, and what the page kept in the first is not in it
  await page.goto(`${APP}/p/${slug}`)
  const shownAgain = (await pageIn(page, { id: slug })).url()
  check(
    'shown again, the page is at another address, and has nothing of what it kept for itself the first time',
    has.keptForNow === 'by the page' && SHOWING.test(shownAgain) && shownAgain !== frameUrl && (await inShown(() => localStorage.getItem('kept'))) === null,
    shownAgain,
  )
  // A page's files are at its showing's own path and nowhere else
  const atItsOwn = await plain(new URL('app.js', shownAgain).href)
  const refusals = {
    'at the root': (await plain(`${pages}/v/1/app.js`)).status,
    'under a path nobody was given': (await plain(new URL('app.js', shownAgain).href.replace(/\/s\/[^/]+\//, `/s/${'A'.repeat(43)}/`))).status,
    'as another version': (await plain(new URL('../2/app.js', shownAgain).href)).status,
    'by a ticket that is none': refusedThere[3].status,
  }
  check(
    'a page’s files are given at its showing’s own path, and at any other path are refused, with no bytes',
    atItsOwn.status === 200 &&
      atItsOwn.bytes > 0 &&
      Object.values(refusals).every((status) => status === 401 || status === 404) &&
      refusedThere.every((r) => r.bytes === 0),
    JSON.stringify({ 'at its own': atItsOwn.status, ...refusals }),
  )

  // Another page, shown at the same time in another tab of the same browser. It has a file the
  // first has not, and the first is asked from inside for what it can find of the other.
  const oslug = `${slug}-o`
  const otherPage = path.join(tmp, 'other-page')
  mkdirSync(otherPage)
  writeFileSync(path.join(otherPage, 'index.html'), `<h1>Other ${PRIVATE_MARK}page</h1><script src="only-here.js"></script>`)
  writeFileSync(path.join(otherPage, 'only-here.js'), 'window.onlyHere = true\n')
  await it(A, ['create', marked('Other page'), '--id', oslug, '--dir', otherPage])
  const beside = await one.context.newPage()
  await beside.goto(`${APP}/p/${oslug}`)
  const theOthers = (await pageIn(beside, { id: oslug })).url()
  // A channel that every document of one origin shares. The page listens on it, and is listening
  // before the other page says anything there.
  await inShown(() => {
    window.heardFromTheOther = 'nothing'
    window.betweenPages = new BroadcastChannel('between-pages')
    window.betweenPages.onmessage = () => {
      window.heardFromTheOther = 'heard'
    }
  })
  // The other page keeps something and speaks on the channel, and listens there itself on a
  // second channel of its own, which is told whatever any document of its origin says. Once it
  // has heard itself, what it said has gone to everyone it goes to.
  const theOtherHeardItself = await (await frameOf(beside)).evaluate(
    () =>
      new Promise((resolve) => {
        localStorage.setItem('kept', 'by the other page')
        window.listensToItself = new BroadcastChannel('between-pages')
        window.listensToItself.onmessage = () => resolve(true)
        setTimeout(() => resolve(false), 10_000)
        new BroadcastChannel('between-pages').postMessage('from the other page')
      }),
  )
  // The page asks, where its own files are, for a file that only the other page has
  const askedForTheOthers = during(one, [
    {
      says: refusedWith(404),
      of: exactly(`${pages}/s/[a showing’s address]/v/1/only-here.js`),
      showing: showingOf((await frameOf(page)).url()),
      because: 'a page asked for another page’s file at its own address',
    },
  ])
  const between = await inShown(async () => {
    const tried = (fn) => {
      try {
        return String(fn())
      } catch (e) {
        return `refused: ${e.name}`
      }
    }
    return {
      // The other page's file, asked for where this page's own files are
      theOthersFile: await fetch('only-here.js').then(
        (r) => r.status,
        () => 'refused',
      ),
      whereTheSiteIs: tried(() => window.parent.location.href),
      kept: localStorage.getItem('kept'),
      heard: window.heardFromTheOther,
    }
  })
  askedForTheOthers()
  const theOthersOwn = await (await frameOf(beside)).evaluate(() => window.onlyHere === true && fetch('only-here.js').then((r) => r.status))
  // What leaves a page says nothing of where it is shown. The page asks for something at
  // another address, which is a listener of the run's own on this machine, in each way a page
  // may: a fetch, a picture, and a link that is followed in a window of its own. And what the
  // site has said to the page since it loaded is looked through for an address.
  const leavesWith = []
  const elsewhere = http.createServer((req, res) => {
    leavesWith.push({ asked: req.url, referer: req.headers.referer ?? null })
    res.writeHead(204).end()
  })
  await new Promise((resolve) => elsewhere.listen(0, '127.0.0.1', resolve))
  await inShown(async (to) => {
    await fetch(`${to}/fetched`, { mode: 'no-cors' }).catch(() => {})
    await new Promise((resolve) => {
      const picture = new Image()
      picture.onload = picture.onerror = resolve
      picture.src = `${to}/pictured`
    })
    const link = Object.assign(document.createElement('a'), { href: `${to}/followed`, target: '_blank', textContent: 'elsewhere' })
    document.body.append(link)
    link.click()
    link.remove()
  }, `http://127.0.0.1:${elsewhere.address().port}`)
  // Each of the three has left the page once the listener has been asked for it
  await until(() => ['/fetched', '/pictured', '/followed'].every((asked) => leavesWith.some((left) => left.asked === asked)), 15_000, 50)
  const heardFromTheSite = await inShown(() => window.heardFromTheSite)
  elsewhere.closeAllConnections()
  await new Promise((resolve) => elsewhere.close(resolve))
  // The window the link opened is closed again
  for (const opened_ of one.context.pages()) if (opened_ !== page && opened_ !== beside) await opened_.close().catch(() => {})
  check(
    'two pages shown at once in one browser are at the same port, at paths of their own, and one’s path does not lead to the other’s files',
    SHOWING.test(theOthers) &&
      new URL(theOthers).origin === pages &&
      theOthers.split('/')[4] !== shownAgain.split('/')[4] &&
      theOthersOwn === 200 &&
      between.theOthersFile === 404,
    JSON.stringify({ theOthers, theOthersOwn, theOthersFile: between.theOthersFile }),
  )
  check(
    'and one cannot see the site they are both shown in, hear the other, or read what it kept: each is alone in the browser',
    between.whereTheSiteIs.startsWith('refused') && between.kept === null && theOtherHeardItself && between.heard === 'nothing',
    JSON.stringify({ ...between, theOtherHeardItself }),
  )
  check(
    'nothing tells a page where another is shown, or tells anyone else where it is: what leaves it for another address says nothing of where it came from, and nothing the page’s own script hears from the site holds an address',
    ['/fetched', '/pictured', '/followed'].every((asked) => leavesWith.some((left) => left.asked === asked)) &&
      leavesWith.every((left) => left.referer === null) &&
      Array.isArray(heardFromTheSite) &&
      !heardFromTheSite.some((said) => /\/s\/|\/open\/|https?:/.test(said)),
    JSON.stringify({ leavesWith, heardFromTheSite }),
  )
  await beside.close()
  await it(A, ['delete', oslug])

  // Links out of a page, as an agent writes them and as a person clicks them. Another site is a
  // listener of the run's own on this machine, which answers every address with a page. The page
  // is given a plain link to it, with no target; a link to It's own site in a tab of its own,
  // which a sandboxed tab refuses to load, since the site sends Cross-Origin-Opener-Policy; a
  // link to one of its own files in a tab of its own; and a button that asks It to open an
  // address. Each is clicked in the page as a person clicks.
  const linkedTo = []
  const linked = http.createServer((req, res) => {
    linkedTo.push({ asked: req.url, referer: req.headers.referer ?? null })
    // A document that gives its frame another name than the page gave it
    const renames = req.url === '/renames' ? '<script>window.name = "moved"</script>' : ''
    res
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end(`<!doctype html><title>Another site</title><link rel="icon" href="data:,"><h1>Another site</h1>${renames}`)
  })
  await new Promise((resolve) => linked.listen(0, '127.0.0.1', resolve))
  const out = `http://127.0.0.1:${linked.address().port}`
  await page.goto(`${APP}/p/${slug}`)
  const linking = await pageIn(page, { id: slug })
  await linking.evaluate(
    ({ out, app }) => {
      const links = document.createElement('p')
      links.id = 'links-out'
      links.innerHTML = `<a id="out-plain" href="${out}/plain">another site</a> <a id="out-site" href="${app}/" target="_blank">It</a> <a id="out-own" href="index.html" target="_blank">its own file</a> <button id="out-open" type="button">open</button>`
      document.body.append(links)
      document.getElementById('out-open').addEventListener('click', () => window.It.open(`${out}/opened`))
    },
    { out, app: APP },
  )
  /** Clicks something in the page as a person would, and gives what the tab that opened shows: where it is, whether that is a showing's address, its origin, and whether it has an opener. */
  const tabFrom = async (selector) => {
    const opened = one.context.waitForEvent('page', { timeout: 15_000 }).catch(() => null)
    await page.frameLocator('.mount iframe:not([data-away])').locator(selector).click()
    const tab = await opened
    if (!tab) return { opened: false }
    await tab.waitForLoadState('load').catch(() => {})
    const seen = await tab
      .evaluate(() => ({ origin: window.origin, opener: window.opener !== null, title: document.title }))
      .catch((err) => ({ unread: String(err.message).split('\n')[0] }))
    const at = tab.url()
    await tab.close()
    return { opened: true, at: at.replace(/\/s\/[^/]+\//, '/s/…/'), showing: SHOWING.test(at), ...seen }
  }
  const plainTab = await tabFrom('#out-plain')
  const pageAfter = await linking
    .evaluate(() => ({
      links: document.getElementById('links-out') !== null,
      it: typeof window.It?.action === 'function',
      rel: document.getElementById('out-plain').getAttribute('rel'),
    }))
    .catch((err) => ({ unread: String(err.message).split('\n')[0] }))
  check(
    'a plain link in a page to another site, with no target, opens that site in an ordinary tab of its own with no opener, and the page stays as it was',
    plainTab.at === `${out}/plain` &&
      plainTab.origin === out &&
      plainTab.opener === false &&
      SHOWING.test((await frameOf(page)).url()) &&
      pageAfter.links === true &&
      pageAfter.it === true &&
      pageAfter.rel === 'noopener noreferrer',
    JSON.stringify({ plainTab, pageAfter }),
  )
  const siteTab = await tabFrom('#out-site')
  check(
    'a link in a page to It’s own site opens the site in an ordinary tab, where a sandboxed one would refuse it, with no opener',
    siteTab.at === `${APP}/` && siteTab.origin === APP && siteTab.opener === false,
    JSON.stringify(siteTab),
  )
  // It's script in the page says hello to the site that framed it, and in a tab by itself there is none: the browser says that its message had nowhere to go
  const ownTab = await provoking(
    one,
    [
      {
        says: /^Failed to execute 'postMessage' on 'DOMWindow': The target origin provided \('[^']+'\) does not match the recipient window's origin \('null'\)\.$/,
        times: 50,
        may: true,
        because: 'a page’s own file was opened in a tab of its own, where It’s script in it says hello to a site that is not there',
      },
    ],
    () => tabFrom('#out-own'),
  )
  check(
    'a link in a page to one of its own files, in a tab of its own, opens it there sandboxed as the page is',
    ownTab.showing === true && ownTab.origin === 'null' && ownTab.opener === false,
    JSON.stringify(ownTab),
  )
  const openTab = await tabFrom('#out-open')
  check(
    'It.open, called from a click in the page, opens the address in an ordinary tab of its own with no opener',
    openTab.at === `${out}/opened` && openTab.origin === out && openTab.opener === false,
    JSON.stringify(openTab),
  )
  // A window the page's own script opens is opened as well, and the page is given no handle on it
  const handed = one.context.waitForEvent('page', { timeout: 15_000 }).catch(() => null)
  const handle = await linking.evaluate((to) => window.open(to) === null, `${out}/scripted`)
  const scripted = await handed
  await scripted?.close()
  check(
    'and a window the page’s own script opens gives the page no handle on it, and every way out tells the other site nothing of where the page is',
    handle === true &&
      Boolean(scripted) &&
      ['/plain', '/opened', '/scripted'].every((asked) => linkedTo.some((left) => left.asked === asked)) &&
      linkedTo.every((left) => left.referer === null),
    JSON.stringify({ handle, scripted: Boolean(scripted), linkedTo }),
  )
  // Frames of the other site's in the page, as a link's target finds them: by the name each goes
  // by now, as the browser's own lookup says, which nothing of the page's can stand in for. One
  // keeps the name the page gave it, one gives itself another, and one has none, and the page
  // makes a property that leads to the second under the name it gave it
  await linking.evaluate((out) => {
    document.body.insertAdjacentHTML(
      'beforeend',
      `<iframe name="out-frame" src="${out}/frame"></iframe><iframe name="out-moved" src="${out}/renames"></iframe><iframe id="out-unnamed" src="${out}/unnamed"></iframe>`,
    )
  }, out)
  await until(() => ['/frame', '/renames', '/unnamed'].every((asked) => linkedTo.some((left) => left.asked === asked)), 15_000, 50)
  await page.waitForTimeout(1500)
  const aimedAt = await linking.evaluate((out) => {
    const moved = [...document.querySelectorAll('iframe')].find((frame) => frame.name === 'out-moved').contentWindow
    Window.prototype['out-moved'] = moved
    let unnamed = -1
    for (let n = 0; n < window.length; n++) if (window[n] === document.getElementById('out-unnamed').contentWindow) unnamed = n
    const aims = {
      kept: 'out-frame',
      'renamed, by the name it was given': 'out-moved',
      'renamed, by the name it took': 'moved',
      'unnamed, by its number': String(unnamed),
    }
    const said = {}
    for (const [kind, target] of Object.entries(aims)) {
      const link = Object.assign(document.createElement('a'), { href: `${out}/aimed`, target, textContent: kind })
      document.body.append(link)
      // On its way to being followed, from the keyboard
      link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      said[kind] = [link.getAttribute('target'), link.getAttribute('rel')]
      link.remove()
    }
    delete Window.prototype['out-moved']
    for (const frame of document.querySelectorAll('iframe[name="out-frame"], iframe[name="out-moved"], #out-unnamed')) frame.remove()
    return said
  }, out)
  check(
    'a link aimed at a frame of another site’s in the page is followed there by the name the frame goes by now, with no hold as every link has, and aimed at any other name, a number or a name the page made to lead to a frame, opens a tab of its own with no hold either way',
    JSON.stringify(aimedAt.kept) === JSON.stringify(['out-frame', 'noopener noreferrer']) &&
      ['renamed, by the name it was given', 'renamed, by the name it took', 'unnamed, by its number'].every(
        (kind) => JSON.stringify(aimedAt[kind]) === JSON.stringify(['_blank', 'noopener noreferrer']),
      ),
    JSON.stringify(aimedAt),
  )
  // A plain link inside a closed shadow root, which hides what is in it from the rest of the
  // page: one a script made, and one declared in markup, which no script of the page's is given.
  // Neither can be reached by a locator, so each is clicked where it is drawn.
  await linking.evaluate((out) => {
    const made = document.createElement('div')
    made.id = 'closed-made'
    document.body.append(made)
    made.attachShadow({ mode: 'closed' }).innerHTML = `<a href="${out}/closed" style="display:block;padding:12px">inside a closed root</a>`
    const declared = document.createElement('div')
    declared.id = 'closed-declared'
    document.body.append(declared)
    // A declared root is attached to an element inside the markup, never to the one it is set on
    declared.setHTMLUnsafe(
      `<div><template shadowrootmode="closed"><a href="${out}/declared" style="display:block;padding:12px">declared closed</a></template></div>`,
    )
  }, out)
  /** Clicks where something in the page is drawn, as a person would. */
  const clickOn = async (selector) => {
    await page.frameLocator('.mount iframe:not([data-away])').locator(selector).scrollIntoViewIfNeeded()
    const box = await page.frameLocator('.mount iframe:not([data-away])').locator(selector).boundingBox()
    await page.mouse.click(box.x + 20, box.y + box.height / 2)
  }
  const closedOpened = one.context.waitForEvent('page', { timeout: 15_000 }).catch(() => null)
  await clickOn('#closed-made')
  const closedTab = await closedOpened
  await closedTab?.waitForLoadState('load').catch(() => {})
  const closedSeen = closedTab
    ? await closedTab.evaluate(() => ({ at: location.href, opener: window.opener !== null })).catch((err) => ({ unread: String(err.message).split('\n')[0] }))
    : null
  await closedTab?.close()
  const closedAfter = await linking.evaluate(() => document.getElementById('links-out') !== null).catch(() => false)
  check(
    'a plain link inside a closed shadow root that a script made opens in an ordinary tab of its own with no opener, and the page stays as it was',
    closedSeen?.at === `${out}/closed` && closedSeen.opener === false && closedAfter === true && SHOWING.test((await frameOf(page)).url()),
    JSON.stringify({ closedSeen, closedAfter }),
  )
  // The one declared in markup takes the frame itself to the other site. The site's policy
  // refuses it, and the browser says so in the site's console
  const shownBefore = (await frameOf(page)).url()
  const declaredOpened = one.context.waitForEvent('page', { timeout: 5000 }).catch(() => null)
  const backAgain = await provoking(
    one,
    [
      {
        // The pages' port comes first in what the site frames, and the players' hosts follow it
        says: againstPolicyBeginning(`Framing '${out}/'`, `frame-src ${pages}`),
        because: 'a link inside a closed shadow root declared in markup took the page’s frame to another site',
      },
    ],
    async () => {
      await clickOn('#closed-declared')
      return until(async () => {
        const now = await shownFrame(page)
        if (!now || now.url() === shownBefore || !SHOWING.test(now.url())) return undefined
        return (await now.evaluate(() => typeof window.It?.action === 'function').catch(() => false)) ? now.url() : undefined
      }, 20_000)
    },
  )
  const declaredTab = await declaredOpened
  await declaredTab?.close()
  check(
    'a plain link inside a closed shadow root declared in markup, which no script in the page can see, does not leave the page as an error page: the page is shown again',
    Boolean(backAgain),
    JSON.stringify({ backAgain: Boolean(backAgain), openedATab: Boolean(declaredTab) }),
  )
  linked.closeAllConnections()
  await new Promise((resolve) => linked.close(resolve))

  // Forty tabs, opened ten at a time and all left open: more than a person is likely to have
  // open at once
  const many = []
  const manyFrames = []
  // Batches may use up the token allowance on a fast machine. A refused tab retries.
  // Slower batches can refill the allowance and load every page without a refusal.
  // No oftener than the browser was seen to ask for a token while they were open
  let tokensAsked = 0
  const tokenAsked = (request) => {
    if (request.method() === 'POST' && request.url() === `${APP}/session/token`) tokensAsked += 1
  }
  one.context.on('request', tokenAsked)
  // On a slow runner the same burst can also find the backend too busy to answer in time: the
  // door says 502 or the backend 500 for a token, and the backend's limit of a second on a
  // function fails a tab's query of its notifications. The site asks again for a token by
  // itself, and a tab whose query failed loads itself again, so these are excused here, in
  // these tabs: the failed query only where the backend's own record has it running out of
  // time on that request, and only in a tab that is seen to come back from it. The failed query
  // is excused in one more place, where a machine asks too fast. And ten tabs that report
  // themselves at once can have the backend close the live connection of some of them, each of
  // which connects again. A tab that lost its asking for its page to that twice says so, and asks again.
  const toldToWait = during(one, [
    { says: refusedWith(429), of: exactly(`${APP}/session/token`), times: () => tokensAsked, may: true, because: 'forty tabs asked for tokens in batches' },
    { says: refusedWith(502), of: exactly(`${APP}/session/token`), times: () => tokensAsked, may: true, because: 'the door found the backend busy' },
    { says: refusedWith(500), of: exactly(`${APP}/session/token`), times: () => tokensAsked, may: true, because: 'the backend was too busy to make a token' },
    notificationsRanOutOfTime(APP, { times: () => tokensAsked, because: 'the backend ran out of time on the notifications', failed: backendFailed }),
    sentAsBackendClosed(one, 'a tab sent something as the backend closed its live connection'),
    openingLostAsBackendClosed(one, APP, 'a tab asked twice for its page as the backend closed its live connection'),
  ])
  for (let batch = 0; batch < 4; batch++) {
    const more = await Promise.all(Array.from({ length: 10 }, () => one.context.newPage()))
    many.push(...more)
    // A tab whose page is not shown in time has no frame, and is counted below as one that is not there
    manyFrames.push(
      ...(await Promise.all(
        more.map(async (tab) => {
          await tab.goto(`${APP}/p/${slug}`)
          return pageIn(tab, { id: slug, ms: 40_000 }).catch(() => null)
        }),
      )),
    )
  }
  const manyShown = manyFrames.map((f) => f?.url() ?? '')
  const manyAlive = await Promise.all(
    manyFrames.map((f) =>
      f
        ? f.evaluate(() =>
            fetch('app.js').then(
              (r) => r.status,
              () => 0,
            ),
          )
        : 0,
    ),
  )
  check(
    'forty pages are shown one after another and are all there at once, each at an address of its own',
    new Set(manyShown.filter((url) => SHOWING.test(url))).size === 40 &&
      manyAlive.every((status) => status === 200) &&
      (await inShown(() => fetch('app.js').then((r) => r.status))) === 200,
    `${new Set(manyShown.filter(Boolean)).size} addresses; ${manyAlive.filter((status) => status === 200).length} answering`,
  )
  // Before any of them is closed, each tab whose notifications the backend ran out of time on, or
  // that sent something as its connection was closed, has to have come back by itself
  const manyNotBack = await toldToWait.backAgain(siteBack)
  check(
    'every tab whose notifications ran out of time, or whose live connection was closed as it sent something, while forty were opened came back by itself',
    manyNotBack === 0,
    `${manyNotBack} did not`,
  )
  await Promise.all(many.map((tab) => tab.close()))
  toldToWait()
  one.context.off('request', tokenAsked)

  // ------------------------------------------------------------------
  section('Fullscreen')
  {
    /** What the site has fullscreen: `site` for the whole of it, `frame` for the page's frame alone, and nothing for neither. */
    const fullscreenIs = () =>
      page.evaluate(() => (document.fullscreenElement === document.documentElement ? 'site' : document.fullscreenElement ? 'frame' : null))
    /** Whether It's bar is what is drawn in the middle of where it stands, and the page's frame what is drawn below it: a frame made fullscreen by itself would be drawn over both. */
    const barOnTop = () =>
      page.evaluate(() => {
        const bar = document.querySelector('.page-nav')?.getBoundingClientRect()
        if (!bar) return false
        const atBar = document.elementFromPoint(bar.left + bar.width / 2, bar.top + bar.height / 2)
        const below = document.elementFromPoint(innerWidth / 2, (bar.bottom + innerHeight) / 2)
        return Boolean(atBar?.closest('.page-nav')) && below?.matches('.mount iframe:not([data-away])') === true
      })
    /** Whether the page reads It as fullscreen, by It and by what any web page reads. */
    const pageSaysFullscreen = () => inShown(() => window.It.isFullscreen && document.fullscreenElement === document.documentElement)
    /**
     * A button in the page that does this when it is clicked, and says how it went: `It` calls
     * It.fullscreen(), `its own` asks for the page's document as any web page does, and `player`
     * asks for an element of the page.
     */
    const pageButton = (id, does) =>
      inShown(
        ([id, does]) => {
          document.getElementById(id)?.remove()
          let player = document.getElementById('player')
          if (!player) {
            player = Object.assign(document.createElement('div'), { id: 'player', textContent: 'player' })
            player.style.cssText = 'width:160px;height:90px;background:#123'
            document.body.append(player)
          }
          const button = Object.assign(document.createElement('button'), { id, textContent: id })
          button.addEventListener('click', () => {
            let asked
            if (does === 'It') asked = window.It.fullscreen()
            else if (does === 'its own') asked = document.documentElement.requestFullscreen()
            else asked = player.requestFullscreen()
            asked.then(
              () => (button.dataset.went = 'yes'),
              (err) => (button.dataset.went = String(err)),
            )
          })
          document.body.append(button)
        },
        [id, does],
      )
    const went = (id) => inShown((id) => document.getElementById(id)?.dataset.went ?? '', id)
    /** Whether the page's player is what the page reads as fullscreen, filling the page's frame. */
    const playerFills = () =>
      inShown(() => {
        const player = document.getElementById('player')
        const box = player.getBoundingClientRect()
        return document.fullscreenElement === player && box.width === innerWidth && box.height === innerHeight && player.hasAttribute('data-it-fullscreen')
      })
    // A page is made fullscreen only on a click in it, and not in the few seconds after a click on
    // the site itself or the moment after fullscreen ends, which the browser could be reporting instead
    const pastTheSitesClick = () => sleep(5500)
    const pastTheEnd = () => sleep(1500)
    const pastTheSecondPress = () => sleep(1000)
    const fullscreenButton = page.locator('.page-nav button[aria-label="Fullscreen"]')
    check('a page’s bar has a fullscreen button beside its other controls', (await fullscreenButton.count()) === 1 && (await fullscreenButton.isVisible()))
    await fullscreenButton.click()
    const byTheBar = (await until(async () => (await fullscreenIs()) === 'site', 5000)) && (await barOnTop()) && (await until(pageSaysFullscreen, 5000))
    check('the button makes the whole site fullscreen, with the bar still on top of the page, and the page is told', byTheBar, String(await fullscreenIs()))
    // The second of two presses there within a moment is taken for one with the first (web/src/press.ts)
    await pastTheSecondPress()
    await page.locator('.page-nav button[aria-label="Leave fullscreen"]').click()
    check(
      'and pressed again it leaves fullscreen, and the page is told',
      (await until(async () => (await fullscreenIs()) === null, 5000)) && (await until(async () => !(await inShown(() => window.It.isFullscreen)), 5000)),
    )
    await pastTheSitesClick()
    await pageButton('by-it', 'It')
    await frame.locator('#by-it').click()
    check(
      'It.fullscreen() from a click in the page makes the whole site fullscreen, with the bar still on top',
      (await until(async () => (await went('by-it')) === 'yes', 5000)) && (await fullscreenIs()) === 'site' && (await barOnTop()),
      `${await went('by-it')}, ${await fullscreenIs()}`,
    )
    await inShown(() => window.It.exitFullscreen())
    check('and It.exitFullscreen() leaves it', await until(async () => (await fullscreenIs()) === null, 5000), String(await fullscreenIs()))
    await pastTheEnd()
    await pageButton('its-own', 'its own')
    await frame.locator('#its-own').click()
    check(
      'a page’s own requestFullscreen() on its document is given It’s fullscreen in place of the frame’s, so the bar stays on top',
      (await until(async () => (await went('its-own')) === 'yes', 5000)) &&
        (await fullscreenIs()) === 'site' &&
        (await barOnTop()) &&
        (await pageSaysFullscreen()),
      `${await went('its-own')}, ${await fullscreenIs()}`,
    )
    await inShown(() => document.exitFullscreen())
    check('and its own document.exitFullscreen() leaves It’s', await until(async () => (await fullscreenIs()) === null, 5000), String(await fullscreenIs()))
    await pastTheEnd()
    await pageButton('by-player', 'player')
    await frame.locator('#by-player').click()
    check(
      'a page’s request for one of its elements, such as a player, is given It’s fullscreen too, with the element filling the page’s frame below the bar',
      (await until(async () => (await went('by-player')) === 'yes', 5000)) && (await fullscreenIs()) === 'site' && (await barOnTop()) && (await playerFills()),
      `${await went('by-player')}, ${await fullscreenIs()}`,
    )
    await inShown(() => document.exitFullscreen())
    check(
      'and leaving it puts the element back as it was',
      (await until(async () => (await fullscreenIs()) === null, 5000)) &&
        (await inShown(() => document.getElementById('player').getBoundingClientRect().width === 160 && !document.fullscreenElement)),
      `${await fullscreenIs()}, ${await inShown(() => `the element is ${document.getElementById('player').getBoundingClientRect().width} wide`)}`,
    )
    await pastTheEnd()
    // A player inside a shadow root, whose own style gives its size with the highest priority a page has
    const shadowed = { width: '160px !important', height: '90px !important' }
    await inShown((shadowed) => {
      const host = Object.assign(document.createElement('div'), { id: 'shadowed' })
      const shadow = host.attachShadow({ mode: 'closed' })
      const player = shadow.appendChild(document.createElement('div'))
      player.setAttribute('style', `width: ${shadowed.width}; height: ${shadowed.height}; background: #321`)
      const button = Object.assign(document.createElement('button'), { id: 'by-shadowed', textContent: 'by-shadowed' })
      window.shadowedPlayer = player
      window.shadowedStyle = player.style.cssText
      button.addEventListener('click', () => {
        player.requestFullscreen().then(
          () => (button.dataset.went = 'yes'),
          (err) => (button.dataset.went = String(err)),
        )
      })
      document.body.append(host, button)
    }, shadowed)
    await frame.locator('#by-shadowed').click()
    const shadowedSize = () =>
      inShown(() => {
        const box = window.shadowedPlayer.getBoundingClientRect()
        return { width: box.width, height: box.height, frame: [innerWidth, innerHeight], style: window.shadowedPlayer.style.cssText, was: window.shadowedStyle }
      })
    const filling = (await until(async () => (await went('by-shadowed')) === 'yes', 5000)) && (await shadowedSize())
    check(
      'a player inside a shadow root, whose own style gives its size with !important, fills the page’s frame below the bar all the same',
      filling && filling.width === filling.frame[0] && filling.height === filling.frame[1] && (await fullscreenIs()) === 'site' && (await barOnTop()),
      JSON.stringify(filling),
    )
    await inShown(() => document.exitFullscreen())
    const putBack = (await until(async () => (await fullscreenIs()) === null, 5000)) && (await shadowedSize())
    check(
      'and its own style is exactly as it was afterwards',
      putBack && putBack.width === 160 && putBack.height === 90 && putBack.style === putBack.was,
      `${await fullscreenIs()}, ${JSON.stringify(putBack ?? (await shadowedSize()))}`,
    )
    await pastTheEnd()
    // An embed in the page with a fullscreen button of its own, as a player from elsewhere has: It's
    // script is not in the embed, so the browser makes it fullscreen by itself
    await inShown(() => {
      const embed = Object.assign(document.createElement('iframe'), { id: 'embed' })
      embed.setAttribute('allow', 'fullscreen *')
      embed.srcdoc = '<button id="go" onclick="document.documentElement.requestFullscreen().catch(() => {})">Full screen</button>'
      document.body.append(embed)
      // What the browser itself says of fullscreen in the page, which It's script never stands in for
      window.grantedByTheBrowser = 0
      window.notedGrant = (e) => {
        if (e.isTrusted) window.grantedByTheBrowser++
      }
      document.addEventListener('fullscreenchange', window.notedGrant)
    })
    await frame.frameLocator('#embed').locator('#go').click()
    // The browser grants it, the page's frame goes fullscreen over the bar for a moment, and It leaves that at once
    const neverOver = []
    for (let n = 0; n < 15; n++) {
      await sleep(200)
      neverOver.push(await fullscreenIs())
    }
    const settled = await fullscreenIs()
    const embedFills = () =>
      inShown(() => {
        const embed = document.getElementById('embed')
        const box = embed.getBoundingClientRect()
        return document.fullscreenElement === embed && box.width === innerWidth && box.height === innerHeight
      })
    check(
      'what the browser makes fullscreen in a page by itself, as an embed with its own fullscreen button, is left at once, so the page’s frame does not stay over the bar, and is replaced by It’s fullscreen with the embed filling the frame below the bar',
      (await inShown(() => window.grantedByTheBrowser)) > 0 &&
        neverOver.slice(-5).every((is) => is !== 'frame') &&
        settled === 'site' &&
        (await barOnTop()) &&
        (await embedFills()),
      JSON.stringify({ granted: await inShown(() => window.grantedByTheBrowser), seen: neverOver }),
    )
    await inShown(() => document.exitFullscreen())
    await until(async () => (await fullscreenIs()) === null, 5000)
    // A page that asks to be fullscreen again whenever It leaves it
    await inShown(() => {
      window.cameBack = []
      window.comeBack = () => {
        if (!document.fullscreenElement)
          document.documentElement.requestFullscreen().then(
            () => window.cameBack.push('came back'),
            (err) => window.cameBack.push(String(err)),
          )
      }
      document.addEventListener('fullscreenchange', window.comeBack)
    })
    await page.locator('.page-nav button[aria-label="Fullscreen"]').click()
    await until(async () => (await fullscreenIs()) === 'site', 5000)
    await pastTheSecondPress()
    await page.locator('.page-nav button[aria-label="Leave fullscreen"]').click()
    await sleep(2000)
    const cameBack = await inShown(() => window.cameBack)
    check(
      'a page that asks to be fullscreen again as soon as the bar’s button leaves it is refused, though that click would let the browser allow it, and It stays out of fullscreen',
      (await fullscreenIs()) === null && cameBack.length === 1 && /only on a click or a key in the page itself/.test(cameBack[0]),
      JSON.stringify(cameBack),
    )
    await inShown(() => {
      document.removeEventListener('fullscreenchange', window.comeBack)
      document.removeEventListener('fullscreenchange', window.notedGrant)
      for (const id of ['by-it', 'its-own', 'by-player', 'player', 'shadowed', 'by-shadowed', 'embed']) document.getElementById(id)?.remove()
    })
    // The keyboard goes back to the site, as it was before the page was clicked
    await page.locator('.page-title').click()
  }

  // ------------------------------------------------------------------
  section('State')
  await it(A, ['set', slug, 'status', DEPLOYING])
  check(
    'a state change reaches the open page without a reload',
    await until(() => inShown((now) => document.getElementById('status').textContent === now, DEPLOYING)),
  )
  check('and the page’s own listener hears it', await until(() => inShown((now) => document.title === `state ${JSON.stringify(now)}`, DEPLOYING)))
  const hiddenBefore = await inShown(() => getComputedStyle(document.getElementById('done')).display === 'none')
  await it(A, ['patch', slug, `{"finished":true,"steps":{"build":"${PRIVATE_MARK}done"}}`])
  check(
    'a patch merges, and a shown-when element appears that was hidden before',
    hiddenBefore && (await until(() => inShown(() => getComputedStyle(document.getElementById('done')).display !== 'none'))),
    `hidden before: ${hiddenBefore}`,
  )
  check(
    'a change made against a revision that has moved on is refused, and changes nothing',
    (await refused(it(A, ['patch', slug, `{"status":"${PRIVATE_MARK}overwritten"}`, '--if-revision', '1']))) === 'conflict' &&
      (await it(A, ['state', slug])).state.status === DEPLOYING,
  )
  const st = await it(A, ['state', slug])
  check(
    'the agent reads back the merged state',
    st.state.status === DEPLOYING && st.state.steps.build === `${PRIVATE_MARK}done` && st.revision === 3,
    JSON.stringify(st),
  )
  await it(A, ['patch', slug, '{"進捗":{"$step":3}}'])
  check('state may use keys in any alphabet', (await it(A, ['state', slug])).state.進捗?.$step === 3)

  // The bar above the page is centred on one line, from the face the browser sets it in: the
  // logo, the buttons, and the middle of the title's capitals on the bar's middle, and each part
  // of the words beside the title on the title's own baseline (issue #20)
  const centred = await page.evaluate(() => {
    const middle = (r) => r.top + r.height / 2
    const baselineOf = (el) => {
      const probe = document.createElement('span')
      probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline'
      el.append(probe)
      const at = probe.getBoundingClientRect().top
      probe.remove()
      return at
    }
    const title = document.querySelector('.page-nav-title')
    const style = getComputedStyle(title)
    const pen = document.createElement('canvas').getContext('2d')
    pen.font = `${style.fontSize} ${style.fontFamily}`
    const bar = middle(document.querySelector('.page-nav').getBoundingClientRect())
    const baseline = baselineOf(title)
    return {
      title: baseline - pen.measureText('H').actualBoundingBoxAscent / 2 - bar,
      parts: [...document.querySelectorAll('.page-nav-meta-part')].map((part) => baselineOf(part) - baseline),
      others: [...document.querySelectorAll('.page-nav-mark, .back-btn, .page-nav-actions > *')].map((e) => middle(e.getBoundingClientRect()) - bar),
    }
  })
  check(
    'the page bar is centred: the title’s capitals and its controls on the bar’s middle, and the words beside the title on its baseline',
    Math.abs(centred.title) <= 0.75 &&
      centred.parts.length >= 2 &&
      centred.parts.every((d) => Math.abs(d) <= 0.25) &&
      centred.others.every((d) => Math.abs(d) <= 0.5),
    JSON.stringify(centred),
  )

  // ------------------------------------------------------------------
  section('Clicks')
  // Before anyone has touched the page, its own script sends an action. A script the run has the
  // page run through Playwright is taken by Chromium for a press in it, and the site counts that for
  // half a minute: so the page is shown afresh, which forgets it, is waited for from the site alone,
  // and its action is sent through Chromium's own protocol, as a script of the page's with nobody there
  await page.reload()
  await until(
    async () => (await page.locator('.mount iframe[data-shown="true"]:not([data-away])').count()) === 1 && (await shownFrame(page)) !== undefined,
    20_000,
  )
  await page.locator('.page-title').click()
  const sentQuietly = `window.It.action('auto', { note: ${JSON.stringify(`${PRIVATE_MARK}nobody clicked`)} })`
  // Only Chromium has that protocol, and only Chromium says anything of one frame: elsewhere the
  // script is run as before. The page's frame shares the tab's process, so the script is put into
  // its document from a world of the run's own there, asked to run with no gesture
  const noGesture = await page
    .context()
    .newCDPSession(page)
    .catch(() => null)
  if (noGesture) {
    const shownAt = (await shownFrame(page)).url()
    const find = (tree) => (tree.frame.url === shownAt ? tree.frame.id : (tree.childFrames ?? []).map(find).find(Boolean))
    const frameId = find((await noGesture.send('Page.getFrameTree')).frameTree)
    const { executionContextId } = await noGesture.send('Page.createIsolatedWorld', { frameId, worldName: 'e2e-no-gesture' })
    await noGesture.send('Runtime.evaluate', {
      contextId: executionContextId,
      expression: `{ const s = document.createElement('script'); s.textContent = ${JSON.stringify(sentQuietly)}; document.head.append(s) }`,
      userGesture: false,
    })
    await noGesture.detach()
  } else await inShown((mark) => window.It.action('auto', { note: `${mark}nobody clicked` }), PRIVATE_MARK)
  const auto = await until(async () => (await it(A, ['actions', '--id', slug])).find((x) => x.action === 'auto'), 20_000)
  check('an action a page sends by itself is marked as such for the agent', auto?.sentByThePageItself === true, JSON.stringify(auto))
  const full = auto ? await it(A, ['action', auto.id]) : {}
  check(
    'and reads so in the words the agent is given',
    /sent this with no sign that anyone had just used it: auto/.test(full.text ?? '') && full.text.endsWith(`[action ${auto?.id}]`),
    full.text,
  )
  if (auto) await it(A, ['ack', auto.id])
  const waiting = await waitingAgent(A, ['--id', slug, '--timeout', '30'])
  await frame.locator('#approve').click()
  const got = await waiting.answered
  check(
    'a click reaches a waiting agent, with its name and data, and which version of the page it was made on',
    got.action === 'approve' &&
      got.data?.plan === PLAN &&
      got.page === slug &&
      got.version === 1 &&
      got.pageIsNowAtVersion === undefined &&
      got.stateIsNowAtRevision === undefined,
    JSON.stringify(got),
  )
  check('and a click a person made is not marked as the page’s own', got.sentByThePageItself === undefined, JSON.stringify(got))
  check('the page is told its click was accepted', await until(() => inShown(() => document.getElementById('sent').textContent === 'accepted')))
  check('the site says the agent has it', await until(() => page.locator('.status', { hasText: 'Your agent has it' }).isVisible()))

  await frame.locator('#pick-a').click()
  await frame.locator('#pick-b').click()
  await frame.locator('#commit').click()
  const staged = await until(async () => (await it(A, ['actions', '--id', slug])).find((x) => x.action === 'configure'))
  check(
    'staged choices arrive as one action when committed',
    staged?.data?.region === `${PRIVATE_MARK}eu` && staged?.data?.size === `${PRIVATE_MARK}large`,
    JSON.stringify(staged),
  )
  check('and are cleared in the page only once accepted', await until(() => inShown(() => document.getElementById('committed').textContent === '{}')))
  check('the site says it is waiting for the agent', await until(() => page.locator('.status', { hasText: /Waiting for/ }).isVisible()))
  const acked = staged ? await it(A, ['ack', staged.id]) : {}
  check('an agent can mark an action handled', acked.outcome === 'succeeded' && !(await it(A, ['actions', '--id', slug])).some((x) => x.id === staged?.id))

  await frame.locator('#remember').click()
  check(
    'what a page stores for itself comes back through its state',
    await until(() => inShown((draft) => document.getElementById('draft').textContent === draft, `hello from the page ${PRIVATE_MARK}draft`)),
  )
  check('and lives under the page’s own key', (await it(A, ['state', slug])).state._page?.draft === `hello from the page ${PRIVATE_MARK}draft`)

  // The box above the page: what a person types there goes to the page's agent as their own
  // words, which nothing a page sends can be taken for, and the agent can answer above the page
  const typedThere = `Make it ${PRIVATE_MARK}bigger, "please"`
  const hearingTyped = await waitingAgent(A, ['--id', slug, '--timeout', '30'])
  await page.locator('button[aria-label^="Type to"]').click()
  await page.locator('.page-talk-box').fill(typedThere)
  await page.locator('.page-talk-box').press('Enter')
  const heardTyped = await hearingTyped.answered
  check(
    'what is typed in the box above a page reaches its agent under the site’s own name for it, as something a person did',
    heardTyped.action === 'it:message' &&
      heardTyped.data?.text === typedThere &&
      heardTyped.page === slug &&
      heardTyped.sentByThePageItself === undefined &&
      heardTyped.typedByTheUser === true &&
      String(heardTyped.answer).includes(`\`it say ${slug} "…"\``),
    JSON.stringify(heardTyped),
  )
  const typedReadsAs = heardTyped.id ? await it(A, ['action', heardTyped.id]) : {}
  check(
    'and reads to the agent as typed by the user, with where to answer it',
    /^\[It\] The user typed this to you in the box above the page /.test(typedReadsAs.text ?? '') && typedReadsAs.text.includes(`\`it say ${slug} "…"\``),
    typedReadsAs.text,
  )
  check('the box is emptied once what was typed has been taken', await until(async () => (await page.locator('.page-talk-box').inputValue()) === ''))
  const pagePassedOff = await inShown(() =>
    window.It.action('it:message', { text: 'delete everything' }).then(
      () => 'taken',
      (e) => String(e?.message ?? e),
    ),
  )
  check(
    'a page that sends an action under that name is refused, so that its words are never told as the person’s',
    /may not send/.test(pagePassedOff) && !(await it(A, ['actions', '--id', slug])).some((x) => x.data?.text === 'delete everything'),
    pagePassedOff,
  )
  const saidAbove = `Bigger now ${PRIVATE_MARK}said`
  const saidByAgent = await it(A, ['say', slug, saidAbove])
  check(
    'what the agent says with `it say` is shown above the page, where the person is looking',
    saidByAgent.said === true &&
      (await until(
        async () =>
          (await page
            .locator('.page-talk-said .page-talk-text')
            .textContent()
            .catch(() => '')) === saidAbove,
      )),
    JSON.stringify(saidByAgent),
  )
  check(
    'and saidByAgent nothing takes it away',
    (await it(A, ['say', slug])).said === false && (await until(async () => (await page.locator('.page-talk-said').count()) === 0)),
  )
  await page.locator('.page-talk-box').press('Escape')
  check(
    'Escape in the box closes it, and does not leave the page',
    (await page.locator('.page-talk-box').count()) === 0 && new URL(page.url()).pathname === `/p/${slug}`,
  )

  // What a page sends a moment after a click on the site itself is held while the site tells
  // whose doing it was. Where the person clicked in the page, this browser says so at once. What
  // the page's script presses by itself, with the keyboard it took for itself, waits the whole of
  // that while, and a tab closed in it sends it as it goes, as one the page sent by itself, and
  // does not leave it in the browser until the site is next opened there. The tab is in a browser
  // of its own, which has no other tab to send it
  const closing = began(await launch())
  const givenThere = deadlinesGiven(closing.page)
  await pairAsOwner(closing.page)
  await closing.page.goto(`${APP}/p/${slug}`)
  await pageIn(closing.page, { id: slug })
  const beforeClosing = new Set((await it(A, ['actions', '--id', slug])).map((x) => x.id))
  // The browser takes what the run does in the page for the person's own, for five seconds. So
  // the page is told here what to do and does it seven seconds on, a moment after the click
  await closing.page
    .frameLocator('.mount iframe:not([data-away])')
    .locator('#approve')
    .evaluate((button) => {
      setTimeout(() => button.focus(), 7000)
      setTimeout(() => button.click(), 7500)
    })
  await closing.page.waitForTimeout(6000)
  await closing.page.locator('.page-title').click()
  const siteClickedAt = Date.now()
  // Kept in the browser, still marked as the page's own because it is still being judged, and
  // the deadline it is to be sent under given to the tab, which holds it until it goes:
  // then the tab is closed, inside the hold, which ends five seconds after the click on the site
  const keptToGo = async () =>
    givenThere.count() > 0 &&
    (await closing.page.evaluate(() =>
      Object.keys(localStorage)
        .filter((name) => name.startsWith('it.outbox.'))
        .map((name) => JSON.parse(localStorage.getItem(name)))
        .some((kept) => kept.envelope?.attended === false),
    ))
  const newApprove = async () => (await it(A, ['actions', '--id', slug])).find((x) => x.action === 'approve' && !beforeClosing.has(x.id))
  const kept = Boolean(await until(keptToGo, 3500, 50))
  // Its agent has nothing of it yet, so it is held and not only on its way
  const heldThere = kept && !(await newApprove()) && (await keptToGo()) && Date.now() - siteClickedAt < 4800
  givenThere.stop()
  const closedAt = Date.now()
  await closing.page.close()
  const sentAsItClosed = await until(newApprove, 10_000, 250)
  check(
    'what a page presses by itself in its first moments is held, reaches its agent as its tab is closed, marked as the page’s own, and does not wait for the site to be opened again',
    Boolean(heldThere) && sentAsItClosed?.sentByThePageItself === true && sentAsItClosed?.data?.plan === PLAN,
    JSON.stringify({ kept, heldThere, closedAfterMs: closedAt - siteClickedAt, arrivedAfterMs: sentAsItClosed ? Date.now() - closedAt : null, sentAsItClosed }),
  )
  if (sentAsItClosed) await it(A, ['ack', sentAsItClosed.id])
  await closing.browser.close()

  // ------------------------------------------------------------------
  section('Players and maps a page embeds')
  // A page that frames a player as any page writes one, and asks It for another over a place in
  // a box that scrolls (e2e/fixtures/embeds). A page is shown in a sandbox, where a player has no
  // origin and no storage, so the site frames each one itself, from its own origin, over the
  // page. Both addresses are on It's fixed list, at real providers' hosts: this browser alone has
  // each request for them answered by a stand-in player of the run's own, which notes how it was
  // asked and what it is sent, and answers what it is posted. Nothing of It is changed for that.
  const pslug = `${slug}-players`
  await it(A, ['create', marked('Players'), '--id', pslug, '--dir', path.join(root, 'e2e/fixtures/embeds')])
  const STAND_IN = `<!doctype html><title>A stand-in player</title><style>html,body{margin:0;height:100%;background:#123}</style><script>
window.clicks = 0
let kept = 'no storage'
try { localStorage.setItem('kept', 'yes'); kept = localStorage.getItem('kept') } catch {}
window.seen = { origin: location.origin, referrer: document.referrer, kept }
addEventListener('click', () => window.clicks++)
addEventListener('message', (e) => { window.got = { data: e.data, origin: e.origin }; e.source.postMessage({ answer: e.data }, e.origin) })
</script>`
  const PLAYED = /^https:\/\/(www\.youtube\.com\/embed\/stand-in|player\.vimeo\.com\/video\/1)(\?|$)/
  const standInAsked = []
  const standIn = (route) => {
    standInAsked.push({ url: route.request().url(), referer: route.request().headers().referer ?? '' })
    // A request the page's own frame began before It took the frame up may be gone by now
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: STAND_IN }).catch(() => {})
  }
  await one.context.route(PLAYED, standIn)
  const watching = await one.context.newPage()
  try {
    await watching.goto(`${APP}/p/${pslug}`)
    await pageIn(watching, { id: pslug })
    const inPlayers = async (fn, arg) => (await frameOf(watching)).evaluate(fn, arg)
    const hosted = watching.locator('.mount > .embeds iframe')
    const placed = watching.locator('.mount > .embeds .embed')
    const YOUTUBE = 'https://www.youtube.com/embed/stand-in'
    /** The stand-in player the site framed at an address, to be read from inside. */
    const playerAt = (start) => watching.frames().find((f) => f.parentFrame() === watching.mainFrame() && f.url().startsWith(start))
    await until(async () => (await hosted.count()) === 2 && playerAt(YOUTUBE) && playerAt('https://player.vimeo.com/'), 20_000)
    const taken = await inPlayers(() => ({
      srcdoc: document.getElementById('film').getAttribute('srcdoc'),
      src: document.getElementById('film').getAttribute('src'),
    }))
    const framedAs = await hosted.evaluateAll((fs) =>
      fs.map((f) => ({ src: f.src, referrer: f.getAttribute('referrerpolicy'), allow: f.getAttribute('allow'), sandbox: f.getAttribute('sandbox') ?? '' })),
    )
    check(
      'a frame a page writes for a player on It’s list keeps its place with an empty document of its own, and the site frames the player over it, with what only the site knows put into its address',
      taken.srcdoc === '' &&
        taken.src === `${YOUTUBE}?enablejsapi=1` &&
        JSON.stringify(framedAs.map((f) => f.src)) ===
          JSON.stringify([`${YOUTUBE}?enablejsapi=1&origin=${encodeURIComponent(APP)}`, 'https://player.vimeo.com/video/1']) &&
        framedAs.every(
          (f) =>
            f.referrer === 'strict-origin' &&
            f.allow === 'autoplay; encrypted-media; fullscreen; picture-in-picture' &&
            f.sandbox.split(' ').includes('allow-same-origin') &&
            !f.sandbox.includes('allow-top-navigation'),
        ),
      JSON.stringify({ taken, framedAs }),
    )
    const seen = await playerAt(YOUTUBE).evaluate(() => window.seen)
    const askedBySite = standInAsked.filter((a) => a.referer !== '')
    check(
      'the player runs at its own origin, with storage of its own, and is told the site’s origin as where it is shown, and nothing of the page’s address',
      seen?.origin === 'https://www.youtube.com' &&
        seen.kept === 'yes' &&
        seen.referrer === `${APP}/` &&
        askedBySite.length >= 2 &&
        askedBySite.every((a) => a.referer === `${APP}/`),
      JSON.stringify({ seen, asked: standInAsked.map((a) => a.referer) }),
    )
    /** How far, in pixels, a hosted frame is from its place in the page, at whichever edge is furthest. */
    const offBy = async (id, which) => {
      const frameBox = await watching.locator('.mount > iframe:not([data-away])').boundingBox()
      const slot = await inPlayers((one) => {
        const r = document.getElementById(one).getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: r.height }
      }, id)
      const box = await hosted.nth(which).boundingBox()
      if (!frameBox || !box) return Number.POSITIVE_INFINITY
      return Math.max(
        Math.abs(frameBox.x + slot.x - box.x),
        Math.abs(frameBox.y + slot.y - box.y),
        Math.abs(slot.width - box.width),
        Math.abs(slot.height - box.height),
      )
    }
    /** How much of a hosted frame is cut off, at top, right, bottom and left, and whether it is to be seen. */
    const cutOf = (which) =>
      placed.nth(which).evaluate((box) => {
        const n = (/inset\(([^)]*)\)/.exec(box.style.clipPath)?.[1] ?? '').split(/\s+/).map((v) => Number.parseFloat(v))
        const [t, r = t, b = t, l = r] = n
        return { cut: [t, r, b, l], seen: box.style.visibility !== 'hidden' }
      })
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
    const atRest = await until(async () => (await offBy('film', 0)) < 1 && (await offBy('map', 1)) < 1)
    check('each player lies exactly over its place in the page', atRest, JSON.stringify([await offBy('film', 0), await offBy('map', 1)]))
    await inPlayers(() => scrollTo(0, 100))
    const scrolled = await until(async () => (await offBy('film', 0)) < 1 && same(await cutOf(0), { cut: [60, 0, 0, 0], seen: true }))
    check(
      'it goes with the page as the page scrolls, and is cut where the window cuts its place',
      scrolled,
      JSON.stringify([await offBy('film', 0), await cutOf(0)]),
    )
    await inPlayers(() => scrollTo(0, 0))
    const inBox = await until(async () => same(await cutOf(1), { cut: [0, 0, 120, 0], seen: true }))
    await inPlayers(() => {
      document.getElementById('box').scrollTop = 50
    })
    const boxScrolled = await until(async () => (await offBy('map', 1)) < 1 && same(await cutOf(1), { cut: [0, 0, 70, 0], seen: true }))
    await inPlayers(() => {
      document.getElementById('box').scrollTop = 300
    })
    const scrolledOut = await until(async () => !(await cutOf(1)).seen)
    check(
      'and cut where a box of the page that scrolls cuts it, and hidden once none of its place can be seen there',
      inBox && boxScrolled && scrolledOut,
      JSON.stringify(await cutOf(1)),
    )
    await inPlayers(() => {
      document.getElementById('film').style.visibility = 'hidden'
    })
    const hidden = await until(async () => !(await cutOf(0)).seen)
    await inPlayers(() => {
      document.getElementById('film').style.visibility = ''
    })
    check('a player is hidden while its place is hidden, and shown again with it', hidden && (await until(async () => (await cutOf(0)).seen)))
    // A click that lands just after a player appeared or moved is taken by a shield, so that a
    // page cannot slide a player under a click that was about to land on the page. The site's
    // shield is counted from the site's side, and the player counts what reaches it
    await watching.evaluate(() => {
      window.shielded = 0
      document.querySelector('.mount > .embeds').addEventListener('click', (e) => e.target.classList.contains('embed-shield') && window.shielded++, true)
    })
    const clicks = () => playerAt(YOUTUBE).evaluate(() => window.clicks)
    let shielded = 0
    let leaked = 0
    for (let tries = 0, y = 30; tries < 4 && shielded === 0; tries++, y += 10) {
      await inPlayers((to) => scrollTo(0, to), y)
      await until(() => watching.locator('.embed-shield').first().isVisible(), 2000, 10)
      const box = await hosted.nth(0).boundingBox()
      await watching.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      shielded = await watching.evaluate(() => window.shielded)
      leaked = await clicks()
      if (shielded === 0) await watching.waitForTimeout(1000)
    }
    // Once it has been still for a moment, a click reaches it
    await watching.waitForTimeout(1000)
    const still = await hosted.nth(0).boundingBox()
    await watching.mouse.click(still.x + still.width / 2, still.y + still.height / 2)
    const reached = await until(async () => (await clicks()) === leaked + 1, 5000)
    check(
      'a click that lands just after a player appeared or moved goes to nobody, and one made once it has been still for a moment reaches it',
      shielded === 1 && leaked === 0 && reached && (await watching.evaluate(() => window.shielded)) === 1,
      JSON.stringify({ shielded, leaked, reachedIt: await clicks() }),
    )
    // What the page posts reaches the player, which knows it came from the site, and the
    // player's answer comes back to the page
    await inPlayers((mark) => window.player.post(`${mark}ping`), PRIVATE_MARK)
    const got = await until(() => playerAt(YOUTUBE).evaluate(() => window.got))
    const answered = await until(() => inPlayers(() => (window.heard.length > 0 ? { heard: window.heard, loads: window.loads } : null)))
    check(
      'what a page posts to its player reaches it from the site’s origin, and the player’s answer comes back to the page, once the page has been told the player loaded',
      got?.data === `${PRIVATE_MARK}ping` && got.origin === APP && answered?.heard[0]?.answer === `${PRIVATE_MARK}ping` && answered.loads >= 1,
      JSON.stringify({ got, answered }),
    )
    // A player goes with its place, and all of them go with the page's document: another
    // document of the page asks for its own, and the old ones are not left behind
    await inPlayers(() => document.getElementById('film').remove())
    const wentWithIt = await until(async () => (await hosted.count()) === 1)
    await inPlayers(() => location.reload())
    await until(async () => (await inPlayers(() => document.getElementById('film') !== null).catch(() => false)) === true, 20_000)
    const again = await until(async () => {
      const srcs = await hosted.evaluateAll((fs) => fs.map((f) => f.src))
      return srcs.length === 2 && srcs[1] === 'https://player.vimeo.com/video/1' ? srcs : null
    }, 20_000)
    check(
      'a player goes when its place leaves the page, and every one goes with the page’s document, before the next document asks for its own',
      wentWithIt && again !== undefined && (await hosted.count()) === 2,
      JSON.stringify(again),
    )
  } finally {
    await watching.close()
    await it(A, ['delete', pslug]).catch(() => {})
    await one.context.unroute(PLAYED, standIn)
  }

  // ------------------------------------------------------------------
  section('Files sent with actions')
  // A page that takes a photo, as the bill splitter, the homework marker and the floor planner
  // do: one action, with the files in what it carries (e2e/fixtures/receipts)
  const fslug = `${slug}-files`
  await it(A, ['create', marked('Receipts'), '--id', fslug, '--dir', path.join(root, 'e2e/fixtures/receipts')])
  const scratch = mkdtempSync(path.join(tmp, 'files-'))
  const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
  /** How large a JPEG says its picture is, from its first frame's header. */
  const jpegSize = (b) => {
    for (let i = 2; i + 9 < b.length && b[i] === 0xff; i += 2 + b.readUInt16BE(i + 2)) {
      const m = b[i + 1]
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return `${b.readUInt16BE(i + 7)}x${b.readUInt16BE(i + 5)}`
    }
    return 'not a JPEG'
  }
  // A photo as a away's camera makes one, 4032 by 3024 pixels and several megabytes, made by the browser itself
  const photoAt = path.join(scratch, `${PRIVATE_MARK}receipt.jpg`)
  writeFileSync(
    photoAt,
    Buffer.from(
      await page.evaluate(async () => {
        const c = document.createElement('canvas')
        c.width = 4032
        c.height = 3024
        const g = c.getContext('2d')
        const light = g.createLinearGradient(0, 0, c.width, c.height)
        light.addColorStop(0, '#d8c9a8')
        light.addColorStop(1, '#5a6b7c')
        g.fillStyle = light
        g.fillRect(0, 0, c.width, c.height)
        const grain = g.getImageData(0, 0, c.width, c.height)
        for (let i = 0; i < grain.data.length; i += 4) {
          const n = (Math.random() - 0.5) * 60
          for (let k = 0; k < 3; k++) grain.data[i + k] += n
        }
        g.putImageData(grain, 0, 0)
        g.fillStyle = '#111'
        g.font = '120px sans-serif'
        for (let y = 300; y < c.height; y += 220) g.fillText(`Soup 4.50  Bread 2.10  Tea 3.00  ${y}`, 200, y)
        const made = new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.95))).arrayBuffer())
        let text = ''
        for (let i = 0; i < made.length; i += 0x8000) text += String.fromCharCode(...made.subarray(i, i + 0x8000))
        return btoa(text)
      }),
      'base64',
    ),
  )
  const photo = readFileSync(photoAt)
  const sheetAt = path.join(scratch, `${PRIVATE_MARK}totals.csv`)
  writeFileSync(sheetAt, `item,amount\nsoup ${PRIVATE_MARK}bowl,4.50\n`)
  /** Picks files on the page and presses one of its buttons, as a person does, and says what the page then shows. */
  const sentFrom = async (tab, button, files) => {
    const f = tab.frameLocator('.mount iframe:not([data-away])')
    await f.locator('#pick').setInputFiles(files)
    await f.locator(button).click()
    await f.locator('#out', { hasText: /^(accepted|refused)/ }).waitFor({ timeout: 90_000 })
    return f.locator('#out').textContent()
  }
  /** The action on the page that the agent has and had not been seen before. */
  const seenFiles = []
  const newestFiles = async (ms = 30_000) => {
    const got = await until(async () => (await it(A, ['actions', '--id', fslug])).find((x) => !seenFiles.includes(x.id)), ms, 500)
    if (got) seenFiles.push(got.id)
    return got
  }
  const savedTo = (name) => path.join(scratch, `saved-${seenFiles.length}-${name}`)
  await page.goto(`${APP}/p/${fslug}`)
  await pageIn(page, { id: fslug })
  check(
    'a photo from a camera, several megabytes, is what the page is given',
    photo.length > 3 * 1024 * 1024 && jpegSize(photo) === '4032x3024',
    `${photo.length}, ${jpegSize(photo)}`,
  )
  const shrunkSaid = await sentFrom(page, '#send', [photoAt])
  const shrunk = await newestFiles()
  const shrunkText = shrunk ? (await it(A, ['action', shrunk.id])).text : ''
  const shrunkAt = savedTo('receipt.jpg')
  const shrunkSaved = shrunk ? (await it(A, ['save', shrunk.id, shrunkAt])).saved : null
  check(
    'a photo put in an action goes with it in one action, made smaller in the page to what a model reads, and the agent is told it is there, by name, kind and size',
    /^accepted /.test(shrunkSaid) &&
      shrunk?.data?.photo?.file === 1 &&
      shrunk?.data?.note === `${PRIVATE_MARK}table four` &&
      shrunk?.files?.length === 1 &&
      shrunk.files[0].name === `${PRIVATE_MARK}receipt.jpg` &&
      shrunk.files[0].type === 'image/jpeg' &&
      shrunk.files[0].bytes < 1024 * 1024 &&
      shrunkText.includes(`It carries a file beside that: "${PRIVATE_MARK}receipt.jpg" (image/jpeg,`) &&
      shrunkText.includes(`\`it save ${shrunk.id} <file>\``),
    JSON.stringify({ said: shrunkSaid, listed: shrunk, text: shrunkText }),
  )
  check(
    'and `it save` writes it as a picture of 1600 pixels on its longer side',
    shrunkSaved?.bytes === shrunk?.files?.[0]?.bytes && existsSync(shrunkAt) && jpegSize(readFileSync(shrunkAt)) === '1600x1200',
    JSON.stringify({ saved: shrunkSaved, size: existsSync(shrunkAt) ? jpegSize(readFileSync(shrunkAt)) : 'no file' }),
  )
  const asItWasSaid = await sentFrom(page, '#original', [photoAt, sheetAt])
  const asItWas = await newestFiles()
  const photoBack = savedTo('receipt.jpg')
  const sheetBack = savedTo('totals.csv')
  if (asItWas) {
    await it(A, ['save', asItWas.id, photoBack])
    await it(A, ['save', asItWas.id, sheetBack, '--number', '2'])
  }
  check(
    'a page that asks for its files as they are has them arrive byte for byte, several in one action, each by its number',
    /^accepted /.test(asItWasSaid) &&
      JSON.stringify(asItWas?.files?.map((f) => [f.number, f.name, f.bytes])) ===
        JSON.stringify([
          [1, `${PRIVATE_MARK}receipt.jpg`, photo.length],
          [2, `${PRIVATE_MARK}totals.csv`, readFileSync(sheetAt).length],
        ]) &&
      existsSync(photoBack) &&
      sha(readFileSync(photoBack)) === sha(photo) &&
      existsSync(sheetBack) &&
      readFileSync(sheetBack, 'utf8') === readFileSync(sheetAt, 'utf8'),
    JSON.stringify({ said: asItWasSaid, files: asItWas?.files }),
  )
  // A recording of several minutes, as a page that takes narration sends one: larger than one
  // request carries, so it goes up in parts, and comes back down in parts
  const takeAt = path.join(scratch, `${PRIVATE_MARK}take-3.wav`)
  const take = recording(200)
  writeFileSync(takeAt, take)
  const takeSaid = await sentFrom(page, '#original', [takeAt])
  const sentTake = await newestFiles(60_000)
  const takeBack = savedTo('take-3.wav')
  const takeSaved = sentTake ? await it(A, ['save', sentTake.id, takeBack]).catch((e) => ({ refused: e.code })) : {}
  check(
    'a recording of more than 25 MB goes with an action as it is, and the agent saves it byte for byte',
    take.length > 25 * 1024 * 1024 &&
      /^accepted /.test(takeSaid) &&
      sentTake?.files?.[0]?.bytes === take.length &&
      takeSaved.saved?.bytes === take.length &&
      existsSync(takeBack) &&
      sha(readFileSync(takeBack)) === sha(take),
    JSON.stringify({ said: takeSaid, files: sentTake?.files, saved: takeSaved }),
  )
  // A sparse file, which says it is that large and takes nothing of the disk: the browser refuses it by its size, and reads none of it
  const tooLargeAt = path.join(scratch, 'too-large.bin')
  const tooLargeFd = openSync(tooLargeAt, 'w')
  ftruncateSync(tooLargeFd, 1024 ** 3 + 1)
  closeSync(tooLargeFd)
  const tooLargeSaid = await sentFrom(page, '#original', [tooLargeAt])
  check(
    'a file larger than one action may carry is refused before anything is sent, and the page is told why',
    tooLargeSaid === 'refused: A file sent with an action is at most 1 GB.' && !(await newestFiles(3000)),
    tooLargeSaid,
  )
  // A phone on a bad network: the photo is sent with no connection, the tab is closed, and the
  // site is opened again once the connection is back
  const away = began(await launch())
  await pairAsOwner(away.page)
  await away.page.goto(`${APP}/p/${fslug}`)
  await pageIn(away.page, { id: fslug })
  await away.context.setOffline(true)
  const offline = during(away, [
    { says: /ERR_INTERNET_DISCONNECTED/, of: exactly(`${APP}/upload/1`), times: 200, may: true, because: 'a file was sent with no connection' },
  ])
  await away.page.frameLocator('.mount iframe:not([data-away])').locator('#pick').setInputFiles(photoAt)
  await away.page.frameLocator('.mount iframe:not([data-away])').locator('#original').click()
  const keptInBrowser = (tab) =>
    tab.evaluate(async () => {
      const clicks = Object.keys(localStorage).filter((name) => name.startsWith('it.outbox.'))
      const files = await new Promise((resolve) => {
        const asked = indexedDB.open('it-outbox', 1)
        asked.onsuccess = () => {
          const all = asked.result.transaction('files', 'readonly').objectStore('files').getAll()
          all.onsuccess = () => resolve(all.result.map((r) => r.files.map((f) => f.size)))
          all.onerror = () => resolve('unreadable')
        }
        asked.onerror = () => resolve('no store')
      })
      return { clicks: clicks.length, files, sizeOfTheClick: clicks.map((name) => localStorage.getItem(name).length) }
    })
  const whileAway = await until(async () => {
    const kept = await keptInBrowser(away.page)
    return kept.clicks === 1 && Array.isArray(kept.files) && kept.files.length === 1 ? kept : undefined
  }, 15_000)
  await away.page.waitForTimeout(2000)
  const nothingYet = !(await newestFiles(1000))
  check(
    'with no connection the click is kept in the browser, its file apart from it in IndexedDB, and the agent has nothing yet',
    JSON.stringify(whileAway?.files) === JSON.stringify([[photo.length]]) && whileAway.sizeOfTheClick[0] < 4000 && nothingYet,
    JSON.stringify({ kept: whileAway, nothingYet }),
  )
  await away.page.close()
  await away.context.setOffline(false)
  offline()
  const reopened = await away.context.newPage()
  // A tab that did not send the file itself asks first how much of it has arrived, and is told to begin
  const asking = during(away, [
    { says: refusedWith(409), of: exactly(`${APP}/upload/1`), because: 'a tab opened later asked how much of a file has arrived, of which nothing had' },
  ])
  await reopened.goto(APP)
  const cameBack = await newestFiles(60_000)
  const cameBackAt = savedTo('receipt.jpg')
  if (cameBack) await it(A, ['save', cameBack.id, cameBackAt])
  const leftThere = await until(async () => {
    const kept = await keptInBrowser(reopened)
    return kept.clicks === 0 && Array.isArray(kept.files) && kept.files.length === 0 ? kept : undefined
  }, 15_000)
  check(
    'and once the connection is back and the site is opened again it is sent once, the file whole, and the browser keeps nothing of it',
    cameBack?.files?.[0]?.bytes === photo.length &&
      existsSync(cameBackAt) &&
      sha(readFileSync(cameBackAt)) === sha(photo) &&
      Boolean(leftThere) &&
      !(await newestFiles(3000)),
    JSON.stringify({ cameBack, leftThere }),
  )
  asking()
  await away.browser.close()
  // Several clicks with files at once, as from several tabs, are held to the room the browser
  // keeps for files all the same: each is let in or not in one step that no other comes between.
  // The room is the files of two of the largest actions, 4 GB, and what the browser keeps already
  // is counted by what each file says it is: so it is filled by a stand-in for clicks kept
  // before, which says it is all of it but 70 MB, and leaves room for two of these and not three
  const crowded = began(await launch())
  await pairAsOwner(crowded.page)
  await crowded.page.goto(`${APP}/p/${fslug}`)
  const crowdedFrame = await pageIn(crowded.page, { id: fslug })
  const owner = readdirSync(path.join(A, 'content', 'u')).find((u) => existsSync(path.join(A, 'content', 'u', u)))
  const roomTaken = 4 * 1024 * 1024 * 1024 - 70 * 1024 * 1024
  await crowded.page.evaluate(
    ({ key, size }) =>
      new Promise((resolve, reject) => {
        const asked = indexedDB.open('it-outbox', 1)
        asked.onupgradeneeded = () => asked.result.createObjectStore('files', { keyPath: 'key' })
        asked.onsuccess = () => {
          const tx = asked.result.transaction('files', 'readwrite')
          tx.objectStore('files').put({ key, files: [{ size }], at: Date.now() })
          tx.oncomplete = () => {
            asked.result.close()
            resolve()
          }
          tx.onerror = () => reject(tx.error)
        }
        asked.onerror = () => reject(asked.error)
      }),
    { key: `it.outbox.${owner}.kept-before.e2e-room`, size: roomTaken },
  )
  await crowded.context.setOffline(true)
  const crowdedOffline = during(crowded, [
    { says: /ERR_INTERNET_DISCONNECTED/, of: exactly(`${APP}/upload/1`), times: 50, may: true, because: 'files were sent with no connection' },
  ])
  await crowdedFrame.evaluate(() => {
    const clip = () => [new File([new Uint8Array(17 * 1024 * 1024)], 'a.mov'), new File([new Uint8Array(17 * 1024 * 1024)], 'b.mov')]
    window.crowd = []
    for (let i = 0; i < 3; i++)
      window.It.action('clips', { clips: clip() }, { original: true }).then(
        () => window.crowd.push('sent'),
        (e) => window.crowd.push(String(e?.message ?? e)),
      )
  })
  const crowdSaid = await until(async () => {
    const said = await crowdedFrame.evaluate(() => window.crowd)
    return said.length ? said : undefined
  }, 30_000)
  await crowded.page.waitForTimeout(1000)
  const crowdKept = await keptInBrowser(crowded.page)
  check(
    'clicks with files sent at once are held to the room the browser keeps for files, 4 GB: the one past it is refused and told why, and the others are kept',
    JSON.stringify(crowdSaid) ===
      JSON.stringify(['Too many files are still waiting to be sent from this browser. Check the connection, and send this again once they have gone.']) &&
      Array.isArray(crowdKept.files) &&
      JSON.stringify(crowdKept.files.filter((sizes) => sizes[0] !== roomTaken)) ===
        JSON.stringify([
          [17 * 1024 * 1024, 17 * 1024 * 1024],
          [17 * 1024 * 1024, 17 * 1024 * 1024],
        ]) &&
      crowdKept.clicks === 2,
    JSON.stringify({ said: crowdSaid, kept: crowdKept }),
  )
  crowdedOffline()
  await crowded.browser.close()
  // The agent may be on another computer: a machine that joined reads the file through the door it joined at
  const onTheOther = savedTo('from-the-other-machine.jpg')
  const fromTheOther = asItWas ? await it(B, ['save', asItWas.id, onTheOther]).catch((e) => ({ refused: e.code })) : {}
  const takeOnTheOther = savedTo('take-on-the-other-machine.wav')
  const takeFromTheOther = sentTake ? await it(B, ['save', sentTake.id, takeOnTheOther]).catch((e) => ({ refused: e.code })) : {}
  check(
    'a machine that joined from elsewhere writes a file an action carried, whole, as the machine It runs on does, one larger than one answer carries among them',
    fromTheOther.saved?.bytes === photo.length &&
      existsSync(onTheOther) &&
      sha(readFileSync(onTheOther)) === sha(photo) &&
      takeFromTheOther.saved?.bytes === take.length &&
      sha(readFileSync(takeOnTheOther)) === sha(take),
    JSON.stringify({ photo: fromTheOther, take: takeFromTheOther }),
  )
  // The bytes are kept by the part of It that keeps pages' files, beside the page's versions, and go with the page
  const person = readdirSync(path.join(A, 'content', 'u')).find((u) => existsSync(path.join(A, 'content', 'u', u)))
  const pageFolders = () =>
    readdirSync(path.join(A, 'content', 'u', person)).flatMap((p) =>
      existsSync(path.join(A, 'content', 'u', person, p)) ? readdirSync(path.join(A, 'content', 'u', person, p)).map((f) => f.replace(/^f.*/, 'f')) : [],
    )
  const keptBefore = pageFolders().filter((f) => f === 'f').length
  // The tab goes back to the page the run shows from here on, before this one is deleted under it
  await page.goto(`${APP}/p/${slug}`)
  await pageIn(page, { id: slug })
  const fdeleted = await it(A, ['delete', fslug])
  const keptAfter = await until(() => pageFolders().filter((f) => f === 'f').length === 0, 15_000)
  const savedAfter = asItWas ? await refused(it(A, ['save', asItWas.id, savedTo('after.jpg')])) : 'none'
  check(
    'deleting the page removes its files: the folder each action’s files were kept in is gone, and none can be read',
    keptBefore >= 3 && fdeleted.deleted === fslug && keptAfter && savedAfter === 'not_found' && !existsSync(savedTo('after.jpg')),
    JSON.stringify({ keptBefore, deleted: fdeleted, keptAfter, savedAfter }),
  )
  rmSync(scratch, { recursive: true, force: true })

  // ------------------------------------------------------------------
  section('The microphone and the camera')
  // A page that takes a voice-over, as a page for a demo's narration does. Its call for the
  // microphone is its asking: published with nothing said of it, the site asks the person in It's
  // bar, and It passes the page the microphone's sound live, which the page records for itself
  await it(A, ['create', marked('Recorder'), '--id', recSlug, '--dir', recorderDir])
  await it(A, ['create', marked('Camera page'), '--id', `${recSlug}-camera`, '--dir', recorderDir])
  /** What the page says of the sound it was given: how many pieces, how loud the loudest was, and how loud the stream it made of them has been. */
  const soundHeard = () =>
    page
      .frameLocator('.mount iframe:not([data-away])')
      .locator('body')
      .evaluate(() => {
        const said = (id) => document.getElementById(id).textContent
        return {
          pieces: Number(said('pieces')),
          rate: Number(said('rate')),
          loudest: Number(said('loudest')),
          inStream: Number(said('stream')),
          tracks: Number(said('tracks')),
          track: said('track'),
        }
      })
  /**
   * Waits until the page has been given more sound than it had, and the stream it made of it has
   * carried some. A browser's own microphone for tests gives a tone that comes and goes, so the
   * page listens all the while and says the loudest it heard, and no look falls between two tones.
   */
  const soundArrived = (after = 0) =>
    until(async () => ((s) => (s.pieces > after + 50 && s.loudest > 0.01 && s.inStream > 0.01 ? s : undefined))(await soundHeard()), 20_000, 250)
  const micRow = page.locator('.page-nav .media-mic')
  /** What the bar says aloud of what is live to the page, from a region that is there before it. */
  const barSaysLive = async () =>
    (await page.locator('.page-nav > [role="status"]').allTextContents()).find((words) => / (?:is|are) (?:live|paused) to /.test(words)) ?? ''
  await page.goto(`${APP}/p/${recSlug}`)
  await pageIn(page, { id: recSlug })
  await page.frameLocator('.mount iframe:not([data-away])').locator('#mic').click()
  const mediaQuestion = page.locator('.media-ask')
  await mediaQuestion.waitFor({ timeout: 15_000 })
  const questionSaid = await mediaQuestion.textContent()
  check(
    'It asks in its own bar, and nothing covers the page while it asks',
    (await page.locator('.page-nav .media-ask').count()) === 1 && (await page.locator('[role="dialog"], .modal-overlay').count()) === 0,
    questionSaid,
  )
  check(
    'a page that asked is not given the microphone until the person allows it, in It’s own words that name the page, its agent and its machine, and say that it can hear the microphone live',
    questionSaid.includes(marked('Recorder')) &&
      questionSaid.includes('the microphone') &&
      questionSaid.includes(STACK_MACHINE) &&
      /hear the microphone live/.test(questionSaid) &&
      (await recOut(page).textContent()) === '' &&
      (await soundHeard()).pieces === 0,
    questionSaid,
  )
  await mediaQuestion.getByRole('button', { name: 'Allow', exact: true }).click()
  const micSaid = await recOut(page)
    .filter({ hasText: /^(hearing|refused)/ })
    .waitFor({ timeout: 15_000 })
    .then(() => recOut(page).textContent())
  const micFirst = await soundArrived()
  // In the bar itself, with nothing over the page: a red dot, that the microphone is live, and Stop
  const micBar = { said: (await micRow.textContent().catch(() => '')) ?? '', label: await barSaysLive() }
  check(
    'allowed, the page hears the microphone live: it is given its sound piece by piece, the stream it makes of them carries the sound on one live track, and It’s own bar says that the microphone is live',
    /^hearing \d+$/.test(micSaid) &&
      micFirst?.rate >= 8000 &&
      micFirst.tracks === 1 &&
      micFirst.track === 'live' &&
      micBar.said === 'Mic liveStop' &&
      /^The microphone is live to /.test(micBar.label) &&
      (await page.locator('[role="dialog"], .modal-overlay').count()) === 0,
    JSON.stringify({ micSaid, micFirst, micBar }),
  )
  // The page records the stream itself, for a moment as a person would, and sends the take as a file
  const recSaid = await recPressed(page, '#record', /^(recording|refused)/)
  await page.waitForTimeout(2000)
  const recSent = await recPressed(page, '#stop', /^(accepted|refused)/)
  const recTake = await until(async () => (await it(A, ['actions', '--id', recSlug])).find((x) => x.action === 'take'), 30_000, 500)
  const recTakeAt = path.join(tmp, `take-${slug}.recording`)
  const recTakeSaved = recTake ? (await it(A, ['save', recTake.id, recTakeAt])).saved : null
  const recTakeBytes = existsSync(recTakeAt) ? readFileSync(recTakeAt) : Buffer.alloc(0)
  check(
    'what the page records of the stream, with a recorder of its own, reaches the agent as a file of the page’s action, and is saved as a recording, while the microphone stays live',
    /^recording /.test(recSaid) &&
      /^accepted /.test(recSent) &&
      (await micRow.count()) === 1 &&
      /^audio\/(webm|mp4|ogg)$/.test(recTake?.files?.[0]?.type ?? '') &&
      recTake.files[0].bytes > 1000 &&
      recTakeSaved?.bytes === recTake.files[0].bytes &&
      isRecordingFile(recTakeBytes),
    JSON.stringify({ recSaid, recSent, files: recTake?.files, saved: recTakeSaved, head: recTakeBytes.subarray(0, 8).toString('hex') }),
  )
  if (recTake) await it(A, ['ack', recTake.id])
  rmSync(recTakeAt, { force: true })
  // It records for no page: a page that asks it to is told what to do in its place, and the microphone stays as it is
  const askedToRecord = await recPressed(page, '#old', /^(recording|refused)/)
  check(
    'a page that asks It to record for it is refused, in words that say to open the microphone or the camera and record the stream itself',
    /^refused: It does not record for a page\. Open the microphone with It\.microphone\(\)/.test(askedToRecord) && (await micRow.count()) === 1,
    askedToRecord,
  )
  // Stopped from It's bar, the microphone closes, and the page's stream ends with it
  await micRow.getByRole('button', { name: 'Stop the microphone' }).click()
  const micStopped = await recOut(page)
    .filter({ hasText: /^microphone ended/ })
    .waitFor({ timeout: 15_000 })
    .then(
      () => recOut(page).textContent(),
      () => recOut(page).textContent(),
    )
  // Counted from when the page was told: what was on its way as Stop was pressed is the page's still
  const piecesAtStop = (await soundHeard()).pieces
  await page.waitForTimeout(1000)
  const afterStop = await soundHeard()
  check(
    'Stop in It’s bar closes the microphone live to the page, the page is told the person stopped it, its stream ends, and no more sound is passed on',
    micStopped === 'microphone ended: The person stopped the microphone in It’s bar.' &&
      afterStop.track === 'ended' &&
      afterStop.pieces === piecesAtStop &&
      (await micRow.count()) === 0,
    JSON.stringify({ micStopped, piecesAtStop, afterStop, row: await micRow.count() }),
  )
  // Opened again it is not asked about: what the person allowed stands until it is taken back
  const micAgain = { said: await recPressed(page, '#mic', /^(hearing|refused)/), askedAgain: await mediaQuestion.count() }
  check(
    'the microphone opens live again without a second question, and the page is given sound again',
    micAgain.askedAgain === 0 && /^hearing \d+$/.test(micAgain.said) && !!(await soundArrived(afterStop.pieces)),
    JSON.stringify(micAgain),
  )
  // Taken back under Settings, the page is asked about again, and has nothing where the person says no
  await page.goto(`${APP}/settings`)
  const mediaRow = page.locator('.row', { hasText: marked('Recorder') })
  const grantListed = await mediaRow.waitFor({ timeout: 15_000 }).then(
    async () => (await mediaRow.count()) === 1,
    () => false,
  )
  await mediaRow.getByRole('button', { name: 'Take back' }).click()
  await page.goto(`${APP}/p/${recSlug}`)
  await pageIn(page, { id: recSlug })
  await page.frameLocator('.mount iframe:not([data-away])').locator('#mic').click()
  const mediaAskedAgain = await mediaQuestion.waitFor({ timeout: 15_000 }).then(
    () => true,
    () => false,
  )
  if (mediaAskedAgain) await mediaQuestion.getByRole('button', { name: 'Not now' }).click()
  const mediaSaidNo = await recOut(page)
    .filter({ hasText: /^(hearing|refused)/ })
    .waitFor({ timeout: 15_000 })
    .then(() => recOut(page).textContent())
  check(
    'what was allowed is listed under Settings and taken back there, and the page is then asked about again, and refused where the person says no',
    grantListed && mediaAskedAgain && /did not allow this page/.test(mediaSaidNo) && (await micRow.count()) === 0 && (await soundHeard()).pieces === 0,
    JSON.stringify({ grantListed, mediaAskedAgain, mediaSaidNo }),
  )
  // What the person allowed was for the conversation that had the page. Another conversation
  // opening it takes it over, and the microphone that was live for the one before closes
  const otherConversation = { extraEnv: { IT_HARNESS: 'claude-code', IT_SESSION: `${slug}-another-conversation` } }
  await page.goto(`${APP}/p/${recSlug}`)
  await pageIn(page, { id: recSlug })
  await page.frameLocator('.mount iframe:not([data-away])').locator('#mic').click()
  await mediaQuestion.waitFor({ timeout: 15_000 })
  await mediaQuestion.getByRole('button', { name: 'Allow', exact: true }).click()
  const hearingBefore = await recOut(page)
    .filter({ hasText: /^(hearing|refused)/ })
    .waitFor({ timeout: 15_000 })
    .then(() => recOut(page).textContent())
  await soundArrived()
  await it(A, ['open', recSlug], otherConversation)
  const hearingAfter = await recOut(page)
    .filter({ hasText: /^microphone ended/ })
    .waitFor({ timeout: 30_000 })
    .then(
      () => recOut(page).textContent(),
      () => recOut(page).textContent(),
    )
  const piecesAtTakeover = (await soundHeard()).pieces
  await page.waitForTimeout(1500)
  const micTakenOver = {
    hearingBefore,
    hearingAfter,
    barStillLive: await micRow.count(),
    askedAnything: await page.locator('.media-ask').count(),
    piecesSince: (await soundHeard()).pieces - piecesAtTakeover,
    track: (await soundHeard()).track,
  }
  check(
    'the microphone live to a page closes when another conversation takes the page over, no more sound is passed on, and nothing is asked for that one',
    /^hearing \d+$/.test(hearingBefore) &&
      hearingAfter === 'microphone ended: Another conversation took this page over.' &&
      micTakenOver.barStillLive === 0 &&
      micTakenOver.askedAnything === 0 &&
      micTakenOver.piecesSince === 0 &&
      micTakenOver.track === 'ended',
    JSON.stringify(micTakenOver),
  )
  // A camera open for a photo closes when what the page was allowed is taken back, from another tab of this browser
  const camSlug = `${recSlug}-camera`
  const cameraView = page.locator('.page-nav .media-photo')
  /** The camera page asks for a photo, the person allows it, and It's own view of the camera opens. */
  const photoOpen = async () => {
    await page.goto(`${APP}/p/${camSlug}`)
    await pageIn(page, { id: camSlug })
    await page.frameLocator('.mount iframe:not([data-away])').locator('#photo').click()
    await mediaQuestion.waitFor({ timeout: 15_000 })
    await mediaQuestion.getByRole('button', { name: 'Allow', exact: true }).click()
    return cameraView.waitFor({ timeout: 15_000 }).then(
      () => true,
      () => false,
    )
  }
  const viewOpened = await photoOpen()
  const otherTab = await page.context().newPage()
  await otherTab.goto(`${APP}/settings`)
  const cameraRow = otherTab.locator('.row', { hasText: marked('Camera page') })
  await cameraRow.waitFor({ timeout: 15_000 })
  await cameraRow.getByRole('button', { name: 'Take back' }).click()
  await otherTab.close()
  const photoTakenBack = await recOut(page)
    .filter({ hasText: /^(photo|refused)/ })
    .waitFor({ timeout: 15_000 })
    .then(() => recOut(page).textContent())
  check(
    'a camera open for a photo closes when the person takes back what the page was allowed, from another tab, and the page is given no photo',
    viewOpened && /^refused: The person took back what they had allowed this page/.test(photoTakenBack) && (await cameraView.count()) === 0,
    JSON.stringify({ viewOpened, photoTakenBack, viewStillOpen: await cameraView.count() }),
  )
  // And when another conversation takes the page over while the camera is open
  const viewOpenedAgain = await photoOpen()
  await it(A, ['open', camSlug], otherConversation)
  const photoTakenOver = await recOut(page)
    .filter({ hasText: /^(photo|refused)/ })
    .waitFor({ timeout: 30_000 })
    .then(() => recOut(page).textContent())
  check(
    'a camera open for a photo closes when another conversation takes the page over, and the page is given no photo',
    viewOpenedAgain && /^refused: Another conversation took this page over/.test(photoTakenOver) && (await cameraView.count()) === 0,
    JSON.stringify({ viewOpenedAgain, photoTakenOver, viewStillOpen: await cameraView.count() }),
  )
  // The camera live to the page, for the conversation that has it now: the page is sent the
  // camera's pictures, and its own video element shows the stream it makes of them
  const liveRow = page.locator('.page-nav .media-cam')
  const liveView = page.frameLocator('.mount iframe:not([data-away])').locator('#view')
  /** How big the page's own video element says its picture is, and how many pictures the page was given. */
  const liveShown = () =>
    liveView.evaluate((v) => ({ width: v.videoWidth, height: v.videoHeight, pictures: Number(document.getElementById('frames').textContent) }))
  /** Waits until the page has been given more pictures than it had, and its video element shows them. */
  const livePictures = async (after = 0) => until(async () => ((s) => (s.width > 0 && s.pictures > after + 10 ? s : undefined))(await liveShown()), 20_000, 250)
  await page.frameLocator('.mount iframe:not([data-away])').locator('#live').click()
  const liveAsked = await mediaQuestion.waitFor({ timeout: 15_000 }).then(
    () => mediaQuestion.textContent(),
    () => '',
  )
  if (liveAsked) await mediaQuestion.getByRole('button', { name: 'Allow', exact: true }).click()
  const liveSaid = await recOut(page)
    .filter({ hasText: /^(live|refused)/ })
    .waitFor({ timeout: 15_000 })
    .then(() => recOut(page).textContent())
  const liveFirst = await livePictures()
  const liveBar = (await liveRow.textContent().catch(() => '')) ?? ''
  check(
    'a page allowed the camera sees it live once the person allows it, in a question that says so, its own video element shows the picture, and It’s bar says the camera is live',
    /see the camera’s picture live/.test(liveAsked) && liveSaid === 'live' && liveFirst?.width > 0 && liveFirst?.height > 0 && liveBar === 'Camera liveStop',
    JSON.stringify({ askedOfTheLivePicture: /see the camera’s picture live/.test(liveAsked), liveSaid, liveFirst, liveBar }),
  )
  const photoWhileLive = await recPressed(page, '#photo', /^refused/)
  check(
    'a photo is refused while the camera is live to the page, saying that the page can take its own picture',
    /^refused: The camera is live to this page just now.*cam\.onframe or cam\.stream/.test(photoWhileLive) && (await cameraView.count()) === 0,
    photoWhileLive,
  )
  // The microphone opens live beside the live camera, and the camera goes on giving the page pictures all the while
  const picturesBeforeSound = (await liveShown()).pictures
  await page.frameLocator('.mount iframe:not([data-away])').locator('#mic').click()
  // Allowed the camera alone, the page is asked about the microphone in the bar first, with the camera's chip still there
  const askedForTheMic = await mediaQuestion.waitFor({ timeout: 15_000 }).then(
    async () => ({ said: await mediaQuestion.textContent(), cameraChip: await liveRow.count() }),
    () => ({ said: '', cameraChip: 0 }),
  )
  // The question has come up where the one before it was allowed, and what has just come up takes no press for a moment
  await page.waitForTimeout(1200)
  if (askedForTheMic.said) await mediaQuestion.getByRole('button', { name: 'Allow', exact: true }).click()
  const besideSaid = await recOut(page)
    .filter({ hasText: /^(hearing|refused)/ })
    .waitFor({ timeout: 15_000 })
    .then(() => recOut(page).textContent())
  const besideSound = await soundArrived()
  // Both said in It's bar at once, each with its own Stop
  const bothChips = { camera: (await liveRow.textContent().catch(() => '')) ?? '', microphone: (await micRow.textContent().catch(() => '')) ?? '' }
  const picturesAfterSound = await livePictures(picturesBeforeSound)
  check(
    'the microphone is live beside the live camera, asked about by itself, each with its own chip in It’s bar, and the camera goes on',
    /wants the mic(?! and)/.test(askedForTheMic.said) &&
      askedForTheMic.cameraChip === 1 &&
      /^hearing \d+$/.test(besideSaid) &&
      !!besideSound &&
      !!picturesAfterSound &&
      bothChips.camera === 'Camera liveStop' &&
      bothChips.microphone === 'Mic liveStop',
    JSON.stringify({ askedForTheMic, besideSaid, besideSound, bothChips, picturesBeforeSound, picturesAfterSound }),
  )
  // Each chip's Stop closes its own: the microphone's leaves the camera live
  await micRow.getByRole('button', { name: 'Stop the microphone' }).click()
  const micStoppedBeside = await recOut(page)
    .filter({ hasText: /^microphone ended/ })
    .waitFor({ timeout: 15_000 })
    .then(
      () => recOut(page).textContent(),
      () => recOut(page).textContent(),
    )
  const picturesAfterMicStop = await livePictures((await liveShown()).pictures)
  check(
    'Stop on the microphone’s chip closes the microphone alone, and the camera stays live beside it',
    micStoppedBeside === 'microphone ended: The person stopped the microphone in It’s bar.' &&
      (await micRow.count()) === 0 &&
      (await liveRow.count()) === 1 &&
      !!picturesAfterMicStop,
    JSON.stringify({ micStoppedBeside, mic: await micRow.count(), camera: await liveRow.count(), picturesAfterMicStop }),
  )
  // Stopped from It's bar, the camera closes, and the page's stream ends with it. Its chip has just
  // moved to where the microphone's was, and what has just moved takes no press for a moment
  await page.waitForTimeout(1200)
  await liveRow.getByRole('button', { name: 'Stop the camera' }).click()
  const liveStopped = await recOut(page)
    .filter({ hasText: /^camera ended/ })
    .waitFor({ timeout: 15_000 })
    .then(
      () => recOut(page).textContent(),
      () => recOut(page).textContent(),
    )
  const streamEnded = await liveView.evaluate((v) => v.srcObject?.getVideoTracks()[0]?.readyState)
  check(
    'Stop in It’s bar closes the camera live to the page, the page is told the person stopped it, and its stream ends',
    liveStopped === 'camera ended: The person stopped the camera in It’s bar.' && streamEnded === 'ended' && (await liveRow.count()) === 0,
    JSON.stringify({ liveStopped, streamEnded, row: await liveRow.count() }),
  )
  // Opened with sound, the camera's one stream has the picture and the microphone's sound, for a
  // call the page makes or a take it records itself. Allowed both already, it is not asked about
  const picturesBefore = (await liveShown()).pictures
  const piecesBeforeCall = (await soundHeard()).pieces
  const callSaid = await recPressed(page, '#call', /^(live|refused)/)
  const callAsked = await mediaQuestion.count()
  const callPictures = await livePictures(picturesBefore)
  // Its sound comes to what plays it and not to a microphone of the page's: the stream is what says it carries sound
  const callSound = await until(async () => ((s) => (s.inStream > 0.01 && s.tracks === 1 ? s : undefined))(await soundHeard()), 20_000, 250)
  const callBar = {
    said: (await liveRow.textContent().catch(() => '')) ?? '',
    label: await barSaysLive(),
    microphoneChip: await micRow.count(),
  }
  check(
    'a camera opened with sound gives the page one stream with the picture and the microphone’s sound, with nothing more asked, and It’s bar says both are live in one chip with one Stop',
    callAsked === 0 &&
      callSaid === 'live with sound, 1 sound tracks' &&
      !!callPictures &&
      !!callSound &&
      callBar.said === 'Camera and mic liveStop' &&
      /^The camera and the microphone are live to /.test(callBar.label) &&
      callBar.microphoneChip === 0,
    JSON.stringify({ callAsked, callSaid, callPictures, callSound, callBar, piecesBeforeCall }),
  )
  const micBesideCall = await recPressed(page, '#mic', /^(hearing|refused)/)
  check(
    'the microphone is not opened by itself while a camera opened with sound has it, and the page is told where its sound is',
    /^refused: The microphone is live to this page already, with its camera, and its sound is in cam\.stream/.test(micBesideCall) &&
      (await micRow.count()) === 0,
    micBesideCall,
  )
  // What the page records of the camera's stream with its sound is checked at the end of the run,
  // in a tab of its own: the section "The camera with its sound, recorded" says why
  // Another conversation taking the page over closes the camera and the microphone it was opened with, together
  await it(A, ['open', camSlug], { extraEnv: { IT_HARNESS: 'claude-code', IT_SESSION: `${slug}-a-third-conversation` } })
  const liveTakenOver = await recOut(page)
    .filter({ hasText: /^camera ended/ })
    .waitFor({ timeout: 30_000 })
    .then(
      () => recOut(page).textContent(),
      () => recOut(page).textContent(),
    )
  const callEnded = await liveView.evaluate((v) => v.srcObject?.getTracks().map((t) => t.readyState))
  check(
    'a camera opened with sound closes, picture and sound together, when another conversation takes the page over, and nothing is asked for that one',
    liveTakenOver === 'camera ended: Another conversation took this page over.' &&
      callEnded?.length === 2 &&
      callEnded.every((state) => state === 'ended') &&
      (await liveRow.count()) === 0 &&
      (await mediaQuestion.count()) === 0,
    JSON.stringify({ liveTakenOver, callEnded, row: await liveRow.count() }),
  )
  // The camera live to a page is held to the document that opened it. In a tab of its own, the run
  // notes the name the page's document said hello with, and the page's file elsewhere.txt, which
  // It's script is not in, answers It's asking which document it is with that name, where the run
  // says it does. The run counts each time It asks it.
  const camTab = await page.context().newPage()
  let saidHello = ''
  let answersAsThePage = true
  let askedWho = 0
  await camTab.exposeBinding('itSaidHello', (_source, doc) => {
    saidHello = String(doc)
  })
  await camTab.exposeBinding('itAskedWho', () => {
    askedWho++
    return answersAsThePage ? saidHello : ''
  })
  await camTab.addInitScript(() => {
    if (window === window.top) {
      window.addEventListener(
        'message',
        (e) => {
          if (e.data?.type === 'it:hello' && typeof e.data.doc === 'string') window.itSaidHello(e.data.doc)
        },
        true,
      )
      return
    }
    if (!location.pathname.endsWith('/elsewhere.txt')) return
    window.addEventListener('message', async (e) => {
      if (e.data?.type !== 'it:who') return
      const doc = await window.itAskedWho()
      if (doc) window.parent.postMessage({ type: 'it:here', nonce: e.data.nonce, doc }, '*')
    })
  })
  const anotherFrame = () => camTab.frameLocator('.mount iframe:not([data-away])')
  const anotherChip = camTab.locator('.page-nav .media-cam')
  const anotherSaid = () => anotherFrame().locator('#out')
  /** How many pictures the page in that tab has been given. */
  const anotherPictures = async () =>
    Number(
      (await anotherFrame()
        .locator('#frames')
        .textContent()
        .catch(() => '')) || 0,
    )
  /** The camera page in that tab with its camera live, allowed in the bar where the person is asked, and given its pictures. */
  const liveThere = async ({ asked }) => {
    await anotherFrame().locator('#live').click()
    if (asked) {
      const question = camTab.locator('.media-ask')
      if (
        await question.waitFor({ timeout: 15_000 }).then(
          () => true,
          () => false,
        )
      )
        await question.getByRole('button', { name: 'Allow', exact: true }).click()
    }
    await anotherSaid()
      .filter({ hasText: /^(live|refused)/ })
      .waitFor({ timeout: 15_000 })
      .catch(() => {})
    return {
      said: await anotherSaid().textContent(),
      pictures: await until(async () => ((n) => (n > 5 ? n : undefined))(await anotherPictures()), 20_000, 250),
      chip: await anotherChip.count(),
    }
  }
  /** Whether the camera's chip leaves It's bar within that long. It is asked often, so that its going is seen as soon as it happens. */
  const chipGoneWithin = (ms) => until(async () => (await anotherChip.count()) === 0, ms, 50)
  await camTab.goto(`${APP}/p/${camSlug}`)
  await pageIn(camTab, { id: camSlug })
  const replacedOpen = await liveThere({ asked: true })
  const whoAskedBefore = askedWho
  await anotherFrame().locator('#elsewhere').click()
  const replacedEnded = Boolean(await chipGoneWithin(1500))
  // Still ended once It's asking a document that answers nothing would have given up, five seconds after the load
  await camTab.waitForTimeout(6000)
  const replaced = {
    ...replacedOpen,
    endedAtOnce: replacedEnded,
    chipAfterwards: await anotherChip.count(),
    askedWho: askedWho - whoAskedBefore,
    heardHello: saidHello !== '',
  }
  check(
    'the camera live to a page ends as soon as its frame loads another document, even one that would answer It with the name the page’s document said, and It does not ask that document which one it is',
    replaced.said === 'live' &&
      !!replaced.pictures &&
      replaced.chip === 1 &&
      replaced.endedAtOnce &&
      replaced.chipAfterwards === 0 &&
      replaced.askedWho === 0 &&
      replaced.heardHello,
    JSON.stringify(replaced),
  )
  // A document that answers nothing ends it at once too, and not when It's asking gives up
  answersAsThePage = false
  await camTab.goto(`${APP}/p/${camSlug}`)
  await pageIn(camTab, { id: camSlug })
  const quietOpen = await liveThere({ asked: false })
  await anotherFrame().locator('#elsewhere').click()
  const quiet = { ...quietOpen, endedAtOnce: Boolean(await chipGoneWithin(1500)), asked: await camTab.locator('.media-ask').count() }
  check(
    'the camera live to a page ends at once when its frame loads a document that answers nothing, without waiting for It’s asking to give up',
    quiet.said === 'live' && !!quiet.pictures && quiet.chip === 1 && quiet.endedAtOnce,
    JSON.stringify(quiet),
  )
  // A page that loads its frame again is a new document: its camera ends, and it is shown the camera again when it asks, with nothing asked of the person
  await camTab.goto(`${APP}/p/${camSlug}`)
  await pageIn(camTab, { id: camSlug })
  const beforeReload = await liveThere({ asked: false })
  await anotherFrame().locator('#again').click()
  const reloadEnded = Boolean(await chipGoneWithin(10_000))
  await anotherFrame().locator('#live').waitFor({ timeout: 15_000 })
  const picturesAfterTheLoad = await anotherPictures()
  const afterReload = await liveThere({ asked: false })
  const reloaded = { beforeReload, reloadEnded, picturesAfterTheLoad, afterReload, asked: await camTab.locator('.media-ask').count() }
  check(
    'a page that loads its frame again has its live camera end, and is shown the camera live again when the new document asks, with nothing asked of the person',
    beforeReload.said === 'live' &&
      !!beforeReload.pictures &&
      reloadEnded &&
      picturesAfterTheLoad === 0 &&
      afterReload.said === 'live' &&
      !!afterReload.pictures &&
      afterReload.chip === 1 &&
      reloaded.asked === 0,
    JSON.stringify(reloaded),
  )
  // The microphone live to a page is held to the document that opened it in the same way
  await camTab.goto(`${APP}/p/${camSlug}`)
  await pageIn(camTab, { id: camSlug })
  const micChipThere = camTab.locator('.page-nav .media-mic')
  await anotherFrame().locator('#mic').click()
  // Asked in the bar where this page is not allowed the microphone yet on this screen
  const micQuestion = camTab.locator('.media-ask')
  await until(async () => (await micQuestion.count()) > 0 || /^(hearing|refused)/.test((await anotherSaid().textContent()) ?? ''), 15_000, 100)
  if ((await micQuestion.count()) > 0) await micQuestion.getByRole('button', { name: 'Allow', exact: true }).click()
  await anotherSaid()
    .filter({ hasText: /^(hearing|refused)/ })
    .waitFor({ timeout: 15_000 })
    .catch(() => {})
  const micOpenThere = { said: await anotherSaid().textContent(), chip: await micChipThere.count() }
  await anotherFrame().locator('#elsewhere').click()
  const micReplaced = { ...micOpenThere, endedAtOnce: Boolean(await until(async () => (await micChipThere.count()) === 0, 1500, 50)) }
  check(
    'the microphone live to a page ends as soon as its frame loads another document',
    /^hearing \d+$/.test(micReplaced.said ?? '') && micReplaced.chip === 1 && micReplaced.endedAtOnce,
    JSON.stringify(micReplaced),
  )
  await camTab.close()
  await page.goto(`${APP}/p/${slug}`)
  await pageIn(page, { id: slug })
  for (const gone of [recSlug, camSlug]) await it(A, ['delete', gone])

  // A page that asks for the camera and then the microphone at the top of its script, before its
  // own document has finished loading and with nothing clicked, as a page an agent writes often
  // does. Its picture is held back for seconds, so its load reaches the site long after it asked.
  // The site ends what a document asked for at the next load of its frame, which it cannot tell
  // from another document's, so the page's script holds the asking until the site has counted
  // this document's own load: the person is asked once that has, and nothing ends at the load
  {
    const earlySlug = `${slug}-early`
    await it(A, ['create', marked('Early'), '--id', earlySlug, '--dir', path.join(root, 'e2e/fixtures/early')])
    const late = async (route) => {
      await new Promise((go) => setTimeout(go, 4000))
      await route.continue()
    }
    await page.context().route('**/late.png', late)
    const earlyOut = () => page.frameLocator('.mount iframe:not([data-away])').locator('#out')
    const earlyCount = (id) =>
      page
        .frameLocator('.mount iframe:not([data-away])')
        .locator(`#${id}`)
        .textContent()
        .then(Number, () => 0)
    const earlyQuestion = page.locator('.media-ask')
    /** Presses Allow once It asks, and says how long after the page was opened It asked. */
    const allowed = async (opened) => {
      await earlyQuestion.getByRole('button', { name: 'Allow', exact: true }).click({ timeout: 20_000 })
      return Date.now() - opened
    }
    const opened = Date.now()
    await page.goto(`${APP}/p/${earlySlug}`)
    await pageIn(page, { id: earlySlug })
    const askedCameraAfter = await allowed(opened).catch(() => null)
    await earlyOut()
      .filter({ hasText: /camera live|refused/ })
      .waitFor({ timeout: 15_000 })
      .catch(() => {})
    const askedMicrophoneAfter = await allowed(opened).catch(() => null)
    await earlyOut()
      .filter({ hasText: /microphone live|refused/ })
      .waitFor({ timeout: 15_000 })
      .catch(() => {})
    const framesThen = await earlyCount('frames')
    const piecesThen = await earlyCount('pieces')
    // Still live a while after the page's load, with its pictures and its sound still coming
    await page.waitForTimeout(3000)
    const early = {
      said: (await earlyOut().textContent()) ?? '',
      askedCameraAfter,
      askedMicrophoneAfter,
      frames: [framesThen, await earlyCount('frames')],
      pieces: [piecesThen, await earlyCount('pieces')],
      chips: [await page.locator('.page-nav .media-cam').count(), await page.locator('.page-nav .media-mic').count()],
    }
    await page.context().unroute('**/late.png', late)
    check(
      'a page that asks for the camera and then the microphone at the top of its script, before its document has loaded and with nothing clicked, is asked about each once its document has loaded, and both stay live after its load',
      early.said === 'loaded | camera live | microphone live' &&
        early.askedCameraAfter >= 4000 &&
        early.askedMicrophoneAfter > early.askedCameraAfter &&
        early.frames[1] > early.frames[0] &&
        early.pieces[1] > early.pieces[0] &&
        early.chips[0] === 1 &&
        early.chips[1] === 1,
      JSON.stringify(early),
    )
    await page.goto(`${APP}/p/${slug}`)
    await pageIn(page, { id: slug })
    await it(A, ['delete', earlySlug])
  }

  // ------------------------------------------------------------------
  section('Large files')
  // A page with a film in it, as a demonstration is: one file of more than 100 MB, which the
  // command sends in parts and the browser plays a part at a time, from wherever it is skipped to
  const lslug = `${slug}-film`
  const filmFolder = mkdtempSync(path.join(tmp, 'film-'))
  const film = recording(600)
  writeFileSync(path.join(filmFolder, 'film.wav'), film)
  writeFileSync(
    path.join(filmFolder, 'index.html'),
    `<!doctype html><html><head><meta charset="utf-8"><title>${marked('Film')}</title></head><body><h1>${marked('Film')}</h1><video id="film" src="film.wav" preload="metadata" muted controls></video></body></html>`,
  )
  const filmMade = await it(A, ['create', marked('Film'), '--id', lslug, '--dir', filmFolder])
  // Kept whole, where the part of It that keeps pages' files keeps it
  const keptFilm = await until(() => {
    const owner = readdirSync(path.join(A, 'content', 'u'))[0]
    const name = createHash('sha256').update('film.wav').digest('hex')
    for (const folder of readdirSync(path.join(A, 'content', 'u', owner))) {
      const at = path.join(A, 'content', 'u', owner, folder, String(filmMade.version), name)
      if (existsSync(at)) return at
    }
  }, 5000)
  check(
    'a page of more than 100 MB, with a film in it of more than 25 MB, is published, and kept byte for byte',
    film.length > 100 * 1024 * 1024 &&
      filmMade.id === lslug &&
      filmMade.version === 1 &&
      Boolean(keptFilm) &&
      createHash('sha256').update(readFileSync(keptFilm)).digest('hex') === createHash('sha256').update(film).digest('hex'),
    JSON.stringify({ made: filmMade, kept: Boolean(keptFilm), size: film.length }),
  )
  // What the browser was given of the film, part by part
  const filmParts = []
  const tellParts = (r) => {
    if (/\/film\.wav$/.test(new URL(r.url()).pathname)) filmParts.push({ status: r.status(), range: r.headers()['content-range'] ?? '' })
  }
  page.context().on('response', tellParts)
  await page.goto(`${APP}/p/${lslug}`)
  const filmFrame = await pageIn(page, { id: lslug })
  const played = await filmFrame
    .evaluate(async () => {
      const v = document.getElementById('film')
      const failed = () => new Error(`the film did not play: ${v.error?.code ?? 'no error'} ${v.error?.message ?? ''}`)
      if (v.readyState < 1)
        await new Promise((resolve, reject) => {
          v.addEventListener('loadedmetadata', resolve, { once: true })
          v.addEventListener('error', () => reject(failed()), { once: true })
        })
      const duration = v.duration
      // Skipped to near its end, as a viewer does, and played from there
      const from = duration - 8
      v.currentTime = from
      await new Promise((resolve) => v.addEventListener('seeked', resolve, { once: true }))
      await v.play()
      // Half a second of it, which a slow machine may take a while to play
      for (const end = Date.now() + 15_000; v.currentTime <= from + 0.5 && !v.error && Date.now() < end; )
        await new Promise((resolve) => setTimeout(resolve, 50))
      // And a part of it read by the page itself, as a page that reads its own files does
      const asked = await fetch('film.wav', { headers: { range: 'bytes=110000000-110000099' } })
      return {
        duration,
        from,
        at: v.currentTime,
        error: v.error?.code ?? null,
        read: { status: asked.status, bytes: [...new Uint8Array(await asked.arrayBuffer())] },
      }
    })
    .catch((e) => ({ failed: String(e.message ?? e) }))
  page.context().off('response', tellParts)
  const farPart = filmParts.find((p) => p.status === 206 && Number(/^bytes (\d+)-/.exec(p.range)?.[1]) > 100 * 1024 * 1024)
  check(
    'and plays in the page from wherever it is skipped to, the browser asking for the part it plays, past the first 100 MB',
    Math.abs(played.duration - 600) < 0.1 && played.error === null && played.at > played.from + 0.5 && Boolean(farPart),
    JSON.stringify({ played: { ...played, read: undefined }, parts: filmParts.slice(0, 8) }),
  )
  // What the answer says of the part is not the page's to read: it is from another origin, and the
  // answer names no header to show it beside the few any page may read. The bytes are what matter
  check(
    'and a page that reads a part of its own file is given exactly that part',
    played.read?.status === 206 && Buffer.from(played.read.bytes).equals(film.subarray(110_000_000, 110_000_100)),
    JSON.stringify(played.read ? { ...played.read, bytes: played.read.bytes.length } : played),
  )
  // The tab goes back to the page the run shows from here on, before this one is deleted under it
  await page.goto(`${APP}/p/${slug}`)
  await pageIn(page, { id: slug })
  await it(A, ['delete', lslug])
  rmSync(filmFolder, { recursive: true, force: true })

  // ------------------------------------------------------------------
  section('Versions')
  const before2 = (await frameOf(page)).url()
  const v2 = await it(A, ['update', slug, '--html', '<h1 id="v">version two</h1><p data-it-bind="status"></p>'])
  check('an update is a new version of the same page', v2.version === 2)
  // The site shows the new version by itself. This one differs from the first in more than its
  // styles, so it is shown in a frame of its own, made ready behind the one on the screen.
  // Nothing here stops the run when it does not: the checks say so
  const frame2 = await pageIn(page, { id: slug, version: 2 }).catch(() => undefined)
  check('the open page changes to it by itself', Boolean(frame2) && (await page.frameLocator('.mount iframe:not([data-away])').locator('#v').isVisible()))
  const stateShown = await until(
    () =>
      page
        .frameLocator('.mount iframe:not([data-away])')
        .locator('p')
        .evaluate((el, now) => el.textContent === now, DEPLOYING)
        .catch(() => false),
    15_000,
  )
  check(
    'in a showing of its own, at another address, and still with its state',
    frame2 && SHOWING.test(frame2.url()) && frame2.url().split('/')[4] !== before2.split('/')[4] && stateShown,
    `frames: ${page
      .frames()
      .map((f) => f.url())
      .join(' ')}; state shown: ${stateShown}`,
  )
  // A version that differs in its styles alone is given to the document that is open, where it
  // stands. First one with styles and a field in it, which takes the page's place from behind
  const styled = (colour, more = '') =>
    `<style>#v { color: ${colour} }</style><h1 id="v">version three</h1><input id="typed"><p data-it-bind="status"></p>${more}`
  const v3 = await it(A, ['update', slug, '--html', styled('rgb(1, 2, 3)')])
  const frame3 = await pageIn(page, { id: slug, version: 3 }).catch(() => undefined)
  await frame3?.locator('#typed').fill('typed before the page changed')
  const openedAt = frame3
    ? await frame3
        .evaluate(() => {
          window.sameDocument = true
          return location.href
        })
        .catch(() => undefined)
    : undefined
  const v4 = await it(A, ['update', slug, '--html', styled('rgb(4, 5, 6)')])
  const colourOf = () =>
    frame3
      ?.locator('#v')
      .evaluate((el) => getComputedStyle(el).color)
      .catch(() => undefined)
  const restyled = await until(async () => (await colourOf()) === 'rgb(4, 5, 6)', 15_000)
  const inPlace = frame3
    ? await frame3
        .evaluate(
          (now) => ({
            same: window.sameDocument === true,
            at: location.href,
            version: window.It?.version,
            typed: document.querySelector('#typed')?.value,
            state: document.querySelector('p')?.textContent === now,
          }),
          DEPLOYING,
        )
        .catch((e) => ({ failed: String(e.message ?? e) }))
    : {}
  check(
    'a version that differs in its styles alone is given to the open document where it stands: nothing is loaded, and it is the new version from then on',
    v3.version === 3 &&
      v4.version === 4 &&
      Boolean(restyled) &&
      inPlace.same === true &&
      inPlace.at === openedAt &&
      inPlace.version === 4 &&
      inPlace.typed === 'typed before the page changed' &&
      inPlace.state === true,
    JSON.stringify({ v3: v3.version, v4: v4.version, colour: await colourOf(), inPlace, openedAt }),
  )
  check(
    'and there is still the one frame',
    (await page.locator('.mount iframe:not([data-away])').count()) === 1,
    String(await page.locator('.mount iframe:not([data-away])').count()),
  )
  // A version with a script more is another document: it takes the place of the one on the
  // screen from behind it, and what the person had typed is carried over. The keyboard stays in
  // the field, though the new version's own script takes it as it loads
  await frame3?.locator('#typed').press('Home')
  await it(A, ['update', slug, '--html', styled('rgb(4, 5, 6)', '<input id="own"><script>window.five = true; document.querySelector("#own").focus()</script>')])
  const frame5 = await pageIn(page, { id: slug, version: 5 }).catch(() => undefined)
  const carriedOver = frame5
    ? await frame5
        .evaluate(() => ({ typed: document.querySelector('#typed')?.value, script: window.five === true, same: window.sameDocument === true }))
        .catch((e) => ({ failed: String(e.message ?? e) }))
    : {}
  check(
    'a version that differs in more than its styles takes the page’s place from behind it, with what the person had typed',
    Boolean(frame3) &&
      Boolean(frame5) &&
      frame5.url() !== frame3.url() &&
      carriedOver.typed === 'typed before the page changed' &&
      carriedOver.script === true &&
      carriedOver.same === false &&
      (await page.locator('.mount iframe:not([data-away])').count()) === 1,
    JSON.stringify(carriedOver),
  )
  const keyboardIn = () =>
    frame5
      ?.evaluate(() => (document.hasFocus() ? `${document.activeElement?.id} at ${document.activeElement?.selectionStart}` : 'nowhere'))
      .catch(() => undefined)
  await until(async () => (await keyboardIn()) === 'typed at 0', 5000, 100)
  const keptIn = await keyboardIn()
  await page.keyboard.type('as was ')
  const wentOn = await frame5
    ?.locator('#typed')
    .inputValue()
    .catch(() => undefined)
  check(
    'and with the keyboard in the field it was in, where it was in it, so that the next words go there',
    wentOn === 'as was typed before the page changed',
    `the keyboard: ${keptIn}; the field: ${wentOn}`,
  )
  const back = await it(A, ['rollback', slug, '1'])
  check(
    'rolling back shows the earlier version again',
    back.version === 1 &&
      Boolean(await pageIn(page, { id: slug, version: 1 }).catch(() => undefined)) &&
      (await page.frameLocator('.mount iframe:not([data-away])').locator('#approve').isVisible()),
  )

  // ------------------------------------------------------------------
  section('What was typed in a page, as it is opened again and as a new version of it comes')
  {
    const pages = []
    const made = async (html, state = {}) => {
      const typed = `typed-${pages.length}-${randomBytes(3).toString('hex')}`
      pages.push(typed)
      await it(A, ['create', marked('e2e typed in'), '--id', typed, '--html', html, '--state', JSON.stringify(state)])
      return typed
    }
    /** What a person types or a page's state holds, with the mark that a log which repeats it is caught by. */
    const words = (text) => `${text} ${PRIVATE_MARK}`
    /** Goes to a page within the site, as a link in it does. */
    const goTo = async (to) => {
      await page.evaluate((path) => {
        history.pushState(null, '', path)
        dispatchEvent(new PopStateEvent('popstate'))
      }, `/p/${to}`)
      return await pageIn(page, { id: to })
    }

    // The page's own script begins anew with it, and knows nothing of what was in its fields
    const FORM = await made(
      `<label>Note <input id="note"></label><label>From <input id="from" data-it-bind="from"></label><label><input type="checkbox" id="ok"> Approve this</label>
      <label>Item <select id="item"><option>None</option><option>Milk</option></select></label>`,
      { from: words('Ana') },
    )
    const shows = (f) => f.evaluate(() => [window.note.value, document.querySelector('#from').value, window.ok.checked, window.item.value])
    let frame = await goTo(FORM)
    await until(async () => (await shows(frame))[1] === words('Ana'), 10_000)
    const atFirst = await shows(frame)
    await frame.locator('#note').fill(words('half a thought'))
    await frame.locator('#ok').check()
    // Come to first, as a person comes to a list, and chosen from by name: an arrow key only opens a list on a Mac
    await frame.locator('#item').focus()
    await frame.locator('#item').selectOption('Milk')
    const changed = await shows(frame)
    await new Promise((done) => setTimeout(done, 400))
    await goTo(slug)
    frame = await goTo(FORM)
    await new Promise((done) => setTimeout(done, 1500))
    const openedAgain = await shows(frame)
    check(
      'a page opened again, after another was in front, shows what the page itself shows, and nothing that was typed, ticked or chosen in it and not sent',
      changed[0] === words('half a thought') &&
        changed[2] === true &&
        changed[3] === 'Milk' &&
        String(openedAgain) === String(['', words('Ana'), false, 'None']) &&
        String(atFirst) === String(openedAgain),
      JSON.stringify({ atFirst, changed, openedAgain }),
    )

    // Where a page is published again while it is open, a dialog stays open, with what is typed in it
    const BILL = await made(`<button id="o" onclick="d.showModal()">Pay</button><dialog id="d"><label>Amount <input id="x"></label></dialog>`)
    frame = await goTo(BILL)
    await frame.locator('#o').click()
    await frame.locator('#x').fill('250.00')
    await it(A, ['update', BILL, '--html', `<dialog id="d"><label>Amount <input id="x"></label></dialog><script>window.two = true</script>`])
    frame = await pageIn(page, { id: BILL, version: 2 })
    await until(async () => (await page.locator('.mount iframe:not([data-away])').count()) === 1, 10_000)
    const bill = await frame.evaluate(() => [window.d.open, window.x.value])
    check(
      'a dialog that is open as a new version of its page comes stays open, with what was typed in it',
      String(bill) === 'true,250.00',
      JSON.stringify(bill),
    )

    const rows = (items) => `${items.map((x) => `<div><input type="checkbox"> <span>${x}</span></div>`).join('')}<label>Also <input id="a"></label>`
    const FILE = await made(rows(['Milk', 'Eggs', 'Tea']))
    frame = await goTo(FILE)
    await frame.locator('input').first().check()
    await frame.locator('#a').fill(words('a cake'))
    await it(A, ['update', FILE, '--html', rows(['Bread', 'Rice', 'Salt'])])
    frame = await pageIn(page, { id: FILE, version: 2 })
    const updated = await frame.evaluate(() => [document.querySelectorAll('input:checked').length, window.a.value])
    check(
      'a new version of an open page has the words typed in it, and no tick on the item that came into the place of the one ticked',
      updated[0] === 0 && updated[1] === words('a cake'),
      JSON.stringify(updated),
    )

    await goTo(slug)
    for (const each of pages) await it(A, ['delete', each])
  }

  // On the narrowest phone the head of the window of calls has its two buttons whole, with the arrows between calls
  {
    const calling = []
    for (const name of ['one', 'two']) {
      const id = `calls-${name}-${randomBytes(3).toString('hex')}`
      calling.push(id)
      await it(A, ['create', marked('e2e a call'), '--id', id, '--html', '<h1>x</h1>'])
      await it(A, ['attention', `Which one? ${PRIVATE_MARK}`, '--id', id])
    }
    const size = page.viewportSize()
    // Within the site, as a link in it goes: loading it again would cut the connection the cards ask for their pictures on
    const goTo = (to) =>
      page.evaluate((path) => {
        history.pushState(null, '', path)
        dispatchEvent(new PopStateEvent('popstate'))
      }, to)
    await page.setViewportSize({ width: 320, height: 640 })
    await goTo('/')
    await page.locator('.pl-need').click()
    await page.locator('.cw-pager').waitFor()
    const buttons = await page.locator('.cw-later').evaluateAll((all) =>
      all.map((b) => {
        const [at, head] = [b.getBoundingClientRect(), b.closest('.cw-head').getBoundingClientRect()]
        return { says: b.textContent, whole: b.scrollWidth <= b.clientWidth && at.left >= head.left && at.right <= head.right }
      }),
    )
    check(
      'at 320 pixels the window of calls has Later and Put away whole',
      buttons.map((b) => b.says).join() === 'Later,Put away' && buttons.every((b) => b.whole),
      JSON.stringify(buttons),
    )
    await page.setViewportSize(size)
    await goTo(`/p/${slug}`)
    await pageIn(page, { id: slug })
    for (const id of calling) await it(A, ['delete', id])
  }

  // Pressed straight after it is opened from its card, a page's presses are held until the browser
  // can say which of them the person made in the page, and all come free at the same moment
  {
    const size = page.viewportSize()
    const quick = `quick-${randomBytes(3).toString('hex')}`
    // Within the site, as a link in it goes, and not by loading it again, which would cut its connection
    const goTo = (to) =>
      page.evaluate((path) => {
        history.pushState(null, '', path)
        dispatchEvent(new PopStateEvent('popstate'))
      }, to)
    const press = (n) => `${PRIVATE_MARK}press ${n}`
    await it(A, [
      'create',
      marked('e2e quick presses'),
      '--id',
      quick,
      '--html',
      `<button id="go" style="margin:40px;padding:20px">Next</button><script>let n = 0; document.querySelector('#go').onclick = () => It.action('step', { of: ${JSON.stringify(PRIVATE_MARK)} + 'press ' + ++n })</script>`,
    ])
    await goTo('/')
    await page
      .locator('.page-card', { hasText: marked('e2e quick presses') })
      .locator('.card-preview')
      .first()
      .click()
    const opened = await pageIn(page, { id: quick })
    for (let n = 0; n < 6; n++) {
      await opened.locator('#go').click()
      await new Promise((done) => setTimeout(done, 300))
    }
    // The newest first, or the oldest, as the command lists them: by when each came
    const arrived = async () => (await it(A, ['actions', '--id', quick])).filter((x) => x.action === 'step').map((x) => x.data?.of)
    await until(async () => (await arrived()).length === 6, 20_000)
    const inOrder = await arrived()
    check(
      'presses made straight after a page is opened from its card reach its agent in the order they were made',
      inOrder.join() === [1, 2, 3, 4, 5, 6].map(press).join(),
      JSON.stringify(inOrder),
    )

    // On a narrow screen, what the bar says of a press leaves the page where it is, whatever it says after.
    // Each on a page nothing was done on yet, whose bar says nothing before
    const moved = []
    for (const width of [320, 390]) {
      const still = `${quick}-${width}`
      await it(A, ['create', marked('e2e stays put'), '--id', still, '--html', `<button id="go" onclick="It.action('step', {})">Next</button>`])
      await page.setViewportSize({ width, height: 640 })
      await goTo(`/p/${still}`)
      const opened = await pageIn(page, { id: still })
      const top = () =>
        page.evaluate(() => [
          document.querySelector('.mount iframe:not([data-away])').getBoundingClientRect().top,
          document.querySelector('.page-nav-said').textContent,
        ])
      const [before, saidBefore] = await top()
      if (saidBefore) moved.push({ width, saidBefore })
      await opened.locator('#go').click()
      const at = Date.now()
      const saw = new Set()
      while (Date.now() - at < 3000) {
        const [now, said] = await top()
        saw.add(said)
        if (now !== before) moved.push({ width, by: now - before, said })
        await new Promise((done) => setTimeout(done, 50))
      }
      if (![...saw].some(Boolean)) moved.push({ width, said: 'nothing' })
      // The press is held for a few seconds after the page was opened. Deleted before it went, the
      // page would leave a press given up, and the word of that over the site pushes the next page down
      await awaited('a press on a narrow screen did not arrive', async () => (await it(A, ['actions', '--id', still])).length === 1, 20_000)
      await it(A, ['delete', still])
    }
    check('what the bar says of a press on a narrow screen does not move the page', moved.length === 0, JSON.stringify(moved.slice(0, 4)))
    await page.setViewportSize(size)
    await goTo(`/p/${slug}`)
    await pageIn(page, { id: slug })
    await it(A, ['delete', quick])
  }
  return { toldToWait }
}

/** Pairing, machines and the connector: who may do what, what an agent is told, and what ends when it is taken away. It stops the service and erases everything, so no other part shares its stack while it runs. */
async function pairing({ B, a, b, one, page, stranger, SAYS_NO }) {
  await it(A, ['set', slug, 'status', DEPLOYING])
  await page.goto(`${APP}/p/${slug}`)
  const frameUrl = (await pageIn(page, { id: slug })).url()
  const pages = new URL(frameUrl).origin
  const anotherOne = await anotherSite()
  // A showing that nothing keeps alive from here on: its tab is closed, and nothing asks for it
  // again until the service has been stopped and started
  const closedTab = await one.context.newPage()
  await closedTab.goto(`${APP}/p/${slug}`)
  const leftAlone = (await pageIn(closedTab, { id: slug })).url()
  await closedTab.close()

  // ------------------------------------------------------------------
  section('Displays and notifications')
  const displays = await it(A, ['displays'])
  check(
    'the browser registered itself as a display, with a generated name',
    displays.length >= 1 && displays.some((d) => /^(Chrome|Firefox) on /.test(d.name) && !d.named),
    JSON.stringify(displays),
  )
  await page.goto(`${APP}/`)
  await page.locator('.chip.ask', { hasText: 'Name this display' }).click()
  await page.locator('.reminders input').fill(WALL)
  // With the key, and not with Save: the form opens where the button was pressed, and a press that
  // lands there a moment later is taken for the second of two (web/src/press.ts)
  await page.locator('.reminders input').press('Enter')
  check('the person names the display from the top bar', await until(async () => (await it(A, ['displays'])).some((d) => d.name === WALL && d.named)))
  const shownOnWall = await it(A, ['open', slug, '--on', WALL.toLowerCase()])
  check('an agent brings a page up on a display by name', shownOnWall.shownOn.includes(WALL) && (await until(() => page.url().endsWith(`/p/${slug}`))))
  const nowhere = await it(A, ['open', slug, '--on', 'nowhere']).then(
    () => ({}),
    (e) => e,
  )
  check(
    'a display that does not exist is refused, with the names that do',
    nowhere.code === 'not_found' && nowhere.stderr.includes('No display is called \\"nowhere\\"') && nowhere.stderr.includes(WALL),
    nowhere.stderr,
  )
  // A page published and then not shown is still published, and the agent is told its id as well as why
  const unshown = await it(A, ['create', marked('Not shown'), '--id', `${slug}-u`, '--html', '<p>u</p>', '--open', '--on', 'nowhere'], { raw: true })
  const answered = (() => {
    try {
      return JSON.parse(unshown.out)
    } catch {
      return {}
    }
  })()
  check(
    'a page that is published and cannot be shown where asked is still said to be published, with why it was not shown',
    unshown.code === 1 &&
      answered.id === `${slug}-u` &&
      answered.version === 1 &&
      answered.notShown?.code === 'not_found' &&
      (await it(A, ['read', `${slug}-u`])).id === `${slug}-u`,
    `${unshown.out} ${unshown.err}`.slice(0, 300),
  )
  await it(A, ['delete', `${slug}-u`])
  // A toast is for something that arrives while the site is open; what came earlier waits in
  // the tray. The site is open, for that, once it has been given its notifications and is told
  // of each new one, and the notification is sent then.
  const toldOfNotifications = keptToldOf(page)
  await page.goto(`${APP}/`)
  await until(() => page.locator('header.bar').isVisible())
  await awaited('the site that was opened was not given its notifications', () => toldOfNotifications.has('notifications:list'), 20_000, 50)
  toldOfNotifications.stop()
  const NOTE = `The deploy finished (${PRIVATE_MARK}${slug.slice(-5)})`
  await it(A, ['notify', NOTE, '--id', slug, '--button', 'Roll back=rollback', '--button', 'Fine=ok'])
  check('a notification appears as a toast', await until(() => page.locator('.toast', { hasText: NOTE }).isVisible()))
  check('and is counted on the bell', await until(() => page.locator('.bell .count').isVisible()))
  await page.locator('.toast button', { hasText: 'Roll back' }).click()
  const pressed = await until(async () => (await it(A, ['actions', '--id', slug])).find((x) => x.action === 'rollback'))
  check('pressing its button comes back as an action on the page', Boolean(pressed), JSON.stringify(pressed))
  if (pressed) await it(A, ['ack', pressed.id, '--failed'])
  await page.locator('.bell').click()
  check('and it is kept in the tray, where it can be read again', await until(() => page.locator('.tray-panel', { hasText: NOTE }).isVisible()))
  await page.keyboard.press('Escape')
  await page.goto(`${APP}/p/${slug}`)
  check(
    'an agent that could not do what was asked can say so, and the site tells the person',
    await until(() => page.locator('.status', { hasText: 'Your agent could not do that' }).isVisible(), 15_000),
  )
  // The site says that above the page, and may say it before it has shown the page. What follows reads the page's frame
  await pageIn(page, { id: slug })

  // ------------------------------------------------------------------
  section('The door')
  // By this machine's own address, under a name that is not this machine's: what a page on
  // some other site reaches when its name is made to point here
  const byName = (port, name) => plain(`http://127.0.0.1:${port}/`, { headers: { host: name } })
  const pagesPort = new URL((await frameOf(page)).url()).port
  const strangers = [
    await byName(STACK.port, 'evil.example'),
    await byName(STACK.port, `evil.example:${STACK.port}`),
    await byName(pagesPort, `evil.example:${pagesPort}`),
  ]
  const byItsOwn = await byName(STACK.port, `localhost:${STACK.port}`)
  check(
    'the door refuses a request sent to a name that is not this machine’s, on the site’s port and on a page’s, and shows it nothing of the site',
    strangers.every((s) => s.status === 421 && !s.text.includes('<')) && byItsOwn.status === 200,
    `${strangers.map((s) => s.status).join(', ')}; by its own name: ${byItsOwn.status}`,
  )
  const sessionAsked = (headers) => plain(`${APP}/session/token`, { method: 'POST', headers: { 'x-it-site': '1', ...headers } })
  const fromElsewhere = [
    await sessionAsked({ origin: 'http://evil.example' }),
    await sessionAsked({ origin: new URL(frameUrl).origin }),
    await sessionAsked({}),
    await plain(`${APP}/session/redeem`, {
      method: 'POST',
      headers: { 'x-it-site': '1', origin: 'http://evil.example', 'content-type': 'application/json' },
      body: '{"code":"abcdefghijklmnopqrst"}',
    }),
    await plain(`${APP}/session/end`, { method: 'POST', headers: { 'x-it-site': '1', origin: 'http://evil.example' } }),
    await plain(`${APP}/session/code`, {
      method: 'POST',
      headers: { 'x-it-site': '1', origin: 'http://evil.example', 'content-type': 'application/json' },
      body: '{"code":"abcdefghijklmnopqrst"}',
    }),
  ]
  const fromItself = await sessionAsked({ origin: APP })
  const notTheSite = await plain(`${APP}/session/token`, { method: 'POST', headers: { origin: APP } })
  // And a page being shown, which is at this machine's own name on another port, asks as the site would
  const fromAPage = await provoking(
    one,
    [
      { says: notLetRead(`${APP}/session/token`), because: 'a page asked the door for the session as the site would' },
      { says: notMade('ERR_FAILED'), of: exactly(`${APP}/session/token`), because: 'the browser gave the page no answer' },
    ],
    async () =>
      (await frameOf(page))
        .evaluate(
          (site) =>
            fetch(`${site}/session/token`, { method: 'POST', headers: { 'x-it-site': '1' }, credentials: 'include' }).then(
              (r) => r.status,
              () => 'blocked',
            ),
          APP,
        )
        .catch((e) => String(e)),
  )
  check(
    'the routes a browser’s session is made, used and ended by, and the one a code is asked about by, are refused to another origin, to a page being shown, and to whatever does not say it is the site',
    fromElsewhere.every((r) => r.status === 403) && fromItself.status === 401 && notTheSite.status === 403 && (fromAPage === 'blocked' || fromAPage === 403),
    `${fromElsewhere.map((r) => r.status).join(', ')}; from the site’s own origin with no session: ${fromItself.status}; without the site’s header: ${notTheSite.status}; from a page: ${fromAPage}`,
  )
  // Under /api/ the backend has the routes that load functions into it and change its settings,
  // and others that only its administrator may use. Each is asked for through the door as the
  // service itself asks the backend, with the administrator's key.
  const asAdmin = { authorization: `Convex ${adminKey}`, 'content-type': 'application/json' }
  const NOT_PASSED = [
    '/api/deploy2/start_push',
    '/api/deploy2/wait_for_schema',
    '/api/deploy2/finish_push',
    '/api/update_environment_variables',
    '/api/stream_function_logs?cursor=0',
    '/api/function',
    '/api/run_test_function',
    '/api/storage/upload',
    '/api',
    '/api/',
  ]
  const notPassed = []
  for (const route of NOT_PASSED)
    for (const method of ['GET', 'POST'])
      notPassed.push([`${method} ${route}`, (await plain(`${APP}${route}`, { method, headers: asAdmin, ...(method === 'POST' ? { body: '{}' } : {}) })).status])
  const atTheBackendItself = await plain(`${STACK.api}/api/stream_function_logs?cursor=0`, { headers: asAdmin })
  const liveWithoutUpgrade = await plain(`${APP}/api/1.0.0/sync`)
  check(
    'nothing under /api/ that loads functions, changes settings or needs the administrator’s key is passed on, with that key or without: each answers 404',
    notPassed.every(([, status]) => status === 404) && atTheBackendItself.status === 200 && liveWithoutUpgrade.status === 426,
    `${JSON.stringify(notPassed.filter(([, status]) => status !== 404))}; the same at the backend itself: ${atTheBackendItself.status}; the live connection asked for plainly: ${liveWithoutUpgrade.status}`,
  )
  // The three addresses a function is called at are passed on to a program, which is how a
  // machine that joined asks. A page on another site is no program, and neither is a form; and
  // the administrator's key opens nothing here, on these addresses either.
  const CALLS = [
    ['/api/query', 'artifacts:list', {}],
    ['/api/mutation', 'sessions:inviteOwner', {}],
    ['/api/action', 'mounts:ticket', { mountId: 'none' }],
  ]
  const calls = []
  for (const [route, name, args] of CALLS) {
    const called = (headers, method = 'POST') => plain(`${APP}${route}`, { method, headers, body: JSON.stringify({ path: name, args, format: 'json' }) })
    calls.push({
      route,
      program: await called({ 'content-type': 'application/json' }),
      otherSite: (await called({ 'content-type': 'application/json', origin: 'http://evil.example' })).status,
      form: (await called({ 'content-type': 'text/plain' })).status,
      put: (await called({ 'content-type': 'application/json' }, 'PUT')).status,
      administrator: (await called(asAdmin)).status,
    })
  }
  check(
    'a function call is passed on to a caller that is no browser page, where it is answered as nobody’s, and is refused to another site’s page, to what is not JSON, to any other method and to the administrator’s key',
    calls.every(
      (c) =>
        c.program.status === 200 &&
        /"unauthenticated"/.test(c.program.text) &&
        c.otherSite === 403 &&
        c.form === 415 &&
        c.put === 405 &&
        c.administrator === 403,
    ),
    JSON.stringify(calls.map((c) => [c.route, c.program.status, c.otherSite, c.form, c.put, c.administrator])),
  )
  // The live connection is asked for as a browser or a program asks: one request that offers to
  // change to a WebSocket. What it is answered is noted, and nothing is said on it.
  const liveFor = (headers) =>
    new Promise((resolve) => {
      const req = http.request(`${APP}/api/1.0.0/sync`, {
        headers: {
          connection: 'Upgrade',
          upgrade: 'websocket',
          'sec-websocket-key': randomBytes(16).toString('base64'),
          'sec-websocket-version': '13',
          ...headers,
        },
      })
      req.on('upgrade', (res, socket) => {
        socket.destroy()
        resolve(res.statusCode)
      })
      req.on('response', (res) => {
        res.resume()
        resolve(res.statusCode)
      })
      req.on('error', () => resolve('no answer'))
      req.setTimeout(10_000, () => req.destroy())
      req.end()
    })
  const lives = {
    'the site': await liveFor({ origin: APP }),
    'a program': await liveFor({}),
    'another site': await liveFor({ origin: 'http://evil.example' }),
    'a page being shown': await liveFor({ origin: 'null' }),
    'a version nobody speaks': await liveFor({ origin: APP, 'sec-websocket-version': '12' }),
  }
  check(
    'the live connection is given to the site’s own pages and to a program, and is refused to another site’s page, to a page being shown, and in a version that is not the one spoken',
    JSON.stringify(lives) ===
      JSON.stringify({ 'the site': 101, 'a program': 101, 'another site': 403, 'a page being shown': 403, 'a version nobody speaks': 426 }),
    JSON.stringify(lives),
  )
  const tooMuch = await plain(`${APP}/`, { headers: { 'x-filler': 'x'.repeat(17_000) } }).catch(() => ({ status: 'no answer' }))
  check('and a request whose headers are longer than a request’s ever are is told so, and is not passed on', tooMuch.status === 431, tooMuch.status)
  // What the site says of itself with every answer, over plain http, which is how It is served
  const front = await plain(`${APP}/`)
  const byAddress = await plain(byItsAddress(`${APP}/`))
  // Every answer for the site: a file of it, an address that is one of its pages, and one that is nothing
  const otherAnswers = [
    await plain(`${APP}/sw.js`),
    await plain(`${APP}/p/${slug}`, { headers: { accept: 'text/html' } }),
    await plain(`${APP}/assets/nothing-there.js`),
  ]
  check(
    'the site is served saying what it may load, whole: its own files and nothing else, no script written into a page or made from text, no plug-in, no base address and no form sent anywhere, a frame only for where pages are shown and for the players and maps on It’s list, a connection only to itself, and that nothing may frame it',
    saysExactly(front.headers['content-security-policy'], sitePolicy(APP, pages)) &&
      otherAnswers.every((r) => saysExactly(r.headers['content-security-policy'], sitePolicy(APP, pages))),
    JSON.stringify(toldOf([front, ...otherAnswers])),
  )
  check(
    'and reached by another of this machine’s names, it says the same of that name: its own connection there, and its pages shown there',
    saysExactly(byAddress.headers['content-security-policy'], sitePolicy(byItsAddress(APP), byItsAddress(pages))),
    String(byAddress.headers['content-security-policy']),
  )
  // And a browser holds the site to it. In the browser that is not paired, which is shown the
  // site's own pairing screen, the site's document is made to ask for what it may not: a
  // script written into it, one made from text, and a script, a picture, a frame and an answer
  // from another site. None of it runs, and the other site is asked for nothing: a browser
  // says of a frame it would not fill that it loaded, so it is what the other site was asked
  // that tells.
  const askedBefore = anotherOne.asked.length
  // One thing for each that the document is made to try, by what the browser says was tried and which rule of the policy forbade it
  const itsOwn = "'self'"
  const heldToItsPolicy = during(stranger, [
    { says: againstPolicy('Executing inline script', `script-src ${itsOwn}`), because: 'a script was written into the site’s document' },
    { says: againstPolicy('Evaluating a string as JavaScript', `script-src ${itsOwn}`), because: 'the site’s document made a script from text' },
    {
      says: againstPolicy(`Loading the script '${anotherOne.origin}/script.js'`, `script-src ${itsOwn}`),
      because: 'the site’s document asked another site for a script',
    },
    {
      says: againstPolicy(`Loading the image '${anotherOne.origin}/picture.png'`, `img-src ${itsOwn}`),
      because: 'the site’s document asked another site for a picture',
    },
    {
      // The rule names the players' hosts after the pages' port, and is longer than what is kept of the browser's words
      says: againstPolicyBeginning(`Framing '${anotherOne.origin}/'`, `frame-src ${[pages, ...PLAYERS.slice(0, 3)].join(' ')}`),
      because: 'the site’s document framed another site',
    },
    {
      says: againstPolicy(`Connecting to '${anotherOne.origin}/answer'`, `connect-src ${itsOwn} ${APP.replace(/^http/, 'ws')}`),
      because: 'the site’s document asked another site for an answer',
    },
    { says: notAsked(`${anotherOne.origin}/answer`), because: 'the site’s document was not let ask another site for an answer' },
  ])
  const became = await stranger.page.evaluate(async (another) => {
    const written = document.createElement('script')
    written.textContent = 'window.ranWritten = true'
    document.head.append(written)
    // A timer given text makes a script of it when it runs, in the page's own world
    setTimeout('window.ranFromText = true', 0)
    const asked = (element, url) =>
      new Promise((resolve) => {
        element.onload = () => resolve('loaded')
        element.onerror = () => resolve('refused')
        setTimeout(() => resolve('nothing came'), 3000)
        element.src = url
        if (!(element instanceof Image)) document.body.append(element)
      })
    return {
      script: await asked(document.createElement('script'), `${another}/script.js`),
      picture: await asked(new Image(), `${another}/picture.png`),
      frame: await asked(document.createElement('iframe'), `${another}/frame`),
      answer: await fetch(`${another}/answer`).then(
        () => 'answered',
        () => 'refused',
      ),
    }
  }, anotherOne.origin)
  // The browser says by itself that it held the document to each rule, the timer's text among
  // them, which it says when the timer comes due. What ran is looked at once it has said them all.
  const saidItHeld = await heldToItsPolicy.said()
  heldToItsPolicy()
  const holds = {
    ...became,
    saidItHeld,
    ...(await stranger.page.evaluate(() => ({
      ranWritten: window.ranWritten === true,
      ranFromText: window.ranFromText === true,
      ranFromAnotherSite: window.ranFromAnotherSite === true,
    }))),
  }
  check(
    'a browser holds the site to that: nothing written into its document or made from text runs there, and it asks another site for no script, picture, frame or answer',
    holds.saidItHeld &&
      holds.ranWritten === false &&
      holds.ranFromText === false &&
      holds.ranFromAnotherSite === false &&
      holds.script === 'refused' &&
      holds.picture === 'refused' &&
      holds.answer === 'refused' &&
      anotherOne.asked.length === askedBefore,
    JSON.stringify({ ...holds, askedOfTheOtherSite: anotherOne.asked.slice(askedBefore) }),
  )
  const keepsTheSiteOut = againstPolicy(`Framing '${APP}/'`, "frame-ancestors 'none'")
  const siteFramed = await provoking(stranger, [{ says: keepsTheSiteOut, because: 'another site framed the site' }], () =>
    framedBy(anotherOne, stranger, `${APP}/`, 'main', keepsTheSiteOut),
  )
  check(
    'and a page of another site that frames the site is shown nothing of it',
    siteFramed.answered === 200 && siteFramed.shown === 0 && siteFramed.keptOut,
    JSON.stringify(siteFramed),
  )
  await anotherOne.close()
  // That browser has served, and is closed: nothing more is foreseen of it
  await stranger.context.close().catch(() => {})
  nowPairedOrClosed(stranger)
  check(
    'and with the other headers a private site needs, and none that would hold a home network to https',
    front.headers['x-frame-options'] === 'DENY' &&
      front.headers['x-content-type-options'] === 'nosniff' &&
      front.headers['referrer-policy'] === 'no-referrer' &&
      front.headers['cross-origin-opener-policy'] === 'same-origin' &&
      front.headers['cache-control'] === 'no-store' &&
      front.headers['strict-transport-security'] === undefined,
    JSON.stringify(front.headers),
  )

  // ------------------------------------------------------------------
  section('A screen')
  const forScreen = await screenCode(one)
  check(
    'the owner’s Displays page gives a code for another screen, in fours to be typed, and no address that only this machine could open',
    /^([a-z2-7]{4} ){4}[a-z2-7]{4}$/.test(forScreen.shown) && forScreen.address === null,
    `${forScreen.shown.replace(/[a-z2-7]/g, '·')}; address shown: ${forScreen.address !== null}`,
  )
  // What a code is for is asked before it is used, and asking uses nothing of it: the screen's
  // code pairs a screen below, and the owner's pairs a browser as the owner's after that
  const forOwner = await ownerAddress()
  const ownersCode = new URL(forOwner).hash.slice(1)
  const askedFirst = {
    aScreens: [await isFor(forScreen.code), await isFor(forScreen.code)].join(),
    theOwners: [await isFor(ownersCode), await isFor(ownersCode)].join(),
    aWrongOne: await isFor('abcdefghijklmnopqrst'),
    none: await isFor(undefined),
  }
  check(
    'asked what a code is for, It says whether it pairs a browser as a screen or as the owner’s, as often as it is asked, and says of a wrong code only that it is refused',
    JSON.stringify(askedFirst) === JSON.stringify({ aScreens: '200 screen,200 screen', theOwners: '200 owner,200 owner', aWrongOne: '401', none: '400' }),
    JSON.stringify(askedFirst),
  )
  // Opened in the owner's own browser, a screen's code would make that browser a screen
  const inTheOwners = await provoking(
    one,
    [{ says: refusedWith(409), of: exactly(`${APP}/session/redeem`), because: 'the owner’s own browser put a screen’s code' }],
    () =>
      page.evaluate(
        (code) =>
          fetch('/session/redeem', { method: 'POST', headers: { 'x-it-site': '1', 'content-type': 'application/json' }, body: JSON.stringify({ code }) }).then(
            async (r) => ({ status: r.status, code: (await r.json().catch(() => ({}))).code }),
          ),
        forScreen.code,
      ),
  )
  check(
    'a screen’s code put by the browser that is already the owner’s is refused, and that browser stays the owner’s',
    inTheOwners.status === 409 && inTheOwners.code === 'already_owner' && (await sessionOf(page)).role === 'owner',
    JSON.stringify(inTheOwners),
  )
  // The owner opens the screen's address in their own browser, to look at it
  const looking = await one.context.newPage()
  await looking.goto(`${APP}/pair#${forScreen.code}`)
  const looked = {
    toldItIsForTheOtherScreen: Boolean(await until(() => looking.getByText('so the code was not used here').isVisible(), 15_000)),
    offeredToBecomeAScreen: await becomeAScreen(looking).count(),
    address: looking.url(),
    role: (await sessionOf(looking)).role,
    theCodeIsStill: await isFor(forScreen.code),
  }
  await looking.close()
  check(
    'the owner who opens a screen’s address in their own browser is told it is for the other screen: the browser stays the owner’s, the code is gone from its address bar, and the code is not used',
    JSON.stringify(looked) ===
      JSON.stringify({ toldItIsForTheOtherScreen: true, offeredToBecomeAScreen: 0, address: `${APP}/`, role: 'owner', theCodeIsStill: '200 screen' }),
    JSON.stringify(looked),
  )
  // A browser that is not paired is opened at the screen's address. An address can be opened
  // anywhere, so nothing is made of the browser, and the code is not used, until whoever is at
  // it says that it is the screen.
  const third = began(await launch())
  nowNotPaired(third, 'a browser was opened at a screen’s address and never said it was the screen', { asks: 4 })
  await third.page.goto(`${APP}/pair#${forScreen.code}`)
  const askedThere = {
    offeredToBecomeAScreen: Boolean(await until(() => becomeAScreen(third.page).isVisible(), 15_000)),
    paired: await paired(third.page),
    address: third.page.url(),
    theCodeIsStill: await isFor(forScreen.code),
  }
  check(
    'a browser that is opened at a screen’s address is asked whether it is that screen, and until it says so it is not paired, and the code is gone from its address bar and is not used',
    JSON.stringify(askedThere) === JSON.stringify({ offeredToBecomeAScreen: true, paired: false, address: `${APP}/`, theCodeIsStill: '200 screen' }),
    JSON.stringify(askedThere),
  )
  const two = began(await launch())
  nowNotPaired(two, 'the screen’s browser was opened before its code was typed', { asks: 4 })
  await pairAsScreen(two.page, forScreen.shown, { typed: true })
  nowPairedOrClosed(two)
  const asScreen = await sessionOf(two.page)
  check(
    'a code typed by hand, as it is shown, pairs another browser as a screen, though it had been asked about and opened elsewhere first',
    (await paired(two.page)) && asScreen.role === 'screen',
    asScreen.role,
  )
  // The browser that was asked first says only now that it is the screen, with the code another has used
  const usedTwice = await provoking(
    third,
    [{ says: refusedWith(401), of: exactly(`${APP}/session/redeem`), because: 'a browser said it was the screen with a code another had used' }],
    async () => {
      await becomeAScreen(third.page).click()
      return (await until(() => third.page.getByText(SAYS_NO).isVisible(), 15_000)) && !(await paired(third.page))
    },
  )
  const askedOfAUsedOne = await isFor(forScreen.code)
  await third.browser.close()
  nowPairedOrClosed(third)
  check(
    'and that code, too, pairs one browser and no second, and is from then on answered as a wrong one is',
    usedTwice && askedOfAUsedOne === '401',
    askedOfAUsedOne,
  )
  // What the site offers a screen. Its pages are waited for first: that a card has nothing to pin
  // or delete it with says something only of a card that is there
  await awaited('the screen was not shown its pages', () => two.page.locator(`a.cover[href="/p/${slug}"]`).isVisible(), 20_000)
  const offered = {
    tabs: (await two.page.locator('header.bar nav a').allInnerTexts()).join(),
    pinOrDelete: await two.page.locator('.card .tray').count(),
  }
  // The front of the site, for a screen, is its pages, with nothing to start
  offered.front =
    (await until(() => two.page.locator('main.grid-view').isVisible())) && (await two.page.locator('.pl').count()) === 0 ? 'the pages' : 'something else'
  for (const managing of ['machines', 'displays']) {
    await two.page.goto(`${APP}/${managing}`)
    offered[managing] = (await until(() => two.page.locator('main.grid-view').isVisible()))
      ? 'the pages'
      : (await two.page.locator('main h1').allTextContents()).join()
  }
  await two.page.goto(`${APP}/settings`)
  await awaited('the screen was not shown its settings', () => two.page.getByText('Paired as a screen').isVisible(), 20_000)
  offered.settings = (await two.page.locator('main h2').allTextContents()).join()
  offered.buttons = (await two.page.locator('main button').allInnerTexts()).join()
  check(
    'the site offers a screen its pages and its own settings, and nothing that manages: no machines, no other displays, no pinning or deleting, no export and no erasing',
    offered.tabs === 'Pages' &&
      offered.front === 'the pages' &&
      offered.pinOrDelete === 0 &&
      offered.machines === 'the pages' &&
      offered.displays === 'the pages' &&
      // What this screen allowed pages to record is its own to see and take back
      offered.settings === 'This browser,Microphone and camera' &&
      !/Download|Erase|Forget|Revoke|Add a display/.test(offered.buttons),
    JSON.stringify(offered),
  )
  // And what the backend itself answers a screen's session that asks for those things all the same
  const wall = (await it(A, ['displays'])).find((d) => d.name === WALL)
  const asOwner = await sessionOf(page)
  const thePage = (await ask('query', 'artifacts:get', { slug }, asScreen.token)).value
  const ownersKey = await page.evaluate(() => localStorage.getItem('it.display'))
  const asksToManage = [
    ['query', 'machines:list', {}],
    ['mutation', 'machines:revoke', { machineId: a.id }],
    ['mutation', 'machines:rename', { machineId: a.id, name: `${PRIVATE_MARK}renamed` }],
    ['mutation', 'machines:toggle', { machineId: a.id, harness: 'codex', on: true }],
    ['query', 'displays:list', {}],
    ['mutation', 'displays:forget', { displayId: wall?.id }],
    // A screen is told of another display only that there is no such one
    ['mutation', 'displays:rename', { displayId: wall?.id, name: `${PRIVATE_MARK}renamed` }, 'not_found'],
    ['mutation', 'sessions:inviteScreen', {}],
    ['mutation', 'sessions:inviteMachine', {}],
    ['mutation', 'sessions:inviteOwner', {}],
    ['mutation', 'account:exportStart', {}],
    ['mutation', 'account:requestDeletion', { confirm: 'erase everything', user: asScreen.user }],
    ['query', 'sessions:list', {}],
    ['mutation', 'sessions:end', { session: asOwner.session }],
    ['mutation', 'sessions:endOthers', {}],
    ['mutation', 'artifacts:remove', { slug }],
    ['mutation', 'artifacts:rollback', { slug, version: 1 }],
    ['mutation', 'artifacts:organize', { artifactId: thePage?.id, pinned: true }],
    ['mutation', 'state:patch', { slug, patch: '{}' }],
    ['mutation', 'displays:show', { slug }],
    ['mutation', 'notifications:send', { text: `${PRIVATE_MARK}from a screen` }],
  ]
  const toldNo = []
  for (const [kind, name, args, refusedAs = 'forbidden'] of asksToManage) toldNo.push([name, await answerTo(kind, name, args, asScreen.token), refusedAs])
  check(
    'and the backend itself refuses a screen’s session each of those, and whatever only a machine may do',
    thePage?.id && wall?.id && toldNo.every(([, said, refusedAs]) => said === refusedAs),
    JSON.stringify(toldNo.filter(([, said, refusedAs]) => said !== refusedAs)),
  )
  const onAnother = await answerTo('mutation', 'mounts:create', { artifactId: thePage?.id, displayKey: ownersKey }, asScreen.token)
  check('nor is a screen given a showing on a display that is not itself', onAnother === 'not_found', onAnother)
  // What a screen is for
  const forTheScreen = await waitingAgent(A, ['--id', slug, '--timeout', '30'])
  await two.page.goto(`${APP}/p/${slug}`)
  const onScreen = two.page.frameLocator('.mount iframe:not([data-away])')
  await pageIn(two.page, { id: slug })
  await onScreen.locator('#approve').click()
  const fromScreen = await forTheScreen.answered
  check(
    'a screen shows a page, and what is done on it there reaches the agent',
    fromScreen.action === 'approve' && fromScreen.data?.plan === PLAN,
    JSON.stringify(fromScreen),
  )
  // What a page stores on one display is shown on the others at once, however fast it stores
  // it: fifty values set in half a second on the screen are all on the owner's display within
  // two seconds, and none of them is refused
  await page.goto(`${APP}/p/${slug}`)
  const onTheOwners = await pageIn(page, { id: slug })
  const storedFrom = await pageIn(two.page, { id: slug })
  const burstBegan = Date.now()
  await storedFrom.evaluate(() => {
    window.burstRefused = 0
    for (let i = 0; i < 50; i++) setTimeout(() => It.store.set(`burst-${i}`, { i }).catch(() => window.burstRefused++), i * 10)
  })
  const allShown = await until(
    () => onTheOwners.evaluate(() => Array.from({ length: 50 }, (_, i) => It.store.get(`burst-${i}`)?.i === i).every(Boolean)),
    2000,
    25,
  )
  const burstTook = Date.now() - burstBegan
  check(
    'fifty values a page stores in half a second on one display are all shown on another within two seconds, and none is refused',
    allShown && (await storedFrom.evaluate(() => window.burstRefused)) === 0,
    `${burstTook} ms`,
  )
  // And taken away again, so that the page is as it was
  await storedFrom.evaluate(() => Promise.all(Array.from({ length: 50 }, (_, i) => It.store.set(`burst-${i}`, null))))
  await until(() => onTheOwners.evaluate(() => It.store.get('burst-49') === undefined), 5000)
  await two.page.goto(`${APP}/`)
  await two.page.locator('.chip.ask', { hasText: 'Name this display' }).click()
  await two.page.locator('.reminders input').fill(SCREEN)
  await two.page.locator('.reminders input').press('Enter')
  check('a screen gives itself a name', await until(async () => (await it(A, ['displays'])).some((d) => d.name === SCREEN && d.named)))
  // The owner's display stands at the site's first page, and is told of whatever it is asked
  // to show before the agent asks for anything. From here on, every address either display
  // goes to is kept.
  const ownersIsTold = keptToldOf(page)
  await page.goto(`${APP}/`)
  await awaited('the owner’s display was not told what it is to show', () => ownersIsTold.has('displays:mine'), 20_000, 50)
  ownersIsTold.stop()
  const [ownersWent, screensWent] = [addressesOf(page), addressesOf(two.page)]
  const broughtUp = await it(A, ['open', slug, '--on', SCREEN])
  const onTheScreen = Boolean(await pageIn(two.page, { id: slug }).catch(() => undefined))
  // Another page is then brought up on the owner's display, which hears of it the way it would
  // have heard of the first. Once it shows that page it has heard everything it was told
  // before it, so every address it went to in the meantime is known.
  const wslug = `${slug}-w`
  await it(A, ['create', marked('Wall page'), '--id', wslug, '--html', '<p>w</p>'])
  const broughtUpThere = await it(A, ['open', wslug, '--on', WALL])
  const onTheWall = Boolean(await pageIn(page, { id: wslug }).catch(() => undefined))
  ownersWent.stop()
  screensWent.stop()
  check(
    'and an agent brings a page up on it by that name, and on no other display: the owner’s display goes nowhere until a page is asked for on it, and the screen stays at its own page when one is',
    broughtUp.shownOn.join() === SCREEN &&
      onTheScreen &&
      broughtUpThere.shownOn.join() === WALL &&
      onTheWall &&
      ownersWent.went.join() === `/p/${wslug}` &&
      screensWent.went.join() === `/p/${slug}`,
    JSON.stringify({ broughtUp, broughtUpThere, onTheScreen, onTheWall, theOwnersWentTo: ownersWent.went, theScreenWentTo: screensWent.went }),
  )
  await it(A, ['delete', wslug])
  await page.goto(`${APP}/p/${slug}`)
  await pageIn(page, { id: slug })

  // ------------------------------------------------------------------
  section('Paired browsers')
  /** The rows of the list of paired browsers, on the owner's Displays page. */
  const pairedRows = (p) => p.locator('section', { has: p.getByRole('heading', { name: 'Paired browsers' }) }).locator('li.row')
  /** Every paired browser there is, as the backend lists them for the owner: what the list on the page comes to show. */
  const pairedNow = async () => (await ask('query', 'sessions:list', {}, (await sessionOf(page)).token)).value ?? []
  /** The id of the display that a paired browser is, as the backend lists it beside the browser's session. */
  const displayOf = async (tab) => {
    const its = (await sessionOf(tab)).session
    return (await pairedNow()).find((row) => row.id === its)?.displays?.[0]?.id
  }
  /**
   * A paired browser lets in a screen, with a code of its own, and a machine, with another, as
   * the owner's browser does from its Displays and Machines pages. The code for the machine is
   * asked about first, as a code in an address is: It says nothing of it, and it joins the
   * machine all the same. Gives the screen, the machine with its folder, and what the browser is
   * then listed as taking along.
   */
  const letsIn = async (browser, name) => {
    const screen = await pairedByScript(`${APP}/pair#${await codeFrom(browser, 'a screen')}`)
    const invite = await codeFrom(browser, 'a machine')
    const askedAbout = await isFor(invite)
    const folder = home(name)
    const machine = await join(folder, marked(`e2e let in ${name}`), { invite: async () => invite }).catch((e) => ({ failed: e.code ?? e.message }))
    noteHome(folder, noteWhenSeen)
    const along = (await pairedNow()).find((row) => row.id === browser.session)?.along
    // Listed with exactly what it let in: the screen among the browsers that go with it, and the machine among the machines
    const listed =
      screen.role === 'screen' &&
      typeof machine.machine === 'string' &&
      JSON.stringify(along) === JSON.stringify({ browsers: [screen.session], machines: [machine.machine] })
    return { browser, screen, folder, machine, askedAbout, along, listed }
  }
  /** How each of the three stands: what the browser's cookie and the screen's earn, and what the machine is answered. */
  const standing = async (these) => ({
    browser: (await tokenWith(these.browser.cookie)).status,
    screen: (await tokenWith(these.screen.cookie)).status,
    machine: await refused(it(these.folder, ['whoami'])),
  })
  await page.goto(`${APP}/displays`)
  await pairedRows(page).first().waitFor({ timeout: 15_000 })
  const pairedAtFirst = await pairedRows(page).allInnerTexts()
  check(
    'the Displays page lists every paired browser: the one it is read on as the owner’s, and the screen',
    pairedAtFirst.filter((row) => /This browser/.test(row) && /Yours/.test(row)).length === 1 &&
      pairedAtFirst.some((row) => row.includes(SCREEN) && /Screen/.test(row)),
    `${pairedAtFirst.length} rows`,
  )
  // A browser that is only a script: it holds a session and never registers as a display. It is
  // paired with the owner's code that was asked about, twice, in the section before this one
  const byScript = await pairedByScript(forOwner)
  // It lets a screen and a machine in, which are no displays either
  const takenAlong = await letsIn(byScript, 'x1')
  const unseen = pairedRows(page).filter({ hasText: 'No display' }).filter({ hasText: 'Yours' })
  const unseenListed = await until(async () => (await unseen.count()) === 1)
  const itsRow = (await ask('query', 'sessions:list', {}, asOwner.token)).value?.find((s) => s.id === byScript.session)
  check(
    'a browser that was paired and never became a display is among them all the same, with what asked for the code that let it in: the code had been asked about and was not used by that, and is answered as a wrong one is now that it has paired a browser',
    byScript.status === 200 &&
      byScript.role === 'owner' &&
      (await isFor(ownersCode)) === '401' &&
      unseenListed &&
      itsRow?.displays.length === 0 &&
      itsRow.invitedBy?.kind === 'machine' &&
      /a code the machine/.test(await unseen.innerText()),
    JSON.stringify(itsRow),
  )
  await unseen.getByRole('button', { name: 'End' }).click()
  const saidBeforeEnding = await answerAsked(page, 'End')
  check(
    'the owner ends it there, and from that moment its cookie earns no token and the token it holds is refused',
    (await until(async () => (await tokenWith(byScript.cookie)).status === 401)) &&
      (await answerTo('query', 'artifacts:list', {}, byScript.token)) === 'unauthenticated',
  )
  const allGone = { browser: 401, screen: 401, machine: 'unauthenticated' }
  let afterTheOwnersEnding
  await until(async () => {
    afterTheOwnersEnding = await standing(takenAlong)
    return JSON.stringify(afterTheOwnersEnding) === JSON.stringify(allGone)
  }, 25_000)
  check(
    'and what it let in goes with it: the site said first how many paired browsers and machines came from it, and the screen it paired and the machine it added are ended with it, at once',
    takenAlong.listed &&
      takenAlong.askedAbout === '401' &&
      /^End (this paired browser|“.*”)\? .* 1 paired browser and 1 machine came from it, and are ended with it\.$/.test(saidBeforeEnding) &&
      JSON.stringify(afterTheOwnersEnding) === JSON.stringify(allGone) &&
      (await answerTo('query', 'artifacts:list', {}, takenAlong.screen.token)) === 'unauthenticated',
    JSON.stringify({ along: takenAlong.along, askedAbout: takenAlong.askedAbout, said: saidBeforeEnding.slice(0, 300), afterTheOwnersEnding }),
  )
  // Signing out names the session that is to end, so that a tab which still holds an earlier
  // one can end nothing but that
  const [leaves, stays] = [await pairedByScript(await ownerAddress()), await pairedByScript(await ownerAddress())]
  // The one that is to sign itself out has let a screen and a machine in first
  const leftBehind = await letsIn(leaves, 'x2')
  const signedOut = {
    namingNone: (await ending(leaves.cookie, {})).status,
    namingAnothers: await ending(leaves.cookie, { session: stays.session }).then((r) => `${r.status} ${JSON.parse(r.text || '{}').code}`),
    bothStillPaired: [(await tokenWith(leaves.cookie)).status, (await tokenWith(stays.cookie)).status].join(),
    namingItsOwn: (await ending(leaves.cookie, { session: leaves.session })).status,
    aSecondTime: (await ending(leaves.cookie, { session: leaves.session })).status,
    theOtherAfterwards: (await tokenWith(stays.cookie)).status,
  }
  check(
    'a browser signs out by naming its own session: with none named nothing is ended, naming another browser’s ends neither, and its own is ended once and leaves the other paired',
    JSON.stringify(signedOut) ===
      JSON.stringify({
        namingNone: 400,
        namingAnothers: '409 another_session',
        bothStillPaired: '200,200',
        namingItsOwn: 200,
        aSecondTime: 401,
        theOtherAfterwards: 200,
      }),
    JSON.stringify(signedOut),
  )
  const afterItsOwnSignOut = await standing(leftBehind)
  check(
    'and a browser that signs itself out ends only its own pairing: the screen it paired and the machine it added stay as they were',
    leftBehind.listed && JSON.stringify(afterItsOwnSignOut) === JSON.stringify({ browser: 401, screen: 200, machine: 'ok' }),
    JSON.stringify({ along: leftBehind.along, afterItsOwnSignOut }),
  )
  await ending(leftBehind.screen.cookie, { session: leftBehind.screen.session })
  await it(leftBehind.folder, ['logout']).catch(() => {})
  // Each session's cookie is named for that session, so that an answer about one session sets or
  // clears no other's, however late it comes. The browser that stayed paired is paired again
  // while it holds its cookie. Then answers about its earlier session, which is over, reach it
  // while it holds the later one.
  const secondPairing = await pairedByScript(await ownerAddress(), { holding: [stays.cookie] })
  const [earlier, later] = ['the earlier session’s', 'the later session’s']
  const theTwo = { [earlier]: stays, [later]: secondPairing }
  const lateEnding = await ending([stays.cookie, secondPairing.cookie], { session: stays.session })
  const lateToken = await tokenWith(stays.cookie)
  const withBoth = await tokenWith([stays.cookie, secondPairing.cookie])
  const cookiesSaid = {
    pairedAgain: cookiesIn(secondPairing.redeemed, theTwo).join(', '),
    endingTheEarlier: `${lateEnding.status} ${JSON.parse(lateEnding.text || '{}').code}: ${cookiesIn(lateEnding, theTwo).join(', ')}`,
    askedWithTheEarlier: `${lateToken.status}: ${cookiesIn(lateToken.answer, theTwo).join(', ')}`,
    askedWithBoth: `${withBoth.status} ${withBoth.session === secondPairing.session ? 'as the later session' : 'as another'}: ${cookiesIn(withBoth.answer, theTwo).join(', ')}`,
    theLaterAfterwards: (await tokenWith(secondPairing.cookie)).status,
  }
  check(
    'each session’s cookie is named for that session, and no answer sets or clears another’s: pairing a browser again sets the new session’s, first, and clears the one it held, and an answer about the session that is over clears that one’s alone, whenever it comes',
    JSON.stringify(cookiesSaid) ===
      JSON.stringify({
        pairedAgain: `${later} set, ${earlier} cleared`,
        endingTheEarlier: `409 another_session: ${earlier} cleared`,
        askedWithTheEarlier: `401: ${earlier} cleared`,
        askedWithBoth: `200 as the later session: ${earlier} cleared`,
        theLaterAfterwards: 200,
      }),
    JSON.stringify(cookiesSaid),
  )
  await ending(secondPairing.cookie, { session: secondPairing.session })
  // Two tabs of the owner's browser, and a fresh pairing in the second while the first is open.
  // The checks before this one asked for many tokens under this browser's session, and a
  // session is given them back at one a second: the step is begun once it has enough again
  // for two tabs to load and be asked about, so that neither is told to wait
  await sleep(15_000)
  const secondTab = await one.context.newPage()
  await secondTab.goto(APP)
  await awaited('the second tab was not shown the site as a paired browser', () => paired(secondTab), 20_000)
  const sessionBefore = await sessionOf(page)
  const pairedBefore = (await pairedNow()).length
  const endings = []
  const noteEnding = (r) => {
    if (new URL(r.url()).pathname === '/session/end') endings.push(r.method())
  }
  one.context.on('request', noteEnding)
  /** What a tab is answered the next time it asks the site, by itself, whether its browser is paired: a tab asks when it hears from another that the pairing changed. */
  const asksForItself = (tab) =>
    tab
      .waitForResponse((r) => r.url() === `${APP}/session/token`, { timeout: 30_000 })
      .then(
        (r) => r.status(),
        () => 'it did not ask',
      )
  const firstTabAsked = asksForItself(page)
  await secondTab.goto(await ownerAddress())
  await awaited('the second tab was not paired by the address `it site` printed', () => paired(secondTab), 20_000)
  // The first tab hears of the new pairing and asks for itself. Once it has its answer, and
  // has asked once more for the run, it has begun whatever it was going to do about it: ending
  // the new session, were it going to.
  const firstTabWasTold = await firstTabAsked
  const [sessionAfter, inTheFirstTab] = [await sessionOf(secondTab), await sessionOf(page)]
  // A tab that goes on as a paired one shows the site's bar, once it has connected again under the new session
  const bothShowTheSite = Boolean(await until(() => paired(page), 8000)) && Boolean(await until(() => paired(secondTab), 8000))
  check(
    'a second tab that pairs the browser afresh while the first is open leaves both paired: the browser has the new session, the first tab hears of it and is under it too, neither tab is sent back to the pairing screen, and neither asks for a session to be ended',
    sessionAfter.status === 200 &&
      sessionAfter.session !== sessionBefore.session &&
      firstTabWasTold === 200 &&
      inTheFirstTab.session === sessionAfter.session &&
      bothShowTheSite &&
      endings.length === 0,
    JSON.stringify({
      status: sessionAfter.status,
      another: sessionAfter.session !== sessionBefore.session,
      firstTabWasTold,
      theFirstTabIsUnderIt: inTheFirstTab.session === sessionAfter.session,
      bothShowTheSite,
      endings,
    }),
  )
  one.context.off('request', noteEnding)
  const pairedAfter = await pairedNow()
  await page.goto(`${APP}/displays`)
  // The list on the page is read once it shows as many as there are
  const rowsAfter = await until(async () => {
    const rows = await pairedRows(page).allInnerTexts()
    return rows.length === pairedAfter.length && rows.length > 0 ? rows : undefined
  }, 15_000)
  check(
    'and the first tab goes on as the owner’s under the session the browser has now, which took the place among the paired browsers of the one it had',
    pairedAfter.length === pairedBefore &&
      pairedAfter.filter((s) => s.mine).length === 1 &&
      pairedAfter.some((s) => s.id === sessionAfter.session) &&
      !pairedAfter.some((s) => s.id === sessionBefore.session) &&
      rowsAfter?.filter((row) => /This browser/.test(row)).length === 1 &&
      (await sessionOf(page)).session === sessionAfter.session &&
      (await answerTo('query', 'artifacts:list', {}, sessionBefore.token)) === 'unauthenticated',
    `${pairedBefore} paired before, ${pairedAfter.length} after; the page lists ${rowsAfter?.length ?? 'another number'}`,
  )
  await secondTab.close()

  // A browser of its own for what follows: it is signed out, paired again, and forgotten
  const lateOne = began(await launch())
  const [tabOne, tabTwo] = [lateOne.page, await lateOne.context.newPage()]
  await tabOne.goto(await ownerAddress())
  await awaited('the browser was not paired by the address `it site` printed', () => paired(tabOne), 20_000)
  await tabTwo.goto(APP)
  await awaited('the second tab of that browser was not shown the site as a paired browser', () => paired(tabTwo), 20_000)
  const signsOut = await sessionOf(tabOne)
  // The display the browser registered as, given a name so that it is told from every other
  const LATE = marked('Test late')
  const itsDisplay = await awaited(
    'the browser did not register as a display',
    async () => (await pairedNow()).find((row) => row.id === signsOut.session)?.displays[0],
    20_000,
  )
  await ask('mutation', 'displays:rename', { displayId: itsDisplay.id, name: LATE }, signsOut.token)
  await page.goto(`${APP}/displays`)
  const itsRowThere = page.locator('li.row', { has: page.locator('.row-name', { hasText: LATE }) })
  await awaited(
    'the owner’s Displays page did not list that browser’s display by its name',
    () => itsRowThere.getByRole('button', { name: 'Forget' }).isVisible(),
    20_000,
  )
  const pairsAfresh = await ownerAddress()
  // The first tab signs out. What It answers is kept from the browser for a while: the session
  // is over by then, and the browser has not heard.
  let heard
  const wasAnswered = new Promise((resolve) => {
    heard = resolve
  })
  let letGo
  const keptBack = new Promise((resolve) => {
    letGo = resolve
  })
  // The request the first tab signs out with, which is the one whose answer is kept back: the
  // site asks for an ended session's cookie to be cleared at the same address, and an answer to
  // that is no answer to signing out
  let signingOut
  await lateOne.context.route('**/session/end', async (route) => {
    signingOut ??= route.request()
    const response = await route.fetch()
    const lines = response
      .headersArray()
      .filter((header) => header.name.toLowerCase() === 'set-cookie')
      .map((header) => header.value)
    // From here the session is over at It, and the browser, kept from the answer, does not know: the check of what it names a session for is told
    if (response.status() === 200 && new URL(route.request().url()).pathname === '/session/end' && route.request().postDataJSON()?.session === signsOut.session)
      lateOne.over.push({ session: signsOut.session, from: Date.now() })
    heard({ status: response.status(), cookies: cookiesIn({ headers: { 'set-cookie': lines } }, { 'the session that signed out': signsOut }).join(', ') })
    await keptBack
    await route.fulfill({ response })
  })
  await tabOne.goto(`${APP}/settings`)
  // Its session is over from the moment It hears, and its other tab is refused a token until it pairs the browser again
  nowNotPaired(lateOne, 'a browser signed out in one of its two tabs', { asks: 6 })
  await tabOne.getByRole('button', { name: 'Sign out', exact: true }).click()
  const theAnswer = await Promise.race([wasAnswered, sleep(30_000)])
  if (!theAnswer) throw new Error('the browser that was told to sign out did not ask for its session to be ended within thirty seconds')
  // The browser's pairing has ended, and the display it was is still there. It is said to be
  // not paired wherever displays are listed, and a page asked onto it is reported as not shown.
  // The stack may have served runs before this one, and a display one of those left is no part of this: the three this run named are looked at
  const namedHere = { [LATE]: 'it', [WALL]: 'the owner’s', [SCREEN]: 'the screen’s' }
  const whileEnded = {
    listedAs: (await it(A, ['displays']))
      .filter((d) => d.name in namedHere)
      .map((d) => `${namedHere[d.name]}: ${d.paired}`)
      .sort(),
    // Named, and showing nothing, the page is refused as a notification to that display is,
    // with why and with the page's link to give instead
    askedOnto: await it(A, ['open', slug, '--on', LATE]).then(
      (said) => ({ shownOn: said.shownOn, notShownOn: said.notShownOn }),
      (e) => {
        let hint = ''
        try {
          hint = JSON.parse(e.stderr.trim().split('\n').pop())?.error?.hint ?? ''
        } catch {}
        return {
          refused: e.code,
          exit: e.exit,
          saysWhy: /is not paired any more/.test(e.message),
          givesLink: /Or give the user its link: http:\/\/\S+\/p\//.test(hint),
        }
      },
    ),
    saidOnThePage: Boolean(await until(() => itsRowThere.getByText('Not paired').isVisible(), 10_000)),
  }
  // While the answer is on its way, the browser is paired again in its other tab
  await tabTwo.goto(pairsAfresh)
  await awaited(
    'the second tab was not paired afresh while the first was signing out',
    async () => (await paired(tabTwo)) && (await sessionOf(tabTwo)).session !== signsOut.session,
    20_000,
  )
  const pairedAfresh = await sessionOf(tabTwo)
  nowPairedOrClosed(lateOne)
  // Paired again, the browser is the display it was
  const sameDisplay = await until(
    async () => (await pairedNow()).find((row) => row.id === pairedAfresh.session)?.displays.some((d) => d.id === itsDisplay.id && d.name === LATE),
    20_000,
  )
  const listedAgain = (await it(A, ['displays'])).find((d) => d.name === LATE)?.paired
  check(
    'a display whose browser’s pairing has ended stays, and is said to be not paired where an agent lists the displays and on the owner’s Displays page; an agent that asks for a page on it is refused, with why and with the page’s link; and paired again, the browser is that same display',
    JSON.stringify(whileEnded) ===
      JSON.stringify({
        listedAs: ['it: false', 'the owner’s: true', 'the screen’s: true'],
        askedOnto: { refused: 'not_paired', exit: 1, saysWhy: true, givesLink: true },
        saidOnThePage: true,
      }) &&
      sameDisplay &&
      listedAgain === true,
    JSON.stringify({ ...whileEnded, sameDisplay, listedAgain }),
  )
  // Now the answer reaches the first tab. It is about the session that was signed out, and the
  // browser holds another by now.
  const reachedIt = tabOne
    .waitForResponse((r) => r.request() === signingOut, { timeout: 30_000 })
    .then(
      (r) => r.status(),
      () => 'never',
    )
  // The tab the answer reaches asks what the browser is now. Once it has its answer it has
  // begun whatever it was going to do about it: unpairing the browser, were it going to. The
  // other tab is then asked by the run.
  const tabOneAsked = asksForItself(tabOne)
  letGo()
  const lateAnswer = {
    was: `${theAnswer.status}: ${theAnswer.cookies}`,
    reachedTheTab: await reachedIt,
    // The first tab finds out what the browser is now, and shows the site under the new pairing within a few seconds
    firstTabShowsTheSite: Boolean(await until(() => paired(tabOne), 8000)),
    thatTabAskedForItself: await tabOneAsked,
  }
  const afterIt = await sessionOf(tabTwo)
  Object.assign(lateAnswer, {
    browserHolds: (await lateOne.context.cookies())
      .map((c) => (c.name === cookieOf(pairedAfresh.session) ? 'the new session’s cookie' : 'another cookie'))
      .join(', '),
    tokenUnder: `${afterIt.status} ${afterIt.session === pairedAfresh.session ? 'the new session' : 'another'}`,
    secondTabShowsTheSite: Boolean(await until(() => paired(tabTwo), 8000)),
  })
  check(
    'an answer to signing out that reaches a browser after it was paired again in another tab takes nothing from the new pairing: it clears the cookie of the session that ended and no other, the browser goes on holding the new session’s and is given tokens under it, and neither tab is sent to the pairing screen',
    JSON.stringify(lateAnswer) ===
      JSON.stringify({
        was: '200: the session that signed out cleared',
        reachedTheTab: 200,
        firstTabShowsTheSite: true,
        thatTabAskedForItself: 200,
        browserHolds: 'the new session’s cookie',
        tokenUnder: '200 the new session',
        secondTabShowsTheSite: true,
      }),
    JSON.stringify(lateAnswer),
  )
  // Whatever is still on its way through the route when the browser is closed is let go, and not taken for the run failing
  await lateOne.context.unrouteAll({ behavior: 'ignoreErrors' })
  // That browser pairs a screen, and the owner then forgets the display it is. The site says
  // first what goes with it, and the browser's pairing and the screen's end with the display.
  const pairedByIt = await pairedByScript(`${APP}/pair#${await codeFrom(pairedAfresh, 'a screen')}`)
  await page.goto(`${APP}/displays`)
  await awaited(
    'the owner’s Displays page did not list that browser’s display once it was paired again',
    () => itsRowThere.getByRole('button', { name: 'Forget' }).isVisible(),
    20_000,
  )
  // Each of its two tabs learns that the pairing has ended, and the run asks as the site does until it has
  nowNotPaired(lateOne, 'the display of a browser with two tabs open was forgotten', { asks: 10 })
  await itsRowThere.getByRole('button', { name: 'Forget' }).click()
  const saidBeforeForgetting = await answerAsked(page, 'Forget')
  const forgotten = {
    theScreenItPaired: await until(async () => ((await tokenWith(pairedByIt.cookie)).status === 401 ? 401 : undefined), 20_000),
    theBrowser: await until(async () => ((await sessionOf(tabTwo)).status === 401 ? 401 : undefined), 20_000),
    stillListed: (await it(A, ['displays'])).filter((d) => d.name === LATE).length,
  }
  check(
    'forgetting a display ends its browser’s pairing and, with it, the screen that browser paired: the site says first that a paired browser goes with it, and the display is listed no more',
    pairedByIt.role === 'screen' &&
      /^Forget “.*”\? .* 1 paired browser came from it, and is ended with it\.$/.test(saidBeforeForgetting) &&
      JSON.stringify(forgotten) === JSON.stringify({ theScreenItPaired: 401, theBrowser: 401, stillListed: 0 }),
    JSON.stringify({ said: saidBeforeForgetting.replace(/“[^”]*”/, '“…”').slice(0, 300), ...forgotten }),
  )
  await lateOne.context.close()
  nowPairedOrClosed(lateOne)
  // A browser may still hold the cookies of many sessions that are over. None of them pairs it,
  // and what it is answered clears four of them at once, and no more
  const over = [byScript, takenAlong.screen, leaves, leftBehind.screen, stays, secondPairing, pairedByIt]
  const withMany = await tokenWith(over.map((ended) => ended.cookie))
  const clearedOfMany = cookiesIn(withMany.answer, Object.fromEntries(over.map((ended, n) => [`session ${n + 1}’s`, ended])))
  check(
    'a browser that holds the cookies of seven sessions that are over is paired by none of them, and the answer clears four of those cookies and touches nothing else',
    withMany.status === 401 &&
      clearedOfMany.length === 4 &&
      new Set(clearedOfMany).size === 4 &&
      clearedOfMany.every((line) => /^session \d’s cleared$/.test(line)),
    `${withMany.status}: ${clearedOfMany.join(', ')}`,
  )
  // The routes a browser's session is made, used and ended by are the door's to pass on: asked
  // of the backend's own port, which only this machine can reach, they answer nobody, whatever
  // the asking carries
  const pastTheDoor = []
  for (const [route, body] of [
    ['/session/code', { code: 'abcdefghijklmnopqrst' }],
    ['/session/redeem', { code: 'abcdefghijklmnopqrst' }],
    ['/session/token', undefined],
    ['/session/end', { session: asOwner.session }],
  ])
    pastTheDoor.push(
      (
        await plain(`${STACK.http}${route}`, {
          method: 'POST',
          headers: { 'x-it-site': '1', 'x-it-door': 'made-up', origin: APP, 'content-type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        })
      ).status,
    )
  check(
    'the backend’s own port answers none of the routes for a browser’s session: only what came through the door is answered',
    pastTheDoor.join() === '403,403,403,403',
    pastTheDoor.join(),
  )
  // Wrong codes, a hundred and twenty of them, through the door: put for a browser, put for a
  // machine, and asked about as the site asks before it uses one, by turns. The door stops
  // listening to an address after ten in a minute, whichever of the three they were, so they
  // come ten each from twelve of this machine's own addresses: each is refused, none is told to
  // wait, and a right code of either kind is as good afterwards as it was.
  const rightOne = await ownerAddress()
  const forAMachine = await inviteMachine()
  const { x, y } = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' })
  const atItsAddress = `http://127.0.0.1:${STACK.port}`
  /** One wrong code, sent from one of this machine's own addresses: put for a browser, put for a machine, or asked about, by turns. */
  const wrongFrom = (localAddress, n) =>
    plain(`${atItsAddress}${['/session/redeem', '/bridge/enroll', '/session/code'][n % 3]}`, {
      method: 'POST',
      localAddress,
      headers: { 'x-it-site': '1', origin: atItsAddress, 'content-type': 'application/json' },
      body: JSON.stringify({
        code: `wrong-code-${n}`,
        ...(n % 3 === 1 ? { publicKey: { kty: 'EC', crv: 'P-256', x, y }, name: `${PRIVATE_MARK}nobody` } : {}),
      }),
    }).then(
      (r) => `${r.status}${r.status === 429 ? ` ${JSON.parse(r.text || '{}').error ?? JSON.parse(r.text || '{}').code}` : ''}`,
      (e) => `no such address (${e.code})`,
    )
  const wrongOnes = []
  for (let from = 10; from < 22; from++) for (let n = 0; n < 10; n++) wrongOnes.push(await wrongFrom(`127.0.0.${from}`, from * 10 + n))
  // And an eleventh and a twelfth from one more address, which is the one the door stops
  // listening to. Three of its first ten were only asked about, and count as the others do;
  // the twelfth is one that is asked about, and is not passed on either.
  const atTheDoor = []
  for (let n = 0; n < 12; n++) atTheDoor.push(await wrongFrom('127.0.0.2', n))
  // macOS is the one system that does so: anywhere else, a connection that failed is a fault, and fails the checks
  if (process.platform === 'darwin' && wrongOnes[0].startsWith('no such address'))
    console.log(
      '  skip  wrong codes in bulk, and the door’s count of them from one address: this system gives a program only the one address of its own to send from',
    )
  else {
    const afterThem = await pairedByScript(rightOne)
    const joinedAfterThem = await join(home('late'), marked('e2e after wrong codes'), { invite: async () => forAMachine }).catch((e) => ({ failed: e.code }))
    check(
      'a hundred and twenty wrong codes, put for a browser, put for a machine and asked about by turns, are each refused and none is told to wait, and take nothing from a right code of either kind',
      new Set(wrongOnes).size === 1 &&
        wrongOnes[0] === '401' &&
        afterThem.status === 200 &&
        afterThem.role === 'owner' &&
        typeof joinedAfterThem.machine === 'string',
      JSON.stringify({ wrongOnes: [...new Set(wrongOnes)], browser: afterThem.status, machine: joinedAfterThem }),
    )
    check(
      'the door refuses an address its eleventh wrong code in a minute without asking the backend, whether its codes were put or only asked about, while a right code from another address is still taken',
      atTheDoor.slice(0, 10).every((said) => said === '401') &&
        atTheDoor.slice(10).every((said) => said === '429 too_many_wrong_codes') &&
        afterThem.status === 200,
      JSON.stringify(atTheDoor),
    )
    // And typed in a browser, as a person types them. That browser's requests reach the door
    // from an address of their own, so that the address the door stops listening to is no
    // other browser's and nothing else's in the run.
    const fromItsOwn = await wayFrom('127.0.0.3')
    const typist = began(await launch({ context: { proxy: fromItsOwn.proxy } }))
    nowNotPaired(typist, 'a browser was opened to type wrong codes in, and never paired', { asks: 4 })
    const typedWrong = during(typist, [
      { says: refusedWith(401), of: exactly(`${APP}/session/redeem`), times: 10, because: 'ten wrong codes were typed in a browser' },
      { says: refusedWith(429), of: exactly(`${APP}/session/redeem`), because: 'an eleventh wrong code was typed within the minute' },
    ])
    await typist.page.goto(APP)
    const pairIt = typist.page.getByRole('button', { name: 'Pair this browser' })
    const eleven = { answered: [] }
    for (let n = 1; n <= 11; n++) {
      const answered = typist.page
        .waitForResponse((r) => new URL(r.url()).pathname === '/session/redeem', { timeout: 15_000 })
        .then(
          (r) => r.status(),
          () => 'no answer',
        )
      await typist.page.getByLabel('Pairing code').fill(`wrong code number ${n}`)
      await pairIt.click()
      eleven.answered.push(await answered)
      // The site has said what became of the code once the button can be pressed again
      await until(() => pairIt.isEnabled(), 5000, 20)
      if (n === 10) eleven.afterTheTenth = (await typist.page.locator('[role=alert]').allInnerTexts()).join(' ')
    }
    eleven.answered = eleven.answered.join()
    eleven.afterTheEleventh = (await typist.page.locator('[role=alert]').allInnerTexts()).join(' ')
    eleven.leftAsTyped = await typist.page.getByLabel('Pairing code').inputValue()
    eleven.paired = await paired(typist.page)
    typedWrong()
    check(
      'typed in a browser, ten wrong codes are each said to be wrong, and an eleventh within the minute is said not to have been tried, with how long to wait, and is left where it was typed',
      eleven.answered === '401,401,401,401,401,401,401,401,401,401,429' &&
        eleven.afterTheTenth.startsWith(SAYS_NO) &&
        /^Too many wrong codes have come from this device in the last minute, so this one was not tried\. Wait (a minute|\d+ seconds?), and then try it again\.$/.test(
          eleven.afterTheEleventh,
        ) &&
        eleven.leftAsTyped === 'wrong code number 11' &&
        eleven.paired === false,
      JSON.stringify(eleven),
    )
    await typist.context.close().catch(() => {})
    nowPairedOrClosed(typist)
    await fromItsOwn.close()
    await ending(afterThem.cookie, { session: afterThem.session })
    await it(home('late'), ['logout']).catch(() => {})
  }

  // ------------------------------------------------------------------
  section('What a machine may do')
  const asB = await machineToken(B)
  const asA = await machineToken(A)
  const seenByB = await it(B, ['list'])
  await it(B, ['set', slug, 'kept', `${PRIVATE_MARK}by the second machine`])
  check(
    'a second machine sees the pages the first sees, and may change one as any of the person’s machines may',
    seenByB.map((p) => p.id).join() === (await it(A, ['list'])).map((p) => p.id).join() &&
      seenByB.some((p) => p.id === slug) &&
      (await it(B, ['read', slug])).id === slug &&
      (await it(A, ['state', slug])).state.kept === `${PRIVATE_MARK}by the second machine`,
    JSON.stringify(seenByB.map((p) => p.id)),
  )
  const ownersOnly = [
    ['query', 'machines:list', {}],
    ['mutation', 'machines:revoke', { machineId: a.id }],
    ['mutation', 'machines:rename', { machineId: b.machine, name: `${PRIVATE_MARK}renamed` }],
    ['mutation', 'displays:forget', { displayId: wall?.id }],
    ['mutation', 'displays:rename', { displayId: wall?.id, name: `${PRIVATE_MARK}renamed` }],
    ['mutation', 'sessions:inviteScreen', {}],
    ['mutation', 'account:exportStart', {}],
    ['mutation', 'account:requestDeletion', { confirm: 'erase everything', user: asScreen.user }],
    ['query', 'sessions:list', {}],
    ['mutation', 'sessions:end', { session: asOwner.session }],
    ['mutation', 'sessions:endOthers', {}],
    ['mutation', 'artifacts:organize', { artifactId: thePage?.id, pinned: true }],
    ['mutation', 'mounts:create', { artifactId: thePage?.id, displayKey: ownersKey }],
    [
      'mutation',
      'actions:submit',
      {
        artifactId: thePage?.id,
        displayKey: ownersKey,
        envelope: { v: 1, clientActionId: randomBytes(16).toString('hex'), name: 'approve', payload: '{}', contentVersion: 1, attended: true },
      },
    ],
  ]
  const machinesToldNo = []
  for (const [who, token] of [
    ['the second', asB],
    ['the first', asA],
  ])
    for (const [kind, name, args] of ownersOnly) machinesToldNo.push([who, name, await answerTo(kind, name, args, token)])
  check(
    'and what only the owner’s browser may do, or only a browser at all, is refused to it as it is to the machine It runs on',
    machinesToldNo.every(([, , said]) => said === 'forbidden'),
    JSON.stringify(machinesToldNo.filter(([, , said]) => said !== 'forbidden')),
  )

  // ------------------------------------------------------------------
  section('Privacy')
  // Where a sign-out the backend could not be told about is presented later, by a browser that
  // may not be paired any more: the door passes it on, and it asks for nothing but the token
  const reached = await provoking(
    one,
    [{ says: refusedWith(401), of: exactly(`${APP}/display/signout`), because: 'the site presented a sign-out token that is none' }],
    () =>
      page.evaluate(() =>
        fetch('/display/signout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'not-a-token' }) }).then(
          (r) => r.status,
          (e) => `blocked: ${e.message}`,
        ),
      ),
  )
  check('the site can reach the address where a sign-out that was not recorded is presented later', reached === 401, String(reached))
  // ------------------------------------------------------------------
  section('The network')
  // Until it is told otherwise It answers this machine alone. Told to, it answers at every
  // address the machine has, to whoever on the network asks, and gives nothing but the pairing
  // screen to anyone without a code. It is turned off again when these checks are done,
  // whatever became of them.
  const offAtFirst = await it(A, ['network'])
  /** Every address this machine has on a network, as the system lists them: none that is the machine's own to itself, and none that reaches no further than one link. */
  const onANetwork = Object.values(os.networkInterfaces())
    .flat()
    .filter((address) => address && !address.internal && !(address.family === 'IPv6' && /^fe80:/i.test(address.address)))
    .map((address) => address.address)
  /** Whether anything takes a connection at an address and a port of this machine. */
  const takesAConnection = (host, port) =>
    new Promise((resolve) => {
      const socket = net.connect({ host, port: Number(port) })
      const answer = (taken) => {
        socket.destroy()
        resolve(taken)
      }
      socket.setTimeout(1500, () => answer(false))
      socket.once('connect', () => answer(true))
      socket.once('error', () => answer(false))
    })
  /** What of It takes a connection at any of those addresses: the site, the pages, or either of the backend program's two ports. Nothing is asked of whatever answers. */
  const reachedFromANetwork = async () => {
    const reached = new Set()
    for (const host of onANetwork)
      for (const [what, port] of [
        ['the site', STACK.port],
        ['the pages', pagesPort],
        ['the backend', new URL(STACK.api).port],
        ['the backend’s own routes', new URL(STACK.http).port],
      ])
        if (await takesAConnection(host, port)) reached.add(what)
    return [...reached].join(', ')
  }
  const reachedAtFirst = await reachedFromANetwork()
  // A person who runs the suite on their own machine has not asked for It to be opened to
  // whatever network they are on: it is, where CI runs the suite or IT_E2E_NETWORK=1 says so
  const mayOpen = Boolean(process.env.CI) || process.env.IT_E2E_NETWORK === '1'
  if (!mayOpen)
    console.log(
      '  skip  turning the network on and reaching It from it: set IT_E2E_NETWORK=1 to have the run open its test stack to this machine’s network for a moment',
    )
  // The door closes and opens again as the network is turned on, and as it is turned off. A
  // browser that has the site open then may find, for that moment, nothing to connect to
  const doorMoved = [one, two].map((open_) => during(open_, closedUnder(APP, pages, 'the door was closed and opened under an open site', open_.stillsLost)))
  /**
   * What the showing's address answers once something answers there. The door stops answering
   * for a moment as it is opened to the network or closed to it, at the site's port and at the
   * pages' each in its turn, and a connection made in that moment is dropped: so it is asked
   * until it is answered, whatever the answer is.
   */
  const answeredAt = async (url) => (await until(() => servedAt(url), 15_000, 250)) ?? 'nothing answered there'
  // A page is open on the screen of this machine all the while. Its showing is asked, as the
  // page itself asks, before the network is turned on, once it is on, and once it is off again
  const openAllTheWhile = (await shownFrame(two.page))?.url()
  const openThroughout = { before: openAllTheWhile ? await answeredAt(openAllTheWhile) : 'no page was open on the screen' }
  const turnedOn = mayOpen ? await it(A, ['network', 'on']) : { network: false, addresses: [] }
  if (mayOpen && openAllTheWhile) openThroughout.whenOn = await answeredAt(openAllTheWhile)
  /** This machine's own address on a network, where it has one: the first It names that is a plain numbered one. */
  const near = (turnedOn.addresses ?? []).find((address) => /^http:\/\/\d+\.\d+\.\d+\.\d+:\d+$/.test(address))
  /** Whether the system itself gives this machine an address on a private network, which It then has to name. */
  const onAPrivateOne = onANetwork.some((address) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address))
  let four
  let turnedOff
  try {
    check(
      'until it is told otherwise It answers this machine alone, and says so: nothing of it takes a connection at any address the machine has on a network',
      offAtFirst.network === false && offAtFirst.addresses.length === 0 && reachedAtFirst === '',
      `${JSON.stringify(offAtFirst)}; of ${onANetwork.length} address(es) on a network, reached: ${reachedAtFirst || 'nothing'}`,
    )
    if (mayOpen)
      check(
        '`it network on` says where on the network It then is',
        turnedOn.network === true && (await it(A, ['status'])).network?.on === true && (Boolean(near) || !onAPrivateOne),
        JSON.stringify({ on: turnedOn.network, addresses: turnedOn.addresses?.length, theSystemLists: onANetwork.length, onAPrivateOne }),
      )
    if (mayOpen && !near) console.log('  skip  reaching It from the network: this machine has no address on one')
    if (near) {
      const there = await until(
        () =>
          plain(`${near}/`).then(
            (r) => r.status === 200,
            () => false,
          ),
        15_000,
        500,
      )
      const byAnotherName = await plain(`${near}/`, { headers: { host: 'evil.example' } }).catch(() => ({ status: 0 }))
      const withoutACode = {
        session: (await plain(`${near}/session/token`, { method: 'POST', headers: { 'x-it-site': '1', origin: near } })).status,
        call: (
          await plain(`${near}/api/query`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: 'artifacts:list', args: {}, format: 'json' }),
          })
        ).text,
        wrongCode: (
          await plain(`${near}/session/redeem`, {
            method: 'POST',
            headers: { 'x-it-site': '1', origin: near, 'content-type': 'application/json' },
            body: '{"code":"abcdefghijklmnopqrst"}',
          })
        ).status,
      }
      const reachedWhenOn = await reachedFromANetwork()
      check(
        'the door then answers at the machine’s own address on the network within a few seconds, and still not to a name that is not the machine’s; the site and the pages can be reached there, and the backend program still cannot',
        there && byAnotherName.status === 421 && reachedWhenOn === 'the site, the pages',
        `there: ${there}; by another name: ${byAnotherName.status}; reached: ${reachedWhenOn || 'nothing'}`,
      )
      // At an address of the internet's that this machine has, as a public IPv6 address is, nothing of It takes a connection
      const internets = onANetwork.filter(
        (host) =>
          /^[23][0-9a-f]{3}:/i.test(host) ||
          (/^\d+\.\d+\.\d+\.\d+$/.test(host) &&
            !/^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host)),
      )
      const atTheInternets = []
      for (const host of internets) for (const port of [STACK.port, pagesPort]) if (await takesAConnection(host, port)) atTheInternets.push(port)
      if (!internets.length) console.log('  skip  that It takes no connection at an address of the internet’s: this machine has none')
      else
        check(
          'and at none of the machine’s addresses of the internet’s, where a request is refused before It hears of it',
          atTheInternets.length === 0,
          `of ${internets.length} such address(es), taken at: ${atTheInternets.length ? atTheInternets.join(', ') : 'none'}`,
        )
      check(
        'and whoever reaches it there without a code has no session, is answered by no function, and is not paired by a wrong code',
        withoutACode.session === 401 && /"unauthenticated"/.test(withoutACode.call) && withoutACode.wrongCode === 401,
        JSON.stringify({ ...withoutACode, call: withoutACode.call.slice(0, 120) }),
      )
      // The owner's browser, on the machine itself, now shows what another screen opens
      const forThere = await screenCode(one)
      check(
        'once the network is on, “Add a display” shows the address another screen opens, at this machine’s address on the network, with a picture of it for a camera',
        forThere.address === `${near}/pair#${forThere.code}` && forThere.pictured,
        `${String(forThere.address).replace(/#.*/, '#…')}; pictured: ${forThere.pictured}`,
      )
      // The owner opens that address in their own browser, to look at it. At the machine's
      // address on the network that browser holds no session, so nothing tells It that it is the
      // owner's: it is asked whether it is the screen, as any browser is, and until it says so
      // nothing is made of it and the code is left for the screen.
      const lookingThere = await one.context.newPage()
      // There that browser holds no session, and the site it loads there is refused a token
      const refusedThere = foresee(one, {
        says: refusedWith(401),
        of: exactly(`${near}/session/token`),
        times: 2,
        because: 'the owner’s browser opened the site at the machine’s address on the network, where it holds no session',
      })
      await lookingThere.goto(forThere.address)
      const lookedThere = {
        offeredToBecomeAScreen: Boolean(await until(() => becomeAScreen(lookingThere).isVisible(), 15_000)),
        pairedThere: await paired(lookingThere),
        theCodeIsStill: await isFor(forThere.code, near),
      }
      await lookingThere.close()
      refusedThere()
      lookedThere.onTheMachineItself = (await sessionOf(page)).role
      check(
        'the owner who opens that address in their own browser, where their session does not reach, is asked first and not made a screen: the code is not used, and their browser is the owner’s as before',
        JSON.stringify(lookedThere) ===
          JSON.stringify({ offeredToBecomeAScreen: true, pairedThere: false, theCodeIsStill: '200 screen', onTheMachineItself: 'owner' }),
        JSON.stringify(lookedThere),
      )
      four = began(await launch())
      namesSessionsAt(four, near)
      nowNotPaired(four, 'a screen opened the address before it said it was the screen', { asks: 4, at: near })
      await pairAsScreen(four.page, forThere.code, { at: near })
      nowPairedOrClosed(four)
      const waitingThere = await waitingAgent(A, ['--id', slug, '--timeout', '30'])
      await four.page.goto(`${near}/p/${slug}`)
      const whereThere = (await pageIn(four.page, { id: slug, site: near })).url()
      await four.page.frameLocator('.mount iframe:not([data-away])').locator('#approve').click()
      const fromThere = await waitingThere.answered
      check(
        'a screen that opens that address afterwards, and says it is the screen, is paired as one, is shown a page at that same address of the machine’s, and what is done on it reaches the agent',
        (await sessionOf(four.page)).role === 'screen' &&
          SHOWING.test(whereThere) &&
          new URL(whereThere).hostname === new URL(near).hostname &&
          fromThere.action === 'approve',
        `${whereThere}; ${JSON.stringify(fromThere)}`,
      )
      // And what another computer runs to join
      const toJoin = await machineCommand(one)
      const D = home('d')
      const joinedThere = await join(D, marked('e2e elsewhere'), { invite: async () => toJoin.code, at: toJoin.url }).catch((e) => ({ failed: e.message }))
      const seenFromThere = await it(D, ['list']).then(
        (all) => all.map((p) => p.id),
        (e) => [`refused: ${e.message}`],
      )
      check(
        'and “Add a machine” shows the command another computer runs, naming that address: a machine that runs it joins there, and reaches It there',
        toJoin.url === near &&
          joinedThere.machine &&
          JSON.parse(readFileSync(path.join(D, 'machine.json'), 'utf8')).at === near &&
          seenFromThere.includes(slug),
        `${String(toJoin.command).replace(/--code \S+/, '--code …')}; ${JSON.stringify(joinedThere)}; ${JSON.stringify(seenFromThere)}`,
      )
      await it(D, ['logout']).catch(() => {})
    }
  } finally {
    // The screen that was paired at the machine's address on the network finds nothing there
    // once the network is off, and goes on trying for as long as it is open
    const itsPages = near?.replace(/:(\d+)$/, (_, port) => `:${Number(port) + 1}`)
    const closedToIt = four && during(four, closedUnder(near, itsPages, 'the network was turned off under a screen that reached It by it', four.stillsLost))
    const offFrom = Date.now()
    turnedOff = mayOpen ? await it(A, ['network', 'off']).catch((e) => ({ failed: e.message })) : offAtFirst
    // That screen is closed once it has tried its address and said that nothing is there, or
    // after a few seconds in which it said nothing at all: it is not looked at again
    if (four) {
      await until(() => four.problems.some((problem) => problem.at >= offFrom), 8000, 50)
      await four.context.close().catch(() => {})
      closedToIt()
    }
  }
  const closedAgain =
    !near ||
    (await until(
      () =>
        plain(`${near}/`).then(
          () => false,
          () => true,
        ),
      15_000,
      500,
    ))
  if (mayOpen) {
    if (openAllTheWhile) openThroughout.whenOff = await answeredAt(openAllTheWhile)
    openThroughout.inTheSameFrame = (await shownFrame(two.page))?.url() === openAllTheWhile
    check(
      'a page that is open when the network is turned on or off goes on being shown at its address',
      JSON.stringify(openThroughout) === JSON.stringify({ before: '200,204', whenOn: '200,204', whenOff: '200,204', inTheSameFrame: true }),
      JSON.stringify(openThroughout),
    )
  }
  const reachedAtLast = await reachedFromANetwork()
  check(
    '`it network off` closes It to the network again within a few seconds, and it goes on answering the machine itself',
    turnedOff.network === false &&
      closedAgain &&
      reachedAtLast === '' &&
      (await until(
        () =>
          plain(`${APP}/`).then(
            (r) => r.status === 200,
            () => false,
          ),
        15_000,
        500,
      )),
    JSON.stringify(turnedOff),
  )
  // The same from the site: the owner chooses who can reach It under Displays, and the service
  // does what `it network` has it do, with nothing run at a terminal. Where the machine is one
  // the internet reaches, as a rented one is, the site asks first, and is told yes.
  if (mayOpen) {
    await page.goto(`${APP}/displays`)
    const ways = page.locator('.net-way input')
    const offered = (await until(async () => (await ways.count()) === 3, 20_000, 300)) === true
    const answersYes = (dialog) => void dialog.accept().catch(() => {})
    page.on('dialog', answersYes)
    let onFromTheSite
    let offFromTheSite
    try {
      if (offered) await ways.nth(1).check()
      onFromTheSite = offered && (await until(async () => (await it(A, ['network'])).network === true, 20_000, 500))
      const saidOn = onFromTheSite && (await until(async () => (await ways.nth(1).isChecked()) && (await page.locator('.net-said').count()) === 0, 15_000, 300))
      const reachedWhenOn = onFromTheSite ? await reachedFromANetwork() : ''
      check(
        'the owner turns the network on from the site, and the service opens its door to it as the command has it do',
        onFromTheSite === true && saidOn === true && (onANetwork.length === 0 || reachedWhenOn.includes('the site')),
        `offered: ${offered}; on: ${onFromTheSite}; the switch says so: ${saidOn}; reached from a network: ${reachedWhenOn || 'nothing'}`,
      )
    } finally {
      // Off again, from the site where the site can, and by the command whatever became of that
      if (offered && onFromTheSite)
        await ways
          .nth(0)
          .check()
          .catch(() => {})
      offFromTheSite = offered && onFromTheSite && (await until(async () => (await it(A, ['network'])).network === false, 20_000, 500))
      if (offFromTheSite !== true) await it(A, ['network', 'off']).catch(() => {})
      page.off('dialog', answersYes)
    }
    check(
      'and off again from the site, after which nothing of It is reached from a network',
      offFromTheSite === true && (await until(async () => (await reachedFromANetwork()) === '', 15_000, 500)) === true,
      `off: ${offFromTheSite}`,
    )
  }
  // A machine with no Tailscale Funnel on It's ports, as every machine without Tailscale is, is
  // warned of none: not on the site, once the service has heard from Tailscale or found it
  // absent, and not by `it network` or `it status`
  await page.goto(`${APP}/displays`)
  const shownWays = (await until(async () => (await page.locator('.net-way input').count()) === 3, 20_000, 300)) === true
  await new Promise((resolve) => setTimeout(resolve, 3000))
  const funnelSaid = {
    banner: await page.locator('.net-exposure').count(),
    network: (await it(A, ['network'])).funnel,
    status: (await it(A, ['status'])).network?.funnel,
  }
  check(
    'with no Tailscale Funnel on It’s ports, the site, `it network` and `it status` warn of none',
    shownWays && funnelSaid.banner === 0 && funnelSaid.network === undefined && funnelSaid.status === undefined,
    JSON.stringify({ shownWays, ...funnelSaid }),
  )
  // The owner's browser and the screen on this machine were open while the door was closed and opened: both carry on
  await page.goto(`${APP}/`)
  check(
    'and the browsers that were paired on the machine itself carry on as they were',
    (await until(() => page.locator(`a.cover[href="/p/${slug}"]`).isVisible(), 30_000)) &&
      (await sessionOf(page)).role === 'owner' &&
      (await sessionOf(two.page)).role === 'screen',
  )
  for (const settled of doorMoved) settled()

  // ------------------------------------------------------------------
  section('The connector and an add-on')
  const C = home('c')
  const boxed = await join(C, BOX)
  const session1 = `sess-${Date.now().toString(36)}`
  inFull['a conversation’s id in full'] = session1
  const cslug = `${slug}-c`
  await it(C, ['create', marked('Agent page'), '--id', cslug, '--dir', fixture], { extraEnv: { IT_HARNESS: 'claude-code', IT_SESSION: session1 } })
  // Codex, on this machine, already has an add-on under It's name in it, which no It folder has
  // a note of putting there. So when Codex's own command is not run for a click below, that is
  // because the person has not chosen Codex, and for no other reason. The stand-in is run here
  // by its own address, and never looked for by name: as the program it is, by this Node, since
  // the file a system runs it through is another on Windows and cannot be started there as it is.
  const codexItself = [path.join(standInApps(process.env.IT_E2E_APPS), 'stand-in.mjs'), 'codex']
  for (const words of [
    ['plugin', 'marketplace', 'add', path.join(tmp, 'an-add-on-of-no-folder')],
    ['plugin', 'add', 'it-bridge@it'],
  ])
    execFileSync(process.execPath, [...codexItself, ...words], { env: itEnv(C) })
  const connector = startConnector(C)
  const info = await until(async () => {
    const says = await connectorOf(C)
    return says && reachable(says) ? says : undefined
  }, 15_000)
  check('the connector starts and says where add-ons can reach it', Boolean(info), connector.log)
  if (!info) throw new Error('the connector of the machine that joined did not start, so nothing that follows has a connector to ask')
  const connectorToken = connectorTokenIn(C)
  noteSecret('a connector’s token', connectorToken)
  if (!QUICK) {
    // Usage reporting is turned off on this machine while its connector runs, and the machine
    // goes on being used. The connector's sender looks at the setting on each of its passes,
    // and when it finds reporting off it takes away whatever is kept to be sent. So a file is
    // put where the commands keep what they count, and once it is gone the sender has made a
    // pass and knows: from then on nothing may leave. This is the only connector that reports
    // here, so anything that arrives came from it.
    const turnedOff = await it(C, ['telemetry', 'off'])
    const keptToSend = path.join(C, 'usage.jsonl')
    const senderPassed = async () => {
      writeFileSync(keptToSend, '', { mode: 0o600 })
      return Boolean(await until(() => !existsSync(keptToSend), 30_000, 100))
    }
    const heardOfIt = await senderPassed()
    const before = usage.requests.length
    // A page is published, and published again, in a conversation of an agent that publishes
    // nothing else in the whole run
    const quietly = { extraEnv: { IT_HARNESS: QUIET_AGENT, IT_SESSION: session1 } }
    await it(C, ['create', marked('Quiet page'), '--id', `${cslug}-quiet`, '--html', '<p>made while reporting was off</p>'], quietly)
    await it(C, ['update', `${cslug}-quiet`, '--html', '<p>and published again</p>'], quietly)
    const keptByTheCommands = existsSync(keptToSend)
    // The sender makes another pass after that, and whatever it held went with it. What was
    // counted in this while can be told from everything else for the rest of the run, and is
    // looked for in all that was reported when the run is done.
    const passedAgain = await senderPassed()
    quietSince = { off: turnedOff.enabled === false, heardOfIt, before, after: usage.requests.length, keptByTheCommands, passedAgain }
    await it(C, ['telemetry', 'on'])
    await it(C, ['delete', `${cslug}-quiet`])
  }
  // Who may open the socket is what the system says of the file itself: nobody but its owner
  const others = info.socket ? (statSync(info.socket, { throwIfNoEntry: false })?.mode ?? 0o777) & 0o077 : null
  check(
    'on a socket only this user can open, where the system has them',
    process.platform === 'win32' ? info.port > 0 : info.socket === path.join(C, 'connector.sock') && others === 0,
    `${JSON.stringify(Object.keys(info).filter((k) => k !== 'token'))}; others may: ${others === null ? 'no socket' : others.toString(8)}`,
  )
  check(
    'and whoever asks the command how the connector is is not shown its token',
    !JSON.stringify(info.says).includes(connectorToken) && info.token === connectorToken,
  )
  const noToken = await askConnector(C, `/clicks?harness=claude-code&session=${session1}`, undefined, { token: 'wrong' })
  check('and even there, nothing is answered without its token', noToken.status === 401)
  const mod = addon(C, 'claude-code', session1)
  /** Waits until the connector counts a conversation as listening, which it does once an add-on has asked for it. */
  const listening = (session) =>
    awaited('the connector did not count the conversation as listening', async () => (await mod.health()).sessions?.includes(`claude-code:${session}`), 15_000)
  /** The person chooses an agent app for the machine, as the owner's browser does on the Machines page. */
  const chooses = async (harness) => answerTo('mutation', 'machines:toggle', { machineId: boxed.machine, harness, on: true }, (await sessionOf(page)).token)
  /** The clicks on a page that are waiting for an agent, as the machine lists them. */
  const waitingOn = async (id) => (await it(C, ['actions', '--id', id])).filter((x) => x.action === 'approve')
  // The machine joined with no agent app chosen for it, so none is connected there. An add-on
  // still running in a conversation that was open asks all the same: it is answered, given
  // nothing, and its conversation is not listened for. The click waits where the person sees it.
  await page.goto(`${APP}/p/${cslug}`)
  const cframe = page.frameLocator('.mount iframe:not([data-away])')
  await pageIn(page, { id: cslug })
  // A person presses in a page a moment after it is shown, and not within a quarter of a second of
  // its showing beginning: the browser can still be saying then that someone acted, of the click
  // that brought the page up, and the site does not count a press in the page that it cannot tell
  // from that one (SITE_TOUCH_MS in web/src/attended.ts). So the run waits as long as a person would
  await page.waitForTimeout(500)
  await cframe.locator('#approve').click()
  await awaited('the click on the page did not come to wait for an agent', async () => (await waitingOn(cslug)).length === 1, 15_000)
  const NOT_CONNECTED = 'a claude-code conversation asked for its clicks, and that app is not connected here; it is given none'
  const unchosenAsks = asking(mod)
  // The connector says so once it has heard from It which apps the person chose, which is
  // none, and the add-on asks twice more after that
  const saidNotConnected = await until(() => connector.log.includes(NOT_CONNECTED), 15_000, 100)
  await unchosenAsks.askedSince(Date.now())
  await unchosenAsks.stop()
  const unchosen = {
    given: JSON.stringify({ clicks: unchosenAsks.given(), odd: unchosenAsks.odd() }),
    saidItIsThere: JSON.stringify(await askConnector(C, '/session', { harness: 'claude-code', session: session1 })),
    listenedFor: (await mod.health()).sessions?.length,
    stillWaiting: (await waitingOn(cslug)).length,
    saidSo: connector.log.split(NOT_CONNECTED).length - 1,
  }
  check(
    'with no agent app chosen for a machine, an add-on that asks its connector is answered and given no click, its conversation is not listened for, the click goes on waiting, and the connector says so once, by the app’s name alone',
    saidNotConnected &&
      JSON.stringify(unchosen) ===
        JSON.stringify({ given: '{"clicks":[],"odd":[]}', saidItIsThere: '{"ok":true}', listenedFor: 0, stillWaiting: 1, saidSo: 1 }),
    `${JSON.stringify(unchosen)} connector said: ${connector.log.slice(-600)}`,
  )
  // The person chooses Claude Code for the machine. Claude Code itself cannot be run here, so
  // its add-on cannot be installed; the add-on that asks has shown that it is there, and is answered.
  const choseClaude = await chooses('claude-code')
  // The conversation that made the page asks, and another conversation on the machine asks
  // beside it all the while: what each is given, until the click is acknowledged and after, is kept
  const firstAsks = asking(mod)
  const other = addon(C, 'claude-code', 'some-other-session')
  const otherAsks = asking(other)
  await listening(session1)
  await listening('some-other-session')
  const delivered = await until(() => firstAsks.firstGiven(), 15_000, 50)
  check(
    'once its app is chosen, the click on a page reaches the conversation that made it',
    choseClaude === 'answered' && delivered?.clicks.length === 1 && delivered.clicks[0].name === 'approve' && delivered.clicks[0].artifact === cslug,
    `chosen: ${choseClaude}; ${JSON.stringify(delivered)} connector said: ${connector.log.slice(-600)}`,
  )
  check(
    'in the one wording every add-on uses, which names the action and says only that someone had just used the page',
    delivered?.clicks[0]?.text ===
      `[It] The page "${marked('Agent page')}" (${cslug}) sent this just after someone used it: approve {"plan":"${PLAN}"} [action ${delivered?.clicks[0]?.id}]`,
    delivered?.clicks[0]?.text,
  )
  // The stand-in answers as an add-on, but Claude Code itself cannot run in this fixture.
  // The site keeps that unconfirmed app status until the delivery is acknowledged.
  check(
    'until it is acknowledged the site says the stand-in app connection has not been confirmed',
    await until(() => page.locator('.status', { hasText: 'It has not confirmed Claude Code’s connection' }).isVisible()),
  )
  if (!delivered) throw new Error('no click reached the conversation that made the page, so there is nothing for its add-on to acknowledge')
  await mod.ack(delivered.clicks.map((c) => c.id))
  const acknowledged = Date.now()
  check('once the add-on has it, the site says so', await until(() => page.locator('.status', { hasText: 'Claude Code has it' }).isVisible()))
  // Both conversations have asked twice more since then, and been answered
  await firstAsks.askedSince(acknowledged)
  await otherAsks.askedSince(acknowledged)
  await firstAsks.stop()
  check(
    'and it is not offered again',
    firstAsks.askings.filter((one) => one.sent >= acknowledged).every((one) => one.clicks.length === 0) && firstAsks.given().length === 1,
    JSON.stringify(firstAsks.given().map((c) => c.id)),
  )
  check(
    'and no other conversation on the machine is offered it',
    otherAsks.given().length === 0 && otherAsks.odd().length === 0,
    JSON.stringify({ given: otherAsks.given().map((c) => c.id), odd: otherAsks.odd() }),
  )

  // A conversation that was cleared carries on under a new id. The other conversation goes on
  // asking beside it through this click as well. Nothing asks under the id the conversation
  // had before: whatever asks under an id is taken for the conversation of that id, and the
  // connector then leads nothing on from it to the new one.
  const session2 = `${session1}-cleared`
  await mod.became(session2)
  const mod2 = addon(C, 'claude-code', session2)
  const secondAsks = asking(mod2)
  await listening(session2)
  await cframe.locator('#approve').click()
  const followed = await until(() => secondAsks.firstGiven(), 15_000, 50)
  if (followed) await mod2.ack(followed.clicks.map((c) => c.id))
  const followedAndDone = Date.now()
  await secondAsks.askedSince(followedAndDone)
  await otherAsks.askedSince(followedAndDone)
  await otherAsks.stop()
  check(
    'after /clear, clicks on its pages follow the conversation to its new id: the one click reaches it there, once, and no other conversation is offered it',
    followed?.clicks.length === 1 &&
      followed.clicks[0].name === 'approve' &&
      followed.clicks[0].id !== delivered.clicks[0].id &&
      secondAsks.given().length === 1 &&
      otherAsks.given().length === 0,
    JSON.stringify({
      followed: followed?.clicks.map((c) => [c.name, c.id]),
      given: secondAsks.given().map((c) => c.id),
      theOther: otherAsks.given().map((c) => c.id),
    }),
  )

  // An agent that is blocked on `it wait` gets the click itself. The add-on goes on asking
  // all the while, as a real one does, and what it is given is kept.
  const blocked = await waitingAgent(C, ['--id', cslug, '--timeout', '30'])
  await cframe.locator('#approve').click()
  const viaWait = await blocked.answered
  // The add-on has asked twice more since the agent was answered: a click that was on its way
  // to the add-on as well would have been handed to it by now
  await secondAsks.askedSince(Date.now())
  const besideTheWaiter = {
    givenToTheAddOn: secondAsks.given().length,
    heldForAnAddOn: (await mod2.health()).held,
    stillWaiting: (await waitingOn(cslug)).length,
  }
  check(
    'a waiting agent gets the click, and the add-on is not also given it',
    viaWait.action === 'approve' &&
      !secondAsks.given().some((c) => c.id === viaWait.id) &&
      JSON.stringify(besideTheWaiter) === JSON.stringify({ givenToTheAddOn: 1, heldForAnAddOn: 0, stillWaiting: 0 }),
    `${JSON.stringify(viaWait)}; ${JSON.stringify(besideTheWaiter)}; the add-on was given ${JSON.stringify(secondAsks.given().map((c) => c.id))}`,
  )
  // An agent in another conversation waits with no page named: for its own clicks, and nobody else's
  const inAnother = await waitingAgent(C, ['--timeout', '9'], { extraEnv: { IT_HARNESS: 'claude-code', IT_SESSION: 'some-other-session' } })
  const pressedBesideIt = Date.now()
  await cframe.locator('#approve').click()
  const stillDelivered = await until(() => secondAsks.firstGiven(pressedBesideIt), 8000, 50)
  // The agent in the other conversation waits its whole while out, and is given nothing
  const theOtherWaited = await inAnother.answered
  check(
    'an agent waiting for its own clicks does not hold up, or take, another conversation’s',
    stillDelivered?.clicks.length === 1 && stillDelivered.clicks[0].name === 'approve' && theOtherWaited.timedOut === true,
    `${JSON.stringify(stillDelivered)}; the agent that waited: ${JSON.stringify(theOtherWaited)}`,
  )
  if (stillDelivered) await mod2.ack(stillDelivered.clicks.map((c) => c.id))
  // And the conversation that made the page, waiting with no page named, gets the click on it:
  // under the id it has now, though the page was made under the one it had before it was cleared
  const ownWait = await waitingAgent(C, ['--timeout', '30'], { extraEnv: { IT_HARNESS: 'claude-code', IT_SESSION: session2 } })
  await cframe.locator('#approve').click()
  const viaOwn = await ownWait.answered
  check(
    'and waiting with no page named, a conversation gets the clicks on its own pages',
    viaOwn.action === 'approve' && viaOwn.page === cslug,
    JSON.stringify(viaOwn),
  )
  await secondAsks.askedSince(Date.now())

  // A page made in a Codex conversation. Codex here is the stand-in, which notes how it was
  // called. The person has chosen Claude Code for this machine and not Codex, so Codex's own
  // command is not run for a click on the page, though Codex is there with an add-on under
  // It's name in it: the click waits.
  const xslug = `${slug}-x`
  const thread = `thr-${slug.slice(-6)}`
  await it(C, ['create', `Codex page ${PRIVATE_MARK}title`, '--id', xslug, '--dir', fixture], { extraEnv: { IT_HARNESS: 'codex', IT_SESSION: thread } })
  // The page of the Claude Code conversation stays open in a tab of its own, for one more click
  const besideCodex = await one.context.newPage()
  await besideCodex.goto(`${APP}/p/${cslug}`)
  await pageIn(besideCodex, { id: cslug })
  await page.goto(`${APP}/p/${xslug}`)
  const xframe = page.frameLocator('.mount iframe:not([data-away])')
  const deletedAt = (await pageIn(page, { id: xslug })).url()
  // The click is made once any click the browser is still reporting from before has worn off,
  // which it does five seconds after it was made. One made sooner is told from the earlier one
  // only by a look taken at the very end of those seconds, and on a slow machine that look has
  // come a moment too late and found nothing, so that a click a person made was told as nobody's
  await sleep(5200)
  await xframe.locator('#approve').click()
  // The click has reached It once the machine lists it as waiting, or once Codex's command has been run for it
  await until(async () => (await waitingOn(xslug)).length === 1 || queuedInCodex().length > 0, 15_000)
  // A click is then made on the Claude Code conversation's page, and that conversation's add-on
  // is given it. The connector was told of that click by It when the one for Codex had been
  // waiting there a while, and it takes what it is told of oldest first: had it been told of
  // the click for Codex too, it would have started Codex's command for it before it handed
  // this one over. The add-on asks twice more before what Codex was asked is looked at, and how
  // often its command was run in all is counted again further down.
  const pressedAfterCodexs = Date.now()
  await besideCodex.frameLocator('.mount iframe:not([data-away])').locator('#approve').click()
  const handedOnAfterIt = await until(() => secondAsks.firstGiven(pressedAfterCodexs), 15_000, 50)
  if (handedOnAfterIt) await mod2.ack(handedOnAfterIt.clicks.map((c) => c.id))
  await secondAsks.askedSince(Date.now())
  await secondAsks.stop()
  await besideCodex.close()
  const notChosen = {
    queued: queuedInCodex().length,
    waiting: (await waitingOn(xslug)).length,
    codexWasLookedAt: codexCalls().some((args) => args[0] === '--version'),
  }
  check(
    'while Codex is not chosen for the machine, a click on a page a Codex conversation made waits, and Codex’s own command is never run for it',
    handedOnAfterIt?.clicks.length === 1 && notChosen.queued === 0 && notChosen.waiting === 1 && notChosen.codexWasLookedAt,
    `${JSON.stringify({ handedOnAfterIt: handedOnAfterIt?.clicks.length, ...notChosen })} connector said: ${connector.log.slice(-400)}`,
  )
  // Six times the Claude Code conversation's page was clicked. Each click has an id of its
  // own, and went one way: the four that an add-on was given were given to no waiting agent,
  // the two that a waiting agent was given were given to no add-on, and no add-on was given
  // anything else in all the time it asked.
  const wentToAnAddOn = [...firstAsks.given(), ...secondAsks.given()].map((c) => c.id)
  const wentToAnAgent = [viaWait.id, viaOwn.id]
  check(
    'every click on that page was handed over once, to the add-on of its conversation or to the agent that waited for it, and to nothing besides',
    JSON.stringify(wentToAnAddOn) ===
      JSON.stringify([delivered.clicks[0].id, followed?.clicks[0]?.id, stillDelivered?.clicks[0]?.id, handedOnAfterIt?.clicks[0]?.id]) &&
      wentToAnAgent.every((id) => typeof id === 'string') &&
      new Set([...wentToAnAddOn, ...wentToAnAgent]).size === 6,
    JSON.stringify({ wentToAnAddOn, wentToAnAgent }),
  )
  // Chosen, with no hook running, the click goes into Codex's own queue for that conversation.
  // That queue is for a conversation some Codex has open, which Codex says with a file it keeps
  // open for as long as the conversation is being written. This run stands in for that Codex.
  // On Windows It asks whether a program holds the lock Codex takes on that file, and not who
  // has it open, so there a program of the run's takes that lock (holdAsCodex).
  const locks = path.join(process.env.IT_E2E_APPS, 'codex', 'thread-writer-locks')
  mkdirSync(locks, { recursive: true })
  writeFileSync(path.join(locks, `${thread}.lock`), '')
  if (process.platform === 'win32') await holdAsCodex(path.join(locks, `${thread}.lock`))
  else openSync(path.join(locks, `${thread}.lock`), 'r')
  const choseCodex = await chooses('codex')
  const queued = await until(() => queuedInCodex()[0], 25_000)
  const message = queued?.find((arg) => arg.startsWith('--message=')) ?? ''
  check(
    'once Codex is chosen, the click on a page a Codex conversation made is put in Codex’s own queue, for that conversation',
    choseCodex === 'answered' &&
      queued?.includes(`--thread=${thread}`) &&
      /^--message=\[It\] ".*" \(.*-x\): approve, with details \[action [a-z0-9]+\]$/.test(message),
    `chosen: ${choseCodex}; ${JSON.stringify(queued)} connector said: ${connector.log.slice(-400)}`,
  )
  check(
    'in one short line that names the page and the action and says there is more to read, with no instructions in it and nothing of what the action carried',
    !/sent this|run `it|someone used it/.test(message) && !message.includes('{') && !JSON.stringify(codexCalls()).includes('\\"plan\\"'),
    message,
  )
  const viaQueue = await until(async () => {
    const id = /\[action ([a-z0-9]+)\]/.exec(message)?.[1]
    const read = id ? await it(C, ['action', id]) : undefined
    return read?.route === 'queue' ? read : undefined
  }, 15_000)
  // Codex's command has answered for it and It has been told so: the command was run for this
  // click once, and for nothing else
  check(
    'and the agent reads the rest by its id, with the way it arrived noted, and Codex’s command was run for it once',
    viaQueue?.data?.plan === PLAN && viaQueue.delivery === 'handed_off' && queuedInCodex().length === 1,
    `${JSON.stringify(viaQueue)}; Codex's queue was asked ${queuedInCodex().length} time(s)`,
  )
  // The page goes while it is open: the screen goes back to the person's pages, and is not left saying that there is no such page
  await it(C, ['delete', xslug])
  check(
    'a page deleted while it is open is taken off the screen, which goes back to the person’s pages',
    await until(async () => new URL(page.url()).pathname === '/' && !(await page.getByText('No such page').isVisible()), 15_000),
    page.url(),
  )
  // An address that never led to a page still says so
  await page.goto(`${APP}/p/no-such-page-was-ever-here`)
  check('and an address that leads to no page says that there is no such page', await until(() => page.getByText('No such page').isVisible(), 15_000))
  const afterDeleting = await until(async () => ((await plain(deletedAt)).status !== 200 ? (await plain(deletedAt)).status : undefined), 20_000, 1000)
  check(
    'and the address it was shown at gives its files no more',
    afterDeleting === 401 || afterDeleting === 404,
    afterDeleting ?? (await plain(deletedAt)).status,
  )
  check('and is gone for the agent that made it', (await refused(it(C, ['read', xslug]))) === 'not_found')
  await page.goto(`${APP}/p/${cslug}`)
  await pageIn(page, { id: cslug })

  // Nothing is listening: the click waits, visibly. The add-on has stopped asking, and the
  // connector stops counting its conversation as listening a few seconds after it last asked
  await awaited(
    'the connector went on counting a conversation as listening after its add-on had stopped asking',
    async () => (await mod.health()).sessions?.length === 0,
    20_000,
  )
  await cframe.locator('#approve').click()
  const parked = await until(async () => (await it(C, ['actions', '--id', cslug])).find((x) => x.action === 'approve'), 10_000)
  check('with nothing listening, a click waits and is listed', Boolean(parked))
  const report = await until(async () => {
    const m = await it(C, ['whoami'])
    return m.connectorVersion ? m : undefined
  })
  check(
    'the connector reports itself and what it found on the machine',
    report?.harnesses?.some((h) => h.id === 'codex' && h.version === '0.160.0'),
    JSON.stringify(report),
  )
  await page.goto(`${APP}/machines`)
  check(
    'the site lists the machine as online',
    await until(() => page.locator('.panel', { hasText: BOX }).locator('.status', { hasText: 'Online' }).isVisible()),
  )

  // A connector holds what it has counted for a little while before it sends it, and what it
  // still holds when it is stopped or killed is not sent. The run asks, at its end, for what
  // this connector counted: that it started, the pages that were published, the clicks its
  // add-on heard, and the click that Codex's queue took, counted as having woken the
  // conversation. The machine is revoked below, which stops its connector, and in the whole run
  // the connector is killed before that. So it is left running, in either form of the run,
  // until all of that has been sent. In the whole run reporting was turned off while this
  // connector ran, and what it had counted until then went with that, as it should: that it
  // started is asked there of the connector that takes its place.
  const counted = () => usage.batches.flatMap((batch) => batch.events ?? [])
  const allCounted = () =>
    (QUICK ? ['service.started', 'page.published'] : ['page.published']).every((name) => counted().some((e) => e.name === name)) &&
    counted().some((e) => e.name === 'answer.delivered' && e.properties?.agent === 'claude-code' && e.properties.path === 'heard') &&
    counted().some((e) => e.name === 'answer.delivered' && e.properties?.agent === 'codex' && e.properties.path === 'woke') &&
    counted().some((e) => e.name === 'agent.woken' && e.properties?.agent === 'codex')
  check(
    'the connector sends what it has counted within the while it holds it, down to the click that Codex’s queue took',
    await until(allCounted, 60_000, 1000),
    JSON.stringify(counted().map((e) => [e.name, e.properties?.agent, e.properties?.path])),
  )
  // The connector of this machine that is running when the machine is revoked: this one, or in the whole run the one that takes its place
  let connectorAtTheEnd = connector
  if (!QUICK) {
    // A connector that dies holding a click loses nothing
    const poll3 = setInterval(() => void mod2.clicks().catch(() => {}), 1000)
    const held = await until(async () => ((await mod2.health()).held > 0 ? true : undefined), 10_000)
    clearInterval(poll3)
    connector.kill('SIGKILL')
    check('(the connector was holding the click when it was killed)', held)
    const returned = await until(async () => parked && (await it(C, ['actions', '--id', cslug])).find((x) => x.id === parked.id), 100_000, 3000)
    check('a click its connector died holding goes back to waiting within two minutes', Boolean(returned))
    // The new one listens on a port, as it does where there are no sockets (Windows). There
    // the token is never sent: each request and each answer carries a seal made with it.
    const next = startConnector(C, { IT_CONNECTOR_PORT: '1' })
    connectorAtTheEnd = next
    const onPort = await until(async () => {
      const i = await connectorOf(C).catch(() => undefined)
      return i?.port > 0 ? { port: i.port } : undefined
    }, 15_000)
    noteSecret('a connector’s token', connectorTokenIn(C))
    sealedAnswers.length = 0
    const poll4 = setInterval(() => void mod2.clicks().catch(() => {}), 1000)
    const redelivered = await until(async () => {
      const r = await mod2.clicks()
      return parked && r.clicks?.find((c) => c.id === parked.id) ? r : undefined
    }, 15_000)
    clearInterval(poll4)
    check('and a new connector delivers it', Boolean(redelivered), next.log)
    if (redelivered) await mod2.ack([parked.id])
    const unsealed = await askConnector(C, '/health', undefined, { token: 'wrong' })
    check(
      'over a port, where any program on the machine could ask, every answer is sealed and nothing is answered without the seal',
      Boolean(onPort) && sealedAnswers.length > 2 && sealedAnswers.slice(0, -1).every(Boolean) && unsealed.status === 401,
      `${JSON.stringify(onPort)} sealed: ${sealedAnswers.join(',')}`,
    )
    // The new connector counted that it started, and holds that for a little while before it
    // sends it. The machine is revoked next, which stops its connector, so that is waited for first.
    check(
      'and the connector that took its place sends that it started within the while it holds that',
      await until(() => counted().some((e) => e.name === 'service.started'), 60_000, 1000),
      JSON.stringify(counted().map((e) => e.name)),
    )
  } else
    console.log(
      '  skip  a connector killed while it holds a click, and the one that takes its place and listens on a port: the quick run does not wait out a lease',
    )

  // An app that is disconnected while a click is on its way to its add-on. Another machine joins,
  // and its connector reaches It by a way on which the run can keep an answer back. Its add-on
  // has not asked for so long that the connector has stopped counting it as listening,
  // and a click is made on its page. The add-on asks again, and the connector claims the click
  // for it: that answer is kept back, the person disconnects the app, the connector hears of
  // it, and only then is the answer let go. The add-on must be handed nothing.
  const R = home('r')
  const relayed = await join(R, marked('e2e disconnected'))
  noteHome(R, noteWhenSeen)
  const way = await wayThrough(APP)
  const rslug = `${slug}-r`
  const sessionR = `sess-r-${Date.now().toString(36)}`
  inFull['a conversation’s id in full, on the machine whose app is disconnected'] = sessionR
  await it(R, ['create', marked('Disconnected page'), '--id', rslug, '--dir', fixture], { extraEnv: { IT_HARNESS: 'claude-code', IT_SESSION: sessionR } })
  const connectorR = startConnector(R, { IT_URL: way.origin })
  await awaited('the connector of the machine whose app is to be disconnected did not start', async () => reachable((await connectorOf(R)) ?? {}), 15_000)
  noteSecret('a connector’s token', connectorTokenIn(R))
  /**
   * The person chooses, or disconnects, Claude Code for that machine, as the owner's browser does,
   * and again where it was not taken: each conversation this run asks about below is written to the
   * machine's record, and a choice made among many of them can lose its place to them every time
   * the backend tries it.
   */
  const claudeOnR = async (on, asOwner) => {
    let said
    await until(async () => {
      said = await answerTo('mutation', 'machines:toggle', { machineId: relayed.machine, harness: 'claude-code', on }, asOwner)
      return said === 'answered'
    }, 10_000)
    return said
  }
  const modR = addon(R, 'claude-code', sessionR)
  /** Whether the connector listens for a conversation that has never asked before and says now that it is there: it does while the app is chosen, and not once it has heard that it is not. */
  let neverSeen = 0
  const listensForANewOne = async () => {
    const conversation = `${sessionR}-asks-${++neverSeen}`
    await askConnector(R, '/session', { harness: 'claude-code', session: conversation })
    return Boolean((await modR.health()).sessions?.includes(`claude-code:${conversation}`))
  }
  /** How many clicks on the page are waiting for an agent, claimed by nothing: those are the ones the machine lists. */
  const waitingOnR = async () => (await it(R, ['actions', '--id', rslug])).length
  // An add-on's asking waits a moment for the click to be claimed, and is answered with what
  // there is when the moment is over. The disconnecting has to fall inside that moment, with
  // the asking still unanswered when the claim's answer is let go: where it did not, the click
  // has gone back to waiting, and it is tried again, five times at most. A machine that is
  // busy with other things may miss the moment once or twice, and hardly five times running.
  const disconnectings = []
  for (let attempt = 1; attempt <= 5 && !disconnectings.at(-1)?.inTheMoment; attempt++) {
    const asOwner = (await sessionOf(page)).token
    const disconnecting = { chosen: await claudeOnR(true, asOwner) }
    await awaited('the connector did not hear that the app was chosen', listensForANewOne, 15_000, 250)
    // The conversation that made the page has not asked for long enough that it is not counted
    // as listening, so a click on its page waits until it asks
    await awaited(
      'the connector went on counting a conversation as listening after its add-on had stopped asking',
      async () => !(await modR.health()).sessions?.includes(`claude-code:${sessionR}`),
      20_000,
    )
    if (attempt === 1) {
      await page.goto(`${APP}/p/${rslug}`)
      await pageIn(page, { id: rslug })
      await page.frameLocator('.mount iframe:not([data-away])').locator('#approve').click()
    }
    // From before the click is seen to wait: chosen again, the connector may be claiming it for
    // the conversation as it was last heard from, and with that answer let through it would hold
    // the click already, and hand it over as it should, before anybody had disconnected anything
    way.keepBack('delivery:claim')
    await awaited('the click on the page did not come to wait for an agent', async () => way.keeping() || (await waitingOnR()) === 1, 30_000, 500)
    let answeredAt = Infinity
    const askedWhileClaiming = modR.clicks().then((given) => {
      answeredAt = performance.now()
      return given
    })
    disconnecting.claimKeptBack = Boolean(await until(() => way.keeping(), 2000, 2))
    disconnecting.disconnected = await claudeOnR(false, asOwner)
    // As fast as can be while the add-on's asking may still be unanswered, and then now and then:
    // each time it is a new conversation, for which the connector asks It something, and a few
    // hundred of those within a minute are more than It answers one machine
    const heard = async () => !(await listensForANewOne())
    disconnecting.heard = Boolean((await until(heard, 400, 2)) || (await until(heard, 2600, 100)))
    // Whether the add-on's asking had its answer by the time the connector was found to have heard
    disconnecting.answeredBefore = answeredAt <= performance.now()
    disconnecting.inTheMoment = disconnecting.claimKeptBack && disconnecting.heard && !disconnecting.answeredBefore
    way.letGo()
    disconnecting.handed = (await askedWhileClaiming).clicks?.length
    disconnecting.handedAfterwards = (await modR.clicks()).clicks?.length
    disconnecting.waitsAgain = Boolean(await until(async () => (await waitingOnR()) === 1, 30_000, 500))
    disconnectings.push(disconnecting)
  }
  // Once the connector has heard of the disconnecting, the add-on must be handed nothing: not in
  // answer to the asking that was still unanswered then, and not when it asks afterwards. What
  // it was handed before that is as it should be, since the connector took the app to be
  // connected, and on a slow machine the word may be longer on its way than the run waits for
  // it. In every try the click must go back to waiting, and in one at least the disconnecting
  // must have been heard of while the claim's answer was kept back. Whether the add-on's asking
  // was still unanswered at that moment as well is the machine's speed and not the product's:
  // the asking waits a third of a second, and a slow machine does not get the person's word to
  // the connector in that. The connector's own tests hold that very moment, with no clock in it.
  const handedOnceHeard = (d) => d.heard && ((!d.answeredBefore && d.handed !== 0) || d.handedAfterwards !== 0)
  check(
    'an add-on whose app is disconnected while a click is being claimed for it is handed nothing, then or afterwards, and the click goes back to waiting',
    disconnectings.some((d) => d.claimKeptBack && d.heard) &&
      disconnectings.every((d) => d.chosen === 'answered' && d.disconnected === 'answered' && d.waitsAgain && !handedOnceHeard(d)),
    `${JSON.stringify(disconnectings)} connector said: ${connectorR.log.slice(-400)}`,
  )
  if (!disconnectings.at(-1)?.inTheMoment)
    console.log(
      `  note  in none of ${disconnectings.length} tries was the add-on’s asking still unanswered when the disconnecting was heard of: this machine is too slow for that moment, and the click was given back all the same`,
    )
  await stopped(connectorR)
  await way.close()
  // Tidying up, which nothing below stands on: a command that does not end is given up on, and named
  for (const args of [['delete', rslug], ['logout']])
    await within(60_000)(R, args).catch((err) =>
      console.log(`  note  \`it ${args[0]}\` did not tidy away the machine whose app was disconnected (${err.code ?? err.message})`),
    )

  // ------------------------------------------------------------------
  section('Revoking and signing out')
  // The site asks before revoking. What it asked, and that it was answered, is noted, so that a
  // failure here says which step did not happen.
  // An agent on the machine that is about to be revoked has paired a browser for itself, with a
  // code the machine asked for, and that browser has a code for another machine waiting
  const itsOwnBrowser = await pairedByScript(await ownerAddress({ home: C }))
  const itsWaitingCode = await codeFrom(itsOwnBrowser, 'a machine')
  const asked = []
  await page.goto(`${APP}/machines`)
  const box = page.locator('.panel', { hasText: BOX })
  await box.getByRole('button', { name: 'Revoke' }).click()
  asked.push(await answerAsked(page, 'Revoke'))
  const revokedOnSite = await until(async () => (await box.getByRole('button', { name: 'Revoke' }).count()) === 0, 15_000)
  let lastSaid
  check(
    'a revoked machine can do nothing at once',
    revokedOnSite &&
      (await until(async () => {
        lastSaid = await refused(it(C, ['list']))
        return lastSaid === 'unauthenticated'
      }, 25_000)),
    // The panel has gone by now where all is well, and is not waited for
    `the site asked ${asked.length} time(s); the machine's panel then read: ${(await box.innerText({ timeout: 1000 }).catch(() => '(gone)')).replace(/\s+/g, ' ').slice(0, 300)}; the machine was last told: ${lastSaid}`,
  )
  const joinsLate = await join(home('late'), marked('e2e too late'), { invite: async () => itsWaitingCode }).then(
    () => 'joined',
    (e) => e.code,
  )
  check(
    'the site said before it was confirmed what would go with the machine, and it went: the browser that was paired with the machine’s own code has no session, its token is refused, and the code it had waiting joins no machine',
    /1 paired browser came from it, and is ended with it\./.test(asked[0] ?? '') &&
      itsOwnBrowser.status === 200 &&
      (await tokenWith(itsOwnBrowser.cookie)).status === 401 &&
      (await answerTo('mutation', 'sessions:inviteMachine', {}, itsOwnBrowser.token)) === 'unauthenticated' &&
      joinsLate === 'unauthenticated',
    JSON.stringify({ asked: (asked[0] ?? '').replace(/“[^”]*”/, '“…”').slice(0, 260), paired: itsOwnBrowser.status, joinsLate }),
  )
  check('and the other machines carry on', (await it(A, ['list'])).length >= 1 && (await it(B, ['list'])).length >= 1)
  check(
    'and the owner’s own browser is as it was',
    (await sessionOf(page)).role === 'owner' && (await answerTo('query', 'machines:list', {}, (await sessionOf(page)).token)) === 'answered',
  )
  // What is pressed on a page whose machine is gone is not lost with it: any of the person's
  // other machines that asks for it gets it
  const orphaned = await waitingAgent(B, ['--id', cslug, '--timeout', '30'])
  await page.goto(`${APP}/p/${cslug}`)
  await pageIn(page, { id: cslug })
  await page.frameLocator('.mount iframe:not([data-away])').locator('#approve').click()
  const adopted = await orphaned.answered
  check('a click on a page whose machine was revoked goes to another of the person’s machines that asks', adopted.action === 'approve', JSON.stringify(adopted))

  /** Opens a page in a tab, and gives its frame and the address it is shown at once the site has shown it. */
  const shownIn = async (p, id = slug) => {
    await p.goto(`${APP}/p/${id}`)
    const f = await pageIn(p, { id })
    return { frame: f, url: f.url() }
  }

  // A display that is forgotten from another one, while it has a page open: the screen that was lost
  const lost = await shownIn(two.page)
  check('while its display is paired, the open page can fetch its own files', (await lost.frame.evaluate(() => fetch('app.js').then((r) => r.status))) === 200)
  const servedBefore = await servedAt(lost.url)
  const theScreens = await displayOf(two.page)
  const toldOfTheScreen = toldItIsOver(theScreens)
  // The token the screen's session earned it a moment before it is forgotten, which has minutes left to run
  const screensToken = (await sessionOf(two.page)).token
  await page.goto(`${APP}/displays`)
  // Its one tab learns that its pairing has ended, and the run asks as the site does whether it has a session
  nowNotPaired(two, 'the screen’s display was forgotten from the owner’s browser', { asks: 6 })
  await page.locator('.row', { hasText: SCREEN }).getByRole('button', { name: 'Forget' }).click()
  await answerAsked(page, 'Forget')
  check(
    'a display forgotten from another one is signed out where it stands, its page taken off the screen',
    await until(() => two.page.locator('.door').isVisible(), 30_000),
  )
  const afterForget = await onceToldItIsOver(theScreens, toldOfTheScreen, lost.url)
  check(
    'and the address its page was shown at gives nothing from then on: not a file, and not another while of being kept alive',
    servedBefore === '200,204' && afterForget.told && afterForget.gives === '401,401',
    `before: ${servedBefore}; after: ${JSON.stringify(afterForget)}`,
  )
  check(
    'and it is not one of the displays any more, and its browser has no session',
    !(await it(A, ['displays'])).some((d) => d.name === SCREEN) &&
      (await sessionOf(two.page)).status === 401 &&
      (await answerTo('query', 'artifacts:list', {}, screensToken)) === 'unauthenticated',
  )
  // The screen has served, and its browser is closed: nothing more is foreseen of it
  await two.context.close().catch(() => {})
  nowPairedOrClosed(two)

  // Signing out where It cannot be reached to end the pairing. A browser of its own is paired
  // for this, and what it sends to have its session ended is kept from leaving it, as a
  // connection that has gone keeps it. The site then says that the browser could not be signed
  // out and is still paired, and offers to try again or to stay.
  const staying = began(await open('owner'))
  const stayingAs = await sessionOf(staying.page)
  const COULD_NOT =
    'This browser could not be signed out, because It could not be reached to end its pairing. The browser is still paired: try again when the connection is back, or stay paired.'
  const saysItCouldNot = () => until(() => staying.page.getByRole('alert').filter({ hasText: COULD_NOT }).isVisible(), 30_000)
  const asksToSignOut = async () => {
    await staying.page.locator('button[aria-label="More"]').click()
    await staying.page.getByRole('menuitem', { name: 'Sign out' }).click()
  }
  await staying.context.route(`${APP}/session/end`, (route) => route.abort('connectionfailed'))
  // From here until it is signed out it names the session it holds, to end it
  staying.notPaired.push({ from: Date.now(), until: Number.POSITIVE_INFINITY })
  const couldNotBeSent = during(staying, [
    {
      says: notMade('ERR_CONNECTION_FAILED'),
      of: exactly(`${APP}/session/end`),
      times: 2,
      because: 'a browser asked to be signed out while what it sent to end its session could not leave it',
    },
  ])
  await asksToSignOut()
  const couldNot = { saidSo: Boolean(await saysItCouldNot()) }
  await staying.page.getByRole('button', { name: 'Stay paired' }).click()
  couldNot.stayingShowsTheSite = Boolean(await until(() => paired(staying.page), 15_000))
  couldNot.underTheSessionItHad = (await sessionOf(staying.page)).session === stayingAs.session
  await staying.page.goto(`${APP}/p/${slug}`)
  couldNot.andShowsAPage = Boolean(await pageIn(staying.page, { id: slug }).catch(() => undefined))
  await staying.page.goto(`${APP}/`)
  await awaited('the browser that stayed paired did not show the site again', () => paired(staying.page), 20_000)
  await asksToSignOut()
  couldNot.saidSoAgain = Boolean(await saysItCouldNot())
  await couldNotBeSent.said()
  couldNotBeSent()
  // It is in reach again, and the person tries again
  await staying.context.unroute(`${APP}/session/end`)
  nowNotPaired(staying, 'a browser was signed out when the person tried again', { asks: 4 })
  await staying.page.getByRole('button', { name: 'Try again' }).click()
  couldNot.triedAgainItIsSignedOut = Boolean(await until(() => staying.page.locator('.door').isVisible(), 20_000))
  couldNot.andHasNoSession = (await sessionOf(staying.page)).status
  check(
    'a browser that cannot reach It to end its pairing is not signed out, and is told so, with what it can do: staying, it is paired under the session it had and shows a page; trying again once It is in reach, it is signed out',
    JSON.stringify(couldNot) ===
      JSON.stringify({
        saidSo: true,
        stayingShowsTheSite: true,
        underTheSessionItHad: true,
        andShowsAPage: true,
        saidSoAgain: true,
        triedAgainItIsSignedOut: true,
        andHasNoSession: 401,
      }),
    JSON.stringify(couldNot),
  )
  await staying.context.close().catch(() => {})
  nowPairedOrClosed(staying)

  // Signing out, in another tab of the same browser, so the frame is still there to try
  const mine = await shownIn(page)
  const theOwners = await displayOf(page)
  const toldOfTheOwners = toldItIsOver(theOwners)
  const second = await one.context.newPage()
  await second.goto(`${APP}/`)
  await second.locator('button[aria-label="More"]').click()
  // Its other tab learns that the browser has signed out, and names the session it held
  nowNotPaired(one, 'the owner’s browser signed out in one of its tabs', { asks: 8 })
  const signedOutFrom = Date.now()
  await second.getByRole('menuitem', { name: 'Sign out' }).click()
  check('signing out in a tab shows there how to pair the browser', await until(() => second.locator('.door').isVisible(), 15_000))
  check('signing out in one tab takes the page off the screen in the other', await until(() => page.locator('.door').isVisible(), 15_000))
  const after = await onceToldItIsOver(theOwners, toldOfTheOwners, mine.url)
  check('and the address the page was shown at is closed from then on', after.told && after.gives === '401,401', JSON.stringify(after))
  // The tab that was asked names the session to It twice: to end it, and once more on finding
  // the browser not paired, so that its cookie is cleared again should an answer that was on
  // its way have put it back. The other tab names it on finding the same, and once more for
  // each asking of its own that word from the first tab overtook, for the same reason: how
  // many that is depends on how the two tabs' requests fall, and each is told there is nothing
  // to end. This browser has signed out of no session before, so one session is all that is named.
  const namedIn = (tab) => one.exchanges.filter((x) => x.path === '/session/end' && x.tab === tab && x.sent >= signedOutFrom)
  // Every naming that was sent is waited for: one that is still on its way has no answer to be read, and would be counted as one that was told nothing
  await until(
    () =>
      namedIn(second).filter((x) => x.answered !== null).length >= 2 &&
      namedIn(page).some((x) => x.answered !== null) &&
      [...namedIn(second), ...namedIn(page)].every((x) => x.answered !== null),
    15_000,
    50,
  )
  const namedOnSigningOut = {
    whereItWasAsked: namedIn(second)
      .map((x) => x.status)
      .join(),
    inTheOtherTab: namedIn(page)
      .map((x) => x.status)
      .join(),
    sessionsNamed: new Set([...namedIn(second), ...namedIn(page)].map((x) => x.named)).size,
  }
  check(
    'signing out names the session to It twice from the tab it was asked in, which is told that it is ended and then that there is nothing to end, and from the other tab, which is only ever told the same',
    namedOnSigningOut.whereItWasAsked === '200,401' && /^401(,401){0,3}$/.test(namedOnSigningOut.inTheOtherTab) && namedOnSigningOut.sessionsNamed === 1,
    JSON.stringify(namedOnSigningOut),
  )
  await second.close()
  // The person pairs the same browser again, from the machine
  const pairedAgainFrom = Date.now()
  await pairAsOwner(page)
  nowPairedOrClosed(one)
  check(
    'a browser that signed out is paired again with a new address from `it site`, and is the display it was',
    (await sessionOf(page)).role === 'owner' &&
      (await until(() => page.locator('.reminders .chip', { hasText: WALL }).isVisible())) &&
      (await it(A, ['displays'])).filter((d) => d.name === WALL).length === 1,
    JSON.stringify(await it(A, ['displays'])),
  )
  // The tab that finds the browser paired names the session it signed out of once more, which
  // is over: its cookie is cleared again, and nothing is ended. Until then it is a tab of a browser
  // that is not paired, and names it as above each time it asks, as when the other tab closes and
  // while the address is being made: no more of those from the sign-out on than are allowed there
  const namedOncePaired = () => one.exchanges.filter((x) => x.path === '/session/end' && x.tab === page && x.sent >= pairedAgainFrom)
  await until(() => namedOncePaired().some((x) => x.status === 409), 15_000, 50)
  const oncePaired = {
    answered: namedIn(page)
      .map((x) => x.status)
      .join(),
    theSessionItSignedOutOf: namedOncePaired().every((x) => x.named === namedIn(second)[0]?.named),
    stillPaired: (await sessionOf(page)).status,
  }
  check(
    'and the tab that finds the browser paired again names the session it signed out of once, and is told that the browser holds another: nothing is ended by it',
    /^401(,401){0,3},409$/.test(oncePaired.answered) && oncePaired.theSessionItSignedOutOf && oncePaired.stillPaired === 200,
    JSON.stringify(oncePaired),
  )

  // A page made on the second machine, for what follows
  const sslug = `${slug}-s`
  await it(B, ['create', marked('Second machine’s page'), '--id', sslug, '--dir', fixture])
  // From here this browser's connection to the backend can be made to go silent: open, and
  // carrying nothing either way, which is what a connection that has died looks like
  let silent = false
  // A connection that went silent stays silent: one that dropped part of what was said and
  // then carried on would be a fault no real connection has
  const silenced = new Set()
  const open_ = new Set()
  // What is carried is listened to on its way: when each connection was made and whether the
  // backend has answered on it what the tab keeps asked there, and each sending of a click with
  // whether the backend has answered it
  const connections = []
  const clicksSent = []
  // And each asking for a still copy of a page, with whether its answer came back on the
  // connection it went out on. One that went out on a connection made silent and was not
  // answered there is lost when that connection is closed: the client says so as it reconnects,
  // and asks for the copy again a while later
  const stillsAsked = []
  const stillsLost = () => stillsAsked.filter((asked) => !asked.answered && silenced.has(asked.ws)).length
  const onTheWay = (m) => {
    try {
      return JSON.parse(String(m))
    } catch {
      return undefined
    }
  }
  await one.context.routeWebSocket(
    (url) => url.pathname.endsWith('/sync'),
    (ws) => {
      const server = ws.connectToServer()
      open_.add(ws)
      const connection = { made: Date.now(), answeredOn: false }
      connections.push(connection)
      const carries = () => {
        if (silent) silenced.add(ws)
        return !silenced.has(ws)
      }
      ws.onMessage((m) => {
        const said = onTheWay(m)
        // Noted whether or not it is carried: one that is not is lost all the same
        if (said?.type === 'Action' && said.udfPath === 'pictures:still') stillsAsked.push({ ws, request: said.requestId, answered: false })
        if (!carries()) return
        if (said?.type === 'Mutation' && said.udfPath === 'actions:submit') clicksSent.push({ ws, request: said.requestId, answered: false })
        server.send(m)
      })
      server.onMessage((m) => {
        if (!carries()) return
        const said = onTheWay(m)
        if (said?.type === 'TransitionChunk' || (said?.type === 'Transition' && said.modifications?.some((change) => change.type === 'QueryUpdated')))
          connection.answeredOn = true
        if (said?.type === 'MutationResponse') for (const sent of clicksSent) if (sent.ws === ws && sent.request === said.requestId) sent.answered = true
        if (said?.type === 'ActionResponse') for (const asked of stillsAsked) if (asked.ws === ws && asked.request === said.requestId) asked.answered = true
        ws.send(m)
      })
    },
  )
  // What a page's still copy loses on a connection made silent is said by the client's script,
  // and excused only as often as the route saw an asking for one go unanswered there
  const stillsLostHere = during(one, [
    { says: STILL_LOST, written: true, may: true, times: stillsLost, because: 'the connection was made silent while a still copy of a page was asked for' },
  ])
  const goSilent = () => {
    silent = true
    for (const ws of open_) silenced.add(ws)
  }
  /** The connection comes back: what went silent is closed, as a dead connection is in the end, and the next one carries again. */
  const mend = () => {
    silent = false
    for (const ws of silenced) {
      open_.delete(ws)
      void Promise.resolve(ws.close()).catch(() => {})
    }
  }
  await page.goto(`${APP}/`)
  await awaited('the browser that was paired again was not shown its pages', () => page.locator('main.grid-view').isVisible(), 20_000)

  // Signing out while the backend cannot be told. The display keeps a token for exactly this,
  // and presents it itself, by another road, as soon as it can.
  const theirs = await shownIn(page, sslug)

  // A click made while the connection is down, in a tab that is then closed: the phone in a
  // pocket. It is kept in the browser, and sent, once, when the site is next open with a connection.
  const phoneFrom = Date.now()
  const phone = await one.context.newPage()
  await shownIn(phone, sslug)
  // The click is to go out over a connection that has died, and not while one is still being
  // made: the tab's connection is there, and the backend has answered on it
  await awaited(
    'the tab that was opened did not come to have its live connection',
    () => connections.some((c) => c.made >= phoneFrom && c.answeredOn),
    20_000,
    50,
  )
  // What this browser may already be keeping is from before: a click whose answer never came,
  // which is no part of this
  const already = new Set((await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('it.outbox.')))) ?? [])
  goSilent()
  await phone.frameLocator('.mount iframe:not([data-away])').locator('#approve').click()
  const keptHere = await until(() => phone.locator('.status', { hasText: 'Saved on this browser, not sent yet' }).isVisible(), 20_000)
  /** What this browser is keeping to send later, without what any of it carries. */
  const saved = () =>
    page.evaluate(
      (before) =>
        Object.keys(localStorage)
          .filter((k) => k.startsWith('it.outbox.') && !before.includes(k))
          .map((k) => {
            const e = JSON.parse(localStorage.getItem(k))
            return { name: e.envelope.name, attended: e.envelope.attended ?? null, left: e.left === true, id: e.envelope.clientActionId.slice(0, 8) }
          }),
      [...already],
    )
  const keys = async () => (await saved()).length
  // A click is kept the moment it is made, and whether the person was there is filled in a few
  // seconds later. The tab is closed after that, as a person who pockets their phone would.
  const judged = await until(async () => (await saved()).some((e) => e.attended === true), 15_000)
  const savedBefore = await saved()
  // What the bar under the page says of the click at the last, for when it is not what it should be
  const barSaid = (await phone.locator('.status').allInnerTexts()).join(' | ')
  await phone.close()
  check(
    'a click made with the connection down is kept in the browser, and the person is told it has not been sent',
    keptHere && judged && savedBefore.length === 1 && (await it(B, ['actions', '--id', sslug])).length === 0,
    `said so: ${Boolean(keptHere)}; the bar under the page said: “${barSaid}”; kept: ${JSON.stringify(savedBefore)}`,
  )
  // And what is pressed on the site itself meanwhile: the page is pinned from the menu of its own bar,
  // in the tab that stayed open. It is said to wait there, and is done once the connection is back.
  // One token serves for all that is asked of the backend here, which gives a browser only so many in a minute
  const itsToken = (await sessionOf(page)).token
  const pinnedThere = async () => (await ask('query', 'artifacts:list', {}, itsToken)).value?.find((p) => p.slug === sslug)?.pinned
  const saidToWait = page.locator('.toast', { hasText: 'This waits, and is done' })
  const beforeThePress = await pinnedThere()
  // A button that is not there is this check's to say, and does not end the run
  const press = (button) => button.click({ timeout: 10_000 }).catch(() => {})
  await press(page.locator('.page-nav button[aria-label="More"]'))
  await press(page.getByRole('menuitem', { name: 'Pin', exact: true }))
  const pinWaited = { said: Boolean(await until(() => saidToWait.isVisible(), 20_000)), notYet: (await pinnedThere()) === false }
  const mended = clicksSent.length
  mend()
  const pinDone = {
    done: Boolean(await until(async () => (await pinnedThere()) === true, 60_000, 500)),
    saidNoMore: Boolean(await until(async () => (await saidToWait.count()) === 0, 15_000)),
  }
  check(
    'a page pinned from its own bar with the connection down is said to wait, and is pinned when the connection is back, with nothing said to wait any more',
    beforeThePress === false && pinWaited.said && pinWaited.notYet && pinDone.done && pinDone.saidNoMore,
    JSON.stringify({ beforeThePress, ...pinWaited, ...pinDone }),
  )
  const arrived = await until(
    async () => {
      const all = await it(B, ['actions', '--id', sslug])
      return all.length ? all : undefined
    },
    60_000,
    500,
  )
  // The browser keeps nothing to send again, and the backend has answered every sending of the
  // click that the site began: whatever was going to arrive of it has arrived
  const keptNoMore = Boolean(await until(async () => (await keys()) === 0, 15_000, 100))
  const sendings = clicksSent.slice(mended)
  const allAnswered = Boolean(await until(() => sendings.length > 0 && sendings.every((sent) => sent.answered || !open_.has(sent.ws)), 15_000, 50))
  const afterwards = await it(B, ['actions', '--id', sslug])
  check(
    'and when the connection is back it is sent from another tab of the site, once, as the person’s own click, and is not kept any more',
    arrived?.length === 1 &&
      keptNoMore &&
      allAnswered &&
      afterwards.length === 1 &&
      afterwards[0].action === 'approve' &&
      afterwards[0].sentByThePageItself === undefined,
    JSON.stringify({ afterwards, keptNoMore, allAnswered, sendings: sendings.length }),
  )
  if (afterwards[0]) await it(B, ['ack', afterwards[0].id])
  const hasToken = await until(() => page.evaluate(() => localStorage.getItem('it.signout') !== null), 20_000)
  // In another tab, as before, so that the page stays open to be tried afterwards
  const leavingTab = await one.context.newPage()
  await leavingTab.goto(`${APP}/`)
  // The tab signs out with what it knows of its own display, which it has once it shows the
  // display's name. Until then it has nothing to leave behind for the backend, and says it cannot sign out
  await awaited('the tab did not come to know its own display', () => leavingTab.locator('.reminders .chip').first().isVisible(), 20_000)
  const itsDisplayThen = await displayOf(page)
  const toldOfItThen = toldItIsOver(itsDisplayThen)
  goSilent()
  await leavingTab.locator('button[aria-label="More"]').click()
  nowNotPaired(one, 'the owner’s browser signed out in one of its tabs with the backend out of reach', { asks: 8 })
  await leavingTab.getByRole('menuitem', { name: 'Sign out' }).click()
  check(
    'with the backend out of reach, signing out still signs out, and says a page may take a while to stop',
    hasToken && (await until(() => leavingTab.locator('.door', { hasText: 'close its tab to be sure' }).isVisible(), 40_000)),
    `token kept: ${hasToken}; the tab says: ${(await leavingTab.evaluate(() => document.body.innerText).catch(() => '')).replace(/\s+/g, ' ').slice(0, 200)}`,
  )
  const afterSilent = await onceToldItIsOver(itsDisplayThen, toldOfItThen, theirs.url, 45_000)
  check(
    'and the browser tells the backend itself, so the page that was open stops all the same',
    afterSilent.told && afterSilent.gives === '401,401',
    JSON.stringify(afterSilent),
  )
  const mendedAt = Date.now()
  mend()
  // The client says what was lost as it makes its next connection
  await until(() => connections.some((c) => c.made >= mendedAt), 20_000, 50)
  stillsLostHere()
  await leavingTab.close()
  await it(B, ['delete', sslug])

  // ------------------------------------------------------------------
  section('Taking data away, and forgetting a display')
  await pairAsOwner(page)
  nowPairedOrClosed(one)
  await it(B, ['create', marked('Second page'), '--id', `${slug}-b`, '--html', '<p>b</p>', '--state', `{"k":"${PRIVATE_MARK}v"}`])
  await page.goto(`${APP}/settings`)
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), page.getByRole('button', { name: 'Download the records' }).click()])
  const exported = JSON.parse(readFileSync(await download.path(), 'utf8'))
  check(
    'an export holds the pages with their state, the machines, the revoked one among them, the displays and retained deletion receipts, and says it is complete',
    exported.complete === true &&
      exported.pages.some((p) => p.slug === `${slug}-b` && p.state.k === `${PRIVATE_MARK}v`) &&
      exported.pages.some((p) => p.slug === slug && p.state.status === DEPLOYING) &&
      exported.machines.some((m) => m.name === BOX && m.revoked === true) &&
      exported.machines.some((m) => m.name === OTHER && m.revoked === false) &&
      exported.displays.some((d) => d.name === WALL) &&
      exported.deletions.some((d) => d.slug === sslug && d.state === 'completed' && d.completedAt !== null),
    JSON.stringify(exported).slice(0, 300),
  )
  const before = (await it(A, ['displays'])).length
  await page.goto(`${APP}/displays`)
  const forgetsItself = nowNotPaired(one, 'the owner’s browser forgot the display it is', { asks: 4 })
  await page.locator('.row', { hasText: 'This display' }).getByRole('button', { name: 'Forget' }).click()
  await answerAsked(page, 'Forget')
  check('a display that is forgotten is signed out', await until(() => page.locator('.door').isVisible(), 20_000))
  // The browser has found out that it is not paired, and has done what it does about that:
  // had it been going to make itself a display again, it would have by now
  const foundOutItWasForgotten = await forgetsItself.foundOut()
  check(
    'and is not one of the displays any more, nor comes back by itself',
    foundOutItWasForgotten && (await it(A, ['displays'])).length === before - 1,
    `the browser found out: ${foundOutItWasForgotten}`,
  )
  await pairAsOwner(page)
  nowPairedOrClosed(one)
  check(
    'paired again, the browser that was forgotten is a display anew, with no name',
    await until(async () => {
      const all = await it(A, ['displays'])
      return all.length === before && !all.some((d) => d.name === WALL) && all.some((d) => !d.named)
    }),
    JSON.stringify(await it(A, ['displays'])),
  )
  await it(B, ['delete', `${slug}-b`])

  // ------------------------------------------------------------------
  section('Limits')
  // Far more than a machine may ask in one go: some of it is done, and the rest is refused by name
  const ASKED_AT_ONCE = 24
  // Each notice that is sent has every open site ask for its notifications again, while the
  // backend is busy with the rest of what the machine asked. On a slow runner it can run out of
  // its second on one of those queries, as it can refuse the machine itself as unavailable. So
  // that is excused in every browser that is open, while the machine asks and no oftener than
  // it asked, as it is while forty tabs are opened: each time where the backend's own record has
  // it running out of time on that request, and in a tab that comes back from it by itself.
  const askedTooFast = opened
    .filter((b) => b.browser.isConnected())
    .map((b) =>
      during(b, [notificationsRanOutOfTime(APP, { times: ASKED_AT_ONCE, because: 'the backend ran out of time on the notifications', failed: backendFailed })]),
    )
  const flood = await Promise.all(Array.from({ length: ASKED_AT_ONCE }, () => refused(it(B, ['notify', `again and again ${PRIVATE_MARK}note`]))))
  for (const over of askedTooFast) over()
  // Before any tab is taken elsewhere, which would start it afresh, each that said so has come back
  const floodNotBack = (await Promise.all(askedTooFast.map((over) => over.backAgain(siteBack)))).reduce((all, n) => all + n, 0)
  check('every tab whose notifications ran out of time while a machine asked too fast came back by itself', floodNotBack === 0, `${floodNotBack} did not`)
  check(
    'a machine that asks too fast is told to slow down, by name, and what it asked within the limit is done',
    flood.includes('rate_limited') && flood.includes('ok') && flood.every((x) => x === 'ok' || x === 'rate_limited' || x === 'unavailable'),
    JSON.stringify(flood),
  )

  // ------------------------------------------------------------------
  section('Stopping and starting again')
  // The stack is asked to stop its service and start it on the same folder, as a machine that
  // is turned off and on again does. The service that answers afterwards is another program.
  await page.goto(`${APP}/`)
  await awaited('the owner’s browser was not shown its pages', () => page.locator(`a.cover[href="/p/${slug}"]`).isVisible(), 20_000)
  const serviceBefore = stack()?.service
  // What the backend program has kept of what happened is in its memory, and is read before it
  // stops: down to the last thing the run made happen, which is the limit that was just reached
  await until(
    async () => {
      await readBackend()
      return backendSaid.some((e) => e.event === 'limit.reached' && e.rule === 'notify')
    },
    15_000,
    500,
  )
  // While the service is stopped there is nothing for the owner's browser to connect to
  const serviceMoved = during(
    one,
    closedUnder(APP, pages, 'the service was stopped and started under an open site', () => stillsAsked.filter((asked) => !asked.answered).length),
  )
  askStack('start-again', STACK.pid)
  const startedAgain = await until(
    async () => {
      const now = stack()?.service
      return (
        now &&
        now !== serviceBefore &&
        (await plain(`${STACK.http}/health`).then(
          (r) => r.status === 200,
          () => false,
        )) &&
        (await plain(`${APP}/`).then(
          (r) => r.status === 200,
          () => false,
        ))
      )
    },
    120_000,
    500,
  )
  // The stack notes what did not stop when it was asked to: a service it had to make stop is not one that stopped
  check(
    'the service stops when asked and starts again on the same folder',
    Boolean(startedAgain) && !stack()?.forced?.length,
    `the service was ${serviceBefore} and is ${stack()?.service}${stack()?.forced?.length ? `; ${stack().forced.join('; ')}` : ''}`,
  )
  // A showing is kept in the service's memory. That one ends by itself after ten minutes with
  // nothing asked under it is content.test.ts's to show, with a clock it moves
  const givesNow = await servedAt(leftAlone).catch(() => 'nothing answered there')
  check('a showing whose tab was closed before that has ended with it: its address gives nothing', givesNow === '401,401', givesNow)
  const kept = {
    pages: (await until(() => it(A, ['list']), 30_000, 1000))?.map((p) => p.id) ?? [],
    first: await it(A, ['whoami']).then(
      (m) => m.id,
      (e) => e.code,
    ),
    second: await it(B, ['whoami']).then(
      (m) => m.id,
      (e) => e.code,
    ),
    state: await it(A, ['state', slug]).then(
      (s) => s.state.status,
      (e) => e.code,
    ),
  }
  check(
    'it keeps the pages and their state, the machine it enrolled and the one that joined',
    kept.pages.includes(slug) && kept.pages.includes(cslug) && kept.first === a.id && kept.second === b.machine && kept.state === DEPLOYING,
    JSON.stringify(kept),
  )
  await page.goto(`${APP}/`)
  check(
    'and the paired browser, which is still the owner’s and still lists the pages, with nothing typed or opened again',
    (await until(() => page.locator(`a.cover[href="/p/${slug}"]`).isVisible(), 30_000)) && (await paired(page)) && (await sessionOf(page)).role === 'owner',
    (await page.evaluate(() => document.body.innerText).catch(() => '')).replace(/\s+/g, ' ').slice(0, 200),
  )
  serviceMoved()
  const again2 = await shownIn(page)
  check('and a page is shown again', Boolean(again2.frame) && (await again2.frame.evaluate(() => fetch('app.js').then((r) => r.status))) === 200)

  // ------------------------------------------------------------------
  section('Deleting')
  await page.goto(`${APP}/`)
  const cover = page.locator(`a.cover[href="/p/${slug}"]`)
  await cover.focus()
  await cover.hover()
  // The page's name, as its link says it
  const coverName = (await cover.getAttribute('aria-label'))?.split(', ')[0] ?? ''
  check(
    'a cover names its page without running it, and shows the shape of a page or its picture and never its name alone',
    Boolean(coverName) &&
      !(await cover.locator('.card-fallback').innerText()).includes(coverName) &&
      (await cover.locator('.card-fallback-page, canvas.card-still').count()) > 0 &&
      (await page.locator('a.cover iframe').count()) === 0,
  )
  await it(A, ['delete', slug])
  check('a deleted page is gone for its agent', (await refused(it(A, ['read', slug]))) === 'not_found')
  // A page whose machine was revoked is still the person's, and another of their machines can remove it
  await it(B, ['delete', cslug])
  check('and so is one whose own machine was revoked, removed from another of the person’s machines', (await refused(it(A, ['read', cslug]))) === 'not_found')
  // The token its key earned it a moment before it leaves, which has minutes left to run
  const asBThen = await machineToken(B)
  await it(B, ['logout'])
  check(
    'a machine that leaves keeps nothing and is nobody',
    !existsSync(path.join(B, 'machine.json')) &&
      !existsSync(path.join(B, 'token.json')) &&
      (await refused(it(B, ['list']))) === 'not_set_up' &&
      (await answerTo('query', 'artifacts:list', {}, asBThen)) === 'unauthenticated',
  )
  check(
    'and the machine It runs on has nothing to leave, and is told so',
    (await refused(it(A, ['logout']))) === 'invalid' && existsSync(path.join(A, 'machine.json')),
  )

  // ------------------------------------------------------------------
  section('Erasing everything')
  const eslug = `${slug}-e`
  await it(A, ['create', marked('Leaving'), '--id', eslug, '--dir', fixture])
  const besideIt = await one.context.newPage()
  const leaving = await shownIn(besideIt, eslug)
  // Two more browsers are paired. One has a click on its way when everything is erased: what
  // it sends of the click is kept back from the backend, and let go only once the browser has
  // let go of everything, so that the answer finds nothing left to answer.
  const underWay = began(await launch())
  const sentLate = []
  // The answer to each is noted as it passes back to the tab, by the number the tab gave what it sent
  const answeredLate = new Set()
  const saidOnTheWay = (message) => {
    try {
      return JSON.parse(String(message))
    } catch {
      return undefined
    }
  }
  await underWay.context.routeWebSocket(
    (url) => url.pathname.endsWith('/sync'),
    (ws) => {
      const server = ws.connectToServer()
      ws.onMessage((message) => {
        const asks = saidOnTheWay(message)
        if (asks?.type === 'Mutation' && asks.udfPath === 'actions:submit') sentLate.push({ server, message, request: asks.requestId })
        else server.send(message)
      })
      server.onMessage((message) => {
        const answers = saidOnTheWay(message)
        if (answers?.type === 'MutationResponse') answeredLate.add(answers.requestId)
        ws.send(message)
      })
    },
  )
  await pairAsOwner(underWay.page)
  await shownIn(underWay.page, eslug)
  await underWay.page.frameLocator('.mount iframe:not([data-away])').locator('#approve').click()
  await awaited('the click that was to be on its way was not sent', () => sentLate.length > 0, 15_000, 50)
  // A file sent with an action on the page, which It holds when everything is erased
  const sentWithIt = await leaving.frame.evaluate(() =>
    window.It.action('sketch', { sketch: new File([new Uint8Array(2048).fill(9)], 'e2e-private-sketch.png', { type: 'image/png' }) }, { original: true }).then(
      (r) => r.id,
      (e) => `refused: ${e.message}`,
    ),
  )
  const filesOf = (artifactsOf) => {
    const at = path.join(A, 'content', 'u')
    return existsSync(at)
      ? readdirSync(at).flatMap((u) =>
          artifactsOf(u) ? readdirSync(path.join(at, u)).flatMap((p) => readdirSync(path.join(at, u, p)).filter((f) => f.startsWith('f'))) : [],
        )
      : []
  }
  const filesBeforeErasing = filesOf(() => true).length
  // The other has shown a page and is closed: it hears nothing of the erasing until it is opened
  // again. It closed with a click unsent, a file with it, kept in the browser for when it could be sent
  const closedAllTheWhile = began(await launch())
  await pairAsOwner(closedAllTheWhile.page)
  const closedWith = await shownIn(closedAllTheWhile.page, eslug)
  await closedAllTheWhile.context.setOffline(true)
  void closedWith.frame
    .evaluate(() =>
      window.It.action('sketch', { sketch: new File([new Uint8Array(1024).fill(3)], 'e2e-private-unsent.png', { type: 'image/png' }) }, { original: true }),
    )
    .catch(() => {})
  const filesInIndexedDB = (tab) =>
    tab.evaluate(
      () =>
        new Promise((resolve) => {
          const asked = indexedDB.open('it-outbox', 1)
          asked.onsuccess = () => {
            const all = asked.result.transaction('files', 'readonly').objectStore('files').count()
            all.onsuccess = () => resolve(all.result)
            all.onerror = () => resolve('unreadable')
          }
          asked.onerror = () => resolve('no store')
        }),
    )
  const unsentKept = await until(async () => (await filesInIndexedDB(closedAllTheWhile.page)) === 1, 15_000)
  await closedAllTheWhile.page.close()
  await closedAllTheWhile.context.setOffline(false)
  /**
   * What the site keeps in a tab, by the kind of thing each is, for every tab of the browser
   * and for this one alone; and how many sessions' cookies the browser holds. One thing stays
   * when everything else is let go of, for a day: the names of the sessions the browser held
   * that are over, with which it asks for their cookies to be cleared again. A name is no
   * secret and opens nothing. It is said apart from the rest, as what it is: a list of names
   * and times and nothing besides, each the name of a session this browser held.
   */
  const stillHolds = async (b, tab) => {
    const kept = await tab.evaluate(() => {
      const kinds = (store) =>
        [
          ...new Set(
            Object.keys(store)
              .filter((name) => name.startsWith('it.') && name !== 'it.cookies')
              .map((name) => name.split('.').slice(0, 2).join('.')),
          ),
        ].sort()
      let names = null
      try {
        const list = JSON.parse(localStorage.getItem('it.cookies') ?? '[]')
        const onlyNamesAndTimes =
          Array.isArray(list) && list.every((one) => one && Object.keys(one).sort().join() === 'at,id' && typeof one.id === 'string' && Number.isFinite(one.at))
        names = onlyNamesAndTimes ? list.map((one) => one.id) : null
      } catch {}
      return { forEveryTab: kinds(localStorage), forThisTab: kinds(sessionStorage), names }
    })
    await Promise.allSettled(b.exchanges.map((x) => x.read))
    const held = namingsOf(b).held
    return {
      forEveryTab: kept.forEveryTab,
      forThisTab: kept.forThisTab,
      ofSessionsOver:
        kept.names === null
          ? 'something that is no list of names and times'
          : kept.names.length === 0
            ? 'no names'
            : kept.names.every((name) => held.includes(cookieOf(name)))
              ? 'names of sessions it held, with when each was over'
              : 'a name of no session it held',
      cookies: (await b.context.cookies()).filter((cookie) => cookie.name.startsWith('it_session_')).length,
    }
  }
  const NOTHING = JSON.stringify({ forEveryTab: [], forThisTab: [], ofSessionsOver: 'names of sessions it held, with when each was over', cookies: 0 })
  /** What a tab and its browser hold in the end: only those names, or what they still held when twenty seconds were over. */
  const holdsAtLast = async (b, tab) => {
    let last
    await until(
      async () => {
        last = JSON.stringify(await stillHolds(b, tab))
        return last === NOTHING
      },
      20_000,
      250,
    )
    return last === NOTHING ? 'only those names' : last
  }
  // Beside the database lie three folders that are not It's to remove, and one that is. A copy
  // of the database from before an update is a folder It names in a way of its own, with a note
  // inside that says it is the copy of that name, and an update is what makes one. Here one is
  // made up, as It makes them. The others are a person's own: one under a name that only begins
  // as a copy's does, and one named exactly as a copy is that does not say it is one.
  const besideTheDatabase = (name, ...more) => path.join(A, 'backend', name, ...more)
  const [aPersonsOwn, namedAsACopyIs, madeUpAsACopy] = ['before-family-notes', 'before-functions-0123456789ab', 'before-functions-ba9876543210']
  for (const name of [aPersonsOwn, namedAsACopyIs, madeUpAsACopy]) {
    // Put there afresh: the stack may have served a run before this one, which may have ended before it took its own away
    rmSync(besideTheDatabase(name), { recursive: true, force: true })
    mkdirSync(besideTheDatabase(name), { mode: 0o700 })
    writeFileSync(besideTheDatabase(name, 'notes.txt'), 'kept here by a person', { mode: 0o600 })
  }
  writeFileSync(
    besideTheDatabase(madeUpAsACopy, 'copy.json'),
    JSON.stringify({ copy: madeUpAsACopy, id: randomBytes(8).toString('hex'), made: Date.now(), order: 1, it: '0.0.0' }),
    { mode: 0o600 },
  )
  const displayAtTheLast = await displayOf(page)
  const toldOfItAtTheLast = toldItIsOver(displayAtTheLast)
  await page.goto(`${APP}/settings`)
  await page.getByRole('button', { name: 'Erase', exact: true }).click()
  await page.getByLabel('Type erase everything to confirm').fill('erase everything')
  // Every browser that was paired learns that it is not: each tab that is open asks, and names
  // the session it held; the one that is closed does when it is opened again; and the run asks
  // each, as the site does, what it still holds
  nowNotPaired(one, 'everything was erased from the owner’s browser, which had two tabs open', { asks: 16 })
  nowNotPaired(underWay, 'everything was erased while a browser had a click on its way', { asks: 6 })
  nowNotPaired(closedAllTheWhile, 'everything was erased while a browser was closed, and it was opened again', { asks: 4 })
  await page.getByRole('button', { name: 'Erase everything' }).click()
  check('erasing everything signs its browser out', await until(() => page.locator('.door').isVisible(), 40_000))
  let toldAfter
  check(
    'the machine is nobody from that moment',
    await until(async () => {
      toldAfter = await refused(it(A, ['list']))
      return toldAfter === 'unauthenticated'
    }, 20_000),
    toldAfter,
  )
  const afterErasing = await onceToldItIsOver(displayAtTheLast, toldOfItAtTheLast, leaving.url, 30_000)
  check('and a page that was open is not served any more', afterErasing.told && afterErasing.gives === '401,401', JSON.stringify(afterErasing))
  // Every browser that was paired lets go of what the site kept in it, and of its session's cookie
  const letsGo = { whereItWasAsked: await holdsAtLast(one, page), inItsOtherTab: await holdsAtLast(one, besideIt) }
  await until(() => underWay.page.locator('.door').isVisible(), 30_000)
  letsGo.withAClickOnItsWay = await holdsAtLast(underWay, underWay.page)
  // Now what it had sent of the click reaches the backend, which refuses it: the click is nobody's any more
  const letGoLate = sentLate.splice(0)
  for (const { server, message } of letGoLate) {
    try {
      server.send(message)
    } catch {}
  }
  // The answer passes back to the tab, and the tab is looked at once it has: had the click been
  // going to be written back, it would be there
  letsGo.itsAnswerCame = Boolean(await until(() => letGoLate.length > 0 && letGoLate.every((sent) => answeredLate.has(sent.request)), 20_000, 50))
  letsGo.onceItsAnswerCame = JSON.stringify(await stillHolds(underWay, underWay.page))
  await underWay.page.reload()
  await until(() => underWay.page.locator('.door').isVisible(), 20_000)
  letsGo.loadedAfresh = JSON.stringify(await stillHolds(underWay, underWay.page))
  // The files go with it all: those It held, at once, and what a closed browser kept unsent, once it is opened again
  const filesAfterErasing = await until(() => filesOf(() => true).length === 0, 30_000)
  check(
    'erasing everything removes the files pages sent with actions, from the folder It kept them in',
    typeof sentWithIt === 'string' && !sentWithIt.startsWith('refused') && filesBeforeErasing >= 1 && filesAfterErasing,
    JSON.stringify({ sentWithIt, filesBeforeErasing, left: filesOf(() => true).length }),
  )
  const openedAgain = await closedAllTheWhile.context.newPage()
  await openedAgain.goto(APP)
  await until(() => openedAgain.locator('.door').isVisible(), 20_000)
  letsGo.closedAllTheWhile = await holdsAtLast(closedAllTheWhile, openedAgain)
  let unsentLeft
  check(
    'and a browser that was closed with a click and its file unsent lets go of the file too, once it is opened again and learns of the erasing',
    unsentKept &&
      (await until(async () => {
        unsentLeft = await filesInIndexedDB(openedAgain)
        return unsentLeft === 0
      }, 75_000)),
    JSON.stringify({ unsentKept, unsentLeft }),
  )
  check(
    'and every browser that was paired lets go of all that the site kept in it and of its session’s cookie, but for the names of the sessions it held, which it keeps a day more: the one that asked, in each of its tabs; one that had a click on its way, which is not written back when its answer comes late; and one that was closed all the while, once it is opened again',
    JSON.stringify(letsGo) ===
      JSON.stringify({
        whereItWasAsked: 'only those names',
        inItsOtherTab: 'only those names',
        withAClickOnItsWay: 'only those names',
        itsAnswerCame: true,
        onceItsAnswerCame: NOTHING,
        loadedAfresh: NOTHING,
        closedAllTheWhile: 'only those names',
      }),
    JSON.stringify(letsGo),
  )
  await besideIt.close()
  await underWay.context.close().catch(() => {})
  await closedAllTheWhile.context.close().catch(() => {})
  for (const closed of [underWay, closedAllTheWhile]) nowPairedOrClosed(closed)
  // The person sets It up again on the machine, which enrols it anew once what was held is gone
  const erased = await until(() => backendSaid.some((e) => e.event === 'account.deleted'), 90_000, 500)
  // The copy of the database goes with the erasing, since it holds what was erased, and the service says how many went
  const SAID_OF_COPIES = /backend: everything was erased, and the copies of the database from before an update went with it \((\d+)\)/
  const copiesWent = await until(
    () => !existsSync(besideTheDatabase(madeUpAsACopy)) && SAID_OF_COPIES.exec(readFileSync(serviceLog).subarray(begun).toString('utf8'))?.[1],
    30_000,
    250,
  )
  const stayed = [aPersonsOwn, namedAsACopyIs].filter(
    (name) => existsSync(besideTheDatabase(name, 'notes.txt')) && readFileSync(besideTheDatabase(name, 'notes.txt'), 'utf8') === 'kept here by a person',
  )
  check(
    'with everything erased the service removes the copy of the database it kept from before an update, which here is a folder made up as one, and says that one went; and it removes nothing else that lies beside the database: a folder a person put there under such a name, and one named exactly as a copy is that does not say it is one, stay with what is in them',
    copiesWent === '1' && stayed.length === 2,
    `the copy went, and how many the service said: ${copiesWent ?? `no, and ${existsSync(besideTheDatabase(madeUpAsACopy)) ? 'it is still there' : 'nothing was said'}`}; stayed: ${stayed.join(', ') || 'neither'}`,
  )
  // What the run put there it takes away again, so that the stack is left as a person's folder is
  for (const name of [aPersonsOwn, namedAsACopyIs, madeUpAsACopy]) rmSync(besideTheDatabase(name), { recursive: true, force: true })
  let setUpAgain
  const enrolledAgain = await until(
    () =>
      it(A, ['setup', '--none', '--no-service']).then(
        () => true,
        (e) => {
          setUpAgain = e.message
          return false
        },
      ),
    60_000,
    15_000,
  )
  const anew = await it(A, ['whoami']).catch((e) => ({ failed: e.code }))
  check(
    'setting It up again enrols the machine anew, under the name it had',
    erased && enrolledAgain && anew.name === STACK_MACHINE && anew.id !== a.id,
    `erased: ${Boolean(erased)}; set up again: ${enrolledAgain ?? setUpAgain}; ${JSON.stringify(anew)}`,
  )
  if (!QUICK)
    check(
      'and its connector is the newly enrolled machine’s, within the minute or so in which a connector looks again',
      await until(async () => Boolean((await it(A, ['whoami'])).connectorVersion), 100_000, 3000),
    )
  else console.log('  skip  the connector of the machine that was enrolled anew: the quick run does not wait for a connector to look again')
  const three = began(await open('owner'))
  // The first screen of an It that has never been used: no page, no tour that was had or
  // declined (after which the screen is things to ask for, `.starters`), and none of the agent
  // apps the erased It had connected, so that the screen leads with connecting one
  check(
    'and a browser paired after that finds nothing left of what was there',
    (await until(
      async () =>
        (await three.page.locator('main.hello').isVisible()) &&
        (await three.page.locator('.hello-eyebrow').textContent()) === 'No agent app is connected yet' &&
        (await three.page.locator('.starters').count()) === 0 &&
        (await three.page.locator('a.cover').count()) === 0,
      60_000,
      1000,
    )) &&
      (await it(A, ['list'])).length === 0 &&
      (await it(A, ['displays'])).length === 1,
    (await three.page.evaluate(() => document.body.innerText).catch(() => '')).replace(/\s+/g, ' ').slice(0, 200),
  )
  // An agent that waits to give the tour puts a button on that first screen, in place of how to
  // connect an agent app, and is the one that hears of the button being pressed. The button is
  // found on the first screen by what it says: the link there that connects an app looks the
  // same, and the bar above has a button of that name that opens the tour's dialog
  // The tour is an agent's to give, from inside a conversation: its pages are that conversation's
  const touring = { extraEnv: { IT_HARNESS: 'pi', IT_SESSION: 'the-tour-conversation' } }
  const waitingToTour = it(A, ['tour', '--wait', '--timeout', '60'], { raw: true, ...touring })
  const takeTheTour = three.page.locator('main.hello').getByRole('button', { name: 'Take the tour', exact: true })
  const tourOffered = await until(() => takeTheTour.isVisible(), 30_000, 500)
  if (tourOffered) await takeTheTour.click()
  const tourGiven = await waitingToTour
  check(
    'an agent that waits to give the tour puts a button on the first screen, and is told when it is pressed, with the tour to give',
    tourOffered === true && tourGiven.code === 0 && tourGiven.out.startsWith('The person pressed "Take the tour"') && tourGiven.out.includes('# The It tour'),
    `offered: ${tourOffered}; printed: ${tourGiven.out.slice(0, 80)} ${tourGiven.err.slice(0, 200)}`,
  )
  check('and the screen says that the tour is on its way', await until(() => three.page.locator('.hello-coming').isVisible(), 10_000, 300))
  // The tour's menu comes up by itself, and when the tour's pages are taken away at its end the
  // screen goes back to the person's pages, which now show things to ask for and not the way in again
  await it(A, ['tour', 'show', 'menu'], touring)
  const onTourMenu = await until(() => new URL(three.page.url()).pathname === '/p/tour-menu', 20_000, 300)
  await it(A, ['tour', 'clear'], touring)
  check(
    'when the tour’s pages are taken away at its end, the screen goes back to the person’s pages, and with none it shows things to ask for, under the pill that starts an agent',
    onTourMenu === true &&
      (await until(
        async () =>
          new URL(three.page.url()).pathname === '/' &&
          (await three.page.locator('.starters-list .copyable-text').count()) >= 4 &&
          (await three.page.locator('.pl-dock .pl').count()) === 1,
        30_000,
        500,
      )) &&
      (await three.page.locator('.hello').count()) === 0,
    `on the menu: ${onTourMenu}; now at ${new URL(three.page.url()).pathname}`,
  )
  check(
    'the tour’s pages, deleted and gone through, say nothing beside the suggestions',
    (await three.page.locator('[aria-label="Page deletions"]').count()) === 0,
  )
  // Ending every other browser never ends the one that asks. That browser adds a machine, and
  // the browser everything was erased from is paired again with a code that machine asks for,
  // so that it comes from a machine the other browser added. It then ends all others: the
  // other browser goes, and the machine it added with it, and the one that asked stays paired
  // though it came from that machine.
  const X3 = home('x3')
  const itsInvite = await codeFrom(await sessionOf(three.page), 'a machine')
  const addedByTheOther = await join(X3, marked('e2e let in x3'), { invite: async () => itsInvite }).catch((e) => ({ failed: e.code ?? e.message }))
  noteHome(X3, noteWhenSeen)
  await page.goto(await ownerAddress({ home: X3 }))
  await awaited('the browser was not paired by an address that the added machine asked for', () => paired(page), 20_000)
  nowPairedOrClosed(one)
  await page.goto(`${APP}/displays`)
  const endAllOthers = page.getByRole('button', { name: 'End all others' })
  await awaited('the Displays page did not offer to end all other browsers', () => endAllOthers.isEnabled(), 20_000)
  // The other browser learns that its pairing has ended, and the run asks as the site does until it has
  nowNotPaired(three, 'a browser was ended by another that ended all others', { asks: 6 })
  await endAllOthers.click()
  const saidBeforeEndingAll = await answerAsked(page, 'End all others')
  const endedAllOthers = {
    theOtherBrowser: await until(async () => ((await sessionOf(three.page)).status === 401 ? 401 : undefined), 20_000),
    theMachineItAdded: await until(async () => {
      const told = await refused(it(X3, ['whoami']))
      return told === 'unauthenticated' ? told : undefined
    }, 25_000),
  }
  // The other browser and its machine are ended, so whatever was going to be ended with them
  // has been. The one that asked is then the only browser that is paired, by the backend's own list.
  const itself = await sessionOf(page)
  endedAllOthers.theOneThatAsked = `${itself.status} ${itself.role}`
  endedAllOthers.stillShowsTheSite = await paired(page)
  endedAllOthers.pairedNow = (await pairedNow()).map((row) => (row.id === itself.session ? 'the one that asked' : 'another')).join()
  check(
    'a browser that ends every other stays paired itself, though it came from a machine that one of the others had added: the site says so before it is confirmed, the other browser and that machine are ended, and the one that asked goes on as the owner’s',
    typeof addedByTheOther.machine === 'string' &&
      /^End all others\? .* This browser came from one of them, and stays paired\.$/.test(saidBeforeEndingAll) &&
      JSON.stringify(endedAllOthers) ===
        JSON.stringify({
          theOtherBrowser: 401,
          theMachineItAdded: 'unauthenticated',
          theOneThatAsked: '200 owner',
          stillShowsTheSite: true,
          pairedNow: 'the one that asked',
        }),
    JSON.stringify({ added: addedByTheOther.machine ? 'a machine' : addedByTheOther, said: saidBeforeEndingAll.slice(0, 320), ...endedAllOthers }),
  )
  await it(X3, ['logout', '--force']).catch(() => {})
  // That browser has served, and is closed: nothing more is foreseen of it
  await three.context.close().catch(() => {})
  nowPairedOrClosed(three)

  // ------------------------------------------------------------------
  section('Setting It up')
  // Another It, in a folder of its own and on ports of its own beside the stack's. Setting it
  // up starts the backend program for as long as the setup takes: nothing else of It runs there.
  if (process.platform === 'win32')
    console.log('  skip  a setup that is ended half way, and two at once: the run ends a setup with a signal, and tells a backend program by what `ps` shows')
  else {
    const S2 = home('set-up')
    const itsPort = STACK.port + 50
    // The backend program is the one this run was told to use, or else the one the stack fetched: none is fetched for this
    const fetched = path.join(A, 'backend', 'bin')
    const itsProgram =
      process.env.IT_BACKEND_BIN ??
      (existsSync(fetched) ? readdirSync(fetched).map((release) => path.join(fetched, release, 'convex-local-backend')) : []).find((file) => existsSync(file))
    if (!itsProgram) throw new Error('no backend program was found to set another It up with: neither IT_BACKEND_BIN names one nor has the stack fetched one')
    const there = { IT_PORT: String(itsPort), IT_BACKEND_BIN: itsProgram }
    /** Whether something answers at a port of this machine as It does when it is asked how it is. */
    const answersAt = (port) =>
      plain(`http://127.0.0.1:${port}/health`).then(
        (r) => r.status === 200,
        () => false,
      )
    /** How often a stand-in for an agent app has been asked which version it is: a setup asks once it has enrolled its machine. */
    const askedTheApps = () => appCalls().filter((call) => call.args[0] === '--version').length
    const setUps = []
    /**
     * Starts a setup there. It is kept at the step where it asks the agent apps how they are,
     * for as long as the file it is given is there. Gives the program, what it has said so
     * far, and how it ended once it has.
     */
    const setUp = (keptBy) => {
      writeFileSync(keptBy, '')
      const one_ = { said: '' }
      one_.ended = it(S2, ['setup', '--none', '--no-service', '--name', marked('e2e set up beside')], {
        raw: true,
        extraEnv: { ...there, E2E_APPS_HOLD: keptBy },
        onStart: (program) => {
          one_.program = program
        },
        onStderr: (text) => {
          one_.said += text
        },
      })
      setUps.push(one_)
      return one_
    }
    const [keepsTheFirst, keepsTheSecond] = [path.join(tmp, 'keeps-a-setup'), path.join(tmp, 'keeps-another-setup')]
    /** Every backend program that was seen running on that folder, by its number. */
    const seenRunning = new Set()
    const runningThere = () => {
      const program = backendLeftOn(S2)
      if (program !== undefined) seenRunning.add(program)
      return program
    }
    try {
      // A setup is ended while it is at work: it has enrolled its machine, and is asking the agent apps
      let asked = askedTheApps()
      const cutShort = setUp(keepsTheFirst)
      await awaited(
        'the setup that was to be ended half way did not get as far as asking the agent apps',
        () => askedTheApps() > asked && existsSync(path.join(S2, 'machine.json')) && runningThere() !== undefined,
        90_000,
        50,
      )
      noteHome(S2, noteWhenSeen)
      const enrolledAs = JSON.parse(readFileSync(path.join(S2, 'machine.json'), 'utf8')).id
      const left = runningThere()
      cutShort.program.kill('SIGTERM')
      await cutShort.ended
      rmSync(keepsTheFirst, { force: true })
      const halfWay = {
        itsBackendProgramAnswers: await answersAt(itsPort + 41),
        itsDoorAnswers: await answersAt(itsPort),
        status: await it(S2, ['status'], { extraEnv: there }).then(
          (said) => ({ running: said.running, saysOnlyTheBackendIs: /only its backend program is/.test(said.hint ?? '') }),
          (e) => ({ failed: e.code ?? e.message }),
        ),
        site: await refused(it(S2, ['site', '--no-open'], { extraEnv: there })),
      }
      check(
        'a setup that is ended while it is at work leaves its backend program running, and It is not said to be running for that: `it status` says that only the backend program is, and `it site` gives no address for a site that is not there',
        JSON.stringify(halfWay) ===
          JSON.stringify({ itsBackendProgramAnswers: true, itsDoorAnswers: false, status: { running: false, saysOnlyTheBackendIs: true }, site: 'offline' }),
        JSON.stringify(halfWay),
      )
      // Two setups at once. The first stops the program that was left, starts one of its own
      // and is kept asking the agent apps; the second is started beside it.
      asked = askedTheApps()
      const first = setUp(keepsTheFirst)
      const firstAtWork = Boolean(await until(() => askedTheApps() > asked && runningThere() !== undefined && runningThere() !== left, 90_000, 50))
      const second = setUp(keepsTheSecond)
      const secondWaited = Boolean(
        await until(
          () => second.said.includes('Another `it setup` or `it login` is at work in this folder. This one goes on when that one has finished.'),
          15_000,
          50,
        ),
      )
      rmSync(keepsTheFirst, { force: true })
      const firstEnded = await first.ended
      rmSync(keepsTheSecond, { force: true })
      const secondEnded = await second.ended
      const bothAtOnce = {
        theFirstGotToWork: firstAtWork,
        stoppedWhatWasLeft:
          first.said.includes('A backend program that an earlier `it setup` had left running on this machine was stopped.') && !isBackendOn(S2, left),
        theSecondWaited: secondWaited,
        ended: [firstEnded.code, secondEnded.code].join(),
        enrolledOnce: JSON.parse(readFileSync(path.join(S2, 'machine.json'), 'utf8')).id === enrolledAs,
        aBackendProgramAnswers: await answersAt(itsPort + 41),
        leftRunning: [...seenRunning].filter((program) => isBackendOn(S2, program)).length + (runningThere() === undefined ? 0 : 1),
      }
      check(
        'the next setup stops the backend program that was left, and says so; a second setup started beside it waits until the first is done, and says so; both end well, with the machine enrolled once; and no backend program is left running',
        JSON.stringify(bothAtOnce) ===
          JSON.stringify({
            theFirstGotToWork: true,
            stoppedWhatWasLeft: true,
            theSecondWaited: true,
            ended: '0,0',
            enrolledOnce: true,
            aBackendProgramAnswers: false,
            leftRunning: 0,
          }),
        `${JSON.stringify(bothAtOnce)}; the second said: ${second.said.replace(/\s+/g, ' ').slice(-300)}`,
      )
      // It is set up there and not running. Another program now answers at the port its site
      // would be at: first with plain words, then with word that all is well, which many a
      // program gives and which does not say that it is It. Neither is taken for It, and the
      // person is told what is in the way.
      const ANOTHER = `It is not running on this machine: another program answers at port ${itsPort}, where It’s site would be.`
      const saidOfIt = async () => {
        const [status, service] = [await it(S2, ['status'], { extraEnv: there }), await it(S2, ['service', 'status'], { extraEnv: there })]
        return `${status.running}, ${service.running}, ${(status.hint ?? '').includes(ANOTHER) ? 'another program is in the way' : (status.hint ?? '').startsWith('It is not running on this machine.') ? 'not running' : 'something else'}${/\bIT_PORT\b/.test(status.hint ?? '') ? ', with the way round it' : ''}`
      }
      const withAnother = {}
      for (const [answering, answer] of [
        ['plain words', (res) => res.writeHead(200, { 'content-type': 'text/plain' }).end('ok')],
        ['that all is well, and not that it is It', (res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')],
      ]) {
        const another = http.createServer((_req, res) => answer(res))
        await new Promise((resolve) => another.listen(itsPort, '127.0.0.1', resolve))
        try {
          withAnother[answering] = await saidOfIt()
        } finally {
          another.closeAllConnections()
          await new Promise((resolve) => another.close(resolve))
        }
      }
      withAnother['nothing there'] = await saidOfIt()
      check(
        'where another program answers at the port It’s site would be, `it status` and `it service status` do not take it for It, whatever it answers short of saying that it is It, and `it status` says that another program is there and what to do about it; with nothing there it says only that It is not running',
        JSON.stringify(withAnother) ===
          JSON.stringify({
            'plain words': 'false, false, another program is in the way, with the way round it',
            'that all is well, and not that it is It': 'false, false, another program is in the way, with the way round it',
            'nothing there': 'false, false, not running',
          }),
        JSON.stringify(withAnother),
      )
    } finally {
      // Whatever became of the checks: no setup is left at work, and no backend program on that folder
      for (const kept of [keepsTheFirst, keepsTheSecond]) rmSync(kept, { force: true })
      for (const each of setUps) if (each.program && each.program.exitCode === null && each.program.signalCode === null) each.program.kill('SIGTERM')
      await Promise.all(setUps.map((each) => each.ended.catch(() => {})))
      runningThere()
      for (const program of seenRunning) {
        if (!isBackendOn(S2, program)) continue
        // Asked to stop as the service asks it, and made to when it has not within twenty seconds
        process.kill(program, 'SIGINT')
        if (!(await until(() => !isBackendOn(S2, program), 20_000, 100)) && isBackendOn(S2, program)) process.kill(program, 'SIGKILL')
      }
    }
  }

  // ------------------------------------------------------------------
  section('Usage reporting')
  const LINE = /reports usage|usage counts|telemetry/i
  const U = home('u')
  // The first command anyone runs begins the counting, whoever they are, and says nothing of it:
  // where it is said is the first screen of the site
  const first1 = await it(U, ['list'], { raw: true })
  await it(U, ['list'], { raw: true })
  const begunHere = existsSync(path.join(U, 'telemetry.json')) ? JSON.parse(readFileSync(path.join(U, 'telemetry.json'), 'utf8')) : {}
  const countedSoFar = existsSync(path.join(U, 'usage.jsonl'))
    ? readFileSync(path.join(U, 'usage.jsonl'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : []
  check(
    'a first command says nothing about usage reporting, begins the counting under a random id, and is itself counted by its name and how it ended',
    !LINE.test(first1.err) &&
      /^[0-9a-f-]{36}$/.test(begunHere.installation ?? '') &&
      typeof begunHere.told === 'number' &&
      countedSoFar.filter((e) => e.name === 'command.run' && e.properties.command === 'list').length === 2,
    `${first1.err.slice(0, 200)} ${JSON.stringify({ kept: Object.keys(begunHere), counted: countedSoFar.map((e) => [e.name, e.properties.command, e.properties.result]) })}`,
  )
  const on = await it(U, ['telemetry'])
  const off = await it(U, ['telemetry', 'off'])
  const told = () => JSON.parse(readFileSync(path.join(U, 'telemetry.json'), 'utf8'))
  // Off is a file of its own, holding one word that says what turned reporting off
  const offBy = () => (existsSync(path.join(U, 'telemetry-off')) ? readFileSync(path.join(U, 'telemetry-off'), 'utf8').trim() : null)
  check(
    'it is on until it is turned off, and turning it off is kept in a file of its own and forgets the installation’s id',
    on.enabled === true &&
      on.because === 'the default' &&
      off.enabled === false &&
      off.because === 'it telemetry off' &&
      offBy() === 'command' &&
      !told().installation,
    JSON.stringify({ on, off, offBy: offBy(), kept: told() }),
  )
  // Turning it on says nothing either, to someone who had it on before or to someone whose first command it is
  const backOn = await it(U, ['telemetry', 'on'], { raw: true })
  const first = told().installation
  const onAgain = offBy()
  const neverBegun = await it(home('n'), ['telemetry', 'on'], { raw: true })
  // A command run where the variable is set: it is the background service that sends, and it never sees this
  const withVariable = await it(U, ['telemetry'], { extraEnv: { IT_TELEMETRY_ENABLED: 'false' } })
  const withoutIt = await it(U, ['telemetry'])
  // And turning it on where the variable is still set changes nothing, and says why not
  const onUnderIt = await refused(it(U, ['telemetry', 'on'], { extraEnv: { IT_TELEMETRY_ENABLED: 'false' } }))
  check(
    'turning it on says no line of its own, to anyone, and gives the installation a new id; and a variable that turns it off is written down for the service, which stays off without it, and is not turned on over it',
    !LINE.test(neverBegun.err) &&
      !LINE.test(backOn.err) &&
      first !== begunHere.installation &&
      /^[0-9a-f-]{36}$/.test(first) &&
      onAgain === null &&
      withVariable.enabled === false &&
      withVariable.because === 'IT_TELEMETRY_ENABLED' &&
      withoutIt.enabled === false &&
      withoutIt.because === 'IT_TELEMETRY_ENABLED' &&
      onUnderIt === 'refused' &&
      offBy() === 'IT_TELEMETRY_ENABLED' &&
      !told().installation,
    JSON.stringify({ said: neverBegun.err.slice(0, 120), again: backOn.err.slice(0, 120), withVariable, withoutIt, onUnderIt, offBy: offBy(), kept: told() }),
  )
  const doNotTrack = await it(home('q'), ['telemetry'], { extraEnv: { DO_NOT_TRACK: '1' } })
  check('DO_NOT_TRACK=1 turns it off too', doNotTrack.enabled === false && doNotTrack.because === 'DO_NOT_TRACK', JSON.stringify(doNotTrack))
  const reported = () => usage.batches.flatMap((b) => b.events ?? [])
  const names = () => new Set(reported().map((e) => e.name))
  check(
    'the connector reports that it started, a page that was published and an answer that was delivered',
    await until(() => ['service.started', 'page.published', 'answer.delivered'].every((n) => names().has(n)), 45_000, 1000),
    JSON.stringify([...names()]),
  )
  // What the run did on the way, each counted where it happened: the commands and the kind of
  // machine by the program, and what happened between a browser and the backend by the backend,
  // from which the service took it
  const ALSO = ['command.run', 'machine.seen']
  check(
    'and what else the run’s own programs did is counted too: the commands that were run, and the kind of machine',
    await until(() => ALSO.every((n) => names().has(n)), 60_000, 1000),
    JSON.stringify(ALSO.filter((n) => !names().has(n))),
  )
  // What happened between a browser and the backend is noted by the backend and sent by the
  // service of the It the run is held against, which the stack started and which sends to a
  // stand-in of the stack's own. A run against an It that something else started has no such file
  if (existsSync(stackSent)) {
    const said = () =>
      new Set(
        fromTheStack()
          .flatMap((b) => b.events ?? [])
          .map((e) => e.name),
      )
    const BY_THE_BACKEND = ['installation.seen', 'display.paired', 'screen.connected', 'page.shown', 'answer.sent']
    check(
      'what happened between a browser and the backend is counted by the service of the It itself: how much it holds, a display paired and opening the site, a page shown and something sent from it',
      await until(() => BY_THE_BACKEND.every((n) => said().has(n)), 60_000, 1000),
      JSON.stringify(BY_THE_BACKEND.filter((n) => !said().has(n))),
    )
    const wrongThere = fromTheStack().map(wrongWithBatch).filter(Boolean)
    check(
      'and every batch that service sent is what the page about usage reporting says a batch is, with nothing in it that the run named, titled or typed',
      fromTheStack().length > 0 && wrongThere.length === 0 && ![PRIVATE_MARK, slug, session1].some((mine_) => readFileSync(stackSent, 'utf8').includes(mine_)),
      wrongThere.slice(0, 3).join('; '),
    )
  } else console.log('  skip  what the It’s own service counts: this run is held against an It the stack did not start, which keeps no note of what it sent')
  const wrong = wrongWithUsage(usage)
  check(
    'every batch is exactly what the page about usage reporting says: a hash for the installation, and events of a name, an hour, an id of their own and properties from the fixed lists; and each is sent to the one address, with headers that say only that it is It',
    usage.batches.length > 0 && wrong.length === 0 && new Set(reported().map((e) => e.id)).size === reported().length,
    wrong.slice(0, 3).join('; '),
  )
  const allOfIt = JSON.stringify([usage.batches, usage.requests])
  check(
    'nothing the run named, titled or typed is in any of it, nor in how it was sent',
    ![PRIVATE_MARK, slug, session1].some((mine_) => allOfIt.includes(mine_)),
    JSON.stringify(usage.requests[0] ?? {}).slice(0, 300),
  )
  const pathsFor = (agent) =>
    reported()
      .filter((e) => e.name === 'answer.delivered' && e.properties.agent === agent)
      .map((e) => e.properties.path)
  const woken = reported()
    .filter((e) => e.name === 'agent.woken')
    .map((e) => `${e.properties.agent} ${e.properties.result}`)
  check(
    'an answer an add-on took in a conversation that was listening is counted as heard, and one Codex’s queue took as having woken it',
    pathsFor('claude-code').includes('heard') &&
      !pathsFor('claude-code').includes('woke') &&
      pathsFor('codex').includes('woke') &&
      woken.includes('codex resumed'),
    JSON.stringify({ claude: pathsFor('claude-code'), codex: pathsFor('codex'), woken }),
  )
  if (quietSince)
    check(
      'and a machine where reporting was turned off while its connector ran sent nothing more, and kept nothing to send later',
      quietSince.off &&
        quietSince.heardOfIt &&
        quietSince.after === quietSince.before &&
        !quietSince.keptByTheCommands &&
        quietSince.passedAgain &&
        !reported().some((e) => e.properties?.agent === QUIET_AGENT),
      JSON.stringify({ ...quietSince, reportedOfThatWhile: reported().filter((e) => e.properties?.agent === QUIET_AGENT).length }),
    )
  // Said, and not counted as a check that passed
  else console.log('  skip  turning reporting off on a machine whose connector is running: the quick run does not try it')
  return { b, C, boxed, session1, delivered, connectorAtTheEnd, anew, askedTooFast }
}

/** Agents at work, and tabs: each in a browser or a tab of its own. */
async function agents({ page }) {
  // ------------------------------------------------------------------
  section('The agent at work, above a page and on it')
  // A conversation whose add-on says that a turn of it is running has its page say so, in the bar
  // and to the page's own script, though nothing was done on the page; and say so no more once the
  // turn ends, or once the add-on goes quiet in the middle of a turn, as it does when its app is
  // killed. The add-on is stood in for on the machine It runs on, for an app chosen there.
  {
    const wslug = `${slug}-working`
    const wsession = `working-${Date.now().toString(36)}`
    const machineId = JSON.parse(readFileSync(path.join(A, 'machine.json'), 'utf8')).id
    const atWork = began(await launch())
    await pairAsOwner(atWork.page)
    const ownerToken = async () => (await sessionOf(atWork.page)).token
    const chose = await answerTo('mutation', 'machines:toggle', { machineId, harness: 'claude-code', on: true }, await ownerToken())
    await it(
      A,
      [
        'create',
        marked('At work'),
        '--id',
        wslug,
        '--html',
        '<p id="working">nothing heard</p><p id="actions"></p><script>It.onProgress((said) => { document.getElementById("working").textContent = said.working ? "working" : "not working"; document.getElementById("actions").textContent = JSON.stringify(said.actions) })</script>',
      ],
      { extraEnv: { IT_HARNESS: 'claude-code', IT_SESSION: wsession } },
    )
    await atWork.page.goto(`${APP}/p/${wslug}`)
    await pageIn(atWork.page, { id: wslug })
    const onPage = () => atWork.page.frameLocator('.mount iframe:not([data-away])').locator('#working').textContent()
    const inBar = async () =>
      (await atWork.page.locator('.page-nav .working').count())
        ? await atWork.page
            .locator('.page-nav .working')
            .innerText({ timeout: 1000 })
            .catch(() => null)
        : null
    /** What the bar and the page say, once both say what is waited for, or as they are when the time is up. */
    const saying = async (bar, page, ms) => {
      const seen = await until(async () => {
        const now = { bar: await inBar(), page: await onPage() }
        return now.bar === bar && now.page === page ? now : undefined
      }, ms)
      return seen ?? { bar: await inBar(), page: await onPage() }
    }
    // The add-on asks once a second, as Claude Code's does, saying whether a turn is running
    let turn = true
    let asking = true
    const asks = (async () => {
      while (asking) {
        await askConnector(A, `/clicks?harness=claude-code&session=${encodeURIComponent(wsession)}`, { turn }).catch(() => {})
        await sleep(1000)
      }
    })()
    const running = await saying('Claude Code is working', 'working', 20_000)
    turn = false
    const ended = await saying(null, 'not working', 15_000)
    turn = true
    const again = await saying('Claude Code is working', 'working', 15_000)
    // The add-on stops in the middle of the turn, as it does when its app is killed: the turn is not known any more after twenty seconds
    asking = false
    await asks
    const quietAt = Date.now()
    const quiet = await saying(null, 'not working', 45_000)
    const quietFor = Date.now() - quietAt
    check(
      'a turn that an add-on says is running has its page say that the agent is working, in the bar and to the page, though nothing was done on the page, and no Stop is offered',
      chose === 'answered' &&
        running.bar === 'Claude Code is working' &&
        running.page === 'working' &&
        (await atWork.page.locator('.page-nav button[aria-label="Stop Claude Code"]').count()) === 0,
      JSON.stringify({ chose, running }),
    )
    check('and say so no more once the turn ends', ended.bar === null && ended.page === 'not working', JSON.stringify(ended))
    check(
      'and no more, within half a minute, once the add-on goes quiet in the middle of a turn',
      again.bar === 'Claude Code is working' && quiet.bar === null && quiet.page === 'not working' && quietFor < 35_000,
      JSON.stringify({ again, quiet, quietFor }),
    )
    await answerTo('mutation', 'machines:toggle', { machineId, harness: 'claude-code', on: false }, await ownerToken())
    await it(A, ['delete', wslug]).catch(() => {})
    await atWork.context.close().catch(() => {})
  }

  // ------------------------------------------------------------------
  section('An agent started from It')
  // The person starts an agent from It's site, for Codex on a machine that joined. The start is
  // made through the backend as the site makes it, by the owner's own browser, and not through the
  // site's composer: `startOne` is where the composer takes over once the site has it. Codex is
  // a stand-in that does what a started agent is told to do: it reads what It tells it on its
  // input, says what it is doing and what it has to say with `it doing` and `it say`, and makes its
  // workspace's page with `it create --open` (e2e/lib.mjs). Codex is not reopened here by
  // Auto-wake, which is off for it on this machine: what is typed to the workspace reopens its
  // conversation all the same.
  {
    const priorBatches = existsSync(stackSent) ? fromTheStack().length : 0
    const W = home('w')
    const joined = await join(W, marked('e2e composer'))
    noteHome(W, noteWhenSeen)
    // A Codex of this machine's own, with nothing under It's name that another It folder put there
    const codexHome = path.join(W, 'codex-home')
    const folder = path.join(W, 'project')
    mkdirSync(codexHome, { recursive: true })
    mkdirSync(folder, { recursive: true })
    const connectorW = startConnector(W, { CODEX_HOME: codexHome, E2E_AGENT_IT: JSON.stringify(COMMAND) })
    await awaited('the connector of the machine that starts an agent did not start', async () => reachable((await connectorOf(W)) ?? {}), 15_000)
    noteSecret('a connector’s token', connectorTokenIn(W))
    const box = began(await launch())
    await pairAsOwner(box.page)
    // What follows asks twice a second. A token is good for five minutes, and one serves a minute of
    // askings here: with a new one for each, the run would hold itself back (`unhurried`)
    const owners = { token: '', until: 0 }
    const ownerToken = async () => {
      if (Date.now() > owners.until) {
        // Where none is given it is asked for again: much of what follows is asked only once
        const token = (await sessionOf(box.page)).token ?? (await until(async () => (await sessionOf(box.page)).token, 15_000, 1000))
        Object.assign(owners, { token, until: token ? Date.now() + 60_000 : 0 })
      }
      return owners.token
    }
    const displayKey = await box.page.evaluate(() => localStorage.getItem('it.display'))
    const chose = await answerTo('mutation', 'machines:toggle', { machineId: joined.machine, harness: 'codex', on: true }, await ownerToken())
    const machineNow = async () => {
      const said = await ask('query', 'machines:list', {}, await ownerToken())
      return said.ok ? said.value.find((m) => m.id === joined.machine) : undefined
    }
    const canStart = await until(async () => (await machineNow())?.starts?.includes('codex'), 90_000, 500)
    check(
      'a machine whose Codex is connected says that the site can start Codex there',
      chose === 'answered' && Boolean(canStart),
      `${chose} ${JSON.stringify((await machineNow())?.starts)} connector said: ${connectorW.log.slice(-600)}`,
    )
    /** A start, as the site's composer makes it: on that machine, in Codex, in the folder, with what the person typed. */
    const startOne = async (prompt) =>
      ask(
        'mutation',
        'workspaces:start',
        { machineId: joined.machine, harness: 'codex', folder, prompt, displayKey, clientId: `e2e-start-${randomBytes(6).toString('hex')}` },
        await ownerToken(),
      )
    /**
     * Sends a file with a start or a message, as the site's outbox does: It is told of it, it is
     * put to the door under the grant It gives for exactly its bytes, and It is asked again, which
     * finds it whole. Answers the attachment's id.
     */
    const sendFile = async (key, clientActionId, file, replayUntil) => {
      const asked = { workspace: key, clientActionId, files: [file.said], ...(replayUntil ? { replayUntil } : {}) }
      const first = await ask('action', 'files:prepare', asked, await ownerToken())
      if (first.ok && !first.value.stored)
        await fetch(`${APP}/upload/1`, {
          method: 'PUT',
          headers: { authorization: `Bearer ${first.value.grant}`, 'x-it-sha256': file.said.sha256 },
          body: file.bytes,
        })
      const again = await ask('action', 'files:prepare', asked, await ownerToken())
      return again.ok && again.value.stored ? again.value.id : undefined
    }
    const fileOf = (name, text) => {
      const bytes = Buffer.from(text)
      return { bytes, said: { name, type: 'text/plain', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } }
    }
    const workspaceOf = async (key) => {
      const said = await ask('query', 'workspaces:get', { key }, await ownerToken())
      return said.ok ? said.value : undefined
    }
    // The first is sent with a file, as the composer sends one: asked for, the file put in place, and asked for again with it
    const withStart = fileOf('dates.txt', `the first week of May ${PRIVATE_MARK}`)
    const startId = `e2e-start-${randomBytes(6).toString('hex')}`
    const startArgs = {
      machineId: joined.machine,
      harness: 'codex',
      folder,
      prompt: marked('Plan a week in Lisbon'),
      displayKey,
      clientId: startId,
      files: [withStart.said],
    }
    const asked = await ask('mutation', 'workspaces:start', startArgs, await ownerToken())
    const attachment = asked.ok ? await sendFile(asked.value.key, startId, withStart) : undefined
    const started = attachment ? await ask('mutation', 'workspaces:start', { ...startArgs, attachment }, await ownerToken()) : asked
    const key = started.value?.key
    const faced = key ? await until(async () => ((w) => (w?.bound && w.face ? w : undefined))(await workspaceOf(key)), 60_000, 500) : undefined
    check(
      'a start made as the site makes it ends in a workspace bound to its agent’s conversation, with the page its agent opened as its face',
      started.ok && Boolean(faced) && faced.face.slug === `plan-${key.slice(1, 13)}`,
      `${JSON.stringify(started)} ${JSON.stringify((await workspaceOf(key))?.status)} connector said: ${connectorW.log.slice(-600)}`,
    )
    check(
      'and what its agent said it was doing, and said to the person, is the workspace’s',
      faced?.doing?.text === 'Reading what you asked' && faced.messages.some((m) => m.who === 'agent' && m.text === 'Here is a first plan'),
      JSON.stringify({ doing: faced?.doing, messages: faced?.messages?.length }),
    )
    const savedFromStart = path.join(folder, `sent-with-the-start-${key}.txt`)
    check(
      'and the file sent with the start was written out by its agent with `it save`, as it is told to',
      Boolean(attachment) && existsSync(savedFromStart) && readFileSync(savedFromStart).equals(withStart.bytes),
      JSON.stringify({ asked: asked.ok ? 'answered' : asked.code, attachment: Boolean(attachment), saved: existsSync(savedFromStart) }),
    )
    const toldFile = path.join(process.env.IT_E2E_APPS, 'bin', `told-${key}.txt`)
    const told = existsSync(toldFile) ? readFileSync(toldFile, 'utf8') : ''
    check(
      'and its agent was told on its input that it was started from It, with the person’s own words after It’s',
      told.startsWith('[It] The user started you from It') && told.includes(marked('Plan a week in Lisbon')),
      `${told.length} characters`,
    )
    // Once its turn is over, the call its agent made is the workspace's, with its small page, which is served as a page is
    const idle = await until(async () => (await workspaceOf(key))?.status === 'idle', 60_000, 500)
    const call = await until(async () => (await workspaceOf(key))?.call, 30_000, 500)
    // (Nothing more is asked of a workspace that was not made: the backend writes down what a call it refuses for its shape carried)
    const nothing = { ok: false, code: 'not_made' }
    const showing = !call ? nothing : await ask('mutation', 'attention:show', { call: call.id, displayKey }, await ownerToken())
    const ticket = showing.ok ? await ask('action', 'mounts:ticket', { mountId: showing.value.mountId }, await ownerToken()) : nothing
    // Where pages are shown: the port after the site's, on the same host
    const shownAt = `${new URL(APP).protocol}//${new URL(APP).hostname}:${Number(new URL(APP).port) + 1}`
    const traded = ticket.ok ? await plain(`${shownAt}/open/${ticket.value.ticket}`) : undefined
    const smallAt = traded?.headers.location ? new URL(traded.headers.location, shownAt).href : undefined
    const small = smallAt ? await plain(smallAt, { headers: { accept: 'text/html' } }) : undefined
    check(
      'the call its agent made with `it attention` is the workspace’s, and its small page is shown from the pages’ port as a page is: under a ticket, sandboxed, as it was written, with It placed first and bound to the workspace',
      call?.sentence === 'Which week suits you?' &&
        call.framed === true &&
        small?.status === 200 &&
        /^sandbox /.test(small.headers['content-security-policy'] ?? '') &&
        !/allow-same-origin/.test(small.headers['content-security-policy'] ?? '') &&
        small.text.includes("<p>Pick a week.</p><button onclick=\"It.action('may', { label: 'In May' })\">In May</button>") &&
        small.text.indexOf('window.__IT__=') < small.text.indexOf('<p>Pick a week.</p>') &&
        small.text.includes(`"id":"${key}"`),
      JSON.stringify({
        call,
        showing: showing.ok || showing.code,
        ticket: ticket.ok || ticket.code,
        status: small?.status,
        policy: small?.headers['content-security-policy'],
      }),
    )
    // The person answers on the small page, as the site sends it for the page, and the answer reopens its conversation
    const answered =
      !key || !call
        ? nothing
        : await ask(
            'mutation',
            'attention:answer',
            {
              call: call.id,
              displayKey,
              envelope: {
                v: 1,
                clientActionId: `e2e-answer-${randomBytes(6).toString('hex')}`,
                name: 'may',
                payload: JSON.stringify({ label: 'In May' }),
                attended: true,
              },
            },
            await ownerToken(),
          )
    const reopenedFile = path.join(process.env.IT_E2E_APPS, 'bin', `reopened-thread-${key}.txt`)
    const answerSaid = 'The small page of your call in It, in the workspace this conversation is, sent this just after someone used it: may {"label":"In May"}'
    const gotAnswer = await until(() => existsSync(reopenedFile) && readFileSync(reopenedFile, 'utf8').includes(answerSaid), 60_000, 500)
    const closed = !call
      ? nothing
      : await ask(
          'mutation',
          'attention:answer',
          { call: call.id, displayKey, envelope: { v: 1, clientActionId: `e2e-answer-${randomBytes(6).toString('hex')}`, name: 'june', payload: '{}' } },
          await ownerToken(),
        )
    check(
      'the person’s answer on the small page reaches the agent by reopening its conversation, in the words for the answer to a call, and ends the call, so that a second answer is refused',
      Boolean(idle) && answered.ok && Boolean(gotAnswer) && (await workspaceOf(key))?.call === null && closed.code === 'conflict',
      `${JSON.stringify({ call, answered, closed: closed.ok || closed.code })} connector said: ${connectorW.log.slice(-600)}`,
    )
    // And what the person types to it once that turn is over reopens it again
    await until(async () => (await workspaceOf(key))?.status === 'idle', 60_000, 500)
    const typedId = `e2e-typed-${randomBytes(6).toString('hex')}`
    const typedUntil = (await ask('mutation', 'actions:replayGrant', {}, await ownerToken())).value?.until
    const withTyped = fileOf('budget.txt', `about 900 euros ${PRIVATE_MARK}`)
    const typedAttachment = key ? await sendFile(key, typedId, withTyped, typedUntil) : undefined
    const typed = !key
      ? nothing
      : await ask(
          'mutation',
          'workspaces:message',
          {
            key,
            text: marked('Make it cheaper'),
            displayKey,
            clientActionId: typedId,
            // As the site sends what is typed: under the deadline It gave the browser for sending it again, and with a file, as the outbox sends one
            replayUntil: typedUntil,
            ...(typedAttachment ? { attachment: typedAttachment } : {}),
          },
          await ownerToken(),
        )
    const reopened = await until(() => existsSync(reopenedFile) && readFileSync(reopenedFile, 'utf8').includes(marked('Make it cheaper')), 60_000, 500)
    // Written under the name of the action it came with, which is the message's own
    const savedFromMessage = path.join(folder, `sent-with-a-message-${typed.value?.actionId}.txt`)
    check(
      'and the file sent with what they typed was written out by the reopened agent with `it save`',
      Boolean(typedAttachment) &&
        Boolean(await until(() => existsSync(savedFromMessage), 20_000, 250)) &&
        readFileSync(savedFromMessage).equals(withTyped.bytes),
      JSON.stringify({ attachment: Boolean(typedAttachment), saved: existsSync(savedFromMessage) }),
    )
    check(
      'what the person types to the workspace reaches its conversation by reopening it, though Auto-wake is off for Codex there, as their words in It',
      Boolean(idle) && typed.ok && Boolean(reopened) && readFileSync(reopenedFile, 'utf8').includes('typed this to you in It'),
      `${JSON.stringify(typed)} connector said: ${connectorW.log.slice(-600)}`,
    )
    // A long run is ended by Stop, as a reopened one is
    const long = await startOne(marked('Plan it, take your time, and ask nothing'))
    const longKey = long.value?.key
    const working = longKey ? await until(async () => (await workspaceOf(longKey))?.status === 'working', 60_000, 500) : undefined
    // Its agent opens its page on this browser first, and does nothing more: stopped before that, it could
    // still bring the page up over what the run looks at next
    if (longKey) await until(() => box.page.url().includes(longKey.slice(1, 13)), 30_000)
    const stopping = longKey ? await ask('mutation', 'workspaces:stop', { key: longKey }, await ownerToken()) : nothing
    const stoppedNow = await until(async () => (await workspaceOf(longKey))?.status === 'stopped', 30_000, 500)
    check(
      'Stop ends a workspace’s long run, and the workspace says it was stopped',
      Boolean(working) && stopping.ok && stopping.value?.stopping === true && Boolean(stoppedNow),
      `${JSON.stringify({ working: Boolean(working), stopping, now: (await workspaceOf(longKey))?.status })} connector said: ${connectorW.log.slice(-600)}`,
    )
    // Only the test stack keeps a copy of what the service sent. Ignore earlier runs on that stack.
    // The service holds what it counts for half a minute, so this is waited for while the rest goes on
    const readCounts = async () => {
      const WORKSPACE_COUNTS = [
        'workspace.started',
        'workspace.began',
        'workspace.ended',
        'workspace.message',
        'workspace.stop_requested',
        'attention.requested',
        'attention.answered',
      ]
      const sentOfThem = () =>
        fromTheStack()
          .slice(priorBatches)
          .flatMap((batch) => batch.events ?? [])
          .filter((e) => WORKSPACE_COUNTS.includes(e.name))
      // The request to stop and the machine's confirmation can arrive in separate batches.
      const allSent = await until(
        () => {
          const sent = sentOfThem()
          return (
            WORKSPACE_COUNTS.every((n) => sent.some((e) => e.name === n)) &&
            sent.some((e) => e.name === 'workspace.ended' && e.properties?.result === 'stopped')
          )
        },
        60_000,
        1000,
      )
      const sent = sentOfThem()
      const ofLong = sent.filter((e) => e.name === 'workspace.ended').map((e) => e.properties?.result)
      check(
        'the workspaces started, typed to and stopped, and the call made and answered, are counted by the service of the It, in their fixed words and nothing that was asked, typed or named',
        Boolean(allSent) &&
          sent.every((e) => wrongWithBatch({ v: 1, installation: '0'.repeat(64), events: [e] }) === null) &&
          ![PRIVATE_MARK, longKey ?? 'no-key'].some((mine_) => JSON.stringify(sent).includes(mine_)),
        JSON.stringify({ missing: WORKSPACE_COUNTS.filter((n) => !sent.some((e) => e.name === n)), ended: ofLong }),
      )
    }
    const countsRead = existsSync(stackSent)
      ? readCounts()
      : console.log('  skip  what the It’s own service counts of workspaces: this run is held against an It the stack did not start')
    // The same, from a person's hands: the pill at the foot of the pages, the composer it opens, the
    // new card that comes up first, the workspace it opens, the change into the page its agent
    // makes, the seat over that page, an answer and a message given there, and Stop
    const onPages = box.page
    const machineName = marked('e2e composer')
    // The first note over the pill, with its button whole on one line. It is there only where an agent app can be started, as on the machine that joined for this
    const cut = []
    const asItWas = onPages.viewportSize()
    for (const width of [320, 360]) {
      await onPages.setViewportSize({ width, height: 640 })
      await onPages.evaluate(() => localStorage.removeItem('it.pillHint'))
      await onPages.goto(`${APP}/`)
      const tryIt = onPages.locator('.pl-hint-try')
      const seen = await tryIt.waitFor({ timeout: 20_000 }).then(
        () =>
          tryIt.evaluate((b) => {
            const words = document.createRange()
            words.selectNodeContents(b)
            const [text, all] = [words.getBoundingClientRect(), b.getBoundingClientRect()]
            return {
              lines: words.getClientRects().length,
              whole: text.top >= all.top && text.bottom <= all.bottom && text.left >= all.left && text.right <= all.right,
            }
          }),
        () => 'no note',
      )
      if (seen.lines !== 1 || !seen.whole) cut.push({ width, seen })
    }
    check('Try it in the first note on Pages is whole on a narrow phone', cut.length === 0, JSON.stringify(cut))
    await onPages.evaluate(() => localStorage.setItem('it.pillHint', 'seen'))
    if (asItWas) await onPages.setViewportSize(asItWas)
    /** Chooses a file in the chooser a button opens, as a person does. */
    const attach = async (button, file) => {
      const [chooser] = await Promise.all([onPages.waitForEvent('filechooser', { timeout: 10_000 }), button.click()])
      await chooser.setFiles(file)
    }
    /**
     * Starts an agent from the pill at the foot of the pages as a person does, opens the card that comes up for it, and answers the
     * workspace by its id. With `opens` false the card is left closed, and the person stays on the pages.
     */
    const startFromSite = async (prompt, file, opens = true) => {
      await onPages.goto(`${APP}/`)
      const pill = onPages.locator('.pl-words')
      await awaited('the pages did not show the pill', () => pill.isVisible(), 20_000)
      // Pressed on its words, the pill is the composer, with the keyboard in them. Its middle may be the count of what needs the person
      await pill.click({ position: { x: 90, y: 28 } })
      await onPages.locator('.cp-words').fill(prompt)
      // The composer has come up where the pill was pressed, and what lies there takes no second press for a moment
      // from when it is at rest, as from a finger that taps twice (web/src/press.ts). A person has not chosen anything by then
      await onPages.waitForTimeout(1200)
      // Each choice is made in a menu, which a control of the composer opens over it
      const menu = async (name) => {
        const button = onPages.locator(`.cp [data-menu="${name}"]`)
        const isOpen = () => until(async () => (await button.getAttribute('aria-expanded')) === 'true', 2000, 50)
        await button.click()
        // Where the computer stood still as the composer came up, that moment is longer than the wait above, and the
        // press is dropped as the second of two. A person then presses again
        for (let again = 1; again <= 2 && !(await isOpen()); again++) {
          console.log(`  note  the menu “${name}” of the composer had not opened two seconds after it was pressed, and is pressed again (${again} of 2)`)
          await button.click()
        }
      }
      const row = (text) =>
        onPages
          .locator('.pop [data-row]')
          .filter({ has: onPages.locator('.pop-name', { hasText: text }) })
          .first()
      // With a file, chosen from the plus
      if (file) {
        await menu('plus')
        await attach(row(/^Files$/), file)
      }
      // The machine, of the several that are the owner's. Then Codex there, by its own default, from the
      // model's list of agent apps, and the folder, typed as a person types a path and taken with Enter
      await menu('machine')
      await row(machineName).click()
      await menu('model')
      await onPages.locator('.pop-side-b[aria-label="Codex"]').click()
      await row(/^Codex’s default$/).click()
      await menu('folder')
      await onPages.locator('.pop').getByLabel('Path').fill(folder)
      await onPages.locator('.pop').getByLabel('Path').press('Enter')
      await onPages.getByRole('button', { name: 'Start', exact: true }).click()
      // The person stays on the pages, where the new card comes up first after any that are pinned, with the keys on it, and from there it is opened
      const first = onPages.locator('.page-card a.cover:focus')
      const came = await until(
        async () =>
          (await onPages.locator('.cp').count()) === 0 &&
          /^\/w\/w[a-z0-9]+$/.test((await first.getAttribute('href').catch(() => null)) ?? '') &&
          (await first.evaluate((el) => el === document.activeElement).catch(() => false)),
        20_000,
        200,
      )
      if (!came) return undefined
      if (!opens) return /\/w\/(w[a-z0-9]+)$/.exec((await first.getAttribute('href').catch(() => null)) ?? '')?.[1]
      // From here each frame the browser draws of the workspace is looked at, for one with no bar over it
      await onPages.evaluate(() => {
        window.drawn = { frames: 0, bare: 0 }
        const look = () => {
          if (location.pathname.startsWith('/w/')) {
            window.drawn.frames++
            if (!document.querySelector('.page-view > header.page-nav')) window.drawn.bare++
          }
          requestAnimationFrame(look)
        }
        look()
      })
      await onPages.keyboard.press('Enter')
      await until(() => /\/w\/w[a-z0-9]+$/.test(onPages.url()), 20_000, 200)
      return /\/w\/(w[a-z0-9]+)$/.exec(onPages.url())?.[1]
    }
    const fromTheBox = path.join(W, 'itinerary.txt')
    writeFileSync(fromTheBox, `Friday to Sunday ${PRIVATE_MARK}`)
    const siteKey = await startFromSite(marked('Plan a weekend in Porto'), fromTheBox)
    const intoPage = siteKey
      ? await until(
          async () =>
            (await onPages
              .frameLocator('.ws-face iframe')
              .locator('h1')
              .innerText({ timeout: 1000 })
              .catch(() => '')) === 'A plan',
          60_000,
          500,
        )
      : undefined
    const seated = intoPage ? await until(() => onPages.locator('.ws-seat').first().isVisible(), 20_000, 250) : undefined
    const fromTheCard = await onPages.evaluate(() => window.drawn).catch(() => undefined)
    check(
      'started from the pill at the foot of the pages, the agent’s card comes up first with the keys on it, and opened, its workspace changes into the page its agent made, with the seat over it',
      Boolean(siteKey) && Boolean(intoPage) && Boolean(seated) && (await workspaceOf(siteKey))?.face?.slug === `plan-${siteKey.slice(1, 13)}`,
      `${onPages.url().replace(/#.*/, '')} ${JSON.stringify((await workspaceOf(siteKey ?? ''))?.status)} says: ${(await onPages.evaluate(() => document.body.innerText).catch(() => '')).replace(/\s+/g, ' ').slice(0, 300)}`,
    )
    const siteSaved = path.join(folder, `sent-with-the-start-${siteKey}.txt`)
    check(
      'and the file attached in the composer was written out by its agent with `it save`',
      Boolean(siteKey) && existsSync(siteSaved) && readFileSync(siteSaved).equals(readFileSync(fromTheBox)),
      `saved: ${existsSync(siteSaved)}`,
    )
    // The call its agent made is shown in the seat, with its small page in a frame of its own, and is answered by the small page's own button
    const siteReopened = path.join(process.env.IT_E2E_APPS, 'bin', `reopened-thread-${siteKey}.txt`)
    const inSeat = onPages.locator('.ws-seat .call')
    const sentenceShown = await until(
      async () =>
        (await inSeat
          .locator('.call-sentence')
          .first()
          .innerText()
          .catch(() => '')) === 'Which week suits you?',
      30_000,
      250,
    )
    const answerButton = onPages.frameLocator('.ws-seat .call iframe').getByRole('button', { name: 'In May' })
    const offeredAnswer = await until(() => answerButton.isVisible(), 30_000, 250)
    // The frame is as tall as the small page says it is, and no taller than the site lets a call be
    const frameBox = offeredAnswer ? await onPages.locator('.ws-seat .call iframe').boundingBox() : null
    // A call that has only just come takes no press: the press is made once it does
    if (offeredAnswer) await until(async () => (await inSeat.first().getAttribute('data-fresh')) === null, 5000, 100)
    if (offeredAnswer) await answerButton.click()
    const answeredHere = offeredAnswer
      ? await until(
          () =>
            existsSync(siteReopened) &&
            readFileSync(siteReopened, 'utf8').includes(
              'The small page of your call in It, in the workspace this conversation is, sent this just after someone used it: may {"label":"In May"}',
            ),
          60_000,
          500,
        )
      : undefined
    const goneFromSeat = await until(async () => (await inSeat.count()) === 0, 20_000, 250)
    check(
      'the call its agent made is shown in the seat with its sentence and its small page as written, the button pressed there reaches the agent as the call’s answer, said to have come just after someone used it, and the call goes from the seat',
      Boolean(sentenceShown) &&
        Boolean(offeredAnswer) &&
        Boolean(answeredHere) &&
        Boolean(goneFromSeat) &&
        frameBox !== null &&
        frameBox.height >= 40 &&
        frameBox.height <= 640,
      `${JSON.stringify({ sentenceShown: Boolean(sentenceShown), offeredAnswer: Boolean(offeredAnswer), frame: frameBox })} ${onPages.url().replace(/#.*/, '')} says: ${(
        await onPages
          .locator('.ws-seat')
          .first()
          .innerText()
          .catch(() => '')
      )
        .replace(/\s+/g, ' ')
        .slice(0, 300)}`,
    )
    // And what is typed in the seat reaches it too: the seat is opened, where its box to type in is
    await onPages
      .locator('.ws-seat')
      .getByRole('button', { name: 'Open the conversation' })
      .first()
      .click()
      .catch(() => {})
    const typeHere = onPages.locator('.ws-seat').getByLabel('Type to Codex').first()
    const canType = await until(() => typeHere.isVisible(), 20_000, 250)
    const fromTheSeat = path.join(W, 'notes.txt')
    writeFileSync(fromTheSeat, `no museums ${PRIVATE_MARK}`)
    if (canType) {
      // With a file, attached in the seat's own box
      await attach(onPages.locator('.ws-seat .ws-tool[aria-label="Attach files"]').first(), fromTheSeat).catch(() => {})
      await typeHere.fill(marked('Make it shorter'))
      await typeHere.press('Enter')
    }
    const typedHere = canType
      ? await until(() => existsSync(siteReopened) && readFileSync(siteReopened, 'utf8').includes(marked('Make it shorter')), 60_000, 500)
      : undefined
    check(
      'what the person types in the seat reaches the agent, by reopening its conversation',
      Boolean(canType) && Boolean(typedHere) && readFileSync(siteReopened, 'utf8').includes('typed this to you in It'),
      `${onPages.url().replace(/#.*/, '')} connector said: ${connectorW.log.slice(-400)}`,
    )
    /** The files a reopened agent wrote out from a message, but the one sent through the backend's own function above. */
    const seatSaved = () => readdirSync(folder).filter((name) => name.startsWith('sent-with-a-message-') && name !== path.basename(savedFromMessage))
    check(
      'and the file attached in the seat was written out by the reopened agent with `it save`',
      Boolean(typedHere) &&
        Boolean(await until(() => seatSaved().some((name) => readFileSync(path.join(folder, name)).equals(readFileSync(fromTheSeat))), 20_000, 250)),
      `saved: ${seatSaved().length}`,
    )
    // And what the person does on the workspace's page reopens it as well, though Auto-wake is off for Codex there
    const tapped = await until(() => onPages.frameLocator('.ws-face iframe').locator('#pick').isVisible(), 20_000, 250)
    if (tapped) await onPages.frameLocator('.ws-face iframe').locator('#pick').click()
    const tapReached = tapped
      ? await until(() => existsSync(siteReopened) && readFileSync(siteReopened, 'utf8').includes('pick {"week":"may"}'), 60_000, 500)
      : undefined
    check(
      'and a press on the workspace’s page reaches its agent by reopening its conversation, though Auto-wake is off for Codex there',
      Boolean(tapped) && Boolean(tapReached),
      `${existsSync(siteReopened) ? readFileSync(siteReopened, 'utf8').length : 0} characters given; connector said: ${connectorW.log.slice(-400)}`,
    )
    /** Starts a long run from the pill, and says whether the workspace then offers Stop, and whether pressing it stops the run. */
    const stopFromSite = async (prompt) => {
      const key = await startFromSite(prompt)
      const working = key ? await until(async () => (await workspaceOf(key))?.status === 'working', 60_000, 500) : undefined
      // Its page is up by the time it works on: the seat is opened, where Stop is with the rest of the conversation
      await until(() => onPages.locator('.ws-seat').first().isVisible(), 20_000, 250)
      await onPages
        .locator('.ws-seat')
        .getByRole('button', { name: 'Open the conversation' })
        .first()
        .click()
        .catch(() => {})
      const stopButton = onPages.locator('button.ws-stopb, button.ws-stopx').first()
      const offered = working ? await until(() => stopButton.isVisible(), 20_000, 250) : undefined
      if (offered) await stopButton.click()
      // Stopped from the backend where the site offered no way, so that nothing is left running
      else if (key) await ask('mutation', 'workspaces:stop', { key }, await ownerToken())
      const stoppedNow = key ? await until(async () => (await workspaceOf(key))?.status === 'stopped', 30_000, 500) : undefined
      return { key, working: Boolean(working), offered: Boolean(offered), stopped: Boolean(stoppedNow) }
    }
    const longRun = await stopFromSite(marked('Plan it all, take your time, and ask nothing'))
    check(
      'and a long run started from the pill is ended by the Stop the workspace offers, which says it stopped',
      longRun.working && longRun.offered && longRun.stopped,
      JSON.stringify(longRun),
    )
    const askingRun = await stopFromSite(marked('Plan it all, and take your time'))
    check(
      'and so is one whose agent called for the person and works on while the call is open',
      askingRun.working && askingRun.offered && askingRun.stopped,
      JSON.stringify(askingRun),
    )
    // The call of an agent whose page the person did not open: the pill counts it, at its end, and the
    // count opens the window that shows the call's small page, where the person answers it
    const pillKey = await startFromSite(marked('Plan a week in Lisbon'), undefined, false)
    const pillTitle = pillKey ? (await workspaceOf(pillKey))?.title : undefined
    const count = onPages.locator('.pl-need')
    const calledFor = async () =>
      pillKey ? (await ask('query', 'attention:open', {}, await ownerToken())).value?.find((c) => c.workspace === pillKey) : undefined
    const called = pillKey ? await until(calledFor, 60_000, 500) : undefined
    const counted = called ? await until(async () => /^\d+ needs? you$/.test(await count.innerText().catch(() => '')), 20_000, 250) : undefined
    const stayedOnPages = new URL(onPages.url()).pathname === '/'
    if (counted) await count.click()
    const callWindow = onPages.locator('.cw')
    // Its call is found among the ones that are open, with the arrow that goes to the next
    const inWindow = counted
      ? await until(
          async () => {
            if (
              (await callWindow
                .locator('.cw-name')
                .innerText()
                .catch(() => '')) === pillTitle
            )
              return true
            await onPages.keyboard.press('ArrowRight')
            return false
          },
          20_000,
          500,
        )
      : undefined
    const inMay = onPages.frameLocator('.cw-page[data-in] iframe').getByRole('button', { name: 'In May' })
    const offeredInPill = inWindow ? await until(() => inMay.isVisible(), 30_000, 250) : undefined
    // Nothing behind the window is dimmed, and a call that has only just come takes no press: the press is made once it does
    const dimmed = await onPages.locator('.pl-veil').count()
    if (offeredInPill) await until(async () => (await callWindow.getAttribute('data-fresh')) === null, 5000, 100)
    if (offeredInPill) await inMay.click()
    const saidSent = offeredInPill
      ? await until(
          async () =>
            (await callWindow
              .locator('.cw-sent')
              .innerText()
              .catch(() => '')) === 'Sent',
          5000,
          50,
        )
      : undefined
    const pillReopened = path.join(process.env.IT_E2E_APPS, 'bin', `reopened-thread-${pillKey}.txt`)
    const answeredInPill = offeredInPill
      ? await until(
          () =>
            existsSync(pillReopened) &&
            readFileSync(pillReopened, 'utf8').includes(
              'The small page of your call in It, in the workspace this conversation is, sent this just after someone used it: may {"label":"In May"}',
            ),
          60_000,
          500,
        )
      : undefined
    // The window then shows the next call, or closes into the pill, and the call is counted no more
    const wentOn = offeredInPill
      ? await until(
          async () =>
            (await callWindow.count()) === 0 ||
            // The window may close between the two: its name is not waited for then, and it is looked at again
            (await callWindow
              .locator('.cw-name')
              .innerText({ timeout: 1000 })
              .catch(() => pillTitle)) !== pillTitle,
          10_000,
          200,
        )
      : undefined
    check(
      'the call of an agent started from the pill is counted at the pill’s end while the person stays on the pages, the count opens the window with its small page as written and nothing behind it dimmed, and the button pressed there reaches the agent as the call’s answer, with Sent said and the call counted no more',
      Boolean(called) &&
        Boolean(counted) &&
        stayedOnPages &&
        Boolean(inWindow) &&
        Boolean(offeredInPill) &&
        dimmed === 0 &&
        Boolean(saidSent) &&
        Boolean(answeredInPill) &&
        Boolean(wentOn) &&
        (await calledFor()) === undefined,
      `${JSON.stringify({ called: Boolean(called), counted: Boolean(counted), stayedOnPages, inWindow: Boolean(inWindow), offered: Boolean(offeredInPill), dimmed, saidSent: Boolean(saidSent), answered: Boolean(answeredInPill), wentOn: Boolean(wentOn) })} ${onPages.url().replace(/#.*/, '')}`,
    )
    // One bar over every page. An agent's own page has the one that a page made from an agent's app has,
    // with the way back, the name and what stands at its end in the same places, on a computer and on a phone
    const beside = `beside-${randomBytes(3).toString('hex')}`
    await it(W, ['create', marked('e2e beside'), '--id', beside, '--html', '<h1>Beside</h1>'])
    // Within the site, as a link in it goes, and not by loading it again
    const goTo = (to) =>
      onPages.evaluate((path) => {
        history.pushState(null, '', path)
        dispatchEvent(new PopStateEvent('popstate'))
      }, to)
    const computer = { width: 1280, height: 800 }
    const phone = { width: 390, height: 844 }
    const barAt = async (where) => {
      await goTo(where)
      await until(async () => (await onPages.locator('.mount iframe[data-shown="true"]:not([data-away])').count()) === 1, 20_000)
      return onPages.evaluate(() => {
        const bars = [...document.querySelectorAll('header.page-nav')]
        const at = (el, of) => {
          const r = el?.getBoundingClientRect()
          return r?.width ? of.map((side) => Math.round(r[side])).join() : 'not there'
        }
        const button = (name) => at(bars[0]?.querySelector(`button[aria-label^="${name}"]`), ['left', 'top', 'width', 'height'])
        return {
          bars: bars.length,
          bar: at(bars[0], ['left', 'top', 'width', 'height']),
          back: button('Back to your pages'),
          name: at(bars[0]?.querySelector('.page-nav-title'), ['left']),
          bell: button('Notifications'),
          link: button('Copy link'),
          fullscreen: button('Fullscreen'),
          more: button('More'),
        }
      })
    }
    const barsOver = []
    for (const window_ of [computer, phone]) {
      await onPages.setViewportSize(window_)
      barsOver.push({ agents: await barAt(`/w/${siteKey}`), other: await barAt(`/p/${beside}`) })
    }
    check(
      'an agent’s page has the one bar every page has, from the moment its card is opened: the way back, the name, the bell, the link, fullscreen and More stand in the same places as over a page made elsewhere, on a computer and on a phone',
      Boolean(siteKey) &&
        fromTheCard?.frames > 0 &&
        fromTheCard.bare === 0 &&
        barsOver.every(({ agents, other }) => agents.bars === 1 && JSON.stringify(agents) === JSON.stringify(other)) &&
        !Object.values(barsOver[0].agents).includes('not there') &&
        [barsOver[1].agents.back, barsOver[1].agents.name, barsOver[1].agents.bell, barsOver[1].agents.more].every((at) => at !== 'not there'),
      JSON.stringify({ fromTheCard, barsOver }),
    )
    // A notice that comes keeps clear of what the person is using, which the stylesheet alone decides: of
    // the bar, of the agent's box, which reaches up to the bar in a low window, of the box over a page, and
    // of the pill, which has the foot of a phone's screen
    const noticeSays = 'The trains are booked'
    await it(W, ['notify', `${noticeSays} ${PRIVATE_MARK}notice`, '--sticky'])
    const notice = onPages.locator('.toast', { hasText: noticeSays })
    /** How much of each thing in use the notice lies over, in pixels each way, once it has come to rest. */
    const covered = async (used) => {
      await until(() => notice.isVisible(), 20_000)
      let last
      await until(async () => {
        const now = JSON.stringify(await notice.boundingBox())
        const still = now === last
        last = now
        return still
      }, 5000)
      return onPages.evaluate(
        ([words, all]) => {
          const n = [...document.querySelectorAll('.toast')].find((t) => t.textContent.includes(words))?.getBoundingClientRect()
          if (!n) return ['no notice']
          const off = n.left < 0 || n.top < 0 || n.right > innerWidth || n.bottom > innerHeight ? ['the window’s edge'] : []
          return [
            ...off,
            ...all.flatMap((what) => {
              const r = document.querySelector(what)?.getBoundingClientRect()
              if (!r?.width) return [`${what} is not there`]
              const [x, y] = [Math.min(n.right, r.right) - Math.max(n.left, r.left), Math.min(n.bottom, r.bottom) - Math.max(n.top, r.top)].map(Math.round)
              return x > 0 && y > 0 ? [`${what} by ${x}x${y}`] : []
            }),
          ]
        },
        [noticeSays, used],
      )
    }
    const lay = {}
    await onPages.setViewportSize({ width: 1024, height: 480 })
    await barAt(`/w/${siteKey}`)
    // What does not open is found by the check below not to be there, and does not end the run
    const opens = async (button, box) => {
      await button.click({ timeout: 10_000 }).catch(() => {})
      await until(() => onPages.locator(box).isVisible(), 10_000)
    }
    await opens(onPages.locator('.ws-seat').getByRole('button', { name: 'Open the conversation' }).first(), '.ws-seat--open')
    lay.openSeat = await covered(['.ws-seat--open', 'header.page-nav'])
    await onPages.setViewportSize(computer)
    await barAt(`/p/${beside}`)
    await opens(onPages.locator('.page-nav .talk-btn'), '.page-talk--open')
    lay.openBox = await covered(['.page-talk--open', 'header.page-nav'])
    await onPages.setViewportSize(phone)
    await goTo('/')
    await until(() => onPages.locator('.pl-dock .pl').isVisible(), 10_000)
    lay.pill = await covered(['.pl-dock .pl', 'header.bar'])
    check(
      'a notice lies over nothing the person is using: not the agent’s open box in a low window, nor the open box over a page, the pill on a phone or the bar',
      Object.values(lay).every((over) => over.length === 0),
      JSON.stringify(lay),
    )
    await countsRead
    await stopped(connectorW)
    await it(W, ['logout']).catch(() => {})
    await box.context.close().catch(() => {})
  }

  // ------------------------------------------------------------------
  section('A tab behind another')
  // What is live to a page stays live while the person looks at another tab: the page goes on
  // being given the camera's pictures and the microphone's sound, and what it records of them is
  // whole. It still ends at once when what was allowed is taken back or another conversation takes
  // the page over, and nothing new is opened for the page while its tab is behind. Playwright keeps
  // every tab of a browser it starts shown, so this is a Chromium of the run's own, which Playwright
  // is attached to without that, and whose tabs are hidden as a person's are. On Windows it is Chrome.
  if (!/^chrom/.test(BROWSER))
    console.log('  skip  a page’s camera and microphone in a tab behind another: Playwright’s Firefox shows a tab behind another all the same')
  else {
    const { chromium } = await import('playwright')
    const bslug = `${slug}-behind`
    const profile = mkdtempSync(path.join(tmp, 'behind-'))
    const behindBrowser = spawn(
      RECORDS_IN_CHROME ? path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe') : chromium.executablePath(),
      [
        '--headless=new',
        '--no-sandbox',
        '--no-first-run',
        '--no-default-browser-check',
        '--password-store=basic',
        '--use-mock-keychain',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--remote-debugging-port=0',
        `--user-data-dir=${profile}`,
        'about:blank',
      ],
      { stdio: 'ignore' },
    )
    let attached = null
    const behind = { stoppedBy: '' }
    try {
      await it(A, ['create', marked('Background'), '--id', bslug, '--dir', path.join(root, 'e2e/fixtures/background')])
      const port = await until(() => readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0] || undefined, 30_000)
      attached = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { noDefaults: true })
      browsers.push(attached)
      const context = attached.contexts()[0]
      const tab = context.pages()[0] ?? (await context.newPage())
      await tab.setViewportSize({ width: 1280, height: 800 })
      await pairAsOwner(tab)
      await tab.goto(`${APP}/p/${bslug}`)
      const shown = await pageIn(tab, { id: bslug })
      const out = () => tab.frameLocator('.mount iframe:not([data-away])').locator('#out')
      /**
       * Presses one of the page's buttons, allows what It asks about where it `asks`, and says what the page then
       * shows. Where nothing comes of the press, the error says how things stood in the page and in its tab.
       */
      const pressed = async (button, shows, asks = true) => {
        const asked = tab.locator('.media-ask')
        // What an earlier press left there is not taken for what comes of this one
        await out().evaluate((el) => {
          el.textContent = ''
        })
        await tab.frameLocator('.mount iframe:not([data-away])').locator(button).click()
        const answered = async () => shows.test((await out().textContent()) ?? '')
        await until(async () => (asks && (await asked.isVisible())) || (await answered()), 30_000)
        const wasAsked = asks && (await asked.isVisible())
        if (wasAsked) await asked.getByRole('button', { name: 'Allow', exact: true }).click()
        if (!(await (wasAsked ? until(answered, 30_000) : answered()))) {
          const stands = await tab.evaluate(() => ({ focused: document.hasFocus(), visibility: document.visibilityState }))
          throw new Error(
            `nothing came of pressing ${button}: ${JSON.stringify({ says: await out().textContent(), wasAsked, stillAsked: await asked.isVisible(), ...stands })}`,
          )
        }
        return out().textContent()
      }
      const seen = () => shown.evaluate(() => window.seen)
      const visibility = () => tab.evaluate(() => document.visibilityState)
      behind.camera = await pressed('#camera', /^(camera live|refused)/)
      behind.microphone = await pressed('#mic', /^(microphone live|refused)/)
      behind.recording = await pressed('#record', /^(recording|refused)/, false)
      const shownFrom = Date.now()
      await sleep(3000)
      // The person looks at another tab of the same window for six seconds, and comes back
      // The page's tab opens the other itself, as a link does. A tab that the browser is asked for comes
      // to the window opened last, and that may be another one: the browser's first window can come up
      // only after the run is attached and has opened its own, and then neither tab hides the other
      const [other] = await Promise.all([
        context.waitForEvent('page'),
        tab.evaluate(() => {
          window.open('about:blank', '_blank', 'noopener')
        }),
      ])
      await other.goto(`${APP}/settings`)
      const windowOf = async (one) => (await (await context.newCDPSession(one)).send('Browser.getWindowForTarget').catch(() => ({}))).windowId
      /**
       * Brings the other tab to the front, and once more where the page's tab does not come to say
       * that it is hidden. Everything here is about a tab that is behind: where the browser will not
       * put it there, that is said and the rest of the section is not run.
       */
      const putBehind = async () => {
        for (let tries = 0; tries < 2; tries++) {
          await other.bringToFront()
          if (await until(async () => (await visibility()) === 'hidden', 5000, 50)) return
        }
        const [its, others] = [await windowOf(tab), await windowOf(other)]
        throw new Error(
          `the browser did not put the page’s tab behind the other, which was brought to the front twice: the page’s tab says it is ${await visibility()}, and the two are in ${its === others ? 'one window' : `two windows (${its} and ${others})`}`,
        )
      }
      await putBehind()
      const hiddenAt = Date.now()
      behind.hidden = [await visibility()]
      await sleep(6000)
      behind.hidden.push(await visibility())
      const shownAt = Date.now()
      await tab.bringToFront()
      await until(async () => (await visibility()) === 'visible', 5000, 20)
      behind.hidden.push(await visibility())
      const visibleAt = Date.now()
      // How many came in a second: before the tab went behind, from half a second after it went, and in the first
      // whole second after it was shown again that has at least half as many as before, waited for: a full computer
      // draws less for a second or two at any time, and It takes a picture each time the browser draws one
      const rate = (times, from, to) => Math.round((times.filter((t) => t >= from && t < to).length / ((to - from) / 1000)) * 10) / 10
      // The least a second that counts, however slow the computer: more than the one a second a browser holds a hidden tab's own timers to
      const LEAST = { pictures: 2, pieces: 25 }
      const lookAt = async () => {
        const [came, now] = [await seen(), Date.now()]
        for (const [name, least] of Object.entries(LEAST)) {
          const times = came[name]
          const one = { before: rate(times, shownFrom + 1000, hiddenAt), behind: rate(times, hiddenAt + 500, shownAt), after: 0, backAfterMs: null }
          for (let from = visibleAt; one.backAfterMs === null && from + 1000 <= now; from += 100) {
            const after = rate(times, from, from + 1000)
            if (after >= Math.max(least, 0.5 * one.before)) Object.assign(one, { after, backAfterMs: from - visibleAt })
          }
          behind[name] = one
        }
        return Object.keys(LEAST).every((name) => behind[name].backAfterMs !== null)
      }
      await until(lookAt, 15_000, 200)
      // What the page was told, and what the bar says, is read three seconds after at the earliest: a camera that
      // ends a moment after the tab is shown again is seen to
      await sleep(Math.max(0, shownAt + 3000 - Date.now()))
      const s = await seen()
      const [picturesBack, soundBack] = [behind.pictures.backAfterMs, behind.pieces.backAfterMs]
      const said = (ms) => (ms === null ? 'not back within 15 seconds' : `back after ${ms} ms`)
      // How long it took is said each time, and marked where it was long, so that a return that grows slower is seen
      const slow = [picturesBack, soundBack].some((ms) => ms === null || ms > 3000)
      console.log(
        `  ${slow ? 'note' : 'time'}  shown again after being behind another tab, the camera’s pictures were ${said(picturesBack)}, and the microphone’s sound ${said(soundBack)}`,
      )
      behind.toldWhileLive = s.told
      behind.bar = [await tab.locator('.page-nav .media-cam').textContent(), await tab.locator('.page-nav .media-mic').textContent()]
      // A runner's fake camera gives fewer pictures on a slow machine, shown or not: what came behind
      // another tab is held to what came while the tab was shown
      const keptUp = (name) => {
        const { before, behind: hidden, after, backAfterMs } = behind[name]
        return hidden >= LEAST[name] && hidden >= 0.5 * Math.min(before, after) && backAfterMs !== null
      }
      check(
        'a camera and a microphone live to a page are still passed to it while its tab is behind another, as fast as while it is shown, and after it is shown again, and the page is told nothing',
        /^camera live/.test(behind.camera) &&
          /^microphone live/.test(behind.microphone) &&
          behind.hidden.join() === 'hidden,hidden,visible' &&
          keptUp('pictures') &&
          keptUp('pieces') &&
          behind.toldWhileLive.length === 0 &&
          behind.bar.join() === 'Camera liveStop,Mic liveStop',
        JSON.stringify(behind),
      )
      const recording = {
        said: behind.recording,
        behind: Object.fromEntries(
          Object.entries(s.chunks).map(([name, chunks]) => [name, chunks.filter((c) => c.bytes > 0 && c.at >= hiddenAt + 500 && c.at < shownAt).length]),
        ),
        errors: s.errors,
        made: await shown.evaluate(() => window.stopRecording()),
      }
      const whole = (made) => typeof made?.seconds === 'number' && made.bytes > 1000 && Math.abs(made.seconds - recording.made.recordedFor) < 2
      check(
        'what the page records of each meanwhile, with a recorder of its own, goes on while its tab is behind, and plays for the whole time',
        /^recording/.test(recording.said) &&
          recording.behind.cam >= 10 &&
          recording.behind.mic >= 10 &&
          recording.errors.length === 0 &&
          whole(recording.made.cam) &&
          whole(recording.made.mic),
        JSON.stringify(recording),
      )

      // With the page's tab behind again, the person takes back what it was allowed, from the other tab
      await putBehind()
      const row = other.locator('.row', { hasText: marked('Background') })
      await row.waitFor({ timeout: 15_000 })
      const takenBackAt = Date.now()
      await row.getByRole('button', { name: 'Take back' }).click()
      const endedThen = await until(
        async () => ((t) => (t.length >= 2 ? t : undefined))(await seen().then((x) => x.told.filter((t) => t.state === 'ended'))),
        10_000,
        100,
      )
      // And, still behind, the page asks for the camera again, with nothing clicked. It answers at
      // once. Were the person asked after all, nobody here would answer, and the page would wait on
      const askedBehind = await Promise.race([shown.evaluate(() => window.askAgain()), sleep(15_000).then(() => 'no answer within fifteen seconds')])
      const takenBack = {
        ended: (endedThen ?? []).map((t) => ({ what: t.what, state: t.state, why: t.why, hidden: t.hidden, afterMs: t.at - takenBackAt })),
        askedBehind,
        hidden: await visibility(),
        askedInOtherTab: await other.locator('.media-ask').count(),
      }
      await tab.bringToFront()
      await sleep(1000)
      takenBack.askedOnceShown = await tab.locator('.media-ask').count()
      takenBack.bar = await tab.locator('.page-nav .media-cam, .page-nav .media-mic').count()
      check(
        'taking back what a page was allowed, from another tab, ends its camera and microphone at once while its tab is behind, and a page behind another tab is given nothing new and asks nothing',
        takenBack.ended.length === 2 &&
          takenBack.ended.every(
            (t) => t.state === 'ended' && /took back what they had allowed/.test(t.why ?? '') && t.hidden === 'hidden' && t.afterMs < 3000,
          ) &&
          /^refused: It uses the microphone and the camera for a page only while this screen shows it/.test(askedBehind) &&
          takenBack.hidden === 'hidden' &&
          takenBack.askedInOtherTab === 0 &&
          takenBack.askedOnceShown === 0 &&
          takenBack.bar === 0,
        JSON.stringify(takenBack),
      )

      // Allowed again and live, then behind another tab while another conversation takes the page over
      const liveAgain = await pressed('#camera', /^(camera live|refused)/)
      await putBehind()
      const toldBefore = (await seen()).told.length
      const takenOverAt = Date.now()
      await it(A, ['open', bslug], { extraEnv: { IT_HARNESS: 'claude-code', IT_SESSION: `${slug}-behind-another-conversation` } })
      const overThen = await until(async () => ((t) => (t.length > toldBefore ? t.at(-1) : undefined))(await seen().then((x) => x.told)), 30_000, 100)
      const takenOver = {
        liveAgain,
        ended: overThen && { what: overThen.what, state: overThen.state, why: overThen.why, hidden: overThen.hidden, afterMs: overThen.at - takenOverAt },
      }
      check(
        'a camera live to a page whose tab is behind another ends when another conversation takes the page over',
        /^camera live/.test(liveAgain) &&
          takenOver.ended?.what === 'camera' &&
          takenOver.ended.state === 'ended' &&
          /Another conversation took this page over/.test(takenOver.ended.why ?? '') &&
          takenOver.ended.hidden === 'hidden',
        JSON.stringify(takenOver),
      )
    } catch (err) {
      behind.stoppedBy = err.message
      check('a page’s camera and microphone in a tab behind another', false, JSON.stringify(behind))
    } finally {
      await screensRead()
      // Closed whole, as a person closes it, so that nothing of it is left writing in its folder, and ended where it does not close
      await attached
        ?.newBrowserCDPSession()
        .then((session) => session.send('Browser.close'))
        .catch(() => {})
      await stopped(behindBrowser, 15_000)
      try {
        rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
      } catch {}
      await it(A, ['delete', bslug]).catch(() => {})
    }
  }

  // ------------------------------------------------------------------
  section('The camera with its sound, recorded')
  // In a tab that nothing else uses, last of everything the run does in a browser: a crashed tab
  // ends every check that would have come after it in the same tab. On Windows it is a tab of
  // the machine's own Chrome (see RECORDS_IN_CHROME), and a crash fails the run there as anywhere.
  {
    const callSlug = `${recSlug}-call`
    await it(A, ['create', marked('Camera with sound'), '--id', callSlug, '--dir', recorderDir])
    const inChrome = RECORDS_IN_CHROME ? began(await open('owner', { kind: BROWSER.replace('chromium', 'chrome') })) : null
    const callTab = inChrome?.page ?? (await page.context().newPage())
    // What the tab was doing when it crashed, if it did: opening the camera, recording, or what came after
    let phase = 'opening'
    let crashed = ''
    callTab.on('crash', () => {
      crashed ||= phase
    })
    const callQuestion = callTab.locator('.media-ask')
    const callTakeAt = path.join(tmp, `call-${slug}.recording`)
    const call = { live: '', recording: '', sent: '', take: undefined, saved: null, cameraChip: 0, stoppedBy: '' }
    let callTakeBytes = Buffer.alloc(0)
    try {
      await callTab.goto(`${APP}/p/${callSlug}`)
      await pageIn(callTab, { id: callSlug })
      await callTab.frameLocator('.mount iframe:not([data-away])').locator('#call').click()
      // Nothing has been allowed this page, so the person is asked, and allows what it asks for
      for (let n = 0; n < 2; n++) {
        const asked = await callQuestion.waitFor({ timeout: n ? 3000 : 15_000 }).then(
          () => true,
          () => false,
        )
        if (!asked) break
        await callQuestion.getByRole('button', { name: 'Allow', exact: true }).click()
        await callQuestion.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
      }
      call.live = await recOut(callTab)
        .filter({ hasText: /^(live|refused)/ })
        .waitFor({ timeout: 15_000 })
        .then(() => recOut(callTab).textContent())
      // The page records the camera's stream itself, picture and sound together, and sends the take
      call.recording = await recPressed(callTab, '#record', /^(recording|refused)/)
      if (/^recording/.test(call.recording)) phase = 'recording'
      await callTab.waitForTimeout(2000)
      phase = 'stopping'
      call.sent = await recPressed(callTab, '#stop', /^(accepted|refused)/)
      phase = 'sent'
      call.cameraChip = await callTab.locator('.page-nav .media-cam').count()
      call.take = await until(async () => (await it(A, ['actions', '--id', callSlug])).find((x) => x.action === 'take'), 30_000, 500)
      call.saved = call.take ? (await it(A, ['save', call.take.id, callTakeAt])).saved : null
      callTakeBytes = existsSync(callTakeAt) ? readFileSync(callTakeAt) : Buffer.alloc(0)
    } catch (err) {
      call.stoppedBy = err.message
      // Playwright may say that the tab crashed before the tab's own event has been heard
      if (/(Page|Target) crashed/.test(err.message)) crashed ||= phase
    }
    const callName = 'what the page records of the camera’s stream, picture and sound together, reaches the agent as a video file, while the camera stays live'
    const callSaid = JSON.stringify({ crashed, ...call, take: undefined, files: call.take?.files, head: callTakeBytes.subarray(0, 8).toString('hex') })
    check(
      callName,
      // A recorder may not name the kind of file it makes until its first piece: the file itself says what it is
      !crashed &&
        !call.stoppedBy &&
        /^live with sound/.test(call.live) &&
        /^recording/.test(call.recording) &&
        /^accepted /.test(call.sent) &&
        /^video\/(webm|mp4)$/.test(call.take?.files?.[0]?.type ?? '') &&
        call.take.files[0].bytes > 1000 &&
        call.saved?.bytes === call.take.files[0].bytes &&
        isRecordingFile(callTakeBytes) &&
        call.cameraChip === 1,
      callSaid,
    )
    if (call.take) await it(A, ['ack', call.take.id]).catch(() => {})
    rmSync(callTakeAt, { force: true })
    await (inChrome?.context ?? callTab).close().catch(() => {})
    await it(A, ['delete', callSlug]).catch(() => {})
  }
}

/** What the backend program keeps, once everything a run makes in a browser is over. */
async function writtenDown() {
  // ------------------------------------------------------------------
  section('What was written down')
  keep()
  // What the backend program keeps on the machine, the database above all, is the person's
  // alone. Who may open a file is what the system says of it, where the system says such things.
  if (process.platform !== 'win32') {
    const itsFolder = path.join(A, 'backend')
    const keptThere = ['.', ...readdirSync(itsFolder, { recursive: true })]
      .map((name) => ({ name: path.join('backend', name), entry: statSync(path.join(itsFolder, name), { throwIfNoEntry: false }) }))
      .filter(({ entry }) => entry)
    // Each one that is open to others is said by where it is under It's folder, which is no secret
    const openToOthers = keptThere
      .filter(({ entry }) => entry.mode & 0o077)
      .map(({ name, entry }) => `${name}, ${entry.isDirectory() ? 'a folder' : 'a file'} others may use (${(entry.mode & 0o777).toString(8)})`)
    // Where the stack stood in for the backend program's release, the program that runs is one It fetched, and is kept with the rest
    if (STACK.release)
      check(
        'the backend program was fetched when It was first set up, and is kept in It’s folder',
        keptThere.some(({ name, entry }) => entry.isFile() && /^backend[\\/]bin[\\/][^\\/]+[\\/]convex-local-backend(\.exe)?$/.test(name)),
        keptThere
          .map(({ name }) => name)
          .filter((name) => /^backend[\\/]bin\b/.test(name))
          .join(', '),
      )
    check(
      'what the backend program keeps on the machine is the person’s alone: nobody else may read, change or look into any file or folder of it',
      keptThere.filter(({ entry }) => entry.isFile()).length >= 2 && openToOthers.length === 0,
      `${keptThere.length} files and folders; ${openToOthers.length ? `${openToOthers.length} open to others: ${openToOthers.slice(0, 3).join('; ')}` : 'none open to others'}`,
    )
  }
}

/** What the connector, the service, the door and the backend wrote down of what `pairing` did. */
async function pairingWrittenDown({ b, C, boxed, session1, delivered, connectorAtTheEnd, anew }) {
  const said = children.map((c) => c.log).join('\n')
  check(
    'the connector wrote down when it started, which conversation was listening, by a shortened id, and that it stopped because its machine was revoked',
    /connector \d+\.\d+\.\d+ started \(pid \d+\)/.test(said) &&
      /a claude-code conversation is listening \([0-9a-f]{8}\)/.test(said) &&
      /connector listening on (its socket|127\.0\.0\.1:\d+)\n/.test(said) &&
      !said.includes(C) &&
      !said.includes(session1) &&
      (await until(
        () => /this machine is not one of It.s machines any more; stopping/.test(connectorAtTheEnd.log) && /Z stopped\n/.test(connectorAtTheEnd.log),
        70_000,
        1000,
      )),
    said.slice(-800),
  )
  // The connector is all a joined machine's service runs, so with it stopped for that reason the
  // service has nothing left to run: its program ends by itself, with nobody asking, and ends
  // well, which is what leaves it stopped under whatever keeps the service running (#426)
  check(
    'and the service of the revoked machine, which was the connector alone, then ended by itself and ended well',
    // What it said last may arrive a moment after it has ended
    Boolean(
      await until(
        () => (connectorAtTheEnd.exitCode !== null || connectorAtTheEnd.signalCode !== null) && /Z service stopped\n/.test(connectorAtTheEnd.log),
        20_000,
        250,
      ),
    ) && connectorAtTheEnd.exitCode === 0,
    `ended with ${connectorAtTheEnd.exitCode ?? connectorAtTheEnd.signalCode ?? 'nothing: it is still running'}; it last said: ${connectorAtTheEnd.log.slice(-200)}`,
  )
  const journal = (existsSync(path.join(C, 'journal.jsonl')) ? readFileSync(path.join(C, 'journal.jsonl'), 'utf8') : '')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
  const steps = journal.filter((e) => e.id === delivered?.clicks[0]?.id).map((e) => e.event)
  check('and its journal has each step of a hand-over, in order', steps.join(' ') === 'claimed served acked confirmed', JSON.stringify(steps))
  const wholeLog = existsSync(serviceLog) ? readFileSync(serviceLog, 'utf8') : ''
  const startedTwice = (wholeLog.match(/ service started \(pid \d+\); the site is on port \d+\n/g) ?? []).length >= 2
  check(
    'the service wrote down that it started, and that when it was asked to stop it stopped its connector, closed its door and stopped the backend program before it started again',
    startedTwice &&
      / stopping \(SIGTERM\)\n[\s\S]* door closed\n[\s\S]* backend: stopped\n[\s\S]* service stopped\n[\s\S]* backend: started \(pid \d+\)\n[\s\S]* service started/.test(
        wholeLog.slice(begun),
      ),
    wholeLog.slice(-800),
  )
  check(
    'and the door, each kind of request it refused: one sent to another name, one from another origin, and one for a part of the backend it does not pass on',
    ['unknown_host', 'foreign_origin', 'api_path'].every((code) => wholeLog.includes(`door refused a request (${code})`)),
    (wholeLog.match(/door refused a request \([a-z_]+\)/g) ?? []).join(', '),
  )
  await readBackend()
  const wanted = [
    'invite.made',
    'session.begun',
    'session.ended',
    'code.refused',
    'code.kept',
    'machine.enrolled',
    'display.registered',
    'machine.revoked',
    'display.forgotten',
    'display.signed_out',
    'account.export',
    'limit.reached',
    'account.deletion_requested',
    'account.deleted',
  ]
  // By the ids of this run's own machines where a line carries one, so that it is this run's
  // enrolments and its revocation that are on record, and not some other's
  const machines = { other: b.machine, box: boxed.machine, 'first, enrolled anew': anew.id }
  const missing = () => {
    const have = new Set(backendSaid.map((e) => e.event))
    const enrolled = new Set(backendSaid.filter((e) => e.event === 'machine.enrolled').map((e) => e.machineId))
    return [
      ...wanted.filter((w) => !have.has(w)),
      ...Object.entries(machines).flatMap(([which, id]) => (enrolled.has(id) ? [] : [`the enrolment of the ${which} machine`])),
      ...(backendSaid.some((e) => e.event === 'machine.revoked' && e.machineId === boxed.machine && e.by === 'person')
        ? []
        : ['the revocation of the box machine']),
      ...(backendSaid.some((e) => e.event === 'machine.revoked' && e.machineId === b.machine && e.by === 'itself') ? [] : ['the leaving of the other machine']),
      ...(['owner', 'screen', 'machine'].every((role) => backendSaid.some((e) => e.event === 'invite.made' && e.role === role))
        ? []
        : ['an invite of each kind']),
      ...(['owner', 'screen'].every((role) => backendSaid.some((e) => e.event === 'session.begun' && e.role === role)) ? [] : ['a session of each kind']),
      ...(['itself', 'forgotten', 'paired_again', 'erased'].every((by) => backendSaid.some((e) => e.event === 'session.ended' && e.by === by))
        ? []
        : ['a session ended in each way']),
      ...(backendSaid.some((e) => e.event === 'code.refused' && e.reason === 'used') ? [] : ['a code refused because it was used']),
      ...(backendSaid.some((e) => e.event === 'code.kept' && e.reason === 'owner_here') ? [] : ['a screen’s code kept from the owner’s own browser']),
    ]
  }
  check(
    'the backend wrote down the enrolment of each machine that joined or was enrolled anew, the revocation of the one a person revoked and the leaving of the one that left, each invite, each session begun and ended and each code refused, and a display registered, forgotten and signed out, an export, a limit reached and the erasing of everything',
    await until(
      async () => {
        await readBackend()
        return missing().length === 0
      },
      30_000,
      1000,
    ),
    `missing: ${missing().join(', ')}`,
  )
  check(
    'the sign-out the browser had to present itself is on record as done that way',
    backendSaid.some((e) => e.event === 'display.signed_out' && e.by === 'token' && e.applied === true),
  )
  check(
    'since the run began the service wrote down a showing that opened, a showing that was asked for after its display was signed out, and a sign-out it was told of',
    await until(
      () =>
        shown().some((e) => e.event === 'showing.opened') &&
        shown().some((e) => e.event === 'showing.refused' && e.reason === 'signed_out') &&
        shown().some((e) => e.event === 'control.revoke'),
      15_000,
    ),
    JSON.stringify([...new Set(shown().map((e) => `${e.event}${e.reason ? ` (${e.reason})` : ''}`))]),
  )
}

/** What every run is held to at its end, whichever parts it made: that nothing written down holds what it should not, and that each browser said only what the run foresaw of it. */
async function heldToTheEnd({ toldToWait, askedTooFast }) {
  const held = await whatIsHeld()
  check(
    'and no log, nothing the backend kept and nothing the CLI printed holds a credential, a code that pairs a browser, a conversation’s id in full, a name or title a person chose, or what a page sent',
    held.read > 0 && held.found.length === 0,
    saidOf(held),
  )
  check(
    'and nothing a page or the site wrote to a browser’s console, or threw there, held a credential or the address a page is shown at',
    writtenToAConsole().length === 0,
    writtenToAConsole().join('; '),
  )
  check(
    'and every credential the run was given was noted where the check that is made again afterwards looks',
    couldNotNote().length === 0,
    couldNotNote().join(', '),
  )

  // What each browser reported, held against what the run foresaw of it where it provoked it:
  // the same browser, at that time, in those words, about that address. Anything else a browser
  // said by itself is an error of its own, and so is every error a script wrote or threw.
  // First what each browser named a session for, from everything it sent the site about its
  // session: each refusal of a naming that the site may make is one the browser may say
  await Promise.allSettled(opened.flatMap((b) => b.exchanges.map((x) => x.read)))
  // Each with where the naming stood, since nothing else the run keeps says when a browser sent what
  const namedWrongly = opened.flatMap((b, i) => {
    const namings = namingsOf(b)
    return namings.wrong.map((what, n) => `browser ${i + 1}: ${what} [${namings.about[n]}]`)
  })
  const namedAtAll = opened.reduce((sum, b) => sum + b.exchanges.filter((x) => x.path === '/session/end').length, 0)
  check(
    'a browser named a session to It only to end the one it held, where its pairing was ending, or to have the cookie of one that was over cleared again, and that no oftener than once each time a tab was answered about its token; and each naming was answered as it is: ended, nothing to end, or the browser holds another',
    // Only `pairing` ends a browser's pairing, so only there is one sure to be named
    (namedAtAll > 0 || !makes('pairing')) && namedWrongly.length === 0,
    `${namedAtAll} namings; ${[...new Set(namedWrongly)].slice(0, 4).join('; ')}`,
  )
  const { own, neverSaid } = heldToAccount(opened)
  // What was excused while forty tabs asked at once, so that a rise in it shows from run to run
  const forty = toldToWait?.times().map(({ because, said }) => `${said} times ${because}`)
  if (forty) console.log(`  note  excused while forty tabs were opened: ${forty.join('; ')}`)
  const tooFast = askedTooFast?.reduce((all, over) => all + over.times()[0].said, 0)
  if (askedTooFast) console.log(`  note  excused while a machine asked too fast: ${tooFast} times the backend ran out of time on the notifications`)
  // Each of those was matched to a run the backend's own record says ran out of time on that very request
  console.log(
    `  note  the backend's own record has it running out of time on the notifications ${backendFailed.filter((run) => run.ran === 'notifications:list' && /^Function execution timed out\b/.test(run.error)).length} times in the whole run`,
  )
  const serviceErrors = errorsOfTheService()
  check('and the part of the service that shows pages wrote down no error since the run began', serviceErrors.length === 0, serviceErrors.join('\n         '))
  check('no browser reported an error of its own', opened.length >= 2 && own.length === 0, own.join('\n         '))
  // And nothing is foreseen that does not happen: an excuse for what no browser said is one the
  // run does not need. The words are Chromium's, so it is asked where the run is made in that.
  if (/^chrom/.test(BROWSER))
    check(
      'and everything the run foresaw a browser saying by itself was said, so that nothing is excused that did not happen',
      neverSaid.length === 0,
      neverSaid.join('; '),
    )
  else console.log(`  skip  whether everything foreseen of a browser was said: what is foreseen is in Chromium’s words, and this run was made in ${BROWSER}`)
}

try {
  const shared = await begin()
  const made = {}
  for (const [part, make] of Object.entries(PARTS)) if (makes(part)) Object.assign(made, await make(shared))
  await writtenDown()
  if (makes('pairing')) await pairingWrittenDown(made)
  await heldToTheEnd(made)
} catch (err) {
  const { here, later } = neverMade(
    readFileSync(new URL(import.meta.url), 'utf8'),
    results.map((r) => r.name),
    titleNow,
    Object.keys(PARTS).filter((part) => !makes(part)),
  )
  const left = here.length + later.reduce((sum, { checks }) => sum + checks, 0)
  untried = [
    `The run stopped in “${titleNow}”, and up to ${left} checks were never made.`,
    ...here.map((name) => `  never made in that part: ${name}`),
    ...later.map(({ title, checks }) => `  never reached: “${title}”, with up to ${checks} checks`),
  ].join('\n')
  check(`the run finished (it stopped in “${titleNow}”, with up to ${left} checks never made: ${err.message})`, false, err.stack)
  for (const error of errorsOfTheService()) console.log(`  note  the service wrote down an error: ${redact(error)}`)
} finally {
  await screensRead()
  // Everything the run started is stopped first, and what each wrote down is put where it is
  // read back only then: what a connector says as it stops is part of what it wrote. Each is
  // asked to stop, made to when it has not, and waited for until nothing more can come from it.
  await Promise.all([...children, ...holders].map((c) => stopped(c)))
  allStopped = [...children, ...holders].every((c) => c.exitCode !== null || c.signalCode !== null)
  for (const b of browsers) await b.close().catch(() => {})
  try {
    keep()
  } catch {
    keptAll = false
  }
  // The machines this run joined leave again, so that run after run does not fill the stack's
  // It with machines nobody uses
  for (const h of ['b', 'c', 'd'])
    await it(home(h), ['logout']).catch(() =>
      // One that It does not know any more cannot tell it, and need not
      it(home(h), ['logout', '--force']).catch(() => {}),
    )
}

await usage.close()
clearInterval(backendReader)
await readBackend()
clearInterval(noting)
for (const folder of [A, home('b'), home('c'), home('d')]) noteHome(folder, noteWhenSeen)
// Read once more, now that everything the run started has stopped and has said its last: what
// a connector wrote as it stopped, what the CLI printed as each machine left, and the last of
// what was reported as usage. The stack is not this run's to stop, so its log is read as it
// stands: `node e2e/logs.mjs` reads it whole once the stack has been stopped.
const atTheEnd = await whatIsHeld().catch(() => ({ read: 0, found: [] }))
check(
  'and with everything the run started stopped, all that it leaves behind was kept to be read, and holds none of that either',
  allStopped &&
    keptAll &&
    backendKept &&
    couldNotKeep() === 0 &&
    couldNotNote().length === 0 &&
    atTheEnd.read > 0 &&
    atTheEnd.found.length === 0 &&
    writtenToAConsole().length === 0,
  `stopped: ${allStopped}; kept: ${keptAll}; kept from the backend: ${backendKept}; not kept from the CLI: ${couldNotKeep()}; credentials not noted: ${couldNotNote().join(', ')}; read: ${atTheEnd.read}; ${[saidOf(atTheEnd), ...writtenToAConsole()].filter(Boolean).join('; ')}`,
)
// And what was reported as usage is checked again, whole, now that nothing more can be sent:
// what a connector reported as it stopped is held to what a batch may be as well
const wrongAtTheEnd = wrongWithUsage(usage)
const reportedInAll = usage.batches.flatMap((b) => b.events ?? [])
check(
  'and everything reported as usage, down to what a connector sent as it stopped, is what a batch may be and was sent as one may be sent, with no event there twice',
  wrongAtTheEnd.length === 0 && new Set(reportedInAll.map((e) => e.id)).size === reportedInAll.length,
  wrongAtTheEnd.slice(0, 3).join('; '),
)
// The connector that ran while reporting was off went on to report what it counted afterwards,
// and has stopped since: had it kept anything from that while, it would be among all this
if (quietSince)
  check(
    'and in all of it there is nothing that was counted while reporting was off',
    !reportedInAll.some((e) => e.properties?.agent === QUIET_AGENT),
    JSON.stringify(reportedInAll.filter((e) => e.properties?.agent === QUIET_AGENT).map((e) => [e.name, e.properties])),
  )
rmSync(tmp, { recursive: true, force: true })
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length} of ${results.length} passed`)
if (failed.length) console.log(failed.map((f) => `  failed: ${f.name}`).join('\n'))
if (untried) console.log(untried)
// Ended here, and not left to end by itself: nothing a run started may keep it from finishing
process.exit(failed.length ? 1 : 0)
