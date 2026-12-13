// What a still copy draws (still.ts): the elements of a page's first document, made in the still
// copy's own document from the plain tree the content service gives it (packages/content/src/
// still.ts), which has nothing left in it that could run, load from elsewhere or lead anywhere.
// They are made here, and not read by the browser from the page as it was written, so that each
// stylesheet, picture and font they load is loaded by this document, under its policy. The page's
// kept state is then put where the page says, with `data-it-bind` and `data-it-show`, as It's
// script in a page does with values that have come.

/** A node of what the content service gives: text, or an element by its name, namespace, attributes and what is in it. */
export type StillNode = string | { t: string; n?: 's' | 'm'; a: [string, string][]; c: StillNode[] }

const NS = { h: 'http://www.w3.org/1999/xhtml', s: 'http://www.w3.org/2000/svg', m: 'http://www.w3.org/1998/Math/MathML' } as const
const XLINK = 'http://www.w3.org/1999/xlink'
/** What the content service never gives, and is never made here whatever it is given. */
const NEVER = new Set([
  'script',
  'iframe',
  'frame',
  'object',
  'embed',
  'base',
  'meta',
  'template',
  'noscript',
  'portal',
  'applet',
  'canvas',
  'video',
  'audio',
  'source',
  'track',
])

/** An address made whole, where it is one of this page's own files: under the folder of the version shown, at the address the page was read from. */
function own(address: string, page: string): string | null {
  try {
    const at = new URL(address, page)
    const folder = new URL('.', page)
    if (at.origin !== folder.origin || !at.pathname.startsWith(folder.pathname)) return null
    return at.href
  } catch {
    return null
  }
}

function get(obj: unknown, path: string): unknown {
  let cur = obj as Record<string, unknown> | undefined | null
  for (const part of path.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined
    cur = cur[part] as Record<string, unknown>
  }
  return cur
}

/** Makes one node of the tree in `doc`, or nothing where it is nothing to make. */
function make(doc: Document, node: StillNode): Node | null {
  if (typeof node === 'string') return doc.createTextNode(node)
  if (!node || typeof node.t !== 'string' || NEVER.has(node.t.toLowerCase()) || !Array.isArray(node.a) || !Array.isArray(node.c)) return null
  let el: Element
  try {
    el = doc.createElementNS(NS[node.n ?? 'h'] ?? NS.h, node.t)
  } catch {
    return null
  }
  for (const [name, value] of node.a) {
    // Nothing that runs, whatever it was given
    if (typeof name !== 'string' || typeof value !== 'string' || /^on/i.test(name) || /^\s*javascript:/i.test(value)) continue
    try {
      if (name.startsWith('xlink:')) el.setAttributeNS(XLINK, name, value)
      else el.setAttribute(name, value)
    } catch {}
  }
  for (const c of node.c) {
    const child = make(doc, c)
    if (child) el.appendChild(child)
  }
  return el
}

/**
 * The page's root element, made in `doc` from the tree and with the kept state put in, or why
 * nothing is to be drawn: a page with nothing in it to see.
 */
export function build(tree: StillNode, state: unknown, page: string, doc: Document = document): { root: Element } | { why: string } {
  const root = make(doc, tree)
  if (!(root instanceof Element) || root.localName !== 'html') return { why: 'empty' }
  bind(root, state, page)
  const body = root.querySelector('body')
  if (!body) return { why: 'empty' }
  // Styles can paint a page with no text or image elements. Linked sheets have not loaded yet.
  const seen =
    (body.textContent ?? '').trim().length > 0 ||
    body.querySelector('img[src], svg, picture, input, button, select, textarea, progress, meter') ||
    root.querySelector('style, link[rel~="stylesheet" i], [style]') ||
    root.hasAttribute('style')
  if (!seen) return { why: 'empty' }
  return { root }
}

/** Puts the page's kept state where the page says, as It's script in a page does with values that have come. */
function bind(root: Element, state: unknown, page: string): void {
  for (const el of root.querySelectorAll('[data-it-bind]')) {
    const value = get(state, el.getAttribute('data-it-bind') ?? '')
    // Where the state has no value, the element shows what the page wrote in it
    if (value === undefined) continue
    const text = typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value)
    const name = el.localName
    if (name === 'input' && (el.getAttribute('type') ?? '').toLowerCase() === 'checkbox') {
      if (value) el.setAttribute('checked', '')
      else el.removeAttribute('checked')
    } else if (name === 'input' || name === 'progress' || name === 'meter') el.setAttribute('value', name === 'input' ? text : String(Number(value) || 0))
    else if (name === 'textarea') el.textContent = text
    else if (name === 'select') {
      for (const option of el.querySelectorAll('option')) {
        if ((option.getAttribute('value') ?? option.textContent ?? '') === text) option.setAttribute('selected', '')
        else option.removeAttribute('selected')
      }
    } else if (name === 'img') {
      const kept = own(text, page)
      if (kept) el.setAttribute('src', kept)
      else el.removeAttribute('src')
    } else el.textContent = text
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-it-show]')) {
    const expr = el.getAttribute('data-it-show') ?? ''
    const negate = expr.startsWith('!')
    const value = get(state, negate ? expr.slice(1) : expr)
    if (!(negate ? !value : Boolean(value))) el.style.display = 'none'
  }
}
