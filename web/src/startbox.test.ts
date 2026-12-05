// The start box in a stand-in browser with a stand-in backend: Enter starts with the choices as
// they stand and goes to the workspace at once, Shift and Enter is a new line, Tab takes the
// example, the up arrow brings back what was asked, a picker is worked with the keyboard and never
// takes what cannot be started, and a refusal is said in the box.
import { getFunctionName } from 'convex/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const NOW = Date.now()
const asked: { name: string; args: Record<string, unknown> }[] = []
let answer: (name: string) => Promise<unknown> = async () => ({ key: 'wabcdefghijklmnop' })
vi.mock('convex/react', () => ({
  useConvex: () => ({}),
  useMutation: (fn: unknown) => async (args: Record<string, unknown>) => {
    const name = getFunctionName(fn as never)
    asked.push({ name, args })
    return answer(name)
  },
  useQuery: () => undefined,
}))
const went: string[] = []
vi.mock('./lib', async (original) => ({
  ...(await original<typeof import('./lib')>()),
  navigate: (to: string) => void went.push(to),
  displayKey: () => 'display-key-0000000000',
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
async function shown(machines: unknown[] = [machine]) {
  const { StartBox } = await import('./startbox')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement(StartBox, { machines: machines as never, now: Date.now(), firstVisit: false })))
}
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
})
