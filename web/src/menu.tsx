// A small menu by what opened it, or at the pointer: a few rows, each one thing to choose, large
// enough to choose comfortably. The arrows move in it, Enter chooses, and Escape closes it, which
// gives the keyboard back to whoever opened it.
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef } from 'react'
import { Glyph } from './glyphs'

export interface MenuRow {
  label: string
  run: () => void
  /** Whether this is the one that is chosen now, of rows that are a choice among themselves. */
  chosen?: boolean
}

/** Where a menu opens: with its corner at a point, its right corner where `right` says so. */
export interface MenuAt {
  x: number
  y: number
  right?: boolean
}

export function Menu({ at, rows, onClose, label }: { at: MenuAt; rows: MenuRow[]; onClose: () => void; label: string }) {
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
    const away = (e: Event) => box.current && !box.current.contains(e.target as Node) && onClose()
    document.addEventListener('pointerdown', away, true)
    window.addEventListener('blur', onClose)
    return () => {
      document.removeEventListener('pointerdown', away, true)
      window.removeEventListener('blur', onClose)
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
      onClose()
    }
  }
  return (
    <div className="menu-pop" role="menu" aria-label={label} ref={box} onKeyDown={keys}>
      {rows.map((r) => {
        const choose = () => {
          onClose()
          r.run()
        }
        return choice ? (
          <button key={r.label} type="button" role="menuitemradio" aria-checked={r.chosen === true} onClick={choose}>
            <span>{r.label}</span>
            {r.chosen && <Glyph name="check" size={15} />}
          </button>
        ) : (
          <button key={r.label} type="button" role="menuitem" onClick={choose}>
            {r.label}
          </button>
        )
      })}
    </div>
  )
}
