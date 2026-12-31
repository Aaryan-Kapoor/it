import { newer } from '@it/protocol'
import { useEffect, useState } from 'react'
import { version } from '../package.json'
import { useSession } from './session'

/** The clock of the computer It runs on was set back, which holds up nearly everything there until it has come to where it was. */
function SetBack({ until }: { until: number }) {
  // Over at the moment it names, whether or not anything is asked of It then. A timer takes no longer time than this
  const [over, setOver] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setOver(true), Math.min(until - Date.now(), 2_147_483_647))
    return () => clearTimeout(t)
  }, [until])
  if (over) return null
  const at = new Date(until)
  const time = at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const day =
    at.toDateString() === new Date().toDateString() ? '' : ` on ${at.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}`
  return (
    <p className="notice" data-tone="wait" role="status">
      <span>
        The clock of the computer It runs on was set back. Until {time}
        {day} hardly anything works here: pages may not open, and agents cannot reach It. If that clock is wrong, set it right.
      </span>
    </p>
  )
}

/** This warning stays outside query error boundaries, so a failed page can still explain it. */
export function ServiceNotice() {
  const { service, role } = useSession()
  if (service?.behindUntil && service.behindUntil > Date.now()) return <SetBack key={service.behindUntil} until={service.behindUntil} />
  if (service?.functions !== 'retained') return null
  return (
    <p className="notice" data-tone="wait" role="status">
      <span>
        Part of It is still from an older version, so some pages or buttons may not work.
        {role === 'owner' ? (
          <>
            {' '}
            Run <code>it status</code> on the machine It runs on to see why, or <code>it service logs</code> to read its log. Once that is put right, start It
            again.
          </>
        ) : (
          ' Open It in a browser paired as yours to see what to do.'
        )}
      </span>
    </p>
  )
}

/**
 * It was updated while this tab was open, and the tab still runs the site from before: said as
 * one quiet ask beside the bar's others, with Reload. Nothing else reloads such a tab, and its
 * version beside the bar went on naming the old one, which left a person unsure whether the
 * update had happened at all.
 */
export function Updated({ to }: { to: string }) {
  return (
    <button
      type="button"
      className="chip ask updated-ask"
      title={`It ${to} is running. This tab still has the site of It ${version}.`}
      onClick={() => location.reload()}
    >
      <span className="updated-why">It was updated · </span>Reload
    </button>
  )
}

/** The same in the bar over a page, which is all that a screen left on a page, or locked to one, ever shows. */
export function UpdatedOverPage() {
  const to = useSession().service?.version
  return to !== undefined && newer(to, version) ? <Updated to={to} /> : null
}
