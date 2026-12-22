// A trial of the Mac helper alone: which step it ends at, with and without each of its parts.
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const source = readFileSync('packages/cli/src/serve/webkit.ts', 'utf8')
const from = source.indexOf('String.raw`') + 11
const whole = source.slice(from, source.indexOf('\n`\n', from) + 1).replace(/\$\{(\w+)\}/g, (_, n) => ({ ACROSS: 1280, DOWN: 800, LOAD_MS: 8000 })[n])
const traced = whole.replace(/function (open|drawn)\([^)]*\) \{\n[\s\S]*?\n\}/g, (f, name) =>
  f
    .split('\n')
    .map((l, n) => (/^ {2}[a-z][^{}]*$/.test(l) && !/^ {2}(return|const points)/.test(l) ? `  trace('${name} ${n}'); ${l.trim()}` : l))
    .join('\n'),
)
const head = `const trace = (s) => $.NSFileHandle.fileHandleWithStandardError.writeData($(s + '\\n').dataUsingEncoding($.NSUTF8StringEncoding))\n`
const make = (text) => text.replace("ObjC.import('AppKit')\n", `ObjC.import('AppKit')\n${head}`)
const variants = { whole: make(traced) }
const { spawnSync } = await import('node:child_process')
const list = spawnSync(
  '/usr/bin/osascript',
  [
    '-l',
    'JavaScript',
    '-e',
    `ObjC.import('WebKit'); ObjC.import('unistd'); const o = [typeof $.NSData.data.length, String(!$.NSData.data.length), typeof $._exit]; for (const f of ObjC.unwrap($.WKPreferences._features)) o.push(ObjC.unwrap(f.key)); const p = $.WKPreferences.alloc.init; o.slice(0, 3).join() + ' ' + o.length + ' ' + o.filter((k) => /connect|fetch|transport|rtc|beacon|specul|dns|ping|share|notif|speech|socket|report|early/i.test(k)).map((k) => k + '=' + p._isEnabledForFeature(ObjC.unwrap($.WKPreferences._features).find((f) => ObjC.unwrap(f.key) === k))).join(' ')`,
  ],
  { encoding: 'utf8' },
)
console.log(list.stdout, list.stderr)
const page =
  '<body style="margin:0;background:#a00"><script>requestAnimationFrame(()=>requestAnimationFrame(()=>{document.body.style.background="#0a0";document.title=typeof RTCPeerConnection}))</script><h1>words</h1>'
const holder = '<body style="margin:0"><iframe sandbox="allow-scripts" src="/index.html" style="width:100%;height:600px;border:0"></iframe>'
async function trial(name, text) {
  const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', text])
  let err = ''
  let out = ''
  let held = ''
  const steps = [
    { open: 'it-page://local/__it/page', show: 'dark' },
    { wait: 900 },
    { width: 320, png: true },
    { width: 800 },
    { show: 'light' },
    { close: true },
  ]
  child.stderr.on('data', (c) => (err += c))
  child.stdin.on('error', () => {})
  const over = new Promise((r) => child.once('close', (code, signal) => r(`${code} ${signal}`)))
  child.stdout.on('data', (c) => {
    held += c
    for (let at = held.indexOf('\n'); at >= 0; at = held.indexOf('\n')) {
      const line = held.slice(0, at)
      held = held.slice(at + 1)
      out += `${line.slice(0, 200)}${line.length > 200 ? `… ${line.length}` : ''}\n`
      if (line.startsWith('=')) {
        const next = steps.shift()
        if (next) child.stdin.write(`${JSON.stringify(next)}\n`)
        else child.stdin.end()
      } else {
        const body = line.includes('__it/page') ? holder : page
        child.stdin.write(`${JSON.stringify({ status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from(body).toString('base64') })}\n`)
      }
    }
  })
  const how = await Promise.race([over, sleep(40_000).then(() => 'did not end')])
  child.kill('SIGKILL')
  console.log(`\n===== ${name}: ${how}, ${steps.length} steps left\n${out}--- ${err.slice(-1500)}`)
}
for (const [name, text] of Object.entries(variants)) await trial(name, text)
await sleep(5000)
const reports = path.join(os.homedir(), 'Library/Logs/DiagnosticReports')
for (const f of (existsSync(reports) ? readdirSync(reports) : []).filter((f) => f.includes('osascript')).slice(0, 2)) {
  const text = readFileSync(path.join(reports, f), 'utf8')
  try {
    const r = JSON.parse(text.slice(text.indexOf('\n')))
    const t = r.threads.find((x) => x.triggered)
    console.log(f, JSON.stringify(r.exception), JSON.stringify(r.asi), JSON.stringify(r.lastExceptionBacktrace?.slice(0, 14).map((x) => x.symbol)))
    console.log(
      t.frames
        .slice(0, 25)
        .map((x) => `${r.usedImages[x.imageIndex]?.name} ${x.symbol}`)
        .join('\n'),
    )
  } catch (e) {
    console.log(f, e.message, text.slice(0, 1500))
  }
}
