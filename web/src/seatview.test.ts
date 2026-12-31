// The seat as the workspace's view draws it, in a stand-in browser: while it settles after a
// change of where or how it is drawn, the site's shield covers it and nothing pressed or typed
// there reaches its controls; a call its agent made is drawn in it, with the small page in a frame
// of its own; what is being typed to the workspace is one draft, which outlives
// every way the seat is drawn; and words that could not be sent never take the place of what was
// typed since.
import { SANDBOX, TAKES, type WorkspaceFacts } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { act, createElement, Fragment, type FunctionComponent, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

/** What the site asked of the backend for a call: the showings it asked for, by the call's id. */
const shown: string[] = []
/** Until when the other screen is awake, by It's clock. */
let awakeUntil: number | null = null
/** The page the other display is locked to, where it is. */
let deskLockedTo: { slug: string; title: string } | null = null
/** The backend's stand-in, one for every drawing as the site's own is. */
const client = {
  mutation: async (_fn: unknown, args: { call?: string }) => {
    if (args.call) shown.push(args.call)
    return { mountId: 'a'.repeat(32), version: 1 }
  },
  action: async () => ({ ticket: 'a-ticket' }),
}
/** Whether It has said yet what screens there are. */
let screensKnown = true
vi.mock('convex/react', () => ({
  useConvex: () => client,
  useMutation: () => async () => ({}),
  useAction: () => async () => ({}),
  useQuery: (fn: unknown, args: unknown) => {
    if (args === 'skip') return undefined
    if (getFunctionName(fn as never) === 'displays:screens')
      return screensKnown
        ? [{ id: 'desk', name: 'Desk', paired: true, awakeUntil, lockedTo: deskLockedTo, shows: { slug: 'map', title: 'Street map' } }]
        : undefined
    return undefined
  },
}))
/** How often a message of the open seat was drawn: each drawing makes its one element anew. */
let rowsDrawn = 0
const counted = (real: Record<string, unknown>, name: string) => ({
  ...real,
  [name]: (type: unknown, props: { className?: string }, ...rest: unknown[]) => {
    if (type === 'div' && /^ws-m-(you|agent)$/.test(props?.className ?? '')) rowsDrawn++
    return (real[name] as (...a: unknown[]) => unknown)(type, props, ...rest)
  },
})
vi.mock('react/jsx-runtime', async (real) => {
  const runtime = (await real()) as Record<string, unknown>
  return { ...counted(runtime, 'jsx'), jsxs: counted(runtime, 'jsxs').jsxs }
})
vi.mock('react/jsx-dev-runtime', async (real) => counted((await real()) as Record<string, unknown>, 'jsxDEV'))
vi.mock('./recording', () => ({ MediaBar: () => null, MediaAllowed: () => null }))
/** How many of the things pressed were given to what says that they wait, where It cannot be reached. */
let toldToWait = 0
const orWaits = <T>(asked: Promise<T>) => {
  toldToWait++
  return asked
}
vi.mock('./notifications', () => ({ Bell: () => null, say: () => {}, orWaits: (asked: Promise<unknown>) => orWaits(asked) }))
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
/** The seat, and beside it the menu of the workspace's bar and, with `named`, the name in that bar, as the view holds them. */
async function seat({ menuOpen = false, menu: ofMenu, named, ...over }: Record<string, unknown> = {}) {
  const { Seat, MoreButton } = await import('./workspace-seat')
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
    placeholder: 'Type to Claude Code…',
    words: { out: null, waiting: false, putAway: () => {} },
    onStop: () => void stopped.push(1),
    stopAsked: false,
    onRetry: null,
    retrying: false,
    seenCall: null,
    onPutAway: () => {},
    placement: { placed: false, style: {} },
    settling: false,
    appearing: false,
    now: NOW,
    ...over,
  }
  const menu = {
    w: props.w,
    allowed: allowedFor('owner'),
    open: menuOpen === true,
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
    ...(ofMenu as object),
  }
  await act(async () =>
    root.render(
      createElement(
        Fragment,
        null,
        createElement(Seat, props as never),
        createElement(MoreButton, { menu: menu as never }),
        named ? createElement(named as FunctionComponent<typeof menu>, menu) : null,
      ),
    ),
  )
}
const box = () => host.querySelector('textarea') as HTMLTextAreaElement
async function type(text: string, into: HTMLTextAreaElement | HTMLInputElement = box()) {
  const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(into), 'value')!.set!
  await act(async () => {
    set.call(into, text)
    into.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = (on: Element, key: string) => act(async () => void on.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))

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

test('a display locked to another page cannot be chosen to show this one, and says why, and one locked to this page can', async () => {
  const { learnTakes } = await import('./lib')
  learnTakes([TAKES.screens, TAKES.showOn])
  const w = { ...W, call: null, waitsOn: null }
  const row = async () => {
    await seat({ open: true, menuOpen: true, w })
    if (!host.querySelector('.ws-scr'))
      await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent.includes('Show on a screen'))!.click())
    return host.querySelector<HTMLButtonElement>('.ws-scr')!
  }
  try {
    deskLockedTo = { slug: 'map', title: 'Street map' }
    expect([(await row()).disabled, (await row()).querySelector('small')!.textContent]).toEqual([true, 'Locked to “Street map”. Unlock it under Displays.'])
    expect(host.querySelector('.ws-scr > .menu-said:last-child')!.textContent).toBe('locked')
    deskLockedTo = { slug: w.face.slug, title: w.title }
    expect((await row()).disabled).toBe(false)
  } finally {
    deskLockedTo = null
    learnTakes([])
  }
})

test('locking this screen, unlocking it and showing the page on another say that they wait where It cannot be reached, as the same from a page does', async () => {
  const { learnTakes } = await import('./lib')
  learnTakes([TAKES.screens, TAKES.showOn, TAKES.displayLock])
  const { allowedFor } = await import('./workspace-words')
  const w = { ...W, call: null, waitsOn: null }
  const menu = (lockedTo: { slug: string; title: string } | null) => {
    const nothing = () => {}
    return {
      ...{ w, allowed: allowedFor('owner'), open: true, onOpen: nothing, onRename: nothing, onRenameAsked: nothing, onArchive: nothing },
      ...{ onUnarchive: nothing, onPin: nothing, faceId: 'page-1', display: { id: 'here', lockedTo }, system: null, conversation: null },
    }
  }
  const press = (words: string) => act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent.includes(words))!.click())
  toldToWait = 0
  try {
    await seat({ open: true, w, menu: menu(null) })
    await press('Lock this display to this page')
    expect(toldToWait).toBe(1)
    await press('Show on a screen')
    await press('Desk')
    expect(toldToWait).toBe(2)
    await seat({ open: true, w, menu: menu({ slug: 'q4', title: 'Q4 numbers' }) })
    await press('Unlock this display')
    expect(toldToWait).toBe(3)
  } finally {
    learnTakes([])
  }
})

test('whether another screen is awake goes by It’s clock, and not by this browser’s, which may be minutes ahead', async () => {
  const { learnClock, learnTakes, serverNow } = await import('./lib')
  learnTakes([TAKES.screens, TAKES.showOn])
  const mini = async () => {
    await seat({ open: true, menuOpen: true, w: { ...W, call: null, waitsOn: null } })
    const show = [...host.querySelectorAll('button')].find((b) => b.textContent.includes('Show on a screen'))!
    if (!host.querySelector('.ws-scr')) await act(async () => show.click())
    return host.querySelector('.ws-scr-mini')!
  }
  try {
    learnClock(Date.now() - 600_000)
    awakeUntil = serverNow() + 30_000
    expect((await mini()).hasAttribute('data-awake')).toBe(true)
    awakeUntil = serverNow() - 1000
    expect((await mini()).hasAttribute('data-awake')).toBe(false)
  } finally {
    awakeUntil = null
    learnClock(Date.now())
    learnTakes([])
  }
})

test('the words in an empty box say what typing there does as the agent stands, in the seat as before the page', async () => {
  const { typeSaid } = await import('./workspace')
  const at = { ...W, call: null, waitsOn: null }
  expect(typeSaid(at as never, 'idle', null)).toBe('Type to Claude Code…')
  expect(typeSaid(at as never, 'working', null)).toBe('Type to Claude Code while it works…')
  expect(typeSaid(W as never, 'idle', null)).toBe('Or answer in your own words…')
  // A start that never began its conversation is started again with what is typed, and one that did begin is only told it
  const never = { ...at, bound: false } as never
  expect(typeSaid(never, 'failed', null)).toBe('Say something, and It starts Claude Code again with it…')
  expect(typeSaid(at as never, 'failed', null)).toBe('Type to Claude Code…')
  await seat({ open: true, w: at, line: { kind: 'working', text: 'Reading' }, placeholder: typeSaid(at as never, 'working', null) })
  expect(box().placeholder).toBe('Type to Claude Code while it works…')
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

  test('that It refused is kept beside the box until it is sent again or let go of, whatever is typed, sent or refused after it', async () => {
    const { draftOf } = await import('./attach')
    const unsent = () => host.querySelector('.ws-box-failed span')?.textContent
    const refuseAll: ((e: Error) => void)[] = []
    send = () => new Promise((_, no) => refuseAll.push(no))
    const at = { open: true, line: { kind: 'idle', text: 'Done' }, w: { ...W, call: null, waitsOn: null } }
    await seat(at)
    for (const words of ['first', 'second']) {
      await type(words)
      await act(async () => box().form!.requestSubmit())
    }
    await type('being typed')
    for (const no of refuseAll) await act(async () => no(new Error('It could not be reached.')))
    expect([unsent(), box().value]).toEqual(['Not sent: “first\nsecond”', 'being typed'])
    // Another that goes takes nothing of it, in the small box either, which says only that something was not sent
    send = async () => true
    await act(async () => box().form!.requestSubmit())
    expect([unsent(), box().value]).toEqual(['Not sent: “first\nsecond”', ''])
    await seat({ ...at, open: false, placement: { placed: true, style: {} } })
    await type('from the small box')
    await act(async () => box().form!.requestSubmit())
    expect(draftOf(W.key).failed?.text).toBe('first\nsecond')
    expect(host.querySelector('.ws-box-count')!.textContent).toBe('Not sent')
  })
})

test('the keyboard is back in the words after Send is pressed, and after a file is taken off, and the box says that Enter sends and takes either direction', async () => {
  const { learnTakes } = await import('./lib')
  const { changeDraft } = await import('./attach')
  learnTakes([TAKES.workspaceFiles])
  try {
    await seat({ open: true, line: { kind: 'idle', text: 'Done' }, w: { ...W, call: null, waitsOn: null } })
    expect([box().enterKeyHint || box().getAttribute('enterkeyhint'), box().dir]).toEqual(['send', 'auto'])
    await type('Use the June file')
    const button = host.querySelector('.ws-send') as HTMLButtonElement
    button.focus()
    await act(async () => button.click())
    expect(box().value).toBe('')
    expect(document.activeElement).toBe(box())
    // The second click of two finds nothing to send, and leaves the keyboard there all the same
    button.focus()
    expect([document.activeElement === button, button.getAttribute('aria-disabled')]).toEqual([true, 'true'])
    await act(async () => button.click())
    expect(document.activeElement).toBe(box())
    // And so does Stop, which goes as it is pressed
    await seat({ open: true, working: true, line: { kind: 'working', text: 'Reading' }, w: { ...W, call: null, waitsOn: null } })
    const stop = host.querySelector('.ws-stopb') as HTMLButtonElement
    stop.focus()
    await act(async () => stop.click())
    expect([stopped, document.activeElement === box()]).toEqual([[1], true])
    await act(async () => changeDraft(W.key, (d) => ({ ...d, files: [{ id: 'f1', file: new File(['x'], 'june.csv') }] })))
    const off = host.querySelector('.att-x') as HTMLButtonElement
    off.focus()
    await act(async () => off.click())
    expect(host.querySelector('.att-x')).toBeNull()
    expect(document.activeElement).toBe(box())
  } finally {
    learnTakes([])
  }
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
  // Said aloud too, with no count in it, which would have it all read again with each letter
  expect(box().form!.querySelector('[role="status"]')!.textContent).toBe('This is too many characters, and a message is at most 4,000. Shorten it to send it.')
  await act(async () => box().form!.requestSubmit())
  expect(sent).toEqual([])
  expect(box().value).toBe(log)
  // Counted as it is sent, without the blank lines at its end
  await type(`${log.slice(-3995)}${'\n'.repeat(12)}`)
  expect(host.querySelector('.ws-box-refused')).toBeNull()
  await type(log.slice(-3000))
  await act(async () => box().form!.requestSubmit())
  expect(sent).toEqual([log.slice(-3000)])
})

test('files that were left out are said to be with a way to put that away, as the composer says it', async () => {
  const { learnTakes } = await import('./lib')
  learnTakes([TAKES.workspaceFiles])
  await seat({ open: true, line: { kind: 'idle', text: 'Done' }, w: { ...W, call: null, waitsOn: null } })
  const chooser = host.querySelector<HTMLInputElement>('input[type="file"]')!
  Object.defineProperty(chooser, 'files', { value: Array.from({ length: 12 }, (_, n) => new File(['x'], `f${n}.txt`)) })
  await act(async () => void chooser.dispatchEvent(new Event('change', { bubbles: true })))
  const said = () => host.querySelector('.ws-box-refused')
  expect([said()!.getAttribute('role'), said()!.querySelector('span')!.textContent]).toEqual([
    'status',
    'At most 10 files go with one message, so 2 were left out.',
  ])
  const gotIt = said()!.querySelector('button')!
  expect(gotIt.textContent).toBe('OK')
  await act(async () => gotIt.click())
  expect(said()).toBeNull()
  learnTakes([])
})

describe('a message sent while another is on its way', () => {
  const sent: string[] = []
  beforeEach(() => {
    sent.length = 0
    // It cannot be reached: what is sent waits, kept in this browser, until It can be
    send = (t) => {
      sent.push(t)
      return new Promise(() => {})
    }
  })
  const enter = () => act(async () => void box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))

  test('is not sent by the Enter that takes a word from an input method', async () => {
    await seat({ open: true, line: { kind: 'idle', text: 'Done' }, w: { ...W, call: null, waitsOn: null } })
    await type('テスト')
    // As most browsers say it, and as Safari says the Enter that ended a word
    for (const own of [{ isComposing: true }, { keyCode: 229 }])
      await act(async () => void box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...own })))
    expect([sent, box().value]).toEqual([[], 'テスト'])
  })

  test('goes at once after it, and the box is free for the next', async () => {
    await seat({ open: true, line: { kind: 'idle', text: 'Done' }, w: { ...W, call: null, waitsOn: null } })
    await type('Use the staging database')
    await enter()
    await type('and do not touch production')
    await enter()
    expect(sent).toEqual(['Use the staging database', 'and do not touch production'])
    expect(box().value).toBe('')
  })

  test('waits where what is sent starts the agent again, which is one start', async () => {
    await seat({ open: true, line: { kind: 'failed', text: 'Did not start', after: 'Try again' }, w: { ...W, call: null, waitsOn: null } })
    await type('Use the staging database')
    await enter()
    await type('and do not touch production')
    await enter()
    expect(sent).toEqual(['Use the staging database'])
    expect(box().value).toBe('and do not touch production')
  })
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

test('an agent that stopped with an error and gave no code says that alone in the open seat, with no dot after it', async () => {
  const failed = { open: true, tone: 'failed', w: { ...W, call: null, waitsOn: null }, onRetry: () => {} }
  const said = () => [host.querySelector('.ws-p-state-t')!.textContent, host.querySelector('.ws-p-fail span')!.textContent]
  await seat({ ...failed, line: { kind: 'failed', text: 'Claude Code stopped with an error' } })
  expect(said()).toEqual(Array(2).fill('Claude Code stopped with an error'))
  await seat({ ...failed, line: { kind: 'failed', text: 'Claude Code stopped with an error', after: 'its turn ended with code 1' } })
  expect(said()).toEqual(Array(2).fill('Claude Code stopped with an error · its turn ended with code 1'))
})

test('an agent’s words that run from right to left are kept from the site’s own around them, closed and open, and its line is whole in a title in both', async () => {
  const said = 'أضفت حليب الشوفان (علبتان)، والسعر 4.50 €'
  const w = { ...W, call: null, waitsOn: null }
  const own = (sel: string) => [...host.querySelectorAll(`${sel} bdi`)].map((e) => e.textContent)
  await seat({ w, tone: 'idle', line: { kind: 'idle', text: said, after: '37 min ago' } })
  expect(own('.ws-cap-line')).toEqual([said, '37 min ago'])
  expect(host.querySelector('.ws-cap-line')!.textContent).toBe(`${said} · 37 min ago`)
  await seat({ w, tone: 'working', line: { kind: 'working', text: said }, open: true, conversation: [{ id: 'm1', who: 'agent', text: said, at: NOW }] })
  expect(host.querySelector<HTMLElement>('.ws-p-state-t')!.title).toBe(said)
  expect(own('.ws-p-state-t')).toEqual([said])
  // Who said it and when are the site's, and are kept out of what says which way the bubble runs, which goes by the first letter in it that is in no such element
  expect(own('.ws-m-agent')).toEqual(['Claude Code: ', host.querySelector('.ws-m-agent small')!.textContent])
  expect([...host.querySelector('.ws-m-agent')!.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)!.textContent).toBe(said)
  expect(host.querySelector('.ws-where')!.closest<HTMLElement>('[title]')!.title).toBe(host.querySelector('.ws-where')!.textContent)
})

test('the open seat says when the agent was stopped or finished, and not when it last said something', async () => {
  const MIN = 60_000
  const w = { ...W, call: null, waitsOn: null, said: { text: 'Starting', at: NOW - 15 * MIN } }
  const facts = { ...FACTS, run: null, turn: { since: NOW - 16 * MIN, endedAt: NOW - 2 * MIN }, stoppedAt: NOW - 1000 }
  const when = () => host.querySelector('.ws-p-state .ws-ago')?.textContent ?? null
  await seat({ open: true, line: { kind: 'stopped', text: 'Stopped' }, w: { ...w, facts } })
  expect(when()).toBe('just now')
  await seat({ open: true, line: { kind: 'idle', text: 'Starting' }, w: { ...w, facts } })
  expect(when()).toBe('2 min ago')
  await seat({ open: true, line: { kind: 'idle', text: 'Starting' }, w: { ...w, said: null } })
  expect(when()).toBeNull()
})

test('a message that a stop took is sent again from where it says so, to a person who may type to the agent', async () => {
  const sent: string[] = []
  send = async (t) => {
    sent.push(t)
    return true
  }
  const { allowedFor } = await import('./workspace-words')
  const m = { id: 'm1', who: 'person', text: 'Prices in pounds', at: NOW, delivery: { is: 'dropped' }, again: true }
  const over = { open: true, w: { ...W, call: null, waitsOn: null }, line: { kind: 'stopped', text: 'Stopped' }, conversation: [m] }
  const again = () => [...host.querySelectorAll<HTMLButtonElement>('.ws-m-you button')].find((b) => b.textContent === 'Send again')
  await seat(over)
  expect(host.querySelector('.ws-m-you small')!.textContent).toContain('Not given to Claude Code: you stopped it first')
  await act(async () => again()!.click())
  expect(sent).toEqual(['Prices in pounds'])
  await seat({ ...over, allowed: allowedFor('screen') })
  expect(again()).toBeUndefined()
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
    expect(stops().map((b) => b.title)).toEqual(['Stop when its machine is back'])
    await seat({ w, tone: 'idle', line, working: true, open: true })
    expect(host.querySelector('.ws-p-state')!.textContent).toContain('studio is not answering · whether Claude Code is still at work is not known')
    expect(host.querySelector('.ws-p-state .ws-sdot')!.getAttribute('data-s')).toBe('idle')
    expect(stops().map((b) => b.title)).toEqual(['Stop when its machine is back'])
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

  test('is not said aloud by the seat, in any of its looks: the view says it once for them all (aloud.test.ts)', async () => {
    for (const look of [{}, { open: true }, { placement: { placed: true, style: {} } }]) {
      await seat({ ...look, w: { ...W, call: null, waitsOn: null }, seenCall: { ...CALL, framed: false } })
      expect([...host.querySelectorAll('.ws-seat :is([role="status"], [role="alert"], [aria-live])')].map((r) => r.textContent).join('')).toBe('')
    }
  })

  test('one that ended when the view was opened is kept in sight until it is put away', async () => {
    let put = 0
    await seat({ open: true, w: { ...W, call: null, waitsOn: null }, seenCall: { ...CALL, framed: false }, onPutAway: () => void put++ })
    expect(host.querySelector('.call-seen span')!.textContent).toBe(CALL.sentence)
    await act(async () => (host.querySelector('.call-seen button') as HTMLButtonElement).click())
    expect(put).toBe(1)
  })

  test('that is its sentence alone stays in the closed seat until it is put away, said once from the moment it comes, with the agent’s own words beside it', async () => {
    let put = 0
    const plain = { ...CALL, framed: false }
    const props = { seenCall: plain, onPutAway: () => void put++ }
    // It has not said yet that the call is over: the sentence stands where it will stay
    await seat({ ...props, w: { ...W, call: plain } })
    expect(host.querySelector('.ws-seat--cap .call-seen span')!.textContent).toBe(CALL.sentence)
    expect(host.querySelector('.ws-cap-main')!.textContent).toBe('Needs you')
    const over = { w: { ...W, call: null, waitsOn: null }, line: { kind: 'idle', text: 'Here is the plan', after: '2 min' } }
    await seat({ ...props, ...over })
    expect(host.querySelector('.ws-seat--cap .call-seen span')!.textContent).toBe(CALL.sentence)
    expect(host.querySelector('.ws-cap-main')!.textContent).toBe('Here is the plan')
    // What the line has no room for is whole in its title
    expect(host.querySelector('.ws-cap-line')!.getAttribute('title')).toBe('Here is the plan · 2 min')
    await act(async () => (host.querySelector('.ws-seat--cap .call-seen button') as HTMLButtonElement).click())
    expect(put).toBe(1)
    // Where the page placed the seat, in its head, where the call said it
    await seat({ ...props, ...over, placement: { placed: true, style: {} } })
    expect(host.querySelector('.ws-dockbox-top b')!.textContent).toBe(CALL.sentence)
    expect(host.querySelector('.ws-dockbox-top b')!.getAttribute('title')).toBe(CALL.sentence)
    await act(async () => (host.querySelector('.ws-dockbox-top [aria-label="Put this away"]') as HTMLButtonElement).click())
    expect(put).toBe(2)
    // What went wrong since, and that a stop waits for the tab to be kept open, are said there before it
    const placed = { ...props, w: over.w, placement: { placed: true, style: {} } }
    const head = () => [host.querySelector('.ws-dockbox-top b')!.textContent, host.querySelector('.ws-dockbox-top .call-dot') !== null]
    for (const line of [
      { kind: 'failed', text: 'Claude Code stopped with an error' },
      { kind: 'unreachable', text: 'studio is not answering' },
      { kind: 'working', text: 'Sending the stop. Keep this tab open', waits: true },
    ]) {
      await seat({ ...placed, line })
      expect(head()).toEqual([line.text, false])
    }
    await seat({ ...placed, line: { kind: 'working', text: 'Reading' } })
    expect(head()).toEqual([CALL.sentence, true])
    // Another call that is open is said, and not the one that was seen before it
    await seat({ ...props, w: { ...W, call: { ...plain, id: 'call2', sentence: 'Which bank?' } }, line: { kind: 'call', text: 'Which bank?' } })
    expect(host.querySelector('.call-seen')).toBeNull()
    expect(host.querySelector('.ws-cap-main')!.textContent).toBe('Which bank?')
  })
})

describe('what is given to a workspace’s box', () => {
  const over = { w: { ...W, call: null, waitsOn: null }, line: { kind: 'idle', text: 'Here is the plan' } }
  const chips = () => [...host.querySelectorAll('.att-name')].map((n) => n.textContent)
  /** Files dragged and let go of on something of the site's, as a browser gives them. */
  const drop = (files: File[], on: Element = document.body) =>
    act(async () => {
      for (const kind of ['dragenter', 'dragover', 'drop']) {
        const e = new Event(kind, { bubbles: true, cancelable: true })
        Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files, items: [], dropEffect: 'none' } })
        on.dispatchEvent(e)
      }
    })
  const paste = async (words: string) => {
    const e = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(e, 'clipboardData', { value: { files: [], getData: () => words } })
    await act(async () => void box().dispatchEvent(e))
    return e.defaultPrevented
  }
  beforeEach(async () => (await import('./lib')).learnTakes([TAKES.workspaceFiles]))
  afterEach(async () => (await import('./lib')).learnTakes([]))

  test('files let go of beside the box go with what is typed, once however many boxes of it are drawn', async () => {
    await seat({ ...over, open: true })
    await drop([new File(['a,b'], 'sales.csv', { type: 'text/csv' })], host.querySelector('.ws-p-body')!)
    expect(chips()).toEqual(['sales.csv'])
    await drop([new File(['# home'], 'home.md')])
    expect(chips()).toEqual(['sales.csv', 'home.md'])
    // As the conversation changes into the page, its box and the seat's are both there for a moment
    const { TypeBox } = await import('./workspace-seat')
    const beside = document.body.appendChild(document.createElement('div'))
    const other = createRoot(beside)
    await act(async () => other.render(createElement(TypeBox, { app: 'Claude Code', draftKey: W.key, onSend: async () => true })))
    await drop([new File(['x'], 'once.txt')])
    expect(chips()).toEqual(['sales.csv', 'home.md', 'once.txt'])
    await act(async () => other.unmount())
    beside.remove()
    // Closed, there is no box to take them, and the browser does with them what it does
    await seat(over)
    const e = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files: [], items: [] } })
    document.body.dispatchEvent(e)
    expect(e.defaultPrevented).toBe(false)
  })

  test('long text that is pasted becomes a file, as in the composer, and Edit puts it back into the words', async () => {
    await seat({ ...over, open: true })
    await type('Why does this fail?')
    expect(await paste('x'.repeat(1499))).toBe(false)
    const log = 'Error: no such file\n'.repeat(250)
    expect(await paste(log)).toBe(true)
    expect(chips()).toHaveLength(1)
    expect(chips()[0]).toMatch(/^Pasted text( \d+)?\.txt$/)
    expect(box().value).toBe('Why does this fail?')
    await act(async () => (host.querySelector('.att-edit') as HTMLButtonElement).click())
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))))
    expect(chips()).toEqual([])
    expect(box().value).toBe(`Why does this fail?\n${log}`)
    // A file of the person's own is no words of theirs to put back
    await drop([new File(['a,b'], 'sales.csv', { type: 'text/csv' })])
    expect(host.querySelector('.att-edit')).toBeNull()
  })

  test('cells copied from a spreadsheet are pasted as their words, though a picture of them comes along, and a picture or a file copied by itself is added', async () => {
    await seat({ ...over, open: true })
    const paste = async (files: File[], text: Record<string, string>) => {
      const e = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(e, 'clipboardData', { value: { files, getData: (kind: string) => text[kind] ?? '' } })
      await act(async () => void box().dispatchEvent(e))
      return e.defaultPrevented
    }
    const picture = new File(['x'], 'image.png', { type: 'image/png' })
    // Left to the box, which puts the words in as it does any
    expect(await paste([picture], { 'text/plain': 'Item\tPrice', 'text/html': '<table>' })).toBe(false)
    expect(chips()).toEqual([])
    expect(await paste([picture], { 'text/html': '<img src="x">' })).toBe(true)
    // Copied in the system's own window, a file has its name beside it
    expect(await paste([new File(['x'], 'notes.pdf', { type: 'application/pdf' })], { 'text/plain': 'notes.pdf' })).toBe(true)
    expect(chips()).toEqual(['image.png', 'notes.pdf'])
  })

  test('files that are left out are said to have been in a word where the page placed the seat, with why as its title', async () => {
    await seat({ ...over, placement: { placed: true, style: {} } })
    const count = () => host.querySelector('.ws-box-count')
    await drop(Array.from({ length: 12 }, (_, i) => new File(['x'], `n${i}.txt`)))
    expect(count()!.textContent).toBe('Not all added')
    expect(count()!.getAttribute('title')).toBe('At most 10 files go with one message, so 2 were left out.')
  })

  test('is said to be there while the seat is closed and it was not sent', async () => {
    const opener = () => host.querySelector('[aria-label^="Open the conversation"]')!
    await seat(over)
    expect(opener().getAttribute('aria-label')).toBe('Open the conversation')
    expect(host.querySelector('.ws-cap-draft')).toBeNull()
    await seat({ ...over, open: true })
    await type('And add a day in')
    await seat(over)
    expect(host.querySelector('.ws-cap-draft')!.textContent).toBe('Draft')
    expect(opener().getAttribute('aria-label')).toBe('Open the conversation, a draft is kept')
  })
})

test('a seat that a page placed says in its head how the agent stands where its last words are whole under it', async () => {
  const words = { id: 'm1', who: 'agent', text: 'Here is the plan', at: NOW, delivery: null }
  const placed = { placement: { placed: true, style: {} }, w: { ...W, call: null, waitsOn: null }, conversation: [words] }
  await seat({ ...placed, line: { kind: 'idle', text: 'Here is the plan', after: 'now' } })
  expect(host.querySelector('.ws-dockbox-top b')!.textContent).toBe('Claude Code has finished its turn')
  expect(host.querySelector('.ws-dockbox-said')!.textContent).toBe('Here is the plan')
  await seat({ ...placed, line: { kind: 'working', text: 'Reading the files' } })
  expect(host.querySelector('.ws-dockbox-top b')!.textContent).toBe('Reading the files')
})

describe('renaming the workspace from its bar', () => {
  const renamed: string[] = []
  const sent: string[] = []
  /** The name as the view holds it: Rename in its menu asks for it at once. */
  let Named: FunctionComponent<never> | null = null
  const field = () => host.querySelector('input.ws-rename') as HTMLInputElement | null
  const name = () => host.querySelector('.ws-title-btn') as HTMLButtonElement | null
  async function opened(over: Record<string, unknown> = {}) {
    const { Title } = await import('./workspace-seat')
    Named ??= (({ w, allowed, onRename }: { w: never; allowed: never; onRename: (t: string) => void }) => {
      const [renaming, setRenaming] = useState(true)
      return createElement(Title, { w, allowed, renaming, setRenaming, onRename })
    }) as never
    const w = { ...W, call: null, waitsOn: null, ...(over.w as object) }
    const props = { open: true, line: { kind: 'idle', text: 'Done' }, w, menu: { onRename: (t: string) => void renamed.push(t) } }
    // The seat is open already as the name is asked for in the bar, and its box had the keyboard
    if (!host.querySelector('.ws-seat')) await seat(props)
    await seat({ ...props, named: Named })
  }
  beforeEach(() => {
    Named = null
    renamed.length = 0
    sent.length = 0
    send = async (t) => {
      sent.push(t)
      return true
    }
  })

  test('Enter that takes a word from an input method and Escape that puts one away leave the name being typed', async () => {
    await opened()
    await type('四半期', field()!)
    for (const own of [{ isComposing: true }, { keyCode: 229 }])
      for (const key of ['Enter', 'Escape'])
        await act(async () => void field()!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...own })))
    expect([field()?.value, renamed]).toEqual(['四半期', []])
  })

  test('the name asked for by Rename has the keyboard, and Enter keeps it, and nothing goes to the agent', async () => {
    await opened()
    expect(document.activeElement).toBe(field())
    expect(field()!.value).toBe('Q4 numbers')
    // Chosen whole, so that what is typed takes its place
    expect([field()!.selectionStart, field()!.selectionEnd]).toEqual([0, 'Q4 numbers'.length])
    await type('Q4 for the board', field()!)
    await press(field()!, 'Enter')
    expect(renamed).toEqual(['Q4 for the board'])
    expect(sent).toEqual([])
    expect(box().value).toBe('')
    // The keyboard is given back to the name, where the field was
    expect(field()).toBeNull()
    expect(document.activeElement).toBe(name())
  })

  test('Escape, and a name left empty, leave the name as it was', async () => {
    await opened()
    await type('Something else', field()!)
    await press(field()!, 'Escape')
    expect(field()).toBeNull()
    expect(document.activeElement).toBe(name())
    await act(async () => name()!.click())
    await type('   ', field()!)
    await press(field()!, 'Enter')
    expect(renamed).toEqual([])
    expect(sent).toEqual([])
  })

  test('a name the agent gives meanwhile is shown while nothing is typed, and is not put back when the field is left', async () => {
    await opened()
    await opened({ w: { title: 'Board pack' } })
    expect(field()!.value).toBe('Board pack')
    await act(async () => box().focus())
    expect(field()).toBeNull()
    expect(renamed).toEqual([])
    // What the person typed is theirs, whatever the agent names it meanwhile
    await act(async () => name()!.click())
    await type('Mine', field()!)
    await opened({ w: { title: 'Board pack, final' } })
    expect(field()!.value).toBe('Mine')
    await press(field()!, 'Enter')
    expect(renamed).toEqual(['Mine'])
  })
})

describe('the seat’s menu', () => {
  const view = { width: 1280, height: 800 }
  test('opens the other way where a page placed the seat with no room for it the way it was laid, and stays within the window', async () => {
    const { menuFit } = await import('./workspace-seat')
    // A seat placed at the page's top: the menu laid upward would be above the window
    expect(menuFit({ top: -329, left: 60, width: 284, height: 339 }, { top: 16, bottom: 156 }, view)).toEqual({ flip: 'down', most: null, dx: 0 })
    // At the bottom, as the seat floats, it opens upward as it is laid
    expect(menuFit({ top: 300, left: 900, width: 284, height: 339 }, { top: 647, bottom: 784 }, view)).toEqual({ flip: null, most: null, dx: 0 })
    // In a short window with no room either way, it keeps the side with more and scrolls there
    expect(menuFit({ top: -200, left: 900, width: 284, height: 339 }, { top: 150, bottom: 290 }, { width: 1280, height: 420 })).toEqual({
      flip: null,
      most: 134,
      dx: 0,
    })
    // Hanging past the window's left edge from a seat placed against it, it is moved in
    expect(menuFit({ top: 200, left: -20, width: 284, height: 339 }, { top: 560, bottom: 680 }, view)).toEqual({ flip: null, most: null, dx: 28 })
  })
})

describe('the conversation in the open seat', () => {
  const said = (n: number, who: 'agent' | 'person' = 'agent') =>
    Array.from({ length: n }, (_, i) => ({ id: `m${i}`, who: i === 0 ? ('person' as const) : who, text: `Line ${i}`, at: NOW + i }))
  const body = () => host.querySelector('.ws-p-body') as HTMLElement
  /** The body as laid out, which a stand-in browser does not lay out: this tall, in a window this tall. */
  const laid = (tall: number) => {
    Object.defineProperty(body(), 'scrollHeight', { value: tall, configurable: true })
    Object.defineProperty(body(), 'clientHeight', { value: 300, configurable: true })
  }
  const scrolled = (top: number) =>
    act(async () => {
      body().scrollTop = top
      body().dispatchEvent(new Event('scroll'))
    })
  const open = (conversation: unknown[]) => seat({ open: true, line: { kind: 'idle', text: 'Done' }, w: { ...W, call: null, waitsOn: null }, conversation })

  test('keeps the newest in view however tall it is while the person is at the bottom, and leaves them where they read back', async () => {
    await open(said(2))
    laid(1000)
    await open(said(3))
    expect(body().scrollTop).toBe(1000)
    // Read back: what the agent says next leaves the person where they are
    await scrolled(200)
    laid(1600)
    await open(said(4))
    expect(body().scrollTop).toBe(200)
    // Back at the bottom, a message far taller than the window is followed all the same
    await scrolled(1300)
    laid(2500)
    await open(said(5))
    expect(body().scrollTop).toBe(2500)
    // What the person sends brings them to the bottom from anywhere
    await scrolled(500)
    laid(2600)
    await open([...said(5), { id: 'mine', who: 'person', text: 'And the June file', at: NOW + 9 }])
    expect(body().scrollTop).toBe(2600)
  })

  describe('as its clock goes on', () => {
    // At ten in the morning, by the clock of whoever looks
    const MORNING = new Date(2026, 11, 15, 10, 0).getTime()
    /** What each message shows, without the name of who said it, which is for whoever does not see its side. */
    const rows = () =>
      [...host.querySelectorAll('.ws-m-you, .ws-m-agent')].map((r) => {
        const shown = r.cloneNode(true) as HTMLElement
        shown.querySelector('.sr-only')!.remove()
        return shown.textContent
      })
    /** What is said of the messages is made anew each time the seat's clock goes on, as `conversationOf` makes it. */
    const at = (now: number, messages: object[], over: Record<string, unknown> = {}) => {
      vi.setSystemTime(now)
      return seat({
        ...over,
        open: true,
        line: { kind: 'idle', text: 'Done' },
        w: { ...W, call: null, waitsOn: null },
        now,
        conversation: messages.map((m) => ({ ...m })),
      })
    }
    const files = [{ name: 'q4.csv', type: 'text/csv', size: 2000 }]
    const three = [
      { id: 'm0', who: 'person', text: 'Clean the rows', at: MORNING - 9000, files, delivery: { is: 'sent' } },
      { id: 'm1', who: 'agent', text: 'They are clean', at: MORNING - 6000 },
      { id: 'm2', who: 'person', text: 'And June', at: MORNING - 3000, delivery: { is: 'sent' } },
    ]
    beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }))
    afterEach(() => void vi.useRealTimers())

    test('no message is drawn again as a second passes, nor any but the one of which something changed', async () => {
      await at(MORNING, three)
      expect(rows()).toHaveLength(3)
      rowsDrawn = 0
      for (let s = 1; s <= 30; s++) await at(MORNING + s * 1000, three)
      expect(rowsDrawn).toBe(0)
      // Where one has got to, which is another by its words alone in the second of these
      await at(MORNING + 31_000, [three[0]!, three[1]!, { ...three[2]!, delivery: { is: 'with' } }])
      expect(rowsDrawn).toBe(1)
      expect(rows()[2]).toMatch(/With Claude Code$/)
      await at(MORNING + 32_000, [three[0]!, three[1]!, { ...three[2]!, delivery: { is: 'refused', why: 'It is archived.' } }])
      await at(MORNING + 33_000, [three[0]!, three[1]!, { ...three[2]!, delivery: { is: 'refused', why: 'It is gone.' } }])
      expect(rowsDrawn).toBe(3)
      expect(rows()[2]).toMatch(/Not sent: It is gone$/)
      // And what the agent says next is drawn by itself
      await at(MORNING + 34_000, [
        three[0]!,
        three[1]!,
        { ...three[2]!, delivery: { is: 'refused', why: 'It is gone.' } },
        { id: 'm3', who: 'agent', text: 'June too', at: MORNING },
      ])
      expect(rowsDrawn).toBe(4)
      expect(rows()[3]).toMatch(/^June too/)
    })

    test('a message that can be sent again is not drawn each second either, and sends by what the view does at the time', async () => {
      const again = [{ id: 'm0', who: 'person', text: 'Prices in pounds', at: MORNING - 3000, delivery: { is: 'dropped' }, again: true }]
      const button = () => host.querySelector<HTMLButtonElement>('.ws-m-you button')
      await at(MORNING, again)
      rowsDrawn = 0
      // What sends is made anew each time the view is drawn, and may do another thing each time
      const by: string[] = []
      for (let s = 1; s <= 5; s++) await at(MORNING + s * 1000, again, { onSend: async (text: string) => by.push(`${text}, as of second ${s}`) > 0 })
      expect(rowsDrawn).toBe(0)
      await act(async () => button()!.click())
      expect(by).toEqual(['Prices in pounds, as of second 5'])
      // Once it was sent again, the button goes, and with it one drawing of this message
      await at(MORNING + 6000, [{ ...again[0]!, again: undefined }])
      expect([button(), rowsDrawn]).toEqual([null, 1])
    })

    test('midnight has what was sent before it said to be of yesterday, and the next one of its day', async () => {
      const { timeOf } = await import('./workspace-seat')
      const late = [{ id: 'm0', who: 'agent', text: 'Done', at: new Date(2026, 11, 15, 23, 58).getTime() }]
      const midnight = new Date(2026, 11, 16).getTime()
      await at(midnight - 1000, late)
      expect(rows()[0]).not.toMatch(/yesterday/)
      await at(midnight, late)
      expect(rows()[0]).toMatch(/^Doneyesterday, /)
      await at(new Date(2026, 11, 17).getTime(), late)
      expect(rows()[0]).toBe(`Done${timeOf(late[0]!.at)}`)
      expect(rows()[0]).not.toMatch(/yesterday/)
    })

    test('a device taken to another time zone says the times of that one within seconds', async () => {
      const zone = process.env.TZ
      try {
        process.env.TZ = 'UTC'
        const noon = Date.UTC(2026, 11, 15, 12, 0)
        const one = [{ id: 'm0', who: 'agent', text: 'Done', at: noon - 60_000 }]
        const said = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }).toLowerCase()
        await at(noon, one)
        const before = said(noon - 60_000)
        expect(rows()[0]).toBe(`Done${before}`)
        process.env.TZ = 'Asia/Kolkata'
        await at(noon + 10_000, one)
        expect(said(noon - 60_000)).not.toBe(before)
        expect(rows()[0]).toBe(`Done${said(noon - 60_000)}`)
      } finally {
        if (zone === undefined) delete process.env.TZ
        else process.env.TZ = zone
      }
    })
  })
})

describe('the agent’s lines of what it was doing', () => {
  const m = (id: string, who: 'person' | 'agent', at: number, delivery?: { is: 'saved' }) => ({ id, who, text: id, at, ...(delivery ? { delivery } : {}) })
  const d = (text: string, at: number) => ({ text, at })
  const order = (told: ({ said: { id: string } } | { doing: { text: string }[] })[]) =>
    told.map((t) => ('said' in t ? t.said.id : `[${t.doing.map((l) => l.text).join(', ')}]`))

  test('stand among the messages where each came, a run of them with no message between kept together', async () => {
    const { toldInOrder } = await import('./workspace-seat')
    const said = [
      m('Plan the party', 'person', 0),
      m('Leeds is 95 a head.', 'agent', 30),
      m('Move the drinks', 'person', 40),
      m('Drinks are at the bar.', 'agent', 70),
    ]
    const lines = [d('Pricing Leeds', 10), d('Reading the menu', 20), d('Moving the drinks', 50), d('Checking the bar', 70)]
    expect(order(toldInOrder(said, lines))).toEqual([
      'Plan the party',
      '[Pricing Leeds, Reading the menu]',
      'Leeds is 95 a head.',
      'Move the drinks',
      '[Moving the drinks]',
      'Drinks are at the bar.',
      // Heard in the same moment as a message, after it
      '[Checking the bar]',
    ])
  })

  test('are never put after what this browser still holds, which is the person’s newest whatever its own clock says', async () => {
    const { toldInOrder } = await import('./workspace-seat')
    // This browser's clock is a minute behind It's
    const said = [m('Plan the party', 'person', 60_000), m('Leeds is 95 a head.', 'agent', 90_000), m('And Bolton?', 'person', 45_000, { is: 'saved' })]
    expect(order(toldInOrder(said, [d('Pricing Leeds', 70_000), d('Pricing Bolton', 100_000)]))).toEqual([
      'Plan the party',
      '[Pricing Leeds]',
      'Leeds is 95 a head.',
      '[Pricing Bolton]',
      'And Bolton?',
    ])
  })

  test('are folded in the open seat where each run came, after the agent’s words as after the person’s', async () => {
    const said = [m('Plan the party', 'person', NOW), m('Leeds is 95 a head.', 'agent', NOW + 30), m('Bolton is 104 a head.', 'agent', NOW + 60)]
    await seat({
      open: true,
      line: { kind: 'idle', text: 'Done' },
      w: { ...W, call: null, waitsOn: null },
      conversation: said,
      doings: [d('Pricing Leeds', NOW + 10), d('Pricing Bolton', NOW + 40), d('Checking the coach', NOW + 50)],
    })
    const rows = [...host.querySelectorAll('.ws-p-body > *')].map((r) =>
      r.matches('.ws-m-trace')
        ? `[${[...r.querySelectorAll('div span')].map((s) => s.textContent).join(', ')}]`
        : [...r.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)?.textContent,
    )
    expect(rows).toEqual(['Plan the party', '[Pricing Leeds]', 'Leeds is 95 a head.', '[Pricing Bolton, Checking the coach]', 'Bolton is 104 a head.'])
  })
})

describe('a stop asked while It cannot be reached', () => {
  test('is not said to be stopping, nor asked again, until It has it', async () => {
    await seat({ open: true, working: true, line: { kind: 'working', text: 'Migrating' }, stopAsked: true, w: { ...W, call: null, waitsOn: null } })
    const stop = host.querySelector('.ws-p-state .ws-stopb') as HTMLButtonElement
    expect(stop.textContent?.trim()).toBe('Stop')
    expect([stop.ariaDisabled, stop.disabled]).toEqual(['true', false])
    // It has it, and says the run is being stopped
    await seat({ open: true, working: true, line: { kind: 'working', text: 'Migrating' }, w: { ...W, call: null, waitsOn: null, stopping: true } })
    expect((host.querySelector('.ws-p-state .ws-stopb') as HTMLButtonElement).textContent?.trim()).toBe('Stopping…')
    // Nor where its machine is not answering, for which It would keep the stop
    const quiet = { open: true, working: true, tone: 'idle', line: { kind: 'unreachable', text: 'studio is not answering' } }
    await seat({ ...quiet, stopAsked: true, w: { ...W, call: null, waitsOn: null } })
    const kept = () => host.querySelector('.ws-p-state .ws-stopb') as HTMLButtonElement
    expect([kept().textContent?.trim(), kept().ariaDisabled]).toEqual(['Stop', 'true'])
    await seat({ ...quiet, stopAsked: false, w: { ...W, call: null, waitsOn: null, stopping: true } })
    expect([kept().textContent?.trim(), kept().ariaDisabled]).toEqual(['Stopping…', 'true'])
  })

  test('once It has it, is said as Stopping in each look, with a quiet dot and nothing that moves', async () => {
    const stopping = {
      working: true,
      tone: 'idle',
      line: { kind: 'stopping', text: 'Stopping' },
      stopAsked: true,
      w: { ...W, call: null, waitsOn: null, stopping: true },
    }
    await seat({ ...stopping, open: false })
    expect(host.querySelector('.ws-cap-line')!.textContent).toBe('Stopping')
    expect([host.querySelector('.ws-prog'), (host.querySelector('.ws-stopx') as HTMLButtonElement).ariaDisabled]).toEqual([null, 'true'])
    await seat({ ...stopping, open: true })
    expect(host.querySelector('.ws-p-state .ws-p-state-t')!.textContent).toBe('Stopping')
    expect(host.querySelector('.ws-p-state .ws-sdot')!.getAttribute('data-s')).toBe('idle')
    expect(host.querySelector('.ws-p-state .ws-prog')).toBeNull()
  })

  test('is said to be on its way, with the tab to keep open, once it has been for longer than an answer takes, and no longer once It has it', async () => {
    const { useStopSending } = await import('./workspace')
    const { SENDING_SAID_MS } = await import('./workspace-words')
    let sending: boolean[] = []
    const Probe = ({ asked, stopping }: { asked: boolean; stopping: boolean }) => {
      sending.push(useStopSending(asked, stopping))
      return null
    }
    vi.useFakeTimers()
    try {
      await act(async () => root.render(createElement(Probe, { asked: true, stopping: false })))
      expect(sending.at(-1)).toBe(false)
      await act(async () => void vi.advanceTimersByTime(SENDING_SAID_MS + 10))
      expect(sending.at(-1)).toBe(true)
      await act(async () => root.render(createElement(Probe, { asked: true, stopping: true })))
      expect(sending.at(-1)).toBe(false)
      // Answered at once, nothing was said at all
      sending = []
      await act(async () => root.render(createElement(Probe, { asked: false, stopping: false })))
      await act(async () => root.render(createElement(Probe, { asked: true, stopping: false })))
      await act(async () => root.render(createElement(Probe, { asked: false, stopping: true })))
      await act(async () => void vi.advanceTimersByTime(SENDING_SAID_MS + 10))
      expect(sending.every((s) => !s)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

test('Stop names its keys as this system writes them', async () => {
  // The stand-in browser is no Mac
  await seat({ working: true, w: { ...W, call: null, waitsOn: null }, line: { kind: 'working', text: 'Migrating' } })
  expect(host.querySelector('.ws-stopx')!.getAttribute('title')).toBe('Stop (Ctrl .)')
  await seat({ working: true, open: true, w: { ...W, call: null, waitsOn: null }, line: { kind: 'working', text: 'Migrating' } })
  expect(host.querySelector('.ws-stopb')!.getAttribute('title')).toBe('Stop (Ctrl .)')
})

test('Copy the command shows the copy icon, and not the link of Copy link', async () => {
  const { allowedFor } = await import('./workspace-words')
  const w = { ...W, call: null, waitsOn: null }
  await seat({
    open: true,
    w,
    line: { kind: 'idle', text: 'Done' },
    menu: { w, allowed: allowedFor('owner'), open: true, onOpen: () => {}, conversation: 'c0ffee00-0000-4000-8000-000000000000' },
  })
  const row = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('.ws-menu [role="menuitem"]')].find((b) => b.textContent?.includes(name))!
  await act(async () => row('Continue in a terminal').click())
  expect(row('Copy the command').querySelector('svg')!.innerHTML).not.toBe(row('Copy link').querySelector('svg')!.innerHTML)
  expect(row('Copy the command').querySelector('svg rect')).not.toBeNull()
})

test('words in a language written from right to left are laid out from the right', async () => {
  await seat({
    open: true,
    w: { ...W, call: null, waitsOn: null },
    line: { kind: 'idle', text: 'Done' },
    conversation: [
      { id: 'a', who: 'person', text: 'שלום', at: NOW },
      { id: 'b', who: 'agent', text: 'הכנתי את הדוח.', at: NOW + 1 },
    ],
  })
  expect(host.querySelector('.ws-m-you')!.getAttribute('dir')).toBe('auto')
  expect(host.querySelector('.ws-m-agent')!.getAttribute('dir')).toBe('auto')
})

test('closed with the keyboard, the open seat gives the keyboard to the button that opens it again', async () => {
  const w = { ...W, call: null, waitsOn: null }
  await seat({ open: true, w, line: { kind: 'idle', text: 'Done' } })
  box().focus()
  await seat({ open: false, w, line: { kind: 'idle', text: 'Done' } })
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Open the conversation')
  // And where it is placed on the page
  await seat({ open: true, w, line: { kind: 'idle', text: 'Done' } })
  box().focus()
  await seat({ open: false, w, line: { kind: 'idle', text: 'Done' }, placement: { placed: true, style: {} } })
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Open the conversation')
})

test('what goes from the closed seat with the keyboard on it hands it to the button that opens the seat, whatever look the seat takes then', async () => {
  const none = { ...W, call: null, waitsOn: null }
  const plain = { ...CALL, framed: false }
  const opener = () => document.activeElement?.getAttribute('aria-label')
  const placed = { placement: { placed: true, style: {} } }
  // A call that is answered or put away, in its small page or on its card, also where the page has a place for the seat, which it takes then
  for (const after of [{}, placed]) {
    await seat(after)
    ;(host.querySelector('.call') as HTMLElement).focus()
    await seat({ w: none, line: { kind: 'idle', text: 'Done' }, ...after })
    expect(opener()).toBe('Open the conversation')
  }
  // A sentence that was kept, and is put away
  for (const look of [{}, placed]) {
    await seat({ w: none, line: { kind: 'idle', text: 'Done' }, seenCall: plain, ...look })
    ;(host.querySelector('.ws-seat [aria-label="Put this away"]') as HTMLElement).focus()
    await seat({ w: none, line: { kind: 'idle', text: 'Done' }, ...look })
    expect(opener()).toBe('Open the conversation')
  }
  // Stop and Try again, which take one press
  await seat({ w: none, working: true, line: { kind: 'working', text: 'Migrating' } })
  const stop = host.querySelector('.ws-stopx') as HTMLButtonElement
  stop.focus()
  await act(async () => stop.click())
  expect([stopped.length, opener()]).toEqual([1, 'Open the conversation'])
  let again = 0
  await seat({ w: none, line: { kind: 'failed', text: 'Stopped' }, onRetry: () => void again++ })
  const retry = host.querySelector('.ws-retry') as HTMLButtonElement
  retry.focus()
  await act(async () => retry.click())
  expect([again, opener()]).toEqual([1, 'Open the conversation'])
  // And a call that goes takes the keyboard from nothing the person is at
  await seat()
  const elsewhere = host.querySelector<HTMLButtonElement>('.ws-more button')!
  elsewhere.focus()
  await seat({ w: none, line: { kind: 'idle', text: 'Done' } })
  expect(document.activeElement).toBe(elsewhere)
})

test('the seat’s menu is moved through with the arrows, Home and End', async () => {
  const { allowedFor } = await import('./workspace-words')
  const w = { ...W, call: null, waitsOn: null }
  await seat({ w, line: { kind: 'idle', text: 'Done' }, menu: { w, allowed: allowedFor('owner'), open: true, onOpen: () => {} } })
  const menu = host.querySelector('.ws-menu') as HTMLElement
  const rows = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  // The row that opens the finder has the finder's own name, and not that of the search on Pages
  expect(rows.some((r) => r.textContent?.includes('Find a page'))).toBe(true)
  const key = (k: string) =>
    act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))
  expect(document.activeElement).toBe(rows[0])
  await key('ArrowDown')
  expect(document.activeElement).toBe(rows[1])
  await key('End')
  expect(document.activeElement).toBe(rows.at(-1))
  await key('ArrowDown')
  expect(document.activeElement).toBe(rows[0])
  await key('ArrowUp')
  expect(document.activeElement).toBe(rows.at(-1))
  await key('Home')
  expect(document.activeElement).toBe(rows[0])
})

test('Escape, Tab and a choice in the seat’s menu close it with the keyboard back on the three dots, wherever the seat is', async () => {
  const { allowedFor } = await import('./workspace-words')
  const w = { ...W, call: null, waitsOn: null }
  const places: Record<string, unknown>[] = [{}, { open: true }, { placement: { placed: true, style: {} } }]
  for (const [i, place] of places.entries()) {
    for (const how of ['Escape', 'Tab', 'Pin']) {
      let open = true
      const onOpen = (o: boolean) => {
        open = o
      }
      const menu = () => ({ w, allowed: allowedFor('owner'), open, onOpen, onPin: () => {} })
      const { learnTakes } = await import('./lib')
      learnTakes([TAKES.pins])
      try {
        await seat({ w, line: { kind: 'idle', text: 'Done' }, ...place, menu: { ...menu(), open: false } })
        await seat({ w, line: { kind: 'idle', text: 'Done' }, ...place, menu: menu() })
        const row = [...host.querySelectorAll<HTMLElement>('.ws-menu [role="menuitem"]')]
        expect([i, how, document.activeElement === row[0]]).toEqual([i, how, true])
        if (how === 'Escape' || how === 'Tab') await press(document.activeElement!, how)
        else await act(async () => row.find((r) => r.textContent === how)!.click())
        await seat({ w, line: { kind: 'idle', text: 'Done' }, ...place, menu: menu() })
        expect([i, how, host.querySelector('.ws-menu'), document.activeElement?.getAttribute('aria-label')]).toEqual([i, how, null, 'More'])
      } finally {
        learnTakes([])
      }
    }
  }
})

test('the place of the screen a workspace’s page opens on is kept until the screens are known, so that the box over it does not move', async () => {
  const { learnTakes } = await import('./lib')
  const { OpensOn } = await import('./workspace')
  const drawn = () => act(async () => root.render(createElement(OpensOn, { w: { ...W, showOn: null } as never })))
  learnTakes([TAKES.screens, TAKES.startShowOn])
  screensKnown = false
  try {
    await drawn()
    expect(host.innerHTML).toBe('<span class="ws-opens"></span>')
  } finally {
    screensKnown = true
  }
  await drawn()
  expect(host.querySelector('.ws-opens')!.textContent).toBe('Open it on a screen as well')
  // And there is none where It takes no such choice
  learnTakes([])
  await drawn()
  expect(host.innerHTML).toBe('')
})

test('the menu of where a workspace’s page opens says which is chosen, has the keyboard on it, and gives the keyboard back', async () => {
  const { learnTakes } = await import('./lib')
  const { OpensOn } = await import('./workspace')
  learnTakes([TAKES.screens, TAKES.startShowOn])
  try {
    const drawn = (showOn: string | null) => act(async () => root.render(createElement(OpensOn, { w: { ...W, call: null, waitsOn: null, showOn } as never })))
    const said = () => [...host.querySelectorAll('[role="menuitemradio"]')].map((r) => [r.textContent, r.getAttribute('aria-checked')])
    const opener = () => host.querySelector<HTMLButtonElement>('.ws-opens-b')!
    await drawn(null)
    await act(async () => opener().click())
    expect(said()).toEqual([
      ['Here only', 'true'],
      ['Deskasleep', 'false'],
    ])
    // What is said of a screen, and then the tick, are at the end of its row
    const ends = () => [...host.querySelectorAll('.ws-mi-k')].map((k) => [...k.children].map((e) => e.className + (e.querySelector('svg') ? ' on' : '')))
    expect(ends()).toEqual([['menu-tick on'], ['menu-said', 'menu-tick']])
    expect(document.activeElement?.textContent).toBe('Here only')
    await press(document.activeElement!, 'ArrowDown')
    expect(document.activeElement?.textContent).toBe('Deskasleep')
    await act(async () => (document.activeElement as HTMLElement).click())
    expect([host.querySelector('.ws-opens-pop'), document.activeElement === opener()]).toEqual([null, true])
    await drawn('desk')
    await act(async () => opener().click())
    expect(document.activeElement?.textContent).toBe('Deskasleep')
    await press(document.activeElement!, 'Escape')
    expect([host.querySelector('.ws-opens-pop'), document.activeElement === opener()]).toEqual([null, true])
  } finally {
    learnTakes([])
  }
})

test('the open seat’s box takes the keyboard at the end of what was typed already, so that typing goes on from there', async () => {
  const w = { ...W, call: null, waitsOn: null }
  const { changeDraft } = await import('./attach')
  changeDraft(W.key, () => ({ text: 'Keep the budget under 500', files: [], failed: null }))
  await seat({ open: true, w, line: { kind: 'idle', text: 'Done' } })
  expect(document.activeElement).toBe(box())
  expect([box().selectionStart, box().selectionEnd]).toEqual([25, 25])
})

test('a message says the day it was sent where that was not today', async () => {
  const { timeOf } = await import('./workspace-seat')
  const now = new Date(2026, 11, 15, 10, 0).getTime()
  const at = (d: number, h: number) => new Date(2026, 11, d, h, 21).getTime()
  const time = (h: number) => new Date(2026, 11, 15, h, 21).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }).toLowerCase()
  expect(timeOf(at(15, 3), now)).toBe(time(3))
  expect(timeOf(at(14, 15), now)).toBe(`yesterday, ${time(15)}`)
  expect(timeOf(at(11, 15), now)).toBe(`${new Date(at(11, 15)).toLocaleDateString(undefined, { weekday: 'short' })}, ${time(15)}`)
  expect(timeOf(at(1, 15), now)).toBe(`${new Date(at(1, 15)).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${time(15)}`)
})

describe('on a phone', () => {
  /** The window as a phone's: its media queries match. */
  const phone = (on: boolean) => {
    if (on) window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as never
    else delete (window as { matchMedia?: unknown }).matchMedia
  }
  beforeEach(() => {
    phone(true)
    localStorage.removeItem('it.seatCorner')
  })
  afterEach(() => phone(false))
  const rest = () => host.querySelector('.ws-rest-b') as HTMLButtonElement
  const said = () => document.getElementById(rest().getAttribute('aria-describedby')!)?.textContent
  const idle = { w: { ...W, call: null, waitsOn: null }, line: { kind: 'idle', text: 'Here is the plan' }, tone: 'idle' }

  test('the seat at rest is a round button in the bottom right corner, named for what it opens and described by how the agent stands, which opens the seat', async () => {
    const opened: boolean[] = []
    await seat({ ...idle, working: true, line: { kind: 'working', text: 'Reading the files' }, tone: 'working', onOpen: (o: boolean) => void opened.push(o) })
    expect(host.querySelector('.ws-seat--cap')).toBeNull()
    expect(host.querySelector('.ws-seat--button')!.getAttribute('data-corner')).toBe('br')
    expect(rest().getAttribute('aria-label')).toBe('Open the conversation with Claude Code')
    expect(rest().getAttribute('data-s')).toBe('working')
    expect(said()).toBe('Reading the files')
    // Stop is in the seat it opens, and not over the page
    expect(host.querySelector('.ws-stopx')).toBeNull()
    await act(async () => rest().click())
    expect(opened).toEqual([true])
    await seat({ ...idle, open: true, working: true, line: { kind: 'working', text: 'Reading the files' } })
    expect(host.querySelector('.ws-seat--open .ws-stopb')).not.toBeNull()
  })

  test('the open seat is a sheet, which its handle drawn down closes, and a press on the page behind it', async () => {
    const opened: boolean[] = []
    const props = { ...idle, open: true, onOpen: (o: boolean) => void opened.push(o) }
    await seat(props)
    const handle = host.querySelector('.ws-panel > .pop-handle')!
    const finger = (type: string, y: number) => act(async () => void handle.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: 195, clientY: y })))
    // Hardly drawn, it stays, and a finger that has left the handle draws it no more
    await finger('pointerdown', 400)
    await finger('pointermove', 420)
    await finger('pointerup', 420)
    await finger('pointermove', 600)
    expect(opened).toEqual([])
    await finger('pointerdown', 400)
    await finger('pointermove', 460)
    // It goes down with the finger, and closes as that lets go of it
    expect([opened, host.querySelector<HTMLElement>('.ws-panel')!.style.translate]).toEqual([[], '0 60px'])
    await finger('pointerup', 460)
    expect(opened).toEqual([false])
    await act(async () => (host.querySelector('.ws-ground') as HTMLElement).click())
    expect(opened).toEqual([false, false])
    // On a computer it is a box in the corner, with the page beside it in use
    phone(false)
    await seat({ ...props, key: 'computer' })
    expect(host.querySelector('.ws-seat--open')).not.toBeNull()
    expect(host.querySelector('.pop-handle, .ws-ground')).toBeNull()
  })

  test('the button steps aside for a keyboard while the person types in the page, and not for a page drawn larger by two fingers', async () => {
    const view = Object.assign(new EventTarget(), { height: 844, scale: 1 })
    vi.stubGlobal('visualViewport', view)
    // The page's frame has the keyboard, as it has once the page was pressed
    const face = document.body.appendChild(document.createElement('div'))
    face.className = 'ws-face'
    const frame = face.appendChild(document.createElement('iframe'))
    try {
      await seat(idle)
      frame.focus()
      expect(document.activeElement).toBe(frame)
      const sees = (height: number, scale: number) => act(async () => void Object.assign(view, { height, scale }).dispatchEvent(new Event('resize')))
      await sees(844 / 1.5, 1.5)
      expect(rest()).not.toBeNull()
      await sees(844, 1)
      await sees(500, 1)
      expect(rest()).toBeNull()
      await sees(844, 1)
      expect(rest()).not.toBeNull()
    } finally {
      face.remove()
      vi.unstubAllGlobals()
    }
  })

  test('a page that says where the seat goes has it there, as on a computer', async () => {
    await seat({ ...idle, placement: { placed: true, style: {} } })
    expect(host.querySelector('.ws-seat--placed')).not.toBeNull()
    expect(rest()).toBeNull()
  })

  test('a call with a small page is shown whole beside the button, under the shield while the seat settles, and one that is its sentence says it there', async () => {
    await seat({ settling: true })
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))))
    const section = host.querySelector('.ws-seat--button')!
    expect(section.querySelector('.call .call-sentence')!.textContent).toBe(CALL.sentence)
    expect(section.querySelector('.call iframe')).not.toBeNull()
    expect(section.querySelector('.ws-shield')).not.toBeNull()
    expect(rest().getAttribute('data-s')).toBe('needs')
    expect(said()).toBe(`Needs you. ${CALL.sentence}`)
    // Its sentence alone, beside the button, which opens the seat
    const opened: boolean[] = []
    await seat({ w: { ...W, call: { ...CALL, framed: false } }, onOpen: (o: boolean) => void opened.push(o) })
    expect(host.querySelector('.ws-rest-sentence')!.textContent).toBe(CALL.sentence)
    expect(host.querySelector('.ws-rest-away')).toBeNull()
    await act(async () => (host.querySelector('.ws-rest-sentence') as HTMLButtonElement).click())
    expect(opened).toEqual([true])
    // One that ended as the view was opened stays beside it until it is put away
    let put = 0
    await seat({ ...idle, seenCall: { ...CALL, framed: false }, onPutAway: () => void put++ })
    expect(host.querySelector('.ws-rest-sentence')!.textContent).toBe(CALL.sentence)
    await act(async () => (host.querySelector('.ws-rest-away') as HTMLButtonElement).click())
    expect(put).toBe(1)
  })

  test('what the agent says comes out beside the button, which opens the seat, and then waits behind a dot on it, and a call is said before it', async () => {
    let put = 0
    const putAway = () => void put++
    await seat({ ...idle, words: { out: 'Both trains are sold out', waiting: false, putAway } })
    expect(host.querySelector('.ws-rest-sentence')!.textContent).toBe('Both trains are sold out')
    expect(host.querySelector('.ws-rest-said')!.hasAttribute('data-calls')).toBe(false)
    await act(async () => (host.querySelector('.ws-rest-away') as HTMLButtonElement).click())
    expect(put).toBe(1)
    await seat({ ...idle, words: { out: null, waiting: true, putAway } })
    expect(host.querySelector('.ws-rest-said')).toBeNull()
    expect(rest().hasAttribute('data-waiting')).toBe(true)
    expect(rest().getAttribute('aria-label')).toBe('Open the conversation with Claude Code, a new line waits')
    await seat({ ...idle, seenCall: { ...CALL, framed: false }, words: { out: 'Both trains are sold out', waiting: false, putAway } })
    expect(host.querySelector('.ws-rest-sentence')!.textContent).toBe(CALL.sentence)
    expect(host.querySelector('.ws-rest-said')!.hasAttribute('data-calls')).toBe(true)
  })

  test('that the agent failed is said in words beside the button and not only by its red ring, until it is put away, and a failure that comes after it is said again', async () => {
    const failed = { ...idle, line: { kind: 'failed' as const, text: 'Claude Code stopped with an error', after: 'its turn ended with code 1' } }
    const beside = () => host.querySelector('.ws-rest-sentence')?.textContent ?? null
    const away = () => act(async () => (host.querySelector('.ws-rest-away') as HTMLButtonElement).click())
    const opened: boolean[] = []
    await seat({ ...failed, onOpen: (o: boolean) => void opened.push(o) })
    expect([rest().getAttribute('data-s'), beside()]).toEqual(['failed', 'Claude Code stopped with an error'])
    expect(host.querySelector('.ws-rest-said')!.hasAttribute('data-calls')).toBe(false)
    // Pressed, it opens the seat, where the rest of it and Try again are
    await act(async () => (host.querySelector('.ws-rest-sentence') as HTMLButtonElement).click())
    expect(opened).toEqual([true])
    // It comes before the agent's newest words, and after a call that is kept until it is put away
    const words = { out: 'Both trains are sold out', waiting: false, putAway: () => {} }
    await seat({ ...failed, words })
    expect(beside()).toBe('Claude Code stopped with an error')
    await seat({ ...failed, seenCall: { ...CALL, framed: false } })
    expect(beside()).toBe(CALL.sentence)
    await seat({ ...failed, words })
    await away()
    expect(beside()).toBe('Both trains are sold out')
    // Put away, it stays so as the seat is opened and closed
    await seat({ ...failed, open: true })
    await seat(failed)
    expect([rest().getAttribute('data-s'), beside()]).toEqual(['failed', null])
    // The agent was started again, and failed again
    await seat({ ...idle, line: { kind: 'working', text: 'Checking train times' } })
    expect(beside()).toBeNull()
    await seat(failed)
    expect(beside()).toBe('Claude Code stopped with an error')
  })

  test('the conversation before a page glides to what is new, and is there at once where less motion is asked for', async () => {
    const { useNewest } = await import('./workspace-seat')
    const Probe = ({ n }: { n: number }) => {
      const box = useRef<HTMLDivElement>(null)
      const said = Array.from({ length: n }, (_, i) => ({ id: `m${i}`, who: 'agent' as const, text: 'Done', at: NOW }))
      useNewest(box, said as never, true)
      return createElement('div', { ref: box, className: 'probe' })
    }
    const tall = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900)
    const glides: unknown[] = []
    // The stand-in browser has none of its own
    const box = HTMLElement.prototype as { scrollTo?: unknown }
    box.scrollTo = (to: unknown) => void glides.push(to)
    const asked = (still: boolean) => {
      window.matchMedia = ((query: string) => ({
        matches: still && query.includes('reduced-motion'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      })) as never
    }
    const at = () => (host.querySelector('.probe') as HTMLElement).scrollTop
    try {
      asked(false)
      await act(async () => root.render(createElement(Probe, { n: 1 })))
      ;(host.querySelector('.probe') as HTMLElement).scrollTop = 0
      await act(async () => root.render(createElement(Probe, { n: 2 })))
      expect([glides, at()]).toEqual([[{ top: 900, behavior: 'smooth' }], 0])
      asked(true)
      await act(async () => root.render(createElement(Probe, { n: 3 })))
      expect([glides.length, at()]).toEqual([1, 900])
    } finally {
      tall.mockRestore()
      delete box.scrollTo
    }
  })

  test('new words are out for a while, then wait to be read, and are read once they were in view, for as long as the tab is open', async () => {
    const { useWords } = await import('./workspace')
    const { SAID_FOR_MS, TUCK_MS } = await import('./pages')
    type Said = { text: string; at: number } | null
    let got = { out: null as string | null, waiting: false }
    const Probe = (p: { said: Said; inView?: boolean; calling?: boolean; of?: string }) => {
      const { out, waiting } = useWords(p.of ?? 'w1', p.said, p.inView ?? false, p.calling ?? false, NOW)
      got = { out, waiting }
      return null
    }
    const draw = (p: Parameters<typeof Probe>[0]) => act(async () => root.render(createElement(Probe, p)))
    const afresh = () => {
      act(() => root.unmount())
      root = createRoot(host)
    }
    const first = { text: 'I will compare them', at: NOW - 60_000 }
    const second = { text: 'Both trains are sold out', at: NOW - 1000 }
    sessionStorage.clear()
    vi.useFakeTimers()
    try {
      // Read in the conversation before the page, and nothing new since
      await draw({ said: first, inView: true })
      await draw({ said: first })
      expect(got).toEqual({ out: null, waiting: false })
      await draw({ said: second })
      expect(got).toEqual({ out: second.text, waiting: false })
      await act(async () => void vi.advanceTimersByTime(TUCK_MS + 10))
      expect(got).toEqual({ out: null, waiting: true })
      await draw({ said: second, inView: true })
      await draw({ said: second })
      expect(got).toEqual({ out: null, waiting: false })
      // Opened again in the same tab, they are read still
      afresh()
      await draw({ said: second })
      expect(got).toEqual({ out: null, waiting: false })
      // A call comes first: new words wait behind it, and do not come out as it ends
      const third = { text: 'I kept the Sunday one', at: NOW }
      await draw({ said: third, calling: true })
      expect(got).toEqual({ out: null, waiting: true })
      await draw({ said: third })
      expect(got).toEqual({ out: null, waiting: true })
      // Read where the browser has no room to note it, they are read for as long as they are drawn
      afresh()
      const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError')
      })
      await draw({ of: 'w3', said: second, inView: true })
      await draw({ of: 'w3', said: second })
      expect(got).toEqual({ out: null, waiting: false })
      full.mockRestore()
      // Said long ago, they are not brought up
      afresh()
      await draw({ of: 'w2', said: { text: 'Long ago', at: NOW - SAID_FOR_MS - 1 } })
      expect(got).toEqual({ out: null, waiting: false })
    } finally {
      vi.useRealTimers()
      sessionStorage.clear()
    }
  })

  test('a finger moves the button to the corner it lets go of it nearest, which this browser keeps, and the move opens nothing', async () => {
    const opened: boolean[] = []
    host.className = 'ws'
    host.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 844, right: 390, bottom: 844, x: 0, y: 0, toJSON: () => ({}) })
    const props = { ...idle, onOpen: (o: boolean) => void opened.push(o) }
    await seat(props)
    const finger = (type: string, x: number, y: number) =>
      act(async () => void rest().dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })))
    // A finger that hardly moves presses it
    await finger('pointerdown', 350, 730)
    await finger('pointermove', 354, 733)
    await finger('pointerup', 354, 733)
    await act(async () => rest().click())
    expect(opened).toEqual([true])
    await finger('pointerdown', 350, 730)
    await finger('pointermove', 200, 400)
    expect(host.querySelector<HTMLElement>('.ws-seat--button')!.style.translate).toBe('-150px -330px')
    await finger('pointermove', 40, 120)
    await finger('pointerup', 40, 120)
    await act(async () => rest().click())
    expect(opened).toEqual([true])
    expect(host.querySelector<HTMLElement>('.ws-seat--button')!.style.translate).toBe('')
    expect(host.querySelector('.ws-seat--button')!.getAttribute('data-corner')).toBe('tl')
    expect(localStorage.getItem('it.seatCorner')).toBe('tl')
    // Drawn afresh, it is where it was left
    act(() => root.unmount())
    root = createRoot(host)
    await seat(props)
    expect(host.querySelector('.ws-seat--button')!.getAttribute('data-corner')).toBe('tl')
  })

  test('steps aside while the person types in the page with the keyboard up, unless a call is to be answered there', async () => {
    const face = document.body.appendChild(document.createElement('div'))
    face.className = 'ws-face'
    const frame = face.appendChild(document.createElement('iframe'))
    const tall = window.innerHeight
    const resize = (h: number) =>
      act(async () => {
        for (const on of [window, globalThis]) Object.defineProperty(on, 'innerHeight', { value: h, configurable: true })
        window.dispatchEvent(new Event('resize'))
      })
    try {
      await seat(idle)
      frame.focus()
      await resize(tall)
      expect(rest()).not.toBeNull()
      // The keyboard comes up over the page's own field
      await resize(Math.round(tall * 0.55))
      expect(rest()).toBeNull()
      // How it stands is still there to be read
      expect(host.querySelector('.ws-seat--button > .sr-only')!.textContent).toBe('Here is the plan')
      // A call to be answered is shown all the same
      await seat({ w: W })
      expect(host.querySelector('.ws-seat--button .call')).not.toBeNull()
      expect(rest()).not.toBeNull()
      // The keyboard goes, and the button is back
      await seat(idle)
      await resize(tall)
      expect(rest()).not.toBeNull()
    } finally {
      for (const on of [window, globalThis]) Object.defineProperty(on, 'innerHeight', { value: tall, configurable: true })
      face.remove()
    }
  })

  test('the corner a point is nearest', async () => {
    const { nearestCorner } = await import('./workspace-seat')
    expect(nearestCorner(380, 800, 390, 844)).toBe('br')
    expect(nearestCorner(10, 800, 390, 844)).toBe('bl')
    expect(nearestCorner(380, 10, 390, 844)).toBe('tr')
    expect(nearestCorner(10, 10, 390, 844)).toBe('tl')
  })
})
