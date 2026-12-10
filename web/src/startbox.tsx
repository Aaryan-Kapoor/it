// The start box: what the person types for an agent to do, the files that go with it, and Start.
// Who starts it and where are said in one quiet line under the box, each part of which opens one
// picker with two halves: who starts (the agent app, its model and its effort, and the mode under
// them) and where (the machine and its folders). It offers only what can really be started and
// says of the rest why not. Start asks the backend for the workspace, with its files, and the
// window goes to it.
import { startModes, TAKES, type WakeModeChoice } from '@it/protocol'
import { useConvex, useMutation } from 'convex/react'
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { AppMark, appChoiceName, appName } from './appmark'
import { FileChips, useAttach } from './attach'
import { Glyph, type GlyphName } from './glyphs'
import {
  type AppChoice,
  andList,
  appChoices,
  choiceId,
  defaultMode,
  effortLabel,
  effortsFor,
  folderChoices,
  looksLikePath,
  type MachineRow,
  machineOnline,
  modelShort,
  modelsOffered,
  newClientId,
  type Remembered,
  remember,
  remembered,
  shortPath,
  startingChoices,
  startRefusal,
  systemName,
  whenAgo,
} from './home-data'
import { api, displayKey, type Id, navigate, refusal, useBackendTakes } from './lib'
import { type StartGoing, startWith } from './startfiles'
import { onStartFill, type StartFill, takeStartFiles, takeStartFill } from './startfill'
import './home.css'

/** What the box says while it is empty, which Tab takes. */
export const EXAMPLE = 'Make me a dashboard for this project that I can leave open'
/** What a first visit offers to take with a press. */
export const TRIES = [
  'Open a whiteboard so I can sketch what I mean',
  'Draw the flat as a floor plan, and let me move the furniture',
  'Quiz me on Spanish verbs, and keep score',
]

/** What the view that draws the box may ask of it. */
export interface StartBoxApi {
  focus(): void
}

/** Where words handed to the box from elsewhere wait for it, such as the words of a search that found nothing. */
let handed: string | null = null
const handedHearers = new Set<() => void>()
/** Hands words to the box, which adds them to what it holds as it is drawn, or at once where it is. Nothing is started by it. */
export function handToBox(words: string): void {
  handed = words
  for (const fn of handedHearers) fn()
}

/** What gives the keyboard to the box that is drawn now, where one is. */
const focusers = new Set<() => void>()
/** Gives the keyboard to the box, where it is drawn. */
export function focusBox(): void {
  for (const fn of focusers) fn()
}

const phoneQuery = '(max-width: 720px)'
/** Whether the window is a phone's now. */
export const isPhone = (): boolean => typeof matchMedia === 'function' && matchMedia(phoneQuery).matches
/** Whether the window is a phone's, where the picker is a sheet, kept as the window changes. */
export function usePhone(): boolean {
  return useSyncExternalStore((fn) => {
    if (typeof matchMedia !== 'function') return () => {}
    const q = matchMedia(phoneQuery)
    q.addEventListener?.('change', fn)
    return () => q.removeEventListener?.('change', fn)
  }, isPhone)
}

/** A mode's name made short, for a line that has too little room for the whole of it. The whole is said by the pointer resting on it, and in the picker. */
const MODE_SHORT: Record<string, string> = {
  bypassPermissions: 'Bypass',
  acceptEdits: 'Edits',
  'approve-for-me': 'Approve',
  ask: 'Ask',
  'full-access': 'Full',
}

/** A mode's picture, by what it lets the agent do. */
const MODE_ICON: Record<string, GlyphName> = {
  bypassPermissions: 'bypass',
  'full-access': 'bypass',
  auto: 'bolt',
  'approve-for-me': 'bolt',
  acceptEdits: 'pencil',
  default: 'ask',
  dontAsk: 'ask',
  ask: 'ask',
  'read-only': 'plan',
}

// ---------- the picker's choices ----------

type Group = 'app' | 'model' | 'effort' | 'mode' | 'machine' | 'folder'
/** A part of the line under the box, each of which opens the picker where it is chosen. */
type Part = 'app' | 'mode' | 'machine' | 'folder'
/** How many rows what is in a line takes, counted by where each part of it begins. */
const rowsOf = (line: HTMLElement): number => new Set(([...line.children] as HTMLElement[]).map((p) => Math.round(p.offsetTop))).size
type Pane = 'agent' | 'where'
type Tab = 'agent' | 'model' | 'where'
const PANE: Record<Group, Pane> = { app: 'agent', model: 'agent', effort: 'agent', mode: 'agent', machine: 'where', folder: 'where' }
const TAB: Record<Group, Tab> = { app: 'agent', mode: 'agent', model: 'model', effort: 'model', machine: 'where', folder: 'where' }
const COLS: Group[] = ['app', 'model', 'effort', 'machine', 'folder']
const GROUPS: Group[] = ['app', 'model', 'effort', 'mode', 'machine', 'folder']

/** One choice in the picker. */
interface Opt {
  g: Group
  id: string
  label: ReactNode
  /** What it is found by when something is typed. */
  words: string
  icon?: ReactNode
  note?: string
  /** Why it cannot be chosen, where it cannot, with the one thing that would put that right. */
  off?: { why: string; fix?: AppChoice['fix']; app?: AppChoice; quiet?: boolean }
  on: boolean
  miss: boolean
  typed?: boolean
}
type Options = Record<Group, Opt[]>

/** The few words a choice that cannot be started says beside its name, as Machines words it. */
function shortWhy(a: AppChoice): string {
  if (a.word === 'Version too old') return 'Too old'
  if (a.word === 'Needs your approval') return 'Needs approval'
  if (a.word === 'Found, not connected') return 'Not connected'
  if (a.word === 'Connecting…') return 'Connecting'
  return a.word
}

// ---------- the box ----------

export function StartBox({
  machines,
  now,
  first,
  api: handle,
}: {
  machines: MachineRow[]
  now: number
  /** Whether nothing has been started yet, when the box says what will happen and offers a few things to ask. */
  first: boolean
  api?: Ref<StartBoxApi>
}) {
  const convex = useConvex()
  const phone = usePhone()
  const takesFiles = useBackendTakes(TAKES.workspaceFiles)
  const [text, setText] = useState('')
  const [kept, setKept] = useState<Remembered>(remembered)
  const [machineId, setMachineId] = useState<string | null>(null)
  const [appId, setAppId] = useState<string | null>(null)
  const [folder, setFolder] = useState<string | null>(null)
  const [mode, setMode] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const [hint, setHint] = useState<ReactNode>(null)
  const [nudging, setNudging] = useState(false)
  /** Why the box was opened filled in, said until it starts. */
  const [filled, setFilled] = useState<string | null>(null)
  const [refusedFiles, setRefusedFiles] = useState<string | null>(null)
  const [going, setGoing] = useState<StartGoing | null>(null)
  const att = useAttach(setRefusedFiles)
  const field = useRef<HTMLTextAreaElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  /**
   * One id for one start, kept until it is answered, so that a start sent twice after a lost
   * answer is the same start. It is kept to what was asked with it: changed afterwards, what is
   * sent is another start, which the backend must not take for the first.
   */
  const clientId = useRef<string | null>(null)
  const askedWith = useRef('')
  const alive = useRef(true)
  useEffect(
    () => () => {
      alive.current = false
    },
    [],
  )

  // What the person chose here, or else where the box begins
  const begins = useMemo(() => startingChoices(machines, kept, now), [machines, kept, now])
  const machine = machines.find((m) => m.id === machineId) ?? begins.machine
  const apps = useMemo(() => (machine ? appChoices(machine) : []), [machine])
  const app =
    apps.find((a) => a.startable && choiceId(a.harness, a.via) === appId) ?? (machine === begins.machine ? begins.app : apps.find((a) => a.startable)) ?? null
  const cid = app ? choiceId(app.harness, app.via) : ''
  const chosenFolder = folder ?? (machine ? (kept.folder?.[machine.id] ?? machine.folders?.[0]?.path ?? '') : '')
  const modes: readonly WakeModeChoice[] = app ? startModes(app.harness) : []
  const keptMode = app ? kept.mode?.[app.harness] : undefined
  const chosenMode = !app
    ? null
    : mode && modes.some((c) => c.id === mode)
      ? mode
      : keptMode && modes.some((c) => c.id === keptMode)
        ? keptMode
        : defaultMode(app.harness, machine)
  const offered = app ? modelsOffered(machine, app.harness, app.via) : null
  const model = offered?.models.find((x) => x.id === kept.model?.[cid]) ?? null
  const effort = effortsFor(offered, model).find((x) => x === kept.effort?.[cid]) ?? null
  const online = machine ? machineOnline(machine, now) : false
  const typed = text.trim()

  const choose = useCallback((change: (r: Remembered) => Remembered) => {
    remember(change)
    setKept(remembered())
  }, [])

  // ---------- the picker ----------
  const [open, setOpen] = useState(false)
  const [g, setG] = useState<Group>('app')
  const [i, setI] = useState(0)
  const [q, setQ] = useState('')
  const [tab, setTab] = useState<Tab>('agent')
  const [forced, setForced] = useState<Opt | null>(null)
  const back = useRef<Group>('app')
  const search = useRef<HTMLInputElement>(null)

  const M: Options = useMemo(() => {
    const ql = q.trim().toLowerCase()
    const path = looksLikePath(q)
    const miss = (words: string) => Boolean(ql) && (path || !words.toLowerCase().includes(ql))
    const here = new Set(apps.map((a) => choiceId(a.harness, a.via)))
    // Apps another machine has and this one does not are named too, as not being here
    const elsewhere = machines
      .filter((m) => m.id !== machine?.id)
      .flatMap((m) => appChoices(m))
      .filter((a, n, all) => !here.has(choiceId(a.harness, a.via)) && all.findIndex((b) => choiceId(b.harness, b.via) === choiceId(a.harness, a.via)) === n)
    const appOpts: Opt[] = [
      ...apps.map(
        (a): Opt => ({
          g: 'app',
          id: choiceId(a.harness, a.via),
          label: appChoiceName(a.harness, a.via),
          words: appChoiceName(a.harness, a.via),
          icon: <AppMark harness={a.harness} via={a.via} size={16} />,
          note: a.startable ? (a.tone === 'wait' ? shortWhy(a) : undefined) : shortWhy(a),
          off: a.startable ? undefined : { why: a.detail ?? `${a.name} cannot be started on ${machine?.name ?? 'this machine'} now.`, fix: a.fix, app: a },
          on: app !== null && choiceId(app.harness, app.via) === choiceId(a.harness, a.via),
          miss: miss(appChoiceName(a.harness, a.via)),
        }),
      ),
      ...elsewhere.map(
        (a): Opt => ({
          g: 'app',
          id: choiceId(a.harness, a.via),
          label: appChoiceName(a.harness, a.via),
          words: appChoiceName(a.harness, a.via),
          icon: <AppMark harness={a.harness} via={a.via} size={16} />,
          note: `Not on ${machine?.name ?? 'this machine'}`,
          off: { why: `${appChoiceName(a.harness, a.via)} is not set up on ${machine?.name ?? 'this machine'}.`, quiet: true },
          on: false,
          miss: miss(appChoiceName(a.harness, a.via)),
        }),
      ),
    ]
    const modelOpts: Opt[] = offered
      ? [{ id: '', label: 'Default' }, ...offered.models].map((x) => ({
          g: 'model' as const,
          id: x.id,
          label: x.label,
          words: x.label,
          on: (model?.id ?? '') === x.id,
          miss: miss(x.label),
        }))
      : []
    const efforts = effortsFor(offered, model)
    const effortOpts: Opt[] = efforts.length
      ? ['', ...efforts].map((x) => ({
          g: 'effort' as const,
          id: x,
          label: x ? effortLabel(x) : 'Default',
          words: x ? effortLabel(x) : 'Default',
          on: (effort ?? '') === x,
          miss: miss(x ? effortLabel(x) : 'Default'),
        }))
      : []
    const modeOpts: Opt[] = modes.map((c) => ({
      g: 'mode',
      id: c.id,
      label: c.label,
      words: c.label,
      icon: <Glyph name={MODE_ICON[c.id] ?? 'ask'} size={14} />,
      on: chosenMode === c.id,
      miss: miss(c.label),
    }))
    const machineOpts: Opt[] = machines.map((m) => {
      const on = machineOnline(m, now)
      return {
        g: 'machine',
        id: m.id,
        label: m.name,
        words: m.name,
        icon: <Glyph name="laptop" size={16} />,
        note: on ? (m.runsIt ? 'It runs here' : systemName(m.system)) : m.off ? 'Off' : 'Offline',
        off: on
          ? undefined
          : { why: `${m.name} was seen ${whenAgo(m.lastSeenAt, now)}. It takes a start once it is back.`, fix: { kind: 'machines', label: 'Open Machines' } },
        on: machine?.id === m.id,
        miss: miss(m.name),
      }
    })
    const list = folderChoices(machine, '').map((f) => f.path)
    if (chosenFolder && !list.includes(chosenFolder)) list.unshift(chosenFolder)
    const folderOpts: Opt[] = list.map((p) => {
      const cut = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1
      return {
        g: 'folder',
        id: p,
        label: (
          <>
            <span className="hm-dim">{p.slice(0, cut)}</span>
            {p.slice(cut)}
          </>
        ),
        words: p,
        icon: <Glyph name="folder" size={16} />,
        on: chosenFolder === p,
        miss: Boolean(ql) && !p.toLowerCase().includes(ql),
      }
    })
    const want = q.trim().replace(/[\\/]+$/, '')
    if (path && want.length > 1 && !list.includes(want))
      folderOpts.push({ g: 'folder', id: want, label: `Use ${want}`, words: want, icon: <Glyph name="plus" size={16} />, on: false, miss: false, typed: true })
    return { app: appOpts, model: modelOpts, effort: effortOpts, mode: modeOpts, machine: machineOpts, folder: folderOpts }
  }, [q, apps, machines, machine, app, offered, model, effort, modes, chosenMode, chosenFolder, now])

  const live = useCallback((group: Group, opts: Options = M) => opts[group].flatMap((o, n) => (o.miss ? [] : [n])), [M])
  const anyLive = GROUPS.some((x) => live(x).length > 0)
  /** Puts the highlight in a group: on what is chosen there, or on its last row when coming up from the mode. */
  const goTo = (group: Group, last = false, opts: Options = M): boolean => {
    const l = live(group, opts)
    if (!l.length) return false
    const on = opts[group].findIndex((o) => o.on)
    setG(group)
    setI(last ? l[l.length - 1]! : l.includes(on) ? on : l[0]!)
    setTab(TAB[group])
    setForced(null)
    return true
  }
  const openPicker = (from: Group) => {
    setQ('')
    setForced(null)
    back.current = 'app'
    setOpen(true)
    // A machine with no folder yet opens on its machines, in the same half
    if (!goTo(from) && !(PANE[from] === 'where' && goTo('machine'))) goTo('app')
    if (!phone) requestAnimationFrame(() => search.current?.focus({ preventScroll: true }))
  }
  const closePicker = (refocus?: 'text') => {
    setOpen(false)
    setQ('')
    if (refocus) field.current?.focus({ preventScroll: true })
  }
  // A press anywhere but in the picker or on a part of the line under the box closes it, on a laptop. On a phone the sheet has its own scrim
  useEffect(() => {
    if (!open || phone) return
    const away = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('.hm-pk, .hm-part')) setOpen(false)
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open, phone])

  const pick = (o: Opt | undefined) => {
    if (!o) return
    setForced(null)
    if (o.off) {
      setForced(o)
      return
    }
    if (o.g === 'app') {
      if (!machine) return
      setAppId(o.id)
      setMode(null)
      choose((r) => ({ ...r, app: { ...r.app, [machine.id]: o.id } }))
    } else if (o.g === 'model') choose((r) => ({ ...r, model: { ...r.model, [cid]: o.id } }))
    else if (o.g === 'effort') choose((r) => ({ ...r, effort: { ...r.effort, [cid]: o.id } }))
    else if (o.g === 'mode') {
      if (!app) return
      setMode(o.id)
      choose((r) => ({ ...r, mode: { ...r.mode, [app.harness]: o.id } }))
    } else if (o.g === 'machine') {
      // The machine decides the rest: its own folders, and the same app where it can start there, or one that can
      const to = machines.find((m) => m.id === o.id)
      setMachineId(o.id)
      setAppId(to && appChoices(to).some((a) => a.startable && choiceId(a.harness, a.via) === cid) ? cid : null)
      setFolder(null)
      setMode(null)
      choose((r) => ({ ...r, machine: o.id }))
    } else {
      if (!machine) return
      setFolder(o.id)
      setQ('')
      choose((r) => ({ ...r, folder: { ...r.folder, [machine.id]: o.id } }))
    }
    setG(o.g)
  }
  // The highlight stays on what was chosen, as the lists are drawn again around it
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the lists change
  useEffect(() => {
    if (!open) return
    const n = M[g].findIndex((o) => o.on)
    if (!M[g].length) goTo('app')
    else if (i >= M[g].length) setI(Math.max(0, n))
  }, [M])

  const onSearch = (value: string) => {
    setQ(value)
    setForced(null)
    // What is typed is looked for where the highlight is first, then in the rest of that half, then in the other
    const ql = value.trim().toLowerCase()
    const path = looksLikePath(value)
    const has = (x: Group) => (x === 'folder' && path) || M[x].some((o) => !ql || (!path && o.words.toLowerCase().includes(ql)))
    const to = path ? 'folder' : [g, ...GROUPS.filter((x) => PANE[x] === PANE[g]), ...GROUPS].find(has)
    if (to) {
      setG(to)
      setI(-1)
      if (!phone) setTab(TAB[to])
    }
  }
  // After a search, the highlight goes to the first row that matches, or the folder typed
  useEffect(() => {
    if (!open || i !== -1) return
    const typedAt = M.folder.findIndex((o) => o.typed)
    if (g === 'folder' && typedAt >= 0) return setI(typedAt)
    const l = live(g)
    setI(l[0] ?? 0)
  }, [open, i, g, M, live])

  const pkKeys = (e: ReactKeyboardEvent) => {
    const k = e.key
    if (k === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      return closePicker('text')
    }
    if (k === 'Enter') {
      e.preventDefault()
      if (anyLive) pick(M[g][i])
      return
    }
    if (k === 'Tab') {
      e.preventDefault()
      if (PANE[g] === 'agent') goTo('folder') || goTo('machine')
      else goTo('app') || goTo('model') || goTo('mode')
      return
    }
    if (!k.startsWith('Arrow')) return
    const side = k === 'ArrowRight' ? 1 : k === 'ArrowLeft' ? -1 : 0
    const input = search.current
    if (side && q && input && input.selectionStart !== (side > 0 ? q.length : 0)) return
    e.preventDefault()
    if (!anyLive) return
    const l = live(g)
    const at = l.indexOf(i)
    setForced(null)
    if (at < 0) {
      if (l.length) setI(l[0]!)
    } else if (g === 'mode') {
      if (side) {
        if (l[at + side] !== undefined) setI(l[at + side]!)
      } else if (k === 'ArrowUp') goTo(back.current, true) || (['app', 'model', 'effort'] as Group[]).some((x) => goTo(x, true))
    } else if (k === 'ArrowDown') {
      if (at < l.length - 1) setI(l[at + 1]!)
      else if (PANE[g] === 'agent' && live('mode').length) {
        back.current = g
        goTo('mode')
      }
    } else if (k === 'ArrowUp') {
      if (at > 0) setI(l[at - 1]!)
    } else {
      const cols = COLS.filter((x) => PANE[x] === PANE[g] && live(x).length)
      const to = cols[cols.indexOf(g) + side]
      if (to) goTo(to)
    }
  }
  // The row that has the highlight stays in view
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked at again whenever the highlight moves
  useEffect(() => {
    if (!open) return
    document.querySelector('.hm-pk .hm-opt.is-active')?.scrollIntoView?.({ block: 'nearest' })
  }, [open, g, i])

  // ---------- filled in from elsewhere ----------
  const fill = (f: StartFill) => {
    const to = machines.find((m) => m.id === f.machineId)
    setText(f.prompt)
    setSaid(null)
    setMachineId(to?.id ?? null)
    setAppId(f.harness ? choiceId(f.harness, f.via ?? null) : null)
    setFolder(f.folder ?? null)
    setMode(f.mode ?? null)
    setFilled(f.note ?? null)
    att.add(takeStartFiles())
    clientId.current = null
    requestAnimationFrame(() => {
      wrap.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
      if (f.pick) openPicker(f.pick)
      else {
        field.current?.focus()
        field.current?.setSelectionRange(f.prompt.length, f.prompt.length)
      }
    })
  }
  const fillRef = useRef(fill)
  fillRef.current = fill
  useEffect(() => {
    const take = () => {
      const f = takeStartFill()
      if (f) fillRef.current(f)
    }
    take()
    return onStartFill(take)
  }, [])
  // Words handed over from elsewhere are added to what is in the box, and nothing is started by them
  useEffect(() => {
    const take = () => {
      if (handed === null) return
      const words = handed
      setText((was) => (was.trim() ? `${was.replace(/\s*$/, '\n')}${words}` : words))
      handed = null
      requestAnimationFrame(() => field.current?.focus())
    }
    take()
    handedHearers.add(take)
    return () => {
      handedHearers.delete(take)
    }
  }, [])

  useImperativeHandle(handle, () => ({ focus: () => field.current?.focus() }))
  useEffect(() => {
    const focus = () => field.current?.focus()
    focusers.add(focus)
    return () => {
      focusers.delete(focus)
    }
  }, [])

  // The field grows with what is in it
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again whenever the text changes
  useEffect(() => {
    const f = field.current
    if (!f) return
    f.style.height = 'auto'
    f.style.height = `${Math.min(Math.max(56, f.scrollHeight), 264)}px`
  }, [text])

  // ---------- starting ----------
  /** A start on its way from this box, which a second press before it is answered does not send again. */
  const pressed = useRef(false)
  /** Shakes the box and gives it the keyboard, saying why where the box does not say it already. */
  const nudge = (why: ReactNode) => {
    setHint(why)
    setNudging(false)
    requestAnimationFrame(() => setNudging(true))
    setTimeout(() => alive.current && setNudging(false), 900)
    field.current?.focus()
  }
  const go = async () => {
    if (pressed.current || busy) return
    if (!typed)
      return nudge(
        phone ? (
          'Say what you want first.'
        ) : (
          <>
            Say what you want first, or press <kbd>Tab</kbd> to take the example.
          </>
        ),
      )
    if (!machine) return nudge('No machine is connected to It yet. Run it setup where your agent apps run.')
    if (!online) return nudge(null)
    if (!app) return openPicker('app')
    if (!chosenFolder) return openPicker('folder')
    pressed.current = true
    setBusy(true)
    setSaid(null)
    setOpen(false)
    const files = takesFiles ? att.files.map((p) => p.file) : []
    // What this start sends: once it is made, only that is cleared, and what was typed or added meanwhile stays
    const sentText = text
    const sentFiles = takesFiles ? att.files.map((p) => p.id) : []
    const ask = {
      machineId: machine.id as Id<'machines'>,
      harness: app.harness,
      ...(app.via === 't3' ? { via: 't3' as const } : {}),
      folder: chosenFolder,
      ...(chosenMode ? { mode: chosenMode } : {}),
      ...(model ? { model: model.id } : {}),
      ...(effort ? { effort } : {}),
      prompt: typed,
      displayKey: displayKey(),
    }
    const asked = JSON.stringify([ask, att.files.map((p) => p.id)])
    if (askedWith.current !== asked) clientId.current = null
    clientId.current ??= newClientId()
    askedWith.current = asked
    if (files.length) setGoing({ sent: 0, waiting: false })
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
      setText((was) => (was === sentText ? '' : was))
      att.drop(sentFiles)
      navigate(`/w/${key}`)
    } catch (err) {
      const r = refusal(err) as ReturnType<typeof refusal> & Record<string, unknown>
      setGoing(null)
      // Refused for good: what is sent next is another start. Left unanswered, the same start is sent again
      if (r.code !== 'error' && r.code !== 'unavailable') clientId.current = null
      if (r.code === 'unavailable' && (r.off || r.paused)) clientId.current = null
      setSaid(startRefusal(r, app.name, machine.name))
    } finally {
      pressed.current = false
      if (alive.current) setBusy(false)
    }
  }

  const onKey = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void go()
    } else if (e.key === 'Tab' && !text && !e.shiftKey) {
      e.preventDefault()
      setText(EXAMPLE)
      setHint(null)
    } else if (e.key === 'Escape' && open) closePicker()
  }

  // What the box says under it, where something is in the way
  let note: { tone: 'bad' | 'wait' | 'plain'; text: ReactNode; act?: { label: string; run: () => void } } | null = null
  if (hint) note = { tone: 'plain', text: hint }
  else if (said) note = { tone: 'bad', text: said }
  else if (refusedFiles) note = { tone: 'wait', text: refusedFiles, act: { label: 'Got it', run: () => setRefusedFiles(null) } }
  else if (going?.waiting) note = { tone: 'wait', text: 'It cannot be reached just now. The files go as soon as it can be, and the start with them.' }
  else if (filled) note = { tone: 'wait', text: filled }
  else if (machine && !online) {
    const other = machines.find((m) => m.id !== machine.id && machineOnline(m, now) && appChoices(m).some((a) => a.startable))
    note = {
      tone: 'bad',
      text: machine.off
        ? `${machine.name} is off. Start It there, or choose another machine.`
        : machine.paused
          ? `${machine.name} hands nothing to an agent for now. Update It there, or choose another machine.`
          : `${machine.name} is offline, seen ${whenAgo(machine.lastSeenAt, now)}. Start It there, or choose another machine.`,
      ...(other
        ? { act: { label: `Use ${other.name}`, run: () => pick({ g: 'machine', id: other.id, label: other.name, words: other.name, on: false, miss: false }) } }
        : {}),
    }
  }
  useEffect(() => {
    if (!hint) return
    const t = setTimeout(() => setHint(null), 3600)
    return () => clearTimeout(t)
  }, [hint])

  // ---------- the line under the box ----------
  /** Which part of the line the picker was opened from, by where its highlight is. */
  const partNow: Part = g === 'machine' || g === 'folder' || g === 'mode' ? g : 'app'
  // The machine is said only where another machine could start an agent instead
  const otherMachine = machines.some((m) => m.id !== machine?.id && appChoices(m).some((a) => a.startable))
  const modeChoice = modes.find((c) => c.id === chosenMode) ?? null
  const sub = shortPath(chosenFolder)
  const appWhole = app ? appChoiceName(app.harness, app.via) : ''
  const line = useRef<HTMLDivElement>(null)
  /** How far the line's words are made short to keep it on one row: not at all, the mode, and then the app's name as well. */
  const [short, setShort] = useState(0)
  const [room, setRoom] = useState(0)
  useEffect(() => {
    const el = line.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(() => setRoom(el.clientWidth))
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  const words = [appWhole, model?.label, effort, modeChoice?.id, otherMachine ? machine?.name : '', sub.name].join('|')
  const shortFor = useRef('')
  /** How many rows the line took at each step of shortness tried for the room and the words it has now. */
  const tried = useRef<number[]>([])
  // Begun again from the whole words whenever the room or the words change, and made shorter one
  // step at a time, before the browser draws it, until it is one row. Where no step makes it one
  // row, it is drawn at the least short step that takes the fewest rows: what is still too long
  // goes on to another row, and is never cut off
  useLayoutEffect(() => {
    const el = line.current
    if (!el) return
    const now = `${room}|${words}`
    if (shortFor.current !== now) {
      shortFor.current = now
      tried.current = []
      if (short !== 0) return setShort(0)
    }
    if (tried.current.length > short) return
    tried.current[short] = rowsOf(el)
    if (tried.current[short]! > 1 && short < 2) return setShort(short + 1)
    const best = tried.current.indexOf(Math.min(...tried.current))
    if (best !== short) setShort(best)
  })
  const part = (name: Part, label: ReactNode, tip: string, whole: string) => (
    <button
      type="button"
      className="hm-part"
      data-picker={name}
      aria-haspopup="dialog"
      aria-expanded={open && partNow === name}
      aria-label={whole}
      data-tip={tip}
      onClick={() => (open && partNow === name ? closePicker() : openPicker(name))}
    >
      {label}
    </button>
  )
  const appSaid = [app ? (short >= 2 ? appName(app.harness) : appWhole) : '', model ? modelShort(model.label) : '', effort ? effortLabel(effort) : '']
    .filter(Boolean)
    .join(' · ')
  const appTip = [appWhole, model?.label, effort ? `${effortLabel(effort)} effort` : ''].filter(Boolean).join(' · ')

  return (
    <>
      <div className={`hm-cw${first ? ' is-first' : ''}`} ref={wrap}>
        <form
          className={`hm-composer${att.dropping ? ' is-drop' : ''}${nudging ? ' is-nudged' : ''}`}
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault()
            void go()
          }}
          {...(takesFiles ? att.dropProps : {})}
        >
          <textarea
            ref={field}
            rows={2}
            aria-label="What should the agent do?"
            placeholder={EXAMPLE}
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              setSaid(null)
              setHint(null)
            }}
            onKeyDown={onKey}
            onPaste={takesFiles ? att.onPaste : undefined}
            spellCheck
          />
          {takesFiles && att.files.length > 0 && (
            <div className="hm-files">
              <FileChips files={att.files} onRemove={busy ? undefined : att.remove} sent={going && !going.waiting ? going.sent : undefined} compact />
            </div>
          )}
          <div className="hm-bar">
            {takesFiles && (
              <button type="button" className="hm-ib hm-attach" aria-label="Attach files or pictures" data-tip="Attach files or pictures" onClick={att.choose}>
                <Glyph name="clip" size={16} />
              </button>
            )}
            {takesFiles && att.chooser}
          </div>
          <button className={`hm-start${busy ? ' is-busy' : ''}`} type="submit" aria-label="Start">
            <span>Start</span>
            <Glyph name="up" size={14} className="hm-start-ic" />
            <i className="hm-spin" />
          </button>
        </form>
        {/* biome-ignore lint/a11y/useSemanticElements: a row of buttons, which a fieldset would draw a box around */}
        <div className="hm-line" role="group" aria-label="Start with" ref={line}>
          {part(
            'app',
            app ? (
              <>
                <AppMark harness={app.harness} via={app.via} size={14} />
                <span className="hm-part-t">{appSaid}</span>
              </>
            ) : (
              <>
                <span className="hm-st hm-st-amber">
                  <i />
                </span>
                <span className="hm-part-t">{machine ? `No app to start on ${machine.name}` : 'No agent app yet'}</span>
              </>
            ),
            app ? `${appTip}\nThe agent app, its model and its effort` : 'Choose an agent app',
            app ? `Agent app: ${appTip}` : machine ? `No app to start on ${machine.name}` : 'No agent app yet',
          )}
          {modeChoice &&
            part(
              'mode',
              <>
                <Glyph name={MODE_ICON[modeChoice.id] ?? 'ask'} size={14} />
                <span className="hm-part-t">{short >= 1 ? (MODE_SHORT[modeChoice.id] ?? modeChoice.label) : modeChoice.label}</span>
              </>,
              `${modeChoice.label}\n${modeChoice.says ?? 'What the agent may do without asking'}`,
              `Mode: ${modeChoice.label}`,
            )}
          {otherMachine &&
            part(
              'machine',
              <>
                <Glyph name="laptop" size={14} />
                <span className="hm-part-t">{machine?.name ?? 'No machine'}</span>
              </>,
              `${machine?.name ?? 'No machine'}\nThe machine it runs on`,
              `Machine: ${machine?.name ?? 'none'}`,
            )}
          {part(
            'folder',
            <>
              <Glyph name="folder" size={14} />
              <span className="hm-part-t">{chosenFolder ? sub.name : 'Choose a folder'}</span>
            </>,
            chosenFolder ? `${chosenFolder}\nThe folder it works in${otherMachine || !machine ? '' : `, on ${machine.name}`}` : 'Choose the folder it works in',
            chosenFolder ? `Folder: ${chosenFolder}` : 'Choose a folder',
          )}
        </div>
        {!open && note && (
          <p className={`hm-hint hm-hint--${note.tone}`} role={note.tone === 'bad' ? 'alert' : 'status'}>
            {note.tone !== 'plain' && (
              <span className={`hm-st hm-st-${note.tone === 'bad' ? 'red' : 'amber'}`}>
                <i />
              </span>
            )}
            <span>{note.text}</span>
            {note.act && (
              <button type="button" onClick={note.act.run}>
                {note.act.label}
              </button>
            )}
          </p>
        )}
        {open && (
          <Picker
            M={M}
            g={g}
            i={i}
            q={q}
            tab={tab}
            phone={phone}
            forced={forced}
            anyLive={anyLive}
            machine={machine}
            app={app}
            modelName={model ? modelShort(model.label) : null}
            folderName={chosenFolder ? sub.name : ''}
            search={search}
            onSearch={onSearch}
            onKeys={pkKeys}
            onHover={(o, n) => {
              if (o.g === 'mode' && g !== 'mode' && PANE[g] === 'agent') back.current = g
              setG(o.g)
              setI(n)
              setForced(null)
            }}
            onPick={(o, n) => {
              setG(o.g)
              setI(n)
              if (phone) setTab(TAB[o.g])
              pick(o)
            }}
            onTab={(t) => {
              setQ('')
              goTo(t === 'agent' ? 'app' : t === 'model' ? 'model' : 'folder')
            }}
            onClose={() => closePicker()}
          />
        )}
      </div>
      {first && <FirstVisit machines={machines} machine={machine} app={app} now={now} onTry={(t) => setText(t)} field={field} />}
    </>
  )
}

// ---------- the picker ----------

function Picker({
  M,
  g,
  i,
  q,
  tab,
  phone,
  forced,
  anyLive,
  machine,
  app,
  modelName,
  folderName,
  search,
  onSearch,
  onKeys,
  onHover,
  onPick,
  onTab,
  onClose,
}: {
  M: Options
  g: Group
  i: number
  q: string
  tab: Tab
  phone: boolean
  forced: Opt | null
  anyLive: boolean
  machine: MachineRow | null
  app: AppChoice | null
  modelName: string | null
  folderName: string
  search: RefObject<HTMLInputElement | null>
  onSearch: (v: string) => void
  onKeys: (e: ReactKeyboardEvent) => void
  onHover: (o: Opt, n: number) => void
  onPick: (o: Opt, n: number) => void
  onTab: (t: Tab) => void
  onClose: () => void
}) {
  const pane = PANE[g]
  const cols = 1 + (M.model.length ? 1 : 0) + (M.effort.length ? 1 : 0)
  const act = anyLive ? M[g][i] : undefined
  const shownWhy = forced ?? (!phone && act?.off ? act : null)
  const opt = (o: Opt, n: number) => (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the search field takes the keys for every choice
    <div
      key={`${o.g}-${o.id}`}
      tabIndex={-1}
      className={`hm-opt${o.miss ? ' is-miss' : ''}${!phone && anyLive && o.g === g && n === i ? ' is-active' : ''}`}
      role="option"
      id={`hm-opt-${o.g}-${n}`}
      aria-selected={o.on}
      aria-disabled={o.off ? true : undefined}
      data-quiet={o.off?.quiet ? '' : undefined}
      onMouseMove={() => !phone && (o.g !== g || n !== i) && onHover(o, n)}
      onClick={() => onPick(o, n)}
    >
      {o.icon}
      <span className="hm-opt-l">{o.label}</span>
      {o.note && <span className="hm-opt-n">{o.note}</span>}
      <Glyph name="check" size={15} className="hm-tick" />
    </div>
  )
  /** A column of choices, under its label, or what stands in for them where there are none and `empty` says so. */
  const col = (group: Group, label: string, after?: ReactNode, empty?: string) => (
    <div className="hm-pk-col" data-g={group}>
      {(M[group].length > 0 || empty) && (
        <>
          <div className="hm-pk-label">{label}</div>
          {M[group].length > 0 ? (
            <div className="hm-pk-list" role="listbox" aria-label={label}>
              {M[group].map(opt)}
            </div>
          ) : (
            <p className="hm-pk-note">{empty}</p>
          )}
          {after}
        </>
      )}
    </div>
  )
  const agent = app ? appName(app.harness) : 'the app'
  const modeDesc = (() => {
    const id = !phone && act?.g === 'mode' ? act.id : M.mode.find((o) => o.on)?.id
    const c = app ? startModes(app.harness).find((x) => x.id === id) : undefined
    return c?.says ?? ''
  })()
  const keyHint = (k: string) => <kbd key={k}>{k}</kbd>
  const tabButton = (id: Tab, inner: ReactNode) => (
    <button type="button" className="hm-pk-tab" role="tab" aria-selected={tab === id} onClick={() => onTab(id)}>
      {inner}
    </button>
  )
  return (
    <>
      {phone && <div className="hm-scrim" onClick={onClose} aria-hidden="true" />}
      <div
        className="hm-pk"
        role="dialog"
        aria-label="Start with"
        data-pane={pane}
        data-tab={tab}
        data-cols={cols}
        data-full={M.mode.length > 0 ? '' : undefined}
        onKeyDown={onKeys}
        onMouseDown={(e) => !(e.target as HTMLElement).closest('input') && e.preventDefault()}
      >
        <div className="hm-pk-head">
          <div className="hm-pk-grab" />
          <div className="hm-pk-title">
            <b>Start with</b>
            <button type="button" className="hm-pk-done" onClick={onClose}>
              Done
            </button>
          </div>
          <div className="hm-pk-tabs" role="tablist">
            {tabButton(
              'agent',
              <>
                {app && <AppMark harness={app.harness} via={app.via} size={14} />}
                <span>{app ? appChoiceName(app.harness, app.via) : 'Agent app'}</span>
              </>,
            )}
            {M.model.length > 0 && tabButton('model', <span>{modelName ?? 'Model'}</span>)}
            {tabButton(
              'where',
              <>
                <Glyph name="laptop" size={15} />
                <span>
                  {machine?.name ?? 'Machine'}
                  {folderName ? ` · ${folderName}` : ''}
                </span>
              </>,
            )}
          </div>
        </div>
        <label className="hm-pk-search">
          <Glyph name="search" size={16} />
          <input
            ref={search}
            type="text"
            value={q}
            placeholder={phone ? 'Search folders, or type a path' : 'Search, or type a folder’s path'}
            aria-label="Search, or type a folder’s path"
            spellCheck={false}
            role="combobox"
            aria-expanded="true"
            aria-activedescendant={act ? `hm-opt-${g}-${i}` : undefined}
            onChange={(e) => onSearch(e.target.value)}
          />
        </label>
        <div className="hm-pk-body">
          {col('app', 'Agent app', null, machine ? `No agent app was found on ${machine.name}.` : 'No machine is connected to It yet.')}
          {col(
            'model',
            'Model',
            <p className="hm-pk-note">
              Default is whatever {agent} is set to use on {machine?.name ?? 'that machine'}.
            </p>,
          )}
          {col('effort', 'Effort')}
          {col('machine', 'Machine', null, 'No machine is connected to It yet.')}
          {col(
            'folder',
            `Folder on ${machine?.name ?? 'the machine'}`,
            null,
            'No folder has been used there yet. Type its whole path above, starting with ~ or /.',
          )}
        </div>
        {M.mode.length > 0 && (
          <div className="hm-pk-band">
            <div className="hm-pk-label">Mode</div>
            <div className="hm-pk-seg" role="listbox" aria-label="Mode">
              {M.mode.map(opt)}
            </div>
            <div className="hm-pk-desc">{modeDesc}</div>
          </div>
        )}
        <PickerFoot
          nothing={!anyLive}
          why={shownWhy}
          machine={machine}
          keys={
            <>
              <span className="hm-k">
                {pane === 'agent' && cols === 1 ? [keyHint('↑'), keyHint('↓')] : [keyHint('↑'), keyHint('↓'), keyHint('←'), keyHint('→')]} move
              </span>
              <span className="hm-k">{keyHint('↵')} choose</span>
              <span className="hm-k">
                {keyHint('tab')} {pane !== 'agent' ? (M.model.length ? 'agent app and model' : 'agent app') : cols === 1 ? 'folder' : 'machine and folder'}
              </span>
              <span className="hm-k hm-end">{keyHint('esc')} done</span>
            </>
          }
        />
      </div>
    </>
  )
}

/** The picker's foot: its keys, or why the choice under the highlight cannot be started, with the one thing that puts it right. */
function PickerFoot({ nothing, why, machine, keys }: { nothing: boolean; why: Opt | null; machine: MachineRow | null; keys: ReactNode }) {
  const toggle = useMutation(api.machines.toggle)
  const turnOn = useMutation(api.machines.turnOn)
  const [done, setDone] = useState<string | null>(null)
  // What was said of one choice is not said of the next
  // biome-ignore lint/correctness/useExhaustiveDependencies: said afresh whenever the choice under the highlight changes
  useEffect(() => setDone(null), [why?.id])
  if (nothing)
    return (
      <div className="hm-pk-foot has-why">
        <span className="hm-why">Nothing here is called that. To use another folder, type its path, starting with ~ or /.</span>
      </div>
    )
  if (!why?.off) return <div className="hm-pk-foot">{keys}</div>
  const fix = why.off.fix
  const run = () => {
    if (!fix) return
    if (fix.kind === 'machines' || !machine || !why.off?.app) return navigate('/machines')
    const a = why.off.app
    const asked =
      fix.kind === 'connect'
        ? toggle({ machineId: machine.id as Id<'machines'>, harness: a.harness, on: true })
        : turnOn({ machineId: machine.id as Id<'machines'>, harness: a.harness })
    asked.then(
      () => setDone(fix.kind === 'connect' ? `Connecting on ${machine.name}…` : `Asked ${machine.name} to turn it back on.`),
      (err) => setDone(refusal(err).message),
    )
  }
  return (
    <div className="hm-pk-foot has-why">
      <span className="hm-why">
        <Glyph name="alert" size={14} className="hm-warn" />
        <span>{done ?? why.off.why}</span>
      </span>
      {fix && !done && (
        <button type="button" className="hm-end hm-fix" onClick={run}>
          {fix.kind === 'machines' ? 'Fix on Machines' : fix.label}
        </button>
      )}
    </div>
  )
}

// ---------- a first visit ----------

/** What a person who has started nothing is told under the box: what pressing Start will do, or what stands in its way, and a few things to ask. */
function FirstVisit({
  machines,
  machine,
  app,
  now,
  onTry,
  field,
}: {
  machines: MachineRow[]
  machine: MachineRow | null
  app: AppChoice | null
  now: number
  onTry: (t: string) => void
  field: RefObject<HTMLTextAreaElement | null>
}) {
  const toggle = useMutation(api.machines.toggle)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const m = machine ?? machines.find((x) => x.runsIt) ?? machines[0] ?? null
  let line: ReactNode
  let act: ReactNode = null
  if (!m) line = 'No machine is connected yet. Run it setup where your agent apps run, and they are offered here.'
  else if (app)
    line = (
      <>
        It starts <b>{appChoiceName(app.harness, app.via)}</b> on <b>{m.name}</b>. The page it builds opens here, and on any screen you pair.
      </>
    )
  else {
    const found = m.harnesses.filter((h) => h.addon !== 'too_old' && h.addon !== 'unavailable' && !m.wanted.includes(h.id))
    const names = andList(found.map((h) => appName(h.id)))
    line = found.length
      ? `${names} ${found.length > 1 ? 'are' : 'is'} on ${m.name}, and not connected to It. Connect ${found.length > 1 ? 'them' : 'it'}, and a start here opens your own agent in the folder you choose.`
      : `No agent app It can start was found on ${m.name}. Install one there, and It finds it.`
    if (found.length)
      act = (
        <button
          type="button"
          className="hm-btn hm-btn--go"
          disabled={busy || !machineOnline(m, now)}
          onClick={() => {
            setBusy(true)
            Promise.all(found.map((h) => toggle({ machineId: m.id as Id<'machines'>, harness: h.id, on: true }))).then(
              () => setSaid(`Connecting on ${m.name}. Each app is offered here once it is.`),
              (err) => {
                setSaid(refusal(err).message)
                setBusy(false)
              },
            )
          }}
        >
          {busy && !said ? 'Connecting…' : `Connect ${names}`}
        </button>
      )
  }
  return (
    <div className="hm-first">
      <p>{line}</p>
      {act && <div className="hm-first-act">{act}</div>}
      {said && (
        <p className="hm-first-said" role="status">
          {said}
        </p>
      )}
      <div className="hm-tries">
        <h3>Or try one of these</h3>
        {TRIES.map((t) => (
          <button
            type="button"
            key={t}
            className="hm-try"
            onClick={() => {
              onTry(t)
              requestAnimationFrame(() => field.current?.focus())
            }}
          >
            <span>{t}</span>
            <Glyph name="ret" size={13} className="hm-try-ic" />
          </button>
        ))}
      </div>
    </div>
  )
}
