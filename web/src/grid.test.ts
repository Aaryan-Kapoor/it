// A card's actions on the grid, in a stand-in browser with a stand-in backend: the button that
// opens them where a screen cannot hover, what it tells a screen reader, how the keyboard gets
// to them and away again, and that each action is what the tray does on a desktop.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getFunctionName } from 'convex/server'
import { Activity, act, createElement, type FunctionComponent, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const NOW = Date.UTC(2026, 10, 11, 12)
const card = (id: string, title: string, pinned = false) => ({
  id,
  slug: id,
  title,
  version: 1,
  updatedAt: NOW - 3_600_000,
  agent: 'claude-code',
  machine: 'the laptop',
  pending: 0,
  pinned,
})
const asked: { name: string; args: unknown }[] = []
vi.mock('convex/react', () => ({
  useAction: () => async () => null,
  // It is there, over a connection that does not change
  useConvex: () => ({ connectionState: () => ({ isWebSocketConnected: true }), subscribeToConnectionState: () => () => {} }),
  useMutation: (fn: unknown) => async (args: unknown) => void asked.push({ name: getFunctionName(fn as never), args }),
  useQuery: () => undefined,
}))
// What is asked now or not at all goes by itself, and not over the connection
vi.mock('./backend', async (original) => {
  const real = await original<typeof import('./backend')>()
  return {
    ...real,
    askNow: (async (_client, fn, args, asker) => {
      asker?.gone()
      asked.push({ name: getFunctionName(fn as never), args })
      return null
    }) as typeof real.askNow,
  }
})
vi.mock('./session', () => ({ useSession: () => ({ service: undefined }) }))
vi.mock('./mount', () => ({ Mount: () => null, Mounts: () => null }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** What keeps the grid drawn and hidden, as the site keeps it (app.tsx). */
const Kept = Activity as FunctionComponent<{ mode: 'visible' | 'hidden'; children?: ReactNode }>
let root: Root
let host: HTMLElement
async function grid(pages = [card('plan', 'Plan'), card('list', 'List', true)], owner = true) {
  const { Grid } = await import('./pages')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement(Grid, { pages, owner, query: '', onQuery: () => {} })))
}
const cardOf = (title: string) =>
  [...host.querySelectorAll<HTMLElement>('.page-card')].find((c) => c.querySelector('.card-title')?.textContent === title) as HTMLElement
const more = (title: string) => cardOf(title).querySelector<HTMLButtonElement>('.card-more') as HTMLButtonElement
const action = (title: string, name: string) => cardOf(title).querySelector<HTMLButtonElement>(`.card-action[title="${name}"]`) as HTMLButtonElement
/** A press as a finger or a mouse makes it, which says it was a press. */
const press = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
  })
const open = (title: string) => cardOf(title).classList.contains('is-menu-open')
/** Opens a card's actions as Enter or Space on its button does, which takes the focus to the first of them. */
const openFromKeyboard = (title: string) =>
  act(async () => {
    more(title).focus()
    more(title).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
    await new Promise((r) => requestAnimationFrame(r))
  })
/** Presses a button as Enter or Space does, where the focus is. */
const enter = (el: HTMLElement) =>
  act(async () => {
    el.focus()
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
  })
/** The site's own question before a step that cannot be taken back, as it reads, where one is open. */
const question = () => {
  const box = document.querySelector('.modal-panel.asking')
  return box && `${box.querySelector('.modal-title')!.textContent} ${box.querySelector('.modal-lede')!.textContent}`
}
/** Its answer, from the keyboard, which starts on Cancel: Enter there, or on the button named for the step. */
const answer = async (yes: boolean) => {
  expect(document.activeElement?.textContent).toBe('Cancel')
  await enter([...document.querySelectorAll<HTMLButtonElement>('.modal-panel.asking .modal-actions button')].find((b) => (b.textContent === 'Cancel') !== yes)!)
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  vi.resetModules()
  asked.length = 0
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

describe('the button that opens a card’s actions', () => {
  test('is on every card the owner sees, named for its page, and says which actions it opens and whether they are open', async () => {
    await grid()
    const button = more('Plan')
    expect(button.getAttribute('type')).toBe('button')
    expect(button.getAttribute('aria-label')).toBe('More for Plan')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    const tray = document.getElementById(button.getAttribute('aria-controls')!)
    expect(tray?.classList.contains('card-actions')).toBe(true)
    expect(cardOf('Plan').contains(tray)).toBe(true)
    // It is not inside the link that opens the page, so a press on it opens nothing
    expect(button.closest('a')).toBeNull()
  })

  test('is not on a paired screen’s cards, which are offered no actions', async () => {
    await grid(undefined, false)
    expect(host.querySelectorAll('.card-more')).toHaveLength(0)
    expect(host.querySelectorAll('.card-actions')).toHaveLength(0)
  })

  test('a screen’s card says how its agent stands, from the workspace that shows its page and from the page', async () => {
    const call = { id: 'c1', sentence: 'Which week suits you?', at: NOW, framed: false }
    const facts = {
      start: 'handed_off',
      startStopped: false,
      bound: true,
      via: null,
      run: null,
      turn: { since: NOW - 60_000, endedAt: null },
      ended: null,
      stoppedAt: null,
      machine: { seenAt: NOW, off: false, revoked: false },
    }
    const w = {
      key: 'wtrains',
      title: 'Trains',
      harness: 'codex',
      via: null,
      machine: { id: 'm1', name: 'the studio' },
      folder: 'trips',
      status: 'working',
      failure: null,
      stopping: false,
      facts,
      said: null,
      doing: { text: 'Checking train times', at: NOW },
      face: { slug: 'trains', title: 'Trains', version: 1 },
      createdAt: NOW,
      updatedAt: NOW,
      archivedAt: null,
      pinned: true,
    }
    const { Grid } = await import('./pages')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const pages = [{ ...card('trains', 'Trains', true), workspace: 'wtrains', face: true }, { ...card('porto', 'Porto'), call }, card('plan', 'Plan')]
    await act(async () => root.render(createElement(Grid, { pages, workspaces: [w as never], owner: false, query: '', onQuery: () => {} })))
    expect(['Trains', 'Porto', 'Plan'].map((t) => [cardOf(t).dataset.state, cardOf(t).querySelector('.card-state')?.textContent])).toEqual([
      ['working', 'Checking train times'],
      ['needs', 'Which week suits you?'],
      ['rest', undefined],
    ])
    expect(cardOf('Trains').querySelector('.card-pin')).not.toBeNull()
    expect(cardOf('Trains').querySelector('a.card-preview')!.getAttribute('href')).toBe('/w/wtrains')
    // While It cannot be reached the agent is said to stand as it was last heard, as on the owner's Pages, however long that is
    const { connectionIs } = await import('./lib')
    try {
      connectionIs(false, NOW)
      vi.spyOn(Date, 'now').mockReturnValue(NOW + 600_000)
      const again = createElement(Grid, { pages: [...pages], workspaces: [w as never], owner: false, query: '', onQuery: () => {} })
      await act(async () => root.unmount())
      root = createRoot(host)
      await act(async () => root.render(again))
      expect([cardOf('Trains').dataset.state, cardOf('Trains').querySelector('.card-state')?.textContent]).toEqual(['working', 'Checking train times'])
    } finally {
      connectionIs(true, NOW)
    }
  })

  test('a screen’s cards keep their places while their agents speak, as the owner’s do, and are in order again after the screen’s settings', async () => {
    const { Grid } = await import('./pages')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    /** The grid with what each page's agent last said, so long ago, in minutes. */
    const said = (ago: Record<string, number>, mode: 'visible' | 'hidden' = 'visible') =>
      act(async () => {
        const pages = Object.entries(ago).map(([id, min]) => ({ ...card(id, id), saidAt: NOW - min * 60_000 }))
        root.render(createElement(Kept, { mode }, createElement(Grid, { pages, owner: false, query: '', onQuery: () => {} })))
      })
    const names = () => [...host.querySelectorAll('.card-title')].map((t) => t.textContent)
    await said({ plan: 1, list: 2, trip: 3 })
    expect(names()).toEqual(['plan', 'list', 'trip'])
    // The last one's agent says a line, and then the second's: a finger on its way to a card opens the one it went for
    await said({ plan: 1, list: 2, trip: 0 })
    await said({ plan: 1, list: 0, trip: 0.5 })
    expect(names()).toEqual(['plan', 'list', 'trip'])
    // A page that was not there goes first, and the others keep their order
    await said({ plan: 1, list: 0, trip: 0.5, new: 0 })
    expect(names()).toEqual(['new', 'plan', 'list', 'trip'])
    try {
      history.replaceState(null, '', '/settings')
      await said({ plan: 1, list: 0.2, trip: 0.5, new: 0 }, 'hidden')
      history.replaceState(null, '', '/')
      await said({ plan: 1, list: 0.2, trip: 0.5, new: 0 })
      expect(names()).toEqual(['new', 'list', 'trip', 'plan'])
    } finally {
      history.replaceState(null, '', '/')
    }
  })

  test('a screen’s card pressed with Ctrl, ⌘ or Shift is left to the browser, as the owner’s is, and one pressed alone opens here', async () => {
    const opened: string[] = []
    const { Grid } = await import('./pages')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () =>
      root.render(createElement(Grid, { pages: [card('plan', 'Plan')], owner: false, query: '', onQuery: () => {}, onOpen: (p) => opened.push(p.slug) })),
    )
    const pressed = (el: Element, how: MouseEventInit) => {
      const e = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...how })
      act(() => void el.dispatchEvent(e))
      return e.defaultPrevented
    }
    const [picture, title] = [cardOf('Plan').querySelector('.card-preview')!, cardOf('Plan').querySelector('.card-title')!]
    expect([pressed(picture, { ctrlKey: true }), pressed(picture, { metaKey: true }), pressed(title, { shiftKey: true })]).toEqual([false, false, false])
    expect(opened).toEqual([])
    expect(pressed(picture, {})).toBe(true)
    expect(opened).toEqual(['plan'])
  })

  test('opens its card’s actions and closes them again, and opening another card’s closes the first', async () => {
    await grid()
    await press(more('Plan'))
    expect(open('Plan')).toBe(true)
    expect(more('Plan').getAttribute('aria-expanded')).toBe('true')
    await press(more('List'))
    expect(open('Plan')).toBe(false)
    expect(open('List')).toBe(true)
    await press(more('List'))
    expect(open('List')).toBe(false)
    expect(more('List').getAttribute('aria-expanded')).toBe('false')
  })

  test('closes them when something else is pressed, and not when the card’s own actions are', async () => {
    await grid()
    await press(more('Plan'))
    await act(async () => void action('Plan', 'Pin').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
    expect(open('Plan')).toBe(true)
    await act(async () => void document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
    expect(open('Plan')).toBe(false)
  })

  test('opened from the keyboard takes the focus to the first action, and Escape closes them and gives the focus back', async () => {
    await grid()
    more('Plan').focus()
    // A button pressed with Enter or Space is clicked with no count of presses
    await act(async () => {
      more('Plan').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
      await new Promise((r) => requestAnimationFrame(r))
    })
    expect(document.activeElement).toBe(action('Plan', 'Copy link'))
    await act(async () => void document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(open('Plan')).toBe(false)
    expect(document.activeElement).toBe(more('Plan'))
  })

  test('opened with a press leaves the focus where it is', async () => {
    await grid()
    await press(more('Plan'))
    expect(document.activeElement).not.toBe(action('Plan', 'Copy link'))
  })
})

describe('the actions it opens', () => {
  test.each(['Copy link', 'Pin', 'Delete'])(
    'pressed from the keyboard, %s gives the focus back to the button that opened them, which they hide on closing',
    async (name) => {
      await grid()
      await openFromKeyboard('Plan')
      await enter(action('Plan', name))
      // Delete asks first, and is answered no
      if (name === 'Delete') await answer(false)
      expect(open('Plan')).toBe(false)
      expect(document.activeElement).toBe(more('Plan'))
    },
  )

  test('on a screen that hovers, where no card’s actions are opened by the button, an action keeps the focus where it is', async () => {
    await grid()
    await enter(action('Plan', 'Pin'))
    expect(asked).toEqual([{ name: 'artifacts:organize', args: { artifactId: 'plan', pinned: true } }])
    expect(document.activeElement).toBe(action('Plan', 'Pin'))
  })

  test('pin a page and unpin one, as the desktop’s tray does, and close once pressed', async () => {
    await grid()
    await press(more('Plan'))
    await press(action('Plan', 'Pin'))
    expect(asked).toEqual([{ name: 'artifacts:organize', args: { artifactId: 'plan', pinned: true } }])
    expect(open('Plan')).toBe(false)
    await press(more('List'))
    // Each button names its card, as the button that opens them does, and the card’s link says that it is pinned
    expect([action('List', 'Unpin').getAttribute('aria-label'), cardOf('List').querySelector('.cover')!.getAttribute('aria-label')]).toEqual([
      'Unpin List',
      expect.stringMatching(/^List, Pinned/),
    ])
    // Its name says that it is pinned, and a pressed state beside it would say so again, the other way about
    expect([action('List', 'Unpin').hasAttribute('aria-pressed'), action('List', 'Unpin').hasAttribute('data-on')]).toEqual([false, true])
    await press(action('List', 'Unpin'))
    expect(asked[1]).toEqual({ name: 'artifacts:organize', args: { artifactId: 'list', pinned: false } })
    expect(open('List')).toBe(false)
  })

  test('delete a page only once the person has said yes to the same question the desktop asks, in the site’s own dialog, and close either way', async () => {
    await grid()
    await press(more('Plan'))
    await press(action('Plan', 'Delete'))
    expect(question()).toBe('Delete “Plan”? It will leave every display.')
    await answer(false)
    expect(asked).toEqual([])
    expect(open('Plan')).toBe(false)
    await press(more('Plan'))
    await press(action('Plan', 'Delete'))
    await answer(true)
    expect(question()).toBeNull()
    expect(asked).toEqual([{ name: 'artifacts:remove', args: { artifactId: 'plan' } }])
    expect(open('Plan')).toBe(false)
  })
})

describe('the keys on a screen’s grid', () => {
  test('an arrow pressed with nothing in hand goes to the first card, and the arrows then move from card to card', async () => {
    await grid([card('plan', 'Plan'), card('list', 'List'), card('bills', 'Bills')], false)
    const covers = () => [...host.querySelectorAll<HTMLElement>('.card-preview')]
    // The stand-in browser lays nothing out: three cards in a row, as a wide screen has them
    covers().forEach((el, i) => {
      el.getBoundingClientRect = () => ({
        left: i * 300,
        top: 0,
        width: 280,
        height: 200,
        right: i * 300 + 280,
        bottom: 200,
        x: i * 300,
        y: 0,
        toJSON: () => ({}),
      })
    })
    ;(document.activeElement as HTMLElement | null)?.blur()
    const key = (k: string) =>
      act(async () => void (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })))
    await key('ArrowDown')
    expect(document.activeElement).toBe(covers()[0])
    await key('ArrowRight')
    expect(document.activeElement).toBe(covers()[1])
    await key('ArrowRight')
    await key('ArrowLeft')
    expect(document.activeElement).toBe(covers()[1])
  })
})

describe('the search on a screen’s grid', () => {
  test('finds a page by its name, its id, its agent app or its machine, as the owner’s does', async () => {
    const pages = [card('plan', 'Plan'), { ...card('list', 'List'), agent: 'codex', machine: 'the studio' }]
    const { Grid } = await import('./pages')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const found = async (query: string) => {
      await act(async () => root.render(createElement(Grid, { pages, owner: false, query, onQuery: () => {} })))
      return [...host.querySelectorAll('.page-card .card-title')].map((t) => t.textContent)
    }
    expect(await found('plan')).toEqual(['Plan'])
    expect(await found('codex')).toEqual(['List'])
    expect(await found('studio')).toEqual(['List'])
    expect(await found('claude')).toEqual(['Plan'])
  })

  test('with an agent app chosen, says that nothing in that filter matches, and looks through every page when asked', async () => {
    const pages = [card('plan', 'Plan'), { ...card('list', 'List'), agent: 'codex' }]
    const { Grid } = await import('./pages')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root.render(createElement(Grid, { pages, owner: false, query: 'plan', onQuery: () => {} })))
    const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement
    await act(async () => button('Codex').click())
    expect(host.querySelector('.grid-empty-line')!.textContent).toBe('Nothing in this filter matches “plan”')
    await act(async () => button('Search all pages').click())
    expect([...host.querySelectorAll('.page-card .card-title')].map((t) => t.textContent)).toEqual(['Plan'])
    // Pressed again, the app chosen lets go, as on the owner's grid
    await act(async () => button('Codex').click())
    await act(async () => button('Codex').click())
    expect(button('All').getAttribute('aria-pressed')).toBe('true')
  })
})

describe('the stylesheet', () => {
  const sheet = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'styles.css'), 'utf8')
  const touch = sheet.slice(sheet.indexOf('@media (hover: none) {'))
  const block = touch.slice(0, touch.indexOf('\n}\n'))
  const rule = (selector: string) => {
    const at = block.indexOf(`  ${selector} {`)
    return at === -1 ? '' : block.slice(at, block.indexOf('}', at))
  }

  test('cuts the display a card is shown on short beside its mark, and before the machine and the workspace its page is from', () => {
    expect(sheet).toMatch(/\n\.card-sub \{\n {2}display: flex;/)
    expect(sheet).toMatch(/\n\.card-sub > \.card-screen \{\n {2}flex: 0 1000 auto;\n {2}min-width: 48px;/)
    expect(sheet).toMatch(/\n\.card-sub > :is\(\.card-where, \.card-from\) \{\n {2}flex: 0 1 auto;/)
  })

  test('hides the button where a screen hovers, and shows it where it cannot', () => {
    expect(sheet).toMatch(/\n\.card-more \{\n {2}display: none;/)
    expect(rule('.card-more')).toContain('display: flex;')
  })

  test('keeps a closed tray from a press, the keyboard and a screen reader where a screen cannot hover, and shows an open one', () => {
    expect(rule('.card-actions')).toContain('visibility: hidden;')
    const opened = rule('.page-card.is-menu-open .card-actions')
    for (const said of ['opacity: 1;', 'pointer-events: auto;', 'visibility: visible;']) expect(opened).toContain(said)
  })
})
