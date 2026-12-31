// A page published again while it is on the screen, run in a stand-in browser with a stand-in
// backend. What it must get right: the document in the frame is handed the new version's styles
// only where the backend has moved its showing on and its script takes that, and is otherwise
// shown in a showing of its own, made ready behind the one on the screen, which stays there
// until the new one is ready, and never for longer than a page that will not load is waited
// for. And what the person typed is handed from the one to the other only where the backend
// says it may be.

import { TAKES } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const calls: { fn: string; args: any }[] = []
/** The page's newest version, which a showing made from now on is of. */
let newest = 1
/** What the stand-in backend answers an asking to move a showing on with: what the real one would, or what a test says. */
let advance: (mountId: string) => unknown
/** What it answers when asked whether one showing's document may hand another's what it carries. */
let handsOn: (args: { from: string; to: string }) => unknown
/** Whether It cannot make a showing just now. */
let createFails = false
function made(asked: string) {
  if (createFails) throw new ConvexError({ code: 'conflict', message: 'x' })
  return { mountId: `mount-${calls.filter((c) => c.fn === asked).length}`, version: newest }
}
const client = {
  query: vi.fn(async (fn: unknown, args: { from: string; to: string }) => {
    const name = getFunctionName(fn as never)
    calls.push({ fn: name, args })
    return name === 'mounts:handsOn' ? handsOn(args) : null
  }),
  connectionState: () => ({ isWebSocketConnected: true }),
  mutation: vi.fn(async (fn: unknown, args: unknown) => {
    const name = getFunctionName(fn as never)
    if (name === 'actions:replayGrant') return { until: Date.now() + 6 * 86400_000 }
    calls.push({ fn: name, args })
    if (name === 'actions:submit') return { actionId: 'action-1' }
    if (name === 'mounts:create') return made(name)
    return null
  }),
  action: vi.fn(async (fn: unknown, args: { mountId: string }) => {
    const name = getFunctionName(fn as never)
    calls.push({ fn: name, args })
    if (name === 'mounts:advance') return advance(args.mountId)
    // The showing and its ticket together
    if (name === 'mounts:openPage') {
      const m = made(name)
      return { ...m, ticket: `ticket-for-${m.mountId}` }
    }
    return { ticket: `ticket-for-${args.mountId}` }
  }),
}
const state = { revision: 3, whole: true, state: '{"n":1}', kept: [] as [string, string | null][] }
vi.mock('convex/react', () => ({
  useConvex: () => client,
  // Only the page's state is there to be asked for: no picture is kept or drawn here
  useQuery: (fn: unknown, args: { since?: number }) =>
    getFunctionName(fn as never) !== 'state:live' ? null : args.since === undefined ? state : { revision: args.since },
}))
const reported: [string, string | undefined][] = []
/** What was said over the screen with words of the person's to copy, and those words. */
const offered: [string, string][] = []
vi.mock('./notifications', () => ({ say: () => {}, sayWithWords: (text: string, typed: string) => offered.push([text, typed]) }))
vi.mock('./presence', () => ({ reportPage: (phase: string, mountId?: string) => reported.push([phase, mountId]) }))

/** A wait of the machine's own, whatever clock a test holds: what is posted between a page and the site arrives in such turns. */
const machineTimeout = setTimeout
const pause = (ms = 20) => new Promise((r) => machineTimeout(r, ms))
let root: Root
let host: HTMLElement
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Puts the page's showings on the screen, told that `version` is the newest. */
async function render(version: number) {
  const { Mounts } = await import('./mount')
  await act(async () => {
    root.render(createElement(Mounts, { artifactId: 'page1' as never, title: 'Plan', user: 'alice', version }))
    await pause()
  })
}
const frames = () => [...host.querySelectorAll('iframe')] as HTMLIFrameElement[]
const asked = (fn: string) => calls.filter((c) => c.fn === fn)
/**
 * The document in a frame, as It's script in a page: it says hello, takes the channel it is
 * handed, and answers what the site asks of it over that channel as the test says it does.
 */
async function documentIn(
  frame: HTMLIFrameElement,
  does: {
    live?: boolean
    advanced?: (m: any) => unknown
    carry?: unknown | (() => unknown)
    settles?: boolean
    stands?: (given: any) => unknown
    /** Whether it answers the site's asking which document it is, as one that ended or is busy does not. */
    answers?: () => boolean
    /** Told of each such asking. */
    whoAsked?: () => void
  } = {},
) {
  const inside = frame.contentWindow as Window
  const name = `doc-${Math.random().toString(36).slice(2)}`
  const heard: any[] = []
  let port: MessagePort | null = null
  inside.postMessage = ((data: any, _to: string, ports: MessagePort[] = []) => {
    if (data?.type === 'it:who') does.whoAsked?.()
    if (data?.type === 'it:who' && does.answers?.() !== false)
      queueMicrotask(() =>
        window.dispatchEvent(new MessageEvent('message', { data: { type: 'it:here', nonce: data.nonce, doc: name }, origin: 'null', source: inside })),
      )
    if (data?.type !== 'it:port' || !ports[0]) return
    port = ports[0]
    port.onmessage = (m) => {
      heard.push(m.data)
      // As It's script does it: what stands in its fields is said once what was carried is put back in them
      if (m.data.type === 'it:arrive' && does.stands) port?.postMessage({ type: 'it:carry', still: true, carry: does.stands(m.data.carry) })
      const answer =
        m.data.type === 'it:version'
          ? does.advanced?.(m.data)
          : m.data.type === 'it:leaving'
            ? { type: 'it:carry', carry: (typeof does.carry === 'function' ? does.carry() : does.carry) ?? null }
            : m.data.type === 'it:arrive' && does.settles !== false
              ? { type: 'it:settled' }
              : undefined
      if (answer) port?.postMessage({ ...(answer as object), requestId: m.data.requestId })
    }
  }) as never
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'it:hello', v: 1, doc: name, ...(does.live === false ? {} : { live: true }) },
        origin: 'null',
        source: inside,
      }),
    )
    await pause()
  })
  const send = async (message: unknown) => {
    port?.postMessage(message)
    await act(() => pause(40))
  }
  return { heard, send, asks: (type: string) => heard.filter((m) => m.type === type) }
}
const click = (id: string) => ({ type: 'it:action', requestId: `r-${id}`, envelope: { clientActionId: id, name: 'approve', payload: {}, contentVersion: 1 } })
const submitted = () => asked('actions:submit').map((c) => c.args.envelope)
const settled = (ms = 80) => act(() => pause(ms))

beforeEach(async () => {
  calls.length = 0
  reported.length = 0
  newest = 1
  advance = () => ({ version: newest, changed: ['index.html'], styles: [['h1 { color: red }', 'h1 { color: green }']] })
  handsOn = () => true
  createFails = false
  offered.length = 0
  localStorage.clear()
  localStorage.setItem('it.display', 'a-display-key-000001')
  const lib = await import('./lib')
  lib.learnTakes(Object.values(TAKES))
  const { outboxBelongsTo } = await import('./outbox')
  outboxBelongsTo('alice')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('a page published again while it is on the screen', () => {
  test('the backend is asked to move the showing on, the document in the frame is handed the styles it answers with, and its frame is kept', async () => {
    await render(1)
    const frame = frames()[0]!
    const doc = await documentIn(frame, { advanced: () => ({ type: 'it:advanced', ok: true }) })
    expect(asked('mounts:advance')).toEqual([])
    newest = 2
    await render(2)
    await settled()
    expect(asked('mounts:advance').map((c) => c.args)).toEqual([{ mountId: 'mount-1' }])
    expect(doc.asks('it:version')).toMatchObject([{ version: 2, styles: [['h1 { color: red }', 'h1 { color: green }']], changed: ['index.html'] }])
    // And nothing it could move a showing with
    expect(Object.keys(doc.asks('it:version')[0]).sort()).toEqual(['changed', 'requestId', 'styles', 'type', 'version'])
    // The same frame, with the same address: nothing was loaded
    expect(frames()).toEqual([frame])
    expect(asked('mounts:openPage').length).toBe(1)
    // The backend is told nothing on the page's word, and what the person does from now on is said to be on the new version
    expect([...new Set(calls.map((c) => c.fn))].sort()).toEqual(['mounts:advance', 'mounts:openPage'])
    await doc.send(click('click-0001'))
    expect(submitted().at(-1)).toMatchObject({ clientActionId: 'click-0001', contentVersion: 2 })
    // And on to the next, from there
    newest = 3
    await render(3)
    await settled()
    expect(doc.asks('it:version').map((m) => m.version)).toEqual([2, 3])
    expect(frames()).toEqual([frame])
  })

  test('where it cannot, the new version is made ready behind it, given what it carried, and then put in its place', async () => {
    await render(1)
    const old = frames()[0]!
    const doc = await documentIn(old, {
      advanced: () => ({ type: 'it:advanced', ok: false, why: 'the page has changed its styles since it was loaded' }),
      carry: { v: 3, fields: [['#name', 'value', 'Ana']] },
    })
    newest = 2
    await render(2)
    await settled()
    // Two showings: the one the person is using, and one of the new version behind it, which nothing reaches
    expect(frames().length).toBe(2)
    expect(frames()[0]).toBe(old)
    const [front, behind] = [...host.querySelectorAll('.mounts > .mount')] as HTMLElement[]
    expect([
      front!.hasAttribute('data-behind'),
      behind!.hasAttribute('data-behind'),
      behind!.hasAttribute('inert'),
      behind!.getAttribute('aria-hidden'),
    ]).toEqual([false, true, true, 'true'])
    expect(asked('mounts:openPage').length).toBe(2)
    // What the person does meanwhile is still said to be on the version they are looking at
    await doc.send(click('click-0002'))
    expect(submitted().at(-1)).toMatchObject({ clientActionId: 'click-0002', contentVersion: 1 })
    // Nothing is said of the showing behind until it is the page
    expect(reported.some(([, mountId]) => mountId === 'mount-2')).toBe(false)
    const saidSoFar = reported.length
    // What its document asks of the site meanwhile waits until it is the page, and is then taken up
    const next = await documentIn(frames()[1]!, { settles: false })
    await next.send(click('click-early'))
    expect(submitted().some((e) => e.clientActionId === 'click-early')).toBe(false)
    expect(frames().length).toBe(2)
    await next.send({ type: 'it:settled', requestId: next.asks('it:arrive')[0]?.requestId })
    await settled()
    expect(submitted().at(-1)).toMatchObject({ clientActionId: 'click-early', contentVersion: 2 })
    // Asked what it carries as the new one says hello, and once more as it is about to be seen: nothing more was typed.
    // Each time the backend was asked first whether the one may hand it to the other
    expect(doc.asks('it:leaving').length).toBe(2)
    expect(asked('mounts:handsOn').map((c) => c.args)).toEqual([
      { from: 'mount-1', to: 'mount-2' },
      { from: 'mount-1', to: 'mount-2' },
    ])
    expect(next.asks('it:arrive')).toMatchObject([{ carry: { v: 3, fields: [['#name', 'value', 'Ana']] } }])
    expect(frames().length).toBe(1)
    expect(frames()[0]).not.toBe(old)
    expect(host.querySelector('.mounts > .mount')?.hasAttribute('data-behind')).toBe(false)
    // The page was shown throughout: it is never said to have gone
    expect(reported.at(-1)).toEqual(['shown', 'mount-2'])
    expect(reported.slice(saidSoFar).some(([phase]) => phase === 'none')).toBe(false)
    await next.send(click('click-0003'))
    expect(submitted().at(-1)).toMatchObject({ clientActionId: 'click-0003', contentVersion: 2 })
  })

  test('what is typed into the page while the new version makes itself ready is asked for again at the last, and handed over as it is put in front', async () => {
    await render(1)
    let typed = 'An'
    const doc = await documentIn(frames()[0]!, {
      advanced: () => ({ type: 'it:advanced', ok: false, why: 'x' }),
      carry: () => ({ v: 3, fields: [['#name', 'value', typed]] }),
    })
    newest = 2
    await render(2)
    await settled()
    const next = await documentIn(frames()[1]!, { settles: false })
    expect(next.asks('it:arrive')).toMatchObject([{ carry: { fields: [['#name', 'value', 'An']] } }])
    expect(frames().length).toBe(2)
    typed = 'Ana'
    await next.send({ type: 'it:settled', requestId: next.asks('it:arrive')[0]?.requestId })
    await settled()
    // Handed what was typed since, and put in front in the same breath: it is not waited for a second time
    expect(next.asks('it:arrive')).toMatchObject([{}, { carry: { fields: [['#name', 'value', 'Ana']] } }])
    expect(frames().length).toBe(1)
    expect(doc.asks('it:leaving').length).toBe(2)
  })

  test('what the old document’s script fails on while it is being replaced is no fault of the page, and what the new one fails on is', async () => {
    await render(1)
    const doc = await documentIn(frames()[0]!, { advanced: () => ({ type: 'it:advanced', ok: false, why: 'x' }) })
    newest = 2
    await render(2)
    await settled()
    const faults = () => submitted().filter((e) => e.name === 'it:fault')
    // Sent state made for the newer version, which its script may fail on
    await doc.send({ type: 'it:fault', message: 'TypeError: cannot read rows of undefined' })
    expect(faults()).toEqual([])
    const next = await documentIn(frames()[1]!)
    await settled()
    expect(frames().length).toBe(1)
    await next.send({ type: 'it:fault', message: 'ReferenceError: draw is not defined' })
    expect(faults()).toMatchObject([{ contentVersion: 2, payload: JSON.stringify({ message: 'ReferenceError: draw is not defined' }) }])
  })

  test('a version that may be another’s is handed nothing of what the document before it carried, and nor is one the backend cannot be asked about', async () => {
    const cases: [string, (args: { from: string; to: string }) => unknown][] = [
      ['the backend says it may not', () => false],
      ['the backend says something else', () => ({ ok: true })],
      [
        'the backend cannot be asked',
        () => {
          throw new Error('unreachable')
        },
      ],
    ]
    for (const [what, answers] of cases) {
      await render(newest)
      const doc = await documentIn(frames()[0]!, { advanced: () => ({ type: 'it:advanced', ok: true }), carry: { v: 3, fields: [['#name', 'value', 'Ana']] } })
      advance = () => ({ fresh: 'it was published by another' })
      handsOn = answers
      newest++
      await render(newest)
      await settled()
      const next = await documentIn(frames()[1]!)
      await settled()
      expect([what, frames().length]).toEqual([what, 1])
      // The old document is not so much as asked
      expect([what, doc.asks('it:leaving')]).toEqual([what, []])
      expect([what, next.asks('it:arrive')]).toMatchObject([what, [{ carry: null }]])
      expect(asked('mounts:handsOn').length).toBeGreaterThan(0)
      await act(async () => root.unmount())
      root = createRoot(host)
      calls.length = 0
    }
    // Nor on older functions, which cannot say
    const lib = await import('./lib')
    lib.learnTakes([])
    await render(newest)
    const doc = await documentIn(frames()[0]!, { carry: { v: 3, fields: [['#name', 'value', 'Ana']] } })
    handsOn = () => true
    newest++
    await render(newest)
    await settled()
    const next = await documentIn(frames()[1]!)
    await settled()
    expect([doc.asks('it:leaving'), asked('mounts:handsOn')]).toEqual([[], []])
    expect(next.asks('it:arrive')).toMatchObject([{ carry: null }])
  })

  test('what was typed in it is the person’s to copy where the new version is another’s and may not have it, and nothing is said where the new version has it', async () => {
    offered.length = 0
    const show = async (agent: string) => {
      const { Mounts } = await import('./mount')
      await act(async () => {
        root.render(
          createElement(Mounts, {
            artifactId: 'page1' as never,
            title: 'Plan',
            user: 'alice',
            version: newest,
            madeBy: { agent, machine: null, owner: agent },
          }),
        )
        await pause()
      })
      await settled()
    }
    const typed = { type: 'it:carry', carry: { typed: { fields: [{ name: '#a', at: null, was: '', now: 'Two adults', text: true }] } } }
    await show('Codex')
    advance = () => ({ fresh: 'it was published by another' })
    const first = await documentIn(frames()[0]!, { carry: { v: 3, fields: [['#a', 'value', 'Two adults']] } })
    await first.send(typed)
    newest = 2
    await show('Codex')
    const second = await documentIn(frames()[1]!, { carry: { v: 3, fields: [['#a', 'value', 'Two adults']] } })
    await settled()
    expect([frames().length, offered]).toEqual([1, []])
    await second.send(typed)
    handsOn = () => false
    newest = 3
    await show('Claude Code')
    await documentIn(frames()[1]!)
    await settled()
    expect(offered).toEqual([['Claude Code published a new version of this page.', 'Two adults']])
  })

  test('a document that says it could not take the styles is shown afresh, though its showing was moved on', async () => {
    await render(1)
    const old = frames()[0]!
    const doc = await documentIn(old, { advanced: () => ({ type: 'it:advanced', ok: false, why: 'a stylesheet of the new version did not arrive' }) })
    newest = 2
    await render(2)
    await settled()
    expect(doc.asks('it:version').length).toBe(1)
    expect(frames().length).toBe(2)
    await documentIn(frames()[1]!)
    await settled()
    expect(frames().length).toBe(1)
    expect(frames()[0]).not.toBe(old)
    // Asked once: the new showing is of the newest version, and has nothing to move on to
    expect(asked('mounts:advance').length).toBe(1)
  })

  test('what a document hands on is plain values and no more of them than a page may send: otherwise it hands on nothing', async () => {
    for (const carry of [
      { v: 3, fields: [['#name', 'value', 'x'.repeat(600 * 1024)]] },
      { v: 3, at: new Date(0), does: new Map([[1, 2]]) },
    ]) {
      await render(newest)
      await documentIn(frames()[0]!, { advanced: () => ({ type: 'it:advanced', ok: false, why: 'x' }), carry })
      newest++
      await render(newest)
      await settled()
      const next = await documentIn(frames()[1]!)
      await settled()
      const given = next.asks('it:arrive')[0]?.carry
      expect(given === null || JSON.stringify(given) === '{"v":3,"at":"1970-01-01T00:00:00.000Z","does":{}}').toBe(true)
      if ('fields' in carry) expect(given).toBeNull()
      await act(async () => root.unmount())
      root = createRoot(host)
    }
  })

  test('the keyboard goes with the person, from the frame it was in to the one that takes its place', async () => {
    await render(1)
    const old = frames()[0]!
    const doc = await documentIn(old, { advanced: () => ({ type: 'it:advanced', ok: false, why: 'x' }) })
    newest = 2
    await render(2)
    await settled()
    old.tabIndex = 0
    old.focus()
    expect(document.activeElement).toBe(old)
    const fresh = frames()[1]!
    let given = 0
    fresh.focus = () => void given++
    await documentIn(fresh)
    await settled()
    expect(frames()).toEqual([fresh])
    expect(given).toBe(1)
    // The document that leaves is told it has the keyboard
    expect(doc.asks('it:leaving')).toMatchObject([{ keyboard: true }, { keyboard: true }])
  })

  test('a page made ready behind another gives back the keyboard its script takes, to the frame in front or to what the person has moved to', async () => {
    await render(1)
    const old = frames()[0]!
    await documentIn(old, { advanced: () => ({ type: 'it:advanced', ok: false, why: 'x' }) })
    newest = 2
    await render(2)
    await settled()
    const fresh = frames()[1]!
    for (const frame of [old, fresh]) frame.tabIndex = 0
    old.focus()
    await settled(40)
    fresh.focus()
    await settled(40)
    expect(document.activeElement).toBe(old)
    const box = document.body.appendChild(document.createElement('textarea'))
    box.focus()
    await settled(40)
    fresh.focus()
    await settled(40)
    expect(document.activeElement).toBe(box)
    // In front, it is the page's own to put where it likes
    await documentIn(fresh)
    await settled()
    expect(frames()).toEqual([fresh])
    fresh.focus()
    await settled(40)
    expect(document.activeElement).toBe(fresh)
    box.remove()
  })

  test('the document is not asked where the backend says the version is to be shown afresh, nor where either side does not take it', async () => {
    const afresh = async (set: () => void | Promise<void>, live = true) => {
      await render(newest)
      const doc = await documentIn(frames()[0]!, { live, advanced: () => ({ type: 'it:advanced', ok: true }) })
      await set()
      newest++
      await render(newest)
      await settled()
      expect(doc.asks('it:version')).toEqual([])
      expect(frames().length).toBe(2)
      await documentIn(frames()[1]!)
      await settled()
      expect(frames().length).toBe(1)
      const askedToMove = asked('mounts:advance').length
      await act(async () => root.unmount())
      root = createRoot(host)
      calls.length = 0
      return askedToMove
    }
    // The backend says so: another's publish, a script, an earlier version put back
    expect(
      await afresh(() => {
        advance = () => ({ fresh: 'it was published by another' })
      }),
    ).toBe(1)
    // A script that never said it can become a newer version is not asked to, and its showing is not moved on for it
    expect(await afresh(() => {}, false)).toBe(0)
    // Older functions, which have no such call
    const lib = await import('./lib')
    lib.learnTakes([])
    expect(await afresh(() => {})).toBe(0)
  })

  test('an earlier version put back is shown afresh', async () => {
    newest = 2
    await render(2)
    const doc = await documentIn(frames()[0]!, { advanced: () => ({ type: 'it:advanced', ok: true }) })
    advance = () => ({ fresh: 'an earlier version was put back' })
    newest = 1
    await render(1)
    await settled()
    expect(doc.asks('it:version')).toEqual([])
    expect(frames().length).toBe(2)
    const back = await documentIn(frames()[1]!)
    await settled()
    expect(frames().length).toBe(1)
    await back.send(click('click-0004'))
    expect(submitted().at(-1)).toMatchObject({ contentVersion: 1 })
  })

  test('a document that answers nothing, or with what was not asked, is not taken to have changed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const held = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
    const { Mounts } = await import('./mount')
    await act(async () => {
      root.render(createElement(Mounts, { artifactId: 'page1' as never, title: 'Plan', user: 'alice', version: 1 }))
      await vi.advanceTimersByTimeAsync(20)
    })
    const frame = frames()[0]!
    const inside = frame.contentWindow as Window
    let port: MessagePort | null = null
    inside.postMessage = ((data: any, _to: string, ports: MessagePort[] = []) => {
      if (data?.type === 'it:who')
        queueMicrotask(() =>
          window.dispatchEvent(new MessageEvent('message', { data: { type: 'it:here', nonce: data.nonce, doc: 'doc-1' }, origin: 'null', source: inside })),
        )
      if (data?.type === 'it:port' && ports[0]) {
        port = ports[0]
        // It claims at once to have become a version, under a name the site never asked by
        port.onmessage = (m) => m.data.type === 'it:version' && port?.postMessage({ type: 'it:advanced', requestId: 'made-up', ok: true })
      }
    }) as never
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'it:hello', v: 1, doc: 'doc-1', live: true }, origin: 'null', source: inside }))
      await vi.advanceTimersByTimeAsync(20)
    })
    newest = 2
    await act(async () => {
      root.render(createElement(Mounts, { artifactId: 'page1' as never, title: 'Plan', user: 'alice', version: 2 }))
      await vi.advanceTimersByTimeAsync(20)
    })
    await settled()
    await held(3000)
    expect(frames().length).toBe(1)
    // Once it has had its time, the new version is shown in a showing of its own
    await held(4000)
    await settled()
    expect(frames().length).toBe(2)
  })

  test('asked too often, the backend is asked again in a moment, and the page is not shown afresh for that', async () => {
    await render(1)
    const frame = frames()[0]!
    const doc = await documentIn(frame, { advanced: () => ({ type: 'it:advanced', ok: true }) })
    // No sooner than it is told to, and a moment more that is not the same for every screen
    vi.spyOn(Math, 'random').mockReturnValue(0)
    let refusals = 2
    const answer = advance
    advance = (mountId) => {
      if (refusals-- > 0) throw new ConvexError({ code: 'rate_limited', message: 'Too many requests. Try again in a moment.', retryAfterMs: 30 })
      return answer(mountId)
    }
    newest = 2
    await render(2)
    await settled(300)
    expect(asked('mounts:advance').length).toBe(3)
    expect(doc.asks('it:version').length).toBe(1)
    expect(frames()).toEqual([frame])
  })

  test('a new version that will not load is put in front as it is, where what it says of why is seen', async () => {
    await render(1)
    await documentIn(frames()[0]!, { advanced: () => ({ type: 'it:advanced', ok: false, why: 'a script in the page changed' }) })
    // The backend refuses the new showing its ticket
    const ticket = client.action.getMockImplementation()!
    client.action.mockImplementation(async (fn: unknown, args: { mountId: string }) => {
      if (getFunctionName(fn as never) === 'mounts:openPage') throw new ConvexError({ code: 'conflict', message: 'No ticket is available for that.' })
      return ticket(fn, args)
    })
    newest = 2
    await render(2)
    await settled(200)
    client.action.mockImplementation(ticket)
    expect(host.querySelectorAll('.mounts > .mount').length).toBe(1)
    expect(host.querySelector('.mounts > .mount')?.hasAttribute('data-behind')).toBe(false)
    expect(host.querySelector('.mount-note[role=alert]')?.textContent).toContain('It could not open this just now.')
  })

  test('one that loads and never says it is ready is put in front all the same, once it has had its time', async () => {
    await render(1)
    const old = frames()[0]!
    const doc = await documentIn(old, { advanced: () => ({ type: 'it:advanced', ok: false, why: 'a script in the page changed' }) })
    await doc.send({ type: 'it:carry', carry: { typed: { fields: [{ name: '#a', at: null, was: '', now: 'Two adults', text: true }] } } })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    newest = 2
    const { Mounts } = await import('./mount')
    await act(async () => {
      root.render(createElement(Mounts, { artifactId: 'page1' as never, title: 'Plan', user: 'alice', version: 2 }))
      await vi.advanceTimersByTimeAsync(200)
    })
    await settled()
    expect(frames().length).toBe(2)
    await act(async () => void (await vi.advanceTimersByTimeAsync(13_000)))
    expect(frames().length).toBe(1)
    expect(frames()[0]).not.toBe(old)
    // It was given nothing of what was typed in the one before, which is offered instead
    expect(offered).toEqual([['Another agent published a new version of this page.', 'Two adults']])
  })
})

describe('a page published again in its workspace, under its agent’s seat', () => {
  test('the seat stays where the document in front wants it while the new version makes itself ready behind, and goes where the new one wants it once that is in front', async () => {
    const { SeatSpot } = await import('./seat')
    /** What the spot asked to have drawn on the site's next frame, which the test draws when it says. */
    const drawing: (() => void)[] = []
    const draw = () => {
      for (const fn of drawing.splice(0)) fn()
    }
    /** Each frame the spot laid the seat against. */
    const measured: (HTMLIFrameElement | null)[] = []
    const spot = new SeatSpot({
      measure: (_holder, frame) => {
        measured.push(frame)
        return frame ? { frame: { left: 0, top: 0, width: 1000, height: 800 }, scaleX: 1, scaleY: 1, holder: { width: 1000, height: 800 } } : null
      },
      frames: { next: (fn) => drawing.push(fn), cancel: () => {} },
    })
    const { Mounts } = await import('./mount')
    const show = (version: number) =>
      act(async () => {
        root.render(createElement(Mounts, { artifactId: 'page1' as never, title: 'Plan', user: 'alice', version, seat: spot }))
        await pause()
      })
    const at = (x: number, y: number) => ({ placed: true, style: { transform: `translate(${x}px, ${y}px)` } })

    await show(1)
    const old = frames()[0]!
    const doc = await documentIn(old, { advanced: () => ({ type: 'it:advanced', ok: false, why: 'a script in the page changed' }) })
    await doc.send({ type: 'it:seat', rect: { x: 10, y: 20, width: 300, height: 200 } })
    draw()
    expect(spot.place()).toMatchObject(at(10, 20))
    expect(doc.heard).toContainEqual({ type: 'it:seat', shown: true })

    newest = 2
    await show(2)
    await settled()
    expect(frames().length).toBe(2)
    const next = await documentIn(frames()[1]!, { settles: false })
    // What the new document says of the seat waits with the rest of what it asks until it is in front
    await next.send({ type: 'it:seat', rect: { x: 400, y: 300, width: 300, height: 200 } })
    measured.length = 0
    spot.soon()
    draw()
    expect(spot.place()).toMatchObject(at(10, 20))
    expect(measured).toEqual([old])

    await next.send({ type: 'it:settled', requestId: next.asks('it:arrive')[0]?.requestId })
    await settled()
    expect(frames().length).toBe(1)
    draw()
    expect(spot.place()).toMatchObject(at(400, 300))
    expect(measured.at(-1)).toBe(frames()[0])
    expect(next.heard.filter((m) => m.type === 'it:seat').at(-1)).toEqual({ type: 'it:seat', shown: true })
  })
})

describe('a page whose showing is over with nobody having asked for it', () => {
  const field = (name: string, now: string) => ({ name, at: null, was: '', now, text: true })
  /** What It's script says a document carries, with these words typed in its fields. */
  const carrying = (...typed: [string, string][]) => ({
    v: 3,
    fields: typed.map(([name, now]) => [name, 'value', now]),
    typed: { fields: typed.map(([name, now]) => field(name, now)) },
  })
  const typedOf = (carry: any) => ({ typed: carry?.typed ?? { fields: [] } })
  const AGAIN = 'This page was loaded again.'
  const show = async (epoch?: number) => {
    const { Mounts } = await import('./mount')
    await act(async () => {
      root.render(createElement(Mounts, { artifactId: 'page1' as never, title: 'Plan', user: 'alice', version: newest, epoch }))
      await pause()
    })
    await settled()
  }

  test('stays in front and in use while it is made ready afresh behind, and what was typed in it is put back in the one that takes its place', async () => {
    await show()
    const old = frames()[0]!
    let typed = 'Two adu'
    const doc = await documentIn(old, { carry: () => carrying(['#who', typed]) })
    await doc.send({ type: 'it:carry', carry: typedOf(carrying(['#who', typed])) })
    await doc.send({ type: 'it:lapsed' })
    await settled()
    expect(frames().length).toBe(2)
    expect(frames()[0]).toBe(old)
    // The person types on, and what they press is still sent
    typed = 'Two adults'
    await doc.send(click('click-0101'))
    expect(submitted().at(-1)).toMatchObject({ clientActionId: 'click-0101' })
    const next = await documentIn(frames()[1]!, { stands: typedOf })
    await settled()
    expect(next.asks('it:arrive').at(-1)).toMatchObject({ carry: { fields: [['#who', 'value', 'Two adults']] } })
    expect(frames().length).toBe(1)
    expect(frames()[0]).not.toBe(old)
    expect(reported.at(-1)).toEqual(['shown', 'mount-2'])
    expect(offered).toEqual([])
    // One that is over again at once is not shown a third time at once
    await next.send({ type: 'it:lapsed' })
    await settled()
    expect(asked('mounts:openPage').length).toBe(2)
  })

  test('is given what was typed in it however long the computer slept, or the page stood open, before that was found out', async () => {
    await show()
    let doc = await documentIn(frames()[0]!, { carry: carrying(['#who', 'Two adults']) })
    // A night, and then the day after which every showing is over
    for (const hours of [9, 25]) {
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + hours * 3_600_000)
      await doc.send({ type: 'it:lapsed' })
      await settled()
      expect(frames().length).toBe(2)
      const next = await documentIn(frames()[1]!, { stands: typedOf, carry: carrying(['#who', 'Two adults']) })
      await settled()
      expect(next.asks('it:arrive').at(-1)).toMatchObject({ carry: { fields: [['#who', 'value', 'Two adults']] } })
      expect([frames().length, offered]).toEqual([1, []])
      doc = next
    }
  })

  test('is tried again behind the one in front where It cannot show it yet, and the words are there when it can', async () => {
    await show()
    const old = frames()[0]!
    const doc = await documentIn(old, { carry: carrying(['#who', 'Two adults']) })
    createFails = true
    await doc.send({ type: 'it:lapsed' })
    await act(() => pause(2500))
    expect(frames()).toEqual([old])
    expect(host.querySelector('.mount-note')).toBeNull()
    createFails = false
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await pause(100)
    })
    expect(frames().length).toBe(2)
    const next = await documentIn(frames()[1]!, { stands: typedOf })
    await settled()
    expect(next.asks('it:arrive')).toMatchObject([{ carry: { fields: [['#who', 'value', 'Two adults']] } }])
    expect([frames().length, offered]).toEqual([1, []])
  }, 15_000)

  test('what may not be handed on, and what the page has no field for any more, is the person’s to copy', async () => {
    await show()
    const first = await documentIn(frames()[0]!, { carry: carrying(['#who', 'Two adults'], ['#note', 'By the window']) })
    await first.send({ type: 'it:lapsed' })
    await settled()
    // Published again meanwhile, without one of the fields
    const second = await documentIn(frames()[1]!, {
      stands: () => ({ typed: { fields: [field('#who', 'Two adults')] } }),
      carry: carrying(['#who', 'Two adults']),
    })
    await settled()
    expect([frames().length, offered]).toEqual([1, [[AGAIN, 'By the window']]])
    // And one another agent’s page may not have
    offered.length = 0
    handsOn = () => false
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    await second.send({ type: 'it:lapsed' })
    await settled()
    const third = await documentIn(frames()[1]!, { stands: typedOf })
    await settled()
    expect(second.asks('it:leaving')).toEqual([])
    expect(third.asks('it:arrive')).toMatchObject([{ carry: null }])
    expect([frames().length, offered]).toEqual([1, [[AGAIN, 'Two adults']]])
  })

  test('where its document is gone already, as where the browser put its error page there, the words are offered', async () => {
    await show()
    const old = frames()[0]!
    const doc = await documentIn(old)
    await doc.send({ type: 'it:carry', carry: typedOf(carrying(['#who', 'Two adults'])) })
    await act(async () => {
      document.dispatchEvent(Object.assign(new Event('securitypolicyviolation'), { effectiveDirective: 'frame-src' }))
      old.dispatchEvent(new Event('load'))
      await pause(60)
    })
    expect(frames().length).toBe(1)
    expect(frames()[0]).not.toBe(old)
    expect(offered).toEqual([[AGAIN, 'Two adults']])
  })

  test('and where this display’s sign-out number was raised, as a lock to the page raises it, but not as that number is first known', async () => {
    const { takeTyped } = await import('./mount')
    await show()
    const doc = await documentIn(frames()[0]!)
    await doc.send({ type: 'it:carry', carry: typedOf(carrying(['#who', 'Two adults'])) })
    await show(3)
    expect(offered).toEqual([])
    await show(4)
    expect(offered).toEqual([[AGAIN, 'Two adults']])
    expect(takeTyped('alice', 'page1')).toBe('')
  })
})

describe('a page whose frame the browser ended, as where it had used up its memory', () => {
  const later = async (ms: number) => {
    await act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
    await settled(30)
  }
  const note = () => host.querySelector('.mount-note')?.textContent ?? null
  const STOPPED = 'This page stopped working.It will try again by itself.Try again now'
  beforeEach(() => void vi.useFakeTimers())

  test('is said to have stopped, with what was typed in it to copy, and is shown again by itself', async () => {
    let there = true
    await render(1)
    const doc = await documentIn(frames()[0]!, { answers: () => there })
    const field = { name: '#who', at: null, was: '', now: 'Two adults', text: true }
    await doc.send({ type: 'it:carry', carry: { typed: { fields: [field] } } })
    await later(3_600_000)
    expect([frames().length, note(), offered]).toEqual([1, null, []])
    there = false
    // A minute without an answer may be a page that is busy
    await later(60_000)
    expect([frames().length, note()]).toEqual([1, null])
    await later(90_000)
    expect([frames().length, note(), offered]).toEqual([0, STOPPED, [['This page stopped working.', 'Two adults']]])
    expect(reported.at(-1)).toEqual(['failed', 'mount-1'])
    await later(5000)
    expect(asked('mounts:openPage').length).toBe(2)
    await documentIn(frames()[0]!)
    expect([frames().length, note(), reported.at(-1)]).toEqual([1, null, ['shown', 'mount-2']])
    await later(600_000)
    expect(asked('mounts:openPage').length).toBe(2)
  })

  test('is not taken for one that is busy for a while, is out of view, or runs on a computer that has too much to do', async () => {
    let answers = true
    let asks = 0
    await render(1)
    const doc = await documentIn(frames()[0]!, { answers: () => answers, whoAsked: () => asks++ })
    // A long script: what it was asked meanwhile it answers as it is done
    for (let n = 0; n < 5; n++) {
      answers = false
      await later(100_000)
      answers = true
      await act(async () => {
        const source = frames()[0]?.contentWindow as Window
        window.dispatchEvent(new MessageEvent('message', { data: { type: 'it:here', nonce: '', doc: 'busy' }, origin: 'null', source }))
      })
      await later(30_000)
    }
    expect(frames().length).toBe(1)
    // Out of view it is not asked, and not judged by what it did not answer
    const seen = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    answers = false
    asks = 0
    await later(3_600_000)
    expect([frames().length, asks]).toEqual([1, 0])
    seen.mockReturnValue('visible')
    answers = true
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    expect(asks).toBe(1)
    // Where the site's own asking comes ten seconds late each time, the page has not had its time either
    answers = false
    const clock = performance.now.bind(performance)
    let behind = 0
    vi.spyOn(performance, 'now').mockImplementation(() => clock() + behind)
    for (let n = 0; n < 12; n++) {
      behind += 10_000
      await later(30_000)
    }
    expect([frames().length, note()]).toEqual([1, null])
    await doc.send(click('click-0201'))
    expect(submitted().at(-1)).toMatchObject({ clientActionId: 'click-0201' })
  })

  test('is not shown again for ever where it ends each time it is, says so, and is shown again at the person’s word or as there is a new version of it', async () => {
    const EACH_TIME =
      'This page stopped working each time it was shown, so It does not show it again by itself until there is a new version of it.Try again now'
    /** Shows it, has it end at once, and waits for as long as it may take to be shown again. */
    const ends = async () => {
      await documentIn(frames()[0]!, { answers: () => false })
      await later(150_000)
      const said = note()
      await later(80_000)
      return said
    }
    await render(1)
    for (let n = 0; n < 5; n++) expect([n, await ends()]).toEqual([n, STOPPED])
    expect(await ends()).toBe(EACH_TIME)
    // An hour, which is twelve times the longest it ever waits before it tries a page again
    await later(3_600_000)
    expect([frames().length, asked('mounts:openPage').length]).toEqual([0, 6])
    newest = 2
    await render(2)
    await settled()
    expect([frames().length, asked('mounts:openPage').length]).toEqual([1, 7])
    // Counted from the first again
    for (let n = 0; n < 5; n++) expect([n, await ends()]).toEqual([n, STOPPED])
    expect(await ends()).toBe(EACH_TIME)
    await act(async () => {
      ;[...host.querySelectorAll('button')].find((b) => b.textContent === 'Try again now')!.click()
      await pause()
    })
    expect(frames().length).toBe(1)
    // One that was there for hours before it ended is shown again as at first
    await documentIn(frames()[0]!)
    await later(3_600_000)
    expect(frames().length).toBe(1)
    // Twelve showings, each waited for until it has ended, are needed to see it counted and counted anew. A busy Mac took 20 seconds over them
  }, 90_000)
})

describe('a page that is open as the site starts again by itself', () => {
  test('has what was typed in it offered to be copied once the site is there again, once, and only by the same pairing', async () => {
    /** The site as it is loaded anew in the tab, over what the tab kept. */
    const loaded = async (session: string) => {
      vi.resetModules()
      const lib = await import('./lib')
      const tab = await import('./tab')
      const mount = await import('./mount')
      lib.keepFor('alice')
      tab.tabBelongsTo('alice', session)
      return { ...lib, ...mount }
    }
    const typedAndGone = async () => {
      const site = await loaded('session-1')
      await render(1)
      const doc = await documentIn(frames()[0]!)
      await doc.send({ type: 'it:carry', carry: { typed: { fields: [{ name: '#who', at: null, was: '', now: 'Two adults', text: true }] } } })
      site.reloadComes()
      window.dispatchEvent(new Event('pagehide'))
      await act(async () => root.unmount())
      root = createRoot(host)
    }
    await typedAndGone()
    const site = await loaded('session-1')
    const seen = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const stop = site.offerThrough()
    // Not while nobody can see it said
    expect(offered).toEqual([])
    seen.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(offered).toEqual([['It had to start again.', 'Two adults']])
    stop()
    window.dispatchEvent(new Event('pagehide'))
    ;(await loaded('session-1')).offerThrough()()
    expect(offered.length).toBe(1)
    await typedAndGone()
    ;(await loaded('session-2')).offerThrough()()
    expect(offered.length).toBe(1)
  })
})

describe('a page shown again in the tab after another took its place', () => {
  test('is given nothing of what was typed in it before, which is there only for the person to copy, until the browser lets go of it', async () => {
    const { takeTyped, typedIn } = await import('./mount')
    await render(1)
    const doc = await documentIn(frames()[0]!)
    const field = (now: string, more = {}) => ({ name: '#a', at: null, was: '', now, ...more })
    await doc.send({ type: 'it:carry', carry: { typed: { fields: [field('Ana ', { text: true }), field('true')] } } })
    expect(typedIn('alice', 'page1')).toBe('Ana')
    // Another page takes its place, and it comes back
    await act(async () => root.render(createElement('div')))
    await render(1)
    const again = await documentIn(frames()[0]!)
    await settled()
    expect([again.asks('it:arrive'), asked('mounts:handsOn')]).toEqual([[], []])
    await again.send({ type: 'it:carry', still: true, carry: { typed: { fields: [] } } })
    expect(typedIn('alice', 'page1')).toBe('')
    await again.send({ type: 'it:carry', carry: { typed: { fields: [field('Bo', { text: true })] } } })
    // Offered as another page takes this one's place, they are offered once
    expect([takeTyped('alice', 'page1'), takeTyped('alice', 'page1')]).toEqual(['Bo', ''])
    await again.send({ type: 'it:carry', carry: { typed: { fields: [field('Bo', { text: true })] } } })
    const { forgetAll } = await import('./lib')
    forgetAll('alice')
    expect(typedIn('alice', 'page1')).toBe('')
  })
})
