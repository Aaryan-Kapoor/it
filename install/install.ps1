# Installs It on your computer: one program, in ~\.it\bin.
#
#   irm https://github.com/Aaryan-Kapoor/it/releases/latest/download/install.ps1 | iex
#
# It downloads the program, checks it against the published checksum, and puts it in ~\.it\bin,
# with the license it comes under and the notices of what it includes in ~\.it. It needs
# Windows PowerShell 5.1 or a later PowerShell. It needs no administrator rights, and asks for
# none.
#
# What it installs goes in ~\.it, or in the folder IT_HOME names instead, and that folder is set
# so that only you, the system and its administrators can open it. Outside that folder it
# changes one thing: the program's folder is added to the PATH that Windows keeps for your own
# account, and to the PATH of the PowerShell this is run in, so that `it` typed there next is It.
#
# It downloads from It's releases on GitHub, at https://github.com/Aaryan-Kapoor/it/releases.
# The copy of this script published with a release downloads everything from that release, and
# the copy in the repository downloads the latest. IT_VERSION names another release by its tag,
# or latest for the newest. IT_INSTALL_BASE names another place to download from, laid out as
# GitHub lays out a repository's releases.
# IT_INSTALL_NO_PATH, set to anything, leaves your PATH alone.
# To join another computer, pass login and its arguments with:
#   & ([scriptblock]::Create((irm https://github.com/Aaryan-Kapoor/it/releases/latest/download/install.ps1))) login --url <address> --code <code>
#
# Run by a person in a console window, it shows a few short lines and then goes straight on to
# the setup, which the program leads. Run any other way (by a script, by an agent, with what it
# prints sent somewhere else) it says everything in whole sentences, sets nothing up, and ends
# with the command that does. IT_INSTALL_PLAIN, set to anything, asks for that in a window too.
#
# Everything runs inside a block of its own, so that running this as `irm ... | iex` leaves
# nothing behind in the session it was run from: no variable, no function, no changed setting.
# The one thing that stays is the small type it asks Windows about the processor through, since
# PowerShell cannot take a type away again.
& {
  # Arguments belong to this block, including when the script is invoked from downloaded text.
  $joining = @($args)
  if ($joining.Count -gt 0 -and $joining[0] -ne 'login') { throw 'The install script accepts only login followed by its arguments.' }
  $ErrorActionPreference = 'Stop'
  # A person at a console window is shown a few short lines, each with a mark, and is then led
  # through the setup by the program itself, as the script for macOS and Linux leads them.
  # Anywhere else everything is said in whole sentences, since whatever reads it there reads
  # words. An agent app may give the commands it runs a window, so one that names its
  # conversation is not taken for a person. And where what is typed does not come from the
  # window, the setup could not ask anything, so it is not begun.
  $agent = "$env:CLAUDE_CODE_SESSION_ID$env:CODEX_THREAD_ID$env:OPENCLAW_SESSION_ID$env:HERMES_SESSION_ID$env:OPENCODE_SESSION_ID$env:PI_SESSION_ID$env:IT_SESSION"
  $led = $false
  try { $led = $Host.Name -eq 'ConsoleHost' -and -not [Console]::IsOutputRedirected -and -not [Console]::IsInputRedirected -and -not $agent -and -not $env:IT_INSTALL_PLAIN } catch {}
  # The mark of a thing done: the one the program itself draws, where the window is one that
  # is known to have it, and elsewhere one that every font a console is set in has
  $tick = if ($env:WT_SESSION) { [string][char]0x2713 } else { [string][char]0x221A }
  function Write-Done($text) { Write-Host '  ' -NoNewline; Write-Host $tick -ForegroundColor Green -NoNewline; Write-Host " $text" }
  function Write-Mind($text) { Write-Host '  ' -NoNewline; Write-Host '!' -ForegroundColor Yellow -NoNewline; Write-Host " $text" }
  function Write-Quiet($text) { Write-Host "  $text" -ForegroundColor DarkGray }
  # Whether the line that says it is downloading is still the last thing in the window
  $open = $false
  # Whether the setup follows, once everything here is done and tidied away
  $then = $false
  # Whether a command typed as `it` in this window is found, which the setup says where it is not
  $onPath = '0'
  # Whether the window this was run from goes on with this PowerShell's own PATH once the script
  # ends: so it does where the script was piped into a PowerShell open in it, or run there by
  # name, and not where a PowerShell was started to run only this, with -File, -Command or
  # -EncodedCommand or with the script's own name, as cmd.exe starts one. A window that goes on
  # without this PowerShell keeps the PATH it had.
  $windowKeeps = $true
  try {
    $only = $false
    $stays = $false
    foreach ($word in @([Environment]::GetCommandLineArgs() | Select-Object -Skip 1)) {
      if ($word -match '^[-/](f|fi|fil|file|c|co|com|comm|comma|comman|command|cwa|commandwithargs|e|ec|en|enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand)$') { $only = $true }
      elseif ($word -match '^[-/]noe(x|xi|xit)?$') { $stays = $true }
      # A word that is no path, such as the text given to -Command, is not the script's name
      elseif ($PSCommandPath) { try { if ([IO.Path]::GetFileName($word) -eq [IO.Path]::GetFileName($PSCommandPath)) { $only = $true } } catch {} }
    }
    if ($only -and -not $stays) { $windowKeeps = $false }
  } catch {
    # Where the command line cannot be read, nothing is promised of this window
    $windowKeeps = $false
  }
  # The release this script belongs to. In the repository it names none. The copy published
  # with a release has that release's tag written here when the release is built, so that the
  # checksums and every file they vouch for come from the one release this script came from,
  # even when a newer release is published before or while it runs.
  $release = ''
  $usual = 'https://github.com/Aaryan-Kapoor/it/releases'
  $base = if ($env:IT_INSTALL_BASE) { $env:IT_INSTALL_BASE.TrimEnd('/') } else { $usual }
  $version = if ($env:IT_VERSION) { $env:IT_VERSION } elseif ($release) { $release } else { 'latest' }
  if ($version -notmatch '^[A-Za-z0-9._-]+$') { throw "IT_VERSION must be a release's tag." }
  $from = if ($version -eq 'latest') { "$base/latest/download" } else { "$base/download/$version" }
  # Only over https, and a redirect may only lead to https. The one exception is a base on this
  # machine itself, which is how the install is tested before anything is published: it must be
  # exactly this machine and a port, with nothing before it that could be read as a name and
  # password, it is not followed anywhere else, and it is asked directly, whatever proxy this
  # system is set to use: a proxy would carry what is asked of this machine off it, in the clear.
  $plain = $base -match '^http://(127\.0\.0\.1|localhost):[0-9]+(/|$)'
  if (-not $plain -and $base -notmatch '^https://') { throw 'IT_INSTALL_BASE must be an https address.' }
  if (-not $env:IT_HOME -and -not $env:USERPROFILE) { throw 'Neither USERPROFILE nor IT_HOME is set, so there is nowhere to install It.' }
  # A folder given as a relative path is taken from where this was run, as PowerShell knows it:
  # after a `cd`, that is not where Windows takes a relative path from
  $root = if ($env:IT_HOME) { [IO.Path]::GetFullPath([IO.Path]::Combine((Get-Location -PSProvider FileSystem).ProviderPath, $env:IT_HOME)) } else { Join-Path $env:USERPROFILE '.it' }
  $dir = Join-Path $root 'bin'
  $name = 'it-windows-x64.exe'
  $target = Join-Path $dir 'it.exe'
  $license = Join-Path $root 'LICENSE.md'
  $notices = Join-Path $root 'THIRD_PARTY_NOTICES.md'
  # The program is for an Intel or AMD processor that has SSE4.2 and POPCNT, which the runtime
  # inside it is built for, and the backend program needs no more. Windows says whether the
  # processor has SSE4.2 from Windows 10 version 2004 on, and every Intel or AMD processor that
  # has it has POPCNT. One without it is told so before anything is downloaded or made, and so is
  # one in a virtual machine that is not given it. A Windows on an ARM processor runs the program
  # through its own translation, and is not asked. Where Windows is older, or cannot be asked,
  # nothing is refused here, and the program is still started once before it is put in place.
  $lacking = $false
  try {
    if ([Environment]::OSVersion.Version.Build -ge 19041) {
      if (-not ('ItInstall.Processor' -as [type])) {
        Add-Type -Namespace ItInstall -Name Processor -MemberDefinition @'
[DllImport("kernel32.dll")] static extern bool IsProcessorFeaturePresent(uint feature);
[DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
[DllImport("kernel32.dll")] static extern bool IsWow64Process2(IntPtr process, out ushort processMachine, out ushort nativeMachine);
// Whether this is an Intel or AMD processor, and Windows says it does not have SSE4.2
// (PF_SSE4_2_INSTRUCTIONS_AVAILABLE)
public static bool LacksSse42() {
  ushort process, native;
  return IsWow64Process2(GetCurrentProcess(), out process, out native) && native == 0x8664 && !IsProcessorFeaturePresent(38);
}
'@
      }
      $lacking = [ItInstall.Processor]::LacksSse42()
    }
  } catch {}
  if ($lacking) { throw "It cannot run on this computer: its processor does not have SSE4.2. On an Intel or AMD processor It needs SSE4.2 and POPCNT, which Intel's Core i3, i5 and i7 have from their first generation on, and AMD's processors from Bulldozer on. Nothing was installed." }
  # What is at a path itself, and never what a link there leads to: nothing, a file, a link to
  # a file, or a folder, which a link to a folder counts as. Only a symbolic link is a link: a
  # file in a folder that OneDrive keeps carries the same mark, and is an ordinary file.
  function Get-Kind($path) {
    try { $is = [IO.File]::GetAttributes($path) } catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] { return 'nothing' }
    if (($is -band [IO.FileAttributes]::Directory) -ne 0) { return 'folder' }
    if (($is -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
      try { if ((Get-Item -LiteralPath $path -Force).LinkType -eq 'SymbolicLink') { return 'link' } } catch {}
    }
    return 'file'
  }
  # A folder where one of the three files is to go is never installed over, nor into, and that
  # is found out before anything is downloaded
  function Assert-NoFolder($path) {
    if ((Get-Kind $path) -eq 'folder') { throw "$path is a folder, and It is not installed over one. Nothing was installed." }
  }
  foreach ($place in $target, $license, $notices) { Assert-NoFolder $place }
  # It is installed only in a folder that is new, empty or It's already, and that is found out
  # before anything is made in it or downloaded. Taking It off again removes It's own folders
  # there whole, bin, logs and content among them, so a folder that already held someone's files
  # under those names would lose them. A folder is It's when it holds the installation record It
  # writes, which must then be exactly that record. One made by a release from before there was
  # a record is It's when it holds the program, the license as one of those releases published
  # it, and the notices beside them. What an install that stopped half way leaves behind (its
  # lock, the folders its downloads went to, and an empty bin) is not counted as anything in the
  # folder, and a link is never taken for any of those. The folder is looked at again just before
  # the record is written, since anything may have been put in it while the downloads came.
  $installation = '{"product":"It","format":1,"about":"This folder holds an installation of It."}' + "`n"
  $installationAt = Join-Path $root 'installation.json'
  $licenses = @('06f412e8c0ab7d324b09d1ff1261ff667a4986546a5f38170966eb6542c6b20d', '5c2b54bcb8f96e22f8994364182b4e0f3fa06dfb448378e81ede85bcc9003e09')
  function Test-Plain($path) { ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) -eq 0 }
  # `$again` is for the second look, under this install's own lock
  function Assert-Claimable($again) {
    if ((Get-Kind $root) -ne 'folder') { return }
    if ((Get-Kind $installationAt) -ne 'nothing') {
      # A damaged or linked record is never silently replaced
      if ((Get-Kind $installationAt) -ne 'file' -or [IO.File]::ReadAllText($installationAt) -cne $installation) {
        throw "The installation record in $root is not the one It wrote. Inspect it before installing again. Nothing was installed."
      }
      return
    }
    if ((Get-Kind $target) -eq 'file' -and (Test-Plain $dir) -and (Get-Kind $notices) -eq 'file' -and (Get-Kind $license) -eq 'file' -and $licenses -contains (Get-FileHash -Algorithm SHA256 -LiteralPath $license).Hash.ToLower()) { return }
    foreach ($entry in [IO.Directory]::GetFileSystemEntries($root)) {
      $called = [IO.Path]::GetFileName($entry)
      $kind = Get-Kind $entry
      if ((Test-Plain $entry) -and (($called -eq '.installing' -and $kind -eq 'file') -or ($called -like '.install.*' -and $kind -eq 'folder') -or ($called -eq 'bin' -and $kind -eq 'folder' -and [IO.Directory]::GetFileSystemEntries($entry).Count -eq 0))) { continue }
      # Where an install of It that is still running holds its lock, the files it has put in so
      # far are its own, and that is what is said. Windows lets go of the lock when its install
      # ends, however it ends, so a lock that can be opened shows nothing.
      if (-not $again -and (Get-Kind (Join-Path $root '.installing')) -eq 'file') {
        $held = $false
        try { [IO.File]::Open((Join-Path $root '.installing'), [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None).Dispose() } catch [IO.IOException] { $held = $true } catch {}
        if ($held) { throw "Another install of It is putting its files in $root. Run this again when it has finished." }
      }
      throw "$root already holds files, and nothing in it shows that it is It's. It is installed only in a folder that is new, empty or It's already, since taking It off again removes It's own folders there whole, such as bin, logs and content. Nothing was installed. Set IT_HOME to a new or empty folder, or move what is in $root somewhere else first."
    }
  }
  Assert-Claimable $false
  # Made by its name exactly as it is, whatever characters are in it
  [IO.Directory]::CreateDirectory($dir) | Out-Null
  # Only this user may look inside It's folder: the machine's key is kept there. Whatever access
  # the folder would take from the one it is in is set aside, and this user, the system and its
  # administrators are named instead, for the folder and for everything in it. Only that list
  # is set, and nothing else about the folder: the rest is not an ordinary user's to set, and
  # asking to set it is refused. The two kinds of PowerShell set it, and read it, by different
  # names.
  $may = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18', 'S-1-5-32-544')
  $folder = New-Object IO.DirectoryInfo $root
  try {
    $only = New-Object Security.AccessControl.DirectorySecurity
    $only.SetAccessRuleProtection($true, $false)
    foreach ($who in $may) {
      $only.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule ([Security.Principal.SecurityIdentifier]$who), 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
    }
    if ($PSVersionTable.PSEdition -eq 'Core') { [IO.FileSystemAclExtensions]::SetAccessControl($folder, $only) } else { $folder.SetAccessControl($only) }
  } catch {}
  # Setting the list can be refused, in a folder that is someone else's to set, and on a disk
  # that keeps no such lists it does nothing. So who the folder lets in is read back from the
  # folder itself: one that has no list, or whose list lets in anyone but those three, is not
  # installed into, and that is found out before anything is downloaded.
  $private = $false
  try {
    $list = if ($PSVersionTable.PSEdition -eq 'Core') { [IO.FileSystemAclExtensions]::GetAccessControl($folder) } else { $folder.GetAccessControl() }
    $allowed = @($list.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | Where-Object { $_.AccessControlType -eq 'Allow' })
    $others = @($allowed | Where-Object { $may -notcontains $_.IdentityReference.Value })
    $private = $allowed.Count -gt 0 -and $others.Count -eq 0
  } catch {}
  if (-not $private) { throw "$root could not be set so that only you, the system and its administrators can open it, and It keeps this machine's key there. Nothing was installed. Set IT_HOME to a folder of your own that can be." }
  $stage = $null
  # Windows PowerShell on an older system does not offer TLS 1.2 unless asked to. It is asked
  # for the length of this install, and the session's setting is put back afterwards. A session
  # that leaves the choice to Windows is left as it is: Windows offers it already.
  $tls = [Net.ServicePointManager]::SecurityProtocol
  $lock = $null
  $places = @()
  $replacing = $false
  $kept = $false
  $recoveryWritten = $false
  try {
    # Take the lock before staging or downloading, so uninstall sees this install even
    # while it waits for the network. Only one install can make the file. Windows removes it when it
    # is closed, which it is when this ends, however this ends. One that no install holds was
    # left when the machine itself stopped, and is removed here; one that an install holds
    # cannot be.
    function Open-Lock {
      [IO.FileStream]::new((Join-Path $root '.installing'), [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None, 1, [IO.FileOptions]::DeleteOnClose)
    }
    try { $lock = Open-Lock } catch {
      try { [IO.File]::Delete((Join-Path $root '.installing')); $lock = Open-Lock }
      catch { throw "Another install of It is putting its files in $root. Run this again when it has finished." }
    }
    # What is downloaded is kept, until it has been checked, in a folder made for this run inside
    # It's own, under a name that cannot be guessed, so that nothing can have been put in it
    # beforehand
    $stage = Join-Path $root ('.install.' + [Guid]::NewGuid().ToString('N'))
    [IO.Directory]::CreateDirectory($stage) | Out-Null
    if ([int]$tls -ne 0) { try { [Net.ServicePointManager]::SecurityProtocol = $tls -bor [Net.SecurityProtocolType]::Tls12 } catch {} }
    # Each download is asked for one address at a time, so that where a redirect may lead is
    # decided here and not by whichever PowerShell this is: Windows PowerShell, left to itself,
    # follows one from https to plain http. Only a few are followed, and only to https.
    function Get-File($address, $to) {
      $at = [Uri]$address
      for ($hops = 0; ; $hops++) {
        $request = [Net.WebRequest]::Create($at)
        $request.AllowAutoRedirect = $false
        $request.UserAgent = 'it-install'
        # A proxy that has no address is no proxy at all
        if ($plain) { $request.Proxy = New-Object Net.WebProxy }
        # An answer that is a refusal comes as an error, with the answer inside it
        try { $response = $request.GetResponse() } catch {
          $failed = $_.Exception
          while ($failed -and $failed -isnot [Net.WebException]) { $failed = $failed.InnerException }
          if (-not $failed -or -not $failed.Response) { throw }
          $response = $failed.Response
        }
        try {
          $status = [int]$response.StatusCode
          if ($status -eq 200) {
            # Made new, in the folder made for this run: where anything is already, this fails
            $file = [IO.File]::Open($to, [IO.FileMode]::CreateNew)
            try { $response.GetResponseStream().CopyTo($file) } finally { $file.Dispose() }
            return
          }
          $next = $response.Headers['Location']
          if ($status -lt 300 -or $status -ge 400 -or -not $next) { throw "The download of $address was answered with $status and no file. Nothing was installed." }
          if ($plain) { throw "The download of $address was sent on to another address, which is not followed from this machine. Nothing was installed." }
          if ($hops -ge 10) { throw "The download of $address was sent on too many times. Nothing was installed." }
          $at = New-Object Uri $at, $next
          if ($at.Scheme -ne 'https') { throw "The download of $address was sent on to an address that is not https. Nothing was installed." }
        } finally { $response.Close() }
      }
    }
    if ($led) {
      Write-Host ''
      Write-Host '  it' -NoNewline; Write-Host '.' -ForegroundColor Green -NoNewline; Write-Host '  install' -ForegroundColor DarkGray
      Write-Host ''
      # Said while it is fetched, and written over by what came of it
      Write-Host '  Downloading for Windows ...' -ForegroundColor DarkGray -NoNewline
      $open = $true
    } else { Write-Host 'It is being downloaded for Windows.' }
    Get-File "$from/SHA256SUMS" (Join-Path $stage 'sums')
    # Read as text whatever the server called it, without a mark at its start, one line at a time
    $sums = ([IO.File]::ReadAllText((Join-Path $stage 'sums'))).TrimStart([char]0xFEFF) -split "`r?`n"
    # Each file is checked against the published checksum before it is put anywhere. The line
    # for a file is the one whose name is exactly that file's, and its checksum is 64 hex digits.
    function Get-Checked($file, $to) {
      Get-File "$from/$file" $to
      $want = $null
      foreach ($line in $sums) { if ($line -match "^([0-9a-f]{64})  $([regex]::Escape($file))$") { $want = $Matches[1]; break } }
      $have = (Get-FileHash -Algorithm SHA256 -LiteralPath $to).Hash.ToLower()
      if (-not $want -or $want -ne $have) { throw "The download of $file does not match its published checksum. Nothing was installed." }
    }
    Get-Checked $name (Join-Path $stage 'program.exe')
    Get-Checked 'LICENSE.md' (Join-Path $stage 'license')
    Get-Checked 'THIRD_PARTY_NOTICES.md' (Join-Path $stage 'notices')
    # A program that cannot start on this system is not installed: one built for another kind of
    # chip, one that is no program at all, or one this system refuses to run. It is started with
    # a folder of its own to keep anything in, which goes when the folder made for this run
    # does, and that folder is named to it alone: nothing of this session is changed. It is
    # given nothing to read and half a minute to answer, and what it prints is read and dropped.
    $starts = $false
    # And why it did not, as far as that can be told: that Windows would not start it, that it
    # ended at once, and that it never answered are three things, with three things to do.
    $why = ''
    try {
      $how = New-Object Diagnostics.ProcessStartInfo
      $how.FileName = Join-Path $stage 'program.exe'
      $how.Arguments = '--version'
      $how.WorkingDirectory = $stage
      $how.UseShellExecute = $false
      $how.CreateNoWindow = $true
      $how.RedirectStandardInput = $true
      $how.RedirectStandardOutput = $true
      $how.RedirectStandardError = $true
      $how.EnvironmentVariables['IT_HOME'] = $stage
      $trial = [Diagnostics.Process]::Start($how)
      try {
        $trial.StandardInput.Close()
        $printed = $trial.StandardOutput.ReadToEndAsync(), $trial.StandardError.ReadToEndAsync()
        if ($trial.WaitForExit(30000)) {
          $starts = $trial.ExitCode -eq 0
          if (-not $starts) { $why = "It ended at once, with the code $($trial.ExitCode)." }
        } else {
          $why = 'It had not answered after thirty seconds.'
          try { $trial.Kill(); $trial.WaitForExit(5000) | Out-Null } catch {}
        }
        $printed | Out-Null
      } finally { $trial.Dispose() }
    } catch { $why = "Windows would not start it: $($_.Exception.GetBaseException().Message)" }
    if (-not $starts) { throw "The program for Windows does not start on this system. Nothing was installed. $why Where Windows Security or a policy of this computer stopped it, the Protection history in Windows Security says so." }
    if ($led) { Write-Host "`r" -NoNewline; $open = $false; Write-Done 'Downloaded for Windows, and checked' }
    # The program, terms and installation record are put in place together. Each goes in by a move, which
    # never writes through a link to wherever it leads and never goes into a folder. What was
    # at each place is moved aside first and kept until every file is in, and is put back if
    # anything stops this before then. A program that is running cannot be written over or
    # removed, and can be renamed: so the old program is kept beside the new one under another
    # name, and the old terms in the folder made for this run.
    # Whatever was put in the folder while the downloads came is looked at before the record goes in
    Assert-Claimable $true
    [IO.File]::WriteAllText((Join-Path $stage 'installation'), $installation, (New-Object Text.UTF8Encoding($false)))
    $places = @(
      @{ New = (Join-Path $stage 'program.exe'); At = $target; Old = (Join-Path $dir ('it.old.{0}.exe' -f [DateTime]::UtcNow.Ticks)); Begun = $false },
      @{ New = (Join-Path $stage 'license'); At = $license; Old = (Join-Path $stage 'old.license'); Begun = $false },
      @{ New = (Join-Path $stage 'notices'); At = $notices; Old = (Join-Path $stage 'old.notices'); Begun = $false },
      @{ New = (Join-Path $stage 'installation'); At = $installationAt; Old = (Join-Path $stage 'old.installation'); Begun = $false }
    )
    # A program that was run a moment ago may still be held open, by Windows itself or by
    # whatever on this system looks at each new program, and a file that is held cannot be
    # moved. A move refused for that reason alone is tried again for ten seconds. Any other
    # refusal is the answer at once.
    function Move-Held($from, $to) {
      for ($tried = 0; ; $tried++) {
        try { [IO.File]::Move($from, $to); return }
        catch {
          $why = $_.Exception.GetBaseException()
          $held = $why -is [IO.IOException] -and (($why.HResult -band 0xFFFF) -eq 32 -or ($why.HResult -band 0xFFFF) -eq 33)
          if (-not $held -or $tried -ge 40) { throw }
          Start-Sleep -Milliseconds 250
        }
      }
    }
    $replacing = $true
    foreach ($place in $places) {
      Assert-NoFolder $place.At
      if ((Get-Kind $place.At) -ne 'nothing') {
        if ($place.At -eq $target -and (Get-Kind $target) -eq 'file') {
          # A service may restore only this exact previous program after this installer dies.
          $record = ConvertTo-Json @{ file = [IO.Path]::GetFileName($place.Old); sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash.ToLower(); pid = $PID; started = (Get-Process -Id $PID).StartTime.ToFileTimeUtc().ToString() } -Compress
          $note = "$target.recovery.json"
          $part = "$note.$PID"
          $bytes = (New-Object Text.UTF8Encoding $false).GetBytes($record)
          $keptNote = [IO.File]::Open($part, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::None)
          try { $keptNote.Write($bytes, 0, $bytes.Length); $keptNote.Flush($true) } finally { $keptNote.Dispose() }
          Move-Item -Force -LiteralPath $part -Destination $note
          $recoveryWritten = $true
        }
        [IO.File]::Move($place.At, $place.Old)
      }
      $place.Begun = $true
      Move-Held $place.New $place.At
    }
    $replacing = $false
    if (Test-Path -LiteralPath "$target.recovery.json") { Remove-Item -Force -LiteralPath "$target.recovery.json" }
    if ($led) { Write-Done "Installed in $dir" }
    # Earlier programs that were moved aside are removed once they have stopped running. One
    # that still runs is left for the next install to remove.
    Get-ChildItem -LiteralPath $dir -Filter 'it.old.*.exe' -ErrorAction SilentlyContinue | ForEach-Object {
      try { Remove-Item -Force -LiteralPath $_.FullName } catch {}
    }
    $lock.Dispose()
    $lock = $null
    # Where this was downloaded from, when it was not the usual place, is noted for the program:
    # it looks there for a newer It, and is updated from there. Asked later, from another
    # terminal, it would not know, and would turn to the usual place for both.
    # A note left by an earlier install from another place is taken away by one from the usual place.
    if ($base) {
      $note = Join-Path $root 'releases.json'
      try {
        if ($base -eq $usual) { if (Test-Path -LiteralPath $note) { Remove-Item -Force -LiteralPath $note } }
        else {
          $part = "$note.$PID"
          [IO.File]::WriteAllText($part, (ConvertTo-Json @{ base = $base } -Compress) + "`n", (New-Object Text.UTF8Encoding $false))
          Move-Item -Force -LiteralPath $part -Destination $note
        }
      } catch {
        $unnoted = "Where this was downloaded from could not be noted in $root, so It will look for a newer version where it looked before, and not at $base."
        if ($led) { Write-Mind $unnoted } else { Write-Host $unnoted }
      }
    }
    # The folder is put first on the PATH that Windows keeps for this account. That PATH is
    # read and written as it is kept, with a name such as %USERPROFILE% left as a name: read the
    # usual way, every such name comes back as what it stands for today, and writing that back
    # would fix it there for good. It is written back as the kind of value it was.
    $accountHas = $false
    if (-not $env:IT_INSTALL_NO_PATH) {
      try {
        $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
        try {
          $path = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
          # Whether the folder is there already is asked of each entry as Windows would read it
          $there = @($path -split ';' | Where-Object { $_ } | ForEach-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\') })
          if ($there -notcontains $dir) {
            $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
            if ($key.GetValueNames() -contains 'Path') { $kind = $key.GetValueKind('Path') }
            $new = if ($path) { "$dir;$path" } else { $dir }
            $key.SetValue('Path', $new, $kind)
            # Programs that are running learn that the PATH has changed when they are told that
            # the environment has, and it is the desktop, told so, that gives a new terminal the
            # new PATH. They are told directly, by the message Windows has for it, and nothing
            # else of this account's is set or removed to make Windows send it. Where they could
            # not be told, the PATH is the new one from the next time this account signs in.
            $told = $false
            try {
              $user32 = Add-Type -Namespace 'ItInstall' -Name 'Windows' -PassThru -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern IntPtr SendMessageTimeout(IntPtr window, uint message, UIntPtr first, string second, uint flags, uint milliseconds, out UIntPtr result);'
              $answer = [UIntPtr]::Zero
              # To every window, that a setting has changed, and which: not waiting on one that has hung
              $told = $user32::SendMessageTimeout([IntPtr]0xffff, 0x1a, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$answer) -ne [IntPtr]::Zero
            } catch {}
            # The window this was run from is given the folder below, where it goes on with this PowerShell's PATH
            if ($led) {
              if ($windowKeeps -and $told) { Write-Done 'On your PATH, in this window and in every terminal from now on' }
              elseif ($windowKeeps) { Write-Mind 'On your PATH in this window, and in other terminals once you have signed out of Windows and in again' }
              elseif ($told) { Write-Done 'On your PATH from the next terminal' }
              else { Write-Mind 'On your PATH once you have signed out of Windows and in again' }
            }
            elseif ($windowKeeps -and $told) { Write-Host "Added $dir to your PATH. ``it`` works in this window now, and in every terminal opened from now on." }
            elseif ($windowKeeps) { Write-Host "Added $dir to your PATH. ``it`` works in this window now, and in a new terminal once you have signed out of Windows and in again." }
            elseif ($told) { Write-Host "Added $dir to your PATH. Open a new terminal to use it." }
            else { Write-Host "Added $dir to your PATH. Sign out of Windows and in again to use it in a new terminal." }
          }
          $accountHas = $true
        } finally { $key.Close() }
      } catch {
        if ($led) { Write-Mind "Your PATH could not be changed. Add $dir to it yourself." } else { Write-Host "Your PATH could not be changed. Add $dir to it yourself." }
      }
    }
    # Whether this window finds the command by its name already, as it does where the folder
    # was on the PATH before this window was opened
    try { if (@($env:Path -split ';' | Where-Object { $_ } | ForEach-Object { $_.TrimEnd('\') }) -contains $dir) { $onPath = '1' } } catch {}
    # The PowerShell this runs in is given the folder first on its own PATH as well, where the
    # account's PATH has it, so that `it` typed here next is the program just installed. Until
    # the folder is on a PATH, Windows PowerShell answers a bare `it` with the `It` command of
    # Pester, the test framework that comes with Windows, and what that says is about a Describe
    # block and names neither It nor the PATH. This reaches no other program that is running:
    # an app that was open before the install runs its commands with the PATH it started with.
    # Where the window goes on with this PowerShell's PATH, `it` typed there next is found, and the setup says nothing of a new terminal
    if ($accountHas -and $onPath -eq '0') { try { $env:Path = "$dir;$env:Path"; if ($windowKeeps) { $onPath = '1' } } catch {} }
    # The program's path as PowerShell reads it back exactly, whatever characters are in it. A
    # command printed for a person to copy must be the command that was meant, and between single
    # quotes nothing is read as more than itself but the quote, which is written twice.
    # PowerShell reads four other characters as that quote, and they are written twice too.
    $quoted = "'" + ($target -replace "['\u2018\u2019\u201A\u201B]", '$0$0') + "'"
    # Nothing is said here of the usage counts It reports. The program says that itself, once,
    # at the first command a person runs at a terminal, which the setup is, and records nothing
    # before it has. So this leaves no note that it was said.
    if ($joining.Count -gt 0) {
      Write-Host "It is source-available software under the Sustainable Use License, which is in $license."
      Write-Host 'It is installed. Joining the other computer now.'
    } elseif ($led) {
      Write-Quiet "Source-available under the Sustainable Use License, which is in $license."
      $then = $true
    } else {
      Write-Host "It is source-available software under the Sustainable Use License, which is in $license."
      # Set apart from what came before it, so that how it ended and what to do next are the last things read
      Write-Host ''
      Write-Host 'It is installed. Start it, and connect your agents, with:'
      Write-Host ''
      Write-Host "  & $quoted setup"
      # An agent that was told to install It reads this and nothing else, unless it found the
      # guide: so what it does next is here, in the two commands that ask nothing of a terminal
      Write-Host ''
      Write-Host 'An agent that is installing It for someone goes on with these two, which ask nothing at a terminal. The first sets It up on this computer and connects one agent app: claude-code, codex, pi, opencode or hermes. The second opens It in a browser on this computer where it can, and prints the link for the person to open there.'
      Write-Host ''
      Write-Host "  & $quoted setup --only <app>"
      Write-Host "  & $quoted site"
      Write-Host ''
      Write-Host 'What to ask the person first is in https://itcan.do/install.md'
    }
  } finally {
    # Stopped before all three were in, what was there is put back: the old file where one was
    # kept, and nothing where the new file went in over nothing. What is there now is taken
    # away only if this run put it there. A file that cannot be put back is the only copy there
    # is: it stays where it was kept, and the person is told where.
    if ($replacing) {
      foreach ($place in $places) {
        $old = 'nothing'
        try { $old = Get-Kind $place.Old } catch { $old = 'unknown' }
        if ($old -ne 'nothing') {
          try {
            if ((Get-Kind $place.At) -ne 'nothing') { [IO.File]::Delete($place.At) }
            [IO.File]::Move($place.Old, $place.At)
          } catch {
            $kept = $true
            Write-Host "What was at $($place.At) before could not be put back. It is kept as $($place.Old)."
          }
        } elseif ($place.Begun) {
          try { if ((Get-Kind $place.New) -eq 'nothing') { [IO.File]::Delete($place.At) } } catch {}
        }
      }
    }
    if ($recoveryWritten -and -not $kept) { try { Remove-Item -Force -LiteralPath "$target.recovery.json" -ErrorAction SilentlyContinue } catch {} }
    # The folder made for this run goes, with whatever is still in it, and then the lock
    if ($stage -and -not $kept) { try { [IO.Directory]::Delete($stage, $true) } catch {} }
    if ($lock) { try { $lock.Dispose() } catch {} }
    try { [Net.ServicePointManager]::SecurityProtocol = $tls } catch {}
    # What went wrong is said on a line of its own
    if ($open) { Write-Host '' }
  }
  # The setup follows at once, led by the program, in this same window: what the person types
  # is read from it. Everything this script made for itself is gone by now, since the setup may
  # be at work for as long as the person takes. The folder is on the PATH of the setup, as it
  # will be in every terminal opened from now on, and the three settings made for it here are
  # put back as they were just before it when it ends, so that the setup leaves nothing of this
  # session changed.
  if ($then -or $joining.Count -gt 0) {
    $was = @{ Flow = $env:IT_INSTALL_FLOW; OnPath = $env:IT_INSTALL_ON_PATH; Path = $env:Path }
    try {
      $env:IT_INSTALL_FLOW = '1'
      $env:IT_INSTALL_ON_PATH = $onPath
      $env:Path = "$dir;$env:Path"
      Write-Host ''
      if ($joining.Count -gt 0) {
        # Windows PowerShell strips embedded quotes when it passes native arguments. Quote
        # each word for Windows there; newer PowerShell passes the array without that step.
        $native = @($joining)
        if ($PSVersionTable.PSVersion -lt [Version]'7.3' -or $PSNativeCommandArgumentPassing -eq 'Legacy') {
          $native = @($joining | ForEach-Object { '"' + ($_ -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"' })
        }
        & $target @native
        if ($LASTEXITCODE -ne 0) { throw 'It is installed, but joining failed. Run it login again with a new code from the other computer.' }
      } else { & $target setup }
    } finally {
      $env:IT_INSTALL_FLOW = $was.Flow
      $env:IT_INSTALL_ON_PATH = $was.OnPath
      $env:Path = $was.Path
    }
  }
} @args
