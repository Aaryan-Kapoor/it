// What the standalone program starts with (`release.mjs`). An agent app runs a hook of It's after
// every tool its agent uses, and the agent waits for it each time. So a hook goes straight to its
// own code here, and the rest of the program, which it has no use for, is not loaded. Every other
// line goes to `main.ts`, and so does a hook that anything is unusual about.

// First here as in `main.ts`: a hook with something to print loads what brings `ws` with it (see there)
import './no-native'

const [command, harness, ...more] = process.argv.slice(2)

async function start(): Promise<void> {
  if (command === 'hook' && harness === 'codex' && !more.length) {
    const { quick } = await import('./hook-quick')
    if (quick) {
      const { hook } = await import('./hooks')
      await hook(harness, quick)
      process.exitCode ??= 0
      return
    }
  }
  await import('./main')
}

// Loading is not work every runtime counts, and one with nothing it counts ends the program (see
// `whileItRuns` in `main.ts`): without this Bun 1.4.5 ends a hook before it has asked anything
const loading = setInterval(() => {}, 1000)
void start().finally(() => clearInterval(loading))
