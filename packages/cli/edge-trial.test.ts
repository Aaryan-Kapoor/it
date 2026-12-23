import { readFileSync } from 'node:fs'
import { test } from 'vitest'
import { findBrowsers, launch } from './src/serve/offline'

const base = 'MediaRouter,DialMediaRouteProvider,WebRtcHideLocalIpsWithMdns'
const all = '{"webrtc":{"ip_handling_policy":"disable_non_proxied_udp","multiple_routes_enabled":false,"nonproxied_udp_enabled":false}}'
const one = '{"webrtc":{"ip_handling_policy":"disable_non_proxied_udp"}}'
const variants: [string, string[], string][] = [
  ['as now', [], one],
  ['all three settings', [], all],
  ['no field trials', ['--disable-field-trial-config'], one],
  ['no localhost handling', [`--disable-features=${base},msWebRtcLocalhostIpHandling`], one],
  ['no control', [`--disable-features=${base},ExperimentationAndConfigurationServiceControl`], one],
  ['no ecs', [`--disable-features=${base},msEdgeECSFetch`], one],
  ['all of them', ['--disable-field-trial-config', `--disable-features=${base},msWebRtcLocalhostIpHandling,ExperimentationAndConfigurationServiceControl,msEdgeECSFetch`], one],
]
test('edge', async () => {
  process.env.IT_TRIAL = '1'
  const at = findBrowsers({ ...process.env, IT_OFFLINE_PICTURES: undefined }).find((b) => /edge/i.test(b))!
  type B = Awaited<ReturnType<typeof launch>>
  const offers = async (b: B, sessionId: string) => {
    const expression = `new Promise((done) => { const pc = new RTCPeerConnection(); pc.onicecandidate = (e) => e.candidate && done(1); pc.onicegatheringstatechange = () => pc.iceGatheringState === 'complete' && done(0); pc.createDataChannel(''); pc.setLocalDescription(); setTimeout(done, 1500, 2) })`
    return ((await b.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)) as { result: { value: number } }).result.value
  }
  const blank = async (b: B, context?: string) => {
    const { targetId } = await b.send('Target.createTarget', { url: 'about:blank', ...(context ? { browserContextId: context } : {}) })
    return (await b.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string }
  }
  for (const [name, more, prefs] of variants) {
    process.env.IT_TRIAL_PREFS = prefs
    const said: string[] = []
    for (let n = 0; n < 4; n++) {
      const b = await launch({ browser: at }, more)
      const t = Date.now()
      const line: string[] = []
      const first = await blank(b)
      // New pages all along, in turn in the browser's own context and in one made for it, and the first one again at the end
      while (Date.now() - t < 5000) {
        const context = (await b.send('Target.createBrowserContext', { disposeOnDetach: true })).browserContextId as string
        line.push(`${Date.now() - t}:${await offers(b, (await blank(b)).sessionId)}${await offers(b, (await blank(b, context)).sessionId)}`)
        await new Promise((r) => setTimeout(r, 200))
      }
      said.push(`[${line.join(' ')} first page now ${await offers(b, first.sessionId)}]`)
      await b.end()
    }
    console.log(`  EDGE ${process.platform} ${name}: ${said.join(' ')}`)
  }
}, 600_000)
void readFileSync
