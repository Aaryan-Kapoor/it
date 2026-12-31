// The SHA-256 of a file a page sent, which It takes the file by: the file is uploaded under a
// grant for exactly that checksum, and checked against it as it arrives. A browser computes one
// itself (`crypto.subtle`), many times as fast, but only of what is in memory whole, and only where
// the site was reached over https or on the machine itself: a phone on the network reaches it over
// plain http. So the browser is asked where it can be, and everywhere else the checksum is computed
// here, a piece at a time. Both come to the same.
//
// It is computed on the site's own thread, before anything of the file is sent. So it is written
// to be quick, and not to be short: a phone takes some seconds for each hundred MB of a film.

const K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74,
  0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d,
  0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e,
  0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
  0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

/** A SHA-256 that is given its bytes a piece at a time. */
export class Sha256 {
  private readonly h = new Int32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
  private readonly block = new Uint8Array(64)
  private filled = 0
  private length = 0

  update(bytes: Uint8Array): this {
    let at = 0
    this.length += bytes.length
    // What is left over from the last piece is made a whole block first
    if (this.filled > 0) {
      const take = Math.min(64 - this.filled, bytes.length)
      this.block.set(bytes.subarray(0, take), this.filled)
      this.filled += take
      at = take
      if (this.filled < 64) return this
      compress(this.h, this.block, 0, 64)
      this.filled = 0
    }
    const whole = bytes.length - ((bytes.length - at) % 64)
    compress(this.h, bytes, at, whole)
    at = whole
    this.block.set(bytes.subarray(at), 0)
    this.filled = bytes.length - at
    return this
  }

  /** The checksum in hex. The hash is spent by it. */
  hex(): string {
    const bits = this.length * 8
    const tail = new Uint8Array(this.filled < 56 ? 64 : 128)
    tail.set(this.block.subarray(0, this.filled))
    tail[this.filled] = 0x80
    const view = new DataView(tail.buffer)
    view.setUint32(tail.length - 8, Math.floor(bits / 0x100000000))
    view.setUint32(tail.length - 4, bits >>> 0)
    compress(this.h, tail, 0, tail.length)
    return Array.from(this.h, (n) => (n >>> 0).toString(16).padStart(8, '0')).join('')
  }
}

const w = new Int32Array(64)
/**
 * Works the whole blocks of 64 bytes between two places into a hash. All its numbers are whole ones
 * of 32 bits with a sign, which is what a browser reckons quickest in. And the rounds are written
 * out eight at a time: each round passes its eight words on by one place, and after eight of them
 * each is back in its own, so that none has to be moved.
 */
function compress(hash: Int32Array, bytes: Uint8Array, from: number, to: number): void {
  let a = hash[0]!
  let b = hash[1]!
  let c = hash[2]!
  let d = hash[3]!
  let e = hash[4]!
  let f = hash[5]!
  let g = hash[6]!
  let h = hash[7]!
  let t = 0
  for (let at = from; at < to; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = (bytes[at + i * 4]! << 24) | (bytes[at + i * 4 + 1]! << 16) | (bytes[at + i * 4 + 2]! << 8) | bytes[at + i * 4 + 3]!
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15]!
      const y = w[i - 2]!
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) | 0
    }
    for (let i = 0; i < 64; i += 8) {
      t = (h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + (g ^ (e & (f ^ g))) + K[i]! + w[i]!) | 0
      d = (d + t) | 0
      h = (t + (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) | (c & (a | b)))) | 0
      t = (g + (((d >>> 6) | (d << 26)) ^ ((d >>> 11) | (d << 21)) ^ ((d >>> 25) | (d << 7))) + (f ^ (d & (e ^ f))) + K[i + 1]! + w[i + 1]!) | 0
      c = (c + t) | 0
      g = (t + (((h >>> 2) | (h << 30)) ^ ((h >>> 13) | (h << 19)) ^ ((h >>> 22) | (h << 10))) + ((h & a) | (b & (h | a)))) | 0
      t = (f + (((c >>> 6) | (c << 26)) ^ ((c >>> 11) | (c << 21)) ^ ((c >>> 25) | (c << 7))) + (e ^ (c & (d ^ e))) + K[i + 2]! + w[i + 2]!) | 0
      b = (b + t) | 0
      f = (t + (((g >>> 2) | (g << 30)) ^ ((g >>> 13) | (g << 19)) ^ ((g >>> 22) | (g << 10))) + ((g & h) | (a & (g | h)))) | 0
      t = (e + (((b >>> 6) | (b << 26)) ^ ((b >>> 11) | (b << 21)) ^ ((b >>> 25) | (b << 7))) + (d ^ (b & (c ^ d))) + K[i + 3]! + w[i + 3]!) | 0
      a = (a + t) | 0
      e = (t + (((f >>> 2) | (f << 30)) ^ ((f >>> 13) | (f << 19)) ^ ((f >>> 22) | (f << 10))) + ((f & g) | (h & (f | g)))) | 0
      t = (d + (((a >>> 6) | (a << 26)) ^ ((a >>> 11) | (a << 21)) ^ ((a >>> 25) | (a << 7))) + (c ^ (a & (b ^ c))) + K[i + 4]! + w[i + 4]!) | 0
      h = (h + t) | 0
      d = (t + (((e >>> 2) | (e << 30)) ^ ((e >>> 13) | (e << 19)) ^ ((e >>> 22) | (e << 10))) + ((e & f) | (g & (e | f)))) | 0
      t = (c + (((h >>> 6) | (h << 26)) ^ ((h >>> 11) | (h << 21)) ^ ((h >>> 25) | (h << 7))) + (b ^ (h & (a ^ b))) + K[i + 5]! + w[i + 5]!) | 0
      g = (g + t) | 0
      c = (t + (((d >>> 2) | (d << 30)) ^ ((d >>> 13) | (d << 19)) ^ ((d >>> 22) | (d << 10))) + ((d & e) | (f & (d | e)))) | 0
      t = (b + (((g >>> 6) | (g << 26)) ^ ((g >>> 11) | (g << 21)) ^ ((g >>> 25) | (g << 7))) + (a ^ (g & (h ^ a))) + K[i + 6]! + w[i + 6]!) | 0
      f = (f + t) | 0
      b = (t + (((c >>> 2) | (c << 30)) ^ ((c >>> 13) | (c << 19)) ^ ((c >>> 22) | (c << 10))) + ((c & d) | (e & (c | d)))) | 0
      t = (a + (((f >>> 6) | (f << 26)) ^ ((f >>> 11) | (f << 21)) ^ ((f >>> 25) | (f << 7))) + (h ^ (f & (g ^ h))) + K[i + 7]! + w[i + 7]!) | 0
      e = (e + t) | 0
      a = (t + (((b >>> 2) | (b << 30)) ^ ((b >>> 13) | (b << 19)) ^ ((b >>> 22) | (b << 10))) + ((b & c) | (d & (b | c)))) | 0
    }
    a = hash[0] = (hash[0]! + a) | 0
    b = hash[1] = (hash[1]! + b) | 0
    c = hash[2] = (hash[2]! + c) | 0
    d = hash[3] = (hash[3]! + d) | 0
    e = hash[4] = (hash[4]! + e) | 0
    f = hash[5] = (hash[5]! + f) | 0
    g = hash[6] = (hash[6]! + g) | 0
    h = hash[7] = (hash[7]! + h) | 0
  }
}

/** How much of a file is read at once, and reckoned in one go: little enough that the site goes on answering in between, on a slow phone too. */
const PIECE = 512 * 1024

/** How much the browser is given at once, of all the files whose checksums it is asked for, since the whole of each is in memory meanwhile. */
const WHOLE = 64 * 1024 * 1024
/** How much of that it has now. */
let given = 0
const hexOf = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join('')

/** The SHA-256 of a file, in hex: by the browser where it can, and else read a piece at a time so that a large one is never held twice. */
export async function sha256Of(file: Blob): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (subtle && given + file.size <= WHOLE) {
    given += file.size
    try {
      return hexOf(await subtle.digest('SHA-256', await file.arrayBuffer()))
    } catch {
      // No room for the whole of it, say. A file that cannot be read at all fails below as well, and says why
    } finally {
      given -= file.size
    }
  }
  const hash = new Sha256()
  for (let at = 0; at < file.size; at += PIECE) hash.update(new Uint8Array(await file.slice(at, at + PIECE).arrayBuffer()))
  return hash.hex()
}
