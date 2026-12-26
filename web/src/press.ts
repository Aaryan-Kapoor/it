// What every press of a pointer is asked before anything of the site hears it: whether it is the
// second of two, and falls on what the first has just brought up, moved or uncovered. A dialog, a
// sheet, a menu, another view and a card that comes back all lie where something else was pressed a
// moment before, and the second press was aimed at that.
import { CALL_STILL_MS } from './call'
import { DRAWN_MS, onceDrawnFor } from './still'

/** What a press is for, whatever part of it is under the pointer. */
const PRESSABLE =
  'a[href], button, input, select, textarea, label, summary, [role="button"], [role^="menuitem"], [role="radio"], [role="option"], [role="slider"]'
/** How far from the first press the second may fall and still be its second: a finger comes down less surely than a mouse. */
const NEAR = { finger: 40, mouse: 16 }
/** How close together what lies about a press is looked at, and how far something may move and be taken to have stayed. */
const STEP = 8
/** A press held for as long as this is not the first of two: it asks for a menu, which is under the finger as it lifts. */
const HELD_MS = 500
/** How long after a finger is lifted the click that its tap makes may still come. */
const CLICK_COMES_MS = 400
/** How long at most a press on a shield is taken to be held down. By then what lies there has been in sight for long. */
const RESTS_MS = 10_000

/**
 * How far back at most a press is dated from when the site hears of it. The browser says when it was
 * made, which is a little earlier, and more than a little on a slow computer. One whose clock is
 * wrong must not have every press be taken for one made long ago.
 */
const HEARD_LATE_MS = 500
/** When a press was made. */
const madeAt = (e: Event, heard: number): number => (e.timeStamp < heard && heard - e.timeStamp <= HEARD_LATE_MS ? e.timeStamp : heard)

/**
 * The site's own shields. Each lies for a moment over something that has just come or moved by itself,
 * and takes every press there meanwhile.
 */
const SHIELD = '.embed-shield, .note-shield, .cw-shield, .ws-shield, .grid-shield, .call-shield'
/**
 * What lies at a point as the person sees it. What is under a shield or a cover is in sight all the
 * while, and is only not to be pressed yet: with that gone nothing has come up there.
 */
function seenAt(x: number, y: number): Element | null {
  const el = document.elementFromPoint(x, y)
  const over = `${SHIELD}, .press-cover`
  return el?.matches(over) ? (document.elementsFromPoint(x, y).find((e) => !e.matches(over)) ?? null) : el
}

/** What was pressed, or else what was under the pointer. */
const thingOf = (el: Element): Element => el.closest(PRESSABLE) ?? el
/** What it says it does. A field says what is typed in it, which is no part of that. */
const wordsOf = (el: Element): string =>
  el.matches(PRESSABLE) && !el.matches('input, select, textarea') ? (el.getAttribute('aria-label') ?? el.textContent ?? '') : ''

/** Where a press fell and what was there then, as it was: whatever is not there as it was has come, gone or moved since. */
interface Press {
  x: number
  y: number
  near: number
  at: number
  /** Until when what is new there takes no press. */
  until: number
  address: string
  on: Element
  /** All that it fell in, from what was under the pointer itself outwards. */
  in: Set<Element>
  /** What was under each point about it, every `STEP` pixels. */
  there: { x: number; y: number; thing: Element }[]
  /** Each of those things as it was. */
  was: Map<Element, { left: number; top: number; words: string }>
  /** What lies there now, and whether it was not there then. */
  under: Element | null
  isNew: boolean
  /**
   * The cover over a frame that has come there. A press in a frame is heard by the frame alone, so what
   * one shows can be kept from it by nothing else: the page that a card opens, or the one under a box
   * that closed. Where a shield took the press, a frame may have lain under that all along, which is not new.
   */
  cover: HTMLElement | null
}

/** The site's cover over a part of the window, which takes a press and does nothing with it. */
function coverOver(left: number, top: number, width: number, height: number): HTMLElement {
  const cover = document.createElement('div')
  cover.className = 'press-cover'
  cover.setAttribute('aria-hidden', 'true')
  cover.style.cssText = `left: ${left}px; top: ${top}px; width: ${width}px; height: ${height}px`
  document.body.append(cover)
  return cover
}

/**
 * Keeps a press from what lay under something with a frame in it, for `CALL_STILL_MS` from when it
 * goes: a call that is answered in its small page goes by that press, which its frame alone heard, and
 * the second press of two would be one on the page that it lay over. Told as it is about to go. Where
 * the view it was in goes with it, nothing is kept.
 */
export function coverWhereItWas(el: Element | null): void {
  const holder = el?.parentElement
  const r = el?.getBoundingClientRect()
  if (!holder || !r?.width) return
  queueMicrotask(() => {
    if (!holder.isConnected || el?.isConnected) return
    const cover = coverOver(r.left, r.top, r.width, r.height)
    onceDrawnFor(CALL_STILL_MS, () => cover.remove())
  })
}

/** Whether what lies at a point now was not there, or not as it is, when it was pressed first. */
function isNew(el: Element, x: number, y: number, first: Press): boolean {
  // Another view: what looks the same there leads on from it
  if (location.pathname !== first.address) return true
  const thing = thingOf(el)
  const was = first.was.get(thing)
  // The arrow that was pressed may move a little as the number beside it grows, and is the same arrow
  if (thing === first.on) return was?.words !== wordsOf(thing)
  const about = first.there.filter((p) => Math.hypot(p.x - x, p.y - y) <= STEP).map((p) => p.thing)
  const r = thing.getBoundingClientRect()
  if (was && about.includes(thing)) return was.words !== wordsOf(thing) || Math.hypot(r.left - was.left, r.top - was.top) > STEP
  if (thing.matches(PRESSABLE)) return true
  // Ground that lies where the press was, and was not under it, such as what a sheet is drawn over
  if (r.left <= first.x && first.x <= r.right && r.top <= first.y && first.y <= r.bottom) return !first.in.has(thing)
  // Words or room beside it, in what was there already
  return !about.some((t) => t !== document.body && t.contains(thing))
}

/**
 * Keeps the second of two presses, or one more a moment after, from what the first has just brought
 * up, moved or uncovered. It lands nowhere: it chooses nothing, closes nothing, and takes the
 * keyboard from nothing. What came up less than `CALL_STILL_MS` ago where a press was takes none
 * there. This is one rule for everything the site draws, so nothing that opens or closes has a cover
 * of its own for it. What comes or moves by itself, with no press before it, has (`useStill` in call.tsx).
 *
 * What was there all along, as it is, takes a press as soon as it comes: the same arrow or Next
 * pressed fast, and the button beside the one just pressed. So does what came up further off than a
 * second press falls, such as a row of a menu that the pointer went to. The keyboard, and what
 * presses for a person who uses neither, are held up by none of it. Answers what stops it.
 */
export function guardPresses(): () => void {
  // Where nothing is laid out, nothing is under a pointer
  if (typeof document.elementFromPoint !== 'function') return () => {}
  /**
   * The presses that may yet be followed by a second, each with what was there as it was made: the last
   * that reached the site, and each after it that a shield took. One that reaches the site ends those
   * before it: whoever pressed something else has seen what was there as they did. One that a shield took
   * ends none, wherever it was, and what comes up where one of them was has been seen no more for it.
   */
  let presses: Press[] = []
  /** Those of them that the press the browser speaks of now is, or was the second of. */
  let its: Press[] = []
  /** Whether the press the browser speaks of now is a first one, which is not over yet. */
  let isFirst = false
  /** Until when what the browser makes of the press that was taken is taken with it. */
  let taking = 0
  /** The shield that took the press the browser speaks of now, and until when what it makes of that press may still come. */
  let shield: { el: Element; until: number } | null = null
  let frame = 0
  /** When the site last looked. */
  let looked = 0
  /**
   * For how long the site has stood still since. A computer may stand still for a moment just as
   * something is drawn, and has the site hear only afterwards of a press made meanwhile, which would
   * seem to have come long after the first. That time is not counted: nobody could see what came.
   */
  const stood = (now: number) => (frame ? Math.max(0, now - looked - DRAWN_MS) : 0)
  /** Adds the time the site stood still to what is left of each, as it looks again. */
  const counted = (now: number) => {
    for (const p of presses) p.until += stood(now)
    looked = now
  }
  const uncover = (p: Press) => {
    p.cover?.remove()
    p.cover = null
  }
  /** Adds one to those of them that go on, and lets go of the rest. */
  const add = (one: Press, stays: (p: Press) => boolean) => {
    for (const p of presses) if (!stays(p)) uncover(p)
    presses = [...presses.filter(stays), one]
    its = [one]
  }
  /**
   * The cover over a frame that has come free under a press that a shield took, for as long as that is
   * held, and then until its click has come or can come no more. As a pen lifts, the browser would press
   * what lies there. A finger's lift makes no click (`makesNoClick`), and a mouse presses only what it both
   * went down and up on, but the site has to hear of either, and what falls on a frame is heard by that alone.
   */
  let rests: HTMLElement | null = null
  const lifted = () => {
    rests?.remove()
    rests = null
  }
  /** Nothing more comes of the press that a shield took. */
  const isOver = () => {
    shield = null
    lifted()
  }

  const note = (e: PointerEvent, now: number, seen: Element): Press => {
    const { clientX: x, clientY: y } = e
    const near = e.pointerType === 'mouse' ? NEAR.mouse : NEAR.finger
    const there: Press['there'] = []
    const was: Press['was'] = new Map()
    const on = thingOf(seen)
    const lies = (thing: Element, x: number, y: number) => {
      there.push({ x, y, thing })
      if (was.has(thing)) return
      const { left, top } = thing.getBoundingClientRect()
      was.set(thing, { left, top, words: wordsOf(thing) })
    }
    lies(on, x, y)
    for (let dx = -near; dx <= near; dx += STEP)
      for (let dy = -near; dy <= near; dy += STEP) {
        const el = seenAt(x + dx, y + dy)
        if (el) lies(thingOf(el), x + dx, y + dy)
      }
    const holds = new Set<Element>()
    for (const from of [e.target as Element, seen]) for (let el: Element | null = from; el; el = el.parentElement) holds.add(el)
    return { x, y, near, at: now, until: now + CALL_STILL_MS, address: location.pathname, on, in: holds, there, was, under: on, isNew: false, cover: null }
  }
  /** Looks at what lies there now: what comes later than at once, and what is still on its way up, counts from when it came. */
  const look = () => {
    const now = performance.now()
    counted(now)
    for (const p of presses) {
      const el = seenAt(p.x, p.y)
      const under = el && thingOf(el)
      if (!under || now >= p.until) continue
      if (under !== p.under) {
        p.under = under
        p.isNew = isNew(under, p.x, p.y, p)
        if (p.isNew) p.until = now + CALL_STILL_MS
      }
      // One under a shield is kept from presses by that for as long, and then by the cover if it is not over here
      if (p.isNew && !p.cover && under.tagName === 'IFRAME' && !document.elementFromPoint(p.x, p.y)?.matches(SHIELD))
        p.cover = coverOver(p.x - p.near, p.y - p.near, 2 * p.near, 2 * p.near)
    }
    const [held] = its
    if (shield && held && now - held.at > RESTS_MS) isOver()
    if (!shield || now >= shield.until) lifted()
    else if (!rests && held && seenAt(held.x, held.y)?.tagName === 'IFRAME' && !document.elementFromPoint(held.x, held.y)?.matches(SHIELD))
      rests = coverOver(held.x - held.near, held.y - held.near, 2 * held.near, 2 * held.near)
  }
  // As soon as anything is drawn, so that no press finds a frame that has come and no cover yet, and
  // on each frame the browser draws, as what is on its way up moves with nothing drawn anew
  const drawn = new MutationObserver(look)
  const rest = () => {
    drawn.disconnect()
    cancelAnimationFrame(frame)
    frame = 0
    presses.forEach(uncover)
    lifted()
  }
  const watch = () => {
    if (frame) return
    drawn.observe(document.body, { subtree: true, childList: true, attributes: true })
    looked = performance.now()
    frame = requestAnimationFrame(function again() {
      look()
      for (const p of presses) if (looked >= p.until) uncover(p)
      // One may be held for longer than anything counts
      if (!(shield && looked < shield.until) && presses.every((p) => looked >= p.until)) return rest()
      frame = requestAnimationFrame(again)
    })
  }

  const take = (e: Event) => {
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  const down = (e: PointerEvent) => {
    // Another finger, which says nothing of the press that is going on
    if (!e.isPrimary) return
    taking = 0
    isFirst = false
    isOver()
    if (e.button !== 0 || !(e.target instanceof Element)) return
    const { target } = e
    const now = performance.now()
    const made = madeAt(e, now)
    counted(now)
    const near = presses.filter((p) => made < p.until && Math.hypot(e.clientX - p.x, e.clientY - p.y) <= p.near)
    if (target.matches(SHIELD)) {
      // It reaches nothing, whatever this says, and holds up nothing that was in sight as it was made
      shield = { el: target, until: Number.POSITIVE_INFINITY }
      add(note(e, now, seenAt(e.clientX, e.clientY) ?? target), (p) => made < p.until)
      if (e.pointerType !== 'mouse') makesNoClick(target, shield)
      return watch()
    }
    // What is pressed on a cover is neither a first press nor one on what is under it
    const covered = target.matches('.press-cover')
    const second = near.filter((p) => covered || isNew(target, e.clientX, e.clientY, p))
    if (!second.length && !covered) {
      add(note(e, now, target), () => false)
      isFirst = true
      return watch()
    }
    its = second
    for (const p of second) {
      p.at = now
      p.until = now + CALL_STILL_MS
    }
    taking = Number.POSITIVE_INFINITY
    take(e)
    watch()
  }
  /** What may be followed by a second counts from when it is let go of. */
  const renew = (now: number) => {
    counted(now)
    // Held for long on a shield, it asked for no menu: that has gone, or is still there, as after any other
    for (const p of its) if (shield || now - p.at < HELD_MS) p.until = Math.max(p.until, now + CALL_STILL_MS)
    watch()
  }
  const up = (e: PointerEvent) => {
    if (!e.isPrimary) return
    const now = performance.now()
    renew(now)
    const took = shield
    if (took) {
      took.until = now + CLICK_COMES_MS
      // It became a scroll, or something else of the browser's own, and makes no click
      if (e.type === 'pointercancel') isOver()
      // The click of a mouse comes at once, or not at all
      else if (e.pointerType === 'mouse') setTimeout(() => shield === took && isOver())
    }
    if (!taking && !fromUnder(e)) return
    if (taking) taking = now + CLICK_COMES_MS
    if (e.type === 'pointerup') take(e)
  }
  /**
   * Has the browser make no click of a finger's press that a shield took, as it lifts. It would fall on
   * whatever lies there by then, in the frame of a page too, and there would be no knowing when: Safari
   * sends none where nothing under a finger takes one. Said to the shield itself, which hears the finger
   * lift even where it has gone by then. A finger that scrolled makes none anyway.
   */
  const makesNoClick = (el: Element, took: NonNullable<typeof shield>) => {
    const lifts = (e: Event) => {
      if (e.cancelable) e.preventDefault()
      if (shield !== took) return
      renew(performance.now())
      isOver()
    }
    el.addEventListener('touchend', lifts, { once: true })
  }
  /** A mouse that moves with its button up was let go of where the site did not hear it, as outside the window. */
  const moved = (e: PointerEvent) => {
    if (shield?.until === Number.POSITIVE_INFINITY && e.pointerType === 'mouse' && !(e.buttons & 1)) up(e)
  }
  /**
   * Whether what the browser makes of a press that a shield took falls on something else. A finger that
   * rests on a shield until that has gone would press what lay under it as it lifts.
   */
  const fromUnder = (e: MouseEvent): boolean => shield !== null && performance.now() < shield.until && e.target !== shield.el
  /**
   * Whether a press that is not over yet falls on what came up under it meanwhile. A finger that rests
   * on a card opens its menu, and as it lifts, some browsers click what lies there by then: a row of it.
   */
  const cameUnder = (e: MouseEvent): boolean => {
    const [first] = its
    if (!isFirst || !first || !(e.target instanceof Element) || !isNew(e.target, e.clientX, e.clientY, first)) return false
    // The click that a label gives its field is no press on what is under the finger
    const under = document.elementFromPoint(e.clientX, e.clientY)
    return under !== null && thingOf(under) === thingOf(e.target)
  }
  const after = (e: MouseEvent) => {
    // A click that no pointer made is the keyboard's, or a script's
    if (e.type === 'click' && e.detail === 0) return
    if (performance.now() < taking || fromUnder(e) || cameUnder(e)) take(e)
    // The last that the browser makes of a press
    if (e.type === 'click') isOver()
  }
  const heard = [
    ['pointerdown', down],
    ['pointerup', up],
    ['pointercancel', up],
    ['pointermove', moved],
    ...(['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu'] as const).map((kind) => [kind, after] as const),
  ] as const
  // Before anything else of the site hears them
  for (const [kind, then] of heard) window.addEventListener(kind, then as EventListener, true)
  return () => {
    for (const [kind, then] of heard) window.removeEventListener(kind, then as EventListener, true)
    rest()
  }
}
