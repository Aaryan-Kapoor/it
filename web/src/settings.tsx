// The person's displays, and what It holds for them: adding a display, taking the records out,
// and erasing everything.

import { QUOTA, TAKES } from '@it/protocol'
import { useConvex, useMutation, useQuery } from 'convex/react'
import { ConvexError } from 'convex/values'
import qrcode from 'qrcode-generator'
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { version } from '../package.json'
import { About } from './about'
import { Aloud } from './aloud'
import { type Act, giveName, handsOn, orLetGo, useAct, useChosen, useLock } from './asked'
import { askNow } from './backend'
import { useChoices } from './composer-choices'
import { anyStarts, keepStay, startBlocked, stayKept } from './composer-data'
import { AsksMenu, FolderMenu, MachineMenu, MachineSaid, type MenuName, ModelMenu, ModelSaid, NoAppSaid, opens } from './composer-menus'
import { breakable, Copyable, Dialog, useAsk, useTaking, Why } from './dialog'
import { Glyph } from './glyphs'
import { byCardName, keepLiveFirst, liveFirstNow } from './grid-data'
import { useMachineList } from './heard'
import { composing } from './keys'
import { usePageList } from './lately'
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
  opensChosen,
  refusal,
  startLeaving,
  switchMade,
  useBackendTakes,
  useNow,
  useOpener,
} from './lib'
import { Full, LinkChoice, NetworkSwitch, NoAddress, NoCode, OtherAddresses, PhoneNote, useCode, useNetwork, useWhere } from './network'
import { say } from './notifications'
import { thisPairing } from './outbox'
import { NotYetHere } from './pages'
import { goesAlong, type Paired, PairedBrowsers } from './paired'
import { answerPush, NOT_SECURE, notSecure, OVERTAKEN, pushAsksFirst, pushRefused, pushSupport, turnOffPush, turnOnPush } from './push'
import { useKept } from './quietly'
import { MediaGrants } from './recording'
import type { MachineRow } from './start-data'
import './pill.css'
import { current, signOut as endSession, recheck, spaced } from './session'
import { theirs } from './theirs'
import { SENDING_SAID_MS } from './workspace-words'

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
  /** Whether its lock ended because its page was deleted, and no other page has come up there since. An earlier backend leaves it out where every display is listed. */
  lockEnded?: boolean
}

/** A page a display can be locked to, as the list of pages gives it. */
interface Lockable {
  id: string
  title: string
  version?: number | null
  agent?: string | null
  machine?: string | null
  updatedAt?: number
  workspace?: string | null
  face?: boolean
}

/**
 * The pages a display can be locked to, each by its name, and where two share a name, with its
 * agent app, its machine and when it last changed beside it, so that the two can be told apart.
 */
export function lockChoices(pages: Lockable[], now: number): { id: string; said: string }[] {
  const titles = new Map<string, number>()
  for (const p of pages) titles.set(p.title, (titles.get(p.title) ?? 0) + 1)
  return pages.map((p) => ({
    id: p.id,
    said:
      (titles.get(p.title) ?? 0) > 1
        ? [theirs(p.title), agentName(p.agent ?? null), p.machine && theirs(p.machine), p.updatedAt === undefined ? null : ago(p.updatedAt, now)]
            .filter(Boolean)
            .join(' · ')
        : p.title,
  }))
}

/** Turning notifications on here, refused in a sentence that says what stands in the way, and what to do, where they could not be turned on. */
function pushOn(convex: ReturnType<typeof useConvex>): Promise<void> {
  return turnOnPush(convex).then((r) => {
    if (r === OVERTAKEN) return
    if (r === 'on') return answerPush(true)
    throw new ConvexError({ code: 'unavailable', message: pushRefused(r) })
  })
}
/** Turning them off here, for the session that asked and for no later one. It is a no, and the bar does not ask past it. */
function pushOff(convex: ReturnType<typeof useConvex>): Promise<void> {
  const began = thisPairing()
  answerPush(false)
  return turnOffPush(convex, () => thisPairing() === began)
}

/** What is said under a notifications switch where the browser has them blocked for It: turning it on cannot work until they are allowed there. */
const PUSH_BLOCKED = 'Blocked in this browser’s settings'
/** And what has to be done first on an iPhone or an iPad. */
const PUSH_NEEDS_INSTALL = 'On an iPhone or iPad, add this site to the Home Screen first'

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
  awake = false,
}: {
  d: DisplayRow
  here: boolean
  owner: boolean
  now: number
  along?: string
  /** The pages a display can be locked to, where the owner is offered that. */
  pages?: Lockable[]
  /** Whether it has the site open and in view now, where that is known of another display than this one. */
  awake?: boolean
}) {
  const { act, refused, forget: forgetRefusal } = useAct()
  const [ask, asking] = useAsk({ paired: d.paired, along })
  const convex = useConvex()
  const rename = useMutation(api.displays.rename)
  const allowAgents = useMutation(api.displays.allowAgents)
  const lock = useLock(d)
  const lockable = useBackendTakes(TAKES.displayLock)
  // Offered only where the backend has the switch: one whose functions are older has none
  const switchable = useBackendTakes(TAKES.agentsSwitch)
  const [name, setName] = useState<string | null>(null)
  const renaming = useOpener<HTMLButtonElement>(name !== null, () => setName(null))
  // A name that was refused and is given up takes what was said of it along with its field. One refused
  // only after that, as over a slow connection, is said nowhere (`refused` below), nor of the next name typed
  const typing = name !== null
  // biome-ignore lint/correctness/useExhaustiveDependencies: each time the field comes or goes
  useEffect(forgetRefusal, [typing, forgetRefusal])
  const support = pushSupport()
  const push = useChosen(d.push)
  const agents = useChosen(d.agents !== false)
  const lockedTo = useChosen(d.lockedTo?.id ?? '')
  const switchAgents = (allowed: boolean) =>
    orLetGo(
      allowAgents({ displayId: d.id as Id<'displays'>, allowed, ...switchMade() }),
      () =>
        `“${theirs(d.name)}” was ${allowed ? 'closed to agents on another screen meanwhile, and stays closed' : 'opened to agents on another screen meanwhile, and stays open'}.`,
    )
  // Its name heads it, as a machine's does: under Displays on its own, and in Settings under the group it is in there
  const Name = owner ? 'h2' : 'h3'
  return (
    <li ref={handsOn} className="row row--display">
      {name !== null ? (
        <form
          className="inline row-main"
          onSubmit={(e) => {
            e.preventDefault()
            // Another name that is being typed by the time It has answered stays as it is
            void act(
              giveName('display', d, name, (over) => rename({ displayId: d.id as Id<'displays'>, name, ...over })).then(() =>
                setName((now) => (now === name ? null : now)),
              ),
              'name',
            )
          }}
        >
          <input
            // biome-ignore lint/a11y/noAutofocus: opened by the person a moment ago
            autoFocus
            ref={opensChosen}
            aria-label="Display name"
            dir="auto"
            placeholder="Kitchen TV"
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && !composing(e) && setName(null)}
          />
          <button type="submit" disabled={!name.trim()}>
            Save
          </button>
          <button type="button" className="link" onClick={() => setName(null)}>
            Cancel
          </button>
        </form>
      ) : (
        <div className="row-main">
          <Name className="row-name">
            <bdi>{d.name}</bdi>
            {here && <span className="chip quiet">This display</span>}
            {d.paired === false && (
              <span className="chip quiet" title="Its browser’s pairing has ended. The display shows nothing until that browser is paired again.">
                Not paired
              </span>
            )}
            {switchable && d.agents === false && (
              <span className="chip quiet" title="Agents may not show pages or send notifications here.">
                Closed to agents
              </span>
            )}
          </Name>
          <span className="row-sub">
            {here || (awake && d.paired !== false)
              ? 'Open now'
              : d.paired === false
                ? 'Shows nothing until its browser is paired again'
                : `Last open ${ago(d.lastSeenAt, now)}`}
            {/* Said beside when it was open, and not as another mark beside its name, where there is seldom room for it */}
            {lockable && d.lockedTo && (
              <span title="The display keeps to this page, and agents show no other page there.">
                {' '}
                · Locked to “<bdi>{d.lockedTo.title}</bdi>”
              </span>
            )}
            {/* On the display itself it is said over the view already */}
            {lockable && !here && d.lockEnded && (
              <span title="It keeps to no page now, and agents may show any there."> · Its page was deleted, so it is not locked any more</span>
            )}
          </span>
        </div>
      )}
      <span className="row-actions">
        {(owner || here) && name === null && (
          <button ref={renaming} type="button" className="link" aria-label={`Rename ${theirs(d.name)}`} onClick={() => setName(d.named ? d.name : '')}>
            Rename
          </button>
        )}
        {owner && (
          <button
            type="button"
            className="link danger"
            aria-label={`Forget ${theirs(d.name)}`}
            onClick={() => {
              // What becomes of its place in the list is said as well: ending its pairing, under Paired browsers, asks nearly the same and leaves it there
              const said = (now: { paired?: boolean; along: string }) => [
                here
                  ? 'This browser is signed out, and has to be paired again before it can be used.'
                  : now.paired === false
                    ? 'Its browser is no longer paired, so nothing is open on it.'
                    : 'Its browser is signed out, and has to be paired again before it can be used. Pages open on it stop working, usually at once.',
                'The display leaves this list, and its name and its settings go with it.',
                now.along,
              ]
              const title = here ? 'Forget this display?' : `Forget “${theirs(d.name)}”?`
              void ask({
                title,
                said,
                act: 'Forget',
                danger: true,
                now: {
                  what: 'this display',
                  was: 'forgotten',
                  take: (asker) => askNow(convex, api.displays.forget, { displayId: d.id as Id<'displays'> }, asker),
                },
              })
            }}
          >
            Forget
          </button>
        )}
      </span>
      {/* What was refused, under its name and before its settings, and brought into sight */}
      {refused()}
      {typing && refused('name')}
      {/* What can be set for the display, a line each under its name, with what it does said where it can be read: a phone has no pointer to rest on a title */}
      <div className="row-settings">
        {here && support !== 'unsupported' && (
          <label className="switch">
            {/* What has to be done first is said where it can be read: an iPhone has no pointer to rest on a title */}
            <span className="switch-text">
              Notifications
              {support === 'needs-install' && <small className="switch-sub">{PUSH_NEEDS_INSTALL}</small>}
              {support === 'denied' && !d.push && <small className="switch-sub">{PUSH_BLOCKED}</small>}
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label={`Notifications, ${theirs(d.name)}`}
              aria-checked={push.shown}
              checked={push.shown}
              onChange={() => push.choose(!push.shown, act(push.shown ? pushOff(convex) : pushOn(convex), undefined, !push.shown && pushAsksFirst()))}
            />
          </label>
        )}
        {/* No switch where it could not work, and why in its place: this is where one looks for it */}
        {here && notSecure() && (
          <div className="switch">
            <span className="switch-text">
              Notifications
              <small className="switch-sub">{NOT_SECURE}</small>
            </span>
          </div>
        )}
        {switchable && (owner || here) && d.agents !== undefined && (
          <label className="switch">
            <span className="switch-text">
              Open to agents
              <small className="switch-sub">Whether agents may show pages and send notifications here. A page already open here stays as it is.</small>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label={`Open to agents, ${theirs(d.name)}`}
              aria-checked={agents.shown}
              checked={agents.shown}
              onChange={() => agents.choose(!agents.shown, act(switchAgents(!agents.shown)))}
            />
          </label>
        )}
        {lockable && owner && pages && d.paired !== false && d.lockedTo !== undefined && (
          <LockPick
            name={d.name}
            pages={pages}
            lockedTo={d.lockedTo}
            shown={lockedTo.shown}
            waiting={lockedTo.waiting}
            now={now}
            onPick={(to) =>
              lockedTo.choose(
                to,
                act(
                  lock(d.lockedTo?.id ?? null, to || null).then((r) =>
                    r?.revoked === false ? Promise.reject(new ConvexError({ code: 'unavailable', message: NOT_YET_REVOKED })) : undefined,
                  ),
                ),
              )
            }
          />
        )}
      </div>
      {asking}
    </li>
  )
}

/**
 * Which page a display is locked to, and the menu to change it. Every page is a line in it, and every display has
 * one: with many of both, the lines alone took the Displays page seconds to draw on a phone. So
 * a menu that nobody has touched holds the one page it stands at, and the rest are put in as it
 * is pressed, or reached with the keys or by a screen reader, before the browser opens it.
 */
function LockPick({
  name,
  pages,
  lockedTo,
  shown,
  waiting,
  now,
  onPick,
}: {
  name: string
  pages: Lockable[]
  lockedTo: { id: string; title: string } | null
  /** The page it stands at, by its id, or nothing: the one just picked, or else the one the display is locked to. */
  shown: string
  /** Whether what was just picked has yet to be answered. */
  waiting: boolean
  now: number
  onPick: (to: string) => void
}) {
  const [touched, setTouched] = useState(false)
  const fill = () => {
    if (!touched) flushSync(() => setTouched(true))
  }
  const offered = pages
    .filter((p) => p.version !== null || p.id === lockedTo?.id)
    // The one it is locked to by the name the lock has, as the row says it: a workspace that is archived is in no list of names here
    .map((p) => (p.id === lockedTo?.id ? { ...p, title: lockedTo.title } : p))
  // Also where the list of pages does not have it, or not yet: a menu without it would stand at No page
  if (lockedTo && !offered.some((p) => p.id === lockedTo.id)) offered.push(lockedTo)
  // The name a page goes by in the menu depends on those that share its title, and on no other
  const near = touched ? offered : offered.filter((p) => p.title === lockedTo?.title)
  return (
    <label className="switch lock-pick">
      <span className="switch-text">
        {!waiting ? 'Locked to' : shown ? 'Locking to…' : 'Unlocking…'}
        <small className="switch-sub">Keeps the display to one page, also after its browser was closed and opened again. Agents show no other there.</small>
      </span>
      <select aria-label={`Locked to, ${theirs(name)}`} value={shown} onPointerDown={fill} onFocus={fill} onChange={(e) => onPick(e.target.value)}>
        <option value="">No page</option>
        {lockChoices(near, now)
          .filter((p) => touched || p.id === shown)
          .map((p) => (
            <option key={p.id} value={p.id} dir="auto">
              {p.said}
            </option>
          ))}
      </select>
    </label>
  )
}

/** What the settings of a display locked to a page say of it: the page, the way back to it, and unlocking it. */
function LockedHere({ display, lockedTo, act }: { display: DisplayRow; lockedTo: { id: string; slug: string; title: string }; act: Act }) {
  const lock = useLock({ id: display.id })
  return (
    <p className="notice" role="status">
      <span>
        This display is locked to “<bdi>{lockedTo.title}</bdi>”: it keeps to that page, and agents show no other page here.
      </span>
      <button type="button" onClick={() => navigate(`/p/${encodeURIComponent(lockedTo.slug)}`)}>
        Back to the page
      </button>
      <button type="button" onClick={() => void act(lock(lockedTo.id, null))}>
        Unlock
      </button>
    </p>
  )
}

/** Every display there is, for the owner: each can be named or forgotten, and another can be added. */
export function Displays({ thisDisplay }: { thisDisplay?: string }) {
  const displays = useQuery(api.displays.list, {}) as DisplayRow[] | undefined
  // Forgetting a display ends the pairing of the browser that is that display, and with it what that browser let in
  const paired = useQuery(api.sessions.list, {}) as Paired[] | undefined
  const me = paired?.find((s) => s.mine)?.id
  // And so does forgetting one whose browser signed itself out: what that browser let in stayed then, and goes now
  const left = useQuery(api.sessions.leftBehind, {}) as { display: string; along: Paired['along'] }[] | undefined
  // The pages a display can be locked to, by the names their cards have
  const listed = usePageList(true) as Lockable[] | undefined
  const takesWorkspaces = useBackendTakes(TAKES.workspaces)
  const workspaces = useKept(api.workspaces.list, takesWorkspaces ? {} : 'skip', true) as { key: string; title: string }[] | undefined
  const pages = useMemo(() => listed && byCardName(listed, workspaces), [listed, workspaces])
  // Which of them have the site open and in view, and until when that is taken to be so
  const takesScreens = useBackendTakes(TAKES.screens)
  const screens = useQuery(api.displays.screens, takesScreens ? {} : 'skip') as { id: string; awakeUntil: number | null }[] | undefined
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
        <h1>Displays</h1>
        <button type="button" className="primary" onClick={() => setAdding(true)}>
          Add a display
        </button>
      </header>
      <ul className="rows panel">
        {/* The display it is read on first, where it is found without looking for it */}
        {[...displays.filter((d) => d.id === thisDisplay), ...displays.filter((d) => d.id !== thisDisplay)].map((d) => (
          <DisplayItem
            key={d.id}
            d={d}
            here={d.id === thisDisplay}
            owner
            now={now}
            along={alongWith(d.id)}
            pages={pages}
            awake={(screens?.find((s) => s.id === d.id)?.awakeUntil ?? 0) > now}
          />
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
  const others = net.addresses.length - 1
  return (
    <section>
      <div className="section-head">
        <h2>Network</h2>
      </div>
      <div className="panel panel-pad">
        <NetworkSwitch />
        {net.addresses.length > 0 && (
          <p className="panel-said">
            Another device opens It at <span className="mono">{net.addresses[0]}</span>
            {others > 0 ? `, or at ${others > 1 ? `one of ${others} more` : 'one more'} that “Add a display” lists.` : '.'}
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
        <h2>Links agents give</h2>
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
  const of = useCode(() => convex.mutation(api.sessions.inviteScreen, {}), displays)
  const address = of.code && where.address ? `${where.address}/pair#${encodeURIComponent(of.code)}` : null
  return (
    <Dialog title="Add a display" onClose={onClose} className="pairing">
      {of.letIn ? (
        <p className="modal-lede" role="status">
          {`${theirs(of.letIn.name)} is paired as a screen. Give it a name of its own with Rename, under Displays. How long it stays lit is set on the device itself.`}
        </p>
      ) : !of.code ? (
        <NoCode of={of} />
      ) : (
        <>
          {displays.length >= QUOTA.displays && (
            <Full>{`It has ${QUOTA.displays} displays, the most it keeps, so the screen this code pairs is refused until you forget one you no longer use, under Displays.`}</Full>
          )}
          {address ? (
            <>
              <p className="modal-lede">Scan this on the other screen, or open the address there.</p>
              <Qr text={address} />
              <div className="pair-address">
                <Copyable text={address} about="The address" />
              </div>
              <OtherAddresses where={where} />
              <p className="pair-or">
                Or open <span className="mono">{breakable(where.address ?? '')}</span> and type
              </p>
            </>
          ) : (
            <>
              <NoAddress where={where} />
              <p className="pair-or">
                A browser on this machine can use <span className="mono">{location.origin}</span> with
              </p>
            </>
          )}
          <div className="pair-code">
            <Copyable text={spaced(of.code)} title="The code" />
          </div>
          {/* "Add your phone" on the first screen leads here, and a phone is where someone would want to start an agent.
              Without --no-open the link is opened on that machine, which uses its code up there, and is one only that machine can open */}
          <p className="modal-sub pair-only">
            A screen paired with this cannot start an agent, or answer one you started from Pages. For a phone that can, run <code>it site --no-open</code> on
            the machine It runs on, and open the link it prints on the phone.
          </p>
          {address && <PhoneNote />}
        </>
      )}
      {of.error && (
        <p className="error" role="alert">
          {of.error}
        </p>
      )}
      <div className="modal-actions">
        <button type="button" onClick={onClose}>
          {of.any ? 'Done' : 'Close'}
        </button>
        {of.code && (
          <span className="modal-sub">
            This code pairs one screen, once, within ten minutes. That screen can open and answer every page, so pair only your own.
          </span>
        )}
      </div>
    </Dialog>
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

/** One switch on a line of its own, by its name, with what stands in its way under the name where something does. With nothing to change, there is no switch on the line. */
function SwitchRow({ name, on, onChange, sub, refused }: { name: string; on?: boolean; onChange?: () => void; sub?: string; refused?: ReactNode }) {
  const Line = onChange ? 'label' : 'div'
  return (
    <li className="row">
      <Line className="switch switch--row">
        {sub ? (
          <span className="switch-text">
            <span className="row-name">{name}</span>
            <small className="switch-sub">{sub}</small>
          </span>
        ) : (
          <span className="row-name">{name}</span>
        )}
        {onChange && <input type="checkbox" role="switch" aria-checked={on} checked={on} onChange={onChange} />}
      </Line>
      {refused}
    </li>
  )
}

/** Under the name of a group that is this browser's alone: over what is the person's everywhere it would be taken to be so too. */
const HereAlone = () => <p className="list-here">In this browser</p>

/**
 * What the person chose for Pages, at the top of the owner's Settings: whether the cards whose
 * agent is at work and the cards that need the person come before the rest, whether the person
 * stays on Pages when something starts, and whether this display is sent notifications, as when a
 * page needs them. The first two are kept in this browser, and read by Pages when it is next
 * drawn; in a browser that keeps nothing they hold for as long as Settings is open. The third is
 * the one its row under This browser and on the Displays page has, by the same name.
 */
function PagesChoices({ display }: { display: DisplayRow | null }) {
  const convex = useConvex()
  const { act, refused } = useAct()
  const push = useChosen(display?.push ?? false)
  const [first, setFirst] = useState(() => liveFirstNow())
  const [stay, setStay] = useState(() => stayKept())
  const support = pushSupport()
  return (
    // Named as every other group of Settings is, over the panel it names
    <section>
      <h2>Pages</h2>
      <HereAlone />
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
        {display && notSecure() && <SwitchRow name="Notifications on this display" sub={NOT_SECURE} />}
        {display && support !== 'unsupported' && (
          <SwitchRow
            name="Notifications on this display"
            on={push.shown}
            sub={support === 'needs-install' ? PUSH_NEEDS_INSTALL : support === 'denied' && !display.push ? PUSH_BLOCKED : undefined}
            refused={refused()}
            onChange={() => push.choose(!push.shown, act(push.shown ? pushOff(convex) : pushOn(convex), undefined, !push.shown && pushAsksFirst()))}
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
function StartsWith({ machines }: { machines: MachineRow[] }) {
  const now = useNow(5_000)
  if (!machines.length) return null
  return <StartsRow machines={machines} now={heardBy(now)} />
}
function StartsRow({ machines, now }: { machines: MachineRow[]; now: number }) {
  const c = useChoices(machines, now, { follows: true })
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
        aria-haspopup={opens(name)}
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
      <h2>New pages start with</h2>
      <HereAlone />
      <div className="starts-row panel">
        {control('model', 'cp-b', 'Model', <ModelSaid c={c} />, { lit: c.lit === 'model' })}
        {c.asking && control('asks', 'cp-b cp-asks', 'How it asks', <span>{c.asking.name}</span>, { danger: c.asking.never })}
        <Aloud>{c.notice?.text}</Aloud>
        {c.notice && (
          <span className="cp-note">
            <span>{c.notice.text}</span>
            <button type="button" onClick={c.notice.undo}>
              Undo
            </button>
          </span>
        )}
        <span className="cp-grow" />
        {control('machine', 'cp-w', 'Machine', <MachineSaid c={c} now={now} />, { lit: c.lit === 'machine' })}
        {control(
          'folder',
          'cp-w cp-w--path',
          'Folder',
          <span className="cp-path" title={c.folder || undefined}>
            <bdi>{c.folder || 'no folder'}</bdi>
          </span>,
        )}
      </div>
      {/* The composer says this once Start is pressed, and there is no Start here: what is in the way on the machine chosen, where another has an app to start */}
      {!c.app && (
        <p className="notice" role="status">
          <span>{anyStarts(c.machines) ? startBlocked(c.machine, c.app, now)?.text : <NoAppSaid machine={c.machine} />}</span>
          <button type="button" onClick={() => navigate('/machines')}>
            Open Machines
          </button>
        </p>
      )}
      {menu === 'model' && <ModelMenu {...props} />}
      {menu === 'asks' && <AsksMenu {...props} />}
      {menu === 'machine' && <MachineMenu {...props} />}
      {menu === 'folder' && <FolderMenu {...props} />}
    </section>
  )
}

/** How long It is given to make a download ready: longer than that takes it, which is a moment. */
const DOWNLOAD_MS = 30_000
/** Said while it has not answered, and where it answered nothing a person could use. */
const DOWNLOAD_ASKED = 'Asked of It, which has not answered yet. The download starts once it does. Keep this tab open.'
const NO_DOWNLOAD = 'The download could not start. Try again in a moment.'

/** What the person types to confirm, which is also the word the backend asks for with a request of that weight. */
const PHRASE = 'erase everything'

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
  const machines = useMachineList(false, starting && owner)
  const now = useNow()
  const { act, refused } = useAct()
  /** Whether the download is being made ready. Nothing else waits for it. */
  const [busy, setBusy] = useState(false)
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
    // An answer within a moment is not preceded by words that come and go with it, and one that never comes is given up on
    const late = setTimeout(() => setDownloadNote(DOWNLOAD_ASKED), SENDING_SAID_MS)
    let over = false
    const limit = setTimeout(() => {
      over = true
      stop.abort()
    }, DOWNLOAD_MS)
    try {
      const response = await fetch('/session/export/start', {
        method: 'POST',
        headers: { 'x-it-site': '1', 'content-type': 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify({ session: began }),
        signal: stop.signal,
      })
      // What stands in front of It, as Tailscale's server does, answers for it where it is not there, and in nothing that It would say
      const answer = (await response.json().catch(() => null)) as { error?: unknown; download?: unknown } | null
      stop.signal.throwIfAborted()
      if (current().session !== began) return setDownloadNote('')
      // It refuses a download in a sentence, and a request it takes for no download at all in one word, which is for a programmer
      if (!response.ok) throw new Error(typeof answer?.error === 'string' && answer.error.includes(' ') ? answer.error : NO_DOWNLOAD)
      if (typeof answer?.download !== 'string' || !/^\/session\/export\/[a-f0-9]{48}$/.test(answer.download)) throw new Error(NO_DOWNLOAD)
      const link = Object.assign(document.createElement('a'), { href: answer.download, download: '' })
      document.body.append(link)
      link.click()
      link.remove()
      setDownloadNote('Check Downloads in your browser for progress or to cancel. If the download fails, discard any partial file and try again.')
    } catch (err) {
      if (stop.signal.aborted && !over) return
      setDownloadNote('')
      // A request that never reached It is the browser's own words, as "Failed to fetch": said as what it means
      setDownloadError(
        over
          ? 'It did not answer, so the download did not start. Try again in a moment.'
          : err instanceof TypeError
            ? 'Can’t reach It, so the download did not start. Try again when It is back.'
            : (err as Error).message,
      )
    } finally {
      clearTimeout(late)
      clearTimeout(limit)
      if (!stop.signal.aborted || over) setBusy(false)
      if (preparing.current === stop) preparing.current = null
    }
  }
  const { taking, held, take, stop, said } = useTaking()
  const erase = async () => {
    try {
      // From here this browser is on its way out by its own doing: the rest of the site must
      // not sign it out from under the steps that follow
      startLeaving()
      // Whose records are erased is fixed now: the person this browser was paired for when they
      // confirmed. The backend refuses a request that names anyone but whoever is asking.
      const began = thisPairing()
      // Now or not at all: it cannot be undone, so it is never kept to be done once It is back
      const erased = await take({
        what: 'everything',
        was: 'erased',
        take: (asker) => askNow(convex, api.account.requestDeletion, { confirm: PHRASE, user }, asker),
      })
      // Where it did erase everything, and was lost before it could say so, this browser is signed out once It is back
      if (!erased) return doneLeaving()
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
      stop()
      say(refusal(err).message, 'error')
    }
  }
  const [erasing, setErasing] = useState(false)
  const closeErase = useCallback(() => {
    // Nothing is erased that It had not been asked to by the time the question was closed
    stop()
    setErasing(false)
    setTyped('')
  }, [stop])
  // Drawn once the machines are known, as Machines and Displays are once their lists are: what new
  // pages start with is at the top, and put in later it moves all that is under it from under the pointer
  if (starting && owner && !machines) return <NotYetHere className="list-view" title="Settings" comes="Your settings are shown" />
  return (
    <main className="list-view">
      <header className="list-head">
        <h1>Settings</h1>
      </header>
      {machines && <StartsWith machines={machines} />}
      {starting && <PagesChoices display={display} />}
      {/* A display locked to a page leads back to it from here, and to nowhere else, and is unlocked here */}
      {display?.lockedTo && <LockedHere display={display} lockedTo={display.lockedTo} act={act} />}
      {refused()}
      <section>
        <h2>This browser</h2>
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
                <span className="row-sub">
                  {display?.lockedTo ? 'Unlocked, it can open every page and answer on it.' : 'This browser can open every page and answer on it.'}
                </span>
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
            <h2>Data</h2>
            <ul className="rows panel">
              <li className="row">
                <span className="row-main">
                  <span className="row-name">Records</span>
                  <span className="row-sub">Pages, their state and what was done on them, as JSON. The files are not in it.</span>
                </span>
                <span className="row-actions">
                  {/* Not disabled while it is asked, which would take the keyboard from it: it is pressed again where the download did not start */}
                  <button type="button" aria-disabled={busy || undefined} onClick={() => busy || void download()}>
                    Download the records
                  </button>
                </span>
              </li>
              <li className="row">
                <span className="row-main">
                  <span className="row-name">Erase everything</span>
                  <span className="row-sub">Every page, file and record, and every pairing.</span>
                </span>
                <span className="row-actions">
                  <button type="button" className="link danger" onClick={() => setErasing(true)}>
                    Erase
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
        <Dialog title="Erase everything" onClose={closeErase} className="asking" held={held}>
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
            id="erase-confirm"
            className="inline"
            onSubmit={(e) => {
              e.preventDefault()
              if (!taking && typed.trim().toLowerCase() === PHRASE) void erase()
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
          </form>
          {said}
          <div className="modal-actions">
            <button
              type="submit"
              form="erase-confirm"
              className="danger solid"
              disabled={typed.trim().toLowerCase() !== PHRASE}
              aria-disabled={taking || undefined}
            >
              Erase everything
            </button>
            <button type="button" aria-disabled={held || undefined} onClick={() => held || closeErase()}>
              Cancel
            </button>
          </div>
        </Dialog>
      )}
    </main>
  )
}
