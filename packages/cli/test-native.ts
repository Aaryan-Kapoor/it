// How a test runs a command of It's: by the native program where the command is one of its, and
// otherwise by the program the test has built. `npm run generate` builds the native one, for this computer.
import { NATIVE_COMMANDS } from '@it/protocol'
import { nativeAt } from './src/native'

export const native = nativeAt()

/** The program that does what these words ask, and all it is given: `script` is It's own, run as `before` says where a test has something loaded ahead of it. */
export function startedBy(
  words: readonly string[],
  script: string,
  runtime = process.execPath,
  before: readonly string[] = [],
): [file: string, args: string[]] {
  return (NATIVE_COMMANDS as readonly string[]).includes(words[0] ?? '') ? [native, [...words]] : [runtime, [...before, script, ...words]]
}

/** What each of the two is told of the other, where the larger one is a script here. In It as it is given out they stand beside each other, and are told nothing. */
export const wholeIs = (script: string, runtime = process.execPath, before: readonly string[] = []) => ({
  IT_FULL: [runtime, ...before, script].join('\n'),
  IT_NATIVE: native,
})
