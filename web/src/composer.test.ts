// The pill and the composer in a stand-in browser with a stand-in backend. The pill at rest says
// "Make something new" or the draft that was left, with the plus that attaches files, the counts of
// what needs the person and what is at work, what a start would run with, and the key that opens
// it; it changes shape into the composer and back. Open, it is the composer: Enter starts with the
// choices as they stand, Shift and Enter is a new line, Ctrl and Enter starts and asks for the page
// to be opened, Tab goes round what is in it, and Escape closes a menu first and then the
// composer, which keeps the draft. Every choice is made in a menu, which offers only what can be started and says
// of the rest what is true of it at its row's edge. A model whose app is on another machine moves
// the run there and says so with a way back. Every choice but the screen is remembered. Files go
// with a start in the backend's five steps under one start id, long pasted text becomes a file, a
// refusal is said in the composer, and a failed start opens it filled in.
import { getFunctionName } from 'convex/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

/** When the machines, the folders and the screens below were heard from last: as each test begins, however long the ones before it took. */
let NOW = Date.now()
const asked: { name: string; args: Record<string, unknown> }[] = []
let answer: (name: string, args: Record<string, unknown>) => Promise<unknown> = async () => ({ key: 'wabcdefghijklmnop' })
const call = async (fn: unknown, args: Record<string, unknown>) => {
  const name = getFunctionName(fn as never)
  asked.push({ name, args })
  return answer(name, args)
}
/** Whether the stand-in backend can be reached. */
let online = true
vi.mock('convex/react', () => ({
  useConvex: () => ({ mutation: call, action: call, query: call, connectionState: () => ({ isWebSocketConnected: online }) }),
  useMutation: (fn: unknown) => (args: Record<string, unknown>) => call(fn, args),
  // The models each machine offers are asked for by themselves; nothing else is asked here
  useQuery: (fn: unknown, args: unknown) => (args !== 'skip' && getFunctionName(fn as never) === 'machines:models' ? offers : undefined),
}))
/** What the backend says each machine offers, or nothing while that is on its way. */
let offers: { id: string; startModels: Record<string, unknown> }[] | undefined
/** What the stand-in backend says it takes: files with a start, and a screen to show it on. */
let takes = true
vi.mock('./lib', async (original) => ({
  ...(await original<typeof import('./lib')>()),
  displayKey: () => 'display-key-0000000000',
  useBackendTakes: () => takes,
  backendTakes: () => takes,
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const machine = {
  id: 'm1',
  name: 'studio',
  lastSeenAt: NOW,
  connectorVersion: '0.2.0',
  runsIt: true,
  harnesses: [
    { id: 'claude-code', version: '2.1.4', addon: 'connected' },
    { id: 'codex', version: '0.167.0', addon: 'connected' },
    { id: 'pi', version: '0.31', addon: 'too_old', detail: 'Pi 0.31 is too old for It.' },
    { id: 'hermes', version: '0.24.0', addon: 'connected' },
  ],
  wanted: ['claude-code', 'codex', 'pi', 'hermes'],
  starts: ['claude-code', 'codex', 'pi', 'hermes'],
  folders: [{ path: '~/code/it-site', name: 'it-site', at: NOW }],
  startModels: {
    'claude-code': {
      models: [
        { id: 'opus', label: 'Claude Opus 5.5' },
        { id: 'sonnet', label: 'Claude Sonnet 5.5' },
      ],
      efforts: ['low', 'high', 'max'],
    },
    codex: { models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' }], efforts: ['low', 'high'] },
  },
}
/** A second machine, which alone has OpenCode. */
const laptop = {
  ...machine,
  id: 'm2',
  name: 'laptop',
  runsIt: false,
  harnesses: [
    { id: 'claude-code', version: '2.1.4', addon: 'connected' },
    { id: 'opencode', version: '1.4', addon: 'connected' },
  ],
  wanted: ['claude-code', 'opencode'],
  starts: ['claude-code', 'opencode'],
  folders: [{ path: '/Users/ana/notes', name: 'notes', at: NOW }],
  startModels: { 'claude-code': machine.startModels['claude-code'] },
}
const screen = (over: Record<string, unknown>) => ({
  here: false,
  kind: 'computer',
  viewport: null,
  paired: true,
  lastSeenAt: NOW,
  awakeUntil: null,
  shows: null,
  lockedTo: null,
  ...over,
})
const SCREENS = [
  screen({ id: 'd-here', name: 'Desk', here: true }),
  screen({ id: 'd-tv', name: 'TV' }),
  screen({ id: 'd-tablet', name: 'Desk tablet', lockedTo: { slug: 'brief', title: 'Brief', workspace: null } }),
  screen({ id: 'd-old', name: 'Old laptop', paired: false }),
]

let root: Root
let host: HTMLElement
const started: [string, boolean][] = []
async function shown(machines: unknown[] = [machine], screens: unknown[] = SCREENS, more: { working?: number; onWorking?: () => void } = {}) {
  const { Pill } = await import('./pill')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () =>
    root.render(
      createElement(Pill, {
        machines: machines as never,
        screens: screens as never,
        now: Date.now(),
        ...more,
        onStarted: (key, open) => void started.push([key, open]),
      }),
    ),
  )
}
const settle = (ms = 30) => act(async () => new Promise((r) => setTimeout(r, ms)))
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click())
const rest = () => host.querySelector('.pl-words') as HTMLButtonElement | null
/** What the composer says aloud, from the region of its own that is there before there is anything to say. */
const aloud = () => host.querySelector('.cp > [role="status"]')!.textContent
/** The words the pill says at rest, as they are drawn, and its name as the keyboard and a reader of the screen have it. */
const restSays = () => host.querySelector('.pl-say')?.textContent ?? null
const restName = () => rest()?.getAttribute('aria-label') ?? null
const composer = () => host.querySelector('.cp') as HTMLElement | null
/** An input method's own keys: as most browsers say them, and as Safari says the Enter that ended a word. */
const INPUT_METHOD: KeyboardEventInit[] = [{ isComposing: true }, { keyCode: 229 }]
const area = () => host.querySelector('.cp-words') as HTMLTextAreaElement
const open = async () => {
  await click(rest())
  await settle(0)
}
async function type(text: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  await act(async () => {
    set.call(area(), text)
    area().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function key(on: Element, k: string, more: KeyboardEventInit = {}) {
  let event!: KeyboardEvent
  await act(async () => {
    event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more })
    on.dispatchEvent(event)
  })
  return event
}
const starts = () => asked.filter((a) => a.name === 'workspaces:start')
const control = (name: string) => host.querySelector(`.cp [data-menu="${name}"]`) as HTMLButtonElement | null
const pop = () => document.querySelector('.pop') as HTMLElement | null
const rows = () => [...(pop()?.querySelectorAll<HTMLElement>('[data-row]') ?? [])]
const row = (text: string) => rows().find((r) => r.querySelector('.pop-name')?.textContent === text) as HTMLElement
const said = (r: HTMLElement) => [r.querySelector('.pop-name')?.textContent, r.querySelector('small')?.textContent ?? null]
const side = (name: string) => pop()!.querySelector(`.pop-side-b[aria-label="${name}"]`) as HTMLButtonElement
async function field(text: string) {
  const f = pop()!.querySelector('input') as HTMLInputElement
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    set.call(f, text)
    f.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return f
}
const kept = () => JSON.parse(localStorage.getItem('it.start.choices') ?? '{}')
/** A control's name as a reader of the screen and a voice have it: the words of what `aria-labelledby` names, in turn, or else its `aria-label`. */
const nameOf = (el: Element) => {
  const by = el.getAttribute('aria-labelledby')
  return by
    ? by
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ')
    : el.getAttribute('aria-label')
}
/** Files dropped anywhere on the page, as a browser gives them. */
async function drop(files: File[]) {
  const dataTransfer = { types: ['Files'], files, items: files.map(() => ({ webkitGetAsEntry: () => ({ isDirectory: false }) })), dropEffect: 'none' }
  await act(async () => {
    for (const kind of ['dragenter', 'dragover', 'drop']) {
      const e = new Event(kind, { bubbles: true, cancelable: true })
      Object.defineProperty(e, 'dataTransfer', { value: dataTransfer })
      document.body.dispatchEvent(e)
    }
  })
}
/** A file of a given size, which holds a few bytes but says it is as large as asked. */
function sized(name: string, size: number, type = 'application/octet-stream'): File {
  const f = new File(['x'], name, { type })
  Object.defineProperty(f, 'size', { value: size })
  return f
}
const chips = () => [...host.querySelectorAll('.cp-att b')].map((n) => n.textContent)

beforeEach(async () => {
  NOW = Date.now()
  for (const m of [machine, laptop]) {
    m.lastSeenAt = NOW
    for (const f of m.folders) f.at = NOW
  }
  for (const s of SCREENS) s.lastSeenAt = NOW
  asked.length = 0
  started.length = 0
  localStorage.clear()
  takes = true
  offers = []
  online = true
  history.replaceState(null, '', '/')
  answer = async () => ({ key: 'wabcdefghijklmnop' })
  // The draft is kept for as long as the tab is open, so each test lets go of the one before
  const { changeDraft } = await import('./attach')
  changeDraft('it:new', () => ({ text: '', files: [], failed: null }))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('the pill at rest', () => {
  test('says what it is for, with the plus that attaches files, what a start would run with, and the key that opens it', async () => {
    await shown()
    const pill = host.querySelector('.pl') as HTMLElement
    expect(pill.dataset.shape).toBe('rest')
    expect([...pill.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Attach files', 'Make something new'])
    expect(restSays()).toBe('Make something new')
    const who = host.querySelector('.pl-who')!
    expect(who.textContent).toBe('Claude Code · studio')
    expect(rest()!.getAttribute('aria-describedby')).toBe(who.id)
    expect(host.querySelector('.pl-key')!.textContent).toBe('/')
    expect(composer()).toBeNull()
    expect(host.querySelector('.pl-veil')).toBeNull()
  })

  test('counts nothing while no page needs the person and none is at work, and what is at work shows those pages', async () => {
    await shown()
    expect(host.querySelector('.pl-live')).toBeNull()
    act(() => root.unmount())
    host.remove()
    const shows = vi.fn()
    await shown([machine], SCREENS, { working: 2, onWorking: shows })
    const working = host.querySelector('.pl-working') as HTMLButtonElement
    expect(working.textContent).toBe('2 working')
    expect(working.getAttribute('aria-label')).toBe('2 working. Show them')
    await click(working)
    expect(shows).toHaveBeenCalledOnce()
    expect(composer()).toBeNull()
  })

  test('the plus at rest opens the composer and the browser’s chooser of files at once', async () => {
    await shown()
    const chooser = host.querySelector('input[type="file"]') as HTMLInputElement
    const pressed = vi.spyOn(chooser, 'click')
    await click(host.querySelector('.pl-add'))
    expect(pressed).toHaveBeenCalledOnce()
    expect(composer()).not.toBeNull()
    expect(document.activeElement).toBe(area())
  })

  test('files left in it without a word are a draft too, said by how many they are', async () => {
    const { changeDraft } = await import('./attach')
    const picked = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `f${i}`, file: new File(['x'], `${i}.txt`, { type: 'text/plain' }) }))
    changeDraft('it:new', () => ({ text: '', files: picked(1), failed: null }))
    await shown()
    expect([restSays(), restName()]).toEqual(['Draft1 file', 'Draft: 1 file'])
    await act(async () => changeDraft('it:new', (d) => ({ ...d, files: picked(3) })))
    expect([restSays(), restName()]).toEqual(['Draft3 files', 'Draft: 3 files'])
    // Where there are words, they are what is said
    await act(async () => changeDraft('it:new', (d) => ({ ...d, text: 'Compare these' })))
    expect(restName()).toBe('Draft: Compare these')
  })

  test('with a backend that takes no files it has no plus, and says nothing of dropping one', async () => {
    takes = false
    await shown()
    expect(host.querySelector('.pl-add')).toBeNull()
    expect(host.querySelector('input[type="file"]')).toBeNull()
  })

  test('its words change now and then, by turns, and never while a draft is there or the system asks for stillness', async () => {
    vi.useFakeTimers()
    try {
      await shown()
      const now = () => host.querySelector('.pl-say > span') as HTMLElement
      expect(restSays()).toBe('Make something new')
      await act(async () => void vi.advanceTimersByTime(4600))
      expect(now().dataset.turning).toBe('out')
      await act(async () => void vi.advanceTimersByTime(460))
      expect(restSays()).toBe('Fix it, plan it, write it, watch it')
      await act(async () => void vi.advanceTimersByTime(4600 + 460))
      expect(restSays()).toBe('Drop a file here to start from it')
      await act(async () => void vi.advanceTimersByTime(4600 + 460))
      expect(restSays()).toBe('Make something new')
      // Its name stays what it is for, whatever it says
      expect(restName()).toBe('Make something new')
    } finally {
      vi.useRealTimers()
    }
    act(() => root.unmount())
    host.remove()
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener() {}, removeEventListener() {} }))
    vi.useFakeTimers()
    try {
      await shown()
      await act(async () => void vi.advanceTimersByTime(20_000))
      expect(restSays()).toBe('Make something new')
    } finally {
      vi.useRealTimers()
    }
  })

  test('pressed, it becomes the composer in its own place, with the keyboard in the words and what is behind it dimmed', async () => {
    await shown()
    await open()
    expect((host.querySelector('.pl') as HTMLElement).dataset.shape).toBe('composer')
    expect(composer()!.getAttribute('role')).toBe('dialog')
    expect(document.activeElement).toBe(area())
    expect(area().placeholder).toBe('Make something new')
    expect(host.querySelector('.pl-veil')).not.toBeNull()
    expect(rest()).toBeNull()
  })

  test('says the draft that was left, on one line, and the composer opens with it', async () => {
    await shown()
    await open()
    await type('Lay out three looks\nfor the home page')
    await key(area(), 'Escape')
    expect(composer()).toBeNull()
    expect(restSays()).toBe('DraftLay out three looks for the home page')
    expect(restName()).toBe('Draft: Lay out three looks for the home page')
    expect(host.querySelector('.pl-say [data-draft]')).not.toBeNull()
    await settle()
    expect(document.activeElement).toBe(rest())
    await open()
    expect(area().value).toBe('Lay out three looks\nfor the home page')
    // Drawn again from nothing, as when Pages is left and come back to, it still has it
    act(() => root.unmount())
    host.remove()
    await shown()
    expect(restName()).toBe('Draft: Lay out three looks for the home page')
  })

  test('lets go of the draft when this browser lets go of what it keeps for the person', async () => {
    const { forgetAll } = await import('./lib')
    await shown()
    await open()
    await type('Something of my own')
    await key(area(), 'Escape')
    await act(async () => forgetAll('user-1'))
    expect(restSays()).toBe('Make something new')
  })

  test('asked from elsewhere on Pages, it opens with the letter that was typed, or with words added to the draft on a line of their own', async () => {
    const { openPill } = await import('./pill')
    await shown()
    await act(async () => openPill({ typed: 'm' }))
    expect(area().value).toBe('m')
    await act(async () => openPill({ words: 'a chessboard' }))
    expect(area().value).toBe('m\na chessboard')
    expect(starts()).toHaveLength(0)
  })
  test('closed with Escape, it keeps the keys, and a letter typed on it opens the composer with the draft and that letter', async () => {
    await shown()
    await open()
    await type('Make me a dashboard')
    await key(area(), 'Escape')
    expect(composer()).toBeNull()
    expect(document.activeElement).toBe(rest())
    // Neither a key held with Ctrl nor one an input method is still composing opens it
    expect((await key(rest()!, 'x', { ctrlKey: true })).defaultPrevented).toBe(false)
    expect((await key(rest()!, 'x', { isComposing: true })).defaultPrevented).toBe(false)
    expect(composer()).toBeNull()
    const typed = await key(rest()!, 'x')
    expect(typed.defaultPrevented).toBe(true)
    await settle(0)
    expect(area().value).toBe('Make me a dashboardx')
    expect(document.activeElement).toBe(area())
    expect(starts()).toHaveLength(0)
  })
})

describe('how it moves', () => {
  /** Draws the pill at the size each shape has, as a browser would, and records what is animated on it. */
  function drawn(sizes: Record<string, [number, number]> = { rest: [700, 58], composer: [820, 227], room: [1120, 786], window: [760, 358] }) {
    const animated: { el: Element; frames: Keyframe[]; options: KeyframeAnimationOptions }[] = []
    const proto = HTMLElement.prototype as unknown as Record<string, unknown>
    proto.animate = function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
      animated.push({ el: this, frames, options })
      return { id: '', cancel() {}, set onfinish(_: unknown) {} }
    }
    proto.getAnimations = () => []
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const [w, h] = this.classList.contains('pl') ? (sizes[this.dataset.shape ?? ''] ?? [0, 0]) : [0, 0]
      return new DOMRect(0, 0, w, h)
    })
    return animated
  }
  afterEach(() => {
    const proto = HTMLElement.prototype as unknown as Record<string, unknown>
    delete proto.animate
    delete proto.getAnimations
    vi.restoreAllMocks()
  })
  const morphs = (animated: ReturnType<typeof drawn>) =>
    animated
      .filter((a) => a.el.classList.contains('pl') && 'height' in (a.frames[0] ?? {}))
      .map((a) => [a.frames[0]!.width, a.frames[0]!.height, a.frames[1]!.width, a.frames[1]!.height])

  test('the pill grows into the composer and shrinks back into itself, over 360 ms as the prototype eases it', async () => {
    const animated = drawn()
    await shown()
    await open()
    expect(morphs(animated)).toEqual([['700px', '58px', '820px', '227px']])
    expect(animated[0]!.options).toEqual({ duration: 360, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' })
    await click(host.querySelector('[aria-label="More room"]'))
    await click(host.querySelector('[aria-label="Less room"]'))
    await key(area(), 'Escape')
    expect(morphs(animated)).toEqual([
      ['700px', '58px', '820px', '227px'],
      ['820px', '227px', '1120px', '786px'],
      ['1120px', '786px', '820px', '227px'],
      ['820px', '227px', '700px', '58px'],
    ])
    expect((host.querySelector('.pl') as HTMLElement).dataset.shape).toBe('rest')
  })

  test('what is typed as it grows lands in the words, from the first key', async () => {
    drawn()
    await shown()
    const { openPill } = await import('./pill')
    await act(async () => openPill({ typed: 'p' }))
    // The change of shape has only begun: the keys are in the words already
    expect(document.activeElement).toBe(area())
    await type('plan it')
    expect(area().value).toBe('plan it')
  })

  test('the dim comes and goes, and is gone a quarter of a second after the composer closed', async () => {
    drawn()
    await shown()
    await open()
    const veil = () => host.querySelector('.pl-veil')
    expect(veil()!.hasAttribute('data-going')).toBe(false)
    // Its time passes only as it is told to here: on a slow computer it could be gone before it was looked at
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await key(area(), 'Escape')
      expect(veil()!.hasAttribute('data-going')).toBe(true)
      // As it goes it takes a press and does nothing with it
      await click(veil())
      expect(composer()).toBeNull()
      await act(async () => void vi.advanceTimersByTime(250))
      expect(veil()!.hasAttribute('data-going')).toBe(true)
      await act(async () => void vi.advanceTimersByTime(50))
      expect(veil()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  test('where the system asks for stillness, nothing changes shape, the dim goes at once and nothing shakes', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener() {}, removeEventListener() {} }))
    const animated = drawn()
    await shown()
    await open()
    await key(area(), 'Enter')
    await key(area(), 'Escape')
    expect(animated).toEqual([])
    expect(host.querySelector('.pl-veil')).toBeNull()
    expect((host.querySelector('.pl') as HTMLElement).dataset.shape).toBe('rest')
  })

  test('Enter with nothing written shakes the pill and starts nothing', async () => {
    const animated = drawn()
    await shown()
    await open()
    await key(area(), 'Enter')
    await click(host.querySelector('.cp-send'))
    const shakes = animated.filter((a) => String(a.frames[1]?.transform).startsWith('translateX'))
    expect(shakes).toHaveLength(2)
    expect(starts()).toHaveLength(0)
  })

  test('each menu opens 8 pixels above the control that opened it, or under it where there is no room above, and closes as the page scrolls its control away', async () => {
    drawn()
    const tall = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!
    const wide = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 200 })
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 280 })
    try {
      await shown()
      await open()
      const at = (el: Element | null, x: number, y: number, w: number) =>
        vi.spyOn(el as HTMLElement, 'getBoundingClientRect').mockReturnValue(new DOMRect(x, y, w, 36))
      at(control('asks'), 500, 700, 120)
      await click(control('asks'))
      expect([pop()!.style.left, pop()!.style.top]).toEqual(['500px', `${700 - 200 - 8}px`])
      await key(document.activeElement!, 'Escape')
      // The screen's menu is placed by the right edge of its control
      at(control('show'), 900, 700, 100)
      await click(control('show'))
      expect([pop()!.style.left, pop()!.style.top]).toEqual([`${1000 - 280}px`, '492px'])
      await key(document.activeElement!, 'Escape')
      at(control('machine'), 40, 100, 80)
      await click(control('machine'))
      expect([pop()!.style.left, pop()!.style.top]).toEqual(['40px', `${100 + 36 + 6}px`])
      // A scroll in it, or one that leaves its control where it is, closes nothing
      await act(async () => void pop()!.dispatchEvent(new Event('scroll')))
      await act(async () => void document.body.dispatchEvent(new Event('scroll')))
      expect(pop()).not.toBeNull()
      // The glass that grows into the composer is scrolled by the browser as it clips: its control is on its way, and the menu goes with it
      const glass = control('machine')!.closest<HTMLElement>('.pl')!
      glass.style.overflowY = 'hidden'
      at(control('machine'), 100, 100, 80)
      await act(async () => void glass.dispatchEvent(new Event('scroll')))
      expect(pop()?.style.left).toBe('100px')
      // And the grid under the composer moves none of its controls as it scrolls, though they are on their way meanwhile
      const dock = glass.closest<HTMLElement>('.pl-dock')!
      dock.style.position = 'absolute'
      at(control('machine'), 120, 100, 80)
      await act(async () => void document.body.dispatchEvent(new Event('scroll')))
      expect(pop()).not.toBeNull()
      dock.style.position = ''
      // One that takes its control away closes it, which would hang over something else
      at(control('machine'), 40, 300, 80)
      await act(async () => void document.body.dispatchEvent(new Event('scroll')))
      expect(pop()).toBeNull()
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', tall)
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', wide)
    }
  })

  test('where a tablet’s keyboard lies over the window, a menu is in what is left in view, and goes with its control as the keyboard does', async () => {
    drawn()
    const tall = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 200 })
    vi.stubGlobal('innerHeight', 768)
    // A keyboard 400 tall, which leaves 368 of the window in view
    const view = Object.assign(new EventTarget(), { height: 368, scale: 1, offsetTop: 0 })
    vi.stubGlobal('visualViewport', view)
    try {
      await shown()
      await open()
      const at = (y: number) => vi.spyOn(control('asks') as HTMLElement, 'getBoundingClientRect').mockReturnValue(new DOMRect(500, y, 120, 36))
      // With no room over its control or under it, it ends over the keyboard and not behind it
      at(150)
      await click(control('asks'))
      expect(pop()!.style.top).toBe(`${368 - 200 - 8}px`)
      // The keys went to one of its rows, so the keyboard goes, which changes what is in view and not the window
      at(650)
      view.height = 768
      await act(async () => void view.dispatchEvent(new Event('resize')))
      expect(pop()!.style.top).toBe(`${650 - 200 - 8}px`)
      // Its control was not scrolled away by that, and a scroll that moves nothing closes nothing
      await act(async () => void document.body.dispatchEvent(new Event('scroll')))
      expect(pop()).not.toBeNull()
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', tall)
      vi.unstubAllGlobals()
    }
  })
})

describe('the composer’s keys', () => {
  test('Enter starts with the choices as they stand, clears the draft, and says which page was made', async () => {
    await shown()
    await open()
    await type('Make me a dashboard')
    await key(area(), 'Enter')
    await settle()
    expect(starts()).toHaveLength(1)
    expect(starts()[0]!.args).toMatchObject({
      machineId: 'm1',
      harness: 'claude-code',
      folder: '~/code/it-site',
      mode: 'auto',
      prompt: 'Make me a dashboard',
      displayKey: 'display-key-0000000000',
    })
    expect(String(starts()[0]!.args.clientId)).toMatch(/^start-[0-9a-f]{24}$/)
    // The app's own model and effort, and this screen, are each sent as nothing
    for (const unsaid of ['via', 'model', 'effort', 'showOn']) expect(starts()[0]!.args[unsaid]).toBeUndefined()
    expect(started).toEqual([['wabcdefghijklmnop', false]])
    expect(composer()).toBeNull()
    expect(restSays()).toBe('Make something new')
  })

  test('Shift and Enter is a new line, Ctrl or ⌘ and Enter starts and asks for the page to be opened, and nothing typed starts nothing', async () => {
    await shown()
    await open()
    await key(area(), 'Enter')
    await click(host.querySelector('.cp-send'))
    expect(starts()).toHaveLength(0)
    expect(host.querySelector('.cp-send')!.getAttribute('aria-disabled')).toBe('true')
    await type('two')
    expect(host.querySelector('.cp-send')!.getAttribute('aria-disabled')).toBe('false')
    await key(area(), 'Enter', { shiftKey: true })
    expect(starts()).toHaveLength(0)
    await key(area(), 'Enter', { ctrlKey: true })
    await settle()
    expect(started).toEqual([['wabcdefghijklmnop', true]])
    await open()
    await type('three')
    await key(area(), 'Enter', { metaKey: true })
    await settle()
    expect(started[1]).toEqual(['wabcdefghijklmnop', true])
  })

  test('Escape closes an open menu first and gives the keys back to the words, and then closes the composer', async () => {
    await shown()
    await open()
    await type('Make me a dashboard')
    await click(control('asks'))
    expect(pop()).not.toBeNull()
    expect(control('asks')!.getAttribute('aria-expanded')).toBe('true')
    const first = await key(document.activeElement!, 'Escape')
    expect(first.defaultPrevented).toBe(true)
    expect(pop()).toBeNull()
    expect(composer()).not.toBeNull()
    expect(document.activeElement).toBe(area())
    const second = await key(area(), 'Escape')
    expect(second.defaultPrevented).toBe(true)
    expect(composer()).toBeNull()
    expect(restName()).toBe('Draft: Make me a dashboard')
    // A third is no longer the pill's: it is left for the search, or for nothing
    const third = await key(rest()!, 'Escape')
    expect(third.defaultPrevented).toBe(false)
  })

  test('Tab and Shift and Tab go round what is in the composer, and never to the page behind it', async () => {
    const behind = document.body.appendChild(document.createElement('button'))
    try {
      await shown()
      await open()
      const all = [...composer()!.querySelectorAll<HTMLElement>('button, textarea')]
      const first = all[0]!
      const last = all.at(-1)!
      expect(nameOf(first)).toBe('More room')
      expect(nameOf(last)).toBe('Show on: this screen')
      act(() => last.focus())
      const out = await key(last, 'Tab')
      expect(out.defaultPrevented).toBe(true)
      expect(document.activeElement).toBe(first)
      await key(first, 'Tab', { shiftKey: true })
      expect(document.activeElement).toBe(last)
      act(() => area().focus())
      await key(area(), 'Tab')
      expect(document.activeElement).toBe(all[all.indexOf(area()) + 1])
      expect(document.activeElement).not.toBe(behind)
    } finally {
      behind.remove()
    }
  })

  test('More room is kept from one opening to the next', async () => {
    await shown()
    await open()
    await click(host.querySelector('[aria-label="More room"]'))
    await key(area(), 'Escape')
    await open()
    expect((host.querySelector('.pl') as HTMLElement).dataset.shape).toBe('room')
    await click(host.querySelector('[aria-label="Less room"]'))
  })

  test('the marks at its corner give it more room and close it', async () => {
    await shown()
    await open()
    await click(host.querySelector('[aria-label="More room"]'))
    expect((host.querySelector('.pl') as HTMLElement).dataset.shape).toBe('room')
    expect(composer()!.dataset.big).toBe('')
    await click(host.querySelector('[aria-label="Less room"]'))
    expect((host.querySelector('.pl') as HTMLElement).dataset.shape).toBe('composer')
    await click(host.querySelector('[aria-label="Close"]'))
    expect(composer()).toBeNull()
  })

  test('with more room the words fill the sheet, and are given their height again in the small size', async () => {
    await shown()
    await open()
    const tall = vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockReturnValue(120)
    await type('one\ntwo\nthree\nfour')
    expect(area().style.height).toBe('120px')
    await click(host.querySelector('[aria-label="More room"]'))
    expect(area().style.height).toBe('')
    await click(host.querySelector('[aria-label="Less room"]'))
    expect(area().style.height).toBe('120px')
    tall.mockRestore()
  })

  test('a press on what is behind it closes it, and a press that closed a menu closes nothing else', async () => {
    await shown()
    await open()
    await click(control('asks'))
    // The press lands on the dimmed page: it closes the menu, and the composer stays
    await act(async () => {
      host.querySelector('.pl-veil')!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(pop()).toBeNull()
    await click(host.querySelector('.pl-veil'))
    expect(composer()).not.toBeNull()
    await settle(450)
    await click(host.querySelector('.pl-veil'))
    expect(composer()).toBeNull()
  })
})

describe('what the composer lays out', () => {
  test('the box row is the plus, the model, how it asks and send, and the thin row the machine, the folder and the screen, each named with what is chosen', async () => {
    await shown()
    await open()
    expect([...host.querySelectorAll('.cp-row button')].map(nameOf)).toEqual(['Add', 'Model: Claude Code’s default', 'How it asks: Auto', 'Start'])
    expect([...host.querySelectorAll('.cp-where button')].map(nameOf)).toEqual(['Machine: studio', 'Folder: ~/code/it-site', 'Show on: this screen'])
    expect(control('model')!.textContent).toBe('Claude Code’s default')
    expect(control('asks')!.textContent).toBe('Auto')
    expect(control('machine')!.textContent).toBe('studio')
    expect(control('folder')!.textContent).toBe('~/code/it-site')
    expect(control('show')!.textContent).toBe('this screen')
    // "Show on" is the only label in the thin row
    expect([...host.querySelectorAll('.cp-where .cp-label')].map((l) => l.textContent)).toEqual(['Show on'])
  })

  test('the model is said in weight with its effort beside it', async () => {
    localStorage.setItem('it.start.choices', JSON.stringify({ model: { 'claude-code': 'opus' }, effort: { 'claude-code': 'high' } }))
    await shown()
    await open()
    expect(control('model')!.querySelector('b')!.textContent).toBe('Opus 5.5')
    expect(control('model')!.querySelector('.cp-eff')!.textContent).toBe('High')
  })

  test('with a backend that takes no files and no screen, it offers neither', async () => {
    takes = false
    await shown()
    await open()
    expect(control('plus')).toBeNull()
    expect(control('show')).toBeNull()
    await drop([new File(['x'], 'a.txt')])
    expect(chips()).toEqual([])
  })
})

describe('the model', () => {
  test('its side list is the favourites and each agent app, with what is true of one that cannot be started at its edge', async () => {
    await shown([machine, laptop])
    await open()
    await click(control('model'))
    expect(
      [...pop()!.querySelectorAll('.pop-side-b')].map((b) => [b.querySelector('span:not(.cp-mk)')?.textContent, b.querySelector('small')?.textContent ?? null]),
    ).toEqual([
      ['Favourites', null],
      ['Claude Code', null],
      ['Codex', null],
      ['Pi', 'too old'],
      ['Hermes Agent', null],
      // Only the laptop has it
      ['OpenCode', 'laptop'],
    ])
    expect(side('Claude Code').getAttribute('aria-pressed')).toBe('true')
    expect(side('Pi').getAttribute('aria-disabled')).toBe('true')
    // It has no heading, and no description of a model
    expect(pop()!.querySelector('h1, h2, h3, h4, p')).toBeNull()
    // One that cannot be started is never shown as the app in view
    await click(side('Pi'))
    expect(side('Claude Code').getAttribute('aria-pressed')).toBe('true')
  })

  test('lists the app’s own default and its models, each with a star, and the efforts as one row', async () => {
    await shown()
    await open()
    await click(control('model'))
    expect(rows().map((r) => r.textContent)).toEqual(['Claude Code’s default', 'Opus 5.5', 'Sonnet 5.5'])
    expect(row('Claude Code’s default').getAttribute('aria-checked')).toBe('true')
    expect([...pop()!.querySelectorAll('.pop-seg button')].map((b) => b.textContent)).toEqual(['Low', 'High', 'Max'])
    expect(pop()!.querySelectorAll('.pop-star')).toHaveLength(3)
    // With a field and buttons in it, it is a dialog to a screen reader and not a menu, whose models are one choice, and is the composer's own
    expect([pop()!.getAttribute('role'), control('model')!.getAttribute('aria-haspopup'), composer()!.getAttribute('aria-owns')]).toEqual([
      'dialog',
      'dialog',
      pop()!.id,
    ])
    expect(rows().every((r) => r.getAttribute('role') === 'radio' && r.closest('[role="radiogroup"]'))).toBe(true)
    expect(pop()!.querySelector('[role^="menuitem"]')).toBeNull()
  })

  test('lists what each app itself says it has, as it is asked for apart from the machines, with whom a model is reached through and why a list is not there', async () => {
    const all = {
      ...machine,
      harnesses: [...machine.harnesses, { id: 'opencode', version: '2.2.5', addon: 'connected' }],
      wanted: [...machine.wanted, 'opencode'],
    }
    all.starts = [...machine.starts, 'opencode', 't3:claude-code']
    offers = [
      {
        id: 'm1',
        startModels: {
          'claude-code': { models: [{ id: 'opus', label: 'Opus 5.6', full: 'claude-opus-5-6' }], efforts: ['low', 'high'] },
          't3:claude-code': { models: [{ id: 'claude-opus-5-6', label: 'Claude Opus 5.6' }], efforts: ['low', 'high'] },
          codex: { models: [], efforts: [], why: 'late' },
          opencode: {
            models: [
              { id: 'openrouter/~anthropic/claude-opus-latest', label: 'Claude Opus Latest', efforts: ['none', 'high'], from: 'openrouter' },
              { id: 'opencode/big-pickle', label: 'Big Pickle', efforts: [], from: 'opencode' },
            ],
            efforts: ['none', 'high'],
          },
        },
      },
    ]
    localStorage.setItem('it.start.choices', JSON.stringify({ model: { 'claude-code': 'opus' } }))
    localStorage.setItem('it.start.favourites', JSON.stringify(['claude-code:opus']))
    await shown([all])
    await open()
    // What was chosen last under its old name is that model, by the name it has now
    expect(control('model')!.textContent).toBe('Opus 5.6')
    await click(control('model'))
    expect(rows().map((r) => r.textContent)).toEqual(['Claude Code’s default', 'Opus 5.6'])
    expect(pop()!.querySelector('.pop-list-said')).toBeNull()
    await click(side('Codex'))
    expect(rows().map((r) => r.textContent)).toEqual(['Codex’s default'])
    expect(pop()!.querySelector('.pop-list-said')!.textContent).toBe(
      'Codex did not answer in time when it was asked which models it has. It is asked again by itself.',
    )
    await click(side('Hermes Agent'))
    expect(pop()!.querySelector('.pop-list-said')!.textContent).toMatch(/^Hermes Agent names its models only inside a conversation/)
    await click(side('OpenCode'))
    expect(rows().map(said)).toEqual([
      ['OpenCode’s default', null],
      ['Claude Opus Latest', 'openrouter'],
      ['Big Pickle', 'opencode'],
    ])
    // Its effort is a variant of a model: with the app's own default there is none to choose
    await click(row('OpenCode’s default'))
    await click(control('model'))
    expect(pop()!.querySelector('.pop-seg')).toBeNull()
    await click(row('Claude Opus Latest'))
    await click(control('model'))
    await click([...pop()!.querySelectorAll('.pop-seg button')].find((b) => b.textContent === 'High'))
    await type('go')
    await key(area(), 'Enter')
    await settle()
    expect(starts()[0]!.args).toMatchObject({ harness: 'opencode', model: 'openrouter/~anthropic/claude-opus-latest', effort: 'high' })
  })

  test('says beside an app that it would start as a thread of T3 Code, whose names are then the ones listed, with the star of the same model kept', async () => {
    const all = { ...machine, starts: [...machine.starts, 't3:claude-code'] }
    offers = [
      {
        id: 'm1',
        startModels: {
          'claude-code': { models: [{ id: 'opus', label: 'Opus 5.6', full: 'claude-opus-5-6' }], efforts: [] },
          't3:claude-code': { models: [{ id: 'claude-opus-5-6', label: 'Claude Opus 5.6 (T3)' }], efforts: [] },
        },
      },
    ]
    localStorage.setItem('it.start.choices', JSON.stringify({ app: { m1: 't3:claude-code' } }))
    localStorage.setItem('it.start.favourites', JSON.stringify(['claude-code:opus']))
    await shown([all])
    await open()
    await click(control('model'))
    expect(side('Claude Code in T3 Code').querySelector('small')!.textContent).toBe('T3')
    expect(side('Codex').querySelector('small')).toBeNull()
    expect(rows().map((r) => r.textContent)).toEqual(['Claude Code’s default', 'Opus 5.6 (T3)'])
    expect([...pop()!.querySelectorAll('.pop-star')].map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true'])
    await click(row('Opus 5.6 (T3)'))
    await type('go')
    await key(area(), 'Enter')
    await settle()
    expect(starts()[0]!.args).toMatchObject({ harness: 'claude-code', via: 't3', model: 'claude-opus-5-6' })
  })

  test('a model chosen before of an app that never said which it has is said not to be known of, and the default is used', async () => {
    offers = [{ id: 'm1', startModels: { 'claude-code': { models: [], efforts: [], why: 'late' } } }]
    localStorage.setItem('it.start.choices', JSON.stringify({ model: { 'claude-code': 'opus' } }))
    await shown()
    await open()
    expect(control('model')!.textContent).toBe('Claude Code’s default')
    expect(composer()!.textContent).toContain('Which models Claude Code has on studio is not known now, so Claude Code’s default is used instead of opus.')
  })

  test('a model chosen before of an app whose list is still on its way is what a start asks for, and not the app’s default', async () => {
    const all = {
      ...machine,
      harnesses: [{ id: 'opencode', version: '2.2.5', addon: 'connected' }],
      wanted: ['opencode'],
      starts: ['opencode'],
      startModels: {},
    }
    localStorage.setItem('it.start.choices', JSON.stringify({ model: { opencode: 'opencode/big-pickle' }, effort: { opencode: 'high' } }))
    offers = undefined
    await shown([all])
    await open()
    expect(control('model')!.textContent).toContain('big-pickle')
    await type('go')
    await key(area(), 'Enter')
    await settle()
    expect(starts()[0]!.args).toMatchObject({ harness: 'opencode', model: 'opencode/big-pickle', effort: 'high' })
  })

  test('nor is the effort chosen before let go of meanwhile, where the app’s own default model was', async () => {
    const all = { ...machine, harnesses: [{ id: 'pi', version: '0.84.2', addon: 'connected' }], wanted: ['pi'], starts: ['pi'], startModels: {} }
    localStorage.setItem('it.start.choices', JSON.stringify({ effort: { pi: 'high' } }))
    offers = undefined
    await shown([all])
    await open()
    await type('go')
    await key(area(), 'Enter')
    await settle()
    expect(starts()[0]!.args).toMatchObject({ harness: 'pi', effort: 'high' })
  })

  test('of T3 Code, whose names are all in the machine’s record, an old short name is the model it stands for there, and not asked for as it is', async () => {
    const t3 = { models: [{ id: 'claude-opus-5-6', label: 'Claude Opus 5.6' }], efforts: [] }
    localStorage.setItem('it.start.choices', JSON.stringify({ app: { m1: 't3:claude-code' }, model: { 't3:claude-code': 'opus' } }))
    offers = undefined
    await shown([{ ...machine, starts: ['t3:claude-code'], startModels: { 't3:claude-code': t3 } }])
    await open()
    expect(control('model')!.textContent).toBe('Opus 5.6')
    await type('go')
    await key(area(), 'Enter')
    await settle()
    expect(starts()[0]!.args).toMatchObject({ via: 't3', model: 'claude-opus-5-6' })
  })

  test('nor is one of T3 Code’s with its size in brackets, which the record leaves out, taken for the smaller one', async () => {
    const t3 = { models: [{ id: 'claude-opus-5-6', label: 'Claude Opus 5.6' }], efforts: [] }
    localStorage.setItem('it.start.choices', JSON.stringify({ app: { m1: 't3:claude-code' }, model: { 't3:claude-code': 'claude-opus-5-6[1m]' } }))
    offers = undefined
    await shown([{ ...machine, starts: ['t3:claude-code'], startModels: { 't3:claude-code': t3 } }])
    await open()
    await type('go')
    await key(area(), 'Enter')
    await settle()
    expect(starts()[0]!.args).toMatchObject({ via: 't3', model: 'claude-opus-5-6[1m]' })
  })

  test('and until the lists are here the menu says that they are on their way, and not that a machine is too old to say', async () => {
    const all = {
      ...machine,
      harnesses: [
        { id: 'claude-code', version: '2.1.4', addon: 'connected' },
        { id: 'pi', version: '0.84.2', addon: 'connected' },
      ],
      wanted: ['claude-code', 'pi'],
      starts: ['claude-code', 'pi'],
    }
    offers = undefined
    await shown([all])
    await open()
    await click(control('model'))
    expect(pop()!.querySelector('.pop-list-said')).toBeNull()
    await click(side('Pi'))
    expect(pop()!.querySelector('.pop-list-said')!.textContent).toBe('Pi’s models are still on their way.')
  })

  test('but for OpenCode, which takes an effort only with a model, and would be refused one without', async () => {
    const all = {
      ...machine,
      harnesses: [{ id: 'opencode', version: '2.2.5', addon: 'connected' }],
      wanted: ['opencode'],
      starts: ['opencode'],
      startModels: {},
    }
    localStorage.setItem('it.start.choices', JSON.stringify({ model: { opencode: '' }, effort: { opencode: 'high' } }))
    offers = undefined
    await shown([all])
    await open()
    await type('go')
    await key(area(), 'Enter')
    await settle()
    expect(starts()[0]!.args).not.toHaveProperty('effort')
  })

  test('nor is it another of nearly its name, which is all that the machine’s record has meanwhile', async () => {
    localStorage.setItem('it.start.choices', JSON.stringify({ model: { 'claude-code': 'opus[1m]' } }))
    offers = undefined
    await shown([{ ...machine, startModels: { 'claude-code': { models: [{ id: 'opus', label: 'Opus 5.6' }], efforts: [] } } }])
    await open()
    await type('go')
    await key(area(), 'Enter')
    await settle()
    expect(starts()[0]!.args).toMatchObject({ harness: 'claude-code', model: 'opus[1m]' })
  })

  test('the arrows change the effort from anywhere in the menu, and the new one is said aloud', async () => {
    await shown()
    await open()
    await click(control('model'))
    const region = pop()!.querySelector('[role="status"]')!
    expect(region.textContent).toBe('')
    await key(row('Claude Code’s default'), 'ArrowRight')
    expect(region.textContent).toBe('Effort: Low')
    await key(row('Claude Code’s default'), 'ArrowRight')
    expect(region.textContent).toBe('Effort: High')
  })

  test('Enter with nothing written says so, to the eye and aloud, until something is written', async () => {
    await shown()
    await open()
    await key(area(), 'Enter')
    expect([host.querySelector('.cp-said')!.textContent, aloud()]).toEqual(['Write what you need first.', 'Write what you need first.'])
    await type('A dashboard')
    expect([host.querySelector('.cp-said'), aloud()]).toEqual([null, ''])
  })

  test('a model and an effort chosen go with the start, and are remembered for that app alone', async () => {
    await shown()
    await open()
    await click(control('model'))
    await click(row('Sonnet 5.5'))
    // Choosing a model closes the menu, and the keys are back in the words
    expect(pop()).toBeNull()
    expect(document.activeElement).toBe(area())
    await click(control('model'))
    await click([...pop()!.querySelectorAll('.pop-seg button')].find((b) => b.textContent === 'Max'))
    // An effort closes the menu as a model does, with the keys back in the words, and pressed again goes back to the app's own
    expect(pop()).toBeNull()
    expect(document.activeElement).toBe(area())
    expect(control('model')!.textContent).toBe('Sonnet 5.5Max')
    // Codex has its own, and coming back to Claude Code brings its choice back
    await click(control('model'))
    await click(side('Codex'))
    expect(rows().map((r) => r.textContent)).toEqual(['Codex’s default', 'GPT-6.2-Sol'])
    await click(row('Codex’s default'))
    expect(control('model')!.textContent).toBe('Codex’s default')
    expect(control('asks')!.textContent).toBe('Approve for me')
    await click(control('model'))
    await click(side('Claude Code'))
    await click(row('Sonnet 5.5'))
    expect(control('model')!.textContent).toBe('Sonnet 5.5Max')
    await type('Make me a dashboard')
    await key(area(), 'Enter')
    await settle()
    expect(starts()[0]!.args).toMatchObject({ harness: 'claude-code', model: 'sonnet', effort: 'max', mode: 'auto' })
    expect(kept().model).toEqual({ 'claude-code': 'sonnet', codex: '' })
    await open()
    await click(control('model'))
    await click([...pop()!.querySelectorAll('.pop-seg button')].find((b) => b.textContent === 'Max'))
    expect(control('model')!.textContent).toBe('Sonnet 5.5')
  })

  test('an app the machine offers no model for has only its default and no efforts, and one It gives no mode has no mode either', async () => {
    await shown()
    await open()
    await click(control('model'))
    await click(side('Hermes Agent'))
    expect(rows().map((r) => r.textContent)).toEqual(['Hermes Agent’s default'])
    await click(row('Hermes Agent’s default'))
    expect(control('model')!.textContent).toBe('Hermes Agent’s default')
    expect(control('asks')).toBeNull()
    await click(control('model'))
    expect(pop()!.querySelector('.pop-seg')).toBeNull()
    await key(document.activeElement!, 'Escape')
    await type('Play chess with me')
    await key(area(), 'Enter')
    await settle()
    expect(starts()[0]!.args).toMatchObject({ harness: 'hermes' })
    for (const unsaid of ['mode', 'model', 'effort']) expect(starts()[0]!.args[unsaid]).toBeUndefined()
  })

  test('the search looks across every app that can be started and says each model’s app, and says when nothing matches', async () => {
    await shown([machine, laptop])
    await open()
    await click(control('model'))
    const f = await field('son')
    expect(rows().map((r) => r.textContent)).toEqual(['Sonnet 5.5'])
    expect(rows()[0]!.querySelector('.cp-mk')).not.toBeNull()
    await field('default')
    expect(rows().map((r) => r.textContent)).toEqual(['Claude Code’s default', 'Codex’s default', 'Hermes Agent’s default', 'OpenCode’s default'])
    await field('zz')
    expect(rows()).toHaveLength(0)
    expect(pop()!.querySelector('.pop-none')!.textContent).toBe('No match')
    // Enter takes the first that was found, and not where it takes a word from an input method, whose Escape is its own too
    await field('gpt')
    for (const own of INPUT_METHOD) {
      await key(f, 'Enter', own)
      await key(f, 'Escape', own)
    }
    expect([pop() !== null, composer() !== null, control('model')!.textContent === 'GPT-6.2-Sol']).toEqual([true, true, false])
    await key(f, 'Enter')
    expect(control('model')!.textContent).toBe('GPT-6.2-Sol')
  })

  test('a star makes a model a favourite in this browser, and the favourites are listed with their apps', async () => {
    await shown()
    await open()
    await click(control('model'))
    await click(side('Favourites'))
    expect(pop()!.querySelector('.pop-none')!.textContent).toBe('None yet')
    await click(side('Claude Code'))
    await click(row('Opus 5.5').parentElement!.querySelector('.pop-star'))
    expect(row('Opus 5.5').parentElement!.querySelector('.pop-star')!.getAttribute('aria-pressed')).toBe('true')
    await click(side('Codex'))
    await click(row('GPT-6.2-Sol').parentElement!.querySelector('.pop-star'))
    expect(JSON.parse(localStorage.getItem('it.start.favourites')!)).toEqual(['claude-code:opus', 'codex:gpt-6.2-sol'])
    await click(side('Favourites'))
    expect(rows().map((r) => r.textContent)).toEqual(['Opus 5.5', 'GPT-6.2-Sol'])
    expect(rows().every((r) => r.querySelector('.cp-mk'))).toBe(true)
    // The star again takes it away
    await click(row('Opus 5.5').parentElement!.querySelector('.pop-star'))
    expect(rows().map((r) => r.textContent)).toEqual(['GPT-6.2-Sol'])
  })

  test('a favourite taken off among the favourites takes its row and leaves the keyboard in the menu, which Escape closes and not the composer', async () => {
    localStorage.setItem('it.start.favourites', JSON.stringify(['claude-code:opus']))
    await shown()
    await open()
    await click(control('model'))
    await click(side('Favourites'))
    const star = pop()!.querySelector('.pop-star') as HTMLElement
    star.focus()
    await click(star)
    expect(rows()).toHaveLength(0)
    expect(pop()!.contains(document.activeElement)).toBe(true)
    await key(document.activeElement!, 'Escape')
    expect([pop(), composer() !== null]).toEqual([null, true])
  })

  test('where the app chosen last is switched off for It on its machine, it says that another starts instead, and the menu says the app is off', async () => {
    localStorage.setItem('it.start.choices', JSON.stringify({ app: { m1: 'codex' } }))
    await shown([{ ...machine, wanted: ['claude-code', 'pi', 'hermes'] }])
    await open()
    expect(control('model')!.textContent).toBe('Claude Code’s default')
    const note = host.querySelector('.cp-said') as HTMLElement
    expect(note.querySelector('span')!.textContent).toBe('Codex is off for It on studio, so Claude Code starts instead.')
    expect(note.querySelector('button')!.textContent).toBe('Open Machines')
    await click(control('model'))
    expect(side('Codex').textContent).toBe('Codexoff')
    // Claude Code chosen, nothing more is said of it
    await click(row('Claude Code’s default'))
    expect(host.querySelector('.cp-said')).toBeNull()
  })

  test('a model whose app is on another machine moves the run there, lights the machine and says so once, with Undo', async () => {
    await shown([machine, laptop])
    await open()
    await click(control('model'))
    await click(side('OpenCode'))
    await click(row('OpenCode’s default'))
    await settle()
    expect(control('model')!.textContent).toBe('OpenCode’s default')
    expect(control('machine')!.textContent).toBe('laptop')
    expect(control('machine')!.dataset.lit).toBe('')
    expect(control('folder')!.textContent).toBe('/Users/ana/notes')
    const note = host.querySelector('.cp-note') as HTMLElement
    expect(note.querySelector('span')!.textContent).toBe('Moved to laptop')
    expect(aloud()).toBe(note.querySelector('span')!.textContent)
    expect(kept().machine).toBe('m2')
    await click(note.querySelector('button'))
    expect(note.isConnected).toBe(false)
    expect(control('machine')!.textContent).toBe('studio')
    expect(control('model')!.textContent).toBe('Claude Code’s default')
    expect(control('folder')!.textContent).toBe('~/code/it-site')
    expect(kept().machine).toBeUndefined()
  })
})

describe('how it asks', () => {
  test('names each app’s own modes by what they are, never offers a mode that only plans, and says the one that never asks in red', async () => {
    await shown()
    await open()
    await click(control('asks'))
    expect(rows().map((r) => r.textContent)).toEqual(['Asks first', 'Don’t Ask', 'Asks to run', 'Auto', 'Never asks'])
    expect(row('Auto').getAttribute('aria-checked')).toBe('true')
    expect(
      rows()
        .filter((r) => r.dataset.danger === '')
        .map((r) => r.textContent),
    ).toEqual(['Never asks'])
    await click(row('Never asks'))
    expect(control('asks')!.textContent).toBe('Never asks')
    expect(control('asks')!.dataset.danger).toBe('')
    await type('go')
    await key(area(), 'Enter')
    await settle()
    expect(starts()[0]!.args.mode).toBe('bypassPermissions')
    expect(kept().mode).toEqual({ 'claude-code': 'bypassPermissions' })
  })

  test('Codex’s modes are named the same way', async () => {
    localStorage.setItem('it.start.choices', JSON.stringify({ app: { m1: 'codex' } }))
    await shown()
    await open()
    await click(control('asks'))
    expect(rows().map((r) => r.textContent)).toEqual(['Asks first', 'Asks to run', 'Approve for me', 'Never asks'])
    // A long name is cut short in a menu, and is whole under the pointer
    expect(rows().map((r) => r.querySelector('.pop-name')!.getAttribute('title'))).toEqual(rows().map((r) => r.textContent))
    await click(row('Asks first'))
    await type('go')
    await key(area(), 'Enter')
    await settle()
    expect(starts()[0]!.args).toMatchObject({ harness: 'codex', mode: 'read-only' })
  })

  test('the arrows move among its rows, and Enter chooses as a press does', async () => {
    await shown()
    await open()
    await click(control('asks'))
    // The keys begin on what is chosen
    expect(document.activeElement).toBe(row('Auto'))
    await key(document.activeElement!, 'ArrowDown')
    expect(document.activeElement).toBe(row('Never asks'))
    await key(document.activeElement!, 'ArrowDown')
    expect(document.activeElement).toBe(row('Asks first'))
    await key(document.activeElement!, 'End')
    expect(document.activeElement).toBe(row('Never asks'))
    await key(document.activeElement!, 'ArrowUp')
    expect(document.activeElement).toBe(row('Auto'))
  })
})

describe('the machine', () => {
  let tower: typeof machine
  let bare: typeof machine
  // Copied as each test begins, so that they were heard from as lately as the one they are copied from
  beforeEach(() => {
    tower = { ...machine, id: 'm3', name: 'tower', runsIt: false, lastSeenAt: NOW - 2 * 3_600_000 }
    bare = { ...machine, id: 'm4', name: 'attic', runsIt: false, harnesses: [], wanted: [], starts: [] }
  })

  test('lists the machines, one that cannot be used dim with its state, and one that lacks the chosen app with that said', async () => {
    localStorage.setItem('it.start.choices', JSON.stringify({ app: { m1: 'codex' } }))
    await shown([machine, laptop, tower, { ...tower, id: 'm5', name: 'shed', off: true }, bare])
    await open()
    await click(control('machine'))
    expect(rows().map(said)).toEqual([
      ['studio', null],
      ['laptop', 'no Codex'],
      ['tower', 'off'],
      ['shed', 'off'],
      ['attic', 'no agent app'],
    ])
    expect(rows().map((r) => r.getAttribute('aria-disabled'))).toEqual([null, null, 'true', 'true', 'true'])
    expect(row('studio').getAttribute('aria-checked')).toBe('true')
    // One that cannot be used is never chosen
    await click(row('tower'))
    expect(control('machine')!.textContent).toBe('studio')
  })

  test('a machine that lacks the app starts another app there, lights the model and says so once, with Undo', async () => {
    localStorage.setItem('it.start.choices', JSON.stringify({ app: { m1: 'codex' } }))
    await shown([machine, laptop])
    await open()
    await click(control('machine'))
    await click(row('laptop'))
    await settle()
    expect(control('machine')!.textContent).toBe('laptop')
    expect(control('model')!.textContent).toBe('Claude Code’s default')
    expect(control('model')!.dataset.lit).toBe('')
    expect(host.querySelector('.cp-note span')!.textContent).toBe('No Codex on laptop')
    await click(host.querySelector('.cp-note button'))
    expect(control('machine')!.textContent).toBe('studio')
    expect(control('model')!.textContent).toBe('Codex’s default')
  })

  test('another machine shows its own folders, and keeps the app where it can start there, with nothing to say', async () => {
    await shown([machine, laptop])
    await open()
    await click(control('machine'))
    await click(row('laptop'))
    expect(control('model')!.textContent).toBe('Claude Code’s default')
    expect(host.querySelector('.cp-note')).toBeNull()
    await click(control('folder'))
    expect(rows().map((r) => r.textContent)).toEqual(['/Users/ana/notes'])
  })

  test('where the machine can start the app as a T3 Code thread it has the switch, which the control then says', async () => {
    const threads = {
      ...machine,
      starts: [...machine.starts, 't3:claude-code'],
      startModels: { ...machine.startModels, 't3:claude-code': machine.startModels['claude-code'] },
    }
    await shown([threads])
    await open()
    await click(control('machine'))
    // The switch is an input, and no field to type in: the keys go to the machine that is chosen
    expect(document.activeElement).toBe(row('studio'))
    const sw = pop()!.querySelector('input[role="switch"]') as HTMLInputElement
    expect(sw.labels![0]!.textContent).toBe('In T3 Code')
    expect(sw.checked).toBe(false)
    // Its words are part of it, as those of every other switch are
    await click(sw.labels![0]!.querySelector('span'))
    expect(sw.checked).toBe(true)
    expect(control('machine')!.textContent).toBe('studio · T3')
    await key(document.activeElement!, 'Escape')
    await type('go')
    await key(area(), 'Enter')
    await settle()
    expect(starts()[0]!.args).toMatchObject({ harness: 'claude-code', via: 't3' })
    expect(kept().app).toEqual({ m1: 't3:claude-code' })
    // Codex cannot be started as a thread there, so with Codex chosen there is no switch
    await open()
    await click(control('model'))
    await click(side('Codex'))
    await click(row('Codex’s default'))
    await click(control('machine'))
    expect(pop()!.querySelector('.pop-switch')).toBeNull()
  })

  test('a machine that is off says so on its control, and Enter starts nothing and opens the machines', async () => {
    localStorage.setItem('it.start.choices', JSON.stringify({ machine: 'm3' }))
    await shown([machine, tower])
    await open()
    expect(control('machine')!.textContent).toBe('tower · off')
    await type('Make me a dashboard')
    await key(area(), 'Enter')
    expect(starts()).toHaveLength(0)
    // It says why, in the menu where the person is looking, and to a reader of the screen at once
    const why = pop()!.querySelector('.pop-said')!
    expect(why.textContent).toBe('tower is off. Start It there, or choose another machine.')
    expect(why.getAttribute('role')).toBe('alert')
    expect(pop()!.getAttribute('aria-describedby')).toBe(why.id)
    expect(rows().map(said)).toEqual([
      ['studio', null],
      ['tower', 'off'],
    ])
    await click(row('studio'))
    expect(control('machine')!.textContent).toBe('studio')
  })
})

describe('with no agent app', () => {
  let bare: typeof machine
  beforeEach(() => {
    bare = { ...machine, harnesses: [], wanted: [], starts: [] }
  })
  const note = () => host.querySelector('.cp-said') as HTMLElement | null

  test('on any machine, Enter and Start say how to connect one, keep the words and files, and start nothing', async () => {
    await shown([bare])
    await open()
    await drop([new File(['a,b'], 'sales.csv', { type: 'text/csv' })])
    await type('Make me a dashboard')
    await key(area(), 'Enter')
    expect(pop()).toBeNull()
    expect(aloud()).toBe(note()!.querySelector('span')!.textContent)
    expect(note()!.dataset.tone).toBe('wait')
    expect(note()!.querySelector('span')!.textContent).toBe(
      'None of the agent apps It connects to was found on studio. Install one and run it setup, or add a machine that has one. What you wrote stays here.',
    )
    await click(host.querySelector('.cp-send'))
    expect(pop()).toBeNull()
    expect(starts()).toHaveLength(0)
    expect(composer()).not.toBeNull()
    expect(area().value).toBe('Make me a dashboard')
    expect(chips()).toEqual(['sales.csv'])
    await click(note()!.querySelector('button'))
    expect(location.pathname).toBe('/machines')
  })

  test('where the only app there is too old, it says so and what to do, and not to install one', async () => {
    const detail = 'It needs Codex 0.160.0 or newer, and this one is 0.90.0. Update Codex, then run `it setup` again.'
    await shown([{ ...bare, wanted: ['codex'], harnesses: [{ id: 'codex', version: '0.90.0', addon: 'too_old', detail }] }])
    await open()
    await type('Water the plants')
    await key(area(), 'Enter')
    expect(starts()).toHaveLength(0)
    expect(note()!.querySelector('span')!.textContent).toBe(
      'It needs Codex 0.160.0 or newer, and this one is 0.90.0. Update Codex, then run it setup again. What you wrote stays here.',
    )
    expect(note()!.querySelector('button')!.textContent).toBe('Open Machines')
  })

  test('where the apps are only switched off for It, it says so, and where to connect one', async () => {
    await shown([{ ...machine, wanted: [] }])
    await open()
    await type('Water the plants')
    await key(area(), 'Enter')
    expect(starts()).toHaveLength(0)
    expect(note()!.querySelector('span')!.textContent).toBe(
      'Claude Code, Codex and Hermes Agent are on studio and not connected to It. Connect one under Machines. What you wrote stays here.',
    )
    expect(note()!.querySelector('button')!.textContent).toBe('Open Machines')
  })

  test('where another machine can start one, Enter opens the models as before, and says nothing of connecting one', async () => {
    localStorage.setItem('it.start.choices', JSON.stringify({ machine: 'm4' }))
    await shown([{ ...bare, id: 'm4', name: 'attic' }, laptop])
    await open()
    expect(control('model')!.textContent).toBe('no agent app')
    await type('Make me a dashboard')
    await key(area(), 'Enter')
    expect(starts()).toHaveLength(0)
    expect(note()).toBeNull()
    expect(side('OpenCode')).not.toBeNull()
    expect(pop()!.querySelector('[role="alert"]')!.textContent).toBe('No agent app can be started on attic. Choose one on another machine.')
    // Opened by hand, it has nothing to say of why
    await key(document.activeElement!, 'Escape')
    await click(control('model'))
    expect(pop()!.querySelector('.pop-said')).toBeNull()
  })
})

describe('the folder', () => {
  test('lists the machine’s folders under a field for a path, and a path typed is offered and taken with Enter', async () => {
    await shown()
    await open()
    await click(control('folder'))
    const f = pop()!.querySelector('input') as HTMLInputElement
    expect(f.placeholder).toBe('Path')
    expect(document.activeElement).toBe(f)
    expect(rows().map((r) => r.textContent)).toEqual(['~/code/it-site'])
    expect(row('~/code/it-site').getAttribute('aria-checked')).toBe('true')
    await field('~/code/new-thing/')
    expect(rows().map((r) => r.textContent)).toEqual(['~/code/new-thing'])
    await key(f, 'Enter')
    expect(pop()).toBeNull()
    expect(control('folder')!.textContent).toBe('~/code/new-thing')
    await type('go')
    await key(area(), 'Enter')
    await settle()
    expect(starts()[0]!.args.folder).toBe('~/code/new-thing')
    expect(kept().folder).toEqual({ m1: '~/code/new-thing' })
  })

  test('what is typed narrows the folders, and down from the field are the rows', async () => {
    const many = { ...machine, folders: [...machine.folders, { path: '/srv/billing', name: 'billing', at: NOW - 1 }] }
    await shown([many])
    await open()
    await click(control('folder'))
    const f = await field('bill')
    expect(rows().map((r) => r.textContent)).toEqual(['/srv/billing'])
    await key(f, 'ArrowDown')
    expect(document.activeElement).toBe(row('/srv/billing'))
    await key(document.activeElement!, 'ArrowUp')
    expect(document.activeElement).toBe(f)
  })

  const hint = () => pop()!.querySelector('.pop-said') as HTMLElement

  test('with no folder yet the control says so, and Enter opens the folders, which say what one is for to the eye and to the field', async () => {
    await shown([{ ...machine, folders: [] }])
    await open()
    expect(control('folder')!.textContent).toBe('no folder')
    await type('go')
    await key(area(), 'Enter')
    expect(starts()).toHaveLength(0)
    const f = pop()!.querySelector('input')!
    expect(f.getAttribute('aria-label')).toBe('Path')
    expect(document.activeElement).toBe(f)
    // There is none to choose here, so it gives one to follow, which can be typed as it stands
    expect(hint().textContent).toBe(
      'Type the whole path of the folder Claude Code is to work in, such as ~/projects. It makes the folder if it is not there yet.',
    )
    expect(hint().getAttribute('role')).toBe('status')
    expect(f.getAttribute('aria-describedby')).toBe(hint().id)
    expect(pop()!.getAttribute('aria-describedby')).toBe(hint().id)
  })

  test('a path that is not whole on that machine is offered nothing and is told how to write one, as its system does', async () => {
    await shown([{ ...machine, system: 'win32', folders: [] }])
    await open()
    await click(control('folder'))
    let f = await field('projects\\lisbon')
    expect(rows()).toHaveLength(0)
    expect(hint().textContent).toBe('Type the whole path, such as C:\\Users\\you\\projects\\lisbon')
    await key(f, 'Enter')
    expect(control('folder')!.textContent).toBe('no folder')
    // A stroke alone is no whole path on Windows, and a drive's root keeps its own
    await field('/srv/site')
    expect(rows()).toHaveLength(0)
    f = await field('C:\\')
    expect(rows().map((r) => r.textContent)).toEqual(['C:\\'])
    expect(hint().textContent).toBe(
      'Type the whole path of the folder Claude Code is to work in, such as ~\\projects. It makes the folder if it is not there yet.',
    )
    await key(f, 'Enter')
    expect(control('folder')!.textContent).toBe('C:\\')
    // Chosen, the menu has nothing to say until what is typed is in the way
    await click(control('folder'))
    expect(hint().textContent).toBe('')
    await field('lisbon')
    expect(hint().textContent).toBe('Type the whole path, such as C:\\Users\\you\\lisbon')
  })

  test('on a machine of another system, a path is whole from its root', async () => {
    await shown([{ ...machine, system: 'darwin', folders: [] }])
    await open()
    await click(control('folder'))
    await field('C:\\code')
    expect(rows()).toHaveLength(0)
    expect(hint().textContent).toBe('Type the whole path, such as /Users/you/projects')
    await field('/Users/ana/lisbon/')
    expect(rows().map((r) => r.textContent)).toEqual(['/Users/ana/lisbon'])
  })
})

describe('the screen it is shown on', () => {
  test('lists this screen and the others by name, one that cannot be shown on dim with why', async () => {
    await shown()
    await open()
    await click(control('show'))
    expect(rows().map(said)).toEqual([
      ['this screen', null],
      // It can be chosen all the same, and shows the page once it wakes
      ['TV', 'asleep'],
      ['Desk tablet', 'locked'],
      ['Old laptop', 'not paired'],
    ])
    expect(rows().map((r) => r.getAttribute('aria-disabled'))).toEqual([null, null, 'true', 'true'])
    // The tick is at the right end of the row, after what is said of it, and its place is kept where it is not
    expect(rows().map((r) => [r.lastElementChild!.className, r.lastElementChild!.childElementCount])).toEqual(rows().map((_, i) => ['menu-tick', i ? 0 : 1]))
    expect(rows()[1]!.lastElementChild!.previousElementSibling!.className).toBe('menu-said')
    await click(row('Desk tablet'))
    expect(control('show')!.textContent).toBe('this screen')
  })

  test('another screen goes with the start, is said in weight, and goes back to this screen after the start', async () => {
    await shown()
    await open()
    await click(control('show'))
    await click(row('TV'))
    expect(control('show')!.textContent).toBe('TV')
    expect(control('show')!.dataset.other).toBe('')
    // Closed and opened again before a start, it is still chosen
    await key(area(), 'Escape')
    await open()
    expect(control('show')!.textContent).toBe('TV')
    await type('A scoreboard for Friday')
    await key(area(), 'Enter')
    await settle()
    expect(starts()[0]!.args.showOn).toBe('d-tv')
    await open()
    expect(control('show')!.textContent).toBe('this screen')
    expect(control('show')!.dataset.other).toBeUndefined()
    // And it is no part of what this browser remembers
    expect(JSON.stringify(kept())).not.toContain('d-tv')
  })
})

describe('what is remembered', () => {
  test('a screen that was locked since, and a model that its machine does not offer, are said to be passed over, and the start goes without them', async () => {
    const said = () => host.querySelector('.cp-said')?.textContent ?? null
    localStorage.setItem('it.start.choices', JSON.stringify({ model: { 'claude-code': 'opus-4' } }))
    await shown()
    await open()
    expect(said()).toBe('opus-4 is not offered on studio, so Claude Code’s default is used instead.')
    await click(control('show'))
    await click(row('TV'))
    await click(control('model'))
    await click(row('Opus 5.5'))
    expect(said()).toBeNull()
    const { Pill } = await import('./pill')
    const screens = [SCREENS[0], screen({ id: 'd-tv', name: 'TV', lockedTo: { slug: 'brief', title: 'Brief', workspace: null } })]
    await act(async () => root.render(createElement(Pill, { machines: [machine] as never, screens: screens as never, now: Date.now(), onStarted: () => {} })))
    expect(control('show')!.textContent).toBe('this screen')
    expect(said()).toBe('TV is locked to another page, so this is shown on this screen instead.')
    await type('Go')
    await key(area(), 'Enter')
    await settle()
    expect(starts()[0]!.args).not.toHaveProperty('showOn')
    expect(starts()[0]!.args).toMatchObject({ model: 'opus' })
  })

  test('a model chosen on one machine is not said to have been offered on another that never had it', async () => {
    const said = () => host.querySelector('.cp-said')?.textContent ?? null
    localStorage.setItem('it.start.choices', JSON.stringify({ model: { 'claude-code': 'sonnet' } }))
    await shown([machine, { ...laptop, startModels: { 'claude-code': { models: [machine.startModels['claude-code'].models[0]], efforts: [] } } }])
    await open()
    expect(said()).toBeNull()
    await click(control('machine'))
    await click(row('laptop'))
    expect(said()).toBe('sonnet is not offered on laptop, so Claude Code’s default is used instead.')
  })

  test('every choice but the screen is there in a composer drawn afresh', async () => {
    await shown([machine, laptop])
    await open()
    await click(control('model'))
    await click(side('Codex'))
    await click(row('GPT-6.2-Sol'))
    await click(control('model'))
    await click([...pop()!.querySelectorAll('.pop-seg button')].find((b) => b.textContent === 'High'))
    await click(control('asks'))
    await click(row('Asks to run'))
    await click(control('folder'))
    const f = await field('/srv/site')
    await key(f, 'Enter')
    act(() => root.unmount())
    host.remove()
    await shown([machine, laptop])
    await open()
    expect(control('model')!.textContent).toBe('GPT-6.2-SolHigh')
    expect(control('asks')!.textContent).toBe('Asks to run')
    expect(control('machine')!.textContent).toBe('studio')
    expect(control('folder')!.textContent).toBe('/srv/site')
  })

  test('a choice made in another tab of this browser is the one here, where nothing was chosen here', async () => {
    await shown()
    await open()
    expect(control('folder')!.textContent).toBe('~/code/it-site')
    // The other tab keeps it, and the browser tells this one
    await act(async () => {
      localStorage.setItem('it.start.choices', JSON.stringify({ folder: { m1: '/srv/elsewhere' } }))
      window.dispatchEvent(new StorageEvent('storage', { key: 'it.start.choices' }))
    })
    expect(control('folder')!.textContent).toBe('/srv/elsewhere')
    // One chosen here stays this tab's own
    await click(control('folder'))
    await key(await field('/srv/mine'), 'Enter')
    await act(async () => {
      localStorage.setItem('it.start.choices', JSON.stringify({ folder: { m1: '/srv/other' } }))
      window.dispatchEvent(new StorageEvent('storage', { key: 'it.start.choices' }))
    })
    expect(control('folder')!.textContent).toBe('/srv/mine')
  })
})

describe('something half written', () => {
  /** What another tab of this browser chooses, which it keeps and this one is told of. */
  const elsewhere = (choices: Record<string, unknown>) =>
    act(async () => {
      localStorage.setItem('it.start.choices', JSON.stringify(choices))
      window.dispatchEvent(new StorageEvent('storage', { key: 'it.start.choices' }))
    })
  const says = () => ['model', 'asks', 'machine', 'folder', 'show'].map((c) => control(c)!.textContent)
  const OTHERS = {
    machine: 'm2',
    app: { m1: 'codex', m2: 'claude-code' },
    folder: { m1: '/srv/other' },
    mode: { 'claude-code': 'bypassPermissions' },
    model: { 'claude-code': 'sonnet' },
    effort: { 'claude-code': 'max' },
  }
  const note = () => host.querySelector('.cp-said > span')?.textContent ?? null
  /** The machines the pill is given from now on. */
  const now = async (machines: unknown[]) => {
    const { Pill } = await import('./pill')
    await act(async () => root.render(createElement(Pill, { machines: machines as never, screens: SCREENS as never, now: Date.now(), onStarted: () => {} })))
  }

  test('starts with the choices it was begun with, whatever is chosen in another tab meanwhile, and the next takes up those', async () => {
    await shown([machine, laptop])
    await open()
    const begun = says()
    await type('Tidy up the photos')
    await elsewhere(OTHERS)
    expect(says()).toEqual(begun)
    // Closed and opened again, and with one choice made in it, it keeps the rest
    await key(area(), 'Escape')
    await open()
    await click(control('model'))
    await click([...pop()!.querySelectorAll('.pop-seg button')].find((b) => b.textContent === 'High'))
    expect(says().slice(1)).toEqual(begun.slice(1))
    // What was chosen in the other tab is not undone by the choice made here
    expect(kept()).toMatchObject({ machine: 'm2', folder: { m1: '/srv/other' } })
    await key(area(), 'Enter')
    await settle()
    expect(starts()[0]!.args).toMatchObject({ machineId: 'm1', harness: 'claude-code', folder: '~/code/it-site', effort: 'high' })
    expect(starts()[0]!.args.mode).not.toBe('bypassPermissions')
    await open()
    expect([control('machine')!.textContent, control('folder')!.textContent]).toEqual(['laptop', '/Users/ana/notes'])
  })

  test('a file alone holds them too, and once it is emptied the composer follows the other tabs again', async () => {
    await shown([machine, laptop])
    await drop([new File(['sketch'], 'sketch.png', { type: 'image/png' })])
    const begun = says()
    await elsewhere(OTHERS)
    expect(says()).toEqual(begun)
    await click(host.querySelector('[aria-label="Take off sketch.png"]'))
    expect(control('machine')!.textContent).toBe('laptop')
    await elsewhere({ machine: 'm1', folder: { m1: '/srv/third' } })
    expect([control('machine')!.textContent, control('folder')!.textContent]).toEqual(['studio', '/srv/third'])
  })

  test('keeps to its folder and its machine where neither was ever chosen and another becomes the first there is', async () => {
    const off = { ...machine, lastSeenAt: NOW - 3_600_000 }
    await shown([laptop, machine])
    await open()
    expect([control('machine')!.textContent, control('folder')!.textContent]).toEqual(['laptop', '/Users/ana/notes'])
    await type('Tidy up the photos')
    await now([machine, { ...laptop, folders: [{ path: '/Users/ana/started-since', name: 'started-since', at: NOW }, ...laptop.folders] }])
    expect([control('machine')!.textContent, control('folder')!.textContent]).toEqual(['laptop', '/Users/ana/notes'])
    await now([off, laptop])
    expect(control('machine')!.textContent).toBe('laptop')
  })

  test('says so where what it is held to cannot be had any more: an app turned off on its machine, and a machine that was removed', async () => {
    await shown([machine, laptop])
    await open()
    await type('Tidy up the photos')
    await now([{ ...machine, wanted: ['codex', 'hermes'] }, laptop])
    expect(control('machine')!.textContent).toBe('studio')
    expect(note()).toBe('Claude Code is off for It on studio, so Codex starts instead.')
    await now([laptop])
    expect(control('machine')!.textContent).toBe('laptop')
    expect(note()).toBe('studio is not one of your machines any more, so this starts on laptop instead.')
    // Pressed, that is the machine it is held to from then on, and nothing is said of the first
    await click(control('machine'))
    await click(row('laptop'))
    expect([control('machine')!.textContent, note()]).toEqual(['laptop', null])
    // And so is any other: what is chosen here is what it goes by
    await now([{ ...machine, id: 'm3', name: 'attic' }, laptop])
    await click(control('machine'))
    await click(row('attic'))
    expect([control('machine')!.textContent, note()]).toEqual(['attic', null])
  })

  test('keeps them with its words, the screen among them, and nothing of them once those are gone', async () => {
    const { changeDraft, draftOf } = await import('./attach')
    await shown([machine, laptop])
    await open()
    await type('Tidy up the photos')
    await click(control('show'))
    await click(row('TV'))
    expect(draftOf('it:new').held).toMatchObject({ machine: 'studio', show: 'd-tv', choices: { machine: 'm1', folder: { m1: '~/code/it-site' } } })
    // Emptied, nothing of them is left with it
    changeDraft('it:new', (d) => ({ ...d, text: '' }))
    expect(draftOf('it:new').held).toBeUndefined()
  })

  test('and what was put aside for a failed start comes back with its own', async () => {
    const { fillComposer } = await import('./startfill')
    await shown([machine, laptop])
    await open()
    const begun = says()
    await type('Tidy up the photos')
    await act(async () => fillComposer({ prompt: 'Fix the build', machineId: 'm2', harness: 'claude-code', via: null, folder: '/srv/failed', mode: null }))
    expect([control('machine')!.textContent, control('folder')!.textContent]).toEqual(['laptop', '/srv/failed'])
    await elsewhere(OTHERS)
    expect([control('machine')!.textContent, control('folder')!.textContent]).toEqual(['laptop', '/srv/failed'])
    await click([...host.querySelectorAll('.cp-said button')].find((b) => b.textContent === 'Bring it back'))
    expect(area().value).toBe('Tidy up the photos')
    expect(says()).toEqual(begun)
  })
})

describe('what goes with it', () => {
  test('the plus opens Files alone: nothing here names a page or a command', async () => {
    await shown()
    await open()
    await click(control('plus'))
    expect(rows().map((r) => r.textContent)).toEqual(['Files'])
    const chooser = host.querySelector('input[type="file"]') as HTMLInputElement
    const pressed = vi.spyOn(chooser, 'click')
    await click(row('Files'))
    expect(pressed).toHaveBeenCalledOnce()
    expect(pop()).toBeNull()
    // The keys are back in the words before the chooser opens, so that what is typed after it goes there
    expect(document.activeElement).toBe(area())
  })

  test('files dropped anywhere on Pages are attached, as chips over the words, and open the composer', async () => {
    await shown()
    await drop([new File(['sketch'], 'hero-sketch.png', { type: 'image/png' }), new File(['# home'], 'home.md', { type: 'text/markdown' })])
    expect(composer()).not.toBeNull()
    expect(chips()).toEqual(['hero-sketch.png', 'home.md'])
    expect(host.querySelector('.cp-atts')!.nextElementSibling).toBe(area())
    await click(host.querySelector('[aria-label="Take off home.md"]'))
    expect(chips()).toEqual(['hero-sketch.png'])
    // The keys are back in the words, so that Escape still closes the composer
    expect(document.activeElement).toBe(area())
  })

  test('two files go with a start in five steps, all under the start’s one id, and only then is it made', async () => {
    const uploads: { url: string; grant: string | null }[] = []
    vi.stubGlobal('XMLHttpRequest', undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        uploads.push({ url, grant: new Headers(init.headers).get('authorization') })
        return new Response(null, { status: 204 })
      }),
    )
    let prepared = 0
    answer = async (name, args) => {
      if (name === 'workspaces:start') return args.attachment ? { key: 'wabcdefghijklmnop' } : { key: 'wabcdefghijklmnop', attachment: 'att1' }
      if (name === 'files:prepare') return ++prepared === 1 ? { id: 'att1', stored: false, missing: [1, 2], grant: 'g1' } : { id: 'att1', stored: true }
      throw new Error(name)
    }
    await shown()
    await drop([new File(['sketch'], 'hero-sketch.png', { type: 'image/png' }), new File(['# home'], 'home.md', { type: 'text/markdown' })])
    await type('Lay out three looks, using the sketch for the first')
    await key(area(), 'Enter')
    // From when the browser has made their checksums, in time of its own
    for (let i = 0; i < 100 && asked.length < 4; i++) await settle()
    expect(asked.map((a) => a.name)).toEqual(['workspaces:start', 'files:prepare', 'files:prepare', 'workspaces:start'])
    const [first, prepare, , made] = asked
    const id = first!.args.clientId
    expect((first!.args.files as { name: string; sha256: string }[]).map((f) => f.name)).toEqual(['hero-sketch.png', 'home.md'])
    expect((first!.args.files as { sha256: string }[])[0]!.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(prepare!.args).toMatchObject({ workspace: 'wabcdefghijklmnop', clientActionId: id })
    expect(made!.args).toMatchObject({ clientId: id, attachment: 'att1' })
    expect(made!.args.files).toBeUndefined()
    expect(uploads).toEqual([
      { url: '/upload/1', grant: 'Bearer g1' },
      { url: '/upload/2', grant: 'Bearer g1' },
    ])
    expect(started).toEqual([['wabcdefghijklmnop', false]])
    await open()
    expect(chips()).toEqual([])
  })

  test('a start with files is seen to be under way from the moment it is pressed, before any of them has gone', async () => {
    let make: (() => void) | undefined
    answer = async (name) => (name === 'workspaces:start' ? new Promise((ok) => (make = () => ok({ key: 'wabcdefghijklmnop' }))) : undefined)
    await shown()
    await drop([new File(['x'.repeat(4096)], 'video.bin')])
    await type('Cut the video')
    await key(area(), 'Enter')
    // The files are read, and the start asked for, with nothing sent yet
    expect(host.querySelector('.cp-att')!.hasAttribute('data-sending')).toBe(true)
    expect(host.querySelector('.cp-att-bar')!.hasAttribute('data-reading')).toBe(true)
    // It is asked for once the browser has made their checksums, in time of its own, and answered then
    await act(async () => void (await vi.waitFor(() => expect(make).toBeDefined())))
    await act(async () => make!())
    await settle()
  })

  test('a file larger than a message may carry, or one too many, is said at once, and the rest stay', async () => {
    await shown()
    await drop([sized('film.mov', 3 * 1024 ** 3, 'video/quicktime')])
    expect(chips()).toEqual([])
    expect(host.querySelector('.cp-said')!.textContent).toContain('“film.mov” is 3 GB, and a file that goes with a message is at most 1 GB.')
    await drop(Array.from({ length: 11 }, (_, i) => new File(['x'], `note-${i}.txt`, { type: 'text/plain' })))
    expect(chips()).toHaveLength(10)
    expect(host.querySelector('.cp-said')!.textContent).toContain('At most 10 files go with one message, so one was left out.')
    await click(host.querySelector('.cp-said button'))
    expect(host.querySelector('.cp-said')).toBeNull()
  })

  test('text pasted that is 1,500 characters or more becomes a file, and Edit puts it back in the words', async () => {
    await shown()
    await open()
    await type('Summarise this:')
    const paste = async (words: string) => {
      const e = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(e, 'clipboardData', { value: { files: [], getData: () => words } })
      await act(async () => {
        area().dispatchEvent(e)
      })
      return e
    }
    // Shorter text is left for the words to take
    expect((await paste('x'.repeat(1499))).defaultPrevented).toBe(false)
    expect(chips()).toEqual([])
    const long = 'A long report. '.repeat(120)
    expect((await paste(long)).defaultPrevented).toBe(true)
    expect(chips()).toEqual(['Pasted text.txt'])
    expect(area().value).toBe('Summarise this:')
    const edit = [...host.querySelectorAll('.cp-att button')].find((b) => b.textContent === 'Edit')
    await click(edit)
    await settle()
    expect(chips()).toEqual([])
    expect(area().value).toBe(`Summarise this:\n${long}`)
  })
})

describe('the words of a start', () => {
  test('past the most a start takes are said to be too many as they are typed, as a message to an agent is, and nothing is started until they are fewer', async () => {
    await shown()
    await open()
    const button = () => host.querySelector('.cp-send')!
    const long = 'x'.repeat(16_000)
    await type(long)
    expect([button().getAttribute('aria-disabled'), button().getAttribute('title')]).toEqual(['false', 'Start (enter)'])
    await type(`${long}yz`)
    const said = host.querySelector<HTMLElement>('.cp-said')!
    expect([said.dataset.tone, said.textContent]).toEqual(['wait', 'This is 16,002 characters, and what you ask is at most 16,000. Shorten it to start.'])
    expect([button().getAttribute('aria-disabled'), button().hasAttribute('data-ready')]).toEqual(['true', false])
    await key(area(), 'Enter')
    await click(button())
    expect(starts()).toHaveLength(0)
    expect(area().value).toHaveLength(16_002)
    await type(long)
    expect(host.querySelector('.cp-said')).toBeNull()
    await key(area(), 'Enter')
    expect(starts()).toHaveLength(1)
  })

  test('have the next key when the keyboard was left on nothing, as by a press on the composer’s bare ground, and Escape closes it from there', async () => {
    await shown()
    await open()
    expect(area().dir).toBe('auto')
    area().blur()
    expect(document.activeElement).toBe(document.body)
    await key(document.body, 'h')
    expect(document.activeElement).toBe(area())
    area().blur()
    await key(document.body, 'Escape')
    expect(host.querySelector('.cp')).toBeNull()
  })
})

describe('a start', () => {
  test('is not made by the Enter that takes a word from an input method, nor is the composer closed by its Escape', async () => {
    await shown()
    await open()
    await type('ダッシュボード')
    for (const own of INPUT_METHOD) {
      await key(area(), 'Enter', own)
      await key(area(), 'Escape', own)
    }
    await settle()
    expect([starts().length, area().value]).toEqual([0, 'ダッシュボード'])
    await key(area(), 'Enter')
    await settle()
    expect(starts()).toHaveLength(1)
  })

  test('that is refused says why in the composer, which stays open with the words', async () => {
    const { ConvexError } = await import('convex/values')
    answer = async () => {
      throw new ConvexError({ code: 'unavailable', message: 'That machine is off.', off: true })
    }
    await shown()
    await open()
    await type('Make me a dashboard')
    await key(area(), 'Enter')
    await settle()
    expect(started).toEqual([])
    expect(host.querySelector('.cp [role="alert"]')!.textContent).toBe('studio is off. Start It there, or choose another machine.')
    expect(area().value).toBe('Make me a dashboard')
    // What is typed next takes it away
    await type('Make me a dashboard of Q4')
    expect(host.querySelector('.cp [role="alert"]')).toBeNull()
  })

  test('for a screen that cannot show it is refused in the backend’s own words', async () => {
    const { ConvexError } = await import('convex/values')
    answer = async () => {
      throw new ConvexError({ code: 'conflict', message: 'That screen is locked to another page. Unlock it under Displays.', locked: true })
    }
    await shown()
    await open()
    await click(control('show'))
    await click(row('TV'))
    await type('A scoreboard')
    await key(area(), 'Enter')
    await settle()
    expect(host.querySelector('.cp [role="alert"]')!.textContent).toBe('That screen is locked to another page. Unlock it under Displays.')
    // Not started, the screen stays chosen
    expect(control('show')!.textContent).toBe('TV')
  })

  test('that meets trouble is asked for once more by itself, pressed again after that is the same start, and one changed meanwhile is another', async () => {
    let troubles = 3
    answer = async () => {
      if (troubles-- > 0) throw new Error('The connection was lost.')
      return { key: 'wabcdefghijklmnop' }
    }
    await shown()
    await open()
    await type('Make me a dashboard')
    const ids = () => starts().map((s) => s.args.clientId)
    /** Enter, and the second or two that the site leaves before it asks again. */
    const enter = async () => {
      vi.useFakeTimers()
      try {
        await key(area(), 'Enter')
        await act(async () => void (await vi.advanceTimersByTimeAsync(2100)))
      } finally {
        vi.useRealTimers()
      }
    }
    await enter()
    expect([ids().length, new Set(ids()).size]).toEqual([2, 1])
    expect(host.querySelector('.cp-said')!.textContent).toBe('That did not start. Try again in a moment.')
    // The third asking meets it too, and the fourth, which nobody pressed for, makes the start
    await enter()
    expect([ids().length, new Set(ids()).size, started.length]).toEqual([4, 1, 1])
    troubles = 2
    await open()
    await type('Make me a dashboard')
    await enter()
    await type('Make me a dashboard of Q4')
    await enter()
    expect([ids().length, ids()[5] === ids()[4], new Set(ids()).size]).toEqual([7, true, 3])
  })

  test('two presses before the first is answered send one start', async () => {
    let made!: () => void
    answer = async () =>
      new Promise((ok) => {
        made = () => ok({ key: 'wabcdefghijklmnop' })
      })
    await shown()
    await open()
    await type('Make me a dashboard')
    await act(async () => {
      area().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      area().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(starts()).toHaveLength(1)
    await act(async () => made())
  })

  test('that finishes while the person writes the next clears only what it sent', async () => {
    let made!: () => void
    answer = async (name) =>
      name === 'workspaces:start'
        ? new Promise((ok) => {
            made = () => ok({ key: 'wabcdefghijklmnop' })
          })
        : undefined
    await shown()
    await open()
    await type('Show the Q4 numbers')
    await key(area(), 'Enter')
    // While it is on its way, the person writes the next and adds a file to it
    await type('And then the November detail')
    await drop([new File(['x'], 'november.csv', { type: 'text/csv' })])
    await act(async () => made())
    await settle()
    expect(starts()).toHaveLength(1)
    expect(started).toEqual([['wabcdefghijklmnop', false]])
    // Its composer stays, where the next letter goes
    expect(document.activeElement).toBe(area())
    expect(area().value).toBe('And then the November detail')
    expect(chips()).toEqual(['november.csv'])
  })

  test('that finishes while the person writes on after its words clears those, and keeps what came after them', async () => {
    const held = slow()
    await shown()
    await open()
    await type('Show the Q4 numbers')
    await key(area(), 'Enter')
    await type('Show the Q4 numbers And then the November detail')
    await act(async () => held.make())
    await settle()
    expect(area().value).toBe('And then the November detail')
    expect(document.activeElement).toBe(area())
    // Words of their own that begin with the same letters are nothing of what was sent
    await type('Plan')
    await key(area(), 'Enter')
    await type('Planning is for later')
    await act(async () => held.make())
    await settle()
    expect(area().value).toBe('Planning is for later')
  })

  /** A backend whose answer to a start waits until it is let through, or refused. */
  const slow = () => {
    const held: { make: () => void; refuse: (err: unknown) => void } = { make: () => {}, refuse: () => {} }
    answer = async (name) =>
      name === 'workspaces:start'
        ? new Promise((ok, no) => {
            held.make = () => ok({ key: 'wabcdefghijklmnop' })
            held.refuse = no
          })
        : undefined
    return held
  }

  test('closed and opened again before it is answered, it is still the one start: Enter sends no second, and its answer clears the words and closes the composer', async () => {
    const held = slow()
    await shown()
    await open()
    await type('Show the Q4 numbers')
    await key(area(), 'Enter')
    await key(area(), 'Escape')
    // Kept, and said to be starting: they are no draft
    expect(restName()).toBe('Starting: Show the Q4 numbers')
    expect(restSays()).toBe('StartingShow the Q4 numbers')
    // The composer drawn afresh knows the start is on its way, and sends the kept words no second time
    await open()
    expect(composer()!.hasAttribute('data-busy')).toBe(true)
    await key(area(), 'Enter')
    await settle()
    expect(starts()).toHaveLength(1)
    await act(async () => held.make())
    await settle()
    expect(starts()).toHaveLength(1)
    expect(started).toEqual([['wabcdefghijklmnop', false]])
    expect(composer()).toBeNull()
    expect(restSays()).toBe('Make something new')
  })

  test('pressed while It cannot be reached, it says so, and goes when It can be', async () => {
    const held = slow()
    online = false
    await shown()
    await open()
    await type('Sort the photos')
    await key(area(), 'Enter')
    const note = host.querySelector('.cp-said') as HTMLElement
    expect(aloud()).toBe(note.querySelector('span')!.textContent)
    expect(note.textContent).toBe('Can’t reach It. The start goes when It is back. Keep this tab open.')
    expect(starts()).toHaveLength(1)
    online = true
    await act(async () => held.make())
    await settle()
    expect(started).toEqual([['wabcdefghijklmnop', false]])
  })

  test('with a file, pressed while It cannot be reached, it says that the file and the start go when It is back, and so over a connection that carries nothing', async () => {
    const said = () => host.querySelector('.cp-said')?.textContent ?? null
    for (const there of [false, true]) {
      const held = slow()
      online = there
      await shown()
      await open()
      await type('Sort the photos')
      await drop([new File(['x'], 'album.zip')])
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        await key(area(), 'Enter')
        // The browser makes the file's checksum in time of its own, which no clock here stands for
        for (const until = Date.now() + 5000; Date.now() < until && starts().length === 0; ) await act(async () => new Promise<void>((r) => setImmediate(r)))
        if (there) expect(said()).toBeNull()
        await act(async () => void vi.advanceTimersByTime(4100))
        expect(said()).toBe(
          there
            ? 'It has not answered yet. The start is made once it does.'
            : 'Can’t reach It. The files go when It is back, and the start with them. Keep this tab open.',
        )
      } finally {
        vi.useRealTimers()
      }
      online = true
      await act(async () => held.make())
      await settle()
      expect(said()).toBeNull()
      asked.length = 0
      act(() => root.unmount())
      host.remove()
    }
  })

  test('not answered for a few seconds over a connection that says it is there, it says so, and once it is answered no more', async () => {
    const held = slow()
    await shown()
    await open()
    await type('Sort the photos')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await key(area(), 'Enter')
      await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)))
      expect(host.querySelector('.cp-said')).toBeNull()
      await act(async () => void (await vi.advanceTimersByTimeAsync(1_500)))
      expect(host.querySelector('.cp-said')!.textContent).toBe('It has not answered yet. The start is made once it does.')
    } finally {
      vi.useRealTimers()
    }
    await act(async () => held.make())
    await settle()
    expect(started).toEqual([['wabcdefghijklmnop', false]])
  })

  test('answered after the composer was closed and something else written, it leaves those words and the composer as they are, and what is sent next is another start', async () => {
    const held = slow()
    await shown()
    await open()
    await type('Show the Q4 numbers')
    await key(area(), 'Enter')
    await key(area(), 'Escape')
    await open()
    await type('And then the November detail')
    await act(async () => held.make())
    await settle()
    expect(started).toEqual([['wabcdefghijklmnop', false]])
    expect(composer()).not.toBeNull()
    expect(area().value).toBe('And then the November detail')
    await key(area(), 'Enter')
    await settle(0)
    expect(starts()).toHaveLength(2)
    expect(starts()[1]!.args.prompt).toBe('And then the November detail')
    expect(starts()[1]!.args.clientId).not.toBe(starts()[0]!.args.clientId)
    await act(async () => held.make())
  })

  test('refused after the composer was closed, it says why beside the words it was refused for when the composer is opened again', async () => {
    const { ConvexError } = await import('convex/values')
    const held = slow()
    await shown()
    await open()
    await type('Show the Q4 numbers')
    await key(area(), 'Enter')
    await key(area(), 'Escape')
    await act(async () => held.refuse(new ConvexError({ code: 'unavailable', message: 'That machine is off.', off: true })))
    await settle()
    expect(started).toEqual([])
    expect(restName()).toBe('Draft: Show the Q4 numbers')
    await open()
    expect(composer()!.hasAttribute('data-busy')).toBe(false)
    expect(host.querySelector('.cp [role="alert"]')!.textContent).toBe('studio is off. Start It there, or choose another machine.')
  })

  test('opened filled in from a failed start, it holds what was asked and opens the choice to change, and starts nothing by itself', async () => {
    const { fillComposer } = await import('./startfill')
    await shown([machine, laptop])
    await act(async () =>
      fillComposer({
        prompt: 'Lay out three looks',
        machineId: 'm2',
        harness: 'claude-code',
        folder: '~/gone',
        pick: 'folder',
        note: 'The file sent with the first try cannot be sent again.',
      }),
    )
    await settle()
    expect(area().value).toBe('Lay out three looks')
    expect(control('machine')!.textContent).toBe('laptop')
    expect(control('folder')!.textContent).toBe('~/gone')
    expect(control('folder')!.getAttribute('aria-expanded')).toBe('true')
    expect(starts()).toHaveLength(0)
    await key(document.activeElement!, 'Escape')
    expect(host.querySelector('.cp-said')!.textContent).toContain('cannot be sent again')
    // Taken once: the history no longer holds it, and what it was filled in with is not remembered as a choice
    expect(history.state).toBeNull()
    expect(kept().machine).toBeUndefined()
  })

  test('filled in with the model, the effort, how it asks and the screen of a failed start, it is made with them, and none of them is what a later start begins with', async () => {
    const { fillComposer } = await import('./startfill')
    localStorage.setItem(
      'it.start.choices',
      JSON.stringify({ machine: 'm1', model: { 'claude-code': 'sonnet' }, effort: { 'claude-code': 'low' }, mode: { 'claude-code': 'default' } }),
    )
    const was = kept()
    const failed = { prompt: 'Book the hotel', machineId: 'm1', harness: 'claude-code', folder: '~/gone', mode: 'bypassPermissions' }
    const fill = (more: object) => act(async () => fillComposer({ ...failed, ...more }))
    const says = () => ['model', 'asks', 'show'].map((name) => control(name)!.textContent)
    await shown([machine, laptop])
    await open()
    const own = says()
    await click(control('show'))
    await click(row('TV'))
    // Emptied and closed, what it brought is gone, and the screen chosen before is back
    await fill({ model: 'opus', effort: 'max', showOn: null })
    expect(says()).toEqual(['Opus 5.5Max', 'Never asks', 'this screen'])
    await type('')
    await key(area(), 'Escape')
    await open()
    expect(says()).toEqual([own[0], own[1], 'TV'])
    await click(control('show'))
    await click(row('this screen'))
    // The app's own model and effort are carried over as well as chosen ones, and so is another screen
    await fill({ model: null, effort: null, showOn: 'd-tv' })
    expect(says()).toEqual(['Claude Code’s default', 'Never asks', 'TV'])
    expect(host.querySelector('.cp-said')).toBeNull()
    await fill({ model: 'opus', effort: 'max', showOn: 'd-tv' })
    await key(area(), 'Enter')
    await settle()
    expect(starts().at(-1)!.args).toMatchObject({ model: 'opus', effort: 'max', mode: 'bypassPermissions', showOn: 'd-tv', folder: '~/gone' })
    await open()
    expect(says()).toEqual(own)
    expect(kept()).toEqual(was)
    // The screen it was for is the one this is
    await fill({ model: 'opus', effort: 'max', showOn: 'd-here' })
    expect([control('show')!.textContent, host.querySelector('.cp-said')]).toEqual(['this screen', null])
    // What it brought was for that app on that machine: with another chosen, what is remembered counts again
    await click(control('machine'))
    await click(row('laptop'))
    expect(says()[0]).toBe(own[0])
  })

  test('filled in over a draft, it puts the draft and its files aside, says so, sends none of them, and has them back once the start is made', async () => {
    const { fillComposer } = await import('./startfill')
    const { ASIDE_SAYS } = await import('./composer')
    const names = () => [...host.querySelectorAll('.cp-att b')].map((b) => b.textContent)
    const fill = (prompt: string, files: File[] = []) =>
      act(async () => fillComposer({ prompt, machineId: 'm1', harness: 'claude-code', folder: '~/code/it-site' }, files))
    await shown([machine, laptop])
    await open()
    await type('Write the long letter')
    await drop([new File(['x'], 'contract.pdf')])
    await fill('Book the hotel', [new File(['y'], 'dates.txt')])
    await settle()
    expect([area().value, names()]).toEqual(['Book the hotel', ['dates.txt']])
    expect(host.querySelector('.cp-said')!.textContent).toContain(ASIDE_SAYS)
    // Changed for it and back, neither is lost: what was typed into the filled words is somebody's words
    await type('Book the hotel by the sea')
    await click([...host.querySelectorAll('.cp button')].find((b) => b.textContent === 'Bring it back'))
    expect([area().value, names()]).toEqual(['Write the long letter', ['contract.pdf']])
    await click([...host.querySelectorAll('.cp button')].find((b) => b.textContent === 'Bring it back'))
    expect([area().value, names()]).toEqual(['Book the hotel by the sea', ['dates.txt']])
    // Filled in once more over words nobody changed, those are not kept as if they were the person's
    await click([...host.querySelectorAll('.cp-att-x')][0])
    await key(area(), 'Enter')
    await settle()
    expect(starts().at(-1)!.args).toMatchObject({ prompt: 'Book the hotel by the sea' })
    expect(restName()).toBe('Draft: Write the long letter')
    await open()
    expect(names()).toEqual(['contract.pdf'])
    expect(host.querySelector('.cp-said')).toBeNull()
    await fill('Book the train')
    await fill('Book the plane')
    await type('')
    await key(area(), 'Escape')
    expect(restName()).toBe('Draft: Write the long letter')
  })
})

describe('on a phone', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('720px'), addEventListener() {}, removeEventListener() {} }))
  })

  test('the composer has no mark for more room, and says the folder by its last part', async () => {
    await shown([{ ...machine, folders: [{ path: '/home/ana/programming/it', name: 'it', at: NOW }] }])
    await open()
    expect(host.querySelector('[aria-label="More room"]')).toBeNull()
    expect(control('folder')!.textContent).toBe('…/it')
    expect(control('folder')!.querySelector('.cp-path')!.getAttribute('title')).toBe('/home/ana/programming/it')
  })

  test('how it asks is told before Start is pressed: it is named to a reader of the screen, and each way has a picture of its own', async () => {
    await shown()
    await open()
    expect(nameOf(control('asks')!)).toBe('How it asks: Auto')
    const { askings } = await import('./composer-data')
    const { askGlyph } = await import('./composer-menus')
    const pictures = (harness: string) => askings(harness).map((a) => askGlyph(a))
    for (const harness of ['claude-code', 'codex']) expect([harness, new Set(pictures(harness)).size]).toEqual([harness, askings(harness).length])
  })

  test('a menu is a sheet with a handle, which asks for no keyboard, tells the composer how tall it is, and closes on a press behind it', async () => {
    await shown()
    await open()
    await click(control('model'))
    const sheet = pop()!
    expect(sheet.classList.contains('pop--sheet')).toBe(true)
    expect(sheet.querySelector('.pop-handle')).not.toBeNull()
    // The keys are on the sheet itself, and in no field, so no keyboard comes up
    expect(document.activeElement).toBe(sheet)
    expect(document.documentElement.dataset.sheet).toBe('open')
    expect(document.documentElement.style.getPropertyValue('--sheet-h')).toMatch(/px$/)
    await click(document.querySelector('.pop-ground'))
    expect(pop()).toBeNull()
    expect(document.documentElement.dataset.sheet).toBeUndefined()
    expect(document.activeElement).toBe(area())
  })

  test('a sheet goes down with the finger that draws it, and closes as it is let go far enough down; brought back up first, it stays', async () => {
    await shown()
    await open()
    await click(control('model'))
    const sheet = pop()!
    const finger = (type: string, y: number) =>
      act(async () => void sheet.querySelector('.pop-handle')!.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: 195, clientY: y })))
    await finger('pointerdown', 500)
    await finger('pointermove', 620)
    // It is still there under the finger, as far down as that is
    expect([pop(), sheet.style.translate]).toEqual([sheet, '0 120px'])
    await finger('pointermove', 510)
    await finger('pointerup', 510)
    expect([pop(), sheet.style.translate]).toEqual([sheet, ''])
    // Drawn up it goes nowhere
    await finger('pointerdown', 500)
    await finger('pointermove', 400)
    expect(sheet.style.translate).toBe('0 0px')
    await finger('pointermove', 560)
    await finger('pointerup', 560)
    expect(pop()).toBeNull()
  })

  test('Back closes the sheet, and then the composer with what is written in it kept, and only then leaves Pages', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: /720px|pointer: coarse/.test(q), addEventListener() {}, removeEventListener() {} }))
    history.replaceState(null, '', '/machines')
    history.pushState(null, '', '/')
    const back = () =>
      act(async () => {
        history.back()
        await new Promise((r) => setTimeout(r, 40))
      })
    await shown()
    await open()
    await type('Plan the week')
    await click(control('folder'))
    await back()
    expect([pop(), area()?.value, location.pathname]).toEqual([null, 'Plan the week', '/'])
    await back()
    expect([composer(), restName(), location.pathname]).toEqual([null, 'Draft: Plan the week', '/'])
    await back()
    expect(location.pathname).toBe('/machines')
  })

  test('a sheet whose field is typed in takes the whole height, and the window’s change of size closes nothing', async () => {
    await shown()
    await open()
    await click(control('folder'))
    const f = pop()!.querySelector('input') as HTMLInputElement
    await act(async () => f.focus())
    expect(pop()!.dataset.typing).toBe('')
    expect(document.documentElement.dataset.sheet).toBe('typing')
    // The keyboard comes, and goes: the window is made smaller and larger again
    await act(async () => {
      window.dispatchEvent(new Event('resize'))
      window.dispatchEvent(new Event('resize'))
    })
    expect(pop()).not.toBeNull()
    await act(async () => f.blur())
    expect(pop()!.dataset.typing).toBeUndefined()
    expect(document.documentElement.dataset.sheet).toBe('open')
  })

  test('what a choice says of itself has a row of its own over the thin row', async () => {
    await shown([machine, laptop])
    await open()
    await click(control('model'))
    await click(side('OpenCode'))
    await click(row('OpenCode’s default'))
    expect(host.querySelector('.cp-note-row .cp-note span')!.textContent).toBe('Moved to laptop')
    expect(host.querySelector('.cp-where .cp-note')).toBeNull()
  })
})

describe('what the composer says it used, for the counts of how It is used', () => {
  let sender: Root
  let senderHost: HTMLElement
  const used = () => asked.filter((a) => a.name === 'displays:used').map((a) => a.args.feature)
  beforeEach(async () => {
    // The pill's first word has been seen to its end, and is not drawn
    localStorage.setItem('it.pillHint', 'seen')
    const m = await import('./used')
    m.resetUsed()
    const client = { connectionState: () => ({ isWebSocketConnected: true }), mutation: call }
    function Sender() {
      m.useUsedSender(client as never, 0)
      return null
    }
    senderHost = document.body.appendChild(document.createElement('div'))
    sender = createRoot(senderHost)
    await act(async () => sender.render(createElement(Sender)))
  })
  afterEach(() => {
    act(() => sender.unmount())
    senderHost.remove()
  })

  test('a start that was made is counted as sent, and nothing of what it asked goes with it', async () => {
    await shown()
    await open()
    await type('Make me a private dashboard')
    await key(area(), 'Enter')
    await settle()
    expect(starts()).toHaveLength(1)
    expect(used()).toEqual(['composer_click', 'start_pressed'])
    expect(JSON.stringify(asked.filter((a) => a.name === 'displays:used'))).not.toContain('dashboard')
  })

  test('a start that is refused is counted as sent and as failed', async () => {
    const { ConvexError } = await import('convex/values')
    answer = async () => {
      throw new ConvexError({ code: 'unavailable', message: 'That machine is off.', off: true })
    }
    await shown()
    await open()
    await type('Make me a dashboard')
    await key(area(), 'Enter')
    await settle()
    expect(used()).toEqual(['composer_click', 'start_pressed', 'start_failed'])
  })

  test('with no agent app on any machine, the start asked for is counted as that, and once in a while however often it is asked', async () => {
    await shown([{ ...machine, harnesses: [], wanted: [], starts: [] }])
    await open()
    await type('Make me a dashboard')
    await key(area(), 'Enter')
    await key(area(), 'Enter')
    await click(host.querySelector('.cp-send'))
    expect(starts()).toHaveLength(0)
    expect(used()).toEqual(['composer_click', 'start_no_app'])
  })
})
