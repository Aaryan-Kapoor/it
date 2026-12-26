// A stand-in for the model that Codex asks, on this machine, answering by a script. It speaks
// what Codex speaks to a model provider that is set as `wire_api = "responses"`: Codex posts its
// whole conversation to `/v1/responses` and reads the answer as a stream of server-sent events.
// No real model is asked, and nothing leaves the machine.
//
// Each request is kept, by the conversation Codex names in it and the newest thing a person said
// in it, so that a check can see which conversation asked what, and in what order. The script
// is given each request as it comes and says what to answer: a command for Codex to run with the
// shell tool it offers, inside its sandbox or asked outside it, or words, which end the turn.
import http from 'node:http'

/** The text of a message as Codex sends it, its parts joined. */
export const textOf = (item) => (typeof item?.content === 'string' ? item.content : (item?.content ?? []).map((part) => part.text ?? '').join(''))

/** The word Codex gives for what started a turn, from the turn's metadata, or null. */
function triggerOf(metadata) {
  try {
    return JSON.parse(metadata?.['x-codex-turn-metadata'] ?? 'null')?.turn_trigger ?? null
  } catch {
    return null
  }
}

/**
 * What a request from Codex is, for a script to go by: the conversation it is in, the newest
 * message from the person and where it stands in the input, the item the input ends with, and
 * the shell tool Codex offered.
 */
export function readRequest(body) {
  const input = Array.isArray(body.input) ? body.input : []
  let at = -1
  for (let i = input.length - 1; i >= 0; i--) {
    if (input[i]?.type === 'message' && input[i]?.role === 'user') {
      at = i
      break
    }
  }
  const last = input.at(-1)
  const tools = (body.tools ?? []).map((t) => t.name).filter(Boolean)
  const instructions = typeof body.instructions === 'string' ? body.instructions : ''
  return {
    // Whether this is Codex's automatic reviewer asking whether a command may run, in place of
    // the person: it is told to answer with strict JSON, by its instructions and by the shape it
    // asks the answer in, and asks in a conversation of its own
    review: /final message must be strict JSON/.test(instructions) || body.text?.format?.type === 'json_schema',
    thread: body.client_metadata?.thread_id ?? null,
    // What started the turn, as Codex says in the metadata it sends with each request: `exec` for
    // a `codex exec` run, which is how It reopens a conversation, and another word for a turn
    // started in its terminal or from its queue. Null where Codex says nothing of it.
    trigger: triggerOf(body.client_metadata),
    newest: at >= 0 ? textOf(input[at]) : '',
    // What came after the person's newest message: what a hook added, the calls Codex made and
    // what they gave back
    since: input.slice(at + 1),
    // How many of the calls made since have given back what they printed
    outputs: input.slice(at + 1).filter((item) => item?.type === 'function_call_output').length,
    last: last?.type === 'message' ? `message:${last.role}` : (last?.type ?? null),
    tools,
    model: body.model,
  }
}

/**
 * The arguments of a call to the shell tool Codex offered, for one command line. Codex has
 * offered it under three names over its versions, each with its own way of being given the
 * command. With `escalate`, the reason given, the command is asked to run outside Codex's
 * sandbox, which Codex runs only once the person, or its reviewer in their place, approves.
 */
export function shellCall(tools, command, escalate) {
  const outside = escalate ? { sandbox_permissions: 'require_escalated', justification: escalate } : {}
  if (tools.includes('exec_command')) return { name: 'exec_command', arguments: { cmd: command, ...outside } }
  if (tools.includes('shell_command')) return { name: 'shell_command', arguments: { command, ...outside } }
  if (tools.includes('shell') && !escalate) return { name: 'shell', arguments: { command: ['bash', '-lc', command] } }
  return null
}

/**
 * The number Codex gave a command that was still running when Codex handed it back, which it does
 * after ten seconds: read from what the newest call gave back. Null where no command is running.
 */
export function stillRunning(asked) {
  const back = asked.since.findLast((item) => item?.type === 'function_call_output')
  const n = /Process running with session ID (\d+)/.exec(typeof back?.output === 'string' ? back.output : JSON.stringify(back?.output ?? ''))
  return n ? Number(n[1]) : null
}

/**
 * Starts the stand-in on 127.0.0.1 at `port`. `script(request)` is given each request read by
 * `readRequest`, and answers `{ run: '<command line>' }`, with `escalate: '<why>'` to ask for
 * it outside the sandbox, `{ wait: <number> }` to go on waiting for a command that is still
 * running (`stillRunning`), or `{ say: '<words>' }`. Resolves with
 * every request kept (`seen`), a way to wait for one (`until`), and `close`.
 */
export function standInModel({ port, script }) {
  const seen = []
  const others = []
  let n = 0
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => (raw += d))
    req.on('end', () => {
      if (req.method !== 'POST' || !req.url.endsWith('/responses')) {
        others.push(`${req.method} ${req.url}`)
        res.writeHead(404, { 'content-type': 'application/json' })
        return res.end('{"error":{"message":"not here"}}')
      }
      let body
      try {
        body = JSON.parse(raw)
      } catch {
        res.writeHead(400)
        return res.end()
      }
      n += 1
      const asked = { n, at: Date.now(), ...readRequest(body) }
      let answer
      try {
        answer = script(asked) ?? { say: 'OK' }
      } catch (err) {
        answer = { say: `The stand-in's script failed: ${err.message}` }
      }
      const call =
        answer.wait !== undefined
          ? { name: 'write_stdin', arguments: { session_id: answer.wait, chars: '', yield_time_ms: 10_000 } }
          : answer.run === undefined
            ? null
            : shellCall(asked.tools, answer.run, answer.escalate)
      asked.answered = call
        ? { ...(answer.wait === undefined ? { run: answer.run } : { wait: answer.wait }), tool: call.name, ...(answer.escalate ? { escalate: true } : {}) }
        : { say: answer.run === undefined ? answer.say : 'no shell tool was offered' }
      seen.push(asked)
      const id = `resp_${n}`
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      send('response.created', { response: { id } })
      const item = call
        ? { type: 'function_call', id: `fc_${n}`, call_id: `call_${n}`, name: call.name, arguments: JSON.stringify(call.arguments) }
        : { type: 'message', id: `msg_${n}`, role: 'assistant', content: [{ type: 'output_text', text: asked.answered.say }] }
      send('response.output_item.added', { output_index: 0, item })
      send('response.output_item.done', { output_index: 0, item })
      send('response.completed', {
        response: { id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: null, output_tokens_details: null } },
      })
      res.end()
    })
  })
  const until = async (test, ms) => {
    const end = Date.now() + ms
    for (;;) {
      const found = seen.find(test)
      if (found || Date.now() > end) return found
      await new Promise((r) => setTimeout(r, 200))
    }
  }
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () =>
      resolve({
        url: `http://127.0.0.1:${port}/v1`,
        seen,
        others,
        until,
        close: () =>
          new Promise((r) => {
            server.close(() => r())
            server.closeAllConnections()
          }),
      }),
    )
  })
}
