// Files and pictures sent with what the person types: to start a workspace from the composer, or
// to its agent from the conversation's box and the seat's. They are dropped anywhere beside the
// page, pasted into the box, as long text is, or chosen, and each is shown as a chip with its picture or its kind, its size, a way to
// take it off and, while it is sent, how far it has got. The limits are those of any action
// (`LIMITS` in the protocol package), checked as each file is added, so that one that cannot go is
// said at once and the rest stay.
import { LIMITS, sizeSaid } from '@it/protocol'
import { type ClipboardEvent, type ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Glyph } from './glyphs'
import { whenLetGo } from './lib'
import type { Held } from './start-data'
import { keptInTab, tabChanged } from './tab'
import { theirs } from './theirs'

/** A file the person has added. */
export interface Picked {
  id: string
  file: File
}

/** A file as the conversation shows one that went with a message. */
export interface FileSaid {
  name: string
  type: string
  size: number
}

/** A picture's kind, by its media type, as the chips say it: "Picture", "PDF", "Text". */
export function kindOf(type: string, name = ''): string {
  if (type.startsWith('image/')) return 'Picture'
  if (type === 'application/pdf') return 'PDF'
  if (type.startsWith('video/')) return 'Video'
  if (type.startsWith('audio/')) return 'Sound'
  if (type.startsWith('text/') || /json|xml|yaml|markdown/.test(type) || /\.(md|txt|csv|json|ya?ml|ts|js|py)$/i.test(name)) return 'Text'
  return 'File'
}

/** The few letters a file without a picture is shown by: its name's ending, as "MD" or "CSV". */
export function endingOf(name: string): string {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(name)
  return m ? m[1]!.toUpperCase() : 'FILE'
}

/**
 * Which of `adding` may join `has`, and in a sentence what was left out and why: too many for one
 * message, one larger than a file may be, all of them larger than files together may be, or a
 * folder, whose files are to be added themselves.
 */
export function admit<T extends { name: string; size: number; folder?: boolean }>(
  has: readonly { size: number }[],
  adding: readonly T[],
): { taken: T[]; refused: string | null } {
  const taken: T[] = []
  const said: string[] = []
  let total = has.reduce((n, f) => n + f.size, 0)
  let tooMany = 0
  for (const f of adding) {
    if (f.folder) said.push(`“${theirs(f.name)}” is a folder. Add the files in it instead.`)
    else if (f.size > LIMITS.actionFileBytes)
      said.push(`“${theirs(f.name)}” is ${sizeSaid(f.size)}, and a file that goes with a message is at most ${sizeSaid(LIMITS.actionFileBytes)}.`)
    else if (has.length + taken.length >= LIMITS.actionFiles) tooMany++
    else if (total + f.size > LIMITS.actionFilesBytes)
      said.push(`“${theirs(f.name)}” would take the files past ${sizeSaid(LIMITS.actionFilesBytes)}, the most that goes with one message.`)
    else {
      taken.push(f)
      total += f.size
    }
  }
  if (tooMany) said.push(`At most ${LIMITS.actionFiles} files go with one message, so ${tooMany === 1 ? 'one was' : `${tooMany} were`} left out.`)
  return { taken, refused: said.length ? said.join(' ') : null }
}

// Pictures added in this tab, by name and size, so that a message's thumbnails can be its own
// pictures for as long as this tab is open, as the start's first words are carried into its
// workspace. Only so many are kept, the newest.
const thumbs = new Map<string, Blob>()
const THUMBS_KEPT = 60
const thumbKey = (name: string, size: number) => `${size}:${name}`
function keepThumb(file: File): void {
  thumbs.delete(thumbKey(file.name, file.size))
  thumbs.set(thumbKey(file.name, file.size), file)
  while (thumbs.size > THUMBS_KEPT) thumbs.delete(thumbs.keys().next().value as string)
}
/** A picture's own bytes, where this tab still has them. */
export const thumbFor = (f: FileSaid): Blob | null => (f.type.startsWith('image/') ? (thumbs.get(thumbKey(f.name, f.size)) ?? null) : null)

/** Each picture decoded once, small, however many chips and tiles draw it. */
const decoded = new WeakMap<Blob, Promise<ImageBitmap>>()
const THUMB_PX = 160

/**
 * A picture drawn small, filling its box. It is decoded and drawn on a canvas, since the site's
 * own rules let no image be loaded from bytes the page holds, and a canvas is drawn from them.
 */
export function Thumb({ file, label }: { file: Blob; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (typeof createImageBitmap !== 'function') return
    let live = true
    let got = decoded.get(file)
    if (!got) {
      got = createImageBitmap(file, { resizeWidth: THUMB_PX, resizeQuality: 'medium' })
      decoded.set(file, got)
    }
    got.then(
      (bitmap) => {
        const c = canvas.current
        if (!live || !c) return
        const scale = Math.min(2, globalThis.devicePixelRatio || 1)
        const w = Math.max(1, Math.round((c.clientWidth || 34) * scale))
        const h = Math.max(1, Math.round((c.clientHeight || 34) * scale))
        c.width = w
        c.height = h
        const ctx = c.getContext('2d')
        if (!ctx) return
        // As a cover: the whole box filled, the picture's middle kept
        const k = Math.max(w / bitmap.width, h / bitmap.height)
        ctx.drawImage(bitmap, (w - bitmap.width * k) / 2, (h - bitmap.height * k) / 2, bitmap.width * k, bitmap.height * k)
      },
      () => {},
    )
    return () => {
      live = false
    }
  }, [file])
  return <canvas ref={canvas} className="att-canvas" role="img" aria-label={label} />
}

/**
 * Said by a box to an agent that holds more than a message takes, or, in the composer, more than a
 * start does. Nothing typed or pasted is cut to fit, which would send the start of a pasted log
 * without its end, the error usually among it: the person sees how much is there and shortens it,
 * and it is not sent until then. Said aloud, it is given no length, which changes with each letter
 * and would have it all read again.
 */
export const tooLongSaid = (length: number | null, of: 'message' | 'start' = 'message'): string =>
  `This is ${length === null ? 'too many' : length.toLocaleString('en')} characters, and ${
    of === 'start'
      ? `what you ask is at most ${LIMITS.startPrompt.toLocaleString('en')}. Shorten it to start.`
      : `a message is at most ${LIMITS.messageText.toLocaleString('en')}. Shorten it to send it.`
  }`

/** Files held somewhere other than the box's own state, with how they are changed. */
export type FilesHeld = readonly [Picked[], (change: (was: Picked[]) => Picked[]) => void]

/** Pasted text of this many characters or more becomes a file of its own. */
const PASTE_AS_FILE = 1500
/** Text that was pasted and became a file of its own, by that file: it can be put back into the words, and is kept as they are. */
const pasted = new WeakMap<File, string>()
let pastes = 0
/** A file of pasted text, named so that several can be told apart. */
function pastedFile(text: string): File {
  const file = new File([text], `Pasted text${++pastes > 1 ? ` ${pastes}` : ''}.txt`, { type: 'text/plain' })
  pasted.set(file, text)
  return file
}
/** How many files were added in this tab, which each is told from the others by. */
let made = 0
const pickedPaste = (text: string): Picked => ({ id: `f${++made}`, file: pastedFile(text) })

/**
 * What is being typed to a workspace and what goes with it, held for that workspace above every
 * way its box is drawn: the conversation's box before its page, and the seat's, placed, floating
 * or open. So it survives the seat changing how it is drawn, a new version of the page, and the
 * change from the conversation into the page. Like the box above a page, it is kept in this tab
 * alone. Its words outlive a reload of the tab, those that became a file as they were pasted among
 * them, and any other file does not. Words that could not be sent are put back only
 * into a box that is empty; where the person has typed since, they are kept beside it (`failed`).
 * The box above a page keeps here too the last few things sent from it (`sent`), which are there
 * again when the page is. A workspace's are its conversation, which It keeps.
 */
export interface Draft {
  text: string
  files: Picked[]
  failed: { text: string; files: Picked[] } | null
  sent?: SentFrom[]
  /** The names of the files that a reload of the tab let go of, until the person adds something or what they wrote is sent. */
  lost?: string[]
  /** The choices a start is held to while it is written (composer-choices.ts): they go once there is neither a word nor a file. */
  held?: Held
}
/** Something sent from the box above a page: the id it was sent under, when, and the action It made of it, once that is known. */
export interface SentFrom {
  id: string
  text: string
  at: number
  actionId?: string
}
const EMPTY_DRAFT: Draft = { text: '', files: [], failed: null }
const drafts = new Map<string, Draft>()
const draftHearers = new Set<() => void>()
const hearDrafts = (fn: () => void) => {
  draftHearers.add(fn)
  return () => void draftHearers.delete(fn)
}
// What was written and not sent is the person's own: every draft goes when this browser lets go of what it keeps for them
whenLetGo(() => {
  if (!drafts.size) return
  drafts.clear()
  for (const fn of draftHearers) fn()
})
// Through a reload of the tab, the words are kept, the pasted ones that became a file and those that
// could not be sent among them, and a file of the person's own is not: it would have to be added again,
// and its name is kept so that the person is told so (`lostSaid`)
/** The most of pasted text kept so, of every draft together, which leaves room for the words that were typed (`MOST` in tab.ts). What is past it goes as a file does. */
const PASTED_KEPT = 300_000
/** A draft as it is kept: its name, its words, the last things sent, its pasted texts and what is beside its box where there are any, the names of the files that are not kept, and the choices it is held to. */
type Kept = [
  key: string,
  text: string,
  sent: SentFrom[] | null,
  pasted?: string[],
  failed?: [text: string, pasted: string[]] | null,
  lost?: string[],
  held?: Held | null,
]
const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((t): t is string => typeof t === 'string') : [])
keptInTab('drafts', {
  now: () => {
    let room = PASTED_KEPT
    const words = (files: readonly Picked[], lost: string[]) =>
      files.flatMap((p) => {
        const text = pasted.get(p.file)
        const size = text === undefined ? 0 : JSON.stringify(text).length
        if (text === undefined || size > room) {
          lost.push(p.file.name)
          return []
        }
        room -= size
        return [text]
      })
    return [...drafts].flatMap(([key, d]): Kept[] => {
      const lost = [...(d.lost ?? [])]
      const kept = words(d.files, lost)
      const beside = d.failed && words(d.failed.files, lost)
      const failed: Kept[4] = d.failed && beside && (d.failed.text || beside.length) ? [d.failed.text, beside] : null
      return d.text.trim() || d.sent?.length || kept.length || failed || lost.length ? [[key, d.text, d.sent ?? null, kept, failed, lost, d.held ?? null]] : []
    })
  },
  drop: () => drafts.clear(),
  take: (was) => {
    if (!Array.isArray(was)) return
    for (const [key, text, sent, kept, failed, lost, held] of was as Partial<Kept>[])
      if (typeof key === 'string' && typeof text === 'string' && !drafts.has(key))
        drafts.set(key, {
          text,
          files: strings(kept).map(pickedPaste),
          failed: Array.isArray(failed) ? { text: String(failed[0]), files: strings(failed[1]).map(pickedPaste) } : null,
          ...(Array.isArray(sent) ? { sent } : {}),
          ...(strings(lost).length ? { lost: strings(lost) } : {}),
          ...(held && typeof held.choices === 'object' && (text.trim() || strings(kept).length) ? { held } : {}),
        })
    for (const fn of draftHearers) fn()
  },
})
/** The draft under a name, as it stands. */
export const draftOf = (key: string): Draft => drafts.get(key) ?? EMPTY_DRAFT
/** Lets go of the drafts whose names `gone` picks. */
export function dropDrafts(gone: (key: string) => boolean): void {
  const keys = [...drafts.keys()].filter(gone)
  for (const key of keys) changeDraft(key, () => EMPTY_DRAFT)
}
/** Changes the draft under a name. */
export function changeDraft(key: string, change: (d: Draft) => Draft): void {
  const was = draftOf(key)
  let next = change(was)
  // Something was added, or the words were sent or taken out: which files went with an earlier load of the tab is past
  if (next.lost && (next.files.some((p) => !was.files.includes(p)) || (was.text.trim() && !next.text.trim()))) next = { ...next, lost: undefined }
  // Sent or emptied, it is held to nothing any more, and what is written next takes up what was chosen since
  if (next.held && !next.text.trim() && !next.files.length) next = { ...next, held: undefined }
  if (!next.text && !next.files.length && !next.failed && !next.sent?.length && !next.lost) drafts.delete(key)
  else drafts.set(key, next)
  tabChanged()
  for (const fn of draftHearers) fn()
}
type Unsent = NonNullable<Draft['failed']>
/** What could not be sent, with more that could not after it: nothing that was typed goes without having been sent or let go of. */
export const together = (was: Unsent | null, more: Unsent | null): Unsent | null =>
  was && more ? { text: [was.text, more.text].filter(Boolean).join('\n'), files: [...was.files, ...more.files] } : (was ?? more)
/**
 * Puts words and files that could not be sent back under a name: into a box that is empty, or
 * beside what has been typed in it since, to be sent again. What was beside it already stays, and
 * what comes to it there comes after it.
 */
export const giveBack = (key: string, text: string, files: Picked[]): void =>
  changeDraft(key, (d) => (!d.text.trim() && !d.files.length ? { ...d, text, files } : { ...d, failed: together(d.failed, { text, files }) }))
/** The draft under a name, and how it is changed, as a box draws it. */
export function useDraft(key: string): readonly [Draft, (change: (d: Draft) => Draft) => void] {
  const draft = useSyncExternalStore(hearDrafts, () => draftOf(key))
  const change = useCallback((fn: (d: Draft) => Draft) => changeDraft(key, fn), [key])
  return [draft, change] as const
}

/** The sentence that says which files a reload of the tab let go of, for the box they were in, or nothing where there are none. */
export function lostSaid(lost: readonly string[] | undefined): string | null {
  if (!lost?.length) return null
  const [it, was] = lost.length === 1 ? ['it', 'was'] : ['them', 'were']
  const names = lost.length === 1 ? lost[0] : lost.length > 3 ? `${lost.length} files` : `${lost.slice(0, -1).join(', ')} and ${lost.at(-1)}`
  return `${names} ${was} let go of as this tab was reloaded. Attach ${it} again to send ${it}.`
}

/** Whether a file is text that was pasted, which Edit puts back into the words. */
export const isPasted = (file: File): boolean => pasted.has(file)

/**
 * The files a paste is of. Cells copied from a spreadsheet, and words from some word processors,
 * bring a picture of themselves beside the words, and it is the words that are pasted. (A file
 * copied in the system's own window has its name beside it as words too, and nothing written as a
 * page is)
 */
export function pastedFiles(e: ClipboardEvent): File[] {
  const files = Array.from(e.clipboardData?.files ?? [])
  const written = files.length > 0 && files.every((f) => f.type.startsWith('image/')) && Boolean(e.clipboardData.getData('text/html'))
  return written && e.clipboardData.getData('text/plain').trim() ? [] : files
}
const isFolder = (item: DataTransferItem | undefined): boolean => {
  try {
    return (item as DataTransferItem & { webkitGetAsEntry?: () => { isDirectory: boolean } | null })?.webkitGetAsEntry?.()?.isDirectory === true
  } catch {
    return false
  }
}

/**
 * Takes files dropped anywhere on the site's own part of the window while `on`, and says whether
 * some are being dragged over it: Pages takes them into the composer so, and a workspace into the
 * box to its agent that is open. Files let go of beside a box would otherwise be opened by the
 * browser in a tab of its own. Dropped where two boxes of one workspace are drawn, as it changes
 * into its page, they are taken once.
 */
export function useDropped(on: boolean, onFiles: (files: (File & { folder?: boolean })[]) => void): boolean {
  const [dropping, setDropping] = useState(false)
  const take = useRef(onFiles)
  take.current = onFiles
  useEffect(() => {
    if (!on) return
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
      depth = 0
      setDropping(false)
      if (e.defaultPrevented) return
      e.preventDefault()
      const items = Array.from(e.dataTransfer.items ?? [])
      take.current(
        Array.from(e.dataTransfer.files).map((f, i) => {
          if (!isFolder(items[i])) return f
          const folder = f as File & { folder?: boolean }
          folder.folder = true
          return folder
        }),
      )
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
      setDropping(false)
    }
  }, [on])
  return dropping
}

/**
 * The files a box carries: adding them by pasting or choosing, or as they are dropped
 * (`useDropped`), taking one off, and letting them all go once they are sent. `onRefused` hears
 * what could not be added, in a sentence.
 */
export function useAttach(onRefused: (why: string | null) => void, held?: FilesHeld) {
  const own = useState<Picked[]>([])
  // Held by the box's own state, or by a draft that outlives it
  const files = held ? held[0] : own[0]
  // How they are changed, read when a change is made, so that what changes them stays the same function
  const changer = useRef(held ? held[1] : own[1])
  changer.current = held ? held[1] : own[1]
  const setFiles = useCallback((change: (was: Picked[]) => Picked[]) => changer.current(change), [])
  const input = useRef<HTMLInputElement>(null)
  const has = useRef(files)
  has.current = files

  const add = useCallback(
    (list: readonly (File & { folder?: boolean })[]) => {
      if (!list.length) return
      const { taken, refused } = admit(
        has.current.map((p) => p.file),
        list,
      )
      onRefused(refused)
      if (!taken.length) return
      const picked = taken.map((file) => {
        if (file.type.startsWith('image/')) keepThumb(file)
        return { id: `f${++made}`, file }
      })
      setFiles((was) => [...was, ...picked])
    },
    [onRefused, setFiles],
  )
  const remove = useCallback((id: string) => setFiles((was) => was.filter((p) => p.id !== id)), [setFiles])
  const clear = useCallback(() => {
    // Those added next, before it is drawn again, are counted from none
    has.current = []
    setFiles(() => [])
  }, [setFiles])
  /** Takes off those that were sent, and leaves any added since. */
  const drop = useCallback((ids: readonly string[]) => setFiles((was) => was.filter((p) => !ids.includes(p.id))), [setFiles])
  /** Puts back files that were taken off to be sent, where sending them did not begin. */
  const restore = useCallback((picked: Picked[]) => setFiles((was) => [...picked, ...was.filter((p) => !picked.some((q) => q.id === p.id))]), [setFiles])

  /** Pasting a picture or a file adds it (`pastedFiles`). Long text becomes a file of its own, which Edit puts back into the words. Other words are left to the box. */
  const onPaste = (e: ClipboardEvent) => {
    const files = pastedFiles(e)
    const words = files.length ? '' : (e.clipboardData?.getData('text/plain') ?? '')
    if (!files.length && words.length < PASTE_AS_FILE) return
    e.preventDefault()
    add(files.length ? files : [pastedFile(words)])
  }
  /** Takes off a file of pasted text, and puts its words back after what is typed, which `change` changes. */
  const edit = async (p: Picked, change: (put: (typed: string) => string) => void) => {
    const words = await p.file.text()
    remove(p.id)
    change((typed) => (typed ? `${typed.replace(/\s*$/, '\n')}${words}` : words))
  }
  const choose = () => input.current?.click()
  const chooser: ReactNode = (
    <input
      ref={input}
      type="file"
      multiple
      hidden
      tabIndex={-1}
      aria-hidden="true"
      onChange={(e) => {
        add(Array.from(e.target.files ?? []))
        e.target.value = ''
      }}
    />
  )
  return { files, add, remove, clear, drop, restore, onPaste, edit, choose, chooser }
}

/** The button that opens the browser's own way of choosing files. */
export function AttachButton({ onClick, className, size = 16 }: { onClick: () => void; className: string; size?: number }) {
  return (
    <button type="button" className={className} title="Attach files or pictures" aria-label="Attach files or pictures" onClick={onClick}>
      <Glyph name="clip" size={size} />
    </button>
  )
}

/** What shows over a box while files are dragged over it. */
export function DropHint({ shown, text }: { shown: boolean; text: string }) {
  if (!shown) return null
  return (
    <div className="att-drop" aria-hidden="true">
      <Glyph name="drop" size={18} />
      {text}
    </div>
  )
}

/** One file in a box: its picture or its ending, its name, its kind and size, how far it has got while it is sent, and a way to take it off. */
export function FileChip({
  p,
  onRemove,
  onEdit,
  sent,
  compact = false,
}: {
  p: Picked
  onRemove?: () => void
  /** Puts the words of a file of pasted text back into the box, which is offered for no other file. */
  onEdit?: () => void
  /** How far it has got while it is sent, from 0 to 1. */
  sent?: number
  compact?: boolean
}) {
  const kind = kindOf(p.file.type, p.file.name)
  const going = sent !== undefined
  return (
    <span className={`att-chip${compact ? ' att-chip--compact' : ''}${going ? ' is-sending' : ''}`}>
      <span className="att-th">{p.file.type.startsWith('image/') ? <Thumb file={p.file} label={p.file.name} /> : endingOf(p.file.name)}</span>
      <span className="att-text">
        <span className="att-name" dir="auto" title={p.file.name}>
          {p.file.name}
        </span>
        <small>{going ? (sent >= 1 ? 'Sent, waiting for It to take it' : `Sending, ${Math.floor(sent * 100)}%`) : `${kind} · ${sizeSaid(p.file.size)}`}</small>
      </span>
      {onEdit && !going && isPasted(p.file) && (
        <button type="button" className="att-edit" onClick={onEdit}>
          Edit
        </button>
      )}
      {onRemove && !going && (
        <button type="button" className="att-x" aria-label={`Take off ${theirs(p.file.name)}`} title="Take it off" onClick={onRemove}>
          <Glyph name="x" size={12} />
        </button>
      )}
      {going && (
        <span className="att-bar" aria-hidden="true">
          <i style={{ width: `${Math.round(Math.min(1, sent) * 100)}%` }} />
        </span>
      )}
    </span>
  )
}

/** How many files there are, said where there is no room for their names: "3 files". */
export const filesSaid = (n: number): string => `${n} ${n === 1 ? 'file' : 'files'}`

/** The chips of every file a box carries, or nothing while it carries none. */
export function FileChips({
  files,
  onRemove,
  onEdit,
  sent,
  compact = false,
}: {
  files: Picked[]
  onRemove?: (id: string) => void
  onEdit?: (p: Picked) => void
  sent?: number
  compact?: boolean
}) {
  // Each is said to be as far as the whole: they go one after another, and the whole is what the person waits for
  if (!files.length) return null
  return (
    <div className={`att-chips${compact ? ' att-chips--compact' : ''}`}>
      {files.map((p) => (
        <FileChip
          key={p.id}
          p={p}
          onRemove={onRemove ? () => onRemove(p.id) : undefined}
          onEdit={onEdit ? () => onEdit(p) : undefined}
          sent={sent}
          compact={compact}
        />
      ))}
    </div>
  )
}

/** What could not be sent from a box that has something else in it by now, beside that box: sent again from here, or let go of. */
export function NotSent({ unsent, busy = false, onAgain, onLetGo }: { unsent: Unsent; busy?: boolean; onAgain: () => void; onLetGo: () => void }) {
  return (
    <div className="ws-box-failed" role="alert">
      <span className="one-line" title={unsent.text.trim() || undefined}>
        Not sent: “<bdi>{unsent.text.trim() || filesSaid(unsent.files.length)}</bdi>”
      </span>
      <button type="button" className="ws-box-again" disabled={busy} onClick={onAgain}>
        Send again
      </button>
      <button type="button" className="ws-box-again" aria-label="Let it go" title="Let it go" onClick={onLetGo}>
        <Glyph name="x" size={11} />
      </button>
    </div>
  )
}

/** The files that went with a message in the conversation: each as a small tile of its own picture, where this tab still has it, or its ending. */
export function FilesSent({ files, className = '' }: { files: FileSaid[] | null | undefined; className?: string }) {
  if (!files?.length) return null
  return (
    <span className={`att-sent ${className}`}>
      {files.map((f, i) => {
        const own = thumbFor(f)
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: two files of one message may share a name
          <span key={`${i}:${f.name}`} className="att-sent-one" title={`${theirs(f.name)} · ${kindOf(f.type, f.name)} · ${sizeSaid(f.size)}`}>
            {own ? <Thumb file={own} label={f.name} /> : <span className="att-ending">{endingOf(f.name)}</span>}
          </span>
        )
      })}
    </span>
  )
}
