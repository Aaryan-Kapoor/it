// Draws a still picture of the document, for the card the grid shows of the page. It is no part
// of the script every page is given: a document fetches it the first time the site asks it for
// a picture, and a page that is never asked never has it.
import { snapdom } from '@zumer/snapdom'

/** How long the document is waited for to finish loading, and its fonts, before it is drawn as it stands. */
const LOAD_MS = 6000
const FONTS_MS = 2500
/** How long after that it is left to itself, so that what it draws as it starts has been drawn. */
const STILL_MS = 450

const within = <T>(p: Promise<T>, ms: number): Promise<T | undefined> => Promise.race([p, new Promise<undefined>((done) => setTimeout(done, ms))])

/** A picture of the document from its top left corner, `width` by `height`, with what lies outside the document left white. */
export default async function shoot(width: number, height: number): Promise<ImageBitmap> {
  if (document.readyState !== 'complete') await within(new Promise((done) => window.addEventListener('load', done, { once: true })), LOAD_MS)
  await within(document.fonts.ready, FONTS_MS)
  await new Promise((done) => setTimeout(done, STILL_MS))
  const across = Math.max(1, window.innerWidth)
  // The picture is of the document from its top, as tall as the picture's own shape makes it at this width
  const down = Math.max(1, window.innerHeight, (across * height) / width)
  // Only what is on the first screen is drawn: the picture shows no more, and copying every
  // element of a long page is what makes drawing it slow, which holds up every other page the
  // browser shows in the same process meanwhile. What lies wholly below or beside the screen is
  // left as an empty space of its size, so that nothing above it moves
  const onFirstScreen = (node: Node): boolean => {
    if (!(node instanceof Element)) return true
    const r = node.getBoundingClientRect()
    if (r.width === 0 && r.height === 0) return true
    return r.top < down && r.left < across
  }
  const drawn = await snapdom.toCanvas(document.documentElement, {
    scale: width / across,
    dpr: 1,
    embedFonts: true,
    fast: true,
    filter: onFirstScreen,
    filterMode: 'hide',
  })
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const to = canvas.getContext('2d')
  if (!to) throw new Error('no canvas')
  // A document that names no background is drawn on white, as a browser shows it
  to.fillStyle = '#fff'
  to.fillRect(0, 0, width, height)
  to.drawImage(drawn, 0, 0)
  return createImageBitmap(canvas)
}
