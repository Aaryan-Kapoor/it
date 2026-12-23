import dgram from 'node:dgram'
import os from 'node:os'
import { test } from 'vitest'
import { draw, findBrowsers, launch } from './src/serve/offline'

const lan = Object.values(os.networkInterfaces()).flat().find((i) => i?.family === 'IPv4' && !i.internal)!.address
test('edge', async () => {
  let heard = 0
  const u = dgram.createSocket('udp4').on('message', () => heard++)
  await new Promise<void>((r) => u.bind(0, lan, r))
  const rtc = (n: string) => `<script>{ const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:${lan}:${u.address().port}' }] }); pc.onicecandidate = (e) => e.candidate && fetch('address-${n}.txt'); pc.createDataChannel(''); pc.setLocalDescription() }</script>`
  const files: Record<string, string> = { 'index.html': `<!doctype html>${rtc('page')}<h1>Words</h1><p>And more of them</p><iframe src="inner.html"></iframe><iframe srcdoc="${rtc('srcdoc').replaceAll('"', '&quot;')}"></iframe><script>setTimeout(() => { const f = document.createElement('iframe'); f.src = 'inner.html'; document.body.append(f) }, 600)</script>`, 'inner.html': rtc('inner') }
  for (const at of findBrowsers({ ...process.env, IT_OFFLINE_PICTURES: undefined }).filter((b) => !b.includes('osascript')))
    for (const trial of ['', '1']) {
      process.env.IT_TRIAL = trial
      const said: string[] = []
      const b = await launch({ browser: at }).catch((e) => String(e))
      if (typeof b === 'string') { console.log(`  EDGE ${at} did not start: ${b}`); continue }
      for (let n = 0; n < 12; n++) {
        heard = 0
        const asked = new Set<string>()
        const t = Date.now()
        const came = await draw(b, { read: async (f) => { asked.add(f); return f in files ? new TextEncoder().encode(files[f]) : null }, version: 1, revision: 0, state: {} }, undefined, 'light').catch((e) => ({ why: String(e) }))
        said.push(`${'picture' in came ? 'drawn' : came.why} ${Date.now() - t}ms ${[...asked].filter((f) => f.startsWith('address')).join('+') || 'none'} datagrams ${heard}`)
      }
      await b.end()
      console.log(`  EDGE ${process.platform} ${at.split(/[\\/]/).at(-1)} ${trial ? 'WITHOUT waiting' : 'as it is'}: ${said.join(' | ')}`)
    }
  u.close()
}, 400_000)
