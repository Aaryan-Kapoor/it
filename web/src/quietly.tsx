// What stands beside the rest of the site and must never take it down with it.
import { Component, type ReactNode } from 'react'
import { refusal } from './lib'

/**
 * Around something small of the site's own, such as the bell or the button for an update: where the
 * backend fails to answer it for a moment, it is left out and asked for again half a minute on, and
 * nothing else on the site is taken down with it. `instead` is drawn meanwhile, where part of it can
 * do without the answer. A refusal as from nobody is passed on, to be answered as the site answers
 * it anywhere.
 */
export class Quietly extends Component<{ children: ReactNode; instead?: ReactNode }, { error: unknown }> {
  override state = { error: null as unknown }
  private timer: ReturnType<typeof setTimeout> | undefined
  static getDerivedStateFromError(error: unknown) {
    return { error }
  }
  override componentDidCatch() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.setState({ error: null }), 30_000)
  }
  // What holds it is put out of sight, as Pages and the bar are while a page is open, or goes: nothing
  // asks again meanwhile, and it is asked again at once as it is shown again
  private wasAway = false
  override componentWillUnmount() {
    this.wasAway = true
    clearTimeout(this.timer)
  }
  override componentDidMount() {
    if (this.wasAway && this.state.error) this.setState({ error: null })
    this.wasAway = false
  }
  override render() {
    if (this.state.error && refusal(this.state.error).code === 'unauthenticated') throw this.state.error
    return this.state.error ? (this.props.instead ?? null) : this.props.children
  }
}
