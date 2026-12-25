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
