import type { RefObject } from 'react'
import { useEffect, useRef, useState } from 'react'
import { useBack } from './back'
import { composing } from './keys'
import { hearLeft } from './lib'

// Only the last opened dialog takes keys. Capture keeps Escape from reaching the page below. A dialog
// closes as another address is gone to, by the browser's own way back or by an agent that brings a
// page up: left open, it would lie over what was gone to, or be out of sight and still count as open
const layers: HTMLElement[] = []
/** What had the keyboard as each open dialog opened, which is what asked for it and is given it back. */
const askedBy = new Map<HTMLElement, HTMLElement | null>()
/**
 * The control that was pressed last by a pointer, for a moment. Safari gives the keyboard to no
 * button that is pressed, so what opens as one is pressed would find that nothing had it, and
 * give it back to nothing.
 */
let pressed: { on: HTMLElement; at: number } | null = null
if (typeof document !== 'undefined')
  document.addEventListener(
    'pointerdown',
    (e) => {
      const on = e.target instanceof Element ? e.target.closest<HTMLElement>('button, a[href], [role="button"], summary') : null
      pressed = on ? { on, at: performance.now() } : null
    },
    true,
  )
/** How long after a press what opens is taken to have been opened by it: a long press opens some, and what It has to say first others. */
const OPENED_BY_MS = 2000
/** What asks for a dialog as it opens: what has the keyboard, or else the control that was just pressed. */
const asking = (): HTMLElement | null => {
  const at = document.activeElement
  if (at instanceof HTMLElement && at !== document.body) return at
  return pressed && performance.now() - pressed.at < OPENED_BY_MS ? pressed.on : null
}
/** The dialogs that are open now, the last opened last. */
export const openDialogs = (): readonly HTMLElement[] => layers
const boxOf = (at: Element | null) => layers.find((box) => box.contains(at))
/** What a dialog that has the keyboard was asked for by, where one has it. */
export const askedFrom = (at: Element | null): HTMLElement | null => askedBy.get(boxOf(at)!) ?? null
/** Has that dialog give the keyboard to something else as it closes, where what asked for it goes first. */
export const givesBackTo = (at: Element | null, next: HTMLElement): void => {
  const box = boxOf(at)
  if (box) askedBy.set(box, next)
}
/** `held` keeps Escape, and Back on a phone, from closing it, for as long as what was asked in it can be called back no more and is not answered. */
export function useDialogKeys(panel: RefObject<HTMLElement | null>, close: () => void, open = true, opener?: RefObject<HTMLElement | null>, held = false) {
  const [before] = useState(asking)
  const closing = useRef(close)
  closing.current = close
  const heldNow = useRef(held)
  heldNow.current = held
  useBack(open, () => closing.current(), held)
  useEffect(() => {
    const box = panel.current
    if (!open || !box) return
    layers.push(box)
    askedBy.set(box, before)
    if (!box.contains(document.activeElement)) box.focus()
    const key = (event: KeyboardEvent) => {
      if (layers.at(-1) !== box || composing(event)) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (!heldNow.current) closing.current()
      } else if (event.key === 'Tab') {
        const all = [...box.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')].filter(
          (element) =>
            element.tabIndex >= 0 &&
            !element.hasAttribute('disabled') &&
            !element.closest('[hidden], [inert]') &&
            getComputedStyle(element).display !== 'none' &&
            getComputedStyle(element).visibility !== 'hidden',
        )
        // Each step is made here, as in a menu (pop.tsx), and none is left to the browser: Safari on a
        // Mac passes over buttons unless it is set otherwise, and would go to a field behind the dialog
        event.preventDefault()
        const at = all.indexOf(document.activeElement as HTMLElement)
        const next = event.shiftKey ? (at <= 0 ? all.length - 1 : at - 1) : at + 1 === all.length ? 0 : at + 1
        const to = all[next] ?? box
        to.focus()
        // As a browser does with a field that Tab comes to
        if (to instanceof HTMLInputElement) to.select()
      }
    }
    document.addEventListener('keydown', key, true)
    const deaf = hearLeft(() => closing.current())
    return () => {
      deaf()
      const top = layers.at(-1) === box
      layers.splice(layers.indexOf(box), 1)
      const previous = opener?.current ?? askedBy.get(box)
      askedBy.delete(box)
      document.removeEventListener('keydown', key, true)
      const beneath = layers.at(-1)
      // A pointer may have opened this from outside the dialog beneath it. That control
      // cannot receive the keyboard while the underlying dialog still owns it.
      const target = beneath && (!previous || !beneath.contains(previous)) ? beneath : previous
      if (top && target?.isConnected && (box.contains(document.activeElement) || document.activeElement === document.body)) target.focus()
    }
  }, [panel, open, opener, before])
}
