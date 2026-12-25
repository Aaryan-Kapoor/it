// What a control of the composer opens: on a desk a menu 8 pixels above the control that opened
// it, on its left edge, or under it where there is no room above or where it is asked to be; on a
// phone a sheet from the foot of the screen, with a handle. Its rows are large enough to choose
// comfortably, and it has no heading: it says in words only what is in the way. The arrows move
// among its rows, Enter chooses, and Escape closes it and gives the keyboard back to whoever
// opened it. Tab goes round what is in it. A press anywhere else closes it, and on a desk so does a
// scroll that takes its control away. On a phone a sheet takes the keyboard's place: nothing in it
// asks for the keyboard as it opens, a field in it that is being typed in gives it the whole
// height, and the window's change of size when a keyboard comes or goes closes nothing.
import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useBack } from './back'
import { keyboardOver } from './edges'
import { Glyph, type GlyphName } from './glyphs'
import { composing } from './keys'
import { noteMenu } from './menu'

const phoneQuery = '(max-width: 720px)'
const fits = (query: string): boolean => typeof matchMedia === 'function' && matchMedia(query).matches
/** Whether the window is a phone's now. */
export const isPhone = (): boolean => fits(phoneQuery)
/** Whether the window is as a rule of the stylesheet asks, kept as the window changes. */
export function useFits(query: string): boolean {
  return useSyncExternalStore(
    (fn) => {
      if (typeof matchMedia !== 'function') return () => {}
      const q = matchMedia(query)
      q.addEventListener?.('change', fn)
      return () => q.removeEventListener?.('change', fn)
    },
    () => fits(query),
  )
}
/** Whether the window is a phone's, where a menu is a sheet, kept as the window changes. */
export const usePhone = (): boolean => useFits(phoneQuery)

/** When a menu was last closed by a press outside it, so that the same press closes nothing else. */
let shutAt = 0
/** Whether a press that is being handled now has just closed a menu. */
export const pressClosedMenu = (): boolean => performance.now() - shutAt < 400

/** How far down a sheet is drawn for it to close as the finger lets go of it. */
const DRAG_SHUTS = 36
/** The room kept between a menu and the edge of the window, and between a menu and its control. */
const EDGE = 8

/**
 * The handle at the top of a sheet, which is what holds it: the sheet goes down with the finger that
 * draws it, and closes as the finger lets go of it far enough down. Brought back up first, it stays.
 */
export function SheetHandle({ onClose }: { onClose: () => void }) {
  const drawn = useRef<{ from: number; down: number; sheet: HTMLElement } | null>(null)
  /** Lets go of the sheet, which goes back up where it stays. Answers whether it was drawn far enough to close. */
  const letGo = (): boolean => {
    const d = drawn.current
    drawn.current = null
    if (!d) return false
    d.sheet.style.transition = 'translate 0.2s var(--ease-out)'
    d.sheet.style.translate = ''
    return d.down > DRAG_SHUTS
  }
  return (
    <div
      className="pop-handle"
      onPointerDown={(e) => {
        const sheet = e.currentTarget.parentElement
        if (!sheet) return
        drawn.current = { from: e.clientY, down: 0, sheet }
        sheet.style.transition = 'none'
        e.currentTarget.setPointerCapture?.(e.pointerId)
      }}
      onPointerMove={(e) => {
        const d = drawn.current
        if (!d) return
        d.down = Math.max(0, e.clientY - d.from)
        d.sheet.style.translate = `0 ${d.down}px`
      }}
      onPointerUp={() => letGo() && onClose()}
      onPointerCancel={letGo}
    />
  )
}

export interface PopProps {
  /** The control that opened it, which it is placed by, and which gets the keyboard back. */
  anchor: HTMLElement | null
  /** Placed under its control on a desk, where it is wanted there. */
  below?: boolean
  /** Placed by its control's right edge. */
  right?: boolean
  label: string
  /** The id of what it says of itself, which a reader of the screen hears with its name. */
  describedBy?: string
  /** Whether it holds more than rows to choose, as a field to type in: a menu holds rows alone, and to a screen reader this is a dialog with its rows as one choice in it. */
  dialog?: boolean
  className?: string
  /** Told when it closes, and whether the keyboard should go back to where it came from. */
  onClose: (refocus: boolean) => void
  /** Hears a key pressed in it before it does, and may take it. */
  onKey?: (e: KeyboardEvent) => void
  children: ReactNode
}

/** The field a menu has to type in, which a switch in it is not, though that is an input as well. */
const FIELD = 'input:not([type="checkbox"])'
/** The rows of a menu that can be chosen, in their order. */
const rowsOf = (el: HTMLElement | null): HTMLElement[] => [...(el?.querySelectorAll<HTMLElement>('[data-row]:not([aria-disabled="true"])') ?? [])]
const focusable = (el: HTMLElement | null): HTMLElement[] =>
  [...(el?.querySelectorAll<HTMLElement>('button:not([disabled]):not([aria-disabled="true"]), input:not([disabled]), [tabindex="0"]') ?? [])].filter(
    (x) => x.tabIndex !== -1 || x.tagName === 'INPUT',
  )

/** Whether what is in `el`'s place moves as `box` scrolls. The composer lies over the grid it is in, which scrolls under it and moves none of its controls. */
function carries(box: Node, el: HTMLElement): boolean {
  let at: Element | null = el
  while (at && at !== box) {
    const { position } = getComputedStyle(at)
    if (position === 'fixed') return false
    at = position === 'absolute' ? (at as HTMLElement).offsetParent : at.parentElement
  }
  return at === box || box === document
}

/** The id of the one that is open, by which the composer, whose own it is to a screen reader, names it: it is drawn outside the composer. */
export const POP_ID = 'pop-open'

export function Pop({ anchor, below, right, label, describedBy, dialog, className = '', onClose, onKey, children }: PopProps) {
  const phone = usePhone()
  const box = useRef<HTMLDivElement>(null)
  /** Whether a field of a sheet is being typed in, which gives the sheet the whole height. */
  const [typing, setTyping] = useState(false)
  const close = useRef(onClose)
  close.current = onClose

  // On a desk and a tablet, placed before it is drawn, and again whenever what is in it changes its
  // size, or a keyboard comes over the window or goes, which moves its control and not the window
  useLayoutEffect(() => {
    const m = box.current
    if (!m || phone || !anchor) return
    /** Where its control was as it was placed last. */
    let at: DOMRect
    const place = () => {
      const r = anchor.getBoundingClientRect()
      at = r
      const foot = innerHeight - keyboardOver() - EDGE
      const w = m.offsetWidth
      const h = m.offsetHeight
      // Just above its control, or under it where it is asked to be or there is no room above
      let top = below ? r.bottom + 6 : r.top - h - EDGE
      if (top < EDGE || top + h > foot) top = below ? r.top - h - EDGE : Math.min(r.bottom + 6, foot - h)
      m.style.left = `${Math.max(EDGE, Math.min(innerWidth - w - EDGE, right ? r.right - w : r.left))}px`
      m.style.top = `${Math.max(EDGE, top)}px`
    }
    place()
    // What holds its control was scrolled, and took it away: it closes, as a menu left behind would
    // hang over something else. A box that clips what is in it is scrolled by the browser and by
    // nobody, as the pill's glass is while it grows into the composer: the menu goes with its control
    const scrolled = (e: Event) => {
      if (!carries(e.target as Node, anchor)) return
      if (e.target instanceof Element && getComputedStyle(e.target).overflowY === 'hidden') return place()
      const r = anchor.getBoundingClientRect()
      if (r.top !== at.top || r.left !== at.left) close.current(false)
    }
    document.addEventListener('scroll', scrolled, true)
    window.addEventListener('resize', place)
    // Heard after what lifts the composer over the keyboard has heard it (edges.ts), which is there from the site's start
    const view = window.visualViewport
    view?.addEventListener('resize', place)
    view?.addEventListener('scroll', place)
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    watch?.observe(m)
    return () => {
      watch?.disconnect()
      document.removeEventListener('scroll', scrolled, true)
      window.removeEventListener('resize', place)
      view?.removeEventListener('resize', place)
      view?.removeEventListener('scroll', place)
    }
  }, [anchor, below, right, phone])

  // On a phone the composer rides over the sheet, so the sheet says how tall it is
  useLayoutEffect(() => {
    const m = box.current
    if (!m || !phone) return
    const root = document.documentElement
    const tell = () => root.style.setProperty('--sheet-h', `${m.offsetHeight}px`)
    tell()
    root.dataset.sheet = typing ? 'typing' : 'open'
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(tell)
    watch?.observe(m)
    return () => {
      watch?.disconnect()
      root.style.removeProperty('--sheet-h')
      delete root.dataset.sheet
    }
  }, [phone, typing])

  // The keys go to its field where it has one, or to what is chosen now. On a phone nothing asks for the keyboard
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as it opens
  useLayoutEffect(() => {
    const m = box.current
    if (!m) return
    const to = phone
      ? m
      : (m.querySelector<HTMLElement>(FIELD) ??
        m.querySelector<HTMLElement>('[data-row][aria-checked="true"]:not([aria-disabled="true"])') ??
        rowsOf(m)[0] ??
        m)
    to.focus({ preventScroll: true })
  }, [])

  // A press anywhere but in it or on its control closes it. A sheet has its own ground, which takes that press
  useEffect(() => {
    if (phone) return
    const away = (e: Event) => {
      const t = e.target as Node
      if (box.current?.contains(t) || anchor?.contains(t)) return
      shutAt = performance.now()
      close.current(false)
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [phone, anchor])

  // On a phone Back closes it, as Escape does
  useBack(true, () => onClose(true))

  // It closes before the finder opens over it, as every menu does
  useEffect(() => noteMenu(() => close.current(true)), [])

  const keys = (e: KeyboardEvent) => {
    if (composing(e)) return
    const m = box.current
    onKey?.(e)
    if (e.defaultPrevented) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      return onClose(true)
    }
    if (e.key === 'Tab') {
      // The keys stay in it until it closes
      const all = focusable(m)
      const at = all.indexOf(document.activeElement as HTMLElement)
      const to = all[(at + (e.shiftKey ? all.length - 1 : 1)) % all.length]
      e.preventDefault()
      to?.focus()
      return
    }
    if (e.defaultPrevented || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    const inField = (e.target as HTMLElement).matches(FIELD)
    if (inField && (e.key === 'Home' || e.key === 'End')) return
    const all = rowsOf(m)
    if (!all.length) return
    e.preventDefault()
    const at = all.indexOf(document.activeElement as HTMLElement)
    const to =
      e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : at < 0 ? (e.key === 'ArrowDown' ? 0 : all.length - 1) : at + (e.key === 'ArrowDown' ? 1 : -1)
    // Up from the first row is the field again, where there is one
    if (to < 0 || to >= all.length) return void (to < 0 ? (m?.querySelector<HTMLElement>(FIELD) ?? all[all.length - 1])?.focus() : all[0]?.focus())
    all[to]?.focus()
  }

  return createPortal(
    <>
      {phone && (
        <div
          className="pop-ground"
          aria-hidden="true"
          onClick={() => {
            shutAt = performance.now()
            onClose(true)
          }}
        />
      )}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: it is a menu or a dialog, whose keys are its own */}
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: each of the two takes a name */}
      <div
        ref={box}
        className={`pop ${phone ? 'pop--sheet' : ''} ${className}`}
        id={POP_ID}
        role={dialog ? 'dialog' : 'menu'}
        aria-label={label}
        aria-describedby={describedBy}
        tabIndex={-1}
        data-typing={typing ? '' : undefined}
        onKeyDown={keys}
        onFocus={(e) => phone && setTyping((e.target as HTMLElement).matches(FIELD))}
        onBlur={(e) => phone && (e.target as HTMLElement).matches(FIELD) && setTyping(false)}
      >
        {phone && <SheetHandle onClose={() => onClose(true)} />}
        {children}
      </div>
    </>,
    document.body,
  )
}

/** One row of a menu: a thing to choose. */
export interface PopRow {
  key: string
  label: string
  /** Whether it is the one chosen now, among rows that are a choice among themselves. */
  chosen?: boolean
  /** What is true of it, at its edge: `offline`, `locked`, `no Codex`. */
  state?: string | null
  /** Whether it cannot be chosen, and is dim. */
  off?: boolean
  /** Said in red: it never asks. */
  danger?: boolean
  /** Drawn in the monospaced face, as a path is. */
  mono?: boolean
  /** A line picture before its name, where the menu's rows have one each: its check is then at the row's end. */
  glyph?: GlyphName
  run: () => void
}

/** The rows of a menu, each with its check where they are a choice among themselves. */
export function PopRows({ rows, inDialog }: { rows: readonly PopRow[]; inDialog?: boolean }) {
  const choice = rows.some((r) => r.chosen !== undefined)
  return (
    <>
      {rows.map((r) => {
        const inner = (
          <>
            {/* A name too long for the row is cut short, and is whole in its title. A path is cut from its left, and reads its own way inside that */}
            <span className={`pop-name${r.mono ? ' pop-mono' : ''}`} dir={r.mono ? undefined : 'auto'} title={r.label}>
              {r.mono ? <bdi>{r.label}</bdi> : r.label}
            </span>
            {r.state && <small>{r.state}</small>}
          </>
        )
        const common = {
          type: 'button' as const,
          className: 'pop-row',
          'data-row': '',
          'aria-disabled': r.off ? true : undefined,
          'data-danger': r.danger ? '' : undefined,
          onClick: () => !r.off && r.run(),
        }
        const tick = (
          <span key="tick" className="pop-tick">
            {r.chosen && <Glyph name="check" size={16} />}
          </span>
        )
        return choice ? (
          // biome-ignore lint/a11y/useAriaPropsSupportedByRole: each of the two roles says whether it is chosen
          <button key={r.key} {...common} role={inDialog ? 'radio' : 'menuitemradio'} aria-checked={r.chosen === true}>
            {r.glyph ? <Glyph name={r.glyph} size={16} className="pop-glyph" /> : tick}
            {inner}
            {r.glyph && tick}
          </button>
        ) : (
          <button key={r.key} {...common} role="menuitem">
            {r.glyph && <Glyph name={r.glyph} size={16} className="pop-glyph" />}
            {inner}
          </button>
        )
      })}
    </>
  )
}
