// The browsers that are paired with It, for the owner to see and to end, and what ending a
// browser or revoking a machine takes along. A paired browser is shown whether or not it ever
// registered as a display: one that did not is as much a way in as one that did.
import { useConvex, useQuery } from 'convex/react'
import { handsOn } from './asked'
import { askNow } from './backend'
import { useAsk } from './dialog'
import { ago, api, type Id, useNow } from './lib'
import { theirs } from './theirs'
import { withCode } from './update'

export interface Paired {
  id: string
  role: 'owner' | 'screen'
  pairedAt: number
  lastSeenAt: number
  mine: boolean
  /** The displays it registered: none, for a browser that never registered as one. */
  displays: { id: string; name: string }[]
  /** What asked for the code it was paired with: a machine, or a browser, by the name of the display that browser is, and whether that browser is paired still. */
  invitedBy: { kind: 'machine'; name: string } | { kind: 'browser'; paired: boolean; name: string | null } | null
  /** What ending it ends with it: the paired browsers and the machines that came from it, each by its id. */
  along: { browsers: string[]; machines: string[] }
}

/** A number of things, in words: "1 machine", "3 machines". */
const some = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** That so many paired browsers and machines came from something and are ended with it, as a sentence. Nothing, when none did. */
function cameFromIt(browsers: number, machines: number): string {
  const along = [browsers ? some(browsers, 'paired browser', 'paired browsers') : '', machines ? some(machines, 'machine', 'machines') : ''].filter(Boolean)
  return along.length ? `${along.join(' and ')} came from it, and ${browsers + machines === 1 ? 'is' : 'are'} ended with it.` : ''
}

/**
 * What ending a paired browser takes along, said before the person confirms: how many paired
 * browsers and machines came from it, and that the browser being read on is one of them when
 * it is. Nothing, when nothing came from it.
 */
export function goesAlong(along: Paired['along'] | undefined, me: string | undefined): string {
  if (!along) return ''
  const said = cameFromIt(along.browsers.length, along.machines.length)
  if (!said || me === undefined || !along.browsers.includes(me)) return said
  return `${said} ${along.browsers.length === 1 ? 'This browser is that one.' : 'This browser is one of them.'}`
}

/** What the person is told before a paired browser is ended. Null, where it is not among them any more. */
function ending(id: string, paired: Paired[] | undefined): (string | false)[] | null {
  const s = paired?.find((p) => p.id === id)
  if (!s) return null
  return [
    s.mine
      ? 'This browser is signed out, and has to be paired again before it can be used.'
      : 'That browser is signed out, and has to be paired again before it can be used. Pages open on it stop working, usually at once.',
    // What Forget, which asks nearly the same of a display, takes away as well
    s.displays.length > 1
      ? 'Its displays stay in the list, under their names, until you forget them.'
      : s.displays.length === 1 && 'Its display stays in the list, under its name, until you forget it.',
    goesAlong(s.along, paired?.find((p) => p.mine)?.id),
  ]
}

/** What the person is told before every paired browser but the one being read on is ended. Null, where there is no other any more. */
function endingOthers(paired: Paired[] | undefined): (string | false)[] | null {
  const others = paired?.filter((s) => !s.mine) ?? []
  if (!others.length) return null
  const machines = new Set(others.flatMap((s) => s.along.machines)).size
  const me = paired?.find((s) => s.mine)?.id
  return [
    `The ${some(others.length, 'paired browser', 'paired browsers')} besides this one ${others.length === 1 ? 'is' : 'are'} signed out at once, and each has to be paired again before it can be used.`,
    machines > 0 && `${some(machines, 'machine', 'machines')} that came from them ${machines === 1 ? 'is' : 'are'} ended with them.`,
    // This browser was paired with a code from a machine that one of the others added, and so came
    // from that one. Ending every other browser never ends the one it is asked from
    me !== undefined && others.some((s) => s.along.browsers.includes(me)) && 'This browser came from one of them, and stays paired.',
  ]
}

/** A paired browser by the displays it is, or null for one that is none. */
const browserName = (s: Paired): string | null => (s.displays.length ? s.displays.map((d) => theirs(d.name)).join(', ') : null)

/** What asked for the code a browser was paired with, as the end of a sentence. */
function letInBy(by: Paired['invitedBy']): string {
  if (!by) return ''
  if (by.kind === 'machine') return ` with a code the machine “${theirs(by.name)}” asked for`
  if (!by.paired) return ' with a code asked for by a browser whose pairing has ended since'
  return by.name === null ? ' with a code a paired browser asked for' : ` with a code the browser “${theirs(by.name)}” asked for`
}

/**
 * Every paired browser, on the Displays page: which displays it is, or that it is none; whether
 * it is the owner's or a screen; when it was paired, and by whose code; and when it was last
 * used. Each can be ended, and all but the one being read on can be ended at once. Before the
 * person confirms an ending, they are told how many paired browsers and machines go with it.
 */
export function PairedBrowsers() {
  const paired = useQuery(api.sessions.list, {}) as Paired[] | undefined
  const convex = useConvex()
  const now = useNow()
  const [ask, asking] = useAsk(paired)
  if (paired === undefined) return null
  const others = paired.filter((s) => !s.mine).length
  return (
    <section>
      <header className="section-head">
        <h2>Paired browsers</h2>
        {/* Not there at all where there are no others: a faded button looks broken, and says nothing */}
        {others > 0 && (
          <button
            ref={handsOn}
            type="button"
            className="link danger"
            onClick={() =>
              void ask({
                title: 'End all others?',
                said: endingOthers,
                act: 'End all others',
                danger: true,
                now: { what: 'every other pairing', was: 'ended', take: (asker) => askNow(convex, api.sessions.endOthers, {}, asker) },
              })
            }
          >
            End all others
          </button>
        )}
      </header>
      <ul className="rows panel">
        {paired.map((s) => (
          <li key={s.id} ref={handsOn} className="row">
            <span className="row-main">
              <span className="row-name">
                {browserName(s) ?? 'No display'}
                {s.mine && <span className="chip quiet">This browser</span>}
                <span className="chip quiet">{s.role === 'owner' ? 'Yours' : 'Screen'}</span>
              </span>
              <span className="row-sub">
                Paired {ago(s.pairedAt, now)}
                {letInBy(s.invitedBy)}
                {/* A browser's use is noted once an hour, so nothing finer than that is said of it */}
                {s.mine ? ' · Open now' : now - s.lastSeenAt < 3_600_000 ? ' · Used within the last hour' : ` · Last used ${ago(s.lastSeenAt, now)}`}
              </span>
            </span>
            <span className="row-actions">
              <button
                type="button"
                className="link danger"
                aria-label={s.mine ? 'End this browser' : `End ${browserName(s) ?? `the browser paired ${ago(s.pairedAt, now)}, which is no display`}`}
                onClick={() => {
                  const called = browserName(s)
                  const title = s.mine ? 'End this browser’s pairing?' : called ? `End “${called}”?` : 'End this paired browser?'
                  void ask({
                    title,
                    said: (now) => ending(s.id, now),
                    act: 'End',
                    danger: true,
                    now: {
                      what: s.mine ? 'this browser’s pairing' : 'its pairing',
                      was: 'ended',
                      take: (asker) => askNow(convex, api.sessions.end, { session: s.id as Id<'sessions'> }, asker),
                    },
                  })
                }}
              >
                End
              </button>
            </span>
          </li>
        ))}
      </ul>
      {asking}
    </section>
  )
}

interface Revocable {
  id: string
  name: string
  /** Whether it is the machine It runs on. */
  runsIt?: boolean
  /** What descends from it, and so goes with it: paired browsers, whether the one being read on is among them, and machines. */
  descendants?: { browsers: number; mine: boolean; machines: number }
}

/** What the person is told before a machine is revoked: what ends at once, what goes with it, and how it is used again, each command in backticks. */
function revoking(m: Revocable): (string | false)[] {
  const { browsers = 0, mine = false, machines = 0 } = m.descendants ?? {}
  return [
    'Its agents can ask nothing more of It from this moment, though an upload already begun may still finish.',
    cameFromIt(browsers, machines),
    m.runsIt
      ? browsers > 0 && `This is the machine It runs on, so that is every browser you have paired${mine ? ', this one too' : ''}.`
      : mine && (browsers === 1 ? 'This browser is that one.' : 'This browser is one of them.'),
    m.runsIt
      ? 'To use It again, run `it setup` on that machine, which enrols it anew and gives it back the pages it made, and then `it site`, which pairs a browser.'
      : 'To use it again, run `it logout` on it and add it again with “Add a machine”.',
  ]
}

/** The Revoke button of a machine on the Machines page. It says, before the person confirms, how many paired browsers and machines go with the machine. */
export function RevokeMachine({ m }: { m: Revocable }) {
  const convex = useConvex()
  const [ask, asking] = useAsk(m)
  return (
    <>
      <button
        type="button"
        className="link danger"
        aria-label={`Revoke ${theirs(m.name)}`}
        onClick={() =>
          void ask({
            title: `Revoke “${theirs(m.name)}”?`,
            said: (now) => revoking(now).map((sentence) => sentence && withCode(sentence)),
            act: 'Revoke',
            danger: true,
            now: {
              what: 'this machine',
              was: 'revoked',
              take: (asker) => askNow(convex, api.machines.revoke, { machineId: m.id as Id<'machines'> }, asker),
            },
          })
        }
      >
        Revoke
      </button>
      {asking}
    </>
  )
}
