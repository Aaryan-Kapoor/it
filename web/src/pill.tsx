// The pill: one glass capsule that floats at the foot of the grid of pages. At rest it holds the
// words "Make something new", or the draft that was left, and at its right end the count of the
// pages that need the person, where any does. Pressed, it becomes the composer, in its own place,
// with the grid behind it dimmed. The count pressed, it grows into the window that goes through
// the calls, with nothing behind it dimmed (calls.tsx). This one component owns the pill's shape
// and what is in it: `holds` says which, and each thing it can hold is one branch of what it
// draws, in a shape of its own (pill.css). It holds one thing at a time, so the composer and the
// window are never both open, and the draft is kept whichever is.
//
// The draft, what is attached to it and the screen it is to be shown on are kept in this tab for
// as long as it is open, so that closing the composer, or leaving Pages and coming back, loses
// nothing. A start that is answered after its composer was closed lets go of what it sent, and of
// nothing written since. Files dropped anywhere on Pages are attached, and open the composer.
import { TAKES } from '@it/protocol'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { changeDraft, draftOf, useAttach, useDraft } from './attach'
import { CallCount, CallWindow, useQueue } from './calls'
import { Composer, type Sent } from './composer'
import { useChoices } from './composer-choices'
import type { MenuName } from './composer-menus'
import { useBackendTakes, whenLetGo } from './lib'
import { pressClosedMenu, usePhone } from './pop'
import type { MachineRow, ScreenRow } from './start-data'
import { onStartFill, type StartFill, takeStartFiles, takeStartFill } from './startfill'
import './pill.css'

/** The name the draft of something new is kept under, among the drafts of this tab. */
const DRAFT = 'it:new'

/** What the pill can hold: its words at rest, the composer, or the window of the calls that are open. */
export type PillHolds = 'rest' | 'composer' | 'calls'

/** What the pill is asked for from elsewhere on Pages: to open with a letter typed, or with words added to the draft. */
interface Asked {
  typed?: string
  words?: string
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

// What was written and not sent is the person's own: it goes when this browser lets go of what it keeps for them
whenLetGo(() => {
  showKept = null
  changeDraft(DRAFT, () => ({ text: '', files: [], failed: null }))
})

/** Which menu a failed start's choice to change opens. */
const PICKS: Record<NonNullable<StartFill['pick']>, MenuName> = { app: 'model', mode: 'asks', machine: 'machine', folder: 'folder' }

export function Pill({
  machines,
  screens,
  now,
  onStarted,
}: {
  machines: readonly MachineRow[]
  screens: readonly ScreenRow[]
  now: number
  /** Told once a start is made: the page it made, and whether the person asked for it to be opened. */
  onStarted: (key: string, open: boolean) => void
}) {
  const phone = usePhone()
  const takesFiles = useBackendTakes(TAKES.workspaceFiles)
  const [holds, setHolds] = useState<PillHolds>('rest')
  const [big, setBig] = useState(false)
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
    setBig(false)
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
    if (sent.here || untouched) close(false)
    startedNow.current(key, open)
  }

  // Asked for from elsewhere on Pages: a letter typed there lands in the words, and words handed over are added to the draft
  useEffect(() => {
    const take = () => {
      if (!asked) return
      const { typed, words: more } = asked
      asked = null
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
  const needs = calls.queue.length
  const shape = holds === 'rest' ? 'rest' : holds === 'calls' ? 'window' : big && !phone ? 'room' : 'composer'
  return (
    <>
      {/* What is behind the composer is dimmed. Nothing behind a call is */}
      {holds === 'composer' && <div className="pl-veil" aria-hidden="true" onClick={() => !pressClosedMenu() && close()} />}
      <div className="pl-dock" data-shape={shape}>
        <div className="pl" ref={shell} data-shape={shape} data-drop={dropping ? '' : undefined}>
          {holds === 'rest' ? (
            <div className="pl-rest">
              <button ref={words} type="button" className="pl-words" data-draft={typed ? '' : undefined} onClick={() => setHolds('composer')}>
                <span>{typed ? typed.replace(/\s+/g, ' ') : 'Make something new'}</span>
              </button>
              {needs > 0 && (
                <span className="pl-end">
                  <CallCount ref={count} n={needs} onOpen={() => setHolds('calls')} />
                </span>
              )}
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
              shell={shell}
              onClose={close}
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
