// The pictures on the grid's cards. A card shows a still picture of its page, which It keeps,
// and runs nothing. The site is told of every picture there is in one small answer, fetches the
// files a couple of dozen at a time with the cards on the screen first, and draws each on a
// canvas of its own as soon as it has it. A canvas belongs to its page and not to its card: it
// is handed to the card whenever the grid is drawn, already drawn on, so that the grid shows
// every picture in the very frame its cards first appear, and a card scrolled to, however far,
// is already drawn when it comes into view. Canvases are drawn at the size their cards are on
// this screen. Where all of them would take more of the browser's memory than this screen gives
// them, the ones furthest from the screen are drawn small, and drawn sharp again as they near it.
//
// A picture is made where none has been made of the page as it stands: as soon as an agent
// publishes, by a screen that has the site open, off to one side where nobody sees it, a couple
// at a time; and for a card on the screen that has none yet, from the page itself, shown live on
// the card as it was before there were pictures, and let go of once it has drawn itself.
import { CHANNEL_VERSION, contentPort, type PageToSite, PICTURE, parseJson, SANDBOX, type SiteToPage, STORE_KEY } from '@it/protocol'
import type { ConvexReactClient } from 'convex/react'
import { useSyncExternalStore } from 'react'
import { askTwice } from './backend'
import { api, displayKey, type Id, refusal } from './lib'

/** How far beyond the screen a card is near enough to be drawn sharp whatever the room. */
const NEAR = '1800px 0px'
/** How many pages are shown out of sight at once to have their pictures drawn: with the grid open, and without. */
const AT_ONCE = { grid: 3, away: 1 }
/** How wide and high a page is laid out to be drawn: out of sight, and live on its card. */
export const SHOWN = { width: PICTURE.width * 2, height: PICTURE.height * 2 }
/** How long a page shown out of sight may take from being asked for to its picture. */
const WHOLE_MS = 12_000
/** How long a page no picture could be made of is left before it is tried again, at the same version. */
const MISSED_MS = 86_400_000
/** How long a picture is kept as it is after it was made, though the page's state has changed since. */
const AFRESH_MS = 60_000
/** How long after the site has begun pictures are made where the grid is not open. */
const SETTLE_MS = 1500
/** How long after the grid was last scrolled pictures are made again, which is heavy. */
const QUIET_MS = 500
/** The size a canvas far from the screen is drawn at, where there is no room to draw it sharp. */
const SMALL = { width: 128, height: 80 }
/** How many pictures are decoded at once, and how many askings for files are on their way at once. */
const DECODING = 8
/** How many of the first pages are drawn sharp before their cards are on the screen, which is about a screen and a half. */
const AHEAD_OF_CARDS = 16
/** Where this browser keeps the width its cards were last drawn at, so that pictures can be drawn before the cards are there to be measured. */
const ACROSS = 'it.cardAcross'
const FETCHING = 3
/** How many files the first asking is for: about a screen's worth, which comes soonest. */
const FIRST_FILES = 12

type Scheme = 'light' | 'dark'
type Entry = { artifactId: Id<'artifacts'>; scheme: Scheme; version: number; revision: number; at: number; type: string; file: Id<'pictureFiles'> }

/** Whether this screen shows pages as light or as dark, as the site and the pages both follow the browser's setting. */
const dark = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null
const schemeNow = (): Scheme => (dark?.matches ? 'dark' : 'light')
/** A page as the site lists it. */
export interface Listed {
  id: string
  version: number | null
  updatedAt: number
  pinned: boolean
}

/** A page's canvas, which is handed to its card. */
interface Held {
  canvas: HTMLCanvasElement
  /** The file on the canvas, and the width it was drawn at; nothing while it is blank. */
  file: string | null
  width: number
  drawing: boolean
  /** A file the browser could not draw. A replacement file gets its own attempt. */
  unreadable?: string
}

interface Card {
  artifactId: Id<'artifacts'>
  box: Element
  /** The card's width on the screen, in the screen's own pixels. */
  across: number
  inView: boolean
  near: boolean
}

/** The width, in the screen's own pixels, this browser's cards were last measured at, if it has been kept. */
function lastAcross(): number {
  try {
    const n = Number(localStorage.getItem(ACROSS))
    return Number.isFinite(n) && n > 0 && n <= 4096 ? n : 0
  } catch {
    return 0
  }
}
function keepAcross(across: number): void {
  if (Math.abs(across - lastAcross()) < 2) return
  try {
    localStorage.setItem(ACROSS, String(Math.round(across)))
  } catch {
    // Measured afresh on the next visit
  }
}

const pagesAt = () => `${location.protocol}//${location.hostname}:${contentPort(Number(location.port) || (location.protocol === 'https:' ? 443 : 80))}`
const random = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')

/** How much of the browser's memory this screen gives to drawn pictures: more on one that says it has more. */
function budget(): number {
  const gb = (navigator as { deviceMemory?: number }).deviceMemory
  return Math.round((typeof gb === 'number' ? Math.min(256, gb * 32) : 128) * 1024 * 1024)
}

/** The file kept of what a page drew: as small as the browser makes it, and no larger than the backend takes. */
async function fileOf(picture: ImageBitmap): Promise<Blob | null> {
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

export interface Studio {
  /** The pages there are, as the site lists them, or nothing yet: what is known of their pictures is asked for from the first call. */
  listed(pages: readonly Listed[] | undefined): void
  /** Hands a card its page's canvas, drawn on already where the picture is had. Gives back how the card lets go of it. */
  attach(box: HTMLElement, artifactId: Id<'artifacts'>): () => void
  /** Whether a card shows its page live for now, to have its picture drawn from it: it is on the screen, and there is no picture of the page at all. */
  wantsLive(artifactId: Id<'artifacts'>): boolean
  /** The grid is hidden under a page opened from it, or shown again. */
  gridHidden(hidden: boolean): void
  isHidden(): boolean
  /** A page is being made ready as its card is pressed, or no longer is: nothing is drawn out of sight meanwhile. */
  quiet(now: boolean): void
  /** The card has begun to show its page live, and goes on until the page's picture is drawn on its canvas. */
  holdLive(artifactId: Id<'artifacts'>): void
  /** Keeps the picture that a page shown live on its card drew of itself. */
  drawnLive(artifactId: Id<'artifacts'>, mountId: string, version: number, revision: number, picture: ImageBitmap): void
  /** The page shown live on its card could not draw itself: it is not shown live for that again. */
  liveFailed(artifactId: Id<'artifacts'>): void
  watch(fn: () => void): () => void
}

function make(convex: ConvexReactClient): Studio {
  /** Every picture there is, by page; `null` until the backend has said, and on a display given none. */
  let index: Map<string, Entry> | null = null
  /** Whether the index is the backend's whole answer, and not only the pictures of the first screen. */
  let complete = false
  const files = new Map<string, Blob>()
  const held = new Map<string, Held>()
  const cards = new Map<string, Card>()
  const byBox = new Map<Element, Card>()
  let pages = new Map<string, Listed>()
  /** Pages no picture could be made of, at the version that failed. */
  const failed = new Map<string, number>()
  /** Pages being drawn out of sight now, and pages shown live on their card until their picture is drawn. */
  const shooting = new Set<string>()
  /** The versions of pages no picture could be made of, as the backend says, and when. */
  const misses = new Map<string, { version: number; at: number }>()
  /** How each page being drawn out of sight now is let go of before it is done. */
  const stops = new Map<string, () => void>()
  const live = new Set<string>()
  /** The state's revision of the pages on the screen, as the backend last said. */
  const revisions = new Map<string, number>()
  const asking = new Set<string>()
  let fetching = 0
  let decoding = 0
  let scrolledAt = 0
  let pausedUntil = 0
  let started = false
  /** Whether the grid is hidden under a page opened from it: it is kept as it is, and nothing on it is drawn or shown live. */
  let hidden = false
  /** Whether a page is being made ready as its card is pressed, while which nothing is drawn out of sight. */
  let quieted = false
  let startedAt = 0
  /** Whether the browser has said which cards are on the screen. */
  let looked = false
  let later: ReturnType<typeof setTimeout> | undefined
  let room: HTMLElement | null = null
  const watchers = new Set<() => void>()
  const told = () => {
    for (const fn of watchers) fn()
  }
  const allowed = budget()

  // ---------- the canvases ----------

  const heldFor = (artifactId: string): Held => {
    let h = held.get(artifactId)
    if (!h) {
      const canvas = document.createElement('canvas')
      canvas.className = 'card-picture'
      canvas.width = 0
      canvas.height = 0
      h = { canvas, file: null, width: 0, drawing: false }
      held.set(artifactId, h)
    }
    return h
  }
  const blank = (h: Held) => {
    h.file = null
    h.width = 0
    h.canvas.width = 0
    h.canvas.height = 0
    delete h.canvas.dataset.shown
  }

  const heightOf = (width: number) => Math.round((width * PICTURE.height) / PICTURE.width)

  /** Draws a page's picture on its canvas at the width given, where it is not drawn so already. False where nothing more can be begun now. */
  const draw = (artifactId: string, width: number): boolean => {
    const entry = index?.get(artifactId)
    const blob = entry ? files.get(entry.file) : undefined
    if (!entry || !blob) return true
    const h = heldFor(artifactId)
    // Drawn already at much the size wanted: a card a few pixels wider or narrower than was guessed is not drawn again
    if (h.file === entry.file && (h.width === width || (width > SMALL.width && h.width > SMALL.width && Math.abs(h.width - width) <= width * 0.12))) return true
    if (h.drawing || h.unreadable === entry.file) return true
    if (decoding >= DECODING) return false
    h.drawing = true
    decoding++
    createImageBitmap(blob, { resizeWidth: width, resizeHeight: heightOf(width), resizeQuality: 'medium' })
      .then((picture) => {
        if (index?.get(artifactId)?.file !== entry.file) return picture.close()
        h.canvas.width = picture.width
        h.canvas.height = picture.height
        const renderer = h.canvas.getContext('bitmaprenderer')
        if (renderer) renderer.transferFromImageBitmap(picture)
        else {
          h.canvas.getContext('2d')?.drawImage(picture, 0, 0)
          picture.close()
        }
        h.file = entry.file
        h.width = width
        h.canvas.dataset.shown = width > SMALL.width ? 'true' : 'small'
        // A card shown live lets its page go once its picture is drawn sharp
        if (width > SMALL.width && live.delete(artifactId)) told()
      })
      .catch(() => {
        h.unreadable = entry.file
      })
      .finally(() => {
        h.drawing = false
        decoding--
        schedule()
      })
    return true
  }

  /** The pages nearest the screen first: cards on it, then near it, then the rest of the grid in its order, then every other page. */
  function nearestFirst(): string[] {
    const visible: string[] = []
    const near: string[] = []
    const rest: string[] = []
    const away: string[] = []
    for (const id of pages.keys()) {
      const card = cards.get(id)
      if (!card) away.push(id)
      else if (card.inView) visible.push(id)
      else if (card.near) near.push(id)
      else rest.push(id)
    }
    return [...visible, ...near, ...rest, ...away]
  }

  /** Draws every picture there is: sharp nearest the screen first while there is room, every card on the screen and near it sharp whatever the room, and the rest small. */
  function paint(order: string[]): void {
    if (!index) return
    const measured = [...cards.values()].find((c) => c.across > 0)?.across || lastAcross()
    // A width guessed wrong would have a whole batch decoded twice: with none measured on this
    // screen yet, now or on an earlier visit, nothing is drawn until the first card is measured
    if (sizes && !measured) return
    const guess = measured || 320 * devicePixelRatio
    // Before the cards are there, only the first of them are drawn, ready for the cards to be handed them
    const before = cards.size === 0
    let left = allowed
    let ahead = 0
    for (const id of order) {
      if (!index.has(id)) continue
      if (before && ahead++ >= AHEAD_OF_CARDS) return
      const card = cards.get(id)
      const width = Math.max(SMALL.width + 1, Math.min(PICTURE.width, Math.round(card?.across || guess)))
      const cost = 4 * width * heightOf(width)
      const sharp = before || (!!card && (card.inView || card.near || left >= cost))
      if (sharp) left -= cost
      if (!draw(id, sharp ? width : SMALL.width)) return
    }
  }

  // ---------- the files ----------

  function fetchFiles(order: string[]): void {
    if (!index || fetching >= FETCHING) return
    const wanted: Id<'pictureFiles'>[] = []
    for (const id of order) {
      const file = index.get(id)?.file
      if (!file || files.has(file) || asking.has(file)) continue
      wanted.push(file)
      if (wanted.length >= (files.size === 0 && asking.size === 0 ? FIRST_FILES : PICTURE.filesAtOnce)) break
    }
    if (!wanted.length) return
    for (const f of wanted) asking.add(f)
    fetching++
    const types = new Map([...index.values()].map((e) => [e.file as string, e.type]))
    convex
      .query(api.pictures.files, { displayKey: displayKey(), files: wanted })
      .then(
        (got) => {
          for (const { file, bytes } of got) files.set(file, new Blob([bytes], { type: types.get(file) ?? 'image/webp' }))
        },
        // Asked for again the next time anything changes
        () => {},
      )
      .finally(() => {
        for (const f of wanted) asking.delete(f)
        fetching--
        schedule()
      })
    fetchFiles(order)
  }

  // ---------- what is to be made ----------

  /** Whether the picture kept of a page is of it as it stands: of its newest version, and of the state it has now, give or take a minute. */
  const current = (p: Listed): boolean => {
    const e = index?.get(p.id)
    // A picture drawn as the other scheme shows the page in colours this screen does not
    if (!e || e.version !== p.version || e.scheme !== schemeNow()) return false
    const r = revisions.get(p.id)
    return r === undefined || r <= e.revision || Date.now() - e.at < AFRESH_MS
  }
  const wantsLive = (artifactId: string): boolean => {
    if (hidden) return false
    if (live.has(artifactId)) return true
    const card = cards.get(artifactId)
    const p = pages.get(artifactId)
    if (!index || !complete || !card?.inView || !p || p.version === null || failed.get(artifactId) === p.version || shooting.has(artifactId)) return false
    // A page that has a picture, of a version before, shows that until a new one is drawn out of sight: running it live is what the picture spares the screen
    return !index.has(artifactId)
  }

  function shootSome(order: string[]): void {
    const now = Date.now()
    // Nothing is drawn out of sight while a page is open: a page shown out of sight can hold
    // most of the few connections a browser makes to the pages' port, and the open page's own
    // files would wait behind it
    if (!index || !complete || hidden || quieted || document.visibilityState !== 'visible' || now < pausedUntil) return
    const onGrid = cards.size > 0 && !hidden
    // Nothing is drawn out of sight until it is known which cards are on the screen, which show their page live instead, or a moment after the site has begun where there is no grid
    if (onGrid ? !looked : now - startedAt < SETTLE_MS) {
      clearTimeout(later)
      later = setTimeout(schedule, onGrid ? 100 : startedAt + SETTLE_MS - now)
      return
    }
    if (onGrid && now - scrolledAt < QUIET_MS) {
      clearTimeout(later)
      later = setTimeout(schedule, scrolledAt + QUIET_MS - now)
      return
    }
    // While cards on the screen are showing their pages live, as on the first visit, nothing else
    // is drawn out of sight: it would share the browser's work with the pages being shown
    if (live.size > 0) return
    const most = onGrid ? AT_ONCE.grid : AT_ONCE.away
    for (const id of order) {
      if (shooting.size >= most) return
      const p = pages.get(id)
      if (!p || p.version === null || current(p) || shooting.has(id) || live.has(id) || failed.get(id) === p.version || wantsLive(id)) continue
      const miss = misses.get(id)
      if (miss && miss.version === p.version && now - miss.at < MISSED_MS) continue
      void shoot(p)
    }
  }

  // ---------- keeping a picture ----------

  async function keepShot(artifactId: string, mountId: string, version: number, revision: number, picture: ImageBitmap): Promise<void> {
    const blob = await fileOf(picture)
    picture.close()
    if (!blob) throw new Error('large')
    const bytes = await blob.arrayBuffer()
    const drawnIn = schemeNow()
    const kept = await convex.mutation(api.pictures.keep, { mountId, revision, bytes, scheme: drawnIn })
    if (!kept.kept) return
    // Drawn at once, and kept for every other display, which the index says a moment later
    files.set(kept.file, blob)
    if (drawnIn === schemeNow())
      index?.set(artifactId, {
        artifactId: artifactId as Id<'artifacts'>,
        scheme: drawnIn,
        version,
        revision,
        at: Date.now(),
        type: blob.type,
        file: kept.file,
      })
    schedule()
  }

  /** The page's whole state, as a document that has just been given its channel is sent it. */
  const stateOf = async (artifactId: Id<'artifacts'>): Promise<Extract<SiteToPage, { type: 'it:state' }>> => {
    const answer = (await convex.query(api.state.live, { artifactId })) as { revision: number; state?: string; kept?: [string, string | null][] }
    const parsed = answer.state === undefined ? undefined : parseJson(answer.state)
    const agent = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
    const kept = (answer.kept ?? []).filter((k): k is [string, string] => k[1] !== null).map(([key, json]) => [key, parseJson(json)] as const)
    return { type: 'it:state', state: kept.length > 0 ? { ...agent, [STORE_KEY]: Object.fromEntries(kept) } : agent, revision: answer.revision }
  }

  /** Where pages are shown to be drawn: in the window's corner, a pixel of it, under everything and seen by nobody. A frame that is off the screen altogether is not drawn by the browser, and its page would have nothing to draw of itself. */
  const darkroom = (): HTMLElement => {
    if (room?.isConnected) return room
    room = document.createElement('div')
    room.className = 'darkroom'
    room.setAttribute('aria-hidden', 'true')
    document.body.append(room)
    return room
  }

  async function shoot(p: Listed): Promise<void> {
    const artifactId = p.id as Id<'artifacts'>
    shooting.add(p.id)
    let frame: HTMLIFrameElement | null = null
    let channel: MessageChannel | null = null
    let onMessage: ((e: MessageEvent) => void) | null = null
    let over: ReturnType<typeof setTimeout> | undefined
    let shown: string | null = null
    try {
      const made = await askTwice(convex, async (calls) => {
        const m = await calls.mutation(api.mounts.create, { artifactId, displayKey: displayKey(), picture: true })
        const { ticket } = await calls.action(api.mounts.ticket, { mountId: m.mountId })
        return { address: `${pagesAt()}/open/${ticket}`, mountId: m.mountId, version: m.version }
      })
      shown = made.mountId
      const state = await stateOf(artifactId)
      const picture = await new Promise<ImageBitmap>((resolve, reject) => {
        over = setTimeout(() => reject(new Error('slow')), WHOLE_MS)
        // Let go of at once when a page is opened, which is to have the browser's connections to itself
        stops.set(p.id, () => reject(new Error('stopped')))
        const requestId = random()
        let answered = ''
        let taken = false
        const mine = document.createElement('iframe')
        frame = mine
        mine.className = 'darkroom-frame'
        mine.setAttribute('sandbox', SANDBOX)
        mine.setAttribute('allow', "focus-without-user-activation 'none'")
        mine.referrerPolicy = 'no-referrer'
        mine.tabIndex = -1
        mine.width = String(SHOWN.width)
        mine.height = String(SHOWN.height)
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
            if (asked?.type === 'it:shot') {
              const picture = asked.ok && typeof ImageBitmap !== 'undefined' && asked.picture instanceof ImageBitmap ? asked.picture : null
              // Taken once, for the picture asked for: any other is let go of unread
              if (asked.requestId !== requestId || taken) return picture?.close()
              taken = true
              if (picture) resolve(picture)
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
        mine.src = made.address
        darkroom().append(mine)
      })
      await keepShot(p.id, made.mountId, made.version, state.revision, picture)
    } catch (err) {
      const said = refusal(err) as { code: string; retryAfterMs?: unknown }
      if (said.code === 'rate_limited') pausedUntil = Math.max(pausedUntil, Date.now() + (typeof said.retryAfterMs === 'number' ? said.retryAfterMs : 1000))
      else if (p.version !== null && !(err instanceof Error && err.message === 'stopped')) {
        failed.set(p.id, p.version)
        // Said to every screen, which then leaves the page as it is until it is published again or a day has passed
        if (shown) void convex.mutation(api.pictures.missed, { mountId: shown }).catch(() => {})
      }
    } finally {
      clearTimeout(over)
      if (onMessage) window.removeEventListener('message', onMessage)
      ;(channel as MessageChannel | null)?.port1.close()
      ;(frame as HTMLIFrameElement | null)?.remove()
      shooting.delete(p.id)
      stops.delete(p.id)
      schedule()
    }
  }

  // ---------- the cards on the screen ----------

  const seen = (which: 'inView' | 'near') => (entries: IntersectionObserverEntry[]) => {
    for (const e of entries) {
      const card = byBox.get(e.target)
      if (card) card[which] = e.isIntersecting
    }
    if (which === 'inView') {
      looked = true
      askRevisions()
      told()
    }
    schedule()
  }
  const watched = typeof IntersectionObserver !== 'undefined'
  const onScreen = watched ? new IntersectionObserver(seen('inView')) : null
  const nearby = watched ? new IntersectionObserver(seen('near'), { rootMargin: NEAR }) : null
  const sizes =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((entries) => {
          for (const e of entries) {
            const card = byBox.get(e.target)
            const across = e.devicePixelContentBoxSize?.[0]?.inlineSize ?? e.contentRect.width * devicePixelRatio
            if (card && across > 0) {
              card.across = across
              keepAcross(across)
            }
          }
          schedule()
        })
      : null
  window.addEventListener(
    'scroll',
    () => {
      scrolledAt = Date.now()
    },
    { capture: true, passive: true },
  )
  document.addEventListener('visibilitychange', () => schedule())

  // The state's revision of the pages on the screen, so that a picture of a page whose state has
  // moved on is made again. Asked of the cards on the screen alone, once the grid has been still
  let revisionWatch: (() => void) | null = null
  let revisionKey = ''
  let revisionLater: ReturnType<typeof setTimeout> | undefined
  function askRevisions(): void {
    clearTimeout(revisionLater)
    revisionLater = setTimeout(() => {
      const ids = [...cards.values()]
        .filter((c) => c.inView)
        .map((c) => c.artifactId)
        .slice(0, PICTURE.revisionsAtOnce)
      const key = ids.join()
      if (key === revisionKey) return
      revisionKey = key
      revisionWatch?.()
      revisionWatch = null
      if (!ids.length) return
      const w = convex.watchQuery(api.pictures.revisions, { displayKey: displayKey(), artifactIds: ids })
      revisionWatch = w.onUpdate(() => {
        try {
          for (const r of w.localQueryResult() ?? []) revisions.set(r.artifactId, r.revision)
          schedule()
        } catch {
          // Nothing is known of them, and their pictures stay as they are
        }
      })
    }, QUIET_MS)
  }

  // ---------- the index ----------

  /** Every picture the backend last told of, of both schemes. */
  let latest: Entry[] = []
  /** For each page, its picture in this screen's scheme, or in the other where it has none yet, which is shown until one is drawn. */
  const chosen = (all: Entry[]): Map<string, Entry> => {
    const want = schemeNow()
    const out = new Map<string, Entry>()
    for (const e of all) {
      const had = out.get(e.artifactId)
      if (!had || (had.scheme !== want && e.scheme === want)) out.set(e.artifactId, e)
    }
    return out
  }
  // The screen changed between light and dark: each card shows the picture of its own scheme where there is one, and the rest are drawn
  dark?.addEventListener('change', () => {
    if (!index || !complete) return
    const now = chosen(latest)
    for (const [id, e] of index) if (!now.has(id) && Date.now() - e.at < 10_000) now.set(id, e)
    index = now
    schedule()
  })

  function start(): void {
    if (started) return
    started = true
    startedAt = Date.now()
    // The pages, heard of the moment they arrive, before the site has drawn their cards: their
    // first pictures are decoding while it does
    const list = convex.watchQuery(api.artifacts.list, {})
    const heard = () => {
      try {
        const got = list.localQueryResult()
        if (got) take(got as Listed[])
      } catch {
        // The site hears of it as well, and says so
      }
    }
    list.onUpdate(heard)
    heard()
    const w = convex.watchQuery(api.pictures.index, { displayKey: displayKey() })
    const read = () => {
      let answer: { pictures: Entry[]; misses: { artifactId: string; version: number; at: number }[] } | null | undefined
      try {
        answer = w.localQueryResult() as typeof answer
      } catch {
        // Nothing is had for now, and the cards keep what they show
        return
      }
      if (answer === undefined) return
      if (answer !== null) {
        misses.clear()
        for (const m of answer.misses) misses.set(m.artifactId, m)
      }
      const got = answer?.pictures ?? null
      if (got === null) {
        // A display that is given no pictures, as one that is locked, makes none and shows none
        index = null
        complete = true
        for (const h of held.values()) blank(h)
        told()
        return
      }
      latest = got
      const now = chosen(got)
      // A picture made in this browser a moment ago is there before the index says so
      for (const [id, e] of index ?? [])
        if (Date.now() - e.at < 10_000 && (!now.has(id) || (e.scheme === schemeNow() && now.get(id)?.scheme !== e.scheme))) now.set(id, e)
      for (const [id, h] of held) if (!now.has(id)) blank(h)
      index = now
      complete = true
      // The files no picture names any more
      const named = new Set([...now.values()].map((e) => e.file as string))
      for (const f of files.keys()) if (!named.has(f)) files.delete(f)
      schedule()
      told()
    }
    w.onUpdate(read)
    read()
    // The pictures of the first screen, files and all, in one asking beside the index
    convex.query(api.pictures.first, { displayKey: displayKey(), scheme: schemeNow() }).then(
      (got) => {
        if (complete && !index) return
        for (const { bytes, ...e } of got) {
          files.set(e.file, new Blob([bytes], { type: e.type }))
          if (complete) continue
          index ??= new Map()
          index.set(e.artifactId, e)
        }
        schedule()
      },
      // The index brings them all the same
      () => {},
    )
  }

  /** The pages there are, in the order the grid shows them when nothing else is chosen. */
  let tookFrom: readonly Listed[] | null = null
  function take(list: readonly Listed[]): void {
    if (list === tookFrom) return
    tookFrom = list
    const sorted = [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
    pages = new Map(sorted.map((p) => [p.id, p]))
    schedule()
  }

  let scheduled = false
  function schedule(): void {
    if (scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      const order = nearestFirst()
      // While a page is open its grid keeps the canvases exactly as the reader left them. Before
      // the grid's cards are there, the pictures of the first of them are drawn, from what came
      // with the index, so that the cards have them the moment they are
      if (!hidden) {
        if (cards.size) fetchFiles(order)
        paint(order)
      }
      shootSome(order)
    })
  }

  return {
    listed(list) {
      start()
      if (list) take(list)
    },
    attach(box, artifactId) {
      start()
      const h = heldFor(artifactId)
      const before = cards.get(artifactId)
      if (before) {
        byBox.delete(before.box)
        onScreen?.unobserve(before.box)
        nearby?.unobserve(before.box)
        sizes?.unobserve(before.box)
      }
      const card: Card = { artifactId, box, across: 0, inView: !watched, near: !watched }
      cards.set(artifactId, card)
      byBox.set(box, card)
      box.prepend(h.canvas)
      onScreen?.observe(box)
      nearby?.observe(box)
      sizes?.observe(box)
      schedule()
      return () => {
        if (cards.get(artifactId) !== card) return
        cards.delete(artifactId)
        byBox.delete(box)
        onScreen?.unobserve(box)
        nearby?.unobserve(box)
        sizes?.unobserve(box)
        h.canvas.remove()
        schedule()
      }
    },
    wantsLive,
    gridHidden(now) {
      if (hidden === now) return
      hidden = now
      if (now) {
        live.clear()
        for (const stop of [...stops.values()]) stop()
      }
      told()
      schedule()
    },
    isHidden: () => hidden,
    quiet(now) {
      if (quieted === now) return
      quieted = now
      if (now) for (const stop of [...stops.values()]) stop()
      schedule()
    },
    holdLive(artifactId) {
      live.add(artifactId)
    },
    drawnLive(artifactId, mountId, version, revision, picture) {
      keepShot(artifactId, mountId, version, revision, picture).catch(() => {
        failed.set(artifactId, version)
        live.delete(artifactId)
        told()
      })
    },
    liveFailed(artifactId) {
      const p = pages.get(artifactId)
      if (p?.version != null) failed.set(artifactId, p.version)
      live.delete(artifactId)
      told()
      schedule()
    },
    watch(fn) {
      watchers.add(fn)
      return () => void watchers.delete(fn)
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

/** Whether a card shows its page live for now, as the grid's pictures say. */
export function useWantsLive(s: Studio, artifactId: Id<'artifacts'>): boolean {
  return useSyncExternalStore(s.watch, () => s.wantsLive(artifactId))
}
