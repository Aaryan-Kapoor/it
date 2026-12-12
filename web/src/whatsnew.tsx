// What is new in It, shown one thing at a time in the site's own dialog: a picture of it, drawn
// with the very styles the site draws it with, one headline and one sentence. It is opened from the
// bar's More menu, and from the pill's first word to someone who has not used it yet (pillhint.tsx),
// and never by itself. Another change adds its own panel to NEWS, in the place it should be read.
import { type ReactNode, useEffect, useState } from 'react'
import { AppMark } from './appmark'
import { Dialog } from './dialog'
import { Glyph } from './glyphs'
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
  /** A figure said large instead of a picture, such as how much faster something is. */
  figure?: string
}

/** The pill at rest, as it stands at the foot of Pages, with what needs the person counted. */
function PillAtRest({ needs }: { needs: number }) {
  return (
    <div className="pl" data-shape="rest">
      <div className="pl-rest">
        <span className="pl-add">
          <Glyph name="plus" size={18} />
        </span>
        <span className="pl-say">
          <span>Make something new</span>
        </span>
        {needs > 0 && (
          <span className="pl-live">
            <span className="pl-n pl-need">
              <i />
              <b>
                {needs}
                <span> need you</span>
              </b>
            </span>
          </span>
        )}
        <span className="pl-who">
          <span className="cp-mk">
            <AppMark harness="claude-code" size={12} />
          </span>
          <span>Opus · studio</span>
        </span>
        <span className="pl-key">/</span>
      </div>
    </div>
  )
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
            <Glyph name="up" size={18} />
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

/** The window of the calls, with the small page an agent sent and the pill's count beneath it. */
function CallsPicture() {
  return (
    <div className="wn-calls">
      <div className="pl" data-shape="window">
        <section className="cw">
          <header className="cw-head">
            <span className="cw-name">
              <span>Launch plan</span>
            </span>
            <span className="cw-gap" />
            <span className="cw-pager">
              <span className="cw-place">1 of 2</span>
            </span>
            <span className="cw-later">Later</span>
          </header>
          <div className="wn-call-page">
            <b>Ship on Thursday or Friday?</b>
            <span>
              <i data-on="">Thursday</i>
              <i>Friday</i>
            </span>
          </div>
        </section>
      </div>
      <PillAtRest needs={2} />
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
  },
  {
    id: 'calls',
    headline: 'Your agent can call you',
    sentence: 'When an agent needs you, open the count on the pill and answer without leaving Pages.',
    picture: CallsPicture,
  },
  {
    id: 'clicks',
    headline: 'More reliable clicks',
    sentence: 'A click made just as its tab closes is sent all the same.',
    picture: ClickPicture,
  },
]

const hearers = new Set<(open: boolean) => void>()
/** Opens What's new, wherever it is drawn. */
export function openWhatsNew(): void {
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

/** What's new, one thing at a time: the arrows and its own buttons go from one to the next. */
export function WhatsNew({ onClose, news = NEWS }: { onClose: () => void; news?: readonly News[] }) {
  const [at, setAt] = useState(0)
  const item = news[Math.min(at, news.length - 1)]
  const last = at >= news.length - 1
  if (!item) return null
  const to = (n: number) => setAt(Math.max(0, Math.min(news.length - 1, n)))
  return (
    <Dialog eyebrow="What’s new" title={item.headline} onClose={onClose} className="wn">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the arrows go from one to the next wherever the keyboard is in it */}
      <div
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') to(at + 1)
          else if (e.key === 'ArrowLeft') to(at - 1)
        }}
      >
        <div className="wn-stage" aria-hidden="true" inert>
          {item.figure ? <span className="wn-figure">{item.figure}</span> : item.picture?.()}
        </div>
        <p className="wn-line">{item.sentence}</p>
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
            <button type="button" className="wn-back" onClick={() => to(at - 1)}>
              Back
            </button>
          )}
          {/* biome-ignore lint/a11y/noAutofocus: the dialog's first step is its own button, which the keys then go from */}
          <button type="button" className="wn-next" autoFocus onClick={() => (last ? onClose() : to(at + 1))}>
            {last ? 'Done' : 'Next'}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
