/**
 * What the person's own shell would add to this program's environment.
 *
 * The background service is started by the system, and the system gives it next to nothing:
 * a PATH, a home, and what the service's definition names. What a person exports in their
 * shell's own files (`~/.profile`, `~/.bashrc`, `~/.zshrc` and the like) is in every terminal
 * they open and in no service. An agent app that takes its key or its proxy from such a
 * variable works in their terminal and fails when this program reopens it, with nothing to
 * say why. So the shell is asked once what it would give a program, as an editor that is
 * started from the desktop asks it, and what it has that this program lacks is added for the
 * apps this program runs. Nothing this program already has is changed by it, nothing of it is
 * written anywhere, and where the shell cannot be asked the apps get what the service has.
 */
import { spawn } from 'node:child_process'
import type { Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'

const MARK = 'it-env-7c1d9e42'
/** Variables a shell sets for itself, and those this asking sets: never taken for the person's. */
const NOT_THEIRS = /^(_|SHLVL|PWD|OLDPWD|IT_ENV_[0-9]+|IT_RESOLVING_ENVIRONMENT|IT_SESSION|IT_HARNESS)$/

/** Prints this program's environment between two marks: what the shell is asked to run. */
export function printEnv(): void {
  process.stdout.write(`${MARK}${JSON.stringify(process.env)}${MARK}`)
}

/**
 * How a shell is started so that it reads the files a terminal's shell reads, most telling
 * first. Null for a shell this does not know how to ask.
 */
export function shellFlags(shell: string): string[][] | null {
  const name = path
    .basename(shell)
    .toLowerCase()
    .replace(/\.exe$/, '')
  if (/^(pwsh|powershell|cmd)$/.test(name)) return null
  if (/^t?csh$/.test(name)) return [['-ic'], ['-c']]
  // As a terminal starts it, and then as a login alone: a shell whose own files wait for a
  // terminal, or hand over to another shell, answers nothing the first way
  return [
    ['-i', '-l', '-c'],
    ['-l', '-c'],
  ]
}

/** The environment that stands whole between the two marks in what a shell has printed so far. Null where there is none. */
function between(out: string): NodeJS.ProcessEnv | null {
  const from = out.indexOf(MARK)
  const to = out.lastIndexOf(MARK)
  if (from < 0 || to <= from) return null
  try {
    const found = JSON.parse(out.slice(from + MARK.length, to)) as unknown
    return found && typeof found === 'object' && !Array.isArray(found) ? (found as NodeJS.ProcessEnv) : null
  } catch {
    return null
  }
}

/** Whether a program has this number now. One that may not be signalled has it too. */
function there(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function ask(shell: string, flags: string[], self: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<NodeJS.ProcessEnv | null> {
  return new Promise((resolve) => {
    let out = ''
    let over = false
    const end = (found: NodeJS.ProcessEnv | null) => {
      if (over) return
      over = true
      // With an answer the limit stands, for whatever goes on holding the output
      if (!found) clearTimeout(timer)
      resolve(found)
    }
    // The program is named in variables and not in the command's text, so that no shell has a path to quote
    const named = Object.fromEntries(self.map((part, i) => [`IT_ENV_${i}`, part]))
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(shell, [...flags, `${self.map((_, i) => `"$IT_ENV_${i}"`).join(' ')} shell-env`], {
        env: { ...env, ...named, IT_RESOLVING_ENVIRONMENT: '1' },
        stdio: ['ignore', 'pipe', 'ignore'],
        // In a session of its own: a shell that is started as a terminal's would otherwise
        // reach for the terminal this program was started from, if it was from one
        detached: true,
        windowsHide: true,
      })
    } catch {
      return resolve(null)
    }
    const quit = () => {
      // The system gives the shell's number to no other program while anything is left in its
      // group. So where the shell has gone and a program has that number, it is another's.
      if (child.pid && (child.exitCode !== null || child.signalCode !== null) && there(child.pid)) return
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
    const timer = setTimeout(() => {
      quit()
      // A job in a session of its own is not in the group, and lives on. The output it holds is let go of here,
      // so that one which prints again may end then
      child.stdout?.destroy()
      end(null)
    }, timeoutMs)
    child.stdout?.on('data', (d: Buffer) => {
      if (over) return
      out += d.toString('utf8')
      const found = between(out)
      if (found) {
        // Taken as soon as it is said. A job that one of the person's files left running, or a
        // shell that does not end, can still hold the output open. It was started for this asking,
        // and is ended when the time allowed is up, or each asking would leave one more. Until
        // then what it prints is read and dropped. None of it keeps this program from ending.
        end(found)
        timer.unref()
        child.unref()
        ;(child.stdout as Socket | null)?.unref?.()
      } else if (out.length > 4_000_000) {
        quit()
        end(null)
      }
    })
    child.once('error', () => end(null))
    child.once('close', () => {
      clearTimeout(timer)
      end(null)
    })
  })
}

/**
 * The account's login shell as the system has it now, where it names one a person can log in
 * with. Undefined where it names none, or names a shell that refuses every login.
 */
export function loginShell(info: () => { shell: string | null } = () => os.userInfo()): string | undefined {
  try {
    const shell = info().shell
    return shell && path.isAbsolute(shell) && !/^(nologin|false)$/.test(path.basename(shell)) ? shell : undefined
  } catch {
    return undefined
  }
}

/**
 * Asks the person's shell for the environment it gives a program. Null where it could not be
 * asked: on Windows, where a service has the person's variables already, with a shell this
 * does not know, or with one that did not answer in time.
 *
 * The shell asked is the account's login shell as the system has it now, before the SHELL this
 * program was given. A service's SHELL is the one the system's manager for the person's
 * services read when it started, and that manager can run for as long as the computer does: a
 * person who has since moved to another shell with `chsh`, as oh-my-zsh's installer does for
 * them, keeps their settings in the new shell's files, and the old shell's files have none of them.
 */
export async function shellEnv(
  opts: { shell?: string; self?: string[]; env?: NodeJS.ProcessEnv; timeoutMs?: number; platform?: NodeJS.Platform; login?: () => string | undefined } = {},
): Promise<NodeJS.ProcessEnv | null> {
  if ((opts.platform ?? process.platform) === 'win32') return null
  const env = opts.env ?? process.env
  const shell = opts.shell ?? (opts.login ?? loginShell)() ?? env.SHELL
  if (!shell || !path.isAbsolute(shell)) return null
  const ways = shellFlags(shell)
  if (!ways) return null
  const script = process.argv[1]
  const self = opts.self ?? [process.execPath, ...(script !== undefined && /\.(m?js|ts)$/.test(script) ? [path.resolve(script)] : [])]
  for (const flags of ways) {
    const found = await ask(shell, flags, self, env, opts.timeoutMs ?? 8_000)
    if (found) return found
  }
  return null
}

/**
 * What of the shell's environment is added to this program's own: every variable this program
 * lacks, and the folders of the shell's PATH that its own PATH lacks, after its own. What this
 * program has is never changed.
 */
export function added(own: NodeJS.ProcessEnv, shell: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const more: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(shell)) {
    if (typeof value !== 'string' || NOT_THEIRS.test(key) || key === 'PATH' || own[key] !== undefined) continue
    more[key] = value
  }
  const sep = platform === 'win32' ? ';' : ':'
  const mine = (own.PATH ?? '').split(sep).filter(Boolean)
  const theirs = (shell.PATH ?? '').split(sep).filter((dir) => dir && !mine.includes(dir))
  if (theirs.length) more.PATH = [...mine, ...new Set(theirs)].join(sep)
  return more
}
