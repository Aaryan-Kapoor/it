// The composer opened filled in: what was asked, and the choices it was asked with, ready
// to change and never sent by itself. A failed start's "Change the folder" and "Start it with …
// instead" open it so. What it is filled in with goes with the address, in the browser's history,
// so that it is there whichever view asked for it, and the composer takes it once.
import { navigate } from './lib'

/** What the composer is opened filled in with. */
export interface StartFill {
  prompt: string
  machineId?: string
  harness?: string
  via?: string | null
  folder?: string
  mode?: string | null
  /** The model and the effort for that app on that machine, or nothing for the app's own. Left out, they are the ones this browser remembers. */
  model?: string | null
  effort?: string | null
  /** The screen it is to be shown on, or nothing for the one the composer is on. Left out, the one chosen here stays. */
  showOn?: string | null
  /** The choice to open at once, ready to change. */
  pick?: 'app' | 'machine' | 'folder' | 'mode'
  /** Why it is filled in, said in the composer, such as files of the first try that go only if attached again. */
  note?: string
}

const KEY = 'itStart'
const hearers = new Set<() => void>()
/** Files that go into the composer with what it is filled in with. They are held in this tab, since the browser's history keeps no file. */
let handed: File[] = []

/** Whether a value read back from the browser's history is a fill the composer can take. */
export function isStartFill(x: unknown): x is StartFill {
  if (!x || typeof x !== 'object') return false
  const f = x as Record<string, unknown>
  const optional = (k: string, t: string) => f[k] === undefined || f[k] === null || typeof f[k] === t
  return (
    typeof f.prompt === 'string' &&
    ['machineId', 'harness', 'via', 'folder', 'mode', 'model', 'effort', 'showOn', 'note'].every((k) => optional(k, 'string')) &&
    (f.pick === undefined || ['app', 'machine', 'folder', 'mode'].includes(f.pick as string))
  )
}

/** Opens the composer filled in, with files where there are any. On Pages the pill is told at once; from elsewhere the site goes to Pages first. */
export function fillComposer(fill: StartFill, files: File[] = []): void {
  handed = files
  if (location.pathname === '/') {
    history.replaceState({ ...(history.state ?? {}), [KEY]: fill }, '')
    for (const fn of hearers) fn()
    return
  }
  navigate('/', false, { [KEY]: fill })
}

/** What the composer is to be filled in with, taken once: it is gone from the history as it is taken, so that going back and forth does not fill it again. */
export function takeStartFill(): StartFill | null {
  const kept = (history.state as Record<string, unknown> | null)?.[KEY]
  if (kept === undefined) return null
  const { [KEY]: _, ...rest } = history.state as Record<string, unknown>
  history.replaceState(Object.keys(rest).length ? rest : null, '')
  return isStartFill(kept) ? kept : null
}

/** The files that go into the composer with what it was filled in with, taken once. */
export function takeStartFiles(): File[] {
  const f = handed
  handed = []
  return f
}

/** Lets the composer hear that it is to be filled in while it is drawn. */
export function onStartFill(fn: () => void): () => void {
  hearers.add(fn)
  return () => hearers.delete(fn)
}
