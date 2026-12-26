// A notification that is tapped while the site is open: what the site's worker (public/sw.js) does
// with the windows there are. One of them goes to the page, in front, and no other is touched: it
// goes by itself where it says that it can, and is loaded anew where none does.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, vi } from 'vitest'

const source = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/sw.js'), 'utf8')
const SITE = 'https://it.example:4747'
const PAGE = `${SITE}/p/plan`

interface Kind {
  /** Whether it says that it is there, or cannot so much as be asked. */
  says?: 'here' | 'nothing' | 'cannot be asked'
  /** How long after it was told to go it has gone, or never. Not at once: it is brought to the front first, and a window takes longer than that. */
  goes?: number | 'never'
  /** Whether the browser brings it to the front. */
  front?: boolean
  /** Whether the worker can load it anew: not one it does not control, nor any in a browser that has no way to. */
  loads?: 'yes' | 'not controlled' | 'no way to' | 'closed'
}
let made = 0
/** A window of the site, with all that is done with it and that it does, in its order. */
function windowThat({ says = 'here', goes = 50, front = true, loads = 'yes' }: Kind = {}) {
  const did: string[] = []
  return {
    did,
    id: `window-${++made}`,
    controlled: loads !== 'not controlled',
    postMessage: (said: { type: string; to: string; until: number }, [port]: MessagePort[]) => {
      if (says === 'cannot be asked') throw new Error('this window takes no message')
      expect([said.type, said.until > Date.now()]).toEqual(['it:go', true])
      did.push(`asked ${said.to}`)
      if (says === 'nothing') return
      port!.onmessage = ({ data }) => {
        did.push(`told to ${data}`)
        port!.postMessage('going')
        if (goes !== 'never') setTimeout(() => did.push('gone') && port!.postMessage('gone'), goes)
      }
      port!.postMessage('here')
    },
    ...(loads === 'no way to'
      ? {}
      : {
          navigate: async (to: string) => {
            if (loads !== 'yes') throw new Error('not this worker’s to load')
            did.push(`loaded ${to}`)
          },
        }),
    async focus() {
      if (!front) throw new Error('this window cannot be brought to the front')
      did.push('front')
      return this
    },
  }
}
type Open = ReturnType<typeof windowThat>
/** Puts a tap to the worker, with these windows open. Gives where a new one was opened. */
async function tap(windows: Open[], url: unknown = PAGE): Promise<string[]> {
  const heard: Record<string, (e: object) => void> = {}
  const opened: string[] = []
  const self = {
    addEventListener: (kind: string, fn: (e: object) => void) => Object.assign(heard, { [kind]: fn }),
    location: new URL(`${SITE}/sw.js`),
    clients: {
      matchAll: async ({ includeUncontrolled }: { includeUncontrolled?: boolean }) => windows.filter((w) => includeUncontrolled || w.controlled),
      openWindow: async (to: string) => void opened.push(to),
    },
  }
  new Function('self', source)(self)
  const work: Promise<unknown>[] = []
  const close = vi.fn()
  heard.notificationclick!({ notification: { close, data: { url } }, waitUntil: (w: Promise<unknown>) => work.push(w) })
  await Promise.all(work)
  expect(close).toHaveBeenCalledOnce()
  return opened
}
const ASKED = `asked ${PAGE}`

test('the window the person was in last goes to the page by itself, and is in front before it has gone: no other is touched', async () => {
  // A browser lets a tap bring a window to the front for a second, and one on a slow line takes longer to have gone
  const [first, second] = [windowThat({ goes: 1200 }), windowThat()]
  expect(await tap([first, second])).toEqual([])
  expect([first.did, second.did]).toEqual([[ASKED, 'told to go', 'front', 'gone'], [ASKED]])
})

test('one that says that it is there and then does nothing is loaded anew, and no other is touched', async () => {
  const [first, second] = [windowThat({ goes: 'never' }), windowThat()]
  const began = performance.now()
  expect(await tap([first, second])).toEqual([])
  expect([first.did, second.did]).toEqual([[ASKED, 'told to go', 'front', `loaded ${PAGE}`], [ASKED]])
  expect(performance.now() - began).toBeLessThan(4000)
})

test('one that is closed just as it says that it is there does not take the tap with it: a new one is opened, and no other is touched', async () => {
  const [first, second] = [windowThat({ goes: 'never', loads: 'closed' }), windowThat()]
  expect(await tap([first, second])).toEqual([PAGE])
  expect([first.did, second.did]).toEqual([[ASKED, 'told to go', 'front'], [ASKED]])
})

test.each([
  ['says nothing, as with the site of an earlier It, or asleep', 'nothing'],
  ['cannot be asked', 'cannot be asked'],
] as const)('a window that %s is left as it is where another goes by itself, and is loaded anew, in front, where none does', async (_, says) => {
  const [first, second] = [windowThat({ says }), windowThat()]
  expect(await tap([first, second])).toEqual([])
  expect([first.did.filter((d) => d !== ASKED), second.did]).toEqual([[], [ASKED, 'told to go', 'front', 'gone']])
  const [last, other] = [windowThat({ says }), windowThat({ says })]
  const began = performance.now()
  expect(await tap([last, other])).toEqual([])
  expect([last, other].map((w) => w.did.filter((d) => d !== ASKED))).toEqual([['front', `loaded ${PAGE}`], []])
  // Nobody waits long for it
  expect(performance.now() - began).toBeLessThan(1000)
})

test('where the browser brings no window to the front, none is loaded anew, and one is opened', async () => {
  const windows = [1, 2, 3].map(() => windowThat({ says: 'nothing', front: false }))
  expect(await tap(windows)).toEqual([PAGE])
  expect(windows.map((w) => w.did)).toEqual([[ASKED], [ASKED], [ASKED]])
  // Nor is another touched in the place of one that was told to go. It is opened at once, for which a browser gives no longer than for the other
  const [first, second] = [windowThat({ front: false, goes: 'never' }), windowThat()]
  const began = performance.now()
  expect(await tap([first, second])).toEqual([PAGE])
  expect(performance.now() - began).toBeLessThan(500)
  expect([first.did, second.did]).toEqual([[ASKED, 'told to go'], [ASKED]])
})

test('one is opened where there is no window, or none that can be loaded anew, which is not brought to the front for nothing', async () => {
  expect(await tap([])).toEqual([PAGE])
  for (const loads of ['not controlled', 'no way to'] as const) {
    const open = windowThat({ says: 'nothing', loads })
    expect(await tap([open])).toEqual([PAGE])
    expect(open.did).toEqual([ASKED])
  }
})

test('no window is asked to go to an address of another site', async () => {
  for (const url of ['https://evil.example/p/plan', 'data:text/html,x']) {
    const open = windowThat()
    expect(await tap([open], url)).toEqual([])
    expect(open.did).toEqual(['asked /', 'told to go', 'front', 'gone'])
  }
})
