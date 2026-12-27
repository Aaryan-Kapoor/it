// Every check of the door and of the content service has a name in the source, and a row in
// docs/what-it-protects.md with the test that fails without it. `without.mjs` leaves each out and sees that test fail.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { checks, said } from './without.mjs'

test('each check in the source is in the document once, and none is there that the source has not', () => {
  expect(
    said()
      .map((one) => one.check)
      .sort(),
  ).toEqual(checks())
})

test('each test the document names is there', () => {
  const read = (file: string) => readFileSync(path.join(import.meta.dirname, '../../..', file), 'utf8')
  for (const { check, file, test: name } of said()) {
    const text = read(file)
    // One that is made for each of several things has their places in its name
    const each = [...text.matchAll(/'((?:[^'\\\n]|\\.)*%s(?:[^'\\\n]|\\.)*)'/g)].map((found) => found[1]!.split('%s'))
    const there = file.endsWith('.rs')
      ? text.includes(`fn ${name}(`)
      : text.includes(name) || each.some((parts) => name.startsWith(parts[0]!) && name.endsWith(parts.at(-1)!) && parts.every((part) => name.includes(part)))
    expect([check, name, there]).toEqual([check, name, true])
  }
})
