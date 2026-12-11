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
// A picture is made only of a page the person has opened, by the page itself, a moment after it
// is shown (`mount.tsx`): no page is run that the person has not opened, since some pages begin
// something, or send something, as they are opened. A card whose page has never been opened, or
// has none as it stands, shows the picture of a version before, or its cover.
import { PICTURE } from '@it/protocol'
import type { ConvexReactClient } from 'convex/react'
import { api, displayKey, type Id } from './lib'

/** How far beyond the screen a card is near enough to be drawn sharp whatever the room. */
const NEAR = '1800px 0px'
/** How long a picture is kept as it is after it was made, though the page's state has changed since. */
const AFRESH_MS = 60_000
/** The size a canvas far from the screen is drawn at, where there is no room to draw it sharp. */
const SMALL = { width: 128, height: 80 }
/** How many pictures are decoded at once, and how many askings for files are on their way at once. */
const DECODING = 8
/** How many of the first pages are drawn sharp before their cards are on the screen, which is about a screen and a half. */
const AHEAD_OF_CARDS = 16
/** Where this browser keeps the width its cards were last drawn at, so that pictures can be drawn before the cards are there to be measured. */
const ACROSS = 'it.cardAcross'
const FETCHING = 3
/** How long the rest of the grid waits at most for the first screen's pictures to be drawn. */
const FIRST_SCREEN_MOST_MS = 500
/** How long a file asked for and not given is left before it is asked for again. */
const MISSING_MS = 30_000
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
let acrossKept: number | null = null
function lastAcross(): number {
  if (acrossKept !== null) return acrossKept
  try {
    const n = Number(localStorage.getItem(ACROSS))
    acrossKept = Number.isFinite(n) && n > 0 && n <= 4096 ? n : 0
  } catch {
    acrossKept = 0
  }
  return acrossKept
}
function keepAcross(across: number): void {
  if (Math.abs(across - lastAcross()) < 2) return
  acrossKept = Math.round(across)
  try {
    localStorage.setItem(ACROSS, String(Math.round(across)))
  } catch {
    // Measured afresh on the next visit
  }
}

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
  /** Whether the cards on the screen have their pictures drawn, or have waited long enough for them: the rest of the grid is drawn after. */
  firstScreenDrawn(): boolean
  /** The grid is hidden under a page opened from it, or shown again. */
  gridHidden(hidden: boolean): void
  isHidden(): boolean
  /** Whether a picture is wanted of a page that is open, at the version and state's revision it shows: there is none of it in this screen's scheme as it stands. */
  wantsPicture(artifactId: Id<'artifacts'>, version: number, revision: number): boolean
  /** Keeps the picture an open page drew of itself. */
  drawnOpen(artifactId: Id<'artifacts'>, mountId: string, version: number, revision: number, picture: ImageBitmap): Promise<void>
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
  const asking = new Set<string>()
  /** Files asked for and not given, as of a picture taken away meanwhile, with when: they are not asked for again for a while. */
  const missing = new Map<string, number>()
  let fetching = 0
  let decoding = 0
  let started = false
  /** Whether the grid is hidden under a page opened from it: it is kept as it is, and nothing on it is drawn. */
  let hidden = false
  /** Whether the first screen's pictures are drawn, or have been waited for long enough. */
  let firstDone = false
  const firstScreen = () => {
    if (firstDone) return
    const shown = [...cards.values()].filter((c) => c.inView)
    if (!shown.length || !index) return
    if (shown.every((c) => !index?.has(c.artifactId) || held.get(c.artifactId)?.file)) {
      firstDone = true
      told()
    }
  }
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
        firstScreen()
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
      if (!file || files.has(file) || asking.has(file) || Date.now() - (missing.get(file) ?? -Infinity) < MISSING_MS) continue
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
          const given = new Set(got.map((g) => g.file as string))
          for (const f of wanted) if (!given.has(f)) missing.set(f, Date.now())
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

  /** Whether the picture kept of a page is of it as an open page shows it: its version, this screen's scheme, and its state, give or take a minute. */
  const wantsPicture = (artifactId: string, version: number, revision: number): boolean => {
    if (!index || !complete) return false
    const e = index.get(artifactId)
    // A picture drawn as the other scheme shows the page in colours this screen does not
    if (!e || e.version !== version || e.scheme !== schemeNow()) return true
    return revision > e.revision && Date.now() - e.at >= AFRESH_MS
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
    madeHere.set(artifactId, Date.now())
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

  // ---------- the cards on the screen ----------

  const seen = (which: 'inView' | 'near') => (entries: IntersectionObserverEntry[]) => {
    for (const e of entries) {
      const card = byBox.get(e.target)
      if (card) card[which] = e.isIntersecting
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

  // ---------- the index ----------

  /** The pictures made in this browser, by page, and when by this browser's own clock: the index is told of each a moment later. */
  const madeHere = new Map<string, number>()
  const justMadeHere = (id: string) => Date.now() - (madeHere.get(id) ?? -Infinity) < 10_000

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
  const onSchemeChange = (fn: () => void) => {
    // Older Safari has only `addListener`, and some browsers neither
    if (typeof dark?.addEventListener === 'function') dark.addEventListener('change', fn)
    else if (typeof dark?.addListener === 'function') dark.addListener(fn)
  }
  onSchemeChange(() => {
    if (!index || !complete) return
    const now = chosen(latest)
    for (const [id, e] of index) if (!now.has(id) && justMadeHere(id)) now.set(id, e)
    index = now
    schedule()
  })

  function start(): void {
    if (started) return
    started = true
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
        if (justMadeHere(id) && (!now.has(id) || (e.scheme === schemeNow() && now.get(id)?.scheme !== e.scheme))) now.set(id, e)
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
        // An answer that is no list of pictures, as from a backend without them, has nothing to draw
        if ((complete && !index) || !Array.isArray(got)) return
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
      // The rest of the grid waits for the first screen's pictures no longer than this
      if (!firstDone && cards.size === 1)
        setTimeout(() => {
          if (firstDone) return
          firstDone = true
          told()
        }, FIRST_SCREEN_MOST_MS)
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
    gridHidden(now) {
      if (hidden === now) return
      hidden = now
      told()
      schedule()
    },
    isHidden: () => hidden,
    firstScreenDrawn: () => firstDone,
    wantsPicture,
    drawnOpen: keepShot,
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
