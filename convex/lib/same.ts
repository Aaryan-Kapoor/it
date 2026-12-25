/**
 * Whether two values say the same, whatever order the fields of what is in them are in: the
 * database gives an object back with its fields in an order of its own, and not in the one it
 * was written in, so that the text of the two would differ. A field that is undefined is no field.
 */
export const same = (a: unknown, b: unknown): boolean => ordered(a) === ordered(b)

const ordered = (value: unknown): string =>
  JSON.stringify(value ?? null, (_, x: unknown) =>
    x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : 1))) : x,
  )
