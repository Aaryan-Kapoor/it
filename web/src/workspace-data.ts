// What the view of a workspace reads and does: the workspace as the backend gives it, its status
// worked out again as time passes, the agent's recent lines, what the person types (kept in this
// browser until It has it, as a click is), and the person's own controls over it.

import { useConvex, useMutation, useQuery } from 'convex/react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { api, displayKey, type Id, refusal, useNow } from './lib'
import { dismissMessage, messageWorkspace, outboxChanges, pendingMessages, thisSession, watchOutbox, workspaceOutbox } from './outbox'
import { holdPending } from './pending'
import { statusNow, type Workspace } from './workspace-words'

/** The workspace as the backend gives it, with its status as it stands by this browser's clock, looked at every second. */
export function useWorkspace(key: string) {
  const got = useQuery(api.workspaces.get, { key }) as Workspace | undefined
  const now = useNow(1_000)
  const state = got ? statusNow(got, now) : null
  return { w: got, now, status: state?.status ?? null, failure: state?.failure ?? null, stopping: state?.stopping ?? false }
}

/** How many of the agent's lines of what it is doing are kept to be shown, the newest. */
export const DOINGS_KEPT = 5

/**
 * The agent's latest lines of what it is doing, the oldest first and the one it is on now last.
 * The backend keeps only the one it is on, so each one this tab sees is kept here, for as long as
 * the tab is open, as long as it was said for this workspace.
 */
export function useDoings(key: string, doing: { text: string; at: number } | null | undefined): { text: string; at: number }[] {
  const store = `it.doings.${key}`
  const [lines, setLines] = useState<{ text: string; at: number }[]>(() => {
    try {
      const kept = JSON.parse(sessionStorage.getItem(store) ?? '[]') as unknown
      return Array.isArray(kept) ? kept.filter((l) => typeof l?.text === 'string' && typeof l?.at === 'number').slice(-DOINGS_KEPT) : []
    } catch {
      return []
    }
  })
  useEffect(() => {
    if (!doing) return
    setLines((was) => {
      if (was.some((l) => l.at === doing.at && l.text === doing.text)) return was
      const next = [...was.filter((l) => l.at < doing.at), doing].slice(-DOINGS_KEPT)
      try {
        sessionStorage.setItem(store, JSON.stringify(next))
      } catch {}
      return next
    })
  }, [doing, store])
  return lines
}

/** Whether the live connection to It is there now. */
export function useConnected(): boolean {
  const convex = useConvex()
  return useSyncExternalStore(
    useCallback((fn: () => void) => convex.subscribeToConnectionState(fn), [convex]),
    () => convex.connectionState().isWebSocketConnected,
  )
}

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
  const [landing, setLanding] = useState<{ id: string; text: string; at: number; actionId: string }[]>([])
  const arrived = useMemo(() => new Set((kept ?? []).map((m) => m.actionId).filter(Boolean)), [kept])
  const stillLanding = landing.filter((l) => !arrived.has(l.actionId))
  useEffect(() => {
    if (stillLanding.length !== landing.length) setLanding(stillLanding)
  }, [stillLanding, landing.length])
  const send = useCallback(
    async (text: string): Promise<boolean> => {
      const typed = text.trim()
      if (!typed) return false
      // A message refused for good stays shown until the person sends another, which takes its place
      for (const h of pendingMessages(user, outbox)) if (h.refused) dismissMessage(user, outbox, h.id)
      const id = fresh()
      const at = Date.now()
      try {
        const r = await messageWorkspace(convex, user, key, id, typed)
        if (r.actionId) setLanding((was) => [...was, { id, text: typed, at, actionId: r.actionId as string }])
        return true
      } catch (err) {
        // Kept here to be sent later, or refused and kept to be read: shown either way, and the box is cleared
        if (pendingMessages(user, outbox).some((h) => h.id === id)) return true
        throw err
      }
    },
    [convex, user, key, outbox],
  )
  return {
    held: [...held, ...stillLanding.map((l) => ({ id: l.id, text: l.text, at: l.at, sending: true, landed: true }))] as {
      id: string
      text: string
      at: number
      refused?: string
      sending: boolean
      landed?: boolean
    }[],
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
export function useControls(user: string | null) {
  const [stop, stopping] = useAsk(useMutation(api.workspaces.stop), user)
  const [rename] = useAsk(useMutation(api.workspaces.rename), user)
  const [archive] = useAsk(useMutation(api.workspaces.archive), user)
  const [unarchive] = useAsk(useMutation(api.workspaces.unarchive), user)
  const [start, starting] = useAsk(useMutation(api.workspaces.start), user)
  return { stop, stopping, rename, archive, unarchive, start, starting }
}

/** Starts a workspace again as it was, with what was asked, in another app where one is named. Answers the new workspace's id. */
export async function startAgain(
  start: ReturnType<typeof useControls>['start'],
  w: Workspace,
  prompt: string,
  harness = w.harness,
  via: string | null = w.via,
): Promise<string> {
  const { key } = await start({
    machineId: w.machine.id as Id<'machines'>,
    harness,
    ...(via === 't3' ? { via: 't3' as const } : {}),
    folder: w.folderPath,
    ...(w.mode !== null && harness === w.harness ? { mode: w.mode } : {}),
    prompt,
    displayKey: displayKey(),
    clientId: fresh().replace('typed-', 'again-'),
  })
  return key
}

/** What It refused something with, as a sentence for the person. */
export const refused = (err: unknown): string => refusal(err).message
