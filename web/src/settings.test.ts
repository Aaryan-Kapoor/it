// The displays and settings views, in a stand-in browser with a stand-in backend. What they
// must get right: a screen is offered nothing that is the owner's, and erasing everything is
// asked of the backend only for the person who confirmed it. Adding a display has tests of its
// own (network.test.ts).
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const CODE = 'abcdefghij0123456789'
const calls: { fn: string; args: any }[] = []
/** What the stand-in backend answers, by function. */
const answers: Record<string, (args: any) => unknown> = {}
const ask = async (fn: unknown, args: unknown) => {
  const name = getFunctionName(fn as never)
  calls.push({ fn: name, args })
  return answers[name]?.(args) ?? null
}
/** Whether the stand-in connection to It is there. */
let online = true
const hearers = new Set<() => void>()
const connectionTo = (there: boolean) =>
  act(async () => {
    online = there
    for (const fn of hearers) fn()
  })
const connection = {
  connectionState: () => ({ isWebSocketConnected: online, connectionRetries: online ? 0 : 9 }),
  subscribeToConnectionState: (fn: () => void) => {
    hearers.add(fn)
    return () => void hearers.delete(fn)
  },
}
const client = { mutation: vi.fn(ask), query: vi.fn(ask), action: vi.fn(ask), ...connection }
const DISPLAYS = [
  { id: 'display-1', name: 'Chrome on Linux', named: false, lastSeenAt: Date.now(), push: false },
  { id: 'display-2', name: 'Kitchen TV', named: true, lastSeenAt: Date.now() - 3_600_000, push: true },
]
/** What the queries the site watches say, by function. */
let watched: Record<string, unknown>
vi.mock('convex/react', () => ({
  useConvex: () => client,
  useMutation: (fn: unknown) => (args: unknown) => client.mutation(fn, args),
  useAction: (fn: unknown) => (args: unknown) => client.action(fn, args),
  useQuery: (fn: unknown) => watched[getFunctionName(fn as never)],
}))
// Forgetting a display goes by itself, and not over the connection: to the same stand-in backend. Erasing everything is asked for as it really is
vi.mock('./backend', async (original) => {
  const real = await original<typeof import('./backend')>()
  return {
    ...real,
    askNow: (async (from, fn, args, asker) => {
      if (!online || getFunctionName(fn) !== 'displays:forget') return real.askNow(from, fn, args, asker)
      asker?.gone()
      return ask(fn, args)
    }) as typeof real.askNow,
  }
})
/** Whether the stand-in browser can be sent notifications, and what turning them on and off was asked for. */
let pushes: 'ready' | 'unsupported' | 'denied' = 'unsupported'
/** What turning them on answers: 'on', or the browser's short word for why not. */
let pushAnswer = 'on'
const pushAsked: string[] = []
vi.mock('./push', async (original) => ({
  ...(await original<typeof import('./push')>()),
  pushSupport: () => pushes,
  turnOnPush: async () => {
    pushAsked.push('on')
    return pushAnswer
  },
  turnOffPush: async () => void pushAsked.push('off'),
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** The stand-in browser itself, for giving the site another address to have been reached by. */
const browser = (globalThis as unknown as { jsdom: { reconfigure(to: { url: string }): void } }).jsdom
const HOME = location.href
let root: Root
let host: HTMLElement
const show = async (what: React.ReactElement) => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(what))
}
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label)
const press = (label: string) => act(async () => button(label)!.click())
/** The site's own question before a step that cannot be taken back, as it reads, title and words, where one is open. */
const question = () => {
  const box = document.querySelector('.modal-panel.asking')
  return box && `${box.querySelector('.modal-title')!.textContent} ${box.querySelector('.modal-lede')!.textContent}`
}
/** Answers it as the person does: by the button named for the step, or by Cancel, which has the keyboard. */
const answer = (yes: boolean) =>
  act(async () => {
    const box = document.querySelector('.modal-panel.asking')!
    expect(document.activeElement?.textContent).toBe('Cancel')
    ;[...box.querySelectorAll<HTMLButtonElement>('.modal-actions button')].find((b) => (b.textContent === 'Cancel') !== yes)!.click()
  })
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

beforeEach(() => {
  online = true
  calls.length = 0
  pushes = 'unsupported'
  pushAnswer = 'on'
  pushAsked.length = 0
  for (const name of Object.keys(answers)) delete answers[name]
  answers['sessions:inviteScreen'] = () => ({ code: CODE, expiresAt: Date.now() + 600_000 })
  watched = { 'displays:list': DISPLAYS, 'sessions:list': [], 'sessions:leftBehind': [] }
  localStorage.clear()
  sessionStorage.clear()
  // This stand-in browser has no notifications, and cannot say how the site is being shown
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  browser.reconfigure({ url: HOME })
})

describe('what each kind of session is offered', () => {
  const mine = DISPLAYS[0]!

  test.each(['sessions:list', 'sessions:leftBehind'])('does not offer Forget before %s has answered', async (delayed) => {
    watched[delayed] = undefined
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    expect(button('Forget')).toBeUndefined()
    expect(question()).toBeNull()
    watched['sessions:list'] = []
    watched['sessions:leftBehind'] = [{ display: 'display-2', along: { browsers: ['browser-child'], machines: ['machine-child'] } }]
    await act(async () => root.render(createElement(Displays, { thisDisplay: 'display-1' })))
    const row = [...host.querySelectorAll('li')].find((li) => li.textContent?.includes('Kitchen TV'))!
    await act(async () => [...row.querySelectorAll('button')].find((b) => b.textContent === 'Forget')!.click())
    expect(question()).toContain('1 paired browser and 1 machine')
    await answer(false)
    expect(calls).toEqual([])
  })

  test('the owner may name and forget every display, each named for whoever hears it, and is asked in the site’s own dialog first', async () => {
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    const rows = [...host.querySelectorAll('li')].map((li) => [...li.querySelectorAll('button')].map((b) => [b.textContent, b.getAttribute('aria-label')]))
    expect(rows).toEqual([
      [
        ['Rename', 'Rename Chrome on Linux'],
        ['Forget', 'Forget Chrome on Linux'],
      ],
      [
        ['Rename', 'Rename Kitchen TV'],
        ['Forget', 'Forget Kitchen TV'],
      ],
    ])
    const forget = [...host.querySelectorAll('li')][1]!.querySelectorAll('button')[1]!
    // Pressed, as a person presses it, which gives it the keyboard
    await act(async () => {
      forget.focus()
      forget.click()
    })
    expect(question()).toMatch(/^Forget “Kitchen TV”\? Its browser is signed out, and has to be paired again/)
    expect([...document.querySelectorAll('.modal-panel.asking .modal-actions button')].map((b) => b.textContent)).toEqual(['Forget', 'Cancel'])
    await answer(true)
    expect(question()).toBeNull()
    expect(calls).toEqual([{ fn: 'displays:forget', args: { displayId: 'display-2' } }])
    // And the keyboard is back where it was, until the display goes, and then on the one that is left
    expect(document.activeElement).toBe(forget)
    watched['displays:list'] = [DISPLAYS[0]]
    await act(async () => root.render(createElement(Displays, { thisDisplay: 'display-1' })))
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Rename Chrome on Linux')
  })

  test('while It cannot be reached, Forget is refused in the question itself, and the display is not forgotten once It is back', async () => {
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    await connectionTo(false)
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Forget Kitchen TV"]')!.click())
    await answer(true)
    expect(question()).toMatch(/^Forget “Kitchen TV”\?/)
    expect(document.querySelector('.modal-panel.asking [role="alert"]')!.textContent).toBe(
      'Can’t reach It, so nothing was forgotten. Try again when It is back.',
    )
    await connectionTo(true)
    await act(async () => new Promise((r) => setTimeout(r, 20)))
    expect(calls).toEqual([])
  })

  test('however the field for a display’s name is left, by Escape, by Cancel or by saving, the keyboard is back on Rename', async () => {
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    const row = () => [...host.querySelectorAll('li')][1]!
    const field = () => row().querySelector<HTMLInputElement>('input[aria-label="Display name"]')
    const inRow = (label: string) => [...row().querySelectorAll('button')].find((b) => b.textContent === label)!
    for (const leave of ['Escape', 'Cancel', 'Save']) {
      await act(async () => inRow('Rename').click())
      expect([leave, document.activeElement === field()]).toEqual([leave, true])
      // The name is chosen, so that what is typed takes its place
      expect([field()!.selectionStart, field()!.selectionEnd]).toEqual([0, 'Kitchen TV'.length])
      if (leave === 'Escape') await act(async () => void field()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      else await act(async () => inRow(leave).click())
      expect([leave, field(), document.activeElement === inRow('Rename')]).toEqual([leave, null, true])
    }
    expect(calls.map((c) => c.fn)).toEqual(['displays:rename'])
  })

  test('a display whose browser’s pairing has ended is said to be not paired, and not when it was last open', async () => {
    watched['displays:list'] = [
      { ...DISPLAYS[0]!, paired: true },
      { ...DISPLAYS[1]!, paired: false, push: false },
    ]
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    const said = [...host.querySelectorAll('ul.rows')[0]!.querySelectorAll('li')].map((li) => [
      li.querySelector('.row-name')!.textContent,
      li.querySelector('.row-sub')!.textContent,
    ])
    expect(said).toEqual([
      ['Chrome on LinuxThis display', 'Open now'],
      ['Kitchen TVNot paired', 'Shows nothing until its browser is paired again'],
    ])
    // It can still be named and forgotten
    expect([...host.querySelectorAll('ul.rows')[0]!.querySelectorAll('li')][1]!.textContent).toContain('RenameForget')
  })

  test('another display says how long ago it was last open', async () => {
    watched['displays:list'] = [
      { ...DISPLAYS[0]!, paired: true },
      { ...DISPLAYS[1]!, paired: true, lastSeenAt: Date.now() - 6 * 60_000 },
    ]
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    const said = [...host.querySelectorAll('ul.rows')[0]!.querySelectorAll('li')].map((li) => li.querySelector('.row-sub')!.textContent)
    expect(said).toEqual(['Open now', 'Last open 6 min ago'])
  })

  test('another display that has the site open and in view is said to be open now, as this one is', async () => {
    const { learnTakes } = await import('./lib')
    learnTakes(['displays.screens'])
    watched['displays:list'] = [
      { ...DISPLAYS[0]!, paired: true },
      { ...DISPLAYS[1]!, paired: true, lastSeenAt: Date.now() - 20_000 },
    ]
    const awake = (until: number | null) => [
      { id: 'display-1', awakeUntil: null },
      { id: 'display-2', awakeUntil: until },
    ]
    const { Displays } = await import('./settings')
    const said = () => [...host.querySelectorAll('ul.rows')[0]!.querySelectorAll('li')].map((li) => li.querySelector('.row-sub')!.textContent)
    watched['displays:screens'] = awake(Date.now() + 60_000)
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    expect(said()).toEqual(['Open now', 'Open now'])
    await act(async () => root.unmount())
    host.remove()
    // Hidden or closed a moment ago, it is not
    watched['displays:screens'] = awake(null)
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    expect(said()).toEqual(['Open now', 'Last open just now'])
    learnTakes([])
  })

  test('before a display is forgotten, the owner is told what goes with the pairing of the browser it is', async () => {
    const asked: (string | null)[] = []
    const row = { role: 'owner', pairedAt: 0, lastSeenAt: 0, invitedBy: null }
    // The kitchen's browser paired a screen and added a machine, from which the browser being read on was paired
    watched['sessions:list'] = [
      { ...row, id: 'session-1', mine: true, displays: [{ id: 'display-1', name: 'Chrome on Linux' }], along: { browsers: [], machines: [] } },
      {
        ...row,
        id: 'session-2',
        mine: false,
        displays: [{ id: 'display-2', name: 'Kitchen TV' }],
        along: { browsers: ['session-3', 'session-1'], machines: ['machine-2'] },
      },
    ]
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    const forget = async (row: number) => {
      await act(async () => [...host.querySelectorAll('ul.rows')[0]!.querySelectorAll('li')][row]!.querySelectorAll('button')[1]!.click())
      asked.push(question())
      await answer(false)
    }
    await forget(1)
    await forget(0)
    expect(asked).toEqual([
      'Forget “Kitchen TV”? Its browser is signed out, and has to be paired again before it can be used. Pages open on it stop working, usually at once. The display leaves this list, and its name and its settings go with it. 2 paired browsers and 1 machine came from it, and are ended with it. This browser is one of them.',
      'Forget this display? This browser is signed out, and has to be paired again before it can be used. The display leaves this list, and its name and its settings go with it.',
    ])
    expect(calls).toEqual([])
  })

  test('and what is said of that follows the lists for as long as the question is open', async () => {
    const row = { role: 'owner', pairedAt: 0, lastSeenAt: 0, invitedBy: null }
    const list = (along: { browsers: string[]; machines: string[] }) => [
      { ...row, id: 'session-1', mine: true, displays: [{ id: 'display-1', name: 'Chrome on Linux' }], along: { browsers: [], machines: [] } },
      { ...row, id: 'session-2', mine: false, displays: [{ id: 'display-2', name: 'Kitchen TV' }], along },
    ]
    watched['sessions:list'] = list({ browsers: [], machines: [] })
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Forget Kitchen TV"]')!.click())
    expect(question()).toMatch(/its settings go with it\.$/)
    watched['sessions:list'] = list({ browsers: ['session-3'], machines: ['machine-2'] })
    await act(async () => root.render(createElement(Displays, { thisDisplay: 'display-1' })))
    expect(question()).toMatch(/its settings go with it\. 1 paired browser and 1 machine came from it, and are ended with it\.$/)
    await answer(false)
    expect(calls).toEqual([])
  })

  test('and what a browser that signed itself out let in, which goes when the display it was is forgotten', async () => {
    watched['displays:list'] = [
      { ...DISPLAYS[0]!, paired: true },
      { ...DISPLAYS[1]!, paired: false, push: false },
    ]
    watched['sessions:list'] = [
      {
        role: 'owner',
        pairedAt: 0,
        lastSeenAt: 0,
        invitedBy: null,
        id: 'session-1',
        mine: true,
        displays: [{ id: 'display-1', name: 'Chrome on Linux' }],
        along: { browsers: [], machines: [] },
      },
    ]
    watched['sessions:leftBehind'] = [{ display: 'display-2', along: { browsers: ['session-3'], machines: ['machine-2'] } }]
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    await act(async () => [...host.querySelectorAll('ul.rows')[0]!.querySelectorAll('li')][1]!.querySelectorAll('button')[1]!.click())
    expect(question()).toBe(
      'Forget “Kitchen TV”? Its browser is no longer paired, so nothing is open on it. The display leaves this list, and its name and its settings go with it. 1 paired browser and 1 machine came from it, and are ended with it.',
    )
    await answer(false)
    expect(calls).toEqual([])
  })

  test('a screen that is locked to a page is not said to open every page', async () => {
    const { Settings } = await import('./settings')
    const lockedTo = { id: 'page-2', slug: 'board', title: 'Board' }
    await show(createElement(Settings, { user: 'user-1', owner: false, display: { ...mine, lockedTo }, onSignOut: vi.fn() }))
    expect(host.textContent).toContain('This display is locked to “Board”: it keeps to that page')
    expect(host.textContent).toContain('Paired as a screenUnlocked, it can open every page and answer on it.')
  })

  test('a screen may name itself and sign itself out, and is offered nothing of the owner’s', async () => {
    const onSignOut = vi.fn()
    const { Settings } = await import('./settings')
    await show(createElement(Settings, { user: 'user-1', owner: false, display: mine, onSignOut }))
    // What can be pressed to do something; a why button only shows words that are there already
    expect([...host.querySelectorAll('button:not(.why)')].map((b) => b.textContent)).toEqual(['Rename', 'Sign out'])
    expect(host.textContent).toContain('Paired as a screenThis browser can open every page and answer on it.')
    for (const theOwners of ['Download the records', 'Erase everything', 'Forget', 'Add a display']) expect(host.textContent).not.toContain(theOwners)
    await press('Rename')
    await type(host.querySelector('input[aria-label="Display name"]') as HTMLInputElement, 'Kitchen TV')
    await press('Save')
    await press('Sign out')
    expect(calls).toEqual([{ fn: 'displays:rename', args: { displayId: 'display-1', name: 'Kitchen TV' } }])
    expect(onSignOut).toHaveBeenCalledOnce()
  })
})

describe('the switch that opens a display to agents or closes it', () => {
  const ROWS = [
    { ...DISPLAYS[0]!, agents: true },
    { ...DISPLAYS[1]!, agents: false },
  ]
  const switches = () =>
    [...host.querySelectorAll<HTMLInputElement>('input[role="switch"]')].filter((i) => i.closest('label')?.textContent?.includes('Open to agents'))

  test('is offered only once the backend names it, to the owner on every display, and says which are closed', async () => {
    const { learnTakes } = await import('./lib')
    learnTakes([])
    watched['displays:list'] = ROWS
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    expect(switches()).toHaveLength(0)
    expect(host.textContent).not.toContain('Closed to agents')
    await act(async () => learnTakes(['displays.allowAgents']))
    expect(switches().map((i) => i.checked)).toEqual([true, false])
    // What it does is said in words, and not only to a pointer that rests on it
    expect(switches()[0]!.closest('label')!.querySelector('.switch-sub')!.textContent).toBe(
      'Whether agents may show pages and send notifications here. A page already open here stays as it is.',
    )
    // Each named with its display, for whoever hears it
    expect(switches().map((i) => i.getAttribute('aria-label'))).toEqual(['Open to agents, Chrome on Linux', 'Open to agents, Kitchen TV'])
    expect(host.textContent).toContain('Closed to agents')
    await act(async () => switches()[1]!.click())
    expect(calls).toContainEqual({ fn: 'displays:allowAgents', args: { displayId: 'display-2', allowed: true } })
    // And taken away again where the backend stops naming it
    await act(async () => learnTakes([]))
    expect(switches()).toHaveLength(0)
  })

  test('says that what was pressed waits while It cannot be reached', async () => {
    const { learnTakes } = await import('./lib')
    learnTakes(['displays.allowAgents'])
    const { connectionBy, Toasts, WAITS } = await import('./notifications')
    connectionBy(() => false)
    answers['displays:allowAgents'] = () => new Promise(() => {})
    try {
      watched['displays:list'] = ROWS
      const { Displays } = await import('./settings')
      await show(createElement('div', null, createElement(Displays, { thisDisplay: 'display-1' }), createElement(Toasts)))
      await act(async () => switches()[1]!.click())
      await act(async () => new Promise((r) => setTimeout(r, 850)))
      expect([...host.querySelectorAll('.toast')].map((t) => t.textContent)).toEqual([WAITS])
    } finally {
      delete answers['displays:allowAgents']
      connectionBy(() => true)
      learnTakes([])
    }
  })

  test('shows what was pressed until It has answered, and pressed again it is taken back', async () => {
    const { learnTakes } = await import('./lib')
    learnTakes(['displays.allowAgents'])
    const waiting: (() => void)[] = []
    answers['displays:allowAgents'] = () => new Promise<void>((answer) => waiting.push(answer))
    watched['displays:list'] = ROWS
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    await act(async () => switches()[0]!.click())
    expect([switches()[0]!.checked, switches()[0]!.getAttribute('aria-checked')]).toEqual([false, 'false'])
    await act(async () => switches()[0]!.click())
    expect(switches()[0]!.checked).toBe(true)
    expect(calls.filter((c) => c.fn === 'displays:allowAgents').map((c) => c.args.allowed)).toEqual([false, true])
    for (const answer of waiting) await act(async () => answer())
    expect(switches()[0]!.checked).toBe(true)
    learnTakes([])
  })

  test('is offered to a screen for itself', async () => {
    const { learnTakes } = await import('./lib')
    learnTakes(['displays.allowAgents'])
    const { Settings } = await import('./settings')
    await show(createElement(Settings, { user: 'user-1', owner: false, display: ROWS[0]!, onSignOut: vi.fn() }))
    expect(switches()).toHaveLength(1)
    await act(async () => switches()[0]!.click())
    expect(calls).toContainEqual({ fn: 'displays:allowAgents', args: { displayId: 'display-1', allowed: false } })
    learnTakes([])
  })
})

describe('locking a display to a page from the Displays page', () => {
  test('the owner locks a display to one of the pages, and unlocks it, and a locked display says to which page', async () => {
    const { learnTakes } = await import('./lib')
    learnTakes(['displays.lock'])
    watched['displays:list'] = [
      { ...DISPLAYS[0]!, lockedTo: null },
      { ...DISPLAYS[1]!, lockedTo: { id: 'page-2', slug: 'board', title: 'Board' } },
    ]
    watched['artifacts:list'] = [
      { id: 'page-1', slug: 'plan', title: 'Plan', version: 1 },
      // By its own title, as where its workspace, whose name the lock has, is archived: the row has one name for it
      { id: 'page-2', slug: 'board', title: 'A board', version: 2 },
      { id: 'page-3', slug: 'draft', title: 'Draft', version: null },
    ]
    answers['displays:lock'] = () => ({ revoked: false })
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    const rows = [...host.querySelectorAll('ul.rows')[0]!.querySelectorAll('li')]
    const picks = rows.map((li) => li.querySelector<HTMLSelectElement>('label.lock-pick select')!)
    const said = () => picks.map((one) => [one.value, [...one.options].map((o) => o.textContent)])
    // A menu nobody has touched holds the one page it stands at, and no line for each of the others
    expect(said()).toEqual([
      ['', ['No page']],
      ['page-2', ['No page', 'Board']],
    ])
    // They are in it before the browser opens it for a press, and as the keys or a screen reader come to it. A page
    // with nothing published yet is no page to lock to
    picks[0]!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(said()).toEqual([
      ['', ['No page', 'Plan', 'A board']],
      ['page-2', ['No page', 'Board']],
    ])
    picks[1]!.focus()
    expect(said()[1]).toEqual(['page-2', ['No page', 'Plan', 'Board']])
    expect(picks.map((one) => one.getAttribute('aria-label'))).toEqual(['Locked to, Chrome on Linux', 'Locked to, Kitchen TV'])
    expect(rows[1]!.querySelector('.row-name')!.textContent).toBe('Kitchen TV')
    expect(rows[1]!.querySelector('.row-sub')!.textContent).toMatch(/^Last open .+ · Locked to “Board”$/)
    const choose = (one: HTMLSelectElement, value: string) =>
      act(async () => {
        one.value = value
        one.dispatchEvent(new Event('change', { bubbles: true }))
      })
    await choose(picks[0]!, 'page-1')
    // Locked, with what it had open elsewhere not stopped just yet: said in so many words
    expect(host.textContent).toContain('A page this display had open elsewhere stops working as soon as It can reach')
    await choose(picks[1]!, '')
    expect(calls).toEqual([
      { fn: 'displays:lock', args: { displayId: 'display-1', artifactId: 'page-1' } },
      { fn: 'displays:unlock', args: { displayId: 'display-2' } },
    ])
    learnTakes([])
  })

  test('a display whose lock ended as its page was deleted says so to the owner, who can lock it anew, and not beside what this display says itself', async () => {
    const { learnTakes } = await import('./lib')
    learnTakes(['displays.lock'])
    watched['displays:list'] = [
      { ...DISPLAYS[0]!, lockedTo: null, lockEnded: true },
      { ...DISPLAYS[1]!, lockedTo: null, lockEnded: true },
    ]
    watched['artifacts:list'] = []
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    const subs = [...host.querySelectorAll('ul.rows')[0]!.querySelectorAll('.row-sub')].map((el) => el.textContent)
    expect(subs[0]).toBe('Open now')
    expect(subs[1]).toMatch(/^Last open .+ · Its page was deleted, so it is not locked any more$/)
    learnTakes([])
  })

  test('what was named, locked and switched here while the same was changed elsewhere is let go of, and that is said over the screen and not as a refusal in the row', async () => {
    const { learnTakes, learnClock, readClocks } = await import('./lib')
    const { TAKES } = await import('@it/protocol')
    const { Toasts } = await import('./notifications')
    learnTakes([TAKES.displayLock, TAKES.agentsSwitch, TAKES.changeOver])
    learnClock(Date.now(), { sent: readClocks(), back: readClocks() })
    watched['displays:list'] = [{ ...DISPLAYS[1]!, agents: false, lockedTo: { id: 'page-1', slug: 'plan', title: 'Plan' } }]
    watched['artifacts:list'] = [{ id: 'page-1', slug: 'plan', title: 'Plan', version: 1 }]
    const meanwhile = (more = {}) => Promise.reject(new ConvexError({ code: 'conflict', message: 'No.', meanwhile: true, ...more }))
    answers['displays:rename'] = answers['displays:allowAgents'] = () => meanwhile()
    answers['displays:unlock'] = () => meanwhile({ locked: true })
    const { Displays } = await import('./settings')
    await show(createElement('div', null, createElement(Displays, { thisDisplay: 'display-1' }), createElement(Toasts)))
    const last = () => [...document.querySelectorAll('.toast-text')].at(-1)?.textContent
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Rename Kitchen TV"]')!.click())
    await type(host.querySelector<HTMLInputElement>('input[aria-label="Display name"]')!, 'Hall')
    await press('Save')
    expect(last()).toBe('“Kitchen TV” was named on another screen meanwhile, and keeps that name and not “Hall”.')
    expect(host.querySelector('input[aria-label="Display name"]')).toBeNull()
    const pick = host.querySelector<HTMLSelectElement>('label.lock-pick select')!
    await act(async () => {
      pick.value = ''
      pick.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(last()).toBe('“Kitchen TV” was locked to another page on another screen meanwhile, and stays locked to it.')
    expect(pick.value).toBe('page-1')
    const agents = host.querySelector<HTMLInputElement>('input[aria-label^="Open to agents"]')!
    await act(async () => agents.click())
    expect(last()).toBe('“Kitchen TV” was closed to agents on another screen meanwhile, and stays closed.')
    expect([agents.checked, host.querySelector('.row-error')]).toEqual([false, null])
    expect(calls).toEqual([
      { fn: 'displays:rename', args: { displayId: 'display-2', name: 'Hall', over: 'Kitchen TV' } },
      { fn: 'displays:unlock', args: { displayId: 'display-2', over: 'page-1' } },
      { fn: 'displays:allowAgents', args: { displayId: 'display-2', allowed: true, madeAt: expect.any(Number), madeWithin: expect.any(Number) } },
    ])
    learnTakes([])
  })

  test('the page chosen is shown from the choosing, as on its way until It has answered, and what locking does is said in words', async () => {
    const { learnTakes } = await import('./lib')
    learnTakes(['displays.lock'])
    watched['displays:list'] = [{ ...DISPLAYS[0]!, lockedTo: null }]
    watched['artifacts:list'] = [
      { id: 'page-1', slug: 'plan', title: 'Plan', version: 1 },
      { id: 'page-2', slug: 'board', title: 'Board', version: 2 },
    ]
    const waiting: ((said: unknown) => void)[] = []
    answers['displays:lock'] = () => new Promise((resolve) => waiting.push(resolve))
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    const pick = host.querySelector<HTMLSelectElement>('label.lock-pick select')!
    const stands = () => [pick.value, pick.closest('label')!.querySelector('.switch-text')!.firstChild!.textContent]
    const choose = (value: string) =>
      act(async () => {
        pick.focus()
        pick.value = value
        pick.dispatchEvent(new Event('change', { bubbles: true }))
      })
    expect(pick.closest('label')!.querySelector('.switch-sub')!.textContent).toBe(
      'Keeps the display to one page, also after its browser was closed and opened again. Agents show no other there.',
    )
    await choose('page-1')
    expect(stands()).toEqual(['page-1', 'Locking to…'])
    // Another chosen meanwhile is the one shown, also once the first has been answered
    await choose('page-2')
    await act(async () => waiting[0]!({ revoked: true }))
    expect(stands()).toEqual(['page-2', 'Locking to…'])
    await act(async () => waiting[1]!({ revoked: true }))
    // Answered, it shows how the display stands, which the list says
    expect(stands()).toEqual(['', 'Locked to'])
    learnTakes([])
  })
})

describe('the page a display is locked to, in a menu nobody has touched', () => {
  const now = Date.now()
  const page = (id: string, title: string, agent: string) => ({ id, slug: id, title, version: 1, agent, machine: 'desk', updatedAt: now })
  const LOCKED = { ...DISPLAYS[1]!, lockedTo: { id: 'page-2', slug: 'page-2', title: 'Board' } }
  const menu = () => {
    const pick = host.querySelector<HTMLSelectElement>('label.lock-pick select')!
    return [pick.value, [...pick.options].map((o) => o.textContent)]
  }
  const shows = async (pages: unknown[], display: unknown = LOCKED) => {
    const { learnTakes } = await import('./lib')
    learnTakes(['displays.lock'])
    watched['displays:list'] = [display]
    watched['artifacts:list'] = pages
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    return () => learnTakes([])
  }

  test('is said as it is with all of them in it: told apart from one that shares its name', async () => {
    const over = await shows([page('page-1', 'Board', 'codex'), page('page-2', 'Board', 'claude-code'), page('page-3', 'Plan', 'codex')])
    const [, closed] = menu()
    await act(async () => host.querySelector<HTMLSelectElement>('label.lock-pick select')!.focus())
    const [, open] = menu()
    expect(closed).toHaveLength(2)
    expect(closed![1]).toMatch(/^Board · Claude Code · desk · /)
    expect(open).toContain(closed![1])
    expect(open).toHaveLength(4)
    over()
  })

  test('is there though the list of pages does not have it: the menu never stands at No page while the display is locked', async () => {
    const over = await shows([page('page-1', 'Plan', 'codex')])
    expect(menu()).toEqual(['page-2', ['No page', 'Board']])
    await act(async () => host.querySelector<HTMLSelectElement>('label.lock-pick select')!.focus())
    expect(menu()).toEqual(['page-2', ['No page', 'Plan', 'Board']])
    over()
  })

  test('goes with a rename, and with a lock that ended as its page was deleted', async () => {
    const over = await shows([page('page-1', 'Plan', 'codex'), page('page-2', 'Board', 'codex')])
    expect(menu()).toEqual(['page-2', ['No page', 'Board']])
    const { Displays } = await import('./settings')
    const stands = (display: unknown) => {
      watched['displays:list'] = [display]
      return act(async () => root.render(createElement(Displays, { thisDisplay: 'display-1' })))
    }
    await stands({ ...LOCKED, lockedTo: { ...LOCKED.lockedTo, title: 'Whiteboard' } })
    expect(menu()).toEqual(['page-2', ['No page', 'Whiteboard']])
    await stands({ ...LOCKED, lockedTo: null, lockEnded: true })
    expect(menu()).toEqual(['', ['No page']])
    over()
  })
})

describe('a name another display has', () => {
  test('is refused in the person’s own words, with the name they typed', async () => {
    answers['displays:rename'] = () => {
      throw new ConvexError({ code: 'conflict', message: 'Another display already has that name. Pick another name.', nameTaken: true })
    }
    const { Settings } = await import('./settings')
    await show(createElement(Settings, { user: 'user-1', owner: false, display: DISPLAYS[0]!, onSignOut: vi.fn() }))
    await press('Rename')
    await type(host.querySelector('input[aria-label="Display name"]') as HTMLInputElement, ' Kitchen TV ')
    await press('Save')
    expect(host.textContent).toContain('Another display is already called Kitchen TV. Pick another name.')
  })

  test('on the Displays page, is said under the display that was being named, and nowhere else', async () => {
    answers['displays:rename'] = () => {
      throw new ConvexError({ code: 'conflict', message: 'Another display already has that name. Pick another name.', nameTaken: true })
    }
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    const kitchen = () => [...host.querySelectorAll('ul.rows')[0]!.querySelectorAll(':scope > li')][1]!
    await act(async () => [...kitchen().querySelectorAll('button')].find((b) => b.textContent === 'Rename')!.click())
    await type(kitchen().querySelector('input[aria-label="Display name"]') as HTMLInputElement, 'chrome on linux')
    await act(async () => [...kitchen().querySelectorAll('button')].find((b) => b.textContent === 'Save')!.click())
    expect([...host.querySelectorAll('[role="alert"]')].map((e) => [e.closest('li') === kitchen(), e.textContent])).toEqual([
      [true, 'Another display is already called chrome on linux. Pick another name.'],
    ])
    // The field stays open, beside what was said of it
    expect(kitchen().querySelector('input[aria-label="Display name"]')).not.toBeNull()
    // Given up, it takes what was said of it along
    await act(async () => [...kitchen().querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!.click())
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })
})

describe('notifications that this browser blocks for It', () => {
  test('its switches say so, and turned on, say what stands in the way and what to do, under the switch that was pressed', async () => {
    pushes = 'denied'
    pushAnswer = 'Blocked in this browser’s settings'
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    const mine = [...host.querySelectorAll('ul.rows')[0]!.querySelectorAll(':scope > li')][0]!
    const notifications = mine.querySelector<HTMLInputElement>('input[aria-label="Notifications, Chrome on Linux"]')!
    expect(notifications.closest('label')!.textContent).toBe('NotificationsBlocked in this browser’s settings')
    await act(async () => notifications.click())
    expect(pushAsked).toEqual(['on'])
    expect([...host.querySelectorAll('[role="alert"]')].map((e) => [e.closest('li') === mine, e.textContent])).toEqual([
      [true, 'Notifications are blocked for It in this browser’s settings. Allow them there, then turn this on again.'],
    ])
  })

  test('as the browser’s question answered no says that, and any other word is said as it is', async () => {
    pushes = 'ready'
    watched['machines:list'] = []
    const { Settings } = await import('./settings')
    await show(createElement(Settings, { user: 'user-1', owner: true, display: DISPLAYS[0]!, onSignOut: () => {}, starting: true }))
    const notify = () =>
      [...host.querySelectorAll<HTMLInputElement>('input[role="switch"]')].find((i) => i.closest('label')?.textContent === 'Notifications on this display')!
    pushAnswer = 'Not allowed'
    await act(async () => notify().click())
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(
      'The browser was not allowed to show notifications. Allow them for It when it asks, or in its settings, then turn this on again.',
    )
    pushAnswer = 'Could not turn on notifications'
    await act(async () => notify().click())
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('Notifications could not be turned on. Try again in a moment.')
    // In the row of the switch that was pressed, and not under the whole group
    expect(host.querySelector('[role="alert"]')!.closest('li')).toBe(notify().closest('li'))
  })
})

describe('the pages a display can be locked to', () => {
  test('are each told apart where two share a title, by their app, machine and age, and by title alone otherwise', async () => {
    const { lockChoices } = await import('./settings')
    const now = Date.UTC(2026, 11, 1, 12)
    const page = (id: string, title: string, agent: string, machine: string, ago: number) => ({ id, title, version: 1, agent, machine, updatedAt: now - ago })
    expect(
      lockChoices(
        [
          page('p1', 'Pricing', 'codex', 'the laptop', 5 * 60_000),
          page('p2', 'Pricing', 'claude-code', 'the studio', 2 * 86_400_000),
          page('p3', 'Bills', 'codex', 'the laptop', 60_000),
        ],
        now,
      ).map((c) => c.said),
    ).toEqual(['Pricing · Codex · the laptop · 5 min ago', 'Pricing · Claude Code · the studio · 2 d ago', 'Bills'])
  })

  test('go by the names their cards have: the page a workspace shows by the workspace’s own', async () => {
    const { learnTakes } = await import('./lib')
    learnTakes(['displays.lock', 'workspaces'])
    watched['displays:list'] = [{ ...DISPLAYS[0]!, lockedTo: null }]
    watched['artifacts:list'] = [
      { id: 'page-1', slug: 'trip', title: 'Trip plan', version: 1, workspace: 'w1', face: true },
      { id: 'page-2', slug: 'costs', title: 'Costs', version: 1, workspace: 'w1' },
    ]
    watched['workspaces:list'] = [{ key: 'w1', title: 'Plan a week in Lisbon' }]
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    await act(async () => host.querySelector<HTMLSelectElement>('label.lock-pick select')!.focus())
    expect([...host.querySelector<HTMLSelectElement>('label.lock-pick select')!.options].map((o) => o.textContent)).toEqual([
      'No page',
      'Plan a week in Lisbon',
      'Costs',
    ])
    learnTakes([])
  })
})

/** What the door answers a browser that asks for its token while it is paired. */
const PAIRED = { token: 'a-token', expiresIn: 300, user: 'user-1', session: 'session-1', role: 'owner' }

describe('erasing everything', () => {
  // The browser knows itself to be paired, as it does wherever Settings is shown
  beforeEach(async () => {
    vi.stubGlobal('fetch', async () => Response.json(PAIRED))
    await (await import('./session')).recheck()
  })

  test('it is asked of the backend only once the phrase is typed, for the person who confirmed, and then this browser’s session is ended', async () => {
    const asked: unknown[] = []
    let paired = true
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, init: RequestInit) => {
        asked.push(path === '/api/mutation' ? JSON.parse(init.body as string) : path)
        if (path === '/api/mutation') paired = false
        if (path === '/session/end') return new Response('{"ok":true}', { status: 200 })
        // Once everything is erased the session is ended, and from then on this browser is given no token
        return path === '/session/token' && !paired ? new Response('{}', { status: 401 }) : Response.json({ ...PAIRED, status: 'success', value: null })
      }),
    )
    // What the site keeps in this browser: which display it is, a click not yet sent, a sign-out token, and what was chosen here
    localStorage.setItem('it.display', 'a-display-key-000001')
    localStorage.setItem('it.outbox.user-1.page-1.click-0001', JSON.stringify({ user: 'user-1', envelope: { payload: '{"typed":"private"}' }, at: Date.now() }))
    localStorage.setItem('it.signout', JSON.stringify({ user: 'user-1', token: 'sign-out-token', raisesTo: 1, display: 'display-1' }))
    localStorage.setItem('it.pushAsked', 'yes')
    sessionStorage.setItem('it.shownAt.user-1', '7')
    localStorage.setItem('another-programs', 'kept')
    const { Settings } = await import('./settings')
    await show(createElement(Settings, { user: 'user-1', owner: true, display: DISPLAYS[0]!, onSignOut: () => {} }))
    // The row opens a dialog, which says in two sentences what is removed and what it takes to use It again
    expect(document.querySelector('input[aria-label="Type erase everything to confirm"]')).toBeNull()
    await press('Erase')
    const said = document.querySelector('[role="dialog"]')!.textContent
    expect(said).toContain('This removes every page, its files and every record of them, and signs out every display and machine. It cannot be undone.')
    expect(said).toContain('Afterwards, run it setup to use It again.')
    expect(said).not.toMatch(/this machine|this computer/)
    const erase = () => button('Erase everything') as HTMLButtonElement
    const phrase = document.querySelector('input[aria-label="Type erase everything to confirm"]') as HTMLInputElement
    expect(erase().disabled).toBe(true)
    await type(phrase, 'erase')
    expect(erase().disabled).toBe(true)
    await type(phrase, 'Erase everything ')
    expect(erase().disabled).toBe(false)
    await press('Erase everything')
    // Asked for in a request of its own once It has said that it is there, and never of the connection, which would keep it and ask again
    expect(calls).toEqual([])
    const erasing = { path: 'account:requestDeletion', args: { confirm: 'erase everything', user: 'user-1' }, format: 'json' }
    // Its session is ended by name, then it asks what this browser is now, and told that it is not paired it has the cookie cleared again
    expect(asked).toEqual(['/', erasing, '/session/end', '/session/token', '/session/end'])
    // And the browser that asked for the erasing keeps nothing of It's from that moment, but the name of the session whose cookie is to be cleared
    expect([...Object.keys(localStorage), ...Object.keys(sessionStorage)].sort()).toEqual(['another-programs', 'it.cookies'])
  })

  test('it is asked as every other step that cannot be undone is, with the step and Cancel along the foot, and Cancel erases nothing and keeps nothing typed', async () => {
    const { Settings } = await import('./settings')
    await show(createElement(Settings, { user: 'user-1', owner: true, display: DISPLAYS[0]!, onSignOut: () => {} }))
    await press('Erase')
    const foot = () => [...document.querySelectorAll<HTMLButtonElement>('.modal-panel.asking .modal-actions button')]
    const phrase = () => document.querySelector('input[aria-label="Type erase everything to confirm"]') as HTMLInputElement
    expect(foot().map((b) => [b.textContent, b.className])).toEqual([
      ['Erase everything', 'danger solid'],
      ['Cancel', ''],
    ])
    expect(document.activeElement).toBe(phrase())
    await type(phrase(), 'erase everything')
    await act(async () => foot()[1]!.click())
    expect(document.querySelector('.modal-panel')).toBeNull()
    expect(calls).toEqual([])
    await press('Erase')
    expect([phrase().value, foot()[0]!.disabled]).toEqual(['', true])
  })

  test('when the backend refuses, nothing is ended here and the person is told what it said', async () => {
    const door = vi.fn(async (path: string) =>
      Response.json(
        path === '/api/mutation'
          ? { status: 'error', errorMessage: 'Uncaught ConvexError', errorData: { code: 'conflict', message: 'Nothing was erased.' } }
          : PAIRED,
      ),
    )
    vi.stubGlobal('fetch', door)
    const { Settings } = await import('./settings')
    const { isLeaving } = await import('./lib')
    await show(createElement(Settings, { user: 'user-1', owner: true, display: DISPLAYS[0]!, onSignOut: () => {} }))
    await press('Erase')
    await type(document.querySelector('input[aria-label="Type erase everything to confirm"]') as HTMLInputElement, 'erase everything')
    await press('Erase everything')
    expect(document.querySelector('.modal-panel [role="alert"]')!.textContent).toBe('Nothing was erased.')
    expect(door.mock.calls.map(([path]) => path)).not.toContain('/session/end')
    // The site is not left believing this browser is on its way out
    expect(isLeaving()).toBe(false)
  })

  /** Presses it with the door as it is given, and answers what is said in the dialog then. */
  const eraseWith = async (door: (path: string) => Promise<Response>) => {
    vi.stubGlobal('fetch', vi.fn(door))
    const { Settings } = await import('./settings')
    await show(createElement(Settings, { user: 'user-1', owner: true, display: DISPLAYS[0]!, onSignOut: () => {} }))
    await press('Erase')
    await type(document.querySelector('input[aria-label="Type erase everything to confirm"]') as HTMLInputElement, 'erase everything')
    await press('Erase everything')
    return document.querySelector('[role="alert"]')?.textContent
  }

  const escapes = () => act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  const cross = () => act(async () => document.querySelector<HTMLButtonElement>('.modal-close')!.click())
  const open = () => document.querySelector('.modal-panel') !== null
  const waits = (ms: number) => act(async () => new Promise((r) => setTimeout(r, ms)))

  test.each([
    ['Cancel', () => press('Cancel')],
    ['Escape', escapes],
    ['the cross', cross],
  ])('closed by %s while It is still being looked for, nothing is erased, and nothing is said of it', async (_how, close) => {
    const { isLeaving } = await import('./lib')
    let found!: (said: Response) => void
    const asked: string[] = []
    await eraseWith((path) => {
      asked.push(path)
      return path === '/' ? new Promise((r) => (found = r)) : Promise.resolve(Response.json(PAIRED))
    })
    // It says what is under way once that has taken a moment, and that it can be stopped
    await waits(750)
    expect(document.querySelector('.modal-panel [role="status"]')!.textContent).toBe('Trying to reach It. Cancel still stops this.')
    await close()
    expect(open()).toBe(false)
    await act(async () => found(new Response()))
    await waits(20)
    expect(asked).not.toContain('/api/mutation')
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(isLeaving()).toBe(false)
  })

  test('once it has gone to It, the dialog says that it can be stopped no more, and is not closed until It has answered', async () => {
    let lose!: (why: Error) => void
    await eraseWith((path) => (path === '/api/mutation' ? new Promise((_, reject) => (lose = reject)) : Promise.resolve(Response.json(PAIRED))))
    await waits(750)
    expect(document.querySelector('.modal-panel [role="status"]')!.textContent).toBe('Asked of It, which has not answered yet. This can no longer be stopped.')
    expect(button('Cancel')!.ariaDisabled).toBe('true')
    await press('Cancel')
    await escapes()
    await cross()
    await act(async () => document.querySelector<HTMLElement>('.modal-overlay')!.click())
    expect(open()).toBe(true)
    // Given up on, it is not said that nothing was erased, and the dialog can be closed again
    await act(async () => lose(new TypeError('Failed to fetch')))
    expect(document.querySelector('.modal-panel [role="alert"]')!.textContent).toBe(
      'It stopped answering, so it is not known whether everything was erased. Look again when It is back.',
    )
    await press('Cancel')
    expect(open()).toBe(false)
  })

  test('while It cannot be reached nothing is asked for, the dialog says so at once, and nothing is asked for once It is back', async () => {
    const door = vi.fn(async (_path: string) => Response.json(PAIRED))
    await connectionTo(false)
    expect(await eraseWith(door)).toBe('Can’t reach It, so nothing was erased. Try again when It is back.')
    // It can be pressed again, or closed
    expect([(button('Erase everything') as HTMLButtonElement).disabled, button('Erase everything')!.ariaDisabled]).toEqual([false, null])
    await escapes()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await connectionTo(true)
    await act(async () => new Promise((r) => setTimeout(r, 20)))
    expect(calls).toEqual([])
    expect(door).not.toHaveBeenCalled()
  })

  test('over a connection that says it is there and carries nothing, nothing is asked for either', async () => {
    const door = vi.fn(async (_path: string): Promise<Response> => {
      throw new DOMException('The operation timed out.', 'TimeoutError')
    })
    expect(await eraseWith(door)).toBe('Can’t reach It, so nothing was erased. Try again when It is back.')
    expect(door.mock.calls.map(([path]) => path)).toEqual(['/'])
    expect(calls).toEqual([])
  })

  test('where It is lost before it has answered, it is not said that nothing was erased, since that is not known', async () => {
    const door = vi.fn(async (path: string) => {
      if (path === '/api/mutation') throw new TypeError('Failed to fetch')
      return Response.json(PAIRED)
    })
    expect(await eraseWith(door)).toBe('It stopped answering, so it is not known whether everything was erased. Look again when It is back.')
    expect(calls).toEqual([])
  })
})

describe('what It refuses of a display', () => {
  /** Holds what a function is asked until the test answers it, and gives back the answer to the last asking. */
  const holds = (fn: string) => {
    const last = { yes: (_v?: unknown) => {}, no: (_e: unknown) => {} }
    answers[fn] = () => new Promise((yes, no) => Object.assign(last, { yes, no }))
    return last
  }
  const said = () => host.querySelector('.row-error')?.textContent ?? null
  const shownHere = async () => {
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
  }
  const field = () => host.querySelector<HTMLInputElement>('input[aria-label="Display name"]')
  const rename = (name: string) => act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="Rename ${name}"]`)!.click())
  const save = () => act(async () => field()!.form!.requestSubmit())

  test('goes as the next thing is pressed, so that being refused again is seen', async () => {
    const { learnTakes } = await import('./lib')
    const { TAKES } = await import('@it/protocol')
    learnTakes([TAKES.agentsSwitch])
    watched['displays:list'] = [{ ...DISPLAYS[0]!, agents: true }]
    const asking = holds('displays:allowAgents')
    await shownHere()
    const flip = () => act(async () => host.querySelector<HTMLInputElement>('input[aria-label^="Open to agents"]')!.click())
    const refuse = () => act(async () => asking.no(new ConvexError({ code: 'rate_limited', message: 'Too many requests. Try again in a moment.' })))
    await flip()
    await refuse()
    expect(said()).toBe('Too many requests. Try again in a moment.')
    await flip()
    expect(said()).toBeNull()
    await refuse()
    expect(said()).toBe('Too many requests. Try again in a moment.')
    learnTakes([])
  })

  test('is said of a name only while the field it was typed in is there, and never of the next name typed', async () => {
    const asking = holds('displays:rename')
    const taken = () => act(async () => asking.no(new ConvexError({ code: 'conflict', message: 'Taken.', nameTaken: true })))
    await shownHere()
    await rename('Kitchen TV')
    await type(field()!, 'Study')
    await save()
    await taken()
    expect(said()).toBe('Another display is already called Study. Pick another name.')
    expect(field()!.value).toBe('Study')
    // Given up before It has answered, and refused then: nothing is said of it, nor as another is typed
    await save()
    await press('Cancel')
    await taken()
    expect([said(), field()]).toEqual([null, null])
    await rename('Kitchen TV')
    expect(said()).toBeNull()
    // And one that is taken only once another is being typed leaves what is typed as it is
    await type(field()!, 'Hall')
    await save()
    await press('Cancel')
    await rename('Kitchen TV')
    await type(field()!, 'Living ro')
    await act(async () => asking.yes())
    expect(field()?.value).toBe('Living ro')
  })
})

describe('downloading the records', () => {
  test('the browser is given a download link and the tab never reads the records', async () => {
    const href = `/session/export/${'a'.repeat(48)}`
    const fetch = vi.fn(async () => Response.json({ download: href }))
    vi.stubGlobal('fetch', fetch)
    const clicked: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this.getAttribute('href')!)
    })
    const { Settings } = await import('./settings')
    const { current } = await import('./session')
    await show(createElement(Settings, { user: 'user-1', owner: true, display: DISPLAYS[0]!, onSignOut: () => {} }))
    await press('Download the records')
    expect(fetch).toHaveBeenCalledWith(
      '/session/export/start',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'x-it-site': '1', 'content-type': 'application/json' },
        body: JSON.stringify({ session: current().session }),
      }),
    )
    expect(clicked).toEqual([href])
    expect(calls).toEqual([])
    expect(host.querySelector('[role="status"]')!.textContent).toContain('If the download fails, discard any partial file')
  })

  test('a refused export is explained and no download begins', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ error: 'This browser has been paired again.' }, { status: 409 }))
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const { Settings } = await import('./settings')
    await show(createElement(Settings, { user: 'user-1', owner: true, display: null, onSignOut: () => {} }))
    await press('Download the records')
    expect(click).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('This browser has been paired again.')
    expect(button('Download the records')!.ariaDisabled).toBeNull()
  })

  test('a download that cannot reach It says so in words, under its button, and not as the browser’s Failed to fetch', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch')
    })
    const { Settings } = await import('./settings')
    await show(createElement(Settings, { user: 'user-1', owner: true, display: null, onSignOut: () => {} }))
    await press('Download the records')
    const said = host.querySelector('[role="alert"]')!
    expect(said.textContent).toBe('Can’t reach It, so the download did not start. Try again when It is back.')
    // In the same group as the button, and not under the rest of the page
    expect(said.closest('section')).toBe(button('Download the records')!.closest('section'))
  })

  test.each([
    ['one word of the door’s own', () => Response.json({ error: 'foreign_origin' }, { status: 403 })],
    ['an empty answer, as of a server in front of It', () => new Response('', { status: 502 })],
    ['a page of such a server’s', () => new Response('<html><body>Bad gateway</body></html>', { status: 502 })],
    ['an answer cut off on its way', () => new Response('{"download":"/sess', { status: 200 })],
  ])('answered with %s, it is said in words a person can use', async (_, answered) => {
    vi.stubGlobal('fetch', async () => answered())
    const { Settings } = await import('./settings')
    await show(createElement(Settings, { user: 'user-1', owner: true, display: null, onSignOut: () => {} }))
    await press('Download the records')
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('The download could not start. Try again in a moment.')
    expect(button('Download the records')!.ariaDisabled).toBeNull()
  })

  test('not answered, it is said to be on its way, keeps nothing else from being pressed, and is given up on in the end', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      (_path: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))),
    )
    const { Settings } = await import('./settings')
    await show(createElement(Settings, { user: 'user-1', owner: true, display: null, onSignOut: () => {} }))
    button('Download the records')!.focus()
    await press('Download the records')
    expect(button('Download the records')!.ariaDisabled).toBe('true')
    const status = () => button('Download the records')!.closest('section')!.querySelector('p[role="status"]')?.textContent ?? null
    const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
    // An answer within a moment has no words before it
    expect(status()).toBeNull()
    await pass(1_000)
    expect(status()).toBe('Asked of It, which has not answered yet. The download starts once it does. Keep this tab open.')
    // Erasing everything is another thing, and is not kept from being done by it
    await press('Erase')
    await type(document.querySelector<HTMLInputElement>('#erase-confirm input')!, 'erase everything')
    expect((button('Erase everything') as HTMLButtonElement).disabled).toBe(false)
    await press('Cancel')
    await pass(30_000)
    expect([status(), host.querySelector('[role="alert"]')!.textContent, button('Download the records')!.ariaDisabled]).toEqual([
      null,
      'It did not answer, so the download did not start. Try again in a moment.',
      null,
    ])
  })

  test('leaving settings cancels a preparation that has not answered', async () => {
    let signal: AbortSignal | undefined
    vi.stubGlobal('fetch', (_path: string, init: RequestInit) => {
      signal = init.signal as AbortSignal
      return new Promise<Response>((_resolve, reject) => signal!.addEventListener('abort', () => reject(new Error('aborted'))))
    })
    const { Settings } = await import('./settings')
    await show(createElement(Settings, { user: 'user-1', owner: true, display: null, onSignOut: () => {} }))
    await press('Download the records')
    await act(async () => root.render(null))
    expect(signal!.aborted).toBe(true)
  })
})

describe('the owner’s Settings, where agents are started from Pages', () => {
  const NOW = Date.now()
  const studio = {
    id: 'm1',
    name: 'studio',
    lastSeenAt: NOW,
    connectorVersion: '0.2.0',
    runsIt: true,
    harnesses: [
      { id: 'claude-code', version: '2.1.4', addon: 'connected' },
      { id: 'codex', version: '0.167.0', addon: 'connected' },
    ],
    wanted: ['claude-code', 'codex'],
    starts: ['claude-code', 'codex'],
    folders: [{ path: '~/code/it', name: 'it', at: NOW }],
    startModels: { 'claude-code': { models: [{ id: 'opus', label: 'Claude Opus 5.5' }], efforts: ['low', 'high'] } },
  }
  const mine = { id: 'display-1', name: 'Desk', named: true, lastSeenAt: NOW, push: false }
  const settings = async (display = mine) => {
    const { Settings } = await import('./settings')
    watched['machines:list'] = [studio]
    await show(createElement(Settings, { user: 'user-1', owner: true, display, onSignOut: () => {}, starting: true }))
  }
  const control = (name: string) => host.querySelector(`.starts [data-menu="${name}"]`) as HTMLButtonElement
  const rows = () => [...document.querySelectorAll<HTMLElement>('.pop [data-row]')]
  const switchOf = (name: string) =>
    [...host.querySelectorAll('label.switch')].find((l) => l.querySelector('.row-name')?.textContent === name)?.querySelector('input') as
      | HTMLInputElement
      | undefined
  const kept = () => JSON.parse(localStorage.getItem('it.start.choices') ?? '{}')

  test('begins, under its heading, with what new pages start with: the composer’s own controls, which change what the composer remembers', async () => {
    await settings()
    const starts = host.querySelector('.starts') as HTMLElement
    expect(host.querySelector('.list-view > .list-head h1')!.textContent).toBe('Settings')
    expect(host.querySelector('.list-view > .list-head')!.nextElementSibling).toBe(starts)
    expect(starts.querySelector('h2')!.textContent).toBe('New pages start with')
    // Each is named by its kind and then by what is chosen, as a reader of the screen has it from `aria-labelledby`
    const named = (b: Element) =>
      b
        .getAttribute('aria-labelledby')!
        .split(' ')
        .map((id) => document.getElementById(id)!.textContent)
        .join(' ')
    expect([...starts.querySelectorAll('button')].map(named)).toEqual([
      'Model: Claude Code’s default',
      'How it asks: Auto',
      'Machine: studio',
      'Folder: ~/code/it',
    ])
    expect(control('model').textContent).toBe('Claude Code’s default')
    await act(async () => control('model').click())
    await act(async () =>
      rows()
        .find((r) => r.textContent === 'Opus 5.5')!
        .click(),
    )
    expect(control('model').textContent).toBe('Opus 5.5')
    // The keys are back on the control that opened the menu
    expect(document.activeElement).toBe(control('model'))
    await act(async () => control('asks').click())
    expect(rows().map((r) => r.textContent)).toEqual(['Asks first', 'Don’t Ask', 'Asks to run', 'Auto', 'Never asks'])
    await act(async () =>
      rows()
        .find((r) => r.textContent === 'Asks first')!
        .click(),
    )
    await act(async () => control('folder').click())
    await type(document.querySelector('.pop input') as HTMLInputElement, '/srv/site')
    await act(async () =>
      rows()
        .find((r) => r.textContent === '/srv/site')!
        .click(),
    )
    expect(kept()).toEqual({
      machine: 'm1',
      app: { m1: 'claude-code' },
      model: { 'claude-code': 'opus' },
      mode: { 'claude-code': 'default' },
      folder: { m1: '/srv/site' },
    })
    // It names no screen: that is chosen for one start alone
    expect(control('show')).toBeNull()
  })

  test('follows a choice made in another tab of this browser, whatever was chosen here before it, since a start goes by the last one', async () => {
    await settings()
    const choose = async (name: string) => {
      await act(async () => control('asks').click())
      await act(async () =>
        rows()
          .find((r) => r.textContent === name)!
          .click(),
      )
    }
    await choose('Never asks')
    expect(control('asks').textContent).toBe('Never asks')
    await act(async () => {
      localStorage.setItem('it.start.choices', JSON.stringify({ ...kept(), mode: { 'claude-code': 'default' } }))
      window.dispatchEvent(new StorageEvent('storage', { key: 'it.start.choices' }))
    })
    expect(control('asks').textContent).toBe('Asks first')
  })

  test('says of what new pages start with, and of what was chosen for Pages, that it is so in this browser', async () => {
    await settings()
    const under = (h: Element) => h.nextElementSibling!.textContent
    expect([...host.querySelectorAll('h2')].slice(0, 2).map((h) => [h.textContent, under(h)])).toEqual([
      ['New pages start with', 'In this browser'],
      ['Pages', 'In this browser'],
    ])
  })

  test('with no agent app on, says so under them, as the composer does, and leads to Machines', async () => {
    const { Settings } = await import('./settings')
    watched['machines:list'] = [
      { ...studio, wanted: [], starts: ['claude-code', 'codex'], harnesses: studio.harnesses.map((h) => ({ ...h, addon: 'not_connected' })) },
    ]
    await show(createElement(Settings, { user: 'user-1', owner: true, display: mine, onSignOut: () => {}, starting: true }))
    const said = host.querySelector('.starts .notice')!
    expect(said.querySelector('span')!.textContent).toBe('Claude Code and Codex are on studio and not connected to It. Connect one under Machines.')
    await act(async () => said.querySelector('button')!.click())
    expect(location.pathname).toBe('/machines')
    await act(async () => root.unmount())
    host.remove()
    await settings()
    expect(host.querySelector('.starts .notice')).toBeNull()
    await act(async () => root.unmount())
    host.remove()
    // Another machine has one: what is in the way is said of the machine chosen, as the composer says it
    localStorage.setItem('it.start.choices', JSON.stringify({ machine: 'm2' }))
    watched['machines:list'] = [studio, { ...studio, id: 'm2', name: 'laptop', starts: [] }]
    await show(createElement(Settings, { user: 'user-1', owner: true, display: mine, onSignOut: () => {}, starting: true }))
    expect(host.querySelector('.starts .notice span')!.textContent).toBe(
      'It on laptop is too old to start its agent apps. Update It there, or choose an app on another machine.',
    )
  })

  test('is drawn once the machines are known, and nothing in it is put in later over what is there', async () => {
    const { Settings } = await import('./settings')
    const drawn = () => createElement(Settings, { user: 'user-1', owner: true, display: mine, onSignOut: () => {}, starting: true })
    await show(drawn())
    expect([host.querySelector('.list-view')!.getAttribute('role'), host.textContent]).toEqual(['status', ''])
    watched['machines:list'] = [studio]
    await act(async () => root.render(drawn()))
    expect([...host.querySelectorAll('h2')].slice(0, 3).map((h) => h.textContent)).toEqual(['New pages start with', 'Pages', 'This browser'])
  })

  test('then three switches, each one line by its name, of which two are kept in this browser', async () => {
    pushes = 'ready'
    await settings()
    // Under a name of their own, set as the name of every other group of Settings is, as the name of what new pages start with is too
    expect(host.querySelector('.starts + section > h2')!.textContent).toBe('Pages')
    expect(host.querySelector('.starts > h2')).not.toBeNull()
    expect([...host.querySelectorAll('.starts + section .rows .row-name')].map((n) => n.textContent)).toEqual([
      'Working and Needs you first',
      'Stay on Pages when something starts',
      'Notifications on this display',
    ])
    expect(switchOf('Stay on Pages when something starts')!.checked).toBe(true)
    await act(async () => switchOf('Stay on Pages when something starts')!.click())
    expect(localStorage.getItem('it.start.stay')).toBe('off')
    expect(switchOf('Stay on Pages when something starts')!.checked).toBe(false)
    await act(async () => switchOf('Working and Needs you first')!.click())
    expect(localStorage.getItem('it.grid.liveFirst')).toBe('off')
  })

  test('in a browser that lets the site keep nothing, Settings is drawn all the same, and the two switches stand as they do where nothing was chosen', async () => {
    const real = Object.getOwnPropertyDescriptor(window, 'localStorage')!
    // As a browser with its storage blocked answers: reaching for it is refused
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('The operation is insecure.', 'SecurityError')
      },
    })
    try {
      await settings()
      expect(switchOf('Working and Needs you first')!.checked).toBe(true)
      expect(switchOf('Stay on Pages when something starts')!.checked).toBe(true)
      // A choice made there holds for as long as Settings is open
      await act(async () => switchOf('Working and Needs you first')!.click())
      await act(async () => switchOf('Stay on Pages when something starts')!.click())
      expect(switchOf('Working and Needs you first')!.checked).toBe(false)
      expect(switchOf('Stay on Pages when something starts')!.checked).toBe(false)
    } finally {
      Object.defineProperty(window, 'localStorage', real)
    }
  })

  test('where the browser reads what it keeps and will not write, a switch still changes when it is pressed', async () => {
    await settings()
    const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
    })
    try {
      await act(async () => switchOf('Working and Needs you first')!.click())
      await act(async () => switchOf('Stay on Pages when something starts')!.click())
    } finally {
      refuse.mockRestore()
    }
    expect(switchOf('Working and Needs you first')!.checked).toBe(false)
    expect(switchOf('Stay on Pages when something starts')!.checked).toBe(false)
    expect(localStorage.getItem('it.grid.liveFirst')).toBeNull()
  })

  test('the third is this browser’s notifications, which its row under This browser turns on and off as well', async () => {
    pushes = 'ready'
    await settings()
    expect(switchOf('Notifications on this display')!.checked).toBe(false)
    await act(async () => switchOf('Notifications on this display')!.click())
    expect(pushAsked).toEqual(['on'])
    expect([...host.querySelectorAll('label.switch')].map((l) => l.textContent)).toContain('Notifications')
    await act(async () => root.unmount())
    host.remove()
    await settings({ ...mine, push: true })
    expect(switchOf('Notifications on this display')!.checked).toBe(true)
    // Turned on is a yes to the bar's ask, and turned off a no, which the bar does not ask past
    expect(localStorage.getItem('it.pushAsked')).toBe('yes')
    await act(async () => switchOf('Notifications on this display')!.click())
    expect(pushAsked).toEqual(['on', 'off'])
    expect(localStorage.getItem('it.pushAsked')).toBe('no')
  })

  test('and turned on, and off again before that was done, says nothing under either switch: the person took back what they had asked', async () => {
    const { OVERTAKEN } = await import('./push')
    pushes = 'ready'
    pushAnswer = OVERTAKEN
    try {
      await settings()
      await act(async () => switchOf('Notifications on this display')!.click())
      await act(async () => new Promise((r) => setTimeout(r, 10)))
      expect(host.querySelector('[role="alert"], .error')).toBeNull()
    } finally {
      pushAnswer = 'on'
    }
  })

  test('where It was opened over plain http, both places say why there is no switch for notifications, in the bell’s words', async () => {
    const { NOT_SECURE } = await import('./push')
    vi.stubGlobal('isSecureContext', false)
    await settings()
    const rows = [...host.querySelectorAll('.switch')].filter((s) => s.textContent!.startsWith('Notifications'))
    expect(rows.map((s) => [s.tagName, s.textContent, s.querySelector('input')])).toEqual([
      ['DIV', `Notifications on this display${NOT_SECURE}`, null],
      ['DIV', `Notifications${NOT_SECURE}`, null],
    ])
  })

  test('where the browser cannot be notified, that switch is not offered', async () => {
    await settings()
    expect(host.textContent).not.toContain('Notifications')
    expect(switchOf('Stay on Pages when something starts')).not.toBeUndefined()
  })
})

describe('the headings', () => {
  const heads = () => [...host.querySelectorAll('h1, h2, h3')].map((h) => `${h.tagName} ${h.firstChild!.textContent}`)
  test('every display has one under Displays, as every machine has under Machines, and in Settings it is under the group it is in', async () => {
    const { Displays, Settings } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    expect(heads().slice(0, 3)).toEqual(['H1 Displays', 'H2 Chrome on Linux', 'H2 Kitchen TV'])
    await act(async () => root.unmount())
    host.remove()
    await show(createElement(Settings, { user: 'user-1', owner: true, display: DISPLAYS[0]!, onSignOut: () => {} }))
    expect(heads().slice(0, 3)).toEqual(['H1 Settings', 'H2 This browser', 'H3 Chrome on Linux'])
  })
})

describe('Settings where agents are not started from Pages', () => {
  test('has its heading, and neither what new pages start with nor the switches for Pages', async () => {
    const { Settings } = await import('./settings')
    const mine = { id: 'display-1', name: 'Desk', named: true, lastSeenAt: Date.now(), push: false }
    await show(createElement(Settings, { user: 'user-1', owner: true, display: mine, onSignOut: () => {} }))
    expect(host.querySelector('.list-head h1')!.textContent).toBe('Settings')
    expect(host.querySelector('.starts')).toBeNull()
    expect(host.textContent).not.toContain('Working and Needs you first')
    // The tour is offered from the bar, and not here
    expect(host.textContent).not.toContain('Take the tour')
  })
})

describe('the Displays page', () => {
  test('opened while It cannot be reached, it says when it comes, under its name, and nothing for the moment its lists take', async () => {
    delete watched['displays:list']
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    expect(host.textContent).toBe('')
    await act(async () => root.unmount())
    host.remove()
    await connectionTo(false)
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    expect(host.querySelector('h1')!.textContent).toBe('Displays')
    expect(host.textContent).toContain('Can’t reach It. Your displays are shown when It is back.')
  })

  test('is headed Displays, with Add a display at the heading’s right', async () => {
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    const head = host.querySelector('.list-view > .list-head') as HTMLElement
    expect(head.querySelector('h1')!.textContent).toBe('Displays')
    expect(head.querySelector('button.primary')!.textContent).toBe('Add a display')
    expect(host.querySelector('.list-view')!.firstElementChild).toBe(head)
  })
})
