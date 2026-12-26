// Everything an earlier release of It may have stored has to fit the schema of this one. The
// backend holds every stored row to a new schema before it takes the functions that come with
// it, and refuses them all for one row that does not fit. It then runs on with the functions
// from before, under a site that asks for new ones, and there is nothing yet that moves the data.
//
//   node scripts/schema.mjs     holds convex/schema.ts to the schema of every release, by their tags
//
// It names each field that a release could have stored in a way that is refused now: one that
// is gone, one that may no longer be left out, one that is new and has to be there, and one that
// takes less than it did. A table that is gone refuses nothing, and neither does an index.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const FILE = 'convex/schema.ts'
/** What is refused on purpose, once no row anywhere can still hold it: each as it is named below, such as `displays.usedAt`. */
const ON_PURPOSE = new Set([])

/** Where a value that `was` takes could be refused by `is`, each as the place and what is wrong there. */
export function refused(was, is, at) {
  if (is.type === 'any') return []
  if (was.type === 'union') return was.value.flatMap((one) => refused(one, is, at))
  // One that takes it whole is enough. Where none does, the nearest says what is wrong
  if (is.type === 'union') return is.value.map((one) => refused(was, one, at)).sort((a, b) => a.length - b.length)[0]
  // A literal fits its own kind, and an id is a string
  if (is.type !== 'literal' && (was.type === 'literal' ? typeof was.value : was.type === 'id' ? 'string' : '') === is.type) return []
  if (was.type !== is.type || was.tableName !== is.tableName || (is.type === 'literal' && was.value !== is.value))
    return [{ at, why: `took ${said(was)}, and takes ${said(is)}` }]
  if (was.type === 'array') return refused(was.value, is.value, `${at}[]`)
  if (was.type === 'record') return [...refused(was.keys, is.keys, `${at} (its keys)`), ...refused(was.values.fieldType, is.values.fieldType, `${at}{}`)]
  if (was.type !== 'object') return []
  return [...new Set([...Object.keys(was.value), ...Object.keys(is.value)])].flatMap((name) => {
    const [before, now, place] = [was.value[name], is.value[name], `${at}.${name}`]
    if (!now) return [{ at: place, why: 'is gone' }]
    if (!before) return now.optional ? [] : [{ at: place, why: 'is new, and has to be there' }]
    return [
      ...(before.optional && !now.optional ? [{ at: place, why: 'could be left out, and has to be there' }] : []),
      ...refused(before.fieldType, now.fieldType, place),
    ]
  })
}
const said = (one) => (one.type === 'literal' ? JSON.stringify(one.value) : one.type === 'id' ? `an id of ${one.tableName}` : one.type)

/** Where a row that one schema takes could be refused by another, of the tables that both have. */
export function rowsRefused(was, is) {
  return was.tables.flatMap((table) => {
    const now = is.tables.find((one) => one.tableName === table.tableName)
    return now ? refused(table.documentType ?? { type: 'any' }, now.documentType ?? { type: 'any' }, table.tableName) : []
  })
}

/** A schema as Convex is given it, from the text of its file. The file stands on Convex alone, so it is read without being written anywhere. */
export async function schemaOf(text) {
  const script = stripTypeScriptTypes(text).replace(/ from '(convex\/[a-z]+)'/g, (_, name) => ` from '${import.meta.resolve(name)}'`)
  const { default: schema } = await import(`data:text/javascript;base64,${Buffer.from(script).toString('base64')}`)
  return JSON.parse(schema.export())
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const releases = git('tag', '--list', '--sort=version:refname')
    .split('\n')
    .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag))
  if (!releases.length) {
    console.error('No release’s tag is in this copy of the repository, so there is nothing to compare with. `git fetch --tags` brings them.')
    process.exit(1)
  }
  const now = await schemaOf(readFileSync(path.join(root, FILE), 'utf8'))
  /** Each thing that is refused, with the releases that could have stored it. */
  const found = new Map()
  for (const tag of releases)
    for (const { at, why } of rowsRefused(await schemaOf(git('show', `${tag}:${FILE}`)), now)) {
      if (ON_PURPOSE.has(at)) continue
      const line = `${at} ${why}`
      found.set(line, [...(found.get(line) ?? []), tag])
    }
  if (found.size) {
    console.error(`${FILE} refuses what an earlier release may have stored, and an It that holds it would not take the functions of this version:`)
    for (const [line, tags] of found) console.error(`  ${line} (${tags.length > 1 ? `${tags[0]} to ${tags.at(-1)}` : tags[0]})`)
    process.exit(1)
  }
  console.log(`Everything the ${releases.length} releases from ${releases[0]} to ${releases.at(-1)} could have stored fits ${FILE}.`)
}
