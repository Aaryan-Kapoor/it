// The owner's front screen: the grid of their pages. A workspace is a card like any page: its
// picture is the page its conversation opened last, or, before it has one, its agent's own latest
// words. A card says in one chip that its agent is at work or needs the person, in the agent's own
// sentence, and with a white dot before its name that something came of it since it was last
// opened. Over the grid are the filters and the order. The order is fixed when the grid is drawn
// for a filter, a search or an order, so that no card moves because an agent finished, and a new
// card goes first. Over the grid's foot floats the pill, which starts an agent.
import { TAKES } from '@it/protocol'
import { useMutation, useQuery } from 'convex/react'
import { type KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AppMark } from './appmark'
import { copy } from './brand'
import { noteStayed, stayKept } from './composer-data'
import { Glyph } from './glyphs'
import {
  arranged,
  type Box,
  cardAge,
  cardOfWorkspace,
  cardsOf,
  FILTERS,
  type Filter,
  found,
  type GridCard,
  inFilter,
  LIVE_FIRST_KEPT,
  liveFirstKept,
  type PageCardRow,
  SORT_KEPT,
  SORTS,
  type Sort,
  seenKept,
  sortKept,
  stepFrom,
  type WorkspaceCardRow,
} from './grid-data'
import { api, displayKey, type Id, navigate, refusal, serverNow, useBackendTakes, useNow } from './lib'
import { Menu, type MenuAt, type MenuRow } from './menu'
import { say } from './notifications'
import { DeletionStatus } from './pages'
import { openPill, Pill } from './pill'
import { Preview } from './preview'
import type { MachineRow, ScreenRow } from './start-data'
import { sayArchived } from './workspace-data'
import './grid.css'

/**
 * The card that was open last in this tab, so that the keys are on it when the grid is back: by
 * its workspace's key or by its page's slug, whichever its address had.
 */
let wasOpen: { workspace?: string; slug?: string } | null = null
/** Notes the card that is open, for the grid to put the keys on when the person comes back to it. */
export function noteOpen(open: { workspace?: string; slug?: string }): void {
  wasOpen = open
}
const isOpen = (c: GridCard, open: { workspace?: string; slug?: string }): boolean =>
  open.workspace !== undefined ? c.workspace?.key === open.workspace : c.page?.slug === open.slug || c.workspace?.face?.slug === open.slug

/** How many archived pages one asking brings. */
const ARCHIVED_PAGE = 24

/** A filter of the grid, or the pages that were archived, which the grid's foot leads to. */
type Showing = Filter | 'archived'

export function PagesGrid({ pages, query, onQuery }: { pages: PageCardRow[] | undefined; query: string; onQuery: (q: string) => void }) {
  const list = useQuery(api.workspaces.list, {}) as WorkspaceCardRow[] | undefined
  const machines = useQuery(api.machines.list, {}) as MachineRow[] | undefined
  const takesScreens = useBackendTakes(TAKES.screens)
  const screensSaid = useQuery(api.displays.screens, takesScreens ? { key: displayKey() } : 'skip') as ScreenRow[] | undefined
  const screens = takesScreens ? screensSaid : NO_SCREENS
  const takesArchived = useBackendTakes(TAKES.archived)
  const archivedCount = (useQuery(api.workspaces.archived, takesArchived ? { numItems: 0 } : 'skip') as { count: number } | undefined)?.count ?? 0
  const pins = useBackendTakes(TAKES.pins)
  const now = useNow(5_000)
  const [seen] = useState(() => seenKept(serverNow()))
  const [showing, setShowing] = useState<Showing>('all')
  const [sort, setSort] = useState<Sort>(() => sortKept(kept(SORT_KEPT)))
  const [liveFirst] = useState(() => liveFirstKept(kept(LIVE_FIRST_KEPT)))
  const [orderMenu, setOrderMenu] = useState<MenuAt | null>(null)
  const [cardMenu, setCardMenu] = useState<{ key: string; at: MenuAt } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const grid = useRef<HTMLUListElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const orderButton = useRef<HTMLButtonElement>(null)
  /** The card of what was just started, which gets the keys once the grid has it. */
  const [fresh, setFresh] = useState<string | null>(null)

  const organize = useMutation(api.artifacts.organize)
  const remove = useMutation(api.artifacts.remove)
  const pin = useMutation(api.workspaces.pin)
  const unpin = useMutation(api.workspaces.unpin)
  const archive = useMutation(api.workspaces.archive)
  const unarchive = useMutation(api.workspaces.unarchive)
  const failed = (err: unknown) => say(refusal(err).message, 'error')

  const ready = pages !== undefined && list !== undefined && screens !== undefined
  const all = useMemo(() => (ready ? cardsOf(pages, list, screens, now, seen) : []), [ready, pages, list, screens, now, seen])
  const filter: Filter = showing === 'archived' ? 'all' : showing

  // The order is held from one drawing to the next, and let go of when the grid is drawn for
  // another filter, search or order: until then a card stays where it is, whatever its agent does
  const drawnFor = `${showing}\n${query.trim().toLowerCase()}\n${sort}\n${liveFirst}`
  const held = useRef<{ for: string; order: string[] | null }>({ for: drawnFor, order: null })
  if (held.current.for !== drawnFor) held.current = { for: drawnFor, order: null }
  // `drawnFor` stands for the filter, the search and the order, with which the held order is let go of
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  const shown = useMemo(() => {
    if (!ready) return []
    const got = arranged(
      all.filter((c) => inFilter(c, filter) && found(c, query)),
      held.current.order,
      sort,
      liveFirst,
    )
    held.current.order = got.order
    return got.cards
  }, [ready, all, filter, query, sort, liveFirst, drawnFor])

  // The keys are on the card that was open, once the grid is back and has it
  const hasCards = shown.length > 0
  // Once, when the grid first has its cards
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    if (!hasCards || !wasOpen) return
    const open = wasOpen
    wasOpen = null
    const card = shown.find((c) => isOpen(c, open))
    // Not from a field that has them, as the search does when its keys were pressed on the page
    if (document.activeElement?.closest('input, textarea, select, [contenteditable="true"]')) return
    if (card) cardEl(grid.current, card.key)?.focus()
  }, [hasCards])

  // Typing anywhere on Pages begins a page: the slash opens the composer in the pill's place, and a letter opens it with the letter typed
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
      const at = document.activeElement
      if (at?.closest('input, textarea, select, [contenteditable="true"]') || document.querySelector('[role="dialog"], [role="menu"]')) return
      if (e.key === '/') {
        e.preventDefault()
        openPill()
      } else if (e.key.length === 1 && /\S/.test(e.key) && at?.tagName !== 'BUTTON') {
        e.preventDefault()
        openPill({ typed: e.key })
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])

  // What was just started is the first card, and the keys are on it as soon as the grid has it
  const freshThere = fresh !== null && shown.some((c) => c.key === fresh)
  useEffect(() => {
    if (!fresh || !freshThere) return
    scroller.current?.scrollTo?.({ top: 0 })
    cardEl(grid.current, fresh)?.focus({ preventScroll: true })
    setFresh(null)
  }, [fresh, freshThere])

  const closeOrder = useCallback(() => {
    setOrderMenu(null)
    orderButton.current?.focus()
  }, [])
  /** Puts the keys on a card, once what was drawn over it has gone. */
  const backTo = useCallback((key: string) => requestAnimationFrame(() => cardEl(grid.current, key)?.focus()), [])
  // Closed with nothing chosen, a card's menu gives the keys back to its card: what is chosen from it puts them where it needs them
  const closeCardMenu = useCallback(
    (chose: boolean) => {
      setCardMenu((m) => {
        if (m && !chose) backTo(m.key)
        return null
      })
    },
    [backTo],
  )

  if (!ready) return <main className="gr-view" role="status" />

  /** A start was made: its page opens where the person asked for that, and else its card comes up first here. */
  const started = (key: string, open: boolean) => {
    if (open || !stayKept()) return navigate(`/w/${key}`)
    // The new card is shown whatever was being looked for: among everything, or among what is at work
    if (showing !== 'all' && showing !== 'working') setShowing('all')
    if (query) onQuery('')
    noteStayed(key)
    setFresh(`w:${key}`)
  }

  const togglePin = (c: GridCard) =>
    void (
      c.workspace
        ? c.pinned
          ? unpin({ key: c.workspace.key })
          : pin({ key: c.workspace.key })
        : organize({ artifactId: c.page!.id as Id<'artifacts'>, pinned: !c.pinned })
    ).catch(failed)
  const rowsFor = (c: GridCard): MenuRow[] =>
    c.workspace
      ? [
          { label: 'Rename', run: () => setRenaming(c.key) },
          ...(pins
            ? [
                {
                  label: c.pinned ? 'Unpin' : 'Pin',
                  run: () => {
                    togglePin(c)
                    backTo(c.key)
                  },
                },
              ]
            : []),
          {
            label: 'Archive',
            run: () => {
              const { key, title } = c.workspace!
              archive({ key }).then(() => sayArchived(title, () => unarchive({ key })), failed)
            },
          },
        ]
      : [
          {
            label: 'Copy link',
            run: async () => {
              backTo(c.key)
              say((await copy(`${location.origin}${c.href}`)) ? 'Link copied' : 'Copy failed')
            },
          },
          {
            label: c.pinned ? 'Unpin' : 'Pin',
            run: () => {
              togglePin(c)
              backTo(c.key)
            },
          },
          {
            label: 'Delete',
            run: () => {
              if (confirm(`Delete “${c.title}”? It will leave every screen.`)) void remove({ artifactId: c.page!.id as Id<'artifacts'> }).catch(failed)
              else backTo(c.key)
            },
          },
        ]
  const openMenu = (c: GridCard, at: MenuAt) => setCardMenu({ key: c.key, at })

  // The arrows move among the cards as they lie on the screen
  const keys = (e: ReactKeyboardEvent) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) || e.metaKey || e.ctrlKey || e.altKey) return
    const cards = [...(grid.current?.querySelectorAll<HTMLElement>('.gr-card') ?? [])]
    const at = cards.indexOf(document.activeElement as HTMLElement)
    if (at < 0) return
    const boxes: Box[] = cards.map((el) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, top: r.top, width: r.width, height: r.height }
    })
    const to = stepFrom(boxes, at, e.key as 'ArrowLeft')
    e.preventDefault()
    if (to !== null) cards[to]?.focus()
  }

  const lit = (f: Filter) => all.some((c) => inFilter(c, f))
  const typed = query.trim()
  const menuCard = cardMenu ? all.find((c) => c.key === cardMenu.key) : undefined
  return (
    <main className="gr-view">
      <div className="gr-scroll" ref={scroller}>
        {all.length === 0 && showing !== 'archived' && !typed ? (
          <DeletionStatus empty />
        ) : (
          <>
            <DeletionStatus />
            <div className="gr-head">
              {/* biome-ignore lint/a11y/useSemanticElements: a row of toggles, which a fieldset would draw a box around */}
              <div className="gr-filters" role="group" aria-label="Show">
                {FILTERS.map((f) => (
                  <button key={f.id} type="button" className="gr-filter" aria-pressed={showing === f.id} onClick={() => setShowing(f.id)}>
                    {f.dot && <i className="gr-dot" data-dot={f.dot} data-lit={lit(f.id) ? '' : undefined} />}
                    {f.name}
                  </button>
                ))}
              </div>
              <button
                ref={orderButton}
                type="button"
                className="gr-order"
                aria-haspopup="menu"
                aria-expanded={orderMenu !== null}
                aria-label={`Order: ${SORTS.find((s) => s.id === sort)?.name}`}
                onClick={(e) => {
                  if (orderMenu) return setOrderMenu(null)
                  const r = e.currentTarget.getBoundingClientRect()
                  setOrderMenu({ x: r.right, y: r.bottom + 6, right: true })
                }}
              >
                <span>{SORTS.find((s) => s.id === sort)?.name}</span>
                <Glyph name="down" size={13} />
              </button>
            </div>
            {showing === 'archived' ? (
              <Archived pages={pages} screens={screens} now={now} />
            ) : (
              <ul className="gr-grid" ref={grid} onKeyDown={keys}>
                {shown.length === 0 && (
                  <li className="gr-none">
                    {typed ? (
                      <>
                        <span>Nothing is called “{typed}”.</span>
                        <button
                          type="button"
                          className="gr-make"
                          onClick={() => {
                            openPill({ words: typed })
                            onQuery('')
                          }}
                        >
                          Make it
                        </button>
                      </>
                    ) : (
                      <span>Nothing here.</span>
                    )}
                  </li>
                )}
                {shown.map((c) => (
                  <Card
                    key={c.key}
                    c={c}
                    now={now}
                    renaming={renaming === c.key}
                    onRenamed={() => {
                      setRenaming(null)
                      requestAnimationFrame(() => cardEl(grid.current, c.key)?.focus())
                    }}
                    onPin={c.workspace && !pins ? undefined : () => togglePin(c)}
                    onMenu={(at) => openMenu(c, at)}
                  />
                ))}
              </ul>
            )}
          </>
        )}
        {/* The way to what was archived, which is there with nothing else left to show too */}
        {(archivedCount > 0 || showing === 'archived') && !typed && (
          <p className="gr-foot">
            <button
              type="button"
              className="gr-archived"
              aria-pressed={showing === 'archived'}
              onClick={() => setShowing(showing === 'archived' ? 'all' : 'archived')}
            >
              Archived
            </button>
          </p>
        )}
      </div>
      {/* The pill floats over the grid's foot. What it says to someone who has started nothing is the grid's own to say */}
      {machines && <Pill machines={machines} screens={screens} now={now} onStarted={started} />}
      {orderMenu && (
        <Menu
          label="Order"
          at={orderMenu}
          onClose={closeOrder}
          rows={SORTS.map((s) => ({
            label: s.name,
            chosen: s.id === sort,
            run: () => {
              setSort(s.id)
              keep(SORT_KEPT, s.id)
            },
          }))}
        />
      )}
      {cardMenu && menuCard && <Menu label={menuCard.title} at={cardMenu.at} onClose={closeCardMenu} rows={rowsFor(menuCard)} />}
    </main>
  )
}

const NO_SCREENS: ScreenRow[] = []

const cardEl = (grid: HTMLElement | null, key: string): HTMLElement | null =>
  [...(grid?.querySelectorAll<HTMLElement>('.gr-card') ?? [])].find((el) => el.dataset.key === key) ?? null

/** What this browser keeps under a name, or nothing where it keeps nothing. */
function kept(name: string): string | null {
  try {
    return localStorage.getItem(name)
  } catch {
    return null
  }
}
function keep(name: string, value: string): void {
  try {
    localStorage.setItem(name, value)
  } catch {
    // A browser that keeps nothing starts from the defaults each time
  }
}

/** How long a finger rests on a card before its menu opens, on a screen that has no other way to ask for it. */
const HOLD_MS = 550

/** One card: the picture, the one chip of its state, and under it the name and the line of who made it, where and when. */
function Card({
  c,
  now,
  renaming = false,
  onRenamed,
  onPin,
  onMenu,
  bringBack,
}: {
  c: GridCard
  now: number
  renaming?: boolean
  onRenamed?: () => void
  /** Pins it, or unpins it, where it can be pinned. */
  onPin?: () => void
  /** Opens its menu at a point. */
  onMenu?: (at: MenuAt) => void
  /** Brings it back, where it is archived: offered in the pin's place. */
  bringBack?: () => void
}) {
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const held = useRef(false)
  const began = useRef({ x: 0, y: 0 })
  useEffect(() => () => clearTimeout(hold.current), [])
  const said = c.state === 'needs' ? 'Needs you' : c.state === 'working' ? 'Working' : c.mark
  return (
    <li className="gr-item" data-state={c.state}>
      <a
        // `cover` is the name every card's link has had, which scripts find a page's card by
        className="gr-card cover"
        href={c.href}
        data-key={c.key}
        aria-label={[c.title, said, c.sentence, c.unseen ? 'Finished' : null].filter(Boolean).join(', ')}
        onClick={(e) => {
          e.preventDefault()
          // A finger that rested on it opened its menu, and opens nothing else as it lifts
          if (held.current) {
            held.current = false
            return
          }
          if (renaming) return
          navigate(c.href)
        }}
        onContextMenu={
          onMenu &&
          ((e) => {
            e.preventDefault()
            // Asked for with the keys, it opens at the card
            const r = e.currentTarget.getBoundingClientRect()
            onMenu(e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: r.left + 12, y: r.top + 12 })
          })
        }
        onPointerDown={
          onMenu &&
          ((e) => {
            if (e.pointerType !== 'touch') return
            const at = { x: e.clientX, y: e.clientY }
            began.current = at
            held.current = false
            clearTimeout(hold.current)
            hold.current = setTimeout(() => {
              held.current = true
              onMenu(at)
            }, HOLD_MS)
          })
        }
        // A finger that moves is scrolling, and asks for no menu
        onPointerMove={(e) => Math.hypot(e.clientX - began.current.x, e.clientY - began.current.y) > 8 && clearTimeout(hold.current)}
        onPointerUp={() => clearTimeout(hold.current)}
        onPointerCancel={() => clearTimeout(hold.current)}
      >
        <span className="gr-pic">
          {c.picture ? (
            <Preview
              // A new version is a new showing, and so a new picture
              key={`${c.picture.id}:${c.picture.version}`}
              artifactId={c.picture.id as Id<'artifacts'>}
              title={c.picture.title}
              cover={<span className="gr-cover" />}
            />
          ) : (
            <span className="gr-words" data-live={c.state === 'working' ? '' : undefined}>
              {c.words.map((line, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a few lines, in their order
                <span key={i}>{line}</span>
              ))}
            </span>
          )}
          {c.mark && (
            <span className="gr-mark">
              {c.mark === 'Working' && <i />}
              {c.mark}
            </span>
          )}
          {c.sentence && (
            <span className="gr-chip">
              <i />
              <span>{c.sentence}</span>
            </span>
          )}
        </span>
        <span className="gr-meta">
          <span className="gr-name" title={c.title}>
            {c.unseen && <i className="gr-unseen" />}
            {renaming && c.workspace ? <Rename w={c.workspace} onDone={onRenamed ?? (() => {})} /> : c.title}
          </span>
          <span className="gr-who">
            <AppMark harness={c.harness} via={c.via} size={14} />
            <span className="gr-who-t">
              {[c.machine, c.via === 't3' ? 'T3' : null, c.state === 'working' ? 'now' : cardAge(c.at, now)].filter(Boolean).join(' · ')}
            </span>
            {c.pinned && (
              <span className="gr-pinned" role="img" aria-label="Pinned">
                <Glyph name="pin" size={12} />
              </span>
            )}
            {c.screen && (
              <span className="gr-screen">
                <Glyph name="display" size={12} />
                {c.screen}
              </span>
            )}
          </span>
        </span>
      </a>
      {bringBack ? (
        <button type="button" className="gr-back" onClick={bringBack}>
          Bring back
        </button>
      ) : (
        onPin && (
          <button type="button" className="gr-pin" aria-pressed={c.pinned} aria-label={c.pinned ? 'Unpin' : 'Pin'} onClick={onPin}>
            <Glyph name="pin" size={13} />
          </button>
        )
      )}
    </li>
  )
}

/** A workspace's name changed on its card: Enter keeps it, Escape leaves it as it was. */
function Rename({ w, onDone }: { w: { key: string; title: string }; onDone: () => void }) {
  const rename = useMutation(api.workspaces.rename)
  const [name, setName] = useState(w.title)
  const field = useRef<HTMLInputElement>(null)
  const over = useRef(false)
  useLayoutEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [])
  const done = (keeps: boolean) => {
    if (over.current) return
    over.current = true
    const clean = name.trim()
    if (keeps && clean && clean !== w.title) rename({ key: w.key, title: clean }).catch((err) => say(refusal(err).message, 'error'))
    onDone()
  }
  return (
    <input
      ref={field}
      className="gr-rename"
      aria-label="Name"
      value={name}
      maxLength={200}
      onChange={(e) => setName(e.target.value)}
      onClick={(e) => e.preventDefault()}
      onBlur={() => done(true)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          done(true)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          done(false)
        }
      }}
    />
  )
}

/** The pages that were archived, the most lately archived first, a few at a time: each opens as any card does, and can be brought back. */
function Archived({ pages, screens, now }: { pages: readonly PageCardRow[]; screens: readonly ScreenRow[]; now: number }) {
  const [cursors, setCursors] = useState<(string | null)[]>([null])
  return (
    <ul className="gr-grid">
      {cursors.map((cursor, n) => (
        <ArchivedPage
          key={cursor ?? 'first'}
          cursor={cursor}
          last={n === cursors.length - 1}
          pages={pages}
          screens={screens}
          now={now}
          onMore={(next) => setCursors((was) => (was.includes(next) ? was : [...was, next]))}
        />
      ))}
    </ul>
  )
}

function ArchivedPage({
  cursor,
  last,
  pages,
  screens,
  now,
  onMore,
}: {
  cursor: string | null
  last: boolean
  pages: readonly PageCardRow[]
  screens: readonly ScreenRow[]
  now: number
  onMore: (next: string) => void
}) {
  const got = useQuery(api.workspaces.archived, { cursor, numItems: ARCHIVED_PAGE }) as { workspaces: WorkspaceCardRow[]; next: string | null } | undefined
  const unarchive = useMutation(api.workspaces.unarchive)
  const [seen] = useState(() => seenKept(serverNow()))
  if (!got) return null
  if (!got.workspaces.length && cursor === null)
    return (
      <li className="gr-none">
        <span>Nothing here.</span>
      </li>
    )
  return (
    <>
      {got.workspaces.map((w) => {
        const face = w.face ? (pages.find((p) => p.slug === w.face?.slug) ?? null) : null
        // An archived page says nothing of its state: it is drawn at rest, by when it was archived
        const c = { ...cardOfWorkspace(w, face, screens, now, seen), unseen: false, at: w.archivedAt ?? w.updatedAt }
        return <Card key={c.key} c={c} now={now} bringBack={() => void unarchive({ key: w.key }).catch((err) => say(refusal(err).message, 'error'))} />
      })}
      {last && got.next && (
        <li className="gr-more">
          <button type="button" className="gr-archived" onClick={() => onMore(got.next!)}>
            More
          </button>
        </li>
      )}
    </>
  )
}
