// Which models an agent app has, as it says when it is asked: what is read out of each app's own
// answer, how an app that is slow, broken or missing is told from one that has no model, and when
// each is asked again. The apps are stand-ins here, a script of the test's own that Node runs; the
// real ones are asked in the checks of each app (e2e/apps).
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type StartModelOffer, startModelsOf } from '@it/protocol'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import {
  AGAIN_MS,
  type AskedApp,
  askModels,
  claudeOffer,
  ModelLists,
  ONLY_ASKED,
  onlyAsked,
  opencodeOffer,
  opencodeOfferPrinted,
  piOffer,
  type Said,
  STANDS_MS,
  standing,
} from './src/models'

const offered = (said: Said): StartModelOffer => {
  if (!said || !('offer' in said)) throw new Error(`no list: ${JSON.stringify(said)}`)
  return said.offer
}
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']

/** As Claude Code 2.1.357 says it to somebody signed in with a plan, cut down to what tells the cases apart. */
const CLAUDE = {
  models: [
    {
      value: 'default',
      resolvedModel: 'claude-opus-5-6',
      displayName: 'Default (recommended)',
      description: 'Opus 5.6 · For complex work',
      supportsEffort: true,
      supportedEffortLevels: LEVELS,
    },
    {
      value: 'opus',
      resolvedModel: 'claude-opus-5-6',
      displayName: 'Opus 5.6',
      description: 'For complex work and everyday tasks',
      supportsEffort: true,
      supportedEffortLevels: LEVELS,
    },
    { value: 'sonnet[1m]', resolvedModel: 'claude-sonnet-5-6[1m]', displayName: 'Sonnet 5.6 (1M context)', description: 'Most efficient' },
    {
      value: 'claude-opus-4-6',
      resolvedModel: 'claude-opus-4-6',
      displayName: 'Opus 4.6',
      description: 'For complex work and everyday tasks',
      overflow: true,
      supportsEffort: true,
      supportedEffortLevels: ['low', 'medium', 'high', 'max'],
    },
    { value: 'claude-haiku-4-5-20251001', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5', description: 'Fastest', overflow: true },
  ],
}
/** And as 2.1.287, the oldest It accepts, says it, which is also how a newer one does where nobody is signed in. */
const CLAUDE_BEFORE = {
  models: [
    { value: 'default', displayName: 'Default (recommended)', description: 'Use the default model (currently Opus 5.5) · $4/$20 per Mtok' },
    { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', description: 'Opus 5.5 · Best for everyday, complex tasks · $4/$20 per Mtok' },
    { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku', description: 'Haiku 4.5 · Fastest for quick answers' },
    { value: 'my-own-model', displayName: 'my-own-model', description: 'Custom model' },
  ],
}

describe('what an app says it has', () => {
  test('Claude Code’s own menu, each by its whole name, with the efforts it takes and the very model a short name stands for, and without its default', () => {
    expect(offered(claudeOffer(CLAUDE))).toEqual({
      models: [
        { id: 'opus', label: 'Opus 5.6', efforts: LEVELS, full: 'claude-opus-5-6' },
        { id: 'sonnet[1m]', label: 'Sonnet 5.6 (1M context)', efforts: [], full: 'claude-sonnet-5-6[1m]' },
        { id: 'claude-opus-4-6', label: 'Opus 4.6', efforts: ['low', 'medium', 'high', 'max'] },
        { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5', efforts: [] },
      ],
      efforts: LEVELS,
    })
  })

  test('where Claude Code names a model by its family alone, the whole name is read from its own words beside it', () => {
    expect(offered(claudeOffer(CLAUDE_BEFORE)).models.map((m) => [m.id, m.label])).toEqual([
      ['opus', 'Opus 5.5'],
      ['haiku', 'Haiku 4.5'],
      ['my-own-model', 'my-own-model'],
    ])
  })

  test('Pi’s models, each by its provider and its id, with the levels Pi itself lets it think at', () => {
    const said = {
      models: [
        { id: 'claude-fable-5', name: 'Claude Fable 5', provider: 'anthropic', reasoning: true, thinkingLevelMap: { off: null, xhigh: 'xhigh', max: 'max' } },
        { id: 'google/gemini-4', name: 'Gemini 4', provider: 'openrouter', reasoning: true },
        { id: 'llama', provider: 'local', reasoning: false },
        { id: 'nobody’s' },
      ],
    }
    expect(offered(piOffer(said))).toEqual({
      models: [
        { id: 'anthropic/claude-fable-5', label: 'Claude Fable 5', efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'], from: 'anthropic' },
        { id: 'openrouter/google/gemini-4', label: 'Gemini 4', efforts: ['off', 'minimal', 'low', 'medium', 'high'], from: 'openrouter' },
        { id: 'local/llama', label: 'llama', efforts: [], from: 'local' },
      ],
      efforts: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    })
    // Of one provider alone, there is nobody to tell it from
    expect(offered(piOffer({ models: [said.models[2]] })).models).toEqual([{ id: 'local/llama', label: 'llama', efforts: [] }])
  })

  test('OpenCode’s models, as its second version’s server gives them and as its first prints them', () => {
    const second = {
      data: [
        { id: '~openai/gpt-latest', providerID: 'openrouter', name: 'GPT Latest', type: 'chat', enabled: true, variants: [{ id: 'none' }, { id: 'high' }] },
        { id: 'big-pickle', providerID: 'opencode', name: 'Big Pickle', type: 'chat', enabled: true, variants: [] },
        { id: 'off', providerID: 'opencode', name: 'Turned off', type: 'chat', enabled: false },
        { id: 'pictures', providerID: 'opencode', name: 'Pictures', type: 'image', enabled: true },
      ],
    }
    const models = [
      { id: 'openrouter/~openai/gpt-latest', label: 'GPT Latest', efforts: ['none', 'high'], from: 'openrouter' },
      { id: 'opencode/big-pickle', label: 'Big Pickle', efforts: [], from: 'opencode' },
    ]
    expect(offered(opencodeOffer(second))).toEqual({ models, efforts: ['none', 'high'] })
    const first = [
      {
        id: '~openai/gpt-latest',
        providerID: 'openrouter',
        name: 'GPT Latest',
        cost: { input: 1 },
        variants: { none: {}, high: { a: { b: 1 } }, low: { disabled: true } },
      },
      { id: 'big-pickle', providerID: 'opencode', name: 'Big Pickle', variants: {} },
    ]
    const printed = first.map((m) => `${m.providerID}/${m.id}\n${JSON.stringify(m, null, 2)}\n`).join('')
    expect(offered(opencodeOfferPrinted(printed))).toEqual({ models, efforts: ['none', 'high'] })
    expect(offered(opencodeOfferPrinted(printed.replaceAll('\n', '\r\n'))).models).toEqual(models)
  })

  test('an app that has no model says so, and an answer that is no list is none', () => {
    const none = { models: [], efforts: [], why: 'none' }
    for (const said of [claudeOffer({ models: [CLAUDE.models[0]] }), piOffer({ models: [] }), opencodeOffer({ data: [] }), opencodeOfferPrinted('')])
      expect(offered(said)).toEqual(none)
    for (const odd of [null, undefined, 'text', {}, { models: 'many' }, { data: {} }])
      for (const read of [claudeOffer, piOffer, opencodeOffer]) expect(read(odd), JSON.stringify(odd)).toEqual({ why: 'failed' })
    expect(opencodeOfferPrinted('Something went wrong\n')).toEqual({ why: 'failed' })
    expect(opencodeOfferPrinted('a/b\n{\n  "id": "b"\n')).toEqual({ why: 'failed' })
  })

  test('a list longer than It takes is kept to what It takes, with how many more there are', () => {
    const data = Array.from({ length: 1003 }, (_, i) => ({ id: `m${i}`, providerID: 'openrouter', name: `Model ${i}`, variants: [] }))
    const offer = offered(opencodeOffer({ data }))
    expect([offer.models.length, offer.more]).toEqual([1000, 3])
    // And said again as it was kept, it says the same
    expect(startModelsOf({ opencode: offer }).opencode).toEqual(offer)
  })
})

describe('asking an app', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'it-models-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  /** An app that is a script of this test's: `args` and `env` are there for it to look at, and `said(line)` is called with each line it is given. */
  const app = (body: string): string[] => {
    const file = path.join(dir, 'app.mjs')
    writeFileSync(
      file,
      `import { createInterface } from 'node:readline'\nconst args = process.argv.slice(2)\nconst say = (x) => console.log(JSON.stringify(x))\n${body}`,
    )
    return [process.execPath, file]
  }
  const listens = (body: string) => app(`createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); ${body} })`)
  const ask = (harness: AskedApp, words: string[] | null, more: Partial<Parameters<typeof askModels>[1]> = {}) =>
    askModels(harness, { words, env: process.env, cwd: dir, patience: 20_000, ...more })

  test('Claude Code is asked at the start of a session, given no prompt, keeps no conversation, and starts no hook and no server of the person’s', async () => {
    const words = listens(`
      if (m.type !== 'control_request' || m.request.subtype !== 'initialize' || args.at(-1) !== '{"disableAllHooks":true}') process.exit(3)
      if (!['--print', '--no-session-persistence', '--strict-mcp-config'].every((a) => args.includes(a))) process.exit(4)
      say({ type: 'system', subtype: 'status' })
      say({ type: 'control_response', response: { subtype: 'success', request_id: 'another', response: { models: [] } } })
      say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: ${JSON.stringify(CLAUDE)} } })`)
    expect(offered(await ask('claude-code', words)).models.map((m) => m.label)).toEqual(['Opus 5.6', 'Sonnet 5.6 (1M context)', 'Opus 4.6', 'Haiku 4.5'])
  })

  test('Pi is asked with no session, and told by its environment that it holds no conversation', async () => {
    const words = listens(`
      if (!args.includes('--no-session') || process.env.${ONLY_ASKED} !== '1') process.exit(3)
      say({ type: 'extension_ui_request', id: 'x' })
      say({ id: m.id, type: 'response', command: m.type, success: true, data: { models: [{ id: 'llama', name: 'Llama', provider: 'local' }] } })`)
    expect(offered(await ask('pi', words)).models.map((m) => m.id)).toEqual(['local/llama'])
  })

  /** OpenCode 2 as a stand-in: a server that answers its owner alone, has its models only once its plugins are loaded, and ends with its input. */
  const opencode2 = () =>
    app(`
      import { createServer } from 'node:http'
      if (args.join(' ') === 'models --verbose') console.log('opencode/a\\n' + JSON.stringify({ id: 'a', providerID: 'opencode', name: 'First ' + (process.env.OPENCODE_DB ?? 'its own') }, null, 2))
      else if (args.join(' ') !== 'serve --stdio --port 0') process.exit(3)
      else {
        let looks = 0
        const owner = 'Basic ' + Buffer.from('opencode:' + process.env.OPENCODE_PASSWORD).toString('base64')
        const server = createServer((req, res) => {
          const url = new URL(req.url, 'http://x')
          // By its own name alone: a label is kept to eighty characters, and the way to a Mac's temporary folder is long
          const folder = (url.searchParams.get('location[directory]') ?? '').split(/[\\\\/]/).at(-1)
          const gives = {
            '/api/project': () => JSON.parse(process.env.PROJECTS ?? '[]'),
            '/api/plugin': () => ({ data: ++looks > 2 ? [{}] : [] }),
            '/api/model': () => ({ data: looks > 2 ? [{ id: 'a', providerID: 'x', name: [folder, process.env.OPENCODE_DB ?? 'its own'].join(' ') }] : [] }),
          }[url.pathname]
          if (req.headers.authorization !== owner || !process.env.OPENCODE_PASSWORD) res.writeHead(401).end()
          else res.writeHead(gives ? 200 : 404).end(JSON.stringify(gives?.()))
        })
        console.log('Performing a one-time migration')
        server.listen(0, '127.0.0.1', () => say({ url: 'http://127.0.0.1:' + server.address().port }))
        process.stdin.on('end', () => process.exit(0)).resume()
      }`)

  test('OpenCode is asked by the command its version has', async () => {
    const env = { ...process.env, XDG_DATA_HOME: path.join(dir, 'data') }
    expect(offered(await ask('opencode', opencode2(), { version: '1.18.32', env })).models.map((m) => m.label)).toEqual(['First :memory:'])
    for (const version of ['2.0.0', '2.2.5', '3.0.0'])
      expect(
        offered(await ask('opencode', opencode2(), { version, env })).models.map((m) => m.label),
        version,
      ).toEqual([':memory:'])
  })

  test('OpenCode 2, which notes a folder it is asked in as a project, is asked in the one used last, and with nothing of its own to note it in where it has none or was never used', async () => {
    const [older, newest] = ['older', 'the newest & last'].map((n) => path.join(dir, n)) as [string, string]
    const data = path.join(dir, 'data')
    const asks = async (projects: unknown) => {
      const said = await ask('opencode', opencode2(), { version: '2.2.5', env: { ...process.env, XDG_DATA_HOME: data, PROJECTS: JSON.stringify(projects) } })
      return said && 'offer' in said ? said.offer.models[0]!.label : said
    }
    mkdirSync(older)
    const projects = [
      { canonical: older, time: { updated: 5, active: 10 } },
      { canonical: newest, time: { updated: 1, active: 20 } },
      { canonical: 'not/whole', time: { active: 30 } },
    ]
    // Never used: its database is not made for this, beside a first start of the person's that makes it too
    expect(await asks(projects)).toBe(':memory:')
    mkdirSync(path.join(data, 'opencode'), { recursive: true })
    writeFileSync(path.join(data, 'opencode', 'opencode.db'), '')
    const first = await ask('opencode', opencode2(), { version: '1.18.32', env: { ...process.env, XDG_DATA_HOME: data } })
    expect(offered(first).models.map((m) => m.label)).toEqual(['First its own'])
    // One that is not there any more is passed over
    expect(await asks(projects)).toBe('older its own')
    mkdirSync(newest)
    expect(await asks(projects)).toBe('the newest & last its own')
    // None is there any more: it is asked with its own database all the same, which says who is signed in
    expect(await asks([])).toBe('its own')
  })

  test('OpenCode 2 is asked with nothing of a project’s own, and with every server of the person’s turned off, by a policy and by their names', () => {
    const home = path.join(dir, 'home')
    const env = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'c'), OPENCODE_CONFIG: path.join(home, 'named.json') }
    const files: Record<string, string> = {
      // As a person writes it, with the mark Windows PowerShell puts before what it writes, and with values from elsewhere, quoted and not
      [path.join(home, 'c', 'opencode', 'opencode.jsonc')]: `\uFEFF// my own, "with quotes"
        { "mcp": { "older": { "type": "local", "command": ["npx", "a//b, ]"], "timeout": {env:MS} }, /* and */ "timeout": { "x": 1 }, },
          "provider": { "p": { "key": "{env:KEY}", "more": {file:~/more.json}, } } }`,
      [path.join(home, 'named.json')]: '{ "mcp": { "servers": { "newer": { "type": "remote", "url": "https://x/y" } } } }',
      [path.join(home, '.opencode', 'opencode.json')]: '{ broken',
    }
    const given = onlyAsked(env, (file) => files[file])
    expect(given.OPENCODE_DISABLE_PROJECT_CONFIG).toBe('1')
    const off = { type: 'local', command: ['-'], disabled: true }
    const none = { action: 'mcp.use', resource: '*', effect: 'deny' }
    expect(JSON.parse(given.OPENCODE_CONFIG_CONTENT!)).toEqual({ mcp: { servers: { older: off, newer: off } }, policies: [none] })
    // What the person gives it that way themselves stays, but for its servers, and no policy of theirs comes after It's
    const allow = { action: 'mcp.use', resource: 'mine', effect: 'allow' }
    const theirs = onlyAsked({ ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: 'a/b', mcp: { mine: {} }, policies: [allow] }) }, () => undefined)
    expect(JSON.parse(theirs.OPENCODE_CONFIG_CONTENT!)).toEqual({ model: 'a/b', mcp: { servers: { mine: off } }, policies: [allow, none] })
    expect(JSON.parse(onlyAsked(env, () => undefined).OPENCODE_CONFIG_CONTENT!)).toEqual({ policies: [none] })
  })

  test('one that does not answer in time is late, and one that is missing, fails, refuses or says something else has failed', async () => {
    const began = performance.now()
    expect(await ask('claude-code', listens(''), { patience: 1500 })).toEqual({ why: 'late' })
    for (const version of ['1.18.32', '2.2.5'])
      expect(await ask('opencode', app('setInterval(() => {}, 1000)'), { patience: 1500, version }), version).toEqual({ why: 'late' })
    expect(performance.now() - began).toBeLessThan(15_000)
    const failed = { why: 'failed' }
    expect(await ask('pi', null)).toEqual(failed)
    expect(await ask('pi', [path.join(dir, 'no-such-program')])).toEqual(failed)
    expect(await ask('claude-code', app('process.exit(1)'))).toEqual(failed)
    expect(await ask('claude-code', app(`console.log('Please update')`))).toEqual(failed)
    expect(
      await ask('claude-code', listens(`say({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'no' } })`)),
    ).toEqual(failed)
    expect(await ask('pi', listens(`say({ id: m.id, type: 'response', success: false, error: 'no' })`))).toEqual(failed)
    // What was printed by a command that then failed is no list
    expect(await ask('opencode', app(`console.log('opencode/a'); process.exitCode = 1`), { version: '1.18.32' })).toEqual(failed)
    // Nor is what never stops printing
    expect(await ask('claude-code', app(`const x = 'x'.repeat(1e6); const more = () => process.stdout.write(x, more); more()`))).toEqual(failed)
    // A server that says it is somewhere else is not asked, and one that is gone gave no list
    expect(await ask('opencode', app(`say({ url: 'http://example.com' })`), { version: '2.2.5' })).toEqual(failed)
    expect(await ask('opencode', app(`say({ url: 'http://127.0.0.1:1' }); setInterval(() => {}, 1000)`), { version: '2.2.5' })).toEqual(failed)
  })

  test('a list is taken as it was printed where something the app started still holds its output', async () => {
    const words = app(`
      import { spawn } from 'node:child_process'
      import path from 'node:path'
      spawn(process.execPath, ['-e', 'setTimeout(() => {}, 6000)'], { stdio: ['ignore', 'inherit', 'ignore'], detached: true, cwd: path.parse(process.execPath).root }).unref()
      console.log('opencode/a\\n' + JSON.stringify({ id: 'a', providerID: 'opencode', name: 'Kept' }, null, 2))`)
    const began = performance.now()
    expect(offered(await ask('opencode', words, { version: '1.18.32' })).models.map((m) => m.label)).toEqual(['Kept'])
    expect(performance.now() - began).toBeLessThan(5000)
  })

  test('one that has answered and stays is ended, and one that is broken off says nothing', async () => {
    const stays = listens(`say({ id: m.id, type: 'response', success: true, data: { models: [] } }); setInterval(() => {}, 1000)`)
    expect(offered(await ask('pi', stays)).why).toBe('none')
    const stop = new AbortController()
    const asked = ask('pi', listens(''), { signal: stop.signal })
    setTimeout(() => stop.abort(), 300)
    expect(await asked).toBeNull()
    expect(await ask('pi', listens(''), { signal: stop.signal })).toBeNull()
  })
})

describe('when an app is asked again', () => {
  const some = (id: string): Said => ({ offer: { models: [{ id, label: id }], efforts: [] } })
  function lists(...answers: Said[]) {
    const clock = { now: 1_000_000 }
    const asked: AskedApp[] = []
    const all = new ModelLists(
      async (h) => {
        asked.push(h)
        return answers.length > 1 ? answers.shift()! : answers[0]!
      },
      () => clock.now,
    )
    return { all, asked, clock }
  }

  test('once an hour while nothing changes, and after a minute at the soonest where its version, its settings or who is signed in does', async () => {
    const { all, asked, clock } = lists(some('a'), some('a'), some('b'))
    expect(all.offer('pi')).toBeUndefined()
    expect(await all.look('pi', '1')).toBe(true)
    expect(all.offer('pi')!.models[0]!.id).toBe('a')
    clock.now += STANDS_MS - 1
    expect(await all.look('pi', '1')).toBe(false)
    expect(asked.length).toBe(1)
    clock.now += 1
    // Asked, and it says the same
    expect(await all.look('pi', '1')).toBe(false)
    expect(asked.length).toBe(2)
    clock.now += 30_000
    expect(await all.look('pi', '2')).toBe(false)
    expect(asked.length).toBe(2)
    clock.now += 30_000
    expect(await all.look('pi', '2')).toBe(true)
    expect(all.offer('pi')!.models[0]!.id).toBe('b')
  })

  test('sooner where it did not answer, less and less often, with the models it named before kept beside why', async () => {
    const { all, asked, clock } = lists(some('a'), { why: 'late' }, { why: 'failed' }, { why: 'late' }, some('a'))
    await all.look('claude-code', '1')
    clock.now += STANDS_MS
    expect(await all.look('claude-code', '1')).toBe(true)
    expect(all.offer('claude-code')).toEqual({ models: [{ id: 'a', label: 'a' }], efforts: [], why: 'late' })
    for (const [n, wait] of AGAIN_MS.slice(0, 3).entries()) {
      clock.now += wait - 1
      await all.look('claude-code', '1')
      expect(asked.length).toBe(2 + n)
      clock.now += 1
      await all.look('claude-code', '1')
      expect(asked.length).toBe(3 + n)
    }
    expect(all.offer('claude-code')).toEqual({ models: [{ id: 'a', label: 'a' }], efforts: [] })
  })

  test('never named a model: what is said is why, and no name', async () => {
    const { all } = lists({ why: 'late' })
    expect(await all.look('claude-code', '1')).toBe(true)
    expect(all.offer('claude-code')).toEqual({ models: [], efforts: [], why: 'late' })
  })

  test('one at a time, each once however often it is looked at meanwhile, and nothing is learned from one that was broken off', async () => {
    let running = 0
    let most = 0
    const all = new ModelLists(async (h) => {
      most = Math.max(most, ++running)
      await new Promise((r) => setTimeout(r, 20))
      running--
      return h === 'pi' ? null : some(h)
    })
    const [claude, pi, again] = await Promise.all([all.look('claude-code', '1'), all.look('pi', '1'), all.look('claude-code', '2')])
    expect([claude, pi, again, most]).toEqual([true, false, false, 1])
    expect(all.offer('pi')).toBeUndefined()
    all.forget('claude-code')
    expect(all.offer('claude-code')).toBeUndefined()
  })
})

test('what an app’s list hangs on changes with its version and with each of its own files, and with nothing beside them', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'it-standing-'))
  try {
    const env = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'c'), XDG_DATA_HOME: path.join(home, 'd') }
    const files: Record<AskedApp, string[]> = {
      'claude-code': ['.claude/settings.json', '.claude/.credentials.json'],
      pi: ['.pi/agent/settings.json', '.pi/agent/models.json', '.pi/agent/auth.json'],
      opencode: ['c/opencode/opencode.json', 'c/opencode/opencode.jsonc', 'd/opencode/auth.json'],
    }
    for (const [harness, its] of Object.entries(files) as [AskedApp, string[]][]) {
      const now = () => standing(harness, '1.0.0', env)
      const seen = new Set([now(), standing(harness, '1.0.1', env)])
      for (const file of its) {
        mkdirSync(path.dirname(path.join(home, file)), { recursive: true })
        writeFileSync(path.join(home, file), '{}')
        seen.add(now())
        utimesSync(path.join(home, file), 1000, 1000)
        seen.add(now())
      }
      expect(seen.size, harness).toBe(2 + 2 * its.length)
      if (harness === 'opencode') {
        // That it has been used, which its database says, and no use of it after that
        writeFileSync(path.join(home, 'd/opencode/opencode.db'), '')
        expect(seen.has(now())).toBe(false)
        seen.add(now())
        writeFileSync(path.join(home, 'd/opencode/opencode.db'), 'more')
      }
      writeFileSync(path.join(home, 'beside.json'), harness)
      expect(seen.has(now())).toBe(true)
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
