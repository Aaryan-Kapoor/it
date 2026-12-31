// The page the person has just left, kept out of sight (resting.tsx, mount.tsx), in a stand-in
// browser with a stand-in backend. What it must get right: the frame that is come back to is the
// one that was left, with what changed meanwhile and no showing asked for; while it rests nobody is
// told that the page is open and nothing is done for it; and its frame is gone at anything that
// makes it another page than the one that was left, or a page that is not still.
import { TAKES } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

/** Whether pages are kept, which these tests are of, whatever It is shipped with. */
const keeps = vi.hoisted(() => ({ pages: true }))
vi.mock('@it/protocol', async (original) => ({
  ...(await original<typeof import('@it/protocol')>()),
  get KEEPS_PAGES() {
    return keeps.pages
  },
}))

const calls: string[] = []
/** The page as It has it: null once it was deleted. */
let page: { version: number } | null = { version: 1 }
/** What changed of the page's state since the first revision. */
let revision = 1
/** Whether It has not said yet what changed. */
let unknown = false
/** What is asked for though nothing draws it, by function. */
const watched: { name: string; tell: () => void }[] = []
const client = {
  connectionState: () => ({ isWebSocketConnected: true }),
  query: vi.fn(async () => true),
  mutation: vi.fn(async (fn: unknown) => {
    const name = getFunctionName(fn as never)
    calls.push(name)
    if (name === 'actions:replayGrant') return { until: Date.now() + 86_400_000 }
    if (name === 'mounts:create') return { mountId: `mount-${calls.filter((c) => c === name).length}`, version: page?.version }
    if (name === 'actions:submit') return submitting
    return null
  }),
  action: vi.fn(async (fn: unknown, args: { mountId: string }) => {
    const name = getFunctionName(fn as never)
    if (name !== 'mounts:openPage') return { ticket: `ticket-for-${args.mountId}` }
    calls.push(name)
    const mountId = `mount-${calls.filter((c) => c === name).length}`
    return { mountId, version: page?.version, ticket: `ticket-for-${mountId}` }
  }),
  watchQuery: (fn: unknown) => ({
    localQueryResult: () => {
      if (!page) throw new Error('not_found')
      return page
    },
    onUpdate: (tell: () => void) => {
      const one = { name: getFunctionName(fn as never), tell }
      watched.push(one)
      // One left over from the test before ends a moment later, and is not to take another's place in the list with it
      return () => void (watched.includes(one) && watched.splice(watched.indexOf(one), 1))
    },
  }),
}
/** What the stand-in backend answers an action with, once it does. */
let submitting: Promise<unknown> = Promise.resolve({ actionId: 'action-1' })
vi.mock('convex/react', () => ({
  useConvex: () => client,
  useQuery: (fn: unknown, args: { since?: number }) =>
    unknown || getFunctionName(fn as never) !== 'state:live'
      ? undefined
      : args.since === undefined
        ? { revision, whole: true, state: JSON.stringify({ n: revision }), kept: [] }
        : { revision, ...(args.since < revision ? { state: JSON.stringify({ n: revision }) } : {}) },
}))
const reported: string[] = []
vi.mock('./presence', () => ({ reportPage: (phase: string) => reported.push(phase) }))
vi.mock('./notifications', () => ({ say: () => {}, sayWithWords: () => {} }))

const machineTimeout = setTimeout
const pause = (ms = 20) => new Promise((r) => machineTimeout(r, ms))
let root: Root
let host: HTMLElement
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** What the site has open: a page by its slug, or null for Pages itself. */
let at: { slug: string | null; scope: string; rests: boolean }
async function show(next: Partial<typeof at> = {}) {
  at = { ...at, ...next }
  const { OpenPages } = await import('./resting')
  const { Mounts } = await import('./mount')
  const { slug, scope, rests } = at
  const view: ReactNode = slug && createElement(Mounts, { artifactId: slug as never, title: slug, user: 'alice', version: page?.version ?? 1, rests })
  await act(async () => {
    root.render(
      createElement(
        OpenPages,
        { path: slug && `/p/${slug}`, scope, asks: slug ? [{ [Symbol.for('functionName')]: 'artifacts:get' } as never, { slug }] : null } as never,
        view,
      ),
    )
    await pause()
  })
}
const frames = () => [...host.querySelectorAll('iframe')] as HTMLIFrameElement[]
const resting = () => host.querySelectorAll('[data-resting] iframe').length
const made = () => calls.filter((c) => c === 'mounts:create' || c === 'mounts:openPage').length
const changed = () =>
  act(async () => {
    for (const { tell } of [...watched]) tell()
  })
const settle = (ms = 40) => act(() => pause(ms) as Promise<void>)

/** The document in a frame, with It's script in it. */
function documentIn(frame: HTMLIFrameElement, does: { rests?: boolean; still?: boolean | null; wakes?: boolean; drawsFor?: number } = {}) {
  const inside = frame.contentWindow as Window
  const heard: any[] = []
  let port: MessagePort | null = null
  let named = 0
  const says = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, origin: 'null', source: inside }))
  const hello = () => says({ type: 'it:hello', v: 1, doc: `doc-${++named}`, live: true, ...(does.rests === false ? {} : { rests: true }) })
  inside.postMessage = ((data: any, _to: string, ports: MessagePort[] = []) => {
    if (data?.type === 'it:who') queueMicrotask(() => says({ type: 'it:here', nonce: data.nonce, doc: `doc-${named}` }))
    if (data?.type === 'it:gone') {
      heard.push(data)
      if (does.wakes !== false) queueMicrotask(hello)
    }
    if (data?.type !== 'it:port' || !ports[0]) return
    port = ports[0]
    port.onmessage = (m) => {
      heard.push(m.data)
      if (m.data.type === 'it:rest' && does.still !== null) says({ type: does.still === false ? 'it:stirs' : 'it:rested' })
      if (m.data.type === 'it:wake') {
        heard.push({ hidden: frame.dataset.away !== undefined })
        // One that has much to draw answers once it has
        machineTimeout(() => port?.postMessage({ type: 'it:woken', requestId: m.data.requestId }), does.drawsFor ?? 0)
      }
    }
  }) as never
  return {
    heard,
    says: (data: unknown) => act(async () => void says(data)),
    sends: (data: unknown) => port?.postMessage(data),
    /** It comes to it that the person is back. */
    wakes: () =>
      act(async () => {
        hello()
        await pause()
      }),
    async loads() {
      await act(async () => {
        hello()
        await pause()
        frame.dispatchEvent(new Event('load'))
        await pause()
      })
    },
  }
}
/** Opens a page, whose document loads and rests as said, and gives its frame. */
async function open(slug = 'plan', does?: Parameters<typeof documentIn>[1]) {
  await show({ slug })
  const frame = frames().at(-1) as HTMLIFrameElement
  const doc = documentIn(frame, does)
  await doc.loads()
  return { frame, doc }
}

beforeEach(async () => {
  calls.length = 0
  reported.length = 0
  watched.length = 0
  page = { version: 1 }
  revision = 1
  unknown = false
  submitting = Promise.resolve({ actionId: 'action-1' })
  at = { slug: null, scope: 'paired', rests: true }
  localStorage.setItem('it.display', 'a-display-key-000001')
  const lib = await import('./lib')
  lib.learnTakes(Object.values(TAKES))
  const { outboxBelongsTo } = await import('./outbox')
  outboxBelongsTo('alice')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  keeps.pages = true
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  Reflect.deleteProperty(navigator, 'deviceMemory')
})

describe('a page that is come back to', () => {
  test('is the one that was left, in the frame it had, with no showing asked for', async () => {
    const { frame, doc } = await open()
    await show({ slug: null })
    expect([frames(), resting()]).toEqual([[frame], 1])
    await show({ slug: 'plan' })
    await settle()
    expect([frames(), resting(), made()]).toEqual([[frame], 0, 1])
    // Told that its channel is gone, and given another, over which the page is used as before
    expect(doc.heard.map((m) => m.type).filter((t) => /gone|wake/.test(t ?? ''))).toEqual(['it:gone', 'it:wake'])
    expect(frame.dataset.away).toBeUndefined()
    doc.sends({ type: 'it:action', requestId: 'r1', envelope: { clientActionId: 'click-00000001', name: 'approve', payload: {}, contentVersion: 1 } })
    await settle()
    expect(doc.heard.at(-1)).toEqual({ type: 'it:result', requestId: 'r1', ok: true, actionId: 'action-1' })
  })

  test('is not seen before it has what changed meanwhile', async () => {
    const { frame, doc } = await open()
    await show({ slug: null })
    expect(frame.dataset.away).toBe('')
    revision = 5
    doc.heard.length = 0
    await show({ slug: 'plan' })
    await settle()
    const told = doc.heard.filter((m) => m.type === 'it:state' || m.type === 'it:wake' || 'hidden' in m)
    expect(told).toEqual([{ type: 'it:state', state: { n: 5 }, revision: 5 }, { type: 'it:wake', requestId: expect.any(String) }, { hidden: true }])
    expect(frame.dataset.away).toBeUndefined()
  })

  test('is seen at once where nothing changed, before its document says anything', async () => {
    const { frame } = await open('plan', { wakes: false })
    await show({ slug: null })
    await show({ slug: 'plan' })
    expect(frame.dataset.away).toBeUndefined()
  })

  test('waits for It to say what changed, where that is not known yet', async () => {
    const { frame, doc } = await open()
    await show({ slug: null })
    unknown = true
    await show({ slug: 'plan' })
    await settle()
    expect([doc.heard.filter((m) => m.type === 'it:gone').length, frame.dataset.away]).toEqual([0, ''])
    unknown = false
    revision = 2
    await show()
    await settle()
    expect([doc.heard.find((m) => m.type === 'it:state' && m.revision === 2)?.state, frame.dataset.away, made()]).toEqual([{ n: 2 }, undefined, 1])
  })

  test('is made anew where its document says nothing, as one that ended meanwhile, and later where it is in sight, since it may only be busy', async () => {
    const { frame } = await open('plan', { wakes: false })
    await show({ slug: null })
    revision = 2
    await show({ slug: 'plan' })
    await settle(1600)
    expect([made(), frames().includes(frame)]).toEqual([2, false])
    const list = await open('list', { wakes: false })
    await show({ slug: null })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await show({ slug: 'list' })
    const pass = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))
    await pass(9000)
    expect([made(), frames().includes(list.frame)]).toEqual([3, true])
    await pass(1100)
    vi.useRealTimers()
    await settle()
    expect([made(), frames().includes(list.frame)]).toEqual([4, false])
  })

  test('is the page again, to be left and kept as before, once it has drawn itself, however long that took', async () => {
    const { frame } = await open('plan', { drawsFor: 1700 })
    await show({ slug: null })
    await show({ slug: 'plan' })
    await settle(1800)
    await show({ slug: null })
    expect([frames(), made()]).toEqual([[frame], 1])
  })

  test('is made anew where the person is back before its document said that it is still', async () => {
    const { frame } = await open('plan', { still: null })
    await show({ slug: null })
    await show({ slug: 'plan' })
    expect([made(), frames().includes(frame)]).toEqual([2, false])
  })

  test('is given time to answer where it is busy, and what was pressed in it meanwhile is sent', async () => {
    const { frame, doc } = await open('plan', { wakes: false })
    await show({ slug: null })
    await show({ slug: 'plan' })
    await settle(1700)
    await doc.wakes()
    doc.sends({ type: 'it:action', requestId: 'r1', envelope: { clientActionId: 'click-00000001', name: 'approve', payload: {}, contentVersion: 1 } })
    await settle()
    expect(doc.heard.at(-1)).toMatchObject({ type: 'it:result', ok: true })
    expect([made(), frames()]).toEqual([1, [frame]])
  })

  test('goes from one page to another and back, each in the frame it had', async () => {
    const one = await open('plan')
    const two = await open('list')
    expect(resting()).toBe(1)
    await show({ slug: 'plan' })
    await settle()
    await show({ slug: 'list' })
    await settle()
    expect([made(), frames()]).toEqual([2, [one.frame, two.frame]])
    // A third takes the place of the one left first
    await open('third')
    expect([frames().includes(one.frame), frames().includes(two.frame), resting()]).toEqual([false, true, 1])
  })
})

describe('while it rests', () => {
  test('the display shows no page, until the person is back', async () => {
    await open()
    expect(reported.at(-1)).toBe('shown')
    await show({ slug: null })
    expect(reported.at(-1)).toBe('none')
    await show({ slug: 'plan' })
    expect(reported.at(-1)).toBe('shown')
  })

  test('the display shows the page that is open, and not that none is, as one page takes the place of another', async () => {
    await open('plan')
    reported.length = 0
    await show({ slug: 'list' })
    // The one that was left ends first, and what the other says stands
    expect(reported[0]).toBe('none')
    await open('list')
    expect(reported.at(-1)).toBe('shown')
    reported.length = 0
    await show({ slug: 'plan' })
    expect(reported).toEqual(['none', 'shown'])
  })

  test('what it would show is still asked for, and no longer than that', async () => {
    await open()
    await show({ slug: null })
    expect([...new Set(watched.map((w) => w.name))].sort()).toEqual(['actions:forArtifact', 'artifacts:get', 'state:live'])
    await show({ slug: 'plan' })
    await settle(1050)
    expect(watched).toEqual([])
  })

  test('it can be neither pressed, typed in nor read out', async () => {
    await open()
    await show({ slug: null })
    const box = host.querySelector('[data-resting]')
    expect([box?.hasAttribute('inert'), box?.getAttribute('aria-hidden')]).toEqual([true, 'true'])
  })

  test.each<[string, (x: Awaited<ReturnType<typeof open>>) => unknown]>([
    ['says that it stirs', ({ doc }) => doc.says({ type: 'it:stirs' })],
    ['says anything else', ({ doc }) => doc.says({ type: 'it:open', url: 'https://example.com' })],
    ['loads another document', ({ frame }) => act(async () => void frame.dispatchEvent(new Event('load')))],
    [
      'is published anew',
      () => {
        page = { version: 2 }
        return changed()
      },
    ],
    [
      'is deleted',
      () => {
        page = null
        return changed()
      },
    ],
    ['is on a display that is locked, signed out or paired anew', () => show({ scope: 'other' })],
  ])('its frame is taken away as it %s', async (_what, does) => {
    const x = await open()
    await show({ slug: null })
    expect(frames()).toEqual([x.frame])
    await does(x)
    expect(frames()).toEqual([])
    page ??= { version: 3 }
    await show({ slug: 'plan' })
    expect(made()).toBe(2)
  })

  test('its frame is taken away after two minutes, also where the computer slept through them', async () => {
    const { REST_MS } = await import('./resting')
    await open()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await show({ slug: null })
    await act(async () => void vi.advanceTimersByTime(REST_MS - 100))
    expect(frames()).toHaveLength(1)
    await act(async () => void vi.advanceTimersByTime(200))
    expect(frames()).toEqual([])
    vi.useRealTimers()
    const { frame } = await open()
    await show({ slug: null })
    expect(frames()).toEqual([frame])
    const slept = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + REST_MS + 5000)
    await show({ slug: 'plan' })
    slept.mockRestore()
    expect(frames().includes(frame)).toBe(false)
    // While the showing goes on being given its files, which ends ten minutes after its page last asked, as it does every three
    expect(REST_MS).toBeLessThan(600_000 - 180_000)
  })
})

describe('a page is not kept', () => {
  test.each<[string, Parameters<typeof documentIn>[1]]>([
    ['whose script knows nothing of it', { rests: false }],
    ['that says it is not still', { still: false }],
  ])('%s', async (_what, does) => {
    await open('plan', does)
    await show({ slug: null })
    await settle()
    expect(frames()).toEqual([])
  })

  test('whose document does not say whether it is still', async () => {
    await open('plan', { still: null })
    await show({ slug: null })
    await settle(2100)
    expect(frames()).toEqual([])
  })

  test('that has not loaded, or has an action on its way', async () => {
    await show({ slug: 'plan' })
    await show({ slug: null })
    expect(frames()).toEqual([])
    submitting = new Promise(() => {})
    const { doc } = await open()
    doc.sends({ type: 'it:action', requestId: 'r1', envelope: { clientActionId: 'click-00000001', name: 'approve', payload: {}, contentVersion: 1 } })
    await settle()
    await show({ slug: null })
    expect(frames()).toEqual([])
  })

  const loaded = (frame: HTMLIFrameElement) => act(async () => void frame.dispatchEvent(new Event('load')))
  test.each<[string, (doc: ReturnType<typeof documentIn>, frame: HTMLIFrameElement) => Promise<unknown>]>([
    [
      // As one that a form sent with its words in the address, a link to the page itself or its own script loads
      'has loaded a second document since it was opened',
      async (doc) => {
        await doc.loads()
        await settle()
        await doc.loads()
      },
    ],
    // The one that was left for it before it had loaded never loads
    [
      'was handed to a second document before the first had loaded',
      async (doc) => {
        await doc.wakes()
        await doc.loads()
      },
    ],
    [
      'has loaded two, of which the first said nothing and the second said hello after it had loaded',
      async (doc, frame) => {
        await loaded(frame)
        await loaded(frame)
        await doc.wakes()
      },
    ],
  ])('whose frame %s', async (_what, does) => {
    await show({ slug: 'plan' })
    const frame = frames()[0] as HTMLIFrameElement
    await does(documentIn(frame), frame)
    await settle()
    await show({ slug: null })
    expect(frames()).toEqual([])
  })

  test('that loaded a second document once the person was back at it', async () => {
    const { frame, doc } = await open()
    await show({ slug: null })
    await show({ slug: 'plan' })
    await settle()
    expect(frames()).toEqual([frame])
    await doc.loads()
    await settle()
    await show({ slug: null })
    expect(frames()).toEqual([])
  })

  test('where It is shipped with none kept, and nothing is drawn or asked for that was not before', async () => {
    keeps.pages = false
    const { doc } = await open()
    // The document on its own, in the one place there has always been for it
    expect([host.children.length, host.firstElementChild?.className, host.querySelector('.page-held')]).toEqual([1, 'page-container', null])
    doc.heard.length = 0
    await show({ slug: null })
    expect([host.innerHTML, doc.heard, watched]).toEqual(['', [], []])
    await open()
    expect(made()).toBe(2)
  })

  test('where the view does not let it, or the device has little memory', async () => {
    at.rests = false
    await open()
    await show({ slug: null })
    expect(frames()).toEqual([])
    at.rests = true
    Object.defineProperty(navigator, 'deviceMemory', { value: 4, configurable: true })
    await open()
    await show({ slug: null })
    expect(frames()).toEqual([])
  })
})

test('the page that is open stays where it is as the display is locked to it, signed out elsewhere or paired anew, and only what rests is let go', async () => {
  await open('plan')
  const { frame } = await open('list')
  await show({ scope: 'other' })
  expect(frames()).toEqual([frame])
})
