// What the person did in this tab that It has not answered yet, by what it was done to: a call that
// was answered or put away, or an agent that was told to stop. Until It has it, it is in this tab
// alone. It is kept here and not in the view it was done in, so that whatever shows that call or that
// agent next goes by it: the same view opened again, its card on Pages, the pill's count.
import { useSyncExternalStore } from 'react'

export interface OnWay<T> {
  get: (id: string) => T | undefined
  has: (id: string) => boolean
  set: (id: string, now: T) => void
  delete: (id: string) => void
  /** Everything there is of it, which is another one with each change. */
  all: () => ReadonlyMap<string, T>
  hear: (fn: () => void) => () => void
}
export function onWay<T>(): OnWay<T> {
  let kept: ReadonlyMap<string, T> = new Map()
  const hearers = new Set<() => void>()
  const change = (by: (next: Map<string, T>) => void) => {
    const next = new Map(kept)
    by(next)
    kept = next
    for (const fn of hearers) fn()
  }
  return {
    get: (id) => kept.get(id),
    has: (id) => kept.has(id),
    set: (id, now) => change((next) => next.set(id, now)),
    delete: (id) => change((next) => next.delete(id)),
    all: () => kept,
    hear: (fn) => {
      hearers.add(fn)
      return () => void hearers.delete(fn)
    },
  }
}
/** All of it, as a component sees it: drawn again as it changes. */
export const useOnWay = <T>(of: OnWay<T>): ReadonlyMap<string, T> => useSyncExternalStore(of.hear, of.all)

/** The agents that were told to stop here, by their workspace, or by the page and the run where one is stopped from the bar over a page. */
export const stopsGoing = onWay<true>()
