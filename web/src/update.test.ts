// The bar that says a newer It is out, and the button for it in the top bar, in a stand-in browser
// with a stand-in backend. What they must get right: where an update stands, for each state a
// machine can be in; that Later puts the bar off in this browser, for that version and for a while,
// and leaves the button; that the button in the top bar never stops an agent without saying so; and
// that what is under way or went wrong is said however it was put off.
import { UPGRADE_MS } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { version } from '../package.json'
import { putAwayToasts, Toasts } from './notifications'
import { LATER_MS, offerOf, type Updatable, UpdateBar, UpdateTop, updateOf } from './update'

const NOW = Date.UTC(2026, 11, 16, 12)
let machines: Updatable[] | undefined
/** What the backend answers an asking for an update with: nothing, or a refusal. */
let refuses: Error | null = null
/** Set by a test that has It answer only when it says so. */
let answers: Promise<void> | null = null
/** Whether It is there. */
let online = true
const asked: unknown[] = []
vi.mock('convex/react', () => ({
  useConvex: () => ({ connectionState: () => ({ isWebSocketConnected: online }) }),
  useQuery: (fn: unknown) => (getFunctionName(fn as never) === 'machines:list' ? machines : undefined),
  useMutation: () => async () => null,
}))
// What is asked now or not at all goes by itself, and not over the connection
vi.mock('./backend', async (original) => {
  const real = await original<typeof import('./backend')>()
  return {
    ...real,
    askNow: (async (client, fn, args, asker) => {
      if (!online) return real.askNow(client, fn, args, asker)
      asked.push({ name: getFunctionName(fn as never), args })
      if (answers) await answers
      if (refuses) throw refuses
      return null
    }) as typeof real.askNow,
  }
})
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const desk = (over: Partial<Updatable> = {}): Updatable => ({
  id: 'desk',
  name: 'the desk',
  lastSeenAt: NOW,
  connectorVersion: '9.1.41',
  off: false,
  runsIt: true,
  latest: '9.1.44',
  upgrade: null,
  runs: [],
  ...over,
})
const laptop = (over: Partial<Updatable> = {}) => desk({ id: 'laptop', name: 'the laptop', runsIt: false, ...over })

let root: Root
let host: HTMLElement
/** Pages with its bar, or another part of the site, which has the top bar's button alone. */
async function shown(barHere = true) {
  if (host) {
    act(() => root.unmount())
    host.remove()
  }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () =>
    root.render(createElement('div', null, createElement(UpdateTop, { barHere }), barHere && createElement(UpdateBar), createElement(Toasts))),
  )
}
/** What the site says over the screen. */
const over = () => [...host.querySelectorAll('.toast-text')].map((t) => t.textContent)
const bar = () => host.querySelector('.update-bar') as HTMLElement | null
const said = () => bar()?.querySelector('p')?.textContent?.trim()
const top = () => host.querySelector('.update-top') as HTMLButtonElement | null
const press = async (words: string) => {
  const b = [...host.querySelectorAll('button')].find((x) => x.textContent === words)
  expect(b, words).toBeDefined()
  await act(async () => b!.click())
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  localStorage.clear()
  history.replaceState(null, '', '/')
  asked.length = 0
  refuses = null
  machines = [desk()]
})
afterEach(async () => {
  // A refusal is said once the bar has had its moment to be drawn, and what one test was told is not there in the next
  await act(async () => {
    await new Promise((r) => setTimeout(r, 5))
    putAwayToasts()
  })
  act(() => root?.unmount())
  host?.remove()
  vi.restoreAllMocks()
})

describe('where an update of a machine stands', () => {
  const at = NOW - 60_000
  const long = NOW - UPGRADE_MS - 1
  test.each([
    ['nothing newer', desk({ latest: '9.1.41' }), null],
    ['not looked for', desk({ latest: '' }), null],
    ['a newer version', desk(), { is: 'out', to: '9.1.44' }],
    ['asked for', desk({ upgrade: { at, state: 'asked' } }), { is: 'working', to: '9.1.44' }],
    ['starting again', desk({ upgrade: { at, state: 'restarting' } }), { is: 'restarting', to: '9.1.44' }],
    ['nothing heard since', desk({ upgrade: { at: long, state: 'working' } }), { is: 'cut-short', to: '9.1.44' }],
    ['nothing heard since it was to start again', desk({ upgrade: { at: long, state: 'restarting' } }), { is: 'not-heard', to: '9.1.44' }],
    ['failed', desk({ upgrade: { at, state: 'failed' } }), { is: 'failed', to: '9.1.44' }],
    ['in place, to be started by hand', desk({ upgrade: { at, state: 'installed', version: '9.1.44' } }), { is: 'installed', to: '9.1.44' }],
    ['over', desk({ connectorVersion: '9.1.44', upgrade: { at, state: 'done', version: '9.1.44' } }), { is: 'done', to: '9.1.44' }],
    ['over, and a newer one out since', desk({ upgrade: { at, state: 'done', version: '9.1.41' } }), { is: 'out', to: '9.1.44' }],
    ['a joined machine offered more than the machine It runs on has', laptop(), { is: 'first', to: '9.1.44' }],
    ['a joined machine behind, with no release known', laptop({ connectorVersion: '9.1.40', latest: '' }), { is: 'behind', to: '9.1.41' }],
  ])('%s', (_, m, stands) => {
    expect(updateOf(m, '9.1.41', NOW)).toEqual(stands)
  })

  test('a failed update cannot offer a joined machine a newer version than its host', () => {
    const failed = laptop({ upgrade: { state: 'failed', at: NOW } })
    expect(offerOf([desk({ latest: null }), failed], NOW)).toBeNull()
  })

  test('the machine It runs on is spoken of first, and then one that joined it, where it is there to be asked', () => {
    expect(offerOf([laptop(), desk()], NOW)?.m.id).toBe('desk')
    const now = desk({ connectorVersion: '9.1.44' })
    expect(offerOf([laptop(), now], NOW)).toMatchObject({ m: { id: 'laptop' }, is: 'out' })
    expect(offerOf([laptop({ off: true }), now], NOW)).toBeNull()
    expect(offerOf([now], NOW)).toBeNull()
  })
})

describe('the bar over the grid', () => {
  test('says that a newer It is out, with what is new in it and Update, and the top bar has no second button', async () => {
    await shown()
    expect(said()).toBe('A new version of It is out 9.1.41 to 9.1.44. Your pages stay as they are. What’s new')
    const news = bar()!.querySelector('a')!
    expect(news.href).toBe('https://github.com/Aaryan-Kapoor/it/releases/tag/v9.1.44')
    expect([news.rel, news.getAttribute('referrerpolicy')]).toEqual(['noopener noreferrer', 'no-referrer'])
    expect(top()).toBeNull()
    await press('Update')
    expect(asked).toEqual([{ name: 'machines:upgrade', args: { machineId: 'desk' } }])
    // The button goes as the update begins, and the keys are left on the bar
    expect(document.activeElement).toBe(bar())
  })

  test('is not there before the machines are known, or where nothing newer is out', async () => {
    machines = undefined
    await shown()
    expect([bar(), top()]).toEqual([null, null])
    machines = [desk({ latest: '9.1.41' })]
    await shown()
    expect([bar(), top()]).toEqual([null, null])
  })

  test('Later puts it off for this version and for a while, and leaves the button in the top bar', async () => {
    await shown()
    await press('Later')
    expect(bar()).toBeNull()
    expect(top()!.textContent).toBe('Update')
    // Which has the keys, since what was pressed has gone
    await act(async () => new Promise((r) => setTimeout(r, 5)))
    expect(document.activeElement).toBe(top())
    // Opened again it stays put off, until its while is over
    await shown()
    expect(bar()).toBeNull()
    vi.mocked(Date.now).mockReturnValue(NOW + LATER_MS + 1)
    await shown()
    expect(bar()).not.toBeNull()
    vi.mocked(Date.now).mockReturnValue(NOW)
    await shown()
    expect(bar()).toBeNull()
    // A version newer than the one put off is said at once
    machines = [desk({ latest: '9.1.45' })]
    await shown()
    expect(said()).toContain('9.1.41 to 9.1.45.')
  })

  test('what is under way, and what went wrong, is said however it was put off, and cannot be put off', async () => {
    localStorage.setItem('it.updateLater', `9.1.44 ${NOW}`)
    const buttons = () => [...bar()!.querySelectorAll('button')].map((b) => b.textContent)
    machines = [desk({ upgrade: { at: NOW, state: 'working' } })]
    await shown()
    expect(said()).toBe('Updating It to 9.1.44… This goes on by itself.')
    expect(buttons()).toEqual([])
    machines = [desk({ upgrade: { at: NOW, state: 'failed', why: 'No room is left. Run `it upgrade` there.' } })]
    await shown()
    expect(said()).toBe('The update did not finish the desk still runs 9.1.41. No room is left. Run it upgrade there.')
    expect(bar()!.querySelector('code')!.textContent).toBe('it upgrade')
    expect(buttons()).toEqual(['Try again'])
    machines = [desk({ upgrade: { at: NOW, state: 'installed', version: '9.1.44' } })]
    await shown()
    expect(said()).toBe('It 9.1.44 is installed Restart It on the desk to finish.')
    await press('Show how')
    expect(location.pathname).toBe('/machines')
  })

  test('once it is over, a tab with the site from before is asked to reload, and one with the new site is told what is new, until Done', async () => {
    machines = [desk({ connectorVersion: '9.1.44', upgrade: { at: NOW, state: 'done', version: '9.1.44' } })]
    await shown()
    expect(said()).toBe('It is updated to 9.1.44 Reload this tab to use it.')
    machines = [desk({ connectorVersion: version, latest: version, upgrade: { at: NOW, state: 'done', version } })]
    await shown()
    expect(said()).toBe(`It is updated to ${version} What’s new`)
    await press('Done')
    expect([bar(), top()]).toEqual([null, null])
  })

  test('Done on the host reveals the next machine, even after putting that machine off and returning', async () => {
    machines = [
      desk({ connectorVersion: version, latest: version, upgrade: { at: NOW, state: 'done', version } }),
      laptop({ connectorVersion: '0.1.0', latest: version, runs: [{}] }),
    ]
    await shown()
    await press('Done')
    expect(said()).toContain('the laptop')
    await press('Later')
    await shown()
    expect(bar()).toBeNull()
    await press('Update')
    expect(said()).toContain('Updating now stops an agent')
    await press('Update anyway')
    expect(asked).toEqual([{ name: 'machines:upgrade', args: { machineId: 'laptop' } }])
  })

  test.each(['failed', 'working', 'restarting'] as const)('warns before a retry that would stop work (%s)', async (state) => {
    machines = [desk({ runs: [{}], upgrade: { state, at: NOW - 86400000, why: 'No room.' } })]
    await shown()
    expect(said()).toContain('Updating now stops an agent that It started.')
    expect(asked).toEqual([])
    await press('Update anyway')
    expect(asked).toHaveLength(1)
  })

  test('a refusal leaves the warning about running agents beside the reason', async () => {
    const { ConvexError } = await import('convex/values')
    machines = [desk({ runs: [{}] })]
    refuses = new ConvexError({ code: 'conflict', message: 'Update refused.' }) as Error
    await shown()
    await press('Update anyway')
    expect(said()).toContain('Update refused. Updating now stops an agent that It started.')
    await press('Later')
  })

  test('pressed while It cannot be reached, it says so at once, and nothing is updated later, when other agents may be at work', async () => {
    await shown()
    online = false
    await press('Update')
    expect(said()).toContain('Can’t reach It, so nothing was updated. Try again when It is back.')
    online = true
    await act(async () => {})
    expect(asked).toEqual([])
    // Pressed again once It is there, it is asked for, and what was said goes
    await press('Update')
    expect(asked).toEqual([{ name: 'machines:upgrade', args: { machineId: 'desk' } }])
    expect(said()).not.toContain('Can’t reach It')
  })

  test('a refused update is said in it, also where it was put off', async () => {
    localStorage.setItem('it.updateLater', `9.1.44 ${NOW}`)
    await shown()
    const { ConvexError } = await import('convex/values')
    refuses = new ConvexError({ code: 'conflict', message: 'Update the machine It runs on first.' }) as Error
    await act(async () => top()!.click())
    expect(said()).toContain('Update the machine It runs on first.')
    // Later puts the refusal away with the bar
    await press('Later')
    expect(bar()).toBeNull()
    await act(async () => top()!.click())
    expect(said()).toContain('Update the machine It runs on first.')
    // Pressed again and taken, nothing is said of the refusal any more
    refuses = null
    await press('Update')
    expect(said()).toBeUndefined()
  })
})

describe('the button in the top bar', () => {
  test('is on the other parts of the site, and asks for the update at once', async () => {
    await shown(false)
    await act(async () => top()!.click())
    expect(asked).toEqual([{ name: 'machines:upgrade', args: { machineId: 'desk' } }])
    machines = [desk({ upgrade: { at: NOW, state: 'working' } })]
    await shown(false)
    expect(top()!.textContent).toBe('Updating…')
  })

  test('pressed again before It has answered, asks for nothing more, and once it has, asks again', async () => {
    let answer!: () => void
    answers = new Promise((yes) => {
      answer = yes
    })
    await shown(false)
    await act(async () => top()!.click())
    await act(async () => top()!.click())
    expect(asked).toHaveLength(1)
    await act(async () => answer())
    answers = null
    await act(async () => top()!.click())
    expect(asked).toHaveLength(2)
  })

  test('refused, says why where the person is, and does not take them to the bar from what they were at', async () => {
    const { ConvexError } = await import('convex/values')
    history.replaceState(null, '', '/displays')
    await shown(false)
    refuses = new ConvexError({ code: 'rate_limited', message: 'Too many requests. Try again in a moment.' }) as Error
    await act(async () => top()!.click())
    await act(async () => new Promise((r) => setTimeout(r, 5)))
    expect([location.pathname, over()]).toEqual(['/displays', ['Too many requests. Try again in a moment.']])
    // On Pages the bar says it, and it is not said twice
    history.replaceState(null, '', '/')
    await shown()
    await press('Update')
    await act(async () => new Promise((r) => setTimeout(r, 5)))
    expect(said()).toContain('Too many requests. Try again in a moment.')
    await press('Later')
  })

  test('asks for nothing where the update would stop agents, and brings up the bar, which says so', async () => {
    machines = [desk({ runs: [{}, {}] })]
    localStorage.setItem('it.updateLater', `9.1.44 ${NOW}`)
    await shown()
    expect(bar()).toBeNull()
    await act(async () => top()!.click())
    expect(asked).toEqual([])
    expect(said()).toContain('Updating now stops 2 agents that It started.')
    await press('Update anyway')
    expect(asked.length).toBe(1)
  })
})
