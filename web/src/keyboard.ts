// The keyboard, kept where the person is typing on the site.
//
// A page may put a field of its own in focus whenever it likes, as one does that shows its search or
// its next question when its agent changes it, and the browser then gives that field the keyboard,
// even in the middle of a word the person is typing to that agent in the site's own box: the rest of
// what they type goes into the page. The policy the frames name against it
// (`focus-without-user-activation`) is one no browser holds a page to yet. So where a page's frame
// takes the keyboard from a field the person is typing in, it is given back to that field.
//
// Not where they went to the page themselves. Tab is heard here. A press in the page is not, so the
// document there is asked (attended.ts), and the keyboard is given back only where it, or the
// browser, says that nobody has just acted in it: one that says nothing is left with it. In the
// middle of a word nothing is asked, since nobody presses in a page that soon after a letter, and
// each letter that waited for an answer would be the page's. Everything else a page does with the
// keyboard is its own to do: while the person is in the page, and whenever nothing is being typed on
// the site.
import { askActed } from './attended'

/** How long after a letter the person is still taken to be typing in that field: a pause to think is not an end. */
export const TYPING_MS = 5000
/** How soon after a letter a frame that has the keyboard cannot have been given it by a press of theirs. */
export const MID_WORD_MS = 300
/** The frames that hold an agent's document: a page's, and the small page of a call. */
const FRAMES = '.mount > iframe, .call-page'

/** The field of the site's that was typed in last, when, and the last key pressed on the site. */
let field: HTMLElement | null = null
let typedAt = 0
let lastKey = ''
/** What had the keyboard at the last look, and whether another look is to come. */
let had: Element | null = null
let looking = false

function giveBack(to: HTMLElement, from: HTMLIFrameElement): void {
  if (document.activeElement !== from || !to.isConnected) return
  // The frame first lets go of it: to Firefox the field never lost it, and is given nothing
  from.blur()
  to.focus({ preventScroll: true })
  had = document.activeElement
}
// Looked at on each frame the browser draws, for as long as the person is typing: Firefox says
// nothing to the site as a frame takes the keyboard, neither to the field nor to the window
function look(): void {
  const was = had
  const now = document.activeElement
  const since = Date.now() - typedAt
  had = now
  looking = since < TYPING_MS
  if (looking) requestAnimationFrame(look)
  if (!field || was !== field || lastKey === 'Tab' || !(now instanceof HTMLIFrameElement) || !now.matches(FRAMES)) return
  const from = field
  if (since <= MID_WORD_MS) giveBack(from, now)
  else
    void askActed(now).then(({ sure, said }) => {
      if (sure === false || said === false) giveBack(from, now)
    })
}
document.addEventListener(
  'input',
  (e) => {
    const t = e.target
    if (!(t instanceof HTMLElement) || !t.matches('input, textarea, [contenteditable="true"]')) return
    field = had = t
    typedAt = Date.now()
    if (looking) return
    looking = true
    requestAnimationFrame(look)
  },
  true,
)
document.addEventListener(
  'keydown',
  (e) => {
    lastKey = e.key
  },
  true,
)

// ---------- a frame taking the keyboard, for whatever goes by it ----------

// All that the site can tell of a press in a page is that the page's frame has the keyboard from
// then on. Most browsers say that the window lost it, some of them a moment before the frame has
// it, and Firefox says nothing: so while anything goes by it, what has the keyboard is looked at on
// each frame the browser draws as well.
const hearers = new Set<() => void>()
let holder: Element | null = null
let drawn = 0
const framed = (at: Element | null) => at?.tagName === 'IFRAME'
const taken = () => {
  holder = document.activeElement
  for (const hear of [...hearers]) hear()
}
const left = () => {
  if (framed(document.activeElement)) taken()
  else setTimeout(watch)
}
function watch(): void {
  const at = document.activeElement
  if (at !== holder && framed(at)) taken()
  holder = at
}
const onEachDrawn = () => {
  watch()
  drawn = hearers.size ? requestAnimationFrame(onEachDrawn) : 0
}
/** Calls `hear` each time a frame takes the keyboard, as it does at a press in it, until what is returned is called. One that has it already takes it only once it has been elsewhere. */
export function hearFrame(hear: () => void): () => void {
  if (!hearers.size) {
    holder = document.activeElement
    window.addEventListener('blur', left)
    drawn = requestAnimationFrame(onEachDrawn)
  }
  hearers.add(hear)
  return () => {
    hearers.delete(hear)
    if (hearers.size) return
    window.removeEventListener('blur', left)
    cancelAnimationFrame(drawn)
  }
}
