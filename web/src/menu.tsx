// A small menu by what opened it, or at the pointer: a few rows, each one thing to choose, large
// enough to choose comfortably. The arrows move in it, Enter chooses, and Escape closes it, which
// gives the keyboard back to whoever opened it. It stays where it opened, and so closes when the
// person scrolls what is under it, as a system's own menus do, rather than come to lie over
// something else. A browser also scrolls by itself, to hold its place as another card comes into
// the grid: nobody asked for that, and it closes nothing.
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef } from 'react'
import { Glyph } from './glyphs'

export interface MenuRow {
  label: string
  run: () => void
  /** Whether this is the one that is chosen now, of rows that are a choice among themselves. */
  chosen?: boolean
  /** Whether what it does cannot be undone, which it says in red. */
  danger?: boolean
}

/** Where a menu opens: with its corner at a point, its right corner where `right` says so. */
export interface MenuAt {
  x: number
  y: number
  right?: boolean
}

/** How long after a wheel or a finger moved a scroll is still that one's. */
const HAND_MS = 1000

/**
 * `onClose` is told whether a row was chosen: closed with nothing chosen, the keyboard goes back
 * to whoever opened the menu, and after a choice it goes where what was chosen puts it.
 */
export function Menu({ at, rows, onClose, label }: { at: MenuAt; rows: MenuRow[]; onClose: (chose: boolean) => void; label: string }) {
  const box = useRef<HTMLDivElement>(null)
  const choice = rows.some((r) => r.chosen !== undefined)
  // Kept inside the window, measured before it is drawn
  useLayoutEffect(() => {
    const m = box.current
    if (!m) return
    const w = m.offsetWidth
    const h = m.offsetHeight
    m.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, at.right ? at.x - w : at.x))}px`
    m.style.top = `${Math.max(8, Math.min(innerHeight - h - 8, at.y))}px`
    ;(m.querySelector<HTMLElement>('[aria-checked="true"]') ?? m.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true })
  }, [at])
  useEffect(() => {
    const away = (e: Event) => box.current && !box.current.contains(e.target as Node) && onClose(false)
    const left = () => onClose(false)
    document.addEventListener('pointerdown', away, true)
    window.addEventListener('blur', left)
    let byHand = Number.NEGATIVE_INFINITY
    const hand = () => {
      byHand = performance.now()
    }
    const scrolled = () => performance.now() - byHand < HAND_MS && onClose(false)
    document.addEventListener('wheel', hand, { capture: true, passive: true })
    document.addEventListener('touchmove', hand, { capture: true, passive: true })
    document.addEventListener('scroll', scrolled, true)
    return () => {
      document.removeEventListener('pointerdown', away, true)
      window.removeEventListener('blur', left)
      document.removeEventListener('wheel', hand, true)
      document.removeEventListener('touchmove', hand, true)
      document.removeEventListener('scroll', scrolled, true)
    }
  }, [onClose])
  const keys = (e: KeyboardEvent) => {
    const all = [...(box.current?.querySelectorAll<HTMLElement>('button') ?? [])]
    const n = all.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      all[(n + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus()
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      all[e.key === 'Home' ? 0 : all.length - 1]?.focus()
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault()
      e.stopPropagation()
      onClose(false)
    }
  }
  return (
    <div className="menu-pop" role="menu" aria-label={label} ref={box} onKeyDown={keys}>
      {rows.map((r) => {
        const choose = () => {
          onClose(true)
          r.run()
        }
        return choice ? (
          <button key={r.label} type="button" role="menuitemradio" aria-checked={r.chosen === true} onClick={choose}>
            <span>{r.label}</span>
            {r.chosen && <Glyph name="check" size={15} />}
          </button>
        ) : (
          <button key={r.label} type="button" role="menuitem" data-danger={r.danger ? '' : undefined} onClick={choose}>
            {r.label}
          </button>
        )
      })}
    </div>
  )
}
