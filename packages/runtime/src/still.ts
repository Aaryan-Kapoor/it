// The still copy of a page: It's own document, which draws the picture a page's card shows on the
// grid. It is no page, and it runs none of the page's scripts. The content service serves it in
// the place of the page's first document for a still copy's showing, under a policy that lets this
// script and no other run, and lets nothing be loaded from anywhere but the page's own files.
//
// The content service reads the page and gives this document a plain tree of it, with everything
// that could run, load from elsewhere or lead anywhere taken out (packages/content/src/still.ts):
// a browser that read the page itself could fetch what its styles import as it read them, under
// no policy. The elements are made here, in this document, so that what they load is held to its
// policy, and the page's kept state is put where the page says, with `data-it-bind` and
// `data-it-show`, as It's script in a page does (inert.ts). What is left is laid out here, and its
// top drawn, as a screen first shows it.
//
// A page whose look is made by its scripts, or may be changed by them, cannot be drawn so: a page
// with a script that runs, a canvas, a video, a frame, an embedded object, or an element that only
// a script defines, and one with nothing left in it to see. Of such a page no picture is drawn here.
import { PICTURE } from '@it/protocol'
import { snapdom } from '@zumer/snapdom'
import { build, type StillNode } from './inert'

const config = (() => {
  try {
    return JSON.parse(document.documentElement.dataset.it ?? '') as { app: string; width: number; height: number; across: number }
  } catch {
    return null
  }
})()

/** How long the page's stylesheets, pictures and fonts are waited for, each, before it is drawn as it stands. */
const LOADS_MS = 3000

const within = <T>(p: Promise<T>, ms: number): Promise<T | undefined> => Promise.race([p, new Promise<undefined>((done) => setTimeout(done, ms))])

/**
 * Puts what fades or slides in as the page opens where it comes to rest, as such a page is nearly
 * empty at first. What is paused, takes longer than that, never ends, or moves as the page is
 * scrolled is left as it is.
 */
function settle(): void {
  for (const moving of document.getAnimations()) {
    const takes = Number(moving.effect?.getComputedTiming().endTime) / moving.playbackRate
    if (moving.playState !== 'running' || moving.timeline !== document.timeline || !(takes > 0 && takes <= PICTURE.comesInMs)) continue
    try {
      moving.finish()
    } catch {}
  }
}

/** Lays the prepared page out in this document, and draws its top as a screen first shows it, `width` by `height`. */
async function draw(root: Element, width: number, height: number, across: number): Promise<ImageBitmap> {
  document.replaceChild(root, document.documentElement)
  const sheets = [...document.querySelectorAll('link')].map(
    (link) =>
      new Promise<void>((done) => {
        if (link.sheet) return done()
        link.addEventListener('load', () => done())
        link.addEventListener('error', () => done())
      }),
  )
  await within(Promise.all(sheets), LOADS_MS)
  const down = (across * height) / width
  const pictures = [...document.images].filter((img) => img.getBoundingClientRect().top < down).map((img) => img.decode().catch(() => {}))
  await within(Promise.all(pictures), LOADS_MS)
  await within(document.fonts.ready, LOADS_MS)
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  settle()
  // What draws the picture copies the elements it draws into documents of its own, which load
  // what a stylesheet imports as they take it in, under no policy. So every stylesheet is put in
  // the head first, where it applies all the same, and only the body is drawn: no stylesheet is
  // ever among what is copied. A stylesheet of an SVG's is made one of the head's
  for (const sheet of [...document.querySelectorAll('body style, body link')]) {
    if (sheet.localName === 'style' && sheet.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
      const moved = document.createElement('style')
      moved.textContent = sheet.textContent
      sheet.remove()
      document.head.appendChild(moved)
    } else document.head.appendChild(sheet)
  }
  // Only the top of the page is drawn, whatever its length: what lies below is left out before anything of it is copied
  const drawn = await snapdom.toCanvas(document.body, {
    clip: { x: 0, y: 0, width: across, height: down },
    scale: width / across,
    dpr: 1,
    embedFonts: 'auto',
    fast: true,
  })
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const to = canvas.getContext('2d')
  if (!to) throw new Error('no canvas')
  // The page's own background, which a browser draws behind everything, as the root's or else the
  // body's colour, and white where it names none
  const colour = (el: Element) => getComputedStyle(el).backgroundColor
  const clear = (c: string) => c === 'transparent' || /^rgba\(.*,\s*0\)$/.test(c)
  const behind = [colour(document.documentElement), colour(document.body)].find((c) => !clear(c))
  to.fillStyle = behind ?? '#fff'
  to.fillRect(0, 0, width, height)
  to.drawImage(drawn, 0, 0, width, height)
  return createImageBitmap(canvas)
}

// The site that framed this document gives it a channel, the page's kept state, and then asks
// for its picture. Only the window that framed it is listened to, and only while it is the site
let port: MessagePort | null = null
let state: unknown = {}
let asked = false
async function shoot(requestId: string): Promise<void> {
  const to = port
  const none = (why: string) => to?.postMessage({ type: 'it:shot', requestId, ok: false, why })
  if (!config || asked) return none('again')
  asked = true
  try {
    // The page as the content service read it, with everything that could run, load from elsewhere or lead anywhere taken out
    const page = await fetch(new URL('../../__it/still', location.href).href, { cache: 'no-store' })
    if (!page.ok) return none('unread')
    const given = (await page.json()) as { tree?: StillNode; why?: string }
    if (!given.tree) return none(typeof given.why === 'string' ? given.why : 'unread')
    const made = build(given.tree, state, location.href)
    if ('why' in made) return none(made.why)
    const picture = await draw(made.root, config.width, config.height, config.across)
    to?.postMessage({ type: 'it:shot', requestId, ok: true, picture }, [picture])
  } catch {
    none('failed')
  }
}
if (config) {
  window.addEventListener('message', (e) => {
    if (e.source !== window.parent || e.origin !== config.app) return
    if (e.data?.type !== 'it:port' || !e.ports[0] || port) return
    port = e.ports[0]
    port.onmessage = (m) => {
      const said = m.data as { type?: string; state?: unknown; requestId?: unknown }
      if (said?.type === 'it:state') state = said.state
      else if (said?.type === 'it:shoot' && typeof said.requestId === 'string') void shoot(said.requestId.slice(0, 100))
    }
  })
  const doc = Math.random().toString(36).slice(2)
  const hello = (attempt = 0) => {
    if (port || attempt > 40) return
    window.parent.postMessage({ type: 'it:hello', v: 1, doc }, config.app)
    setTimeout(() => hello(attempt + 1), 250)
  }
  hello()
}
