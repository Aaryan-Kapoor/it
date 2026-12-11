// The page made ready as the person presses its card on the grid, before the press is let go and
// so before it is opened: it is shown, out of sight and out of reach, as a showing made ready
// behind another is, which sends nothing anywhere and asks for nothing, and opening it is then
// only showing it. Pointing at a card makes nothing ready: some pages begin something, or send
// something, as they are opened, and only a press that becomes a click opens one. A press that
// comes to nothing, as one dragged away, lets the page go a moment later, and what it asked for
// with it.
import { useSyncExternalStore } from 'react'

/** How long a page made ready by a press is kept for the click that opens it. */
const KEPT_MS = 1500

let slug: string | null = null
let letGo: ReturnType<typeof setTimeout> | undefined
const watchers = new Set<() => void>()
const told = () => {
  for (const fn of watchers) fn()
}

/** Makes the page with this address ready, in place of any other, for as long as a click may follow the press. */
export function prepare(next: string): void {
  clearTimeout(letGo)
  letGo = setTimeout(() => forget(next), KEPT_MS)
  if (slug === next) return
  slug = next
  told()
}
/** Lets go of the page made ready, as when it has been opened and left, or the press came to nothing. */
export function forget(was: string): void {
  if (slug !== was) return
  clearTimeout(letGo)
  slug = null
  told()
}
/** The page made ready, if there is one. */
export function usePrepared(): string | null {
  return useSyncExternalStore(
    (fn) => {
      watchers.add(fn)
      return () => void watchers.delete(fn)
    },
    () => slug,
  )
}
