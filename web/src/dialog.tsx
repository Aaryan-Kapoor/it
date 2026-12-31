// The one box every dialog of the site is built to, the question asked in it before a step that
// cannot be taken back, and a button that copies what is beside it.
import { Fragment, type ReactNode, type RefObject, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { type Asker, notDone, type Step, Unanswered } from './backend'
import { copy, IconCopy, IconX } from './brand'
import { say } from './notifications'
import { useDialogKeys } from './overlay'
import { SENDING_SAID_MS } from './workspace-words'

/**
 * A dialog over whatever is on screen, named by its title. Escape closes it, and so does a click
 * outside the box, but for one that is `held`, whose step has gone to It and is not answered yet.
 * `eyebrow`, where a dialog has one, says over the title what kind of thing it is.
 *
 * It is drawn in the body, whatever opened it, as a menu of the composer's is (pop.tsx). Drawn where
 * it was opened, it was laid in the bar over a page, whose blur holds what is fixed inside it, or in
 * the open seat, and not over the window; and from the first screen it lay under the pill.
 */
export function Dialog({
  title,
  eyebrow,
  onClose,
  children,
  className = '',
  held = false,
}: {
  title: string
  eyebrow?: string
  onClose: () => void
  children: ReactNode
  className?: string
  held?: boolean
}) {
  // Drawn hidden and shown a moment later, so that it eases in
  const [shown, setShown] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  const named = useId()
  const close = () => held || onClose()
  useDialogKeys(panel, onClose, true, undefined, held)
  useEffect(() => {
    const timer = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(timer)
  }, [])
  // It opens at its top, with its title and its cross in sight, whatever in it has the keyboard:
  // on a short screen the browser had scrolled to the button at its foot that does
  useLayoutEffect(() => {
    if (panel.current) panel.current.scrollTop = 0
  }, [])
  return createPortal(
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes it, wherever the keyboard is
    // biome-ignore lint/a11y/noStaticElementInteractions: the box itself is the dialog
    <div className={`modal-overlay${shown ? ' modal-overlay--visible' : ''}`} onClick={(e) => e.target === e.currentTarget && close()}>
      <div ref={panel} tabIndex={-1} className={`modal-panel ${className}`} role="dialog" aria-modal="true" aria-labelledby={named}>
        <button type="button" className="modal-close" title="Close (esc)" aria-label="Close" aria-disabled={held || undefined} onClick={close}>
          <IconX />
        </button>
        {eyebrow && <div className="modal-eyebrow">{eyebrow}</div>}
        <h2 className="modal-title" id={named}>
          {title}
        </h2>
        {children}
      </div>
    </div>,
    document.body,
  )
}

/** Said by a dialog that shows a code to pair with, opened while It is not there to make one. */
export const CODE_WAITS = 'Can’t reach It. The code is made when It is back.'
/** And where a code it showed has run out meanwhile. */
export const NO_CODE_NOW = 'Can’t reach It to make another.'

/** A question asked before a step that cannot be taken back: what the step is, what follows from it, and the button that takes it, named for the step. */
export interface Asked<T = unknown> {
  title: string
  /**
   * What follows from it. Where that can change while the question is open, as how many browsers go
   * with one, it is worked out from what the component that asks has now (`useAsk`), a sentence each,
   * and nothing in place of one that does not apply. Null, where what was asked about has gone, leaves
   * the last words as they are.
   */
  said: ReactNode | ((now: T) => (ReactNode | false)[] | null)
  /** The button's word, such as Delete or Forget, and never OK */
  act: string
  /** Drawn in red, for a step that loses something */
  danger?: boolean
  /**
   * The step itself, where it cannot be undone. `take` takes it, now or not at all (`askNow`),
   * with the question still open: that closes once it is done, and where it was not, says why and
   * stays to be answered again.
   */
  now?: Now
}
/** A step that cannot be undone, and taking it: for whom, it is told (`askNow`). */
export interface Now extends Step {
  take: (asker: Asker) => Promise<unknown>
}

/**
 * Taking a step that cannot be undone from the question asked before it. Until it has gone to It,
 * which over a poor connection can take seconds, `stop` keeps it from going, as closing the question
 * does. Once it has gone it can be called back no more, and the question is `held` open until It has
 * answered or is given up on. `take` answers whether the step was done. `said` is what the question
 * says of it meanwhile, and why it was not done where it was not.
 */
export function useTaking(): { taking: boolean; held: boolean; take: (now: Now) => Promise<boolean>; stop: () => void; said: ReactNode } {
  const [at, setAt] = useState<'rest' | 'looking' | 'gone' | 'done'>('rest')
  const [failed, setFailed] = useState('')
  // An answer within a moment is not preceded by words that come and go with it, as with a stop
  const [late, setLate] = useState(false)
  const onItsWay = at === 'looking' || at === 'gone'
  useEffect(() => {
    if (!onItsWay) return setLate(false)
    const timer = setTimeout(() => setLate(true), SENDING_SAID_MS)
    return () => clearTimeout(timer)
  }, [onItsWay])
  const mine = useRef<object | null>(null)
  // Nothing goes that was still to go as the component went
  useEffect(
    () => () => {
      mine.current = null
    },
    [],
  )
  const stop = useCallback(() => {
    mine.current = null
    setAt('rest')
    setFailed('')
  }, [])
  const take = useCallback(async (now: Now): Promise<boolean> => {
    if (mine.current) return false
    const me = {}
    mine.current = me
    const wanted = () => mine.current === me
    setAt('looking')
    setFailed('')
    try {
      await now.take({ wanted, gone: () => wanted() && setAt('gone') })
      // Drawn before anything that follows the step: once everything is erased this browser lets go of what it keeps, and drawn after that the site would write some of it anew
      if (wanted()) flushSync(() => setAt('done'))
      return true
    } catch (err) {
      if (wanted()) {
        mine.current = null
        setAt('rest')
        setFailed(notDone(err, now))
      }
      // The question went with the step on its way, as the person did to another view: said over the
      // screen, unless it never went to It
      else if (!(err instanceof Unanswered) || err.sent) say(notDone(err, now), 'error')
      return false
    }
  }, [])
  const said = (
    <>
      {failed && (
        <p className="error" role="alert">
          {failed}
        </p>
      )}
      {late && onItsWay && (
        <p className="modal-sub step-said" role="status">
          {at === 'gone' ? 'Asked of It, which has not answered yet. This can no longer be stopped.' : 'Trying to reach It. Cancel still stops this.'}
        </p>
      )}
    </>
  )
  return { taking: at !== 'rest', held: at === 'gone' || at === 'done', take, stop, said }
}

/**
 * Keeps a question's buttons where they are when its words come to take more lines or fewer, so that
 * a press on its way to one lands on it. A dialog hangs from the top of a wide screen, and is moved up by
 * what it grew, as far as there is room. On a phone it stands on the foot of the screen, and nothing is moved.
 */
function useStill(question: unknown, lede: RefObject<HTMLElement | null>, foot: RefObject<HTMLElement | null>): void {
  const was = useRef<{ question: unknown; words: string | null; at: number } | null>(null)
  useLayoutEffect(() => {
    const panel = foot.current?.closest<HTMLElement>('.modal-panel')
    if (!panel || !foot.current) {
      was.current = null
      return
    }
    // Not as it is seen, since it eases in, but as it is laid out
    const at = () => panel.offsetTop + (foot.current?.offsetTop ?? 0)
    const words = lede.current?.textContent ?? null
    const before = was.current
    if (!before || before.question !== question) panel.style.marginTop = ''
    else if (before.words !== words) {
      const up = Math.min(at() - before.at, Math.max(0, panel.offsetTop - 8))
      if (up) panel.style.marginTop = `${(Number.parseFloat(panel.style.marginTop) || 0) - up}px`
    }
    was.current = { question, words, at: at() }
  })
}

/**
 * Asks the person before a step that cannot be taken back, in the site's own dialog, as Erase
 * everything does, and not in the browser's grey box, which is drawn outside the site's look and
 * names its buttons OK and Cancel. `ask` answers true once the person presses the button named
 * for the step, and false where they cancel, close the dialog or press Escape, or where another
 * question takes its place. A step that cannot be undone is given with the question, as `now`, and
 * true is then answered once it is done. What is answered last lets the question go, as no, where what
 * it asks about has gone by itself, and leaves one whose step has gone to It. The keyboard starts on Cancel, so that Enter pressed on the
 * way does no harm, and goes back where it was once the dialog closes. `now` is what the words of a
 * question that change while it is open are worked out from. Draw what is returned beside
 * the rest of the component, which renders nothing while no question is asked:
 *
 *   const [ask, asking] = useAsk()
 *   if (await ask({ title: 'Turn on Auto-wake?', said: 'You can turn it off under Machines.', act: 'Turn on Auto-wake' })) turnOn()
 *   return <>{…}{asking}</>
 */
export function useAsk<T = undefined>(now?: T): [(asked: Asked<T>) => Promise<boolean>, ReactNode, () => void] {
  const [open, setOpen] = useState<(Asked<T> & { answer: (yes: boolean) => void }) | null>(null)
  const pending = useRef<((yes: boolean) => void) | null>(null)
  const { taking, held, take, stop, said } = useTaking()
  // A question left open as the component goes is answered no, so that nothing waits on it for ever
  useEffect(() => () => pending.current?.(false), [])
  const ask = useCallback(
    (asked: Asked<T>) =>
      new Promise<boolean>((resolve) => {
        pending.current?.(false)
        const answer = (yes: boolean) => {
          if (pending.current !== answer) return
          pending.current = null
          stop()
          setOpen(null)
          resolve(yes)
        }
        pending.current = answer
        setOpen({ ...asked, answer })
      }),
    [stop],
  )
  const letGo = useCallback(() => void (held || pending.current?.(false)), [held])
  const press = async ({ now, answer }: NonNullable<typeof open>) => {
    if (!now || (await take(now))) answer(true)
  }
  const lede = useRef<HTMLParagraphElement>(null)
  const foot = useRef<HTMLDivElement>(null)
  useStill(open, lede, foot)
  const last = useRef<{ open: typeof open; said: (ReactNode | false)[] } | null>(null)
  const changes = typeof open?.said === 'function'
  if (typeof open?.said === 'function') {
    const said = open.said(now as T)
    if (said || last.current?.open !== open) last.current = { open, said: said ?? [] }
  }
  const asking = open && (
    <Dialog title={open.title} onClose={() => open.answer(false)} className="asking" held={held}>
      {/* A sentence that changes while the question is open is said aloud, and the others are not said again */}
      <p ref={lede} className="modal-lede" aria-live={changes ? 'polite' : undefined}>
        {typeof open.said === 'function'
          ? last.current?.said.map(
              (sentence, i) =>
                sentence && (
                  // biome-ignore lint/suspicious/noArrayIndexKey: each sentence has its place, which stays empty where it does not apply
                  <Fragment key={i}>
                    {i > 0 && ' '}
                    <span>{sentence}</span>
                  </Fragment>
                ),
            )
          : open.said}
      </p>
      {said}
      <div ref={foot} className="modal-actions">
        {/* None is disabled while the step is taken, which would take the keyboard from it: it is pressed again where the step was not done */}
        <button type="button" className={open.danger ? 'danger solid' : 'primary'} aria-disabled={taking || undefined} onClick={() => void press(open)}>
          {open.act}
        </button>
        {/* biome-ignore lint/a11y/noAutofocus: the safe choice has the keyboard as the question opens */}
        <button type="button" autoFocus aria-disabled={held || undefined} onClick={() => held || open.answer(false)}>
          Cancel
        </button>
      </div>
    </Dialog>
  )
  return [ask, asking, letGo]
}

/**
 * The parts of a command's words that `breakable` may break between, and the spaces. They are
 * matched, and not split with a look behind: Safari before 16.4 refuses the whole of a script that
 * has one.
 */
const PARTS = /\s+|(?:[^\s/?&=.]|[/?&=](?=\/)|\.(?![A-Za-z]))+[/?&=.]?|[/?&=.]/g

/**
 * A command's words, with a place to break after each slash but the first of two, and after a dot or a mark of a query
 * that comes before more of an address, so that a long address goes onto the next line a part at
 * a time rather than at any letter. A part with a hyphen is kept whole: broken at its hyphen, it
 * would read as two words, or as a hyphen at the end of the line that is not there. The words
 * themselves are unchanged, and so is what is copied.
 */
export function breakable(text: string): ReactNode[] {
  const out: ReactNode[] = []
  let at = 0
  let spaced = true
  for (const part of text.match(PARTS) ?? []) {
    // Each part is known by where it falls in the words, which no other part shares
    if (/^\s/.test(part)) out.push(part)
    else {
      if (!spaced) out.push(<wbr key={`at-${at}`} />)
      out.push(
        part.includes('-') ? (
          <span key={`part-${at}`} className="nobr">
            {part}
          </span>
        ) : (
          part
        ),
      )
    }
    spaced = /^\s/.test(part)
    at += part.length
  }
  return out
}

/** How long a button that copies says what became of it. */
const COPIED_SAID_MS = 1600
/**
 * Something to copy, in letters of one width, with the button that copies it. `prompt` puts the
 * shell's prompt before it, `$` or the one it names. With a `title`, the title and the button
 * have a line of their own over it, and the words the whole width under them, which is how a
 * long command is shown whole.
 */
export function Copyable({
  text,
  label = 'Copy',
  prompt = false,
  title,
  about,
}: {
  text: string
  label?: string
  prompt?: boolean | string
  title?: string
  /** What is copied, where there are several to copy, so that each button is told from the others by whoever hears it */
  about?: string
}) {
  // What the last press came to. Each press makes its own, so that its words are there for their whole
  // time after an earlier one's, and nothing is left to go off once the button is gone
  const [pressed, setPressed] = useState<{ said: string } | null>(null)
  useEffect(() => {
    if (!pressed) return
    const over = setTimeout(() => setPressed(null), COPIED_SAID_MS)
    return () => clearTimeout(over)
  }, [pressed])
  const said = pressed?.said ?? ''
  const button = (
    <button type="button" className="copyable-btn" onClick={async () => setPressed({ said: (await copy(text)) ? 'Copied' : 'Copy failed' })}>
      <IconCopy />
      {said || label}
      {(about ?? title) && !said && <span className="sr-only">{`: ${about ?? title}`}</span>}
    </button>
  )
  // What became of the copying is said aloud too, as the button's own words changing is not always
  const told = (
    <span className="sr-only" role="status">
      {said}
    </span>
  )
  const words = (
    <>
      {prompt && <span className="copyable-prompt">{prompt === true ? '$' : prompt}</span>}
      <code className="copyable-text">{breakable(text)}</code>
    </>
  )
  if (title)
    return (
      <div className="copyable copyable--titled">
        <div className="copyable-head">
          <span className="copyable-title">{title}</span>
          {button}
          {told}
        </div>
        <div className="copyable-body">{words}</div>
      </div>
    )
  return (
    <div className="copyable">
      {words}
      {button}
      {told}
    </div>
  )
}

/**
 * Why something stands as it does, a press away: a small i beside it, which shows the words
 * under it and hides them again. Hidden, they are out of the way of the eye and of a screen
 * reader alike, and the button says whether they are shown.
 */
export function Why({ about, children, tail }: { about: string; children: ReactNode; tail?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const button = (
    <button
      type="button"
      className="why"
      aria-expanded={open}
      aria-controls={id}
      aria-label={`Why: ${about}`}
      title={open ? 'Hide why' : 'Why'}
      onClick={() => setOpen(!open)}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <circle cx="8" cy="8" r="6.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <path d="M8 7.2v4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="8" cy="4.9" r="0.95" fill="currentColor" />
      </svg>
    </button>
  )
  return (
    <>
      {/* The last word before it, given as `tail`, keeps it company on its line, so that it is never left on one by itself */}
      {tail === undefined ? (
        button
      ) : (
        <span className="nobr">
          {tail}
          {button}
        </span>
      )}
      <span id={id} className="row-detail why-said" hidden={!open}>
        {children}
      </span>
    </>
  )
}
