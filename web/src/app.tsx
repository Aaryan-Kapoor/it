// The site: pairing, this display's registration, and the frame around everything else.

import { isApple, isFindKey, isWorkspaceId, NOUN, newer, TAKES } from '@it/protocol'
import { useConvex, useConvexAuth, useMutation } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import { Activity, Component, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { preconnect } from 'react-dom'
import { version } from '../package.json'
import { Aloud } from './aloud'
import { giveName } from './asked'
import { askTwice } from './backend'
import { IconGuide, IconMore, Mark } from './brand'
import { OthersNeed } from './calls'
import { stayedOn } from './composer-data'
import { Copyable } from './dialog'
import { barEdge, keepKeyboardEdge, noticesEdge } from './edges'
import { FIND_PAGE, Finder } from './finder'
import { leaveFullscreen } from './fullscreen'
import { Go } from './go'
import { noteOpen, PagesGrid } from './grid'
import { findable, noteSeen, type PageCardRow, pageCard, type WorkspaceCardRow, workspaceCard } from './grid-data'
import { keepAskingMachines } from './heard'
import { composing, DIALOG_OR_MENU, guardTyping, openInSight, scrollByKeys, stillTyping } from './keys'
import { usePageList } from './lately'
import {
  api,
  backendTakes,
  connectionIs,
  displayKey,
  doneLeaving,
  FIND_KEY,
  forgetDisplayKey,
  hasSignOutToken,
  type Id,
  isLeaving,
  keepIn,
  keepSignOutToken,
  keepTo,
  learnClock,
  learnTakes,
  loadAt,
  navigate,
  noteRegistered,
  opensChosen,
  pairedSinceRegistering,
  presentPendingSignOut,
  readClocks,
  refusal,
  reloadComes,
  reloadWhenThere,
  serverNow,
  setClockAsker,
  signOutConfirmed,
  signOutLater,
  signOutTokenSpent,
  startLeaving,
  Titled,
  useBackendTakes,
  useOpener,
  usePath,
  userAgent,
  useTitle,
  wasErasedHere,
  watchErased,
  watchSleep,
} from './lib'
import { Machines } from './machines'
import { forgetGrants } from './media'
import { closeMenus, useMenu } from './menu'
import { askForPage, type Opening, offerThrough } from './mount'
import { AskForPush, Bell, connectionBy, orWaits, say, Toasts } from './notifications'
import {
  abandonOutbox,
  anyUnsaved,
  drain,
  givenUpFor,
  outboxBelongsTo,
  outboxChanges,
  pairedForSomeone,
  recoverLeftovers,
  seenGivenUp,
  stillPairedFor,
  thisPairing,
  watchOutbox,
} from './outbox'
import { type Card, dropGoneDrafts, Grid, nearFull, PagesKept, PageView, pageAsked, sayBroughtOver, sayDeleted, useUnreachable, wasShown } from './pages'
import { hasPending, watchPending } from './pending'
import { useFits } from './pop'
import { backendClock, lastWord, startReports } from './presence'
import { guardPresses } from './press'
import { dropPushHere, hearTaps, mendPush, turnOffPush } from './push'
import { keepAsking, listsBack, listsToo, pageBeforeLists, useKept, useListsNow, useOld, useUnanswered } from './quietly'
import { ReloadNotice } from './reload'
import { isResting, OpenPages } from './resting'
import { ServiceNotice, Updated } from './service'
import { codeSeen, current, signOut as endSession, heldToken, pair, pairAsScreen, recheck, tryCodeAgain, useSession, wasScreen } from './session'
import { Displays, Settings } from './settings'
import { StarAsk } from './star'
import { StillsProvider, pages as whereFrom } from './stills'
import { tabBelongsTo } from './tab'
import { theirs } from './theirs'
import { UnlessBarReloads, UpdateBar, UpdateTop } from './update'
import { pageTiming, useUsedSender } from './used'
import { TourDialog, tourUp, useTourOpens } from './welcome'
import { openWhatsNew, useWhatsNew, WhatsNew } from './whatsnew'
import { WorkspaceView } from './workspace'
import { askedOfWorkspace } from './workspace-data'

export function App() {
  const { loaded, paired, user, session } = useSession()
  const { isLoading, isAuthenticated } = useConvexAuth()
  // Whose clicks may be sent from this browser right now: the person it is paired for, and
  // nobody else's. Which session of theirs it is goes with it, for whatever is begun under one
  outboxBelongsTo(paired ? user : null, paired ? session : null, loaded)
  // And whose is what the tab keeps through a reload
  if (loaded) tabBelongsTo(paired ? user : null, paired ? session : null)
  // A tab that was paired and did not sign itself out was signed out from elsewhere: said on the
  // pairing screen it comes to, so that whoever is at it knows why the page went. Judged before
  // anything below lets go of this tab's own leaving
  if (paired) endedHere = 'paired'
  else if (loaded && endedHere === 'paired') {
    endedHere = (isLeaving() && !forgottenHere) || wasErasedHere() ? null : 'elsewhere'
    forgottenHere = false
  }
  // Leaving is one session's doing. When the browser turns out to be under another (it was
  // paired again in another tab meanwhile), whoever is here now did not ask to leave
  const under = useRef(session)
  if (under.current !== session) {
    under.current = session
    doneLeaving()
  }
  // A sign-out the backend could not be told about at the time is told now, and again whenever
  // the connection comes back, until it has been taken
  useEffect(() => {
    void presentPendingSignOut()
    const again = () => void presentPendingSignOut()
    window.addEventListener('online', again)
    const t = setInterval(again, 60_000)
    return () => {
      window.removeEventListener('online', again)
      clearInterval(t)
    }
  }, [])
  if (!loaded) return <Splash waits />
  if (!paired) {
    doneLeaving()
    // However the session ended (the button, being forgotten from another display, or
    // everything being erased), nothing more is to be pushed to a browser that is not paired.
    // Dropping the subscription here needs no backend: the next push to it is refused, and the
    // backend forgets it.
    void dropPushHere()
    // A token still kept here means the session did not end by the Sign out button, which
    // uses its token up. It is presented now: pages left open on this display stop working,
    // and the backend stops pushing to it, without waiting to be told some other way.
    if (signOutLater()) void presentPendingSignOut()
    return <NotPaired />
  }
  if (isLoading || !isAuthenticated) return <Connecting stuck={!isLoading} />
  return <Paired />
}

/**
 * Paired, and waiting for the backend to agree. If it has said no (a token could not be
 * fetched while the connection was down, say) nothing asks it again by itself, so a display
 * nobody is standing at would wait here for ever: it starts afresh, once, and again whenever
 * the connection comes back.
 */
function Connecting({ stuck }: { stuck: boolean }) {
  useEffect(() => {
    if (!stuck) return
    let t: ReturnType<typeof setTimeout>
    // No oftener than once a minute, and for as long as it is stuck: started afresh a moment
    // ago and stuck again, it waits out the rest of the minute and then starts afresh once more
    const reload = () => {
      clearTimeout(t)
      const since = Date.now() - Number(sessionStorage.getItem('it.reconnectedAt') ?? 0)
      if (since < 60_000) {
        t = setTimeout(reload, 60_000 - since + 250)
        return
      }
      keepIn(sessionStorage, 'it.reconnectedAt', String(Date.now()))
      reloadWhenThere()
    }
    t = setTimeout(reload, 20_000)
    window.addEventListener('online', reload)
    return () => {
      clearTimeout(t)
      window.removeEventListener('online', reload)
    }
  }, [stuck])
  return <Splash note="Connecting…" waits />
}

/** How long a wait for It is shown as the mark alone before the person is told what is waited for. */
const QUIET_MS = 8000

/**
 * The mark, while something is waited for. Where what is waited for is It itself (`waits`), a
 * wait that goes on is said to be one: with It stopped, or out of reach of this device,
 * nothing else on the screen would ever change, and the person could not tell that from a
 * site that is broken. It is asked again all the while, and the site carries on when it answers.
 */
function Splash({ note, waits = false }: { note?: string; waits?: boolean }) {
  const [long, setLong] = useState(false)
  useEffect(() => {
    if (!waits) return
    const t = setTimeout(() => setLong(true), QUIET_MS)
    return () => clearTimeout(t)
  }, [waits])
  return (
    <main className="splash" role="status">
      <span className="mark">
        <Mark />
      </span>
      {note && <span className="muted">{note}</span>}
      {/* What to do, as the two commands to run, each with what it is for */}
      {long && (
        <div className="splash-help">
          <p>Can’t reach It yet. This goes on trying, and carries on by itself as soon as it answers.</p>
          <p className="splash-help-head">If it never does, on the machine It was set up on:</p>
          <ul className="splash-help-steps">
            <li>
              <span>See whether it is running</span>
              <Copyable prompt text="it status" about="See whether it is running" />
            </li>
            <li>
              <span>Start it again</span>
              <Copyable prompt text="it setup" about="Start it again" />
            </li>
          </ul>
        </div>
      )}
    </main>
  )
}

/**
 * Said where a code was not tried at all: too many wrong codes came from this browser's address
 * within a minute, and the door tries none from it until the minute is over. The code is as
 * good as it was, and how long there is to wait is said, so that the person need only wait.
 */
const waitFirst = (seconds: number): string =>
  `Too many wrong codes have come from this device in the last minute, so this one was not tried. Wait ${
    seconds >= 55 ? 'a minute' : seconds === 1 ? '1 second' : `${seconds} seconds`
  }, and then try it again.`

/** Said where It was in trouble as it was asked of a code, which says nothing of the code. */
const NOT_CHECKED = 'That code could not be checked just now.'
const CHECK_AGAIN = `${NOT_CHECKED} Try again in a moment.`

/**
 * Said where the code this browser was opened with could not be checked. It is nowhere on the
 * screen, having been taken out of the address as it came: it is kept (session.ts), and is tried
 * again by itself, or here at once.
 */
function CodeKept() {
  const [busy, setBusy] = useState(false)
  return (
    <div className="offer" role="status">
      {busy ? (
        <span>Checking the code…</span>
      ) : (
        <span className="error" role="alert">
          {NOT_CHECKED} It will try again by itself.
        </span>
      )}
      <button
        type="button"
        // Not disabled while it is asked, which would take the keyboard from it: it is pressed again where It is still in trouble
        aria-disabled={busy || undefined}
        onClick={() => {
          if (busy) return
          setBusy(true)
          void tryCodeAgain().finally(() => setBusy(false))
        }}
      >
        Try again now
      </button>
    </div>
  )
}

/**
 * Said in a browser that was opened at an address with a screen's code in it. The code is not
 * used by the address being opened: an address can be opened anywhere, and in the owner's own
 * browser, reached by another of the machine's names, it would make that browser a screen and
 * leave nothing for the screen it was made for. It is used when the person says this browser is
 * that screen. A browser that is paired already is shown it under the bar, and may decline.
 */
function ScreenOffered({ onDecline, already }: { onDecline?: () => void; already?: string | null }) {
  const { wait } = useSession()
  const [busy, setBusy] = useState(false)
  /** It could not be asked of the code when this was last pressed: the code is held still, and is as good as it was. */
  const [trouble, setTrouble] = useState(false)
  return (
    <div className={onDecline ? 'notice' : 'offer'} role="status">
      {/* A browser that is a screen already is most likely not the screen the address was sent to: it is told so, and leaving the code for that one comes first */}
      <span>
        {onDecline
          ? `This browser is already ${already ? `the screen “${theirs(already)}”` : 'a screen of It'}. This address pairs one other screen, once: leave it for that screen, unless this browser is to be paired again.`
          : 'This address pairs one screen, once. Use it here only if this browser is that screen.'}
      </span>
      {(wait !== null || trouble) && !busy && (
        <span className="error" role="alert">
          {wait !== null ? waitFirst(wait) : CHECK_AGAIN}
        </span>
      )}
      {onDecline && (
        <button type="button" disabled={busy} onClick={onDecline}>
          Leave it for the other screen
        </button>
      )}
      <button
        type="button"
        className={onDecline ? 'link' : undefined}
        // Not disabled, which would take the keyboard from it: it is pressed again where the code was not tried
        aria-disabled={busy || undefined}
        onClick={() => {
          if (busy) return
          setBusy(true)
          void pairAsScreen()
            .then((asked) => setTrouble(!asked))
            .finally(() => setBusy(false))
        }}
      >
        {busy ? 'Pairing…' : onDecline ? 'Pair this browser again' : 'Make this browser a screen of It'}
      </button>
    </div>
  )
}

/** Whether this tab was paired, and then whether its pairing ended by something done elsewhere: in another tab, or another of the person's browsers. */
let endedHere: 'paired' | 'elsewhere' | null = null
/** This display was found forgotten from another browser, and this tab is signing itself out for it. */
let forgottenHere = false

/** What a browser that is not paired shows: the command that gets a code, and where to put the code. */
function NotPaired() {
  const { code, wait } = useSession()
  // Signing out went ahead before it was confirmed that pages open on this display had stopped
  // working. They will, as soon as that is confirmed; until then the person is told the truth.
  const [note] = useState(() => {
    const had = sessionStorage.getItem('it.signout.note')
    sessionStorage.removeItem('it.signout.note')
    return had
  })
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  // Opened with a screen's code, it offers that alone, and the owner's way in only when asked for
  const [asOwner, setAsOwner] = useState(false)
  // (and not taken away where the person is typing another code already, as they may be while the one they came with is still being asked about)
  const screenOnly = code === 'screen' && !asOwner && !typed
  // Heard of from another tab too, which erased everything while this one was open
  const erased = useSyncExternalStore(watchErased, wasErasedHere)
  // What was a screen is led back as one, and to the owner's way only when asked for too: followed on a forgotten television, that made it the owner's browser
  const again = code !== 'screen' && !asOwner && !erased && wasScreen()
  const instead = (
    <button type="button" className="link door-instead" onClick={() => setAsOwner(true)}>
      Pair this browser as yours instead
    </button>
  )
  return (
    <main className="door">
      <div className="door-card">
        <h1 className="mark door-mark">
          <Mark />
        </h1>
        <p className="door-line">Pair this browser</p>
        {note === '1' && (
          <p className="door-note" role="status">
            This browser is signed out. A page that was open on this display may go on working for a moment yet; close its tab to be sure.
          </p>
        )}
        {/* Not where everything was erased, which is why it was signed out and is said below */}
        {note !== '1' && !erased && endedHere === 'elsewhere' && (
          <p className="door-note" role="status">
            This browser was signed out from another tab or another of your browsers, as when this display is forgotten there. Pair it again to use it.
          </p>
        )}
        {erased && (
          <p className="door-note" role="status">
            Everything It held is being erased. This browser is not paired with It.
          </p>
        )}
        {code === 'screen' && <ScreenOffered />}
        {code === 'kept' && <CodeKept />}
        {screenOnly && instead}
        {!screenOnly && (
          <ol className="door-steps">
            <li>
              <span className="door-n">1</span>
              {again ? (
                <div className="door-step">
                  <h2>On a browser that is paired as yours, open Displays and choose Add a display</h2>
                </div>
              ) : (
                <div className="door-step">
                  <h2>Run this on the machine It runs on</h2>
                  {/* After an erasing, two commands, one after the other: joined with &&, they were one line that Windows PowerShell refuses whole */}
                  {erased && <Copyable prompt text="it setup" />}
                  <Copyable prompt text="it site" />
                </div>
              )}
            </li>
            <li>
              <span className="door-n">2</span>
              <div className="door-step">
                <h2>{again ? 'Open the address it shows, or type its code here' : 'Open the link it prints, or type its code here'}</h2>
                <form
                  className="inline"
                  onSubmit={(e) => {
                    e.preventDefault()
                    setBusy(true)
                    // The whole address may be pasted: the code is what follows the last #
                    void pair(typed.slice(typed.lastIndexOf('#') + 1)).finally(() => setBusy(false))
                  }}
                >
                  <input
                    className="mono"
                    aria-label="Pairing code"
                    placeholder="abcd efgh ijkl mnop qrst"
                    autoCapitalize="none"
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                    maxLength={300}
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                  />
                  <button type="submit" className="primary" disabled={busy || !typed.trim()}>
                    {busy ? 'Pairing…' : 'Pair this browser'}
                  </button>
                </form>
              </div>
            </li>
          </ol>
        )}
        {wait !== null && code !== 'screen' && !busy ? (
          <p className="error" role="alert">
            {waitFirst(wait)}
          </p>
        ) : (
          code &&
          code !== 'screen' &&
          code !== 'kept' &&
          !busy && (
            <p className="error" role="alert">
              {code === 'refused' ? 'That code is wrong, has already been used, or has run out. Get a new one where it came from, and try again.' : CHECK_AGAIN}
            </p>
          )
        )}
        {again && instead}
        {!screenOnly && !again && (
          <p className="door-foot">Pairing a phone or another screen? On a browser that is already paired, open Displays and choose Add a display.</p>
        )}
      </div>
    </main>
  )
}

/** A browser It has not seen registers as a display the moment it is paired, with nothing in the way. */
function Paired() {
  const convex = useConvex()
  const { session, user, role } = useSession()
  /** Whether this browser has registered, and under which session it did: under another, it has yet to. */
  const [state, setState] = useState<{ ready: boolean; error?: string; session?: string | null }>({ ready: false })
  /** Counted up by "Try again", so that registering is asked for once more. */
  const [tries, setTries] = useState(0)
  useEffect(() => {
    let live = true
    if (isLeaving() || !session) return
    void tries
    // Its answer names what the backend takes, which is known then before anything kept here is sent
    const register = () => convex.mutation(api.displays.register, { key: displayKey(), userAgent: userAgent() }).then((r) => learnTakes(r.takes))
    ;(async () => {
      try {
        await register()
      } catch (err) {
        // The person forgot this display, and has paired this browser again since. That is them
        // bringing it back: it starts afresh, as a new display, under the session it has now.
        // So it does when the key it kept is a display's that another session still holds (this
        // browser lost its cookie and was paired again, say): that display is not this browser's
        // to be. The backend answers a screen in the same words for both, as for any display
        // that is not there, and tells only the owner's browser that a display was forgotten
        const said = refusal(err)
        if (!(said.forgotten || said.code === 'not_found') || !live || !pairedSinceRegistering(session)) throw err
        forgetDisplayKey()
        await register()
      }
      if (live) noteRegistered(session)
      // Said for the counts of how It is used, and nothing waits for it: that this display has the
      // site open, and whether it reached It at the machine's own address. A backend from before
      // this was asked refuses it, which changes nothing
      // (Asked once more where it met trouble, as the tabs of one browser that open together meet on a slow machine)
      void askTwice(convex, (calls) =>
        calls.mutation(api.displays.reached, { key: displayKey(), local: ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) }),
      ).catch(() => {})
      if (user) void drain(convex, user)
    })().then(
      () => live && setState({ ready: true, session }),
      (err) => {
        const said = refusal(err)
        // This display was forgotten, and the session it had then is still the one here. It
        // does not come back by itself: the browser signs out, and is a new display the next
        // time it is paired. Unless the session this was asked under has ended meanwhile:
        // whoever is here now was not refused
        if (said.forgotten && !live) return
        if (said.forgotten) {
          startLeaving()
          // The refused key is let go of only once the browser is really signed out. If signing
          // out fails, the person is told, and the next visit meets the same refusal and tries again.
          const failed = () => live && setState({ ready: false, error: 'This display was forgotten. Signing it out did not work; try again.' })
          void Promise.race([endSession(), new Promise<boolean>((r) => setTimeout(() => r(false), 15_000))]).then(
            (out) =>
              out
                ? // A browser paired again while this was being signed out has a key of its own here by now
                  pairedForSomeone() || forgetDisplayKey()
                : failed(),
            failed,
          )
          return
        }
        if (live) setState({ ready: false, error: said.message })
      },
    )
    return () => {
      live = false
    }
  }, [convex, session, user, tries])
  if (state.error)
    return (
      <main className="splash" role="alert">
        <span className="mark">
          <Mark />
        </span>
        <p>{state.error}</p>
        <button
          type="button"
          onClick={() => {
            doneLeaving()
            setState({ ready: false })
            setTries((n) => n + 1)
          }}
        >
          Try again
        </button>
        <button type="button" className="link" onClick={() => void endSession()}>
          Sign out
        </button>
      </main>
    )
  if (!state.ready || state.session !== session || !user) return <Splash note="Connecting…" waits />
  return (
    <Root onRefused={recheck}>
      {/* The still pictures of pages, which every grid and every open page here go by (stills.tsx): held for this pairing alone */}
      <StillsProvider key={`${session}:${user}`}>
        <Shell user={user} owner={role === 'owner'} />
      </StillsProvider>
    </Root>
  )
}

/** Said on a display whose lock ended because the page it was locked to was deleted, until it is read or another page is opened there. */
function LockEnded({ onSeen }: { onSeen: () => void }) {
  return (
    <p className="notice" role="status">
      <span>The page this display was locked to was deleted, so the display is not locked any more.</span>
      <button type="button" onClick={onSeen}>
        OK
      </button>
    </p>
  )
}

/**
 * Said to the owner who opened, in their own browser, the address they made for another screen.
 * The code in it was not used here: used, it would have made this browser a screen. It is still
 * good for the screen it was made for.
 */
function CodeForAnotherScreen() {
  return (
    <p className="notice" role="status">
      <span>This browser is already paired as yours, so the code was not used here. Open the address on the other screen.</span>
      <button type="button" onClick={codeSeen}>
        OK
      </button>
    </p>
  )
}

/**
 * Said when clicks or typed messages made in this browser were given up while no page of theirs
 * was there to say so: they waited too long to be sent, or were refused for good once their page
 * had gone. Said on every tab of the browser, under the pairing they were made under only, until
 * the person says they have seen it. It says how many, and nothing of what they were.
 */
function GivenUp({ user }: { user: string }) {
  useSyncExternalStore(watchOutbox, outboxChanges)
  const given = givenUpFor(user)
  if (!given) return <Aloud now>{''}</Aloud>
  const counted = (n: number, what: string) => (n === 1 ? `a ${what}` : `${n} ${what}s`)
  const what = [given.clicks && counted(given.clicks, 'click'), given.messages && counted(given.messages, 'typed message')].filter(Boolean).join(' and ')
  const one = given.clicks + given.messages === 1
  const said = `${what.charAt(0).toUpperCase() + what.slice(1)} from this browser could not be sent, and ${one ? 'was' : 'were'} given up. ${
    one ? 'Do it again if it is still wanted.' : 'Do them again if they are still wanted.'
  }`
  // What was given up is lost, and is said aloud from a region that was there before it
  return (
    <>
      <Aloud now>{said}</Aloud>
      <p className="notice" data-tone="bad">
        <span>{said}</span>
        <button type="button" onClick={() => seenGivenUp(user)}>
          OK
        </button>
      </p>
    </>
  )
}

/**
 * Goes on asking for what the owner's Pages asks for, while Pages is drawn and hidden, as it is
 * under a page and under the other sections. What is hidden asks for nothing, and what nobody asks
 * for is let go of: shown again, Pages would be without its pill, the bar of a newer It, the names
 * of the screens and the way to what was archived until each was answered afresh, and its cards
 * would move as each of them went and came. It is little beside the workspaces, which are asked
 * for all along.
 */
function useKeptAsked(on: boolean): void {
  const convex = useConvex()
  const screens = useBackendTakes(TAKES.screens)
  const archived = useBackendTakes(TAKES.archived)
  const models = useBackendTakes(TAKES.machineModels)
  const calls = useBackendTakes(TAKES.attention)
  const reloads = useBackendTakes(TAKES.reloadReport)
  const heard = useBackendTakes(TAKES.heard)
  useEffect(() => {
    if (!on) return
    const stops = [
      keepAskingMachines(convex, heard),
      keepAsking(convex, api.deletions.list, {}),
      ...(models ? [keepAsking(convex, api.machines.models, {})] : []),
      ...(screens ? [keepAsking(convex, api.displays.screens, { key: displayKey() })] : []),
      ...(archived ? [keepAsking(convex, api.workspaces.archived, { numItems: 0 })] : []),
      ...(calls ? [keepAsking(convex, api.attention.open, {})] : []),
      ...(reloads ? [keepAsking(convex, api.artifacts.notLoaded, {})] : []),
    ]
    return () => {
      for (const stop of stops) stop()
    }
  }, [convex, on, screens, archived, calls, reloads, heard, models])
}

/** Everything a paired browser shows. A screen is shown what a screen may use, and the owner the rest as well. */
function Shell({ user, owner }: { user: string; owner: boolean }) {
  const convex = useConvex()
  const { code, session, service } = useSession()
  const path = usePath()
  const key = displayKey()
  // What everything here stands on is kept as it was last answered where the backend fails to answer
  // it for a moment, as on a busy computer: what is open stays, with what is typed in it. Pages alone
  // needs the lists, and what else is open goes on without one that has not come yet
  const display = useKept(api.displays.mine, { key })
  const onPages = path === '/' || path === '/pages'
  // Opened by the link of a page or a workspace, that comes before the lists. And the connection to
  // the port pages are shown from is made while it is asked for: a browser makes it only once it
  // has an address to go to there, which is a trip more to It and back
  useState(() => {
    if (!A_PAGE.test(path)) return
    preconnect(whereFrom())
    if (owner) pageBeforeLists()
  })
  /** Asks something ahead of the view that asks it itself, for long enough that the view is there by then and finds it answered. */
  const early = useRef(new Set<() => void>())
  const askEarly = useCallback(
    (query: FunctionReference<'query'>, args: Record<string, unknown>) => {
      const stop = keepAsking(convex, query, args)
      const end = () => {
        clearTimeout(over)
        early.current.delete(end)
        stop()
      }
      const over = setTimeout(end, EARLY_MS)
      early.current.add(end)
    },
    [convex],
  )
  const askPage = useCallback(
    (slug: string) => askEarly(api.artifacts.get, service?.functions === 'current' ? { slug, history: false } : { slug }),
    [askEarly, service],
  )
  // What is at the address this tab was opened at is asked for together with this display, and not after it. Nothing of it is drawn before the display is known
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for that address
  useEffect(() => {
    const slug = safeDecode(/^\/p\/([^/]+)$/.exec(path)?.[1])
    const workspace = /^\/w\/([^/]+)$/.exec(path)?.[1]
    if (slug) askPage(slug)
    else if (workspace && isWorkspaceId(workspace) && backendTakes(TAKES.workspaces))
      for (const query of askedOfWorkspace()) askEarly(query, { key: workspace })
    return () => {
      for (const end of [...early.current]) end()
    }
  }, [])
  // The site's own controls say they were used under what this display was told of the counts (used.ts)
  useUsedSender(convex, display?.counting)
  useEffect(offerThrough, [])
  useEffect(keepKeyboardEdge, [])
  useEffect(guardPresses, [])
  useEffect(guardTyping, [])
  useEffect(scrollByKeys, [])
  const pages = usePageList(!onPages)
  // What was pressed on a page a moment ago holds the lists back no longer once another view is opened
  const listsNow = useListsNow()
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change of the address is a reason
  useEffect(listsBack, [path])
  useEffect(() => {
    if (pages) dropGoneDrafts(user, pages)
  }, [pages, user])
  // Keep a grid the person has visited, for when they come back to it from a page or from another
  // section. A direct link to a page or a section needs no grid.
  const beenOnGrid = useRef(false)
  useEffect(() => {
    if (path === '/' || path === '/pages') beenOnGrid.current = true
  }, [path])
  // The browser's tab is named for the section that is open, as a page and a workspace name theirs. Pages, the front of the site, is It itself
  useTitle(path === '/settings' ? 'Settings' : owner && path === '/machines' ? 'Machines' : owner && path === '/displays' ? 'Displays' : null)
  // A click starts the ordinary request for a showing while the page's details load.
  // Only the matching page on this display can take that request, and only once.
  const clicked = useRef<{
    path: string
    scope: string
    id: string
    request: ReturnType<typeof askForPage>
    timing: ReturnType<typeof pageTiming>
    at: number
  } | null>(null)
  const scope = JSON.stringify([session, key, display?.epoch])
  /** Whether all this is still there: nothing is asked for again for a tab that was signed out meanwhile. */
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])
  /** Asks for the showing of a page that is about to be shown at an address, or is gone to there now. */
  const askAhead = useCallback(
    (path: string, page: { id: string; version: number | null }) => {
      if (page.version === null) return
      // The page that was open a moment ago is there still, and needs no showing of its own
      if (isResting(path)) return
      const timing = pageTiming()
      const request = askForPage(convex, page.id as Id<'artifacts'>, () => here.current && (location.pathname === path || clicked.current?.path === path))
      // The person may leave before the view takes the request and handles its failure.
      void request.catch(() => {})
      clicked.current = { path, scope, id: page.id, request, timing, at: performance.now() }
    },
    [convex, scope],
  )
  const openCard = useCallback((card: Card) => askAhead(`/p/${card.slug}`, card), [askAhead])
  const takeOpening = useCallback<Opening>(
    (id) => {
      const pending = clicked.current
      clicked.current = null
      if (pending?.id === id && pending.path === location.pathname && pending.scope === scope && performance.now() - pending.at < AHEAD_MS) return pending
      return undefined
    },
    [scope],
  )
  useEffect(() => {
    if (clicked.current?.path !== path || clicked.current.scope !== scope) clicked.current = null
  }, [path, scope])
  useEffect(() => {
    // Until the showing takes the request, the shell owns its clock.
    const away = () => {
      if (clicked.current && document.visibilityState !== 'visible') clicked.current.timing = null
    }
    document.addEventListener('visibilitychange', away)
    return () => document.removeEventListener('visibilitychange', away)
  }, [])
  // The tour's first page, put up before this browser was paired, is gone to as the browser first comes to its pages, on a display agents may use
  useTourOpens(pages, path, display, owner)
  // Where the backend has workspaces, the owner's front screen is the grid of their pages and workspaces, with the pill that starts an agent. A screen's is their pages, with the workspaces that have none yet beside them, and no pill
  const workspaces = useBackendTakes(TAKES.workspaces)
  const ownersGrid = workspaces && owner
  // A screen that is locked to a page has no use for them: the lock says the page's name, and neither its pages nor the finder is offered there
  const workspaceList = useKept(api.workspaces.list, workspaces && (owner || !display?.lockedTo) ? {} : 'skip', !onPages) as WorkspaceCardRow[] | undefined
  // A screen's pages wait for the workspaces, which say which of them have a card and which were put away, as the owner's grid waits for them
  const gridPages = owner || !workspaces || workspaceList ? pages : undefined
  // What the grid has a card for, which the bar counts and the finder lists: with workspaces, each of them and every page that is no workspace's face
  const listed = useMemo(() => gridPages && findable(gridPages as PageCardRow[], workspaceList), [gridPages, workspaceList])
  /** The address of a page or a workspace that is not there, for as long as it is open. That is said under the site's bar, as of an address that is none of the site's: there is no page to have one over it. One that comes to be there is shown, as where an agent makes the page it gave the link of: `listed` says that It named one there all the while, which is asked for no second time. */
  const [noneAt, setNoneAt] = useState<{ path: string; listed: boolean } | null>(null)
  const slugAt = safeDecode(/^\/p\/([^/]+)$/.exec(path)?.[1])
  const listedAt = slugAt !== undefined ? pages?.some((p) => p.slug === slugAt) === true : workspaceList?.some((w) => path === `/w/${w.key}`) === true
  if (noneAt !== null && (noneAt.path !== path || (listedAt && !noneAt.listed))) setNoneAt(null)
  /** The workspace It last gave this tab, and the page it said that it shows. An archived one is in no list here, and is this person's all the same; and one opened by its link is there before the lists are. */
  const [givenHere, setGivenHere] = useState<{ workspace: string; slug: string | null } | null>(null)
  const given = useCallback((workspace: string, slug: string | null) => setGivenHere({ workspace, slug }), [])
  /** What the page at an address said itself of the workspace that shows it, or none, where it was asked before the list was there. */
  const [itself, setItself] = useState<{ slug: string; workspace: string | null } | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [stillIn, setStillIn] = useState(false)
  // What is typed into the search, the finder and the tour's dialog, which the bar opens and the shell shows
  const [query, setQuery] = useState('')
  /** Whether Pages shows what was archived, which is searched though nothing else may be left on Pages. */
  const [inArchived, setInArchived] = useState(false)
  const [finding, setFinding] = useState(false)
  // Gone from the page this tab was opened at, told that there is none, or looking for another, the person needs the lists now
  useEffect(() => {
    if (!A_PAGE.test(path) || noneAt !== null || finding) listsToo()
  }, [path, noneAt, finding])
  const [tour, setTour] = useState(false)
  const closeFinder = useCallback(() => setFinding(false), [])
  const closeTour = useCallback(() => setTour(false), [])
  // What's new, opened from the bar's More menu or from the pill's first word, and by nothing else
  const [news, closeNews] = useWhatsNew()
  // The finder opens on its key from anywhere on the site but a dialog, a page included, whose script tells the site of the key (mount.tsx)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!isFindKey(e)) return
      e.preventDefault()
      // Not over a dialog, which keeps the keyboard to itself: Tab in the finder would go to the dialog under it
      if (openInSight()) return
      // Before it, so that one Escape closes the finder alone, and the keyboard is then on what had opened the menu
      closeMenus()
      setFinding(true)
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])
  // Where the owner's grid has workspaces among its cards, and the views beside it
  const owners = ownersGrid && !display?.lockedTo
  useKeptAsked(owners && (beenOnGrid.current || path === '/' || path === '/pages'))

  // Presence, so a notification knows whether this display is open. The answer carries the
  // backend's clock, which is what "recent" is judged by everywhere on the site.
  useEffect(() => {
    let live = true
    let asking = false
    const beat = () => {
      // One at a time: a tab that is hidden and shown again while the backend is slow to answer does not ask once more each time
      if (asking || document.visibilityState !== 'visible') return
      asking = true
      // Trouble the backend had for a moment is got past by asking once more, a second or two
      // on, and is then written nowhere. Left to the next beat, a minute later, the display
      // would be taken for closed and the backend's clock go unlearned for that minute
      // Each asking is timed by itself, by a clock that only goes forward and by the browser's
      // own, so that how far out the backend's clock as learned from it can be is known, and an
      // answer that came back late, or was taken in late, or was slept through, is not taken for
      // one that says the time now
      askTwice(
        convex,
        (calls) => {
          const sent = readClocks()
          return calls.mutation(api.displays.heartbeat, { key }).then((r) => ({ ...r, trip: { sent, back: readClocks() } }))
        },
        () => live,
      )
        .then(
          (r) => {
            learnClock(r.now, r.trip)
            learnTakes(r.takes)
          },
          () => {},
        )
        .finally(() => {
          asking = false
        })
    }
    beat()
    const t = setInterval(beat, 60_000)
    document.addEventListener('visibilitychange', beat)
    // A tab that cannot say when it said something, as after the machine slept, asks at once
    const unask = setClockAsker(beat)
    // It may have been stopped to put another version of it back: what that one takes is asked as
    // the connection returns, and not up to a minute later, when it would refuse what this tab sends
    let connected = convex.connectionState().isWebSocketConnected
    const deaf = convex.subscribeToConnectionState((s) => {
      if (s.isWebSocketConnected && !connected) beat()
      connected = s.isWebSocketConnected
    })
    return () => {
      live = false
      deaf()
      clearInterval(t)
      document.removeEventListener('visibilitychange', beat)
      unask()
    }
  }, [convex, key])

  // What this tab says of itself, so that an agent's page goes to the display the person is
  // using: under the pairing and the sign-out number this display has now, and only where the
  // backend names it, which is asked each time it would be sent
  const epoch = display?.epoch
  useEffect(() => {
    if (epoch === undefined || !session) return
    // A report is counted against the display, which all of the browser's tabs are, and tabs that
    // report in the same instant on a slow machine are in each other's way there and not after it:
    // the backend gave up on such a report as a write that kept clashing, and the site wrote that as
    // an error (seen on the slower Mac runner). Nothing was lost but the report itself, which
    // the next one put right within a minute, so it is sent once more a moment later, quietly
    return startReports(
      (r) =>
        askTwice(convex, (calls) =>
          calls.mutation(api.displays.report, {
            key,
            epoch,
            expectedSession: session,
            ...r,
            // How large this tab's window is, which tells the site what device to draw this screen as, where the backend takes it
            ...(backendTakes(TAKES.screens) ? { viewport: { width: Math.max(1, Math.round(innerWidth)), height: Math.max(1, Math.round(innerHeight)) } } : {}),
          }),
        ),
      () => backendTakes(TAKES.displayReports),
      {
        document,
        window,
        now: () => performance.now(),
        clock: backendClock,
        // And the report a closing tab makes goes the way that outlasts the tab
        last: (r) => lastWord(r, { key, epoch, expectedSession: session }, heldToken()),
        takesUsedAt: () => backendTakes(TAKES.displayUsedAt),
      },
    )
  }, [convex, key, epoch, session])

  // What is pressed while It cannot be reached is said to wait, and a machine is judged by what was last heard of it
  useEffect(() => {
    connectionBy(() => convex.connectionState().isWebSocketConnected)
    connectionIs(convex.connectionState().isWebSocketConnected)
    const deaf = convex.subscribeToConnectionState((s) => connectionIs(s.isWebSocketConnected))
    const unwatch = watchSleep()
    return () => {
      deaf()
      unwatch()
    }
  }, [convex])

  // Clicks that were waiting to be sent go when the connection comes back: when the browser
  // says it is online again, and when the connection to the backend itself is made again,
  // which the browser does not always notice. And a click another tab of this browser kept
  // goes from here if that tab is closed before it has sent it
  useEffect(() => {
    const go = () => void drain(convex, user)
    window.addEventListener('online', go)
    let connected = convex.connectionState().isWebSocketConnected
    const stop = convex.subscribeToConnectionState((s) => {
      if (s.isWebSocketConnected && !connected) go()
      connected = s.isWebSocketConnected
    })
    const deaf = recoverLeftovers(convex, user)
    return () => {
      window.removeEventListener('online', go)
      stop()
      deaf()
    }
  }, [convex, user])

  // The token that signs this display out is fetched while the browser is paired, so that it
  // is there if the backend cannot be reached at the moment the person signs out
  // It is fetched again whenever it may have been used up or gone stale: every few hours, when
  // the connection returns, soon after a fetch that failed, and after a sign-out that did not
  // go through (`tokenWanted`).
  const [tokenWanted, setTokenWanted] = useState(0)
  /** The number the display is at, as last heard, for judging a token when it arrives. */
  const epochNow = useRef<number | undefined>(undefined)
  epochNow.current = display?.epoch
  // The display's number has moved (a sign-out that was still owed has just been taken, say):
  // the token kept here was for the old number and does nothing any more, so another is fetched
  const displayAt = display?.epoch
  const displayIs = display?.id
  useEffect(() => {
    if (displayAt !== undefined && displayIs !== undefined && signOutTokenSpent(user, { id: displayIs, epoch: displayAt })) setTokenWanted((n) => n + 1)
  }, [displayAt, displayIs, user])
  useEffect(() => {
    let live = true
    let soon: ReturnType<typeof setTimeout> | undefined
    const fetchIt = () => {
      clearTimeout(soon)
      askTwice(
        convex,
        (calls) => calls.action(api.displays.signOutToken, { key }),
        () => live,
      ).then(
        (r) => {
          // One that arrives once signing out has begun is already out of date, and is not kept
          if (!live || isLeaving()) return
          // Nor is one the display has already passed (a sign-out still owed was taken while
          // this was on its way): another is asked for, a little later
          if (epochNow.current !== undefined && r.raisesTo <= epochNow.current) soon = setTimeout(fetchIt, 2000)
          else keepSignOutToken(r.token, user, r.raisesTo, r.display)
        },
        () => {
          if (live) soon = setTimeout(fetchIt, 30_000)
        },
      )
    }
    void tokenWanted
    fetchIt()
    const t = setInterval(fetchIt, 6 * 3_600_000)
    window.addEventListener('online', fetchIt)
    return () => {
      live = false
      clearInterval(t)
      clearTimeout(soon)
      window.removeEventListener('online', fetchIt)
    }
  }, [convex, key, tokenWanted, user])

  // The backend's record says notifications are on here; the browser may have dropped its
  // subscription since (it was signed out for a while, say). The two are made to agree, once.
  const pushOn = display?.push
  useEffect(() => {
    if (pushOn) void mendPush(convex)
  }, [pushOn, convex])

  // A display locked to a page keeps to it, whatever address is opened on it: all but its
  // settings, where it is unlocked and a screen signs itself out, lead back to the page. Nothing on
  // the site takes it elsewhere while it is locked (`keepTo`), and an address typed or kept from
  // before is put right here
  const lockedTo = display?.lockedTo?.slug
  keepTo(lockedTo === undefined ? null : `/p/${encodeURIComponent(lockedTo)}`)
  useEffect(() => () => keepTo(null), [])
  // It is offered no other page to find either: the finder's keys pressed on it, or the finder open
  // as it is locked, are forgotten, and do not bring the finder up once the display is unlocked
  useEffect(() => {
    if (finding && lockedTo !== undefined) setFinding(false)
  }, [finding, lockedTo])
  useEffect(() => {
    if (lockedTo === undefined) return
    const page = `/p/${encodeURIComponent(lockedTo)}`
    if (path === page || path === '/settings') return
    // Locked from another screen while the person was typing in another page: as where an agent brings one up over it
    const had = pageAt(path, pages, givenHere)
    if (had && had !== lockedTo) {
      stillTyping()
      sayBroughtOver(had)
    }
    navigate(page, true)
  }, [lockedTo, path, pages, givenHere])

  // That its lock ended with its page is said until it is read, or whoever is at the display opens
  // another page, which it would else lie over. An agent's page that comes up there puts it away as
  // it is asked for (`askedOnto` in the backend)
  const lockEnded = display?.lockEnded === true
  const lockEndedSeen = useCallback(() => void convex.mutation(api.displays.lockEndedSeen, { key }).catch(() => {}), [convex, key])
  const endedAt = useRef<string | null>(null)
  useEffect(() => {
    if (!lockEnded) {
      endedAt.current = null
      return
    }
    endedAt.current ??= path
    if (path !== endedAt.current && /^\/[pw]\//.test(path)) lockEndedSeen()
  }, [lockEnded, path, lockEndedSeen])

  // This display was forgotten from somewhere else: it is signed out here too
  const wasRegistered = useRef(false)
  /** Whether this part of the site is still on screen: what was started for it stops when it is not. */
  const shellHere = useRef(true)
  useEffect(() => {
    shellHere.current = true
    return () => {
      shellHere.current = false
    }
  }, [])
  useEffect(() => {
    if (display) wasRegistered.current = true
    else if (display === null && wasRegistered.current) {
      // Its record is gone. Either the person forgot this display from somewhere else, and it
      // is signed out here too; or it was let go to make room while this tab sat in the
      // background, and it registers again.
      wasRegistered.current = false
      const began = thisPairing()
      convex.query(api.displays.wasForgotten, { key }).then(
        (forgotten) => {
          // Answered late, after the session it was asked under ended: it says nothing about whoever is here now
          if (!shellHere.current || !stillPairedFor(user, began)) return
          // Let go to make room: it is simply registered again, and carries on
          if (!forgotten) {
            // Tried until it works: registering can be refused for a while (too many at once,
            // or no room yet), and a display left unregistered can show nothing
            const again = (tries: number) =>
              void convex.mutation(api.displays.register, { key, userAgent: userAgent() }).catch((err) => {
                // A key that is refused for good is not asked with again: it was forgotten, or is another browser's
                if (refusal(err).forgotten || refusal(err).code === 'not_found' || !shellHere.current) return
                setTimeout(() => again(tries + 1), Math.min(5000 * 2 ** tries, 300_000))
              })
            return again(0)
          }
          forgottenHere = true
          startLeaving()
          abandonOutbox(user)
          // If signing out does not work, the site starts again: registering is then refused, and
          // that screen says what happened and offers to try again
          void Promise.race([endSession(), new Promise<boolean>((r) => setTimeout(() => r(false), 15_000))]).then(
            // The key is let go of only if the browser has not been paired again meanwhile: by then it is that pairing's
            (out) => (out ? pairedForSomeone() || forgetDisplayKey() : reloadWhenThere()),
            reloadWhenThere,
          )
        },
        () => {},
      )
    }
  }, [display, convex, key, user])

  // An agent, or the person from another screen, asked for a page to be brought up here. What
  // counts as new is anything after the request this browser last took up, so no clock is
  // compared with another. Kept for every tab of the browser and from one visit to the next, so
  // that one asked while the site was closed here comes up when it is next opened, as the person
  // and the agent were told; one taken up already, or asked before another, does not. A browser
  // that has taken up none, as one paired a moment ago, takes what was asked before it as seen
  const shownKey = `it.shownAt.${user}`
  const shownAt = useRef<number | null>(localStorage.getItem(shownKey) === null ? null : Number(localStorage.getItem(shownKey)))
  /** Whether what was asked onto this display before the site was opened is still to be looked at. */
  const opening = useRef(true)
  // Only a tab in view goes to it. One out of sight stays at what it has, with what is typed there,
  // and goes to it as it is next looked at, unless another tab has brought it up by then
  const inView = useSyncExternalStore(watchView, () => document.visibilityState !== 'hidden')
  const waited = useRef(false)
  // Another tab may have taken up a later one meanwhile: what is kept only goes forward. Where the
  // browser has no room for it, this tab goes by its own, and one opened afresh starts from there
  const taken = useCallback((at: number) => void keepIn(localStorage, shownKey, String(Math.max(at, Number(localStorage.getItem(shownKey) ?? 0)))), [shownKey])
  useEffect(() => {
    if (display === undefined || display === null) return
    const showing = display.showing
    if (shownAt.current === null) {
      shownAt.current = showing?.at ?? 0
      taken(shownAt.current)
      return
    }
    // The site was opened at something else than its first view, by a link or a notification: that is
    // what the person asked for now, and an older request does not take them from it
    if (opening.current && !['/', '/pages'].includes(location.pathname)) {
      opening.current = false
      if (showing) shownAt.current = Math.max(shownAt.current, showing.at)
      return taken(shownAt.current)
    }
    if (!showing || showing.at <= shownAt.current) {
      opening.current = false
      return
    }
    if (!inView) {
      waited.current = true
      return
    }
    if (waited.current && showing.at <= Number(localStorage.getItem(shownKey) ?? 0)) {
      waited.current = false
      opening.current = false
      shownAt.current = showing.at
      return
    }
    // Not before the pages are known as they are now, which say whether it is a workspace's page, to be shown as that
    if (pages === undefined || !listsNow) {
      listsToo()
      return listsBack()
    }
    waited.current = false
    opening.current = false
    shownAt.current = showing.at
    taken(showing.at)
    // The tour's dialog is the way to ask an agent for the tour, and what an agent brings up
    // after it is most often that tour: left open, it would lie over the page it asked for
    setTour(false)
    // The page asked for is already in front at its own address: nothing moves, and the version
    // that comes is taken where it stands, with what the person has typed in it
    if (location.pathname === `/p/${encodeURIComponent(showing.slug)}`) return
    // What the person is typing now was not meant for what comes up
    stillTyping()
    // The page a workspace shows is shown as that workspace, with its agent's seat, and the workspace
    // already open stays as it is. Another of the workspace's pages is shown as itself
    const workspace = facesOf(pages).find((p) => p.slug === showing.slug)?.workspace
    if (workspace) {
      // One the person started here and stayed on Pages for takes them nowhere while they are on Pages or a view beside it: its card shows the page
      if (stayedOn(workspace) && BESIDE_PAGES.includes(location.pathname)) return
      if (location.pathname === `/w/${workspace}`) return
    }
    const had = pageAt(location.pathname, pages, givenHere)
    if (had) sayBroughtOver(had)
    navigate(workspace ? `/w/${workspace}` : `/p/${encodeURIComponent(showing.slug)}`)
  }, [display, shownKey, taken, pages, listsNow, inView, givenHere])

  /**
   * Whether this tab can go to an address by itself for a notification that was tapped. Not on a
   * display that is locked or not known yet, with something open over what is shown, with the site
   * of an earlier It, with no connection, or to what stands here already and could not be shown.
   */
  const inPlace = (to: string): boolean =>
    convex.connectionState().isWebSocketConnected &&
    display != null &&
    display.lockedTo == null &&
    !(service?.version !== undefined && newer(service.version, version)) &&
    !openInSight(DIALOG_OR_MENU) &&
    !(to === location.pathname && openInSight(NOT_SHOWN))
  /**
   * Goes to the address of a notification that was tapped, or gives nothing where this tab is not
   * to be taken anywhere. It goes there as for a press, once It has just answered it: a tab that
   * slept may take its connection for one that is there, and would wait on it at length. Otherwise
   * it loads itself anew there, with what the person had typed in the page kept for them. So it does
   * with a press still on its way, which is kept in the browser and sent from there. Where this tab
   * has gone elsewhere while It was waited for, by the person, by a later tap or for an agent, that
   * came last, and the tap takes them nowhere.
   */
  const taps = useRef(0)
  const goTapped = (to: string): (() => Promise<void>) | null => {
    if (!(A_PAGE.test(to) || to === '/') || leaving || stillIn) return null
    return async () => {
      // It is what the person asks for now: what an agent brought up here before it, and nobody
      // had seen, does not take them from it. What one brings up from here on is shown as ever
      if (shownAt.current !== null) {
        shownAt.current = Math.max(shownAt.current, display?.showing?.at ?? 0)
        taken(shownAt.current)
      }
      opening.current = false
      waited.current = false
      const tap = ++taps.current
      if (inPlace(to)) {
        const from = location.pathname
        const by = Date.now() + THERE_MS
        const answered = Promise.race([
          convex.mutation(api.displays.heartbeat, { key }).then(
            () => true,
            () => false,
          ),
          new Promise<boolean>((r) => setTimeout(r, THERE_MS, false)),
        ])
        // The page is asked for meanwhile, by what the list says is there
        const slug = pageAt(to, pages, null)
        const page = (pages as { id: string; slug: string; version: number | null; face?: boolean }[] | undefined)?.find((p) => p.slug === slug)
        if (slug && page && to !== location.pathname) {
          // (one that a workspace shows is asked for as the workspace is gone to, where its own address leads in the owner's browser)
          if (!page.face || to.startsWith('/w/')) askAhead(to, page)
          askPage(slug)
        }
        // (looked at by the clock as well, since a browser is late with the timers of a tab nobody looks at)
        const there = (await answered) && Date.now() <= by
        const elsewhere = tap !== taps.current || location.pathname !== from
        if (!elsewhere && there && canGo.current(to)) {
          const had = pageAt(location.pathname, pages, givenHere)
          if (had && location.pathname !== to) sayBroughtOver(had)
          return navigate(to)
        }
        if (clicked.current?.path === to && location.pathname !== to) clicked.current = null
        if (elsewhere) return
      }
      loadAt(to)
    }
  }
  const canGo = useRef(inPlace)
  canGo.current = inPlace
  const tapped = useRef(goTapped)
  tapped.current = goTapped
  useEffect(() => hearTaps((to) => tapped.current(to)), [])

  const signOut = async () => {
    // The paired view goes at once. Then, as far as each can be done: nothing more is pushed
    // to this browser, and pages already open on this display stop working. None of that is
    // allowed to hold up signing out, whatever the connection is doing.
    setLeaving(true)
    startLeaving()
    // The session this is ending. Asked about before every step that waits: the browser being
    // paired again counts as someone else, since that is not the session they asked to end
    const began = thisPairing()
    const within = <T,>(p: Promise<T>, ms: number) =>
      Promise.race([p.catch(() => undefined), new Promise<undefined>((r) => setTimeout(() => r(undefined), ms))])
    await within(
      turnOffPush(convex, () => stillPairedFor(user, began)),
      3000,
    )
    // Each step below waits on the network, and the connection it uses is that of whichever
    // session is here at that moment. If this session ended meanwhile and there is another,
    // nothing more of this is done: it would end the other one's pages and sign it out.
    const mine = () => {
      if (stillPairedFor(user, began)) return true
      // Whoever is here now did not ask to leave: they are not left looking at "Signing out"
      doneLeaving()
      setLeaving(false)
      return false
    }
    if (!mine()) return
    // The backend is told, and it tells the part of It that shows pages, which is what
    // actually stops pages already open here. If the backend does not confirm in time, the
    // display's own sign-out token is left to be presented as soon as the backend can be reached.
    const told = await Promise.race([
      convex.mutation(api.displays.signOut, { key }).then(
        (r) => r.job,
        () => null,
      ),
      new Promise<null>((r) => setTimeout(() => r(null), 4000)),
    ])
    if (!mine()) return
    let ended = false
    if (told) {
      signOutConfirmed()
      // The backend goes on telling it until it confirms, whatever happens here. This only
      // finds out whether it already has, so that the person can be told the truth.
      for (let i = 0; i < 8 && !ended; i++) {
        ended = (await within(convex.query(api.displays.signOutConfirmed, { job: told }), 1500)) === true
        if (!ended) await new Promise((r) => setTimeout(r, 400))
      }
    } else if (hasSignOutToken(user, display)) {
      signOutLater()
      void presentPendingSignOut()
    } else {
      // The backend could not be told, and there is nothing to leave behind that would tell it
      // later. Signing out now would leave pages open on this display working, so it is not
      // done: the person is told, and can try again.
      doneLeaving()
      setLeaving(false)
      setStillIn(true)
      setTokenWanted((n) => n + 1)
      return
    }
    if (!mine()) return
    // Asked about again the next time this browser is paired, not before
    localStorage.removeItem('it.pushAsked')
    // What this screen allowed pages to record ends with its pairing, and what records stops
    forgetGrants(user)
    if (!ended) keepIn(sessionStorage, 'it.signout.note', '1')
    // The one step that matters most. If it cannot be done, the person is told so plainly:
    // someone who walks away believing they signed out, and did not, is worse off than before.
    const out = await Promise.race([endSession(), new Promise<boolean>((r) => setTimeout(() => r(false), 15_000))])
    if (!out) {
      doneLeaving()
      setLeaving(false)
      setStillIn(true)
      // Whatever token there was has been used or put aside: a new one is fetched in case the
      // person stays, so that the next sign-out has one too
      setTokenWanted((n) => n + 1)
      sessionStorage.removeItem('it.signout.note')
    }
    // The browser was paired again in another tab while this went on, and nothing was ended:
    // there is nothing to say on the pairing screen, which is not where this browser is
    else if (current().paired) sessionStorage.removeItem('it.signout.note')
  }
  // It's fullscreen is a page's, a workspace's too: going from the page to the rest of the site
  // leaves it, and going on to another page, as an agent may bring one up, keeps it
  const onPage = A_PAGE.test(path)
  useEffect(
    () =>
      onPage
        ? () =>
            void leaveFullscreen().catch(() => {
              // The browser stayed fullscreen, which Escape still leaves
            })
        : undefined,
    [onPage],
  )

  // The card that is open is noted for the grid, as the one the keys go back to, on a screen too,
  // whose remote has only the arrows. And for the owner's as seen, when it is opened and again when
  // it is left, since what its agent did while the person looked at it they saw. A page that is a
  // workspace's face is that workspace's card too. One that is not among this person's is none of
  // theirs, as where the browser was paired anew under a tab that had another's open
  const openWorkspace = workspaces ? /^\/w\/([^/]+)$/.exec(path)?.[1] : undefined
  const openSlug = openWorkspace ? undefined : safeDecode(/^\/p\/([^/]+)$/.exec(path)?.[1])
  const openPage = openSlug
    ? (pages?.find((p) => p.slug === openSlug) as { title: string; workspace?: string | null; face?: boolean; shownAs?: string } | undefined)
    : undefined
  const openFaceOf = openPage?.face ? (openPage.workspace ?? undefined) : undefined
  const openFace = openWorkspace ? pageAt(path, pages, givenHere) : undefined
  // A workspace gone to from within the site, by its card, the finder or a notification: the page it
  // shows is asked for with it, as a page is as its card is pressed, and not once the workspace has
  // said which that is and that page what it is. The list says which it is. Where the workspace has
  // come to show another since, what was asked for is let go of, and the other is asked for as ever
  // biome-ignore lint/correctness/useExhaustiveDependencies: as it is come to, and not again for a list that comes after
  useLayoutEffect(() => {
    const face = openWorkspace && (pages as { id: string; slug: string; version: number | null }[] | undefined)?.find((p) => p.slug === openFace)
    if (face && clicked.current?.path !== path) askAhead(path, face)
  }, [path])
  useEffect(() => {
    if (openWorkspace || openSlug) noteOpen(openWorkspace ? { workspace: openWorkspace } : { slug: openSlug })
  }, [openWorkspace, openSlug])
  const openIsTheirs =
    listedAt || (openWorkspace !== undefined && givenHere?.workspace === openWorkspace) || (openSlug !== undefined && itself?.slug === openSlug)
  useEffect(() => {
    if (!owners || !openIsTheirs || !(openWorkspace || openSlug)) return
    const cards = [
      ...(openWorkspace ? [workspaceCard(openWorkspace)] : []),
      ...(openSlug ? [pageCard(openSlug)] : []),
      ...(openFaceOf ? [workspaceCard(openFaceOf)] : []),
    ]
    const seen = () => {
      for (const card of cards) noteSeen(card, serverNow(), user)
    }
    seen()
    window.addEventListener('pagehide', seen)
    return () => {
      seen()
      window.removeEventListener('pagehide', seen)
    }
  }, [owners, openIsTheirs, openWorkspace, openSlug, openFaceOf, user])
  // The grid of pages answers at `/pages` too, and is shown at `/`, unless a page was brought up here meanwhile, just above
  useEffect(() => {
    if (path === '/pages' && location.pathname === path) navigate('/', true)
  }, [path])
  // The page a workspace shows is at the workspace's address, in the owner's browser on a display that is not locked
  const pagesUnknown = useUnanswered(api.artifacts.list, {})
  // One that the list had a moment ago is gone by as it was then. Any other may have been made since
  const inList = listsNow || pages?.some((p) => p.slug === slugAt) === true
  const holding = useOneAddress(
    path,
    inList ? (pages ?? (pagesUnknown ? null : undefined)) : undefined,
    itself?.slug === slugAt ? itself?.workspace : undefined,
    owner && display !== undefined && lockedTo === undefined,
    workspaces,
  )
  // An address with a slash at its end, as some apps add to a link they pass on, is the address without it
  useEffect(() => {
    if (path.length > 1 && path.endsWith('/')) navigate(path.replace(/\/+$/, '') || '/', true)
  }, [path])

  if (leaving) return <Splash note="Signing out…" />
  if (stillIn)
    return (
      <main className="splash" role="alert">
        <span className="mark">
          <Mark />
        </span>
        <p>
          This browser could not be signed out, because It could not be reached to end its pairing. The browser is still paired: try again when the connection
          is back, or stay paired.
        </p>
        <button
          type="button"
          onClick={() => {
            setStillIn(false)
            void signOut()
          }}
        >
          Try again
        </button>
        <button type="button" className="link" onClick={() => setStillIn(false)}>
          Stay paired
        </button>
      </main>
    )

  /** Whether nothing was found at the address that is open. */
  const none = noneAt?.path === path
  // Nothing that leads anywhere is drawn before this display is known, since it may be locked to
  // a page: the grid would otherwise come up on a locked screen for a moment.
  // Nor is it drawn at an address a locked display is about to be taken from to its page
  // It is It that is waited for here, as it was while the browser registered, and that is said the same way
  if (display === undefined) return <Splash note="Connecting…" waits />
  if (lockedTo !== undefined && path !== `/p/${encodeURIComponent(lockedTo)}` && path !== '/settings') return <Splash />
  const slug = none ? undefined : safeDecode(/^\/p\/([^/]+)$/.exec(path)?.[1])
  // A workspace has the window to itself, as a page does
  const workspace = workspaces && !none ? /^\/w\/([^/]+)$/.exec(path)?.[1] : undefined
  // A screen that was given an address of the owner's is shown its pages, and told why
  const ownersOnly = !owner && (path === '/machines' || path === '/displays')
  const showing = Boolean(slug || (workspace && isWorkspaceId(workspace)))
  const onGrid = onPages || ownersOnly
  const keepGrid = beenOnGrid.current && lockedTo === undefined
  const view = (
    <>
      {/* Under a page and under the other sections the grid is drawn and hidden, with its filter, its order and what is open in it as they were left */}
      {(onGrid || keepGrid) && (
        <Activity mode={onGrid ? 'visible' : 'hidden'}>
          <Guard>
            {owners ? (
              <PagesGrid pages={pages} query={query} onQuery={setQuery} onArchived={setInArchived} onOpen={openCard} active={onGrid} />
            ) : (
              <Grid
                onOpen={openCard}
                pages={gridPages as PageCardRow[] | undefined}
                workspaces={workspaceList}
                owner={owner}
                query={query}
                onQuery={setQuery}
              />
            )}
          </Guard>
        </Activity>
      )}
      {!onGrid && !showing && (
        <Guard key={path}>
          {path === '/machines' ? (
            <Machines />
          ) : path === '/displays' ? (
            <Displays thisDisplay={display?.id} />
          ) : path === '/settings' ? (
            <Settings user={user} owner={owner} display={display ?? null} onSignOut={signOut} starting={owners} />
          ) : path.endsWith('/') ? null : (
            // An address that is none of the site's is said to be that, as a page and a workspace that are not there are
            <NoSuchPage
              why={
                !none
                  ? 'This address is not one of It’s.'
                  : openWorkspace
                    ? 'It may have been removed to make room for a new one, or the address is wrong.'
                    : NOT_THERE
              }
              onBack={() => navigate('/')}
            />
          )}
        </Guard>
      )}
    </>
  )
  const barHere = owner && onPages && lockedTo === undefined
  const notices = (
    <>
      <ServiceNotice />
      {lockEnded && (
        <LockEnded onSeen={() => void orWaits(convex.mutation(api.displays.lockEndedSeen, { key })).catch((err) => say(refusal(err).message, 'error'))} />
      )}
      {/* Over what is open, only of that: a page, or the page a workspace shows, and nothing over a workspace that has none */}
      {(!openWorkspace || openFace) && <ReloadNotice slug={slug ?? openFace} />}
      <GivenUp user={user} />
      {code === 'owner' && <CodeForAnotherScreen />}
      {code === 'screen' && <ScreenOffered onDecline={codeSeen} already={display?.name ?? null} />}
      {owner && <PagesKept count={pages?.length} onPages={!showing && (path === '/' || path === '/pages')} />}
      {ownersOnly && (
        <p className="notice" role="status">
          <span>
            This browser is paired as a screen, which can open every page and answer on it. {path === '/machines' ? 'Machines' : 'Displays'} is shown in a
            browser paired as yours: run <code>it site</code> where It runs to pair one.
          </span>
        </p>
      )}
    </>
  )
  return (
    <div className="shell" data-view={showing ? 'page' : 'site'}>
      {showing && notices}
      <OpenPages
        path={showing ? path : null}
        // Another pairing of this display, a sign-out from elsewhere and a lock each end what was shown here
        scope={JSON.stringify([scope, lockedTo ?? null])}
        // Only in the owner's own browser: on a paired screen, whoever comes next is somebody else
        asks={owner && slug && lockedTo === undefined ? [api.artifacts.get, pageAsked(slug, service?.functions === 'current')] : null}
      >
        {showing && (
          <>
            <p className="paper-note">
              Only what fits on one sheet is printed from here. To print all of a longer page, ask its agent for a button that prints the page.
            </p>
            <Guard key={path} shown={slug} onNone={() => setNoneAt({ path, listed: listedAt })}>
              {workspace && isWorkspaceId(workspace) ? (
                <WorkspaceView
                  workspaceKey={workspace}
                  onGiven={given}
                  opening={takeOpening}
                  face={openFace ?? (itself?.workspace === workspace ? itself.slug : undefined)}
                />
              ) : slug ? (
                <>
                  {/* It stays while the page is there, so that what it asked is what the page asks, and is asked once */}
                  {(holding || itself?.slug === slug) && <ShownBy slug={slug} onSaid={setItself} />}
                  {holding ? (
                    // Not drawn as a page until it is known whether it is a workspace's, which is shown as that
                    <main className="page-view" role="status" aria-busy="true" />
                  ) : (
                    <PageView
                      opening={takeOpening}
                      slug={slug}
                      // The workspace's own name, for the page one shows, though it is archived and has no card
                      name={openPage?.shownAs ?? openPage?.title}
                      face={openFaceOf !== undefined}
                      user={user}
                      owner={owner}
                      display={display ?? null}
                    />
                  )}
                </>
              ) : null}
            </Guard>
          </>
        )}
      </OpenPages>
      {(!showing || keepGrid) && (
        <Activity mode={showing ? 'hidden' : 'visible'}>
          <Site at={showing ? null : onGrid ? '/' : path}>
            <TopBar
              display={display ?? null}
              owner={owner}
              locked={lockedTo !== undefined}
              count={listed?.length}
              counted={owner && nearFull(pages?.length)}
              onSignOut={signOut}
              search={
                // Wherever the grid is drawn: what was typed goes on narrowing it there
                (onPages || ownersOnly) && ((listed?.length ?? 0) > 0 || inArchived) ? { query, onQuery: setQuery, onFind: () => setFinding(true) } : null
              }
              onTour={() => setTour(true)}
              barHere={barHere}
            />
            {/* Over the first screen, which is drawn over the site, and measured, so that it begins under them */}
            {!showing && (
              <div ref={noticesEdge} className="site-notices">
                {notices}
                {barHere && <UpdateBar empty={!listed?.length} />}
              </div>
            )}
            {view}
          </Site>
        </Activity>
      )}
      {/* A display locked to a page is offered no other page to find */}
      {finding && lockedTo === undefined && <Finder pages={listed} onClose={closeFinder} />}
      {tour && <TourDialog owner={owner} up={tourUp(pages)} onClose={closeTour} />}
      {news && <WhatsNew onClose={closeNews} owner={owner} />}
      <Toasts />
    </div>
  )
}

/**
 * Everything of the site but a page that is shown: it scrolls under its own bar, which draws a line
 * once something has passed under it. `at` is the section that is open, `/` where it is Pages, or
 * null while a page is shown over the site. The sections scroll in the one place: each opens at its
 * top, and Pages, which is kept as it was left, where it was scrolled to.
 */
function Site({ at, children }: { at: string | null; children: ReactNode }) {
  const [scrolled, setScrolled] = useState(false)
  const site = useRef<HTMLDivElement>(null)
  const pagesAt = useRef(0)
  useLayoutEffect(() => {
    if (site.current) site.current.scrollTop = at === '/' ? pagesAt.current : 0
  }, [at])
  return (
    <div
      ref={site}
      className={`site${scrolled ? ' is-scrolled' : ''}`}
      onScroll={(e) => {
        const top = e.currentTarget.scrollTop
        setScrolled(top > 4)
        if (at === '/') pagesAt.current = top
      }}
    >
      {children}
    </div>
  )
}

interface DisplayView {
  id: string
  name: string
  named: boolean
  push: boolean
}

interface Search {
  query: string
  onQuery: (q: string) => void
  onFind: () => void
}

/** The bar over the site: the name, the sections, the search, how things stand, and the few buttons. */
function TopBar({
  display,
  owner,
  locked = false,
  count,
  counted = false,
  search,
  onSignOut,
  onTour,
  barHere,
}: {
  display: DisplayView | null
  owner: boolean
  /** Whether this display is locked to a page: the bar then offers no other part of the site. */
  locked?: boolean
  count: number | undefined
  /** Whether the notice under the bar counts the pages, as It comes near the most it keeps. The bar's own count, which is of cards, would be another number beside that one. */
  counted?: boolean
  search: Search | null
  onSignOut: () => void
  onTour: () => void
  /** Whether the bar that says a newer It is out has its place over the grid below. */
  barHere: boolean
}) {
  const convex = useConvex()
  const path = usePath()
  const { code, service } = useSession()
  const [menu, setMenu] = useState(false)
  // Whether the connection to It is up, which is what the dot says
  const live = useSyncExternalStore(
    useCallback((fn: () => void) => convex.subscribeToConnectionState(fn), [convex]),
    () => convex.connectionState().isWebSocketConnected,
  )
  // Out of reach for longer than a moment, or too slow to answer for the lists: what is shown is what It last said
  const unreachable = useUnreachable()
  const old = useOld() || unreachable
  const list = useRef<HTMLDivElement>(null)
  const shutMenu = useMenu(list, menu, () => setMenu(false))
  const tab = (href: string, label: string) => (
    <Go className="grid-chip" href={href} aria-current={path === href ? 'page' : undefined}>
      {label}
    </Go>
  )
  // On a narrower window the search has a row of its own under the bar's others (styles.css), and Tab comes to it after them. What is typed in it stays, and the keyboard, as it goes from one place to the other
  const searchUnder = useFits('(max-width: 1100px)')
  const searchBox = search && (
    <span key="search" className="grid-search-wrap">
      <input
        type="search"
        className="grid-search"
        dir="auto"
        placeholder={`Search ${NOUN.many}`}
        aria-label={`Search ${NOUN.many}`}
        spellCheck={false}
        autoComplete="off"
        value={search.query}
        onChange={(e) => search.onQuery(e.target.value)}
      />
      {/* The keys as this system has them: Command on a Mac, whose fields have Control K for something of their own, and Control elsewhere */}
      <button
        type="button"
        className="grid-kbd"
        title={`${FIND_PAGE} (${FIND_KEY})`}
        aria-label={`${FIND_PAGE} (${FIND_KEY})`}
        aria-keyshortcuts={isApple() ? 'Meta+K' : 'Control+K'}
        onClick={search.onFind}
      >
        {FIND_KEY}
      </button>
    </span>
  )
  // Settings is a section too, and the way into it is the menu, which is marked as the tab of another is
  const onSettings = path === '/settings' ? 'page' : undefined
  return (
    // Measured, for what is placed under it: it takes more than one row on a narrower window
    <header ref={barEdge} className="bar grid-header">
      <div className="grid-brand">
        <Go className="mark grid-title" href="/">
          <Mark />
        </Go>
        {!locked && (
          <nav aria-label="Sections">
            {tab('/', NOUN.Many)}
            {owner && tab('/machines', 'Machines')}
            {owner && tab('/displays', 'Displays')}
          </nav>
        )}
      </div>
      <div className="grid-header-spacer">
        <StarAsk pages={count} owner={owner} locked={locked} path={path} pairing={code !== null} live={live && !old} />
      </div>
      {!searchUnder && searchBox}
      {/* How things stand and the few buttons are one end of the bar, and go to a second row together where the first has no room for them */}
      <div className="grid-end">
        <div className={`grid-meta${live ? ' online' : ''}${old ? ' is-old' : ''}`}>
          {newer(service?.version, version) && (
            <UnlessBarReloads barHere={barHere}>
              <Updated to={service?.version as string} />
            </UnlessBarReloads>
          )}
          {display && <Reminders display={display} />}
          {search && count !== undefined && !counted && <span className="grid-meta-count">{`${count} ${count === 1 ? NOUN.one : NOUN.many}`}</span>}
          <span className="grid-meta-live" role="status">
            <span className="live-dot" />
            {/* The word shown is drawn by the stylesheet; this one is there to be said, and changes as the connection does */}
            <span className="sr-only">{live ? 'Online' : 'Offline'}</span>
          </span>
          <span className="grid-meta-old" role="status">
            {old && 'May be out of date'}
          </span>
        </div>
        <div className="grid-actions">
          {/* How many pages need the person, as over a page, wherever the pill is not there to say it */}
          {owner && !locked && !barHere && <OthersNeed mine={() => false} />}
          {owner && !locked && path !== '/machines' && <UpdateTop barHere={barHere} empty={!count} />}
          <Bell />
          {/* The tour, which is worth taking, by its name where the bar has room for it */}
          {!locked && (
            <button type="button" className="grid-icon-btn grid-tour" title="Take the tour" aria-label="Take the tour" onClick={onTour}>
              <IconGuide />
              <span className="grid-tour-word" aria-hidden="true">
                Tour
              </span>
            </button>
          )}
          <div className="menu">
            <button
              type="button"
              className="icon grid-icon-btn"
              aria-haspopup="menu"
              aria-expanded={menu}
              aria-current={onSettings}
              aria-label="More"
              title="More"
              onClick={() => setMenu(!menu)}
            >
              <IconMore />
            </button>
            {menu && (
              // biome-ignore lint/a11y/useKeyWithClickEvents: its keys are those of every menu (menu.tsx)
              <div ref={list} className="menu-list" role="menu" aria-label="More" onClick={shutMenu}>
                <button type="button" role="menuitem" onClick={openWhatsNew}>
                  What’s new
                </button>
                <button type="button" role="menuitem" aria-current={onSettings} onClick={() => navigate('/settings')}>
                  Settings
                </button>
                <button type="button" role="menuitem" onClick={onSignOut}>
                  Sign out
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
      {searchUnder && searchBox}
    </header>
  )
}

/** The pages that workspaces show, of the pages there are, each with its workspace. */
const facesOf = (pages: readonly unknown[] | undefined) =>
  ((pages ?? []) as { slug: string; workspace?: string | null; face?: boolean }[]).filter((p) => p.face)
/** The page open at an address of the site, by itself or as the page its workspace shows: by the list, and where that is not there yet, by what the workspace said as it was given. */
const pageAt = (path: string, pages: readonly unknown[] | undefined, given: { workspace: string; slug: string | null } | null): string | undefined =>
  safeDecode(/^\/p\/([^/]+)$/.exec(path)?.[1]) ??
  (pages ? facesOf(pages).find((p) => path === `/w/${p.workspace}`)?.slug : given && path === `/w/${given.workspace}` ? (given.slug ?? undefined) : undefined)

/** The small asks that live in the top bar: a name for this display, and permission to notify. */
function Reminders({ display }: { display: DisplayView }) {
  const rename = useMutation(api.displays.rename)
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const naming = useOpener<HTMLButtonElement>(editing, () => setEditing(false))

  const save = async () => {
    try {
      await orWaits(giveName('display', display, name, (over) => rename({ displayId: display.id as never, name, ...over })))
      setEditing(false)
      setError('')
    } catch (err) {
      setError(refusal(err).message)
    }
  }
  return (
    <div className="reminders">
      {editing ? (
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <input
            // biome-ignore lint/a11y/noAutofocus: opened by the person a moment ago
            autoFocus
            ref={opensChosen}
            aria-label="Display name"
            dir="auto"
            placeholder="Kitchen TV"
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && !composing(e) && setEditing(false)}
          />
          <button type="submit" disabled={!name.trim()}>
            Save
          </button>
          <button type="button" className="link" onClick={() => setEditing(false)}>
            Cancel
          </button>
          {error && (
            <span className="error name-refused" role="alert">
              {error}
            </span>
          )}
        </form>
      ) : (
        <button
          ref={naming}
          type="button"
          dir="auto"
          className={display.named ? 'chip' : 'chip ask'}
          // A long name is cut short in the bar, and is whole here
          title={display.named ? `${theirs(display.name)}. Rename this display` : 'Agents send pages to a display by its name'}
          onClick={() => {
            setName(display.named ? display.name : '')
            setError('')
            setEditing(true)
          }}
        >
          {display.named ? display.name : 'Name this display'}
        </button>
      )}
      <AskForPush on={display.push} />
    </div>
  )
}

/**
 * The page a workspace shows has one address in a browser paired as the owner's: the workspace's.
 * Come to at its own address, by the link its agent gave or any other way, it is shown at the
 * workspace's in its place, with no step of its own in the history, so that what is typed to the
 * agent and what it answers are in the one conversation. That is decided once, as the address is
 * come to and as soon as the pages are known, and the page is not drawn before: a page that a
 * workspace comes to show while it is open at its own address stays as it is, with what was typed
 * in it. What was typed to the page's agent in its bar and not sent is the workspace's then
 * (workspace.tsx). A display locked to the page keeps to it, a screen opens the page as
 * itself, and so does a backend that does not say which page a workspace shows; a page the
 * workspace has moved on from is its own. Where the backend cannot say which pages there are
 * (`null`), the page is shown as itself, and stays so. Until the pages are known it goes by what
 * the page says itself (`itself`): the workspace that shows it, null for none, or nothing where it
 * has not said. Says whether the view waits for that to be decided.
 */
function useOneAddress(
  path: string,
  pages: readonly { id: string; slug: string; workspace?: string | null; face?: boolean }[] | undefined | null,
  itself: string | null | undefined,
  on: boolean,
  workspaces: boolean,
): boolean {
  const decided = useRef<string | null>(null)
  const slug = safeDecode(/^\/p\/([^/]+)$/.exec(path)?.[1])
  const asked = on && slug !== undefined && decided.current !== path
  const page = asked ? pages?.find((p) => p.slug === slug) : undefined
  const by = pages ? (page?.face ? page.workspace : null) : (itself ?? null)
  const face = by && isWorkspaceId(by) ? by : null
  // A backend that says which page a workspace shows has workspaces, which the site may not have
  // heard yet: the workspace is shown once it has
  const waits = asked && ((pages === undefined && itself === undefined) || (face !== null && !workspaces))
  const to = asked && !waits ? face : null
  useLayoutEffect(() => {
    if (slug === undefined) decided.current = null
    if (!asked || waits) return
    decided.current = path
    if (to) navigate(`/w/${to}`, true)
  })
  return waits || to !== null
}

/**
 * Asks a page itself which workspace shows it, as the page is asked where it is shown, and says it
 * (`onSaid`): sooner than the list of every page does, which that is otherwise read from. A page
 * that is not there is said to be none by whoever catches that. One that cannot say it, as an older
 * backend's cannot, or fails to, leaves it to the list. It draws nothing.
 */
function ShownBy({ slug, onSaid }: { slug: string; onSaid: (said: { slug: string; workspace: string | null }) => void }) {
  const { service } = useSession()
  const asked = service?.functions === 'current' ? { slug, history: false } : { slug }
  const page = useKept(api.artifacts.get, asked, true) as { workspace?: string | null; shownBy?: object | null } | undefined
  const failed = useUnanswered(api.artifacts.get, asked)
  const said =
    page === undefined
      ? failed
        ? 'nothing'
        : undefined
      : page?.shownBy === undefined
        ? 'nothing'
        : page.shownBy === null
          ? null
          : (page.workspace ?? 'nothing')
  useEffect(() => {
    if (said === 'nothing') listsToo()
    else if (said !== undefined) onSaid({ slug, workspace: said })
  }, [said, slug, onSaid])
  return null
}

/** How long It has to answer a tab before the tab goes to a tapped notification's page otherwise: less than the site's worker waits for it (public/sw.js). */
const THERE_MS = 1_200
/** What stands in the place of a page, or of a view, that could not be shown. */
const NOT_SHOWN = 'main[role="alert"], .mount-note[role="alert"]'
/** For how long what was asked for ahead may be shown. The ticket to it lasts a minute from when it is given. */
const AHEAD_MS = 30_000
/** For how long something is asked ahead of the view that shows it. */
const EARLY_MS = 30_000
/** The address of a page or of a workspace. */
const A_PAGE = /^\/[pw]\/[^/]+$/
/** Hears of the tab coming into view or going out of sight. */
const watchView = (fn: () => void): (() => void) => {
  document.addEventListener('visibilitychange', fn)
  return () => document.removeEventListener('visibilitychange', fn)
}

/** The owner's pages and the views beside them: a page an agent brings up for something the person started and stayed on Pages for does not take them away from any of these. */
const BESIDE_PAGES = ['/', '/pages', '/machines', '/displays', '/settings']

/** A page's id from the address bar, or nothing if it is not one. */
function safeDecode(part: string | undefined): string | undefined {
  if (part === undefined) return undefined
  try {
    return decodeURIComponent(part)
  } catch {
    return undefined
  }
}

/** How often the site asks whether the browser is still paired, over one refusal that keeps coming back, before it gives it up as something else. */
const ASKS = 3
/**
 * How much longer each asking after the first waits before what was refused is shown again. A
 * session that was just put in the place of this tab's, by another tab, takes a moment to
 * reach the live connection, and three askings one upon the other were once all spent within
 * that moment on a slow machine.
 */
const AGAIN_AFTER_MS = 400
/** How long the site has to have shown without a refusal for one that comes after to be counted from the first again. */
const UNREFUSED_MS = 60_000
/**
 * Counts how often the site has asked whether the browser is paired over one refusal that
 * keeps coming back. `again` says, at a refusal, how much longer to wait before what was
 * refused is shown again, or nothing once it has been asked about often enough. A refusal that
 * comes a good while after the site was last shown again is another matter and is counted
 * from the first: a tab left open for weeks is refused now and then, as when the service is
 * started again under it, and what it was refused before is not held against it.
 */
export function refusals(clock: () => number = Date.now) {
  let asked = 0
  let shownAt: number | undefined
  return {
    again(): number | null {
      if (shownAt !== undefined && clock() - shownAt >= UNREFUSED_MS) asked = 0
      if (asked >= ASKS) return null
      asked++
      return (asked - 1) * AGAIN_AFTER_MS
    },
    shown(): void {
      shownAt = clock()
    },
  }
}

/** How often the site is loaded afresh by itself at the most, where something in it fails that takes everything off the screen. */
const RELOAD_EVERY_MS = 600_000
/**
 * Around everything a paired browser shows. If the backend refuses a query as coming from
 * nobody (the session was ended from another display, say, or everything was erased, or the
 * browser was paired again in another tab), the site asks whether this browser is paired and
 * follows the answer instead of going blank: it shows how to pair, or carries on under the
 * session the browser has now. It ends no session over it. Anything else unexpected offers a
 * way back.
 */
class Root extends Component<{ children: ReactNode; onRefused: () => Promise<void> }, { error: unknown; asking: boolean }> {
  override state = { error: null as unknown, asking: false }
  private refused = refusals()
  private here = false
  /** The reload that puts the site right by itself is due, and waits only for what it would lose. */
  private due = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private unwatch: (() => void) | undefined
  static getDerivedStateFromError(error: unknown) {
    return { error }
  }
  override componentDidMount() {
    this.here = true
    this.unwatch = watchOutbox(this.look)
  }
  override componentWillUnmount() {
    this.here = false
    clearTimeout(this.timer)
    this.unwatch?.()
  }
  /**
   * A display nobody is standing at puts itself right: the site is loaded afresh, and not a second
   * time within ten minutes, so that something that fails every time does not have it do so over
   * and over. What fails again sooner waits out the rest of them, and is not left on the screen for
   * good: It may be well again long before anybody comes by.
   */
  private startAgainLater() {
    const since = Date.now() - Number(sessionStorage.getItem('it.reloadedAt') ?? 0)
    // Not longer than that where the browser's clock was set back since
    const wait = Math.min(Math.max(5000, RELOAD_EVERY_MS - since), RELOAD_EVERY_MS)
    clearTimeout(this.timer)
    const start = () => {
      this.due = true
      this.look()
    }
    this.timer = setTimeout(() => {
      if (keepIn(sessionStorage, 'it.reloadedAt', String(Date.now()))) return start()
      // Where the browser has no room to note it, the site that begins would know nothing of it and do the same in a moment: all of the time is waited out first
      this.timer = setTimeout(start, RELOAD_EVERY_MS)
    }, wait)
  }
  /**
   * Something done on a page that this browser would not store is in this tab alone, and
   * loading the site afresh loses it. While there is any, the site does not do that by itself:
   * the screen says what starting again would cost, and leaves it to the person. Looked at
   * again whenever what is kept here changes: once it has been sent, or refused, there is
   * nothing left to lose, the screen says so no more, and the reload that was due is made.
   */
  private look = () => {
    if (this.due && !anyUnsaved()) {
      // Once, however often what is kept here changes afterwards
      this.due = false
      reloadWhenThere()
    }
    if (this.here && this.state.error) this.forceUpdate()
  }
  override componentDidCatch(error: unknown) {
    // Only a refusal as from nobody. Being refused something a screen may not do is not that,
    // and the view that asked says so itself
    if (refusal(error).code === 'unauthenticated') {
      // Unless this browser is already on its way out by its own doing (signing out, or
      // erasing everything, which has steps of its own still to finish). And not for ever: a
      // refusal that comes back each time the backend has said the browser is paired is
      // something else, is left for the person to see, and is written down as the error it is
      if (isLeaving()) return
      const longer = this.refused.again()
      if (longer === null) {
        console.error(error)
        return this.startAgainLater()
      }
      this.setState({ asking: true })
      // Paired still, and as the session this was shown under: what was refused is shown again,
      // a little later each time it has been refused again
      void this.props
        .onRefused()
        .then(() => new Promise((shown) => setTimeout(shown, longer)))
        .then(() => {
          if (!this.here) return
          this.refused.shown()
          this.setState({ error: null, asking: false })
        })
      return
    }
    this.startAgainLater()
  }
  override render() {
    if (!this.state.error) return this.props.children
    if (this.state.asking) return <Splash note="Connecting…" waits />
    // On its way out by its own doing, as when everything was just erased here: what it is refused
    // meanwhile is no fault, and nothing is said of one before the screen that says how to pair
    if (isLeaving()) return <Splash />
    return (
      <main className="splash" role="alert">
        <span className="mark">
          <Mark />
        </span>
        <p className="muted">Something went wrong.</p>
        {anyUnsaved() && <p>Something you did here has not been sent yet. Starting again now would lose it.</p>}
        <button
          type="button"
          onClick={() => {
            reloadComes()
            location.assign('/')
          }}
        >
          Start again
        </button>
      </main>
    )
  }
}

/** Why a page may not be there. */
const NOT_THERE = 'It may have been deleted, or the address is wrong.'
/** What is said in place of a view where there is nothing to show at the address, and why that may be. */
function NoSuchPage({ why, onBack }: { why: string; onBack: () => void }) {
  return (
    <main className="empty" role="alert">
      <Titled name={`No such ${NOUN.one}`} />
      <h1>No such {NOUN.one}</h1>
      <p className="muted">{why}</p>
      <button type="button" className="primary" onClick={onBack}>
        Back to your {NOUN.many}
      </button>
    </main>
  )
}

/** Catches a refusal thrown while showing a view. That there is no such page, or no such workspace, is told with `onNone` where whoever holds the view says it. */
export class Guard extends Component<{ children: ReactNode; shown?: string; onNone?: () => void }, { error: unknown }> {
  override state = { error: null as unknown }
  static getDerivedStateFromError(error: unknown) {
    return { error }
  }
  private retries = 0
  /** When the view was last tried again. */
  private triedAt = 0
  private reconnectedAt = 0
  private reconnected = () => {
    if (!this.state.error || Date.now() - this.reconnectedAt < 60_000) return
    if (['not_found', 'unauthenticated', 'forbidden', 'invalid', 'conflict'].includes(refusal(this.state.error).code)) return
    this.reconnectedAt = Date.now()
    clearTimeout(this.timer)
    this.retries = 0
    this.due = true
    this.retry()
  }
  private timer: ReturnType<typeof setTimeout> | undefined
  private unwatch: (() => void) | undefined
  private due = false
  private wasAway = false
  private retry = () => {
    if (!this.due || hasPending()) return
    this.due = false
    this.triedAt = Date.now()
    this.setState({ error: null })
  }
  override componentDidMount() {
    this.unwatch = watchPending(() => {
      if (this.state.error) this.forceUpdate()
      this.retry()
    })
    window.addEventListener('online', this.reconnected)
    // Come back to, as the grid is from a page or another section, which keep it hidden: what failed is tried again
    if (this.wasAway && this.state.error) {
      this.retries = 0
      this.due = true
      this.retry()
    }
  }
  override componentWillUnmount() {
    this.wasAway = true
    clearTimeout(this.timer)
    this.unwatch?.()
    window.removeEventListener('online', this.reconnected)
  }
  override componentDidCatch(error: unknown) {
    const code = refusal(error).code
    if (code === 'not_found' && !this.gone()) this.props.onNone?.()
    if (['not_found', 'unauthenticated', 'forbidden', 'invalid', 'conflict'].includes(code)) return
    // One that stood for a while failed anew. Only drawn without an error it may be loading still, and about to fail as before
    if (Date.now() - this.triedAt >= 30_000) this.retries = 0
    // Less and less often, and never given up: a display nobody is standing at puts itself right once It is
    const wait = [1000, 5000, 15_000, 60_000][this.retries++] ?? 300_000
    this.timer = setTimeout(() => {
      this.due = true
      this.retry()
    }, wait)
  }
  /** A page that was on this screen and is there no more was taken away: the screen goes back to the person's pages, and says why. */
  private gone(): boolean {
    const { shown } = this.props
    return shown !== undefined && wasShown.has(shown) && refusal(this.state.error).code === 'not_found'
  }
  override componentDidUpdate() {
    if (this.state.error && this.gone()) {
      // In its place, so that the way back does not lead to a page that is not there
      navigate('/', true)
      sayDeleted(this.props.shown!)
    }
  }
  override render() {
    if (!this.state.error) return this.props.children
    if (this.gone()) return <main className="page-view" role="status" />
    const r = refusal(this.state.error)
    // Being refused as nobody is not this view's to explain: it goes up, where the site asks whether this browser is still paired
    if (r.code === 'unauthenticated') throw this.state.error
    const again = () => {
      clearTimeout(this.timer)
      this.retries = 0
      this.due = true
      this.retry()
    }
    // Let go of here too: where it was the pages that failed, going to them changes nothing by itself
    const back = () => {
      again()
      navigate('/')
    }
    // What is not there is not there the next time either: only what may have passed is offered again
    if (r.code === 'not_found') return this.props.onNone ? null : <NoSuchPage why={NOT_THERE} onBack={back} />
    return (
      <main className="empty" role="alert">
        <h1>That did not work</h1>
        <p className="muted">{r.message}</p>
        {hasPending() && <p>Something you did here has not been sent yet. You can try again once it has.</p>}
        <button type="button" className="primary" onClick={again} disabled={hasPending()}>
          Try again
        </button>
        <button type="button" onClick={back}>
          Back to your {NOUN.many}
        </button>
      </main>
    )
  }
}
