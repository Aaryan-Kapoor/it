// A card shows the picture of its own page and of no other, and none of a page that was deleted or
// erased, whatever comes in between: answers that come in another order than they were asked for, a
// card that goes over to another page, a line that is away, a picture drawn too late, a slug that is
// used again, another person, a screen. The cards, the lists and what asks for the pictures are the
// site's own, and what answers them are the backend's own functions, over an in-memory copy of it.
// Between the two is a line that the tests hold up. Each picture has the id of its page in its bytes,
// so that what a card shows is told by what was drawn on it, and every card is looked at after every step.
import { TAKES } from '@it/protocol'
import { ConvexProvider } from 'convex/react'
import { type FunctionReference, getFunctionName } from 'convex/server'
import { convexTest } from 'convex-test'
import { act, createElement, type FunctionComponent, type ReactNode, useContext } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import schema from '../../convex/schema'

/** The machine's own timer, as it is before a test holds the clock. */
const realTimeout = setTimeout
vi.mock('./session', () => ({ useSession: () => ({ service: undefined, user: 'owner' }) }))
vi.mock('./mount', () => ({ Mount: () => null }))
const { learnTakes } = await import('./lib')
const { usePageList } = await import('./lately')
const { PagesGrid } = await import('./grid')
const { Grid } = await import('./pages')
const { StillsContext, StillsProvider } = await import('./stills')
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const modules = import.meta.glob(['../../convex/**/*.ts', '!../../convex/**/*.test.ts'])
const SITE = 'https://backend.test'
process.env.CONVEX_SITE_URL = SITE
process.env.IT_PORT = '39000'
type T = ReturnType<typeof convexTest>
type Caller = ReturnType<T['withIdentity']>
type Page = Id<'artifacts'>

// ---------- pictures that say whose they are ----------

/** The first bytes of a PNG, and then the page it is of and its version. */
const pictureOf = (page: string, version: number) =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new TextEncoder().encode(`${page}@${version}`)]).buffer
/** Its own way of having its width set, which a test stands in front of. */
const width = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width')!
/** What was drawn on each canvas last, which goes as its size is set. */
const drawnOn = new WeakMap<HTMLCanvasElement, string>()
const said = async (picture: Blob): Promise<string> =>
  new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new TextDecoder().decode(new Uint8Array(reader.result as ArrayBuffer).slice(8)))
    reader.readAsArrayBuffer(picture)
  })

// ---------- the backend, with one person and whoever else a test has ----------

let t: T
const begun: T[] = []
/** A person with a browser paired as theirs and a machine, or another browser of the same person's. */
async function browserOf(who: string, role: 'owner' | 'screen' = 'owner', key = `${who}-${role}-display-key-0001`) {
  const { user, session } = await t.run(async (ctx) => {
    const there = (await ctx.db.query('users').collect()).find((u) => u.subject === who)
    const user = there?._id ?? (await ctx.db.insert('users', { subject: who, createdAt: Date.now() }))
    const now = Date.now()
    const session = await ctx.db.insert('sessions', { userId: user, secretHash: `none-${key}`, role, createdAt: now, lastSeenAt: now, cookieAt: now })
    return { user, session }
  })
  const as = t.withIdentity({ issuer: SITE, subject: user, kind: 'browser', sid: session, role })
  await as.mutation(api.displays.register, { key, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/144.0.0.0 Safari/537.36' })
  return { as, user, key }
}
async function machineOf(who: string): Promise<Id<'machines'>> {
  const made = await t.mutation(internal.bridge.enroll, { subject: who, name: `${who}'s`, publicKey: { kty: 'EC', crv: 'P-256', x: who, y: 'y' } })
  if ('error' in made) throw new Error(made.error)
  return made.machineId as Id<'machines'>
}
let clock = 0
/** A page of a conversation on that machine, as publishing leaves it, opened after every page before it. */
const pageOf = (user: Id<'users'>, machineId: Id<'machines'>, slug: string, conversation = `c-${slug}`): Promise<Page> =>
  t.run((ctx) => {
    const at = Date.now() + ++clock
    const page = { userId: user, slug, title: `Title of ${slug}`, currentVersion: 1, lastVersion: 1, bytes: 10, createdAt: at, updatedAt: at, openedAt: at }
    return ctx.db.insert('artifacts', { ...page, machineId, session: { harness: 'claude-code', id: conversation }, agent: 'claude-code' })
  })
/** The machine draws the page as it is now, or as it was at a version, and hands the picture over. */
const draws = async (page: Page, version?: number) => {
  const now = version ?? (await t.run((ctx) => ctx.db.get(page)))?.currentVersion ?? 1
  const revision = await t.run(async (ctx) => (await ctx.db.query('revisions').collect()).find((r) => r.artifactId === page)?.revision ?? 0)
  return t.mutation(internal.pictures._keepOffline, { artifactId: page, version: now, revision, scheme: 'dark', both: true, bytes: pictureOf(page, now) })
}
/** Whatever a function left to be done later, a step at a time, to its end. */
const settled = async () => {
  for (let i = 0; i < 30; i++) {
    await vi.advanceTimersByTimeAsync(1)
    await t.finishInProgressScheduledFunctions()
  }
}
const inStore = () =>
  t.run(async (ctx) => ({ pictures: (await ctx.db.query('pictures').collect()).length, files: (await ctx.db.query('pictureFiles').collect()).length }))

// ---------- the line between the site and the backend ----------

/**
 * What the site has in the place of its connection: a question it goes on hearing of is answered
 * anew after every step, all of them of the same moment, as the backend's client has it; one asked
 * once is answered as things stood when it was asked, and the answer may be held up. While the line
 * is away nothing is told, and what is asked waits.
 */
function lineOf(as: Caller) {
  interface Asked {
    fn: FunctionReference<'query'>
    args: any
    hears: Set<() => void>
    answer?: { said: unknown } | { failed: unknown }
  }
  const watched = new Map<string, Asked>()
  let away = false
  let held: ((name: string) => boolean) | null = null
  const waiting: { name: string; go: () => void }[] = []
  const back: (() => void)[] = []
  let asking = 0
  const ask = async (a: Pick<Asked, 'fn' | 'args'>) => {
    asking += 1
    try {
      return { said: (await as.query(a.fn as never, a.args as never)) as unknown }
    } catch (failed) {
      return { failed }
    } finally {
      asking -= 1
    }
  }
  const tellAll = async () => {
    const all = [...watched.values()]
    const answers = await Promise.all(all.map(ask))
    if (away) return
    all.forEach((a, i) => {
      a.answer = answers[i] as Asked['answer']
    })
    for (const a of all) for (const hear of [...a.hears]) hear()
  }
  const once = async (fn: FunctionReference<'query'>, args: unknown) => {
    if (away) await new Promise<void>((go) => back.push(go))
    const answer = await ask({ fn, args })
    const name = getFunctionName(fn)
    if (held?.(name)) await new Promise<void>((go) => waiting.push({ name, go }))
    if ('failed' in answer) throw answer.failed
    return answer.said
  }
  const client = {
    watchQuery: (fn: FunctionReference<'query'>, args: unknown) => {
      const name = `${getFunctionName(fn)} ${JSON.stringify(args)}`
      return {
        onUpdate: (hear: () => void) => {
          const a = watched.get(name) ?? { fn, args, hears: new Set() }
          watched.set(name, a)
          a.hears.add(hear)
          if (!a.answer)
            void ask(a).then(async (answer) => {
              if (held?.(getFunctionName(fn))) await new Promise<void>((go) => waiting.push({ name, go }))
              if (away || a.answer) return
              a.answer = answer as Asked['answer']
              for (const h of [...a.hears]) h()
            })
          return () => void (a.hears.delete(hear) && a.hears.size === 0 && watched.get(name) === a && watched.delete(name))
        },
        localQueryResult: () => {
          const answer = watched.get(name)?.answer
          if (answer && 'failed' in answer) throw answer.failed
          return answer?.said
        },
        journal: () => undefined,
      }
    },
    query: once,
    mutation: (fn: any, args: any) => as.mutation(fn, args),
    action: async () => null,
    connectionState: () => ({ isWebSocketConnected: !away, inflightMutations: 0, hasInflightRequests: false, connectionRetries: 0 }),
    subscribeToConnectionState: () => () => {},
  }
  return {
    client: client as never,
    tellAll,
    busy: () => asking > 0,
    /** Holds back the first answer to whatever is asked by this name from now on. */
    hold: (name: string | null) => {
      held = name === null ? null : (n) => n === name
    },
    waits: () => waiting.length,
    /** Hands over an answer that was held back: the first, or the last. */
    hand: (which: 'first' | 'last' = 'first') => (which === 'first' ? waiting.shift() : waiting.pop())?.go(),
    goes: () => {
      away = true
    },
    comes: async () => {
      away = false
      for (const go of back.splice(0)) go()
      await tellAll()
    },
    asks: (name: string) => [...watched.values()].filter((a) => getFunctionName(a.fn) === name),
  }
}
type Line = ReturnType<typeof lineOf>
/** What holds the pictures of one pairing, around what is shown to it. */
const Site = StillsProvider as FunctionComponent<{ children?: ReactNode }>

// ---------- the site ----------

let watchers: { hear: (entries: unknown[]) => void; els: Set<Element> }[] = []
/** Which cards the browser says are near the screen. */
let near: (card: Element) => boolean = () => true
let listed: { id: string; slug: string }[] = []
let faces: { key: string; face: { slug: string } | null }[] = []
/** What the cards go by, with the files that are held. */
let holds: any
/** What the site has under its bar, as `Shell` has it (app.tsx): the lists it is told, and the grid of an owner or of a screen. */
function Under({ owner, query }: { owner: boolean; query: string }) {
  const pages = usePageList()
  listed = (pages ?? []) as never
  holds = useContext(StillsContext)
  return owner
    ? createElement(PagesGrid, { pages, query, onQuery: () => {} })
    : createElement(Grid, { pages, workspaces: undefined, owner: false, query, onQuery: () => {} })
}
const faults: string[] = []
let host: HTMLElement
let root: Root
let line: Line
/** The page a card is of, by the list the site has: a workspace's card is of the page it shows. */
const pageOfCard = (card: Element): string | undefined => {
  const href = decodeURIComponent(card.querySelector('.card-preview')?.getAttribute('href') ?? '')
  const slug = href.startsWith('/w/') ? faces.find((w) => href === `/w/${w.key}`)?.face?.slug : href.slice('/p/'.length)
  return listed.find((p) => p.slug === slug)?.id
}
const cards = () => [...host.querySelectorAll('.page-card')]
const shownBy = (card: Element): string | undefined => {
  const canvas = card.querySelector<HTMLCanvasElement>('canvas.card-still')
  return canvas ? drawnOn.get(canvas) : undefined
}
/** What each card shows, by its address: the page and the version its picture says, or nothing. */
const shown = () => Object.fromEntries(cards().map((c) => [c.querySelector('.card-preview')?.getAttribute('href'), shownBy(c)]))
/** Every card there is has its own page's picture, or none. */
const look = (after: string) => {
  faces = (line.asks('workspaces:list')[0]?.answer as { said?: typeof faces } | undefined)?.said ?? []
  for (const card of cards()) {
    const shows = shownBy(card)
    const own = pageOfCard(card)
    if (shows !== undefined && !shows.startsWith(`${own}@`)) faults.push(`after ${after}: the card of ${own} shows ${shows}`)
  }
}
/** Lets everything that waits for nothing but its turn come to it, and looks at every card at each step of the way. */
const comeToRest = async (after: string, turns = 8) => {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60)
      // A function that is run for the first time is read from the disk, which takes real time
      do await new Promise((go) => realTimeout(go, 0))
      while (line.busy())
    })
    look(after)
  }
}
/** Something is done to what is stored, and the site is told. */
const step = async (what: string, does: () => Promise<unknown>) => {
  await does()
  await act(async () => line.tellAll())
  look(what)
  await comeToRest(what)
}
/** The browser says anew which cards are near. */
const scrolled = async (to: (card: Element) => boolean, what = 'a scroll') => {
  near = to
  await act(async () => {
    for (const w of watchers) {
      const entries = [...w.els].map((el) => ({ target: el, isIntersecting: near(el), rootBounds: null, boundingClientRect: { top: 0, bottom: 10 } }))
      if (entries.length) w.hear(entries)
    }
  })
  await comeToRest(what)
}
async function open(browser: { as: Caller; key: string }, { owner = true, query = '', ofCards = true } = {}) {
  localStorage.setItem('it.display', browser.key)
  learnTakes([TAKES.stills, TAKES.stillsOlder, TAKES.picturesOfPage, TAKES.workspaces, ...(ofCards ? [TAKES.picturesOfCards] : [])])
  line = lineOf(browser.as)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  const draw = (typed: string) =>
    act(async () =>
      root.render(createElement(ConvexProvider, { client: line.client }, createElement(Site, null, createElement(Under, { owner, query: typed })))),
    )
  await draw(query)
  await comeToRest('opening')
  return {
    search: async (typed: string) => {
      await draw(typed)
      await comeToRest(`a search for ${typed}`)
    },
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-18T12:00:00Z'))
  localStorage.clear()
  t = convexTest(schema, modules)
  begun.push(t)
  faults.length = 0
  watchers = []
  near = () => true
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ok: true, removed: 1, more: false })))
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private me: (typeof watchers)[number]
      constructor(hear: (entries: unknown[]) => void) {
        this.me = { hear, els: new Set() }
        watchers.push(this.me)
      }
      observe(el: Element) {
        this.me.els.add(el)
        queueMicrotask(() => {
          if (this.me.els.has(el)) this.me.hear([{ target: el, isIntersecting: near(el), rootBounds: null, boundingClientRect: { top: 0, bottom: 10 } }])
        })
      }
      unobserve(el: Element) {
        this.me.els.delete(el)
      }
      disconnect() {
        this.me.els.clear()
        watchers = watchers.filter((w) => w !== this.me)
      }
    },
  )
  vi.stubGlobal('createImageBitmap', async (picture: Blob) => ({ says: await said(picture), close() {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width: 320, height: 200 }) as DOMRect)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return { drawImage: (picture: { says: string }) => void drawnOn.set(this, picture.says) } as never
  })
  // Setting its size clears a canvas, also to the size it has
  vi.spyOn(HTMLCanvasElement.prototype, 'width', 'set').mockImplementation(function (this: HTMLCanvasElement, to: number) {
    drawnOn.delete(this)
    width.set!.call(this, to)
  })
})
afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  for (const one of begun.splice(0)) await one.finishInProgressScheduledFunctions().catch(() => {})
  learnTakes([])
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** A workspace of the person's, whose conversation has the pages given: it shows the last of them. */
async function workspaceOf(user: Id<'users'>, machineId: Id<'machines'>, key: string, face: Page) {
  const page = await t.run((ctx) => ctx.db.get(face))
  const at = Date.now()
  return t.run(async (ctx) => {
    const record = await ctx.db.insert('artifacts', {
      userId: user,
      slug: `.${key}`,
      title: key,
      lastVersion: 0,
      bytes: 0,
      createdAt: at,
      updatedAt: at,
      machineId,
    })
    const ws = await ctx.db.insert('workspaces', {
      ...{ userId: user, key, machineId, harness: 'claude-code', conversation: page!.session!.id, folder: '~/code', title: `Work ${key}` },
      ...{ page: record, clientId: `start-${key}`, face, boundAt: at, createdAt: at, updatedAt: at },
    })
    await ctx.db.patch(record, { workspace: ws })
    return ws
  })
}
const versionOf = (userId: Id<'users'>, artifactId: Page, n: number) => ({ userId, artifactId, n, files: [], bytes: 10, createdAt: Date.now() })
/** The page as one that was just published anew is, with the version before it still kept. */
const publishedAnew = (page: Page) =>
  t.run(async (ctx) => {
    const { userId, currentVersion = 0 } = (await ctx.db.get(page))!
    await ctx.db.insert('versions', { ...versionOf(userId, page, currentVersion), status: 'retired' })
    await ctx.db.insert('versions', { ...versionOf(userId, page, currentVersion + 1), status: 'live' })
    await ctx.db.patch(page, { currentVersion: currentVersion + 1, lastVersion: currentVersion + 1, updatedAt: Date.now() + ++clock })
  })
const drawnAnew = async (page: Page) => {
  await publishedAnew(page)
  await draws(page)
}
const FILES = 'pictures:files'
/** The files that the site holds or has asked for, by the page each is of. */
const heldOf = async (page: string) => {
  const files = await t.run((ctx) => ctx.db.query('pictureFiles').collect())
  return files.filter((f) => new TextDecoder().decode(new Uint8Array(f.bytes).slice(8)).startsWith(`${page}@`)).map((f) => f._id as string)
}
async function household() {
  const me = await browserOf('owner')
  const machine = await machineOf('owner')
  const page = (slug: string, conversation?: string) => pageOf(me.user, machine, slug, conversation)
  const remove = (artifactId: Page) => me.as.mutation(api.artifacts.remove, { artifactId })
  return { ...me, machine, page, remove }
}

describe('a card shows the picture of its own page and no other', () => {
  afterEach(() => expect(faults).toEqual([]))

  test('whatever order the answers have in them, and whichever comes first', async () => {
    const me = await household()
    const pages: Page[] = []
    for (let n = 0; n < 12; n++) pages.push(await me.page(`p${n}`))
    for (const p of pages) await draws(p)
    // What is asked at once is answered from the last to the first
    const files = me.as.query
    me.as.query = (async (fn: never, args: never) => {
      const said = await files(fn, args)
      return ['pictures:files', 'pictures:ofCards'].includes(getFunctionName(fn)) ? [...(said as unknown[])].reverse() : said
    }) as typeof files
    await open(me)
    expect(shown()).toEqual(Object.fromEntries(pages.map((p, n) => [`/p/p${n}`, `${p}@1`])))
  })

  test('as a workspace goes over to another page of its agent’s while the picture of that is on its way, and back', async () => {
    const me = await household()
    const [first, second] = [await me.page('first', 'talk'), await me.page('second', 'talk')]
    await draws(first)
    await draws(second)
    const ws = await workspaceOf(me.user, me.machine, 'wone', first)
    // Only the workspace's card is near the screen, so that the site has no other page's picture yet
    near = (card) => card.querySelector('.card-preview')?.getAttribute('href') === '/w/wone'
    await open(me)
    expect(shown()['/w/wone']).toBe(`${first}@1`)
    const shows = (face: Page) => step(`showing ${face}`, () => t.run((ctx) => ctx.db.patch(ws, { face })))
    line.hold(FILES)
    await shows(second)
    expect(shown()['/w/wone']).toBeUndefined()
    await shows(first)
    await shows(second)
    line.hold(null)
    while (line.waits()) await step('an answer', async () => line.hand('last'))
    expect(shown()['/w/wone']).toBe(`${second}@1`)
  })

  test('as pages are published, sorted, searched and put away, and cards leave the screen and come back, in any order and with answers held up', async () => {
    for (let seed = 1; seed <= 4; seed++) {
      let n = seed * 7919
      const dice = (of: number) => {
        n = (n * 16807) % 2147483647
        return n % of
      }
      t = convexTest(schema, modules)
      begun.push(t)
      const me = await household()
      let live: { id: Page; slug: string }[] = []
      let made = 0
      const make = async () => {
        const slug = `s${made++}`
        const id = await me.page(slug, `talk ${dice(3)}`)
        live.push({ id, slug })
        if (dice(4)) await draws(id)
      }
      for (let i = 0; i < 8; i++) await make()
      const spaces = [await workspaceOf(me.user, me.machine, 'wone', live[0]!.id), await workspaceOf(me.user, me.machine, 'wtwo', live[1]!.id)]
      // Every other time from a service that tells of the pictures of every page at once, as an earlier It's
      const site = await open(me, { ofCards: seed % 2 === 1 })
      const any = () => live[dice(live.length)]!
      for (let i = 0; i < 45; i++) {
        line.hold(dice(2) ? FILES : null)
        const what = dice(10)
        if (what === 0) await step('a new page', make)
        else if (what === 1 && live.length > 3) {
          const gone = any()
          live = live.filter((p) => p !== gone)
          await step(`deleting ${gone.id}`, () => me.remove(gone.id))
          for (const card of cards()) if (shownBy(card)?.startsWith(`${gone.id}@`)) faults.push(`${gone.id} is shown though it was deleted`)
        } else if (what === 2) await step('a drawing', () => draws(any().id))
        else if (what === 3) await step('a new version', () => publishedAnew(any().id))
        else if (what === 4) await site.search(['', 's1', 's', 'none such'][dice(4)]!)
        else if (what === 5) {
          const odd = dice(3)
          await scrolled((card) => cards().indexOf(card) % 3 !== odd)
        } else if (what === 6) {
          const face = any().id
          await step(`a workspace shows ${face}`, () =>
            t.run(async (ctx) => ctx.db.patch(spaces[dice(2)]!, { face, conversation: (await ctx.db.get(face))!.session!.id })),
          )
        } else if (what === 9) {
          const key = ['wone', 'wtwo'][dice(2)]!
          await step(`putting ${key} away, or bringing it back`, () => me.as.mutation(dice(2) ? api.workspaces.archive : api.workspaces.unarchive, { key }))
        } else if (what === 7) await step('a page used', () => t.run((ctx) => ctx.db.patch(any().id, { updatedAt: Date.now() + ++clock })))
        else while (line.waits()) await step('an answer', async () => line.hand(dice(2) ? 'first' : 'last'))
      }
      // At rest every card near the screen has the newest picture there is of its page
      line.hold(null)
      await site.search('')
      await scrolled(() => true)
      while (line.waits()) await step('an answer', async () => line.hand())
      await comeToRest('all of it', 12)
      const kept = await t.run((ctx) => ctx.db.query('pictures').collect())
      const owed = cards()
        .map((card) => ({ own: pageOfCard(card), shows: shownBy(card) }))
        .filter(
          ({ own, shows }) => shows !== (kept.some((k) => k.artifactId === own) ? `${own}@${kept.find((k) => k.artifactId === own)!.version}` : undefined),
        )
      expect(owed).toEqual([])
      await act(async () => root.unmount())
      host.remove()
    }
  }, 120_000)

  test('where a slug is used again: the new page has none until one of its own is drawn, and one of the old that comes late is nobody’s', async () => {
    const me = await household()
    const old = await me.page('plan')
    await draws(old)
    await open(me)
    const file = (await heldOf(old))[0]!
    expect(shown()).toEqual({ '/p/plan': `${old}@1` })
    let anew: Page
    await step('deleting it and publishing under its slug', async () => {
      await me.remove(old)
      anew = await me.page('plan')
    })
    expect(shown()).toEqual({ '/p/plan': undefined })
    // It was being drawn as it went, and is asked for by what the site had of it
    expect(await draws(old, 1)).toEqual({ kept: false })
    expect(await me.as.query(api.pictures.files, { displayKey: me.key, files: [file as Id<'pictureFiles'>] })).toEqual([])
    await step('drawing the new one', () => draws(anew))
    expect(shown()).toEqual({ '/p/plan': `${anew!}@1` })
  })

  test('and none of a version that was taken back, also as it comes back to the screen with what it was told before', async () => {
    const me = await household()
    const page = await me.page('plan')
    await publishedAnew(page)
    await draws(page)
    await open(me)
    expect(shown()).toEqual({ '/p/plan': `${page}@2` })
    await scrolled(() => false)
    await step('going back to the version before', () => me.as.mutation(api.artifacts.rollback, { slug: 'plan', version: 1 }))
    // One of the version taken back was being drawn as that was done
    expect((await draws(page, 2)).kept).toBe(false)
    // Back near the screen, with the answer to its question still on its way
    line.hold('pictures:ofCards')
    await scrolled(() => true)
    expect([line.waits(), shown()]).toEqual([1, { '/p/plan': undefined }])
    line.hold(null)
    await step('the answer', async () => line.hand())
    expect(shown()).toEqual({ '/p/plan': undefined })
    await step('drawing it as it is', () => draws(page))
    expect(shown()).toEqual({ '/p/plan': `${page}@1` })
  })

  test('nor of one that was taken back with a newer one published after it, while its card was far from the screen', async () => {
    const me = await household()
    const page = await me.page('plan')
    await publishedAnew(page)
    await draws(page)
    await open(me)
    expect(shown()).toEqual({ '/p/plan': `${page}@2` })
    await scrolled(() => false)
    await step('taken back', () => me.as.mutation(api.artifacts.rollback, { slug: 'plan', version: 1 }))
    // By hand, as a number that was given out is never given again
    await step('published anew', () =>
      t.run(async (ctx) => {
        const { userId } = (await ctx.db.get(page))!
        await ctx.db.insert('versions', { ...versionOf(userId, page, 3), status: 'live' })
        await ctx.db.patch(page, { currentVersion: 3, lastVersion: 3, updatedAt: Date.now() + 99 })
      }),
    )
    line.hold('pictures:ofCards')
    await scrolled(() => true)
    const back = shown()
    line.hold(null)
    await step('the answer', async () => line.hand())
    expect([back, shown()]).toEqual([{ '/p/plan': undefined }, { '/p/plan': undefined }])
  })
})

describe('no card shows a page that was deleted or erased', () => {
  afterEach(() => expect(faults).toEqual([]))

  test('nor the card of the workspace that showed it, which goes over to the page before it, whose picture is on its way or never comes', async () => {
    const me = await household()
    const [first, second] = [await me.page('first', 'talk'), await me.page('second', 'talk')]
    await draws(first)
    await draws(second)
    await workspaceOf(me.user, me.machine, 'wone', second)
    await open(me)
    expect(shown()['/w/wone']).toBe(`${second}@1`)
    line.hold(FILES)
    await scrolled(() => false)
    await scrolled(() => true)
    await step('deleting the page it shows', () => me.remove(second))
    expect(Object.values(shown()).filter((s) => String(s).startsWith(second))).toEqual([])
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)))
    expect(Object.values(shown()).filter((s) => String(s).startsWith(second))).toEqual([])
  })

  test('where its picture is on its way as it is deleted, and the site keeps no such picture', async () => {
    const me = await household()
    const [plan, other] = [await me.page('plan'), await me.page('other')]
    await draws(plan)
    await draws(other)
    const files = await heldOf(plan)
    // Both cards are far, then come near together, and the answer for both is on its way
    near = () => false
    await open(me)
    line.hold(FILES)
    await scrolled(() => true)
    expect(line.waits()).toBe(1)
    await step('deleting it', () => me.remove(plan))
    line.hold(null)
    await step('the answer', async () => line.hand())
    expect(shown()).toEqual({ '/p/other': `${other}@1` })
    expect(files.map((f) => holds.files.get(f))).toEqual([undefined])
  })

  test('where its card was far from the screen, or a page was open over the grid, as it was deleted', async () => {
    const me = await household()
    const [plan, other] = [await me.page('plan'), await me.page('other')]
    await draws(plan)
    await draws(other)
    await open(me)
    const [file] = await heldOf(plan)
    expect(holds.files.get(file)).toBeDefined()
    await scrolled(() => false)
    await step('deleting it', () => me.remove(plan))
    expect(holds.files.get(file)).toBeUndefined()
    await scrolled(() => true)
    expect(shown()).toEqual({ '/p/other': `${other}@1` })
  })

  test('where the line is away as it is deleted: once it is back the card goes, and nothing asks for its picture or is given it', async () => {
    const me = await household()
    const [plan, other] = [await me.page('plan'), await me.page('other')]
    await draws(plan)
    await draws(other)
    await open(me)
    const [file] = await heldOf(plan)
    line.goes()
    await step('deleting it', () => me.remove(plan))
    // It says so to nobody yet: the site shows what it was told last. The picture is taken off the card and asked for anew
    await scrolled(() => false)
    holds.files.clear()
    await scrolled(() => true)
    expect(Object.keys(shown()).sort()).toEqual(['/p/other', '/p/plan'])
    expect(shown()['/p/plan']).toBeUndefined()
    await act(async () => line.comes())
    await comeToRest('the line being back')
    expect(shown()).toEqual({ '/p/other': `${other}@1` })
    expect(holds.files.get(file)).toBeUndefined()
  })

  test('where it is deleted while it is drawn, by the machine or by a browser: what comes of that is not kept', async () => {
    const me = await household()
    const plan = await me.page('plan')
    const mount = await me.as.action(api.mounts.openPage, { artifactId: plan, displayKey: me.key }).catch(() => null)
    await open(me)
    await step('deleting it', () => me.remove(plan))
    const picture = { version: 1, revision: 0, scheme: 'dark' as const, bytes: pictureOf(plan, 1) }
    // Before what hung off the page has been cleared away, and after
    for (const when of ['at once', 'later']) {
      expect([when, await t.mutation(internal.pictures._keepOffline, { artifactId: plan, both: true, ...picture })]).toEqual([when, { kept: false }])
      await expect(me.as.mutation(api.pictures.keepGrid, { displayKey: me.key, artifactId: plan, ...picture })).rejects.toThrow()
      if (mount) await expect(me.as.mutation(api.pictures.keep, { mountId: mount.mountId, ...picture })).rejects.toThrow()
      await settled()
    }
    expect(await inStore()).toEqual({ pictures: 0, files: 0 })
    await step('all of that', async () => {})
    expect(shown()).toEqual({})
  })

  test('and its picture goes in the same step as the page, for whoever asks by the file they were told of', async () => {
    const me = await household()
    const plan = await me.page('plan')
    await draws(plan)
    const files = (await heldOf(plan)) as Id<'pictureFiles'>[]
    const ask = () => me.as.query(api.pictures.files, { displayKey: me.key, files })
    expect(await ask()).toHaveLength(1)
    await me.remove(plan)
    expect(await ask()).toEqual([])
    expect(await inStore()).toEqual({ pictures: 0, files: 0 })
  })

  test('where everything of the person’s is erased: no browser of theirs is given any, and a picture that comes while it goes on is not left behind', async () => {
    const me = await household()
    const tv = await browserOf('owner', 'screen')
    const pages = [await me.page('a'), await me.page('b'), await me.page('c')]
    for (const p of pages) await draws(p)
    await open(me)
    const files = (await t.run((ctx) => ctx.db.query('pictureFiles').collect())).map((f) => f._id)
    expect(files).toHaveLength(3)
    await me.as.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: me.user })
    for (const b of [me, tv]) {
      await expect(b.as.query(api.pictures.files, { displayKey: b.key, files })).rejects.toThrow()
      await expect(b.as.query(api.pictures.ofCards, { artifactIds: pages })).rejects.toThrow()
    }
    // The machine hands over what it was drawing between one step of the erasing and the next
    for (let i = 0; i < 12; i++) {
      for (const p of pages) if (await t.run((ctx) => ctx.db.get(p))) await draws(p)
      await vi.advanceTimersByTimeAsync(0)
      await t.finishInProgressScheduledFunctions()
    }
    await settled()
    expect(await inStore()).toEqual({ pictures: 0, files: 0 })
  })
})

describe('whose pictures a browser is given', () => {
  afterEach(() => expect(faults).toEqual([]))

  test('its own person’s alone, whatever it asks by', async () => {
    const me = await household()
    const plan = await me.page('plan')
    await draws(plan)
    const files = (await heldOf(plan)) as Id<'pictureFiles'>[]
    const other = await browserOf('another')
    await open(other)
    expect(cards()).toEqual([])
    expect(await other.as.query(api.pictures.files, { displayKey: other.key, files })).toEqual([])
    expect(await other.as.query(api.pictures.ofCards, { artifactIds: [plan] })).toEqual([])
    expect(await other.as.query(api.pictures.ofPage, { displayKey: other.key, artifactId: plan })).toEqual([])
    expect(await other.as.query(api.pictures.index, { displayKey: other.key, older: true })).toEqual([])
    // With a page of the same slug, which has a picture of its own
    const theirs = await pageOf(other.user, await machineOf('another'), 'plan')
    await step('drawing theirs', () => draws(theirs))
    expect(shown()).toEqual({ '/p/plan': `${theirs}@1` })
  })

  test('in the same tab, once that is paired for somebody else: nothing of the person before is on a card or held, nor taken as it comes', async () => {
    const me = await household()
    const plan = await me.page('plan')
    await draws(plan)
    const other = await browserOf('another')
    const theirs = await pageOf(other.user, await machineOf('another'), 'plan')
    await open(me)
    const [mine] = await heldOf(plan)
    line.hold(FILES)
    await step('drawing it anew', () => drawnAnew(plan))
    expect([shown(), line.waits()]).toEqual([{ '/p/plan': `${plan}@1` }, 1])
    const before = { line, files: holds.files }
    line = lineOf(other.as)
    localStorage.setItem('it.display', other.key)
    // As the site has it: all of this is made anew for each pairing (app.tsx)
    await act(async () =>
      root.render(
        createElement(ConvexProvider, { client: line.client }, createElement(Site, { key: 'another' }, createElement(Under, { owner: true, query: '' }))),
      ),
    )
    await comeToRest('pairing for somebody else')
    before.line.hold(null)
    await act(async () => before.line.hand())
    await comeToRest('the answer to the one before')
    expect(shown()).toEqual({ '/p/plan': undefined })
    expect([before.files.get(mine), before.files.size, holds.files === before.files]).toEqual([undefined, 0, false])
    await step('drawing theirs', () => draws(theirs))
    expect(shown()).toEqual({ '/p/plan': `${theirs}@1` })
  })

  test('a paired screen has the same cards with the same pictures, loses a deleted one as the owner’s does, and holds none once it is locked, nor takes one that was on its way', async () => {
    const me = await household()
    const [plan, other, third] = [await me.page('plan'), await me.page('other'), await me.page('third')]
    for (const p of [plan, other, third]) await draws(p)
    const tv = await browserOf('owner', 'screen')
    await open(tv, { owner: false })
    expect(shown()).toEqual({ '/p/plan': `${plan}@1`, '/p/other': `${other}@1`, '/p/third': `${third}@1` })
    await step('deleting one', () => me.remove(plan))
    expect(shown()).toEqual({ '/p/other': `${other}@1`, '/p/third': `${third}@1` })
    line.hold(FILES)
    await step('drawing another anew', () => drawnAnew(other))
    expect(line.waits()).toBe(1)
    const display = await t.run(
      async (ctx) => (await ctx.db.query('displays').collect()).find((d) => d.key === tv.key || JSON.stringify(d).includes(tv.key))!._id,
    )
    await step('locking it', () => me.as.action(api.displays.lock, { displayId: display, artifactId: third }))
    line.hold(null)
    await step('the answer', async () => line.hand())
    expect(Object.values(shown()).filter(Boolean)).toEqual([])
    const files = (await t.run((ctx) => ctx.db.query('pictureFiles').collect())).map((f) => f._id)
    expect(files.map((f) => holds.files.get(f)).filter(Boolean)).toEqual([])
    expect(await tv.as.query(api.pictures.files, { displayKey: tv.key, files })).toEqual([])
  })
})
