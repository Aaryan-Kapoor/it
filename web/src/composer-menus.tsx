// The menus of the composer, which Settings opens too: the model, with its side list of agent
// apps, its search, its favourites and its efforts; how it asks; the machine, with the switch that
// runs the app as a T3 Code thread; the folder; the screen it is shown on; and the plus. Each is
// drawn in a `Pop` (pop.tsx), and offers only what `useChoices` says can be started: what cannot
// be chosen is dim, with what is true of it at its row's edge. A choice made closes its menu and
// gives the keys back, an effort as much as a model, and in the model's menu the arrows to the
// left and right change the effort.
import { type KeyboardEvent, type ReactNode, useId, useState } from 'react'
import { Aloud } from './aloud'
import { AppMark, appName } from './appmark'
import type { Choices } from './composer-choices'
import { type Asking, defaultName, favouriteRows, inT3, type ModelRow, machineState, modelRows, modelsFound, modelsSaid, screenChoices } from './composer-data'
import { Glyph, type GlyphName } from './glyphs'
import { composing } from './keys'
import { RowTick } from './menu'
import { Pop, type PopRow, PopRows, usePhone } from './pop'
import { appChoices, effortLabel, looksLikePath, noAppSaid, type ScreenRow, wholePathLike } from './start-data'
import { theirs } from './theirs'
import { withCode } from './update'

/** A menu of the composer, by what it chooses. */
export type MenuName = 'model' | 'asks' | 'machine' | 'folder' | 'show' | 'plus'
/** What a control says that it opens: the menus with a field in them are dialogs. */
export const opens = (name: MenuName): 'dialog' | 'menu' => (name === 'model' || name === 'folder' ? 'dialog' : 'menu')

interface MenuProps {
  c: Choices
  anchor: HTMLElement | null
  /** Opened under its control, as Settings has them. */
  below?: boolean
  /** Why Start opened it rather than starting, said at its top until it closes. */
  said?: string | null
  onClose: (refocus: boolean) => void
}

/**
 * What a menu says, in a line of its own: why Start opened it, or what is in the way of what is
 * typed in it. A reader of the screen hears it as the menu opens, and again as it changes: it is
 * kept in its place while it says nothing, so that what it comes to say is heard.
 */
function MenuSaid({ id, text, alert = false }: { id: string; text: ReactNode; alert?: boolean }) {
  return (
    <p id={id} className="pop-said" role={alert ? 'alert' : 'status'}>
      {text}
    </p>
  )
}

/** An agent app's mark in its small box, as it stands before a model's name. */
export function AppBox({ harness }: { harness: string }) {
  return (
    <span className="cp-mk">
      <AppMark harness={harness} size={12} />
    </span>
  )
}

// ---------- what each control says ----------

/** The model's control: the app's mark, the model in weight, and its effort beside it. */
export function ModelSaid({ c }: { c: Choices }) {
  if (!c.app) return <span className="cp-state">no agent app</span>
  return (
    <>
      <AppBox harness={c.app.harness} />
      <b>{c.model?.name ?? defaultName(c.app.harness)}</b>
      {c.effort && <span className="cp-eff">{effortLabel(c.effort)}</span>}
    </>
  )
}

/** That no agent app can be started, and what to do about it, in the composer and beside the same controls in Settings. */
export function NoAppSaid({ machine }: { machine: Choices['machine'] }) {
  const { way, names, said } = noAppSaid(machine ? [machine] : [], appChoices)
  const then =
    way === 'connect'
      ? `Connect ${names.length > 1 ? 'one' : 'it'} under Machines.`
      : way === 'install'
        ? 'Install one and run `it setup`, or add a machine that has one.'
        : ''
  return withCode([...said, then].filter(Boolean).join(' '))
}

/**
 * The line picture of a way of asking, which on a phone stands for its name: shut where it asks
 * first, a command's prompt where it asks to run one, struck through where what it would ask is
 * refused, a pen where it goes on by itself, and open where it never asks.
 */
export const askGlyph = (a: Asking): GlyphName => (a.never ? 'unlock' : (ASK_GLYPHS[a.name] ?? 'pen'))
const ASK_GLYPHS: Record<string, GlyphName> = { 'Asks first': 'lock', 'Asks to run': 'prompt', 'Don’t Ask': 'refuse' }

/** The machine's control: its name, `T3` where the app runs as a thread there, and its state where no start can be made on it. A long name is cut before the rest is, and is whole in its title. */
export function MachineSaid({ c, now }: { c: Choices; now: number }) {
  if (!c.machine) return <span className="cp-cut">no machine</span>
  const rest = [c.t3 ? 'T3' : null, machineState(c.machine, now)].filter(Boolean).map((said) => ` · ${said}`)
  return (
    <span className="cp-cut one-line" title={[theirs(c.machine.name), ...rest].join('')}>
      <bdi>{c.machine.name}</bdi>
      {rest}
    </span>
  )
}

// ---------- the model ----------

const FAVOURITES = '★'

export function ModelMenu({ c, anchor, below, said, onClose }: MenuProps) {
  const phone = usePhone()
  const why = useId()
  const [view, setView] = useState<string>(c.app?.harness ?? FAVOURITES)
  const [q, setQ] = useState('')
  const typed = q.trim()
  const inView = c.rows.find((r) => r.harness === view)
  const starred = favouriteRows(c.starred, c.rows, c.machine, c.t3)
  const rows: ModelRow[] = typed
    ? modelsFound(c.rows, c.machine, c.t3, typed)
    : view === FAVOURITES
      ? starred
      : inView && (inView.here || inView.elsewhere)
        ? modelRows(inView, c.machine, c.t3)
        : []
  /** What there is to say of the list of the app in view, where it is not all that the app has. */
  const listSaid = !typed && view !== FAVOURITES && inView && (inView.here || inView.elsewhere) ? modelsSaid(inView, c.machine, c.t3, c.modelsWaiting) : null
  const stars = new Set(starred.map((x) => `${x.harness}:${x.id}`))
  /** Across apps, each model is said with its app's mark before it. */
  const marked = Boolean(typed) || view === FAVOURITES
  const chosen = (x: ModelRow) => c.app?.harness === x.harness && (c.model?.id ?? '') === x.id
  const choose = (x: ModelRow) => {
    c.chooseModel(x)
    onClose(true)
  }
  const side = (id: string, label: ReactNode, more: { off?: boolean; name: string }) => (
    <button
      key={id}
      type="button"
      className="pop-side-b"
      aria-pressed={!typed && view === id}
      aria-disabled={more.off ? true : undefined}
      aria-label={more.name}
      onClick={() => {
        if (more.off) return
        setQ('')
        setView(id)
      }}
    >
      {label}
    </button>
  )
  /** Whether the arrows have changed the effort here: said aloud then, since the keyboard is not on the efforts. */
  const [turned, setTurned] = useState(false)
  // The arrows to the left and right change the effort, from wherever the keys are in the menu but a search with words in it
  const turn = (e: KeyboardEvent) => {
    if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || !c.efforts.length || e.altKey || e.metaKey || e.ctrlKey) return
    if ((e.target as HTMLElement).tagName === 'INPUT' && typed) return
    e.preventDefault()
    const at = c.effort ? c.efforts.indexOf(c.effort) : -1
    const to = e.key === 'ArrowRight' ? (at < 0 ? 0 : Math.min(at + 1, c.efforts.length - 1)) : at < 0 ? c.efforts.length - 1 : Math.max(at - 1, 0)
    const next = c.efforts[to]
    if (!next || next === c.effort) return
    setTurned(true)
    c.chooseEffort(next)
  }
  return (
    <Pop anchor={anchor} below={below} label="Model" dialog className="pop--model" describedBy={said ? why : undefined} onClose={onClose} onKey={turn}>
      <div className="pop-side">
        {side(
          FAVOURITES,
          <>
            <Glyph name="star" size={15} />
            {!phone && <span>Favourites</span>}
          </>,
          { name: 'Favourites' },
        )}
        {c.rows.map((r) =>
          side(
            r.harness,
            <>
              {!phone && <AppBox harness={r.harness} />}
              <span>{r.name}</span>
              {r.elsewhere || r.state ? (
                <small dir="auto">{r.elsewhere?.name ?? r.state}</small>
              ) : (
                inT3(r, c.machine, c.t3) && <small title="In T3 Code">T3</small>
              )}
            </>,
            { off: Boolean(r.state), name: inT3(r, c.machine, c.t3) ? `${r.name} in T3 Code` : r.name },
          ),
        )}
      </div>
      <div className="pop-main">
        {said && <MenuSaid id={why} text={said} alert />}
        <label className="pop-field pop-search">
          <Glyph name="search" size={15} />
          <input
            type="text"
            value={q}
            placeholder="Search"
            aria-label="Search"
            spellCheck={false}
            autoComplete="off"
            enterKeyHint="search"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || composing(e) || !typed || !rows[0]) return
              e.preventDefault()
              choose(rows[0])
            }}
          />
        </label>
        <div className="pop-list" role="radiogroup" aria-label="Model">
          {rows.length === 0 && <p className="pop-none">{typed ? 'No match' : view === FAVOURITES ? 'None yet' : ''}</p>}
          {rows.map((x) => (
            <div key={`${x.harness}:${x.id}`} className="pop-mrow">
              {/* biome-ignore lint/a11y/useSemanticElements: a press chooses it and closes the menu, where a radio of the browser's would choose each as the arrows pass it */}
              <button type="button" className="pop-row" data-row="" role="radio" aria-checked={chosen(x)} onClick={() => choose(x)}>
                {marked && <AppBox harness={x.harness} />}
                <span className="pop-name" title={x.name}>
                  {x.name}
                </span>
                {x.from && <small className="pop-from">{x.from}</small>}
                <RowTick on={chosen(x)} />
              </button>
              <button
                type="button"
                className="pop-star"
                title="Favourite"
                aria-label={`Favourite: ${x.name}`}
                aria-pressed={stars.has(`${x.harness}:${x.id}`)}
                onClick={(e) => {
                  // Taken off among the favourites, its row goes, with the keyboard on it: that goes on to the next
                  // one's star, or the one before's, or the menu, and is not left nowhere, where Escape is the composer's
                  if (view === FAVOURITES && !typed) {
                    const row = e.currentTarget.parentElement
                    const next = (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector<HTMLElement>('.pop-star')
                    ;(next ?? row?.closest<HTMLElement>('.pop'))?.focus()
                  }
                  c.star(x)
                }}
              >
                <Glyph name="star" size={17} />
              </button>
            </div>
          ))}
          {listSaid && <p className="pop-list-said">{listSaid}</p>}
        </div>
        <Aloud>{turned && c.effort ? `Effort: ${effortLabel(c.effort)}` : ''}</Aloud>
        {c.efforts.length > 0 && (
          <div className="pop-effort">
            {/* biome-ignore lint/a11y/useSemanticElements: one row of toggles, which a fieldset would draw a box around */}
            <div className="pop-seg" role="group" aria-label="Effort">
              {c.efforts.map((e) => (
                <button
                  key={e}
                  type="button"
                  aria-pressed={c.effort === e}
                  onClick={() => {
                    c.chooseEffort(e)
                    onClose(true)
                  }}
                >
                  {effortLabel(e)}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </Pop>
  )
}

// ---------- how it asks ----------

export function AsksMenu({ c, anchor, below, onClose }: MenuProps) {
  const rows: PopRow[] = c.askings.map((a) => ({
    key: a.id,
    label: a.name,
    glyph: askGlyph(a),
    chosen: c.asking?.id === a.id,
    danger: a.never,
    run: () => {
      c.chooseAsking(a.id)
      onClose(true)
    },
  }))
  return (
    <Pop anchor={anchor} below={below} label="How it asks" className="pop--asks" onClose={onClose}>
      <PopRows rows={rows} />
    </Pop>
  )
}

// ---------- the machine ----------

export function MachineMenu({ c, anchor, below, said, onClose }: MenuProps) {
  const why = useId()
  const rows: PopRow[] = c.machineRows.map((m) => ({
    key: m.id,
    label: m.name,
    chosen: c.machine?.id === m.id,
    state: m.state,
    off: !m.usable,
    run: () => {
      c.chooseMachine(m.id)
      onClose(true)
    },
  }))
  return (
    <Pop anchor={anchor} below={below} label="Machine" describedBy={said ? why : undefined} onClose={onClose}>
      {said && <MenuSaid id={why} text={said} alert />}
      <PopRows rows={rows} />
      {c.t3Offered && (
        <label className="switch switch--row pop-switch">
          <span>In T3 Code</span>
          <input type="checkbox" role="switch" aria-checked={c.t3} checked={c.t3} disabled={c.t3Only} onChange={(e) => c.chooseT3(e.target.checked)} />
        </label>
      )}
    </Pop>
  )
}

// ---------- the folder ----------

export function FolderMenu({ c, anchor, below, onClose }: MenuProps) {
  const [q, setQ] = useState('')
  const hint = useId()
  const typed = q.trim()
  const all = c.folders.map((f) => f.path)
  if (c.folder && !all.includes(c.folder)) all.unshift(c.folder)
  const shown = typed ? all.filter((p) => p.toLowerCase().includes(typed.toLowerCase())) : all
  // What is typed as a whole path on that machine is offered as the folder to use, without the
  // strokes at its end but one that is its root's (`C:\`)
  const system = c.machine?.system
  const want = typed.replace(/([^\\/:])[\\/]+$/, '$1')
  const whole = looksLikePath(typed, system)
  const own = whole && (want.length > 1 || want === '~') && !all.includes(want) ? want : null
  // Where no folder is chosen, which is where the machine has none to choose from yet, it says what one is for and
  // how one is written, in one that can be typed as it stands; where what is typed is no whole path and matches none, how to write that
  const app = c.app ? appName(c.app.harness) : 'the agent'
  const said =
    typed && !whole && !shown.length ? (
      <>
        Type the whole path, such as <bdi className="pop-mono">{wholePathLike(typed, system)}</bdi>
      </>
    ) : !c.folder ? (
      <>
        Type the whole path of the folder {app} is to work in, such as <bdi className="pop-mono">{system === 'win32' ? '~\\projects' : '~/projects'}</bdi>. It
        makes the folder if it is not there yet.
      </>
    ) : null
  const choose = (path: string) => {
    c.chooseFolder(path)
    onClose(true)
  }
  // A long path is cut from its left, so that the folder's own name stays
  const rows: PopRow[] = [...(own ? [own] : []), ...shown].map((p) => ({
    key: p,
    label: p,
    mono: true,
    chosen: c.folder === p,
    run: () => choose(p),
  }))
  return (
    <Pop anchor={anchor} below={below} label="Folder" dialog describedBy={hint} onClose={onClose}>
      <input
        className="pop-field pop-mono"
        type="text"
        value={q}
        placeholder="Path"
        aria-label="Path"
        aria-describedby={hint}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        enterKeyHint="done"
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          const first = own ?? (typed ? shown[0] : undefined)
          if (e.key !== 'Enter' || composing(e) || !first) return
          e.preventDefault()
          choose(first)
        }}
      />
      <MenuSaid id={hint} text={said} />
      <div role="radiogroup" aria-label="Folder">
        <PopRows rows={rows} inDialog />
      </div>
    </Pop>
  )
}

// ---------- the screen it is shown on ----------

export function ShowMenu({
  screens,
  now,
  show,
  onShow,
  anchor,
  onClose,
}: {
  screens: readonly ScreenRow[]
  now: number
  /** The screen chosen, or nothing for this one. */
  show: string | null
  onShow: (id: string | null) => void
  anchor: HTMLElement | null
  onClose: (refocus: boolean) => void
}) {
  const rows: PopRow[] = screenChoices(screens, now).map((s) => ({
    key: s.id ?? '',
    label: s.name,
    chosen: show === s.id,
    state: s.state,
    off: !s.usable,
    run: () => {
      onShow(s.id)
      onClose(true)
    },
  }))
  return (
    <Pop anchor={anchor} right label="Show on" onClose={onClose}>
      <PopRows rows={rows} />
    </Pop>
  )
}

// ---------- the plus ----------

export function PlusMenu({ onFiles, anchor, onClose }: { onFiles: () => void; anchor: HTMLElement | null; onClose: (refocus: boolean) => void }) {
  return (
    <Pop anchor={anchor} label="Add" onClose={onClose}>
      <PopRows
        rows={[
          {
            key: 'files',
            label: 'Files',
            glyph: 'clip',
            // The keys are back in the words before the browser's chooser opens, and so they are there again when it closes
            run: () => {
              onClose(true)
              onFiles()
            },
          },
        ]}
      />
    </Pop>
  )
}
