import { newer } from '@it/protocol'
import { version } from '../package.json'
import { useSession } from './session'

/** This warning stays outside query error boundaries, so a failed page can still explain it. */
export function ServiceNotice() {
  const { service, role } = useSession()
  if (service?.functions !== 'retained') return null
  return (
    <p className="notice" data-tone="wait" role="status">
      <span>
        It is using older backend functions. Some pages or controls may not work.
        {role === 'owner' ? (
          <>
            {' '}
            Run <code>it status</code> on the machine It runs on for the reason. <code>it service logs</code> shows what the service met. After resolving the
            reported problem, restart It to retry.
          </>
        ) : (
          ' Open It in your owner browser for recovery steps.'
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
