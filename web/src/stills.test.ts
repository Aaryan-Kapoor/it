// The still copy the site frames to draw a page's picture (stills.tsx): taken away, with its
// channel and everything it was heard by, as soon as it is no longer wanted or has had its time,
// and nothing it says is taken from then on.
import { PICTURE, TAKES } from '@it/protocol'
import { ConvexProvider } from 'convex/react'
import { getFunctionName } from 'convex/server'
import { Activity, act, createElement, type FunctionComponent, type ReactNode, useContext } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { learnTakes, navigate } from './lib'
import { StillFiles } from './still-files'
import { drawnNow, drawStill, pick, StillPicture, StillsContext, StillsProvider, useStillMaker } from './stills'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const STATE = { type: 'it:state', state: { total: 1 }, revision: 4 } as const
const copies = () => document.querySelectorAll('iframe[name="it-still"]')

afterEach(() => {
  vi.useRealTimers()
  for (const f of copies()) f.remove()
})

describe('a still copy', () => {
  test('is framed out of sight, in a sandbox that lets its own script run and nothing more', async () => {
    const stop = new AbortController()
    const drawn = drawStill('about:blank', STATE, stop.signal)
    const [frame] = copies() as unknown as HTMLIFrameElement[]
    expect([frame?.getAttribute('sandbox'), frame?.getAttribute('aria-hidden'), frame?.tabIndex, frame?.style.opacity]).toEqual([
      'allow-scripts',
      'true',
      -1,
      '0',
    ])
    stop.abort()
    await drawn
  })

  test('is taken away at once when it is no longer wanted, and what is heard after is passed over', async () => {
    const stop = new AbortController()
    const listening = vi.spyOn(window, 'removeEventListener')
    const drawn = drawStill('about:blank', STATE, stop.signal)
    expect(copies()).toHaveLength(1)
    stop.abort()
    expect(await drawn).toEqual({ why: 'stopped' })
    expect(copies()).toHaveLength(0)
    expect(listening.mock.calls.some(([type]) => type === 'message')).toBe(true)
    listening.mockRestore()
  })

  test('one asked for after it was no longer wanted is never framed', async () => {
    const stop = new AbortController()
    stop.abort()
    expect(await drawStill('about:blank', STATE, stop.signal)).toEqual({ why: 'stopped' })
    expect(copies()).toHaveLength(0)
  })

  test('one that does not load and say hello in time is taken away', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const drawn = drawStill('about:blank', STATE, new AbortController().signal)
    expect(copies()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(PICTURE.loadMs + 1)
    expect(await drawn).toEqual({ why: 'slow' })
    expect(copies()).toHaveLength(0)
  })

  test('a hello from any other window is not answered', async () => {
    const stop = new AbortController()
    const drawn = drawStill('about:blank', STATE, stop.signal)
    const other = document.createElement('iframe')
    document.body.appendChild(other)
    const posted = vi.spyOn(other.contentWindow as Window, 'postMessage')
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'it:hello', v: 1, doc: 'x' }, source: other.contentWindow }))
    expect(posted).not.toHaveBeenCalled()
    other.remove()
    stop.abort()
    await drawn
  })
})

describe('the picture of the page that is open', () => {
  test('is asked for once this tab is not writing to It, since a write the backend refuses closes the connection and loses what was asked on it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const line = { isWebSocketConnected: true, inflightMutations: 1 }
    const asked: number[] = []
    const convex = {
      connectionState: () => line,
      action: async () => {
        asked.push(line.inflightMutations)
        throw new Error('none here')
      },
    }
    const live = { whole: () => STATE, listen: () => () => {} }
    const Maker = () => {
      useStillMaker({ artifactId: 'page1' as never, version: 1, mountId: 'mount1', pagesAt: 'about:blank', live: live as never, active: true })
      return null
    }
    const root = createRoot(document.createElement('div'))
    const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
    await act(async () =>
      root.render(
        createElement(
          ConvexProvider,
          { client: convex as never },
          createElement(StillsContext.Provider, { value: { mode: 'on', index: new Map(), files: null } }, createElement(Maker)),
        ),
      ),
    )
    await later(PICTURE.quietMs + 5000)
    expect(asked).toEqual([])
    line.inflightMutations = 0
    await later(300)
    expect(asked).toEqual([0])
    await act(async () => root.unmount())
  })
})

describe('what is asked of the pictures of every page', () => {
  /** The backend, stood in for: what it answers to each question, by name, and which are being asked. */
  function backend(answers: Record<string, unknown>) {
    const asked = new Map<string, Set<() => void>>()
    const copies: string[] = []
    const client = {
      connectionState: () => ({ isWebSocketConnected: true, inflightMutations: 0 }),
      watchQuery: (f: never) => {
        const name = getFunctionName(f)
        return {
          onUpdate: (hear: () => void) => {
            const hears = asked.get(name) ?? new Set()
            asked.set(name, hears.add(hear))
            return () => void (hears.delete(hear) && hears.size === 0 && asked.delete(name))
          },
          localQueryResult: () => {
            if (answers[name] instanceof Error) throw answers[name]
            return answers[name]
          },
          journal: () => undefined,
        }
      },
      action: async (f: never) => {
        copies.push(getFunctionName(f))
        throw new Error('none here')
      },
    }
    const say = (name: string, answer: unknown) =>
      act(async () => {
        answers[name] = answer
        for (const hear of asked.get(name) ?? []) hear()
      })
    return { client: client as never, asks: () => [...asked.keys()].sort(), say, copies }
  }
  const one = [{ artifactId: 'p1', scheme: 'dark', file: 'f1', type: 'image/webp', current: true }]
  afterEach(() => {
    learnTakes([])
    navigate('/')
  })

  test('is asked while cards are shown and not while a page has the window, and the cards keep what was known; a display that is locked holds none', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
    learnTakes([TAKES.stills, TAKES.stillsOlder, TAKES.picturesOfPage])
    const b = backend({ 'displays:mine': { lockedTo: null }, 'pictures:index': one })
    let held: any
    const Card = () => {
      held = useContext(StillsContext)
      return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(ConvexProvider, { client: b.client }, createElement(StillsProvider, null, createElement(Card)))))
    const now = () => [b.asks().includes('pictures:index'), held.mode, held.index.size]
    expect(now()).toEqual([true, 'on', 1])
    for (const at of ['/p/plan', '/w/w-1']) {
      await act(async () => navigate(at))
      expect(now()).toEqual([false, 'loading', 1])
      // Back at the cards, which have their pictures: a page opened from them soon after is not held up by the list
      await act(async () => navigate('/'))
      await later(1500)
      expect(now()).toEqual([false, 'loading', 1])
      await act(async () => navigate('/p/other'))
      await later(5000)
      expect(now()).toEqual([false, 'loading', 1])
      await act(async () => navigate('/'))
      await later(2000)
      expect(now()).toEqual([true, 'on', 1])
    }
    // An address that ends so is no page's, and shows the cards
    await act(async () => navigate('/p/plan/'))
    expect(now()).toEqual([true, 'on', 1])
    // Locked to the page: what it held is let go of at once, with no answer to wait for
    await act(async () => navigate('/p/plan'))
    await b.say('displays:mine', { lockedTo: { slug: 'plan' } })
    expect(now()).toEqual([false, 'off', 0])
    // A backend that cannot say what is kept of one page is asked of every page, a page open or not
    await b.say('displays:mine', { lockedTo: null })
    expect(now()).toEqual([false, 'loading', 0])
    // Back at the cards with no picture known, the list is asked for at once, and goes on being asked for once it has come
    await act(async () => navigate('/'))
    expect(now()).toEqual([true, 'on', 1])
    await later(5000)
    expect(now()).toEqual([true, 'on', 1])
    await act(async () => navigate('/p/plan'))
    expect(now()).toEqual([false, 'loading', 1])
    await act(async () => learnTakes([TAKES.stills, TAKES.stillsOlder]))
    await later(2000)
    expect(now()).toEqual([true, 'on', 1])
    await act(async () => root.unmount())
    expect(b.asks()).toEqual([])
  })

  test('is nothing where each card asks of its own page, while it is near the screen: it keeps what it was told, and a display that is locked keeps none', async () => {
    type Heard = { target: Element; isIntersecting: boolean; boundingClientRect?: object; rootBounds?: object }
    let seen: { el: Element; hear: (entries: Heard[]) => void }[] = []
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private hear: (entries: Heard[]) => void) {}
        observe(el: Element) {
          seen.push({ el, hear: this.hear })
        }
        unobserve(el: Element) {
          seen = seen.filter((s) => s.hear !== this.hear || s.el !== el)
        }
        disconnect() {
          seen = seen.filter((s) => s.hear !== this.hear)
        }
      },
    )
    const all = [TAKES.stills, TAKES.stillsOlder, TAKES.gridStills, TAKES.picturesOfPage, TAKES.picturesOfCards]
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    learnTakes(all)
    const answers: Record<string, unknown> = { 'displays:mine': { lockedTo: null }, 'pictures:index': one }
    const asked = new Map<string, Set<() => void>>()
    type Asked = { artifactId?: string; artifactIds?: string[] }
    const nameOf = (f: never, args: Asked) => [getFunctionName(f), args.artifactId ?? args.artifactIds?.join('+')].filter(Boolean).join(' ')
    const client = {
      connectionState: () => ({ isWebSocketConnected: true, inflightMutations: 0 }),
      query: async (_: never, args: { files: string[] }) => {
        fetched.push(...args.files)
        return []
      },
      watchQuery: (f: never, args: Asked) => {
        const name = nameOf(f, args)
        return {
          onUpdate: (hear: () => void) => {
            const hears = asked.get(name) ?? new Set()
            asked.set(name, hears.add(hear))
            let stopped = false
            return () => {
              // As the client does, which takes this once only
              if (stopped) throw new TypeError('stopped twice')
              stopped = true
              if (hears.delete(hear) && hears.size === 0) asked.delete(name)
            }
          },
          localQueryResult: () => {
            if (answers[name] instanceof Error) throw answers[name]
            return answers[name]
          },
          journal: () => undefined,
        }
      },
    }
    const say = (name: string, answer: unknown) =>
      act(async () => {
        answers[name] = answer
        for (const hear of [...(asked.get(name) ?? [])]) hear()
      })
    const fetched: string[] = []
    const asks = () => [...asked.keys()].filter((n) => n.startsWith('pictures:')).sort()
    const host = document.body.appendChild(document.createElement('ul'))
    const root = createRoot(host)
    const cards = ['p1', 'p2'].map((id) => createElement('li', { key: id, className: 'page-card', id }, createElement(StillPicture, { artifactId: id })))
    await act(async () => root.render(createElement(ConvexProvider, { client: client as never }, createElement(StillsProvider, null, cards))))
    const near = (id: string, on: boolean, where = {}) =>
      act(async () => {
        for (const s of [...seen]) if (id.split(' ').includes(s.el.id)) s.hear([{ target: s.el, isIntersecting: on, ...where }])
      })
    const shown = () => ['p1', 'p2'].map((id) => host.querySelector(`#${id} canvas`) !== null)
    // The first cards ask as they are drawn, before the browser has said where they are, and no more once it says that they are far off
    expect([asks(), shown()]).toEqual([['pictures:ofCards p1+p2'], [false, false]])
    await say('pictures:ofCards p1+p2', one)
    expect(fetched).toEqual(['f1'])
    await near('p1 p2', false)
    expect(asks()).toEqual([])
    // One that comes to within a few screens and not to within one asks a moment later, after those at hand
    delete answers['pictures:ofCards p1+p2']
    const panel = { top: -2400, bottom: 3200, height: 5600 }
    const ofCards = () => asks().filter((n) => n.startsWith('pictures:ofCards'))
    await near('p2', true, { rootBounds: panel, boundingClientRect: { top: 2000, bottom: 2200 } })
    expect(ofCards()).toEqual([])
    await act(async () => void (await vi.advanceTimersByTimeAsync(400)))
    expect(ofCards()).toEqual(['pictures:ofCards p2'])
    await near('p2', false)
    // Whether the page is left to a grid to draw is asked only once it is known that there is no picture of it
    await near('p1', true)
    expect(asks()).toEqual(['pictures:ofCards p1'])
    await say('pictures:ofCards p1', [])
    await near('p1', true)
    expect(asks()).toEqual(['pictures:ofCards p1', 'pictures:wanted p1'])
    await say('pictures:ofCards p1', one)
    expect([asks(), shown()]).toEqual([['pictures:ofCards p1'], [true, false]])
    // Away from the screen it asks no more, and shows what it was told once it is back, before it is told anything
    await near('p1', false)
    delete answers['pictures:ofCards p1']
    expect([asks(), shown()]).toEqual([[], [true, false]])
    await near('p1', true)
    expect([asks(), shown()]).toEqual([['pictures:ofCards p1'], [true, false]])
    // Those that come near together ask together, and a question goes on for as long as any of them is near
    await near('p1', false)
    await near('p1 p2', true)
    expect(ofCards()).toEqual(['pictures:ofCards p1+p2'])
    await say('pictures:ofCards p1+p2', [...one, { ...one[0], artifactId: 'p2', file: 'f2' }])
    await near('p2', false)
    expect([asks(), shown()]).toEqual([['pictures:ofCards p1+p2'], [true, true]])
    // It could not be answered: the cards keep their pictures, and it is asked anew a little later
    await say('pictures:ofCards p1+p2', new Error('Function execution timed out'))
    expect([asks(), shown()]).toEqual([[], [true, true]])
    answers['pictures:ofCards p1+p2'] = one
    await act(async () => void (await vi.advanceTimersByTimeAsync(5000)))
    expect([asks(), shown()]).toEqual([['pictures:ofCards p1+p2'], [true, false]])
    // Where it fails again, it is asked anew later than the last time
    await say('pictures:ofCards p1+p2', new Error('Function execution timed out'))
    await act(async () => void (await vi.advanceTimersByTimeAsync(5000)))
    expect(ofCards()).toEqual([])
    await act(async () => void (await vi.advanceTimersByTimeAsync(5000)))
    expect(ofCards()).toEqual([])
    answers['pictures:ofCards p1+p2'] = one
    await act(async () => void (await vi.advanceTimersByTimeAsync(5000)))
    expect(ofCards()).toEqual(['pictures:ofCards p1+p2'])
    // Its cards leave the screen before it is asked anew: it is not, until they are back
    await say('pictures:ofCards p1+p2', new Error('Function execution timed out'))
    await near('p1 p2', false)
    await act(async () => void (await vi.advanceTimersByTimeAsync(5000)))
    expect(ofCards()).toEqual([])
    answers['pictures:ofCards p1+p2'] = one
    await near('p1 p2', true)
    expect([ofCards(), shown()]).toEqual([['pictures:ofCards p1+p2'], [true, false]])
    // Locked: nothing is asked, and nothing is held for when it is locked no more
    await say('displays:mine', { lockedTo: { slug: 'plan' } })
    expect([asks(), shown()]).toEqual([[], [false, false]])
    delete answers['pictures:ofCards p1+p2']
    await say('displays:mine', { lockedTo: null })
    expect([asks(), shown()]).toEqual([['pictures:ofCards p1+p2'], [false, false]])
    // A backend that does not take it is asked of every page, as before
    await act(async () => learnTakes(all.filter((t) => t !== TAKES.picturesOfCards)))
    expect([asks().includes('pictures:index'), shown()]).toEqual([true, [true, false]])
    await act(async () => root.unmount())
    expect(asks()).toEqual([])
    host.remove()
    vi.unstubAllGlobals()
  })

  test('is not needed by an open page, which is drawn where none kept of it is at its version and the revision of its state, and never on a locked display', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    learnTakes([TAKES.stills, TAKES.picturesOfPage])
    const b = backend({ 'pictures:ofPage': [{ scheme: 'dark', version: 1, revision: 4 }] })
    let revision = 4
    const hears = new Set<() => void>()
    const live = {
      revision: () => revision,
      whole: () => ({ ...STATE, revision }),
      listen: (hear: () => void) => {
        hears.add(hear)
        return () => void hears.delete(hear)
      },
    }
    const Maker = () => {
      useStillMaker({ artifactId: 'p1' as never, version: 1, mountId: 'mount1', pagesAt: 'about:blank', live: live as never, active: true })
      return null
    }
    const changes = (to: number) =>
      act(async () => {
        revision = to
        for (const hear of hears) hear()
      })
    const quiet = () => act(async () => void (await vi.advanceTimersByTimeAsync(PICTURE.quietMs + PICTURE.everyMs + 1000)))
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(ConvexProvider, { client: b.client }, createElement(Maker))))
    await quiet()
    expect([b.asks(), b.copies]).toEqual([['pictures:ofPage'], []])
    // The state changes: the picture is of the page as it was, and one is drawn
    await changes(5)
    await quiet()
    expect(b.copies).toEqual(['pictures:still'])
    // It is kept, by whoever drew it, and no other is drawn. Nor is one on a display that is locked
    await b.say('pictures:ofPage', [{ scheme: 'dark', version: 1, revision: 5 }])
    await act(async () => void (await vi.advanceTimersByTimeAsync(300_000)))
    expect(b.copies).toHaveLength(1)
    await b.say('pictures:ofPage', null)
    await changes(6)
    await act(async () => void (await vi.advanceTimersByTimeAsync(300_000)))
    expect(b.copies).toHaveLength(1)
    // A backend that fails to say it, as one gone back to an earlier version does, takes nothing down and has none drawn
    await b.say('pictures:ofPage', new Error('Could not find public function'))
    await changes(7)
    await act(async () => void (await vi.advanceTimersByTimeAsync(300_000)))
    expect(b.copies).toHaveLength(1)
    await act(async () => root.unmount())
  })
})

// ---------- a card's picture ----------

/** What keeps the grid drawn and hidden, as the site keeps it (app.tsx). */
const Kept = Activity as FunctionComponent<{ mode: 'visible' | 'hidden'; children?: ReactNode }>

describe('a card’s still picture', () => {
  /** The cards a stand-in for the browser says are on the screen or near it, and how to say so of them. */
  let seen: { el: Element; hear: (entries: { isIntersecting: boolean }[]) => void; options?: IntersectionObserverInit }[] = []
  const inView = (on: boolean) =>
    act(async () => {
      for (const s of seen) s.hear([{ isIntersecting: on }])
    })
  let decoded: { resolve: () => void }[] = []
  let drawnOn = 0
  let asked: (number | undefined)[][] = []
  let cardWidth = 320
  let resized: (() => void)[] = []
  const frame = () => act(() => new Promise((r) => requestAnimationFrame(() => r(undefined))))
  const settle = () => act(() => new Promise((r) => setTimeout(r, 0)))
  function setUp() {
    seen = []
    decoded = []
    drawnOn = 0
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(
          private hear: (entries: { isIntersecting: boolean }[]) => void,
          private options?: IntersectionObserverInit,
        ) {}
        observe(el: Element) {
          seen.push({ el, hear: this.hear, options: this.options })
        }
        disconnect() {
          seen = seen.filter((s) => s.hear !== this.hear)
        }
      },
    )
    // Decoding a picture takes as long as the test says, and is asked for at a size
    asked = []
    vi.stubGlobal('createImageBitmap', (_: Blob, options?: { resizeWidth?: number; resizeHeight?: number }) => {
      asked.push([options?.resizeWidth, options?.resizeHeight])
      return new Promise((resolve) => decoded.push({ resolve: () => resolve({ close() {} }) }))
    })
    // A card as wide as the test says, on a screen as dense as it says
    cardWidth = 320
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width: cardWidth, height: cardWidth * 0.625 }) as DOMRect)
    vi.stubGlobal('devicePixelRatio', 1)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private hear: () => void) {
          resized.push(hear)
        }
        observe() {}
        disconnect() {
          resized = resized.filter((h) => h !== this.hear)
        }
      },
    )
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () =>
        ({
          drawImage: () => {
            drawnOn += 1
          },
        }) as never,
    )
  }
  const pictures = (file: string) => new Map([['p1', [{ artifactId: 'p1', scheme: 'dark', file, type: 'image/webp' }]]]) as never
  async function card(fetch: (ids: string[]) => Promise<{ file: string; bytes: ArrayBuffer }[]>) {
    const files = new StillFiles(fetch, 8)
    const index = pictures('f1')
    // A card in a grid that scrolls in a panel of its own, as the site's does
    const panel = document.body.appendChild(document.createElement('div'))
    panel.style.overflowY = 'auto'
    const host = panel.appendChild(document.createElement('li'))
    host.className = 'page-card'
    const root = createRoot(host)
    // Drawn once, and never again by anything above it
    const value = { mode: 'on', index, files } as const
    const draw = (mode: 'visible' | 'hidden') =>
      act(async () =>
        root.render(createElement(StillsContext.Provider, { value }, createElement(Kept, { mode }, createElement(StillPicture, { artifactId: 'p1' })))),
      )
    await draw('visible')
    return {
      /** Hides the grid the card is in, and shows it again. */
      hide: (hidden: boolean) => draw(hidden ? 'hidden' : 'visible'),
      canvas: () => host.querySelector('canvas'),
      waiting: () => host.querySelector('.card-still-wait') !== null,
      /** The backend says of another picture of the page, as when a newer one was drawn. */
      show: (file: string) =>
        act(async () =>
          root.render(
            createElement(
              StillsContext.Provider,
              { value: { mode: 'on', index: pictures(file), files } },
              createElement(Kept, { mode: 'visible' }, createElement(StillPicture, { artifactId: 'p1' })),
            ),
          ),
        ),
      host,
      panel,
      done: () => {
        act(() => root.unmount())
        panel.remove()
      },
    }
  }
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  test('asks for its file only once it is near the screen, and is drawn when the file comes, with nothing above it drawn again', async () => {
    setUp()
    let answer: () => void = () => {}
    const asked: string[][] = []
    const c = await card(
      (ids) =>
        new Promise((resolve) => {
          asked.push(ids)
          answer = () => resolve(ids.map((file) => ({ file, bytes: new ArrayBuffer(4) })))
        }),
    )
    await settle()
    expect(asked).toEqual([])
    // The card as a whole is watched, against the panel it scrolls in, a screen ahead above and below
    expect(seen.map((s) => [s.el === c.host, s.options?.root === c.panel, s.options?.rootMargin])).toEqual([[true, true, '100% 0px']])
    // Until its picture is drawn, it shows the shape of a page over its cover
    expect(c.waiting()).toBe(true)
    await inView(true)
    await settle()
    expect(asked).toEqual([['f1']])
    await act(async () => answer())
    await settle()
    await frame()
    await settle()
    await act(async () => decoded.shift()?.resolve())
    await settle()
    expect([c.canvas()?.hasAttribute('data-drawn'), drawnOn, c.waiting()]).toEqual([true, 1, false])
    c.done()
  })

  test('one that leaves the screen while its picture is being decoded is not drawn on, and gives back what it was drawn on', async () => {
    setUp()
    const c = await card(async (ids) => ids.map((file) => ({ file, bytes: new ArrayBuffer(4) })))
    await inView(true)
    await settle()
    await frame()
    await settle()
    expect(decoded).toHaveLength(1)
    await inView(false)
    await act(async () => decoded.shift()?.resolve())
    await settle()
    expect([c.canvas()?.hasAttribute('data-drawn'), drawnOn, c.canvas()?.width]).toEqual([false, 0, 0])
    c.done()
  })

  test('stays drawn while the grid is hidden, as Pages is under a page, and is not drawn again as the grid is back', async () => {
    setUp()
    const c = await card(async (ids) => ids.map((file) => ({ file, bytes: new ArrayBuffer(4) })))
    await inView(true)
    await settle()
    await frame()
    await settle()
    await act(async () => decoded.shift()?.resolve())
    await settle()
    const now = () => [c.canvas()?.hasAttribute('data-drawn'), c.canvas()?.width, c.waiting(), drawnOn, asked.length]
    expect(now()).toEqual([true, 320, false, 1, 1])
    await c.hide(true)
    await c.hide(false)
    expect(now()).toEqual([true, 320, false, 1, 1])
    await frame()
    await settle()
    expect(now()).toEqual([true, 320, false, 1, 1])
    // The browser says that it has gone from the screen meanwhile: only then is it given back
    await inView(false)
    expect(now().slice(0, 2)).toEqual([false, 0])
    c.done()
  })

  test('keeps the picture drawn until a newer one of its page is drawn, with no shape of a page between', async () => {
    setUp()
    let answer: () => void = () => {}
    const c = await card(
      (ids) =>
        new Promise((resolve) => {
          answer = () => resolve(ids.map((file) => ({ file, bytes: new ArrayBuffer(4) })))
        }),
    )
    const drawIt = async () => {
      await act(async () => answer())
      await settle()
      await frame()
      await settle()
      await act(async () => decoded.shift()?.resolve())
      await settle()
    }
    await inView(true)
    await settle()
    await drawIt()
    expect([c.canvas()?.hasAttribute('data-drawn'), c.canvas()?.width, drawnOn, c.waiting()]).toEqual([true, 320, 1, false])
    // A newer picture: while its file comes and is decoded, the one before stays as it was drawn
    await c.show('f2')
    await settle()
    expect([c.canvas()?.hasAttribute('data-drawn'), c.canvas()?.width, drawnOn, c.waiting()]).toEqual([true, 320, 1, false])
    await drawIt()
    expect([c.canvas()?.hasAttribute('data-drawn'), drawnOn, c.waiting()]).toEqual([true, 2, false])
    // Off the screen it gives back what it was drawn on all the same
    await inView(false)
    expect([c.canvas()?.hasAttribute('data-drawn'), c.canvas()?.width]).toEqual([false, 0])
    c.done()
  })

  test('is decoded to as many points as the card has on the screen, never more than the picture, and drawn again when that changes', async () => {
    setUp()
    const c = await card(async (ids) => ids.map((file) => ({ file, bytes: new ArrayBuffer(4) })))
    const drawAgain = async () => {
      await frame()
      await settle()
      await act(async () => decoded.shift()?.resolve())
      await settle()
    }
    await inView(true)
    await settle()
    await drawAgain()
    expect([asked.at(-1), c.canvas()?.width, c.canvas()?.height]).toEqual([[320, 200], 320, 200])
    // The window made larger: drawn again at its new size, and the picture shown meanwhile is the one before
    cardWidth = 380
    for (const hear of resized) hear()
    await drawAgain()
    expect([asked.at(-1), c.canvas()?.width, drawnOn]).toEqual([[380, 238], 380, 2])
    // Moved to a screen three times as dense: as many points as the picture has, and no more
    vi.stubGlobal('devicePixelRatio', 3)
    for (const hear of resized) hear()
    await drawAgain()
    expect([asked.at(-1), c.canvas()?.width, c.canvas()?.height]).toEqual([[800, 500], 800, 500])
    c.done()
  })

  test('of a page the machine cannot draw is asked for here, with an older one still shown: once this tab is not writing to It, and never waited for without end', async () => {
    setUp()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const line = { isWebSocketConnected: true, inflightMutations: 1 }
    const asked: [string, number][] = []
    const convex = {
      connectionState: () => line,
      // Each is left to this screen, at one version and state
      watchQuery: () => ({ onUpdate: () => () => {}, localQueryResult: () => '1:0', journal: () => undefined }),
      // And none is ever answered
      action: (_: unknown, { artifactId }: { artifactId: string }) => {
        asked.push([artifactId, line.inflightMutations])
        return new Promise(() => {})
      },
    }
    const older = new Map([['p1', [{ artifactId: 'p1', scheme: 'dark', file: 'f1', type: 'image/webp', current: false }]]]) as never
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
    await act(async () =>
      root.render(
        createElement(
          ConvexProvider,
          { client: convex as never },
          createElement(
            StillsContext.Provider,
            { value: { mode: 'on', index: older, files: new StillFiles(async () => [], 8), grid: true } },
            createElement(StillPicture, { artifactId: 'p1' }),
            createElement(StillPicture, { artifactId: 'p2' }),
          ),
        ),
      ),
    )
    expect(host.querySelectorAll('canvas')).toHaveLength(1)
    await inView(true)
    await later(10_000)
    expect(asked).toEqual([])
    line.inflightMutations = 0
    await later(300)
    expect(asked).toEqual([['p1', 0]])
    // The one that is not answered is left for later, and the next has its turn
    await later(35_000)
    expect(asked).toEqual([
      ['p1', 0],
      ['p2', 0],
    ])
    await act(async () => root.unmount())
    host.remove()
    vi.useRealTimers()
  })
})

describe('which picture a card shows', () => {
  const k = (scheme: 'light' | 'dark', file: string, current?: boolean) =>
    ({ artifactId: 'p1', scheme, file, type: 'image/webp', ...(current === undefined ? {} : { current }) }) as never

  test('one of the page as it is now before one in the screen’s scheme, and one of the page as it was only where there is none of it now', () => {
    expect(pick([k('dark', 'was', false), k('light', 'now', true)], 'dark')).toMatchObject({ file: 'now' })
    expect(pick([k('light', 'now', true), k('dark', 'now-too', true)], 'dark')).toMatchObject({ file: 'now-too' })
    expect(pick([k('light', 'was', false), k('dark', 'was-too', false)], 'dark')).toMatchObject({ file: 'was-too' })
    // A backend that gives only pictures of pages as they are now says nothing of it
    expect(pick([k('light', 'now')], 'dark')).toMatchObject({ file: 'now' })
    expect(pick(undefined, 'dark')).toBeUndefined()
  })

  test('only a picture of the page as it is now, in the screen’s scheme, keeps the screen from drawing one', () => {
    expect(drawnNow([k('dark', 'was', false)], 'dark')).toBe(false)
    expect(drawnNow([k('light', 'now', true)], 'dark')).toBe(false)
    expect(drawnNow([k('dark', 'now', true)], 'dark')).toBe(true)
    expect(drawnNow([k('dark', 'now')], 'dark')).toBe(true)
  })
})
