// What a workspace offers for a start that failed, in a stand-in browser with a stand-in backend:
// Try again starts it again at once with the whole of what was asked and says its files are not
// sent again, "Start it with … instead" opens the composer filled in and starts nothing,
// and Try again pressed twice, again after a lost answer, or in another browser is one start; one
// that was started again already leads to that and offers nothing else.
import { againId, TAKES } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const NOW = Date.now()
const MIN = 60_000
const asked: { name: string; args: Record<string, unknown> }[] = []
let data: Record<string, unknown> = {}
let answers: Record<string, unknown> = {}
const mutation = async (fn: unknown, args: Record<string, unknown>) => {
  const name = getFunctionName(fn as never)
  asked.push({ name, args })
  const a = answers[name]
  return typeof a === 'function' ? (a as (x: unknown) => unknown)(args) : a
}
vi.mock('convex/react', () => ({
  useConvex: () => ({ query: async (fn: unknown) => data[getFunctionName(fn as never)] ?? {}, mutation }),
  useMutation: (fn: unknown) => (args: Record<string, unknown>) => mutation(fn, args),
  useQuery: (fn: unknown, args: unknown) => (args === 'skip' ? undefined : data[getFunctionName(fn as never)]),
}))
const went: { to: string; state: unknown }[] = []
vi.mock('./lib', async (original) => ({
  ...(await original<typeof import('./lib')>()),
  navigate: (to: string, _replace?: boolean, state: unknown = null) => void went.push({ to, state }),
  displayKey: () => 'display-key-0000000000',
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const WHOLE = 'Translate the onboarding pages into Spanish, keeping the product names in English, and show me each page beside the English one'
const FAILED = {
  key: 'wfailaaaaaaaaaaaaaaa',
  title: 'Onboarding, in Spanish',
  harness: 'claude-code',
  via: null,
  machine: { id: 'm1', name: 'studio' },
  folder: 'it-site',
  folderPath: '~/code/it-site',
  mode: 'auto',
  failure: 'exited' as const,
  milestones: {
    asked: NOW - 26 * MIN,
    claimed: NOW - 26 * MIN + 300,
    began: NOW - 26 * MIN + 1400,
    bound: null,
    heard: null,
    ended: { at: NOW - 26 * MIN + 2400, outcome: 'failed', failure: 'exited', code: 1 },
  },
}
const TWO_APPS = {
  id: 'm1',
  name: 'studio',
  lastSeenAt: NOW,
  connectorVersion: '0.2.0',
  runsIt: true,
  harnesses: [
    { id: 'claude-code', version: '2.1.4', addon: 'connected' },
    { id: 'codex', version: '0.167.0', addon: 'connected' },
  ],
  wanted: ['claude-code', 'codex'],
  starts: ['claude-code', 'codex'],
  folders: [{ path: '~/code/it-site', name: 'it-site', at: NOW }],
}

let root: Root
let host: HTMLElement
/** Starts it again with something typed added, as a workspace's box does. */
let typedAgain: (typed: string) => Promise<boolean>
/** The remedies of a failed start, drawn as plainly as a test needs them: what happened, what to do, and a button for each. */
async function shown(over: Record<string, unknown> = {}, machine: Record<string, unknown> = TWO_APPS) {
  const { learnTakes } = await import('./lib')
  learnTakes([TAKES.workspaces, TAKES.startPrompt, TAKES.startShowOn])
  const { useRemedies } = await import('./workspace-data')
  const { failureOf } = await import('./workspace-words')
  function Failed() {
    const words = failureOf(FAILED)
    const r = useRemedies({ ...FAILED, ...over }, 'exited', words, [machine as never], NOW, true)
    typedAgain = (typed) => r.run('retry', typed)
    return createElement(
      'div',
      null,
      createElement('p', { className: 'sending' }, String(r.sending)),
      createElement('p', { className: 'happened' }, words.happened),
      createElement('p', { className: 'todo' }, `${words.todo}${r.filesNote ? ` ${r.filesNote}` : ''}${r.choiceNote ? ` ${r.choiceNote}` : ''}`),
      ...r.list.map((x) => createElement('button', { key: x.r, type: 'button', disabled: r.busy, onClick: () => void r.run(x.r).catch(() => {}) }, x.label)),
    )
  }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement(Failed)))
}
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement
const starts = () => asked.filter((a) => a.name === 'workspaces:start')

beforeEach(() => {
  asked.length = 0
  went.length = 0
  answers = {}
  data = { 'workspaces:prompt': { prompt: WHOLE, files: [] } }
  history.replaceState(null, '', `/w/${FAILED.key}`)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('a failed start, as its workspace offers to put it right', () => {
  test('says what happened in It’s own words, starts again with the whole of what was asked, and says its files are not sent again', async () => {
    data['workspaces:prompt'] = { prompt: WHOLE, files: [{ name: 'sketch.png', type: 'image/png', size: 4000 }] }
    answers['workspaces:start'] = { key: 'wagainaaaaaaaaaaaaaa' }
    await shown()
    expect(host.querySelector('.happened')!.textContent).toBe(
      'Claude Code started on studio and stopped a second later, with code 1, before it said anything through It.',
    )
    expect(host.querySelector('.todo')!.textContent).toContain('The file sent with the first try, sketch.png, cannot be sent again.')
    expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Try again', 'Start it with Codex instead', 'Change the folder'])
    await act(async () => button('Try again').click())
    expect(starts()[0]!.args).toMatchObject({ prompt: WHOLE, harness: 'claude-code', folder: '~/code/it-site', mode: 'auto' })
    expect(asked.find((a) => a.name === 'workspaces:archive')!.args).toEqual({ key: 'wfailaaaaaaaaaaaaaaa' })
    expect(went.map((w) => w.to)).toEqual(['/w/wagainaaaaaaaaaaaaaa'])
  })

  test('Try again starts it with the model, the effort and the screen that were chosen for it, and without what cannot be had any more, which it says', async () => {
    const { ConvexError } = await import('convex/values')
    const { Toasts } = await import('./notifications')
    const offers = { ...TWO_APPS, startModels: { 'claude-code': { models: [{ id: 'opus', label: 'Claude Opus 5.5' }], efforts: ['low', 'high'] } } }
    data['workspaces:prompt'] = { prompt: WHOLE, files: [], model: 'opus', effort: 'high' }
    answers['workspaces:start'] = { key: 'wagainaaaaaaaaaaaaaa' }
    await shown({ showOn: 'tv' }, offers)
    await act(async () => button('Try again').click())
    expect(starts().at(-1)!.args).toMatchObject({ model: 'opus', effort: 'high', showOn: 'tv' })
    // The screen was locked to a page since
    answers['workspaces:start'] = (args: { showOn?: string }) =>
      args.showOn
        ? Promise.reject(new ConvexError({ code: 'conflict', message: 'That screen is locked to another page.', locked: true }))
        : { key: 'wagainbbbbbbbbbbbbbb' }
    const beside = document.body.appendChild(document.createElement('div'))
    const over = createRoot(beside)
    await act(async () => over.render(createElement(Toasts)))
    await act(async () => button('Try again').click())
    expect(starts().at(-1)!.args).toMatchObject({ model: 'opus', effort: 'high' })
    expect(starts().at(-1)!.args).not.toHaveProperty('showOn')
    expect(beside.querySelector('.toast-text')!.textContent).toBe('That screen is locked to another page. It is started without that screen.')
    await act(async () => over.unmount())
    beside.remove()
    await act(async () => root.unmount())
    host.remove()
    // And its machine offers that model no more
    await shown({}, { ...offers, startModels: {} })
    expect(host.querySelector('.todo')!.textContent).toContain(
      'The model chosen for it is not offered on studio any more. Try again starts it with Claude Code’s default.',
    )
    await act(async () => button('Try again').click())
    expect(starts().at(-1)!.args).not.toHaveProperty('model')
  })

  test('“Start it with … instead” opens the composer filled in with what was asked, and starts nothing', async () => {
    await shown()
    await act(async () => button('Start it with Codex instead').click())
    await act(async () => new Promise((r) => setTimeout(r, 20)))
    expect(went).toHaveLength(1)
    expect(went[0]!.to).toBe('/')
    expect((went[0]!.state as { itStart: unknown }).itStart).toMatchObject({ prompt: WHOLE, harness: 'codex', machineId: 'm1', folder: '~/code/it-site' })
    expect(starts()).toHaveLength(0)
  })

  test('the composer is filled in with the screen whichever way, and with the model and the effort where the app and the machine stay the same', async () => {
    data['workspaces:prompt'] = { prompt: WHOLE, files: [], model: 'opus', effort: 'high' }
    const filled = async (label: string) => {
      went.length = 0
      await act(async () => button(label).click())
      await act(async () => new Promise((r) => setTimeout(r, 20)))
      return (went[0]!.state as { itStart: Record<string, unknown> }).itStart
    }
    await shown({ showOn: 'tv' })
    expect(await filled('Change the folder')).toMatchObject({ harness: 'claude-code', model: 'opus', effort: 'high', mode: 'auto', showOn: 'tv' })
    const other = await filled('Start it with Codex instead')
    expect(other).toMatchObject({ harness: 'codex', mode: null, showOn: 'tv' })
    expect([other.model, other.effort]).toEqual([undefined, undefined])
  })

  test('what is typed to start it again with is told to have gone only where it has: not where It refuses the start, nor where one without it is on its way', async () => {
    const { ConvexError } = await import('convex/values')
    answers['workspaces:start'] = () => Promise.reject(new ConvexError({ code: 'offline', message: 'That machine is off.' }))
    await shown()
    // A refusal is heard by the box, which puts the words back and says why
    await act(async () => expect(typedAgain('In formal Spanish')).rejects.toThrow())
    expect(went).toEqual([])
    let made!: (v: unknown) => void
    answers['workspaces:start'] = () => new Promise((ok) => (made = ok))
    await act(async () => button('Try again').click())
    await act(async () => expect(await typedAgain('In formal Spanish')).toBe(false))
    await act(async () => made({ key: 'wagainaaaaaaaaaaaaaa' }))
    answers['workspaces:start'] = { key: 'wagainbbbbbbbbbbbbbb' }
    await act(async () => expect(await typedAgain('In formal Spanish')).toBe(true))
    expect((starts().at(-1)!.args as { prompt: string }).prompt).toContain('In formal Spanish')
  })

  test('Try again that waited for It is said to be on its way until then, and does not take the person from wherever they have gone since', async () => {
    let made!: (v: unknown) => void
    answers['workspaces:start'] = () => new Promise((ok) => (made = ok))
    const sending = () => host.querySelector('.sending')!.textContent
    await shown()
    expect(sending()).toBe('false')
    await act(async () => button('Try again').click())
    expect(sending()).toBe('true')
    history.replaceState(null, '', '/settings')
    await act(async () => made({ key: 'wagainaaaaaaaaaaaaaa' }))
    expect(sending()).toBe('false')
    // It is made all the same, and the one it follows is put away
    expect(asked.map((a) => a.name)).toEqual(['workspaces:start', 'workspaces:archive'])
    expect(went).toEqual([])
  })

  test('Try again that is refused says why as the composer does, with the app and the machine named', async () => {
    const { ConvexError } = await import('convex/values')
    const { refusal } = await import('./lib')
    await shown()
    const why = async (said: Record<string, string | boolean>) => {
      answers['workspaces:start'] = () => Promise.reject(new ConvexError(said))
      const message = vi.fn()
      await act(async () =>
        typedAgain('').then(
          () => {},
          (err) => message(refusal(err).message),
        ),
      )
      return message.mock.calls[0]?.[0]
    }
    expect(await why({ code: 'invalid', message: 'That agent app is not connected to It on that machine.', notConnected: true })).toBe(
      'Claude Code is not connected to It on studio any more. Choose another app, or connect it under Machines.',
    )
    expect(await why({ code: 'unavailable', message: 'That machine is off.', off: true })).toBe('studio is off. Start It there, or choose another machine.')
    expect(await why({ code: 'limit', message: 'It has 500 workspaces, the most it keeps.' })).toBe('It has 500 workspaces, the most it keeps.')
  })

  test('Try again pressed twice makes one start, and pressed again after a lost answer is the same start, also once it was refused, since none was made', async () => {
    const { ConvexError } = await import('convex/values')
    let answer!: { ok: (v: unknown) => void; no: (e: unknown) => void }
    answers['workspaces:start'] = () =>
      new Promise((ok, no) => {
        answer = { ok, no }
      })
    await shown()
    // Two presses before the first is answered
    await act(async () => {
      button('Try again').click()
      button('Try again').click()
    })
    expect(starts()).toHaveLength(1)
    expect(button('Try again').disabled).toBe(true)
    // The answer is lost on the way: it is asked for once more by itself, and then pressed again, and is the same start
    vi.useFakeTimers()
    try {
      await act(async () => answer.no(new Error('The connection was lost.')))
      await act(async () => void (await vi.advanceTimersByTimeAsync(2100)))
      expect([starts().length, button('Try again').disabled]).toEqual([2, true])
      await act(async () => answer.no(new Error('The connection was lost.')))
    } finally {
      vi.useRealTimers()
    }
    await act(async () => button('Try again').click())
    expect(new Set(starts().map((s) => s.args.clientId)).size).toBe(1)
    expect(starts()).toHaveLength(3)
    // Refused, it was not made, and is asked for under the one id again, by which any other browser would ask for it too
    await act(async () => answer.no(new ConvexError({ code: 'invalid', message: 'No.' })))
    await act(async () => button('Try again').click())
    expect(starts()[3]!.args.clientId).toBe(againId(FAILED.key))
    await act(async () => answer.ok({ key: 'wagainaaaaaaaaaaaaaa' }))
    expect(went.map((w) => w.to)).toEqual(['/w/wagainaaaaaaaaaaaaaa'])
  })

  test('is sent under an id of its own where something was typed to be added, the same wherever the same is typed', async () => {
    answers['workspaces:start'] = { key: 'wagainaaaaaaaaaaaaaa' }
    await shown()
    for (const typed of ['In formal Spanish', '  In formal Spanish\n', 'In Catalan', ' ']) await act(async () => void (await typedAgain(typed)))
    const [formal, again, other, plain] = starts().map((s) => s.args.clientId as string)
    expect(formal).toBe(again)
    expect(formal).toMatch(new RegExp(`^${againId(FAILED.key)}-[0-9a-f]{32}$`))
    expect(other).not.toBe(formal)
    expect(plain).toBe(againId(FAILED.key))
  })

  test('that was started again in another browser leads to that one, and offers nothing that would start a second', async () => {
    await shown({ again: 'wagainaaaaaaaaaaaaaa' })
    expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Open the new one'])
    await act(async () => button('Open the new one').click())
    expect(went.map((w) => w.to)).toEqual(['/w/wagainaaaaaaaaaaaaaa'])
    expect(starts()).toHaveLength(0)
  })
})
