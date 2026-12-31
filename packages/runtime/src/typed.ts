// What the person typed and chose in a page, as it stands there, for the site to keep in its tab:
// where the page is deleted under them, or is shown afresh and has no field for them, they are
// offered their words to copy. It is never put into a page that is opened afresh. A document that
// takes an open one's place, as a new version does, is given what that one was carrying by other
// means (live.ts), and goes on telling from there.
import { hear } from './hear'
import { type Field, fieldsOf, itemOf, NOT_CARRIED, rowOf, secret, words } from './live'

interface TypedField {
  /** The name the field is found again by. */
  name: string
  /** The words that say which field it is: its label, its item in a list, the heading over it. Null where there are none. */
  at: string | null
  /** What it showed before the person changed it, where that is known, and what they made of it. */
  was: string | null
  now?: string
  /** Whether it is typed in, and not ticked or chosen. */
  text?: true
  /** The page has sent or saved it since, or it is in a dialog: changed after that and back again, it is as it was. */
  used?: true
}
export interface Typed {
  fields: TypedField[]
}
interface Made {
  was: string | null
  /** What the person made of the field, once the page has had its say on it. */
  now: string | null
  used: boolean
  /** Changed a moment ago: the page may still be putting it into a shape of its own. */
  fresh?: boolean
}

const MOST = 200
const TEXT = 64 * 1024
const ticks = (el: Field): boolean => el.localName === 'input' && (el.type === 'checkbox' || el.type === 'radio')
const isText = (el: Field): boolean => el.localName !== 'select' && !ticks(el)
const taken = (el: Element): el is Field =>
  (el.localName === 'select' || el.localName === 'textarea' || el.localName === 'input') && !NOT_CARRIED.has((el as Field).type) && !secret(el)

/** The last words before an element. */
function before(el: Element): string {
  const walk = el.ownerDocument.createTreeWalker(el.ownerDocument.body, 4)
  walk.currentNode = el
  while (walk.previousNode()) if (words(walk.currentNode)) return words(walk.currentNode)
  return ''
}
const radios = (el: Field): HTMLInputElement[] =>
  el.name
    ? (Array.from(el.ownerDocument.getElementsByName(el.name)) as HTMLInputElement[]).filter((r) => r.type === 'radio' && r.form === el.form)
    : [el as HTMLInputElement]

/**
 * How the fields of a document as it is now are told apart: gives the words one is known by, or null
 * where nothing says what it is. A page that draws itself again has the same words by the same field.
 */
function known(doc: Document, fields: Iterable<Field>): (el: Field) => string | null {
  // Asked for the labels of one field, a browser looks through the whole document, and again for the
  // next once anything in it has changed: so the labels are gone through once, for all the fields
  let labels: Map<Element, Element[]> | undefined
  const labelsOf = (el: Field): Element[] => {
    if (!labels) {
      labels = new Map()
      for (const label of doc.querySelectorAll('label')) {
        const of = label.control
        if (of) labels.set(of, [...(labels.get(of) ?? []), label])
      }
    }
    return labels.get(el) ?? []
  }
  const found = new Map<Node, string>()
  const read = (within: Node | null | undefined): string => {
    if (!within) return ''
    const had = found.get(within)
    if (had !== undefined) return had
    const said = words(within)
    found.set(within, said)
    return said
  }
  /** The words a field has of its own. */
  const own = (el: Field): string => (ticks(el) ? itemOf(el, labelsOf(el), read) : labelsOf(el).map(read).join(' ') || el.getAttribute('aria-label') || '')
  let heads: Element[] | undefined
  let owned: Map<string, number> | undefined
  return (el) => {
    const mine = own(el)
    if (!owned) {
      owned = new Map()
      for (const each of fields) {
        if (each.type === 'radio') continue
        const its = own(each)
        owned.set(its, (owned.get(its) ?? 0) + 1)
      }
    }
    // With no words of its own, or with those of another too, as each row's "Quantity" is, it is
    // told by the words before it, as a question is over its choices
    const alone = mine !== '' && (owned.get(mine) ?? 0) < 2
    const led = el.type === 'radio' ? before(radios(el)[0] ?? el) : alone ? '' : before(labelsOf(el)[0] ?? el)
    if (!mine && !led) return null
    const beside = alone || el.nextSibling?.nodeType !== 3 ? '' : words(el.nextSibling)
    heads ??= Array.from(el.ownerDocument.querySelectorAll('h1,h2,h3,h4,h5,h6,legend')).reverse()
    const over = heads.find((h) => h.compareDocumentPosition(el) & 4)
    return [mine, el.getAttribute('placeholder') ?? '', rowOf(el), led, beside, words(over)].join('\n')
  }
}
/** A choice of a list by its value and its words: a value may be no more than its place in the list. */
const choice = (o: HTMLOptionElement): string => `${o.value}\n${o.text}`
/** What a field shows, as words that can be compared. */
function shows(el: Field): string {
  if (el.localName === 'select') return JSON.stringify(Array.from((el as HTMLSelectElement).options).flatMap((o) => (o.selected ? [choice(o)] : [])))
  if (!ticks(el)) return el.value
  if (el.type === 'checkbox') return String((el as HTMLInputElement).checked)
  const on = radios(el).find((r) => r.checked)
  return on ? `${on.value} ${itemOf(on)}` : ''
}
const dialogOf = (el: Element): Element | null => el.closest('dialog,[role=dialog],[role=alertdialog],[aria-modal=true]')
/** Whether a dialog a field was in has been closed since. */
const shut = (el: Element): boolean => (el.closest('dialog') as HTMLDialogElement | null)?.open === false
/** The numbers that something typed may be sent as: `1,250.00` as 1250, and an amount as its cents. Few letters go with one, as in `250 EUR`. */
function numbers(typed: string): number[] {
  if (!/\d/.test(typed) || typed.replace(/[^\p{L}]/gu, '').length > 3) return []
  const plain = typed.trim().replace(/(?!^)-/g, '')
  const all = [plain.replace(/[^\d.-]/g, ''), plain.replace(/[^\d,-]/g, '').replace(',', '.')].map(Number).filter(Number.isFinite)
  return [...all, ...all.map((n) => Math.round(n * 100))]
}
/** Everything in what a page sends or saves, as words. */
function leaves(data: unknown): string[] {
  const out: string[] = []
  try {
    JSON.stringify(data, function (this: unknown, key, value) {
      if (key && !Array.isArray(this)) out.push(key)
      if (value === null || typeof value !== 'object') out.push(String(value))
      return value
    })
  } catch {}
  return out
}

/**
 * Follows what the person changes in a document. `tell` is called with what stands of it as soon
 * as that is otherwise than it was told: `typing` says that the person has just made it so. What a
 * page's script does to a field says nothing of itself, so the fields told of are looked at again
 * after whatever may have led to it, and every LOOK_MS besides.
 */
const LOOK_MS = 100
export function followTyped(win: Window, tell: (typed: Typed, typing: boolean) => void, resting: () => boolean = () => false) {
  const doc = win.document
  const made = new WeakMap<Element, Made>()
  /** The fields last told of, each with what it showed and whether its dialog was open, and what was told of each name. */
  let told = new Map<Field, string>()
  let toldOf = new Map<string, TypedField>()
  let waits = false
  let typing = false
  let looking = false

  const settled = (el: Field, m: Made) => {
    if (m.fresh) m.now = shows(el)
  }
  /** What a field shows as the person comes to it, unless it is what they made of it already. */
  const come = (el: Field) => {
    // What is made of a choice is made of all it is among
    const among = el.type === 'radio' ? radios(el) : [el]
    let m = among.map((each) => made.get(each)).find(Boolean)
    if (m) {
      settled(el, m)
      m.fresh = false
    }
    if (!m || m.now !== shows(el)) m = { was: shows(el), now: null, used: false }
    for (const each of among) made.set(each, m)
  }
  const fieldOf = (target: EventTarget | null): Field | null => {
    const el = target as Element | null
    if (el?.nodeType !== 1) return null
    const field = el.closest('label')?.control ?? el
    return taken(field) ? field : null
  }
  hear(
    win,
    ['focusin', 'pointerdown', 'keydown', 'beforeinput'],
    (e) => {
      const el = fieldOf(e.target)
      if (el) come(el)
    },
    true,
  )
  hear(
    win,
    ['input', 'change'],
    (e) => {
      const el = e.target as Element | null
      if (el?.nodeType !== 1 || !taken(el)) return
      const m = made.get(el) ?? { was: el.type === 'checkbox' ? String(!(el as HTMLInputElement).checked) : null, now: null, used: false }
      // The end of a change that was heard of as it was made
      if (e.type === 'change' && m.now === shows(el)) return
      // Changed again after it was sent or saved: a change from that
      if (m.used) m.was = m.now
      made.set(el, Object.assign(m, { now: shows(el), used: false, fresh: true }))
      typing = true
    },
    true,
  )
  // What a script does as it is told of these is seen once it has, and what it does a moment later soon after
  const kinds = ['click', 'keydown', 'submit', 'reset', 'input', 'change']
  hear(win, kinds, () => soon(), true)
  hear(win, kinds, () => check())

  const nowOf = (el: Field) => `${made.get(el)?.used}\n${shut(el)}\n${shows(el)}`
  /** What stands of what the person made. */
  function standing(): Typed {
    const { fields } = fieldsOf(doc)
    const at = known(doc, fields.values())
    told = new Map()
    const out = new Map<string, TypedField>()
    for (const [name, el] of fields) {
      if (out.size >= MOST || !taken(el) || (el.type === 'radio' && !(el as HTMLInputElement).checked)) continue
      let m = made.get(el)
      if (!m) {
        // A page that draws itself again puts another field in the place of the one there was
        const had = toldOf.get(name)
        if (!had || had.now !== shows(el) || had.at !== at(el)) continue
        m = { was: had.was, now: had.now, used: had.used === true }
        made.set(el, m)
      }
      settled(el, m)
      // The page has put something else there: what the person makes of that is a change from it
      if (m.now !== null && m.now !== shows(el)) {
        come(el)
        continue
      }
      if (m.now === null || m.now === m.was || m.now.length > TEXT || shut(el)) continue
      told.set(el, nowOf(el))
      out.set(name, {
        name,
        at: at(el),
        was: m.was,
        now: m.now,
        ...(isText(el) ? { text: true as const } : {}),
        ...(m.used || dialogOf(el) ? { used: true as const } : {}),
      })
    }
    toldOf = out
    return { fields: [...out.values()] }
  }
  function say(): void {
    const by = typing
    typing = false
    tell(standing(), by)
    lookOn()
  }
  /** Says what stands, where the person has just changed it or it is otherwise than it was told. */
  function check(): void {
    if (typing || [...told].some(([el, was]) => !el.isConnected || nowOf(el) !== was)) say()
  }
  function lookOn(): void {
    // Not while the document rests out of sight: it is looked at again as the person is back (`say`)
    if (looking || !told.size || resting()) return
    looking = true
    setTimeout(() => {
      looking = false
      check()
      lookOn()
    }, LOOK_MS)
  }
  /** Looks again once what is under way has been done, the page's own part in it included. */
  function soon(): void {
    // Nor then: a field that loses the keyboard as the page goes from the screen says that it changed
    if (waits || resting()) return
    waits = true
    setTimeout(() => {
      waits = false
      check()
      for (const el of told.keys()) (made.get(el) as Made).fresh = false
    }, 0)
  }

  return {
    standing,
    soon,
    say,
    /** The page sends or saves something: what the person makes of what is in it from here on is a change from that. */
    used(data: unknown): void {
      let found: string[] | null = null
      for (const el of fieldsOf(doc).fields.values()) {
        const m = made.get(el)
        if (!m || m.used || m.now === null) continue
        const typed = shows(el).trim()
        found ??= leaves(data)
        const amounts = numbers(typed)
        const isIn = (leaf: string) =>
          leaf.trim() === typed || (typed.length > 2 && leaf.includes(typed)) || (leaf.trim() !== '' && amounts.includes(Number(leaf)))
        if (isText(el) && !(typed && found.some(isIn))) continue
        m.used = true
      }
      check()
    },
    /** Goes on following what the document before this one was, once this one shows it: `has` says whether a field does. */
    goOn(typed: unknown): void {
      const list = (typed as Partial<Typed> | null)?.fields
      const { fields } = fieldsOf(doc)
      for (const f of Array.isArray(list) ? list.slice(0, MOST) : []) {
        const el = fields.get(String(f?.name))
        if (el && taken(el) && f.now === shows(el)) made.set(el, { was: typeof f.was === 'string' ? f.was : null, now: f.now, used: f.used === true })
      }
    },
  }
}
