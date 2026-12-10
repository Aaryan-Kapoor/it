// The pill and the composer in a stand-in browser with a stand-in backend. The pill at rest is one
// button that says "Make something new" or the draft that was left. Open, it is the composer:
// Enter starts with the choices as they stand, Shift and Enter is a new line, Ctrl and Enter starts
// and asks for the page to be opened, and Escape closes a menu first and then the composer, which
// keeps the draft. Every choice is made in a menu, which offers only what can be started and says
// of the rest what is true of it at its row's edge. A model whose app is on another machine moves
// the run there and says so with a way back. Every choice but the screen is remembered. Files go
// with a start in the backend's five steps under one start id, long pasted text becomes a file, a
// refusal is said in the composer, and a failed start opens it filled in.
import { getFunctionName } from 'convex/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const NOW = Date.now()
const asked: { name: string; args: Record<string, unknown> }[] = []
let answer: (name: string, args: Record<string, unknown>) => Promise<unknown> = async () => ({ key: 'wabcdefghijklmnop' })
const call = async (fn: unknown, args: Record<string, unknown>) => {
  const name = getFunctionName(fn as never)
  asked.push({ name, args })
  return answer(name, args)
}
vi.mock('convex/react', () => ({
  useConvex: () => ({ mutation: call, action: call, query: call }),
  useMutation: (fn: unknown) => (args: Record<string, unknown>) => call(fn, args),
  useQuery: () => undefined,
}))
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
async function shown(machines: unknown[] = [machine], screens: unknown[] = SCREENS) {
  const { Pill } = await import('./pill')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () =>
    root.render(
      createElement(Pill, {
        machines: machines as never,
        screens: screens as never,
        now: Date.now(),
        onStarted: (key, open) => void started.push([key, open]),
      }),
    ),
  )
}
const settle = (ms = 30) => act(async () => new Promise((r) => setTimeout(r, ms)))
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click())
const rest = () => host.querySelector('.pl-words') as HTMLButtonElement | null
const composer = () => host.querySelector('.cp') as HTMLElement | null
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
  asked.length = 0
  started.length = 0
  localStorage.clear()
  takes = true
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
  test('is one button that says what it is for, and holds nothing else', async () => {
    await shown()
    const pill = host.querySelector('.pl') as HTMLElement
    expect(pill.dataset.shape).toBe('rest')
    expect([...pill.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Make something new'])
    expect(composer()).toBeNull()
    expect(host.querySelector('.pl-veil')).toBeNull()
  })

  test('holds nothing at its right end while no page needs the person', async () => {
    await shown()
    expect([...host.querySelectorAll('.pl button')].map((b) => b.textContent)).toEqual(['Make something new'])
    expect(host.querySelector('.pl-end')).toBeNull()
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
    expect(rest()!.textContent).toBe('Lay out three looks for the home page')
    expect(rest()!.dataset.draft).toBe('')
    await settle()
    expect(document.activeElement).toBe(rest())
    await open()
    expect(area().value).toBe('Lay out three looks\nfor the home page')
    // Drawn again from nothing, as when Pages is left and come back to, it still has it
    act(() => root.unmount())
    host.remove()
    await shown()
    expect(rest()!.textContent).toBe('Lay out three looks for the home page')
  })

  test('lets go of the draft when this browser lets go of what it keeps for the person', async () => {
    const { forgetAll } = await import('./lib')
    await shown()
    await open()
    await type('Something of my own')
    await key(area(), 'Escape')
    await act(async () => forgetAll('user-1'))
    expect(rest()!.textContent).toBe('Make something new')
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
    expect(rest()!.textContent).toBe('Make something new')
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
    expect(rest()!.textContent).toBe('Make me a dashboard')
    // A third is no longer the pill's: it is left for the search, or for nothing
    const third = await key(rest()!, 'Escape')
    expect(third.defaultPrevented).toBe(false)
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
  test('the box row is the plus, the model, how it asks and send, and the thin row the machine, the folder and the screen', async () => {
    await shown()
    await open()
    expect([...host.querySelectorAll('.cp-row button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Add', 'Model', 'How it asks', 'Start'])
    expect([...host.querySelectorAll('.cp-where button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Machine', 'Folder', 'Show on'])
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
    // An effort leaves the menu open, and pressed again goes back to the app's own
    expect(pop()).not.toBeNull()
    expect(control('model')!.textContent).toBe('Sonnet 5.5Max')
    // Codex has its own, and coming back to Claude Code brings its choice back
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
    // Enter takes the first that was found
    await field('gpt')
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
    expect(note.getAttribute('role')).toBe('status')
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
  const tower = { ...machine, id: 'm3', name: 'tower', runsIt: false, lastSeenAt: NOW - 2 * 3_600_000 }
  const bare = { ...machine, id: 'm4', name: 'attic', runsIt: false, harnesses: [], wanted: [], starts: [] }

  test('lists the machines, one that cannot be used dim with its state, and one that lacks the chosen app with that said', async () => {
    localStorage.setItem('it.start.choices', JSON.stringify({ app: { m1: 'codex' } }))
    await shown([machine, laptop, tower, { ...tower, id: 'm5', name: 'shed', off: true }, bare])
    await open()
    await click(control('machine'))
    expect(rows().map(said)).toEqual([
      ['studio', null],
      ['laptop', 'no Codex'],
      ['tower', 'offline'],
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
    const sw = pop()!.querySelector('.pop-switch button') as HTMLButtonElement
    expect(pop()!.querySelector('.pop-switch span')!.textContent).toBe('In T3 Code')
    expect(sw.getAttribute('aria-checked')).toBe('false')
    await click(sw)
    expect(sw.getAttribute('aria-checked')).toBe('true')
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

  test('a machine that is offline says so on its control, and Enter starts nothing and opens the machines', async () => {
    localStorage.setItem('it.start.choices', JSON.stringify({ machine: 'm3' }))
    await shown([machine, tower])
    await open()
    expect(control('machine')!.textContent).toBe('tower · offline')
    await type('Make me a dashboard')
    await key(area(), 'Enter')
    expect(starts()).toHaveLength(0)
    expect(rows().map(said)).toEqual([
      ['studio', null],
      ['tower', 'offline'],
    ])
    await click(row('studio'))
    expect(control('machine')!.textContent).toBe('studio')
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

  test('with no folder yet the control says so, and Enter opens the folders', async () => {
    await shown([{ ...machine, folders: [] }])
    await open()
    expect(control('folder')!.textContent).toBe('no folder')
    await type('go')
    await key(area(), 'Enter')
    expect(starts()).toHaveLength(0)
    expect(pop()!.querySelector('input')!.getAttribute('aria-label')).toBe('Path')
  })
})

describe('the screen it is shown on', () => {
  test('lists this screen and the others by name, one that cannot be shown on dim with why', async () => {
    await shown()
    await open()
    await click(control('show'))
    expect(rows().map(said)).toEqual([
      ['this screen', null],
      ['TV', null],
      ['Desk tablet', 'locked'],
      ['Old laptop', 'not paired'],
    ])
    expect(rows().map((r) => r.getAttribute('aria-disabled'))).toEqual([null, null, 'true', 'true'])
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
  test('every choice but the screen is there in a composer drawn afresh', async () => {
    await shown([machine, laptop])
    await open()
    await click(control('model'))
    await click(side('Codex'))
    await click(row('GPT-6.2-Sol'))
    await click(control('model'))
    await click([...pop()!.querySelectorAll('.pop-seg button')].find((b) => b.textContent === 'High'))
    await key(document.activeElement!, 'Escape')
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
})

describe('what goes with it', () => {
  test('the plus opens Files alone: nothing here names a page or a command', async () => {
    await shown()
    await open()
    await click(control('plus'))
    expect(rows().map((r) => r.textContent)).toEqual(['Files'])
    const chooser = host.querySelector('.cp input[type="file"]') as HTMLInputElement
    const pressed = vi.spyOn(chooser, 'click')
    await click(row('Files'))
    expect(pressed).toHaveBeenCalledOnce()
    expect(pop()).toBeNull()
  })

  test('files dropped anywhere on Pages are attached, as chips over the words, and open the composer', async () => {
    await shown()
    await drop([new File(['sketch'], 'hero-sketch.png', { type: 'image/png' }), new File(['# home'], 'home.md', { type: 'text/markdown' })])
    expect(composer()).not.toBeNull()
    expect(chips()).toEqual(['hero-sketch.png', 'home.md'])
    expect(host.querySelector('.cp-atts')!.nextElementSibling).toBe(area())
    await click(host.querySelector('[aria-label="Take off home.md"]'))
    expect(chips()).toEqual(['hero-sketch.png'])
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
    await settle()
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

describe('a start', () => {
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
      throw new ConvexError({ code: 'conflict', message: 'That screen is locked to another page. Unlock it there first.', locked: true })
    }
    await shown()
    await open()
    await click(control('show'))
    await click(row('TV'))
    await type('A scoreboard')
    await key(area(), 'Enter')
    await settle()
    expect(host.querySelector('.cp [role="alert"]')!.textContent).toBe('That screen is locked to another page. Unlock it there first.')
    // Not started, the screen stays chosen
    expect(control('show')!.textContent).toBe('TV')
  })

  test('pressed again after a lost answer is the same start, and one changed meanwhile is another', async () => {
    answer = async () => {
      throw new Error('The connection was lost.')
    }
    await shown()
    await open()
    await type('Make me a dashboard')
    await key(area(), 'Enter')
    await settle()
    await key(area(), 'Enter')
    await settle()
    expect(starts()).toHaveLength(2)
    expect(starts()[1]!.args.clientId).toBe(starts()[0]!.args.clientId)
    await type('Make me a dashboard of Q4')
    await key(area(), 'Enter')
    await settle()
    expect(starts()[2]!.args.clientId).not.toBe(starts()[0]!.args.clientId)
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
    expect(rest()!.textContent).toBe('And then the November detail')
    await open()
    expect(chips()).toEqual(['november.csv'])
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
    expect(rest()!.textContent).toBe('Show the Q4 numbers')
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
    expect(rest()!.textContent).toBe('Make something new')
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
    expect(rest()!.textContent).toBe('Show the Q4 numbers')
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
