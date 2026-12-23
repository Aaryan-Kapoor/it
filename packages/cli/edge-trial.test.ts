import dgram from 'node:dgram'
import os from 'node:os'
import { test } from 'vitest'
import { findBrowsers, launch } from './src/serve/offline'

const lan = Object.values(os.networkInterfaces()).flat().find((i) => i?.family === 'IPv4' && !i.internal)!.address
const variants: [string, string[], string, number][] = [
  ['as now', [], '', 0],
  ['as now, 4 s later', [], '', 4000],
  ['in the profile', [], '{"webrtc":{"ip_handling_policy":"disable_non_proxied_udp","multiple_routes_enabled":false,"nonproxied_udp_enabled":false}}', 0],
  ['profile, 4 s later', [], '{"webrtc":{"ip_handling_policy":"disable_non_proxied_udp","multiple_routes_enabled":false,"nonproxied_udp_enabled":false}}', 4000],
  ['force too', ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp'], '', 0],
  ['mdns names left on', ['--disable-features=MediaRouter,DialMediaRouteProvider'], '', 0],
  ['no experiments', ['--disable-field-trial-config', '--disable-features=MediaRouter,DialMediaRouteProvider,WebRtcHideLocalIpsWithMdns,msWebRtcLocalhostIpHandling,ExperimentationAndConfigurationServiceControl,msEdgeECSFetch'], '', 0],
]
test('edge', async () => {
  let heard = 0
  const u = dgram.createSocket('udp4').on('message', () => heard++)
  await new Promise<void>((r) => u.bind(0, lan, r))
  for (const at of findBrowsers({ ...process.env, IT_OFFLINE_PICTURES: undefined }).filter((b) => !b.includes('osascript')))
    for (const [name, more, prefs, wait] of variants) {
      process.env.IT_TRIAL_PREFS = prefs
      process.env.IT_TRIAL = '1'
      const b = await launch({ browser: at }, more)
      heard = 0
      await new Promise((r) => setTimeout(r, wait))
      const { targetId } = await b.send('Target.createTarget', { url: 'about:blank' })
      const { sessionId } = (await b.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string }
      const expression = `new Promise(async (done) => { const got = []; const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:${lan}:${u.address().port}' }] }); pc.onicecandidate = (e) => e.candidate && got.push(e.candidate.candidate.slice(0, 100)); pc.createDataChannel(''); await pc.setLocalDescription(); setTimeout(() => done([pc.iceGatheringState, ...got]), 2000) })`
      const said = (await b.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)) as { result: { value: unknown } }
      const { product } = (await b.send('Browser.getVersion')) as { product: string }
      const args = name === 'as now' ? JSON.stringify(((await b.send('Browser.getBrowserCommandLine').catch(() => ({}))) as object)).slice(0, 200) : ''
      console.log(`  EDGE ${process.platform} ${at.split(/[\\/]/).at(-1)} ${product} | ${name}: ${JSON.stringify(said.result.value)} datagrams ${heard} ${args}`)
      await b.end()
    }
  u.close()
}, 300_000)
