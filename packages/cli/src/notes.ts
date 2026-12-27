// What is noted on this machine of each conversation: the folder it works in, and whether It's add-on ran in it.

import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { claimLock } from './legacy-lock'
import { inHome, readJson, writePrivate } from './lib'
import { type Profile, profileOf } from './profiles'

/** Where the note of each conversation's folder is kept: in It's folder on this machine, and nowhere else. */
export const conversationsFile = () => inHome('conversations.json')
/** How many conversations' folders are remembered: the ones whose notes were written last. */
const CONVERSATIONS = 300
/**
 * How old a conversation's note may grow before using it again in the same folder writes it
 * again with the time now. Hooks report the folder on every event, so most of them write
 * nothing, and a conversation in use is forgotten only if three hundred others are noted
 * within an hour of its own note.
 */
const NOTED_FOR_MS = 60 * 60_000
/**
 * Notes the folder a conversation is working in: once It has accepted a page it published or
 * brought up, and whenever its add-on says which folder it is in. A conversation that has been
 * closed is reopened from the folder it was held in, and only this machine knows which that
 * was. The note is kept here and sent nowhere.
 */
export async function noteConversation(
  session: { harness: string; id: string },
  cwd = process.cwd(),
  profile: Profile | null | undefined = profileOf(session.harness),
  /**
   * Whether It's add-on ran in the conversation when this was noted, where that is known: false
   * is kept with the note, true takes it away, and undefined leaves the note as it says.
   */
  addon?: boolean,
): Promise<void> {
  try {
    const key = `${session.harness}:${session.id}`
    type Note = { cwd: string; at: number; profile?: Profile; addon?: false }
    const read = () => readJson<Record<string, Note>>(conversationsFile()) ?? {}
    // A note an hour or more from the clock, either way, is written again with the time now. One
    // that says the add-on did not run is written with the time now each time it is said, since
    // the connector goes by whether it was said after the add-on was last heard from
    const unchanged = (noted: Note | undefined) =>
      addon !== false &&
      noted?.cwd === cwd &&
      JSON.stringify(noted.profile) === JSON.stringify(profile ?? noted.profile) &&
      (addon === undefined || (noted.addon === false) === !addon) &&
      Math.abs(Date.now() - noted.at) < NOTED_FOR_MS
    // Hooks report the folder on every event. An unchanged note needs no lock or disk flush.
    if (unchanged(read()[key])) return
    // Preserve the command's three-second chance to keep its note under contention, but
    // yield between attempts so hooks never stop the connector from answering other work.
    const until = performance.now() + 3000
    while (performance.now() < until) {
      const release = claimLock(`${conversationsFile()}.lock`, 10_000, randomBytes(8).toString('hex'))
      if (release) {
        try {
          // Another writer may have changed the notes before this command took the lock.
          const kept = read()
          if (unchanged(kept[key])) return
          const selected = profile ?? kept[key]?.profile
          const without = addon === undefined ? kept[key]?.addon === false : !addon
          kept[key] = { cwd, at: Date.now(), ...(selected ? { profile: selected } : {}), ...(without ? { addon: false as const } : {}) }
          const newest = Object.entries(kept)
            .filter(([, noted]) => typeof noted?.cwd === 'string' && typeof noted.at === 'number')
            .sort((a, b) => b[1].at - a[1].at)
            .slice(0, CONVERSATIONS)
          writePrivate(conversationsFile(), Object.fromEntries(newest))
          return
        } finally {
          release()
        }
      }
      // A short jitter keeps commands that started together from retrying together.
      await sleep(5 + Math.random() * 20)
      if (unchanged(read()[key])) return
    }
  } catch {
    // A note that cannot be kept keeps nothing from being published
  }
}
/**
 * Whether the conversation last published a page here while It's add-on did not run in it, as
 * a Claude Code conversation that was already open when the add-on was installed does until it
 * reloads its plugins.
 */
export function publishedWithoutAddon(session: { harness: string; id: string }): boolean {
  return readJson<Record<string, { addon?: unknown }>>(conversationsFile())?.[`${session.harness}:${session.id}`]?.addon === false
}

/**
 * The conversations of an app whose note says they last published a page here while It's add-on
 * did not run in them (`publishedWithoutAddon`), by id, each with when that note was written.
 */
export function addonMarks(harness: string): Map<string, number> {
  const notes = readJson<Record<string, { addon?: unknown; at?: unknown }>>(conversationsFile()) ?? {}
  const marks = new Map<string, number>()
  for (const [key, note] of Object.entries(notes))
    if (key.startsWith(`${harness}:`) && note?.addon === false && typeof note.at === 'number') marks.set(key.slice(harness.length + 1), note.at)
  return marks
}

/**
 * Takes away the note that a conversation published without It's add-on, now that the add-on
 * has been heard from in it, where the note was written no later than `heard`, and leaves the
 * rest of the note as it was. A note written after that, by a page published without the
 * add-on since, is kept. It is read again once the lock is held, so a note written meanwhile is
 * never taken for the one that was looked at. Nothing where the note says no such thing.
 */
export async function forgetAddonMark(session: { harness: string; id: string }, heard: number): Promise<void> {
  try {
    const key = `${session.harness}:${session.id}`
    type Note = { cwd?: unknown; at?: unknown; addon?: unknown }
    const stale = (noted: Note | undefined) => noted?.addon === false && typeof noted.at === 'number' && noted.at <= heard
    if (!stale(readJson<Record<string, Note>>(conversationsFile())?.[key])) return
    const until = performance.now() + 3000
    while (performance.now() < until) {
      const release = claimLock(`${conversationsFile()}.lock`, 10_000, randomBytes(8).toString('hex'))
      if (release) {
        try {
          const kept = readJson<Record<string, Note>>(conversationsFile()) ?? {}
          if (!stale(kept[key])) return
          const { addon: _, ...rest } = kept[key]!
          kept[key] = rest
          writePrivate(conversationsFile(), kept)
          return
        } finally {
          release()
        }
      }
      await sleep(5 + Math.random() * 20)
    }
  } catch {
    // Taken away the next time the add-on is heard from
  }
}

/** The recorded profile stays local, alongside the working folder. */
export function conversationProfile(session: { harness: string; id: string }): unknown {
  return readJson<Record<string, { profile?: unknown }>>(conversationsFile())?.[`${session.harness}:${session.id}`]?.profile
}

/** The folder a conversation was last known to be working in, if it is still there. */
export function conversationFolder(session: { harness: string; id: string }): string | undefined {
  const cwd = readJson<Record<string, { cwd?: unknown }>>(conversationsFile())?.[`${session.harness}:${session.id}`]?.cwd
  return typeof cwd === 'string' && path.isAbsolute(cwd) && existsSync(cwd) ? cwd : undefined
}

const sleep = (ms: number, ending?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const done = () => {
      clearTimeout(timer)
      ending?.removeEventListener('abort', abort)
      resolve()
    }
    const abort = () => {
      clearTimeout(timer)
      ending?.removeEventListener('abort', abort)
      reject(ending?.reason)
    }
    const timer = setTimeout(done, ms)
    ending?.addEventListener('abort', abort, { once: true })
    if (ending?.aborted) abort()
  })
