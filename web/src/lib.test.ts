// The sign-out token a browser keeps: when it can be counted on, and when it is spent. One small
// thing the site works out for itself: whether a browser has been paired again since it
// registered as a display. Letting go of everything the site keeps in a browser, in the tab
// that does it and in a tab that is told. And how long ago something was, said by itself.
import { Activity, type ActivityProps, act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  ago,
  agoUntil,
  backendTakes,
  connectionIs,
  displayKey,
  forgetAll,
  forgetDisplayKey,
  hasSignOutToken,
  heardBy,
  keepFor,
  keepSignOutToken,
  keptFor,
  learnClock,
  learnTakes,
  letGoElsewhere,
  letGoOf,
  noteRegistered,
  pairedSinceRegistering,
  pairingAddress,
  setClockAsker,
  signOutLater,
  signOutTokenSpent,
  stillAwake,
  timesLetGo,
  watchTakes,
  whenLetGo,
} from './lib'

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})

describe('until when what is said of how long ago something was holds', () => {
  const NOW = new Date(2026, 11, 5, 18, 42).getTime()
  const [S, M, H, D] = [1000, 60_000, 3_600_000, 86_400_000]

  test('is the very moment it says something else, however long ago it was', () => {
    const ages = [
      0,
      1,
      499,
      500,
      44 * S,
      44_499,
      44_500,
      45 * S,
      89 * S,
      90 * S,
      59 * M,
      59.6 * M,
      H - 1,
      H,
      1.5 * H,
      23.7 * H,
      D - 1,
      D,
      1.5 * D,
      29.6 * D,
      30 * D - S,
    ]
    // And as many more between, further apart the longer ago
    for (let age = 700; age < 300 * D; age *= 1.07) ages.push(Math.round(age))
    for (const age of ages) {
      const at = NOW - age
      const until = agoUntil(at, NOW)
      expect(until).toBeGreaterThan(NOW)
      expect([age, ago(at, until - 1)]).toEqual([age, ago(at, NOW)])
      expect([age, ago(at, until) === ago(at, NOW)]).toEqual([age, false])
    }
  })

  test('is the new year where it says a day of this one, for good where it says the year, and not before the thing itself where that is a moment ahead', () => {
    expect(agoUntil(NOW - 40 * D, NOW)).toBe(new Date(2027, 0, 1).getTime())
    expect(agoUntil(NOW - 400 * D, NOW)).toBe(Number.POSITIVE_INFINITY)
    expect(ago(NOW + 5 * S, NOW)).toBe('just now')
    expect(agoUntil(NOW + 5 * S, NOW)).toBe(NOW + 5 * S + 44_500)
  })
})

describe('the address another screen opens to pair itself', () => {
  const CODE = 'abcdefghij0123456789'

  test('it is the site as this browser reached it, with the code where it is sent to nobody', () => {
    expect(pairingAddress(CODE, { origin: 'http://192.168.1.20:39500', hostname: '192.168.1.20' })).toBe(`http://192.168.1.20:39500/pair#${CODE}`)
    expect(pairingAddress(CODE, { origin: 'https://den.example', hostname: 'den.example' })).toBe(`https://den.example/pair#${CODE}`)
    // Everything of the code is after the `#`, whatever it is made of
    expect(new URL(pairingAddress('a/b?c#d e', { origin: 'http://den.local:39500', hostname: 'den.local' })!).pathname).toBe('/pair')
  })

  test('there is none when this browser reached the site by a name that only means this machine', () => {
    for (const hostname of ['localhost', 'it.localhost', '127.0.0.1', '127.8.9.10', '[::1]'])
      expect(pairingAddress(CODE, { origin: `http://${hostname}:39500`, hostname })).toBeNull()
    // As it does in this stand-in browser
    expect(pairingAddress(CODE)).toBeNull()
  })
})

describe('a display the person forgot', () => {
  test('it is the same display under the session that registered it, and a new one once the browser has been paired again', () => {
    // Never registered from this browser: whatever session it has is a new pairing
    expect(pairedSinceRegistering('session-1')).toBe(true)
    noteRegistered('session-1')
    expect(pairedSinceRegistering('session-1')).toBe(false)
    expect(pairedSinceRegistering('session-2')).toBe(true)
  })

  test('letting go of the key lets go of the session it was registered under too', () => {
    const key = displayKey()
    noteRegistered('session-1')
    forgetDisplayKey()
    expect(displayKey()).not.toBe(key)
    expect(pairedSinceRegistering('session-1')).toBe(true)
  })
})

describe('the sign-out token a browser keeps', () => {
  const display = { id: 'display-1', epoch: 3 }

  test('it counts only for the person and the display it was fetched for, at a number it would still raise', () => {
    expect(hasSignOutToken('alice', display)).toBe(false)
    keepSignOutToken('token', 'alice', 4, 'display-1')
    expect(hasSignOutToken('alice', display)).toBe(true)
    // Before the display's own record has been heard from, the token is taken as it is
    expect(hasSignOutToken('alice', undefined)).toBe(true)
    expect(hasSignOutToken('bob', display)).toBe(false)
    // The display has since reached that number by some other route
    expect(hasSignOutToken('alice', { id: 'display-1', epoch: 4 })).toBe(false)
    // This browser is now another display: its old record made room, and it registered again
    expect(hasSignOutToken('alice', { id: 'display-2', epoch: 0 })).toBe(false)
  })

  test('a token that is spent is known to be, so that another is fetched', () => {
    expect(signOutTokenSpent('alice', display)).toBe(false)
    keepSignOutToken('token', 'alice', 4, 'display-1')
    expect(signOutTokenSpent('alice', display)).toBe(false)
    expect(signOutTokenSpent('alice', { id: 'display-1', epoch: 4 })).toBe(true)
    expect(signOutTokenSpent('alice', { id: 'display-2', epoch: 0 })).toBe(true)
    // Someone else's kept token says nothing about this person's
    expect(signOutTokenSpent('bob', { id: 'display-1', epoch: 9 })).toBe(false)
  })

  test('each sign-out that is owed is kept by itself, and the kept token is used up by it', () => {
    keepSignOutToken('first', 'alice', 4, 'display-1')
    expect(signOutLater()).toBe(true)
    expect(hasSignOutToken('alice', display)).toBe(false)
    keepSignOutToken('second', 'bob', 2, 'display-9')
    expect(signOutLater()).toBe(true)
    const owed = Object.keys(localStorage).filter((k) => k.startsWith('it.signout.pending.'))
    expect(owed.map((k) => localStorage.getItem(k)).sort()).toEqual(['first', 'second'])
    // With nothing kept there is nothing to leave behind, and that is said
    expect(signOutLater()).toBe(false)
  })
})

describe('letting go of everything the site keeps in a browser', () => {
  /** What the site keeps for a person: in the store every tab shares, and in the one a tab has to itself. */
  const keep = (person: string) => {
    keepFor(person)
    localStorage.setItem('it.display', 'a-display-key-000001')
    localStorage.setItem(`it.outbox.${person}.page-1.click-0001`, '{"payload":"private"}')
    localStorage.setItem('it.signout.pending.0f', 'sign-out-token')
    sessionStorage.setItem(`it.shownAt.${person}`, '7')
    sessionStorage.setItem('it.reloadedAt', '1')
    // And what is not the site's, which a browser keeps for the same address
    localStorage.setItem('another-programs', 'kept')
    sessionStorage.setItem('another-programs', 'kept')
  }
  const kept = () => [Object.keys(localStorage).sort(), Object.keys(sessionStorage).sort()]

  test('all of it goes from both of the browser’s stores, nothing that is not the site’s does, and the other tabs are told for whom', () => {
    keep('alice')
    const written: [string, string][] = []
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name: string, value: string) {
      written.push([name, value])
    })
    try {
      const before = timesLetGo('alice')
      forgetAll('alice')
      expect(kept()).toEqual([['another-programs'], ['another-programs']])
      expect([keptFor(), letGoOf('alice'), letGoOf('bob'), timesLetGo('alice') - before]).toEqual([null, true, false, 1])
      // Said through a value the browser tells every other tab of, and taken away again at once
      expect(written).toEqual([['it.letgo', 'alice']])
    } finally {
      set.mockRestore()
    }
    keep('alice')
    forgetAll('alice')
    expect(kept()).toEqual([['another-programs'], ['another-programs']])
  })

  test('a browser that keeps things for nobody lets go of them without a word to its other tabs: there is nobody to name', () => {
    localStorage.setItem('it.display', 'a-display-key-000001')
    sessionStorage.setItem('it.reconnectedAt', '1')
    const set = vi.spyOn(Storage.prototype, 'setItem')
    try {
      forgetAll(null)
      expect(set).not.toHaveBeenCalled()
    } finally {
      set.mockRestore()
    }
    expect(kept()).toEqual([[], []])
  })

  test('a tab told so by another lets go of what it keeps to itself, and of whatever it wrote for all of them before it heard', () => {
    keep('alice')
    const heard: [string | null, boolean][] = []
    whenLetGo((person, whole) => void heard.push([person, whole]))
    // The other tab removed what all tabs share. This one has written a click back since, and has its own store as it was
    localStorage.removeItem('it.person')
    localStorage.removeItem('it.display')
    const before = timesLetGo('alice')
    expect(letGoElsewhere(new StorageEvent('storage', { key: 'it.letgo', newValue: 'alice', oldValue: null }))).toBe(true)
    expect(kept()).toEqual([['another-programs'], ['another-programs']])
    expect([letGoOf('alice'), timesLetGo('alice') - before, heard]).toEqual([true, 1, [['alice', true]]])
  })

  /** The browser as it stands once It was set up again and the browser paired for another person, with something of the erased person's written late by a tab that had yet to hear. */
  const pairedForAnotherSince = () => {
    keep('bob')
    localStorage.setItem('it.outbox.alice.page-1.click-0009', '{"payload":"written late"}')
    sessionStorage.setItem('it.shownAt.alice', '3')
  }
  const BOBS = [
    ['another-programs', 'it.display', 'it.outbox.bob.page-1.click-0001', 'it.person', 'it.signout.pending.0f'],
    ['another-programs', 'it.reloadedAt', 'it.shownAt.bob'],
  ]

  test('an erasing whose word comes after the browser was paired for another person lets go only of what is named for the erased one, in both stores', () => {
    pairedForAnotherSince()
    const heard: [string | null, boolean][] = []
    whenLetGo((person, whole) => void heard.push([person, whole]))
    const before = [timesLetGo('alice'), timesLetGo('bob')]
    forgetAll('alice')
    // The new person's display, their click, the sign-out they are owed and what their tab keeps to itself are as they were
    expect(kept()).toEqual(BOBS)
    expect([keptFor(), localStorage.getItem('it.display'), localStorage.getItem('it.outbox.bob.page-1.click-0001')]).toEqual([
      'bob',
      'a-display-key-000001',
      '{"payload":"private"}',
    ])
    // Nothing more is kept for the erased person, and what is under way for the new one is not disturbed
    expect([letGoOf('alice'), letGoOf('bob'), timesLetGo('alice') - before[0]!, timesLetGo('bob') - before[1]!]).toEqual([true, false, 1, 0])
    // Whatever holds things in the tab's memory is told that it was that person's alone
    expect(heard).toEqual([['alice', false]])
  })

  test('where the browser has been paired for another person since, a tab told so by another removes only what is named for the one let go of, of what it keeps to itself too', () => {
    pairedForAnotherSince()
    const heard: [string | null, boolean][] = []
    whenLetGo((person, whole) => void heard.push([person, whole]))
    const before = timesLetGo('bob')
    letGoElsewhere(new StorageEvent('storage', { key: 'it.letgo', newValue: 'alice' }))
    expect(kept()).toEqual(BOBS)
    expect([keptFor(), letGoOf('alice'), letGoOf('bob'), timesLetGo('bob') - before, heard]).toEqual(['bob', true, false, 0, [['alice', false]]])
  })

  test('a browser that is kept for somebody is not taken for one that is kept for nobody, whatever a tab that was slow to ask comes to believe', () => {
    keep('bob')
    forgetAll(null)
    expect(kept()).toEqual(BOBS)
    expect(letGoOf('bob')).toBe(false)
  })

  test('the names of the sessions whose cookies are still to be cleared are left by every letting go, in the tab that does it and in a tab that is told', () => {
    const names = JSON.stringify([{ id: 'session-1', at: 1 }])
    for (const letGo of [
      () => forgetAll('alice'),
      () => forgetAll(null),
      () => letGoElsewhere(new StorageEvent('storage', { key: 'it.letgo', newValue: 'alice' })),
    ]) {
      localStorage.clear()
      localStorage.setItem('it.cookies', names)
      localStorage.setItem('it.display', 'a-display-key-000001')
      letGo()
      expect(Object.keys(localStorage)).toEqual(['it.cookies'])
      expect(localStorage.getItem('it.cookies')).toBe(names)
    }
  })

  test('any other change another tab makes is not that, and neither is the value being taken away again', () => {
    keep('alice')
    const before = timesLetGo('alice')
    for (const [key, newValue] of [
      ['it.letgo', null],
      ['it.session', '1'],
      ['it.person', null],
      [null, null],
    ] as const)
      expect(letGoElsewhere(new StorageEvent('storage', { key, newValue, oldValue: 'alice' }))).toBe(false)
    expect([timesLetGo('alice') - before, letGoOf('alice'), Object.keys(sessionStorage).length]).toEqual([0, false, 3])
  })

  test('nothing is kept again for a person whose things were let go of, until the backend says the browser is paired for them', () => {
    keepFor('alice')
    forgetAll('alice')
    // A sign-out token that was on its way when everything was erased arrives now
    keepSignOutToken('token', 'alice', 4, 'display-1')
    expect(localStorage.getItem('it.signout')).toBeNull()
    keepFor('alice')
    expect([letGoOf('alice'), keptFor()]).toEqual([false, 'alice'])
    keepSignOutToken('token', 'alice', 4, 'display-1')
    expect(hasSignOutToken('alice', { id: 'display-1', epoch: 3 })).toBe(true)
  })
})

describe('what the backend takes', () => {
  test('what depends on it is told when a form is named and when it no longer is, and not when nothing changed', () => {
    learnTakes([])
    const told = vi.fn()
    const stop = watchTakes(told)
    learnTakes(['mounts.picture'])
    expect([backendTakes('mounts.picture'), told.mock.calls.length]).toEqual([true, 1])
    learnTakes(['mounts.picture'])
    expect(told.mock.calls.length).toBe(1)
    // An older backend's answer names nothing
    learnTakes(undefined)
    expect([backendTakes('mounts.picture'), told.mock.calls.length]).toEqual([false, 2])
    stop()
    learnTakes(['mounts.picture'])
    expect(told.mock.calls.length).toBe(2)
    learnTakes([])
  })
})

describe('how long ago something was', () => {
  const NOW = new Date(2026, 11, 5, 18, 42).getTime()
  const MIN = 60_000
  const HOUR = 60 * MIN
  const DAY = 24 * HOUR

  const age = (ms: number) => ago(NOW - ms, NOW)

  test('is minutes, then hours, then days, and after a month the day it was', () => {
    expect(age(30_000)).toBe('just now')
    expect(age(6 * MIN)).toBe('6 min ago')
    expect(age(3 * HOUR)).toBe('3 h ago')
    expect(age(DAY)).toBe('1 d ago')
    expect(age(21 * DAY)).toBe('21 d ago')
    const day = (at: number, year?: 'numeric') => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year })
    expect(age(90 * DAY)).toBe(day(NOW - 90 * DAY))
    // The year is said only where it is another than this one
    expect(age(400 * DAY)).toBe(day(NOW - 400 * DAY, 'numeric'))
  })

  test('is never 60 minutes, nor 24 hours: what rounds up to them is the next unit’s', () => {
    expect([age(59.4 * MIN), age(59.6 * MIN)]).toEqual(['59 min ago', '1 h ago'])
    expect([age(23.4 * HOUR), age(23.6 * HOUR)]).toEqual(['23 h ago', '1 d ago'])
  })
})

test('the backend’s time is not learned from a heartbeat that was asked as the line went and answered once it was back', async () => {
  const { learnClock, serverNow } = await import('./lib')
  let mono = 5_000_000
  let wall = 1_800_000_000_000
  vi.spyOn(performance, 'now').mockImplementation(() => mono)
  vi.spyOn(Date, 'now').mockImplementation(() => wall)
  try {
    // The backend's clock is a minute behind this browser's
    learnClock(wall - 60_000, { sent: { mono: mono - 100, wall: wall - 100 }, back: { mono, wall } })
    expect(serverNow()).toBe(wall - 60_000 + 50)
    // Asked, then six minutes without a line, and answered as soon as it was back
    const sent = { mono, wall }
    mono += 360_000
    wall += 360_000
    learnClock(wall - 60_000, { sent, back: { mono, wall } })
    expect(Math.abs(serverNow() - (wall - 60_000))).toBeLessThan(1000)
  } finally {
    vi.restoreAllMocks()
  }
})

describe('the time a machine is judged by', () => {
  const LOST = 1_800_000_000_000
  test('stands still from when the connection to It was lost until the machines have had the time to find It again', () => {
    connectionIs(true, LOST - 1000)
    expect(heardBy(LOST - 500)).toBe(LOST - 500)
    connectionIs(false, LOST)
    // Said again by each try that fails, it is as of the first
    connectionIs(false, LOST + 60_000)
    expect(heardBy(LOST + 3_600_000)).toBe(LOST)
    connectionIs(true, LOST + 3_600_000)
    expect(heardBy(LOST + 3_600_000 + 20_000)).toBe(LOST)
    // Lost once more within that time, no machine was heard from meanwhile
    connectionIs(false, LOST + 3_600_000 + 30_000)
    expect(heardBy(LOST + 3_700_000)).toBe(LOST)
    connectionIs(true, LOST + 3_800_000)
    expect(heardBy(LOST + 3_800_000 + 35_000)).toBe(LOST + 3_800_000 + 35_000)
    // And lost later, it is as of then
    connectionIs(false, LOST + 5_000_000)
    expect(heardBy(LOST + 6_000_000)).toBe(LOST + 5_000_000)
    connectionIs(true, LOST + 6_000_000)
  })

  test('is as of before the tab slept, where It cannot be reached from where it wakes, and while that is not known yet', () => {
    vi.useFakeTimers({ now: LOST + 10_000_000 })
    const asks = vi.fn()
    const unask = setClockAsker(asks)
    try {
      const asleep = (ms: number) => vi.setSystemTime(Date.now() + ms)
      // Whatever came before is over
      stillAwake()
      learnClock(Date.now())
      asleep(40_000)
      stillAwake()
      asks.mockClear()
      const before = Date.now()
      expect(heardBy(before)).toBe(before)
      // The lid is closed for three hours. Nothing has said yet that the connection is gone
      asleep(3 * 3_600_000)
      stillAwake()
      expect([heardBy(Date.now()), asks.mock.calls.length]).toEqual([before, 1])
      connectionIs(true)
      vi.setSystemTime(Date.now() + 60_000)
      connectionIs(false)
      expect(heardBy(Date.now() + 3_600_000)).toBe(before)
      // Back, and the machines have had the time to be heard from
      connectionIs(true)
      asleep(40_000)
      stillAwake()
      const again = Date.now()
      expect(heardBy(again)).toBe(again)
      // Asleep once more, and It answers over the connection there was
      asleep(3_600_000)
      stillAwake()
      expect(heardBy(Date.now())).toBe(again)
      learnClock(Date.now())
      asleep(40_000)
      expect(heardBy(Date.now())).toBe(Date.now())
    } finally {
      unask()
      vi.useRealTimers()
      learnClock(Date.now())
    }
  })

  describe('and after the computer slept', () => {
    const MIN = 60_000
    const NIGHT = 480 * MIN
    let lib: typeof import('./lib')
    let stop: () => void
    beforeEach(async () => {
      vi.resetModules()
      vi.useFakeTimers({ now: LOST })
      lib = await import('./lib')
      lib.connectionIs(true)
      stop = lib.watchSleep()
    })
    afterEach(() => {
      stop()
      vi.useRealTimers()
    })
    /** The computer sleeps: the time goes on, and no timer runs. */
    const sleep = (ms: number) => vi.setSystemTime(Date.now() + ms)
    const heard = () => lib.heardBy(lib.serverNow())
    const answered = () => {
      const at = lib.readClocks()
      lib.learnClock(Date.now(), { sent: at, back: at })
    }

    test('it is as of when it fell asleep until It has answered and the machines have had the time to speak', () => {
      const asked = vi.fn()
      lib.setClockAsker(asked)
      vi.advanceTimersByTime(5 * MIN)
      expect(heard()).toBe(LOST + 5 * MIN)
      expect(asked).not.toHaveBeenCalled()
      sleep(NIGHT)
      vi.advanceTimersByTime(1000)
      const slept = LOST + 5 * MIN
      expect(heard()).toBe(slept)
      // Asked at once, so that no more time goes by than it takes to be answered
      expect(asked).toHaveBeenCalledTimes(1)
      // What the browser says of a connection that may have died in the night is no answer
      lib.connectionIs(true)
      vi.advanceTimersByTime(40_000)
      expect(heard()).toBe(slept)
      answered()
      vi.advanceTimersByTime(30_000)
      expect(heard()).toBe(slept)
      vi.advanceTimersByTime(6000)
      expect(heard()).toBe(Date.now())
    })

    test('it is still that where the connection is found to have died in the night, for as long as It is away', () => {
      sleep(NIGHT)
      // Found before the tab looked at the time by itself, and found a minute later
      lib.connectionIs(false)
      expect(heard()).toBe(LOST)
      vi.advanceTimersByTime(3 * MIN)
      expect(heard()).toBe(LOST)
      lib.connectionIs(true)
      vi.advanceTimersByTime(36_000)
      expect(heard()).toBe(Date.now())
      const second = Date.now()
      sleep(NIGHT)
      vi.advanceTimersByTime(MIN)
      lib.connectionIs(false)
      vi.advanceTimersByTime(60 * MIN)
      expect(heard()).toBe(second)
      // Asleep once more while It is away, nothing was heard in between
      sleep(NIGHT)
      vi.advanceTimersByTime(5 * MIN)
      expect(heard()).toBe(second)
    })

    test('a tab out of sight, which looks at the time once a minute, has not slept', () => {
      stop()
      for (let n = 0; n < 5; n++) {
        sleep(MIN + 1000)
        lib.stillAwake()
        expect(heard()).toBe(Date.now())
      }
    })
  })
})

describe('the time that is drawn', () => {
  let root: Root
  let drawn: string[]
  let now: typeof import('./lib')
  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.resetModules()
    vi.useFakeTimers({ now: 1_800_000_000_000 })
    now = await import('./lib')
    drawn = []
    root = createRoot(document.createElement('div'))
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    vi.useRealTimers()
  })
  const at = 1_800_000_000_000
  function Ago() {
    drawn.push(now.ago(at, now.useNow()))
    return null
  }

  test('is looked at again as the computer wakes, and as the tab is shown', async () => {
    const stop = now.watchSleep()
    await act(async () => root.render(createElement(Ago)))
    // Drawn once, and not again for the moment between the first look and the next
    expect(drawn).toEqual(['just now'])
    vi.setSystemTime(at + 8 * 3_600_000)
    await act(async () => vi.advanceTimersByTime(1000))
    expect(drawn.at(-1)).toBe('8 h ago')
    stop()
    vi.setSystemTime(at + 9 * 3_600_000)
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    expect(drawn.at(-1)).toBe('9 h ago')
  })

  test('is looked at again as the view it is in is shown again', async () => {
    const view = (mode: 'visible' | 'hidden') => createElement(Activity, { mode } as ActivityProps, createElement(Ago))
    await act(async () => root.render(view('visible')))
    await act(async () => root.render(view('hidden')))
    vi.setSystemTime(at + 3_600_000)
    await act(async () => root.render(view('visible')))
    expect(drawn.at(-1)).toBe('1 h ago')
  })
})

test('a browser with no room to keep which display it is goes by one key all the same, and keeps it once it has room', () => {
  forgetDisplayKey()
  keepFor('alice')
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError')
  })
  const key = displayKey()
  expect([key.length, displayKey()]).toEqual([32, key])
  full.mockRestore()
  expect([displayKey(), localStorage.getItem('it.display')]).toEqual([key, key])
  forgetDisplayKey()
  expect(displayKey()).not.toBe(key)
})
