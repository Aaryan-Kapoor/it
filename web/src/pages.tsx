// The person's pages: the grid of all of them, and one of them shown.

import { ALIVE, LIMITS, type MessageFate, NOT_YET, NOUN, QUOTA, TAKES, WAKE_BACK_MS, wakeNoteText } from '@it/protocol'
import { type ConvexReactClient, useConvex, useMutation, useQuery } from 'convex/react'
import {
  Component,
  type CSSProperties,
  Fragment,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { Aloud, ChangedAloud, needsYouSaid, wordsSaid } from './aloud'
import { AppMark } from './appmark'
import { orLetGo, switchedSaid, useLock } from './asked'
import { draftOf, dropDrafts, NotSent, pastedFiles, type SentFrom, together, tooLongSaid, useDraft, useDropped } from './attach'
import { useBack } from './back'
import { askNow } from './backend'
import {
  IconBack,
  IconFullscreen,
  IconLeaveFullscreen,
  IconLink,
  IconLock,
  IconSay,
  IconSend,
  IconSettings,
  IconStop,
  IconX,
  Mark,
  PagesHeading,
} from './brand'
import { ANSWERED_ELSEWHERE, ANSWERED_UNLOCKED, type Call, CallCard, SeenCall, takeTypedInCall, useEndedHere, useOverHere, useSeen, useStill } from './call'
import { OthersNeed } from './calls'
import { type Asked, useAsk } from './dialog'
import { barEdge, noticesEdge } from './edges'
import { enterFullscreen, escapeLeavesFullscreen, fullscreenAvailable, leaveFullscreen, useFullscreen } from './fullscreen'
import { Go } from './go'
import { Card as GridCard, useActs, useHeardOf, useKeysBack, usePlaces, useSameCards, useSettled } from './grid'
import { asLeft, found, newsOf, type PageCardRow, SORTS, type Sort, screenCards, standsSaidOver, stepOf, type WorkspaceCardRow } from './grid-data'
import { useMachineList } from './heard'
import { hearFrame } from './keyboard'
import { composing, DIALOG_OR_MENU, openInSight, outOfSight, slashToType } from './keys'
import {
  agentName,
  ago,
  api,
  dayOf,
  headed,
  heardBy,
  type Id,
  keepIn,
  NOT_YET_REVOKED,
  navigate,
  refusal,
  serverNow,
  stopMade,
  switchMade,
  useBackendTakes,
  useNow,
  useTitle,
} from './lib'
import type { Listening } from './listening'
import { escapeInBar, ownerOf } from './media'
import { useAway } from './menu'
import { Mounts, type Opening, takeTyped, typedIn } from './mount'
import { Bell, copyLink, orWaits, putAwayToasts, Settling, say, sayWithWords } from './notifications'
import { stopsGoing, useOnWay } from './onway'
import {
  dismissMessage,
  message,
  onItsWayUntil,
  outboxChanges,
  outcomeOf,
  pagesOpen,
  pendingMessages,
  REFUSED_SAID_MS,
  type Refused,
  refusedClick,
  refusedLately,
  thisSession,
  unsaved,
  unsent,
  watchOutbox,
} from './outbox'
import { holdPending } from './pending'
import { byFinger } from './pointer'
import { usePhone } from './pop'
import { progressFor } from './progress'
import { useKept, useOld } from './quietly'
import { CODEX_TRUST, NOTHING_IN_T3, type PageConnection, reportedConnection } from './readiness'
import { MediaAllowed, MediaBar } from './recording'
import { KEEPS_PAGES, OutOfSight } from './resting'
import { UpdatedOverPage } from './service'
import { useSession } from './session'
import { StillPicture } from './stills'
import { theirs } from './theirs'
import { Starters, useTour, Welcome } from './welcome'
import { NOTHING_TO_STOP, pinnedSaid, useConnected } from './workspace-data'
import { I, type MenuProps, MoreButton, useNewest } from './workspace-seat'
import {
  allowedFor,
  type Delivery,
  deliveryOf,
  deliverySaid,
  heldDelivery,
  machineOnline,
  modeNote,
  type Said,
  SENDING_SAID_MS,
  SETTLED_SAID_MS,
} from './workspace-words'

export interface Card {
  id: string
  slug: string
  title: string
  version: number | null
  updatedAt: number
  agent: string | null
  machine: string | null
  pending: number
  pinned: boolean
}

export { agentName }

/** Both grids can draw a page from its listing without asking for its files: its picture where there is one, and the shape of a page in its own colour until there is. */
export function PageCover({ page, agent }: { page: Pick<Card, 'id' | 'title' | 'version'>; agent: string | null }) {
  return (
    <>
      <StandIn id={page.id} agent={agent} />
      {/* The page's still picture, where there is one of it as it is now (stills.tsx), over its cover */}
      <StillPicture artifactId={page.id} version={page.version ?? undefined} />
    </>
  )
}

/** Until there is a picture, the shape of a page in its own colour: never its name alone, which is under the card and in its link. */
export function StandIn({ id, agent }: { id: string; agent: string | null }) {
  return (
    <span className="card-fallback" style={{ '--seed-h': hueOf(id) } as CSSProperties}>
      <span className="card-fallback-page" aria-hidden="true" />
      <span className="card-fallback-kind">{agentName(agent) ?? NOUN.One}</span>
    </span>
  )
}

/** A hue for a page, from its id: the same page has the same one on every display, and two neighbours seldom share one. */
export function hueOf(id: string): number {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619)
  return (h >>> 0) % 360
}

/**
 * Every page there is, each as the owner's own grid draws its card (grid.tsx), with how its agent
 * stands: `workspaces` says it of the pages they show, and those that show none yet have a card of
 * their own. Pinning one and deleting one are the owner's to do, and a screen is not offered them.
 */
export function Grid({
  pages,
  workspaces,
  owner,
  query,
  onQuery,
  onOpen,
}: {
  onOpen?: (card: PageCardRow) => void
  pages: PageCardRow[] | undefined
  workspaces?: WorkspaceCardRow[] | undefined
  owner: boolean
  query: string
  onQuery: (q: string) => void
}) {
  const { acts, does } = useActs()
  const [sort, setSort] = useState<Sort>('newest')
  const [by, setBy] = useState<string | null>(null)
  // The card whose actions are open, on a screen that cannot hover to show them
  const [menu, setMenu] = useState<string | null>(null)
  const organize = useMutation(api.artifacts.organize)
  const convex = useConvex()
  const [askDelete, asking] = useAskDelete(convex, pages)
  const grid = useRef<HTMLUListElement>(null)
  // The arrows move among the cards as they lie on the screen, as on the owner's grid, and from
  // nowhere in particular they go to the first card: a remote with arrows and Enter reaches a page
  const step = (key: string, from: Element | null): boolean => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) return false
    const cards = [...(grid.current?.querySelectorAll<HTMLElement>('.card-preview') ?? [])]
    if (!cards.length) return false
    const at = cards.indexOf(from as HTMLElement)
    if (at < 0) {
      if (from !== document.body && from !== null) return false
      cards[0]!.focus()
      return true
    }
    stepOf(cards, at, key)?.focus()
    return true
  }
  useEffect(() => {
    const fromNowhere = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || openInSight()) return
      if (document.activeElement === document.body && step(e.key, document.body)) e.preventDefault()
    }
    document.addEventListener('keydown', fromNowhere)
    return () => document.removeEventListener('keydown', fromNowhere)
  })
  // How an agent stands is said as it was last heard, as on the owner's Pages, for as long as It cannot be reached
  const heard = useHeardOf(pages, workspaces)
  const ended = useEndedHere()
  const connected = useConnected()
  const cards = useSameCards(useMemo(() => asLeft(screenCards(pages ?? [], workspaces, heard), ended, connected), [pages, workspaces, heard, ended, connected]))
  // The agent apps that made these pages, offered as a filter when there is more than one
  const agents = useMemo(() => [...new Set(cards.map((c) => c.agent).filter((a): a is string => a !== null))].sort(), [cards])
  // A card names the machine its page came from only where the pages come from more than one: the same name on every card says nothing
  const machines = useMemo(() => new Set(cards.map((c) => c.machine).filter(Boolean)).size, [cards])
  const filter = by !== null && agents.includes(by) ? by : null
  const wanted = useMemo(() => cards.filter((c) => found(c, query) && (filter === null || c.agent === filter)), [cards, query, filter])
  const drawnFor = `${filter}\n${query.trim().toLowerCase()}\n${sort}`
  const shown = useSettled(wanted, cards, drawnFor, sort, false)
  usePlaces(grid, shown, drawnFor)
  useKeysBack(grid, shown)
  // A press anywhere but on the card closes its actions, and so does Escape, which gives the
  // focus back to the button that opened them
  useAway(
    menu !== null,
    (at) => at.closest('.page-card.is-menu-open') !== null,
    () => setMenu(null),
  )
  useEffect(() => {
    if (menu === null) return
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setMenu(null)
      document.querySelector<HTMLElement>('.page-card.is-menu-open .card-more')?.focus()
    }
    document.addEventListener('keydown', onEscape)
    return () => document.removeEventListener('keydown', onEscape)
  }, [menu])

  if (pages === undefined) return <main className="grid-view" role="status" />
  if (cards.length === 0) return owner ? <DeletionStatus empty /> : <Empty owner={false} />
  // Closing the actions hides them, and so the focus, where it is on one of them, goes back to
  // the button that opened them rather than to nowhere
  const close = (from: HTMLElement) => {
    const open = from.closest('.page-card.is-menu-open')
    if (open?.contains(document.activeElement)) open.querySelector<HTMLElement>('.card-more')?.focus()
    setMenu(null)
  }
  const act = (from: HTMLElement, p: Promise<unknown>) => {
    close(from)
    return orWaits(p).catch((err) => say(refusal(err).message, 'error'))
  }
  does.current = {
    ...does.current,
    tray: (c, opening) => setMenu(opening ? c.key : null),
    copy: (c, e) => {
      close(e.currentTarget)
      void copyLink(c.href)
    },
    pin: (c, e) => void act(e.currentTarget, organize({ artifactId: c.page!.id as Id<'artifacts'>, pinned: !c.pinned })),
    remove: async (c, e) => {
      const from = e.currentTarget
      await askDelete({ id: c.page!.id, title: c.title })
      close(from)
    },
  }
  return (
    <main className="grid-view">
      <PagesHeading />
      <NoneAloud none={shown.length === 0} query={query} filtered={filter !== null} />
      {owner && <DeletionStatus />}
      <div className="grid-toolbar">
        {/* biome-ignore lint/a11y/useSemanticElements: a row of toggles, which a fieldset would draw a box around */}
        <div className="grid-toolbar-left" role="group" aria-label="Filter by agent app">
          {agents.length > 1 &&
            [null, ...agents].map((a) => (
              <button
                key={a ?? ''}
                type="button"
                className={`grid-chip${filter === a ? ' grid-chip--active' : ''}`}
                aria-pressed={filter === a}
                onClick={() => setBy(filter === a ? null : a)}
              >
                {a === null ? 'All' : agentName(a)}
              </button>
            ))}
        </div>
        <select className="grid-sort" aria-label={`Sort ${NOUN.many}`} value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
          {SORTS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>
      <ul
        className="grid"
        ref={grid}
        onKeyDown={(e) => {
          if (!e.metaKey && !e.ctrlKey && !e.altKey && step(e.key, document.activeElement)) e.preventDefault()
        }}
      >
        {shown.length === 0 && <NoneFound query={query} filtered={filter !== null} onClear={() => onQuery('')} onAll={() => setBy(null)} />}
        {shown.map((c) => (
          <GridCard key={c.key} c={c} onOpen={onOpen} named={machines > 1} acts={owner ? acts : undefined} open={menu === c.key} plain />
        ))}
        <li className="grid-shield" aria-hidden="true" />
      </ul>
      {asking}
    </main>
  )
}

/**
 * What a grid says where it has no card to draw. With a filter on, the words were looked for in
 * that filter alone and may well be another page's, so it says that much and no more, and
 * `onAll` looks for them in every page. `children` is what a grid offers for words that no page has.
 */
const noneSaid = (query: string, filtered: boolean): string => {
  const typed = query.trim()
  return !typed ? 'Nothing in this filter' : filtered ? `Nothing in this filter matches “${theirs(typed)}”` : `No ${NOUN.many} match “${theirs(typed)}”`
}
/** The same said aloud, beside the grid, where it is there before there is nothing to show. */
export const NoneAloud = ({ none, query, filtered }: { none: boolean; query: string; filtered: boolean }) => (
  <Aloud>{none ? noneSaid(query, filtered) : ''}</Aloud>
)
export function NoneFound({
  query,
  filtered,
  onClear,
  onAll,
  children,
}: {
  query: string
  filtered: boolean
  onClear: () => void
  onAll: () => void
  children?: ReactNode
}) {
  const typed = query.trim()
  // The button goes with what it does, and the keyboard goes back to the search, where the person was typing. Not for a finger, for which a phone would bring its keyboard up
  const toSearch = (e: ReactMouseEvent) => {
    if (!byFinger(e)) document.querySelector<HTMLElement>('.grid-search')?.focus()
  }
  return (
    <li className="grid-empty">
      <p className="grid-empty-line">{noneSaid(query, filtered)}</p>
      {typed && (
        <span className="grid-empty-acts">
          <button
            type="button"
            className="grid-empty-reset"
            onClick={(e) => {
              toSearch(e)
              onClear()
            }}
          >
            Clear search
          </button>
          {filtered ? (
            <button
              type="button"
              className="grid-empty-reset"
              onClick={(e) => {
                toSearch(e)
                onAll()
              }}
            >
              {`Search all ${NOUN.many}`}
            </button>
          ) : (
            children
          )}
        </span>
      )}
    </li>
  )
}

/** How many pages It holds before Pages says how near it is to the most it keeps. */
export const PAGES_NEAR = QUOTA.artifacts - 50
/** Whether so many are near enough to that for Pages to say so. */
export const nearFull = (count: number | undefined): count is number => count !== undefined && count >= PAGES_NEAR

/**
 * How near It is to the most pages it keeps, for the owner, since past it every new page an
 * agent makes is refused: on Pages, as it comes near, and once it is there, in every view, the
 * composer's and a workspace's whose start could make no page among them, with what to do. The
 * count is of pages, and not of the cards on Pages, which count workspaces too.
 */
export function PagesKept({ count, onPages }: { count: number | undefined; onPages: boolean }) {
  if (!nearFull(count) || (count < QUOTA.artifacts && !onPages)) return null
  const full = count >= QUOTA.artifacts
  return (
    <p className="notice" data-tone={full ? 'bad' : 'wait'} role="status">
      <span>
        {full
          ? `It holds ${count} ${NOUN.many}, the most it keeps, so an agent can make no new one, and one you start now cannot make its ${NOUN.one}. Delete ${NOUN.many} you no longer need, from a card’s menu on Pages, to make room.`
          : `It holds ${count} of the ${QUOTA.artifacts} ${NOUN.many} it keeps. Once it holds ${QUOTA.artifacts}, an agent can make no new one until you delete some, from a card’s menu.`}
      </span>
    </p>
  )
}

/** Deletion receipts live on the backend, so closing a tab cannot hide unfinished cleanup. */
export class DeletionStatus extends Component<{ empty?: boolean; children?: ReactNode }, { error: unknown }> {
  override state = { error: null as unknown }
  static getDerivedStateFromError(error: unknown) {
    return { error }
  }
  override render() {
    if (!this.state.error) return <DeletionReceipts empty={this.props.empty}>{this.props.children}</DeletionReceipts>
    // Structured refusals still belong to the site's existing error and pairing flows.
    if (refusal(this.state.error).code !== 'error') throw this.state.error
    // A backend can retain earlier functions while the site is newer. Without the receipt
    // query there is nothing to tell of a failing deletion, and the grid goes on as it is.
    return this.props.empty ? <Empty owner={true}>{this.props.children}</Empty> : null
  }
}

/**
 * How many tries in a row a deletion fails before the person is told of it. The tries are
 * five, ten and twenty seconds apart, so a deletion named here has gone on failing for most
 * of a minute. One that fails once and goes through at the next try is nothing to be told of.
 */
const FAILING_AFTER = 3

/**
 * A deletion that goes through says nothing: the page has already left every list. Only one
 * that keeps failing is named, since until it goes through its files may still answer to
 * whoever has the address.
 */
function DeletionReceipts({ empty = false, children }: { empty?: boolean; children?: ReactNode }) {
  const deletions = useQuery(api.deletions.list)
  if (empty && deletions === undefined) return <main className="grid-view" role="status" />
  const failing = (deletions ?? []).filter((d) => d.state === 'retrying' && d.attempts >= FAILING_AFTER)
  if (!failing.length) return empty ? <Empty owner={true}>{children}</Empty> : null
  const status = (
    <section className="deletion-status" aria-label="Page deletions">
      <div aria-live="polite">
        {failing.map((d) => (
          <p className="deletion-line" key={d.job}>
            <strong dir="auto">{d.title}</strong> could not be deleted yet. It keeps trying, and until it goes through, anyone with its link may still open its
            files.
          </p>
        ))}
      </div>
    </section>
  )
  if (!empty) return status
  return (
    <Empty owner={true} notice={status}>
      {children}
    </Empty>
  )
}

/**
 * What someone with no pages is shown. Until they have had the tour, or said they want none,
 * the way into it. After that, things to ask an agent for: the tour's own screen does not come
 * back when its pages are taken away at the end of it. `children` is the last of what is said, as
 * the way to what was archived is.
 */
function Empty({ owner, notice, children }: { owner: boolean; notice?: ReactNode; children?: ReactNode }) {
  const tour = useTour()
  if (!tour.known) return <main className="grid-view" role="status" />
  if (tour.done && !tour.waiting && !tour.coming)
    return (
      <Starters owner={owner} notice={notice}>
        {children}
      </Starters>
    )
  return notice ? (
    <main className="grid-view">
      <PagesHeading />
      {notice}
      <p className="grid-empty">No pages to show. Ask your agent to make a page.</p>
      {children}
    </main>
  ) : (
    <Welcome owner={owner} tour={tour}>
      {children}
    </Welcome>
  )
}

/**
 * The pages this tab has had on its screen. One of them that is no longer there was taken
 * away while it was being looked at, as an agent takes its tour's pages away when the tour is
 * over: the screen then goes back to the person's pages, and is not left saying that there is
 * no such page, which is for an address that never led anywhere.
 */
export const wasShown = new Map<string, Shown>()
interface Shown {
  id: string
  title: string
  user: string
  /** The tour's own mark, where it is a page of the tour. */
  tour?: string | null
  /** The name of the workspace that showed it, where one did: the person has seen no other. */
  workspace?: string
  /** The call that is open for it, by its id, whose small page the person may have typed in. */
  call?: string
}
/** That a page was deleted, by its name. */
export const deletedSaid = (title: string): string => `“${theirs(title)}” was deleted.`
/** What a page's box to its agent keeps what is typed in it under, in this tab. */
const talkDraft = (user: string, page: string): string => `page ${user} ${page}`
/** Lets go of what was typed to the agents of pages that are there no more. The page on the screen is `sayDeleted`'s, which offers its words to be copied. */
export function dropGoneDrafts(user: string, pages: readonly { id: string }[]): void {
  const there = new Set(pages.map((p) => talkDraft(user, p.id)))
  for (const [slug, was] of wasShown) if (location.pathname === `/p/${encodeURIComponent(slug)}`) there.add(talkDraft(was.user, was.id))
  dropDrafts((key) => key.startsWith(talkDraft(user, '')) && !there.has(key))
}
/**
 * A page that was on this screen was deleted while it was: said in a word as the screen goes
 * back to the pages, with what the person had typed in it, in the small page of its call and to its
 * agent, to copy, where they had typed anything. What they had sent its agent and It has not taken is
 * among that, since it is sent to nobody now. Not of a page of the tour, which goes because the
 * person is done with it: that it was deleted would be the first thing It says to someone who has
 * just met it. Only words of theirs in it are worth a notice then.
 */
export function sayDeleted(slug: string): void {
  const was = wasShown.get(slug)
  wasShown.delete(slug)
  if (!was) return
  const key = talkDraft(was.user, was.id)
  const unsent = pendingMessages(was.user, was.id)
  // What could not be sent is among it, also where it was kept beside the box. Put back in the box to be mended, it is there twice, and is offered once
  const { text, failed } = draftOf(key)
  const inCall = was.call === undefined ? '' : takeTypedInCall(was.call)
  const typed = [...new Set([typedIn(was.user, was.id), inCall, ...unsent.map((m) => m.text), failed?.text.trim(), text.trim()])].filter(Boolean).join('\n\n')
  for (const m of unsent) dismissMessage(was.user, was.id, m.id)
  dropDrafts((k) => k === key)
  if (takenAway.has(was.id) || (was.tour && !typed)) return
  sayWithWords(was.workspace ? `The page of ${deletedSaid(was.workspace)}` : deletedSaid(was.title), typed)
}
/** Another page was brought up here over one that the person had typed in, or in the small page of its call, whose fields are empty when they come back to it: what they typed is there to copy. */
export function sayBroughtOver(slug: string): void {
  const was = wasShown.get(slug)
  const typed = was ? [takeTyped(was.user, was.id), was.call === undefined ? '' : takeTypedInCall(was.call)].filter(Boolean).join('\n\n') : ''
  if (typed) sayWithWords('Another page was brought up here.', typed)
}

/** The pages the person deleted in this tab, which are said by nobody to have gone. */
const takenAway = new Set<string>()
/**
 * What is asked before a page is deleted, from its card and from the page itself, and deleting it.
 * `leaving` is called as It is asked to, while the page is still where it was.
 */
const deleteAsked = (convex: ConvexReactClient, page: { id: string; title: string }, leaving?: () => void): Asked => ({
  title: `Delete “${theirs(page.title)}”?`,
  said: 'It will leave every display.',
  act: 'Delete',
  danger: true,
  now: {
    what: `this ${NOUN.one}`,
    was: 'deleted',
    take: (asker) =>
      askNow(
        convex,
        api.artifacts.remove,
        { artifactId: page.id as Id<'artifacts'> },
        {
          ...asker,
          gone: () => {
            takenAway.add(page.id)
            leaving?.()
            asker.gone()
          },
        },
      ).catch((err) => {
        // Deleted elsewhere already, which is what was asked
        if (refusal(err).code === 'not_found') return
        takenAway.delete(page.id)
        throw err
      }),
  },
})
/** Asks before a page is deleted from its card. The question goes with the card where the page is deleted elsewhere meanwhile, since what it asks has been done. */
export function useAskDelete(
  convex: ConvexReactClient,
  pages: readonly { id: string }[] | undefined,
): [(page: { id: string; title: string }, leaving?: () => void) => Promise<boolean>, ReactNode] {
  const [ask, asking, letGo] = useAsk()
  const [about, setAbout] = useState<string | null>(null)
  const gone = about !== null && pages !== undefined && !pages.some((p) => p.id === about)
  useEffect(() => {
    if (gone) letGo()
  }, [gone, letGo])
  const askDelete = useCallback(
    (page: { id: string; title: string }, leaving?: () => void) => {
      setAbout(page.id)
      return ask(deleteAsked(convex, page, leaving)).finally(() => setAbout((was) => (was === page.id ? null : was)))
    },
    [ask, convex],
  )
  return [askDelete, asking]
}

/** The display a page is shown on, as far as locking it goes: which it is, its sign-out number, and the page it is locked to. */
export interface LockableDisplay {
  id: string
  epoch: number
  lockedTo: { id: string; slug: string; title: string } | null
}

/**
 * Locking the display a page is shown on to that page, from the page itself, and what a locked
 * display shows of it: a small mark in the bar above the page, never over it, that says the
 * display is locked and unlocks it when pressed, and beside it the way to the display's
 * settings, the one other place a locked display leads to. Any paired browser may lock and unlock
 * the display it is: a lock keeps a screen on its page and agents off it, and is no lock against
 * whoever stands at the screen.
 */
export function Lock({ display, page, here }: { display: LockableDisplay; page: { id: string }; here: boolean }) {
  const lock = useLock({ id: display.id })
  const was = display.lockedTo?.id ?? null
  const failed = (err: unknown) => say(refusal(err).message, 'error')
  if (here)
    return (
      <>
        <button
          type="button"
          className="lock-mark"
          title="This display keeps to this page, and agents show no other page here. Press to unlock it."
          onClick={() => void orWaits(lock(was, null)).catch(failed)}
        >
          <IconLock />
          <span className="lock-mark-said">Locked here</span>
          <span className="lock-mark-how">Unlock</span>
        </button>
        <button type="button" className="nav-action" title="This display’s settings" aria-label="This display’s settings" onClick={() => navigate('/settings')}>
          <IconSettings />
        </button>
      </>
    )
  return (
    <button
      type="button"
      className="nav-action"
      title="Lock this display to this page: it keeps to it, and agents show no other page here"
      aria-label="Lock this display to this page"
      onClick={() => void orWaits(lock(was, page.id)).then((r) => r?.revoked === false && say(NOT_YET_REVOKED, 'error'), failed)}
    >
      <IconLock />
    </button>
  )
}

// ══ The bar over what is open: a page, and the page of an agent started from the site, have the same one ══

/** The way back to the person's pages at the bar's start, and the mark. `stays` is a display locked to its page, which leads nowhere from it. */
export function BarWay({ stays = false }: { stays?: boolean }) {
  if (stays)
    return (
      <span className="page-nav-mark">
        <Mark />
      </span>
    )
  return (
    <>
      <button type="button" className="back-btn" aria-label={`Back to your ${NOUN.many}`} title="Back (esc)" onClick={() => navigate('/')}>
        <IconBack />
      </button>
      <Go className="page-nav-mark" href="/">
        <Mark />
      </Go>
    </>
  )
}

/** Beside the name of what is open: its agent app, its machine and how long ago it changed, as far as each is known. */
export function BarMeta({ parts }: { parts: readonly (string | null | undefined)[] }) {
  return (
    <div className="page-meta page-nav-meta">
      {parts.filter(Boolean).map((part, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed few, in a fixed order
        <span key={i} className="page-nav-meta-part">
          {i > 0 && <span className="page-nav-meta-dot" />}
          <bdi>{part}</bdi>
        </span>
      ))}
    </div>
  )
}

/** The page's own script failed: said before anything else in the bar, since nothing done on the page can be relied on to have been sent. */
export function BarFault({ message, agentTold }: { message: string; agentTold: boolean }) {
  return (
    <span className="status" data-tone="bad" title={message} role="alert">
      This {NOUN.one} has an error in it, so it may not send what you do. {agentTold ? 'The error has been sent to your agent' : 'Tell your agent'}: {message}
    </span>
  )
}

/** Said in the bar over a page or a workspace while It fails to say how that stands, as the site's bar says it of what it lists: it is shown as It last said it. */
export const MayBeOld = () =>
  useOld([api.artifacts.get, api.workspaces.get, api.workspaces.standing, api.workspaces.messages]) && (
    <span className="status" data-tone="wait">
      May be out of date
    </span>
  )

/** Copies the address of what is open. */
export function CopyLink({ path }: { path: string }) {
  return (
    <button type="button" className="nav-action" title="Copy link" aria-label="Copy link" onClick={() => void copyLink(path)}>
      <IconLink />
    </button>
  )
}

/** Said under the bar over a page whose workspace is archived, wherever the page is open. */
export const ARCHIVED = `This ${NOUN.one} is archived.`

/** Said in the place of what is open while It cannot be reached to give it. */
export const NotReached = () => <div className="page-frame-unavailable">{awaySaid(`This ${NOUN.one} opens`)}</div>

/** What It is asked for a page that is open. Functions from before the versions could be left out are not asked to. */
export const pageAsked = (slug: string, current: boolean) => (current ? { slug, history: false } : { slug })

export function PageView({
  slug,
  name,
  face = false,
  user,
  owner,
  display = null,
  opening,
}: {
  opening?: Opening
  slug: string
  /** What the page goes by in the grid and the finder here: the workspace's own name, for the page a workspace shows. */
  name?: string
  /** Whether it is the page a workspace shows, as the list of pages says. */
  face?: boolean
  user: string
  owner: boolean
  display?: LockableDisplay | null
}) {
  const { service } = useSession()
  // Where It fails to say how the page stands, it stays as it was last said to, with what is typed in it
  const page = useKept(api.artifacts.get, pageAsked(slug, service?.functions === 'current'))
  // A display locked to the page is told what it goes by with the lock, whether or not the page has a card here
  const title = (display?.lockedTo?.slug === slug ? display.lockedTo.title : name) ?? page?.title
  const now = useNow()
  useEffect(() => {
    // The page a workspace shows is known here by the workspace's name alone, as it is where the workspace itself is open
    if (!page) return
    const call = (page as { call?: Call | null }).call
    wasShown.set(slug, {
      id: page.id,
      title: page.title,
      user,
      tour: page.tour,
      ...(face && title ? { workspace: title } : {}),
      ...(call ? { call: call.id } : {}),
    })
  }, [page, slug, user, face, title])
  const pageId = page?.id
  useEffect(() => {
    if (!pageId) return
    pagesOpen.add(pageId)
    return () => void pagesOpen.delete(pageId)
  }, [pageId])
  /** What the page's own script last failed with, and which version of the page that was. */
  const [fault, setFault] = useState<{ of: string; message: string; agentTold: boolean } | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const convex = useConvex()
  const [ask, asking] = useAsk()
  const organize = useMutation(api.artifacts.organize)
  const phone = usePhone()
  /** Whether the box to type to the page's agent in is open, and the button that opens it. */
  const [talking, setTalking] = useState(false)
  // A line of the agent's tucked into the bubble, waiting to be read: said in the bubble's name and drawn as a dot on it
  const [talkWaiting, setTalkWaiting] = useState(false)
  // Whether the box to its agent holds something that was not sent, which the bubble says as the pill and the closed seat do
  const [typedTo] = useDraft(talkDraft(user, page?.id ?? ''))
  const talkKept = typedTo.text.trim() !== '' || typedTo.failed !== null
  const talkButton = useRef<HTMLButtonElement>(null)
  // A page that is kept out of sight as the person leaves it (resting.tsx) is come back to as any other
  // is opened: its bar is drawn afresh, and nothing of the site's own is open over it
  const [comings, setComings] = useState(0)
  useEffect(
    () => () => {
      setComings((n) => n + 1)
      setMenuOpen(false)
      setTalking(false)
      setTalkWaiting(false)
    },
    [],
  )
  /** Whether it is out of sight now, with nothing of it drawn but its frame. */
  const away = useContext(OutOfSight)
  const nameOver = useRef<HTMLHeadingElement>(null)
  const named = useCallback((el: HTMLHeadingElement | null) => {
    nameOver.current = el
    headed(el)
  }, [])
  // The keyboard goes to the page's name once what had it, as the card that was pressed, is out of sight:
  // a page that It has been asked for all along is drawn before that
  // biome-ignore lint/correctness/useExhaustiveDependencies: `comings` is counted up to have this done at each coming
  useEffect(() => {
    if (!KEEPS_PAGES) return
    const drawn = requestAnimationFrame(() => {
      if (outOfSight(document.activeElement)) (document.activeElement as HTMLElement).blur()
      headed(nameOver.current)
    })
    return () => cancelAnimationFrame(drawn)
  }, [comings])
  const closeTalk = () => {
    setTalking(false)
    talkButton.current?.focus()
  }
  // On a phone Back closes the box, as Escape does, and the page stays
  useBack(talking, closeTalk)
  // Who hears that the person has just typed in the page: the agent's line, which then goes back into the bubble
  const typers = useRef(new Set<() => void>())
  const typed = useCallback(() => {
    for (const fn of typers.current) fn()
  }, [])
  const hearTyping = useCallback((fn: () => void) => {
    typers.current.add(fn)
    return () => void typers.current.delete(fn)
  }, [])
  // A call its agent made for this page: one that is its sentence alone ends once the owner has seen it with the page open, and is kept in sight here
  // Not known yet, or gone with its page, it is no call that has ended (`useSeen`)
  const call = page ? ((page as { call?: Call | null }).call ?? null) : undefined
  const seen = useSeen(call, owner)
  /** The call that is under the bar: the one that is open, or the sentence of one that ended as the person came for it. */
  const called = call ?? seen.kept
  // A display locked to this page keeps to it: there is no way back from it while it is locked
  const lockedHere = display?.lockedTo?.slug === slug
  // The call its agent made for the workspace that shows this page. A display locked to the page, and a
  // screen that came to it by the page's own address, open it as itself, with no seat over it: the call
  // is said here then, as the card says it, and answered in the workspace. Elsewhere the bar leads to the workspace (OthersNeed)
  const itself = !owner || lockedHere
  const over = itself ? ((page as { workspaceCall?: Call | null } | null | undefined)?.workspaceCall ?? null) : null
  // Whether something done here is with the page's agent, or on its way to it, and not yet
  // answered: shown as a line that moves under the bar, which is seen where the few words
  // beside the title are not
  const recent = useKept(api.actions.forArtifact, page ? { artifactId: page.id as Id<'artifacts'> } : 'skip', true)
  /** What is known of whether the page's agent is at work. Functions from before they said it, kept while this program's would not load, say nothing of a turn. */
  const work: Work | undefined = page
    ? {
        turn: (page as { turn?: Turn | null }).turn ?? null,
        machineSeenAt: page.machineSeenAt,
        stoppedAt: page.stoppedAt,
        stoppedSequence: (page as { stoppedSequence?: number | null }).stoppedSequence ?? null,
      }
    : undefined
  // What is known of the agent may be long out of date while It cannot be reached: nothing moves for it then
  const unreachable = useUnreachable()
  const underWay = page && !unreachable ? inHand(recent, page.answeredAt ?? null, page.run !== null && page.run !== undefined, now, work) : false
  // Every page is told what the bar goes by: whether its agent is at work, and where what was done on it has got to. As text, so that it is sent on only when it changes
  // Not while It cannot be reached, for the same reason
  const progress = page ? progressFor(recent, unreachable ? undefined : work, heardBy(now), (page as { listening?: Listening }).listening) : null
  const progressSaid = progress ? JSON.stringify(progress) : null
  // The browser's tab is named as the bar is, by the name the grid has until It has said what the page is
  useTitle(title)
  // A workspace's agent is typed to and stopped from the owner's own browsers alone: above a page
  // of a workspace's conversation a screen is offered neither the box nor Stop, which It would
  // refuse it, and the bubble only gives it the agent's lines to read
  const workspaceOnly = !owner && (page as { workspace?: string | null } | undefined)?.workspace != null
  // Offered only where the backend has the lock: one whose functions are older has none
  const takesLock = useBackendTakes(TAKES.displayLock)
  // Escape goes back, from wherever on the site's own part of the screen the keyboard is. With
  // something open over the page, the notifications among them, it closes that and no more, and
  // in fullscreen it leaves fullscreen and no more. At It's question in the bar it is Not now, and
  // with the camera open for a photo it is Cancel. A line of its agent's out over the page goes
  // back into the bubble (Talk), and notifications shown over it are put away, and no more
  // A slash opens the box to type to the page's agent in, or goes to it, and F goes fullscreen, as over a workspace
  const mayTalk = page != null && page.version !== null && !workspaceOnly
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || composing(e)) return
      if (e.key === 'Escape') {
        if (escapeLeavesFullscreen() || openInSight('[role="dialog"], .page-talk--open, .page-talk--peek')) return
        if (!escapeInBar() && !lockedHere && !putAwayToasts()) navigate('/')
        return
      }
      const t = e.target as HTMLElement | null
      if (e.metaKey || e.ctrlKey || e.altKey || t?.closest?.('input, textarea, select, [contenteditable="true"]')) return
      if (openInSight(DIALOG_OR_MENU)) return
      if (e.key === '/' && mayTalk) {
        e.preventDefault()
        slashToType(() => setTalking(true))
      } else if ((e.key === 'f' || e.key === 'F') && fullscreenAvailable()) {
        e.preventDefault()
        flipFullscreen(document.fullscreenElement !== null)
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [lockedHere, mayTalk])
  // Until It has said what the page is, which takes a round trip to it, the bar is there with the
  // way back and the page's name as the grid has it: the window is never left empty meanwhile
  if (!page)
    return (
      <main className="page-view" role="status" aria-busy="true">
        <header className="page-bar page-nav">
          <BarWay stays={lockedHere} />
          <div className="page-nav-titlewrap">
            <h1 className="page-title page-nav-title" dir="auto" title={title}>
              {title}
            </h1>
          </div>
        </header>
        {unreachable && <NotReached />}
      </main>
    )
  /** The workspace that shows the page: when something last came of it, and whether it is archived. Functions from before they said it say nothing of one. */
  const shownBy = (page as { shownBy?: { updatedAt: number; archived: boolean } | null }).shownBy
  /** The machine its agent runs on, while that is not there to be handed anything, or to say whether the agent is still at work. */
  const off = page.machineGone || machineOnline(page, heardBy(now)) ? null : (page.machine ?? 'its machine')
  const talkSaid = workspaceOnly ? `What ${agentName(page.agent) ?? 'your agent'} said` : `Type to ${agentName(page.agent) ?? 'your agent'}`
  // What a card's menu does for the page is done from the page itself too. The page a workspace shows is
  // open here on a screen, on a display locked to it, and where its workspace came to show it while it
  // was open, and is pinned and archived with its workspace
  const allowed = { ...allowedFor(owner ? 'owner' : 'screen'), ...(face ? { pin: false, archive: false } : {}) }
  const about = [agentName(page.agent), page.machine, ago(newsOf(page, shownBy), now)]
  const menu: MenuProps = {
    w: {
      title: title ?? page.title,
      face: { slug, title: page.title, version: page.version ?? 0 },
      pinned: page.pinned,
      harness: page.agent ?? '',
      via: null,
      status: 'idle',
      folderPath: '',
      machine: { name: page.machine },
    },
    path: `/p/${slug}`,
    allowed,
    open: menuOpen,
    onOpen: setMenuOpen,
    onPin: () =>
      void orWaits(organize({ artifactId: page.id as Id<'artifacts'>, pinned: !page.pinned })).then(
        () => say(pinnedSaid(!page.pinned)),
        (err) => say(refusal(err).message, 'error'),
      ),
    onDelete: async () => {
      if (await ask(deleteAsked(convex, page))) navigate('/')
    },
    faceId: page.id,
    display: display ? { id: display.id, lockedTo: display.lockedTo } : null,
    system: null,
    conversation: null,
    about,
  }
  // How the agent of the workspace that shows this page stands, as the card says it. With no seat over
  // the page to say it, one that broke looked as if all were well. A call is said under the bar, and
  // on the card in the place of all but a failure
  const facts = itself ? (page as { workspaceStands?: Omit<Parameters<typeof standsSaidOver>[0], 'machine'> | null }).workspaceStands : null
  const standsNow = facts ? standsSaidOver({ ...facts, machine: { id: '', name: page.machine } }, heardBy(now)) : null
  const stands = standsNow && (standsNow.failed || !(over || call)) ? standsNow : null
  // On a phone, where the name needs the room, More holds the lock, Copy link and Fullscreen, and says what is beside the name elsewhere. A display
  // locked to the page has no More, whose other rows lead away from it, and keeps them in the bar
  const inMore = phone && !lockedHere
  return (
    <main className="page-view">
      {!away && (
        <Fragment key={`bar ${comings}`}>
          <header ref={barEdge} className="page-bar page-nav">
            {underWay && <span className="page-progress" aria-hidden="true" />}
            <BarWay stays={lockedHere} />
            {fault && fault.of === `${page.id}:${page.version}` && <BarFault message={fault.message} agentTold={fault.agentTold} />}
            <RefusedClick user={user} artifactId={page.id} />
            <RefusedLately user={user} artifactId={page.id} />
            {/* On a phone what is said stands under the title, in the bar as it is, so that the page does not move for it (styles.css) */}
            <div className="page-nav-mid">
              <div className="page-nav-titlewrap">
                {/* A long name is cut short in the bar, and is whole here */}
                <h1 ref={named} className="page-title page-nav-title" dir="auto" title={title}>
                  {title}
                </h1>
                <BarMeta parts={about} />
              </div>
              {/* What became of what was done on the page is said aloud too, to whoever cannot see it change */}
              <span ref={wholeSaid} className="page-nav-said" role="status">
                <MayBeOld />
                {page.run ? (
                  <Working
                    // Another run of the conversation is another thing to stop: what was asked of the one before is not said of it
                    key={page.run.identity}
                    artifactId={page.id as Id<'artifacts'>}
                    stopping={page.run.stopping}
                    expectedRun={page.run.identity}
                    note={(page.workspace == null ? wakeNoteText : modeNote)(page.agent ?? '', page.run.note)}
                    user={user}
                    machine={page.machine}
                    machineSeenAt={page.machineSeenAt}
                    agent={agentName(page.agent)}
                    mayStop={!workspaceOnly}
                  />
                ) : (
                  <ActionStatus
                    artifactId={page.id as Id<'artifacts'>}
                    user={user}
                    machine={page.machine}
                    machineSeenAt={page.machineSeenAt}
                    machineGone={page.machineGone === true}
                    machinePaused={page.machinePaused ?? null}
                    addonRuntime={page.addonRuntime ?? null}
                    pending={page.pending}
                    // Whether a closed conversation is reopened is said to every browser alike. Only the owner may switch it on
                    wakes={page.wake}
                    mayWake={owner}
                    // What was set aside is tried again at the owner's word alone, as only the owner may
                    // turn Auto-wake on: it may reopen a conversation. And only where It runs this
                    // program's own functions, which are the ones known to take that word: older ones,
                    // kept while this program's would not load, may not
                    mayRetry={owner && service?.functions === 'current'}
                    connection={(page as { connection?: PageConnection | null }).connection}
                    harness={page.session?.harness ?? page.agent}
                    agent={agentName(page.agent)}
                    stoppedAt={page.stoppedAt}
                    stoppedSequence={(page as { stoppedSequence?: number | null }).stoppedSequence ?? null}
                    wakeFailed={page.wakeFailed}
                    answeredAt={page.answeredAt ?? null}
                    turn={(page as { turn?: Turn | null }).turn ?? null}
                    // The page's own script failed, which the bar says first and asks the person to act on
                    faulted={fault?.of === `${page.id}:${page.version}`}
                    slug={page.slug}
                    // Backends from before they said a page's conversation say none of any page, and are taken to have one
                    conversation={!('session' in page) || page.session !== null}
                    stands={stands}
                  />
                )}
              </span>
            </div>
            {/* The microphone and the camera, all of it in It's own bar, where nothing on the page can cover it */}
            <MediaBar page={page.id} />
            <UpdatedOverPage />
            {/* The other pages that need the person, and the way to the first of them. A display locked to this page leads nowhere else.
            The call of the workspace this page is shown by is not this page's, which does not show it to them: it is counted, and leads to the workspace */}
            {owner && !lockedHere && <OthersNeed mine={(c) => c.page?.slug === slug && (c.workspace === null || c.id === call?.id)} />}
            <div className="page-nav-actions">
              <MediaAllowed user={user} page={page.id} title={title ?? page.title} />
              {page.version !== null && (
                <button
                  ref={talkButton}
                  type="button"
                  className="nav-action talk-btn"
                  data-waiting={talkWaiting || undefined}
                  data-draft={talkKept && !talking ? '' : undefined}
                  aria-expanded={talking}
                  aria-controls={talking ? 'page-talk' : undefined}
                  title={mayTalk ? `${talkSaid} (/)` : talkSaid}
                  aria-label={`${talkSaid}${talkWaiting ? ', a new line waits' : ''}${talkKept && !talking ? ', a draft is kept' : ''}`}
                  onClick={() => setTalking(!talking)}
                >
                  <IconSay />
                  {talkKept && !talking && <small className="talk-draft">{I.pencil(8)}</small>}
                </button>
              )}
              {!inMore && display && takesLock && page.version !== null && <Lock display={display} page={{ id: page.id }} here={lockedHere} />}
              <Bell compact />
              {!inMore && <CopyLink path={menu.path} />}
              {!inMore && <FullscreenButton />}
              {!lockedHere && <MoreButton menu={menu} inView={{ buttons: !phone }} />}
            </div>
            {page.version !== null && (
              <Talk
                // Another page is another box: what was being typed to one agent is not sent to the next
                key={page.id}
                user={user}
                artifactId={page.id as Id<'artifacts'>}
                harness={page.agent}
                atWork={off === null && (Boolean(page.run) || atWorkNow(work, heardBy(now)))}
                off={off}
                said={page.said ?? null}
                open={talking}
                onOpen={() => setTalking(true)}
                onAway={() => talkButton.current?.focus()}
                onWaiting={setTalkWaiting}
                hearTyping={hearTyping}
                calling={called !== null || over !== null}
                mayType={!workspaceOnly}
                // Closed from the box, with Escape: the keyboard goes back to the button that opened it
                onClose={closeTalk}
              />
            )}
          </header>
          {asking}
          {shownBy?.archived && (
            <p ref={noticesEdge} className="notice" role="status">
              <span>{ARCHIVED}</span>
            </p>
          )}
          {/* The call its agent has open for the page, under the bar: its sentence, and its small page in a frame of its own, as its agent wrote it */}
          {over && <CallCard call={over} shows={false} elsewhere={owner ? ANSWERED_UNLOCKED : ANSWERED_ELSEWHERE} className="page-call" />}
          {call ? (
            <CallCard call={call} most={320} className="page-call" barSays next={() => talkButton.current} />
          ) : (
            seen.kept && <SeenCall call={seen.kept} onPutAway={seen.putAway} next={() => talkButton.current} />
          )}
          {/* It is said aloud as it comes, as a workspace's seat says it, from a region that is there before it */}
          <Aloud>{over || called ? needsYouSaid({ sentence: [over?.sentence, called?.sentence].filter(Boolean).join(' ') }) : ''}</Aloud>
          <ChangedAloud of={page.id} version={page.version} title={title ?? page.title} />
        </Fragment>
      )}
      {page.version === null ? (
        <div className="page-frame-unavailable">This {NOUN.one} has nothing published yet.</div>
      ) : (
        // A new version is not a new showing: the document on the screen becomes it where it
        // stands, or one made ready behind it takes its place (Mounts)
        <Mounts
          opening={opening}
          key={page.id}
          epoch={display?.epoch}
          artifactId={page.id as Id<'artifacts'>}
          version={page.version}
          // By the name the bar has, which is what the page is said to ask for the microphone by
          title={title ?? page.title}
          user={user}
          madeBy={{ agent: agentName(page.agent), machine: page.machine, owner: ownerOf(page) }}
          progress={progressSaid}
          // Said of the version that failed, and of no other: a new version is a new page
          onFault={(message, agentTold) => setFault({ of: `${page.id}:${page.version}`, message, agentTold })}
          onTyped={typed}
          // Not with a call under its bar, or the line of an archived workspace, which are seen as they are come to
          rests={!over && !called && !shownBy?.archived}
        />
      )}
    </main>
  )
}

/** Goes fullscreen, or leaves it, and says so where the browser did not. */
const flipFullscreen = (on: boolean): void => {
  if (on) leaveFullscreen().catch(() => say('This browser did not leave fullscreen.', 'error'))
  else enterFullscreen().catch(() => say('This browser did not go fullscreen.', 'error'))
}

/**
 * Makes It fullscreen, with this bar still above the page, and leaves it again. Where the browser
 * has no fullscreen, as on an iPhone, there is no button.
 */
export function FullscreenButton() {
  const on = useFullscreen()
  if (!fullscreenAvailable()) return null
  const label = on ? 'Leave fullscreen' : 'Fullscreen'
  return (
    <button type="button" className="nav-action" title={`${label} (F)`} aria-label={label} onClick={() => flipFullscreen(on)}>
      {on ? <IconLeaveFullscreen /> : <IconFullscreen />}
    </button>
  )
}

/** The words of what is drawn in `el`, but for its buttons' and what is not drawn. */
const shownWords = (el: Element): string =>
  [...el.childNodes]
    .map((n) =>
      n.nodeType === Node.TEXT_NODE
        ? (n.textContent ?? '')
        : n instanceof HTMLElement && n.tagName !== 'BUTTON' && n.checkVisibility?.() !== false
          ? ` ${shownWords(n)} `
          : '',
    )
    .join('')
/** Whether what is said in `el` is cut short where it stands. */
const isCut = (el: Element): boolean =>
  [...el.querySelectorAll<HTMLElement>('.status, .working-words, .working-long, .working-short')].some((said) => said.scrollWidth > said.clientWidth + 1)
/**
 * What the bar says of what was done on the page is cut short where the bar has no room for it
 * (styles.css): the whole of it is the title of where it is said, to be read where the pointer
 * rests on it, and changes with it. On a phone, where nothing can rest on it, what does not fit
 * under the title is marked as long, and pressed, it is shown whole until it is pressed again or
 * something else is said.
 */
export const wholeSaid = (el: HTMLElement | null) => {
  if (!el) return
  const whole = () => {
    delete el.dataset.whole
    const words = shownWords(el).replace(/\s+/g, ' ').trim()
    if (words) el.title = words
    else el.removeAttribute('title')
    fits()
  }
  const fits = () => {
    delete el.dataset.long
    if (isCut(el)) el.dataset.long = 'true'
  }
  const pressed = (e: Event) => {
    if (!el.dataset.long || (e.target as Element).closest('button')) return
    if (el.dataset.whole) delete el.dataset.whole
    else el.dataset.whole = 'true'
  }
  whole()
  const watch = new MutationObserver(whole)
  watch.observe(el, { subtree: true, childList: true, characterData: true })
  window.addEventListener('resize', fits)
  el.addEventListener('click', pressed)
  return () => {
    el.removeEventListener('click', pressed)
    watch.disconnect()
    window.removeEventListener('resize', fits)
  }
}

/** A saved click from before an upgrade could not be confirmed and must not disappear silently. */
export function RefusedClick({ user, artifactId }: { user: string; artifactId: string }) {
  useSyncExternalStore(watchOutbox, outboxChanges)
  const refused = refusedClick(user, artifactId)
  return refused ? (
    <span className="status page-request-refused" data-tone="bad" role="alert">
      {refused}
    </span>
  ) : null
}

/**
 * What was done on the page and refused, which the page was told and may not have said: so many
 * clicks that came faster than It takes them, or one refused for another reason. Said for a while
 * after the last of them, since what was refused is gone and the person may want to do it again.
 */
export function RefusedLately({ user, artifactId }: { user: string; artifactId: string }) {
  useSyncExternalStore(watchOutbox, outboxChanges)
  const refused = refusedLately(user, artifactId)
  // Gone by itself once the while has passed
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!refused) return
    const t = setTimeout(() => setTick((n) => n + 1), Math.max(0, refused.at + REFUSED_SAID_MS - Date.now()) + 50)
    return () => clearTimeout(t)
  }, [refused])
  return refused ? (
    <span className="status page-request-refused" data-tone="bad" role="alert">
      {refusedSaid(refused)}
    </span>
  ) : null
}
/** What the bar says of clicks that were refused. */
export function refusedSaid({ fast, other, why }: Pick<Refused, 'fast' | 'other' | 'why'>): string {
  const clicks = (n: number) => (n === 1 ? 'A click' : `${n} clicks`)
  const said: string[] = []
  if (fast > 0)
    said.push(`${clicks(fast)} on this ${NOUN.one} came faster than It can take ${fast === 1 ? 'it' : 'them'}, and ${fast === 1 ? 'was' : 'were'} not sent.`)
  const was = other === 1 ? 'was' : 'were'
  if (other > 0) said.push(`${fast > 0 ? `${other} more` : `${clicks(other)} on this ${NOUN.one}`} ${was} not sent: ${(why ?? '').slice(0, 200)}`)
  return said.join(' ')
}

/** How long after something was done on a page it is still shown as under way, where nothing has come of it. */
const UNDER_WAY_MS = 10 * 60_000

/** What the machine a page's conversation runs on said of that conversation's turn: since when one has been running, and when it ended. */
export interface Turn {
  since: number
  endedAt: number | null
}
/** What a page knows of whether its agent is at work, beside what was done on it: the turn, when its machine was last heard from, and when a person last stopped its agent. */
export interface Work {
  turn?: Turn | null
  machineSeenAt?: number | null
  stoppedAt?: number | null
  /** Where that stop stands in the order the person's clicks and stops were written in. Nothing where the stop is from before stops had a place in it, or the backend does not say. */
  stoppedSequence?: number | null
}
/**
 * Whether something done on a page was done before the page's last stop. Where both have a
 * place in the order the person's clicks and stops were written in, that order says, and the
 * clock is not asked: once the backend's clock has been set back, what was done after a stop
 * carries an earlier time than the stop. What has no place was done before anything had one,
 * and so before a stop that has one. And a stop with no place is from that time too: it is told
 * by the clock, as it was, and of nothing that has a place, all of which came after it.
 */
export function beforeStop(x: { at: number; sequence?: number | null }, stop: Pick<Work, 'stoppedAt' | 'stoppedSequence'> | undefined): boolean {
  if (stop?.stoppedAt == null) return false
  if (stop.stoppedSequence != null) return x.sequence == null || x.sequence < stop.stoppedSequence
  return x.sequence == null && x.at <= stop.stoppedAt
}
/**
 * What is known of the agent's turn for something done on a page that was handed to it and that
 * the agent has not said is done: `running` where a turn of the page's conversation is running
 * and its machine is there to say so, `ended` where one ended once the click had been handed
 * over, and nothing where neither is known. A turn that ended before the hand-over had nothing
 * to do with the click. A machine that has gone quiet says nothing of a turn that it last said
 * was running. And a turn is not said to be running past a stop the person asked for.
 */
export function turnFor(
  last: { at: number; delivery: string; route?: string | null; outcome?: string | null; handedAt?: number | null; sequence?: number | null },
  work: Work | undefined,
  now: number,
): 'running' | 'ended' | null {
  const turn = work?.turn
  if (!turn || last.delivery !== 'handed_off' || last.route === 'stopped') return null
  if (last.outcome !== null && last.outcome !== undefined && last.outcome !== 'running') return null
  if (turn.endedAt !== null) return last.handedAt != null && turn.endedAt >= last.handedAt ? 'ended' : null
  if (beforeStop(last, work)) return null
  return work.machineSeenAt != null && now - work.machineSeenAt < ALIVE.onlineMs ? 'running' : null
}
/**
 * Whether a turn of the page's conversation is running now, as its machine says: one it said had
 * begun and has not said has ended, from a machine that is there to say so, begun after the last
 * stop the person asked for. Not where nothing is known of a turn, and not where the machine has
 * gone quiet, which may have ended the turn without being able to say so.
 */
export function atWorkNow(work: Work | undefined, now: number): boolean {
  return turning(work) && work?.machineSeenAt != null && now - work.machineSeenAt < ALIVE.onlineMs
}
/** Whether the machine has gone quiet with such a turn running, so that whether the agent still works is not known. */
export function quietAtWork(work: Work | undefined, now: number): boolean {
  return turning(work) && !atWorkNow(work, now)
}
/** Whether a turn of the page's conversation was running when its machine last spoke of it, begun after the last stop the person asked for. */
function turning(work: Work | undefined): boolean {
  const turn = work?.turn
  if (!turn || turn.endedAt !== null) return false
  return work.stoppedAt == null || work.stoppedAt < turn.since
}
/**
 * What the bar says while a turn of the page's conversation runs, which It did not start and so
 * cannot stop: the reopened run's look, without its Stop. It names the agent app where the bar has
 * room, and on a bar as narrow as a phone's says only "Working", which leaves the page's title room.
 */
export const workingSaid = (agent: string | null): string => `${agent ?? 'Your agent'} is working`
/**
 * How long a turn that began with something done on a page goes on, with nothing new on the page,
 * before the bar allows that the agent may be waiting for the person: an agent app may hold its
 * turn on a question in its own window, as Codex does on an approval, and tells It nothing of that.
 * Said as "is working" alone, it kept a person waiting at the page for something that waited for
 * them (seen in a rehearsal). The plain words stay for the first half minute, which is longer than
 * an answer usually takes.
 */
export const MAY_WAIT_MS = 30_000
export const workingOrWaiting = (agent: string | null): string => `${workingSaid(agent)}, or waiting for you in its own window`
function WorkingNow({ agent, seated, mayWait = false }: { agent: string | null; seated: boolean; mayWait?: boolean }) {
  return (
    // In a workspace that it works is said aloud with what it is doing (workspace.tsx), and is not said by the bar as well
    <span className="working" aria-hidden={(seated && !mayWait) || undefined}>
      <span className="working-dot" />
      <span className="working-long">{mayWait ? workingOrWaiting(agent) : workingSaid(agent)}</span>
      <span className="working-short">Working</span>
    </span>
  )
}

/**
 * Whether the last thing done on a page is still with its agent, or on its way to it: sent and
 * not yet taken, or taken and its agent still at work. Not what a stop dropped, nor what its
 * agent said was done or could not be done.
 *
 * Whether the agent is at work is its machine's to say, where it says: for as long as a turn of
 * the page's conversation runs, whatever the agent has done to the page meanwhile, and no longer
 * once that turn has ended. Where nothing is known of a turn, the agent is taken to be at work
 * until it changes the page, and for ten minutes at most.
 */
export function inHand(
  recent: { at: number; delivery: string; route?: string | null; outcome?: string | null; handedAt?: number | null }[] | undefined,
  answeredAt: number | null,
  running: boolean,
  now: number,
  work?: Work,
): boolean {
  if (running) return true
  const last = recent?.find((a) => a.delivery !== 'handed_off') ?? recent?.[0]
  if (!last || last.route === 'stopped') return false
  const turn = turnFor(last, work, now)
  if (turn !== null) return turn === 'running'
  if (now - last.at > UNDER_WAY_MS) return false
  if (last.delivery !== 'handed_off') return true
  return (last.outcome === null || last.outcome === undefined || last.outcome === 'running') && !(answeredAt !== null && answeredAt > last.at)
}

/** How long what an agent said above a page is shown by itself. After that it is there for whoever opens the box. */
export const SAID_FOR_MS = 30 * 60_000
/** How long a new line stays out of the bubble by itself on a screen that cannot hover. */
export const TUCK_MS = 15_000
/** How many of the last things sent to a page's agent its box keeps showing. */
const SENT_MOST = 5

/** Where something typed above a page has got to, from its action's record: what a workspace says of each of its own messages (`fateOf` in convex/workspaces.ts). */
function fateOf(x: { delivery: string; route: string | null; parked: boolean; heldBack: unknown }): MessageFate {
  if (x.delivery === 'leased') return 'claimed'
  if (x.delivery === 'handed_off') return x.route === 'stopped' ? 'dropped' : 'handed'
  return x.parked || x.heldBack ? 'held' : 'waiting'
}
const fresh = () => `typed-${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')}`

/** What was said in the box above a page, kept at its newest as a workspace's conversation is. */
function Thread({ typed, children }: { typed: Said[]; children: ReactNode }) {
  const thread = useRef<HTMLDivElement>(null)
  useNewest(thread, typed)
  return (
    <div ref={thread} className="page-talk-thread">
      {children}
    </div>
  )
}

/** Said where a file is dropped or pasted on the box above a page. */
const NO_FILES = 'A file cannot go with what you type here. Start something new on Pages to send one with it.'

/**
 * What passes between a person at a page and the page's agent that needs nothing of the page
 * itself: the line the agent last said above the page, and a box to type to it in. The box is
 * a second way to the agent, beside what the page has for it, and what is typed in it goes as
 * anything done on the page goes: to the conversation the page belongs to, kept until it is
 * taken. So that someone at a display does not have to go to the agent's own window to say a
 * word, or to read one.
 */
function Talk({
  user,
  artifactId,
  harness,
  atWork,
  off,
  said,
  open,
  onOpen,
  onClose,
  onAway,
  onWaiting,
  hearTyping,
  calling = false,
  mayType = true,
}: {
  user: string
  artifactId: Id<'artifacts'>
  /** The agent app the page is by, whose mark and name are drawn. */
  harness: string | null
  /** Whether the agent is at work now, which what is typed to it then waits for. */
  atWork: boolean
  /** The machine the agent runs on, by its name, while it is off: what is typed then waits for that, as the bar says of anything done on the page. */
  off: string | null
  said: { text: string; at: number } | null
  open: boolean
  onOpen: () => void
  onClose: () => void
  /** Gives the keyboard back to the bubble, when the line it was on goes away from under it */
  onAway: () => void
  /** Whether a call its agent made for the page is under the bar, open or as the sentence it left: a call comes first, so a new line waits in the bubble rather than coming out over it */
  calling?: boolean
  /** Told whether a line is tucked into the bubble, waiting to be read, so that the bubble can say so */
  onWaiting: (waiting: boolean) => void
  /** Hears each time the person has just typed or chosen something in the page itself. */
  hearTyping?: (fn: () => void) => () => void
  /** Whether this browser may type to the agent: a screen reads a workspace's agent's lines here, and is offered no box to type in */
  mayType?: boolean
}) {
  const convex = useConvex()
  const agent = agentName(harness)
  // Looked at every second while it is open: where a message stands changes within a few seconds of it
  const now = useNow(open ? 1_000 : undefined)
  const connected = useConnected()
  const recent = useKept(api.actions.forArtifact, { artifactId }, true)
  useSyncExternalStore(watchOutbox, outboxChanges)
  // Everything typed here that this browser still keeps, the oldest first: on its way, waiting for
  // what was sent before it or for It to be back, or refused, which is said until another is sent
  const kept = pendingMessages(user, artifactId)
  const refused = kept.find((m) => m.refused)
  // What is typed here is kept in this tab for the page, as the composer's and a workspace's are:
  // it is there again when the page is, after Back, Escape, another page brought up over it or a
  // page opened from the finder, and goes when the browser lets go of what it keeps for the person
  const [draft, change] = useDraft(talkDraft(user, artifactId))
  const text = draft.text
  const setText = useCallback((typed: string) => change((d) => ({ ...d, text: typed })), [change])
  const [error, setError] = useState('')
  // No file goes with what is typed here: said, where the browser would open one that is dropped in a tab of its own
  useDropped(open && mayType, () => setError(NO_FILES))
  const box = useRef<HTMLTextAreaElement>(null)
  const peek = useRef<HTMLElement>(null)
  const edits = useRef(0)
  // Which message the box holds the words of, where those were put back in it, and what had been
  // typed by then. One that could be neither kept nor sent goes again under the same id, so that
  // sending it twice over a connection that dropped is one message
  const boxHolds = useRef<{ id: string; edits: number; text: string; again: boolean } | null>(null)
  useEffect(() => {
    // Words It refused are put back in the box to be mended, and only where it is empty: what was
    // typed since is never written over. Words still on their way are said above the box instead.
    // The same words there already are those, put back before the page was left and opened again
    if (refused && boxHolds.current?.id !== refused.id && edits.current === 0 && (!text || text === refused.text)) {
      setText(refused.text)
      boxHolds.current = { id: refused.id, edits: edits.current, text: refused.text, again: false }
    }
    const held = boxHolds.current
    if (held && !held.again && !kept.some((m) => m.id === held.id)) {
      if (edits.current === held.edits) setText('')
      boxHolds.current = null
      setError('')
    }
  }, [kept, refused, text, setText])
  // The line a person closed stays closed, in this tab: the next thing the agent says is another line
  const closedKey = `it.said.${artifactId}`
  const [closed, setClosed] = useState(() => Number(sessionStorage.getItem(closedKey) ?? 0))
  useEffect(() => {
    if (open) box.current?.focus()
  }, [open])
  const line = said && said.at > closed && (open || now - said.at < SAID_FOR_MS) ? said : null
  // A new line comes out of the bubble over the page, and goes back into it, with a dot on the
  // bubble, once the person turns to the page: it is not left over the page they are using
  const [tucked, setTucked] = useState(false)
  // What the person sent last, with where each has got to as a workspace says it, under the agent's
  // line, and above the line the agent says after it, which answers it: the answer does not stand
  // alone. It is kept with the draft, for as long as the tab is open. One that this browser still
  // keeps is said below, with how it stands here
  const sent = (draft.sent ?? [])
    .filter((m) => !kept.some((k) => k.id === m.id))
    .map((m) => {
      // One that waited here and went by itself since: the outbox knows what It made of it
      const how = m.actionId ? { actionId: m.actionId } : outcomeOf(user, artifactId, m.id)
      const actionId = how && 'actionId' in how ? how.actionId : undefined
      const x = recent?.find((a) => a.id === actionId)
      const got: Delivery | undefined = x
        ? deliveryOf(fateOf(x), { bound: true }, atWork ? 'working' : 'idle', x.at, now)
        : actionId
          ? { is: 'sent' }
          : undefined
      const delivery: Delivery | undefined = off && got?.is === 'waits' ? { is: 'waits', machine: off } : got
      return { id: m.id, who: 'person' as const, text: m.text, at: x?.at ?? m.at, ...(delivery ? { delivery } : {}) }
    })
  // One that went by itself after the tab was loaded again, or from another tab, is known by the id it
  // was sent under. What It made of it is noted with it, as of any other, once It says so
  useEffect(() => {
    const made = (m: SentFrom) => (m.actionId ? undefined : recent?.find((a) => (a as { typedAs?: string }).typedAs === m.id)?.id)
    if (draft.sent?.some(made)) change((d) => ({ ...d, sent: d.sent?.map((m) => ({ ...m, actionId: m.actionId ?? made(m) })) }))
  }, [recent, draft.sent, change])
  const lineAt = line?.at ?? null
  // Whether a call is open now, as a new line comes: it is read there and not passed in, since a new line is what this answers to
  const callingNow = useRef(calling)
  callingNow.current = calling
  useEffect(() => {
    void lineAt
    setTucked(callingNow.current)
  }, [lineAt])
  // A call that opens puts a line that is out back into the bubble
  useEffect(() => {
    if (calling) setTucked(true)
  }, [calling])
  useEffect(() => {
    if (open || lineAt === null) return
    // The page's frame takes the keyboard as the person clicks or types in the page
    const deaf = hearFrame(() => setTucked(true))
    // The page may hold the keyboard already as the line comes, when it is not to take it: what is typed or chosen in it says the same
    const unhear = hearTyping?.(() => setTucked(true))
    // On a screen a finger is used on, a tap in the page need not move the focus, so the line
    // goes back into the bubble by itself after a while
    const touch = typeof matchMedia === 'function' && matchMedia('(hover: none)').matches
    // Not once the person has touched it or the keyboard is in it, as someone reading it is
    const held = { now: false }
    const hold = () => {
      held.now = true
    }
    const card = peek.current
    card?.addEventListener('pointerdown', hold)
    card?.addEventListener('focusin', hold)
    const later = touch ? setTimeout(() => !held.now && !card?.contains(document.activeElement) && setTucked(true), TUCK_MS) : undefined
    return () => {
      unhear?.()
      deaf()
      card?.removeEventListener('pointerdown', hold)
      card?.removeEventListener('focusin', hold)
      clearTimeout(later)
    }
  }, [open, lineAt, hearTyping])
  // Read in the box, it is back in the bubble once the box is closed, with nothing left waiting in it
  const [read, setRead] = useState(0)
  useEffect(() => {
    if (!open || lineAt === null) return
    setRead(lineAt)
    setTucked(true)
  }, [open, lineAt])
  const waiting = !open && tucked && lineAt !== null && lineAt !== read
  useEffect(() => onWaiting(waiting), [waiting, onWaiting])
  // Escape from anywhere on the site's part closes the box, and puts a line that is out back into the bubble, as it does from within either, and the page stays
  const out = !open && !tucked && lineAt !== null
  const closing = useRef(onClose)
  closing.current = onClose
  useEffect(() => {
    if (!open && !out) return
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || composing(e) || escapeLeavesFullscreen() || openInSight()) return
      // Taken here, whichever of the two is heard first: the page's own Escape, which goes back to Pages, leaves one that was taken alone
      e.preventDefault()
      if (open) closing.current()
      else setTucked(true)
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [open, out])
  // How tall the agent's new line stands, for a notice to come up above it on a phone rather than over it
  const peeking = !open && !tucked && lineAt !== null
  useLayoutEffect(() => {
    const el = peek.current
    if (!peeking || !el || typeof ResizeObserver === 'undefined') return
    const root = document.documentElement
    const tall = new ResizeObserver(() => root.style.setProperty('--peek-h', `${el.offsetHeight}px`))
    tall.observe(el)
    return () => {
      tall.disconnect()
      root.style.removeProperty('--peek-h')
    }
  }, [peeking])
  // The box is as tall as what is in it, up to a few lines, after which it scrolls
  useLayoutEffect(() => {
    void text
    void open
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`
  }, [text, open])
  const name = agent ?? 'Your agent'
  const typeTo = `Type to ${agent ?? 'your agent'}`
  // Each new line is said aloud once, as it comes and as a workspace says it, from a region that is there before it, to whoever cannot see it
  const heard = <Aloud>{line ? wordsSaid(name, line.text) : ''}</Aloud>
  // The region stays where it is as what is beside it comes and goes, so that it is not made afresh with the line already in it
  if (!open && !line)
    return (
      <>
        {heard}
        {null}
      </>
    )
  const length = text.trim().length
  const tooLong = length > LIMITS.messageText
  // Said above the box, but for refused words that are in it to be mended. Timed by this browser's own clock, as they were made by it
  const above = kept
    .filter((m) => !m.refused || m.text !== text)
    .map((m) => ({ id: m.id, who: 'person' as const, text: m.text, at: m.at, delivery: heldDelivery(m, Date.now(), connected) }))
  const turnedDown = above.findLast((m) => m.delivery.is === 'refused')
  const answered = (m: Said) => said !== null && said.at > m.at
  const send = () => {
    // The keys go back to the words from the button they were pressed on, also where nothing is sent, as by the second click of two
    box.current?.focus({ preventScroll: true })
    const typed = text.trim()
    if (!typed || tooLong) return
    const held = boxHolds.current
    boxHolds.current = null
    if (refused) dismissMessage(user, artifactId, refused.id)
    // Refused words that found something else typed here are kept beside the box, and are not gone with the next that is sent
    if (refused && held?.id !== refused.id) change((d) => ({ ...d, failed: together(d.failed, { text: refused.text, files: [] }) }))
    void go(typed, held?.again && held.text === typed ? held.id : fresh())
  }
  const go = async (typed: string, id: string) => {
    setError('')
    // The box is emptied as the message goes: it is kept in this browser until It has it, and
    // said above the box meanwhile, so that what is typed next is a message of its own and not
    // one written onto it, while It cannot be reached as much as while it can. That one goes
    // after this one, as everything done on a page does (outbox.ts)
    change((d) => ({
      ...d,
      text: d.text.trim() === typed ? '' : d.text,
      sent: [...(d.sent ?? []).filter((m) => m.id !== id && m.id !== refused?.id), { id, text: typed, at: serverNow() }].slice(-SENT_MOST),
    }))
    try {
      const { actionId } = await message(convex, user, artifactId, id, typed)
      if (actionId) change((d) => ({ ...d, sent: d.sent?.map((m) => (m.id === id ? { ...m, actionId } : m)) }))
    } catch (err) {
      const still = pendingMessages(user, artifactId).find((m) => m.id === id)
      // Kept, and sent again by itself: said above the box, and not put back to be sent a second time
      if (still && !still.refused) return
      // Not sent: the words are put back to be mended, or are kept beside the box, where something has been typed since. One that It refused is still said above the box
      change((was) => {
        const d = { ...was, sent: was.sent?.filter((m) => m.id !== id) }
        if (d.text) return still ? d : { ...d, failed: together(d.failed, { text: typed, files: [] }) }
        boxHolds.current = { id, edits: edits.current, text: typed, again: !still }
        return { ...d, text: typed }
      })
      setError(refusal(err).message)
    }
  }
  /** What the person typed, as their own bubble with where it has got to, drawn as not yet gone where it waits in this browser. */
  const mine = (m: Said) => (
    <p className={`page-talk-mine${['saved', 'notYet', 'refused'].includes(m.delivery?.is ?? '') ? ' page-talk-mine--held' : ''}`} key={m.id}>
      <span className="sr-only">You: </span>
      <span className="page-talk-text" dir="auto">
        {m.text}
      </span>
      {m.delivery && <small className={`ws-delivery is-${m.delivery.is}`}>{deliverySaid(m.delivery, agent)}</small>}
    </p>
  )
  // The agent's line, as a bubble from it, with who said it and when over it, and, out of the bubble, the way to put it away
  const bubble = (dismissable: boolean) =>
    line && (
      <div className="page-talk-said">
        <p className="page-talk-meta">
          <span className="page-talk-avatar">
            <AppMark harness={harness} size={11} />
          </span>
          <b className="page-talk-who">{name}</b>
          <small className="page-talk-when">{ago(line.at, now)}</small>
        </p>
        <span className="page-talk-text" dir="auto">
          {line.text}
        </span>
        {dismissable && (
          <button
            type="button"
            className="page-talk-x"
            aria-label="Put this away"
            title="Put this away"
            onClick={() => {
              keepIn(sessionStorage, closedKey, String(line.at))
              setClosed(line.at)
              onAway()
            }}
          >
            <IconX />
          </button>
        )}
      </div>
    )
  if (!open) {
    // Tucked into the bubble: nothing over the page, and the bubble has a dot for it
    if (tucked)
      return (
        <>
          {heard}
          <div className="page-talk page-talk--tucked" hidden />
        </>
      )
    return (
      <>
        {heard}
        <section
          ref={peek}
          className="page-talk page-talk--peek"
          aria-label={`New from ${name}`}
          // Escape puts the line back into the bubble, and leaves the page where it is
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            e.preventDefault()
            e.nativeEvent.stopImmediatePropagation()
            setTucked(true)
            onAway()
          }}
        >
          <JustCome line={peek} />
          {bubble(true)}
          {mayType && (
            <button type="button" className="page-talk-reply" onClick={onOpen}>
              Reply
            </button>
          )}
        </section>
      </>
    )
  }
  return (
    // The conversation with the page's agent, under the bubble that opened it and over the page, which does not move for it
    <>
      {heard}
      <section
        id="page-talk"
        className="page-talk page-talk--open"
        aria-label={mayType ? typeTo : `What ${agent ?? 'your agent'} said`}
        // Escape closes it from anywhere in it, and leaves the page where it is
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || composing(e)) return
          e.preventDefault()
          e.nativeEvent.stopImmediatePropagation()
          onClose()
        }}
      >
        <header className="page-talk-head">
          <span className="page-talk-avatar">
            <AppMark harness={harness} />
          </span>
          <b className="page-talk-name">{name}</b>
          <button type="button" className="page-talk-close" aria-label="Close" title="Close (esc)" onClick={onClose}>
            <IconX />
          </button>
        </header>
        <Thread typed={[...sent, ...above]}>
          {sent.filter(answered).map(mine)}
          {bubble(false)}
          {sent.filter((m) => !answered(m)).map(mine)}
          {/* Each message kept in this browser until It has it, with how it stands */}
          {above.map(mine)}
          {!line && !sent.length && !kept.length && mayType && (
            <p className="page-talk-hint">{`${name} gets what you type here, with what you do on the page.`}</p>
          )}
          {!mayType && (
            <p className="page-talk-hint">{`${name} works for a workspace, and is typed to from a browser paired as yours, not from this screen.`}</p>
          )}
        </Thread>
        {mayType && (
          <form
            className="page-talk-form"
            onSubmit={(e) => {
              e.preventDefault()
              send()
            }}
          >
            {draft.failed && (
              <NotSent
                unsent={draft.failed}
                onAgain={() => {
                  const words = draft.failed!.text
                  change((d) => ({ ...d, failed: null }))
                  box.current?.focus({ preventScroll: true })
                  void go(words, fresh())
                }}
                onLetGo={() => {
                  change((d) => ({ ...d, failed: null }))
                  box.current?.focus({ preventScroll: true })
                }}
              />
            )}
            <textarea
              ref={box}
              className="page-talk-box"
              rows={1}
              aria-label={typeTo}
              placeholder={`${typeTo}…`}
              autoComplete="off"
              dir="auto"
              enterKeyHint="send"
              value={text}
              onPaste={(e) => {
                if (!pastedFiles(e).length) return
                e.preventDefault()
                setError(NO_FILES)
              }}
              onChange={(e) => {
                edits.current++
                setText(e.target.value)
                if (error === NO_FILES) setError('')
              }}
              onKeyDown={(e) => {
                if (composing(e)) return
                // Enter sends, and Shift and Enter starts a new line
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  send()
                  return
                }
                // Escape closes the box, and does not leave the page as it does anywhere else on the bar
                if (e.key !== 'Escape') return
                e.preventDefault()
                e.nativeEvent.stopImmediatePropagation()
                onClose()
              }}
            />
            <button type="submit" className="page-talk-send" aria-disabled={!text.trim() || tooLong || undefined} aria-label="Send" title="Send (enter)">
              <IconSend />
            </button>
            {/* That it is on its way, waits here or went the bar says aloud, as of anything done on the page. What was refused is said here, with why, and what is too long to send */}
            <Aloud>{tooLong ? tooLongSaid(null) : turnedDown ? `${deliverySaid(turnedDown.delivery, agent)}: ${theirs(turnedDown.text)}` : ''}</Aloud>
            {tooLong && <span className="page-talk-long">{tooLongSaid(length)}</span>}
            {/* Why words It refused were refused, beside them where they are in the box to be mended. Not in it, they are said above it, with why */}
            {(error || (refused && refused.text === text)) && (
              <span className="error" role="alert">
                {error || refused?.refused}
              </span>
            )}
          </form>
        )}
      </section>
    </>
  )
}

/** The cover over a line of the agent's that has only just come: on a phone it comes over the foot of the page, where a press aimed at the page was Reply. */
const JustCome = ({ line }: { line: RefObject<HTMLElement | null> }) => <Settling on={!useStill(line, null)} />

/**
 * The page's agent is at work because It reopened its conversation, with nobody at the machine
 * to watch it: said in a word, with the one thing to do about it, which is to stop it.
 */
function Working({
  artifactId,
  stopping,
  expectedRun,
  note,
  user,
  machine: called,
  machineSeenAt,
  agent,
  mayStop = true,
}: {
  artifactId: Id<'artifacts'>
  stopping: boolean
  expectedRun: string
  /** How the run was reopened, where that is not as the person chose, in a plain sentence of It's own: said beside it. */
  note: string | null
  user: string
  machine: string | null
  machineSeenAt: number | null
  agent: string | null
  /** Whether this browser may stop it: a screen may not stop a workspace's agent, and is told that it works and no more. */
  mayStop?: boolean
}) {
  const machine = called && theirs(called)
  const stop = useMutation(api.artifacts.stop)
  // A stop is It's to keep, and It has it only once It has answered. Until then it is in this
  // tab alone: it is said to be on its way, and not to have been asked
  // It is not this view's, which the person may leave and come back to meanwhile
  const stopped = `${artifactId} ${expectedRun}`
  const sending = useOnWay(stopsGoing).has(stopped)
  // It answers within a moment where it can be reached, and a sentence that came and went with
  // the answer would only flicker: the stop is said to be on its way once it has been for a while
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!sending) return setLate(false)
    const timer = setTimeout(() => setLate(true), SENDING_SAID_MS)
    return () => clearTimeout(timer)
  }, [sending])
  const [asked, setAsked] = useState(false)
  const ending = stopping || asked
  /** The button's name, by the app, as the one in a workspace's seat has it. */
  const named = `Stop ${agent ?? 'your agent'}`
  // What else was done on the page while it works: said, so that the person knows it is held and what a stop takes with it
  const recent = useKept(api.actions.forArtifact, { artifactId }, true)
  const more = Math.max(0, (recent?.filter((a) => a.delivery !== 'handed_off').length ?? 0) - 1)
  const now = heardBy(useNow(1_000))
  const unreachable = useUnreachable()
  useSyncExternalStore(watchOutbox, outboxChanges)
  // Something done here that this browser would not store is lost with the tab, whatever the agent is doing: said beside the rest
  // How it was reopened, where that is not as the person chose: said for as long as it runs
  const reopenedSo = note && (
    <span className="status" data-tone="wait">
      {note.replace(/[.\s]+$/, '')}
    </span>
  )
  const keepOpen = unsaved(user, artifactId) > 0 && (
    <span className="status" data-tone="wait">
      Not sent yet. This browser could not save it, so keep this tab open
    </span>
  )
  // That it is working is the machine's own word, and is as good as the machine is there to
  // give it: one that has gone quiet, or said it was stopping, may have ended the run or may
  // not, and cannot be told to stop until it is back. Said as that, and not as work going on.
  const askStop = () => {
    if (sending) return
    stopsGoing.set(stopped, true)
    const release = holdPending(user)
    stop({ artifactId, expectedRun, ...stopMade(), expectedSession: thisSession() })
      .then(
        (said) => {
          stopsGoing.delete(stopped)
          // It may answer that nothing was running there to stop any more: that is said, and the stop is offered again, until the bar goes with the run
          setAsked(said.stopping)
          if (!said.stopping) say(NOTHING_TO_STOP)
        },
        (err) => {
          stopsGoing.delete(stopped)
          say(refusal(err).message, 'error')
        },
      )
      .finally(release)
  }
  // A stop on its way is lost with the tab, as anything is that is nowhere but here: said beside
  // the rest until It has answered, or the page hears from It that the run is being stopped
  const sendingStop = sending && late && !ending && (
    <span className="status" data-tone="wait">
      Sending the stop. Keep this tab open until it is sent
    </span>
  )
  // And as good as It is there to pass it on: what is said first is that It cannot be reached, as
  // over a page whose agent is at rest
  const quiet = machineSeenAt === null || now - machineSeenAt >= ALIVE.onlineMs
  if (unreachable || quiet)
    return (
      <>
        {unreachable ? (
          // Something this browser could not save is said to be so just below
          !keepOpen && <OutOfReach saved={unsent(user, artifactId) > 0} />
        ) : (
          <span className="status" data-tone="wait">
            {ending
              ? `Asked to stop. ${machine ?? 'Its machine'} is not answering, and is told when it is back`
              : `${machine ?? 'Its machine'} is not answering. Whether ${agent ?? 'your agent'} is still at work there is not known`}
          </span>
        )}
        {sendingStop}
        {reopenedSo}
        {keepOpen}
        {/* It can still be asked to stop: It keeps the asking, and the machine acts on it the moment it is back. Not a second time while one is on its way */}
        {mayStop && !ending && (
          <button
            type="button"
            className="working-stop"
            // Kept while one is on its way, with the keyboard on it: refused, it is pressed again
            aria-disabled={sending || undefined}
            title={unreachable ? 'Stop when It is back' : 'Stop when its machine is back'}
            aria-label={named}
            onClick={askStop}
          >
            <IconStop />
            Stop
          </button>
        )}
      </>
    )
  // What was done here and has not reached It is not with the agent that is working
  const notSent = unsent(user, artifactId)
  return (
    <>
      <span className="working">
        <span className="working-dot" data-ending={ending || undefined} />
        <span className="working-words">
          {ending ? 'Stopping' : more ? `Working, ${more} more waiting` : 'Working'}
          {notSent > 0 && `, and ${notSent} not sent yet`}
        </span>
        {mayStop && !ending && (
          <button
            type="button"
            className="working-stop"
            aria-disabled={sending || undefined}
            title={more ? `${named}. What is waiting goes with it.` : named}
            aria-label={named}
            onClick={askStop}
          >
            <IconStop />
            Stop
          </button>
        )}
      </span>
      {sendingStop}
      {reopenedSo}
      {keepOpen}
    </>
  )
}

/** That It cannot be reached, over every page alike and whatever its agent was last heard to do, with what becomes of what is done there: `saved` where something waits here to be sent. */
function OutOfReach({ saved }: { saved: boolean }) {
  return (
    <span className="status" data-tone="bad">
      Can’t reach It. {saved ? 'Saved on this browser, and sent when It is back' : 'What you do here is saved on this browser, and sent when It is back'}
    </span>
  )
}

/**
 * Where the last thing the person did has got to, with what can be asked of It about it. The
 * question asked before that is held here, beside whatever is said: that changes as the agent takes
 * the click or the connection is lost, and the question stays until it is answered.
 */
export function ActionStatus({ stands = null, ...of }: Omit<Parameters<typeof useStatusSaid>[0], 'ask'> & { stands?: ReturnType<typeof standsSaidOver> }) {
  const [ask, asking] = useAsk()
  // Where nothing is to be said of what was done here: how the page's agent stands, where its card says that and nothing else over the page does
  const said =
    useStatusSaid({ ...of, ask }) ??
    (stands && (
      <span className="status" data-tone={stands.failed ? 'bad' : undefined}>
        {stands.mark}
      </span>
    ))
  return (
    <>
      {said}
      {asking}
    </>
  )
}

/** Where the last thing the person did has got to: saved here, accepted, or with the agent. Null where there is nothing to say of it. */
function useStatusSaid({
  ask,
  artifactId,
  user,
  machine: called,
  machineSeenAt,
  machineGone,
  machinePaused,
  addonRuntime,
  pending,
  wakes,
  mayWake,
  mayRetry,
  connection,
  harness,
  agent,
  stoppedAt,
  stoppedSequence,
  wakeFailed,
  answeredAt,
  turn,
  faulted = false,
  slug,
  conversation = true,
  workspace = false,
  typed = null,
}: {
  /** Asks the person before a step, in a question that outlives what is said here. */
  ask: ReturnType<typeof useAsk>[0]
  artifactId: Id<'artifacts'>
  user: string
  machine: string | null
  machineSeenAt: number | null
  /** The machine the page was made on is no longer one of the person's. */
  machineGone: boolean
  /** Why the page's machine, though it is there, hands nothing to an agent for now. Null where it does. */
  machinePaused: string | null
  addonRuntime: { state: string; idle?: boolean; detail: string } | null
  /** How many things done on the page are waiting for its agent, as It counts them: all of them, however long ago they were done. */
  pending: number
  /** Where the page's agent app can have a closed conversation reopened: the machine that would, and whether that is switched on there. */
  wakes: { machineId: string; harness: string; on: boolean } | null
  /** Whether this browser may switch that on: one paired as the person's own. */
  mayWake: boolean
  /** Whether this browser may have what was set aside on the page tried again: the person's own, with an It that takes that. */
  mayRetry: boolean
  connection?: PageConnection | null
  /** The owning app is known even where its conversations cannot be reopened. */
  harness: string | null
  agent: string | null
  /** When a person last stopped the page's agent, if they have. */
  stoppedAt: number | null
  /** Where that stop stands in the order the person's clicks and stops were written in (see `beforeStop`). */
  stoppedSequence: number | null
  /** Why the page's conversation could not be reopened, the last time that was tried and did not work. */
  wakeFailed: { at: number; why: string } | null
  /** When the page's agent last changed the page, by publishing it or writing its state. */
  answeredAt: number | null
  /** What the page's machine said of the turn of its conversation. Null where it said nothing. */
  turn: Turn | null
  /** Whether the bar says that the page's own script failed. */
  faulted?: boolean
  /** The page's id, by which an agent waits on it. */
  slug: string
  /**
   * Whether a conversation of an agent app It knows was recorded as the page's when it was made.
   * A page made where none was, as by an agent app It has no add-on for, reaches its agent
   * only when that agent waits on it with `it wait`.
   */
  conversation?: boolean
  /**
   * Whether the page is a workspace's. What is done on it reopens the workspace's conversation as
   * what is typed to it does, whatever Auto-wake is set to, so nothing is said of Auto-wake.
   */
  workspace?: boolean
  /** Where what was last typed to the workspace's agent, or answered it, has got to (`typedOver`). */
  typed?: { at: number; became: string; has: boolean } | null
}) {
  const machine = called && theirs(called)
  const convex = useConvex()
  const setWake = useMutation(api.machines.wake)
  const retry = useMutation(api.actions.retry)
  const recent = useKept(api.actions.forArtifact, { artifactId }, true)
  // Asking for what was set aside to be tried again is It's to keep once It has answered, and is
  // said to be on its way until then, as a stop is, once it has been for a moment
  const [retrying, setRetrying] = useState(false)
  const [retryLate, setRetryLate] = useState(false)
  useEffect(() => {
    if (!retrying) return setRetryLate(false)
    const timer = setTimeout(() => setRetryLate(true), SENDING_SAID_MS)
    return () => clearTimeout(timer)
  }, [retrying])
  // Looked at every second: what is said of a click that nobody has taken changes within a few
  // seconds of it, and a person who is not told by then has usually pressed again
  const now = useNow(1_000)
  // Machines is in the person's own browsers alone, and a paired screen is told so wherever it is sent there
  const yours = mayWake ? '' : ', in a browser paired as yours'
  /** The time its machine is judged by. */
  const heard = heardBy(now)
  // What is said of a click is said again the moment one is saved here or let go of, and the
  // moment the connection comes or goes: what the backend last said is about the click before it
  useSyncExternalStore(watchOutbox, outboxChanges)
  const connected = useSyncExternalStore(
    useCallback((fn: () => void) => convex.subscribeToConnectionState(fn), [convex]),
    () => convex.connectionState().isWebSocketConnected,
  )
  // A click is said to be on its way only for the first few seconds after it was made, and only
  // over a connection that says it is there. A connection can say so and carry nothing, so a
  // click not taken by then is said not to have been sent, and that is said by itself when the
  // time comes
  const until = onItsWayUntil(user, artifactId)
  const onItsWay = connected && until !== null && Date.now() < until
  const [, look] = useState(0)
  useEffect(() => {
    if (!onItsWay || until === null) return
    // Looked at again a moment past the time, so that a timer that runs a little early does not find it not yet come
    const t = setTimeout(() => look((n) => n + 1), Math.max(0, until - Date.now()) + 50)
    return () => clearTimeout(t)
  }, [onItsWay, until])
  // It cannot be reached: said once that has gone on for a few seconds, whatever was last done
  // here. A page that is open when It stops otherwise looks exactly as it did, and the person
  // goes on using a page whose agent hears nothing. A moment without a connection is not said.
  const [down, setDown] = useState(false)
  useEffect(() => {
    if (connected) return setDown(false)
    const t = setTimeout(() => setDown(true), DOWN_MS)
    return () => clearTimeout(t)
  }, [connected])
  // What still waits, of the last things done here, and how many wait in all: It's own count,
  // where more wait than the last few show
  const stillWaiting = recent?.filter((a) => a.delivery !== 'handed_off') ?? []
  const waiting = Math.max(stillWaiting.length, recent ? pending || 0 : 0)
  // New backends report the owning app to both roles. Older ones expose inventory only to
  // owners, so that fallback is asked only while something waits and the page names its app.
  const fallback = connection === undefined && mayWake && harness !== null && stillWaiting.length > 0
  const machines = useMachineList(true, fallback) as
    | { id: string; name: string; wanted: string[]; harnesses?: { id: string; addon: string; version?: string }[] }[]
    | undefined
  // Older backends give the machine's ID only with wake details. Otherwise its name must
  // identify exactly one machine; two machines with the same name cannot be told apart here.
  const matches = machines?.filter((m) => (wakes ? m.id === wakes.machineId : called !== null && m.name === called))
  const readiness: PageConnection | undefined =
    connection ??
    (fallback ? (reportedConnection(harness, matches?.length === 1 ? matches[0] : undefined) ?? { harness, state: 'unknown', queue: false }) : undefined)
  // The bar speaks of the last thing that is still waiting, where anything is: that something
  // done after it was dealt with does not make it so. Otherwise of the last thing done.
  const last = stillWaiting[0] ?? recent?.[0]
  // An answer to a call that ended under what the person was writing in it is another's, given
  // elsewhere: said to be that, since "Sent" would be read of theirs, which was not
  const over = useOverHere()
  const by = (last as { answersCall?: string } | undefined)?.answersCall
  const sent = by !== undefined && over.has(by) ? 'Answered elsewhere' : 'Sent'
  // Sent with no copy kept here, because this browser would not store one: closing the tab now would lose it
  if (unsaved(user, artifactId) > 0)
    return (
      <span className="status" data-tone="wait">
        {onItsWay ? 'Sending' : 'Not sent yet'}. This browser could not save it, so keep this tab open
      </span>
    )
  if (unsent(user, artifactId) > 0)
    return onItsWay ? (
      <span className="status" data-tone="wait">
        Sending…
      </span>
    ) : down ? (
      <OutOfReach saved />
    ) : (
      <span className="status">Saved on this browser, not sent yet</span>
    )
  if (down) return <OutOfReach saved={false} />
  // A turn of the conversation is running, as its machine says: said in place of anything that
  // says the agent has what was done, or that nothing is to be said, and never in place of what
  // asks something of the person or says that something is waiting or went wrong, which is said
  // first. Nothing above this line is about the agent, and what is below is, but for those
  // (What the bar says beside this of a page's fault and of clicks refused asks something of the person too, and the agent is not said to be working beside it)
  const working =
    !faulted && refusedClick(user, artifactId) === null && refusedLately(user, artifactId) === null && atWorkNow({ turn, machineSeenAt, stoppedAt }, heard)
  // What was typed or answered in the workspace, where that came after all that was done on the page. Said aloud by the workspace, and not here as well (workspace.tsx)
  if (typed && !(typed.has && working) && (!last || (last.delivery === 'handed_off' && typed.at > last.at)))
    return (
      <span className="status" data-tone={typed.has ? 'ok' : 'wait'} aria-hidden="true">
        {typed.became}
      </span>
    )
  if (!last) return working ? <WorkingNow agent={agent} seated={workspace} /> : null
  // Everything among the last things done was dealt with, and something older still waits
  if (last.delivery === 'handed_off' && waiting > 0)
    return (
      <span className="status" data-tone="wait">
        {`${waiting} earlier ${waiting === 1 ? 'thing' : 'things'} done here ${waiting === 1 ? 'is' : 'are'} still waiting for ${agent ?? 'your agent'}`}
      </span>
    )
  // What has been settled is said for ten minutes and then no more. What has not, something
  // still waiting for a machine or for an agent, is said for as long as it waits, with what
  // can be done about it: gone from the bar, it looked done when nothing had come of it.
  // (An agent that is still at work on it is neither: its turn is said for as long as it runs)
  const atWork = turnFor(last, { turn, machineSeenAt, stoppedAt, stoppedSequence }, heard)
  if (now - last.at > SETTLED_SAID_MS && last.delivery === 'handed_off' && atWork !== 'running')
    return working ? <WorkingNow agent={agent} seated={workspace} /> : null
  // The agent was stopped after the last thing done here: said as that, whatever became of it.
  // What was waiting then went with the stop, and the next thing done reopens the conversation.
  // (Not of something its agent had already said was done, or could not be done: a stop that
  // came after that, on this page or another of the conversation's, changed nothing about it)
  const settled = last.delivery === 'handed_off' && last.route !== 'stopped' && (last.outcome === 'succeeded' || last.outcome === 'failed')
  // (A turn that is running now began after that stop, or it would not be said to be running)
  // (Whether it was done before the stop is told by where the two stand in the order they were written in, where they have a place in it: see `beforeStop`)
  // (And so is what that very stop dropped as it arrived: something a browser held from before the stop and sent after it)
  const withThatStop = last.route === 'stopped' && stoppedSequence !== null && (last as { stoppedSequence?: number | null }).stoppedSequence === stoppedSequence
  const stopped = stoppedAt !== null && (beforeStop(last, { stoppedAt, stoppedSequence }) || withThatStop)
  if (stopped && !settled && working) return <WorkingNow agent={agent} seated={workspace} />
  if (stopped && !settled) {
    // Everything of that conversation's that was waiting went with the stop, and is said to have.
    // Each is counted by the stop it went with: what an earlier stop of the same conversation
    // dropped was done before this one too, and is none of this one's. Where the stop or what it
    // dropped does not say which stop that was, each is counted by when it was dropped. (Functions
    // from before they said when leave only the hour before the stop to go by)
    const dropped = (recent ?? []).filter((x) => {
      if (x.route !== 'stopped') return false
      const by = (x as { stoppedSequence?: number | null }).stoppedSequence
      if (stoppedSequence !== null && by != null) return by === stoppedSequence
      return x.at <= stoppedAt && (x.handedAt == null ? stoppedAt - x.at < 3_600_000 : x.handedAt >= stoppedAt)
    }).length
    return <span className="status">{dropped > 1 ? `Stopped, with ${dropped - 1} more that ${dropped === 2 ? 'was' : 'were'} waiting` : 'Stopped'}</span>
  }
  // Dropped by a stop the page no longer says the time of, having changed conversation or machine
  // since. The person stopped it all the same, and it is never said as something the agent could not do
  if (last.route === 'stopped') return working ? <WorkingNow agent={agent} seated={workspace} /> : <span className="status">Stopped</span>
  if (last.delivery === 'handed_off') {
    // The agent has changed the page since: its answer is on the page, and the bar has nothing to add.
    // Left up, "Your agent has it" read as an agent still at work, minutes after it had answered.
    // (Handed over and not yet said to be done is what `running` means: every click an add-on took is that, until its agent says more)
    const changed = answeredAt !== null && answeredAt > last.at
    // The agent said it could not do it, and has changed the page since it said so: what it put
    // there is later than the failure, which the bar no longer says. Left up, the red read as out
    // of date beside the answer the agent had gone on to give (seen with Codex, retrying a photo)
    const failed = last.outcome === 'failed' && !(last.settledAt != null && answeredAt !== null && answeredAt > last.settledAt)
    // And what else done here it said it could not do only once the last was done, so that the bar
    // never said so before the person went on: said beside what became of the last, which alone
    // would read as all of it having gone well. On the same terms as the last: not stopped, and
    // not where the agent has changed the page since
    const failedToo = (recent ?? []).filter(
      (x) =>
        x !== last &&
        x.delivery === 'handed_off' &&
        x.route !== 'stopped' &&
        x.outcome === 'failed' &&
        x.settledAt != null &&
        x.settledAt > last.at &&
        !(x.settledAt != null && answeredAt !== null && answeredAt > x.settledAt) &&
        !(stoppedAt !== null && beforeStop(x, { stoppedAt, stoppedSequence })),
    ).length
    // Unless it is still at work, as its machine says: then that is said, since the page looks done and its agent is not
    // A turn of its conversation is running: that is said, whatever became of what was done, but
    // where the agent said it could not do it, which the person may want to do again
    // A turn that this click began, still running a while after it was handed over, with nothing on the page since
    // (Begun by it: between the click and a few seconds after it was handed over, and not a turn the person began later by typing)
    const handed = last.handedAt ?? last.at
    const begunByIt = turn !== null && turn.since >= last.at && turn.since <= handed + 10_000
    const mayWait = atWork === 'running' && begunByIt && !changed && (last.outcome === null || last.outcome === 'running') && now - handed > MAY_WAIT_MS
    if (working && !failed && !failedToo) return <WorkingNow agent={agent} seated={workspace} mayWait={mayWait} />
    if ((last.outcome === null || last.outcome === 'running' || (last.outcome === 'failed' && !failed)) && changed && !failedToo) return null
    // Its turn ended after it was handed over, and the page is as it was: said as that. Left as
    // "Your agent has it", it read as an agent still at work on something it had finished with
    if (atWork === 'ended' && !failedToo) return <span className="status">{`${agent ?? 'Your agent'} finished without changing this ${NOUN.one}`}</span>
    // When what became of it cannot be told, the person is told exactly that, so they can decide whether to do it again
    const said =
      last.outcome === 'failed'
        ? `${agent ?? 'Your agent'} could not do that`
        : last.outcome === 'succeeded'
          ? 'Done'
          : last.outcome === 'unknown'
            ? `${agent ?? 'Your agent'} got it; whether it finished is not known`
            : `${agent ?? 'Your agent'} has it`
    // Said in the one sentence where that is about the agent already, and not with its name a second time
    const goesOn = last.outcome === null || last.outcome === 'running'
    const alsoSaid =
      failedToo === 0 || last.outcome === 'failed'
        ? ''
        : `${goesOn ? ', and' : `. ${agent ?? 'Your agent'}`} could not do ${failedToo === 1 ? 'something else done here just before' : `${failedToo} other things done here just before`}`
    return (
      <span className="status" data-tone={last.outcome === 'failed' || failedToo > 0 ? 'bad' : last.outcome === 'unknown' ? 'wait' : 'ok'}>
        {said}
        {alsoSaid}
      </span>
    )
  }
  // Nothing is waited for on a machine that was removed: said as what it is, with what would get it to the agent
  if (machineGone)
    return (
      <span className="status" data-tone="wait">
        {`${machine ?? 'Its machine'} was removed from It. ${agent ?? 'Your agent'} gets this when its conversation is open on one of your machines${waiting > 1 ? ` (${waiting})` : ''}`}
      </span>
    )
  // Judged against the backend's clock, and again every second: a machine that goes quiet changes nothing in the data
  const online = machineSeenAt !== null && heard - machineSeenAt < ALIVE.onlineMs
  if (!online)
    return <span className="status" data-tone="wait">{`Waiting for ${machine ?? 'your machine'} to come online${waiting > 1 ? ` (${waiting})` : ''}`}</span>
  // Its machine is there and hands nothing over for now: said as that, before anything about
  // the conversation. Opening the conversation changes nothing, and neither does reopening it
  if (machinePaused)
    return (
      <span className="status" data-tone="wait">
        {machinePaused === 'unchecked'
          ? `${sent}${waiting > 1 ? ` (${waiting})` : ''}. ${machine ?? 'Its machine'} is still asking It whether the two work together, and hands it to ${agent ?? 'your agent'} once it knows`
          : // Which of the two is behind is not known here: it may be this machine, or the one It runs on
            `${sent}${waiting > 1 ? ` (${waiting})` : ''}. ${machine ?? 'Its machine'} and It are of versions that do not work together, so ${agent ?? 'your agent'} gets it once the one that is behind is updated. Machines says more${yours}`}
      </span>
    )
  // Sent, and not taken for a while: its conversation may be closed. The owner can switch on
  // the reopening of such conversations, here as under Machines, and it is so from then on
  const slow = now - last.at > WAKE_OFFER_MS
  // A machine has it in hand and has not been able to give it to the agent: the conversation is
  // open and at work on something else. With nobody holding it, nothing on that machine was
  // listening for it: the conversation is closed, or its app is not running.
  const busy = last.delivery === 'leased'
  // A conversation is reopened only for what was done in the last day. For anything older the
  // switch would change nothing, so it is not offered, and the bar says what would bring it
  const tooOld = now - (last.madeAt ?? last.at) > WAKE_BACK_MS
  const addonBlocked = addonRuntime?.state === 'incompatible' || addonRuntime?.idle === false
  if (slow && !busy && addonBlocked)
    return (
      <span className="status" data-tone="wait">
        {sent}. {addonRuntime?.detail}
      </span>
    )
  const offer = !workspace && mayWake && wakes && readiness?.state === 'connected' && !wakes.on && slow && !busy && !tooOld
  // Its app is not connected on that machine. The machine hands nothing to such an app and
  // reopens no conversation of it, whatever Auto-wake is set to, so opening the conversation
  // brings nothing and neither would waking it: said as that, with where it is put right
  if (readiness?.state === 'disconnected' && slow)
    return (
      <span className="status" data-tone="wait">
        {`${sent}${waiting > 1 ? ` (${waiting})` : ''}. ${agent ?? 'Its agent app'} is not connected on ${machine ?? 'its machine'}, and gets it once it is connected there, under Machines${yours}`}
      </span>
    )
  if (readiness && readiness.state !== 'connected' && slow) {
    const app = agent ?? 'Its agent app'
    const prefix = `${sent}${waiting > 1 ? ` (${waiting})` : ''}. `
    const reason =
      readiness.state === 'needs_approval'
        ? readiness.queue
          ? `${app}’s hooks need approval. A conversation that is open there still gets what you do. ${CODEX_TRUST}. ${NOTHING_IN_T3}`
          : `${app}’s add-on needs approval. ${readiness.harness === 'codex' ? `${CODEX_TRUST}. ${NOTHING_IN_T3}` : 'Open the app to review it'}`
        : readiness.state === 'disabled'
          ? `It’s add-on is turned off in ${agent ?? 'its agent app'} on ${machine ?? 'its machine'}, so this does not reach its conversation by itself. Turn it back on under Machines${yours}`
          : readiness.state === 'connecting'
            ? `${app} is still connecting on ${machine ?? 'its machine'}. Check Machines${yours && `${yours},`} if it does not finish`
            : readiness.state === 'too_old'
              ? `${app} needs an update before It can connect it. Check Machines${yours}`
              : readiness.state === 'unavailable'
                ? `${app}’s add-on is unavailable on ${machine ?? 'its machine'}. Check Machines${yours}`
                : readiness.state === 'error'
                  ? `${app}’s add-on could not connect on ${machine ?? 'its machine'}. Check Machines${yours}`
                  : `It has not confirmed ${app}’s connection on ${machine ?? 'its machine'}. Check Machines${yours}`
    return (
      <span className="status" data-tone="wait">
        {prefix + reason}
      </span>
    )
  }
  // What was set aside can be tried again from the bar, beside what says that it was set aside or
  // that the conversation could not be reopened, and nowhere else. Turning Auto-wake on would
  // bring back nothing set aside, which no machine is offered, so Wake is not offered beside it:
  // once it is back, the bar says what it says of anything waiting, Wake included, where that
  // is what would get it there. (While a run It reopened is working, the bar is about that run,
  // with Stop: a run of the conversation gives back what was set aside for it by itself)
  const askRetry = async () => {
    if (!(await ask({ ...retryAsked(agent ?? 'your agent', called ?? 'its machine', workspace), act: 'Try again' }))) return
    setRetrying(true)
    const release = holdPending(user)
    retry({ artifactId, expectedSession: thisSession() })
      .then(
        () => setRetrying(false),
        (err) => {
          setRetrying(false)
          say(refusal(err).message, 'error')
        },
      )
      .finally(release)
  }
  const retryOffered = mayRetry && stillWaiting.some((a) => a.parked) && (
    <>
      {retrying && retryLate && (
        <span className="status" data-tone="wait">
          Asking to try again. Keep this tab open until it is sent
        </span>
      )}
      {/* Not a second time while one is on its way, and kept meanwhile with the keyboard on it: refused, it is pressed again */}
      <button
        type="button"
        className="link"
        aria-disabled={retrying || undefined}
        title="Try it again now, without waiting for its conversation to run"
        onClick={() => retrying || void askRetry()}
      >
        Try again
      </button>
    </>
  )
  // Its machine will not start its conversation for it, and says why, with what to do: as for a
  // Claude Code conversation that is open without It's add-on, which a reopening would run a
  // second copy of. Said for as long as it waits there, since the reason is kept with the click
  // itself. (Backends from before they kept one say none) A Codex conversation whose last turn
  // the person interrupted is open, and nothing failed: Codex takes it with their next message
  // there, so it is said to be waiting, and not to be something It could not reopen. So is a Claude
  // Code conversation whose last turn they stopped, and one whose machine asks T3 Code, for a few
  // seconds, whether a thread of it holds the conversation
  if (last.delivery === 'pending' && last.heldBack) {
    const nothingFailed = NOT_YET.includes(last.heldBack)
    return (
      <span className="status" data-tone={nothingFailed ? 'wait' : 'bad'}>
        {`${nothingFailed ? `Not handed to ${agent ?? 'your agent'} yet` : `Couldn’t reopen ${agent ?? 'your agent'}`}${waiting > 1 ? ` (${waiting})` : ''}: ${last.heldBack}`}
      </span>
    )
  }
  // Set aside by its machine after tries that came to nothing. Nothing tries it again until its
  // conversation is heard from, and it is deleted a month after it was done if that never
  // happens, so both are said: left as "Waiting", it looked as if It were still at it.
  // (Backends from before they said which were set aside say none were)
  if (last.parked) {
    const aside = stillWaiting.filter((a) => a.parked)
    const them = aside.length > 1 ? 'them' : 'it'
    const count = aside.length > 1 ? ` (${aside.length})` : ''
    // The first of them to go is the one said, as the day it goes on, in the person's own way of writing dates
    const goes = Math.min(...aside.map((a) => a.expiresAt ?? Number.POSITIVE_INFINITY))
    const woke = wakeFailed !== null && wakeFailed.at >= last.at
    const tried = woke
      ? `Couldn’t reopen ${agent ?? 'your agent'}${count}: ${wakeFailed.why.replace(/[.\s]+$/, '')}`
      : `Couldn’t hand ${them} to ${agent ?? 'your agent'}${count}`
    return (
      <>
        <span className="status" data-tone="bad">
          {`${tried}. It does not try again until its conversation next runs${Number.isFinite(goes) ? `, and ${aside.length > 1 ? 'starts deleting them' : 'deletes it'} on ${dayOf(goes)} if that has not happened by then` : ''}${woke ? `. ${openItYourself(agent)}` : ''}`}
        </span>
        {retryOffered}
      </>
    )
  }
  // Tried, and it could not be reopened: said as that, with why where it is asked for, and then
  // what the person can do, which is to open the conversation themselves: what waits is handed to
  // it there. Said with the app's own last words alone, as "… Please run /login", it named nothing
  // the person could act on, and they typed that into the page. Where an earlier click of the
  // page's was set aside after such tries, it can be tried again from here
  if (wakeFailed && wakeFailed.at >= last.at)
    return (
      <>
        <span className="status" data-tone="bad">
          {`Couldn’t reopen ${agent ?? 'your agent'}${waiting > 1 ? ` (${waiting})` : ''}: ${wakeFailed.why.replace(/[.\s]+$/, '')}. ${openItYourself(agent)}`}
        </span>
        {retryOffered}
      </>
    )
  return (
    <>
      <span className="status" data-tone="wait">
        {/* Not taken after a while: said as what it is, busy or closed, so that the person knows whether to wait or to do something */}
        {slow && busy
          ? // Held for a conversation that was listening a moment ago. Busy where a turn of it is
            // known to run; otherwise it may as well have just been closed, which looks the same
            // here for the few seconds until its machine stops trusting what it last heard
            working
            ? `${sent}. ${agent ?? 'Your agent'} is busy, and gets it when it is free${waiting > 1 ? ` (${waiting})` : ''}`
            : `${sent}. ${agent ?? 'Your agent'} has not taken it yet${waiting > 1 ? ` (${waiting})` : ''}. The agent may be busy, or its conversation may have just closed`
          : // No conversation of an app It knows has the page, so no add-on is there to check: it reaches an agent that waits on it, however long ago it was done
            slow && !conversation
            ? `${sent}${waiting > 1 ? ` (${waiting})` : ''}. Your agent gets this when it next waits on this page: it wait --id ${slug}`
            : slow && tooOld
              ? `Done more than a day ago${waiting > 1 ? ` (${waiting})` : ''}. ${agent ?? 'Your agent'} gets it when its conversation is next open`
              : // A workspace's conversation is reopened for it whatever Auto-wake is set to: it is on its way there
                slow && workspace
                ? `${sent}${waiting > 1 ? ` (${waiting})` : ''}. It reopens ${agent ?? 'its agent'}’s conversation for this, as it does for what you type`
                : // The person turned Auto-wake off for this app on that machine: said as that, and not as a fault of the add-on
                  slow && wakes && !wakes.on
                  ? `${sent}${waiting > 1 ? ` (${waiting})` : ''}. Auto-wake is off for ${agent ?? 'its agent app'} on ${machine ?? 'its machine'}, so this waits until its conversation is open. ${mayWake ? 'You can turn Auto-wake on' : 'Auto-wake can be turned on'} under Machines${yours}`
                  : slow && !wakes?.on
                    ? `${sent}. ${agent ?? 'Your agent'} is not listening${waiting > 1 ? ` (${waiting})` : ''}. Open its conversation and check the add-on under Machines${yours}`
                    : `${sent}. Waiting for ${agent ?? 'your agent'}${waiting > 1 ? ` (${waiting})` : ''}`}
      </span>
      {offer && (
        <button
          type="button"
          className="link"
          title="Its conversation may be closed. Reopen it for this click, and from now on."
          onClick={async () => {
            if (await ask({ ...wakeAsked(agent ?? 'your agent', called ?? 'its machine'), act: 'Turn on Auto-wake' }))
              orWaits(
                orLetGo(setWake({ machineId: wakes.machineId as Id<'machines'>, harness: wakes.harness, on: true, ...switchMade() }), () =>
                  switchedSaid(`Auto-wake for ${agent ?? 'your agent'} on “${machine ?? 'its machine'}”`, false),
                ),
              ).catch((err) => say(refusal(err).message, 'error'))
          }}
        >
          Wake it
        </button>
      )}
    </>
  )
}

/** Whether It has not been reachable for longer than a connection takes to come back by itself. */
export function useUnreachable(): boolean {
  const convex = useConvex()
  const connected = useSyncExternalStore(
    useCallback((fn: () => void) => convex.subscribeToConnectionState(fn), [convex]),
    () => convex.connectionState().isWebSocketConnected,
  )
  // Known at once where it has been tried in vain for a while already, as when a page is opened then
  const [down, setDown] = useState(() => !connected && convex.connectionState().connectionRetries > DOWN_TRIES)
  useEffect(() => {
    if (connected) return setDown(false)
    const t = setTimeout(() => setDown(true), DOWN_MS)
    return () => clearTimeout(t)
  }, [connected])
  return down
}

/**
 * What stands in a view's place until It has said what is in it: nothing, for the moment that
 * takes, and, where It cannot be reached, the view's name with when it comes, as a page's says.
 */
export function NotYetHere({ className, title, comes }: { className: string; title?: string; comes: string }) {
  const unreachable = useUnreachable()
  if (!unreachable) return <main className={className} role="status" />
  // As each of the two says that there is nothing in it: a view with a name in a panel under it, and Pages in the middle
  return (
    <main className={className} role="status">
      {title ? (
        <>
          <header className="list-head">
            <h1>{title}</h1>
          </header>
          <div className="panel panel-pad">
            <p className="modal-lede">{awaySaid(comes)}</p>
          </div>
        </>
      ) : (
        <div className="grid-empty">
          <PagesHeading />
          <p className="grid-empty-line">{awaySaid(comes)}</p>
        </div>
      )}
    </main>
  )
}
/** That something comes only once It is back, for a view or a part of one that was opened while It cannot be reached. */
export const awaySaid = (comes: string): string => `Can’t reach It. ${comes} when It is back.`

/** What the person can do where a conversation could not be reopened for them: open it themselves, where what waits is handed to it. */
export const openItYourself = (agent: string | null): string =>
  `Open its conversation in ${agent ?? 'your agent app'} yourself, and what you did reaches it there`

/** How long a click has gone untaken before the owner is offered the reopening of its conversation. */
const WAKE_OFFER_MS = 3_000
/** How long It has not been reachable before the page says so: longer than a connection takes to come back by itself. */
const DOWN_MS = 5_000
/** And how many tries to reach it again come to as long, each a little later than the one before. */
const DOWN_TRIES = 3
/** What the person is asked before what was set aside on a page is tried again, which may reopen its conversation with nobody there. */
export const retryAsked = (agent: string, machine: string, workspace = false): { title: string; said: string } => ({
  title: `Try again to hand this to ${agent}?`,
  said: `${theirs(machine)} tries it as it would anything just done here, which reopens its conversation, with nobody watching${workspace ? '' : ', where Auto-wake is on'}.`,
})
/** What the person is asked before closed conversations of an agent app may be reopened on a machine, where they switch it on from a page. */
export const wakeAsked = (agent: string, machine: string): { title: string; said: string } => ({
  title: `Turn on Auto-wake for ${agent} on ${theirs(machine)}?`,
  said: `It then runs ${agent} there, with nobody watching, when you use a page whose conversation is closed. You can turn it off under Machines.`,
})
