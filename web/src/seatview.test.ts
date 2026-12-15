// The seat as the workspace's view draws it, in a stand-in browser: while it settles after a
// change of where or how it is drawn, the site's shield covers it and nothing pressed or typed
// there reaches its controls; a call its agent made is drawn in it, with the small page in a frame
// of its own; what is being typed to the workspace is one draft, which outlives
// every way the seat is drawn; and words that could not be sent never take the place of what was
// typed since.
import { SANDBOX, TAKES, type WorkspaceFacts } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

/** What the site asked of the backend for a call: the showings it asked for, by the call's id. */
const shown: string[] = []
/** The backend's stand-in, one for every drawing as the site's own is. */
const client = {
  mutation: async (_fn: unknown, args: { call?: string }) => {
    if (args.call) shown.push(args.call)
    return { mountId: 'a'.repeat(32), version: 1 }
  },
  action: async () => ({ ticket: 'a-ticket' }),
}
vi.mock('convex/react', () => ({
  useConvex: () => client,
  useMutation: () => async () => ({}),
  useAction: () => async () => ({}),
  useQuery: (fn: unknown, args: unknown) => {
    if (args === 'skip') return undefined
    if (getFunctionName(fn as never) === 'displays:screens') return [{ id: 'desk', name: 'Desk', paired: true, shows: { slug: 'map', title: 'Street map' } }]
    return undefined
  },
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
const CALL = { id: 'call1', sentence: 'May I write the cleaned rows?', at: NOW, framed: true }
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
  waitsOn: 'call' as const,
  call: CALL,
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
const stopped: number[] = []
let send: (text: string, files: File[]) => Promise<boolean> = async () => true
async function seat(over: Record<string, unknown> = {}) {
  const { Seat } = await import('./workspace-seat')
  const { allowedFor } = await import('./workspace-words')
  const props = {
    w: W,
    tone: 'needs',
    line: { kind: 'call', text: CALL.sentence },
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
    seenCall: null,
    onPutAway: () => {},
    menu: {
      w: W,
      allowed: allowedFor('owner'),
      open: over.menuOpen === true,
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
  shown.length = 0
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

test('the screen picker names the page on another display without running it', async () => {
  const { learnTakes } = await import('./lib')
  learnTakes([TAKES.screens, TAKES.showOn])
  try {
    await seat({ open: true, menuOpen: true, w: { ...W, call: null, waitsOn: null } })
    const show = [...host.querySelectorAll('button')].find((b) => b.textContent.includes('Show on a screen'))!
    await act(async () => show.click())
    expect(host.querySelector('.ws-scr-shows')?.textContent).toBe('Street map')
    expect(host.querySelector('iframe')).toBeNull()
  } finally {
    learnTakes([])
  }
})

describe('a seat that is settling', () => {
  test('is covered by the site’s shield, and its Stop is not pressed by a press that comes meanwhile', async () => {
    await seat({ settling: true, working: true })
    expect(host.querySelector('.ws-shield')).not.toBeNull()
    const stop = () => [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Stop Claude Code')!
    await act(async () => stop().click())
    expect(stopped).toEqual([])
    // Settled, the same press stops
    await seat({ settling: false, working: true })
    expect(host.querySelector('.ws-shield')).toBeNull()
    await act(async () => stop().click())
    expect(stopped).toEqual([1])
  })

  test('swallows every key but what is typed into its own text box that has the keyboard, and the keyboard stays where it was', async () => {
    const sent: string[] = []
    send = async (t) => {
      sent.push(t)
      return true
    }
    await seat({ open: true, line: { kind: 'idle', text: 'Done' }, w: { ...W, call: null, waitsOn: null } })
    await type('Use the June file')
    const other = [...document.querySelectorAll<HTMLButtonElement>('.ws-seat button')].find((b) => b !== document.activeElement)!
    other.focus()
    await seat({ open: true, settling: true, line: { kind: 'idle', text: 'Done' }, w: { ...W, call: null, waitsOn: null } })
    // A key on anything else of the seat's, which may have moved under it, reaches nothing
    const elsewhere = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    await act(async () => other.dispatchEvent(elsewhere))
    expect(elsewhere.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(other)
    // What is typed into the seat's own box, which has the keyboard, is the person's typing, and goes on
    box().focus()
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    await act(async () => box().dispatchEvent(enter))
    expect(sent).toEqual(['Use the June file'])
    expect(document.activeElement).toBe(box())
  })
})

describe('what is being typed to a workspace', () => {
  test('outlives the seat being drawn otherwise: placed, floating and open alike', async () => {
    await seat({ placement: { placed: true, style: {} }, line: { kind: 'idle', text: 'Done' }, w: { ...W, call: null, waitsOn: null } })
    await type('Make C less loud')
    // Opened, as when Open is pressed
    await seat({ open: true, line: { kind: 'idle', text: 'Done' }, w: { ...W, call: null, waitsOn: null } })
    expect(box().value).toBe('Make C less loud')
    // And floating again, as when the page's place for it goes
    await seat({ open: false, placement: { placed: false, style: {} }, line: { kind: 'idle', text: 'Done' }, w: { ...W, call: null, waitsOn: null } })
    await seat({ placement: { placed: true, style: {} }, line: { kind: 'idle', text: 'Done' }, w: { ...W, call: null, waitsOn: null } })
    expect(box().value).toBe('Make C less loud')
    // And the box drawn afresh altogether, as by the change into the page
    act(() => root.unmount())
    root = createRoot(host)
    await seat({ open: true, line: { kind: 'idle', text: 'Done' }, w: { ...W, call: null, waitsOn: null } })
    expect(box().value).toBe('Make C less loud')
  })

  test('words that could not be sent go back only into an empty box, and beside one typed in since, to send again', async () => {
    let refuse!: (err: Error) => void
    send = () =>
      new Promise((_, no) => {
        refuse = no
      })
    await seat({ open: true, line: { kind: 'idle', text: 'Done' }, w: { ...W, call: null, waitsOn: null } })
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

test('more than a message takes is kept whole in the box, said to be too long, and not sent until it is shortened', async () => {
  const sent: string[] = []
  send = async (t) => {
    sent.push(t)
    return true
  }
  await seat({ open: true, line: { kind: 'idle', text: 'Done' }, w: { ...W, call: null, waitsOn: null } })
  const log = `${'worker 62 processed batch 43\n'.repeat(220)}ERROR: the disk is full`
  await type(log)
  expect([box().value, box().maxLength]).toEqual([log, -1])
  expect(host.querySelector('.ws-box-refused')?.textContent).toBe(
    `This is ${log.length.toLocaleString('en')} characters, and a message is at most 4,000. Shorten it to send it.`,
  )
  await act(async () => box().form!.requestSubmit())
  expect(sent).toEqual([])
  expect(box().value).toBe(log)
  await type(log.slice(-3000))
  expect(host.querySelector('.ws-box-refused')).toBeNull()
  await act(async () => box().form!.requestSubmit())
  expect(sent).toEqual([log.slice(-3000)])
})

describe('an agent that called for the person and works on', () => {
  const stops = () => [...host.querySelectorAll('button')].filter((b) => /^Stop/.test(b.getAttribute('aria-label') ?? b.textContent?.trim() ?? ''))
  test('is offered one Stop in each look of the seat, whatever its line says, and none once nothing runs', async () => {
    // Small, floating: its call, and Stop
    await seat({ working: true })
    expect(stops()).toHaveLength(1)
    await act(async () => stops()[0]!.click())
    expect(stopped).toEqual([1])
    // Open: in the strip that says it needs the person
    await seat({ working: true, open: true })
    expect(host.querySelector('.ws-p-state')!.textContent).toContain('Needs you')
    expect(stops()).toHaveLength(1)
    // Placed where the page asked, with a call that has no small page to make room for
    await seat({ working: true, placement: { placed: true, style: {} }, w: { ...W, call: { ...CALL, framed: false } } })
    expect(host.querySelector('.ws-seat--placed')).not.toBeNull()
    expect(stops()).toHaveLength(1)
    // Its run over, the call still open: nothing to stop
    await seat({ working: false })
    expect(stops()).toHaveLength(0)
    await seat({ working: false, open: true })
    expect(stops()).toHaveLength(0)
  })
})

describe('an agent whose machine is not answering', () => {
  const stops = () => [...host.querySelectorAll('button')].filter((b) => /^Stop/.test(b.getAttribute('aria-label') ?? b.textContent?.trim() ?? ''))
  test('is said so in each look of the seat, as the page’s bar says it, quietly, and is offered Stop for when the machine is back', async () => {
    const { seatLine } = await import('./workspace-words')
    const w = { ...W, call: null, waitsOn: null }
    const line = seatLine(w as never, 'unreachable', NOW)
    await seat({ w, tone: 'idle', line, working: true })
    expect(host.querySelector('.ws-cap-line')!.textContent).toBe('studio is not answering · whether Claude Code is still at work is not known')
    expect(host.querySelector('.ws-seat--cap.is-unreachable')).not.toBeNull()
    expect(stops()).toHaveLength(1)
    await seat({ w, tone: 'idle', line, working: true, open: true })
    expect(host.querySelector('.ws-p-state')!.textContent).toContain('studio is not answering · whether Claude Code is still at work is not known')
    expect(host.querySelector('.ws-p-state .ws-sdot')!.getAttribute('data-s')).toBe('idle')
    expect(stops()).toHaveLength(1)
  })

  test('that finished its turn without a call is not said to be waiting for the person, open or closed', async () => {
    const { seatLine } = await import('./workspace-words')
    const w = { ...W, call: null, waitsOn: 'page' as const, said: { text: 'The plan is up', at: NOW } }
    await seat({ w, tone: 'idle', line: seatLine(w as never, 'idle', NOW), open: true })
    expect(host.querySelector('.ws-p-state')!.textContent).toContain('Claude Code has finished its turn')
    expect(host.textContent).not.toContain('Waiting for you')
  })
})

describe('a call its agent made, in the seat', () => {
  const frame = () => host.querySelector('.call iframe') as HTMLIFrameElement | null
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))))

  test('is drawn over the closed seat with its sentence and its small page in a sandboxed frame of its own, from the pages’ port, under the shield while the seat settles', async () => {
    await seat({ settling: true })
    await settle()
    expect(host.querySelector('.ws-seat--cap .call .call-sentence')!.textContent).toBe(CALL.sentence)
    // Its sentence is said once, in the head over its small page, and the seat's own line says only that it needs the person
    expect(host.querySelector('.ws-cap-main')!.textContent).toBe('Needs you')
    expect(shown).toEqual(['call1'])
    const f = frame()!
    expect(f.getAttribute('src')).toBe(`http://${location.hostname}:${Number(location.port || 80) + 1}/open/a-ticket`)
    expect(f.getAttribute('sandbox')).toBe(SANDBOX)
    expect(f.getAttribute('sandbox')).not.toContain('allow-same-origin')
    // The shield is over all of the seat, the call's frame with it
    const section = host.querySelector('.ws-seat')!
    expect(section.hasAttribute('data-settling')).toBe(true)
    expect(section.querySelector('.ws-shield')).not.toBeNull()
    expect(section.contains(f)).toBe(true)
  })

  test('takes the place the page asked for the seat, which has no room for it, and is in the open seat too', async () => {
    await seat({ placement: { placed: true, style: {} } })
    await settle()
    expect(host.querySelector('.ws-seat--placed')).toBeNull()
    expect(host.querySelector('.ws-seat--cap .call')).not.toBeNull()
    await seat({ open: true })
    await settle()
    expect(host.querySelector('.ws-seat--open .ws-p-body .call .call-sentence')!.textContent).toBe(CALL.sentence)
  })

  test('that is its sentence alone has no frame and asks for no showing, and a screen is told to answer elsewhere', async () => {
    const plain = { ...CALL, framed: false }
    await seat({ open: true, w: { ...W, call: plain } })
    await settle()
    expect(host.querySelector('.call .call-sentence')!.textContent).toBe(CALL.sentence)
    expect(frame()).toBeNull()
    expect(shown).toEqual([])
    // Closed, the seat's own line says the sentence, since no card does
    await seat({ w: { ...W, call: plain } })
    expect(host.querySelector('.ws-cap-main')!.textContent).toBe(CALL.sentence)
    expect(host.querySelector('.ws-seat--cap .call')).toBeNull()
    const { allowedFor } = await import('./workspace-words')
    await seat({ open: true, allowed: allowedFor('screen') })
    await settle()
    expect(frame()).toBeNull()
    expect(shown).toEqual([])
    expect(host.querySelector('.call-elsewhere')!.textContent).toBe('This screen shows the question. A browser paired as yours answers it.')
  })

  test('one that ended when the view was opened is kept in sight until it is put away', async () => {
    let put = 0
    await seat({ open: true, w: { ...W, call: null, waitsOn: null }, seenCall: { ...CALL, framed: false }, onPutAway: () => void put++ })
    expect(host.querySelector('.call-seen span')!.textContent).toBe(CALL.sentence)
    await act(async () => (host.querySelector('.call-seen button') as HTMLButtonElement).click())
    expect(put).toBe(1)
  })
})
