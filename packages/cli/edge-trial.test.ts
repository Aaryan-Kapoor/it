import { test } from 'vitest'
import { findBrowsers, launch } from './src/serve/offline'

test('edge', async () => {
  for (const at of findBrowsers({ ...process.env, IT_OFFLINE_PICTURES: undefined }).filter((b) => !b.includes('osascript'))) {
    const said: string[] = []
    for (let n = 0; n < 12; n++) {
      const t = Date.now()
      const how = await launch({ browser: at }).then(
        async (b) => (await b.end(), 'held'),
        (e) => (e as Error).message,
      )
      said.push(`${how} ${Date.now() - t}`)
    }
    console.log(`  EDGE ${process.platform} ${at.split(/[\\/]/).at(-1)}: ${said.join(', ')}`)
  }
}, 400_000)
