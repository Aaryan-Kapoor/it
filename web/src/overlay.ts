import type { RefObject } from 'react'
import { useEffect, useRef, useState } from 'react'
import { composing } from './keys'
import { hearLeft } from './lib'

// Only the last opened dialog takes keys. Capture keeps Escape from reaching the page below. A dialog
// closes as another address is gone to, by the browser's own way back or by an agent that brings a
// page up: left open, it would lie over what was gone to, or be out of sight and still count as open
const layers: HTMLElement[] = []
/** What had the keyboard as each open dialog opened, which is what asked for it and is given it back. */
const askedBy = new Map<HTMLElement, HTMLElement | null>()
const boxOf = (at: Element | null) => layers.find((box) => box.contains(at))
/** What a dialog that has the keyboard was asked for by, where one has it. */
export const askedFrom = (at: Element | null): HTMLElement | null => askedBy.get(boxOf(at)!) ?? null
/** Has that dialog give the keyboard to something else as it closes, where what asked for it goes first. */
export const givesBackTo = (at: Element | null, next: HTMLElement): void => {
  const box = boxOf(at)
  if (box) askedBy.set(box, next)
}
/** `held` keeps Escape from closing it, for as long as what was asked in it can be called back no more and is not answered. */
export function useDialogKeys(panel: RefObject<HTMLElement | null>, close: () => void, open = true, opener?: RefObject<HTMLElement | null>, held = false) {
  const [before] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null))
  const closing = useRef(close)
  closing.current = close
  const heldNow = useRef(held)
  heldNow.current = held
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
        const first = all[0]
        const last = all.at(-1)
        const at = document.activeElement
        if (!first || !last || !all.includes(at as HTMLElement) || (event.shiftKey && at === first) || (!event.shiftKey && at === last)) {
          event.preventDefault()
          ;(event.shiftKey ? (last ?? box) : (first ?? box)).focus()
        }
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
