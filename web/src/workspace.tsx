// A workspace: one conversation with an agent started from It, at `/w/<key>`. Before the agent
// has a page it is a conversation over a field of dots: the person's words, what It knows of the
// start, the agent's own lines and words, and a box to type in. When the agent opens its page,
// the conversation changes into that page, with the agent's seat over it. The bar over it is the
// one a page has (pages.tsx), and stays as it is through all of that. What the person types goes to
// the agent from the site, never from the page.
import './workspace.css'

import { TAKES, type WorkspaceStatus } from '@it/protocol'
import { useConvex, useMutation } from 'convex/react'
import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Aloud, ChangedAloud, needsYouSaid, wordsSaid } from './aloud'
import { AppMark, appName } from './appmark'
import { handsOn } from './asked'
import { changeDraft, draftOf, FilesSent, together } from './attach'
import { useBack } from './back'
import { type Call, CallCard, SeenCall, useSeen, useStill } from './call'
import { OthersNeed } from './calls'
import { barEdge, noticesEdge } from './edges'
import { enterFullscreen, escapeLeavesFullscreen, fullscreenAvailable, leaveFullscreen } from './fullscreen'
import { showWorking } from './grid'
import { newsOf } from './grid-data'
import { useMachineList } from './heard'
import { hearFrame } from './keyboard'
import { composing, DIALOG_OR_MENU, openInSight, slashToType } from './keys'
import { ago, api, backendTakes, displayKey, heardBy, type Id, keepIn, navigate, refusal, serverNow, stopMade, useBackendTakes, useTitle } from './lib'
import type { Listening } from './listening'
import { escapeInBar, ownerOf } from './media'
import { RowSaid, RowTick, useMenu } from './menu'
import { Mounts, type Opening } from './mount'
import { Bell, copyAndSay, orWaits, putAwayToasts, say } from './notifications'
import { thisSession } from './outbox'
import {
  ActionStatus,
  ARCHIVED,
  BarFault,
  BarMeta,
  BarWay,
  CopyLink,
  FullscreenButton,
  inHand,
  Lock,
  type LockableDisplay,
  MayBeOld,
  NotReached,
  RefusedClick,
  RefusedLately,
  SAID_FOR_MS,
  sayDeleted,
  TUCK_MS,
  type Turn,
  useUnreachable,
  wasShown,
  wholeSaid,
} from './pages'
import { usePhone } from './pop'
import { progressFor } from './progress'
import { keepAsking, useKept } from './quietly'
import type { PageConnection } from './readiness'
import { MediaAllowed, MediaBar } from './recording'
import { useSeat } from './seat'
import { UpdatedOverPage } from './service'
import { useSession } from './session'
import { awake } from './start-data'
import { theirs } from './theirs'
import { used } from './used'
import {
  type Again,
  backSaid,
  giveName,
  NOTHING_TO_STOP,
  pinnedSaid,
  sayArchived,
  useConnected,
  useControls,
  useRemedies,
  useTyping,
  useWorkspace,
} from './workspace-data'
import { Field, runChange, SEAT_AT, WAIT_FOR_PAGE_MS } from './workspace-field'
import {
  I,
  type MenuProps,
  MoreButton,
  Seat,
  type SeatWords,
  SendAgain,
  Speaker,
  seatClock,
  stopTitle,
  Title,
  TypeBox,
  timeOf,
  toldInOrder,
  useNewest,
  useRestsAsButton,
  Who,
} from './workspace-seat'
import {
  allowedFor,
  clockOf,
  clockSince,
  conversationOf,
  deliverySaid,
  doingNow,
  type FailureWords,
  failureOf,
  folderSaid,
  hasSpoken,
  heldBy,
  modeNote,
  OUT_OF_REACH,
  type Remedy,
  resumeCommand,
  type Said,
  SENDING_SAID_MS,
  STARTED_AGAIN,
  seatLine,
  shortened,
  standsSaid,
  startCommand,
  stateWord,
  stepsOf,
  stoppable,
  toneOf,
  typedOver,
  typedSaid,
  typingStartsAgain,
  type Workspace,
  waitsForYou,
} from './workspace-words'

/** What the remedies of a failed start are asked of before the workspace is there, which is nothing. */
const NO_WORKSPACE: Again = {
  key: '',
  title: '',
  harness: '',
  via: null,
  machine: { id: '', name: null },
  folderPath: '',
  mode: null,
  showOn: null,
  again: null,
}
const NO_FAILURE: FailureWords = { headline: '', state: '', mark: '', happened: '', todo: '', step: '', short: '', remedies: [], showsInTerminal: false }
const STOPPED_EARLY: FailureWords = { ...NO_FAILURE, remedies: ['retry'] }

/** The workspace at `/w/<key>`. One that is not the person's, or no longer there, is the site's to say so of, as of a page (app.tsx). */
/**
 * `onGiven` is told the workspace once It has given it to this tab, which it does for no one but
 * whose it is, and the page it shows, each time that is another. `face` is that page as far as the
 * site knows before the workspace has said so itself, and `opening` has the showing of it, where
 * that was asked for as the workspace was gone to.
 */
interface Shown {
  onGiven?: (key: string, slug: string | null) => void
  face?: string
  opening?: Opening
}
export function WorkspaceView({ workspaceKey, ...shown }: { workspaceKey: string } & Shown) {
  return <WorkspaceIn key={workspaceKey} wkey={workspaceKey} {...shown} />
}

type Phase = 'forming' | 'changing' | 'page'

function WorkspaceIn({ wkey, onGiven, face, opening }: { wkey: string } & Shown) {
  const { user: who, role, service } = useSession()
  const user = who ?? ''
  const { w: got, now, status, failure } = useWorkspace(wkey)
  const given = Boolean(got)
  const slug = got?.face?.slug
  useEffect(() => {
    if (given) onGiven?.(wkey, slug ?? null)
  }, [given, wkey, slug, onGiven])
  const convex = useConvex()
  const current = service?.functions === 'current'
  const page = useKept(api.artifacts.get, slug ? (current ? { slug, history: false } : { slug }) : 'skip', true)
  // The page it shows is asked what it is together with the workspace, and not after it. Nothing is
  // drawn from that before the workspace has said itself that it shows the page
  useEffect(
    () => (face ? keepAsking(convex, api.artifacts.get, current ? { slug: face, history: false } : { slug: face }) : undefined),
    [convex, face, current],
  )
  // A call made for the page itself is answered wherever the page may be acted on, on a screen too, as
  // where the page is open by itself. The workspace's own a screen only shows, and it comes after that one
  const pageCall = (role !== 'owner' && got?.call && (page as { call?: Call | null } | undefined)?.call) || null
  const w = useMemo(() => (got && pageCall ? { ...got, call: pageCall } : got), [got, pageCall])
  const allowed = { ...allowedFor(role), ...(pageCall ? { answer: true } : {}) }
  /** The time its machine is judged by, which stands still while It cannot be reached. */
  const heard = heardBy(now)
  const doings = w?.doings ?? []
  const typing = useTyping(user, wkey, w?.messages)
  const controls = useControls(user, wkey)
  // The name its card has, for the bar and the browser's tab while the workspace itself is asked for
  const listed = useKept(api.workspaces.list, w ? 'skip' : {}, true) as { key: string; title: string }[] | undefined
  const phone = usePhone()
  const takesLock = useBackendTakes(TAKES.displayLock)
  const connected = useConnected()
  const display = useKept(api.displays.mine, { key: displayKey() }, true)
  const machines = useMachineList(true, allowed.retry)
  const machine = machines?.find((m) => m.id === w?.machine.id)
  // A screen is not given the machines: the workspace says it there. (Functions from before they said it say nothing of it)
  const system = machine?.system ?? w?.machine.system ?? null
  // What can be done about a start that failed, from the words of its failure
  const failed = status === 'failed' && w ? failureOf(w, failure) : null
  // One that was stopped before its conversation began can be started again too, and nothing went wrong with it
  const early = status === 'stopped' && w ? typingStartsAgain(w, status) : false
  const remedies = useRemedies(
    w ?? NO_WORKSPACE,
    failure,
    failed ?? (early ? STOPPED_EARLY : NO_FAILURE),
    machines,
    heard,
    allowed.retry && (failed !== null || early),
  )
  // A call that is its sentence alone ends once the person has seen it with the workspace open, and is kept in sight here
  const seen = useSeen(w?.call, role === 'owner')

  // ══ Which of its views it is in: the conversation, the change into the page, or the page ══
  const [phase, setPhase] = useState<Phase | null>(null)
  const [seatOpen, setSeatOpen] = useState(false)
  // On a phone Back closes the open seat, as Escape does, and the workspace stays
  useBack(seatOpen, () => setSeatOpen(false))
  const [focusDock, setFocusDock] = useState(0)
  const hasFace = Boolean(w?.face)
  useEffect(() => {
    if (!w) return
    // A workspace that has its page when it is opened shows it at once, with no change
    if (phase === null) setPhase(hasFace ? 'page' : 'forming')
    else if (phase === 'forming' && hasFace) {
      setPhase('changing')
      // The box the person is typing in goes with the conversation: the seat opens with what they
      // typed, and its box takes the keyboard as it appears, so that what they type goes on there
      if (document.activeElement?.closest('.ws-dock')) setSeatOpen(true)
    } else if (phase !== 'forming' && !hasFace) {
      setPhase('forming')
      // And the open seat goes with the page: it is open no more, and the conversation's box takes the keyboard
      if (seatOpen) {
        setSeatOpen(false)
        setFocusDock((n) => n + 1)
      }
    }
  }, [w, hasFace, phase, seatOpen])
  // So does the box of a seat the page had placed, as the page goes, or takes that place away, or as
  // its agent calls with a small page, which has no box beside it. Where the person was typing in it,
  // the keyboard goes to the box there is now, or the seat opens, so that no word is typed to nothing
  const boxLeft = useRef(false)
  const onBoxLeft = useCallback(() => {
    boxLeft.current = true
  }, [])
  useLayoutEffect(() => {
    if (!boxLeft.current) return
    boxLeft.current = false
    if (hasFace) setSeatOpen(true)
    else setFocusDock((n) => n + 1)
  })

  const [menuOpen, setMenuOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [seatShown, setSeatShown] = useState(false)
  // What was typed to the agent in the bar of the page it shows, at the page's own address, and not
  // sent, is the workspace's, as the page is: it goes into the workspace's box, after anything
  // typed there, and the seat opens with it
  const pageId = page?.id
  useEffect(() => {
    if (!pageId || !allowed.type) return
    const was = `page ${user} ${pageId}`
    const typed = draftOf(was)
    if (!typed.text.trim() && !typed.files.length && !typed.failed) return
    changeDraft(wkey, (d) => ({
      text: [d.text, typed.text].filter((t) => t.trim()).join('\n\n'),
      files: [...d.files, ...typed.files],
      failed: together(d.failed, typed.failed),
    }))
    changeDraft(was, () => ({ text: '', files: [], failed: null }))
    setSeatOpen(true)
  }, [pageId, user, wkey, allowed.type])
  // The page it shows, deleted while it is here, is said to have been, as one at its own address is,
  // with what was typed in it to copy, also where an earlier page of its conversation takes its place.
  // One that another conversation has taken, or that its agent only opened another after, is still
  // there, and nothing is said of it
  const facing = useRef<string | null>(null)
  const callId = w?.call?.id
  useEffect(() => {
    if (page) wasShown.set(page.slug, { id: page.id, title: page.title, user, workspace: w?.title, ...(callId ? { call: callId } : {}) })
  }, [page, user, w?.title, callId])
  useEffect(() => {
    const was = facing.current
    if (w) facing.current = slug ?? null
    if (!w || !was || was === slug) return
    convex.query(api.artifacts.get, { slug: was }).catch((err) => refusal(err).code === 'not_found' && sayDeleted(was))
  }, [w, slug, convex])
  const words = useWords(wkey, w?.said ?? null, seatOpen || phase === 'forming' || phase === 'changing', w?.call != null, now)
  /** What the page's own script last failed with, and which version of the page that was. */
  const [fault, setFault] = useState<{ of: string; message: string; agentTold: boolean } | null>(null)

  const root = useRef<HTMLDivElement>(null)
  const forming = useRef<HTMLDivElement>(null)
  const faceBox = useRef<HTMLDivElement>(null)
  const cells = useRef<HTMLCanvasElement>(null)
  const agentFace = useRef<HTMLSpanElement>(null)
  // Where the page asks for the seat (seat.ts): the workspace's own view holds both the page and the seat, and does not scroll
  const seat = useSeat(root)
  const placement = { placed: seat.placed, style: seat.placed ? seat.style : {} }
  // The seat drawn otherwise (opened or closed, with a call or without, in another state)
  // settles again, shielded, before it takes a press: a press aimed at what was there lands nowhere
  const seatLook = w && status ? `${seatOpen}|${seatLine(w, status, now).kind}|${w.call?.id ?? ''}` : ''
  const { spot } = seat
  useLayoutEffect(() => {
    if (seatLook) spot.unsettle()
  }, [seatLook, spot])
  // And the seat that grows or shrinks by itself, as one that floats does when the small page of a
  // call in it says it is taller, settles too: what was under a pointer has moved. Its width, which
  // follows its line of words from its right edge, moves nothing of its own that can be pressed
  const seatBox = useRef<HTMLElement>(null)
  const seatHeld = useStill(seatBox, null, seatEdges)

  useTitle(w ? w.title : listed?.find((x) => x.key === wkey)?.title)

  // ══ The change ══
  const ready = useCallback(() => faceBox.current?.querySelector('iframe[data-shown="true"], .mount-note[role="alert"]') != null, [])
  useEffect(() => {
    if (phase !== 'changing') return
    const face = faceBox.current
    const canvas = cells.current
    if (!face || !canvas) return
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (still) {
      // Less motion: the page fades in once it is ready, and the seat appears
      face.style.clipPath = ''
      face.style.opacity = '0'
      const begun = performance.now()
      let raf = 0
      const wait = () => {
        if (!ready() && performance.now() - begun < WAIT_FOR_PAGE_MS) {
          raf = requestAnimationFrame(wait)
          return
        }
        face.style.transition = 'opacity 0.2s'
        face.style.opacity = '1'
        if (forming.current) forming.current.style.opacity = '0'
        setSeatShown(true)
        raf = window.setTimeout(() => setPhase('page'), 220) as unknown as number
      }
      raf = requestAnimationFrame(wait)
      return () => {
        cancelAnimationFrame(raf)
        clearTimeout(raf)
      }
    }
    face.style.clipPath = 'path("M0 0Z")'
    let shown = false
    return runChange(
      canvas,
      () => {
        const at = root.current?.getBoundingClientRect()
        const box = agentFace.current?.getBoundingClientRect()
        return box && at ? { x: box.right - at.left, y: box.bottom - at.top } : { x: (at?.width ?? 0) / 2, y: (at?.height ?? 0) / 3 }
      },
      ready,
      (t, clip) => {
        if (forming.current) forming.current.style.opacity = String(Math.max(0, Math.min(1, 1 - (t - 0.1) / 0.3)))
        face.style.clipPath = clip ?? ''
        if (t > SEAT_AT && !shown) {
          shown = true
          setSeatShown(true)
        }
      },
      () => setPhase('page'),
    )
  }, [phase, ready])
  useEffect(() => {
    if (phase === 'page' && faceBox.current) {
      faceBox.current.style.clipPath = ''
      faceBox.current.style.opacity = ''
    }
    if (phase === 'forming') {
      setSeatShown(false)
      // The change took the conversation out of sight, and it is back where the page went before the change was over
      if (forming.current) forming.current.style.opacity = ''
    }
  }, [phase])

  // The page is told whether the seat is drawn over it, so that it leaves room for it only then
  const seatDrawn = Boolean(w?.face) && (phase === 'page' || seatShown)
  useEffect(() => seat.spot.show(seatDrawn), [seat.spot, seatDrawn])
  /** Whether the seat opens as a sheet over the page here, as on a phone. */
  const sheet = useRestsAsButton()

  // ══ What the page knows of its agent, which the bar said, and which the page is told ══
  const recent = useKept(api.actions.forArtifact, page ? { artifactId: page.id as Id<'artifacts'> } : 'skip', true)
  const unreachable = useUnreachable()
  const work = page
    ? {
        turn: (page as { turn?: Turn | null }).turn ?? null,
        machineSeenAt: page.machineSeenAt,
        stoppedAt: page.stoppedAt,
        stoppedSequence: (page as { stoppedSequence?: number | null }).stoppedSequence ?? null,
      }
    : undefined
  const underWay = page && !unreachable ? inHand(recent, page.answeredAt ?? null, page.run !== null && page.run !== undefined, now, work) : false
  const progress = page ? progressFor(recent, unreachable ? undefined : work, heard, (page as { listening?: Listening }).listening) : null
  const progressSaid = progress ? JSON.stringify(progress) : null
  const faulted = page && fault?.of === `${page.id}:${page.version}` ? fault : null

  // ══ Keys: / to type, Escape to close what is open and then to go back, ⌘. to stop, F for fullscreen ══
  const statusNow = status
  const stop = useCallback(() => {
    // Not asked a second time while one is on its way
    if (!w || !allowed.stop || controls.stopping || w.stopping) return
    used('stop_pressed')
    // With what was at work as it was pressed: one that waits for It is no word against what begins after it
    const of = backendTakes(TAKES.stopPressed) ? { expectedRun: w.run?.identity ?? null, expectedTurn: w.turn?.endedAt === null ? w.turn.since : null } : {}
    void controls.stop({ key: w.key, ...of, ...stopMade() }).then(
      (r) => r.stopping || say(NOTHING_TO_STOP),
      (err) => say(refusal(err).message, 'error'),
    )
  }, [w, allowed.stop, controls])
  const stopSending = useStopSending(controls.stopping, w?.stopping === true)
  const startSending = useLate(remedies.sending)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || composing(e)) return
      const t = e.target as HTMLElement | null
      const typingHere = t?.closest?.('input, textarea, select, [contenteditable="true"]') != null
      if (e.key === 'Escape') {
        if (escapeLeavesFullscreen() || openInSight()) return
        if (seatOpen) {
          setSeatOpen(false)
          return
        }
        // Escape in the box to type in is no way out of the workspace: it leaves the box, as it closes
        // the box above a page, and the next one goes back. What was typed is kept
        if (typingHere) {
          t?.blur()
          return
        }
        if (!escapeInBar() && !putAwayToasts()) navigate('/')
        return
      }
      if (e.key === '.' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        stop()
        return
      }
      if (typingHere || e.metaKey || e.ctrlKey || e.altKey) return
      // As over a page: what is open over the workspace has the keyboard, and nothing under it takes a letter
      if (openInSight(DIALOG_OR_MENU)) return
      if (e.key === '/') {
        e.preventDefault()
        if (phase === 'page') slashToType(() => setSeatOpen(true))
        else setFocusDock((n) => n + 1)
      } else if (e.key === 'f' || e.key === 'F') {
        if (!fullscreenAvailable()) return
        e.preventDefault()
        if (document.fullscreenElement) leaveFullscreen().catch(() => {})
        else enterFullscreen().catch(() => say('This browser did not go fullscreen.', 'error'))
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [seatOpen, phase, stop])

  const conversation = useMemo(
    () => (w && statusNow ? conversationOf(w, typing.held, statusNow, now, connected) : []),
    [w, typing.held, statusNow, now, connected],
  )

  // Until It has said what the workspace is, the bar is there with the way back and the name its card
  // has, as over a page: the window is never left empty meanwhile. The box under the bar is the same
  // one the workspace is then drawn in, which the seat is laid in (seat.ts): it is kept by its key,
  // whatever else comes to stand under the bar
  if (!w || !statusNow || phase === null)
    return (
      <main className="page-view" role="status" aria-busy="true">
        <header ref={barEdge} className="page-bar page-nav">
          <BarWay />
          <div className="page-nav-titlewrap">
            <h1 className="page-title page-nav-title" dir="auto" title={listed?.find((x) => x.key === wkey)?.title}>
              {listed?.find((x) => x.key === wkey)?.title}
            </h1>
          </div>
        </header>
        <div key="ws" className="ws" ref={root}>
          {unreachable && <NotReached />}
        </div>
      </main>
    )

  const app = appName(w.harness)
  const waits = waitsForYou(w, statusNow)
  const held = heldBy(w.facts, statusNow, heard)
  const tone = toneOf(statusNow, waits, held)
  // While It cannot be reached nothing here is new, which the bar says, and no clock runs on
  const since = unreachable ? null : clockSince(w, statusNow)
  const clock = seatClock(since, now)
  const line = seatLine(w, statusNow, now, failure)
  // Said first, where nothing cuts it short. Where its machine is not answering, that is said after it
  const lineSaid = !stopSending
    ? startSending && line.kind === 'failed'
      ? { ...line, text: START_SENDING, waits: true as const }
      : line
    : line.kind === 'working'
      ? { ...line, text: STOP_SENDING, waits: true as const }
      : line.kind === 'unreachable'
        ? { ...line, text: STOP_SENDING, after: line.text, waits: true as const }
        : line
  const conversationId = w.conversation

  const remedy = (r: Remedy, typed?: string, files?: File[]) => remedies.run(r, typed, files).catch((err) => say(refusal(err).message, 'error'))
  // The seat has room for one button: Try again, or the way to what it was started again as
  const retry = remedies.list.find((x) => x.r === 'retry' || x.r === 'started')
  const onRetry = retry ? () => void remedy(retry.r) : null
  const onSend = async (text: string, files: File[] = []): Promise<boolean> => {
    // A start that failed, or was stopped, before its conversation began has nothing for a message to go to: it is started again, with what was typed added
    if (typingStartsAgain(w, statusNow)) {
      // With files, the composer is opened with all of it, to be started from there, since a start again from here sends no file;
      // and so it is where starting it again as it was would fail as it did, as in a folder that cannot be used
      // Where It refuses that, the words go back into their box, which says why
      return remedies.run(againBy(failed, files.length > 0), text, files)
    }
    return typing.send(text, files)
  }

  const rename = (title: string) => giveName(controls.rename, w.key, title, w.title)
  const about = [app, w.machine.name, ago(newsOf(page, w), now)]
  const menu: MenuProps = {
    w,
    path: `/w/${w.key}`,
    allowed,
    open: menuOpen,
    onOpen: setMenuOpen,
    onRenameAsked: () => setRenaming(true),
    onPin: () =>
      void orWaits(w.pinned ? controls.unpin({ key: w.key }) : controls.pin({ key: w.key })).then(
        () => say(pinnedSaid(!w.pinned)),
        (err) => say(refusal(err).message, 'error'),
      ),
    onArchive: () =>
      void orWaits(controls.archive({ key: w.key })).then(
        () => {
          sayArchived(w.title, () => controls.unarchive({ key: w.key }))
          // Done once It was back, it does not take the person from wherever they have gone since
          if (location.pathname === `/w/${w.key}`) navigate('/')
        },
        (err) => say(refusal(err).message, 'error'),
      ),
    onUnarchive: () =>
      void orWaits(controls.unarchive({ key: w.key })).then(
        () => say(backSaid(w.title)),
        (err) => say(refusal(err).message, 'error'),
      ),
    faceId: page?.id ?? null,
    display: display ? { id: display.id, lockedTo: display.lockedTo ?? null } : null,
    system,
    conversation: conversationId,
    about,
  }

  // The bar a page has, with the same things in the same places, and More after them for what is the
  // workspace's alone. On a phone, where the name needs the room, More holds the last of them too
  const bar = (
    <header ref={barEdge} className="page-bar page-nav">
      {underWay && <span className="page-progress" aria-hidden="true" />}
      <BarWay />
      {faulted && <BarFault message={faulted.message} agentTold={faulted.agentTold} />}
      {page && <RefusedClick user={user} artifactId={page.id} />}
      {page && <RefusedLately user={user} artifactId={page.id} />}
      <div className="page-nav-mid">
        <div className="page-nav-titlewrap">
          <Title w={w} allowed={allowed} renaming={renaming} setRenaming={setRenaming} onRename={rename} />
          <BarMeta parts={about} />
        </div>
        <span ref={wholeSaid} className="page-nav-said" role="status">
          <MayBeOld />
          {page && (
            <ActionStatus
              artifactId={page.id as Id<'artifacts'>}
              user={user}
              machine={page.machine}
              machineSeenAt={page.machineSeenAt}
              machineGone={page.machineGone === true}
              machinePaused={page.machinePaused ?? null}
              addonRuntime={page.addonRuntime ?? null}
              pending={page.pending}
              wakes={page.wake}
              mayWake={role === 'owner'}
              mayRetry={role === 'owner' && service?.functions === 'current'}
              connection={(page as { connection?: PageConnection | null }).connection}
              harness={page.session?.harness ?? page.agent}
              agent={app}
              stoppedAt={page.stoppedAt}
              stoppedSequence={(page as { stoppedSequence?: number | null }).stoppedSequence ?? null}
              wakeFailed={page.wakeFailed}
              answeredAt={page.answeredAt ?? null}
              turn={(page as { turn?: Turn | null }).turn ?? null}
              faulted={Boolean(faulted)}
              slug={page.slug}
              conversation={!('session' in page) || page.session !== null}
              workspace
              typed={typedOver(conversation, app, { changed: page.answeredAt ?? 0, ended: w.turn?.endedAt ?? 0 }, now)}
            />
          )}
        </span>
      </div>
      {/* The microphone and the camera, in It's own bar, where nothing on the page can cover them */}
      {page && <MediaBar page={page.id} />}
      <UpdatedOverPage />
      <OthersNeed mine={(c) => c.workspace === w.key} />
      <div className="page-nav-actions">
        {page && <MediaAllowed user={user} page={page.id} title={w.title} />}
        {!phone && display && takesLock && page && page.version !== null && (
          <Lock display={display as LockableDisplay} page={{ id: page.id }} here={display.lockedTo?.slug === page.slug} />
        )}
        <Bell compact />
        {!phone && <CopyLink path={menu.path} />}
        {!phone && <FullscreenButton />}
        <MoreButton menu={menu} inView={{ title: allowed.rename && !phone, buttons: !phone }} />
      </div>
    </header>
  )

  const placeholder = typeSaid(w, statusNow, failed)
  return (
    <main className="page-view">
      {bar}
      {/* All that is said aloud of the agent is said from here, whichever of its views it is in and whatever the seat's look: what it says, as over a page, and how it stands. That It cannot be reached the bar says, once there is a page */}
      <Aloud>{w.said && now - w.said.at < SAID_FOR_MS ? wordsSaid(app, w.said.text) : ''}</Aloud>
      <Aloud>{w.call ? needsYouSaid(w.call) : unreachable && !page ? `${OUT_OF_REACH}.` : standsSaid(lineSaid, app)}</Aloud>
      <Aloud>{typedSaid(conversation, app)}</Aloud>
      {page && <ChangedAloud of={page.id} version={page.version} title={w.title} />}
      {w.archivedAt !== null && (
        <p ref={noticesEdge} className="notice" role="status">
          <span>{ARCHIVED}</span>
          {allowed.archive && (
            <button ref={nameNext} type="button" onClick={menu.onUnarchive}>
              Bring back
            </button>
          )}
        </p>
      )}
      <div key="ws" className="ws" ref={root} data-phase={phase} data-away={unreachable || undefined}>
        {w.face && phase !== 'forming' && (
          // Under the seat's sheet the page takes no press, nor the keys or a screen reader that go on past the sheet
          <div className="ws-face" ref={faceBox} inert={sheet && seatOpen && seatDrawn}>
            {page ? (
              // A new version is not a new showing: the document on the screen becomes it where it
              // stands, or one made ready behind it takes its place (Mounts), under the same seat
              <Mounts
                key={page.id}
                epoch={display?.epoch}
                opening={opening}
                artifactId={page.id as Id<'artifacts'>}
                version={page.version}
                // By the name the bar has, which is what the page is said to ask for the microphone by
                title={w.title}
                user={user}
                madeBy={{ agent: app, machine: page.machine, owner: ownerOf(page) }}
                progress={progressSaid}
                seat={seat.spot}
                onFault={(message, agentTold) => setFault({ of: `${page.id}:${page.version}`, message, agentTold })}
              />
            ) : null}
          </div>
        )}
        {phase !== 'page' && (
          <div className="ws-forming" ref={forming}>
            <Forming
              w={w}
              status={statusNow}
              now={now}
              app={app}
              allowed={allowed}
              conversation={conversation}
              doings={doings}
              agentFace={agentFace}
              onSend={onSend}
              // The button goes once it is pressed, and the keys go back to the words, but on a phone, whose keyboard would come up for it
              onStop={() => {
                stop()
                if (!phone) setFocusDock((n) => n + 1)
              }}
              stopAsked={controls.stopping}
              stopSending={stopSending}
              remedies={remedies.list}
              onRemedy={(r) => void remedy(r)}
              remedying={remedies.busy}
              startSending={startSending}
              filesNote={remedies.filesNote}
              choiceNote={remedies.choiceNote}
              failed={failed}
              placeholder={placeholder}
              seenCall={seen.kept}
              onPutAway={seen.putAway}
              focusDock={focusDock}
              startedHere={w.startedOn !== null && w.startedOn === display?.id}
              system={system}
              conversationId={conversationId}
              changing={phase === 'changing'}
              unreachable={unreachable}
            />
          </div>
        )}
        {phase === 'changing' && <canvas className="ws-cells" ref={cells} />}
        {(phase === 'page' || seatShown) && w.face && (
          <Seat
            w={w}
            tone={tone}
            line={lineSaid}
            clock={line.kind === 'working' ? clock : null}
            working={stoppable(statusNow)}
            allowed={allowed}
            conversation={conversation}
            doings={doings}
            open={seatOpen}
            onOpen={(o) => {
              setSeatOpen(o)
              setMenuOpen(false)
            }}
            onSend={onSend}
            onBoxLeft={onBoxLeft}
            placeholder={placeholder}
            words={words}
            onStop={stop}
            stopAsked={controls.stopping || w.stopping}
            onRetry={onRetry}
            retryLabel={retry?.label}
            retrying={remedies.busy}
            seenCall={seen.kept}
            onPutAway={seen.putAway}
            placement={placement}
            settling={!seat.still || !seatHeld}
            box={seatBox}
            appearing={phase === 'changing'}
            now={now}
          />
        )}
      </div>
    </main>
  )
}

/** Brought back, a workspace is archived no more, and the notice that said so goes with the keyboard on its button: it goes to the workspace's name. */
const nameNext = (el: HTMLElement | null) => handsOn(el, () => document.querySelector<HTMLElement>('.ws-title-btn'))

/** What is said of a stop that has not reached It yet, as a page's bar says it, short enough for the closed seat's one line. */
const STOP_SENDING = 'Sending the stop. Keep this tab open'
/** And of a start again, which is in this tab alone until It has it as a stop is. */
const START_SENDING = 'Sending it. Keep this tab open'

/** Whether something asked of It has been on its way for longer than an answer takes. */
function useLate(asked: boolean): boolean {
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!asked) return setLate(false)
    const timer = setTimeout(() => setLate(true), SENDING_SAID_MS)
    return () => clearTimeout(timer)
  }, [asked])
  return asked && late
}

/**
 * Whether a stop asked from the workspace is to be said to be on its way, with the tab to keep
 * open. A stop is It's to keep, and It has it only once It has answered: until then it is in this
 * tab alone, and lost with it. As on a page, that is said once it has been on its way for longer
 * than an answer takes, so that no sentence comes and goes with each answer, and the agent is said
 * to be stopping only once It says so.
 */
export function useStopSending(asked: boolean, stopping: boolean): boolean {
  return useLate(asked) && !stopping
}

/**
 * The agent's newest words for the seat at rest on a phone, which has no line for them: out beside
 * its button as they come, as a line said above a page comes out of the bubble in its bar, and in
 * again after a while, or at once as the person turns to the page or the agent calls for them, with
 * a dot on the button until they are read. Words that were `inView`, in the open seat or in the
 * conversation before the page, are read, and stay so in this tab.
 */
export function useWords(of: string, said: Workspace['said'], inView: boolean, calling: boolean, now: number): SeatWords {
  const at = said?.at ?? 0
  const readKey = `it.said.${of}`
  const [read, setRead] = useState(() => Number(sessionStorage.getItem(readKey) ?? 0))
  const [tucked, setTucked] = useState(0)
  const putAway = useCallback(() => {
    keepIn(sessionStorage, readKey, String(at))
    setRead(at)
  }, [readKey, at])
  useEffect(() => {
    if (inView && at > read) putAway()
  }, [inView, at, read, putAway])
  const fresh = said !== null && !inView && at > read && now - at < SAID_FOR_MS
  const out = fresh && !calling && at !== tucked
  useEffect(() => {
    if (fresh && calling) setTucked(at)
  }, [fresh, calling, at])
  useEffect(() => {
    if (!out) return
    const tuck = () => setTucked(at)
    // The page's frame takes the keyboard as the person presses or types in the page
    const deaf = hearFrame(tuck)
    const later = setTimeout(tuck, TUCK_MS)
    return () => {
      deaf()
      clearTimeout(later)
    }
  }, [out, at])
  return { out: out ? said.text : null, waiting: fresh && !out, putAway }
}

/** What of the seat's box is looked at for whether it moved by itself: its height, and the edges it is laid from. */
const seatEdges = (r: DOMRect): string => `${r.right} ${r.bottom} ${r.height}`

// ══ Before the page ══

interface FormingProps {
  w: Workspace
  status: NonNullable<ReturnType<typeof useWorkspace>['status']>
  now: number
  app: string
  allowed: ReturnType<typeof allowedFor>
  conversation: Said[]
  doings: { text: string; at: number }[]
  agentFace: RefObject<HTMLSpanElement | null>
  onSend: (text: string, files?: File[]) => Promise<boolean>
  onStop: () => void
  /** Whether a stop asked here is on its way to It, which has not answered. */
  stopAsked: boolean
  /** Whether that stop has been on its way for longer than an answer takes, and the person is to keep the tab open. */
  stopSending: boolean
  remedies: { r: Remedy; label: string }[]
  onRemedy: (r: Remedy) => void
  remedying: boolean
  /** Whether a start again has been on its way for longer than an answer takes, and the person is to keep the tab open. */
  startSending: boolean
  filesNote: string | null
  /** That the model chosen for it cannot be had any more, where that is so. */
  choiceNote: string | null
  failed: FailureWords | null
  placeholder: string
  seenCall: Call | null
  onPutAway: () => void
  focusDock: number
  startedHere: boolean
  system: string | null
  conversationId: string | null
  changing: boolean
  /** Whether It has not been reachable for a few seconds: what is shown may be out of date. */
  unreachable: boolean
}

/**
 * What starts a failed start again when the person types to it: Try again, which starts it as it
 * was with what they typed added; or, with files, or where as it was it would only fail again (a
 * folder that cannot be used, what was asked being too long), the composer filled in with it all,
 * at what the failure's own first remedy changes.
 */
function againBy(failed: FailureWords | null, files: boolean): Remedy {
  const first = failed?.remedies[0]
  if (!first || first === 'retry') return files ? 'edit' : 'retry'
  return first === 'machines' ? 'edit' : first
}

/** What a box to type to the agent in says while it is empty: what typing there does, as the agent stands. */
export function typeSaid(w: Workspace, status: WorkspaceStatus, failed: FailureWords | null): string {
  const app = appName(w.harness)
  if (waitsForYou(w, status)) return 'Or answer in your own words…'
  // Starting it again as it was, or opening a new start with what is typed, where as it was it would fail again
  if (typingStartsAgain(w, status))
    return againBy(failed, false) === 'retry' ? `Say something, and It starts ${app} again with it…` : `Say something to start ${app} again with…`
  return atWork(status) ? `Type to ${app} while it works…` : `Type to ${app}…`
}
/** Whether the agent is at work, or on its way to it. */
const atWork = (status: WorkspaceStatus): boolean => status === 'working' || status === 'starting' || status === 'waiting'

/** The conversation before the agent has a page, over the field the page will be made of. */
function Forming(p: FormingProps) {
  const { w, status, now, app } = p
  const field = useRef<HTMLCanvasElement>(null)
  const fieldOf = useRef<Field | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const quiet = status === 'failed' || status === 'stopped'
  const waits = waitsForYou(w, status)
  const held = heldBy(w.facts, status, heardBy(now))
  const working = !held && atWork(status)
  const tone = toneOf(status, waits, held)
  const steps = stepsOf(w, status, heardBy(now))
  const note = modeNote(w.harness, w.note)

  // The field, which ripples out from the agent's face each time it says what it is doing. It is
  // made once for the view, and what changes about it is told to it below
  // biome-ignore lint/correctness/useExhaustiveDependencies: made once for the view
  useEffect(() => {
    const canvas = field.current
    if (!canvas) return
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const f = new Field(canvas, () => p.agentFace.current?.getBoundingClientRect() ?? null, quiet, working, still)
    fieldOf.current = f
    // At rest it is drawn no more, and again where it is laid out anew or the face it glows round moves
    const again = () => f.redraw()
    const sized = new ResizeObserver(again)
    sized.observe(canvas)
    const convo = scroller.current
    if (convo?.firstElementChild) sized.observe(convo.firstElementChild)
    convo?.addEventListener('scroll', again, { passive: true })
    return () => {
      sized.disconnect()
      convo?.removeEventListener('scroll', again)
      f.stop()
      fieldOf.current = null
    }
  }, [])
  useEffect(() => fieldOf.current?.stands(quiet, working), [quiet, working])
  const doingAt = w.doing?.at
  useEffect(() => {
    if (doingAt) fieldOf.current?.ripple(1)
  }, [doingAt])
  // New words keep the newest in view, where the person was already at the bottom
  useNewest(scroller, p.conversation, true)

  const firstSaid = p.conversation.find((m) => m.first)
  // The lines before the one it is on now: the one it is on is said large, and once only, while it
  // works. Once it is not at work, the last of them is done with, and is one of the lines before
  const current = working ? doingNow(w) : null
  const before = current
    ? p.doings.filter((d) => d.at < current.at)
    : w.doing && !p.doings.some((d) => d.at === w.doing?.at)
      ? [...p.doings, w.doing]
      : p.doings
  const past = (current && before[before.length - 1]?.text === current.text ? before.slice(0, -1) : before).slice(-4)
  // Its lines among its words and the person's, each where it came, the one it is on now with them
  const told = toldInOrder(
    p.conversation.filter((m) => !m.first),
    current ? [...past, current] : past,
  )
  const clockMs =
    status === 'failed' && w.facts.ended
      ? w.facts.ended.at - w.createdAt
      : (() => {
          const s = p.unreachable || held ? null : clockSince(w, status)
          return s === null ? null : now - s
        })()
  const startsAgain = typingStartsAgain(w, status)
  const again = startsAgain ? againBy(p.failed, false) : null

  return (
    <>
      <canvas className="ws-field" ref={field} />
      <div className="ws-convo" ref={scroller}>
        <div className="ws-convo-in">
          {firstSaid && (
            <div className="ws-you-said">
              <p dir="auto">{firstSaid.text}</p>
              <FilesSent files={firstSaid.files} />
              <small>
                You, {timeOf(firstSaid.at)}
                {p.startedHere ? ' · from this screen' : ''}
              </small>
            </div>
          )}
          <div className={`ws-agent is-${tone}`}>
            <span className="ws-agent-face" ref={p.agentFace}>
              <AppMark harness={w.harness} size={17} />
            </span>
            <div className="ws-agent-col">
              <div className="ws-agent-head">
                <b>{app}</b>
                <span>{stateWord(status, waits, hasSpoken(w), p.failed, held)}</span>
                {clockMs !== null && <span className="ws-agent-clock">{clockOf(clockMs)}</span>}
              </div>
              {p.unreachable && <p className="ws-note">{OUT_OF_REACH}.</p>}
              {note && <p className="ws-note">{note}</p>}
              <div className="ws-steps">
                {steps.map((s) => (
                  <div key={s.text} className={`ws-step is-${s.kind}`}>
                    {s.kind === 'done' ? I.check() : s.kind === 'bad' ? I.x() : <span className="ws-spin" />}
                    <span>
                      {s.text}
                      {s.others && (
                        <>
                          .{' '}
                          <button type="button" className="ws-opens-b" onClick={showWorking}>
                            Show them
                          </button>
                        </>
                      )}
                    </span>
                    <span className="ws-step-t">{s.since !== undefined ? (p.unreachable ? '' : clockOf(now - s.since)) : (s.at ?? '')}</span>
                  </div>
                ))}
              </div>
              {told.map((t) =>
                'doing' in t ? (
                  <div key={`doing-${t.doing[0]!.at}`} className="ws-doing">
                    {t.doing.map((d) =>
                      d === current ? (
                        <div key={d.at} className="ws-doing-now">
                          <i />
                          <span className="ws-shimmer">
                            <bdi>{d.text}</bdi>
                          </span>
                        </div>
                      ) : (
                        <div key={`${d.at}:${d.text}`} className="ws-doing-past">
                          {I.check()}
                          <span>
                            <bdi>{d.text}</bdi>
                          </span>
                        </div>
                      ),
                    )}
                  </div>
                ) : t.said.who === 'agent' ? (
                  <p key={t.said.id} className="ws-words" dir="auto">
                    <Speaker name={app} />
                    {t.said.text}
                  </p>
                ) : (
                  <div key={t.said.id} className="ws-you-said ws-you-said--later">
                    {t.said.text && <p dir="auto">{t.said.text}</p>}
                    <FilesSent files={t.said.files} />
                    <small>
                      You, {timeOf(t.said.at)}
                      {t.said.delivery && <span className={`ws-delivery is-${t.said.delivery.is}`}> · {deliverySaid(t.said.delivery, app)}</span>}
                      <SendAgain m={t.said} onSend={p.allowed.type ? p.onSend : null} />
                    </small>
                  </div>
                ),
              )}
              {w.call && <CallCard call={w.call} shows={p.allowed.answer} className="ws-q" />}
              {!w.call && p.seenCall && <SeenCall call={p.seenCall} onPutAway={p.onPutAway} />}
              {status === 'failed' && <FailCard {...p} />}
              {status === 'stopped' && startsAgain && <Remedies {...p} />}
            </div>
          </div>
        </div>
      </div>
      {p.allowed.type ? (
        <div className="ws-dock">
          <TypeBox
            app={app}
            draftKey={w.key}
            onSend={p.onSend}
            placeholder={p.placeholder}
            className="ws-dock-in"
            focusKey={p.focusDock}
            startsAgain={startsAgain}
          >
            {stoppable(status) && p.allowed.stop && (
              <button
                type="button"
                className="ws-stopb ws-dock-stop"
                onClick={p.onStop}
                aria-disabled={p.stopAsked || w.stopping || undefined}
                title={stopTitle(status === 'unreachable')}
              >
                {I.stop()} <span>{w.stopping ? 'Stopping…' : 'Stop'}</span>
              </button>
            )}
          </TypeBox>
          <div className="ws-dock-note">
            {p.stopSending ? (
              <span>{STOP_SENDING}</span>
            ) : again === 'retry' ? (
              'Typing here starts it again, with what you type added.'
            ) : again ? (
              'What you type here goes into a new start, which you can change before it begins.'
            ) : (
              <>
                {/* A page it may open is said while it works or is still to start: one that ended its turn without one has made none */}
                {(working || held === 'waits') && (
                  <span className="ws-dock-say">When {app} opens its page, the page takes this window and this conversation moves to its corner.</span>
                )}{' '}
                <OpensOn w={w} />
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="ws-dock ws-dock--screen">
          <div className="ws-dock-screen">
            <Who w={w} tone={tone} />
            <span dir="auto">{current ? current.text : `${app} ${stateWord(status, waits, true, p.failed, held)}`}</span>
          </div>
        </div>
      )}
    </>
  )
}

/**
 * The screen the workspace's page is to open on as well, while that choice still waits: chosen
 * with its start or here, and changed here until the agent opens its page.
 */
export function OpensOn({ w }: { w: Workspace }) {
  const takesShowOn = useBackendTakes(TAKES.startShowOn)
  const takesScreens = useBackendTakes(TAKES.screens)
  const takes = takesShowOn && takesScreens
  const screens = useKept(api.displays.screens, takes ? { key: displayKey() } : 'skip', true) as
    | { id: string; name: string; here: boolean; paired: boolean; awakeUntil: number | null; lockedTo: { title: string } | null }[]
    | undefined
  const choose = useMutation(api.workspaces.showOn)
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  const shut = useMenu(box, open, () => setOpen(false))
  const others = (screens ?? []).filter((d) => d.paired && !d.here)
  // Until the screens are known its place is kept, on a phone too, where the line is there for this alone
  if (takes && screens === undefined) return <span className="ws-opens" />
  if (!takes || !others.length) return null
  const chosen = others.find((d) => d.id === w.showOn) ?? null
  const pick = (id: string | null) => {
    shut()
    void orWaits(choose({ key: w.key, displayId: id as Id<'displays'> | null, expectedSession: thisSession() })).then(
      () =>
        say(
          id ? `The page opens on ${theirs(others.find((d) => d.id === id)?.name ?? 'that screen')} as well, once it is ready.` : 'The page opens here only.',
        ),
      (err) => {
        const r = refusal(err) as ReturnType<typeof refusal> & { locked?: unknown; notPaired?: unknown }
        say(r.locked ? 'That screen is locked to another page. Unlock it under Displays.' : r.message, 'error')
      },
    )
  }
  return (
    <span className="ws-opens">
      {chosen && (
        <>
          The page opens on <b dir="auto">{chosen.name}</b> as well.{' '}
        </>
      )}
      <button type="button" className="ws-opens-b" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {chosen ? 'Change' : 'Open it on a screen as well'}
      </button>
      {open && (
        <span className="ws-menu ws-opens-pop" role="menu" aria-label="Where its page opens" ref={box}>
          <button type="button" role="menuitemradio" aria-checked={!chosen} className="ws-mi" onClick={() => pick(null)}>
            {I.screen()}
            <span>Here only</span>
            <span className="ws-mi-k">
              <RowTick on={!chosen} />
            </span>
          </button>
          {others.map((d) => (
            <button
              type="button"
              role="menuitemradio"
              aria-checked={chosen?.id === d.id}
              key={d.id}
              className="ws-mi"
              disabled={Boolean(d.lockedTo)}
              title={d.lockedTo ? `Locked to “${theirs(d.lockedTo.title)}”. Unlock it under Displays.` : undefined}
              onClick={() => pick(d.id)}
            >
              {I.screen()}
              {/* A name too long for the row is cut short, and is whole in its title */}
              <span className="pop-name" dir="auto" title={d.lockedTo ? undefined : d.name}>
                {d.name}
              </span>
              <span className="ws-mi-k">
                {d.lockedTo ? <RowSaid>locked</RowSaid> : awake(d, serverNow()) ? null : <RowSaid>asleep</RowSaid>}
                <RowTick on={chosen?.id === d.id} />
              </span>
            </button>
          ))}
        </span>
      )}
    </span>
  )
}

/** Why the start failed, in It's own words, with the command that shows the rest in a terminal, and what can be done. */
function FailCard(p: FormingProps) {
  const { w } = p
  const words = p.failed
  if (!words) return null
  // A screen that others look at has `~` for a home folder and not its person's name, but on Windows, where the command would not run with it
  const folder = p.allowed.terminal || p.system === 'win32' ? w.folderPath : folderSaid(w.folderPath)
  // Where the agent said something, its conversation is there to continue; where it did not, the app is run again as It ran it
  const command = words.showsInTerminal
    ? hasSpoken(w)
      ? (resumeCommand(w.harness, w.via, p.conversationId, folder, p.system) ?? startCommand(w.harness, folder, w.mode, p.system))
      : startCommand(w.harness, folder, w.mode, p.system, w.harness === 'claude-code' && w.via === null ? p.conversationId : null)
    : null
  return (
    <div className="ws-fail">
      <h3>
        <span className="ws-sdot" data-s="failed" />
        {words.headline}
      </h3>
      <p>
        {words.happened} {w.again ? STARTED_AGAIN : words.todo}
      </p>
      {command && (
        <div className="ws-copy">
          <span>{p.system === 'win32' ? '>' : '$'}</span>
          <code title={command}>{shortened(command)}</code>
          <button type="button" onClick={() => void copyAndSay(command, 'Command copied')}>
            {I.copy(12)} Copy
          </button>
        </div>
      )}
      <Remedies {...p} />
    </div>
  )
}

/** What can be done about a start that failed, or was stopped before it began: each as a button, with what a start again is made without. */
function Remedies(p: FormingProps) {
  return (
    <>
      {/* On the card of one that failed this is said after what happened */}
      {p.w.again && !p.failed && <p className="ws-fail-files">{STARTED_AGAIN}</p>}
      {p.filesNote && p.remedies.some((x) => x.r === 'retry') && <p className="ws-fail-files">{p.filesNote} Try again starts it without them.</p>}
      {p.choiceNote && p.remedies.some((x) => x.r === 'retry') && <p className="ws-fail-files">{p.choiceNote}</p>}
      {p.remedies.length > 0 && (
        <div className="ws-fail-a">
          {p.remedies.map((x, i) => (
            <button
              type="button"
              key={x.r}
              data-primary={i === 0 || undefined}
              aria-disabled={p.remedying || undefined}
              onClick={() => p.remedying || p.onRemedy(x.r)}
            >
              {x.label}
            </button>
          ))}
        </div>
      )}
      {p.startSending && <p className="ws-fail-files">{START_SENDING}.</p>}
    </>
  )
}
