// Compares src/js.rs with JavaScript on random values: what is no JSON to one is none to the
// other, and what is, comes out as the same bytes.
//   node tests/json.mjs <the json example> [how many] [seed]     and the same with bun
import { spawnSync } from 'node:child_process'

const [, , program, count = '20000', seed = String(Date.now())] = process.argv
let state = BigInt(seed) | 1n
const random = () => {
  state = (state * 6364136223846793005n + 1442695040888963407n) & 0xffffffffffffffffn
  return Number(state >> 11n) / 2 ** 53
}
const below = (n) => Math.floor(random() * n)
const pick = (list) => list[below(list.length)]
const bits = new DataView(new ArrayBuffer(8))
const numbers = [
  () => String(below(1000) - 500),
  () => String((random() - 0.5) * 10 ** (below(40) - 20)),
  // Any double at all, written with all its digits, with more than it needs, and in the ways JSON allows
  () => {
    bits.setBigUint64(0, (BigInt(below(2 ** 32)) << 32n) | BigInt(below(2 ** 32)))
    const n = bits.getFloat64(0)
    return Number.isFinite(n) ? pick([String(n), n.toExponential(20), n.toPrecision(17), n.toExponential(below(17)).toUpperCase()]) : '1e999'
  },
  () => `${pick(['', '-'])}${below(2 ** 40)}${below(2 ** 40)}`,
  () => `${pick(['', '-'])}${below(100)}.${'0'.repeat(below(25))}${below(1e9)}${pick(['', 'e5', 'E-7', 'e+30', 'e-320', 'e0'])}`,
  () => String(BigInt(Number.MAX_SAFE_INTEGER) + BigInt(below(50) - 25)),
  () =>
    pick([
      '-0',
      '-0.0',
      '0e5',
      '1.0',
      '1E400',
      '-1e999',
      '5e-324',
      '2e-324',
      '1e21',
      '1e20',
      '999999999999999999999',
      '1e-6',
      '1e-7',
      '0.1e-6',
      '1.7976931348623158e308',
      '1.7976931348623159e308',
      '4.35',
      '0.000001',
    ]),
]
const characters = ['a', 'b', ' ', '/', '<', '&', '\u007f', '\u0080', 'é', '你', '\u2028', '\u2029', '\ufeff', '\uffff', '\ufdd0', '🙂', '𝒳']
const escapes = [
  '\\n',
  '\\t',
  '\\b',
  '\\f',
  '\\r',
  '\\"',
  '\\\\',
  '\\/',
  '\\u0000',
  '\\u001f',
  '\\u00E9',
  '\\ud83d',
  '\\uDE42',
  '\\ud83d\\ude42',
  '\\u2028',
  '\\uFFFF',
  '\\u0061',
]
const said = () => `"${Array.from({ length: below(8) }, () => pick(random() < 0.6 ? characters : escapes)).join('')}"`
const names = [
  '"a"',
  '"b"',
  '"0"',
  '"1"',
  '"10"',
  '"2"',
  '"01"',
  '"-1"',
  '"1.5"',
  '"4294967294"',
  '"4294967295"',
  '"4294967296"',
  '"9007199254740991"',
  '"__proto__"',
  '"constructor"',
  '"toString"',
  '"\\u0031"',
  '""',
  '"length"',
]
const space = () => (random() < 0.15 ? pick([' ', '\n', '\t', '\r\n', '  ']) : '')
const value = (deep) => {
  const kind = random()
  if (deep > 5 || kind < 0.35) return pick(numbers)()
  if (kind < 0.5) return said()
  if (kind < 0.6) return pick(['true', 'false', 'null'])
  if (kind < 0.75) return `[${space()}${Array.from({ length: below(5) }, () => `${space()}${value(deep + 1)}${space()}`).join(',')}]`
  return `{${space()}${Array.from({ length: below(9) }, () => `${space()}${random() < 0.7 ? pick(names) : said()}${space()}:${space()}${value(deep + 1)}${space()}`).join(',')}}`
}
/** The text with one small thing wrong in it, or by chance nothing. */
const spoil = (text) => {
  const at = below(text.length + 1)
  return pick([
    () => text.slice(0, at),
    () => text.slice(0, at) + text.slice(at + 1),
    () => text.slice(0, at) + pick(['"', '\\', ',', '}', ']', '0', '-', '.', 'e', '\u00a0', '\n', '\0', '\u0001', '\ufeff', '+', '\ud800']) + text.slice(at),
  ])()
}
const given = Array.from({ length: Number(count) }, () => {
  const text = `${space()}${value(0)}${space()}`
  return random() < 0.4 ? spoil(text) : text
})
const ran = spawnSync(program, [], { input: given.map((g) => JSON.stringify(g)).join('\n'), maxBuffer: 1 << 30 })
const lines = ran.stdout.toString('utf8').split('\n')
let [wrong, refused] = [0, 0]
const unlike = []
for (const [i, text] of given.entries()) {
  let right
  try {
    const v = JSON.parse(text)
    right = [JSON.stringify(v), JSON.stringify(JSON.stringify(v, null, 2)), JSON.stringify(JSON.stringify(v))].join('\t')
  } catch {
    right = 'NOT JSON'
    refused++
  }
  if (lines[i] !== right && ++wrong) unlike.push([text, right, String(lines[i])])
}
// The shortest few say the most
for (const [text, right, said] of unlike.sort((a, b) => a[0].length - b[0].length).slice(0, 4))
  console.log(`given ${JSON.stringify(text).slice(0, 300)}\nright ${right.slice(0, 300)}\nsaid  ${said.slice(0, 300)}`)
console.log(
  `${'Bun' in globalThis ? `Bun ${Bun.version}` : `Node ${process.version}`}: ${given.length} texts, seed ${seed}, ${refused} of them no JSON, ${wrong} not the same`,
)
process.exitCode = wrong ? 1 : 0
