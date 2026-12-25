// Photos and other files as people have them, for the run to send and to hold what arrives against.
// A photo here is one a phone made: which way up it was held, and where it was taken, are written into it.

/** The smallest JPEG there is, near enough: one grey point. */
const POINT = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=',
  'base64',
)
const u16 = (n) => [n & 255, n >> 8]
const u32 = (n) => [...u16(n & 0xffff), ...u16(n >>> 16)]
/** What a camera writes: that the photo is to be turned to be seen upright, and that it was taken at 38° 42' 36" N, 9° 8' 0" W. */
export function exif() {
  const entry = (tag, kind, count, value) => [...u16(tag), ...u16(kind), ...u32(count), ...value]
  const degrees = (...of) => of.flatMap((n) => [...u32(n), ...u32(1)])
  // Its header, the list of what is said, the list of what is said of the place, and the two angles
  const said = [...u16(2), ...entry(0x0112, 3, 1, [...u16(6), 0, 0]), ...entry(0x8825, 4, 1, u32(38)), ...u32(0)]
  const place = [
    ...u16(4),
    ...entry(1, 2, 2, [78, 0, 0, 0]),
    ...entry(2, 5, 3, u32(92)),
    ...entry(3, 2, 2, [87, 0, 0, 0]),
    ...entry(4, 5, 3, u32(116)),
    ...u32(0),
  ]
  const tiff = [73, 73, 42, 0, ...u32(8), ...said, ...place, ...degrees(38, 42, 36), ...degrees(9, 8, 0)]
  const body = Buffer.from([...Buffer.from('Exif\0\0', 'latin1'), ...tiff])
  return Buffer.concat([Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255]), body])
}
/** A JPEG with what a camera writes put into it, first thing, as a camera does. The smallest one, where none is given. */
export const taken = (jpeg = POINT) => Buffer.concat([jpeg.subarray(0, 2), exif(), jpeg.subarray(2)])
/** Bytes that nothing makes smaller, the same each time. */
const noise = (size, seed = 7) => {
  const out = Buffer.alloc(size)
  let x = seed
  for (let i = 0; i < size; i++) {
    x = (x * 1664525 + 1013904223) >>> 0
    out[i] = x >>> 24
  }
  return out
}
/** A file of each kind that people send, but for a photo as large as a camera makes: by its name, its bytes. */
export const eachKind = (mark) => ({
  [`${mark}IMG_0412.jpg`]: taken(),
  // No browser here can draw one, and it goes as it is all the same: its box says it is a HEIC, and the rest is not looked at
  [`${mark}IMG_0413.HEIC`]: Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic\0\0\0\0mif1heic', 'latin1'), noise(300_000)]),
  [`${mark}Bildschirmfoto März (2).png`]: Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
  [`${mark}wave.gif`]: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
  [`${mark}plan.svg`]: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9000" height="9000"><!-- by hand --><circle r="4"/></svg>\r\n'),
  [`${mark}lease.pdf`]: Buffer.concat([Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1'), noise(50_000, 11), Buffer.from('\n%%EOF\n')]),
  [`${mark}nothing.txt`]: Buffer.alloc(0),
})
