// What the view of a workspace reads and does: the workspace as the backend gives it, its status
// worked out again as time passes, the agent's recent lines, what the person types (kept in this
// browser until It has it, as a click is), and the person's own controls over it.

import { againId, modelNamed, startChoiceOffered, startRoute, TAKES, type WorkspaceFailure } from '@it/protocol'
import { useConvex, useMutation } from 'convex/react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { appChoiceName, appName } from './appmark'
import { changeDraft, type FileSaid, giveBack, together } from './attach'
import { useBack } from './back'
import { askTwice } from './backend'
import { api, backendTakes, displayKey, heardBy, type Id, navigate, refusal, serverNow, useBackendTakes, useNow } from './lib'
import { useWithModels } from './machine-models'
import { orWaits, say, UNDO } from './notifications'
import { stopsGoing, useOnWay } from './onway'
import { dismissMessage, messageWorkspace, outboxChanges, pendingMessages, sendingProgress, thisSession, watchOutbox, workspaceOutbox } from './outbox'
import { holdPending } from './pending'
import { useKept } from './quietly'
import { Sha256 } from './sha256'
import { alternativesFor, type MachineRow, machineOnline, startRefused } from './start-data'
import { fillComposer, type StartFill } from './startfill'
import { theirs } from './theirs'
import { type FailureWords, promptAgain, type Remedy, remedyLabel, statusNow, type Workspace } from './workspace-words'

const NO_MACHINES: readonly MachineRow[] = []

/** The questions `useWorkspace` asks of a workspace, each by its id. */
export const askedOfWorkspace = () => (backendTakes(TAKES.workspaceTalk) ? [api.workspaces.standing, api.workspaces.messages] : [api.workspaces.get])
/** The workspace as the backend gives it, with its status as it stands by this browser's clock, looked at every second. */
export function useWorkspace(key: string) {
  // Where It fails to say how it stands, the workspace stays as it was last said to, with what is typed
  // in it and in its page; and so it does while it is asked for in the other of its two forms
  const last = useRef<{ key: string; w: Workspace } | undefined>(undefined)
  const kept = last.current?.key === key ? last.current.w : undefined
  // Its conversation is asked for by itself where the backend takes that: a line of what the agent
  // is doing, or its machine being heard from, then sends what changed and not all that was said
  const apart = useBackendTakes(TAKES.workspaceTalk)
  const parts = apart ? { key } : 'skip'
  const standing = useKept(api.workspaces.standing, parts, kept !== undefined) as (Omit<Workspace, 'messages'> & { newest: string | null }) | undefined
  const messages = useKept(api.workspaces.messages, parts, kept !== undefined) as Workspace['messages'] | undefined
  // The two are of one moment, as the client gives them. Should they ever not be, as where one of them
  // fails and the other goes on, they are not put together, and the whole is asked for instead
  const both = standing !== undefined && messages !== undefined
  const fit = both && standing.newest === (messages.at(-1)?.id ?? null)
  const whole = useKept(api.workspaces.get, apart && (fit || !both) ? 'skip' : { key }, kept !== undefined) as Workspace | undefined
  const said = useMemo(() => (fit ? { ...standing, messages } : whole), [fit, standing, messages, whole])
  if (said) last.current = { key, w: said }
  const got = said ?? kept
  const now = useNow(1_000)
  const state = got ? statusNow(got, heardBy(now)) : null
  return { w: got, now, status: state?.status ?? null, failure: state?.failure ?? null, stopping: state?.stopping ?? false }
}

/** Whether the live connection to It is there now. */
export function useConnected(): boolean {
  const convex = useConvex()
  return useSyncExternalStore(
    useCallback((fn: () => void) => convex.subscribeToConnectionState(fn), [convex]),
    () => convex.connectionState().isWebSocketConnected,
  )
}

/** What this browser holds of a message it has not seen among the workspace's own yet. */
export interface Held {
  id: string
  text: string
  at: number
  refused?: string
  sending: boolean
  landed?: boolean
  files?: FileSaid[]
  /** How far its files have got, from 0 to 1, while they are being sent from this tab. */
  progress?: number
}
const said = (f: File): FileSaid => ({ name: f.name, type: f.type || 'application/octet-stream', size: f.size })

/** An id for what is typed, made once for each message, so that sending it again after a lost answer is the same message. */
const fresh = () => `typed-${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')}`

/**
 * What the person types to the workspace's agent, and what this browser still holds of it: each
 * message is kept here before it is sent and until It has it, and is shown as theirs at once. One
 * It has taken stays shown from here until it is among the workspace's own messages, so that
 * nothing the person typed blinks out between the two.
 */
export function useTyping(user: string, key: string, kept: Workspace['messages'] | undefined) {
  const convex = useConvex()
  useSyncExternalStore(watchOutbox, outboxChanges)
  const outbox = workspaceOutbox(key)
  const held = pendingMessages(user, outbox)
  /** What is being sent from here, by its id: the files that go with its words, and whether it was refused and given back. */
  const going = useRef(new Map<string, { files: File[]; back?: true }>())
  // Words It refused go back into the box to be mended, with their files, as they do above a page
  // (`Talk`), or beside it where something is in it, after what is there already. Not where this tab
  // has their files no more: the message then says itself that it was not sent
  const refused = held.find((h) => h.refused && (!h.files || going.current.has(h.id)))
  useEffect(() => {
    if (!refused?.refused || !pendingMessages(user, outbox).some((h) => h.id === refused.id)) return
    const was = going.current.get(refused.id)
    if (was) was.back = true
    going.current.delete(refused.id)
    dismissMessage(user, outbox, refused.id)
    giveBack(
      key,
      refused.text,
      (was?.files ?? []).map((file, i) => ({ id: `${refused.id}-${i}`, file })),
    )
    say(refused.refused, 'error')
  }, [refused, user, outbox, key])
  const [landing, setLanding] = useState<{ id: string; text: string; at: number; actionId: string; files: FileSaid[] }[]>([])
  const arrived = useMemo(() => new Set((kept ?? []).map((m) => m.actionId).filter(Boolean)), [kept])
  const stillLanding = landing.filter((l) => !arrived.has(l.actionId))
  useEffect(() => {
    if (stillLanding.length !== landing.length) setLanding(stillLanding)
  }, [stillLanding, landing.length])
  const send = useCallback(
    async (text: string, files: File[] = []): Promise<boolean> => {
      const typed = text.trim()
      if (!typed && !files.length) return false
      // A message refused for good that could not be given back stays shown until the person sends
      // another. Its words are kept beside the box then, and are not gone with what is sent
      for (const h of pendingMessages(user, outbox)) {
        if (!h.refused) continue
        dismissMessage(user, outbox, h.id)
        if (h.text) changeDraft(key, (d) => ({ ...d, failed: together(d.failed, { text: h.text, files: [] }) }))
      }
      const id = fresh()
      const at = Date.now()
      const own: { files: File[]; back?: true } = { files }
      going.current.set(id, own)
      const sent = messageWorkspace(convex, user, key, id, typed, files).then((r) => {
        going.current.delete(id)
        if (r.actionId) setLanding((was) => [...was, { id, text: typed, at, actionId: r.actionId as string, files: files.map(said) }])
        return true
      })
      // Files take a while to go: once the message is kept here, the box is free for the next, and the message shows how far its files have got
      const later = new Promise<'later'>((r) => setTimeout(() => r('later'), files.length ? 600 : 60_000))
      try {
        const first = await Promise.race([sent, later])
        if (first === 'later' && pendingMessages(user, outbox).some((h) => h.id === id)) {
          sent.catch(() => {})
          return true
        }
        return await sent
      } catch (err) {
        // Kept here to be sent later, and shown so with the box cleared, or refused, and given back above
        if (own.back || pendingMessages(user, outbox).some((h) => h.id === id)) return true
        throw err
      }
    },
    [convex, user, key, outbox],
  )
  // They were timed by this browser's own clock, and the view goes by It's: a browser a few seconds
  // behind would have each message said at once to be kept here, as if It were away
  const itsClock = serverNow() - Date.now()
  return {
    held: [
      ...held.map((h) => ({ ...h, at: h.at + itsClock, progress: sendingProgress(user, outbox, h.id) })),
      ...stillLanding.map((l) => ({ id: l.id, text: l.text, at: l.at + itsClock, sending: true, landed: true, files: l.files })),
    ] as Held[],
    send,
  }
}

/** A mutation of the owner's, asked once at a time, with what It said if it refused. */
function useAsk<A extends Record<string, unknown>, R>(run: (args: A) => Promise<R>, user: string | null) {
  const [busy, setBusy] = useState(false)
  const live = useRef(true)
  useEffect(
    () => () => {
      live.current = false
    },
    [],
  )
  const ask = useCallback(
    async (args: A): Promise<R> => {
      setBusy(true)
      const release = user ? holdPending(user) : () => {}
      try {
        return await run({ ...args, expectedSession: thisSession() })
      } finally {
        release()
        if (live.current) setBusy(false)
      }
    },
    [run, user],
  )
  return [ask, busy] as const
}

/** The owner's controls over a workspace: stop its agent, rename it, archive it and bring it back, and start it again. */
export function useControls(user: string | null, key: string) {
  const [askStop] = useAsk(useMutation(api.workspaces.stop), user)
  // A stop on its way is this tab's and not the view's: opened again, the view says so, and offers no second
  const stopping = useOnWay(stopsGoing).has(key)
  const stop = useCallback(
    async (args: Parameters<typeof askStop>[0]) => {
      stopsGoing.set(key, true)
      try {
        return await askStop(args)
      } finally {
        stopsGoing.delete(key)
      }
    },
    [askStop, key],
  )
  const [rename] = useAsk(useMutation(api.workspaces.rename), user)
  const [archive] = useAsk(useMutation(api.workspaces.archive), user)
  const [unarchive] = useAsk(useMutation(api.workspaces.unarchive), user)
  const [start, starting] = useAsk(useMutation(api.workspaces.start), user)
  const [pin] = useAsk(useMutation(api.workspaces.pin), user)
  const [unpin] = useAsk(useMutation(api.workspaces.unpin), user)
  return { stop, stopping, rename, archive, unarchive, start, starting, pin, unpin }
}

/** The names given here that It has not answered yet, each by its workspace: another given after one is given over that one. */
const namesGiven = new Map<string, string>()
/**
 * Gives a workspace another name, with the one it went by: a name that waited for It is not put over
 * one the person gave it on another screen meanwhile, and that it was not is said, as what else a
 * name is refused for is.
 */
export function giveName(rename: (args: { key: string; title: string; over?: string }) => Promise<unknown>, key: string, title: string, was: string): void {
  const over = namesGiven.get(key) ?? was
  namesGiven.set(key, title)
  orWaits(rename({ key, title, ...(backendTakes(TAKES.renameOver) ? { over } : {}) }))
    .catch((err) => say(refusal(err).message, 'error'))
    .finally(() => namesGiven.get(key) === title && namesGiven.delete(key))
}
/**
 * What a field that a name is changed in holds. A name given meanwhile, by the agent or on another
 * screen, takes the field's place while nothing has been typed in it, and what the person typed is
 * never replaced. `giveUp` is what Escape does in it, and Back on a phone does the same (back.ts).
 */
export function useNameField(title: string, giveUp: () => void): [string, (text: string) => void] {
  useBack(true, giveUp)
  const [text, setText] = useState(title)
  const [from, setFrom] = useState(title)
  if (title !== from) {
    setFrom(title)
    if (text === from) setText(title)
  }
  return [text, setText]
}

/** What of a workspace is needed to start it again. */
export type Again = Pick<Workspace, 'key' | 'title' | 'harness' | 'via' | 'machine' | 'folderPath' | 'mode' | 'showOn' | 'again'>
/** What else was chosen for a start, which a start again is made with: the model and its effort, and the screen its page opens on as well. */
export interface Chosen {
  model?: string
  effort?: string
  showOn?: Id<'displays'>
}

/** Starts a workspace again as it was, with what was asked, in another app where one is named. Answers the new workspace's id. */
export async function startAgain(
  start: (
    args: {
      machineId: Id<'machines'>
      harness: string
      via?: 't3'
      folder: string
      mode?: string
      prompt: string
      displayKey: string
      clientId: string
    } & Chosen,
  ) => Promise<{ key: string }>,
  w: Again,
  prompt: string,
  harness = w.harness,
  via: string | null = w.via,
  /** The start's one id, which the backend takes as the same start where it is sent again. */
  clientId = againId(w.key),
  chosen: Chosen = {},
): Promise<string> {
  const { key } = await start({
    machineId: w.machine.id as Id<'machines'>,
    harness,
    ...(via === 't3' ? { via: 't3' as const } : {}),
    folder: w.folderPath,
    ...(w.mode !== null && harness === w.harness ? { mode: w.mode } : {}),
    prompt,
    displayKey: displayKey(),
    clientId,
    ...chosen,
  })
  return key
}

/**
 * The starts again that are on their way, by the workspace they follow: a press while one is on its
 * way does nothing. However often Try again is pressed, and wherever (the seat or the workspace's
 * card, this browser or another, or one that was cut off and sends it late), one start is made: each
 * is sent under the one id that is made of the workspace it follows (`againId`), with what was typed
 * to be added to what it asks, where something was, which makes it another start. One that was
 * refused was not made, and is made under the same id once it can be.
 */
const againGoing = new Set<string>()
/** What was typed to be added to a start again, as its id has it: short, and the same wherever the same is typed. */
const addedAs = (typed: string): string | undefined =>
  typed.trim() ? new Sha256().update(new TextEncoder().encode(typed.trim())).hex().slice(0, 32) : undefined

/** The sentence that says the files of a first try are not sent again, where there were any. */
export function filesNotAgain(files: readonly FileSaid[]): string | null {
  if (!files.length) return null
  return files.length === 1
    ? `The file sent with the first try, ${theirs(files[0]!.name)}, cannot be sent again.`
    : `The ${files.length} files sent with the first try cannot be sent again.`
}

/**
 * What can be done about a start that failed, as its workspace offers it: each remedy its words
 * call for that can be done now, with its label, and doing it. Try again
 * starts it again at once, with the whole of what was asked; the others open the composer
 * filled in with it, ready to change. The files of the first try are not sent again, and
 * `filesNote` says so where there were any.
 */
export function useRemedies(
  w: Again,
  failure: WorkspaceFailure | null,
  words: FailureWords,
  machines: readonly MachineRow[] | undefined,
  now: number,
  owner: boolean,
) {
  const convex = useConvex()
  const takesPrompt = useBackendTakes(TAKES.startPrompt)
  // (Functions from before they said the model and the effort say neither)
  const asked = useKept(api.workspaces.prompt, owner && takesPrompt ? { key: w.key } : 'skip', true) as
    | { prompt: string | null; files: FileSaid[]; model?: string | null; effort?: string | null }
    | undefined
  const archive = useMutation(api.workspaces.archive)
  const [busy, setBusy] = useState(false)
  /** Whether a start again asked here is on its way to It, which has not answered. */
  const [sending, setSending] = useState(false)
  const alt = alternativesFor(w, machines ?? [], now)
  const { machines: withModels } = useWithModels(machines ?? NO_MACHINES)
  const here = withModels.find((m) => m.id === w.machine.id)
  const canRetry = failure !== 'machine_gone' && here !== undefined && machineOnline(here, now)
  const list: { r: Remedy; label: string }[] = []
  // Started again already, here or in another browser: the way to that is all there is to do about it
  if (w.again && words.remedies.length) list.push({ r: 'started', label: remedyLabel('started') })
  for (const r of words.remedies) {
    if (!owner || w.again) break
    if (r === 'retry' && canRetry) list.push({ r, label: remedyLabel(r) })
    else if (r === 'other-app' && alt.app) list.push({ r, label: remedyLabel(r, appChoiceName(alt.app.harness, alt.app.via)) })
    else if ((r === 'other-app' || r === 'machine') && alt.machine) list.push({ r: 'machine', label: remedyLabel('machine', theirs(alt.machine.name)) })
    else if (r === 'machine' || r === 'machines' || ((r === 'folder' || r === 'edit' || r === 'mode') && here)) list.push({ r, label: remedyLabel(r) })
  }
  const unique = list.filter((x, i) => list.findIndex((y) => y.r === x.r) === i)
  const filesNote = filesNotAgain(asked?.files ?? [])
  // It is started again with the model and the effort that were chosen, where its machine still offers them
  // under the name that model has there now
  const model = (here && modelNamed(here.startModels?.[startRoute(w.harness, w.via)], asked?.model)?.id) ?? asked?.model ?? undefined
  const effort = asked?.effort ?? undefined
  const offered = !here || startChoiceOffered(here.startModels, startRoute(w.harness, w.via), model, effort)
  const chosen: Chosen = offered ? { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } : {}
  const choiceNote = offered
    ? null
    : `The ${model ? 'model' : 'effort'} chosen for it is not offered on ${theirs(w.machine.name ?? 'its machine')} any more. Try again starts it with ${appName(w.harness)}’s default.`

  /** The whole of what was asked, with the model and the effort chosen for it: from the backend where it says them, or else the first of the person's words it keeps. */
  const wholeOf = async (): Promise<{ prompt: string; model?: string | null; effort?: string | null }> => {
    // Pressed before that was here, it is asked for now, so that nothing chosen is left behind
    const got = asked ?? (backendTakes(TAKES.startPrompt) ? ((await convex.query(api.workspaces.prompt, { key: w.key })) as NonNullable<typeof asked>) : null)
    const { model, effort } = got ?? {}
    if (got?.prompt) return { prompt: got.prompt, model, effort }
    const full = (await convex.query(api.workspaces.get, { key: w.key })) as { messages: { who: string; text: string }[] }
    return { prompt: full.messages.find((m) => m.who === 'person')?.text ?? w.title, model, effort }
  }
  /** Whether the person is still at the workspace. What waited for It may be answered long after they went elsewhere, and does not take them from there. */
  const stillHere = () => location.pathname === `/w/${w.key}`
  /** Does it, and answers whether what was typed, where something was, went with it: where not, it is to be kept where it was typed. */
  const run = async (r: Remedy, typed?: string, files: File[] = []): Promise<boolean> => {
    if (r === 'machines') {
      navigate('/machines')
      return !typed
    }
    if (r === 'started') {
      if (w.again) navigate(`/w/${w.again}`)
      return !typed
    }
    // One start again at a time for a workspace, wherever it was asked for. What is typed meanwhile is in none, and stays in its box
    if (r === 'retry' && againGoing.has(w.key)) {
      if (typed) say(`${appName(w.harness)} is being started again already. What you typed is still in the box.`)
      return false
    }
    if (r === 'retry') {
      againGoing.add(w.key)
      setSending(true)
    }
    setBusy(true)
    try {
      const { prompt: whole, model, effort } = await wholeOf()
      if (r === 'retry') {
        const asked = promptAgain(whole, typed ?? '')
        const id = againId(w.key, addedAs(typed ?? ''))
        let key: string
        try {
          // Under its one id it is the same start, so that it is asked once more where the first asking met trouble
          const again = (more: Chosen) =>
            startAgain((args) => askTwice(convex, (calls) => calls.mutation(api.workspaces.start, args)), w, asked, w.harness, w.via, id, more)
          const showOn = backendTakes(TAKES.startShowOn) && w.showOn ? { showOn: w.showOn as Id<'displays'> } : null
          key = await again({ ...chosen, ...showOn }).catch((err) => {
            // A screen that cannot show it any more keeps nothing from starting
            const r = refusal(err) as ReturnType<typeof refusal> & { locked?: unknown; notPaired?: unknown }
            if (!showOn || !(r.locked || r.notPaired)) throw err
            say(`${r.message} It is started without that screen.`)
            return again(chosen)
          })
        } catch (err) {
          // In the composer's words, with both named, where the machine still has a name
          throw w.machine.name === null ? err : startRefused(err, appChoiceName(w.harness, w.via), w.machine.name)
        }
        // The start that failed has its successor, and goes from Pages; it is still under Archived
        void archive({ key: w.key }).catch(() => {})
        if (stillHere()) navigate(`/w/${key}`)
        return true
      }
      if (!stillHere()) return false
      const base: StartFill = {
        prompt: promptAgain(whole, typed ?? ''),
        machineId: w.machine.id,
        harness: w.harness,
        via: w.via,
        folder: w.folderPath,
        mode: w.mode,
        showOn: w.showOn,
        ...(filesNote
          ? {
              note: `${filesNote} Attach ${asked!.files.length === 1 ? 'it' : 'them'} again here to send ${asked!.files.length === 1 ? 'it' : 'them'} with the start.`,
            }
          : {}),
      }
      if (r === 'other-app' && alt.app) fillComposer({ ...base, harness: alt.app.harness, via: alt.app.via, mode: null }, files)
      else if (r === 'machine')
        fillComposer(alt.machine ? { ...base, machineId: alt.machine.id, folder: undefined } : { ...base, machineId: undefined, pick: 'machine' }, files)
      // The same app on the same machine: it keeps the model and the effort too
      else fillComposer({ ...base, model, effort, ...(r === 'folder' ? { pick: 'folder' as const } : r === 'mode' ? { pick: 'mode' as const } : {}) }, files)
      return true
    } finally {
      if (r === 'retry') againGoing.delete(w.key)
      setSending(false)
      setBusy(false)
    }
  }
  return { list: unique, run, busy, sending, filesNote, choiceNote }
}

/** What It refused something with, as a sentence for the person. */
export const refused = (err: unknown): string => refusal(err).message

/**
 * Says that a workspace was archived, with Undo for a few seconds, which brings it back. The
 * card's menu on Pages and the workspace's own menu say it in the same words, in the site's own toast.
 */
export function sayArchived(title: string, bringBack: () => Promise<unknown>): void {
  say(`Archived “${theirs(title)}”.`, 'info', {
    label: UNDO,
    run: () =>
      void orWaits(bringBack()).then(
        () => say(backSaid(title)),
        (err) => say(refusal(err).message, 'error'),
      ),
  })
}

/** What is said once a workspace is pinned or unpinned. */
export const pinnedSaid = (pinned: boolean): string => (pinned ? 'Pinned' : 'Unpinned')

/** What is said once an archived workspace is brought back. */
export const backSaid = (title: string): string => `“${theirs(title)}” is back among your pages.`

/** What is said when Stop finds nothing running, wherever it was pressed. */
export const NOTHING_TO_STOP = 'Nothing was running to stop.'
