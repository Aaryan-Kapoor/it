// The owner's front screen: the grid of their pages, with a workspace as a card like any page. A
// workspace's cover names the page its conversation opened last, or, before it has one, its agent's
// own latest words. Each card says "live" while it has just
// changed, the count of what waits for its agent, the tray of Copy link, Pin and Delete (Archive
// for a workspace), and under it its name and who made it, where and when. Over that, a card says in one chip that its agent is at work or needs the person, in
// the agent's own sentence, and has a white dot before its name where something came of it since
// it was last opened. Over the grid are the filters, by agent app and by state, and the order.
// Pinned cards come first, then, where the person keeps it so, what needs them and what is at
// work. The order is held while the grid is drawn for one filter, search and order, so that no
// card moves because an agent finished, and a new card goes first. Over the grid's foot floats the
// pill, which starts an agent.
import { ALIVE, NOUN, TAKES } from '@it/protocol'
import { useConvex, useMutation, useQuery } from 'convex/react'
import {
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { handsOn } from './asked'
import { IconBin, IconLink, IconMore, IconPin, IconX, PagesHeading } from './brand'
import { CALL_STILL_MS, useEndedHere } from './call'
import { noteStayed, stayKept } from './composer-data'
import { useAgo, useHeardAt, useWithin } from './dated'
import { Glyph } from './glyphs'
import { opensApart } from './go'
import {
  agentsAtWork,
  arranged,
  asLeft,
  cardOfWorkspace,
  cardsOf,
  FILTERS,
  type Filter,
  found,
  type GridCard,
  hearSeen,
  inFilter,
  LIVE_FIRST_KEPT,
  liveFirstKept,
  type PageCardRow,
  pageCard,
  SORTS,
  type Sort,
  sameCards,
  seenKept,
  seenWritten,
  sorted,
  stepOf,
  turnsAt,
  type WorkspaceCardRow,
  workspaceCard,
} from './grid-data'
import { useMachineList } from './heard'
import { composing, DIALOG_OR_MENU, openInSight } from './keys'
import { api, displayKey, type Id, navigate, onAnswered, onShownAgain, refusal, serverNow, useBackendTakes } from './lib'
import { Menu, type MenuAt, type MenuRow, useAway } from './menu'
import { flightFor } from './morph'
import { copyLink, orWaits, say } from './notifications'
import { agentName, awaySaid, DeletionStatus, deletedSaid, NoneAloud, NoneFound, NotYetHere, PageCover, StandIn, useAskDelete, useUnreachable } from './pages'
import { openPill, Pill } from './pill'
import { byFinger } from './pointer'
import { useKept } from './quietly'
import { useSession } from './session'
import type { ScreenRow } from './start-data'
import { onceDrawnFor } from './still'
import { theirs } from './theirs'
import { backSaid, giveName, pinnedSaid, sayArchived, useConnected, useNameField } from './workspace-data'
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
  open.workspace !== undefined
    ? c.workspace?.key === open.workspace || (c.page?.face === true && c.page.workspace === open.workspace)
    : c.page?.slug === open.slug || c.workspace?.face?.slug === open.slug

/** How many archived pages one asking brings; and while all of them are looked through, the most It gives at once, so that they are there sooner. */
const ARCHIVED_PAGE = 24
const ARCHIVED_MOST = 50
/** A card changed this lately is marked as live. */
const LIVE_MS = 60_000
/** Out of sight for this long, Pages is put in order again as it is shown: a person who looks at something else for a moment finds every card where it was. */
const AWAY_MS = 5 * 60_000
/** And for this long after it is shown, what has changed meanwhile may still be on its way. Later than that somebody is looking at the cards, and none is moved. */
const COMES_MS = 10_000

/** A filter of the grid by state, or the pages that were archived, which are the last of the filters. */
type Showing = Filter | 'archived'

/**
 * The cards of either grid, `cards`, in an order that is settled once and held: as the grid is
 * drawn for `drawnFor`, which is its filters, its search and its order, as one of `all` its cards
 * is pinned or unpinned, and as the person comes back to Pages after nobody was looking at it: from
 * another section, or from a while in which the site was out of sight. Until then a card stays where
 * it is, whatever its agent does, and a new one goes first after the pinned. Back from a page every
 * card is where it was, with the keys on the one that was open.
 */
export function useSettled(cards: readonly GridCard[], all: readonly GridCard[], drawnFor: string, sort: Sort, liveFirst: boolean): GridCard[] {
  /** How often the person has come back to the grid from another section, or to the site after a while. */
  const [back, setBack] = useState(0)
  const settledFor = `${drawnFor}\n${back}`
  const held = useRef<{ for: string; order: string[] | null }>({ for: settledFor, order: null })
  // Whether each card was pinned, as the grid was last drawn: a pinned card that leaves is no pin taken away, and moves no other
  const pins = useRef<ReadonlyMap<string, boolean>>(new Map())
  const pinnedAnew = all.some((c) => (pins.current.get(c.key) ?? c.pinned) !== c.pinned)
  pins.current = new Map(all.map((c) => [c.key, c.pinned]))
  if (pinnedAnew || held.current.for !== settledFor) held.current = { for: settledFor, order: null }
  // Told once what the grid asks for has been read again, which it was not while it was hidden, so that the order is of the cards as they are now
  const toSection = useRef(false)
  useEffect(() => {
    if (toSection.current) setBack((n) => n + 1)
    return () => {
      toSection.current = !/^\/[pw]\//.test(location.pathname)
    }
  }, [])
  useEffect(() => {
    // A tab that slept, or was put away by the browser, heard nothing meanwhile: its cards are as they were before that until It has answered, and in order of that at first
    let comes = 0
    const again = () => setBack((n) => n + 1)
    const stops = [
      onShownAgain(AWAY_MS, () => {
        comes = Date.now() + COMES_MS
        again()
      }),
      onAnswered(() => {
        if (Date.now() < comes) again()
        comes = 0
      }),
    ]
    return () => {
      for (const stop of stops) stop()
    }
  }, [])
  // `settledFor` stands for what the held order is let go of with, but for a pin, with which the cards are others too
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  return useMemo(() => {
    const got = arranged(cards, held.current.order, sort, liveFirst)
    held.current.order = got.order
    return got.cards
  }, [cards, sort, liveFirst, settledFor])
}

/**
 * Puts the keys on the card that was open, once either grid is back and has it, or on the one beside
 * it where it was archived or deleted meanwhile.
 */
export function useKeysBack(grid: RefObject<HTMLElement | null>, shown: readonly GridCard[]): void {
  const hasCards = shown.length > 0
  /** The cards as they lay when they were last in sight. */
  const lay = useRef<readonly GridCard[]>([])
  // Once, when the grid first has its cards
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    if (!hasCards || !wasOpen) return
    const open = wasOpen
    wasOpen = null
    const was = lay.current.findIndex((c) => isOpen(c, open))
    const beside = was < 0 ? [] : [...lay.current.slice(was + 1), ...lay.current.slice(0, was).reverse()]
    const card = shown.find((c) => isOpen(c, open)) ?? beside.find((c) => shown.some((s) => s.key === c.key))
    // Not from a field that has them, as the search does. The finder's goes with the finder, which closes as another address is gone to
    const at = document.activeElement
    if (at?.closest('input, textarea, select, [contenteditable="true"]') && !at.closest('.finder-overlay')) return
    // Among what was archived, which is not of `shown`, it is found by its own name
    const el = (card && cardEl(grid.current, card.key)) ?? cardEl(grid.current, open.workspace ? workspaceCard(open.workspace) : pageCard(open.slug ?? ''))
    if (!el) return
    el.focus({ preventScroll: true })
    // Pages stays where it was left, but for a card that is out of sight there, as one that was come to by the finder can be
    const site = el.closest('.site')
    if (!site) return
    const { top, bottom } = el.getBoundingClientRect()
    const under = site.querySelector('.grid-header')?.getBoundingClientRect().bottom ?? 0
    if (bottom <= under || top >= site.getBoundingClientRect().bottom) el.scrollIntoView?.({ block: 'nearest' })
  }, [hasCards])
  useEffect(() => {
    lay.current = shown
  }, [shown])
}

/** A press on a button of a card, as far as what comes under the pointer after it goes. */
type Press = { detail: number; clientX: number; clientY: number }

/**
 * Where the cards of a grid lie, so that a press takes the card it was meant for, or none.
 *
 * The person's own press on a card may take it out of its place, as Archive, Delete, Bring back and
 * a pin do. That place (`keepPlace`) is kept empty until the pointer moves, so that the cards after
 * it do not close up under a pointer at rest, with the same button of the next card under it for a
 * second press. It is let go of too where the grid is drawn for something else (`drawnFor`).
 *
 * Whatever else moves the cards, as a new one that comes first or one that leaves a filter by
 * itself, moves them at once, and then the grid takes no press for as long as a call that has just
 * come takes none (grid.css): one aimed at what was there a moment before opens nothing.
 */
export function usePlaces(
  grid: RefObject<HTMLElement | null>,
  shown: readonly GridCard[],
  drawnFor: string,
): { laid: readonly (GridCard | null)[]; keepPlace: (c: GridCard, e: Press, asked?: boolean) => void } {
  /** The place kept, by where it is, with where the press was, or null where the pointer has gone on to answer the question asked first and rests there. */
  const [gap, setGap] = useState<{ key: string; pinned: boolean; at: number; from: [number, number] | null; for: string } | null>(null)
  useEffect(() => {
    if (!gap) return
    // The browser says a pointer moved where it was only the cards that moved under it: only a move away from where it was counts
    let from = gap.from
    const moved = (e: PointerEvent) => {
      from ??= [e.clientX, e.clientY]
      if (Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 4) setGap(null)
    }
    document.addEventListener('pointermove', moved)
    return () => document.removeEventListener('pointermove', moved)
  }, [gap])

  const now = useRef({ shown, drawnFor })
  now.current = { shown, drawnFor }
  const keepPlace = useCallback((c: GridCard, e: Press, asked = false) => {
    // Neither the keys nor a finger rest on what comes next
    if (e.detail === 0 || byFinger(e)) return
    const { shown, drawnFor } = now.current
    setGap({ key: c.key, pinned: c.pinned, at: shown.findIndex((s) => s.key === c.key), from: asked ? null : [e.clientX, e.clientY], for: drawnFor })
  }, [])

  // Empty once the card has gone from it, or has been pinned or unpinned into another
  const is = gap ? shown.findIndex((c) => c.key === gap.key) : -1
  const left = gap !== null && gap.at >= 0 && is !== gap.at && (is < 0 || shown[is]?.pinned !== gap.pinned)
  const hole = left && gap.for === drawnFor && shown.length > 0 ? gap.at : -1
  const laid = useMemo(() => (hole < 0 ? shown : [...shown.slice(0, hole), null, ...shown.slice(hole)]), [shown, hole])

  const lay = useRef({ laid, hole, for: drawnFor })
  const settling = useRef<() => void>(() => {})
  useLayoutEffect(() => {
    const was = lay.current
    lay.current = { laid, hole, for: drawnFor }
    // Drawn for something else, or the empty place closed or opened: that is the person's own doing, and expected
    if (was.laid === laid || was.for !== drawnFor || was.hole !== hole) return
    const place = new Map(was.laid.map((c, i) => [c?.key, i]))
    const el = grid.current
    if (!el || !laid.some((c, i) => c && place.has(c.key) && place.get(c.key) !== i)) return
    settling.current()
    el.dataset.moved = ''
    const settled = () => delete el.dataset.moved
    const stop = onceDrawnFor(CALL_STILL_MS, settled)
    settling.current = () => {
      stop()
      settled()
    }
  }, [grid, laid, hole, drawnFor])
  // What is out of sight, or gone, settles no more
  useLayoutEffect(() => () => settling.current(), [])
  return { laid, keepPlace }
}

/** The time by which it is judged how the agents of these stand: another one each time one of them may stand otherwise for it, and at no other time. */
export function useHeardOf(pages: readonly PageCardRow[] | undefined, workspaces: readonly WorkspaceCardRow[] | undefined): number {
  return useHeardAt(useCallback(() => turnsAt(pages ?? [], workspaces ?? []), [pages, workspaces]))
}

/** The cards of a grid, each the very one it was for as long as it says what it said: a card is drawn again as it says something else, and at no other time. */
export function useSameCards(cards: GridCard[]): GridCard[] {
  const were = useRef<GridCard[]>([])
  return useMemo(() => {
    were.current = sameCards(were.current, cards)
    return were.current
  }, [cards])
}

/** What a card asks of the grid it is in. */
export interface Acts {
  /** Opens a card's menu at a point, and says whether it was asked for with the keys. */
  menu: (c: GridCard, at: MenuAt, keys: boolean) => void
  /** Opens or closes its tray, on a screen that cannot hover. */
  tray: (c: GridCard, opening: boolean) => void
  renamed: (c: GridCard, byKey: boolean) => void
  copy: (c: GridCard, e: TrayPress) => void
  pin: (c: GridCard, e: TrayPress) => void
  archive: (c: GridCard, e: TrayPress) => void
  remove: (c: GridCard, e: TrayPress) => void
}
type TrayPress = ReactMouseEvent<HTMLButtonElement>
const nothing = () => {}
const NO_ACTS: Acts = { menu: nothing, tray: nothing, renamed: nothing, copy: nothing, pin: nothing, archive: nothing, remove: nothing }
/**
 * What the cards of a grid ask of it, by one name each for as long as the grid is there, so that no
 * card is drawn again because its grid was. `does` is given what each of them does now, as the grid is drawn.
 */
export function useActs(): { acts: Acts; does: RefObject<Acts> } {
  const does = useRef(NO_ACTS)
  const [acts] = useState<Acts>(() => ({
    menu: (c, at, keys) => does.current.menu(c, at, keys),
    tray: (c, opening) => does.current.tray(c, opening),
    renamed: (c, byKey) => does.current.renamed(c, byKey),
    copy: (c, e) => does.current.copy(c, e),
    pin: (c, e) => does.current.pin(c, e),
    archive: (c, e) => does.current.archive(c, e),
    remove: (c, e) => does.current.remove(c, e),
  }))
  return { acts, does }
}

let workingAsked = false
/** Goes to Pages, which then shows the pages that are at work, as the count of them in the pill does. */
export function showWorking(): void {
  workingAsked = true
  navigate('/')
}

export function PagesGrid({
  pages,
  query,
  onQuery,
  onArchived,
  onOpen,
  active = true,
}: {
  active?: boolean
  /** Told as what was archived is shown in the grid's place, and as it is no more. */
  onArchived?: (shown: boolean) => void
  onOpen?: (page: PageCardRow) => void
  pages: PageCardRow[] | undefined
  query: string
  onQuery: (q: string) => void
}) {
  const list = useKept(api.workspaces.list, {}) as WorkspaceCardRow[] | undefined
  const machines = useMachineList()
  const takesScreens = useBackendTakes(TAKES.screens)
  const screensSaid = useKept(api.displays.screens, takesScreens ? { key: displayKey() } : 'skip', true) as ScreenRow[] | undefined
  // On Back the screen names may still be loading. Keep the cards in place so the
  // browser keeps the scroll position and the card that has the keyboard.
  const screens = screensSaid ?? NO_SCREENS
  const takesArchived = useBackendTakes(TAKES.archived)
  const archivedCount = (useKept(api.workspaces.archived, takesArchived ? { numItems: 0 } : 'skip', true) as { count: number } | undefined)?.count ?? 0
  const pins = useBackendTakes(TAKES.pins)
  const { user } = useSession()
  // What the person opened here, over this grid or in another tab of the browser, which is as good as seen in both
  const written = useSyncExternalStore(hearSeen, seenWritten)
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again each time what is kept of it has changed
  const seen = useMemo(() => seenKept(serverNow(), user), [written, user])
  const [showing, setShowing] = useState<Showing>('all')
  const [by, setBy] = useState<string | null>(null)
  const [sort, setSort] = useState<Sort>('newest')
  const [liveFirst, setLiveFirst] = useState(() => liveFirstKept(kept(LIVE_FIRST_KEPT)))
  // Read again each time the person comes back to the grid, which is kept as they left it while they are in Settings, where it is switched
  useLayoutEffect(() => setLiveFirst(liveFirstKept(kept(LIVE_FIRST_KEPT))), [])
  // The card whose tray is open, on a screen that cannot hover to show it
  const [tray, setTray] = useState<string | null>(null)
  /** A card's menu, where it opened, and whether it was asked for with the keys. */
  const [cardMenu, setCardMenu] = useState<{ key: string; at: MenuAt; keys: boolean } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const grid = useRef<HTMLUListElement>(null)
  const filters = useRef<HTMLDivElement>(null)
  /** Shows what a filter by state holds, chosen elsewhere than among the filters. On a phone they go on past the edge, and the one that is lit then may be out of sight there. */
  const showBy = (state: Showing) => {
    setShowing(state)
    filters.current?.querySelector(`[data-by="${state}"]`)?.scrollIntoView?.({ inline: 'center', block: 'nearest' })
  }
  const showWork = () => {
    // It counts the work of every agent app, and shows all it counted
    setBy(null)
    grid.current?.closest('.site')?.scrollTo?.({ top: 0 })
    showBy('working')
  }
  // Asked for from a view that is gone by now, as Pages comes back into view
  useEffect(() => {
    if (!active || !workingAsked) return
    workingAsked = false
    showWork()
  })
  /** The card of what was just started, which gets the keys once the grid has it. */
  const [fresh, setFresh] = useState<string | null>(null)

  const organize = useMutation(api.artifacts.organize)
  const convex = useConvex()
  const pin = useMutation(api.workspaces.pin)
  const unpin = useMutation(api.workspaces.unpin)
  const archive = useMutation(api.workspaces.archive)
  const unarchive = useMutation(api.workspaces.unarchive)
  const failed = (err: unknown) => say(refusal(err).message, 'error')
  const [askDelete, asking] = useAskDelete(convex, pages)

  const ready = pages !== undefined && list !== undefined
  const ended = useEndedHere()
  const connected = useConnected()
  const heard = useHeardOf(pages, list)
  const all = useSameCards(
    useMemo(
      () => (ready ? asLeft(cardsOf(pages, list, screens, heard, seen), ended, connected) : []),
      [ready, pages, list, screens, heard, seen, ended, connected],
    ),
  )
  const there = (key: string | null | undefined) => key == null || !ready || all.some((c) => c.key === key)
  const renamed = there(renaming)
  const menuThere = there(cardMenu?.key)
  const trayThere = there(tray)
  // Left noted, a card brought back later would open its field, its menu or its tray by itself, and take the keyboard with it
  useEffect(() => {
    if (!renamed) setRenaming(null)
    if (!menuThere) setCardMenu(null)
    if (!trayThere) setTray(null)
  }, [renamed, menuThere, trayThere])
  const machineCount = useMemo(() => new Set(all.map((c) => c.machine).filter(Boolean)).size, [all])
  const filter: Filter = showing === 'archived' ? 'all' : showing
  useLayoutEffect(() => {
    if (showing !== 'archived') return
    onArchived?.(true)
    return () => onArchived?.(false)
  }, [showing, onArchived])
  // The agent apps that made these cards, offered as a filter when there is more than one
  const agents = useMemo(() => [...new Set(all.map((c) => c.agent).filter((a): a is string => a !== null))].sort(), [all])
  const app = by !== null && agents.includes(by) ? by : null

  const drawnFor = `${showing}\n${app}\n${query.trim().toLowerCase()}\n${sort}\n${liveFirst}`
  // A card whose name is being changed stays until that is over, whatever becomes of its agent meanwhile: its field goes with it, and with the field what was typed and where the next letters go
  const wanted = useMemo(
    () => all.filter((c) => c.key === renaming || (inFilter(c, filter) && (app === null || c.agent === app) && found(c, query))),
    [all, filter, app, query, renaming],
  )
  const shown = useSettled(wanted, all, drawnFor, sort, liveFirst)
  const { laid, keepPlace } = usePlaces(grid, shown, drawnFor)
  /** The cards as they are now, for what goes on once a question asked over them is answered. */
  const shownNow = useRef(shown)
  shownNow.current = shown

  useKeysBack(grid, shown)

  // Typing anywhere on Pages begins a page: the slash opens the composer in the pill's place, and a letter opens it with the letter typed
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || composing(e)) return
      const at = document.activeElement
      if (at?.closest('input, textarea, select, [contenteditable="true"]') || openInSight(DIALOG_OR_MENU)) return
      if (e.key === '/') {
        e.preventDefault()
        openPill({ by: 'keyboard' })
      } else if (e.key.length === 1 && /\S/.test(e.key) && at?.tagName !== 'BUTTON') {
        e.preventDefault()
        openPill({ typed: e.key, by: 'keyboard' })
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])

  // What was just started is the first card, and the keys are on it as soon as the grid has it, but
  // where the person is typing or has opened something meanwhile, which keeps them
  const freshThere = fresh !== null && shown.some((c) => c.key === fresh)
  useLayoutEffect(() => {
    if (!fresh || !freshThere) return
    grid.current?.closest('.site')?.scrollTo?.({ top: 0 })
    const card = cardEl(grid.current, fresh)
    // The glass the start left where its composer was flies to the card, which then comes in
    if (card && fresh.startsWith('w:')) flightFor(fresh.slice(2))?.land(card)
    const typing = document.activeElement?.closest('input, textarea, select, [contenteditable="true"]')
    if (!typing && !openInSight(DIALOG_OR_MENU)) card?.focus({ preventScroll: true })
    setFresh(null)
  }, [fresh, freshThere])

  // A press anywhere but on the card closes its tray, and so does Escape, which gives the
  // focus back to the button that opened it
  useAway(
    tray !== null,
    (at) => at.closest('.page-card.is-menu-open') !== null,
    () => setTray(null),
  )
  useEffect(() => {
    if (tray === null) return
    const onEscape = (e: KeyboardEvent) => {
      // One that has closed something over the card, as the composer opened with the slash, closes nothing more
      if (e.key !== 'Escape' || e.defaultPrevented) return
      setTray(null)
      document.querySelector<HTMLElement>('.page-card.is-menu-open .card-more')?.focus()
    }
    document.addEventListener('keydown', onEscape)
    return () => document.removeEventListener('keydown', onEscape)
  }, [tray])

  /** Puts the keys on a card, once what was drawn over it has gone, where the grid is scrolled to now. */
  const backTo = useCallback((key: string) => requestAnimationFrame(() => cardEl(grid.current, key)?.focus({ preventScroll: true })), [])

  const { acts, does } = useActs()
  // The pill goes by the time as far as a machine is there to take a start, and a screen is awake to show it
  const pillAt = useHeardAt(
    useCallback(() => [...(machines ?? []).map((m) => m.lastSeenAt + ALIVE.onlineMs), ...screens.flatMap((s) => s.awakeUntil ?? [])], [machines, screens]),
  )
  const working = useMemo(() => agentsAtWork(all), [all])
  // With an agent app chosen too, by what of that app's is in it: the two narrow the grid together
  const lit = useMemo(
    () => new Set(FILTERS.filter((f) => f.dot && all.some((c) => inFilter(c, f.id) && (app === null || c.agent === app))).map((f) => f.id)),
    [all, app],
  )
  const pillAsks = useRef({ started: (_key: string, _open: boolean) => {}, working: () => {} })
  const [pillActs] = useState(() => ({
    started: (key: string, open: boolean) => pillAsks.current.started(key, open),
    working: () => pillAsks.current.working(),
  }))

  if (!ready) return <NotYetHere className="grid-view" comes={`Your ${NOUN.many} are shown`} />

  /** A start was made: its page opens where the person asked for that, and else its card comes up first here. */
  const started = (key: string, open: boolean) => {
    if (open || !stayKept()) return navigate(`/w/${key}`)
    // The new card is shown whatever was being looked for: among everything, or among what is at work
    if (showing !== 'all' && showing !== 'working') setShowing('all')
    setBy(null)
    if (query) onQuery('')
    noteStayed(key)
    setFresh(`w:${key}`)
  }

  /** Pins a card or unpins it, which puts it somewhere else in the grid, out of sight where that is far off: that it was done is said. */
  const togglePin = (c: GridCard) =>
    orWaits<unknown>(
      c.workspace
        ? c.pinned
          ? unpin({ key: c.workspace.key })
          : pin({ key: c.workspace.key })
        : organize({ artifactId: c.page!.id as Id<'artifacts'>, pinned: !c.pinned }),
    ).then(
      () => say(pinnedSaid(!c.pinned)),
      (err) => (c.page && !c.workspace && refusal(err).code === 'not_found' ? say(deletedSaid(c.title)) : failed(err)),
    )
  const archiveIt = (c: GridCard) => {
    const { key, title } = c.workspace!
    orWaits(archive({ key })).then(() => sayArchived(title, () => unarchive({ key })), failed)
  }
  /** Asks, and deletes with the question still open. `leaving` is called as It is asked to, while the card is still in its place: it can be gone before It has answered. */
  const deleteIt = (c: GridCard, leaving?: () => void): Promise<boolean> => askDelete({ id: c.page!.id, title: c.title }, leaving)
  /** The card that comes into the place of one that leaves, or else the one before it. */
  const besideIt = (c: GridCard): GridCard | undefined => {
    const shown = shownNow.current
    const at = shown.findIndex((s) => s.key === c.key)
    return at < 0 ? undefined : (shown[at + 1] ?? shown[at - 1])
  }
  /** A card leaves the grid with the keys on it: they go to the one beside it. */
  const handOn = (next: GridCard | undefined) => {
    if (next) cardEl(grid.current, next.key)?.focus()
  }
  /** Hands the keys on from a card that its pin takes elsewhere in the grid, which stays where it is scrolled to. Answers whether it does. */
  const pinHandsOn = (c: GridCard): boolean => {
    const shown = shownNow.current
    const place = (cards: readonly GridCard[]) => cards.findIndex((s) => s.key === c.key)
    const goes =
      filter === 'pinned' ||
      place(shown) !==
        place(
          sorted(
            shown.map((s) => (s.key === c.key ? { ...s, pinned: !c.pinned } : s)),
            sort,
            liveFirst,
          ),
        )
    if (goes) handOn(besideIt(c))
    return goes
  }
  const canPin = (c: GridCard) => !c.workspace || pins
  const rowsFor = (c: GridCard, keys: boolean): MenuRow[] => [
    ...(c.workspace ? [{ label: 'Rename', run: () => setRenaming(c.key) }] : []),
    {
      label: 'Copy link',
      run: () => {
        backTo(c.key)
        void copyLink(c.href)
      },
    },
    ...(canPin(c)
      ? [
          {
            label: c.pinned ? 'Unpin' : 'Pin',
            run: () => {
              void togglePin(c)
              if (!keys || !pinHandsOn(c)) backTo(c.key)
            },
          },
        ]
      : []),
    c.workspace
      ? {
          label: 'Archive',
          run: () => {
            if (keys) handOn(besideIt(c))
            archiveIt(c)
          },
        }
      : {
          label: 'Delete',
          danger: true,
          run: async () => {
            let next: GridCard | undefined
            if (!(await deleteIt(c, () => (next = besideIt(c))))) backTo(c.key)
            else if (keys) handOn(next)
          },
        },
  ]

  // Closing a tray hides it, and so the focus, where it is on one of its buttons, goes back to the
  // button that opened it rather than to nowhere
  const closeTray = (from: HTMLElement) => {
    const open = from.closest('.page-card.is-menu-open')
    if (open?.contains(document.activeElement)) open.querySelector<HTMLElement>('.card-more')?.focus()
    setTray(null)
  }

  // The arrows move among the cards as they lie on the screen
  const keys = (e: ReactKeyboardEvent) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) || e.metaKey || e.ctrlKey || e.altKey) return
    const cards = [...(grid.current?.querySelectorAll<HTMLElement>('.card-preview') ?? [])]
    const at = cards.indexOf(document.activeElement as HTMLElement)
    if (at < 0) return
    const to = stepOf(cards, at, e.key)
    e.preventDefault()
    to?.focus()
  }

  pillAsks.current = { started, working: showWork }
  does.current = {
    menu: (c, at, keys) => setCardMenu({ key: c.key, at, keys }),
    tray: (c, opening) => setTray(opening ? c.key : null),
    renamed: (c, byKey) => {
      const next = besideIt(c)
      setRenaming(null)
      // Where the card stayed only for its name, it is gone now, and the keys go to the one beside it
      if (byKey) requestAnimationFrame(() => (cardEl(grid.current, c.key) ?? (next && cardEl(grid.current, next.key)))?.focus())
    },
    copy: (c, e) => {
      closeTray(e.currentTarget)
      void copyLink(c.href)
    },
    pin: (c, e) => {
      closeTray(e.currentTarget)
      keepPlace(c, e)
      if (e.detail === 0) pinHandsOn(c)
      void togglePin(c)
    },
    archive: (c, e) => {
      closeTray(e.currentTarget)
      keepPlace(c, e)
      if (e.detail === 0) handOn(besideIt(c))
      archiveIt(c)
    },
    remove: async (c, e) => {
      const from = e.currentTarget
      let next: GridCard | undefined
      const leaving = () => {
        next = besideIt(c)
        keepPlace(c, e, true)
      }
      if ((await deleteIt(c, leaving)) && e.detail === 0) handOn(next)
      closeTray(from)
    },
  }
  const typed = query.trim()
  const menuCard = cardMenu ? all.find((c) => c.key === cardMenu.key) : undefined
  const filtered = showing !== 'all' || app !== null
  const everything = () => {
    setBy(null)
    setShowing('all')
  }
  return (
    <>
      {all.length === 0 && showing !== 'archived' && !typed ? (
        // The way to what was archived is there with nothing else left to show too, under what is said to someone with no pages
        <DeletionStatus empty>{archivedCount > 0 && <ArchivedWay onShow={() => setShowing('archived')} />}</DeletionStatus>
      ) : (
        <main className="grid-view grid-view--pill">
          <PagesHeading />
          <NoneAloud none={showing !== 'archived' && shown.length === 0} query={query} filtered={filtered} />
          <DeletionStatus />
          <div className="grid-toolbar">
            <div className="grid-toolbar-left" ref={filters}>
              {/* biome-ignore lint/a11y/useSemanticElements: a row of toggles, which a fieldset would draw a box around */}
              <div className="grid-filters" role="group" aria-label="Filter by agent app">
                <button type="button" className={`grid-chip${!filtered ? ' grid-chip--active' : ''}`} aria-pressed={!filtered} onClick={everything}>
                  All
                </button>
                {agents.length > 1 &&
                  agents.map((a) => (
                    <button
                      key={a}
                      type="button"
                      className={`grid-chip${app === a ? ' grid-chip--active' : ''}`}
                      aria-pressed={app === a}
                      onClick={() => {
                        setBy(app === a ? null : a)
                        if (showing === 'archived') setShowing('all')
                      }}
                    >
                      {agentName(a)}
                    </button>
                  ))}
              </div>
              {/* biome-ignore lint/a11y/useSemanticElements: a row of toggles, which a fieldset would draw a box around */}
              <div className="grid-filters grid-states" role="group" aria-label="Filter by state">
                {FILTERS.filter((f) => f.id !== 'all').map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    data-by={f.id}
                    className={`grid-chip${showing === f.id ? ' grid-chip--active' : ''}`}
                    aria-pressed={showing === f.id}
                    onClick={() => setShowing(showing === f.id ? 'all' : f.id)}
                  >
                    {f.dot && <i className="grid-dot" data-dot={f.dot} data-lit={lit.has(f.id) ? '' : undefined} />}
                    {f.name}
                  </button>
                ))}
                {/* What was archived, by whichever agent app, once there is any. There for as long as it is shown, though the last of it was brought back */}
                {(showing === 'archived' || archivedCount > 0) && (
                  <button
                    type="button"
                    data-by="archived"
                    className={`grid-chip${showing === 'archived' ? ' grid-chip--active' : ''}`}
                    aria-pressed={showing === 'archived'}
                    onClick={() => {
                      setBy(null)
                      setShowing(showing === 'archived' ? 'all' : 'archived')
                    }}
                  >
                    Archived
                  </button>
                )}
              </div>
            </div>
            {/* What was archived has an order of its own, the most lately archived first, and none is offered over it */}
            {showing !== 'archived' && (
              <select className="grid-sort" aria-label={`Sort ${NOUN.many}`} value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
                {SORTS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          {showing === 'archived' ? (
            <Archived
              list={grid}
              onKeyDown={keys}
              query={query}
              none={<NoneFound query={query} filtered onClear={() => onQuery('')} onAll={everything} />}
              pages={pages}
              screens={screens}
            />
          ) : (
            <ul className="grid" ref={grid} onKeyDown={keys}>
              {shown.length === 0 && (
                <NoneFound query={query} filtered={filtered} onClear={() => onQuery('')} onAll={everything}>
                  {archivedCount > 0 && (
                    <button type="button" className="grid-empty-reset" onClick={() => showBy('archived')}>
                      Search Archived
                    </button>
                  )}
                  <button
                    type="button"
                    className="grid-empty-reset"
                    onClick={() => {
                      openPill({ words: typed })
                      onQuery('')
                    }}
                  >
                    Make it
                  </button>
                </NoneFound>
              )}
              {laid.map((c) =>
                c === null ? (
                  <Gap key="gap" />
                ) : (
                  <Card
                    key={c.key}
                    c={c}
                    onOpen={onOpen}
                    acts={acts}
                    open={tray === c.key}
                    renaming={renaming === c.key}
                    named={machineCount > 1}
                    pins={pins}
                  />
                ),
              )}
              {/* Over the cards for a moment as they change places by themselves (`usePlaces`) */}
              <li className="grid-shield" aria-hidden="true" />
            </ul>
          )}
        </main>
      )}
      {/* The pill floats over the grid's foot. What it says to someone who has started nothing is the grid's own to say */}
      {active && machines && (
        <StillPill machines={machines} screens={screens} now={pillAt} working={working} onWorking={pillActs.working} onStarted={pillActs.started} />
      )}
      {cardMenu && menuCard && (
        <Menu
          label={menuCard.title}
          at={cardMenu.at}
          onClose={() => setCardMenu(null)}
          opener={() => cardEl(grid.current, cardMenu.key)}
          rows={rowsFor(menuCard, cardMenu.keys)}
        />
      )}
      {asking}
    </>
  )
}

/** The place that a card has just left, kept empty (`usePlaces`). */
const Gap = () => <li className="grid-gap" aria-hidden="true" />

/** The way to what was archived where nothing else is left on Pages, and so no filters are over it. */
function ArchivedWay({ onShow }: { onShow: () => void }) {
  return (
    <p className="grid-foot">
      <button type="button" className="grid-archived" onClick={onShow}>
        Archived
      </button>
    </p>
  )
}

const NO_SCREENS: ScreenRow[] = []
/** The pill, drawn again for what it is given and not whenever the grid is, as with each letter typed into the search. */
const StillPill = memo(Pill)

/** Archiving: a box with its lid, drawn as the tray's other marks are. */
const ARCHIVE = (
  <svg
    viewBox="0 0 24 24"
    width="14"
    height="14"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <rect x="3" y="4" width="18" height="5" rx="1.5" />
    <path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4" />
  </svg>
)

const cardEl = (grid: HTMLElement | null, key: string): HTMLElement | null =>
  [...(grid?.querySelectorAll<HTMLElement>('.card-preview') ?? [])].find((el) => el.dataset.key === key) ?? null

/**
 * A card that goes by itself with the keys on it, as one that its agent deletes or that is archived
 * on another screen, hands them to the card that comes into its place, or else to the one before
 * it. A card goes too as the grid is hidden, under the page it opens or for another section, and that
 * hands nothing on. Where the pointer was at it, no other card is lifted for it.
 */
const cardHandsOn = (el: HTMLElement | null) => () => {
  if (!el || location.pathname !== '/') return
  // An archived card goes as it is brought back, by a button that each of them has in sight
  const its = el.querySelector('.card-back') ? '.card-back' : '.card-preview'
  if (its === '.card-preview' && !el.querySelector(':focus-visible')) return
  // The last of them has the shield of the grid after it, and no card
  handsOn(el, () => el.nextElementSibling?.querySelector<HTMLElement>(its) ?? el.previousElementSibling?.querySelector<HTMLElement>(its))()
}

/** What this browser keeps under a name, or nothing where it keeps nothing. */
function kept(name: string): string | null {
  try {
    return localStorage.getItem(name)
  } catch {
    return null
  }
}

/** How long a finger rests on a card before its menu opens. */
const HOLD_MS = 550

// The marks of a card's buttons, each the same one on every card
const COPY = <IconLink />
const PIN = <IconPin />
const BIN = <IconBin />
const CROSS = <IconX />
const MORE = <IconMore />

/** One card, of either grid: the picture, its marks and its tray, and under it the name and the line of who made it, where and when. Drawn again only where it says something else. */
export const Card = memo(function Card({
  c,
  onOpen,
  acts,
  open: trayOpen = false,
  renaming = false,
  bringBack,
  named = true,
  pins = false,
  plain = false,
}: {
  c: GridCard
  onOpen?: (page: PageCardRow) => void
  /** What it asks of its grid, where it has a tray of actions and a menu. */
  acts?: Acts
  /** Whether its tray is open, on a screen that cannot hover. */
  open?: boolean
  renaming?: boolean
  /** Brings it back, where it is archived: offered in the tray's place. */
  bringBack?: (c: GridCard, e: Press) => void
  /** Whether the cards come from more than one machine: a card names its machine only then, since the same name on every card says nothing. */
  named?: boolean
  /** Whether the backend pins workspaces. */
  pins?: boolean
  /** Whether it has no menu, and a cross to delete with, as where the backend has no workspaces. */
  plain?: boolean
}) {
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const held = useRef(false)
  const began = useRef({ x: 0, y: 0 })
  useEffect(() => () => clearTimeout(hold.current), [])
  // The click that ends a hold comes at once, and from some browsers none does: the next press, or Enter, is not taken for it
  const lifted = () => {
    clearTimeout(hold.current)
    if (held.current) hold.current = setTimeout(() => (held.current = false), HOLD_MS / 2)
  }
  // One that was archived goes by when that was, which is no news of its page
  const lately = useWithin(c.at, LIVE_MS)
  const live = lately && !bringBack
  // A page that its workspace has moved on from says which workspace it is from
  const from = c.from && `from ${theirs(c.from)}`
  const about = [c.app, useAgo(c.at), from, named ? c.machine : null].filter((part): part is string => Boolean(part))
  const said = c.state === 'needs' ? 'Needs you' : c.state === 'working' ? 'Working' : c.mark
  const open = (e: { preventDefault: () => void; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; button: number }) => {
    // A card is a link: one pressed with Ctrl, ⌘, Shift or Alt opens as the browser opens a link so, in a new tab or window or as a download, and Pages stays
    if (opensApart(e)) return
    e.preventDefault()
    // A finger that rested on it opened its menu, and opens nothing else as it lifts
    if (held.current) {
      held.current = false
      return
    }
    if (renaming) return
    if (c.page) onOpen?.(c.page)
    navigate(c.href)
  }
  /** What asks for its menu, on the picture and on the name alike: the right button, the menu key, or a finger that rests there. */
  const asks = acts &&
    !plain && {
      // Safari on an iPhone shows a menu of its own for a link that a finger rests on, unless it is told not to: this one opens alone
      style: { WebkitTouchCallout: 'none' as const },
      onContextMenu: (e: ReactMouseEvent<HTMLElement>) => {
        e.preventDefault()
        // Asked for with the keys, it opens at the card. A browser gives that a place too, the middle
        // of the card, and may say it of the mouse: what tells the two apart is the button, the right
        // one, or on a Mac the left one with Control. A finger or a pen that rests presses none either
        const r = e.currentTarget.getBoundingClientRect()
        const { pointerType } = e.nativeEvent as PointerEvent
        const keys = e.button !== 2 && !e.ctrlKey && pointerType !== 'touch' && pointerType !== 'pen'
        acts.menu(c, keys ? { x: r.left + 12, y: r.top + 12 } : { x: e.clientX, y: e.clientY }, keys)
      },
      onPointerDown: (e: ReactPointerEvent) => {
        if (e.pointerType !== 'touch') return
        const at = { x: e.clientX, y: e.clientY }
        began.current = at
        held.current = false
        clearTimeout(hold.current)
        hold.current = setTimeout(() => {
          held.current = true
          acts.menu(c, at, false)
        }, HOLD_MS)
      },
      // A finger that moves is scrolling, and asks for no menu
      onPointerMove: (e: ReactPointerEvent) => {
        if (Math.hypot(e.clientX - began.current.x, e.clientY - began.current.y) > 8) clearTimeout(hold.current)
      },
      onPointerUp: lifted,
      onPointerCancel: lifted,
    }
  const trayId = `card-actions-${c.key}`
  return (
    <li ref={cardHandsOn} className={`card page-card${trayOpen ? ' is-menu-open' : ''}`} data-state={c.state}>
      {/* The agent's sentence is cut to the picture's width, and told whole to a pointer that rests on it, as the name under it is. Not on the link, whose name has it already */}
      <div className="card-frame-box" title={c.sentence ?? undefined}>
        <a
          // `cover` is the name every card's link has had, which scripts find a page's card by
          className={`cover card-preview${c.sentence || c.mark ? ' card-preview--said' : ''}`}
          href={c.href}
          data-key={c.key}
          // Named for the page, how it stands, and what its badges say, which a name in place of the link's content would hide
          aria-label={[
            theirs(c.title),
            c.pinned ? 'Pinned' : null,
            said,
            c.sentence && theirs(c.sentence),
            c.unseen ? 'Finished' : null,
            live ? 'live' : null,
            c.pending > 0 ? `${c.pending} waiting` : null,
          ]
            .filter(Boolean)
            .join(', ')}
          onClick={open}
          {...asks}
        >
          {c.picture ? (
            <PageCover page={c.picture} agent={c.agent} />
          ) : c.words.length === 0 ? (
            <StandIn id={c.id} agent={c.agent} />
          ) : (
            <span className="card-words" data-live={c.state === 'working' ? '' : undefined}>
              {c.words.map((line, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a few lines, in their order
                <span key={i} dir="auto">
                  {line}
                </span>
              ))}
            </span>
          )}
          {live && <span className="card-live">live</span>}
          {c.pending > 0 && (
            <span className="badge card-badge" title={`${c.pending} waiting for your agent`}>
              {c.pending > 9 ? '9+' : c.pending}
              <span className="offscreen"> waiting</span>
            </span>
          )}
          {c.sentence ? (
            <span className="card-state">
              <i />
              <span dir="auto">{c.sentence}</span>
            </span>
          ) : (
            c.mark && (
              <span className="card-state" data-mark={c.mark} data-failed={c.failed ? '' : undefined}>
                {(c.mark === 'Working' || c.failed) && <i />}
                <span>{c.mark}</span>
              </span>
            )
          )}
        </a>
        {bringBack ? (
          <button type="button" className="card-back" onClick={(e) => bringBack(c, e)}>
            Bring back
          </button>
        ) : (
          acts && (
            <span className="tray card-actions" id={trayId}>
              <button type="button" className="card-action" title="Copy link" aria-label={`Copy link to ${theirs(c.title)}`} onClick={(e) => acts.copy(c, e)}>
                {COPY}
              </button>
              {(!c.workspace || pins) && (
                <button
                  type="button"
                  className="card-action"
                  data-on={c.pinned || undefined}
                  title={c.pinned ? 'Unpin' : 'Pin'}
                  aria-label={`${c.pinned ? 'Unpin' : 'Pin'} ${theirs(c.title)}`}
                  onClick={(e) => acts.pin(c, e)}
                >
                  {PIN}
                </button>
              )}
              {c.workspace ? (
                <button type="button" className="card-action" title="Archive" aria-label={`Archive ${theirs(c.title)}`} onClick={(e) => acts.archive(c, e)}>
                  {ARCHIVE}
                </button>
              ) : (
                <button
                  type="button"
                  className="card-action card-action--danger"
                  title="Delete"
                  aria-label={`Delete ${theirs(c.title)}`}
                  onClick={(e) => acts.remove(c, e)}
                >
                  {plain ? CROSS : BIN}
                </button>
              )}
            </span>
          )
        )}
      </div>
      <div className="caption card-body">
        <div className="card-text">
          {renaming && c.workspace ? (
            <Rename w={c.workspace} onDone={(byKey) => acts?.renamed(c, byKey)} />
          ) : (
            // The title opens the page as its picture does: it is what a person reads, and so what they press. Not a second stop for the keyboard, which has the picture's
            <a href={c.href} className="card-title" title={c.title} tabIndex={-1} onClick={open} {...asks}>
              {/* A pin before the name of a pinned card, and the dot of one that finished unseen beside it */}
              {c.pinned && (
                <span className="card-pin" role="img" aria-label="Pinned">
                  {PIN}
                </span>
              )}
              {c.unseen && <i className="card-unseen" />}
              {/* Laid out the way its language is read, so that it is its end that is cut */}
              <span dir="auto">{c.title}</span>
            </a>
          )}
          {/* Who made it, when, and where, and the display it is on, which are cut short in turn from the last where there is no room: the whole of it is in the line's title */}
          <span className="card-meta card-sub" title={[...about, c.screen ?? ''].filter(Boolean).map(theirs).join(' · ')}>
            {about.flatMap((part, i) =>
              i === 0
                ? [
                    <span key={part} dir="auto">
                      {part}
                    </span>,
                  ]
                : [
                    ' ',
                    <span key={`by-${part}`} className="card-sep">
                      {'·\u00a0'}
                    </span>,
                    <span key={part} dir="auto" className={part === c.machine ? 'card-where' : part === from ? 'card-from' : undefined}>
                      {part}
                    </span>,
                  ],
            )}
            {c.screen && (
              <span className="card-screen">
                <Glyph name="display" size={12} />
                <span dir="auto">{c.screen}</span>
              </span>
            )}
          </span>
        </div>
        {/* A screen that cannot hover is shown this in place of the tray, which it opens. Opened from the keyboard, it takes the focus to the first action */}
        {acts && !bringBack && (
          <button
            type="button"
            className="card-more"
            title="More"
            aria-label={`More for ${theirs(c.title)}`}
            aria-expanded={trayOpen}
            aria-controls={trayId}
            onClick={(e) => {
              const opening = !trayOpen
              acts.tray(c, opening)
              if (opening && e.detail === 0) {
                const first = e.currentTarget.closest('.page-card')?.querySelector<HTMLElement>('.card-action')
                requestAnimationFrame(() => first?.focus())
              }
            }}
          >
            {MORE}
          </button>
        )}
      </div>
    </li>
  )
})

/**
 * A workspace's name changed on its card: Enter keeps it, and so does leaving the field for
 * something else, and Escape leaves it as it was. Left by a key, the keys go back to the card, and
 * by a press they are where it was pressed. The field hidden with the grid, as when an agent
 * brings a page up, is no choice of the person's: it stays, with what was typed, for when the grid
 * is back. It ends with its card, as where the workspace is archived on another screen.
 */
function Rename({ w, onDone }: { w: { key: string; title: string }; onDone: (byKey: boolean) => void }) {
  const rename = useMutation(api.workspaces.rename)
  const [name, setName] = useNameField(w.title, () => done(false, true))
  const field = useRef<HTMLInputElement>(null)
  const over = useRef(false)
  useLayoutEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [])
  const done = (keeps: boolean, byKey: boolean) => {
    if (over.current) return
    over.current = true
    const clean = name.trim()
    if (keeps && clean && clean !== w.title) giveName(rename, w.key, clean, w.title)
    onDone(byKey)
  }
  return (
    <input
      ref={field}
      className="card-title"
      aria-label="Page name"
      dir="auto"
      value={name}
      maxLength={200}
      onChange={(e) => setName(e.target.value)}
      onBlur={(e) => e.currentTarget.checkVisibility?.() !== false && done(true, false)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (composing(e)) return
        if (e.key === 'Enter') {
          e.preventDefault()
          done(true, true)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          done(false, true)
        }
      }}
    />
  )
}

/** What the pages that were archived are drawn from. `none` is what is said where there is nothing to draw. */
interface ArchivedOf {
  list: RefObject<HTMLUListElement | null>
  query: string
  none: ReactNode
  pages: readonly PageCardRow[]
  screens: readonly ScreenRow[]
}

/**
 * The pages that were archived, the most lately archived first, a few at a time: each opens as any
 * card does, and can be brought back. The search and the arrows go over them as over any cards.
 */
function Archived({ onKeyDown, ...of }: ArchivedOf & { onKeyDown: (e: ReactKeyboardEvent) => void }) {
  const { list } = of
  const [upTo, setUpTo] = useState(1)
  // Whether the next few were asked for with the keys, which More had: they go to the first of those as they come
  const byKeys = useRef(false)
  const more = (keys: boolean) => {
    byKeys.current = keys
    setUpTo((n) => n + 1)
  }
  const come = useCallback(
    (first: string) => {
      if (!byKeys.current) return
      byKeys.current = false
      if (document.activeElement === document.body) cardEl(list.current, first)?.focus()
    },
    [list],
  )
  return (
    <ul className="grid" ref={list} onKeyDown={onKeyDown}>
      {/* What is looked for may be among those not asked for yet, so a search asks for them all */}
      <ArchivedPage {...of} cursor={null} left={of.query.trim() ? Number.POSITIVE_INFINITY : upTo} before={0} onMore={more} onCome={come} />
      <li className="grid-shield" aria-hidden="true" />
    </ul>
  )
}

/** A few of them, from `cursor` on, and after them the next few, for as long as any are `left` to draw. `before` is how many cards there are already. */
function ArchivedPage({
  cursor,
  left,
  before,
  onMore,
  onCome,
  ...of
}: ArchivedOf & {
  cursor: string | null
  left: number
  before: number
  /** Told whether More was pressed with the keys. */
  onMore: (keys: boolean) => void
  /** Told the first card of those after `cursor`, once they are drawn. */
  onCome: (first: string) => void
}) {
  // As many as it was first asked for: begun or let go of, a search asks for nothing anew that is there already
  const [numItems] = useState(cursor !== null && of.query.trim() ? ARCHIVED_MOST : ARCHIVED_PAGE)
  const said = useQuery(api.workspaces.archived, { cursor, numItems }) as { workspaces: WorkspaceCardRow[]; next: string | null } | undefined
  // One brought back moves where the next few begin, and they are asked for again: until they are given, those that were there stay
  const had = useRef(said)
  if (said) had.current = said
  const got = said ?? had.current
  const unarchive = useMutation(api.workspaces.unarchive)
  const { user } = useSession()
  const [seen] = useState(() => seenKept(serverNow(), user))
  const unreachable = useUnreachable()
  const first = got?.workspaces[0]?.key
  useLayoutEffect(() => {
    if (cursor !== null && first) onCome(workspaceCard(first))
  }, [cursor, first, onCome])
  const { pages, screens, query } = of
  const heard = useHeardOf(undefined, got?.workspaces)
  const are = useSameCards(
    useMemo(() => {
      const faces = new Map(pages.map((p) => [p.slug, p]))
      // An archived page says nothing of its state: it is drawn at rest, by when it was archived
      return (got?.workspaces ?? []).map((w) => ({
        ...cardOfWorkspace(w, (w.face && faces.get(w.face.slug)) ?? null, screens, heard, seen),
        unseen: false,
        at: w.archivedAt ?? w.updatedAt,
      }))
    }, [got, pages, screens, heard, seen]),
  )
  const cards = useMemo(() => are.filter((c) => found(c, query)), [are, query])
  const { laid, keepPlace } = usePlaces(of.list, cards, query)
  const bringBack = useCallback(
    (c: GridCard, e: Press) => {
      keepPlace(c, e)
      void orWaits(unarchive({ key: c.id })).then(
        () => say(backSaid(c.title)),
        (err) => say(refusal(err).message, 'error'),
      )
    },
    [keepPlace, unarchive],
  )
  if (!got)
    return unreachable ? (
      <li className="grid-empty">
        <p className="grid-empty-line">{awaySaid('What you archived is shown')}</p>
      </li>
    ) : null
  const drawn = before + cards.length
  return (
    <>
      {laid.map((c) => (c === null ? <Gap key="gap" /> : <Card key={c.key} c={c} bringBack={bringBack} />))}
      {!got.next ? (
        drawn === 0 && of.none
      ) : left > 1 ? (
        <ArchivedPage {...of} cursor={got.next} left={left - 1} before={drawn} onMore={onMore} onCome={onCome} />
      ) : (
        <li className="grid-more">
          <button type="button" className="grid-archived" onClick={(e) => onMore(e.detail === 0)}>
            More
          </button>
        </li>
      )}
    </>
  )
}
