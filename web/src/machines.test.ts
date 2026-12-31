// What the Machines page says of an agent app that has It's add-on turned off, in a stand-in
// browser with a stand-in backend. What it must get right: such an app is said to be turned off
// and never to be connecting, Turn back on asks the machine with nothing but the app's name, and
// what the machine answers is said beside it.
import { ALIVE, CONVERSATIONS_OWN, TAKES, WAKE_MODES } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const NOW = Date.UTC(2026, 10, 11, 12)
type Turn = { harness: string; at: number; state: 'asked' | 'working' | 'failed' | 'done'; why?: string }
let machines: Record<string, unknown>[]
const asked: { name: string; args: unknown }[] = []
/** When each machine was last heard from, as the backend tells it apart from the list, and what was asked for of the machines. */
let heard: Record<string, number> = {}
const queried = new Set<string>()
/** What the stand-in backend refuses everything with, where it does. */
let refuses = ''
/** Whether another machine has the name that is given, as It then refuses it. */
let taken = false
/** Where a test has It answer only when it says so: what is asked waits here, each to be answered by itself. */
let waiting: (() => void)[] | null = null
/** Whether It is there. */
let online = true
vi.mock('convex/react', () => ({
  useConvex: () => ({ connectionState: () => ({ isWebSocketConnected: online }) }),
  useMutation: (fn: unknown) => async (args: unknown) => {
    asked.push({ name: getFunctionName(fn as never), args })
    if (waiting) await new Promise<void>((answer) => waiting!.push(answer))
    if (refuses) throw new ConvexError({ code: 'invalid', message: refuses })
    if (taken) throw new ConvexError({ code: 'conflict', message: 'Another machine already has that name. Pick another name.', nameTaken: true })
  },
  useQuery: (fn: unknown, args: unknown) => {
    const name = getFunctionName(fn as never)
    if (args === 'skip' || !name.startsWith('machines:')) return undefined
    queried.add(`${name} ${JSON.stringify(args)}`)
    return name === 'machines:list' ? machines : name === 'machines:heard' ? heard : undefined
  },
}))
// What is asked now or not at all goes by itself, and not over the connection
vi.mock('./backend', async (original) => {
  const real = await original<typeof import('./backend')>()
  return {
    ...real,
    askNow: (async (client, fn, args, asker) => {
      if (!online) return real.askNow(client, fn, args, asker)
      asked.push({ name: getFunctionName(fn as never), args })
      return null
    }) as typeof real.askNow,
  }
})
// Revoking a machine, and the addresses of the network, have tests of their own
vi.mock('./paired', () => ({ RevokeMachine: () => null }))
vi.mock('./network', () => ({ useWhere: () => ({}), NoAddress: () => null, OtherAddresses: () => null }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const machine = (over: Record<string, unknown> = {}) => ({
  id: 'machine-1',
  name: 'the laptop',
  lastSeenAt: NOW,
  connectorVersion: '0.1.38',
  system: 'win32',
  reopens: true,
  paused: null,
  off: false,
  runsIt: true,
  latest: null,
  upgrade: null,
  turnOn: [] as Turn[],
  wanted: ['claude-code', 'codex', 'pi'],
  wakes: [],
  harnesses: [
    { id: 'claude-code', version: '2.1.322', addon: 'disabled', detail: 'what the machine says' },
    { id: 'codex', version: '0.167.0', addon: 'not_connected' },
    { id: 'pi', version: '0.82.0', addon: 'disabled', detail: 'what the machine says' },
  ],
  descendants: { browsers: 0, mine: false, machines: 0 },
  ...over,
})
/** The row of one agent app, by its name. */
const row = (name: string) => [...host.querySelectorAll('li.row')].find((li) => li.querySelector('.row-name')?.textContent?.startsWith(name)) as HTMLElement
const buttons = (within: HTMLElement, words: string) => [...within.querySelectorAll('button')].filter((b) => b.textContent === words)
async function shown() {
  const { Machines } = await import('./machines')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement(Machines)))
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  asked.length = 0
  refuses = ''
  taken = false
  waiting = null
  machines = [machine()]
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

test('a machine’s name opens chosen, so that what is typed takes its place', async () => {
  await shown()
  await act(async () => buttons(host, 'Rename')[0]!.click())
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Machine name"]')!
  expect([document.activeElement === field, field.selectionStart, field.selectionEnd]).toEqual([true, 0, 'the laptop'.length])
})

test('a new name It refuses is said to be, beside its field, and not once the field is given up', async () => {
  const said = () => host.querySelector('.row-error')?.textContent ?? null
  const save = () => act(async () => host.querySelector<HTMLInputElement>('input[aria-label="Machine name"]')!.form!.requestSubmit())
  await shown()
  refuses = 'It could not do that. Try again in a moment.'
  await act(async () => buttons(host, 'Rename')[0]!.click())
  await save()
  expect(said()).toBe('It could not do that. Try again in a moment.')
  // Refused only after Cancel
  waiting = []
  await save()
  await act(async () => buttons(host, 'Cancel')[0]!.click())
  await act(async () => {
    for (const go of waiting!) go()
  })
  expect(said()).toBeNull()
  await act(async () => buttons(host, 'Rename')[0]!.click())
  expect(said()).toBeNull()
})

test('a name that another machine has is refused with the name that was typed, and the field stays', async () => {
  await shown()
  await act(async () => buttons(host, 'Rename')[0]!.click())
  taken = true
  await act(async () => buttons(host, 'Save')[0]!.click())
  expect(host.querySelector('[role="alert"]')!.textContent).toBe('Another machine is already called the laptop. Pick another name.')
  expect(host.querySelector('input[aria-label="Machine name"]')).not.toBeNull()
})

describe('an agent app that has It’s add-on turned off', () => {
  test('is said to be turned off in that app, and not to be connecting', async () => {
    await shown()
    const claude = row('Claude Code')
    expect(claude.querySelector('.check-note')?.textContent).toBe('Turned off in Claude Code')
    expect(claude.textContent).toContain('It stays off until you turn it back on.')
    expect(claude.textContent).not.toContain('Connecting')
    // An app that is still being put in is connecting, as before
    expect(row('Codex').querySelector('.check-note')?.textContent).toBe('Connecting…')
  })

  test('has Turn back on, which asks the machine with nothing but the app’s name', async () => {
    await shown()
    const [button] = buttons(row('Claude Code'), 'Turn back on')
    expect(button).toBeDefined()
    expect(button!.disabled).toBe(false)
    await act(async () => button!.click())
    expect(asked).toEqual([{ name: 'machines:turnOn', args: { machineId: 'machine-1', harness: 'claude-code' } }])
  })

  test('in Pi says how to turn it back on there, since Pi has no command It could run for it', async () => {
    await shown()
    const pi = row('Pi')
    expect(pi.querySelector('.check-note')?.textContent).toBe('Turned off in Pi')
    expect(pi.textContent).toContain('Run pi config in a terminal there')
    expect(buttons(pi, 'Turn back on')).toEqual([])
  })

  test('says that it is being turned back on while the machine is at it, and offers nothing to press', async () => {
    machines = [machine({ turnOn: [{ harness: 'claude-code', at: NOW - 10_000, state: 'working' }] })]
    await shown()
    const claude = row('Claude Code')
    expect(claude.textContent).toContain('Turning It’s add-on back on in Claude Code…')
    // Nothing that does anything: the why beside its status only shows words
    expect(claude.querySelectorAll('button:not(.why)')).toHaveLength(0)
  })

  test('says why the machine could not turn it back on, and offers to try again', async () => {
    machines = [
      machine({
        turnOn: [
          {
            harness: 'claude-code',
            at: NOW - 10_000,
            state: 'failed',
            why: 'Claude Code refused to turn It’s add-on back on. Run `claude plugin enable it-bridge@it` in a terminal on that machine to see why.',
          },
        ],
      }),
    ]
    await shown()
    const claude = row('Claude Code')
    expect(claude.querySelector('.turn-on-why')?.textContent).toBe(
      'It could not be turned back on: Claude Code refused to turn It’s add-on back on. Run claude plugin enable it-bridge@it in a terminal on that machine to see why.',
    )
    // The command to run there is shown as code
    expect(claude.querySelector('.turn-on-why code')?.textContent).toBe('claude plugin enable it-bridge@it')
    expect(claude.querySelector('.turn-on')?.getAttribute('data-tone')).toBe('bad')
    expect(buttons(claude, 'Try again')).toHaveLength(1)
  })

  test('says that the machine never answered where it has been asked for longer than turning on takes', async () => {
    machines = [machine({ turnOn: [{ harness: 'claude-code', at: NOW - 10 * 60_000, state: 'asked' }] })]
    await shown()
    const claude = row('Claude Code')
    expect(claude.textContent).toContain('the laptop did not say whether it turned It’s add-on back on.')
    expect(buttons(claude, 'Try again')).toHaveLength(1)
  })

  test('cannot be turned back on while the machine is off', async () => {
    machines = [machine({ lastSeenAt: NOW - 60 * 60_000 })]
    await shown()
    expect(buttons(row('Claude Code'), 'Turn back on')[0]?.disabled).toBe(true)
  })

  test('that the person has not chosen on the machine is only off, with nothing to turn on', async () => {
    machines = [machine({ wanted: [] })]
    await shown()
    const claude = row('Claude Code')
    expect(claude.querySelector('.check-note')?.textContent).toBe('Off')
    expect(buttons(claude, 'Turn back on')).toEqual([])
  })
})

describe('Codex, waiting for the person to approve It’s hooks', () => {
  const COMMAND = 'C:\\Users\\me\\.it\\bin\\it.exe hook codex'
  const TOKEN = 'a'.repeat(64)
  // In the order Codex lists them, which is not the order they come in
  const HOOKS = ['postToolUse', 'sessionStart', 'userPromptSubmit', 'stop'].map((event) => ({ event, command: COMMAND }))
  const waits = (over: Record<string, unknown> = {}) =>
    machine({
      connectorVersion: '0.1.52',
      harnesses: [{ id: 'codex', version: '0.179.0', addon: 'needs_approval', detail: 'Start Codex again, and choose "Trust all and continue".' }],
      wanted: ['codex'],
      review: [{ harness: 'codex', token: TOKEN, hooks: HOOKS }],
      approves: ['codex'],
      approve: [],
      ...over,
    })
  const given = (state: string, over: Record<string, unknown> = {}) => ({ approve: [{ harness: 'codex', token: TOKEN, at: NOW - 10_000, state, ...over }] })
  const said = () => row('Codex').querySelector('.approve')?.textContent ?? null
  const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement
  const approve = () => [...dialog().querySelectorAll('button')].find((b) => b.textContent?.startsWith('Approve on')) as HTMLButtonElement
  const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 650)))
  const review = async (words = 'Review and approve') => {
    await act(async () => buttons(row('Codex'), words)[0]!.click())
  }
  const redraw = async () => {
    const { Machines } = await import('./machines')
    await act(async () => root.render(createElement(Machines)))
  }
  afterEach(() => {
    online = true
  })

  test('is shown which machine, what runs there and when, before there is anything to approve with, and asks for exactly that', async () => {
    machines = [waits()]
    await shown()
    expect(row('Codex').querySelector('.check-note')?.textContent).toBe('Needs your approval')
    expect(said()).toContain('Codex runs none of It’s hooks here until you approve them')
    // Nothing on the page itself approves
    expect([...host.querySelectorAll('button')].filter((b) => /^Approve/.test(b.textContent ?? ''))).toEqual([])
    await review()
    expect(dialog().querySelector('.modal-title')?.textContent).toBe('Let Codex run It’s hooks on the laptop?')
    expect([...dialog().querySelectorAll('.approve-command')].map((c) => c.textContent)).toEqual([COMMAND])
    expect([...dialog().querySelectorAll('li')].map((l) => l.textContent)).toEqual([
      'When a conversation starts',
      'When you send a message',
      'After each tool its agent uses',
      'When a turn ends',
    ])
    expect(dialog().textContent).toContain('These four are It’s, and nothing else is approved.')
    // The keyboard is on Cancel, and a press that comes with the opening does nothing
    expect(document.activeElement?.textContent).toBe('Cancel')
    await act(async () => approve().click())
    expect([approve().getAttribute('aria-disabled'), asked]).toEqual(['true', []])
    await settle()
    await act(async () => approve().click())
    expect(asked).toEqual([{ name: 'machines:approve', args: { machineId: 'machine-1', harness: 'codex', token: TOKEN, hooks: HOOKS } }])
    expect(dialog()).toBeNull()
  })

  test('approves nothing where the question is closed, or It cannot be reached, which is said', async () => {
    machines = [waits()]
    await shown()
    await review()
    await settle()
    await act(async () => [...dialog().querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!.click())
    expect([dialog(), asked]).toEqual([null, []])
    await review()
    await settle()
    online = false
    await act(async () => approve().click())
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe('Can’t reach It, so nothing was approved. Try again when It is back.')
    expect(asked).toEqual([])
  })

  test('whose hooks change while they are looked at can be approved only once the new ones have been shown', async () => {
    machines = [waits()]
    await shown()
    await review()
    await settle()
    const next = { harness: 'codex', token: 'b'.repeat(64), hooks: [{ event: 'preToolUse', command: 'something else' }, HOOKS[0]!] }
    machines = [waits({ review: [next] })]
    await redraw()
    // What was being read stays as it was, and is no longer to be approved
    expect(dialog().querySelector('.approve-command')?.textContent).toBe(COMMAND)
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain('has changed since you opened this')
    await act(async () => approve().click())
    expect(asked).toEqual([])
    await act(async () => buttons(dialog(), 'Show it as it is now')[0]!.click())
    expect([...dialog().querySelectorAll('.approve-command')].map((c) => c.textContent)).toEqual([COMMAND, 'something else'])
    expect(dialog().textContent).toContain('At what Codex calls preToolUse')
    await act(async () => approve().click())
    expect(asked).toEqual([])
    await settle()
    await act(async () => approve().click())
    expect(asked).toEqual([{ name: 'machines:approve', args: { machineId: 'machine-1', harness: 'codex', token: next.token, hooks: next.hooks } }])
  })

  test('on a machine that is off, or goes off while the question is open, cannot be approved', async () => {
    machines = [waits({ lastSeenAt: NOW - 60 * 60_000 })]
    await shown()
    expect(said()).toContain('the laptop is off. You can approve once it is on.')
    expect(buttons(row('Codex'), 'Review and approve')[0]!.disabled).toBe(true)
    machines = [waits()]
    await redraw()
    await review()
    await settle()
    machines = [waits({ off: true })]
    await redraw()
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain('is off')
    await act(async () => approve().click())
    expect(asked).toEqual([])
  })

  test('on a machine whose It is older says to update It there, and otherwise that Codex is being asked', async () => {
    const host52 = machine({ id: 'machine-0', name: 'the host', connectorVersion: '0.1.52', runsIt: true, harnesses: [], wanted: [] })
    machines = [host52, waits({ connectorVersion: '0.1.51', runsIt: false, review: undefined, approves: [] })]
    await shown()
    expect(said()).toBe('the laptop runs It 0.1.51, which cannot take an approval from here. Update It there first.')
    // Older than the machine It runs on, and one that takes an approval all the same, as it has said
    machines = [host52, waits({ connectorVersion: '0.1.51', runsIt: false, review: [] })]
    await redraw()
    expect(said()).toBe('Asking Codex on the laptop what it wants approved…')
    machines = [host52, waits({ runsIt: false, review: [] })]
    await redraw()
    expect(said()).toBe('Asking Codex on the laptop what it wants approved…')
    expect(row('Codex').querySelectorAll('.approve button')).toHaveLength(0)
    // Which cannot be approved from here, with why
    machines = [waits({ review: [{ harness: 'codex', why: 'Codex lists no hooks of It’s there. Run `it setup` in a terminal on that machine.' }] })]
    await redraw()
    expect(said()).toBe('Codex lists no hooks of It’s there. Run it setup in a terminal on that machine.')
    expect(row('Codex').querySelectorAll('.approve button')).toHaveLength(0)
  })

  test('is shown in an open tab as each thing changes, where the list comes only with something new in it and when the machine was heard from comes apart', async () => {
    const { learnTakes } = await import('./lib')
    // The list says the machine was last heard from an hour ago, which is when it last had anything new to say
    const old = NOW - 60 * 60_000
    const tab = async (over: Record<string, unknown>) => {
      machines = [waits({ lastSeenAt: old, ...over })]
      await redraw()
    }
    try {
      learnTakes([TAKES.heard])
      queried.clear()
      heard = { 'machine-1': NOW - 20_000 }
      machines = [waits({ lastSeenAt: old })]
      await shown()
      expect([...queried].sort()).toEqual(['machines:heard {}', 'machines:list {"heard":false}'])
      expect(row('Codex').querySelector('.check-note')?.textContent).toBe('Needs your approval')
      expect(buttons(row('Codex'), 'Review and approve')[0]!.disabled).toBe(false)
      // Nothing but the list changes from here on: no time comes with any of it
      await tab(given('asked'))
      expect(said()).toBe('Approving in Codex on the laptop…')
      await tab(given('failed', { why: 'Codex refused to note the approval.' }))
      expect(said()).toContain('Codex refused to note the approval.')
      await tab({ harnesses: [{ id: 'codex', version: '0.180.0', addon: 'connected' }], review: [], ...given('done', { open: true }) })
      expect(row('Codex').textContent).toContain('Approved. New Codex conversations on the laptop run It’s hooks')
      await tab({ off: true })
      expect(said()).toContain('the laptop is off. You can approve once it is on.')
      // And one that goes quiet without a word is off by when it was heard from alone
      await tab({})
      expect(buttons(row('Codex'), 'Review and approve')[0]!.disabled).toBe(false)
      heard = { 'machine-1': NOW - ALIVE.onlineMs - 1 }
      await redraw()
      expect(said()).toContain('the laptop is off. You can approve once it is on.')
      expect(buttons(row('Codex'), 'Review and approve')[0]!.disabled).toBe(true)
    } finally {
      learnTakes([])
    }
  })

  test('says how far an approval has got, and one that was not taken or never answered can be given again', async () => {
    machines = [waits(given('working'))]
    await shown()
    expect(said()).toBe('Approving in Codex on the laptop…')
    machines = [waits(given('failed', { why: 'Codex cannot read its settings file there, which has a mistake on line 39. Nothing was approved.' }))]
    await redraw()
    expect(said()).toContain('which has a mistake on line 39. Nothing was approved.')
    expect(row('Codex').querySelector('.approve')?.getAttribute('data-tone')).toBe('bad')
    expect(buttons(row('Codex'), 'Review again')).toHaveLength(1)
    // The same where nothing there can be approved now, with nothing to press
    machines = [waits({ ...given('failed', { why: 'It is not as It wrote it.' }), review: [{ harness: 'codex', why: 'It is not as It wrote it.' }] })]
    await redraw()
    expect([said(), row('Codex').querySelector('.approve')?.getAttribute('data-tone')]).toEqual(['It is not as It wrote it.', 'bad'])
    expect(row('Codex').querySelectorAll('.approve button')).toHaveLength(0)
    // What became of an approval of other hooks than wait now says nothing of these, which are asked about as if for the first time
    for (const state of ['working', 'done']) {
      machines = [waits(given(state, { token: 'b'.repeat(64) }))]
      await redraw()
      expect(said()).toContain('Codex runs none of It’s hooks here until you approve them')
      expect(buttons(row('Codex'), 'Review and approve')).toHaveLength(1)
    }
    machines = [waits(given('asked', { at: NOW - 60 * 60_000 }))]
    await redraw()
    expect(said()).toContain('the laptop did not say whether the approval was taken.')
    await review('Review again')
    await settle()
    await act(async () => approve().click())
    expect(asked).toHaveLength(1)
  })

  test('once approved, says for a while what that changes, by whether the conversations open in a terminal took it up', async () => {
    const on = { harnesses: [{ id: 'codex', version: '0.179.0', addon: 'connected' }], review: [] }
    machines = [waits({ ...on, ...given('done', { open: true }) })]
    await shown()
    expect(row('Codex').textContent).toContain(
      'Approved. New Codex conversations on the laptop run It’s hooks, and those open in a terminal do from their next step. If one does not, open it again.',
    )
    machines = [waits({ ...on, ...given('done', { open: false }) })]
    await redraw()
    expect(row('Codex').textContent).toContain('run It’s hooks. One that was already open does once you open it again.')
    machines = [waits({ ...on, ...given('done', { open: true, at: NOW - 2 * 60 * 60_000 }) })]
    await redraw()
    expect(row('Codex').textContent).not.toContain('Approved')
  })
})

describe('how a reopened conversation runs, chosen beside an app’s Auto-wake', () => {
  const connected = (over: Record<string, unknown> = {}) =>
    machine({
      harnesses: [
        { id: 'claude-code', version: '2.1.322', addon: 'connected' },
        { id: 'codex', version: '0.167.2', addon: 'connected' },
        { id: 'pi', version: '0.82.0', addon: 'connected' },
      ],
      wakes: [
        { harness: 'claude-code', since: NOW },
        { harness: 'codex', since: NOW },
        { harness: 'pi', since: NOW },
      ],
      modes: ['codex', 'claude-code'],
      ...over,
    })
  const pick = (name: string) => row(name).querySelector<HTMLSelectElement>('.wake-modes select')
  const options = (name: string) => [...(pick(name)?.options ?? [])].map((o) => [o.value, o.textContent])
  const line = (name: string) => row(name).querySelector('.wake-mode-say')?.textContent
  const choose = async (name: string, value: string) => {
    const select = pick(name)!
    await act(async () => {
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }

  test('offers each mode Codex itself offers in a drop-down, by Codex’s own names, Full Access marked as recommended, Approve for me as the starting value, and one line for the mode in force', async () => {
    machines = [connected()]
    await shown()
    expect(options('Codex')).toEqual([
      ['', 'Approve for me (default)'],
      ['full-access', 'Full Access (recommended)'],
      ['approve-for-me', 'Approve for me (default)'],
      ['ask', 'Ask for approval'],
      ['read-only', 'Read Only'],
    ])
    expect(pick('Codex')!.value).toBe('')
    // What shows the starting value is not offered in the list beside the mode itself, which is offered once, marked as the default
    expect([...pick('Codex')!.options].filter((o) => !o.hidden).map((o) => o.textContent)).toEqual([
      'Full Access (recommended)',
      'Approve for me (default)',
      'Ask for approval',
      'Read Only',
    ])
    // A label names the app and is tied to the drop-down, as for any plain select
    const label = row('Codex').querySelector('.wake-modes label')!
    expect(label.textContent).toBe('How Codex is reopened')
    expect(label.getAttribute('for')).toBe(pick('Codex')!.id)
    expect(pick('Codex')!.getAttribute('aria-label')).toBe('How Codex is reopened, the laptop')
    // One line, for the mode in force, and nothing more
    expect(row('Codex').querySelectorAll('.wake-mode-say')).toHaveLength(1)
    expect(line('Codex')).toBe('Codex’s own reviewer decides each command that would have asked you.')
    // Shown, nothing is chosen
    expect(asked.filter((a) => a.name === 'machines:wakeMode')).toEqual([])
    // Choosing asks It with the machine, the app and the mode's name, and nothing else
    await choose('Codex', 'full-access')
    expect(asked).toEqual([{ name: 'machines:wakeMode', args: { machineId: 'machine-1', harness: 'codex', mode: 'full-access' } }])
  })

  test('shows what was chosen, with its line, no longer as the starting value, and reads a name it does not know as the mode that allows least', async () => {
    machines = [connected({ wakeModes: [{ harness: 'codex', mode: 'read-only' }] })]
    await shown()
    expect(pick('Codex')!.value).toBe('read-only')
    expect(options('Codex').map(([v]) => v)).not.toContain('')
    expect(line('Codex')).toBe('Reads and answers on the page; only commands you have allowed can change anything.')
    act(() => root.unmount())
    host.remove()
    machines = [connected({ wakeModes: [{ harness: 'codex', mode: 'something-newer' }] })]
    await shown()
    expect(pick('Codex')!.value).toBe('read-only')
  })

  test('offers each mode Claude Code itself offers for a run with nobody there, and the conversation’s own, Bypass Permissions recommended and Auto the starting value, which becomes a choice once picked', async () => {
    machines = [connected()]
    await shown()
    expect(options('Claude Code')).toEqual([
      ['', 'Auto (default)'],
      ['bypassPermissions', 'Bypass Permissions (recommended)'],
      ['auto', 'Auto (default)'],
      ['acceptEdits', 'Accept edits'],
      ['default', 'Manual'],
      ['dontAsk', 'Don’t Ask'],
      ['conversation', 'The conversation’s own'],
    ])
    expect(line('Claude Code')).toBe('Claude Code’s safety check decides most actions that would otherwise ask you.')
    expect(asked.filter((a) => a.name === 'machines:wakeMode')).toEqual([])
    // Auto picked is a choice of the person's own, which a machine on an older It then holds to
    await choose('Claude Code', 'auto')
    expect(asked).toEqual([{ name: 'machines:wakeMode', args: { machineId: 'machine-1', harness: 'claude-code', mode: 'auto' } }])
    act(() => root.unmount())
    host.remove()
    // Once chosen, its line follows what is chosen
    machines = [connected({ wakeModes: [{ harness: 'claude-code', mode: 'bypassPermissions' }] })]
    await shown()
    expect(pick('Claude Code')!.value).toBe('bypassPermissions')
    expect(line('Claude Code')).toBe('Runs anything without asking. Works best with It.')
    act(() => root.unmount())
    host.remove()
    // A name this It does not know reads as the one that allows least, which the conversation's own is not
    machines = [connected({ wakeModes: [{ harness: 'claude-code', mode: 'something-newer' }] })]
    await shown()
    expect(pick('Claude Code')!.value).toBe('dontAsk')
  })

  test('is drawn for any app with an entry, with no code of its own: one mode is shown as its name and its line, not as a drop-down', async () => {
    // What is there is put back afterwards, so that an entry of Pi's own is left as it was for the tests after
    const before = WAKE_MODES.pi
    WAKE_MODES.pi = { default: 'only', choices: [{ id: 'only', label: 'As it runs', says: 'Runs as it does in a window.' }] }
    try {
      machines = [connected({ modes: ['codex', 'claude-code', 'pi'] })]
      await shown()
      expect(pick('Pi')).toBeNull()
      expect(row('Pi').querySelector('.wake-mode-one')?.textContent).toBe('As it runs')
      expect(line('Pi')).toBe('Runs as it does in a window.')
      expect(row('Pi').querySelector('.wake-modes label')?.textContent).toBe('How Pi is reopened')
    } finally {
      if (before) WAKE_MODES.pi = before
      else delete WAKE_MODES.pi
    }
  })

  test('on a machine whose It is from before the choice, says what that It does in place of the mode’s line', async () => {
    machines = [connected({ modes: ['codex'] })]
    await shown()
    expect(line('Claude Code')).toBe('This machine runs an older It, which reopens Claude Code as it always did until it is updated.')
    act(() => root.unmount())
    host.remove()
    machines = [connected({ modes: ['codex'], wakeModes: [{ harness: 'claude-code', mode: 'default' }] })]
    await shown()
    expect(line('Claude Code')).toBe('This machine runs an older It, which holds to this choice only once it is updated.')
  })

  test('says that new pages start in the mode as well, where the machine starts the app and a start can run in it', async () => {
    const TOO = 'New pages start this way too, unless you choose another for them in Settings.'
    const says = (name: string) => [...row(name).querySelectorAll('.wake-mode-say')].map((e) => e.textContent).includes(TOO)
    machines = [connected({ starts: ['codex', 'claude-code'] })]
    await shown()
    expect([says('Codex'), says('Claude Code')]).toEqual([true, true])
    // A new conversation has no mode of its own to go by, and a machine that starts nothing has no new pages
    machines = [connected({ starts: ['claude-code'], wakeModes: [{ harness: 'claude-code', mode: CONVERSATIONS_OWN }] })]
    await act(async () => root.render(createElement((await import('./machines')).Machines)))
    expect([says('Codex'), says('Claude Code')]).toEqual([false, false])
    // Started only as a thread of T3 Code, a new page goes by the same choice
    machines = [connected({ starts: ['t3:claude-code'] })]
    await act(async () => root.render(createElement((await import('./machines')).Machines)))
    expect([says('Codex'), says('Claude Code')]).toEqual([false, true])
  })

  test('is shown for no app without an entry, and not where Auto-wake is off', async () => {
    const before = WAKE_MODES.pi
    delete WAKE_MODES.pi
    try {
      machines = [connected()]
      await shown()
      expect(row('Pi').querySelector('.wake-modes')).toBeNull()
    } finally {
      if (before) WAKE_MODES.pi = before
    }
    act(() => root.unmount())
    host.remove()
    machines = [connected({ wakes: [] })]
    await shown()
    expect(pick('Codex')).toBeNull()
    expect(pick('Claude Code')).toBeNull()
  })
})

describe('a switch or a choice of an app, from when it is pressed', () => {
  const ready = (over: Record<string, unknown> = {}) =>
    machine({
      harnesses: [{ id: 'codex', version: '0.167.2', addon: 'connected' }],
      wanted: ['codex'],
      wakes: [{ harness: 'codex', since: NOW }],
      modes: ['codex'],
      ...over,
    })
  const switches = () => [...row('Codex').querySelectorAll<HTMLInputElement>('input[role="switch"]')]
  const press = (at: number) => act(async () => switches()[at]!.click())
  const again = async () => {
    const { Machines } = await import('./machines')
    await act(async () => root.render(createElement(Machines)))
  }

  test.each([
    ['an app', 0, 'machines:toggle'],
    ['Auto-wake', 1, 'machines:wake'],
  ])('%s: what was pressed is shown until It has answered, and pressed again it is taken back', async (_, at, name) => {
    waiting = []
    machines = [ready()]
    await shown()
    await press(at)
    expect([switches()[at]!.checked, switches()[at]!.getAttribute('aria-checked')]).toEqual([false, 'false'])
    await press(at)
    expect(switches()[at]!.checked).toBe(true)
    expect(asked.map((a) => [a.name, (a.args as { on: boolean }).on])).toEqual([
      [name, false],
      [name, true],
    ])
    // The first answered, the second is still what is shown
    await act(async () => waiting![0]!())
    expect(switches()[at]!.checked).toBe(true)
    await act(async () => waiting![1]!())
    expect(switches()[at]!.checked).toBe(true)
  })

  test('what It refuses goes back to how it stands, with why', async () => {
    waiting = []
    machines = [ready()]
    await shown()
    await press(0)
    refuses = 'It could not do that. Try again in a moment.'
    await act(async () => waiting![0]!())
    expect(switches()[0]!.checked).toBe(true)
    expect(row('Codex').querySelector('[role="alert"]')!.textContent).toBe('It could not do that. Try again in a moment.')
  })

  test('how an app is reopened is shown as chosen, with what that mode does, until It has answered', async () => {
    waiting = []
    machines = [ready()]
    await shown()
    const pick = () => row('Codex').querySelector<HTMLSelectElement>('.wake-modes select')!
    const line = () => row('Codex').querySelector('.wake-mode-say')!.textContent
    await act(async () => {
      pick().value = 'read-only'
      pick().dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect([pick().value, line()]).toEqual(['read-only', 'Reads and answers on the page; only commands you have allowed can change anything.'])
    machines = [ready({ wakeModes: [{ harness: 'codex', mode: 'read-only' }] })]
    await act(async () => waiting![0]!())
    await again()
    expect(pick().value).toBe('read-only')
  })

  test.each([
    ['disabled', 'You can turn it on once It’s add-on is turned back on in Codex.'],
    ['error', 'You can turn it on once Codex is connected.'],
    ['not_connected', 'You can turn it on once Codex is connected.'],
  ])('Auto-wake turned off while its app is not connected (%s) says when it can be turned on again', async (addon, says) => {
    const at = (on: boolean) => ready({ harnesses: [{ id: 'codex', version: '0.167.2', addon }], wakes: on ? [{ harness: 'codex', since: NOW }] : [] })
    const line = () => row('Codex').querySelector('.wake-row .row-sub')!.textContent
    waiting = []
    machines = [at(true)]
    await shown()
    // On, it can be turned off, and nothing is said of turning it on
    expect([switches()[1]!.checked, switches()[1]!.disabled]).toEqual([true, false])
    expect(line()).not.toContain('You can turn it on')
    // It refuses to turn it on there, so it is not offered from the press on, and the row says why
    await press(1)
    expect([switches()[1]!.checked, switches()[1]!.disabled]).toEqual([false, true])
    expect(line()).toContain(says)
    machines = [at(false)]
    await act(async () => waiting![0]!())
    await again()
    expect([switches()[1]!.checked, switches()[1]!.disabled]).toEqual([false, true])
    expect(line()).toContain(says)
  })

  test('an app that is on and too old can be turned off, and only then has a switch that does nothing', async () => {
    const old = (wanted: string[]) =>
      ready({ harnesses: [{ id: 'codex', version: '0.1.0', addon: 'too_old', detail: 'It needs Codex 0.160.0 or newer, and this one is 0.1.0.' }], wanted })
    machines = [old(['codex'])]
    await shown()
    expect([switches()[0]!.checked, switches()[0]!.disabled]).toEqual([true, false])
    await press(0)
    expect(asked).toEqual([{ name: 'machines:toggle', args: { machineId: 'machine-1', harness: 'codex', on: false } }])
    machines = [old([])]
    await again()
    expect([switches()[0]!.checked, switches()[0]!.disabled]).toEqual([false, true])
    expect(row('Codex').querySelector('.check-note')!.textContent).toBe('Version too old')
  })
})

describe('the Machines page', () => {
  test('says what a mode is called where new pages are started, where that is another name than the app’s own', async () => {
    const said = async (mode: string) => {
      machines = [
        machine({
          harnesses: [{ id: 'codex', version: '0.167.2', addon: 'connected', runtime: { state: 'inactive', detail: 'why' } }],
          wanted: ['codex'],
          wakes: [{ harness: 'codex', since: NOW }],
          wakeModes: [{ harness: 'codex', mode }],
          modes: ['codex'],
          starts: ['codex'],
        }),
      ]
      await shown()
      const lines = [...row('Codex').querySelectorAll('.wake-mode-say')].map((s) => s.textContent)
      await act(async () => root.unmount())
      host.remove()
      return lines.at(-1)
    }
    expect(await said('full-access')).toBe('New pages start this way too, as “Never asks”, unless you choose another for them in Settings.')
    expect(await said('approve-for-me')).toBe('New pages start this way too, unless you choose another for them in Settings.')
    await shown()
  })

  test('draws the command to run on a paused machine as a command, since "run it" reads as words', async () => {
    machines = [machine({ paused: 'unfit' })]
    await shown()
    expect(host.textContent).toContain('Run it status on the laptop to see which to update.')
    expect([...host.querySelectorAll('.panel-note code')].map((c) => c.textContent)).toEqual(['it status'])
  })

  test('is headed Machines, with Add a machine at the heading’s right, and says how long ago a machine was last seen', async () => {
    machines = [machine(), machine({ id: 'm2', name: 'tower', runsIt: false, lastSeenAt: NOW - 4 * 60_000 })]
    await shown()
    const head = host.querySelector('.list-view > .list-head') as HTMLElement
    expect(head.querySelector('h1')!.textContent).toBe('Machines')
    expect(head.querySelector('button.primary')!.textContent).toBe('Add a machine')
    expect(host.querySelector('.list-view')!.firstElementChild).toBe(head)
    expect(host.textContent).toContain('Off, last seen 4 min ago')
  })

  test('has each app’s switch after its words, as Displays and Settings have theirs, and names every control with the machine’s name', async () => {
    machines = [
      machine({
        harnesses: [{ id: 'codex', version: '0.167.2', addon: 'connected', runtime: { state: 'inactive', detail: 'why' } }],
        wanted: ['codex'],
        wakes: [{ harness: 'codex', since: NOW }],
        modes: ['codex'],
      }),
    ]
    await shown()
    const switches = [...row('Codex').querySelectorAll<HTMLInputElement>('input[role="switch"]')]
    expect(switches.map((i) => i.getAttribute('aria-label'))).toEqual(['Codex, the laptop', 'Auto-wake Codex, the laptop'])
    const after = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(after(row('Codex').querySelector('.check-note')!, switches[0]!)).toBe(true)
    expect(after(row('Codex').querySelector('.wake-row .row-sub')!, switches[1]!)).toBe(true)
    // Its name is pressed for it still
    expect(row('Codex').querySelector('label.switch-row')!.getAttribute('for')).toBe(switches[0]!.id)
    await act(async () => row('Codex').querySelector<HTMLElement>('.check-name')!.click())
    expect(asked.at(-1)).toEqual({ name: 'machines:toggle', args: { machineId: 'machine-1', harness: 'codex', on: false } })
    expect(buttons(host, 'Rename').map((b) => b.getAttribute('aria-label'))).toEqual(['Rename the laptop'])
  })

  test('says what It refused where it was asked: of an app in the app’s row, and of a name under the name, which takes it along when it is given up', async () => {
    refuses = 'It could not do that. Try again in a moment.'
    await shown()
    const said = () => [...host.querySelectorAll('[role="alert"]')].map((e) => [e.closest('li.row, .panel-head'), e.textContent])
    await act(async () => row('Codex').querySelector<HTMLInputElement>('input[role="switch"]')!.click())
    expect(said()).toEqual([[row('Codex'), 'It could not do that. Try again in a moment.']])
    await act(async () => buttons(host, 'Rename')[0]!.click())
    await act(async () => buttons(host, 'Save')[0]!.click())
    expect(said()).toEqual([[host.querySelector('.panel-head'), 'It could not do that. Try again in a moment.']])
    await act(async () => buttons(host, 'Cancel')[0]!.click())
    expect(said()).toEqual([])
  })
})

describe('the offer to update to a newer It, for the counts of how It is used', () => {
  let sender: Root
  let senderHost: HTMLElement
  const said: unknown[] = []
  beforeEach(async () => {
    said.length = 0
    localStorage.clear()
    ;(await import('./lib')).learnTakes([TAKES.siteUsed])
    const m = await import('./used')
    m.resetUsed()
    const client = {
      connectionState: () => ({ isWebSocketConnected: true }),
      mutation: async (_fn: unknown, args: { feature: string }) => void said.push(args.feature),
    }
    function Sender() {
      m.useUsedSender(client as never, 0)
      return null
    }
    senderHost = document.body.appendChild(document.createElement('div'))
    sender = createRoot(senderHost)
    await act(async () => sender.render(createElement(Sender)))
  })
  afterEach(async () => {
    act(() => sender.unmount())
    senderHost.remove()
    ;(await import('./lib')).learnTakes([])
  })

  test.each([null, { state: 'failed', at: Date.now() }])('warns about active agents before updating a machine (%j)', async (upgrade) => {
    machines = [machine({ latest: '0.1.40', runs: [{}, {}], upgrade })]
    await shown()
    expect(host.textContent).toContain('Updating now stops 2 agents that It started.')
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Update anyway')!
    expect(asked.some((a) => a.name === 'machines:upgrade')).toBe(false)
    await act(async () => button.click())
    expect(asked.filter((a) => a.name === 'machines:upgrade')).toHaveLength(1)
  })

  test('pressed while It cannot be reached, it is refused under the machine at once, and nothing is updated later', async () => {
    machines = [machine({ latest: '0.1.40' })]
    await shown()
    online = false
    try {
      await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Update')!.click())
      expect(host.querySelector('.panel-head [role="alert"]')!.textContent).toBe('Can’t reach It, so nothing was updated. Try again when It is back.')
    } finally {
      online = true
    }
    await act(async () => {})
    expect(asked.some((a) => a.name === 'machines:upgrade')).toBe(false)
  })

  test('is counted as shown once, however often it is drawn, and as taken when Update is pressed', async () => {
    machines = [machine({ latest: '0.1.40' })]
    await shown()
    const update = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Update')!
    expect(update).toBeDefined()
    await act(async () => root.render(createElement((await import('./machines')).Machines)))
    expect(said).toEqual(['upgrade_banner'])
    await act(async () => update.click())
    expect(asked.map((a) => a.name)).toContain('machines:upgrade')
    expect(said).toEqual(['upgrade_banner', 'upgrade_pressed'])
  })

  test('is not counted where there is nothing newer to offer', async () => {
    await shown()
    expect(said).toEqual([])
  })
})
