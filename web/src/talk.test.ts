// The strip under a page's bar: what the page's agent last said above the page, and the box a
// person types to it in. In a stand-in browser with a stand-in backend.
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const NOW = Date.now()
/** The page as the backend gives it, which each test may change before it is drawn. */
let page: Record<string, unknown>
/** What became of the last things done on the page, as the backend gives it. */
let recent: Record<string, unknown>[]
/** One of them: something typed that It has and nobody has taken yet. */
const action = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: 'it:message',
  at: Date.now(),
  delivery: 'pending',
  route: null,
  outcome: null,
  handedAt: null,
  parked: false,
  heldBack: null,
  ...over,
})
/** What the backend answers a typed message with: nothing, until the test lets it. */
let answer: { accept: (said: { actionId: string }) => void; refuse: (why: unknown) => void } | null
const messageMutation = vi.fn(
  (_fn: unknown, _args: Record<string, unknown>) =>
    new Promise<{ actionId: string }>((accept, refuse) => {
      answer = { accept, refuse }
    }),
)
const client = {
  mutation: (fn: unknown, args: Record<string, unknown>) =>
    getFunctionName(fn as never) === 'actions:replayGrant' ? Promise.resolve({ until: Date.now() + 6 * 86400_000 }) : messageMutation(fn, args),
  connectionState: () => ({ isWebSocketConnected: true }),
  subscribeToConnectionState: () => () => {},
}
vi.mock('convex/react', () => ({
  useAction: () => async () => ({ revoked: true }),
  useConvex: () => client,
  useMutation: () => async () => null,
  useQuery: (fn: unknown) => ({ 'artifacts:get': page, 'actions:forArtifact': recent })[getFunctionName(fn as never)],
}))
/** What the page's showing was last told to call when the person types in the page. */
const frame = vi.hoisted(() => ({ typed: undefined as (() => void) | undefined }))
vi.mock('./mount', () => ({
  Mount: () => null,
  Mounts: (props: { onTyped?: () => void }) => {
    frame.typed = props.onTyped
    return null
  },
  takeTyped: () => '',
  typedIn: () => '',
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const opener = () => [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith('Type to Claude Code'))!
const box = () => host.querySelector<HTMLTextAreaElement>('.page-talk-form textarea')
const send = () => host.querySelector<HTMLButtonElement>('.page-talk-send')!
const line = () => host.querySelector('.page-talk-said .page-talk-text')?.textContent ?? null
/** Each thing the person typed that the box shows, with where it is said to have got to. */
const mine = () =>
  [...host.querySelectorAll('.page-talk-mine')].map((p) => [p.querySelector('.page-talk-text')!.textContent, p.querySelector('small')?.textContent])
const escapeOn = (on: Element) => act(async () => void on.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
const tick = () => act(async () => new Promise<void>((r) => setTimeout(r, 0)))
/** The sentence of a call is in front of the person for as long as it takes to be seen, on a site that knows the backend's clock. */
async function sentenceSeen(): Promise<void> {
  const { learnClock, readClocks } = await import('./lib')
  const { SEEN_MS } = await import('./call')
  const asked = readClocks()
  await act(async () => void learnClock(Date.now(), { sent: asked, back: asked }))
  await act(() => new Promise<void>((r) => setTimeout(r, SEEN_MS + 100)))
}
/** Types into the box as a person does, so that the site hears of it. */
async function type(text: string) {
  const input = box()!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function shown() {
  const { PageView } = await import('./pages')
  const outbox = await import('./outbox')
  outbox.outboxBelongsTo('user-1', 'session-1')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement(PageView, { slug: 'plan', user: 'user-1', owner: true })))
}
async function drawnAgain() {
  const { PageView } = await import('./pages')
  await act(async () => root.render(createElement(PageView, { slug: 'plan', user: 'user-1', owner: true })))
}

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('it.display', 'a-display-key-000001')
  page = { id: 'page-1', slug: 'plan', title: 'Plan', version: 1, agent: 'claude-code', machine: 'the laptop', machineSeenAt: NOW, said: null }
  recent = []
  answer = null
  messageMutation.mockClear()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('the box a person types to a page’s agent in', () => {
  test('is closed until it is asked for, and sends what is typed as a message of the site’s own', async () => {
    await shown()
    expect(host.querySelector('.page-talk')).toBeNull()
    await act(async () => opener().click())
    expect(box()).not.toBeNull()
    expect(document.activeElement).toBe(box())
    expect(send().getAttribute('aria-disabled')).toBe('true')
    await type('make the board bigger')
    await act(async () => send().click())
    expect(messageMutation).toHaveBeenCalledTimes(1)
    const [fn, args] = messageMutation.mock.calls[0]!
    expect(getFunctionName(fn as never)).toBe('actions:message')
    expect(args).toMatchObject({ artifactId: 'page-1', displayKey: 'a-display-key-000001', text: 'make the board bigger' })
    expect(args.clientActionId).toMatch(/^typed-[0-9a-f]{24}$/)
    // On its way: it is not sent a second time by a second press
    expect(send().getAttribute('aria-disabled')).toBe('true')
    await act(async () => answer!.accept({ actionId: 'a1' }))
    expect(box()!.value).toBe('')
  })

  test('what is typed while a message is on its way is still in the box when that message has been taken', async () => {
    await shown()
    await act(async () => opener().click())
    await type('first message')
    await act(async () => send().click())
    await type('second message, typed while waiting')
    await act(async () => answer!.accept({ actionId: 'a1' }))
    expect(box()!.value).toBe('second message, typed while waiting')
    // And is a message of its own when it is sent
    await act(async () => send().click())
    expect(messageMutation.mock.calls.map((c) => c[1].text)).toEqual(['first message', 'second message, typed while waiting'])
    expect(messageMutation.mock.calls[1]![1].clientActionId).not.toBe(messageMutation.mock.calls[0]![1].clientActionId)
    await act(async () => answer!.accept({ actionId: 'a2' }))
    expect(box()!.value).toBe('')
  })

  test('a second message sent with Enter while the first is on its way is said above the box with it, and goes once the first has been taken', async () => {
    await shown()
    const enter = () => act(async () => void box()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    const said = () => messageMutation.mock.calls.map((c) => c[1].text)
    await act(async () => opener().click())
    await type('Add a soup')
    await enter()
    await type('And something sweet')
    await enter()
    expect(box()!.value).toBe('')
    // The bar says aloud what becomes of it, as of anything done on the page, and the box does not say it as well, nor that it went before it has
    expect([...host.querySelectorAll('.page-talk [role="status"]')].map((r) => r.textContent)).toEqual([''])
    expect(host.querySelector('.page-nav-said')!.textContent).toBe('Sending…')
    // On its way, a message is said to be, as in a workspace, and is not drawn as one that has not gone
    expect(mine()).toEqual([
      ['Add a soup', 'Sending…'],
      ['And something sweet', 'Sending…'],
    ])
    expect(host.querySelector('.page-talk-mine--held')).toBeNull()
    expect(said()).toEqual(['Add a soup'])
    await act(async () => answer!.accept({ actionId: 'a1' }))
    await tick()
    expect(mine()).toEqual([
      ['Add a soup', 'Sent'],
      ['And something sweet', 'Sending…'],
    ])
    expect(said()).toEqual(['Add a soup', 'And something sweet'])
    await act(async () => answer!.accept({ actionId: 'a2' }))
    await tick()
    expect(mine()).toEqual([
      ['Add a soup', 'Sent'],
      ['And something sweet', 'Sent'],
    ])
    expect([...host.querySelectorAll('.page-talk [role="status"]')].map((r) => r.textContent)).toEqual([''])
  })

  test('one It does not take yet is not put back in the box, and is said to wait, and why, until it goes by itself', async () => {
    await shown()
    await act(async () => opener().click())
    await type('Add a soup')
    await act(async () => send().click())
    await act(async () => answer!.refuse(new ConvexError({ code: 'unavailable', message: 'Not now.' })))
    expect(box()!.value).toBe('')
    expect(host.querySelector('.page-talk-mine--held')?.textContent).toBe('You: Add a soupNot sent yet. Not now. It goes by itself once it can')
    expect(host.querySelector('.page-talk .error')).toBeNull()
    const id = messageMutation.mock.calls[0]![1].clientActionId
    await tick()
    await act(async () => answer!.accept({ actionId: 'a1' }))
    await tick()
    expect(messageMutation.mock.calls.map((c) => c[1].clientActionId)).toEqual([id, id])
    // Gone by itself, it is among what was sent
    expect(host.querySelector('.page-talk-mine--held')).toBeNull()
    expect(mine()).toEqual([['Add a soup', 'Sent']])
  })

  test('a draft edited away and back to the words on their way stays in the box and is sent as a message of its own', async () => {
    await shown()
    await act(async () => opener().click())
    await type('please try again')
    await act(async () => send().click())
    await type('another draft')
    await type('please try again')
    await act(async () => answer!.accept({ actionId: 'a1' }))
    expect(messageMutation.mock.calls.map((c) => c[1].text)).toEqual(['please try again'])
    expect(box()!.value).toBe('please try again')
    await act(async () => send().click())
    expect(messageMutation.mock.calls.map((c) => c[1].text)).toEqual(['please try again', 'please try again'])
    expect(messageMutation.mock.calls[1]![1].clientActionId).not.toBe(messageMutation.mock.calls[0]![1].clientActionId)
    await act(async () => answer!.accept({ actionId: 'a2' }))
    expect(box()!.value).toBe('')
  })

  test('a message is saved before sending, and automatic recovery waits for confirmation', async () => {
    vi.useFakeTimers()
    try {
      await shown()
      const outbox = await import('./outbox')
      const status = () => host.querySelector('.status')?.textContent ?? null
      await act(async () => opener().click())
      await type('are you there')
      expect(outbox.anyUnsaved()).toBe(false)
      await act(async () => send().click())
      expect(status()).toBe('Sending…')
      expect(outbox.anyUnsaved()).toBe(true)
      // A few seconds on with no answer, as when It cannot be reached, it is not said to be on its way
      await act(async () => void (await vi.advanceTimersByTimeAsync(4100)))
      expect(status()).toBe('Saved on this browser, not sent yet')
      // Said above the box, which is empty for the next message: what is typed now is not written onto this one
      expect(box()!.value).toBe('')
      expect(host.querySelector('.page-talk-mine--held')?.textContent).toBe('You: are you thereSaved on this browser, and sent when It is back')
      await type('and the next')
      await act(async () => answer!.accept({ actionId: 'a1' }))
      expect(box()!.value).toBe('and the next')
      expect(messageMutation.mock.calls.map((c) => c[1].text)).toEqual(['are you there'])
      expect(outbox.anyUnsaved()).toBe(false)
      expect(status()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  test('keeps refused words and sends a deliberate new attempt under a new id', async () => {
    await shown()
    await act(async () => opener().click())
    await type('hello')
    await act(async () => send().click())
    const first = messageMutation.mock.calls[0]![1].clientActionId
    await act(async () => answer!.refuse(new ConvexError({ code: 'invalid', message: 'That message was refused.' })))
    expect(box()!.value).toBe('hello')
    expect(host.querySelector('.page-talk .error')?.textContent).toBe('That message was refused.')
    // They are in the box, and not also among what was sent
    expect(mine()).toEqual([])
    await act(async () => send().click())
    expect(messageMutation.mock.calls[1]![1].clientActionId).not.toBe(first)
    await act(async () => answer!.accept({ actionId: 'a1' }))
    // The next thing typed is another message
    await type('again')
    await act(async () => send().click())
    expect(messageMutation.mock.calls[2]![1].clientActionId).not.toBe(first)
  })

  test('words It refuses this browser for good, as a workspace’s agent refuses a screen’s, are said to be refused and not to wait', async () => {
    await shown()
    const outbox = await import('./outbox')
    await act(async () => opener().click())
    await type('from the television')
    await act(async () => send().click())
    const why = 'Only a browser paired as yours can type to a workspace’s agent.'
    await act(async () => answer!.refuse(new ConvexError({ code: 'forbidden', message: why })))
    expect(host.querySelector('.page-talk .error')?.textContent).toBe(why)
    expect(outbox.unsent('user-1', 'page-1')).toBe(0)
    expect(host.querySelector('.status')?.textContent ?? null).toBeNull()
  })

  test.each([false, true])('a message saved by another tab is readable without replacing local edits: %s', async (edited) => {
    await shown()
    await act(async () => opener().click())
    if (edited) await type('My local draft')
    const key = 'it.outbox.user-1.page-1.typed-other'
    localStorage.setItem(
      key,
      JSON.stringify({
        user: 'user-1',
        artifactId: 'page-1',
        at: Date.now(),
        format: 2,
        session: 'session-1',
        envelope: { clientActionId: 'typed-other' },
        operation: { kind: 'message', text: 'Saved in another tab' },
        refused: 'Refused elsewhere',
      }),
    )
    await act(async () => void window.dispatchEvent(new StorageEvent('storage', { key })))
    expect(box()!.value).toBe(edited ? 'My local draft' : 'Saved in another tab')
    if (edited) expect(host.textContent).toContain('Saved in another tab')
    // Why it was refused is said once: beside the words where they are in the box, and with them above it where they are not
    const seen = host.cloneNode(true) as HTMLElement
    for (const aloud of seen.querySelectorAll('.sr-only')) aloud.remove()
    expect(seen.textContent!.split('Refused elsewhere')).toHaveLength(2)
    expect(host.querySelector('.page-talk .error')?.textContent).toBe(edited ? undefined : 'Refused elsewhere')
    expect(send().getAttribute('aria-disabled')).toBe(null)
    localStorage.removeItem(key)
    await act(async () => void window.dispatchEvent(new StorageEvent('storage', { key })))
    expect(box()!.value).toBe(edited ? 'My local draft' : '')
  })

  test('closes on Escape from its own buttons as from the box, and the page stays where it is', async () => {
    await shown()
    await act(async () => opener().click())
    history.replaceState(null, '', '/p/plan')
    const close = host.querySelector<HTMLButtonElement>('.page-talk-close')!
    close.focus()
    await act(async () => void close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    await tick()
    expect(box()).toBeNull()
    expect(location.pathname).toBe('/p/plan')
  })

  test('the keys of an input method are its own: neither the Enter that takes a word sends the message, nor its Escape closes the box or leaves the page', async () => {
    await shown()
    await act(async () => opener().click())
    history.replaceState(null, '', '/p/plan')
    await type('スープ')
    // As most browsers say it, and as Safari says the Enter that ended a word
    for (const own of [{ isComposing: true }, { keyCode: 229 }])
      for (const key of ['Enter', 'Escape'])
        await act(async () => void box()!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...own })))
    await tick()
    expect([box()?.value, messageMutation.mock.calls.length, location.pathname]).toEqual(['スープ', 0, '/p/plan'])
  })

  test('closes on Escape, which does not leave the page from there', async () => {
    await shown()
    await act(async () => opener().click())
    history.replaceState(null, '', '/p/plan')
    await act(async () => void box()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    await tick()
    expect(box()).toBeNull()
    expect(location.pathname).toBe('/p/plan')
  })

  test('sent with the button, the keyboard is back in the box, and Escape closes the box from anywhere on the site’s part', async () => {
    await shown()
    history.replaceState(null, '', '/p/plan')
    await act(async () => opener().click())
    await type('make the board bigger')
    send().focus()
    await act(async () => send().click())
    expect(document.activeElement).toBe(box())
    // On nothing, as after a press on the words
    box()!.blur()
    await escapeOn(document.body)
    expect([box(), location.pathname]).toEqual([null, '/p/plan'])
    // And on another button of the bar
    await act(async () => opener().click())
    const link = host.querySelector<HTMLButtonElement>('.page-nav button[aria-label="Copy link"]')!
    link.focus()
    await escapeOn(link)
    expect([box(), location.pathname]).toEqual([null, '/p/plan'])
  })

  test('says where each message has got to in a workspace’s words, once It has it', async () => {
    page = { ...page, wakeFailed: null, stoppedAt: null }
    await shown()
    await act(async () => opener().click())
    await type('make the board bigger')
    await act(async () => send().click())
    await act(async () => answer!.accept({ actionId: 'a1' }))
    const stands = async (over: Record<string, unknown>) => {
      recent = [action('a1', over)]
      await drawnAgain()
      return mine()[0]![1]
    }
    const long = { at: Date.now() - 60_000 }
    expect(await stands({})).toBe('Sent')
    expect(await stands(long)).toBe('Waits until Claude Code can listen')
    expect(await stands({ parked: true })).toBe('Waits until Claude Code can listen')
    expect(await stands({ delivery: 'leased' })).toBe('Sent')
    expect(await stands({ delivery: 'handed_off', handedAt: Date.now() })).toBe('With Claude Code')
    expect(await stands({ delivery: 'handed_off', route: 'stopped' })).toBe('Not given to Claude Code: you stopped it first')
    // The agent is at work on something else
    page = { ...page, turn: { since: NOW, endedAt: null } }
    expect(await stands(long)).toBe('Sent. Claude Code is busy, and gets it when it is free')
    // Whose agent app is not known, it has no name to be called by
    page = { ...page, agent: null }
    expect(await stands(long)).toBe('Sent. Your agent is busy, and gets it when it is free')
    expect(await stands({ delivery: 'handed_off' })).toBe('With your agent')
  })

  test('what was sent is there again when the page is shown again in the tab, the last five of it, and goes when the browser lets go of what it keeps for the person', async () => {
    await shown()
    await act(async () => opener().click())
    for (const [i, words] of ['one', 'two', 'three', 'four', 'five', 'six'].entries()) {
      await type(words)
      await act(async () => send().click())
      await act(async () => answer!.accept({ actionId: `a${i + 1}` }))
      await tick()
    }
    await act(async () => root.unmount())
    root = createRoot(host)
    recent = [action('a6', { delivery: 'handed_off', handedAt: Date.now() })]
    await drawnAgain()
    await act(async () => opener().click())
    expect(mine()).toEqual([
      ['two', 'Sent'],
      ['three', 'Sent'],
      ['four', 'Sent'],
      ['five', 'Sent'],
      ['six', 'With Claude Code'],
    ])
    const { forgetAll } = await import('./lib')
    await act(async () => forgetAll('user-1'))
    expect(mine()).toEqual([])
  })

  test('says of a file that is dropped or pasted that it cannot go from here, and leaves none to the browser, which would open it in a tab of its own', async () => {
    const error = () => host.querySelector('.page-talk .error')?.textContent ?? null
    const given = (kind: string, name: string, value: unknown) => Object.defineProperty(new Event(kind, { bubbles: true, cancelable: true }), name, { value })
    const file = new File(['x'], 'bed.png', { type: 'image/png' })
    await shown()
    await act(async () => opener().click())
    for (const e of [
      given('drop', 'dataTransfer', { types: ['Files'], files: [file], items: [] }),
      given('paste', 'clipboardData', { files: [file], getData: () => '' }),
    ]) {
      await act(async () => void box()!.dispatchEvent(e))
      expect([e.defaultPrevented, error()]).toEqual([true, 'A file cannot go with what you type here. Start something new on Pages to send one with it.'])
      await type(`${box()!.value}a`)
      expect(error()).toBeNull()
    }
    const words = given('paste', 'clipboardData', { files: [], getData: () => 'words' })
    await act(async () => void box()!.dispatchEvent(words))
    expect([words.defaultPrevented, error()]).toEqual([false, null])
  })

  test('is said by the bubble to be there while it is closed, to the eye and to a screen reader, and not once it was sent', async () => {
    const bubble = () => host.querySelector('.talk-btn')!
    const said = () => [bubble().getAttribute('aria-label'), bubble().querySelector('.talk-draft') !== null]
    await shown()
    expect(said()).toEqual(['Type to Claude Code', false])
    await act(async () => opener().click())
    await type('Make it b')
    expect(said()).toEqual(['Type to Claude Code', false])
    await escapeOn(box()!)
    expect(said()).toEqual(['Type to Claude Code, a draft is kept', true])
    await act(async () => (bubble() as HTMLButtonElement).click())
    await type('')
    await escapeOn(box()!)
    expect(said()).toEqual(['Type to Claude Code', false])
  })

  test('what went by itself after the tab was loaded again, or from another tab, says under it where it has got to, and goes on saying that it was sent', async () => {
    // As the tab is after a reload: the words are kept with the id they were sent under, and not what It made of them
    const { changeDraft, draftOf } = await import('./attach')
    changeDraft('page user-1 page-1', (d) => ({ ...d, sent: [{ id: 'typed-1', text: 'No fish, please', at: NOW }] }))
    recent = [action('a9', { typedAs: 'typed-1', delivery: 'handed_off', handedAt: Date.now() }), action('a8', { typedAs: 'typed-0' })]
    await shown()
    await act(async () => opener().click())
    expect(mine()).toEqual([['No fish, please', 'With Claude Code']])
    // It is kept with the words, so that more done on the page since, or another reload, takes nothing from it
    expect(draftOf('page user-1 page-1').sent).toMatchObject([{ id: 'typed-1', actionId: 'a9' }])
    recent = []
    await drawnAgain()
    expect(mine()).toEqual([['No fish, please', 'Sent']])
  })

  test('is by the agent app’s own mark and not a letter, and what is typed and said runs the way its language does', async () => {
    page = { ...page, said: { text: 'שלום', at: NOW - 60_000 } }
    await shown()
    expect(host.querySelector('.page-talk-avatar svg.amark')).not.toBeNull()
    expect(host.querySelector('.page-talk-avatar')!.textContent).toBe('')
    await act(async () => opener().click())
    expect(host.querySelector('.page-talk-head .page-talk-avatar svg.amark')).not.toBeNull()
    await type('אפשר ביום ראשון?')
    await act(async () => send().click())
    expect([...host.querySelectorAll('.page-talk-text, .page-talk-box')].map((e) => e.getAttribute('dir'))).toEqual(['auto', 'auto', 'auto'])
  })

  test('closed with Escape, it leaves the keyboard on the button that opened it', async () => {
    await shown()
    await act(async () => opener().click())
    expect(document.activeElement).toBe(box())
    await act(async () => void box()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(box()).toBeNull()
    expect(document.activeElement).toBe(opener())
  })

  test('what was typed and not sent is in the box again when the page is shown again in the tab, and words kept in this browser never take its place', async () => {
    await shown()
    await act(async () => opener().click())
    await type('Please split the rent line into two')
    // The page goes, as when another page is brought up over it, and comes back
    await act(async () => root.unmount())
    root = createRoot(host)
    await drawnAgain()
    await act(async () => opener().click())
    expect(box()!.value).toBe('Please split the rent line into two')
    // A message this browser still keeps for the page is shown beside it, and is not put over it
    const key = 'it.outbox.user-1.page-1.typed-kept'
    localStorage.setItem(
      key,
      JSON.stringify({
        user: 'user-1',
        artifactId: 'page-1',
        at: Date.now(),
        format: 2,
        session: 'session-1',
        envelope: { clientActionId: 'typed-kept' },
        operation: { kind: 'message', text: 'An older message' },
      }),
    )
    await act(async () => root.unmount())
    root = createRoot(host)
    await drawnAgain()
    await act(async () => opener().click())
    expect(box()!.value).toBe('Please split the rent line into two')
    expect(host.querySelector('.page-talk-mine--held')?.textContent).toContain('An older message')
    localStorage.removeItem(key)
    await act(async () => void window.dispatchEvent(new StorageEvent('storage', { key })))
    expect(box()!.value).toBe('Please split the rent line into two')
    // And it goes when the browser lets go of what it keeps for the person
    const { forgetAll } = await import('./lib')
    await act(async () => forgetAll('user-1'))
    expect(box()!.value).toBe('')
  })

  test('what was typed to the agent of a page deleted while it was shown is offered to copy, in the word that says so', async () => {
    await shown()
    await act(async () => opener().click())
    await type('Please split the rent line')
    const { sayDeleted } = await import('./pages')
    const { Toasts } = await import('./notifications')
    const said = document.body.appendChild(document.createElement('div'))
    const toasts = createRoot(said)
    await act(async () => toasts.render(createElement(Toasts)))
    const written: string[] = []
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => void written.push(t) }, configurable: true })
    // And what was sent while It could not be reached, which waits in this browser and goes to nobody now
    localStorage.setItem(
      'it.outbox.user-1.page-1.typed-waits',
      JSON.stringify({
        user: 'user-1',
        artifactId: 'page-1',
        at: Date.now(),
        format: 2,
        session: 'session-1',
        envelope: { clientActionId: 'typed-waits' },
        operation: { kind: 'message', text: 'Please add the night ferry' },
      }),
    )
    await act(async () => sayDeleted('plan'))
    expect(said.querySelector('.toast-text')?.textContent).toBe('“Plan” was deleted.')
    await act(async () => said.querySelector<HTMLButtonElement>('.toast-own-act')!.click())
    expect(written).toEqual(['Please add the night ferry\n\nPlease split the rent line'])
    expect(localStorage.getItem('it.outbox.user-1.page-1.typed-waits')).toBeNull()
    // And is kept in the tab no longer
    const { draftOf } = await import('./attach')
    expect(draftOf('page user-1 page-1').text).toBe('')
    await act(async () => toasts.unmount())
    said.remove()
  })

  test('what It refused and was typed over since is offered to copy with the rest as the page is deleted, and words that are in the box to be mended are offered once', async () => {
    await shown()
    const { changeDraft, draftOf } = await import('./attach')
    const { sayDeleted } = await import('./pages')
    const { Toasts } = await import('./notifications')
    const said = document.body.appendChild(document.createElement('div'))
    const toasts = createRoot(said)
    await act(async () => toasts.render(createElement(Toasts)))
    const written: string[] = []
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => void written.push(t) }, configurable: true })
    await act(async () => opener().click())
    await type('Please split the rent line')
    await act(async () => send().click())
    await act(async () => answer!.refuse(new ConvexError({ code: 'invalid', message: 'That message was refused.' })))
    expect(box()!.value).toBe('Please split the rent line')
    await act(async () => changeDraft('page user-1 page-1', (d) => ({ ...d, failed: { text: 'Please add the night ferry', files: [] } })))
    expect(host.querySelector('.ws-box-failed')?.textContent).toContain('Please add the night ferry')
    await act(async () => sayDeleted('plan'))
    await act(async () => said.querySelector<HTMLButtonElement>('.toast-own-act')!.click())
    expect(written).toEqual(['Please split the rent line\n\nPlease add the night ferry'])
    expect(draftOf('page user-1 page-1').failed).toBeNull()
    await act(async () => toasts.unmount())
    said.remove()
  })

  test('words It refused that are in the box as the page is opened again are sent from there, and not also kept beside it as not sent', async () => {
    await shown()
    await act(async () => opener().click())
    await type('hello')
    await act(async () => send().click())
    await act(async () => answer!.refuse(new ConvexError({ code: 'invalid', message: 'That message was refused.' })))
    await act(async () => root.unmount())
    root = createRoot(host)
    await drawnAgain()
    await act(async () => opener().click())
    expect(box()!.value).toBe('hello')
    await act(async () => send().click())
    await act(async () => answer!.accept({ actionId: 'a1' }))
    await tick()
    expect(messageMutation.mock.calls.map((c) => c[1].text)).toEqual(['hello', 'hello'])
    expect(host.querySelector('.ws-box-failed')?.textContent ?? null).toBeNull()
    expect(mine()).toEqual([['hello', 'Sent']])
  })

  test('what waits for a machine that is off says so, as the bar does', async () => {
    page = { ...page, machineSeenAt: NOW - 3_600_000, wakeFailed: null, stoppedAt: null, pending: 1 }
    const { changeDraft } = await import('./attach')
    changeDraft('page user-1 page-1', (d) => ({ ...d, sent: [{ id: 'typed-1', text: 'No fish, please', at: NOW - 60_000, actionId: 'a1' }] }))
    recent = [action('a1', { at: NOW - 60_000 })]
    await shown()
    await act(async () => opener().click())
    expect(host.querySelector('.page-nav-said')!.textContent).toBe('Waiting for the laptop to come online')
    expect(mine()).toEqual([['No fish, please', 'Waits until the laptop is on']])
    // Whether the agent It reopened there is still at work is not known then, and it is not said to be busy
    page = { ...page, run: { identity: 'r1', stopping: false, note: null } }
    await drawnAgain()
    expect(host.querySelector('.page-nav-said')!.textContent).toContain('the laptop is not answering')
    expect(mine()).toEqual([['No fish, please', 'Waits until the laptop is on']])
  })

  test('a page a workspace shows is said to have changed, and to have been deleted, by the name its bar has for it, which is the workspace’s', async () => {
    const { PageView, sayDeleted } = await import('./pages')
    const { Toasts } = await import('./notifications')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const shows = { slug: 'plan', user: 'user-1', owner: false, name: 'A week in Lisbon', face: true }
    const draw = () => act(async () => root.render([createElement(PageView, { ...shows, key: 'page' }), createElement(Toasts, { key: 'said' })]))
    await draw()
    expect(host.querySelector('.page-nav-title')!.textContent).toBe('A week in Lisbon')
    page = { ...page, version: 2 }
    await draw()
    expect([...host.querySelectorAll('.page-view > [role="status"]')].map((r) => r.textContent)).toContain('A week in Lisbon was changed')
    await act(async () => sayDeleted('plan'))
    expect(host.querySelector('.toast-text')!.textContent).toBe('The page of “A week in Lisbon” was deleted.')
  })

  test('what was typed to the agent of a page that is there no more is kept in the tab no longer, but for the page on the screen, which offers it to be copied', async () => {
    const { changeDraft, draftOf } = await import('./attach')
    const { dropGoneDrafts, wasShown } = await import('./pages')
    const keys = ['page user-1 gone', 'page user-1 there', 'page user-1 on-screen', 'it:new', 'page user-2 theirs']
    for (const key of keys) changeDraft(key, (d) => ({ ...d, text: 'Words' }))
    wasShown.set('on-screen', { id: 'on-screen', title: 'On the screen', user: 'user-1' })
    history.replaceState(null, '', '/p/on-screen')
    try {
      dropGoneDrafts('user-1', [{ id: 'there' }])
      expect(keys.filter((key) => draftOf(key).text)).toEqual(keys.slice(1))
    } finally {
      history.replaceState(null, '', '/')
    }
  })

  test('more than a message takes is kept whole, said to be too long, and not sent until it is shortened', async () => {
    await shown()
    await act(async () => opener().click())
    const log = `${'worker 62 processed batch 43\n'.repeat(220)}ERROR: the disk is full`
    await type(log)
    expect(box()!.value).toBe(log)
    expect(box()!.maxLength).toBe(-1)
    expect(send().getAttribute('aria-disabled')).toBe('true')
    expect(host.querySelector('.page-talk-form .page-talk-long')?.textContent).toBe(
      `This is ${log.length.toLocaleString('en')} characters, and a message is at most 4,000. Shorten it to send it.`,
    )
    await act(async () => void box()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    expect(messageMutation).not.toHaveBeenCalled()
    await type(log.slice(-3000))
    expect(host.querySelector('.page-talk-form [role="alert"]')).toBeNull()
    await act(async () => send().click())
    expect(messageMutation.mock.calls.map((c) => c[1].text)).toEqual([log.slice(-3000)])
  })

  test('where a finger is used, closes on Back, which leaves the page only once it is closed', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(pointer: coarse)', addEventListener() {}, removeEventListener() {} }))
    const back = () =>
      act(async () => {
        history.back()
        await new Promise((r) => setTimeout(r, 40))
      })
    try {
      history.replaceState(null, '', '/')
      history.pushState(null, '', '/p/plan')
      await shown()
      await act(async () => opener().click())
      expect(box()).not.toBeNull()
      await back()
      expect([box(), location.pathname]).toEqual([null, '/p/plan'])
      await back()
      expect(location.pathname).toBe('/')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test('what was sent stays above the answer the agent says next, one under the other', async () => {
    await shown()
    await act(async () => opener().click())
    await type('Which column is the total?')
    await act(async () => send().click())
    await act(async () => answer!.accept({ actionId: 'a1' }))
    page = { ...page, said: { text: 'The last one, F.', at: Date.now() + 1 } }
    await drawnAgain()
    const thread = [...host.querySelectorAll('.page-talk-thread .page-talk-text')].map((t) => t.textContent)
    expect(thread).toEqual(['Which column is the total?', 'The last one, F.'])
    // What is sent next is under it, and what was sent before stays
    await new Promise((r) => setTimeout(r, 5))
    await type('And the first?')
    await act(async () => send().click())
    await act(async () => answer!.accept({ actionId: 'a2' }))
    expect([...host.querySelectorAll('.page-talk-thread .page-talk-text')].map((t) => t.textContent)).toEqual([
      'Which column is the total?',
      'The last one, F.',
      'And the first?',
    ])
  })

  test('is not offered on a page that has nothing published', async () => {
    page = { ...page, version: null }
    await shown()
    expect(opener()).toBeUndefined()
  })
})

describe('what a page’s agent said above the page', () => {
  test('is shown by itself while it is new, and stays away once it was dismissed', async () => {
    page = { ...page, said: { text: 'Bigger now.', at: NOW - 60_000 } }
    await shown()
    expect(line()).toBe('Bigger now.')
    expect(box()).toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>('.page-talk-x')!.click())
    expect(host.querySelector('.page-talk')).toBeNull()
    // The next thing it says is another line
    page = { ...page, said: { text: 'And centred.', at: NOW } }
    await drawnAgain()
    expect(line()).toBe('And centred.')
  })

  test('one that was dismissed is not brought back by opening the box, nor by drawing the page again in that tab', async () => {
    page = { ...page, said: { text: 'Bigger now.', at: NOW - 60_000 } }
    await shown()
    await act(async () => host.querySelector<HTMLButtonElement>('.page-talk-x')!.click())
    await act(async () => opener().click())
    expect(box()).not.toBeNull()
    expect(line()).toBeNull()
    await act(async () => root.unmount())
    host.remove()
    await shown()
    expect(host.querySelector('.page-talk')).toBeNull()
  })

  test('comes out of the bubble with a way to answer it, which opens the box with the keyboard in it', async () => {
    page = { ...page, said: { text: 'Bigger now.', at: NOW - 60_000 } }
    await shown()
    expect(host.querySelector('.page-talk--peek')).not.toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>('.page-talk-reply')!.click())
    expect(box()).not.toBeNull()
    expect(document.activeElement).toBe(box())
    expect(line()).toBe('Bigger now.')
  })

  test('has the site’s cover over it as it comes, which takes a press meant for the page that was there, and goes once it has stayed a moment', async () => {
    page = { ...page, said: { text: 'Bigger now.', at: NOW - 60_000 } }
    await shown()
    const cover = () => host.querySelector('.page-talk--peek .note-shield')
    expect(cover()).not.toBeNull()
    // The keyboard stays where it was
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    await act(async () => void cover()!.dispatchEvent(press))
    expect([press.defaultPrevented, box()]).toEqual([true, null])
    await vi.waitFor(() => expect(cover()).toBeNull(), 3000)
    expect(host.querySelector('.page-talk-reply')).not.toBeNull()
  })

  test('goes back into the bubble on Escape with the keyboard on the bar, as from within it, and the page stays; the next Escape goes back', async () => {
    page = { ...page, said: { text: 'Bigger now.', at: NOW - 60_000 } }
    history.replaceState(null, '', '/p/plan')
    await shown()
    const link = host.querySelector<HTMLButtonElement>('.page-nav button[aria-label="Copy link"]')!
    link.focus()
    const taken: boolean[] = []
    const pressEscape = () =>
      act(async () => void taken.push(!link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))))
    await pressEscape()
    // It is said to be taken: between two listeners a browser draws what the first changed, and the page's own would find no line there, and leave
    expect(taken).toEqual([true])
    expect(host.querySelector('.page-talk--peek')).toBeNull()
    expect(host.querySelector<HTMLButtonElement>('.talk-btn')!.getAttribute('data-waiting')).toBe('true')
    expect(location.pathname).toBe('/p/plan')
    await pressEscape()
    expect(location.pathname).toBe('/')
  })

  test('waits in the bubble while the agent has a call open for the page, which comes first', async () => {
    page = {
      ...page,
      said: { text: 'Bigger now.', at: NOW - 60_000 },
      call: { id: 'call1', sentence: 'May I delete the 312 files?', at: NOW - 30_000, framed: false },
    }
    await shown()
    expect(host.querySelector('.page-call')).not.toBeNull()
    expect(host.querySelector('.page-talk--peek')).toBeNull()
    const bubble = host.querySelector<HTMLButtonElement>('.talk-btn')!
    expect([bubble.getAttribute('data-waiting'), bubble.getAttribute('aria-label')]).toEqual(['true', 'Type to Claude Code, a new line waits'])
    await act(async () => bubble.click())
    expect(line()).toBe('Bigger now.')
  })

  test('waits in the bubble as well while the sentence of a call that has ended is kept under the bar, until it is put away', async () => {
    page = { ...page, call: null }
    await shown()
    // Said aloud as it comes, from a region that was there before it, and once
    const aloud = () => [...host.querySelectorAll('.page-view > [role="status"]')].slice(0, 1).map((r) => r.textContent)
    const region = host.querySelector('.page-view > .sr-only[role="status"]')
    expect(aloud()).toEqual([''])
    page = { ...page, call: { id: 'call1', sentence: 'The report is ready', at: NOW, framed: false } }
    await drawnAgain()
    await sentenceSeen()
    page = { ...page, call: null }
    await drawnAgain()
    expect(host.querySelector('.call-seen')!.textContent).toBe('The report is ready')
    expect(aloud()).toEqual(['Needs you. The report is ready'])
    expect(host.querySelector('.page-view > .sr-only[role="status"]')).toBe(region)
    page = { ...page, said: { text: 'Bigger now.', at: NOW } }
    await drawnAgain()
    const bubble = host.querySelector<HTMLButtonElement>('.talk-btn')!
    expect([host.querySelector('.page-talk--peek'), bubble.getAttribute('data-waiting')]).toEqual([null, 'true'])
    await act(async () => host.querySelector<HTMLButtonElement>('.call-seen .call-away')!.click())
    page = { ...page, said: { text: 'And blue.', at: NOW + 1000 } }
    await drawnAgain()
    expect(host.querySelector('.page-talk--peek .page-talk-text')!.textContent).toBe('And blue.')
  })

  test('goes back into the bubble once the person turns to the page, and is there when the box is opened', async () => {
    page = { ...page, said: { text: 'Bigger now.', at: NOW - 60_000 } }
    await shown()
    expect(line()).toBe('Bigger now.')
    // The page's frame takes the focus, as it does when the person clicks or types in the page
    const frame = document.body.appendChild(document.createElement('iframe'))
    try {
      frame.focus()
      await act(async () => void window.dispatchEvent(new Event('blur')))
      expect(line()).toBeNull()
      expect(host.querySelector('.page-talk--tucked')).not.toBeNull()
      // The bubble says, in its name too, that a line waits in it
      const waiting = [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Type to Claude Code, a new line waits')!
      expect(waiting).toBeDefined()
      // Not put away for good: the box has it
      await act(async () => waiting.click())
      expect(line()).toBe('Bigger now.')
      // Read there, it does not wait any more once the box is closed, nor come out over the page
      const named = () => [...host.querySelectorAll('button')].filter((b) => b.getAttribute('aria-label')?.includes('a new line waits')).length
      expect(named()).toBe(0)
      await act(async () => opener().click())
      expect([box(), line(), named(), host.querySelectorAll('[data-waiting]').length]).toEqual([null, null, 0, 0])
      // The next line is another: it comes out, and waits in its turn
      page = { ...page, said: { text: 'And blue.', at: NOW - 30_000 } }
      await drawnAgain()
      expect(line()).toBe('And blue.')
      frame.focus()
      await act(async () => void window.dispatchEvent(new Event('blur')))
      expect([line(), named()]).toEqual([null, 1])
    } finally {
      frame.remove()
    }
  })

  test('goes back into the bubble once the person types in the page, where the page held the keyboard already as it came and no blur is to come', async () => {
    page = { ...page, said: { text: 'Bigger now.', at: NOW - 60_000 } }
    await shown()
    expect(line()).toBe('Bigger now.')
    await act(async () => frame.typed?.())
    expect(line()).toBeNull()
    expect(host.querySelector('.page-talk--tucked')).not.toBeNull()
  })

  test('is not brought up by itself long after, and is there for whoever opens the box', async () => {
    page = { ...page, said: { text: 'Yesterday’s answer.', at: NOW - 24 * 3_600_000 } }
    await shown()
    expect(host.querySelector('.page-talk')).toBeNull()
    await act(async () => opener().click())
    expect(line()).toBe('Yesterday’s answer.')
  })
})

describe('above a page of a workspace’s conversation', () => {
  /** The page drawn for the owner's browser or for a paired screen, with its agent at work and a line of its own above it. */
  async function drawnFor(owner: boolean) {
    page = { ...page, workspace: 'ws-garden', run: { identity: 'run-1', since: NOW, stopping: false }, said: { text: 'Bigger now.', at: NOW - 1000 } }
    const { PageView } = await import('./pages')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root.render(createElement(PageView, { slug: 'plan', user: 'user-1', owner })))
  }
  const named = (label: string) => [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label)

  test('a screen is shown the agent’s words and that it works, and is offered neither a box to type to it nor Stop', async () => {
    await drawnFor(false)
    expect(host.querySelector('.working')?.textContent).toContain('Working')
    expect(host.querySelector('.working-stop')).toBeNull()
    expect(line()).toBe('Bigger now.')
    expect(host.querySelector('.page-talk-reply')).toBeNull()
    expect(named('Type to Claude Code')).toBeUndefined()
    await act(async () => named('What Claude Code said')!.click())
    expect(line()).toBe('Bigger now.')
    expect(box()).toBeNull()
    expect(host.querySelector('.page-talk-hint')?.textContent).toContain('typed to from a browser paired as yours')
  })

  test('the owner’s own browser is offered both, as above any page', async () => {
    await drawnFor(true)
    expect(host.querySelector('.working-stop')).not.toBeNull()
    expect(host.querySelector('.page-talk-reply')).not.toBeNull()
    await act(async () => opener().click())
    expect(box()).not.toBeNull()
    // The button, what it opens and the box in it are said in the same words
    expect([host.querySelector('.page-talk--open')!.getAttribute('aria-label'), box()!.getAttribute('aria-label'), box()!.placeholder]).toEqual([
      'Type to Claude Code',
      'Type to Claude Code',
      'Type to Claude Code…',
    ])
  })
})
