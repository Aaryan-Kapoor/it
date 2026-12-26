// What is built into the native program, read as it is packed (packages/it/pack.mjs).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'

/** One file of the site: its type and stored bytes in base64, compressed only when that is smaller. */
export interface SiteFile {
  type: string
  bytes: string
  encoding?: 'gzip'
}
export type Site = Record<string, SiteFile>

/** The files a pack holds, each by its path. */
export function unpacked(file: string): Site {
  const all = readFileSync(file)
  let at = all.indexOf(10) + 1
  const list = JSON.parse(all.subarray(0, at).toString()) as { path: string; type: string; gzip?: true; long: number }[]
  return Object.fromEntries(
    list.map(({ path, type, gzip, long }) => {
      at += long
      return [path, { type, bytes: all.subarray(at - long, at).toString('base64'), ...(gzip ? { encoding: 'gzip' as const } : {}) }]
    }),
  )
}
const asset = (name: string) => unpacked(path.join(import.meta.dirname, '..', 'assets', name))
/** The site as it was built into the program. */
export const BUILT = asset('site')
/** The two scripts It puts in pages (packages/runtime/build.mjs). */
const [runtime, still] = Object.entries(asset('scripts')).map(([path, { bytes, encoding }]) => {
  const kept = Buffer.from(bytes, 'base64')
  return { version: /\.([0-9a-f]+)\.js$/.exec(path)![1]!, text: (encoding ? gunzipSync(kept) : kept).toString() }
})
export const RUNTIME = runtime!.text
export const STILL = still!.text
export const STILL_VERSION = still!.version
