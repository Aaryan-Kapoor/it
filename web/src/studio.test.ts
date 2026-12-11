// A slow decode is still on its way when another file or size arrives. The grid must let it
// finish once, and keep a finished canvas sharp while a page is open.
import type { ConvexReactClient } from 'convex/react'
import { afterEach, expect, test, vi } from 'vitest'
import type { Id } from './lib'
import { studio } from './studio'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('a picture is decoded once, stays sharp away from the grid, and is ready on the first frame back', async () => {
  vi.useFakeTimers()
  const id = 'page' as Id<'artifacts'>
  const page = { id, version: 1, updatedAt: 0, pinned: false }
  const entry = { artifactId: id, scheme: 'light', version: 1, revision: 0, at: 0, type: 'image/webp', file: 'first' }
  const client = {
    watchQuery: () => ({ onUpdate: vi.fn(), localQueryResult: () => ({ pictures: [entry], misses: [] }) }),
    query: vi.fn(async () => [{ file: entry.file, bytes: new ArrayBuffer(4) }]),
  }
  const transfer = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ transferFromImageBitmap: transfer } as unknown as ImageBitmapRenderingContext)
  let finish!: (picture: ImageBitmap) => void
  const decode = vi.fn(
    () =>
      new Promise<ImageBitmap>((resolve) => {
        finish = resolve
      }),
  )
  vi.stubGlobal('createImageBitmap', decode)
  const pictures = studio(client as unknown as ConvexReactClient)
  pictures.listed([page])
  const box = document.createElement('div')
  const leave = pictures.attach(box, id)
  await vi.advanceTimersByTimeAsync(0)
  expect(decode).toHaveBeenCalledTimes(1)

  pictures.listed([page])
  await vi.advanceTimersByTimeAsync(0)
  expect(decode).toHaveBeenCalledTimes(1)
  const image = { width: 320, height: 200 } as ImageBitmap
  finish(image)
  await vi.advanceTimersByTimeAsync(0)
  expect(transfer).toHaveBeenCalledWith(image)

  leave()
  await vi.advanceTimersByTimeAsync(0)
  const back = document.createElement('div')
  pictures.attach(back, id)
  expect(back.querySelector('canvas')?.dataset.shown).toBe('true')
  await vi.advanceTimersByTimeAsync(0)
  expect(decode).toHaveBeenCalledTimes(1)
})
