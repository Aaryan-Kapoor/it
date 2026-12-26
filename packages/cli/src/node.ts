// What this program needs of Node when it is run as a script under it. The standalone program
// carries its own runtime and needs none of this.
import net from 'node:net'
import { Problem } from './lib'

/** The oldest Node this program is said to run under. */
export const NODE_NEEDED = [22, 13] as const

/** Why this program cannot run under a version of Node, as one sentence, or nothing when it can. Under an older one it would start, and fail somewhere inside with nothing said of why. */
export function nodeTooOld(version: string): Problem | undefined {
  const [major = 0, minor = 0] = version.split('.').map((part) => Number.parseInt(part, 10) || 0)
  if (major > NODE_NEEDED[0] || (major === NODE_NEEDED[0] && minor >= NODE_NEEDED[1])) return undefined
  return new Problem(
    `It needs Node ${NODE_NEEDED.join('.')} or later, and this is Node ${version}.`,
    'unsupported',
    'Run it under a newer Node, or install the standalone `it` program, which needs no Node at all.',
  )
}

/**
 * Node's own `fetch` marks each connection with a type of service as it writes the first
 * request to it, and does not expect the system to refuse. macOS refuses (EINVAL) for a
 * connection the other end has reset in the moment since it was made, which is what a backend
 * that was killed, or a service being restarted, does to whoever was just then connecting.
 * Node throws that from a timer of its own, where nothing that called `fetch` can catch it,
 * and the program ends. The mark is nothing It asks for, so the system's refusal of it is
 * let pass, and the request goes on to fail or to be answered as a request. A value that is
 * no type of service at all is the caller's mistake and is thrown as before.
 */
export function lenientAboutServiceMarks(): void {
  const sockets = net.Socket.prototype as unknown as { setTypeOfService?: (this: net.Socket, tos: number) => unknown }
  const set = sockets.setTypeOfService
  if (typeof set !== 'function') return
  sockets.setTypeOfService = function (this: net.Socket, tos: number) {
    try {
      return set.call(this, tos)
    } catch (err) {
      if ((err as { syscall?: unknown } | null)?.syscall !== 'setTypeOfService') throw err
      return this
    }
  }
}
