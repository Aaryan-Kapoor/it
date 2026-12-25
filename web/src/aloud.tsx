// What the site says aloud to whoever cannot see it change. Each thing is said once, by one region.
import type { ReactNode } from 'react'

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
export const wordsSaid = (agent: string, words: string): string => `${agent}: ${words}`
/** That an agent needs the person, with what for, as it is said aloud wherever its call is shown. */
export const needsYouSaid = (call: { sentence: string }): string => `Needs you. ${call.sentence}`
