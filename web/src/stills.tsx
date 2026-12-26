// The still pictures of pages that their cards on the grid show, and the drawing of them.
//
// A card runs nothing. It shows the newest picture of its page that the backend has, and its cover
// where it has none (pictures.ts): one of the page as it is now, at its newest version and the
// revision of its state, or else one of the page as it was, until a newer one is drawn. Every
// screen of the person's that shows a grid is told of the same pictures, and asks for the files of
// those its cards on the screen or near it show (still-files.ts).
//
// A picture is drawn here, in a browser where the person has the page open, while it is open, in
// front and in view; and for a card on the grid, or near it, only where the machine It runs on
// cannot draw the page (`Undrawn`). It is drawn by a still copy, which is It's own document and not
// the page: it reads the page's first document as text, takes out of it everything that could run,
// load from elsewhere or lead anywhere, puts in the page's kept state where the page says, and
// draws what is left (packages/runtime/src/still.ts). None of the page's scripts run in it. It is
// framed out of sight, given the kept state once, and taken away once it has drawn the picture,
// said why it could not, had its time, or is no longer wanted: the page closed or put behind, the
// tab hidden, the display locked, the pairing ended, or another showing of the page in its place.
import { CHANNEL_VERSION, contentPort, type PageToSite, PICTURE, type SiteToPage, STILL_SANDBOX, TAKES } from '@it/protocol'
import { useConvex, useQuery } from 'convex/react'
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { usePageList } from './lately'
import { api, displayKey, type Id, note, useBackendTakes, usePath } from './lib'
import type { LiveState } from './live'
import { useKept } from './quietly'
import { StillFiles } from './still-files'

/**
 * Where pages are shown from: the port after the site's own, on the machine the site itself was
 * reached at and by the same name, so that a page is reached wherever the site is.
 */
export const pagesPort = () => contentPort(Number(location.port) || (location.protocol === 'https:' ? 443 : 80))
export const pages = () => `${location.protocol}//${location.hostname}:${pagesPort()}`

type Scheme = 'light' | 'dark'
interface Kept {
  artifactId: Id<'artifacts'>
  scheme: Scheme
  file: Id<'pictureFiles'>
  type: string
  /** Whether it is of the page as it is now. A backend that gives only those says nothing of it. */
  current?: boolean
  /** The version of the page it is of, where the cards ask for those of their own pages. */
  version?: number
}
const isCurrent = (k: Kept) => k.current !== false
/**
 * Where this display stands with pictures: it shows and makes them (`on`), it shows and makes none,
 * being locked or with a backend from before them (`off`), or what there is is being asked for
 * again, as when the connection came back (`loading`), while the pictures known last are shown.
 */
type Mode = 'on' | 'off' | 'loading'

const LIGHT = '(prefers-color-scheme: light)'
const schemeNow = (): Scheme => (window.matchMedia?.(LIGHT).matches ? 'light' : 'dark')
const hearScheme = (hear: () => void) => {
  const query = window.matchMedia?.(LIGHT)
  // A browser that cannot say when the scheme changes is asked again whenever the card is drawn
  if (typeof query?.addEventListener !== 'function') return () => {}
  query.addEventListener('change', hear)
  return () => query.removeEventListener('change', hear)
}
/** Whether this screen shows pages as light or as dark, as it is now and as it changes. */
const useScheme = (): Scheme => useSyncExternalStore(hearScheme, schemeNow)
const hearVisibility = (hear: () => void) => {
  document.addEventListener('visibilitychange', hear)
  return () => document.removeEventListener('visibilitychange', hear)
}
/** Whether this tab can be seen, as it is now and as that changes. */
export const useVisible = (): boolean => useSyncExternalStore(hearVisibility, () => document.visibilityState === 'visible')

/**
 * Of a page's pictures, the one of the page as it is now, drawn in the scheme this screen shows or
 * else in the other; and where there is none of the page as it is now, the one of it as it was, in
 * the same order. What it shows now comes before how it is drawn. Exported for tests.
 */
export const pick = (kept: Kept[] | undefined, scheme: Scheme): Kept | undefined => {
  const now = kept?.filter(isCurrent)
  const from = now?.length ? now : kept
  return from?.find((k) => k.scheme === scheme) ?? from?.[0]
}

/** Whether a picture of the page as it is now in this screen's scheme is kept: only that keeps a screen from drawing one, and any other is shown meanwhile. Exported for tests. */
export const drawnNow = (kept: Kept[] | undefined, scheme: Scheme): boolean => kept?.some((k) => k.scheme === scheme && isCurrent(k)) === true

/** Cards that ask of their pages in one question, for as long as any of them is wanted. */
interface Lot {
  pages: string[]
  wanted: number
  begun: boolean
  stop: () => void
}
/** The cards of one panel, watched as one for coming to within a few screens: the page of each, and what ends its asking while it asks. */
interface Watched {
  by: IntersectionObserver | null
  cards: Map<Element, { artifactId: string; within?: boolean; forgo?: () => void }>
}
/** Ends the asking of a card, where it asks. It is taken off the card first, so that it is never ended twice. */
const forgo = (its: { forgo?: () => void } | undefined): void => {
  const end = its?.forgo
  if (!its || !end) return
  its.forgo = undefined
  end()
}
/** How many screens from it, above or below, a card asks which picture its page has: further than its file is wanted from, so that it is known by then. */
const ASKS_WITHIN = 3
/** How long a card further off than its file is wanted from waits before it asks, so that what is on the screen is drawn first. */
const FAR_MS = 400
/** Whether a card that has come to within a few screens is within one, as far as its file is wanted from. */
const atHand = ({ boundingClientRect: at, rootBounds: all }: IntersectionObserverEntry): boolean => {
  if (!all) return true
  const further = (all.height / (2 * ASKS_WITHIN + 1)) * (ASKS_WITHIN - 1)
  return at.bottom > all.top + further && at.top < all.bottom - further
}

/**
 * What each card was told last of its page's pictures, kept while the card is away from the screen
 * or a page is open over the grid. Cards that come near together ask together, a few in one
 * question, and each hears of its own page alone, so that no other is drawn again for it.
 */
class Told {
  private readonly pages = new Map<string, Kept[]>()
  private readonly hearers = new Map<string, Set<() => void>>()
  private readonly watched = new Map<Element | null, Watched>()
  private filling: Lot | undefined
  /** The questions that are asked now. */
  private readonly asking = new Set<Lot>()

  constructor(
    /** Asks of these pages, and goes on hearing of them until what it gives back is called. */
    private readonly ask: (artifactIds: string[], hear: (said: Kept[]) => void) => () => void,
    /** Called with the files of every picture known, whenever that is another. */
    private readonly changed: (files: ReadonlySet<string>) => void,
  ) {}

  get(artifactId: string): Kept[] | undefined {
    return this.pages.get(artifactId)
  }

  hear(artifactId: string, fn: () => void): () => void {
    const set = this.hearers.get(artifactId) ?? new Set()
    this.hearers.set(artifactId, set.add(fn))
    return () => void (set.delete(fn) && set.size === 0 && this.hearers.get(artifactId) === set && this.hearers.delete(artifactId))
  }

  /** Asks for the pictures of this card's page for as long as it is within a few screens in its panel, until what this gives back is called. `first` is called where the card is one of the first of a grid. */
  watch(artifactId: string, card: Element, panel: Element | null, first: () => void): () => void {
    let w = this.watched.get(panel)
    if (!w) {
      const cards: Watched['cards'] = new Map()
      const heard = (entries: IntersectionObserverEntry[]) => {
        const far: Element[] = []
        for (const entry of entries) {
          const its = cards.get(entry.target)
          if (!its) continue
          its.within = entry.isIntersecting
          if (!its.within) forgo(its)
          else if (atHand(entry)) its.forgo ??= this.want(its.artifactId)
          else far.push(entry.target)
        }
        if (far.length === 0) return
        setTimeout(() => {
          for (const card of far) {
            const its = cards.get(card)
            if (its?.within) its.forgo ??= this.want(its.artifactId)
          }
        }, FAR_MS)
      }
      const by = typeof IntersectionObserver === 'function' ? new IntersectionObserver(heard, { root: panel, rootMargin: `${ASKS_WITHIN * 100}% 0px` }) : null
      w = { by, cards }
      this.watched.set(panel, w)
    }
    const { by, cards } = w
    // The first cards of a grid ask as they are drawn: the browser says where they are only once the whole grid is, which on a slow device is long after
    cards.set(card, { artifactId, forgo: by && cards.size < 2 * PICTURE.cardsAtOnce ? this.want(artifactId) : undefined })
    if (by && cards.size <= PICTURE.cardsAtOnce) first()
    by?.observe(card)
    return () => {
      const its = cards.get(card)
      cards.delete(card)
      by?.unobserve(card)
      if (cards.size === 0) {
        by?.disconnect()
        this.watched.delete(panel)
      }
      forgo(its)
    }
  }

  /** The pictures of this page are asked for until what this gives back is called. */
  private want(artifactId: string): () => void {
    let lot = this.filling
    if (!lot) {
      const fresh: Lot = { pages: [], wanted: 0, begun: false, stop: () => {} }
      lot = this.filling = fresh
      // A moment later, so that the cards drawn together ask together
      queueMicrotask(() => this.begin(fresh))
    }
    const its = lot
    its.wanted += 1
    if (!its.pages.includes(artifactId)) its.pages.push(artifactId)
    if (its.pages.length >= PICTURE.cardsAtOnce) this.begin(its)
    return () => {
      its.wanted -= 1
      if (its.wanted === 0) its.stop()
    }
  }

  private begin(lot: Lot): void {
    if (this.filling === lot) this.filling = undefined
    if (lot.begun || lot.wanted === 0) return
    lot.begun = true
    this.asking.add(lot)
    const end = this.ask(lot.pages, (said) => {
      for (const id of lot.pages)
        this.tell(
          id,
          said.filter((k) => k.artifactId === id),
        )
    })
    lot.stop = () => {
      this.asking.delete(lot)
      end()
    }
  }

  private tell(artifactId: string, kept: Kept[]): void {
    // Told the same again, as each time its card comes back near the screen
    if (JSON.stringify(this.pages.get(artifactId)) === JSON.stringify(kept)) return
    this.pages.set(artifactId, kept)
    for (const fn of [...(this.hearers.get(artifactId) ?? [])]) fn()
    this.sayFiles()
  }

  /**
   * Lets go of what was told of every page that is not among these, which are all there are: a page
   * that was deleted while its card was far from the screen is asked about by nobody any more, so
   * nothing else would say that its picture is nobody's. One that a card is still there for is not
   * let go of here, as its question tells it. And of every version newer than its page is at by
   * these, which was taken back: once another is published after it, it would pass for the page as
   * it was. Not where the page is asked about now, which its question tells of sooner than a list.
   */
  only(there: ReadonlyMap<string, number | null>): void {
    const asked = new Set([...this.asking].flatMap((lot) => lot.pages))
    let less = false
    for (const [id, kept] of [...this.pages]) {
      const at = there.get(id)
      const hearers = this.hearers.get(id)
      const left = at === undefined ? (hearers ? kept : []) : at === null || asked.has(id) ? kept : kept.filter((k) => (k.version ?? 0) <= at)
      if (left.length === kept.length && (left.length > 0 || at !== undefined || hearers)) continue
      if (left.length > 0) this.pages.set(id, left)
      else this.pages.delete(id)
      for (const fn of [...(hearers ?? [])]) fn()
      less = true
    }
    if (less) this.sayFiles()
  }

  private sayFiles(): void {
    this.changed(new Set([...this.pages.values()].flat().map((k) => k.file as string)))
  }

  clear(): void {
    this.pages.clear()
  }
}

interface Stills {
  mode: Mode
  /** The pictures known last, by page. */
  index: ReadonlyMap<string, Kept[]>
  /** Where the cards ask for the pictures of their own pages: what each was told last, in the place of `index`. */
  told?: Told
  files: StillFiles | null
  /** Whether the backend lets a grid draw what the machine cannot. */
  grid?: boolean
}
const NONE: ReadonlyMap<string, Kept[]> = new Map()
/** How long the cards have been shown again before the pictures of every page are asked for, where some are known. */
const SETTLED_MS = 2000
/** How long after the pictures of some cards could not be asked for they are asked for again: twice as long each time that fails too, up to the most. */
const ASK_AGAIN_MS = 5000
const ASK_AGAIN_MOST_MS = 60_000
/** Exported for tests, which give a card the pictures they mean it to have. */
export const StillsContext = createContext<Stills>({ mode: 'off', index: NONE, files: null })

/**
 * Every screen of the person's that shows a grid is told of the same pictures. Made afresh for
 * each pairing: everything held goes when the pairing ends, and when the display is locked.
 */
export function StillsProvider({ children }: { children: ReactNode }) {
  const convex = useConvex()
  const takes = useBackendTakes(TAKES.stills)
  const grid = useBackendTakes(TAKES.gridStills)
  // The pictures of pages as they were too, where the backend gives them, so that a card keeps the one it has until a newer one is drawn
  const older = useBackendTakes(TAKES.stillsOlder)
  // Not while a page or a workspace has the window, which shows no card, where the open page can ask for
  // what is kept of it alone. Every change to any page's state has this worked out again for all of the
  // pages, and until it has been the open page is sent nothing of the change. The cards keep the pictures
  // known last, and are told of any newer once they have been shown again for a moment (`settled`)
  const ofPage = useBackendTakes(TAKES.picturesOfPage)
  const covered = /^\/[pw]\/[^/]+$/.test(usePath()) && ofPage
  const locked = Boolean(useKept(api.displays.mine, { key: displayKey() }, true)?.lockedTo)
  const [settled, setSettled] = useState(true)
  // The cards ask for those of their own pages where the backend takes that, and nothing is asked of all of them
  const cards = useBackendTakes(TAKES.picturesOfCards) && ofPage && older
  const said = useKept(api.pictures.index, takes && !covered && settled && !cards ? { displayKey: displayKey(), ...(older ? { older } : {}) } : 'skip', true) as
    | Kept[]
    | null
    | undefined
  const [files] = useState(
    () => new StillFiles((ids) => convex.query(api.pictures.files, { displayKey: displayKey(), files: ids as Id<'pictureFiles'>[] }), PICTURE.filesAtOnce),
  )
  useEffect(() => () => files.clear(), [files])
  const [told] = useState(
    () =>
      new Told(
        (artifactIds, hear) => {
          let stop = () => {}
          let again: ReturnType<typeof setTimeout> | undefined
          let wait = ASK_AGAIN_MS
          // The client takes the end of an asking once only, and one that failed is ended already where its cards leave before it is asked anew
          const end = () => {
            const was = stop
            stop = () => {}
            was()
          }
          const begin = () => {
            const asked = convex.watchQuery(api.pictures.ofCards, { artifactIds: artifactIds as Id<'artifacts'>[] })
            const read = () => {
              try {
                const said = asked.localQueryResult() as Kept[] | undefined
                if (!said) return
                wait = ASK_AGAIN_MS
                hear(said)
              } catch (err) {
                // Refused, or too much for the backend just then: the cards keep what they were told last, and it is asked anew a little later, and later each time that fails too
                note('the pictures of some cards could not be asked for', err instanceof Error ? err.name : undefined)
                end()
                clearTimeout(again)
                again = setTimeout(begin, wait)
                wait = Math.min(2 * wait, ASK_AGAIN_MOST_MS)
              }
            }
            stop = asked.onUpdate(read)
            read()
          }
          begin()
          return () => {
            clearTimeout(again)
            end()
          }
        },
        (known) => files.keepOnly(known),
      ),
  )
  const known = useRef<ReadonlyMap<string, Kept[]>>(NONE)
  const mode: Mode = !takes || locked || said === null ? 'off' : cards ? 'on' : said === undefined ? 'loading' : 'on'
  const index = useMemo(() => {
    if (mode === 'off') return NONE
    if (!said) return known.current
    const by = new Map<string, Kept[]>()
    for (const k of said) by.set(k.artifactId, [...(by.get(k.artifactId) ?? []), k])
    return by
  }, [mode, said])
  known.current = index
  // Somebody back at the cards may press another at once, and the page it opens is sent nothing either
  // until the list is worked out. Where no picture is known the cards have none to show, and it is asked for at once
  useEffect(() => {
    if (covered || known.current.size === 0) return setSettled(!covered)
    const timer = window.setTimeout(() => setSettled(true), SETTLED_MS)
    return () => clearTimeout(timer)
  }, [covered])
  // A locked display, or one whose backend says nothing of pictures, holds none. Otherwise what
  // is no longer a page's newest picture is let go of, once what there is now is known
  useEffect(() => {
    if (mode === 'off') {
      files.clear()
      told.clear()
    } else if (mode === 'on' && !cards) files.keepOnly(new Set([...index.values()].flat().map((k) => k.file as string)))
  }, [mode, index, files, told, cards])
  const there = usePageList(true)
  useEffect(() => {
    if (there) told.only(new Map(there.map((page) => [page.id, page.version])))
  }, [there, told])
  const value = useMemo(() => ({ mode, index, told: cards && mode === 'on' ? told : undefined, files, grid }), [mode, index, told, cards, files, grid])
  return <StillsContext.Provider value={value}>{children}</StillsContext.Provider>
}

/** The panel a card scrolls in: the nearest element around it that scrolls up and down, or none where the page itself does. */
export function scrollerOf(el: Element): Element | null {
  for (let at = el.parentElement; at && at !== document.documentElement && at !== document.body; at = at.parentElement)
    if (/^(auto|scroll|overlay)$/.test(getComputedStyle(at).overflowY)) return at
  return null
}

/**
 * Whether a card is on the screen or within a screen of it, above or below, as the panel it
 * scrolls in shows it. The card as a whole is watched, and against that panel, so that its
 * picture is drawn a screen before it comes into view however the grid is laid out. Only the
 * browser says that it has gone from there: a grid that is hidden, as Pages is under a page, comes
 * back with its pictures as they were. `also` is told of the card and its panel for as long as it is
 * watched, and may say that it is there before the browser does.
 */
function useNear(el: { current: Element | null }, on: boolean, also?: (card: Element, panel: Element | null, there: () => void) => () => void): boolean {
  const [near, setNear] = useState(false)
  useEffect(() => {
    const at = el.current
    if (!on || !at || typeof IntersectionObserver !== 'function') {
      setNear(false)
      return
    }
    const card = at.closest('.page-card') ?? at
    const panel = scrollerOf(card)
    const seen = new IntersectionObserver(([entry]) => setNear(entry?.isIntersecting === true), { root: panel, rootMargin: '100% 0px' })
    seen.observe(card)
    const end = also?.(card, panel, () => setNear(true))
    return () => {
      seen.disconnect()
      end?.()
    }
  }, [el, on, also])
  return near
}

/**
 * How many of the screen's own points wide an element is drawn, and again whenever that changes:
 * as the card is laid out anew, as the window is made larger or smaller, and as it is moved to a
 * screen of another density. At most once a frame, and 0 until it is known.
 */
function useDeviceWidth(el: { current: Element | null }, on: boolean): number {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const at = el.current
    if (!on || !at) return
    let frame = 0
    const measure = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => setWidth(Math.round(at.getBoundingClientRect().width * (window.devicePixelRatio || 1))))
    }
    measure()
    const sized = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    sized?.observe(at)
    // A window moved to a screen of another density keeps its size and changes how many points it is
    let dense: MediaQueryList | undefined
    const watchDensity = () => {
      dense?.removeEventListener?.('change', onDensity)
      dense = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
      dense?.addEventListener?.('change', onDensity)
    }
    const onDensity = () => {
      watchDensity()
      measure()
    }
    watchDensity()
    return () => {
      cancelAnimationFrame(frame)
      sized?.disconnect()
      dense?.removeEventListener?.('change', onDensity)
    }
  }, [el, on])
  return width
}

/**
 * A page's picture for its card, which goes with the page: a card that goes over to another page, as
 * a workspace's does once its agent shows another or the one it showed is deleted, starts with
 * nothing of the page before it. `version` is the page's newest, as the card's list has it.
 */
export function StillPicture({ artifactId, version }: { artifactId: string; version?: number }) {
  return <PictureOf key={artifactId} artifactId={artifactId} version={version} />
}

/**
 * The newest still picture of a page, for its card, drawn on a canvas while the card is on the
 * screen or near it, and nothing where there is none. Its file is asked for only then, and the
 * card is drawn the moment it comes, whatever else is drawn again or not; the picture drawn before
 * stays until then. A canvas that leaves the screen gives back what it was drawn on, and one that
 * has left is not drawn on.
 */
function PictureOf({ artifactId, version }: { artifactId: string; version?: number }) {
  const { index, told, files, mode, grid } = useContext(StillsContext)
  const scheme = useScheme()
  const hearOwn = useCallback((hear: () => void) => (told ? told.hear(artifactId, hear) : () => {}), [told, artifactId])
  const own = useSyncExternalStore(hearOwn, () => told?.get(artifactId))
  // What a card was told before it left the screen is shown as it comes back, but for a version that has been taken back since
  const known = told ? own?.filter((k) => !(k.version !== undefined && version !== undefined && k.version > version)) : index.get(artifactId)
  const kept = pick(known, scheme)
  const canvas = useRef<HTMLCanvasElement>(null)
  // A card that asks for itself is watched before it is known whether there is a picture
  const mark = useRef<HTMLSpanElement>(null)
  const asks = useMemo(
    () => told && ((card: Element, panel: Element | null, there: () => void) => told.watch(artifactId, card, panel, there)),
    [told, artifactId],
  )
  const near = useNear(told ? mark : canvas, told !== undefined || kept !== undefined, asks)
  const file = near && kept ? (kept.file as string) : null
  const type = kept?.type ?? ''
  const subscribe = useCallback((hear: () => void) => (files && file ? files.subscribe(file, hear) : () => {}), [files, file])
  const blob = useSyncExternalStore(subscribe, () => (files && file ? files.get(file) : undefined))
  useEffect(() => {
    if (!files || !file) return
    files.want({ file, type })
    return () => files.forgo(file)
  }, [files, file, type])
  const [drawn, setDrawn] = useState<Blob | null>(null)
  const across = useDeviceWidth(canvas, blob !== undefined)
  useEffect(() => {
    const el = canvas.current
    // Its canvas went with the last picture there was: the next begins on an empty one
    if (!el) return setDrawn(null)
    if (!file) {
      el.width = 0
      el.height = 0
      setDrawn(null)
      return
    }
    // A newer picture on its way: the one drawn before is shown until it comes
    if (!blob || across === 0) return
    let current = true
    // Decoded once, straight to as many points as the card has on the screen, and drawn on it as it is:
    // one resampling, and none by the browser after it. Never larger than a picture is drawn
    const width = Math.max(1, Math.min(PICTURE.width, across))
    if (drawn === blob && el.width === width) return
    const height = Math.round((width * PICTURE.height) / PICTURE.width)
    void (async () => {
      const bitmap = await createImageBitmap(blob, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' }).catch(() => null)
      if (!bitmap) return
      // Left the screen, another picture or another size since it was asked for: it is not drawn
      if (!current) return bitmap.close()
      el.width = width
      el.height = height
      el.getContext('2d')?.drawImage(bitmap, 0, 0)
      bitmap.close()
      setDrawn(blob)
    })()
    return () => {
      current = false
    }
  }, [file, blob, across, drawn])
  // One of the page as it was is shown until a newer one is drawn, here too where the machine cannot
  const undrawn = grid && mode === 'on' && (!told || own !== undefined) && !(kept && isCurrent(kept)) && (
    <Undrawn artifactId={artifactId as Id<'artifacts'>} scheme={scheme} />
  )
  const watched = told && <span hidden ref={mark} />
  if (!kept)
    return (
      <>
        {watched}
        {undrawn}
      </>
    )
  const shown = drawn !== null
  return (
    <>
      {watched}
      {/* While the picture comes, the card shows the shape of a page and not only its name, which its link still says */}
      {!shown && <span className="card-still-wait" aria-hidden="true" />}
      <canvas ref={canvas} className="card-still" data-drawn={shown || undefined} />
      {undrawn}
    </>
  )
}

// ---------- drawing ----------

/** One still copy is drawn at a time in a tab, whatever pages are open in it. */
let drawing: Promise<unknown> = Promise.resolve()

/** How long after a copy for one card the next may be drawn, so that a whole grid is drawn a card at a time and an open page never waits behind it. */
const GRID_MS = 2200
let nextForGrid = 0

/** How long an answer from It is waited for before a card is left for later: what waits holds back every other copy in the tab. */
const ANSWER_MS = 30_000
const inTime = <T,>(asked: Promise<T>): Promise<T> => {
  let late = 0
  const over = new Promise<never>((_, refuse) => {
    late = window.setTimeout(() => refuse(new Error('no answer in time')), ANSWER_MS)
  })
  return Promise.race([asked, over]).finally(() => clearTimeout(late))
}

/**
 * A card with no picture of its page as it is now, on the grid. While it is on the screen or near it, the backend is asked
 * whether the machine It runs on cannot draw its page as it is now (`pictures.wanted`), and only
 * then is one drawn here, once for each version and state: by the still copy, which runs none of
 * the page's scripts, so that a page whose look they make keeps its cover.
 */
function Undrawn({ artifactId, scheme }: { artifactId: Id<'artifacts'>; scheme: Scheme }) {
  const convex = useConvex()
  const mark = useRef<HTMLSpanElement>(null)
  const near = useNear(mark, true)
  const visible = useVisible()
  const wanted = useQuery(api.pictures.wanted, near && visible ? { displayKey: displayKey(), artifactId } : 'skip')
  const tried = useRef<string>(undefined)
  useEffect(() => {
    const key = `${artifactId}:${wanted}`
    if (!wanted || tried.current === key) return
    const stop = new AbortController()
    const { signal } = stop
    let timer = 0
    let retry = 60_000
    const attempt = () => {
      drawing = drawing.then(async () => {
        if (signal.aborted) return
        const wait = nextForGrid - Date.now()
        if (wait > 0) {
          timer = window.setTimeout(attempt, wait)
          return
        }
        // Nothing is asked of It while the connection to it is down, nor while this tab is writing to It, as for a page that is open
        const line = convex.connectionState?.()
        if (line && (!line.isWebSocketConnected || line.inflightMutations > 0)) {
          timer = window.setTimeout(attempt, line.isWebSocketConnected ? 250 : 2000)
          return
        }
        nextForGrid = Date.now() + GRID_MS
        const page = { displayKey: displayKey(), artifactId }
        try {
          const copy = await inTime(convex.action(api.pictures.grid, page))
          if (!copy || signal.aborted) return
          const { ticket, version, revision, state } = copy
          const came = await drawStill(`${pages()}/open/${ticket}`, { type: 'it:state', revision, state: JSON.parse(state) }, signal)
          if (signal.aborted) return
          if ('picture' in came)
            await inTime(convex.mutation(api.pictures.keepGrid, { ...page, version, revision, scheme, bytes: await came.picture.arrayBuffer() }))
          tried.current = key
        } catch (err) {
          // Refused or not reached: tried again later, and later still each time, while the card is still there
          note('a picture of a page could not be drawn', err instanceof Error ? err.name : undefined)
          if (!signal.aborted) timer = window.setTimeout(attempt, retry)
          retry = Math.min(30 * 60_000, retry * 5)
        }
      })
    }
    attempt()
    return () => {
      stop.abort()
      clearTimeout(timer)
    }
  }, [wanted, artifactId, scheme, convex])
  return <span hidden ref={mark} />
}

/** What a still copy came to: the picture as a file, or why it drew none. */
export type Drawn = { picture: Blob } | { why: string }

/**
 * Frames a still copy of a page out of sight, gives it the page's kept state, and asks it for the
 * page's picture. The copy is taken away, its channel closed and nothing more heard of it, once it
 * has answered, had its time, or `stop` says so, whichever is first.
 */
export async function drawStill(address: string, state: SiteToPage, stop: AbortSignal): Promise<Drawn> {
  if (stop.aborted) return { why: 'stopped' }
  const frame = document.createElement('iframe')
  // A sandbox that lets It's script run and nothing more, the same as the content service says
  // on everything of the copy's, and no feature of the browser's that a page may be allowed
  frame.setAttribute('sandbox', STILL_SANDBOX)
  frame.setAttribute('allow', "camera 'none'; microphone 'none'; geolocation 'none'; fullscreen 'none'; autoplay 'none'; clipboard-write 'none'")
  frame.referrerPolicy = 'no-referrer'
  frame.tabIndex = -1
  frame.title = ''
  // Named, so that whoever looks through a tab's frames can tell the copy from the page that is open
  frame.name = 'it-still'
  frame.setAttribute('aria-hidden', 'true')
  frame.inert = true
  // Laid out as wide as a computer's screen and as tall as the picture's shape makes it, and
  // drawn as any frame on the screen is, so that the browser runs it as it runs one in view; but
  // never seen, never under the pointer, and behind everything
  Object.assign(frame.style, {
    position: 'fixed',
    left: '0',
    top: '0',
    width: `${PICTURE.across}px`,
    height: `${(PICTURE.across * PICTURE.height) / PICTURE.width}px`,
    border: '0',
    opacity: '0',
    pointerEvents: 'none',
    zIndex: '-1',
    colorScheme: 'normal',
  })
  const channel = new MessageChannel()
  // Made as a browser makes it over plain http too, where `randomUUID` is not there
  const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
  let hello = false
  let loads = 0
  let over = false
  let done: (drawn: Drawn) => void = () => {}
  const result = new Promise<Drawn>((resolve) => {
    done = (drawn) => {
      over = true
      resolve(drawn)
    }
  })
  const timers: number[] = []
  const shoot = () => {
    channel.port1.postMessage({ type: 'it:shoot', requestId, width: PICTURE.width, height: PICTURE.height } satisfies SiteToPage)
    timers.push(window.setTimeout(() => done({ why: 'slow' }), PICTURE.drawMs))
  }
  // Only the copy's own window is heard, and of what it says only its hello, once
  const onMessage = (e: MessageEvent) => {
    if (over || e.source !== frame.contentWindow || hello || (e.data as { type?: unknown } | null)?.type !== 'it:hello') return
    hello = true
    ;(e.source as Window).postMessage({ type: 'it:port', v: CHANNEL_VERSION }, '*', [channel.port2])
    channel.port1.postMessage(state)
    if (loads > 0) shoot()
  }
  // And over its channel, its answer alone
  channel.port1.onmessage = (m) => {
    const said = m.data as PageToSite | null
    if (over || said?.type !== 'it:shot' || said.requestId !== requestId) return
    if (!said.ok) return done({ why: typeof said.why === 'string' ? said.why.slice(0, 40) : 'none' })
    const bitmap = said.picture as unknown as ImageBitmap
    if (!(bitmap instanceof ImageBitmap) || bitmap.width !== PICTURE.width || bitmap.height !== PICTURE.height) return done({ why: 'shape' })
    void encoded(bitmap).then(
      (picture) => done(picture ? { picture } : { why: 'large' }),
      () => done({ why: 'encode' }),
    )
  }
  // The copy's document loaded. A second load is its frame led elsewhere, which ends it
  frame.addEventListener('load', () => {
    loads += 1
    if (loads > 1) return done({ why: 'moved' })
    if (hello) shoot()
  })
  const stopped = () => done({ why: 'stopped' })
  stop.addEventListener('abort', stopped)
  window.addEventListener('message', onMessage)
  timers.push(window.setTimeout(() => (loads === 0 || !hello) && done({ why: 'slow' }), PICTURE.loadMs))
  frame.src = address
  document.body.appendChild(frame)
  try {
    return await result
  } finally {
    for (const t of timers) clearTimeout(t)
    stop.removeEventListener('abort', stopped)
    window.removeEventListener('message', onMessage)
    channel.port1.onmessage = null
    channel.port1.close()
    frame.remove()
  }
}

/**
 * A picture as a file of at most `PICTURE.bytes`: WebP where the browser makes it, and JPEG
 * otherwise, at the size it was drawn, or at `PICTURE.smaller` where that does not fit.
 */
async function encoded(bitmap: ImageBitmap): Promise<Blob | null> {
  try {
    for (const { width, height } of [{ width: bitmap.width, height: bitmap.height }, PICTURE.smaller]) {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const to = canvas.getContext('2d')
      if (!to) return null
      to.imageSmoothingQuality = 'high'
      to.drawImage(bitmap, 0, 0, width, height)
      const as = (type: string, quality: number) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality))
      for (const [type, quality] of [
        ['image/webp', 0.82],
        ['image/jpeg', 0.82],
        ['image/jpeg', 0.6],
      ] as const) {
        const blob = await as(type, quality)
        if (blob && blob.type === type && blob.size <= PICTURE.bytes) return blob
      }
    }
    return null
  } finally {
    bitmap.close()
  }
}

/** Why a copy drew nothing that says the version itself cannot be drawn so, whatever its state. */
const OF_THE_VERSION = new Set(['scripted', 'active', 'custom'])

/**
 * Draws the picture of the page a showing open in front on this display is of, after it was
 * opened and again after its state or its version changed while it is open, where the backend has
 * no picture of the page as it is now in this screen's scheme. A change is drawn once it has been
 * quiet for a moment, a page no oftener than every few seconds, and less often while what is drawn
 * keeps coming too late to be kept. What could not be drawn is not tried again while it is open,
 * and a version that cannot be drawn so is not tried again at all here.
 *
 * A copy on its way, or waiting for another to finish, is stopped and taken away as soon as it is
 * no longer wanted: the showing closed, put behind or replaced, the tab hidden, the display
 * locked, the pairing ended, the scheme changed, or the page changed again.
 */
export function useStillMaker({
  artifactId,
  version,
  mountId,
  pagesAt,
  live,
  active,
}: {
  artifactId: Id<'artifacts'>
  /** The page's newest version, as this display knows it. */
  version: number | undefined
  /** The open showing, which the backend gives a still copy under. */
  mountId: string | undefined
  /** Where pages are shown from. */
  pagesAt: string
  live: LiveState
  /** Whether the showing is in front and its page is there to be seen. */
  active: boolean
}): void {
  const convex = useConvex()
  const all = useContext(StillsContext)
  // What is kept of this page alone, where the backend says that, and else what it says of every page
  const alone = useBackendTakes(TAKES.picturesOfPage)
  const own = useKept(api.pictures.ofPage, alone ? { displayKey: displayKey(), artifactId } : 'skip', true)
  const mode: Mode = !alone ? all.mode : own === null ? 'off' : own === undefined ? 'loading' : 'on'
  const modeNow = useRef(mode)
  modeNow.current = mode
  const scheme = useScheme()
  const visible = useVisible()
  const [change, setChange] = useState(0)
  // Each change of the page's state is a reason to draw it again. So is a new version, which comes
  // as a change of `version`, and as the picture kept of the page being of it no more
  useEffect(() => live.listen(() => setChange((n) => n + 1)), [live])
  const tried = useRef(new Set<string>())
  const cannot = useRef(new Set<number>())
  const last = useRef(0)
  const every = useRef<number>(PICTURE.everyMs)
  const has = alone
    ? own?.some((k) => k.scheme === scheme && k.version === version && k.revision === live.revision()) === true
    : drawnNow(all.index.get(artifactId), scheme)
  const wanted = active && mountId !== undefined && visible && mode !== 'off' && !has
  // `change` is no value used here: each change of the page's state is a reason to look again
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    if (!wanted || !mountId || (version !== undefined && cannot.current.has(version))) return
    const stop = new AbortController()
    let timer = 0
    const attempt = () => {
      if (stop.signal.aborted) return
      const wait = last.current + every.current - Date.now()
      // While what there is is being asked for again, nothing is begun
      if (wait > 0 || modeNow.current !== 'on') {
        timer = window.setTimeout(attempt, Math.max(wait, 1000))
        return
      }
      const state = live.whole()
      if (state?.type !== 'it:state') return
      const key = `${version ?? ''}:${state.revision}:${scheme}`
      if (tried.current.has(key)) return
      tried.current.add(key)
      last.current = Date.now()
      // A copy stopped before it came to anything is no try: the page is drawn when it is wanted again
      const untried = () => {
        tried.current.delete(key)
        last.current = 0
      }
      drawing = drawing.then(async () => {
        // Waited for another copy, and is no longer wanted
        if (stop.signal.aborted) return untried()
        // Nothing is asked of It while the connection to it is down: the page is drawn once it is back.
        // Nor while this tab is writing to It: where many tabs write what they show at once, the
        // backend refuses a write by closing its tab's connection, which loses what was asked on it
        const line = convex.connectionState?.()
        if (line && (!line.isWebSocketConnected || line.inflightMutations > 0)) {
          untried()
          timer = window.setTimeout(attempt, line.isWebSocketConnected ? 250 : 2000)
          return
        }
        try {
          const { ticket, version: drawn } = await convex.action(api.pictures.still, { mountId })
          if (stop.signal.aborted) return untried()
          const came = await drawStill(`${pagesAt}/open/${ticket}`, state, stop.signal)
          if (stop.signal.aborted) return untried()
          if ('why' in came) {
            if (OF_THE_VERSION.has(came.why)) cannot.current.add(drawn)
            return
          }
          const bytes = await came.picture.arrayBuffer()
          if (stop.signal.aborted) return untried()
          const { kept } = await convex.mutation(api.pictures.keep, { mountId, version: drawn, revision: state.revision, scheme, bytes })
          // A picture that came too late was of a page that keeps changing: it is drawn less often, up to every two minutes
          every.current = kept ? PICTURE.everyMs : Math.min(every.current * 2, 120_000)
        } catch (err) {
          // Refused or not reached, as where the display has asked for many copies lately: tried
          // again later, and later still each time, while the page is still wanted
          note('a picture of a page could not be drawn', err instanceof Error ? err.name : undefined)
          untried()
          every.current = Math.min(every.current * 2, 120_000)
          last.current = Date.now()
          if (!stop.signal.aborted) timer = window.setTimeout(attempt, every.current)
        }
      })
    }
    timer = window.setTimeout(attempt, PICTURE.quietMs)
    return () => {
      stop.abort()
      clearTimeout(timer)
    }
  }, [wanted, mountId, change, scheme, version, live, convex, artifactId, pagesAt])
}
