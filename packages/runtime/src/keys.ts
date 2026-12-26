// The keys the small page of a call leaves alone, told to a site that frames it.
//
// The site shows the calls that are open one after another in a window of its own, where the left
// and right arrows go from one call to the next and Escape closes the window. While the keyboard
// is in a small page those keys are pressed here, where the site cannot hear them. So this script
// tells the site of each of those three keys that the page did not use itself, and of no other
// key: nothing a person types is told.
//
// A page uses a key by preventing its default, as a page does. An arrow pressed in a field, in a
// list or on anything else that the arrows move within is the page's own, and is not told.
// Nothing of this runs until the site's channel says that it frames a call (`call: true`).
import { CALL_KEYS, type CallKey, type PageToSite } from '@it/protocol'

/** What the arrows move within, where they are not told to the site. */
const ARROWS_ARE_ITS_OWN =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="slider"], [role="tablist"], [role="radiogroup"], [role="listbox"], [role="menu"]'

/**
 * The keys of this document that the site is told of. `send` hands a message to the site over the
 * channel in use, and sends nothing where there is none.
 */
export function keysLeft(send: (message: PageToSite) => void) {
  let telling = false
  // Heard last, once the page's own listeners have had the key and said whether they used it
  function pressed(e: KeyboardEvent): void {
    // Nor one of an input method's, by which Japanese and Chinese among others are typed. Safari says that a word is ended
    // before it gives the key that ended it, and that one is known by its code alone, as the site knows it (web/src/keys.ts)
    if (e.isComposing || e.keyCode === 229) return
    if (!telling || !e.isTrusted || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    const key = e.key as CallKey
    if (!CALL_KEYS.includes(key)) return
    const at = e.target instanceof Element ? e.target : null
    if (key !== 'Escape' && at?.closest(ARROWS_ARE_ITS_OWN)) return
    send({ type: 'it:key', key })
  }
  return {
    /** The site has handed over its channel, and said whether it frames the small page of a call. */
    opened(frames: boolean): void {
      removeEventListener('keydown', pressed)
      telling = frames
      if (frames) addEventListener('keydown', pressed)
    },
    /** The channel to the site was lost. */
    lost(): void {
      telling = false
      removeEventListener('keydown', pressed)
    },
  }
}
