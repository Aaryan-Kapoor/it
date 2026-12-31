// What the person did on a page is saved in this browser before it is sent, and removed once
// its fate is known. If the tab closes or the browser stops before then, it is sent again under
// the same id the next time that same person has the site open, and the backend treats a
// repeat as the same click.
//
// Each click is kept under a key of its own, named for the person and the page it belongs to.
// So two tabs never overwrite each other's, two pages never overwrite each other's, and one
// person's clicks are never sent, or thrown away, as someone else.
//
// What a click carries beside its data, the files a page sent with it, is kept apart from the
// click, in the browser's IndexedDB (kept.ts), since a few photos would fill what `localStorage`
// holds. Before such a click is sent, its files are taken by It and uploaded, and found there
// whole: only then is the click itself sent, naming them. Each of those steps may be done
// again, after a dropped connection, a closed tab or from another tab, and carries on from
// where it stopped, so the click is still sent once.
import { type ActionEnvelope, type ClockReading, fileName, fileType, LIMITS, MESSAGE, sizeSaid, TAKES, UPLOAD, uploadBudgetMs } from '@it/protocol'
import type { ConvexReactClient } from 'convex/react'
import { ConvexError } from 'convex/values'
import { aMoment, backendFailed } from './backend'
import { kept as kept_ } from './kept'
import { api, backendNow, backendTakes, displayKey, fileChanged, type Id, letGoOf, note, readClocks, refusal, timesLetGo, whenLetGo, wordsOf } from './lib'
import { discardPending, hasPending, holdPending, watchPending } from './pending'
import { listsWait } from './quietly'
import { heldToken } from './session'
import { sha256Of } from './sha256'

const PREFIX = 'it.outbox.'
/**
 * How many clicks may be kept unsent in this browser for one person, and how many of those for
 * one page: more than It takes from a page at once, so that a page played fast has what It
 * cannot take yet waiting here, to be sent as It takes it, and is refused only past that.
 */
const MAX = 200
const MAX_PER_PAGE = 100
/** How many days a click that could not be sent is kept before it is given up. */
export const UNSENT_DAYS = 7
const MAX_AGE_MS = UNSENT_DAYS * 86400_000
/** A click saved this recently is still its page's to send. */
const FRESH_MS = 10_000
/** How long a tab leaves alone what another has just kept, where the browser has locks: the other has asked for its lock, and may be given it a moment later. */
const LOCK_COMES_MS = 1000
/** How long a tab's hold on a click it is sending lasts without being renewed, and how often it is renewed. */
const HOLD_MS = 15_000
const HOLD_EVERY_MS = 5_000
/** How many bytes of files may be kept unsent in this browser for one person: the files of two of the largest actions. */
const MAX_FILE_BYTES = 2 * LIMITS.actionFilesBytes
/** How long the bytes of a click may be kept with no click of their own, while that click is being saved. */
const BYTES_ALONE_MS = 60_000
/** What the site sends for a page: the page's envelope with its data as JSON text. */
export type Sent = Omit<ActionEnvelope, 'payload'> & { payload: string }
/**
 * What a file a click carries is, as it is kept with the click and as It takes it: its bytes are
 * kept apart. Its checksum is empty until it is made, which takes a while for a large file: the
 * click is kept before that, and the checksums are made by the tab that sends it.
 */
export interface Carried {
  name: string
  type: string
  size: number
  sha256: string
}
/**
 * What is sent that is no click on a page: a message typed to a page's agent, or to a workspace's
 * agent where `workspace` names the workspace, and an answer to a notification.
 */
type Operation = { kind: 'message'; text: string; workspace?: string } | { kind: 'answer'; id: string; action: string; display: string }
interface Entry {
  operation?: Operation
  /** New entries record their pairing and server deadline before any action is dispatched. */
  format?: 2
  session?: string | null
  replayUntil?: number
  refused?: string
  user: string
  artifactId: string
  envelope: Sent
  /** The files it carries beside its data, whose bytes are kept apart under its name. */
  files?: Carried[]
  /** When it was kept here, by this browser's clock, which is what says when it is too old to send. */
  at: number
  /**
   * When the person did it, by the backend's clock as this browser had learned it then. It is
   * sent with the click, so that one that waited here while It could not be reached is taken as
   * done when it was, and not when it arrived: a stop pressed in between goes for it, and it
   * reopens a conversation only where it was done recently enough. Where the backend's clock
   * was not known yet it is not kept, and the click is taken as done when it arrives.
   */
  madeAt?: number
  /** How many milliseconds `madeAt` can be out either way, as the browser's idea of the backend's clock could be then. */
  madeWithin?: number
  /** Its page has finished with it and left it here to be sent when it can be. */
  left?: boolean
  /** For how long a file of it could be neither read nor sent, as counted in `stillUnreadable`, and when that was last found. */
  unreadable?: { ms: number; last: number }
  /** Which sending of the click this is, made when a page sent it: what became of it is said only of that sending. */
  sending?: string
  /**
   * Until when the tab that saved it is still sending it. That tab moves this forward every few
   * seconds for as long as it is; a tab that has gone stops, and the time runs out. Until it
   * has, no other tab sends the click: it is one request at a time, in whichever tab it is.
   */
  held?: number
}

/** When the person did something, by the backend's clock as this browser told it then, and how far out that can be. Nothing where it could not tell. */
type Made = ReturnType<typeof backendNow>

const keyOf = (user: string, artifactId: string, id: string) => `${PREFIX}${user}.${artifactId}.${id}`
// What was given up of a person's clicks and typed messages while no page of theirs was there to
// say so: too old to send, or refused for good once their page had gone. The person is told, on
// whichever tab of this browser they are at, until they say they have seen it. What is kept for
// that is how many of each there were and the pairing they were made under, and nothing of what
// they carried, under a name of the person's own beside their clicks: so it goes wherever their
// clicks go when what is kept for them is let go of, and is said only under the pairing the
// clicks were made under, never after the browser is signed out, nor once it is paired again.
// Until the site knows which pairing it has, as when it starts, what is given up may have been
// made under several, so each pairing's count is kept apart from the others, and only the one of
// the pairing the browser turns out to have is kept once it is known.
const GIVEN_UP = 'it.givenup.'
interface GivenUp {
  session: string | null
  clicks: number
  messages: number
}
const isGivenUp = (said: Partial<GivenUp> | null): said is GivenUp =>
  !!said && (typeof said.session === 'string' || said.session === null) && Number.isSafeInteger(said.clicks) && Number.isSafeInteger(said.messages)
// A count the browser would not keep, as when its storage is full, is held in this page instead
// for as long as the page is open, so that the person is still told, and it is written again at
// each change until the browser takes it. Like the one kept, it is how many there were and the
// pairing they were made under, and nothing of what they carried.
const givenUpHeld = new Map<string, GivenUp[]>()
/** Each pairing's count of what was given up of this person's. One kept before there could be more than one is read as the only one. */
function givenUpOf(user: string): GivenUp[] {
  const held = givenUpHeld.get(user)
  if (held) return held
  try {
    const said = JSON.parse(localStorage.getItem(`${GIVEN_UP}${user}`) ?? 'null') as Partial<GivenUp> | Partial<GivenUp>[] | null
    return (Array.isArray(said) ? said : [said]).filter(isGivenUp)
  } catch {}
  return []
}
/** Keeps this person's counts of what was given up, and nothing under their name once there is none. Counts the browser will not keep are held in this page until it does. */
function keepGivenUp(user: string, counts: GivenUp[]): void {
  try {
    if (counts.length) localStorage.setItem(`${GIVEN_UP}${user}`, JSON.stringify(counts))
    else localStorage.removeItem(`${GIVEN_UP}${user}`)
    givenUpHeld.delete(user)
  } catch {
    if (counts.length) givenUpHeld.set(user, counts)
    else givenUpHeld.delete(user)
  }
}
/** Lets go of every count of this person's, kept or held. */
function forgetGivenUp(user: string): void {
  givenUpHeld.delete(user)
  try {
    localStorage.removeItem(`${GIVEN_UP}${user}`)
  } catch {}
}
/**
 * Counts a click or typed message that is being given up with nobody told, for the pairing it
 * was made under. One from before an upgrade does not say which pairing that was: it is counted
 * only while the browser is paired for its person now, as the pairing it would have been sent
 * under. One the person was already told was refused is not counted again, and nor is one made
 * under a pairing other than the one the browser is known to have now, which it is never said under.
 */
function givenUp(e: Entry): void {
  if (e.refused || letGoOf(e.user)) return
  const under = e.format === 2 ? (e.session ?? null) : theirs(e.user) ? session : undefined
  if (under === undefined || (pairedFor !== null && (pairedFor !== e.user || session !== under))) return
  // Added to the count of the pairing it was made under, leaving every other pairing's as it was
  const counts = givenUpOf(e.user)
  const so = counts.find((c) => c.session === under) ?? { session: under, clicks: 0, messages: 0 }
  const now = e.operation?.kind === 'message' ? { ...so, messages: so.messages + 1 } : { ...so, clicks: so.clicks + 1 }
  keepGivenUp(e.user, [...counts.filter((c) => c.session !== under), now])
}
/** The pages open in this tab. One of them that is deleted offers what was typed to its agent and never sent to be copied (`sayDeleted`), so that is kept until then. */
export const pagesOpen = new Set<string>()
/** Whether something typed to a page's agent is refused because the page is there no more, with nothing left of the page to show it refused in. It is given up then, as a click is. */
const wentWithPage = (e: Entry, err: unknown): boolean =>
  e.operation?.kind === 'message' && e.operation.workspace === undefined && refusal(err).code === 'not_found' && !pagesOpen.has(e.artifactId)
/** Lets go of every count of what was given up but the one of the person and pairing named, which is the only one that may still be said. */
function tidyGivenUp(keep?: { user: string; session: string | null }): void {
  for (const user of givenUpHeld.keys()) if (user !== keep?.user) givenUpHeld.delete(user)
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(GIVEN_UP) && !(keep && key === `${GIVEN_UP}${keep.user}`)) localStorage.removeItem(key)
  }
  if (keep)
    keepGivenUp(
      keep.user,
      givenUpOf(keep.user).filter((c) => c.session === keep.session),
    )
}
/** How many of this person's clicks and typed messages were given up under the pairing this browser has now, with nobody told. Null when none was, and when the browser is not theirs. */
export function givenUpFor(user: string): { clicks: number; messages: number } | null {
  if (!theirs(user)) return null
  const said = givenUpOf(user).find((c) => c.session === session)
  return said && said.clicks + said.messages > 0 ? { clicks: said.clicks, messages: said.messages } : null
}
/** The person has seen what was given up, in this tab or another. */
export function seenGivenUp(user: string): void {
  forgetGivenUp(user)
  changed()
}
// A request whose answer was lost must keep its original deadline even when storage refused it.
// These bounded records contain no payload and stay until a settled answer or the pairing ends.
const memoryGrants = new Map<string, { session: string | null; until: number }>()

// Whatever shows what became of a click is told the moment what is kept here changes, so that
// it never goes on saying what was true of the click before. Each change is counted, and the
// count is what a view compares to know that it must look again.
let changes = 0
const watchers = new Set<() => void>()
function changed(): void {
  // A count held in this page because the browser would not keep it is offered to it again
  for (const [user, counts] of givenUpHeld) keepGivenUp(user, counts)
  changes++
  untold = true
  // Once for all that changed until then
  behindWhatWaits(() => {
    if (!untold) return
    untold = false
    for (const fn of watchers) fn()
  })
}
let untold = false
/**
 * Runs something once the site has heard what its pages have sent it by now. What was pressed is
 * written down as it is heard, and to draw the site for the first of several presses can take
 * longer than a tab has left: those behind it would be lost with the tab. So neither the drawing
 * nor the keeping of a file goes before them. It is not a timer, for which a tab that was just left
 * waits a second. One channel serves the tab for as long as it is there, and each message in it runs
 * what has waited longest, so that where one were lost the next would make it good.
 */
function behindWhatWaits(run: () => void): void {
  waitBehind.push(run)
  if (!row) {
    row = new MessageChannel()
    row.port1.onmessage = () => waitBehind.shift()?.()
  }
  row.port2.postMessage(null)
}
const waitBehind: (() => void)[] = []
let row: MessageChannel | undefined
watchPending(changed)
/** Another tab of this browser has kept a click or let go of one, or given one up, which the browser says to every other tab. */
const elsewhere = (e: StorageEvent): void => {
  // Seen, or let go of, in another tab: what this page held of it goes too
  if (e.key?.startsWith(GIVEN_UP) && e.newValue === null) givenUpHeld.delete(e.key.slice(GIVEN_UP.length))
  if (e.key === null || e.key.startsWith(PREFIX) || e.key.startsWith(GIVEN_UP)) changed()
}
/** How many times what is kept here has changed, in this tab or, as far as the browser has said, in another. */
export const outboxChanges = (): number => changes
/** Calls `fn` each time what is kept here changes: at once for this tab's own clicks, and when the browser says another tab has changed it. */
export function watchOutbox(fn: () => void): () => void {
  if (watchers.size === 0) window.addEventListener('storage', elsewhere)
  watchers.add(fn)
  return () => {
    watchers.delete(fn)
    if (watchers.size === 0) window.removeEventListener('storage', elsewhere)
  }
}
/** Keeps a click, or lets go of one, and says so to whatever is watching. */
const put = (key: string, value: string): void => {
  localStorage.setItem(key, value)
  changed()
}
const drop = (key: string): void => {
  forget(key)
  changed()
}
/** Lets go of a click and of its files with it, at once: no file stays behind a click that has gone, however lately it was kept. */
function forget(key: string): void {
  localStorage.removeItem(key)
  notYet.delete(key)
  letGoOfBytes(key)
}

/** Why It did not take yet what this tab last sent it and goes on trying to send, by what it is kept under. In this tab alone, which is the one that was told. */
const notYet = new Map<string, string>()
/** Notes that, where It was there to answer: while it is away, that is all there is to say. */
function noteNotYet(key: string, err: unknown): void {
  const { code, message } = refusal(err)
  const why = { limit: message, unavailable: message, rate_limited: 'Too much was sent to It at once', behind: 'What you did before this is still waiting' }[
    code as string
  ]
  notYet.set(key, (why ?? 'Something went wrong in It').replace(/[.\s]+$/, ''))
  changed()
}

// The files of the clicks this tab is sending at this moment, as the page gave them. Those of a
// click that was kept are in IndexedDB as well, and read from there by whichever tab sends it later.
const inHand = new Map<string, Blob[]>()
/** Those among them whose files this browser is still keeping, so that they are not saved here yet. */
const beingKept = new Set<string>()
/** Lets go of the files kept for a click, which has gone from here. */
function letGoOfBytes(key: string): void {
  inHand.delete(key)
  void kept_()
    .remove(key)
    .catch(() => {})
}
/**
 * Lets go of the files kept for clicks that are not kept any more: their click was answered,
 * dropped, or let go of with the rest of what a person had here, in this tab or in another. The
 * files of a click may be kept a moment before the click is, as a tab of an older site keeps them,
 * so files that have been alone for only that moment are left. With `whose`, every file of that person's goes at once, and with `all`
 * every file there is.
 */
export async function tidyBytes(whose?: { person: string } | 'all'): Promise<void> {
  let listed: { key: string; at: number }[]
  try {
    listed = await kept_().list()
  } catch {
    return
  }
  for (const { key, at } of listed) {
    const gone =
      whose === 'all' ||
      (whose !== undefined && key.startsWith(`${PREFIX}${whose.person}.`)) ||
      (localStorage.getItem(key) === null && !inHand.has(key) && Date.now() - at > BYTES_ALONE_MS)
    if (gone)
      await kept_()
        .remove(key)
        .catch(() => {})
  }
}
function entries(user: string): [string, Entry][] {
  const out: [string, Entry][] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key?.startsWith(`${PREFIX}${user}.`)) continue
    try {
      out.push([key, JSON.parse(localStorage.getItem(key) ?? '') as Entry])
    } catch {
      note('a saved click could not be read, and was dropped')
      forget(key)
    }
  }
  return out.sort((a, b) => a[1].at - b[1].at)
}

/**
 * Drops every click kept here that is too old to send, whoever it was kept for and whether or
 * not this browser is paired. Run when the site starts: a click is sent only as the person who
 * made it, so one kept for a person who is never paired here again would otherwise stay for good.
 * Its person is told it was given up, if the browser turns out to be paired for them under the
 * pairing it was made under.
 */
export function dropOld(): void {
  const old: string[] = []
  const told: Entry[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key?.startsWith(PREFIX)) continue
    try {
      const entry = JSON.parse(localStorage.getItem(key) ?? '') as Partial<Entry>
      if (typeof entry.at === 'number' && Date.now() - entry.at <= MAX_AGE_MS) continue
      if (typeof entry.user === 'string') told.push(entry as Entry)
    } catch {}
    old.push(key)
  }
  // Let go of first, so that the room they took is there for counting them, then said to the
  // person, under the pairing each was made under, once the site knows that is the pairing it has
  for (const key of old) forget(key)
  for (const entry of told) givenUp(entry)
  if (old.length) {
    changed()
    note('saved clicks were too old to send, and were dropped', old.length)
  }
  void tidyBytes()
}

/** The answer to a notification that stands, where it had one already: its action, and the words on its button. Nothing where an older backend does not say which that is. */
export type Stands = { action: string; label: string } | undefined
let otherStands: (stands: Stands) => void = () => {}
/** Sets what is told that an answer given here was not taken, another having been given first, or that it may not have been. It may be long after it was given, and in another tab. */
export const whenOtherStands = (told: (stands: Stands) => void): void => {
  otherStands = told
}

/**
 * Sends one kept click. `waiting` says whether to wait out trouble on the way to It, such as no
 * connection, for as long as it says so: a click is waited for in that way while its page is
 * there to be told, as the connection itself waits to send a click until it is back. Otherwise
 * trouble is answered at once, and what was kept is sent again later. `turn` is its place among
 * what is done on its page, for one that this tab's page sent.
 */
async function send(convex: ConvexReactClient, e: Entry, key: string, waiting: () => boolean = () => false, turn?: Turn) {
  if (e.format === 2 && e.session !== session) throw new Error('This browser’s pairing has ended.')
  const began = thisPairing()
  const mine = () => stillPairedFor(e.user, began)
  if (!mine()) throw new Error('This browser’s pairing has ended.')
  if (e.operation?.kind === 'answer') {
    const { id, action, display } = e.operation
    const said = await convex.mutation(api.notifications.answer, {
      id: id as Id<'notifications'>,
      action,
      displayKey: display,
      ...(e.session ? { expectedSession: e.session } : {}),
      ...madeOf(e),
    })
    const stands = (said as { stands?: Stands | null } | null)?.stands ?? undefined
    // Taken now, or the very answer that stands: there is nothing to say of it
    if (mine() && said?.actionId === null && stands?.action !== action) otherStands(stands)
    return said
  }
  // A legacy entry is never given a fresh deadline. The backend can confirm its old receipt,
  // but cannot safely treat an unknown old identity as a new click.
  if (e.format === 2 && e.replayUntil === undefined) {
    // Asked for already while its page was judging it and held in this tab since, where it was
    // certainly asked for a short while ago (`askedLately`), or else asked for now: nothing has
    // been sent under that one, so a tab that may have been frozen past it is given a fresh one
    const asked = early.get(e)
    if (asked) await asked.asking
    if (e.replayUntil === undefined) {
      const grant = asked && askedLately(asked) ? { until: asked.until! } : grantFor(convex, key)
      keepGrant(e, key, 'pending' in grant ? { until: (await grant.pending).until, asked: grant.asked } : grant, mine)
    }
  }
  if (!mine()) throw new Error('This browser’s pairing has ended.')
  // Its files first, all of them, under the click's own id: the click is sent only once It has them
  let attachment: Id<'attachments'> | undefined
  if (e.files?.length)
    try {
      attachment = await attach(convex, e, key, replayOf(e), mine, waiting)
    } catch (err) {
      if (!filesGone.has(err as object) || !mine()) throw err
      // A browser that was ended before it had written down that a click was sent brings it back
      // without its files, and the person is not told to do again what It has. So It is asked: the
      // click with no deadline and no files is confirmed where it is there, and never taken anew
      return deliver(convex, callOf({ ...e, replayUntil: undefined })).catch((said) => {
        throw settled(said) ? err : said
      })
    }
  // One with files takes them there while it waits, as what comes before it may have files too
  if (e.files?.length) await turn?.ready()
  if (!mine()) throw new Error('This browser’s pairing has ended.')
  const call = callOf(e, attachment)
  return deliver(convex, { ...call, args: { ...call.args, ...turn?.going(call) } } as typeof call)
}
const deliver = (convex: ConvexReactClient, { kind, args }: Call) =>
  kind === 'submit'
    ? convex.mutation(api.actions.submit, args)
    : kind === 'message'
      ? convex.mutation(api.actions.message, args)
      : convex.mutation(api.workspaces.message, args)
/** What a click's place in its page's line says as it is sent (`sendNow`). */
interface Turn {
  /** Settled once it may go. */
  ready: () => Promise<void>
  /** Told how it is sent as it is handed to the connection. Gives what else it says: what it was made after. */
  going: (call: Call) => { behind?: string }
}
type Call = ReturnType<typeof callOf>
/**
 * How a click, or something typed, is sent: which of the backend's functions takes it, and what
 * that is given. Its files, where it has any, are named by `attachment`, what It keeps them under.
 */
function callOf(e: Entry, attachment?: Id<'attachments'>) {
  const all = { displayKey: displayKey(), ...replayOf(e), ...madeOf(e) }
  const files = attachment === undefined ? {} : { attachment }
  const { clientActionId } = e.envelope
  // Typed to a workspace: kept with the workspace's messages, and sent on to its conversation as a page's is
  if (e.operation?.kind === 'message' && e.operation.workspace !== undefined)
    return { kind: 'workspace', args: { key: e.operation.workspace, clientActionId, text: e.operation.text, ...files, ...all } } as const
  const artifactId = e.artifactId as Id<'artifacts'>
  if (e.operation?.kind === 'message') return { kind: 'message', args: { artifactId, clientActionId, text: e.operation.text, ...all } } as const
  return { kind: 'submit', args: { artifactId, envelope: e.envelope, ...files, ...all } } as const
}

/**
 * When the person did it, sent every time a click is sent: a click sent again is the same click,
 * and It keeps what it was first told. Only to a backend that has said it takes it, which an
 * older one refuses the whole call for; kept here all the same, for when it does.
 */
const madeOf = (e: Entry): { madeAt?: number; madeWithin?: number } =>
  e.madeAt === undefined || e.madeWithin === undefined || !backendTakes(TAKES.madeAt) ? {} : { madeAt: e.madeAt, madeWithin: e.madeWithin }
/** The session a click was made under, and the deadline it may be sent again until, as every sending of it says them. */
const replayOf = (e: Entry): { expectedSession?: string; replayUntil?: number } => ({
  ...(e.session ? { expectedSession: e.session } : {}),
  ...(e.replayUntil === undefined ? {} : { replayUntil: e.replayUntil }),
})

/**
 * A deadline until which a click may be sent again, and, where this tab asked the backend for it,
 * both of the tab's clocks as it asked: the backend gave it after that, so it has had no longer
 * to run since then than those clocks say has passed.
 */
type Grant = { until: number; asked?: ClockReading }
/**
 * The grant of a deadline until which a click may be sent again: the one this tab keeps in memory
 * for a click this browser would not store, or the last it was given where that was certainly asked
 * for a short while ago (`askedLately`), or a new one being asked of the backend, with both of the
 * tab's clocks as it was asked.
 */
function grantFor(convex: ConvexReactClient, key: string): Grant | { pending: Promise<{ until: number }>; asked: ClockReading } {
  const saved = memoryGrants.get(key)
  if (!saved && localStorage.getItem(key) === null && memoryGrants.size >= MAX)
    throw new Error('Too much done here could not be saved on this browser. Keep this tab open, and do no more here until it is sent.')
  if (saved?.session === session) return { until: saved.until }
  // The backend gives one deadline to all it is asked for on one day. So one this tab was given
  // a short while ago is as good as another: with quick presses, asking for each was half of
  // what went over the connection, and every click waited for its own to come back
  if (lastGrant?.session === session && askedLately(lastGrant)) return { until: lastGrant.until, asked: lastGrant.asked }
  const asked = readClocks()
  return { pending: convex.mutation(api.actions.replayGrant, {}), asked }
}
/**
 * Keeps a click's deadline with it immediately before the click is first sent under it, and never
 * sooner, so that every sending of it, from this tab or another, as the tab closes or when the site
 * is next opened, goes under that one deadline, and a click that was never sent carries none and is
 * given a fresh one wherever it is sent from. Saved before it is used: if storage refuses the update,
 * the click is left as it was, with no deadline, and nothing has been sent under one yet. A request
 * that could not be saved at all keeps its grant only in this tab. A click given its deadline
 * meanwhile keeps that one, since it may already have been sent under it.
 */
function keepGrant(e: Entry, key: string, grant: Grant, mine: () => boolean): void {
  if (!mine()) throw new Error('This browser’s pairing has ended.')
  noteGrant(e, grant)
  const { until } = grant
  if (e.replayUntil !== undefined) return
  if (localStorage.getItem(key) === null) {
    if (!memoryGrants.has(key) && memoryGrants.size >= MAX)
      throw new Error('Too much done here could not be saved on this browser. Keep this tab open, and do no more here until it is sent.')
    memoryGrants.set(key, { session, until })
  } else {
    try {
      localStorage.setItem(key, JSON.stringify({ ...e, replayUntil: until }))
    } catch {
      throw new Error('This could not be saved. Try again when this browser has room.')
    }
  }
  e.replayUntil = until
}
/**
 * The deadline this tab last asked for and was given under the session it has now. A click that
 * has none yet as the tab closes may be sent under it, where it was certainly asked for a short
 * while ago (`askedLately`): it was fixed when it was given, and is never later than one the
 * backend would give now, so It still keeps whatever it accepts under it for as long as the
 * deadline lasts.
 */
let lastGrant: { session: string | null; until: number; asked: ClockReading } | null = null
/** Notes a deadline this tab asked for and was given for a click made under the session it has now, as the last where it is. */
function noteGrant(e: Pick<Entry, 'session'>, { until, asked }: Grant): void {
  if (asked && session === e.session && (lastGrant?.session !== session || lastGrant.asked.mono <= asked.mono)) lastGrant = { session, until, asked }
}
/**
 * Asks for a deadline as a page comes up, before anything is done on it. A click that finds none
 * asked for a short while ago waits for one to be asked for and to come back, which is a trip to It
 * and back before the click sets out: so did the first in every tab, and the only one of most tabs
 * that a link opens. One that is pressed before this has come back asks for its own, as ever.
 */
export function readyForClicks(convex: ConvexReactClient): void {
  if (session === null || (lastGrant?.session === session && askedLately(lastGrant))) return
  const under = { session }
  const asked = readClocks()
  convex.mutation(api.actions.replayGrant, {}).then(
    ({ until }) => noteGrant(under, { until, asked }),
    () => {},
  )
}
/**
 * The deadline asked for while a click's page judges it: the asking, which the sending after waits
 * for so as to ask no other, and the deadline once it has come back. It is held in this tab alone,
 * and goes with the click only as the click is first sent under it (`keepGrant`).
 */
const early = new WeakMap<Entry, { asking: Promise<void>; until?: number; asked?: ClockReading }>()
/** Asks for a click's deadline while its page judges it, so that it has one to be sent under if the tab closes before the judging is done. */
function grantEarly(convex: ConvexReactClient, e: Entry, key: string, mine: () => boolean): void {
  if (e.format !== 2 || e.replayUntil !== undefined || early.has(e)) return
  const asked: { asking: Promise<void>; until?: number; asked?: ClockReading } = { asking: Promise.resolve() }
  asked.asking = (async () => {
    const asking = grantFor(convex, key)
    const grant = 'pending' in asking ? { until: (await asking.pending).until, asked: asking.asked } : asking
    if (!mine()) return
    noteGrant(e, grant)
    asked.until = grant.until
    asked.asked = grant.asked
  })().catch(() => {})
  early.set(e, asked)
}

/**
 * What the site sends as the tab is closed may come to this much, of the 64 KiB a browser lets
 * every request it keeps going after a tab has gone come to at once: the rest is left for the
 * site's other last words.
 */
const AS_IT_CLOSES_BYTES = 48 * 1024
/**
 * How recently a deadline held in this tab's memory, and not yet sent under, must have been asked
 * for, by both of the tab's clocks, for a click to be first sent under it; and how far those two may
 * disagree on how long ago that was. It refuses a click whose deadline has run out by the time it
 * arrives, and a deadline it gives has six days at least to run, but a browser may freeze a hidden
 * tab for days, and the tab's idea of the backend's clock cannot be counted on after that: a
 * heartbeat answered before the freeze may be taken in after it, and the browser's own clock may
 * have been set back or on. So a held deadline is trusted only where the clock that only goes
 * forward and the browser's own both say that little time has passed since it was asked for, as it
 * was asked for before It gave it, and neither has gone back; in any doubt the tab asks for a fresh
 * one as it sends the click itself, and leaves the click kept as the tab closes. A deadline a click
 * has already been sent under is kept whatever it has left.
 */
const GRANT_FRESH_MS = 3600_000
const CLOCKS_AGREE_MS = 60_000
const askedLately = ({ until, asked }: { until?: number; asked?: ClockReading }): boolean => {
  if (until === undefined || !asked) return false
  const now = readClocks()
  const mono = now.mono - asked.mono
  const wall = now.wall - asked.wall
  return mono >= 0 && wall >= 0 && mono <= GRANT_FRESH_MS && wall <= GRANT_FRESH_MS && Math.abs(wall - mono) <= CLOCKS_AGREE_MS
}
/** A click this tab has kept and not sent yet, as it would be sent now: whether it is still this tab's to send, and what ends its waiting at once, once it has been sent as the tab closes. */
interface Waiting {
  key: string
  entry: Entry
  ours: () => boolean
  cut: (went: Promise<Accepted | null>) => void
}
/** What It made of a click it accepted. */
type Accepted = { actionId: string }
/** The backend's functions that take what is kept here, by what each kind is, for a request made without the connection. */
const TAKEN_BY = { submit: 'actions:submit', message: 'actions:message', workspace: 'workspaces:message' } as const
/**
 * The tab is being hidden or closed while some of the clicks it kept have not been sent, being
 * judged or behind one that is. A phone may end a hidden tab with nothing more said, and a closed
 * tab runs nothing more: a click left so would wait in this browser until the site was next
 * opened. So each such click is sent now, in a request the browser keeps going after the tab has
 * gone, to the backend's address for calling a function, with the token this browser holds now,
 * as the click it would have been sent as had its waiting ended: under its own id and session, the
 * deadline it was given, which is kept with it just before it goes, and when it was made, and, one
 * still being judged, as one the page sent by itself. Its waiting ends with that, and the tab, if
 * it is still there, waits for the answer to that request before it sends the click itself:
 * where It accepted it, that is what became of it, and otherwise the tab sends it as the same
 * click, so that the page is never told it failed while that request may yet be taken. It takes a
 * click sent again under the same id as the click it already has, and keeps what it was first
 * told, so the click arrives once, however many times it is sent, and is never said to be the
 * person's for having been sent twice. Nothing is said of it here: the click is
 * kept until an answer is heard, by this tab or by the next to open the site, which sends it again
 * and hears that It has it.
 *
 * Several of one page's go in one request, which It takes in their order: requests made side by
 * side arrive in any. Those of them that are on their way over the connection are sent again with
 * them, in their places, since the connection ends with the tab, and may do so before It has taken
 * them. And none goes before one made earlier on its page that does not go now.
 *
 * A click that has no deadline yet that was certainly asked for a short while ago (`askedLately`),
 * carries files, waits its turn behind clicks It said came too fast, or was made under another
 * pairing than the one this tab has now is left as it was, with no deadline kept with it, and goes
 * as it would have gone before, as do those behind it; so is one for which there is no room left
 * in the request.
 */
function sendAsItCloses(): void {
  // The pages with something that has not been sent, the one whose click has waited the longest first
  const pages = [...lines.values()].flatMap((line) => {
    const first = line.places.find((place) => place.waiting)?.waiting
    return first && line.until <= Date.now() ? [{ line, at: first.entry.at }] : []
  })
  if (!pages.length) return
  const token = heldToken()
  if (!token) return
  let room = AS_IT_CLOSES_BYTES
  const inOrder = backendTakes(TAKES.actionsInOrder)
  for (const { line } of pages.sort((a, b) => a.at - b.at)) {
    const calls: { call: Call; cut?: Waiting['cut'] }[] = []
    for (const place of line.places) {
      const one = place.waiting
      let call = place.asked
      // One the connection has is sent again only where It takes them in order, and is needed there
      if (call && !inOrder) continue
      if (!call) {
        const e = one?.entry
        if (!one || !e || !one.ours() || e.format !== 2 || e.session !== session || e.files?.length || e.operation?.kind === 'answer') break
        if (goesBefore(e.user, e.artifactId, one.key, e.at, false) !== undefined) break
        // The deadline it was sent under before, or else the one asked for as it waited, or else
        // the last this tab asked for under this session, each of these two only where it was certainly asked for a short while ago
        const until = e.replayUntil ?? [early.get(e), lastGrant?.session === session ? lastGrant : undefined].find((g) => g && askedLately(g))?.until
        if (until === undefined) break
        call = callOf({ ...e, replayUntil: until })
      }
      const bytes = new TextEncoder().encode(JSON.stringify(call)).length + 100
      if (bytes > room) break
      // Kept with it now that it goes, and only then: one left behind keeps none, and is given a fresh one when it is sent
      if (one && !place.asked)
        try {
          keepGrant(one.entry, one.key, { until: call.args.replayUntil! }, one.ours)
        } catch {
          break
        }
      room -= bytes
      place.waiting = undefined
      place.asked = call
      calls.push({ call, cut: one?.cut })
    }
    // Nothing that had not been sent goes: what the connection has is left to it
    if (!calls.some(({ cut }) => cut)) continue
    if (calls.length > 1 && inOrder && calls.every(({ call }) => call.kind !== 'workspace')) {
      const went = asItCloses(token, 'actions:together', { calls: calls.map(({ call }) => call) })
      for (const [i, { cut }] of calls.entries()) cut?.(went.then((all) => taken(Array.isArray(all) ? all[i] : null)))
    } else
      for (const [i, { call, cut }] of calls.entries()) {
        const before = inOrder ? calls[i - 1]?.call : undefined
        const went = asItCloses(token, TAKEN_BY[call.kind], { ...call.args, ...(before ? { behind: idOf(before) } : {}) })
        cut?.(went.then(taken))
      }
  }
}
/** The id a click is sent under. */
const idOf = (call: Call): string => (call.kind === 'submit' ? call.args.envelope.clientActionId : call.args.clientActionId)
/**
 * The tab is closed for good, or loaded anew. Where the browser has no locks its tabs share, its
 * hold on each click it was sending would last some seconds yet, and what is done on the page
 * after a reload would wait for that: so it ends now, and the next tab sends the click at once.
 */
function endHolds(): void {
  if (locks()) return
  for (const key of sending) {
    try {
      const raw = localStorage.getItem(key)
      if (raw !== null) localStorage.setItem(key, JSON.stringify({ ...JSON.parse(raw), left: true, held: undefined }))
    } catch {}
  }
}
/** What It made of a click, out of what a function that takes one gave back, or null where it did not take it. */
const taken = (said: unknown): Accepted | null => {
  const actionId = (said as { actionId?: unknown } | null | undefined)?.actionId
  return typeof actionId === 'string' ? { actionId } : null
}
/** Calls one of the backend's functions in a request the browser keeps going after the tab has gone, and gives what it gave back, or null. */
async function asItCloses(token: string, path: string, args: object): Promise<unknown> {
  try {
    const answer = await fetch('/api/mutation', {
      method: 'POST',
      keepalive: true,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ path, args, format: 'json' }),
    })
    const said = (await answer.json()) as { status?: unknown; value?: unknown } | null
    return answer.ok && said?.status === 'success' ? said.value : null
  } catch {
    return null
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener('pageshow', () => {
    leaving = false
  })
  window.addEventListener('pagehide', (e) => {
    leaving = true
    sendAsItCloses()
    if (!e.persisted) endHolds()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') sendAsItCloses()
  })
}

/**
 * Has It take the files of a click, and answers by what It keeps them under once every one of
 * them has arrived whole. It asks, uploads what It says it does not have yet, and asks again,
 * which finds them there: a file that arrived before a connection dropped is not sent again.
 * An upload that is cut off is sent again: one that went whole from its start, and one that goes in
 * parts from the part it had reached. Trouble on the way (no connection, It not answering) is
 * waited out while `waiting` says so, a little longer each time.
 */
async function attach(
  convex: ConvexReactClient,
  e: Entry,
  key: string,
  replay: { expectedSession?: string; replayUntil?: number },
  mine: () => boolean,
  waiting: () => boolean,
): Promise<Id<'attachments'>> {
  const files = e.files ?? []
  // What the files are sent with: the page the click is on, or the workspace a message is typed to
  const to =
    e.operation?.kind === 'message' && e.operation.workspace !== undefined
      ? { workspace: e.operation.workspace }
      : { artifactId: e.artifactId as Id<'artifacts'> }
  // How many rounds of uploading have been gone through to their end. One is all it usually
  // takes, as the asking after it finds every file, and a second with a fresh grant where the
  // first ran out on a slow line. A round more, as where the door keeps refusing the grant, is
  // trouble, waited out as any is, and given up on in the same way. It is counted once a round
  // is over, so that every round still uploads: an upload cut off by a dropped connection is no
  // round, and does not use up what a round more is waited for
  let rounds = 0
  const nth = ++clicksBegun
  for (let tries = 0; ; tries++) {
    const came = cameThrough
    try {
      if (files.some((f) => !f.sha256)) await summed(e, key, files, mine)
      const taken = await convex.action(api.files.prepare, {
        ...to,
        clientActionId: e.envelope.clientActionId,
        files,
        ...replay,
      })
      if (taken.stored) {
        progress.delete(key)
        return taken.id
      }
      if (!mine()) throw new Error('This browser’s pairing has ended.')
      const here = inHand.get(key)
      const bytes = here ?? (await kept_().get(key))
      if (!bytes || bytes.length !== files.length) throw notKept()
      // Only those It does not have whole yet
      for (const n of taken.missing ?? files.map((_, i) => i + 1)) {
        if (!mine()) throw new Error('This browser’s pairing has ended.')
        if (!bytes[n - 1] || !files[n - 1]) continue
        const { file, can } = await readyToSend(key, n, bytes[n - 1]!, files[n - 1]!.name)
        // Reading it can take a while, as where it is fetched from a cloud folder
        if (!mine()) throw new Error('This browser’s pairing has ended.')
        bytes[n - 1] = file
        if (can) countUnreadable(e, key)
        const before = files.slice(0, n - 1).reduce((t, f) => t + f.size, 0)
        const total = files.reduce((t, f) => t + f.size, 0)
        // How far a message's files have got is shown under it while they go; a page's click shows its own
        const heard = 'workspace' in to ? (sent: number) => noteProgress(key, before + sent, total) : undefined
        // Sent also where it could not be read: WebKit does not read a file whose date alone has changed, and sends it whole
        const sent = await upload(n, file, files[n - 1]!, taken.grant!, heard, !here, nth, mine).catch((err) => {
          if (!can && !settled(err)) stillUnreadable(e, key, files[n - 1]!.name, waiting())
          throw err
        })
        countUnreadable(e, key)
        if (sent === 'again') break
      }
      if (++rounds > 2) throw new ConvexError({ code: 'unavailable', message: 'The files were not all taken.' })
    } catch (err) {
      // A refusal that says something of the click, or the pairing's end, is the click's answer
      if (!mine() || settled(err) || notNow(err)) throw err
      if (!waiting() || tries >= 1000)
        throw new ConvexError({ code: 'unavailable', message: 'The files could not be sent just now. They are kept, and sent again in a moment.' })
      // A line that breaks again and again, and brings some of it through each time, is not waited for ever longer
      if (cameThrough !== came) tries = 0
      await sleep(Math.min(1000 * 2 ** Math.min(tries, 5), 30_000))
    }
  }
}

/**
 * How much of a file this tab sends in one request: as much as goes in some seconds. What is cut
 * off counts for nothing, so on a line that breaks every half a minute a file sent in more than
 * goes in that time never arrives; and each request waits once for the door's answer, so on a
 * line that holds they are to be few. It begins with what most photos fit in, and the next is as
 * much as goes in `holdsMs` at the pace of the one before. After one that was cut off the next is
 * half as much, and for some minutes no more than goes in `breaksMs`, and than twice the one before.
 *
 * A line can also end without a word, as a phone's does between two networks, and a browser may
 * then wait for the answer without end. So one is given up on after `longestMs`, and the next is
 * the least there is, which even a line that has only become very slow brings through in that time.
 * The first, sent before anything is known of the line, is given as long as the door gives it.
 */
const PART = {
  first: 4 * 1024 * 1024,
  least: 64 * 1024,
  most: UPLOAD.partBytes,
  holdsMs: 8000,
  breaksMs: 3000,
  brokeForMs: 300_000,
  longestMs: 90_000,
} as const
let partNow: number = PART.first
/** The largest there may be: less than what something in front of It, as a proxy, has turned away for its size. */
let mostNow: number = PART.most
/** How many requests with a file, or a part of one, the door has taken from this tab. */
let cameThrough = 0
/** When one this tab sent was last cut off. */
let cutAt = Number.NEGATIVE_INFINITY
/** Learns from a request that carried so many bytes and was answered, having begun then, how much is to go in the next. */
function wentThrough(bytes: number, began: number): void {
  cameThrough++
  const now = performance.now()
  const breaks = now - cutAt < PART.brokeForMs
  const goes = Math.floor((bytes / Math.max(1, now - began)) * (breaks ? PART.breaksMs : PART.holdsMs))
  // Where less went than was to, as with the last of a file, it says only that as much goes and more
  if (bytes < partNow && goes < partNow) return
  partNow = Math.max(PART.least, Math.min(goes, breaks ? partNow * 2 : mostNow, mostNow))
}
/** How long one that carries so many bytes is waited for. */
const within = (bytes: number): number => (cameThrough ? PART.longestMs : uploadBudgetMs(bytes))
/** And from one that was cut off, or given up on. */
function wasCutOff(began: number): void {
  cutAt = performance.now()
  partNow = cutAt - began >= uploadBudgetMs(0) ? PART.least : Math.max(PART.least, Math.floor(partNow / 2))
}

/**
 * For how long a file that can be neither read nor sent is tried until it is taken for gone: while
 * the page that sent it is there to be told, and once it was left, when nobody waits for an answer
 * and a disk or a folder that is away may yet come back.
 */
const UNREADABLE_MS = 60_000
const UNREADABLE_LEFT_MS = 3600_000
/** Whether both ends of a file can be read, or an empty one at all, so that one shorter than it was when it was chosen is told as well. */
async function endsOf(file: Blob): Promise<'there' | 'shorter' | 'unreadable'> {
  try {
    for (const end of file.size ? [file.slice(0, 1), file.slice(-1)] : [file]) if ((await readSoon(end)).byteLength < Math.min(1, file.size)) return 'shorter'
    return 'there'
  } catch {
    return 'unreadable'
  }
}
/**
 * What the browser keeps of a file this tab has in hand. Where that is the bytes themselves, they
 * are what was chosen, whatever became of the file on the device.
 */
async function copyOf(key: string, n: number): Promise<Blob | undefined> {
  if (!inHand.has(key)) return undefined
  const all = await kept_()
    .get(key)
    .catch(() => null)
  return all?.[n - 1]
}
/**
 * A file as it can be sent now, and whether it could be read. What a browser holds of a file that
 * was chosen, in the tab and often in what it keeps as well, is where it is on the device, and not
 * its bytes: once the file is changed, moved or deleted there is nothing to send, and an upload of
 * it fails as one does for want of a connection. So it is looked at first. One shorter than it was
 * has changed, and is the click's end.
 */
async function readyToSend(key: string, n: number, file: Blob, name: string): Promise<{ file: Blob; can: boolean }> {
  const how = await endsOf(file)
  if (how === 'there') return { file, can: true }
  const other = await copyOf(key, n)
  if (other && (await endsOf(other)) === 'there') return { file: other, can: true }
  if (how === 'shorter') throw new ConvexError({ code: 'invalid', message: fileChanged(name) })
  return { file, can: false }
}
/**
 * A file could be neither read nor sent. It may have changed, but a browser gives the same reason
 * where another program holds the file for a moment, or its disk is away. That is waited out as
 * any trouble is, and is the click's end once it has gone on for long enough. Only the time in
 * which it was tried counts, and it is kept with the click, for the next tab to go on from: of
 * each wait between two tries no more than the longest there is, and nothing where it was so much
 * longer that the device slept, the site was closed, or the clock was set.
 */
function stillUnreadable(e: Entry, key: string, name: string, waiting: boolean): void {
  const now = Date.now()
  const longest = waiting ? 30_000 : 300_000
  const { ms, last } = e.unreadable ?? { ms: 0, last: now }
  const gap = now - last
  countUnreadable(e, key, { ms: ms + (gap > 0 && gap <= 3 * longest ? Math.min(gap, longest) : 0), last: now })
  if (e.unreadable!.ms >= (waiting ? UNREADABLE_MS : UNREADABLE_LEFT_MS)) throw new ConvexError({ code: 'invalid', message: fileChanged(name) })
}
/** Keeps that count with a click that is kept here, or lets go of it once its file could be read or sent. */
function countUnreadable(e: Entry, key: string, so?: Entry['unreadable']): void {
  if (!so && !e.unreadable) return
  e.unreadable = so
  try {
    if (localStorage.getItem(key) !== null) localStorage.setItem(key, JSON.stringify(e))
  } catch {}
}

/**
 * How many files this tab sends at the same time. A browser has only some connections to one
 * address, and lets the rest wait: the time one waits there would count as time it takes, and it
 * would be given up on before it had begun. So they wait here, with none of them read yet, and
 * some connections are left for the pages. The turn goes to the click made first, by its `nth`,
 * whichever It answered first, since each is to reach the agent before those made after it. A
 * turn is over once as much has gone as the largest part, and what is left of a film takes
 * another behind all that wait, so that a few films do not hold up a photo given after them.
 */
const FILES_AT_ONCE = 4
let underWay = 0
const waitForTurn: { nth: number; go: () => void }[] = []
/** How many clicks with files this tab has begun to send. */
let clicksBegun = 0
async function takeTurn(nth: number): Promise<void> {
  if (underWay < FILES_AT_ONCE) underWay++
  else await new Promise<void>((go) => waitForTurn.push({ nth, go }))
}
function endTurn(): void {
  const next = waitForTurn.sort((a, b) => a.nth - b.nth).shift()
  if (next) next.go()
  else underWay--
}

/**
 * Sends one file to the door, under the grant It gave for exactly its bytes: whole, where that is
 * no more than goes at once and none of it has arrived, and otherwise in parts. 'again' where the
 * grant has run out and another is to be asked for. `left` says that another tab may have sent
 * some of it, or this one before it was loaded again.
 */
export async function upload(
  n: number,
  file: Blob,
  what: Carried,
  grant: string,
  onSent?: (bytes: number) => void,
  left = false,
  nth = ++clicksBegun,
  mine: () => boolean = () => true,
): Promise<'done' | 'again'> {
  await takeTurn(nth)
  try {
    return await uploadNow(n, file, what, grant, onSent, left, mine)
  } finally {
    endTurn()
  }
}
async function uploadNow(
  n: number,
  file: Blob,
  what: Carried,
  grant: string,
  onSent: ((bytes: number) => void) | undefined,
  left: boolean,
  mine: () => boolean,
): Promise<'done' | 'again'> {
  if (file.size > (left ? PART.least : partNow) || reached.has(`${what.sha256}:${n}`)) return inParts(n, file, what, grant, onSent, left, mine)
  if (!mine()) throw new Error('This browser’s pairing has ended.')
  const began = performance.now()
  let answered: Response
  try {
    answered = await putBytes(`/upload/${n}`, { authorization: `Bearer ${grant}`, 'x-it-sha256': what.sha256 }, file, onSent)
  } catch {
    wasCutOff(began)
    throw cannotSend()
  }
  if (answered.ok) {
    wentThrough(file.size, began)
    return 'done'
  }
  return refused(answered, file.size, began)
}

/**
 * Sends a file in parts, one after another, each saying where in the file it begins, and going
 * on from wherever the door says the next is to begin. A file whose grant runs out part of the
 * way goes on, under the next, from where it had got to.
 *
 * How far one had got that was `left` is not known in this tab, and one begun from its start is
 * begun afresh, with what had arrived of it gone. So its last byte alone is offered first: the
 * door says which part comes next, and that is hardly ever this one. Where it is, the file is
 * whole.
 */
async function inParts(
  n: number,
  file: Blob,
  what: Carried,
  grant: string,
  onSent: ((bytes: number) => void) | undefined,
  left: boolean,
  mine: () => boolean,
): Promise<'done' | 'again'> {
  const which = `${what.sha256}:${n}`
  let asks = left && !reached.has(which)
  // Told to go on from somewhere else, as where a part's answer was lost: so many times in a row and no more
  let elsewhere = 0
  let thisTurn = 0
  try {
    for (let offset = reached.get(which) ?? (asks ? file.size - 1 : 0); offset < file.size; ) {
      if (thisTurn >= PART.most && waitForTurn.length > 0) {
        endTurn()
        await takeTurn(++clicksBegun)
        thisTurn = 0
      }
      // It may have waited for its turn for minutes, and a film takes minutes itself: nothing more of it goes once the person has signed out
      if (!mine()) throw new Error('This browser’s pairing has ended.')
      const length = Math.min(partNow, file.size - offset)
      // Read first, and what was read is sent, not the part of the file: WebKit as it is built for
      // Windows sends as many bytes as such a part has, but from the file's beginning. As a blob, since
      // bytes by themselves hold the site still as they go. A file that cannot be read is no cut line
      const read = await readSoon(file.slice(offset, offset + length)).catch(() => {
        throw cannotSend()
      })
      const part = new Blob([read])
      const began = performance.now()
      let answered: Response
      try {
        const from = offset
        answered = await putBytes(
          `/upload/${n}`,
          { authorization: `Bearer ${grant}`, 'x-it-sha256': what.sha256, 'x-it-offset': String(offset) },
          part,
          // The last byte alone says nothing of how much has gone
          asks ? undefined : onSent && ((sent) => onSent(from + sent)),
        )
      } catch {
        wasCutOff(began)
        throw cannotSend()
      }
      if (answered.ok) wentThrough(length, began)
      thisTurn += length
      const said = (await answered
        .clone()
        .json()
        .catch(() => ({}))) as { next?: unknown }
      const next = Number.isSafeInteger(said.next) && (said.next as number) >= 0 && (said.next as number) <= file.size ? (said.next as number) : undefined
      // Not the part that comes next: the door says which does
      if (!answered.ok && !(answered.status === 409 && next !== undefined)) {
        const outcome = await refused(answered, length, began)
        if (outcome === 'again') return 'again'
      }
      // This is the part that comes next, and it is not taken: another is still arriving, as the
      // door believes of one whose connection died without a word, for a minute. It is sent again
      // a moment later, and not at once, over and over
      if (!answered.ok && next === offset) throw notJustNow()
      if (next === offset + length || (next === undefined && offset + length === file.size)) elsewhere = 0
      else if (++elsewhere > 5) throw notJustNow()
      offset = next ?? offset + length
      reached.set(which, offset)
      asks = false
    }
    reached.delete(which)
    return 'done'
  } catch (err) {
    // Cut off, or refused for now, it goes on from there when it is sent again. To begin anew would have the door let go of all that had arrived
    if (settled(err)) reached.delete(which)
    throw err
  }
}
/** Reads a part of a file, for no longer than one may take to go: a drive that is away may never answer, and its turn is wanted by others. */
function readSoon(part: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error('The file could not be read in time.')), PART.longestMs)
    void part
      .arrayBuffer()
      .then(resolve, reject)
      .finally(() => clearTimeout(late))
  })
}
/**
 * How far each file that is being sent in parts has got, by its checksum and number, for as long
 * as this tab is there. It is only where to begin asking: the door knows what it holds, and says
 * where to go on where that is somewhere else, as after it was started again and holds nothing.
 */
const reached = new Map<string, number>()

/**
 * Sends bytes to the door. Where something is to hear how far they have got, they go by a request
 * that says so as they go, which the browser's `fetch` does not; otherwise by `fetch`. Either way
 * what comes back is read as a response, and is waited for no longer than `within` says.
 */
function putBytes(url: string, headers: Record<string, string>, body: Blob, onSent?: (bytes: number) => void): Promise<Response> {
  if (!onSent || typeof XMLHttpRequest === 'undefined')
    return fetch(url, { method: 'PUT', headers, body, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(within(body.size)) })
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest()
    x.open('PUT', url)
    x.withCredentials = false
    x.timeout = within(body.size)
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v)
    x.upload.onprogress = (e) => onSent(e.loaded)
    x.onload = () => {
      onSent(body.size)
      resolve(new Response(x.responseText || null, { status: x.status < 200 ? 500 : x.status }))
    }
    x.onerror = () => reject(new Error('The upload could not be sent.'))
    x.onabort = x.ontimeout = () => reject(new Error('The upload was cut off.'))
    x.send(body)
  })
}

/** How far the files of each kept message have got on their way, by its key: what is sent so far, of all of them. */
const progress = new Map<string, { sent: number; total: number }>()
let progressSaid = 0
function noteProgress(key: string, sent: number, total: number): void {
  progress.set(key, { sent: Math.min(sent, total), total })
  // Told a few times a second at most, so that whatever shows it is not drawn for every packet
  const now = Date.now()
  if (now - progressSaid > 200 || sent >= total) {
    progressSaid = now
    changed()
  }
}
/** How far the files of a message on its way from this tab have got, from 0 to 1, or nothing where none are being sent. */
export function sendingProgress(user: string, artifactId: string, clientActionId: string): number | undefined {
  const p = progress.get(keyOf(user, artifactId, clientActionId))
  return p && p.total > 0 ? p.sent / p.total : undefined
}

/** The refusals that say so, for which It is asked whether it has the click already (`send`). */
const filesGone = new WeakSet<object>()
function notKept() {
  const said = new ConvexError({ code: 'invalid', message: 'The files of this action are not kept in this browser any more, so it cannot be sent.' })
  filesGone.add(said)
  return said
}
const cannotSend = () =>
  new ConvexError({ code: 'unavailable', message: 'The file could not be sent. Check the connection: it is kept, and sent again when it can be.' })
const notJustNow = () => new ConvexError({ code: 'unavailable', message: 'The file could not be sent just now.' })
/** What an upload of so many bytes that the door did not take comes to: 'again' where the grant has run out, and otherwise thrown as what the click is told. */
async function refused(answered: Response, bytes: number, began: number): Promise<'again'> {
  if (answered.status === 401) return 'again'
  if (answered.status === 429) throw new ConvexError({ code: 'rate_limited', message: 'Too many requests. Try again in a moment.', retryAfterMs: 2000 })
  if (answered.status === 507) {
    const keepFree = ((await answered.json().catch(() => ({}))) as { keepFree?: unknown }).keepFree
    throw new ConvexError({
      code: 'limit',
      message: `The disk It keeps its files on has too little room left for these${typeof keepFree === 'number' ? `: It always leaves ${sizeSaid(keepFree)} of it free` : ''}. Make room on that disk, or delete some pages.`,
    })
  }
  // It takes a request of any size sent here, so this is something in front of It that takes none so large: they are to be smaller
  if (answered.status === 413 && bytes > PART.least) {
    // Of several on their way, one that comes back late says nothing new of what is too large
    mostNow = Math.max(PART.least, Math.min(mostNow, Math.floor(bytes / 4)))
    partNow = Math.min(partNow, mostNow)
    throw notJustNow()
  }
  if (answered.status >= 500 || answered.status === 408) {
    // As one that was cut off. Not all of it was there in the time the door gives it, which for a small part is less than the site
    // waits; or something in front of It failed, as some do that take none so large
    wasCutOff(began)
    throw notJustNow()
  }
  // Not what It took, or nowhere to put it any more: its page was deleted, say
  throw new ConvexError({ code: 'invalid', message: 'This file could not be sent as it was taken.' })
}

/** What each file a page gave is, as It is to take it: a name, a kind, a size and a checksum. */
export async function carried(files: Blob[]): Promise<Carried[]> {
  const out: Carried[] = []
  for (const file of files) out.push({ ...described(file), sha256: await sha256Of(file) })
  return out
}
/** The same with no checksum yet, for which nothing has to be read. */
const described = (file: Blob): Carried => ({ name: nameOf(file), type: fileType(file.type), size: file.size, sha256: '' })
/**
 * Makes the checksums that a click was kept without, and keeps them with it, so that whoever sends
 * it later does not make them again. In the tab it was made in a file that cannot be read, there
 * or where the browser keeps it, is the click's end, and the person is told at once, while they
 * can still choose another. Of a click that was left it is trouble like any other: its disk may
 * be back later.
 */
async function summed(e: Entry, key: string, files: Carried[], mine: () => boolean): Promise<void> {
  const here = inHand.get(key)
  const bytes = here ?? (await kept_().get(key))
  if (!bytes || bytes.length !== files.length) throw notKept()
  for (const [i, f] of files.entries()) {
    if (f.sha256) continue
    try {
      f.sha256 = await sha256Of(bytes[i]!)
    } catch (err) {
      if (!here) {
        stillUnreadable(e, key, f.name, false)
        throw cannotSend()
      }
      const other = await copyOf(key, i + 1)
      const sum = other && (await sha256Of(other).catch(() => ''))
      if (sum) {
        // It is sent from there as well
        here[i] = other
        f.sha256 = sum
      } else throw new ConvexError({ code: 'invalid', message: (err as { message?: string } | undefined)?.message || 'This file could not be read.' })
    }
    if (!mine()) throw new Error('This browser’s pairing has ended.')
    // Only where it is still kept: what was let go of meanwhile is not kept again
    try {
      if (localStorage.getItem(key) !== null) localStorage.setItem(key, JSON.stringify(e))
    } catch {}
  }
}
/** The name a page gave a file, or one made from its kind where it gave none, as a picture drawn on a canvas has none. */
function nameOf(file: Blob): string {
  const given = typeof (file as File).name === 'string' ? (file as File).name : ''
  if (given) return fileName(given)
  const ending = /^image\/(png|jpeg|webp|gif)$/.exec(file.type)?.[1]
  return ending ? `picture.${ending === 'jpeg' ? 'jpg' : ending}` : file.type === 'application/pdf' ? 'file.pdf' : 'file'
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** What a page is told when it has more clicks waiting to be sent than may wait, while It is there and taking them as fast as it may. */
const TOO_MANY_WAITING = 'This page sends faster than It takes clicks, and too many are still waiting to be sent. Try again in a moment.'
/** A refusal that says "not now" and nothing about the click itself: slow down, or the page's queue is full at the moment. */
const notNow = (err: unknown) => ['rate_limited', 'limit'].includes(refusal(err).code)
const waitFor = (err: unknown) =>
  Math.max(250, Number((refusal(err) as { retryAfterMs?: number }).retryAfterMs ?? (refusal(err).code === 'limit' ? 30_000 : 1000)))
/** Whether a refusal is for good: the same however often it is asked again. What this browser may not do, it may not do the next time either. */
export const settled = (err: unknown) => ['invalid', 'not_found', 'conflict', 'forbidden'].includes(refusal(err).code)
/** The longest one sleep is while a page waits for It to take its clicks again: a longer wait is slept a piece at a time. */
const LONGEST_WAIT_MS = 60_000

/**
 * The clicks on each page that this tab is sending, in the order they were made: a page's line.
 * What is typed to the page's agent, or to a workspace's, stands in its line too, and all of it
 * reaches It, and its agent, in that order: whether or not one was held while it was judged,
 * waited for the connection, or carried files that take a while to go. A click takes its place as
 * it is made, before anything is waited for.
 *
 * Each goes as soon as every one before it has been handed to the connection, which sends what it
 * is handed one after another, also where it is lost and made again, and It takes it so. The
 * answer to the one before is not waited for, which over a slow connection takes a while: a click
 * names the one it was made after instead (`behind`), and where that one did not arrive, having
 * been refused for now, It refuses this one for now too, and it goes again after it.
 *
 * It may say that a page's clicks come too fast. The first in line then waits as long as it said
 * and goes again, with the rest behind it, and from then on one is sent at a time until the line
 * is empty: so what comes faster than It takes is sent as It takes it, and is not sent again and
 * again by every click at once, each refused.
 *
 * One that cannot go holds up those after it for so long and no longer (`IN_FRONT_MS`): once
 * nothing has gone for that time, everything that stands still is passed by at once, and is left
 * to go when it can.
 */
interface Line {
  /** When the page may be sent to again, where It said to slow down. */
  until: number
  /** It said so: one at a time, until the line is empty. */
  single: boolean
  places: Place[]
  /** Settled when something in the line goes or leaves it, or the line is let go of, and then made anew. */
  moved: Promise<void>
  move: () => void
  /** The pairing it was made under has ended: every click in it stops waiting, and finds then that it is not to be sent. */
  over: boolean
}
interface Place {
  id: string
  /** Kept and not sent yet: what may be sent as the tab closes. */
  waiting?: Waiting
  /** Handed to the connection, and not refused for now since. */
  went: boolean
  /** How it was last sent, by the connection or as the tab closed, while no answer has come. */
  asked?: Call
  /** How long it has waited for what is before it, in milliseconds, with nothing of that going (`waitedNow`). */
  waited: number
  /** It waits for its turn, and for nothing else: what holds up those after it is before it. */
  ready?: boolean
  /** When its turn came, and it began to be sent, until that has failed. */
  goes?: number | false
}
/** How long a click waits for what was done on its page before it, however much that is, with nothing of it going. */
export const IN_FRONT_MS = 30_000
/** And how long, once what was stuck is passed by, for all those together that were only waiting behind it: they go now, unless they are stuck as well. */
const NEXT_MS = 5000
/** How often it is looked at whether it has waited for that long. */
const LOOK_MS = 500
const lines = new Map<string, Line>()
const lineOf = (user: string, artifactId: string) => `${user}.${artifactId}`
/** Says that the line has moved to whatever waits in it. */
function onward(line: Line): void {
  line.move()
  line.moved = new Promise((r) => {
    line.move = r
  })
}
/**
 * For how long the oldest thing asked over a connection may have no answer before the connection
 * itself is taken for dead: a line can end without a word, and is said to be there until the client
 * library has heard nothing for a minute. Whatever has no answer after that, on a connection that
 * still stands, is stuck by itself.
 */
const SILENT_MS = 3000
const SILENT_MOST_MS = 65_000
let unanswered: { what: string | null; since: number } = { what: null, since: 0 }
/** Whether It can be reached, as far as is known: there is a connection, and what is asked over it is answered. */
function isReached(convex: ConvexReactClient): boolean {
  const { isWebSocketConnected, connectionCount, timeOfOldestInflightRequest: asked } = convex.connectionState()
  if (!isWebSocketConnected) return false
  // Measured on this connection, since what had no answer on the one before is asked again on it
  const what = asked ? `${connectionCount} ${asked.getTime()}` : null
  if (what === null || what !== unanswered.what) unanswered = { what, since: Date.now() }
  const ms = Date.now() - unanswered.since
  return ms < SILENT_MS || ms > SILENT_MOST_MS
}
/** Takes a place at the end of a page's line, at once. */
function joinLine(id: string, clientActionId: string): { line: Line; place: Place; leave: () => void } {
  let line = lines.get(id)
  if (!line) {
    line = { until: 0, single: false, places: [], moved: Promise.resolve(), move: () => {}, over: false }
    onward(line)
    lines.set(id, line)
  }
  const at = line
  const place: Place = { id: clientActionId, went: false, waited: 0 }
  at.places.push(place)
  const leave = () => {
    const i = at.places.indexOf(place)
    if (i >= 0) at.places.splice(i, 1)
    if (!at.places.length && lines.get(id) === at) lines.delete(id)
    onward(at)
  }
  return { line: at, place, leave }
}
/** What is before a place in its line, or nothing for one that is in it no more. */
const before = (line: Line, place: Place): Place[] => line.places.slice(0, Math.max(0, line.places.indexOf(place)))
/** Whether a click holds up those after it: until it is on its way, or until its answer has come where they go one at a time, or where It would take one made after it before it. */
const holds = (line: Line, place: Place): boolean => !place.went || line.single || !backendTakes(TAKES.actionsInOrder)
/** Whether something before a place holds it up. */
const isHeld = (line: Line, place: Place): boolean => !line.over && before(line, place).some((p) => holds(line, p))
/** Whether the turn of a click has only just come: it is being sent this moment, and what is after it does not go first. */
const goesNow = (p: Place): boolean => typeof p.goes === 'number' && Date.now() - p.goes < NEXT_MS
/**
 * Lets go of every line, or every one of a person's: the pairing they were made under has ended,
 * or what was kept for that person was. The clicks waiting in them stop waiting at once.
 */
function endLines(user?: string): void {
  for (const id of movedAt.keys()) if (user === undefined || id.startsWith(`${user}.`)) movedAt.delete(id)
  for (const [id, line] of lines) {
    if (user !== undefined && !id.startsWith(`${user}.`)) continue
    line.over = true
    line.until = 0
    lines.delete(id)
    onward(line)
  }
}
/**
 * When something done on a page last went, by the page's line, whoever sent it, this tab's page or
 * what is left from before: or when the next may, where It said that they come too fast. What
 * waits for what is before it waits from then.
 */
const movedAt = new Map<string, number>()
const hasMoved = (id: string, at = Date.now()): void => void movedAt.set(id, at)
/**
 * How long something has waited for what is before it, once it has waited since `since`: none at
 * all where something went meanwhile, and no time without a connection that answers, nor any that
 * a sleeping tab did not see go by.
 */
const waitedNow = (convex: ConvexReactClient, id: string, waited: number, since: number): number =>
  (movedAt.get(id) ?? 0) >= since ? 0 : waited + (isReached(convex) ? Math.min(LOOK_MS, Date.now() - since) : 0)
/** It said to wait so long before this page is sent to again: all of it, however long, waited a minute at a time. */
function slowDown(id: string, line: Line, ms: number): void {
  if (line.over) return
  hasMoved(id, Date.now() + ms)
  line.single = true
  line.until = Math.max(line.until, Date.now() + ms)
}
/** Waits until the page may be sent to. */
async function lineOpen(line: Line): Promise<void> {
  for (;;) {
    const wait = line.until - Date.now()
    if (line.over || wait <= 0) return
    await Promise.race([sleep(Math.min(wait, LONGEST_WAIT_MS)), line.moved])
  }
}

// What an earlier tab left here unsent, or another tab of this browser is sending, goes before
// what was done on the page after it, for no longer than what is before it in this tab. What was
// waited for as long as that holds up nothing any more: it is tried again later, and what is
// behind it goes meanwhile.
const holdsUpNothing = new Set<string>()
/**
 * The clicks kept here for a page that go before one made at `at`. Of those that this tab is
 * itself sending it says so only where `ours`: a click in the page's line is behind them there.
 */
function goBefore(user: string, artifactId: string, key: string, at: number, ours: boolean, all = entries(user)): string[] {
  return all.flatMap(([k, e]) =>
    e.artifactId === artifactId && k !== key && e.at < at && !e.refused && !holdsUpNothing.has(k) && (ours || !sending.has(k)) ? [k] : [],
  )
}
const goesBefore = (...of: Parameters<typeof goBefore>): string | undefined => goBefore(...of)[0]
/**
 * Lets those of the clicks before another that are stuck hold up nothing any more: the first, any
 * that met trouble, and any that another tab has had all the while. The rest only waited behind
 * them, in the order they were made, and go before what was made after them.
 */
function passBy(user: string, keys: string[]): void {
  const all = new Map(entries(user))
  const now = Date.now()
  const ago = now - (cameFirst.get(keys[0] ?? '') ?? 0)
  const lately = ago >= 0 && ago < NEXT_MS
  for (const [i, key] of keys.entries()) if ((i === 0 && !lately) || troubles.has(key) || (all.get(key)?.held ?? 0) > now) holdsUpNothing.add(key)
  const next = keys.find((key) => !holdsUpNothing.has(key))
  if (next && next !== keys[0]) cameFirst.set(next, now)
}
/** When a click came to be the first of those left, what was before it having been passed by: it is only now being sent, and is not stuck. */
const cameFirst = new Map<string, number>()
/** Waits so long, or until something changes in what is kept here. */
function soonerOrLater(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      deaf()
      resolve()
    }
    const deaf = watchOutbox(done)
    const timer = setTimeout(done, ms)
  })
}
/** How often in a row each click kept here has met trouble as it was sent again: no connection for its files, say, or the backend's. */
const troubles = new Map<string, number>()
/** Forgets what is known so of clicks that are kept here no more. */
function tidyPassed(): void {
  for (const [id, at] of movedAt) if (Date.now() - at > IN_FRONT_MS) movedAt.delete(id)
  for (const key of troubles.keys()) if (localStorage.getItem(key) === null) troubles.delete(key)
  for (const key of holdsUpNothing) if (localStorage.getItem(key) === null) holdsUpNothing.delete(key)
  for (const key of cameFirst.keys()) if (localStorage.getItem(key) === null) cameFirst.delete(key)
}
/** When a click is made, later than every one made in this tab before it: two made in one millisecond keep their order. */
let madeLast = 0
const madeNow = (): number => {
  const now = Date.now()
  // Not where the browser's clock was set back since
  madeLast = madeLast - now < 1000 ? Math.max(now, madeLast + 1) : now
  return madeLast
}

/**
 * Clicks on a page that were refused, so that its bar can say so: how many came faster than It
 * takes them, how many were refused for another reason and the last such reason, and when the
 * last of them was. Kept in this tab only, and said for a while after the last.
 */
export interface Refused {
  fast: number
  other: number
  why: string | null
  at: number
}
const refusals = new Map<string, Refused>()
/** How long the bar says that clicks were refused, after the last of them. */
export const REFUSED_SAID_MS = 30_000
/** Notes that a click on a page was refused, and not kept to be sent later: `fast` where it came faster than It takes them, or else the reason. */
export function noteRefused(user: string, artifactId: string, why: 'fast' | string): void {
  const id = lineOf(user, artifactId)
  const now = Date.now()
  // What is no longer said is let go of, so that only pages refused lately are kept
  for (const [other, said] of refusals) if (now - said.at >= REFUSED_SAID_MS) refusals.delete(other)
  const last = refusals.get(id) ?? { fast: 0, other: 0, why: null, at: now }
  refusals.set(id, {
    fast: last.fast + (why === 'fast' ? 1 : 0),
    other: last.other + (why === 'fast' ? 0 : 1),
    why: why === 'fast' ? last.why : why,
    at: now,
  })
  changed()
}
/** A later click on the page was taken: what was refused before it, for what it carried, is said no more, and what was refused since is. */
function passedRefusal(user: string, artifactId: string, before: Refused | undefined): void {
  const id = lineOf(user, artifactId)
  const was = refusals.get(id)
  if (!was || was !== before || was.other === 0) return
  if (was.fast > 0) refusals.set(id, { ...was, other: 0, why: null })
  else refusals.delete(id)
  changed()
}
/** Refusals already counted for a page's bar, or found not to be a click lost, so that whatever passes one on counts it once at most. */
const counted = new WeakSet<object>()
/** What a page is told when it sends actions faster than the site's frame takes them. */
export const SENDING_TOO_MUCH = 'This page is sending too much at once. Try again in a moment.'
/**
 * Counts a click on a page that was refused and is gone, by what it was refused with, once
 * however many hands the refusal passes through: as one that came too fast, or by its reason.
 */
export function noteLost(user: string, artifactId: string, err: unknown): void {
  if (typeof err === 'object' && err !== null) {
    if (counted.has(err)) return
    counted.add(err)
  }
  const message = wordsOf(err)
  const fast = refusal(err).code === 'rate_limited' || message === TOO_MANY_WAITING || message === SENDING_TOO_MUCH
  noteRefused(user, artifactId, fast ? 'fast' : message)
}
/** A refusal that is no click lost: the click is still kept, or on its way, or went with a pairing that ended. */
function accounted(err: unknown): void {
  if (typeof err === 'object' && err !== null) counted.add(err)
}
/** What was refused on a page lately, for its bar. */
export function refusedLately(user: string, artifactId: string, now = Date.now()): Refused | null {
  const was = refusals.get(lineOf(user, artifactId))
  return was && now - was.at < REFUSED_SAID_MS ? was : null
}

// The clicks this tab is sending this very moment. The sending of what was left over passes
// them by: a click is one request at a time, so that what its page is told is what became of it.
const sending = new Set<string>()

/**
 * For each person, when what could not be sent is to be tried again. One that is set only for
 * when a refused message expires (`expires`) has nothing to send, and is no reason to leave a
 * click another tab left behind until then.
 */
const retry = new Map<string, { timer: ReturnType<typeof setTimeout>; expires?: true }>()

// Whose clicks may be sent right now: the person this browser is paired for. Sending stops the
// moment that is someone else, or nobody: a click is only ever sent as the person who made it.
let pairedFor: string | null = null
/**
 * Whether this person's clicks may be kept and sent here at this moment: the browser is paired
 * for them, and what it kept for them has not been let go of. Once everything of theirs was
 * erased, a tab may take itself for theirs a moment longer, and nothing is kept for them in it.
 */
const theirs = (user: string): boolean => pairedFor === user && !letGoOf(user)
// Which session of theirs it is, and how many pairings this tab has seen. A browser that is
// paired again has a new session, and that is a new pairing even for the same person: what was
// begun under the old one is not finished under it.
let session: string | null = null
let pairings = 0
/** The pairing that is current now, for something that is starting to remember. */
export const thisPairing = (): number => pairings
export const thisSession = (): string | undefined => session ?? undefined
/**
 * Whether this person is still the one this browser is paired for, and, given the pairing
 * something began under, whether it is still that pairing. Something begun as them, and still
 * going, asks before each step.
 */
export const stillPairedFor = (user: string, since?: number): boolean => theirs(user) && (since === undefined || since === pairings)
/** Whether this browser is paired for anyone now. */
export const pairedForSomeone = (): boolean => pairedFor !== null
export function outboxBelongsTo(user: string | null, under: string | null = null, known = true): void {
  if (!known) return
  if (user === null) {
    // On a cold start there was no in-memory pairing to replace. The backend's refusal still ends saved work.
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(PREFIX)) continue
      try {
        const entry = JSON.parse(localStorage.getItem(key) ?? '') as Entry
        if (entry.format !== 2 || entry.session !== null) forget(key)
      } catch {}
    }
    memoryGrants.clear()
    // Nothing given up is said to a browser that is not paired, nor kept to be said later
    tidyGivenUp()
  }
  const replaced = user !== pairedFor || under !== session
  if (replaced) {
    memoryGrants.clear()
    lastGrant = null
    // Nor what became of clicks sent under another pairing, or another session of the same person's
    finals.clear()
    pairings++
    // Nor what was given up under another pairing: only this one's is said from now on
    if (user !== null) tidyGivenUp({ user, session: under })
    if (pairedFor !== null) {
      discardPending(pairedFor)
      for (const [key, entry] of entries(pairedFor)) {
        if (entry.format !== 2 || entry.session !== null) forget(key)
      }
    }
  }
  session = under
  if (user !== null) {
    for (const [key, entry] of entries(user)) if (entry.format === 2 && entry.session !== under) forget(key)
  }
  // And files whose click went some other way, such as with another tab's pairing, once they have been alone a while
  void tidyBytes()
  if (!replaced) return
  pairedFor = user
  // Nothing waits its turn, nor is said to have been refused, under a pairing that has ended
  endLines()
  refusals.clear()
  // Whatever was going to be tried again later was for whoever was here before
  for (const r of retry.values()) clearTimeout(r.timer)
  retry.clear()
  // And what was being sent was being sent as them: if they come back, it is theirs to send again
  sending.clear()
  begun.clear()
  draining.clear()
}

// One click, one sender, across every tab of this browser. Where the browser has locks that all
// its tabs share, the tab sending a click holds that click's lock from before it is saved until
// its fate is known, however long that takes and whether or not the tab's timers are running;
// the lock goes by itself if the tab is closed. Where it has none, the timed hold kept in the
// entry itself (`held`) does the same job less well.
interface Locks {
  request<T>(name: string, options: { ifAvailable?: boolean }, work: (lock: unknown) => Promise<T>): Promise<T>
}
const locks = (): Locks | undefined => (typeof navigator === 'undefined' ? undefined : (navigator as unknown as { locks?: Locks }).locks)
// The first lock a tab asks for is given late in Chrome, which first finds out whether the site may have any: a tab
// beside that heard of a click as it was kept would have its lock before the tab it was made in. So one is asked for now
void locks()
  ?.request(`${PREFIX}first`, { ifAvailable: true }, async () => {})
  .catch(() => {})

// Clicks this browser would not store (its storage is full, or switched off) and that have not
// been answered yet, each by when it was made. They exist only in this tab, and the page's bar
// says so while there are any.
const unkept = new Map<string, number[]>()
/** How many bytes of files the clicks that this browser would not keep hold in this tab's memory, and the most they may. */
let unkeptBytes = 0
const MAX_UNKEPT_FILE_BYTES = 256 * 1024 * 1024
const unkeptKey = (user: string, artifactId: string) => `${user}.${artifactId}`
/** How many of this person's clicks wait in this tab alone, on every page. */
const unsavedAll = (user: string) => [...unkept].reduce((n, [k, v]) => (k.startsWith(`${user}.`) ? n + v.length : n), 0)
/** Clicks let in to be kept, whose files are still being kept: by person and page, as `unkept` is. */
const admitting = new Map<string, number>()
const admittingFor = (user: string, artifactId?: string) =>
  artifactId !== undefined ? (admitting.get(unkeptKey(user, artifactId)) ?? 0) : [...admitting].reduce((n, [k, v]) => (k.startsWith(`${user}.`) ? n + v : n), 0)
/** How many of this person's clicks on one page are on their way with no copy kept in this browser. */
export const unsaved = (user: string, artifactId: string) => unkept.get(unkeptKey(user, artifactId))?.length ?? 0
/** Whether automatic recovery would interrupt a request still waiting for confirmation. */
export const anyUnsaved = hasPending

export function pendingAnswer(id: string): string | null {
  if (!pairedFor) return null
  const entry = entries(pairedFor).find(([, e]) => e.operation?.kind === 'answer' && e.operation.id === id && !e.refused)?.[1]
  return entry?.operation?.kind === 'answer' ? entry.operation.action : null
}
/** A pre-upgrade click refused without a receipt stays visible until expiry or the pairing ends. */
export function refusedClick(user: string, artifactId: string): string | null {
  return entries(user).find(([, e]) => e.artifactId === artifactId && !e.operation && e.refused)?.[1].refused ?? null
}

/** A failed message stays readable until the person deliberately sends a new one. */
export function dismissMessage(user: string, artifactId: string, id: string): void {
  drop(keyOf(user, artifactId, id))
}
export function abandonOutbox(user: string): void {
  if (pairedFor === user) outboxBelongsTo(null)
  endLines(user)
  for (const id of refusals.keys()) if (id.startsWith(`${user}.`)) refusals.delete(id)
  for (const [key] of entries(user)) forget(key)
  forgetGivenUp(user)
  discardPending(user)
  void tidyBytes({ person: user })
  changed()
}
export function message(convex: ConvexReactClient, user: string, artifactId: string, clientActionId: string, text: string) {
  const made = backendNow()
  if (!text.trim() || text.length > LIMITS.messageText) return Promise.reject(new Error(`A message is 1 to ${LIMITS.messageText} characters.`))
  return sendOperation(
    convex,
    user,
    artifactId,
    { v: 1, clientActionId, name: MESSAGE, payload: JSON.stringify({ text }), contentVersion: 0 },
    { kind: 'message', text },
    made,
  )
}
/**
 * What a workspace's messages are kept under in this browser, in the place a page's id has for a
 * click: one name for each workspace, which no page's id can be.
 */
export const workspaceOutbox = (key: string): string => `workspace-${key}`
/**
 * The person types to a workspace's agent. It is kept here before it is sent, as a click is, and
 * sent again under the same id after a lost connection or a closed tab, until It has it.
 */
export function messageWorkspace(convex: ConvexReactClient, user: string, key: string, clientActionId: string, text: string, files: Blob[] = []) {
  const made = backendNow()
  // With files, nothing need be typed
  if ((!text.trim() && !files.length) || text.length > LIMITS.messageText)
    return Promise.reject(new Error(`A message is 1 to ${LIMITS.messageText} characters, or files with none.`))
  const fault = filesFault(files)
  if (fault) return Promise.reject(new Error(fault))
  return sendOperation(
    convex,
    user,
    workspaceOutbox(key),
    { v: 1, clientActionId, name: MESSAGE, payload: JSON.stringify({ text }), contentVersion: 0 },
    { kind: 'message', text, workspace: key },
    made,
    files,
  )
}
/**
 * Every message typed under this name that this browser still keeps, the oldest first: on its way,
 * waiting to be sent, with why where It is there and has not taken it yet, or refused for good with
 * why, which is kept until the person sends another.
 */
export function pendingMessages(
  user: string,
  artifactId: string,
): { id: string; text: string; at: number; refused?: string; notYet?: string; sending: boolean; files?: { name: string; type: string; size: number }[] }[] {
  return entries(user)
    .filter(([, e]) => e.artifactId === artifactId && e.operation?.kind === 'message')
    .map(([key, e]) => ({
      id: e.envelope.clientActionId,
      text: e.operation?.kind === 'message' ? e.operation.text : '',
      at: e.at,
      ...(e.refused ? { refused: e.refused } : {}),
      ...(notYet.has(key) ? { notYet: notYet.get(key) } : {}),
      sending: sending.has(key),
      ...(e.files?.length ? { files: e.files.map((f) => ({ name: f.name, type: f.type, size: f.size })) } : {}),
    }))
    .sort((a, b) => a.at - b.at)
}
export function answerNotification(convex: ConvexReactClient, id: string, action: string) {
  const made = backendNow()
  if (!pairedFor) return Promise.reject(new Error('This browser’s pairing has ended.'))
  return sendOperation(
    convex,
    pairedFor,
    `notification-${id}`,
    { v: 1, clientActionId: `notification:${id}`, name: action, payload: '{}', contentVersion: 0 },
    { kind: 'answer', id, action, display: displayKey() },
    made,
  )
}
async function sendOperation(
  convex: ConvexReactClient,
  user: string,
  artifactId: string,
  envelope: Sent,
  operation: Operation,
  made: Made,
  files: Blob[] = [],
) {
  const key = keyOf(user, artifactId, envelope.clientActionId)
  const pairing = thisPairing()
  // Named, so that what was typed and goes by itself later can be said to have gone (`outcomeOf`)
  const which = newSending(key)
  const turn = { ...joinLine(lineOf(user, artifactId), envelope.clientActionId), at: madeNow() }
  const release = holdPending(user)
  const work = () => {
    if (!stillPairedFor(user, pairing)) throw new Error('This browser’s pairing has ended.')
    return sendNow(convex, user, artifactId, envelope, key, made, turn, () => true, undefined, operation, files, which)
  }
  try {
    return await underLock(key, newEntry(user, artifactId, envelope, operation, files, made, turn.at, which), work)
  } finally {
    turn.leave()
    release()
  }
}

/** A click as it is first kept here, under the pairing this browser has now: with what its files are, and no checksums of them yet. */
const newEntry = (
  user: string,
  artifactId: string,
  envelope: Sent,
  operation: Operation | undefined,
  files: Blob[],
  made: Made,
  at: number,
  which?: string,
): Entry => ({
  user,
  artifactId,
  envelope,
  operation,
  format: 2,
  session,
  at,
  ...(made === undefined ? {} : { madeAt: made.at, madeWithin: made.within }),
  ...(files.length ? { files: files.map(described) } : {}),
  held: Date.now() + HOLD_MS,
  ...(which === undefined ? {} : { sending: which }),
})
/** The tab is being closed, or goes to another address. */
let leaving = false
/** The clicks this tab has kept and is to send once their lock is given, which is counted as sending them (`sending`). */
const begun = new Set<string>()
/**
 * Does the sending of a click while holding its lock, where the browser has locks. The lock is given
 * a moment after it is asked for, and the tab may go in that moment: so the click is kept at once, for
 * the next tab to send. It is asked for first, so that a tab that hears of the click as it is
 * kept finds it spoken for. One that cannot be kept now is left to its sending, which says why.
 */
function underLock<T>(key: string, entry: Entry, work: () => Promise<T>): Promise<T> {
  const shared = locks()
  if (!shared) return work()
  const done = shared.request(key, {}, work)
  if (theirs(entry.user) && !sending.has(key) && !tooMany(entry.user, entry.artifactId, key)) {
    try {
      if (localStorage.getItem(key) === null) {
        localStorage.setItem(key, JSON.stringify(entry))
        begun.add(key)
        sending.add(key)
        changed()
      }
    } catch {}
  }
  return done.finally(() => {
    if (!begun.delete(key)) return
    sending.delete(key)
    // The lock was refused, and whoever sent it is told so: it is not sent later behind their back.
    // Where it was refused because the tab is going, nobody is told, and it stays for the next one
    if (theirs(entry.user) && !leaving) drop(key)
  })
}

// What was kept in this browser was let go of: everything, or what was one person's where the
// browser is kept for another by now. What this tab holds of it in memory goes too: nothing of
// theirs is tried again later, and no click of theirs is counted as on its way. Whatever shows
// what became of a click is told, since none of those is kept any more.
whenLetGo((person, whole) => {
  // The files of what was let go of go with it, at once, whatever tab began it
  void tidyBytes(whole ? 'all' : person !== null ? { person } : undefined)
  for (const [user, r] of retry) {
    if (!whole && user !== person) continue
    clearTimeout(r.timer)
    retry.delete(user)
  }
  for (const key of [...unkept.keys()]) if (whole || (person !== null && key.startsWith(`${person}.`))) unkept.delete(key)
  // And what became of clicks sent under that pairing: nothing said of a click is said under another
  for (const key of [...finals.keys()]) if (whole || (person !== null && key.startsWith(`${PREFIX}${person}.`))) finals.delete(key)
  // Nothing of theirs waits its turn, nor is said to have been refused
  if (whole) endLines()
  else if (person !== null) endLines(person)
  for (const id of [...refusals.keys()]) if (whole || (person !== null && id.startsWith(`${person}.`))) refusals.delete(id)
  discardPending(whole ? undefined : (person ?? undefined))
  changed()
})

/**
 * How each click this tab sent from what was kept here came to an end, by its key: accepted, as
 * the action It made of it, or refused for good, with why. A page whose channel was lost while its
 * click was on its way asks for this once the click has gone from here, and is told it. Only so
 * many are remembered, the latest. Each is of one sending: a new sending under the same key, and a
 * new pairing, take it away, so that it is never told of another.
 */
const finals = new Map<string, { how: { actionId: string } | { refused: string }; sending: string | undefined }>()
const FINALS_MOST = 1000
/**
 * The latest sending of each key that a page or a box of this tab began, by a name made for it that no
 * other sending has: what became of a click is said only where it was that sending. A sending of
 * what was kept before, which ends after a page began a new one, perhaps waiting on its lock all
 * the while, is of the entry it read, and says nothing of the new one. Where the latest is not
 * known here any more, nothing is said.
 */
const latest = new Map<string, string>()
const LATEST_MOST = 5000
function newSending(key: string): string {
  const name = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')
  latest.delete(key)
  latest.set(key, name)
  if (latest.size > LATEST_MOST) {
    const oldest = latest.keys().next().value
    if (oldest !== undefined) latest.delete(oldest)
  }
  return name
}
function ended(key: string, how: { actionId: string } | { refused: string }, sending: string | undefined): void {
  finals.delete(key)
  finals.set(key, { how, sending })
  if (finals.size > FINALS_MOST) {
    const oldest = finals.keys().next().value
    if (oldest !== undefined) finals.delete(oldest)
  }
}
/** How a click that was kept here came to an end, where this tab sent it as the latest sending a page of this tab began: nothing where that is not known here. */
export function outcomeOf(user: string, artifactId: string, clientActionId: string): { actionId: string } | { refused: string } | undefined {
  const key = keyOf(user, artifactId, clientActionId)
  const now = latest.get(key)
  const said = finals.get(key)
  return now !== undefined && said?.sending === now ? said.how : undefined
}

/**
 * Whether a click is still on its way from this browser: being sent by some tab, or kept here to
 * be sent. It is known by the id its page gave it, which is what It knows it by too.
 */
export function onItsWay(user: string, artifactId: string, clientActionId: string): boolean {
  const key = keyOf(user, artifactId, clientActionId)
  if (sending.has(key)) return true
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return false
    // One kept only to say that it was refused for good is not on its way: nobody sends it again
    try {
      return !(JSON.parse(raw) as Partial<Entry>).refused
    } catch {
      return true
    }
  } catch {
    return false
  }
}

/**
 * Saves, sends, and resolves once It has accepted the click. Throws with a message for the
 * person when it is refused, or when it can neither be kept safe nor sent.
 *
 * `stillThere` says whether the document that sent it is still the one showing. A click is
 * kept in this browser only while nobody has been told what became of it. If the page is told
 * it was accepted, or told it failed, the click is gone from here: one the person saw fail is
 * never sent again later behind their back. If the page has gone by the time a refusal comes
 * back, nobody was told anything, so the click stays, and is sent when it can be, unless the
 * refusal is one that would be the same every time, and then the person is told on the site that
 * it was given up. And if the browser has been paired again meanwhile, for someone else or anew
 * for the same person, it is never sent under the new pairing: it is thrown away with the rest of
 * what was begun under the old one, and nobody is told, as what is said of a click is said only
 * under the pairing it was made under. Only a click made under a pairing the backend gave no
 * session waits for its own person to be back.
 */
export async function submit(
  convex: ConvexReactClient,
  user: string,
  artifactId: string,
  envelope: Sent,
  stillThere: () => boolean = () => true,
  /**
   * Whether the person was at the page, when that cannot be said at once. The click is saved
   * first, as one the page sent by itself, and this is waited for only then: nothing that takes
   * time stands between a click and its being kept, but for what its files take to be read.
   */
  judge?: () => Promise<boolean>,
  /** The files the page sent with it, in the order its data numbers them. */
  files: Blob[] = [],
): Promise<{ actionId: string }> {
  // When the person did it, taken before anything that takes time: reading its files, or
  // waiting for another tab, may take long enough for a Stop to be pressed meanwhile
  const made = backendNow()
  try {
    checked(envelope, files)
  } catch (err) {
    // Refused before anything was kept: the page's bar says so, as well as the page
    noteLost(user, artifactId, err)
    throw err
  }
  // A click refused for what it carried is said no more once a later one has been taken: the bar
  // speaks of that one now, and would say beside it that the click was not sent. Not as the later one
  // sets out, since it may be refused too, as each is that a page goes on sending by itself: what is
  // said would go and come with every one, and the page under the bar would move each time. Clicks
  // that came too fast are still said, since others of the same burst go between them
  const refusedBefore = refusals.get(lineOf(user, artifactId))
  const key = keyOf(user, artifactId, envelope.clientActionId)
  // What became of an earlier sending under this key was of that sending, and not of this one, nor is what becomes of one still going
  finals.delete(key)
  const which = newSending(key)
  const pairing = thisPairing()
  // Its place in the page's line, taken now for the same reason: what is made after it goes after it
  const turn = { ...joinLine(lineOf(user, artifactId), envelope.clientActionId), at: madeNow() }
  const release = holdPending(user)
  const work = () => {
    if (!stillPairedFor(user, pairing)) throw new Error('This browser’s pairing has ended.')
    return sendNow(convex, user, artifactId, envelope, key, made, turn, stillThere, judge, undefined, files, which)
  }
  // Waiting for another tab's lock remains pending work under the original pairing.
  try {
    const taken = (await underLock(key, newEntry(user, artifactId, envelope, undefined, files, made, turn.at, which), work)) as {
      actionId: string
    }
    passedRefusal(user, artifactId, refusedBefore)
    return taken
  } catch (err) {
    // Refused, and kept nowhere to be sent later: the page's bar says so, as well as the page.
    // Not a click this same id is still on its way as, nor one kept for later, nor one whose
    // pairing ended, which whatever passes the refusal on does not count either
    if (stillPairedFor(user, pairing) && !sending.has(key) && localStorage.getItem(key) === null) noteLost(user, artifactId, err)
    else accounted(err)
    throw err
  } finally {
    turn.leave()
    release()
  }
}

/**
 * What is wrong with the files sent with one action, or one message, in a sentence, or null where
 * nothing is: how many there may be, how large each may be, and how large all of them together.
 */
export function filesFault(files: readonly { size: number }[]): string | null {
  if (files.length > LIMITS.actionFiles) return `An action carries at most ${LIMITS.actionFiles} files.`
  if (files.some((f) => f.size > LIMITS.actionFileBytes)) return `A file sent with an action is at most ${sizeSaid(LIMITS.actionFileBytes)}.`
  if (files.reduce((n, f) => n + f.size, 0) > LIMITS.actionFilesBytes)
    return `The files sent with one action come to at most ${sizeSaid(LIMITS.actionFilesBytes)}.`
  return null
}

/** The same rules the site's frame and the backend keep, applied before anything is stored here. */
function checked(envelope: Sent, files: Blob[]): void {
  if (new TextEncoder().encode(envelope.payload).length > LIMITS.actionPayloadBytes)
    throw new Error(`An action carries at most ${LIMITS.actionPayloadBytes / 1024} KB.`)
  // The same rules the site's frame keeps, kept here too: this is what decides what is stored
  const fault = filesFault(files)
  if (fault) throw new Error(fault)
  // The same rules the backend applies, applied before anything is stored here
  if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(envelope.clientActionId) || !/^[A-Za-z0-9_.:-]{1,64}$/.test(envelope.name))
    throw new Error('That is not an action this page can send.')
  if (!Number.isInteger(envelope.contentVersion) || (envelope.baseStateRevision !== undefined && !Number.isInteger(envelope.baseStateRevision)))
    throw new Error('That is not an action this page can send.')
}

/**
 * Whether there is no room for one more. Too many already unsent means something is wrong, and one more
 * would only push an older one out. One page may hold only part of what the browser keeps, so it
 * cannot crowd out the rest. Those this browser could not keep, which wait in this tab alone, are
 * counted with them, and so are those let in a moment ago whose files are still being kept, and
 * that are not yet either.
 */
function tooMany(user: string, artifactId: string, key: string): boolean {
  const waiting = entries(user).filter(([saved]) => saved !== key)
  const waitingAll = waiting.length + unsavedAll(user) + admittingFor(user)
  const waitingHere = waiting.filter(([, e]) => e.artifactId === artifactId).length + unsaved(user, artifactId) + admittingFor(user, artifactId)
  return waitingAll >= MAX || waitingHere >= MAX_PER_PAGE
}

async function sendNow(
  convex: ConvexReactClient,
  user: string,
  artifactId: string,
  envelope: Sent,
  key: string,
  /** When the person did it, taken as they did. A click kept already keeps when it was first done. */
  made: Made,
  /** Its place in its page's line, and when it was made by this browser's clock. */
  turn: ReturnType<typeof joinLine> & { at: number },
  stillThere: () => boolean,
  judge?: () => Promise<boolean>,
  operation?: Operation,
  files: Blob[] = [],
  /** Which sending this is, where a page sent it: written on what is kept, whether new or kept from before. */
  which?: string,
): Promise<{ actionId: string | null }> {
  const pairing = thisPairing()
  const mine = () => stillPairedFor(user, pairing)
  if (!mine()) throw new Error('This browser’s pairing has ended.')
  // What is kept here for the person may be let go of while the click is on its way, and from
  // then on nothing of it is kept again: not by the hold, not for later, whatever becomes of the click
  const began = timesLetGo(user)
  const letGo = () => timesLetGo(user) !== began || entry.session !== session
  // Kept by this sending already, as it asked for the lock
  const early = begun.delete(key)
  if (sending.has(key) && !early) throw new Error('This request is already waiting for confirmation.')
  const prior = entries(user).find(([saved]) => saved === key)?.[1]
  // Reusing an identity also reuses its payload, deadline and when it was done, including legacy entries.
  const entry: Entry = prior ?? newEntry(user, artifactId, envelope, operation, files, made, turn.at)
  /** Its files are this sending's to keep: it was not kept from before, with files of its own. */
  const withFiles = files.length > 0 && (early || !prior)
  entry.held = Date.now() + HOLD_MS
  // A page is there to be told again, and what was counted while none was is not held against it
  entry.unreadable = undefined
  // What is sent now is this sending, kept from before or not: what becomes of it is said of this one
  if (which !== undefined) entry.sending = which
  if (!early && tooMany(user, artifactId, key))
    throw new Error(
      // With It there, the page has sent faster than It answers, and the connection is not to blame
      convex.connectionState().isWebSocketConnected
        ? TOO_MANY_WAITING
        : 'Too many clicks are still waiting to be sent from this browser. Check the connection.',
    )
  let kept = false
  /** What its files come to, which wait in this tab's memory if this browser will not keep them. */
  const inMemory = withFiles ? files.reduce((n, f) => n + f.size, 0) : 0
  // Its place is taken now, before anything is waited for, and given up once it is counted as kept or as in this tab, or is refused
  const admitted = unkeptKey(user, artifactId)
  admitting.set(admitted, (admitting.get(admitted) ?? 0) + 1)
  let waits = true
  const counted = () => {
    if (!waits) return
    waits = false
    const left = (admitting.get(admitted) ?? 1) - 1
    if (left > 0) admitting.set(admitted, left)
    else admitting.delete(admitted)
  }
  /** Keeps the hold on it up, so that the tab beside this one leaves it alone however long that takes. */
  const hold = () => {
    entry.held = Date.now() + HOLD_MS
    try {
      if (!letGo() && mine() && localStorage.getItem(key) !== null) localStorage.setItem(key, JSON.stringify(entry))
    } catch {}
  }
  let keeping: ReturnType<typeof setInterval> | undefined
  /** Whether the click itself is kept: it goes again where its files are not. */
  let written = early && prior !== undefined
  /** Lets go of it and of its files: the person is told now, and it is not sent later behind their back. */
  const refuse = (why: string): never => {
    sending.delete(key)
    if (written) forget(key)
    else letGoOfBytes(key)
    changed()
    throw new Error(why)
  }
  try {
    // Noted as being sent before it is kept, so that whatever is told of the change finds it so
    sending.add(key)
    // The click first, at once, and then the bytes of its files, which are kept apart from it and may
    // take seconds, since some browsers copy them. Where the tab goes meanwhile the next one finds the
    // click without them, and says that it was not sent. Where this browser will not keep the
    // files, the click is not kept either, and is sent from this tab while it is open, as a click is
    // that cannot be kept. Files take room of their own: past so many bytes of the person's unsent,
    // counted with what every other tab keeps in the same step as these are kept, the person is told now
    let bytesKept = !withFiles
    let room: 'kept' | 'full' = 'kept'
    if (withFiles) {
      inHand.set(key, files)
      if (!written)
        try {
          put(key, JSON.stringify(entry))
          written = true
        } catch {}
      if (written) counted()
      keeping = setInterval(hold, HOLD_EVERY_MS)
      beingKept.add(key)
      try {
        await new Promise<void>(behindWhatWaits)
        room = await kept_().put(key, files, { under: `${PREFIX}${user}.`, most: MAX_FILE_BYTES })
        bytesKept = room === 'kept'
      } catch {}
      beingKept.delete(key)
      changed()
    }
    if (room === 'full') refuse('Too many files are still waiting to be sent from this browser. Check the connection, and send this again once they have gone.')
    // Keeping the bytes takes a moment, in which the pairing may have ended or what is kept here
    // been let go of, and what was kept for the person cleared away. Then nothing of it is kept now:
    // its bytes go again, and no record of it is written back
    if (withFiles && (!mine() || letGo())) refuse('This browser’s pairing has ended.')
    try {
      if (!bytesKept) throw new Error('its files could not be kept')
      if (!written) put(key, JSON.stringify(entry))
      kept = true
    } catch {
      // This browser will not store it (its storage is full, or switched off). Without a
      // connection it could only sit in memory and be lost with the tab, so the person is told
      // now, while they can still do something about it. With one it is sent, and until it is
      // answered the page's bar says that it is not saved here and the tab must stay open.
      if (!convex.connectionState().isWebSocketConnected) refuse('This could not be saved or sent. Check the connection and try again.')
      // Files that wait in this tab's memory alone take room there: past so many bytes, the person is told now
      if (unkeptBytes + inMemory > MAX_UNKEPT_FILE_BYTES)
        refuse('Too many files are still waiting to be sent from this tab. Send this again once they have gone.')
      if (written) localStorage.removeItem(key)
      unkeptBytes += inMemory
      unkept.set(unkeptKey(user, artifactId), [...(unkept.get(unkeptKey(user, artifactId)) ?? []), entry.at])
      changed()
    }
  } finally {
    clearInterval(keeping)
    counted()
  }
  const release = holdPending(user)
  // Only now that it is kept: the site draws itself anew for this. What a notification asked is answered
  // wherever the person is, on Pages too, which goes by the lists
  const listsMayGo = operation?.kind === 'answer' ? () => {} : listsWait()
  let keep = false
  // For as long as this tab is sending it
  const holding = kept ? setInterval(hold, HOLD_EVERY_MS) : undefined
  const { line, place } = turn
  // Those kept by an earlier tab, or by another, that were made on this page before this go before it
  const left = () => (mine() && !letGo() ? goBefore(user, artifactId, key, entry.at, false) : [])
  /** Waits until everything made on the page before it is on its way, or has held it up for as long as it may. */
  const myTurn = async () => {
    place.ready = true
    try {
      await turnCame()
    } finally {
      place.ready = false
      place.goes = Date.now()
    }
  }
  const turnCame = async () => {
    /** What is stuck was passed by, and nothing has gone since. */
    let passed = false
    for (let asked = false; ; ) {
      const held = isHeld(line, place)
      if (!held && !left().length) return
      // The sending of what was left is begun now, where it was to be begun some time later
      if (!held && !asked) {
        asked = true
        void drain(convex, user)
      }
      const since = Date.now()
      await (held ? Promise.race([line.moved, sleep(LOOK_MS)]) : soonerOrLater(LOOK_MS))
      place.waited = waitedNow(convex, lineOf(user, artifactId), place.waited, since)
      if (!place.waited) passed = false
      if (place.waited < IN_FRONT_MS) continue
      // Long enough: whatever before it is stuck holds up nothing any more, neither this nor what
      // comes after. What only waited behind that goes first, however long each of them has waited,
      // but for a moment and no longer: then everything that has not gone is taken for stuck
      if (passed) for (const other of left()) holdsUpNothing.add(other)
      else passBy(user, left())
      const stuck = new Set(before(line, place).filter((p) => (passed || !p.ready) && !goesNow(p) && holds(line, p)))
      passed = true
      line.places = line.places.filter((p) => !stuck.has(p))
      place.waited = IN_FRONT_MS - NEXT_MS
      onward(line)
    }
  }
  /**
   * Judged, and waiting its turn, while the tab is there. A tab that is hidden or closed
   * meanwhile sends it as it goes, one not judged yet as one the page sent by itself, and ends
   * the waiting (`sendAsItCloses`): its deadline is asked for now and held in this tab, so that it
   * has one to go under then. Gives what It made of it then, where It took it. Where it did not,
   * it is waited for again, and sent from here as the same.
   */
  const wait = async (judged?: () => Promise<boolean>): Promise<Accepted | null> => {
    let cut: Waiting['cut'] = () => {}
    const cutShort = new Promise<{ went: Promise<Accepted | null> }>((resolve) => {
      cut = (went) => resolve({ went })
    })
    if (judged) entry.envelope = { ...envelope, attended: false }
    const waiting: Waiting = { key, entry, ours: () => mine() && !letGo(), cut }
    place.waiting = waiting
    grantEarly(convex, entry, key, mine)
    const waited = async () => {
      const attended = await judged?.()
      // Not where it went as the tab closed meanwhile: it stays as it was sent then
      if (judged && place.waiting === waiting) {
        entry.envelope = { ...envelope, attended: attended === true }
        if (kept && !letGo()) {
          try {
            localStorage.setItem(key, JSON.stringify(entry))
          } catch {}
        }
      }
      // What carries files has them taken first, and waits for its turn after that (`send`)
      if (entry.files?.length) return
      await myTurn()
    }
    let gone: { went: Promise<Accepted | null> } | undefined
    try {
      gone = (await Promise.race([waited(), cutShort])) ?? undefined
    } finally {
      if (place.waiting === waiting) place.waiting = undefined
    }
    if (!gone) return null
    const took = await gone.went
    if (took) return took
    place.asked = undefined
    return wait()
  }
  try {
    let judged = judge
    /** Whether it has met trouble in the backend, which is waited out once before anything is said of it. */
    let troubled = false
    for (let attempt = 0; ; attempt++) {
      if (line.until > Date.now()) await lineOpen(line)
      const took = judged || (!entry.files?.length && (isHeld(line, place) || left().length)) ? await wait(judged) : null
      judged = undefined
      if (took && mine() && !letGo()) {
        memoryGrants.delete(key)
        return took
      }
      // Never as anyone but the person who clicked
      if (!mine()) {
        keep = true
        throw new Error('This browser’s pairing has ended.')
      }
      try {
        // Waited for while the page that sent it is there to be told, and it is still this person's
        const result = await send(convex, entry, key, () => stillThere() && mine() && !letGo(), {
          ready: myTurn,
          going: (call) => {
            const last = backendTakes(TAKES.actionsInOrder) ? before(line, place).at(-1) : undefined
            place.went = true
            place.asked = call
            onward(line)
            return last ? { behind: last.id } : {}
          },
        })
        memoryGrants.delete(key)
        hasMoved(lineOf(user, artifactId))
        return result
      } catch (err) {
        place.went = false
        place.goes = false
        place.asked = undefined
        // The backend itself failed, as where others were writing at the same moment, and nothing was
        // done: it goes once more by itself, under its one id, before the page or the person is told
        if (!troubled && backendFailed(err) && stillThere() && mine() && !letGo()) {
          troubled = true
          attempt--
          await aMoment()
          continue
        }
        if (operation && mine() && !settled(err)) noteNotYet(key, err)
        if (settled(err)) {
          memoryGrants.delete(key)
          hasMoved(lineOf(user, artifactId))
        }
        // The one before it did not arrive, having been refused for now: it goes again after that one
        if (mine() && refusal(err).code === 'behind') {
          attempt--
          continue
        }
        if (!mine() || ((!stillThere() || operation !== undefined) && !settled(err))) {
          // Nobody was told what became of it: it stays, and is sent when it can be
          keep = true
          throw err
        }
        const lost = wentWithPage(entry, err)
        if (kept && operation?.kind === 'message' && settled(err) && !lost) {
          entry.refused = refusal(err).message
          keep = true
          throw err
        }
        // Refused for good once the page that sent it had gone: nobody was told, so the person is told now.
        // One with files may be refused long after it was made, and in a tab nobody looks at the bar has stopped saying so by the time they do
        const unseen = entry.files?.length && document.visibilityState === 'hidden'
        if ((lost || !stillThere() || unseen) && settled(err) && !letGo()) givenUp(entry)
        // Told it came too fast, while the page that sent it is there: it waits its turn and
        // goes as It takes it, however many come before it. The person did click, and the
        // page and the browser between them never keep more waiting than they may
        if (refusal(err).code === 'rate_limited') {
          slowDown(lineOf(user, artifactId), line, waitFor(err))
          continue
        }
        // Told "not now" for another reason: waited out a few times, since the person did click
        if (!notNow(err) || attempt >= 3 || waitFor(err) > 5000) throw err
        await sleep(waitFor(err))
      }
    }
  } finally {
    turn.leave()
    release()
    listsMayGo()
    clearInterval(holding)
    sending.delete(key)
    progress.delete(key)
    // Kept for later only while what is kept here is still kept: let go of meanwhile, the click went with the rest
    const stays = kept && keep && !letGo() && (mine() || entry.session === null)
    if (kept && !stays && !letGo() && (mine() || entry.session === null)) localStorage.removeItem(key)
    // Its files go where it goes: they stay while it is kept here, for whoever sends it later
    // to read from where they are kept, and go once it has
    if (localStorage.getItem(key) === null && !stays) letGoOfBytes(key)
    else inHand.delete(key)
    // Left behind for later: marked, so that the sending of what is left does not wait for a
    // page that has finished with it
    if (stays) {
      try {
        localStorage.setItem(key, JSON.stringify({ ...entry, left: true, held: undefined }))
      } catch {}
    }
    if (!stays) notYet.delete(key)
    if (!kept) {
      unkeptBytes -= inMemory
      const others = [...(unkept.get(unkeptKey(user, artifactId)) ?? [])]
      const at = others.indexOf(entry.at)
      if (at >= 0) others.splice(at, 1)
      unkept.set(unkeptKey(user, artifactId), others)
    }
    changed()
    if (stays) void drain(convex, user)
  }
}

/** How many pages have what was left of them sent side by side. */
const PAGES_AT_ONCE = 8
// One drain at a time for each person. A drain asked for while one is running is run again
// when that one ends, and one person's never stands in the way of another's.
const draining = new Map<string, { again: boolean }>()
/**
 * Sends whatever is still kept for this person: clicks that were on their way when the tab
 * closed or the connection went, and so never got an answer. It carries on until there is
 * nothing left, waiting when told "not now", and stops at once if the browser is paired for
 * someone else. A click that cannot be sent for a reason that says nothing about the click (the
 * backend is in trouble, say) is tried again a while later, by itself. It holds up what was done
 * after it on its page for so long and no longer (`IN_FRONT_MS`), and nothing on another.
 */
export async function drain(convex: ConvexReactClient, user: string): Promise<void> {
  dropOld()
  tidyPassed()
  const running = draining.get(user)
  if (running) {
    running.again = true
    return
  }
  const state = { again: false }
  draining.set(user, state)
  const pairing = thisPairing()
  const mine = () => stillPairedFor(user, pairing)
  const pending = retry.get(user)
  if (pending) clearTimeout(pending.timer)
  /** How long until the first of the clicks that were passed by may be looked at again. Nothing, when none was. */
  let fresh = 0
  const sooner = (wait: number) => {
    fresh = fresh ? Math.min(fresh, wait) : wait
  }
  try {
    // Clicks passed by, and until when: one that another tab holds, or that is too fresh, is
    // looked at again once that is over, and one that met trouble not again in this sending
    const stepped = new Map<string, number>()
    const passedBy = (key: string) => (stepped.get(key) ?? 0) > Date.now()
    // Pages that said "not now", and until when. Their clicks wait their time, in the order they
    // were made, and the clicks for every other page are sent meanwhile: one page that is always
    // told to slow down holds up nobody else's.
    const notNow = new Map<string, number>()
    const waits = (e: Entry) => (notNow.get(e.artifactId) ?? 0) > Date.now()
    // Each page's clicks one after another, and the pages side by side: a large file of one page
    // that takes a while to go holds up nothing of another's
    const going = new Map<string, Promise<void>>()
    let over = false
    // How long the clicks for a page have waited for one that this tab or another is sending, and
    // the pages where what was stuck has been passed by, and nothing has gone since
    const waitedOn = new Map<string, number>()
    const passed = new Set<string>()
    for (let rounds = 0; rounds < 500 && mine() && !over; rounds++) {
      const all = entries(user)
      const left = all.filter(([key, e]) => !e.refused && !passedBy(key))
      // One made on its page before it, that this tab or another is sending, or may be, goes first
      const first = ([key, e]: [string, Entry]) => (sending.has(key) ? [] : goBefore(user, e.artifactId, key, e.at, true, all))
      const free = left.filter(([, e]) => !waits(e) && !going.has(e.artifactId))
      const next = going.size < PAGES_AT_ONCE ? free.find((one) => !first(one).length) : undefined
      if (!next) {
        // What stands behind another is looked at again a moment later, until that one has gone or has held it up long enough
        const behind = free.filter((one) => first(one).length)
        if (behind.length || going.size) {
          const since = Date.now()
          await Promise.race([...going.values(), behind.length ? soonerOrLater(LOOK_MS) : sleep(LOOK_MS)])
          for (const page of new Set(behind.map(([, e]) => e.artifactId))) {
            const waited = waitedNow(convex, lineOf(user, page), waitedOn.get(page) ?? 0, since)
            const long = waited >= IN_FRONT_MS
            waitedOn.set(page, long ? IN_FRONT_MS - NEXT_MS : waited)
            if (!waited) passed.delete(page)
            if (!long) continue
            // What stands before the first of a page's that could go is what is stuck: those after that one only
            // stand behind it, and have a moment to go. What has not gone by then is stuck as well
            const those = behind.filter(([, e]) => e.artifactId === page)
            for (const key of first(passed.has(page) ? those.at(-1)! : those[0]!)) holdsUpNothing.add(key)
            if (!passed.has(page)) cameFirst.set(those[0]![0], Date.now())
            passed.add(page)
          }
          rounds--
          continue
        }
        // Nothing can be sent this moment. If a page said when to come back, that is waited
        // for, and not past the moment a click that was passed by may be looked at again:
        // a page that keeps being told to slow down does not keep the others waiting on it
        const until = Math.min(...left.map(([, e]) => notNow.get(e.artifactId) ?? Number.POSITIVE_INFINITY))
        if (!Number.isFinite(until)) break
        const sooner = Math.min(until, ...[...stepped.values()].filter((at) => Number.isFinite(at) && at > Date.now()))
        await sleep(Math.max(0, sooner - Date.now()))
        continue
      }
      const [key, entry] = next
      if (Date.now() - entry.at > MAX_AGE_MS) {
        note('a saved click was too old to send, and was dropped')
        // Let go of before it is counted, so that the room it took is there for the count
        forget(key)
        givenUp(entry)
        changed()
        continue
      }
      // Saved a moment ago: the page that sent it may still be sending it, or still working
      // out whether the person was there. It is left for that, and looked at again later.
      if (sending.has(key)) {
        stepped.set(key, Date.now() + 2000)
        sooner(2000)
        continue
      }
      // Where the browser has locks, whether another tab has it is known by asking for its lock below
      const shared = locks()
      // Kept a moment ago: the tab it was made in has asked for its lock, and may not have it yet
      const age = Date.now() - entry.at
      if (shared && !entry.left && Math.abs(age) < LOCK_COMES_MS) {
        stepped.set(key, entry.at + LOCK_COMES_MS)
        sooner(LOCK_COMES_MS - age)
        continue
      }
      if (!shared && !entry.left && entry.held !== undefined && entry.held > Date.now()) {
        stepped.set(key, entry.held)
        sooner(entry.held - Date.now())
        continue
      }
      if (!shared && !entry.left && Date.now() - entry.at < FRESH_MS) {
        stepped.set(key, entry.at + FRESH_MS)
        sooner(FRESH_MS - (Date.now() - entry.at))
        continue
      }
      // Sent only by whoever holds the click's lock. If another tab holds it, that tab is
      // sending it this moment, and it is passed by. Once held, the entry is read again: the
      // tab that had it may have finished with it in the meantime.
      const one = async () => {
        const outcome = shared
          ? await shared.request(key, { ifAvailable: true }, async (lock) => (lock ? replay(convex, user, key) : 'busy'))
          : await replay(convex, user, key)
        if (outcome === 'trouble') {
          // Left for a moment and tried again, a little longer each time: trouble passes, as where
          // the site has only just been opened. What was made on the page after it waits for it
          // meanwhile, for as long as it does for any, and a click of another page does not
          const tries = (troubles.get(key) ?? 0) + 1
          troubles.set(key, tries)
          const wait = Math.min(1000 * 2 ** (tries - 1), 300_000)
          stepped.set(key, Date.now() + wait)
          sooner(wait)
        } else if (outcome === 'busy') {
          stepped.set(key, Date.now() + 5000)
          sooner(5000)
        } else if (outcome === 'stop') over = true
        else if (typeof outcome === 'number') {
          notNow.set(entry.artifactId, Date.now() + outcome)
          hasMoved(lineOf(user, entry.artifactId), Date.now() + outcome)
        } else hasMoved(lineOf(user, entry.artifactId))
      }
      const page = entry.artifactId
      going.set(
        page,
        one().finally(() => going.delete(page)),
      )
    }
  } finally {
    if (draining.get(user) === state) draining.delete(user)
  }
  if (!mine()) return
  if (state.again) return drain(convex, user)
  // Whatever is still here when the sending stops, for whatever reason, is tried again later:
  // as soon as a click left to its page is old enough, or one that met trouble has waited, which
  // it does longer each time, for a display nobody is standing at
  const remaining = entries(user)
  if (remaining.every(([, e]) => e.refused)) {
    retry.delete(user)
    if (remaining.length) {
      // Refused messages expire without being sent again, even if this tab stays open.
      const expires = Math.min(...remaining.map(([, e]) => e.at + MAX_AGE_MS + 1))
      const wait = Math.max(1, Math.min(MAX_AGE_MS, expires - Date.now()))
      retry.set(user, { timer: setTimeout(() => void drain(convex, user), wait), expires: true })
    }
    return
  }
  retry.set(user, { timer: setTimeout(() => void drain(convex, user), fresh ? fresh + 100 : 5000) })
}

/**
 * Sends what another tab of this browser leaves behind, without waiting for this tab to
 * reconnect or be loaded again. A tab that is closed while it is sending a click says nothing as
 * it goes: the last this tab hears of the click is the browser saying it was kept, or that its
 * hold on it was renewed. So whenever the browser says another tab kept a click of this person's
 * that is still to be sent, under this pairing, the sending of what is left is begun here, which
 * leaves the click alone for as long as that tab's lock or hold on it lasts, and takes it up once
 * neither does. Nothing is begun while this tab is already sending what is left, which then looks
 * once more, or has a time set to look again, which will find the click by then. A time set only
 * for a refused message to expire is not one of those: it may be a week away, so the sending is
 * begun at once, and sets its own time to look again for as long as the click is held. A click let go
 * of, or refused, begins nothing: so two tabs that hear of each other's sending never set each
 * other off again and again. Gives back what stops it listening.
 */
export function recoverLeftovers(convex: ConvexReactClient, user: string): () => void {
  let soon: ReturnType<typeof setTimeout> | undefined
  const heard = (e: StorageEvent) => {
    if (soon !== undefined || !e.key?.startsWith(`${PREFIX}${user}.`) || e.newValue === null || !stillPairedFor(user)) return
    let entry: Entry
    try {
      entry = JSON.parse(e.newValue) as Entry
    } catch {
      return
    }
    if (entry.user !== user || entry.refused || (entry.format === 2 && entry.session !== session)) return
    // Once, for however many the browser says at a time, as when a tab keeps several clicks at once
    soon = setTimeout(() => {
      soon = undefined
      if (stillPairedFor(user) && (draining.has(user) || !retry.has(user) || retry.get(user)?.expires)) void drain(convex, user)
    }, 0)
  }
  window.addEventListener('storage', heard)
  return () => {
    clearTimeout(soon)
    window.removeEventListener('storage', heard)
  }
}

/**
 * Sends one kept click again, as the person it belongs to. Says what became of it: 'done' when
 * it is kept no more (accepted, refused for good, or already gone), a number of milliseconds
 * to wait when told to slow down, 'trouble'
 * when it should be left for later, and 'stop' when the browser is paired for someone else.
 */
async function replay(convex: ConvexReactClient, user: string, key: string): Promise<'done' | 'trouble' | 'stop' | number> {
  const pairing = thisPairing()
  const mine = () => stillPairedFor(user, pairing)
  let entry: Entry
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return 'done'
    entry = JSON.parse(raw) as Entry
  } catch {
    drop(key)
    return 'done'
  }
  // Asked again here, and not only before the click's lock was asked for: the lock is given
  // later, and by then the browser may be paired for someone else, as whom this click must not be sent
  if (!mine()) return 'stop'
  if (entry.format === 2 && entry.session !== session) {
    drop(key)
    return 'done'
  }
  const release = holdPending(user)
  try {
    const sent = (await send(convex, entry, key)) as { actionId?: unknown } | null
    // Removed only as the person who sent it: if the browser was paired for someone else
    // meanwhile, the answer was not about this person's click
    if (!mine()) return 'stop'
    drop(key)
    if (typeof sent?.actionId === 'string') ended(key, { actionId: sent.actionId }, entry.sending)
    return 'done'
  } catch (err) {
    if (!mine()) return 'stop'
    if (settled(err)) {
      note('a saved request was refused for good', refusal(err).code)
      if ((entry.operation?.kind === 'message' && !wentWithPage(entry, err)) || (entry.format !== 2 && refusal(err).code === 'conflict')) {
        put(key, JSON.stringify({ ...entry, refused: refusal(err).message, held: undefined }))
        ended(key, { refused: refusal(err).message }, entry.sending)
      } else {
        forget(key)
        givenUp(entry)
        ended(key, { refused: refusal(err).message }, entry.sending)
        changed()
      }
      return 'done'
    }
    if (entry.operation) noteNotYet(key, err)
    // Told to slow down: waited out, and the same click is tried again
    if (refusal(err).code === 'rate_limited') return Math.min(waitFor(err), 60_000)
    // Not paired at this moment, the backend in trouble, the page's queue full, or
    // something about this one entry: it waits, and the ones behind it are tried
    return 'trouble'
  } finally {
    release()
  }
}

/** How many of this person's clicks on one page have not been answered yet. */
export const unsent = (user: string, artifactId: string) => entries(user).filter(([, e]) => e.artifactId === artifactId && !e.refused).length

/**
 * How long after it was made a click is said to be on its way. A connection can be open and
 * carry nothing, as a phone's does in a pocket, so one that says it is there is believed only
 * for this long: a click not taken by then is said not to have been sent, until it is taken.
 */
const ON_ITS_WAY_MS = 4000
/**
 * Until when this person's clicks on one page may be said to be on their way: so long after the
 * oldest of them was made, and only while this tab is sending every one of them at this moment.
 * Null when there is none, and when one of them is kept here to be sent later: a click made
 * since does not make that one any more sent than it was.
 */
export function onItsWayUntil(user: string, artifactId: string): number | null {
  const kept = entries(user).filter(([, e]) => e.artifactId === artifactId && !e.refused)
  if (kept.some(([key]) => !sending.has(key))) return null
  // Not said to be saved, as one that is not on its way is, while its files are still being kept
  const made = [...kept.map(([key, e]) => (beingKept.has(key) ? Date.now() : e.at)), ...(unkept.get(unkeptKey(user, artifactId)) ?? [])]
  return made.length ? Math.min(...made) + ON_ITS_WAY_MS : null
}
