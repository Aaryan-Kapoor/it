import { describe, expect, test } from 'vitest'
import { COVER_HUES, COVER_TONES, coverColours, coverHue, coverHues, coverSize, coverTall } from './cover'

/** A colour in OKLCH as a screen shows it: its red, green and blue, linear, each from 0 to 1, as Björn Ottosson's own conversion has it. */
function linear(l: number, c: number, hue: number): [number, number, number] {
  const a = c * Math.cos((hue * Math.PI) / 180)
  const b = c * Math.sin((hue * Math.PI) / 180)
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ]
}
/** Its relative luminance, as WCAG measures it. */
const luminance = ([r, g, b]: [number, number, number]) => 0.2126 * r + 0.7152 * g + 0.0722 * b
/** How far apart two colours are for reading, as WCAG measures it: 4.5 is AA for text of any size. */
const contrast = (x: number, y: number) => (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)

describe('a card’s cover', () => {
  test('on every one of its colours, light and dark, its ink reads on its ground past WCAG’s AA, and every colour is one a screen shows', () => {
    const measured: string[] = []
    for (const scheme of ['light', 'dark'] as const) {
      const { ground, ink } = COVER_TONES[scheme]
      for (const h of COVER_HUES) {
        const g = linear(ground[0], ground[1], h)
        const i = linear(ink[0], ink[1], h)
        // Within sRGB, so that no screen draws it as another colour
        for (const v of [...g, ...i]) expect([scheme, h, v >= -0.001 && v <= 1.001]).toEqual([scheme, h, true])
        const ratio = contrast(luminance(g), luminance(i))
        if (ratio < 4.5) measured.push(`${scheme} ${h}: ${ratio.toFixed(2)}`)
        // Well past it, and not only just: the smallest name is 13 pixels
        expect(ratio).toBeGreaterThan(7)
      }
    }
    expect(measured).toEqual([])
  })

  test('a page has one colour, the same on every drawing and every screen, made from its id, and pages of one name are told apart by it', () => {
    expect(coverHue('page-1')).toBe(coverHue('page-1'))
    expect(COVER_HUES).toContain(coverHue('page-1'))
    expect(coverColours('page-1')).toEqual(coverColours('page-1'))
    expect(coverColours('page-1')['--cover-ground-light']).toBe(`oklch(0.93 0.031 ${coverHue('page-1')})`)
    // Of many pages, every colour is used, and none by most of them
    const counts = new Map<number, number>()
    for (let i = 0; i < 1200; i++) counts.set(coverHue(`k17${i}x9pages`), (counts.get(coverHue(`k17${i}x9pages`)) ?? 0) + 1)
    expect(counts.size).toBe(COVER_HUES.length)
    expect(Math.max(...counts.values())).toBeLessThan(200)
  })

  test('sets a short name very large and a long one smaller, counting a wide letter as two', () => {
    expect(['X', 'Lisbon', 'Q4 numbers', 'Household budget', 'Lisbon in May: three days, two nights'].map(coverSize)).toEqual(['xl', 'xl', 'l', 'l', 's'])
    expect(coverSize('Supercalifragilisticexpialidocious-dependency-graph-v2')).toBe('s')
    expect(coverSize('A very long name that an agent gave its page, which says far more than a name has room to say')).toBe('xs')
    // Seven letters of Japanese take the room of thirteen of a Latin face's
    expect(coverSize('東京出張の準備')).toBe('l')
    expect(coverSize('東京出張の準備リスト')).toBe('m')
    expect(coverSize('東京出張の準備リストと予定表と予算')).toBe('s')
    expect(coverSize('خطة الرحلة إلى مراكش')).toBe('m')
    expect(coverSize('  Lisbon  ')).toBe('xl')
  })

  test('gives a name in a script whose letters reach far above and below the line more room between its lines', () => {
    expect(['خطة الرحلة إلى مراكش', 'खरीदारी की सूची', 'รายการสิ่งที่ต้องทำ'].map(coverTall)).toEqual([true, true, true])
    expect(['Daily gypsy query', '東京出張の準備リスト', 'מסע לאילת', 'Moodboard ✨'].map(coverTall)).toEqual([false, false, false, false])
  })

  test('gives pages of one name hues none of the others of that name has, the first keeping its own, whatever the order they are given in', () => {
    // Ids that share a hue of their own, as two pages of one name may
    const ids = Array.from({ length: 400 }, (_, i) => `page-${i}`)
    const same = ids.filter((id) => coverHue(id) === coverHue(ids[0]!)).slice(0, 3)
    expect(same.length).toBe(3)
    const pages = [...same.map((id) => ({ id, title: 'Meeting notes' })), { id: 'other', title: 'Reading list' }]
    const hues = coverHues(pages)
    const first = [...same].sort()[0]!
    expect(hues.get(first)).toBe(coverHue(first))
    expect(new Set(same.map((id) => hues.get(id))).size).toBe(3)
    // A name of its own keeps its own, and is not in the answer; letter case and spaces round a name do not make it another
    expect(hues.has('other')).toBe(false)
    expect(coverHues([...pages].reverse())).toEqual(hues)
    expect(
      coverHues([
        { id: same[0]!, title: ' meeting NOTES ' },
        { id: same[1]!, title: 'Meeting notes' },
      ]).size,
    ).toBe(2)
    expect(coverColours(same[1]!, hues.get(same[1]!))['--cover-ground-dark']).toBe(`oklch(0.3 0.05 ${hues.get(same[1]!)})`)
    // More pages of one name than there are hues: each hue is used again only once every one is used
    const many = Array.from({ length: COVER_HUES.length + 2 }, (_, i) => ({ id: `n-${i}`, title: 'Notes' }))
    const all = [...coverHues(many).values()]
    expect(new Set(all.slice(0, COVER_HUES.length)).size).toBe(COVER_HUES.length)
  })
})
