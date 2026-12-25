// What It hears of the page's own window and document for as long as the page is there. A page
// that opens its document again, as `document.open` does, and `document.write` once the page has
// loaded, takes every listener away from both, and the page would go on being shown with nothing
// of the site reaching it, nor anything it did reaching the site.
const standing: (() => void)[] = []

/**
 * Hears each of these from now on, a document opened again included. What hears is one function
 * each time, so that adding it where it is still there does nothing. It is added by the browser's
 * own method, as that was before any of the page's script had run: a page that has put a function
 * of its own in its place is not handed what hears the site.
 */
export function hear(at: Window | Document, kinds: string[], heard: (e: any) => void, capture = false): void {
  const add = at.addEventListener
  const put = () => {
    for (const kind of kinds) add.call(at, kind, heard, capture)
  }
  standing.push(put)
  put()
}

/** Puts back whatever opening the document again took away. */
export function hearAgain(): void {
  for (const put of standing) put()
}
