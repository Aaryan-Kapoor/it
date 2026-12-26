// The bell and its tray, in a stand-in browser with a stand-in backend. What they must get
// right here: what became of an answer given in the tray is said aloud, to whoever cannot see
// it change, and the keyboard is not lost when the tray closes.
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

/** What the backend says of the notifications, which a test changes as the backend would. */
let notes: Record<string, unknown>[]
/** What the backend answers a choice with: nothing, until the test lets it. */
let answer: { accept: (said?: unknown) => void; refuse: (why: unknown) => void } | null
const asked: string[] = []
/** What each mutation the site asked for was given. */
const given: { name: string; args: unknown }[] = []
/** What the backend refuses to put notifications away with, and whether it leaves the asking unanswered, as while it cannot be reached. */
let refusesDismiss: unknown = null
let away: (() => void) | null | undefined
/** Whether the backend fails to say what the notifications are. */
let fails = false
vi.mock('convex/react', () => ({
  useAction: () => async () => ({ revoked: true }),
  useConvex: () => ({
    mutation: (fn: unknown) => {
      asked.push(getFunctionName(fn as never))
      return new Promise((accept, refuse) => {
        answer = { accept: (said = { actionId: 'action-1' }) => accept(said), refuse }
      })
    },
    connectionState: () => ({ isWebSocketConnected: true }),
  }),
  useMutation: (fn: unknown) => (args: unknown) => {
    const name = getFunctionName(fn as never)
    asked.push(name)
    given.push({ name, args })
    if (name === 'notifications:dismiss' && away !== undefined)
      return new Promise<void>((accept, refuse) => {
        away = () => (refusesDismiss ? refuse(refusesDismiss) : accept())
      })
    if (name === 'notifications:dismiss' && refusesDismiss) return Promise.reject(refusesDismiss)
    return name === 'notifications:answer'
      ? new Promise<null>((accept, refuse) => {
          answer = { accept: () => accept(null), refuse }
        })
      : Promise.resolve(null)
  },
  useQuery: (fn: unknown) => {
    if (getFunctionName(fn as never) === 'displays:mine') return mine
    if (fails) throw new Error('Server Error')
    return notes
  },
}))
/** What this browser is paired as. */
let role: 'owner' | 'screen' = 'owner'
vi.mock('./session', async (original) => ({ ...(await original<typeof import('./session')>()), useSession: () => ({ role }) }))
/** This display, as the backend says it is. */
let mine: { lockedTo: { slug: string } | null } | undefined
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const bell = () => host.querySelector<HTMLButtonElement>('.notif-btn')!
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)!
/** Draws the bell, and again where it is when the backend has something new to say. */
async function drawn() {
  const { Bell } = await import('./notifications')
  await act(async () => root.render(createElement(Bell)))
}

beforeEach(async () => {
  const { outboxBelongsTo } = await import('./outbox')
  outboxBelongsTo(null)
  outboxBelongsTo('user-1', 'session-1')
  localStorage.clear()
  localStorage.setItem('it.display', 'a-display-key-000001')
  notes = [
    {
      id: 'note-1',
      text: 'The deploy finished',
      slug: null,
      sticky: true,
      buttons: [
        { label: 'Roll back', action: 'rollback' },
        { label: 'Fine', action: 'ok' },
      ],
      at: Date.now(),
      seen: true,
      answer: null,
    },
  ]
  answer = null
  asked.length = 0
  given.length = 0
  refusesDismiss = null
  away = undefined
  fails = false
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

test('what became of an answer given in the tray is said aloud: that it is on its way, that it was sent, and why it was not', async () => {
  await drawn()
  await act(async () => bell().click())
  // Where it is said is there before there is anything to say, so that what comes to be said in it is said
  const where = host.querySelector('.notif-item [role="status"]')!
  expect(where.textContent).toBe('')
  await act(async () => button('Fine').click())
  expect(where.textContent).toBe('“Fine” is not confirmed yet. Saved on this browser, and sent again by itself')
  // Refused: said as an alert, and the choice can be made again
  await act(async () => answer!.refuse(new ConvexError({ code: 'conflict', message: 'That could not be sent.' })))
  expect(where.textContent).toBe('')
  expect(host.querySelector('.notif-item [role="alert"]')!.textContent).toBe('That could not be sent.')
  await act(async () => button('Fine').click())
  expect(host.querySelector('.notif-item [role="alert"]')).toBeNull()
  await act(async () => answer!.accept())
  notes = [{ ...notes[0], answer: 'ok' }]
  await drawn()
  expect(host.querySelector('.notif-item [role="status"]')).toBe(where)
  expect(where.textContent).toBe('Sent to your agent: Fine')
})

test('a notice and its answers run the way of the words they are written in, and what is said of an answer keeps it apart', async () => {
  notes = [{ ...notes[0], text: 'הוספתי חלב.\nמאשר?', buttons: [{ label: 'כן (2)', action: 'yes' }], answer: 'yes' }]
  await drawn()
  await act(async () => bell().click())
  expect([...host.querySelectorAll<HTMLElement>('.note-text, .toast-btn')].map((e) => [e.dir, e.textContent])).toEqual([
    ['auto', 'הוספתי חלב.\nמאשר?'],
    ['auto', 'כן (2)'],
  ])
  expect(host.querySelector('.note-answered bdi')!.textContent).toBe('כן (2)')
})

test('Escape from inside the tray closes it and leaves the keyboard on the bell, and from anywhere else it closes it and leaves the keyboard where it is', async () => {
  await drawn()
  const other = document.body.appendChild(document.createElement('button'))
  const pressed = (from: Element) => act(async () => void from.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  try {
    await act(async () => bell().click())
    const x = host.querySelector<HTMLButtonElement>('.notif-x')!
    x.focus()
    await pressed(x)
    expect(host.querySelector('.notif-panel')).toBeNull()
    expect(document.activeElement).toBe(bell())
    await act(async () => bell().click())
    other.focus()
    await pressed(other)
    expect(host.querySelector('.notif-panel')).toBeNull()
    expect(document.activeElement).toBe(other)
  } finally {
    other.remove()
  }
})

test('where a finger is used, Back closes the tray and goes nowhere', async () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(pointer: coarse)', addEventListener() {}, removeEventListener() {} }))
  try {
    history.pushState(null, '', '/machines')
    await drawn()
    await act(async () => bell().click())
    expect(host.querySelector('.notif-panel')).not.toBeNull()
    await act(async () => {
      history.back()
      await new Promise((r) => setTimeout(r, 40))
    })
    expect([host.querySelector('.notif-panel'), location.pathname]).toEqual([null, '/machines'])
  } finally {
    vi.unstubAllGlobals()
  }
})

test('putting one away leaves the keyboard on the next one, and putting the last away leaves it in the tray, and each x is named for its own', async () => {
  notes = [notes[0]!, { ...notes[0], id: 'note-2', text: 'The tests passed', buttons: [] }]
  await drawn()
  await act(async () => bell().click())
  const [first, second] = [...host.querySelectorAll<HTMLButtonElement>('.notif-x')]
  expect([first!.textContent, second!.textContent]).toEqual(['Dismiss: The deploy finished', 'Dismiss: The tests passed'])
  first!.focus()
  await act(async () => first!.click())
  expect(document.activeElement).toBe(second)
  notes = [notes[1]!]
  await drawn()
  await act(async () => host.querySelector<HTMLButtonElement>('.notif-x')!.click())
  expect(document.activeElement).toBe(host.querySelector('.notif-panel'))
})

test('a press anywhere else closes the tray, and so does one in the page under it, which has the keyboard from then on', async () => {
  await drawn()
  const page = document.body.appendChild(document.createElement('iframe'))
  try {
    await act(async () => bell().click())
    await act(async () => void host.querySelector('.notif-head')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    expect(host.querySelector('.notif-panel')).not.toBeNull()
    await act(async () => void document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    expect(host.querySelector('.notif-panel')).toBeNull()
    await act(async () => bell().click())
    await act(async () => {
      page.focus()
      window.dispatchEvent(new Event('blur'))
      await new Promise((r) => setTimeout(r, 5))
    })
    expect(host.querySelector('.notif-panel')).toBeNull()
    expect(document.activeElement).toBe(page)
  } finally {
    page.remove()
  }
})

test('on a phone the dimmed screen round the tray closes it, and takes the tap, which goes to nothing under it', async () => {
  await drawn()
  await act(async () => bell().click())
  const scrim = host.querySelector<HTMLElement>('.notif-scrim')!
  expect(scrim.getAttribute('aria-hidden')).toBe('true')
  await act(async () => scrim.click())
  expect(host.querySelector('.notif-panel')).toBeNull()
  expect(host.querySelector('.notif-scrim')).toBeNull()
})

test('on a phone the tray is drawn down by its handle, as every sheet is, and hardly drawn it stays', async () => {
  await drawn()
  await act(async () => bell().click())
  const panel = host.querySelector<HTMLElement>('.notif-panel')!
  const finger = (type: string, y: number) =>
    act(async () => void panel.querySelector(':scope > .pop-handle')!.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: 195, clientY: y })))
  await finger('pointerdown', 400)
  await finger('pointermove', 420)
  await finger('pointerup', 420)
  expect([host.querySelector('.notif-panel'), panel.style.translate]).toEqual([panel, ''])
  await finger('pointerdown', 400)
  await finger('pointermove', 460)
  expect(panel.style.translate).toBe('0 60px')
  await finger('pointerup', 460)
  expect(host.querySelector('.notif-panel')).toBeNull()
})

test('closing and reopening the tray restores the pending choice without allowing a different answer', async () => {
  await drawn()
  await act(async () => bell().click())
  await act(async () => button('Fine').click())
  const { hasPending } = await import('./pending')
  expect(hasPending()).toBe(true)
  await act(async () => bell().click())
  expect(host.querySelector('.notif-panel')).toBeNull()
  await act(async () => bell().click())
  expect(host.querySelector('.notif-item [role="status"]')?.textContent).toContain('“Fine” is not confirmed yet')
  // Said to be off, and keeping the keyboard, which it is pressed again with where It refuses it
  button('Roll back').focus()
  await act(async () => button('Roll back').click())
  expect([button('Roll back').ariaDisabled, document.activeElement === button('Roll back')]).toEqual(['true', true])
  expect(asked.filter((name) => name === 'notifications:answer')).toHaveLength(1)
  await act(async () => answer!.accept())
  expect(hasPending()).toBe(false)
  notes = [{ ...notes[0], answer: 'ok' }]
  await drawn()
  expect(host.querySelector('.notif-item [role="status"]')?.textContent).toBe('Sent to your agent: Fine')
})

test('an answer that another given elsewhere came before is said not to have been sent, with the one that stands, and one sent twice is not', async () => {
  const { putAwayToasts, Toasts } = await import('./notifications')
  const over = document.body.appendChild(document.createElement('div'))
  const words = createRoot(over)
  notes = []
  await act(async () => words.render(createElement(Toasts)))
  const said = () => [...over.querySelectorAll('.toast-text')].map((t) => t.textContent)
  const { answerNotification } = await import('./outbox')
  const client = {
    mutation: () => new Promise((accept) => (answer = { accept: (said) => accept(said), refuse: () => {} })),
    connectionState: () => ({ isWebSocketConnected: true }),
  }
  const give = async (id: string, back: unknown) => {
    await act(async () => {
      const given = answerNotification(client as never, id, 'no')
      await new Promise((r) => setTimeout(r, 5))
      answer!.accept(back)
      await given
    })
  }
  await give('note-1', { actionId: 'action-1' })
  await give('note-2', { actionId: null, stands: { action: 'no', label: 'No' } })
  expect(said()).toEqual([])
  await give('note-3', { actionId: null, stands: { action: 'yes', label: 'Yes' } })
  expect(said()).toEqual(['Your answer was not sent: “Yes” was given elsewhere first.'])
  // An older It says that it was answered, and not with what
  await give('note-4', { actionId: null })
  expect(said()[1]).toBe('That was answered already. Its answer is under Notifications.')
  await act(async () => void putAwayToasts())
  await act(async () => words.unmount())
  over.remove()
})

test('an answer It does not take yet is said to go again by itself, and not in red that it was refused', async () => {
  await drawn()
  await act(async () => bell().click())
  await act(async () => button('Fine').click())
  await act(async () => answer!.refuse(new ConvexError({ code: 'limit', message: 'Too many actions are waiting for your agents.', retryAfterMs: 60_000 })))
  const row = () => host.querySelector('.notif-item')!
  expect([row().querySelector('.error'), row().querySelector('[role="status"]')!.textContent]).toEqual([
    null,
    '“Fine” is not confirmed yet. Saved on this browser, and sent again by itself',
  ])
})

test('one about a page that a workspace shows is opened in the workspace, from the tray and from its toast, and one about any other page at the page, as from an older backend', async () => {
  const note = (id: string, slug: string, workspace?: string | null) => ({
    id,
    text: `About ${slug}`,
    slug,
    ...(workspace === undefined ? {} : { workspace }),
    sticky: false,
    buttons: [],
    at: Date.now(),
    seen: true,
    answer: null,
  })
  notes = [note('note-1', 'plan', 'wkey0000aaaaaaaaaaaa'), note('note-2', 'bills', null), note('note-3', 'old')]
  await drawn()
  const opened: string[] = []
  for (const i of [0, 1, 2]) {
    await act(async () => bell().click())
    await act(async () => host.querySelectorAll<HTMLButtonElement>('.notif-open')[i]!.click())
    opened.push(location.pathname)
  }
  expect(opened).toEqual(['/w/wkey0000aaaaaaaaaaaa', '/p/bills', '/p/old'])
  // A toast, for one that comes while the site is open
  const { Toasts } = await import('./notifications')
  notes = []
  await act(async () => root.render(createElement(Toasts)))
  notes = [{ ...note('note-4', 'plan', 'wkey0000aaaaaaaaaaaa'), at: Date.now() + 1000, seen: false }]
  await act(async () => root.render(createElement(Toasts)))
  await act(async () => host.querySelector<HTMLElement>('.toast')!.click())
  expect(location.pathname).toBe('/w/wkey0000aaaaaaaaaaaa')
  history.replaceState(null, '', '/')
})

test('one whose workspace has no page yet leads to the workspace, from the tray and from its toast, and each says what it is from by its name', async () => {
  const { Toasts } = await import('./notifications')
  const base = { slug: null, sticky: false, buttons: [], seen: false, answer: null }
  const asks = { ...base, id: 'n-asks', text: 'Which week suits you?', at: Date.now(), workspace: 'wboardaaaaaaaaaaaaa', name: 'Trip to Lisbon' }
  history.replaceState(null, '', '/settings')
  // Two agents ask the same thing, and one that tells of no page or an older backend names nothing
  notes = [
    asks,
    { ...asks, id: 'n-other', workspace: 'wbooksaaaaaaaaaaaaa', name: 'Book club' },
    { ...base, id: 'n-plain', text: 'Done for today', at: Date.now() },
  ]
  await drawn()
  await act(async () => bell().click())
  const rows = () => [...host.querySelectorAll('.notif-item')]
  expect(rows().map((r) => r.querySelector('.notif-item-meta')!.textContent)).toEqual([
    'Trip to Lisbon\u00a0· just now',
    'Book club\u00a0· just now',
    'just now',
  ])
  expect(rows().map((r) => r.querySelector('.notif-open') !== null)).toEqual([true, true, false])
  await act(async () => rows()[1]!.querySelector<HTMLButtonElement>('.notif-open')!.click())
  expect(location.pathname).toBe('/w/wbooksaaaaaaaaaaaaa')
  // Over the screen the name is under its words, and a press anywhere on it opens the workspace
  history.replaceState(null, '', '/settings')
  notes = []
  await act(async () => root.render(createElement(Toasts)))
  notes = [asks]
  await act(async () => root.render(createElement(Toasts)))
  const toast = host.querySelector<HTMLElement>('.toast')!
  expect([toast.dataset.link, toast.querySelector('.note-from')!.textContent]).toEqual(['true', 'Trip to Lisbon'])
  await act(async () => toast.click())
  expect(location.pathname).toBe('/w/wboardaaaaaaaaaaaaa')
  // A display locked to a page keeps to it
  mine = { lockedTo: { slug: 'gym' } }
  await drawn()
  await act(async () => bell().click())
  expect(host.querySelector('.notif-open')).toBeNull()
  mine = undefined
})

test('what is shown over the screen is put away at once, as Escape over a page does, which then has nothing more to put away', async () => {
  const { Toasts, putAwayToasts, say } = await import('./notifications')
  notes = []
  await act(async () => root.render(createElement(Toasts)))
  notes = [{ id: 'note-9', text: 'Your agent finished', slug: 'plan', sticky: true, buttons: [], at: Date.now() + 1000, seen: false, answer: null }]
  await act(async () => {
    say('Link copied')
    root.render(createElement(Toasts))
  })
  expect(host.querySelectorAll('.toast').length).toBe(2)
  let put = false
  await act(async () => {
    put = putAwayToasts()
  })
  expect([put, host.querySelectorAll('.toast').length]).toEqual([true, 0])
  expect(putAwayToasts()).toBe(false)
})

test('on a display locked to a page, a notification about another page offers no way to it, and one about that page does', async () => {
  const note = (id: string, slug: string) => ({
    id,
    text: `About ${slug}`,
    slug,
    workspace: null,
    sticky: false,
    buttons: [],
    at: Date.now(),
    seen: true,
    answer: null,
  })
  mine = { lockedTo: { slug: 'gym' } }
  try {
    notes = [note('note-1', 'review'), note('note-2', 'gym')]
    await drawn()
    await act(async () => bell().click())
    expect([...host.querySelectorAll('.notif-item')].map((i) => i.querySelector('.notif-open') !== null)).toEqual([false, true])
  } finally {
    mine = undefined
  }
})

test('Clear all puts away all there was when it was pressed, the older ones too as they come up into the tray, and nothing that came after', async () => {
  const note = (n: number, at: number) => ({ ...notes[0], id: `note-${n}`, text: `Night note ${n}`, sticky: false, buttons: [], at })
  // The tray holds the newest of them; two older ones wait behind
  notes = [note(4, 400), note(3, 300)]
  await drawn()
  await act(async () => bell().click())
  await act(async () => button('Clear all').click())
  const dismissed = () => given.filter((g) => g.name === 'notifications:dismiss').map((g) => (g.args as { ids: string[] }).ids)
  expect(dismissed()).toEqual([['note-4', 'note-3']])
  // Those go, and the older come up, with one that has just arrived
  notes = [note(5, 500), note(2, 200), note(1, 100)]
  await drawn()
  expect(dismissed()).toEqual([
    ['note-4', 'note-3'],
    ['note-2', 'note-1'],
  ])
  // Asked for once each, however often the tray is drawn before they go
  await drawn()
  expect(dismissed()).toHaveLength(2)
})

test('one that could not be put away says why at the head of the tray, by its x and by Clear all, until it is pressed again or the tray is closed', async () => {
  refusesDismiss = new ConvexError({ code: 'limit', message: 'Too many at once.' })
  await drawn()
  await act(async () => bell().click())
  const said = () => host.querySelector('.notif-panel > [role="alert"]')?.textContent ?? null
  expect(said()).toBeNull()
  await act(async () => host.querySelector<HTMLButtonElement>('.notif-x')!.click())
  expect(said()).toBe('Too many at once.')
  expect(host.querySelectorAll('.notif-item')).toHaveLength(1)
  // Closed and opened again, it says nothing of what was pressed before
  await act(async () => bell().click())
  await act(async () => bell().click())
  expect(said()).toBeNull()
  await act(async () => button('Clear all').click())
  expect(said()).toBe('Too many at once.')
  refusesDismiss = null
  await act(async () => button('Clear all').click())
  expect(said()).toBeNull()
})

test('one put away while It cannot be reached is said in the tray to wait, until it is done', async () => {
  const { connectionBy, WAITS } = await import('./notifications')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  connectionBy(() => false)
  away = null
  try {
    await drawn()
    await act(async () => bell().click())
    await act(async () => host.querySelector<HTMLButtonElement>('.notif-x')!.click())
    const said = () => host.querySelector('.notif-panel > [role="alert"]')?.textContent ?? null
    expect(said()).toBeNull()
    await act(async () => void vi.advanceTimersByTime(1_000))
    expect(said()).toBe(WAITS)
    await act(async () => away!())
    expect(said()).toBeNull()
  } finally {
    connectionBy(() => true)
    vi.useRealTimers()
  }
})

test('one put away in a tray that is closed before It answers is said over the screen to wait, and so is why it is still there', async () => {
  const { connectionBy, putAwayToasts, Toasts, WAITS } = await import('./notifications')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  connectionBy(() => false)
  away = null
  const beside = document.body.appendChild(document.createElement('div'))
  const over = createRoot(beside)
  const said = () => [...beside.querySelectorAll('.toast-text')].map((t) => t.textContent)
  try {
    await act(async () => over.render(createElement(Toasts)))
    await drawn()
    await act(async () => bell().click())
    refusesDismiss = new ConvexError({ code: 'limit', message: 'Too many at once.' })
    await act(async () => button('Clear all').click())
    await act(async () => bell().click())
    await act(async () => void vi.advanceTimersByTime(1_000))
    expect(said()).toEqual([WAITS])
    await act(async () => away!())
    expect(said()).toEqual(['Too many at once.'])
  } finally {
    refusesDismiss = null
    connectionBy(() => true)
    vi.useRealTimers()
    await act(async () => void putAwayToasts())
    await act(async () => over.unmount())
    beside.remove()
  }
})

test('the tray says that there is nothing new only once it is known', async () => {
  notes = undefined as never
  await drawn()
  await act(async () => bell().click())
  expect(host.querySelector('.notif-empty')).toBeNull()
  notes = []
  await drawn()
  expect(host.querySelector('.notif-empty')!.textContent).toBe('Nothing new.')
})

test('where the backend fails to say what the notifications are, the bell is left out and asked for again, and the site’s own words are still said', async () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  fails = true
  try {
    const { Bell, say, Toasts } = await import('./notifications')
    await act(async () =>
      root.render(createElement('div', { className: 'shell' }, createElement(Bell), createElement('main', null, 'The pages'), createElement(Toasts))),
    )
    expect(host.querySelector('main')!.textContent).toBe('The pages')
    expect(bell()).toBeNull()
    await act(async () => say('Link copied'))
    expect(host.querySelector('.toast--own')!.textContent).toBe('Link copied')
    fails = false
    await act(async () => void vi.advanceTimersByTime(30_000))
    expect(bell()).not.toBeNull()
  } finally {
    vi.useRealTimers()
    quiet.mockRestore()
  }
})

test('what is copied is said to be, and what could not be is said as every failure is', async () => {
  const { copyAndSay, putAwayToasts, Toasts } = await import('./notifications')
  putAwayToasts()
  await act(async () => root.render(createElement(Toasts)))
  const own = () => [...host.querySelectorAll('.toast--own')].map((t) => [t.textContent, t.classList.contains('toast--error'), t.getAttribute('role')])
  let refuse = false
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async () => (refuse ? Promise.reject(new Error('no')) : undefined) },
  })
  try {
    await act(async () => copyAndSay('x', 'Link copied'))
    refuse = true
    await act(async () => copyAndSay('x', 'Link copied'))
    expect(own().slice(-2)).toEqual([
      // The stack they come into is said aloud, and one that is a status of its own in it would be said twice
      ['Link copied', false, null],
      ['Copy failed', true, 'alert'],
    ])
  } finally {
    Reflect.deleteProperty(navigator, 'clipboard')
    await act(async () => void putAwayToasts())
  }
})

describe('a notice over the screen', () => {
  /** A notification that has just arrived, which goes by itself unless it asks something or is marked to stay. */
  const arriving = (id: string, at: number, more: Record<string, unknown> = {}) => ({
    id,
    text: `The words of ${id}`,
    slug: null,
    sticky: false,
    buttons: [],
    at,
    seen: false,
    answer: null,
    ...more,
  })
  const shown = () => [...host.querySelectorAll('.toast:not(.toast--own) .toast-text')].map((t) => t.textContent)
  const stack = () => host.querySelector('.toast-stack')!
  /** Draws the notices as the site does, with what the backend says now. */
  const toasts = async () => {
    const { Toasts } = await import('./notifications')
    await act(async () => root.render(createElement(Toasts)))
  }
  const later = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    // Nothing is there when the site loads: what arrives after is shown
    notes = []
  })
  afterEach(() => vi.useRealTimers())

  test('waits behind a menu the person opened, its time to go waiting with it, and is there to be read once the menu closes', async () => {
    await toasts()
    notes = [arriving('n1', 10)]
    await toasts()
    expect(shown()).toEqual(['The words of n1'])
    await later(2_000)
    // The bar's menu opens: the notice is kept from being drawn over it, and from taking a press meant for it
    const menu = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'menu-list' }))
    await act(async () => {})
    expect(stack().hasAttribute('data-waiting')).toBe(true)
    await later(30_000)
    expect(shown()).toEqual(['The words of n1'])
    menu.remove()
    await act(async () => {})
    expect(stack().hasAttribute('data-waiting')).toBe(false)
    // It has the rest of its time, and no more
    await later(5_900)
    expect(shown()).toEqual(['The words of n1'])
    await later(200)
    expect(shown()).toEqual([])
  })

  test('waits behind the composer where that has all of the window, on a phone or as low as one on its side, and is shown beside it on a computer', async () => {
    let phone = true
    let turned = () => {}
    // The media query answers for the window as it is when it is asked
    const query = {
      addEventListener: (_: string, fn: () => void) => {
        turned = fn
      },
      removeEventListener() {},
    }
    vi.stubGlobal('matchMedia', (q: string) =>
      Object.defineProperty({ ...query }, 'matches', { get: () => phone && q.includes('720px') && q.includes('max-height: 500px') }),
    )
    const dock = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'pl-dock' }))
    const shape = (to: string) => act(async () => dock.setAttribute('data-shape', to))
    try {
      await shape('rest')
      await toasts()
      expect(stack().hasAttribute('data-waiting')).toBe(false)
      await shape('composer')
      expect(stack().hasAttribute('data-waiting')).toBe(true)
      // Turned to a window with room for both, it is shown, and once more waits in one without
      phone = false
      await act(async () => turned())
      expect(stack().hasAttribute('data-waiting')).toBe(false)
      phone = true
      await act(async () => turned())
      expect(stack().hasAttribute('data-waiting')).toBe(true)
      await shape('rest')
      expect(stack().hasAttribute('data-waiting')).toBe(false)
    } finally {
      dock.remove()
      vi.unstubAllGlobals()
    }
  })

  test('does not wait behind a dialog that was left open under a page, which is out of sight there with the view it was opened from', async () => {
    await toasts()
    const dialog = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'modal-overlay' }))
    try {
      await act(async () => {})
      expect(stack().hasAttribute('data-waiting')).toBe(true)
      // As React hides what a hidden view drew in the body
      dialog.style.setProperty('display', 'none', 'important')
      history.pushState(null, '', '/p/plan')
      await act(async () => void dispatchEvent(new PopStateEvent('popstate')))
      expect(stack().hasAttribute('data-waiting')).toBe(false)
    } finally {
      dialog.remove()
      history.pushState(null, '', '/')
    }
  })

  test('that comes while the tab is behind another has its time once the person is back at it', async () => {
    let seen: DocumentVisibilityState = 'hidden'
    const spy = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => seen)
    const see = (is: DocumentVisibilityState) =>
      act(async () => {
        seen = is
        document.dispatchEvent(new Event('visibilitychange'))
      })
    try {
      await toasts()
      notes = [arriving('n1', 10)]
      await toasts()
      await later(60_000)
      expect(shown()).toEqual(['The words of n1'])
      await see('visible')
      await later(5_000)
      // Behind another once more, what is left of its time waits
      await see('hidden')
      await later(60_000)
      await see('visible')
      await later(2_900)
      expect(shown()).toEqual(['The words of n1'])
      await later(200)
      expect(shown()).toEqual([])
    } finally {
      spy.mockRestore()
    }
  })

  test('with buttons, or marked to stay, is left to the bell on a paired screen nobody has used for a while, and waits in the owner’s own browser', async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
    const { startReports } = await import('./presence')
    const stop = startReports(
      async () => ({}),
      () => false,
    )
    const stays = { ...arriving('n1', 10), sticky: true }
    try {
      role = 'screen'
      notes = []
      await toasts()
      notes = [stays]
      await toasts()
      await later(4 * 60_000)
      // Somebody is at it after all, and has as long again
      window.dispatchEvent(new Event('pointerdown'))
      await later(4 * 60_000)
      expect(shown()).toEqual(['The words of n1'])
      await later(70_000)
      expect(shown()).toEqual([])
      // Not as one that anybody has seen
      expect(asked).not.toContain('notifications:seen')
      role = 'owner'
      notes = [{ ...stays, id: 'n2', text: 'The words of n2', at: stays.at + 10 }]
      await toasts()
      await later(60 * 60_000)
      expect(shown()).toEqual(['The words of n2'])
    } finally {
      role = 'owner'
      stop()
    }
  })

  test('goes after its own time, whatever arrives or goes meanwhile', async () => {
    await toasts()
    notes = [arriving('n1', 10)]
    await toasts()
    await later(3_000)
    notes = [arriving('n2', 20), arriving('n1', 10)]
    await toasts()
    await later(5_000)
    expect(shown()).toEqual(['The words of n2'])
    await later(3_000)
    expect(shown()).toEqual([])
  })

  test('of more than three at once, the newest three are shown, and an older one that goes by itself is not brought up after they have gone; one that asks something waits its turn', async () => {
    await toasts()
    notes = [5, 4, 3, 2, 1].map((n) => arriving(`n${n}`, n, n === 1 ? { buttons: [{ label: 'Fine', action: 'ok' }] } : {}))
    await toasts()
    expect(shown()).toEqual(['The words of n5', 'The words of n4', 'The words of n3'])
    await later(8_100)
    expect(shown()).toEqual(['The words of n1'])
  })

  test('one the person pressed, or put away with its cross or Escape, is no longer new in the bell; one that went by itself still is', async () => {
    const { Bell, putAwayToasts, Toasts } = await import('./notifications')
    const both = () => act(async () => root.render(createElement('div', null, createElement(Bell), createElement(Toasts))))
    const seen = () => given.filter((g) => g.name === 'notifications:seen').map((g) => (g.args as { ids: string[] }).ids)
    await both()
    notes = [4, 3, 2, 1].map((n) => arriving(`n${n}`, n, { sticky: n !== 1 }))
    await both()
    // Three are shown, and the first of them all goes to the tray untold: nobody has seen that one
    await act(async () => host.querySelector<HTMLElement>('.toast')!.click())
    expect(seen()).toEqual([['n4']])
    await act(async () => host.querySelector<HTMLElement>('.toast-close')!.click())
    expect(seen()).toEqual([['n4'], ['n3']])
    await act(async () => void putAwayToasts())
    expect(seen()).toEqual([['n4'], ['n3'], ['n2']])
    notes = [arriving('n5', 5), ...notes]
    await both()
    await later(8_100)
    expect(shown()).toEqual([])
    expect(seen()).toHaveLength(3)
  })

  test('one put away in another tab or on another screen goes from here too, and opening the notifications takes away only what goes by itself', async () => {
    const { Bell, Toasts } = await import('./notifications')
    const { learnTakes } = await import('./lib')
    const { TAKES } = await import('@it/protocol')
    const seen = () => given.filter((g) => g.name === 'notifications:seen').map(({ args }) => args)
    const key = 'a-display-key-000001'
    const both = () => act(async () => root.render(createElement('div', null, createElement(Bell), createElement(Toasts))))
    await both()
    notes = [arriving('n2', 2, { sticky: true }), arriving('n1', 1, { sticky: true })]
    await both()
    expect(shown()).toEqual(['The words of n2', 'The words of n1'])
    notes = notes.map((n) => (n.id === 'n2' ? { ...n, seen: true } : n))
    await both()
    expect(shown()).toEqual(['The words of n1'])
    notes = [arriving('n4', 4), arriving('n3', 3, { buttons: [{ label: 'Fine', action: 'ok' }] }), ...notes]
    await both()
    // A backend from before it told the two apart would count every one it is given as put away
    await act(async () => bell().click())
    expect(seen()).toEqual([{ key, ids: ['n4'] }])
    await act(async () => bell().click())
    try {
      await act(async () => learnTakes([TAKES.notificationsOpened]))
      await act(async () => bell().click())
      expect(seen()[1]).toEqual({ key, ids: ['n4', 'n3', 'n1'], opened: true })
      // As the backend then says it: only what goes by itself is seen
      notes = notes.map((n) => (n.id === 'n4' ? { ...n, seen: true } : n))
      await both()
      await act(async () => bell().click())
      expect(shown()).toEqual(['The words of n3', 'The words of n1'])
      expect(bell().textContent).toBe('2')
    } finally {
      await act(async () => learnTakes([]))
    }
  })

  test('one that goes with the keyboard in it hands it to the cross of the next, never to a button an agent wrote, and the last to the bell', async () => {
    const { Bell, say, Toasts } = await import('./notifications')
    const both = () => act(async () => root.render(createElement('div', null, createElement(Bell), createElement(Toasts))))
    await both()
    notes = [
      arriving('n3', 30, { sticky: true }),
      arriving('n2', 20, { buttons: [{ label: 'Delete them all', action: 'yes' }] }),
      arriving('n1', 10, { sticky: true }),
    ]
    await both()
    const crosses = () => [...host.querySelectorAll<HTMLButtonElement>('.toast-close')]
    const putAway = async (n: number) => {
      crosses()[n]!.focus()
      await act(async () => crosses()[n]!.click())
      return document.activeElement
    }
    // The next one, and where there is none after it the one before
    expect(await putAway(0)).toBe(crosses()[0])
    expect(shown()).toEqual(['The words of n2', 'The words of n1'])
    expect(await putAway(1)).toBe(crosses()[0])
    expect(await putAway(0)).toBe(bell())
    // One that goes by itself stays for as long as it has the keyboard it was handed
    notes = [arriving('n5', 50, { sticky: true }), arriving('n4', 40)]
    await both()
    expect(await putAway(0)).toBe(crosses()[0])
    await later(9_000)
    expect(shown()).toEqual(['The words of n4'])
    expect(await putAway(0)).toBe(bell())
    // The site's own words, whose one button takes them away
    await act(async () => say('Archived “Plan”.', 'info', { label: 'Undo', run: () => {} }))
    const undo = host.querySelector<HTMLButtonElement>('.toast-own-act')!
    undo.focus()
    await act(async () => undo.click())
    expect(document.activeElement).toBe(bell())
  })

  test('a call is not told again by a notification where it is shown, nor once the person leaves it, and is told everywhere else', async () => {
    const { Bell, Toasts } = await import('./notifications')
    const { navigate } = await import('./lib')
    const both = () => act(async () => root.render(createElement('div', null, createElement(Bell), createElement(Toasts))))
    const go = (path: string) => act(async () => navigate(path))
    const plan = { slug: 'plan', workspace: 'wkey0000aaaaaaaaaaaa', call: { slug: 'plan', workspace: 'wkey0000aaaaaaaaaaaa' } }
    // Under the bar of its page, and in the seat of the workspace that shows the page
    for (const [n, at] of [
      [1, '/p/plan'],
      [2, '/w/wkey0000aaaaaaaaaaaa'],
    ] as const) {
      await go(at)
      notes = []
      await both()
      notes = [arriving(`n${n}`, n * 10, plan)]
      await both()
      expect([shown(), bell().getAttribute('aria-label')]).toEqual([[], 'Notifications'])
      await go('/')
      expect([shown(), bell().getAttribute('aria-label')]).toEqual([[], 'Notifications, 1 new'])
    }
    // On any other page, and one from a workspace’s own call at the page it shows, which says nothing of that call
    await go('/p/plan')
    notes = [
      arriving('n4', 40, { ...plan, call: { slug: null, workspace: 'wkey0000aaaaaaaaaaaa' } }),
      arriving('n3', 30, { ...plan, call: { slug: 'bills', workspace: null } }),
    ]
    await both()
    expect(shown()).toEqual(['The words of n4', 'The words of n3'])
    await go('/')
  })

  test('the site’s own words stay as long as they take to read, and the same words said again stand there once, with their whole time again', async () => {
    const { say } = await import('./notifications')
    const { NOT_YET_REVOKED } = await import('./lib')
    const own = () => [...host.querySelectorAll('.toast--own')].map((t) => t.textContent)
    await toasts()
    await act(async () => say('Link copied'))
    await later(2_000)
    await act(async () => say('Link copied'))
    expect(own()).toEqual(['Link copied'])
    await later(2_000)
    expect(own()).toEqual(['Link copied'])
    await later(700)
    expect(own()).toEqual([])
    // A sentence of more than twenty words, which 2.6 seconds were too short for
    await act(async () => say(NOT_YET_REVOKED))
    await later(6_500)
    expect(own()).toEqual([NOT_YET_REVOKED])
    await later(2_000)
    expect(own()).toEqual([])
  })

  test('that presses wait for It is said once for all of them, and no longer than the last of them waits', async () => {
    const { connectionBy, orWaits, WAITS } = await import('./notifications')
    const own = () => [...host.querySelectorAll('.toast--own')].map((t) => t.textContent)
    const done: (() => void)[] = []
    const press = () => void orWaits(new Promise<void>((r) => done.push(r)))
    await toasts()
    connectionBy(() => false)
    try {
      for (let n = 0; n < 3; n++) press()
      await later(900)
      expect(own()).toEqual([WAITS])
      await act(async () => done[0]!())
      await act(async () => done[2]!())
      expect(own()).toEqual([WAITS])
      await act(async () => done[1]!())
      expect(own()).toEqual([])
    } finally {
      connectionBy(() => true)
    }
  })

  test('what is asked for now or not at all is said to be on its way once it has not been answered for a few seconds, and never to be done later', async () => {
    const { ASKED_NOW, connectionBy, orWaits } = await import('./notifications')
    const own = () => [...host.querySelectorAll('.toast--own .toast-text')].map((t) => t.textContent)
    let answered!: () => void
    await toasts()
    try {
      connectionBy(() => false)
      void orWaits(new Promise<void>((r) => (answered = r)), { now: true })
      await later(900)
      expect(own()).toEqual([])
      await later(3_500)
      expect(own()).toEqual([ASKED_NOW])
      await act(async () => answered())
      expect(own()).toEqual([])
    } finally {
      connectionBy(() => true)
    }
  })

  test('what is pressed is said to wait at once where there is no connection, and within a few seconds over one that says it is there and carries nothing', async () => {
    const { connectionBy, orWaits, UNANSWERED, WAITS } = await import('./notifications')
    const own = () => [...host.querySelectorAll('.toast--own .toast-text')].map((t) => t.textContent)
    const never = () => void orWaits(new Promise(() => {}))
    await toasts()
    try {
      connectionBy(() => false)
      never()
      await later(850)
      expect(own()).toEqual([WAITS])
      await later(7_000)
      connectionBy(() => true)
      never()
      await later(3_900)
      expect(own()).toEqual([])
      await later(200)
      expect(own()).toEqual([UNANSWERED])
      await later(7_000)
      // Answered in time, and what waits for the person's own answer in the browser, are said nothing of
      await orWaits(Promise.resolve())
      void orWaits(new Promise(() => {}), { asksPerson: true })
      await later(7_000)
      expect(own()).toEqual([])
    } finally {
      connectionBy(() => true)
    }
  })

  test('Ctrl Z does the Undo that is there last, from anywhere on the site but a field and what is open over it, and nothing where there is none', async () => {
    const { say } = await import('./notifications')
    await toasts()
    const field = document.body.appendChild(document.createElement('input'))
    const pressed = async (more: KeyboardEventInit = { ctrlKey: true }) => {
      const e = new KeyboardEvent('keydown', { key: 'z', bubbles: true, cancelable: true, ...more })
      await act(async () => void document.activeElement!.dispatchEvent(e))
      return e.defaultPrevented
    }
    const undone: string[] = []
    const archive = (name: string) => act(async () => say(`Archived “${name}”.`, 'info', { label: 'Undo', run: () => void undone.push(name) }))
    try {
      expect(await pressed()).toBe(false)
      await archive('Plan')
      await archive('Notes')
      const undo = host.querySelector('.toast-own-act')!
      expect([undo.textContent, undo.getAttribute('title'), undo.getAttribute('aria-keyshortcuts')]).toEqual(['Undo', 'Undo (Ctrl Z)', 'Control+Z'])
      field.focus()
      expect(await pressed()).toBe(false)
      field.blur()
      expect([await pressed({}), await pressed({ ctrlKey: true, shiftKey: true })]).toEqual([false, false])
      expect(undone).toEqual([])
      expect([await pressed(), undone]).toEqual([true, ['Notes']])
      expect([await pressed(), undone]).toEqual([true, ['Notes', 'Plan']])
      expect([await pressed(), host.querySelector('.toast-own-act')]).toEqual([false, null])
      // What has something else to do about it is not undone
      await act(async () => say('Gone.', 'info', { label: 'Copy what you typed', run: () => void undone.push('copy') }))
      expect([await pressed(), undone.length]).toEqual([false, 2])
    } finally {
      field.remove()
    }
  })

  test('the site’s own words with something to do stay while the keys or the pointer are on them', async () => {
    const { say } = await import('./notifications')
    await toasts()
    await act(async () => say('Archived', 'info', { label: 'Undo', run: () => {} }))
    const undo = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Undo')
    await act(async () => undo()!.focus())
    await later(20_000)
    expect(undo()).toBeDefined()
    await act(async () => undo()!.blur())
    await later(6_900)
    expect(undo()).toBeDefined()
    await later(200)
    expect(undo()).toBeUndefined()
    // And the pointer
    await act(async () => say('Archived', 'info', { label: 'Undo', run: () => {} }))
    await act(
      async () =>
        void undo()!
          .closest('.toast')!
          .dispatchEvent(new PointerEvent('pointerover', { bubbles: true })),
    )
    await later(20_000)
    expect(undo()).toBeDefined()
  })
})
