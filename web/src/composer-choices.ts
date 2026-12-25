// The choices a start is made with, as the composer and Settings both hold them: the machine, the
// agent app on it and whether it runs as a T3 Code thread, its model and effort, how it asks, and
// the folder. Each is the one the person chose here, or else the one this browser remembers, or
// else where a start begins (`startingChoices`), and each choice made is remembered at once, so
// that the composer and Settings always say the same, in every tab of the browser. A choice that
// cannot be kept as it is asked for is kept in the nearest way that can be started, and says so
// once, with a way back: a model whose app is on another machine moves the run there, and a
// machine without the app starts another.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { appName } from './appmark'
import {
  type AppRow,
  type Asking,
  appRows,
  askingOf,
  askings,
  effortsOf,
  FAVOURITES_KEPT,
  favourites,
  type MachineChoice,
  type ModelRow,
  machineChoices,
  routeFor,
  routesOn,
  startableOn,
  toggleFavourite,
} from './composer-data'
import {
  type AppChoice,
  appChoices,
  CHOICES,
  choiceId,
  defaultMode,
  folderChoices,
  type MachineRow,
  machineOnline,
  modelShort,
  modelsOffered,
  type Remembered,
  remember,
  remembered,
  startingChoices,
} from './start-data'
import type { StartFill } from './startfill'
import { theirs } from './theirs'

/** What the person chose here that is not, or not yet, what the browser remembers: as a failed start's fill sets it. */
interface Over {
  machineId: string | null
  appId: string | null
  folder: string | null
  mode: string | null
  /** The model and the effort a fill brought for the app and the machine it named: '' is the app's own, and null what the browser remembers. */
  model: string | null
  effort: string | null
}
const NOTHING: Over = { machineId: null, appId: null, folder: null, mode: null, model: null, effort: null }

/** What a choice said of itself, once: what it led to, and the way back. */
export interface Notice {
  text: string
  undo: () => void
}

/** A control of the composer that is lit for a moment, because a choice made elsewhere changed it. */
export type Lit = 'machine' | 'model' | null

export interface Choices {
  machines: readonly MachineRow[]
  machine: MachineRow | null
  /** Whether the chosen machine is there to take a start now. */
  online: boolean
  app: AppChoice | null
  /** The app chosen last on this machine, where it cannot be started there now and another is started instead. */
  instead: AppChoice | null
  /** The model chosen last for this app, by its id, where the chosen machine does not offer it and the app's default is used. */
  modelGone: string | null
  /** The apps of the model menu's side list. */
  rows: AppRow[]
  /** The model chosen, or nothing for the app's own default. */
  model: { id: string; name: string } | null
  effort: string | null
  efforts: string[]
  asking: Asking | null
  askings: Asking[]
  folder: string
  folders: { path: string; name: string }[]
  machineRows: MachineChoice[]
  /** Whether the chosen app runs as a T3 Code thread, whether the machine offers that, and whether it offers nothing else. */
  t3: boolean
  t3Offered: boolean
  t3Only: boolean
  starred: string[]
  notice: Notice | null
  lit: Lit
  chooseModel(x: ModelRow): void
  chooseEffort(effort: string): void
  chooseAsking(id: string): void
  chooseMachine(id: string): void
  chooseT3(on: boolean): void
  chooseFolder(path: string): void
  star(x: ModelRow): void
  fill(f: StartFill): void
  /** Goes back from what a fill brought to what this browser remembers. */
  unfill(): void
  quiet(): void
}

/** How long a control stays lit, and how long what a choice said of itself stays. */
const LIT_MS = 1300
const NOTICE_MS = 9000

/** `follows` is for Settings, which shows what is remembered and starts nothing: a choice made in another tab is then the one here, whatever was chosen here before it. */
export function useChoices(machines: readonly MachineRow[], now: number, { follows = false }: { follows?: boolean } = {}): Choices {
  const [kept, setKept] = useState<Remembered>(remembered)
  const [over, setOver] = useState<Over>(NOTHING)
  const [starred, setStarred] = useState<string[]>(favourites)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [lit, setLit] = useState<Lit>(null)
  const timers = useRef<{ lit?: ReturnType<typeof setTimeout>; notice?: ReturnType<typeof setTimeout> }>({})
  useEffect(
    () => () => {
      clearTimeout(timers.current.lit)
      clearTimeout(timers.current.notice)
    },
    [],
  )
  // Another tab of this browser made a choice, or starred a model: what was not chosen here follows it. What was chosen in an open composer is for the start being written there, and stays
  useEffect(() => {
    const stored = (e: StorageEvent) => {
      if (e.key !== null && e.key !== CHOICES && e.key !== FAVOURITES_KEPT) return
      setKept(remembered())
      setStarred(favourites())
      if (follows && e.key !== FAVOURITES_KEPT) setOver(NOTHING)
    }
    window.addEventListener('storage', stored)
    return () => window.removeEventListener('storage', stored)
  }, [follows])

  // What the person chose here, or else where a start begins
  const begins = useMemo(() => startingChoices(machines, kept, now), [machines, kept, now])
  const machine = machines.find((m) => m.id === over.machineId) ?? begins.machine
  const apps = useMemo(() => (machine ? appChoices(machine) : []), [machine])
  const app =
    apps.find((a) => a.startable && choiceId(a.harness, a.via) === over.appId) ??
    (machine === begins.machine ? begins.app : apps.find((a) => a.startable)) ??
    null
  const cid = app ? choiceId(app.harness, app.via) : ''
  const keptApp = machine ? kept.app?.[machine.id] : undefined
  const instead = (app && keptApp !== cid && apps.find((a) => !a.startable && choiceId(a.harness, a.via) === keptApp)) || null
  const folder = over.folder ?? (machine ? (kept.folder?.[machine.id] ?? machine.folders?.[0]?.path ?? '') : '')
  const offered = app ? modelsOffered(machine, app.harness, app.via) : null
  // What a fill brought of these two is for the one app on the one machine that it was chosen for
  const brought = over.machineId === machine?.id && over.appId === cid
  const wantedModel = (brought ? over.model : null) ?? kept.model?.[cid]
  const chosenModel = offered?.models.find((x) => x.id === wantedModel) ?? null
  const modelGone = (offered && !chosenModel && wantedModel) || null
  const efforts = effortsOf(machine, app, chosenModel?.id ?? null)
  const effort = efforts.find((x) => x === ((brought ? over.effort : null) ?? kept.effort?.[cid])) ?? null
  const modes = app ? askings(app.harness, app.via) : []
  const keptMode = app ? kept.mode?.[app.harness] : undefined
  const fallback = app ? defaultMode(app.harness, machine) : null
  const modeId = !app
    ? null
    : over.mode && modes.some((c) => c.id === over.mode)
      ? over.mode
      : keptMode && modes.some((c) => c.id === keptMode)
        ? keptMode
        : modes.some((c) => c.id === fallback)
          ? fallback
          : (modes[0]?.id ?? null)
  const routes = routesOn(machine, app?.harness ?? '')

  const light = useCallback((what: Lit) => {
    setLit(null)
    clearTimeout(timers.current.lit)
    // Lit afresh each time, so that a second change shows again
    requestAnimationFrame(() => setLit(what))
    timers.current.lit = setTimeout(() => setLit(null), LIT_MS)
  }, [])
  const quiet = useCallback(() => {
    clearTimeout(timers.current.notice)
    setNotice(null)
  }, [])
  const change = useCallback(
    (to: Partial<Over>, keep: (r: Remembered) => Remembered) => {
      quiet()
      setOver((was) => ({ ...was, ...to }))
      remember(keep)
      setKept(remembered())
    },
    [quiet],
  )
  /** Says what a choice led to, with the way back to how things stood before it. */
  const say = (text: string, was: { over: Over; kept: Remembered }) => {
    clearTimeout(timers.current.notice)
    setNotice({
      text,
      undo: () => {
        quiet()
        setOver(was.over)
        remember(() => was.kept)
        setKept(remembered())
      },
    })
    timers.current.notice = setTimeout(() => setNotice(null), NOTICE_MS)
  }

  const chooseModel = (x: ModelRow) => {
    const was = { over, kept: remembered() }
    // On the machine that is chosen where the app can be started there, and else on one that has it
    const to = startableOn(machine, x.harness)
      ? machine
      : (machines.find((m) => m.id !== machine?.id && machineOnline(m, now) && startableOn(m, x.harness)) ?? null)
    const route = routeFor(to, x.harness, app?.via === 't3')
    if (!to || !route) return
    const id = choiceId(route.harness, route.via)
    const moved = to.id !== machine?.id
    change(
      { machineId: to.id, appId: id, mode: null, model: null, ...(moved ? { folder: null } : {}), ...(moved || id !== cid ? { effort: null } : {}) },
      (r) => ({
        ...r,
        machine: to.id,
        app: { ...r.app, [to.id]: id },
        model: { ...r.model, [id]: x.id },
      }),
    )
    if (moved) {
      say(`Moved to ${theirs(to.name)}`, was)
      light('machine')
    }
  }
  const chooseEffort = (e: string) => {
    if (!app) return
    // Pressed again, the effort that is chosen goes back to the app's own
    change({ effort: null }, (r) => ({ ...r, effort: { ...r.effort, [cid]: effort === e ? '' : e } }))
  }
  const chooseAsking = (id: string) => {
    if (!app) return
    change({ mode: id }, (r) => ({ ...r, mode: { ...r.mode, [app.harness]: id } }))
  }
  const chooseMachine = (id: string) => {
    const to = machines.find((m) => m.id === id)
    if (!to || to.id === machine?.id) return
    const was = { over, kept: remembered() }
    // The machine decides the rest: its own folders, and the same app where it can start there, or one that can
    const same = app ? routeFor(to, app.harness, app.via === 't3') : null
    const next =
      same ?? appChoices(to).find((a) => a.startable && choiceId(a.harness, a.via) === kept.app?.[to.id]) ?? appChoices(to).find((a) => a.startable) ?? null
    change({ machineId: to.id, appId: next ? choiceId(next.harness, next.via) : null, folder: null, mode: null, model: null, effort: null }, (r) => ({
      ...r,
      machine: to.id,
      ...(next ? { app: { ...r.app, [to.id]: choiceId(next.harness, next.via) } } : {}),
    }))
    if (app && !same && next) {
      say(`No ${appName(app.harness)} on ${theirs(to.name)}`, was)
      light('model')
    }
  }
  const chooseT3 = (on: boolean) => {
    if (!machine || !app) return
    const route = on ? routes.t3 : routes.own
    if (!route) return
    const id = choiceId(route.harness, route.via)
    change({ appId: id, mode: null, model: null, effort: null }, (r) => ({ ...r, app: { ...r.app, [machine.id]: id } }))
    light('machine')
  }
  const chooseFolder = (path: string) => {
    if (!machine) return
    change({ folder: path }, (r) => ({ ...r, folder: { ...r.folder, [machine.id]: path } }))
  }
  /** Whether something was filled in here, and is not let go of yet. */
  const filled = useRef(false)
  const fill = (f: StartFill) => {
    quiet()
    filled.current = true
    setOver({
      machineId: machines.find((m) => m.id === f.machineId)?.id ?? null,
      appId: f.harness ? choiceId(f.harness, f.via ?? null) : null,
      folder: f.folder ?? null,
      mode: f.mode ?? null,
      model: f.model === undefined ? null : (f.model ?? ''),
      effort: f.effort === undefined ? null : (f.effort ?? ''),
    })
  }
  const unfill = () => {
    if (!filled.current) return
    filled.current = false
    quiet()
    // What the person chose meanwhile is remembered, and what was only brought is not
    setOver(NOTHING)
  }

  return {
    machines,
    machine,
    online: machine ? machineOnline(machine, now) : false,
    app,
    instead,
    modelGone,
    rows: appRows(machines, machine, now),
    model: chosenModel ? { id: chosenModel.id, name: modelShort(chosenModel.label) } : null,
    effort,
    efforts,
    asking: app ? askingOf(app.harness, modeId, app.via) : null,
    askings: modes,
    folder,
    folders: folderChoices(machine, '').map((f) => ({ path: f.path, name: f.name })),
    machineRows: machineChoices(machines, app?.harness ?? null, now),
    t3: app?.via === 't3',
    t3Offered: Boolean(routes.t3),
    t3Only: Boolean(routes.t3) && !routes.own,
    starred,
    notice,
    lit,
    chooseModel,
    chooseEffort,
    chooseAsking,
    chooseMachine,
    chooseT3,
    chooseFolder,
    star: (x) => setStarred(toggleFavourite(x)),
    fill,
    unfill,
    quiet,
  }
}
