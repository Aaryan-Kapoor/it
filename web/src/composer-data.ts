// What the composer offers, worked out from what the backend gave and apart from how anything is
// drawn: how each app's modes are named, which agent apps can be started and where, the models of
// each and the ones the person keeps as favourites, the machines and what is true of each, the
// screens a start can be shown on, and what this browser remembers beside the choices themselves.
// It leans on what `start-data.ts` already works out: which app can be started
// on which machine, and why not.
import { MODEL_CHOOSERS, modelNamed, startModes } from '@it/protocol'
import { appChoiceName, appName } from './appmark'
import {
  type AppChoice,
  appChoices,
  awake,
  effortsFor,
  type MachineRow,
  machineOnline,
  modelShort,
  modelsOffered,
  type ScreenRow,
  shortPath,
} from './start-data'
import { keptInTab, tabChanged } from './tab'
import { theirs } from './theirs'

// ---------- how it asks ----------

/** One way an agent may be started to ask, by the name the composer gives it. */
export interface Asking {
  id: string
  name: string
  /** Whether it runs anything without asking, which is said in red. */
  never: boolean
}

/**
 * The three names the composer has for a mode, for each app's mode that is that thing: one that
 * asks before it edits or runs anything, one that edits on its own and asks before it runs a
 * command, and one that never asks. A mode that is none of the three keeps the app's own name.
 */
const ASKS: Record<string, Record<string, string>> = {
  'claude-code': { default: 'Asks first', acceptEdits: 'Asks to run', bypassPermissions: 'Never asks' },
  codex: { 'read-only': 'Asks first', ask: 'Asks to run', 'full-access': 'Never asks' },
}

/** The mode of each app that T3 Code has nothing as narrow as, so that a thread is never launched in it. */
const NOT_IN_T3: Record<string, readonly string[]> = { codex: ['read-only'] }

/**
 * The modes a start of this app may be made in, from the one that asks most to the one that never
 * asks. They are the app's own modes (`startModes`), and none is a mode that only plans.
 */
export function askings(harness: string, via: string | null = null): Asking[] {
  const out = [...startModes(harness)]
    .reverse()
    .filter((c) => !(via === 't3' && NOT_IN_T3[harness]?.includes(c.id)))
    .map((c) => ({ id: c.id, name: ASKS[harness]?.[c.id] ?? c.label, never: ASKS[harness]?.[c.id] === 'Never asks' }))
  // The one that asks first leads, before a mode of the app's own that allows as little
  const first = out.findIndex((a) => a.name === 'Asks first')
  if (first > 0) out.unshift(...out.splice(first, 1))
  return out
}

/** A mode by the composer's name for it, or nothing where the app has no such mode. */
export const askingOf = (harness: string, id: string | null, via: string | null = null): Asking | null => askings(harness, via).find((a) => a.id === id) ?? null

// ---------- which app, where ----------

/** The ways one app can be started on one machine now: by its own command, and as a T3 Code thread. */
export function routesOn(m: MachineRow | null, harness: string): { own: AppChoice | null; t3: AppChoice | null } {
  const all = m ? appChoices(m).filter((a) => a.harness === harness) : []
  return { own: all.find((a) => a.via === null && a.startable) ?? null, t3: all.find((a) => a.via === 't3' && a.startable) ?? null }
}

/** Whether an app can be started on a machine at all. */
export const startableOn = (m: MachineRow | null, harness: string): boolean => {
  const r = routesOn(m, harness)
  return Boolean(r.own || r.t3)
}

/**
 * The way an app is started on a machine: as a T3 Code thread where that was wanted and the
 * machine can, by the app's own command where it can, and else as a thread where only that is there.
 */
export function routeFor(m: MachineRow | null, harness: string, wantT3: boolean): AppChoice | null {
  const r = routesOn(m, harness)
  return (wantT3 ? r.t3 : null) ?? r.own ?? r.t3
}

/** The few words a choice that cannot be started says at its row's edge. */
export function appState(a: AppChoice): string {
  if (a.word === 'Version too old') return 'too old'
  if (a.word === 'Needs your approval') return 'needs approval'
  // Found there and not switched on for It, which Machines calls Off
  if (a.word === 'Found, not connected') return 'off'
  if (a.word === 'Connecting…') return 'connecting'
  if (a.word === 'Update It there') return 'update It'
  if (a.word === 'Not started from It') return 'not from It'
  return a.word.charAt(0).toLowerCase() + a.word.slice(1)
}

/** One agent app in the model menu's side list. */
export interface AppRow {
  harness: string
  name: string
  /** Whether it can be started on the machine that is chosen. */
  here: boolean
  /** The machine it would be started on, where that is not the chosen one. */
  elsewhere: MachineRow | null
  /** Why it cannot be started, where it cannot: a state for its row's edge. */
  state: string | null
}

/**
 * The agent apps of the side list: those of the chosen machine first, as it lists them, each that
 * cannot be started there with its state, and then those that only another machine, which is on,
 * can start. An app that the chosen machine cannot start and another can is that other machine's.
 */
export function appRows(machines: readonly MachineRow[], machine: MachineRow | null, now: number): AppRow[] {
  const others = machines.filter((m) => m.id !== machine?.id && machineOnline(m, now))
  const elsewhere = (harness: string) => others.find((m) => startableOn(m, harness)) ?? null
  const rows: AppRow[] = []
  const seen = new Set<string>()
  for (const a of machine ? appChoices(machine) : []) {
    if (seen.has(a.harness)) continue
    seen.add(a.harness)
    const here = startableOn(machine, a.harness)
    const other = here ? null : elsewhere(a.harness)
    rows.push({ harness: a.harness, name: appName(a.harness), here, elsewhere: other, state: here || other ? null : appState(a) })
  }
  for (const m of others)
    for (const a of appChoices(m)) {
      if (seen.has(a.harness) || !a.startable) continue
      seen.add(a.harness)
      rows.push({ harness: a.harness, name: appName(a.harness), here: false, elsewhere: m, state: null })
    }
  return rows
}

/** What the composer says where the app chosen last on a machine cannot be started there now, and another is started instead. */
export function startsInstead(kept: AppChoice, app: AppChoice, machine: string): string {
  const why = kept.word === 'Found, not connected' ? 'is off for It' : kept.word === 'Turned off' ? 'has It’s add-on turned off' : 'cannot be started'
  return `${appChoiceName(kept.harness, kept.via)} ${why} on ${theirs(machine)}, so ${appChoiceName(app.harness, app.via)} starts instead.`
}

/** The same where the machine a start is written for is not one of the person's any more, and it goes to another. */
export const machineInstead = (gone: string, machine: string): string =>
  `${theirs(gone)} is not one of your machines any more, so this starts on ${theirs(machine)} instead.`

/** The same of a model chosen last for an app, on this machine or another, that this one does not offer: by its own name, since what it was called is said only where it is offered. */
export const defaultInstead = (model: string, harness: string, machine: string): string =>
  `${model} is not offered on ${theirs(machine)}, so ${defaultName(harness)} is used instead.`
/** The same where it is not known whether it is offered, since the app has never said which it has. */
export const defaultUnsaid = (model: string, harness: string, machine: string): string =>
  `Which models ${appName(harness)} has on ${theirs(machine)} is not known now, so ${defaultName(harness)} is used instead of ${model}.`

/** And of a screen chosen for a start that cannot show a page now: its name, where it is still one of the person's, and why. */
export const shownHereInstead = (screen: ScreenChoice | undefined): string =>
  `${screen ? `${theirs(screen.name)} is ${screen.state === 'locked' ? 'locked to another page' : 'not paired now'}` : 'The screen you chose is not one of yours any more'}, so this is shown on this screen instead.`

// ---------- the models ----------

/** One model in the menu: the app's own default, which has no id, or one the machine offers. */
export interface ModelRow {
  harness: string
  /** The model as the app's own command takes it, or nothing for the app's default. */
  id: string
  name: string
  /** The app's name for the very model, where `id` is a shorter one that stands for it. */
  full?: string
  /** Whom it is reached through, where the app has models of several. */
  from?: string
}

/** The name of an app's own default, which is whatever the app is set to use on its machine. */
export const defaultName = (harness: string): string => `${appName(harness)}’s default`

/**
 * The models of one app, as the machine it would be started on offers them for the way it would
 * be started there: its default first, and then each model by its short name.
 */
export function modelRows(row: AppRow, machine: MachineRow | null, wantT3: boolean): ModelRow[] {
  const { offered } = offeredBy(row, machine, wantT3)
  return [
    { harness: row.harness, id: '', name: defaultName(row.harness) },
    ...(offered?.models ?? []).map((x) => ({
      harness: row.harness,
      id: x.id,
      name: modelShort(x.label, row.harness),
      ...(x.full ? { full: x.full } : {}),
      ...(x.from ? { from: x.from } : {}),
    })),
  ]
}
/** The machine an app of the side list would be started on, the way it would be, and what that offers. */
function offeredBy(row: AppRow, machine: MachineRow | null, wantT3: boolean) {
  const m = row.here ? machine : row.elsewhere
  const route = routeFor(m, row.harness, wantT3)
  return { m, via: route?.via ?? null, offered: route ? modelsOffered(m, row.harness, route.via) : null }
}
/** Whether an app of the side list would be started as a thread of T3 Code, whose models are then the ones listed. */
export const inT3 = (row: AppRow, machine: MachineRow | null, wantT3: boolean): boolean =>
  (row.here || row.elsewhere !== null) && offeredBy(row, machine, wantT3).via === 't3'

/**
 * What the menu says under an app's models, where they are not all that the app says it has now:
 * that it did not answer, or has none, or names them to nobody outside a conversation. Nothing
 * where they are. A model is never made up in their place.
 */
export function modelsSaid(row: AppRow, machine: MachineRow | null, wantT3: boolean, waiting = false): string | null {
  const { m, via, offered } = offeredBy(row, machine, wantT3)
  if (!m) return null
  const itself = appName(row.harness)
  const app = via === 't3' ? 'T3 Code' : itself
  if (!(MODEL_CHOOSERS as readonly string[]).includes(row.harness))
    return `${app} names its models only inside a conversation, so they cannot be listed here. It starts with the one set in ${app}.`
  // That the machine has not said it is known only once all that the machines say is here
  if (!offered && waiting) return `${app}’s models are still on their way.`
  if (!offered) return `${theirs(m.name)} has not said which models ${app} has. Where the It there is older than this one, update it.`
  const { models, why, more } = offered
  if (why === 'none')
    return via === 't3'
      ? `T3 Code offers no model for ${itself} on ${theirs(m.name)}.`
      : `${app} lists no models on ${theirs(m.name)}. Once it has one there, it is listed here.`
  if (why && models.length)
    return why === 'late'
      ? `${app} did not answer in time when it was last asked. These are the models it named before.`
      : `${app} could not say which models it has when it was last asked. These are the ones it named before.`
  if (why) return `${app} ${why === 'late' ? 'did not answer in time when it was asked' : 'could not say'} which models it has. It is asked again by itself.`
  if (!more) return null
  return models.length
    ? `${app} has ${more.toLocaleString('en')} more, which are not listed here.`
    : `The names of ${app}’s models are ones that a start cannot give it, so they are not listed here.`
}

/** The models that match what is typed, across every app that can be started, by the model's name or its app's. */
export function modelsFound(rows: readonly AppRow[], machine: MachineRow | null, wantT3: boolean, typed: string): ModelRow[] {
  const q = typed.trim().toLowerCase()
  return rows
    .filter((r) => r.here || r.elsewhere)
    .flatMap((r) => modelRows(r, machine, wantT3).filter((x) => [x.name, x.id, x.from ?? '', r.name].some((said) => said.toLowerCase().includes(q))))
}

/** The efforts a model offers, where it offers any. */
export function effortsOf(m: MachineRow | null, app: AppChoice | null, model: string | null): string[] {
  if (!app) return []
  const offered = modelsOffered(m, app.harness, app.via)
  return effortsFor(offered, offered?.models.find((x) => x.id === model) ?? null, app.harness)
}

// ---------- the favourites ----------

/** Where this browser keeps the models the person starred, each as its app and the model. */
export const FAVOURITES_KEPT = 'it.start.favourites'
const favKey = (harness: string, id: string): string => `${harness}:${id}`

/** The models starred in this browser, in the order they were starred. */
export function favourites(store: Pick<Storage, 'getItem'> | null = safeStore()): string[] {
  try {
    const kept = JSON.parse(store?.getItem(FAVOURITES_KEPT) ?? '[]') as unknown
    return Array.isArray(kept) ? kept.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}
/**
 * The model a favourite stands for among those that can be started now: the one of its id, or the
 * one that has another name now, or where the app is started the other way (`modelNamed`).
 */
function starredRow(key: string, among: readonly ModelRow[]): ModelRow | null {
  const exact = among.find((x) => favKey(x.harness, x.id) === key)
  if (exact) return exact
  const at = key.indexOf(':')
  const [harness, name] = [key.slice(0, at), key.slice(at + 1)]
  const theirs = among.filter((x) => x.harness === harness && x.id)
  const named = modelNamed({ models: theirs.map((x) => ({ id: x.id, label: x.name, ...(x.full ? { full: x.full } : {}) })) }, name)
  return (named && theirs.find((x) => x.id === named.id)) ?? null
}
const same = (a: ModelRow | null, b: ModelRow): boolean => a?.harness === b.harness && a.id === b.id
/** Stars a model, or takes its star away, under whichever name it was starred, and answers the favourites as they are then. */
export function toggleFavourite(x: ModelRow, among: readonly ModelRow[], store: Pick<Storage, 'getItem' | 'setItem'> | null = safeStore()): string[] {
  const all = favourites(store)
  const others = all.filter((key) => !same(starredRow(key, among), x) && key !== favKey(x.harness, x.id))
  const next = others.length < all.length ? others : [...all, favKey(x.harness, x.id)]
  try {
    store?.setItem(FAVOURITES_KEPT, JSON.stringify(next))
  } catch {
    // A browser that keeps nothing has no favourites after a reload
  }
  return next
}
/** The starred models that can be started now, in the order they were starred. */
export function favouriteRows(all: readonly string[], rows: readonly AppRow[], machine: MachineRow | null, wantT3: boolean): ModelRow[] {
  const offered = everyRow(rows, machine, wantT3)
  return [...new Set(all.map((key) => starredRow(key, offered)))].filter((x) => x !== null)
}
/** Every model of every app that can be started, with each app's default. */
export const everyRow = (rows: readonly AppRow[], machine: MachineRow | null, wantT3: boolean): ModelRow[] =>
  rows.filter((r) => r.here || r.elsewhere).flatMap((r) => modelRows(r, machine, wantT3))

// ---------- the machines ----------

/** One machine in its menu. */
export interface MachineChoice {
  id: string
  name: string
  /** Whether a start can be made on it. */
  usable: boolean
  /** What is true of it that the person should know before choosing it: a state for its row's edge. */
  state: string | null
}

/** A machine's state where no start can be made on it now. One stopped there and one not heard from are both off, as Machines and a refused start say. */
export function machineState(m: MachineRow, now: number): string | null {
  if (machineOnline(m, now)) return null
  return !m.off && m.paused ? 'paused' : 'off'
}

/**
 * The machines, each with what is true of it: one that is not there to take a start, one whose It
 * is too old to start the apps connected there, one with no agent app to start, and one that
 * lacks the chosen app, which can be chosen all the same and starts another app.
 */
export function machineChoices(machines: readonly MachineRow[], harness: string | null, now: number): MachineChoice[] {
  return machines.map((m) => {
    const down = machineState(m, now)
    const apps = appChoices(m)
    const any = apps.some((a) => a.startable)
    // An app connected there that only an older It keeps from starting is not a missing app
    const none = apps.some((a) => a.word === 'Update It there') ? 'update It there' : 'no agent app'
    return {
      id: m.id,
      name: m.name,
      usable: !down && any,
      state: down ?? (!any ? none : harness && !startableOn(m, harness) ? `no ${appName(harness)}` : null),
    }
  })
}

/** Whether any of the machines has an agent app that can be started, whichever is chosen. */
export const anyStarts = (machines: readonly MachineRow[]): boolean => machines.some((m) => appChoices(m).some((a) => a.startable))

/**
 * Why a start cannot be made on the chosen machine, said in the menu that Start opens to put it
 * right: the machine's where it is not there to take a start, and else the model's where no agent
 * app can be started on it. Nothing where it can.
 */
export function startBlocked(machine: MachineRow | null, app: AppChoice | null, now: number): { menu: 'machine' | 'model'; text: string } | null {
  if (!machine) return { menu: 'machine', text: 'Choose the machine the agent works on.' }
  const name = theirs(machine.name)
  const down = machineState(machine, now)
  if (down === 'paused') return { menu: 'machine', text: `${name} hands nothing to an agent for now. Update It there, or choose another machine.` }
  if (down) return { menu: 'machine', text: `${name} is off. Start It there, or choose another machine.` }
  if (app) return null
  if (appChoices(machine).some((a) => a.word === 'Update It there'))
    return { menu: 'model', text: `It on ${name} is too old to start its agent apps. Update It there, or choose an app on another machine.` }
  return { menu: 'model', text: `No agent app can be started on ${name}. Choose one on another machine.` }
}

// ---------- the folders ----------

/** A folder as the thin row says it on a phone: its last part after a mark that more came before it. */
export function folderShort(path: string): string {
  const { name, rest } = shortPath(path)
  return rest ? `…/${name}` : name
}

// ---------- the screens ----------

/** One screen a start can be shown on. `id` is nothing for the screen the composer is on. */
export interface ScreenChoice {
  id: string | null
  name: string
  usable: boolean
  state: string | null
}

/** The screen the composer is on, and the person's other screens by name, each that cannot be shown on with why, and one that shows it only once it wakes with that. */
export function screenChoices(screens: readonly ScreenRow[], now: number): ScreenChoice[] {
  return [
    { id: null, name: 'this screen', usable: true, state: null },
    ...screens
      .filter((s) => !s.here)
      .map((s) => {
        const barred = s.lockedTo ? 'locked' : s.paired ? null : 'not paired'
        return { id: s.id, name: s.name, usable: barred === null, state: barred ?? (awake(s, now) ? null : 'asleep') }
      }),
  ]
}

// ---------- what this browser remembers beside the choices ----------

/** Where this browser keeps whether the person stays on Pages when something starts: absent or `on` is staying. */
export const STAY_KEPT = 'it.start.stay'
export const stayKept = (store: Pick<Storage, 'getItem'> | null = safeStore()): boolean => {
  try {
    return store?.getItem(STAY_KEPT) !== 'off'
  } catch {
    return true
  }
}
export function keepStay(stay: boolean, store: Pick<Storage, 'setItem'> | null = safeStore()): void {
  try {
    store?.setItem(STAY_KEPT, stay ? 'on' : 'off')
  } catch {
    // A browser that keeps nothing stays on Pages
  }
}

/** The pages started in this tab on which the person stayed on Pages, each by its workspace's id. */
const stayed = new Set<string>()
/** Notes that the person started this page and stayed on Pages. */
export const noteStayed = (key: string): void => {
  stayed.add(key)
  tabChanged()
}
// As long as the tab is open, and so through a reload of it
keptInTab('stayed', {
  now: () => [...stayed].slice(-100),
  drop: () => stayed.clear(),
  take: (was) => {
    if (Array.isArray(was)) for (const key of was) if (typeof key === 'string') stayed.add(key)
  },
})
/**
 * Whether the person stayed on Pages when they started this page here. Its agent bringing its page
 * up is then no reason to take them from where they are: its card shows the page.
 */
export const stayedOn = (key: string): boolean => stayed.has(key)

function safeStore(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}
