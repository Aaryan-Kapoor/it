// Installs It the way a person does, from a stand-in for the repository's releases on this
// machine: the install script for this system downloads the program that `release.mjs` built,
// checks it, and puts it in a folder made for the test. Nothing is published and nothing of the
// person's own is touched.
//
//   node packages/cli/release.mjs && node e2e/install.mjs
//   node e2e/install.mjs <folder holding the built programs>
//
// Away from Windows it needs python3, which is how an install is given a terminal to print to.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, createHmac } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { stamp } from '../packages/cli/stamp.mjs'
import { root, sleep } from './lib.mjs'
import { redact } from './logs.mjs'

const built = path.resolve(process.argv[2] ?? path.join(root, 'packages/cli/dist/bin'))
const results = []
// What a failed check prints may hold anything the scripts said: cleaned of anything shaped like a credential first
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok) })
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${ok || !detail ? '' : `\n         ${redact(String(detail)).slice(0, 1500)}`}`)
}
const windows = process.platform === 'win32'
const zshBinary = [process.env.IT_TEST_ZSH, '/bin/zsh', '/usr/bin/zsh'].find((file) => file && existsSync(file))
// What Linux lists of an Intel processor of the first Core i7 generation (Nehalem), which has
// what the program for Linux needs, of a Core 2 (Penryn), which has neither SSE4.2 nor POPCNT,
// and of an AMD Phenom II (K10), which has POPCNT and no SSE4.2
const LINUX_NEHALEM =
  'fpu vme de pse tsc msr pae mce cx8 apic sep mtrr pge mca cmov pat pse36 clflush dts acpi mmx fxsr sse sse2 ht tm pbe syscall nx rdtscp lm constant_tsc arch_perfmon pebs bts rep_good nopl xtopology nonstop_tsc cpuid aperfmperf pni dtes64 monitor ds_cpl vmx est tm2 ssse3 cx16 xtpr pdcm sse4_1 sse4_2 popcnt lahf_lm pti tpr_shadow vnmi flexpriority ept vpid dtherm ida'
const LINUX_PENRYN =
  'fpu vme de pse tsc msr pae mce cx8 apic sep mtrr pge mca cmov pat pse36 clflush dts acpi mmx fxsr sse sse2 ht tm pbe syscall nx lm constant_tsc arch_perfmon pebs bts rep_good nopl cpuid aperfmperf pni dtes64 monitor ds_cpl vmx smx est tm2 ssse3 cx16 xtpr pdcm sse4_1 xsave lahf_lm pti tpr_shadow vnmi flexpriority vpid dtherm'
const LINUX_K10 =
  'fpu vme de pse tsc msr pae mce cx8 apic sep mtrr pge mca cmov pat pse36 clflush mmx fxsr sse sse2 ht syscall nx mmxext fxsr_opt pdpe1gb rdtscp lm 3dnowext 3dnow constant_tsc rep_good nopl nonstop_tsc cpuid extd_apicid aperfmperf pni monitor cx16 popcnt lahf_lm cmp_legacy svm extapic cr8_legacy abm sse4a misalignsse 3dnowprefetch osvw ibs skinit wdt hw_pstate vmmcall npt lbrv svm_lock nrip_save'
// What an Intel Mac says of its processor, with a third-generation Core (Ivy Bridge), which has
// what the program for an Intel Mac needs and has no AVX2, and with a Core 2 (Penryn), which has
// neither SSE4.2 nor POPCNT
const MAC_IVY_BRIDGE =
  'FPU VME DE PSE TSC MSR PAE MCE CX8 APIC SEP MTRR PGE MCA CMOV PAT PSE36 CLFSH DS ACPI MMX FXSR SSE SSE2 SS HTT TM PBE SSE3 PCLMULQDQ DTES64 MON DSCPL VMX EST TM2 SSSE3 CX16 TPR PDCM SSE4.1 SSE4.2 x2APIC POPCNT AES PCID XSAVE OSXSAVE TSCTMR AVX1.0 RDRAND F16C'
const MAC_PENRYN =
  'FPU VME DE PSE TSC MSR PAE MCE CX8 APIC SEP MTRR PGE MCA CMOV PAT PSE36 CLFSH DS ACPI MMX FXSR SSE SSE2 SS HTT TM PBE SSE3 DTES64 MON DSCPL VMX SMX EST TM2 SSSE3 CX16 TPR PDCM SSE4.1 XSAVE'
const program = windows ? 'it-windows-x64.exe' : `it-${process.platform === 'darwin' ? 'darwin' : 'linux'}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`
if (!existsSync(path.join(built, program)) || !existsSync(path.join(built, 'SHA256SUMS'))) {
  console.error(`no ${program} in ${built}: build the programs first with node packages/cli/release.mjs`)
  process.exit(2)
}

// The releases as GitHub lays them out: <base>/latest/download/<file> and <base>/download/<tag>/<file>.
// The programs for every system are some 500 MB together, so the latest release is a copy of what
// was built, and the others link to its files, but for those that a release has of its own
const tmp = mkdtempSync(path.join(os.tmpdir(), 'it-install-'))
const releases = path.join(tmp, 'releases')
const latest = path.join(releases, 'latest', 'download')
const lay = (dir, own = {}) => {
  mkdirSync(dir, { recursive: true })
  for (const name of readdirSync(built)) {
    if (dir === latest) copyFileSync(path.join(built, name), path.join(dir, name))
    else if (!(name in own)) linkSync(path.join(latest, name), path.join(dir, name))
  }
  for (const [name, holds] of Object.entries(own)) writeFileSync(path.join(dir, name), holds)
  return dir
}
lay(latest)
lay(path.join(releases, 'download', 'v0.0.1'))
// A release whose program is not the one its checksums were made for, and one whose license is not
lay(path.join(releases, 'download', 'tampered'), {
  [program]: `${readFileSync(path.join(built, program)).subarray(0, 4096).toString('latin1')}not the program`,
})
lay(path.join(releases, 'download', 'relicensed'), { 'LICENSE.md': 'Do as you like.\n' })
// One whose checksums were written on Windows, with its line endings
const sums = readFileSync(path.join(built, 'SHA256SUMS'), 'utf8')
lay(path.join(releases, 'download', 'crlf'), { SHA256SUMS: sums.replace(/\n/g, '\r\n') })
// And one whose checksums name a file that only looks like the license's name to a pattern
lay(path.join(releases, 'download', 'lookalike'), { SHA256SUMS: sums.replace('  LICENSE.md', '  LICENSEXmd') })
// And another release whole: a different program, license and notices, with checksums that are
// right for them, so that it can be told which release each installed file came from
const other = path.join(releases, 'download', 'other')
mkdirSync(other, { recursive: true })
const otherHolds = {
  [program]: '#!/bin/sh\necho \'{"version": "9.9.9"}\'\n',
  'LICENSE.md': 'The terms of another release.\n',
  'THIRD_PARTY_NOTICES.md': 'The notices of another release.\n',
}
for (const [name, holds] of Object.entries(otherHolds)) writeFileSync(path.join(other, name), holds)
writeFileSync(
  path.join(other, 'SHA256SUMS'),
  Object.entries(otherHolds)
    .map(([name, holds]) => `${createHash('sha256').update(holds).digest('hex')}  ${name}\n`)
    .join(''),
)
// One whose license is not sent until the test says so, so that an install can be caught in
// the middle of its downloads
const held = lay(path.join(releases, 'download', 'held'))
let reachedHeld = false
let letGo = () => {}
// Two releases for a script that names its own, laid out as the latest is, and which release
// the stand-in serves as the latest, which a test can change: before an install, or in the
// middle of one, where the install is held at a file of its own release until the test says
let latestIs = latest
lay(path.join(releases, 'download', 'v0.0.2'))
lay(path.join(releases, 'download', 'v0.0.3'))
let holdAt = null
let heldThere = false
let goOn = () => {}
// And one whose program is the one its checksums were made for, and cannot be started on any
// system: what stands in for a program built for another system's libraries or another chip
const unstartable = path.join(releases, 'download', 'unstartable')
mkdirSync(unstartable, { recursive: true })
const unstartableHolds = { ...otherHolds, [program]: '#!/no/such/program\n' }
for (const [name, holds] of Object.entries(unstartableHolds)) writeFileSync(path.join(unstartable, name), holds)
writeFileSync(
  path.join(unstartable, 'SHA256SUMS'),
  Object.entries(unstartableHolds)
    .map(([name, holds]) => `${createHash('sha256').update(holds).digest('hex')}  ${name}\n`)
    .join(''),
)

/** Whether an install said anything of the usage counts It reports. It says nothing of them: the program does, at the first command a person runs at a terminal. */
const saysOfUsage = (r) => /reports usage|telemetry/i.test(r.said)
/** Everything asked of this machine's stand-in servers, by the host that was asked and the path. */
const asked = []
const serve = (handler) =>
  new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      asked.push(`${req.headers.host}${req.url}`)
      handler(req, res)
    })
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
const server = await serve(async (req, res) => {
  const wanted = decodeURIComponent((req.url ?? '/').split('?')[0])
  // Held before the file is looked up, so that what is sent is whatever the latest is once the test lets it go
  if (wanted === holdAt) {
    heldThere = true
    await new Promise((resolve) => {
      goOn = resolve
    })
  }
  const file = wanted.startsWith('/latest/download/') ? path.join(latestIs, wanted.slice('/latest/download/'.length)) : path.join(releases, wanted)
  if (!file.startsWith(releases) || !existsSync(file)) return res.writeHead(404).end()
  if (file === path.join(held, 'LICENSE.md')) {
    reachedHeld = true
    await new Promise((resolve) => {
      letGo = resolve
    })
  }
  res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(readFileSync(file))
})
const base = `http://127.0.0.1:${server.address().port}`
// Somewhere else, which the install must never be led to: it serves the same files to whoever asks
const elsewhereServer = await serve((req, res) => {
  const file = path.join(releases, 'latest', 'download', path.basename(req.url ?? ''))
  res.writeHead(existsSync(file) ? 200 : 404).end(existsSync(file) ? readFileSync(file) : undefined)
})
const elsewherePort = elsewhereServer.address().port
// And a base on this machine that sends every request on to it
const redirecting = await serve((req, res) => res.writeHead(302, { location: `http://127.0.0.1:${elsewherePort}${req.url}` }).end())

// And a proxy, which a download from this machine itself has no business going through
const throughProxy = []
const proxy = await new Promise((resolve) => {
  const s = http.createServer((req, res) => {
    throughProxy.push(req.url)
    res.writeHead(502).end()
  })
  s.listen(0, '127.0.0.1', () => resolve(s))
})

/**
 * Runs a command to its end without stopping this process, which is also what answers its
 * downloads. `started` is given the running command, for a test that has something to do to it.
 */
/** Does this with each, a few at a time. */
async function inTurns(all, what, most = 8) {
  const out = []
  let next = 0
  await Promise.all(
    Array.from({ length: most }, async () => {
      for (let n = next++; n < all.length; n = next++) out[n] = await what(all[n], n)
    }),
  )
  return out
}
const run = (cmd, args, env, cwd, started, argv0) =>
  new Promise((resolve) => {
    const child = spawn(cmd, args, { env, cwd, argv0, stdio: ['ignore', 'pipe', 'pipe'] })
    started?.(child)
    let said = ''
    child.stdout.on('data', (d) => (said += d))
    child.stderr.on('data', (d) => (said += d))
    child.on('error', (err) => resolve({ status: -1, said: String(err) }))
    child.on('close', (status) => resolve({ status, said }))
  })

// Run by python3 with a command after it: the command is given a terminal for what it prints,
// as it has when a person runs it, and what it prints there is passed on. The terminal is kept
// open here until the command has ended and everything it printed has been read.
const AT_A_TERMINAL = `
import os, select, subprocess, sys
ours, theirs = os.openpty()
child = subprocess.Popen(sys.argv[1:], stdin=subprocess.DEVNULL, stdout=theirs, stderr=theirs)
while True:
    if select.select([ours], [], [], 0.05)[0]:
        os.write(1, os.read(ours, 65536))
    elif child.poll() is not None:
        break
sys.exit(child.returncode if child.returncode >= 0 else 128 - child.returncode)
`

/**
 * What an install script, or the program it installed, is started with here: everything this
 * test has, except anything It-specific, anything that marks an agent's conversation, and the
 * two variables that turn usage reporting off. The program writes it down in its folder when
 * it finds one of those two, and a test that then lists the folder would depend on the shell
 * it was run from. What the program reports goes to an address on this machine where nothing
 * listens, as in the unit tests: an It that this test installs and takes away again is nobody's
 * installation, and `it uninstall` reports the removal itself. Where CI is set, that address is
 * also what keeps reporting from being turned off.
 */
const plainEnv = () => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(IT_|DO_NOT_TRACK$|CLAUDE|CODEX_|OPENCLAW_|HERMES_|OPENCODE_|PI_SESSION_ID$)/.test(k))),
  IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage',
})

/**
 * Runs this system's install script as a person with a home of their own. `terminal` gives the
 * script a terminal to print to; without it, what it prints goes to this program, as it does
 * to an agent or a script that runs it. What it said comes back twice: as it was said, and
 * `flat`, with every run of white space made one space, which is how to look for a sentence in
 * an error that Windows PowerShell has folded to the width of a window.
 */
async function install(
  name,
  extraEnv = {},
  {
    shell = '/bin/sh',
    home = path.join(tmp, name),
    first = '',
    started,
    terminal = false,
    piped = false,
    // The script for this system, or a copy of it that a test has changed
    script = path.join(root, windows ? 'install/install.ps1' : 'install/install.sh'),
    // What is given after the script, as `sh -s -- login ...` gives it to one read from a pipe
    args = [],
    // A line of PowerShell run after a piped script in the same session, as what a person types next is
    after = '',
  } = {},
) {
  mkdirSync(home, { recursive: true })
  const env = {
    ...plainEnv(),
    HOME: home,
    USERPROFILE: home,
    SHELL: shell,
    IT_INSTALL_BASE: base,
    // On Windows the PATH a person has is kept in the registry, which a test must leave alone
    ...(windows ? { IT_INSTALL_NO_PATH: '1' } : {}),
    ...extraEnv,
  }
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k]
  const ps1 = script
  // `piped` hands PowerShell the script as one piece of text to run, which is what
  // `irm ... | iex` does, and then asks what running it left behind in the session
  const pipedIn = [
    '$itTestTls = [Net.ServicePointManager]::SecurityProtocol',
    args.length
      ? `& ([scriptblock]::Create([IO.File]::ReadAllText('${ps1.replaceAll("'", "''")}'))) ${args.map((word) => `'${word.replaceAll("'", "''")}'`).join(' ')}`
      : `Get-Content -Raw -LiteralPath '${ps1.replaceAll("'", "''")}' | Invoke-Expression`,
    "if ((Test-Path variable:root) -or (Test-Path function:Get-File) -or $ErrorActionPreference -ne 'Continue' -or [Net.ServicePointManager]::SecurityProtocol -ne $itTestTls) { Write-Output 'something was left behind in the session'; exit 9 }",
    after,
  ].join('\n')
  const r = windows
    ? await run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...(piped ? encoded(pipedIn) : ['-File', ps1, ...args])], env, home, started)
    : // `first` is a line of shell run in the very process that then becomes the install, so
      // that it can do something under the number that process is known by
      await run(
        terminal ? 'python3' : 'sh',
        [...(terminal ? ['-c', AT_A_TERMINAL, 'sh'] : []), ...(first ? ['-c', `${first}; exec sh "$1"`, 'sh', script] : [script, ...args])],
        env,
        home,
        started,
      )
  const folder = env.IT_HOME ? path.resolve(home, env.IT_HOME) : path.join(home, '.it')
  const said = r.said.replace(/\r\n/g, '\n')
  return { home, folder, it: path.join(folder, 'bin', windows ? 'it.exe' : 'it'), code: r.status, said, flat: said.replace(/\s+/g, ' ') }
}
const runs = (it, home) => {
  try {
    return JSON.parse(
      execFileSync(it, ['--version'], { env: { ...plainEnv(), HOME: home, USERPROFILE: home, IT_HOME: path.join(home, '.it') }, encoding: 'utf8' }),
    ).version
  } catch (err) {
    return `did not run: ${err.message}`
  }
}
const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null)
/** The commands an install printed for the person to copy: the next step, and the PATH for this terminal. */
const printed = (r) => ({
  next: /^ {2}(.* setup)$/m.exec(r.said)?.[1] ?? '',
  path: /or run: {2}(export PATH=.*)$/m.exec(r.said)?.[1] ?? '',
})
/**
 * How PowerShell is handed a command in a form that no quoting on the way can change. Asked
 * this way it would print its errors as XML, unless told to print them as text.
 */
const encoded = (command) => ['-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')]
/** Runs a line of PowerShell. */
const inPowerShell = (command, r) => run('powershell', ['-NoProfile', ...encoded(command)], { ...plainEnv(), IT_HOME: r.folder }, r.home)
/** Runs a command as it was printed, the way someone who copied it into their own shell would. */
const asPrinted = (command, r) =>
  windows ? inPowerShell(command, r) : run('sh', ['-c', command], { PATH: '/usr/bin:/bin', HOME: r.home, IT_HOME: r.folder }, r.home)
const nothingInstalled = (r) => !existsSync(r.it) && !existsSync(path.join(r.folder, 'LICENSE.md')) && !existsSync(path.join(r.folder, 'telemetry.json'))
const nothingLeftBehind = (r) =>
  !existsSync(path.join(r.folder, 'bin')) || readdirSync(path.join(r.folder, 'bin')).every((f) => ['it', 'it.exe', path.basename(full(r))].includes(f))
/** The whole program where it has been asked anything, and has made way for the native one it carries. */
const full = (r) => path.join(r.folder, 'bin', windows ? 'it-full.exe' : 'it-full')
const laidOut = (r, release) =>
  statSync(r.it).size < 32 * 1024 * 1024 && existsSync(full(r)) && readFileSync(full(r)).equals(readFileSync(path.join(release, program)))
/** Whether a folder holds one release's program, license and notices, all three, and so nothing of any other release's. */
const whole = (r, release) =>
  [
    [existsSync(full(r)) && statSync(r.it).size < 32 * 1024 * 1024 ? full(r) : r.it, program],
    [path.join(r.folder, 'LICENSE.md'), 'LICENSE.md'],
    [path.join(r.folder, 'THIRD_PARTY_NOTICES.md'), 'THIRD_PARTY_NOTICES.md'],
  ].every(([at, name]) => existsSync(at) && readFileSync(at).equals(readFileSync(path.join(release, name))))
/** Nothing an install makes for its own use while it runs is still in the folder: no folder of downloads, and no lock. */
const nothingOfItsOwn = (r) => !existsSync(r.folder) || readdirSync(r.folder).every((f) => !f.startsWith('.'))
/** Waits, for a few seconds at most, until something is so. */
const until = async (so) => {
  for (let i = 0; i < 200 && !so(); i++) await sleep(50)
  return so()
}
/**
 * A folder to put first on the PATH, holding a stand-in for `mv` that does what the script
 * says whenever the license is about to be moved into place, and is `mv` otherwise. By then
 * the program has been replaced and the notices have not.
 */
const mvThat = (name, atTheLicense) => {
  const dir = path.join(tmp, name)
  mkdirSync(dir)
  writeFileSync(path.join(dir, 'mv'), `#!/bin/sh\nfor last; do :; done\ncase "$last" in */LICENSE.md)\n${atTheLicense(dir)}\n;; esac\nexec /bin/mv "$@"\n`, {
    mode: 0o755,
  })
  return { dir, PATH: `${dir}${path.delimiter}${process.env.PATH}` }
}
/**
 * A folder holding the commands named and no others, each a link to where this system keeps
 * it: put alone on the PATH, it is a system that has only those.
 */
const systemWithOnly = (dir, names) => {
  mkdirSync(dir, { recursive: true })
  for (const name of names) {
    const found = (process.env.PATH ?? '')
      .split(path.delimiter)
      .map((d) => path.join(d, name))
      .find((f) => existsSync(f))
    if (found) symlinkSync(found, path.join(dir, name))
  }
  return dir
}

try {
  // Whatever a person takes from a release, they can check
  const published = new Map(
    readFileSync(path.join(built, 'SHA256SUMS'), 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => line.split('  ').reverse()),
  )
  const unchecked = readdirSync(built).filter(
    (f) =>
      f !== 'SHA256SUMS' &&
      published.get(f) !==
        createHash('sha256')
          .update(readFileSync(path.join(built, f)))
          .digest('hex'),
  )
  check('every file of a release is named in its checksums, with the checksum it has', unchecked.length === 0, unchecked.join(' '))
  // Some shells, and Windows PowerShell reading a script with no mark at its start, misread anything else
  check(
    'both install scripts are written in plain letters only',
    ['install/install.sh', 'install/install.ps1'].every((f) => readFileSync(path.join(root, f)).every((byte) => byte < 128)),
  )

  // Windows tells running programs of a changed PATH when one of the account's variables is set
  // or removed, and a script that set one of its own for that would overwrite one already there
  check(
    'the Windows script announces a changed PATH without setting or removing any variable of the account’s',
    !/SetEnvironmentVariable/.test(readFileSync(path.join(root, 'install/install.ps1'), 'utf8')),
  )

  const one = await install('one')
  check('the install script downloads the program for this system and puts it in ~/.it/bin', one.code === 0 && existsSync(one.it), one.said)
  check('the program it installed runs', /^\d+\.\d+\.\d+$/.test(runs(one.it, one.home)), runs(one.it, one.home))
  check(
    'it is the program that was built, byte for byte, which has given its place to the native one it carries now that it was asked something',
    laidOut(one, latest),
  )
  check(
    'the license and the notices of what the program includes are put beside it',
    // As they are in the release, which is what the checksums were made for
    ['LICENSE.md', 'THIRD_PARTY_NOTICES.md'].every(
      (f) => existsSync(path.join(one.folder, f)) && readFileSync(path.join(one.folder, f)).equals(readFileSync(path.join(built, f))),
    ),
  )
  check(
    'and the person is told where the terms are, and what to run next',
    /Sustainable Use License, which is in .*LICENSE\.md/.test(one.said) && /setup/.test(one.said),
    one.said,
  )
  check(
    'and how it ended and what to run next are the last things it says, set apart from the rest by a line with nothing on it',
    /\n\nIt is installed\. Start it, and connect your agents, with:\n\n {2}.* setup\n\n/.test(one.said.replace(/\r\n/g, '\n')),
    JSON.stringify(one.said.slice(-900)),
  )
  check(
    'and after that what an agent that is installing It for someone does next: the two commands that ask nothing at a terminal, by the program’s whole path, and where the guide is',
    /setup\n\nAn agent that is installing It for someone goes on with these two[^\n]*claude-code, codex, pi, opencode or hermes[^\n]*\n\n {2}.* setup --only <app>\n {2}.* site\n\nWhat to ask the person first is in https:\/\/itcan\.do\/install\.md\n?$/.test(
      one.said.replace(/\r\n/g, '\n'),
    ),
    JSON.stringify(one.said.slice(-900)),
  )
  check(
    'it says nothing of the usage counts It reports, and leaves no note of them: counting begins with the program’s first command',
    !saysOfUsage(one) && !existsSync(path.join(one.folder, 'telemetry.json')),
    one.said,
  )
  check(
    'only the latest release was asked for, and only its checksums, the program for this system and the two files of terms',
    asked
      .map((a) => a.replace(/^[^/]+/, ''))
      .sort()
      .join() ===
      ['/latest/download/LICENSE.md', '/latest/download/SHA256SUMS', '/latest/download/THIRD_PARTY_NOTICES.md', `/latest/download/${program}`].sort().join(),
    asked.join(' '),
  )

  if (!windows) {
    // ---------- the PATH, in the file the person's own shell reads ----------
    const line = `export PATH='${path.join(one.home, '.it', 'bin')}':"$PATH"`
    check(
      'with a plain shell and no profile at all, one is made, holding the line that puts the folder on the PATH',
      read(path.join(one.home, '.profile'))?.includes(line),
      read(path.join(one.home, '.profile')),
    )
    const again = await install('one')
    check(
      'installing again replaces the program, adds the line no second time, and says that it is there already',
      again.code === 0 &&
        read(path.join(one.home, '.profile')).split(line).length === 2 &&
        !/Added |could not/.test(again.said) &&
        again.said.includes(`is already on the PATH of every new terminal. To use it in this one, run:  ${line}\n`),
      `${again.said}\n${read(path.join(one.home, '.profile'))}`,
    )
    // A profile that cannot be written to is left as it is, and the person is told what to do instead
    mkdirSync(path.join(tmp, 'read-only'), { recursive: true })
    writeFileSync(path.join(tmp, 'read-only', '.profile'), '# mine\n', { mode: 0o400 })
    const readOnly = await install('read-only')
    check(
      'a profile that cannot be changed is left as it was, the program is installed all the same, and the person is told to add the folder themselves',
      readOnly.code === 0 &&
        existsSync(readOnly.it) &&
        read(path.join(readOnly.home, '.profile')) === '# mine\n' &&
        /Your PATH could not be changed/.test(readOnly.said) &&
        // And only that: the shell's own complaint about the file is not passed on
        !/denied|cannot|\.profile:/i.test(readOnly.said),
      readOnly.said,
    )
    // bash reads two files, and here the one a login shell reads cannot be written to
    mkdirSync(path.join(tmp, 'half-read-only'), { recursive: true })
    writeFileSync(path.join(tmp, 'half-read-only', '.bash_profile'), '# mine\n', { mode: 0o400 })
    const halfReadOnly = await install('half-read-only', {}, { shell: '/bin/bash' })
    check(
      'where one of bash’s two files can be changed and the other cannot, the install says which was changed and which was not, and promises nothing of a new terminal',
      halfReadOnly.code === 0 &&
        read(path.join(halfReadOnly.home, '.bash_profile')) === '# mine\n' &&
        read(path.join(halfReadOnly.home, '.bashrc'))?.includes('\nexport PATH=') &&
        /Added .* to your PATH, in ~\/\.bashrc, but ~\/\.bash_profile could not be changed/.test(halfReadOnly.said) &&
        !/Open a new terminal/.test(halfReadOnly.said) &&
        printed(halfReadOnly).path.startsWith('export PATH='),
      halfReadOnly.said,
    )

    // ---------- a folder that cannot be kept to this user ----------
    // A stand-in for `chmod` that refuses to keep a folder to its owner, and is `chmod` otherwise
    const noChmod = path.join(tmp, 'chmod-refuses')
    mkdirSync(noChmod)
    writeFileSync(
      path.join(noChmod, 'chmod'),
      '#!/bin/sh\ncase "$1" in 700) echo "chmod: a stand-in refuses this" >&2; exit 1 ;; esac\nexec /bin/chmod "$@"\n',
      { mode: 0o755 },
    )
    const refusingChmod = { PATH: `${noChmod}${path.delimiter}${process.env.PATH}` }
    mkdirSync(path.join(tmp, 'open-to-others', '.it'), { recursive: true })
    chmodSync(path.join(tmp, 'open-to-others', '.it'), 0o755)
    asked.length = 0
    const openToOthers = await install('open-to-others', refusingChmod)
    check(
      'a folder that others can look inside, and that cannot be set otherwise, is not installed into, and that is said before anything is asked for',
      openToOthers.code !== 0 &&
        /only you can look inside/.test(openToOthers.said) &&
        asked.length === 0 &&
        nothingInstalled(openToOthers) &&
        (statSync(openToOthers.folder).mode & 0o777) === 0o755,
      `${openToOthers.said}\nasked: ${asked.join(' ')}`,
    )
    mkdirSync(path.join(tmp, 'kept-already', '.it'), { recursive: true })
    chmodSync(path.join(tmp, 'kept-already', '.it'), 0o700)
    const keptAlready = await install('kept-already', refusingChmod)
    check(
      'and one that only its owner can look inside already is installed into, though it could not be set again',
      keptAlready.code === 0 && existsSync(keptAlready.it),
      keptAlready.said,
    )
    check('nothing is left behind in the folder but the two programs', nothingLeftBehind(one))
    check(
      'and beside it only the terms, the notices, and the note of where it was downloaded from, since that was not the usual place',
      readdirSync(one.folder).sort().join() === 'LICENSE.md,THIRD_PARTY_NOTICES.md,bin,installation.json,releases.json',
      readdirSync(one.folder).join(' '),
    )
    check(
      'the note names the place this install was told to download from, and only this user can read it: the program looks there for a newer It, in whatever terminal it is next run',
      read(path.join(one.folder, 'releases.json'))?.trim() === JSON.stringify({ base }) &&
        (process.platform === 'win32' || (statSync(path.join(one.folder, 'releases.json')).mode & 0o077) === 0),
      String(read(path.join(one.folder, 'releases.json'))),
    )

    // ---------- who has been told that It reports usage ----------
    const noteOf = (r) => {
      const file = path.join(r.folder, 'telemetry.json')
      return existsSync(file) ? { ...JSON.parse(readFileSync(file, 'utf8')), mode: statSync(file).mode & 0o777 } : null
    }
    const watched = await install('watched', {}, { terminal: true })
    check(
      'run at a terminal, where a person reads it, the install says what it did in a few marked lines and what to run next, in place of the sentences',
      watched.code === 0 &&
        /✓.* Downloaded for \S+ \S+, and checked/.test(watched.said) &&
        /✓.* Installed in /.test(watched.said) &&
        /Next: {2}.* setup/.test(watched.said) &&
        !/It is installed\. Start it/.test(watched.said),
      watched.said,
    )
    check(
      'and it says nothing there of usage reporting either, and leaves no note: the site’s first screen is where it is said',
      watched.code === 0 && !saysOfUsage(watched) && noteOf(watched) === null,
      `${watched.said} ${JSON.stringify(noteOf(watched))}`,
    )
    const byAnAgent = await install('by-an-agent', { CODEX_THREAD_ID: 'a-conversation' }, { terminal: true })
    check(
      'an agent that runs the install is given a terminal by some agent apps, and is still no person: it is given the sentences, with what to run next, and no note is left',
      byAnAgent.code === 0 &&
        /It is installed\. Start it/.test(byAnAgent.said) &&
        !/✓/.test(byAnAgent.said) &&
        !saysOfUsage(byAnAgent) &&
        noteOf(byAnAgent) === null,
      `${byAnAgent.said} ${JSON.stringify(noteOf(byAnAgent))}`,
    )
    // A note the program left before in It's folder, whatever it holds, is the program's own, and an install leaves it as it is
    const saysOff = `${JSON.stringify({ enabled: false, offBy: 'command', told: 1 }, null, 1)}\n`
    mkdirSync(path.join(tmp, 'note-says-off', '.it'), { recursive: true })
    writeFileSync(
      path.join(tmp, 'note-says-off', '.it', 'installation.json'),
      '{"product":"It","format":1,"about":"This folder holds an installation of It."}\n',
    )
    writeFileSync(path.join(tmp, 'note-says-off', '.it', 'telemetry.json'), saysOff)
    const noteSaysOff = await install('note-says-off', {}, { terminal: true })
    check(
      'the note the program keeps of what it told the person is left as it is by an install over it',
      noteSaysOff.code === 0 && existsSync(noteSaysOff.it) && !saysOfUsage(noteSaysOff) && read(path.join(noteSaysOff.folder, 'telemetry.json')) === saysOff,
      noteSaysOff.said,
    )
    if (zshBinary) {
      const zsh = await install('zsh', {}, { shell: zshBinary })
      check(
        'someone whose shell is zsh gets the line in the file zsh reads, made if it was not there, and in no other',
        zsh.code === 0 && read(path.join(zsh.home, '.zshrc'))?.includes('export PATH=') && read(path.join(zsh.home, '.profile')) === null,
        zsh.said,
      )
    } else console.log('  skip  zsh is not installed; real zsh profile checks need it')
    // fish reads none of those files, and is given one of It's own, in fish's own words
    // Where fish keeps its files is said by a variable where one is set, and the machine this runs on may set one: it is
    // set here to a folder of this install's own, so that nothing is written into the home of whoever runs the suite
    const fishKeeps = path.join(tmp, 'fish', 'kept for fish')
    const fish = await install('fish', { XDG_CONFIG_HOME: fishKeeps }, { shell: '/usr/bin/fish' })
    const fishFile = path.join(fishKeeps, 'fish', 'conf.d', 'it.fish')
    check(
      'a person whose shell is fish gets the line in a file of fish’s own, written as fish reads it, and no other shell’s file is made',
      fish.code === 0 &&
        read(fishFile)?.includes(`contains -- '${path.dirname(fish.it)}' $PATH; or set -gx PATH '${path.dirname(fish.it)}' $PATH`) &&
        read(path.join(fish.home, '.profile')) === null &&
        read(path.join(fish.home, '.bashrc')) === null &&
        fish.said.includes(fishFile),
      `${fish.said}\n${read(fishFile)}`,
    )
    // A Korn shell reads .profile when it starts as a login shell, as sh does, and is told what sh is told
    const ksh = await install('ksh', {}, { shell: '/bin/ksh' })
    check(
      'someone whose shell is ksh, which reads .profile, gets the line there and is told that a new terminal has the folder',
      ksh.code === 0 &&
        read(path.join(ksh.home, '.profile'))?.includes(`\nexport PATH='${path.dirname(ksh.it)}':"$PATH"\n`) &&
        ksh.said.includes(`Added ${path.dirname(ksh.it)} to your PATH, in ~/.profile. Open a new terminal, or run:  export PATH=`),
      `${ksh.said}\n${read(path.join(ksh.home, '.profile'))}`,
    )
    // nushell, elvish, xonsh, csh and tcsh never read .profile, and the line is not one they read. The line still goes
    // in .profile, where the session of a desktop may read it, and nothing is promised of a new terminal
    const mayNotRead = (r) =>
      `Your shell, nu, is not one It knows, and it may not read that file. If a new terminal does not find \`it\`, add ${path.dirname(r.it)} to the PATH in the file your shell reads when it starts.\n`
    const promised = /Added |Open a new terminal|every new terminal|On your PATH|or run:|export PATH/
    const nu = await install('nushell', {}, { shell: '/usr/bin/nu' })
    check(
      'someone whose shell the script does not know, as nushell, is told that their shell may not read .profile and which folder to add, and is offered no line and promised no new terminal',
      nu.code === 0 &&
        read(path.join(nu.home, '.profile'))?.includes(`\nexport PATH='${path.dirname(nu.it)}':"$PATH"\n`) &&
        nu.said.includes(`~/.profile was given the line that puts ${path.dirname(nu.it)} on the PATH. ${mayNotRead(nu)}`) &&
        !promised.test(nu.said),
      `${nu.said}\n${read(path.join(nu.home, '.profile'))}`,
    )
    const nuAgain = await install('nushell', {}, { shell: '/usr/bin/nu' })
    check(
      'installing again there adds the line no second time, and still says that the shell may not read the file that has it',
      nuAgain.code === 0 &&
        read(path.join(nuAgain.home, '.profile')).split('\nexport PATH=').length === 2 &&
        nuAgain.said.includes(`~/.profile has the line that puts ${path.dirname(nuAgain.it)} on the PATH. ${mayNotRead(nuAgain)}`) &&
        !promised.test(nuAgain.said),
      `${nuAgain.said}\n${read(path.join(nuAgain.home, '.profile'))}`,
    )
    const nuWatched = await install('nushell-watched', {}, { shell: '/usr/bin/nu', terminal: true })
    check(
      'at a terminal it is said in a line marked as one to mind, and not as done',
      nuWatched.code === 0 &&
        // The mark is yellow, and the colour ends before the words
        nuWatched.said.includes(
          `!\u001b[0m ~/.profile was given the line that puts ${path.dirname(nuWatched.it)} on the PATH. ${mayNotRead(nuWatched).trim()}`,
        ) &&
        !promised.test(nuWatched.said),
      nuWatched.said,
    )
    mkdirSync(path.join(tmp, 'tcsh'), { recursive: true })
    writeFileSync(path.join(tmp, 'tcsh', '.profile'), '# mine\n', { mode: 0o400 })
    const tcsh = await install('tcsh', {}, { shell: '/bin/tcsh' })
    check(
      'and where .profile cannot be changed, such a person is told to add the folder in the file their shell reads, with no line',
      tcsh.code === 0 &&
        read(path.join(tcsh.home, '.profile')) === '# mine\n' &&
        tcsh.said.includes(`Your PATH could not be changed. Add ${path.dirname(tcsh.it)} to it yourself, in the file your shell reads when it starts.\n`) &&
        !promised.test(tcsh.said),
      tcsh.said,
    )
    mkdirSync(path.join(tmp, 'bash'), { recursive: true })
    writeFileSync(path.join(tmp, 'bash', '.bash_profile'), '# mine\n')
    const bash = await install('bash', {}, { shell: '/usr/bin/bash' })
    check(
      'someone whose shell is bash, with a .bash_profile, gets it there and in .bashrc, and what was in the file stays',
      bash.code === 0 &&
        read(path.join(bash.home, '.bash_profile')).startsWith('# mine\n') &&
        read(path.join(bash.home, '.bash_profile')).includes('export PATH=') &&
        read(path.join(bash.home, '.bashrc'))?.includes('export PATH=') &&
        read(path.join(bash.home, '.profile')) === null,
      bash.said,
    )
    // What a login shell of bash's finds first on its PATH, started as a new terminal starts one
    const loginShell = async (r) =>
      // biome-ignore lint/suspicious/noTemplateCurlyInString: these are a shell's braces, in a shell's own script
      /^first=(.*)$/m.exec((await run('bash', ['-l', '-c', 'printf "first=%s\\n" "${PATH%%:*}"'], { PATH: '/usr/bin:/bin', HOME: r.home }, r.home)).said)?.[1]
    check(
      'and a login shell started there afterwards has the folder on its PATH',
      (await loginShell(bash)) === path.join(bash.folder, 'bin'),
      await loginShell(bash),
    )
    mkdirSync(path.join(tmp, 'bash-login'), { recursive: true })
    writeFileSync(path.join(tmp, 'bash-login', '.bash_login'), '# mine\n')
    const bashLogin = await install('bash-login', {}, { shell: '/usr/bin/bash' })
    check(
      'with a .bash_login and no .bash_profile, which is then the file a login shell reads, the line goes there, and a login shell has the folder on its PATH',
      bashLogin.code === 0 &&
        read(path.join(bashLogin.home, '.bash_login')).startsWith('# mine\n') &&
        read(path.join(bashLogin.home, '.bash_login')).includes('export PATH=') &&
        read(path.join(bashLogin.home, '.bashrc'))?.includes('export PATH=') &&
        read(path.join(bashLogin.home, '.profile')) === null &&
        (await loginShell(bashLogin)) === path.join(bashLogin.folder, 'bin'),
      `${bashLogin.said}\nfirst on a login shell's PATH: ${await loginShell(bashLogin)}`,
    )
    const bashNeither = await install('bash-neither', {}, { shell: '/usr/bin/bash' })
    check(
      'with neither, the line goes in .profile, which is made, and a login shell has the folder on its PATH',
      bashNeither.code === 0 &&
        read(path.join(bashNeither.home, '.profile'))?.includes('export PATH=') &&
        read(path.join(bashNeither.home, '.bashrc'))?.includes('export PATH=') &&
        (await loginShell(bashNeither)) === path.join(bashNeither.folder, 'bin'),
      `${bashNeither.said}\nfirst on a login shell's PATH: ${await loginShell(bashNeither)}`,
    )
    if (zshBinary) {
      mkdirSync(path.join(tmp, 'zdotdir', 'kept for zsh'), { recursive: true })
      const zdotdir = await install('zdotdir', { ZDOTDIR: path.join(tmp, 'zdotdir', 'kept for zsh') }, { shell: zshBinary })
      check(
        'someone whose zsh keeps its files in another folder gets the line in the file there, and none is made in their home',
        zdotdir.code === 0 &&
          read(path.join(tmp, 'zdotdir', 'kept for zsh', '.zshrc'))?.includes('export PATH=') &&
          read(path.join(zdotdir.home, '.zshrc')) === null &&
          zdotdir.said.includes(path.join(tmp, 'zdotdir', 'kept for zsh', '.zshrc')),
        zdotdir.said,
      )

      const customHome = path.join(tmp, 'zdotdir-local')
      const customDir = path.join(customHome, 'shell-files')
      mkdirSync(customDir, { recursive: true })
      writeFileSync(path.join(customHome, '.zshenv'), 'ZDOTDIR="$HOME/shell-files"\n')
      const local = await install('zdotdir-local', {}, { shell: zshBinary })
      check(
        'a nonexported ZDOTDIR is used by the installer and a fresh zsh finds It there',
        local.code === 0 &&
          read(path.join(customDir, '.zshrc'))?.includes('export PATH=') &&
          read(path.join(customHome, '.zshrc')) === null &&
          spawnSync(zshBinary, ['-i', '-c', 'command -v it'], { env: { HOME: customHome, PATH: '/usr/bin:/bin' }, encoding: 'utf8' }).stdout.trim() ===
            local.it,
        local.said,
      )
      mkdirSync(path.join(tmp, 'zsh-hung'), { recursive: true })
      writeFileSync(path.join(tmp, 'zsh-hung', '.zshenv'), 'sleep 60\n')
      const began = Date.now()
      const hung = await install('zsh-hung', {}, { shell: zshBinary })
      check(
        'hung zsh startup is bounded without timeout(1) and no unused profile is claimed to work',
        hung.code === 0 && Date.now() - began < 15_000 && read(path.join(hung.home, '.zshrc')) === null && /PATH file was left alone/.test(hung.said),
        hung.said,
      )
    }
    mkdirSync(path.join(tmp, 'mentioned'), { recursive: true })
    writeFileSync(path.join(tmp, 'mentioned', '.profile'), `# I once had ${path.join(tmp, 'mentioned', '.it', 'bin')} on my PATH\n`)
    const mentioned = await install('mentioned')
    check(
      'a profile that only mentions the folder still gets the line',
      read(path.join(mentioned.home, '.profile')).includes('\nexport PATH='),
      read(path.join(mentioned.home, '.profile')),
    )
    // The terminal `it uninstall` was run in keeps the PATH it had, with the folder on it, after the line was taken out of the shell's files
    const stale = path.join(tmp, 'stale', '.it', 'bin')
    const left = await install('stale', { PATH: `${stale}${path.delimiter}${plainEnv().PATH}` })
    check(
      'where the folder is on this terminal’s PATH and in none of the files the shell reads, as after It was taken off the machine, the line is added, so that a new terminal finds It too',
      left.code === 0 &&
        read(path.join(left.home, '.profile'))?.includes(`\nexport PATH='${stale}':"$PATH"\n`) &&
        /Added .* to your PATH, in ~\/\.profile/.test(left.said),
      `${left.said}\n${read(path.join(left.home, '.profile'))}`,
    )
    // A person who put the folder on their PATH themselves has it in a file of their own writing
    mkdirSync(path.join(tmp, 'own'), { recursive: true })
    const theirs = `export PATH="${path.join(tmp, 'own', '.it', 'bin')}:$PATH" # mine\n`
    writeFileSync(path.join(tmp, 'own', '.profile'), theirs)
    const own = await install('own', { PATH: `${path.join(tmp, 'own', '.it', 'bin')}${path.delimiter}${plainEnv().PATH}` })
    check(
      'where the folder is on the PATH because the person’s own file puts it there, that file is left as they wrote it',
      own.code === 0 && read(path.join(own.home, '.profile')) === theirs && !/Added |could not/.test(own.said),
      `${own.said}\n${read(path.join(own.home, '.profile'))}`,
    )
    // ---------- a computer that is to join an It that runs on another ----------
    // An It to join: it says under what address its backend signs, and makes a machine for a key and an invite
    const joinedWith = []
    const it = await serve((req, res) => {
      const chunks = []
      req
        .on('data', (c) => chunks.push(c))
        .on('end', () => {
          const answer = (value) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value))
          if (req.method === 'GET' && req.url === '/cli/config') return answer({ protocol: 1, issuer: 'http://127.0.0.1:1' })
          if (req.method === 'POST' && req.url === '/bridge/enroll') {
            joinedWith.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
            return answer({ machine: 'machine-2' })
          }
          res.writeHead(404).end()
        })
    })
    const there = `http://127.0.0.1:${it.address().port}`
    const JOIN = ['login', '--url', there, '--code', 'Ab3dEf6hIj9kLm2nOp5q', '--name', 'the laptop', '--no-setup']
    const begun = (r) => ['service.json', 'backend'].filter((name) => existsSync(path.join(r.folder, name)))
    const joining = await install('joining', {}, { args: JOIN })
    check(
      'given the command that joins an It on another computer, the script installs the program and joins with it, and sets no It up here',
      joining.code === 0 &&
        runs(joining.it, joining.home) !== undefined &&
        joinedWith.length === 1 &&
        joinedWith[0].code === 'Ab3dEf6hIj9kLm2nOp5q' &&
        joinedWith[0].name === 'the laptop' &&
        JSON.parse(read(path.join(joining.folder, 'machine.json')) ?? '{}').at === there &&
        begun(joining).length === 0 &&
        /"machine": "machine-2"/.test(joining.said) &&
        !/ setup$/m.test(joining.said),
      `${joining.said}\n${JSON.stringify(joinedWith)}\nbegun: ${begun(joining)}`,
    )
    const joiningLed = await install('joining-led', {}, { args: JOIN, terminal: true })
    check(
      'and at a terminal too, where an install by itself goes on to set It up: the person is not led through a setup, and the machine has joined',
      joiningLed.code === 0 &&
        joinedWith.length === 2 &&
        JSON.parse(read(path.join(joiningLed.folder, 'machine.json')) ?? '{}').at === there &&
        begun(joiningLed).length === 0 &&
        /Installed in /.test(joiningLed.said) &&
        /"machine": "machine-2"/.test(joiningLed.said) &&
        !/Backend program|Background service/.test(joiningLed.said),
      `${joiningLed.said}\nbegun: ${begun(joiningLed)}`,
    )
    const notJoining = await install('not-joining', {}, { args: ['setup', '--none'] })
    check(
      'given anything else after it, the script says what it takes and installs nothing',
      notJoining.code === 2 && /It does not know what to do with "setup"\. Nothing was installed\./.test(notJoining.said) && !existsSync(notJoining.folder),
      `${notJoining.code}\n${notJoining.said}`,
    )
    await new Promise((resolve) => it.close(resolve))
    const quiet = await install('quiet', { IT_INSTALL_NO_PATH: '1' })
    check(
      'asked to leave the PATH alone, it makes and changes no profile',
      quiet.code === 0 && read(path.join(quiet.home, '.profile')) === null && !/PATH/.test(quiet.said),
      quiet.said,
    )

    // ---------- a folder whose name a shell would read as more than a name ----------
    const marker = path.join(tmp, 'RAN')
    const odd = await install('odd', { IT_HOME: path.join(tmp, 'odd', `it's "here" $(touch ${marker}) $HOME`) })
    const profile = path.join(odd.home, '.profile')
    // The profile is read by a shell, as it would be when the person next opens a terminal,
    // and that shell is asked what it then finds first on the PATH
    // biome-ignore lint/suspicious/noTemplateCurlyInString: these are a shell's braces, in a shell's own script
    const first = (await run('sh', ['-c', '. "$1" && printf %s "${PATH%%:*}"', 'sh', profile], { PATH: '/usr/bin:/bin', HOME: odd.home }, odd.home)).said
    check(
      'the folder goes on the PATH exactly as it is named, and nothing in its name is run',
      odd.code === 0 && existsSync(odd.it) && first === path.join(odd.folder, 'bin') && !existsSync(marker),
      `${odd.said}\nfirst on the PATH: ${first}`,
    )
    // The command the person is told to run next is run as it was printed
    const told = printed(odd)
    const next = await asPrinted(told.next.replace(/ setup$/, ' --version'), odd)
    check(
      'and the command it prints for the next step works as printed, in a folder with spaces and quotes',
      next.status === 0 && /"version"/.test(next.said) && !existsSync(marker),
      `${told.next}\n${next.said}`,
    )
    // A name that a shell's own `echo` would rewrite on the way to the screen: a backslash and
    // three digits become the quote that ends the name, and what follows it becomes a command
    const escaped = await install('escaped', { IT_HOME: path.join(tmp, 'escaped', `x\\047;touch ${marker};#`) })
    const copied = printed(escaped)
    const started = await asPrinted(copied.next.replace(/ setup$/, ' --version'), escaped)
    const onPath = await asPrinted(`${copied.path}; printf %s "\${PATH%%:*}"`, escaped)
    check(
      'every command it prints is the command that was meant, and running each as printed runs nothing in the name, backslashes and all',
      escaped.code === 0 && started.status === 0 && /"version"/.test(started.said) && onPath.said === path.join(escaped.folder, 'bin') && !existsSync(marker),
      `${escaped.said}\n${started.said}\n${onPath.said}`,
    )
    const relative = await install('relative', { IT_HOME: '-kept-here' })
    check(
      'a folder named by a relative path, even one that begins with a dash, is taken from where the script was run',
      relative.code === 0 && existsSync(path.join(relative.home, '-kept-here', 'bin', 'it')),
      relative.said,
    )

    // ---------- what is already there, where the install writes ----------
    // Links where the three files go in an It folder: one to a file of the person's own, one to
    // a folder, and one to nowhere, which a write through it would make
    const linked = path.join(tmp, 'linked')
    mkdirSync(path.join(linked, '.it', 'bin'), { recursive: true })
    writeFileSync(path.join(linked, '.it', 'installation.json'), '{"product":"It","format":1,"about":"This folder holds an installation of It."}\n')
    mkdirSync(path.join(linked, 'folder'))
    writeFileSync(path.join(linked, 'mine'), 'KEEP THIS\n')
    symlinkSync(path.join(linked, 'mine'), path.join(linked, '.it', 'bin', 'it'))
    symlinkSync(path.join(linked, 'folder'), path.join(linked, '.it', 'LICENSE.md'))
    symlinkSync(path.join(linked, 'nowhere'), path.join(linked, '.it', 'THIRD_PARTY_NOTICES.md'))
    // And one where the program keeps its note about usage reporting, which an install has nothing to write to
    symlinkSync(path.join(linked, 'nowhere-either'), path.join(linked, '.it', 'telemetry.json'))
    const overLinks = await install('linked', {}, { terminal: true })
    check(
      'a link where a file is to go is replaced by the file itself, and nothing is written to wherever it led',
      overLinks.code === 0 &&
        ['bin/it', 'LICENSE.md', 'THIRD_PARTY_NOTICES.md'].every((f) => lstatSync(path.join(overLinks.folder, f)).isFile()) &&
        readFileSync(overLinks.it).equals(readFileSync(path.join(built, program))) &&
        read(path.join(linked, 'mine')) === 'KEEP THIS\n' &&
        readdirSync(path.join(linked, 'folder')).length === 0 &&
        !existsSync(path.join(linked, 'nowhere')),
      `${overLinks.said}\n${readdirSync(linked).join(' ')}`,
    )
    check(
      'and nothing is written through a link that stands where the program keeps its note about usage reporting',
      !existsSync(path.join(linked, 'nowhere-either')) && lstatSync(path.join(linked, '.it', 'telemetry.json')).isSymbolicLink(),
      readdirSync(linked).join(' '),
    )
    // A profile that is a link is the person's own doing, and the line goes where it leads
    const dotfiles = path.join(tmp, 'dotfiles')
    mkdirSync(path.join(dotfiles, 'kept-elsewhere'), { recursive: true })
    writeFileSync(path.join(dotfiles, 'kept-elsewhere', 'profile'), '# mine\n')
    symlinkSync(path.join(dotfiles, 'kept-elsewhere', 'profile'), path.join(dotfiles, '.profile'))
    const throughLink = await install('dotfiles')
    check(
      'a profile that is a link to a file kept elsewhere gets the line in that file, and stays a link',
      throughLink.code === 0 &&
        lstatSync(path.join(dotfiles, '.profile')).isSymbolicLink() &&
        read(path.join(dotfiles, 'kept-elsewhere', 'profile')).startsWith('# mine\n') &&
        read(path.join(dotfiles, 'kept-elsewhere', 'profile')).includes('\nexport PATH='),
      throughLink.said,
    )

    // ---------- all three files, or none ----------
    // An install that is stopped once the program is in place and before the license is
    const failsOnce = mvThat(
      'mv-fails-once',
      (dir) => `if [ ! -e "${dir}/failed" ]; then : > "${dir}/failed"; echo "mv: a stand-in refuses this once" >&2; exit 1; fi`,
    )
    const kept = await install('kept', { IT_VERSION: 'other' })
    const half = await install('kept', { PATH: failsOnce.PATH })
    check(
      'an install that fails once the program has been replaced puts back what was there, so that no release is left beside another release’s terms',
      kept.code === 0 &&
        half.code !== 0 &&
        existsSync(path.join(failsOnce.dir, 'failed')) &&
        whole(half, other) &&
        nothingOfItsOwn(half) &&
        nothingLeftBehind(half),
      `${half.said}\n${readdirSync(half.folder).join(' ')}`,
    )
    rmSync(path.join(failsOnce.dir, 'failed'), { force: true })
    const none = await install('none-yet', { PATH: failsOnce.PATH })
    check(
      'and where nothing was installed before, it leaves nothing installed',
      none.code !== 0 && !existsSync(none.it) && !existsSync(path.join(none.folder, 'LICENSE.md')) && nothingOfItsOwn(none) && nothingLeftBehind(none),
      `${none.said}\n${readdirSync(none.folder).join(' ')}`,
    )
    // The same failure, where the notices this run downloaded have gone from its folder by then:
    // the notices that were installed before are not this run's to remove
    const losesNotices = mvThat(
      'mv-loses-notices',
      (dir) =>
        `if [ ! -e "${dir}/failed" ]; then : > "${dir}/failed"; rm -f "$(dirname "$3")/notices"; echo "mv: a stand-in refuses this once" >&2; exit 1; fi`,
    )
    const untouched = await install('untouched', { IT_VERSION: 'other' })
    const lostNotices = await install('untouched', { PATH: losesNotices.PATH })
    check(
      'putting back removes only a file this run put there: the notices of the earlier install stay though this run’s own have gone missing',
      untouched.code === 0 && lostNotices.code !== 0 && whole(lostNotices, other) && nothingOfItsOwn(lostNotices),
      `${lostNotices.said}\n${readdirSync(lostNotices.folder).join(' ')}`,
    )
    // And where the license can be moved neither in nor back: what was there never left its place, since it is
    // kept aside under a second name and not by moving it, so the earlier install is whole and nothing is left over
    const refusesAlways = mvThat('mv-refuses-always', () => 'echo "mv: a stand-in refuses this" >&2; exit 1')
    const before = await install('cannot-put-back', { IT_VERSION: 'other' })
    const stuck = await install('cannot-put-back', { PATH: refusesAlways.PATH })
    const keptIn = readdirSync(stuck.folder).filter((f) => f.startsWith('.install.'))
    check(
      'a file that can be moved neither in nor back never left its place: the earlier install is whole, and nothing of this run is left beside it',
      before.code === 0 &&
        stuck.code !== 0 &&
        keptIn.length === 0 &&
        read(path.join(stuck.folder, 'LICENSE.md')) === otherHolds['LICENSE.md'] &&
        !stuck.said.includes('could be put back') &&
        readFileSync(stuck.it).equals(readFileSync(path.join(other, program))) &&
        !existsSync(path.join(stuck.folder, '.installing')),
      `${stuck.said}\n${readdirSync(stuck.folder).join(' ')}`,
    )
    // Where what is there can be kept aside only as a copy (a disk that gives a file no second
    // name), and the copy stops half way, as on a disk that fills: the half is never taken for
    // what was there, and the program that was installed is still the whole of itself
    const halfCopy = path.join(tmp, 'copy-stops-half-way')
    mkdirSync(halfCopy)
    writeFileSync(path.join(halfCopy, 'ln'), '#!/bin/sh\nfor last; do :; done\ncase "$last" in */old.*) exit 1 ;; esac\nexec /bin/ln "$@"\n', { mode: 0o755 })
    writeFileSync(
      path.join(halfCopy, 'cp'),
      '#!/bin/sh\nfor last; do :; done\ncase "$last" in */old.*) printf half > "$last"; echo "cp: a stand-in stops half way" >&2; exit 1 ;; esac\nexec /bin/cp "$@"\n',
      { mode: 0o755 },
    )
    const wholeBefore = await install('half-copy', { IT_VERSION: 'other' })
    const halved = await install('half-copy', { PATH: `${halfCopy}${path.delimiter}${process.env.PATH}` })
    check(
      'a copy kept aside that stopped half way is never put back as what was there: the earlier install is whole, and nothing of this run is left beside it',
      wholeBefore.code === 0 &&
        halved.code !== 0 &&
        readFileSync(halved.it).equals(readFileSync(path.join(other, program))) &&
        read(path.join(halved.folder, 'LICENSE.md')) === otherHolds['LICENSE.md'] &&
        readdirSync(halved.folder).filter((f) => f.startsWith('.install.')).length === 0 &&
        readdirSync(path.dirname(halved.it)).join(' ') === path.basename(halved.it),
      `${halved.said}\n${readdirSync(halved.folder).join(' ')}\n${readdirSync(path.dirname(halved.it)).join(' ')}`,
    )
    // What it prints goes to a program that has stopped reading, as in `... | sh | head -1`
    const unread = await install('unread', {}, { first: 'sleep 0.3', started: (child) => child.stdout.destroy() })
    check(
      'an install whose words cannot be written any more stops, says so by its exit, and leaves nothing of its own behind',
      unread.code === 141 && nothingOfItsOwn(unread) && nothingLeftBehind(unread),
      `${unread.code} ${unread.said}\n${existsSync(unread.folder) ? readdirSync(unread.folder).join(' ') : ''}`,
    )
    // Two installs at once: the first is held at that same point, with the lock, while the second runs
    const waits = mvThat('mv-waits', (dir) => `: > "${dir}/reached"; while [ ! -e "${dir}/go" ]; do sleep 0.1; done`)
    const earlier = install('both', { IT_VERSION: 'other', PATH: waits.PATH })
    const reached = await until(() => existsSync(path.join(waits.dir, 'reached')))
    const second = await install('both')
    writeFileSync(path.join(waits.dir, 'go'), '')
    const earlierDone = await earlier
    check(
      'of two installs at once into one folder, the second is told another is at work and changes nothing, and the first finishes whole',
      reached &&
        second.code !== 0 &&
        /Another install of It/.test(second.said) &&
        earlierDone.code === 0 &&
        whole(earlierDone, other) &&
        nothingOfItsOwn(earlierDone),
      `${second.said}\n${earlierDone.said}\n${readdirSync(earlierDone.folder).join(' ')}`,
    )
    const afterwards = await install('both')
    check(
      'and the next install, once the first has finished, replaces all three',
      afterwards.code === 0 && whole(afterwards, latest) && nothingOfItsOwn(afterwards),
      afterwards.said,
    )
    // Stopped by a signal in the middle of its downloads, over what the last install left. A
    // shell acts on a signal once the command it is waiting for has ended, so the download is
    // let finish after the signal is sent. The signal is the shell's from the moment it is
    // sent, and the shell meets it when it next runs, which is before it can find that its
    // command has ended: nothing has to be waited for in between.
    let downloading
    const cut = install('both', { IT_VERSION: 'held' }, { started: (child) => (downloading = child) })
    const reachedTheLicense = await until(() => reachedHeld)
    const signalSent = downloading.kill('SIGTERM')
    letGo()
    const cutDone = await cut
    check(
      'an install stopped by a signal while it downloads changes nothing, clears up after itself, and says by its exit that it was stopped',
      reachedTheLicense && signalSent && cutDone.code === 143 && whole(cutDone, latest) && nothingOfItsOwn(cutDone) && nothingLeftBehind(cutDone),
      `signal sent: ${signalSent}; ${cutDone.code} ${cutDone.said}\n${readdirSync(cutDone.folder).join(' ')}`,
    )
    // A signal that comes while the three files are being replaced is not acted on: by then the
    // only way to leave one release's files together is to finish
    rmSync(path.join(waits.dir, 'reached'), { force: true })
    rmSync(path.join(waits.dir, 'go'), { force: true })
    let replacing
    const signalled = install('both', { IT_VERSION: 'other', PATH: waits.PATH }, { started: (child) => (replacing = child) })
    const reachedAgain = await until(() => existsSync(path.join(waits.dir, 'reached')))
    const signalSentAgain = replacing.kill('SIGTERM')
    writeFileSync(path.join(waits.dir, 'go'), '')
    const signalledDone = await signalled
    check(
      'an install sent a signal while it is replacing the three files finishes replacing them, and leaves nothing of its own behind',
      reachedAgain &&
        signalSentAgain &&
        signalledDone.code === 0 &&
        whole(signalledDone, other) &&
        nothingOfItsOwn(signalledDone) &&
        nothingLeftBehind(signalledDone),
      `signal sent: ${signalSentAgain}; ${signalledDone.code} ${signalledDone.said}\n${readdirSync(signalledDone.folder).join(' ')}`,
    )
    // An install that is still running holds its lock however long it takes. The first is held
    // where it was before, and its lock is made to look an hour old
    const longAgo = new Date(Date.now() - 3_600_000)
    rmSync(path.join(waits.dir, 'reached'), { force: true })
    rmSync(path.join(waits.dir, 'go'), { force: true })
    const slow = install('slow', { IT_VERSION: 'other', PATH: waits.PATH })
    const reachedSlow = await until(() => existsSync(path.join(waits.dir, 'reached')))
    const slowLock = path.join(tmp, 'slow', '.it', '.installing')
    for (const f of [path.join(slowLock, 'owner'), slowLock]) if (existsSync(f)) utimesSync(f, longAgo, longAgo)
    const impatient = await install('slow')
    writeFileSync(path.join(waits.dir, 'go'), '')
    const slowDone = await slow
    check(
      'an install that is still running keeps its lock however old the lock has grown, and the next is told which process holds it',
      reachedSlow &&
        impatient.code !== 0 &&
        /Another install of It, process \d+ on /.test(impatient.said) &&
        slowDone.code === 0 &&
        whole(slowDone, other) &&
        nothingOfItsOwn(slowDone),
      `${impatient.said}\n${slowDone.said}\n${readdirSync(slowDone.folder).join(' ')}`,
    )
    // A signal sent to everything an install started reaches the command that is moving a
    // file, which stops, and the install puts back what was there. The stand-in for `mv` waits
    // for good the first time the license is moved, and says which process it is
    const hangs = mvThat('mv-hangs', (dir) => `if [ ! -e "${dir}/pid" ]; then echo $$ > "${dir}/pid"; while :; do sleep 0.1; done; fi`)
    const isRunning = (pid) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    const beforeHung = await install('hung', { IT_VERSION: 'other' })
    const hung = install('hung', { PATH: hangs.PATH })
    const reachedHung = await until(() => Number(read(path.join(hangs.dir, 'pid'))) > 0)
    const moving = Number(read(path.join(hangs.dir, 'pid')))
    if (reachedHung) process.kill(moving, 'SIGTERM')
    const stopped = reachedHung && (await until(() => !isRunning(moving)))
    // One that took no notice is ended here, so that the test itself ends
    if (reachedHung && !stopped) process.kill(moving, 'SIGKILL')
    const hungDone = await hung
    check(
      'a command that is moving a file can be stopped by a signal, and the install then puts back what was there and gives up its lock',
      beforeHung.code === 0 && stopped && hungDone.code !== 0 && whole(hungDone, other) && nothingOfItsOwn(hungDone) && nothingLeftBehind(hungDone),
      `${hungDone.code} ${hungDone.said}\n${readdirSync(hungDone.folder).join(' ')}`,
    )
    // A lock nobody holds any more, and locks that somebody may. A lock names the process that
    // holds it and the machine that process is on
    const gone = Number(execFileSync('sh', ['-c', 'echo $$'], { encoding: 'utf8' }))
    const lockFor = (name, owner, old = false) => {
      const lock = path.join(tmp, name, '.it', '.installing')
      mkdirSync(lock, { recursive: true })
      if (owner) writeFileSync(path.join(lock, 'owner'), `${owner}\n`)
      if (old) utimesSync(lock, longAgo, longAgo)
      return lock
    }
    lockFor('left-locked', `${gone} ${os.hostname()}`)
    const leftLocked = await install('left-locked')
    check(
      'a lock left by an install that has stopped running does not stand in the way of the next',
      leftLocked.code === 0 && whole(leftLocked, latest) && nothingOfItsOwn(leftLocked),
      `${leftLocked.said}\n${readdirSync(leftLocked.folder).join(' ')}`,
    )
    // A lock whose process is running: this test's own
    const heldLock = lockFor('locked', `${process.pid} ${os.hostname()}`, true)
    const locked = await install('locked')
    check(
      'a lock whose process is running is left where it is, however old it is, and the install names that process and the folder to remove if it is no install',
      locked.code !== 0 &&
        locked.said.includes(`Another install of It, process ${process.pid} on ${os.hostname()}, is putting its files in`) &&
        locked.said.includes(`remove the folder ${heldLock} `) &&
        !existsSync(locked.it) &&
        read(path.join(heldLock, 'owner')) === `${process.pid} ${os.hostname()}\n`,
      `${locked.said}\n${readdirSync(locked.folder).join(' ')}`,
    )
    // One held on another machine that keeps the same folder, where a process's number says nothing here
    lockFor('locked-elsewhere', `${gone} another-machine`, true)
    const lockedElsewhere = await install('locked-elsewhere')
    check(
      'a lock held on another machine is left where it is, since nothing here can say whether its process is running',
      lockedElsewhere.code !== 0 && /Another install of It, process \d+ on another-machine,/.test(lockedElsewhere.said) && !existsSync(lockedElsewhere.it),
      lockedElsewhere.said,
    )
    // One that names nobody: its install was killed before it could, or has this moment made it
    lockFor('locked-by-nobody', '', true)
    const lockedByNobody = await install('locked-by-nobody')
    check(
      'a lock that names no process is left where it is, however old it is',
      lockedByNobody.code !== 0 &&
        /Another install of It is putting its files in/.test(lockedByNobody.said) &&
        !existsSync(lockedByNobody.it) &&
        readdirSync(lockedByNobody.folder).sort().join() === '.installing,bin',
      `${lockedByNobody.said}\n${readdirSync(lockedByNobody.folder).join(' ')}`,
    )
    // A lock of an install that is gone, which another install is this moment taking over
    const taken = lockFor('being-taken', `${gone} ${os.hostname()}`)
    mkdirSync(`${taken}.taking`)
    const beingTaken = await install('being-taken')
    check(
      'a lock that another install is taking over is left to that install, and the person is told of both folders to remove if none is running',
      beingTaken.code !== 0 &&
        /Another install of It/.test(beingTaken.said) &&
        beingTaken.said.includes(`${taken}.taking`) &&
        !existsSync(beingTaken.it) &&
        existsSync(path.join(taken, 'owner')),
      `${beingTaken.said}\n${readdirSync(beingTaken.folder).join(' ')}`,
    )

    // ---------- what an install that was killed left behind ----------
    // A folder of downloads names the install that made it, as a lock does
    const leftBy = (name, holds) => {
      const dir = path.join(tmp, 'leftovers', '.it', name)
      mkdirSync(dir, { recursive: true })
      for (const [file, text] of Object.entries(holds)) writeFileSync(path.join(dir, file), text)
      return dir
    }
    const abandoned = leftBy('.install.abandoned', { owner: `${gone} ${os.hostname()}\n`, program: 'half a download' })
    const holdsTheOld = leftBy('.install.holds-the-old', { owner: `${gone} ${os.hostname()}\n`, 'old.license': 'the only copy' })
    const inUse = leftBy('.install.in-use', { owner: `${process.pid} ${os.hostname()}\n`, program: 'a download under way' })
    const madeElsewhere = leftBy('.install.made-elsewhere', { owner: `${gone} another-machine\n`, program: 'half a download' })
    const unnamed = leftBy('.install.unnamed', { program: 'whose?' })
    const afterLeftovers = await install('leftovers')
    check(
      'the folder of downloads an install that was killed left behind is cleared by the next, and no other folder is: not one that holds a file moved aside, one whose install is running or is on another machine, or one that names no install',
      afterLeftovers.code === 0 &&
        whole(afterLeftovers, latest) &&
        !existsSync(abandoned) &&
        read(path.join(holdsTheOld, 'old.license')) === 'the only copy' &&
        existsSync(path.join(inUse, 'program')) &&
        existsSync(path.join(madeElsewhere, 'program')) &&
        existsSync(path.join(unnamed, 'program')),
      `${afterLeftovers.said}\n${readdirSync(afterLeftovers.folder).join(' ')}`,
    )

    // ---------- on a system with fewer commands ----------
    // No mktemp, so the folder for the downloads is made under a name that can be guessed, and
    // where there is a shasum, no sha256sum either
    const hasShasum = (process.env.PATH ?? '').split(path.delimiter).some((d) => existsSync(path.join(d, 'shasum')))
    const few = systemWithOnly(path.join(tmp, 'few-commands'), [
      ...['sh', 'uname', 'mkdir', 'rmdir', 'chmod', 'rm', 'mv', 'ln', 'curl', 'cut', 'tr', 'awk', 'sed', 'grep', 'basename', 'date', 'ls'],
      hasShasum ? 'shasum' : 'sha256sum',
    ])
    const sparse = await install('sparse', { PATH: few })
    check(
      'with no mktemp, and shasum in place of sha256sum, it installs all the same and leaves nothing of its own behind',
      sparse.code === 0 &&
        existsSync(sparse.it) &&
        readFileSync(sparse.it).equals(readFileSync(path.join(built, program))) &&
        readdirSync(sparse.folder).every((f) => !f.startsWith('.')),
      `${sparse.said}\n${existsSync(sparse.folder) ? readdirSync(sparse.folder).join(' ') : ''}`,
    )
    const noCurl = await install(
      'no-curl',
      { PATH: systemWithOnly(path.join(tmp, 'no-curl'), ['sh', 'uname', 'mkdir', 'chmod']) },
      { home: path.join(tmp, 'without-curl') },
    )
    check(
      'with no curl it says that curl is needed, and makes nothing',
      noCurl.code !== 0 && /Install curl first/.test(noCurl.said) && !existsSync(noCurl.folder),
      noCurl.said,
    )
    const noSums = await install(
      'no-sums',
      { PATH: systemWithOnly(path.join(tmp, 'no-sums'), ['sh', 'uname', 'mkdir', 'chmod', 'curl']) },
      { home: path.join(tmp, 'without-sums') },
    )
    check(
      'with neither sha256sum nor shasum it says that one is needed, and makes nothing',
      noSums.code !== 0 && /Install sha256sum or shasum first/.test(noSums.said) && !existsSync(noSums.folder),
      noSums.said,
    )
    // There, something put beforehand at the very name the folder would be given, leading elsewhere
    mkdirSync(path.join(tmp, 'planted', '.it'), { recursive: true })
    writeFileSync(path.join(tmp, 'planted', 'mine'), 'KEEP THIS\n')
    const planted = await install('planted', { PATH: few }, { first: 'ln -s "$HOME/mine" "$HOME/.it/.install.$$"' })
    check(
      'and a link put where that folder would be made stops the install, with nothing written to wherever it leads',
      planted.code !== 0 && !existsSync(planted.it) && read(path.join(tmp, 'planted', 'mine')) === 'KEEP THIS\n',
      planted.said,
    )

    // ---------- a Mac whose shell is run for the other kind of chip ----------
    // A shell started under translation on an Apple chip says the chip is Intel's. Stand-ins
    // for the two commands that are asked say what they say there, and sysctl says of the
    // processor what a Mac with a third-generation Core says, unless it is given another
    const mac = (name, translated, processor = MAC_IVY_BRIDGE) => {
      const dir = path.join(tmp, name)
      mkdirSync(dir)
      writeFileSync(path.join(dir, 'uname'), '#!/bin/sh\ncase "$1" in -s) echo Darwin ;; -m) echo x86_64 ;; esac\n', { mode: 0o755 })
      writeFileSync(
        path.join(dir, 'sysctl'),
        `#!/bin/sh\ncase "$2" in\n  sysctl.proc_translated) echo ${translated} ;;\n  machdep.cpu.features) echo '${processor}' ;;\nesac\n`,
        { mode: 0o755 },
      )
      return { PATH: `${dir}${path.delimiter}${process.env.PATH}` }
    }
    asked.length = 0
    await install('translated', mac('a-translated-shell', 1))
    const forTranslated = asked.join(' ')
    asked.length = 0
    await install('intel', mac('an-intel-mac', 0))
    const forIntel = asked.join(' ')
    check(
      'a shell run under translation on an Apple chip is given the program for that chip, and an Intel Mac the program for Intel',
      /\/it-darwin-arm64/.test(forTranslated) &&
        !/\/it-darwin-x64/.test(forTranslated) &&
        /\/it-darwin-x64/.test(forIntel) &&
        !/\/it-darwin-arm64/.test(forIntel),
      `${forTranslated}\n${forIntel}`,
    )

    // ---------- a Linux whose C library is too old, or is another one ----------
    // Stand-ins for the two commands that are asked say what they say on such a system
    const libc = (name, getconf, ldd) => {
      const dir = path.join(tmp, name)
      mkdirSync(dir)
      writeFileSync(path.join(dir, 'uname'), '#!/bin/sh\ncase "$1" in -s) echo Linux ;; -m) echo x86_64 ;; -n) echo there ;; esac\n', { mode: 0o755 })
      writeFileSync(path.join(dir, 'getconf'), `#!/bin/sh\n${getconf}\n`, { mode: 0o755 })
      writeFileSync(path.join(dir, 'ldd'), `#!/bin/sh\n${ldd}\n`, { mode: 0o755 })
      return { PATH: `${dir}${path.delimiter}${process.env.PATH}` }
    }
    // Told that it is on a Linux with an Intel chip, the script installs the program for one, which it starts to see that it
    // runs: so these two are for a machine that is one. On a Mac the script is still made to say what such a Linux would
    // ask for, by the check after them, which installs nothing.
    const onSuchALinux = process.platform === 'linux' && process.arch === 'x64'
    const oldLibc = onSuchALinux ? await install('old-libc', libc('an-older-linux', 'echo "glibc 2.34"', 'echo "ldd (GNU libc) 2.34"')) : null
    if (!oldLibc)
      console.log(
        '  --   the two checks of a Linux whose C library is old, or new enough, are left out here: they install the program for Linux on an Intel chip',
      )
    else
      check(
        'on a Linux whose C library is older than the backend program needs, the command is installed and it says that It cannot run there, in place of telling them to set it up',
        oldLibc.code === 0 &&
          existsSync(oldLibc.it) &&
          /It cannot run on this system/.test(oldLibc.said) &&
          /this system has 2\.34/.test(oldLibc.said) &&
          /it login/.test(oldLibc.said) &&
          !/connect your agents, with/.test(oldLibc.said),
        oldLibc.said,
      )
    const newLibc = onSuchALinux ? await install('new-libc', libc('a-newer-linux', 'echo "glibc 2.35"', 'echo "ldd (GNU libc) 2.35"')) : null
    if (newLibc)
      check(
        'and with the library the backend program needs, nothing of that is said',
        newLibc.code === 0 && existsSync(newLibc.it) && !/cannot run/.test(newLibc.said) && /connect your agents, with/.test(newLibc.said),
        newLibc.said,
      )
    const musl = await install(
      'musl',
      libc(
        'a-linux-with-musl',
        'echo "getconf: GNU_LIBC_VERSION: unknown variable" >&2; exit 1',
        'echo "musl libc (x86_64)" >&2; echo "Version 1.2.5" >&2; exit 1',
      ),
      { home: path.join(tmp, 'with-musl') },
    )
    check(
      'on a Linux with another C library it says that there is no program for it, and makes nothing',
      musl.code !== 0 && /has musl, as Alpine does/.test(musl.said) && !existsSync(musl.folder),
      musl.said,
    )

    // ---------- a processor without what the program for it needs ----------
    // On Linux the script reads the processor's flags from /proc/cpuinfo, which a test cannot
    // stand in for. So it is given a copy of the script that reads a file of the test's in its
    // place, with stand-ins that say it is on a Linux with an Intel chip. On an Intel Mac the
    // script asks sysctl, whose stand-in answers as that Mac would
    const shText = readFileSync(path.join(root, 'install/install.sh'), 'utf8')
    const reading = (name, flags) => {
      const cpuinfo = path.join(tmp, `${name}.cpuinfo`)
      if (flags !== undefined) writeFileSync(cpuinfo, `processor\t: 0\nflags\t\t: ${flags}\n\nprocessor\t: 1\nflags\t\t: ${flags}\n`)
      const script = path.join(tmp, `install-${name}.sh`)
      writeFileSync(script, shText.replaceAll('/proc/cpuinfo', cpuinfo))
      return script
    }
    const onIntelLinux = libc('an-intel-linux', 'echo "glibc 2.39"', 'echo "ldd (GNU libc) 2.39"')
    /** An install, and what it asked this machine's stand-in for the releases for */
    const askingFor = async (...how) => {
      asked.length = 0
      const r = await install(...how)
      return { ...r, asked: [...asked] }
    }
    const refused = (r, lacks) =>
      r.code !== 0 && r.said.includes(`It cannot run on this computer: its processor does not have ${lacks}. `) && !existsSync(r.folder) && r.asked.length === 0
    const wentOn = (r, file) => !/its processor does not have/.test(r.said) && r.asked.some((a) => a.endsWith(`/latest/download/${file}`))
    const penryn = await askingFor('cpu-penryn', onIntelLinux, { script: reading('penryn', LINUX_PENRYN) })
    const k10 = await askingFor('cpu-k10', onIntelLinux, { script: reading('k10', LINUX_K10) })
    check(
      'on a Linux whose processor lacks SSE4.2 or POPCNT it says which it lacks, and downloads and makes nothing',
      shText.includes('/proc/cpuinfo') &&
        refused(penryn, 'SSE4.2 and POPCNT') &&
        /On an Intel or AMD processor It needs SSE4\.2 and POPCNT/.test(penryn.said) &&
        refused(k10, 'SSE4.2'),
      `${penryn.said}\n${k10.said}`,
    )
    const nehalem = await askingFor('cpu-nehalem', onIntelLinux, { script: reading('nehalem', LINUX_NEHALEM) })
    const unreadable = await askingFor('cpu-unread', onIntelLinux, { script: reading('unread') })
    check(
      'and on one that has both, or whose flags cannot be read, it goes on to download the program',
      wentOn(nehalem, 'it-linux-x64') && wentOn(unreadable, 'it-linux-x64'),
      `${nehalem.said}\n${unreadable.said}`,
    )
    const oldMac = await askingFor('cpu-mac-penryn', mac('a-mac-with-a-penryn', 0, MAC_PENRYN))
    const avxMac = await askingFor('cpu-mac-ivy-bridge', mac('a-mac-with-an-ivy-bridge', 0))
    const translatedOld = await askingFor('cpu-translated', mac('a-translated-shell-told-of-no-sse', 1, MAC_PENRYN))
    check(
      'on an Intel Mac whose processor lacks SSE4.2 and POPCNT it says so and makes nothing, on one that has both and no AVX2 it goes on, and a shell run under translation is given the program for its own chip whatever it is told',
      refused(oldMac, 'SSE4.2 and POPCNT') && wentOn(avxMac, 'it-darwin-x64') && wentOn(translatedOld, 'it-darwin-arm64'),
      `${oldMac.said}\n${avxMac.said}\n${translatedOld.said}`,
    )

    // ---------- a script that did not all arrive ----------
    // `curl ... | sh` hands the shell the script as it comes. Cut short after the downloads and
    // before the files are put in place, it must do nothing at all
    const scriptText = readFileSync(path.join(root, 'install/install.sh'), 'utf8')
    const cutShort = path.join(tmp, 'install-cut-short.sh')
    writeFileSync(cutShort, scriptText.slice(0, scriptText.indexOf('\nreplacing=1\n') + 1))
    asked.length = 0
    const partial = await install('partial', {}, { script: cutShort })
    check(
      'a script cut short on its way runs none of what did arrive: nothing is asked for and nothing is made',
      scriptText.includes('\nreplacing=1\n') && partial.code !== 0 && asked.length === 0 && !existsSync(partial.folder),
      `${partial.said}\nasked: ${asked.join(' ')}`,
    )

    // And whole, handed to the shell the same way
    const throughAPipe = await install('through-a-pipe', {}, { first: 'cat "$1" | sh; exit' })
    check(
      'the whole script piped into a shell, as `curl ... | sh` runs it, installs',
      throughAPipe.code === 0 && whole(throughAPipe, latest) && nothingOfItsOwn(throughAPipe),
      throughAPipe.said,
    )

    // ---------- on a system whose commands read options as macOS's do ----------
    // They stop looking for options at the first plain argument, so a `--` after it is taken
    // for a file's name. The commands here do the same when POSIXLY_CORRECT is set, which is
    // how a mistake of that kind is caught without a Mac
    const strict = await install('strict', { POSIXLY_CORRECT: '1' })
    check(
      'where commands stop reading options at the first plain argument, as on macOS, it installs all the same, and keeps the folder to this user',
      strict.code === 0 && existsSync(strict.it) && (statSync(path.join(strict.home, '.it')).mode & 0o777) === 0o700 && !/chmod|No such file/.test(strict.said),
      strict.said,
    )

    // ---------- with no home at all ----------
    const homeless = await install('homeless', { HOME: undefined, USERPROFILE: undefined })
    check(
      'with neither HOME nor IT_HOME there is nowhere to install, and it says so before asking for anything',
      homeless.code !== 0 && /nowhere to install/.test(homeless.said),
      homeless.said,
    )
    const noHome = await install('nohome', { HOME: undefined, IT_HOME: path.join(tmp, 'nohome', 'it') })
    check(
      'with IT_HOME and no HOME it installs, and says the PATH was left alone',
      noHome.code === 0 && existsSync(noHome.it) && /PATH was left alone/.test(noHome.said),
      noHome.said,
    )
  }

  if (windows) {
    // A native Windows install forwards each login argument through either invocation form.
    const enrolled = []
    let refuseJoin = false
    const host = await serve((req, res) => {
      const chunks = []
      req
        .on('data', (chunk) => chunks.push(chunk))
        .on('end', () => {
          const answer = (value, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
          if (req.url === '/cli/config') return answer({ protocol: 1, issuer: 'http://127.0.0.1:1' })
          if (req.url === '/bridge/enroll') {
            if (refuseJoin) return answer({ error: 'invalid' }, 400)
            enrolled.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
            return answer({ machine: 'machine-windows' })
          }
          res.writeHead(404).end()
        })
    })
    try {
      const name = `Laptop "quoted" %USERNAME% $(throw) trailing${String.fromCharCode(92)}`
      const args = ['login', '--url', `http://127.0.0.1:${host.address().port}`, '--code', 'Ab3dEf6hIj9kLm2nOp5q', '--name', name, '--no-setup']
      for (const piped of [false, true]) {
        const joined = await install(`windows-join-${piped}`, {}, { args, piped })
        check(
          `Windows joins from ${piped ? 'downloaded text' : 'a script file'} with quoted arguments unchanged and no local setup`,
          joined.code === 0 &&
            enrolled.at(-1)?.name === name &&
            existsSync(path.join(joined.folder, 'machine.json')) &&
            !existsSync(path.join(joined.folder, 'service.json')) &&
            !existsSync(path.join(joined.folder, 'backend')) &&
            !/ setup$/m.test(joined.said),
          joined.said,
        )
      }
      refuseJoin = true
      const refused = await install('windows-join-refused', {}, { args, piped: true })
      check(
        'Windows reports a refused join separately from a completed installation',
        refused.code !== 0 &&
          existsSync(refused.it) &&
          /installed, but joining failed/.test(refused.flat) &&
          !existsSync(path.join(refused.folder, 'service.json')),
        refused.said,
      )
      const invalid = await install('windows-command-refused', {}, { args: ['setup', '--none'] })
      check('Windows refuses a command other than login before installing anything', invalid.code !== 0 && !existsSync(invalid.folder), invalid.said)
    } finally {
      await new Promise((resolve) => host.close(resolve))
    }

    // ---------- a bare `it`, which Windows PowerShell has another command for ----------
    // Windows comes with Pester, a test framework whose own command is called `It`, and PowerShell
    // reads names without regard to capitals: wherever It's folder is not on the PATH, a bare `it`
    // is Pester's, and what it says is about a Describe block. The folder goes on the PATH that
    // Windows keeps for the account, in the registry, which a test leaves alone on a person's
    // machine. So this is run only where CI is set, on a machine that is thrown away afterwards,
    // and the folder is taken off that PATH again when it ends.
    if (process.env.CI) {
      const pester = await inPowerShell('Get-Command it | ForEach-Object { "$($_.CommandType) $($_.Source)" }', {
        folder: path.join(tmp, 'windows-pester', '.it'),
        home: tmp,
      })
      check(
        'Windows PowerShell takes a bare `it` for Pester’s command where It’s folder is not on the PATH',
        /^Function Pester\s*$/m.test(pester.said),
        pester.said,
      )
      const typed = await install(
        'windows-pester',
        { IT_INSTALL_NO_PATH: undefined },
        { piped: true, after: "Write-Output ('typed next: ' + (Get-Command it).CommandType + ' ' + ((it --version) -join ''))" },
      )
      try {
        check(
          'in the PowerShell that installed it, a bare `it` typed next runs It and not Pester’s command',
          typed.code === 0 && /typed next: Application .*"version"/.test(typed.flat) && !/Describe/.test(typed.said),
          typed.said,
        )
        // A terminal opened afterwards has the PATH Windows keeps: the machine's, then the account's
        const fresh = await inPowerShell(
          "$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User'); powershell -NoProfile -Command \"Write-Output ('fresh: ' + (Get-Command it).CommandType + ' ' + ((it --version) -join ''))\"",
          typed,
        )
        check(
          'in a PowerShell opened after the install, with Pester there, a bare `it` runs It',
          fresh.status === 0 && /fresh: Application .*"version"/.test(fresh.said.replace(/\s+/g, ' ')) && !/Describe/.test(fresh.said),
          fresh.said,
        )
        // An app that was open before the install runs its commands with the PATH it started with,
        // and there the program's whole path, as setup gives it to an agent, is what runs It
        const byPath = await inPowerShell(`${typed.it.replaceAll('\\', '/')} --version`, typed)
        check(
          'where the folder is not on the PATH, the program’s whole path with forward slashes runs It',
          byPath.status === 0 && /"version"/.test(byPath.said) && !/Describe/.test(byPath.said),
          byPath.said,
        )
      } finally {
        const dir = path.join(typed.folder, 'bin').replaceAll("'", "''")
        const undone = await inPowerShell(
          `$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment'); $kept = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames); $kind = $key.GetValueKind('Path'); $key.SetValue('Path', (@($kept -split ';' | Where-Object { $_ -and $_ -ne '${dir}' }) -join ';'), $kind); $key.Close(); Write-Output ([Environment]::GetEnvironmentVariable('Path', 'User'))`,
          typed,
        )
        check('the folder is taken off the account’s PATH again', undone.status === 0 && !undone.said.includes(path.join(typed.folder, 'bin')), undone.said)
      }
    }

    // ---------- a processor without SSE4.2 ----------
    // Windows is asked through IsProcessorFeaturePresent, which cannot be made to say no for
    // SSE4.2 on a processor that has it. So a copy of the script asks instead for 3DNow!, which
    // Windows reports on none of Intel's processors and on none of AMD's from Bulldozer on, and
    // is otherwise as it is: the type it asks through is made, and the kind of processor read
    const ps1Text = readFileSync(path.join(root, 'install/install.ps1'), 'utf8')
    const asking3dNow = path.join(tmp, 'install-asks-for-3dnow.ps1')
    writeFileSync(asking3dNow, ps1Text.replace('IsProcessorFeaturePresent(38)', 'IsProcessorFeaturePresent(7)'))
    asked.length = 0
    const oldProcessor = await install('windows-old-processor', {}, { script: asking3dNow })
    check(
      'on a processor that Windows says has no SSE4.2, it says so, and downloads and makes nothing',
      ps1Text.includes('IsProcessorFeaturePresent(38)') &&
        oldProcessor.code !== 0 &&
        /It cannot run on this computer: its processor does not have SSE4\.2\. On an Intel or AMD processor It needs SSE4\.2 and POPCNT/.test(
          oldProcessor.flat,
        ) &&
        !existsSync(oldProcessor.folder) &&
        asked.length === 0,
      `${oldProcessor.said}\nasked: ${asked.join(' ')}`,
    )

    // ---------- a folder whose name PowerShell would read as more than a name ----------
    // Run as printed, the name would write a file where the command was run
    const odd = await install('odd', { IT_HOME: path.join(tmp, 'odd', "it's $(Set-Content RAN 1) `here") })
    const told = printed(odd)
    const next = await asPrinted(told.next.replace(/ setup$/, ' --version'), odd)
    check(
      'the command it prints is the command that was meant, and running it as printed runs nothing in the name',
      odd.code === 0 && existsSync(odd.it) && next.status === 0 && /"version"/.test(next.said) && !existsSync(path.join(odd.home, 'RAN')),
      `${odd.said}\n${next.said}`,
    )

    // ---------- taken off the machine again, by the program that is in the folder ----------
    // On Windows a program that is running cannot delete its own file. It moves itself out of
    // the folder first, to where temporary files are kept, and leaves Windows one line to run
    // the next time the person signs in, which deletes it there.
    const gone = await install('gone')
    const asideIn = () => readdirSync(os.tmpdir()).filter((name) => /^it-removed-\d+-[0-9a-z]+(-full)?\.exe$/.test(name))
    const asideBefore = asideIn()
    const off = await run(gone.it, ['uninstall', '--yes'], { ...plainEnv(), HOME: gone.home, USERPROFILE: gone.home, IT_HOME: gone.folder }, gone.home)
    let said = null
    try {
      said = JSON.parse(off.said.slice(off.said.indexOf('{')))
    } catch {}
    check(
      'the program takes It off the machine by itself: its own folder is deleted whole, the two programs in it included, and nothing is left for the person to do',
      gone.code === 0 && off.status === 0 && said?.removed === true && said.left === undefined && !existsSync(gone.folder),
      `${off.said}\nstill there: ${existsSync(gone.folder) ? readdirSync(gone.folder).join(' ') : 'nothing'}`,
    )
    const aside = asideIn().filter((name) => !asideBefore.includes(name))
    const RUN_ONCE = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce'
    // What Windows was left to run: each of its lines that is one of these, by its name and what it runs
    const leftToRun = () =>
      [...spawnSync('reg.exe', ['query', RUN_ONCE], { encoding: 'utf8' }).stdout.matchAll(/^\s+(ItRemoved[0-9a-z-]+)\s+REG_SZ\s+(.*?)\s*$/gm)].map(
        ([, name, line]) => ({ name, line }),
      )
    const queue = 'HKCU\\Software\\It\\PendingRemoval'
    // The queue keeps the path as the system names it, with no short 8.3 name in it
    const kept = ({ name }) => spawnSync('reg.exe', ['query', queue, '/v', name], { encoding: 'utf8' }).stdout
    const mine = leftToRun().filter((one) => aside.some((file) => kept(one).includes(path.join(realpathSync.native(os.tmpdir()), file))))
    check(
      'the two programs it moved out of the folder to do that are where it said, and Windows is left a line for each that deletes it the next time the person signs in',
      aside.length === 2 &&
        mine.length === 2 &&
        mine.every(({ line }) => line.startsWith('powershell.exe ') && line.length <= 260 && !aside.some((file) => line.includes(file))) &&
        aside.every((file) => said?.said?.some((line) => line.includes(path.join(os.tmpdir(), file)) && /next time you sign in/.test(line))),
      `${aside.join(' ')}\n${JSON.stringify(leftToRun())}\n${off.said}`,
    )
    // Each line, run as Windows will run it. The runner is never signed in to again, so it is run here, and taken out of what Windows is to run
    for (const { line } of mine) {
      const args = line.slice('powershell.exe '.length).replaceAll("'", "''")
      await inPowerShell(`$p = [Diagnostics.Process]::Start('powershell.exe', '${args}'); $p.WaitForExit(); exit $p.ExitCode`, gone)
    }
    for (const { name } of mine) {
      spawnSync('reg.exe', ['delete', RUN_ONCE, '/v', name, '/f'])
      spawnSync('reg.exe', ['delete', queue, '/v', name, '/f'])
    }
    check(
      'and each line, run as it is written, deletes one',
      aside.length === 2 && aside.every((file) => !existsSync(path.join(os.tmpdir(), file))),
      asideIn().join(' '),
    )
  }

  // ---------- over a program that is there already, and over one that is running ----------
  const over = await install('over')
  const overAgain = await install('over')
  check(
    'a second install over the first puts all three files in place again, and leaves nothing else',
    over.code === 0 &&
      overAgain.code === 0 &&
      whole(overAgain, latest) &&
      /^\d+\.\d+\.\d+$/.test(runs(overAgain.it, overAgain.home)) &&
      nothingLeftBehind(overAgain) &&
      nothingOfItsOwn(overAgain),
    `${overAgain.said}\n${readdirSync(path.join(over.folder, 'bin')).join(' ')}`,
  )
  // The installed program is started on something that waits: a hook reads what its agent app
  // sends it, and here nothing is sent until the test is done with it
  const startHook = () => {
    const env = { ...plainEnv(), HOME: over.home, USERPROFILE: over.home, IT_HOME: over.folder }
    // As in an agent app on a person's machine. With one of these a hook goes the way every other command does
    for (const name of Object.keys(env)) if (/^(CI|(https?|all)_proxy)$/i.test(name)) delete env[name]
    const child = spawn(over.it, ['hook', 'codex'], { env, stdio: ['pipe', 'pipe', 'ignore'] })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    return { child, ended: new Promise((resolve) => child.on('close', (code) => resolve({ code, out }))) }
  }
  const { child: running, ended } = startHook()
  // It is running once the system has started it: from then on the file is a running program's.
  // That it then waits, and does not end by itself, is seen in that it is still running when
  // the install over it is done.
  const wasRunning =
    (await new Promise((resolve) => {
      running.once('spawn', () => resolve(true))
      running.once('error', () => resolve(false))
    })) && running.exitCode === null
  const overRunning = await install('over')
  // Windows will not remove a program that is running, so there the old one stays, under another name
  const aside = readdirSync(path.join(over.folder, 'bin')).filter((f) => !['it', 'it.exe', path.basename(full(over))].includes(f))
  check(
    'an install while the installed program is running replaces it all the same, and the one that is running runs on',
    wasRunning &&
      running.exitCode === null &&
      overRunning.code === 0 &&
      whole(overRunning, latest) &&
      /^\d+\.\d+\.\d+$/.test(runs(overRunning.it, overRunning.home)) &&
      (windows ? aside.length === 1 && /^it\.old\.\d+\.exe$/.test(aside[0]) : aside.length === 0),
    `${overRunning.said}\n${aside.join(' ')}`,
  )
  // Now it is told of a tool that has ended, with a click waiting for it at a stand-in for the
  // connector. What it prints with is a part of the program that it loads only then, when
  // another program has long taken its place. And then the new program is asked the same.
  const token = 'a'.repeat(48)
  const questions = []
  const connector = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      const seal = (what) => createHmac('sha256', token).update(`${req.headers['x-it-nonce']}\n${what}`).digest('hex')
      const proven = windows ? req.headers['x-it-mac'] === seal(`${req.method}\n${req.url}\n${body}`) : req.headers['x-it-token'] === token
      questions.push({ to: req.url.split('?')[0], body, proven })
      const answer = JSON.stringify(req.url.startsWith('/clicks') ? { clicks: [{ id: 'k1', text: '[It] pressed “ja”', receipt: 'r1' }] } : { ok: true })
      res.writeHead(200, windows ? { 'x-it-mac': seal(`200\n${answer}`) } : {}).end(answer)
    })
  })
  const socket = path.join(tmp, 's')
  await new Promise((resolve) => (windows ? connector.listen(0, '127.0.0.1', resolve) : connector.listen(socket, resolve)))
  const connectorFile = path.join(over.folder, 'connector.json')
  writeFileSync(connectorFile, JSON.stringify({ token, ...(windows ? { port: connector.address().port } : { socket }) }))
  for (const [name, { child, ended: done }] of [
    ['the program that was replaced while it ran', { child: running, ended }],
    ['the program that took its place', startHook()],
  ]) {
    questions.length = 0
    child.stdin.end(JSON.stringify({ session_id: 'thread-1', hook_event_name: 'PostToolUse', cwd: tmp }))
    const { code, out } = await done
    check(
      `${name} hands a waiting click to the agent as a tool ends, and says that it has`,
      code === 0 &&
        out.includes('[It] pressed “ja”') &&
        questions.map(({ to }) => to).join(' ') === '/clicks /marked /ack' &&
        questions.every(({ proven }) => proven) &&
        JSON.parse(questions[2].body).ids.join() === 'k1',
      `${code} ${out}\n${JSON.stringify(questions)}`,
    )
  }
  await new Promise((resolve) => connector.close(resolve))
  rmSync(connectorFile)
  // Windows lets go of a program's file a moment after the program has ended. The old program
  // stays there under another name, and can be opened for writing once it has been let go of.
  if (windows)
    for (const name of aside)
      await until(() => {
        try {
          closeSync(openSync(path.join(over.folder, 'bin', name), 'r+'))
          return true
        } catch {
          return false
        }
      })
  const overEnded = await install('over')
  check(
    'and once that program has ended, the next install leaves nothing in the folder but the new program',
    overEnded.code === 0 && whole(overEnded, latest) && nothingLeftBehind(overEnded) && nothingOfItsOwn(overEnded),
    `${overEnded.said}\n${readdirSync(path.join(over.folder, 'bin')).join(' ')}`,
  )
  if (windows) {
    // The folder's own list of who may open it, rule by rule, and whether it takes any more from
    // the folder it is in. Each rule is printed as who it names, what it allows, and whether
    // what is inside the folder takes it too
    const access = await inPowerShell(
      [
        `$a = Get-Acl -LiteralPath '${over.folder.replaceAll("'", "''")}'`,
        '$rules = @($a.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | ForEach-Object { "$($_.IdentityReference.Value)/$($_.AccessControlType)/$($_.FileSystemRights)/$($_.InheritanceFlags)" } | Sort-Object)',
        '$want = @(@([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, "S-1-5-18", "S-1-5-32-544") | ForEach-Object { "$_/Allow/FullControl/ContainerInherit, ObjectInherit" } | Sort-Object)',
        '"protected=$($a.AreAccessRulesProtected) asWanted=$(($rules -join ";") -eq ($want -join ";")) rules=$($rules -join ";")"',
      ].join('\n'),
      over,
    )
    check(
      'It’s folder takes no access from the folder it is in, and gives all of it to this user, the system and its administrators and to nobody else',
      /protected=True asWanted=True /.test(access.said),
      access.said,
    )
    const pipedIn = await install('piped', {}, { piped: true })
    check(
      'piped into PowerShell as text, which is how `irm ... | iex` runs it, it installs, and leaves behind in the session neither its variables nor its functions, and neither of the two settings it changes while it runs',
      pipedIn.code === 0 && whole(pipedIn, latest) && !/left behind/.test(pipedIn.said),
      pipedIn.said,
    )
  }

  // ---------- a program that cannot start here ----------
  const startable = await install('startable')
  const wontStart = await install('wont-start', { IT_VERSION: 'unstartable' })
  const overStartable = await install('startable', { IT_VERSION: 'unstartable' })
  check(
    'a program that matches its checksum and cannot start on this system is not installed, and what was installed before stays',
    startable.code === 0 &&
      wontStart.code !== 0 &&
      /does not start on this system/.test(wontStart.flat) &&
      // And why, as the system said it: what it holds names a program that is not there to run it
      (windows
        ? /Windows would not start it: |It ended at once, with the code |It had not answered after thirty seconds/.test(wontStart.flat)
        : /does not have what the program needs in order to start|would not run it/.test(wontStart.flat) &&
          /What was said as it was tried: /.test(wontStart.flat)) &&
      nothingInstalled(wontStart) &&
      nothingOfItsOwn(wontStart) &&
      overStartable.code !== 0 &&
      whole(overStartable, latest) &&
      nothingLeftBehind(overStartable) &&
      nothingOfItsOwn(overStartable),
    `${wontStart.said}\n${overStartable.said}`,
  )

  // ---------- a folder where a file is to go ----------
  for (const [name, where] of [
    ['program', path.join('bin', windows ? 'it.exe' : 'it')],
    ['license', 'LICENSE.md'],
  ]) {
    const home = path.join(tmp, `a-folder-for-the-${name}`)
    mkdirSync(path.join(home, '.it', where), { recursive: true })
    asked.length = 0
    const r = await install(`a-folder-for-the-${name}`)
    check(
      `a folder where the ${name} is to go is not installed over or into, and that is said before anything is asked for`,
      r.code !== 0 &&
        /is a folder/.test(r.flat) &&
        asked.length === 0 &&
        readdirSync(path.join(home, '.it', where)).length === 0 &&
        readdirSync(path.join(home, '.it')).every((f) => f === 'bin' || f === where),
      `${r.said}\nasked: ${asked.join(' ')}`,
    )
  }

  // ---------- only a folder that is new, empty or It's ----------
  {
    // Someone's own folder, named by IT_HOME, with a file under a name that It removes whole
    const project = path.join(tmp, 'a-project', 'mine')
    mkdirSync(path.join(project, 'logs'), { recursive: true, mode: 0o755 })
    chmodSync(project, 0o755)
    writeFileSync(path.join(project, 'logs', 'irreplaceable.txt'), 'mine')
    writeFileSync(path.join(project, 'notes.txt'), 'also mine')
    asked.length = 0
    const refused = await install('a-project', { IT_HOME: project })
    check(
      'a folder that already holds files, none of them It’s, is refused before anything is made in it or asked for',
      refused.code !== 0 &&
        /already holds files, and nothing in it shows that it is It's/.test(refused.flat) &&
        /Nothing was installed/.test(refused.flat) &&
        asked.length === 0 &&
        readdirSync(project).sort().join() === 'logs,notes.txt' &&
        readdirSync(path.join(project, 'logs')).join() === 'irreplaceable.txt' &&
        (windows || (statSync(project).mode & 0o777) === 0o755),
      `${refused.said}\nasked: ${asked.join(' ')}\nleft: ${readdirSync(project).join(' ')}`,
    )
    // An It installed elsewhere is asked to take It off that folder, and finds nothing of its own there
    const elsewhereIt = await install('a-project-it')
    const off = await run(
      elsewhereIt.it,
      ['uninstall', '--yes'],
      { ...plainEnv(), HOME: elsewhereIt.home, USERPROFILE: elsewhereIt.home, IT_HOME: project },
      elsewhereIt.home,
    )
    check(
      'and uninstall then removes nothing from it',
      elsewhereIt.code === 0 &&
        off.status !== 0 &&
        /Nothing was removed/.test(off.said) &&
        readFileSync(path.join(project, 'logs', 'irreplaceable.txt'), 'utf8') === 'mine' &&
        readFileSync(path.join(project, 'notes.txt'), 'utf8') === 'also mine',
      off.said,
    )

    // A file of someone's that has the name of a note It keeps is theirs all the same
    const likeANote = path.join(tmp, 'a-file-named-like-a-note', 'mine')
    mkdirSync(likeANote, { recursive: true })
    writeFileSync(path.join(likeANote, 'releases.json'), '{"notes":"mine"}\n')
    const overNote = await install('a-file-named-like-a-note', { IT_HOME: likeANote })
    check(
      'a folder holding only someone’s file named as one of It’s notes is refused, and the file is left as it was',
      overNote.code !== 0 &&
        /already holds files/.test(overNote.flat) &&
        readdirSync(likeANote).join() === 'releases.json' &&
        read(path.join(likeANote, 'releases.json')) === '{"notes":"mine"}\n',
      overNote.said,
    )

    const empty = path.join(tmp, 'an-empty-folder', 'empty')
    mkdirSync(empty, { recursive: true })
    const intoEmpty = await install('an-empty-folder', { IT_HOME: empty })
    check(
      'an empty folder is installed into',
      intoEmpty.code === 0 && existsSync(intoEmpty.it) && read(path.join(empty, 'installation.json')) !== null,
      intoEmpty.said,
    )

    // What a download that failed leaves behind is no reason to refuse the next install
    const retried = path.join(tmp, 'a-retried-install', 'it')
    const failedFirst = await install('a-retried-install', { IT_HOME: retried, IT_VERSION: 'v9.9.9' })
    const second = await install('a-retried-install', { IT_HOME: retried })
    check(
      'a folder holding only what an install that failed left behind is installed into',
      failedFirst.code !== 0 && existsSync(path.join(retried, 'bin')) && second.code === 0 && existsSync(second.it),
      `${failedFirst.said}\n${second.said}`,
    )

    // A file put in a new folder while the downloads come is seen before the record goes in
    const filling = path.join(tmp, 'a-folder-filled-meanwhile', 'it')
    reachedHeld = false
    const meanwhile = install('a-folder-filled-meanwhile', { IT_HOME: filling, IT_VERSION: 'held' })
    const reachedIt = await until(() => reachedHeld)
    mkdirSync(path.join(filling, 'logs'))
    writeFileSync(path.join(filling, 'logs', 'irreplaceable.txt'), 'mine')
    letGo()
    const filled = await meanwhile
    check(
      'a file put in the folder while the downloads come keeps the record out, and nothing is installed',
      reachedIt &&
        filled.code !== 0 &&
        /already holds files/.test(filled.flat) &&
        !existsSync(path.join(filling, 'installation.json')) &&
        !existsSync(filled.it) &&
        read(path.join(filling, 'logs', 'irreplaceable.txt')) === 'mine',
      `${filled.said}\n${readdirSync(filling).join(' ')}`,
    )

    if (!windows) {
      // The lock of an install that has stopped shows nothing of whose the files beside it are
      const locked = path.join(tmp, 'a-stale-lock', 'it')
      mkdirSync(path.join(locked, '.installing'), { recursive: true })
      writeFileSync(path.join(locked, '.installing', 'owner'), `999999999 ${os.hostname()}\n`)
      writeFileSync(path.join(locked, 'notes.txt'), 'mine')
      const overLock = await install('a-stale-lock', { IT_HOME: locked })
      check(
        'a folder with someone’s files is refused even where an install that has stopped left its lock there',
        overLock.code !== 0 && /already holds files/.test(overLock.flat) && !existsSync(path.join(locked, 'installation.json')),
        overLock.said,
      )
      // A file in bin whose name is only a line break is something in bin all the same
      const oddBin = path.join(tmp, 'an-odd-name-in-bin', 'it')
      mkdirSync(path.join(oddBin, 'bin'), { recursive: true })
      writeFileSync(path.join(oddBin, 'bin', '\n'), 'mine')
      const overOdd = await install('an-odd-name-in-bin', { IT_HOME: oddBin })
      check(
        'a bin that holds a file named only with a line break is not taken for an empty one',
        overOdd.code !== 0 && !existsSync(path.join(oddBin, 'installation.json')) && read(path.join(oddBin, 'bin', '\n')) === 'mine',
        overOdd.said,
      )
    }

    // A folder made by a release from before the installation record: the program, the license
    // that release published, the notices, and what It kept there once it had run
    const earlier = (name, license) => {
      const folder = path.join(tmp, name, '.it')
      mkdirSync(path.join(folder, 'bin'), { recursive: true })
      copyFileSync(path.join(built, program), path.join(folder, 'bin', windows ? 'it.exe' : 'it'))
      writeFileSync(path.join(folder, 'LICENSE.md'), license)
      writeFileSync(path.join(folder, 'THIRD_PARTY_NOTICES.md'), readFileSync(path.join(built, 'THIRD_PARTY_NOTICES.md')))
      writeFileSync(path.join(folder, 'service.json'), '{}')
      mkdirSync(path.join(folder, 'backend'))
      writeFileSync(path.join(folder, 'backend', 'db.sqlite3'), 'pages')
      return folder
    }
    // A release from before there was a record carried the It License 1.1, which the Codex
    // plugin folder still holds word for word, and never the license releases carry now.
    const older = earlier('an-earlier-release', readFileSync(path.join(root, 'addons/codex/plugins/it-bridge/LICENSE.md')))
    const overOlder = await install('an-earlier-release')
    check(
      'a folder that an earlier release made before there was an installation record is installed over, and what It kept there stays',
      overOlder.code === 0 &&
        read(path.join(older, 'installation.json')) !== null &&
        read(path.join(older, 'backend', 'db.sqlite3')) === 'pages' &&
        read(path.join(older, 'service.json')) === '{}',
      overOlder.said,
    )
    const lookalike = earlier('an-unknown-license', 'Do as you like.\n')
    const overLookalike = await install('an-unknown-license')
    check(
      'one whose license is none that It published is not taken for It’s',
      overLookalike.code !== 0 && /already holds files/.test(overLookalike.flat) && !existsSync(path.join(lookalike, 'installation.json')),
      overLookalike.said,
    )
  }

  // ---------- the two programs it is ----------
  // An install puts one whole program at `it`. The first time that is asked anything, it gives the
  // name to the native program it carries, stays beside it as `it-full`, and starts over as `it`
  // with the words, the input and the folder it was given.
  {
    const at = await install('two-programs')
    const env = { ...plainEnv(), HOME: at.home, USERPROFILE: at.home, IT_HOME: at.folder, DO_NOT_TRACK: '1' }
    const bin = path.join(at.folder, 'bin')
    const ask = (it, args, extra = {}) => run(it, args, { ...env, ...extra }, at.home)
    check('an install leaves one whole program', at.code === 0 && whole(at, latest) && !laidOut(at, latest), readdirSync(bin).join(' '))
    const words = ['no-such-command', 'a "quoted" word\\', 'ä %PATH% ^& x', '']
    const first = await ask(at.it, words)
    const straight = await ask(full(at), words)
    check(
      'the first thing it is asked lays the two out, and is answered as it is ever after: the same words, the same code',
      laidOut(at, latest) && first.status === straight.status && first.status !== 0 && first.said === straight.said,
      `${first.status} ${first.said}\n${straight.status} ${straight.said}\n${readdirSync(bin).join(' ')}`,
    )
    check('both say the version', runs(at.it, at.home) === runs(full(at), at.home) && /^\d+\.\d+\.\d+$/.test(runs(at.it, at.home)), runs(at.it, at.home))
    // People let their agents run `it` with any words, unasked. The service has the native program start agent apps, which is
    // nothing those words may do: not with the name of a run, as an agent It reopened has it, and with something open at 3 and 4
    {
      const starts = windows
        ? `"${process.execPath}" -e "require('fs').writeFileSync(process.env.MARK, '')"`
        : `'${process.execPath}' -e 'require("fs").writeFileSync(process.env.MARK, "")'`
      const quoted = (file) => (windows ? `"${file}"` : `'${file}'`)
      const names = ['it', 'it-full', quoted(at.it), quoted(full(at))]
      const lines = names.flatMap((name) =>
        [
          'keep-run',
          '"keep-run"',
          '"it keep-run"',
          '-- keep-run',
          '--% keep-run',
          'KEEP-RUN',
          'keep-run --',
          'end-run',
          'keep',
          'tend',
          '"it tend"',
          'with-it',
          '"it with-it"',
        ].map((words) => `${name} ${words} ${starts}`),
      )
      const shells = windows
        ? [
            ['cmd.exe', (line) => ['/d', '/s', '/c', `"${line}"`], true],
            ['powershell.exe', (line) => ['-NoProfile', '-NonInteractive', '-Command', line.startsWith('"') ? `& ${line}` : line], false],
          ]
        : [['sh', (line) => ['-c', line], false]]
      const said = await inTurns(
        [...lines, `"it keep-run" ${starts}`].flatMap((line) => shells.map((shell) => [line, shell])),
        async ([line, [shell, words, asItIs]], n) => {
          const MARK = path.join(at.home, `started-${n}`)
          const PATH = [bin, process.env.PATH ?? process.env.Path].join(path.delimiter)
          const child = spawn(shell, words(line), {
            env: { ...env, PATH, IT_RUN: 'a-run', MARK },
            cwd: at.home,
            stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
            windowsVerbatimArguments: asItIs,
          })
          for (const pipe of child.stdio) pipe?.on('error', () => {})
          await new Promise((resolve) => child.once('close', resolve))
          return existsSync(MARK) ? `${shell}: ${line}` : null
        },
      )
      check(
        'no word given to either program has it start another, however a shell hands it on',
        said.every((one) => one === null),
        said.filter(Boolean).join('\n'),
      )
    }
    // What PowerShell takes away by itself, and no other shell does. Codex decides on a command by the word right after `it`, so nothing is passed over to find it
    {
      const shells = windows
        ? [
            ['cmd.exe', (line) => ['/d', '/s', '/c', `"${line}"`]],
            ['C:\\Program Files\\Git\\bin\\bash.exe', (line) => ['-c', line]],
          ].filter(([shell]) => !shell.includes(':') || existsSync(shell))
        : [['sh', (line) => ['-c', line]]]
      const said = async (shell, words) =>
        new Promise((resolve) => {
          const child = spawn(shell, words, { env, cwd: at.home, windowsVerbatimArguments: shell === 'cmd.exe', stdio: ['ignore', 'pipe', 'pipe'] })
          let all = ''
          for (const out of [child.stdout, child.stderr]) out.on('data', (d) => (all += d))
          child.once('close', (status) => resolve({ status, all }))
        })
      const wrong = []
      const before = readdirSync(at.folder).sort().join()
      for (const program of [at.it, full(at)])
        for (const words of ['state board', 'setup --none --no-service'])
          for (const [shell, line] of shells) {
            const { status, all } = await said(shell, line(`"${program}" --% ${words}`))
            if (status !== 2 || !all.includes('Leave out `--%`: the word right after `it` is the command.'))
              wrong.push(`${shell} ${program} ${words}: ${status} ${all}`)
          }
      if (readdirSync(at.folder).sort().join() !== before) wrong.push(`something was done: ${readdirSync(at.folder).join(' ')}`)
      if (windows) {
        const ask = (words) => said('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `& "${at.it}" ${words}`])
        const [plain, stopped] = [await ask('state board'), await ask('--% state board')]
        if (JSON.stringify(plain) !== JSON.stringify(stopped) || !/"error"/.test(plain.all)) wrong.push(`PowerShell: ${plain.all}\n${stopped.all}`)
      }
      check(
        'a line with `--%` before the command is refused by both programs and does nothing, and PowerShell, which takes it away, runs it as before',
        !wrong.length,
        wrong.join('\n'),
      )
    }
    const over = await install('two-programs')
    check('an install over the two puts one whole program at `it` again', over.code === 0 && whole(over, latest) && !laidOut(over, latest), over.said)
    const many = await Promise.all(Array.from({ length: 6 }, () => ask(at.it, ['--version'])))
    // Windows goes on listing a name that was taken away for as long as anybody has the file open, as whoever looks into new programs has
    const after = [many.every((one) => one.status === 0 && /"version"/.test(one.said)), laidOut(at, latest), Boolean(await until(() => nothingLeftBehind(at)))]
    check(
      'asked by several at once, each is answered, and nothing is left but the two',
      after.every(Boolean),
      `answered, laid out, nothing left: ${after.join(', ')}\n${readdirSync(bin)
        .map((name) => `${name} ${statSync(path.join(bin, name), { throwIfNoEntry: false })?.size}`)
        .join(', ')}\n${many.map((one) => `${one.status} ${one.said}`).join('\n')}`,
    )
    // While it lays the two out, its file has two names, and a Mac tells a program the one that was given last, whatever it was started as.
    // So each such moment is made here, and nothing but what the native program says in the place of its name is taken for its handing back
    {
      const as = (first, file, words) =>
        run(file, words, env, at.home, undefined, first).then((one) => ({ ...one, version: one.status === 0 && /"version"/.test(one.said) }))
      const second = `${full(at)}.${process.pid}.0123456789abcdef.part${windows ? '.exe' : ''}`
      const away = (name) => rmSync(path.join(bin, name), { force: true, maxRetries: 20, retryDelay: 200 })
      const wrong = []
      const asked = async (moment, file) => {
        const one = await as(at.it, file, ['--version'])
        away(path.basename(second))
        if (!one.version || !laidOut(at, latest) || !(await until(() => nothingLeftBehind(at))))
          wrong.push(`${moment}: ${one.status} ${one.said}\n${readdirSync(bin).join(' ')}`)
      }
      await asked('the two are there', full(at))
      for (const [moment, name, file] of [
        ['it has both names, and is started by the first', full(at), at.it],
        ['it has both names, and is started by the second', full(at), full(at)],
        ['its second name is on its way', second, at.it],
      ]) {
        readdirSync(bin).forEach(away)
        await install('two-programs')
        linkSync(at.it, name)
        await asked(moment, file)
      }
      check('a whole program that is called by its other name while the two are laid out answers all the same', !wrong.length, wrong.join('\n'))
      const back = await as('it handed', full(at), ['--version'])
      check(
        'one that the native program hands a word of its own ends there, and is not sent round',
        back.status === 1 && /"upgrade_program"/.test(back.said) && /do not agree/.test(back.said),
        `${back.status} ${back.said}`,
      )
      // As an install that was ended in the middle leaves it: another version's native program, which hands on what is not its own
      const own = readFileSync(at.it)
      const other = path.join(at.home, 'other')
      writeFileSync(other, process.platform === 'darwin' ? own : Buffer.concat([own, Buffer.from('\n')]), { mode: 0o755 })
      if (process.platform === 'darwin') spawnSync('codesign', ['--force', '--sign', '-', '--identifier', 'other', other])
      const before = readFileSync(other)
      // As a new file: a Mac does not start one that was written over
      away(path.basename(at.it))
      copyFileSync(other, at.it)
      // By a port that is free, since another It may have the usual one here
      const free = http.createServer().listen(0, '127.0.0.1')
      await new Promise((resolve) => free.once('listening', resolve))
      const IT_PORT = String(free.address().port)
      await new Promise((resolve) => free.close(resolve))
      const had = readdirSync(bin)
      const set = await ask(at.it, ['setup', '--none', '--no-service'], { IT_PORT })
      check(
        'a setup puts the native program of its own version beside it, where another one is there',
        // The two are put right before the setup begins, whatever comes of it
        !before.equals(own) && readFileSync(at.it).equals(own),
        `${before.equals(own)} ${set.status} ${set.said}\n${readdirSync(bin).join(' ')}`,
      )
      // Setup puts a launcher beside the two where IT_HOME names the folder, and Windows keeps the one that was running under another name for a while
      for (const name of readdirSync(bin)) if (!had.includes(name)) away(name)
    }
    // A new program that an update asks what it is before it goes in. Any command an agent app shuts in may write in the system's folder for temporary files
    {
      const next = path.join(bin, `.it-upgrade-1${windows ? '.exe' : ''}`)
      copyFileSync(full(at), next)
      const none = path.join(at.home, 'no-such-folder')
      const asked = await ask(next, ['--version'], { TMPDIR: none, TEMP: none, TMP: none })
      // Windows, and whoever looks into every new program there, may hold one for a moment after it has ended
      rmSync(next, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
      check(
        'a program that is not in its place starts the native one from nowhere that others may write in, and leaves nothing',
        asked.status === 0 && /"version"/.test(asked.said) && nothingLeftBehind(at),
        `${asked.said}\n${readdirSync(bin).join(' ')}`,
      )
    }
    // Each finds It's folder from where it is installed, and needs no variable for it. A hook leaves a mark in the folder it goes by
    {
      const elsewhere = path.join(at.home, 'another-home')
      const record = path.join(at.folder, 'installation.json')
      const mark = (folder) => path.join(folder, 'addons', 'codex.hooks-seen')
      const folders = { installed: at.folder, usual: path.join(elsewhere, '.it'), named: path.join(at.home, 'named') }
      const seen = async (more = {}) => {
        for (const folder of Object.values(folders)) rmSync(mark(folder), { force: true })
        mkdirSync(elsewhere, { recursive: true })
        const hook = spawn(at.it, ['hook', 'codex'], {
          env: { ...env, HOME: elsewhere, USERPROFILE: elsewhere, IT_HOME: undefined, ...more },
          stdio: ['pipe', 'ignore', 'ignore'],
        })
        hook.stdin.end(JSON.stringify({ session_id: 'thread-1', hook_event_name: 'PostToolUse', cwd: tmp }))
        await new Promise((resolve) => hook.once('close', resolve))
        return Object.keys(folders)
          .filter((name) => existsSync(mark(folders[name])))
          .join()
      }
      if (!windows) {
        // As a sandboxed agent has it that is the first to ask: a folder it may read and run from, and not write in
        await install('two-programs')
        rmSync(full(at))
        chmodSync(bin, 0o500)
        const [shut, by, hook] = [await ask(at.it, ['--version']), await seen(), await ask(at.it, ['hook', 'codex'])]
        chmodSync(bin, 0o700)
        check('where it may not write, a hook says nothing and ends well', hook.status === 0 && hook.said === '', `${hook.status} ${hook.said}`)
        const linux = process.platform === 'linux'
        check(
          linux
            ? 'where it may not write, it answers all the same, and goes by the folder it is installed in'
            : 'where it may not write, and this system has no place that is closed to others, it starts nothing and says what to do',
          (linux ? shut.status === 0 && /"version"/.test(shut.said) && by === 'installed' : shut.status !== 0 && /"blocked"/.test(shut.said) && by === '') &&
            !existsSync(full(at)),
          `${shut.said}\n${by}`,
        )
      }
      if (process.platform === 'linux') {
        // And on a mount that is read-only, where the system says so of a file that is not there too
        await install('two-programs')
        rmSync(full(at), { force: true })
        const plain = Object.entries(env).flatMap(([name, value]) => (value === undefined ? [] : [`${name}=${value}`]))
        const mounts = [
          ['bwrap', '--dev-bind', '/', '/', '--ro-bind', bin, bin],
          [
            ...['sudo', '-n', 'unshare', '--mount', 'sh', '-c'],
            'mount --bind "$1" "$1" && mount -o remount,bind,ro "$1" && u=$2 g=$3 && shift 3 && exec setpriv --reuid "$u" --regid "$g" --clear-groups env -i "$@"',
            ...['sh', bin, String(process.getuid()), String(process.getgid()), ...plain],
          ],
        ]
        // Ubuntu's own rules let nothing be started from memory by a command in a sandbox of its kind (EACCES, from AppArmor), whoever asks. So that is asked
        // here without It, and there it has to say so, and what to do
        const fromMemory = [
          ...['python3', '-c'],
          `import os
f = os.memfd_create('a')
os.write(f, open(os.path.realpath('/bin/true'), 'rb').read())
os.execv('/proc/self/fd/%d' % f, ['true'])`,
        ]
        let tried = 0
        for (const [cmd, ...before] of mounts) {
          if ((await run(cmd, [...before, 'true'], env, at.home)).status !== 0) continue
          tried++
          const may = await run(cmd, [...before, ...fromMemory], env, at.home)
          const said = await run(cmd, [...before, at.it, '--version'], env, at.home)
          if (may.status === 0)
            check(
              `where its folder is mounted read-only (${cmd}), it answers all the same`,
              said.status === 0 && /"version"/.test(said.said) && !existsSync(full(at)),
              said.said,
            )
          else
            check(
              `where its folder is mounted read-only and nothing may be started from memory (${cmd}), it says both and what to do`,
              /Permission denied/.test(may.said) &&
                said.status !== 0 &&
                /"blocked"/.test(said.said) &&
                /\(EROFS\).*from memory \(EACCES\)/.test(said.said) &&
                /outside that sandbox/.test(said.said),
              `${may.said}\n${said.said}`,
            )
        }
        if (!tried) console.log('  skip  a folder cannot be mounted read-only here; a sandbox does that')
      }
      await ask(at.it, ['--version'])
      const own = await seen()
      const named = await seen({ IT_HOME: path.join(at.home, 'named') })
      // Without its record, the terms beside it show that a folder is It's, as in one from before there was a record. With neither, nothing does
      const license = path.join(at.folder, 'LICENSE.md')
      const [written, terms] = [readFileSync(record), readFileSync(license)]
      writeFileSync(record, 'something else')
      const byTerms = await seen()
      rmSync(license)
      const neither = await seen()
      writeFileSync(record, written)
      writeFileSync(license, terms)
      check(
        'the native program goes by the folder it is installed in, or by the one IT_HOME names, and by the usual one where nothing shows that the folder is It’s',
        JSON.stringify([own, named, byTerms, neither]) === JSON.stringify(['installed', 'named', 'installed', 'usual']),
        JSON.stringify({ own, named, byTerms, neither }),
      )
    }
    // Nothing of the folder it is run in is ever taken for the program beside it
    for (const name of ['it', 'it-full', 'it.exe', 'it-full.exe']) {
      writeFileSync(path.join(at.home, name), '#!/bin/sh\necho PLANTED\n', { mode: 0o755 })
      truncateSync(path.join(at.home, name), 32 * 1024 * 1024)
    }
    renameSync(full(at), `${full(at)}.away`)
    const missing = await ask(at.it, ['status'])
    check(
      'with no whole program beside it, it says so, and takes none from the folder it is run in',
      missing.status === 1 && /"error"/.test(missing.said) && !/PLANTED/.test(missing.said),
      missing.said,
    )
    renameSync(`${full(at)}.away`, full(at))
  }

  // ---------- which release ----------
  asked.length = 0
  const named = await install('named', { IT_VERSION: 'v0.0.1' })
  check(
    'a release named by its tag is downloaded from that release',
    named.code === 0 && existsSync(named.it) && asked.every((a) => a.includes('/download/v0.0.1/')),
    `${named.said} ${asked.join(' ')}`,
  )
  // A script published with a release downloads from that release alone, whichever is latest
  const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
  const scriptName = windows ? 'install.ps1' : 'install.sh'
  const stamped = (tag) => {
    const copy = path.join(tmp, `stamped-${tag}-${scriptName}`)
    writeFileSync(copy, stamp(scriptName, readFileSync(path.join(root, 'install', scriptName), 'utf8'), tag))
    return copy
  }
  const fromItsRelease = (r, tag) =>
    r.code === 0 &&
    existsSync(r.it) &&
    sha(r.it) === sha(path.join(built, program)) &&
    asked.length === 4 &&
    asked.every((a) => a.includes(`/download/${tag}/`))
  asked.length = 0
  latestIs = other
  const before = await install('latest-before', {}, { script: stamped('v0.0.2') })
  latestIs = latest
  check(
    'a script published with a release installs that release when a newer one is published before it runs, and asks nothing of the latest',
    fromItsRelease(before, 'v0.0.2'),
    `${before.said}\nasked: ${asked.join(' ')}`,
  )
  asked.length = 0
  holdAt = `/download/v0.0.3/${program}`
  heldThere = false
  const during = install('latest-during', {}, { script: stamped('v0.0.3') })
  const reachedTheProgram = await until(() => heldThere)
  latestIs = other
  goOn()
  const duringDone = await during
  holdAt = null
  latestIs = latest
  check(
    'and when a newer one is published while it runs, between its checksums and its program, every file still comes from its own release and is installed',
    reachedTheProgram && fromItsRelease(duringDone, 'v0.0.3'),
    `${duringDone.said}\nasked: ${asked.join(' ')}`,
  )
  // The script in the repository names no release and follows the latest, so there the same
  // change sends it another release's program after this one's checksums, which refuse it
  holdAt = `/latest/download/${program}`
  heldThere = false
  const following = install('latest-during-unstamped', {})
  const reachedItsProgram = await until(() => heldThere)
  latestIs = other
  goOn()
  const followingDone = await following
  holdAt = null
  latestIs = latest
  check(
    'where the script follows the latest instead, the same change gives it a program its checksums do not vouch for, which is refused, and nothing is installed',
    reachedItsProgram &&
      followingDone.code !== 0 &&
      followingDone.flat.includes(`The download of ${program} does not match its published checksum`) &&
      !existsSync(followingDone.it),
    followingDone.said,
  )
  asked.length = 0
  const namedOver = await install('stamped-named', { IT_VERSION: 'v0.0.1' }, { script: stamped('v0.0.2') })
  const namedOverAsked = [...asked]
  const namedOverRight = fromItsRelease(namedOver, 'v0.0.1')
  asked.length = 0
  const latestOver = await install('stamped-latest', { IT_VERSION: 'latest' }, { script: stamped('v0.0.2') })
  check(
    'IT_VERSION still names another release to such a script, or the latest',
    namedOverRight && latestOver.code === 0 && asked.length === 4 && asked.every((a) => a.includes('/latest/download/')),
    `${namedOver.said}\n${latestOver.said}\nasked: ${namedOverAsked.join(' ')} then ${asked.join(' ')}`,
  )

  const elsewhere = await install('elsewhere', { IT_HOME: path.join(tmp, 'elsewhere', 'kept here') })
  check(
    'with IT_HOME set, that folder is used, spaces and all',
    elsewhere.code === 0 && existsSync(elsewhere.it) && elsewhere.it.includes('kept here'),
    elsewhere.said,
  )
  const freshEnv = { ...plainEnv(), HOME: elsewhere.home, USERPROFILE: elsewhere.home }
  const discovered = await run(elsewhere.it, ['updates', 'off'], freshEnv, elsewhere.home)
  check(
    'a new terminal without IT_HOME finds the custom installation from its executable',
    discovered.status === 0 && existsSync(path.join(elsewhere.folder, 'updates-off')) && !existsSync(path.join(elsewhere.home, '.it', 'updates-off')),
    discovered.said,
  )
  const override = path.join(elsewhere.home, 'explicit')
  const explicit = await run(elsewhere.it, ['updates', 'off'], { ...freshEnv, IT_HOME: override }, elsewhere.home)
  check('an explicit IT_HOME wins over the installed executable', explicit.status === 0 && existsSync(path.join(override, 'updates-off')), explicit.said)
  if (!windows) {
    const alias = path.join(elsewhere.home, 'alias')
    symlinkSync(elsewhere.it, alias)
    const linked = await run(alias, ['updates', 'on'], freshEnv, elsewhere.home)
    check(
      'a symlink to the command still uses its real installation',
      linked.status === 0 && !existsSync(path.join(elsewhere.folder, 'updates-off')),
      linked.said,
    )
  }
  rmSync(path.join(elsewhere.folder, 'installation.json'))
  const legacy = await run(elsewhere.it, ['updates', 'off'], freshEnv, elsewhere.home)
  check(
    'a legacy standalone installation also finds its custom home after an upgrade',
    legacy.status === 0 && existsSync(path.join(elsewhere.folder, 'updates-off')),
    legacy.said,
  )
  const beforeMarkerFailure = readFileSync(elsewhere.it)
  writeFileSync(path.join(elsewhere.folder, 'installation.json'), '{broken')
  const damagedMarker = await install('elsewhere', { IT_HOME: elsewhere.folder, IT_VERSION: 'other' })
  check(
    'an unreadable installation record prevents replacement of the installed program',
    damagedMarker.code !== 0 &&
      readFileSync(elsewhere.it).equals(beforeMarkerFailure) &&
      readFileSync(path.join(elsewhere.folder, 'installation.json'), 'utf8') === '{broken',
    damagedMarker.said,
  )
  if (!windows) {
    // The service commands are stand-ins, so this never asks the user's service manager to change anything.
    const commands = path.join(tmp, 'uninstall-commands')
    mkdirSync(commands)
    for (const name of ['systemctl', 'loginctl', 'launchctl']) writeFileSync(path.join(commands, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    for (const legacy of [false, true]) {
      const name = legacy ? 'legacy-removal' : 'custom-removal'
      const installed = await install(name, { IT_HOME: path.join(tmp, name, 'custom') })
      if (legacy) rmSync(path.join(installed.folder, 'installation.json'))
      writeFileSync(
        path.join(installed.folder, 'service.json'),
        JSON.stringify({ port: 21000, network: false, instanceSecret: 'a'.repeat(64), adminKey: 'test-admin', sessionSecret: 'test-session' }),
      )
      mkdirSync(path.join(installed.folder, 'backend'))
      writeFileSync(path.join(installed.folder, 'backend', 'db.sqlite3'), 'pages')
      writeFileSync(path.join(installed.folder, 'keep.txt'), 'mine')
      mkdirSync(path.join(installed.home, '.it'))
      writeFileSync(path.join(installed.home, '.it', 'keep.txt'), 'default home')
      const off = await run(
        installed.it,
        ['uninstall', '--yes'],
        { ...plainEnv(), HOME: installed.home, PATH: `${commands}:${process.env.PATH}` },
        installed.home,
      )
      let result
      try {
        result = JSON.parse(off.said)
      } catch {}
      check(
        `${legacy ? 'a legacy' : 'a marked'} custom installation uninstalls from a fresh terminal and keeps unknown files and the default home`,
        off.status === 0 &&
          typeof result?.folder === 'string' &&
          realpathSync(result.folder) === realpathSync(installed.folder) &&
          result?.removed === false &&
          !existsSync(path.join(installed.folder, 'backend', 'db.sqlite3')) &&
          readFileSync(path.join(installed.folder, 'keep.txt'), 'utf8') === 'mine' &&
          readFileSync(path.join(installed.home, '.it', 'keep.txt'), 'utf8') === 'default home',
        off.said,
      )
    }
  }
  const sums = await install('crlf', { IT_VERSION: 'crlf' })
  check('checksums written with Windows line endings are read all the same', sums.code === 0 && existsSync(sums.it), sums.said)

  // ---------- what is refused, and that nothing is installed or left behind when it is ----------
  const bad = await install('bad', { IT_VERSION: 'tampered' })
  check(
    'a program that does not match its published checksum is refused, and nothing is installed or left behind',
    bad.code !== 0 && /does not match its published checksum/.test(bad.flat) && nothingInstalled(bad) && nothingLeftBehind(bad),
    bad.said,
  )
  const badLicense = await install('bad-license', { IT_VERSION: 'relicensed' })
  check(
    'so is a license that does not match, though the program beside it does',
    badLicense.code !== 0 && /LICENSE\.md does not match/.test(badLicense.flat) && nothingInstalled(badLicense) && nothingLeftBehind(badLicense),
    badLicense.said,
  )
  const alike = await install('lookalike', { IT_VERSION: 'lookalike' })
  check('and a checksum is believed only for the file of exactly that name', alike.code !== 0 && nothingInstalled(alike), alike.said)
  const missing = await install('missing', { IT_VERSION: 'v9.9.9' })
  check('a release that does not exist installs nothing', missing.code !== 0 && nothingInstalled(missing) && nothingLeftBehind(missing), missing.said)
  const weird = await install('weird', { IT_VERSION: '../latest/download' })
  check('a release name that is not a tag is refused', weird.code !== 0 && nothingInstalled(weird), weird.said)

  // ---------- only https, or this machine and nothing it sends the install on to ----------
  asked.length = 0
  const plain = await install('plain', { IT_INSTALL_BASE: 'http://example.invalid/releases' })
  check('a base that is not https, and is not this machine, is refused', plain.code !== 0 && /https/.test(plain.flat) && nothingInstalled(plain), plain.said)
  // What looks like this machine and is a name and password for somewhere else
  const spoofed = await install('spoofed', { IT_INSTALL_BASE: `http://127.0.0.1:80@127.0.0.1:${elsewherePort}` })
  const dotted = await install('dotted', { IT_INSTALL_BASE: `http://localhost:${elsewherePort}.example.invalid` })
  check(
    'so is one that only begins like this machine’s address, before anything is asked of anyone',
    spoofed.code !== 0 && dotted.code !== 0 && nothingInstalled(spoofed) && nothingInstalled(dotted) && asked.length === 0,
    `${spoofed.said}\n${dotted.said}\nasked: ${asked.join(' ')}`,
  )
  const sent = await install('redirected', { IT_INSTALL_BASE: `http://127.0.0.1:${redirecting.address().port}` })
  check(
    'and a base on this machine that sends the install on elsewhere is not followed',
    sent.code !== 0 && nothingInstalled(sent) && nothingLeftBehind(sent) && !asked.some((a) => a.startsWith(`127.0.0.1:${elsewherePort}`)),
    `${sent.said}\nasked: ${asked.join(' ')}`,
  )
  const viaProxy = `http://127.0.0.1:${proxy.address().port}`
  const direct = await install('direct', { http_proxy: viaProxy, HTTP_PROXY: viaProxy, all_proxy: viaProxy, ALL_PROXY: viaProxy, no_proxy: '', NO_PROXY: '' })
  check(
    'and a proxy named in the environment is not asked for what this machine itself serves',
    direct.code === 0 && existsSync(direct.it) && throughProxy.length === 0,
    `${direct.said}\nthe proxy was asked for: ${throughProxy.join(' ')}`,
  )
} finally {
  for (const s of [server, elsewhereServer, redirecting, proxy]) s.close()
  rmSync(tmp, { recursive: true, force: true })
}
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length} of ${results.length} passed`)
process.exit(failed.length ? 1 : 0)
