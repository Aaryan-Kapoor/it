// The pill: one glass capsule that floats at the foot of the grid of pages. At rest it holds the
// plus that attaches files, its words ("Make something new", which change now and then to say what
// else it does, or the draft that was left), the count of the pages that need the person and of
// those at work, what a start would run with, and the key that opens it. Pressed, it grows into
// the composer, with the grid behind it dimmed; the count pressed, it grows into the window that
// goes through the calls, with nothing behind it dimmed (calls.tsx). Each closes back into it.
// This one component owns the pill's shape and what is in it: `holds` says which, and each thing
// it can hold is one branch of what it draws, in a shape of its own (pill.css), which it is drawn
// growing or shrinking into (morph.ts). It holds one thing at a time, so the composer and the
// window are never both open, and the draft is kept whichever is.
//
// The draft, what is attached to it and the screen it is to be shown on are kept in this tab for
// as long as it is open, so that closing the composer, or leaving Pages and coming back, loses
// nothing. A start that is answered after its composer was closed lets go of what it sent, and of
// nothing written since. A start made from the composer leaves its glass to fly to the card it
// made. Files dropped anywhere on Pages are attached, and open the composer. A letter typed while the
// keys are on the pill at rest, on its words or its count, where Escape leaves them, opens the
// composer with the letter after the draft.
import { TAKES } from '@it/protocol'
import { type KeyboardEvent, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { appName } from './appmark'
import { changeDraft, draftOf, useAttach, useDraft } from './attach'
import { CallCount, CallWindow, useQueue } from './calls'
import { Composer, type Sent, useStarting } from './composer'
import { useChoices } from './composer-choices'
import { stayKept } from './composer-data'
import { AppBox, type MenuName } from './composer-menus'
import { Glyph } from './glyphs'
import { useBackendTakes, whenLetGo } from './lib'
import { type Look, lookOf, morph, stillPlease, takeOff } from './morph'
import { notePillHinted, PillHint, pillHinted } from './pillhint'
import { pressClosedMenu, usePhone } from './pop'
import type { MachineRow, ScreenRow } from './start-data'
import { onStartFill, type StartFill, takeStartFiles, takeStartFill } from './startfill'
import { used } from './used'
import './pill.css'

/** The name the draft of something new is kept under, among the drafts of this tab. */
const DRAFT = 'it:new'

/** What the pill can hold: its words at rest, the composer, or the window of the calls that are open. */
export type PillHolds = 'rest' | 'composer' | 'calls'

/** What the pill is asked for from elsewhere on Pages: to open with a letter typed, or with words added to the draft. */
interface Asked {
  typed?: string
  words?: string
  /** Asked for by a key typed on Pages, which the counts of how It is used tell from other ways (used.ts). */
  by?: 'keyboard'
}
let asked: Asked | null = null
const hearers = new Set<() => void>()
/**
 * Opens the composer in the pill's place, where the pill is drawn. `typed` is a letter that was
 * typed elsewhere on Pages, which lands in the words, and `words` are added to the draft on a
 * line of their own, as the words of a search that found nothing are. Nothing is started by it.
 */
export function openPill(what: Asked = {}): void {
  asked = what
  for (const fn of hearers) fn()
}

/** The screen something new is to be shown on, kept until the next start. Nothing is this screen. */
let showKept: string | null = null
/** Whether the composer has more room, kept from one opening to the next while the tab is open. */
let bigKept = false

// What was written and not sent is the person's own: it goes when this browser lets go of what it keeps for them
whenLetGo(() => {
  showKept = null
  changeDraft(DRAFT, () => ({ text: '', files: [], failed: null }))
})

/**
 * What the words at rest say in turn, each for a while: what the pill is for, and what else it
 * does. The last is said only where files can be given with a start.
 */
const SAYS = ['Make something new', 'Fix it, plan it, write it, watch it', 'Drop a file here to start from it']
/** How long each is said, and how long one takes to go and the next to come. */
const SAY_MS = 4600
const SAY_TURN_MS = 460
/** How long the dim behind the composer takes to come and to go. */
const VEIL_MS = 260

/** Which menu a failed start's choice to change opens. */
const PICKS: Record<NonNullable<StartFill['pick']>, MenuName> = { app: 'model', mode: 'asks', machine: 'machine', folder: 'folder' }

export function Pill({
  machines,
  screens,
  now,
  working = 0,
  onWorking,
  onStarted,
}: {
  machines: readonly MachineRow[]
  screens: readonly ScreenRow[]
  now: number
  /** How many pages are at work, counted at the pill's end. */
  working?: number
  /** Shows the pages that are at work. */
  onWorking?: () => void
  /** Told once a start is made: the page it made, and whether the person asked for it to be opened. */
  onStarted: (key: string, open: boolean) => void
}) {
  const phone = usePhone()
  const takesFiles = useBackendTakes(TAKES.workspaceFiles)
  const [holds, setHolds] = useState<PillHolds>('rest')
  const [big, setBigNow] = useState(bigKept)
  const setBig = (to: boolean) => {
    bigKept = to
    setBigNow(to)
  }
  const [opened, setOpened] = useState<{ pick?: MenuName; note?: string } | null>(null)
  const [draft, change] = useDraft(DRAFT)
  const [refusedFiles, setRefusedFiles] = useState<string | null>(null)
  const att = useAttach(setRefusedFiles, [draft.files, (files) => change((d) => ({ ...d, files: files(d.files) }))])
  const c = useChoices(machines, now)
  const [show, setShown] = useState<string | null>(showKept)
  const [dropping, setDropping] = useState(false)
  const shell = useRef<HTMLDivElement>(null)
  const words = useRef<HTMLButtonElement>(null)
  const count = useRef<HTMLButtonElement>(null)
  const calls = useQueue()
  const whoId = useId()
  /** Whether the pill's first word has been closed, or the pill used, in this browser (pillhint.tsx). */
  const [hinted, setHinted] = useState(pillHinted)
  const holdsNow = useRef(holds)
  holdsNow.current = holds
  /** Set where the next change of shape is made at once: a start, whose glass flies instead. */
  const quick = useRef(false)
  /** The person opens the composer, counted by how where it was not open already (used.ts). */
  const openComposer = (how: 'composer_keyboard' | 'composer_click' | 'composer_other') => {
    if (holdsNow.current !== 'composer') used(how)
    setHolds('composer')
  }

  const setText = useCallback((text: string) => change((d) => ({ ...d, text })), [change])
  const setShow = (id: string | null) => {
    showKept = id
    setShown(id)
  }
  /** Whether the pill is to have the keys once it is drawn at rest again, and which of its two buttons. */
  const keysBack = useRef<false | 'words' | 'count'>(false)
  const close = (keys = true) => {
    keysBack.current = keys && 'words'
    setHolds('rest')
    setOpened(null)
    c.quiet()
  }
  /** The window of the calls closes into the pill, and the keys go back to the count that opened it. */
  const closeCalls = (keys: boolean) => {
    keysBack.current = keys && 'count'
    setHolds((was) => (was === 'calls' ? 'rest' : was))
  }
  // The keys go back to the pill, which is where the composer or the window was, as soon as it is drawn: before the next key is pressed
  useLayoutEffect(() => {
    if (holds !== 'rest' || !keysBack.current) return
    const to = keysBack.current === 'count' ? (count.current ?? words.current) : words.current
    keysBack.current = false
    to?.focus({ preventScroll: true })
  }, [holds])

  /**
   * A start was made. What it sent is let go of, from the draft as it stands now: words written
   * since, and files added since, stay. The composer closes where it is the one that sent the
   * start, or where nothing else has been written; one opened since, with other words in it, is
   * left as it is. The start may be answered long after the composer that sent it was drawn, so
   * everything here is read as it is now.
   */
  const startedNow = useRef(onStarted)
  startedNow.current = onStarted
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])
  const made = (key: string, open: boolean, sent: Sent) => {
    const untouched = draftOf(DRAFT).text === sent.text
    change((d) => ({ ...d, text: d.text === sent.text ? '' : d.text, files: d.files.filter((p) => !sent.files.includes(p.id)) }))
    // The screen it is shown on is chosen for one start, and goes back to this one
    setShow(null)
    if (!here.current) return
    if ((sent.here || untouched) && holdsNow.current === 'composer') {
      // The composer is gone at once, and its glass flies to the card the start made, where the person stays on Pages for it
      const box = shell.current?.getBoundingClientRect()
      if (box && !open && stayKept()) takeOff(key, box)
      quick.current = true
      close(false)
    }
    startedNow.current(key, open)
  }

  // Asked for from elsewhere on Pages: a letter typed there lands in the words, and words handed over are added to the draft
  useEffect(() => {
    const take = () => {
      if (!asked) return
      const { typed, words: more, by } = asked
      asked = null
      if (holdsNow.current !== 'composer') used(by === 'keyboard' ? 'composer_keyboard' : 'composer_other')
      if (typed) change((d) => ({ ...d, text: d.text + typed }))
      if (more) change((d) => ({ ...d, text: d.text.trim() ? `${d.text.replace(/\s*$/, '\n')}${more}` : more }))
      setHolds('composer')
    }
    take()
    hearers.add(take)
    return () => {
      hearers.delete(take)
    }
  }, [change])

  // Opened filled in from a start that failed: what was asked, its files, and the choices it was asked with, ready to change
  const fill = (f: StartFill) => {
    setText(f.prompt)
    att.add(takeStartFiles())
    c.fill(f)
    setOpened({ ...(f.pick ? { pick: PICKS[f.pick] } : {}), ...(f.note ? { note: f.note } : {}) })
    setHolds('composer')
  }
  const fillNow = useRef(fill)
  fillNow.current = fill
  useEffect(() => {
    const take = () => {
      const f = takeStartFill()
      if (f) fillNow.current(f)
    }
    take()
    return onStartFill(take)
  }, [])

  // Files dropped anywhere on Pages are attached, and the composer opens with them
  const add = useRef(att.add)
  add.current = att.add
  useEffect(() => {
    if (!takesFiles) return
    let depth = 0
    const files = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')
    const enter = (e: DragEvent) => {
      if (!files(e)) return
      e.preventDefault()
      depth++
      setDropping(true)
    }
    const over = (e: DragEvent) => {
      if (!files(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    }
    const leave = (e: DragEvent) => {
      if (!files(e)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDropping(false)
    }
    const drop = (e: DragEvent) => {
      if (!files(e) || !e.dataTransfer) return
      e.preventDefault()
      depth = 0
      setDropping(false)
      const items = Array.from(e.dataTransfer.items ?? [])
      add.current(
        Array.from(e.dataTransfer.files).map((f, i) => {
          if (!isFolder(items[i])) return f
          const folder = f as File & { folder?: boolean }
          folder.folder = true
          return folder
        }),
      )
      if (holdsNow.current !== 'composer') used('composer_other')
      setHolds('composer')
    }
    document.addEventListener('dragenter', enter)
    document.addEventListener('dragover', over)
    document.addEventListener('dragleave', leave)
    document.addEventListener('drop', drop)
    return () => {
      document.removeEventListener('dragenter', enter)
      document.removeEventListener('dragover', over)
      document.removeEventListener('dragleave', leave)
      document.removeEventListener('drop', drop)
    }
  }, [takesFiles])

  // Where a phone's keyboard lies over the window and does not make it smaller, the composer is lifted over it
  useEffect(() => {
    const view = window.visualViewport
    if (!view) return
    const tell = () => document.documentElement.style.setProperty('--kb', `${Math.max(0, Math.round(innerHeight - view.height - view.offsetTop))}px`)
    tell()
    view.addEventListener('resize', tell)
    view.addEventListener('scroll', tell)
    return () => {
      view.removeEventListener('resize', tell)
      view.removeEventListener('scroll', tell)
      document.documentElement.style.removeProperty('--kb')
    }
  }, [])

  const typed = draft.text.trim()
  // The words of a start on its way are no draft: they are kept until it is made, and said to be starting
  const starting = useStarting()
  const draftSaid = typed && starting === draft.text ? 'Starting' : 'Draft'
  const needs = calls.queue.length
  // The pill used, by whatever way it was opened, is the first word seen to its end
  useEffect(() => {
    if (holds === 'rest' || hinted) return
    notePillHinted()
    setHinted(true)
  }, [holds, hinted])
  const shape = holds === 'rest' ? 'rest' : holds === 'calls' ? 'window' : big && !phone ? 'room' : 'composer'

  // The pill is drawn changing from the shape it had to the one it has now. How it looked is read
  // as it is drawn anew, before the change is put on the screen, part way through a change too
  const drawn = useRef(shape)
  const was = useRef<Look | null>(null)
  if (drawn.current === shape) was.current = null
  else if (shell.current && !was.current) was.current = lookOf(shell.current)
  useLayoutEffect(() => {
    if (drawn.current === shape) return
    drawn.current = shape
    const from = was.current
    was.current = null
    const el = shell.current
    if (!el || !from) return
    if (quick.current) {
      quick.current = false
      for (const a of el.getAnimations?.() ?? []) a.cancel()
      return
    }
    morph(el, from)
  }, [shape])

  // The dim behind the composer comes and goes over a quarter of a second, and takes no press as it goes
  const dimmed = holds === 'composer'
  const [veil, setVeil] = useState<'on' | 'going' | null>(null)
  // Nothing behind the window of the calls is dimmed, a dim that is going included
  const veilNow = dimmed ? 'on' : holds === 'calls' ? null : veil === 'on' ? (stillPlease() ? null : 'going') : veil
  const veilEl = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    setVeil(veilNow)
    if (veilNow !== 'going') return
    // It goes when its fading ends, or after as long where nothing fades
    if (veilEl.current?.getAnimations?.().length) return
    const gone = setTimeout(() => setVeil(null), VEIL_MS)
    return () => clearTimeout(gone)
  }, [veilNow])

  // The words at rest change now and then, while nothing is written and nothing asks for stillness
  const says = takesFiles ? SAYS : SAYS.slice(0, 2)
  const [sayAt, setSayAt] = useState(0)
  const [turning, setTurning] = useState<'out' | 'in' | null>(null)
  useEffect(() => {
    if (holds !== 'rest' || typed || stillPlease()) return
    let next: ReturnType<typeof setTimeout> | undefined
    let frame = 0
    const every = setInterval(() => {
      if (document.hidden) return
      setTurning('out')
      next = setTimeout(() => {
        setSayAt((n) => n + 1)
        setTurning('in')
        // Drawn once below its place, and then moved up into it
        frame = requestAnimationFrame(() => (frame = requestAnimationFrame(() => setTurning(null))))
      }, SAY_TURN_MS)
    }, SAY_MS)
    return () => {
      clearInterval(every)
      clearTimeout(next)
      cancelAnimationFrame(frame)
      setTurning(null)
    }
  }, [holds, typed])

  /** Shakes the pill: Enter was pressed with nothing written, which starts nothing. */
  const nope = () => {
    const el = shell.current
    if (!el || stillPlease() || typeof el.animate !== 'function') return
    el.animate(
      [{ transform: 'none' }, { transform: 'translateX(-5px)', offset: 0.25 }, { transform: 'translateX(5px)', offset: 0.75 }, { transform: 'none' }],
      {
        duration: 320,
        easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
      },
    )
  }
  /** The plus at rest: the composer opens, and the browser's chooser of files with it. */
  const attachNow = () => {
    openComposer('composer_other')
    att.choose()
  }

  /**
   * A letter typed while the keys are on the pill, as they are once the composer or the window of
   * the calls closes, opens the composer with the letter after the draft, as a letter typed
   * elsewhere on Pages does.
   */
  const typeIn = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return
    if (e.key.length !== 1 || !/\S/.test(e.key) || e.key === '/' || document.querySelector('[role="dialog"], [role="menu"]')) return
    e.preventDefault()
    openPill({ typed: e.key, by: 'keyboard' })
  }

  const flat = typed.replace(/\s+/g, ' ')
  const who = c.app && c.machine ? `${c.model?.name ?? appName(c.app.harness)} · ${c.machine.name}` : null
  return (
    <>
      {/* What is behind the composer is dimmed. Nothing behind a call is */}
      {veilNow && (
        <div
          ref={veilEl}
          className="pl-veil"
          aria-hidden="true"
          data-going={veilNow === 'going' ? '' : undefined}
          onClick={() => dimmed && !pressClosedMenu() && close()}
          onAnimationEnd={(e) => e.animationName === 'pl-out' && setVeil((was) => (was === 'going' ? null : was))}
        />
      )}
      <div className="pl-dock" data-shape={shape}>
        {takesFiles && att.chooser}
        {!hinted && holds === 'rest' && needs === 0 && !typed && <PillHint onTry={() => setHolds('composer')} onGone={() => setHinted(true)} />}
        <div className="pl" ref={shell} data-shape={shape} data-drop={dropping ? '' : undefined}>
          {holds === 'rest' ? (
            <div className="pl-rest">
              {takesFiles && (
                <button type="button" className="pl-add" title="Attach files" aria-label="Attach files" onClick={attachNow}>
                  <Glyph name="plus" size={18} />
                </button>
              )}
              {/* The whole pill opens the composer, but where something of its own is pressed */}
              <button
                ref={words}
                type="button"
                className="pl-words"
                aria-label={typed ? `${draftSaid}: ${flat}` : 'Make something new'}
                aria-describedby={who ? whoId : undefined}
                onClick={() => openComposer('composer_click')}
                onKeyDown={typeIn}
              />
              <span className="pl-say" aria-hidden="true">
                <span data-draft={typed ? '' : undefined} data-turning={turning ?? undefined}>
                  {typed ? (
                    <>
                      <small>{draftSaid}</small>
                      {flat}
                    </>
                  ) : (
                    says[sayAt % says.length]
                  )}
                </span>
              </span>
              {(needs > 0 || working > 0) && (
                <span className="pl-live">
                  {needs > 0 && (
                    <CallCount
                      ref={count}
                      n={needs}
                      onKeyDown={typeIn}
                      onOpen={() => {
                        used('calls_open')
                        setHolds('calls')
                      }}
                    />
                  )}
                  {working > 0 && (
                    <button type="button" className="pl-n pl-working" aria-label={`${working} working. Show them`} onClick={onWorking}>
                      <i aria-hidden="true" />
                      <b>
                        {working}
                        <span> working</span>
                      </b>
                    </button>
                  )}
                </span>
              )}
              {who && (
                <span className="pl-who" id={whoId}>
                  <AppBox harness={c.app!.harness} />
                  <span>{who}</span>
                </span>
              )}
              <span className="pl-key" aria-hidden="true">
                /
              </span>
            </div>
          ) : holds === 'calls' ? (
            <CallWindow queue={calls.queue} later={calls.later} onLater={calls.putOff} onClose={closeCalls} />
          ) : (
            <Composer
              c={c}
              screens={screens}
              now={now}
              text={draft.text}
              onText={setText}
              att={att}
              refusedFiles={refusedFiles}
              onRefusedFiles={setRefusedFiles}
              show={show}
              onShow={setShow}
              big={big && !phone}
              onBig={setBig}
              opened={opened}
              onClose={close}
              onNope={nope}
              onStarted={made}
            />
          )}
        </div>
      </div>
    </>
  )
}

const isFolder = (item: DataTransferItem | undefined): boolean => {
  try {
    return (item as (DataTransferItem & { webkitGetAsEntry?: () => { isDirectory: boolean } | null }) | undefined)?.webkitGetAsEntry?.()?.isDirectory === true
  } catch {
    return false
  }
}
