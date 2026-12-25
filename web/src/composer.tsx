// The composer: what the person writes for an agent to do, what goes with it, and every choice a
// start is made with. The words have the room. At their corner are two marks, more room and
// close. Under the words, in the box, is one row: the plus, the model with its effort, how it
// asks, and send. Under the box is a thin row: the machine and the folder it runs in, and the
// screen it is shown on. What is attached sits as chips over the words. Enter starts, Shift and
// Enter is a new line, and Ctrl or ⌘ and Enter starts and opens the new page; Enter with nothing
// written shakes the pill, and with no agent app on any machine it says how to connect one. With
// something else in the way it opens the choice that puts it right, which says why. Tab goes round
// what is in the composer while it is open. A start that is refused says why here, and the
// composer stays open with the words. The start that is on its way is kept apart from the composer
// that sent it, which is drawn afresh each time it opens: closed and opened again before the
// answer, it is the same start still on its way, and never a second one.
import { LIMITS, TAKES } from '@it/protocol'
import { useConvex } from 'convex/react'
import { type KeyboardEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Aloud } from './aloud'
import { isPasted, type Picked, Thumb, tooLongSaid, type useAttach } from './attach'
import { fingers } from './back'
import { IconSend, IconX } from './brand'
import { CALL_STILL_MS } from './call'
import type { Choices } from './composer-choices'
import { anyStarts, defaultInstead, folderShort, machineInstead, screenChoices, shownHereInstead, startBlocked, startsInstead } from './composer-data'
import {
  AsksMenu,
  askGlyph,
  FolderMenu,
  MachineMenu,
  MachineSaid,
  type MenuName,
  ModelMenu,
  ModelSaid,
  NoAppSaid,
  opens,
  PlusMenu,
  ShowMenu,
} from './composer-menus'
import { Glyph } from './glyphs'
import { composing } from './keys'
import { displayKey, type Id, navigate, refusal, useBackendTakes, whenLetGo } from './lib'
import { Settling } from './notifications'
import { POP_ID, usePhone } from './pop'
import { newClientId, type ScreenRow, startRefusal } from './start-data'
import { type StartGoing, startWith } from './startfiles'
import { theirs } from './theirs'
import { used } from './used'

/**
 * The start that is on its way, and what became of the last one, kept in this tab apart from any
 * composer: one may be closed, and another opened, before a start is answered. `id` is one id for
 * one start, kept until it is answered, so that a start sent twice after a lost answer is the same
 * start. It is kept to what was asked with it: changed afterwards, what is sent is another start,
 * which the backend must not take for the first. `text` is the words of the start on its way, and
 * `files` how many files go with it. `said` is why a start was refused, and the words it was
 * refused for, which it is said beside and beside no others.
 */
interface Sending {
  id: { asked: string; clientId: string } | null
  busy: boolean
  text: string | null
  files: number
  going: StartGoing | null
  said: { of: string; text: string } | null
}
let sending: Sending = { id: null, busy: false, text: null, files: 0, going: null, said: null }
const sendingHearers = new Set<() => void>()
const hearSending = (fn: () => void) => {
  sendingHearers.add(fn)
  return () => void sendingHearers.delete(fn)
}
const send = (change: Partial<Sending>) => {
  sending = { ...sending, ...change }
  for (const fn of sendingHearers) fn()
}
// What a start was asked with and refused for is the person's own: it goes when this browser lets go of what it keeps for them
whenLetGo(() => send({ id: null, going: null, said: null }))

/** The words of the start that is on its way from this tab, which the pill at rest says are starting, or nothing. */
export function useStarting(): string | null {
  return useSyncExternalStore(hearSending, () => (sending.busy ? sending.text : null))
}

/** What a start that was made had sent, and whether the composer that sent it is still the one open. */
export interface Sent {
  text: string
  files: string[]
  here: boolean
}

/** Said where the composer was filled in from a start that failed, over something the person had written in it. */
export const ASIDE_SAYS = 'What you had written here is kept, and is back once this has started.'

/** How tall the words grow before they scroll: about eight lines. */
const LINES_MOST = 8

export interface ComposerProps {
  c: Choices
  screens: readonly ScreenRow[]
  now: number
  text: string
  onText: (text: string) => void
  att: ReturnType<typeof useAttach>
  /** A file that could not be added, said until it is put away. */
  refusedFiles: string | null
  onRefusedFiles: (why: string | null) => void
  /** The screen it is to be shown on, or nothing for this one. */
  show: string | null
  onShow: (id: string | null) => void
  /** Whether it has more room, as a large sheet. */
  big: boolean
  onBig: (big: boolean) => void
  /** A menu to open as it is drawn, and why it was opened filled in, said until it starts. */
  opened: { pick?: MenuName; note?: string } | null
  /** Whether what was written here was put aside as it was filled in, and what changes the two. */
  aside: boolean
  onBringBack: () => void
  onClose: () => void
  /** Told when Enter or send is pressed with nothing written, which starts nothing. */
  onNope: () => void
  /** Told once a start is made: the page it made, whether the person asked for it to be opened, and what it had sent, which is then let go of. */
  onStarted: (key: string, open: boolean, sent: Sent) => void
}

export function Composer({
  c,
  screens,
  now,
  text,
  onText,
  att,
  refusedFiles,
  onRefusedFiles,
  show,
  onShow,
  big,
  onBig,
  opened,
  aside,
  onBringBack,
  onClose,
  onNope,
  onStarted,
}: ComposerProps) {
  const convex = useConvex()
  const phone = usePhone()
  const takesFiles = useBackendTakes(TAKES.workspaceFiles)
  const takesShow = useBackendTakes(TAKES.startShowOn)
  const [menu, setMenu] = useState<MenuName | null>(null)
  /** Why Start opened the menu that is open rather than starting, which that menu says until it closes. */
  const [blocked, setBlocked] = useState<string | null>(null)
  const { busy, going, files: goingFiles, said: refused } = useSyncExternalStore(hearSending, () => sending)
  const [filled, setFilled] = useState<string | null>(opened?.note ?? null)
  /** Whether a start was asked for where no machine has an agent app to start, which the composer then says how to mend. */
  const [noApp, setNoApp] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const anchors = useRef<Partial<Record<MenuName, HTMLElement | null>>>({})
  const named = useId()
  /** Whether this composer is the one that is open, which one that sent a start may no longer be when the start is answered. */
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  // It grows up from under the finger that opened it: the second tap of two would choose a folder or a machine that nobody asked for
  const [grows, setGrows] = useState(fingers)
  useEffect(() => {
    const grown = setTimeout(() => setGrows(false), CALL_STILL_MS)
    return () => clearTimeout(grown)
  }, [])
  /** Why the words as they stand were refused, where they were. */
  const said = refused?.of === text ? refused.text : null

  /** The words as they stand now, for a start that is answered after more was typed. */
  const textNow = useRef(text)
  textNow.current = text
  const typed = text.trim()
  // More than a start takes is not cut to fit, and not started until it is shortened (attach.tsx)
  const tooLong = typed.length > LIMITS.startPrompt
  const chosenScreen = screenChoices(screens, now).find((s) => s.id === show)
  const shown = chosenScreen?.usable ? chosenScreen : null
  const showId = shown?.id ?? null

  // The keyboard is in the words as the composer opens, at their end, unless it opens on a choice
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as it opens
  useLayoutEffect(() => {
    if (opened?.pick) return setMenu(opened.pick)
    const f = field.current
    f?.focus({ preventScroll: true })
    f?.setSelectionRange(f.value.length, f.value.length)
  }, [])

  // The words grow with what is in them, to about eight lines, and then scroll. With more room they
  // fill the sheet, and the height they were given in the small size goes
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again whenever the text or the room changes
  useLayoutEffect(() => {
    const f = field.current
    if (!f) return
    if (big) {
      f.style.height = ''
      return
    }
    f.style.height = 'auto'
    const style = getComputedStyle(f)
    const line = Number.parseFloat(style.lineHeight) || 25.5
    const pad = (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0)
    f.style.height = `${Math.min(f.scrollHeight, Math.ceil(line * LINES_MOST + pad))}px`
  }, [text, big, phone])

  // The keyboard may be on nothing while the composer is open, as after a press on its bare ground,
  // or one that closed a menu. The next key is still the composer's: Escape closes it, as it closes
  // any dialog of the site, and a letter is typed in the words, as one typed on Pages is
  const closing = useRef(onClose)
  closing.current = onClose
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || document.activeElement !== document.body) return
      if (e.key === 'Escape') {
        e.preventDefault()
        closing.current()
      } else if (e.key === 'Tab' || (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey)) {
        if (e.key === 'Tab') e.preventDefault()
        field.current?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])

  const closeMenu = (refocus: boolean) => {
    setMenu(null)
    setBlocked(null)
    if (refocus) field.current?.focus({ preventScroll: true })
  }
  const toggle = (name: MenuName) => {
    setMenu((was) => (was === name ? null : name))
    setBlocked(null)
  }

  /** Whether Enter or Start was pressed with nothing written, which the shake of the composer says to the eye alone. */
  const [empty, setEmpty] = useState(false)
  const written = Boolean(typed)
  useEffect(() => {
    if (written) setEmpty(false)
  }, [written])
  // ---------- starting ----------
  const go = async (open: boolean) => {
    // One start at a time, whichever composer sent the one that is on its way
    if (sending.busy) return
    if (!typed) {
      setEmpty(true)
      return onNope()
    }
    if (tooLong) return
    // With no agent app on any machine there is nothing to choose: the composer says how to connect one, and keeps the words and files
    if (!c.app && !anyStarts(c.machines)) {
      used('start_no_app')
      return setNoApp(true)
    }
    // What is in the way is shown where it is chosen, and said there. The folder's menu says itself what a folder is for
    if (!c.machine || !c.online || !c.app) {
      const why = startBlocked(c.machine, c.app, now)
      setBlocked(why?.text ?? null)
      return setMenu(why?.menu ?? 'machine')
    }
    if (!c.folder) return setMenu('folder')
    // Counted as it is sent, and as refused below where it is: what became of a start that was made is the backend's to count
    used('start_pressed')
    const files = takesFiles ? att.files.map((p) => p.file) : []
    // What this start sends: once it is made, only that is cleared, and what was typed or added meanwhile stays
    const sentText = text
    send({ busy: true, text: sentText, files: files.length, said: null })
    setMenu(null)
    c.quiet()
    const sentFiles = takesFiles ? att.files.map((p) => p.id) : []
    const ask = {
      machineId: c.machine.id as Id<'machines'>,
      harness: c.app.harness,
      ...(c.app.via === 't3' ? { via: 't3' as const } : {}),
      folder: c.folder,
      ...(c.asking ? { mode: c.asking.id } : {}),
      ...(c.model ? { model: c.model.id } : {}),
      ...(c.effort ? { effort: c.effort } : {}),
      prompt: typed,
      displayKey: displayKey(),
      ...(takesShow && showId ? { showOn: showId as Id<'displays'> } : {}),
    }
    const asked = JSON.stringify([ask, att.files.map((p) => p.id)])
    const id = sending.id?.asked === asked ? sending.id : { asked, clientId: newClientId() }
    send({ id, going: files.length ? { sent: 0, waiting: false } : null })
    const app = c.app.name
    const machine = c.machine.name
    try {
      // It goes on its way whether or not this composer stays open, and is answered to whichever is
      const { key } = await startWith(convex, { ...ask, clientId: id.clientId }, files, (gone) => send({ going: gone }))
      send({ id: null, going: null })
      setFilled(null)
      onStarted(key, open, { text: sentText, files: sentFiles, here: alive.current })
    } catch (err) {
      used('start_failed')
      const r = refusal(err) as ReturnType<typeof refusal> & Record<string, unknown>
      // Refused for good: what is sent next is another start. Left unanswered, the same start is sent again
      const forGood = (r.code !== 'error' && r.code !== 'unavailable') || (r.code === 'unavailable' && Boolean(r.off || r.paused))
      send({
        going: null,
        ...(forGood ? { id: null } : {}),
        said: {
          of: sentText,
          text: startRefusal(r, app, machine),
        },
      })
    } finally {
      send({ busy: false, text: null })
    }
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || composing(e)) return
    e.preventDefault()
    void go(e.ctrlKey || e.metaKey)
  }
  const edit = async (p: Picked) => {
    await att.edit(p, (put) => onText(put(textNow.current)))
    field.current?.focus()
  }
  const bringBack = () => {
    setFilled(null)
    onBringBack()
    field.current?.focus({ preventScroll: true })
  }

  // What the composer says in a row of its own, where something is in the way
  let note: { tone: 'bad' | 'wait'; text: ReactNode; act?: { label: string; run: () => void } } | null = null
  if (tooLong) note = { tone: 'wait', text: tooLongSaid(typed.length, 'start') }
  else if (said) note = { tone: 'bad', text: said }
  else if (noApp && !c.app)
    note = {
      tone: 'wait',
      text: (
        <>
          <NoAppSaid machine={c.machine} /> What you wrote stays here.
        </>
      ),
      act: { label: 'Open Machines', run: () => navigate('/machines') },
    }
  else if (refusedFiles) note = { tone: 'wait', text: refusedFiles, act: { label: 'OK', run: () => onRefusedFiles(null) } }
  else if (going?.waiting)
    note = {
      tone: 'wait',
      text: going.there
        ? 'It has not answered yet. The start is made once it does.'
        : `Can’t reach It. ${goingFiles ? 'The files go when It is back, and the start with them.' : 'The start goes when It is back.'} Keep this tab open.`,
    }
  else if (empty && !typed) note = { tone: 'wait', text: 'Write what you need first.' }
  else if (filled || aside || c.machineGone)
    note = {
      tone: 'wait',
      text: [c.machineGone && c.machine && machineInstead(c.machineGone, c.machine.name), filled, aside && ASIDE_SAYS].filter(Boolean).join(' '),
      ...(aside ? { act: { label: 'Bring it back', run: bringBack } } : {}),
    }
  else if (c.instead && c.app && c.machine)
    note = { tone: 'wait', text: startsInstead(c.instead, c.app, c.machine.name), act: { label: 'Open Machines', run: () => navigate('/machines') } }
  else {
    // What was chosen and cannot be had is said, and not only gone from its control
    const instead = [
      c.modelGone && c.app && c.machine && defaultInstead(c.modelGone, c.app.harness, c.machine.name),
      takesShow && show !== null && !shown && screens.length > 0 && shownHereInstead(chosenScreen),
    ].filter(Boolean)
    if (instead.length) note = { tone: 'wait', text: instead.join(' ') }
  }

  const sent = going && !going.waiting ? going.sent : undefined
  // A choice is named by its kind and then by what is chosen, as its words say it: a reader of the
  // screen hears both, and a voice that says the words on it presses it. The plus has no choice in it
  const control = (name: MenuName, className: string, label: string, inner: ReactNode, more: { lit?: boolean; danger?: boolean; other?: boolean } = {}) => (
    <>
      {name !== 'plus' && (
        <span hidden id={`${named}${name}-kind`}>
          {label}:
        </span>
      )}
      <button
        type="button"
        id={`${named}${name}`}
        className={className}
        ref={(el) => {
          anchors.current[name] = el
        }}
        data-menu={name}
        aria-haspopup={opens(name)}
        aria-expanded={menu === name}
        title={name === 'plus' ? label : undefined}
        aria-label={name === 'plus' ? label : undefined}
        aria-labelledby={name === 'plus' ? undefined : `${named}${name}-kind ${named}${name}`}
        data-lit={more.lit ? '' : undefined}
        data-danger={more.danger ? '' : undefined}
        data-other={more.other ? '' : undefined}
        onClick={() => toggle(name)}
      >
        {inner}
        {name !== 'plus' && <Glyph name="down" size={13} className="cp-down" />}
      </button>
    </>
  )
  const notice = c.notice && (
    <span className="cp-note">
      <span>{c.notice.text}</span>
      <button type="button" onClick={c.notice.undo}>
        Undo
      </button>
    </span>
  )
  const menuProps = { c, anchor: menu ? (anchors.current[menu] ?? null) : null, said: blocked, onClose: closeMenu }

  return (
    <div
      ref={box}
      className="cp"
      role="dialog"
      aria-modal="true"
      aria-label="Make something new"
      // Its menus are drawn outside it, and nothing outside it is there to a screen reader but what it says is its own
      aria-owns={menu ? POP_ID : undefined}
      data-big={big ? '' : undefined}
      data-files={takesFiles && att.files.length ? '' : undefined}
      data-busy={busy ? '' : undefined}
      onKeyDown={(e) => {
        if (e.defaultPrevented || composing(e)) return
        if (e.key === 'Escape') {
          e.preventDefault()
          onClose()
        } else if (e.key === 'Tab') {
          // The keys go round what is in the composer, and never to the page behind it
          const all = [...(box.current?.querySelectorAll<HTMLElement>('button:not([disabled]), textarea, input:not([type="file"])') ?? [])]
          const at = all.indexOf(document.activeElement as HTMLElement)
          const to = all[(at + (e.shiftKey ? all.length - 1 : 1) + all.length) % all.length]
          if (!to) return
          e.preventDefault()
          to.focus()
        }
      }}
    >
      <Settling on={grows} />
      <div className="cp-marks">
        {!phone && (
          <button
            type="button"
            className="cp-mark"
            title={big ? 'Less room' : 'More room'}
            aria-label={big ? 'Less room' : 'More room'}
            onClick={() => onBig(!big)}
          >
            <Glyph name={big ? 'shrink' : 'expand'} size={15} />
          </button>
        )}
        <button type="button" className="cp-mark" title="Close (esc)" aria-label="Close" onClick={onClose}>
          <IconX />
        </button>
      </div>
      <div className="cp-atts">
        {takesFiles &&
          att.files.map((p) => (
            <span key={p.id} className="cp-att" data-sending={sent !== undefined ? '' : undefined}>
              <span className="cp-att-pic" data-file={p.file.type.startsWith('image/') ? undefined : ''}>
                {p.file.type.startsWith('image/') ? <Thumb file={p.file} label={p.file.name} /> : <Glyph name="file" size={14} />}
              </span>
              <b dir="auto" title={p.file.name}>
                {p.file.name}
              </b>
              {isPasted(p.file) && !busy && (
                <button type="button" className="cp-att-edit" onClick={() => void edit(p)}>
                  Edit
                </button>
              )}
              {!busy && (
                <button
                  type="button"
                  className="cp-att-x"
                  aria-label={`Take off ${theirs(p.file.name)}`}
                  title="Take it off"
                  onClick={() => {
                    att.remove(p.id)
                    // The keys go back to the words, where they were before the file was taken off
                    field.current?.focus({ preventScroll: true })
                  }}
                >
                  <Glyph name="x" size={12} />
                </button>
              )}
              {/* Before any of it has gone, while the files are read and the start is asked for, the bar moves */}
              {sent !== undefined && (
                <i
                  className="cp-att-bar"
                  data-reading={sent === 0 ? '' : undefined}
                  style={sent === 0 ? undefined : { width: `${Math.round(Math.min(1, sent) * 100)}%` }}
                />
              )}
            </span>
          ))}
      </div>
      <textarea
        ref={field}
        className="cp-words"
        rows={3}
        aria-label="Make something new"
        placeholder="Make something new"
        value={text}
        spellCheck
        dir="auto"
        enterKeyHint="send"
        onChange={(e) => {
          onText(e.target.value)
          send({ said: null })
        }}
        onKeyDown={onKey}
        onPaste={takesFiles ? att.onPaste : undefined}
      />
      <div className="cp-row">
        {takesFiles && control('plus', 'cp-plus', 'Add', <Glyph name="plus" size={18} />)}
        {control('model', 'cp-b', 'Model', <ModelSaid c={c} />, { lit: c.lit === 'model' })}
        {c.asking && <span className="cp-sep" />}
        {c.asking &&
          control(
            'asks',
            'cp-b cp-asks',
            'How it asks',
            <>
              <Glyph name={askGlyph(c.asking)} size={15} />
              <span>{c.asking.name}</span>
            </>,
            { danger: c.asking.never },
          )}
        <span className="cp-grow" />
        <button
          type="button"
          className="cp-send"
          aria-label="Start"
          title="Start (enter)"
          aria-disabled={!typed || tooLong || busy}
          data-ready={typed && !tooLong ? '' : undefined}
          onClick={() => void go(false)}
        >
          <IconSend />
        </button>
      </div>
      {/* What is said under the words and beside the choices is said aloud from here, which is there before it. What went wrong is an alert of its own */}
      <Aloud>{tooLong ? tooLongSaid(null, 'start') : note && note.tone !== 'bad' ? note.text : c.notice?.text}</Aloud>
      {note && (
        <p className="cp-said" data-tone={note.tone} role={note.tone === 'bad' ? 'alert' : undefined}>
          <i />
          <span>{note.text}</span>
          {note.act && (
            <button type="button" onClick={note.act.run}>
              {note.act.label}
            </button>
          )}
        </p>
      )}
      {phone && notice && <div className="cp-note-row">{notice}</div>}
      <div className="cp-where">
        {!phone && <Glyph name="server" size={14} className="cp-wg" />}
        {control('machine', 'cp-w', 'Machine', <MachineSaid c={c} now={now} />, { lit: c.lit === 'machine' })}
        {control(
          'folder',
          'cp-w cp-w--path',
          'Folder',
          <span className="cp-path" title={c.folder || undefined}>
            <bdi>{c.folder ? (phone ? folderShort(c.folder) : c.folder) : 'no folder'}</bdi>
          </span>,
        )}
        {!phone && notice}
        <span className="cp-grow" />
        {takesShow && (
          <span className="cp-show">
            {!phone && <Glyph name="display" size={14} className="cp-wg" />}
            <span className="cp-label">Show on</span>
            {control(
              'show',
              'cp-w',
              'Show on',
              <span className="cp-cut" dir="auto" title={shown?.name}>
                {shown?.name ?? 'this screen'}
              </span>,
              { other: showId !== null },
            )}
          </span>
        )}
      </div>
      {menu === 'model' && <ModelMenu {...menuProps} />}
      {menu === 'asks' && <AsksMenu {...menuProps} />}
      {menu === 'machine' && <MachineMenu {...menuProps} />}
      {menu === 'folder' && <FolderMenu {...menuProps} />}
      {menu === 'show' && <ShowMenu screens={screens} now={now} show={showId} onShow={onShow} anchor={menuProps.anchor} onClose={closeMenu} />}
      {menu === 'plus' && <PlusMenu onFiles={att.choose} anchor={menuProps.anchor} onClose={closeMenu} />}
    </div>
  )
}
