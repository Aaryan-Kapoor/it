// The start box: what the person types for an agent to do, and the choices that say where and
// how it is started, read as one sentence: [app] on [machine] in [folder] · [mode]. Each choice
// opens a picker that offers only what can really be started, and says of the rest why not and
// the one thing that would put it right. Start asks the backend for the workspace and goes to it.
import { useMutation } from 'convex/react'
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { AppMark } from './appmark'
import { Glyph } from './glyphs'
import {
  type AppChoice,
  appChoices,
  askedBefore,
  choiceId,
  completePath,
  defaultMode,
  folderChoices,
  looksLikePath,
  type MachineRow,
  machineOnline,
  modeChoices,
  newClientId,
  noteAsked,
  remember,
  remembered,
  shortAge,
  shortPath,
  startingChoices,
  startRefusal,
  whenAgo,
} from './home-data'
import { api, displayKey, type Id, navigate, refusal } from './lib'
import { onHandedOver, takeHandedOver } from './switcher'

/** The sentences the box writes for itself while it is empty, one after another. */
export const EXAMPLES = [
  'Make me a dashboard for this project that I can leave open',
  'Show me the plan first, and let me approve it before you touch anything',
  'Lay out three looks for the landing page and let me pick one',
  'Find out why the pairing test fails one night in ten',
  'Open a whiteboard so I can sketch what I mean',
]

/** What the rest of the home may ask of the box. */
export interface StartBoxApi {
  /** Puts a sentence in the box, asking first where the person typed something of their own. */
  put(text: string): void
  focus(): void
}

type PickerName = 'app' | 'machine' | 'folder' | 'mode' | 'history'

const lessMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** The example that writes itself into the empty box: after a while idle, erased a letter at a time and the next typed in. */
function useExample(active: boolean): string {
  const [shown, setShown] = useState(EXAMPLES[0]!)
  useEffect(() => {
    if (!active || lessMotion()) return
    let live = true
    const timers: ReturnType<typeof setTimeout>[] = []
    const sleep = (ms: number) => new Promise<void>((r) => timers.push(setTimeout(r, ms)))
    void (async () => {
      let i = 0
      await sleep(5000)
      while (live) {
        const now = EXAMPLES[i % EXAMPLES.length]!
        for (let n = now.length; n >= 0 && live; n--) {
          setShown(now.slice(0, n))
          await sleep(12)
        }
        const next = EXAMPLES[++i % EXAMPLES.length]!
        for (let n = 0; n <= next.length && live; n++) {
          setShown(next.slice(0, n))
          await sleep(34)
        }
        await sleep(3400)
      }
    })()
    return () => {
      live = false
      for (const t of timers) clearTimeout(t)
    }
  }, [active])
  return shown
}

export function StartBox({ machines, now, firstVisit, api: handle }: { machines: MachineRow[]; now: number; firstVisit: boolean; api?: Ref<StartBoxApi> }) {
  const start = useMutation(api.workspaces.start)
  const [text, setText] = useState('')
  const [touched, setTouched] = useState(false)
  const [kept, setKept] = useState(remembered)
  const [machineId, setMachineId] = useState<string | null>(null)
  const [appId, setAppId] = useState<string | null>(null)
  const [folder, setFolder] = useState<string | null>(null)
  const [mode, setMode] = useState<string | null>(null)
  const [open, setOpen] = useState<PickerName | null>(null)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const box = useRef<HTMLDivElement>(null)
  /** One id for one start, kept until it is answered, so that a start sent twice after a lost answer is the same start. */
  const clientId = useRef<string | null>(null)

  // What the person chose here, or else where the box begins
  const begins = useMemo(() => startingChoices(machines, kept, now), [machines, kept, now])
  const machine = machines.find((m) => m.id === machineId) ?? begins.machine
  const apps = useMemo(() => (machine ? appChoices(machine) : []), [machine])
  const app =
    apps.find((a) => a.startable && choiceId(a.harness, a.via) === appId) ?? (machine === begins.machine ? begins.app : apps.find((a) => a.startable)) ?? null
  const chosenFolder = folder ?? (machine ? (kept.folder?.[machine.id] ?? machine.folders?.[0]?.path ?? '') : '')
  const modes = app ? modeChoices(app.harness, machine) : []
  const chosenMode =
    app && modes.some((c) => c.id === mode)
      ? mode
      : app
        ? kept.mode?.[app.harness] && modes.some((c) => c.id === kept.mode?.[app.harness])
          ? kept.mode[app.harness]!
          : defaultMode(app.harness, machine)
        : null
  const online = machine ? machineOnline(machine, now) : false
  const example = useExample(!touched && !text)
  const typed = text.trim()
  const ready = Boolean(machine && app && online && chosenFolder && typed && !busy)

  useImperativeHandle(handle, () => ({
    put(sentence: string) {
      if (text.trim() && touched && text.trim() !== sentence && !EXAMPLES.includes(text.trim()) && !confirm('Put this in the box in place of what you typed?'))
        return
      setText(sentence)
      setTouched(true)
      requestAnimationFrame(() => {
        const f = field.current
        if (!f) return
        f.focus()
        f.setSelectionRange(sentence.length, sentence.length)
      })
    },
    focus: () => field.current?.focus(),
  }))

  // Words the switcher handed over are started with the choices as they stand, as soon as the box has them
  const [handed, setHanded] = useState(false)
  useEffect(() => {
    const take = () => {
      const t = takeHandedOver()
      if (!t) return
      setText(t)
      setTouched(true)
      setHanded(true)
    }
    take()
    return onHandedOver(take)
  }, [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: started once, with the words the switcher handed over
  useEffect(() => {
    if (!handed) return
    setHanded(false)
    if (ready) void go()
    else field.current?.focus()
  }, [handed])

  // The field grows with what is in it, to four tenths of the window
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again whenever the text changes
  useEffect(() => {
    const f = field.current
    if (!f) return
    f.style.height = 'auto'
    f.style.height = `${Math.min(Math.max(84, f.scrollHeight), Math.round(innerHeight * 0.4))}px`
  }, [text])

  // A press anywhere but in the box closes a picker
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => {
      if (!(e.target instanceof Node && box.current?.contains(e.target))) setOpen(null)
    }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [open])

  const choose = useCallback((change: Parameters<typeof remember>[0]) => {
    remember(change)
    setKept(remembered())
  }, [])
  const pickMachine = (m: MachineRow) => {
    setMachineId(m.id)
    setAppId(null)
    setFolder(null)
    setMode(null)
    choose((r) => ({ ...r, machine: m.id }))
    setOpen(null)
  }
  const pickApp = (a: AppChoice) => {
    if (!machine) return
    setAppId(choiceId(a.harness, a.via))
    setMode(null)
    choose((r) => ({ ...r, app: { ...r.app, [machine.id]: choiceId(a.harness, a.via) } }))
    setOpen(null)
  }
  const pickFolder = (path: string) => {
    if (!machine) return
    setFolder(path)
    choose((r) => ({ ...r, folder: { ...r.folder, [machine.id]: path } }))
    setOpen(null)
    field.current?.focus()
  }
  const pickMode = (id: string) => {
    if (!app) return
    setMode(id)
    choose((r) => ({ ...r, mode: { ...r.mode, [app.harness]: id } }))
    setOpen(null)
  }

  const go = async () => {
    if (!ready || !machine || !app) return
    setBusy(true)
    setSaid(null)
    clientId.current ??= newClientId()
    try {
      const { key } = await start({
        machineId: machine.id as Id<'machines'>,
        harness: app.harness,
        ...(app.via === 't3' ? { via: 't3' as const } : {}),
        folder: chosenFolder,
        ...(chosenMode ? { mode: chosenMode } : {}),
        prompt: typed,
        displayKey: displayKey(),
        clientId: clientId.current,
      })
      noteAsked(typed)
      clientId.current = null
      setText('')
      // The same window becomes the workspace, at once
      navigate(`/w/${key}`)
    } catch (err) {
      const r = refusal(err) as ReturnType<typeof refusal> & Record<string, unknown>
      // Refused for good: what is sent next is another start. Left unanswered, the same start is sent again
      if (r.code !== 'error') clientId.current = null
      setSaid(startRefusal(r, app.name, machine.name))
    } finally {
      setBusy(false)
    }
  }

  const onKey = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void go()
    } else if (e.key === 'Tab' && !text && !e.shiftKey && example) {
      e.preventDefault()
      setText(example)
      setTouched(true)
    } else if (e.key === 'ArrowUp' && !text && askedBefore().length) {
      e.preventDefault()
      setOpen('history')
    } else if (e.key === 'Escape' && open) {
      setOpen(null)
    }
  }

  // What the box says of the choice made, where something about it is in the way
  let note: { tone: 'bad' | 'wait'; text: string; act?: { label: string; run: () => void } } | null = null
  if (said) note = { tone: 'bad', text: said }
  else if (machine && !online) {
    const other = machines.find((m) => m.id !== machine.id && machineOnline(m, now) && appChoices(m).some((a) => a.startable))
    note = {
      tone: 'bad',
      text: machine.off
        ? `${machine.name} is off. Start It there, or choose another machine.`
        : machine.paused
          ? `${machine.name} hands nothing to an agent for now. Update It there, or choose another machine.`
          : `${machine.name} is offline, seen ${shortAge(machine.lastSeenAt, now)} ago. Start It there, or choose another machine.`,
      ...(other ? { act: { label: `Use ${other.name}`, run: () => pickMachine(other) } } : {}),
    }
  } else if (app && app.tone === 'wait' && app.detail) note = { tone: 'wait', text: app.detail }

  const sub = shortPath(chosenFolder)
  return (
    <div className="h-lead-box">
      <div className={`h-start${open && open !== 'history' ? ' is-open' : ''}`} ref={box}>
        <div className="h-start-text">
          <textarea
            ref={field}
            aria-label="What should the agent do?"
            rows={3}
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              setTouched(true)
              setSaid(null)
            }}
            onKeyDown={onKey}
            spellCheck
          />
          {!text && (
            <div className="h-ghost" aria-hidden="true">
              <span>{example}</span>
              <span className="h-caret" />
              {example && <span className="h-kbd h-ghost-tab">Tab</span>}
            </div>
          )}
        </div>
        {note && (
          <div className={`h-start-note h-start-note--${note.tone}`} role={note.tone === 'bad' ? 'alert' : 'status'}>
            <span className="h-dot" data-s={note.tone === 'bad' ? 'failed' : 'needs'} />
            <span>{note.text}</span>
            {note.act && (
              <button type="button" onClick={note.act.run}>
                {note.act.label}
              </button>
            )}
          </div>
        )}
        <div className="h-start-bar">
          {/* biome-ignore lint/a11y/useSemanticElements: the choices read as one sentence, which a fieldset would draw a box around */}
          <div className="h-say" role="group" aria-label="Where and how it starts">
            <Token
              name="app"
              open={open}
              setOpen={setOpen}
              tone={app ? undefined : 'warn'}
              label={
                app ? (
                  <>
                    <AppMark harness={app.harness} via={app.via} size={15} />
                    {app.name}
                  </>
                ) : (
                  <>
                    <span className="h-dot" data-s="needs" />
                    {firstVisit || !machine ? 'No agent app yet' : `No app to start on ${machine.name}`}
                  </>
                )
              }
            >
              <AppPicker machine={machine} apps={apps} chosen={app} onPick={pickApp} onClose={() => setOpen(null)} />
            </Token>
            {machines.length > 1 && (
              <>
                <span className="h-w">on</span>
                <Token
                  name="machine"
                  open={open}
                  setOpen={setOpen}
                  tone={online ? undefined : 'bad'}
                  label={
                    <>
                      <span className="h-dot" data-s={online ? 'ok' : 'off'} />
                      {machine?.name ?? 'No machine'}
                    </>
                  }
                >
                  <MachinePicker machines={machines} chosen={machine} now={now} onPick={pickMachine} onClose={() => setOpen(null)} />
                </Token>
              </>
            )}
            <span className="h-w">in</span>
            <Token
              name="folder"
              open={open}
              setOpen={setOpen}
              label={
                <>
                  <Glyph name="folder" />
                  {chosenFolder ? sub.name : 'Choose a folder'}
                  {chosenFolder && sub.rest && <span className="h-tok-sub">{sub.rest}</span>}
                </>
              }
            >
              <FolderPicker machine={machine} chosen={chosenFolder} now={now} onPick={pickFolder} onClose={() => setOpen(null)} />
            </Token>
            {app && modes.length > 0 && (
              <>
                <span className="h-w">·</span>
                <Token
                  name="mode"
                  open={open}
                  setOpen={setOpen}
                  label={
                    <>
                      <Glyph name="shield" />
                      {modes.find((c) => c.id === chosenMode)?.label ?? 'Default'}
                    </>
                  }
                >
                  <ModePicker app={app} modes={modes} chosen={chosenMode} onPick={pickMode} onClose={() => setOpen(null)} />
                </Token>
              </>
            )}
          </div>
          <span className="h-grow" />
          <span className="h-tools">
            <button
              type="button"
              className="h-tool"
              title="What you asked before (↑)"
              aria-label="What you asked before"
              aria-expanded={open === 'history'}
              onClick={() => setOpen(open === 'history' ? null : 'history')}
            >
              <Glyph name="history" size={16} />
            </button>
            <span className="h-grow" />
            <button type="button" className="h-go" disabled={!ready} onClick={() => void go()}>
              {busy ? 'Starting…' : 'Start'} <span className="h-kbd">⏎</span>
            </button>
          </span>
        </div>
        {open === 'history' && (
          <History
            onPick={(t) => {
              setText(t)
              setTouched(true)
              setOpen(null)
              field.current?.focus()
            }}
            onClose={() => {
              setOpen(null)
              field.current?.focus()
            }}
          />
        )}
      </div>
      <div className="h-hints" aria-hidden="true">
        <span>
          <span className="h-kbd">⏎</span> starts
        </span>
        <span>
          <span className="h-kbd">⇧</span>
          <span className="h-kbd">⏎</span> new line
        </span>
        <span>
          <span className="h-kbd">↑</span> what you asked before
        </span>
        <span>
          <span className="h-kbd">Tab</span> takes the example
        </span>
      </div>
    </div>
  )
}

/** One choice in the sentence, and the picker it opens under it. */
function Token({
  name,
  open,
  setOpen,
  label,
  tone,
  children,
}: {
  name: PickerName
  open: PickerName | null
  setOpen: (p: PickerName | null) => void
  label: ReactNode
  tone?: 'warn' | 'bad'
  children: ReactNode
}) {
  const on = open === name
  return (
    <span className="h-tok-wrap">
      <button
        type="button"
        className={`h-tok${tone ? ` h-tok--${tone}` : ''}`}
        aria-haspopup="listbox"
        aria-expanded={on}
        onClick={() => setOpen(on ? null : name)}
        onKeyDown={(e) => {
          if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !on) {
            e.preventDefault()
            setOpen(name)
          }
        }}
        data-picker={name}
      >
        {label}
        <span className="h-tok-chev">
          <Glyph name="chev" size={10} />
        </span>
      </button>
      {on && children}
    </span>
  )
}

/** An option in a picker. */
interface Option {
  id: string
  icon: ReactNode
  name: ReactNode
  /** What it is matched by, where typing filters. */
  words: string
  small?: ReactNode
  right?: ReactNode
  detail?: ReactNode
  disabled?: boolean
  fix?: ReactNode
  chosen?: boolean
  run?: () => void
}

/**
 * A list of options under a choice: the arrows move, Enter takes the one marked, Escape closes,
 * and letters typed narrow the list to what matches them. An option that cannot be taken keeps
 * its line of why, and its one fix.
 */
export function Picker({
  head,
  options,
  foot,
  onClose,
  wide = false,
  search,
  className = '',
}: {
  head: string
  options: Option[]
  foot?: ReactNode
  onClose: () => void
  wide?: boolean
  /** A field of its own above the list, which then takes the keys. */
  search?: ReactNode
  className?: string
}) {
  const list = useRef<HTMLDivElement>(null)
  const [typed, setTyped] = useState('')
  const shown = search ? options : options.filter((o) => !typed || o.words.toLowerCase().includes(typed.toLowerCase()))
  const takeable = shown.filter((o) => !o.disabled && o.run)
  const [at, setAt] = useState(() =>
    Math.max(
      0,
      takeable.findIndex((o) => o.chosen),
    ),
  )
  const marked = takeable[Math.min(at, takeable.length - 1)]
  useEffect(() => {
    if (!search) list.current?.focus()
  }, [search])
  const keys = (e: ReactKeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!takeable.length) return
      setAt((n) => (Math.min(n, takeable.length - 1) + (e.key === 'ArrowDown' ? 1 : takeable.length - 1)) % takeable.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      marked?.run?.()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
      list.current?.closest('.h-tok-wrap')?.querySelector<HTMLElement>('.h-tok')?.focus()
    } else if (!search && e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
      setTyped((t) => t + e.key)
      setAt(0)
    } else if (!search && e.key === 'Backspace') setTyped((t) => t.slice(0, -1))
  }
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys of the list it holds
    <div className={`h-pop${wide ? ' h-pop--wide' : ''} ${className}`} onKeyDown={keys}>
      {search}
      <div className="h-pop-head">
        <span className="h-eyebrow">{typed ? `${head} · “${typed}”` : head}</span>
      </div>
      <div className="h-pop-list" role="listbox" aria-label={head} tabIndex={-1} ref={list} aria-activedescendant={marked ? `opt-${marked.id}` : undefined}>
        {shown.map((o) =>
          o.id === '-' ? (
            <div key={`sep-${o.words}`} className="h-pop-sep" role="presentation">
              {o.name && <span className="h-eyebrow">{o.name}</span>}
            </div>
          ) : (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the list takes the keys for every option
            <div
              key={o.id}
              id={`opt-${o.id}`}
              role="option"
              tabIndex={-1}
              aria-selected={o.chosen === true}
              aria-disabled={o.disabled || !o.run ? true : undefined}
              className={`h-opt${o === marked ? ' is-marked' : ''}${o.chosen ? ' is-on' : ''}`}
              onClick={() => !o.disabled && o.run?.()}
              onMouseEnter={() => {
                const i = takeable.indexOf(o)
                if (i >= 0) setAt(i)
              }}
            >
              <span className="h-opt-icon">{o.icon}</span>
              <span className="h-opt-name">
                {o.name}
                {o.small && <small>{o.small}</small>}
              </span>
              <span className="h-opt-right">{o.chosen ? <Glyph name="check" size={12} /> : o.right}</span>
              {o.detail && <span className="h-opt-detail">{o.detail}</span>}
              {o.fix && <span className="h-opt-fix">{o.fix}</span>}
            </div>
          ),
        )}
        {shown.length === 0 && <div className="h-pop-empty">Nothing matches “{typed}”.</div>}
      </div>
      {foot && <div className="h-pop-foot">{foot}</div>}
    </div>
  )
}

const sep = (name: string): Option => ({ id: '-', icon: null, name, words: name })
const StateWord = ({ tone, word }: { tone: AppChoice['tone']; word: string }) => (
  <span className={`h-state h-state--${tone}`}>
    <span className="h-dot" data-s={tone === 'ok' ? 'ok' : tone === 'wait' ? 'needs' : tone === 'bad' ? 'failed' : 'off'} />
    {word}
  </span>
)

/** What is done about an app that cannot be started: connected or turned back on from here, or the rest under Machines. */
function AppFix({ machine, a }: { machine: MachineRow; a: AppChoice }) {
  const toggle = useMutation(api.machines.toggle)
  const turnOn = useMutation(api.machines.turnOn)
  const [state, setState] = useState<'idle' | 'busy' | 'done' | string>('idle')
  if (!a.fix) return null
  const run = () => {
    if (a.fix?.kind === 'machines') return navigate('/machines')
    setState('busy')
    const asked =
      a.fix?.kind === 'connect'
        ? toggle({ machineId: machine.id as Id<'machines'>, harness: a.harness, on: true })
        : turnOn({ machineId: machine.id as Id<'machines'>, harness: a.harness })
    asked.then(
      () => setState('done'),
      (err) => setState(refusal(err).message),
    )
  }
  if (state === 'done')
    return <span className="h-opt-said">{a.fix.kind === 'connect' ? `Connecting on ${machine.name}…` : `Asked ${machine.name} to turn it back on.`}</span>
  return (
    <>
      <button
        type="button"
        className="h-fix"
        disabled={state === 'busy'}
        onClick={(e) => {
          e.stopPropagation()
          run()
        }}
      >
        {a.fix.label}
      </button>
      {state !== 'idle' && state !== 'busy' && <span className="h-opt-said h-opt-said--bad">{state}</span>}
    </>
  )
}

function AppPicker({
  machine,
  apps,
  chosen,
  onPick,
  onClose,
}: {
  machine: MachineRow | null
  apps: AppChoice[]
  chosen: AppChoice | null
  onPick: (a: AppChoice) => void
  onClose: () => void
}) {
  if (!machine)
    return (
      <Picker
        head="Agent apps"
        options={[{ id: 'none', icon: null, name: 'No machine is connected to It yet', words: '', detail: 'Run it setup where It runs.' }]}
        onClose={onClose}
        wide
      />
    )
  const option = (a: AppChoice): Option => ({
    id: `app-${choiceId(a.harness, a.via)}`,
    icon: <AppMark harness={a.harness} via={a.via} size={18} />,
    name: a.name,
    words: a.name,
    small: a.version,
    right: <StateWord tone={a.tone} word={a.word} />,
    detail: !a.startable || a.tone === 'wait' ? a.detail : a.via ? a.detail : undefined,
    disabled: !a.startable,
    fix: a.fix ? <AppFix machine={machine} a={a} /> : undefined,
    chosen: chosen !== null && choiceId(chosen.harness, chosen.via) === choiceId(a.harness, a.via),
    run: a.startable ? () => onPick(a) : undefined,
  })
  const own = apps.filter((a) => !a.via)
  const t3 = apps.filter((a) => a.via)
  const options = [...own.map(option), ...(t3.length ? [sep('Held by a T3 Code thread'), ...t3.map(option)] : [])]
  if (!own.length && !t3.length)
    options.push({ id: 'none', icon: null, name: `No agent app was found on ${machine.name}`, words: '', detail: 'Install one there, then run it setup.' })
  return (
    <Picker
      head={`Agent apps on ${machine.name}`}
      options={options}
      onClose={onClose}
      wide
      foot={
        <>
          <span>
            <span className="h-kbd">↑</span>
            <span className="h-kbd">↓</span> choose
          </span>
          <span>
            <span className="h-kbd">⏎</span> use
          </span>
          <button type="button" className="h-pop-link" onClick={() => navigate('/machines')}>
            Machines has every app
          </button>
        </>
      }
    />
  )
}

function MachinePicker({
  machines,
  chosen,
  now,
  onPick,
  onClose,
}: {
  machines: MachineRow[]
  chosen: MachineRow | null
  now: number
  onPick: (m: MachineRow) => void
  onClose: () => void
}) {
  const options: Option[] = machines.map((m) => {
    const on = machineOnline(m, now)
    const startable = appChoices(m).filter((a) => a.startable)
    return {
      id: `machine-${m.id}`,
      icon: <Glyph name="machine" size={18} />,
      name: m.name,
      words: m.name,
      small: [m.system ? systemName(m.system) : null, m.runsIt ? 'It runs here' : null].filter(Boolean).join(' · ') || undefined,
      right: <StateWord tone={on ? 'ok' : 'off'} word={on ? 'Online' : m.off ? 'Off' : 'Offline'} />,
      detail: on
        ? startable.length
          ? [...startable.filter((a) => !a.via).map((a) => a.name), ...(startable.some((a) => a.via) ? ['T3 Code'] : [])].join(', ')
          : 'No agent app is connected there yet.'
        : `Seen ${shortAge(m.lastSeenAt, now)} ago. It takes a start once it is back.`,
      disabled: !on,
      chosen: chosen?.id === m.id,
      run: on ? () => onPick(m) : undefined,
    }
  })
  options.push(sep(''), { id: 'add', icon: <Glyph name="plus" size={18} />, name: 'Add a machine', words: 'add', run: () => navigate('/machines') })
  return <Picker head="Machines" options={options} onClose={onClose} />
}

/** A system as a person calls it. */
const systemName = (s: string): string => ({ darwin: 'macOS', win32: 'Windows', linux: 'Linux' })[s] ?? s

function FolderPicker({
  machine,
  chosen,
  now,
  onPick,
  onClose,
}: {
  machine: MachineRow | null
  chosen: string
  now: number
  onPick: (path: string) => void
  onClose: () => void
}) {
  const [typed, setTyped] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])
  const found = folderChoices(machine, typed)
  const options: Option[] = found.map((f) => ({
    id: `folder-${f.path}`,
    icon: <Glyph name="folder" size={18} />,
    name: f.name,
    words: f.path,
    right: <span className="h-opt-when">{whenAgo(f.at, now)}</span>,
    detail: <span className="h-mono-path">{f.path}</span>,
    chosen: f.path === chosen,
    run: () => onPick(f.path),
  }))
  const path = typed.trim()
  if (looksLikePath(path) && !found.some((f) => f.path === path))
    options.push(sep(''), {
      id: 'typed',
      icon: <Glyph name="plus" size={18} />,
      name: `Use the folder ${path}`,
      words: path,
      right: <span className="h-opt-when">It must be there already</span>,
      run: () => onPick(path),
    })
  if (!found.length && !looksLikePath(path))
    options.unshift({
      id: 'none',
      icon: null,
      name: typed ? 'No recent folder matches' : `No folder has been used on ${machine?.name ?? 'this machine'} yet`,
      words: '',
      detail: 'Type the folder’s whole path, starting with ~ or /.',
    })
  return (
    <Picker
      head={`Recent on ${machine?.name ?? 'this machine'}`}
      options={options}
      onClose={onClose}
      wide
      search={
        <label className="h-pop-search">
          <Glyph name="search" size={13} />
          <input
            ref={input}
            value={typed}
            placeholder="Find a folder, or type its path"
            aria-label="Find a folder, or type its path"
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Tab' && typed && !e.shiftKey) {
                e.preventDefault()
                setTyped(completePath(typed, machine?.folders ?? []))
              } else if (e.key === 'Enter' && looksLikePath(typed) && !found.some((f) => f.path === typed.trim())) {
                e.preventDefault()
                e.stopPropagation()
                onPick(typed.trim())
              }
            }}
          />
        </label>
      }
      foot={
        <>
          <span>
            <span className="h-kbd">Tab</span> complete the path
          </span>
          <span>
            <span className="h-kbd">⏎</span> use
          </span>
        </>
      }
    />
  )
}

function ModePicker({
  app,
  modes,
  chosen,
  onPick,
  onClose,
}: {
  app: AppChoice
  modes: ReturnType<typeof modeChoices>
  chosen: string | null
  onPick: (id: string) => void
  onClose: () => void
}) {
  const options: Option[] = modes.map((c) => ({
    id: `mode-${c.id}`,
    icon: <Glyph name="shield" size={18} />,
    name: (
      <>
        {c.label}
        {c.recommended && <span className="h-tag">works best with It</span>}
      </>
    ),
    words: c.label,
    small: c.mine ? 'your default' : undefined,
    detail: c.says,
    chosen: c.id === chosen,
    run: () => onPick(c.id),
  }))
  return (
    <Picker head={`What ${app.name} may do`} options={options} onClose={onClose} wide foot={<span>The default is chosen under Machines, for each app.</span>} />
  )
}

function History({ onPick, onClose }: { onPick: (t: string) => void; onClose: () => void }) {
  const asked = askedBefore()
  const options: Option[] = asked.map((t, i) => ({ id: `asked-${i}`, icon: <Glyph name="history" size={16} />, name: t, words: t, run: () => onPick(t) }))
  if (!options.length) options.push({ id: 'none', icon: null, name: 'Nothing was asked from this browser yet', words: '' })
  return (
    <Picker
      head="What you asked before"
      options={options}
      onClose={onClose}
      wide
      className="h-pop--above"
      foot={
        <>
          <span>
            <span className="h-kbd">↑</span>
            <span className="h-kbd">↓</span> older and newer
          </span>
          <span>
            <span className="h-kbd">⏎</span> put it in the box
          </span>
        </>
      }
    />
  )
}
