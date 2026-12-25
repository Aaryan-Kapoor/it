// It's locks on Windows, made and replaced for a while by It's own two functions, beside a program
// that looks at them all the time and with Defender's scan on, as a person's Windows has it.
//
//   bun e2e/lock.ts [seconds] [as-before]
//
// With `as-before` the locks are made by a second name, as they were, to see that this finds it.
//
// It replaces its own lock while it starts, to note where its backend is. Windows can come to
// refuse that for good, of a lock that had two names for a moment in which it was looked up, and It
// then does not start. Made that way, 3 to 8 locks were refused in every hundred seconds of this,
// where of real starts of It only 1 in 305 failed: so it is looked for here. Chance alone would
// let that way pass a hundred seconds in up to one run of twenty, and two hundred in one of four
// hundred, so it goes on for that long. With Defender's scan off it was never refused at all, so
// this fails where the scan is not on. It is run by the Bun that the standalone program is built
// with, since only that can move a file to a free name.
import { spawn, spawnSync } from 'node:child_process'
import { lstatSync, mkdtempSync, readdirSync, rmSync, unlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const looksAt = process.argv[2] === 'look' ? process.argv[3] : undefined
while (looksAt)
  try {
    for (const name of readdirSync(looksAt))
      try {
        lstatSync(path.join(looksAt, name))
      } catch {}
  } catch {}

const { rename, writeFlushed } = await import('../packages/cli/src/lib')
const { makeOnce } = await import('../packages/cli/src/serve/config')
const { asksWindows } = await import('../packages/cli/src/win32')

const seconds = Number(process.argv[2] ?? 200)
const before = process.argv[3] === 'as-before'
if (process.platform !== 'win32' || !asksWindows()) {
  console.error('This tries what Windows does, and is run there, by Bun.')
  process.exit(2)
}
/** Whether Defender looks into each file as it is used at this moment, as Windows itself says. */
const scanned = () =>
  spawnSync('powershell.exe', ['-NoProfile', '-Command', '$s = Get-MpComputerStatus; $s.RealTimeProtectionEnabled -and $s.OnAccessProtectionEnabled'], {
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
  }).stdout?.trim() === 'True'
if (!scanned()) {
  console.error("Defender's scan is not on, and without it this finds nothing, whatever the locks are made by.")
  process.exit(2)
}
const folder = mkdtempSync(path.join(os.tmpdir(), 'it-lock-'))
const looks = spawn(process.execPath, [import.meta.filename, 'look', folder], { stdio: 'ignore', windowsHide: true })
await new Promise((begun) => setTimeout(begun, 1000))
let made = 0
let refused = 0
for (const until = performance.now() + seconds * 1000; performance.now() < until; made++) {
  const lock = path.join(folder, `lock-${made}`)
  writeFlushed(`${lock}.first`, 'whose it is')
  if (!(before ? makeOnce(`${lock}.first`, lock, () => undefined) : makeOnce(`${lock}.first`, lock)))
    throw new Error('a lock that nobody has was said to be another’s')
  writeFlushed(`${lock}.second`, 'whose it is, and where its backend is')
  try {
    rename(`${lock}.second`, lock)
  } catch (err) {
    refused++
    console.error(`  lock ${made} could not be replaced (${(err as NodeJS.ErrnoException).code})`)
  }
  try {
    unlinkSync(lock)
  } catch {}
}
const looked = looks.exitCode === null
looks.kill()
try {
  rmSync(folder, { recursive: true, force: true })
} catch {}
console.log(`${made} locks were made and replaced in ${seconds} seconds, and ${refused} of them could not be replaced`)
if (!looked) console.error('The program that looks at them had ended, so nothing looked at them.')
const still = scanned()
if (!still) console.error("Defender's scan was not on any more at the end.")
if (made < 1000) console.error('That is too few to say anything.')
process.exit(refused || !looked || !still || made < 1000 ? 1 : 0)
