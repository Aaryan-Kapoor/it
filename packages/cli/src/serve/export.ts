import { randomBytes } from 'node:crypto'
import { parseJson } from '@it/protocol'
import { direct } from '../lib'

interface Session {
  token: string
  session: string
  user: string
  role: string
}
interface Start {
  owner: string
  exportedAt: number
  displays: unknown[]
  pages: string[]
  /** The workspaces, by their ids, from an It that keeps them: each is read with its messages after the pages. */
  workspaces?: string[]
}
/** One answer of the backend's that holds a list: a batch of it under a name of its own, and where the next begins, or null after the last. */
type Batch = Record<string, unknown> & { next: string | null }
/**
 * How many pages, or workspaces, are asked for at once. Each takes a few thousandths of a second
 * to read and as long again to ask for, so that hundreds of them asked for one after another
 * were most of the wait. No more than these are held, however long the download takes: each as
 * the backend gives it, with the first hundred things done on it or said in it.
 */
const TOGETHER = 8
/** What `read` gives for each of them, in their order, with as many read at once as `TOGETHER` says. The next is begun as one is taken, and none before the first is asked for. */
async function* ahead<T, R>(all: readonly T[], read: (one: T) => Promise<R>): AsyncGenerator<R> {
  const under: Promise<R>[] = []
  for (let at = 0; ; ) {
    while (under.length < TOGETHER && at < all.length) {
      const one = read(all[at++]!)
      // One that fails says so when its turn comes, and until then it is no failure that nobody has seen
      one.catch(() => {})
      under.push(one)
    }
    const next = under.shift()
    if (!next) return
    yield await next
  }
}
const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' }
const reply = (status: number, error: string) => Response.json({ error }, { status, headers: HEADERS })
class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

/** The backend has no such record, by its own word for it. */
class NotThere extends Refused {}

/** Downloads are read a few pages ahead of what the browser has taken, and use the browser's own file download, including in Firefox over plain HTTP. */
export function recordExports(site: string, api: string, doorKey: string, now = Date.now) {
  const running = new Set<AbortController>()
  const sessions = new Map<string, AbortController>()
  const waiting = new Map<string, { session: string; start: Start; stop: AbortController; release: () => void; claimed: () => void; expires: number }>()
  const failed = (error: unknown) =>
    error instanceof Refused ? reply(error.status, error.message) : reply(502, 'The records could not be read. Try again in a moment.')
  const ask = async (url: string, headers: HeadersInit, body: unknown, signal: AbortSignal) => {
    signal.throwIfAborted()
    const response = await direct(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    })
    if (!response.ok) throw new Refused(response.status === 401 ? 401 : 502, 'The records could not be read. Check your pairing and try again.')
    return response.json()
  }
  const session = async (cookie: string, signal: AbortSignal): Promise<Session> => {
    const who = (await ask(
      `${site}/session/token`,
      { cookie, 'x-it-site': '1', 'x-it-door': doorKey, 'x-forwarded-proto': 'http', 'content-type': 'application/json' },
      {},
      signal,
    )) as Session
    if (who.role !== 'owner' || !who.token || !who.session || !who.user) throw new Refused(403, 'Only a browser paired as yours may download the records.')
    return who
  }
  const call = async <T>(who: Session, name: string, args: unknown, signal: AbortSignal, mutation = false): Promise<T> => {
    const result = await ask(
      `${api}/api/${mutation ? 'mutation' : 'query'}`,
      { authorization: `Bearer ${who.token}`, 'content-type': 'application/json' },
      { path: `account:${name}`, args, format: 'json' },
      signal,
    )
    if (result.status !== 'success')
      throw new (result.errorData?.code === 'not_found' ? NotThere : Refused)(
        409,
        'The download could not go on. Check that this browser is still paired, and try again in a moment.',
      )
    return result.value as T
  }

  return {
    async prepare(cookie: string, expected: string, signal?: AbortSignal): Promise<Response> {
      // This limit includes preparation, unclaimed links and slow downloads. Nothing grows with history length.
      if (running.size >= 8) return reply(429, 'Other downloads of the records are still running. Cancel one in Downloads, or try again in a moment.')
      const stop = new AbortController()
      running.add(stop)
      const abort = () => stop.abort()
      signal?.addEventListener('abort', abort, { once: true })
      let id = ''
      let ownerSession = ''
      let released = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const release = () => {
        if (released) return
        released = true
        clearTimeout(timer)
        waiting.delete(id)
        running.delete(stop)
        if (sessions.get(ownerSession) === stop) sessions.delete(ownerSession)
        stop.abort()
      }
      try {
        signal?.throwIfAborted()
        const who = await session(cookie, stop.signal)
        if (who.session !== expected) throw new Refused(409, 'This browser has been paired again. Start the download again.')
        if (sessions.has(who.session))
          throw new Refused(429, 'A download of the records is already waiting or running. Check Downloads, or try again in a minute.')
        sessions.set(who.session, stop)
        ownerSession = who.session
        const start = await call<Start>(who, 'exportStart', {}, stop.signal, true)
        if (start.owner !== who.user) throw new Error('Export owner changed.')
        id = randomBytes(24).toString('hex')
        const expires = now() + 60_000
        timer = setTimeout(release, 60_000)
        waiting.set(id, { session: who.session, start, stop, release, claimed: () => clearTimeout(timer), expires })
        return Response.json({ download: `/session/export/${id}` }, { headers: HEADERS })
      } catch (error) {
        release()
        return failed(error)
      } finally {
        signal?.removeEventListener('abort', abort)
      }
    },

    async download(id: string, cookie: string, signal?: AbortSignal): Promise<Response> {
      const kept = waiting.get(id)
      if (!kept || kept.expires <= now()) {
        kept?.release()
        return reply(404, 'This download link has expired or was already used. Start the download again.')
      }
      // Claimed before any await, so two requests can never start the same download.
      waiting.delete(id)
      kept.claimed()
      const { stop, start, release } = kept
      const abort = () => stop.abort()
      signal?.addEventListener('abort', abort, { once: true })
      const done = () => {
        signal?.removeEventListener('abort', abort)
        release()
      }
      try {
        signal?.throwIfAborted()
        let who = await session(cookie, stop.signal)
        if (who.session !== kept.session || who.user !== start.owner) throw new Refused(403, 'Start the download from the browser that requested it.')
        let refreshed = now()
        /** The renewing of the token that is under way, which all that are asked for meanwhile wait for: it is asked for once. */
        let renewing: Promise<void> | undefined
        const renew = async () => {
          const next = await session(cookie, stop.signal)
          if (next.session !== who.session || next.user !== who.user) throw new Error('Export session ended.')
          who = next
          refreshed = now()
        }
        const query = async <T>(name: string, args: unknown) => {
          if (now() - refreshed >= 240_000) {
            renewing ??= renew().finally(() => {
              renewing = undefined
            })
            await renewing
          }
          return call<T>(who, name, args, stop.signal)
        }
        /** A page with the first of what was done on it. Nothing where it was deleted since the download began, which is then a download without that page. */
        const page = async (artifactId: string) => {
          try {
            const [page, done] = await Promise.all([
              query<{ state: string }>('exportPage', { artifactId }),
              query<Batch>('exportActions', { artifactId, cursor: null }),
            ])
            return { artifactId, page, done }
          } catch (error) {
            if (error instanceof NotThere) return null
            throw error
          }
        }
        /** A workspace with the first of its messages. */
        const workspace = async (key: string) => {
          const [workspace, said] = await Promise.all([
            query<Record<string, unknown>>('exportWorkspace', { owner: start.owner, key }),
            query<Batch>('exportWorkspaceMessages', { owner: start.owner, key, cursor: null }),
          ])
          return { key, workspace, said }
        }
        const records = async function* () {
          yield `{\n"exportedAt": ${start.exportedAt},\n"displays": ${JSON.stringify(start.displays)},\n"machines": [`
          /** A list to its end, a batch at a time: each is written as one piece, since a piece for each record took longer to pass on than to read. `begun` is its first batch, where that is there already. */
          async function* list<T>(name: string, args: object, key: string, shape: (item: T) => unknown, begun?: Batch) {
            let first = true
            for (
              let batch = begun ?? (await query<Batch>(name, { ...args, cursor: null }));
              ;
              batch = await query<Batch>(name, { ...args, cursor: batch.next })
            ) {
              const items = (batch[key] as T[]).map((item) => `\n${JSON.stringify(shape(item))}`)
              if (items.length) yield `${first ? '' : ','}${items.join(',')}`
              if (items.length) first = false
              if (batch.next === null) break
            }
          }
          yield* list('exportMachines', { owner: start.owner }, 'machines', (item) => item)
          yield '\n],\n"pages": ['
          let first = true
          for await (const read of ahead(start.pages, page)) {
            if (!read) continue
            const { artifactId, page, done } = read
            yield `${first ? '' : ','}\n${JSON.stringify({ ...page, state: parseJson(page.state) ?? {} }).slice(0, -1)},"actions": [`
            first = false
            let deleted = false
            try {
              const shaped = (item: { payload: string }) => ({ ...item, payload: parseJson(item.payload) ?? null })
              yield* list('exportActions', { artifactId }, 'actions', shaped, done)
            } catch (error) {
              // Deleted while its own history was being read: what there was of it stands, and says that it is not all
              if (!(error instanceof NotThere)) throw error
              deleted = true
            }
            yield deleted ? '\n],"deletedMeanwhile": true}' : '\n]}'
          }
          yield '\n],\n"workspaces": ['
          first = true
          for await (const { key, workspace: about, said } of ahead(start.workspaces ?? [], workspace)) {
            yield `${first ? '' : ','}\n${JSON.stringify(about).slice(0, -1)},"messages": [`
            first = false
            yield* list('exportWorkspaceMessages', { owner: start.owner, key }, 'messages', (item) => item, said)
            yield '\n]}'
          }
          yield '\n],\n"notifications": ['
          yield* list('exportNotifications', { owner: start.owner }, 'notifications', (item) => item)
          yield '\n],\n"deletions": ['
          yield* list('exportDeletions', { owner: start.owner }, 'deletions', (item) => item)
          yield '\n],\n"complete": true\n}\n'
        }
        const iterator = records()
        const encoder = new TextEncoder()
        let pending: Promise<IteratorResult<string, void>> | undefined
        const body = new ReadableStream<Uint8Array>(
          {
            async pull(controller) {
              try {
                stop.signal.throwIfAborted()
                pending ??= iterator.next()
                let timer: ReturnType<typeof setTimeout> | undefined
                const next = await Promise.race([
                  pending,
                  new Promise<null>((resolve) => {
                    timer = setTimeout(() => resolve(null), 1_000)
                  }),
                ]).finally(() => clearTimeout(timer))
                if (next === null) {
                  // Whitespace keeps a stalled query's download responsive to cancellation in browsers
                  // that do not report it until more bytes arrive. Each yielded record is whole JSON.
                  stop.signal.throwIfAborted()
                  controller.enqueue(encoder.encode('\n'))
                  return
                }
                pending = undefined
                stop.signal.throwIfAborted()
                if (next.done) {
                  controller.close()
                  done()
                } else controller.enqueue(encoder.encode(next.value))
              } catch (error) {
                // An interrupted response is never closed successfully, nor given a complete marker.
                controller.error(error)
                done()
                void iterator.return(undefined)
              }
            },
            cancel() {
              done()
              void iterator.return(undefined)
            },
          },
          { highWaterMark: 0 },
        )
        return new Response(body, {
          headers: {
            ...HEADERS,
            'content-type': 'application/json',
            'content-disposition': `attachment; filename="it-export-${new Date(start.exportedAt).toISOString().slice(0, 10)}.json"`,
          },
        })
      } catch (error) {
        done()
        return failed(error)
      }
    },
    close() {
      for (const value of waiting.values()) value.release()
      for (const stop of running) stop.abort()
    },
  }
}
