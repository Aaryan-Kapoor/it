// The pictures on the grid's cards. A card shows a still picture of its page, which It keeps,
// and runs nothing: the page itself is shown only where there is no picture of it as it stands,
// off to one side where nobody sees it, a couple at a time, for as long as it takes its own
// script to draw the picture. The site makes the file from what was drawn, shows it at once on
// the card, and gives it to the backend, which gives it to every display from then on.
//
// Cards on the screen are seen to first, then the ones near it, and when those are done the rest
// of the grid, in its order, so that a person who scrolls finds pictures there already. A page
// whose picture cannot be drawn keeps its cover, and is not tried again until it is published
// again or the site is opened again.
import { CHANNEL_VERSION, contentPort, type PageToSite, PICTURE, parseJson, SANDBOX, type SiteToPage, STORE_KEY } from '@it/protocol'
import type { ConvexReactClient } from 'convex/react'
import { askTwice } from './backend'
import { api, displayKey, type Id, refusal } from './lib'

/** How far beyond the screen a card is near enough to have its picture asked for and drawn. */
const NEAR = '700px 0px'
/** How many pages are shown out of sight at once to have their pictures drawn. */
const AT_ONCE = 2
/** How wide and high a page is shown to be drawn: twice the picture, in the card's own proportions. */
const SHOWN = { width: PICTURE.width * 2, height: PICTURE.height * 2 }
/** How long a page shown out of sight may take from being asked for to its picture. */
const WHOLE_MS = 25_000
/** How long a picture is kept as it is after it was made, though the page's state has changed since. */
const AFRESH_MS = 60_000
/** How long after the grid was last scrolled the rest of it is seen to. */
const QUIET_MS = 400

type Kept = { version: number; at: number; type: string; bytes: ArrayBuffer; current: boolean; stale: boolean } | null

interface Card {
  el: Element
  /** Where the card's picture is drawn while the card is on the screen or near it. */
  canvas: HTMLCanvasElement
  /** The picture on the canvas now, or on its way there. */
  drawn: Shown | null
  artifactId: Id<'artifacts'>
  version: number
  near: boolean
  inView: boolean
  /** What the backend last said it keeps of the page: nothing yet, none, or a picture. */
  known: Kept | undefined
  /** How to stop hearing of the page's picture, while the card is near the screen. */
  unwatch: (() => void) | null
  shooting: boolean
  /** No picture could be drawn of this version, and none is tried again. */
  failed: boolean
  /** Asked once, for a card far from the screen, what is kept of its page. */
  asked: boolean
}

/**
 * A picture as a card shows it: the file, held in this browser as it came, and what it is a
 * picture of. A card draws it on a canvas of its own while it is near the screen. The site's
 * content policy takes pictures from the site alone, and a file made in the browser is not one
 * of them, so a card's picture is never an `<img>`.
 */
interface Shown {
  file: Blob
  version: number
  at: number
  /** Made in this browser a moment ago, and not yet heard of from the backend. */
  mine: boolean
}

const pagesAt = () => `${location.protocol}//${location.hostname}:${contentPort(Number(location.port) || (location.protocol === 'https:' ? 443 : 80))}`
const byPlace = (a: Card, b: Card) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)

export interface Studio {
  /** Takes a card into account, with the canvas its picture is drawn on. Gives back how the card leaves. */
  join(el: Element, canvas: HTMLCanvasElement, artifactId: Id<'artifacts'>, version: number): () => void
}

/** The box a card scrolls in, which is what it is near the edge of: the grid's own, or the window. */
function scrollerOf(el: Element): Element | null {
  for (let up = el.parentElement; up && up !== document.documentElement; up = up.parentElement) {
    if (up.scrollHeight > up.clientHeight && /auto|scroll/.test(getComputedStyle(up).overflowY)) return up
  }
  return null
}

function make(convex: ConvexReactClient): Studio {
  const cards = new Map<Element, Card>()
  const pictures = new Map<string, Shown>()
  /**
   * Draws a card's picture on its canvas while the card is on the screen or near it, and lets go
   * of it when it is not: drawn, each takes a megabyte of the browser's memory, and a grid has
   * hundreds. The site's own code does it, so that scrolling draws nothing of the site again.
   */
  const paint = (card: Card) => {
    const shot = card.near ? (pictures.get(card.artifactId) ?? null) : null
    if (card.drawn === shot) return
    card.drawn = shot
    const to = card.canvas
    if (!shot || typeof createImageBitmap === 'undefined') {
      // A canvas of no size holds nothing
      to.width = 0
      to.height = 0
      delete to.dataset.shown
      return
    }
    createImageBitmap(shot.file).then(
      (picture) => {
        if (card.drawn !== shot) return picture.close()
        to.width = picture.width
        to.height = picture.height
        const renderer = to.getContext('bitmaprenderer')
        if (renderer) renderer.transferFromImageBitmap(picture)
        else {
          to.getContext('2d')?.drawImage(picture, 0, 0)
          picture.close()
        }
        to.dataset.shown = 'true'
      },
      // A file that is no picture after all: the cover stays
      () => {},
    )
  }
  let pausedUntil = 0
  let scrolledAt = 0
  let later: ReturnType<typeof setTimeout> | undefined
  let room: HTMLElement | null = null

  /** Where pages are shown to be drawn: in the window's corner, a pixel of it, under everything and seen by nobody. A frame that is off the screen altogether is not drawn by the browser, and its page would have nothing to draw of itself. */
  const darkroom = (): HTMLElement => {
    if (room?.isConnected) return room
    room = document.createElement('div')
    room.className = 'darkroom'
    room.setAttribute('aria-hidden', 'true')
    document.body.append(room)
    return room
  }

  const show = (artifactId: Id<'artifacts'>, version: number, at: number, mine: boolean, blob: Blob) => {
    const before = pictures.get(artifactId)
    if (before && before.version === version && before.at === at) return
    // The picture this browser made itself comes back from the backend a moment later: it is the one shown already
    if (before?.mine && !mine && before.version === version && Math.abs(at - before.at) < 15_000) {
      before.mine = false
      before.at = at
      return
    }
    pictures.set(artifactId, { file: blob, version, at, mine })
    for (const card of cards.values()) if (card.artifactId === artifactId) paint(card)
  }

  const learn = (card: Card, kept: Kept) => {
    card.known = kept
    if (kept) show(card.artifactId, kept.version, kept.at, false, new Blob([kept.bytes], { type: kept.type }))
    arrange()
  }

  /** Whether a card's page is to be shown out of sight, to have its picture drawn. */
  const wants = (card: Card, now: number): boolean => {
    if (card.shooting || card.failed || card.known === undefined) return false
    if (card.known === null || !card.known.current) return true
    return card.known.stale && now - card.known.at > AFRESH_MS && (card.near || card.inView)
  }

  const watchNear = (card: Card) => {
    if (card.unwatch) return
    const watch = convex.watchQuery(api.pictures.of, { artifactId: card.artifactId, displayKey: displayKey() })
    const read = () => {
      try {
        const kept = watch.localQueryResult()
        if (kept !== undefined) learn(card, kept as Kept)
      } catch {
        // No picture can be had for this card, as on a display that is locked: it keeps its cover
        card.failed = true
      }
    }
    card.unwatch = watch.onUpdate(read)
    read()
  }

  const seen = (which: 'inView' | 'near') => (entries: IntersectionObserverEntry[]) => {
    for (const e of entries) {
      const card = cards.get(e.target)
      if (!card) continue
      card[which] = e.isIntersecting
      if (which !== 'near') continue
      paint(card)
      if (card.near) watchNear(card)
      else {
        card.unwatch?.()
        card.unwatch = null
      }
    }
    arrange()
  }
  // What is near the screen is told by the box the cards scroll in: counted from the window, a
  // card beyond that box's edge is cut off by it and is near nothing
  const watched = typeof IntersectionObserver !== 'undefined'
  let root: Element | null | undefined
  let onScreen: IntersectionObserver | null = null
  let nearby: IntersectionObserver | null = null
  const observe = (el: Element) => {
    if (!watched) return
    if (root === undefined || (root !== null && !root.contains(el))) {
      onScreen?.disconnect()
      nearby?.disconnect()
      root = scrollerOf(el)
      onScreen = new IntersectionObserver(seen('inView'), { root })
      nearby = new IntersectionObserver(seen('near'), { root, rootMargin: NEAR })
      for (const other of cards.keys()) {
        if (other === el) continue
        onScreen.observe(other)
        nearby.observe(other)
      }
    }
    onScreen?.observe(el)
    nearby?.observe(el)
  }
  window.addEventListener(
    'scroll',
    () => {
      scrolledAt = Date.now()
    },
    { capture: true, passive: true },
  )

  function arrange(): void {
    const now = Date.now()
    clearTimeout(later)
    if (now < pausedUntil) {
      later = setTimeout(arrange, pausedUntil - now)
      return
    }
    const all = [...cards.values()]
    let busy = all.filter((c) => c.shooting).length
    const wanted = all.filter((c) => wants(c, now)).sort((a, b) => Number(b.inView) - Number(a.inView) || Number(b.near) - Number(a.near) || byPlace(a, b))
    for (const card of wanted) {
      if (busy >= AT_ONCE) return
      // The cards far from the screen wait for the person to stop scrolling
      if (!card.near && !card.inView && now - scrolledAt < QUIET_MS) break
      busy++
      void shoot(card)
    }
    if (busy >= AT_ONCE) return
    // With nothing to draw for the cards on and near the screen, the rest are asked about, one at a time
    const quiet = scrolledAt + QUIET_MS - now
    if (quiet > 0) {
      later = setTimeout(arrange, quiet)
      return
    }
    const next = all.filter((c) => !c.asked && !c.near && c.known === undefined && !c.failed).sort(byPlace)[0]
    if (!next) return
    next.asked = true
    convex.query(api.pictures.of, { artifactId: next.artifactId, displayKey: displayKey() }).then(
      (kept) => {
        if (cards.get(next.el) === next) learn(next, kept as Kept)
      },
      () => {
        next.failed = true
        arrange()
      },
    )
  }

  /** The page's whole state, as a document that has just been given its channel is sent it. */
  const stateOf = async (artifactId: Id<'artifacts'>): Promise<Extract<SiteToPage, { type: 'it:state' }>> => {
    const answer = (await convex.query(api.state.live, { artifactId })) as { revision: number; state?: string; kept?: [string, string | null][] }
    const parsed = answer.state === undefined ? undefined : parseJson(answer.state)
    const agent = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
    const kept = (answer.kept ?? []).filter((k): k is [string, string] => k[1] !== null).map(([key, json]) => [key, parseJson(json)] as const)
    return { type: 'it:state', state: kept.length > 0 ? { ...agent, [STORE_KEY]: Object.fromEntries(kept) } : agent, revision: answer.revision }
  }

  /** The file kept of what a page drew: as small as the browser makes it, and no larger than the backend takes. */
  const fileOf = async (picture: ImageBitmap): Promise<Blob | null> => {
    const canvas = document.createElement('canvas')
    canvas.width = PICTURE.width
    canvas.height = PICTURE.height
    const to = canvas.getContext('2d')
    if (!to) return null
    to.fillStyle = '#fff'
    to.fillRect(0, 0, canvas.width, canvas.height)
    to.drawImage(picture, 0, 0, canvas.width, canvas.height)
    const as = (type: string, quality: number) => new Promise<Blob | null>((done) => canvas.toBlob(done, type, quality))
    for (const [type, quality] of [
      ['image/webp', 0.82],
      ['image/jpeg', 0.8],
      ['image/jpeg', 0.55],
    ] as const) {
      const blob = await as(type, quality)
      // A browser that cannot make the type asked for makes a PNG, which is passed over for the next
      if (blob && blob.type === type && blob.size <= PICTURE.bytes) return blob
    }
    return null
  }

  async function shoot(card: Card): Promise<void> {
    card.shooting = true
    const { artifactId } = card
    let frame: HTMLIFrameElement | null = null
    let channel: MessageChannel | null = null
    let onMessage: ((e: MessageEvent) => void) | null = null
    let over: ReturnType<typeof setTimeout> | undefined
    const wanted = () => cards.get(card.el) === card
    try {
      const made = await askTwice(
        convex,
        async (calls) => {
          const m = await calls.mutation(api.mounts.create, { artifactId, displayKey: displayKey(), picture: true })
          const { ticket } = await calls.action(api.mounts.ticket, { mountId: m.mountId })
          return { address: `${pagesAt()}/open/${ticket}`, mountId: m.mountId, version: m.version }
        },
        wanted,
      )
      if (!wanted()) return
      const state = await stateOf(artifactId)
      const picture = await new Promise<ImageBitmap>((resolve, reject) => {
        over = setTimeout(() => reject(new Error('slow')), WHOLE_MS)
        // Not `randomUUID`, which a browser offers only to a site it counts as secure
        const requestId = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')
        let answered = ''
        frame = document.createElement('iframe')
        frame.className = 'darkroom-frame'
        frame.setAttribute('sandbox', SANDBOX)
        frame.setAttribute('allow', "focus-without-user-activation 'none'")
        frame.referrerPolicy = 'no-referrer'
        frame.tabIndex = -1
        frame.width = String(SHOWN.width)
        frame.height = String(SHOWN.height)
        const mine = frame
        onMessage = (e: MessageEvent) => {
          if (e.source !== mine.contentWindow) return
          const said = e.data as { type?: unknown; doc?: unknown; shoots?: unknown } | null
          if (said?.type !== 'it:hello' || typeof said.doc !== 'string' || !said.doc || said.doc === answered) return
          // A document whose script draws no picture, as one of an It before this, has none to give
          if (said.shoots !== true) return reject(new Error('cannot'))
          answered = said.doc
          channel?.port1.close()
          channel = new MessageChannel()
          const port = channel.port1
          port.onmessage = (m) => {
            const asked = m.data as PageToSite | null
            if (asked?.type === 'it:shot' && asked.requestId === requestId) {
              if (asked.ok && typeof ImageBitmap !== 'undefined' && asked.picture instanceof ImageBitmap) resolve(asked.picture)
              else reject(new Error('none'))
              return
            }
            if (asked?.type === 'it:lapsed') return reject(new Error('lapsed'))
            // Nothing done in it reaches the backend: what it asks is refused, so that a script waiting on an answer is given one
            if (asked?.type !== 'it:action' && asked?.type !== 'it:store') return
            const id = typeof asked.requestId === 'string' ? asked.requestId.slice(0, 100) : ''
            port.postMessage({
              type: 'it:result',
              requestId: id,
              ok: false,
              error: 'This is a picture of the page. Open the page to use it.',
            } satisfies SiteToPage)
          }
          ;(e.source as Window).postMessage({ type: 'it:port', v: CHANNEL_VERSION }, '*', [channel.port2])
          port.postMessage(state)
          port.postMessage({ type: 'it:shoot', requestId, width: PICTURE.width, height: PICTURE.height } satisfies SiteToPage)
        }
        window.addEventListener('message', onMessage)
        frame.src = made.address
        darkroom().append(frame)
      })
      const blob = await fileOf(picture)
      picture.close()
      if (!blob) throw new Error('large')
      // Shown on the card at once, and kept for every other display
      if (wanted()) show(artifactId, made.version, Date.now(), true, blob)
      const bytes = await blob.arrayBuffer()
      card.known = { version: made.version, at: Date.now(), type: blob.type, bytes, current: true, stale: false }
      await convex.mutation(api.pictures.keep, { mountId: made.mountId, revision: state.revision, bytes })
    } catch (err) {
      const said = refusal(err) as { code: string; retryAfterMs?: unknown }
      if (said.code === 'rate_limited') pausedUntil = Math.max(pausedUntil, Date.now() + (typeof said.retryAfterMs === 'number' ? said.retryAfterMs : 1000))
      else card.failed = true
    } finally {
      clearTimeout(over)
      if (onMessage) window.removeEventListener('message', onMessage)
      ;(channel as MessageChannel | null)?.port1.close()
      ;(frame as HTMLIFrameElement | null)?.remove()
      card.shooting = false
      arrange()
    }
  }

  return {
    join(el, canvas, artifactId, version) {
      const card: Card = {
        el,
        canvas,
        drawn: null,
        artifactId,
        version,
        near: !watched,
        inView: !watched,
        known: undefined,
        unwatch: null,
        shooting: false,
        failed: false,
        asked: false,
      }
      cards.set(el, card)
      observe(el)
      if (!watched) {
        paint(card)
        watchNear(card)
      }
      arrange()
      return () => {
        if (cards.get(el) !== card) return
        cards.delete(el)
        card.unwatch?.()
        card.near = false
        paint(card)
        onScreen?.unobserve(el)
        nearby?.unobserve(el)
      }
    },
  }
}

const studios = new WeakMap<ConvexReactClient, Studio>()
/** The grid's pictures, for the backend this site talks to. */
export function studio(convex: ConvexReactClient): Studio {
  let made = studios.get(convex)
  if (!made) {
    made = make(convex)
    studios.set(convex, made)
  }
  return made
}
