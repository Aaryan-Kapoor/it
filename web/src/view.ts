// What an agent asks of this display: to say what it shows, and to bring a part of it closer,
// scroll it, point at something, show the whole of it again, go to Pages, or load the page afresh
// (`it look`, `it view`, convex/control.ts).
//
// The frame a page is in is drawn larger and moved (`Part`), so the page is laid out as it was
// and nothing in it is told. Where a thing on the page is, only the script in the page can say,
// and it is asked (packages/runtime/src/view.ts). What this display did is said back in the words
// of the asking, and the person's own "Show the whole page" ends any of it.
import { type PageAsk, type PageSaw, type PageToSite, SCROLLS, type ScrollTo, VIEW, VIEW_DOES, type ViewBox, type ViewDoes } from '@it/protocol'
import type { CSSProperties } from 'react'

/** The part of the frame that fills it: its left, its top and its size each way, as shares of the frame from 0 to 1. */
export interface Part {
  left: number
  top: number
  size: number
}
export type AskPage = (ask: PageAsk) => Promise<Extract<PageToSite, { type: 'it:viewed' }> | null>
/** The page in front on this display, for as long as it is shown. */
export interface Stage {
  page: string
  ask: AskPage
  part: () => Part | null
  bring: (part: Part | null) => void
  afresh: () => void
}

let stage: Stage | null = null
/** The page in front says that it is, and takes its word back as it goes. */
export function onStage(now: Stage): () => void {
  stage = now
  return () => {
    if (stage === now) stage = null
  }
}

const clamp = (n: number, least: number, most: number) => Math.min(most, Math.max(least, n))
const near = (n: number) => Math.round(n * 1e4) / 1e4
/** The part of that size around a middle, held inside the frame. Nothing where it would be the whole of it. */
function around(x: number, y: number, size: number): Part | null {
  if (size > 1 / VIEW.minScale) return null
  const s = Math.max(size, 1 / VIEW.maxScale)
  return { left: near(clamp(x - s / 2, 0, 1 - s)), top: near(clamp(y - s / 2, 0, 1 - s)), size: near(s) }
}
/** The part of the frame that shows a box in the page's window with a little room around it. */
export function partFor(box: ViewBox, window: { width: number; height: number }, by = 1): Part | null {
  const room = 1.1
  const size = Math.max(box.width / window.width, box.height / window.height) * room
  return around((box.x + box.width / 2) / window.width, (box.y + box.height / 2) / window.height, size / by)
}
/** The same middle, closer by `by`, or further where it is below 1. */
export function closerBy(part: Part | null, by: number): Part | null {
  const now = part ?? { left: 0, top: 0, size: 1 }
  return around(now.left + now.size / 2, now.top + now.size / 2, now.size / by)
}
export const partStyle = (part: Part) =>
  ({
    '--view-scale': String(1 / part.size),
    '--view-left': `${-part.left * 100}%`,
    '--view-top': `${-part.top * 100}%`,
  }) as CSSProperties
/** The part as the box it is in the page's window, in the page's own pixels. */
const boxOf = (part: Part, window: { width: number; height: number }): ViewBox => ({
  x: Math.round(part.left * window.width),
  y: Math.round(part.top * window.height),
  width: Math.round(part.size * window.width),
  height: Math.round(part.size * window.height),
})

export interface Asked {
  does: ViewDoes
  target?: string
  area?: ViewBox
  to?: ScrollTo
  by?: number
}
/** Reads an asking, which the backend has checked: one this site does not know, as from a later It, is nothing. */
export function readAsked(text: string): Asked | null {
  try {
    const a = JSON.parse(text) as Asked
    return (VIEW_DOES as readonly string[]).includes(a?.does) && (a.to === undefined || (SCROLLS as readonly string[]).includes(a.to)) ? a : null
  } catch {
    return null
  }
}

/** What is said back: `why` where it could not be done, and otherwise what the display shows now. */
export interface Said {
  ok: boolean
  answer: Record<string, unknown>
  shows?: string
}
const no = (why: string, shows?: string): Said => ({ ok: false, answer: { why }, ...(shows ? { shows } : {}) })

/** Waits for the page that was asked for to be in front and to answer, and for any page where none was. */
async function ready(page: string | null, until: number): Promise<{ on: Stage; saw: PageSaw } | null> {
  for (;;) {
    const on = stage
    if (on && (page === null || on.page === page)) {
      // Any asking says whether its document is there to answer, and how large its window is
      const answer = await on.ask({ do: 'look' })
      if (answer?.ok && stage === on) return { on, saw: answer.saw }
    }
    if (Date.now() >= until || (page === null && !on)) return null
    await new Promise((later) => setTimeout(later, 120))
  }
}

/** Does what was asked on this display, and says what it shows then. `home` takes the site to Pages. */
export async function doAsked(asked: Asked, page: string | null, home: () => void, openMs: number = VIEW.openMs): Promise<Said> {
  if (asked.does === 'home') {
    home()
    return { ok: true, answer: { showing: 'pages' } }
  }
  if (page === null && !stage) return asked.does === 'look' ? { ok: true, answer: { showing: 'pages' } } : no('no_page')
  const found = await ready(page, Date.now() + openMs)
  if (!found) return no('no_answer', stage?.page)
  const { on } = found
  let { saw } = found
  const say = (more: Record<string, unknown> = {}): Said => {
    const part = on.part()
    return {
      ok: true,
      shows: on.page,
      answer: {
        showing: 'page',
        window: { width: saw.width, height: saw.height },
        scroll: saw.scroll,
        zoom: part ? { scale: near(1 / part.size), area: boxOf(part, saw) } : { scale: 1 },
        ...more,
      },
    }
  }
  const askIt = async (ask: PageAsk): Promise<Said | null> => {
    const answer = await on.ask(ask)
    if (!answer) return no('no_answer', on.page)
    if (!answer.ok) return no(answer.why, on.page)
    saw = answer.saw
    return null
  }
  const foundName = () => (saw.found ? { found: saw.found.name } : {})
  switch (asked.does) {
    case 'look':
      return say({ things: saw.things ?? [], ...(saw.more ? { more: true } : {}) })
    case 'reset':
      on.bring(null)
      return say()
    case 'reload':
      on.bring(null)
      on.afresh()
      return (await ready(on.page, Date.now() + openMs)) ? say() : no('no_answer', on.page)
    case 'zoom': {
      if (asked.target !== undefined) {
        const failed = await askIt({ do: 'find', target: asked.target, whole: true })
        if (failed) return failed
        on.bring(partFor(saw.found!.box, saw, asked.by))
      } else if (asked.area) on.bring(partFor(asked.area, saw, asked.by))
      else on.bring(closerBy(on.part(), asked.by ?? 1.6))
      return say(foundName())
    }
    case 'scroll': {
      const failed = await askIt(
        asked.target !== undefined ? { do: 'find', target: asked.target, whole: false } : { do: 'scroll', to: asked.to ?? 'down', by: asked.by ?? 1 },
      )
      if (failed) return failed
      keepInSight(on, saw)
      return say(foundName())
    }
    case 'point': {
      if (asked.target === undefined) return no('not_found', on.page)
      const failed = await askIt({ do: 'point', target: asked.target })
      if (failed) return failed
      keepInSight(on, saw)
      return say(foundName())
    }
  }
}

/** While a part of the page is closer, what was just brought into the window may lie outside that part: the part moves to it, at the same size. */
function keepInSight(on: Stage, saw: PageSaw): void {
  const part = on.part()
  const box = saw.found?.box
  if (!part || !box) return
  const seen = boxOf(part, saw)
  if (box.x >= seen.x && box.y >= seen.y && box.x + box.width <= seen.x + seen.width && box.y + box.height <= seen.y + seen.height) return
  const size = Math.max(part.size, (Math.max(box.width / saw.width, box.height / saw.height) || 0) * 1.1)
  on.bring(around((box.x + box.width / 2) / saw.width, (box.y + box.height / 2) / saw.height, size))
}
