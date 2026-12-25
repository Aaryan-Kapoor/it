// What a person asks of It from a list of machines, displays or paired browsers: what they chose is
// shown as chosen until It has answered, what It refused is said where it was asked, and a row that
// goes hands the keyboard on.
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { notDone, type Step } from './backend'
import { refusal } from './lib'
import { orWaits } from './notifications'
import { askedFrom, givesBackTo } from './overlay'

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
