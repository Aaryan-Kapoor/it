// The seat as the workspace's view draws it, in a stand-in browser: while it settles after a
// change of where or how it is drawn, the site's shield covers it and nothing pressed or typed
// there reaches its controls; what is being typed to the workspace is one draft, which outlives
// every way the seat is drawn; and words that could not be sent never take the place of what was
// typed since.
import type { WorkspaceFacts } from '@it/protocol'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('convex/react', () => ({
  useConvex: () => ({}),
  useMutation: () => async () => ({}),
  useAction: () => async () => ({}),
  useQuery: () => undefined,
}))
vi.mock('./recording', () => ({ MediaBar: () => null, MediaAllowed: () => null }))
vi.mock('./notifications', () => ({ Bell: () => null, say: () => {} }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const NOW = Date.now()
const FACTS: WorkspaceFacts = {
  start: 'handed_off',
  startStopped: false,
  bound: true,
  via: null,
  run: { since: NOW - 60_000, stopping: false },
  turn: null,
  ended: null,
  stoppedAt: null,
  machine: { seenAt: NOW - 1000, off: false, revoked: false },
}
const ASK = {
  id: 'ask1',
  question: 'May I write the cleaned rows?',
  detail: null,
  code: null,
  options: [{ value: 'write', label: 'Write it', primary: true }],
  at: NOW,
}
const W = {
  key: 'wseatviewaaaaaaaaaaa',
  title: 'Q4 numbers',
  harness: 'claude-code',
  via: null,
  machine: { id: 'm1', name: 'studio' },
  folder: 'money',
  folderPath: '/home/sam/notes/money',
  mode: null,
  status: 'idle' as const,
  failure: null,
  stopping: false,
  facts: FACTS,
  said: null,
  doing: null,
  doings: [],
  asking: true,
  waitsOn: 'ask' as const,
  ask: ASK,
  pinned: false,
  milestones: { asked: NOW, claimed: NOW, began: NOW, bound: NOW, heard: NOW, ended: null },
  face: { slug: 'q4', title: 'Q4 numbers', version: 1 },
  bound: true,
  conversation: null,
  machineSeenAt: NOW,
  machineGone: false,
  messages: [],
  turn: null,
  run: null,
  startedOn: null,
  stoppedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  archivedAt: null,
}

let root: Root
let host: HTMLElement
const answered: string[] = []
const stopped: number[] = []
let send: (text: string, files: File[]) => Promise<boolean> = async () => true
async function seat(over: Record<string, unknown> = {}) {
  const { Seat } = await import('./workspace-seat')
  const { allowedFor } = await import('./workspace-words')
  const props = {
    w: W,
    tone: 'needs',
    line: { kind: 'approve', text: ASK.question },
    clock: null,
    working: false,
    allowed: allowedFor('owner'),
    conversation: [],
    doings: [],
    open: false,
    onOpen: () => {},
    onSend: (t: string, f: File[]) => send(t, f),
    onStop: () => void stopped.push(1),
    stopAsked: false,
    onRetry: null,
    retrying: false,
    onAnswer: (v: string) => void answered.push(v),
    answering: false,
    menu: {
      w: W,
      allowed: allowedFor('owner'),
      open: false,
      onOpen: () => {},
      onRename: () => {},
      onRenameAsked: () => {},
      onArchive: () => {},
      onUnarchive: () => {},
      onPin: () => {},
      faceId: null,
      display: null,
      system: null,
      conversation: null,
    },
    notices: null,
    alert: null,
    pageId: null,
    pageTitle: 'Q4 numbers',
    user: 'user-1',
    placement: { placed: false, style: {} },
    settling: false,
    appearing: false,
    renaming: false,
    setRenaming: () => {},
    now: NOW,
    ...over,
  }
  await act(async () => root.render(createElement(Seat, props as never)))
}
const box = () => host.querySelector('textarea') as HTMLTextAreaElement
async function type(text: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  await act(async () => {
    set.call(box(), text)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(async () => {
  answered.length = 0
  stopped.length = 0
  send = async () => true
  const { changeDraft } = await import('./attach')
  changeDraft(W.key, () => ({ text: '', files: [], failed: null }))
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('a seat that is settling', () => {
  test('is covered by the site’s shield, and its answer is not sent by a press that comes meanwhile', async () => {
    await seat({ settling: true })
    expect(host.querySelector('.ws-shield')).not.toBeNull()
    const write = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Write it')!
    await act(async () => write.click())
    expect(answered).toEqual([])
    // Settled, the same press answers
    await seat({ settling: false })
    expect(host.querySelector('.ws-shield')).toBeNull()
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Write it')!.click())
    expect(answered).toEqual(['write'])
  })

  test('swallows every key, and the keyboard stays where it was', async () => {
    const sent: string[] = []
    send = async (t) => {
      sent.push(t)
      return true
    }
    await seat({ open: true, line: { kind: 'idle', text: 'Done' }, w: { ...W, ask: null, waitsOn: null } })
    await type('Use the June file')
    box().focus()
    await seat({ open: true, settling: true, line: { kind: 'idle', text: 'Done' }, w: { ...W, ask: null, waitsOn: null } })
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    await act(async () => box().dispatchEvent(enter))
    expect(enter.defaultPrevented).toBe(true)
    expect(sent).toEqual([])
    expect(document.activeElement).toBe(box())
  })
})

describe('what is being typed to a workspace', () => {
  test('outlives the seat being drawn otherwise: placed, floating and open alike', async () => {
    await seat({ placement: { placed: true, style: {} }, line: { kind: 'idle', text: 'Done' }, w: { ...W, ask: null, waitsOn: null } })
    await type('Make C less loud')
    // Opened, as when Open is pressed
    await seat({ open: true, line: { kind: 'idle', text: 'Done' }, w: { ...W, ask: null, waitsOn: null } })
    expect(box().value).toBe('Make C less loud')
    // And floating again, as when the page's place for it goes
    await seat({ open: false, placement: { placed: false, style: {} }, line: { kind: 'idle', text: 'Done' }, w: { ...W, ask: null, waitsOn: null } })
    await seat({ placement: { placed: true, style: {} }, line: { kind: 'idle', text: 'Done' }, w: { ...W, ask: null, waitsOn: null } })
    expect(box().value).toBe('Make C less loud')
    // And the box drawn afresh altogether, as by the change into the page
    act(() => root.unmount())
    root = createRoot(host)
    await seat({ open: true, line: { kind: 'idle', text: 'Done' }, w: { ...W, ask: null, waitsOn: null } })
    expect(box().value).toBe('Make C less loud')
  })

  test('words that could not be sent go back only into an empty box, and beside one typed in since, to send again', async () => {
    let refuse!: (err: Error) => void
    send = () =>
      new Promise((_, no) => {
        refuse = no
      })
    await seat({ open: true, line: { kind: 'idle', text: 'Done' }, w: { ...W, ask: null, waitsOn: null } })
    await type('first words')
    await act(async () => box().form!.requestSubmit())
    expect(box().value).toBe('')
    // Typed while the first is on its way, and then the first is refused
    await type('second words')
    await act(async () => refuse(new Error('It could not be reached.')))
    expect(box().value).toBe('second words')
    const failed = host.querySelector('.ws-box-failed') as HTMLElement
    expect(failed.textContent).toContain('Not sent: “first words”')
    // Sent again from beside the box, with what is in the box left as it is
    const sent: string[] = []
    send = async (t) => {
      sent.push(t)
      return true
    }
    await act(async () => ([...failed.querySelectorAll('button')].find((b) => b.textContent === 'Send again') as HTMLButtonElement).click())
    expect(sent).toEqual(['first words'])
    expect(box().value).toBe('second words')
    expect(host.querySelector('.ws-box-failed')).toBeNull()
    // Into an empty box, refused words are simply put back
    send = async () => {
      throw new Error('It could not be reached.')
    }
    await type('')
    await type('third')
    await act(async () => box().form!.requestSubmit())
    expect(box().value).toBe('third')
  })
})

describe('an agent that asked a question and works on', () => {
  const stops = () => [...host.querySelectorAll('button')].filter((b) => /^Stop/.test(b.getAttribute('aria-label') ?? b.textContent?.trim() ?? ''))
  test('is offered one Stop in each look of the seat, whatever its line says, and none once nothing runs', async () => {
    // Small, floating: its question with its answers, and Stop
    await seat({ working: true })
    expect(stops()).toHaveLength(1)
    await act(async () => stops()[0]!.click())
    expect(stopped).toEqual([1])
    // Open: in the strip that says it waits for an answer
    await seat({ working: true, open: true })
    expect(host.querySelector('.ws-p-state')!.textContent).toContain('Waiting for your answer')
    expect(stops()).toHaveLength(1)
    // Placed where the page asked
    await seat({ working: true, placement: { placed: true, style: {} } })
    expect(stops()).toHaveLength(1)
    // Its run over, the question still open: nothing to stop
    await seat({ working: false })
    expect(stops()).toHaveLength(0)
    await seat({ working: false, open: true })
    expect(stops()).toHaveLength(0)
  })
})
