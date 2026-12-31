// Keeping It running: one per-user background service, registered with whatever the operating
// system uses for that. All three run the same command, `it serve`.
//   Linux    a systemd user unit, it.service
//   macOS    a launchd agent, dev.it
//   Windows  a scheduled task at logon, named for this account's SID
//
// However it is stopped, the service is asked to stop and waited for. It stops the backend
// program itself, last: by asking and by nothing else on Linux and macOS, and on Windows, where
// that program cannot be counted on to hear, by ending it once it has been asked. What stops
// the service is held to asking, on every system.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { STORAGE } from '@it/protocol'
import { cutShort } from './child'
import { home, inHome, itFirst, PROFILE_VARS, psQuote, readJson, rename, writeFlushed } from './lib'
import { ownSid } from './owner'
import { holderRuns } from './serve/backend'
import { storageAsked } from './serve/config'
import { failure } from './serve/ended'
import { resetStartup, startupStatus } from './serve/startup'
import { watch, watched } from './upgrade'

const NAME = 'it'
const LABEL = 'dev.it'

export interface ServiceStatus {
  registered: boolean
  state: string
  where: string
  /** Something the person should know about how it was set up. */
  note?: string
  startup?: ReturnType<typeof startupStatus>
}

/** Whether this Linux runs inside WSL, where Windows starts it and stops it. */
export function inWsl(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, release: string = os.release()): boolean {
  return platform === 'linux' && (Boolean(env.WSL_DISTRO_NAME) || /microsoft/i.test(release))
}
/**
 * What a person is told of a background service inside WSL. Windows stops a WSL distribution a
 * little while after its last window closes, and the service with it, however the service is
 * registered, and starts it again when a window is opened. It does nothing to keep WSL running.
 */
export function wslSaid(env: NodeJS.ProcessEnv = process.env): string {
  const name = (env.WSL_DISTRO_NAME ?? '').trim()
  const window = /^[\w .-]{1,40}$/.test(name) ? `${name} window` : 'WSL window'
  return `This Linux runs in WSL, and Windows stops it, and It with it, within a minute of its last window closing. Keep one ${window} open while you use It: opening one again brings It back.`
}

/** The command the service runs: this program, by the address it was started from. */
export function command(): string[] {
  const script = process.argv[1]
  const underRuntime = script !== undefined && /\.(m?js|ts)$/.test(script)
  // The program is told where to write its log, and keeps that file to a sensible size itself:
  // a supervisor that appends output to a file never trims it
  return [process.execPath, ...(underRuntime ? [path.resolve(script)] : []), 'serve', '--supervised', '--log', logFile()]
}
export const logFile = () => inHome('logs', 'it.log')
/** A launch argument belongs to this process alone, unlike an inherited environment marker. */
export const supervised = () => process.argv.includes('--supervised')
/**
 * The code the service ends with to have its Windows launcher start it again at once, as
 * whatever program is now in its place: the one an upgrade asked for on the site has just put
 * there. It is the code BSD's sysexits gives a failure that is only for now (EX_TEMPFAIL), and
 * any code but 0 starts the service again: this one says in the log why it did.
 */
export const RESTART_CODE = 75
/**
 * How the service comes back as the program an upgrade has just put in place of this one.
 * On Linux and macOS the new program's own setup writes the service's definition as its version
 * has it and starts the service again (`setup`). On Windows that setup would stop the very task
 * this program runs in, and what it started could be ended with the task, so there the service
 * ends with RESTART_CODE and its launcher starts the new program in the same task five seconds
 * later (`launcher`). Either way only a service the system starts for this folder comes back by
 * itself: one a person started by hand is started again by that person (`by hand`).
 *
 * On Windows the launcher is not written again on this way, since cmd.exe reads a batch file as
 * it runs it, and one written over while it runs goes on from the same place in another file.
 * A version that needs another launcher must see to that itself: the service that starts says
 * so in its log where its launcher is not the one it writes (see `launcherAsWritten`), and `it
 * setup` writes it again.
 */
export function restartWay(): 'setup' | 'launcher' | 'by hand' {
  // Where Windows cannot be asked whose the task is, the launcher this service was started by is
  // what there is to go by: a question that failed does not say that a person started It by hand
  if (!supervised() || !installedHereOr(true)) return 'by hand'
  if (process.platform !== 'win32') return 'setup'
  return launcherStartsAgain(readText(windowsLauncherFile())) ? 'launcher' : 'by hand'
}
const readText = (file: string): string => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}
/**
 * Whether a Windows launcher starts the program again when it ends with a failure: every one
 * It has written since 0.1.10 does, and one that did not would leave the service stopped.
 */
export const launcherStartsAgain = (launcher: string): boolean => {
  const lines = launcher.split(/\r?\n/)
  const again = lines.indexOf(':again')
  const ended = lines.indexOf('if %errorlevel% equ 0 exit /b 0')
  return again >= 0 && ended > again && lines.indexOf('goto again') > ended
}
/**
 * Whether the Windows launcher is the one this version writes for the program it runs, its
 * settings aside, which are the shell's that registered it. Where it is not, it was written by
 * an earlier version, which an upgrade on the site leaves in place, and only `it setup` writes
 * it again.
 */
export const launcherAsWritten = (launcher: string, cmd: string[] = command()): boolean => {
  const unset = (text: string) =>
    text
      .split(/\r?\n/)
      .filter((l) => !l.startsWith('set '))
      .join('\n')
  return unset(launcher) === unset(windowsLauncher(cmd, {}))
}
/**
 * Says in the log where the service runs under a Windows launcher that an earlier version wrote,
 * and is not the one this version writes. Nothing changes it while it runs: see `restartWay`.
 */
export function launcherLooked(say: (line: string) => void): void {
  if (process.platform !== 'win32' || !supervised()) return
  const launcher = readText(windowsLauncherFile())
  if (launcher && !launcherAsWritten(launcher))
    say('the service was registered by an earlier version of It, which wrote its launcher another way; `it setup` writes it as this version does')
}

/**
 * The file by which a service is asked to stop where the system has no way of its own to ask:
 * Windows ends a task's programs outright. The service looks for the file while it runs, and
 * stops as it does when it is signalled.
 */
export const stopFile = (folder = home()) => path.join(folder, 'service.stop')
const alive = (pid: unknown): pid is number => {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
/**
 * Whether the process a lock names is running. A number alone does not say so for long: once
 * the service has died, the number is given to another process, which is then waited for and
 * never stops. So the lock is asked which process it meant, where it says when that one was
 * started, as every lock It writes does.
 */
const held = (lock: { pid?: unknown; started?: unknown; where?: unknown } | null | undefined): boolean => {
  const pid = lock?.pid
  if (!alive(pid)) return false
  return typeof lock?.started !== 'string' || typeof lock.where !== 'string' || holderRuns({ pid, started: lock.started, where: lock.where })
}
/**
 * Whether a service is running for an It folder, by what a running one keeps there: the
 * backend's lock, or, on a machine that only joined an It, the connector's note. The note has
 * the connector's number and nothing else of the process, so the connector's own lock beside
 * it is what says which process that number was.
 */
export const runningFor = (folder: string): boolean => {
  if (held(readJson(path.join(folder, 'backend', 'lock')))) return true
  const noted = readJson<{ pid?: unknown }>(path.join(folder, 'connector.json'))?.pid
  const lock = readJson<{ pid?: unknown }>(path.join(folder, 'connector.lock'))
  return lock?.pid === noted ? held(lock) : alive(noted)
}
const sleep = (ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
/** How long a service that was asked to stop is waited for before that is said. It is never made to stop. */
const STOP_MS = 5 * 60_000
/**
 * Asks the service that runs for a folder to stop, and waits until it has. One that has not
 * stopped in time is left running and said to be: nothing here ever ends it another way.
 */
export function askToStop(folder: string, forMs = STOP_MS): void {
  if (!runningFor(folder)) return
  writeFileSync(stopFile(folder), '', { mode: 0o600 })
  for (const until = Date.now() + forMs; runningFor(folder); sleep(200))
    if (Date.now() > until) throw new Error('It was asked to stop and is still stopping. Run this again once it has stopped')
}

/** What a command of the system's own gave: whether it did what it was asked, what it printed, and, where it did not, why. */
export interface Ran {
  ok: boolean
  out: string
  status: number | null
  /** Why the command did not do what it was asked, in words, with what it printed: empty where it did. */
  why: string
  /** Whether it was ended for taking longer than it was given. */
  timedOut: boolean
}
/**
 * Runs one of the system's own commands and gives what it printed. `forMs` is how long it is
 * given, for a command that only asks the system something: one that has not answered by then
 * is ended and has not answered. A command that changes something is given no limit, since
 * some of them wait for the service to stop, which takes as long as it takes.
 */
function run(cmd: string, args: string[], forMs?: number): Ran {
  // The environment is named, though it is this program's own: Bun looks for a command along
  // the path it started with unless it is given one, and Node along the path as it is now.
  // Given it, both find the system's command where this program would be told to look.
  const began = Date.now()
  const r = spawnSync(cmd, args, {
    encoding: 'utf8',
    windowsHide: true,
    env: process.env,
    ...(forMs === undefined ? {} : { timeout: forMs, killSignal: 'SIGKILL' as const }),
  })
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim()
  const ok = r.status === 0 && !r.error
  const ms = Date.now() - began
  const name = path.win32.basename(cmd).replace(/\.exe$/i, '')
  // Ended at its limit, and then it is not asked again. A signal before that came from elsewhere.
  const timedOut = forMs !== undefined && ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' || (!!r.signal && !cutShort(ms, forMs)))
  return { ok, out, status: r.status, timedOut, why: ok ? '' : failure(name === 'powershell' ? 'PowerShell' : name, { ...r, out }, ms, forMs) }
}
/** How long the system is given to answer a question about the service. */
const ASKED_MS = 10_000
/** And how long on Windows, where the question is put through PowerShell, which takes a while to start. */
const ASKED_WINDOWS_MS = 30_000
function must(cmd: string, args: string[], what: string): void {
  const r = run(cmd, args)
  // What the command printed is why it refused, where it printed anything, and otherwise how it ended is
  if (!r.ok) throw new Error(`${what} failed: ${r.out || r.why}`)
}

// The settings a service needs are passed in its definition, because it does not start from a
// shell. This one list is what all three systems are given: where It's folder is, which port
// It counts from, which backend program it runs or where it fetches one from, how much it keeps
// on the disk, and which backend it talks to, when the shell that installed it said, which harnesses the service may touch at
// all (it reconciles add-ons by itself, and must leave alone what the shell that installed it
// was told to leave alone), where usage is reported to, whether the person's shell may be asked
// what it gives a program, which only the service ever asks, and where the person keeps each
// harness's settings when that is not the usual place, so that the connector looks where the
// shell that ran `it setup` looked. Where T3 Code keeps its things is among them for the same
// reason: the connector finds T3 Code's server by the note in that folder (`t3Server`), and
// without the folder's name it would look in the usual place and find no T3 Code to hand a click to.
//
// Whether usage is reported at all is not in the list. That is kept in a file in It's folder,
// which the service reads. A copy of the off switch saved in a service's definition would turn
// reporting off again every time the service started, after the person had turned it back on.
// Nor, for the same reason, is whether It looks for a newer version: where the shell that
// registers the service says that it is not to, that is written into the same file as
// `it updates off` writes (see `install`).
/** The setting by which a person names the folder T3 Code keeps its things in, where it is not `~/.t3`. */
const T3_HOME_VAR = 'T3CODE_HOME'
export function environment(from: NodeJS.ProcessEnv = process.env): Record<string, string> {
  // A service is never given an amount to keep that it would refuse once it is running
  storageAsked(from)
  const out: Record<string, string> = { PATH: from.PATH ?? from.Path ?? '' }
  for (const k of [
    'IT_HOME',
    'IT_PORT',
    'IT_BACKEND_BIN',
    'IT_BACKEND_RELEASES',
    'IT_BACKEND_FETCH_MINUTES',
    STORAGE.pages.setting,
    STORAGE.actionFiles.setting,
    STORAGE.keepFree.setting,
    'IT_URL',
    'IT_SITE_URL',
    'IT_HARNESSES',
    'IT_EXPERIMENTAL',
    'IT_TELEMETRY_URL',
    'IT_SHELL_ENV',
    ...PROFILE_VARS,
    T3_HOME_VAR,
  ])
    if (from[k]) out[k] = from[k]!
  // A folder or a file named from where the shell stood would be looked for from wherever the
  // service stands: It's own, the backend program, each place the person keeps a harness's
  // settings, and T3 Code's. Where a backend program is fetched from is an address, and is carried as it was given.
  for (const k of ['IT_HOME', 'IT_BACKEND_BIN', ...PROFILE_VARS, T3_HOME_VAR]) if (out[k] && !path.isAbsolute(out[k])) out[k] = path.resolve(out[k])
  // With It's own folder of programs first: the shell that runs setup may have been opened
  // before It was installed, and an app the service starts runs `it` by its name alone. A
  // Windows PATH that the launcher could hold only without it is written as the shell gave it,
  // rather than not at all: the service puts its folder first for each app it starts anyway.
  const given = out.PATH ?? ''
  const first = itFirst({ PATH: given }, process.platform, out.IT_HOME ? path.join(out.IT_HOME, 'bin') : inHome('bin')).PATH!
  if (process.platform !== 'win32' || launcherHolds('PATH', first) || !launcherHolds('PATH', given)) out.PATH = first
  return out
}

// systemd reads a backslash, a quote and a percent sign as more than themselves, and in the
// command it starts a dollar sign too
const systemdQuote = (v: string, command = false) => {
  const quoted = v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')
  return `"${command ? quoted.replace(/\$/g, '$$$$') : quoted}"`
}
export function systemdUnit(cmd: string[], env: Record<string, string>): string {
  return `[Unit]
Description=It: shows your agents' pages on your displays, and brings what you do on them back to your agents
After=network-online.target

[Service]
Type=simple
ExecStart=${cmd.map((w) => systemdQuote(w, true)).join(' ')}
# Asked to stop, the service alone is told. It stops the backend program itself, last and by
# asking, which is the only way that program stops cleanly. And nothing the service leaves
# behind keeps it from being started again: where the service dies, the backend program is
# left running, and the service that starts next asks it to stop. (With KillMode=mixed and
# SendSIGKILL=no, systemd starts no service while anything of its last run is left.)
KillMode=process
# It is given as long as that takes, which is what the service itself gives the backend
# program, and nothing of It is killed for being slow to stop.
TimeoutStopSec=infinity
SendSIGKILL=no
${Object.entries(env)
  .map(([k, v]) => `Environment=${systemdQuote(`${k}=${v}`)}`)
  .join('\n')}
# Restarted if it fails. Stopped on purpose, it stays stopped.
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`
}

const xml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
/**
 * How long launchd waits for the service once it has asked it to stop, in seconds. The service
 * stops the backend program by asking and waits for it, so it is given far longer than a clean
 * stop takes. The backend program is in a group of its own and is not launchd's to end.
 */
const EXIT_S = 600
export function launchdPlist(cmd: string[], env: Record<string, string>): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${cmd.map((a) => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env)
  .map(([k, v]) => `    <key>${xml(k)}</key><string>${xml(v)}</string>`)
  .join('\n')}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>ExitTimeOut</key><integer>${EXIT_S}</integer>
</dict>
</plist>
`
}

// What cmd.exe reads as more than itself. A percent sign begins a variable's name, and is
// doubled to be one. Outside quotes a caret goes before every character that could end the
// command and begin another, a quote included: a quote would otherwise switch that reading on
// and off, and a value with one in it could say what is run next.
const cmdValue = (v: string) => v.replace(/[\^&|<>()"]/g, '^$&').replace(/%/g, '%%')
/** Whether the launcher sets a variable to this value: it writes no line longer than 8000 characters, which keeps within the 8191 that cmd.exe reads. */
const launcherHolds = (k: string, v: string) => `set ${k}=${cmdValue(v)}`.length <= 8000
function cmdWord(w: string): string {
  if (/^[A-Za-z0-9_.-]+$/.test(w)) return w
  // No file on Windows has a quote in its name, so a word with one is not a path this program made
  if (/["\r\n]/.test(w)) throw new Error('a path on this machine has a character that cannot be written into the launcher')
  return `"${w.replace(/%/g, '%%')}"`
}
/** Restores the recorded previous executable after an interrupted replacement. */
export function windowsRecovery(program: string): string {
  return `
$ErrorActionPreference = 'Stop'
$program = ${psQuote(program)}
if (Test-Path -LiteralPath $program) { exit 0 }
$note = $program + '.recovery.json'
if (-not (Test-Path -LiteralPath $note)) { throw 'It is missing. Run the installer again.' }
$record = Get-Content -Raw -LiteralPath $note | ConvertFrom-Json
if ($record.file -cnotmatch '^it\\.old\\.[0-9]+\\.exe$' -or $record.sha256 -cnotmatch '^[a-f0-9]{64}$' -or ($record.pid -isnot [int] -and $record.pid -isnot [long]) -or $record.pid -le 1 -or $record.started -isnot [string] -or $record.started -cnotmatch '^[0-9]+$') { throw 'The recovery record cannot be read. Run the installer again.' }
$writer = Get-Process -Id $record.pid -ErrorAction SilentlyContinue
if ($writer -and $writer.StartTime.ToFileTimeUtc().ToString() -ceq $record.started) { throw 'An install or update is still running.' }
$old = Join-Path ([IO.Path]::GetDirectoryName($program)) $record.file
$item = Get-Item -Force -LiteralPath $old
if (($item.Attributes -band ([IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::Directory)) -ne 0 -or (Get-FileHash -Algorithm SHA256 -LiteralPath $old).Hash -ine $record.sha256) { throw 'The previous program does not match its recovery record. Run the installer again.' }
[IO.File]::Move($old, $program)
Remove-Item -LiteralPath $note -Force
`.trim()
}
/**
 * What the scheduled task runs on Windows: a .cmd file that gives the service its settings and
 * then starts the program. A task has no environment of its own to put them in, so the file
 * holds them, the same ones a systemd unit and a launchd agent are given.
 */
export function windowsLauncher(cmd: string[], env: Record<string, string>): string {
  const lines = [
    '@echo off',
    // An exclamation mark in a value is then only itself
    'setlocal DisableDelayedExpansion',
    // The lines after this one are read as UTF-8, which is how this file is written: a folder
    // with an accent in its name is otherwise read as some other folder
    'chcp 65001 >nul 2>&1',
  ]
  for (const [k, v] of Object.entries(env)) {
    // Nothing set is left as the task has it: an empty value would take the variable away
    if (!v || /[\r\n]/.test(v)) continue
    // A value too long for a line of the launcher is left as the task has it, as a very long PATH may be.
    if (launcherHolds(k, v)) lines.push(`set ${k}=${cmdValue(v)}`)
  }
  // The program is started again five seconds after it has ended as a failure, as systemd and
  // launchd are told to start it again: ended from outside or fallen over, it comes back by
  // itself. Stopped on purpose, it ends well and stays stopped, and a task that is ended takes
  // this file's own cmd.exe with it. The Task Scheduler is told to do the same a minute after
  // a task has failed, and was seen not to, which is why it is done here. The wait is a ping,
  // since `timeout` refuses to wait where it has no keyboard to be interrupted from.
  lines.push(':again')
  if (cmd[0] && path.win32.basename(cmd[0]).toLowerCase() === 'it.exe') {
    const recovery = Buffer.from(windowsRecovery(cmd[0]), 'utf16le').toString('base64')
    lines.push(`if not exist ${cmdWord(cmd[0])} powershell.exe -NoProfile -NonInteractive -EncodedCommand ${recovery}`)
  }
  lines.push(cmd.map(cmdWord).join(' '), 'if %errorlevel% equ 0 exit /b 0', 'ping -n 6 127.0.0.1 >nul 2>&1', 'goto again')
  return `${lines.join('\r\n')}\r\n`
}
const windowsLauncherFile = () => inHome('bin', 'it-service.cmd')

const ps = psQuote
/** Selects only this account's task, or a legacy launcher owned by this account. */
export function windowsTask(): string {
  return `
$ErrorActionPreference = 'Stop'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$name = 'it-' + $sid
function Test-ItTask($candidate) {
  if (-not $candidate -or @($candidate.Actions).Count -ne 1) { return $false }
  try {
    $owner = [string]$candidate.Principal.UserId
    if ($owner -notmatch '^S-1-') { $owner = ([Security.Principal.NTAccount]$owner).Translate([Security.Principal.SecurityIdentifier]).Value }
  } catch { return $false }
  $action = $candidate.Actions[0]
  return $owner -eq $sid -and $action.Execute -ieq 'conhost.exe' -and $action.Arguments -ieq ${ps('--headless cmd.exe /d /c .\\it-service.cmd')} -and [IO.Path]::IsPathRooted($action.WorkingDirectory) -and [IO.Path]::GetFileName(([string]$action.WorkingDirectory).TrimEnd('\\')) -ieq 'bin'
}
# A folder of the Task Scheduler with no task in it is not found, which is said as an error like any other: it is none
function Get-ItRootTasks {
  try { Get-ScheduledTask -TaskPath '\\' -ErrorAction Stop } catch { if ($_.FullyQualifiedErrorId -notlike 'CmdletizationQuery_NotFound_TaskPath,*') { throw } }
}
$tasks = @(Get-ItRootTasks)
$task = $tasks | Where-Object { $_.TaskName -eq $name }
if ($task -and -not (Test-ItTask $task)) { throw 'The task for this account is not an It launcher owned by this account. It was left unchanged.' }
$legacy = $tasks | Where-Object { $_.TaskName -eq 'it' }
if (-not (Test-ItTask $legacy)) { $legacy = $null }
if (-not $task) { $task = $legacy }
`.trim()
}
export function windowsScript(folder: string, launcher: string): string {
  return [
    windowsTask(),
    // The service was asked to stop before this script runs. Only its launcher remains.
    'if ($task) { Stop-ScheduledTask -InputObject $task -ErrorAction Stop }',
    'if ($legacy -and $legacy.TaskName -ne $task.TaskName) { Stop-ScheduledTask -InputObject $legacy -ErrorAction Stop }',
    `$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument ${ps(`--headless cmd.exe /d /c .\\${launcher}`)} -WorkingDirectory ${ps(folder)}`,
    '$trigger = New-ScheduledTaskTrigger -AtLogOn -User $sid',
    '$principal = New-ScheduledTaskPrincipal -UserId $sid -LogonType Interactive -RunLevel Limited',
    // Task Scheduler runs a task that says nothing of its priority as background work, which stands still while anything else
    // keeps the processor busy. 4 is what a program a person starts has. The service sees to it as well (`./priority`), for a
    // task registered before this was said here
    '$settings = New-ScheduledTaskSettingsSet -Priority 4 -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)',
    "Register-ScheduledTask -TaskPath '\\' -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null",
    // Keep the old registration until the account's new one exists. If migration fails,
    // remove the new registration so two launchers are not left for the next sign-in.
    "if ($legacy) { try { Unregister-ScheduledTask -InputObject $legacy -Confirm:$false -ErrorAction Stop } catch { Unregister-ScheduledTask -TaskPath '\\' -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue; throw } }",
    "Start-ScheduledTask -TaskPath '\\' -TaskName $name -ErrorAction Stop",
  ].join('\n')
}
/** Takes away only an owned task whose launcher starts in this folder. */
export function windowsRemoval(folder: string): string {
  const started = ps(folder.replace(/\//g, '\\').replace(/\\+$/, ''))
  return `${windowsTask()}
$ownedTasks = @($task, $legacy) | Where-Object { $_ } | Sort-Object TaskName -Unique
foreach ($owned in $ownedTasks) {
  if (([string]$owned.Actions[0].WorkingDirectory).Replace('/', '\\').TrimEnd('\\') -ieq ${started}) {
    Stop-ScheduledTask -InputObject $owned -ErrorAction Stop
    Unregister-ScheduledTask -InputObject $owned -Confirm:$false -ErrorAction Stop
    if (Get-ItRootTasks | Where-Object { $_.TaskName -eq $owned.TaskName }) { throw 'Windows still has the task' }
  }
}; exit 0`
}
/**
 * What every script given to PowerShell begins with. PowerShell says how far it has got with
 * what it is doing ("Preparing modules for first use", the first time a person's account runs
 * it) as a block of XML among what it prints, where it has no window to draw that in. Told
 * this, it says nothing of the kind, and what it prints is what the script printed.
 */
export const PS_QUIET = "$ProgressPreference = 'SilentlyContinue'"

/**
 * Runs a script in Windows PowerShell and gives what it printed, read as UTF-8. The script is
 * told first to print as UTF-8, which it otherwise does in the code page of its console. Where
 * it has no console to be told so, that is passed over, and what it prints is in the system's
 * own code page: so nothing this program goes by is read from PowerShell as plain text.
 */
function powershell(script: string, forMs?: number) {
  const asUtf8 = 'try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch {}'
  return run(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(`${PS_QUIET}\n${asUtf8}\n${script}`, 'utf16le').toString('base64')],
    forMs,
  )
}
/** What a question put to Windows gave: whether it was answered, the answer, and why not where it was not. */
export type Asked = { ok: boolean; out: string; why?: string }
/**
 * PowerShell, asked something it only has to answer. A question it did not answer is put to it
 * once more, unless it was ended at its time limit, which a second try would only wait out
 * again: a question changes nothing, and one that failed once has been seen to be answered the
 * next time. Where it fails twice, both failures are said.
 */
export function askedTwice(ask: (script: string) => Ran, script: string): Ran {
  const first = ask(script)
  if (first.ok || first.timedOut) return first
  const again = ask(script)
  if (again.ok) return again
  return { ...again, why: again.why === first.why ? `${again.why} (twice)` : `${again.why}; asked once before, ${first.why}` }
}
const powershellAsked = (script: string): Ran => askedTwice((s) => powershell(s, ASKED_WINDOWS_MS), script)
/** Why a question was not answered, in words, whoever answered it. */
const whyNot = (asked: Asked) => asked.why || asked.out || 'nothing was said of why'

/**
 * Every It folder this account's tasks run the service from. Both the account task and an
 * owned legacy task may exist. A failed discovery throws before installation changes either.
 * Each folder is read from the task's own action: the task is started
 * in the folder's `bin`, where its launcher is. The folder's name is asked for as the bytes of
 * it in UTF-8, written in base64, and read back from those: a name with a letter outside the
 * code page PowerShell prints in would otherwise come back as the name of some other folder.
 */
export function windowsRegisteredFolders(ask: (script: string) => Asked = powershellAsked): string[] {
  const asked = ask(`${windowsTask()}
foreach ($owned in @($task, $legacy)) {
  if ($owned) { [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($owned.Actions[0].WorkingDirectory)) }
}`)
  if (!asked.ok) throw new Error(`reading the registered tasks failed: ${whyNot(asked)}`)
  const folders: string[] = []
  for (const line of asked.out.trim() ? asked.out.trim().split(/\r?\n/) : []) {
    const said = line.trim()
    // Only a whole base64 line is a folder. A partial answer is not enough to stop both services.
    const bin =
      said.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(said)
        ? Buffer.from(said, 'base64')
            .toString('utf8')
            .replace(/[\\/]+$/, '')
        : ''
    if (!path.win32.isAbsolute(bin) || path.win32.basename(bin).toLowerCase() !== 'bin')
      throw new Error('The registered task folders could not be read. The tasks were left unchanged.')
    const folder = path.win32.dirname(bin)
    if (!folders.some((other) => sameWindowsFolder(other, folder))) folders.push(folder)
  }
  return folders
}
/**
 * This folder's registration when present, otherwise the account's preferred task, or none.
 * Where Windows could not be asked, that is thrown, with why: a question that failed is not an
 * answer that there is no task.
 */
export function windowsRegisteredFor(ask: (script: string) => Asked = powershellAsked): string | null {
  const folders = windowsRegisteredFolders(ask)
  return folders.find((folder) => sameWindowsFolder(folder, home())) ?? folders[0] ?? null
}
/** Whether two addresses name the same folder on Windows, where the case of a letter and which way a slash leans make no difference. */
export const sameWindowsFolder = (a: string, b: string): boolean => {
  const plain = (folder: string) =>
    path.win32
      .resolve(folder)
      .replace(/[\\/]+$/, '')
      .toLowerCase()
  return plain(a) === plain(b)
}

// Where systemd looks for a person's own units: under the folder XDG_CONFIG_HOME names, where it
// names one in full, and under ~/.config otherwise. Written anywhere else, a unit is not found.
const unitPath = () => {
  const named = process.env.XDG_CONFIG_HOME
  return path.join(named && path.isAbsolute(named) ? named : path.join(os.homedir(), '.config'), 'systemd', 'user', `${NAME}.service`)
}
const plistPath = () => path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`)
const launchdDomain = () => `gui/${process.getuid?.() ?? 501}`
/** The domain launchd has for the person themselves, which is there with no login at the screen: it is asked what a label is switched off for, which holds across logins. */
const launchdOwnDomain = () => `user/${process.getuid?.() ?? 501}`
const launchdTarget = () => `${launchdDomain()}/${LABEL}`

// What launchd is asked, and how what it answers is read. `launchctl` says of its newer
// subcommands that what they print may change from one release to the next, so each answer is
// read for the least that tells it from another. What launchd plainly says is believed, and an
// answer that is not known is no answer: the service is then taken for registered or not by
// the definition's file alone, as it is where launchd cannot be asked at all. The forms below
// are the ones macOS 15.7 and macOS 26.7 print.

/**
 * Whether launchd said that the person has no domain to hold an agent in. The domain is made
 * when they log in at the Mac's own screen, and is not there for an account that is only
 * reached over SSH: asked of it then, `launchctl` ends with 112, "Could not find domain for
 * user gui: 502", or with 125, "Domain does not support specified action", whatever it was asked.
 */
const noDomain = (asked: Ran): boolean =>
  !asked.ok && (asked.status === 112 || asked.status === 125 || /Could not find domain|Domain does not support specified action/.test(asked.out))

/**
 * Whether what `launchctl print-disabled` printed has a label switched off, or nothing where
 * that is not known. Under `disabled services = {`, each label that was ever switched on or off
 * has a line, `"dev.it" => disabled` or `"dev.it" => enabled`, which earlier releases wrote as
 * `=> true` and `=> false`. A label with no line was never switched off.
 *
 * Not known are a list with no such heading or no end, a word that is none of those four, lines
 * for the label that disagree, and a line that names the label and is not written as an entry
 * is: skipped, that line would read as the label having none. A line written another way that
 * names another label says nothing of this one.
 */
export function launchdDisabled(printed: string, label: string = LABEL): boolean | undefined {
  const lines = printed.split(/\r?\n/)
  const from = lines.findIndex((line) => /^\s*disabled services\s*=\s*\{\s*$/.test(line))
  // The list ends at its own closing brace: what follows it is of something else
  const to = from < 0 ? -1 : lines.findIndex((line, at) => at > from && /^\s*\}\s*$/.test(line))
  if (from < 0 || to < 0) return undefined
  // The label as one whole name, and not as the beginning or the end of a longer one
  const named = new RegExp(`(?<![\\w.-])${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.-])`)
  // A label can have more than one line, as some have in the system's own list: they are believed where they agree
  const said = new Set<boolean | undefined>()
  for (const line of lines.slice(from + 1, to)) {
    const entry = /^\s*"((?:[^"\\]|\\.)*)"\s*=>\s*([A-Za-z]+);?\s*$/.exec(line)
    if (!entry) {
      if (named.test(line)) said.add(undefined)
      continue
    }
    if (entry[1] !== label) continue
    said.add(entry[2] === 'disabled' || entry[2] === 'true' ? true : entry[2] === 'enabled' || entry[2] === 'false' ? false : undefined)
  }
  return said.size === 0 ? false : said.size === 1 ? [...said][0] : undefined
}

/**
 * Whether launchd has It's label switched off, asked of one of the person's domains, or nothing
 * where that is not known: the question failed or was not answered in time, or what was
 * printed is not known.
 */
function launchdOff(domain: string = launchdDomain()): boolean | undefined {
  const asked = run('launchctl', ['print-disabled', domain], ASKED_MS)
  return asked.ok ? launchdDisabled(asked.out) : undefined
}

/**
 * How launchd stands to It's agent, as far as it says:
 *   `loaded`      it holds the agent, running or not, and `state` is what it says of it. Where
 *                 nothing is known of the label, the agent it holds is what there is to go by
 *   `no login`    the person has no login at the Mac's own screen, so nothing could be loaded,
 *                 and the label is not said to be switched off: launchd reads the definition's
 *                 file when they next log in there
 *   `disabled`    the label is switched off, so that launchd will not load the agent at the
 *                 next login, whether or not it holds it now, and whether or not there is a
 *                 login now: `launchctl disable` leaves a loaded agent running until it is
 *                 taken out or the person logs out, and what it switched off stays so
 *   `not loaded`  it has the person's domain, does not hold the agent, and says that the label
 *                 is not switched off: it refused the definition, or someone took the agent
 *                 out by hand
 *   `unknown`     it could not be asked, or what it answered is not known: of the agent, or,
 *                 where it holds none, of the label
 * A question that failed is not an answer: only launchd saying that it has no such service,
 * which it ends with 113 for, is taken for the agent not being there, and only a list of the
 * switched-off labels that is read whole says whether the label is among them.
 *
 * With no login at the screen there is no `gui/<uid>` to ask anything of, so the label is
 * asked after in `user/<uid>`, the domain launchd has for the person whether or not they are
 * logged in. That it answers there as `gui/<uid>` does was not seen on a Mac: where it does
 * not, the answer is one that is not known, and the definition waits for the next login.
 */
export function launchdHas(): { has: 'loaded' | 'no login' | 'disabled' | 'not loaded' | 'unknown'; state?: string } {
  const seen = run('launchctl', ['print', launchdTarget()], ASKED_MS)
  if (noDomain(seen)) return { has: launchdOff(launchdOwnDomain()) === true ? 'disabled' : 'no login' }
  if (!seen.ok && seen.status !== 113) return { has: 'unknown' }
  const off = launchdOff()
  if (off === true) return { has: 'disabled' }
  if (seen.ok) return { has: 'loaded', state: /state = (\w+)/.exec(seen.out)?.[1] ?? 'loaded' }
  return { has: off === false ? 'not loaded' : 'unknown' }
}

/**
 * Whether launchd starts the agent by itself: it holds it, or it will read the definition at
 * the person's next login at the screen, where there is none now. Where launchd could not be
 * asked, or what it answered is not known, the definition's file is what there is to go by.
 */
const launchdStarts = (has: ReturnType<typeof launchdHas>['has'] = launchdHas().has): boolean => has === 'loaded' || has === 'no login' || has === 'unknown'

/**
 * A load that launchd refused, with why where that could be told. `launchctl bootstrap` prints
 * one line, "Bootstrap failed: 5: Input/output error", for an agent that is loaded already, a
 * label that is switched off, a file that is no property list and a file that others may write,
 * so launchd is asked which it was. What this says is for a person to read: it names the
 * definition's file, and is never written to a log.
 */
export class LaunchdRefused extends Error {
  constructor(
    message: string,
    /** `disabled`, `unreadable`, `invalid`, or `unknown` where only what `launchctl` printed is known. */
    readonly why: 'disabled' | 'unreadable' | 'invalid' | 'unknown',
  ) {
    super(message)
    this.name = 'LaunchdRefused'
  }
}

/**
 * A load that could not be tried, because the person has no login at the Mac's own screen. It is
 * no refusal: the definition waits for the next login there, which starts It unless the label is
 * switched off.
 */
class LaunchdWaits extends Error {}
/** What is said where there is no login at the Mac's own screen. A definition no login could load is said to be that, as where launchd refused it. */
function noLogin(): Error {
  const wrong = notAList()
  if (wrong) return wrong
  const now = 'macOS loads a background service only for someone who is logged in at the Mac’s own screen, and you are not.'
  return new LaunchdWaits(
    launchdOff(launchdOwnDomain()) === true
      ? `${now} It is also switched off for your account, so it would not start by itself when you next log in there. Log in there, turn it on in System Settings, under General and then Login Items, and run \`it setup\` again.`
      : `${now} Its definition is kept, so It starts by itself when you next log in there.`,
  )
}

/** What is said of a definition that is not a property list. Nothing where it is one, or where that could not be asked. */
function notAList(): LaunchdRefused | undefined {
  // `plutil -lint` ends well and says OK of a property list, and otherwise says what is wrong with it after the file's name
  const lint = run('plutil', ['-lint', plistPath()], ASKED_MS)
  if (lint.status !== 1 || !lint.out) return undefined
  const wrong = lint.out
    .split('\n')[0]!
    .replace(plistPath(), '')
    .replace(/^:\s*/, '')
    .replace(/^\((.*)\)$/, '$1')
    .trim()
  return new LaunchdRefused(
    `launchd would not load its definition, ${plistPath()}, which is not a valid property list${wrong ? ` (${wrong})` : ''}. \`plutil -lint\` on the file says where it is wrong. \`it setup\` writes the file from the settings of the terminal it is run in, its PATH among them, so the fault is in one of those: put it right and run \`it setup\` again.`,
    'invalid',
  )
}

/** Why launchd would not load the definition it was just given, asked of launchd and of the file. */
function launchdRefusal(loading: Ran): Error {
  const printed = `loading the agent failed: ${loading.out || loading.why}`
  if (noDomain(loading)) return noLogin()
  // Only a label that launchd plainly says is switched off is said to be: anything else it answers goes on to the file, and then to what `launchctl` printed
  if (launchdOff() === true)
    return new LaunchdRefused(
      `macOS has It’s background service switched off for your account, so launchd would not load it. Turn it on again in System Settings, under General and then Login Items, or with \`launchctl enable ${launchdTarget()}\`, and run \`it setup\` again. If another tool manages what starts on this Mac, It has to be allowed there.`,
      'disabled',
    )
  try {
    readFileSync(plistPath())
  } catch (err) {
    return new LaunchdRefused(
      `launchd would not load its definition, ${plistPath()}, and It cannot read that file itself (${(err as NodeJS.ErrnoException).code ?? 'it could not be opened'}). Make the file yours to read, or move it away, and run \`it setup\` again.`,
      'unreadable',
    )
  }
  return notAList() ?? new LaunchdRefused(printed, 'unknown')
}

/** A failed question is not proof of absence. launchctl returns 113 when the job is gone. */
export function waitForLaunchdUnload(forMs = STOP_MS): void {
  const until = Date.now() + forMs
  for (;;) {
    const left = until - Date.now()
    if (left <= 0) throw new Error('The earlier agent is still unloading. Its definition was kept. Run `it service install` once it has stopped.')
    const seen = run('launchctl', ['print', `${launchdDomain()}/${LABEL}`], Math.min(ASKED_MS, left))
    if (!seen.ok && seen.status === 113) return
    // With no login at the screen there is no earlier agent to wait for, and no asking again that would help
    if (noDomain(seen)) throw noLogin()
    if (!seen.ok) throw new Error('launchd could not confirm that the earlier agent has unloaded. Its definition was kept. Run `it service install` again.')
    sleep(Math.min(200, Math.max(0, until - Date.now())))
  }
}

// A machine has one background service, and it belongs to the It folder it was set up from:
// taking It out of another folder (a second one kept elsewhere, a test) never takes the service
// away from the one that owns it. What is registered names its folder's log file, which is how
// it is told whose it is. The name is looked for as the definition's writer wrote it, as one
// whole word, or resolved to the same real folder when setup used a symlink. A percent sign or
// an ampersand in it is not written there as itself. On Windows the task is asked for its own action, which
// names the folder it is started in: a launcher left in a folder says only that the folder once
// registered the task, and another folder may have registered it since. Where Windows could not
// be asked, that is thrown, with why: see `installedHereOr` for a caller that can go on without.
//
// On macOS the definition naming this folder is not yet the service being registered: launchd
// is asked as well. A definition that launchd refused starts nothing, and one whose label is
// switched off is not loaded at the next login, though an agent loaded before may run on until
// then: neither is a registration. One that launchd has had no chance
// to load, because the person has no login at the Mac's own screen, as over SSH, is read at
// their next login there, and is one, unless launchd says that its label is switched off,
// which it stays across logins. Whatever launchd answers that is not known leaves the
// definition to say, as it does where launchd cannot be asked.
export function installedHere(): boolean {
  return definedHere() && (process.platform !== 'darwin' || launchdStarts())
}

/**
 * Whether the service this machine has a definition of is this folder's, whatever the system
 * makes of the definition: see `definedFor`. On Windows the task is asked, and where it could
 * not be asked that is thrown.
 */
function definedHere(): boolean {
  if (process.platform === 'win32') {
    const registered = windowsRegisteredFor()
    return registered !== null && sameWindowsFolder(registered, home())
  }
  const [registered, named] =
    process.platform === 'linux'
      ? [unitPath(), systemdQuote(logFile(), true)]
      : process.platform === 'darwin'
        ? [plistPath(), `<string>${xml(logFile())}</string>`]
        : [null, '']
  if (!registered) return false
  try {
    const definition = readFileSync(registered, 'utf8')
    if (definition.includes(named)) return true
    let log: string
    if (process.platform === 'linux') {
      const token = /^ExecStart=.* "--log" ("(?:\\.|[^"\\])*")\s*$/m.exec(definition)?.[1]
      if (!token) return false
      log = (JSON.parse(token) as string).replaceAll('%%', '%').replaceAll('$$', '$')
      if (systemdQuote(log, true) !== token) return false
    } else {
      const args = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(definition)?.[1]
      const token = args && /<string>--log<\/string>\s*<string>([^<]*)<\/string>\s*$/.exec(args)?.[1]
      if (!token) return false
      log = token.replace(/&(amp|lt|gt);/g, (_, name: string) => ({ amp: '&', lt: '<', gt: '>' })[name]!)
      if (xml(log) !== token) return false
    }
    if (!path.isAbsolute(log) || path.basename(log) !== 'it.log' || path.basename(path.dirname(log)) !== 'logs') return false
    return realpathSync(path.dirname(path.dirname(log))) === realpathSync(home())
  } catch {
    return false
  }
}

/**
 * Whether this folder's service is registered, as `installedHere` says, or `unknown` where the
 * system could not be asked, which is only ever so on Windows: the caller says what it goes by
 * then, which is never that there is no service.
 */
export function installedHereOr<T>(unknown: T): boolean | T {
  try {
    return installedHere()
  } catch {
    return unknown
  }
}

/**
 * The settings a definition gives the service, read back out of it as its writer put them in.
 * Each of the three writes some characters as more than themselves, and what each did is undone
 * here. Nothing for a system It registers no service with.
 */
export function given(definition: string, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const out: Record<string, string> = {}
  if (platform === 'linux')
    for (const [, said] of definition.matchAll(/^Environment="(.*)"$/gm)) {
      const setting = said!.replace(/%%/g, '%').replace(/\\(.)/g, '$1')
      if (setting.indexOf('=') > 0) out[setting.slice(0, setting.indexOf('='))] = setting.slice(setting.indexOf('=') + 1)
    }
  else if (platform === 'darwin') {
    const plain = (v: string) => v.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    const settings = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(definition)?.[1] ?? ''
    for (const [, name, value] of settings.matchAll(/^\s*<key>(.+?)<\/key><string>(.*)<\/string>$/gm)) out[plain(name!)] = plain(value!)
  } else if (platform === 'win32')
    for (const [, name, value] of definition.matchAll(/^set ([^=\r\n]+)=(.*?)\r?$/gm)) out[name!] = value!.replace(/%%/g, '%').replace(/\^(.)/g, '$1')
  return out
}

/**
 * What the service that is registered for this folder was given when it was registered, less
 * its PATH, which is each shell's own to give. Nothing where no service is registered for this
 * folder, or its definition cannot be read.
 */
export function kept(): Record<string, string> {
  const file =
    process.platform === 'linux' ? unitPath() : process.platform === 'darwin' ? plistPath() : process.platform === 'win32' ? windowsLauncherFile() : null
  // Where Windows cannot be asked whose the task is, this folder's own launcher is what there is to go by.
  // A definition the system would not take holds what this folder's service was given all the same
  let here = true
  try {
    here = definedHere()
  } catch {}
  if (!file || !here) return {}
  try {
    const { PATH: _path, ...rest } = given(readFileSync(file, 'utf8'))
    return rest
  } catch {
    return {}
  }
}

/**
 * The environment for a setup that registers this folder's service again without a person
 * having asked for it to be set up anew, as the one an upgrade runs does. A setting that only
 * the shell of the day it was first registered named, such as another port, is in the
 * definition and nowhere else: left out here, the definition written next would lack it, and
 * the service would come back at another address. What this shell names itself is what it says.
 */
export const againWith = (own: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => ({ ...kept(), ...own })

/**
 * Whose the service is that this machine has a definition of: this folder's, another folder's,
 * or nobody's where there is no definition. That is one thing, and whether the system starts
 * the service by itself is another: a definition the system has not taken, or has been told
 * to leave alone, is still the folder's it names, and only that folder takes it away.
 */
export function definedFor(): 'this folder' | 'another folder' | 'none' {
  if (process.platform === 'win32') {
    const registered = windowsRegisteredFor()
    return registered === null ? 'none' : sameWindowsFolder(registered, home()) ? 'this folder' : 'another folder'
  }
  const definition = process.platform === 'linux' ? unitPath() : process.platform === 'darwin' ? plistPath() : null
  if (!definition || !existsSync(definition)) return 'none'
  return definedHere() ? 'this folder' : 'another folder'
}

/**
 * Whose the service is, as `definedFor` says, or `unknown` where the system could not be asked,
 * which is only ever so on Windows. Taking a service away goes on then: on Windows the removal
 * takes away only a task that is started in this folder, and says why where it cannot.
 */
export function definedForOr<T>(unknown: T): ReturnType<typeof definedFor> | T {
  try {
    return definedFor()
  } catch {
    return unknown
  }
}

/**
 * Whether systemd has this user's service down to be started by itself, which is what enabling
 * it does. The definition's file being there does not say so: it is written before systemd is
 * asked to take it, and stays where systemd would not.
 */
const enabled = (): boolean => {
  const asked = run('systemctl', ['--user', 'is-enabled', `${NAME}.service`], ASKED_MS)
  return asked.ok && asked.out.split('\n')[0] === 'enabled'
}
/** How long what systemd or launchd said of the service is gone by before it is asked again. */
const ENABLED_FOR_MS = 60_000
let enabledWhen: { file: string; at: number; enabled: boolean } | undefined

/**
 * Whether It is registered with the system to start by itself from this folder, as the running
 * service says it of itself.
 *
 * The definition on the disk says which folder the service is for. It is not what makes the
 * system start the service: systemd starts what was enabled, and launchd what it holds or will
 * read at the next login, and neither a definition it refused nor one whose label is switched
 * off. So the system is asked. The service asks often, and asking starts a program, so what
 * the system said is gone by for a minute, and only for as long as the definition's file is
 * the one it was said of: whatever registers the service or takes it away writes or removes
 * that file.
 *
 * On Windows only the task can say, and asking it starts a PowerShell. Nothing registers or
 * removes the task there without first asking this folder's service to stop, so there it is
 * asked once and the answer is kept for as long as the service runs. `it status` goes by that
 * answer as well, where nothing has changed the task since (`toldBefore`).
 */
export function startsByItself(): boolean {
  if (process.platform === 'win32') {
    // An answer is kept. A question that failed is not one, says why in its note, and is asked again next time
    if (!onWindows) {
      const files = taskFiles()
      const said = windowsStatus()
      if (said.note === undefined) onWindows = toHandOn(said, files)
    }
    return onWindows?.said.registered ?? false
  }
  if (!definedHere()) return false
  if (process.platform !== 'linux' && process.platform !== 'darwin') return true
  const linux = process.platform === 'linux'
  let file = ''
  try {
    const seen = statSync(linux ? unitPath() : plistPath())
    file = `${seen.ino}:${seen.size}:${seen.mtimeMs}`
  } catch {
    return false
  }
  if (enabledWhen?.file !== file || Date.now() - enabledWhen.at >= ENABLED_FOR_MS)
    enabledWhen = { file, at: Date.now(), enabled: linux ? enabled() : launchdStarts() }
  return enabledWhen.enabled
}
/** What Windows said of this folder's task, and the files it keeps such tasks in as they were just before (`taskFiles`), where that could be told. */
interface OnWindows {
  said: ServiceStatus
  files?: string
}
let onWindows: OnWindows | undefined
/**
 * What is kept of an answer, with the files where a command may go by it. Whether a task runs is
 * in no file. Of a service that the task runs it is known all the same: that ends with its task
 * (see `serve/task.ts`). One that was started by hand beside a task does not see the task
 * started, so a command then asks Windows itself.
 */
export const toHandOn = (said: ServiceStatus, files: string | undefined, byTask = supervised()): OnWindows => ({
  said,
  ...(files !== undefined && (byTask || !said.registered) ? { files } : {}),
})
/** That, for a command that asks this service how it stands: starting PowerShell again to be told the same is most of what `it status` would take. Nothing where it has not been asked, or not away from Windows. */
export const askedOfWindows = (): OnWindows | undefined => onWindows

/**
 * Which file Windows keeps the account's own task in, and which a task of the name an earlier It
 * gave it, each by what changes when it does: a task that is made, changed, switched off or taken
 * away, by whatever program, is another file or none. Undefined where that cannot be told, as
 * where this account may not look.
 */
export function taskFiles(sid = ownSid(), folder = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'Tasks')): string | undefined {
  if (!sid) return undefined
  try {
    // Without the folder, that a file is not in it would say nothing
    if (!statSync(folder).isDirectory()) return undefined
    return [`it-${sid}`, 'it']
      .map((name) => {
        const seen = statSync(path.join(folder, name), { bigint: true, throwIfNoEntry: false })
        return seen ? `${seen.ino}:${seen.size}:${seen.mtimeNs}` : 'none'
      })
      .join(' ')
  } catch {
    return undefined
  }
}
/**
 * What the running service was told of this folder's task (`askedOfWindows`), where it holds yet:
 * the files are as they were then, and there is one of the account's own task just where it was
 * told of a task. Undefined otherwise, and Windows is then asked.
 */
export function toldBefore(told: unknown, files: string | undefined = taskFiles()): ServiceStatus | undefined {
  const { said, files: then } = (told ?? {}) as { said?: Partial<ServiceStatus>; files?: unknown }
  if (files === undefined || then !== files) return undefined
  if (typeof said?.registered !== 'boolean' || typeof said.state !== 'string' || typeof said.where !== 'string') return undefined
  if ((said.state === 'not registered') !== files.startsWith('none ')) return undefined
  return { registered: said.registered, state: said.state, where: said.where }
}

/**
 * Whether systemd's services for this person can be reached from here. They cannot in a
 * container, or in a session that has no bus of its own, and there nothing registers It to
 * start by itself. True on any system but Linux, where this is not how it is asked.
 */
/** A note that It is what made this account stay after logout, kept in It's folder. */
const lingerNote = () => path.join(home(), 'linger-by-it')

/** The note It writes is an empty regular file. A changed file or a link is the person's. */
function ownsLingerNote(folder: string): boolean {
  const stat = lstatSync(path.join(folder, 'linger-by-it'), { throwIfNoEntry: false })
  return !!stat?.isFile() && stat.size === 0
}

/** The folder named by the exact log argument the systemd definition writer emits. */
function systemdHome(definition: string): string | undefined {
  const token = /^ExecStart=.* "--log" ("(?:\\.|[^"\\])*")\s*$/m.exec(definition)?.[1]
  if (!token) return undefined
  try {
    const log = (JSON.parse(token) as string).replaceAll('%%', '%').replaceAll('$$', '$')
    if (systemdQuote(log, true) !== token || !path.isAbsolute(log) || path.basename(log) !== 'it.log' || path.basename(path.dirname(log)) !== 'logs')
      return undefined
    return path.dirname(path.dirname(log))
  } catch {
    return undefined
  }
}

/** Keep the evidence of who enabled lingering with the service, without changing the account setting. */
function moveLingerNote(from: string, to: string): void {
  try {
    const source = realpathSync(from)
    const destination = realpathSync(to)
    if (source === destination || !ownsLingerNote(source)) return
    const target = path.join(destination, 'linger-by-it')
    if (!lstatSync(target, { throwIfNoEntry: false })) writeFileSync(target, '', { flag: 'wx', mode: 0o600 })
    if (ownsLingerNote(destination)) rmSync(path.join(source, 'linger-by-it'))
  } catch {
    // A failed transfer keeps the original note for another attempt.
  }
}

/** Older versions could move the service without its linger note. Removing the earlier home repairs that handover. */
export function passLingerToRegisteredService(): void {
  if (process.platform !== 'linux') return
  try {
    const registered = systemdHome(readFileSync(unitPath(), 'utf8'))
    if (registered) moveLingerNote(home(), registered)
  } catch {}
}

export function reachable(): boolean {
  if (process.platform !== 'linux') return true
  const asked = run('systemctl', ['--user', 'show-environment'], ASKED_MS)
  return asked.ok
}

/**
 * Writes what the system is to start It by, whole or not at all: under another name first,
 * with every byte on the disk, and then given its name in one step. A disk that fills while
 * the definition is being written leaves the one that was there, and never a part of a new
 * one, which the system would read at the next start.
 */
export function writeDefinition(file: string, text: string): void {
  // One that says already what is to be written is left as it is. It is most of the time, as
  // when a newer It is set up over an older one, and then nothing is put in its place at all:
  // on Windows that is refused for as long as another program has either file open, which a
  // program that looks into every new file does to a script that has just been written
  try {
    if (readFileSync(file, 'utf8') === text) return
  } catch {}
  const part = `${file}.${process.pid}.part`
  try {
    writeFlushed(part, text)
    if (process.platform !== 'win32') chmodSync(part, 0o644)
    rename(part, file)
  } finally {
    rmSync(part, { force: true })
  }
}

export function install(): ServiceStatus {
  mkdirSync(path.dirname(logFile()), { recursive: true, mode: 0o700 })
  const cmd = command()
  const env = environment()
  // Registration is an explicit request to retry, including after an unchanged failed start.
  resetStartup()
  // The service is started by the system, with nothing of this shell: a shell that says It is
  // not to look for a newer version says so to the service by the file `it updates off` makes,
  // which `it updates on` takes away again
  if (watched().because === 'IT_UPDATE_CHECK') watch(false)
  if (process.platform === 'linux') {
    // Where systemd keeps no services for this person (a container, some remote logins), that
    // is said in words, before anything is written: nothing It could put on the disk would
    // make it start by itself there, and a definition left behind would only say that it does
    if (!reachable())
      throw new Error(
        'this machine has no systemd for your account that can be reached from here, as in a container or over some remote logins, so nothing can start It by itself',
      )
    const before = existsSync(unitPath()) ? readFileSync(unitPath(), 'utf8') : null
    mkdirSync(path.dirname(unitPath()), { recursive: true })
    writeDefinition(unitPath(), systemdUnit(cmd, env))
    try {
      must('systemctl', ['--user', 'daemon-reload'], 'reloading systemd')
      must('systemctl', ['--user', 'enable', `${NAME}.service`], 'enabling the service')
      must('systemctl', ['--user', 'restart', `${NAME}.service`], 'starting the service')
    } catch (err) {
      // What was written is taken back, so that the definition's file says what is so, and
      // systemd is told, so that what it holds is what the file says
      try {
        if (before === null) rmSync(unitPath(), { force: true })
        else writeDefinition(unitPath(), before)
      } catch {}
      run('systemctl', ['--user', 'daemon-reload'])
      throw err
    }
    // Without this the service stops when the person logs out, which on a server is always.
    // Whether the account already stayed after logout is asked first: where It is what
    // turned that on, taking It off the machine turns it off again, and where the person
    // had it so for reasons of their own, it is left as they had it. It is It's doing only
    // where the system said that the account did not stay, and then let It turn that on. A
    // system that would not say may have had it on for the person's other services, and one
    // that refused It has it on, if ever, by someone else's hand. Refused where the system said
    // the account stays already, as where an administrator has it so, It does not stop at
    // logout, and nothing is said of it.
    const asked = run('loginctl', ['show-user', os.userInfo().username, '--property=Linger'], ASKED_MS)
    const stayedNot = asked.ok && /^Linger=no$/m.test(asked.out)
    const stayed = asked.ok && /^Linger=yes$/m.test(asked.out)
    if (!run('loginctl', ['enable-linger', os.userInfo().username]).ok && !stayed) {
      const now = status()
      return {
        ...now,
        note: ['It will stop when you log out of this machine: `loginctl enable-linger` was refused. Ask whoever runs the machine to allow it.', now.note]
          .filter(Boolean)
          .join(' '),
      }
    }
    try {
      if (stayedNot && !existsSync(lingerNote())) writeFileSync(lingerNote(), '', { mode: 0o600 })
      const previous = before === null ? undefined : systemdHome(before)
      if (previous) moveLingerNote(previous, home())
    } catch {}
  } else if (process.platform === 'darwin') {
    const before = existsSync(plistPath()) ? readFileSync(plistPath(), 'utf8') : null
    mkdirSync(path.dirname(plistPath()), { recursive: true })
    // The definition is written before the service that is running is taken out of launchd.
    // launchd reads a definition only when it is given one, so writing it changes nothing of
    // what runs, and where it cannot be written, as on a disk that is full, the service that
    // was running goes on running under the definition that is still there
    writeDefinition(plistPath(), launchdPlist(cmd, env))
    const unloaded = run('launchctl', ['bootout', `${launchdDomain()}/${LABEL}`]).ok
    let absent = false
    try {
      waitForLaunchdUnload()
      absent = true
      const loading = run('launchctl', ['bootstrap', launchdDomain(), plistPath()])
      // launchd prints one line for every cause, so it is asked why, while the definition it
      // refused is still the one on the disk
      if (!loading.ok) throw launchdRefusal(loading)
    } catch (err) {
      // A failed replacement gives the earlier definition back to launchd. Where no agent
      // was loaded, the definition is only put back. One that
      // launchd refused is kept too, where there was none before it: with its label switched
      // off, it is what the person turns on again, and `installedHere` asks launchd, so that
      // the file alone never passes for a registration. With no login at the screen launchd
      // refused nothing, so the new one is what stays for the next login, whatever was there.
      if (before !== null && !(err instanceof LaunchdWaits)) {
        try {
          writeDefinition(plistPath(), before)
          if (unloaded && absent) must('launchctl', ['bootstrap', launchdDomain(), plistPath()], 'restoring the earlier agent')
        } catch (recovery) {
          const both = `${(err as Error).message}${/[.!?]$/.test((err as Error).message) ? ' And' : ';'} ${(recovery as Error).message}`
          throw err instanceof LaunchdRefused ? new LaunchdRefused(both, err.why) : new Error(both)
        }
      }
      throw err
    }
  } else if (process.platform === 'win32') {
    // Windows ends a task's programs outright, with no word to the service that it is to
    // close its door and stop its backend program in its turn. So the service that is running
    // is asked to stop, and waited for, before either task is touched: this folder's, the
    // account task's, and the owned legacy task's, which may each name a different folder.
    const folders = windowsRegisteredFolders()
    if (!folders.some((folder) => sameWindowsFolder(folder, home()))) folders.push(home())
    for (const folder of folders) askToStop(folder)
    mkdirSync(path.dirname(windowsLauncherFile()), { recursive: true })
    writeDefinition(windowsLauncherFile(), windowsLauncher(cmd, env))
    const r = powershell(windowsScript(path.dirname(windowsLauncherFile()), path.basename(windowsLauncherFile())))
    if (!r.ok) throw new Error(`registering the task failed: ${r.why}`)
  } else {
    throw new Error(`It cannot register a background service on ${process.platform}. Run \`it serve\` under your own supervisor.`)
  }
  return status()
}

/**
 * Takes the service away from the system. On Windows the service that is running is asked to
 * stop first and waited for, for as long as `patience` says: while it has not stopped, its
 * task is neither ended nor taken away, and that is said. On macOS launchd asks it, and says
 * so at once while the service is still stopping: it is waited for as long, and its definition
 * is kept until launchd holds it no more. Where that takes more than a few seconds, `slow` is
 * called once, for a person who would otherwise see nothing happen.
 */
export function uninstall(patience = STOP_MS, slow: () => void = () => {}): void {
  if (process.platform === 'linux') {
    // Where there is a definition, the service is stopped before the definition goes. Where
    // it could not be stopped, or could not be asked, the definition stays and that is said:
    // taken away regardless, It would be said to be stopped while it went on running, with
    // nothing left to stop it by.
    if (existsSync(unitPath())) {
      const stopped = run('systemctl', ['--user', 'disable', '--now', `${NAME}.service`])
      if (!stopped.ok && (!reachable() || run('systemctl', ['--user', 'is-active', '--quiet', `${NAME}.service`]).ok))
        throw new Error(
          `the background service could not be stopped${stopped.out ? ` (${stopped.out.split('\n')[0]})` : ''}, so its definition was left where it is. Run this again from a session of your own on this machine, or stop it with \`systemctl --user stop ${NAME}\``,
        )
    }
    rmSync(unitPath(), { force: true })
    run('systemctl', ['--user', 'daemon-reload'])
    // The account stays after logout only because It asked for that: it stops doing so
    if (ownsLingerNote(home())) {
      run('loginctl', ['disable-linger', os.userInfo().username])
      rmSync(lingerNote(), { force: true })
    }
  } else if (process.platform === 'darwin') {
    const defined = existsSync(plistPath())
    const out = run('launchctl', ['bootout', launchdTarget()])
    // Asked to stop, or stopping already (36, "Operation now in progress"), it is waited for.
    // Any other refusal is one that waiting does not change, and is looked at again only for a moment
    const stopping = out.ok || out.status === 36
    const most = stopping ? patience : Math.min(patience, 3000)
    let said = false
    for (const began = Date.now(); (defined || !out.ok) && run('launchctl', ['print', launchdTarget()]).ok; sleep(200)) {
      const waited = Date.now() - began
      // Still loaded once it has been waited for: its definition stays, and that is said
      if (waited >= most)
        throw new Error(
          stopping
            ? 'the background service was asked to stop and is still stopping, so its definition was left where it is. Run this again once it has stopped'
            : `the background service could not be stopped${out.out ? ` (${out.out.split('\n')[0]})` : ''}, so its definition was left where it is`,
        )
      if (said || waited < 3000) continue
      said = true
      slow()
    }
    rmSync(plistPath(), { force: true })
  } else if (process.platform === 'win32') {
    // The service is asked to stop and waited for first, as before its task is replaced
    askToStop(home(), patience)
    // A task that is not there is none to take away, and says nothing, and neither does one
    // that is not this folder's, which is left alone. One that is still there after it was
    // asked to go, which is what a refusal leaves, is said as that: and so is a Windows that
    // could not be asked at all
    const out = powershell(windowsRemoval(path.dirname(windowsLauncherFile())))
    // What it starts stays where it is then: taken away, the task that is still there would start nothing at the next sign-in, with no word of why
    if (!out.ok) throw new Error(`the background task could not be taken away (${out.why.split('\n')[0]}), so what it starts was left where it is`)
    rmSync(windowsLauncherFile(), { force: true })
  }
}

/**
 * How the system has the service: whether it is registered there to be started by itself, and
 * what state the system says it is in. On Linux the service is registered when systemd says it
 * is enabled, and not by its definition's file alone, which is there from before systemd was
 * asked to take it. On macOS it is registered when launchd holds the agent, or has had no login
 * of the person's at the screen to load it in and reads the definition at the next one: a
 * definition that launchd refused is none, and nor is one whose label is switched off, even
 * where launchd holds it still and it runs, or where there is no login for it to be loaded in:
 * `state` then says `disabled`, which is why. Where what launchd answered is not known, the
 * definition's file is the registration, and `state` says `not loaded` unless launchd holds
 * the agent. `told` is what a running service of this folder was told by Windows, which is gone
 * by where it holds yet (`toldBefore`).
 */
export function status(told?: unknown): ServiceStatus {
  const system = systemStatus(told)
  const startup = startupStatus()
  // Inside WSL, what Windows does with the Linux It runs in is said beside a service that starts
  // by itself, and not beside one whose starting was stopped after it failed: opening a window
  // would not bring that one back, and what is said of its startup says what would
  const wsl = system.registered && process.platform === 'linux' && inWsl() && !startup?.paused ? { note: wslSaid() } : {}
  return { ...system, ...wsl, ...(startup ? { startup } : {}) }
}

function systemStatus(told: unknown): ServiceStatus {
  // A machine has one definition. Where it is another folder's, the service it speaks of runs
  // that folder's It: of this one, nothing is registered, however that other stands. On Windows
  // an account may have two tasks, and each is asked which folder it is started in
  if (process.platform !== 'win32' && definedFor() === 'another folder')
    return { registered: false, state: 'not installed', where: process.platform === 'darwin' ? plistPath() : unitPath() }
  if (process.platform === 'linux') {
    const r = run('systemctl', ['--user', 'is-active', `${NAME}.service`], ASKED_MS)
    const registered = existsSync(unitPath()) && enabled()
    return { registered, state: r.out.split('\n')[0] || 'unknown', where: unitPath() }
  }
  if (process.platform === 'darwin') {
    const { has, state } = launchdHas()
    return { registered: existsSync(plistPath()) && launchdStarts(has), state: state ?? (has === 'disabled' ? 'disabled' : 'not loaded'), where: plistPath() }
  }
  if (process.platform === 'win32') return (told ? toldBefore(told) : undefined) ?? windowsStatus()
  return { registered: false, state: 'unsupported', where: home() }
}

/**
 * How Windows has this folder's task. Of the account's own task and an owned legacy task, the
 * one that is this folder's is the one started in this folder's `bin`, where its launcher is:
 * the task runs the launcher it finds there, and nothing else. A task of the account's that is
 * started in another folder runs that folder's It, and of this one nothing is registered, as a
 * definition another folder wrote says on Linux and macOS. The folder is asked for as the bytes
 * of its name in UTF-8, written in base64, as it is when the folders are read for installing.
 */
export function windowsStatus(ask: (script: string) => Asked = powershellAsked): ServiceStatus {
  const asked = ask(`${windowsTask()}
foreach ($owned in @($task, $legacy)) {
  if ($owned) { $owned.TaskName + ' ' + $owned.State + ' ' + [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes([string]$owned.Actions[0].WorkingDirectory)) }
}`)
  const where = 'Scheduled Task for this Windows account'
  // A question that failed says nothing of whether there is a task, and is said as that
  if (!asked.ok)
    return { registered: false, state: 'unknown', where, note: `Windows could not be asked about this account's scheduled tasks: ${whyNot(asked)}` }
  const tasks = asked.out
    .split(/\r?\n/)
    .map((line) => line.trim().split(' '))
    .filter(([name]) => name)
  if (!tasks.length) return { registered: false, state: 'not registered', where }
  const launchers = path.dirname(windowsLauncherFile())
  const ours = tasks.find(([, , said]) => {
    const folder = said && /^[A-Za-z0-9+/]+={0,2}$/.test(said) ? Buffer.from(said, 'base64').toString('utf8') : ''
    return path.win32.isAbsolute(folder) && sameWindowsFolder(folder, launchers)
  })
  if (!ours) return { registered: false, state: 'not installed', where }
  const [name, state] = ours
  return { registered: true, state: state || 'unknown', where: `Scheduled Task "${name}"` }
}
