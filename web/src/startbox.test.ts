// The start box in a stand-in browser with a stand-in backend: Enter starts with the choices as
// they stand and goes to the workspace at once, Shift and Enter is a new line, Tab takes the
// example, the box holds only what is typed, the attach button and Start, and the choices are one
// line under it that is never cut off, the one picker is worked with the keyboard and never takes
// what cannot be started, a model and an effort are offered only where the machine offers them and
// are remembered for each app, a mode only for the apps It gives one, a refusal is said under the
// box, files go with a start in the backend's five steps under one start id, a file that cannot go
// is said at once, and the box opens filled in from a failed start.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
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
/** What the stand-in backend says it takes: files with a start. */
let takes = true
const went: string[] = []
vi.mock('./lib', async (original) => ({
  ...(await original<typeof import('./lib')>()),
  navigate: (to: string) => void went.push(to),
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

let root: Root
let host: HTMLElement
async function shown(machines: unknown[] = [machine], first = false) {
  const { StartBox } = await import('./startbox')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement(StartBox, { machines: machines as never, now: Date.now(), first })))
}
/** Files dropped onto the box, as a browser gives them. */
async function drop(files: File[]) {
  const box = host.querySelector('.hm-composer') as HTMLElement
  const dataTransfer = { types: ['Files'], files, items: files.map(() => ({ webkitGetAsEntry: () => ({ isDirectory: false }) })), dropEffect: 'none' }
  await act(async () => {
    for (const type of ['dragenter', 'dragover', 'drop']) {
      const e = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(e, 'dataTransfer', { value: dataTransfer })
      box.dispatchEvent(e)
    }
  })
}
/** A file of a given size, which holds a few bytes but says it is as large as asked. */
function sized(name: string, size: number, type = 'application/octet-stream'): File {
  const f = new File(['x'], name, { type })
  Object.defineProperty(f, 'size', { value: size })
  return f
}
const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)))
const area = () => host.querySelector('textarea') as HTMLTextAreaElement
async function type(text: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  await act(async () => {
    set.call(area(), text)
    area().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function key(on: Element, k: string, more: KeyboardEventInit = {}) {
  await act(async () => {
    on.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }))
  })
}
const starts = () => asked.filter((a) => a.name === 'workspaces:start')
const chip = (name: string) => host.querySelector(`[data-picker="${name}"]`) as HTMLButtonElement
const picker = () => host.querySelector('.hm-pk') as HTMLElement | null
const options = (group: string) =>
  [...(picker()?.querySelectorAll(`.hm-pk-col[data-g="${group}"] [role="option"], .hm-pk-band [role="option"]`) ?? [])].filter((o) =>
    o.id.startsWith(`hm-opt-${group}-`),
  ) as HTMLElement[]
const option = (group: string, text: string) => options(group).find((o) => o.textContent?.includes(text))!
const hint = () => host.querySelector('.hm-hint') as HTMLElement | null
async function search(text: string) {
  const field = picker()!.querySelector('input') as HTMLInputElement
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    set.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  asked.length = 0
  went.length = 0
  localStorage.clear()
  takes = true
  history.replaceState(null, '', '/')
  answer = async () => ({ key: 'wabcdefghijklmnop' })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('the start box', () => {
  test('Enter starts with the choices as they stand, and the same window goes to the workspace', async () => {
    await shown()
    await type('Make me a dashboard')
    await key(area(), 'Enter')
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
    // Default is the app's own model and effort, and is sent as nothing
    expect(starts()[0]!.args.via).toBeUndefined()
    expect(starts()[0]!.args.model).toBeUndefined()
    expect(starts()[0]!.args.effort).toBeUndefined()
    expect(went).toEqual(['/w/wabcdefghijklmnop'])
    expect(area().value).toBe('')
  })

  test('Shift and Enter is a new line, and Start with nothing typed starts nothing and says what to do', async () => {
    await shown()
    await act(async () => (host.querySelector('.hm-start') as HTMLButtonElement).click())
    expect(starts()).toHaveLength(0)
    expect(hint()!.textContent).toBe('Say what you want first, or press Tab to take the example.')
    await type('two')
    await key(area(), 'Enter', { shiftKey: true })
    expect(starts()).toHaveLength(0)
  })

  test('Tab takes the example in an empty box', async () => {
    await shown()
    await key(area(), 'Tab')
    expect(area().value).toBe('Make me a dashboard for this project that I can leave open')
  })

  test('the box holds only what is typed, the attach button and Start, and the choices are one line under it', async () => {
    await shown()
    const box = host.querySelector('.hm-composer') as HTMLElement
    expect([...box.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Attach files or pictures', 'Start'])
    expect(box.querySelector('[data-picker]')).toBeNull()
    const line = host.querySelector('.hm-line') as HTMLElement
    expect(line.previousElementSibling).toBe(box)
    expect([...line.querySelectorAll('[data-picker]')].map((p) => p.getAttribute('data-picker'))).toEqual(['app', 'mode', 'folder'])
  })

  test('the line says the app with its model and effort, the mode by itself, and the folder by its name, with the whole path to the pointer', async () => {
    await shown()
    expect(chip('app').textContent).toBe('Claude Code')
    expect(chip('mode').textContent).toBe('Auto')
    expect(chip('mode').getAttribute('aria-label')).toBe('Mode: Auto')
    // One machine can start an agent, so the machine is not said
    expect(chip('machine')).toBeNull()
    expect(chip('folder').textContent).toBe('it-site')
    expect(chip('folder').getAttribute('data-tip')).toContain('~/code/it-site')
    expect(chip('folder').getAttribute('aria-label')).toBe('Folder: ~/code/it-site')
    localStorage.setItem('it.start.choices', JSON.stringify({ model: { 'claude-code': 'opus' }, effort: { 'claude-code': 'high' } }))
    act(() => root.unmount())
    host.remove()
    await shown()
    expect(chip('app').textContent).toBe('Claude Code · Opus 5.5 · High')
    expect(chip('app').getAttribute('aria-label')).toBe('Agent app: Claude Code · Claude Opus 5.5 · High effort')
    expect(chip('mode').textContent).toBe('Auto')
  })

  test('each part of the line opens the picker where it is chosen: the app and the mode who starts it, the folder and the machine where', async () => {
    const tower = { ...machine, id: 'm2', name: 'tower', runsIt: false, system: 'linux' }
    await shown([machine, tower])
    await act(async () => chip('mode').click())
    expect(picker()!.dataset.pane).toBe('agent')
    expect(picker()!.querySelector('.is-active')!.id).toMatch(/^hm-opt-mode-/)
    expect(chip('mode').getAttribute('aria-expanded')).toBe('true')
    expect(chip('app').getAttribute('aria-expanded')).toBe('false')
    await act(async () => chip('machine').click())
    expect(picker()!.dataset.pane).toBe('where')
    expect(picker()!.querySelector('.is-active')!.id).toMatch(/^hm-opt-machine-/)
    expect(chip('machine').getAttribute('aria-expanded')).toBe('true')
    // Pressed again, the part that opened it closes it
    await act(async () => chip('machine').click())
    expect(picker()).toBeNull()
  })

  test('a long machine name and a long folder are said whole, the words are made short before the line goes to a second row, and nothing in it is ever cut off', async () => {
    const zephyrus = {
      ...machine,
      id: 'm1',
      name: 'cbak-zephyrus-g16',
      starts: [...machine.starts, 't3:claude-code'],
      folders: [{ path: '/home/cbak/programming/it-start', name: 'it-start', at: NOW }],
      startModels: { ...machine.startModels, 't3:claude-code': machine.startModels['claude-code'] },
    }
    const studio = { ...machine, id: 'm2', name: 'studio', runsIt: false }
    localStorage.setItem(
      'it.start.choices',
      JSON.stringify({
        machine: 'm1',
        app: { m1: 't3:claude-code' },
        model: { 't3:claude-code': 'opus' },
        effort: { 't3:claude-code': 'high' },
        mode: { 'claude-code': 'bypassPermissions' },
      }),
    )
    // A stand-in for the browser's layout: each part is as wide as its words, and a part that no longer fits in the room goes to the next row
    let room = 1000
    const top = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop')!
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get(this: HTMLElement) {
        if (!this.classList.contains('hm-part')) return 0
        const parts = [...(this.parentElement?.children ?? [])]
        const before = parts.slice(0, parts.indexOf(this) + 1).reduce((n, p) => n + (p.textContent?.length ?? 0) + 4, 0)
        return before > room ? 30 : 0
      },
    })
    try {
      await shown([zephyrus, studio])
      expect(chip('app').textContent).toBe('Claude Code in T3 Code · Opus 5.5 · High')
      expect(chip('mode').textContent).toBe('Bypass Permissions')
      expect(chip('machine').textContent).toBe('cbak-zephyrus-g16')
      expect(chip('folder').textContent).toBe('it-start')
      expect(chip('folder').getAttribute('data-tip')!.split('\n')[0]).toBe('/home/cbak/programming/it-start')
      act(() => root.unmount())
      host.remove()
      // Too little room for the whole words: the mode is made short first, and then the app's name
      room = 90
      await shown([zephyrus, studio])
      expect(chip('mode').textContent).toBe('Bypass')
      expect(chip('app').textContent).toBe('Claude Code in T3 Code · Opus 5.5 · High')
      act(() => root.unmount())
      host.remove()
      room = 80
      await shown([zephyrus, studio])
      expect(chip('mode').textContent).toBe('Bypass')
      expect(chip('app').textContent).toBe('Claude Code · Opus 5.5 · High')
      // The machine and the folder are never made shorter
      expect(chip('machine').textContent).toBe('cbak-zephyrus-g16')
      expect(chip('folder').textContent).toBe('it-start')
      expect(chip('mode').getAttribute('aria-label')).toBe('Mode: Bypass Permissions')
      expect(chip('app').getAttribute('aria-label')).toBe('Agent app: Claude Code in T3 Code · Claude Opus 5.5 · High effort')
      act(() => root.unmount())
      host.remove()
      // Where nothing makes it one row, it goes to a second row in its whole words, since making them short would gain nothing
      room = 60
      await shown([zephyrus, studio])
      expect(chip('mode').textContent).toBe('Bypass Permissions')
      expect(chip('app').textContent).toBe('Claude Code in T3 Code · Opus 5.5 · High')
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'offsetTop', top)
    }
  })

  test('the line’s stylesheet lets it go to a second row and cuts none of its words', () => {
    const sheet = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'home.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const rules = [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, sel]) => /\.hm-(line|part)/.test(sel!))
    expect(rules.length).toBeGreaterThan(0)
    for (const [, sel, body] of rules) {
      expect(body, sel).not.toMatch(/text-overflow|overflow:\s*hidden|white-space:\s*nowrap|-webkit-line-clamp/)
    }
    expect(rules.find(([, sel]) => sel!.trim() === '.hm-line')![2]).toMatch(/flex-wrap:\s*wrap/)
  })

  test('the app opens who starts it, and the arrows move as the eye does: down a column, across the columns, and down into the mode', async () => {
    await shown()
    await act(async () => chip('app').click())
    expect(picker()!.dataset.pane).toBe('agent')
    expect(chip('app').getAttribute('aria-expanded')).toBe('true')
    const box = picker()!
    // The highlight begins on what is chosen
    expect(box.querySelector('.is-active')!.textContent).toContain('Claude Code')
    await key(box, 'ArrowDown')
    expect(box.querySelector('.is-active')!.textContent).toContain('Codex')
    await key(box, 'ArrowUp')
    await key(box, 'ArrowRight')
    expect(box.querySelector('.is-active')!.id).toMatch(/^hm-opt-model-/)
    await key(box, 'ArrowRight')
    expect(box.querySelector('.is-active')!.id).toMatch(/^hm-opt-effort-/)
    for (let n = 0; n < 4; n++) await key(box, 'ArrowDown')
    // Down from the last effort is the mode, and along it the arrows go across
    expect(box.querySelector('.is-active')!.id).toMatch(/^hm-opt-mode-/)
    await key(box, 'ArrowRight')
    await key(box, 'Enter')
    expect(chip('mode').textContent).toBe('Accept edits')
    // Tab crosses to where it runs, and Escape closes and gives the keyboard back to the box
    await key(box, 'Tab')
    expect(picker()!.dataset.pane).toBe('where')
    expect(chip('folder').getAttribute('aria-expanded')).toBe('true')
    await key(picker()!, 'Escape')
    expect(picker()).toBeNull()
    expect(document.activeElement).toBe(area())
  })

  test('a model and an effort chosen go with the start, and are remembered for that app alone', async () => {
    await shown()
    await act(async () => chip('app').click())
    expect(options('model').map((o) => o.textContent)).toEqual(['Default', 'Claude Opus 5.5', 'Claude Sonnet 5.5'])
    expect(options('effort').map((o) => o.textContent)).toEqual(['Default', 'Low', 'High', 'Max'])
    expect(picker()!.querySelector('.hm-pk-note')!.textContent).toBe('Default is whatever Claude Code is set to use on studio.')
    await act(async () => option('model', 'Sonnet').click())
    await act(async () => option('effort', 'Max').click())
    expect(chip('app').textContent).toBe('Claude Code · Sonnet 5.5 · Max')
    expect(chip('mode').textContent).toBe('Auto')
    // Codex has its own, and coming back to Claude Code brings its choice back
    await act(async () => option('app', 'Codex').click())
    expect(chip('app').textContent).toBe('Codex')
    expect(chip('mode').textContent).toBe('Approve for me')
    expect(options('model').find((o) => o.getAttribute('aria-selected') === 'true')!.textContent).toBe('Default')
    await act(async () => option('app', 'Claude Code').click())
    expect(chip('app').textContent).toBe('Claude Code · Sonnet 5.5 · Max')
    await type('Make me a dashboard')
    await key(area(), 'Enter')
    expect(starts()[0]!.args).toMatchObject({ harness: 'claude-code', model: 'sonnet', effort: 'max', mode: 'auto' })
  })

  test('an app the machine offers no model for has no model or effort, and one It gives no mode has no mode either', async () => {
    await shown()
    await act(async () => chip('app').click())
    await act(async () => option('app', 'Hermes Agent').click())
    expect(options('model')).toHaveLength(0)
    expect(options('effort')).toHaveLength(0)
    expect(picker()!.querySelector('.hm-pk-band')).toBeNull()
    expect(picker()!.dataset.cols).toBe('1')
    expect(chip('app').textContent).toBe('Hermes Agent')
    expect(chip('mode')).toBeNull()
    await type('Play chess with me')
    await key(area(), 'Enter')
    expect(starts()[0]!.args).toMatchObject({ harness: 'hermes' })
    expect(starts()[0]!.args.mode).toBeUndefined()
    expect(starts()[0]!.args.model).toBeUndefined()
  })

  test('an app that cannot start is dimmed with its reason, is never chosen, and says why with the one thing that puts it right', async () => {
    await shown()
    await act(async () => chip('app').click())
    const pi = option('app', 'Pi')
    expect(pi.getAttribute('aria-disabled')).toBe('true')
    expect(pi.querySelector('.hm-opt-n')!.textContent).toBe('Too old')
    await act(async () => pi.click())
    expect(chip('app').textContent).toContain('Claude Code')
    expect(picker()!.querySelector('.hm-pk-foot')!.textContent).toContain('Pi 0.31 is too old for It.')
    expect(picker()!.querySelector('.hm-fix')!.textContent).toBe('Fix on Machines')
    await act(async () => (picker()!.querySelector('.hm-fix') as HTMLButtonElement).click())
    expect(went).toEqual(['/machines'])
  })

  test('the search looks through both halves, dims what does not match, and a path typed is offered as the folder', async () => {
    await shown()
    await act(async () => chip('app').click())
    await search('dex')
    expect(option('app', 'Codex').classList.contains('is-miss')).toBe(false)
    expect(option('app', 'Claude Code').classList.contains('is-miss')).toBe(true)
    await search('~/code/new-thing')
    expect(picker()!.dataset.pane).toBe('where')
    expect(option('folder', 'Use ~/code/new-thing').classList.contains('is-active')).toBe(true)
    await key(picker()!, 'Enter')
    expect(chip('folder').textContent).toBe('new-thing')
    expect(chip('folder').getAttribute('aria-label')).toBe('Folder: ~/code/new-thing')
    await type('go')
    await key(area(), 'Enter')
    expect(starts()[0]!.args.folder).toBe('~/code/new-thing')
    expect(JSON.parse(localStorage.getItem('it.start.choices') ?? '{}').folder).toEqual({ m1: '~/code/new-thing' })
  })

  test('the folder opens where it runs, on the machines where the machine has used no folder yet', async () => {
    await shown([{ ...machine, folders: [] }])
    await act(async () => chip('folder').click())
    expect(picker()!.dataset.pane).toBe('where')
    expect(picker()!.querySelector('.is-active')!.id).toMatch(/^hm-opt-machine-/)
    expect(picker()!.querySelector('.hm-pk-col[data-g="folder"]')!.textContent).toContain('No folder has been used there yet.')
  })

  test('another machine shows its own folders, and keeps the app where it can start there', async () => {
    const tower = { ...machine, id: 'm2', name: 'tower', runsIt: false, system: 'linux', folders: [{ path: '/srv/billing', name: 'billing', at: NOW }] }
    await shown([machine, tower])
    await act(async () => chip('machine').click())
    expect(options('machine').map((o) => o.textContent)).toEqual(['studioIt runs here', 'towerLinux'])
    await act(async () => option('app', 'Codex')?.click?.())
    await act(async () => option('machine', 'tower').click())
    expect(chip('machine').textContent).toBe('tower')
    expect(chip('folder').textContent).toBe('billing')
    expect(chip('folder').getAttribute('data-tip')).toContain('/srv/billing')
    expect(options('folder').map((o) => o.textContent)).toEqual(['/srv/billing'])
  })

  test('a refusal is said under the box, and the start is not taken for done', async () => {
    const { ConvexError } = await import('convex/values')
    answer = async () => {
      throw new ConvexError({ code: 'unavailable', message: 'That machine is off.', off: true })
    }
    await shown()
    await type('Make me a dashboard')
    await key(area(), 'Enter')
    expect(went).toEqual([])
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('studio is off. Start It there, or choose another machine.')
    expect(area().value).toBe('Make me a dashboard')
  })

  test('a machine that is offline is said so, with another to use, and nothing is started on it', async () => {
    localStorage.setItem('it.start.choices', JSON.stringify({ machine: 'm2' }))
    await shown([machine, { ...machine, id: 'm2', name: 'travel laptop', lastSeenAt: NOW - 2 * 3_600_000 }])
    await type('Make me a dashboard')
    expect(hint()!.textContent).toContain('travel laptop is offline, seen 2 h ago')
    await key(area(), 'Enter')
    expect(starts()).toHaveLength(0)
    await act(async () => (host.querySelector('.hm-hint button') as HTMLButtonElement).click())
    expect(chip('machine').textContent).toBe('studio')
  })

  test('two files go with a start in five steps, all under the start’s one id, and only then is it opened', async () => {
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
    try {
      await shown()
      await drop([new File(['sketch'], 'hero-sketch.png', { type: 'image/png' }), new File(['# home'], 'home.md', { type: 'text/markdown' })])
      expect([...host.querySelectorAll('.att-chip .att-name')].map((n) => n.textContent)).toEqual(['hero-sketch.png', 'home.md'])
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
      expect(went).toEqual(['/w/wabcdefghijklmnop'])
      expect(host.querySelector('.att-chip')).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test('a start pressed again after a lost answer is the same start, and one changed meanwhile is another', async () => {
    answer = async () => {
      throw new Error('The connection was lost.')
    }
    await shown()
    await type('Make me a dashboard')
    await key(area(), 'Enter')
    await key(area(), 'Enter')
    expect(starts()).toHaveLength(2)
    expect(starts()[1]!.args.clientId).toBe(starts()[0]!.args.clientId)
    await type('Make me a dashboard of Q4')
    await key(area(), 'Enter')
    expect(starts()[2]!.args.clientId).not.toBe(starts()[0]!.args.clientId)
  })

  test('a file larger than a message may carry, or one too many, is said at once, and the rest stay', async () => {
    await shown()
    await drop([sized('film.mov', 3 * 1024 ** 3, 'video/quicktime')])
    expect(host.querySelector('.att-chip')).toBeNull()
    expect(hint()!.textContent).toContain('“film.mov” is 3 GB, and a file that goes with a message is at most 1 GB.')
    await drop(Array.from({ length: 11 }, (_, i) => new File(['x'], `note-${i}.txt`, { type: 'text/plain' })))
    expect(host.querySelectorAll('.att-chip')).toHaveLength(10)
    expect(hint()!.textContent).toContain('At most 10 files go with one message, so one was left out.')
    // Taken off, one makes room
    await act(async () => (host.querySelector('.att-x') as HTMLButtonElement).click())
    expect(host.querySelectorAll('.att-chip')).toHaveLength(9)
  })

  test('with a backend that takes no files, the box offers none', async () => {
    takes = false
    await shown()
    expect(host.querySelector('[aria-label="Attach files or pictures"]')).toBeNull()
    await drop([new File(['x'], 'a.txt')])
    expect(host.querySelector('.att-chip')).toBeNull()
  })

  test('opened filled in from a failed start, it holds what was asked and opens the choice to change, and starts nothing by itself', async () => {
    const { openStartBox } = await import('./startfill')
    await shown([machine, { ...machine, id: 'm2', name: 'tower', folders: [{ path: '~/work/site', name: 'site', at: NOW }] }])
    await act(async () =>
      openStartBox({
        prompt: 'Lay out three looks',
        machineId: 'm2',
        harness: 'codex',
        folder: '~/gone',
        pick: 'folder',
        note: 'The file sent with the first try cannot be sent again.',
      }),
    )
    await settle()
    expect(area().value).toBe('Lay out three looks')
    expect(chip('machine').textContent).toBe('tower')
    expect(chip('app').textContent).toContain('Codex')
    expect(chip('folder').getAttribute('aria-expanded')).toBe('true')
    expect(starts()).toHaveLength(0)
    await key(picker()!, 'Escape')
    expect(hint()!.textContent).toContain('cannot be sent again')
    // Taken once: the history no longer holds it
    expect(history.state).toBeNull()
  })

  test('words handed to the box are put in it, and nothing is started by them', async () => {
    const { handToBox } = await import('./startbox')
    await shown()
    await act(async () => handToBox('Plan four raised beds'))
    await settle()
    expect(area().value).toBe('Plan four raised beds')
    expect(starts()).toHaveLength(0)
  })

  test('a first visit says what pressing Start does, and a thing to ask is put in the box with a press', async () => {
    await shown([machine], true)
    expect(host.querySelector('.hm-first p')!.textContent).toBe('It starts Claude Code on studio. The page it builds opens here, and on any screen you pair.')
    await act(async () => (host.querySelector('.hm-try') as HTMLButtonElement).click())
    expect(area().value).toBe('Open a whiteboard so I can sketch what I mean')
    expect(starts()).toHaveLength(0)
  })

  test('a first visit with no app connected offers to connect what was found', async () => {
    const bare = {
      ...machine,
      wanted: [],
      harnesses: [
        { id: 'claude-code', addon: 'not_connected' },
        { id: 'codex', addon: 'not_connected' },
      ],
    }
    await shown([bare], true)
    expect(host.querySelector('.hm-first p')!.textContent).toContain('Claude Code and Codex are on studio, and not connected to It.')
    await act(async () => (host.querySelector('.hm-first-act button') as HTMLButtonElement).click())
    await settle()
    expect(asked.filter((a) => a.name === 'machines:toggle').map((a) => a.args)).toEqual([
      { machineId: 'm1', harness: 'claude-code', on: true },
      { machineId: 'm1', harness: 'codex', on: true },
    ])
  })

  test('a start that finishes while the person writes the next clears only what it sent', async () => {
    let made!: () => void
    answer = async (name) =>
      name === 'workspaces:start'
        ? new Promise((ok) => {
            made = () => ok({ key: 'wabcdefghijklmnop' })
          })
        : undefined
    await shown()
    await type('Show the Q4 numbers')
    await key(area(), 'Enter')
    // While it is on its way, the person writes the next and adds a file to it
    await type('And then the November detail')
    await drop([new File(['x'], 'november.csv', { type: 'text/csv' })])
    await act(async () => made())
    await settle()
    expect(starts()).toHaveLength(1)
    expect(went).toEqual(['/w/wabcdefghijklmnop'])
    expect(area().value).toBe('And then the November detail')
    expect([...host.querySelectorAll('.att-chip .att-name')].map((n) => n.textContent)).toEqual(['november.csv'])
  })

  test('a start whose upload is cut off waits for the connection and goes on from where it stopped, under the same start id', async () => {
    let tries = 0
    vi.stubGlobal('XMLHttpRequest', undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        // The first upload finds no connection; the next goes through
        if (++tries === 1) throw new TypeError('Failed to fetch')
        arrived = true
        return new Response(null, { status: 204 })
      }),
    )
    // It has the file whole only once an upload of it has gone through
    let arrived = false
    answer = async (name, args) => {
      if (name === 'workspaces:start') return args.attachment ? { key: 'wabcdefghijklmnop' } : { key: 'wabcdefghijklmnop', attachment: 'att1' }
      if (name === 'files:prepare') return arrived ? { id: 'att1', stored: true } : { id: 'att1', stored: false, missing: [1], grant: 'g' }
      throw new Error(name)
    }
    try {
      await shown()
      await drop([new File(['sketch'], 'hero-sketch.png', { type: 'image/png' })])
      await type('Lay out three looks')
      await key(area(), 'Enter')
      await act(async () => new Promise((r) => setTimeout(r, 1300)))
      expect(went).toEqual(['/w/wabcdefghijklmnop'])
      expect(tries).toBe(2)
      const ids = new Set(starts().map((a) => a.args.clientId))
      expect(ids.size).toBe(1)
      expect(starts().at(-1)!.args.attachment).toBe('att1')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test('two presses of Start before the first is answered send one start', async () => {
    let made!: () => void
    answer = async () =>
      new Promise((ok) => {
        made = () => ok({ key: 'wabcdefghijklmnop' })
      })
    await shown()
    await type('Make me a dashboard')
    await act(async () => {
      area().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      area().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(starts()).toHaveLength(1)
    await act(async () => made())
  })
})
