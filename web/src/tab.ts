// What a tab keeps for the person for as long as it is open, through a reload of it: what was
// typed to an agent and not sent, the last things sent from the box above a page, and which starts
// the person stayed on Pages after. It is in the tab's memory as the site goes, and in the
// browser's store for that tab (`sessionStorage`) for when the site is loaded anew in it, named
// for the person, with the pairing it was kept under. It is taken up only by the same pairing, and
// goes when that ends, as when the browser is signed out, and when the browser lets go of what it
// keeps for the person, as when everything is erased.
import { letGoOf, whenLetGo } from './lib'

const PREFIX = 'it.tab.'
/** The most characters kept through a reload, all of it together: far more than is typed, and well within what a browser holds for a tab. */
const MOST = 500_000
/** How soon after a change it is kept. As the tab is hidden or loaded anew, it is kept at once. */
const SOON_MS = 300

interface Part {
  /** What is kept, as it stands. */
  now: () => unknown
  /** Takes up again what was kept. */
  take: (was: unknown) => void
  /** Lets go of it. */
  drop: () => void
}
const parts = new Map<string, Part>()
let whose: { user: string; session: string | null } | null = null
/** What was kept, for a part that is made known only once it has been read. */
let read: Record<string, unknown> = {}
let timer: ReturnType<typeof setTimeout> | undefined

function keep(): void {
  clearTimeout(timer)
  timer = undefined
  if (!whose || letGoOf(whose.user)) return
  try {
    const all = Object.fromEntries([...parts].map(([name, part]) => [name, part.now()]))
    const text = JSON.stringify({ session: whose.session, ...all })
    // Past the most, what was kept before is let go of too: it would bring back words that have changed since
    if (text.length > MOST) sessionStorage.removeItem(PREFIX + whose.user)
    else sessionStorage.setItem(PREFIX + whose.user, text)
  } catch {
    // A browser that keeps nothing has it in the tab's memory alone, until a reload
  }
}
/** Says that something kept for the tab has changed. */
export function tabChanged(): void {
  if (whose) timer ??= setTimeout(keep, SOON_MS)
}
window.addEventListener('pagehide', () => timer !== undefined && keep())

/** Has a part of what a tab holds kept through a reload. */
export function keptInTab(name: string, part: Part): void {
  parts.set(name, part)
  if (name in read) part.take(read[name])
}

/**
 * Whose tab this is now, and under which pairing. What was kept under that very pairing is taken
 * up, and what was kept for anyone else, or under another, goes.
 */
export function tabBelongsTo(user: string | null, session: string | null): void {
  if (whose ? whose.user === user && whose.session === session : user === null && !hasKept()) return
  const was = whose
  clearTimeout(timer)
  timer = undefined
  whose = user === null ? null : { user, session }
  // Signed out, or somebody else's now: nothing of the person before is left in the tab's memory either
  if (was && was.user !== user) dropAll()
  try {
    const mine = user === null ? null : sessionStorage.getItem(PREFIX + user)
    for (const name of Object.keys(sessionStorage)) if (name.startsWith(PREFIX)) sessionStorage.removeItem(name)
    const kept = mine === null ? null : (JSON.parse(mine) as Record<string, unknown> | null)
    if (was || !kept || kept.session !== session) return
    read = kept
    for (const [name, part] of parts) if (name in kept) part.take(kept[name])
    sessionStorage.setItem(PREFIX + user, mine!)
  } catch {}
}
function dropAll(): void {
  read = {}
  for (const part of parts.values()) part.drop()
}
const hasKept = (): boolean => {
  try {
    return Object.keys(sessionStorage).some((name) => name.startsWith(PREFIX))
  } catch {
    return false
  }
}
// What the store held went with the rest (lib.ts). What is still to be written is not
whenLetGo(() => {
  clearTimeout(timer)
  timer = undefined
  dropAll()
})
