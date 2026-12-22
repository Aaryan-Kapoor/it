// How a browser is spoken to over two pipes on Windows. Chrome and Edge take descriptors 3 and 4
// there as the handles of two pipes they are named (`--remote-debugging-io-pipes`), and Bun, which
// the standalone program runs under, neither gives a child such pipes that can be written to nor
// closes them only once (offline.ts). So PowerShell, which every Windows has, makes the two pipes,
// starts the browser with them, and passes on what goes over its own input and output, which are
// ordinary ones. It ends with either, and the browser with it. Nothing listens on a port.
import { spawn } from 'node:child_process'
import path from 'node:path'

const pipes = `
$ErrorActionPreference = 'Stop'
$to = [IO.Pipes.AnonymousPipeServerStream]::new('Out','Inheritable')
$from = [IO.Pipes.AnonymousPipeServerStream]::new('In','Inheritable')
$start = [Diagnostics.ProcessStartInfo]::new()
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.FileName = $env:IT_DRAW_PROGRAM
$start.Arguments = $env:IT_DRAW_ARGS + ' --remote-debugging-io-pipes=' + $to.GetClientHandleAsString() + ',' + $from.GetClientHandleAsString()
$start.EnvironmentVariables.Remove('IT_DRAW_PROGRAM')
$start.EnvironmentVariables.Remove('IT_DRAW_ARGS')
$start.RedirectStandardInput = $true
$start.RedirectStandardOutput = $true
$browser = [Diagnostics.Process]::Start($start)
try {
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

export function windowsPictures(program: string, args: string[], env: NodeJS.ProcessEnv) {
  const shell = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return spawn(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(pipes, 'utf16le').toString('base64')], {
    windowsHide: true,
    env: { ...env, IT_DRAW_PROGRAM: program, IT_DRAW_ARGS: args.map((arg) => `"${arg}"`).join(' ') },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
}
