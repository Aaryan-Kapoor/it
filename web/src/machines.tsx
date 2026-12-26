// The machines where the person's agents run, and which agent apps (harnesses, in the code) on
// each are connected. The site only records the choice; the connector on the machine does the
// installing.
import {
  type Harness as AppName,
  HARNESSES,
  INSTALL,
  newer,
  noWakeHere,
  QUOTA,
  startModes,
  startRoute,
  TURN_ON_MS,
  TURNS_ON,
  WAKE_MODES,
  WAKES,
  wakeModeOf,
  wakesOn,
} from '@it/protocol'
import { useConvex, useMutation } from 'convex/react'
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react'
import { appName } from './appmark'
import { type Approval, approvedHere, HooksApproved, HooksToApprove, type Review } from './approval'
import { type Act, type ActNow, giveName, handsOn, orLetGo, switchedSaid, useAct, useChosen } from './asked'
import { askingOf } from './composer-data'
import { Copyable, Dialog, Why } from './dialog'
import { useMachineList } from './heard'
import { composing } from './keys'
import { ago, api, type Id, opensChosen, switchMade, useNow, useOpener } from './lib'
import { Full, NoAddress, NoCode, OtherAddresses, useCode, useWhere } from './network'
import { NotYetHere } from './pages'
import { RevokeMachine } from './paired'
import { theirs } from './theirs'
import { askUpdate, isOnline, stopWarning, updateOf, updating, withCode } from './update'
import { used, useShown } from './used'

interface Harness {
  id: string
  version?: string
  addon: string
  detail?: string
  runtime?: { state: string; version?: string; idle?: boolean; outdated?: boolean; detail: string }
}
interface Machine {
  id: string
  name: string
  lastSeenAt: number
  connectorVersion: string | null
  /** The system it runs on, as its connector names it, where it has said. */
  system?: string | null
  /** That it reopens closed conversations on its system, as a machine on Windows says of itself. False from functions that do not say. */
  reopens?: boolean
  /** Why it hands nothing to an agent for now, though it is there. Null where it does, and from functions that do not say. */
  paused?: string | null
  /** Its connector said it was stopping, and has not been heard from since. */
  off?: boolean
  /** It runs on this machine, where every other joined it. */
  runsIt?: boolean
  runs?: unknown[]
  /** The newest version of It this machine has learned is out, where it looks for one. */
  latest?: string | null
  /** An upgrade of this machine that was asked for here, and how far it has got. */
  upgrade?: { at: number; state: 'asked' | 'working' | 'restarting' | 'failed' | 'installed' | 'done'; why?: string; version?: string } | null
  /** Turning It's add-on back on in an app that has it turned off, asked for here, and how far each has got. Missing from functions that do not say. */
  turnOn?: { harness: string; at: number; state: 'asked' | 'working' | 'failed' | 'done'; why?: string }[]
  /** The hooks of It's that its apps ask the person to approve, and the approvals given here. Missing from functions that do not say. */
  review?: Review[]
  approves?: string[]
  approve?: Approval[]
  harnesses: Harness[]
  wanted: string[]
  wakes: { harness: string; since: number }[]
  wakeModes?: { harness: string; mode: string }[]
  /** The apps its It reopens in the mode chosen for them: an app it does not name, it runs as an It from before the choice. */
  modes?: string[]
  /** The starts its connector says it can make, as the composer asks for them. */
  starts?: string[]
}

/** A mode as its choice says it: by its name, with whether it is the one an app starts in and whether It recommends it. */
export function modeSaid(c: { id: string; label: string; recommended?: boolean }, starting: string): string {
  const marks = [c.id === starting ? 'default' : null, c.recommended ? 'recommended' : null].filter(Boolean)
  return marks.length ? `${c.label} (${marks.join(', ')})` : c.label
}

/** What an app turned on here is said to be where the machine no longer reports finding it: no word of the machine's own. */
const NOT_FOUND = 'not_found_here'

/**
 * How one agent app on a machine stands, in a word or two, and whether that is something the
 * person has to act on. That its add-on is installed is not the same as a click reaching a
 * conversation, which takes the machine being online as well, so no more is said than is known.
 */
function standing(h: Harness, wanted: boolean, online: boolean): { word: string; tone?: 'ok' | 'wait' | 'bad'; detail?: string; title?: string } {
  if (h.addon === 'unavailable') return { word: 'Not available yet', detail: h.detail }
  // Turned on, and no longer found by the machine: said as that, with what to do, where its pages and workspaces send the person to look
  if (h.addon === NOT_FOUND)
    return {
      word: 'Not found on this machine',
      ...(wanted ? { tone: 'bad' as const } : {}),
      detail: `It no longer finds ${appName(h.id)} on this machine, so nothing you do on its pages reaches it. Install it there again, or check that its command is on the path It’s service runs with, or turn it off here.`,
    }
  // A fault only for an app the person chose. One they do not use, found on the machine, is said plainly
  if (h.addon === 'too_old') return { word: 'Version too old', ...(wanted ? { tone: 'bad' as const } : {}), detail: h.detail }
  if (h.addon === 'error') return { word: 'Could not connect', tone: 'bad', detail: h.detail }
  // Turned off here while it waited for an approval in the app: what is asked of the person is that no more, but that it goes
  if (!wanted && h.addon === 'needs_approval') return { word: online ? 'Disconnecting…' : 'Disconnects when online', tone: 'wait' }
  if (h.addon === 'needs_approval')
    return { word: 'Needs your approval', tone: 'wait', detail: h.detail ?? 'It’s add-on is waiting for your approval inside the agent app.' }
  // In the app, and turned off there, perhaps on purpose: not connecting, and never turned on again but by the person
  if (wanted && h.addon === 'disabled')
    return {
      word: `Turned off in ${appName(h.id)}`,
      tone: 'wait',
      detail: (TURNS_ON as readonly string[]).includes(h.id)
        ? `It’s add-on is turned off inside ${appName(h.id)} on this machine, so nothing you do on a page reaches it by itself, unless the conversation is in a T3 Code thread. It stays off until you turn it back on.`
        : h.id === 'pi'
          ? 'It’s extension is turned off in Pi’s settings on this machine, so nothing you do on a page reaches Pi by itself. Run pi config in a terminal there and turn It’s extension back on.'
          : `It’s add-on is turned off inside ${appName(h.id)} on this machine. Turn it back on there.`,
    }
  if (wanted && h.addon !== 'connected') return { word: online ? 'Connecting…' : 'Connects when online', tone: 'wait' }
  if (!wanted && h.addon === 'connected') return { word: online ? 'Disconnecting…' : 'Disconnects when online', tone: 'wait' }
  if (h.addon !== 'connected') return { word: 'Off' }
  if (!online) return { word: 'Installed, machine off', tone: 'wait' }
  if (h.runtime?.state === 'incompatible') return { word: 'Add-on needs attention', tone: 'bad', detail: h.runtime.detail }
  // Clicks still arrive. Said with what to do, since the person would not otherwise know that a restart brings the add-on up to date
  if (h.runtime?.state === 'active' && h.runtime.outdated) return { word: 'Restart to update the add-on', tone: 'wait', detail: h.runtime.detail }
  if (h.runtime?.state === 'active' && h.runtime.idle === false) return { word: 'Open a conversation', tone: 'wait', detail: h.runtime.detail }
  if (h.runtime?.state === 'active') return { word: 'Add-on loaded', tone: 'ok', detail: h.runtime.detail }
  // Installed, and no conversation of the app has spoken in the last half minute: how an app
  // with none running rests, and Codex's between its turns, since its hooks speak only in one.
  // Nothing is wrong and nothing is asked of the person, so it is said plainly, with why kept to
  // a pointer: said in amber with a paragraph under it, it read as a fault while the app worked,
  // and the line flipping to and from "Add-on loaded" moved the switch below it under the pointer
  if (h.runtime?.state === 'inactive') return { word: 'Installed', title: h.runtime.detail }
  return {
    word: 'Installed, not verified',
    tone: 'wait',
    detail: h.runtime?.detail ?? 'The add-on has not been heard from yet. Open the app and its conversation.',
  }
}

export function Machines() {
  const machines = useMachineList() as Machine[] | undefined
  const now = useNow(15_000)
  const [adding, setAdding] = useState(false)
  const done = useCallback(() => setAdding(false), [])
  if (machines === undefined) return <NotYetHere className="list-view" title="Machines" comes="Your machines are shown" />
  return (
    <main className="list-view">
      <header className="list-head">
        <h1>Machines</h1>
        <button type="button" className="primary" onClick={() => setAdding(true)}>
          Add a machine
        </button>
      </header>
      {machines.length === 0 && (
        <div className="panel panel-pad">
          <p className="modal-lede">No machine is connected. Run this where It runs:</p>
          <Copyable prompt text="it setup" />
        </div>
      )}
      {machines.map((m) => (
        <MachineCard key={m.id} m={m} now={now} host={machines.find((x) => x.runsIt)?.connectorVersion ?? null} />
      ))}
      {adding && <AddMachine onClose={done} machines={machines} />}
    </main>
  )
}

/** The other computer, as the person says what it is, and the name each choice goes by. */
type JoinWay = 'sh' | 'windows' | 'has'
const JOIN_WAYS: { way: JoinWay; label: string }[] = [
  { way: 'sh', label: 'macOS or Linux' },
  { way: 'windows', label: 'Windows' },
  { way: 'has', label: 'Has It' },
]

/**
 * Adding a machine: another computer where the person's agents run joins this It with a code
 * that works once. The person says what the other computer is, as one of three tabs, and is shown
 * only what to do on it. On macOS or Linux that is one line to run, which installs It and joins
 * and sets no It up on that computer: installed by itself at a terminal, It asks where the
 * person's It is, and a computer that is given an It of its own cannot join another. On Windows
 * It is installed first, and the joining alone is pasted when the install asks. A computer that
 * has the command already runs the joining alone. Each command has a line of its own, the
 * dialog's whole width, with Copy over it. Every one names this machine's address on the
 * person's network, over plain http as `it login` takes it, which another computer can reach only
 * once the network is on: until then the dialog shows how to turn it on, and the commands appear
 * by themselves.
 */
function AddMachine({ onClose, machines }: { onClose: () => void; machines: Machine[] }) {
  const convex = useConvex()
  const where = useWhere(true)
  const of = useCode(() => convex.mutation(api.sessions.inviteMachine, {}), machines)
  const [way, setWay] = useState<JoinWay>('sh')
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  const id = useId()
  // An address under IPv6 is written in brackets, which a shell would read as more than they are
  const quoted = (address: string) => (address.includes('[') ? `"${address}"` : address)
  // The arrow keys move along the tabs, as they do along any row of tabs, and Home and End go to either end
  const keys = (e: KeyboardEvent, at: number) => {
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: JOIN_WAYS.length - 1 }[e.key]
    if (to === undefined) return
    e.preventDefault()
    const next = (to + JOIN_WAYS.length) % JOIN_WAYS.length
    setWay(JOIN_WAYS[next]!.way)
    tabs.current[next]?.focus()
  }
  const join = of.code && where.address ? `it login --url ${quoted(where.address)} --code ${of.code}` : ''
  const full = machines.length >= QUOTA.machines && (
    <Full>{`It has ${QUOTA.machines} machines, the most it keeps, so the machine this code joins is refused until you revoke one you no longer use, under Machines.`}</Full>
  )
  return (
    <Dialog title="Add a machine" onClose={onClose} className="pairing">
      {of.letIn ? (
        <p className="modal-lede" role="status">
          {`${theirs(of.letIn.name)} has joined. Its agent apps are shown under Machines once It has looked for them there.`}
        </p>
      ) : !of.code ? (
        <NoCode of={of} />
      ) : where.address ? (
        <>
          {full}
          <div className="pair-ways" role="tablist" aria-label="The other computer">
            {JOIN_WAYS.map((w, i) => (
              <button
                key={w.way}
                ref={(b) => {
                  tabs.current[i] = b
                }}
                type="button"
                role="tab"
                id={`${id}-${w.way}`}
                className="pair-way"
                aria-selected={way === w.way}
                aria-controls={`${id}-panel`}
                tabIndex={way === w.way ? 0 : -1}
                onClick={() => setWay(w.way)}
                onKeyDown={(e) => keys(e, i)}
              >
                {w.label}
              </button>
            ))}
          </div>
          <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${way}`}>
            {way === 'sh' && (
              <div className="pair-step">
                <p className="modal-lede">Run this on the other computer. It installs It there and joins it to this one.</p>
                <div className="pair-command install">
                  <Copyable prompt title="Terminal" text={`${INSTALL.sh} -s -- login --url ${quoted(where.address)} --code ${of.code}`} />
                </div>
              </div>
            )}
            {way === 'windows' && (
              <>
                <div className="pair-step">
                  <p>
                    <b>1.</b> Install It in PowerShell on the other computer.
                  </p>
                  <div className="pair-command windows">
                    <Copyable prompt="PS>" title="PowerShell" text={INSTALL.ps} />
                  </div>
                </div>
                <div className="pair-step">
                  <p>
                    <b>2.</b> When it asks where your It is, choose “On another computer of mine” and paste this line.
                  </p>
                  <div className="pair-command join">
                    <Copyable title="The line to paste" text={join} />
                  </div>
                </div>
              </>
            )}
            {way === 'has' && (
              <div className="pair-step">
                <p className="modal-lede">
                  On a computer that has the <code>it</code> command already, this line is all it needs.
                </p>
                <div className="pair-command join">
                  <Copyable prompt title="Terminal" text={join} />
                </div>
              </div>
            )}
          </div>
          <OtherAddresses where={where} />
        </>
      ) : (
        <>
          {full}
          <NoAddress where={where} />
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
        {of.code && where.address && (
          <span className="modal-sub">
            This code joins one machine, once, within ten minutes. That machine can pair a browser as yours, so join only computers you would trust with
            everything It holds.
          </span>
        )}
      </div>
    </Dialog>
  )
}

/** What becomes of a Claude Code chat that was open across an update: nothing needs doing in it but where its page says so. */
const CLAUDE_OPEN =
  'A Claude Code conversation that was already open there goes on with the add-on it loaded, which still takes clicks. Type /reload-plugins only in one whose page says it cannot hear it.'

/**
 * A newer It is out, as this machine has learned: said under its name, with the button that has
 * the machine put it in place. The machine fetches what the place releases are kept says is
 * newest and checks it as an install does. Nothing here says which version or where from. The
 * machine It runs on goes first: another at a newer version than that one would ask for
 * what the backend there does not have yet.
 */
function NewerOut({ m, host, online, act }: { m: Machine; host: string | null; online: boolean; act: ActNow }) {
  const convex = useConvex()
  // By the backend's clock, which is the one the asking was timed by
  const now = useNow(15_000)
  const stands = updateOf(m, host, now)
  // Claude Code has It's add-on there: its conversations that were open go on with the add-on they loaded, which still takes
  // clicks, and only one that never loaded it needs /reload-plugins, which its page says (see RELOAD_OPEN in the program)
  const claude = m.harnesses.some((h) => h.id === 'claude-code' && (h.addon === 'connected' || h.addon === 'needs_approval'))
  const reload = claude ? ` ${CLAUDE_OPEN}` : ''
  if (!stands) return null
  const { is, to } = stands
  if (is === 'installed')
    return (
      <p className="panel-note newer" data-tone="wait">
        {/* Said by a machine that could not start It again by itself: one started in a terminal, and one whose service was registered by an It
            from before 0.1.35, whose launcher does not say that it is the service, as well as an older It that sent every Windows machine here */}
        It {to} is installed on <bdi>{m.name}</bdi>. It runs once It is started again there. If you started It in a terminal with <code>it serve</code>, stop it
        and start it again. Otherwise run <code>it setup</code> in a terminal on that machine, which starts It again and lets the next update start it again by
        itself. As it starts it brings the add-ons in the agent apps there up to date.
        {claude
          ? ` ${CLAUDE_OPEN}`
          : ' An app that is already running goes on with the add-on it loaded until it is restarted, and its line here then says so.'}
      </p>
    )
  // An update the site asked for is over: said for a few hours, with what is left to do there
  if (is === 'done')
    return (
      <p className="panel-note newer">
        It {to} is running on <bdi>{m.name}</bdi>.{reload}
      </p>
    )
  if (is === 'behind')
    return (
      <p className="panel-note newer" data-tone="wait">
        This machine runs It {m.connectorVersion}. The machine It runs on uses {to}. A matching release has not been confirmed here. Run{' '}
        <code>it upgrade --check</code> on this machine to check for updates.
      </p>
    )
  if (is === 'working' || is === 'restarting')
    return <p className="panel-note newer">{is === 'restarting' ? `Starting again as It ${to}…` : `Updating to It ${to}…`}</p>
  // The machine It runs on is updated first, also where this one was tried and did not finish
  const first = !m.runsIt && newer(to, host)
  const again = is === 'failed' || is === 'cut-short' || is === 'not-heard'
  return (
    <p className="panel-note newer" data-tone={again ? 'bad' : undefined}>
      {withCode(
        is === 'failed'
          ? `The update to It ${to} did not finish: ${(m.upgrade?.why ?? 'it is not known why').replace(/\.$/, '')}. `
          : is === 'not-heard'
            ? `It ${to} is in place, and has not been heard from since it was started. Run \`it service logs\` on that machine to read why. `
            : is === 'cut-short'
              ? `The update to It ${to} did not finish. This machine still runs ${m.connectorVersion}. `
              : `It ${to} is out. This machine runs ${m.connectorVersion}. `,
      )}
      {first ? (
        'Update the machine It runs on first.'
      ) : (
        <UpdateButton online={online} warning={stopWarning(m)} again={again} onUpdate={() => void act(askUpdate(convex, m.id), updating(m.name))} />
      )}
    </p>
  )
}

/** The button that has a machine update to a newer It. That it was offered, and taken, is counted (used.ts). */
function UpdateButton({ online, again, warning, onUpdate }: { online: boolean; warning: string; again: boolean; onUpdate: () => void }) {
  useShown('upgrade_banner')
  return (
    <>
      {warning && `${warning} `}
      <button
        type="button"
        className="primary"
        disabled={!online}
        title={online ? undefined : 'This machine is off'}
        onClick={() => {
          used('upgrade_pressed')
          onUpdate()
        }}
      >
        {warning ? 'Update anyway' : again ? 'Try again' : 'Update'}
      </button>
    </>
  )
}

/**
 * Turn back on, beside an app that has It's add-on turned off on a machine: the machine turns it
 * on with the app's own command, and says here whether that worked and, where it did not, why.
 * It is never turned on by itself, since the person may have turned it off on purpose.
 */
function TurnBackOn({ m, h, online, act }: { m: Machine; h: Harness; online: boolean; act: Act }) {
  const turnOn = useMutation(api.machines.turnOn)
  // By the backend's clock, which is the one the asking was timed by
  const now = useNow(15_000)
  const asked = m.turnOn?.find((t) => t.harness === h.id)
  const label = appName(h.id)
  const atWork = (asked?.state === 'asked' || asked?.state === 'working') && now - asked.at < TURN_ON_MS
  if (atWork)
    return (
      <span className="row-detail row-sub" role="status">
        Turning It’s add-on back on in {label}…
      </span>
    )
  const cutShort = asked?.state === 'asked' || asked?.state === 'working'
  const failed = asked?.state === 'failed'
  // Done, and the machine has not yet said that the app has it on: it says so with its next report
  if (asked?.state === 'done')
    return (
      <span className="row-detail row-sub" role="status">
        Turned back on. Waiting for <bdi>{m.name}</bdi> to report it.
      </span>
    )
  return (
    <span className="row-detail turn-on" data-tone={failed || cutShort ? 'bad' : undefined}>
      {failed && (
        <span className="turn-on-why">{withCode(`It could not be turned back on: ${(asked?.why ?? 'it is not known why').replace(/\.$/, '')}.`)}</span>
      )}
      {cutShort && (
        <span className="turn-on-why">
          <bdi>{m.name}</bdi> did not say whether it turned It’s add-on back on.
        </span>
      )}
      <button
        type="button"
        className="link"
        disabled={!online}
        title={online ? undefined : 'This machine is off'}
        onClick={() => void act(turnOn({ machineId: m.id as Id<'machines'>, harness: h.id }))}
      >
        {failed || cutShort ? 'Try again' : 'Turn back on'}
      </button>
    </span>
  )
}

/**
 * Why a machine that is there hands nothing done on a page to an agent for now, as its
 * connector told It: the two do not fit, or it has not yet been able to ask whether they do.
 */
export const pausedFor = (why: string, machine: string): string =>
  why === 'unchecked'
    ? `${theirs(machine)} has not yet been able to ask It whether the two are of versions that work together. Until it has, nothing done on a page is handed to an agent there. ${theirs(machine)} asks again every minute.`
    : `${theirs(machine)} and It are of versions that do not work together. Until It is updated on the one that is behind, nothing done on a page is handed to an agent there, and no conversation is reopened. Run \`it status\` on ${theirs(machine)} to see which to update.`

function MachineCard({ m, now, host }: { m: Machine; now: number; host: string | null }) {
  const rename = useMutation(api.machines.rename)
  const { act, actNow, refused, forget } = useAct()
  const [name, setName] = useState<string | null>(null)
  const renaming = useOpener<HTMLButtonElement>(name !== null, () => setName(null))
  // What was said of a name goes with its field, and is said of no other, as for a display (settings.tsx)
  const typing = name !== null
  // biome-ignore lint/correctness/useExhaustiveDependencies: each time the field comes or goes
  useEffect(forget, [typing, forget])
  const online = isOnline(m, now)
  const machineId = m.id as Id<'machines'>
  // An app turned on here that the machine no longer reports finding keeps its row, which says so: left out, it went without a word
  const missing = m.harnesses.length
    ? m.wanted
        .filter((id) => (HARNESSES as readonly string[]).includes(id) && !m.harnesses.some((h) => h.id === id))
        .map((id): Harness => ({ id, addon: NOT_FOUND }))
    : []
  const known = [...m.harnesses.filter((h) => (HARNESSES as readonly string[]).includes(h.id)), ...missing]
  // Apps It cannot connect to here yet are named together in one line: there is nothing to do about them on this page
  const usable = known.filter((h) => h.addon !== 'unavailable')
  const notYet = known.filter((h) => h.addon === 'unavailable')

  return (
    <section ref={handsOn} className="panel">
      <header className="panel-head">
        {name === null ? (
          <h2 dir="auto">{m.name}</h2>
        ) : (
          <form
            className="inline"
            onSubmit={(e) => {
              e.preventDefault()
              void act(
                giveName('machine', m, name, (over) => rename({ machineId, name, ...over })).then(() => setName((now) => (now === name ? null : now))),
                'name',
              )
            }}
          >
            <input
              // biome-ignore lint/a11y/noAutofocus: opened by the person a moment ago
              autoFocus
              ref={opensChosen}
              aria-label="Machine name"
              dir="auto"
              maxLength={80}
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
        )}
        <span className="status" data-tone={online && !m.paused ? 'ok' : 'wait'}>
          {online ? (m.paused ? 'Online, paused' : 'Online') : m.connectorVersion === null ? 'Off' : `Off, last seen ${ago(m.lastSeenAt, now)}`}
        </span>
        {/* Which of several machines It is on: revoking that one ends every paired browser, and two machines may go by one name */}
        {m.runsIt && <span className="status">It runs on this machine</span>}
        <span className="grow" />
        {name === null && (
          <button ref={renaming} type="button" className="link" aria-label={`Rename ${theirs(m.name)}`} onClick={() => setName(m.name)}>
            Rename
          </button>
        )}
        <RevokeMachine m={m} />
        {/* What was refused of the machine itself, under its name. What was refused of one of its apps is under that app */}
        {refused()}
        {typing && refused('name')}
      </header>
      <NewerOut m={m} host={host} online={online} act={actNow} />
      {/* There, and handing nothing to an agent for now: said with why, since everything else about it looks ready */}
      {online && m.paused && <p className="panel-note">{withCode(pausedFor(m.paused, m.name))}</p>}
      {known.length === 0 ? (
        <p className="panel-note">
          {m.connectorVersion === null ? (
            <>
              Run <code>it setup</code> on this machine to look for agent apps.
            </>
          ) : (
            'No agent app was found on this machine.'
          )}
        </p>
      ) : (
        usable.length > 0 && (
          <ul className="rows checks">
            {usable.map((h) => (
              <AppRow key={h.id} m={m} h={h} online={online} now={now} host={host} act={act} refused={refused} />
            ))}
          </ul>
        )
      )}
      {notYet.length > 0 && (
        <div className="row not-yet">
          <span className="row-sub not-yet-names">
            Not available yet:{' '}
            {notYet
              .slice(0, -1)
              .map((h) => `${appName(h.id)}, `)
              .join('')}
          </span>
          <Why about={`${notYet.map((h) => appName(h.id)).join(', ')} not available yet`} tail={<span className="row-sub">{appName(notYet.at(-1)!.id)}</span>}>
            {notYet.map((h) => (
              <span key={h.id}>{h.detail ? withCode(h.detail) : `It cannot connect to ${appName(h.id)} here yet.`}</span>
            ))}
          </Why>
        </div>
      )}
    </section>
  )
}

/**
 * One agent app on a machine: how it stands there, the switch that connects it, and Auto-wake with
 * how it is reopened. What the person chose of these is shown from when they choose it, so that a
 * second press takes it back, also while It cannot be reached.
 */
function AppRow({
  m,
  h,
  online,
  now,
  host,
  act,
  refused,
}: {
  m: Machine
  h: Harness
  online: boolean
  now: number
  host: string | null
  act: Act
  refused: (at: string) => ReactNode
}) {
  const toggle = useMutation(api.machines.toggle)
  const setWake = useMutation(api.machines.wake)
  const chooseMode = useMutation(api.machines.wakeMode)
  const machineId = m.id as Id<'machines'>
  const wanted = m.wanted.includes(h.id)
  const on = useChosen(wanted)
  const here = `${appName(h.id)} on “${theirs(m.name)}”`
  const fixed = h.addon === 'unavailable' || h.addon === 'too_old'
  const is = standing(h, on.shown, online)
  // Only for a selected app It can reopen a closed conversation of
  const couldWake = wanted && !fixed && h.addon !== NOT_FOUND && (WAKES as readonly string[]).includes(h.id)
  // And only on a machine of a system It reopens conversations on
  const wakeable = couldWake && wakesOn(m.system, m.reopens)
  const wake = useChosen(m.wakes.some((w) => w.harness === h.id))
  const wakes = wake.shown
  // What has to come before Auto-wake can be turned on, which It refuses for an app that is not connected: said beside a switch that is off, which cannot be pressed meanwhile
  const first =
    wakes || h.addon === 'connected' || h.addon === 'needs_approval'
      ? null
      : h.addon === 'disabled'
        ? `It’s add-on is turned back on in ${appName(h.id)}`
        : `${appName(h.id)} is connected`
  // Whether a conversation It reopens runs under the app's own automatic reviewer: only for an app that has one, and only said where Auto-wake is on
  // The mode its reopened conversations run in: only for an app that offers a choice, and only said where Auto-wake is on
  const modes = wakeable && wakes ? WAKE_MODES[h.id as AppName] : undefined
  const inForce = wakeModeOf(m.wakeModes, h.id)
  // Whether the person has chosen a mode for it here, or the app's default is in force only because nothing was chosen.
  // Showing the choice never chooses: only a click does
  const picked = useChosen((m.wakeModes ?? []).some((w) => w.harness === h.id) ? (inForce ?? '') : '')
  const chosenHere = picked.shown !== ''
  const mode = picked.shown || inForce
  // What that mode is called where new pages are started, where that is another name than the app's own
  const asking = askingOf(h.id, mode)?.name
  const asked = asking !== modes?.choices.find((c) => c.id === mode)?.label ? asking : undefined
  return (
    <li className="row">
      <label className="row-main switch-row" htmlFor={`app-${machineId}-${h.id}`}>
        <span className="row-name check-name">
          {appName(h.id)}
          {h.version && <span className="mono row-version">{h.version}</span>}
        </span>
      </label>
      <span className="status check-note" data-tone={is.tone} title={is.title}>
        {is.word}
      </span>
      {/* Why, and what to do about it: in words that can be read without a pointer where something is wrong, and a press away where nothing is */}
      {is.tone !== 'ok' &&
        is.detail &&
        (is.tone === 'bad' ? <span className="row-detail">{withCode(is.detail)}</span> : <Why about={appName(h.id)}>{withCode(is.detail)}</Why>)}
      {/* At the row's end, as every switch of Displays and Settings is, and named with the machine's name, as theirs are with the display's */}
      <input
        id={`app-${machineId}-${h.id}`}
        type="checkbox"
        role="switch"
        aria-label={`${appName(h.id)}, ${theirs(m.name)}`}
        aria-checked={on.shown}
        checked={on.shown}
        // One that is too old cannot be turned on, and one that is on can always be turned off
        disabled={fixed && !wanted}
        // One box at a time: two ticked in quick succession must not undo each other
        onChange={() =>
          on.choose(
            !on.shown,
            act(
              orLetGo(toggle({ machineId, harness: h.id, on: !on.shown, ...switchMade() }), () => switchedSaid(here, on.shown)),
              h.id,
            ),
          )
        }
      />
      {refused(h.id)}
      {on.shown && h.addon === 'disabled' && (TURNS_ON as readonly string[]).includes(h.id) && (
        <TurnBackOn m={m} h={h} online={online} act={(p) => act(p, h.id)} />
      )}
      {on.shown &&
        (approvedHere(h) ? <HooksToApprove machine={m} app={h} online={online} now={now} host={host} /> : <HooksApproved machine={m} app={h} now={now} />)}
      {wakeable && (
        <div className="row-detail wake">
          <label className="switch-row wake-row">
            <span className="switch-text">
              <span className="wake-name">Auto-wake</span>
              {/* Said where it can be read, and not only where a pointer rests, before it is turned on as well as after: it runs an agent with nobody there */}
              <span className="row-sub">
                {wakes && h.runtime?.state === 'incompatible'
                  ? 'On, waiting for the add-on to be repaired'
                  : wakes && h.runtime?.idle === false
                    ? 'On, waiting while this app is open'
                    : `Opens ${appName(h.id)} here, with nobody watching, when you use a page whose conversation is closed.`}
                {first && ` You can turn it on once ${first}.`}
              </span>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-checked={wakes}
              aria-label={`Auto-wake ${appName(h.id)}, ${theirs(m.name)}`}
              checked={wakes}
              // A connection failure must not stop the owner from turning existing permission off.
              disabled={first !== null}
              onChange={() =>
                wake.choose(
                  !wakes,
                  act(
                    orLetGo(setWake({ machineId, harness: h.id, on: !wakes, ...switchMade() }), () => switchedSaid(`Auto-wake for ${here}`, wakes)),
                    h.id,
                  ),
                )
              }
            />
          </label>
          {modes && (
            <div className="wake-modes">
              <label className="wake-name wake-modes-name" htmlFor={`wake-mode-${machineId}-${h.id}`}>
                How {appName(h.id)} is reopened
              </label>
              {modes.choices.length === 1 ? (
                // One mode is no choice: its name, as plain text
                <span id={`wake-mode-${machineId}-${h.id}`} className="wake-mode-one">
                  {modes.choices[0]!.label}
                </span>
              ) : (
                <select
                  id={`wake-mode-${machineId}-${h.id}`}
                  aria-label={`How ${appName(h.id)} is reopened, ${theirs(m.name)}`}
                  className="grid-sort wake-mode-pick"
                  // Nothing chosen shows the starting value as that, and choosing the same mode makes it a
                  // choice of the person's own. What shows it is kept out of the list, where it read as
                  // another mode of the same name beside the mode itself, which the list marks as the default
                  value={chosenHere ? (mode ?? '') : ''}
                  onChange={(e) => {
                    const to = e.target.value
                    const asked = () => chooseMode({ machineId, harness: h.id, mode: to, ...switchMade() })
                    if (to)
                      picked.choose(
                        to,
                        act(
                          orLetGo(asked(), () => `How ${here} is reopened was chosen elsewhere meanwhile, and stays so.`),
                          h.id,
                        ),
                      )
                  }}
                >
                  {!chosenHere && (
                    <option value="" hidden>
                      {modeSaid(modes.choices.find((c) => c.id === modes.default) ?? { id: modes.default, label: modes.default }, modes.default)}
                    </option>
                  )}
                  {modes.choices.map((c) => (
                    <option key={c.id} value={c.id}>
                      {modeSaid(c, modes.default)}
                    </option>
                  ))}
                </select>
              )}
              {/* One line, for the mode in force now: on a machine whose It is from before the choice, what that It does instead */}
              <span className="row-sub wake-mode-say">
                {!(m.modes ?? []).includes(h.id)
                  ? chosenHere
                    ? 'This machine runs an older It, which holds to this choice only once it is updated.'
                    : `This machine runs an older It, which reopens ${appName(h.id)} as it always did until it is updated.`
                  : (modes.choices.find((c) => c.id === mode)?.says ?? modes.choices[0]!.says)}
              </span>
              {/* What a start goes by where the person chose nothing for new pages (`defaultMode`): the choice is of more than what is reopened */}
              {(m.starts ?? []).some((s) => s === startRoute(h.id) || s === startRoute(h.id, 't3')) && startModes(h.id).some((c) => c.id === mode) && (
                <span className="row-sub wake-mode-say">
                  New pages start this way too{asked ? `, as “${asked}”` : ''}, unless you choose another for them in Settings.
                </span>
              )}
            </div>
          )}
        </div>
      )}
      {couldWake && !wakeable && <span className="row-detail row-sub">{noWakeHere(m.system)}</span>}
    </li>
  )
}
