// What of a page a still copy draws, made here and not in a browser. A browser that reads a page
// into a document of its own, even one it never shows, may fetch what the page's styles import
// as it reads them, under no policy at all. So the page's first document is read here, by an HTML
// parser that has no way to fetch anything, and what the still copy is given is a plain tree of
// what is left once everything that could run, load from elsewhere or lead anywhere is taken out.
// The still copy (packages/runtime/src/still.ts) makes the elements itself, in its own document,
// whose policy every load they make is held to.
//
// A page whose look its scripts make, or may change, cannot be drawn so: one with a script that
// runs, a canvas, a video, a frame, an embedded object, or an element that only a script defines.
// A place for its kept state (`data-it-bind`, `data-it-show`) does not make a page with scripts one
// that can be: what its scripts put beside it would be missing, and the picture would show the page
// as it is before they run, an empty "Loading…" and all. Each is said by why, and nothing of it is
// given. The machine It runs on draws such a page where it can (packages/cli/src/serve/offline.ts).
import { parse } from 'parse5'

/** A node of what is given: text, or an element by its name, its namespace where it is not HTML's, its attributes and what is in it. */
export type StillNode = string | { t: string; n?: 's' | 'm'; a: [string, string][]; c: StillNode[] }
export type Prepared = { tree: StillNode } | { why: 'scripted' | 'active' | 'custom' | 'large' }

/** The largest first document read, and the most elements and depth given: past these a page is drawn by its cover. */
export const STILL_MOST = { bytes: 2 * 1024 * 1024, elements: 20_000, depth: 200 } as const

const HTML = 'http://www.w3.org/1999/xhtml'
const SVG = 'http://www.w3.org/2000/svg'
const MATH = 'http://www.w3.org/1998/Math/MathML'
/** What is taken out of the page whatever it holds. */
const DROPPED = new Set([
  'script',
  'noscript',
  'template',
  'base',
  'meta',
  'title',
  'frameset',
  'source',
  'track',
  'audio',
  'slot',
  'portal',
  'applet',
  'param',
])
/** What makes a page one whose look its scripts make. */
const ACTIVE = new Set(['canvas', 'video', 'iframe', 'frame', 'object', 'embed'])
/**
 * The types of a script that a browser runs: none, JavaScript under any of its names, and a module.
 * Any other is a block of data, which runs nothing. Said with what follows a `;` too, which is more
 * than a browser runs, so that a page is taken for one with scripts rather than drawn without them.
 */
const RUNS = /^(|module|(text|application)\/(x-)?(java|ecma)script|text\/javascript1\.[0-5]|text\/(jscript|livescript))$/
/** Attributes that name an address, which are kept only where it is one of the page's own files. */
const ADDRESSES = new Set([
  'src',
  'href',
  'poster',
  'background',
  'data',
  'action',
  'formaction',
  'cite',
  'longdesc',
  'manifest',
  'ping',
  'srcset',
  'imagesrcset',
  'srcdoc',
  'archive',
  'codebase',
  'lowsrc',
  'dynsrc',
])
/** Attribute names a browser takes from a script, which are given as no element's. */
const NAME = /^[a-z_][a-z0-9_.:-]*$/

/** Where a page's own files are, as the still copy's address names them: under its version's folder. */
const FOLDER = 'http://page.invalid/v/'
/**
 * An address as the page wrote it, where it is one of the page's own files, under the folder of
 * its version; and a picture written into the page itself, where `pictures` says one may be.
 * Given as a path from that folder, which the still copy's document is in.
 */
function own(address: string, pictures: boolean): string | null {
  const said = address.trim()
  if (pictures && /^data:image\/(png|jpeg|gif|webp|avif|svg\+xml)[;,]/i.test(said)) return said
  // Anything that names another site, or no address at all
  if (/^[a-z][a-z0-9+.-]*:/i.test(said) || said.startsWith('//') || said.startsWith('\\')) return null
  try {
    const at = new URL(said, FOLDER)
    if (at.origin !== new URL(FOLDER).origin || !at.pathname.startsWith('/v/')) return null
    return at.pathname.slice('/v/'.length) + at.search + at.hash
  } catch {
    return null
  }
}

interface Parsed {
  nodeName: string
  tagName?: string
  namespaceURI?: string
  attrs?: { name: string; value: string; prefix?: string }[]
  childNodes?: Parsed[]
  value?: string
}

/** The page's first document as the still copy is given it, or why it is given nothing. */
export function prepareStill(html: string): Prepared {
  if (html.length > STILL_MOST.bytes) return { why: 'large' }
  const doc = parse(html) as unknown as Parsed
  const root = doc.childNodes?.find((n) => n.tagName === 'html')
  if (!root) return { why: 'large' }
  // Whether the page has scripts, and anything else that makes it one whose look its scripts make
  let scripts = false
  let elements = 0
  let refused: Prepared | null = null
  const look = (n: Parsed, depth: number) => {
    if (refused) return
    if (!n.tagName) return
    elements += 1
    if (elements > STILL_MOST.elements || depth > STILL_MOST.depth) {
      refused = { why: 'large' }
      return
    }
    // A script that runs, or one that runs by itself as the page loads; one that waits for the person, as a click's, changes nothing before then
    const type = n.attrs?.find((a) => a.name === 'type')?.value
    if (n.tagName === 'script' && RUNS.test((type ?? '').split(';')[0]!.trim().toLowerCase())) scripts = true
    if (n.attrs?.some((a) => a.name === 'onload')) scripts = true
    if (ACTIVE.has(n.tagName)) refused = { why: 'active' }
    else if (n.tagName.includes('-') && n.namespaceURI === HTML) refused = { why: 'custom' }
    for (const c of n.childNodes ?? []) look(c, depth + 1)
  }
  look(root, 0)
  if (refused) return refused
  if (scripts) return { why: 'scripted' }
  const made = (n: Parsed): StillNode | null => {
    if (n.nodeName === '#text') return n.value ?? ''
    const name = n.tagName
    if (!name) return null
    if (DROPPED.has(name)) return null
    const attrs: [string, string][] = []
    for (const attr of n.attrs ?? []) {
      const a = (attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name).toLowerCase()
      const base = attr.name.toLowerCase()
      if (!NAME.test(a) || base.startsWith('on') || base === 'autofocus' || base === 'nonce' || base === 'integrity' || base === 'is') continue
      if (!ADDRESSES.has(base)) {
        attrs.push([a, attr.value])
        continue
      }
      // A link leads nowhere, and still looks like one
      if (base === 'href' && (name === 'a' || name === 'area')) attrs.push([a, '#'])
      else if (base === 'href' && n.namespaceURI === SVG && attr.value.trim().startsWith('#')) attrs.push([a, attr.value.trim()])
      else if ((base === 'src' && name === 'img') || (base === 'href' && n.namespaceURI === SVG && name === 'image')) {
        const kept = own(attr.value, true)
        if (kept !== null) attrs.push([a, kept])
      } else if (base === 'href' && name === 'link') {
        const kept = own(attr.value, false)
        if (kept !== null) attrs.push([a, kept])
      }
    }
    if (name === 'link' && (!/(^|\s)stylesheet(\s|$)/i.test(attrs.find(([k]) => k === 'rel')?.[1] ?? '') || !attrs.some(([k]) => k === 'href'))) return null
    const children: StillNode[] = []
    for (const c of n.childNodes ?? []) {
      const m = made(c)
      if (m !== null) children.push(m)
    }
    return { t: name, ...(n.namespaceURI === SVG ? { n: 's' as const } : n.namespaceURI === MATH ? { n: 'm' as const } : {}), a: attrs, c: children }
  }
  const tree = made(root)
  return tree === null ? { why: 'large' } : { tree }
}
