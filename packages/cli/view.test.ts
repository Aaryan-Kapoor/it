// What `it look` and `it view` ask of a display, as their command lines say it.
import { describe, expect, test } from 'vitest'
import { optionsFor, parse } from './src/args'
import { type Asking, asking } from './src/view'

const read = (...words: string[]): Asking => {
  const a = parse(words.slice(1))
  optionsFor(words[0]!, a)
  return asking(words[0] as 'look' | 'view', a)
}
describe('what is asked of a display', () => {
  test('each command line is read as what it says', () => {
    expect(read('look')).toEqual({ does: 'look' })
    expect(read('look', '--id', 'shop', '--on', 'TV')).toEqual({ does: 'look', slug: 'shop' })
    expect(read('view', 'zoom', 'Sales', 'by', 'day', '--by', '2')).toEqual({ does: 'zoom', target: 'Sales by day', by: 2 })
    expect(read('view', 'zoom', '--area', '10, 20,300,200')).toEqual({ does: 'zoom', area: { x: 10, y: 20, width: 300, height: 200 } })
    expect(read('view', 'zoom')).toEqual({ does: 'zoom' })
    expect(read('view', 'scroll')).toEqual({ does: 'scroll', to: 'down' })
    expect(read('view', 'scroll', 'bottom')).toEqual({ does: 'scroll', to: 'bottom' })
    expect(read('view', 'scroll', 'Late parcels')).toEqual({ does: 'scroll', target: 'Late parcels' })
    expect(read('view', 'point', '#go', '--id', 'shop')).toEqual({ does: 'point', target: '#go', slug: 'shop' })
    for (const does of ['reset', 'home', 'reload'] as const) expect(read('view', does)).toEqual({ does })
  })
  test('what no display could do is refused, with how the command is written', () => {
    for (const words of [
      ['look', 'shop'],
      ['view'],
      ['view', 'spin'],
      ['view', 'point'],
      ['view', 'home', 'now'],
      ['view', 'home', '--id', 'shop'],
      ['view', 'zoom', '--by', '0'],
      ['view', 'zoom', '--by', 'much'],
      ['view', 'zoom', '--area', '1,2,3'],
      ['view', 'zoom', '--area', '1,,3,4'],
      ['view', 'zoom', '--area', '1,2,0,4'],
      ['view', 'zoom', 'Sales', '--area', '1,2,3,4'],
      ['view', 'point', 'Sales', '--by', '2'],
      ['view', 'zoom', '--everywhere'],
    ]) {
      const why = (() => {
        try {
          read(...words)
          return 'taken'
        } catch (err) {
          return (err as { code?: string }).code
        }
      })()
      expect([words.join(' '), why]).toEqual([words.join(' '), 'invalid'])
    }
  })
})
