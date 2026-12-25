// The pill's first word to someone who has not used it yet: one short note over the pill at rest,
// which says what it is for, opens the composer or What's new, and goes for good once it is closed,
// or once the pill is used. It never takes the keyboard, and is not drawn while the pill holds
// anything or a call waits, so it comes between the person and nothing they are doing.
import { useEffect, useRef, useState } from 'react'
import { IconX } from './brand'
import { measuring } from './edges'
import { used, useShown } from './used'
import { openWhatsNew } from './whatsnew'

/** Where this browser keeps that the note was seen to its end. */
const SEEN = 'it.pillHint'

function store(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}
/** Whether the note has been closed, or the pill used, in this browser. */
export const pillHinted = (): boolean => store()?.getItem(SEEN) === 'seen'
/** The note is not to be drawn again in this browser. */
export const notePillHinted = (): void => {
  try {
    store()?.setItem(SEEN, 'seen')
  } catch {
    // Where nothing can be kept, the note goes for as long as the tab is open, which is all there is
  }
}

/**
 * How much of the foot of the screen the note takes over the pill: its own height and the gap
 * under it. What scrolls under the pill keeps that much more room at its foot while the note is
 * there, so that nothing is left under it (grid.css).
 */
const noteRoom = measuring('--pl-note-h', (el) => el.offsetHeight + 12)

const hasKeys = (): boolean => document.activeElement?.closest('.pl-hint') != null

/** The note itself, over the pill. `onTry` opens the composer. `onGone` is told whether the keyboard was in the note, which the pill then has. */
export function PillHint({ onTry, onGone }: { onTry: () => void; onGone: (keys: boolean) => void }) {
  const [going, setGoing] = useState(false)
  // Counted once a day at most, however often it is drawn (used.ts)
  useShown('pill_hint', !going)
  // Closed in another tab of this browser, it goes from this one too, as it would on a reload
  const gone = useRef(onGone)
  gone.current = onGone
  useEffect(() => {
    const away = (e: StorageEvent) => {
      if (e.key !== SEEN || e.newValue !== 'seen') return
      setGoing(true)
      gone.current(hasKeys())
    }
    addEventListener('storage', away)
    return () => removeEventListener('storage', away)
  }, [])
  const done = (then?: () => void) => {
    notePillHinted()
    setGoing(true)
    // Before what follows, which gives the keyboard back to what has it now
    onGone(hasKeys())
    then?.()
  }
  if (going) return null
  return (
    <aside
      ref={noteRoom}
      className="pl-hint"
      aria-label="New"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.preventDefault()
        used('hint_dismiss')
        done()
      }}
    >
      <p>
        <b className="pl-hint-new">New</b> Start an agent from here.<span className="pl-hint-rest"> When one needs you, it shows up here too.</span>
      </p>
      <span className="pl-hint-row">
        <button
          type="button"
          className="pl-hint-try"
          onClick={() => {
            used('hint_try')
            done(onTry)
          }}
        >
          Try it
        </button>
        <button type="button" className="pl-hint-more" onClick={() => done(openWhatsNew)}>
          What’s new
        </button>
        <button
          type="button"
          className="pl-hint-x"
          aria-label="Dismiss"
          title="Dismiss"
          onClick={() => {
            used('hint_dismiss')
            done()
          }}
        >
          <IconX />
        </button>
      </span>
    </aside>
  )
}
