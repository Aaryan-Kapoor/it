# Runs a program that hears Ctrl-C, on Windows, whatever this was started by:
#
#   powershell.exe -File e2e/hears-ctrl-c.ps1 node e2e/stack.mjs
#
# A program can switch Ctrl-C off for itself, and every program it starts then begins with it off.
# Git's bash does so for what it starts on GitHub's machines. It is a switch of Windows' own, which
# neither Node nor a shell has a way to turn, so it is turned here, and the program started after.
$ErrorActionPreference = 'Stop'
$console = Add-Type -PassThru -Namespace ItE2e -Name Console -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);'
if (-not $console::SetConsoleCtrlHandler([IntPtr]::Zero, $false)) { throw 'Ctrl-C could not be switched on.' }
# As a list also where there is one word or none: a single word would be handed on letter by letter
$given = @($args | Select-Object -Skip 1)
& $args[0] @given
exit $LASTEXITCODE
