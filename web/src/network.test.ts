// Adding a display and adding a machine, in a stand-in browser with a stand-in backend. What
// they must get right: the address given is one another device can really open, which on the
// machine It runs on is the one the service told the backend and never `localhost`; while the
// network is off the person is told how to turn it on, and the address appears by itself when
// it is; and a code that has run out is taken down.
import { getFunctionName } from 'convex/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const CODE = 'abcdefghij0123456789'
const LAN = 'http://192.168.1.20:4700'
const WIRE = 'http://192.168.1.31:4700'
const SIX = 'http://[fd7a:115c:a1e0::ab12:4843]:4700'

const calls: string[] = []
/** What each was asked with, in the same order. */
const asked: unknown[] = []
/** What the stand-in backend answers, by function. */
const answers: Record<string, () => unknown> = {}
/** What the queries the site watches say, by function. */
let watched: Record<string, unknown>
const ask = async (fn: unknown, args?: unknown) => {
  const name = getFunctionName(fn as never)
  calls.push(name)
  asked.push(args)
  return answers[name]?.() ?? null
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
vi.mock('convex/react', () => ({
  useConvex: () => client,
  useMutation: (fn: unknown) => (args: unknown) => client.mutation(fn, args),
  useAction: (fn: unknown) => (args: unknown) => client.action(fn, args),
  useQuery: (fn: unknown) => watched[getFunctionName(fn as never)],
}))
// What is asked now or not at all goes by itself, and not over the connection: to the same stand-in backend, and to none where it is not there
vi.mock('./backend', async (original) => {
  const real = await original<typeof import('./backend')>()
  return {
    ...real,
    askNow: ((from, fn, args, asker) => {
      if (!online) return real.askNow(from, fn, args, asker)
      asker?.gone()
      return ask(fn, args)
    }) as typeof real.askNow,
  }
})
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** The stand-in browser itself, for giving the site another address to have been reached by. */
const browser = (globalThis as unknown as { jsdom: { reconfigure(to: { url: string }): void } }).jsdom
const HOME = location.href
let root: Root
let host: HTMLElement
let shown: React.ReactElement
const show = async (what: React.ReactElement) => {
  shown = what
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(what))
}
/** What the backend says of the network changes, as it does under a browser that is watching. */
const networkIs = async (said: { on: boolean; addresses: string[] } | undefined) => {
  watched['network:get'] = said
  // Shown again as the same thing, so that everything it remembers is kept
  await act(async () => root.render(createElement(shown.type, shown.props as object)))
}
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label)
const press = (label: string) => act(async () => button(label)!.click())
/** The site's own question before a step that cannot be taken back, as it reads, title and words, where one is open. */
const question = () => {
  const box = document.querySelector('.modal-panel.asking')
  return box && `${box.querySelector('.modal-title')!.textContent} ${box.querySelector('.modal-lede')!.textContent}`
}
/** Its answer: the button named for the step, or Cancel, which has the keyboard. */
const answer = (yes: boolean) =>
  act(async () => {
    expect(document.activeElement?.textContent).toBe('Cancel')
    ;[...document.querySelectorAll<HTMLButtonElement>('.modal-panel.asking .modal-actions button')].find((b) => (b.textContent === 'Cancel') !== yes)!.click()
  })
const choose = (address: string) =>
  act(async () => {
    const select = document.querySelector('select')!
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, address)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
/** Presses a key where the keyboard is, and says whether the site took it for itself: an arrow left to the browser chooses what it comes to. */
const arrow = async (key: string, more: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })
  await act(async () => void document.activeElement!.dispatchEvent(e))
  return e.defaultPrevented
}
const text = (selector: string) => document.querySelector(selector)?.textContent ?? null

beforeEach(() => {
  online = true
  calls.length = 0
  asked.length = 0
  for (const name of Object.keys(answers)) delete answers[name]
  answers['sessions:inviteScreen'] = () => ({ code: CODE, expiresAt: Date.now() + 600_000 })
  answers['sessions:inviteMachine'] = () => ({ code: CODE, expiresAt: Date.now() + 600_000 })
  watched = { 'displays:list': [], 'sessions:list': [], 'sessions:leftBehind': [], 'machines:list': [], 'network:get': { on: false, addresses: [] } }
  localStorage.clear()
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  browser.reconfigure({ url: HOME })
})

describe('adding a display, in the browser on the machine It runs on', () => {
  const displays = async () => {
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
  }

  test('opened while It cannot be reached, it says that the code is made when It is back, and asks for one only then', async () => {
    watched['network:get'] = { on: true, addresses: [LAN] }
    await connectionTo(false)
    await displays()
    await press('Add a display')
    expect(text('.modal-lede')).toBe('Can’t reach It. The code is made when It is back.')
    // Closed again, it leaves nothing to be made that nobody would be shown
    await press('Close')
    await connectionTo(true)
    expect(calls).toEqual([])
    await connectionTo(false)
    await press('Add a display')
    await connectionTo(true)
    expect(calls).toEqual(['sessions:inviteScreen'])
    expect(text('.pair-code code')).toBe('abcd efgh ij01 2345 6789')
  })

  test('says once the other screen has used the code that it is paired, and shows the spent code no more', async () => {
    watched['network:get'] = { on: true, addresses: [LAN] }
    await displays()
    await press('Add a display')
    expect(text('.pair-code code')).toBe('abcd efgh ij01 2345 6789')
    // The other screen pairs, and is a display of the person's from then on
    watched['displays:list'] = [
      ...(watched['displays:list'] as unknown[]),
      { id: 'display-9', name: 'Chrome on Android', named: false, lastSeenAt: Date.now(), push: false },
    ]
    await act(async () => root.render(createElement(shown.type, shown.props as object)))
    expect(document.querySelector('.pair-code')).toBeNull()
    expect(document.querySelector('.qr')).toBeNull()
    expect(document.querySelector('.pairing [role="status"]')!.textContent).toBe(
      'Chrome on Android is paired as a screen. Give it a name of its own with Rename, under Displays. How long it stays lit is set on the device itself.',
    )
    expect(document.body.textContent).not.toContain('This code pairs one screen')
  })

  test('with the most displays It keeps, the code is given with a word that the screen it pairs is refused until one is forgotten', async () => {
    watched['network:get'] = { on: true, addresses: [LAN] }
    watched['displays:list'] = Array.from({ length: 25 }, (_, i) => ({
      id: `display-${i + 1}`,
      name: `Screen ${i + 1}`,
      named: true,
      lastSeenAt: Date.now(),
      push: false,
    }))
    await displays()
    await press('Add a display')
    expect(document.querySelector('.pairing .error')!.textContent).toBe(
      'It has 25 displays, the most it keeps, so the screen this code pairs is refused until you forget one you no longer use, under Displays.',
    )
  })

  test('default ports share one destination and a chosen origin survives a spelling change', async () => {
    browser.reconfigure({ url: 'http://workstation/' })
    watched['network:get'] = { on: true, addresses: ['http://workstation:80', 'http://other:80', 'http://workstation:4700'] }
    await displays()
    await press('Add a display')
    const options = () => [...document.querySelectorAll('option')].map((o) => o.value)
    expect(options()).toEqual(['http://workstation', 'http://other:80', 'http://workstation:4700'])
    await choose('http://other:80')
    await networkIs({ on: true, addresses: ['http://other', 'http://workstation:4700'] })
    expect(text('.pair-address code')).toBe(`http://other/pair#${CODE}`)
    await networkIs({ on: true, addresses: ['http://workstation:4700'] })
    expect(text('.pair-address code')).toBe(`http://workstation/pair#${CODE}`)
  })

  test('with the network on, the owner is given the machine’s address on the network to open on the other screen, a QR code of it, and the code in letters', async () => {
    watched['network:get'] = { on: true, addresses: [LAN], canTailnet: true }
    await displays()
    // Nothing is asked of the backend until the person asks for it
    expect(calls).toEqual([])
    expect(document.querySelector('.qr')).toBeNull()
    await press('Add a display')
    expect(calls).toEqual(['sessions:inviteScreen'])
    expect(text('.pair-address code')).toBe(`${LAN}/pair#${CODE}`)
    expect(document.querySelector('.qr path')!.getAttribute('d')).toMatch(/^(M\d+ \d+h1v1h-1z)+$/)
    expect(text('.pair-code code')).toBe('abcd efgh ij01 2345 6789')
    expect(document.body.textContent).toContain(`Or open ${LAN} and type`)
    expect(document.body.textContent).toContain('This code pairs one screen, once, within ten minutes.')
    // What a screen paired so is not able to do, and how a phone that is to do it is paired
    expect(text('.pair-only')).toBe(
      'A screen paired with this cannot start an agent, or answer one you started from Pages. For a phone that can, run it site --no-open on the machine It runs on, and open the link it prints on the phone.',
    )
    // Nothing of the name this browser reached the site by, which opens nothing on another screen
    expect(document.querySelector('.pairing')!.textContent).not.toContain('localhost')
    // With one address there is nothing to choose
    expect(document.querySelector('select')).toBeNull()
    // Over the network the machine is on, the person is told who else can open this, and that the tailnet is the way for a phone
    expect(text('.pair-phone')).toBe(
      'Anyone on this network can open It’s pairing screen, and on shared Wi-Fi, such as a venue’s, that is everyone there. Shared Wi-Fi also often keeps devices from reaching each other, and then the address does not open at all. For a phone, choose “My tailnet only”.',
    )
  })

  test('where the tailnet cannot be chosen, a person adding a phone is told what it takes, and where It answers the internet too, that others there can open the pairing screen', async () => {
    watched['network:get'] = { on: true, addresses: [LAN], canTailnet: false }
    await displays()
    await press('Add a display')
    expect(text('.pair-phone')).toMatch(/For a phone, set up Tailscale on the machine It runs on and on the phone\. “My tailnet only” can then be chosen\.$/)
    await networkIs({ on: true, addresses: [LAN], internet: true, canTailnet: true } as never)
    expect(text('.pair-phone')).toMatch(/^Anyone who can reach the machine It runs on, over the internet too, can open It’s pairing screen\./)
    expect(text('.pair-phone')).not.toContain('on this network')
  })

  test('the Displays page counts the other addresses there are, one or several', async () => {
    const line = () => [...document.querySelectorAll('.panel-said')].map((p) => p.textContent).find((t) => t?.startsWith('Another device opens It at'))
    watched['network:get'] = { on: true, tailnet: false, canTailnet: false, addresses: [LAN] }
    await displays()
    expect(line()).toBe(`Another device opens It at ${LAN}.`)
    await networkIs({ on: true, tailnet: false, canTailnet: false, addresses: [LAN, WIRE] } as never)
    expect(line()).toBe(`Another device opens It at ${LAN}, or at one more that “Add a display” lists.`)
    await networkIs({ on: true, tailnet: false, canTailnet: false, addresses: [LAN, WIRE, SIX] } as never)
    expect(line()).toBe(`Another device opens It at ${LAN}, or at one of 2 more that “Add a display” lists.`)
  })

  test('kept to the tailnet, the pairing screen says nothing of who else is on the network, since nobody else can open it', async () => {
    watched['network:get'] = { on: true, tailnet: true, addresses: ['http://studio.tail1234.ts.net:4700'] }
    await displays()
    await press('Add a display')
    expect(text('.pair-address code')).toBe(`http://studio.tail1234.ts.net:4700/pair#${CODE}`)
    expect(document.querySelector('.pair-phone')).toBeNull()
  })

  test('with the network off, it says to run `it network on` and gives no address, and the address appears by itself once the network is on', async () => {
    await displays()
    await press('Add a display')
    expect(document.querySelector('.pair-address')).toBeNull()
    expect(document.querySelector('.qr')).toBeNull()
    expect(document.body.textContent).toContain('Only the machine It runs on can reach It. Turn the network on there:')
    expect(text('.copyable-text')).toBe('it network on')
    // A second browser on the same machine can be paired with the code meanwhile
    expect(document.body.textContent).toContain('A browser on this machine can use http://localhost:3000 with')
    expect(text('.pair-code code')).toBe('abcd efgh ij01 2345 6789')
    // `it network on` is run: the service tells the backend, and the panel changes under the person's eyes, with the same code
    await networkIs({ on: true, addresses: [LAN] })
    expect(text('.pair-address code')).toBe(`${LAN}/pair#${CODE}`)
    expect(document.querySelector('.qr')).not.toBeNull()
    expect(document.body.textContent).not.toContain('it network on')
    expect(calls).toEqual(['sessions:inviteScreen'])
    // And back, when it is turned off again
    await networkIs({ on: false, addresses: [] })
    expect(document.querySelector('.pair-address')).toBeNull()
    expect(text('.copyable-text')).toBe('it network on')
  })

  test('with several addresses, the one most likely to work is shown first and the others can be chosen, each with a QR code of its own', async () => {
    watched['network:get'] = { on: true, addresses: [LAN, WIRE, SIX] }
    await displays()
    await press('Add a display')
    expect(text('.pair-address code')).toBe(`${LAN}/pair#${CODE}`)
    const first = document.querySelector('.qr path')!.getAttribute('d')
    expect([...document.querySelectorAll('option')].map((o) => o.textContent)).toEqual([LAN, WIRE, SIX])
    expect(document.body.textContent).toContain('Not reachable from there? Try another address')
    await choose(SIX)
    expect(text('.pair-address code')).toBe(`${SIX}/pair#${CODE}`)
    expect(document.querySelector('.qr path')!.getAttribute('d')).not.toBe(first)
    expect(document.body.textContent).toContain(`Or open ${SIX} and type`)
    // An address that has stopped being the machine's is not kept to: the first of those it has now is shown
    await networkIs({ on: true, addresses: [WIRE] })
    expect(text('.pair-address code')).toBe(`${WIRE}/pair#${CODE}`)
    expect(document.querySelector('select')).toBeNull()
  })

  test('with the network on and the machine on no network, it says that, and until the backend has said anything it says nothing of the network', async () => {
    watched['network:get'] = undefined
    await displays()
    await press('Add a display')
    expect(document.querySelector('.pair-address')).toBeNull()
    expect(document.body.textContent).not.toContain('it network on')
    expect(document.body.textContent).not.toContain('no address')
    expect(text('.pair-code code')).toBe('abcd efgh ij01 2345 6789')
    await networkIs({ on: true, addresses: [] })
    expect(document.body.textContent).toContain('The network is on, but the machine It runs on has no address on a network just now.')
    expect(document.body.textContent).not.toContain('it network on')
    expect(document.querySelector('.pair-address')).toBeNull()
  })

  test('a code that has run out is taken down, and another can be made', async () => {
    vi.useFakeTimers()
    watched['network:get'] = { on: true, addresses: [LAN] }
    answers['sessions:inviteScreen'] = () => ({ code: CODE, expiresAt: Date.now() + 20_000 })
    await displays()
    await press('Add a display')
    expect(document.querySelector('.pair-code')).not.toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(document.querySelector('.pair-code')).toBeNull()
    expect(document.querySelector('.pair-address')).toBeNull()
    expect(document.body.textContent).toContain('That code has run out.')
    expect(button('Add a display')).toBeDefined()
  })

  test('when the backend will not make a code, what it said is shown and nothing else is', async () => {
    const { ConvexError } = await import('convex/values')
    answers['sessions:inviteScreen'] = () => Promise.reject(new ConvexError({ code: 'rate_limited', message: 'Too many at once. Try again in a moment.' }))
    await displays()
    await press('Add a display')
    expect(text('[role="alert"]')).toBe('Too many at once. Try again in a moment.')
    expect(document.querySelector('.pair-code')).toBeNull()
  })

  test('the address and the code can each be copied, as every line of “Add a machine” can', async () => {
    watched['network:get'] = { on: true, addresses: [LAN] }
    const written: string[] = []
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (words: string) => void written.push(words) } })
    await displays()
    await press('Add a display')
    const copies = [...document.querySelectorAll<HTMLButtonElement>('.pairing .copyable-btn')]
    expect(copies.map((b) => b.textContent)).toEqual(['Copy: The address', 'Copy: The code'])
    for (const b of copies) await act(async () => b.click())
    expect(written).toEqual([`${LAN}/pair#${CODE}`, 'abcd efgh ij01 2345 6789'])
  })
})

describe('adding a display, in an owner’s browser that reached the site over the network', () => {
  test('the address this browser itself reached the site by is given first, since it is known to work, with the service’s others to choose from', async () => {
    browser.reconfigure({ url: 'http://192.168.1.31:4700/displays' })
    watched['network:get'] = { on: true, addresses: [LAN, WIRE, SIX] }
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    await press('Add a display')
    expect(text('.pair-address code')).toBe(`${WIRE}/pair#${CODE}`)
    expect([...document.querySelectorAll('option')].map((o) => o.textContent)).toEqual([WIRE, LAN, SIX])
    // It is given whatever the backend has or has not said yet
    await networkIs(undefined)
    expect(text('.pair-address code')).toBe(`${WIRE}/pair#${CODE}`)
  })
})

describe('what is said of an agent app on a machine', () => {
  const machine = (seen: number, harnesses: unknown[], wanted: string[], wakes: string[] = []) => ({
    id: 'machine-1',
    name: 'the desk',
    lastSeenAt: seen,
    connectorVersion: '0.1.0',
    system: 'linux',
    harnesses,
    wanted,
    wakes: wakes.map((harness) => ({ harness, since: seen })),
  })
  const notes = () => [...host.querySelectorAll('.check-note')].map((note) => note.textContent)

  test('a loaded add-on is distinguished from an incompatible loaded build and an unverified installation', async () => {
    const installed = [{ id: 'pi', addon: 'connected', runtime: { state: 'incompatible', detail: 'Restart the agent app to load its new add-on.' } }]
    watched['machines:list'] = [machine(Date.now(), installed, ['pi'])]
    const { Machines } = await import('./machines')
    await show(createElement(Machines))
    expect(notes()).toEqual(['Add-on needs attention'])
    expect(host.textContent).toContain('Restart the agent app')
    installed[0]!.runtime = { state: 'active', detail: 'The add-on is loaded and works with this It.' }
    await act(async () => root.render(createElement(Machines)))
    expect(notes()).toEqual(['Add-on loaded'])
    // No conversation of the app has spoken lately, as between Codex's turns: said plainly, with no
    // tone and no paragraph that would move what is under it as the line flips to and from loaded
    const resting = 'Installed. The add-on has not been heard from lately. The app may be closed or waiting for its first turn.'
    installed[0]!.runtime = { state: 'inactive', detail: resting }
    await act(async () => root.render(createElement(Machines)))
    expect(notes()).toEqual(['Installed'])
    const note = host.querySelector('.check-note')!
    expect([note.getAttribute('data-tone'), note.getAttribute('title')]).toEqual([null, resting])
    expect(host.querySelector('.row-detail:not(.wake)')).toBeNull()
  })

  test('an app that runs an earlier build of its add-on is said to want a restart, with why, and Auto-wake is not said to wait for a repair', async () => {
    const detail =
      'The app is running an earlier build of It’s add-on than the one installed, and it still takes clicks. Restart the app to load the build It installed.'
    const installed = [{ id: 'pi', addon: 'connected', runtime: { state: 'active', idle: true, outdated: true, detail } }]
    watched['machines:list'] = [machine(Date.now(), installed, ['pi'], ['pi'])]
    const { Machines } = await import('./machines')
    await show(createElement(Machines))
    expect(notes()).toEqual(['Restart to update the add-on'])
    expect(host.textContent).toContain(detail)
    expect(host.textContent).not.toContain('waiting for the add-on to be repaired')
  })

  test('an installed add-on stays unverified until loaded code reports, and its machine is said to be off while its machine is not heard from', async () => {
    const connected = [{ id: 'claude-code', version: '2.1.0', addon: 'connected' }]
    watched['machines:list'] = [machine(Date.now(), connected, ['claude-code'])]
    const { Machines } = await import('./machines')
    await show(createElement(Machines))
    expect(notes()).toEqual(['Installed, not verified'])
    await act(async () => root.unmount())
    host.remove()
    // The same machine, last heard from an hour ago
    watched['machines:list'] = [machine(Date.now() - 3_600_000, connected, ['claude-code'])]
    await show(createElement(Machines))
    // Its add-on is installed, and nothing is handed to a conversation there until the machine is online
    expect(notes()).toEqual(['Installed, machine off'])
  })

  test('an app turned on that the machine no longer finds keeps its row, which says so and what to do, and can be turned off', async () => {
    const found = [{ id: 'claude-code', version: '2.1.0', addon: 'connected' }]
    const { Machines } = await import('./machines')
    watched['machines:list'] = [machine(Date.now(), found, ['claude-code', 'codex'])]
    await show(createElement(Machines))
    expect(notes()).toEqual(['Installed, not verified', 'Not found on this machine'])
    expect(host.textContent).toContain('It no longer finds Codex on this machine')
    const codex = [...host.querySelectorAll('li.row')].find((li) => li.textContent?.includes('Codex'))!
    expect(codex.querySelector<HTMLInputElement>('input[role="switch"]')!.disabled).toBe(false)
    expect(codex.querySelector('.wake')).toBeNull()
  })

  test('an app turned off while it waited for an approval says that it goes, and no more that it needs one', async () => {
    const waiting = [{ id: 'codex', version: '0.160.0', addon: 'needs_approval', detail: 'Approve It’s hooks in Codex.' }]
    const { Machines } = await import('./machines')
    watched['machines:list'] = [machine(Date.now() - 3_600_000, waiting, [])]
    await show(createElement(Machines))
    expect(notes()).toEqual(['Disconnects when online'])
    expect(host.textContent).not.toContain('Approve It’s hooks')
    await act(async () => root.unmount())
    host.remove()
    watched['machines:list'] = [machine(Date.now(), waiting, [])]
    await show(createElement(Machines))
    expect(notes()).toEqual(['Disconnecting…'])
    await act(async () => root.unmount())
    host.remove()
    // Still wanted, it still needs the approval
    watched['machines:list'] = [machine(Date.now(), waiting, ['codex'])]
    await show(createElement(Machines))
    expect(notes()).toEqual(['Needs your approval'])
  })

  test('a machine is online while it goes on saying so, off once it has been quiet for a minute and a half or its connector has said it was stopping, and the one It runs on is marked', async () => {
    const connected = [{ id: 'claude-code', version: '2.1.0', addon: 'connected' }]
    const said = () => [...host.querySelectorAll('header .status')].map((x) => x.textContent)
    const { Machines } = await import('./machines')
    // Heard from a minute ago, and one that joined, of the same name
    watched['machines:list'] = [
      { ...machine(Date.now() - 60_000, connected, ['claude-code']), runsIt: true },
      { ...machine(Date.now() - 60_000, connected, ['claude-code']), id: 'machine-2', runsIt: false },
    ]
    await show(createElement(Machines))
    expect(said()).toEqual(['Online', 'It runs on this machine', 'Online'])
    expect(notes()).toEqual(['Installed, not verified', 'Installed, not verified'])
    await act(async () => root.unmount())
    host.remove()
    // Quiet for longer than three of the times it says it is alive
    watched['machines:list'] = [machine(Date.now() - 101_000, connected, ['claude-code'])]
    await show(createElement(Machines))
    expect(said()).toEqual(['Off, last seen 2 min ago'])
    expect(notes()).toEqual(['Installed, machine off'])
    await act(async () => root.unmount())
    host.remove()
    // Heard from a moment ago, and then its connector said it was stopping
    watched['machines:list'] = [{ ...machine(Date.now() - 5000, connected, ['claude-code']), off: true }]
    await show(createElement(Machines))
    expect(said()).toEqual(['Off, last seen just now'])
    expect(notes()).toEqual(['Installed, machine off'])
  })

  test('a newer It that a machine has learned is out is said under its name, with the button that has the machine put it in place, the machine It runs on first', async () => {
    const said = () => [...host.querySelectorAll('p.newer')].map((x) => x.textContent)
    const { Machines } = await import('./machines')
    const desk = { ...machine(Date.now(), [], []), runsIt: true }
    const laptop = { ...machine(Date.now(), [], []), id: 'machine-2', name: 'the laptop', runsIt: false }
    let shown = false
    const showing = async (list: object[]) => {
      if (shown) {
        await act(async () => root.unmount())
        host.remove()
      }
      shown = true
      watched['machines:list'] = list
      await show(createElement(Machines))
    }
    // None has learned of a newer one, or the one it knows of is the one it runs: nothing is said
    await showing([desk, { ...laptop, latest: '0.1.0' }, { ...laptop, id: 'machine-3', latest: '' }])
    expect(said()).toEqual([])
    // Both have: the one It runs on is offered it, and the other is told to wait for that one
    await showing([
      { ...desk, latest: '0.1.1' },
      { ...laptop, latest: '0.1.1' },
    ])
    expect(said()).toEqual([
      'It 0.1.1 is out. This machine runs 0.1.0. Update',
      'It 0.1.1 is out. This machine runs 0.1.0. Update the machine It runs on first.',
    ])
    await act(async () => host.querySelector<HTMLButtonElement>('p.newer button')!.click())
    expect([calls, asked]).toEqual([['machines:upgrade'], [{ machineId: 'machine-1' }]])
    // Asked for and at work, then failed with why and offered again, then done by the machine It runs on, after which the other is offered it
    await showing([{ ...desk, latest: '0.1.1', upgrade: { at: Date.now(), state: 'working' } }])
    expect(said()).toEqual(['Updating to It 0.1.1…'])
    // One that has said nothing more for longer than an upgrade takes was cut short: said so, and offered again
    await showing([{ ...desk, latest: '0.1.1', upgrade: { at: Date.now() - 16 * 60_000, state: 'working' } }])
    expect(said()).toEqual(['The update to It 0.1.1 did not finish. This machine still runs 0.1.0. Try again'])
    // On Windows the new program is in place and the service starts again as it, which has a word of its own; one not heard from since is said to be that
    await showing([{ ...desk, latest: '0.1.1', upgrade: { at: Date.now(), state: 'restarting', version: '0.1.1' } }])
    expect(said()).toEqual(['Starting again as It 0.1.1…'])
    await showing([{ ...desk, latest: '0.1.1', upgrade: { at: Date.now() - 16 * 60_000, state: 'restarting', version: '0.1.1' } }])
    expect(said()).toEqual([
      'It 0.1.1 is in place, and has not been heard from since it was started. Run it service logs on that machine to read why. Try again',
    ])
    expect([...host.querySelectorAll('.newer code')].map((c) => c.textContent)).toEqual(['it service logs'])
    await showing([{ ...desk, latest: '0.1.1', upgrade: { at: 1, state: 'failed', why: 'The newest release of It could not be fetched (it-linux-x64).' } }])
    expect(said()).toEqual(['The update to It 0.1.1 did not finish: The newest release of It could not be fetched (it-linux-x64). Try again'])
    await showing([
      { ...desk, connectorVersion: '0.1.1', latest: '0.1.1' },
      { ...laptop, latest: '0.1.1' },
    ])
    expect(said()).toEqual(['It 0.1.1 is out. This machine runs 0.1.0. Update'])
    // A machine that is off cannot be asked now
    await showing([
      { ...desk, connectorVersion: '0.1.1' },
      { ...laptop, latest: '0.1.1', off: true },
    ])
    expect(host.querySelector<HTMLButtonElement>('p.newer button')!.disabled).toBe(true)
    // Where It was started by hand, the program is in place and the person starts It again
    await showing([
      { ...desk, connectorVersion: '0.1.1' },
      { ...laptop, latest: '0.1.1', upgrade: { at: 1, state: 'installed', version: '0.1.1' } },
    ])
    expect(said()).toEqual([
      'It 0.1.1 is installed on the laptop. It runs once It is started again there. If you started It in a terminal with it serve, stop it and start it again. Otherwise run it setup in a terminal on that machine, which starts It again and lets the next update start it again by itself. As it starts it brings the add-ons in the agent apps there up to date. An app that is already running goes on with the add-on it loaded until it is restarted, and its line here then says so.',
    ])
    // Where Claude Code has It's add-on there, that its conversations that were open go on with the add-on they loaded, and only
    // one whose page says it cannot hear it needs /reload-plugins: an open conversation was seen to go on getting clicks across an update
    const claude = { harnesses: [{ id: 'claude-code', addon: 'connected' }], wanted: ['claude-code'] }
    await showing([
      { ...desk, connectorVersion: '0.1.1' },
      { ...laptop, ...claude, latest: '0.1.1', upgrade: { at: 1, state: 'installed', version: '0.1.1' } },
    ])
    expect(said()[0]).toMatch(
      /up to date\. A Claude Code conversation that was already open there goes on with the add-on it loaded, which still takes clicks\. Type \/reload-plugins only in one whose page says it cannot hear it\.$/,
    )
    // And once the update the site asked for is over, it says that the new version runs, and the same of Claude Code, for a few hours
    await showing([{ ...desk, connectorVersion: '0.1.1', latest: '0.1.1', ...claude, upgrade: { at: Date.now(), state: 'done', version: '0.1.1' } }])
    expect(said()).toEqual([
      'It 0.1.1 is running on the desk. A Claude Code conversation that was already open there goes on with the add-on it loaded, which still takes clicks. Type /reload-plugins only in one whose page says it cannot hear it.',
    ])
    await showing([{ ...desk, connectorVersion: '0.1.1', latest: '0.1.1', upgrade: { at: Date.now(), state: 'done', version: '0.1.1' } }])
    expect(said()).toEqual(['It 0.1.1 is running on the desk.'])
    await showing([
      { ...desk, connectorVersion: '0.1.1', latest: '0.1.1', ...claude, upgrade: { at: Date.now() - 7 * 3_600_000, state: 'done', version: '0.1.1' } },
    ])
    expect(said()).toEqual([])
    // A newer release out meanwhile is offered at once, and the update that is over is not said in its place
    await showing([{ ...desk, connectorVersion: '0.1.1', latest: '0.1.2', ...claude, upgrade: { at: Date.now(), state: 'done', version: '0.1.1' } }])
    expect(said()).toEqual(['It 0.1.2 is out. This machine runs 0.1.1. Update'])
    // On Windows the same: a machine whose service an It from before 0.1.35 registered says this too, and `it setup` is what starts It again there
    await showing([
      { ...desk, connectorVersion: '0.1.1' },
      { ...laptop, system: 'win32', latest: '0.1.1', upgrade: { at: 1, state: 'installed', version: '0.1.1' } },
    ])
    expect(said()[0]).toContain('If you started It in a terminal with it serve, stop it and start it again.')
    expect(said()[0]).toContain('Otherwise run it setup in a terminal on that machine')
  })

  test.each([null, '0.1.0', '0.9.5'])('a joined machine shows a newer host before its next release lookup, last result %s', async (latest) => {
    const { Machines } = await import('./machines')
    watched['machines:list'] = [
      { ...machine(Date.now(), [], []), connectorVersion: '0.10.0', runsIt: true },
      { ...machine(Date.now(), [], []), id: 'machine-2', connectorVersion: '0.9.0', latest },
    ]
    await show(createElement(Machines))
    expect(text('p.newer')).toContain('The machine It runs on uses 0.10.0.')
    expect(text('p.newer')).toContain('A matching release has not been confirmed here.')
    expect(host.querySelector('p.newer button')).toBeNull()
    watched['machines:list'] = [
      { ...machine(Date.now(), [], []), connectorVersion: '0.9.0', runsIt: true },
      { ...machine(Date.now(), [], []), id: 'machine-2', connectorVersion: '0.10.0', latest },
    ]
    await act(async () => root.render(createElement(Machines)))
    expect(host.querySelector('p.newer')).toBeNull()
  })

  test.each(['connected', 'needs_approval', 'not_connected', 'error', 'unknown', 'future-state'])(
    'Auto-wake can be enabled only for an accepted add-on report, and can still be turned off: %s',
    async (addon) => {
      const { Machines } = await import('./machines')
      const found = [{ id: 'claude-code', version: '2.1.0', addon }]
      watched['machines:list'] = [machine(Date.now(), found, ['claude-code'])]
      await show(createElement(Machines))
      const wake = () => host.querySelector<HTMLInputElement>('.wake-row input')!
      const ready = addon === 'connected' || addon === 'needs_approval'
      expect(wake().disabled).toBe(!ready)
      await act(async () => wake().click())
      expect(asked).toEqual(ready ? [{ machineId: 'machine-1', harness: 'claude-code', on: true }] : [])
      calls.length = 0
      asked.length = 0
      // A failed report does not prevent the owner from withdrawing permission already given.
      watched['machines:list'] = [machine(Date.now(), found, ['claude-code'], ['claude-code'])]
      await act(async () => root.render(createElement(Machines)))
      expect(wake().checked).toBe(true)
      expect(wake().disabled).toBe(false)
      await act(async () => wake().click())
      expect(asked).toEqual([{ machineId: 'machine-1', harness: 'claude-code', on: false }])
    },
  )

  test('each connected app It can reopen a closed conversation of has a switch for that, off until the owner turns it on, and no other app has one', async () => {
    const found = [
      { id: 'claude-code', version: '2.1.0', addon: 'connected' },
      { id: 'codex', version: '0.160.0', addon: 'connected' },
      { id: 'openclaw', addon: 'unavailable' },
    ]
    const switches = () => [...host.querySelectorAll<HTMLInputElement>('.wake-row input')].map((input) => [input.getAttribute('aria-label'), input.checked])
    watched['machines:list'] = [machine(Date.now(), found, ['claude-code', 'codex'])]
    const { Machines } = await import('./machines')
    await show(createElement(Machines))
    expect(switches()).toEqual([
      ['Auto-wake Claude Code, the desk', false],
      ['Auto-wake Codex, the desk', false],
    ])
    await act(async () => host.querySelector<HTMLInputElement>('.wake-row input')!.click())
    expect(calls).toEqual(['machines:wake'])
    expect(asked).toEqual([{ machineId: 'machine-1', harness: 'claude-code', on: true }])
    await act(async () => root.unmount())
    host.remove()
    // As the backend then says it is, and turned off the same way
    watched['machines:list'] = [machine(Date.now(), found, ['claude-code', 'codex'], ['claude-code'])]
    await show(createElement(Machines))
    expect(switches()).toEqual([
      ['Auto-wake Claude Code, the desk', true],
      ['Auto-wake Codex, the desk', false],
    ])
    await act(async () => host.querySelector<HTMLInputElement>('.wake-row input')!.click())
    expect(asked.at(-1)).toEqual({ machineId: 'machine-1', harness: 'claude-code', on: false })
    await act(async () => root.unmount())
    host.remove()
    // An app that is not connected has nothing to reopen
    watched['machines:list'] = [machine(Date.now(), [{ id: 'claude-code', version: '2.1.0', addon: 'not_connected' }], [])]
    await show(createElement(Machines))
    expect(switches()).toEqual([])
    await act(async () => root.unmount())
    host.remove()
    // On a machine that runs Windows with an It that does not reopen conversations there, the switch is not there, and why is said in its place
    watched['machines:list'] = [{ ...machine(Date.now(), found, ['claude-code', 'codex']), system: 'win32' }]
    await show(createElement(Machines))
    expect(switches()).toEqual([])
    expect(host.textContent).toContain('This Windows machine runs an It that does not reopen closed conversations there. Update It on it')
    await act(async () => root.unmount())
    host.remove()
    // And with one that says it does, the switch is there as on any other system
    watched['machines:list'] = [{ ...machine(Date.now(), found, ['claude-code', 'codex']), system: 'win32', reopens: true }]
    await show(createElement(Machines))
    expect(switches()).toEqual([
      ['Auto-wake Claude Code, the desk', false],
      ['Auto-wake Codex, the desk', false],
    ])
    expect(host.textContent).not.toContain('does not reopen closed conversations')
  })
})

describe('giving a machine another name', () => {
  test('however the field is left, by Escape, by Cancel or by saving, the keyboard is back on Rename', async () => {
    watched['machines:list'] = [
      { id: 'machine-1', name: 'the desk', lastSeenAt: Date.now(), connectorVersion: '0.1.0', system: 'linux', harnesses: [], wanted: [], wakes: [] },
    ]
    const { Machines } = await import('./machines')
    await show(createElement(Machines))
    const field = () => host.querySelector<HTMLInputElement>('input[aria-label="Machine name"]')
    for (const leave of ['Escape', 'Cancel', 'Save']) {
      await press('Rename')
      expect([leave, document.activeElement === field()]).toEqual([leave, true])
      if (leave === 'Escape') await act(async () => void field()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      else await press(leave)
      expect([leave, field(), document.activeElement?.textContent]).toEqual([leave, null, 'Rename'])
    }
    expect(calls.filter((fn) => fn === 'machines:rename').length).toBe(1)
  })
})

describe('revoking a machine', () => {
  test('the owner is asked first, and told how a machine that joined is used again: by leaving and being added again', async () => {
    watched['machines:list'] = [{ id: 'machine-1', name: 'the desk', lastSeenAt: Date.now(), connectorVersion: '0.1.0', harnesses: [], wanted: [], wakes: [] }]
    const { Machines } = await import('./machines')
    await show(createElement(Machines))
    await press('Revoke')
    expect(question()).toBe(
      'Revoke “the desk”? Its agents can ask nothing more of It from this moment, though an upload already begun may still finish. To use it again, run it logout on it and add it again with “Add a machine”.',
    )
    // A command is drawn as one, since "run it" reads as words
    expect([...document.querySelectorAll('.modal-panel.asking code')].map((c) => c.textContent)).toEqual(['it logout'])
    // Not confirmed, nothing is asked of the backend
    await answer(false)
    expect(calls).toEqual([])
    await press('Revoke')
    await answer(true)
    expect(calls).toEqual(['machines:revoke'])
  })

  test('hands the keyboard on as its card goes: to the next machine, or to the one before it', async () => {
    const one = { id: 'machine-1', name: 'the desk', lastSeenAt: Date.now(), connectorVersion: '0.1.0', harnesses: [], wanted: [], wakes: [] }
    const all = [one, { ...one, id: 'machine-2', name: 'the server' }, { ...one, id: 'machine-3', name: 'the attic' }]
    const { Machines } = await import('./machines')
    watched['machines:list'] = all
    await show(createElement(Machines))
    const on = () => document.activeElement?.getAttribute('aria-label')
    host.querySelector<HTMLButtonElement>('[aria-label="Revoke the server"]')!.focus()
    watched['machines:list'] = [all[0], all[2]]
    await act(async () => root.render(createElement(Machines)))
    expect(on()).toBe('Rename the attic')
    watched['machines:list'] = [all[0]]
    await act(async () => root.render(createElement(Machines)))
    expect(on()).toBe('Rename the desk')
  })
})

describe('adding a machine', () => {
  test('opened while It cannot be reached, it says that the code is made when It is back, and asks for one only then', async () => {
    watched['network:get'] = { on: true, addresses: [LAN] }
    await connectionTo(false)
    const { Machines } = await import('./machines')
    await show(createElement(Machines))
    await press('Add a machine')
    expect(text('.modal-panel .modal-lede')).toBe('Can’t reach It. The code is made when It is back.')
    expect(calls).toEqual([])
    await connectionTo(true)
    expect(calls).toEqual(['sessions:inviteMachine'])
  })

  const machines = async () => {
    const { Machines } = await import('./machines')
    await show(createElement(Machines))
  }

  test('with the network on, the owner says what the other computer is and is given only what to run there: one line that installs It and joins on macOS or Linux, the install and then the joining on Windows, and the joining alone where It is there already, each with the machine’s address on the network and a code that works once', async () => {
    watched['network:get'] = { on: true, addresses: [LAN, SIX] }
    await machines()
    expect(calls).toEqual([])
    await press('Add a machine')
    expect(calls).toEqual(['sessions:inviteMachine'])
    const tab = (name: string) => [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent === name) as HTMLButtonElement
    expect([...document.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(['macOS or Linux', 'Windows', 'Has It'])
    expect(tab('macOS or Linux').getAttribute('aria-selected')).toBe('true')
    // First the line that installs and joins: It installed by itself at a terminal is set up there, and a computer with an It of its own cannot join
    expect(document.querySelector('.pairing .modal-lede')!.textContent).toBe('Run this on the other computer. It installs It there and joins it to this one.')
    expect(text('.pair-command.install code')).toBe(
      `curl -fsSL https://github.com/Aaryan-Kapoor/it/releases/latest/download/install.sh | sh -s -- login --url ${LAN} --code ${CODE}`,
    )
    expect([...document.querySelectorAll('.pair-command')]).toHaveLength(1)
    expect(document.body.textContent).toContain(
      'This code joins one machine, once, within ten minutes. That machine can pair a browser as yours, so join only computers you would trust with everything It holds.',
    )
    expect(document.querySelector('.pairing')!.textContent).not.toContain('localhost')
    // On Windows It is installed first, and the joining alone is what is pasted where the install asks
    await press('Windows')
    expect(tab('Windows').getAttribute('aria-selected')).toBe('true')
    expect(text('.pair-command.windows code')).toBe('irm https://github.com/Aaryan-Kapoor/it/releases/latest/download/install.ps1 | iex')
    expect(document.querySelector('.pairing [role="tabpanel"]')!.textContent).toContain(
      'When it asks where your It is, choose “On another computer of mine” and paste this line.',
    )
    expect(text('.pair-command.join code')).toBe(`it login --url ${LAN} --code ${CODE}`)
    expect(document.querySelector('.pair-command.install')).toBeNull()
    // And the joining alone is all that a computer needs that has the command already
    await press('Has It')
    expect(text('.pair-command.join code')).toBe(`it login --url ${LAN} --code ${CODE}`)
    expect([...document.querySelectorAll('.pair-command')]).toHaveLength(1)
    // Another of the machine's addresses can be chosen, and one under IPv6 is written so that a shell reads it as one word, in every command
    await choose(SIX)
    expect(text('.pair-command.join code')).toBe(`it login --url "${SIX}" --code ${CODE}`)
    await press('macOS or Linux')
    expect(text('.pair-command.install code')).toBe(
      `curl -fsSL https://github.com/Aaryan-Kapoor/it/releases/latest/download/install.sh | sh -s -- login --url "${SIX}" --code ${CODE}`,
    )
    // The arrow keys move along the tabs
    await act(async () => {
      tab('macOS or Linux').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    })
    expect(tab('Has It').getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tab('Has It'))
  })

  test('It’s address over https, which `it login` refuses, is in no command: another is given, and with none the network is offered as with no address at all', async () => {
    const SECURE = 'https://studio.tail1234.ts.net:4702'
    watched['network:get'] = { on: true, addresses: [SECURE, LAN] }
    await machines()
    await press('Add a machine')
    await press('Has It')
    expect(text('.pair-command.join code')).toBe(`it login --url ${LAN} --code ${CODE}`)
    expect(document.querySelector('.pairing')!.textContent).not.toContain('https://studio')
    // With the network off it is the one address there is, and no machine can join at it
    await networkIs({ on: false, addresses: [SECURE] })
    expect(document.querySelector('.pair-command')).toBeNull()
    expect(document.querySelector('.pairing')!.textContent).toContain('Only the machine It runs on can reach It.')
  })

  test('with the network off, it says to run `it network on` first, since another computer cannot reach It, and the command appears once it is on', async () => {
    await machines()
    await press('Add a machine')
    expect(document.querySelector('.pair-command')).toBeNull()
    expect(text('.pairing .copyable-text')).toBe('it network on')
    await networkIs({ on: true, addresses: [LAN] })
    expect(text('.pair-command.install code')).toBe(
      `curl -fsSL https://github.com/Aaryan-Kapoor/it/releases/latest/download/install.sh | sh -s -- login --url ${LAN} --code ${CODE}`,
    )
    expect(calls).toEqual(['sessions:inviteMachine'])
  })

  test('a code that has run out is taken down, and what the backend refused is said', async () => {
    vi.useFakeTimers()
    watched['network:get'] = { on: true, addresses: [LAN] }
    answers['sessions:inviteMachine'] = () => ({ code: CODE, expiresAt: Date.now() + 20_000 })
    await machines()
    await press('Add a machine')
    expect(document.querySelector('.pair-command')).not.toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(document.querySelector('.pair-command')).toBeNull()
    expect(document.body.textContent).toContain('That code has run out.')
    const { ConvexError } = await import('convex/values')
    answers['sessions:inviteMachine'] = () => Promise.reject(new ConvexError({ code: 'rate_limited', message: 'Too many at once. Try again in a moment.' }))
    await press('Make another')
    expect(text('[role="alert"]')).toBe('Too many at once. Try again in a moment.')
  })

  test('Try again for a code that was refused says that one is being made, and asks for one, however often it is pressed', async () => {
    const { ConvexError } = await import('convex/values')
    let answer!: { yes: (v: unknown) => void; no: (e: unknown) => void }
    answers['sessions:inviteMachine'] = () => new Promise((yes, no) => (answer = { yes, no }))
    watched['network:get'] = { on: true, addresses: [LAN] }
    await machines()
    await press('Add a machine')
    const refuse = () => act(async () => answer.no(new ConvexError({ code: 'rate_limited', message: 'Too many at once. Try again in a moment.' })))
    const lede = () => document.querySelector('.pairing .modal-lede')?.textContent ?? null
    expect(lede()).toBe('Making a code…')
    await refuse()
    expect([lede(), text('[role="alert"]')]).toEqual([null, 'Too many at once. Try again in a moment.'])
    const again = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!
    again.focus()
    for (let n = 0; n < 3; n++) await press('Try again')
    expect([lede(), document.querySelector('.pairing [role="alert"]')]).toEqual(['Making a code…', null])
    expect(calls.filter((fn) => fn === 'sessions:inviteMachine')).toHaveLength(2)
    // Refused again, it is said again, and the keyboard is still where it is pressed
    await refuse()
    expect([text('[role="alert"]'), document.activeElement === again]).toEqual(['Too many at once. Try again in a moment.', true])
    await press('Try again')
    await act(async () => answer.yes({ code: CODE, expiresAt: Date.now() + 60_000 }))
    expect(document.querySelector('.pair-command')).not.toBeNull()
  })

  const MACHINE = {
    id: 'machine-1',
    name: 'the desk',
    lastSeenAt: Date.now(),
    connectorVersion: '0.1.0',
    system: 'linux',
    harnesses: [],
    wanted: [],
    wakes: [],
  }

  test('says once the other computer has joined that it has, and shows the spent code no more', async () => {
    watched['network:get'] = { on: true, addresses: [LAN] }
    watched['machines:list'] = [MACHINE]
    await machines()
    await press('Add a machine')
    expect(document.querySelector('.pair-command')).not.toBeNull()
    watched['machines:list'] = [MACHINE, { ...MACHINE, id: 'machine-2', name: 'studio' }]
    await act(async () => root.render(createElement(shown.type, shown.props as object)))
    expect(document.querySelector('.pair-command')).toBeNull()
    expect(text('.pairing [role="status"]')).toBe('studio has joined. Its agent apps are shown under Machines once It has looked for them there.')
    expect(document.querySelector('.pairing')!.textContent).not.toContain('This code joins one machine')
    expect(text('.pairing .modal-actions')).toBe('Done')
  })

  test('refused a code, another can be asked for from the dialog, as in “Add a display”', async () => {
    const { ConvexError } = await import('convex/values')
    watched['network:get'] = { on: true, addresses: [LAN] }
    answers['sessions:inviteMachine'] = () => Promise.reject(new ConvexError({ code: 'rate_limited', message: 'Too many at once. Try again in a moment.' }))
    await machines()
    await press('Add a machine')
    expect(text('.pairing [role="alert"]')).toBe('Too many at once. Try again in a moment.')
    expect(text('.pairing .modal-actions')).toBe('Close')
    answers['sessions:inviteMachine'] = () => ({ code: CODE, expiresAt: Date.now() + 600_000 })
    await press('Try again')
    expect(host.querySelector('.pairing [role="alert"]')).toBeNull()
    expect(text('.pair-command.install code')).toContain(`--code ${CODE}`)
  })

  test('with the most machines It keeps, the code is given with a word that the machine it joins is refused until one is revoked', async () => {
    watched['network:get'] = { on: true, addresses: [LAN] }
    watched['machines:list'] = Array.from({ length: 25 }, (_, i) => ({ ...MACHINE, id: `machine-${i + 1}`, name: `Computer ${i + 1}` }))
    await machines()
    await press('Add a machine')
    expect(text('.pairing .error')).toBe(
      'It has 25 machines, the most it keeps, so the machine this code joins is refused until you revoke one you no longer use, under Machines.',
    )
  })
})

describe('the network as a switch', () => {
  /** The name the stand-in backend gives each asking, which is what its answer is known by. */
  const ASKED = 1_800_000_000_000
  const UNTAKEN = 8000
  const GIVEN_UP = 30_000
  beforeEach(() => {
    answers['network:ask'] = () => ({ asked: ASKED })
  })
  /** How the door stands where the service says enough of itself for the switch to be offered. */
  const stands = (more: Record<string, unknown> = {}) => ({
    on: false,
    addresses: [],
    tailnet: false,
    canTailnet: false,
    exposed: null,
    asked: null,
    answered: null,
    ...more,
  })
  const ways = () => [...host.querySelectorAll<HTMLInputElement>('.net-way input')]
  const said = () => text('.net-said')
  const pick = (n: number) => act(async () => ways()[n]!.click())
  /** Whether what was chosen is still being done, and nothing more can be chosen meanwhile. */
  const turns = () => host.querySelector('.net-ways')!.getAttribute('aria-disabled') === 'true'
  const networkStands = (more: Record<string, unknown>) => networkIs(stands(more) as never)
  async function panel() {
    const { NetworkSwitch } = await import('./network')
    await show(createElement(NetworkSwitch))
  }

  test('shows how the network stands, offers the tailnet only where the machine is on one, and asks the backend for what is chosen', async () => {
    watched['network:get'] = stands()
    await panel()
    expect(ways().map((w) => [w.checked, w.disabled])).toEqual([
      [true, false],
      [false, false],
      [false, true],
    ])
    expect(host.textContent).toContain('Tailscale was not found on the machine It runs on.')
    await pick(1)
    expect(calls).toEqual(['network:ask'])
    expect(asked).toEqual([{ to: 'on' }])
    // What was chosen is shown as chosen while it is being done, and nothing more can be chosen meanwhile
    expect(ways()[1]!.checked).toBe(true)
    expect(turns()).toBe(true)
    expect(said()).toBe('Turning the network on…')
    // The service opened its door and said so, of this very asking: the switch is as the door is, and says no more
    await networkStands({ on: true, addresses: [LAN], answered: { to: 'on', at: Date.now() + 1000, ok: true, asked: ASKED } })
    expect(ways().map((w) => w.checked)).toEqual([false, true, false])
    expect(said()).toBeNull()
    expect(turns()).toBe(false)
  })

  test('the arrows move among the choices and choose none, Space or Enter chooses the one they are on, and the keyboard stays there while it is done', async () => {
    watched['network:get'] = stands({ canTailnet: true })
    await panel()
    ways()[0]!.focus()
    // On the way to the tailnet It is opened to nobody
    for (const n of [1, 2, 0]) expect([await arrow('ArrowDown'), document.activeElement === ways()[n]]).toEqual([true, true])
    // With Shift too, which a browser chooses with all the same
    expect([await arrow('ArrowUp', { shiftKey: true }), document.activeElement === ways()[2]]).toEqual([true, true])
    expect([asked, ways().map((w) => w.checked)]).toEqual([[], [true, false, false]])
    await arrow('Enter')
    expect(asked).toEqual([{ to: 'tailscale' }])
    expect([turns(), document.activeElement === ways()[2], ways()[2]!.matches(':disabled')]).toEqual([true, true, false])
    // Nothing more is asked for until that is done
    await arrow('ArrowUp')
    await arrow('Enter')
    expect([asked.length, ways().map((w) => w.checked)]).toEqual([1, [false, false, true]])
  })

  test('says why in a sentence where the service could not do what was asked, and goes back to how the door stands', async () => {
    watched['network:get'] = stands({ canTailnet: true })
    await panel()
    expect(ways()[2]!.disabled).toBe(false)
    await pick(1)
    await networkStands({ canTailnet: true, answered: { to: 'on', at: Date.now() + 1000, ok: false, why: 'cannot_listen', asked: ASKED } })
    expect(ways().map((w) => w.checked)).toEqual([true, false, false])
    expect(said()).toContain('It could not listen on the network addresses of the machine It runs on, so the network is left off.')
  })

  test('an answer is this asking’s only if it names it: one for an earlier asking, or for what another tab asked, is not taken for it', async () => {
    watched['network:get'] = stands({ answered: { to: 'on', at: Date.now() - 60_000, ok: false, why: 'cannot_listen', asked: ASKED - 5 } })
    await panel()
    // What failed a minute ago was asked somewhere else, or before this was opened: nothing is said of it here
    expect(said()).toBeNull()
    await pick(1)
    expect(said()).toBe('Turning the network on…')
    // The other tab's asking is answered, as refused, a moment after this one was made: this one goes on waiting, and says nothing of that
    await networkStands({ asked: { to: 'on', at: ASKED }, answered: { to: 'on', at: Date.now() + 500, ok: false, why: 'cannot_listen', asked: ASKED - 1 } })
    expect(said()).toBe('Turning the network on…')
    // Its own answer ends it
    await networkStands({ on: true, addresses: [LAN], answered: { to: 'on', at: Date.now() + 1000, ok: true, asked: ASKED } })
    expect(said()).toBeNull()
    expect(ways().map((w) => w.checked)).toEqual([false, true, false])
    // And it is over for good: what another tab is refused afterwards is not said here as this one's
    await networkStands({ on: true, addresses: [LAN], answered: { to: 'tailscale', at: Date.now() + 2000, ok: false, why: 'no_tailnet', asked: ASKED + 7 } })
    expect(said()).toBeNull()
    expect(turns()).toBe(false)
  })

  test('an asking that another took the place of before the service came to it is over, with nothing said, and the choice is as the network stands', async () => {
    watched['network:get'] = stands()
    await panel()
    await pick(1)
    // Another tab asked for something else before this one was taken up
    await networkStands({ asked: { to: 'off', at: ASKED + 3 } })
    expect(said()).toBeNull()
    expect(ways().map((w) => w.checked)).toEqual([true, false, false])
    expect(turns()).toBe(false)
  })

  test('nothing is drawn anew by the clock while nothing asked is waited for', async () => {
    vi.useFakeTimers()
    watched['network:get'] = stands()
    const { useNetwork } = await import('./network')
    let drawn = 0
    let ask!: ReturnType<typeof useNetwork>['ask']
    function Watching() {
      drawn++
      ask = useNetwork().ask
      return null
    }
    await show(createElement(Watching))
    drawn = 0
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
    expect(drawn).toBe(0)
    // And each second while it is
    await act(async () => void (await ask('on', async () => true)))
    drawn = 0
    await act(async () => void (await vi.advanceTimersByTimeAsync(1000)))
    expect(drawn).toBeGreaterThan(0)
  })

  test('nobody is left at a choice they cannot make: an asking that nothing is heard of gives the choice back, and says so', async () => {
    vi.useFakeTimers()
    watched['network:get'] = stands()
    await panel()
    await pick(1)
    await act(async () => void (await vi.advanceTimersByTimeAsync(UNTAKEN + 1500)))
    expect(said()).toContain('It has not taken that yet.')
    // The command it names is shown as a command, and not between backticks
    expect(host.querySelector('.net-said code')!.textContent).toBe('it status')
    expect(said()).not.toContain('`')
    expect(turns()).toBe(true)
    await act(async () => void (await vi.advanceTimersByTimeAsync(GIVEN_UP)))
    expect(said()).toBe('It has not said what became of that. The choice shows how the network stands now.')
    expect(turns()).toBe(false)
    expect(ways().map((w) => w.checked)).toEqual([true, false, false])
  })

  test('the waiting is counted by this browser’s own clock: one that is an hour ahead of the machine It runs on is given the choice back as soon', async () => {
    vi.useFakeTimers()
    const { learnClock } = await import('./lib')
    // As a heartbeat's answer teaches the site: the backend's clock is an hour behind this browser's
    learnClock(Date.now() - 3_600_000)
    try {
      watched['network:get'] = stands()
      await panel()
      await pick(1)
      await act(async () => void (await vi.advanceTimersByTimeAsync(UNTAKEN + 1500)))
      expect(said()).toContain('It has not taken that yet.')
      await act(async () => void (await vi.advanceTimersByTimeAsync(GIVEN_UP)))
      expect(said()).toBe('It has not said what became of that. The choice shows how the network stands now.')
      expect(turns()).toBe(false)
    } finally {
      learnClock(Date.now())
    }
  })

  test('an asking that was given up on and is refused afterwards leaves the next asking alone: that one goes on, and what is said is its own', async () => {
    vi.useFakeTimers()
    const { ConvexError } = await import('convex/values')
    let refuse!: (err: unknown) => void
    answers['network:ask'] = () =>
      new Promise((_, reject) => {
        refuse = reject
      })
    watched['network:get'] = stands()
    await panel()
    await pick(1)
    await act(async () => void (await vi.advanceTimersByTimeAsync(GIVEN_UP + 1500)))
    expect(said()).toBe('It has not said what became of that. The choice shows how the network stands now.')
    // Asked again, and this time the backend takes it
    answers['network:ask'] = () => ({ asked: ASKED })
    await pick(1)
    expect(said()).toBe('Turning the network on…')
    // The first asking is refused only now
    await act(async () => refuse(new ConvexError({ code: 'busy', message: 'The first asking was refused.' })))
    expect(said()).toBe('Turning the network on…')
    expect(turns()).toBe(true)
    // And the second is still known by its name when the service answers it
    await networkStands({ answered: { to: 'on', at: Date.now() + 1000, ok: false, why: 'cannot_listen', asked: ASKED } })
    expect(said()).toContain('It could not listen on the network addresses of the machine It runs on, so the network is left off.')
    expect(turns()).toBe(false)
  })

  test('an asking the backend refuses is over at once, and what the backend said is shown', async () => {
    const { ConvexError } = await import('convex/values')
    answers['network:ask'] = () => Promise.reject(new ConvexError({ code: 'busy', message: 'The asking was refused.' }))
    watched['network:get'] = stands()
    await panel()
    await pick(1)
    expect(said()).toBe('The asking was refused.')
    expect(turns()).toBe(false)
  })

  test('a choice made while It cannot be reached is refused at once and never made later, with a question asked before it and without one', async () => {
    const away = 'Can’t reach It, so nothing was changed. Try again when It is back.'
    watched['network:get'] = stands()
    await connectionTo(false)
    await panel()
    await pick(1)
    // The choice is as the network stands, and can be made again
    expect(said()).toBe(away)
    expect(ways().map((w) => w.checked)).toEqual([true, false, false])
    expect(turns()).toBe(false)
    await act(async () => root.unmount())
    host.remove()
    // From a browser that would lose It by it, in the question
    browser.reconfigure({ url: `${LAN}/displays` })
    watched['network:get'] = stands({ on: true, addresses: [LAN] })
    await panel()
    await pick(0)
    await answer(true)
    expect(question()).toContain('Turn the network off?')
    expect(text('.modal-panel.asking [role="alert"]')).toBe(away)
    await connectionTo(true)
    await act(async () => new Promise((r) => setTimeout(r, 20)))
    expect(calls).toEqual([])
    // Pressed again in the same question, it is made, and followed as any other is
    await act(async () => document.querySelector<HTMLButtonElement>('.modal-panel.asking .danger')!.click())
    expect(asked).toEqual([{ to: 'off' }])
    expect([question(), said()]).toEqual([null, 'Turning the network off…'])
  })

  test('the three choices say who each lets in, and the tailnet is offered as the one for a phone', async () => {
    watched['network:get'] = stands({ canTailnet: true })
    await panel()
    const shown = [...host.querySelectorAll('.net-way')].map((way) => [way.querySelector('b')!.textContent, way.querySelector('small')!.textContent])
    expect(shown).toEqual([
      ['Only the machine It runs on', 'Nothing but the machine It runs on can open It.'],
      [
        'Anyone on this network',
        'Any device on the same Wi-Fi or wired network can open It and its pairing screen, over plain http. On shared Wi-Fi that is everyone there. Not the internet.',
      ],
      ['My tailnet only', 'Only your own devices that are signed in to Tailscale, wherever they are. The choice for a phone.'],
    ])
  })

  test('where It answers over https through Tailscale, turning the network off is not said to keep every other device out', async () => {
    const HTTPS = 'https://laptop.tail1234.ts.net:4702'
    const off = () => host.querySelector('.net-way small')!
    for (const on of [false, true]) {
      watched['network:get'] = stands({ on, canTailnet: true, addresses: [HTTPS, ...(on ? [LAN] : [])] })
      await panel()
      expect(off().textContent).toBe(
        `Only the machine It runs on can open It, and devices on your tailnet at ${HTTPS}, until it https off is run on that machine.`,
      )
      expect(off().querySelector('code')!.textContent).toBe('it https off')
      await act(async () => root.unmount())
      host.remove()
    }
    watched['network:get'] = stands()
    await panel()
    expect(off().textContent).toBe('Nothing but the machine It runs on can open It.')
  })

  test('on a machine the internet reaches, "on" is still the network the machine is on, and is turned on with nothing asked first', async () => {
    watched['network:get'] = stands({ exposed: 'has a public address (203.0.113.7)' })
    await panel()
    expect(host.textContent).toContain('Anyone on this network')
    expect(host.textContent).not.toContain('the internet included')
    await pick(1)
    expect(question()).toBeNull()
    expect(asked).toEqual([{ to: 'on' }])
  })

  test('No Funnel warning is shown when Tailscale is absent', async () => {
    watched['network:get'] = stands({ on: false, funnel: 'off' })
    await panel()
    expect(host.querySelector('.net-exposure')).toBeNull()
    expect(host.textContent).not.toContain('could not check Tailscale')
    expect(ways()[0]!.checked).toBe(true)
  })

  test('A persistent Funnel warning leaves the applied network switch state available', async () => {
    watched['network:get'] = stands({ on: true, funnel: 'unknown', addresses: [LAN] })
    await panel()
    expect(ways()[1]!.checked).toBe(true)
    expect(host.querySelector('.net-way[data-on] input')).toBe(ways()[1])
    expect(host.querySelector('.net-said')).toBeNull()
    expect(host.querySelector('.net-exposure')?.getAttribute('role')).toBe('status')
  })

  test('Funnel warnings remain visible with networking off', async () => {
    watched['network:get'] = stands({ on: false, funnel: 'public' })
    await panel()
    expect(host.textContent).toContain('Tailscale Funnel makes It public, even with the network off.')
    expect(host.textContent).toContain('These settings do not turn it off.')
  })

  test('An unsuccessful Funnel inspection warns before privacy is assumed', async () => {
    watched['network:get'] = stands({ on: false, funnel: 'unknown' })
    await panel()
    expect(host.textContent).toContain('It could not check Tailscale Funnel.')
  })

  test('where It answers the internet too, which only the command turns on, that is said above the three, none of them is shown chosen, and choosing one asks for it', async () => {
    watched['network:get'] = stands({ on: true, internet: true, addresses: [LAN], exposed: 'has a public address (203.0.113.7)' })
    await panel()
    expect(ways().map((w) => w.checked)).toEqual([false, false, false])
    expect(said()).toBe(
      'It answers the internet too, over plain http, because it network internet was run on the machine It runs on, and that machine has a public address (203.0.113.7). Choosing one of these stops that.',
    )
    // On the machine It runs on there is nothing to lose, and nothing is asked
    await pick(1)
    expect(question()).toBeNull()
    expect(asked).toEqual([{ to: 'on' }])
  })

  test('where It answers the internet too, a browser that came from elsewhere is told before It is kept to the network the machine is on, and nothing is done on a no', async () => {
    browser.reconfigure({ url: 'http://[2001:db8::20]:4700/displays' })
    watched['network:get'] = stands({ on: true, internet: true, addresses: [LAN] })
    await panel()
    await pick(1)
    expect(question()).toBe(
      'Keep It to this network? Kept to the network the machine It runs on is on, It answers this browser only if it reached It there, and not over the internet. If it did not, it loses It, and the internet is opened to again only at that machine.',
    )
    await answer(false)
    expect(calls).toEqual([])
    await pick(1)
    await answer(true)
    expect(asked).toEqual([{ to: 'on' }])
  })

  test('a browser that came over the network is told what it loses before the network is turned off from it', async () => {
    browser.reconfigure({ url: `${LAN}/displays` })
    watched['network:get'] = stands({ on: true, addresses: [LAN] })
    await panel()
    await pick(0)
    expect(question()).toContain('Turn the network off? This browser reaches It over the network. With the network off it loses It')
    expect(document.querySelector('.modal-panel.asking .danger')?.textContent).toBe('Turn it off')
    await answer(false)
    expect(calls).toEqual([])
    // On the machine It runs on there is nothing to lose, and nothing is asked
    browser.reconfigure({ url: HOME })
    await act(async () => root.unmount())
    host.remove()
    await panel()
    await pick(0)
    expect(question()).toBeNull()
    expect(asked).toEqual([{ to: 'off' }])
  })

  test('shown in two places at once, as on the Displays page and in the dialog over it, each shows how the network stands', async () => {
    watched['network:get'] = stands()
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    await press('Add a display')
    // Two of them are on the screen, and the browser lets one of a group of the same name be chosen: so each is a group of its own
    const all = [...document.querySelectorAll<HTMLInputElement>('.net-way input')]
    expect(all).toHaveLength(6)
    expect(all.map((w) => w.checked)).toEqual([true, false, false, true, false, false])
    expect(new Set(all.map((w) => w.name)).size).toBe(2)
  })

  test('where the service says too little of itself for a switch, as one of an earlier It does, the command is shown as before', async () => {
    // Only how the door stands, and nothing of a tailnet
    watched['network:get'] = { on: false, addresses: [] }
    const { NoAddress, useWhere } = await import('./network')
    const Asked = () => createElement(NoAddress, { where: useWhere() })
    await show(createElement(Asked))
    expect(text('.copyable-text')).toBe('it network on')
    expect(host.querySelector('.net')).toBeNull()
    // And with a service that says enough, the place of the command is the switch
    await networkIs(stands() as never)
    expect(host.querySelector('.copyable')).toBeNull()
    expect(ways()).toHaveLength(3)
  })
})

describe('where the links agents give are', () => {
  const HERE = 'http://localhost:4700'
  const NAMED = 'http://studio.tail1234.ts.net:4700'
  /** How the door stands, with the places the links can be at as the backend gives them. */
  const stands = (more: Record<string, unknown> = {}) => ({
    on: false,
    addresses: [],
    tailnet: false,
    canTailnet: true,
    exposed: null,
    asked: null,
    answered: null,
    link: 'local',
    links: { local: HERE },
    ...more,
  })
  beforeEach(() => {
    answers['network:link'] = () => null
  })
  const places = () => [...host.querySelectorAll<HTMLInputElement>('.link-way input')]
  /** Each place shown, by its name and the address its links are at, which a place It cannot be reached at has none of. */
  const offered = () =>
    [...host.querySelectorAll('.link-way')].map((way) => [way.querySelector('b')!.firstChild!.textContent, way.querySelector('.mono')?.textContent ?? null])
  const chosen = () => places().map((place) => place.checked)
  async function panel() {
    const { LinkChoice } = await import('./network')
    await show(createElement(LinkChoice))
  }

  test('with the network off, the machine It runs on is the one place offered, and the person is told that another comes once another device can reach It', async () => {
    watched['network:get'] = stands()
    await panel()
    expect(offered()).toEqual([['The machine It runs on', HERE]])
    expect(chosen()).toEqual([true])
    expect(text('.net-said')).toBe('Another place is offered here once another device can reach It.')
  })

  test('kept to the tailnet, the name there is offered with its address, and choosing it asks the backend for it', async () => {
    watched['network:get'] = stands({ on: true, addresses: [NAMED], tailnet: true, links: { local: HERE, tailnet: NAMED } })
    await panel()
    expect(offered()).toEqual([
      ['The machine It runs on', HERE],
      ['My tailnet', NAMED],
    ])
    expect(chosen()).toEqual([true, false])
    await act(async () => places()[1]!.click())
    expect(calls).toEqual(['network:link'])
    expect(asked).toEqual([{ to: 'tailnet' }])
    // The backend took it, and says so
    await networkIs(stands({ on: true, addresses: [NAMED], tailnet: true, link: 'tailnet', links: { local: HERE, tailnet: NAMED } }) as never)
    expect(chosen()).toEqual([false, true])
    expect(host.querySelector('.net-said')).toBeNull()
  })

  test('the arrows move among the places and choose none, and Enter chooses the one they are on, where the keyboard stays', async () => {
    watched['network:get'] = stands({ on: true, addresses: [NAMED], tailnet: true, links: { local: HERE, tailnet: NAMED } })
    answers['network:link'] = () => new Promise(() => {})
    await panel()
    places()[0]!.focus()
    expect([await arrow('ArrowDown'), document.activeElement === places()[1], asked]).toEqual([true, true, []])
    await arrow('Enter')
    expect([asked, document.activeElement === places()[1], places()[1]!.matches(':disabled')]).toEqual([[{ to: 'tailnet' }], true, false])
    // Until It has answered, no other is asked for
    await act(async () => places()[0]!.click())
    expect(asked).toHaveLength(1)
  })

  test('chosen while It cannot be reached, it is said to wait', async () => {
    const { connectionBy, Toasts, WAITS } = await import('./notifications')
    const { LinkChoice } = await import('./network')
    watched['network:get'] = stands({ on: true, addresses: [NAMED], tailnet: true, links: { local: HERE, tailnet: NAMED } })
    answers['network:link'] = () => new Promise(() => {})
    connectionBy(() => false)
    try {
      await show(createElement('div', null, createElement(LinkChoice), createElement(Toasts)))
      await act(async () => places()[1]!.click())
      await act(async () => new Promise((r) => setTimeout(r, 850)))
      expect(text('.toast')).toBe(WAITS)
    } finally {
      connectionBy(() => true)
    }
  })

  test('on for the network the machine is on, the name on the tailnet and the address on the network are both offered, the address as this network’s whatever the machine', async () => {
    watched['network:get'] = stands({ on: true, addresses: [LAN], links: { local: HERE, tailnet: NAMED, network: LAN } })
    await panel()
    expect(offered()).toEqual([
      ['The machine It runs on', HERE],
      ['My tailnet', NAMED],
      ['This network', LAN],
    ])
    await networkIs(stands({ on: true, addresses: [LAN], exposed: 'has a public address (203.0.113.7)', links: { local: HERE, network: LAN } }) as never)
    expect(offered()).toEqual([
      ['The machine It runs on', HERE],
      ['This network', LAN],
    ])
  })

  test('a choice It cannot be reached at any more is shown as it is, chosen and marked as not reachable now, with what the links use meanwhile', async () => {
    watched['network:get'] = stands({ link: 'tailnet' })
    await panel()
    expect(offered()).toEqual([
      ['The machine It runs on', HERE],
      ['My tailnet', null],
    ])
    // The choice is the one that was made, and not this computer, which would leave nothing to choose to give it up
    expect(chosen()).toEqual([false, true])
    expect(places()[1]!.disabled).toBe(true)
    const tailnet = host.querySelectorAll('.link-way')[1]!
    expect(tailnet.querySelector('.chip')!.textContent).toBe('Not reachable now')
    expect(tailnet.textContent).toContain(
      'It cannot be reached there as the network stands, so until it can, links are at the machine It runs on. Choose that to keep them there.',
    )
    // Two places are shown, so nothing is said of another to come
    expect(host.querySelector('.net-said')).toBeNull()
  })

  test('choosing the machine It runs on while the choice made cannot be reached asks the backend for it, and the place that cannot be reached goes', async () => {
    watched['network:get'] = stands({ link: 'network' })
    await panel()
    expect(offered()).toEqual([
      ['The machine It runs on', HERE],
      ['This network', null],
    ])
    await act(async () => places()[0]!.click())
    expect(calls).toEqual(['network:link'])
    expect(asked).toEqual([{ to: 'local' }])
    // The backend took it, and says so
    await networkIs(stands() as never)
    expect(offered()).toEqual([['The machine It runs on', HERE]])
    expect(chosen()).toEqual([true])
    expect(text('.net-said')).toBe('Another place is offered here once another device can reach It.')
  })

  test('a choice the backend refuses is said in its words, and the choice goes back to where the links are', async () => {
    const { ConvexError } = await import('convex/values')
    answers['network:link'] = () => Promise.reject(new ConvexError({ code: 'invalid', message: 'It answers only the machine it runs on.' }))
    watched['network:get'] = stands({ on: true, addresses: [LAN], links: { local: HERE, network: LAN } })
    await panel()
    await act(async () => places()[1]!.click())
    expect(text('[role="alert"]')).toBe('It answers only the machine it runs on.')
    expect(chosen()).toEqual([true, false])
    expect(host.querySelector<HTMLFieldSetElement>('.link-ways')!.disabled).toBe(false)
  })

  test('the Displays page has it under its own heading after the network, and a backend that says nothing of links is shown nothing of it', async () => {
    watched['network:get'] = stands({ on: true, addresses: [NAMED], tailnet: true, links: { local: HERE, tailnet: NAMED } })
    const { Displays } = await import('./settings')
    await show(createElement(Displays, { thisDisplay: 'display-1' }))
    const headings = [...host.querySelectorAll('h2')].map((h) => h.textContent)
    expect(headings.indexOf('Links agents give')).toBe(headings.indexOf('Network') + 1)
    expect(places()).toHaveLength(2)
    // Two places at once on the page, the network's and the links', each a choice of its own
    expect(new Set([...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map((r) => r.name)).size).toBe(2)
    await networkIs({ on: true, addresses: [NAMED], tailnet: true, canTailnet: true } as never)
    expect([...host.querySelectorAll('h2')].map((h) => h.textContent)).not.toContain('Links agents give')
    expect(places()).toHaveLength(0)
  })
})
