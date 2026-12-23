import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'
import { LEASE_MS, MESSAGE, NOUN, parseJson, TAKES } from '@it/protocol'
import { type Args, text } from './args'
import { local } from './connector'
import { api, backendTakes, call, end, handed, live, Problem, sessionAsked, sessionNote, translate, written } from './lib'
import { failure } from './output'
import { claimUnclaimed } from './unclaimed'
import * as usage from './usage'

const say = (line: string): void => written(process.stderr, `${line}\n`)

// ---------- waiting for the person ----------

/** The most actions `--confirm` holds at once, which is the most that one renewing covers. */
const HELD_MOST = 50

/** A click as the backend lists it: what it carried is JSON text. */
export interface Listed {
  id: string
  artifact: string
  title: string
  name: string
  payload: string
  at: number
  attended: boolean | null
  session: { harness: string; id: string } | null
  version?: number
  stateRevision?: number
  nowVersion?: number
  nowStateRevision?: number
  /** The files it carried beside its data. */
  files?: { name: string; type: string; bytes: number }[]
  /** Which of the person's displays it was done on, where the backend says. */
  displayId?: string
  /** Its place among the actions waiting on its page, where it was read a page at a time (`delivery.waitingPage`). */
  cursor?: string
  /** The workspace whose own it is, where it was done in It and not on a page: a start, or what the person typed to the workspace. */
  workspace?: string
  /** The call it answers, in the agent's own sentence, where the small page of a call sent it (`it attention`). */
  call?: { sentence: string }
  /** Typed while a call of the agent's was open, which what is typed leaves open: its sentence, and the page's id where it is a page's. */
  callOpen?: { sentence: string; id?: string }
  /** Done after the person put a call of the agent's away unanswered, in its sentence. */
  callPutAway?: { sentence: string }
}
/** A click as this program prints it for an agent. */
export const printed = (c: Listed) => ({
  id: c.id,
  page: c.artifact,
  title: c.title,
  action: c.name,
  data: parseJson(c.payload) ?? null,
  at: c.at,
  // Said only when the site saw no sign that anyone had just used the page, which an agent should know
  ...(c.attended === false ? { sentByThePageItself: true } : {}),
  // What the person typed in the box above the page is told as that, with where to answer it: an
  // agent that only ever reads this, and not the words an add-on is given, would otherwise take
  // it for one more thing the page sent, and answer it in a chat the person is not looking at
  // Typed to the workspace this conversation is, where no page is named: answered on the agent's page or in the workspace
  ...(c.workspace ? { workspace: c.workspace } : {}),
  // Sent by the small page of a call the agent made with `it attention`, which it answered and closed: which call, and where to go on
  ...(c.call
    ? {
        answersYourCall: true,
        call: c.call.sentence,
        answer: c.workspace
          ? `The small ${NOUN.one} of your call sent this, and the call is closed. They are looking at It, not at the chat: go on as it says, and say what you do there, on your ${NOUN.one} or with \`it say "…"\`.`
          : `The small ${NOUN.one} of your call for this ${NOUN.one} sent this, and the call is closed. They are looking at It, not at the chat: go on as it says, and answer on the ${NOUN.one}.`,
      }
    : {}),
  ...(c.name === MESSAGE && c.workspace
    ? {
        typedByTheUser: true,
        answer: `They typed this to you in It, in your workspace, and are looking at It, not at the chat: answer there, by changing your ${NOUN.one} or with \`it say "…"\`.`,
      }
    : c.name === MESSAGE
      ? {
          typedByTheUser: true,
          answer: `They typed this in the box above the ${NOUN.one} and are looking at that ${NOUN.one}, not at the chat: answer there, by changing the ${NOUN.one} or with \`it say ${c.artifact} "…"\`.`,
        }
      : {}),
  // A call of the agent's that the person put away unanswered before this, and one still open as they typed it, with how to take it back
  ...(c.callPutAway ? { yourCallWasPutAway: c.callPutAway.sentence } : {}),
  ...(c.callOpen ? { yourCallIsOpen: c.callOpen.sentence, takeItBackWith: `it attention --off${c.callOpen.id ? ` --id ${c.callOpen.id}` : ''}` } : {}),
  // Which version of the page, and which revision of its state, the person was looking at
  ...(c.version === undefined ? {} : { version: c.version }),
  ...(c.stateRevision === undefined ? {} : { stateRevision: c.stateRevision }),
  // Said only when what they acted on has been replaced since, which an agent must know before it acts on it
  ...(c.nowVersion === undefined ? {} : { pageIsNowAtVersion: c.nowVersion }),
  ...(c.nowStateRevision === undefined ? {} : { stateIsNowAtRevision: c.nowStateRevision }),
  // The files it carried beside its data, by the numbers its data names them by, and how to write one to a file
  ...(c.files?.length
    ? {
        files: c.files.map((f, i) => ({ number: i + 1, ...f })),
        saveWith: `it save ${c.id} <file>${c.files.length > 1 ? ' --number <n>' : ''}`,
      }
    : {}),
  // Which display it was done on, by the id the backend knows it by, where it says
  ...(c.displayId ? { sourceDisplayId: c.displayId } : {}),
  // Where it stands among what waits on its page: `it actions --id <page> --after <cursor>` lists what came after it
  ...(c.cursor ? { cursor: c.cursor } : {}),
})
/** Writes a line and resolves once it has really left this process. */
const emit = async (value: unknown) => {
  if (!(await handed(process.stdout, `${JSON.stringify(value)}\n`))) throw new Problem('The action could not be written to the output.', 'output_failed')
}

/**
 * Blocks until the person acts, then prints what they did. While this runs, the connector on
 * this machine leaves matching clicks alone: an agent that is waiting gets the click here.
 */
export async function wait(a: Args, counted: (code?: string) => void, also?: (c: Listed) => Promise<Record<string, unknown>>) {
  /** An action as it is printed, with whatever the command that waits says of it beside: the tour says where it kept the action's picture. */
  const told = async (c: Listed) => ({ ...printed(c), ...(also ? await also(c).catch(() => ({})) : {}) })
  const slug = text(a, 'id')
  const follow = a.flags.follow === true
  /** Whoever reads this says of each action what became of it, on a line of standard input. Until then it is held, and not handed over. */
  const confirm = a.flags.confirm === true
  if (confirm && !follow) throw new Problem('--confirm goes with --follow.', 'invalid', 'it wait [--id <id>] --follow --confirm')
  const seconds = text(a, 'timeout') === undefined ? 0 : Number(text(a, 'timeout'))
  if (!Number.isFinite(seconds) || seconds < 0) throw new Problem('--timeout is a number of seconds.', 'invalid')
  if (slug) await call('query', api.artifacts.get, { slug })
  // Without a page named, an agent waits for clicks on its own pages. Every click that is
  // waiting would include other conversations' clicks, which are theirs to hear.
  const asked = sessionAsked()
  const me = asked?.session
  // A page this conversation made before OpenCode had loaded It's add-on named no conversation,
  // and is this conversation's from the first time it waits on it by its id
  await claimUnclaimed(slug, me)
  if (!slug && !me) throw new Problem('Say which page to wait on.', 'invalid', 'it wait --id <id>')
  // Whose pages are waited on was a choice among the apps that had marked this command. It is said apart from what is printed, which is the person's actions only.
  const unsure = slug ? undefined : sessionNote(asked, 'This waits for actions on the pages of', 'name the page with --id.')
  if (unsure) say(JSON.stringify({ note: unsure }))
  // It is asked once before anything is waited for, as a wait on a named page asks for its page:
  // where It cannot be reached at all, that is said now, and not taken for a wait in which nothing happened
  /**
   * Asks It what is waiting for this, as it stands now. Throws where It cannot be asked. With no
   * page named that is asked of each id the conversation is known by, the ones it had before it
   * was cleared among them once the connector has said them: a page made under an earlier id is
   * still recorded under it, and what is done on it waits there.
   */
  const waitingNow = async (ids = [me!]): Promise<Listed[]> => {
    if (slug) return call<Listed[]>('query', api.delivery.waiting, { slug })
    const each = await Promise.all(ids.map((session) => call<Listed[]>('query', api.delivery.waitingFor, { session })))
    return [...new Map(each.flat().map((c) => [c.id, c])).values()].sort((x, y) => x.at - y.at)
  }
  if (!slug) await waitingNow()
  const who = crypto.randomUUID()
  /**
   * The receipt of the taking each click that was printed is held by, where it is held by one:
   * a receipt this made for a taking of its own, or the one the connector holds a click by and
   * gave with it. It is told that the click was handed over by that receipt, so that the word
   * of it, should it come late, is not taken for a word about a later taking of the same click.
   * An It from before receipts is given none, and told by the click's id alone, as before.
   */
  const takings = new Map<string, string>()
  // Asked at It's door, and not waited for long: a wait is to be listening at once, and where the
  // door is slow to say, what is taken is taken with no receipt, which It takes as it always did
  let waited = () => {}
  const slow = new Promise<undefined>((resolve) => {
    const timer = setTimeout(resolve, 3000)
    waited = () => clearTimeout(timer)
  })
  const withReceipts = (await Promise.race([backendTakes(TAKES.receipts).catch(() => undefined), slow])) === true
  waited()
  const byReceipt = (id: string) => (takings.has(id) ? { receipt: takings.get(id)! } : {})
  /** What the connector handed back, with the receipt each came with noted and taken off it: a receipt is no part of what is printed. */
  const noted = (clicks: (Listed & { receipt?: unknown })[] | undefined): Listed[] =>
    (clicks ?? []).map(({ receipt, ...click }) => {
      if (typeof receipt === 'string') takings.set(click.id, receipt)
      return click
    })
  // The connector is told what this waits for: one page, or, with none named, this
  // conversation's clicks only. Everyone else's go on being delivered as usual.
  /**
   * What the connector handed back and this has printed. The connector keeps its copy of such
   * a click until it is told so, and gives it again to a wait that has not said it: an answer
   * of its that never arrived would otherwise be the last of that click.
   */
  const taken = new Set<string>()
  // Only the latest 500 receipts are sent with an asking. Keep no more in a wait that may follow
  // for days; an older click offered again is remembered anew, without being printed twice.
  const take = (id: string) => {
    taken.add(id)
    if (taken.size > 500) taken.delete(taken.values().next().value!)
  }
  const got = () => (taken.size ? { got: [...taken] } : {})
  const announce = () =>
    local<{ sessions?: { harness: string; id: string }[]; clicks?: Listed[] }>('/waiting', {
      method: 'POST',
      // Said with it: that this tells It of a hand-over by the receipt the connector holds the click by
      body: { id: who, slug: slug ?? null, ...(slug ? {} : { session: me }), receipts: true, ...got() },
    })
  // The connector knows the ids this conversation had before it was last cleared: pages made
  // then are still recorded under them
  const first = await announce()
  const known = first?.sessions
  const sessions = !slug && me ? (known?.length ? known : [me]) : []
  const mine = (c: Listed) => slug !== undefined || sessions.some((s) => c.session?.harness === s.harness && c.session?.id === s.id)
  // An add-on in this conversation may already have been given a click it can only hand over
  // with the result of a command, and the command now running is this one. The connector
  // passes such a click on here, already held for this machine, and it is printed like any other.
  let handedBack: Listed[] = noted(first?.clicks)
  /** The asking of the connector that is on its way now, if one is. What it brings is waited for before the wait says its last word. */
  let announcing: Promise<void> | null = null
  /** The wait is choosing its last word: the connector is asked for nothing more, which it would hand over once and this could then not print. */
  let deciding = false
  let renewing: ReturnType<typeof setInterval> | undefined
  const beat = setInterval(() => {
    if (deciding || announcing) return
    announcing = announce()
      .then((r) => {
        if (r?.clicks?.length) {
          handedBack = [...handedBack, ...noted(r.clicks)]
          void onHandedBack()
        }
      })
      .catch(() => {})
      .finally(() => {
        announcing = null
      })
  }, 2000)
  const client = live()
  /** Printed already. Never printed twice, whatever happens to the report of it. */
  const printedIds = new Set<string>()
  /** Printed, and It has not yet been told so. Told again until it has. */
  const unreported = new Set<string>()
  /** With --confirm, what was printed and nothing has been said of yet. It is kept hold of, and given back where this ends first. */
  const holding = new Set<string>()
  /** Of what is to be reported, the ones that whoever read them could not hand on. */
  const refused = new Set<string>()
  /** What was printed is handed over by that, or, with --confirm, only once that is said. */
  const printedNow = (id: string) => void (confirm ? holding : unreported).add(id)
  /** Given back, or no longer this one's: it is printed again where it is offered again. */
  const letGo = (id: string) => {
    holding.delete(id)
    printedIds.delete(id)
    takings.delete(id)
    made.delete(id)
  }
  /**
   * For usage reporting: when each click this printed was made, for which harness, and whether
   * it was already waiting when this began. That last is known from what the backend first
   * offered, and not by comparing this machine's clock with the backend's.
   */
  const made = new Map<string, { at: number; harness: string | undefined; wasWaiting: boolean }>()
  /** Whether the first list of what is waiting has been looked at. What is in it was made before this began. */
  let looked = false
  let busy = false
  let ending = false
  /** The wait has said its last word (that its time ran out): nothing is printed after it. */
  let over = false
  const finish = async (code: number) => {
    if (ending) return
    ending = true
    clearInterval(beat)
    // Whatever the connector has handed over, or is handing over this moment, is printed
    // before this ends, however it ends: the connector gives a click to a waiter once, and a
    // wait that ended without printing it would have lost it. Only not after the wait has
    // said that its time ran out, which is its last word.
    deciding = true
    await announcing
    // What is being printed this moment is printed whole, and It told of it, before anything
    // more is done: a signal or an error that came in the middle of three clicks ended the
    // wait after the first, with the other two taken from the connector and never said
    while (busy) await new Promise((resolve) => setTimeout(resolve, 20))
    if (!over)
      await printHandedBack().catch(() => {
        code = 1
      })
    if (confirm) {
      clearInterval(renewing)
      // Its last words are passed on, and what nothing was said of waits again from now, and not from when its hold runs out
      await report()
      await Promise.all([...holding].map((id) => call('mutation', api.delivery.release, { id, ...byReceipt(id) }).catch(() => {})))
    }
    await local('/waiting', { method: 'POST', body: { id: who, done: true, ...got() } })
    await client.close().catch(() => {})
    // A wait that was given something has its answer, whatever went wrong beside it
    const last = code === 1 && printedIds.size > 0 && !follow ? 0 : code
    // Counted here, where a wait ends: it never comes back to where the other commands are
    // counted. One that was ended by a signal, as a wait that follows is, ended as it was meant to
    counted(last === 0 || last === 130 ? undefined : 'error')
    await end(last)
  }
  const reportEach = async () => {
    for (const id of unreported) {
      const ok = await call<{ already: boolean } | null>('mutation', api.delivery.handedOff, { id, route: 'waiter', ...byReceipt(id) }).then(
        async (done) => {
          if (refused.delete(id)) await call('mutation', api.delivery.settle, { id, outcome: 'failed' }).catch(() => {})
          const c = made.get(id)
          // Counted or not, it is finished with: a wait that goes on for days keeps nothing of it
          made.delete(id)
          // A click made while the agent was already waiting was heard at once. One made before
          // had been waiting for the agent to come and ask.
          if (c && done && !done.already)
            usage.record('answer.delivered', {
              path: c.wasWaiting ? 'waited' : 'heard',
              after: usage.timeBand(Date.now() - c.at),
              agent: usage.agentOf(c.harness),
            })
          return true
        },
        (err) => /conflict|not_found/.test(String((err as Problem).code)),
      )
      if (ok) {
        unreported.delete(id)
        takings.delete(id)
      }
    }
  }
  /** One telling after another, so that two words that come together do not each tell of both. */
  let reporting: Promise<void> = Promise.resolve()
  const report = () => (reporting = reporting.then(reportEach, reportEach))
  /** Prints what the connector handed back and has not been printed yet, and tells It of it. */
  const printHandedBack = async () => {
    for (const c of handedBack.splice(0)) {
      // What the connector gave again is what this already had, and is said to it as printed.
      // Anything else only once it is: the connector lets go of its copy at that word
      if (printedIds.has(c.id)) {
        take(c.id)
        continue
      }
      await emit(await told(c))
      take(c.id)
      printedIds.add(c.id)
      if (printedIds.size > 5000) printedIds.delete(printedIds.values().next().value!)
      printedNow(c.id)
      made.set(c.id, { at: c.at, harness: c.session?.harness, wasWaiting: false })
    }
    await report()
  }
  const onHandedBack = async () => {
    if (busy || ending || over || !handedBack.length) return
    busy = true
    try {
      await printHandedBack()
    } catch (err) {
      say(`wait: ${(err as Error).message}`)
      void finish(1)
    } finally {
      busy = false
    }
    // Ended only once this is no longer in the middle of anything: the ending waits for that
    if (printedIds.size > 0 && !follow) await finish(0)
  }
  const onClicks = async (clicks: Listed[]): Promise<'printed' | 'nothing' | 'failed'> => {
    if (busy || ending || over) return 'nothing'
    busy = true
    let came: 'printed' | 'nothing' | 'failed' = 'nothing'
    try {
      await report()
      // As many are held at once as are renewed at once: the rest go on waiting until some of these are done with
      const fresh = clicks.filter((c) => !printedIds.has(c.id) && mine(c)).slice(0, confirm ? Math.max(0, HELD_MOST - holding.size) : undefined)
      if (fresh.length) {
        const got = new Set<string>()
        // Each taking under a receipt of its own, made before It is asked
        const takeThem = async (ids: string[], of?: { harness: string; id: string }) => {
          const receipt = withReceipts ? randomBytes(18).toString('base64url') : undefined
          for (const id of await call<string[]>('mutation', api.delivery.claim, { ids, ...(of ? { for: of } : {}), ...(receipt ? { receipt } : {}) })) {
            got.add(id)
            if (receipt) takings.set(id, receipt)
          }
        }
        if (slug) await takeThem(fresh.map((c) => c.id))
        // Waiting for its own conversation's clicks, each is claimed for the conversation it
        // was offered for: a page that has changed hands meanwhile keeps its click for its new owner
        else for (const c of fresh) await takeThem([c.id], c.session!)
        for (const c of fresh.filter((x) => got.has(x.id))) {
          // The wait ended while this was being asked for: it is given back, and not printed after the last word
          if (ending || over) {
            await call('mutation', api.delivery.release, { id: c.id, ...byReceipt(c.id) }).catch(() => {})
            takings.delete(c.id)
            continue
          }
          // Out of this process first, and only then reported as handed over
          await emit(await told(c))
          came = 'printed'
          printedIds.add(c.id)
          if (printedIds.size > 5000) printedIds.delete(printedIds.values().next().value!)
          printedNow(c.id)
          made.set(c.id, { at: c.at, harness: c.session?.harness, wasWaiting: !looked })
        }
        await report()
      }
      looked = true
    } catch (err) {
      say(`wait: ${(err as Error).message}`)
      if (came !== 'printed') came = 'failed'
      if (err instanceof Problem && err.code === 'output_failed') void finish(1)
    } finally {
      busy = false
    }
    // Having printed something, this ends even if It could not be told: the lease runs out
    // and the click is offered again, which an agent can tell by its id. Ended only now that
    // this is no longer in the middle of anything, which the ending waits for.
    if (printedIds.size > 0 && !follow) await finish(0)
    return came
  }
  if (confirm) {
    // A line of standard input for each action: that it was taken, or could not be. Its end is the end of whoever reads this
    const words = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY })
    words.on('line', (line) => {
      let said: { id?: unknown; outcome?: unknown }
      try {
        said = JSON.parse(line) as typeof said
      } catch {
        return
      }
      if (typeof said?.id !== 'string' || (said.outcome !== 'taken' && said.outcome !== 'failed') || !holding.delete(said.id)) return
      if (said.outcome === 'failed') refused.add(said.id)
      unreported.add(said.id)
      // Told again, a second from now, where It cannot be told this moment
      void report()
    })
    words.on('close', () => void finish(130))
    renewing = setInterval(() => {
      const ids = [...holding]
      if (!ids.length || ending) return
      const named = ids.flatMap((id) => (takings.has(id) ? [{ id, receipt: takings.get(id)! }] : []))
      void call<string[]>('mutation', api.delivery.renew, { ids, ...(named.length ? { receipts: named } : {}) })
        .then(async (held) => {
          for (const id of ids)
            if (!held.includes(id) && holding.has(id)) {
              letGo(id)
              await emit({ lost: id })
            }
        })
        .catch(() => {})
    }, LEASE_MS / 3)
  }
  // Read by the page, or by the conversation: never everything that is waiting, where other
  // conversations' clicks could stand in front of this one's
  const watched = new Map<string, Listed[]>()
  let latest: Listed[] = []
  const watch = (name: string, fn: unknown, args: Record<string, unknown>) =>
    client.onUpdate(
      fn as never,
      args as never,
      (clicks: Listed[]) => {
        watched.set(name, clicks)
        latest = [...watched.values()].flat().sort((x, y) => x.at - y.at)
        void onClicks(latest)
      },
      (err) => {
        // A refusal during the live wait follows the same policy as one before it began.
        void translate(err).catch((p: Problem) => {
          failure(p, a)
          void finish(1)
        })
      },
    )
  if (slug) watch('page', api.delivery.waiting, { slug })
  else for (const s of sessions) watch(`${s.harness}:${s.id}`, api.delivery.waitingFor, { session: s })
  // A click that arrived while another was being handled is picked up here
  const again = setInterval(() => void onHandedBack().then(() => onClicks(latest)), 1000)
  void onHandedBack()
  if (seconds > 0) {
    const timeUp = async (): Promise<void> => {
      const printedOne = () => printedIds.size > 0 && !follow
      // Something was printed, and this is ending with it: that was no wait in which nothing happened
      if (ending || printedOne()) return
      // Something is being printed or reported this moment: looked at again when that is done
      if (busy) return void setTimeout(() => void timeUp(), 250)
      const failed = async (p: Problem, what: string) => {
        // What the connector handed over meanwhile is the answer, where there is any: a wait
        // is said to have failed only where it got nothing
        deciding = true
        await announcing
        while (busy) await new Promise((resolve) => setTimeout(resolve, 50))
        await onHandedBack()
        if (ending || printedOne()) return
        failure(new Problem(`${what}: ${p.message}`, p.code, p.hint), a)
        clearInterval(again)
        void finish(1)
      }
      // "Nothing happened" is said only on It's own word, asked now: a wait that could not
      // reach It all the while has heard nothing, which is not the same. Nothing else is taken
      // or printed while that is asked, so that the last word and an action do not cross.
      busy = true
      let there: Listed[]
      try {
        there = (await waitingNow(sessions)).filter((c) => !printedIds.has(c.id) && mine(c))
      } catch (err) {
        busy = false
        if (ending || printedOne()) return
        return failed(
          err instanceof Problem ? err : new Problem(String((err as Error)?.message ?? err)),
          'The wait ran out of time, and It could not be asked then whether anything was waiting',
        )
      }
      busy = false
      // Something is waiting after all, and has only not been taken yet: it is taken now
      if (there.length) {
        const came = await onClicks(there)
        if (ending || printedOne()) return
        if (came === 'failed')
          return failed(
            new Problem('It could not be reached to take it.', 'offline'),
            'The wait ran out of time with something waiting that could not be taken',
          )
      }
      // What the connector handed back meanwhile, or is handing back this moment, is printed
      // like anything else: the connector gives a click to a waiter once, and a wait that then
      // said nothing had happened would have lost it. Nothing more is asked of it from here.
      deciding = true
      await announcing
      while (busy) await new Promise((resolve) => setTimeout(resolve, 50))
      await onHandedBack()
      if (ending || printedOne()) return
      // The last word, and nothing after it
      over = true
      clearInterval(again)
      try {
        await emit({ timedOut: true })
        void finish(0)
      } catch {
        void finish(1)
      }
    }
    // A timer of the runtime counts no further than some twenty-four days, and one given more
    // rings at once: a wait told to go on for a month would say in its first moment that nothing
    // had happened. So the time is waited out a day at most at a time, until it is up
    const until = performance.now() + seconds * 1000
    const later = (): void => {
      const left = until - performance.now()
      if (left <= 0) return void timeUp()
      setTimeout(later, Math.min(left, 86_400_000))
    }
    later()
  }
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => void finish(130))
  await new Promise(() => {})
}
