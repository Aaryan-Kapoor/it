// What a person asks of It from a list of machines, displays or paired browsers: what they chose is
// shown as chosen until It has answered, what It refused is said where it was asked, and a row that
// goes hands the keyboard on. What waited here for It while the same was changed elsewhere is let
// go of, and that is said.
import { TAKES } from '@it/protocol'
import { useConvex, useMutation } from 'convex/react'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { askTillAnswered, notDone, type Step } from './backend'
import { api, backendTakes, type Id, type Refusal, refusal, renaming } from './lib'
import { orWaits, say } from './notifications'
import { askedFrom, givesBackTo } from './overlay'
import { theirs } from './theirs'

/** What It refused, under what it was asked of, and brought into sight. */
function Refused({ said }: { said: string }) {
  const line = useRef<HTMLParagraphElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: another refusal in the same place is brought into sight as the first was
  useEffect(() => line.current?.scrollIntoView?.({ block: 'nearest' }), [said])
  return (
    <p ref={line} className="error row-error" role="alert">
      {said}
    </p>
  )
}

/** Something asked of It: `at` names the row it was asked in, where a list has several, and `asksPerson` is for what the browser asks the person about first. */
export type Act = (asked: Promise<unknown>, at?: string, asksPerson?: boolean) => Promise<void>
/** The same of a step that cannot be undone, asked for now or not at all (`askNow`), which is never said to wait. */
export type ActNow = (asked: Promise<unknown>, step: Step) => Promise<void>

/**
 * Says what went wrong with the last thing asked, until something else is asked: left there while
 * that is on its way, being refused again in the same words looked like a press that did nothing.
 * `refused` draws that where it is put, for what was asked under the same name, and nothing anywhere
 * else. `forget` takes it away, for what is given up, as a name is with the field it was typed in.
 */
export function useAct(): { act: Act; actNow: ActNow; refused: (at?: string) => ReactNode; forget: () => void } {
  const [error, setError] = useState<{ at: string; said: string } | null>(null)
  const forget = useCallback(() => setError(null), [])
  const heard = (asked: Promise<unknown>, at: string, why: (err: unknown) => string): Promise<void> => {
    forget()
    return asked.then(
      () => {},
      (err) => setError({ at, said: why(err) }),
    )
  }
  const act: Act = (asked, at = '', asksPerson = false) => heard(orWaits(asked, { asksPerson }), at, (err) => refusal(err).message)
  const actNow: ActNow = (asked, step) => heard(asked, '', (err) => notDone(err, step))
  return { act, actNow, refused: (at = '') => error?.at === at && <Refused said={error.said} />, forget }
}

/**
 * A choice as it is shown: the one just made, from when it is made until It has answered for it,
 * and otherwise how it stands. A choice drawn only from how it stands jumps back to the one before
 * for as long as that takes, which reads as a press that did nothing. `waiting` is whether It has
 * still to answer. Where one choice is made after another, the last is shown.
 */
export function useChosen<T>(stands: T): { shown: T; waiting: boolean; choose: (to: T, asked: Promise<unknown>) => void } {
  const [chosen, setChosen] = useState<{ to: T } | null>(null)
  const choose = (to: T, asked: Promise<unknown>) => {
    const mine = { to }
    setChosen(mine)
    const over = () => setChosen((was) => (was === mine ? null : was))
    asked.then(over, over)
  }
  return { shown: chosen ? chosen.to : stands, waiting: chosen !== null, choose }
}

/**
 * Something changed here that It let go of, since it was changed elsewhere after it was made here, is
 * said over the screen, wherever the person is by then, and is no refusal for the place it was
 * pressed in, which shows how it stands.
 */
export const orLetGo = <T,>(asked: Promise<T>, said: (r: Refusal) => string): Promise<T | null> =>
  asked.catch((err) => {
    const why = refusal(err)
    if (!why.meanwhile) throw err
    say(said(why), 'error')
    return null
  })

/** What is said of a switch let go of so: how it stands. */
export const switchedSaid = (what: string, on: boolean): string =>
  `${what} was turned ${on ? 'on' : 'off'} elsewhere meanwhile, and stays ${on ? 'on' : 'off'}.`

/** What was asked for here of each thing and It has not answered yet: how the thing stands, as far as this tab knows, once it has. */
const asking = new Map<string, Promise<unknown>>()
/**
 * Changes something from what it was to something else, and says what it is made over, where the
 * backend takes that, so that It lets go of it where another stands there by now. One asked for
 * while an earlier one waits is sent once that is answered, and made over what came of it: it is
 * the person's own, and the later of the two stands.
 */
function madeOver<T, R>(what: string, was: T, to: T, ask: (over: { over?: T }) => Promise<R>): Promise<R> {
  const before = asking.get(what) as Promise<T> | undefined
  const make = (over: T) => ask(backendTakes(TAKES.changeOver) ? { over } : {})
  const asked = before ? before.then(make) : make(was)
  const stands = asked.then(
    () => to,
    (err) => (refusal(err).meanwhile ? to : (before ?? was)),
  )
  asking.set(what, stands)
  void stands.then(() => asking.get(what) === stands && asking.delete(what))
  return asked
}

/** Gives a display or a machine another name, with the one it went by. */
export const giveName = (
  what: 'display' | 'machine',
  { id, name: was }: { id: string; name: string },
  name: string,
  rename: (over: { over?: string }) => Promise<unknown>,
): Promise<unknown> =>
  orLetGo(
    madeOver(id, was, name.trim(), (over) => renaming(rename(over), name, what)),
    () => `“${theirs(was)}” was named on another screen meanwhile, and keeps that name and not “${theirs(name.trim())}”.`,
  )

/**
 * Locks a display to a page, or to none, which unlocks it, from the page it is locked to, or none.
 * Answers for a lock whether what the display had open elsewhere was stopped, and nothing for an
 * unlock, or for either that was let go of.
 */
export function useLock(display: { id: string; name?: string } | null): (was: string | null, to: string | null) => Promise<{ revoked: boolean } | null> {
  const convex = useConvex()
  const unlock = useMutation(api.displays.unlock)
  return async (was, to) => {
    if (!display) return null
    const displayId = display.id as Id<'displays'>
    const it = display.name === undefined ? 'This display' : `“${theirs(display.name)}”`
    return orLetGo(
      madeOver(`lock ${display.id}`, was as Id<'artifacts'> | null, to as Id<'artifacts'> | null, (over) =>
        to ? askTillAnswered(convex, api.displays.lock, { displayId, artifactId: to as Id<'artifacts'>, ...over }) : unlock({ displayId, ...over }),
      ),
      ({ locked }) =>
        locked
          ? `${it} was locked to another page on another screen meanwhile, and stays locked to it.`
          : `${it} was unlocked on another screen meanwhile, and stays unlocked.`,
    )
  }
}

/**
 * For a row, or a button, that can go with the keyboard on it, as a display's row does once it is
 * forgotten, which left the keyboard on nothing: given as its `ref`, it hands the keyboard to what
 * comes into its place, or else to the one before it, as Pages does for a card, or else to the
 * first button there is beside it, or in the view it was in. The keyboard is the row's too while it is in a question asked
 * from it: the row can go before the question has closed. Where something else than a button beside
 * it is what a person goes on from, `to` says what.
 */
export const handsOn = (el: HTMLElement | null, to?: () => HTMLElement | null | undefined) => () => {
  const at = document.activeElement
  const inIt = el?.contains(at)
  if (!el || !(inIt || el.contains(askedFrom(at)))) return
  const give = (next: HTMLElement, how?: FocusOptions) => {
    if (!inIt) givesBackTo(at, next)
    next.focus(how)
  }
  const said = to?.()
  if (said) return give(said, { preventScroll: true })
  for (const beside of [el.nextElementSibling, el.previousElementSibling, el.closest('section'), el.closest('main')]) {
    const next = [...(beside instanceof HTMLButtonElement ? [beside] : (beside?.querySelectorAll('button') ?? []))].find((b) => !el.contains(b) && !b.disabled)
    if (next) return give(next)
  }
}
