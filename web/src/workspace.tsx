// A workspace's own view, at /w/<key>. This stands in for it until the view itself is in place.
import { navigate } from './lib'

export function WorkspaceView({ workspaceKey }: { workspaceKey: string }) {
  return (
    <main className="empty" role="status">
      <h2>Workspace</h2>
      <p className="muted">{workspaceKey}</p>
      <button type="button" className="primary" onClick={() => navigate('/')}>
        Home
      </button>
    </main>
  )
}
