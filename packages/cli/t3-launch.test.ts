// Launching a workspace's thread in T3 Code: which project a folder is, which model and mode a
// thread is launched with, and the launch itself, asked of a stand-in for T3 Code's server and
// its socket, as `t3Send` asks it to take a message.
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, test } from 'vitest'
import { launchIds, t3Launch, t3ModelFor, t3OffersOf, t3ProjectFor, t3RuntimeMode, t3Stop, t3ThreadConversation } from './src/t3'

const scratch = mkdtempSync(path.join(os.tmpdir(), 'it-t3-launch-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

const claudeModel = { instanceId: 'claudeAgent', model: 'claude-opus-5-5', options: [{ id: 'effort', value: 'high' }] }
const codexModel = { instanceId: 'codex', model: 'gpt-6-astra' }
const shell = {
  projects: [
    { id: 'site', workspaceRoot: '/work/site', defaultModelSelection: claudeModel },
    { id: 'api', workspaceRoot: '/work/api/', defaultModelSelection: null },
    { id: 'old', workspaceRoot: '/work/old', defaultModelSelection: null, archivedAt: '2026-01-01T00:00:00.000Z' },
  ],
  threads: [
    {
      id: 't-1',
      projectId: 'api',
      worktreePath: '/home/a/.t3/worktrees/api/feature',
      modelSelection: { provider: 'codex', model: 'gpt-5.6-sol' },
      updatedAt: '2026-10-01T00:00:00.000Z',
    },
    { id: 't-2', projectId: 'site', worktreePath: null, modelSelection: codexModel, updatedAt: '2026-11-01T00:00:00.000Z' },
    {
      id: 't-3',
      projectId: 'site',
      worktreePath: '/work/gone-thread',
      modelSelection: codexModel,
      updatedAt: '2026-11-02T00:00:00.000Z',
      archivedAt: '2026-11-03T00:00:00.000Z',
    },
  ],
}

describe('the models T3 Code offers for a thread', () => {
  test('are each app’s models as its server lists them, with the efforts of each, and nothing for an app it does not run', () => {
    const select = (id: string, ...values: string[]) => ({ id, label: id, type: 'select', options: values.map((v) => ({ id: v, label: v })) })
    const config = {
      providers: [
        {
          instanceId: 'claudeAgent',
          driver: 'claudeAgent',
          enabled: true,
          models: [
            {
              slug: 'claude-opus-5-5',
              name: 'Claude Opus 5.5',
              isCustom: false,
              capabilities: { optionDescriptors: [select('effort', 'low', 'high', 'max')] },
            },
            { slug: 'claude-haiku-5', name: 'Claude Haiku 5', isCustom: false, capabilities: null },
            { slug: 'has spaces', name: 'Odd', isCustom: true, capabilities: null },
          ],
        },
        {
          instanceId: 'codex',
          driver: 'codex',
          enabled: true,
          models: [
            {
              slug: 'gpt-6.2-sol',
              name: 'GPT-6.2-Sol',
              isCustom: false,
              capabilities: { optionDescriptors: [{ id: 'fastMode', label: 'Fast', type: 'boolean' }, select('reasoningEffort', 'low', 'ultra')] },
            },
          ],
        },
        { instanceId: 'codex-work', driver: 'codex', enabled: true, models: [{ slug: 'other', name: 'Other', isCustom: false, capabilities: null }] },
        { instanceId: 'cursor', driver: 'cursor', enabled: true, models: [{ slug: 'auto', name: 'Auto', isCustom: false, capabilities: null }] },
      ],
    }
    expect(t3OffersOf(config)).toEqual({
      'claude-code': {
        models: [
          { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: ['low', 'high', 'max'] },
          { id: 'claude-haiku-5', label: 'Claude Haiku 5', efforts: [] },
        ],
        efforts: ['low', 'high', 'max'],
        // The one with a space in its name, which no command line is given
        more: 1,
      },
      codex: { models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', efforts: ['low', 'ultra'] }], efforts: ['low', 'ultra'] },
    })
    // A provider that is turned off offers nothing, and an answer that is not a list of them offers nothing at all
    expect(t3OffersOf({ providers: [{ ...config.providers[1], enabled: false }] })).toEqual({})
    for (const said of [null, {}, { providers: 'many' }, 'text']) expect(t3OffersOf(said)).toEqual({})
  })
})

describe('the project a folder is in T3 Code', () => {
  test('is the project whose folder it is, however many strokes end it, and a thread works in its root', () => {
    expect(t3ProjectFor(shell, '/work/site', 'linux')).toEqual({ projectId: 'site', workspaceStrategy: { type: 'root' } })
    expect(t3ProjectFor(shell, '/work/api', 'linux')).toEqual({ projectId: 'api', workspaceStrategy: { type: 'root' } })
  })
  test('is the project one of whose threads works in it as its own worktree, and a thread works in that worktree', () => {
    expect(t3ProjectFor(shell, '/home/a/.t3/worktrees/api/feature', 'linux')).toEqual({
      projectId: 'api',
      workspaceStrategy: { type: 'existing_worktree', worktreePath: '/home/a/.t3/worktrees/api/feature' },
    })
  })
  test('is none for a folder inside a project’s, which T3 Code would not run the thread in, for an archived project, and for an archived thread’s worktree', () => {
    for (const folder of ['/work/site/pages', '/work/old', '/work/gone-thread', '/work', '/elsewhere'])
      expect(t3ProjectFor(shell, folder, 'linux'), folder).toBeUndefined()
  })
  test('on Windows a folder is the same in any capitals and with either stroke', () => {
    const win = { projects: [{ id: 'w', workspaceRoot: 'C:\\Work\\Site' }], threads: [] }
    expect(t3ProjectFor(win, 'c:/work/site/', 'win32')?.projectId).toBe('w')
  })
})

describe('the model and mode a workspace’s thread is launched with', () => {
  test('the model is the project’s own where it is for the app, else that of the app’s thread that changed last in the project, else anywhere, else another project’s, and none where T3 Code has none', () => {
    expect(t3ModelFor(shell, 'claude-code', 'site')).toEqual(claudeModel)
    expect(t3ModelFor(shell, 'codex', 'site')).toEqual(codexModel)
    // Written by an older T3 Code as `provider`, which it reads as the instance
    expect(t3ModelFor(shell, 'codex', 'api')).toEqual({ instanceId: 'codex', model: 'gpt-5.6-sol' })
    // With no thread of the app anywhere, another project's own default for it
    expect(t3ModelFor(shell, 'claude-code', 'api')).toEqual(claudeModel)
    expect(t3ModelFor({ projects: [], threads: [] }, 'codex', 'site')).toBeUndefined()
    expect(t3ModelFor(shell, 'pi', 'site')).toBeUndefined()
  })
  test('the mode is the one of T3 Code’s that allows no more than the one chosen, or the one for reopened conversations, or the app’s default, and none for Codex’s Read Only', () => {
    expect(['bypassPermissions', 'auto', 'acceptEdits', 'default', 'dontAsk'].map((m) => t3RuntimeMode('claude-code', m))).toEqual([
      'full-access',
      'auto',
      'auto-accept-edits',
      'approval-required',
      'approval-required',
    ])
    expect(['full-access', 'approve-for-me', 'ask', 'read-only'].map((m) => t3RuntimeMode('codex', m))).toEqual([
      'full-access',
      'auto',
      'approval-required',
      undefined,
    ])
    expect(t3RuntimeMode('claude-code', null)).toBe('auto')
    expect(t3RuntimeMode('claude-code', undefined, 'bypassPermissions')).toBe('full-access')
    expect(t3RuntimeMode('claude-code', 'conversation')).toBe('auto')
    expect(t3RuntimeMode('codex', null)).toBe('auto')
    // A name this It does not know is the one that allows least
    expect(t3RuntimeMode('claude-code', 'a-newer-mode')).toBe('approval-required')
    expect(t3RuntimeMode('codex', 'a-newer-mode')).toBeUndefined()
    expect(t3RuntimeMode('pi', null)).toBeUndefined()
  })
  test('its ids are made from the workspace, the same again after no answer and new after a refusal', () => {
    expect(launchIds('wq3k9x2m7p4a8b6c1d5e', 0)).toEqual(launchIds('wq3k9x2m7p4a8b6c1d5e', 0))
    expect(launchIds('wq3k9x2m7p4a8b6c1d5e', 1).commandId).not.toBe(launchIds('wq3k9x2m7p4a8b6c1d5e', 0).commandId)
    expect(launchIds('wq3k9x2m7p4a8b6c1d5f', 0).commandId).not.toBe(launchIds('wq3k9x2m7p4a8b6c1d5e', 0).commandId)
    expect(launchIds('wq3k9x2m7p4a8b6c1d5e', 0).commandId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })
})

/** What the stand-in does with a request over its socket: answer it, refuse it, fail at it, say nothing, or close the connection. */
type Doing = 'answer' | 'refuse' | 'defect' | 'silent' | 'close'

/**
 * A stand-in for T3 Code's server: its shell, a ticket for its socket, a thread's snapshot, and the
 * socket itself, which speaks just enough of WebSocket for one request and its answer. `protocol`
 * is the version of T3 Code's protocol it speaks: asked in another, it refuses as T3 Code does.
 */
async function standIn(listed: unknown, protocol = '2') {
  const folder = mkdtempSync(path.join(scratch, 'server-'))
  const program = path.join(folder, 't3')
  writeFileSync(program, '#!/bin/sh\necho \'{"token":"a-session"}\'\n')
  chmodSync(program, 0o755)
  const asked: { path: string; protocol: string | undefined; authorization: string | undefined }[] = []
  const requests: { tag: string; payload: Record<string, unknown>; query: Record<string, string> }[] = []
  const launched = new Map<string, string>()
  let doing: Doing[] = []
  const answers = http.createServer((req, res) => {
    const json = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    asked.push({ path: req.url ?? '', protocol: req.headers['x-t3-orchestration-protocol'] as string | undefined, authorization: req.headers.authorization })
    if (req.headers['x-t3-orchestration-protocol'] !== protocol) return json(400, { code: 'invalid_request' })
    if (req.url === '/api/orchestration/shell') return json(200, listed)
    if (req.url === '/api/auth/websocket-ticket' && req.method === 'POST') return json(200, { ticket: 'a-ticket' })
    if (req.url === '/api/orchestration/threads/thread-new/bounded')
      return json(200, {
        projection: {
          thread: { id: 'thread-new', activeProviderThreadId: 'pt-1' },
          providerThreads: [
            {
              id: 'pt-1',
              driver: 'claudeAgent',
              appThreadId: 'thread-new',
              ownerNodeId: null,
              nativeThreadRef: { nativeId: 'claude-conversation', strength: 'strong' },
            },
          ],
        },
      })
    return json(404, {})
  })
  answers.on('upgrade', (req, socket: Socket) => {
    const url = new URL(req.url ?? '/', 'http://stand-in')
    if (url.searchParams.get('orchestrationProtocol') !== protocol || url.searchParams.get('wsTicket') !== 'a-ticket') {
      socket.end('HTTP/1.1 426 Upgrade Required\r\ncontent-length: 0\r\n\r\n')
      return
    }
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    const send = (text: string) => {
      const body = Buffer.from(text)
      const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255])
      socket.write(Buffer.concat([head, body]))
    }
    let held = Buffer.alloc(0)
    socket.on('data', (piece: Buffer) => {
      held = Buffer.concat([held, piece])
      while (held.length >= 2) {
        const opcode = held[0]! & 0x0f
        let length = held[1]! & 0x7f
        let at = 2
        if (length === 126) {
          length = held.readUInt16BE(2)
          at = 4
        } else if (length === 127) {
          length = Number(held.readBigUInt64BE(2))
          at = 10
        }
        const mask = held.subarray(at, at + 4)
        at += 4
        if (held.length < at + length) return
        const body = Buffer.from(held.subarray(at, at + length).map((b, i) => b ^ mask[i % 4]!))
        held = held.subarray(at + length)
        if (opcode === 8) return socket.end()
        if (opcode !== 1) continue
        const frame = JSON.parse(body.toString('utf8'))
        requests.push({ tag: frame.tag, payload: frame.payload, query: Object.fromEntries(url.searchParams) })
        const now = doing.shift() ?? 'answer'
        if (now === 'close') return socket.destroy()
        if (now === 'silent') continue
        if (now === 'defect') send(JSON.stringify({ _tag: 'Defect', defect: 'boom' }))
        else if (now === 'refuse')
          send(
            JSON.stringify({ _tag: 'Exit', requestId: frame.id, exit: { _tag: 'Failure', cause: [{ _tag: 'Fail', error: { _tag: 'ThreadLaunchError' } }] } }),
          )
        else {
          // The same command again is answered with the thread it launched the first time
          const commandId = String(frame.payload.commandId)
          const thread = launched.get(commandId) ?? (launched.size === 0 ? 'thread-new' : `thread-${launched.size + 1}`)
          const resumed = launched.has(commandId)
          launched.set(commandId, thread)
          send(
            JSON.stringify({
              _tag: 'Exit',
              requestId: frame.id,
              exit: { _tag: 'Success', value: { threadId: thread, resumed, projection: { thread: { id: thread } } } },
            }),
          )
        }
      }
    })
    socket.on('error', () => {})
  })
  await new Promise<void>((r) => answers.listen(0, '127.0.0.1', r))
  return {
    t3: { origin: `http://127.0.0.1:${(answers.address() as AddressInfo).port}`, home: folder, command: [program] },
    asked,
    requests,
    launched,
    will: (...next: Doing[]) => {
      doing = next
    },
    close: () => {
      answers.closeAllConnections()
      answers.close()
    },
  }
}

const TEXT = '[It] You were started from It.\n\nMake me a page that tracks the {"budget":"s3cret"} for the kitchen'
const start = (workspace: string, more: Record<string, unknown> = {}) => ({
  harness: 'claude-code',
  folder: '/work/site',
  text: TEXT,
  title: 'Make me a page that tracks the budget for the kitchen, with a chart of every month and a list of what was bought',
  workspace,
  ...more,
})

describe.skipIf(process.platform === 'win32')('launching a workspace’s thread, asked of a server', () => {
  test('is one launch over T3 Code’s socket, under It’s session and in its protocol, in the folder’s project, with what the agent is asked as the first message', async () => {
    const server = await standIn(shell)
    try {
      expect(await t3Launch(server.t3, start('wlaunchlaunchlaunch01'), 'linux')).toEqual({ thread: 'thread-new', resumed: false })
      expect(server.requests).toHaveLength(1)
      const [request] = server.requests
      expect(request!.tag).toBe('orchestration.launchThread')
      expect(request!.query).toEqual({ wsTicket: 'a-ticket', orchestrationProtocol: '2' })
      const ids = launchIds('wlaunchlaunchlaunch01', 0)
      expect(request!.payload).toEqual({
        commandId: ids.commandId,
        creationSource: 'mcp',
        projectId: 'site',
        title: 'Make me a page that tracks the budget for the kitchen, with a chart of every mo…',
        modelSelection: claudeModel,
        runtimeMode: 'auto',
        interactionMode: 'default',
        workspaceStrategy: { type: 'root' },
        initialMessage: { messageId: ids.messageId, text: TEXT, attachments: [] },
      })
      // Every request went in protocol 2, under the session T3 Code's own command issued
      expect(server.asked.every((a) => a.protocol === '2' && a.authorization === 'Bearer a-session')).toBe(true)
      // And the conversation T3 Code began in it is learned from the thread
      expect(await t3ThreadConversation(server.t3, 'thread-new')).toEqual({ harness: 'claude-code', id: 'claude-conversation' })
      expect(await t3ThreadConversation(server.t3, 'no-such-thread')).toBeUndefined()
    } finally {
      server.close()
    }
  })

  test('asked again after no answer is the same launch, which T3 Code answers with the thread it launched, and never a second thread', async () => {
    const server = await standIn(shell)
    try {
      for (const silence of ['close', 'defect'] as const) {
        const workspace = silence === 'close' ? 'wlaunchlaunchclose01' : 'wlaunchlaunchdefect1'
        // The first is done by T3 Code and its answer is lost
        server.will('answer')
        server.launched.clear()
        expect(await t3Launch(server.t3, start(workspace), 'linux')).toEqual({ thread: 'thread-new', resumed: false })
        server.will(silence)
        expect(await t3Launch(server.t3, start(workspace), 'linux')).toMatchObject({ failure: 't3_unanswered' })
        server.will('answer')
        expect(await t3Launch(server.t3, start(workspace), 'linux')).toEqual({ thread: 'thread-new', resumed: true })
        const commands = server.requests.slice(-3).map((r) => r.payload.commandId)
        expect(new Set(commands).size, silence).toBe(1)
        expect(server.launched.size).toBe(1)
      }
    } finally {
      server.close()
    }
  }, 30_000)

  test('a launch T3 Code refused is asked again as a new one, and what is said of it holds nothing of the folder or the message', async () => {
    const server = await standIn(shell)
    try {
      server.will('refuse')
      const no = await t3Launch(server.t3, start('wlaunchlaunchrefuse1'), 'linux')
      expect(no).toEqual({ failure: 't3_refused', why: 'T3 Code refused the launch' })
      server.will('answer')
      expect(await t3Launch(server.t3, start('wlaunchlaunchrefuse1'), 'linux')).toMatchObject({ thread: expect.any(String) })
      expect(server.requests[1]!.payload.commandId).toBe(launchIds('wlaunchlaunchrefuse1', 1).commandId)
      expect(server.requests[1]!.payload.commandId).not.toBe(server.requests[0]!.payload.commandId)
    } finally {
      server.close()
    }
  })

  test('a folder that is no project of T3 Code’s is made one, as T3 Code’s own window adds a folder, and the thread is launched in it', async () => {
    const server = await standIn(shell)
    try {
      expect(await t3Launch(server.t3, start('wlaunchlaunchnewproj', { folder: '/work/new-place' }), 'linux')).toMatchObject({ thread: expect.any(String) })
      expect(server.requests.map((r) => r.tag)).toEqual(['projects.mutate', 'orchestration.launchThread'])
      const made = server.requests[0]!.payload
      expect(made).toMatchObject({
        type: 'project.create',
        title: 'new-place',
        workspaceRoot: '/work/new-place',
        createWorkspaceRootIfMissing: true,
        defaultModelSelection: null,
      })
      expect(server.requests[1]!.payload).toMatchObject({ projectId: made.projectId, workspaceStrategy: { type: 'root' }, modelSelection: claudeModel })
      // The same folder made a project again is the same command to T3 Code, which makes it once
      await t3Launch(server.t3, start('wlaunchlaunchnewpro2', { folder: '/work/new-place' }), 'linux')
      expect(server.requests[2]!.payload).toMatchObject({ commandId: made.commandId, projectId: made.projectId })
    } finally {
      server.close()
    }
  })

  test('where T3 Code will not make the folder a project, nothing is launched, and it is said that T3 Code would not', async () => {
    const server = await standIn(shell)
    try {
      server.will('refuse')
      expect(await t3Launch(server.t3, start('wlaunchlaunchnoproj1', { folder: '/work/site/pages' }), 'linux')).toEqual({
        failure: 't3_no_project',
        why: 'T3 Code would not make a project of the folder',
      })
      expect(server.requests.map((r) => r.tag)).toEqual(['projects.mutate'])
      // A folder that could not be made is neither made a project nor launched in
      expect(await t3Launch(server.t3, start('wlaunchlaunchnoproj2', { folder: '/work/elsewhere', folderReady: () => false }), 'linux')).toEqual({
        failure: 'folder_gone',
        why: 'the folder is not there, and could not be made',
      })
      expect(server.requests).toHaveLength(1)
    } finally {
      server.close()
    }
  })

  test('a model chosen for the start is launched in place of the one last used, with the effort chosen in T3 Code’s own option for it', async () => {
    const server = await standIn({ projects: shell.projects, threads: [] })
    try {
      // A model chosen: that one, with the effort where one was chosen, as T3 Code names its option for each app
      await t3Launch(server.t3, start('wlaunchmodelchosen01', { model: 'claude-sonnet-5', effort: 'low' }), 'linux')
      expect(server.requests.at(-1)!.payload.modelSelection).toEqual({
        instanceId: 'claudeAgent',
        model: 'claude-sonnet-5',
        options: [{ id: 'effort', value: 'low' }],
      })
      await t3Launch(server.t3, start('wlaunchmodelchosen02', { model: 'claude-sonnet-5' }), 'linux')
      expect(server.requests.at(-1)!.payload.modelSelection).toEqual({ instanceId: 'claudeAgent', model: 'claude-sonnet-5' })
      // Only an effort: the model last used, with its other options kept and its effort replaced
      await t3Launch(server.t3, start('wlaunchmodelchosen03', { effort: 'max' }), 'linux')
      expect(server.requests.at(-1)!.payload.modelSelection).toEqual({ ...claudeModel, options: [{ id: 'effort', value: 'max' }] })
      // A Codex T3 Code has no model for yet is launched where a model is chosen
      expect(await t3Launch(server.t3, start('wlaunchmodelchosen04', { harness: 'codex', model: 'gpt-6.2-sol', effort: 'high' }), 'linux')).toMatchObject({
        thread: expect.any(String),
      })
      expect(server.requests.at(-1)!.payload.modelSelection).toEqual({
        instanceId: 'codex',
        model: 'gpt-6.2-sol',
        options: [{ id: 'reasoningEffort', value: 'high' }],
      })
      // and not where only an effort is: there is still no model to give it to
      expect(await t3Launch(server.t3, start('wlaunchmodelchosen05', { harness: 'codex', effort: 'high' }), 'linux')).toMatchObject({ failure: 't3_no_model' })
    } finally {
      server.close()
    }
  })

  test('nothing is launched for an app T3 Code has no model for, or a mode it has nothing as narrow as', async () => {
    const server = await standIn({ projects: shell.projects, threads: [] })
    try {
      expect(await t3Launch(server.t3, start('wlaunchlaunchnomodel', { harness: 'codex' }), 'linux')).toMatchObject({ failure: 't3_no_model' })
      // and no project, and no folder, is made where there would be no thread to launch in it
      let asked = 0
      const folderReady = () => ++asked > 0
      expect(await t3Launch(server.t3, start('wlaunchlaunchnomode2', { harness: 'codex', folder: '/work/new-place', folderReady }), 'linux')).toMatchObject({
        failure: 't3_no_model',
      })
      expect(asked).toBe(0)
      expect(await t3Launch(server.t3, start('wlaunchlaunchnomode1', { harness: 'codex', mode: 'read-only' }), 'linux')).toMatchObject({ failure: 't3_mode' })
      expect(await t3Launch(server.t3, start('wlaunchlaunchnoapp01', { harness: 'pi' }), 'linux')).toMatchObject({ failure: 't3_refused' })
      expect(server.requests).toHaveLength(0)
    } finally {
      server.close()
    }
    // A worktree of a project's thread is launched there
    const worktree = await standIn(shell)
    try {
      expect(
        await t3Launch(
          worktree.t3,
          start('wlaunchlaunchworktre', { harness: 'codex', folder: '/home/a/.t3/worktrees/api/feature', mode: 'full-access' }),
          'linux',
        ),
      ).toMatchObject({
        thread: expect.any(String),
      })
      expect(worktree.requests[0]!.payload).toMatchObject({
        projectId: 'api',
        workspaceStrategy: { type: 'existing_worktree', worktreePath: '/home/a/.t3/worktrees/api/feature' },
        modelSelection: { instanceId: 'codex', model: 'gpt-5.6-sol' },
        runtimeMode: 'full-access',
      })
    } finally {
      worktree.close()
    }
  })

  test('a T3 Code that speaks another version of its protocol refuses It, and nothing is launched there', async () => {
    const server = await standIn(shell, '3')
    try {
      expect(await t3Launch(server.t3, start('wlaunchlaunchprotoc3'), 'linux')).toEqual({ failure: 't3_unreachable', why: 'T3 Code could not be asked' })
      expect(server.requests).toHaveLength(0)
    } finally {
      server.close()
    }
  })
})

describe.skipIf(process.platform === 'win32')('stopping a thread, as T3 Code’s own Stop does', () => {
  test('is one stop over T3 Code’s socket, named so that the same stop asked again is the same command, and says why where T3 Code refuses it', async () => {
    const server = await standIn(shell)
    try {
      expect(await t3Stop(server.t3, 'thread-7', 'codex:a-conversation:1')).toBeNull()
      expect(server.requests).toHaveLength(1)
      const [request] = server.requests
      expect(request!.tag).toBe('orchestration.dispatchCommand')
      expect(request!.payload).toMatchObject({ type: 'thread.stop', threadId: 'thread-7', reason: 'Stopped from It' })
      expect(await t3Stop(server.t3, 'thread-7', 'codex:a-conversation:1')).toBeNull()
      expect(server.requests[1]!.payload.commandId).toBe(request!.payload.commandId)
      expect(await t3Stop(server.t3, 'thread-7', 'codex:a-conversation:2')).toBeNull()
      expect(server.requests[2]!.payload.commandId).not.toBe(request!.payload.commandId)
      server.will('refuse')
      expect(await t3Stop(server.t3, 'thread-7', 'codex:a-conversation:3')).toBe('T3 Code refused the stop')
    } finally {
      server.close()
    }
  })
})
