// The page made ready as the person points at or presses its card on the grid, before they open
// it. Nothing of the page itself runs until they do: its showing is made, its frame is loaded with
// It's own script alone, and the page's own bytes are held by the page service until the click
// that opens it, which only shows it and lets the rest of it come. One page at a time, kept while
// the pointer is on its card and let go of a moment after it leaves without opening it.
import { useSyncExternalStore } from 'react'

/** How long a page made ready is kept after the pointer leaves its card, for a click that was on its way. */
const KEPT_MS = 1500
/** How long a page made ready is kept at most, inside the while the page service holds its page for: a click after it opens the page afresh. */
const HELD_MOST_MS = 12_000

let slug: string | null = null
let letGo: ReturnType<typeof setTimeout> | undefined
let atMost: ReturnType<typeof setTimeout> | undefined
const watchers = new Set<() => void>()
const told = () => {
  for (const fn of watchers) fn()
}

/** Makes the page with this address ready, in place of any other, and keeps it while the pointer is on its card. */
export function prepare(next: string): void {
  clearTimeout(letGo)
  if (slug === next) return
  slug = next
  clearTimeout(atMost)
  atMost = setTimeout(() => forget(next), HELD_MOST_MS)
  told()
}
/** The pointer has left the page's card: it is let go of in a moment, unless it is opened or made ready again meanwhile. */
export function leave(was: string): void {
  if (slug !== was) return
  clearTimeout(letGo)
  letGo = setTimeout(() => forget(was), KEPT_MS)
}
/** Lets go of the page made ready, as when it has been opened and left. */
export function forget(was: string): void {
  if (slug !== was) return
  clearTimeout(letGo)
  clearTimeout(atMost)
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
