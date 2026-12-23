import net from 'node:net'
import { test } from 'vitest'
import { WebKit } from './src/serve/webkit'

const enc = (t: string) => new TextEncoder().encode(t)
const strip = (h: string, on: RegExp) => {
  const from = h.indexOf('const unwanted =')
  const to = h.indexOf('const size =')
  return h.slice(0, from) + `for (const one of ObjC.unwrap($.WKPreferences._features)) if (${on}.test(ObjC.unwrap(one.key))) preferences._setEnabledForFeature(true, one)\n` + h.slice(to)
}
const ask = async (source: ((h: string) => string) | undefined, html: string, ms: number) => {
  const said: string[] = []
  const w = await WebKit.start({ proved: true, source })
  const p = await w.open({ read: async (f) => (f === 'index.html' ? enc(html) : (said.push(f), null)), version: 1, revision: 0, state: {} }, 'dark')
  await p.wait(ms)
  await p.close()
  return said
}
const speech = `<h1>x</h1><script>const say=(s)=>fetch('said/'+encodeURIComponent(String(s)).replace(/%/g,'_'));
say('type-'+typeof speechSynthesis+'-'+(speechSynthesis===null)); try { say('voices-'+speechSynthesis.getVoices().length); const u=new SpeechSynthesisUtterance('one two three'); u.onstart=()=>say('started'); u.onend=()=>say('ended'); u.onerror=(e)=>say('error-'+e.error); speechSynthesis.speak(u); setTimeout(()=>say('speaking-'+speechSynthesis.speaking+'-pending-'+speechSynthesis.pending),1500) } catch(e) { say('threw-'+e.message) }</script>`
test('speech', async () => {
  console.log('  SPEECH off', JSON.stringify(await ask(undefined, speech, 5000)))
  console.log('  SPEECH on', JSON.stringify(await ask((h) => strip(h, /^SpeechSynthesis/), speech, 5000)))
  console.log('  SPEECH off, muted', JSON.stringify(await ask((h) => h.replace('  window = $.NSWindow', '  view._setPageMuted(1)\n  window = $.NSWindow'), speech, 5000)))
}, 120_000)
test('preconnect', async () => {
  let at = 0
  let t0 = 0
  const server = net.createServer((s) => { at ||= Date.now() - t0; s.destroy() })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const A = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
  const pages = {
    'link alone': `<link rel="preconnect" href="${A}"><h1>x</h1>`,
    'link and a fetch': `<link rel="preconnect" href="${A}"><h1>x</h1><script>fetch('${A}/',{mode:'no-cors'}).catch(()=>{})</script>`,
    'link and a socket': `<link rel="preconnect" href="${A}"><h1>x</h1><script>new WebSocket('${A.replace('http', 'ws')}/')</script>`,
    'link by script': `<h1>x</h1><script>const l=document.createElement('link');l.rel='preconnect';l.href='${A}';document.head.append(l)</script>`,
  }
  for (const [name, html] of Object.entries(pages)) {
    at = 0
    t0 = Date.now()
    await ask((h) => strip(h, /^LinkPreconnect$/), html, 4000)
    console.log(`  PRECONNECT ${name}: ${at || 'never'}`)
  }
  server.close()
}, 120_000)
