// Changing a page where it stands, when its agent publishes it again.
//
// A page is a file its agent wrote, and the agent changes the page by changing the file. Loading
// the new file afresh throws away everything the person had done that is in no state: what they
// typed, what they ticked, where they had scrolled to, what the page's script holds in memory.
// So where it can be done truthfully, the change is made to the document that is already open.
//
// What is applied is the agent's edit and nothing else: the difference between the file the
// document was loaded from and the file as it is now, worked out between the two files, and
// then made to the open document. It is not the open document made equal to the new file. The
// open document has been changed since it loaded, by the person and by the page's own script,
// and none of that is in either file: a list the script drew, a class it set, a box the person
// opened. What neither file says anything new about is left exactly as it is.
//
// It is done only where the result is what loading afresh would have given, as far as can be
// told. A page's scripts ran once, against the document as it was, and are not run again: so
// where a script differs between the two files, or a file changed that only a script could be
// reading, nothing is touched and the site is told, and it shows the new version in a document
// of its own (and carries over what it can: see `carried`). And where the edit touches part of
// the file whose place in the open document cannot be found, because the script has since
// removed or rebuilt it, nothing is touched either.

const isElement = (n: Node): n is Element => n.nodeType === 1
const isChars = (n: Node): n is CharacterData => n.nodeType === 3 || n.nodeType === 8
const kids = (n: Node): Node[] => Array.from(n.childNodes)

/** A node written out. Two nodes that are written the same are the same node, as far as matching goes. */
function said(n: Node): string {
  return isElement(n) ? n.outerHTML : `${n.nodeType}:${(n as CharacterData).data ?? ''}`
}

/** Whether one node may be the other, changed: the same kind of thing, and not two elements the page names differently. */
function mayBe(x: Node, y: Node): boolean {
  if (x.nodeType !== y.nodeType) return false
  if (!isElement(x) || !isElement(y)) return true
  return x.nodeName === y.nodeName && !(x.id && y.id && x.id !== y.id)
}

/** The most two lists may hold between them for the longest run they share to be looked for in full. */
const LCS_MOST = 400_000

/**
 * Which node of `a` each node of `b` is, or -1 for one that is new. Elements the page names are
 * matched by name wherever they are, so that one that moved is known to have moved. Of the rest,
 * those that are the same written out are matched in order, and what lies between two such is
 * paired off in order where the kinds agree.
 */
export function match(a: Node[], b: Node[]): Int32Array {
  const of = new Int32Array(b.length).fill(-1)
  const used = new Uint8Array(a.length)
  const named = new Map<string, number>()
  a.forEach((n, i) => {
    if (isElement(n) && n.id) named.set(`${n.nodeName}#${n.id}`, i)
  })
  b.forEach((n, j) => {
    const i = isElement(n) && n.id ? named.get(`${n.nodeName}#${n.id}`) : undefined
    if (i === undefined || used[i]) return
    of[j] = i
    used[i] = 1
  })
  const ra: number[] = []
  const rb: number[] = []
  for (let i = 0; i < a.length; i++) if (!used[i]) ra.push(i)
  for (let j = 0; j < b.length; j++) if (of[j] === -1) rb.push(j)
  const sa = ra.map((i) => said(a[i]!))
  const sb = rb.map((j) => said(b[j]!))
  const pair = (x: number, y: number) => {
    of[rb[y]!] = ra[x]!
  }
  /** Pairs off what lies between two matches, in order, where the kinds agree. */
  const between = (x0: number, x1: number, y0: number, y1: number) => {
    let x = x0
    let y = y0
    while (x < x1 && y < y1) {
      if (mayBe(a[ra[x]!]!, b[rb[y]!]!)) {
        pair(x++, y++)
        continue
      }
      // One of the two is taken to be new, or gone: whichever leaves the other with a partner soonest
      let ahead = -1
      for (let k = y + 1; k < y1 && k <= y + 8; k++)
        if (mayBe(a[ra[x]!]!, b[rb[k]!]!)) {
          ahead = k
          break
        }
      if (ahead !== -1) y = ahead
      else x++
    }
  }
  let lo = 0
  while (lo < sa.length && lo < sb.length && sa[lo] === sb[lo]) {
    pair(lo, lo)
    lo++
  }
  let ha = sa.length
  let hb = sb.length
  while (ha > lo && hb > lo && sa[ha - 1] === sb[hb - 1]) pair(--ha, --hb)
  const na = ha - lo
  const nb = hb - lo
  if (na === 0 || nb === 0) return of
  if (na * nb > LCS_MOST) {
    between(lo, ha, lo, hb)
    return of
  }
  // The longest run the two share, by the lengths of the runs their endings share
  const w = nb + 1
  const run = new Uint32Array((na + 1) * w)
  for (let x = na - 1; x >= 0; x--)
    for (let y = nb - 1; y >= 0; y--)
      run[x * w + y] = sa[lo + x] === sb[lo + y] ? run[(x + 1) * w + y + 1]! + 1 : Math.max(run[(x + 1) * w + y]!, run[x * w + y + 1]!)
  let x = 0
  let y = 0
  let fromX = 0
  let fromY = 0
  while (x < na && y < nb) {
    if (sa[lo + x] === sb[lo + y]) {
      between(lo + fromX, lo + x, lo + fromY, lo + y)
      pair(lo + x, lo + y)
      x++
      y++
      fromX = x
      fromY = y
    } else if (run[(x + 1) * w + y]! >= run[x * w + y + 1]!) x++
    else y++
  }
  between(lo + fromX, ha, lo + fromY, hb)
  return of
}

/** What It itself put in the document, which is in neither file. */
function ours(n: Node): boolean {
  if (!isElement(n)) return false
  if (n.localName === 'script') return (n.getAttribute('src') ?? '').startsWith('/__it/runtime.') || (n.textContent ?? '').startsWith('window.__IT__=')
  return n.hasAttribute('data-it-swapping')
}

/** Elements whose inside is taken whole or not at all: it is not a tree of the document's own. */
const WHOLE = new Set(['template', 'noscript', 'iframe', 'object'])
/** The attributes that name a file the element shows, and the elements whose `href` is a link and not a file. */
const NAMES_A_FILE = ['src', 'href', 'poster', 'data']
const LINKS_ELSEWHERE = new Set(['a', 'area', 'base'])

/** The path, within a version of the page, of each file the elements of a document name. `at` is the document's own path. */
function filesNamed(doc: ParentNode, at: string, base: string): Map<string, { el: Element; attr: string }[]> {
  const found = new Map<string, { el: Element; attr: string }[]>()
  for (const el of doc.querySelectorAll('[src],[href],[poster],[data]')) {
    if (LINKS_ELSEWHERE.has(el.localName)) continue
    for (const attr of NAMES_A_FILE) {
      const value = el.getAttribute(attr)
      if (!value) continue
      const path = pathIn(value, at, base)
      if (path === null) continue
      const list = found.get(path) ?? []
      list.push({ el, attr })
      found.set(path, list)
    }
  }
  return found
}

/** A made-up place the page's files are read against, so that an address is known to be one of them by where it lands. */
const PLACE = 'http://it.invalid/'
/**
 * The path within the page that an address names, read from a document at `at`, or null for one
 * that names nothing of the page's. `base` is where the open document's own files begin, for an
 * address already written out in full.
 */
function pathIn(address: string, at: string, base: string): string | null {
  try {
    const u = new URL(address.startsWith(base) ? address.slice(base.length) : address, PLACE + at)
    if (`${u.origin}/` !== PLACE) return null
    return decodeURIComponent(u.pathname.slice(1))
  } catch {
    return null
  }
}

export interface Change {
  /** The open document's own path within the page, such as `index.html`. */
  at: string
  /** Where the open document's files begin: `/s/<token>/v/<version>/`. */
  base: string
  version: number
  changed: string[]
  removed: string[]
}

/**
 * Makes to the open document what changed between the file it was loaded from and the file as
 * it is now. Answers null when it is done, and otherwise why it was not, in which case the
 * document has not been touched.
 */
export function change(live: Document, beforeText: string, afterText: string, how: Change): string | null {
  const parser = new (live.defaultView as unknown as { DOMParser: typeof DOMParser }).DOMParser()
  const before = parser.parseFromString(beforeText, 'text/html')
  const after = parser.parseFromString(afterText, 'text/html')

  // A script ran once, against the document as it was. One that differs is not run here
  const scripts = (doc: Document) => Array.from(doc.querySelectorAll('script'), (s) => s.outerHTML)
  const [was, now] = [scripts(before), scripts(after)]
  if (was.length !== now.length || was.some((s, i) => s !== now[i])) return 'a script in the page changed'
  if (before.querySelector('base') || after.querySelector('base')) return 'the page sets where its addresses begin'
  // Every file that changed is accounted for: the document itself, another document of the
  // page, or a file an element shows, which is shown again. A file only a script can be
  // reading, such as data it fetched when it loaded, is not, and neither is a script
  const named = filesNamed(after, how.at, how.base)
  for (const path of [...how.changed, ...how.removed]) {
    if (path === how.at || /\.html?$/i.test(path)) continue
    const by = named.get(path)
    if (by?.some(({ el }) => el.localName === 'script') || /\.(m?js|wasm)$/i.test(path)) return 'a script in the page changed'
    if (!by && how.changed.includes(path)) return 'a file changed that only the page’s script could be reading'
  }

  // The node of the open document that each node of the file it was loaded from became, looked for only where it is needed
  const became = new Map<Node, Node | null>([
    [before, live],
    [before.documentElement, live.documentElement],
    [before.head, live.head],
    [before.body, live.body],
  ])
  const liveOf = (o: Node): Node | null => {
    const known = became.get(o)
    if (known !== undefined) return known
    const parent = o.parentNode
    const there = parent ? liveOf(parent) : null
    if (!parent || !there) {
      became.set(o, null)
      return null
    }
    const inFile = kids(parent)
    const inPage = kids(there).filter((n) => !ours(n))
    for (const n of inFile) if (!became.has(n)) became.set(n, null)
    match(inFile, inPage).forEach((i, j) => {
      if (i >= 0) became.set(inFile[i]!, inPage[j]!)
    })
    return became.get(o) ?? null
  }

  const ops: (() => void)[] = []
  let missed: string | null = null
  const miss = (what: string) => {
    missed ??= `the page has changed ${what} since it loaded, which the new version changes too`
  }
  const move = (parent: Node, node: Node, ref: Node | null) => {
    const keeping = (parent as { moveBefore?: (n: Node, r: Node | null) => void }).moveBefore
    // Moved without being taken out, where the browser can: a frame in it is not loaded again, and it keeps the keyboard
    if (typeof keeping === 'function' && node.parentNode === parent) {
      try {
        keeping.call(parent, node, ref)
        return
      } catch {}
    }
    parent.insertBefore(node, ref)
  }

  const diff = (o: Element, n: Element): void => {
    if (o.localName === 'script' || said(o) === said(n)) return
    const set: [string, string | null][] = []
    for (const { name, value } of Array.from(n.attributes)) if (o.getAttribute(name) !== value) set.push([name, value])
    for (const { name } of Array.from(o.attributes)) if (!n.hasAttribute(name)) set.push([name, null])
    if (set.length) {
      const el = liveOf(o) as Element | null
      if (!el) return void miss(`<${o.localName}>`)
      ops.push(() => {
        for (const [name, value] of set) {
          if (value === null) el.removeAttribute(name)
          else el.setAttribute(name, value)
        }
      })
    }
    if (WHOLE.has(o.localName)) {
      if (o.innerHTML === n.innerHTML) return
      const el = liveOf(o) as Element | null
      if (!el) return void miss(`<${o.localName}>`)
      ops.push(() => el.replaceWith(live.importNode(n, true)))
      return
    }
    const a = kids(o)
    const b = kids(n)
    const of = match(a, b)
    const kept = new Set<number>()
    for (const i of of) if (i >= 0) kept.add(i)
    // Where each node of the new file is in the open document: known now for what was there, and once it is put in for what is new
    const placed: (Node | null)[] = new Array(b.length).fill(null)
    let parent: Node | null | undefined
    const holder = () => {
      if (parent === undefined) parent = liveOf(o)
      return parent
    }
    a.forEach((gone, i) => {
      if (kept.has(i)) return
      // What the page has taken away already is gone already
      const node = liveOf(gone)
      if (node) ops.push(() => node.parentNode?.removeChild(node))
    })
    let last = -1
    let reordered = false
    // Something new goes in beside what was there, so what was there is found first, while the page is still as it was
    if (of.includes(-1) && holder())
      b.forEach((_, j) => {
        if (of[j]! >= 0) placed[j] = liveOf(a[of[j]!]!)
      })
    b.forEach((nc, j) => {
      const i = of[j]!
      if (i === -1) {
        const into = holder()
        if (!into) {
          miss(`<${o.localName}>`)
          return
        }
        ops.push(() => {
          const node = live.importNode(nc, true)
          placed[j] = node
          for (let k = j + 1; k < b.length; k++) {
            const next = of[k]! >= 0 ? placed[k] : null
            if (next && next.parentNode === into) return void into.insertBefore(node, next)
          }
          for (let k = j - 1; k >= 0; k--) {
            const prev = placed[k]
            if (prev && prev.parentNode === into) return void into.insertBefore(node, prev.nextSibling)
          }
          into.appendChild(node)
        })
        return
      }
      if (i < last) reordered = true
      last = Math.max(last, i)
      const oc = a[i]!
      if (isChars(oc) && isChars(nc)) {
        if (oc.data === nc.data) return
        const node = liveOf(oc) as CharacterData | null
        if (!node) {
          miss(`the words in <${o.localName}>`)
          return
        }
        placed[j] = node
        const text = nc.data
        ops.push(() => {
          node.data = text
        })
        return
      }
      if (reordered || said(oc) !== said(nc)) placed[j] = liveOf(oc)
      if (isElement(oc) && isElement(nc)) diff(oc, nc)
    })
    if (!reordered) return
    const into = holder()
    if (!into) return void miss(`<${o.localName}>`)
    // Every node that was there is found, so that the order they are put in is the file's
    b.forEach((_, j) => {
      if (of[j]! >= 0) placed[j] ??= liveOf(a[of[j]!]!)
    })
    ops.push(() => {
      let prev: Node | null = null
      for (const node of placed) {
        if (!node || node.parentNode !== into) continue
        if (prev && !(prev.compareDocumentPosition(node) & 4)) move(into, node, prev.nextSibling)
        prev = node
      }
    })
  }
  diff(before.documentElement, after.documentElement)
  if (missed) return missed

  // Read before anything is changed: the elements of the open document that show a file which changed
  const stale = new Map<Element, string[]>()
  for (const [path, by] of filesNamed(live, how.at, how.base)) {
    if (!how.changed.includes(path)) continue
    for (const { el, attr } of by) if (!ours(el)) stale.set(el, [...(stale.get(el) ?? []), attr])
  }
  try {
    for (const op of ops) op()
  } catch {
    return 'the change could not be made to the page as it stands'
  }
  // An address the browser has loaded already is not asked for again under the same name, so a
  // file that changed is asked for under a name of this version's. A stylesheet goes on applying
  // until the new one has loaded in its place, so that the page is never seen without its styles
  for (const [el, attrs] of stale) {
    if (!el.isConnected) continue
    for (const attr of attrs) {
      const value = el.getAttribute(attr)
      if (!value) continue
      let next: string
      try {
        const u = new URL(value, live.baseURI)
        u.searchParams.set('it', String(how.version))
        next = u.pathname + u.search + u.hash
      } catch {
        continue
      }
      if (el.localName === 'link' && /\bstylesheet\b/i.test(el.getAttribute('rel') ?? '')) {
        const fresh = el.cloneNode(false) as Element
        fresh.setAttribute(attr, next)
        el.setAttribute('data-it-swapping', '')
        const done = () => el.remove()
        fresh.addEventListener('load', done)
        fresh.addEventListener('error', done)
        el.after(fresh)
      } else el.setAttribute(attr, next)
    }
  }
  return null
}

// ---------- carrying over what is in no state ----------
//
// Where the page has to be loaded afresh after all, the site loads the new version behind the
// one on the screen, and puts it in front once it is ready, so that nothing is seen to go away
// and come back. What the person had done to the old document that the new one would not have
// by itself is read from the old one as it leaves (`carried`), and put back in the new one
// (`putBack`): what they typed and chose, what was open, where they had scrolled to, and where
// the keyboard was. What the page's script held in memory is not something that can be carried.

export interface Carry {
  v: 1
  scroll: [number, number]
  scrolls: [string, number, number][]
  fields: [string, 'value' | 'checked' | 'selected', unknown][]
  open: [string, boolean][]
  focus?: [string, number | null, number | null]
  media?: [string, number, boolean][]
}

/** The most that is carried of any one kind, and of a single field's text. */
const CARRIED_MOST = 400
const CARRIED_TEXT = 64 * 1024
const NOT_CARRIED = new Set(['file', 'password', 'hidden', 'button', 'submit', 'reset', 'image'])

/** How an element is found again in another document of the same page: by its name, or by the way down to it from the nearest named element. */
function wayTo(el: Element): string {
  const steps: string[] = []
  let at: Element | null = el
  const escaped = (id: string) => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(id) : id.replace(/[^\w-]/g, '\\$&'))
  while (at && at.localName !== 'body' && at.localName !== 'html') {
    if (at.id && !/^\d/.test(at.id) && at.ownerDocument.querySelectorAll(`#${escaped(at.id)}`).length === 1) {
      steps.unshift(`#${escaped(at.id)}`)
      return steps.join('>')
    }
    let nth = 1
    for (let s = at.previousElementSibling; s; s = s.previousElementSibling) if (s.localName === at.localName) nth++
    steps.unshift(`${at.localName}:nth-of-type(${nth})`)
    at = at.parentElement
  }
  steps.unshift('body')
  return steps.join('>')
}

export function carried(doc: Document): Carry {
  const win = doc.defaultView as Window
  const carry: Carry = { v: 1, scroll: [win.scrollX, win.scrollY], scrolls: [], fields: [], open: [] }
  for (const el of doc.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input,textarea,select')) {
    if (carry.fields.length >= CARRIED_MOST) break
    if (el.localName === 'select') {
      const select = el as HTMLSelectElement
      const options = Array.from(select.options)
      if (options.some((o) => o.selected !== o.defaultSelected))
        carry.fields.push([wayTo(el), 'selected', options.filter((o) => o.selected).map((o) => o.value)])
    } else if (el.localName === 'input' && (el.type === 'checkbox' || el.type === 'radio')) {
      const box = el as HTMLInputElement
      if (box.checked !== box.defaultChecked) carry.fields.push([wayTo(el), 'checked', box.checked])
    } else if (!NOT_CARRIED.has(el.type)) {
      const field = el as HTMLInputElement | HTMLTextAreaElement
      if (field.value !== field.defaultValue && field.value.length <= CARRIED_TEXT) carry.fields.push([wayTo(el), 'value', field.value])
    }
  }
  for (const el of Array.from(doc.querySelectorAll<HTMLDetailsElement>('details')).slice(0, CARRIED_MOST)) carry.open.push([wayTo(el), el.open])
  for (const el of doc.querySelectorAll<HTMLElement>('body *')) {
    if (carry.scrolls.length >= CARRIED_MOST) break
    if (el.scrollTop > 0 || el.scrollLeft > 0) carry.scrolls.push([wayTo(el), el.scrollLeft, el.scrollTop])
  }
  const held = doc.activeElement
  if (held && held !== doc.body && held !== doc.documentElement) {
    let from: number | null = null
    let to: number | null = null
    try {
      from = (held as HTMLInputElement).selectionStart ?? null
      to = (held as HTMLInputElement).selectionEnd ?? null
    } catch {}
    carry.focus = [wayTo(held), from, to]
  }
  const media: [string, number, boolean][] = []
  for (const el of doc.querySelectorAll<HTMLMediaElement>('video,audio'))
    if (el.currentTime > 0 && media.length < 16) media.push([wayTo(el), el.currentTime, el.paused])
  if (media.length) carry.media = media
  return carry
}

/** Puts back what was carried. Whatever of it has no place in this document is let go. */
export function putBack(doc: Document, carry: unknown): void {
  const c = carry as Partial<Carry> | null
  if (!c || typeof c !== 'object' || c.v !== 1) return
  const win = doc.defaultView as Window & { Event: typeof Event }
  const find = (way: unknown): Element | null => {
    if (typeof way !== 'string' || way.length > 2000) return null
    try {
      return doc.querySelector(way)
    } catch {
      return null
    }
  }
  const list = <T>(x: T[] | undefined): T[] => (Array.isArray(x) ? x.slice(0, CARRIED_MOST) : [])
  for (const [way, open] of list(c.open)) {
    const el = find(way)
    if (el?.localName === 'details' && (el as HTMLDetailsElement).open !== open) (el as HTMLDetailsElement).open = open === true
  }
  for (const [way, kind, value] of list(c.fields)) {
    const el = find(way) as HTMLInputElement | null
    if (!el) continue
    if (kind === 'checked' && el.localName === 'input' && (el.type === 'checkbox' || el.type === 'radio')) el.checked = value === true
    else if (kind === 'selected' && el.localName === 'select' && Array.isArray(value)) {
      for (const o of Array.from((el as unknown as HTMLSelectElement).options)) o.selected = value.includes(o.value)
    } else if (kind === 'value' && typeof value === 'string' && (el.localName === 'textarea' || (el.localName === 'input' && !NOT_CARRIED.has(el.type)))) {
      if (el.value === value) continue
      el.value = value
      // The page hears of what was typed as it would have had it been typed here: a field's
      // letters are counted, filtered by and saved from this. A box ticked or a choice made is
      // put back without a word, since a page may send what it hears of those to its agent
      el.dispatchEvent(new win.Event('input', { bubbles: true }))
    }
  }
  for (const [way, at, paused] of list(c.media)) {
    const el = find(way) as HTMLMediaElement | null
    if (!el || typeof at !== 'number' || !(el.localName === 'video' || el.localName === 'audio')) continue
    try {
      el.currentTime = at
      if (paused === false) void el.play().catch(() => {})
    } catch {}
  }
  const scroll = () => {
    for (const [way, left, top] of list(c.scrolls)) {
      const el = find(way)
      if (!el || typeof left !== 'number' || typeof top !== 'number') continue
      el.scrollLeft = left
      el.scrollTop = top
    }
    if (Array.isArray(c.scroll) && typeof c.scroll[0] === 'number' && typeof c.scroll[1] === 'number') win.scrollTo(c.scroll[0], c.scroll[1])
  }
  scroll()
  // Pictures that load later make the page longer, and where it was scrolled to is further down than it could go before
  if (doc.readyState !== 'complete') win.addEventListener('load', scroll, { once: true })
  if (Array.isArray(c.focus)) {
    const el = find(c.focus[0]) as HTMLInputElement | null
    if (el && typeof el.focus === 'function') {
      el.focus({ preventScroll: true })
      try {
        if (typeof c.focus[1] === 'number' && typeof c.focus[2] === 'number') el.setSelectionRange(c.focus[1], c.focus[2])
      } catch {}
    }
  }
}
