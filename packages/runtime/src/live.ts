// What an open page keeps when its agent publishes it again.
//
// A page is a file its agent wrote, and the agent changes the page by changing the file. Loading
// the new file where the old one was throws away everything the person had done that is in no
// state: what they typed, what they ticked, where they had scrolled to, what the page's script
// holds in memory. There are two ways here of not doing that.
//
// A change to the page's styles alone is made to the document that is open (`restyle`). Styles
// are the one part of a page that can be exchanged under a script that is running without the
// script being any the wiser: it ran against the elements and the words, and those are as they
// were. It is not the page that decides its styles are all that changed, nor the page that moves
// its showing on. The backend says which files differ, and the content service compares the two
// versions of the document's own file, moves the showing on, and answers the backend with
// nothing but the styles that differ (see `advance` there). The page is handed those. Its part
// is to find them in itself, and to refuse where it cannot.
//
// Anything else is a new document: an element more, another word, a script. The page's script
// ran once, against the document as it was, and may have read any of it. So the site loads the
// new version behind the one on the screen and puts it in front once it is ready, and what the
// person had done to the old document is read from it as it leaves (`carried`) and put back in
// the new one (`putBack`).

import { hear } from './hear'

/** Said where a change was begun and could not be finished: the document is neither version, and has to be replaced. */
export const HALF_DONE = 'the change could not be finished'

/** Each rule of a stylesheet as the browser writes it out, but those that bring in another stylesheet, or null where the browser cannot say. */
function rulesOf(sheet: CSSStyleSheet | null | undefined): string[] | null {
  try {
    if (!sheet) return null
    return Array.from(sheet.cssRules)
      .filter((rule) => (rule as { type?: number }).type !== 3 && rule.constructor?.name !== 'CSSImportRule')
      .map((rule) => rule.cssText)
  } catch {
    return null
  }
}
/**
 * The rules some words make, as `rulesOf` gives them, or null where the browser cannot say. A
 * stylesheet made from words takes in nothing that brings in another, which is why `rulesOf`
 * leaves those out of the one it is compared with.
 */
function rulesIn(doc: Document, words: string): string[] | null {
  try {
    const Sheet = (doc.defaultView as (Window & { CSSStyleSheet?: typeof CSSStyleSheet }) | null)?.CSSStyleSheet
    if (!Sheet) return null
    const sheet = new Sheet()
    if (typeof sheet.replaceSync !== 'function') return null
    sheet.replaceSync(words)
    return rulesOf(sheet)
  } catch {
    return null
  }
}

/** Stylesheets put beside the page's own for as long as a newer one of those takes to arrive. They are none of the page's, and are not asked for again. */
const bridges = new WeakSet<Element>()
/** The version each of the page's stylesheets was last asked for again as. */
const askedAs = new WeakMap<Element, number>()

/** The most shadow roots that are kept track of. Past that, a page's styles are not changed where it stands. */
const ROOTS_MOST = 2000
/** Every shadow root the page's script has made, a closed one too, which nothing in the document leads to. */
let madeRoots: WeakRef<ShadowRoot>[] = []
let rootsUntracked = false
/**
 * Keeps track of every shadow root the page's script makes, from now on. It is called before
 * any of the page's own scripts run. A style or a stylesheet in a closed one is found nowhere
 * else, and a page whose styles cannot all be found is not changed where it stands.
 */
export function noteShadowRoots(win: Window): void {
  const proto = (win as Window & { Element?: typeof Element }).Element?.prototype
  const attach = proto?.attachShadow
  if (!proto || typeof attach !== 'function') return
  if (typeof WeakRef !== 'function') {
    rootsUntracked = true
    return
  }
  proto.attachShadow = function attachShadow(this: Element, init: ShadowRootInit): ShadowRoot {
    const root = attach.call(this, init)
    if (madeRoots.length >= ROOTS_MOST) madeRoots = madeRoots.filter((made) => made.deref() !== undefined)
    if (madeRoots.length >= ROOTS_MOST) rootsUntracked = true
    else madeRoots.push(new WeakRef(root))
    return root
  }
}

/**
 * The parts of a document that the page's styles and stylesheets may be in, other than the
 * document itself: `shown`, each shadow root in the document, open or made by the page's
 * script, however deep; and `stamped`, what is not shown but may be later: the content of each
 * `<template>`, and a shadow root whose element is not in the document. A stylesheet in one of
 * those is not asked for, and would never arrive. `all` is false where the page has made more shadow
 * roots than are kept track of.
 */
export function partsOf(live: Document): { shown: ParentNode[]; stamped: ParentNode[]; all: boolean } {
  const seen = new Set<ParentNode>([live])
  const shown: ParentNode[] = []
  const stamped: ParentNode[] = []
  const queue: ParentNode[] = [live]
  const add = (part: ParentNode, to: ParentNode[]) => {
    if (seen.has(part)) return
    seen.add(part)
    to.push(part)
    queue.push(part)
  }
  const addRoot = (root: ShadowRoot) => add(root, root.isConnected && root.ownerDocument === live ? shown : stamped)
  for (const made of madeRoots) {
    const root = made.deref()
    if (root) addRoot(root)
  }
  for (let i = 0; i < queue.length && i < 10 * ROOTS_MOST; i++) {
    for (const el of Array.from((queue[i] as ParentNode).querySelectorAll('*'))) {
      if (el.shadowRoot) addRoot(el.shadowRoot)
      if (el.localName === 'template' && (el as HTMLTemplateElement).content) add((el as HTMLTemplateElement).content, stamped)
    }
  }
  return { shown, stamped, all: !rootsUntracked }
}

/** Whether a stylesheet is switched off, by its attribute or by the page's script. */
const isOff = (el: HTMLLinkElement | HTMLStyleElement): boolean => el.disabled === true || el.sheet?.disabled === true

/**
 * Makes the styles of an open document those of a newer version of its page: `styles` are the
 * `<style>` elements of its file whose words differ, each as it was and as it is now, and
 * `sheets` the stylesheet files that differ. Answers null when it is done, and otherwise why it
 * was not, having changed nothing (but for `HALF_DONE`). With `only` set to `ask` it changes
 * nothing either way. Where it is done, `loaded` is told once every stylesheet file asked for
 * again has arrived, or that one of them did not: the document then has the styles it had of
 * that file, and is to be replaced.
 *
 * A `<style>` is found by the words it had, and only where exactly one element of the document
 * holds exactly those words, no `<template>` or shadow root holds them too, and its rules are
 * still the ones those words make: one the page's script has rewritten, or put a rule into, is
 * not written over. One the page's script has switched off stays off.
 *
 * A stylesheet file is asked for again under an address of the new version's, by the page's
 * own `<link>` elements, in the document and in its shadow roots. Each is asked for first by an
 * element put beside the page's own, and the page's own element is given the new address once
 * that has arrived, so that the page is never seen without its styles, and the element its
 * script may hold is still the one in the document. The page's own element then says it has
 * loaded once more. One that does not arrive leaves the page with the stylesheet it had. Every
 * stylesheet of the page's own is asked for again, since any of them may bring in one that
 * changed. Where one changed that this document does not link, that a template links, or that
 * a `<style>` may bring in, it refuses.
 *
 * It refuses as well where the document holds another of the page's documents, which would go on
 * showing the old styles, and where the page has made more shadow roots than are kept track of.
 */
export function restyle(
  live: Document,
  styles: unknown,
  sheets: string[],
  how: { base: string; version: number },
  only?: 'ask',
  loaded?: (all: boolean) => void,
): string | null {
  const MOVED_ON = 'the page has changed its styles since it was loaded'
  if (!Array.isArray(styles) || !styles.every((s) => Array.isArray(s) && s.length === 2 && typeof s[0] === 'string' && typeof s[1] === 'string'))
    return 'the new styles could not be read'
  if (rootsUntracked && (styles.length > 0 || sheets.length > 0)) return 'the page has made more shadow roots than are kept track of'
  const { shown, stamped } = partsOf(live)
  const inParts = (parts: ParentNode[], q: string) => parts.flatMap((part) => Array.from(part.querySelectorAll(q)))
  const all = Array.from(live.querySelectorAll('style'))
  const byWords = new Map<string, Element[]>()
  for (const el of all) {
    const words = el.textContent ?? ''
    const alike = byWords.get(words)
    if (alike) alike.push(el)
    else byWords.set(words, [el])
  }
  const elsewhere = [...inParts(shown, 'style'), ...inParts(stamped, 'style')]
  const wordsElsewhere = new Set(elsewhere.map((el) => el.textContent ?? ''))
  const plan: [HTMLStyleElement, string][] = []
  const planned = new Set<Element>()
  for (const [was, now] of styles as [string, string][]) {
    const found = byWords.get(was) ?? []
    if (found.length !== 1 || planned.has(found[0] as Element)) return MOVED_ON
    // The same words in a template the page stamps its elements from, or in a shadow root: the one found may be a copy, or not the one that changed
    if (wordsElsewhere.has(was)) return 'the page holds a style like it elsewhere'
    const el = found[0] as HTMLStyleElement
    // A rule the page's script put in, took out or changed is in the sheet and not in the words: writing the words again would undo it
    const [written, held] = [rulesIn(live, was), rulesOf(el.sheet)]
    if (written !== null && held !== null && (written.length !== held.length || written.some((rule, i) => rule !== held[i]))) return MOVED_ON
    plan.push([el, now])
    planned.add(el)
  }
  const own: [HTMLLinkElement, URL][] = []
  if (sheets.length) {
    const ownSheet = (link: HTMLLinkElement): URL | null => {
      if (!/(^|\s)stylesheet(\s|$)/i.test(link.getAttribute('rel') ?? '') || bridges.has(link)) return null
      try {
        const at = new URL(link.getAttribute('href') as string, live.baseURI)
        return at.origin === new URL(live.URL).origin && at.pathname.startsWith(how.base) ? at : null
      } catch {
        return null
      }
    }
    const linked = new Set<string>()
    for (const link of [live, ...shown].flatMap((part) => Array.from(part.querySelectorAll<HTMLLinkElement>('link[href]')))) {
      const at = ownSheet(link)
      if (!at) continue
      linked.add(decodeURIComponent(at.pathname.slice(how.base.length)))
      own.push([link, at])
    }
    if (!sheets.every((path) => linked.has(path))) return 'a stylesheet changed that the page does not link'
    // Stamped from a template later, or shown later where it is kept, it would be asked for under the address it had
    if (inParts(stamped, 'link[href]').some((link) => ownSheet(link as HTMLLinkElement)))
      return 'a stylesheet changed that the page links where it is not shown yet'
    // Brought in by the words of a `<style>`, it is not asked for again by anything done here
    if ([...all, ...elsewhere].some((el) => /@import/i.test(el.textContent ?? ''))) return 'a stylesheet changed that the page’s styles may bring in'
  }
  // A document of the page's own in a frame, which may be this one again, would go on showing the old styles. One written into
  // the page (`srcdoc`) is the page's words, which have not changed, but it may link a stylesheet that has
  for (const el of Array.from(live.querySelectorAll('iframe,frame,object,embed'))) {
    const address = el.getAttribute(el.localName === 'object' ? 'data' : 'src')
    let theirs = sheets.length > 0 && el.hasAttribute('srcdoc')
    try {
      if (address) theirs ||= new URL(address, live.baseURI).origin === new URL(live.URL).origin
    } catch {}
    if (theirs) return 'the page holds another of its documents'
  }
  if (only === 'ask') return null
  let [waiting, every] = [own.length, true]
  const one = (arrived: boolean) => {
    every &&= arrived
    if (--waiting === 0) loaded?.(every)
  }
  /** Gives one of the page's own stylesheets its new address, and keeps it switched off where the page's script had switched it off. */
  const repoint = (link: HTMLLinkElement, address: string) => {
    const off = link.sheet?.disabled === true
    if (off)
      link.addEventListener(
        'load',
        () => {
          if (link.sheet) link.sheet.disabled = true
        },
        { once: true },
      )
    link.setAttribute('href', address)
  }
  try {
    for (const [el, now] of plan) {
      const off = isOff(el)
      el.textContent = now
      if (off && el.sheet) el.sheet.disabled = true
    }
    for (const [link, at] of own) {
      at.searchParams.set('it', String(how.version))
      const address = at.pathname + at.search + at.hash
      askedAs.set(link, how.version)
      // One that is switched off shows nothing, and need not arrive before the page is the new version: it is given its new address, and is not waited for
      if (isOff(link)) {
        repoint(link, address)
        one(true)
        continue
      }
      const bridge = link.cloneNode(false) as HTMLLinkElement
      // It is no element of the page's: it takes no name of the page's, and runs none of the page's script when it loads
      for (const name of bridge.getAttributeNames()) if (name === 'id' || /^on/i.test(name)) bridge.removeAttribute(name)
      bridge.setAttribute('href', address)
      bridges.add(bridge)
      bridge.addEventListener(
        'load',
        () => {
          // Asked for again as a later version since, which sees to it, or no longer there, or switched off meanwhile
          if (askedAs.get(link) !== how.version || !link.isConnected || isOff(link)) {
            if (askedAs.get(link) === how.version) repoint(link, address)
            bridge.remove()
            return one(true)
          }
          // The page's own element is given the address now that what is at it has arrived, and this one goes when that one shows it
          const shownNow = (e: Event) => {
            link.removeEventListener('load', shownNow)
            link.removeEventListener('error', shownNow)
            if (e.type === 'load') bridge.remove()
            one(e.type === 'load')
          }
          link.addEventListener('load', shownNow)
          link.addEventListener('error', shownNow)
          link.setAttribute('href', address)
        },
        { once: true },
      )
      // One that does not arrive takes nothing's place: the page has the stylesheet it had
      bridge.addEventListener(
        'error',
        () => {
          bridge.remove()
          one(false)
        },
        { once: true },
      )
      link.after(bridge)
    }
  } catch {
    return HALF_DONE
  }
  if (own.length === 0) loaded?.(true)
  return null
}

// ---------- carrying over what is in no state ----------
//
// Where the page is loaded afresh after all, the site loads the new version behind the one on
// the screen, and puts it in front once it is ready, so that nothing is seen to go away and
// come back. What the person had done to the old document that the new one would not have by
// itself is read from the old one as it leaves (`carried`), and put back in the new one
// (`putBack`): what they typed and chose, what they opened, where they had scrolled to, and
// where the keyboard was. It is put back as a browser puts back a form when a page is gone back
// to: the fields hold it again, and the page hears nothing of it. What the page's script held
// in memory is not something that can be carried.

export interface Carry {
  v: 3
  scroll: [number, number]
  scrolls: [string, string, number, number][]
  /** What was typed and chosen, each under the name its field is found again by (`fieldsOf`), with the item it is of (`partOf`). */
  fields: [string, 'value' | 'checked' | 'selected', unknown, string?][]
  /** How many fields the document has of each name that is not the field's alone: one of them is found by its place among them, and only where there are still as many. */
  counts: Record<string, number>
  open: [string, boolean][]
  focus?: [string, string, number | null, number | null]
  media?: [string, number, boolean][]
  /** The dialogs that were open, and whether each was open over the rest of the document (`showModal`). */
  dialogs?: [string, boolean][]
}

/** The most that is carried of any one kind, and of a single field's text. */
const CARRIED_MOST = 400
const CARRIED_TEXT = 64 * 1024
export const NOT_CARRIED = new Set(['file', 'password', 'hidden', 'button', 'submit', 'reset', 'image'])
/** Fields that are not typed in: the keyboard is not put back on one, where the next key would press it. */
const NOT_TYPED_IN = new Set([...NOT_CARRIED, 'checkbox', 'radio', 'range', 'color'])
/** What a browser is told a field is for, where it is something that is typed once and not kept. */
const SECRET = /password|one-time-code|cc-/i

export type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
const kindOf = (el: Field): string => (el.localName === 'input' ? (el as HTMLInputElement).type : el.localName)
/** Fields that have taken a password, in the page's file or since: one is not carried though the page shows it as plain text now. */
const tookPassword = new WeakSet<Element>()
export const secret = (el: Element): boolean =>
  tookPassword.has(el) || (el as HTMLInputElement).type === 'password' || SECRET.test(el.getAttribute('autocomplete') ?? '')

/**
 * A document's fields, each under the name it is found again by in another document of the same
 * page: the name the page gives it (`#id`), or failing that the name it is sent under, with its
 * kind and its place among the fields of that name (`=`), or failing that its kind and its place
 * among the fields with no name at all (`?`). `counts` says how many there are of each name that
 * is found by place.
 */
export function fieldsOf(doc: Document): { fields: Map<string, Field>; counts: Record<string, number> } {
  const fields = new Map<string, Field>()
  const counts: Record<string, number> = {}
  const all = Array.from(doc.querySelectorAll<Field>('input,textarea,select'))
  const ids = new Map<string, number>()
  for (const el of doc.querySelectorAll('[id]')) ids.set(el.id, (ids.get(el.id) ?? 0) + 1)
  for (const el of all) {
    const kind = kindOf(el)
    if (el.id && ids.get(el.id) === 1) {
      fields.set(`#${el.id}`, el)
      continue
    }
    const name = el.getAttribute('name') ?? ''
    // A tick or a choice among several of one name is the one with its value
    const group = name ? `=${kind}|${name}${kind === 'radio' || kind === 'checkbox' ? `|${el.getAttribute('value') ?? ''}` : ''}` : `?${kind}`
    const k = counts[group] ?? 0
    counts[group] = k + 1
    fields.set(`${group}|${k}`, el)
  }
  return { fields, counts }
}

/** The words within a node, but for those of its fields. */
export function words(within: Node | null | undefined): string {
  if (!within) return ''
  const out: string[] = []
  const walk = (within.ownerDocument as Document).createTreeWalker(within, 4)
  for (let at: Node | null = within.nodeType === 3 ? within : walk.nextNode(); at; at = walk.nextNode())
    if (!/^(option|textarea|script|style)$/.test(at.parentElement?.localName ?? '')) out.push(at.nodeValue ?? '')
  return out.join(' ').replace(/\s+/g, ' ').trim().slice(0, 300)
}
/**
 * The words that say what a tick is of: its label, or the nearest there are around it. Whoever asks
 * it of many ticks at once gives the labels of each, and what remembers the words it has read.
 */
export function itemOf(el: Element, labels: Iterable<Element> = (el as HTMLInputElement).labels ?? [], read = words): string {
  const own = Array.from(labels, (label) => read(label)).join(' ') || el.getAttribute('aria-label')
  if (own) return own
  for (let at = el.parentElement; at && at.localName !== 'body'; at = at.parentElement) if (read(at)) return read(at)
  return ''
}
/** The words of the row of a list or a table an element is in. */
export const rowOf = (el: Element): string => words(el.closest('li,tr,[role=listitem],[role=row]'))
/**
 * Which item of a list a field is of, where its name may be another's in another document: a tick,
 * by its words, and a field with no name of its own, by its row.
 */
const partOf = (name: string, el: Field): string => (el.type === 'checkbox' || el.type === 'radio' ? itemOf(el) : name.startsWith('#') ? '' : rowOf(el))

/**
 * How an element that is no field is found again: by its name, or by the way down to it from the
 * nearest named element. Each step says which of its kind the element is among its siblings,
 * counted from both ends, so that it is found only where there are still as many of them: with
 * one more put in before it, it would otherwise be taken for its neighbour.
 */
function wayTo(el: Element): string {
  const steps: string[] = []
  let at: Element | null = el
  const escaped = (id: string) => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(id) : id.replace(/[^\w-]/g, '\\$&'))
  while (at && at.localName !== 'body' && at.localName !== 'html') {
    if (at.id && !/^\d/.test(at.id) && at.ownerDocument.querySelectorAll(`#${escaped(at.id)}`).length === 1) {
      steps.unshift(`#${escaped(at.id)}`)
      return steps.join('>')
    }
    let [before, after] = [1, 1]
    for (let s = at.previousElementSibling; s; s = s.previousElementSibling) if (s.localName === at.localName) before++
    for (let s = at.nextElementSibling; s; s = s.nextElementSibling) if (s.localName === at.localName) after++
    steps.unshift(`${at.localName}:nth-of-type(${before}):nth-last-of-type(${after})`)
    at = at.parentElement
  }
  steps.unshift('body')
  return steps.join('>')
}

/** Which of a document's boxes were open when it loaded: one the person has since opened or shut is carried, and one that is as the file has it is not. */
const loadedOpen = new WeakMap<Element, boolean>()
export function noteAsLoaded(doc: Document): void {
  for (const el of doc.querySelectorAll('details')) loadedOpen.set(el, el.open)
  const noted = (within: ParentNode) => {
    for (const el of within.querySelectorAll('input[type=password]')) tookPassword.add(el)
  }
  noted(doc)
  // And the ones the page's script makes later, or turns into one: noted while they still say so
  const Observer = (doc.defaultView as (Window & { MutationObserver?: typeof MutationObserver }) | null)?.MutationObserver
  if (!Observer) return
  new Observer((changes) => {
    for (const change of changes) {
      if (change.type === 'attributes') {
        const el = change.target as Element
        if (el.localName === 'input' && (change.oldValue?.toLowerCase() === 'password' || (el as HTMLInputElement).type === 'password')) tookPassword.add(el)
      } else
        for (const added of change.addedNodes) {
          if (added.nodeType !== 1) continue
          if ((added as Element).localName === 'input' && (added as HTMLInputElement).type === 'password') tookPassword.add(added as Element)
          noted(added as Element)
        }
    }
  }).observe(doc, { subtree: true, childList: true, attributes: true, attributeFilter: ['type'], attributeOldValue: true })
}

/** What a document is carrying. `keyboard` says that it has the keyboard on the site, where the document itself cannot tell. */
export function carried(doc: Document, keyboard = false): Carry {
  const win = doc.defaultView as Window
  const { fields, counts } = fieldsOf(doc)
  const carry: Carry = { v: 3, scroll: [win.scrollX, win.scrollY], scrolls: [], fields: [], counts, open: [] }
  const nameOf = new Map<Element, string>()
  for (const [name, el] of fields) {
    nameOf.set(el, name)
    if (carry.fields.length >= CARRIED_MOST || secret(el)) continue
    if (el.localName === 'select') {
      const select = el as HTMLSelectElement
      const options = Array.from(select.options)
      // With none marked, a list that takes one choice starts at the first that can be chosen
      const marked = options.some((o) => o.defaultSelected)
      const first = options.find((o) => !o.disabled) ?? options[0]
      const starts = (o: HTMLOptionElement) => (marked || select.multiple || select.size > 1 ? o.defaultSelected : o === first)
      if (options.some((o) => o.selected !== starts(o)))
        carry.fields.push([name, 'selected', options.filter((o) => o.selected).map((o) => o.value), partOf(name, el)])
    } else if (el.localName === 'input' && (el.type === 'checkbox' || el.type === 'radio')) {
      const box = el as HTMLInputElement
      if (box.checked !== box.defaultChecked) carry.fields.push([name, 'checked', box.checked, partOf(name, el)])
    } else if (!NOT_CARRIED.has(el.type)) {
      const field = el as HTMLInputElement | HTMLTextAreaElement
      if (field.value !== field.defaultValue && field.value.length <= CARRIED_TEXT) carry.fields.push([name, 'value', field.value, partOf(name, el)])
    }
  }
  for (const el of Array.from(doc.querySelectorAll<HTMLDetailsElement>('details')).slice(0, CARRIED_MOST)) {
    if (loadedOpen.get(el) !== el.open) carry.open.push([wayTo(el), el.open])
  }
  const dialogs: [string, boolean][] = []
  for (const el of doc.querySelectorAll<HTMLDialogElement>('dialog'))
    if (el.open && dialogs.length < 16) {
      let modal = false
      try {
        modal = el.matches(':modal')
      } catch {}
      dialogs.push([wayTo(el), modal])
    }
  if (dialogs.length) carry.dialogs = dialogs
  // The body too: where the document itself cuts or scrolls what does not fit, it is a box that scrolls as any other is
  // It is carried at its top as well, as the window is: this may be the second time it is asked for,
  // by a person who has gone back up meanwhile
  for (const el of doc.querySelectorAll<HTMLElement>('body, body *')) {
    if (carry.scrolls.length >= CARRIED_MOST) break
    if (el === doc.body || el.scrollTop > 0 || el.scrollLeft > 0) carry.scrolls.push([wayTo(el), el.localName, el.scrollLeft, el.scrollTop])
  }
  // Where the keyboard is, if it is in this document at all: a field the person left for somewhere else is not gone back to
  const held = doc.activeElement
  const name = held ? nameOf.get(held) : undefined
  if (held && name !== undefined && (keyboard || doc.hasFocus()) && !NOT_TYPED_IN.has(kindOf(held as Field)) && held.localName !== 'select') {
    let from: number | null = null
    let to: number | null = null
    try {
      // How far along a secret the keyboard was says how long the secret is
      if (!secret(held)) {
        from = (held as HTMLInputElement).selectionStart ?? null
        to = (held as HTMLInputElement).selectionEnd ?? null
      }
    } catch {}
    carry.focus = [name, held.localName, from, to]
  }
  const media: [string, number, boolean][] = []
  for (const el of doc.querySelectorAll<HTMLMediaElement>('video,audio'))
    if (el.currentTime > 0 && media.length < 16) media.push([wayTo(el), el.currentTime, el.paused])
  if (media.length) carry.media = media
  return carry
}

/** How soon a window is given the keyboard back where another frame's script had taken it: sooner than a person leaves a page and comes back. */
const BACK_MS = 250
/**
 * Keeps the keyboard in its field where a script in another frame takes it and the site gives it
 * back at once, as with a newer version of the page made ready behind this one (web/src/mount.tsx).
 * The browser lets go of the field as the keyboard is taken, and gives it to the window alone.
 */
export function keepsKeyboard(win: Window): void {
  const doc = win.document
  let left: { el: Element; at: number } | null = null
  hear(doc, ['focusout'], (e) => {
    left = { el: e.target as Element, at: Date.now() }
  })
  hear(win, ['focus'], () => {
    if (!left || Date.now() - left.at > BACK_MS || doc.activeElement !== doc.body || !left.el.isConnected) return
    ;(left.el as HTMLElement).focus({ preventScroll: true })
  })
}

/** Documents the person has done something in since they were put in front: nothing more is put back in one, over what they did there. */
const touched = new WeakSet<Document>()
const watched = new WeakSet<Document>()
function watch(doc: Document): void {
  if (watched.has(doc)) return
  watched.add(doc)
  const kinds = ['pointerdown', 'keydown', 'wheel', 'touchstart']
  const note = () => {
    touched.add(doc)
    for (const kind of kinds) doc.removeEventListener(kind, note, true)
  }
  for (const kind of kinds) doc.addEventListener(kind, note, { capture: true, passive: true })
}

/** What still waits to put the keyboard back, in a document that could not take it yet. */
let holding: (() => void) | null = null
/** How to take out again what was last put back in a document, wherever nothing has changed it since. */
const undone = new WeakMap<Document, (() => void)[]>()

/**
 * Puts back what was carried. Whatever of it has no place in this document is let go. It is
 * written to be given anything at all: what is carried comes from the document that was shown
 * before, which may not be the page's agent's any more than this one is.
 *
 * It may be given more than once, each time with what the document before was carrying by then.
 * What an earlier time put back is taken out first, so that something the person has since
 * cleared, shut or left in the old document is not left behind in this one. Once the person has
 * clicked, typed or scrolled in this document, nothing more is put back in it: what they do here
 * is not written over by what they did in the one before.
 *
 * `behind` says that the document before is still in front and in use. The browser would let this
 * one take the keyboard from under the person as they type there, so it takes none until its
 * window is given it.
 */
export function putBack(doc: Document, carry: unknown, behind = false): void {
  const c = carry as Partial<Carry> | null
  if (!c || typeof c !== 'object' || c.v !== 3) return
  const win = doc.defaultView as Window
  const waits = behind && !doc.hasFocus()
  watch(doc)
  if (touched.has(doc)) return
  for (const back of (undone.get(doc) ?? []).reverse()) {
    try {
      back()
    } catch {}
  }
  const undo: (() => void)[] = []
  undone.set(doc, undo)
  const { fields, counts } = fieldsOf(doc)
  const find = (way: unknown, kind?: unknown): Element | null => {
    if (typeof way !== 'string' || way.length > 2000) return null
    try {
      const el = doc.querySelector(way)
      return el && (kind === undefined || el.localName === kind) ? el : null
    } catch {
      return null
    }
  }
  const had = c.counts && typeof c.counts === 'object' ? c.counts : {}
  /** The field of this document that a name is of: one found by its place only where there are as many of its name as there were. */
  const field = (name: unknown): Field | null => {
    if (typeof name !== 'string') return null
    if (!name.startsWith('#')) {
      const group = name.slice(0, name.lastIndexOf('|'))
      if (!Object.hasOwn(had, group) || !Object.hasOwn(counts, group) || had[group] !== counts[group]) return null
    }
    return fields.get(name) ?? null
  }
  const list = <T>(x: T[] | undefined): T[] => (Array.isArray(x) ? x.slice(0, CARRIED_MOST).filter(Array.isArray) : [])
  for (const [way, open] of list(c.open)) {
    const el = find(way, 'details') as HTMLDetailsElement | null
    if (!el || el.open === (open === true)) continue
    const [was, set] = [el.open, open === true]
    el.open = set
    undo.push(() => {
      if (el.open === set) el.open = was
    })
  }
  for (const [name, kind, value, part] of list(c.fields)) {
    const el = field(name) as HTMLInputElement | null
    if (!el || secret(el)) continue
    // Another item of the list is in its place
    if (typeof part === 'string' && part !== partOf(name as string, el)) continue
    if (kind === 'checked' && el.localName === 'input' && (el.type === 'checkbox' || el.type === 'radio')) {
      // A radio that is checked unchecks the others of its group, and each of them is taken back to how it was
      const group =
        el.type === 'radio' && el.name
          ? Array.from(doc.querySelectorAll<HTMLInputElement>('input[type="radio"]')).filter(
              (r) => r.name === el.name && r.form === el.form && r.getRootNode() === el.getRootNode(),
            )
          : [el]
      const was = group.map((r) => r.checked)
      el.checked = value === true
      const set = group.map((r) => r.checked)
      undo.push(() => {
        if (!group.every((r, i) => r.checked === set[i])) return
        for (const [i, r] of group.entries()) r.checked = was[i] === true
      })
    } else if (kind === 'selected' && el.localName === 'select' && Array.isArray(value)) {
      const options = Array.from((el as unknown as HTMLSelectElement).options)
      const was = options.map((o) => o.selected)
      for (const o of options) o.selected = value.includes(o.value)
      const set = options.map((o) => o.selected)
      undo.push(() => {
        if (!options.every((o, i) => o.selected === set[i])) return
        for (const [i, o] of options.entries()) o.selected = was[i] === true
      })
    } else if (kind === 'value' && typeof value === 'string' && (el.localName === 'textarea' || (el.localName === 'input' && !NOT_CARRIED.has(el.type)))) {
      if (el.type === 'checkbox' || el.type === 'radio' || el.value === value) continue
      const was = el.value
      el.value = value
      // What the field holds once it is set, which is not always what it was given
      const set = el.value
      undo.push(() => {
        if (el.value === set) el.value = was
      })
    }
  }
  for (const [way, at, paused] of list(c.media)) {
    const el = find(way) as HTMLMediaElement | null
    if (!el || typeof at !== 'number' || !(el.localName === 'video' || el.localName === 'audio')) continue
    try {
      if (Math.abs(el.currentTime - at) > 0.25) el.currentTime = at
      if (paused === false && el.paused) void el.play().catch(() => {})
    } catch {}
  }
  // At once, whatever the page's styles say: it is scrolled more than once here, and a smooth one that is begun again gets nowhere
  const scroll = () => {
    if (touched.has(doc)) return
    for (const [way, kind, left, top] of list(c.scrolls)) {
      const el = find(way, kind)
      if (!el || typeof left !== 'number' || typeof top !== 'number') continue
      el.scrollTo({ left, top, behavior: 'instant' })
    }
    if (Array.isArray(c.scroll) && typeof c.scroll[0] === 'number' && typeof c.scroll[1] === 'number')
      win.scrollTo({ left: c.scroll[0], top: c.scroll[1], behavior: 'instant' })
  }
  scroll()
  // Pictures that load later make the page longer, and where it was scrolled to is further down than it could go before
  if (doc.readyState !== 'complete') win.addEventListener('load', scroll, { once: true })
  // A dialog the person had open is opened again as it was, before the keyboard is put back in it:
  // a field in a closed dialog takes no keyboard, and what was typed next went nowhere
  for (const [way, modal] of list(c.dialogs)) {
    const el = find(way, 'dialog') as HTMLDialogElement | null
    if (!el || el.open) continue
    // Opening it puts the keyboard on the first thing in it, but not while nothing in it takes one
    const was = el.inert
    if (waits) el.inert = true
    try {
      if (modal === true) el.showModal()
      else el.show()
    } catch {
      continue
    } finally {
      if (waits) el.inert = was
    }
    undo.push(() => {
      if (el.open) el.close()
    })
  }
  holding?.()
  if (Array.isArray(c.focus)) {
    const [name, kind, from, to] = c.focus
    // Only ever a field that is typed in, and one the page's own fields name: the next key the person presses lands here
    const el = field(name) as HTMLInputElement | null
    if (el && el.localName === kind && el.localName !== 'select' && !NOT_TYPED_IN.has(kindOf(el))) {
      const hold = () => {
        el.focus({ preventScroll: true })
        // Safari lets no script put the keyboard in a field of a frame the person has done nothing
        // in yet, as this one is: what still waits then waits for their next key
        if (doc.activeElement !== el) return
        holding?.()
        try {
          if (typeof from === 'number' && typeof to === 'number' && !secret(el)) el.setSelectionRange(from, to)
        } catch {}
      }
      if (!waits) hold()
      // Where the person has left the field in the old document by the next time, the keyboard is not left waiting in it here
      undo.push(() => {
        if (doc.activeElement === el) el.blur()
      })
      // A document made ready behind another cannot take the keyboard yet: it does as its window is given it,
      // unless the person has by then put it somewhere themselves
      if (waits || doc.activeElement !== el) {
        const stop = () => {
          win.removeEventListener('focus', hold)
          doc.removeEventListener('pointerdown', stop, true)
          win.removeEventListener('keydown', key, true)
          holding = null
        }
        // A key pressed with the keyboard in no field is meant for the one they were typing in: that
        // is given the keyboard before the key does anything, and the key then does it there
        const key = () => {
          if (doc.hasFocus() && (doc.activeElement ?? doc.body) === doc.body) hold()
          holding?.()
        }
        holding = stop
        win.addEventListener('focus', hold)
        doc.addEventListener('pointerdown', stop, true)
        win.addEventListener('keydown', key, true)
      }
    }
  }
}
