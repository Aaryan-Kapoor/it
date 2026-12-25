// On a screen that a finger is used on, Back closes what is open over the view before it leaves the
// view, one thing for one Back, as it does in a phone's own apps: the composer, the window of the
// calls, the tray, a menu, a sheet, the finder, a dialog, the agent's box and the field a name is
// changed in. On a desk, where Escape does that and nobody expects it of the browser's Back, nothing
// here happens.
//
// The browser says that its Back was pressed only by going back, so while anything is open there is
// one step in its history over the view's own, at the same address: Back takes that step, and what
// was opened last is closed. There is one step however much is open, and none while nothing is:
//
// - Closed another way, by its cross or by what was chosen in it, the step is gone back over by the
//   site itself, so that the next Back leaves the view, and an iPhone, whose swipe shows the view it
//   goes to, shows the one before.
// - What leads to another address from something open takes the place of the step (`navigate`), as
//   does a page that an agent brings up: Back from there is the view that was left.
// - Where more is open under what Back closed, or what is open cannot be closed for a moment, the site
//   goes forward to the step again, and makes no new one: a browser passes over the steps that a
//   site made with no press since the last Back, and the next Back would leave the site.
// - Forward to a step with nothing open any more goes back at once, and nothing is seen of it.
import { useEffect, useRef } from 'react'

/** Something open over the view: what closes it, and whether it cannot be closed now. */
interface Open {
  close: () => void
  held: () => boolean
}
/** All that is open, the last opened last. */
const opened: Open[] = []

/** What the step is known by in the browser's history. */
const MARK = 'itOpen'
const onStep = (): boolean => (history.state as Record<string, unknown> | null)?.[MARK] === true
/** The address the step was made at, and how long the browser's history was with it. */
let made = { at: location.pathname, length: Number.POSITIVE_INFINITY }
/** Whether the person has just gone back over the step while something was open, so that it is there to go forward to. */
let ahead = false

/** Set while the site itself goes over the step, which the browser does a moment after it is asked. */
let going: ReturnType<typeof setTimeout> | undefined
/** How long the browser is given for that. */
const GOES_MS = 1000
/** What waits until it has. */
const waiting: (() => void)[] = []

/** Whether this is a screen that a finger is used on, rather than a pointer. */
export const fingers = (): boolean => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches

function step(): void {
  ahead = false
  try {
    history.pushState({ [MARK]: true }, '')
    made = { at: location.pathname, length: history.length }
  } catch {
    // A browser that is asked for too many steps at once makes none: Back leaves the view then, as it would without this
  }
}
function go(by: 1 | -1): void {
  ahead = false
  going = setTimeout(arrived, GOES_MS)
  history.go(by)
}
function arrived(): void {
  clearTimeout(going)
  going = undefined
  for (const then of waiting.splice(0)) then()
}
/** Makes the step where something is open, and takes it away where nothing is. */
function settle(): void {
  if (going !== undefined) return
  if (opened.length) {
    if (onStep()) return
    if (ahead) go(1)
    else step()
    return
  }
  // A page went a step on in its own frame meanwhile, to another part of itself: gone back over, that would be undone first
  if (onStep() && history.length <= made.length) go(-1)
}

window.addEventListener('popstate', (e) => {
  const here = location.pathname === made.at
  if (going !== undefined) {
    arrived()
    if (here) {
      // The site's own going over the step moves nobody, and nothing else of the site hears of it
      e.stopImmediatePropagation()
      return settle()
    }
  }
  const last = opened.at(-1)
  // At another address what is open closes by itself, as everything of the view that was left does (`hearLeft`)
  ahead = last !== undefined && here && !onStep()
  if (last && ahead && !last.held()) last.close()
  // Come to by the person, a step has nothing of a page's own over it
  if (onStep()) made = { at: location.pathname, length: Number.POSITIVE_INFINITY }
  // Once what was closed has gone
  setTimeout(settle)
})
// Loaded anew with the step there, as after a phone put the tab away: nothing is open any more. Gone
// back over once all of it has loaded: Firefox makes a step of its own of a frame that is still
// loading as the site goes, and the next Back would seem to do nothing
if (onStep()) {
  if (document.readyState === 'complete') setTimeout(settle)
  else window.addEventListener('load', () => setTimeout(settle), { once: true })
}

/**
 * Notes that something is open over the view, which Back then closes with `close`, unless it is `held`
 * open for now. Answers what says that it is open no more.
 */
export function openOver(close: () => void, held: () => boolean = () => false): () => void {
  if (!fingers()) return () => {}
  const it = { close, held }
  opened.push(it)
  if (going === undefined && !onStep()) step()
  return () => {
    opened.splice(opened.indexOf(it), 1)
    // Not at once: what is chosen in a menu may open something else or go to another address, which then has the step
    setTimeout(settle)
  }
}

/** The same for as long as a component has something `open`. */
export function useBack(open: boolean, close: () => void, held = false): void {
  const now = useRef({ close, held })
  now.current = { close, held }
  useEffect(
    () =>
      open
        ? openOver(
            () => now.current.close(),
            () => now.current.held,
          )
        : undefined,
    [open],
  )
}

/** Whether another address takes the place of the step in the browser's history, and is no step of its own after it. */
export const takesStep = (): boolean => onStep()

/** Does what changes the browser's history once the site is not on its way over the step, which is nearly always at once. */
export function onceThere(then: () => void): void {
  if (going === undefined) then()
  else waiting.push(then)
}
