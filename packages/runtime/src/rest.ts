// A page the person has just left, kept as it is in case they come back to it.
//
// The site can keep the frame of a page that was open a moment ago, out of sight, so that the page
// is there at once when it is opened again: as it was left, with nothing loaded anew. It asks the
// document to rest (`it:rest`) as the page goes from the screen, and closes its channel. A document
// rests only where it is still. One that has made a sound, or has a video, a frame, something on its
// way to the site or much in memory says that it does not (`it:stirs`), and so does one that is seen
// to do anything by itself while it rests: changing itself or what it has drawn, asking for something, setting one timer after another,
// opening a dialog. The site then takes its frame away, as it does with a page whose script knows
// nothing of this, and the page is opened anew the next time.
//
// Nor does one rest in which the person typed anything since it was loaded, whatever became of it: a
// page may have put the words anywhere by then, and whoever opens it next is not to read them. Nor one
// that ever had a frame of its own, in which that is not heard here.
//
// A page that is open is left as it is by all this. Only what makes a sound, and what asks for words,
// is seen to be called, by a function in the place of the browser's own that calls it. While a document rests, and only then,
// what would reach a person who is looking at something else does nothing but say that the page
// stirs. A page that has taken hold of the browser's own before can go round that, for as long as
// the site keeps a page.
import { partsOf } from './live'

/** How soon after one another a document that rests is looked at: twice within the first seconds, and then every so often. */
const LOOKS_MS = [1000, 1000]
const LOOK_EVERY_MS = 5000
/** The most a document that rests may hold: elements, bytes of its pictures and canvases as they are drawn, and bytes of its script's memory, where the browser says that. */
const MOST = { elements: 20_000, drawn: 64 * 1024 * 1024 }
/** And where nobody can say how much memory there is. */
const SMALL = { elements: 5_000, drawn: 16 * 1024 * 1024 }
const HEAP_MOST = 64 * 1024 * 1024
const CANVASES_MOST = 20
/** How wide and high the copies of what it has drawn are, which are compared with one another. */
const COPY = 96

type Call = (this: unknown, ...given: unknown[]) => unknown
type Loose = Record<string, unknown>

/** A function that goes by the name and the number of arguments of the browser's own it stands for, and like it makes nothing with `new`. */
function like(native: Call, name: string, does: Call): Call {
  const made = {
    [name](this: unknown, ...given: unknown[]) {
      return does.apply(this, given)
    },
  }[name] as Call
  Object.defineProperty(made, 'length', { value: native.length, configurable: true })
  return made
}

/**
 * `ready` says whether nothing of the document's is on its way to the site, `own` whether an address
 * is one this script itself asks at, and `stirs` tells the site that the document does not rest.
 */
export function rest(win: Window & typeof globalThis, { ready, own, stirs }: { ready: () => boolean; own: (address: string) => boolean; stirs: () => void }) {
  // Taken before any of the page's own scripts has run
  const { setTimeout: later, clearTimeout: never, MutationObserver: Changes, PerformanceObserver: Asks } = win
  const kinds = win as unknown as Record<string, { prototype: object } | undefined>
  let resting = false
  let said = false
  /** Whether the page has made a sound, or something that can. */
  let sounded = false
  /** Whether the person typed, ticked, chose, pasted or dropped anything in it since it was loaded, or the page may have words they said. */
  let wrote = false
  /** Whether it ever had a frame of its own. What the person typed in that was heard by nobody here, and may be on the page since. */
  let framed = false
  let looking: ReturnType<typeof setTimeout> | undefined
  const watchers: { disconnect: () => void }[] = []
  /** How each thing that was put in the place of the browser's own while the document rests is taken away again. */
  const putBack: (() => void)[] = []

  const stir = () => {
    if (!resting || said) return
    said = true
    never.call(win, looking)
    for (const watcher of watchers.splice(0)) watcher.disconnect()
    stirs()
  }

  // Every sound a script makes goes through one of these: an element that plays, in the document or
  // not, a sound that is made and led to the speakers, and speech
  for (const [kind, name] of [
    ['HTMLMediaElement', 'play'],
    ['AudioNode', 'connect'],
    ['SpeechSynthesis', 'speak'],
  ] as const) {
    const owner = kinds[kind]?.prototype as Loose | undefined
    const native = owner?.[name] as Call | undefined
    if (!owner || typeof native !== 'function') continue
    owner[name] = like(native, name, function (this: unknown, ...given: unknown[]) {
      sounded = true
      if (!resting) return native.apply(this, given)
      stir()
      return name === 'play' ? new Promise(() => {}) : undefined
    })
  }

  // Heard before any of the page's own listeners. What goes into a field, in whatever way, says so
  // itself, and a key that writes a letter is one also where the page has no field for it
  const writes = () => {
    wrote = true
  }
  for (const kind of ['input', 'change', 'beforeinput', 'compositionstart', 'paste', 'drop']) win.addEventListener(kind, writes, true)
  win.addEventListener(
    'keydown',
    (e) => {
      // One of a screen's keyboard, or of a language written with several keys for one letter, names no
      // key, and what a browser fills in by itself has none
      const key = e.key ?? ''
      // A space by itself scrolls the page or presses a button. In a field, the field says that it came
      const letter = key !== ' ' && ([...key].length < 2 || ['Process', 'Unidentified', 'Dead'].includes(key))
      if (letter && (!(e.ctrlKey || e.metaKey) || e.getModifierState?.('AltGraph'))) writes()
    },
    true,
  )
  const asksFor = (win as unknown as Loose).prompt as Call | undefined
  if (typeof asksFor === 'function')
    (win as unknown as Loose).prompt = like(asksFor, 'prompt', (...given) => {
      const words = asksFor.apply(win, given)
      if (words !== null) writes()
      return words
    })

  /** Puts something in the place of the browser's own until the person is back. One that a page has kept hold of goes on to the browser's own then. */
  const hold = (owner: object | undefined, name: string, does?: (native: Call) => Call) => {
    const had = owner && Object.getOwnPropertyDescriptor(owner, name)
    if (!had || typeof had.value !== 'function' || !had.configurable) return
    const native = had.value as Call
    const held = does?.(native)
    const mine = function (this: unknown, ...given: unknown[]) {
      if (!resting) return new.target ? Reflect.construct(native, given) : native.apply(this, given)
      if (held) return held.apply(this, given)
      stir()
      return undefined
    }
    Object.defineProperty(owner, name, { ...had, value: mine })
    putBack.push(() => {
      if (Object.getOwnPropertyDescriptor(owner, name)?.value === mine) Object.defineProperty(owner, name, had)
    })
  }
  const holdAll = () => {
    for (const name of ['alert', 'confirm', 'prompt', 'print', 'open']) hold(win, name)
    const proto = (kind: string) => kinds[kind]?.prototype
    for (const [kind, names] of [
      ['HTMLElement', ['click']],
      ['HTMLInputElement', ['showPicker']],
      ['HTMLSelectElement', ['showPicker']],
      ['HTMLFormElement', ['submit', 'requestSubmit']],
      ['History', ['pushState', 'replaceState', 'back', 'forward', 'go']],
      ['Navigator', ['vibrate']],
    ] as const)
      for (const name of names) hold(proto(kind), name)
    // A click made by a script follows a link as `click()` does
    hold(
      proto('EventTarget'),
      'dispatchEvent',
      (native) =>
        function (this: unknown, ...given: unknown[]) {
          if ((given[0] as Event | undefined)?.type !== 'click') return native.apply(this, given)
          stir()
          return false
        },
    )
    // One that plays by itself as it is made is never told to
    hold(
      proto('Document'),
      'createElement',
      (native) =>
        function (this: unknown, ...given: unknown[]) {
          if (/^(audio|video|iframe)$/i.test(String(given[0]))) stir()
          return native.apply(this, given)
        },
    )
    for (const name of ['Audio', 'AudioContext', 'webkitAudioContext'])
      hold(win, name, (native) => (...given: unknown[]) => {
        stir()
        return Reflect.construct(native, given)
      })
  }

  /** What a canvas shows, small: null where it cannot be read, or shows nothing, as one that is drawn in a way that leaves nothing to read. */
  const copyOf = (canvas: HTMLCanvasElement, on: CanvasRenderingContext2D): Uint8ClampedArray | null => {
    if (!canvas.width || !canvas.height) return null
    try {
      on.clearRect(0, 0, COPY, COPY)
      on.drawImage(canvas, 0, 0, COPY, COPY)
      const { data } = on.getImageData(0, 0, COPY, COPY)
      return data.some((byte) => byte !== 0) ? data : null
    } catch {
      return null
    }
  }
  const copies = (canvases: HTMLCanvasElement[]): Uint8ClampedArray[] | null => {
    if (!canvases.length) return []
    const scratch = win.document.createElement('canvas')
    scratch.width = scratch.height = COPY
    const on = scratch.getContext('2d', { willReadFrequently: true })
    if (!on) return null
    on.imageSmoothingQuality = 'medium'
    const all = canvases.map((canvas) => copyOf(canvas, on))
    return all.includes(null) ? null : (all as Uint8ClampedArray[])
  }

  /** What is watched of the document where it can rest, with its canvases, and null where it cannot, or is too large to be kept. */
  const parts = (most: typeof MOST): { watched: ParentNode[]; canvases: HTMLCanvasElement[] } | null => {
    const { document: doc } = win
    if (sounded || wrote || framed || win.length > 0 || doc.readyState !== 'complete' || !ready()) return null
    const { memory } = win.performance as { memory?: { usedJSHeapSize?: number } }
    if ((memory?.usedJSHeapSize ?? 0) > HEAP_MOST) return null
    // What plays by itself outside the document has been asked for by its kind
    if (
      (win.performance.getEntriesByType?.('resource') as { initiatorType?: string }[] | undefined)?.some((e) => /^(audio|video)$/.test(e.initiatorType ?? ''))
    )
      return null
    const { shown, stamped, all } = partsOf(doc)
    if (!all) return null
    let elements = 0
    let drawn = 0
    const canvases: HTMLCanvasElement[] = []
    for (const part of [doc, ...shown, ...stamped])
      for (const el of part.querySelectorAll('*')) {
        if (++elements > most.elements || /^(audio|video|iframe|frame|object|embed)$/.test(el.localName)) return null
        if (el.localName === 'img') drawn += (el as HTMLImageElement).naturalWidth * (el as HTMLImageElement).naturalHeight * 4
        else if (el.localName === 'canvas') {
          canvases.push(el as HTMLCanvasElement)
          drawn += (el as HTMLCanvasElement).width * (el as HTMLCanvasElement).height * 4
        }
        if (drawn > most.drawn) return null
      }
    return canvases.length > CANVASES_MOST ? null : { watched: [doc, ...shown], canvases }
  }

  /**
   * Looks whether the document goes on drawing, and whether it goes on setting timers. A browser
   * numbers the timers of a document one after another, so where the next of this script's own does
   * not follow on its last, the page has set one in between.
   */
  const lookOn = (look: number, canvases: HTMLCanvasElement[], was: Uint8ClampedArray[], last?: number) => {
    const mine = later.call(
      win,
      () => {
        if (look < LOOKS_MS.length && canvases.length) {
          const now = copies(canvases)
          if (!now?.every((copy, i) => copy.every((byte, at) => byte === was[i]?.[at]))) return stir()
        }
        lookOn(look + 1, canvases, was, mine)
      },
      LOOKS_MS[look] ?? LOOK_EVERY_MS,
    ) as unknown as number
    looking = mine as unknown as typeof looking
    if (last !== undefined && mine !== last + 1) stir()
  }

  return {
    resting: () => resting,
    stir,
    writes,
    /** A frame of the page's own is in it, or was made. */
    frames: () => {
      framed = true
    },
    /** Rests, where the document can. `small`: nobody knows how much memory there is. Says whether it does. */
    begin(small: boolean): boolean {
      const found = parts(small ? SMALL : MOST)
      const was = found && copies(found.canvases)
      if (!found || !was) return false
      resting = true
      said = false
      const changes = new Changes(stir)
      watchers.push(changes)
      for (const part of found.watched) changes.observe(part, { subtree: true, childList: true, attributes: true, characterData: true })
      try {
        const asks = new Asks((list) => {
          if (list.getEntries().some((e) => !own(e.name))) stir()
        })
        watchers.push(asks)
        asks.observe({ type: 'resource' })
      } catch {}
      holdAll()
      // A step to another part of the page is the browser's alone to take, and is only heard of
      for (const kind of ['hashchange', 'popstate']) win.addEventListener(kind, stir)
      watchers.push({
        disconnect: () => {
          for (const kind of ['hashchange', 'popstate']) win.removeEventListener(kind, stir)
        },
      })
      lookOn(0, found.canvases, was)
      return true
    },
    /** Goes on, as the person is back at the page: everything of the browser's is where it was. */
    end(): void {
      if (!resting) return
      resting = false
      never.call(win, looking)
      for (const watcher of watchers.splice(0)) watcher.disconnect()
      for (const back of putBack.splice(0)) back()
    },
  }
}
export type Quiet = ReturnType<typeof rest>
/** In the place of all that where no page is kept (KEEPS_PAGES). */
export const NEVER_RESTS: Quiet = { resting: () => false, stir: () => {}, writes: () => {}, frames: () => {}, begin: () => false, end: () => {} }
