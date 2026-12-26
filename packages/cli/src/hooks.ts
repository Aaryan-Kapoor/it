// `it hook <harness>`: what a harness's own hook mechanism runs. It is one fixed command whose
// text never changes between releases, because a harness asks the person to approve a hook
// again whenever its definition changes. All the logic is here.
//
// A hook must never break the agent's turn: if the connector is not running, or anything goes
// wrong, this prints nothing and exits 0.
//
// It is run after every tool an agent uses, and the agent waits for it, so nothing is loaded here
// that not every hook needs, and what only some need is loaded there: `entry.test.ts` holds it to that.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { ADDON_API } from './addon-runtime'
import type { asking } from './asking'
import { BUILDS } from './carried.generated'
import type { Delivered } from './connector'
import { hookSeenFile } from './home'
import { profileOf } from './profiles'

/** How a hook is told of what happened, asks the connector, and says what it has to say: as the rest of the program does (`main.ts`), or in a quicker way of its own (`hook-quick.ts`). */
export interface Way {
  /** What the agent app gave on standard input: nothing where that is a terminal. */
  told: () => Promise<string>
  local: ReturnType<typeof asking>
  /** Prints, and says whether it was printed, once it has left the process. */
  handed: (text: string) => Promise<boolean>
}

async function stdin(told: Way['told']): Promise<Record<string, any>> {
  const text = await told()
  try {
    return JSON.parse(text || '{}')
  } catch {
    return {}
  }
}

/** Codex: SessionStart, UserPromptSubmit, PostToolUse and Stop all run this. */
async function codex({ told, local, handed }: Way): Promise<void> {
  const ev = await stdin(told)
  const session = String(ev.session_id ?? process.env.CODEX_THREAD_ID ?? '')
  const event = String(ev.hook_event_name ?? '')
  if (!session || !['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Stop'].includes(event)) return
  // Codex only runs a hook the person has approved, so being run by Codex is the proof of
  // approval. Being run by hand, with nothing on standard input, proves nothing.
  // Where Codex runs a hook, It's folder may not be writable. Noting the approval is then
  // skipped, and the hook still does what it is for.
  try {
    const seen = hookSeenFile('codex')
    if (!existsSync(seen)) {
      mkdirSync(path.dirname(seen), { recursive: true })
      writeFileSync(seen, '')
    }
  } catch {}
  // The folder the conversation is held in is said with everything the connector is told.
  // Codex runs the agent's own commands where It's folder cannot be written, so the `it` that
  // publishes a page there cannot note it, and a conversation whose folder is not known is
  // never reopened.
  const from = {
    harness: 'codex',
    session,
    profile: profileOf('codex'),
    instance: `codex-${session}`,
    addon: { api: ADDON_API, version: BUILDS.codex!, delivery: true, idle: true },
    ...(typeof ev.cwd === 'string' && path.isAbsolute(ev.cwd) ? { folder: ev.cwd } : {}),
  }
  if (event === 'SessionStart') {
    // Said to Codex as a conversation starts, beside what it is given then: when a page is the
    // answer. Written out before the connector is told, so that a connector that is slow or
    // not there takes nothing from it
    const { WHEN } = await import('@it/protocol')
    const said = handed(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: WHEN } }))
    await local('/session', { method: 'POST', body: from })
    await said
    return
  }
  /**
   * What the marks that were put into this conversation stand for, where the connector holds
   * any, and how to say afterwards that the agent has it. The connector keeps it until told
   * so: said first, then confirmed, as a click is, so that a hook that dies in between leaves
   * nothing lost.
   */
  const marked = async (own = false): Promise<{ texts: string[]; taken: () => Promise<unknown> }> => {
    const got = await local<{ texts?: string[]; marks?: string[] }>('/marked', { method: 'POST', body: { ...from, ...(own ? { own: true } : {}) } })
    const marks = got?.marks ?? []
    return { texts: got?.texts ?? [], taken: async () => (marks.length ? local('/marked', { method: 'POST', body: { ...from, taken: marks } }) : null) }
  }
  if (event === 'UserPromptSubmit') {
    // A turn begins here, and only here: every other hook that says the conversation is busy runs in a turn that has begun
    await local('/session', { method: 'POST', body: { ...from, busy: true, begins: true } })
    // A turn that It started with its mark alone: the agent is handed what the mark stands
    // for here, beside the message and out of the person's sight. Not for a message of the
    // person's own, where Codex says what the message is: the mark's own turn is still to come,
    // and only what has waited past its time goes with a message of theirs.
    const { behindMark, MARK } = await import('@it/protocol')
    const behind = await marked(typeof ev.prompt === 'string' && !ev.prompt.includes(MARK))
    if (!behind.texts.length) return
    // Said, and only once it is out of this process is the connector told that the agent has
    // it: one that dies with part of it still to be written has handed over nothing, and what
    // the mark stood for is then still kept for the next hook
    const said = JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: behindMark(behind.texts) } })
    if (await handed(said)) await behind.taken()
    return
  }
  // Asked with receipts: each click comes with the receipt of the taking the connector holds it by, and is said to be handed over by that receipt
  const got = await local<{ clicks: (Delivered & { receipt?: string })[] }>(`/clicks?harness=codex&session=${encodeURIComponent(session)}&receipts=1`, {
    method: 'POST',
    body: { ...from, busy: true },
  })
  // A mark that was put into a turn that is running starts no turn of its own, so no hook ran
  // for it as one began: what it stands for is handed over here, at the next moment one runs
  const behind = await marked()
  if (!got?.clicks.length && !behind.texts.length) {
    if (event === 'Stop') await local('/session', { method: 'POST', body: { ...from, busy: false } })
    return
  }
  const { behindMark } = await import('@it/protocol')
  const clicks = got?.clicks ?? []
  // It arrives in the middle of what the agent is doing, and may well read like the very thing
  // it is doing (a second press of the same button). Said to be another, it is answered as another.
  const several = clicks.length > 1
  const arrived = clicks.length
    ? `[It] ${several ? 'These arrived' : 'This arrived'} while you were working. ${several ? 'Each is a separate action with an id of its own' : 'It is a separate action with an id of its own'}, to be answered as well as what you were already doing, and not instead of it:\n${clicks.map((c) => c.text).join('\n')}`
    : ''
  const text = [behind.texts.length ? behindMark(behind.texts) : '', arrived].filter(Boolean).join('\n\n')
  // Said first, and confirmed once it has left this process: if the process dies before then,
  // the click is offered again, and its id in the text lets the agent see that it is the same one
  const out = await handed(
    JSON.stringify(
      event === 'PostToolUse' ? { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text } } : { decision: 'block', reason: text },
    ),
  )
  if (!out) return
  await behind.taken()
  if (clicks.length)
    await local('/ack', { method: 'POST', body: { ids: clicks.map((c) => c.id), receipts: clicks.map((c) => c.receipt ?? null), woke: false } })
}

export async function hook(harness: string, way: Way): Promise<void> {
  try {
    if (harness === 'codex') await codex(way)
  } catch {}
}
