// What the site says of a newer It: one bar over the grid on Pages, with the button that puts it in
// place, and, wherever that bar is not, one filled button among the top bar's own. Put off with
// Later, the bar goes and the button stays, so that a person who is busy is left alone and one who
// is ready finds it. Both are drawn only in the owner's browser, which alone may ask for an update.
// Where an update stands is worked out here once, for these and for the note on the Machines page.
import { ALIVE, newer, UPGRADE_MS } from '@it/protocol'
import { type ConvexReactClient, useConvex } from 'convex/react'
import { type ReactNode, useRef, useSyncExternalStore } from 'react'
import { version } from '../package.json'
import { askNow, notDone, type Step } from './backend'
import { Glyph } from './glyphs'
import { useMachineList } from './heard'
import { api, heardBy, type Id, navigate, useNow } from './lib'
import { orWaits, say } from './notifications'
import { Quietly } from './quietly'
import { STAR_URL } from './star'
import { theirs } from './theirs'
import { used, useShown } from './used'
import { openWhatsNew } from './whatsnew'

/** What of a machine an update is told from, as `machines.list` gives it. */
export interface Updatable {
  id: string
  name: string
  lastSeenAt: number
  connectorVersion: string | null
  off?: boolean
  runsIt?: boolean
  latest?: string | null
  upgrade?: { at: number; state: 'asked' | 'working' | 'restarting' | 'failed' | 'installed' | 'done'; why?: string; version?: string } | null
  /** The conversations It is running there now, which end when It is started again. */
  runs?: unknown[]
}

/**
 * Where an update of one machine stands:
 * - `out`: a newer version is out. `first`: it is, and the machine It runs on has to have it first.
 * - `working`, `restarting`: it was asked for and is under way.
 * - `failed`, `cut-short`, `not-heard`: it did not finish, as the machine said, or as nothing was
 *   heard of it for as long as one takes, before or after the machine was to start again.
 * - `installed`: it is in place, and the person has to start It again there.
 * - `done`: it is over, and the new version runs.
 * - `behind`: the machine is older than the one It runs on, and knows of no release to go to.
 */
export type Standing = 'out' | 'first' | 'working' | 'restarting' | 'failed' | 'cut-short' | 'not-heard' | 'installed' | 'done' | 'behind'

/** How long an update that is over is spoken of on the Machines page, and on Pages, from when it was asked for. */
const DONE_SAID_MS = 6 * 60 * 60_000
const DONE_OVER_GRID_MS = 30 * 60_000

/** Whether a machine's connector is there to be asked now. */
export const isOnline = (m: Pick<Updatable, 'off' | 'lastSeenAt' | 'connectorVersion'>, now: number): boolean =>
  !m.off && heardBy(now) - m.lastSeenAt < ALIVE.onlineMs && m.connectorVersion !== null

/**
 * Where an update of a machine stands and the version it is to, or null where there is nothing to
 * say. `host` is the version of the machine It runs on, which goes first: another at a newer version
 * would ask for what the backend there does not have yet. `now` is by the backend's clock, which is
 * the one the asking was timed by.
 */
export function updateOf(m: Updatable, host: string | null, now: number): { is: Standing; to: string } | null {
  const out = newer(m.latest, m.connectorVersion) ? (m.latest as string) : null
  const state = m.upgrade?.state
  const since = now - (m.upgrade?.at ?? 0)
  if (state === 'installed') return { is: 'installed', to: m.upgrade?.version ?? '' }
  const behind = !m.runsIt && newer(host, m.connectorVersion)
  if (state === 'done' && since < DONE_SAID_MS && !out && !behind) return { is: 'done', to: m.upgrade?.version ?? m.connectorVersion ?? '' }
  if (!out || (behind && newer(host, out))) return behind ? { is: 'behind', to: host as string } : null
  // At work for as long as an upgrade takes, and no longer: one that has said nothing since was cut
  // short. A machine that was starting again as the new program and has not reported it since did
  // not start as it: its launcher goes on trying, and what it met is in the service's log there.
  if (state === 'asked' || state === 'working' || state === 'restarting') {
    const restarting = state === 'restarting'
    if (since <= UPGRADE_MS) return { is: restarting ? 'restarting' : 'working', to: out }
    return { is: restarting ? 'not-heard' : 'cut-short', to: out }
  }
  if (state === 'failed') return { is: 'failed', to: out }
  return { is: !m.runsIt && newer(out, host) ? 'first' : 'out', to: out }
}

/** A sentence from a machine, with what it puts in backticks, a command to run there, shown as code. */
export const withCode = (said: string) => {
  const parts = said.split('`')
  // Where the backticks do not pair up, the sentence is shown as it is
  if (parts.length % 2 === 0) return said
  // Every other part is between backticks, and each is known by where it begins in the sentence
  let at = 0
  let inside = true
  return parts.map((part) => {
    const from = at
    at += part.length + 1
    inside = !inside
    return inside ? <code key={from}>{part}</code> : part
  })
}

// ---------- what was put off ----------

/** Where this browser keeps what was put off, and when. */
const LATER = 'it.updateLater'
// Acknowledging the host is independent of putting off a joined machine at the same version.
const DONE = 'it.updateDone'
/** How long Later holds. A version newer than the one put off is said at once. */
export const LATER_MS = 3 * 86_400_000

/** What was put off last, as `<version> <when>`, and why the last press of Update was refused. */
const last = { [LATER]: '', [DONE]: '' }
let refused = ''
const hearers = new Set<() => void>()
const tell = () => {
  for (const fn of hearers) fn()
}
/** What was put off, as this browser keeps it, or as this tab does where the browser keeps nothing. */
function read(key: keyof typeof last): string {
  try {
    return localStorage.getItem(key) ?? ''
  } catch {
    return last[key]
  }
}
const readLater = () => read(LATER)
const readDone = () => read(DONE)
function putOff(what: string, key: keyof typeof last = LATER): void {
  last[key] = what
  // A refusal that was read and put off is not said again
  if (what) refused = ''
  try {
    if (what) localStorage.setItem(key, what)
    else localStorage.removeItem(key)
  } catch {
    // Where nothing can be kept, it is put off for as long as the tab is open
  }
  tell()
}
const listen = (fn: () => void) => {
  hearers.add(fn)
  // Put off in another tab of this browser: this one lets it go too
  window.addEventListener('storage', fn)
  return () => {
    hearers.delete(fn)
    window.removeEventListener('storage', fn)
  }
}
/** Whether this was put off a short while ago. A clock set back leaves a time ahead of now, which is taken as long ago. */
function isLater(kept: string, what: string): boolean {
  const [was, at] = kept.split(' ')
  const since = Date.now() - Number(at)
  return was === what && since >= 0 && since < LATER_MS
}

// ---------- the one machine that is spoken of ----------

/** What the bar and the button speak of, at a moment: one machine, and where its update stands. */
interface Offer {
  m: Updatable
  is: Standing
  to: string
}

/**
 * The machine It runs on, where there is something to say of it, and else the first that joined it,
 * is there to be asked and has something to press or to wait for. The others follow, each in its
 * turn, and all of them are on the Machines page.
 */
export function offerOf(machines: readonly Updatable[], now: number, done = ''): Offer | null {
  const here = machines.find((m) => m.runsIt)
  const host = here?.connectorVersion ?? null
  for (const m of here ? [here, ...machines.filter((x) => x !== here)] : machines) {
    const said = updateOf(m, host, now)
    if (!said || said.is === 'behind' || said.is === 'first') continue
    // A failed attempt may now be offering a newer release than the host can accept.
    if (!m.runsIt && PRESSED.has(said.is) && newer(said.to, host)) continue
    if (said.is === 'done' && (now - (m.upgrade?.at ?? 0) > DONE_OVER_GRID_MS || isLater(done, said.to))) continue
    if (m !== here && (said.is === 'done' || (!isOnline(m, now) && said.is !== 'working' && said.is !== 'restarting'))) continue
    return { m, ...said }
  }
  return null
}

/**
 * Has a machine update to the newest It it knows of, now or not at all: there is no way back from
 * it here, and as It starts again it stops the agents it runs there, which done later than it was
 * asked would be others than the person was told of. Pressed again before It has answered, and
 * wherever, it is the one asking. One that is not answered soon is said to be on its way.
 */
export function askUpdate(convex: ConvexReactClient, machine: string): Promise<unknown> {
  const going = askedFor.get(machine)
  if (going) return going
  const asked = orWaits(askNow(convex, api.machines.upgrade, { machineId: machine as Id<'machines'> }), { now: true })
  askedFor.set(machine, asked)
  const over = () => void askedFor.delete(machine)
  asked.then(over, over)
  return asked
}
const askedFor = new Map<string, Promise<unknown>>()
/** And what is said to have been done, or not. */
export const updating = (name: string): Step => ({ what: name, was: 'updated' })

/** Where an update stands when there is a button to ask for it. */
const PRESSED: ReadonlySet<Standing> = new Set(['out', 'failed', 'cut-short', 'not-heard'])

function useOffer(empty = false) {
  const machines = useMachineList() as Updatable[] | undefined
  const now = useNow(15_000)
  const convex = useConvex()
  const kept = useSyncExternalStore(listen, readLater, () => '')
  const done = useSyncExternalStore(listen, readDone, () => '')
  const refusedNow = useSyncExternalStore(
    listen,
    () => refused,
    () => '',
  )
  const offer = machines ? offerOf(machines, now, done) : null
  // A refusal is of the press before it, and says nothing of an update that has got under way since
  const problem = offer && PRESSED.has(offer.is) ? refusedNow : ''
  return {
    offer,
    now,
    // Keep a first visit quiet, except where the button needs details or a warning.
    compact: empty && offer?.is === 'out' && !problem && !offer.m.runs?.length,
    problem,
    /** Whether the bar is put off. Updates in progress and failures stay visible. */
    putOff: offer?.is === 'out' && !problem && isLater(kept, offer.to),
    press: (m: Updatable) => {
      used('upgrade_pressed')
      refused = ''
      tell()
      askUpdate(convex, m.id).catch((err: unknown) => {
        const why = notDone(err, updating(m.name))
        refused = why
        tell()
        // Said in the bar where that is there, once it is drawn, and otherwise over whatever the person is at:
        // taken to the bar, they lost the view they were in and what they were typing in it
        setTimeout(() => {
          if (!document.getElementById(SAID_ID)) say(why, 'error')
        }, 0)
      })
    },
  }
}

const SAID_ID = 'it-update'
/** The bar goes at a press in it, and the keys go to the button that says the same in the top bar, or where there is none to the first there is in the view. */
function fromBar() {
  setTimeout(() => (document.querySelector<HTMLElement>('.update-top') ?? document.querySelector<HTMLElement>('main button:not(:disabled)'))?.focus(), 0)
}
/** Brings the bar up over Pages, with the keys on it. */
function toBar() {
  putOff('')
  navigate('/')
  setTimeout(() => document.getElementById(SAID_ID)?.focus(), 0)
}

// ---------- the bar over the grid ----------

export function stopWarning(m: Updatable): string {
  const runs = m.runs?.length ?? 0
  return runs ? `Updating now stops ${runs === 1 ? 'an agent' : `${runs} agents`} that It started.` : ''
}

/** Whether the update is over and this tab still has the site of the version before, which only loading it again changes. */
const isStale = ({ is, to }: Offer): boolean => is === 'done' && newer(to, version)

/** What the bar says: a few words that stand out, and a sentence after them. */
function wordsOf(offer: Offer): [string, string] {
  const { m, is, to } = offer
  const name = theirs(m.name)
  const on = m.runsIt ? '' : ` on ${name}`
  switch (is) {
    case 'out':
      return [
        m.runsIt ? 'A new version of It is out' : `${name} can update to It ${to}`,
        m.runs?.length ? '' : `${m.runsIt ? `${m.connectorVersion} to ${to}` : `That machine has ${m.connectorVersion}`}. Your pages stay as they are.`,
      ]
    case 'working':
    case 'restarting':
      return [`Updating It${on} to ${to}…`, 'This goes on by itself.']
    case 'installed':
      return [`It ${to} is installed${on}`, `Restart It on ${name} to finish.`]
    case 'done':
      return [`It is updated to ${to}`, isStale(offer) ? 'Reload this tab to use it.' : '']
    case 'not-heard':
      return [`It ${to} is installed and has not started`, `Run \`it service logs\` on ${name} to see why.`]
    default:
      return ['The update did not finish', `${name} still runs ${m.connectorVersion}. ${(is === 'failed' && m.upgrade?.why) || ''}`.trim()]
  }
}

function Bar({ empty }: { empty?: boolean }) {
  const { offer, now, problem, putOff: hidden, compact, press } = useOffer(empty)
  const bar = useRef<HTMLElement>(null)
  // Counted once a day at most, however often it is drawn (used.ts)
  useShown('upgrade_banner', offer?.is === 'out' && !hidden && !compact)
  if (!offer || hidden || compact) return null
  const { m, is, to } = offer
  const [lead, rest] = wordsOf(offer)
  const bad = problem !== '' || is === 'failed' || is === 'cut-short' || is === 'not-heard'
  const pressable = PRESSED.has(is)
  const warning = pressable ? stopWarning(m) : ''
  const detail = [problem || rest, warning].filter(Boolean).join(' ')
  const stale = isStale(offer)
  const on = isOnline(m, now)
  return (
    <section className="update-bar" id={SAID_ID} ref={bar} tabIndex={-1} aria-label="Update of It" data-is={is} data-more={bad || warning ? '' : undefined}>
      {(is === 'working' || is === 'restarting' || bad) && (
        <span className="update-sign" aria-hidden="true">
          <i className={bad ? 'update-dot' : 'update-turn'} />
        </span>
      )}
      {/* Polite, so that a reader hears it go from updating to done without being interrupted */}
      <p aria-live="polite">
        <b>{lead}</b> {detail && <span className="update-rest">{withCode(detail)} </span>}
        {is === 'out' && (
          <a className="update-link" href={`${STAR_URL}/releases/tag/v${to}`} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
            What’s new
          </a>
        )}
        {is === 'done' && !stale && (
          <button type="button" className="update-link" onClick={openWhatsNew}>
            What’s new
          </button>
        )}
      </p>
      {(is === 'out' || (is === 'done' && !stale)) && (
        <button
          type="button"
          className="update-later"
          onClick={() => {
            putOff(`${to} ${Date.now()}`, is === 'done' ? DONE : LATER)
            fromBar()
          }}
        >
          {is === 'done' ? 'Done' : 'Later'}
        </button>
      )}
      {pressable && (
        <button
          type="button"
          className="update-go"
          disabled={!on}
          title={on ? undefined : `${theirs(m.name)} is off`}
          onClick={() => {
            press(m)
            // The button goes as the update begins, and the keys stay on the bar that says so
            bar.current?.focus()
          }}
        >
          {warning ? 'Update anyway' : is !== 'out' ? 'Try again' : 'Update'}
        </button>
      )}
      {is === 'installed' && (
        <button type="button" className="update-go" onClick={() => navigate('/machines')}>
          Show how
        </button>
      )}
      {stale && (
        <button type="button" className="update-go" onClick={() => location.reload()}>
          Reload
        </button>
      )}
    </section>
  )
}

// ---------- the button in the top bar ----------

function TopButton({ barHere, empty }: { barHere: boolean; empty?: boolean }) {
  const { offer, putOff: hidden, compact, now, press } = useOffer(empty)
  const drawn = offer !== null && offer.is !== 'done' && (!barHere || hidden || compact)
  useShown('upgrade_banner', drawn && offer?.is === 'out')
  if (!offer || !drawn) return null
  const { m, is } = offer
  const working = is === 'working' || is === 'restarting'
  const word = is === 'out' ? 'Update' : working ? 'Updating…' : is === 'installed' ? 'Finish update' : 'Update failed'
  return (
    <button
      type="button"
      className="update-top"
      data-is={working ? 'working' : undefined}
      // Where the bar is too narrow for the word, the arrow stands for it
      aria-label={word}
      title={[...wordsOf(offer), PRESSED.has(is) && stopWarning(m)].filter(Boolean).join(' ').replaceAll('`', '')}
      onClick={() => {
        // Straight away where it costs nothing. Where it would stop an agent, and where there is more to say than fits here, the bar says so first
        if (is === 'out' && !m.runs?.length && isOnline(m, now)) press(m)
        else toBar()
      }}
    >
      {working ? <i className="update-turn" aria-hidden="true" /> : <Glyph name="up" size={14} />}
      <span className="update-top-word">{word}</span>
    </button>
  )
}

/** What asks in the top bar for this tab to be reloaded, left out while the bar over the grid asks for it. */
function NotInBar({ children }: { children: ReactNode }) {
  const { offer } = useOffer()
  return offer && isStale(offer) ? null : children
}
export const UnlessBarReloads = ({ barHere, children }: { barHere: boolean; children: ReactNode }) =>
  barHere ? (
    <Quietly instead={children}>
      <NotInBar>{children}</NotInBar>
    </Quietly>
  ) : (
    children
  )

/** The bar that says a newer It is out, over the grid on Pages. */
export const UpdateBar = (where: { empty?: boolean }) => (
  <Quietly>
    <Bar {...where} />
  </Quietly>
)
/** The button for it in the top bar, where the bar over the grid is not: on Pages once it was put off, and on the site's other parts but Machines, which has its own beside each machine. */
export const UpdateTop = (where: { barHere: boolean; empty?: boolean }) => (
  <Quietly>
    <TopButton {...where} />
  </Quietly>
)
