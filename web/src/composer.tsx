// The composer: what the person writes for an agent to do, what goes with it, and every choice a
// start is made with. The words have the room. At their corner are two marks, more room and
// close. Under the words, in the box, is one row: the plus, the model with its effort, how it
// asks, and send. Under the box is a thin row: the machine, the folder, and the screen it is shown
// on. What is attached sits as chips over the words. Enter starts, Shift and Enter is a new line,
// and Ctrl or ⌘ and Enter starts and opens the new page. A start that is refused says why here,
// and the composer stays open with the words.
import { TAKES } from '@it/protocol'
import { useConvex } from 'convex/react'
import { type ClipboardEvent, type KeyboardEvent, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { type Picked, Thumb, type useAttach } from './attach'
import type { Choices } from './composer-choices'
import { folderShort, PASTE_AS_FILE, screenChoices } from './composer-data'
import { AsksMenu, FolderMenu, MachineMenu, type MenuName, ModelMenu, ModelSaid, machineSaid, PlusMenu, ShowMenu } from './composer-menus'
import { Glyph } from './glyphs'
import { displayKey, type Id, refusal, useBackendTakes } from './lib'
import { usePhone } from './pop'
import { newClientId, type ScreenRow, startRefusal } from './start-data'
import { type StartGoing, startWith } from './startfiles'

/** Text that was pasted and became a file of its own, which can be put back into the words. */
const pasted = new WeakSet<File>()
let pastes = 0
/** A file of pasted text, named so that several can be told apart. */
export function pastedFile(text: string): File {
  const file = new File([text], `Pasted text${++pastes > 1 ? ` ${pastes}` : ''}.txt`, { type: 'text/plain' })
  pasted.add(file)
  return file
}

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
  /** The pill, which the menus sit above. */
  shell: RefObject<HTMLElement | null>
  onClose: () => void
  /** Told once a start is made: the page it made, and whether the person asked for it to be opened. */
  onStarted: (key: string, open: boolean) => void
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
  shell,
  onClose,
  onStarted,
}: ComposerProps) {
  const convex = useConvex()
  const phone = usePhone()
  const takesFiles = useBackendTakes(TAKES.workspaceFiles)
  const takesShow = useBackendTakes(TAKES.startShowOn)
  const [menu, setMenu] = useState<MenuName | null>(null)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const [going, setGoing] = useState<StartGoing | null>(null)
  const [filled, setFilled] = useState<string | null>(opened?.note ?? null)
  const field = useRef<HTMLTextAreaElement>(null)
  const anchors = useRef<Partial<Record<MenuName, HTMLElement | null>>>({})
  /**
   * One id for one start, kept until it is answered, so that a start sent twice after a lost
   * answer is the same start. It is kept to what was asked with it: changed afterwards, what is
   * sent is another start, which the backend must not take for the first.
   */
  const clientId = useRef<string | null>(null)
  const askedWith = useRef('')
  const pressed = useRef(false)
  const alive = useRef(true)
  useEffect(
    () => () => {
      alive.current = false
    },
    [],
  )

  /** The words as they stand now, for a start that is answered after more was typed. */
  const textNow = useRef(text)
  textNow.current = text
  const typed = text.trim()
  const shown = screenChoices(screens).find((s) => s.id === show && s.usable) ?? null
  const showId = shown?.id ?? null

  // The keyboard is in the words as the composer opens, at their end, unless it opens on a choice
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as it opens
  useLayoutEffect(() => {
    if (opened?.pick) return setMenu(opened.pick)
    const f = field.current
    f?.focus({ preventScroll: true })
    f?.setSelectionRange(f.value.length, f.value.length)
  }, [])

  // The words grow with what is in them, to about eight lines, and then scroll
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again whenever the text or the room changes
  useLayoutEffect(() => {
    const f = field.current
    if (!f || big) return
    f.style.height = 'auto'
    const style = getComputedStyle(f)
    const line = Number.parseFloat(style.lineHeight) || 25.5
    const pad = (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0)
    f.style.height = `${Math.min(f.scrollHeight, Math.ceil(line * LINES_MOST + pad))}px`
  }, [text, big, phone])

  const closeMenu = (refocus: boolean) => {
    setMenu(null)
    if (refocus) field.current?.focus({ preventScroll: true })
  }
  const toggle = (name: MenuName) => setMenu((was) => (was === name ? null : name))

  // ---------- starting ----------
  const go = async (open: boolean) => {
    if (pressed.current || busy || !typed) return
    // What is in the way is shown where it is chosen
    if (!c.machine || !c.online) return setMenu('machine')
    if (!c.app) return setMenu('model')
    if (!c.folder) return setMenu('folder')
    pressed.current = true
    setBusy(true)
    setSaid(null)
    setMenu(null)
    c.quiet()
    const files = takesFiles ? att.files.map((p) => p.file) : []
    // What this start sends: once it is made, only that is cleared, and what was typed or added meanwhile stays
    const sentText = text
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
    if (askedWith.current !== asked) clientId.current = null
    clientId.current ??= newClientId()
    askedWith.current = asked
    if (files.length) setGoing({ sent: 0, waiting: false })
    const app = c.app.name
    const machine = c.machine.name
    try {
      const { key } = await startWith(
        convex,
        { ...ask, clientId: clientId.current },
        files,
        (gone) => alive.current && setGoing(gone),
        () => alive.current,
      )
      clientId.current = null
      setGoing(null)
      setFilled(null)
      onText(textNow.current === sentText ? '' : textNow.current)
      att.drop(sentFiles)
      // The screen it is shown on is chosen for one start, and goes back to this one
      onShow(null)
      onStarted(key, open)
    } catch (err) {
      const r = refusal(err) as ReturnType<typeof refusal> & Record<string, unknown>
      setGoing(null)
      // Refused for good: what is sent next is another start. Left unanswered, the same start is sent again
      if (r.code !== 'error' && r.code !== 'unavailable') clientId.current = null
      if (r.code === 'unavailable' && (r.off || r.paused)) clientId.current = null
      if (alive.current)
        setSaid(r.code === 'unavailable' && r.notPaired ? r.message : r.code === 'conflict' && r.locked ? r.message : startRefusal(r, app, machine))
    } finally {
      pressed.current = false
      if (alive.current) setBusy(false)
    }
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
    e.preventDefault()
    void go(e.ctrlKey || e.metaKey)
  }
  /** Pasting a picture or a file adds it. Long text becomes a file of its own, which Edit puts back into the words. */
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!takesFiles) return
    if (e.clipboardData?.files?.length) return att.onPaste(e)
    const words = e.clipboardData?.getData('text/plain') ?? ''
    if (words.length < PASTE_AS_FILE) return
    e.preventDefault()
    att.add([pastedFile(words)])
  }
  const edit = async (p: Picked) => {
    const words = await p.file.text()
    att.remove(p.id)
    onText(textNow.current ? `${textNow.current.replace(/\s*$/, '\n')}${words}` : words)
    field.current?.focus()
  }

  // What the composer says in a row of its own, where something is in the way
  let note: { tone: 'bad' | 'wait'; text: ReactNode; act?: { label: string; run: () => void } } | null = null
  if (said) note = { tone: 'bad', text: said }
  else if (refusedFiles) note = { tone: 'wait', text: refusedFiles, act: { label: 'Got it', run: () => onRefusedFiles(null) } }
  else if (going?.waiting) note = { tone: 'wait', text: 'It cannot be reached just now. The files go as soon as it can be, and the start with them.' }
  else if (filled) note = { tone: 'wait', text: filled }

  const sent = going && !going.waiting ? going.sent : undefined
  const control = (name: MenuName, className: string, label: string, inner: ReactNode, more: { lit?: boolean; danger?: boolean; other?: boolean } = {}) => (
    <button
      type="button"
      className={className}
      ref={(el) => {
        anchors.current[name] = el
      }}
      data-menu={name}
      aria-haspopup="menu"
      aria-expanded={menu === name}
      aria-label={label}
      data-lit={more.lit ? '' : undefined}
      data-danger={more.danger ? '' : undefined}
      data-other={more.other ? '' : undefined}
      onClick={() => toggle(name)}
    >
      {inner}
      {name !== 'plus' && <Glyph name="down" size={15} className="cp-down" />}
    </button>
  )
  const notice = c.notice && (
    <span className="cp-note" role="status">
      <span>{c.notice.text}</span>
      <button type="button" onClick={c.notice.undo}>
        Undo
      </button>
    </span>
  )
  const menuProps = { c, anchor: menu ? (anchors.current[menu] ?? null) : null, over: shell.current, onClose: closeMenu }

  return (
    <div
      className="cp"
      role="dialog"
      aria-label="Make something new"
      data-big={big ? '' : undefined}
      data-files={takesFiles && att.files.length ? '' : undefined}
      data-busy={busy ? '' : undefined}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return
        e.preventDefault()
        onClose()
      }}
    >
      <div className="cp-marks">
        {!phone && (
          <button type="button" className="cp-mark" aria-label={big ? 'Less room' : 'More room'} aria-pressed={big} onClick={() => onBig(!big)}>
            <Glyph name={big ? 'shrink' : 'expand'} size={19} />
          </button>
        )}
        <button type="button" className="cp-mark cp-shut" aria-label="Close" onClick={onClose}>
          <Glyph name="x" size={24} />
        </button>
      </div>
      <div className="cp-atts">
        {takesFiles &&
          att.files.map((p) => (
            <span key={p.id} className="cp-att" data-sending={sent !== undefined ? '' : undefined}>
              <span className="cp-att-pic" data-file={p.file.type.startsWith('image/') ? undefined : ''}>
                {p.file.type.startsWith('image/') ? <Thumb file={p.file} label={p.file.name} /> : <Glyph name="file" size={14} />}
              </span>
              <b title={p.file.name}>{p.file.name}</b>
              {pasted.has(p.file) && !busy && (
                <button type="button" className="cp-att-edit" onClick={() => void edit(p)}>
                  Edit
                </button>
              )}
              {!busy && (
                <button type="button" className="cp-att-x" aria-label={`Take off ${p.file.name}`} onClick={() => att.remove(p.id)}>
                  <Glyph name="x" size={12} />
                </button>
              )}
              {sent !== undefined && <i className="cp-att-bar" style={{ width: `${Math.round(Math.min(1, sent) * 100)}%` }} />}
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
        enterKeyHint="send"
        onChange={(e) => {
          onText(e.target.value)
          setSaid(null)
        }}
        onKeyDown={onKey}
        onPaste={onPaste}
      />
      <div className="cp-row">
        {takesFiles && control('plus', 'cp-plus', 'Add', <Glyph name="plus" size={18} />)}
        {control('model', 'cp-b', 'Model', <ModelSaid c={c} />, { lit: c.lit === 'model' })}
        {c.asking && control('asks', 'cp-b cp-asks', 'How it asks', <span>{c.asking.name}</span>, { danger: c.asking.never })}
        <span className="cp-grow" />
        <button
          type="button"
          className="cp-send"
          aria-label="Start"
          aria-disabled={!typed || busy}
          data-ready={typed ? '' : undefined}
          onClick={() => void go(false)}
        >
          <Glyph name="up" size={18} />
        </button>
      </div>
      {note && (
        <p className="cp-said" data-tone={note.tone} role={note.tone === 'bad' ? 'alert' : 'status'}>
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
        {control('machine', 'cp-w', 'Machine', machineSaid(c, now), { lit: c.lit === 'machine' })}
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
            <span className="cp-label">Show on</span>
            {control('show', 'cp-w', 'Show on', shown?.name ?? 'this screen', { other: showId !== null })}
          </span>
        )}
      </div>
      {takesFiles && att.chooser}
      {menu === 'model' && <ModelMenu {...menuProps} />}
      {menu === 'asks' && <AsksMenu {...menuProps} />}
      {menu === 'machine' && <MachineMenu {...menuProps} />}
      {menu === 'folder' && <FolderMenu {...menuProps} />}
      {menu === 'show' && <ShowMenu screens={screens} show={showId} onShow={onShow} anchor={menuProps.anchor} over={menuProps.over} onClose={closeMenu} />}
      {menu === 'plus' && <PlusMenu onFiles={att.choose} anchor={menuProps.anchor} over={menuProps.over} onClose={closeMenu} />}
    </div>
  )
}
