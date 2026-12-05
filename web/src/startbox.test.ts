// The start box in a stand-in browser with a stand-in backend: Enter starts with the choices as
// they stand and goes to the workspace at once, Shift and Enter is a new line, Tab takes the
// example, the up arrow brings back what was asked, a picker is worked with the keyboard and never
// takes what cannot be started, a refusal is said in the box, files go with a start in the
// backend's five steps under one start id, a file that cannot go is said at once, the box opens
// filled in from a failed start, and a start for another screen stays on the home.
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
/** What the stand-in backend says it takes: files with a start, and the screen a start opens on. */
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
  ],
  wanted: ['claude-code', 'codex', 'pi'],
  starts: ['claude-code', 'codex', 'pi'],
  folders: [{ path: '~/code/it-site', name: 'it-site', at: NOW }],
}

let root: Root
let host: HTMLElement
async function shown(machines: unknown[] = [machine], screens?: unknown[]) {
  const { StartBox } = await import('./startbox')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement(StartBox, { machines: machines as never, now: Date.now(), firstVisit: false, screens: screens as never })))
}
/** Files dropped onto the box, as a browser gives them. */
async function drop(files: File[]) {
  const box = host.querySelector('.h-start') as HTMLElement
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
    expect(starts()[0]!.args.via).toBeUndefined()
    expect(went).toEqual(['/w/wabcdefghijklmnop'])
    // What was asked is kept for the up arrow, and the box is empty again
    expect(JSON.parse(localStorage.getItem('it.start.asked') ?? '[]')).toEqual(['Make me a dashboard'])
    expect(area().value).toBe('')
  })

  test('Shift and Enter is a new line, and nothing is started with nothing typed', async () => {
    await shown()
    await key(area(), 'Enter')
    await type('two')
    await key(area(), 'Enter', { shiftKey: true })
    expect(starts()).toHaveLength(0)
    expect(host.querySelector<HTMLButtonElement>('.h-go')!.disabled).toBe(false)
  })

  test('Tab takes the example shown, and the up arrow brings back what was asked before', async () => {
    localStorage.setItem('it.start.asked', JSON.stringify(['Translate the onboarding pages into Spanish']))
    await shown()
    await key(area(), 'Tab')
    expect(area().value).toBe('Make me a dashboard for this project that I can leave open')
    await type('')
    await key(area(), 'ArrowUp')
    const list = host.querySelector('[role="listbox"][aria-label="What you asked before"]') as HTMLElement
    expect(list.textContent).toContain('Translate the onboarding pages into Spanish')
    await key(list, 'Enter')
    expect(area().value).toBe('Translate the onboarding pages into Spanish')
  })

  test('the app picker moves with the arrows, takes what can be started, and passes over what cannot', async () => {
    await shown()
    const token = host.querySelector('[data-picker="app"]') as HTMLButtonElement
    await act(async () => token.click())
    const list = host.querySelector('[role="listbox"]') as HTMLElement
    const pi = [...list.querySelectorAll('[role="option"]')].find((o) => o.textContent?.includes('Pi'))!
    expect(pi.getAttribute('aria-disabled')).toBe('true')
    expect(pi.textContent).toContain('Version too old')
    await act(async () => (pi as HTMLElement).click())
    expect(host.querySelector('[role="listbox"]')).not.toBeNull()
    // Down from Claude Code is Codex, and down again comes round past Pi to Claude Code
    await key(list, 'ArrowDown')
    await key(list, 'Enter')
    expect(token.textContent).toContain('Codex')
    await type('go')
    await key(area(), 'Enter')
    expect(starts()[0]!.args).toMatchObject({ harness: 'codex', mode: 'approve-for-me' })
    // The choice is remembered for this machine
    expect(JSON.parse(localStorage.getItem('it.start.choices') ?? '{}').app).toEqual({ m1: 'codex' })
  })

  test('a folder can be typed as a path, and Escape closes a picker', async () => {
    await shown()
    await act(async () => (host.querySelector('[data-picker="folder"]') as HTMLButtonElement).click())
    const field = host.querySelector('.h-pop-search input') as HTMLInputElement
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      set.call(field, '~/code/new-thing')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(host.querySelector('.h-pop')!.textContent).toContain('Use the folder ~/code/new-thing')
    await key(field, 'Enter')
    expect(host.querySelector('.h-pop')).toBeNull()
    expect(host.querySelector('[data-picker="folder"]')!.textContent).toContain('new-thing')
    await act(async () => (host.querySelector('[data-picker="mode"]') as HTMLButtonElement).click())
    await key(host.querySelector('[role="listbox"]')!, 'Escape')
    expect(host.querySelector('.h-pop')).toBeNull()
  })

  test('a refusal is said in the box, and the start is not taken for done', async () => {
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

  test('a machine that is offline is said so, with another to use, and nothing can be started on it', async () => {
    localStorage.setItem('it.start.choices', JSON.stringify({ machine: 'm2' }))
    await shown([machine, { ...machine, id: 'm2', name: 'travel laptop', lastSeenAt: NOW - 2 * 3_600_000 }])
    await type('Make me a dashboard')
    expect(host.querySelector<HTMLButtonElement>('.h-go')!.disabled).toBe(true)
    const note = host.querySelector('.h-start-note') as HTMLElement
    expect(note.textContent).toContain('travel laptop is offline, seen 2 h ago')
    await act(async () => note.querySelector('button')!.click())
    expect(host.querySelector('.h-start-note')).toBeNull()
    expect(host.querySelector('[data-picker="machine"]')!.textContent).toContain('studio')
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
      expect(host.querySelector('.att-chip small')!.textContent).toBe('Picture · 0 KB')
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
    expect(host.querySelector('.h-start-note')!.textContent).toContain('“film.mov” is 3 GB, and a file that goes with a message is at most 1 GB.')
    await drop(Array.from({ length: 11 }, (_, i) => new File(['x'], `note-${i}.txt`, { type: 'text/plain' })))
    expect(host.querySelectorAll('.att-chip')).toHaveLength(10)
    expect(host.querySelector('.h-start-note')!.textContent).toContain('At most 10 files go with one message, so one was left out.')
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
    expect(host.querySelector('[data-picker="machine"]')!.textContent).toContain('tower')
    expect(host.querySelector('[data-picker="app"]')!.textContent).toContain('Codex')
    expect(host.querySelector('[data-picker="folder"]')!.getAttribute('aria-expanded')).toBe('true')
    expect(host.querySelector('.h-start-note')!.textContent).toContain('cannot be sent again')
    expect(starts()).toHaveLength(0)
    // Taken once: the history no longer holds it
    expect(history.state).toBeNull()
  })

  test('a start for another screen asks it to open there, and stays on the home', async () => {
    const screens = [
      {
        id: 'd-here',
        name: 'This one',
        here: true,
        paired: true,
        kind: null,
        viewport: null,
        lastSeenAt: NOW,
        awakeUntil: NOW + 60_000,
        shows: null,
        lockedTo: null,
      },
      {
        id: 'd-tv',
        name: 'Living room TV',
        here: false,
        paired: true,
        kind: 'tv',
        viewport: null,
        lastSeenAt: NOW,
        awakeUntil: NOW + 60_000,
        shows: null,
        lockedTo: null,
      },
      {
        id: 'd-pad',
        name: 'Kitchen iPad',
        here: false,
        paired: true,
        kind: 'tablet',
        viewport: null,
        lastSeenAt: NOW,
        awakeUntil: NOW + 60_000,
        shows: null,
        lockedTo: { slug: 'dinners', title: 'This week’s dinners', workspace: null },
      },
    ]
    await shown([machine], screens)
    const token = host.querySelector('[data-picker="where"]') as HTMLButtonElement
    expect(token.textContent).toContain('this screen')
    await act(async () => token.click())
    const list = host.querySelector('[role="listbox"]') as HTMLElement
    const pad = [...list.querySelectorAll('[role="option"]')].find((o) => o.textContent?.includes('Kitchen iPad'))!
    expect(pad.getAttribute('aria-disabled')).toBe('true')
    expect(pad.textContent).toContain('Locked to This week’s dinners')
    await act(async () => ([...list.querySelectorAll('[role="option"]')].find((o) => o.textContent?.includes('Living room TV')) as HTMLElement).click())
    expect(token.textContent).toContain('Living room TV')
    await type('Show the Q4 numbers')
    await key(area(), 'Enter')
    await settle()
    expect(starts()[0]!.args.showOn).toBe('d-tv')
    expect(went).toEqual([])
    expect(area().value).toBe('')
    expect(JSON.parse(localStorage.getItem('it.start.choices') ?? '{}').where).toBe('d-tv')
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

  test('a start for another screen that finishes while the person edits clears only what it sent', async () => {
    let made!: () => void
    answer = async (name) =>
      name === 'workspaces:start'
        ? new Promise((ok) => {
            made = () => ok({ key: 'wabcdefghijklmnop' })
          })
        : undefined
    const screens = [
      {
        id: 'd-here',
        name: 'This one',
        here: true,
        paired: true,
        kind: null,
        viewport: null,
        lastSeenAt: NOW,
        awakeUntil: NOW + 60_000,
        shows: null,
        lockedTo: null,
      },
      {
        id: 'd-tv',
        name: 'Living room TV',
        here: false,
        paired: true,
        kind: 'tv',
        viewport: null,
        lastSeenAt: NOW,
        awakeUntil: NOW + 60_000,
        shows: null,
        lockedTo: null,
      },
    ]
    localStorage.setItem('it.start.choices', JSON.stringify({ where: 'd-tv' }))
    await shown([machine], screens)
    await type('Show the Q4 numbers')
    await key(area(), 'Enter')
    // While it is on its way, the person writes the next and adds a file to it
    await type('And then the November detail')
    await drop([new File(['x'], 'november.csv', { type: 'text/csv' })])
    await act(async () => made())
    await settle()
    expect(starts()).toHaveLength(1)
    expect(area().value).toBe('And then the November detail')
    expect([...host.querySelectorAll('.att-chip .att-name')].map((n) => n.textContent)).toEqual(['november.csv'])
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
