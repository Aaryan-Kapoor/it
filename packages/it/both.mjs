// What the native program does too, written a second time in Rust, and is still in the TypeScript
// because the full program, the background service or the add-ons need it there. `both.json` keeps
// what each such part said when the two were last seen to be the same, so that a change to one that
// leaves the other as it was, as on taking in work that was begun before, is noticed
// (`packages/cli/both.test.ts`).
//   node both.mjs            says which have changed
//   node both.mjs --write    keeps them as they are now, once the Rust does the same
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const top = path.join(here, '../..')
const kept = path.join(here, 'both.json')

/** Every function and value a file of TypeScript has at its top, each by a hash of its text without its comments and however it is laid out. */
function parts(file) {
  const ts = createRequire(path.join(top, 'package.json'))('typescript')
  const source = ts.createSourceFile(file, readFileSync(path.join(top, file), 'utf8'), ts.ScriptTarget.Latest, true)
  const printer = ts.createPrinter({ removeComments: true })
  const found = {}
  const put = (name, node) => {
    const text = printer.printNode(ts.EmitHint.Unspecified, node, source).replace(/\s+/g, ' ')
    found[name] = createHash('sha256').update(text).digest('hex').slice(0, 12)
  }
  for (const node of source.statements) {
    if (ts.isFunctionDeclaration(node) && node.name) put(node.name.text, node)
    if (ts.isVariableStatement(node)) for (const one of node.declarationList.declarations) if (ts.isIdentifier(one.name)) put(one.name.text, one)
  }
  return found
}

/** What to do about each part that is not as it was, one line each. With `write`, they are kept as they are. */
export function changed(write = false) {
  const both = JSON.parse(readFileSync(kept, 'utf8'))
  const said = []
  for (const [rust, files] of Object.entries(both))
    for (const [file, names] of Object.entries(files)) {
      const now = parts(file)
      for (const [name, was] of Object.entries(names)) {
        if (!now[name]) said.push(`${name} is not in ${file} any more: take it out of packages/it/both.json.`)
        else if (now[name] !== was)
          said.push(
            `${name} in ${file} has changed, and packages/it/${rust} does the same: change it there too, and then run node packages/it/both.mjs --write.`,
          )
        if (write && now[name]) names[name] = now[name]
      }
    }
  if (write) writeFileSync(kept, `${JSON.stringify(both, null, 2)}\n`)
  return said
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const write = process.argv.includes('--write')
  const said = changed(write)
  for (const line of said) console.log(line)
  if (said.length && !write) process.exitCode = 1
}
