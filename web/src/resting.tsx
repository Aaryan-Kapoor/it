// The page the person has just left, kept for a while in case they come back to it.
//
// A page is a document of its own in a frame, and a frame that is taken away takes everything of it:
// opened again, the page is asked for, loaded and started afresh, and is no longer as it was left. So
// the last page that was open stays where it is in the site's own document, out of sight, as Pages
// itself does under a page. It is not moved, since a browser loads a frame that is moved afresh.
//
// Everything the site does for a page ends as the page goes from the screen, as it does where the
// frame is taken away: its channel, the microphone and the camera, what the display says it shows,
// the keys, the name of the tab. The document is asked to rest, and stays only where it says that it
// is still (`it:rest`). At anything it says after that, at any load of its frame, at a new version of
// it or its deletion, as this display is locked, signed out or paired anew, and at the latest after
// REST_MS, its frame is taken away. So it is where its script knows nothing of resting. The page is
// then opened as any other is, which is always the way back from here.
//
// What the page would show is still asked for meanwhile, so that it has what changed before it is
// seen again (`it:wake`).
import { KEEPS_PAGES } from '@it/protocol'
import { useConvex } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import { Activity, type CSSProperties, createContext, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { keepAsking } from './quietly'

export { KEEPS_PAGES }

/**
 * How long one is kept. Well within the ten minutes for which the content service goes on giving a
 * showing's files after it was last asked for one, which the page's script does every three.
 */
export const REST_MS = 120_000
/** How long a document has to say that it is still, which one on a slow phone takes a while to come to. */
const ANSWER_MS = 2000
/**
 * The memory of a computer or a phone, in GB as its browser says it, that has none to spare for a page
 * nobody looks at. Safari and Firefox say nothing of it, nor does any browser of a site it reached over
 * plain http by the name of another machine: only a small page is kept there (packages/runtime/src/rest.ts).
 */
const LITTLE_MEMORY = 4
const memory = (): number | undefined => (navigator as { deviceMemory?: number }).deviceMemory
export const memoryUnknown = (): boolean => memory() === undefined
/** How much longer what a page would show is asked for once it is back, so that its view has taken that up again by then. */
const HANDS_OVER_MS = 1000

type Asked = [query: FunctionReference<'query'>, args: Record<string, unknown>]
/** The showing that is in front, as whoever keeps it goes by it (mount.tsx). */
export interface Front {
  /** Whether it can be kept as it is: loaded, with nothing under way between it and the site. */
  may: () => boolean
  /** The version its document shows. */
  version: () => number
  /** What it asks It, to be asked on while it rests. */
  asks: () => Asked[]
}
let front: Front | null = null
/** Says which showing is in front. Gives what takes that back. */
export function inFrontNow(showing: Front): () => void {
  front = showing
  return () => {
    if (front === showing) front = null
  }
}

/** The page that rests now. */
let restsNow: Resting | null = null
/** Whether the page at an address rests, and needs no showing made for it. */
export const isResting = (path: string): boolean => restsNow?.path === path && restsNow.still.is

const roomy = () => (memory() ?? Number.POSITIVE_INFINITY) > LITTLE_MEMORY

/** Whether what is drawn is a page out of sight: only its frame is there, and nothing of the site's around it. */
export const OutOfSight = createContext(false)
/** By both clocks, since the one that only goes forward may stand still while the computer sleeps. */
const clocks = () => ({ run: performance.now(), wall: Date.now() })
const isOver = (since: ReturnType<typeof clocks>) => performance.now() - since.run > REST_MS || Math.abs(Date.now() - since.wall) > REST_MS

interface Held {
  /** Its own number, in the order they were opened. They are drawn in that order, so that none is ever moved. */
  n: number
  path: string
}
interface Resting extends Held {
  since: ReturnType<typeof clocks>
  /** How large its frame was as it was left, and is still, so that it hears of no other size while nobody looks at it. */
  size: { width: number; height: number }
  /** Whether its document has said that it is still. One that is come back to before that is opened anew. */
  still: { is: boolean }
  version: number
  asks: Asked[]
}

/**
 * What is open over the site, and the page that was open before it. `path` is the address of what is
 * open, or null where that is the site itself, `children` what is drawn for it, and `asks` what is
 * asked of It for a page there, or null for what is never kept, as a workspace is. All that is kept
 * goes as `scope` changes.
 */
export function OpenPages(props: { path: string | null; scope: string; asks: Asked | null; children: ReactNode }) {
  if (KEEPS_PAGES) return <Kept {...props} />
  return props.path !== null && <div className="page-container">{props.children}</div>
}
function Kept({ path, scope, asks, children }: Parameters<typeof OpenPages>[0]) {
  const convex = useConvex()
  const made = useRef(0)
  const [held, setHeld] = useState<{ open: Held | null; rests: Resting | null; scope: string; ended: number }>({ open: null, rests: null, scope, ended: 0 })
  /** What each was last drawn as, while it was open. One that rests stays as it was. */
  const views = useRef(new Map<number, { view: ReactNode; asks: Asked | null }>())
  /** What holds the page that is open, and what holds the one that rests. */
  const shownIn = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLDivElement>(null)
  let now = held
  if ((held.open?.path ?? null) !== path || held.scope !== scope) {
    const same = held.scope === scope
    // The one that rested until now, but not on a computer that slept past its time, whose timers did not run
    const was = same && held.rests && !isOver(held.rests.since) ? held.rests : null
    const left = same && held.open ? held.open : null
    const asked = left && views.current.get(left.n)?.asks
    const size = left && shownIn.current?.querySelector('.mounts')?.getBoundingClientRect()
    const rests =
      left && asked && size && front?.may() && roomy()
        ? {
            ...left,
            since: clocks(),
            size: { width: size.width, height: size.height },
            still: { is: false },
            version: front.version(),
            asks: [asked, ...front.asks()],
          }
        : null
    const back = was?.path === path && was.still.is ? was : null
    // What is open stays as it is, whatever is let go of beside it
    const open = path === null ? null : held.open?.path === path ? held.open : (back ?? { n: ++made.current, path })
    now = { open, rests: rests ?? (was?.path === path ? null : was), scope, ended: rests ? 0 : held.ended }
    setHeld(now)
  }
  const { open, rests, ended } = now
  if (open) views.current.set(open.n, { view: children, asks })
  for (const n of views.current.keys()) if (n !== open?.n && n !== rests?.n) views.current.delete(n)

  // First what is around the frame goes, the bar and all in it, so that the site has one bar and the
  // frame alone is kept. Then all that is done for the page ends, before the browser draws either
  useLayoutEffect(() => {
    if (rests) setHeld((h) => (h.rests?.n === rests.n ? { ...h, ended: rests.n } : h))
  }, [rests])

  useLayoutEffect(() => {
    if (!rests) return
    // Before the page's own view has let go of any of it, so that none of it is asked for twice
    const stops = rests.asks.map(([query, args]) => keepAsking(convex, query, args))
    return () => {
      setTimeout(() => {
        for (const stop of stops) stop()
      }, HANDS_OVER_MS)
    }
  }, [convex, rests])

  // The browser goes on laying out the page that rests, so that the page keeps its size and hears of
  // no other: it is hidden by its style (styles.css), and not by being left out, as React leaves out
  // what it hides. React says so again as it draws what is hidden, and each time it is taken back
  // before the browser lays anything out
  useLayoutEffect(() => {
    restsNow = rests
    const drawn = box.current?.querySelector<HTMLElement>(':scope > .page-container')
    if (!rests || !drawn) return
    const laidOut = () => void drawn.style.removeProperty('display')
    laidOut()
    const again = new MutationObserver(laidOut)
    again.observe(drawn, { attributes: true, attributeFilter: ['style'] })
    return () => {
      again.disconnect()
      restsNow = null
    }
  }, [rests])

  useEffect(() => {
    if (!rests) return
    const drop = () => setHeld((h) => (h.rests?.n === rests.n ? { ...h, rests: null } : h))
    const frame = box.current?.querySelector<HTMLIFrameElement>('.mount > iframe')
    if (!frame) return drop()
    if (document.activeElement === frame) frame.blur()
    // A script in it that takes the keyboard does not keep it: what had it is given it back
    let had = document.activeElement
    const moved = () => {
      if (document.activeElement !== frame) had = document.activeElement
    }
    const { still } = rests
    const hear = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow) return
      if ((e.data as { type?: unknown } | null)?.type === 'it:rested' && !still.is) still.is = true
      else drop()
    }
    const took = () => {
      if (document.activeElement !== frame) return
      frame.blur()
      if (had instanceof HTMLElement) had.focus({ preventScroll: true })
      drop()
    }
    window.addEventListener('message', hear)
    window.addEventListener('blur', took)
    document.addEventListener('focusin', moved)
    frame.addEventListener('load', drop)
    const late = setTimeout(() => still.is || drop(), ANSWER_MS)
    const end = setTimeout(drop, REST_MS)
    // Deleted, or published anew: what is shown is no longer the page
    const page = convex.watchQuery(rests.asks[0]![0], rests.asks[0]![1])
    const look = () => {
      try {
        const said = page.localQueryResult() as { version?: unknown } | null | undefined
        if (said !== undefined && said?.version !== rests.version) drop()
      } catch {
        drop()
      }
    }
    const deaf = page.onUpdate(look)
    look()
    return () => {
      window.removeEventListener('message', hear)
      window.removeEventListener('blur', took)
      document.removeEventListener('focusin', moved)
      frame.removeEventListener('load', drop)
      clearTimeout(late)
      clearTimeout(end)
      deaf()
    }
  }, [convex, rests])

  // The page that is left ends before the one that is come to begins, as it does where only one is ever
  // drawn: each says for the whole site what is open, to It and in the name of the tab. So the one that
  // is come to is drawn, or in sight again, only with the end of the other
  const ending = rests !== null && ended !== rests.n
  return [open, rests]
    .filter((each) => each !== null && !(ending && each === open && !('size' in each)))
    .sort((a, b) => a!.n - b!.n)
    .map((one) => {
      const each = one as Held & Partial<Resting>
      const away = each === rests || ending
      return (
        <div
          key={each.n}
          className="page-held"
          data-resting={away || undefined}
          inert={away}
          aria-hidden={away || undefined}
          style={away && each.size ? ({ '--w': `${each.size.width}px`, '--h': `${each.size.height}px` } as CSSProperties) : undefined}
          ref={each === rests ? box : shownIn}
        >
          <OutOfSight.Provider value={away}>
            <Activity mode={away && !(ending && each === rests) ? 'hidden' : 'visible'}>
              <div className="page-container">{views.current.get(each.n)?.view}</div>
            </Activity>
          </OutOfSight.Provider>
        </div>
      )
    })
}
