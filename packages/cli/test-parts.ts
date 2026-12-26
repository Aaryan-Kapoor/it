// A long test file that mostly waits, run in parts side by side.
//
// vitest.config.ts has some files run several times at once, each time by a program of its own
// that is told which part it is. A file whose `test` comes from here puts every test it has into
// one of the parts, in turn, so that the parts are about as long as each other and together run
// each test once. A file that is told nothing runs all of its tests.
import type { TestAPI } from 'vitest'

/** Which part this is, counted from 1, and of how many, as `2/6`. */
export const PART = 'IT_TEST_PART'

export function inParts(test: TestAPI, told = process.env[PART] ?? '1/1'): TestAPI {
  const [part, of] = told.split('/').map(Number) as [number, number]
  if (!(part >= 1 && part <= of)) throw new Error(`${PART} is ${told}, which names no part`)
  let seen = 0
  const mine = () => seen++ % of === part - 1
  const cut = (whole: any): any =>
    new Proxy(whole, {
      // Only what is declared is counted: a test, or each row of a table of them
      apply: (_, __, given) => (mine() ? whole(...given) : undefined),
      get: (_, form) => {
        if (form === 'skipIf' || form === 'runIf') return (when: unknown) => cut(whole[form](when))
        if (form === 'each' || form === 'for')
          return (rows: readonly unknown[]) => {
            const kept = rows.filter(mine)
            return kept.length ? whole[form](kept) : () => {}
          }
        if (form === 'only' || form === 'skip' || form === 'todo') return cut(whole[form])
        // Any other form is run by every part, which costs time and leaves nothing out
        return whole[form]
      },
    })
  return cut(test)
}
