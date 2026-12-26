// Looks at built native programs as files, the way they are given out: `build.mjs` at what it has
// built, and `packages/cli/release.mjs` at what it puts into the programs people download.
import { signature } from '../../scripts/unsign.mjs'

const system = (b) => {
  if (b.readUInt32BE(0) === 0x7f454c46) return `linux-${{ 62: 'x64', 183: 'arm64' }[b.readUInt16LE(18)]}`
  if (b.readUInt32LE(0) === 0xfeedfacf) return `darwin-${{ 16777223: 'x64', 16777228: 'arm64' }[b.readUInt32LE(4)]}`
  if (b.readUInt16LE(0) === 0x5a4d) return `windows-${{ 34404: 'x64', 43620: 'arm64' }[b.readUInt16LE(b.readUInt32LE(0x3c) + 4)]}`
  return 'no system'
}
/** The libraries Windows loads each time a program starts, by the program's own list of them. */
export function loaded(b) {
  const pe = b.readUInt32LE(0x3c)
  const optional = pe + 24
  const sections = optional + b.readUInt16LE(pe + 20)
  const at = (address) => {
    for (let s = sections; s < sections + 40 * b.readUInt16LE(pe + 6); s += 40) {
      const from = address - b.readUInt32LE(s + 12)
      if (from >= 0 && from < b.readUInt32LE(s + 16)) return b.readUInt32LE(s + 20) + from
    }
    throw new Error('its list of libraries is nowhere in it')
  }
  const found = []
  for (let one = at(b.readUInt32LE(optional + 120)); b.readUInt32LE(one + 12); one += 20) {
    const name = at(b.readUInt32LE(one + 12))
    found.push(b.toString('latin1', name, b.indexOf(0, name)))
  }
  return found
}
/** What is wrong with a native program that is to be given out for a system, in words, or nothing. */
export function wrongWith(bytes, target, version) {
  const text = bytes.toString('latin1')
  const times = (what) => text.split(what).length - 1
  const said = []
  if (system(bytes) !== target) said.push(`it is a program for ${system(bytes)}`)
  if (times(`it-native-version:${version};`) !== 1 || times('it-native-version:') !== 1)
    said.push(`the mark of version ${version} is in it ${times(`it-native-version:${version};`)} times, and any ${times('it-native-version:')} times`)
  // What is as large as this is taken for the program that carries one
  if (bytes.length >= 32 * 1024 * 1024) said.push('it is too large to be the native program')
  for (const place of [process.cwd(), process.cwd().replaceAll('\\', '/'), '/home/', '/Users/', 'C:\\Users']) if (times(place)) said.push(`it names ${place}`)
  // Each takes a part of every start, a hook's among them: what only some commands need is loaded when they do (`later!` in sys/windows.rs)
  if (target === 'windows-x64' && !said.length) {
    const more = loaded(bytes).filter((name) => !/^(kernel32|ntdll|ucrtbase|msvcrt|api-ms-win-[\w-]+)\.dll$/i.test(name))
    if (more.length) said.push(`it has Windows load ${more.join(' and ')} each time it starts`)
  }
  if (target === 'darwin-arm64' && !said.length) {
    // Nothing of a Mac is part of the build
    const signed = signature(bytes)
    if (!signed || signed.wrong || signed.uncovered) said.push('it carries no signature of its own, and a Mac with Apple silicon runs nothing unsigned')
  }
  return said.join(', ')
}
