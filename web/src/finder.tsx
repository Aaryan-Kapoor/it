// Finding a page by its name, from anywhere on the site, with the keyboard. A workspace is found as
// any page is, and opens as itself.
import { NOUN } from '@it/protocol'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { IconX } from './brand'
import { opensApart } from './go'
import { type Findable, found as finds, nearness } from './grid-data'
import { composing } from './keys'
import { ago, navigate, useNow } from './lib'
import { useDialogKeys } from './overlay'
import { theirs } from './theirs'

/** What the finder is called, wherever it is opened from. The search over the grid is another field, and goes by another name. */
export const FIND_PAGE = `Find a ${NOUN.one}`
/** As many results as are listed: past these a person types on sooner than they look further. That there are more is said under them. */
const LISTED_MOST = 50

const NONE_YET: Findable[] = []
/** `pages` is nothing until It has said which there are: the field is there to be typed in meanwhile, and says so. */
export function Finder({ pages: known, onClose }: { pages: Findable[] | undefined; onClose: () => void }) {
  const pages = known ?? NONE_YET
  const [typed, setTyped] = useState('')
  /** The result that is chosen, by its page, and where it is: that place is the choice until a page is chosen, and where the one that was has gone. */
  const [choice, choose] = useState<{ id: string | null; at: number }>({ id: null, at: 0 })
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
  // The results are in order as the words are typed: one whose whole name or id they are, then those
  // whose name begins with them, then the others, the newest first among each. They keep their places
  // from then on, as the cards on Pages do: an agent that says something moves none of them under the
  // choice or the pointer, and a page that is new meanwhile comes last
  const held = useRef<{ typed: string; order: string[] }>({ typed, order: [] })
  if (held.current.typed !== typed) held.current = { typed, order: [] }
  const all = useMemo(() => {
    const places = new Map(held.current.order.map((id, i) => [id, i]))
    const place = (p: Findable) => places.get(p.id) ?? places.size
    const near = (p: Findable) => nearness({ id: p.slug, title: p.title }, typed)
    const all = pages.filter((p) => finds({ ...p, id: p.slug }, typed)).sort((a, b) => place(a) - place(b) || near(a) - near(b) || b.updatedAt - a.updatedAt)
    held.current.order = all.map((p) => p.id)
    return all
  }, [pages, typed])
  const found = all.slice(0, LISTED_MOST)
  const more = all.length > found.length ? `The first ${found.length} of ${all.length} ${NOUN.many}. Type${typed.trim() ? ' more' : ''} to narrow them.` : ''
  // Named beside the app only where there are more than one, as on a card: it is what tells two pages of one name apart
  const machines = useMemo(() => new Set(pages.map((p) => p.machine).filter(Boolean)).size, [pages])
  useEffect(() => {
    const t = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(t)
  }, [])
  const is = found.findIndex((p) => p.id === choice.id)
  const active = is >= 0 ? is : Math.min(choice.at, Math.max(0, found.length - 1))
  const setAt = (at: number) => choose({ id: found[at]?.id ?? null, at })
  // With no pages at all there is nothing a search could have missed, and none is answered
  const nothing = !known
    ? `Your ${NOUN.many} are on their way…`
    : pages.length === 0
      ? `No ${NOUN.many} yet`
      : `No ${NOUN.many} match “${theirs(typed.trim())}”`
  const open = (p: Findable | undefined) => {
    if (!p) return
    onClose()
    navigate(p.href)
  }
  /** Opens a result in a tab of its own, as a card pressed so does, with the finder and its keys as they were. */
  const openApart = (p: Findable) => {
    window.open(p.href, '_blank')
    field.current?.focus()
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
              choose({ id: null, at: 0 })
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
        {/* That nothing matches is said aloud too, and that more do than are listed. Kept here empty otherwise: what is put in place with its words already in it is not always said */}
        <span className="sr-only" role="status">
          {found.length === 0 ? nothing : more}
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
              onClick={(e) => (opensApart(e) ? openApart(p) : open(p))}
              onAuxClick={(e) => e.button === 1 && openApart(p)}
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
        <div className="finder-footer" data-more={more ? '' : undefined}>
          <span className="finder-keys">
            <span>
              <span className="kbd">↑</span>
              <span className="kbd">↓</span> navigate
            </span>
            <span>
              <span className="kbd">↵</span> open
            </span>
            <span>
              <span className="kbd">esc</span> close
            </span>
          </span>
          {more && (
            <span className="finder-more" aria-hidden="true">
              {more}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
