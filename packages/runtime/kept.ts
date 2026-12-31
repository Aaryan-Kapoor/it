// Whether pages are kept (KEEPS_PAGES) as a test wants it, whatever It is shipped with: a module that
// the bundler reads as it stands in the folder, but for the one word.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const WHERE = /protocol[\\/]src[\\/]index\.ts$/
/** It's protocol with the constant as it is wanted. */
export function withPages(code: string, kept: boolean): string {
  const [before, after, ...more] = code.split(/(?<=export const KEEPS_PAGES: boolean = )(?:true|false)\b/)
  if (after === undefined || more.length) throw new Error('The protocol says in no one place whether pages are kept.')
  return `${before}${kept}${after}`
}
/** For Vite, which builds the site's part. */
export const pagesKept = {
  name: 'pages-kept',
  enforce: 'pre' as const,
  transform: (code: string, id: string) => (WHERE.test(id) ? withPages(code, true) : null),
}

/** The script in a page, built as build.mjs builds the one that is served. */
export async function scriptWith(kept: boolean): Promise<string> {
  const out = await build({
    entryPoints: [path.join(path.dirname(fileURLToPath(import.meta.url)), 'src/it.ts')],
    bundle: true,
    format: 'iife',
    minify: true,
    target: 'es2020',
    write: false,
    plugins: [
      {
        name: 'pages-kept',
        setup: (on) => void on.onLoad({ filter: WHERE }, async (file) => ({ contents: withPages(await readFile(file.path, 'utf8'), kept), loader: 'ts' })),
      },
    ],
  })
  return out.outputFiles[0]!.text
}
