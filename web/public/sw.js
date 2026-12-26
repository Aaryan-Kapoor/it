// The site's service worker has one job: showing a notification that arrives while the site is
// not open, and opening the page it points at when it is tapped. It caches nothing and never
// touches a page's content, which is served from another address.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

self.addEventListener('push', (e) => {
  let data = {}
  try {
    data = e.data ? e.data.json() : {}
  } catch {}
  const url = typeof data.url === 'string' ? data.url : '/'
  e.waitUntil(
    self.registration.showNotification(typeof data.title === 'string' ? data.title : 'It', {
      body: typeof data.body === 'string' ? data.body : '',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { url },
      // One per notification, so a second one never silently replaces the first
      tag: typeof data.id === 'string' ? data.id : undefined,
    }),
  )
})

/** How long the windows that are open have to say that they are there, and how long the one that is told to go then has to have gone: longer than it takes to find that It cannot be reached. */
const HERE_MS = 300
const GONE_MS = 2500
/**
 * Asks a window whether it is there to go to an address by itself (web/src/push.ts), and gives what
 * tells it to, or nothing. A window that is asleep, or has the site of an earlier It, says nothing.
 * Told to, it says that it is going, and then goes to the page as for a press on it there, or loads
 * itself anew where it finds that it cannot, with what the person had typed in it. What is given
 * says when it is going, and whether it has gone.
 */
const there = (window, to) =>
  new Promise((done) => {
    const { port1, port2 } = new MessageChannel()
    const heard = {}
    /** Waits for a word of the window's, and gives whether it came in time. */
    const word = (what, ms) =>
      new Promise((is) => {
        heard[what] = () => is(true)
        setTimeout(is, ms, false)
      })
    port1.onmessage = ({ data }) => heard[data]?.()
    word('here', HERE_MS).then((is) =>
      done(
        is
          ? () => {
              const [going, gone] = [word('going', HERE_MS), word('gone', GONE_MS)]
              port1.postMessage('go')
              return { going, gone }
            }
          : null,
      ),
    )
    // Until when it is asked: one that was asleep hears of it as it wakes, and is to stay where it is then
    window.postMessage({ type: 'it:go', to, until: Date.now() + HERE_MS }, [port2])
  })

/**
 * Takes a window of the site to an address, in front, and opens one where none can be taken there.
 * One window and no other: a browser lets a tap bring a window to the front for a second or two and
 * no longer, and every window that is loaded anew loses something. So the windows are all asked at
 * once, and the one that is to go comes to the front at once, before it has gone.
 */
async function take(to) {
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  // The windows the person was in last come first
  const goes = all.map((c) => there(c, to).catch(() => null))
  for (const [i, c] of all.entries()) {
    const go = await goes[i]
    if (!go) continue
    const { going, gone } = go()
    // By then it has noted that it is taken there, and by whom: what an agent brought up in it before that does not come up as the person comes back to it
    await going
    const front = await c.focus().catch(() => null)
    // It has closed meanwhile, or the browser brings no window to the front, and may open one for no longer either
    if (!front) return self.clients.openWindow(to)
    // One that does nothing is loaded anew, and where it has closed since, the tap is not lost with it
    return (await gone) ? front : c.navigate(to).catch(() => self.clients.openWindow(to))
  }
  // None that goes by itself: the one used last is loaded anew, of those this worker can load
  const loadable = new Set((await self.clients.matchAll({ type: 'window' })).filter((c) => c.navigate).map((c) => c.id))
  for (const c of all) {
    if (!loadable.has(c.id)) continue
    let front
    try {
      // One that has closed meanwhile cannot come to the front, nor can one the browser brings none of there: it is left as it is
      front = await c.focus()
    } catch {
      continue
    }
    try {
      return (await c.navigate(to)) ?? front
    } catch {
      break
    }
  }
  return self.clients.openWindow(to)
}

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  // Only ever an address on this site
  let target = '/'
  try {
    const u = new URL(e.notification.data?.url, self.location.origin)
    // The whole address as the browser read it, so that nothing in it can be read a second time as another site
    if (u.origin === self.location.origin) target = u.href
  } catch {}
  e.waitUntil(take(target))
})
