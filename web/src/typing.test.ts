// What a person types to a workspace's agent and It refuses: the words go back into the box they
// were typed in, to be mended, as they do above a page. The workspace's own box over its own way of
// sending, in a stand-in browser with a stand-in backend.
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const KEY = 'wabcdefghijklmnop'
/** What the backend answers a typed message with: nothing, until the test lets it. */
let answer: { accept: (said: { actionId: string }) => void; refuse: (why: unknown) => void }
const sent: string[] = []
const client = {
  mutation: (fn: unknown, args: { text: string }) => {
    if (getFunctionName(fn as never) === 'actions:replayGrant') return Promise.resolve({ until: Date.now() + 6 * 86400_000 })
    sent.push(args.text)
    return new Promise((accept, refuse) => {
      answer = { accept, refuse }
    })
  },
  connectionState: () => ({ isWebSocketConnected: true }),
  subscribeToConnectionState: () => () => {},
}
vi.mock('convex/react', () => ({ useAction: () => async () => null, useConvex: () => client, useMutation: () => async () => null, useQuery: () => undefined }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
/** The messages this browser still holds, as the conversation is given them. */
let held: { text: string; refused?: string }[] = []
const box = () => host.querySelector('textarea') as HTMLTextAreaElement
const beside = () => host.querySelector('.ws-box-failed span')?.textContent ?? null
const tick = () => act(async () => new Promise<void>((r) => setTimeout(r, 0)))
async function say(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const enter = () => act(async () => void box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
const refuse = async (message: string) => {
  await act(async () => answer.refuse(new ConvexError({ code: 'forbidden', message })))
  await tick()
}

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('it.display', 'a-display-key-000001')
  sent.length = 0
  const { outboxBelongsTo } = await import('./outbox')
  outboxBelongsTo('user-1', 'session-1')
  const { useTyping } = await import('./workspace-data')
  const { TypeBox } = await import('./workspace-seat')
  const { Toasts } = await import('./notifications')
  function Box() {
    const typing = useTyping('user-1', KEY, [])
    held = typing.held
    return createElement('div', null, createElement(TypeBox, { app: 'Codex', draftKey: KEY, onSend: typing.send }), createElement(Toasts))
  }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement(Box)))
}, 20_000)
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

test('words It refuses are put back in the box, with the reason said, and are not left as a message that the next one takes away', async () => {
  await say('please do this')
  await enter()
  expect(box().value).toBe('')
  await refuse('Not from this browser.')
  expect([box().value, held, beside()]).toEqual(['please do this', [], null])
  expect([...host.querySelectorAll('.toast-text')].map((t) => t.textContent)).toEqual(['Not from this browser.'])
  // Sent once more, they are a message of their own
  await enter()
  expect(sent).toEqual(['please do this', 'please do this'])
})

test('where something was typed since, they are kept beside it to be sent again', async () => {
  await say('first words')
  await enter()
  await say('second words')
  await refuse('Not from this browser.')
  expect([box().value, beside(), held]).toEqual(['second words', 'Not sent: “first words”', []])
})

test('words that waited here and were refused once It was back are put back as well', async () => {
  await say('typed while it was away')
  await enter()
  await act(async () => answer.refuse(new ConvexError({ code: 'unavailable', message: 'Not now.' })))
  expect([box().value, held.map((h) => h.text)]).toEqual(['', ['typed while it was away']])
  await tick()
  await refuse('Not from this browser.')
  expect([box().value, held]).toEqual(['typed while it was away', []])
})

test('of two messages refused one after the other while a third is typed, neither is gone with the next that is sent', async () => {
  await say('first words')
  await enter()
  await say('second words')
  await enter()
  await say('third words')
  await refuse('Not from this browser.')
  await refuse('Not from this browser.')
  await enter()
  await tick()
  const { draftOf } = await import('./attach')
  expect(sent).toEqual(['first words', 'second words', 'third words'])
  expect(draftOf(KEY).failed?.text).toBe('first words\nsecond words')
})

test('a message on its way is said to be sent, and not to be kept here, in a browser whose clock is behind It’s', async () => {
  const { learnClock, serverNow } = await import('./lib')
  const { heldDelivery } = await import('./workspace-words')
  learnClock(Date.now() + 60_000)
  try {
    await say('please do this')
    await enter()
    expect(held.map((h) => heldDelivery(h as never, serverNow(), true))).toEqual([{ is: 'sending' }])
  } finally {
    learnClock(Date.now())
  }
})
