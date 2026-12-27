// The native program listens to the backend by itself, with the part of Convex's live protocol
// that watching takes (packages/it/src/live.rs). It names the version of the `convex` package as
// it asks, so an update of that package moves it to whatever that version speaks. This fails where
// the package says that something of it is another than live.rs was written for.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const top = path.join(__dirname, '../..')
/** One of the client's own files, without its comments and however it is laid out. */
const client = (file: string) =>
  readFileSync(path.join(top, 'node_modules/convex/src/browser/sync', file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
    .replace(/\s+/g, ' ')
const live = readFileSync(path.join(top, 'packages/it/src/live.rs'), 'utf8')
const WHAT_TO_DO =
  'Convex’s live protocol is not the one packages/it/src/live.rs was written for. Read what changed in node_modules/convex/src/browser/sync, mend live.rs and its tests where that needs it, try `it wait` against a real backend, and only then write down here what the package says now.'

/** What live.rs says or hears, and what it has no use for: the last two answer what it never sends. */
const USED = ['Add', 'AuthError', 'Authenticate', 'Connect', 'ModifyQuerySet', 'Ping', 'QueryFailed', 'QueryUpdated', 'Transition', 'TransitionChunk']
const PASSED_OVER = ['Action', 'Event', 'FatalError', 'Mutation', 'QueryRemoved', 'Remove', 'ActionResponse', 'MutationResponse']

test('Convex’s live protocol is the one the native program speaks', () => {
  const protocol = client('protocol.ts')
  const kinds = [...new Set([...protocol.matchAll(/\btype: "(\w+)"/g)].map((m) => m[1]!))].sort()
  expect(kinds, WHAT_TO_DO).toEqual([...USED, ...PASSED_OVER].sort())
  for (const kind of USED) expect(live).toContain(`"${kind}"`)
  // Every message with all its parts, and how each is written
  expect(createHash('sha256').update(protocol).digest('hex'), WHAT_TO_DO).toBe('884ddda509f41c294f0aedfd15b8e4db7ae24ee81574a13ac90920d81cc8bb95')
  // Where it is asked, how long the backend is silent at the most, and how a message in parts is put together
  expect(client('client.ts'), WHAT_TO_DO).toMatch(/\/api\/\$\{version\}\/sync/)
  const manager = client('web_socket_manager.ts')
  expect(manager, WHAT_TO_DO).toContain('this.serverInactivityThreshold = 60000')
  expect(manager, WHAT_TO_DO).toMatch(/chunk\.partNumber !== this\.transitionChunkBuffer\.chunks\.length[\s\S]*this\.transitionChunkBuffer\.chunks\.join\(""\)/)
})
