// Finding a page by its name, from anywhere on the site, with the keyboard. A workspace is found as
// any page is, and opens as itself.
import { NOUN } from '@it/protocol'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { IconX } from './brand'
import { type Findable, found as finds } from './grid-data'
import { composing } from './keys'
import { ago, navigate, useNow } from './lib'
import { useDialogKeys } from './overlay'
import { theirs } from './theirs'

/** What the finder is called, wherever it is opened from. The search over the grid is another field, and goes by another name. */
export const FIND_PAGE = `Find a ${NOUN.one}`

export function Finder({ pages, onClose }: { pages: Findable[]; onClose: () => void }) {
  const [typed, setTyped] = useState('')
  const [at, setAt] = useState(0)
  const [shown, setShown] = useState(false)
  const now = useNow()
  const list = useRef<HTMLDivElement>(null)
  // The keyboard stays in the field while the arrows choose a result, so which result is chosen
  // is the field's to say, to whoever cannot see the list: it names the list as its own, and the
  // chosen result in it, by these
  const id = useId()
  const named = (p: Findable) => `${id}-${p.id}`
  const field = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  useDialogKeys(panel, onClose)
  const found = useMemo(() => {
    const all = [...pages].sort((a, b) => b.updatedAt - a.updatedAt)
    return all.filter((p) => finds({ ...p, id: p.slug }, typed)).slice(0, 50)
  }, [pages, typed])
  // Named beside the app only where there are more than one, as on a card: it is what tells two pages of one name apart
  const machines = useMemo(() => new Set(pages.map((p) => p.machine).filter(Boolean)).size, [pages])
  useEffect(() => {
    const t = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(t)
  }, [])
  const active = Math.min(at, Math.max(0, found.length - 1))
  // With no pages at all there is nothing a search could have missed, and none is answered
  const nothing = pages.length === 0 ? `No ${NOUN.many} yet` : `No ${NOUN.many} match “${theirs(typed.trim())}”`
  const open = (p: Findable | undefined) => {
    if (!p) return
    onClose()
    navigate(p.href)
  }
  // Where the pointer was last seen over the list. A browser says that a pointer moved over a result
  // when the list scrolled under one at rest, as the arrows scroll it: only a pointer that moved
  // somewhere chooses what it is over
  const pointer = useRef<string | null>(null)
  const pointed = (e: { clientX: number; clientY: number }, i: number) => {
    const now = `${e.clientX},${e.clientY}`
    const moved = pointer.current !== null && pointer.current !== now
    pointer.current = now
    if (moved && i !== active) setAt(i)
  }
  const move = (to: number) => {
    if (!found.length) return
    const next = (to + found.length) % found.length
    setAt(next)
    list.current?.children[next]?.scrollIntoView?.({ block: 'nearest' })
  }
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes it, wherever the keyboard is
    // biome-ignore lint/a11y/noStaticElementInteractions: the box itself is the dialog
    <div className={`finder-overlay${shown ? ' finder-overlay--visible' : ''}`} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={panel} tabIndex={-1} className="finder-panel" role="dialog" aria-modal="true" aria-label={FIND_PAGE}>
        <div className="finder-input-wrap">
          <input
            ref={field}
            className="finder-input"
            dir="auto"
            // biome-ignore lint/a11y/noAutofocus: opened by the person a moment ago, to type in
            autoFocus
            placeholder={`${FIND_PAGE}…`}
            aria-label={FIND_PAGE}
            role="combobox"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={found[active] ? named(found[active]) : undefined}
            autoComplete="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value)
              setAt(0)
            }}
            onKeyDown={(e) => {
              if (composing(e)) return
              if (e.key === 'ArrowDown') move(active + 1)
              else if (e.key === 'ArrowUp') move(active - 1)
              else if (e.key === 'Enter') open(found[active])
              else return
              e.preventDefault()
            }}
          />
          {/* On a screen that has no keys, where the line that says Escape closes it is not drawn */}
          <button type="button" className="modal-close finder-close" title="Close (esc)" aria-label="Close" onClick={onClose}>
            <IconX />
          </button>
        </div>
        {/* That nothing matches is said aloud too. Kept here empty while something does: what is put in place with its words already in it is not always said */}
        <span className="sr-only" role="status">
          {found.length === 0 ? nothing : ''}
        </span>
        <div className="finder-results" role="listbox" id={`${id}-list`} aria-label={NOUN.Many} ref={list}>
          {found.length === 0 && (
            <div className="finder-empty" aria-hidden="true">
              {nothing}
            </div>
          )}
          {found.map((p, i) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the field takes the keys for the whole list
            <div
              key={p.id}
              id={named(p)}
              className={`finder-result${i === active ? ' finder-result--active' : ''}`}
              role="option"
              tabIndex={-1}
              aria-selected={i === active}
              onMouseMove={(e) => pointed(e, i)}
              onClick={() => open(p)}
            >
              {/* A long name is cut short in the list, and is whole here */}
              <div className="finder-result-title" dir="auto" title={p.title}>
                {p.title}
              </div>
              <div className="finder-result-sub">
                {[p.app, ago(p.updatedAt, now), machines > 1 && p.machine ? theirs(p.machine) : null].filter(Boolean).join(' · ')}
              </div>
            </div>
          ))}
        </div>
        <div className="finder-footer">
          <span>↑↓ navigate</span>
          <span>↵ open</span>
          <span>esc close</span>
        </div>
      </div>
    </div>
  )
}
