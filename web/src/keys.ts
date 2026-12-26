// What every key of the site asks before it does anything: whether something the person opened is
// in sight, which has the keys while it is, whether the key is an input method's own, and whether
// it is the rest of what the person was typing in a box that has just gone from under them. And
// what the keys that scroll a page scroll here, where the window never does.

/**
 * Whether something is out of sight with the site's own views, which are kept as they were under a
 * page. A dialog or a menu opened from them is drawn in the body, and is put out of sight with them
 * by itself.
 */
export const outOfSight = (el: Element | null): boolean => el !== null && ((el as HTMLElement).style?.display === 'none' || outOfSight(el.parentElement))

/** Whether something of the kind is open in sight: a dialog, the finder and the notifications among them, unless another kind is named. */
export const openInSight = (what = '[role="dialog"]'): boolean => [...document.querySelectorAll(what)].some((el) => !outOfSight(el))
/** The same for a letter, which starts something on Pages: a menu has its keys too. */
export const DIALOG_OR_MENU = '[role="dialog"], [role="menu"]'

/** What the person types to an agent in where it is open: over a page, and in a workspace's seat. */
const TYPED_IN = '.page-talk--open textarea, .ws-seat--open textarea'
/**
 * What a slash does, over a page and in a workspace alike: it opens the box to type to the agent in
 * (`open`), which takes the keyboard as it comes, and where that is open already, with the keyboard
 * elsewhere, it gives it the keyboard.
 */
export function slashToType(open: () => void): void {
  const box = [...document.querySelectorAll<HTMLElement>(TYPED_IN)].find((el) => !outOfSight(el))
  if (box) box.focus()
  else open()
}

/**
 * Whether a key is an input method's, by which Japanese and Chinese among others are typed: Enter
 * takes the word it offers, Escape puts that away and the arrows choose among several, and none of
 * them is meant for the site. Safari says that the word is ended before it gives the Enter that ended
 * it, and that one is known by its code alone.
 */
export const composing = (e: KeyboardEvent | { nativeEvent: KeyboardEvent }): boolean => {
  const key = 'nativeEvent' in e ? e.nativeEvent : e
  return key.isComposing || key.keyCode === 229
}

/** What scrolls in a view of the site: the sections, under their bar, and the conversation of a workspace that has no page yet. */
const SCROLLS = '.site, .ws-convo'
const SCROLL_KEYS = ['PageDown', 'PageUp', ' ', 'End', 'Home', 'ArrowDown', 'ArrowUp']
/**
 * Has the keys that scroll a page scroll the view in sight, from the moment it opens. With the
 * keyboard on nothing, or on a name or a view that took it only to be said, a browser scrolls the
 * window, which has nothing to scroll here. So what does scroll is lent the keyboard for as long as
 * such a key is held, and the browser scrolls it as it scrolls anything. After that the keyboard is
 * where it was, since much of the site goes by its being on nothing. Where the person pressed in the
 * view last, the browser scrolls that by itself, and Tab goes on from there: it is left to it.
 * Answers what stops it.
 */
export function scrollByKeys(): () => void {
  let pressed: Node | null = null
  /** Gives the keyboard back from what was lent it. */
  let back: (() => void) | null = null
  const press = (e: PointerEvent) => {
    pressed = e.target instanceof Node ? e.target : null
  }
  const key = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || !SCROLL_KEYS.includes(e.key) || openInSight(DIALOG_OR_MENU)) return
    const at = document.activeElement
    const had = at instanceof HTMLElement && at !== document.body ? at : null
    if (had && !had.matches('h1, main')) return
    const view = [...document.querySelectorAll<HTMLElement>(SCROLLS)].find((el) => !outOfSight(el))
    if (!view || view.contains(had ?? pressed)) return
    view.tabIndex = -1
    view.focus({ preventScroll: true })
    back = () => {
      back = null
      if (document.activeElement === view) had?.isConnected ? had.focus({ preventScroll: true }) : view.blur()
      view.removeAttribute('tabindex')
    }
  }
  const over = () => back?.()
  // After everything else of the site has had the key: an arrow goes to the first card on a paired screen
  window.addEventListener('keydown', key)
  window.addEventListener('keyup', over)
  window.addEventListener('blur', over)
  window.addEventListener('pointerdown', press, true)
  return () => {
    over()
    window.removeEventListener('keydown', key)
    window.removeEventListener('keyup', over)
    window.removeEventListener('blur', over)
    window.removeEventListener('pointerdown', press, true)
  }
}

/** How long the keyboard has to rest, once a box has gone from under what was being typed, before a letter is a key of the site's again. */
export const REST_MS = 1000
/** When the last letter was typed in a box, or something else began that wait. Nothing while no letter can be the rest of anything. */
let typedAt = Number.NEGATIVE_INFINITY
/**
 * Notes that letters may be on their way to what had the keyboard until now: something was typed in
 * a page's frame, whose keys the site does not hear, or the site is about to show something else by
 * itself. Until the keyboard has rested, a letter that no box takes is then nobody's.
 */
export const stillTyping = (): void => {
  typedAt = Date.now()
}
const typingOver = (): void => {
  typedAt = Number.NEGATIVE_INFINITY
}
/** The keys with which the person ends what they type, or leaves the box themselves. */
const ENDS = ['Enter', 'Escape', 'Tab', 'ArrowUp', 'ArrowDown']

/**
 * Keeps the rest of what the person was typing from working the site, once the box it was begun in
 * has gone from under them: as an agent brings a page up, a call ends on another screen or a page is
 * deleted. An F would go fullscreen, a slash would open another agent's box and Enter would send it.
 * The keyboard's own form of what `useStill` (call.tsx) is for a press, in this one place for every
 * letter the site takes: they all leave alone a key that was taken already. A box the person left
 * themselves, with a press, the browser's own way back or a key that ends what they typed, holds
 * nothing back. Answers what stops it.
 */
export function guardTyping(): () => void {
  const key = (e: KeyboardEvent) => {
    const boxed = e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]') !== null
    // Ctrl and Alt together are AltGr, with which a letter is typed. Either alone makes a shortcut of it
    const letter = composing(e) || (e.key.length === 1 && !e.metaKey && e.ctrlKey === e.altKey) || e.key === 'Backspace' || (e.key === 'Enter' && e.shiftKey)
    if (boxed) {
      if (letter) stillTyping()
      else if (ENDS.includes(e.key)) typingOver()
      return
    }
    if (Date.now() - typedAt >= REST_MS) return
    if (letter || e.key === 'Enter') e.preventDefault()
    if (letter) stillTyping()
    else if (ENDS.includes(e.key)) typingOver()
  }
  // Before anything else of the site hears them
  window.addEventListener('keydown', key, true)
  window.addEventListener('pointerdown', typingOver, true)
  window.addEventListener('popstate', typingOver)
  return () => {
    typingOver()
    window.removeEventListener('keydown', key, true)
    window.removeEventListener('pointerdown', typingOver, true)
    window.removeEventListener('popstate', typingOver)
  }
}
