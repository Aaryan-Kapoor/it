// What an agent that ran a command of this program is told: how to pass on what the person is to be
// told, and how to name It's program in what it runs.
import { existsSync } from 'node:fs'
import { inHome } from './lib'

/** How an agent is told to pass on what the person is to be told: in its next message, and word for word. */
export const tellWordForWord = (line: string): string => `Tell the person this in your next message, word for word: “${line}”`

/**
 * What an agent that led setup is told where macOS would not load It's background service, in
 * place of being told to run `it serve`: that the reason is the person's to act on, and is
 * among the words it is given to pass on, and that it is not to start `it serve` itself as the
 * way to keep It going. An agent that is told to run `it serve` starts it from its own shell,
 * where It stops when the app ends that command or the conversation, and the person is left
 * with an It that works for a while and then goes quiet, with nothing that says why.
 */
export const refusedForAgent = (): string =>
  'For the agent that ran this: only the person can turn the background service on, so pass on what setup said of it above, which is given again below among the words to tell them. Do not start `it serve` yourself as the way to keep It going: started from your shell, It stops when the app ends that command or this conversation.'

/**
 * How It's program is named in a command that an agent is told to run. In Windows PowerShell 5.1 a
 * bare `it` runs the `It` command of Pester, the test framework that comes with Windows, wherever
 * It's folder is not on the PATH of the app that runs the command, as it is not in an app that
 * was already open when It was installed. So on Windows the program is named by its whole path,
 * written with forward slashes, which both PowerShell and the Git Bash that Claude Code runs
 * commands in take as it stands. A path that one of them would read otherwise, with a space in
 * it say, is given as `it.exe` instead, which Pester's command is not named, and `onWindows`
 * says the rest.
 */
export function itForAgent(platform: string = process.platform): string {
  if (platform !== 'win32') return 'it'
  const file = [inHome('bin', 'it.exe'), inHome('bin', 'it.cmd')].find((f) => existsSync(f))
  const slashed = file?.replace(/\\/g, '/')
  return slashed && /^[A-Za-z]:\/[A-Za-z0-9._~/-]*$/.test(slashed) ? slashed : 'it.exe'
}

/** What an agent on Windows is told beside a command that names It's program, and nothing elsewhere. */
export const onWindows = (platform: string = process.platform): string =>
  platform === 'win32'
    ? ` On Windows, name It’s program as ${itForAgent(platform) === 'it.exe' ? 'it.exe, or by its whole path,' : 'it is written here'} and not as a bare \`it\`: in Windows PowerShell a bare \`it\` runs Pester’s \`It\` command instead, until It’s folder is on the PATH of an app started after It was installed.`
    : ''

/**
 * What setup says last of all, in words, to whoever ran it from inside an agent's conversation.
 * It is addressed to the agent, which is the one that reads it: the person sees what the agent
 * says, and not what a command printed for it. So it tells the agent what to say, and gives the
 * words to say, which are what is left for the person to do.
 */
export const afterSetupForAgent = (lines: readonly string[]): string =>
  `For the agent that ran this: the person sees only what you say, and not what setup printed. Tell them this in your next message, word for word:\n\n${lines.map((line) => line.replace(/^/gm, '  ')).join('\n\n')}`
