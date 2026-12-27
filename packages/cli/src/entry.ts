// What the standalone program starts with (`release.mjs`).

// First here as in `main.ts`, which brings what brings `ws` with it (see there)
import './no-native'
import path from 'node:path'
import { FIRST_WORDS, NATIVE_COMMANDS } from '@it/protocol'
import { FULL, LOOKS_AFTER } from './installation-home'
import type { Problem } from './problem'

const command = process.argv[2]

async function start(): Promise<void> {
  // Under any name but its own, and for what is the native program's to do, this may not be the one to go on.
  // And what looks after the installation puts the two right first
  const looks = process.argv0 === FIRST_WORDS.handed && LOOKS_AFTER.includes(command ?? '')
  if (looks || path.basename(process.execPath).toLowerCase() !== FULL || (NATIVE_COMMANDS as readonly string[]).includes(command ?? '')) {
    try {
      await (await import('./native')).startOver(command)
    } catch (err) {
      // An agent app waits for its hooks and shows what they say: one that cannot do its part says nothing, ever
      if (command === 'hook') process.exit(0)
      const [{ failure }, { parse }] = await Promise.all([import('./output'), import('./args')])
      failure(err as Problem, parse([]))
      process.exit(1)
    }
  }
  await import('./main')
}

// Loading is not work every runtime counts, and one with nothing it counts ends the program (see
// `whileItRuns` in `main.ts`): without this Bun 1.4.5 ends it before it has begun
const loading = setInterval(() => {}, 1000)
void start().finally(() => clearInterval(loading))
