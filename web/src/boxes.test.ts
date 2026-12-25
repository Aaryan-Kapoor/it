// What a person types to an agent, in every box there is for it: it is sent, once, or it is still
// there, whatever becomes of it, whatever is typed or sent after it, and through a reload of the
// tab. The boxes over the site's own way of sending, in a stand-in browser with a stand-in backend.
import { TAKES } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const KEY = 'wabcdefghijklmnop'
/** What was sent, and the answers the backend has still to give, the oldest first. */
const sent: string[] = []
let answers: { accept: (said: { actionId: string }) => void; refuse: (why: unknown) => void }[] = []
const client = {
  mutation: (fn: unknown, args: { text: string }) => {
    if (getFunctionName(fn as never) === 'actions:replayGrant') return Promise.resolve({ until: Date.now() + 6 * 86400_000 })
    sent.push(args.text)
    return new Promise((accept, refuse) => answers.push({ accept, refuse }))
  },
  query: async () => null,
  connectionState: () => ({ isWebSocketConnected: true }),
  subscribeToConnectionState: () => () => {},
}
const PAGE = { id: 'page-1', slug: 'plan', title: 'Plan', version: 1, agent: 'codex', machine: 'studio', machineSeenAt: Date.now(), said: null }
vi.mock('convex/react', () => ({
  useAction: () => async () => null,
  useConvex: () => client,
  useMutation: () => async () => null,
  useQuery: (fn: unknown) => ({ 'artifacts:get': PAGE, 'actions:forArtifact': [] })[getFunctionName(fn as never) as 'artifacts:get'],
}))
vi.mock('./mount', () => ({ Mount: () => null, Mounts: () => null, typedIn: () => '' }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** A workspace's own box, as the view draws it over its way of sending: `compact` in the seat that a page placed. */
const workspaceBox = async (look: Record<string, unknown>): Promise<ReactElement> => {
  const { useTyping } = await import('./workspace-data')
  const { TypeBox } = await import('./workspace-seat')
  return createElement(function Box() {
    const typing = useTyping('user-1', KEY, [])
    return createElement(TypeBox, { app: 'Codex', draftKey: KEY, onSend: typing.send, ...look })
  })
}
/** Every box to an agent, by where it is, with the name its draft is kept under. */
const BOXES: [string, string, () => Promise<ReactElement>][] = [
  ['before there is a page', KEY, () => workspaceBox({ className: 'ws-dock-in' })],
  ['in the open seat', KEY, () => workspaceBox({ autoFocus: true })],
  ['in the seat a page placed', KEY, () => workspaceBox({ compact: true })],
  ['above a page', 'page user-1 page-1', async () => createElement((await import('./pages')).PageView, { slug: 'plan', user: 'user-1', owner: true })],
]

let root: Root
let host: HTMLElement
const box = () => host.querySelector('textarea') as HTMLTextAreaElement
const tick = () => act(async () => new Promise<void>((r) => setTimeout(r, 0)))
const named = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name || b.getAttribute('aria-label') === name)
const press = (name: string) => act(async () => named(name)!.click())
/** The site as it is loaded in the tab, with that box on it. */
async function load(draw: () => Promise<ReactElement>) {
  vi.resetModules()
  answers = []
  const lib = await import('./lib')
  const { outboxBelongsTo } = await import('./outbox')
  const { tabBelongsTo } = await import('./tab')
  await import('./attach')
  lib.keepFor('user-1')
  outboxBelongsTo('user-1', 'session-1')
  tabBelongsTo('user-1', 'session-1')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  const drawn = await draw()
  await act(async () => root.render(drawn))
  // The one above a page opens from its bubble, which says where something typed there is kept
  if (!box()) await act(async () => host.querySelector<HTMLButtonElement>('.talk-btn')!.click())
}
async function leave() {
  await act(async () => root.unmount())
  host.remove()
}
async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const enter = () => act(async () => void box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
const accept = async () => {
  await act(async () => answers.shift()!.accept({ actionId: `a${sent.length}` }))
  await tick()
}
const refuse = async () => {
  await act(async () => answers.shift()!.refuse(new ConvexError({ code: 'forbidden', message: 'Not from this browser.' })))
  await tick()
}

beforeEach(() => {
  sent.length = 0
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('it.display', 'a-display-key-000001')
})
afterEach(leave)

test.each(BOXES)(
  'what is typed %s is sent, once, or is still there',
  async (_, key, draw) => {
    await load(draw)
    await type('first words')
    await enter()
    await type('second words')
    await refuse()
    expect(box().value).toBe('second words')
    // What goes next takes nothing of what could not go
    await enter()
    await accept()
    const kept = async () => {
      const { draftOf } = await import('./attach')
      return [draftOf(key).text, draftOf(key).failed?.text ?? null]
    }
    expect([box().value, await kept()]).toEqual(['', ['', 'first words']])
    // Nor does a reload, with something being typed
    await type('third words')
    window.dispatchEvent(new Event('pagehide'))
    await leave()
    await load(draw)
    expect([box().value, await kept()]).toEqual(['third words', ['third words', 'first words']])
    // Sent again from beside the box, which the small box of a placed seat leaves to the open one
    if (!named('Send again')) return expect(host.querySelector('.ws-box-count')!.textContent).toBe('Not sent')
    await press('Send again')
    await accept()
    expect([box().value, await kept(), named('Send again')]).toEqual(['third words', ['third words', null], undefined])
    expect(sent).toEqual(['first words', 'second words', 'first words'])
  },
  30_000,
)

test('a file added to a workspace’s box is said to be gone once the tab was reloaded, until the person has read it', async () => {
  const draw = async () => {
    // To an It that takes files with what is typed
    ;(await import('./lib')).learnTakes([TAKES.workspaceFiles])
    return BOXES[1]![2]()
  }
  await load(draw)
  await type('Read this')
  await act(async () => {
    const { changeDraft } = await import('./attach')
    changeDraft(KEY, (d) => ({ ...d, files: [{ id: 'f1', file: new File(['x'], 'plan.txt') }] }))
  })
  window.dispatchEvent(new Event('pagehide'))
  await leave()
  await load(draw)
  const said = () => host.querySelector('.ws-box-refused span')?.textContent
  expect([box().value, said()]).toEqual(['Read this', 'plan.txt was let go of as this tab was reloaded. Attach it again to send it.'])
  await press('OK')
  expect([box().value, said()]).toEqual(['Read this', undefined])
})

test.each(BOXES)(
  'words refused %s with nothing typed since go back into it to be mended, and are sent once mended',
  async (_, key, draw) => {
    await load(draw)
    await type('first wrods')
    await enter()
    expect(box().value).toBe('')
    await refuse()
    expect(box().value).toBe('first wrods')
    await type('first words')
    await enter()
    await accept()
    const { draftOf } = await import('./attach')
    expect([sent, box().value, draftOf(key).failed]).toEqual([['first wrods', 'first words'], '', null])
  },
  30_000,
)
