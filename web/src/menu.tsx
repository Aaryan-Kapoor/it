// A small menu by what opened it, or at the pointer: a few rows, each one thing to choose, large
// enough to choose comfortably. The arrows move in it, Enter chooses, and Escape closes it, which
// gives the keyboard back to whoever opened it. It stays where it opened, and so closes when the
// person scrolls what is under it, as a system's own menus do, rather than come to lie over
// something else. A browser also scrolls by itself, to hold its place as another card comes into
// the grid: nobody asked for that, and it closes nothing. How it takes the keyboard and how it closes
// are every menu's of the site, wherever it is drawn (`useMenu`).
import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useBack } from './back'
import { Glyph } from './glyphs'
import { hearFrame } from './keyboard'
import { composing } from './keys'
import { hearLeft } from './lib'
import { openDialogs } from './overlay'

/** How long after a finger is lifted the click that its tap makes may still come. */
const CLICK_COMES_MS = 400
/** Takes what the browser makes of the tap that has just begun, so that nothing under the finger hears of it. One that scrolls makes nothing. */
function takeTap(): void {
  let over: ReturnType<typeof setTimeout> | undefined
  const take = (e: Event) => {
    e.preventDefault()
    e.stopPropagation()
    if (e.type === 'click') done()
  }
  const lifted = () => {
    over = setTimeout(done, CLICK_COMES_MS)
  }
  const heard = [
    ['mousedown', take],
    ['click', take],
    ['pointerup', lifted],
    ['pointercancel', done],
    ['pointerdown', done],
  ] as const
  function done() {
    clearTimeout(over)
    for (const [what, then] of heard) document.removeEventListener(what, then, true)
  }
  for (const [what, then] of heard) document.addEventListener(what, then, true)
}

/**
 * What the person opened over the screen, and may turn from without closing, as a menu and the
 * notifications are, closes the same way wherever it is, while it is `open`: on a press anywhere but
 * in what is `its` own; on a press in the page under it, which the page's frame has for itself, so
 * that all the site can tell is that the frame has taken the keyboard (keyboard.ts); as another address is
 * gone to, where it would be left open out of sight, and be there still on coming back; and on a
 * phone with Back, which then goes nowhere (back.ts). The tap of a finger that closes it does that and
 * no more, as beside the tray and the composer: nearly all there is to tap beside a menu on a phone
 * is a card, which would open. A dialog that came up over it since, as the question before a page is
 * deleted does, is what the finger is for, and its tap does what a mouse's click does.
 */
export function useAway(open: boolean, its: (at: Element) => boolean, away: () => void): void {
  const now = useRef({ its, away })
  now.current = { its, away }
  useBack(open, away)
  useEffect(() => {
    if (!open) return
    const there = new Set(openDialogs())
    const pressed = (e: PointerEvent) => {
      if (e.target instanceof Element && now.current.its(e.target)) return
      if (e.pointerType === 'touch' && openDialogs().every((box) => there.has(box))) takeTap()
      now.current.away()
    }
    document.addEventListener('pointerdown', pressed, true)
    const unhear = hearFrame(() => now.current.away())
    const deaf = hearLeft(() => now.current.away())
    return () => {
      document.removeEventListener('pointerdown', pressed, true)
      unhear()
      deaf()
    }
  }, [open])
}

/** What closes each menu that is open. */
const opened = new Set<() => void>()
/** Counts a menu among those that are open, by what closes it and gives the keyboard back. Answers what takes it out again. */
export function noteMenu(shut: () => void): () => void {
  opened.add(shut)
  return () => void opened.delete(shut)
}
/** Closes the menus that are open, for the finder, which opens over the whole site: left open, one would lie under it and be in the way of its Escape. */
export function closeMenus(): void {
  for (const shut of [...opened]) shut()
}

/** The button beside a menu that says it has it open. */
const beside = (menu: HTMLElement | null): HTMLElement | null =>
  menu?.parentElement?.querySelector<HTMLElement>('[aria-haspopup="menu"][aria-expanded="true"]') ?? null

/**
 * How a menu of the site takes the keyboard and gives it back. As it opens, the keyboard goes to the
 * row that is chosen, or to its first. The arrows move among its rows, round from the last to the
 * first, and Home and End go to the first and the last. Escape and Tab close it, and so does what
 * closes anything of the kind (`useAway`). What is returned closes it and gives the keyboard back to
 * its `opener`, which is the button beside it unless said otherwise, where the keyboard was in the
 * menu or nowhere: at once, so that what a row opens gives it back there in its turn.
 */
export function useMenu(
  menu: RefObject<HTMLElement | null>,
  open: boolean,
  close: () => void,
  opener: (menu: HTMLElement | null) => HTMLElement | null = beside,
): () => void {
  const now = useRef({ close, opener })
  now.current = { close, opener }
  const shut = useCallback(() => {
    const at = document.activeElement
    if (!at || at === document.body || menu.current?.contains(at)) now.current.opener(menu.current)?.focus({ preventScroll: true })
    now.current.close()
  }, [menu])
  useAway(open, (at) => Boolean(menu.current?.contains(at) || opener(menu.current)?.contains(at)), shut)
  useEffect(() => {
    if (!open) return
    const rows = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? [])]
    const first = rows()
    ;(first.find((r) => r.getAttribute('aria-checked') === 'true') ?? first[0])?.focus({ preventScroll: true })
    const key = (e: KeyboardEvent) => {
      if (composing(e)) return
      const at = document.activeElement
      // Escape closes it from wherever the keyboard is. The other keys are a menu's only while nothing else has them
      const has = !at || at === document.body || menu.current?.contains(at) || at === now.current.opener(menu.current)
      if (e.key === 'Escape' || (e.key === 'Tab' && has)) {
        e.preventDefault()
        e.stopImmediatePropagation()
        return shut()
      }
      const all = rows()
      if (!has || !all.length || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
      e.preventDefault()
      const n = all.indexOf(at as HTMLElement)
      const to = e.key === 'Home' ? 0 : e.key === 'End' ? -1 : e.key === 'ArrowDown' ? (n + 1) % all.length : Math.max(n, 0) - 1
      all.at(to)?.focus()
    }
    document.addEventListener('keydown', key, true)
    const gone = noteMenu(shut)
    return () => {
      document.removeEventListener('keydown', key, true)
      gone()
    }
  }, [open, menu, shut])
  return shut
}

export interface MenuRow {
  label: string
  run: () => void
  /** Whether this is the one that is chosen now, of rows that are a choice among themselves. */
  chosen?: boolean
  /** Whether what it does cannot be undone, which it says in red. */
  danger?: boolean
}

/** What is said of a row of a menu at its right end, before its tick: that a screen is asleep, or what a machine lacks. */
export const RowSaid = ({ children }: { children: ReactNode }) => <small className="menu-said">{children}</small>

/** The tick at the right end of a row that is one of a choice, whose place is kept where it is not the one chosen, so that what is said before it stands in one line. */
export const RowTick = ({ on }: { on: boolean }) => <span className="menu-tick">{on && <Glyph name="check" size={16} />}</span>

/** Where a menu opens: with its corner at a point, its right corner where `right` says so. */
export interface MenuAt {
  x: number
  y: number
  right?: boolean
}

/** How long after a wheel or a finger moved a scroll is still that one's. */
const HAND_MS = 1000

/** Closed, it gives the keyboard back to its `opener`, from where what was chosen may take it elsewhere. */
export function Menu({
  at,
  rows,
  onClose,
  label,
  opener,
}: {
  at: MenuAt
  rows: MenuRow[]
  onClose: () => void
  label: string
  opener: () => HTMLElement | null
}) {
  const box = useRef<HTMLDivElement>(null)
  const choice = rows.some((r) => r.chosen !== undefined)
  const shut = useMenu(box, true, onClose, opener)
  // Kept inside the window, measured before it is drawn, and again as the window's height changes, as
  // it does where a keyboard goes as the menu opens. Another width lays what is under it out anew, as
  // turning a phone does: it closes, as on a scroll
  useLayoutEffect(() => {
    const m = box.current
    if (!m) return
    const place = () => {
      const w = m.offsetWidth
      const h = m.offsetHeight
      m.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, at.right ? at.x - w : at.x))}px`
      m.style.top = `${Math.max(8, Math.min(innerHeight - h - 8, at.y))}px`
    }
    place()
    const wide = innerWidth
    const resized = () => (innerWidth === wide ? place() : shut())
    window.addEventListener('resize', resized)
    return () => window.removeEventListener('resize', resized)
  }, [at, shut])
  useEffect(() => {
    window.addEventListener('blur', shut)
    let byHand = Number.NEGATIVE_INFINITY
    const hand = () => {
      byHand = performance.now()
    }
    const scrolled = () => performance.now() - byHand < HAND_MS && shut()
    document.addEventListener('wheel', hand, { capture: true, passive: true })
    document.addEventListener('touchmove', hand, { capture: true, passive: true })
    document.addEventListener('scroll', scrolled, true)
    return () => {
      window.removeEventListener('blur', shut)
      document.removeEventListener('wheel', hand, true)
      document.removeEventListener('touchmove', hand, true)
      document.removeEventListener('scroll', scrolled, true)
    }
  }, [shut])
  return (
    <div className="menu-pop" role="menu" aria-label={label} ref={box}>
      {rows.map((r) => {
        const choose = () => {
          shut()
          r.run()
        }
        return choice ? (
          <button key={r.label} type="button" role="menuitemradio" aria-checked={r.chosen === true} onClick={choose}>
            <span>{r.label}</span>
            <RowTick on={r.chosen === true} />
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
