// What It makes of T3 Code's own account of its server and its threads: which server is asked,
// which threads are looked into first for a conversation, and which thread is the conversation's.
// The asking and the sending themselves need a T3 Code that is running, and are tried against one.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import {
  addressOf,
  conversationsOf,
  holderIn,
  knock,
  likeliest,
  nearby,
  refusalsAfter,
  refusedBefore,
  refusedFor,
  sendEnded,
  sendIds,
  type T3,
  T3_ENDED,
  T3_NOT_YET,
  type T3Search,
  t3Command,
  t3Counted,
  t3HasMessage,
  t3Held,
  t3LetsIn,
  t3NearRead,
  t3Refusal,
  t3Running,
  t3RunsIn,
  t3RunsNow,
  t3Said,
  t3Search,
  t3Send,
  t3Server,
  t3Tells,
  t3ThreadOf,
  t3TookSince,
  t3TurnRunning,
  timesRefused,
  turnRunningIn,
  wentUnanswered,
} from './src/t3'

const scratch = mkdtempSync(path.join(os.tmpdir(), 'it-t3-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

describe('the T3 Code server that is asked', () => {
  const home = (noted: unknown) => {
    const folder = mkdtempSync(path.join(scratch, 'home-'))
    mkdirSync(path.join(folder, 'userdata'), { recursive: true })
    if (noted !== undefined) writeFileSync(path.join(folder, 'userdata', 'server-runtime.json'), JSON.stringify(noted))
    return folder
  }
  test('is the one T3 Code notes in its own folder, where that program is running and answers on this machine', () => {
    const folder = home({ version: 1, pid: process.pid, host: '127.0.0.1', port: 3774, origin: 'http://127.0.0.1:3774' })
    expect(t3Server(folder)).toMatchObject({ origin: 'http://127.0.0.1:3774', home: folder })
    // The program is T3 Code's own where the system names it as that, and otherwise the one T3 Code keeps in its folder or, where it keeps none, the PATH's:
    // here the process is the tests' runner, and the folder holds no program of T3 Code's
    if (process.platform !== 'win32') expect(t3Server(folder)?.command).toEqual(['t3'])
  })
  test('is none where T3 Code has noted nothing, where the program it noted is gone, and where what it noted is not on this machine', () => {
    expect(t3Server(home(undefined))).toBeUndefined()
    expect(t3Server(path.join(scratch, 'no-such-folder'))).toBeUndefined()
    // A number no process has
    expect(t3Server(home({ pid: 2 ** 22 + 12345, origin: 'http://127.0.0.1:3774' }))).toBeUndefined()
    for (const origin of [
      'http://10.0.0.5:3774',
      'https://t3.example.com',
      'http://127.0.0.1.evil.example:3774',
      'http://user:pass@127.0.0.1:3774',
      'http://127.0.0.1:3774/elsewhere',
    ])
      expect([origin, t3Server(home({ pid: process.pid, origin }))]).toEqual([origin, undefined])
    expect(t3Server(home({ pid: 'no number', origin: 'http://127.0.0.1:3774' }))).toBeUndefined()
    expect(t3Server(home('not what T3 Code writes'))).toBeUndefined()
  })
})

describe('a note of its server that T3 Code left behind when it ended', () => {
  /** A folder of T3 Code's whose note names this process, which is running and is not T3 Code, and an address on this machine. */
  const notedAt = (port: number, folder = mkdtempSync(path.join(scratch, 'left-'))) => {
    mkdirSync(path.join(folder, 'userdata'), { recursive: true })
    writeFileSync(path.join(folder, 'userdata', 'server-runtime.json'), JSON.stringify({ version: 1, pid: process.pid, origin: `http://127.0.0.1:${port}` }))
    return folder
  }
  /** Something that listens on this machine and takes every connection, and never says a word over one: a server too slow to answer. */
  const silent = (port = 0) =>
    new Promise<{ port: number; close: () => Promise<void> }>((resolve, reject) => {
      const held = new Set<net.Socket>()
      const server = net.createServer((socket) => {
        held.add(socket)
        socket.on('error', () => {})
        socket.on('close', () => held.delete(socket))
      })
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () =>
        resolve({
          port: (server.address() as AddressInfo).port,
          close: () =>
            new Promise((closed) => {
              for (const socket of held) socket.destroy()
              server.close(() => closed())
            }),
        }),
      )
    })
  /** A port of this machine at which nothing listens: one that was listened at a moment ago. */
  const unheard = async () => {
    const was = await silent()
    await was.close()
    return was.port
  }
  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
  /** For how long an address has to refuse here before its note is taken to be left over: a few seconds, where It gives it ten. */
  const FOR_MS = 3000
  const look = (folder: string) => t3Server(folder, FOR_MS)
  /** Looks for the server every little while until it is found, or is found no more, and says whether it came to that in time. */
  const comesTo = async (folder: string, found: boolean, withinMs = 40_000) => {
    for (const until = Date.now() + withinMs; Date.now() < until; await pause(50)) if ((look(folder) !== undefined) === found) return true
    return false
  }
  /** What was said of each of T3 Code's folders: a note that an earlier test left is asked about for a while yet, and what is said of it is not this test's. */
  const said: { line: string; home: string }[] = []
  const saidOf = (folder: string) => said.filter((of) => of.home === folder).map((of) => of.line)
  beforeAll(() => t3Tells((line, home) => said.push({ line, home })))
  afterAll(() => t3Tells(undefined))

  test('names no server once its address has refused every connection for long enough, though the number of its process is now another program’s, and that is said without the address or the folder', async () => {
    const port = await unheard()
    const folder = notedAt(port)
    const began = Date.now()
    // Not before the address has been asked: unasked, a T3 Code that is running would be taken for gone
    expect(look(folder)).toMatchObject({ origin: `http://127.0.0.1:${port}`, home: folder })
    // Nor on the word of a refusal or two, which a server whose queue is full gives as well
    await pause(1000)
    expect(look(folder)).toBeDefined()
    expect(await comesTo(folder, false)).toBe(true)
    expect(Date.now() - began).toBeGreaterThanOrEqual(FOR_MS)
    // It stays so for as long as the note names that process and that address
    await pause(300)
    expect(look(folder)).toBeUndefined()
    const lines = saidOf(folder)
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.every((line) => line.includes('t3_note_stale'))).toBe(true)
    for (const line of lines) expect([line.includes(String(port)), line.includes(folder), line.includes(String(process.pid))]).toEqual([false, false, false])
  }, 90_000)

  test('still names the server after a refusal, a long while in which this program was held up and asked nothing, and one more refusal', async () => {
    const port = await unheard()
    const folder = notedAt(port)
    // Longer here than the other tests give it, so that what is looked at below is well clear of when the note is rightly given up
    const lookFor = () => t3Server(folder, 5000)
    expect(lookFor()).toBeDefined()
    // The first refusal is heard, even where one is two seconds in coming, as where the system tries again before it gives one
    await pause(2500)
    expect(lookFor()).toBeDefined()
    // The program is held up, as one is whose loop is stalled: for longer than an address has to refuse here, and nothing is asked meanwhile
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 7000)
    // The asking that was put off is made now, late, and refused. Two refusals with nothing asked between them are not a run of them
    await pause(2500)
    expect(lookFor()).toBeDefined()
    expect(saidOf(folder)).toEqual([])
    // The address goes on refusing, and its note is given up once it has refused for long enough while it was being asked
    for (const until = Date.now() + 40_000; lookFor() !== undefined && Date.now() < until; ) await pause(50)
    expect(lookFor()).toBeUndefined()
    expect(saidOf(folder).length).toBeGreaterThan(0)
  }, 90_000)

  /** A moment by the three clocks, in milliseconds from where a test begins, with the calendar's clock and the one that counts a sleep at another moment only where a test says so. */
  const at = (ran: number, day = ran, up = ran) => ({ ran, day: 1_800_000_000_000 + day, up })
  /** The run of refusals after each of these askings was refused in turn, each given by when it was asked and when that was heard. */
  const refusedAt = (...askings: [asked: ReturnType<typeof at>, heard?: ReturnType<typeof at>][]) =>
    askings.reduce<ReturnType<typeof refusalsAfter>>((run, [asked, heard]) => refusalsAfter(run, 'refused', asked, heard ?? asked), undefined)

  test('counts an address as refusing only from the first refusal heard to the last one asked for', () => {
    // Asked every two seconds and refused at once, as on Linux and macOS: ten seconds are up with the sixth asking
    const every = (ms: number, times: number, comes = 0) =>
      Array.from({ length: times }, (_, n): [ReturnType<typeof at>, ReturnType<typeof at>] => [at(n * ms), at(n * ms + comes)])
    expect(refusedFor(refusedAt(...every(2000, 5)))).toBe(8000)
    expect(refusedFor(refusedAt(...every(2000, 6)))).toBe(10_000)
    // Where a refusal is two seconds in coming, as where the system tries again before it gives one, the first is heard two seconds in, and ten seconds are up with the seventh
    expect(refusedFor(refusedAt(...every(2000, 6, 2000)))).toBe(8000)
    expect(refusedFor(refusedAt(...every(2000, 7, 2000)))).toBe(10_000)
    // One refusal is no time at all, however long it was in coming, and neither is none
    expect(refusedFor(refusedAt([at(0), at(4000)]))).toBeLessThanOrEqual(0)
    expect(refusedFor(undefined)).toBe(0)
  })

  test('begins the count again with a refusal that comes too long after the asking before it, whichever clock says so', () => {
    // A refusal, a minute in which nothing was asked, and one more refusal: the minute is not counted
    expect(refusedFor(refusedAt([at(0)], [at(60_000)]))).toBe(0)
    expect(refusedAt([at(0)], [at(60_000)])).toEqual({ since: at(60_000), asked: at(60_000) })
    // Nor is it for the refusals after: ten seconds are counted from the late one
    expect(refusedFor(refusedAt([at(0)], [at(60_000)], [at(62_000)], [at(64_000)], [at(66_000)], [at(68_000)]))).toBe(8000)
    expect(refusedFor(refusedAt([at(0)], [at(60_000)], [at(62_000)], [at(64_000)], [at(66_000)], [at(68_000)], [at(70_000)]))).toBe(10_000)
    // Six seconds from one asking to the next refusal are one run, and a moment more by either clock are two, where the clock that counts a sleep reads two seconds less, as it can on macOS, where it is read to the second
    expect(refusedFor(refusedAt([at(0)], [at(6000, 6000, 4000)]))).toBe(6000)
    expect(refusedFor(refusedAt([at(0)], [at(6001, 6001, 4000)]))).toBe(0)
    expect(refusedFor(refusedAt([at(0)], [at(6000, 6001, 4000)]))).toBe(0)
    expect(refusedFor(refusedAt([at(0)], [at(4000, 4000, 2000), at(6000, 6000, 4000)]))).toBe(4000)
    expect(refusedFor(refusedAt([at(0)], [at(4000, 4000, 2000), at(6001, 6001, 4000)]))).toBeLessThan(0)
    // By that clock four seconds are one run and a moment more are two, since it may say up to two seconds less than passed
    expect(refusedFor(refusedAt([at(0)], [at(4000)]))).toBe(4000)
    expect(refusedFor(refusedAt([at(0)], [at(4000, 4000, 4001)]))).toBe(0)
    // An asking made in time and heard late, as where this program was held up while it waited: the refusals before it are not counted, and the one after it is one run with it
    expect(refusedAt([at(0)], [at(2000), at(6500)])).toEqual({ since: at(6500), asked: at(2000) })
    expect(refusedAt([at(0)], [at(2000), at(6500)], [at(6500)])).toEqual({ since: at(6500), asked: at(6500) })
    expect(refusedFor(refusedAt([at(0)], [at(2000), at(6500)], [at(6500)], [at(8500)]))).toBe(2000)
    // A machine that slept for an hour between two askings two seconds apart. Where the clock that only goes forward stood still meanwhile, as under Node on Linux, the calendar's says so, and so does the clock that counts a sleep
    expect(refusedFor(refusedAt([at(0)], [at(2000)], [at(4000, 3_604_000, 3_604_000)]))).toBe(0)
    // And where it went on through the sleep, as on Windows, it says so itself, whatever the calendar's says
    expect(refusedFor(refusedAt([at(0)], [at(2000)], [at(3_604_000)]))).toBe(0)
    expect(refusedFor(refusedAt([at(0)], [at(2000)], [at(3_604_000, 4000)]))).toBe(0)
    // A calendar set back an hour in the middle ends nothing, and lengthens nothing: the time is told by the clock that only goes forward
    expect(refusedFor(refusedAt([at(0)], [at(2000)], [at(4000, 4000 - 3_600_000)], [at(6000, 6000 - 3_600_000)]))).toBe(6000)
    // Nor does one set forward by less than refusals may be apart count for anything
    expect(refusedFor(refusedAt([at(0)], [at(2000)], [at(4000, 7000)], [at(6000, 9000)]))).toBe(6000)
  })

  test('begins the count again after a sleep that the clock that only goes forward missed and a calendar set back as far hid, by the clock that counts a sleep', () => {
    const run = refusedAt([at(0)], [at(2000)], [at(4000)], [at(6000)], [at(8000)])
    expect(refusedFor(run)).toBe(8000)
    // A minute asleep, as the clock that only goes forward does not count it under Node on Linux, and the calendar set back a minute before the next refusal: both say two seconds, and only the clock that counts a sleep says sixty-two
    const woke = { ran: 10_000, day: 1_800_000_000_000 + 10_000, up: 70_000 }
    expect(refusedFor(refusalsAfter(run, 'refused', woke, woke))).toBe(0)
    // The same on Windows and on macOS, where the clock that only goes forward counts the sleep itself, under Node
    expect(refusedFor(refusedAt([at(0)], [at(2000)], [at(64_000, 4000, 64_000)]))).toBe(0)
    // Without the sleep the run goes on, on macOS too, where the clock that counts a sleep is read to the second and two seconds may read as three
    expect(
      refusedFor(refusedAt([at(0)], [at(2000)], [at(4000, 4000, 5000)], [at(6000, 6000, 6000)], [at(8000, 8000, 9000)], [at(10_000, 10_000, 10_000)])),
    ).toBe(10_000)
    // A shorter sleep that the calendar set back hides from the other two clocks still begins the count again, once that clock says more than four seconds
    expect(refusedFor(refusedAt([at(0)], [at(2000)], [at(4000, 4000, 7000)]))).toBe(0)
  })

  test('gives no note up where the clock that counts a sleep cannot be read, or falls behind the clock that only goes forward, since a sleep could then be hidden', () => {
    const never = (...ups: number[]) => refusedAt(...ups.map((up, n): [ReturnType<typeof at>] => [at(n * 2000, n * 2000, up)]))
    // Not read at all, as where Node cannot and Bun says nought: every refusal is the first of a run, and ten seconds are never up
    expect(refusedFor(never(...Array.from({ length: 10 }, () => Number.NaN)))).toBe(0)
    // Read at some askings and not at the one after
    expect(refusedFor(never(0, 2000, 4000, Number.NaN, 8000, 10_000))).toBe(2000)
    // Gone back, or forward by more than two seconds less than the clock that only goes forward, which is more than its grain can say
    expect(refusedFor(never(0, 2000, 4000, 1999))).toBe(0)
    expect(refusedFor(never(0, 2000, 4000, 3999))).toBe(0)
    expect(refusedFor(never(0, 2000, 4000, 4000))).toBe(6000)
  })

  test('begins the count again where two readings cannot both be true, as where one was taken while the calendar was set', () => {
    // On macOS the clock that counts a sleep is the calendar less the moment the machine started, read one after the other, so a calendar set forward a minute between the two reads makes one reading a minute too high. Here that is the first asking's, and its refusal is heard with a reading that is right, a minute lower
    const firstAsked = { ran: 0, day: 1_800_000_000_000, up: 160_000 }
    const firstHeard = { ran: 1, day: 1_800_000_000_001, up: 100_001 }
    // Then the machine sleeps a minute, which the clock that only goes forward does not count there, and the calendar is set back two minutes before the next asking. The refusals after it come two seconds apart
    const after = (ran: number) => ({ ran, day: 1_800_000_000_000 + ran - 60_000, up: 100_000 + 60_000 + ran })
    const sequence: [ReturnType<typeof at>, ReturnType<typeof at>][] = [[firstAsked, firstHeard]]
    for (let ran = 2000; ran <= 12_000; ran += 2000) sequence.push([after(ran), after(ran + 1)])
    // The first two refusals were heard a minute and two seconds apart, and no clock may hide that: the count begins with the second, and the note is still believed where it would have been given up
    expect(refusedAt(...sequence.slice(0, 2))).toEqual({ since: after(2001), asked: after(2000) })
    expect(refusedFor(refusedAt(...sequence.slice(0, 2)))).toBeLessThanOrEqual(0)
    expect(refusedFor(refusedAt(...sequence))).toBe(10_000 - 1)
    expect(refusedAt(...sequence)?.since).toEqual(after(2001))
    // The refusal whose asking and hearing cannot both be true is not counted at all, and leaves no run behind it
    expect(refusedAt([firstAsked, firstHeard])).toBeUndefined()
    // The clock that only goes forward cannot read less after than before
    const run = refusedAt([at(0)], [at(2000)], [at(4000)], [at(6000)], [at(8000)])
    expect(refusalsAfter(run, 'refused', at(10_000), at(9999))).toBeUndefined()
    // Nor can the clock that counts a sleep say less passed than that one does, by more than its grain: not where it goes back
    expect(refusalsAfter(run, 'refused', at(10_000), at(10_000, 10_000, 7999))).toBeUndefined()
    expect(refusedFor(refusalsAfter(run, 'refused', at(10_000), at(10_000, 10_000, 8000)))).toBe(10_000)
    // and not where it goes forward by less
    expect(refusalsAfter(run, 'refused', at(10_000), at(12_001, 12_001, 10_000))).toBeUndefined()
    expect(refusedFor(refusalsAfter(run, 'refused', at(10_000), at(12_000, 12_000, 10_000)))).toBe(10_000)
    // Between the asking before and this hearing the same holds, and there the count begins again with this refusal
    expect(refusalsAfter(run, 'refused', at(10_000, 10_000, 5999), at(10_000, 10_000, 5999))).toEqual({
      since: at(10_000, 10_000, 5999),
      asked: at(10_000, 10_000, 5999),
    })
    // The calendar can be set to anything, so no reading of it contradicts another: set back an hour while a refusal was in coming, it ends nothing
    expect(refusedFor(refusalsAfter(run, 'refused', at(10_000), at(10_000, 10_000 - 3_600_000)))).toBe(10_000)
    // And the refusal after a contradiction is the first of a run, though it follows closely
    const then = refusalsAfter(run, 'refused', at(10_000), at(9999))
    expect(refusedFor(refusalsAfter(then, 'refused', at(12_000), at(12_000)))).toBe(0)
  })

  test('begins the count again after a connection that was taken, one neither taken nor refused in time, and any other error', () => {
    const run = refusedAt([at(0)], [at(2000)], [at(4000)], [at(6000)], [at(8000)])
    expect(refusedFor(run)).toBe(8000)
    for (const how of ['taken', 'unsure'] as const) {
      const then = refusalsAfter(run, how, at(10_000), at(10_000))
      expect([how, then]).toEqual([how, undefined])
      // The refusal after it is the first of a run, though it follows the last one closely
      expect([how, refusedFor(refusalsAfter(then, 'refused', at(12_000), at(12_000)))]).toEqual([how, 0])
    }
    // Refused again at once, that would have been ten seconds
    expect(refusedFor(refusalsAfter(run, 'refused', at(10_000), at(10_000)))).toBe(10_000)
  })

  test('takes for a refusal only an address that refused at every address its name stands for, and for unsure a timeout and every other error', async () => {
    /** What stands in for a connection: it does what a test has it do once it is asked for, and notes that it was let go of. */
    class StandIn extends EventEmitter {
      gone = false
      unref() {
        return this
      }
      destroy() {
        this.gone = true
        return this
      }
    }
    const asked: StandIn[] = []
    const answering = (does: (socket: StandIn) => void) => () => {
      const socket = new StandIn()
      asked.push(socket)
      setTimeout(() => does(socket), 10)
      return socket as unknown as net.Socket
    }
    const failing = (err: unknown) =>
      knock(
        '127.0.0.1',
        1,
        2000,
        answering((socket) => socket.emit('error', err)),
      )
    const coded = (code: string) => Object.assign(new Error(code), { code })
    /** What Node gives for a name that stands for more than one address, as `localhost` does: one error that holds each address's own. */
    const each = (...codes: string[]) => Object.assign(new Error('each address failed'), { errors: codes.map(coded) })
    expect(await failing(coded('ECONNREFUSED'))).toBe('refused')
    expect(await failing(each('ECONNREFUSED', 'ECONNREFUSED'))).toBe('refused')
    // A mix of errors is no refusal: one of the addresses did not say that nothing listens there
    for (const codes of [
      ['ECONNREFUSED', 'ETIMEDOUT'],
      ['ETIMEDOUT', 'ECONNREFUSED'],
      ['ECONNREFUSED', 'EADDRNOTAVAIL'],
      ['ENETUNREACH', 'EHOSTUNREACH'],
    ])
      expect([codes, await failing(each(...codes))]).toEqual([codes, 'unsure'])
    for (const code of ['ETIMEDOUT', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL', 'EMFILE', 'EACCES'])
      expect([code, await failing(coded(code))]).toEqual([code, 'unsure'])
    expect(await failing(new Error('with no code at all'))).toBe('unsure')
    expect(await failing(undefined)).toBe('unsure')
    // An address that says nothing in the time it is given is not one that refused, and the asking is let go of
    asked.length = 0
    const began = Date.now()
    expect(
      await knock(
        '127.0.0.1',
        1,
        300,
        answering(() => {}),
      ),
    ).toBe('unsure')
    expect(Date.now() - began).toBeGreaterThanOrEqual(250)
    expect(asked.map((socket) => socket.gone)).toEqual([true])
    // Nor is one that could not be asked at all
    expect(
      await knock('127.0.0.1', 1, 300, () => {
        throw new Error('no connection could be asked for')
      }),
    ).toBe('unsure')
    expect(
      await knock(
        '127.0.0.1',
        1,
        2000,
        answering((socket) => socket.emit('connect')),
      ),
    ).toBe('taken')
    // And as this program asks by itself, of real addresses: one where nothing listens, and one where something does
    expect(await knock('127.0.0.1', await unheard())).toBe('refused')
    const there = await silent()
    try {
      expect(await knock('127.0.0.1', there.port)).toBe('taken')
    } finally {
      await there.close()
    }
  })

  test('still names the server where it takes a connection and answers nothing: a T3 Code that is slow is running', async () => {
    const slow = await silent()
    try {
      const folder = notedAt(slow.port)
      expect(look(folder)).toBeDefined()
      // Longer than an address that refuses is given here, even where each refusal is two seconds in coming, as where the system tries again before it gives one
      await pause(FOR_MS + 5000)
      expect(look(folder)).toMatchObject({ origin: `http://127.0.0.1:${slow.port}` })
      expect(saidOf(folder)).toEqual([])
    } finally {
      await slow.close()
    }
  }, 90_000)

  test('names the server again once something listens at its address, and at once where T3 Code notes another', async () => {
    const port = await unheard()
    const folder = notedAt(port)
    look(folder)
    expect(await comesTo(folder, false)).toBe(true)
    // T3 Code is started again, and notes a server at another address: nothing is known of that one yet, so it is taken at its word
    const again = await silent()
    let late: Awaited<ReturnType<typeof silent>> | undefined
    try {
      notedAt(again.port, folder)
      expect(look(folder)).toMatchObject({ origin: `http://127.0.0.1:${again.port}` })
      // And one that noted its server long before it listened is found once it does, when its address is next asked
      notedAt(port, folder)
      look(folder)
      expect(await comesTo(folder, false)).toBe(true)
      late = await silent(port)
      expect(await comesTo(folder, true)).toBe(true)
    } finally {
      await again.close()
      await late?.close()
    }
  }, 120_000)

  test('asks the port its note writes, whatever plain http would leave unsaid, and takes a note at its word whose port is none', () => {
    expect(addressOf('http://127.0.0.1:80')).toEqual({ host: '127.0.0.1', port: 80 })
    expect(addressOf('http://localhost:3773')).toEqual({ host: 'localhost', port: 3773 })
    expect(addressOf('http://[::1]:65535')).toEqual({ host: '::1', port: 65535 })
    for (const origin of ['http://127.0.0.1:0', 'http://127.0.0.1:65536', 'http://127.0.0.1:99999', 'http://127.0.0.1', 'http://10.0.0.5:3773'])
      expect([origin, addressOf(origin)]).toEqual([origin, undefined])
    // A port no server can listen at was a server's before, and looking for it does not fail now
    for (const port of [0, 65536, 99999]) expect(look(notedAt(port))).toMatchObject({ origin: `http://127.0.0.1:${port}` })
  })
})

describe('T3 Code’s own command, as T3 Code keeps it', () => {
  // A machine's files, as the test lays them out: each by its whole name, with what is in it
  const machine = (files: Record<string, string>) => ({ exists: (file: string) => file in files, read: (file: string) => files[file] ?? '' })
  const home = 'C:\\Users\\me\\.t3'
  const runtime = `${home}\\runtime\\versions\\0.1.3-nightly.20261024.3643`
  const app = 'C:\\Program Files\\T3 Code\\T3 Code.exe'
  // The server's script is packed in the app's archive, which only the app itself reads into, so the
  // archive is what is on the disk
  const archive = 'C:\\Program Files\\T3 Code\\resources\\server.asar'
  const script = `${archive}\\apps\\server\\dist\\bin.mjs`
  /** The command the desktop app writes for a person, on Windows, as its own code writes it. */
  const desktop = (program = app, entry = script, mark = "Written by T3 Code: runs the desktop app's bundled t3 CLI.") =>
    [
      '@echo off',
      `rem ${mark}`,
      'setlocal EnableExtensions DisableDelayedExpansion',
      `set "T3CODE_CLI_PATH=${home}\\bin\\t3.cmd"`,
      `if not defined T3CODE_HOME set "T3CODE_HOME=${home}"`,
      'set "ELECTRON_RUN_AS_NODE=1"',
      'set "T3CODE_DESKTOP_CLI_LAUNCHER=1"',
      `if exist "${program}" goto run`,
      'echo T3 Code has moved or been removed. Open the app once to update this command. 1>&2',
      'exit /b 127',
      ':run',
      `"${program}" "${entry}" %*`,
      'set "t3_exit=%ERRORLEVEL%"',
      'exit /b %t3_exit%',
      '',
    ].join('\r\n')

  test('on Windows is the program T3 Code’s own launcher runs, by the version of the server that is running, once it is installed whole', () => {
    const at = machine({ [`${runtime}\\t3.exe`]: '', [`${runtime}\\.install-complete`]: '' })
    expect(t3Command(home, '0.1.3-nightly.20261024.3643', 'win32', '', at.exists, at.read)).toEqual({ command: [`${runtime}\\t3.exe`] })
    // Not one that is still being installed, and nothing where the PATH has no other
    const half = machine({ [`${runtime}\\t3.exe`]: '' })
    expect(t3Command(home, '0.1.3-nightly.20261024.3643', 'win32', '', half.exists, half.read)).toBeNull()
  })

  test('takes nothing but a version from T3 Code’s note to make the name of a folder of', () => {
    const files: Record<string, string> = { [`${runtime}\\t3.exe`]: '', [`${runtime}\\.install-complete`]: '' }
    for (const version of ['..\\..\\..\\elsewhere', '0.1.3/../../x', 'latest', '', 7, null, undefined]) {
      const read: string[] = []
      const at = {
        exists: (file: string) => {
          read.push(file)
          return file in files
        },
        read: () => '',
      }
      expect([version, t3Command(home, version, 'win32', '', at.exists, at.read)]).toEqual([version, null])
      expect(read.some((file) => file.includes('runtime'))).toBe(false)
    }
  })

  test('on Windows is otherwise the desktop app’s own program, given the server’s script to run as Node, read out of the command the app keeps and started without cmd.exe', () => {
    const at = machine({ [`${home}\\bin\\t3.cmd`]: desktop(), [app]: '', [archive]: '' })
    expect(t3Command(home, '0.1.3', 'win32', '', at.exists, at.read)).toEqual({
      command: [app, script],
      // With what the command sets before it starts the program, as it sets it
      env: { T3CODE_CLI_PATH: `${home}\\bin\\t3.cmd`, ELECTRON_RUN_AS_NODE: '1', T3CODE_DESKTOP_CLI_LAUNCHER: '1', T3CODE_HOME: home },
    })
    // A script that is a file of its own is there as any file is
    const loose = 'C:\\Program Files\\T3 Code\\resources\\server\\bin.mjs'
    const unpacked = machine({ [`${home}\\bin\\t3.cmd`]: desktop(app, loose), [app]: '', [loose]: '' })
    expect(t3Command(home, undefined, 'win32', '', unpacked.exists, unpacked.read)?.command).toEqual([app, loose])
    // A percent sign in a folder's name is written twice there, and read as one
    const odd = 'C:\\Apps\\100%\\T3 Code.exe'
    const doubled = machine({ [`${home}\\bin\\t3.cmd`]: desktop('C:\\Apps\\100%%\\T3 Code.exe'), [odd]: '', [archive]: '' })
    expect(t3Command(home, undefined, 'win32', '', doubled.exists, doubled.read)?.command).toEqual([odd, script])
  })

  test('on Windows takes from the desktop app’s command only the settings it makes in so many words before it starts the program', () => {
    const text = desktop()
      .replace('set "ELECTRON_RUN_AS_NODE=1"', 'set "ELECTRON_RUN_AS_NODE=0"\r\nset "T3CODE_SHARE=%LOCALAPPDATA%\\T3"\r\nset "T3CODE_RATE=100%%"')
      .replace('exit /b %t3_exit%', 'set "T3CODE_AFTER=1"\r\nexit /b %t3_exit%')
      .replace(`set "T3CODE_HOME=${home}"`, 'set "T3CODE_HOME=C:\\Elsewhere\\.t3"')
    const at = machine({ [`${home}\\bin\\t3.cmd`]: text, [app]: '', [archive]: '' })
    expect(t3Command(home, undefined, 'win32', '', at.exists, at.read)?.env).toEqual({
      T3CODE_CLI_PATH: `${home}\\bin\\t3.cmd`,
      T3CODE_RATE: '100%',
      T3CODE_DESKTOP_CLI_LAUNCHER: '1',
      // The program is always run as Node, in the folder It found T3 Code by, and a setting that
      // names another variable, as cmd.exe would fill in, or one set only now and then, is not taken
      ELECTRON_RUN_AS_NODE: '1',
      T3CODE_HOME: home,
    })
  })

  test('on Windows is not a command in T3 Code’s folder that the app did not write, nor one whose program is gone', () => {
    const foreign = machine({ [`${home}\\bin\\t3.cmd`]: desktop(app, script, 'Written by someone else.'), [app]: '', [archive]: '' })
    expect(t3Command(home, undefined, 'win32', '', foreign.exists, foreign.read)).toBeNull()
    const gone = machine({ [`${home}\\bin\\t3.cmd`]: desktop(), [archive]: '' })
    expect(t3Command(home, undefined, 'win32', '', gone.exists, gone.read)).toBeNull()
    const unarchived = machine({ [`${home}\\bin\\t3.cmd`]: desktop(), [app]: '' })
    expect(t3Command(home, undefined, 'win32', '', unarchived.exists, unarchived.read)).toBeNull()
    const relative = machine({ [`${home}\\bin\\t3.cmd`]: desktop('T3 Code.exe', 'bin.mjs'), 'T3 Code.exe': '', 'bin.mjs': '' })
    expect(t3Command(home, undefined, 'win32', '', relative.exists, relative.read)).toBeNull()
  })

  test('on Windows is otherwise what the PATH gives, as a program or through Node, and never a script that cmd.exe would read', () => {
    const exe = machine({ 'C:\\tools\\t3.exe': '' })
    expect(t3Command(home, undefined, 'win32', 'C:\\tools', exe.exists, exe.read)).toEqual({ command: ['C:\\tools\\t3.exe'] })
    // As npm writes a package's command
    const npm = machine({
      'C:\\Users\\me\\AppData\\Roaming\\npm\\t3.cmd': [
        '@ECHO off',
        'GOTO start',
        ':find_dp0',
        'SET dp0=%~dp0',
        'EXIT /b',
        ':start',
        'SETLOCAL',
        'CALL :find_dp0',
        'IF EXIST "%dp0%\\node.exe" (',
        '  SET "_prog=%dp0%\\node.exe"',
        ') ELSE (',
        '  SET "_prog=node"',
        '  SET PATHEXT=%PATHEXT:;.JS;=;%',
        ')',
        'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\t3\\dist\\bin.mjs" %*',
        '',
      ].join('\r\n'),
      'C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\t3\\dist\\bin.mjs': '',
      'C:\\Program Files\\nodejs\\node.exe': '',
    })
    expect(t3Command(home, undefined, 'win32', 'C:\\Users\\me\\AppData\\Roaming\\npm;C:\\Program Files\\nodejs', npm.exists, npm.read)).toEqual({
      command: ['C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\t3\\dist\\bin.mjs'],
    })
    // The command T3 Code's own installer writes names its program in full, which only T3 Code's folder is read for
    const pinned = machine({ 'C:\\Users\\me\\.local\\bin\\t3.cmd': `@echo off\r\n"${runtime}\\t3.exe" %*`, [`${runtime}\\t3.exe`]: '' })
    expect(t3Command(home, undefined, 'win32', 'C:\\Users\\me\\.local\\bin', pinned.exists, pinned.read)).toBeNull()
  })

  test('elsewhere is the program the launcher runs, or the desktop app’s command, which is a program there, and otherwise the word t3', () => {
    const unix = '/home/me/.t3'
    const installed = machine({ [`${unix}/runtime/versions/0.1.3/t3`]: '', [`${unix}/runtime/versions/0.1.3/.install-complete`]: '' })
    expect(t3Command(unix, '0.1.3', 'darwin', '', installed.exists, installed.read)).toEqual({ command: [`${unix}/runtime/versions/0.1.3/t3`] })
    const app = machine({ [`${unix}/bin/t3`]: "#!/bin/sh\n# Written by T3 Code: runs the desktop app's bundled t3 CLI.\n" })
    expect(t3Command(unix, '0.1.3', 'linux', '', app.exists, app.read)).toEqual({ command: [`${unix}/bin/t3`] })
    const none = machine({ [`${unix}/bin/t3`]: '#!/bin/sh\necho mine\n' })
    expect(t3Command(unix, '0.1.3', 'darwin', '', none.exists, none.read)).toEqual({ command: ['t3'] })
  })
})

describe('the threads looked into for a conversation', () => {
  // As T3 Code lists them: each with its project, the agent app that runs it, and when it last changed
  const shell = {
    projects: [
      { id: 'site', workspaceRoot: '/home/someone/site' },
      { id: 'other', workspaceRoot: '/home/someone/other' },
    ],
    threads: [
      { id: 'old-in-project', projectId: 'site', providerInstanceId: 'claudeAgent', updatedAt: '2026-10-01T10:00:00.000Z' },
      { id: 'new-elsewhere', projectId: 'other', providerInstanceId: 'claudeAgent', updatedAt: '2026-10-08T10:00:00.000Z' },
      { id: 'new-in-project', projectId: 'site', providerInstanceId: 'claudeAgent', updatedAt: '2026-10-07T10:00:00.000Z' },
      { id: 'codex-in-project', projectId: 'site', providerInstanceId: 'codex', updatedAt: '2026-10-08T12:00:00.000Z' },
      {
        id: 'in-a-worktree',
        projectId: 'other',
        worktreePath: '/home/someone/site/pages',
        providerInstanceId: 'claudeAgent',
        updatedAt: '2026-10-02T10:00:00.000Z',
      },
      { id: 'archived', projectId: 'site', providerInstanceId: 'claudeAgent', updatedAt: '2026-10-08T13:00:00.000Z', archivedAt: '2026-10-08T14:00:00.000Z' },
      { id: 'deleted', projectId: 'site', providerInstanceId: 'claudeAgent', updatedAt: '2026-10-08T13:00:00.000Z', deletedAt: '2026-10-08T14:00:00.000Z' },
      { projectId: 'site', providerInstanceId: 'claudeAgent' },
    ],
  }
  test('are those of the project its folder is in and of its agent app first, the one that changed last before the others, and never one that was archived or deleted', () => {
    // The agent has moved into a folder inside the project, which is the folder It has noted
    expect(likeliest(shell, { harness: 'claude-code', cwd: '/home/someone/site/pages/round-two' })).toEqual([
      'new-in-project',
      'in-a-worktree',
      'old-in-project',
      'codex-in-project',
      'new-elsewhere',
    ])
    expect(likeliest(shell, { harness: 'codex', cwd: '/home/someone/site' })[0]).toBe('codex-in-project')
    // A folder that only begins as the project's does is not in it
    expect(likeliest(shell, { harness: 'claude-code', cwd: '/home/someone/site-two' })[0]).toBe('new-elsewhere')
  })
  test('are the latest of every project where the folder is not known, and no more than are asked for', () => {
    expect(likeliest(shell, { harness: 'claude-code' })).toEqual(['new-elsewhere', 'new-in-project', 'in-a-worktree', 'old-in-project', 'codex-in-project'])
    expect(likeliest(shell, { harness: 'pi' }, 2)).toEqual(['codex-in-project', 'new-elsewhere'])
    expect(likeliest({}, { harness: 'claude-code' })).toEqual([])
    expect(likeliest({ threads: 'none', projects: 3 }, { harness: 'claude-code' })).toEqual([])
  })

  test('on Windows a folder is the same folder with either stroke and in either case, and one whose name only begins alike is another', () => {
    const windows = (workspaceRoot: string) => ({
      projects: [{ id: 'site', workspaceRoot }],
      threads: [
        { id: 'in-project', projectId: 'site', providerInstanceId: 'codex', updatedAt: '2026-10-01T10:00:00.000Z' },
        ...Array.from({ length: 30 }, (_, i) => ({ id: `newer-${i}`, projectId: 'other', providerInstanceId: 'codex', updatedAt: '2026-10-08T10:00:00.000Z' })),
      ],
    })
    const cwd = 'C:\\Users\\Jane Doe\\work\\site\\pages'
    for (const root of ['C:\\Users\\Jane Doe\\work\\site', 'C:/Users/Jane Doe/work/site', 'c:\\users\\jane doe\\work\\site', 'C:/Users/Jane Doe/work/site/'])
      expect([root, likeliest(windows(root), { harness: 'codex', cwd }, 24, 'win32')[0]]).toEqual([root, 'in-project'])
    expect(likeliest(windows('C:\\Users\\Jane Doe\\work\\si'), { harness: 'codex', cwd }, 24, 'win32')).not.toContain('in-project')
    // Elsewhere a name in another case is another folder
    expect(likeliest(windows('/home/Someone/site'), { harness: 'codex', cwd: '/home/someone/site/pages' }, 24, 'linux')).not.toContain('in-project')
  })
})

describe('the threads that work in a conversation’s folder', () => {
  test('are those whose worktree or project folder is the conversation’s folder or holds it, archived and deleted ones left out, and are not known where the folder is not', () => {
    const shell = {
      projects: [
        { id: 'site', workspaceRoot: '/home/someone/site' },
        { id: 'other', workspaceRoot: '/home/someone/other' },
      ],
      threads: [
        { id: 'in-project', projectId: 'site' },
        { id: 'in-a-worktree', projectId: 'other', worktreePath: '/home/someone/site/pages' },
        { id: 'elsewhere', projectId: 'other' },
        { id: 'begins-alike', projectId: 'other', worktreePath: '/home/someone/sit' },
        { id: 'archived', projectId: 'site', archivedAt: '2026-10-08T14:00:00.000Z' },
        { id: 'deleted', projectId: 'site', deletedAt: '2026-10-08T14:00:00.000Z' },
      ],
    }
    expect(nearby(shell, { cwd: '/home/someone/site/pages' }, 'linux')).toEqual(['in-project', 'in-a-worktree'])
    expect(nearby(shell, { cwd: '/home/someone/site' }, 'linux')).toEqual(['in-project'])
    expect(nearby(shell, { cwd: '/home/someone/its-own-folder' }, 'linux')).toEqual([])
    expect(nearby(shell, {}, 'linux')).toBeUndefined()
  })

  test.skipIf(process.platform === 'win32')('include one whose folder T3 Code names by a link, where the agent app names the folder itself', () => {
    const real = mkdtempSync(path.join(scratch, 'real-'))
    const link = path.join(scratch, `link-${path.basename(real)}`)
    symlinkSync(real, link)
    const shell = { projects: [{ id: 'linked', workspaceRoot: link }], threads: [{ id: 'by-the-link', projectId: 'linked' }] }
    // The app was started in the folder, and the system names it without the link
    expect(nearby(shell, { cwd: path.join(real, 'pages') })).toEqual(['by-the-link'])
    expect(nearby(shell, { cwd: path.join(scratch, 'not-it') })).toEqual([])
  })
})

describe('the thread a conversation is held in', () => {
  // As T3 Code says of one thread: the conversation its agent app keeps for it, by the id that app gave it
  const snapshot = (nativeId: unknown) => ({
    projection: {
      providerThreads: [{ id: 'provider-thread:…', driver: 'claudeAgent', nativeThreadRef: { driver: 'claudeAgent', nativeId, strength: 'strong' } }],
    },
  })
  test('is the one whose agent conversation has one of the ids It knows the conversation by', () => {
    const id = '0873de1e-dec0-4e35-840e-b2f9cf0e0378'
    expect(holderIn(snapshot(id), 'thread-a', [id])).toBe('thread-a')
    expect(holderIn(snapshot(id), 'thread-a', ['11111111-2222-4333-8444-555555555555', id])).toBe('thread-a')
    expect(holderIn(snapshot(id), 'thread-a', ['11111111-2222-4333-8444-555555555555'])).toBeUndefined()
    expect(holderIn(snapshot(id), 'thread-a', [])).toBeUndefined()
  })
  test('and is the thread a snapshot names as the conversation’s own, as a Codex thread names a thread forked from it, whether or not T3 Code lists that thread', () => {
    const id = '01a1ac6b-5b8c-7b13-a6f2-6f0c3a2d9e11'
    const of = (appThreadId: string) => ({
      projection: {
        providerThreads: [
          { id: 'provider-thread:…', driver: 'codex', appThreadId, ownerNodeId: null, nativeThreadRef: { driver: 'codex', nativeId: id, strength: 'strong' } },
        ],
      },
    })
    const forked = `thread:provider:codex:native-thread:${id}`
    // The parent's snapshot names the forked thread's conversation: it is the forked thread's, and is never taken for the parent's, nor for no thread's
    expect(holderIn(of(forked), 'parent-thread', [id])).toBe(forked)
    expect(holderIn(of(forked), forked, [id])).toBe(forked)
  })
  test('and is not told from anything that is not what T3 Code says of a thread', () => {
    for (const not of [
      null,
      undefined,
      'a thread',
      {},
      { projection: {} },
      { projection: { providerThreads: 'none' } },
      { projection: { providerThreads: [null, {}, { nativeThreadRef: null }] } },
      snapshot(7),
    ])
      expect(holderIn(not, 'thread-a', ['7', 'undefined', 'null'])).toBeUndefined()
  })
})

describe('the ids a message is put to a thread under', () => {
  test('are the same each time the same message is sent to the same thread, so T3 Code lets it land once', () => {
    const first = sendIds('thread-a', 'line click-1 click-2', 0)
    expect(sendIds('thread-a', 'line click-1 click-2', 0)).toEqual(first)
    expect(first.commandId).not.toBe(first.messageId)
    for (const id of Object.values(first)) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    // Another message, another thread, or a sending after T3 Code refused, is another command
    for (const other of [
      sendIds('thread-a', 'line click-1', 0),
      sendIds('thread-a', 'mark click-1 click-2', 0),
      sendIds('thread-b', 'line click-1 click-2', 0),
      sendIds('thread-a', 'line click-1 click-2', 1),
    ])
      expect(other.commandId).not.toBe(first.commandId)
  })
  test('go on from the number a message had before this program began', () => {
    const what = `line click-${Math.random()}`
    refusedBefore(what, 2)
    expect(timesRefused(what)).toBe(2)
    sendEnded(what, 'refused')
    refusedBefore(what, 1)
    expect(timesRefused(what)).toBe(3)
  })
  test('change once T3 Code has refused the message, and not where its answer was never heard', () => {
    const what = `line click-${Math.random()}`
    expect(timesRefused(what)).toBe(0)
    // T3 Code took longer than It waits, or the connection closed: it may have the message, so the same ids go again
    sendEnded(what, 'unanswered')
    expect(timesRefused(what)).toBe(0)
    expect(wentUnanswered(what)).toBe(true)
    // Refused, T3 Code would refuse those ids again, so new ones go
    sendEnded(what, 'refused')
    sendEnded(what, 'unanswered')
    sendEnded(what, 'refused')
    expect(timesRefused(what)).toBe(2)
    // Taken, nothing is owed for it
    sendEnded(what, 'taken')
    expect(timesRefused(what)).toBe(0)
    expect(wentUnanswered(what)).toBe(false)
  })
})

/**
 * What T3 Code says of a thread that has run Claude Code and then Codex, as its snapshot of the
 * thread has it: each conversation the thread ran, by the id its agent app gave it, and the one
 * it runs now.
 */
function switched(
  thread: string,
  conversations: { provider: string; driver: string; nativeId: string | null; owner?: string; of?: string; strength?: string }[],
  active: string | null,
) {
  return {
    projection: {
      thread: { id: thread, activeProviderThreadId: active },
      providerThreads: conversations.map((c) => ({
        id: c.provider,
        driver: c.driver,
        providerInstanceId: c.driver,
        appThreadId: c.of ?? thread,
        ownerNodeId: c.owner ?? null,
        nativeThreadRef: { driver: c.driver, nativeId: c.nativeId, strength: c.strength ?? 'strong' },
      })),
    },
  }
}

describe('the conversations a thread has run', () => {
  const claude = { provider: 'provider-thread:claude', driver: 'claudeAgent', nativeId: 'claude-conversation' }
  const codex = { provider: 'provider-thread:codex', driver: 'codex', nativeId: 'codex-conversation' }
  test('are the one it runs now, and those it ran before it was switched to another agent app', () => {
    expect(conversationsOf(switched('thread-a', [claude, codex], codex.provider), 'thread-a')).toEqual({
      now: { harness: 'codex', id: 'codex-conversation' },
      before: [{ harness: 'claude-code', id: 'claude-conversation' }],
    })
    // Switched back, the first is the one it runs, and the second is one it ran
    expect(conversationsOf(switched('thread-a', [claude, codex], claude.provider), 'thread-a')).toEqual({
      now: { harness: 'claude-code', id: 'claude-conversation' },
      before: [{ harness: 'codex', id: 'codex-conversation' }],
    })
  })
  test('are only the thread’s own: not a helper’s that one of its turns started, not another thread’s, and none whose id or agent app It cannot be sure of', () => {
    const others = [
      // A helper that a turn of the thread started has a conversation of its own
      { provider: 'provider-thread:helper', driver: 'codex', nativeId: 'helper-conversation', owner: 'node-1' },
      { provider: 'provider-thread:elsewhere', driver: 'claudeAgent', nativeId: 'another-threads-conversation', of: 'thread-b' },
      // One T3 Code has not yet been told the id of, one it only guessed, and one of an agent app It does not know
      { provider: 'provider-thread:pending', driver: 'claudeAgent', nativeId: null },
      { provider: 'provider-thread:weak', driver: 'claudeAgent', nativeId: 'a-guess', strength: 'weak' },
      { provider: 'provider-thread:opencode', driver: 'opencode', nativeId: 'opencode-conversation' },
      { provider: 'provider-thread:odd', driver: 'constructor', nativeId: 'odd-conversation' },
    ]
    expect(conversationsOf(switched('thread-a', [claude, ...others, codex], codex.provider), 'thread-a')).toEqual({
      now: { harness: 'codex', id: 'codex-conversation' },
      before: [{ harness: 'claude-code', id: 'claude-conversation' }],
    })
    // Where the thread runs one of those now, it runs none It knows
    for (const active of others) expect(conversationsOf(switched('thread-a', [claude, ...others], active.provider), 'thread-a').now).toBeNull()
    expect(conversationsOf(switched('thread-a', [claude, codex], null), 'thread-a').now).toBeNull()
  })
  test('are none of what T3 Code says of another thread, or of anything that is not what it says of a thread', () => {
    expect(conversationsOf(switched('thread-b', [claude, codex], codex.provider), 'thread-a')).toEqual({ now: null, before: [] })
    for (const not of [null, undefined, 'a thread', {}, { projection: {} }, { projection: { thread: { id: 'thread-a' }, providerThreads: 'none' } }])
      expect(conversationsOf(not, 'thread-a')).toEqual({ now: null, before: [] })
  })
})

// T3 Code's own command, which issues the session, and its server are stood in for: what is
// tried is what It makes of the answers
describe.skipIf(process.platform === 'win32')('the thread that runs a conversation that is heard from, asked of a server', () => {
  async function server(listed: Record<string, unknown>[], snapshots: Record<string, unknown>) {
    const folder = mkdtempSync(path.join(scratch, 'heard-'))
    const program = path.join(folder, 't3')
    writeFileSync(program, '#!/bin/sh\necho \'{"token":"a-session"}\'\n')
    chmodSync(program, 0o755)
    const read: string[] = []
    let listings = 0
    /** What an answer waits for before it is given, by the thread it is of, and `shell` for the listing. */
    const until = new Map<string, Promise<void>>()
    const answers = http.createServer(async (req, res) => {
      const json = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
      if (req.url === '/api/orchestration/shell') {
        listings++
        await until.get('shell')
        return json(200, { projects: [{ id: 'site', workspaceRoot: '/work/site' }], threads: listed })
      }
      const id = decodeURIComponent(/^\/api\/orchestration\/threads\/([^/]+)\/bounded$/.exec(req.url ?? '')?.[1] ?? '')
      read.push(id)
      await until.get(id)
      return id in snapshots ? json(200, snapshots[id]) : json(404, {})
    })
    await new Promise<void>((r) => answers.listen(0, '127.0.0.1', r))
    return {
      t3: { origin: `http://127.0.0.1:${(answers.address() as AddressInfo).port}`, home: folder, command: [program] },
      program,
      read,
      until,
      /** How many times the threads were listed. */
      asked: () => listings,
      close: () => {
        answers.closeAllConnections()
        answers.close()
      },
    }
  }
  const claude = { provider: 'provider-thread:claude', driver: 'claudeAgent', nativeId: 'claude-conversation' }
  const codex = { provider: 'provider-thread:codex', driver: 'codex', nativeId: 'codex-conversation' }
  const neighbour = { provider: 'provider-thread:neighbour', driver: 'codex', nativeId: 'neighbour-conversation' }
  const recently = () => new Date(Date.now() - 60_000).toISOString()

  test('is the thread that runs it now, with what that thread ran before, and never a neighbour in the same folder', async () => {
    const found = await server(
      [
        // In the same folder, running Codex, and changed last: read first, and not the one
        { id: 'neighbour', projectId: 'site', providerInstanceId: 'codex', activeRunId: 'run-9', updatedAt: recently() },
        { id: 'switched', projectId: 'site', providerInstanceId: 'codex', activeRunId: 'run-2', updatedAt: new Date(Date.now() - 120_000).toISOString() },
      ],
      {
        // The neighbour once ran a conversation too, which is its own and not the switched thread's
        neighbour: switched(
          'neighbour',
          [{ ...claude, provider: 'provider-thread:neighbours-claude', nativeId: 'neighbours-claude' }, neighbour],
          neighbour.provider,
        ),
        switched: switched('switched', [claude, codex], codex.provider),
      },
    )
    try {
      expect(await t3Running(found.t3, { harness: 'codex', ids: ['codex-conversation'], cwd: '/work/site' })).toEqual({
        thread: 'switched',
        before: [{ harness: 'claude-code', id: 'claude-conversation' }],
      })
      expect(await t3Running(found.t3, { harness: 'codex', ids: ['neighbour-conversation'], cwd: '/work/site' })).toEqual({
        thread: 'neighbour',
        before: [{ harness: 'claude-code', id: 'neighbours-claude' }],
      })
      // A conversation the thread ran before is not one it runs now: nothing is found for it
      expect(await t3Running(found.t3, { harness: 'claude-code', ids: ['claude-conversation'], cwd: '/work/site' })).toBeUndefined()
      // Nor for one with the same id under another agent app
      expect(await t3Running(found.t3, { harness: 'claude-code', ids: ['codex-conversation'], cwd: '/work/site' })).toBeUndefined()
    } finally {
      found.close()
    }
  })

  test('is asked of the thread It knows the conversation is in, and otherwise only of a few threads that are running or changed lately', async () => {
    const quiet = Array.from({ length: 20 }, (_, i) => ({
      id: `quiet-${i}`,
      projectId: 'site',
      providerInstanceId: 'codex',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }))
    const lively = Array.from({ length: 20 }, (_, i) => ({ id: `lively-${i}`, projectId: 'site', providerInstanceId: 'codex', updatedAt: recently() }))
    const snapshots = Object.fromEntries([...quiet, ...lively].map((t) => [t.id, switched(t.id, [{ ...codex, nativeId: `other-${t.id}` }], codex.provider)]))
    snapshots['quiet-3'] = switched('quiet-3', [claude, codex], codex.provider)
    const found = await server([...quiet, ...lively], snapshots)
    try {
      // A quiet thread is not looked into, and no more than eight of the lively ones are
      expect(await t3Running(found.t3, { harness: 'codex', ids: ['codex-conversation'], cwd: '/work/site' })).toBeUndefined()
      expect(found.read).toHaveLength(8)
      expect(found.read.every((id) => id.startsWith('lively-'))).toBe(true)
      // The thread It already knows of is the one read, and only that one
      found.read.length = 0
      expect(await t3Running(found.t3, { harness: 'codex', ids: ['an-id-it-has-since', 'codex-conversation'] }, 'quiet-3')).toEqual({
        thread: 'quiet-3',
        before: [{ harness: 'claude-code', id: 'claude-conversation' }],
      })
      expect(found.read).toEqual(['quiet-3'])
      // And a thread that cannot be read says nothing
      expect(await t3Running(found.t3, { harness: 'codex', ids: ['codex-conversation'] }, 'gone')).toBeUndefined()
    } finally {
      found.close()
    }
  })

  test('is asked for dozens of conversations heard from at one moment as for one of them, and again a moment later', async () => {
    // Each changed a second before the last, so that the eight that are looked into are the same ones every time
    const changedAt = (i: number) => new Date(Date.now() - 60_000 - i * 1000).toISOString()
    const lively = Array.from({ length: 20 }, (_, i) => ({ id: `lively-${i}`, projectId: 'site', providerInstanceId: 'codex', updatedAt: changedAt(i) }))
    const snapshots = Object.fromEntries(lively.map((t) => [t.id, switched(t.id, [{ ...codex, nativeId: `other-${t.id}` }], codex.provider)]))
    const listing: Record<string, unknown>[] = [...lively]
    const found = await server(listing, snapshots)
    // Time passes only where the test says so: on a busy machine the looks themselves may take longer than an answer is kept
    let clock = performance.now()
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    try {
      const said = t3Said()
      const look = (id: string) => t3Running(found.t3, { harness: 'codex', ids: [id], cwd: '/work/site' }, undefined, undefined, said)
      expect(await Promise.all(Array.from({ length: 40 }, (_, n) => look(`in-no-thread-${n}`)))).toEqual(Array.from({ length: 40 }, () => undefined))
      expect([found.asked(), found.read.length, new Set(found.read).size]).toEqual([1, 8, 8])
      // Each still finds its own thread by what was said to all of them
      const theirs = found.read[0]!
      expect(await look(`other-${theirs}`)).toEqual({ thread: theirs, before: [] })
      expect([found.asked(), found.read.length]).toEqual([1, 8])

      // A while later the threads are listed again, and one that has not changed since it was read is not read again
      clock += 20_000
      found.read.length = 0
      expect(await look('in-no-thread-0')).toBeUndefined()
      expect([found.asked(), found.read]).toEqual([2, []])
      // One that has changed is, and so is one that is in the middle of a run, whatever is said of when it changed
      clock += 20_000
      const [changed, running] = lively.filter((t) => t.id !== theirs && snapshots[t.id]).slice(0, 2)
      Object.assign(changed!, { updatedAt: new Date().toISOString() })
      Object.assign(running!, { activeRunId: 'run-1' })
      snapshots[changed!.id] = switched(changed!.id, [codex], codex.provider)
      expect(await look('codex-conversation')).toEqual({ thread: changed!.id, before: [] })
      expect(found.read).toContain(changed!.id)
      clock += 20_000
      found.read.length = 0
      snapshots[running!.id] = switched(running!.id, [{ ...codex, nativeId: 'begun-since' }], codex.provider)
      expect(await look('begun-since')).toEqual({ thread: running!.id, before: [] })
      expect(found.read).toEqual([running!.id])
    } finally {
      vi.mocked(performance.now).mockRestore()
      found.close()
    }
  })

  test.each(['shell', 'its-thread'])(
    'is found by a look that has time left, though the look that asked T3 Code first for what both wait for (%s) has given up',
    async (slow) => {
      const listed = [{ id: 'its-thread', projectId: 'site', providerInstanceId: 'codex', activeRunId: 'run-1', updatedAt: recently() }]
      const found = await server(listed, { 'its-thread': switched('its-thread', [codex], codex.provider) })
      let answer = () => {}
      found.until.set(
        slow,
        new Promise((resolve) => {
          answer = resolve
        }),
      )
      try {
        const said = t3Said()
        const first = new AbortController()
        const look = (id: string, signal?: AbortSignal) => t3Running(found.t3, { harness: 'codex', ids: [id], cwd: '/work/site' }, undefined, signal, said)
        const gaveUp = look('in-no-thread', first.signal)
        await vi.waitFor(() => expect(slow === 'shell' ? found.asked() : found.read.length).toBe(1), { timeout: 5000 })
        const waiting = look('codex-conversation')
        first.abort()
        // The first waits no longer than its own time, whatever T3 Code still has to say
        expect(await gaveUp).toBeUndefined()
        answer()
        expect(await waiting).toEqual({ thread: 'its-thread', before: [] })
        // And both were asked for once
        expect([found.asked(), found.read.length]).toEqual([1, 1])
      } finally {
        answer()
        found.close()
      }
    },
  )

  test('is read again while T3 Code names no conversation of the thread, though it says that the thread has not changed', async () => {
    const listed = [{ id: 'its-thread', projectId: 'site', providerInstanceId: 'codex', updatedAt: recently() }]
    const snapshots: Record<string, unknown> = { 'its-thread': switched('its-thread', [], codex.provider) }
    const found = await server(listed, snapshots)
    let clock = performance.now()
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    try {
      const said = t3Said()
      const look = () => t3Running(found.t3, { harness: 'codex', ids: ['codex-conversation'], cwd: '/work/site' }, undefined, undefined, said)
      expect(await look()).toBeUndefined()
      snapshots['its-thread'] = switched('its-thread', [codex], codex.provider)
      clock += 20_000
      expect(await look()).toEqual({ thread: 'its-thread', before: [] })
    } finally {
      vi.mocked(performance.now).mockRestore()
      found.close()
    }
  })

  test('is asked again at the next look where T3 Code did not answer, or where another T3 Code runs here by then', async () => {
    const listed = [{ id: 'its-thread', projectId: 'site', providerInstanceId: 'codex', activeRunId: 'run-1', updatedAt: recently() }]
    const snapshots: Record<string, unknown> = {}
    const found = await server(listed, snapshots)
    const other = await server(listed, { 'its-thread': switched('its-thread', [claude], claude.provider) })
    try {
      const said = t3Said()
      const look = (t3 = found.t3) => t3Running(t3, { harness: 'codex', ids: ['codex-conversation'], cwd: '/work/site' }, undefined, undefined, said)
      expect(await look()).toBeUndefined()
      snapshots['its-thread'] = switched('its-thread', [codex], codex.provider)
      expect(await look()).toEqual({ thread: 'its-thread', before: [] })
      expect(await look(other.t3)).toBeUndefined()
      expect(other.read).toEqual(['its-thread'])
    } finally {
      found.close()
      other.close()
    }
  })

  test('is told only by the T3 Code that a look asked, though one before it still waits for the T3 Code that ran here until then', async () => {
    const listed = [{ id: 'its-thread', projectId: 'site', providerInstanceId: 'codex', updatedAt: recently() }]
    const before = await server(listed, { 'its-thread': switched('its-thread', [codex], codex.provider) })
    const now = await server(listed, { 'its-thread': switched('its-thread', [claude], claude.provider) })
    const answers: (() => void)[] = []
    for (const each of [before, now]) each.until.set('shell', new Promise((resolve) => answers.push(resolve)))
    try {
      const said = t3Said()
      const look = (t3: T3) => t3Running(t3, { harness: 'codex', ids: ['codex-conversation'], cwd: '/work/site' }, undefined, undefined, said)
      const first = look(before.t3)
      await vi.waitFor(() => expect(before.asked()).toBe(1), { timeout: 5000 })
      const second = look(now.t3)
      await vi.waitFor(() => expect(now.asked()).toBe(1), { timeout: 5000 })
      answers[0]!()
      expect(await first).toEqual({ thread: 'its-thread', before: [] })
      answers[1]!()
      expect(await second).toBeUndefined()
      expect(now.read).toEqual(['its-thread'])
    } finally {
      for (const answer of answers) answer()
      before.close()
      now.close()
    }
  })

  test('asked by a conversation that runs a command now, is found among the threads that are running, however many quiet threads there are', async () => {
    const quiet = Array.from({ length: 1200 }, (_, i) => ({
      id: `quiet-${i}`,
      projectId: 'site',
      providerInstanceId: 'claudeAgent',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }))
    const lively = Array.from({ length: 14 }, (_, i) => ({ id: `lively-${i}`, projectId: 'site', providerInstanceId: 'codex', updatedAt: recently() }))
    const running = { id: 'running', projectId: 'site', providerInstanceId: 'claudeAgent', activeRunId: 'run-1', updatedAt: '2026-01-01T00:00:00.000Z' }
    const snapshots = Object.fromEntries(
      [...quiet, ...lively].map((t) => [
        t.id,
        switched(t.id, [{ ...codex, provider: `provider-thread:${t.id}`, nativeId: `other-${t.id}` }], `provider-thread:${t.id}`),
      ]),
    )
    snapshots.running = switched('running', [claude], claude.provider)
    const found = await server([...quiet, ...lively, running], snapshots)
    try {
      expect(await t3RunsNow(found.t3, { harness: 'claude-code', ids: ['claude-conversation'], cwd: '/work/site' })).toEqual({
        status: 'found',
        thread: 'running',
      })
      // The thread in the middle of a run is read first, being the likeliest, and no quiet one at all
      expect(found.read[0]).toBe('running')
      expect(found.read.every((id) => !id.startsWith('quiet-'))).toBe(true)
      // One that no running thread runs is in none, once every running thread was read, and still no quiet one is
      found.read.length = 0
      expect(await t3RunsNow(found.t3, { harness: 'claude-code', ids: ['a-terminal-conversation'], cwd: '/work/site' })).toEqual({ status: 'none' })
      expect(new Set(found.read)).toEqual(new Set(['running', ...lively.map((t) => t.id)]))
    } finally {
      found.close()
    }
  })

  test('of the one thread a command names, says yes only where T3 Code’s snapshot of that very thread says it runs this conversation now', async () => {
    const delegated = 'thread:delegated-task:command%3Amcp%3Aafd77451'
    const found = await server([], {
      'mcp:mine': switched('mcp:mine', [claude, codex], codex.provider),
      neighbour: switched('neighbour', [neighbour], neighbour.provider),
      [delegated]: switched(delegated, [codex], codex.provider),
      // Archived, or deleted, it runs nothing, whatever its snapshot names
      archived: {
        projection: {
          ...switched('archived', [codex], codex.provider).projection,
          thread: { id: 'archived', activeProviderThreadId: codex.provider, archivedAt: '2026-11-01T00:00:00.000Z' },
        },
      },
      deleted: {
        projection: {
          ...switched('deleted', [codex], codex.provider).projection,
          thread: { id: 'deleted', activeProviderThreadId: codex.provider, deletedAt: '2026-11-01T00:00:00.000Z' },
        },
      },
      // A snapshot that is of another thread than the one asked for says nothing of this one
      'asked-for': switched('another', [codex], codex.provider),
    })
    const of = { harness: 'codex', ids: ['an-id-it-has-since', 'codex-conversation'] }
    try {
      expect(await t3RunsIn(found.t3, 'mcp:mine', of)).toBe(true)
      // Read by its own name, however T3 Code writes it, and that thread alone: the threads are not listed
      expect(await t3RunsIn(found.t3, delegated, of)).toBe(true)
      expect(found.read).toEqual(['mcp:mine', delegated])
      // Another conversation's thread, a conversation the thread ran before, the same id under another app
      expect(await t3RunsIn(found.t3, 'neighbour', of)).toBe(false)
      expect(await t3RunsIn(found.t3, 'mcp:mine', { harness: 'claude-code', ids: ['claude-conversation'] })).toBe(false)
      expect(await t3RunsIn(found.t3, 'mcp:mine', { harness: 'claude-code', ids: ['codex-conversation'] })).toBe(false)
      for (const thread of ['archived', 'deleted', 'asked-for', 'no-such-thread', '']) expect(await t3RunsIn(found.t3, thread, of)).toBe(false)
      // Nor where T3 Code cannot be asked at all
      expect(await t3RunsIn({ origin: 'http://127.0.0.1:1', home: scratch, command: [found.program] }, 'mcp:mine', of)).toBe(false)
    } finally {
      found.close()
    }
  })

  test('of one thread, says whether it is running a turn as T3 Code’s snapshot of that very thread says, and nothing where that cannot be read', async () => {
    const runs = (id: string, ...statuses: unknown[]) => ({
      projection: { ...switched(id, [codex], codex.provider).projection, runs: statuses.map((status, i) => ({ id: `run-${i}`, ordinal: i, status })) },
    })
    const found = await server([], {
      idle: runs('idle', 'completed', 'interrupted', 'failed', 'cancelled', 'rolled_back'),
      new: runs('new'),
      running: runs('running', 'completed', 'running'),
      // A run that waits for the person to answer, or one about to start, is a turn that is not over
      waiting: runs('waiting', 'completed', 'waiting'),
      queued: runs('queued', 'queued'),
      // And so is one in a state It does not know
      strange: runs('strange', 'completed', 'resting'),
      'asked-for': runs('another', 'completed'),
      'no-runs': switched('no-runs', [codex], codex.provider),
    })
    try {
      expect(await t3TurnRunning(found.t3, 'idle')).toBe(false)
      expect(await t3TurnRunning(found.t3, 'new')).toBe(false)
      for (const thread of ['running', 'waiting', 'queued', 'strange']) expect(await t3TurnRunning(found.t3, thread)).toBe(true)
      // A snapshot of another thread, one that says nothing of runs, a thread that is not there, and no thread at all
      for (const thread of ['asked-for', 'no-runs', 'no-such-thread', '']) expect(await t3TurnRunning(found.t3, thread)).toBeUndefined()
      expect(found.read).not.toContain('')
      expect(await t3TurnRunning({ origin: 'http://127.0.0.1:1', home: scratch, command: [found.program] }, 'idle')).toBeUndefined()
    } finally {
      found.close()
    }
    for (const not of [null, undefined, 'a thread', {}, { projection: {} }, { projection: { thread: { id: 'idle' }, runs: 'none' } }])
      expect(turnRunningIn(not, 'idle')).toBeUndefined()
  })

  test('says it does not know where a running thread could not be read, where more threads are running than it reads, or where T3 Code cannot be asked', async () => {
    const lively = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `lively-${i}`, projectId: 'site', providerInstanceId: 'codex', updatedAt: recently() }))
    const of = { harness: 'claude-code', ids: ['claude-conversation'], cwd: '/work/site' }
    const other = (id: string) => switched(id, [{ ...codex, provider: `provider-thread:${id}`, nativeId: `other-${id}` }], `provider-thread:${id}`)
    // One of three could not be read: it may be the one
    const unread = await server(lively(3), { 'lively-0': other('lively-0'), 'lively-2': other('lively-2') })
    try {
      expect(await t3RunsNow(unread.t3, of)).toEqual({ status: 'unknown' })
    } finally {
      unread.close()
    }
    // More running than are read, none of those read being the one
    const many = lively(30)
    const crowded = await server(many, Object.fromEntries(many.map((t) => [t.id, other(t.id)])))
    try {
      expect(await t3RunsNow(crowded.t3, of)).toEqual({ status: 'unknown' })
      expect(crowded.read).toHaveLength(24)
    } finally {
      crowded.close()
    }
    // A server that is not there
    expect(await t3RunsNow({ origin: 'http://127.0.0.1:1', home: scratch, command: [unread.program] }, of)).toEqual({ status: 'unknown' })
  })
})

describe.skipIf(process.platform === 'win32')('whether a message stands in its thread', () => {
  test('is told by the id it was sent under, and is not known where T3 Code shows only the latest of the thread, or cannot say', async () => {
    const folder = mkdtempSync(path.join(scratch, 'stands-'))
    const program = path.join(folder, 't3')
    writeFileSync(program, '#!/bin/sh\necho \'{"token":"a-session"}\'\n')
    chmodSync(program, 0o755)
    let answer: unknown = {}
    let status = 200
    const answers = http.createServer((_req, res) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer)))
    await new Promise<void>((r) => answers.listen(0, '127.0.0.1', r))
    const t3 = { origin: `http://127.0.0.1:${(answers.address() as AddressInfo).port}`, home: folder, command: [program] }
    const has = (refused = 0) => t3HasMessage(t3, 'thread-a', 'line click-1', refused)
    try {
      const sent = { id: sendIds('thread-a', 'line click-1', 0).messageId }
      answer = { projection: { messages: [{ id: 'another' }, null, sent] }, hasMoreHistory: true }
      expect(await has()).toBe(true)
      expect(await has(1)).toBeUndefined()
      answer = { projection: { messages: [sent] }, hasMoreHistory: false }
      expect(await has(1)).toBe(false)
      for (answer of [{}, [], { projection: { messages: 'none' } }]) expect(await has()).toBeUndefined()
      status = 503
      expect(await has()).toBeUndefined()
    } finally {
      answers.closeAllConnections()
      answers.close()
    }
  })
})

describe.skipIf(process.platform === 'win32')('which thread holds a conversation, asked of a server', () => {
  /** A server that lists threads and answers with a native id (of the thread's own, or of the thread it names), an HTTP status, or no answer. */
  async function server(
    threads: Record<string, string | number | null | { nativeId: string; appThreadId: string }>,
    listed?: { id: string; worktreePath?: string; providerInstanceId?: string; updatedAt?: string; archivedAt?: string; deletedAt?: string }[],
    shellStatus = 200,
  ) {
    const folder = mkdtempSync(path.join(scratch, 'asked-'))
    const program = path.join(folder, 't3')
    writeFileSync(program, '#!/bin/sh\necho \'{"token":"a-session"}\'\n')
    chmodSync(program, 0o755)
    const read: string[] = []
    let listings = 0
    const answers = http.createServer((req, res) => {
      const json = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
      if (req.url === '/api/orchestration/shell') {
        listings++
        return json(shellStatus, { projects: [], threads: listed ?? Object.keys(threads).map((id) => ({ id })) })
      }
      const id = decodeURIComponent(/^\/api\/orchestration\/threads\/([^/]+)\/bounded$/.exec(req.url ?? '')?.[1] ?? '')
      read.push(id)
      const said = threads[id]
      if (said === null) return
      if (typeof said === 'number') return json(said, {})
      if (typeof said === 'object')
        return json(200, { projection: { providerThreads: [{ appThreadId: said.appThreadId, nativeThreadRef: { nativeId: said.nativeId } }] } })
      return json(200, { projection: { providerThreads: [{ nativeThreadRef: { nativeId: said } }] } })
    })
    await new Promise<void>((r) => answers.listen(0, '127.0.0.1', r))
    return {
      t3: { origin: `http://127.0.0.1:${(answers.address() as AddressInfo).port}`, home: folder, command: [program] },
      program,
      read,
      listings: () => listings,
      close: () => {
        answers.closeAllConnections()
        answers.close()
      },
    }
  }
  const of = { harness: 'codex', ids: ['conversation-1'] }

  const progress = t3Search

  test('finds the conversation in the thread a snapshot names as its own, though T3 Code no longer lists that thread, and never says no thread holds it', async () => {
    // A Codex thread's snapshot names the conversation of a thread forked from it, which was archived since
    const found = await server({ 'parent-thread': { nativeId: 'conversation-1', appThreadId: 'archived-fork' } })
    try {
      expect(await t3ThreadOf(found.t3, { ...of, cwd: '/work/site' }, progress())).toEqual({ status: 'found', thread: 'archived-fork' })
    } finally {
      found.close()
    }
  })

  test('reaches an older match beyond two batches even when newer threads have similar folders and one cannot be read', async () => {
    const threads: Record<string, string | number> = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`thread-${i}`, `other-${i}`]))
    threads['thread-0'] = 503
    threads['thread-52'] = 'conversation-1'
    const listed = Object.keys(threads).map((id, i) => ({
      id,
      worktreePath: '/work/site',
      providerInstanceId: 'codex',
      updatedAt: new Date(10_000 - i).toISOString(),
    }))
    const found = await server(threads, listed)
    const search = progress()
    try {
      expect(await t3ThreadOf(found.t3, { ...of, cwd: '/work/site/pages' }, search)).toEqual({ status: 'incomplete', progressed: true, near: false })
      expect(found.read).toHaveLength(24)
      // A thread added meanwhile waits for the next search; these passes keep one listing.
      listed.unshift({ id: 'new-thread', worktreePath: '/work/site', providerInstanceId: 'codex', updatedAt: new Date(20_000).toISOString() })
      threads['new-thread'] = 'another'
      expect(await t3ThreadOf(found.t3, { ...of, cwd: '/work/site/pages' }, search)).toEqual({ status: 'incomplete', progressed: true, near: false })
      expect(found.read).toHaveLength(48)
      expect(await t3ThreadOf(found.t3, { ...of, cwd: '/work/site/pages' }, search)).toEqual({ status: 'found', thread: 'thread-52' })
      expect(found.read.filter((id) => id === 'thread-0')).toHaveLength(1)
      expect(found.listings()).toBe(1)
    } finally {
      found.close()
    }
  })

  /**
   * A busy workspace: so many threads of Codex in the conversation's own folder, the newest
   * first, and behind them newer threads of Claude Code in that folder and of Codex in a folder
   * whose name the conversation's folder begins with, each of which has another conversation.
   */
  const workspace = (count: number) => {
    const threads: Record<string, string | number | null> = {}
    const listed: { id: string; worktreePath: string; providerInstanceId: string; updatedAt: string; archivedAt?: string; deletedAt?: string }[] = []
    const add = (id: string, worktreePath: string, providerInstanceId: string, at: number) => {
      threads[id] = `other-${id}`
      listed.push({ id, worktreePath, providerInstanceId, updatedAt: new Date(Date.UTC(2026, 9, 1) + at * 1000).toISOString() })
    }
    for (let i = 0; i < count; i++) add(`thread-${i}`, '/work/site', 'codex', -i)
    for (let i = 0; i < 40; i++) add(`claude-${i}`, '/work/site', 'claudeAgent', 1000 - i)
    for (let i = 0; i < 40; i++) add(`sibling-${i}`, '/work/sit', 'codex', 2000 - i)
    return { threads, listed, ranked: (n: number) => Array.from({ length: n }, (_, i) => `thread-${i}`) }
  }
  const inSite = { ...of, cwd: '/work/site/pages' }
  /**
   * What was read, the likeliest first: a search reads a few threads at once, and in which order
   * those few reach the server is not the search's to say.
   */
  const byRank = (ids: readonly string[]) => [...ids].sort((a, b) => Number(a.split('-')[1]) - Number(b.split('-')[1]))
  /** Whether a pass that found its thread read only threads of the batch it was found in, that one among them. */
  const foundAmong = (read: readonly string[], batch: readonly string[], thread: string) => read.includes(thread) && read.every((id) => batch.includes(id))
  /** One search of its passes, until it says something other than that it has more to do. */
  const searched = async (t3: { origin: string; home: string; command: string[] }, search: T3Search) => {
    for (;;) {
      const result = await t3ThreadOf(t3, inSite, search)
      if (result.status !== 'incomplete') return result
    }
  }

  test('reaches a match far beyond what one search reads, among threads of the same folder and agent app, as each search goes on from the last', async () => {
    const { threads, listed, ranked } = workspace(300)
    threads['thread-250'] = 'conversation-1'
    const found = await server(threads, listed)
    const search = progress()
    try {
      expect(await searched(found.t3, search)).toEqual({ status: 'limited', near: false })
      expect(byRank(found.read)).toEqual(ranked(96))
      // Between its searches it holds only the threads it has read, and not the listing
      expect(t3Held(search)).toBe(96)
      expect(await searched(found.t3, search)).toEqual({ status: 'limited', near: false })
      expect(byRank(found.read)).toEqual(ranked(192))
      expect(t3Held(search)).toBe(192)
      expect(await searched(found.t3, search)).toEqual({ status: 'found', thread: 'thread-250' })
      // Every thread was read once, the likeliest first, four at a time, and each search had a listing of its own
      expect(byRank(found.read).slice(0, 248)).toEqual(ranked(248))
      expect(foundAmong(found.read.slice(248), ranked(252).slice(248), 'thread-250')).toBe(true)
      expect(found.listings()).toBe(3)
    } finally {
      found.close()
    }
  })

  test('a thread that cannot be read in the middle of a search is tried again by the next search, and is not taken for one without the conversation', async () => {
    const { threads, listed, ranked } = workspace(150)
    threads['thread-50'] = 503
    const found = await server(threads, listed)
    const search = progress()
    try {
      expect(await searched(found.t3, search)).toEqual({ status: 'limited', near: false })
      // It went behind the others of its search, which used its reads on them
      expect(byRank(found.read)).toEqual(ranked(96))
      threads['thread-50'] = 'conversation-1'
      expect(await t3ThreadOf(found.t3, inSite, search)).toEqual({ status: 'found', thread: 'thread-50' })
      // The next search read it first, with the next few after the last search's threads
      expect(foundAmong(found.read.slice(96), ['thread-50', 'thread-96', 'thread-97', 'thread-98'], 'thread-50')).toBe(true)
    } finally {
      found.close()
    }
  })

  test('a pass that runs out of time keeps its place, and the next search goes on from where the last one stopped', async () => {
    const { threads, listed, ranked } = workspace(130)
    // T3 Code does not answer for this thread until the first pass has run out of time
    threads['thread-10'] = null
    threads['thread-120'] = 'conversation-1'
    const found = await server(threads, listed)
    const search = progress()
    try {
      expect(await t3ThreadOf(found.t3, inSite, search, AbortSignal.timeout(1000))).toEqual({ status: 'incomplete', progressed: true, near: false })
      // Read four at a time: the pass stopped with the batch that thread was in
      expect(byRank(found.read)).toEqual(ranked(12))
      threads['thread-10'] = 'other-thread-10'
      expect(await searched(found.t3, search)).toEqual({ status: 'limited', near: false })
      expect(byRank(found.read)).toEqual(ranked(96))
      expect(await searched(found.t3, search)).toEqual({ status: 'found', thread: 'thread-120' })
      // The next search began with the thread that had not answered, and then went on past the first search's threads
      expect(found.read.slice(96, 100)).toContain('thread-10')
      expect(byRank(found.read.slice(96)).slice(0, 24)).toEqual(['thread-10', ...ranked(119).slice(96)])
      expect(foundAmong(found.read.slice(120), ranked(123).slice(119), 'thread-120')).toBe(true)
      expect(found.listings()).toBe(2)
    } finally {
      found.close()
    }
  })

  test('says that no thread holds the conversation only once every active thread was read, over as many searches as that takes', async () => {
    const { threads, listed, ranked } = workspace(200)
    listed.push({
      id: 'archived',
      worktreePath: '/work/site',
      providerInstanceId: 'codex',
      updatedAt: '2026-10-02T00:00:00Z',
      archivedAt: '2026-10-02T00:00:00Z',
    })
    listed.push({
      id: 'deleted',
      worktreePath: '/work/site',
      providerInstanceId: 'codex',
      updatedAt: '2026-10-02T00:00:00Z',
      deletedAt: '2026-10-02T00:00:00Z',
    })
    threads.archived = threads.deleted = 'conversation-1'
    threads['thread-150'] = 503
    const found = await server(threads, listed)
    const search = progress()
    try {
      expect(await searched(found.t3, search)).toEqual({ status: 'limited', near: false })
      expect(await searched(found.t3, search)).toEqual({ status: 'limited', near: false })
      // The third search reads what is left, and comes back to the thread that could not be
      // read, which says nothing of whether a thread holds the conversation for as long as it cannot be
      let result: Awaited<ReturnType<typeof t3ThreadOf>>
      do result = await t3ThreadOf(found.t3, inSite, search)
      while (result.status === 'incomplete' && result.progressed)
      expect(result).toEqual({ status: 'incomplete', progressed: false, near: false })
      expect(search.pending).toEqual(['thread-150'])
      threads['thread-150'] = 'another'
      expect(await t3ThreadOf(found.t3, inSite, search)).toEqual({ status: 'absent' })
      expect(new Set(found.read)).toEqual(new Set([...ranked(200), ...listed.slice(200, 280).map((t) => t.id)]))
      expect(found.read.filter((id) => id !== 'thread-150')).toHaveLength(279)
      expect(found.read).not.toContain('archived')
      expect(found.read).not.toContain('deleted')
      expect(found.listings()).toBe(3)
    } finally {
      found.close()
    }
  })

  test('a thread that changed after it was read is read again by the next search, and one that did not change is not', async () => {
    const { threads, listed, ranked } = workspace(120)
    const found = await server(threads, listed)
    const search = progress()
    try {
      expect(await searched(found.t3, search)).toEqual({ status: 'limited', near: false })
      threads['thread-3'] = 'conversation-1'
      listed[3]!.updatedAt = '2026-10-02T00:00:00Z'
      expect(await t3ThreadOf(found.t3, inSite, search)).toEqual({ status: 'found', thread: 'thread-3' })
      expect(byRank(found.read.slice(0, 96))).toEqual(ranked(96))
      expect(foundAmong(found.read.slice(96), ['thread-3', 'thread-96', 'thread-97', 'thread-98'], 'thread-3')).toBe(true)
    } finally {
      found.close()
    }
  })

  test('says, while it goes on, once every thread in the conversation’s folder has been read and none holds it, which comes long before the rest of a large workspace', async () => {
    // Many threads elsewhere, newer than the few in the conversation's folder
    const threads: Record<string, string | number | null> = {}
    const listed: { id: string; worktreePath: string; providerInstanceId: string; updatedAt: string }[] = []
    for (let i = 0; i < 300; i++) {
      threads[`elsewhere-${i}`] = `other-${i}`
      listed.push({
        id: `elsewhere-${i}`,
        worktreePath: `/work/other-${i}`,
        providerInstanceId: 'codex',
        updatedAt: new Date(Date.UTC(2026, 9, 2) - i * 1000).toISOString(),
      })
    }
    for (let i = 0; i < 6; i++) {
      threads[`site-${i}`] = `in-site-${i}`
      listed.push({
        id: `site-${i}`,
        worktreePath: '/work/site',
        providerInstanceId: 'claudeAgent',
        updatedAt: new Date(Date.UTC(2026, 9, 1) - i * 1000).toISOString(),
      })
    }
    threads['site-4'] = 503
    const found = await server(threads, listed)
    const search = progress()
    try {
      // One of the folder's threads cannot be read: nothing is said of the folder while it cannot
      expect(await t3ThreadOf(found.t3, inSite, search)).toEqual({ status: 'incomplete', progressed: true, near: false })
      expect(found.read.slice(0, 8).filter((id) => id.startsWith('site-'))).toHaveLength(6)
      expect(t3Counted(search)).toEqual({ read: 23, listed: 306 })
      threads['site-4'] = 'in-site-4'
      // It went behind the others of its search, and the next search reads it first. Once it is
      // read, every one of them has been, and the search still has the rest to read
      expect(await searched(found.t3, search)).toEqual({ status: 'limited', near: false })
      expect(await t3ThreadOf(found.t3, inSite, search)).toEqual({ status: 'incomplete', progressed: true, near: true })
      expect(found.read.slice(96, 100)).toContain('site-4')
      // And it is so for every pass after, until the search is over
      expect(await searched(found.t3, search)).toEqual({ status: 'limited', near: true })
      expect(t3NearRead(search)).toBe(true)
      // A thread of the folder that changes since is read again before that is said again, and
      // from the moment the listing shows it changed: here T3 Code does not answer for it in time
      listed.find((t) => t.id === 'site-2')!.updatedAt = '2026-10-03T00:00:00Z'
      threads['site-2'] = null
      const readBefore = found.read.filter((id) => id === 'site-2').length
      const pass = t3ThreadOf(found.t3, inSite, search, AbortSignal.timeout(3000))
      // Said while the pass still waits for that thread, and not only once it is over
      for (let i = 0; i < 200 && found.read.filter((id) => id === 'site-2').length === readBefore; i++) await new Promise((r) => setTimeout(r, 10))
      expect(found.read.filter((id) => id === 'site-2').length).toBe(readBefore + 1)
      expect(t3NearRead(search)).toBe(false)
      expect(await pass).toMatchObject({ status: 'incomplete', near: false })
      threads['site-2'] = 'in-site-2'
      // It goes behind the others of its search, and the next search reads it first again, with
      // the last of the workspace: every thread has been read by then, and none holds it
      expect(await searched(found.t3, search)).toEqual({ status: 'limited', near: false })
      expect(await searched(found.t3, search)).toEqual({ status: 'absent' })
      // A conversation whose folder is not known has no such threads, and is never said to
      const unknown = progress()
      expect(await t3ThreadOf(found.t3, of, unknown)).toEqual({ status: 'incomplete', progressed: true, near: false })
    } finally {
      found.close()
    }
  })

  test('says it of a conversation in a folder no thread works in once it has listed the threads', async () => {
    const threads = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`thread-${i}`, `other-${i}`]))
    const listed = Object.keys(threads).map((id) => ({ id, worktreePath: '/work/site', providerInstanceId: 'claudeAgent' }))
    const found = await server(threads, listed)
    try {
      expect(await t3ThreadOf(found.t3, { ...of, cwd: '/home/someone/its-own-folder' }, progress())).toEqual({
        status: 'incomplete',
        progressed: true,
        near: true,
      })
    } finally {
      found.close()
    }
  })

  test.each([false, true])('one search reads at most 96 threads including retries, with unread answers: %s', async (unread) => {
    const threads = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`thread-${i}`, unread ? 503 : 'another']))
    const found = await server(threads)
    const search = progress()
    try {
      for (let batch = 0; batch < 3; batch++) expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'incomplete', progressed: true, near: false })
      expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'limited', near: false })
      expect(found.read).toHaveLength(96)
      expect(found.listings()).toBe(1)
      // The next search is as limited, and goes on: a thread that could not be read is tried
      // again in its place, and one that could not be read twice waits behind those not yet read
      const next = async () => {
        const from = found.read.length
        for (let batch = 0; batch < 3; batch++) expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'incomplete', progressed: true, near: false })
        expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'limited', near: false })
        return found.read.slice(from)
      }
      const ids = Object.keys(threads)
      if (unread) expect(byRank(await next())).toEqual(ids.slice(0, 96))
      expect(byRank(await next())).toEqual(ids.slice(96, 192))
      expect(found.listings()).toBe(unread ? 3 : 2)
    } finally {
      found.close()
    }
  })

  test('retries share the search limit even when only one thread cannot be read', async () => {
    const found = await server({ unread: 503 })
    const search = progress()
    try {
      for (let read = 0; read < 95; read++)
        expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'incomplete', progressed: read === 0, near: false })
      expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'limited', near: false })
      expect(found.read).toHaveLength(96)
      expect(found.listings()).toBe(1)
    } finally {
      found.close()
    }
  })

  test('reading the last candidate at the limit still proves absence, and a different conversation starts a new search', async () => {
    const threads = Object.fromEntries(Array.from({ length: 96 }, (_, i) => [`thread-${i}`, i === 0 ? 'conversation-2' : 'another']))
    const found = await server(threads)
    const search = progress()
    try {
      for (let batch = 0; batch < 3; batch++) expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'incomplete', progressed: true, near: false })
      expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'absent' })
      expect(found.read).toHaveLength(96)
      expect(found.listings()).toBe(1)
      expect(await t3ThreadOf(found.t3, { ...of, ids: ['conversation-2'] }, search)).toEqual({ status: 'found', thread: 'thread-0' })
      expect(foundAmong(found.read.slice(96), ['thread-0', 'thread-1', 'thread-2', 'thread-3'], 'thread-0')).toBe(true)
      expect(found.listings()).toBe(2)
    } finally {
      found.close()
    }
  })

  test('says absent only after every listed candidate was read successfully, and a new search reads changed threads', async () => {
    const threads: Record<string, string | number> = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`thread-${i}`, 'another']))
    threads.archived = threads.deleted = 'conversation-1'
    threads['thread-0'] = 503
    const listed: { id: string; updatedAt?: string; archivedAt?: string; deletedAt?: string }[] = [
      ...Object.keys(threads)
        .filter((id) => id.startsWith('thread-'))
        .map((id) => ({ id, updatedAt: '2026-10-01T00:00:00Z' })),
      { id: 'archived', archivedAt: '2026-10-01T00:00:00Z' },
      { id: 'deleted', deletedAt: '2026-10-01T00:00:00Z' },
    ]
    const found = await server(threads, listed)
    const search = progress()
    try {
      expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'incomplete', progressed: true, near: false })
      expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'incomplete', progressed: true, near: false })
      threads['thread-0'] = 'another'
      expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'absent' })
      expect(found.read).not.toContain('archived')
      expect(found.read).not.toContain('deleted')
      threads['thread-1'] = 'conversation-1'
      listed[1]!.updatedAt = '2026-10-02T00:00:00Z'
      expect(await t3ThreadOf(found.t3, of, progress())).toEqual({ status: 'found', thread: 'thread-1' })
      expect(found.listings()).toBe(2)
    } finally {
      found.close()
    }
  })

  test('distinguishes new batches and successful reads from permanently unread candidates', async () => {
    const threads: Record<string, string | number> = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`thread-${i}`, 503]))
    const found = await server(threads)
    const search = progress()
    try {
      expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'incomplete', progressed: true, near: false })
      expect(new Set(found.read).size).toBe(10)
      for (let retry = 0; retry < 2; retry++) {
        expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'incomplete', progressed: false, near: false })
      }
      // A recovered read makes progress even though the rest still need retries.
      threads[search.pending[0]!] = 'another'
      expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'incomplete', progressed: true, near: false })
      expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'incomplete', progressed: false, near: false })
      const match = search.pending[0]!
      threads[match] = 'conversation-1'
      expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'found', thread: match })
    } finally {
      found.close()
    }
  })

  test.each(['session', 'shell'])('a failing %s does not count as progress', async (failure) => {
    const found = await server({ match: 'conversation-1' }, undefined, failure === 'shell' ? 503 : 200)
    if (failure === 'session') writeFileSync(found.program, '#!/bin/sh\nexit 1\n')
    const search = progress()
    try {
      for (let retry = 0; retry < 2; retry++) {
        expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'incomplete', progressed: false, near: false })
      }
      expect(found.read).toEqual([])
    } finally {
      found.close()
    }
  })

  test('an expired pass leaves its unread candidates retryable and lets the next pass reach other candidates, which a thread that never answers does not hold up', async () => {
    const found = await server({ 'slow-1': null, 'slow-2': null, 'slow-3': null, 'slow-4': null, match: 'conversation-1' })
    const search = progress()
    try {
      let started = performance.now()
      expect(await t3ThreadOf(found.t3, of, search, AbortSignal.timeout(150))).toEqual({ status: 'incomplete', progressed: true, near: false })
      expect(performance.now() - started).toBeLessThan(2000)
      expect(byRank(found.read)).toEqual(['slow-1', 'slow-2', 'slow-3', 'slow-4'])
      expect(search.pending[0]).toBe('match')
      expect(byRank(search.pending.slice(1))).toEqual(['slow-1', 'slow-2', 'slow-3', 'slow-4'])
      // Read with three of them, which still do not answer, and found as soon as it answers
      started = performance.now()
      expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'found', thread: 'match' })
      expect(performance.now() - started).toBeLessThan(2000)
    } finally {
      found.close()
    }
  })

  test('the deadline also bounds the wait for a command that does not issue a session', async () => {
    const found = await server({ match: 'conversation-1' })
    writeFileSync(found.program, '#!/bin/sh\nexec sleep 3\n')
    try {
      const started = performance.now()
      expect(await t3ThreadOf(found.t3, of, progress(), AbortSignal.timeout(150))).toEqual({ status: 'incomplete', progressed: false, near: false })
      expect(performance.now() - started).toBeLessThan(2000)
      expect(found.read).toEqual([])
    } finally {
      found.close()
    }
  })

  test('a command slower than a pass is let finish, and the session it gives is the next pass’s, without the command being run again', async () => {
    const found = await server({ match: 'conversation-1' })
    const runs = path.join(path.dirname(found.program), 'runs')
    writeFileSync(found.program, `#!/bin/sh\necho run >> '${runs}'\nsleep 1\necho '{"token":"a-late-session"}'\n`)
    try {
      expect(await t3ThreadOf(found.t3, of, progress(), AbortSignal.timeout(150))).toEqual({ status: 'incomplete', progressed: false, near: false })
      expect(found.read).toEqual([])
      // A pass that begins while the command is still at work waits on that same command
      const search = progress()
      expect(await t3ThreadOf(found.t3, of, search)).toEqual({ status: 'found', thread: 'match' })
      expect(readFileSync(runs, 'utf8')).toBe('run\n')
    } finally {
      found.close()
    }
  })

  test('says why T3 Code gave no session, in words of its own, and forgets it once T3 Code gives one', async () => {
    const found = await server({ match: 'conversation-1' })
    const program = found.program
    try {
      writeFileSync(program, '#!/bin/sh\nexit 3\n')
      expect(await t3ThreadOf(found.t3, of, progress())).toEqual({ status: 'incomplete', progressed: false, near: false })
      expect(t3Refusal()).toBe('its own command ended with code 3')
      writeFileSync(program, '#!/bin/sh\necho no session\n')
      expect(await t3ThreadOf(found.t3, of, progress())).toEqual({ status: 'incomplete', progressed: false, near: false })
      expect(t3Refusal()).toBe('its own command gave no session')
      rmSync(program)
      expect(await t3ThreadOf(found.t3, of, progress())).toEqual({ status: 'incomplete', progressed: false, near: false })
      expect(t3Refusal()).toBe('its own command was not found')
      writeFileSync(program, '#!/bin/sh\necho \'{"token":"a-session"}\'\n')
      chmodSync(program, 0o755)
      expect(await t3ThreadOf(found.t3, of, progress())).toEqual({ status: 'found', thread: 'match' })
      expect(t3Refusal()).toBeUndefined()
      expect(found.read).toEqual(['match'])
    } finally {
      found.close()
    }
  })

  test('is the thread that carries the conversation’s id, and none where every thread was read and none carries it', async () => {
    const found = await server({ 'thread-a': 'another-conversation', 'thread-b': 'conversation-1' })
    const none = await server({ 'thread-a': 'another-conversation', 'thread-b': 'a-third' })
    try {
      expect(await t3ThreadOf(found.t3, of)).toEqual({ status: 'found', thread: 'thread-b' })
      expect(await t3ThreadOf(none.t3, of)).toEqual({ status: 'absent' })
    } finally {
      found.close()
      none.close()
    }
  })

  test('is asked of the server itself, though the environment names a proxy for everything', async () => {
    const found = await server({ 'thread-a': 'conversation-1' })
    // A proxy that would see the session and every answer, were anything sent its way
    let through = 0
    const proxy = http.createServer((_req, res) => {
      through++
      res.writeHead(502).end()
    })
    proxy.on('connect', (_req, socket) => {
      through++
      socket.destroy()
    })
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r))
    const named = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'NO_PROXY', 'no_proxy']
    const before = Object.fromEntries(named.map((name) => [name, process.env[name]]))
    for (const name of named.slice(0, 5)) process.env[name] = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
    delete process.env.NO_PROXY
    delete process.env.no_proxy
    try {
      expect(await t3ThreadOf(found.t3, of)).toEqual({ status: 'found', thread: 'thread-a' })
      expect(through).toBe(0)
    } finally {
      for (const name of named) {
        if (before[name] === undefined) delete process.env[name]
        else process.env[name] = before[name]
      }
      proxy.close()
      found.close()
    }
  })

  // Bun is what the standalone program runs under, and takes a proxy named as it starts for
  // every request it makes by itself, one to this machine included. So the same is asked by a
  // program started under Bun with a proxy named, where Bun is here to start one.
  const bun =
    'Bun' in globalThis
      ? process.execPath
      : (process.env.PATH ?? '')
          .split(path.delimiter)
          .map((folder) => path.join(folder, 'bun'))
          .find((file) => existsSync(file))
  test.skipIf(!bun)('and so it is by the standalone program’s runtime, with a proxy named as it starts', async () => {
    const found = await server({ 'thread-a': 'conversation-1' })
    let through = 0
    const proxy = http.createServer((_req, res) => {
      through++
      res.writeHead(502).end()
    })
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r))
    const named = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
    const asks = path.join(scratch, 'asks.ts')
    writeFileSync(
      asks,
      `import { t3ThreadOf } from ${JSON.stringify(path.join(__dirname, 'src', 't3.ts'))}
       console.log(JSON.stringify(await t3ThreadOf(${JSON.stringify(found.t3)}, ${JSON.stringify(of)})))`,
    )
    try {
      const said = await new Promise<string>((resolve) =>
        execFile(
          bun!,
          [asks],
          { env: { PATH: process.env.PATH, HOME: scratch, HTTP_PROXY: named, http_proxy: named, ALL_PROXY: named }, timeout: 30_000 },
          (_err, out) => resolve(String(out).trim()),
        ),
      )
      expect([said, through]).toEqual([JSON.stringify({ status: 'found', thread: 'thread-a' }), 0])
    } finally {
      proxy.close()
      found.close()
    }
  })

  test('is not said to be none where a thread could not be read: it may be that one, and is asked about again', async () => {
    const unread = await server({ 'thread-a': 'another-conversation', 'thread-b': 503 })
    const readElsewhere = await server({ 'thread-a': 503, 'thread-b': 'conversation-1' })
    try {
      expect(await t3ThreadOf(unread.t3, of)).toEqual({ status: 'incomplete', progressed: true, near: false })
      // One thread that cannot be read still says nothing of the others
      expect(await t3ThreadOf(readElsewhere.t3, of)).toEqual({ status: 'found', thread: 'thread-b' })
    } finally {
      unread.close()
      readElsewhere.close()
    }
  })
})

// A message is put to a thread in two steps: a ticket is asked for, and then the message is sent over a connection of its own
describe('a message put to a thread of a T3 Code that ends', () => {
  // Asking an address for a connection keeps no program running by itself, which the service has its own timers for
  let running: ReturnType<typeof setInterval>
  beforeAll(() => {
    running = setInterval(() => {}, 1000)
  })
  afterAll(() => clearInterval(running))
  /**
   * A server that ends at one step of it: once it has given the ticket, as the connection for the
   * message is asked for, or with the message in hand; or that gives no ticket and runs on. It is
   * one of plain connections, so that it is the same whatever runs these tests.
   */
  async function server(ends: 'after the ticket' | 'at the connection' | 'with the message' | 'never, and gives no ticket' | 'never, and says It may not') {
    const folder = mkdtempSync(path.join(scratch, 'ends-'))
    const program = path.join(folder, 't3.mjs')
    writeFileSync(program, `console.log(JSON.stringify({ token: 'a-session' }))`)
    const sockets = new Set<net.Socket>()
    let messages = 0
    let tickets = 0
    const end = () => {
      listening.close()
      for (const socket of sockets) socket.destroy()
    }
    const listening = net.createServer((socket) => {
      sockets.add(socket)
      socket.on('error', () => {})
      let open = false
      socket.on('data', (data) => {
        const asked = data.toString('latin1')
        const key = /^sec-websocket-key: (.*)\r$/im.exec(asked)?.[1]
        if (open) {
          messages++
          if (ends === 'with the message') end()
        } else if (key === undefined) {
          const body = JSON.stringify({ ticket: 'a-ticket' })
          tickets++
          const status = ends === 'never, and gives no ticket' ? '503 No' : ends === 'never, and says It may not' ? '401 No' : '200 OK'
          if (ends === 'after the ticket') listening.close()
          socket.end(`HTTP/1.1 ${status}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`)
        } else if (ends === 'at the connection') end()
        else {
          open = true
          const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
          socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
        }
      })
    })
    await new Promise<void>((r) => listening.listen(0, '127.0.0.1', r))
    const node = process.versions.bun ? 'node' : process.execPath
    const t3 = { origin: `http://127.0.0.1:${(listening.address() as AddressInfo).port}`, home: folder, command: [node, program] }
    return { t3, end, messages: () => messages, tickets: () => tickets }
  }

  test('was not sent where T3 Code had ended before it, or before the connection for it opened, and nothing is noted of it', async () => {
    const before = await server('with the message')
    before.end()
    const ended = { before, between: await server('after the ticket'), meanwhile: await server('at the connection') }
    for (const [what, at] of Object.entries(ended)) {
      expect([what, await t3Send(at.t3, 'a-thread', 'a click', what)]).toEqual([what, T3_ENDED])
      expect([what, at.messages(), wentUnanswered(what), timesRefused(what)]).toEqual([what, 0, false, 0])
    }
  }, 60_000)

  test('may be with T3 Code where it was cut off once the connection had opened, though T3 Code has ended by then, and still may at a later try that sends nothing', async () => {
    const heard = await server('with the message')
    const why = await t3Send(heard.t3, 'a-thread', 'a click', 'cut-off')
    expect(heard.messages()).toBe(1)
    expect([typeof why, why === T3_ENDED, wentUnanswered('cut-off')]).toEqual(['string', false, true])
    // T3 Code has ended, and nothing is sent now: that says nothing of the first time
    expect(await t3Send(heard.t3, 'a-thread', 'a click', 'cut-off')).toBe(T3_ENDED)
    expect(wentUnanswered('cut-off')).toBe(true)
  }, 60_000)

  test('was not sent where T3 Code is running and does not let It in, as while it starts, or where it does not know the session it is given', async () => {
    const starting = await server('never, and gives no ticket')
    const refusing = await server('never, and says It may not')
    const open = await server('with the message')
    try {
      expect(await t3Send(starting.t3, 'a-thread', 'a click', 'not-yet')).toBe(T3_NOT_YET)
      // Asked twice, the second time with a session made for it: the one before may only have been forgotten
      expect(await t3Send(refusing.t3, 'a-thread', 'a click', 'may-not')).toBe(T3_NOT_YET)
      expect(refusing.tickets()).toBe(2)
      for (const what of ['not-yet', 'may-not']) expect([what, wentUnanswered(what), timesRefused(what)]).toEqual([what, false, 0])
      // And asked by itself, with no message
      expect([await t3LetsIn(starting.t3), await t3LetsIn(refusing.t3), await t3LetsIn(open.t3)]).toEqual([T3_NOT_YET, T3_NOT_YET, null])
      open.end()
      expect(await t3LetsIn(open.t3)).toBe(T3_ENDED)
      expect([starting, refusing, open].map((at) => at.messages())).toEqual([0, 0, 0])
    } finally {
      for (const at of [starting, refusing, open]) at.end()
    }
  }, 60_000)

  test('T3 Code is seen to be back only by a connection that was asked for after that moment, at the address it has now', async () => {
    const folder = mkdtempSync(path.join(scratch, 'back-'))
    mkdirSync(path.join(folder, 'userdata'), { recursive: true })
    const there = net.createServer((socket) => socket.on('error', () => {}))
    await new Promise<void>((r) => there.listen(0, '127.0.0.1', r))
    const origin = `http://127.0.0.1:${(there.address() as AddressInfo).port}`
    writeFileSync(path.join(folder, 'userdata', 'server-runtime.json'), JSON.stringify({ pid: process.pid, origin }))
    try {
      const before = performance.now()
      const t3 = t3Server(folder)!
      expect(t3TookSince(t3, before)).toBe(false)
      for (const until = Date.now() + 10_000; Date.now() < until && !t3TookSince(t3, before); ) await new Promise((r) => setTimeout(r, 20))
      expect(t3TookSince(t3, before)).toBe(true)
      expect(t3TookSince(t3, performance.now())).toBe(false)
      expect(t3TookSince({ ...t3, origin: 'http://127.0.0.1:1' }, before)).toBe(false)
    } finally {
      there.close()
    }
  }, 30_000)
})
