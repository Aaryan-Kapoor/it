// Approving It's hooks in an agent app on a machine, under Machines. Codex runs no hook until the
// person has approved it, and asks only in its own windows on that machine: here the person is
// shown what it asks about, as Codex on that machine lists it, and answers for just that. The
// machine then hands the answer to Codex by Codex's own means.
import { APPROVE_MS, APPROVED_SAID_MS, APPROVES, newer, type ShownHook } from '@it/protocol'
import { useConvex } from 'convex/react'
import { type ReactNode, useEffect, useState } from 'react'
import { appName } from './appmark'
import { askNow } from './backend'
import { CALL_STILL_MS } from './call'
import { breakable, Dialog, useTaking } from './dialog'
import { api, type Id } from './lib'
import { CODEX_IN_T3 } from './readiness'
import { theirs } from './theirs'
import { withCode } from './update'

/** The hooks an app asks about on a machine, as the machine says them, or why they cannot be approved from here. */
export interface Review {
  harness: string
  token?: string
  hooks?: ShownHook[]
  why?: string
}
/** An approval given here, and how far its machine has got with it. */
export interface Approval {
  harness: string
  token: string
  at: number
  state: 'asked' | 'working' | 'failed' | 'done'
  why?: string
  open?: boolean
}
interface On {
  machine: { id: string; name: string; connectorVersion: string | null; review?: Review[]; approves?: string[]; approve?: Approval[] }
  app: { id: string; addon: string; detail?: string }
  online: boolean
  /** By the backend's clock, which is the one an approval was timed by. */
  now: number
}
/** Whether an app on a machine waits for an approval that can be given here. */
export const approvedHere = (app: { id: string; addon: string }): boolean => app.addon === 'needs_approval' && (APPROVES as readonly string[]).includes(app.id)

/** When a hook runs, as the person would say it, in the order they come in a conversation. One that It does not know is named as the app names it. */
const MOMENTS: [event: string, when: string][] = [
  ['sessionStart', 'When a conversation starts'],
  ['userPromptSubmit', 'When you send a message'],
  ['postToolUse', 'After each tool its agent uses'],
  ['stop', 'When a turn ends'],
]
/** How many there are, in a word where there are few. */
const COUNT = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
const placeOf = (event: string) => MOMENTS.findIndex(([e]) => e === event) + 1 || MOMENTS.length + 1
const whenOf = (event: string, app: string) => MOMENTS.find(([e]) => e === event)?.[1] ?? `At what ${app} calls ${event}`

/**
 * What an approval that was taken changes, said for a while under the app. New conversations run
 * the hooks. One that was open does where Codex's terminals share one server, which was told
 * (`open`), and otherwise once it is opened again.
 */
export function HooksApproved({ machine, app, now }: Omit<On, 'online'>) {
  const given = machine.approve?.find((a) => a.harness === app.id)
  if (given?.state !== 'done' || app.addon !== 'connected' || now - given.at > APPROVED_SAID_MS) return null
  const label = appName(app.id)
  return (
    <span className="row-detail row-sub" role="status">
      Approved. New {label} conversations on <bdi>{theirs(machine.name)}</bdi> run It’s hooks
      {given.open
        ? ', and those open in a terminal do from their next step. If one does not, open it again.'
        : '. One that was already open does once you open it again.'}
    </span>
  )
}

/** Said of an approval that was not taken where its machine did not say why. */
const NOT_KNOWN = 'Nothing was approved, and it is not known why.'
/** Under an app that waits for the person's approval of It's hooks: what that means, and the button that shows them. */
export function HooksToApprove({ machine, app, online, now, host }: On & { host: string | null }) {
  const [looking, setLooking] = useState<Review | null>(null)
  const label = appName(app.id)
  const on = <bdi>{theirs(machine.name)}</bdi>
  const review = machine.review?.find((r) => r.harness === app.id)
  // One that was given for other hooks than wait now says nothing of these. Why one was not taken is said until the machine says something new
  const given = machine.approve?.find((a) => a.harness === app.id && (a.state === 'failed' || !review?.token || a.token === review.token))
  const under = given?.state === 'asked' || given?.state === 'working'
  const line = (said: ReactNode, tone?: 'bad') => (
    <span className="row-detail approve" data-tone={tone}>
      {said}
    </span>
  )
  if (given && under && now - given.at < APPROVE_MS)
    return (
      <span className="row-detail approve" role="status">
        Approving in {label} on {on}…
      </span>
    )
  // Taken, and the machine has not yet said that the app asks no more: it says so with its next report
  if (given?.state === 'done' && now - given.at < APPROVE_MS)
    return (
      <span className="row-detail approve" role="status">
        Approved. Waiting for {on} to report it.
      </span>
    )
  const failed = given?.state === 'failed'
  if (!review && !failed)
    return line(
      !online ? (
        <>{on} is off. You can approve once it is on.</>
      ) : !machine.approves?.includes(app.id) && newer(host, machine.connectorVersion) ? (
        <>
          {on} runs It {machine.connectorVersion}, which cannot take an approval from here. Update It there first.
        </>
      ) : (
        <>
          Asking {label} on {on} what it wants approved…
        </>
      ),
    )
  if (!review?.token || !review.hooks)
    return failed ? line(withCode(given.why ?? NOT_KNOWN), 'bad') : line(withCode(review?.why ?? `${label} did not say what it wants approved.`))
  return (
    <span className="row-detail approve" data-tone={failed || under ? 'bad' : undefined}>
      <span className="approve-why">
        {!online ? (
          <>{on} is off. You can approve once it is on.</>
        ) : failed ? (
          withCode(given.why ?? NOT_KNOWN)
        ) : under ? (
          <>{on} did not say whether the approval was taken.</>
        ) : (
          <>
            {label} runs none of It’s hooks here until you approve them, so what you do on a page reaches it only once it is idle.
            {app.detail?.includes(CODEX_IN_T3) && ' Threads in T3 Code need no approval.'}
          </>
        )}
      </span>
      <button type="button" className="link" disabled={!online} title={online ? undefined : 'This machine is off'} onClick={() => setLooking(review)}>
        {failed || under ? 'Review again' : 'Review and approve'}
      </button>
      {looking && <Approve machine={machine} label={label} app={app.id} online={online} shown={looking} live={review} onClose={() => setLooking(null)} />}
    </span>
  )
}

/**
 * The question itself: which machine, what runs there, and when. What is approved is what was
 * shown as the dialog opened, by its `token` and in the very words that were on the screen. Where the machine lists something else by now, that
 * is said, and it has to be looked at before it can be approved. The button takes no press until
 * the hooks have been on the screen for a moment, as with a call's answers.
 */
function Approve({
  machine,
  label,
  app,
  online,
  shown: first,
  live,
  onClose,
}: {
  machine: On['machine']
  label: string
  app: string
  online: boolean
  shown: Review
  live: Review
  onClose: () => void
}) {
  const convex = useConvex()
  const { taking, held, take, stop, said } = useTaking()
  const [shown, setShown] = useState(first)
  const [settled, setSettled] = useState(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: begun again for what is shown in its place
  useEffect(() => {
    setSettled(false)
    const timer = setTimeout(() => setSettled(true), CALL_STILL_MS)
    return () => clearTimeout(timer)
  }, [shown.token])
  const token = shown.token
  const hooks = [...(shown.hooks ?? [])].sort((a, b) => placeOf(a.event) - placeOf(b.event))
  const commands = [...new Set(hooks.map((h) => h.command))]
  const changed = live.token !== token
  const close = () => {
    stop()
    onClose()
  }
  const ready = settled && online && !taking && !changed && token !== undefined
  const approve = async () => {
    if (!ready) return
    const taken = await take({
      what: 'this',
      was: 'approved',
      take: (asker) => askNow(convex, api.machines.approve, { machineId: machine.id as Id<'machines'>, harness: app, token, hooks: shown.hooks ?? [] }, asker),
    })
    if (taken) onClose()
  }
  const on = <bdi>{theirs(machine.name)}</bdi>
  return (
    <Dialog title={`Let ${label} run It’s hooks on ${theirs(machine.name)}?`} onClose={close} className="approving" held={held}>
      <p className="modal-lede">
        {label} asks before it runs an add-on’s hooks. {hooks.length === 1 ? 'This one is' : `These ${COUNT[hooks.length] ?? hooks.length} are`} It’s, and
        nothing else is approved. {hooks.length === 1 ? 'It' : 'Each'} runs this on {on}, as you and outside {label}’s sandbox:
      </p>
      {commands.map((command) => (
        <div key={command} className="approve-hooks">
          <code dir="ltr" className="approve-command">
            {breakable(command)}
          </code>
          <ul>
            {hooks
              .filter((h) => h.command === command)
              .map((h) => (
                <li key={h.event}>{whenOf(h.event, label)}</li>
              ))}
          </ul>
        </div>
      ))}
      <p className="modal-lede">That is how what you do on a page reaches the conversation. When It’s add-on changes, {label} asks you again.</p>
      {changed && (
        <p className="error" role="alert">
          {live.token ? 'What there is to approve has changed since you opened this. ' : 'There is nothing to approve here any more.'}
          {live.token && (
            <button type="button" className="link" onClick={() => setShown(live)}>
              Show it as it is now
            </button>
          )}
        </p>
      )}
      {!online && (
        <p className="error" role="alert">
          {on} is off. You can approve once it is on.
        </p>
      )}
      {said}
      <div className="modal-actions">
        <button type="button" className="primary" aria-disabled={!ready || undefined} onClick={() => void approve()}>
          <span>Approve on {on}</span>
        </button>
        {/* biome-ignore lint/a11y/noAutofocus: the safe choice has the keyboard as the question opens */}
        <button type="button" autoFocus aria-disabled={held || undefined} onClick={() => held || close()}>
          Cancel
        </button>
      </div>
    </Dialog>
  )
}
