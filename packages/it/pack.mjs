// Packs files into the one form in which the native program carries them (`files_in` in
// src/serve/site.rs): a line of JSON that lists them, and then their bytes one after another. A file
// is kept compressed where that makes it smaller, and only in the one form: the program expands it
// for the few callers that do not take it so.
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

/** `files` are each its path, its type and its bytes. Answers with how many bytes they come to. */
export function pack(files, to) {
  const list = []
  const all = []
  for (const { path: at, type, bytes } of files) {
    const text = /^(text\/|application\/(json|manifest\+json))/.test(type) || type === 'image/svg+xml'
    const gzip = text ? gzipSync(bytes, { level: 9 }) : bytes
    const kept = gzip.length + 64 < bytes.length ? gzip : bytes
    list.push({ path: at, type, ...(kept === bytes ? {} : { gzip: true }), long: kept.length })
    all.push(kept)
  }
  mkdirSync(path.dirname(to), { recursive: true })
  const packed = Buffer.concat([Buffer.from(`${JSON.stringify(list)}\n`), ...all])
  writeFileSync(to, packed)
  return packed.length
}
/** Where the native program takes them from as it is built. */
export const assets = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets')
