// The owner's frame: a sidebar that stays where it is on the home and on every view it leads to,
// and the view beside it. The sidebar holds every way to go somewhere, the one list of every
// workspace, the bell, and at its foot this display, with what is this browser's. The home's own
// view is a question and the start box in a lot of room. Nothing is answered here: a workspace
// that needs the person says so in its row, and is answered in the workspace. On a phone the view
// is the page, the home's list is under its box, and the ways to go are a bar under the thumb.
import { newer, TAKES } from '@it/protocol'
import { useConvex, useMutation, useQuery } from 'convex/react'
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { version } from '../package.json'
import { AppMark, appChoiceName } from './appmark'
import { Glyph, type GlyphName } from './glyphs'
import { clock, contextOf, type MachineRow, ordered, type RowState, type Seen, seeAll, stateSaid, troubleOf, type WorkspaceRow, whenAgo } from './home-data'
import { api, navigate, refusal, renaming, serverNow, useBackendTakes, useNow, useStored } from './lib'
import { Bell, say } from './notifications'
import { pushSupport, turnOnPush } from './push'
import { useSession } from './session'
import { focusBox, isPhone, StartBox, type StartBoxApi } from './startbox'
import { backSaid, pinnedSaid, sayArchived } from './workspace-data'
import './home.css'

const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '')
/** The switcher's keys, as this system writes them. */
export const FIND_KEY = mac ? '⌘K' : 'Ctrl K'

// ---------- the parts a row and the switcher share ----------

/** A time that counts on by itself, every second, from `since` by the backend's clock. */
function LiveTime({ since }: { since: number }) {
  const [now, setNow] = useState(serverNow)
  useEffect(() => {
    const t = setInterval(() => setNow(serverNow()), 1000)
    return () => clearInterval(t)
  }, [])
  return <time>{clock(now - since)}</time>
}

/** A workspace's state, drawn in the one way each state is drawn: the word in its colour where it has one, and how long it has been so. */
export function RowStatus({ r, now }: { r: RowState; now: number }) {
  return (
    <span className="hm-row-st">
      {r.tone === 'live' ? (
        <span className="hm-st hm-st-live" role="img" aria-label="Working">
          <i />
        </span>
      ) : r.word ? (
        <span className={`hm-st hm-st-${r.tone}`}>
          {r.tone !== 'off' && <i />}
          {r.word}
        </span>
      ) : null}
      {r.tone === 'live' ? <LiveTime since={r.since} /> : <time>{clock(now - r.since)}</time>}
    </span>
  )
}

/** The label over a title: the folder, and the machine only where it is not the one It runs on. */
export function Context({ w, home }: { w: Pick<WorkspaceRow, 'folder' | 'machine'>; home: string | null }) {
  const c = contextOf(w, home)
  return (
    <>
      {c.folder}
      {c.machine && (
        <>
          {' '}
          <b className="hm-sep" aria-hidden="true">
            ·
          </b>{' '}
          {c.machine}
        </>
      )}
    </>
  )
}

/**
 * The words a workspace's row says when the pointer rests on it, here and in the switcher: how it
 * runs, the call its agent made for the person in the agent's own sentence where one is open, and
 * its state in a sentence.
 */
export const rowTip = (s: Seen, now: number) =>
  [
    `${appChoiceName(s.w.harness, s.w.via)} on ${s.w.machine.name ?? 'its machine'}, in ${s.w.folder}`,
    ...(s.w.call ? [s.w.call.sentence] : []),
    stateSaid(s, now),
  ].join('\n')

// ---------- tips ----------

/** Tips said after a pause over anything with `data-tip`, beside it or under it, and never on a touch. */
function useTips(): ReactNode {
  const [tip, setTip] = useState<{ text: string; x: number; y: number; on: boolean } | null>(null)
  const el = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let over: Element | null = null
    const hide = () => {
      clearTimeout(timer)
      over = null
      setTip(null)
    }
    const move = (e: MouseEvent) => {
      const t = e.target instanceof Element ? e.target.closest('[data-tip]') : null
      if (t === over) return
      hide()
      if (!t || t.getAttribute('aria-expanded') === 'true' || isPhone()) return
      over = t
      timer = setTimeout(
        () => {
          if (over !== t || !t.isConnected) return
          const r = t.getBoundingClientRect()
          const side = t.getAttribute('data-side') === 'right'
          setTip({
            text: t.getAttribute('data-tip') ?? '',
            x: side ? r.right + 10 : r.left + r.width / 2,
            y: side ? r.top + r.height / 2 : r.bottom + 8,
            on: side,
          })
        },
        t.classList.contains('hm-row') ? 800 : 500,
      )
    }
    document.addEventListener('mouseover', move)
    document.addEventListener('mousedown', hide, true)
    document.addEventListener('keydown', hide, true)
    document.addEventListener('scroll', hide, true)
    return () => {
      hide()
      document.removeEventListener('mouseover', move)
      document.removeEventListener('mousedown', hide, true)
      document.removeEventListener('keydown', hide, true)
      document.removeEventListener('scroll', hide, true)
    }
  }, [])
  // Kept inside the window, measured once it is drawn
  useEffect(() => {
    const t = el.current
    if (!t || !tip) return
    const w = t.offsetWidth
    const h = t.offsetHeight
    const x = tip.on ? tip.x : tip.x - w / 2
    const y = tip.on ? tip.y - h / 2 : tip.y + h > innerHeight - 8 ? tip.y - h - 16 : tip.y
    t.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, x))}px`
    t.style.top = `${Math.max(8, y)}px`
    t.classList.add('is-on')
  }, [tip])
  if (!tip) return null
  const [first, ...rest] = tip.text.split('\n')
  return (
    <div className="hm-tip" ref={el} role="tooltip">
      {first}
      {rest.length > 0 && <small>{rest.join('\n')}</small>}
    </div>
  )
}

// ---------- menus ----------

interface MenuItem {
  icon?: GlyphName
  label: ReactNode
  keys?: string
  /** What the pointer resting on it says, where its label does not say it all. */
  tip?: string
  run: () => void
}

/** Where a menu opens: under the button that opened it, or over it (`up`), or at the pointer. */
interface MenuAt {
  x: number
  y: number
  right?: boolean
  up?: boolean
  /** How wide it is at least, to be as wide as what opened it. */
  width?: number
}

/** A small menu by the button that opened it, or at the pointer: the arrows move in it, Escape closes it and gives the keyboard back. */
function Menu({ at, items, foot, onClose }: { at: MenuAt; items: MenuItem[]; foot?: ReactNode; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const m = box.current
    if (!m) return
    if (at.width) m.style.minWidth = `${at.width}px`
    const w = m.offsetWidth
    const h = m.offsetHeight
    m.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, at.right ? at.x - w : at.x))}px`
    m.style.top = `${Math.max(8, at.up ? at.y - h : Math.min(innerHeight - h - 8, at.y))}px`
    m.querySelector<HTMLElement>('.hm-mi')?.focus({ preventScroll: true })
    const away = (e: MouseEvent) => !m.contains(e.target as Node) && onClose()
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [at, onClose])
  const keys = (e: KeyboardEvent) => {
    const all = [...(box.current?.querySelectorAll<HTMLElement>('.hm-mi') ?? [])]
    const n = all.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      all[(n + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
  }
  return (
    <div className="hm-menu" role="menu" ref={box} onKeyDown={keys}>
      {items.map((it) => (
        <button
          key={typeof it.label === 'string' ? it.label : it.icon}
          type="button"
          role="menuitem"
          className="hm-mi"
          title={it.tip}
          onClick={() => {
            onClose()
            it.run()
          }}
        >
          {it.icon && <Glyph name={it.icon} size={16} />}
          <span className="hm-mi-t">{it.label}</span>
          {it.keys && <kbd>{it.keys}</kbd>}
        </button>
      ))}
      {foot}
    </div>
  )
}

/** Whether the connection to It is up now. */
function useLive(): boolean {
  const convex = useConvex()
  return useSyncExternalStore(
    useCallback((fn: () => void) => convex.subscribeToConnectionState(fn), [convex]),
    () => convex.connectionState().isWebSocketConnected,
  )
}

/** The newer It that is running, where this tab still has the site of an older one, or nothing. */
function useUpdated(): string | null {
  const { service } = useSession()
  return newer(service?.version, version) ? (service?.version as string) : null
}

/** This display, as the sidebar is told of it. */
export interface FrameDisplay {
  id: string
  name: string
  named: boolean
  push: boolean
}

/** Whether notifications can be offered in this browser, where they are off: never where the browser cannot have them or was told to refuse them. */
function pushOffered(display: FrameDisplay | null): boolean {
  if (!display || display.push) return false
  try {
    const support = pushSupport()
    return support !== 'unsupported' && support !== 'denied'
  } catch {
    return false
  }
}

/** Which It this is, and whether it can be reached, said at the foot of a menu: or, where It was updated under this tab, that, with Reload. */
function About() {
  const live = useLive()
  const updated = useUpdated()
  return updated ? (
    <button type="button" role="menuitem" className="hm-mi hm-about" onClick={() => location.reload()}>
      It {updated} is running. This tab has It {version}.<span className="hm-end">Reload</span>
    </button>
  ) : (
    <div className="hm-about">
      It {version}
      <span className={`hm-st ${live ? 'hm-st-live' : 'hm-st-off'}`}>
        {live && <i />}
        {live ? 'Live' : 'Offline'}
      </span>
    </div>
  )
}

/**
 * What the sidebar's menus offer for this browser and the person: naming this display, turning on
 * notifications here, pairing a screen, the tour, and signing out. A phone, which has no sidebar
 * beside the page, is offered Settings in it as well.
 */
function useYouItems({
  display,
  phone,
  onName,
  onTour,
  onSignOut,
}: {
  display: FrameDisplay | null
  phone: boolean
  onName: () => void
  onTour: () => void
  onSignOut: () => void
}): () => MenuItem[] {
  const convex = useConvex()
  const [, setPushAsked] = useStored('it.pushAsked')
  return () => [
    ...(phone ? [{ icon: 'sliders' as const, label: 'Settings', run: () => navigate('/settings') }] : []),
    ...(display
      ? [
          {
            icon: 'pencil' as const,
            label: display.named ? 'Rename this display' : 'Name this display',
            tip: 'Agents send pages to a display by its name',
            run: onName,
          },
        ]
      : []),
    ...(pushOffered(display)
      ? [
          {
            icon: 'bell' as const,
            label: 'Turn on notifications',
            tip: 'Get a notification here when the site is closed',
            run: () =>
              void turnOnPush(convex).then((result) => {
                if (result === 'on') setPushAsked('yes')
                else say(result, 'error')
              }),
          },
        ]
      : []),
    { icon: 'pair', label: 'Pair a screen', run: () => navigate('/displays') },
    { icon: 'guide', label: 'Take the tour', run: onTour },
    { icon: 'out', label: 'Sign out', run: onSignOut },
  ]
}

/** This display's name, changed in the sidebar's foot: Enter or Save keeps it, Escape leaves it as it was. */
function NameDisplay({ display, onDone }: { display: FrameDisplay; onDone: () => void }) {
  const rename = useMutation(api.displays.rename)
  const [name, setName] = useState(display.named ? display.name : '')
  const [error, setError] = useState('')
  const save = async () => {
    try {
      await renaming(rename({ displayId: display.id as never, name }), name)
      onDone()
    } catch (err) {
      setError(refusal(err).message)
    }
  }
  return (
    <form
      className="hm-name"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <label className="hm-name-row">
        <Glyph name="display" size={16} className="hm-name-ic" />
        <input
          // biome-ignore lint/a11y/noAutofocus: opened by the person a moment ago
          autoFocus
          aria-label="Name for this display"
          placeholder="Kitchen TV"
          maxLength={60}
          value={name}
          onChange={(e) => {
            setName(e.target.value)
            setError('')
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            e.preventDefault()
            e.stopPropagation()
            onDone()
          }}
        />
        <button type="submit" className="hm-name-save" disabled={!name.trim()}>
          Save
        </button>
      </label>
      {error ? (
        <p className="hm-name-note hm-name-bad" role="alert">
          {error}
        </p>
      ) : (
        <p className="hm-name-note">Agents send pages to a display by its name.</p>
      )}
    </form>
  )
}

/**
 * The sidebar's foot, on a laptop: this display, by its name, with which It this is and whether it
 * can be reached under it. It opens the menu of what is this browser's and the person's.
 */
function You({ display, onTour, onSignOut }: { display: FrameDisplay | null; onTour: () => void; onSignOut: () => void }) {
  const live = useLive()
  const updated = useUpdated()
  const [at, setAt] = useState<MenuAt | null>(null)
  const [naming, setNaming] = useState(false)
  const close = useCallback(() => setAt(null), [])
  const items = useYouItems({ display, phone: false, onName: () => setNaming(true), onTour, onSignOut })
  if (naming && display)
    return (
      <NameDisplay
        display={display}
        onDone={() => {
          setNaming(false)
          requestAnimationFrame(() => document.querySelector<HTMLElement>('.hm-you')?.focus())
        }}
      />
    )
  const asks = display !== null && !display.named
  return (
    <>
      <button
        type="button"
        className="hm-you"
        aria-label={`This display, ${display?.name ?? 'not known yet'}`}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        data-tip={asks ? 'Name this display, so that agents can send pages to it' : 'This display, notifications, the tour and signing out'}
        data-side="right"
        onClick={(e) => {
          if (at) return setAt(null)
          const r = e.currentTarget.getBoundingClientRect()
          setAt({ x: r.left, y: r.top - 6, up: true, width: r.width })
        }}
      >
        <span className="hm-you-ic">
          <Glyph name="display" size={16} />
          {(asks || updated) && <i className="hm-flag" aria-hidden="true" />}
        </span>
        <span className="hm-you-t">
          <span className="hm-you-name">{display?.name ?? 'This display'}</span>
          <span className="hm-you-it">
            <i className={live ? 'is-live' : undefined} aria-hidden="true" />
            {updated ? `It ${updated} is running` : `It ${version} · ${live ? 'Live' : 'Offline'}`}
          </span>
        </span>
        <Glyph name="more" size={15} className="hm-you-more" />
      </button>
      {at && <Menu at={at} onClose={close} items={items()} foot={<About />} />}
    </>
  )
}

/** The menu at the top of a phone's page, which has no sidebar foot: the same as that foot's, with Settings. */
function PhoneMenu({ display, onTour, onSignOut }: { display: FrameDisplay | null; onTour: () => void; onSignOut: () => void }) {
  const [at, setAt] = useState<MenuAt | null>(null)
  const [naming, setNaming] = useState(false)
  const updated = useUpdated()
  const close = useCallback(() => setAt(null), [])
  const items = useYouItems({ display, phone: true, onName: () => setNaming(true), onTour, onSignOut })
  return (
    <>
      <button
        type="button"
        className="hm-ib hm-only-phone"
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={at !== null}
        onClick={(e) => {
          if (at) return setAt(null)
          const r = e.currentTarget.getBoundingClientRect()
          setAt({ x: r.right, y: r.bottom + 6, right: true })
        }}
      >
        <Glyph name="more" size={17} />
        {(updated || (display !== null && !display.named)) && <i className="hm-flag" aria-hidden="true" />}
      </button>
      {at && <Menu at={at} onClose={close} items={items()} foot={<About />} />}
      {naming && display && (
        <div className="hm-name-sheet">
          <NameDisplay display={display} onDone={() => setNaming(false)} />
        </div>
      )}
    </>
  )
}

// ---------- the frame ----------

/** The owner's views that the sidebar leads to, each drawn beside it. */
export const FRAMED = ['/', '/pages', '/machines', '/displays', '/settings'] as const
export type Framed = (typeof FRAMED)[number]
export const isFramed = (path: string): path is Framed => (FRAMED as readonly string[]).includes(path)

/** Where the sidebar leads, in its order: each with its picture, and whether a phone has it in the bar under the thumb. */
const LINKS: readonly { to: Framed; label: string; icon: GlyphName; phone: boolean }[] = [
  { to: '/pages', label: 'Pages', icon: 'grid', phone: true },
  { to: '/machines', label: 'Machines', icon: 'laptop', phone: true },
  { to: '/displays', label: 'Displays', icon: 'display', phone: true },
  { to: '/settings', label: 'Settings', icon: 'sliders', phone: false },
]

/**
 * The owner's frame: the sidebar, which stays where it is on the home and on each view it leads to,
 * and that view beside it. The sidebar holds every way to go somewhere (a new workspace, the
 * switcher, the pages, machines, displays and settings), the list of workspaces, the bell, and at
 * its foot this display with what is this browser's. On a phone the view is the page, under a bar
 * with the bell and the menu, and the ways to go are a bar under the thumb.
 */
export function Frame({
  at,
  count,
  display,
  notices,
  onFind,
  onTour,
  onSignOut,
  children,
}: {
  at: Framed
  /** How many pages there are, said beside Pages once it is known. */
  count: number | undefined
  display: FrameDisplay | null
  /** What is said over the view, such as a sign-in that is still owed, drawn above it in its own column. */
  notices?: ReactNode
  onFind: () => void
  onTour: () => void
  onSignOut: () => void
  /** The view, for every place but the home, which the frame draws itself. */
  children?: ReactNode
}) {
  const list = useQuery(api.workspaces.list, {}) as WorkspaceRow[] | undefined
  const machines = useQuery(api.machines.list, {}) as MachineRow[] | undefined
  const now = useNow(5_000)
  const tips = useTips()
  const trouble = machines ? troubleOf(machines, now) : null
  const home = machines?.find((m) => m.runsIt)?.id ?? null
  const go = (to: Framed) => {
    if (to === '/' && at === '/') {
      document.querySelector('.hm')?.scrollTo?.({ top: 0 })
      focusBox()
    } else navigate(to)
  }
  const link = (to: Framed, label: string, icon: GlyphName, extra?: ReactNode) => (
    <a
      key={to}
      href={to}
      aria-current={at === to ? 'page' : undefined}
      onClick={(e) => {
        e.preventDefault()
        go(to)
      }}
    >
      <Glyph name={icon} size={16} className="hm-way-ic" />
      <span className="hm-way-t">{label}</span>
      {extra}
    </a>
  )
  return (
    <div className="hm" data-at={at === '/' ? 'home' : at.slice(1)}>
      <aside className="hm-side">
        <header className="hm-top">
          <a
            className="hm-logo"
            href="/"
            aria-label="It, home"
            onClick={(e) => {
              e.preventDefault()
              go('/')
            }}
          >
            <Wordmark />
          </a>
          <span className="hm-grow" />
          <button type="button" className="hm-ib hm-only-phone" aria-label="Search" onClick={onFind}>
            <Glyph name="search" size={20} />
          </button>
          <Bell side />
          <PhoneMenu display={display} onTour={onTour} onSignOut={onSignOut} />
        </header>
        <nav className="hm-ways" aria-label="It">
          {link('/', 'New workspace', 'plus')}
          <button type="button" className="hm-search" onClick={onFind} data-tip="Go to any workspace, page, machine or screen" data-side="right">
            <Glyph name="search" size={16} className="hm-way-ic" />
            <span className="hm-way-t">Go to</span>
            <kbd>{FIND_KEY}</kbd>
          </button>
          {LINKS.map((l) =>
            link(
              l.to,
              l.label,
              l.icon,
              l.to === '/pages' && count !== undefined ? (
                <span className="hm-way-n">{count}</span>
              ) : l.to === '/machines' && trouble ? (
                <i className="hm-flag" role="img" aria-label="needs a look" />
              ) : undefined,
            ),
          )}
        </nav>
        {list ? <Workspaces list={list} now={now} home={home} /> : <div className="hm-list" />}
        <footer className="hm-foot">
          {trouble && (
            <a
              className="hm-trouble"
              href="/machines"
              data-tip={trouble.tip}
              data-side="right"
              onClick={(e) => {
                e.preventDefault()
                navigate('/machines')
              }}
            >
              <Glyph name="alert" size={15} className="hm-warn" />
              <span>{trouble.line}</span>
              <Glyph name="right" size={13} className="hm-go" />
            </a>
          )}
          <You display={display} onTour={onTour} onSignOut={onSignOut} />
          <nav className="hm-nav" aria-label="It">
            {[{ to: '/' as const, label: 'Home', icon: 'home' as const, phone: true }, ...LINKS]
              .filter((l) => l.phone)
              .map((l) => (
                <a
                  key={l.to}
                  href={l.to}
                  aria-current={at === l.to ? 'page' : undefined}
                  onClick={(e) => {
                    e.preventDefault()
                    if (l.to === '/' && at === '/') document.querySelector('.hm')?.scrollTo?.({ top: 0 })
                    else navigate(l.to)
                  }}
                >
                  <Glyph name={l.icon} size={15} className="hm-nav-ic" />
                  {l.label}
                  {l.to === '/machines' && trouble && <i className="hm-flag" role="img" aria-label="needs a look" />}
                </a>
              ))}
          </nav>
        </footer>
      </aside>
      <div className="hm-main">
        {notices}
        {at === '/' ? <HomeStage list={list} machines={machines} now={now} /> : <div className="hm-site">{children}</div>}
      </div>
      {tips}
    </div>
  )
}

// ---------- the home ----------

/** The home's stage: a question, and the start box in a lot of room. */
function HomeStage({ list, machines, now }: { list: WorkspaceRow[] | undefined; machines: MachineRow[] | undefined; now: number }) {
  const box = useRef<StartBoxApi>(null)
  // The slash puts the keyboard in the box from anywhere on the home but a field
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return
      const at = e.target as HTMLElement | null
      if (at?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]')) return
      e.preventDefault()
      box.current?.focus()
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])
  // The box has the keyboard as the home opens, on a laptop
  const ready = list !== undefined && machines !== undefined
  useEffect(() => {
    if (ready && !isPhone()) box.current?.focus()
  }, [ready])
  if (list === undefined || machines === undefined) return <main className="hm-stage hm--loading" role="status" />
  return (
    <main className="hm-stage">
      <section className="hm-home">
        <div className="hm-col">
          <h1 id="hm-ask">What should an agent make?</h1>
          <StartBox machines={machines} now={now} first={list.length === 0} api={box} />
        </div>
      </section>
    </main>
  )
}

/** The home in the owner's browser: the frame, at the home. */
export function Home({
  count,
  display = null,
  onFind,
  onTour,
  onSignOut,
}: {
  count?: number
  display?: FrameDisplay | null
  onFind: () => void
  onTour: () => void
  onSignOut: () => void
}) {
  return <Frame at="/" count={count} display={display} onFind={onFind} onTour={onTour} onSignOut={onSignOut} />
}

/** It's name, as the site draws it, with the green dot. */
function Wordmark() {
  return (
    <svg viewBox="83 -1503 1472 1503" role="img" aria-hidden="true">
      <path
        fill="currentColor"
        d="M104 0H399V-1056H104ZM251 -1189C348 -1189 419 -1256 419 -1346C419 -1436 348 -1503 251 -1503C154 -1503 83 -1436 83 -1346C83 -1256 154 -1189 251 -1189ZM1111.6 -1056H895.6V-1344H600.6V-1056H418.6V-825H600.6V-280C600.6 -88 707.6 0 939.6 0H1111.6V-231H998.6C918.6 -231 895.6 -254 895.6 -326V-825H1111.6Z"
      />
      <circle className="hm-logo-dot" cx="1350" cy="-205" r="205" />
    </svg>
  )
}

// ---------- the one list ----------

/** The list of every workspace: what needs the person, what is at work, and the rest, each set apart by a hairline. */
function Workspaces({ list, now, home }: { list: WorkspaceRow[]; now: number; home: string | null }) {
  const archived = useArchivedCount()
  const [showArchived, setShowArchived] = useState(false)
  const rows = useMemo(() => ordered(seeAll(list, now)), [list, now])
  const [renaming, setRenaming] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ key: string; at: { x: number; y: number; right?: boolean } } | null>(null)
  const archive = useArchive()
  const pin = useMutation(api.workspaces.pin)
  const unpin = useMutation(api.workspaces.unpin)
  const pins = useBackendTakes(TAKES.pins)
  const holder = useRef<HTMLElement>(null)
  const closeMenu = useCallback(() => setMenu(null), [])

  const togglePin = (w: WorkspaceRow) =>
    (w.pinned ? unpin({ key: w.key }) : pin({ key: w.key })).then(
      () => say(pinnedSaid(!w.pinned)),
      (err) => say(refusal(err).message, 'error'),
    )
  const keys = (e: KeyboardEvent) => {
    const all = [...(holder.current?.querySelectorAll<HTMLElement>('.hm-row, .hm-older') ?? [])]
    const at = all.indexOf(document.activeElement as HTMLElement)
    if (at < 0 || renaming || e.metaKey || e.ctrlKey || e.altKey) return
    const w = list.find((x) => x.key === all[at]?.dataset.key)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      all[Math.max(0, Math.min(all.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus()
    } else if (!w) return
    else if (e.key === 'e' || e.key === 'E') {
      e.preventDefault()
      ;(all[at + 1] ?? all[at - 1])?.focus()
      archive(w.key, w.title)
    } else if ((e.key === 'p' || e.key === 'P') && pins) {
      e.preventDefault()
      void togglePin(w)
    } else if (e.key === 'r' || e.key === 'R') {
      e.preventDefault()
      setRenaming(w.key)
    }
  }
  const menuFor = (w: WorkspaceRow): MenuItem[] => [
    { icon: 'pencil', label: 'Rename', keys: 'R', run: () => setRenaming(w.key) },
    ...(pins ? [{ icon: 'pin' as const, label: w.pinned ? 'Unpin' : 'Pin', keys: 'P', run: () => void togglePin(w) }] : []),
    { icon: 'archive', label: 'Archive', keys: 'E', run: () => archive(w.key, w.title) },
  ]

  if (showArchived && archived)
    return (
      <>
        <div className="hm-label hm-label--back">
          <button type="button" className="hm-ib" aria-label="Back to your workspaces" onClick={() => setShowArchived(false)}>
            <Glyph name="left" size={15} />
          </button>
          <h2>Archived</h2>
        </div>
        <nav className="hm-list" aria-label="Archived workspaces">
          <ArchivedList now={now} home={home} />
        </nav>
      </>
    )
  let last = -1
  return (
    <>
      <h2 className="hm-label" id="hm-list-label">
        Workspaces
      </h2>
      <nav className="hm-list" aria-labelledby="hm-list-label" ref={holder} onKeyDown={keys}>
        {rows.length === 0 && (
          <div className="hm-empty">
            <b>No workspaces yet</b>
            Start an agent, and what it makes for you is kept here.
          </div>
        )}
        {rows.map(({ s, r }) => {
          const gap = last !== -1 && r.rank !== last
          last = r.rank
          const w = s.w
          return (
            <div key={w.key} className="hm-row-wrap">
              {gap && <hr className="hm-gap" />}
              <a
                className="hm-row"
                href={`/w/${w.key}`}
                data-key={w.key}
                data-rest={r.rank === 2 ? '' : undefined}
                data-tip={rowTip(s, now)}
                data-side="right"
                onClick={(e) => {
                  e.preventDefault()
                  if (renaming !== w.key) navigate(`/w/${w.key}`)
                }}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setMenu({ key: w.key, at: { x: e.clientX, y: e.clientY } })
                }}
              >
                <span className="hm-row-ctx">
                  <AppMark harness={w.harness} via={w.via} size={12} />
                  <span>
                    <Context w={w} home={home} />
                  </span>
                  {w.pinned && (
                    <span className="hm-pin" role="img" aria-label="Pinned">
                      <Glyph name="pin" size={11} />
                    </span>
                  )}
                </span>
                <RowStatus r={r} now={now} />
                {renaming === w.key ? <Rename w={w} onDone={() => setRenaming(null)} /> : <span className="hm-row-title">{w.title}</span>}
              </a>
              <button
                type="button"
                className="hm-row-more"
                aria-label={`More for ${w.title}`}
                aria-haspopup="menu"
                aria-expanded={menu?.key === w.key}
                onClick={(e) => {
                  const b = e.currentTarget.getBoundingClientRect()
                  setMenu(menu?.key === w.key ? null : { key: w.key, at: { x: b.right, y: b.bottom + 4, right: true } })
                }}
              >
                <Glyph name="more" size={15} />
              </button>
            </div>
          )
        })}
        {archived ? (
          <button type="button" className="hm-older" onClick={() => setShowArchived(true)}>
            {archived} archived
          </button>
        ) : null}
      </nav>
      {menu &&
        (() => {
          const w = list.find((x) => x.key === menu.key)
          return w ? <Menu at={menu.at} items={menuFor(w)} onClose={closeMenu} /> : null
        })()}
    </>
  )
}

/** A workspace's name changed in its row: Enter keeps it, Escape leaves it as it was. */
function Rename({ w, onDone }: { w: WorkspaceRow; onDone: () => void }) {
  const rename = useMutation(api.workspaces.rename)
  const [name, setName] = useState(w.title)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [])
  const done = () => {
    const clean = name.trim()
    if (clean && clean !== w.title) rename({ key: w.key, title: clean }).catch((err) => say(refusal(err).message, 'error'))
    onDone()
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`.hm-row[data-key="${w.key}"]`)?.focus())
  }
  return (
    <input
      ref={field}
      className="hm-rename"
      aria-label="Name of the workspace"
      value={name}
      maxLength={200}
      onChange={(e) => setName(e.target.value)}
      onClick={(e) => e.preventDefault()}
      onBlur={done}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          done()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          setName(w.title)
          onDone()
        }
      }}
    />
  )
}

/** Archiving a workspace, with a moment in which it can be brought back. */
function useArchive() {
  const archive = useMutation(api.workspaces.archive)
  const unarchive = useMutation(api.workspaces.unarchive)
  return (key: string, title: string) => {
    archive({ key }).then(
      () => sayArchived(title, () => unarchive({ key })),
      (err) => say(refusal(err).message, 'error'),
    )
  }
}

/** How many workspaces are archived, where the backend counts them, or nothing. */
function useArchivedCount(): number | null {
  const takes = useBackendTakes(TAKES.archived)
  const got = useQuery(api.workspaces.archived, takes ? { numItems: 0 } : 'skip') as { count: number } | undefined
  return got && got.count > 0 ? got.count : null
}

/** How many archived workspaces each page of them brings. */
const ARCHIVED_PAGE = 20

/** The archived workspaces, a page at a time, the most lately archived first, each of which can be brought back. */
function ArchivedList({ now, home }: { now: number; home: string | null }) {
  const [pages, setPages] = useState<(string | null)[]>([null])
  return (
    <>
      {pages.map((cursor, n) => (
        <ArchivedPage
          key={cursor ?? 'first'}
          cursor={cursor}
          last={n === pages.length - 1}
          now={now}
          home={home}
          onMore={(next) => setPages((was) => (was.includes(next) ? was : [...was, next]))}
        />
      ))}
    </>
  )
}

function ArchivedPage({
  cursor,
  last,
  now,
  home,
  onMore,
}: {
  cursor: string | null
  last: boolean
  now: number
  home: string | null
  onMore: (next: string) => void
}) {
  const page = useQuery(api.workspaces.archived, { cursor, numItems: ARCHIVED_PAGE }) as
    | { count: number; workspaces: WorkspaceRow[]; next: string | null }
    | undefined
  const unarchive = useMutation(api.workspaces.unarchive)
  const [back, setBack] = useState<Set<string>>(new Set())
  if (!page) return last ? <p className="hm-empty">Looking…</p> : null
  if (!page.workspaces.length && cursor === null) return <p className="hm-empty">Nothing is archived.</p>
  return (
    <>
      {page.workspaces.map((w) => (
        <div key={w.key} className="hm-row-wrap">
          <a
            className="hm-row"
            data-rest=""
            data-key={w.key}
            href={`/w/${w.key}`}
            onClick={(e) => {
              e.preventDefault()
              navigate(`/w/${w.key}`)
            }}
          >
            <span className="hm-row-ctx">
              <AppMark harness={w.harness} via={w.via} size={12} />
              <span>
                <Context w={w} home={home} />
              </span>
            </span>
            <span className="hm-row-st">{w.archivedAt ? <time>{whenAgo(w.archivedAt, now)}</time> : null}</span>
            <span className="hm-row-title">{w.title}</span>
          </a>
          <button
            type="button"
            className="hm-bring"
            disabled={back.has(w.key)}
            onClick={() => {
              setBack((b) => new Set(b).add(w.key))
              unarchive({ key: w.key }).then(
                () => say(backSaid(w.title)),
                (err) => {
                  setBack((b) => {
                    const n = new Set(b)
                    n.delete(w.key)
                    return n
                  })
                  say(refusal(err).message, 'error')
                },
              )
            }}
          >
            Bring back
          </button>
        </div>
      ))}
      {last && page.next && (
        <button type="button" className="hm-older" onClick={() => onMore(page.next!)}>
          Show {Math.min(ARCHIVED_PAGE, Math.max(0, page.count - ARCHIVED_PAGE))} more
        </button>
      )}
    </>
  )
}
