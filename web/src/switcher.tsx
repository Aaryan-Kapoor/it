// The quick switcher: from anywhere on the site, a few letters go to a workspace, a page, a screen
// or a machine, or start a workspace with what was typed. The keyboard stays in the field while
// the arrows choose a result.
import { NOUN, TAKES } from '@it/protocol'
import { useMutation, useQuery } from 'convex/react'
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react'
import { AppMark, appChoiceName, appName } from './appmark'
import { Glyph } from './glyphs'
import {
  awake,
  type DisplayRow,
  type Found,
  findIn,
  type MachineRow,
  type PageRow,
  railLine,
  type ScreenRow,
  screenOf,
  seeAll,
  shortAge,
  type WorkspaceRow,
} from './home-data'
import { api, displayKey, type Id, navigate, refusal, serverNow, useBackendTakes } from './lib'
import { say } from './notifications'
import { useDialogKeys } from './overlay'
import { Preview } from './preview'
import { Rest } from './rest'
import { planFor, previewChoice, type Slots, slots } from './slots'

let pool: Slots | undefined
/**
 * The switcher's pictures take turns among themselves, a few live at once, as the home's rail's
 * do: as many as the person's own setting for live pictures allows, and the resting look for the
 * rest, so that a list typed through quickly does not open a page for every letter.
 */
const switcherSlots = (): Slots => {
  pool ??= slots((onScreen) => {
    const p = planFor(previewChoice(), true, onScreen)
    return { most: Math.min(6, p.most), loading: Math.min(3, p.loading), keptAway: 1 }
  })
  return pool
}

/** A page's picture in a result: the page itself, live while it has its turn, over its resting look. */
function Pic({ page, title, seed }: { page: PageRow | undefined; title: string; seed: string }) {
  return (
    <span className="sw-pic">
      {page ? (
        <Preview
          key={`${page.id}:${page.version}`}
          artifactId={page.id as Id<'artifacts'>}
          title={page.title}
          cover={<Rest title={page.title || title} seed={page.id} />}
          pool={switcherSlots}
        />
      ) : (
        <Rest title={title} seed={seed} />
      )}
    </span>
  )
}

/** Where a start asked for in the switcher waits for the home's box to take it. */
let handedOver: string | null = null
/** What the switcher asked the home's box to start with, once: the box takes it as it is drawn. */
export const takeHandedOver = (): string | null => {
  const t = handedOver
  handedOver = null
  return t
}
const boxWanted = new Set<() => void>()
/** Lets the home's box hear that the switcher has handed it words. */
export const onHandedOver = (fn: () => void): (() => void) => {
  boxWanted.add(fn)
  return () => boxWanted.delete(fn)
}

interface Result {
  id: string
  group: string
  title: string
  marks: [number, number][]
  sub: ReactNode
  picture: ReactNode
  keys?: ReactNode
  run: () => void
}

/** A name with the letters that matched underlined. */
function Marked({ text, marks }: { text: string; marks: [number, number][] }) {
  if (!marks.length) return <>{text}</>
  const out: ReactNode[] = []
  let at = 0
  for (const [a, b] of marks) {
    if (a > at) out.push(text.slice(at, a))
    out.push(<mark key={a}>{text.slice(a, b)}</mark>)
    at = b
  }
  out.push(text.slice(at))
  return <>{out}</>
}

export function Switcher({ owner, pages, onClose, startable }: { owner: boolean; pages: PageRow[]; onClose: () => void; startable: boolean }) {
  const workspaces = useQuery(api.workspaces.list, startable ? {} : 'skip') as WorkspaceRow[] | undefined
  const screensKnown = useBackendTakes(TAKES.screens)
  const canShow = useBackendTakes(TAKES.showOn)
  const screens = useQuery(api.displays.screens, owner && screensKnown ? { key: displayKey() } : 'skip') as ScreenRow[] | undefined
  const listed = useQuery(api.displays.list, owner && !screensKnown ? {} : 'skip') as DisplayRow[] | undefined
  const displays = screensKnown ? screens?.map(screenOf) : listed
  const showOn = useMutation(api.displays.showOn)
  const machines = useQuery(api.machines.list, owner ? {} : 'skip') as MachineRow[] | undefined
  const stop = useMutation(api.workspaces.stop)
  const [typed, setTyped] = useState('')
  const [at, setAt] = useState(0)
  const [shown, setShown] = useState(false)
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useDialogKeys(panel, onClose)
  useEffect(() => {
    const t = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(t)
  }, [])

  const byslug = useMemo(() => new Map(pages.map((p) => [p.slug, p])), [pages])
  const results = useMemo(() => {
    const now = serverNow()
    const out: Result[] = []
    const go = (to: string) => () => {
      onClose()
      navigate(to)
    }
    const seen = seeAll(workspaces ?? [], now)
    const ws = findIn(
      seen,
      typed,
      (s) => s.w.title,
      (s) => [s.w.folder, appChoiceName(s.w.harness, s.w.via), s.w.machine.name ?? ''],
      typed ? 6 : 5,
    )
    for (const f of ws) {
      const line = railLine(f.item)
      out.push({
        id: `w-${f.item.w.key}`,
        group: 'Workspaces',
        title: f.item.w.title,
        marks: f.marks,
        sub: (
          <>
            <span className="h-dot" data-s={line.state} />
            {line.text} · {shortAge(f.item.w.updatedAt, now)}
          </>
        ),
        picture: f.item.w.face ? (
          <Pic page={byslug.get(f.item.w.face.slug)} title={f.item.w.face.title} seed={f.item.w.face.slug} />
        ) : (
          <span className="sw-ico">
            <AppMark harness={f.item.w.harness} via={f.item.w.via} size={15} />
          </span>
        ),
        run: go(`/w/${f.item.w.key}`),
      })
    }
    const own = pages.filter((p) => !p.workspace)
    const ps: Found<PageRow>[] = findIn(
      [...own].sort((a, b) => b.updatedAt - a.updatedAt),
      typed,
      (p) => p.title,
      (p) => [p.slug],
      typed ? 6 : 4,
    )
    for (const f of ps)
      out.push({
        id: `p-${f.item.id}`,
        group: NOUN.Many,
        title: f.item.title,
        marks: f.marks,
        sub: [f.item.agent ? `${appName(f.item.agent)}’s own window` : null, f.item.machine, shortAge(f.item.updatedAt, now)].filter(Boolean).join(' · '),
        picture: <Pic page={f.item} title={f.item.title} seed={f.item.id} />,
        run: go(`/p/${f.item.slug}`),
      })
    if (owner && typed) {
      for (const f of findIn(
        (displays ?? []).filter((d) => d.paired !== false),
        typed,
        (d) => d.name,
        () => [],
        3,
      ))
        out.push({
          id: `d-${f.item.id}`,
          group: 'Screens',
          title: f.item.name,
          marks: f.marks,
          sub: f.item.lockedTo ? `Locked to ${f.item.lockedTo.title}` : 'Screens',
          picture: (
            <span className="sw-ico">
              <Glyph name="screen" size={15} />
            </span>
          ),
          run: go('/displays'),
        })
      for (const f of findIn(
        machines ?? [],
        typed,
        (m) => m.name,
        (m) => m.harnesses.map((h) => appName(h.id)),
        3,
      ))
        out.push({
          id: `m-${f.item.id}`,
          group: 'Machines',
          title: f.item.name,
          marks: f.marks,
          sub: f.item.harnesses.map((h) => appName(h.id)).join(', ') || 'Machines',
          picture: (
            <span className="sw-ico">
              <Glyph name="machine" size={15} />
            </span>
          ),
          run: go('/machines'),
        })
    }
    // What can be done with what was typed: start a workspace with it, or stop the workspace it names that is running
    if (owner && startable && typed.trim()) {
      const words = typed.trim()
      out.push({
        id: 'do-start',
        group: 'Do',
        title: `Start a workspace that begins “${words.length > 40 ? `${words.slice(0, 40)}…` : words}”`,
        marks: [],
        sub: 'Puts it in the start box, with the choices there',
        picture: (
          <span className="sw-ico">
            <Glyph name="plus" size={16} />
          </span>
        ),
        keys: (
          <>
            <span className="h-kbd">⌘</span>
            <span className="h-kbd">⏎</span>
          </>
        ),
        run: () => {
          handedOver = words
          onClose()
          navigate('/')
          for (const fn of boxWanted) fn()
        },
      })
      // The workspace it names that has a page, onto each screen that is open
      const shown = canShow ? ws.find((f) => f.item.w.face) : undefined
      if (shown)
        for (const d of (displays ?? []).filter((d) => d.paired !== false && !d.here && !d.lockedTo && awake(d, now)).slice(0, 2))
          out.push({
            id: `do-show-${d.id}`,
            group: 'Do',
            title: `Show “${shown.item.w.title}” on ${d.name}`,
            marks: [],
            sub: 'Screens',
            picture: (
              <span className="sw-ico">
                <Glyph name="screen" size={15} />
              </span>
            ),
            run: () => {
              onClose()
              showOn({ displayId: d.id as Id<'displays'>, slug: shown.item.w.face!.slug }).then(
                () => say(`Showing “${shown.item.w.title}” on ${d.name}.`),
                (err) => say(refusal(err).message, 'error'),
              )
            },
          })
      const running = ws.find((f) => f.item.status === 'working' || f.item.status === 'starting')
      if (running)
        out.push({
          id: 'do-stop',
          group: 'Do',
          title: `Stop “${running.item.w.title}”`,
          marks: [],
          sub: appChoiceName(running.item.w.harness, running.item.w.via),
          picture: (
            <span className="sw-ico">
              <Glyph name="x" size={15} />
            </span>
          ),
          run: () => {
            onClose()
            stop({ key: running.item.w.key }).catch((err) => say(refusal(err).message, 'error'))
          },
        })
    }
    return out
  }, [workspaces, pages, byslug, displays, machines, typed, owner, startable, onClose, stop, canShow, showOn])

  const active = Math.min(at, Math.max(0, results.length - 1))
  const move = (to: number) => {
    if (!results.length) return
    const next = (to + results.length) % results.length
    setAt(next)
    list.current?.querySelector(`[data-at="${next}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }
  const named = (r: Result) => `${id}-${r.id}`
  let group = ''
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes it, wherever the keyboard is
    // biome-ignore lint/a11y/noStaticElementInteractions: the box itself is the dialog
    <div className={`finder-overlay sw-overlay${shown ? ' finder-overlay--visible' : ''}`} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={panel} tabIndex={-1} className="sw-panel" role="dialog" aria-modal="true" aria-label="Go to">
        <div className="sw-in">
          <Glyph name="search" size={16} />
          <input
            // biome-ignore lint/a11y/noAutofocus: opened by the person a moment ago, to type in
            autoFocus
            placeholder={startable ? 'Go to a workspace, page or screen' : `Find a ${NOUN.one}`}
            aria-label="Go to"
            role="combobox"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={results[active] ? named(results[active]) : undefined}
            autoComplete="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value)
              setAt(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') move(active + 1)
              else if (e.key === 'ArrowUp') move(active - 1)
              else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) results.find((r) => r.id === 'do-start')?.run()
              else if (e.key === 'Enter') results[active]?.run()
              else return
              e.preventDefault()
            }}
          />
        </div>
        <span className="sr-only" role="status">
          {results.length === 0 && typed.trim() ? `Nothing matches “${typed.trim()}”` : ''}
        </span>
        <div className="sw-list" role="listbox" id={`${id}-list`} aria-label="Results" ref={list}>
          {results.length === 0 && (
            <div className="sw-empty" aria-hidden="true">
              {typed.trim() ? `Nothing matches “${typed.trim()}”` : 'Nothing here yet.'}
            </div>
          )}
          {results.map((r, i) => {
            const head = r.group !== group
            group = r.group
            return (
              <div key={r.id} role="presentation">
                {head && (
                  <div className="sw-group" role="presentation">
                    {r.group}
                  </div>
                )}
                {/* biome-ignore lint/a11y/useKeyWithClickEvents: the field takes the keys for the whole list */}
                <div
                  id={named(r)}
                  data-at={i}
                  className={`sw-res${i === active ? ' is-on' : ''}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={i === active}
                  onMouseEnter={() => setAt(i)}
                  onClick={() => r.run()}
                >
                  {r.picture}
                  <span className="sw-text">
                    <b>
                      <Marked text={r.title} marks={r.marks} />
                    </b>
                    <small>{r.sub}</small>
                  </span>
                  <span className="sw-k">{r.keys ?? (i === active ? <span className="h-kbd">⏎</span> : null)}</span>
                </div>
              </div>
            )
          })}
        </div>
        <div className="sw-foot">
          <span>
            <span className="h-kbd">↑</span>
            <span className="h-kbd">↓</span> move
          </span>
          <span>
            <span className="h-kbd">⏎</span> open
          </span>
          {owner && startable && (
            <span>
              <span className="h-kbd">⌘</span>
              <span className="h-kbd">⏎</span> start with this
            </span>
          )}
          <span>
            <span className="h-kbd">esc</span> close
          </span>
        </div>
      </div>
    </div>
  )
}
