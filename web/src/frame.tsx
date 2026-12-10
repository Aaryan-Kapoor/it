// The owner's frame: one thin bar over every view of theirs, and the view under it. The bar holds
// the mark, the four tabs and the search, and nothing else. What an agent makes is found by the
// search, which narrows the grid of pages as it is typed, from whichever tab it is typed on. On a
// phone the tabs are a row under the mark, and the search is a mark that opens the field.
import { newer } from '@it/protocol'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { version } from '../package.json'
import { Mark } from './brand'
import { Glyph } from './glyphs'
import { navigate } from './lib'
import { useUnreachable } from './pages'
import { useSession } from './session'
import './frame.css'

const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '')
/** The keys that put the keyboard in the search, as this system writes them. */
export const FIND_KEY = mac ? '⌘K' : 'Ctrl K'

/** The owner's views that the bar is drawn over. The grid of pages answers at both of its addresses. */
export const FRAMED = ['/', '/pages', '/machines', '/displays', '/settings'] as const
export type Framed = (typeof FRAMED)[number]
export const isFramed = (path: string): path is Framed => (FRAMED as readonly string[]).includes(path)

/** The tabs, in their order, each by its name. The screens are at the address the displays always had. */
export const TABS: readonly { to: Framed; name: string }[] = [
  { to: '/', name: 'Pages' },
  { to: '/machines', name: 'Machines' },
  { to: '/displays', name: 'Screens' },
  { to: '/settings', name: 'Settings' },
]

/** Whether the search was asked for and has not been given the keyboard yet, and who hears that it was. */
let searchAsked = false
const searchHearers = new Set<() => void>()
/**
 * Asks for the keyboard to be put in the bar's search, with what is in it chosen so that typing
 * replaces it: at once where the bar is drawn, or as soon as it is.
 */
export function askForSearch(): void {
  searchAsked = true
  for (const fn of searchHearers) fn()
}

/**
 * The frame. `at` is the view that is open, `query` what is typed into the search, and `notices`
 * what is said over the view, such as a sign-in that is still owed.
 */
export function Frame({
  at,
  query,
  onQuery,
  notices,
  children,
}: {
  at: Framed
  query: string
  onQuery: (q: string) => void
  notices?: ReactNode
  children: ReactNode
}) {
  const { service } = useSession()
  const updated = newer(service?.version, version) ? (service?.version as string) : null
  const unreachable = useUnreachable()
  const here = at === '/pages' ? '/' : at
  const field = useRef<HTMLInputElement>(null)
  /** Whether a phone's search is open: there the field is a mark until it is asked for, and stays open while it holds words. */
  const [open, setOpen] = useState(false)

  // The search is given the keyboard when it is asked for, by its keys, from wherever on the site they were pressed
  useEffect(() => {
    const give = () => {
      if (!searchAsked) return
      searchAsked = false
      setOpen(true)
      const take = () => {
        field.current?.focus()
        field.current?.select()
      }
      // At once where the field is there to take it, so that what is typed next is not lost, and
      // again once the field is drawn open, on a phone
      take()
      requestAnimationFrame(take)
    }
    searchHearers.add(give)
    give()
    return () => {
      searchHearers.delete(give)
    }
  }, [])

  // Escape takes the words of the search away from anywhere under the bar, once nothing that is open has taken the key first:
  // not a menu or a dialog, which close on it, and not a field, which keeps it
  useEffect(() => {
    if (!query) return
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (document.querySelector('[role="dialog"], [role="menu"]') || document.activeElement?.closest('input, textarea, select, [contenteditable="true"]'))
        return
      onQuery('')
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [query, onQuery])

  return (
    <div className="fr" data-at={here === '/' ? 'pages' : here.slice(1)}>
      <header className="fr-bar">
        <a
          className="fr-mark"
          href="/"
          onClick={(e) => {
            e.preventDefault()
            navigate('/')
          }}
        >
          <Mark />
        </a>
        <nav className="fr-tabs" aria-label="It">
          {TABS.map((t) => (
            <a
              key={t.to}
              href={t.to}
              aria-current={here === t.to ? 'page' : undefined}
              onClick={(e) => {
                e.preventDefault()
                navigate(t.to)
              }}
            >
              {t.name}
            </a>
          ))}
        </nav>
        <span className="fr-gap" />
        {/* How things stand is said only when something is wrong: It cannot be reached, or it was updated under this tab */}
        {updated ? (
          <button
            type="button"
            className="fr-state fr-state--act"
            title={`It ${updated} is running. This tab still has the site of It ${version}.`}
            onClick={() => location.reload()}
          >
            It was updated · Reload
          </button>
        ) : (
          unreachable && (
            <span className="fr-state" role="status">
              Offline
            </span>
          )
        )}
        <label className="fr-find" data-open={open || query ? '' : undefined}>
          <Glyph name="search" size={15} className="fr-find-ic" />
          <input
            ref={field}
            type="text"
            placeholder="Search"
            aria-label="Search"
            spellCheck={false}
            autoComplete="off"
            enterKeyHint="search"
            value={query}
            onChange={(e) => {
              onQuery(e.target.value)
              // What is searched is the pages, whichever tab the words are typed on
              if (here !== '/') navigate('/')
            }}
            onBlur={() => setOpen(false)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return
              // The first Escape takes the words away, and the next leaves the field
              e.preventDefault()
              e.stopPropagation()
              if (query) onQuery('')
              else e.currentTarget.blur()
            }}
          />
          <kbd>{FIND_KEY}</kbd>
        </label>
        <button
          type="button"
          className="fr-find-open"
          aria-label="Search"
          onClick={() => {
            setOpen(true)
            requestAnimationFrame(() => field.current?.focus())
          }}
        >
          <Glyph name="search" size={18} />
        </button>
      </header>
      {notices}
      <div className="fr-view">{children}</div>
    </div>
  )
}
