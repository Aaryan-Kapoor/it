// What the check of the schema against every release's (scripts/schema.mjs) finds, and what it
// lets through. The check itself, over the releases' own tags, is a step of the first job.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { rowsRefused, schemaOf } from '../scripts/schema.mjs'

const table = (fields) => `import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'
export default defineSchema({ notes: defineTable({ ${fields} }) })`
/** What of `was` could be refused by `is`, each written as the fields of one table. */
const between = async (was, is) => rowsRefused(await schemaOf(table(was)), await schemaOf(table(is))).map(({ at, why }) => `${at} ${why}`)

describe('a schema held to one from before it', () => {
  test.each([
    ['a field that is required now', 'a: v.optional(v.number())', 'a: v.number()', 'notes.a could be left out, and has to be there'],
    ['a new field that has to be there', '', 'a: v.number()', 'notes.a is new, and has to be there'],
    ['a field that is gone', 'a: v.optional(v.number())', '', 'notes.a is gone'],
    ['another kind of value', 'a: v.number()', 'a: v.string()', 'notes.a took number, and takes string'],
    ['one literal fewer', "a: v.union(v.literal('x'), v.literal('y'))", "a: v.union(v.literal('x'), v.literal('z'))", 'notes.a took "y", and takes "x"'],
    ['an id of another table', "a: v.id('notes')", "a: v.id('users')", 'notes.a took an id of notes, and takes an id of users'],
    [
      'a field deep inside',
      'a: v.array(v.object({ b: v.optional(v.any()) }))',
      'a: v.array(v.object({ b: v.any() }))',
      'notes.a[].b could be left out, and has to be there',
    ],
    ['the values of a record', 'a: v.record(v.string(), v.any())', 'a: v.record(v.string(), v.number())', 'notes.a{} took any, and takes number'],
  ])('names %s', async (_, was, is, said) => expect(await between(was, is)).toEqual([said]))

  test('lets through what takes all that was taken before', async () => {
    const was = "a: v.literal('x'), b: v.union(v.number(), v.null()), c: v.object({ d: v.string() }), e: v.id('notes')"
    const is = 'a: v.optional(v.string()), b: v.union(v.null(), v.number(), v.string()), c: v.any(), e: v.string(), f: v.optional(v.number())'
    expect(await between(was, is)).toEqual([])
  })

  test('reads the schema of this version, and finds it to take its own rows', async () => {
    const now = await schemaOf(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'convex', 'schema.ts'), 'utf8'))
    expect(now.tables.length).toBeGreaterThan(30)
    expect(rowsRefused(now, now)).toEqual([])
  })
})
