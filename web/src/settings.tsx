// The person's displays, and what It holds for them: adding a display, taking the records out,
// and erasing everything.

import { QUOTA, TAKES } from '@it/protocol'
import { useAction, useConvex, useMutation, useQuery } from 'convex/react'
import { ConvexError } from 'convex/values'
import qrcode from 'qrcode-generator'
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { version } from '../package.json'
import { About } from './about'
import { askNow, Unanswered } from './backend'
import { useChoices } from './composer-choices'
import { keepStay, stayKept } from './composer-data'
import { AsksMenu, FolderMenu, MachineMenu, type MenuName, ModelMenu, ModelSaid, machineSaid } from './composer-menus'
import { breakable, CODE_WAITS, Dialog, NO_CODE_NOW, useAsk, Why } from './dialog'
import { Glyph } from './glyphs'
import { keepLiveFirst, liveFirstNow } from './grid-data'
import {
  agentName,
  ago,
  api,
  doneLeaving,
  forgetAll,
  heardBy,
  type Id,
  NOT_YET_REVOKED,
  navigate,
  noteErased,
  refusal,
  renaming as refusedAs,
  serverNow,
  startLeaving,
  useBackendTakes,
  useNow,
  useOpener,
} from './lib'
import { LinkChoice, NetworkSwitch, NoAddress, OtherAddresses, PhoneNote, useNetwork, useWhere } from './network'
import { orWaits } from './notifications'
import { thisPairing } from './outbox'
import { NotYetHere, useUnreachable } from './pages'
import { goesAlong, type Paired, PairedBrowsers } from './paired'
import { pushSupport, turnOffPush, turnOnPush } from './push'
import { MediaGrants } from './recording'
import type { MachineRow } from './start-data'
import './pill.css'
import { current, signOut as endSession, recheck, spaced } from './session'
import { useConnected } from './workspace-data'

interface DisplayRow {
  id: string
  name: string
  named: boolean
  lastSeenAt: number
  push: boolean
  /** False for a display whose browser's pairing has ended. Said only where every display is listed. */
  paired?: boolean
  /** False for a display the person closed to agents. An earlier backend leaves it out. */
  agents?: boolean
  /** The page the display is locked to, or null. An earlier backend leaves it out. */
  lockedTo?: { id: string; slug: string; title: string } | null
}

/** A page a display can be locked to, as the list of pages gives it. */
interface Lockable {
  id: string
  title: string
  version?: number | null
  agent?: string | null
  machine?: string | null
  updatedAt?: number
}

/**
 * The pages a display can be locked to, each by its title, and where two share a title, with its
 * agent app, its machine and when it last changed beside it, so that the two can be told apart.
 */
export function lockChoices(pages: Lockable[], now: number): { id: string; said: string }[] {
  const titles = new Map<string, number>()
  for (const p of pages) titles.set(p.title, (titles.get(p.title) ?? 0) + 1)
  return pages.map((p) => ({
    id: p.id,
    said:
      (titles.get(p.title) ?? 0) > 1
        ? [p.title, agentName(p.agent ?? null), p.machine, p.updatedAt === undefined ? null : ago(p.updatedAt, now)].filter(Boolean).join(' · ')
        : p.title,
  }))
}

/** Turning notifications on here, refused in a sentence that says what stands in the way, and what to do, where they could not be turned on. */
function pushOn(convex: ReturnType<typeof useConvex>): Promise<void> {
  return turnOnPush(convex).then((r) => {
    if (r === 'on') return
    const said: Record<string, string> = {
      'Blocked in this browser’s settings': 'Notifications are blocked for It in this browser’s settings. Allow them there, then turn this on again.',
      'Not allowed': 'The browser was not allowed to show notifications. Allow them for It when it asks, or in its settings, then turn this on again.',
    }
    throw new ConvexError({ code: 'unavailable', message: said[r] ?? `${r}.` })
  })
}

/** What is said under a notifications switch where the browser has them blocked for It: turning it on cannot work until they are allowed there. */
const PUSH_BLOCKED = 'Blocked in this browser’s settings'

/**
 * One display in a list. The browser it is being read on may turn its own notifications on and
 * off and give itself a name. Naming another display and forgetting any are the owner's.
 * `along` says what forgetting it ends besides its own browser's pairing, when it ends more.
 * What is refused is said under its name, where it was asked, and every control is named with
 * the display's name, so that whoever hears them knows which display they change.
 */
function DisplayItem({
  d,
  here,
  owner,
  now,
  along = '',
  pages,
}: {
  d: DisplayRow
  here: boolean
  owner: boolean
  now: number
  along?: string
  /** The pages a display can be locked to, where the owner is offered that. */
  pages?: Lockable[]
}) {
  const [error, act] = useAct()
  const [ask, asking] = useAsk()
  const refused = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (error) refused.current?.scrollIntoView?.({ block: 'nearest' })
  }, [error])
  const convex = useConvex()
  const rename = useMutation(api.displays.rename)
  const forget = useMutation(api.displays.forget)
  const allowAgents = useMutation(api.displays.allowAgents)
  const lock = useAction(api.displays.lock)
  const unlock = useMutation(api.displays.unlock)
  const lockable = useBackendTakes(TAKES.displayLock)
  // Offered only where the backend has the switch: one whose functions are older has none
  const switchable = useBackendTakes(TAKES.agentsSwitch)
  const [name, setName] = useState<string | null>(null)
  const renaming = useOpener<HTMLButtonElement>(name !== null)
  const support = pushSupport()
  return (
    <li className="row row--display">
      {name !== null ? (
        <form
          className="inline row-main"
          onSubmit={(e) => {
            e.preventDefault()
            void act(refusedAs(rename({ displayId: d.id as Id<'displays'>, name }), name).then(() => setName(null)))
          }}
        >
          <input
            // biome-ignore lint/a11y/noAutofocus: opened by the person a moment ago
            autoFocus
            aria-label="Display name"
            placeholder="Kitchen TV"
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setName(null)}
          />
          <button type="submit" disabled={!name.trim()}>
            Save
          </button>
          <button type="button" className="link" onClick={() => setName(null)}>
            Cancel
          </button>
        </form>
      ) : (
        <span className="row-main">
          <span className="row-name">
            {d.name}
            {here && <span className="chip quiet">This display</span>}
            {d.paired === false && (
              <span className="chip quiet" title="Its browser’s pairing has ended. It shows nothing until that browser is paired again.">
                Not paired
              </span>
            )}
            {switchable && d.agents === false && (
              <span className="chip quiet" title="Agents may not show pages or send notifications here.">
                Closed to agents
              </span>
            )}
          </span>
          <span className="row-sub">
            {here ? 'Open now' : d.paired === false ? 'Shows nothing until its browser is paired again' : `Last open ${ago(d.lastSeenAt, now)}`}
            {/* Said beside when it was open, and not as another mark beside its name, where there is seldom room for it */}
            {lockable && d.lockedTo && <span title="It keeps to this page, and agents show no other page here."> · Locked to “{d.lockedTo.title}”</span>}
          </span>
        </span>
      )}
      <span className="row-actions">
        {(owner || here) && name === null && (
          <button ref={renaming} type="button" className="link" aria-label={`Rename ${d.name}`} onClick={() => setName(d.named ? d.name : '')}>
            Rename
          </button>
        )}
        {owner && (
          <button
            type="button"
            className="link danger"
            aria-label={`Forget ${d.name}`}
            onClick={async () => {
              const said = [
                here
                  ? 'This browser is signed out, and has to be paired again before it can be used.'
                  : 'It is signed out, and pages open on it stop working, usually at once. It has to be paired again before it can be used.',
                along,
              ]
              const title = here ? 'Forget this display?' : `Forget “${d.name}”?`
              if (await ask({ title, said: said.filter(Boolean).join(' '), act: 'Forget', danger: true }))
                void act(forget({ displayId: d.id as Id<'displays'> }))
            }}
          >
            Forget
          </button>
        )}
      </span>
      {/* What was refused, under its name and before its settings, and brought into sight */}
      {error && (
        <p ref={refused} className="error row-error" role="alert">
          {error}
        </p>
      )}
      {/* What can be set for the display, a line each under its name */}
      <div className="row-settings">
        {here && support !== 'unsupported' && (
          <label className="switch">
            {/* What has to be done first is said where it can be read: an iPhone has no pointer to rest on a title */}
            <span className="switch-text">
              Notifications
              {support === 'needs-install' && <small className="switch-sub">On an iPhone or iPad, add this site to the Home Screen first</small>}
              {support === 'denied' && !d.push && <small className="switch-sub">{PUSH_BLOCKED}</small>}
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label={`Notifications, ${d.name}`}
              aria-checked={d.push}
              checked={d.push}
              onChange={() => {
                // Turned off for the session that asked, and for no later one
                const began = thisPairing()
                return act(d.push ? turnOffPush(convex, () => thisPairing() === began) : pushOn(convex), !d.push)
              }}
            />
          </label>
        )}
        {switchable && (owner || here) && d.agents !== undefined && (
          <label className="switch" title="Whether agents may show pages and send notifications here. A page already open here stays as it is.">
            <span>Open to agents</span>
            <input
              type="checkbox"
              role="switch"
              aria-label={`Open to agents, ${d.name}`}
              aria-checked={d.agents}
              checked={d.agents}
              onChange={() => act(allowAgents({ displayId: d.id as Id<'displays'>, allowed: !d.agents }))}
            />
          </label>
        )}
        {lockable && owner && pages && d.paired !== false && d.lockedTo !== undefined && (
          <label className="switch lock-pick" title="Lock this display to a page: it keeps to that page, and agents show no other page there">
            <span>Locked to</span>
            <select
              aria-label={`Locked to, ${d.name}`}
              value={d.lockedTo?.id ?? ''}
              onChange={(e) =>
                act(
                  e.target.value
                    ? lock({ displayId: d.id as Id<'displays'>, artifactId: e.target.value as Id<'artifacts'> }).then((r) =>
                        r.revoked ? undefined : Promise.reject(new ConvexError({ code: 'unavailable', message: NOT_YET_REVOKED })),
                      )
                    : unlock({ displayId: d.id as Id<'displays'> }),
                )
              }
            >
              <option value="">No page</option>
              {lockChoices(
                pages.filter((p) => p.version !== null || p.id === d.lockedTo?.id),
                now,
              ).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.said}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {asking}
    </li>
  )
}

/** What the settings of a display locked to a page say of it: the page, the way back to it, and unlocking it. */
function LockedHere({
  display,
  lockedTo,
  act,
}: {
  display: DisplayRow
  lockedTo: { slug: string; title: string }
  act: (p: Promise<unknown>) => Promise<void>
}) {
  const unlock = useMutation(api.displays.unlock)
  return (
    <p className="notice" role="status">
      <span>This display is locked to “{lockedTo.title}”: it keeps to that page, and agents show no other page here.</span>
      <button type="button" onClick={() => navigate(`/p/${encodeURIComponent(lockedTo.slug)}`)}>
        Back to the page
      </button>
      <button type="button" onClick={() => void act(unlock({ displayId: display.id as Id<'displays'> }))}>
        Unlock
      </button>
    </p>
  )
}

/** Says what went wrong with the last thing asked, until something asked after it works. `asksPerson` is for what the browser asks the person about first. */
function useAct(): [string, (p: Promise<unknown>, asksPerson?: boolean) => Promise<void>] {
  const [error, setError] = useState('')
  const act = (p: Promise<unknown>, asksPerson = false) =>
    orWaits(p, asksPerson).then(
      () => setError(''),
      (err) => setError(refusal(err).message),
    )
  return [error, act]
}

/** Every display there is, for the owner: each can be named or forgotten, and another can be added. */
export function Displays({ thisDisplay }: { thisDisplay?: string }) {
  const displays = useQuery(api.displays.list, {}) as DisplayRow[] | undefined
  // Forgetting a display ends the pairing of the browser that is that display, and with it what that browser let in
  const paired = useQuery(api.sessions.list, {}) as Paired[] | undefined
  const me = paired?.find((s) => s.mine)?.id
  // And so does forgetting one whose browser signed itself out: what that browser let in stayed then, and goes now
  const left = useQuery(api.sessions.leftBehind, {}) as { display: string; along: Paired['along'] }[] | undefined
  // The pages a display can be locked to
  const pages = useQuery(api.artifacts.list, {}) as Lockable[] | undefined
  const alongWith = (display: string) =>
    goesAlong(paired?.find((s) => s.displays.some((d) => d.id === display))?.along ?? left?.find((l) => l.display === display)?.along, me)
  const now = useNow()
  const [adding, setAdding] = useState(false)
  const done = useCallback(() => setAdding(false), [])
  // Forget also ends descendants. Their counts must be known before its confirmation is offered.
  if (displays === undefined || paired === undefined || left === undefined)
    return <NotYetHere className="list-view" title="Displays" comes="Your displays are shown" />
  return (
    <main className="list-view">
      <header className="list-head">
        <h2>Displays</h2>
        <button type="button" className="primary" onClick={() => setAdding(true)}>
          Add a display
        </button>
      </header>
      <ul className="rows panel">
        {/* The display it is read on first, where it is found without looking for it */}
        {[...displays.filter((d) => d.id === thisDisplay), ...displays.filter((d) => d.id !== thisDisplay)].map((d) => (
          <DisplayItem key={d.id} d={d} here={d.id === thisDisplay} owner now={now} along={alongWith(d.id)} pages={pages} />
        ))}
      </ul>
      <Network />
      <Links />
      <PairedBrowsers />
      {adding && <AddDisplay onClose={done} displays={displays} />}
    </main>
  )
}

/**
 * Who can reach It, for the owner to choose here: this computer only, anyone on the network its
 * machine is on, or the person's tailnet alone. Until now that was a command at a terminal, which
 * someone adding a phone had to go and find. Left out where the service says too little of
 * itself to offer it, as one of an earlier It does.
 */
function Network() {
  const net = useNetwork()
  if (!net.offered) return null
  return (
    <section>
      <div className="section-head">
        <h3>Network</h3>
      </div>
      <div className="panel panel-pad">
        <NetworkSwitch />
        {net.addresses.length > 0 && (
          <p className="panel-said">
            Another device opens It at <span className="mono">{net.addresses[0]}</span>
            {net.addresses.length > 1 ? `, or at one of ${net.addresses.length - 1} more that “Add a display” lists.` : '.'}
          </p>
        )}
        <PhoneNote className="panel-said" />
      </div>
    </section>
  )
}

/**
 * Where the links agents give are, beside who can reach It, since that is what decides which
 * places there are. A browser is paired for the address it opened It at, which is said here so
 * that a link at another place is opened where it shows something. Left out where the backend
 * says nothing of links, as one of an earlier It does.
 */
function Links() {
  const said = useQuery(api.network.get, {}) as { links?: unknown } | undefined
  if (!said?.links) return null
  return (
    <section>
      <div className="section-head section-head--why">
        <h3>Links agents give</h3>
        <Why about="Links agents give">
          The address in the link an agent gives you for a page. A browser is paired for one address, so open the link in a browser that was paired at it.
        </Why>
      </div>
      <div className="panel panel-pad">
        <LinkChoice />
      </div>
    </section>
  )
}

/** How long a code to pair with lasts when the backend does not say. */
const CODE_MS = 10 * 60_000

/**
 * Adding a display: the backend makes a code that pairs one browser as a screen, once. It is
 * shown as an address to open on the other screen, as a QR code of that address, and in
 * letters to type there. The address is the machine's own on the person's network, which the
 * site is told once the network is on; until then the panel says how to turn it on, and the
 * address appears by itself when that is done.
 */
function AddDisplay({ onClose, displays = [] }: { onClose: () => void; displays?: DisplayRow[] }) {
  const convex = useConvex()
  const where = useWhere()
  const [made, setMade] = useState<{ code: string; expiresAt: number } | null>(null)
  // The displays there were when the code was made: one more since is the screen it paired, and
  // the code, which works once, is shown no longer. (Or another screen paired by another code
  // meanwhile, which the person would be as glad to hear of.)
  const before = useRef<Set<string> | null>(null)
  if (made && before.current === null) before.current = new Set(displays.map((d) => d.id))
  const paired = before.current ? displays.find((d) => !before.current!.has(d.id)) : undefined
  const [error, setError] = useState('')
  const now = useNow(5_000)
  const add = useCallback(async () => {
    try {
      const r: { code: string; expiresAt?: number } = await convex.mutation(api.sessions.inviteScreen, {})
      setMade({ code: r.code, expiresAt: typeof r.expiresAt === 'number' ? r.expiresAt : serverNow() + CODE_MS })
      setError('')
    } catch (err) {
      setError(refusal(err).message)
    }
  }, [convex])
  // A code is made as the dialog opens: opening it is the asking. It is asked for only once It is
  // there, so that a dialog closed again while it was away leaves no code to be made that nobody is shown
  const connected = useConnected()
  const unreachable = useUnreachable()
  const asked = useRef(false)
  useEffect(() => {
    if (asked.current || !connected) return
    asked.current = true
    void add()
  }, [add, connected])
  const ranOut = made !== null && made.expiresAt <= now
  const address = made && where.address ? `${where.address}/pair#${encodeURIComponent(made.code)}` : null
  return (
    <Dialog title="Add a display" onClose={onClose} className="pairing">
      {paired ? (
        <p className="modal-lede" role="status">
          {`${paired.name} is paired as a screen. Give it a name of its own with Rename, under Displays.`}
        </p>
      ) : ranOut ? (
        <>
          <p className="modal-lede">That code has run out.{unreachable && ` ${NO_CODE_NOW}`}</p>
          <button type="button" className="primary" disabled={!connected} onClick={() => void add()}>
            Make another
          </button>
        </>
      ) : !made ? (
        // Refused, it can be asked for again from here, and the dialog is not left with nothing to do in it
        error ? (
          <button type="button" className="primary" disabled={!connected} onClick={() => void add()}>
            Try again
          </button>
        ) : (
          <p className="modal-lede">{unreachable ? CODE_WAITS : 'Making a code…'}</p>
        )
      ) : address ? (
        <>
          {displays.length >= QUOTA.displays && <FullOfDisplays />}
          <p className="modal-lede">Scan this on the other screen, or open the address there.</p>
          <Qr text={address} />
          <p className="mono pair-address">{breakable(address)}</p>
          <OtherAddresses where={where} />
          <p className="pair-or">
            Or open <span className="mono">{breakable(where.address ?? '')}</span> and type
          </p>
          <p className="mono pair-code">{spaced(made.code)}</p>
          <PhoneNote />
        </>
      ) : (
        <>
          {displays.length >= QUOTA.displays && <FullOfDisplays />}
          <NoAddress where={where} />
          <p className="pair-or">
            A browser on this machine can use <span className="mono">{location.origin}</span> with
          </p>
          <p className="mono pair-code">{spaced(made.code)}</p>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="modal-actions">
        <button type="button" onClick={onClose}>
          {made ? 'Done' : 'Close'}
        </button>
        {made && !ranOut && !paired && (
          <span className="modal-sub">
            This code pairs one screen, once, within ten minutes. That screen can open and answer every page, so pair only your own.
          </span>
        )}
      </div>
    </Dialog>
  )
}

/** Said where a code is given while It has the most displays it keeps: the screen paired with it is refused until one is forgotten. */
function FullOfDisplays() {
  return (
    <p className="modal-lede error" role="status">
      {`It has ${QUOTA.displays} displays, the most it keeps, so the screen this code pairs is refused until you forget one you no longer use, under Displays.`}
    </p>
  )
}

/** A QR code, drawn dark on white whatever the site's own colours are, since that is what a camera reads best. */
function Qr({ text }: { text: string }) {
  const { size, squares } = useMemo(() => {
    const qr = qrcode(0, 'M')
    qr.addData(text)
    qr.make()
    const size = qr.getModuleCount()
    let squares = ''
    for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) if (qr.isDark(row, col)) squares += `M${col} ${row}h1v1h-1z`
    return { size, squares }
  }, [text])
  // The empty margin a reader needs around the code to find it
  const edge = 4
  return (
    <svg
      className="qr"
      viewBox={`${-edge} ${-edge} ${size + 2 * edge} ${size + 2 * edge}`}
      role="img"
      aria-label="QR code of the address"
      shapeRendering="crispEdges"
    >
      <rect x={-edge} y={-edge} width={size + 2 * edge} height={size + 2 * edge} fill="#fff" />
      <path d={squares} fill="#000" />
    </svg>
  )
}

/** One switch on a line of its own, by its name, with what stands in its way under the name where something does. */
function SwitchRow({ name, on, onChange, title, sub }: { name: string; on: boolean; onChange: () => void; title?: string; sub?: string }) {
  return (
    <li className="row">
      <label className="switch switch--row" title={title}>
        {sub ? (
          <span className="switch-text">
            <span className="row-name">{name}</span>
            <small className="switch-sub">{sub}</small>
          </span>
        ) : (
          <span className="row-name">{name}</span>
        )}
        <input type="checkbox" role="switch" aria-checked={on} checked={on} onChange={onChange} />
      </label>
    </li>
  )
}

/**
 * What the person chose for Pages, at the top of the owner's Settings: whether the cards whose
 * agent is at work and the cards that need the person come before the rest, whether the person
 * stays on Pages when something starts, and whether this browser is notified when a page needs
 * them. The first two are kept in this browser, and read by Pages when it is next drawn; in a
 * browser that keeps nothing they hold for as long as Settings is open. The third is this
 * display's notifications, as its row under This browser and on the Displays page have them.
 */
function PagesChoices({ display, act }: { display: DisplayRow | null; act: (p: Promise<unknown>, asksPerson?: boolean) => Promise<void> }) {
  const convex = useConvex()
  const [first, setFirst] = useState(() => liveFirstNow())
  const [stay, setStay] = useState(() => stayKept())
  const support = pushSupport()
  return (
    // Named as every other group of Settings is, over the panel it names
    <section>
      <h3>Pages</h3>
      <ul className="rows panel">
        <SwitchRow
          name="Working and Needs you first"
          on={first}
          onChange={() => {
            keepLiveFirst(!first)
            setFirst(!first)
          }}
        />
        <SwitchRow
          name="Stay on Pages when something starts"
          on={stay}
          onChange={() => {
            keepStay(!stay)
            setStay(!stay)
          }}
        />
        {display && support !== 'unsupported' && (
          <SwitchRow
            name="Notify when a page needs you"
            on={display.push}
            title={support === 'needs-install' ? 'On an iPhone or iPad, add this site to the Home Screen first' : undefined}
            sub={support === 'denied' && !display.push ? PUSH_BLOCKED : undefined}
            onChange={() => {
              // Turned off for the session that asked, and for no later one
              const began = thisPairing()
              void act(display.push ? turnOffPush(convex, () => thisPairing() === began) : pushOn(convex), !display.push)
            }}
          />
        )}
      </ul>
    </section>
  )
}

/**
 * What new pages start with, at the top of the owner's Settings: the composer's own controls for
 * what is remembered from one start to the next, which are the model with its effort, how it
 * asks, the machine and the folder. They change the same remembered choices the composer does.
 */
function StartsWith() {
  const machines = useQuery(api.machines.list, {}) as MachineRow[] | undefined
  const now = useNow(5_000)
  if (!machines?.length) return null
  return <StartsRow machines={machines} now={heardBy(now)} />
}
function StartsRow({ machines, now }: { machines: MachineRow[]; now: number }) {
  const c = useChoices(machines, now)
  const [menu, setMenu] = useState<MenuName | null>(null)
  const anchors = useRef<Partial<Record<MenuName, HTMLElement | null>>>({})
  const close = (refocus: boolean) => {
    const was = menu
    setMenu(null)
    if (refocus && was) anchors.current[was]?.focus()
  }
  const named = useId()
  // Named by its kind and then by what is chosen, as the composer's are (composer.tsx)
  const control = (name: MenuName, className: string, label: string, inner: ReactNode, more: { lit?: boolean; danger?: boolean } = {}) => (
    <>
      <span hidden id={`${named}${name}-kind`}>
        {label}:
      </span>
      <button
        type="button"
        id={`${named}${name}`}
        className={className}
        ref={(el) => {
          anchors.current[name] = el
        }}
        data-menu={name}
        aria-haspopup="menu"
        aria-expanded={menu === name}
        aria-labelledby={`${named}${name}-kind ${named}${name}`}
        data-lit={more.lit ? '' : undefined}
        data-danger={more.danger ? '' : undefined}
        onClick={() => setMenu((was) => (was === name ? null : name))}
      >
        {inner}
        <Glyph name="down" size={15} className="cp-down" />
      </button>
    </>
  )
  const props = { c, anchor: menu ? (anchors.current[menu] ?? null) : null, below: true, onClose: close }
  return (
    <section className="starts">
      <h3 className="starts-name">New pages start with</h3>
      <div className="starts-row">
        {control('model', 'cp-b', 'Model', <ModelSaid c={c} />, { lit: c.lit === 'model' })}
        {c.asking && control('asks', 'cp-b cp-asks', 'How it asks', <span>{c.asking.name}</span>, { danger: c.asking.never })}
        {c.notice && (
          <span className="cp-note" role="status">
            <span>{c.notice.text}</span>
            <button type="button" onClick={c.notice.undo}>
              Undo
            </button>
          </span>
        )}
        <span className="cp-grow" />
        {control('machine', 'cp-w', 'Machine', <span className="cp-cut">{machineSaid(c, now)}</span>, { lit: c.lit === 'machine' })}
        {control(
          'folder',
          'cp-w cp-w--path',
          'Folder',
          <span className="cp-path" title={c.folder || undefined}>
            <bdi>{c.folder || 'no folder'}</bdi>
          </span>,
        )}
      </div>
      {menu === 'model' && <ModelMenu {...props} />}
      {menu === 'asks' && <AsksMenu {...props} />}
      {menu === 'machine' && <MachineMenu {...props} />}
      {menu === 'folder' && <FolderMenu {...props} />}
    </section>
  )
}

/** What the person types to confirm, which is also the word the backend asks for with a request of that weight. */
const PHRASE = 'erase everything'
/** Said where It could not be reached to erase everything: nothing was asked of it, and nothing will be once it is back. */
const NOT_ERASED = 'It could not be reached, so nothing was erased. Try again when it is back.'
/** Said where It was lost between being asked and answering. Where it did erase everything, this browser is signed out once it is back. */
const MAYBE_ERASED = 'It stopped answering, so it is not known whether everything was erased. Look again when it is back.'

export function Settings({
  user,
  owner,
  display,
  onSignOut,
  starting = false,
}: {
  user: string
  owner: boolean
  display: DisplayRow | null
  onSignOut: () => void
  /** Whether the owner starts agents from Pages here, which has settings of its own at the top. */
  starting?: boolean
}) {
  const convex = useConvex()
  const now = useNow()
  const [rowError, act] = useAct()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [typed, setTyped] = useState('')

  const [downloadNote, setDownloadNote] = useState('')
  // Why the download did not start, said under its button, where it was pressed
  const [downloadError, setDownloadError] = useState('')
  const preparing = useRef<AbortController | null>(null)
  useEffect(() => () => preparing.current?.abort(), [])
  const download = async () => {
    const stop = new AbortController()
    preparing.current = stop
    const began = current().session
    setBusy(true)
    setDownloadNote('')
    setDownloadError('')
    try {
      const response = await fetch('/session/export/start', {
        method: 'POST',
        headers: { 'x-it-site': '1', 'content-type': 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify({ session: began }),
        signal: stop.signal,
      })
      const answer = await response.json()
      stop.signal.throwIfAborted()
      if (current().session !== began) return
      if (!response.ok) throw new Error(answer.error || 'The download could not start. Try again shortly.')
      if (typeof answer.download !== 'string' || !/^\/session\/export\/[a-f0-9]{48}$/.test(answer.download)) throw new Error('The download could not start.')
      const link = Object.assign(document.createElement('a'), { href: answer.download, download: '' })
      document.body.append(link)
      link.click()
      link.remove()
      setDownloadNote('Check Downloads in your browser for progress or to cancel. If the download fails, discard any partial file and try again.')
    } catch (err) {
      // A request that never reached It is the browser's own words, as "Failed to fetch": said as what it means
      if (!stop.signal.aborted)
        setDownloadError(
          err instanceof TypeError
            ? 'It could not be reached, so the download did not start. Try again when it is back.'
            : err instanceof Error
              ? err.message
              : 'The download could not start. Try again shortly.',
        )
    } finally {
      if (!stop.signal.aborted) setBusy(false)
      if (preparing.current === stop) preparing.current = null
    }
  }
  const erase = async () => {
    setBusy(true)
    setError('')
    try {
      // From here this browser is on its way out by its own doing: the rest of the site must
      // not sign it out from under the steps that follow
      startLeaving()
      // Whose records are erased is fixed now: the person this browser was paired for when they
      // confirmed. The backend refuses a request that names anyone but whoever is asking.
      const began = thisPairing()
      // Now or not at all: it cannot be undone, so it is never kept to be done once It is back
      await askNow(convex, api.account.requestDeletion, { confirm: PHRASE, user })
      // Everything It held is being erased. What this browser kept goes at once: which display
      // it is, what was done on a page and not yet sent, and the rest. Nothing that is still
      // under way for the person keeps any of it again, and the browser's other tabs are told.
      // The answer may come late, after It was set up again and this browser paired anew in
      // another tab: what is here is then the new person's, and only what was kept under the
      // erased person's id goes
      forgetAll(user)
      noteErased(false)
      // This browser's session went with everything else. It is ended here as well, so that the
      // browser lets go of its cookie, unless the browser has been paired again meanwhile
      const still = thisPairing() === began
      const out = !still || (await endSession())
      // And whatever the site wrote here while it was still on screen goes with the rest
      if (!current().paired) forgetAll(user)
      // Said in every tab of the browser, and after a reload, where it is still the erased person's
      if (still && !current().paired) noteErased()
      // The backend could not be reached to end it: the session is over there all the same, and the site finds that out for itself
      if (!out) {
        doneLeaving()
        void recheck()
      }
    } catch (err) {
      doneLeaving()
      setError(!(err instanceof Unanswered) ? refusal(err).message : err.sent ? MAYBE_ERASED : NOT_ERASED)
      setBusy(false)
    }
  }
  const [erasing, setErasing] = useState(false)
  const closeErase = useCallback(() => {
    setErasing(false)
    setTyped('')
  }, [])
  return (
    <main className="list-view">
      <header className="list-head">
        <h2>Settings</h2>
      </header>
      {starting && owner && <StartsWith />}
      {starting && <PagesChoices display={display} act={act} />}
      {/* A display locked to a page leads back to it from here, and to nowhere else, and is unlocked here */}
      {display?.lockedTo && <LockedHere display={display} lockedTo={display.lockedTo} act={act} />}
      {rowError && (
        <p className="error" role="alert">
          {rowError}
        </p>
      )}
      <section>
        <h3>This browser</h3>
        <ul className="rows panel">
          {display && <DisplayItem d={display} here owner={false} now={now} />}
          <li className="row">
            {/* What a screen may do is said where it can be read: what a browser paired as one can do is not to be looked for */}
            {owner ? (
              <span className="row-main row-main--why">
                <Why about="Paired as yours" tail={<span className="row-name">Paired as yours</span>}>
                  Everything on the site can be done from here.
                </Why>
              </span>
            ) : (
              <span className="row-main">
                <span className="row-name">Paired as a screen</span>
                <span className="row-sub">It can open every page and answer on it.</span>
              </span>
            )}
            <span className="row-actions">
              <button type="button" onClick={onSignOut}>
                Sign out
              </button>
            </span>
          </li>
        </ul>
      </section>
      <MediaGrants user={user} />
      {owner && (
        <>
          <section>
            <h3>Data</h3>
            <ul className="rows panel">
              <li className="row">
                <span className="row-main">
                  <span className="row-name">Records</span>
                  <span className="row-sub">Pages, their state and what was done on them, as JSON. The files are not in it.</span>
                </span>
                <span className="row-actions">
                  <button type="button" disabled={busy} onClick={() => void download()}>
                    Download my data
                  </button>
                </span>
              </li>
              <li className="row">
                <span className="row-main">
                  <span className="row-name">Erase everything</span>
                  <span className="row-sub">Every page, file and record, and every pairing.</span>
                </span>
                <span className="row-actions">
                  <button type="button" className="danger" onClick={() => setErasing(true)}>
                    Erase…
                  </button>
                </span>
              </li>
            </ul>
            {downloadNote && <p role="status">{downloadNote}</p>}
            {downloadError && (
              <p className="error" role="alert">
                {downloadError}
              </p>
            )}
          </section>
          <About />
        </>
      )}
      {error && !erasing && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <p className="list-foot">
        <span>{`It ${version}`}</span>
        <a href="/LICENSE.md" target="_blank" rel="noreferrer">
          License
        </a>
        <a href="/THIRD_PARTY_NOTICES.md" target="_blank" rel="noreferrer">
          Third-party notices
        </a>
      </p>
      {erasing && (
        <Dialog title="Erase everything" onClose={closeErase}>
          <p className="modal-lede">
            This removes every page, its files and every record of them, and signs out every display and machine. It cannot be undone. Afterwards, run{' '}
            <code>it setup</code> to use It again.
          </p>
          {/* What to type, where it stays in sight while it is typed */}
          <p className="modal-sub erase-type" aria-hidden="true">
            Type <b>{PHRASE}</b> to confirm.
          </p>
          {/* Enter erases once the words are right, so that a phone's keyboard need not be put away to reach the button */}
          <form
            className="inline erase-confirm"
            onSubmit={(e) => {
              e.preventDefault()
              if (!busy && typed.trim().toLowerCase() === PHRASE) void erase()
            }}
          >
            <input
              autoFocus
              aria-label={`Type ${PHRASE} to confirm`}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              enterKeyHint="done"
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
            />
            <button type="submit" className="danger solid" disabled={busy || typed.trim().toLowerCase() !== PHRASE}>
              Erase everything
            </button>
          </form>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </Dialog>
      )}
    </main>
  )
}
