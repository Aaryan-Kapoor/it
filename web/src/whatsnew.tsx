// What is new in It, shown one thing at a time in the site's own dialog: a picture of it, drawn
// with the very styles the site draws it with, one headline and one sentence. It is opened from the
// bar's More menu, and from the pill's first word to someone who has not used it yet (pillhint.tsx),
// and never by itself. Another change adds its own panel to NEWS, in the place it should be read.
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Aloud } from './aloud'
import { AppMark } from './appmark'
import { handsOn } from './asked'
import { IconSend } from './brand'
import { Dialog } from './dialog'
import { Glyph } from './glyphs'
import { used } from './used'
import './pill.css'
import './whatsnew.css'

/** One thing that is new: its picture, or a figure said large, and what it is in a headline and a sentence. */
export interface News {
  /** What it is known by. */
  id: string
  headline: string
  sentence: string
  /** A picture of it, drawn with the site's own styles. */
  picture?: () => ReactNode
  /** Whether the picture can be used, as a small page in a call can: then it takes the pointer and the keys, and is read aloud. */
  live?: boolean
  /** A figure said large instead of a picture, such as how much faster something is. */
  figure?: string
  /** Whether it is of what only the owner's browser has, as the pill: a screen is not told of it. */
  owners?: boolean
}

/** The composer the pill grows into, with something written and every choice beside it. */
function ComposerPicture() {
  return (
    <div className="pl" data-shape="composer">
      <div className="cp">
        <p className="cp-words">Plan the launch for Thursday, and put it on a page</p>
        <div className="cp-row">
          <span className="cp-plus">
            <Glyph name="plus" size={18} />
          </span>
          <span className="cp-b">
            <span className="cp-mk">
              <AppMark harness="claude-code" size={12} />
            </span>
            <b>Claude Opus 5.5</b>
            <Glyph name="down" size={13} className="cp-down" />
          </span>
          <span className="cp-grow" />
          <span className="cp-send" data-ready="">
            <IconSend />
          </span>
        </div>
        <div className="cp-where">
          <Glyph name="server" size={14} className="cp-wg" />
          <span className="cp-w">
            studio
            <Glyph name="down" size={13} className="cp-down" />
          </span>
          <span className="cp-w cp-w--path">
            <span className="cp-path">
              <bdi>~/launch</bdi>
            </span>
            <Glyph name="down" size={13} className="cp-down" />
          </span>
          <span className="cp-grow" />
          <span className="cp-show">
            <span className="cp-label">Show on</span>
            <span className="cp-w">
              this screen
              <Glyph name="down" size={13} className="cp-down" />
            </span>
          </span>
        </div>
      </div>
    </div>
  )
}

/** How long the cut in the picture of a call runs, in seconds, and how many frames a second it has. */
const CUT_S = 8
const CUT_FPS = 24
/** The moment `t` of the cut, from 0 to 1, as an editor says it: minutes, seconds and frames. */
const cutTime = (t: number): string => {
  const frames = Math.round(t * CUT_S * CUT_FPS)
  const s = Math.floor(frames / CUT_FPS)
  const two = (n: number) => String(n).padStart(2, '0')
  return `00:${two(s)}:${two(frames % CUT_FPS)}`
}
/** One colour between two, `t` of the way. */
const mix = (a: string, b: string, t: number): string => `color-mix(in oklab, ${b} ${Math.round(t * 100)}%, ${a})`

/**
 * The scene of the cut at the moment `t`: a red sky going down to orange at the horizon, a pale
 * sun that sets behind three ridges of dark mountains, and a lake that holds its light in lines.
 */
function Scene({ t, id }: { t: number; id: string }) {
  const sunY = 34 + t * 66
  const sunX = 196 - t * 26
  const below = Math.max(0, Math.min(1, (sunY - 70) / 30))
  return (
    <svg viewBox="0 0 320 150" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-sky`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={mix('#c9312b', '#4a1440', t)} />
          <stop offset="0.55" stopColor={mix('#ff6a3a', '#c33a33', t)} />
          <stop offset="1" stopColor={mix('#ffc06a', '#ff7a3c', t)} />
        </linearGradient>
        <radialGradient id={`${id}-glow`}>
          <stop offset="0" stopColor="#fff6c4" stopOpacity="0.95" />
          <stop offset="0.35" stopColor="#ffe08a" stopOpacity="0.5" />
          <stop offset="1" stopColor="#ff9a4a" stopOpacity="0" />
        </radialGradient>
        <clipPath id={`${id}-lake`}>
          <rect x="0" y="102" width="320" height="48" />
        </clipPath>
      </defs>
      <rect width="320" height="102" fill={`url(#${id}-sky)`} />
      <circle cx={sunX} cy={sunY} r="46" fill={`url(#${id}-glow)`} />
      <circle cx={sunX} cy={sunY} r="15" fill="#fff4bd" />
      <path d="M0 78 L34 58 L58 70 L92 44 L120 66 L150 52 L182 72 L214 48 L246 68 L280 50 L320 66 L320 102 L0 102 Z" fill="#5b2353" />
      <path d="M0 88 L28 72 L64 86 L98 64 L134 84 L166 70 L204 88 L236 70 L270 86 L300 74 L320 82 L320 102 L0 102 Z" fill="#3f1742" />
      <path d="M0 98 L40 86 L78 96 L116 84 L156 98 L198 88 L238 98 L276 88 L320 96 L320 102 L0 102 Z" fill="#280e2e" />
      <rect y="102" width="320" height="48" fill={mix('#3a1638', '#1c0a20', t)} />
      <g clipPath={`url(#${id}-lake)`} opacity={1 - below * 0.8}>
        <ellipse cx={sunX} cy={204 - sunY} rx="40" ry="16" fill={`url(#${id}-glow)`} />
        {[106, 112, 118, 124, 131, 138, 145].map((y, i) => (
          <rect key={y} x={sunX - 26 + i * 2} y={y} width={52 - i * 6} height="1.6" rx="0.8" fill="#ffe7a8" opacity={0.75 - i * 0.09} />
        ))}
      </g>
    </svg>
  )
}

/**
 * The call of an agent that is building a premiere page while the person is away: one question,
 * which frame of the trailer is to be the page's cover, asked with the trailer to scrub, by
 * dragging its scene or its scrubber or with the arrow keys. Used, the frame goes on the page,
 * drawn small, and that is said. All of it is drawn here and sends nothing.
 */
function CoverPicture() {
  const [t, setT] = useState(0.3)
  /** The moment of the frame that was used as the cover, while it is shown on the page. */
  const [cover, setCover] = useState<number | null>(null)
  const view = useRef<HTMLDivElement>(null)
  const at = (x: number) => {
    const r = view.current?.getBoundingClientRect()
    if (r?.width) setT(Math.max(0, Math.min(1, (x - r.left) / r.width)))
  }
  const frames = 8
  const picked = Math.round(t * (frames - 1))
  return (
    <div className="pl wn-call" data-shape="window">
      <section className="cw">
        <header className="cw-head">
          <span className="cw-name">
            <span>Afterglow premiere</span>
          </span>
          <span className="cw-gap" />
          <span className="cw-pager">
            <span className="cw-place">1 of 2</span>
          </span>
          <span className="cw-later">Later</span>
        </header>
        {cover === null ? (
          <div className="wn-cut" style={{ '--t': t } as CSSProperties}>
            <p className="wn-cut-ask">
              <b>Which frame should be the cover?</b>
              <span>For the premiere page I’m building</span>
            </p>
            <div
              ref={view}
              className="wn-cut-view"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId)
                at(e.clientX)
              }}
              onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && at(e.clientX)}
            >
              <Scene t={t} id="wn-cut" />
              <b className="wn-cut-title">Afterglow</b>
            </div>
            <div className="wn-cut-strip" aria-hidden="true">
              {Array.from({ length: frames }, (_, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the frames are a fixed row, one for each moment
                <span key={i} className="wn-cut-frame" data-on={i === picked ? '' : undefined}>
                  <Scene t={i / (frames - 1)} id={`wn-frame-${i}`} />
                </span>
              ))}
            </div>
            <div className="wn-cut-bar">
              <input
                type="range"
                className="wn-cut-scrub"
                min={0}
                max={CUT_S * CUT_FPS}
                step={1}
                value={Math.round(t * CUT_S * CUT_FPS)}
                aria-label="Scrub the trailer"
                aria-valuetext={cutTime(t)}
                onChange={(e) => setT(Number(e.target.value) / (CUT_S * CUT_FPS))}
              />
              <span className="wn-cut-time">{cutTime(t)}</span>
              <button type="button" className="wn-cut-use" onClick={() => setCover(t)}>
                Use this frame
              </button>
            </div>
          </div>
        ) : (
          <div className="wn-cut" data-done="">
            <div className="wn-premiere">
              <span className="wn-premiere-cover">
                <Scene t={cover} id="wn-cover" />
                <b className="wn-cut-title">Afterglow</b>
              </span>
              <span className="wn-premiere-info">
                <b>Premiere</b>
                <span>Friday, 8 pm</span>
                <i>Get tickets</i>
              </span>
            </div>
            <p className="wn-cut-done" role="status">
              <Glyph name="check" size={16} />
              <b>Cover applied</b>
              <span>at {cutTime(cover)}</span>
              <button type="button" className="wn-cut-again" onClick={() => setCover(null)}>
                Choose again
              </button>
            </p>
          </div>
        )}
      </section>
    </div>
  )
}

/** A press on a page, and the agent it reaches. */
function ClickPicture() {
  return (
    <div className="wn-click">
      <span className="wn-click-page">
        <b>Approve the plan</b>
        <i>Approve</i>
      </span>
      <span className="wn-click-way" />
      <span className="wn-click-agent">
        <span className="cp-mk">
          <AppMark harness="claude-code" size={12} />
        </span>
        Claude Code
        <Glyph name="check" size={14} />
      </span>
    </div>
  )
}

/** One small screen of the site, as the new look draws it: the bar, a few pages and the pill. */
function LookScreen({ scheme, phone = false }: { scheme: 'dark' | 'light'; phone?: boolean }) {
  // What each card's picture is: colour bars, a chart, lines of words and a warm page
  const cards = phone ? ['bars', 'chart'] : ['bars', 'chart', 'words', 'warm']
  return (
    <div className={`wn-look-screen${phone ? ' wn-look-screen--phone' : ''}`} data-scheme={scheme}>
      <span className="wn-look-bar">
        <b className="wn-look-mark">
          it
          <i />
        </b>
        {!phone && (
          <span className="wn-look-tabs">
            <span data-on="">Pages</span>
            <span>Machines</span>
            <span>Displays</span>
          </span>
        )}
      </span>
      <span className="wn-look-grid">
        {cards.map((kind) => (
          <span key={kind} className="wn-look-card">
            <span className="wn-look-thumb" data-kind={kind}>
              {kind === 'bars' && [0, 1, 2, 3].map((i) => <i key={i} />)}
              {kind === 'chart' && [5, 8, 6, 10, 12].map((h) => <i key={h} style={{ height: `${h * 3}px` }} />)}
              {kind === 'words' && [0, 1, 2].map((i) => <i key={i} />)}
            </span>
            <span className="wn-look-line" />
            <span className="wn-look-line wn-look-line--short" />
          </span>
        ))}
      </span>
      <span className="wn-look-pill">
        <i className="wn-look-plus" />
      </span>
    </div>
  )
}

/** The site in its new look: on pure black and on light grey, and on a phone. */
function LookPicture() {
  return (
    <div className="wn-look" aria-hidden="true">
      <LookScreen scheme="dark" />
      <LookScreen scheme="light" />
      <LookScreen scheme="dark" phone />
    </div>
  )
}

/** What each small page on the grid shows, in turn: a chart, lines of words, panels and a picture. */
const KINDS = ['chart', 'words', 'panels', 'picture'] as const

/** Pages slide past in three columns, each card a picture of its page with its name under it. */
function GridPicture() {
  return (
    <div className="wn-speed">
      {['Field notes', 'Release plan', 'Roadmap', 'Lisbon', 'Test runs', 'Reading list', 'Moodboard', 'Daily brief', 'Forecast'].map((title, i) => {
        const kind = KINDS[i % KINDS.length]!
        return (
          <span key={title} className="wn-speed-card" style={{ '--seed-h': (i * 137) % 360 } as CSSProperties}>
            <span className="wn-speed-page" data-kind={kind}>
              <i className="wn-speed-head" />
              {kind === 'chart' && [4, 7, 5, 9, 11].map((h) => <i key={h} className="wn-speed-bar" style={{ height: `${h * 4}%` }} />)}
              {kind === 'words' && [0, 1, 2].map((n) => <i key={n} className="wn-speed-text" />)}
              {kind === 'panels' && [0, 1, 2].map((n) => <i key={n} className="wn-speed-panel" />)}
              {kind === 'picture' && <i className="wn-speed-sun" />}
            </span>
            <b>{title}</b>
          </span>
        )
      })}
    </div>
  )
}

/**
 * Everything that is new, in the order it is read. A change that adds something to tell adds an
 * entry here: a picture drawn with the site's own styles, or a figure said large.
 */
export const NEWS: News[] = [
  {
    id: 'pill',
    headline: 'Start an agent from Pages',
    sentence: 'Tap the pill, pick an agent and say what you need.',
    picture: ComposerPicture,
    owners: true,
  },
  {
    id: 'calls',
    headline: 'Your agent can ask you',
    sentence: 'When your agent needs a decision, answer from the pill without going back to the page.',
    picture: CoverPicture,
    live: true,
    owners: true,
  },
  {
    id: 'look',
    headline: 'A new look',
    sentence: 'Pure black or quiet grey, fewer words and more pictures, on every screen.',
    picture: LookPicture,
  },
  {
    id: 'speed',
    headline: 'Smoother scrolling',
    sentence: 'Cards show a still picture of each page, opened or not; a page drawn by its scripts needs a browser on the computer It runs on.',
    picture: GridPicture,
  },
  {
    id: 'clicks',
    headline: 'More reliable clicks',
    sentence: 'A click made just as its tab closes is sent all the same.',
    picture: ClickPicture,
  },
]

const hearers = new Set<(open: boolean) => void>()
/**
 * What the keys go back to when What's new closes: what opened it, or, where that was a row of a
 * menu that closes as it is chosen, the button that opens the menu.
 */
let openedFrom: HTMLElement | null = null
/** Opens What's new, wherever it is drawn. Counted here, where the person opens it, and never by what it shows (used.ts). */
export function openWhatsNew(): void {
  used('news_open')
  const at = document.activeElement instanceof HTMLElement ? document.activeElement : null
  openedFrom = at?.closest('[role="menu"]')?.parentElement?.querySelector<HTMLElement>('[aria-haspopup="menu"]') ?? at
  for (const fn of hearers) fn(true)
}
/** Whether What's new is open, and how to close it. */
export function useWhatsNew(): [boolean, () => void] {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    hearers.add(setOpen)
    return () => void hearers.delete(setOpen)
  }, [])
  return [open, () => setOpen(false)]
}

/** What's new, one thing at a time: the arrows and its own buttons go from one to the next. A screen, which is not the owner's browser, is told only what is new for it. */
export function WhatsNew({ onClose: close, news: all = NEWS, owner = true }: { onClose: () => void; news?: readonly News[]; owner?: boolean }) {
  const news = owner ? all : all.filter((n) => !n.owners)
  // Closed, the keys go back to what opened it where nothing else has them, once it has gone
  const onClose = () => {
    const back = openedFrom
    close()
    requestAnimationFrame(() => {
      if (back?.isConnected && (document.activeElement === document.body || document.activeElement === null)) back.focus()
    })
  }
  const [at, setAt] = useState(0)
  /** Whether the person has gone from the first thing, which is read as the dialog opens: each after it is said aloud as it comes, since the keyboard stays where it is. */
  const [moved, setMoved] = useState(false)
  // Each thing begins at its top, as the dialog itself opens (dialog.tsx): on a phone on its side Next is
  // at the foot, and the next headline and its picture came up out of sight above it
  const inner = useRef<HTMLDivElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: set anew each time another thing is shown
  useLayoutEffect(() => {
    const panel = inner.current?.closest('.modal-panel')
    if (panel) panel.scrollTop = 0
  }, [at])
  const item = news[Math.min(at, news.length - 1)]
  const last = at >= news.length - 1
  if (!item) return null
  const to = (n: number) => {
    setMoved(true)
    setAt(Math.max(0, Math.min(news.length - 1, n)))
  }
  const Picture = item.picture
  /** The next thing, or on the last, Done: What's new read to its end, which is counted (used.ts). */
  const next = () => {
    if (!last) return to(at + 1)
    used('news_done')
    onClose()
  }
  return (
    <Dialog eyebrow="What’s new" title={item.headline} onClose={onClose} className="wn">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the arrows go from one to the next wherever the keyboard is in it */}
      <div
        ref={inner}
        onKeyDown={(e) => {
          // The arrows in something of the picture's own, as its scrubber, are that thing's
          if ((e.target as HTMLElement).closest('.wn-stage')) return
          if (e.key === 'ArrowRight') to(at + 1)
          else if (e.key === 'ArrowLeft') to(at - 1)
        }}
      >
        {item.live ? (
          <div className="wn-stage" data-live="">
            {Picture && <Picture key={item.id} />}
          </div>
        ) : (
          <div className="wn-stage" aria-hidden="true" inert>
            {item.figure ? <span className="wn-figure">{item.figure}</span> : Picture && <Picture key={item.id} />}
          </div>
        )}
        <p className="wn-line">{item.sentence}</p>
        <Aloud>{moved ? `${item.headline}. ${item.sentence}` : ''}</Aloud>
        <div className="wn-foot">
          <span className="wn-dots">
            {news.map((n, i) => (
              <button
                key={n.id}
                type="button"
                className="wn-dot"
                aria-label={`${i + 1} of ${news.length}: ${n.headline}`}
                aria-current={i === at ? 'step' : undefined}
                onClick={() => to(i)}
              />
            ))}
          </span>
          {at > 0 && (
            // Gone back to the first thing, it goes with the keyboard on it, which Next beside it is then given
            <button ref={handsOn} type="button" className="wn-back" onClick={() => to(at - 1)}>
              Back
            </button>
          )}
          {/* biome-ignore lint/a11y/noAutofocus: the dialog's first step is its own button, which the keys then go from */}
          <button type="button" className="wn-next" autoFocus onClick={next}>
            {last ? 'Done' : 'Next'}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
