// What an agent asks of the page's window, through the site that shows it (`it look`, `it view`).
//
// The site can scale the frame a page is in, and cannot see into it. So it asks this script what
// there is on the page and where, and to bring a thing into the window: by the name a person would
// give it, by the `ref` a look gave it, or by a CSS selector. The script only reads the page and
// scrolls it. It presses nothing, types nothing and changes nothing of the document, and marks a
// thing with an animation of its outline, which leaves the thing's own styles alone.
//
// What is said of a field is what it is called, never what is in it: an agent reads what a person
// chose from the page's state, where the page put it, and not from what they are still typing.
import { type PageAsk, type PageSaw, type ScrollTo, type SiteToPage, VIEW, type ViewBox, type ViewThing } from '@it/protocol'
import { windowEdges } from './embeds'

type Answer = { ok: true; saw: PageSaw } | { ok: false; why: 'not_found' }
type Kind = ViewThing['kind']

/** The elements a person would name, and what each is. The first that fits an element says what it is. */
const KINDS: readonly (readonly [Kind, string])[] = [
  ['heading', 'h1,h2,h3,h4,h5,h6,[role="heading"]'],
  ['tab', '[role="tab"]'],
  ['button', 'button,summary,[role="button"],input[type="button"],input[type="submit"]'],
  ['link', 'a[href]'],
  ['field', 'input:not([type="hidden"]),textarea,select,[contenteditable=""],[contenteditable="true"]'],
  ['image', 'img,canvas,svg[aria-label],svg[role="img"],[role="img"],video'],
  ['table', 'table'],
  ['section', 'section,article,aside,nav,main,figure,form,dialog,fieldset,[role="region"],[aria-label]'],
]
const ANY = KINDS.map(([, selector]) => selector).join(',')
/** What holds text that is the person's own, or no text at all. */
const NOT_READ = 'script,style,noscript,template,textarea,[contenteditable=""],[contenteditable="true"]'

const refs = new WeakMap<Element, string>()
const named = new Map<string, WeakRef<Element>>()
let last = 0
/** The name an element keeps for as long as the document is loaded. */
function refOf(el: Element): string {
  const had = refs.get(el)
  if (had) return had
  const ref = `e${++last}`
  refs.set(el, ref)
  named.set(ref, new WeakRef(el))
  return ref
}

const tidy = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim()
const cut = (text: string) => (text.length > VIEW.name ? `${text.slice(0, VIEW.name - 1)}…` : text)

const isShown = (el: Element): boolean => {
  const r = el.getBoundingClientRect()
  if (!(r.width > 0 && r.height > 0)) return false
  return typeof el.checkVisibility === 'function'
    ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    : getComputedStyle(el).visibility !== 'hidden'
}
const boxOf = (el: Element): ViewBox => {
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }
}

/** The text of what an element holds, without what a person may be typing in it. */
function textOf(el: Element): string {
  if (!el.querySelector(NOT_READ)) return tidy(el.textContent)
  const copy = el.cloneNode(true) as Element
  for (const hidden of copy.querySelectorAll(NOT_READ)) hidden.remove()
  return tidy(copy.textContent)
}

/** What a person would call an element, or nothing where it has no name. */
function nameOf(el: Element, kind: Kind): string {
  const by = el.getAttribute('aria-labelledby')
  const labelled = by
    ? tidy(
        by
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' '),
      )
    : ''
  const said = labelled || tidy(el.getAttribute('aria-label')) || tidy(el.getAttribute('alt'))
  if (said) return said
  if (kind === 'field') {
    const labels = [...((el as HTMLInputElement).labels ?? [])].map(textOf).join(' ')
    return tidy(labels) || tidy(el.getAttribute('placeholder')) || tidy(el.getAttribute('name'))
  }
  if (kind === 'button' && el instanceof HTMLInputElement) return tidy(el.value)
  if (kind === 'table') return tidy(el.querySelector('caption')?.textContent)
  if (kind === 'section') {
    const title = el.querySelector('h1,h2,h3,h4,h5,h6,legend,figcaption,[role="heading"]')
    return title ? textOf(title) : ''
  }
  if (kind === 'image') return tidy(el.querySelector('title')?.textContent) || tidy(el.getAttribute('title')) || tidy(el.id)
  return textOf(el) || tidy(el.getAttribute('title'))
}

const kindOf = (el: Element): Kind => KINDS.find(([, selector]) => el.matches(selector))?.[0] ?? 'text'
/** What says its own words already, so that the text in it is not listed again. */
const SAYS_ITSELF = 'h1,h2,h3,h4,h5,h6,[role="heading"],[role="tab"],button,summary,[role="button"],a[href],label,caption,option'

interface Named {
  el: Element
  kind: Kind
  name: string
}
/** Everything on the page that is shown and has a name, in the document's order, and with `texts` the words that stand by themselves as well. */
function all(texts = false): Named[] {
  const out: Named[] = []
  for (const el of texts ? (document.body?.querySelectorAll('*') ?? []) : document.querySelectorAll(ANY)) {
    const kind = kindOf(el)
    if (kind === 'text') {
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && tidy(n.nodeValue))
      if (!own || el.closest(SAYS_ITSELF) || el.closest(NOT_READ)) continue
    }
    const name = nameOf(el, kind)
    if (name && isShown(el)) out.push({ el, kind, name })
  }
  return out
}

function edges() {
  const e = windowEdges()
  return { width: Math.round(e.right), height: Math.round(e.bottom) }
}
const inWindow = (b: ViewBox): boolean => {
  const { width, height } = edges()
  return b.x < width && b.y < height && b.x + b.width > 0 && b.y + b.height > 0
}

/** How large the window is, and how far what scrolls in it is scrolled. */
function saw(scroller: Element = scrollerAt('down')): PageSaw {
  return {
    ...edges(),
    scroll: {
      x: Math.round(scroller.scrollLeft),
      y: Math.round(scroller.scrollTop),
      width: Math.round(scroller.scrollWidth),
      height: Math.round(scroller.scrollHeight),
    },
  }
}

function look(): PageSaw {
  const found = all(true)
  const things = found.map(({ el, kind, name }): ViewThing => {
    const box = boxOf(el)
    return { ref: refOf(el), kind, name: cut(name), box, inView: inWindow(box) }
  })
  // What is on the screen first, and the rest in the document's order: past the most that are listed, what is furthest from sight is left out
  const listed = [...things.filter((t) => t.inView), ...things.filter((t) => !t.inView)].slice(0, VIEW.things)
  return { ...saw(), things: listed, ...(things.length > listed.length ? { more: true as const } : {}) }
}

/** The elements that a name is, best first: the very name, then one that begins with it, then one that has it, the shortest of each. */
function best(wanted: string, among: Named[]): Element | null {
  const asked = wanted.toLowerCase()
  let found: { el: Element; rank: number; length: number } | null = null
  for (const { el, name } of among) {
    const has = name.toLowerCase()
    const rank = has === asked ? 0 : has.startsWith(asked) ? 1 : has.includes(asked) ? 2 : 3
    if (rank === 3) continue
    if (!found || rank < found.rank || (rank === found.rank && has.length < found.length)) found = { el, rank, length: has.length }
  }
  return found?.el ?? null
}

/** The first element shown whose own text has these words. */
function bearing(wanted: string): Element | null {
  const asked = wanted.toLowerCase()
  const body = document.body
  if (!body) return null
  const texts = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const el = node.parentElement
    if (!el || !tidy(node.nodeValue).toLowerCase().includes(asked) || el.closest(NOT_READ) || !isShown(el)) continue
    return el
  }
  return null
}

function bySelector(selector: string): Element | null {
  try {
    const found = [...document.querySelectorAll(selector)]
    return found.find(isShown) ?? null
  } catch {
    return null
  }
}

/** The element an agent named: a ref from a look, a selector, or a thing's name or any words on the page. */
function find(target: string): Element | null {
  if (/^e[0-9]+$/.test(target)) {
    const el = named.get(target)?.deref()
    return el?.isConnected && isShown(el) ? el : null
  }
  const selects = /^[#.[]/.test(target)
  return (selects ? bySelector(target) : null) ?? best(target, all()) ?? bearing(target) ?? (selects ? null : bySelector(target))
}

const HEADINGS = 'h1,h2,h3,h4,h5,h6,[role="heading"]'
/** Whether an element is one of several alike beside each other, as a card in a row of cards or a line of a list is. */
const oneOfMany = (el: Element): boolean => {
  const alike = (other: Element) => other !== el && other.tagName === el.tagName && other.className === el.className
  return (el.classList.length > 0 || /^(LI|TR|TD|TH|P|ARTICLE|SECTION)$/.test(el.tagName)) && [...(el.parentElement?.children ?? [])].some(alike)
}

/**
 * The part of the page a name stands for. A heading names what is under it, and a few words name
 * the card they are in, so a thing found by its words is widened to the largest element around it
 * that is still that one thing: not a row of cards like it, nothing with another heading in it,
 * and no more than six tenths of the window.
 */
function partOf(el: Element): Element {
  const { width, height } = edges()
  const most = width * height * 0.6
  let part = el
  for (let up = el.parentElement; up && up !== document.body && up !== document.documentElement; up = up.parentElement) {
    const r = up.getBoundingClientRect()
    if (r.width * r.height > most || r.height > height || oneOfMany(part) || up.querySelectorAll(HEADINGS).length > 1) break
    part = up
  }
  return part
}

const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()))
/** Waits until something stops moving, for a second and a half at the most. */
async function still(measure: () => string): Promise<void> {
  const until = performance.now() + 1500
  let before = measure()
  let same = 0
  while (same < 4 && performance.now() < until) {
    await nextFrame()
    const now = measure()
    same = now === before ? same + 1 : 0
    before = now
  }
}
const placeOf = (el: Element) => () => {
  const r = el.getBoundingClientRect()
  return `${r.left},${r.top}`
}

async function bring(el: Element): Promise<void> {
  const r = el.getBoundingClientRect()
  const { width, height } = edges()
  // Already whole in the window: nothing is moved under the person for nothing
  if (r.left >= 0 && r.top >= 0 && r.right <= width && r.bottom <= height) return
  el.scrollIntoView({ block: r.height > height ? 'start' : 'center', inline: 'nearest', behavior: calm() ? 'auto' : 'smooth' })
  await still(placeOf(el))
}

/** What scrolls in a direction where the person is looking: the nearest thing around the middle of the window that can, or the document. */
function scrollerAt(to: ScrollTo): Element {
  const across = to === 'left' || to === 'right'
  const root = document.scrollingElement ?? document.documentElement
  const { width, height } = edges()
  const middle = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(width / 2, height / 2) : null
  for (let el: Element | null = middle; el && el !== root && el !== document.body; el = el.parentElement) {
    const room = across ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight
    if (room < 2) continue
    const style = getComputedStyle(el)
    if (/auto|scroll/.test(across ? style.overflowX : style.overflowY)) return el
  }
  return root
}

async function scroll(to: ScrollTo, by: number): Promise<PageSaw> {
  const el = scrollerAt(to)
  const { width, height } = edges()
  const behavior = calm() ? ('auto' as const) : ('smooth' as const)
  // A little less than a window, so that what was at its edge is still seen
  const across = Math.min(el.clientWidth, width) * 0.85 * by
  const down = Math.min(el.clientHeight, height) * 0.85 * by
  if (to === 'top') el.scrollTo({ top: 0, behavior })
  else if (to === 'bottom') el.scrollTo({ top: el.scrollHeight, behavior })
  else el.scrollBy({ left: to === 'left' ? -across : to === 'right' ? across : 0, top: to === 'up' ? -down : to === 'down' ? down : 0, behavior })
  await still(() => `${el.scrollLeft},${el.scrollTop}`)
  return saw(el)
}

/** How long a thing that is pointed at is marked. */
const MARK_MS = 4000
function mark(el: Element): void {
  if (typeof el.animate !== 'function') return
  const on = { outline: '4px solid #f5a524', outlineOffset: '6px' }
  const off = { outline: '4px solid transparent', outlineOffset: calm() ? '6px' : '22px' }
  el.animate([off, { ...on, offset: 0.08 }, { ...on, offset: 0.85 }, { outline: '4px solid transparent', outlineOffset: '6px' }], {
    duration: MARK_MS,
    easing: 'ease-out',
  })
}

const foundAs = (el: Element, part: Element) => ({ name: cut(nameOf(el, kindOf(el)) || textOf(el) || el.tagName.toLowerCase()), box: boxOf(part) })

/** Does what the site asks, and says what the window shows then. */
export async function answerView(ask: Extract<SiteToPage, { type: 'it:view' }>['ask']): Promise<Answer> {
  const asked: PageAsk = ask
  if (asked.do === 'look') return { ok: true, saw: look() }
  if (asked.do === 'scroll') return { ok: true, saw: await scroll(asked.to, asked.by) }
  const el = find(asked.target)
  if (!el) return { ok: false, why: 'not_found' }
  // A ref and a selector name an element exactly. A name is widened to what it names, where a part of the page is wanted
  const exact = /^(e[0-9]+$|[#.[])/.test(asked.target)
  const part = asked.do === 'find' && asked.whole && !exact ? partOf(el) : el
  await bring(part)
  if (asked.do === 'point') mark(el)
  return { ok: true, saw: { ...saw(), found: foundAs(el, part) } }
}
