import type { TestAPI } from 'vitest'
import { expect, test } from 'vitest'
import { inParts } from './test-parts'

/** The names of the tests one part declares, where the file declares one in each of the forms the tests use. */
function declared(told?: string): string[] {
  const names: string[] = []
  const form = (label: string): any =>
    Object.assign((name: string) => void names.push(`${label}${name}`), {
      each: (rows: unknown[]) => (name: string) => void names.push(...rows.map((row) => `${label}${name} ${row}`)),
      skipIf: (when: boolean) => form(when ? 'skipped ' : label),
    })
  const stand = inParts(form('') as TestAPI, told)
  stand('a', () => {})
  stand.each([1, 2, 3, 4])('b', () => {})
  stand.skipIf(true)('c', () => {})
  stand.skipIf(false).each([1, 2])('d', () => {})
  stand('e', () => {})
  return names
}

const all = ['a', 'b 1', 'b 2', 'b 3', 'b 4', 'skipped c', 'd 1', 'd 2', 'e']

test('the parts of a file run each of its tests once between them, in any number of parts', () => {
  expect(declared()).toEqual(all)
  for (const of of [1, 2, 3, 6, 20]) {
    const parts = Array.from({ length: of }, (_, i) => declared(`${i + 1}/${of}`))
    expect(parts.flat().sort()).toEqual([...all].sort())
    // And no part has more than its share
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(Math.ceil(all.length / of))
  }
})

test('a part that there is not is refused, and does not run nothing', () => {
  for (const told of ['0/4', '5/4', 'x', '']) expect(() => declared(told), told).toThrow('names no part')
})
