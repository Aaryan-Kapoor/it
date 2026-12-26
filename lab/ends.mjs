// It's own keeper and its own way of ending a job, as the connector uses them: once it says "ended", when does each program answer as gone by its number, as the test asks
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
if (!process.env.GITHUB_ACTIONS) throw new Error('only on a runner')
const { keeper, endJob } = await import('./wake.mjs'), [label, forMs] = [process.argv[2], Number(process.argv[3])], base = `${process.env.RUNNER_TEMP}/ends-${process.pid}`; mkdirSync(base)
const alive = (p) => { try { process.kill(p, 0); return true } catch { return false } }, sleep = (ms) => new Promise((r) => setTimeout(r, ms))
writeFileSync(`${base}/agent.cjs`, "const fs=require('fs');process.stdin.resume();process.stdin.on('end',()=>{const l=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',detached:true,windowsHide:true});l.unref();fs.writeFileSync(process.argv[2]+'.part',JSON.stringify([process.pid,l.pid]));fs.renameSync(process.argv[2]+'.part',process.argv[2]);setInterval(()=>{},1000)})")
const rows = [], said = {}; let late = 0
for (const end = Date.now() + forMs; Date.now() < end; ) {
  const run = randomUUID(), at = path.join(base, run), k = keeper([process.execPath, `${base}/agent.cjs`, at], run, process.env); if (typeof k === 'string') throw new Error(k)
  const c = spawn(k.file, k.args, { env: k.env, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true }); c.stdin.end('x'); while (!existsSync(at)) await sleep(20)
  const [own, left] = JSON.parse(readFileSync(at, 'utf8')), t = performance.now(), how = await endJob(run), done = performance.now(), look = [alive(own), alive(left)]; said[how] = (said[how] ?? 0) + 1
  let gap = 0; if (look[0] || look[1]) { late++; while (alive(own) || alive(left)) { if (performance.now() - done > 20000) break; await sleep(0) } gap = performance.now() - done; console.log(`LATE ${label}: ${how}, ${JSON.stringify(look)}, gone ${gap.toFixed(1)} ms later, the ending took ${(done - t).toFixed(0)} ms`) }
  rows.push(gap); for (const p of [own, left]) try { process.kill(p) } catch {}
}
rows.sort((a, b) => a - b); console.log(`ENDS ${label}: ${rows.length} rounds, said ${JSON.stringify(said)}, a number still answered in ${late}, the longest ${rows.at(-1).toFixed(1)} ms`); process.exit(0)
