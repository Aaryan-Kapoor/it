// The home: everything the person has going, and the box that starts more. A rail of their
// workspaces on the left; in the middle a sentence of what is going on, the start box, what needs
// them, what is at work, the things It can be, and pages from their agents' own windows; on the
// right their screens and machines. A screen across the room is shown the same as large things
// to read from a sofa, with nothing to start. Every picture is the page itself, drawn small.
import { startModes, TAKES } from '@it/protocol'
import { useMutation, useQuery } from 'convex/react'
import {
  createContext,
  type DragEvent,
  type KeyboardEvent,
  type RefObject,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { AppMark, appChoiceName, appName } from './appmark'
import { Mark } from './brand'
import { Copyable } from './dialog'
import { drawTiles, type Tiles } from './film/tiles'
import { Glyph, StopSquare } from './glyphs'
import {
  anyConnected,
  appStanding,
  atWork,
  awake,
  byDay,
  byFolder,
  type DisplayRow,
  deviceOf,
  type Grouping,
  groupingFor,
  headline,
  type MachineRow,
  machineOnline,
  type PageRow,
  railLine,
  railMatches,
  runningSince,
  type ScreenRow,
  type Seen,
  screenOf,
  seeAll,
  shortAge,
  sortOut,
  startRefusal,
  type WorkspaceRow,
  waitingSince,
  whenAgo,
} from './home-data'
import { api, displayKey, type Id, navigate, refusal, serverNow, useBackendTakes, useNow, useStored } from './lib'
import { say } from './notifications'
import { thisSession } from './outbox'
import { Preview } from './preview'
import { Rest } from './rest'
import { planFor, previewChoice, type Slots, slots } from './slots'
import { StartBox, type StartBoxApi } from './startbox'
import { TourAsk, useTour } from './welcome'
import { backSaid, NOTHING_TO_STOP, pinnedSaid, QUESTION_CLOSED, sayArchived, useRemedies } from './workspace-data'
import { clockOf, failureOf, stepTime } from './workspace-words'
import './home.css'

/** Where it is said what It counts of its use, and how to turn that off. */
const PRIVACY = 'https://itcan.do/privacy'

/** The things It can be, in the film's own names, each with the sentence pressing it writes into the box. */
const THINGS: { key: string; noun: string; say: string }[] = [
  { key: 'whiteboard', noun: 'a whiteboard', say: 'Open a whiteboard so I can sketch what I mean' },
  { key: 'chess', noun: 'a chessboard', say: 'Be a chessboard, and play a game against me' },
  { key: 'dash', noun: 'a dashboard', say: 'Make me a dashboard for this project that I can leave open' },
  { key: 'plan', noun: 'a floor plan', say: 'Draw the flat as a floor plan, and let me move the furniture' },
  { key: 'checklist', noun: 'a checklist', say: 'Make me a packing checklist for Friday, and keep it up to date' },
  { key: 'cal', noun: 'a calendar', say: 'Find an evening this week when all four of us are free' },
  { key: 'mood', noun: 'a mood board', say: 'Make a mood board for the bedroom, and bring more like the ones I pick' },
  { key: 'map', noun: 'a map', say: 'Find somewhere for dinner near me, and show me the way' },
  { key: 'quiz', noun: 'a quiz', say: 'Quiz me on Spanish verbs, and keep score' },
  { key: 'seats', noun: 'a seating chart', say: 'Lay out the seating for the wedding, and let me move people' },
  { key: 'drums', noun: 'a drum machine', say: 'Be a drum machine, and play along with what I tap' },
  { key: 'button', noun: 'a big red button', say: 'Give me one big button that ships the homepage' },
]

// ---------- pictures ----------

/** The pages the home can show pictures of, by their id in the address. */
const PagesOf = createContext<Map<string, PageRow>>(new Map())

let railPool: Slots | undefined
/** The rail's small pictures take turns among themselves, a few at once, so that the stage's large ones are never kept waiting by them. */
const railSlots = (): Slots => {
  railPool ??= slots((onScreen) => {
    const p = planFor(previewChoice(), true, onScreen)
    return { most: Math.min(8, p.most), loading: Math.min(4, p.loading), keptAway: 2 }
  })
  return railPool
}

/** The live picture of a page, by its id in the address, with its resting look until it is shown. */
function Pic({ slug, title, rail = false, className = '' }: { slug: string; title: string; rail?: boolean; className?: string }) {
  const page = useContext(PagesOf).get(slug)
  return (
    <span className={`h-pic ${className}`}>
      {page ? (
        <Preview
          key={`${page.id}:${page.version}`}
          artifactId={page.id as Id<'artifacts'>}
          title={page.title}
          cover={<Rest title={page.title || title} seed={page.id} />}
          pool={rail ? railSlots : undefined}
        />
      ) : (
        <Rest title={title} seed={slug} />
      )}
    </span>
  )
}

/**
 * The picture of a workspace that has no page yet: the conversation so far, drawn small. What It
 * knows of its start, ticked off, and then the agent's own line, a question for the person, or
 * how the start failed.
 */
function Forming({ s, now }: { s: Seen; now: number }) {
  const { w } = s
  const app = appName(w.harness)
  const machine = w.machine.name ?? 'its machine'
  const f = w.facts
  const m = w.milestones
  const asked = m ? m.claimed !== null : f?.start !== 'pending'
  const began = m ? m.began !== null : Boolean(f?.run || f?.bound || f?.ended)
  // How long after the person asked each step came
  const after = (at: number | null | undefined) => (m && at ? <span className="h-step-at">{stepTime(at - m.asked)}</span> : null)
  return (
    <span className="h-forming" aria-hidden="true">
      <span className="h-forming-you">{w.title}</span>
      {asked ? (
        <span className="h-step">
          <Glyph name="check" size={10} /> Asked {machine} {after(m?.claimed)}
        </span>
      ) : (
        <span className="h-step h-step--now">Waiting for {machine}</span>
      )}
      {began && (
        <span className="h-step">
          <Glyph name="check" size={10} /> {app} started in {w.folder} {after(m?.began)}
        </span>
      )}
      {s.waiting === 'failed' ? (
        <span className="h-step h-step--bad">
          <Glyph name="x" size={10} /> {failureOf(asAgain(w), s.failure).step}
        </span>
      ) : s.waiting ? (
        <span className="h-step h-step--wait">Waiting for you</span>
      ) : asked && atWork(s.status) ? (
        <span className="h-step h-step--now">{w.doing?.text ?? (began ? `${app} is reading what you asked` : `Starting ${app}`)}</span>
      ) : null}
      {s.status === 'starting' && !began && <span className="h-step-clock">{clockOf(now - w.createdAt)}</span>}
    </span>
  )
}

/** A workspace's picture at any size: its page where it has one, or its conversation so far. */
function WorkspacePic({ s, now, rail = false, className = '' }: { s: Seen; now: number; rail?: boolean; className?: string }) {
  if (s.w.face) return <Pic slug={s.w.face.slug} title={s.w.face.title} rail={rail} className={className} />
  if (rail) {
    const bad = s.waiting === 'failed'
    return (
      <span className={`h-pic h-nopic${bad ? ' h-nopic--bad' : ''} ${className}`} aria-hidden="true">
        <span className="h-nopic-lines">
          <i style={{ width: '70%', marginLeft: '30%' }} />
          <i style={{ width: '80%' }} />
          <i className={bad ? 'is-bad' : s.waiting ? 'is-wait' : atWork(s.status) ? 'is-live' : ''} />
        </span>
      </span>
    )
  }
  return (
    <span className={`h-pic ${className}`}>
      <Forming s={s} now={now} />
    </span>
  )
}

/** A clock that runs, counted from `since` by the backend's time. */
function Clock({ since }: { since: number }) {
  const [now, setNow] = useState(serverNow)
  useEffect(() => {
    const t = setInterval(() => setNow(serverNow()), 1000)
    return () => clearInterval(t)
  }, [])
  return <span className="h-clock">{clockOf(now - since)}</span>
}

const open = (key: string) => navigate(`/w/${key}`)

/** A workspace as the backend lists it, with what its failure words and starting it again go by, as the workspace's own view has them. */
const asAgain = (w: WorkspaceRow) => ({ ...w, folderPath: w.folderPath ?? w.folder, mode: w.mode ?? null, milestones: w.milestones ?? null })

// ---------- the whole ----------

/** The home, in the owner's browser and on a screen. */
export function Home({ owner, pages, displayId }: { owner: boolean; pages: PageRow[] | undefined; displayId: string | undefined }) {
  const list = useQuery(api.workspaces.list, {}) as WorkspaceRow[] | undefined
  const machines = useQuery(api.machines.list, owner ? {} : 'skip') as MachineRow[] | undefined
  // Each screen as the device it is and with what it shows, where the backend says so, and the plainer list where it does not
  const screensKnown = useBackendTakes(TAKES.screens)
  const screens = useQuery(api.displays.screens, owner && screensKnown ? { key: displayKey() } : 'skip') as ScreenRow[] | undefined
  const listed = useQuery(api.displays.list, owner && !screensKnown ? {} : 'skip') as DisplayRow[] | undefined
  const displays = screensKnown ? screens?.map(screenOf) : listed
  const now = useNow(5_000)
  const byslug = useMemo(() => new Map((pages ?? []).map((p) => [p.slug, p])), [pages])
  if (list === undefined || (owner && machines === undefined)) return <main className="h-home h-home--loading" role="status" />
  return (
    <PagesOf.Provider value={byslug}>
      {owner ? (
        <OwnerHome list={list} machines={machines ?? []} displays={displays} screens={screens} pages={pages ?? []} now={now} displayId={displayId} />
      ) : (
        <ScreenHome list={list} now={now} />
      )}
    </PagesOf.Provider>
  )
}

function OwnerHome({
  list,
  machines,
  displays,
  screens,
  pages,
  now,
  displayId,
}: {
  list: WorkspaceRow[]
  machines: MachineRow[]
  displays: DisplayRow[] | undefined
  screens: ScreenRow[] | undefined
  pages: PageRow[]
  now: number
  displayId: string | undefined
}) {
  const box = useRef<StartBoxApi>(null)
  const seen = useMemo(() => seeAll(list, now), [list, now])
  const { needs, working, rest } = useMemo(() => sortOut(seen), [seen])
  const firstVisit = !anyConnected(machines)
  const nothing = list.length === 0
  const own = pages.filter((p) => !p.workspace && !p.tour)

  // N starts a new workspace from anywhere on the home but a field
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'n' || e.metaKey || e.ctrlKey || e.altKey) return
      const at = e.target as HTMLElement | null
      if (at?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return
      e.preventDefault()
      box.current?.focus()
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])

  const side = <SideBody machines={machines} displays={displays} now={now} displayId={displayId} firstVisit={firstVisit} />
  return (
    <div className={`h-home${nothing ? ' h-home--bare' : ''}`}>
      {!nothing && <Rail seen={seen} now={now} onNew={() => box.current?.focus()} />}
      <main className="h-stage">
        <div className="h-stage-in">
          <div className="h-lead">
            <Headline atWork={working.length} needs={needs.length} firstVisit={firstVisit} now={now} />
            <StartBox machines={machines} now={now} firstVisit={firstVisit} screens={screens} api={box} />
          </div>
          {firstVisit && <Connect machines={machines} now={now} />}
          {nothing && !firstVisit && own.length === 0 && <TourStrip />}
          {nothing && <Things big box={box} />}
          {needs.length > 0 && <NeedsYou needs={needs} now={now} machines={machines} />}
          {working.length > 0 && <AtWork working={working} now={now} />}
          {!nothing && <Things box={box} />}
          {!nothing && <RailInline seen={rest} now={now} />}
          <div className="h-side-inline">{side}</div>
          {own.length > 0 && <OwnWindows pages={own} now={now} />}
          {firstVisit && <TourStrip />}
          {(nothing || firstVisit) && (
            <p className="h-counts">
              It collects usage data to help improve it, under a random id and never what is on a page. To read how it is used and how to opt out, see the{' '}
              <a href={PRIVACY} target="_blank" rel="noreferrer noopener">
                privacy policy
              </a>
              .
            </p>
          )}
        </div>
      </main>
      <aside className="h-side" aria-label="Screens and machines">
        <div className="h-side-in">{side}</div>
      </aside>
    </div>
  )
}

function Headline({ atWork: working, needs, firstVisit, now }: { atWork: number; needs: number; firstVisit: boolean; now: number }) {
  const h = headline(working, needs, firstVisit)
  const when = new Date(now)
  return (
    <div className="h-headline">
      <h1>
        {h.lead}
        {h.tail && (
          <>
            {' '}
            <span className={h.tone === 'wait' ? 'h-wait' : 'h-muted'}>{h.tail}</span>
          </>
        )}
      </h1>
      {!firstVisit && (
        <span className="h-when">
          {when.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })},{' '}
          {when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
        </span>
      )}
    </div>
  )
}

// ---------- the rail ----------

type Chip = 'all' | 'needs' | 'work'

function Rail({ seen, now, onNew }: { seen: Seen[]; now: number; onNew: () => void }) {
  const archived = useArchivedCount()
  const [showArchived, setShowArchived] = useState(false)
  const [typed, setTyped] = useState('')
  const [chip, setChip] = useState<Chip>('all')
  const [chosen, setChosen] = useStored('it.home.grouping')
  const grouping = groupingFor(seen.length, chosen || null)
  const shown = seen.filter(
    (s) => railMatches(s.w, typed) && (chip === 'all' || (chip === 'needs' ? s.waiting !== null : s.waiting === null && atWork(s.status))),
  )
  const needs = seen.filter((s) => s.waiting !== null).length
  const working = seen.filter((s) => s.waiting === null && atWork(s.status)).length
  if (showArchived && archived)
    return (
      <aside className="h-rail" aria-label="Archived workspaces">
        <div className="h-rail-head">
          <div className="h-rail-title">
            <button
              type="button"
              className="h-ib h-back"
              title="Back to your workspaces"
              aria-label="Back to your workspaces"
              onClick={() => setShowArchived(false)}
            >
              <Glyph name="right" />
            </button>
            <h2>Archived</h2>
            <span className="h-n">{archived}</span>
          </div>
          <p className="h-arch-note">The most lately archived first. Bring one back, and it is among your workspaces again.</p>
        </div>
        <ArchivedList now={now} />
      </aside>
    )
  return (
    <aside className="h-rail" aria-label="Workspaces">
      <div className="h-rail-head">
        <div className="h-rail-title">
          <h2>Workspaces</h2>
          <span className="h-n">{seen.length}</span>
          <span className="h-grow" />
          <button type="button" className="h-ib" title="New workspace (N)" aria-label="New workspace" onClick={onNew}>
            <Glyph name="plus" />
          </button>
        </div>
        <label className="h-rail-filter">
          <Glyph name="search" size={13} />
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder="Filter by name, folder or app"
            aria-label="Filter workspaces"
            spellCheck={false}
          />
        </label>
        {/* biome-ignore lint/a11y/useSemanticElements: a row of toggles, which a fieldset would draw a box around */}
        <div className="h-rail-chips" role="group" aria-label="Show">
          <button type="button" aria-pressed={chip === 'all'} onClick={() => setChip('all')}>
            All <b>{seen.length}</b>
          </button>
          <button type="button" aria-pressed={chip === 'needs'} onClick={() => setChip('needs')}>
            <span className="h-dot" data-s="needs" />
            Needs you <b>{needs}</b>
          </button>
          <button type="button" aria-pressed={chip === 'work'} onClick={() => setChip('work')}>
            <span className="h-dot" data-s="working" />
            At work <b>{working}</b>
          </button>
        </div>
      </div>
      <RailList shown={shown} grouping={grouping} now={now} />
      <div className="h-rail-foot">
        {archived ? (
          <button type="button" className="h-rail-arch" onClick={() => setShowArchived(true)}>
            <Glyph name="archive" size={13} />
            Archived <span className="h-n">{archived}</span>
          </button>
        ) : null}
        <span className="h-grow" />
        <label className="h-rail-group">
          <span className="sr-only">Group by</span>
          <select value={grouping} onChange={(e) => setChosen(e.target.value as Grouping)}>
            <option value="day">By day</option>
            <option value="folder">By folder</option>
          </select>
          <Glyph name="chev" size={10} />
        </label>
      </div>
    </aside>
  )
}

/** The rows of the rail, grouped, with the keys that move among them and act on the one that has the keyboard. */
function RailList({ shown, grouping, now }: { shown: Seen[]; grouping: Grouping; now: number }) {
  const list = useRef<HTMLDivElement>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  const [whole, setWhole] = useState<Record<string, boolean>>({})
  const archive = useArchive()
  const pin = useMutation(api.workspaces.pin)
  const unpin = useMutation(api.workspaces.unpin)
  const pins = useBackendTakes(TAKES.asks)
  const keys = (e: KeyboardEvent) => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('.h-wrow') ?? [])]
    const at = rows.indexOf(document.activeElement as HTMLElement)
    if (at < 0 || renaming) return
    const key = rows[at]?.dataset.key
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      rows[(at + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length]?.focus()
    } else if ((e.key === 'e' || e.key === 'E') && key && !e.metaKey && !e.ctrlKey) {
      e.preventDefault()
      const title = shown.find((s) => s.w.key === key)?.w.title ?? ''
      ;(rows[at + 1] ?? rows[at - 1])?.focus()
      archive(key, title)
    } else if ((e.key === 'p' || e.key === 'P') && key && pins && !e.metaKey && !e.ctrlKey) {
      e.preventDefault()
      const pinned = shown.find((s) => s.w.key === key)?.w.pinned === true
      ;(pinned ? unpin({ key }) : pin({ key })).then(
        () => say(pinnedSaid(!pinned)),
        (err) => say(refusal(err).message, 'error'),
      )
    } else if ((e.key === 'r' || e.key === 'R') && key && !e.metaKey && !e.ctrlKey) {
      e.preventDefault()
      setRenaming(key)
    }
  }
  const row = (s: Seen) => <RailRow key={s.w.key} s={s} now={now} renaming={renaming === s.w.key} onRenamed={() => setRenaming(null)} />
  if (!shown.length)
    return (
      <div className="h-rail-list">
        <p className="h-rail-empty">No workspace matches.</p>
      </div>
    )
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys of the rows it holds, which are links
    <div className="h-rail-list" ref={list} onKeyDown={keys}>
      {grouping === 'day'
        ? byDay(shown, now).map((g) => (
            <section key={g.name} aria-label={g.name}>
              <div className="h-rail-group-head">
                <span className="h-eyebrow">{g.name}</span>
                <i />
              </div>
              {g.rows.map(row)}
            </section>
          ))
        : byFolder(shown).map((g, i) => {
            const isOpen = opened[g.id] ?? i < 2
            const rows = whole[g.id] ? g.rows : g.rows.slice(0, 6)
            return (
              <section key={g.id} aria-label={g.folder}>
                <button type="button" className="h-fgroup" aria-expanded={isOpen} onClick={() => setOpened({ ...opened, [g.id]: !isOpen })}>
                  <Glyph name="chev" size={10} />
                  <Glyph name="folder" size={13} />
                  <b>{g.folder}</b>
                  <span className="h-n">{g.rows.length}</span>
                  {g.live > 0 && (
                    <span className="h-fgroup-live">
                      <span className="h-dot" data-s="working" />
                      {g.live}
                    </span>
                  )}
                  <span className="h-fgroup-machine">{g.machine}</span>
                </button>
                {isOpen && rows.map(row)}
                {isOpen && g.rows.length > rows.length && (
                  <button type="button" className="h-more-rows" onClick={() => setWhole({ ...whole, [g.id]: true })}>
                    {g.rows.length - rows.length} more in {g.folder}
                  </button>
                )}
              </section>
            )
          })}
    </div>
  )
}

function RailRow({ s, now, renaming, onRenamed, wide = false }: { s: Seen; now: number; renaming?: boolean; onRenamed?: () => void; wide?: boolean }) {
  const line = railLine(s)
  const running = atWork(s.status) && s.waiting === null
  const drag = useDraggable(s.w)
  return (
    <a
      className={`h-wrow${wide ? ' h-wrow--wide' : ''}`}
      {...drag}
      data-s={line.state}
      data-key={s.w.key}
      href={`/w/${s.w.key}`}
      onClick={(e) => {
        e.preventDefault()
        if (!renaming) open(s.w.key)
      }}
    >
      <WorkspacePic s={s} now={now} rail className="h-wrow-pic" />
      <span className="h-wrow-text">
        {renaming ? (
          <Rename w={s.w} onDone={onRenamed ?? (() => {})} />
        ) : (
          <span className="h-wrow-title" title={s.w.title}>
            {s.w.pinned && (
              <span className="h-wrow-pin" role="img" aria-label="Pinned">
                <Glyph name="pin" size={11} />
              </span>
            )}
            <span className="h-wrow-name">{s.w.title}</span>
          </span>
        )}
        <span className="h-wrow-sub">
          <span className="h-dot" data-s={line.state} />
          <span key={line.text} className="h-line-in">
            {line.text}
          </span>
        </span>
      </span>
      <span className="h-wrow-age">{running ? <Clock since={runningSince(s.w)} /> : shortAge(s.w.updatedAt, now)}</span>
    </a>
  )
}

/** A workspace's name changed in its row: Enter keeps it, Escape leaves it as it was. */
function Rename({ w, onDone }: { w: WorkspaceRow; onDone: () => void }) {
  const rename = useMutation(api.workspaces.rename)
  const [name, setName] = useState(w.title)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [])
  const done = () => {
    const clean = name.trim()
    if (clean && clean !== w.title) rename({ key: w.key, title: clean }).catch((err) => say(refusal(err).message, 'error'))
    onDone()
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`.h-wrow[data-key="${w.key}"]`)?.focus())
  }
  return (
    <input
      ref={field}
      className="h-rename"
      aria-label="Name of the workspace"
      value={name}
      maxLength={200}
      onChange={(e) => setName(e.target.value)}
      onClick={(e) => e.preventDefault()}
      onBlur={done}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          done()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          setName(w.title)
          onDone()
        }
      }}
    />
  )
}

/** Archiving a workspace, with a moment in which it can be brought back. */
function useArchive() {
  const archive = useMutation(api.workspaces.archive)
  const unarchive = useMutation(api.workspaces.unarchive)
  return (key: string, title: string) => {
    archive({ key }).then(
      () => sayArchived(title, () => unarchive({ key })),
      (err) => say(refusal(err).message, 'error'),
    )
  }
}

/** How many workspaces are archived, where the backend counts them, or nothing. */
function useArchivedCount(): number | null {
  const takes = useBackendTakes(TAKES.archived)
  const got = useQuery(api.workspaces.archived, takes ? { numItems: 0 } : 'skip') as { count: number } | undefined
  return got && got.count > 0 ? got.count : null
}

/** How many archived workspaces each page of them brings. */
const ARCHIVED_PAGE = 20

/** The archived workspaces, a page at a time, the most lately archived first, each of which can be brought back. */
function ArchivedList({ now }: { now: number }) {
  const [pages, setPages] = useState<(string | null)[]>([null])
  return (
    <div className="h-rail-list h-arch-list">
      {pages.map((cursor, i) => (
        <ArchivedPage
          key={cursor ?? 'first'}
          cursor={cursor}
          last={i === pages.length - 1}
          now={now}
          onMore={(next) => setPages((was) => (was.includes(next) ? was : [...was, next]))}
        />
      ))}
    </div>
  )
}

function ArchivedPage({ cursor, last, now, onMore }: { cursor: string | null; last: boolean; now: number; onMore: (next: string) => void }) {
  const page = useQuery(api.workspaces.archived, { cursor, numItems: ARCHIVED_PAGE }) as
    | { count: number; workspaces: WorkspaceRow[]; next: string | null }
    | undefined
  const unarchive = useMutation(api.workspaces.unarchive)
  const [back, setBack] = useState<Set<string>>(new Set())
  if (!page) return last ? <p className="h-rail-empty">Looking…</p> : null
  if (!page.workspaces.length && cursor === null) return <p className="h-rail-empty">Nothing is archived.</p>
  return (
    <>
      {page.workspaces.map((w) => {
        const s = seeAll([w], now)[0]!
        return (
          <div key={w.key} className="h-wrow h-wrow--arch" data-key={w.key}>
            <WorkspacePic s={s} now={now} rail className="h-wrow-pic" />
            <a
              className="h-wrow-text"
              href={`/w/${w.key}`}
              onClick={(e) => {
                e.preventDefault()
                open(w.key)
              }}
            >
              <span className="h-wrow-title" title={w.title}>
                <span className="h-wrow-name">{w.title}</span>
              </span>
              <span className="h-wrow-sub h-arch-sub">
                {[w.archivedAt ? whenAgo(w.archivedAt, now) : null, appChoiceName(w.harness, w.via)].filter(Boolean).join(' · ')}
              </span>
            </a>
            <button
              type="button"
              className="h-arch-back"
              disabled={back.has(w.key)}
              onClick={() => {
                setBack((b) => new Set(b).add(w.key))
                unarchive({ key: w.key }).then(
                  () => say(backSaid(w.title)),
                  (err) => {
                    setBack((b) => {
                      const n = new Set(b)
                      n.delete(w.key)
                      return n
                    })
                    say(refusal(err).message, 'error')
                  },
                )
              }}
            >
              Bring back
            </button>
          </div>
        )
      })}
      {last && page.next && (
        <button type="button" className="h-more-rows h-arch-more" onClick={() => onMore(page.next!)}>
          Show {Math.min(ARCHIVED_PAGE, Math.max(0, page.count - ARCHIVED_PAGE))} more
        </button>
      )}
    </>
  )
}

/** The rail's rows in the stage, where the window is too narrow for the rail. */
function RailInline({ seen, now }: { seen: Seen[]; now: number }) {
  const archived = useArchivedCount()
  const [showArchived, setShowArchived] = useState(false)
  if (!seen.length && !archived) return null
  const rows = [...seen].sort((a, b) => b.w.updatedAt - a.w.updatedAt).slice(0, 8)
  return (
    <section className="h-sec h-rail-inline" aria-label="Workspaces">
      <div className="h-sec-head">
        <h2>
          {showArchived ? 'Archived' : 'Workspaces'} <span className="h-n">{showArchived ? archived : seen.length}</span>
        </h2>
        <span className="h-grow" />
        {archived ? (
          <button type="button" className="h-more" onClick={() => setShowArchived(!showArchived)}>
            {showArchived ? 'Back to your workspaces' : `Archived ${archived}`}
          </button>
        ) : null}
      </div>
      {showArchived ? (
        <ArchivedList now={now} />
      ) : (
        <div>
          {rows.map((s) => (
            <RailRow key={s.w.key} s={s} now={now} wide />
          ))}
        </div>
      )}
    </section>
  )
}

// ---------- what needs the person ----------

function NeedsYou({ needs, now, machines }: { needs: Seen[]; now: number; machines: MachineRow[] }) {
  return (
    <section className="h-sec" aria-label="Needs you">
      <div className="h-sec-head">
        <h2>
          <span className="h-dot" data-s="needs" />
          Needs you <span className="h-n">{needs.length}</span>
        </h2>
        <span className="h-grow" />
        <span className="h-more">Longest waiting first</span>
      </div>
      <div className="h-needs">
        {needs.map((s) =>
          s.waiting === 'failed' ? <FailedCard key={s.w.key} s={s} now={now} machines={machines} /> : <AskCard key={s.w.key} s={s} now={now} />,
        )}
      </div>
    </section>
  )
}

/**
 * A workspace that waits on the person. One answer has one place: where its page carries the
 * choice, the card says so in the agent's words and opens the page. Only a question with no
 * place on a page is answered here, with the answers the agent gave.
 */
function AskCard({ s, now }: { s: Seen; now: number }) {
  const { w } = s
  const app = appName(w.harness)
  const answer = useMutation(api.workspaces.answer)
  const stop = useMutation(api.workspaces.stop)
  const drag = useDraggable(w)
  const [sent, setSent] = useState<string | null>(null)
  const ask = s.waiting === 'ask' ? w.ask! : null
  const since = waitingSince(w, s.waiting!)
  const words = ask
    ? ask.question
    : (w.said?.text ?? (s.waiting === 'page' ? `Its page is waiting for you.` : `${app} has finished, and is waiting for what you say next.`))
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the card's title is its link, which the keyboard reaches
    // biome-ignore lint/a11y/noStaticElementInteractions: a press anywhere on the card opens it, as its link does
    <div className="h-ask" {...drag} onClick={(e) => !(e.target as HTMLElement).closest('button, a') && open(w.key)}>
      <WorkspacePic s={s} now={now} />
      <div className="h-ask-body">
        <div className="h-ask-who">
          <AppMark harness={w.harness} size={13} />
          <span>{s.waiting === 'ask' ? `${app} asks` : s.waiting === 'page' ? `${app} is waiting on its page` : `${app} is waiting for you`}</span>
          <span className="h-waited">
            <span className="h-dot" data-s="needs" />
            waited {shortAge(since, now) === 'now' ? 'a moment' : shortAge(since, now)}
          </span>
        </div>
        <a
          className="h-ask-title"
          href={`/w/${w.key}`}
          onClick={(e) => {
            e.preventDefault()
            open(w.key)
          }}
        >
          {[w.title, w.machine.name, w.folder].filter(Boolean).join(' · ')}
        </a>
        <p className="h-ask-q">{words}</p>
        {ask?.detail && <p className="h-ask-why">{ask.detail}</p>}
        {ask?.code && <code className="h-ask-code">{ask.code}</code>}
        <div className="h-ask-a">
          {ask ? (
            sent ? (
              <span className="h-ask-sent" role="status">
                Sent “{sent}” to {app}.
              </span>
            ) : (
              ask.options.map((o) => (
                <button
                  type="button"
                  key={o.value}
                  className={`${o.label.length < 3 ? 'is-solo' : ''}${o.primary ? ' is-primary' : ''}`}
                  onClick={() => {
                    setSent(o.label)
                    // One answer to one question, as the workspace's own card sends it: the same id however often it is pressed
                    answer({
                      key: w.key,
                      ask: ask.id,
                      choice: o.value,
                      displayKey: displayKey(),
                      clientActionId: `answer-${ask.id}`,
                      expectedSession: thisSession(),
                    }).catch((err) => {
                      setSent(null)
                      say((refusal(err) as { closed?: unknown }).closed ? QUESTION_CLOSED : refusal(err).message, 'error')
                    })
                  }}
                >
                  {o.label}
                </button>
              ))
            )
          ) : (
            <button type="button" className="h-go-page" onClick={() => open(w.key)}>
              {s.waiting === 'page' ? 'Open the page' : 'Open the workspace'} <Glyph name="right" size={10} />
            </button>
          )}
          {/* Its agent may work on while the question is open: stopped from here, as from a tile at work */}
          {s.waiting === 'ask' && atWork(s.status) && (
            <button
              type="button"
              className="h-ask-stop"
              disabled={s.stopping}
              onClick={() =>
                stop({ key: w.key }).then(
                  (r) => !r.stopping && say(NOTHING_TO_STOP),
                  (err) => say(refusal(err).message, 'error'),
                )
              }
            >
              <StopSquare /> {s.stopping ? 'Stopping…' : 'Stop'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * A start that failed: what happened and what to do, in the same words as the workspace's own
 * card, Try again, and one other way to start it, which opens the start box filled in.
 */
function FailedCard({ s, now, machines }: { s: Seen; now: number; machines: MachineRow[] }) {
  const { w } = s
  const app = appName(w.harness)
  const machineName = w.machine.name ?? 'its machine'
  const again = asAgain(w)
  const words = failureOf(again, s.failure)
  const remedies = useRemedies(again, s.failure, words, machines, now, true)
  const since = waitingSince(w, 'failed')
  const ago = shortAge(since, now)
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the card's title is its link, which the keyboard reaches
    // biome-ignore lint/a11y/noStaticElementInteractions: a press anywhere on the card opens it, as its link does
    <div className="h-ask h-ask--failed" onClick={(e) => !(e.target as HTMLElement).closest('button, a') && open(w.key)}>
      <WorkspacePic s={s} now={now} />
      <div className="h-ask-body">
        <div className="h-ask-who">
          <AppMark harness={w.harness} size={13} />
          <span>{app} could not start</span>
          <span className="h-waited">
            <span className="h-dot" data-s="failed" />
            {ago === 'now' ? 'just now' : /\d/.test(ago) ? `${ago} ago` : ago}
          </span>
        </div>
        <a
          className="h-ask-title"
          href={`/w/${w.key}`}
          onClick={(e) => {
            e.preventDefault()
            open(w.key)
          }}
        >
          {[w.title, machineName, w.folder].filter(Boolean).join(' · ')}
        </a>
        <p className="h-ask-q">{words.happened}</p>
        <p className="h-ask-why">
          {words.todo}
          {remedies.filesNote && remedies.list.some((x) => x.r === 'retry') && ` ${remedies.filesNote}`}
        </p>
        <div className="h-ask-a">
          {remedies.list.slice(0, 2).map((x) => (
            <button
              type="button"
              key={x.r}
              disabled={remedies.busy}
              onClick={() =>
                void remedies
                  .run(x.r)
                  .catch((err) => say(startRefusal(refusal(err) as ReturnType<typeof refusal> & Record<string, unknown>, app, machineName), 'error'))
              }
            >
              {x.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

// ---------- what is at work ----------

function AtWork({ working, now }: { working: Seen[]; now: number }) {
  const canShow = useBackendTakes(TAKES.showOn)
  return (
    <section className="h-sec" aria-label="At work">
      <div className="h-sec-head">
        <h2>
          <span className="h-dot" data-s="working" />
          At work <span className="h-n">{working.length}</span>
        </h2>
        <span className="h-grow" />
        {canShow && <span className="h-more">Drag one onto a screen to show it there</span>}
      </div>
      <div className="h-work">
        {working.map((s) => (
          <Job key={s.w.key} s={s} now={now} />
        ))}
      </div>
    </section>
  )
}

/** A running workspace: its picture with the run's clock and Stop, its name, and its agent's last two lines, the newer rising in under the older. */
export function Job({ s, now, big = false }: { s: Seen; now: number; big?: boolean }) {
  const { w } = s
  const stop = useMutation(api.workspaces.stop)
  const drag = useDraggable(w)
  const dragging = useDragging()
  const current = railLine(s).text
  const mode = w.mode ? startModes(w.harness).find((c) => c.id === w.mode)?.label : undefined
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the title is its link, which the keyboard reaches
    // biome-ignore lint/a11y/noStaticElementInteractions: a press anywhere on the tile opens it, as its link does
    <div
      className={`h-job${big ? ' h-job--big' : ''}${dragging?.key === w.key ? ' is-dragged' : ''}`}
      {...(big ? {} : drag)}
      onClick={(e) => !(e.target as HTMLElement).closest('button, a') && open(w.key)}
    >
      <span className="h-job-pic">
        <WorkspacePic s={s} now={now} />
        <span className="h-run">
          <span className="h-dot" data-s="working" />
          <Clock since={runningSince(w)} />
        </span>
        {!big && (
          <button
            type="button"
            className="h-stop"
            disabled={s.stopping}
            onClick={() =>
              stop({ key: w.key }).then(
                (r) => !r.stopping && say(NOTHING_TO_STOP),
                (err) => say(refusal(err).message, 'error'),
              )
            }
          >
            <StopSquare /> {s.stopping ? 'Stopping…' : 'Stop'}
          </button>
        )}
        <span className="h-prog" />
      </span>
      <a
        className="h-job-title"
        href={`/w/${w.key}`}
        onClick={(e) => {
          e.preventDefault()
          open(w.key)
        }}
      >
        <AppMark harness={w.harness} via={w.via} size={big ? 20 : 14} />
        <span>{w.title}</span>
      </a>
      <Trail
        id={w.key}
        text={current}
        before={(w.doings && w.doings.length > 1 ? w.doings.at(-2)?.text : undefined) ?? `Started on ${w.machine.name ?? 'its machine'} in ${w.folder}`}
      />
      {!big && (
        <span className="h-job-foot">
          {[w.machine.name, w.folder, s.status === 'working' ? mode : s.status === 'waiting' ? 'waiting for its machine' : 'starting']
            .filter(Boolean)
            .join(' · ')}
        </span>
      )}
    </div>
  )
}

/** What each running agent said last, kept in this tab, so that its trail shows the line before as a new one comes in. */
const lastLines = new Map<string, string[]>()
/** Two lines: the one before, faint, and the current one, which rises in from below when a new one comes. */
function Trail({ id, text, before }: { id: string; text: string; before: string }) {
  const kept = lastLines.get(id) ?? []
  if (kept.at(-1) !== text) lastLines.set(id, [...kept, text].slice(-2))
  const lines = lastLines.get(id)!
  // The line before as this tab saw it come, or else as the backend kept it
  const was = lines.length > 1 ? lines[0]! : before
  return (
    <span className="h-trail">
      <span key={`was-${was}`} className="h-trail-was">
        {was}
      </span>
      <span key={`now-${text}`} className="h-trail-now">
        {text}
      </span>
    </span>
  )
}

// ---------- the things It can be ----------

function Things({ big = false, box }: { big?: boolean; box: RefObject<StartBoxApi | null> }) {
  const holder = useRef<HTMLDivElement>(null)
  const tiles = useRef<Tiles | null>(null)
  const [playing, setPlaying] = useState<string | null>(null)
  useEffect(() => {
    const el = holder.current
    if (!el || typeof ResizeObserver === 'undefined' || typeof IntersectionObserver === 'undefined') return
    let over = false
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    drawTiles([...el.querySelectorAll<HTMLElement>('[data-film]')], { still, playing: setPlaying }).then(
      (t) => {
        if (over) t.stop()
        else tiles.current = t
      },
      // Where the film cannot be drawn, each tile keeps its colour and its name
      () => {},
    )
    return () => {
      over = true
      tiles.current?.stop()
      tiles.current = null
    }
  }, [])
  const shown = big ? THINGS : THINGS.slice(0, 9)
  return (
    <section className={`h-begin${big ? ' h-begin--big' : ''}`} aria-label="Things It can be">
      <div className="h-begin-head">Things It can be. Each one writes its sentence into the box.</div>
      <div className={`h-gal${big ? ' h-gal--big' : ''}`} ref={holder}>
        {shown.map((t) => (
          <button
            type="button"
            key={t.key}
            className={`h-thing${playing === t.key ? ' is-playing' : ''}`}
            onPointerEnter={() => tiles.current?.play(t.key)}
            onPointerLeave={() => tiles.current?.release()}
            onClick={() => box.current?.put(t.say)}
            title={t.say}
          >
            <span className="h-thing-pic" data-film={t.key} />
            <span className="h-thing-noun">{t.noun}</span>
          </button>
        ))}
      </div>
    </section>
  )
}

// ---------- pages from the agents' own windows ----------

function OwnWindows({ pages, now }: { pages: PageRow[]; now: number }) {
  const newest = [...pages].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 3)
  return (
    <section className="h-sec" aria-label="From your agents’ own windows">
      <div className="h-sec-head">
        <h2>
          From your agents’ own windows <span className="h-n">{pages.length}</span>
        </h2>
        <span className="h-grow" />
        <a
          className="h-more"
          href="/pages"
          onClick={(e) => {
            e.preventDefault()
            navigate('/pages')
          }}
        >
          All pages <Glyph name="right" size={10} />
        </a>
      </div>
      <div className="h-cards">
        {newest.map((p) => (
          <a
            key={p.id}
            className="h-card"
            href={`/p/${p.slug}`}
            onClick={(e) => {
              e.preventDefault()
              navigate(`/p/${p.slug}`)
            }}
          >
            <span className="h-card-pic">
              <Pic slug={p.slug} title={p.title} />
              {now - p.updatedAt < 60_000 && <span className="h-live-chip">live</span>}
            </span>
            <b>{p.title}</b>
            <small>
              <AppMark harness={p.agent} size={12} /> {[appName(p.agent), p.machine, shortAge(p.updatedAt, now)].filter(Boolean).join(' · ')}
            </small>
          </a>
        ))}
      </div>
    </section>
  )
}

// ---------- screens and machines ----------

function SideBody({
  machines,
  displays,
  now,
  displayId,
  firstVisit,
}: {
  machines: MachineRow[]
  displays: DisplayRow[] | undefined
  now: number
  displayId: string | undefined
  firstVisit: boolean
}) {
  const shown = (displays ?? []).filter((d) => d.paired !== false)
  // This browser first, then those that are open, then the rest
  const isHere = (d: DisplayRow) => d.here ?? d.id === displayId
  // A television first, as the room's largest, then this browser, then those that are open, then the rest
  const order = [...shown].sort(
    (a, b) =>
      Number(deviceOf(b) === 'tv') - Number(deviceOf(a) === 'tv') || Number(isHere(b)) - Number(isHere(a)) || Number(awake(b, now)) - Number(awake(a, now)),
  )
  return (
    <>
      <section className="h-sec" aria-label="Screens">
        <div className="h-sec-head">
          <h2>
            Screens <span className="h-n">{shown.length}</span>
          </h2>
          <span className="h-grow" />
          {/* Pairing has one place in view: under a room of one screen, the larger way in below says it */}
          {shown.length > 1 && (
            <a
              className="h-more"
              href="/displays"
              onClick={(e) => {
                e.preventDefault()
                navigate('/displays')
              }}
            >
              Pair one <Glyph name="plus" size={11} />
            </a>
          )}
        </div>
        <div className={`h-room${order.every((d) => deviceOf(d) === 'desktop') ? ' h-room--plain' : ''}`}>
          {order.map((d) => (
            <Device key={d.id} d={d} here={d.here ?? d.id === displayId} now={now} />
          ))}
        </div>
        {shown.length <= 1 && (
          <button type="button" className="h-add" onClick={() => navigate('/displays')}>
            <Glyph name="plus" size={13} /> Pair a phone, a tablet or a TV
          </button>
        )}
      </section>
      <section className="h-sec" aria-label="Machines">
        <div className="h-sec-head">
          <h2>
            Machines <span className="h-n">{machines.length}</span>
          </h2>
          <span className="h-grow" />
          <a
            className="h-more"
            href="/machines"
            onClick={(e) => {
              e.preventDefault()
              navigate('/machines')
            }}
          >
            Manage <Glyph name="right" size={10} />
          </a>
        </div>
        <div className="h-machines">
          {machines.map((m) => (
            <MachinePanel key={m.id} m={m} now={now} host={machines.find((x) => x.runsIt)?.connectorVersion ?? null} firstVisit={firstVisit} />
          ))}
          {machines.length === 0 && (
            <div className="h-mach h-mach--none">
              <p>No machine is connected. Run this where It runs:</p>
              <Copyable prompt text="it setup" />
            </div>
          )}
        </div>
      </section>
    </>
  )
}

/** A screen, drawn as the device it is, with what it shows now. */
function Device({ d, here, now }: { d: DisplayRow; here: boolean; now: number }) {
  const kind = deviceOf(d)
  const isAwake = here || awake(d, now)
  const shows = d.lockedTo ?? d.showing ?? null
  const showOn = useMutation(api.displays.showOn)
  const dragging = useDragging()
  const [over, setOver] = useState(false)
  // A workspace being dragged can be dropped on any screen but this one, whose pairing has not ended
  const takes = dragging !== null && !here && d.paired !== false
  const note = here
    ? 'You are here'
    : d.lockedTo
      ? `Locked to ${d.lockedTo.title}`
      : !isAwake
        ? `Asleep · seen ${shortAge(d.lastSeenAt, now)}${/\d/.test(shortAge(d.lastSeenAt, now)) ? ' ago' : ''}`
        : d.showing
          ? `Showing ${d.showing.title}`
          : 'Open now'
  return (
    <a
      className={`h-dev h-dev--${kind}${here ? ' is-here' : ''}${isAwake ? '' : ' is-asleep'}${takes ? ' is-candidate' : ''}${takes && over ? ' is-target' : ''}`}
      href="/displays"
      onClick={(e) => {
        e.preventDefault()
        navigate('/displays')
      }}
      onDragOver={(e) => {
        if (!takes) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false)
        if (!takes || !dragging) return
        e.preventDefault()
        const what = dragging
        endDrag()
        showOn({ displayId: d.id as Id<'displays'>, slug: what.slug }).then(
          () => say(isAwake ? `Showing “${what.title}” on ${d.name}.` : `“${what.title}” shows on ${d.name} the next time it wakes.`),
          (err) => {
            const r = refusal(err) as ReturnType<typeof refusal> & { locked?: unknown; notPaired?: unknown }
            say(
              r.locked
                ? `${d.name} is locked to ${d.lockedTo?.title ?? 'another page'}. Unlock it there first.`
                : r.notPaired
                  ? `${d.name} is not paired now. Pair it again to show pages there.`
                  : r.message,
              'error',
            )
          },
        )
      }}
    >
      <span className="h-dev-screen">
        {here ? (
          <span className="h-dev-blank h-dev-blank--here">
            You are
            <br />
            looking at it
          </span>
        ) : shows ? (
          <Pic slug={shows.slug} title={shows.title} />
        ) : (
          <span className="h-dev-blank">
            <span className="mark">
              <Mark />
            </span>
          </span>
        )}
        {d.lockedTo && (
          <span className="h-dev-lock" title="Locked to this page">
            <Glyph name="pin" size={10} />
          </span>
        )}
        {takes && over && <span className="h-dev-drop">{d.lockedTo ? 'Locked; unlock it there first' : 'Show it here'}</span>}
      </span>
      <span className="h-dev-name">
        <b>
          {here && <span className="h-dot" data-s="ok" />}
          {here ? 'This browser' : d.name}
        </b>
        <small>{note}</small>
      </span>
    </a>
  )
}

// ---------- a workspace dragged onto a screen ----------

/** The workspace being dragged, by the page it shows, or nothing. */
let dragged: { key: string; slug: string; title: string } | null = null
const dragWatchers = new Set<() => void>()
const setDragged = (d: typeof dragged) => {
  dragged = d
  for (const fn of dragWatchers) fn()
}
const useDragging = () =>
  useSyncExternalStore(
    (fn) => {
      dragWatchers.add(fn)
      return () => dragWatchers.delete(fn)
    },
    () => dragged,
  )
let ghost: HTMLElement | null = null
const endDrag = () => {
  ghost?.remove()
  ghost = null
  setDragged(null)
}

/**
 * What lets a workspace be dragged onto a screen, where the backend can show one there and the
 * workspace has a page to show: its picture follows the pointer, turned a little, with its name.
 */
function useDraggable(w: WorkspaceRow): { draggable?: boolean; onDragStart?: (e: DragEvent) => void; onDragEnd?: () => void } {
  const can = useBackendTakes(TAKES.showOn)
  if (!can || !w.face) return {}
  const face = w.face
  return {
    draggable: true,
    onDragStart: (e) => {
      e.dataTransfer.effectAllowed = 'copy'
      e.dataTransfer.setData('text/plain', `${location.origin}/w/${w.key}`)
      ghost?.remove()
      ghost = document.createElement('div')
      ghost.className = 'h-ghostdrag'
      const pic = (e.currentTarget as HTMLElement).querySelector('.h-pic')
      const copy = pic?.cloneNode(true) as HTMLElement | undefined
      if (copy) {
        // A frame does not draw in a picture made to be dragged: the resting look stands in for it
        copy.querySelector('iframe')?.remove()
        ghost.append(copy)
      }
      const name = document.createElement('b')
      name.textContent = w.title
      ghost.append(name)
      document.body.append(ghost)
      e.dataTransfer.setDragImage(ghost, 100, 62)
      setDragged({ key: w.key, slug: face.slug, title: w.title })
    },
    onDragEnd: endDrag,
  }
}

/** One machine: how it stands, each agent app on it in the Machines page's words, and an update that waits for it. */
function MachinePanel({ m, now, host, firstVisit }: { m: MachineRow; now: number; host: string | null; firstVisit: boolean }) {
  const upgrade = useMutation(api.machines.upgrade)
  const on = machineOnline(m, now)
  const out = m.latest && newerThan(m.latest, m.connectorVersion) && (m.runsIt || !newerThan(m.latest, host)) ? m.latest : null
  const updating = m.upgrade && ['asked', 'working', 'restarting'].includes(m.upgrade.state) && now - m.upgrade.at < 10 * 60_000
  const rows = m.harnesses.filter((h) => h.addon !== 'unavailable' || m.wanted.includes(h.id))
  return (
    <div className={`h-mach${on ? '' : ' is-off'}`}>
      <div className="h-mach-head">
        <Glyph name="machine" size={15} />
        <b>{m.name}</b>
        <small>
          {[m.system ? ({ darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[m.system] ?? m.system) : null, m.runsIt ? 'It runs here' : null]
            .filter(Boolean)
            .join(' · ')}
        </small>
        <span className="h-mach-st">
          <span className="h-dot" data-s={on ? 'ok' : 'off'} />
          {on ? 'Online' : m.off ? 'Off' : `Seen ${shortAge(m.lastSeenAt, now)}${/\d/.test(shortAge(m.lastSeenAt, now)) ? ' ago' : ''}`}
        </span>
      </div>
      <div className="h-mach-apps">
        {rows.map((h) => {
          const a = appStanding(m, h)
          return (
            <div key={h.id} className="h-approw" data-tone={a.tone}>
              <AppMark harness={h.id} size={15} />
              <span className="h-approw-name">
                {a.name}
                {h.version && <small>{h.version}</small>}
              </span>
              <span className="h-approw-word">
                <span className="h-dot" data-s={a.tone === 'ok' ? 'ok' : a.tone === 'wait' ? 'needs' : a.tone === 'bad' ? 'failed' : 'off'} />
                {firstVisit && a.fix?.kind === 'connect' ? 'Found, not connected' : a.word}
              </span>
            </div>
          )
        })}
        {rows.length === 0 && <p className="h-mach-empty">No agent app was found here yet.</p>}
      </div>
      {out && (
        <div className="h-upd">
          <span className="h-dot" data-s="ok" />
          {updating ? `Updating ${m.name} to It ${out}…` : `It ${out} is ready for ${m.name}.`}
          {!updating && (
            <button
              type="button"
              disabled={!on}
              onClick={() => upgrade({ machineId: m.id as Id<'machines'> }).catch((err) => say(refusal(err).message, 'error'))}
            >
              Update
            </button>
          )}
        </div>
      )}
    </div>
  )
}

const parts = (v: string | null | undefined) => (v ?? '').split(/[.-]/).slice(0, 3).map(Number)
/** Whether one version of It is newer than another. */
function newerThan(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = parts(a)
  const y = parts(b)
  if (x.length < 3 || y.length < 3 || x.some(Number.isNaN) || y.some(Number.isNaN)) return false
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!
  return false
}

// ---------- a first visit ----------

/** The apps It can start, in the order the panel names those a machine does not have. */
const STARTABLE = ['claude-code', 'codex', 'opencode', 'pi', 'hermes']

/** What a person with no agent app connected is shown under the box: what was found on their machine, and the button that connects it. */
function Connect({ machines, now }: { machines: MachineRow[]; now: number }) {
  const toggle = useMutation(api.machines.toggle)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const m = machines.find((x) => x.runsIt) ?? machines[0]
  if (!m)
    return (
      <div className="h-connect">
        <div className="h-connect-l">
          <h2>No machine is connected yet</h2>
          <p>Set It up where your agent apps run, and they are offered here.</p>
          <Copyable prompt text="it setup" />
        </div>
      </div>
    )
  const found = m.harnesses.filter((h) => h.addon !== 'too_old' && h.addon !== 'unavailable' && !m.wanted.includes(h.id))
  const names = found.map((h) => appName(h.id))
  const listed = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '')
  const missing = STARTABLE.filter((id) => !m.harnesses.some((h) => h.id === id))
  const on = machineOnline(m, now)
  return (
    <div className="h-connect">
      <div className="h-connect-l">
        <h2>No agent app is connected yet</h2>
        <p>
          {found.length
            ? `${listed} ${found.length > 1 ? 'are' : 'is'} on ${m.name} and not connected to It. Connect ${found.length > 1 ? 'them' : 'it'}, and a start here opens your own agent in the folder you choose, and its answer becomes a workspace on this screen.`
            : `No agent app It can connect was found on ${m.name}. Install one there, and It finds it.`}
        </p>
        {found.length > 0 && (
          <button
            type="button"
            className="h-primary"
            disabled={busy || !on}
            title={on ? undefined : `${m.name} is off`}
            onClick={() => {
              setBusy(true)
              Promise.all(found.map((h) => toggle({ machineId: m.id as Id<'machines'>, harness: h.id, on: true }))).then(
                () => setSaid(`Connecting on ${m.name}. Each app is offered in the box once it is.`),
                (err) => {
                  setSaid(refusal(err).message)
                  setBusy(false)
                },
              )
            }}
          >
            {busy && !said ? 'Connecting…' : `Connect ${listed}`}
          </button>
        )}
        {said && (
          <p className="h-connect-said" role="status">
            {said}
          </p>
        )}
        <span className="h-connect-or">Or connect another app from a terminal on {m.name}:</span>
        <Copyable prompt text="it setup" />
      </div>
      <div className="h-connect-r">
        <span className="h-eyebrow">On {m.name}</span>
        {m.harnesses.map((h) => {
          const a = appStanding(m, h)
          return (
            <div key={h.id} className="h-approw" data-tone={a.tone}>
              <AppMark harness={h.id} size={15} />
              <span className="h-approw-name">
                {a.name}
                {h.version && <small>{h.version}</small>}
              </span>
              <span className="h-approw-word">{a.word}</span>
            </div>
          )
        })}
        {missing.map((id) => (
          <div key={id} className="h-approw h-approw--absent">
            <AppMark harness={id} size={15} />
            <span className="h-approw-name">{appName(id)}</span>
            <span className="h-approw-word">Not on this machine</span>
          </div>
        ))}
        <span className="h-eyebrow h-connect-other">Other machines</span>
        <button type="button" className="h-add" onClick={() => navigate('/machines')}>
          <Glyph name="plus" size={13} /> Add a machine
        </button>
      </div>
    </div>
  )
}

/** The way into the tour, for someone who has not had it: the button where an agent waits to give it, or the sentence to give one. */
function TourStrip() {
  const tour = useTour()
  if (!tour.known || tour.done) return null
  return (
    <section className="h-tour" aria-label="The tour">
      <div className="h-tour-text">
        <h2>Let your agent show you round</h2>
        <p>It takes a couple of minutes, on this screen, and what you do on its pages goes back to the agent.</p>
      </div>
      <div className="h-tour-ask">
        <TourAsk tour={tour} quiet />
        <button type="button" className="link h-tour-skip" onClick={tour.skip}>
          Skip the tour
        </button>
      </div>
    </section>
  )
}

// ---------- a screen across the room ----------

/** The home on a paired screen: large, to be read from across the room, with nothing to start. */
function ScreenHome({ list, now }: { list: WorkspaceRow[]; now: number }) {
  const seen = useMemo(() => seeAll(list, now), [list, now])
  const { needs, working: all, rest } = sortOut(seen)
  // Across the room, what has a page to look at comes first
  const working = [...all].sort((a, b) => Number(Boolean(b.w.face)) - Number(Boolean(a.w.face)))
  const h = headline(working.length, needs.length, false)
  const idle = rest.filter((s) => s.w.face).slice(0, 4)
  return (
    <div className="h-tv">
      <div className="h-tv-main">
        <h1>
          {h.lead} {h.tail && <span className={h.tone === 'wait' ? 'h-wait' : 'h-muted'}>{h.tail}</span>}
        </h1>
        {working.length > 0 ? (
          <div className="h-tv-work" data-count={Math.min(3, working.length)}>
            {working.slice(0, 3).map((s) => (
              <Job key={s.w.key} s={s} now={now} big />
            ))}
          </div>
        ) : (
          <p className="h-tv-quiet">Nothing is at work now. What an agent starts shows here.</p>
        )}
      </div>
      <div className="h-tv-side">
        {needs.length > 0 && <span className="h-eyebrow">Needs you</span>}
        {needs.slice(0, 3).map((s) => {
          const app = appName(s.w.harness)
          return (
            <div key={s.w.key} className={`h-tv-ask${s.waiting === 'failed' ? ' is-failed' : ''}`}>
              <div className="h-tv-who">
                <AppMark harness={s.w.harness} size={18} />
                {s.waiting === 'failed'
                  ? `${app} could not start`
                  : s.waiting === 'page'
                    ? `${app} is waiting on its page`
                    : s.waiting === 'ask'
                      ? `${app} asks`
                      : `${app} is waiting for you`}
                <span className="h-tv-waited">{shortAge(waitingSince(s.w, s.waiting!), now)}</span>
              </div>
              <div className="h-tv-q">
                {s.waiting === 'failed' ? failureOf(asAgain(s.w), s.failure).happened : s.waiting === 'ask' ? s.w.ask!.question : (s.w.said?.text ?? s.w.title)}
              </div>
              <div className="h-tv-t">{s.w.title}</div>
              <div className="h-tv-hint">
                {s.waiting === 'page' ? 'Its page is where you answer, here or on any screen.' : 'Answer on your phone or at your desk.'}
              </div>
            </div>
          )
        })}
        {idle.length > 0 && (
          <div className="h-tv-idle">
            <span className="h-eyebrow">Idle</span>
            {idle.map((s) => (
              <a
                key={s.w.key}
                href={`/w/${s.w.key}`}
                onClick={(e) => {
                  e.preventDefault()
                  open(s.w.key)
                }}
              >
                <WorkspacePic s={s} now={now} />
                <span>{s.w.title}</span>
              </a>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
