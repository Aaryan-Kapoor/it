// What It hears of the page's own window and document for as long as the page is there. A page
// that opens its document again, as `document.open` does, and `document.write` once the page has
// loaded, takes every listener away from both, and the page would go on being shown with nothing
// of the site reaching it, nor anything it did reaching the site.
const standing: (() => void)[] = []
/** The browser's own, kept from before the page's script could put another in its place. */
const { apply } = Reflect

/**
 * Hears each of these from now on, a document opened again included. What hears is one function
 * each time, so that adding it where it is still there does nothing. It is added by the method the
 * browser had before any of the page's script had run, and not by one the page has put in its place.
 */
export function hear(at: Window | Document, kinds: string[], heard: (e: any) => void, capture = false): void {
  const add = at.addEventListener
  const put = () => {
    for (const kind of kinds) apply(add, at, [kind, heard, capture])
  }
  standing.push(put)
  put()
}

/** Puts back whatever opening the document again took away. */
export function hearAgain(): void {
  for (const put of standing) put()
}
