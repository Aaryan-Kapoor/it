// What someone with no pages is shown: the way into the tour, which is a button where an agent
// is waiting to give it and a sentence to copy where none is, and things to ask for once the
// tour is over. In a stand-in browser with a stand-in backend.
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const NOW = Date.now()
const NOBODY = { waitingUntil: null, by: null, askedAt: null, takenAt: null, doneAt: null }
/** What the backend says of the tour and of the machines, which each test sets before the screen is drawn. */
let tour: Record<string, unknown> | undefined
let machines:
  | {
      name?: string
      wanted?: string[]
      harnesses: { id: string; addon: string; detail?: string }[]
      lastSeenAt?: number
      connectorVersion?: string | null
      off?: boolean
      paused?: string | null
    }[]
  | undefined
/** The machines as the backend gives them: each always has a name, and says which apps are turned on for It there, which is every one that is connected. */
const listedMachines = () =>
  machines?.map((m, i) => ({
    id: `m${i + 1}`,
    name: i ? `studio ${i + 1}` : 'studio',
    wanted: m.harnesses.filter((h) => h.addon === 'connected' || h.addon === 'needs_approval').map((h) => h.id),
    ...m,
  }))
/** What the backend was asked to do, and what it answers an asking for the tour with. */
const asked: string[] = []
let waitingWhenAsked = true
let askReply: Promise<{ waiting: boolean }> | null = null
let doneReply: Promise<null> | null = null
/** Whether It can be reached, as the stand-in connection says, and who is told when that changes. */
let live = true
const hearing = new Set<() => void>()
const connection = {
  connectionState: () => ({ isWebSocketConnected: live }),
  subscribeToConnectionState: (fn: () => void) => {
    hearing.add(fn)
    return () => void hearing.delete(fn)
  },
}
vi.mock('convex/react', () => ({
  useAction: () => async () => ({ revoked: true }),
  useConvex: () => connection,
  useMutation: (fn: unknown) => async () => {
    asked.push(getFunctionName(fn as never))
    return getFunctionName(fn as never) === 'tour:ask' ? (askReply ?? { waiting: waitingWhenAsked, by: 'claude-code' }) : doneReply
  },
  useQuery: (fn: unknown, args: unknown) =>
    args === 'skip' ? undefined : { 'tour:get': tour, 'machines:list': listedMachines(), 'deletions:list': [] }[getFunctionName(fn as never)],
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
/** What the film on the first screen was last told: whether to stand still when it was begun, and each time since. */
const film: { begun: boolean[]; told: boolean[] } = { begun: [], told: [] }
vi.mock('./film/play', () => ({
  play: async (_panel: unknown, _stage: unknown, _told: unknown, still: boolean) => {
    film.begun.push(still)
    return { cards: [{ key: 'whiteboard' }, { key: 'map' }], show: () => {}, hold: () => {}, still: (on: boolean) => void film.told.push(on), stop: () => {} }
  },
}))

let root: Root
let host: HTMLElement
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
async function shown(owner = true) {
  const { Grid } = await import('./pages')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement(Grid, { pages: [], owner, query: '', onQuery: () => {} })))
}

beforeEach(() => {
  vi.resetModules()
  live = true
  tour = { ...NOBODY }
  machines = [{ harnesses: [{ id: 'claude-code', addon: 'connected' }], lastSeenAt: NOW, connectorVersion: '0.1.22' }]
  asked.length = 0
  waitingWhenAsked = true
  askReply = null
  doneReply = null
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('the way into the tour, for someone with no pages', () => {
  test('is the sentence to give an agent where no agent is waiting to give it', async () => {
    await shown()
    expect(host.textContent).toContain('Say this to your agent')
    expect(host.querySelector('.hello-say .copyable-text')!.textContent).toBe('Give me the It tour.')
    expect(button('Take the tour')).toBeUndefined()
  })

  test('is a button where an agent is waiting, and pressing it tells that agent and says the tour is on its way', async () => {
    tour = { ...NOBODY, waitingUntil: NOW + 10_000, by: 'claude-code' }
    await shown()
    expect(host.textContent).toContain('Claude Code is ready')
    expect(host.querySelector('.hello-say .copyable')).toBeNull()
    await act(async () => button('Take the tour')!.click())
    expect(asked).toEqual(['tour:ask'])
    expect(host.textContent).toContain('Claude Code is starting the tour. It comes up here by itself.')
    expect(button('Take the tour')).toBeUndefined()
  })

  test('falls back to the sentence when the agent that was waiting turns out to have gone', async () => {
    tour = { ...NOBODY, waitingUntil: NOW + 10_000, by: 'codex' }
    waitingWhenAsked = false
    await shown()
    await act(async () => button('Take the tour')!.click())
    expect(host.textContent).toContain('Say this to your agent')
    expect(host.querySelector('.hello-say .copyable-text')!.textContent).toBe('Give me the It tour.')
  })

  test('an agent that stopped waiting a while ago is not said to be ready', async () => {
    tour = { ...NOBODY, waitingUntil: NOW - 60_000, by: 'claude-code' }
    await shown()
    expect(button('Take the tour')).toBeUndefined()
    expect(host.textContent).toContain('Say this to your agent')
  })

  test('the welcome never treats an installed app or an online machine as a listening conversation', async () => {
    await shown()
    const { Grid } = await import('./pages')
    /** What the first screen says is listening, of a machine as the backend then gives it. */
    const said = async (machine: Partial<NonNullable<typeof machines>[number]>) => {
      machines = [{ harnesses: [{ id: 'claude-code', addon: 'connected' }], lastSeenAt: NOW, connectorVersion: '0.1.22', ...machine }]
      await act(async () => root.render(createElement(Grid, { pages: [], owner: true, query: '', onQuery: () => {} })))
      // Its app is connected all the same, and is not said to want connecting
      expect(host.textContent).not.toContain('No agent app is connected yet')
      return host.querySelector('.hello-eyebrow')!.textContent
    }
    expect(await said({})).toBe('It is ready to show pages')
    expect(host.textContent).toContain('After the tour, open your agent and ask it for anything.')
    expect(await said({ off: true })).toBe('It is ready to show pages')
    expect(await said({ lastSeenAt: NOW - 10 * 60_000 })).toBe('It is ready to show pages')
    expect(await said({ connectorVersion: null })).toBe('It is ready to show pages')
    expect(await said({ paused: 'versions' })).toBe('It is ready to show pages')
    expect(host.textContent).toContain('off or paused')
    expect(await said({ harnesses: [{ id: 'codex', addon: 'needs_approval' }] })).toBe('It is ready to show pages')
    expect(host.textContent).toContain('needs add-on approval')
    expect(host.textContent).toContain('A conversation that is open in Codex still gets what you do.')
    // What to do, as a person who runs Codex in a terminal does it, and with no app to look for
    expect(host.textContent).toContain(
      'Codex needs add-on approval. Approve them under Machines, or start Codex again and choose “Trust all and continue” when it asks to review hooks.',
    )
    expect(host.textContent).not.toContain('Open the app')
    expect(host.textContent).not.toContain('In T3 Code')
    // Where T3 Code is on that machine too, as setup's words for Codex there say, it is said that nothing needs approving in T3 Code
    const t3 =
      'Start Codex again, and choose "Trust all and continue" when it says the hooks need review. In T3 Code, Codex never asks this, and nothing needs approving there: what you do on a page reaches its threads through T3 Code.'
    await said({ harnesses: [{ id: 'codex', addon: 'needs_approval', detail: t3 }] })
    expect(host.textContent).toContain('open in Codex still gets what you do. In T3 Code, Codex never asks this, and nothing needs approving there.')
  })

  test('disconnecting an app takes precedence over its last connected inventory report', async () => {
    machines = [{ wanted: [], harnesses: [{ id: 'claude-code', addon: 'connected' }], lastSeenAt: NOW, connectorVersion: '0.1.22' }]
    await shown()
    expect(host.querySelector('.hello-eyebrow')!.textContent).toBe('No agent app is connected yet')
    expect(host.querySelector('a.hello-go')!.textContent).toBe('Connect Claude Code')
    expect(host.textContent).not.toContain('is listening')
  })

  test('an app ready on one online machine is not also said to need approval', async () => {
    machines = [
      { harnesses: [{ id: 'codex', addon: 'connected' }], lastSeenAt: NOW, connectorVersion: '0.1.22' },
      {
        harnesses: [
          { id: 'codex', addon: 'needs_approval' },
          { id: 'pi', addon: 'needs_approval' },
        ],
        lastSeenAt: NOW,
        connectorVersion: '0.1.22',
      },
    ]
    await shown()
    expect(host.textContent).not.toContain('Codex needs add-on approval')
    expect(host.textContent).not.toContain('Codex and Pi needs add-on approval')
    expect(host.textContent).toContain('Pi needs add-on approval')
  })

  test('says what a setup at a terminal would have asked: the other agent apps found, in the step that connects them, and another screen', async () => {
    machines = [
      {
        harnesses: [
          { id: 'claude-code', addon: 'connected' },
          { id: 'codex', addon: 'not_connected' },
          { id: 'pi', addon: 'not_connected' },
          { id: 'openclaw', addon: 'unavailable' },
        ],
      },
    ]
    await shown()
    const links = (where: string) => [...host.querySelectorAll(`${where} a`)].map((a) => [a.textContent, a.getAttribute('href')])
    // The first step is done, and says which other apps there are to connect
    expect(host.querySelector('.hello-step')!.getAttribute('data-state')).toBe('done')
    expect(links('.hello-steps')).toEqual([['Codex and Pi are on studio and not connected to It. Connect them', '/machines']])
    expect(links('.hello-setup')).toEqual([['Add your phone or another screen', '/displays']])
  })

  test('a screen, which is not the owner’s browser, is offered none of that', async () => {
    await shown(false)
    expect(host.querySelector('.hello-setup')).toBeNull()
    expect(host.textContent).toContain('Say this to your agent')
  })
})

describe('the first screen, while It cannot be reached', () => {
  test('does not say that It is ready to show pages, and says so again once It is back', async () => {
    live = false
    await shown()
    expect(host.querySelector('.hello-eyebrow')!.textContent).toBe('Can’t reach It')
    live = true
    await act(async () => {
      for (const fn of hearing) fn()
    })
    expect(host.querySelector('.hello-eyebrow')!.textContent).toBe('It is ready to show pages')
  })
})

describe('the first screen, where no agent app is connected', () => {
  /** The way into the tour, as a screen with an agent at hand gives it: that is what must not be the main instruction here. */
  const asksForAnAgent = () => host.textContent!.includes('Say this to your agent') || host.textContent!.includes('Give me the It tour.')

  test('where none was found, says so first, names the apps It connects to, and gives the command that connects one', async () => {
    machines = [{ harnesses: [], lastSeenAt: NOW, connectorVersion: '0.1.22' }]
    await shown()
    expect(host.querySelector('.hello-eyebrow')!.textContent).toBe('No agent app is connected yet')
    // The step to do now is connecting one, and it says why
    expect(host.querySelector('.hello-step[data-state="now"] .hello-step-said')!.textContent).toBe(
      'None of the agent apps It connects to was found on studio. It connects to Claude Code, Codex, Hermes Agent, OpenCode and Pi.',
    )
    expect(host.querySelector('.hello-say .hello-label')!.textContent).toBe('Install one, then run this in a terminal')
    expect(host.querySelector('.hello-say .copyable-text')!.textContent).toBe('it setup')
    expect(host.textContent).toContain('Any other agent can use It too: give it what it skill prints.')
    expect(asksForAnAgent()).toBe(false)
    expect(host.textContent).not.toContain('After the tour, open your agent')
    expect(host.textContent).not.toContain('Or ask for this')
    // Nor is the person sent to the Machines page, where there is nothing to connect
    expect([...host.querySelectorAll('a')].map((a) => a.getAttribute('href'))).not.toContain('/machines')
    // What else a setup at a terminal would have asked is still there
    expect([...host.querySelectorAll('.hello-setup a')].map((a) => a.textContent)).toEqual(['Add your phone or another screen'])
    expect(button('Skip the tour')).toBeDefined()
  })

  test('the bar’s way into the tour says the same: how to connect one, and not a sentence for an agent that is not there', async () => {
    machines = [{ harnesses: [], lastSeenAt: NOW, connectorVersion: '0.1.22' }]
    const { TourDialog } = await import('./welcome')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root.render(createElement(TourDialog, { owner: true, onClose: () => {} })))
    const dialog = document.querySelector('[role="dialog"]')!
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)!.textContent).toBe('Connect an agent app first')
    expect(dialog.querySelector('.copyable-text')!.textContent).toBe('it setup')
    expect(dialog.textContent).not.toContain('Give me the It tour.')
    // With one connected, it is the sentence, as ever
    machines = [{ harnesses: [{ id: 'claude-code', addon: 'connected' }], lastSeenAt: NOW, connectorVersion: '0.1.22' }]
    await act(async () => root.render(createElement(TourDialog, { owner: true, onClose: () => {} })))
    expect(document.querySelector('[role="dialog"] .copyable-text')!.textContent).toBe('Give me the It tour.')
  })

  test('while the tour is up, the bar’s way into it leads back to where it was left, and still has the sentence that begins it again', async () => {
    const { TourDialog, tourUp } = await import('./welcome')
    const pages = [{ id: 'page-2', slug: 'tour-start', version: 1, tour: 'start' }]
    expect(tourUp(pages)).toBe('tour-start')
    expect(tourUp([{ ...pages[0]!, tour: null }])).toBeNull()
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    let closed = 0
    await act(async () => root.render(createElement(TourDialog, { owner: true, up: tourUp(pages), onClose: () => void closed++ })))
    const dialog = document.querySelector('[role="dialog"]')!
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)!.textContent).toBe('The tour is still open')
    expect(dialog.querySelector('.copyable-text')!.textContent).toBe('Give me the It tour.')
    const on = dialog.querySelector<HTMLAnchorElement>('a.hello-go')!
    expect([on.textContent, on.getAttribute('href')]).toEqual(['Go on with the tour', '/p/tour-start'])
    await act(async () => on.click())
    expect([closed > 0, location.pathname]).toEqual([true, '/p/tour-start'])
    history.replaceState(null, '', '/')
  })

  test('its way to Machines closes it, on Machines too', async () => {
    machines = [{ harnesses: [{ id: 'codex', addon: 'not_connected' }], lastSeenAt: NOW, connectorVersion: '0.1.22' }]
    const { TourDialog } = await import('./welcome')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    history.replaceState(null, '', '/machines')
    let closed = 0
    await act(async () => root.render(createElement(TourDialog, { owner: true, onClose: () => void closed++ })))
    await act(async () => document.querySelector<HTMLElement>('[role="dialog"] a[href="/machines"]')!.click())
    expect([closed, location.pathname]).toEqual([1, '/machines'])
    history.replaceState(null, '', '/')
  })

  test('where the only one found is too old, says which version It needs and what to do, and offers neither to connect it nor to install what is there', async () => {
    const detail = 'It needs Codex 0.160.0 or newer, and this one is 0.90.0. Update Codex, then run `it setup` again.'
    const said = 'It needs Codex 0.160.0 or newer, and this one is 0.90.0. Update Codex, then run it setup again.'
    // Turned on for It before it was found too old, and never turned on: it is the same to the person
    for (const wanted of [[], ['codex']]) {
      machines = [{ harnesses: [{ id: 'codex', addon: 'too_old', detail }], wanted, lastSeenAt: NOW, connectorVersion: '0.1.22' }]
      await shown()
      const step = host.querySelector('.hello-step[data-state="now"]')!
      expect(step.querySelector('.hello-step-title')!.textContent).toBe('Connect an agent app')
      expect([...step.querySelectorAll('.hello-step-said')].map((p) => p.textContent)).toEqual([said])
      // What there is to press is the command that connects it once it is updated
      expect(step.querySelector('.hello-label')!.textContent).toBe('Once that is done, run this in a terminal')
      expect(step.querySelector('.copyable-text')!.textContent).toBe('it setup')
      expect(step.querySelector('a')).toBeNull()
      expect(host.textContent).not.toContain('None of the agent apps')
      expect(host.textContent).not.toContain('Install one')
      expect(asksForAnAgent()).toBe(false)
      await act(async () => root.unmount())
      host.remove()
    }
    // The tour's dialog says the same
    const { TourDialog } = await import('./welcome')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root.render(createElement(TourDialog, { owner: true, onClose: () => {} })))
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.querySelector('.hello-hint')!.textContent).toBe(said)
    expect(dialog.querySelector('.copyable-text')!.textContent).toBe('it setup')
    expect(dialog.textContent).not.toContain('None of the agent apps')
  })

  test('where the only one found is one It cannot connect yet, says why, and names those it can', async () => {
    const detail = 'The OpenClaw add-on has not yet been tried in a chat channel, so it is not switched on.'
    machines = [{ harnesses: [{ id: 'openclaw', addon: 'unavailable', detail }], lastSeenAt: NOW, connectorVersion: '0.1.22' }]
    await shown()
    expect([...host.querySelectorAll('.hello-step[data-state="now"] .hello-step-said')].map((p) => p.textContent)).toEqual([
      detail,
      'None of the agent apps It connects to was found on studio. It connects to Claude Code, Codex, Hermes Agent, OpenCode and Pi.',
    ])
    expect(host.querySelector('.hello-say .copyable-text')!.textContent).toBe('it setup')
    expect(host.textContent).not.toContain('Connect OpenClaw')
    expect(host.querySelector('a.hello-go')).toBeNull()
  })

  test('where one is turned on and turned off inside its own app, or is still being connected, leads to Machines and does not offer to connect it again', async () => {
    machines = [{ harnesses: [{ id: 'codex', addon: 'disabled' }], wanted: ['codex'], lastSeenAt: NOW, connectorVersion: '0.1.22' }]
    await shown()
    const step = () => host.querySelector('.hello-step[data-state="now"]')!
    expect(step().querySelector('.hello-step-said')!.textContent).toBe(
      'It’s add-on is turned off inside Codex on studio. Machines says how to turn it back on.',
    )
    expect([...step().querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')])).toEqual([['Open Machines', '/machines']])
    await act(async () => root.unmount())
    host.remove()
    machines = [{ harnesses: [{ id: 'codex', addon: 'not_connected' }], wanted: ['codex'], lastSeenAt: NOW, connectorVersion: '0.1.22' }]
    await shown()
    expect(step().querySelector('.hello-step-said')!.textContent).toBe('Codex is turned on for It, and is not connected on studio yet.')
    expect(step().querySelector('a')!.textContent).toBe('Open Machines')
  })

  test('where one can be connected and another is too old, offers the one that can', async () => {
    machines = [
      {
        harnesses: [
          { id: 'codex', addon: 'too_old' },
          { id: 'openclaw', addon: 'unavailable' },
          { id: 'pi', addon: 'not_connected' },
        ],
        lastSeenAt: NOW,
        connectorVersion: '0.1.22',
      },
    ]
    await shown()
    expect(host.querySelector('.hello-say a.hello-go')!.textContent).toBe('Connect Pi')
  })

  test('where apps were found and not connected, leads to connecting them, as the main thing on the screen', async () => {
    machines = [
      {
        harnesses: [
          { id: 'codex', addon: 'not_connected' },
          { id: 'pi', addon: 'not_connected' },
        ],
        lastSeenAt: NOW,
        connectorVersion: '0.1.22',
      },
    ]
    await shown()
    expect(host.querySelector('.hello-eyebrow')!.textContent).toBe('No agent app is connected yet')
    // The step to do now is connecting them, with the one button that names them and connects them
    expect(host.querySelector('.hello-step[data-state="now"] .hello-step-title')!.textContent).toBe('Connect an agent app')
    const go = host.querySelector('.hello-say a.hello-go')!
    expect([go.textContent, go.getAttribute('href')]).toEqual(['Connect Codex and Pi', '/machines'])
    expect(asksForAnAgent()).toBe(false)
    // Said once, as the main thing, and not again among the quiet lines under it
    expect([...host.querySelectorAll('.hello-setup a')].map((a) => a.textContent)).toEqual(['Add your phone or another screen'])
  })

  test('an agent waiting to give the tour, as one in an app It does not connect to can, keeps the tour’s button as it is', async () => {
    machines = [{ harnesses: [], lastSeenAt: NOW, connectorVersion: '0.1.22' }]
    tour = { ...NOBODY, waitingUntil: NOW + 10_000, by: 'claude-code' }
    await shown()
    expect(host.querySelector('.hello-eyebrow')!.textContent).toBe('It is ready to show pages')
    expect(host.querySelector('.hello-say .copyable')).toBeNull()
    await act(async () => button('Take the tour')!.click())
    expect(asked).toEqual(['tour:ask'])
    // And while it brings the tour up, though it waits no longer
    tour = { ...tour, waitingUntil: null, askedAt: NOW, takenAt: NOW }
    const { Grid } = await import('./pages')
    await act(async () => root.render(createElement(Grid, { pages: [], owner: true, query: '', onQuery: () => {} })))
    expect(host.textContent).toContain('Claude Code is starting the tour. It comes up here by itself.')
    expect(host.textContent).not.toContain('Install one, then run this in a terminal')
    // The small line that no app is connected stays where it was
    expect(host.textContent).toContain('No agent app is connected yet. Connect one')
  })

  test('the tour’s button and its words are there once an agent waits, whichever the backend says first: how the tour stands, or which apps there are', async () => {
    const found = [{ harnesses: [{ id: 'codex', addon: 'not_connected' }], lastSeenAt: NOW, connectorVersion: '0.1.22' }]
    const waits = { ...NOBODY, waitingUntil: NOW + 10_000, by: 'pi' }
    const again = async () => {
      const { Grid } = await import('./pages')
      await act(async () => root.render(createElement(Grid, { pages: [], owner: true, query: '', onQuery: () => {} })))
    }
    /** What the backend says, one thing after another, before the agent is known to wait and as it is. */
    const orders: { tour: Record<string, unknown> | undefined; machines: typeof machines }[][] = [
      // The apps first, so that the screen first says to connect Codex, and then the agent that waits
      [
        { tour: { ...NOBODY }, machines: found },
        { tour: waits, machines: found },
      ],
      // The agent that waits first, and the apps after
      [
        { tour: waits, machines: undefined },
        { tour: waits, machines: found },
      ],
      // Nothing at all, then the tour as nobody waits for it, then the apps, then the agent
      [
        { tour: undefined, machines: undefined },
        { tour: { ...NOBODY }, machines: undefined },
        { tour: { ...NOBODY }, machines: found },
        { tour: waits, machines: found },
      ],
      // Nothing at all, then the apps before the tour is known, then the agent
      [
        { tour: undefined, machines: undefined },
        { tour: undefined, machines: found },
        { tour: waits, machines: found },
      ],
    ]
    for (const [first, ...then] of orders) {
      ;[tour, machines] = [first!.tour, first!.machines]
      asked.length = 0
      await shown()
      for (const step of then) {
        ;[tour, machines] = [step.tour, step.machines]
        await again()
      }
      // The one way in is the tour’s button, with what it does said beside it, and nothing else to press in its place
      expect(host.querySelector('.hello-eyebrow')!.textContent).toBe('It is ready to show pages')
      expect([...host.querySelectorAll('.hello-say .hello-go')].map((go) => [go.tagName, go.textContent])).toEqual([['BUTTON', 'Take the tour']])
      expect(host.textContent).toContain('Pi is ready, and shows you round in a couple of minutes, on this screen.')
      expect(host.textContent).not.toContain('Connect it, and ask your agent for the tour')
      await act(async () => button('Take the tour')!.click())
      expect(asked).toEqual(['tour:ask'])
      expect(host.textContent).toContain('Pi is starting the tour. It comes up here by itself.')
      await act(async () => root.unmount())
      host.remove()
    }
    // A screen for afterEach to take away
    await shown()
  })

  test('is not said before it is known which apps there are, nor on a screen that is not the owner’s', async () => {
    machines = undefined
    await shown()
    expect(host.querySelector('.hello-eyebrow')!.textContent).toBe('It is ready to show pages')
    expect(host.textContent).toContain('Say this to your agent')
    await act(async () => root.unmount())
    host.remove()
    machines = [{ harnesses: [], lastSeenAt: NOW, connectorVersion: '0.1.22' }]
    await shown(false)
    expect(host.querySelector('.hello-eyebrow')!.textContent).toBe('It is ready to show pages')
    expect(host.textContent).toContain('Say this to your agent')
  })

  test('once the tour is over, the things to ask for are put under how to connect an app', async () => {
    tour = { ...NOBODY, doneAt: NOW - 1000 }
    machines = [{ harnesses: [], lastSeenAt: NOW, connectorVersion: '0.1.22' }]
    await shown()
    expect(host.querySelector('.starters-h')!.textContent).toBe('Connect an agent app to start')
    expect(host.querySelector('.starters-connect')!.textContent).toContain(
      'None of the agent apps It connects to was found on studio. It connects to Claude Code, Codex, Hermes Agent, OpenCode and Pi.',
    )
    expect(host.querySelector('.starters-label')!.textContent).toBe('Once one is connected, ask it for things like these')
    expect(host.querySelector('.hello-say .copyable-text')!.textContent).toBe('it setup')
    expect(host.textContent).not.toContain('Say what you want in its chat')
    expect(host.textContent).not.toContain('No agent app is connected yet. Connect one')
    // Found and not connected, they are to be connected
    await act(async () => root.unmount())
    host.remove()
    machines = [{ harnesses: [{ id: 'codex', addon: 'not_connected' }], lastSeenAt: NOW, connectorVersion: '0.1.22' }]
    await shown()
    // The button says what it connects, and nothing more is needed above it
    const go = host.querySelector('.hello-say a.hello-go')!
    expect([go.textContent, go.getAttribute('href')]).toEqual(['Connect Codex', '/machines'])
    // And with an app connected, the screen is as it was
    await act(async () => root.unmount())
    host.remove()
    machines = [{ harnesses: [{ id: 'codex', addon: 'connected' }], lastSeenAt: NOW, connectorVersion: '0.1.22' }]
    await shown()
    expect(host.querySelector('.starters-h')!.textContent).toBe('Nothing here yet')
    expect(host.querySelector('.hello-go')).toBeNull()
  })
})

describe('once the tour is over, or the person wanted none', () => {
  test('pressing "Skip the tour" says so to the backend', async () => {
    await shown()
    await act(async () => button('Skip the tour')!.click())
    expect(asked).toEqual(['tour:done'])
  })

  test('someone with no pages is shown things to ask for, each to copy, and the way back into the tour', async () => {
    tour = { ...NOBODY, doneAt: NOW - 1000 }
    await shown()
    expect(host.querySelector('.hello')).toBeNull()
    const { STARTERS } = await import('./welcome')
    expect([...host.querySelectorAll('.starters-list .copyable-text')].map((c) => c.textContent)).toEqual(STARTERS.map((s) => s.say))
    expect(STARTERS.length).toBeGreaterThanOrEqual(4)
    await act(async () => button('Take the tour')!.click())
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Give me the It tour.')
  })

  test('a tour that was refused is said so in its dialog, by the button that asked, and not behind it', async () => {
    tour = { ...NOBODY, waitingUntil: NOW + 10_000, by: 'claude-code' }
    let refuse!: (why: unknown) => void
    askReply = new Promise((_yes, no) => {
      refuse = no
    })
    const { TourDialog } = await import('./welcome')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root.render(createElement(TourDialog, { onClose: () => {} })))
    const said = () => document.querySelector('[role="dialog"] [role="alert"]')?.textContent ?? null
    expect(said()).toBeNull()
    await act(async () => button('Take the tour')!.click())
    await act(async () => refuse(new ConvexError({ code: 'limit', message: 'Too many at once.' })))
    expect(said()).toBe('Too many at once.')
    expect(button('Take the tour')).toBeDefined()
    // Asked again, it is not said of the new asking
    askReply = null
    await act(async () => button('Take the tour')!.click())
    expect(said()).toBeNull()
  })

  test('a tour that It has not answered for is said to wait, by the button that asked, and is asked for once however often that is pressed', async () => {
    const { UNANSWERED } = await import('./notifications')
    tour = { ...NOBODY, waitingUntil: NOW + 10_000, by: 'claude-code' }
    let accept!: (said: { waiting: boolean }) => void
    askReply = new Promise((yes) => {
      accept = yes
    })
    const { TourDialog } = await import('./welcome')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root.render(createElement(TourDialog, { onClose: () => {} })))
    const said = () => document.querySelector('[role="dialog"] [role="alert"]')?.textContent ?? null
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await act(async () => button('Take the tour')!.click())
      await act(async () => button('Take the tour')!.click())
      expect(asked).toEqual(['tour:ask'])
      await act(async () => void (await vi.advanceTimersByTimeAsync(4_500)))
      expect(said()).toBe(UNANSWERED)
    } finally {
      vi.useRealTimers()
    }
    await act(async () => accept({ waiting: true }))
    expect(said()).toBeNull()
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Claude Code is starting the tour')
  })

  test('an agent that waits to give the tour again brings its screen back', async () => {
    tour = { ...NOBODY, doneAt: NOW - 1000, waitingUntil: NOW + 10_000, by: 'claude-code' }
    await shown()
    expect(button('Take the tour')).toBeDefined()
    expect(host.querySelector('.starters')).toBeNull()
  })

  test('the tour asked for again there is said to be on its way until it comes, though the agent that took the asking waits no longer', async () => {
    tour = { ...NOBODY, doneAt: NOW - 1000, waitingUntil: NOW + 10_000, by: 'claude-code' }
    await shown()
    await act(async () => button('Take the tour')!.click())
    expect(host.textContent).toContain('Claude Code is starting the tour. It comes up here by itself.')
    // The agent heard the asking, which is taken up once: it is not said to be waiting from then on
    tour = { ...tour, waitingUntil: null, askedAt: NOW, takenAt: NOW }
    const { Grid } = await import('./pages')
    await act(async () => root.render(createElement(Grid, { pages: [], owner: true, query: '', onQuery: () => {} })))
    expect(host.textContent).toContain('Claude Code is starting the tour. It comes up here by itself.')
    expect(host.querySelector('.starters')).toBeNull()
  })

  test('a tour asked for again can be skipped after its agent takes the asking, without loading the site afresh', async () => {
    tour = { ...NOBODY, doneAt: NOW - 1000, waitingUntil: NOW + 10_000, by: 'claude-code' }
    await shown()
    await act(async () => button('Take the tour')!.click())
    expect(host.textContent).toContain('Claude Code is starting the tour')
    tour = { ...tour, waitingUntil: null, askedAt: NOW, takenAt: NOW }
    const { Grid } = await import('./pages')
    await act(async () => root.render(createElement(Grid, { pages: [], owner: true, query: '', onQuery: () => {} })))
    await act(async () => button('Skip the tour')!.click())
    expect(asked).toEqual(['tour:ask', 'tour:done'])
    tour = { ...tour, waitingUntil: null, doneAt: NOW + 1000 }
    await act(async () => root.render(createElement(Grid, { pages: [], owner: true, query: '', onQuery: () => {} })))
    expect(host.querySelector('.starters')).not.toBeNull()
    expect(host.querySelector('.hello')).toBeNull()
  })

  test('an asking answered after a successful Skip does not bring the tour screen back', async () => {
    tour = { ...NOBODY, doneAt: NOW - 1000, waitingUntil: NOW + 10_000, by: 'claude-code' }
    let accept!: (said: { waiting: boolean }) => void
    askReply = new Promise((yes) => {
      accept = yes
    })
    await shown()
    await act(async () => button('Take the tour')!.click())
    await act(async () => button('Skip the tour')!.click())
    tour = { ...tour, waitingUntil: null, doneAt: NOW + 1000 }
    const { Grid } = await import('./pages')
    await act(async () => root.render(createElement(Grid, { pages: [], owner: true, query: '', onQuery: () => {} })))
    expect(host.querySelector('.starters')).not.toBeNull()
    await act(async () => accept({ waiting: true }))
    expect(asked).toEqual(['tour:ask', 'tour:done'])
    expect(host.querySelector('.starters')).not.toBeNull()
    expect(host.querySelector('.hello')).toBeNull()
  })

  test('a Skip that is still on its way or was refused leaves the tour that was asked for on the screen', async () => {
    tour = { ...NOBODY, doneAt: NOW - 1000, waitingUntil: NOW + 10_000, by: 'claude-code' }
    await shown()
    await act(async () => button('Take the tour')!.click())
    tour = { ...tour, waitingUntil: null, askedAt: NOW, takenAt: NOW }
    const { Grid } = await import('./pages')
    await act(async () => root.render(createElement(Grid, { pages: [], owner: true, query: '', onQuery: () => {} })))
    let refuse!: (why: unknown) => void
    doneReply = new Promise((_yes, no) => {
      refuse = no
    })
    await act(async () => button('Skip the tour')!.click())
    expect(host.textContent).toContain('Claude Code is starting the tour')
    await act(async () => refuse(new Error('The backend could not answer.')))
    expect(host.textContent).toContain('Claude Code is starting the tour')
    expect(host.querySelector('.starters')).toBeNull()
  })

  test('an asking answered after Skip was refused still says that the tour is on its way', async () => {
    tour = { ...NOBODY, doneAt: NOW - 1000, waitingUntil: NOW + 10_000, by: 'claude-code' }
    let accept!: (said: { waiting: boolean }) => void
    askReply = new Promise((yes) => {
      accept = yes
    })
    let refuse!: (why: unknown) => void
    doneReply = new Promise((_yes, no) => {
      refuse = no
    })
    await shown()
    await act(async () => button('Take the tour')!.click())
    await act(async () => button('Skip the tour')!.click())
    await act(async () => refuse(new Error('The backend could not answer.')))
    tour = { ...tour, waitingUntil: null, askedAt: NOW, takenAt: NOW }
    const { Grid } = await import('./pages')
    await act(async () => root.render(createElement(Grid, { pages: [], owner: true, query: '', onQuery: () => {} })))
    await act(async () => accept({ waiting: true }))
    expect(host.textContent).toContain('Claude Code is starting the tour')
    expect(host.querySelector('.starters')).toBeNull()
  })

  test('nothing is shown until the backend has said how things stand, so that neither screen flashes before the other', async () => {
    tour = undefined
    await shown()
    expect(host.querySelector('.hello, .starters')).toBeNull()
  })
})

describe('the film on the first screen', () => {
  /** Whether the person's system asks for less motion, and what the site asked to be told when that changes. */
  let less: boolean
  const hearers = new Set<(e: { matches: boolean }) => void>()
  const changes = (to: boolean) =>
    act(async () => {
      less = to
      for (const hear of hearers) hear({ matches: to })
    })
  beforeEach(() => {
    less = false
    hearers.clear()
    film.begun.length = 0
    film.told.length = 0
    // What a browser has that this stand-in does not, and the film is not played without
    vi.stubGlobal('FontFace', class {})
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion') && less,
      addEventListener: (_kind: string, hear: (e: { matches: boolean }) => void) => void hearers.add(hear),
      removeEventListener: (_kind: string, hear: (e: { matches: boolean }) => void) => void hearers.delete(hear),
    }))
  })
  afterEach(() => vi.unstubAllGlobals())

  test('plays for someone whose system asks for nothing else, and stands still from the start for someone whose system asks for less motion', async () => {
    await shown()
    await act(async () => {})
    expect(film.begun).toEqual([false])
    await act(async () => root.unmount())
    host.remove()
    less = true
    await shown()
    await act(async () => {})
    expect(film.begun).toEqual([false, true])
    expect(film.told).toEqual([])
  })

  test('has a button that stops it and starts it again, which the keyboard reaches, and says which of the two it would do', async () => {
    await shown()
    await act(async () => {})
    const stops = () => host.querySelector<HTMLButtonElement>('.hello-things button.hello-pause')!
    expect([stops().textContent, stops().getAttribute('aria-label'), stops().tabIndex]).toEqual(['Pause', 'Pause the film and the moving lights', 0])
    await act(async () => stops().click())
    expect(film.told).toEqual([true])
    expect([stops().textContent, stops().getAttribute('aria-label')]).toEqual(['Play', 'Play the film and the moving lights'])
    await act(async () => stops().click())
    expect(film.told).toEqual([true, false])
    // Begun standing still, for less motion, it is the way to have it played all the same
    await act(async () => root.unmount())
    host.remove()
    less = true
    await shown()
    await act(async () => {})
    expect(stops().textContent).toBe('Play')
  })

  test('is told to stand still, or to play again, when the person changes that in their system while the screen is up', async () => {
    await shown()
    await act(async () => {})
    await changes(true)
    await changes(false)
    expect(film.told).toEqual([true, false])
  })
})

describe('the tour’s first page, for a browser that has just come to its pages', () => {
  const up = [
    { id: 'page-1', slug: 'notes', version: 2, tour: null },
    { id: 'page-2', slug: 'tour-start', version: 1, tour: 'start' },
  ]

  test('is gone to where it is up, no tour is over, and this browser has not been taken to this showing of it', async () => {
    const { tourPageToOpen } = await import('./welcome')
    expect(tourPageToOpen(up, { doneAt: null }, null)).toEqual({ showing: 'page-2:1', slug: 'tour-start' })
    // Put up again, it is another showing of the same page, and is gone to once more
    expect(tourPageToOpen([up[0]!, { ...up[1]!, version: 2 }], { doneAt: null }, 'page-2:1')).toEqual({ showing: 'page-2:2', slug: 'tour-start' })
  })

  test('a browser is taken to a showing once where it keeps the note, and once where it will keep nothing or cannot be asked', async () => {
    const { tourOpening } = await import('./welcome')
    const show = (id: string, version = 1) => [{ id, slug: 'tour-start', version, tour: 'start' }]
    const kept = new Map<string, string>()
    const keeps = () => ({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) })
    expect(tourOpening(show('kept'), { doneAt: null }, keeps)).toBe('tour-start')
    expect(kept.get('it.tour.opened')).toBe('kept:1')
    expect(tourOpening(show('kept'), { doneAt: null }, keeps)).toBeNull()
    // Where what it keeps throws, as in a browser that lets a site keep nothing
    const throws = () => ({
      getItem: () => {
        throw new Error('no')
      },
      setItem: () => {
        throw new Error('no')
      },
    })
    expect(tourOpening(show('thrown'), { doneAt: null }, throws)).toBe('tour-start')
    expect(tourOpening(show('thrown'), { doneAt: null }, throws)).toBeNull()
    expect(tourOpening(show('thrown', 2), { doneAt: null }, throws)).toBe('tour-start')
    expect(tourOpening(show('thrown', 2), { doneAt: null }, throws)).toBeNull()
    // Where asking for the store itself throws
    const none = (): never => {
      throw new Error('no store')
    }
    expect(tourOpening(show('none'), { doneAt: null }, none)).toBe('tour-start')
    expect(tourOpening(show('none'), { doneAt: null }, none)).toBeNull()
    // Where the note cannot be written and an older one is read each time
    const full = () => ({
      getItem: () => 'older:1',
      setItem: () => {
        throw new Error('full')
      },
    })
    expect(tourOpening(show('full'), { doneAt: null }, full)).toBe('tour-start')
    expect(tourOpening(show('full'), { doneAt: null }, full)).toBeNull()
    expect(tourOpening(show('full'), { doneAt: NOW }, keeps)).toBeNull()
  })

  test('is not gone to a second time, nor once a tour was finished or declined, nor before the backend has said how things stand, nor where it has nothing published', async () => {
    const { tourPageToOpen } = await import('./welcome')
    expect(tourPageToOpen(up, { doneAt: null }, 'page-2:1')).toBeNull()
    expect(tourPageToOpen(up, { doneAt: NOW }, null)).toBeNull()
    expect(tourPageToOpen(up, undefined, null)).toBeNull()
    expect(tourPageToOpen(undefined, { doneAt: null }, null)).toBeNull()
    expect(tourPageToOpen([{ id: 'page-2', slug: 'tour-start', version: null, tour: 'start' }], { doneAt: null }, null)).toBeNull()
    expect(tourPageToOpen([up[0]!], { doneAt: null }, null)).toBeNull()
  })

  test('is not gone to again once it was shown here, whatever brought it up: its display was asked to show it, or the person opened it', async () => {
    const { noteTourShown, tourOpening } = await import('./welcome')
    const kept = new Map<string, string>()
    const keeps = () => ({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) })
    // Another page that is open says nothing of the tour
    noteTourShown(up, '/p/notes', keeps)
    expect(kept.size).toBe(0)
    noteTourShown(up, '/p/tour-start', keeps)
    expect(tourOpening(up, { doneAt: null }, keeps)).toBeNull()
    // Put up again, it is another showing
    expect(tourOpening([{ ...up[1]!, version: 2 }], { doneAt: null }, keeps)).toBe('tour-start')
  })

  test('is gone to in the first browser that is paired as the person’s own, which is the one it waits for, and in none that is paired beside another, nor on a screen', async () => {
    const { tourWaitsFor } = await import('./welcome')
    const [mine, tv] = [{ id: 'd1' }, { id: 'd2', paired: true }]
    expect(tourWaitsFor(true, mine, [{ id: 'd1', paired: true }])).toBe(true)
    // One that has not registered itself yet, while there is no other
    expect(tourWaitsFor(true, null, [])).toBe(true)
    // One whose browser is no longer paired is there to be shown nothing
    expect(
      tourWaitsFor(true, mine, [
        { id: 'd1', paired: true },
        { ...tv, paired: false },
      ]),
    ).toBe(true)
    expect(tourWaitsFor(true, mine, [{ id: 'd1', paired: true }, tv])).toBe(false)
    expect(tourWaitsFor(false, mine, [{ id: 'd1', paired: true }])).toBe(false)
    expect(tourWaitsFor(true, mine, undefined)).toBe(false)
  })

  test('is gone to only on a display that agents may use, and not before the display is known', async () => {
    const { tourMayOpenOn } = await import('./welcome')
    expect(tourMayOpenOn({ agents: true })).toBe(true)
    // A browser that has no display yet has kept no agent away
    expect(tourMayOpenOn(null)).toBe(true)
    expect(tourMayOpenOn({ agents: false })).toBe(false)
    expect(tourMayOpenOn(undefined)).toBe(false)
  })

  test('a page under the tour’s id that is not the tour’s own is gone to by nobody: one someone published or took, another of the tour’s pages there, and any from a backend that does not say', async () => {
    const { tourPageToOpen } = await import('./welcome')
    expect(tourPageToOpen([{ id: 'page-2', slug: 'tour-start', version: 1, tour: null }], { doneAt: null }, null)).toBeNull()
    expect(tourPageToOpen([{ id: 'page-2', slug: 'tour-start', version: 1, tour: 'menu' }], { doneAt: null }, null)).toBeNull()
    expect(tourPageToOpen([{ id: 'page-2', slug: 'tour-start', version: 1 }], { doneAt: null }, null)).toBeNull()
    // The menu, which a person reaches only by asking for more, is no page a browser is taken to
    expect(tourPageToOpen([{ id: 'page-3', slug: 'tour-menu', version: 1, tour: 'menu' }], { doneAt: null }, null)).toBeNull()
  })
})
