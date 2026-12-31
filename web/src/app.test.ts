// The whole site, in a stand-in browser with a stand-in backend and a stand-in for the door.
// What it must get right: a browser that is not paired is shown how to pair and nothing else,
// pairing registers it as a display, a display the person forgot comes back only by being
// paired again, a screen is shown nothing of the owner's, and signing out stops this display's
// pages before it ends the session.
import { getFunctionName } from 'convex/server'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { version } from '../package.json'

// ---------- the stand-in backend ----------

/** Everything asked of the backend and of the door, in the order it was asked. */
const asked: { what: string; args?: any }[] = []
const DISPLAY = { id: 'display-1', name: 'Chrome on Linux', named: false, lastSeenAt: Date.now(), push: false, epoch: 0, showing: null }
/** What the stand-in backend answers, by function. Anything not named here answers null. */
let answers: Record<string, (args: any) => unknown>
/** What the queries the site watches say, by function. One that is a function is called, and may throw as a refused query does. */
let watched: Record<string, unknown>
const ask = async (fn: unknown, args: unknown) => {
  const name = getFunctionName(fn as never)
  if (name === 'actions:replayGrant') return { until: Date.now() + 6 * 86400_000 }
  asked.push({ what: name, args })
  return answers[name]?.(args) ?? null
}
/** Whoever is to hear how the connection to the backend stands. */
const linkHearers = new Set<(state: { isWebSocketConnected: boolean }) => void>()
const client = {
  mutation: vi.fn(ask),
  query: vi.fn(ask),
  action: vi.fn(ask),
  connectionState: () => ({ isWebSocketConnected: true }),
  subscribeToConnectionState: (fn: (state: { isWebSocketConnected: boolean }) => void) => {
    linkHearers.add(fn)
    return () => void linkHearers.delete(fn)
  },
  /** What is watched beside what is drawn, by function, for as long as it is. */
  watchQuery: (fn: unknown, args?: unknown) => ({
    localQueryResult: () => {
      const said = watched[getFunctionName(fn as never)]
      return typeof said === 'function' ? said(args) : said
    },
    onUpdate: () => {
      const name = getFunctionName(fn as never)
      keptAsked.push(name)
      return () => void keptAsked.splice(keptAsked.indexOf(name), 1)
    },
  }),
}
/** What was last not to be asked for, by function. */
const unasked = new Set<string>()
/** What the site goes on asking for though nothing on the screen does. */
const keptAsked: string[] = []
/** Whether the page that was left is kept, where a test is of that: null for as It is shipped. */
const keeps = vi.hoisted(() => ({ pages: null as boolean | null }))
vi.mock('@it/protocol', async (original) => {
  const its = await original<typeof import('@it/protocol')>()
  return {
    ...its,
    get KEEPS_PAGES() {
      return keeps.pages ?? its.KEEPS_PAGES
    },
  }
})
vi.mock('convex/react', () => ({
  useConvex: () => client,
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
  useMutation: (fn: unknown) => (args: unknown) => client.mutation(fn, args),
  useAction: (fn: unknown) => (args: unknown) => client.action(fn, args),
  useQuery: (fn: unknown, args: unknown) => {
    if (args === 'skip') {
      unasked.add(getFunctionName(fn as never))
      return undefined
    }
    unasked.delete(getFunctionName(fn as never))
    const said = watched[getFunctionName(fn as never)]
    return typeof said === 'function' ? said(args) : said
  },
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// ---------- the stand-in door ----------

/** The session this browser's cookie stands for, or none, and whose it is where that is not the first person's. */
let cookie: { session: string; role: 'owner' | 'screen'; user?: string } | null
/** The codes that pair a browser, and what each pairs it as. */
const CODES: Record<string, { session: string; role: 'owner' | 'screen' }> = {
  ownercode00000000001: { session: 'session-1', role: 'owner' },
  screencode0000000002: { session: 'session-2', role: 'screen' },
}
/** What the door says of the It that runs, beside the token, as it does from 0.1.42. */
let service: { functions: string; version?: string } | undefined
/** Set by a test that wants the door to stop answering a sign-out. */
let endFails = false
/** Set by a test to the seconds left of the minute in which the door has had ten wrong codes from this browser's address: it tries none until then. */
let wrongCodesFor: number | null = null
/** Set by a test that wants the door to be in trouble when it is asked of a code. */
let codesFail = false
const door = async (path: string, init: RequestInit = {}) => {
  // What is asked of the backend in a request of its own, which nothing sends again, as an erasing is
  if (path === '/api/mutation') {
    const { path: fn, args } = JSON.parse(init.body as string)
    asked.push({ what: fn, args })
    try {
      return Response.json({ status: 'success', value: (await answers[fn]?.(args)) ?? null })
    } catch (err) {
      return Response.json({ status: 'error', errorMessage: 'Uncaught ConvexError', errorData: (err as { data?: unknown }).data })
    }
  }
  asked.push({ what: path, ...(init.body ? { args: JSON.parse(init.body as string) } : {}) })
  const answer = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status })
  if (path === '/session/token')
    return cookie ? answer(200, { token: 'a-token', expiresIn: 300, user: 'user-1', ...cookie, ...(service ? { service } : {}) }) : answer(401)
  if (wrongCodesFor !== null && (path === '/session/code' || path === '/session/redeem'))
    return new Response(JSON.stringify({ error: 'too_many_wrong_codes' }), { status: 429, headers: { 'retry-after': String(wrongCodesFor) } })
  if (codesFail && (path === '/session/code' || path === '/session/redeem')) return answer(500)
  if (path === '/session/code') {
    // What a code is for, which uses nothing of it
    const made = CODES[(JSON.parse(init.body as string) as { code: string }).code]
    return made ? answer(200, { role: made.role }) : answer(401)
  }
  if (path === '/session/redeem') {
    const made = CODES[(JSON.parse(init.body as string) as { code: string }).code]
    if (made) cookie = made
    return answer(made ? 200 : 401)
  }
  if (path === '/session/end') {
    if (endFails) throw new Error('no connection')
    // As the backend does: only the session the cookie is, and only when that is the one named
    if (!cookie) return answer(401)
    if ((JSON.parse(init.body as string) as { session?: string }).session !== cookie.session) return answer(409, { code: 'another_session' })
    cookie = null
    return answer(200)
  }
  return answer(200)
}

// ---------- the site ----------

let root: Root
let host: HTMLElement
let act: (work: () => Promise<void>) => Promise<void>
const tick = (ms = 30) => new Promise<void>((r) => setTimeout(r, ms))
const settle = () => act(() => tick())
/** Starts the site afresh at an address, as loading it does, and waits for it to come to rest. */
async function start(at = '/') {
  vi.resetModules()
  history.replaceState(null, '', at)
  const react = await import('react')
  const { createRoot } = await import('react-dom/client')
  const session = await import('./session')
  const { App } = await import('./app')
  const { caught } = await import('./backend')
  act = react.act as typeof act
  void session.begin()
  host = document.body.appendChild(document.createElement('div'))
  // As the site itself is shown: what a view threw and the site caught is written to the console only where it is trouble
  root = createRoot(host, { onCaughtError: caught })
  await act(async () => {
    root.render(react.createElement(App))
    await tick()
  })
  return session
}
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label || b.getAttribute('aria-label') === label)
const press = (label: string) =>
  act(async () => {
    button(label)!.click()
    await tick()
  })
const typeCode = (value: string) =>
  act(async () => {
    const input = host.querySelector('input[aria-label="Pairing code"]') as HTMLInputElement
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const names = () => asked.map((a) => a.what)
/** What was written to the console as an error. */
const errors: unknown[][] = []
const sections = () => [...host.querySelectorAll('nav a')].map((a) => a.textContent)

/**
 * What each site that a test started listens for on the window. A site started for one test is
 * another tab to the next, and would answer what the next is told with requests of its own, so
 * what it listens with is taken off again when its test is over.
 */
const listening: Parameters<typeof window.addEventListener>[] = []

beforeEach(() => {
  asked.length = 0
  cookie = null
  service = undefined
  endFails = false
  wrongCodesFor = null
  codesFail = false
  answers = {
    'displays:register': () => DISPLAY,
    'displays:heartbeat': () => ({ now: Date.now() }),
    'displays:signOutToken': () => ({ token: 'sign-out-token', raisesTo: 1, display: 'display-1' }),
    'displays:signOut': () => ({ job: 'job-1' }),
    'displays:signOutConfirmed': () => true,
  }
  watched = {
    'displays:mine': DISPLAY,
    'artifacts:list': [],
    'deletions:list': [],
    'notifications:list': [],
    // Nobody has had the tour, and no agent is waiting to give it: the first screen has the sentence to give one
    'tour:get': { waitingUntil: null, by: null, askedAt: null, takenAt: null, doneAt: null },
  }
  localStorage.clear()
  sessionStorage.clear()
  errors.length = 0
  vi.spyOn(console, 'error').mockImplementation((...said: unknown[]) => void errors.push(said))
  vi.stubGlobal('fetch', vi.fn(door))
  // This stand-in browser cannot say how the site is being shown
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const listen = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation((...wanted: Parameters<typeof window.addEventListener>) => {
    listening.push(wanted)
    listen(...wanted)
  })
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const [kind, listener, how] of listening.splice(0)) window.removeEventListener(kind, listener, how)
})

describe('a browser that is not paired', () => {
  test('it is shown how to pair it, and asks the backend for nothing', async () => {
    await start()
    expect(host.textContent).toContain('Pair this browser')
    // On the machine It runs on, and on any other screen
    expect(host.querySelector('.copyable-text')!.textContent).toBe('it site')
    expect(host.textContent).toContain('open Displays and choose Add a display')
    expect(host.querySelector('input[aria-label="Pairing code"]')).not.toBeNull()
    expect(names()).toEqual(['/session/token'])
  })

  test('a code typed there pairs it, and it registers as a display at once, saying only which browser it is', async () => {
    await start()
    await typeCode('owne rcod e000 0000 0001')
    await press('Pair this browser')
    expect(asked.slice(0, 4)).toEqual([
      { what: '/session/token' },
      { what: '/session/redeem', args: { code: 'ownercode00000000001' } },
      { what: '/session/token' },
      { what: 'displays:register', args: { key: localStorage.getItem('it.display'), userAgent: navigator.userAgent } },
    ])
    expect(host.textContent).toContain('Say this to your agent')
    // The owner is offered the tour, and is not sent to connect an agent app while it is not known that none is connected
    expect(host.querySelector('.hello-say .copyable-text')!.textContent).toBe('Give me the It tour.')
    expect(host.querySelector('.hello-connect')).toBeNull()
  })

  test('the person’s own code in the address pairs it without a word, and the address is left without it', async () => {
    await start('/pair#ownercode00000000001')
    expect(location.pathname + location.hash).toBe('/')
    expect(names().slice(0, 4)).toEqual(['/session/code', '/session/redeem', '/session/token', 'displays:register'])
    expect(host.textContent).toContain('Say this to your agent')
  })

  test('a screen’s code in the address pairs it only when the person says this browser is that screen', async () => {
    await start('/pair#screencode0000000002')
    expect(location.pathname + location.hash).toBe('/')
    // Opened, and nothing redeemed: the browser is shown what the address is for, and how to pair it otherwise
    expect(names()).toEqual(['/session/code', '/session/token'])
    expect(host.querySelector('.offer')!.textContent).toContain('This address pairs one screen, once.')
    expect(host.textContent).toContain('Pair this browser')
    await press('Make this browser a screen of It')
    expect(asked.slice(2, 5)).toEqual([
      { what: '/session/redeem', args: { code: 'screencode0000000002' } },
      { what: '/session/token' },
      { what: 'displays:register', args: { key: localStorage.getItem('it.display'), userAgent: navigator.userAgent } },
    ])
    expect(sections()).toEqual(['Pages'])
  })

  test.each([
    ['by the person’s own link', '/pair#ownercode00000000001', null],
    ['by a code typed there', '/', 'owne rcod e000 0000 0001'],
    ['as a screen, by a code typed there', '/', 'scre enco de00 0000 0002'],
  ])(
    'paired for the first time %s, it is one display from then on: it registers under the name it keeps, also once it is loaded anew',
    async (_how, at, code) => {
      await start(at)
      if (code) {
        await typeCode(code)
        await press('Pair this browser')
      }
      await settle()
      const name = localStorage.getItem('it.display')
      expect(name).toMatch(/^[A-Za-z0-9_-]{32}$/)
      await act(async () => root.unmount())
      host.remove()
      await start()
      const registered = asked.filter((a) => a.what === 'displays:register').map((a) => a.args.key)
      expect(registered.length).toBeGreaterThanOrEqual(2)
      expect(new Set(registered)).toEqual(new Set([name]))
    },
  )

  describe('a browser that was a screen', () => {
    const steps = () => [...host.querySelectorAll('.door-step h2')].map((h) => h.textContent)
    const commands = () => [...host.querySelectorAll('.copyable-text')].map((c) => c.textContent)
    const AS_A_SCREEN = ['On a browser that is paired as yours, open Displays and choose Add a display', 'Open the address it shows, or type its code here']
    const AS_YOURS = ['Run this on the machine It runs on', 'Open the link it prints, or type its code here']
    const ended = async (session: Awaited<ReturnType<typeof start>>) => {
      cookie = null
      await act(async () => void (await session.recheck()))
      await settle()
    }

    test('is led back as a screen once its pairing ended, and to the owner’s way only when that is asked for, however often it is opened', async () => {
      cookie = CODES.screencode0000000002!
      await ended(await start())
      expect(host.textContent).toContain('This browser was signed out from another tab or another of your browsers')
      expect([steps(), commands()]).toEqual([AS_A_SCREEN, []])
      // As a television is that was off when it was forgotten
      await act(async () => root.unmount())
      host.remove()
      await start()
      expect([steps(), commands()]).toEqual([AS_A_SCREEN, []])
      // What it is paired as is still its code's to say, and a screen's code makes it a screen
      await typeCode('scre enco de00 0000 0002')
      await press('Pair this browser')
      expect(sections()).toEqual(['Pages'])
      cookie = null
      await act(async () => root.unmount())
      host.remove()
      await start()
      await press('Pair this browser as yours instead')
      expect([steps(), commands()]).toEqual([AS_YOURS, ['it site']])
      expect(names()).not.toContain('/session/code')
    })

    test('is the owner’s once it is paired as theirs, and is shown their way again', async () => {
      cookie = CODES.screencode0000000002!
      await ended(await start())
      await typeCode('owne rcod e000 0000 0001')
      await press('Pair this browser')
      expect(sections()).toContain('Machines')
      await act(async () => root.unmount())
      host.remove()
      cookie = null
      await start()
      expect([steps(), commands()]).toEqual([AS_YOURS, ['it site']])
    })

    test('keeps nothing of having been one once everything was erased, and is told to set It up again', async () => {
      cookie = CODES.screencode0000000002!
      await start()
      for (const name of Object.keys(localStorage)) if (name.startsWith('it.')) localStorage.removeItem(name)
      cookie = null
      await act(async () => {
        window.dispatchEvent(new StorageEvent('storage', { key: 'it.letgo', newValue: 'user-1' }))
        window.dispatchEvent(new StorageEvent('storage', { key: 'it.erased', newValue: '1' }))
        await tick()
      })
      await settle()
      expect([steps(), commands()]).toEqual([AS_YOURS, ['it setup', 'it site']])
      expect(Object.keys(localStorage).filter((name) => name.startsWith('it.person'))).toEqual([])
    })

    test('and one whose screen’s code was used by another before it pressed the button, is told to get another of those', async () => {
      await start('/pair#screencode0000000002')
      const code = CODES.screencode0000000002!
      delete CODES.screencode0000000002
      try {
        await press('Make this browser a screen of It')
      } finally {
        CODES.screencode0000000002 = code
      }
      expect(host.querySelector('[role="alert"]')!.textContent).toContain('Get a new one where it came from')
      expect([steps(), commands()]).toEqual([AS_A_SCREEN, []])
      expect(localStorage.getItem('it.person.screen')).toBeNull()
    })
  })

  test('a code that is wrong, used or run out is said to be, in so many words', async () => {
    await start('/pair#notacode000000000000')
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(
      'That code is wrong, has already been used, or has run out. Get a new one where it came from, and try again.',
    )
    expect(host.textContent).toContain('Pair this browser')
    expect(names()).not.toContain('displays:register')
  })

  test('a code the door did not try, after too many wrong ones, is said to need only waiting for, with how long, and stays where it was typed', async () => {
    await start()
    const typed = () => (host.querySelector('input[aria-label="Pairing code"]') as HTMLInputElement).value
    wrongCodesFor = 43
    await typeCode('owne rcod e000 0000 0001')
    await press('Pair this browser')
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(
      'Too many wrong codes have come from this device in the last minute, so this one was not tried. Wait 43 seconds, and then try it again.',
    )
    expect(typed()).toBe('owne rcod e000 0000 0001')
    // A whole minute, and a single second, are each said as they are spoken
    wrongCodesFor = 60
    await press('Pair this browser')
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Wait a minute, and then try it again.')
    wrongCodesFor = 4
    await press('Pair this browser')
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Wait 4 seconds, and then try it again.')
    // The same code, put again once the minute is over, pairs the browser
    wrongCodesFor = null
    await press('Pair this browser')
    expect(host.textContent).toContain('Say this to your agent')
    expect(asked.filter((a) => a.what === '/session/redeem').map((a) => a.args)).toEqual(Array(4).fill({ code: 'ownercode00000000001' }))
  })

  test('a screen’s code that was not tried is still offered, with how long to wait beside it', async () => {
    await start('/pair#screencode0000000002')
    wrongCodesFor = 20
    await press('Make this browser a screen of It')
    expect(host.querySelector('.offer [role="alert"]')!.textContent).toBe(
      'Too many wrong codes have come from this device in the last minute, so this one was not tried. Wait 20 seconds, and then try it again.',
    )
    // Said once, where the code was put from
    expect(host.querySelectorAll('[role="alert"]').length).toBe(1)
    wrongCodesFor = null
    await press('Make this browser a screen of It')
    expect(sections()).toEqual(['Pages'])
  })
})

describe('a code that It could not be asked about for trouble', () => {
  /** The waits between one try and the next are over at once, and every other wait is as it is. */
  const triesAtOnce = () => {
    const real = setTimeout
    vi.stubGlobal('setTimeout', (fn: () => void, ms?: number, ...rest: unknown[]) =>
      real(fn, ms !== undefined && [1000, 2000, 4000].includes(ms) ? 0 : ms, ...rest),
    )
  }

  test('that came in the address, it is said to be tried again by itself, with a button to do it now, which says that it is at it and keeps the keyboard', async () => {
    codesFail = true
    triesAtOnce()
    await start('/pair#screencode0000000002')
    await settle()
    const said = 'That code could not be checked just now. It will try again by itself.'
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(said)
    const again = button('Try again now')!
    again.focus()
    await press('Try again now')
    // Refused again: said again, and the keyboard is where it was
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(said)
    expect(document.activeElement).toBe(button('Try again now'))
    codesFail = false
    await press('Try again now')
    expect(host.querySelector('.offer')!.textContent).toContain('This address pairs one screen, once.')
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  test('that is a screen’s and was being redeemed, it is still offered, and why is said beside the button', async () => {
    await start('/pair#screencode0000000002')
    codesFail = true
    triesAtOnce()
    await press('Make this browser a screen of It')
    await settle()
    expect(host.querySelector('.offer [role="alert"]')!.textContent).toBe('That code could not be checked just now. Try again in a moment.')
    codesFail = false
    await press('Make this browser a screen of It')
    expect(sections()).toEqual(['Pages'])
  })
})

describe('what the site keeps in this browser', () => {
  test('nothing of it is in a cookie a script could read, which whatever else is served under the same host name could read too', async () => {
    const written: string[] = []
    const cookies = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')!
    Object.defineProperty(document, 'cookie', { configurable: true, get: () => cookies.get!.call(document), set: (v: string) => void written.push(v) })
    try {
      // Paired, shown, and signed out again: everything the site ever remembers has been remembered by then
      await start('/pair#ownercode00000000001')
      await press('More')
      await press('Sign out')
      await settle()
      expect(host.textContent).toContain('Pair this browser')
      expect(written).toEqual([])
      expect(document.cookie).toBe('')
      // What it does keep is in the storage a browser holds apart for each port
      expect(Object.keys(localStorage).sort()).toEqual([
        'it.cookies',
        'it.display',
        'it.display.session',
        'it.person',
        'it.pushOff',
        'it.session',
        'it.shownAt.user-1',
      ])
    } finally {
      Reflect.deleteProperty(document, 'cookie')
    }
  })
})

describe('a display the person forgot', () => {
  const forgotten = async () => {
    const { ConvexError } = await import('convex/values')
    const old = localStorage.getItem('it.display')
    answers['displays:register'] = ({ key }: { key: string }) =>
      key === old ? Promise.reject(new ConvexError({ code: 'forbidden', message: 'This display was forgotten.', forgotten: true })) : DISPLAY
  }

  test('it starts afresh as a new display once its browser has been paired again, and that pairing is not thrown away', async () => {
    // Registered under an earlier session, then forgotten; the person has just paired the browser again
    localStorage.setItem('it.display', 'the-forgotten-display-key')
    localStorage.setItem('it.display.session', 'session-0')
    cookie = CODES.ownercode00000000001!
    vi.resetModules()
    await forgotten()
    await start()
    const registered = asked.filter((a) => a.what === 'displays:register').map((a) => a.args.key)
    expect(registered.length).toBe(2)
    expect(registered[0]).toBe('the-forgotten-display-key')
    expect(registered[1]).not.toBe('the-forgotten-display-key')
    expect(localStorage.getItem('it.display')).toBe(registered[1])
    expect(names()).not.toContain('/session/end')
    expect(host.textContent).toContain('Say this to your agent')
  })

  test('it does not come back under the session it had: the browser is signed out, and its key let go of', async () => {
    localStorage.setItem('it.display', 'the-forgotten-display-key')
    localStorage.setItem('it.display.session', 'session-1')
    cookie = CODES.ownercode00000000001!
    vi.resetModules()
    await forgotten()
    await start()
    expect(asked.filter((a) => a.what === 'displays:register').length).toBe(1)
    expect(names()).toContain('/session/end')
    expect(localStorage.getItem('it.display')).toBeNull()
    expect(host.textContent).toContain('Pair this browser')
  })
})

describe('a display key that another paired browser holds', () => {
  test('it is let go of, and this browser registers as a display of its own under the session it has', async () => {
    // What this browser kept names a display that a session still live elsewhere holds: the
    // backend answers as it does for any display that is not this browser's to be
    localStorage.setItem('it.display', 'another-browsers-display-key')
    localStorage.setItem('it.display.session', 'session-0')
    cookie = CODES.ownercode00000000001!
    vi.resetModules()
    const { ConvexError } = await import('convex/values')
    answers['displays:register'] = ({ key }: { key: string }) =>
      key === 'another-browsers-display-key' ? Promise.reject(new ConvexError({ code: 'not_found', message: 'This display is not registered.' })) : DISPLAY
    await start()
    const registered = asked.filter((a) => a.what === 'displays:register').map((a) => a.args.key)
    expect(registered.length).toBe(2)
    expect(registered[0]).toBe('another-browsers-display-key')
    expect(localStorage.getItem('it.display')).toBe(registered[1])
    expect(registered[1]).not.toBe('another-browsers-display-key')
    expect(names()).not.toContain('/session/end')
    expect(host.textContent).toContain('Say this to your agent')
  })
})

describe('a tab open since before It was updated', () => {
  const RELOAD = 'It was updated · Reload'
  test.each(['owner', 'screen'] as const)(
    'is asked in the bar, as a %s, to reload where the It that runs is newer than its site, and only then',
    async (role) => {
      cookie = role === 'owner' ? CODES.ownercode00000000001! : CODES.screencode0000000002!
      const [major, minor, patch] = version.split('.').map(Number) as [number, number, number]
      for (const [runs, asked] of [
        [`${major}.${minor}.${patch + 1}`, true],
        [`${major}.${minor + 1}.0`, true],
        [version, false],
        [`${major}.${minor}.${Math.max(0, patch - 1)}`, false],
        ['not a version', false],
        [undefined, false],
      ] as const) {
        service = { functions: 'current', ...(runs === undefined ? {} : { version: runs }) }
        await start()
        expect([runs, button(RELOAD) !== undefined]).toEqual([runs, asked])
        await act(async () => root.unmount())
        host.remove()
      }
      // Pressing it reloads the tab, which then runs the new site
      service = { functions: 'current', version: `${major + 1}.0.0` }
      const reload = vi.fn()
      vi.stubGlobal('location', { ...location, reload, pathname: '/', hash: '', search: '', origin: location.origin, href: location.href })
      await start()
      await press(RELOAD)
      expect(reload).toHaveBeenCalledOnce()
    },
  )

  test('is asked in the bar over a page too, which is all that a screen locked to one ever shows', async () => {
    cookie = CODES.screencode0000000002!
    service = { functions: 'current', version: '99.0.0' }
    watched['artifacts:get'] = {
      id: 'page-1',
      slug: 'plan',
      title: 'Plan',
      version: 1,
      updatedAt: Date.now(),
      agent: 'pi',
      machine: 'here',
      run: null,
      pending: 0,
    }
    for (const lockedTo of [null, { id: 'page-1', slug: 'plan', title: 'Plan' }]) {
      watched['displays:mine'] = { ...DISPLAY, lockedTo }
      await start('/p/plan')
      expect([...host.querySelectorAll('.page-nav button')].filter((b) => b.textContent === RELOAD)).toHaveLength(1)
      await act(async () => root.unmount())
      host.remove()
    }
  })
})

describe('a tab open through the update of the machine It runs on', () => {
  test('is asked to reload once: by the bar over Pages there, and in the top bar on the site’s other parts', async () => {
    const [major] = version.split('.').map(Number) as [number]
    const to = `${major + 1}.0.0`
    cookie = CODES.ownercode00000000001!
    service = { functions: 'current', version: to }
    watched['artifacts:list'] = [
      { id: 'page-1', slug: 'plan', title: 'Plan', version: 1, updatedAt: Date.now(), agent: 'pi', machine: 'here', run: null, pending: 0 },
    ]
    watched['machines:list'] = [
      {
        id: 'm',
        name: 'desk',
        lastSeenAt: Date.now(),
        connectorVersion: to,
        runsIt: true,
        latest: to,
        upgrade: { at: Date.now(), state: 'done', version: to },
        runs: [],
        harnesses: [],
        wanted: [],
      },
    ]
    await start()
    const asks = () => [...host.querySelectorAll('button')].map((b) => b.textContent).filter((t) => t?.includes('Reload'))
    expect(asks()).toEqual(['Reload'])
    expect(host.querySelector('.update-bar')!.textContent).toContain('Reload this tab to use it.')
    const { navigate } = await import('./lib')
    await act(async () => {
      navigate('/machines')
      await tick()
    })
    expect(asks()).toEqual(['It was updated · Reload'])
  })
})

describe('Turn on notifications, in the bar', () => {
  test('pressed while It cannot be reached, is said to wait, as its switch says', async () => {
    const there = client.connectionState
    vi.stubGlobal('Notification', { permission: 'granted' })
    vi.stubGlobal('PushManager', class {})
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistration: async () => ({}), register: async () => ({}), ready: Promise.resolve(), addEventListener: () => {} },
    })
    answers['push:publicKey'] = () => new Promise(() => {})
    try {
      cookie = CODES.ownercode00000000001!
      await start()
      const { WAITS } = await import('./notifications')
      client.connectionState = () => ({ isWebSocketConnected: false })
      await press('Turn on notifications')
      // The button says from the press that it is at it, and asks for nothing more meanwhile
      expect(button('Turning on…')?.ariaDisabled).toBe('true')
      await press('Turning on…')
      expect(names().filter((n) => n === 'push:publicKey')).toHaveLength(1)
      await act(() => tick(850))
      expect([...host.querySelectorAll('.toast')].map((t) => t.textContent)).toEqual([WAITS])
    } finally {
      client.connectionState = there
      Reflect.deleteProperty(navigator, 'serviceWorker')
    }
  })
})

describe('a newer It', () => {
  const PAGE = { id: 'page-1', slug: 'plan', title: 'Plan', version: 1, updatedAt: Date.now(), agent: 'pi', machine: 'here', run: null, pending: 0 }
  const drawn = () => ['.update-bar', '.update-top'].map((s) => host.querySelector(s) !== null)
  beforeEach(() => {
    watched['machines:list'] = [
      {
        id: 'm',
        name: 'desk',
        lastSeenAt: Date.now(),
        connectorVersion: version,
        runsIt: true,
        latest: '99.0.0',
        upgrade: null,
        runs: [],
        harnesses: [],
        wanted: [],
      },
    ]
  })

  test('is said to the owner: over the grid of pages, and by the top bar’s button where there is no grid or no page yet', async () => {
    cookie = CODES.ownercode00000000001!
    watched['artifacts:list'] = [PAGE]
    await start()
    expect(drawn()).toEqual([true, false])
    const { navigate } = await import('./lib')
    await act(async () => {
      navigate('/settings')
      await tick()
    })
    expect(drawn()).toEqual([false, true])
    await act(async () => root.unmount())
    host.remove()
    watched['artifacts:list'] = []
    await start()
    expect(drawn()).toEqual([false, true])
  })

  test.each(['installed', 'failed'])('an empty Pages shows the details of an update (%s)', async (state) => {
    cookie = CODES.ownercode00000000001!
    watched['artifacts:list'] = []
    Object.assign((watched['machines:list'] as object[])[0]!, { upgrade: { state, at: Date.now(), version: '99.0.0' } })
    await start()
    expect(drawn()).toEqual([true, false])
    expect(host.querySelector('.update-bar')?.textContent).toContain(state === 'installed' ? 'Show how' : 'Try again')
    expect(asked.some((a) => a.what === 'machines:upgrade')).toBe(false)
  })

  test.each(['/settings', '/'])('a refusal from the top button at %s is visible even with no pages', async (path) => {
    const { ConvexError } = await import('convex/values')
    cookie = CODES.ownercode00000000001!
    watched['artifacts:list'] = []
    answers['machines:upgrade'] = () => {
      throw new ConvexError({ code: 'conflict', message: 'Update refused.' })
    }
    await start(path)
    await press('Update')
    // In the bar on Pages, and over the view the person is in where that has no bar: they are not taken from it
    expect(host.querySelector(path === '/' ? '.update-bar' : '.toast--error')?.textContent).toContain('Update refused.')
    expect(location.pathname).toBe(path)
    if (path === '/') await press('Later')
  })

  test('is not said on a screen, which may not update It and is not asked what machines there are', async () => {
    cookie = CODES.screencode0000000002!
    watched['artifacts:list'] = [PAGE]
    watched['machines:list'] = () => {
      throw new Error('a screen asked for the machines')
    }
    await start()
    expect(drawn()).toEqual([false, false])
  })
})

describe('what each kind of session is shown', () => {
  test('the owner has the machines and the displays beside the pages', async () => {
    cookie = CODES.ownercode00000000001!
    await start()
    expect(sections()).toEqual(['Pages', 'Machines', 'Displays'])
  })

  test('a screen has its pages and its own settings, and no way to what is the owner’s, by a link or by an address', async () => {
    cookie = CODES.screencode0000000002!
    for (const at of ['/', '/machines', '/displays']) {
      if (at !== '/') {
        await act(async () => root.unmount())
        host.remove()
      }
      await start(at)
      expect(sections()).toEqual(['Pages'])
      expect(host.textContent).toContain('Say this to your agent')
      // Nor is it told to set anything up: that is done on the machine It runs on, by the owner
      expect(host.querySelector('.hello-connect')).toBeNull()
    }
    expect(names().filter((n) => /^(machines|sessions|account):|^displays:(list|forget)$/.test(n))).toEqual([])
    await act(async () => root.unmount())
    host.remove()
    await start('/settings')
    expect(host.textContent).toContain('Paired as a screen')
    // What can be pressed to do something; a why button only shows words that are there already
    expect([...host.querySelectorAll('main button:not(.why)')].map((b) => b.textContent)).toEqual(['Rename', 'Sign out'])
  })

  test('being refused something a session may not do is said where it happened, and does not sign the browser out', async () => {
    cookie = CODES.screencode0000000002!
    vi.resetModules()
    const { ConvexError } = await import('convex/values')
    watched['artifacts:get'] = () => {
      throw new ConvexError({ code: 'forbidden', message: 'Only the owner can do this.' })
    }
    await start('/p/plan')
    await settle()
    expect(host.textContent).toContain('That did not work')
    expect(host.textContent).toContain('Only the owner can do this.')
    expect(names()).not.toContain('/session/end')
    // The person was told. It is the backend's answer, and no error of the site's
    expect(errors).toEqual([])
  })

  test('a session the backend says is over is asked about and not ended from here, the browser shows how to pair, and nothing is written to the console as an error', async () => {
    cookie = CODES.ownercode00000000001!
    vi.resetModules()
    const { ConvexError } = await import('convex/values')
    watched['artifacts:get'] = () => {
      // The owner ended this session from another display
      cookie = null
      throw new ConvexError({ code: 'unauthenticated', message: 'This browser is not paired.' })
    }
    await start('/p/plan')
    await settle()
    expect(names().filter((n) => n === '/session/token').length).toBe(2)
    // The session is named to the backend only after it refused the browser a token, for that session's cookie to be cleared
    expect(asked.filter((a) => a.what === '/session/end')).toEqual([{ what: '/session/end', args: { session: 'session-1' } }])
    expect(names().lastIndexOf('/session/token')).toBeLessThan(names().indexOf('/session/end'))
    expect(host.textContent).toContain('Pair this browser')
    expect(errors).toEqual([])
  })

  test('a tab left open while the browser is paired again in another tab follows the new session, ends nothing, and writes nothing to the console as an error', async () => {
    cookie = CODES.ownercode00000000001!
    const session = await start()
    expect(session.current().session).toBe('session-1')
    asked.length = 0
    // The other tab redeems a fresh code: the session this tab was under is over, and the cookie is the new one's
    cookie = { session: 'session-3', role: 'owner' }
    const { ConvexError } = await import('convex/values')
    watched['artifacts:list'] = () => {
      if (session.current().session === 'session-1') throw new ConvexError({ code: 'unauthenticated', message: 'This browser is not paired.' })
      return []
    }
    // The person comes back to this tab and goes somewhere in it, and what it asks is refused
    await press('More')
    await press('Settings')
    await settle()
    expect(names()).not.toContain('/session/end')
    expect(session.current()).toMatchObject({ paired: true, session: 'session-3' })
    // It is a display again under the session it has now, and shows what was asked for
    expect(asked.filter((a) => a.what === 'displays:register').length).toBe(1)
    expect(localStorage.getItem('it.display.session')).toBe('session-3')
    expect(host.textContent).toContain('Paired as yours')
    expect(host.textContent).not.toContain('Something went wrong')
    expect(errors).toEqual([])
  })

  test('a refusal is asked about three times, each a little later than the one before, and one that comes a good while after the site was shown again is counted from the first', async () => {
    const { refusals } = await import('./app')
    let now = 1_000_000
    const counted = refusals(() => now)
    // One refusal that keeps coming back: at once, then after a wait that grows, and then no more
    expect([counted.again(), counted.again(), counted.again(), counted.again()]).toEqual([0, 400, 800, null])
    // A tab left open for weeks is refused now and then, as when the service is started again under it
    const longAfter = refusals(() => now)
    for (let time = 0; time < 10; time++) {
      expect(longAfter.again(), `time ${time}`).toBe(0)
      longAfter.shown()
      now += 61_000
    }
    // Refused again within the minute of being shown again, it is the same refusal still
    const soonAfter = refusals(() => now)
    const waits = []
    for (let time = 0; time < 4; time++) {
      waits.push(soonAfter.again())
      soonAfter.shown()
      now += 5000
    }
    expect(waits).toEqual([0, 400, 800, null])
  })

  test('a refusal that comes back however often the backend says this browser is paired is not asked about for ever, and is then written down as an error', async () => {
    cookie = CODES.ownercode00000000001!
    vi.resetModules()
    const { ConvexError } = await import('convex/values')
    watched['artifacts:get'] = () => {
      throw new ConvexError({ code: 'unauthenticated', message: 'This browser is not paired.' })
    }
    await start('/p/plan')
    // Each asking after the first waits a little longer before what was refused is shown again, so the three take a moment
    for (let waited = 0; waited < 40 && !host.textContent?.includes('Something went wrong.'); waited++) await act(() => tick(150))
    await settle()
    expect(names()).not.toContain('/session/end')
    expect(names().filter((n) => n === '/session/token').length).toBeLessThan(6)
    expect(host.textContent).toContain('Something went wrong.')
    expect(button('Start again')).toBeDefined()
    expect(errors.map(([error]) => (error as { data?: { code?: string } }).data?.code)).toEqual(['unauthenticated'])
    // With nobody there to press Start again, the site starts again by itself, as it does over anything else that fails
    expect(names()).not.toContain('/')
    await act(() => tick(5200))
    expect(names()).toContain('/')
  }, 15_000)
})

describe('something that failed while the site was being shown', () => {
  const PAGE = { id: 'page-1', slug: 'plan', title: 'Plan', version: 1, updatedAt: Date.now(), agent: 'pi', machine: 'here', run: null, pending: 0 }
  /** The backend refuses the owner their machines, which their first screen asks for, until the test says the trouble is over. */
  const troubled = async () => {
    const { ConvexError } = await import('convex/values')
    const trouble = { over: false }
    watched['machines:list'] = () => {
      if (!trouble.over) throw new ConvexError({ code: 'limit', message: 'Too much is being asked at once. Try again in a moment.' })
      // Once it answers, it has no machine with an agent app, and the first screen says how to connect one
      return []
    }
    return trouble
  }

  test('what could not be shown can be tried again, and is shown once the backend answers', async () => {
    cookie = CODES.ownercode00000000001!
    const trouble = await troubled()
    await start()
    expect(host.textContent).toContain('That did not work')
    expect(host.textContent).toContain('Too much is being asked at once. Try again in a moment.')
    // The trouble passes, and nothing on the screen finds that out by itself
    trouble.over = true
    await settle()
    expect(host.textContent).toContain('That did not work')
    expect(button('Try again')).toBeDefined()
    await press('Try again')
    expect(host.textContent).not.toContain('That did not work')
    expect(host.querySelector('.hello-eyebrow')?.textContent).toBe('No agent app is connected yet')
  })

  test('the way back to the pages shows them where it was the pages that could not be shown, and a page that is not there is offered nothing to try again', async () => {
    cookie = CODES.ownercode00000000001!
    const trouble = await troubled()
    await start()
    expect(host.textContent).toContain('That did not work')
    trouble.over = true
    await press('Back to your pages')
    expect(location.pathname).toBe('/')
    expect(host.textContent).not.toContain('That did not work')
    expect(host.querySelector('.hello-eyebrow')?.textContent).toBe('No agent app is connected yet')
    // A page that was deleted is said to be that, and asking for it again would find it no more there
    await act(async () => root.unmount())
    host.remove()
    const { ConvexError } = await import('convex/values')
    watched['artifacts:get'] = () => {
      throw new ConvexError({ code: 'not_found', message: 'There is no such page.' })
    }
    await start('/p/gone')
    expect(host.textContent).toContain('No such page')
    expect(host.textContent).toContain('It may have been deleted, or the address is wrong.')
    expect(button('Try again')).toBeUndefined()
    await press('Back to your pages')
    expect(location.pathname).toBe('/')
    expect(host.querySelector('.hello-eyebrow')?.textContent).toBe('No agent app is connected yet')
  })

  // The tour's own pages go because the person has let go of them: nothing is said of that
  test.each([
    ['that it was deleted', null, ['“The It tour” was deleted.']],
    ['nothing where it is a page of the tour, which is over', 'menu', []],
  ])(
    'a page that is taken away while it is on the screen sends the screen back to the person’s pages and not to "No such page", and says %s',
    async (_what, tour, says) => {
      cookie = CODES.ownercode00000000001!
      const { ConvexError } = await import('convex/values')
      let there = true
      watched['artifacts:get'] = () => {
        if (!there) throw new ConvexError({ code: 'not_found', message: 'No such page.' })
        return {
          id: 'page-1',
          slug: 'tour-menu',
          title: 'The It tour',
          version: 1,
          updatedAt: Date.now(),
          agent: 'pi',
          machine: 'here',
          run: null,
          pending: 0,
          tour,
        }
      }
      await start('/p/tour-menu')
      expect(location.pathname).toBe('/p/tour-menu')
      expect(host.textContent).toContain('The It tour')
      // The agent takes the page away, and the site is told as it is told of anything it watches
      there = false
      const steps = history.length
      const react = await import('react')
      const { App } = await import('./app')
      await act(async () => {
        root.render(react.createElement(App))
        await tick()
      })
      await settle()
      // In its place: the browser's way back does not lead to a page that is not there
      expect([location.pathname, history.length]).toEqual(['/', steps])
      expect(host.textContent).not.toContain('No such page')
      // And says why, where it says anything, in a word over the pages, with nothing to copy where nothing was typed
      const said = [...host.querySelectorAll('.toast--own')].map((t) => t.textContent)
      expect(said).toEqual(says)
    },
  )

  /** Draws the site again, as it is each time something it watches is said anew. */
  const drawnAgain = async () => {
    const react = await import('react')
    const { App } = await import('./app')
    await act(async () => root.render(react.createElement(App)))
  }

  test.each(['artifacts:list', 'workspaces:list', 'displays:mine'])(
    'what every view stands on (%s) stays as it was last answered where the backend fails to answer it, says after a moment that it may be old, and is asked for again until it is answered',
    async (name) => {
      cookie = CODES.ownercode00000000001!
      watched['artifacts:list'] = [PAGE]
      watched['workspaces:list'] = []
      watched['machines:list'] = []
      answers['displays:heartbeat'] = () => ({ now: Date.now(), takes: ['workspaces.start'] })
      await start('/')
      await settle()
      expect(host.textContent).toContain(PAGE.title)
      const answered = watched[name]
      let times = 0
      watched[name] = () => {
        times++
        throw new Error('[CONVEX Q] Function execution timed out (maximum duration: 1s)')
      }
      vi.useFakeTimers()
      try {
        await drawnAgain()
        expect(host.textContent).toContain(PAGE.title)
        expect(host.textContent).not.toContain('Something went wrong')
        // A moment of it is not said
        expect(host.querySelector('.grid-meta-old')!.textContent).toBe('')
        const first = times
        for (let n = 0; n < 6; n++) await act(async () => void (await vi.advanceTimersByTimeAsync(5000)))
        expect(times).toBeGreaterThan(first)
        expect(host.querySelector('.grid-meta-old')!.textContent).toBe('May be out of date')
        expect(host.textContent).toContain(PAGE.title)
        // Answered again, all is as before, and the site was not loaded afresh for it
        watched[name] = answered
        for (let n = 0; n < 7; n++) await act(async () => void (await vi.advanceTimersByTimeAsync(5000)))
        expect(host.querySelector('.grid-meta-old')!.textContent).toBe('')
        expect(host.textContent).toContain(PAGE.title)
        expect(names()).not.toContain('/')
      } finally {
        vi.useRealTimers()
      }
    },
  )

  test.each([
    ['how the page stands', 'artifacts:get'],
    ['what changed of what it keeps', 'state:live'],
    ['what became of what was done on it', 'actions:forArtifact'],
  ])(
    'a page that is open stays as it is, with what is typed in it, while the backend fails to say %s, and what it cannot be told of it is said to be so',
    async (_what, name) => {
      cookie = CODES.ownercode00000000001!
      watched['artifacts:list'] = [PAGE]
      watched['artifacts:get'] = PAGE
      watched['actions:forArtifact'] = []
      await start(`/p/${PAGE.slug}`)
      await settle()
      const mounts = host.querySelector('.mounts')!
      const bar = () => host.querySelector('.page-nav-said')!.textContent
      expect([mounts !== null, bar()]).toEqual([true, ''])
      const answered = watched[name]
      watched[name] = () => {
        throw new Error('[CONVEX Q] Function execution timed out (maximum duration: 1s)')
      }
      const own = name === 'artifacts:get'
      vi.useFakeTimers()
      try {
        await drawnAgain()
        expect([mounts.isConnected, host.textContent?.includes('That did not work'), bar()]).toEqual([true, false, ''])
        for (let n = 0; n < 6; n++) await act(async () => void (await vi.advanceTimersByTimeAsync(5000)))
        expect([mounts.isConnected, bar()]).toEqual([true, own ? 'May be out of date' : ''])
        watched[name] = answered
        for (let n = 0; n < 7; n++) await act(async () => void (await vi.advanceTimersByTimeAsync(5000)))
        expect([mounts.isConnected, bar()]).toEqual([true, ''])
        // What asking again does not change is told as it is
        if (!own) return
        const { ConvexError } = await import('convex/values')
        watched[name] = () => {
          throw new ConvexError({ code: 'forbidden', message: 'Only the owner can do this.' })
        }
        await drawnAgain()
        expect([mounts.isConnected, host.textContent?.includes('Only the owner can do this.')]).toEqual([false, true])
      } finally {
        vi.useRealTimers()
      }
    },
  )

  test('a display where the same trouble comes back within ten minutes of the site having started again by itself does so once more as they are over, with nobody there', async () => {
    cookie = CODES.screencode0000000002!
    sessionStorage.setItem('it.reloadedAt', String(Date.now() - 180_000))
    watched['artifacts:list'] = () => {
      throw new Error('the backend is in trouble')
    }
    await start('/settings')
    vi.useFakeTimers()
    try {
      const toPages = [...host.querySelectorAll<HTMLElement>('nav a')].find((x) => x.textContent === 'Pages')!
      await act(async () => toPages.click())
      expect(host.textContent).toContain('Something went wrong.')
      await act(async () => void (await vi.advanceTimersByTimeAsync(410_000)))
      expect(names()).not.toContain('/')
      await act(async () => void (await vi.advanceTimersByTimeAsync(20_000)))
      expect(names().filter((n) => n === '/').length).toBe(1)
      expect(Date.now() - Number(sessionStorage.getItem('it.reloadedAt'))).toBeLessThan(20_000)
    } finally {
      vi.useRealTimers()
    }
  })

  test('a browser with no room to note that the site started again by itself waits out all of the ten minutes first, and does not start it over and over', async () => {
    cookie = CODES.screencode0000000002!
    watched['artifacts:list'] = () => {
      throw new Error('the backend is in trouble')
    }
    await start('/settings')
    vi.useFakeTimers()
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    try {
      const toPages = [...host.querySelectorAll<HTMLElement>('nav a')].find((x) => x.textContent === 'Pages')!
      await act(async () => toPages.click())
      await act(async () => void (await vi.advanceTimersByTimeAsync(590_000)))
      expect(names()).not.toContain('/')
      await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)))
      expect(names().filter((n) => n === '/').length).toBe(1)
    } finally {
      set.mockRestore()
      vi.useRealTimers()
    }
  })

  test('a page opened while the lists have not been said once is shown all the same, with what is typed in it, and stays as it is once they are', async () => {
    cookie = CODES.ownercode00000000001!
    const fails = () => {
      throw new Error('[CONVEX Q] Function execution timed out (maximum duration: 1s)')
    }
    watched['artifacts:list'] = fails
    watched['workspaces:list'] = fails
    answers['displays:heartbeat'] = () => ({ now: Date.now(), takes: ['workspaces.start'] })
    watched['artifacts:get'] = PAGE
    await start(`/p/${PAGE.slug}`)
    await settle()
    expect(host.textContent).not.toContain('Something went wrong')
    const mounts = host.querySelector('.page-view .page-frame, .page-view iframe, .page-mounts, .mounts')?.parentElement ?? host.querySelector('.page-view')
    expect(host.querySelector('.page-view[aria-busy]')).toBeNull()
    vi.useFakeTimers()
    try {
      // Now it is said to be the page a workspace shows, which it is not taken to under whoever is at it
      watched['artifacts:list'] = [{ ...PAGE, workspace: 'wabcdefghijklmnop2345', face: true }]
      watched['workspaces:list'] = []
      await drawnAgain()
      for (let n = 0; n < 4; n++) await act(async () => void (await vi.advanceTimersByTimeAsync(5000)))
      expect(location.pathname).toBe(`/p/${PAGE.slug}`)
      expect(mounts!.isConnected).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  test('the site does not load itself afresh while something done on a page is in this tab alone: the person is told it would be lost, and it is done once that has been sent', async () => {
    cookie = CODES.ownercode00000000001!
    let answerTheClick!: (said: { actionId: string }) => void
    answers['actions:submit'] = () => new Promise((done) => (answerTheClick = done))
    // The pages have not been said once, so that there is nothing to go on showing
    watched['artifacts:list'] = () => {
      throw new Error('the backend is in trouble')
    }
    await start('/settings')
    expect(host.textContent).toContain('Paired as yours')
    const { submit } = await import('./outbox')
    // Something is done on a page while this browser can store nothing more, and the backend has yet to answer it
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    const envelope = { v: 1 as const, clientActionId: 'click-0001', name: 'answer', payload: '{"n":1}', contentVersion: 1 }
    const sent = submit(client as never, 'user-1', 'page-1', envelope)
    full.mockRestore()
    await settle()
    // Then what the whole site stands on fails, as it does while the backend is being brought up to date
    vi.useFakeTimers()
    try {
      const toPages = [...host.querySelectorAll<HTMLElement>('nav a')].find((x) => x.textContent === 'Pages')!
      await act(async () => toPages.click())
      expect(host.textContent).toContain('Something went wrong.')
      // The site does not start again by itself, however long it waits: that is the person's to do, who is told what it would cost
      await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)))
      expect(names()).not.toContain('/')
      expect(host.textContent).toContain('Something you did here has not been sent yet. Starting again now would lose it.')
      expect(button('Start again')).toBeDefined()
      // The backend takes the click: there is nothing left to lose, and the site puts itself right as it does otherwise
      await act(async () => {
        answerTheClick({ actionId: 'action-1' })
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(await sent).toEqual({ actionId: 'action-1' })
      expect(host.textContent).not.toContain('has not been sent yet')
      expect(names()).toContain('/')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the ask to turn notifications on', () => {
  /** A browser that can be notified, and how it answers when it is asked for leave. */
  let answers: NotificationPermission
  beforeEach(() => {
    answers = 'denied'
    const Notification = { permission: 'default' as NotificationPermission, requestPermission: async () => (Notification.permission = answers) }
    vi.stubGlobal('Notification', Notification)
    vi.stubGlobal('PushManager', class {})
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: async () => undefined, addEventListener() {} } })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    Reflect.deleteProperty(navigator, 'serviceWorker')
  })
  const tray = () => host.querySelector('.notif-panel')!
  const within = (place: Element, label: string) => [...place.querySelectorAll('button')].find((b) => b.textContent === label)
  const again = async () => {
    const react = await import('react')
    const { App } = await import('./app')
    await act(async () => {
      root.render(react.createElement(App))
      await tick()
    })
  }

  test('answered with Block, says why and where to undo it in the sentence Settings has, beside the button, which keeps its name', async () => {
    cookie = CODES.ownercode00000000001!
    await start()
    const bar = host.querySelector('.reminders')!
    await act(async () => within(bar, 'Turn on notifications')!.click())
    await settle()
    expect(bar.querySelector('[role="alert"]')!.textContent).toBe(
      'The browser was not allowed to show notifications. Allow them for It when it asks, or in its settings, then turn this on again.',
    )
    expect(within(bar, 'Turn on notifications')).toBeDefined()
    // Put away, it is not asked again, nor is anything said
    await act(async () => bar.querySelector<HTMLElement>('[aria-label="No thanks, do not ask again"]')!.click())
    expect([bar.querySelector('[role="alert"]'), within(bar, 'Turn on notifications')]).toEqual([null, undefined])
    expect(localStorage.getItem('it.pushAsked')).toBe('no')
  })

  test('is in the tray too, for a screen whose bar has no room for it, and a no said in either is said in both', async () => {
    cookie = CODES.ownercode00000000001!
    watched['notifications:list'] = []
    await start()
    await act(async () => host.querySelector<HTMLElement>('.grid-actions .notif-btn')!.click())
    expect(within(tray(), 'Turn on notifications')).toBeDefined()
    await act(async () => tray().querySelector<HTMLElement>('[aria-label="No thanks, do not ask again"]')!.click())
    expect(within(tray(), 'Turn on notifications')).toBeUndefined()
    await again()
    expect(within(host, 'Turn on notifications')).toBeUndefined()
  })

  test('is not there on a display that has them on, nor on one that was turned off in Settings', async () => {
    cookie = CODES.ownercode00000000001!
    watched['displays:mine'] = { ...DISPLAY, push: true }
    await start()
    expect(within(host, 'Turn on notifications')).toBeUndefined()
    // The backend had to let go of a subscription that stopped working: nobody said no, and it is offered
    watched['displays:mine'] = { ...DISPLAY, push: false }
    await again()
    expect(within(host, 'Turn on notifications')).toBeDefined()
    localStorage.setItem('it.pushAsked', 'no')
    await again()
    expect(within(host, 'Turn on notifications')).toBeUndefined()
  })
})

describe('a page an agent brings up on this display', () => {
  test('is shown with the tour’s dialog closed, which is what asked for it: the tour does not come up under the dialog', async () => {
    cookie = CODES.ownercode00000000001!
    watched['artifacts:get'] = {
      id: 'page-1',
      slug: 'tour-menu',
      title: 'The It tour',
      version: 1,
      updatedAt: Date.now(),
      agent: 'pi',
      machine: 'here',
      run: null,
      pending: 0,
    }
    await start()
    await press('Take the tour')
    expect(document.querySelector('.modal-panel')!.textContent).toContain('Give me the It tour.')
    // The agent was given the sentence, and shows the tour's first page here
    watched['displays:mine'] = { ...DISPLAY, showing: { slug: 'tour-menu', at: 5 } }
    const react = await import('react')
    const { App } = await import('./app')
    await act(async () => {
      root.render(react.createElement(App))
      await tick()
    })
    expect(location.pathname).toBe('/p/tour-menu')
    expect(document.querySelector('.modal-panel')).toBeNull()
  })

  /** The tour's first page, up, as the list of pages and the page itself give it. */
  const tourIsUp = () => {
    const page = { id: 'page-1', slug: 'tour-start', title: 'Getting started', version: 1, updatedAt: Date.now(), agent: 'pi', machine: 'here', tour: 'start' }
    watched['artifacts:list'] = [{ ...page, pending: 0, pinned: false, workspace: null }]
    watched['artifacts:get'] = { ...page, run: null, pending: 0 }
  }
  const again = async () => {
    const react = await import('react')
    const { App } = await import('./app')
    await act(async () => {
      root.render(react.createElement(App))
      await tick()
    })
  }

  test('the tour brought up over another view is left with one press, and the person is not put in it again', async () => {
    cookie = CODES.ownercode00000000001!
    watched['displays:list'] = [{ ...DISPLAY, paired: true }]
    localStorage.setItem('it.shownAt.user-1', '1')
    await start('/machines')
    tourIsUp()
    watched['displays:mine'] = { ...DISPLAY, showing: { slug: 'tour-start', at: 5 } }
    await again()
    expect(location.pathname).toBe('/p/tour-start')
    await press('Back to your pages')
    await again()
    expect(location.pathname).toBe('/')
  })

  test('the tour that was put up before any browser was paired is what the first one opens on, and one paired beside another opens on its pages', async () => {
    cookie = CODES.ownercode00000000001!
    tourIsUp()
    watched['displays:list'] = [{ ...DISPLAY, paired: true }]
    await start()
    expect(location.pathname).toBe('/p/tour-start')
    await act(async () => root.unmount())
    host.remove()
    localStorage.removeItem('it.tour.opened')
    vi.resetModules()
    watched['displays:list'] = [
      { ...DISPLAY, paired: true },
      { ...DISPLAY, id: 'display-2', paired: true },
    ]
    await start()
    expect(location.pathname).toBe('/')
  })
})

describe('fullscreen', () => {
  /** The browser's fullscreen, stood in for, since the stand-in browser has none: what it was asked, and what it has fullscreen. */
  const browser = { element: null as Element | null, asked: [] as string[] }
  beforeEach(() => {
    Object.assign(browser, { element: null, asked: [] })
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true })
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => browser.element })
    document.documentElement.requestFullscreen = async () => {
      browser.asked.push('enter')
      browser.element = document.documentElement
      document.dispatchEvent(new Event('fullscreenchange'))
    }
    document.exitFullscreen = async () => {
      browser.asked.push('leave')
      browser.element = null
      document.dispatchEvent(new Event('fullscreenchange'))
    }
  })
  afterEach(() => {
    browser.element = null
    document.dispatchEvent(new Event('fullscreenchange'))
    for (const name of ['fullscreenEnabled', 'fullscreenElement', 'exitFullscreen']) delete (document as unknown as Record<string, unknown>)[name]
    delete (document.documentElement as unknown as Record<string, unknown>).requestFullscreen
  })

  test('goes on from one page to the next, as an agent brings one up, and ends when the person goes from the page to the rest of the site', async () => {
    cookie = CODES.ownercode00000000001!
    watched['artifacts:get'] = {
      id: 'page-1',
      slug: 'plan',
      title: 'Plan',
      version: 1,
      updatedAt: Date.now(),
      agent: 'pi',
      machine: 'here',
      run: null,
      pending: 0,
    }
    await start('/p/plan')
    await press('Fullscreen')
    expect(browser.asked).toEqual(['enter'])
    const { navigate } = await import('./lib')
    await act(async () => navigate('/p/another'))
    await settle()
    expect(location.pathname).toBe('/p/another')
    expect(browser.asked).toEqual(['enter'])
    // On to a workspace, whose page is a page as well
    await act(async () => navigate('/w/wboardaaaaaaaaaaaaa'))
    await settle()
    expect(browser.asked).toEqual(['enter'])
    await act(async () => navigate('/p/another'))
    await settle()
    expect(button('Leave fullscreen')).toBeDefined()
    await press('Back to your pages')
    expect(location.pathname).toBe('/')
    expect(browser.asked).toEqual(['enter', 'leave'])
  })
})

describe('telling the backend that this display is open', () => {
  const beats = () => names().filter((what) => what === 'displays:heartbeat').length

  test('a telling that met trouble is made once more by itself a moment later, and the backend’s clock is learned from that one', async () => {
    cookie = CODES.ownercode00000000001!
    // The moment before the second asking, which is otherwise not the same for any two tabs, at its shortest
    vi.spyOn(Math, 'random').mockReturnValue(0)
    answers['displays:heartbeat'] = () =>
      beats() === 1 ? Promise.reject(new Error('[CONVEX M(displays:heartbeat)] [Request ID: 0123456789abcdef] Server Error')) : { now: Date.now() - 3_600_000 }
    await start()
    const { serverNow } = await import('./lib')
    expect(beats()).toBe(1)
    expect(Date.now() - serverNow()).toBeLessThan(1000)
    await vi.waitFor(() => expect(beats()).toBe(2), 4000)
    await settle()
    expect(Date.now() - serverNow()).toBeGreaterThan(3_599_000)
    expect(errors).toEqual([])
  }, 10_000)

  test('what the backend takes is learned from its answers, and its clock closely enough to say when a click was made, and a backend that names nothing takes nothing', async () => {
    cookie = CODES.ownercode00000000001!
    answers['displays:register'] = () => ({ ...DISPLAY, takes: ['actions.madeAt'] })
    answers['displays:heartbeat'] = () => ({ now: Date.now() - 3_600_000, takes: ['actions.madeAt'] })
    await start()
    await settle()
    const { backendNow, backendTakes } = await import('./lib')
    expect(backendTakes('actions.madeAt')).toBe(true)
    expect(Math.abs(Date.now() - 3_600_000 - backendNow()!.at)).toBeLessThan(1000)
    expect(backendNow()!.within).toBeLessThan(1000)
    // The functions It runs are older by the next heartbeat, as when loading new ones failed
    answers['displays:heartbeat'] = () => ({ now: Date.now() - 3_600_000 })
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    await settle()
    expect(beats()).toBe(2)
    expect(backendTakes('actions.madeAt')).toBe(false)
  })

  test('it is told again as the connection returns, so that what an earlier It put back meanwhile does not take is not sent to it', async () => {
    cookie = CODES.ownercode00000000001!
    answers['displays:heartbeat'] = () => ({ now: Date.now(), takes: ['workspaces.rename.over'] })
    await start()
    await settle()
    const { backendTakes } = await import('./lib')
    expect([beats(), backendTakes('workspaces.rename.over')]).toEqual([1, true])
    answers['displays:heartbeat'] = () => ({ now: Date.now(), takes: [] })
    const link = (isWebSocketConnected: boolean) =>
      act(async () => {
        for (const fn of [...linkHearers]) fn({ isWebSocketConnected })
      })
    await link(false)
    expect(beats()).toBe(1)
    await link(true)
    await settle()
    expect([beats(), backendTakes('workspaces.rename.over')]).toEqual([2, false])
    // And not for a word of the connection that says nothing new
    await link(true)
    expect(beats()).toBe(2)
  })

  test('while one telling is not yet answered no other is made, however often the tab is hidden and shown again', async () => {
    cookie = CODES.ownercode00000000001!
    answers['displays:heartbeat'] = () => new Promise(() => {})
    await start()
    expect(beats()).toBe(1)
    for (let shown = 0; shown < 5; shown++) await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    expect(beats()).toBe(1)
  })
})

describe('what each tab says of itself', () => {
  test('register and heartbeat are asked exactly as an earlier backend takes them, and a tab reports only where the backend names it', async () => {
    cookie = CODES.ownercode00000000001!
    await start()
    await settle()
    expect(asked.find((a) => a.what === 'displays:register')!.args).toEqual({ key: expect.any(String), userAgent: navigator.userAgent })
    expect(asked.find((a) => a.what === 'displays:heartbeat')!.args).toEqual({ key: expect.any(String) })
    // The backend named nothing: no report
    expect(names()).not.toContain('displays:report')
    root.unmount()
    asked.length = 0
    answers['displays:register'] = () => ({ ...DISPLAY, takes: ['displays.report'] })
    answers['displays:heartbeat'] = () => ({ now: Date.now(), takes: ['displays.report'] })
    await start()
    await settle()
    expect(asked.find((a) => a.what === 'displays:heartbeat')!.args).toEqual({ key: expect.any(String) })
    // The first goes before the heartbeat's answer teaches the backend's clock, and so says no time
    const reports = asked.filter((a) => a.what === 'displays:report').map((a) => a.args)
    expect(reports[0]).toEqual({
      key: expect.any(String),
      epoch: 0,
      expectedSession: expect.any(String),
      tab: expect.stringMatching(/^[0-9a-f]{32}$/),
      sequence: 1,
      phase: 'none',
      visible: true,
    })
    // and the next, once it is learned, says when it was made
    expect(reports[1]).toMatchObject({ sequence: 2, visible: true, observedAt: expect.any(Number) })
    // A tab that is closed says so the way that outlasts it, as well as on the connection
    await act(async () => void window.dispatchEvent(new Event('pagehide')))
    const last = vi.mocked(fetch).mock.calls.find(([path]) => path === '/api/mutation')!
    expect(last[1]).toMatchObject({ method: 'POST', keepalive: true, headers: { authorization: 'Bearer a-token' } })
    expect(JSON.parse(String(last[1]!.body))).toEqual({
      path: 'displays:report',
      args: {
        key: expect.any(String),
        epoch: 0,
        expectedSession: expect.any(String),
        tab: reports[0]!.tab,
        sequence: expect.any(Number),
        phase: 'none',
        visible: false,
        observedAt: expect.any(Number),
      },
      format: 'json',
    })
    const closed = asked.filter((a) => a.what === 'displays:report').at(-1)!.args as { sequence: number }
    expect(JSON.parse(String(last[1]!.body)).args.sequence).toBe(closed.sequence)
  })
})

describe('a report that met trouble', () => {
  test('is sent once more a moment later, as is the word that this display reached It, and nothing is written as an error', async () => {
    cookie = CODES.ownercode00000000001!
    vi.spyOn(Math, 'random').mockReturnValue(0)
    answers['displays:register'] = () => ({ ...DISPLAY, takes: ['displays.report'] })
    answers['displays:heartbeat'] = () => ({ now: Date.now(), takes: ['displays.report'] })
    // As the backend gives up on a write that kept clashing with another tab's: trouble, with no code
    const clash = (name: string) => new Error(`[CONVEX M(${name})] [Request ID: 0123456789abcdef] Server Error`)
    let reports = 0
    let reached = 0
    answers['displays:report'] = () => (++reports === 1 ? Promise.reject(clash('displays:report')) : { accepted: true, now: Date.now() })
    answers['displays:reached'] = () => (++reached === 1 ? Promise.reject(clash('displays:reached')) : null)
    await start()
    await vi.waitFor(() => expect([reports >= 2, reached]).toEqual([true, 2]), 4000)
    // The second report is the first one again: what failed is what is sent
    const sent = asked.filter((a) => a.what === 'displays:report').map((a) => a.args as { sequence: number })
    expect(sent[1]!.sequence).toBe(sent[0]!.sequence)
    await settle()
    expect(errors).toEqual([])
  }, 10_000)
})

describe('the owner, where It has workspaces', () => {
  // One moment for every time below. Were each its own, a minute's wait for a slow computer would change which card is the newest
  const BEGUN = Date.now()
  const PAGES = [
    {
      id: 'page-1',
      slug: 'plan',
      title: 'Kitchen plan',
      version: 1,
      updatedAt: BEGUN,
      agent: 'pi',
      machine: 'here',
      run: null,
      pending: 0,
      pinned: false,
    },
    {
      id: 'page-2',
      slug: 'chess',
      title: 'Evening chess',
      version: 1,
      updatedAt: BEGUN,
      agent: 'pi',
      machine: 'here',
      run: null,
      pending: 0,
      pinned: false,
    },
  ]
  /** A workspace as the list gives it, at rest. */
  const workspace = (key: string, title: string, over: Record<string, unknown> = {}) => ({
    key,
    title,
    harness: 'codex',
    via: null,
    machine: { id: 'm1', name: 'studio' },
    folder: 'it',
    folderPath: '~/code/it',
    status: 'idle',
    failure: null,
    stopping: false,
    facts: {
      start: 'handed_off',
      startStopped: false,
      bound: true,
      via: null,
      run: null,
      turn: null,
      ended: null,
      stoppedAt: null,
      machine: { seenAt: Date.now(), off: false, revoked: false },
    },
    said: null,
    doing: null,
    doings: [],
    call: null,
    pinned: false,
    face: null,
    createdAt: BEGUN - 60_000,
    updatedAt: BEGUN - 60_000,
    archivedAt: null,
    ...over,
  })
  beforeEach(() => {
    answers['displays:register'] = () => ({ ...DISPLAY, takes: ['workspaces.start'] })
    answers['displays:heartbeat'] = () => ({ now: Date.now(), takes: ['workspaces.start'] })
    watched['workspaces:list'] = []
    watched['machines:list'] = []
    watched['artifacts:list'] = PAGES
  })
  const lit = () => [...host.querySelectorAll('header.bar nav a[aria-current="page"]')].map((a) => a.textContent)
  const names = () => [...host.querySelectorAll('.page-card .card-title')].map((t) => t.textContent)
  const field = () => host.querySelector('.grid-search') as HTMLInputElement
  const typed = (words: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), words)
      field().dispatchEvent(new Event('input', { bubbles: true }))
      await tick()
    })
  const finderKeys = () =>
    act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))
      await tick()
    })
  const found = () => [...host.querySelectorAll('.finder-result-title')].map((t) => t.textContent)

  test('the grid of pages and every view beside it are under the bar the site has everywhere, with its three tabs, and the pill floats over the grid', async () => {
    cookie = CODES.ownercode00000000001!
    await start('/')
    const bar = host.querySelector('header.bar') as HTMLElement
    expect(bar).not.toBeNull()
    expect(sections()).toEqual(['Pages', 'Machines', 'Displays'])
    expect(lit()).toEqual(['Pages'])
    // The bar has everything it has anywhere: the search, the count, the dot, the bell, the tour and the menu. The version is at the foot of Settings
    expect(field().getAttribute('placeholder')).toBe('Search pages')
    expect(bar.querySelector('.grid-kbd')).not.toBeNull()
    expect(bar.querySelector('.grid-meta-count')!.textContent).toBe('2 pages')
    expect(bar.querySelector('.grid-meta-live .live-dot')).not.toBeNull()
    expect(bar.querySelector('.grid-version')).toBeNull()
    expect(bar.querySelector('.bell')).not.toBeNull()
    expect(bar.querySelector('button[aria-label="Take the tour"]')).not.toBeNull()
    expect(bar.querySelector('button[aria-label="More"]')).not.toBeNull()
    // What's new and Settings are reached from the menu, as the way out is
    await act(async () => bar.querySelector<HTMLButtonElement>('button[aria-label="More"]')!.click())
    expect([...bar.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)).toEqual(['What’s new', 'Settings', 'Sign out'])
    // The front screen is the grid, with the pill that starts an agent over its foot
    expect(names()).toEqual(expect.arrayContaining(['Kitchen plan', 'Evening chess']))
    expect(host.querySelector('.pl-dock .pl')).not.toBeNull()
    const { navigate } = await import('./lib')
    for (const [at, tab] of [
      ['/machines', ['Machines']],
      ['/displays', ['Displays']],
      ['/settings', []],
      ['/', ['Pages']],
    ] as const) {
      await act(async () => {
        navigate(at)
        await tick()
      })
      expect(host.querySelector('header.bar'), at).not.toBeNull()
      expect(lit(), at).toEqual(tab)
      expect(host.querySelector('.shell')!.getAttribute('data-view')).toBe('site')
      expect(host.querySelector('.bell'), at).not.toBeNull()
    }
    // The pill is on Pages alone
    await act(async () => {
      navigate('/machines')
      await tick()
    })
    expect(host.querySelector('.pl')).toBeNull()
    expect(host.querySelector('.list-head h1')!.textContent).toBe('Machines')
  })

  /** Goes to an address as a link of the site does. */
  const go = async (path: string) => {
    const { navigate } = await import('./lib')
    await act(async () => {
      navigate(path)
      await tick()
    })
  }
  /** Whether a part of the site is drawn and not hidden, as the grid is kept while another section is open. */
  const seen = (el: Element | null): boolean => {
    for (let e = el as HTMLElement | null; e; e = e.parentElement) if (e.style.display === 'none') return false
    return el !== null
  }

  test('each section is marked as the one that is open, Settings on the menu it is in, names the browser’s tab, and has the one main heading', async () => {
    cookie = CODES.ownercode00000000001!
    await start('/')
    const more = () => host.querySelector('header.bar button[aria-label="More"]') as HTMLButtonElement
    const heads = () => [...host.querySelectorAll('h1')].filter(seen).map((h) => h.textContent)
    for (const [at, title, head] of [
      ['/', 'It', 'Pages'],
      ['/machines', 'Machines · It', 'Machines'],
      ['/displays', 'Displays · It', 'Displays'],
      ['/settings', 'Settings · It', 'Settings'],
      ['/nope', 'No such page · It', 'No such page'],
      ['/', 'It', 'Pages'],
    ] as const) {
      if (at === '/displays') Object.assign(watched, { 'displays:list': [DISPLAY], 'sessions:list': [], 'sessions:leftBehind': [] })
      await go(at)
      expect([at, document.title, heads(), more().getAttribute('aria-current')]).toEqual([at, title, [head], at === '/settings' ? 'page' : null])
    }
    await go('/settings')
    await act(async () => more().click())
    expect([...host.querySelectorAll('[role="menuitem"]')].map((b) => b.getAttribute('aria-current'))).toEqual([null, 'page', null])
  })

  test('the browser’s tab is named for a page by the name the grid has while the page itself is asked for, and says that there is no such page where there is none', async () => {
    cookie = CODES.ownercode00000000001!
    await start('/machines')
    watched['artifacts:get'] = undefined
    await go('/p/plan')
    expect([host.querySelector('.page-view')!.getAttribute('aria-busy'), document.title]).toEqual(['true', 'Kitchen plan · It'])
    const { ConvexError } = await import('convex/values')
    watched['artifacts:get'] = () => {
      throw new ConvexError({ code: 'not_found', message: 'There is no such page.' })
    }
    await go('/p/nope')
    expect(document.title).toBe('No such page · It')
    await go('/')
    expect(document.title).toBe('It')
  })

  test('a page and a workspace that are not there are said so under the site’s bar, as an address that is none of the site’s is, and are asked for again when they are next gone to', async () => {
    cookie = CODES.ownercode00000000001!
    const { ConvexError } = await import('convex/values')
    let there = false
    const missing = (what: string, is: unknown) => () => {
      if (there) return is
      throw new ConvexError({ code: 'not_found', message: `No such ${what}.` })
    }
    watched['artifacts:get'] = missing('page', undefined)
    watched['workspaces:get'] = missing('workspace', undefined)
    const said = () => {
      const bars = [...host.querySelectorAll('header')].filter(seen).map((h) => h.classList.contains('grid-header'))
      const shown = [...host.querySelectorAll('main')].filter(seen)
      return [bars, shown.map((m) => m.querySelector('h1')?.textContent), shown[0]?.querySelector('.muted')?.textContent]
    }
    const deleted = 'It may have been deleted, or the address is wrong.'
    const removed = 'It may have been removed to make room for a new one, or the address is wrong.'
    // Opened at such an address, with no Pages under it yet
    await start('/p/none')
    await settle()
    expect(said()).toEqual([[true], ['No such page'], deleted])
    expect(document.title).toBe('No such page · It')
    await go('/w/wnoneaaaaaaaaaaaaaaaa')
    expect(said()).toEqual([[true], ['No such page'], removed])
    await go('/nowhere')
    expect(said()).toEqual([[true], ['No such page'], 'This address is not one of It’s.'])
    // And with Pages kept under it, whose own search is not over what is said
    await go('/')
    await go('/p/none')
    expect([...said(), field()]).toEqual([[true], ['No such page'], deleted, null])
    await go('/')
    there = true
    await go('/p/none')
    expect([...host.querySelectorAll('main')].filter(seen).map((m) => m.className)).toEqual(['page-view'])
  })

  test('a page and a workspace that come to be at an address where there was none are shown there', async () => {
    cookie = CODES.ownercode00000000001!
    const { ConvexError } = await import('convex/values')
    let there = false
    let looked = 0
    const missing = (what: string) => () => {
      looked++
      if (there) return undefined
      throw new ConvexError({ code: 'not_found', message: `No such ${what}.` })
    }
    watched['artifacts:get'] = missing('page')
    watched['workspaces:get'] = missing('workspace')
    const { createElement } = await import('react')
    const again = async () => {
      const { App } = await import('./app')
      await act(async () => {
        root.render(createElement(App))
        await tick()
      })
    }
    const none = () => [...host.querySelectorAll('main')].filter(seen).some((m) => m.querySelector('h1')?.textContent === 'No such page')
    const pages = watched['artifacts:list'] as { slug: string }[]
    const late = { ...pages[0]!, id: 'page-late', slug: 'late', title: 'Late', workspace: null, face: false }
    await start('/p/late')
    await settle()
    expect(none()).toBe(true)
    // In the list and still not to be had, it is asked for once more, and not for ever
    looked = 0
    watched['artifacts:list'] = [...pages, late]
    await again()
    expect([none(), looked > 0, looked < 10]).toEqual([true, true, true])
    await go('/')
    watched['artifacts:list'] = pages
    await go('/p/late')
    expect(none()).toBe(true)
    there = true
    watched['artifacts:list'] = [...pages, late]
    await again()
    expect(none()).toBe(false)
    there = false
    const key = 'wlateaaaaaaaaaaaaaaa'
    await go(`/w/${key}`)
    expect(none()).toBe(true)
    there = true
    watched['workspaces:list'] = [workspace(key, 'Late')]
    await again()
    expect(none()).toBe(false)
  })

  test('Pages is as it was left after Machines, Displays and Settings, as it is after a page: the filter, the order, the search and where it was scrolled to', async () => {
    cookie = CODES.ownercode00000000001!
    await start('/')
    const site = host.querySelector('.site') as HTMLElement
    const sort = () => host.querySelector('select.grid-sort') as HTMLSelectElement
    const left = () => [
      [...host.querySelectorAll('.grid-toolbar .grid-chip--active')].map((c) => c.textContent),
      sort().value,
      field().value,
      site.scrollTop,
      seen(host.querySelector('.grid')),
    ]
    await typed('e')
    await act(async () => {
      ;[...host.querySelectorAll<HTMLButtonElement>('.grid-toolbar .grid-chip')].find((c) => c.textContent === 'Pinned')!.click()
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sort(), 'az')
      sort().dispatchEvent(new Event('change', { bubbles: true }))
      site.scrollTop = 260
      site.dispatchEvent(new Event('scroll'))
    })
    const was = [['Pinned'], 'az', 'e', 260, true]
    expect(left()).toEqual(was)
    for (const at of ['/machines', '/displays', '/settings', '/p/plan']) {
      await go(at)
      // Each opens at its own top, and the grid under it is drawn no more and hears nothing
      if (!at.startsWith('/p/')) expect([at, site.scrollTop]).toEqual([at, 0])
      expect([at, seen(host.querySelector('.grid')), host.querySelector('.pl')]).toEqual([at, false, null])
      await go('/')
      expect([at, ...left()]).toEqual([at, ...was])
    }
    // A page come to from another section, and left for that section again, leaves it so too
    await go('/machines')
    await go('/p/plan')
    await go('/machines')
    expect(seen(host.querySelector('.list-view'))).toBe(true)
    await go('/')
    expect(left()).toEqual(was)
  })

  test('what Pages asks for is asked for all along once it has been looked at, so that nothing on it is gone and comes back as it is shown again', async () => {
    cookie = CODES.ownercode00000000001!
    // A page opened by its link has no Pages under it to come back to, and asks for none of it
    await start('/p/plan')
    // (but for the page itself, asked for before there was a view of it to ask)
    const kept = () => keptAsked.filter((name) => name !== 'artifacts:get')
    expect(kept()).toEqual([])
    await go('/')
    const takes = ['workspaces.start', 'displays.screens', 'workspaces.archived', 'attention.call']
    const { learnTakes } = await import('./lib')
    await act(async () => learnTakes(takes))
    for (const at of ['/p/plan', '/machines', '/settings', '/']) {
      await go(at)
      expect([at, ...new Set(kept())].sort()).toEqual(
        [at, 'attention:open', 'deletions:list', 'displays:screens', 'machines:list', 'workspaces:archived'].sort(),
      )
    }
    await act(async () => root.unmount())
    expect(keptAsked).toEqual([])
  })

  test('the grid that was kept goes by what was switched in Settings meanwhile, and one that was never looked at is not drawn', async () => {
    cookie = CODES.ownercode00000000001!
    watched['workspaces:list'] = [
      workspace('wneedsaaaaaaaaaaaaa', 'Asks something', {
        call: { id: 'c1', sentence: 'Which week?', at: Date.now(), framed: false },
        updatedAt: Date.now() - 9e6,
      }),
    ]
    await start('/settings')
    expect(host.querySelector('.grid')).toBeNull()
    await go('/')
    expect(names()[0]).toBe('Asks something')
    await go('/settings')
    await act(async () =>
      [...host.querySelectorAll('.list-view label.switch')]
        .find((l) => l.textContent === 'Working and Needs you first')!
        .querySelector('input')!
        .click(),
    )
    await go('/')
    expect(names().at(-1)).toBe('Asks something')
  })

  test('a section or the mark pressed with Ctrl, ⌘ or Shift is left to the browser, which opens its link in a new tab or window, as a card is', async () => {
    cookie = CODES.ownercode00000000001!
    await start('/displays')
    const links = [...host.querySelectorAll<HTMLAnchorElement>('header.bar a')]
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/', '/', '/machines', '/displays'])
    const pressed = async (a: Element, how: MouseEventInit) => {
      const e = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...how })
      // The stand-in browser would try to go there, and cannot
      let left = false
      const stop = (x: Event) => {
        left = !x.defaultPrevented
        x.preventDefault()
      }
      window.addEventListener('click', stop, { once: true })
      await act(async () => void a.dispatchEvent(e))
      return left
    }
    for (const a of links) for (const how of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) expect(await pressed(a, how)).toBe(true)
    expect(location.pathname).toBe('/displays')
    expect(await pressed(links[2]!, {})).toBe(false)
    expect(location.pathname).toBe('/machines')
  })

  test('how many pages need the person is in the bar over Machines, Displays and Settings, and leads to the first of them; on Pages the pill says it', async () => {
    cookie = CODES.ownercode00000000001!
    const takes = ['workspaces.start', 'attention.call']
    answers['displays:register'] = () => ({ ...DISPLAY, takes })
    answers['displays:heartbeat'] = () => ({ now: Date.now(), takes })
    const call = (slug: string, at: number) => ({
      id: slug,
      at,
      sentence: 'Which week?',
      framed: false,
      name: slug,
      page: { slug, title: slug },
      workspace: null,
    })
    watched['attention:open'] = [call('chess', Date.now() - 1000), call('plan', Date.now() - 2000)]
    await start('/')
    const need = () => host.querySelector<HTMLButtonElement>('header.bar .need-others')
    expect(need()).toBeNull()
    for (const at of ['/machines', '/displays', '/settings']) {
      await go(at)
      expect([at, need()?.getAttribute('aria-label')]).toEqual([at, '2 need you'])
    }
    await act(async () => need()!.click())
    expect(location.pathname).toBe('/p/plan')
  })

  test('the bar’s menu takes the keys as a menu does: its first item has them once it opens, the arrows move among its items, and Escape closes it and gives them back to More', async () => {
    cookie = CODES.ownercode00000000001!
    await start('/')
    const bar = host.querySelector('header.bar') as HTMLElement
    const more = bar.querySelector<HTMLButtonElement>('button[aria-label="More"]')!
    const pressed = (key: string) =>
      act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
    await act(async () => more.click())
    expect(document.activeElement?.textContent).toBe('What’s new')
    await pressed('ArrowDown')
    expect(document.activeElement?.textContent).toBe('Settings')
    await pressed('ArrowUp')
    await pressed('ArrowUp')
    expect(document.activeElement?.textContent).toBe('Sign out')
    await pressed('Escape')
    expect(bar.querySelector('[role="menu"]')).toBeNull()
    expect(document.activeElement).toBe(more)
  })

  test('where the site’s bar ends is kept for what is placed under it, and is let go with the bar', async () => {
    cookie = CODES.ownercode00000000001!
    await start('/')
    // Its height, which a stand-in browser does not lay out, and the top of what holds it
    expect(document.documentElement.style.getPropertyValue('--bar-h')).toBe('0px')
    await act(async () => root.render(null))
    expect(document.documentElement.style.getPropertyValue('--bar-h')).toBe('')
  })

  test('the address the grid of pages had still shows it, and becomes the one it has now', async () => {
    cookie = CODES.ownercode00000000001!
    await start('/pages')
    expect(lit()).toEqual(['Pages'])
    expect(names()).toEqual(expect.arrayContaining(['Kitchen plan', 'Evening chess']))
    expect(location.pathname).toBe('/')
  })

  test('the bar counts a card for each workspace and each page that is no workspace’s face', async () => {
    cookie = CODES.ownercode00000000001!
    watched['artifacts:list'] = [...PAGES, { ...PAGES[0]!, id: 'page-3', slug: 'notes-page', title: 'Release notes', workspace: 'wnotesaaaaaaaaaaaaa' }]
    watched['workspaces:list'] = [
      workspace('wnotesaaaaaaaaaaaaa', 'Release notes', { face: { slug: 'notes-page', title: 'Release notes', version: 1 } }),
      workspace('wboardaaaaaaaaaaaaa', 'A scoreboard'),
    ]
    await start('/')
    expect(host.querySelector('.grid-meta-count')!.textContent).toBe('4 pages')
    expect(names().sort()).toEqual(['A scoreboard', 'Evening chess', 'Kitchen plan', 'Release notes'])
  })

  test('the bar leaves the count of pages to the notice that It is nearly full, which counts others than have a card', async () => {
    cookie = CODES.ownercode00000000001!
    watched['artifacts:list'] = Array.from({ length: 460 }, (_, i) => ({ ...PAGES[0]!, id: `page-${i}`, slug: `page-${i}`, title: `Page ${i}` }))
    watched['workspaces:list'] = [workspace('wboardaaaaaaaaaaaaa', 'A scoreboard')]
    await start('/')
    expect(host.querySelector('.notice')!.textContent).toContain('It holds 460 of the 500 pages it keeps.')
    expect(host.querySelector('.grid-meta-count')).toBeNull()
  })

  test('the search in the bar narrows the grid as it is typed, by a name or an id, and Clear search takes the words away', async () => {
    cookie = CODES.ownercode00000000001!
    await start('/')
    await typed('chess')
    expect(names()).toEqual(['Evening chess'])
    await typed('plan')
    expect(names()).toEqual(['Kitchen plan'])
    await typed('quarterly taxes')
    expect(host.querySelector('.grid-empty-line')!.textContent).toBe('No pages match “quarterly taxes”')
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>('.grid-empty button')].find((b) => b.textContent === 'Clear search')!.click())
    expect(field().value).toBe('')
    expect(names()).toHaveLength(2)
  })

  test('what was archived has its search over it with nothing else left on Pages, where no search is offered', async () => {
    cookie = CODES.ownercode00000000001!
    watched['artifacts:list'] = []
    watched['workspaces:archived'] = { count: 1, workspaces: [workspace('woldaaaaaaaaaaaaaa', 'Evening chess', { archivedAt: Date.now() })], next: null }
    await start('/')
    const { learnTakes } = await import('./lib')
    await act(async () => learnTakes(['workspaces.start', 'workspaces.archived']))
    expect(field()).toBeNull()
    await press('Archived')
    expect([names(), field() !== null]).toEqual([['Evening chess'], true])
    await typed('chess')
    expect(names()).toEqual(['Evening chess'])
    await typed('')
    await press('Archived')
    expect(field()).toBeNull()
  })

  test('Ctrl K opens the finder over any view, an opened page and a workspace included, and the finder lists workspaces, which open as themselves', async () => {
    cookie = CODES.ownercode00000000001!
    watched['workspaces:list'] = [workspace('wboardaaaaaaaaaaaaa', 'A scoreboard')]
    watched['artifacts:get'] = PAGES[0]
    await start('/settings')
    await finderKeys()
    expect(host.querySelector('.finder-overlay')).not.toBeNull()
    expect(location.pathname).toBe('/settings')
    expect(found().sort()).toEqual(['A scoreboard', 'Evening chess', 'Kitchen plan'])
    const input = host.querySelector('.finder-input') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'score')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await tick()
    })
    expect(found()).toEqual(['A scoreboard'])
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await tick()
    })
    expect(location.pathname).toBe('/w/wboardaaaaaaaaaaaaa')
    expect(host.querySelector('.finder-overlay')).toBeNull()
    // Over the workspace, and over an opened page, the keys open it where the person is
    await finderKeys()
    expect(host.querySelector('.finder-overlay')).not.toBeNull()
    expect(location.pathname).toBe('/w/wboardaaaaaaaaaaaaa')
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await tick()
    })
    const { navigate } = await import('./lib')
    await act(async () => {
      navigate('/p/plan')
      await tick()
    })
    await finderKeys()
    expect(host.querySelector('.finder-overlay')).not.toBeNull()
    expect(location.pathname).toBe('/p/plan')
  })

  test('on a Mac ⌘K alone opens the finder, and Control K is left to the field it is pressed in, which deletes to the end of the line with it', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    cookie = CODES.ownercode00000000001!
    await start('/')
    expect([field().parentElement!.querySelector('.grid-kbd')!.textContent, host.querySelector('.grid-kbd')!.getAttribute('aria-keyshortcuts')]).toEqual([
      '⌘K',
      'Meta+K',
    ])
    const pressed = async (how: KeyboardEventInit) => {
      const e = new KeyboardEvent('keydown', { key: 'k', bubbles: true, cancelable: true, ...how })
      await act(async () => {
        field().dispatchEvent(e)
        await tick()
      })
      return [e.defaultPrevented, host.querySelector('.finder-overlay') !== null]
    }
    expect(await pressed({ ctrlKey: true })).toEqual([false, false])
    expect(await pressed({ metaKey: true })).toEqual([true, true])
  })

  test('the search is the last of the bar for Tab where it has a row of its own under the others, and before the bell where it is beside them', async () => {
    cookie = CODES.ownercode00000000001!
    const order = () =>
      [...host.querySelectorAll('header.bar :is(.grid-search, .bell)')].map((el) => el.className.split(' ').find((c) => /^(grid-search|bell)$/.test(c)))
    let narrow = false
    const told = new Set<() => void>()
    vi.stubGlobal('matchMedia', (q: string) => ({
      get matches() {
        return narrow && q === '(max-width: 1100px)'
      },
      addEventListener: (_: string, fn: () => void) => void told.add(fn),
      removeEventListener: (_: string, fn: () => void) => void told.delete(fn),
    }))
    await start('/')
    expect(order()).toEqual(['grid-search', 'bell'])
    await typed('plan')
    const was = field()
    was.focus()
    narrow = true
    await act(async () => {
      for (const fn of [...told]) fn()
      await tick()
    })
    // It is the same field, with what was typed in it and the keyboard
    expect([order(), field() === was, field().value, document.activeElement === was]).toEqual([['bell', 'grid-search'], true, 'plan', true])
  })

  test('Ctrl K opens the finder on a keyboard laid out for other letters than Latin ones, by the key where K is, and the browser does not take it', async () => {
    cookie = CODES.ownercode00000000001!
    await start('/')
    const press = async (key: string, code: string) => {
      const e = new KeyboardEvent('keydown', { key, code, ctrlKey: true, bubbles: true, cancelable: true })
      await act(async () => {
        document.dispatchEvent(e)
        await tick()
      })
      return e.defaultPrevented
    }
    // The key where T is, on a layout where it says T: not the finder's
    expect(await press('t', 'KeyK')).toBe(false)
    expect(host.querySelector('.finder-overlay')).toBeNull()
    // Russian: the key where K is says л
    expect(await press('л', 'KeyK')).toBe(true)
    expect(host.querySelector('.finder-overlay')).not.toBeNull()
  })

  test('an address with a slash at its end is the address without it, and one that is none of the site’s is said to be that', async () => {
    cookie = CODES.ownercode00000000001!
    await start('/settings/')
    await settle()
    expect(location.pathname).toBe('/settings')
    await act(async () => root.unmount())
    host.remove()
    await start('/nope')
    await settle()
    expect(host.querySelector('main.empty h1')?.textContent).toBe('No such page')
    expect(host.querySelector('.page-card')).toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>('main.empty button')!.click())
    expect(location.pathname).toBe('/')
  })

  test('the ⌘K button in the search opens the finder', async () => {
    cookie = CODES.ownercode00000000001!
    await start('/')
    await act(async () => host.querySelector<HTMLButtonElement>('.grid-kbd')!.click())
    expect(host.querySelector('.finder-overlay')).not.toBeNull()
  })

  test('a page that is shown has the window to itself, with no bar of the site’s', async () => {
    cookie = CODES.ownercode00000000001!
    watched['artifacts:get'] = PAGES[0]
    await start('/p/plan')
    expect(host.querySelector('header.bar.grid-header')).toBeNull()
    expect(host.querySelector('.hm-side')).toBeNull()
    expect(host.querySelector('.shell')!.getAttribute('data-view')).toBe('page')
    // Over the page on paper alone, where only a sheet of it fits
    expect(host.querySelector('.page-container > .paper-note')!.textContent).toContain('Only what fits on one sheet is printed from here.')
  })

  test('a card is noted as seen while its page is open, and the white dot it had is gone when the grid is back', async () => {
    cookie = CODES.ownercode00000000001!
    watched['artifacts:get'] = PAGES[0]
    // This browser has kept what was opened since before both pages last changed
    localStorage.setItem('it.grid.seen', JSON.stringify({ since: 1, at: {} }))
    await start('/')
    const dotted = () =>
      [...host.querySelectorAll('.page-card')].filter((c) => c.querySelector('.card-unseen')).map((c) => c.querySelector('.card-title')!.textContent)
    expect(dotted().sort()).toEqual(['Evening chess', 'Kitchen plan'])
    const { navigate } = await import('./lib')
    await act(async () => {
      navigate('/p/plan')
      await tick()
    })
    await act(async () => {
      navigate('/')
      await tick()
    })
    expect(dotted()).toEqual(['Evening chess'])
    // And the keys are on the card that was open
    expect(document.activeElement?.closest('.page-card')?.querySelector('.card-title')?.textContent).toBe('Kitchen plan')
  })

  test('and what its agent did with the page open is seen too: the card says nothing of it the moment the grid is back', async () => {
    cookie = CODES.ownercode00000000001!
    watched['artifacts:get'] = PAGES[0]
    localStorage.setItem('it.grid.seen', JSON.stringify({ since: 1, at: {} }))
    await start('/')
    const { navigate } = await import('./lib')
    await act(async () => {
      navigate('/p/plan')
      await tick()
    })
    // It says a line above the page while the person reads it
    const said = Date.now()
    watched['artifacts:list'] = PAGES.map((p) => (p.slug === 'plan' ? { ...p, saidAt: said } : p))
    await settle()
    expect((JSON.parse(localStorage.getItem('it.grid.seen')!) as { at: Record<string, number> }).at['p:plan']).toBeLessThan(said)
    await act(async () => {
      navigate('/')
      await tick()
    })
    const plan = [...host.querySelectorAll('.page-card')].find((c) => c.querySelector('.card-title')!.textContent === 'Kitchen plan')!
    expect([plan.querySelector('.card-unseen'), plan.querySelector('a')!.getAttribute('aria-label')!.includes('Finished')]).toEqual([null, false])
  })

  /** Another tab of this browser erases everything while this one has a page open, and the browser is then what `then` makes it. */
  const erasedOverAnOpenPage = async (then: () => void) => {
    cookie = CODES.ownercode00000000001!
    watched['artifacts:get'] = PAGES[0]
    await start('/p/plan')
    expect(localStorage.getItem('it.grid.seen')).toContain('p:plan')
    for (const name of Object.keys(localStorage)) if (name.startsWith('it.')) localStorage.removeItem(name)
    then()
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'it.letgo', newValue: 'user-1' }))
      await tick()
    })
    await settle()
  }

  test('a tab with a page open closes it as everything is erased, and writes nothing of the page back', async () => {
    await erasedOverAnOpenPage(() => {
      cookie = null
    })
    expect(host.textContent).toContain('Pair this browser')
    expect(Object.keys(localStorage).filter((name) => name.startsWith('it.') && name !== 'it.cookies')).toEqual([])
  })

  test('nor does it write it among what is another person’s, where the browser was paired for them by the time the page closes', async () => {
    await erasedOverAnOpenPage(() => {
      cookie = { session: 'session-9', role: 'owner', user: 'user-2' }
      localStorage.setItem('it.person', 'user-2')
      watched['artifacts:list'] = []
      watched['artifacts:get'] = null
    })
    const session = await import('./session')
    expect(session.current()).toMatchObject({ paired: true, user: 'user-2' })
    expect(localStorage.getItem('it.grid.seen') ?? '').not.toContain('p:plan')
  })

  test('a page started here on which the person stayed on Pages takes them nowhere when its agent brings it up, any other workspace’s is gone to, and a page a workspace does not show is shown as itself', async () => {
    cookie = CODES.ownercode00000000001!
    watched['artifacts:list'] = [
      { ...PAGES[0]!, slug: 'board', title: 'A scoreboard', workspace: 'wstayedaaaaaaaaaaaa', face: true },
      { ...PAGES[1]!, slug: 'notes', title: 'Release notes', workspace: 'wotheraaaaaaaaaaaaa', face: true },
      { ...PAGES[1]!, id: 'page-3', slug: 'notes-draft', title: 'Release notes, a draft', workspace: 'wotheraaaaaaaaaaaaa' },
    ]
    await start('/')
    const { noteStayed } = await import('./composer-data')
    noteStayed('wstayedaaaaaaaaaaaa')
    const react = await import('react')
    const { App } = await import('./app')
    const shows = async (slug: string, at: number) => {
      watched['displays:mine'] = { ...DISPLAY, showing: { slug, at } }
      await act(async () => {
        root.render(react.createElement(App))
        await tick()
      })
    }
    await shows('board', 5)
    expect(location.pathname).toBe('/')
    expect(host.querySelector('main.grid-view')).not.toBeNull()
    await shows('notes', 6)
    expect(location.pathname).toBe('/w/wotheraaaaaaaaaaaaa')
    // Another of a workspace's pages, which it does not show, is shown as itself
    await shows('notes-draft', 7)
    expect(location.pathname).toBe('/p/notes-draft')
    // A page that came to be the one a workspace shows while it was in front at its own address
    // stays where it is when its agent brings it up: what is typed in it is not lost to a workspace opened afresh
    const { navigate } = await import('./lib')
    await act(async () => {
      navigate('/p/notes-draft')
      await tick()
    })
    const list = watched['artifacts:list'] as Record<string, unknown>[]
    watched['artifacts:list'] = list.map((p) => (p.slug === 'notes-draft' ? { ...p, face: true } : p.slug === 'notes' ? { ...p, face: undefined } : p))
    const steps = history.length
    await shows('notes-draft', 8)
    expect([location.pathname, history.length]).toEqual(['/p/notes-draft', steps])
  })

  describe('a workspace that is open', () => {
    const KEY = 'wboardaaaaaaaaaaaaa'
    const open = (over: Record<string, unknown> = {}) => ({
      ...workspace(KEY, 'A scoreboard', { face: { slug: 'board', title: 'The board', version: 1 }, ...over }),
      mode: null,
      waitsOn: null,
      milestones: { asked: 1, claimed: 1, began: 1, bound: 1, heard: 1, ended: null },
      bound: true,
      conversation: null,
      machineSeenAt: Date.now(),
      machineGone: false,
      messages: [],
      turn: null,
      run: null,
      startedOn: null,
      stoppedAt: null,
    })
    const FACE = { ...PAGES[0]!, id: 'page-9', slug: 'board', title: 'The board', workspace: KEY, face: true }
    const again = async () => {
      const react = await import('react')
      const { App } = await import('./app')
      await act(async () => {
        root.render(react.createElement(App))
        await tick()
      })
    }
    beforeEach(() => {
      cookie = CODES.ownercode00000000001!
      watched['workspaces:list'] = [workspace(KEY, 'A scoreboard', { face: { slug: 'board', title: 'The board', version: 1 } })]
      watched['artifacts:list'] = [...PAGES, FACE]
      watched['artifacts:get'] = FACE
      watched['workspaces:get'] = open()
    })

    test.each([
      ['it', 'workspaces:get'],
      ['it, asked for without its conversation,', 'workspaces:standing'],
      ['its conversation', 'workspaces:messages'],
      ['its page', 'artifacts:get'],
    ])('stays as it is, with its page in it, while the backend fails to say how %s stands, and says that it may be out of date', async (_what, name) => {
      const { messages, ...rest } = open()
      watched['workspaces:standing'] = { ...rest, newest: null }
      watched['workspaces:messages'] = messages
      // The whole is asked for where the two are not named
      const takes = ['workspaces.start', ...(name === 'workspaces:get' ? [] : ['workspaces.messages'])]
      answers['displays:register'] = () => ({ ...DISPLAY, takes })
      answers['displays:heartbeat'] = () => ({ now: Date.now(), takes })
      await start(`/w/${KEY}`)
      await settle()
      const mounts = host.querySelector('.mounts')!
      const said = () => host.querySelector('.page-nav-said')!.textContent
      expect([mounts !== null, said()]).toEqual([true, ''])
      const answered = watched[name]
      watched[name] = () => {
        throw new Error('[CONVEX Q] Function execution timed out (maximum duration: 1s)')
      }
      vi.useFakeTimers()
      try {
        const react = await import('react')
        const { App } = await import('./app')
        await act(async () => root.render(react.createElement(App)))
        expect([mounts.isConnected, host.textContent?.includes('That did not work')]).toEqual([true, false])
        for (let n = 0; n < 6; n++) await act(async () => void (await vi.advanceTimersByTimeAsync(5000)))
        expect([mounts.isConnected, said()]).toEqual([true, 'May be out of date'])
        watched[name] = answered
        for (let n = 0; n < 7; n++) await act(async () => void (await vi.advanceTimersByTimeAsync(5000)))
        expect([mounts.isConnected, said()]).toEqual([true, ''])
      } finally {
        vi.useRealTimers()
      }
    })

    describe('gone to by its card', () => {
      const takes = ['workspaces.start', 'mounts.openPage']
      const page = { ...FACE, face: undefined, machineSeenAt: Date.now(), said: null }
      /** The pages a showing was asked for, in the order they were asked for. */
      const shown = () => asked.filter((a) => a.what === 'mounts:openPage').map((a) => a.args.artifactId)
      const frame = () => host.querySelector<HTMLIFrameElement>('.mount iframe')?.src.split('/').at(-1)
      const pressed = async () => {
        await start('/')
        asked.length = 0
        // As on a slow line: nothing has come of the workspace, nor of its page, for a while after the press
        for (const name of ['workspaces:get', 'artifacts:get']) watched[name] = undefined
        await act(async () => {
          host.querySelector<HTMLAnchorElement>(`.card-preview[href="/w/${KEY}"]`)!.click()
          await tick()
        })
        expect(location.pathname).toBe(`/w/${KEY}`)
      }
      beforeEach(() => {
        answers['displays:register'] = () => ({ ...DISPLAY, takes })
        answers['displays:heartbeat'] = () => ({ now: Date.now(), takes })
        let n = 0
        answers['mounts:openPage'] = ({ artifactId }: { artifactId: string }) => ({ mountId: `mount-${++n}`, version: 1, ticket: `${artifactId}-${n}` })
        watched['artifacts:list'] = [...PAGES, FACE]
      })

      test('has its page asked for with it, before either has said anything, and shows what was asked for then', async () => {
        await pressed()
        expect([shown(), keptAsked.filter((name) => name === 'artifacts:get')]).toEqual([['page-9'], ['artifacts:get']])
        expect(frame()).toBeUndefined()
        watched['workspaces:get'] = open()
        watched['artifacts:get'] = page
        await again()
        await settle()
        expect([shown(), frame()]).toEqual([['page-9'], 'page-9-1'])
      })

      test('shows the page it has come to show since, asked for as ever, and never the one that was asked for with it', async () => {
        await pressed()
        watched['workspaces:get'] = open({ face: { slug: 'next', title: 'The next board', version: 1 } })
        watched['artifacts:get'] = { ...page, id: 'page-10', slug: 'next' }
        await again()
        await settle()
        expect([shown(), frame()]).toEqual([['page-9', 'page-10'], 'page-10-2'])
      })

      test('asks for its page anew where what was asked for with it is older than its ticket may be', async () => {
        let now = 1000
        vi.spyOn(performance, 'now').mockImplementation(() => now)
        await pressed()
        now += 31_000
        watched['workspaces:get'] = open()
        watched['artifacts:get'] = page
        await again()
        await settle()
        expect([shown(), frame()]).toEqual([['page-9', 'page-9'], 'page-9-2'])
      })

      test.each([
        ['fails', () => Promise.reject(new Error('[CONVEX A(mounts:openPage)] Connection lost while action was in flight'))],
        [
          'is refused',
          async () => Promise.reject(new (await import('convex/values')).ConvexError({ code: 'conflict', message: 'No ticket is available for that.' })),
        ],
      ])('has its page asked for as ever where what was asked for with it %s', async (_, fails) => {
        const give = answers['mounts:openPage']!
        let first = true
        answers['mounts:openPage'] = (args) => {
          if (!first) return give(args)
          first = false
          return fails()
        }
        await pressed()
        watched['workspaces:get'] = open()
        watched['artifacts:get'] = page
        await again()
        await vi.waitFor(() => expect(frame()).toBe('page-9-1'), 5000)
        expect(host.querySelector('.mount-note[role="alert"]')).toBeNull()
      })

      test('has nothing asked for with it where it shows no page yet, as far as the list says, and none by its link', async () => {
        watched['artifacts:list'] = PAGES
        await pressed()
        expect(shown()).toEqual([])
        watched['workspaces:get'] = open()
        watched['artifacts:get'] = page
        await again()
        await settle()
        expect([shown(), frame()]).toEqual([['page-9'], 'page-9-1'])
        await act(async () => root.unmount())
        host.remove()
        asked.length = 0
        watched['workspaces:get'] = undefined
        await start(`/w/${KEY}`)
        expect(shown()).toEqual([])
      })
    })

    test('is told of a chat that cannot hear its own page, as that page is, and of no other’s', async () => {
      const takes = ['workspaces.start', 'artifacts.notLoaded']
      answers['displays:register'] = () => ({ ...DISPLAY, takes })
      answers['displays:heartbeat'] = () => ({ now: Date.now(), takes })
      const deaf = (slug: string) => [{ harness: 'claude-code', slugs: [slug], title: 'Kitchen plan', seenAt: Date.now() }]
      const notice = () => host.querySelector('[data-reload]')?.textContent ?? null
      watched['artifacts:notLoaded'] = deaf('kitchen')
      await start(`/w/${KEY}`)
      expect(host.querySelector('.ws')).not.toBeNull()
      expect(notice()).toBeNull()
      watched['artifacts:notLoaded'] = deaf('board')
      await again()
      expect(notice()).toContain('cannot hear this page yet')
      // One with no page yet has none for a chat to hear, as the list says too, which is there once the page has been shown
      watched['artifacts:list'] = PAGES
      await act(async () => (await import('./quietly')).listsToo())
      await again()
      expect(notice()).toBeNull()
    })

    test('says that it is archived for as long as it is, with the way to bring it back', async () => {
      await start(`/w/${KEY}`)
      const said = () => host.querySelector('.page-view > .notice')
      expect(said()).toBeNull()
      watched['workspaces:get'] = open({ archivedAt: Date.now() })
      await again()
      expect(said()!.querySelector('span')!.textContent).toBe('This page is archived.')
      asked.length = 0
      said()!.querySelector('button')!.focus()
      await act(async () => {
        said()!.querySelector('button')!.click()
        await tick()
      })
      expect(asked.filter((a) => a.what === 'workspaces:unarchive').map((a) => a.args.key)).toEqual([KEY])
      // Brought back, it goes with its button, and the keyboard goes to the workspace's name
      watched['workspaces:get'] = open()
      await again()
      expect([said(), document.activeElement?.className]).toEqual([null, 'ws-title-btn'])
    })

    test('is drawn in the one box from before It has said what it is, which its seat is laid in, whatever comes to stand over it', async () => {
      watched['workspaces:get'] = undefined
      await start(`/w/${KEY}`)
      const box = host.querySelector('.ws')
      expect(box).not.toBeNull()
      watched['workspaces:get'] = open()
      await again()
      expect(host.querySelector('.ws')).toBe(box)
      watched['workspaces:get'] = open({ archivedAt: Date.now() })
      await again()
      expect(host.querySelector('.ws')).toBe(box)
    })

    const toast = () => host.querySelector('.toast-text')?.textContent ?? null
    test('says nothing where the page it showed is another conversation’s now, and still there', async () => {
      await start(`/w/${KEY}`)
      watched['workspaces:get'] = open({ face: null })
      answers['artifacts:get'] = () => FACE
      await again()
      await settle()
      expect(asked.filter((a) => a.what === 'artifacts:get').map((a) => a.args)).toEqual([{ slug: 'board' }])
      expect(toast()).toBeNull()
    })

    test('is noted as seen where it is archived too, and in no list, and one that is not this person’s is not', async () => {
      watched['workspaces:list'] = []
      watched['workspaces:get'] = open({ archivedAt: Date.now() })
      await start(`/w/${KEY}`)
      expect(localStorage.getItem('it.grid.seen')).toContain(`w:${KEY}`)
      const { ConvexError } = await import('convex/values')
      watched['workspaces:get'] = () => {
        throw new ConvexError({ code: 'not_found', message: 'No such workspace.' })
      }
      const { navigate } = await import('./lib')
      await act(async () => {
        navigate('/')
        await tick()
      })
      localStorage.removeItem('it.grid.seen')
      await act(async () => {
        navigate('/w/wnoneofhersaaaaaaaa')
        await tick()
      })
      await settle()
      expect(localStorage.getItem('it.grid.seen') ?? '').not.toContain('wnoneofhers')
    })

    test('says that the page it shows was deleted, and stays where it is', async () => {
      await start(`/w/${KEY}`)
      const { ConvexError } = await import('convex/values')
      answers['artifacts:get'] = () => {
        throw new ConvexError({ code: 'not_found', message: 'There is no page board.' })
      }
      watched['workspaces:get'] = open({ face: null })
      await again()
      await settle()
      // By the name the person has seen, which is the workspace's
      expect(toast()).toBe('The page of “A scoreboard” was deleted.')
      expect(location.pathname).toBe(`/w/${KEY}`)
    })

    test('says so where another page of its conversation takes the place of the one that was deleted, and nothing where its agent only opened another', async () => {
      const { ConvexError } = await import('convex/values')
      const SECOND = { ...FACE, id: 'page-10', slug: 'scores', title: 'The scores' }
      const second = open({ face: { slug: 'scores', title: 'The scores', version: 1 } })
      const gone = new Set<string>()
      answers['artifacts:get'] = ({ slug }) => {
        if (gone.has(slug)) throw new ConvexError({ code: 'not_found', message: `There is no page ${slug}.` })
        return slug === 'board' ? FACE : SECOND
      }
      await start(`/w/${KEY}`)
      watched['workspaces:get'] = second
      watched['artifacts:get'] = SECOND
      await again()
      await settle()
      expect(toast()).toBeNull()
      gone.add('scores')
      watched['workspaces:get'] = open()
      watched['artifacts:get'] = FACE
      await again()
      await settle()
      expect(toast()).toBe('The page of “A scoreboard” was deleted.')
    })

    /** The field of dots before the page is sized by one, which the stand-in browser has none of. */
    const sized = () =>
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      )

    test('gives the keyboard to the box of the conversation where its page is deleted while the person types in its open seat, which is open no more', async () => {
      sized()
      await start(`/w/${KEY}`)
      await vi.waitFor(() => expect(host.querySelector('.ws-seat:not([data-settling])')).not.toBeNull(), 4000)
      await press('Open the conversation')
      expect(document.activeElement).toBe(host.querySelector('.ws-seat--open textarea'))
      watched['workspaces:get'] = open({ face: null })
      await again()
      await settle()
      expect(document.activeElement).toBe(host.querySelector('.ws-dock textarea'))
      // Its next page comes up with the seat at rest, but for a person who is typing as it does
      ;(document.activeElement as HTMLElement).blur()
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduced-motion') }))
      watched['workspaces:get'] = open()
      await again()
      await vi.waitFor(() => expect(host.querySelector('.ws')!.getAttribute('data-phase')).toBe('page'), 9000)
      expect(host.querySelector('.ws-seat')).not.toBeNull()
      expect(host.querySelector('.ws-seat--open')).toBeNull()
    }, 15_000)

    test('keeps the keyboard in a box where the seat its page placed gives way to a call with a small page, or goes with the page, in the middle of a word', async () => {
      sized()
      vi.doMock('./seat', async (original) => {
        const real = await original<typeof import('./seat')>()
        return { ...real, useSeat: (holder: never) => ({ ...real.useSeat(holder), placed: true, style: {}, still: true }) }
      })
      try {
        await start(`/w/${KEY}`)
        const typing = async (into: string, text: string) => {
          const box = host.querySelector<HTMLTextAreaElement>(into)!
          box.focus()
          await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text)
            box.dispatchEvent(new Event('input', { bubbles: true }))
          })
        }
        /** The box that has the keyboard, and what is in it. */
        const at = (box: string) => {
          const on = document.activeElement as HTMLTextAreaElement
          return [on === host.querySelector(`${box} textarea`), on.value]
        }
        const call = { id: 'c1', sentence: 'Move the files?', at: Date.now(), framed: true }
        await typing('.ws-seat--placed textarea', 'And the ')
        watched['workspaces:get'] = open({ call })
        await again()
        expect(at('.ws-seat--open')).toEqual([true, 'And the '])
        // Closed by the person, it stays closed; and a placed box that did not have the keyboard opens nothing
        await vi.waitFor(() => expect(host.querySelector('.ws-seat:not([data-settling])')).not.toBeNull(), 4000)
        await press('Close')
        expect(host.querySelector('.ws-seat--open')).toBeNull()
        watched['workspaces:get'] = open()
        await again()
        ;(document.activeElement as HTMLElement).blur()
        watched['workspaces:get'] = open({ call })
        await again()
        expect(host.querySelector('.ws-seat--open')).toBeNull()
        watched['workspaces:get'] = open()
        await again()
        await typing('.ws-seat--placed textarea', 'And the fi')
        watched['workspaces:get'] = open({ face: null })
        await again()
        await settle()
        expect(at('.ws-dock')).toEqual([true, 'And the fi'])
      } finally {
        vi.doUnmock('./seat')
      }
    }, 15_000)

    test('that waits for the others its machine starts at once leads to them, on Pages with those at work chosen', async () => {
      sized()
      const facts = { ...open().facts, start: 'pending', bound: false, ahead: 3 }
      watched['workspaces:get'] = {
        ...open({ face: null, facts }),
        bound: false,
        milestones: { asked: Date.now(), claimed: null, began: null, bound: null, heard: null, ended: null },
      }
      await start(`/w/${KEY}`)
      await press('Show them')
      expect(location.pathname).toBe('/')
      expect(host.querySelector('.grid-chip[aria-pressed="true"]')?.textContent).toContain('Working')
    })

    test('on a paired screen, gives the command that looks into a failed start for the system its machine runs, which the screen is told of with the workspace', async () => {
      sized()
      cookie = CODES.screencode0000000002!
      const failed = { ...open().facts, bound: false, heard: false, ended: { at: Date.now(), outcome: 'failed', failure: 'exited' } }
      watched['workspaces:get'] = {
        ...open({ face: null, facts: failed, harness: 'codex', status: 'failed', failure: 'exited', folderPath: 'C:\\trips' }),
        machine: { id: 'm1', name: 'studio', system: 'win32' },
        bound: false,
      }
      await start(`/w/${KEY}`)
      expect(host.querySelector('.ws-copy')!.textContent).toBe('>pushd "C:\\trips"\ncodex Copy')
    })

    test('names the home folder of the machine’s person in that command to the person alone, and on a paired screen writes ~ for it', async () => {
      sized()
      const failed = { ...open().facts, bound: false, heard: false, ended: { at: Date.now(), outcome: 'failed', failure: 'exited' } }
      const workspace = {
        ...open({ face: null, facts: failed, harness: 'codex', status: 'failed', failure: 'exited', folderPath: '/home/sam/My trips' }),
        machine: { id: 'm1', name: 'studio', system: 'linux' },
        bound: false,
      }
      watched['workspaces:get'] = workspace
      cookie = CODES.screencode0000000002!
      await start(`/w/${KEY}`)
      expect(host.querySelector('.ws-copy')!.textContent).toBe("$cd ~/'My trips' && codex Copy")
      expect(host.innerHTML).not.toContain('/home/sam')
      await act(async () => root.unmount())
      cookie = CODES.ownercode00000000001!
      await start(`/w/${KEY}`)
      expect(host.querySelector('.ws-copy')!.textContent).toBe("$cd '/home/sam/My trips' && codex Copy")
    })

    test('stopped before its agent began, is started again by typing to it, with what is typed added, and by Try again', async () => {
      sized()
      const studio = {
        ...{ id: 'm1', name: 'studio', lastSeenAt: Date.now(), connectorVersion: '0.2.0', runsIt: true, wanted: ['codex'], starts: ['codex'], folders: [] },
        harnesses: [{ id: 'codex', version: '0.167.0', addon: 'connected' }],
      }
      watched['machines:list'] = [studio]
      watched['workspaces:prompt'] = { prompt: 'Book the hotel', files: [] }
      const facts = { ...open().facts, startStopped: true, bound: false }
      watched['workspaces:get'] = { ...open({ face: null, facts, harness: 'codex' }), bound: false, stoppedAt: Date.now() }
      answers['workspaces:start'] = () => ({ key: 'wagainaaaaaaaaaaaaaa' })
      const takes = ['workspaces.start', 'workspaces.prompt']
      answers['displays:register'] = () => ({ ...DISPLAY, takes })
      answers['displays:heartbeat'] = () => ({ now: Date.now(), takes })
      await start(`/w/${KEY}`)
      expect(host.querySelector('.ws-dock-note')!.textContent).toBe('Typing here starts it again, with what you type added.')
      expect([...host.querySelectorAll('.ws-fail-a button')].map((b) => b.textContent)).toEqual(['Try again'])
      const box = host.querySelector<HTMLTextAreaElement>('.ws-dock textarea')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'By the sea')
        box.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => {
        box.form!.requestSubmit()
        await tick()
      })
      expect(asked.filter((a) => a.what === 'workspaces:start').map((a) => a.args.prompt)).toEqual(['Book the hotel\n\nBy the sea'])
      expect(asked.some((a) => a.what === 'workspaces:message')).toBe(false)
    })

    test('on a phone, brings out what its agent said while the person was away as its page is opened, and calls it read only once it was in view', async () => {
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width'), addEventListener() {}, removeEventListener() {} }))
      watched['workspaces:get'] = open({ said: { text: 'The board is up', at: Date.now() - 1000 } })
      await start(`/w/${KEY}`)
      expect(host.querySelector('.ws-rest-sentence')?.textContent).toBe('The board is up')
      expect(sessionStorage.getItem(`it.said.${KEY}`)).toBeNull()
      await vi.waitFor(() => expect(host.querySelector('.ws-seat:not([data-settling])')).not.toBeNull(), 4000)
      // Its name may be out of view there behind what the bar says, and is changed from More too
      await press('More')
      // And what stands beside its name elsewhere, which that bar has no room for, is at the menu's head
      expect(host.querySelector('.ws-menu-about')!.textContent).toBe([...host.querySelectorAll('.page-nav-meta-part')].map((p) => p.textContent).join(' · '))
      await press('Rename')
      expect(document.activeElement).toBe(host.querySelector('.ws-rename'))
      await act(async () => host.querySelector<HTMLButtonElement>('.ws-rest-b')!.click())
      expect(sessionStorage.getItem(`it.said.${KEY}`)).not.toBeNull()
    })

    test('goes on saying that a Stop waits for It after the person left and came back, and asks no second', async () => {
      const facts = { ...open().facts, run: { since: Date.now(), stopping: false } }
      watched['workspaces:get'] = { ...open({ facts }), run: { since: 5, stopping: false, identity: 'run-5' }, turn: { since: 7, endedAt: null } }
      let stopped = (_: unknown) => {}
      answers['workspaces:stop'] = () => new Promise((r) => (stopped = r))
      const pressStop = () =>
        act(async () => {
          document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '.', ctrlKey: true, bubbles: true, cancelable: true }))
          await tick()
        })
      await start(`/w/${KEY}`)
      await pressStop()
      const { navigate } = await import('./lib')
      for (const to of ['/', `/w/${KEY}`])
        await act(async () => {
          navigate(to)
          await tick()
        })
      await pressStop()
      expect(asked.filter((a) => a.what === 'workspaces:stop')).toHaveLength(1)
      await vi.waitFor(() => expect(host.querySelector('.ws')!.textContent).toContain('Sending the stop. Keep this tab open'), 4000)
      // Answered, it can be asked again
      await act(async () => {
        stopped({ stopping: false })
        await tick()
      })
      await pressStop()
      expect(asked.filter((a) => a.what === 'workspaces:stop')).toHaveLength(2)
    })

    test('has Stop say which run and which turn it was pressed for, to a backend that takes that, and nothing more to an older one', async () => {
      const facts = { ...open().facts, run: { since: Date.now(), stopping: false } }
      watched['workspaces:get'] = { ...open({ facts }), run: { since: 5, stopping: false, identity: 'run-5' }, turn: { since: 7, endedAt: null } }
      answers['workspaces:stop'] = () => ({ stopping: false })
      const pressStop = () =>
        act(async () => {
          document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '.', ctrlKey: true, bubbles: true, cancelable: true }))
          await tick()
        })
      await start(`/w/${KEY}`)
      const { learnTakes } = await import('./lib')
      const { TAKES } = await import('@it/protocol')
      asked.length = 0
      await pressStop()
      await act(async () => learnTakes([TAKES.workspaces, TAKES.stopPressed]))
      await pressStop()
      // Its turn over by then, that is no turn it could be for
      watched['workspaces:get'] = { ...open({ facts }), turn: { since: 7, endedAt: 9 } }
      await again()
      await pressStop()
      const said = asked.filter((a) => a.what === 'workspaces:stop').map(({ args: { key: _, expectedSession: __, ...what } }) => what)
      // And when it was pressed, by which what is typed after it is told from what it stops
      const when = { madeAt: expect.any(Number), madeWithin: expect.any(Number) }
      expect(said).toEqual([{}, { expectedRun: 'run-5', expectedTurn: 7, ...when }, { expectedRun: null, expectedTurn: null, ...when }])
      expect(toast()).toBe('Nothing was running to stop.')
    })
  })

  // The backend answers a tab only once all it asks is worked out again, so that a page would hear
  // that It has a press only after the list of every page
  describe('while what was pressed on a page is on its way, the lists of pages and workspaces', () => {
    // Over a page the list of pages alone, which a press there changes, and over a workspace both
    const LISTS = ['artifacts:list', 'workspaces:list']
    const KEY = 'wmadesinceaaaaaaaaa'
    const asks = () => LISTS.map((name) => !unasked.has(name))
    const cards = () => [...host.querySelectorAll('.page-card')].map((c) => c.textContent).join()
    const again = async () => {
      const react = await import('react')
      const { App } = await import('./app')
      await act(async () => {
        root.render(react.createElement(App))
        await tick()
      })
    }
    const go = async (path: string) => {
      const { navigate } = await import('./lib')
      await act(async () => {
        navigate(path)
        await tick()
      })
    }
    /** What an agent made since: a workspace, and the page it shows. */
    const since = () => {
      watched['workspaces:list'] = [workspace(KEY, 'Made since')]
      watched['artifacts:list'] = [...PAGES, { ...PAGES[0]!, id: 'page-8', slug: 'since', title: 'Made since', workspace: KEY, face: true }]
    }
    let taken: (said: { actionId: string }) => void
    let n = 0
    /** What was pressed in a test, and what ends it: a press that waits behind another goes by itself half a minute later, while another test looks. */
    const pressed: Promise<unknown>[] = []
    const ends: (() => void)[] = []
    afterEach(async () => {
      for (const what of ['actions:submit', 'actions:message', 'notifications:answer']) answers[what] = () => ({ actionId: 'action-1' })
      for (const end of ends.splice(0)) end()
      await act(async () => void (await Promise.allSettled(pressed.splice(0))))
    })
    /** A press on the page, which It takes when the test says so, or a message to its agent. */
    const press = async (kind: 'click' | 'message' | 'answer' = 'click') => {
      const { answerNotification, message, submit } = await import('./outbox')
      const client = { ...(await import('convex/react')).useConvex() } as never
      const id = `clicked-${++n}`
      const envelope = { v: 1, clientActionId: id, name: 'pick', payload: '{}', contentVersion: 1, attended: true } as const
      let sent: Promise<unknown> = Promise.resolve()
      await act(async () => {
        sent =
          kind === 'answer'
            ? answerNotification(client, 'note-1', 'yes')
            : kind === 'message'
              ? message(client, 'user-1', 'page-1', id, 'Hello')
              : submit(client, 'user-1', 'page-1', envelope, () => true)
        sent.catch(() => {})
        pressed.push(sent)
        await tick(5)
      })
      return { sent }
    }
    beforeEach(async () => {
      cookie = CODES.ownercode00000000001!
      watched['artifacts:get'] = { ...PAGES[0]!, machineSeenAt: Date.now(), said: null }
      const held = () =>
        new Promise((resolve) => {
          taken = resolve as typeof taken
          ends.push(() => resolve({ actionId: 'action-1' }))
        })
      Object.assign(answers, { 'actions:submit': held, 'actions:message': held, 'notifications:answer': held })
      await start('/')
      await go('/p/plan')
      expect(asks()).toEqual([true, true])
    })

    test.each(['click', 'message'] as const)('are not asked for, and are again as It has it (%s)', async (kind) => {
      const { sent } = await press(kind)
      expect(asks()).toEqual([false, true])
      // Meanwhile each has its last answer
      expect(cards()).toContain('Kitchen plan')
      await act(async () => {
        taken({ actionId: 'action-1' })
        await sent
        await tick()
      })
      expect(asks()).toEqual([true, true])
    })

    describe('by the clock', () => {
      beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }))
      afterEach(() => void vi.useRealTimers())
      const sets = async () => {
        const { listsWait } = await import('./quietly')
        let told = () => {}
        await act(async () => {
          told = listsWait()
        })
        return () => act(async () => told())
      }
      const pass = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))

      test('are asked for again after five seconds where It never says that it has the press, however late it does then', async () => {
        const told = await sets()
        await pass(4900)
        expect(asks()).toEqual([false, true])
        await pass(200)
        expect(asks()).toEqual([true, true])
        await told()
        await pass(5000)
        expect(asks()).toEqual([true, true])
      })

      test('stay set aside over two quick presses until It has both, whichever it has first', async () => {
        const first = await sets()
        await pass(100)
        const second = await sets()
        await second()
        await pass(1500)
        expect(asks()).toEqual([false, true])
        await first()
        expect(asks()).toEqual([true, true])
      })

      test('are asked for within five seconds of the first press where one sets out before It has the last, as in a drag, and set aside again only once they have come', async () => {
        const came = watched['artifacts:list']
        let last = await sets()
        for (let i = 0; i < 20; i++) {
          await pass(120)
          const next = await sets()
          await pass(120)
          await last()
          last = next
          expect(asks()).toEqual([false, true])
        }
        watched['artifacts:list'] = undefined
        await pass(300)
        expect(asks()).toEqual([true, true])
        for (let i = 0; i < 5; i++) {
          const next = await sets()
          await last()
          last = next
          await pass(200)
          expect(asks()).toEqual([true, true])
        }
        await last()
        watched['artifacts:list'] = [...(came as object[])]
        await redrawn()
        await sets()
        expect(asks()).toEqual([false, true])
      })

      /** Drawn anew, with no wait by the clock. */
      const redrawn = async () => {
        const react = await import('react')
        const { App } = await import('./app')
        await act(async () => root.render(react.createElement(App)))
      }
    })

    test('are asked for again at once as another view is opened, and are as they were until they have come', async () => {
      await press()
      const list = watched['artifacts:list'] as object[]
      watched['artifacts:list'] = undefined
      await go('/')
      expect(asks()).toEqual([true, true])
      expect(cards()).toContain('Kitchen plan')
      // Pressed again before they came, they are not set aside once more: they would never come to one who presses on
      await press()
      expect(asks()).toEqual([true, true])
      watched['artifacts:list'] = [...list, { ...PAGES[0]!, id: 'page-7', slug: 'fresh', title: 'Fresh bread' }]
      await again()
      expect(cards()).toContain('Fresh bread')
      await go('/p/plan')
      await press()
      expect(asks()).toEqual([false, true])
    })

    test('are waited for where an agent brings a page up, which is shown as the workspace’s that was made since', async () => {
      await press()
      since()
      watched['displays:mine'] = { ...DISPLAY, showing: { slug: 'since', at: 5 } }
      await again()
      await settle()
      expect(location.pathname).toBe(`/w/${KEY}`)
    })

    test('are waited for where an agent brings up another page of the workspace that is open, which stays as it is', async () => {
      watched['workspaces:list'] = [workspace(KEY, 'Made since')]
      watched['artifacts:list'] = [...PAGES, { ...PAGES[0]!, id: 'page-8', slug: 'since', title: 'Made since', workspace: KEY, face: true }]
      await go('/')
      await go(`/w/${KEY}`)
      await press()
      expect(asks()).toEqual([false, false])
      const steps = history.length
      const pushed = vi.spyOn(history, 'pushState')
      // It shows another of its pages now, made this moment
      watched['artifacts:list'] = [...PAGES, { ...PAGES[0]!, id: 'page-9', slug: 'next', title: 'Made since', workspace: KEY, face: true }]
      watched['displays:mine'] = { ...DISPLAY, showing: { slug: 'next', at: 6 } }
      await again()
      await settle()
      expect([location.pathname, history.length, pushed.mock.calls.length]).toEqual([`/w/${KEY}`, steps, 0])
    })

    test('go on being asked for where they have not come yet, as over a page opened by its address', async () => {
      const { useKept, listsWait } = await import('./quietly')
      const { api } = await import('./lib')
      const { createElement } = await import('react')
      const { createRoot } = await import('react-dom/client')
      const other = createRoot(document.createElement('div'))
      const asked = vi.fn(() => undefined)
      watched['artifacts:list'] = asked
      const List = () => createElement('p', null, String(useKept(api.artifacts.list, { of: 'another' } as never, true)))
      try {
        await act(async () => other.render(createElement(List)))
        await act(async () => void listsWait())
        asked.mockClear()
        await act(async () => other.render(createElement(List)))
        expect(asked).toHaveBeenCalled()
      } finally {
        await act(async () => other.unmount())
      }
    })

    test('are waited for at the address of a page they do not have, and not at one that they have', async () => {
      await press()
      const list = watched['artifacts:list']
      since()
      const now = watched['artifacts:list']
      watched['artifacts:list'] = undefined
      await go('/p/chess')
      expect(host.querySelector('.page-view[aria-busy="true"]')).toBeNull()
      expect(location.pathname).toBe('/p/chess')
      await go('/p/since')
      expect(host.querySelector('.page-view[aria-busy="true"]')).not.toBeNull()
      watched['artifacts:list'] = now
      await again()
      await settle()
      expect([list === now, location.pathname]).toEqual([false, `/w/${KEY}`])
    })

    test('go on being asked for on Pages, where one with a file is kept only after the person has gone there: a card they delete goes at once', async () => {
      await go('/')
      expect(asks()).toEqual([true, true])
      const { sent } = await press('message')
      expect(asks()).toEqual([true, true])
      watched['artifacts:list'] = (watched['artifacts:list'] as { slug: string }[]).filter((p) => p.slug !== 'plan')
      await again()
      expect(cards()).toContain('Evening chess')
      expect(cards()).not.toContain('Kitchen plan')
      await act(async () => {
        taken({ actionId: 'action-1' })
        await sent
      })
    })

    test('keep no page from coming up that an agent brings up, where they fail to be answered after they were set aside', async () => {
      await press()
      watched['artifacts:list'] = () => {
        throw new Error('Server Error')
      }
      watched['displays:mine'] = { ...DISPLAY, showing: { slug: 'chess', at: 7 } }
      await again()
      await settle()
      expect(location.pathname).toBe('/p/chess')
    })

    test('are set aside with all that is told of every page by itself, and are asked for again with it', async () => {
      const { TAKES } = await import('@it/protocol')
      const { learnTakes } = await import('./lib')
      const said = { 'artifacts:list': watched['artifacts:list'], 'artifacts:atWork': {}, 'artifacts:spoken': {} }
      const parts = Object.entries(said).map(([name, is]) => {
        const answer = vi.fn(() => is)
        watched[name] = answer
        return answer
      })
      /** Which of them the site asks for as it draws itself now. The list is asked for in one of two ways, and not in the other. */
      const asked = async () => {
        for (const part of parts) part.mockClear()
        await again()
        return parts.map((part) => part.mock.calls.length > 0)
      }
      await act(async () => learnTakes([TAKES.workspaces, TAKES.lately]))
      expect(await asked()).toEqual([true, true, true])
      const { sent } = await press()
      expect(await asked()).toEqual([false, false, false])
      expect(cards()).toContain('Kitchen plan')
      await act(async () => {
        taken({ actionId: 'action-1' })
        await sent
        await tick()
      })
      expect(await asked()).toEqual([true, true, true])
    })

    test('go on being asked for where the answer is to a notification, which may be on Pages', async () => {
      await press('answer')
      expect(asks()).toEqual([true, true])
    })
  })

  // The site's worker asks the tab, over a port of its own, whether it is there to go to the
  // notification's address (public/sw.js), and tells it to where it is the one. The tab then goes
  // there by itself, or loads the site anew there
  describe('a notification that is tapped while the site is open here', () => {
    const KEY = 'wotheraaaaaaaaaaaaa'
    let worker: EventTarget
    /** Where this tab had itself loaded anew. */
    let loaded: string[]
    const redrawn = async () => {
      const react = await import('react')
      const { App } = await import('./app')
      await act(async () => {
        root.render(react.createElement(App))
        await tick()
      })
    }
    const opened = async (at: string) => {
      await start(at)
      const { loads } = await import('./lib')
      loaded = []
      vi.spyOn(loads, 'at').mockImplementation((to) => void loaded.push(to))
    }
    /** Asks this tab as the worker does. Gives what it said, and what tells it to go. */
    const asks = (to: string, until = Date.now() + 300) => {
      const said: unknown[] = []
      const port = { onmessage: null as ((e: { data: unknown }) => void) | null, postMessage: (word: unknown) => said.push(word) }
      worker.dispatchEvent(Object.assign(new Event('message'), { data: { type: 'it:go', to, until }, ports: [port] }))
      return { said, go: () => port.onmessage?.({ data: 'go' }) }
    }
    /** A tap for an address, with this tab the one that is told to go. Gives what the tab said, once it has had as long as `for_` to say it. */
    const tap = async (to: string, for_ = 60) => {
      const { said, go } = asks(to)
      await act(async () => {
        go()
        await tick(for_)
      })
      return said
    }
    const shown = () => asked.filter((a) => a.what.startsWith('mounts:') && a.args.artifactId === 'page-1').map((a) => a.what)
    beforeEach(() => {
      cookie = CODES.ownercode00000000001!
      worker = Object.assign(new EventTarget(), { getRegistration: async () => undefined })
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker })
      watched['artifacts:get'] = { ...PAGES[0]!, machineSeenAt: Date.now(), said: null }
    })
    afterEach(() => {
      Reflect.deleteProperty(navigator, 'serviceWorker')
    })

    test('says that it is there, does nothing until it is told to go, and then goes to the page once It has answered, having asked for it meanwhile', async () => {
      const takes = ['workspaces.start', 'mounts.openPage']
      answers['displays:register'] = () => ({ ...DISPLAY, takes })
      answers['displays:heartbeat'] = () => ({ now: Date.now(), takes })
      answers['mounts:openPage'] = () => ({ mountId: 'mount-1', version: 1, ticket: 'ticket-1' })
      await opened('/')
      let answer = () => {}
      answers['displays:heartbeat'] = () => new Promise((r) => (answer = () => r({ now: Date.now(), takes })))
      asked.length = 0
      const { said, go } = asks(`${location.origin}/p/plan`)
      await settle()
      expect([said, shown(), asked.some((a) => a.what === 'displays:heartbeat'), location.pathname]).toEqual([['here'], [], false, '/'])
      await act(async () => {
        go()
        await tick()
      })
      expect([said, shown(), location.pathname]).toEqual([['here', 'going'], ['mounts:openPage'], '/'])
      const steps = history.length
      answers['displays:heartbeat'] = () => ({ now: Date.now(), takes })
      await act(async () => {
        answer()
        await tick()
      })
      expect([said, location.pathname, history.length]).toEqual([['here', 'going', 'gone'], '/p/plan', steps + 1])
      expect(host.querySelector<HTMLIFrameElement>('.mount iframe')!.src).toMatch(/\/open\/ticket-1$/)
      // Asked for once, as from its card
      expect(shown()).toEqual(['mounts:openPage'])
      // One for the page that is open is there already, and makes no step of its own
      expect([await tap(`${location.origin}/p/plan`), location.pathname, history.length]).toEqual([['here', 'going', 'gone'], '/p/plan', steps + 1])
      // And one about no page goes to Pages
      expect([await tap('/'), location.pathname, loaded]).toEqual([['here', 'going', 'gone'], '/', []])
    })

    test('is loaded anew there where It does not answer in time, however late it does then, as over a line that has gone, and where it is in trouble', async () => {
      await opened('/')
      let answer = () => {}
      answers['displays:heartbeat'] = () => new Promise((r) => (answer = () => r({ now: Date.now() })))
      expect([await tap('/p/plan', 1300), loaded]).toEqual([['here', 'going', 'gone'], ['/p/plan']])
      await act(async () => {
        answer()
        await tick()
      })
      expect(location.pathname).toBe('/')
      answers['displays:heartbeat'] = () => Promise.reject(new Error('Server Error'))
      expect([await tap('/p/plan'), location.pathname, loaded]).toEqual([['here', 'going', 'gone'], '/', ['/p/plan', '/p/plan']])
    })

    test.each([
      ['answers after that', 200],
      ['never does', 1300],
    ])('takes nobody from where they have gone meanwhile, where It %s', async (_, for_) => {
      await opened('/')
      answers['displays:heartbeat'] = () => new Promise((r) => void (for_ < 1200 && setTimeout(r, 100, { now: Date.now() })))
      const { navigate } = await import('./lib')
      const { said, go } = asks('/p/plan')
      await act(async () => {
        go()
        await tick()
        navigate('/p/chess')
        await tick(for_)
      })
      expect([said, location.pathname, loaded]).toEqual([['here', 'going', 'gone'], '/p/chess', []])
    })

    test('also while something the person did is still on its way, for which it would else wait on a line that has gone: that is kept in the browser', async () => {
      await opened('/')
      const { holdPending } = await import('./pending')
      const done = holdPending('user-1')
      answers['displays:heartbeat'] = () => new Promise(() => {})
      expect([await tap('/p/plan', 1300), location.pathname, loaded]).toEqual([['here', 'going', 'gone'], '/', ['/p/plan']])
      done()
    })

    test.each<[string, () => unknown]>([
      ['has no connection', () => vi.spyOn(client, 'connectionState').mockReturnValue({ isWebSocketConnected: false })],
      [
        'is locked to a page',
        () => {
          watched['displays:mine'] = { ...DISPLAY, lockedTo: { id: 'page-2', slug: 'chess', title: 'Evening chess' }, lockEnded: false }
        },
      ],
      [
        'has the site of an earlier It',
        () => {
          service = { functions: 'current', version: '999.0.0' }
        },
      ],
      ['has the finder open', () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))],
    ])('is loaded anew there at once where this tab %s, and nothing is asked', async (why, is) => {
      if (why.includes('earlier It')) is()
      await opened('/')
      if (!why.includes('earlier It'))
        await act(async () => {
          is()
          await tick()
        })
      await redrawn()
      const at = location.pathname
      asked.length = 0
      expect([await tap('/p/plan'), location.pathname, loaded]).toEqual([['here', 'going', 'gone'], at, ['/p/plan']])
      expect(asked.filter((a) => a.what === 'displays:heartbeat')).toEqual([])
    })

    test('for the page that is open and could not be shown, loads it anew, as the person expects of a tap', async () => {
      watched['artifacts:get'] = () => {
        throw new Error('Server Error')
      }
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'], shouldAdvanceTime: true })
      try {
        await opened('/p/plan')
        await act(async () => void vi.advanceTimersByTime(6000))
        await redrawn()
      } finally {
        vi.useRealTimers()
      }
      expect(host.querySelector('main[role="alert"]')?.textContent).toContain('That did not work')
      expect([await tap('/p/plan'), loaded]).toEqual([['here', 'going', 'gone'], ['/p/plan']])
    })

    test('says nothing where it is signed out, hears of the tap too late, as one that was asleep does as it wakes, or is asked for no page of the site', async () => {
      await opened('/')
      expect(asks('/p/plan', Date.now() - 1).said).toEqual([])
      for (const to of ['https://evil.example/p/plan', '/p/plan?second', '/p/plan#x', '/settings', '/p/a/b', '//evil.example/p/plan', 'http://'])
        expect([to, asks(to).said]).toEqual([to, []])
      await act(async () => root.unmount())
      host.remove()
      cookie = null
      await opened('/')
      expect(asks('/p/plan').said).toEqual([])
    })

    test('stays at the page it was tapped for, though an agent brought another up here while nobody was looking', async () => {
      const view = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      await opened('/p/chess')
      await settle()
      watched['displays:mine'] = { ...DISPLAY, showing: { slug: 'chess', at: 7 } }
      await redrawn()
      // In front as soon as it is told to go, which is before it has gone
      const { said, go } = asks('/p/plan')
      await act(async () => {
        go()
        view.mockReturnValue('visible')
        document.dispatchEvent(new Event('visibilitychange'))
        await tick()
      })
      await redrawn()
      expect([said, location.pathname]).toEqual([['here', 'going', 'gone'], '/p/plan'])
    })

    test('and what an agent brings up after it is shown, also where the tab was in sight all along', async () => {
      await opened('/')
      expect([await tap('/p/plan'), location.pathname]).toEqual([['here', 'going', 'gone'], '/p/plan'])
      watched['displays:mine'] = { ...DISPLAY, showing: { slug: 'chess', at: Date.now() } }
      await redrawn()
      await settle()
      expect(location.pathname).toBe('/p/chess')
    })

    test('a workspace’s is gone to in the same way, and two tapped one after the other end at the second', async () => {
      watched['artifacts:list'] = [...PAGES, { ...PAGES[1]!, id: 'page-9', slug: 'notes', title: 'Release notes', workspace: KEY, face: true }]
      await opened('/p/plan')
      const [first, second] = [asks(`/w/${KEY}`), asks('/p/chess')]
      await act(async () => {
        first.go()
        second.go()
        await tick()
      })
      expect([first.said, second.said, location.pathname]).toEqual([['here', 'going', 'gone'], ['here', 'going', 'gone'], '/p/chess'])
      expect([await tap(`/w/${KEY}`), location.pathname, loaded]).toEqual([['here', 'going', 'gone'], `/w/${KEY}`, []])
    })

    test('offers what was typed in the page that is left, to be copied', async () => {
      vi.doMock('./mount', async (real) => ({
        ...(await real<typeof import('./mount')>()),
        takeTyped: (_user: string, page: string) => (page === 'page-2' ? 'Olives, and the good bread' : ''),
      }))
      try {
        watched['artifacts:get'] = { ...PAGES[1]!, machineSeenAt: Date.now(), said: null }
        await opened('/p/chess')
        expect(await tap('/p/plan')).toEqual(['here', 'going', 'gone'])
        expect(document.querySelector('.toast-own-act')!.textContent).toBe('Copy what you typed')
      } finally {
        vi.doUnmock('./mount')
      }
    })
  })

  // On a slow line the list of every page a person has is most of what there is to carry, and all of
  // it came before the page they opened
  describe('a tab opened by the link of a page', () => {
    const KEY = 'wotheraaaaaaaaaaaaa'
    const FACE = { ...PAGES[1]!, slug: 'notes', title: 'Release notes', workspace: KEY, face: true }
    /** What the page says itself, as the backend answers for it: which workspace its conversation is, and whether that shows it. */
    const said = (over: object) => ({ ...PAGES[1]!, id: 'page-2', slug: 'notes', title: 'Release notes', machineSeenAt: Date.now(), said: null, ...over })
    const LISTS = ['artifacts:list', 'workspaces:list']
    /** Which of the lists are asked for now. Each is one the site can do without, or it would not be asked of the stand-in at all. */
    const asks = () => LISTS.map((name) => !unasked.has(name))
    const busy = () => host.querySelector('.page-view[aria-busy="true"]') !== null
    const again = async () => {
      const react = await import('react')
      const { App } = await import('./app')
      await act(async () => {
        root.render(react.createElement(App))
        await tick()
      })
    }
    const pass = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))
    beforeEach(() => {
      cookie = CODES.ownercode00000000001!
      // Not known yet, as on a slow line
      watched['artifacts:list'] = undefined
      watched['workspaces:list'] = undefined
    })

    test('shows it as soon as the page has said what it is, with no list of pages there and none asked for until the page has been given', async () => {
      let give = () => {}
      watched['artifacts:get'] = said({ workspace: KEY, shownBy: null })
      answers['mounts:openPage'] = () => new Promise((r) => (give = () => r({ mountId: 'mount-1', version: 1, ticket: 'ticket-1' })))
      answers['displays:register'] = () => ({ ...DISPLAY, takes: ['workspaces.start', 'mounts.openPage'] })
      await start('/p/notes')
      expect([location.pathname, busy(), host.querySelector('.page-nav h1')!.textContent]).toEqual(['/p/notes', false, 'Release notes'])
      expect(asks()).toEqual([false, false])
      // Its card is noted as seen all the same, for whoever closes the tab again before the list has come
      expect(localStorage.getItem('it.grid.seen')).toContain('p:notes')
      await act(async () => {
        give()
        await tick()
      })
      expect(host.querySelector<HTMLIFrameElement>('.mount iframe')!.src).toMatch(/\/open\/ticket-1$/)
      expect(asks()).toEqual([true, true])
      // The list says the same of it when it comes, and nothing moves
      watched['artifacts:list'] = [{ ...FACE, face: undefined }]
      await again()
      expect([location.pathname, busy()]).toEqual(['/p/notes', false])
    })

    test('asks for them where the page could not be shown', async () => {
      watched['artifacts:get'] = said({ workspace: KEY, shownBy: null })
      const { ConvexError } = await import('convex/values')
      answers['mounts:openPage'] = () => Promise.reject(new ConvexError({ code: 'rate_limited', message: 'Too many.' }))
      answers['displays:register'] = () => ({ ...DISPLAY, takes: ['workspaces.start', 'mounts.openPage'] })
      await start('/p/notes')
      expect([host.querySelector('.mount-note[role="alert"]') !== null, ...asks()]).toEqual([true, true, true])
    })

    test('asks for what is at the address together with this display, and draws nothing of it before the display is known', async () => {
      watched['displays:mine'] = undefined
      watched['artifacts:get'] = said({ workspace: KEY, shownBy: null })
      answers['displays:register'] = () => ({ ...DISPLAY, takes: ['workspaces.start', 'workspaces.messages'] })
      for (const [at, what] of [
        ['/p/notes', ['artifacts:get']],
        [`/w/${KEY}`, ['workspaces:standing', 'workspaces:messages']],
        ['/', []],
        ['/settings', []],
      ] as const) {
        await start(at)
        const early = keptAsked.filter((name) => name === 'artifacts:get' || name.startsWith('workspaces:'))
        expect([at, early, host.textContent]).toEqual([at, what, 'Connecting…'])
        await act(async () => root.unmount())
        host.remove()
        // And goes on being asked by nobody once the tab is gone
        expect(keptAsked).toEqual([])
      }
      await start('/')
    })

    test('goes to the workspace that shows it, in its place in the history, with nothing drawn of the page before that', async () => {
      const views: string[] = []
      const seen = new MutationObserver(() => host.querySelector('.page-nav h1') && views.push(location.pathname))
      watched['artifacts:get'] = said({ workspace: KEY, shownBy: { updatedAt: 1, archived: false } })
      const pushed = vi.spyOn(history, 'pushState')
      seen.observe(document.body, { subtree: true, childList: true })
      await start('/p/notes')
      seen.disconnect()
      expect([location.pathname, pushed.mock.calls.length, new Set(views)]).toEqual([`/w/${KEY}`, 0, new Set([`/w/${KEY}`])])
      expect(asks()).toEqual([false, false])
    })

    test('waits for the list where the page does not say it, as an earlier backend’s cannot, and asks for that at once', async () => {
      watched['artifacts:get'] = said({ workspace: KEY })
      await start('/p/notes')
      expect([location.pathname, busy(), asks()[0]]).toEqual(['/p/notes', true, true])
      watched['artifacts:list'] = [FACE]
      await again()
      expect(location.pathname).toBe(`/w/${KEY}`)
    })

    test('says that there is none as soon as It has said so, and asks for the lists then', async () => {
      const { ConvexError } = await import('convex/values')
      watched['artifacts:get'] = () => {
        throw new ConvexError({ code: 'not_found', message: 'No page is called that.' })
      }
      await start('/p/notes')
      expect(host.textContent).toContain('No such page')
      expect(asks()[0]).toBe(true)
    })

    test('has them asked for at once by an agent that brings up another page, by the finder, and by whoever goes to Pages', async () => {
      watched['artifacts:get'] = undefined
      for (const does of [
        () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true })),
        async () => (await import('./lib')).navigate('/'),
        () => {
          watched['displays:mine'] = { ...DISPLAY, showing: { slug: 'chess', at: 7 } }
        },
      ]) {
        await start('/p/notes')
        expect([busy(), asks()[0]]).toEqual([true, false])
        await act(async () => {
          await does()
          await tick()
        })
        await again()
        expect(asks()[0]).toBe(true)
        await act(async () => root.unmount())
        host.remove()
      }
      await start('/')
    })

    test('has the finder there to be typed in as soon as its key is pressed, before the lists are', async () => {
      watched['artifacts:get'] = said({ workspace: KEY, shownBy: null })
      await start('/p/notes')
      await act(async () => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))
        await tick()
      })
      expect(document.activeElement).toBe(document.querySelector('.finder-input'))
      expect(document.querySelector('.finder-empty')!.textContent).toBe('Your pages are on their way…')
      watched['workspaces:list'] = []
      watched['artifacts:list'] = PAGES
      await again()
      expect([...document.querySelectorAll('.finder-result-title')].map((t) => t.textContent)).toContain('Kitchen plan')
    })

    test('has them after five seconds where nothing comes of the page', async () => {
      watched['artifacts:get'] = undefined
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'], shouldAdvanceTime: true })
      try {
        await start('/p/notes')
        expect(asks()[0]).toBe(false)
        await pass(5000)
        expect(asks()[0]).toBe(true)
        // And goes by the list, as it always did
        watched['artifacts:list'] = [FACE]
        await again()
        expect(location.pathname).toBe(`/w/${KEY}`)
      } finally {
        vi.useRealTimers()
      }
    })

    test('makes the connection its page is loaded over while the page is asked for', async () => {
      await start('/p/notes')
      const { pages } = await import('./stills')
      expect([...document.head.querySelectorAll('link[rel="preconnect"]')].map((l) => l.getAttribute('href'))).toEqual([pages()])
    })

    test('a paired screen is shown it by its own address, and asks for its lists as it did', async () => {
      cookie = { session: 'session-2', role: 'screen' }
      watched['artifacts:get'] = said({ workspace: KEY, shownBy: { updatedAt: 1, archived: false } })
      await start('/p/notes')
      expect([location.pathname, busy(), asks()[0]]).toEqual(['/p/notes', false, true])
    })
  })

  describe('the page a workspace shows', () => {
    const LIST = [
      { ...PAGES[1]!, slug: 'notes', title: 'Release notes', workspace: 'wotheraaaaaaaaaaaaa', face: true },
      { ...PAGES[1]!, id: 'page-3', slug: 'notes-draft', title: 'Release notes, a draft', workspace: 'wotheraaaaaaaaaaaaa' },
    ]
    const drawn = async () => {
      const react = await import('react')
      const { App } = await import('./app')
      await act(async () => {
        root.render(react.createElement(App))
        await tick()
      })
    }
    const go = async (path: string) => {
      const { navigate } = await import('./lib')
      await act(async () => {
        navigate(path)
        await tick()
      })
    }

    test('opened at its own address in the owner’s browser, is the workspace at the workspace’s address, in its place in the history, and is never drawn as a page meanwhile', async () => {
      cookie = CODES.ownercode00000000001!
      watched['workspaces:list'] = [workspace('wotheraaaaaaaaaaaaa', 'Release notes')]
      // The link its agent gave, opened before the pages are known, by a page that does not say itself which workspace shows it
      watched['artifacts:list'] = undefined
      watched['artifacts:get'] = LIST[0]
      await start('/p/notes')
      const steps = history.length
      expect(location.pathname).toBe('/p/notes')
      expect(host.querySelector('.page-view[aria-busy="true"]')).not.toBeNull()
      expect(host.querySelector('.page-bar, .page-nav')).toBeNull()
      watched['artifacts:list'] = LIST
      await drawn()
      expect([location.pathname, history.length]).toEqual(['/w/wotheraaaaaaaaaaaaa', steps])
      // While the workspace itself is asked for, the bar is there with the way back and the name its card has
      expect(host.querySelector('.page-nav .back-btn')).not.toBeNull()
      expect(host.querySelector('.page-nav h1')!.textContent).toBe('Release notes')
      expect(host.querySelector('.page-view > .ws')).not.toBeNull()
      // Come to from within the site, with the pages known, it is gone to at once, with no step of its own
      await go('/')
      const before = history.length
      await go('/p/notes')
      expect([location.pathname, history.length]).toEqual(['/w/wotheraaaaaaaaaaaaa', before + 1])
    })

    test('is decided on as it is come to: a page the workspace has moved on from is itself, and one that comes to be shown by it while it is open stays, until it is next come to', async () => {
      cookie = CODES.ownercode00000000001!
      watched['artifacts:list'] = LIST
      watched['artifacts:get'] = { ...LIST[1]!, machineSeenAt: Date.now(), said: null, shownBy: null }
      await start('/p/notes-draft')
      expect(location.pathname).toBe('/p/notes-draft')
      expect(host.querySelector('.page-nav')).not.toBeNull()
      watched['artifacts:list'] = LIST.map((p) => ({ ...p, face: p.slug === 'notes-draft' ? true : undefined }))
      await drawn()
      expect(location.pathname).toBe('/p/notes-draft')
      await go('/')
      await go('/p/notes-draft')
      expect(location.pathname).toBe('/w/wotheraaaaaaaaaaaaa')
    })

    test('takes what was typed to its agent in the page’s bar there, and not sent, into the workspace’s box, which opens with it', async () => {
      cookie = CODES.ownercode00000000001!
      watched['artifacts:list'] = LIST
      watched['artifacts:get'] = {
        id: 'page-2',
        slug: 'notes',
        title: 'Release notes',
        version: 1,
        agent: 'codex',
        machine: 'here',
        machineSeenAt: Date.now(),
        said: null,
      }
      watched['workspaces:get'] = {
        ...workspace('wotheraaaaaaaaaaaaa', 'Release notes', { face: { slug: 'notes', title: 'Release notes', version: 1 } }),
        mode: null,
        waitsOn: null,
        messages: [],
        milestones: { asked: Date.now(), claimed: Date.now(), began: Date.now(), bound: Date.now(), heard: Date.now(), ended: null },
        bound: true,
        conversation: null,
        startedOn: null,
        stoppedAt: null,
      }
      await start('/')
      const { changeDraft, draftOf } = await import('./attach')
      // With what could not be sent from either, which is beside the workspace's box
      changeDraft('wotheraaaaaaaaaaaaa', () => ({ text: '', files: [], failed: { text: 'Typed in the seat', files: [] } }))
      changeDraft('page user-1 page-2', () => ({ text: 'No fish, please', files: [], failed: { text: 'Typed above the page', files: [] } }))
      await go('/p/notes')
      await settle()
      expect(location.pathname).toBe('/w/wotheraaaaaaaaaaaaa')
      expect(host.querySelector<HTMLTextAreaElement>('.ws-seat--open textarea')?.value).toBe('No fish, please')
      expect(draftOf('page user-1 page-2').text).toBe('')
      expect(host.querySelector('.ws-box-failed span')?.textContent).toBe('Not sent: “Typed in the seat\nTyped above the page”')
    })

    /** A workspace whose agent has made its page, or has yet to, as It says it. */
    const opened = (more: Record<string, unknown> = {}) => ({
      ...workspace('wotheraaaaaaaaaaaaa', 'Release notes', more),
      mode: null,
      waitsOn: null,
      messages: [],
      milestones: { asked: Date.now(), claimed: Date.now(), began: Date.now(), bound: Date.now(), heard: Date.now(), ended: null },
      bound: true,
      conversation: null,
      startedOn: null,
      stoppedAt: null,
    })
    const NOTES = { id: 'page-2', slug: 'notes', title: 'Release notes', version: 1, agent: 'codex', machine: 'here', machineSeenAt: Date.now(), said: null }
    /** What the bar over what is open offers, by the names of its buttons. */
    const offered = () =>
      [...host.querySelectorAll('.page-nav button, .page-nav a')]
        .map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim())
        .filter((name) => name !== '')

    test('has the bar a page has over it, before its agent has made the page and after, with More at its end', async () => {
      cookie = CODES.ownercode00000000001!
      watched['artifacts:list'] = LIST
      watched['workspaces:get'] = opened()
      // The field of dots before the page is sized by one, which the stand-in browser has none of
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe() {}
          disconnect() {}
        },
      )
      await start('/')
      await go('/w/wotheraaaaaaaaaaaaa')
      await settle()
      expect(host.querySelector('.page-nav h1')!.textContent).toBe('Release notes')
      for (const name of ['Back to your pages', 'Notifications', 'Copy link', 'More']) expect(offered()).toContain(name)
      watched['workspaces:get'] = opened({ face: { slug: 'notes', title: 'Release notes', version: 1 } })
      watched['artifacts:get'] = NOTES
      await go('/')
      await go('/w/wotheraaaaaaaaaaaaa')
      await settle()
      for (const name of ['Back to your pages', 'Notifications', 'Copy link', 'More']) expect(offered()).toContain(name)
      // What the bar has, the seat has not as well
      expect(host.querySelector('.ws-seat')).not.toBeNull()
      expect(host.querySelector('.ws-seat a, .ws-seat .notif-btn, .ws-seat [aria-label="More"]')).toBeNull()
    })

    test('stays at the Escape that answers It’s question in the bar, which is Not now, as a page does', async () => {
      cookie = CODES.ownercode00000000001!
      watched['artifacts:list'] = LIST
      watched['artifacts:get'] = NOTES
      watched['workspaces:get'] = opened({ face: { slug: 'notes', title: 'Release notes', version: 1 } })
      await start('/')
      await go('/w/wotheraaaaaaaaaaaaa')
      await settle()
      const { askPerson } = await import('./media')
      const asked = askPerson({ page: NOTES.id, title: 'Release notes', agent: null, machine: null, kinds: ['camera'] })
      const pressEscape = () =>
        act(async () => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
      await pressEscape()
      expect(await asked.answer).toBe(false)
      expect(location.pathname).toBe('/w/wotheraaaaaaaaaaaaa')
      await pressEscape()
      expect(location.pathname).toBe('/')
    })

    test('takes neither the slash nor F while something open over it has the keyboard, and takes both again once that is closed', async () => {
      cookie = CODES.ownercode00000000001!
      watched['artifacts:list'] = LIST
      watched['artifacts:get'] = NOTES
      watched['workspaces:get'] = opened({ face: { slug: 'notes', title: 'Release notes', version: 1 } })
      // A browser that can go fullscreen, and what it is asked for
      let whole = 0
      Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true })
      document.documentElement.requestFullscreen = async () => void whole++
      const keyed = async (key: string) => {
        await act(async () => {
          document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
          await tick()
        })
      }
      try {
        await start('/')
        await go('/w/wotheraaaaaaaaaaaaa')
        await settle()
        await vi.waitFor(() => expect(host.querySelector('.ws-seat:not([data-settling])')).not.toBeNull(), 4000)
        await act(async () => host.querySelector<HTMLButtonElement>('.page-nav .notif-btn')!.click())
        const tray = host.querySelector('.notif-panel')
        await keyed('/')
        await keyed('f')
        expect([host.querySelector('.ws-seat--open'), whole, document.activeElement === tray]).toEqual([null, 0, true])
        await keyed('Escape')
        expect(host.querySelector('.notif-panel')).toBeNull()
        // Nor under More
        await act(async () => host.querySelector<HTMLButtonElement>('.page-nav [aria-label="More"]')!.click())
        await keyed('/')
        await keyed('f')
        expect([host.querySelector('.ws-menu') !== null, host.querySelector('.ws-seat--open'), whole]).toEqual([true, null, 0])
        await keyed('Escape')
        await keyed('f')
        await keyed('/')
        expect([host.querySelector('.ws-seat--open') !== null, whole]).toEqual([true, 1])
      } finally {
        Reflect.deleteProperty(document, 'fullscreenEnabled')
        Reflect.deleteProperty(document.documentElement, 'requestFullscreen')
      }
    })

    test('is left with one Escape, as a page is, and with two where its seat is open', async () => {
      cookie = CODES.ownercode00000000001!
      watched['artifacts:list'] = LIST
      watched['artifacts:get'] = NOTES
      watched['workspaces:get'] = opened({ face: { slug: 'notes', title: 'Release notes', version: 1 } })
      const pressEscape = async () => {
        await act(async () => {
          const on = document.activeElement ?? document.body
          on.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
          await tick()
        })
      }
      await start('/')
      await go('/w/wotheraaaaaaaaaaaaa')
      await settle()
      // A press is taken once the seat that has just been drawn has settled
      await vi.waitFor(() => expect(host.querySelector('.ws-seat:not([data-settling])')).not.toBeNull(), 4000)
      await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Open the conversation"]')!.click())
      expect(host.querySelector('.ws-seat--open')).not.toBeNull()
      // One that puts away a word of an input method is that method's, as most browsers say it and as Safari does
      const box = host.querySelector<HTMLTextAreaElement>('.ws-seat--open textarea')!
      box.focus()
      for (const own of [{ isComposing: true }, { keyCode: 229 }])
        await act(async () => void box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...own })))
      expect([host.querySelector('.ws-seat--open') !== null, document.activeElement === box]).toEqual([true, true])
      await pressEscape()
      expect(host.querySelector('.ws-seat--open')).toBeNull()
      expect(location.pathname).toBe('/w/wotheraaaaaaaaaaaaa')
      // At once, while the seat that closed still settles: Escape presses nothing in it
      await pressEscape()
      expect(location.pathname).toBe('/')
    })

    test('where a finger is used, Back closes its open seat and stays, and the next Back leaves it', async () => {
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(pointer: coarse)', addEventListener() {}, removeEventListener() {} }))
      cookie = CODES.ownercode00000000001!
      watched['artifacts:list'] = LIST
      watched['artifacts:get'] = NOTES
      watched['workspaces:get'] = opened({ face: { slug: 'notes', title: 'Release notes', version: 1 } })
      const back = () =>
        act(async () => {
          history.back()
          await new Promise((r) => setTimeout(r, 40))
        })
      await start('/')
      await go('/w/wotheraaaaaaaaaaaaa')
      await settle()
      await vi.waitFor(() => expect(host.querySelector('.ws-seat:not([data-settling])')).not.toBeNull(), 4000)
      await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Open the conversation"]')!.click())
      expect(host.querySelector('.ws-seat--open')).not.toBeNull()
      await back()
      expect([host.querySelector('.ws-seat--open'), location.pathname]).toEqual([null, '/w/wotheraaaaaaaaaaaaa'])
      await back()
      expect(location.pathname).toBe('/')
    })

    test('on a phone, the page under the seat’s sheet is out of reach of Tab and of a screen reader for as long as the sheet is open', async () => {
      cookie = CODES.ownercode00000000001!
      watched['artifacts:list'] = LIST
      watched['artifacts:get'] = NOTES
      watched['workspaces:get'] = opened({ face: { slug: 'notes', title: 'Release notes', version: 1 } })
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('760px'), addEventListener() {}, removeEventListener() {} }))
      await start('/')
      await go('/w/wotheraaaaaaaaaaaaa')
      await settle()
      const face = () => host.querySelector('.ws-face')!
      expect(face().hasAttribute('inert')).toBe(false)
      await vi.waitFor(() => expect(host.querySelector('.ws-seat:not([data-settling])')).not.toBeNull(), 4000)
      await act(async () => host.querySelector<HTMLButtonElement>('.ws-rest-b')!.click())
      expect(host.querySelector('.ws-ground')).not.toBeNull()
      expect(face().hasAttribute('inert')).toBe(true)
      await act(async () => host.querySelector<HTMLButtonElement>('.ws-ground')!.click())
      expect(face().hasAttribute('inert')).toBe(false)
    })

    const NOW_SHOWN = { face: { slug: 'notes', title: 'Release notes', version: 1 } }
    const bar = () => host.querySelector('.page-nav')!
    const age = () => [...bar().querySelectorAll('.page-nav-meta-part')].at(-1)!.textContent

    test('is opened from its card on a paired screen as the workspace, by its own name there and in the finder, as on the owner’s', async () => {
      cookie = CODES.screencode0000000002!
      watched['artifacts:list'] = LIST
      watched['artifacts:get'] = NOTES
      watched['workspaces:list'] = [workspace('wotheraaaaaaaaaaaaa', 'Notes for Friday', NOW_SHOWN)]
      watched['workspaces:get'] = opened({ title: 'Notes for Friday', ...NOW_SHOWN })
      await start('/')
      expect([...host.querySelectorAll('.cover')].map((c) => c.getAttribute('href')).sort()).toEqual(['/p/notes-draft', '/w/wotheraaaaaaaaaaaaa'])
      asked.length = 0
      await act(async () => host.querySelector<HTMLElement>('.cover[href="/w/wotheraaaaaaaaaaaaa"]')!.click())
      await settle()
      expect(location.pathname).toBe('/w/wotheraaaaaaaaaaaaa')
      expect(bar().querySelector('h1')!.textContent).toBe('Notes for Friday')
      expect(host.querySelector('.ws-seat')).not.toBeNull()
      await go('/')
      // Come back to, the keys are on its card
      await vi.waitFor(() => expect(document.activeElement?.getAttribute('href')).toBe('/w/wotheraaaaaaaaaaaaa'))
      await finderKeys()
      expect([...host.querySelectorAll('.finder-result-title')].map((t) => t.textContent).sort()).toEqual(['Notes for Friday', 'Release notes, a draft'])
    })

    test('has a call its agent made for the page answered on a paired screen too, and one it made for the workspace only shown there', async () => {
      cookie = CODES.screencode0000000002!
      const over = { id: 'call-over', sentence: 'Which week suits you?', at: Date.now(), framed: true }
      const own = { id: 'call-own', sentence: 'Is the plan right?', at: Date.now(), framed: true }
      const elsewhere = () => [host.querySelector('.ws .call-sentence')?.textContent, host.querySelector('.ws .call-elsewhere')?.textContent ?? null]
      watched['artifacts:list'] = LIST
      watched['artifacts:get'] = { ...NOTES, call: null }
      watched['workspaces:get'] = opened({ ...NOW_SHOWN, call: over })
      await start('/w/wotheraaaaaaaaaaaaa')
      expect(elsewhere()).toEqual(['Which week suits you?', 'This screen shows the question. A browser paired as yours answers it.'])
      // With both open the one that can be answered here is the one that is asked here
      watched['artifacts:get'] = { ...NOTES, call: own }
      await drawn()
      await settle()
      expect(elsewhere()).toEqual(['Is the plan right?', null])
    })

    test('is as new in the bar as on its card, where its agent made it again and said nothing', async () => {
      cookie = CODES.ownercode00000000001!
      const was = Date.now() - 23 * 60_000
      watched['artifacts:list'] = LIST
      watched['artifacts:get'] = { ...NOTES, updatedAt: Date.now() }
      watched['workspaces:get'] = opened({ ...NOW_SHOWN, updatedAt: was })
      await start('/w/wotheraaaaaaaaaaaaa')
      expect(age()).toBe('just now')
    })

    test('has the bar say that an answer to its agent went, in the words it has over a page, until the agent has something to say', async () => {
      cookie = CODES.ownercode00000000001!
      const at = Date.now() - 1000
      const answer = { id: 'm2', who: 'person', text: 'north', at, actionId: 'a2', fate: 'handed', answers: { call: 'c1', sentence: 'Which route?' } }
      const messages = [{ id: 'm1', who: 'person', text: 'Plan a trip', at: at - 60_000, actionId: 'a1', fate: 'handed' }]
      const status = () => bar().querySelector('.page-nav-said .status')?.textContent ?? null
      watched['artifacts:list'] = LIST
      watched['artifacts:get'] = { ...NOTES, answeredAt: at - 30_000 }
      watched['actions:forArtifact'] = []
      watched['workspaces:get'] = { ...opened(NOW_SHOWN), messages }
      await start('/w/wotheraaaaaaaaaaaaa')
      // What was asked at the start is not said to have gone
      expect(status()).toBeNull()
      watched['workspaces:get'] = { ...opened(NOW_SHOWN), messages: [...messages, answer] }
      await drawn()
      expect(status()).toMatch(/ has it$/)
      // The workspace says it aloud, and the bar not a second time
      expect(bar().querySelector('.page-nav-said .status')!.getAttribute('aria-hidden')).toBe('true')
      watched['workspaces:get'] = opened({
        ...NOW_SHOWN,
        messages: [...messages, answer, { id: 'm3', who: 'agent', text: 'North it is.', at: at + 500, actionId: null }],
      })
      await drawn()
      expect(status()).toBeNull()
    })

    test.each([
      ['a display locked to it', 'owner', true, true],
      ['a paired screen', 'screen', false, true],
      ['an older backend, which does not say which page a workspace shows', 'owner', false, false],
    ] as const)('is the page itself on %s', async (_, as, locked, faces) => {
      cookie = as === 'owner' ? CODES.ownercode00000000001! : CODES.screencode0000000002!
      watched['artifacts:list'] = faces ? LIST : LIST.map((p) => ({ ...p, face: undefined }))
      watched['artifacts:get'] = {
        ...LIST[0]!,
        face: undefined,
        machineSeenAt: Date.now(),
        said: null,
        ...(faces ? { shownBy: { updatedAt: 1, archived: false } } : {}),
      }
      if (locked) watched['displays:mine'] = { ...DISPLAY, lockedTo: { id: 'page-2', slug: 'notes', title: 'Release notes' }, lockEnded: false }
      await start('/p/notes')
      await drawn()
      expect(location.pathname).toBe('/p/notes')
      expect(host.querySelector('.page-nav')).not.toBeNull()
    })
  })

  test('the tray and the bar’s menu close as a page is gone to: they hold up no notice there, the finder’s key works, and they are not there on coming back', async () => {
    cookie = CODES.ownercode00000000001!
    watched['notifications:list'] = []
    watched['artifacts:get'] = PAGES[0]
    await start('/')
    const { navigate } = await import('./lib')
    const go = (path: string) =>
      act(async () => {
        navigate(path)
        await tick()
      })
    const waits = () => host.querySelector('.toast-stack')!.hasAttribute('data-waiting')
    for (const [button, opens] of [
      ['.grid-actions .notif-btn', '.notif-panel'],
      ['[aria-label="More"]', '.menu-list'],
    ]) {
      await act(async () => {
        host.querySelector<HTMLElement>(button!)!.click()
        await tick()
      })
      expect([opens, host.querySelector(opens!) !== null, waits()]).toEqual([opens, true, true])
      await go(`/p/${PAGES[0]!.slug}`)
      expect([opens, host.querySelector(opens!), waits()]).toEqual([opens, null, false])
      await finderKeys()
      expect([opens, host.querySelector('.finder-overlay') !== null]).toEqual([opens, true])
      await go('/')
      expect([opens, host.querySelector(opens!), host.querySelector('.finder-overlay'), waits()]).toEqual([opens, null, null, false])
    }
  })

  test('the finder, the tour and What’s new close as another view is gone to, by the browser’s own way back too', async () => {
    cookie = CODES.ownercode00000000001!
    await start('/')
    const { navigate } = await import('./lib')
    const open = () => document.querySelectorAll('.finder-overlay, .modal-overlay').length
    for (const opens of [
      finderKeys,
      () => press('Take the tour'),
      async () => {
        await press('More')
        await press('What’s new')
      },
    ]) {
      await act(async () => {
        navigate('/machines')
        await tick()
      })
      await opens()
      expect(open()).toBe(1)
      await act(async () => {
        history.replaceState(null, '', '/')
        window.dispatchEvent(new PopStateEvent('popstate'))
        await tick()
      })
      expect(open()).toBe(0)
    }
  })

  test('the finder takes the place of the bar’s menu, and once it is closed the keyboard is on More', async () => {
    cookie = CODES.ownercode00000000001!
    await start('/')
    await press('More')
    expect(host.querySelector('.menu-list')!.getAttribute('aria-label')).toBe('More')
    await finderKeys()
    expect([host.querySelector('.menu-list'), document.activeElement === host.querySelector('.finder-input')]).toEqual([null, true])
    await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect([host.querySelector('.finder-overlay'), document.activeElement === button('More')]).toEqual([null, true])
  })

  test('this display’s name in the bar opens chosen, and is left by Escape, by Cancel or by saving with the keyboard back on it, and with nothing left of a refusal', async () => {
    cookie = CODES.ownercode00000000001!
    watched['displays:mine'] = { ...DISPLAY, name: 'Desk', named: true }
    await start('/')
    const { ConvexError } = await import('convex/values')
    const field = () => host.querySelector<HTMLInputElement>('input[aria-label="Display name"]')
    const named = () => host.querySelector('.reminders > button')
    for (const leave of ['Escape', 'Cancel', 'Save']) {
      await press('Desk')
      const f = field()!
      expect([leave, document.activeElement === f, f.selectionStart, f.selectionEnd]).toEqual([leave, true, 0, 4])
      expect([leave, host.querySelector('.name-refused')]).toEqual([leave, null])
      if (leave === 'Cancel') {
        answers['displays:rename'] = () => {
          throw new ConvexError({ code: 'conflict', message: 'Another display has that name.' })
        }
        await press('Save')
        // Said aloud too, as the same is under Displays
        expect(host.querySelector('.name-refused[role="alert"]')!.textContent).toBe('Another display has that name.')
        delete answers['displays:rename']
      }
      // An input method's own Escape puts a word away, and not the field
      if (leave === 'Escape') await act(async () => void f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true })))
      expect([leave, field()]).toEqual([leave, f])
      if (leave === 'Escape') await act(async () => void f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      else await press(leave)
      expect([leave, field(), document.activeElement === named()]).toEqual([leave, null, true])
    }
  })

  test('a page asked onto a screen while its site was closed comes up when the site is next opened there, and one it took up before does not', async () => {
    cookie = CODES.screencode0000000002!
    watched['artifacts:list'] = [{ ...PAGES[0]!, slug: 'board', title: 'A scoreboard' }]
    // A tab of this browser took up what was asked at 5, and then the site was closed. At 8 a page was asked onto it
    localStorage.setItem('it.shownAt.user-1', '5')
    watched['displays:mine'] = { ...DISPLAY, showing: { slug: 'board', at: 8 } }
    await start('/')
    expect(location.pathname).toBe('/p/board')
    expect(localStorage.getItem('it.shownAt.user-1')).toBe('8')
    await act(async () => root.unmount())
    host.remove()
    // Opened again, there or in another tab, it has been taken up, and the screen opens where it was asked to
    await start('/')
    expect(location.pathname).toBe('/')
    await act(async () => root.unmount())
    host.remove()
    // A browser that took up nothing yet, as one paired a moment ago, takes what was asked before it as seen
    localStorage.removeItem('it.shownAt.user-1')
    await start('/')
    expect(location.pathname).toBe('/')
    expect(localStorage.getItem('it.shownAt.user-1')).toBe('8')
  })

  test('a browser with no room left to keep anything goes to the page an agent brings up, and goes to it once', async () => {
    cookie = CODES.screencode0000000002!
    watched['artifacts:list'] = [{ ...PAGES[0]!, slug: 'board', title: 'A scoreboard' }]
    await start('/')
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    const drawn = async () => {
      const react = await import('react')
      const { App } = await import('./app')
      await act(async () => {
        root.render(react.createElement(App))
        await tick()
      })
    }
    try {
      watched['displays:mine'] = { ...DISPLAY, showing: { slug: 'board', at: 8 } }
      await drawn()
      expect([location.pathname, host.textContent?.includes('Something went wrong')]).toEqual(['/p/board', false])
      const { navigate } = await import('./lib')
      await act(async () => navigate('/'))
      await drawn()
      expect(location.pathname).toBe('/')
    } finally {
      full.mockRestore()
    }
  })

  test('and takes nobody from a page they opened by its link: at any address but the first view it is seen, and one asked from then on is followed', async () => {
    cookie = CODES.screencode0000000002!
    watched['artifacts:list'] = [
      { ...PAGES[0]!, slug: 'board', title: 'A scoreboard' },
      { ...PAGES[1]!, slug: 'notes', title: 'Release notes' },
    ]
    for (const [at, goes] of [
      ['/p/notes', '/p/notes'],
      ['/settings', '/settings'],
      ['/pages', '/p/board'],
    ]) {
      localStorage.setItem('it.shownAt.user-1', '5')
      watched['displays:mine'] = { ...DISPLAY, showing: { slug: 'board', at: 8 } }
      await start(at)
      expect([at, location.pathname]).toEqual([at, goes])
      expect(localStorage.getItem('it.shownAt.user-1')).toBe('8')
      if (at === '/p/notes') {
        watched['displays:mine'] = { ...DISPLAY, showing: { slug: 'board', at: 9 } }
        const react = await import('react')
        const { App } = await import('./app')
        await act(async () => {
          root.render(react.createElement(App))
          await tick()
        })
        expect(location.pathname).toBe('/p/board')
      }
      await act(async () => root.unmount())
      host.remove()
    }
    await start('/')
  })

  /** Has an agent bring a page up on this display, as It tells the site of it. */
  const bringUp = async (slug: string, at: number) => {
    watched['displays:mine'] = { ...DISPLAY, showing: { slug, at } }
    const react = await import('react')
    const { App } = await import('./app')
    await act(async () => {
      root.render(react.createElement(App))
      await tick()
    })
  }

  test('a page brought up comes up in the tab in view, and one out of sight stays at what it has until it is looked at, or for good where another tab brought it up', async () => {
    cookie = CODES.ownercode00000000001!
    watched['artifacts:list'] = [{ ...PAGES[0]!, slug: 'board', title: 'A scoreboard' }]
    let seen: DocumentVisibilityState = 'visible'
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => seen })
    const look = (now: DocumentVisibilityState) =>
      act(async () => {
        seen = now
        document.dispatchEvent(new Event('visibilitychange'))
        await tick()
      })
    try {
      localStorage.setItem('it.shownAt.user-1', '5')
      await start('/settings')
      await look('hidden')
      await bringUp('board', 8)
      // Another tab of the browser, the one in view, brings it up
      localStorage.setItem('it.shownAt.user-1', '8')
      await look('visible')
      expect(location.pathname).toBe('/settings')
      // With none in view it waits, and is there for the first that is looked at
      await look('hidden')
      await bringUp('board', 9)
      expect([location.pathname, localStorage.getItem('it.shownAt.user-1')]).toEqual(['/settings', '8'])
      await look('visible')
      expect([location.pathname, localStorage.getItem('it.shownAt.user-1')]).toEqual(['/p/board', '9'])
    } finally {
      Reflect.deleteProperty(document, 'visibilityState')
    }
  })

  test('what the person had typed in a page is offered to be copied as another is brought up over it, and nothing is said where they had typed nothing', async () => {
    cookie = CODES.ownercode00000000001!
    localStorage.setItem('it.shownAt.user-1', '5')
    watched['artifacts:list'] = [
      { ...PAGES[0]!, slug: 'board', title: 'A scoreboard' },
      { ...PAGES[1]!, slug: 'notes', title: 'Release notes' },
    ]
    watched['artifacts:get'] = {
      id: 'page-2',
      slug: 'notes',
      title: 'Release notes',
      version: 1,
      agent: 'codex',
      machine: 'here',
      machineSeenAt: Date.now(),
      said: null,
    }
    let typed = ''
    vi.doMock('./mount', async (real) => ({ ...(await real<typeof import('./mount')>()), takeTyped: () => typed }))
    try {
      await start('/p/notes')
      await bringUp('board', 8)
      expect([location.pathname, host.querySelector('.toast-text')]).toEqual(['/p/board', null])
      typed = 'Two adults and a child'
      await bringUp('notes', 9)
      expect(host.querySelector('.toast-text')!.textContent).toBe('Another page was brought up here.')
      expect(host.querySelector('.toast-own-act')!.textContent).toBe('Copy what you typed')
    } finally {
      vi.doUnmock('./mount')
    }
  })

  test('what is typed on as an agent brings a page up opens no box to that page’s agent, and the slash does once the keyboard has rested', async () => {
    cookie = CODES.ownercode00000000001!
    localStorage.setItem('it.shownAt.user-1', '5')
    watched['artifacts:list'] = [{ ...PAGES[1]!, slug: 'notes', title: 'Release notes' }]
    watched['artifacts:get'] = {
      id: 'page-2',
      slug: 'notes',
      title: 'Release notes',
      version: 1,
      agent: 'codex',
      machine: 'here',
      machineSeenAt: Date.now(),
      said: null,
    }
    const key = (key: string) =>
      act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
        await tick()
      })
    await start('/')
    host.querySelector<HTMLInputElement>('input')!.focus()
    await key('d')
    await bringUp('notes', 8)
    expect(location.pathname).toBe('/p/notes')
    for (const letter of ['/', 'o', 'r', '/']) await key(letter)
    expect(host.querySelector('.page-talk-box')).toBeNull()
    await act(() => tick(1050))
    await key('/')
    expect(host.querySelector('.page-talk-box')).not.toBeNull()
  })

  test('a screen sent to Machines is told where Machines is shown, with the command as a command', async () => {
    cookie = CODES.screencode0000000002!
    await start('/machines')
    const notice = host.querySelector('.notice')!
    expect(notice.textContent).toContain('Machines is shown in a browser paired as yours: run it site where It runs to pair one.')
    expect(notice.querySelector('code')!.textContent).toBe('it site')
  })

  test('a screen has the same pages under the same names in its grid, its count and its finder, without the page an archived workspace shows', async () => {
    cookie = CODES.screencode0000000002!
    const face = { ...PAGES[0]!, title: 'Trip plan', face: true }
    watched['artifacts:list'] = [
      PAGES[1]!,
      { ...face, id: 'page-3', slug: 'plan-a', workspace: 'wportoaaaaaaaaaaaaaa' },
      { ...face, id: 'page-4', slug: 'plan-b', workspace: 'wmadridaaaaaaaaaaaaa' },
      { ...face, id: 'page-5', slug: 'plan-c', workspace: 'warchivedaaaaaaaaaaa' },
    ]
    watched['workspaces:list'] = [
      workspace('wportoaaaaaaaaaaaaaa', 'A weekend in Porto', { face: { slug: 'plan-a', title: 'Trip plan', version: 1 } }),
      workspace('wmadridaaaaaaaaaaaaa', 'Trains to Madrid', { face: { slug: 'plan-b', title: 'Trip plan', version: 1 } }),
      // One that has no page yet is there as it is on the owner's Pages, and opens as the workspace it is
      workspace('wcapitalaaaaaaaaaaaa', 'The capital of Portugal'),
    ]
    await start('/')
    const all = ['A weekend in Porto', 'Evening chess', 'The capital of Portugal', 'Trains to Madrid']
    expect(names().sort()).toEqual(all)
    expect(host.querySelector('.grid-meta-count')!.textContent).toBe('4 pages')
    expect([...host.querySelectorAll('.card-preview')].map((c) => c.getAttribute('href')).sort()).toEqual([
      '/p/chess',
      '/w/wcapitalaaaaaaaaaaaa',
      '/w/wmadridaaaaaaaaaaaaa',
      '/w/wportoaaaaaaaaaaaaaa',
    ])
    await finderKeys()
    expect(found().sort()).toEqual(all)
  })

  test('back from a page a screen’s keys are on the card it was opened from, and an arrow goes on from there, as on the owner’s Pages', async () => {
    cookie = CODES.screencode0000000002!
    watched['artifacts:list'] = [...PAGES, { ...PAGES[0]!, id: 'page-3', slug: 'plan-a', title: 'Trip plan', face: true, workspace: 'wportoaaaaaaaaaaaaaa' }]
    watched['workspaces:list'] = [
      workspace('wportoaaaaaaaaaaaaaa', 'A weekend in Porto', { face: { slug: 'plan-a', title: 'Trip plan', version: 1 } }),
      workspace('wcapitalaaaaaaaaaaaa', 'The capital of Portugal'),
    ]
    await start('/')
    const { navigate } = await import('./lib')
    const at = () => document.activeElement?.closest('.page-card')?.querySelector('.card-title')?.textContent
    // By a page's own address, by a workspace's, as a notification opens its page, and by that of one with no page yet
    for (const [to, title] of [
      ['/p/chess', 'Evening chess'],
      ['/p/plan-a', 'A weekend in Porto'],
      ['/w/wportoaaaaaaaaaaaaaa', 'A weekend in Porto'],
      ['/w/wcapitalaaaaaaaaaaaa', 'The capital of Portugal'],
    ] as const) {
      for (const place of [to, '/'])
        await act(async () => {
          navigate(place)
          await tick()
        })
      expect(at()).toBe(title)
    }
    const before = document.activeElement
    await act(async () => void before!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })))
    const all = [...host.querySelectorAll('.card-preview')]
    expect(all.indexOf(document.activeElement!)).toBe(all.indexOf(before!) - 1)
  })

  test('a screen’s pages have their search wherever they are shown: at Machines and Displays, and at the address they had before', async () => {
    cookie = CODES.screencode0000000002!
    await start('/pages')
    expect(location.pathname).toBe('/')
    await typed('chess')
    const { navigate } = await import('./lib')
    await act(async () => {
      navigate('/machines')
      await tick()
    })
    expect(names()).toEqual(['Evening chess'])
    expect(field().value).toBe('chess')
    // Why they are shown there is said among the notices, under which the first screen begins
    expect(host.querySelector('.site-notices .notice')!.textContent).toContain('This browser is paired as a screen')
  })

  test('a screen keeps its grid of pages and the bar over it, and is given no tabs of the owner’s and no pill', async () => {
    cookie = CODES.screencode0000000002!
    await start('/')
    expect(host.querySelector('header.bar')).not.toBeNull()
    expect(sections()).toEqual(['Pages'])
    expect(host.querySelector('.pl')).toBeNull()
  })
})

test.each([
  ['one request', true],
  ['two requests', false],
] as const)('a cover opens only on click with %s, and Back closes the page', async (_, combined) => {
  const takes = combined ? ['mounts.openPage'] : []
  answers['displays:register'] = () => ({ ...DISPLAY, takes })
  answers['displays:heartbeat'] = () => ({ now: Date.now(), takes })
  answers['mounts:openPage'] = () => ({ mountId: 'mount-1', version: 1, ticket: 'ticket-1' })
  const first = combined ? 'mounts:openPage' : 'mounts:create'
  cookie = CODES.ownercode00000000001!
  localStorage.setItem('it.previews', 'all')
  const page = { id: 'page-1', slug: 'plan', title: 'Plan', version: 1, updatedAt: Date.now(), agent: 'pi', machine: 'here', run: null, pending: 0 }
  watched['artifacts:list'] = [page]
  answers['mounts:create'] = () => ({ mountId: 'mount-1', version: 1 })
  answers['mounts:ticket'] = () => ({ ticket: 'ticket-1' })
  await start()
  const cover = host.querySelector<HTMLAnchorElement>('.card-preview')!
  expect([
    cover.querySelector('.card-fallback-page') !== null,
    cover.querySelector('.card-fallback')?.textContent?.includes(page.title),
    cover.getAttribute('aria-label')?.includes(page.title),
  ]).toEqual([true, false, true])
  await act(async () => {
    cover.focus()
    cover.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
    cover.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    cover.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true }))
    await tick()
  })
  expect(names().filter((n) => n.startsWith('mounts:'))).toEqual([])
  expect(host.querySelector('iframe')).toBeNull()
  await act(async () => cover.click())
  await settle()
  expect(names().filter((n) => n.startsWith('mounts:'))).toEqual(combined ? [first] : [first, 'mounts:ticket'])
  expect(host.querySelector('iframe')).toBeNull()
  watched['artifacts:get'] = page
  const react = await import('react')
  const { App } = await import('./app')
  await act(async () => root.render(react.createElement(App)))
  expect(host.querySelector('.mount iframe')).not.toBeNull()
  expect(names().filter((n) => n === first)).toHaveLength(1)
  expect(cover.closest<HTMLElement>('.site')?.style.display).toBe('none')
  await act(async () => host.querySelector<HTMLButtonElement>('.back-btn')!.click())
  expect(host.querySelector('iframe')).toBeNull()
  expect(host.querySelector('.card-preview')).toBe(cover)
  expect(cover.closest<HTMLElement>('.site')?.style.display).not.toBe('none')
  // A link can name another page by the time the full record arrives.
  watched['artifacts:get'] = { ...page, id: 'replacement' }
  await act(async () => cover.click())
  await settle()
  expect(asked.filter((a) => a.what === 'mounts:create' || a.what === 'mounts:openPage').map((a) => a.args.artifactId)).toEqual([
    'page-1',
    'page-1',
    'replacement',
  ])
})

test.each([
  ['in the owner’s browser', true],
  ['but not on a paired screen, which whoever comes next is at', false],
] as const)('the page that was left a moment ago is there still as its card is pressed again, and no showing is asked for, %s', async (_, owner) => {
  keeps.pages = true
  onTestFinished(() => {
    keeps.pages = null
  })
  const takes = ['mounts.openPage']
  answers['displays:register'] = () => ({ ...DISPLAY, takes })
  answers['displays:heartbeat'] = () => ({ now: Date.now(), takes })
  answers['mounts:openPage'] = () => ({ mountId: 'mount-1', version: 1, ticket: 'ticket-1' })
  cookie = CODES[owner ? 'ownercode00000000001' : 'screencode0000000002']!
  const page = { id: 'page-1', slug: 'plan', title: 'Plan', version: 1, updatedAt: Date.now(), agent: 'pi', machine: 'here', run: null, pending: 0 }
  watched['artifacts:list'] = [page]
  watched['artifacts:get'] = page
  watched['state:live'] = { revision: 0, whole: true, state: '{}', kept: [] }
  await start()
  const press = async (what: string) => {
    await act(async () => host.querySelector<HTMLElement>(what)!.click())
    await settle()
  }
  await press('.card-preview')
  const frame = host.querySelector<HTMLIFrameElement>('.mount iframe')!
  const inside = frame.contentWindow!
  const says = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { source: inside, origin: 'null', data }))
  let doc = 0
  // The document in it, as It's script answers for it
  inside.postMessage = ((data: any, _to: string, ports: MessagePort[] = []) => {
    if (data.type === 'it:who') queueMicrotask(() => says({ type: 'it:here', nonce: data.nonce, doc: `doc-${doc}` }))
    if (data.type === 'it:gone') queueMicrotask(() => says({ type: 'it:hello', doc: `doc-${++doc}`, live: true, rests: true }))
    const port = ports[0]
    if (!port) return
    port.onmessage = (m) => {
      if (m.data.type === 'it:rest') says({ type: 'it:rested' })
      if (m.data.type === 'it:wake') port.postMessage({ type: 'it:woken', requestId: m.data.requestId })
    }
  }) as never
  await act(async () => void says({ type: 'it:hello', doc: 'doc-0', live: true, rests: true }))
  await act(async () => void frame.dispatchEvent(new Event('load')))
  await settle()
  await press('.back-btn')
  if (!owner) return expect(host.querySelector('.mount iframe')).toBeNull()
  expect([host.querySelectorAll('.mount iframe').length, host.querySelector('[data-resting] iframe') === frame, document.title]).toEqual([1, true, 'It'])
  // Nothing of the site's is kept around it, where it would be found in the place of what is in sight
  expect(host.querySelectorAll('.page-bar, .page-nav-said')).toHaveLength(0)
  host.querySelector<HTMLElement>('.card-preview')!.focus()
  await press('.card-preview')
  expect([host.querySelector('.page-held:not([data-resting]) iframe') === frame, frame.dataset.away, document.title]).toEqual([true, undefined, 'Plan · It'])
  expect(host.querySelectorAll('.page-bar')).toHaveLength(1)
  // The keyboard goes to the page's name, as it does where one is opened
  await act(() => tick(60))
  expect(document.activeElement?.className).toContain('page-title')
  expect(names().filter((n) => n.startsWith('mounts:'))).toEqual(['mounts:openPage'])
  // Gone on from to another, the tab has that one's name, and its own again as it is come back to
  const list = { ...page, id: 'page-2', slug: 'list', title: 'List' }
  watched['artifacts:get'] = ({ slug }: { slug: string }) => (slug === 'list' ? list : page)
  const go = async (to: string) => {
    await act(async () => {
      history.pushState(null, '', to)
      dispatchEvent(new PopStateEvent('popstate'))
    })
    await settle()
  }
  await go('/p/list')
  expect([document.title, host.querySelector('[data-resting] iframe') === frame]).toEqual(['List · It', true])
  await go('/p/plan')
  expect([document.title, host.querySelector('.page-held:not([data-resting]) iframe') === frame]).toEqual(['Plan · It', true])
  // Signed out from another screen, the browser shows nothing of it any more
  await press('.back-btn')
  watched['displays:mine'] = { ...DISPLAY, epoch: 1 }
  const { createElement } = await import('react')
  const { App } = await import('./app')
  await act(async () => root.render(createElement(App)))
  expect(host.querySelector('.mount iframe')).toBeNull()
  // Opened anew from its card, with all that It knows of it there at once, the keyboard is on its name too
  host.querySelector<HTMLElement>('.card-preview')!.focus()
  await press('.card-preview')
  await act(() => tick(60))
  expect(document.activeElement?.className).toContain('page-title')
})

test.each(['visible', 'off', 'changed', 'hidden'])('a card starts the page clock at the click, before its details arrive (%s)', async (scenario) => {
  const takes = ['mounts.openPage', 'displays.used']
  const page = { id: 'page-1', slug: 'plan', title: 'Plan', version: 1, updatedAt: Date.now(), agent: 'pi', machine: 'here', run: null, pending: 0 }
  cookie = CODES.ownercode00000000001!
  watched['artifacts:list'] = [page]
  watched['displays:mine'] = { ...DISPLAY, counting: scenario === 'off' ? null : 1 }
  answers['displays:register'] = () => ({ ...DISPLAY, takes })
  answers['displays:heartbeat'] = () => ({ now: Date.now(), takes })
  answers['mounts:openPage'] = () => ({ mountId: 'mount-1', version: 1, ticket: 'ticket-1' })
  await start()
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  await act(async () => host.querySelector<HTMLAnchorElement>('.card-preview')!.click())
  await settle()
  expect(names()).toContain('mounts:openPage')
  expect(host.querySelector('iframe')).toBeNull()
  if (scenario === 'hidden') {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    visibility.mockRestore()
  }
  now = 1600
  watched['displays:mine'] = { ...DISPLAY, counting: scenario === 'changed' ? 2 : 1 }
  watched['artifacts:get'] = page
  const { createElement } = await import('react')
  const { App } = await import('./app')
  await act(async () => root.render(createElement(App)))
  const source = host.querySelector<HTMLIFrameElement>('.mount iframe')!.contentWindow
  await act(async () => {
    window.dispatchEvent(new MessageEvent('message', { source, origin: 'null', data: { type: 'it:hello', doc: 'doc-1' } }))
  })
  const bands = asked.filter((a) => a.what === 'displays:used' && a.args.feature.startsWith('page_')).map((a) => a.args.feature)
  expect(bands).toEqual(scenario === 'visible' ? ['page_1s_to_3s'] : [])
})

describe('a display locked to a page', () => {
  const PAGE = { id: 'page-1', slug: 'plan', title: 'Plan', version: 1, updatedAt: Date.now(), agent: 'pi', machine: 'here', run: null, pending: 0 }
  const locked = { ...DISPLAY, lockedTo: { id: 'page-1', slug: 'plan', title: 'Plan' }, lockEnded: false }
  beforeEach(() => {
    answers['displays:register'] = () => ({ ...DISPLAY, takes: ['displays.lock'] })
    answers['displays:heartbeat'] = () => ({ now: Date.now(), takes: ['displays.lock'] })
  })

  test('keeps to its page wherever it is opened, but for its settings, and says in the bar above the page that it is locked, and unlocks from there', async () => {
    cookie = CODES.ownercode00000000001!
    watched['artifacts:get'] = PAGE
    watched['displays:mine'] = locked
    await start('/')
    expect(location.pathname).toBe('/p/plan')
    expect(host.querySelector('header .lock-mark')!.textContent).toBe('Locked hereUnlock')
    // Nothing takes it back to the person's pages while it is locked
    expect(host.querySelector('.back-btn')).toBeNull()
    const { navigate } = await import('./lib')
    await act(async () => navigate('/displays'))
    expect(location.pathname).toBe('/p/plan')
    await act(async () => navigate('/settings'))
    expect(location.pathname).toBe('/settings')
    await act(async () => navigate('/p/plan'))
    await act(async () => void host.querySelector<HTMLButtonElement>('header .lock-mark')!.click())
    expect(asked.find((a) => a.what === 'displays:unlock')!.args).toEqual({ displayId: 'display-1' })
  })

  test('asks for no workspaces on a screen, where the lock has the page’s name, and for them again once it is unlocked', async () => {
    cookie = CODES.screencode0000000002!
    answers['displays:register'] = () => ({ ...DISPLAY, takes: ['displays.lock', 'workspaces.start'] })
    answers['displays:heartbeat'] = () => ({ now: Date.now(), takes: ['displays.lock', 'workspaces.start'] })
    watched['workspaces:list'] = []
    watched['artifacts:list'] = [PAGE]
    watched['displays:mine'] = locked
    await start('/p/plan')
    expect([unasked.has('workspaces:list'), host.querySelector('.page-nav-title')?.textContent]).toEqual([true, 'Plan'])
    watched['displays:mine'] = DISPLAY
    const react = await import('react')
    const { App } = await import('./app')
    await act(async () => {
      root.render(react.createElement(App))
      await tick()
    })
    expect(unasked.has('workspaces:list')).toBe(false)
  })

  test('forgets the finder’s keys pressed on it, which bring no finder up once it is unlocked', async () => {
    cookie = CODES.ownercode00000000001!
    watched['artifacts:get'] = PAGE
    watched['artifacts:list'] = [PAGE]
    watched['displays:mine'] = locked
    await start('/p/plan')
    const keys = () =>
      act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))
        await tick()
      })
    await keys()
    expect(host.querySelector('.finder-overlay')).toBeNull()
    watched['displays:mine'] = DISPLAY
    const react = await import('react')
    const { App } = await import('./app')
    await act(async () => {
      root.render(react.createElement(App))
      await tick()
    })
    expect(host.querySelector('header .lock-mark')).toBeNull()
    expect(host.querySelector('.finder-overlay')).toBeNull()
    await keys()
    expect(host.querySelector('.finder-overlay')).not.toBeNull()
  })

  test('stays on its page, which is not shown afresh, whatever on the site would take it elsewhere: Escape, the mark in the bar, the browser’s way back or a link to another page', async () => {
    cookie = CODES.ownercode00000000001!
    watched['artifacts:get'] = PAGE
    watched['displays:mine'] = locked
    answers['mounts:create'] = () => ({ mountId: 'mount-1', version: 1 })
    answers['mounts:ticket'] = () => ({ ticket: 'ticket-1' })
    await start('/p/plan')
    await vi.waitFor(() => expect(host.querySelector('.mount iframe')).not.toBeNull())
    const frame = host.querySelector('.mount iframe')
    const view = host.querySelector('main.page-view')
    const same = () => [location.pathname, host.querySelector('.mount iframe') === frame, host.querySelector('main.page-view') === view]
    await act(async () => {
      host.querySelector('header .lock-mark')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await tick()
    })
    expect(same()).toEqual(['/p/plan', true, true])
    expect(host.querySelector('header a.page-nav-mark')).toBeNull()
    await act(async () => {
      host.querySelector<HTMLElement>('header .page-nav-mark')!.click()
      await tick()
    })
    expect(same()).toEqual(['/p/plan', true, true])
    await act(async () => {
      history.pushState(null, '', '/')
      window.dispatchEvent(new PopStateEvent('popstate'))
      await tick()
    })
    expect(same()).toEqual(['/p/plan', true, true])
    const { navigate } = await import('./lib')
    await act(async () => {
      navigate('/p/another')
      await tick()
    })
    expect(same()).toEqual(['/p/plan', true, true])
    expect(names().filter((what) => what === 'mounts:create')).toHaveLength(1)
  })

  test('a screen that is locked reaches its settings from the bar, unlocks itself or signs itself out there, and is led back to its page and to no other', async () => {
    cookie = CODES.screencode0000000002!
    watched['artifacts:get'] = PAGE
    watched['displays:mine'] = locked
    await start('/p/plan')
    const toSettings = () => host.querySelector<HTMLButtonElement>('header button[aria-label="This display’s settings"]')!
    expect(host.querySelector('header .lock-mark')!.textContent).toBe('Locked hereUnlock')
    await act(async () => {
      toSettings().click()
      await tick()
    })
    expect(location.pathname).toBe('/settings')
    expect(host.textContent).toContain('Paired as a screen')
    // Settings offers no other part of the site, nor any other page: no sections, no tour, and nothing to find
    expect([host.querySelector('nav[aria-label="Sections"]'), button('Take the tour')]).toEqual([null, undefined])
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))
      await tick()
    })
    expect(host.querySelector('.finder-overlay')).toBeNull()
    const { navigate } = await import('./lib')
    await act(async () => {
      navigate('/p/another')
      await tick()
    })
    expect(location.pathname).toBe('/p/plan')
    await act(async () => {
      toSettings().click()
      await tick()
    })
    expect(host.textContent).toContain('This display is locked to “Plan”')
    await press('Back to the page')
    expect(location.pathname).toBe('/p/plan')
    await act(async () => {
      toSettings().click()
      await tick()
    })
    await press('Unlock')
    expect(asked.find((a) => a.what === 'displays:unlock')!.args).toEqual({ displayId: 'display-1' })
    await press('Sign out')
    await vi.waitFor(() => expect(names()).toEqual(expect.arrayContaining(['displays:signOut', '/session/end'])), 10_000)
  }, 20_000)

  test('opened at its grid while what it is is still on its way, a locked screen never draws the grid or a card’s picture, and comes up on its page', async () => {
    cookie = CODES.screencode0000000002!
    watched['artifacts:get'] = PAGE
    watched['artifacts:list'] = [{ ...PAGE, pinned: false }]
    // The display's own record has not come yet
    watched['displays:mine'] = undefined
    let grid = 0
    const seen = new MutationObserver(() => {
      if (document.querySelector('.grid-view, .card')) grid++
    })
    seen.observe(document.body, { childList: true, subtree: true })
    await start('/')
    expect(document.querySelector('.grid-view')).toBeNull()
    expect(location.pathname).toBe('/')
    // It comes, and says the display is locked
    watched['displays:mine'] = locked
    const react = await import('react')
    const { App } = await import('./app')
    await act(async () => {
      root.render(react.createElement(App))
      await tick()
    })
    await vi.waitFor(() => expect(location.pathname).toBe('/p/plan'))
    seen.disconnect()
    expect(grid).toBe(0)
    // One showing, the page's own, and no picture of a card
    expect(names().filter((what) => what === 'mounts:create')).toHaveLength(1)
    expect(host.querySelector('header .lock-mark')).not.toBeNull()
  })

  test.each([
    ['a page', '/p/notes', {}],
    ['the page of a workspace', '/w/wportoaaaaaaaaaaaaaa', { face: true, workspace: 'wportoaaaaaaaaaaaaaa' }],
  ])(
    'what was typed in %s is offered to be copied as the display is locked to another from elsewhere, and nothing is said where nothing was typed',
    async (_, at, of) => {
      cookie = CODES.ownercode00000000001!
      const notes = { ...PAGE, id: 'page-2', slug: 'notes', title: 'Release notes', ...of }
      watched['artifacts:list'] = [PAGE, notes]
      watched['artifacts:get'] = notes
      watched['displays:mine'] = { ...DISPLAY, lockedTo: null, lockEnded: false }
      const react = await import('react')
      const lockTo = async (lockedTo: typeof locked.lockedTo | null) => {
        watched['displays:mine'] = { ...DISPLAY, lockedTo, lockEnded: false }
        const { App } = await import('./app')
        await act(async () => {
          root.render(react.createElement(App))
          await tick()
        })
      }
      let typed = ''
      const taken: string[] = []
      vi.doMock('./mount', async (real) => ({
        ...(await real<typeof import('./mount')>()),
        takeTyped: (_user: string, page: string) => {
          taken.push(page)
          return typed
        },
      }))
      try {
        await start(at)
        // It is typed in once it is on the screen, and the lists are asked for then
        await act(async () => (await import('./quietly')).listsToo())
        const { wasShown } = await import('./pages')
        wasShown.set('notes', { id: 'page-2', title: 'Release notes', user: 'user-1' })
        await lockTo(locked.lockedTo)
        expect([location.pathname, host.querySelector('.toast-text'), taken]).toEqual(['/p/plan', null, ['page-2']])
        await lockTo(null)
        const { navigate } = await import('./lib')
        await act(async () => {
          navigate(at)
          await tick()
        })
        typed = 'Olives, and the good bread'
        await lockTo(locked.lockedTo)
        expect(location.pathname).toBe('/p/plan')
        expect(host.querySelector('.toast-text')!.textContent).toBe('Another page was brought up here.')
        expect(host.querySelector('.toast-own-act')!.textContent).toBe('Copy what you typed')
      } finally {
        vi.doUnmock('./mount')
      }
    },
  )

  test('a page on a display that is not locked offers to lock the display to it, where the backend names the lock', async () => {
    cookie = CODES.screencode0000000002!
    watched['artifacts:get'] = PAGE
    watched['displays:mine'] = { ...DISPLAY, lockedTo: null, lockEnded: false }
    answers['displays:lock'] = () => ({ revoked: true })
    await start('/p/plan')
    await act(async () => void host.querySelector<HTMLButtonElement>('header button[aria-label="Lock this display to this page"]')!.click())
    expect(asked.find((a) => a.what === 'displays:lock')!.args).toEqual({ displayId: 'display-1', artifactId: 'page-1' })
    expect(host.querySelector('.toast--own')).toBeNull()
    // Refused, it is said as every other refusal is
    const { ConvexError } = await import('convex/values')
    answers['displays:lock'] = () => Promise.reject(new ConvexError({ code: 'not_found', message: 'No such display.' }))
    await act(async () => void host.querySelector<HTMLButtonElement>('header button[aria-label="Lock this display to this page"]')!.click())
    await vi.waitFor(() => expect(host.querySelector('.toast--error[role="alert"]')?.textContent).toBe('No such display.'))
  })

  test('says that its lock ended when the page it was locked to was deleted, until that is read', async () => {
    cookie = CODES.ownercode00000000001!
    watched['displays:mine'] = { ...DISPLAY, lockedTo: null, lockEnded: true }
    await start('/')
    expect(host.textContent).toContain('The page this display was locked to was deleted, so the display is not locked any more.')
    await press('OK')
    expect(names()).toContain('displays:lockEndedSeen')
    // Refused, the notice stays, and it is said why
    const { ConvexError } = await import('convex/values')
    answers['displays:lockEndedSeen'] = () => Promise.reject(new ConvexError({ code: 'rate_limited', message: 'Too many requests. Try again in a moment.' }))
    await press('OK')
    await vi.waitFor(() => expect(host.querySelector('.toast--error[role="alert"]')?.textContent).toBe('Too many requests. Try again in a moment.'))
  })

  test('and says it no more once whoever is there opens another page, but not for going about the site', async () => {
    cookie = CODES.ownercode00000000001!
    watched['artifacts:get'] = PAGE
    watched['displays:mine'] = { ...DISPLAY, lockedTo: null, lockEnded: true }
    await start('/p/gone')
    const { navigate } = await import('./lib')
    await act(async () => navigate('/displays'))
    await settle()
    expect(names()).not.toContain('displays:lockEndedSeen')
    await act(async () => navigate('/p/plan'))
    await settle()
    expect(names().filter((what) => what === 'displays:lockEndedSeen')).toHaveLength(1)
  })
})

describe('finding a page with the keyboard', () => {
  /** Presses a key where the keyboard is, and gives back the press, which says whether the site took it for itself. */
  const key = async (to: EventTarget, named: string, more: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key: named, bubbles: true, cancelable: true, ...more })
    await act(async () => void to.dispatchEvent(event))
    return event
  }
  const field = () => host.querySelector<HTMLInputElement>('.finder-input')
  beforeEach(() => {
    cookie = CODES.ownercode00000000001!
    watched['artifacts:list'] = [
      { id: 'page-1', slug: 'plan', title: 'Plan', version: 1, updatedAt: Date.now(), agent: 'pi', machine: 'here', pending: 0, pinned: false },
    ]
  })

  test('Notifications keeps the keyboard visible and blocks the finder until it closes', async () => {
    await start()
    const bell = button('Notifications')!
    bell.focus()
    await act(async () => bell.click())
    const panel = host.querySelector<HTMLElement>('.notif-panel')!
    expect(document.activeElement).toBe(panel)
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
      await key(panel, 'k', modifier)
      expect(field()).toBeNull()
      expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    }
    // Tab goes round what is in the tray, its own Close among it, and never out of it
    for (const shiftKey of [false, true]) {
      await key(panel, 'Tab', { shiftKey })
      expect(panel.contains(document.activeElement)).toBe(true)
    }
    await key(panel, 'Escape')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(bell)
    await key(bell, 'k', { ctrlKey: true })
    expect(document.activeElement).toBe(field())
  })

  test('one Escape closes only the last dialog and returns focus to the dialog beneath it', async () => {
    await start()
    await act(async () => button('Notifications')!.click())
    const panel = host.querySelector<HTMLElement>('.notif-panel')!
    // Clicking a background control moves focus there before opening the second dialog.
    // Closing it must still put the keyboard in the notification dialog that remains.
    const tour = button('Take the tour')!
    tour.focus()
    await act(async () => tour.click())
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(2)
    await key(document, 'Escape')
    expect(document.querySelector('.modal-panel')).toBeNull()
    expect(host.querySelector('.notif-panel')).toBe(panel)
    expect(document.activeElement).toBe(panel)
    await key(document, 'Escape')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  test('the keyboard stays in the finder while it is open: Tab goes nowhere else, Escape closes it wherever the keyboard is, and the keyboard is then back where it was', async () => {
    await start()
    const tour = button('Take the tour')!
    tour.focus()
    await key(document, 'k', { ctrlKey: true })
    expect(document.activeElement).toBe(field())
    // Its cross is drawn only where there are no keys (styles.css), which the stand-in browser does not read
    host.querySelector<HTMLElement>('.finder-close')!.style.display = 'none'
    for (const shiftKey of [false, true]) {
      const tab = await key(field()!, 'Tab', { shiftKey })
      expect([shiftKey, tab.defaultPrevented, document.activeElement === field()]).toEqual([shiftKey, true, true])
    }
    // A result that was pressed with the mouse and not let go on has the keyboard, and the field no longer does
    const result = host.querySelector<HTMLElement>('.finder-result')!
    result.focus()
    expect(document.activeElement).toBe(result)
    await key(result, 'Tab')
    expect(document.activeElement).toBe(field())
    result.focus()
    await key(result, 'Escape')
    expect(field()).toBeNull()
    expect(document.activeElement).toBe(tour)
  })

  test('the result the arrows choose is the field’s to say, to whoever cannot see it, and that nothing matches is said too', async () => {
    watched['artifacts:list'] = [
      { id: 'page-1', slug: 'plan', title: 'Plan', version: 1, updatedAt: Date.now(), agent: 'pi', machine: 'here', pending: 0, pinned: false },
      {
        id: 'page-2',
        slug: 'packing',
        title: 'Packing list',
        version: 1,
        updatedAt: Date.now() - 60_000,
        agent: 'pi',
        machine: 'here',
        pending: 0,
        pinned: false,
      },
    ]
    await start()
    await key(document, 'k', { ctrlKey: true })
    const list = host.querySelector('.finder-results')!
    /** The result the field says is chosen, by the name it points at. */
    const chosen = () => document.getElementById(field()!.getAttribute('aria-activedescendant') ?? '')
    expect([field()!.getAttribute('role'), field()!.getAttribute('aria-expanded'), field()!.getAttribute('aria-controls')]).toEqual([
      'combobox',
      'true',
      list.id,
    ])
    expect(list.id).not.toBe('')
    expect(host.querySelector('.finder-panel [role="status"]')!.textContent).toBe('')
    expect([chosen()?.getAttribute('role'), chosen()?.getAttribute('aria-selected'), chosen()?.querySelector('.finder-result-title')?.textContent]).toEqual([
      'option',
      'true',
      'Plan',
    ])
    await key(field()!, 'ArrowDown')
    expect(document.activeElement).toBe(field())
    expect([chosen()?.getAttribute('aria-selected'), chosen()?.querySelector('.finder-result-title')?.textContent]).toEqual(['true', 'Packing list'])
    // Nothing matches: the field points at no result, and the sentence that says so is said aloud
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field()!, 'zebra')
      field()!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(field()!.hasAttribute('aria-activedescendant')).toBe(false)
    expect(host.querySelector('.finder-panel [role="status"]')!.textContent).toBe('No pages match “zebra”')
  })

  test('it is not opened over a dialog, which keeps the keyboard to itself', async () => {
    await start()
    await press('Take the tour')
    expect(document.querySelector('.modal-panel')).not.toBeNull()
    await key(document, 'k', { ctrlKey: true })
    expect(field()).toBeNull()
    expect(document.querySelector('.modal-panel')).not.toBeNull()
  })
})

describe('erasing everything', () => {
  test('the browser that asked for it keeps nothing of It’s, and is told what was done and how It is used again', async () => {
    cookie = CODES.ownercode00000000001!
    // The backend ends every session in the asking itself
    answers['account:requestDeletion'] = () => {
      cookie = null
      return null
    }
    await start('/settings')
    expect(Object.keys(localStorage).filter((name) => name.startsWith('it.')).length).toBeGreaterThan(2)
    // The phrase is asked for in a dialog of its own, which the row's button opens
    await press('Erase')
    const phrase = document.querySelector('input[aria-label="Type erase everything to confirm"]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(phrase, 'erase everything')
      phrase.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await press('Erase everything')
    await settle()
    expect(asked.find((a) => a.what === 'account:requestDeletion')!.args).toEqual({ confirm: 'erase everything', user: 'user-1' })
    expect(host.querySelector('[role="status"]')!.textContent).toBe('Everything It held is being erased. This browser is not paired with It.')
    // `it site` alone would be refused: the machine has to be set up again first. Two lines, each a command that every shell runs
    expect([...host.querySelectorAll('.copyable-text')].map((c) => c.textContent)).toEqual(['it setup', 'it site'])
    // All that is left of the site's is the name of the session's cookie, kept a day to have the cookie cleared again if need be
    expect([...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter((name) => name.startsWith('it.'))).toEqual(['it.cookies'])
    expect(JSON.parse(localStorage.getItem('it.cookies')!).map((o: { id: string }) => o.id)).toEqual(['session-1'])
  })

  /** What the site keeps in either of the browser's stores, by name, but for the names of the sessions whose cookies are still to be cleared. */
  const kept = () => [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter((name) => name.startsWith('it.') && name !== 'it.cookies').sort()
  const confirmErasing = async () => {
    // The phrase is asked for in a dialog of its own, which the row's button opens
    await press('Erase')
    const phrase = document.querySelector('input[aria-label="Type erase everything to confirm"]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(phrase, 'erase everything')
      phrase.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await press('Erase everything')
    await settle()
  }

  test('a click that was on its way when the person erased everything is not put back in the browser by the refusal that comes for it afterwards', async () => {
    cookie = CODES.ownercode00000000001!
    const { ConvexError } = await import('convex/values')
    let refuseTheClick!: (why: unknown) => void
    answers['actions:submit'] = () => new Promise((_, no) => (refuseTheClick = no))
    answers['account:requestDeletion'] = () => {
      cookie = null
      return null
    }
    await start('/settings')
    const { submit } = await import('./outbox')
    // A page in this tab sent something, the page has gone, and the backend has yet to answer
    const envelope = { v: 1 as const, clientActionId: 'click-0001', name: 'answer', payload: '{"typed":"what the person wrote"}', contentVersion: 1 }
    const sent = submit(client as never, 'user-1', 'page-1', envelope, () => false).catch((e: unknown) => e)
    await settle()
    expect(kept()).toContain('it.outbox.user-1.page-1.click-0001')
    await confirmErasing()
    expect(kept()).toEqual([])
    // Its session is over by now, and the click is refused as nobody's
    refuseTheClick(new ConvexError({ code: 'unauthenticated', message: 'This browser is not paired.' }))
    expect(await sent).toBeInstanceOf(Error)
    await settle()
    expect(kept()).toEqual([])
    expect(JSON.stringify({ ...localStorage })).not.toContain('what the person wrote')
  })

  test('the session’s cookie is let go of though the backend could not be told at the time: its name outlasts the erasing, and the session is named once the backend answers again', async () => {
    cookie = CODES.ownercode00000000001!
    answers['account:requestDeletion'] = () => {
      cookie = null
      endFails = true
      return null
    }
    await start('/settings')
    await confirmErasing()
    expect(kept()).toEqual([])
    expect(asked.filter((a) => a.what === '/session/end').length).toBe(2)
    // The connection is back: the site asks what the browser is, and names the session it had, though it keeps that session's id no more
    asked.length = 0
    endFails = false
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await tick()
    })
    expect(asked.filter((a) => a.what.startsWith('/session/'))).toEqual([{ what: '/session/token' }, { what: '/session/end', args: { session: 'session-1' } }])
    // And names it each time it finds it is not paired, for the day the name is kept: an answer still on its way could give the cookie again
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await tick()
    })
    expect(asked.filter((a) => a.what === '/session/end').length).toBe(2)
    expect(kept()).toEqual([])
    expect(host.textContent).toContain('Everything It held is being erased')
  })

  test('an erasing whose answer comes after It was set up again, and the browser paired for the new person in another tab, removes nothing of theirs', async () => {
    cookie = CODES.ownercode00000000001!
    let answerTheErasing!: (done: null) => void
    answers['account:requestDeletion'] = () => new Promise((done) => (answerTheErasing = done))
    const session = await start('/settings')
    await confirmErasing()
    // Everything was erased and It set up again. Another tab of this browser was paired for the new
    // person: it let go of what was the erased person's, is a display of its own, and has a click to send
    for (const name of Object.keys(localStorage)) if (name.startsWith('it.')) localStorage.removeItem(name)
    cookie = { session: 'session-9', role: 'owner', user: 'user-2' }
    const click = {
      user: 'user-2',
      artifactId: 'page-9',
      at: Date.now(),
      left: true,
      envelope: { v: 1, clientActionId: 'click-0009', name: 'answer', payload: '{"typed":"the new person’s"}', contentVersion: 1 },
    }
    localStorage.setItem('it.person', 'user-2')
    localStorage.setItem('it.person.session', 'session-9')
    localStorage.setItem('it.display', 'the-new-persons-display-key')
    localStorage.setItem('it.display.session', 'session-9')
    localStorage.setItem('it.outbox.user-2.page-9.click-0009', JSON.stringify(click))
    sessionStorage.setItem('it.shownAt.user-1', '7')
    // Only now does the answer to the erasing reach the tab that asked for it
    asked.length = 0
    await act(async () => {
      answerTheErasing(null)
      await tick()
    })
    // The new person's display is the display it was, and whose the browser is has not changed
    expect([localStorage.getItem('it.person'), localStorage.getItem('it.display')]).toEqual(['user-2', 'the-new-persons-display-key'])
    expect(sessionStorage.getItem('it.shownAt.user-1')).toBeNull()
    await settle()
    await settle()
    // The tab that asked is the new person's by now: it ended nothing of theirs, and says nothing of an erasing
    expect(session.current()).toMatchObject({ paired: true, user: 'user-2', session: 'session-9' })
    expect(cookie).toEqual({ session: 'session-9', role: 'owner', user: 'user-2' })
    expect(host.textContent).not.toContain('Everything It held is being erased')
    expect(localStorage.getItem('it.display')).toBe('the-new-persons-display-key')
    // And their click was not thrown away: it is sent as theirs, as any click kept for later is
    expect(asked.filter((a) => a.what === 'actions:submit').map((a) => [a.args.artifactId, a.args.displayKey, a.args.envelope.clientActionId])).toEqual([
      ['page-9', 'the-new-persons-display-key', 'click-0009'],
    ])
    expect(errors).toEqual([])
  })

  test('another tab of the browser that asked lets go of what it keeps to itself, and shows how to pair', async () => {
    cookie = CODES.ownercode00000000001!
    await start()
    sessionStorage.setItem('it.shownAt.user-1', '7')
    expect(kept()).toContain('it.shownAt.user-1')
    // In the other tab the person erases everything: it removes what the tabs share, says for whom, and the session is over
    for (const name of Object.keys(localStorage)) if (name.startsWith('it.')) localStorage.removeItem(name)
    cookie = null
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'it.letgo', newValue: 'user-1' }))
      await tick()
    })
    await settle()
    expect(host.textContent).toContain('Pair this browser')
    // Whoever is at this tab is told why it is no longer paired
    expect(host.textContent).toContain('This browser was signed out from another tab or another of your browsers')
    expect(kept()).toEqual([])
    expect(errors).toEqual([])
  })

  test.each(['in this tab', 'in another tab, with It out of reach of this one'])(
    'with presses, a message and a retry on their way, erased %s: nothing of it is in the browser then, nor in the minute after',
    async (where) => {
      const here = where === 'in this tab'
      cookie = CODES.ownercode00000000001!
      watched['artifacts:list'] = [
        { id: 'page-1', slug: 'plan', title: 'Plan', version: 1, updatedAt: Date.now(), agent: 'pi', machine: 'here', pending: 0, pinned: false },
      ]
      watched['artifacts:get'] = { ...(watched['artifacts:list'] as object[])[0], machineSeenAt: Date.now(), said: null }
      const unanswered = () => new Promise(() => {})
      Object.assign(answers, {
        'actions:submit': ({ artifactId }: { artifactId: string }) => (artifactId === 'page-1' ? unanswered() : Promise.reject(new Error('Server Error'))),
        'actions:message': unanswered,
        'account:requestDeletion': () => {
          cookie = null
          return null
        },
      })
      await start(here ? '/settings' : '/p/plan')
      const { message, submit } = await import('./outbox')
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
      const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
      try {
        const press = (page: string, n: number, there = true) =>
          void submit(
            client as never,
            'user-1',
            page,
            { v: 1, clientActionId: `click-000${n}`, name: 'pick', payload: '{}', contentVersion: 1 },
            () => there,
          ).catch(() => {})
        // The first is not answered, the second and the message wait behind it, and the page of the third has gone, so that it is tried again by itself
        press('page-1', 1)
        press('page-1', 2)
        void message(client as never, 'user-1', 'page-1', 'click-0003', 'Hello').catch(() => {})
        press('page-2', 4, false)
        await pass(200)
        expect(kept().filter((name) => name.startsWith('it.outbox.')).length).toBe(4)
        if (here) {
          const erasing = confirmErasing()
          for (let i = 0; i < 40; i++) await vi.advanceTimersByTimeAsync(50)
          await erasing
          expect(host.textContent).toContain('Everything It held is being erased')
        } else {
          expect(unasked.has('artifacts:list')).toBe(true)
          vi.stubGlobal(
            'fetch',
            vi.fn(async () => Promise.reject(new TypeError('no connection'))),
          )
          for (const name of Object.keys(localStorage)) if (name.startsWith('it.')) localStorage.removeItem(name)
          window.dispatchEvent(new StorageEvent('storage', { key: 'it.letgo', newValue: 'user-1' }))
          await pass(50)
        }
        for (let second = 0; second < 60; second++) {
          expect([second, ...kept()]).toEqual([second])
          await pass(1000)
        }
      } finally {
        vi.useRealTimers()
      }
    },
  )

  test.each([
    ['hears of it', true],
    ['never hears of it, as one that the browser held back', false],
  ])(
    'another tab that cannot reach It just then, and %s, goes on drawing the site and keeps nothing of it, and has a name again only once it is paired again',
    async (_what, hears) => {
      cookie = CODES.ownercode00000000001!
      const session = await start('/settings')
      const { displayKey, navigate } = await import('./lib')
      // Nothing that It would answer comes, over the connection either
      const answered = { ...answers }
      for (const what of Object.keys(answers)) answers[what] = () => new Promise(() => {})
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new TypeError('no connection')
        }),
      )
      for (const name of Object.keys(localStorage)) if (name.startsWith('it.')) localStorage.removeItem(name)
      if (hears)
        await act(async () => {
          window.dispatchEvent(new StorageEvent('storage', { key: 'it.letgo', newValue: 'user-1' }))
          await tick()
        })
      // It is still the paired site, as the tab was told of nothing else, and the person goes about in it
      for (const path of ['/', '/machines', '/settings'])
        await act(async () => {
          navigate(path)
          await tick()
        })
      expect(host.textContent).not.toContain('Pair this browser')
      expect(kept()).toEqual([])
      // It goes by one name all the while, which is kept by nothing but the tab
      const name = displayKey()
      expect([displayKey(), kept()]).toEqual([name, []])
      // Back, and paired anew
      Object.assign(answers, answered)
      cookie = { session: 'session-9', role: 'owner', user: 'user-2' }
      vi.stubGlobal('fetch', vi.fn(door))
      await act(async () => void (await session.recheck()))
      await settle()
      expect(localStorage.getItem('it.display')).toBe(displayKey())
    },
  )

  test('another tab that is open says that It has to be set up again, until the browser is paired again, and keeps nothing to say it by', async () => {
    cookie = CODES.ownercode00000000001!
    await start()
    // In the other tab the person erases everything, and that tab says so, last of all
    for (const name of Object.keys(localStorage)) if (name.startsWith('it.')) localStorage.removeItem(name)
    cookie = null
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'it.letgo', newValue: 'user-1' }))
      await tick()
    })
    await settle()
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'it.erased', newValue: '1' }))
      await tick()
    })
    const commands = () => [...host.querySelectorAll('.copyable-text')].map((c) => c.textContent)
    expect(host.textContent).toContain('Everything It held is being erased.')
    // And that alone: not also that it was signed out from elsewhere, to be paired again as it was
    expect(host.querySelectorAll('.door-note')).toHaveLength(1)
    expect(commands()).toEqual(['it setup', 'it site'])
    expect(localStorage.getItem('it.erased')).toBeNull()
    // Paired again in another tab, it is said no more
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'it.erased', newValue: '0' }))
      await tick()
    })
    expect(host.textContent).not.toContain('Everything It held is being erased.')
    expect(commands()).toEqual(['it site'])
  })
})

describe('signing out', () => {
  const signOut = async () => {
    await press('More')
    await press('Sign out')
    await settle()
  }

  test('the backend is told to stop this display’s pages before the session is ended, and the browser then shows how to pair', async () => {
    cookie = CODES.ownercode00000000001!
    await start()
    asked.length = 0
    await signOut()
    const order = names().filter((n) => ['displays:signOut', 'displays:signOutConfirmed', '/session/end'].includes(n))
    // The session is ended last. It is named once more when the browser is found not to be paired, in case its cookie was given again meanwhile
    expect(order).toEqual(['displays:signOut', 'displays:signOutConfirmed', '/session/end', '/session/end'])
    expect(asked.find((a) => a.what === 'displays:signOut')!.args).toEqual({ key: localStorage.getItem('it.display') })
    expect(host.textContent).toContain('Pair this browser')
    // It was confirmed that the pages had stopped, so nothing is said about their going on a while, nor of being signed out from elsewhere
    expect(host.textContent).not.toContain('may go on working')
    expect(host.textContent).not.toContain('another of your browsers')
    // The display's key is kept: paired again, this browser is the display it was
    expect(localStorage.getItem('it.display')).not.toBeNull()
  })

  test('a fetch of the token a display signs out with that met trouble is made once more by itself, and the token is kept with nothing written to the console as an error', async () => {
    cookie = CODES.ownercode00000000001!
    // The moment before the second asking, which is otherwise not the same for any two tabs, at its shortest
    vi.spyOn(Math, 'random').mockReturnValue(0)
    let fetches = 0
    const token = answers['displays:signOutToken']!
    answers['displays:signOutToken'] = (args) =>
      ++fetches === 1 ? Promise.reject(new Error('[CONVEX A(displays:signOutToken)] [Request ID: 0123456789abcdef] Server Error')) : token(args)
    await start()
    const kept = () => JSON.stringify({ ...localStorage }).includes('sign-out-token')
    expect([fetches, kept()]).toEqual([1, false])
    await vi.waitFor(() => expect([fetches, kept()]).toEqual([2, true]), 5000)
    expect(errors).toEqual([])
  })

  test('when the backend could not be told and there is no token to tell it later, the browser stays paired and says so', async () => {
    cookie = CODES.ownercode00000000001!
    answers['displays:signOut'] = () => Promise.reject(new Error('no connection'))
    answers['displays:signOutToken'] = () => Promise.reject(new Error('no connection'))
    await start()
    asked.length = 0
    await signOut()
    expect(names()).not.toContain('/session/end')
    expect(host.textContent).toContain(
      'This browser could not be signed out, because It could not be reached to end its pairing. The browser is still paired: try again when the connection is back, or stay paired.',
    )
  })

  test('when the session itself could not be ended, the person is told that the browser is still paired', async () => {
    cookie = CODES.ownercode00000000001!
    endFails = true
    await start()
    await signOut()
    expect(names()).toContain('/session/end')
    expect(host.textContent).toContain(
      'This browser could not be signed out, because It could not be reached to end its pairing. The browser is still paired: try again when the connection is back, or stay paired.',
    )
    expect(button('Try again')).toBeDefined()
    expect(button('Stay paired')).toBeDefined()
  })
})

describe('what was done here and given up with nobody there to be told', () => {
  /** A click kept for later under a pairing, from a page that has gone, a week and more ago. */
  const tooOld = (session: string, id: string) =>
    localStorage.setItem(
      `it.outbox.user-1.page-1.${id}`,
      JSON.stringify({
        user: 'user-1',
        artifactId: 'page-1',
        format: 2,
        session,
        at: Date.now() - 8 * 86_400_000,
        left: true,
        envelope: { v: 1, clientActionId: id, name: 'answer', payload: '{"typed":"what-the-person-typed"}', contentVersion: 1 },
      }),
    )
  const SAID = 'A click from this browser could not be sent, and was given up. Do it again if it is still wanted.'

  test('is said on the site under the pairing it was done under, with nothing of what it was, until the person has seen it', async () => {
    cookie = CODES.ownercode00000000001!
    tooOld('session-1', 'click-0001')
    // One done before the browser was paired again is another pairing's, and not said
    tooOld('session-0', 'click-0002')
    await start()
    await settle()
    expect(host.textContent).toContain(SAID)
    // It is lost, and is said aloud as that, once
    expect(
      [...host.querySelectorAll('[role="alert"], [role="status"]')].filter((r) => r.textContent!.includes(SAID)).map((r) => r.getAttribute('role')),
    ).toEqual(['alert'])
    expect(host.textContent).not.toContain('what-the-person-typed')
    expect(Object.keys(localStorage).filter((k) => k.startsWith('it.outbox.'))).toEqual([])
    await press('OK')
    expect(host.textContent).not.toContain('could not be sent')
    expect(Object.keys(localStorage).filter((k) => k.startsWith('it.givenup.'))).toEqual([])
    expect(errors).toEqual([])
  })

  test('is not said, nor kept to be said, once the browser is signed out', async () => {
    cookie = CODES.ownercode00000000001!
    tooOld('session-1', 'click-0003')
    await start()
    await settle()
    expect(host.textContent).toContain(SAID)
    await press('More')
    await press('Sign out')
    await settle()
    expect(host.textContent).toContain('Pair this browser')
    expect(host.textContent).not.toContain('could not be sent')
    expect(Object.keys(localStorage).filter((k) => k.startsWith('it.givenup.'))).toEqual([])
  })
})
