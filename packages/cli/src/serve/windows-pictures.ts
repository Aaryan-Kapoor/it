// How a browser is spoken to over two pipes on Windows. Chrome and Edge take descriptors 3 and 4
// there as the handles of two pipes they are named (`--remote-debugging-io-pipes`), and Bun, which
// the standalone program runs under, neither gives a child such pipes that can be written to nor
// closes them only once (offline.ts). So PowerShell, which every Windows has, makes the two pipes,
// starts the browser with them, and passes on what goes over its own input and output, which are
// ordinary ones. It ends with either, and the browser with it. Nothing listens on a port.
//
// PowerShell takes long to come up on a busy computer, and many times as long below the priority of
// what else runs. So it comes up at the usual one, and puts itself below only then, before it starts
// the browser, which takes that from it. It says how far it has come where a program writes its
// errors, so that a start that is given up can say what it waited for, and names the browser. The
// browser writes there too, so each such line has a mark in it that is made for that one start,
// and that PowerShell is given and the browser is not: a line without it is not PowerShell's.
import { spawn } from 'node:child_process'
import path from 'node:path'

const pipes = `
$ErrorActionPreference = 'Stop'
$mark = $env:IT_DRAW_MARK
[Console]::Error.WriteLine("$mark up $mark")
[Diagnostics.Process]::GetCurrentProcess().PriorityClass = 'BelowNormal'
$to = [IO.Pipes.AnonymousPipeServerStream]::new('Out','Inheritable')
$from = [IO.Pipes.AnonymousPipeServerStream]::new('In','Inheritable')
$start = [Diagnostics.ProcessStartInfo]::new()
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.FileName = $env:IT_DRAW_PROGRAM
$start.Arguments = $env:IT_DRAW_ARGS + ' --remote-debugging-io-pipes=' + $to.GetClientHandleAsString() + ',' + $from.GetClientHandleAsString()
$start.EnvironmentVariables.Remove('IT_DRAW_PROGRAM')
$start.EnvironmentVariables.Remove('IT_DRAW_ARGS')
$start.EnvironmentVariables.Remove('IT_DRAW_MARK')
$start.RedirectStandardInput = $true
$start.RedirectStandardOutput = $true
$browser = [Diagnostics.Process]::Start($start)
try {
  [Console]::Error.WriteLine("$mark started $($browser.Id) $mark")
  $to.DisposeLocalCopyOfClientHandle()
  $from.DisposeLocalCopyOfClientHandle()
  $browser.StandardInput.Close()
  $browser.BeginOutputReadLine()
  $send = [Console]::OpenStandardInput().CopyToAsync($to)
  $hear = $from.CopyToAsync([Console]::OpenStandardOutput())
  [void][Threading.Tasks.Task]::WaitAny([Threading.Tasks.Task[]]@($send,$hear))
} finally {
  $to.Dispose()
  $from.Dispose()
  if (!$browser.HasExited) { $browser.Kill() }
  [void]$browser.WaitForExit(1500)
}
`

/** How far a start has come, by the lines in what was written that have its mark, and the number of the browser once there is one. */
export function stepOf(told: string, mark: string): { at: string; browser: number | null } {
  const browser = Number(new RegExp(`${mark} started (\\d+) ${mark}`).exec(told)?.[1]) || null
  if (browser) return { at: 'it was started, and has not answered', browser }
  if (told.includes(`${mark} up ${mark}`)) return { at: 'Windows PowerShell, which starts it, had not started it yet', browser }
  return { at: 'Windows PowerShell, which starts it, had not come up yet', browser }
}

/** Starts the browser. `mark` is what PowerShell's own lines are known by: letters and digits that are used for this start alone. */
export function windowsPictures(program: string, args: string[], env: NodeJS.ProcessEnv, mark: string) {
  const shell = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return spawn(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(pipes, 'utf16le').toString('base64')], {
    windowsHide: true,
    env: { ...env, IT_DRAW_PROGRAM: program, IT_DRAW_ARGS: args.map((arg) => `"${arg}"`).join(' '), IT_DRAW_MARK: mark },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
}
