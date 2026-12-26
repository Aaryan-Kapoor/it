import { expect, test } from 'vitest'
// @ts-expect-error: a script of the native program's own, which has no types
import { changed } from '../it/both.mjs'

test('what the native program does as well has not been changed here alone', () => {
  expect(changed()).toEqual([])
})
