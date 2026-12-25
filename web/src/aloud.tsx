// What the site says aloud to whoever cannot see it change. Each thing is said once, by one region.
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { theirs } from './theirs'

/**
 * Words that are read aloud as they change, and are drawn nowhere. It is put in place before there
 * is anything to say, and stays there empty: one that comes with its words already in it is often
 * not read. A clock, how long ago something was, or a count of what is being typed is never put in
 * it, since all of it would be read again each time that turned. `now` is for what is lost or went wrong, which is read before
 * anything else.
 */
export const Aloud = ({ children, now = false }: { children: ReactNode; now?: boolean }) => (
  <span className="sr-only" role={now ? 'alert' : 'status'}>
    {children}
  </span>
)

/** What an agent says, as it is said aloud over its page and in its workspace alike. */
export const wordsSaid = (agent: string, words: string): string => `${agent}: ${theirs(words)}`
/** That an agent needs the person, with what for, as it is said aloud wherever its call is shown. */
export const needsYouSaid = (call: { sentence: string }): string => `Needs you. ${theirs(call.sentence)}`

/** How long a page goes unchanged before the next change to it is said aloud again. */
export const CHANGES_APART_MS = 30_000
/** That a new version of the page `of` took its place, which only the eye sees: said once for changes that follow one another. */
export function ChangedAloud({ of, version, title }: { of: string; version: number | null; title: string }) {
  const shown = useRef({ of, version })
  const [said, setSaid] = useState('')
  const name = useRef(title)
  name.current = title
  useEffect(() => {
    const was = shown.current
    shown.current = { of, version }
    if (was.of !== of || was.version === null) return setSaid('')
    if (was.version !== version) setSaid(`${theirs(name.current)} was changed`)
    const quiet = setTimeout(() => setSaid(''), CHANGES_APART_MS)
    return () => clearTimeout(quiet)
  }, [of, version])
  return <Aloud>{said}</Aloud>
}
