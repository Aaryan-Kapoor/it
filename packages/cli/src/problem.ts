/** A failure the person or agent can act on. `hint` says what to do next. */
export class Problem extends Error {
  /** Set by `translate` on a refusal the backend says is of what was asked, with nothing under way or made by it. */
  settled?: boolean
  /**
   * Set by `token` where It itself said, asked for a token, that this machine is not one of its
   * machines: that it was revoked, or that It holds no record of it, as after everything was
   * erased. No other refusal carries it, whatever its code.
   */
  gone?: boolean
  constructor(
    message: string,
    readonly code = 'error',
    readonly hint?: string,
  ) {
    super(message)
  }
}
