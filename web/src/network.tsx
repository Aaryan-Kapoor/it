// Where another device opens It: the address a screen that is being added is sent to, and the
// address a machine that is to join is given. The site, opened as `localhost` on the machine It
// runs on, cannot know that machine's addresses by itself. The service that listens knows them,
// and tells the backend whether the network is on and at which addresses it is reached; the
// owner's browser reads that here, and what it shows changes by itself when `it network on` or
// `it network off` is run.
import { useConvex, useMutation, useQuery } from 'convex/react'
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react'
import { type Asker, askNow, notDone } from './backend'
import { CODE_WAITS, Copyable, NO_CODE_NOW, type Now, useAsk } from './dialog'
import { api, onThatMachine, pairingAddress, refusal, serverNow, useNow } from './lib'
import { orWaits } from './notifications'
import { useUnreachable } from './pages'
import { useConnected } from './workspace-data'

export interface Where {
  /**
   * `known` when there is an address to give. `off` while It answers the machine it runs on and
   * nothing else, and `nowhere` when the network is on and that machine has no address on one.
   * `unknown` until the backend has said.
   */
  state: 'unknown' | 'off' | 'nowhere' | 'known'
  /** The address to give: the one most likely to work, or the one the person chose instead. */
  address: string | null
  /** Every address there is to choose from, the likeliest first. */
  all: string[]
  choose(address: string): void
}

/** This browser's own address for the site, when another device could open it too: when it is not a name that only means this machine. */
const ownAddress = (): string | null => (pairingAddress('') === null ? null : location.origin)

/**
 * The addresses another device can open It at. The address this browser itself reached the
 * site by comes first when another device could use it, since it is known to work; then the
 * ones the service gave, in its order. A machine that joins asks It over plain http and refuses
 * any other address (`it login`), so with `toJoin` those over https are left out.
 */
export function useWhere(toJoin = false): Where {
  const said = useQuery(api.network.get, {}) as { on: boolean; addresses: string[] } | undefined
  const [chosen, choose] = useState<string | null>(null)
  const here = ownAddress()
  // Compare destinations as origins, keeping the first spelling for display. The backend lists
  // the network's addresses only while it is on, and the tailnet's over https whether or not
  const origins = new Map<string, string>()
  for (const address of [...(here ? [here] : []), ...(said?.addresses ?? [])]) {
    const origin = new URL(address).origin
    if (toJoin && !origin.startsWith('http://')) continue
    if (!origins.has(origin)) origins.set(origin, address)
  }
  const all = [...origins.values()]
  const address = (chosen !== null ? origins.get(new URL(chosen).origin) : null) ?? all[0] ?? null
  return { state: address !== null ? 'known' : said === undefined ? 'unknown' : said.on ? 'nowhere' : 'off', address, all, choose }
}

/** The machine's other addresses, for when the first is not the one the other device can open: its other network, or IPv6. Nothing when there is only one. */
export function OtherAddresses({ where }: { where: Where }) {
  if (where.all.length < 2 || where.address === null) return null
  return (
    <label className="pair-other">
      <span>Not reachable from there? Try another address</span>
      <select value={where.address} onChange={(e) => where.choose(e.target.value)}>
        {where.all.map((address) => (
          <option key={address} value={address}>
            {address}
          </option>
        ))}
      </select>
    </label>
  )
}

/** The three ways the network can be asked to be here: off, on for anyone on the network the machine is on, or on for the person's tailnet alone. */
export type Way = 'off' | 'on' | 'tailscale'
/** How the door stands, as the backend tells the owner's browser, with what was asked of it here and what became of that. */
interface Stands {
  on: boolean
  addresses: string[]
  tailnet?: boolean
  /** Whether the machine It runs on is on a tailnet. Null while its service has not said, as one of an earlier It never does. */
  canTailnet?: boolean | null
  /** Whether It answers every address the machine has, the internet's included, which only `it network internet` on that machine turns on. */
  funnel?: 'off' | 'public' | 'unknown'
  internet?: boolean
  /** Why the internet reaches that machine, in words that finish "This machine …", where it does. */
  exposed?: string | null
  /** What was asked and is not yet answered. When it was asked is the name it goes by. */
  asked?: { to: Way; at: number } | null
  /** What became of the last asking that was answered, and under `asked` which asking that was. */
  answered?: { to: Way; at: number; ok: boolean; why?: string; asked?: number } | null
  /** Where the links agents give are to be. Kept as chosen while It cannot be reached there. */
  link?: LinkWay
  /** Each place the links can be at as the network stands, by the address a link there is at. */
  links?: Partial<Record<LinkWay, string>> & { local: string }
}
/** How long an asking may go untaken before the person is told that It has not taken it. The service looks every second. */
export const UNTAKEN_MS = 8000
/** How long an asking is waited for at all. After that the choice is given back, with how the network stands, and nobody is left looking at a choice they cannot make. */
export const GIVEN_UP_MS = 30_000
/** What is said of an asking that came to nothing, by the service's one word for why. */
const WHY_NOT: Record<string, string> = {
  cannot_listen:
    'It could not listen on the network addresses of the machine It runs on, so the network is left off. Another program may have one of the ports It listens on there.',
  no_tailnet: 'The machine It runs on is on no tailnet, so there is none to keep It to.',
  too_late: 'It was not running to do that. Try again.',
}
/** What a choice of who can reach It does, for what is said where it was not done. */
const CHANGED = { what: 'the network', was: 'changed' }

/**
 * The network as the owner turns it on and off from the site. Nothing is changed by the
 * asking itself: the service that listens takes it up within a second or two, opens its door
 * anew as `it network` has it do, and says what became of it, which is what is shown here.
 */
export function useNetwork() {
  const said = useQuery(api.network.get, {}) as Stands | undefined
  const convex = useConvex()
  /**
   * What was asked here and is not yet over: for which way, when by this browser's clock, and
   * the name the backend gave the asking, once it has. An answer is this asking's only if it
   * names it: with the site open in two tabs, the answer to what the other asked is not taken
   * for the answer to this, and what the other was refused is not said here.
   */
  const [mine, setMine] = useState<{ to: Way; at: number; id: number | null } | null>(null)
  // Looked at again every second while something asked is waited for, for the two waits below, and
  // not otherwise: all of Displays was drawn anew each second. An asking is timed from when this
  // browser made it, by this browser's own clock, and not by the backend's: by a clock that is
  // ahead of the backend's, it would otherwise be waited for as much longer as it is ahead
  const [, look] = useState(0)
  useEffect(() => {
    if (!mine) return
    const t = setInterval(() => look((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [mine])
  /** When the last asking was made here, which is the one a refusal has to be of to be said here. */
  const last = useRef(0)
  /** Why what was last asked here did not come about, in a sentence, until something else is asked. */
  const [failed, setFailed] = useState('')
  // Answering the internet too is none of the three, and none of them is shown chosen while it is so
  const way: Way | 'internet' | undefined = said === undefined ? undefined : !said.on ? 'off' : said.tailnet ? 'tailscale' : said.internet ? 'internet' : 'on'
  useEffect(() => {
    if (!mine || mine.id === null || !said) return
    const answered = said.answered
    // Answered: it is over, and where it did not come about, why is said
    if (answered && answered.asked === mine.id) {
      setMine(null)
      setFailed(answered.ok ? '' : (WHY_NOT[answered.why ?? ''] ?? 'It could not do that. Try again in a moment.'))
    }
    // Another asking took its place before the service came to it, here or in another tab: it
    // is over too, and nothing is said of it. The choice shows how the network stands
    else if ((said.asked && said.asked.at !== mine.id) || (answered && (answered.asked ?? 0) > mine.id)) setMine(null)
  }, [mine, said])
  // Never waited for for ever: an asking that nothing is heard of gives the choice back
  const givenUp = mine !== null && Date.now() - mine.at > GIVEN_UP_MS
  useEffect(() => {
    if (!givenUp) return
    setMine(null)
    setFailed('It has not said what became of that. The choice shows how the network stands now.')
  }, [givenUp])
  const waiting = mine !== null
  const ask = useCallback(
    async (to: Way, first: (loses: string, now: Now) => Promise<boolean>) => {
      if (!said || waiting) return
      // Now or not at all: done once It was back, it would change who can reach It long after the choice was given up on here
      const asks = async (asker?: Asker): Promise<number | null> => {
        const given = (await askNow(convex, api.network.ask, { to }, asker)) as { asked?: number } | null
        return given?.asked ?? null
      }
      // What a browser that came over the network loses with the way it came by is said before it is done: with the
      // network off, kept to the tailnet, and, where It answers the internet too, kept to the network the machine is on
      if ((to !== 'on' || said.internet === true) && said.on && !onThatMachine()) {
        const loses =
          to === 'off'
            ? 'This browser reaches It over the network. With the network off it loses It, and the network is turned on again only at the machine It runs on.'
            : to === 'tailscale'
              ? 'Kept to your tailnet, It answers this browser only if it reached It over the tailnet.'
              : 'Kept to the network the machine It runs on is on, It answers this browser only if it reached It there, and not over the internet. If it did not, it loses It, and the internet is opened to again only at that machine.'
        let id: number | null = null
        const take = async (asker: Asker) => {
          id = await asks(asker)
        }
        if (!(await first(loses, { ...CHANGED, take }))) return
        setFailed('')
        last.current = Date.now()
        setMine({ to, at: last.current, id })
        return
      }
      setFailed('')
      const at = Date.now()
      last.current = at
      setMine({ to, at, id: null })
      asks().then(
        // The name the backend gave it, by which its answer is known
        (id) => setMine((was) => (was && was.at === at ? { ...was, id } : was)),
        (err) => {
          // Refused only after it was given up on and something else was asked: that asking
          // goes on, and what is said is its own
          if (last.current !== at) return
          setMine(null)
          setFailed(notDone(err, CHANGED))
        },
      )
    },
    [convex, said, waiting],
  )
  return {
    /** How it stands now: undefined until the backend has said. */
    way,
    /** Whether the service says enough of itself for the switch to be offered. One of an earlier It does not, and the command is shown instead. */
    offered: said !== undefined && said.canTailnet !== null && said.canTailnet !== undefined,
    canTailnet: said?.canTailnet === true,
    exposed: said?.exposed ?? null,
    funnel: said?.funnel,
    /** Whether It answers the internet too, which the command on the machine It runs on turned on. */
    internet: said?.on === true && said.internet === true,
    // The backend says the address over https whether or not the network is on, and the network's only while it is
    addresses: said?.addresses ?? [],
    /** What is being turned to, while the service has not yet said what became of it. */
    turning: mine ? mine.to : null,
    /** It has gone unanswered for longer than the service takes to look. */
    untaken: mine !== null && Date.now() - mine.at > UNTAKEN_MS,
    /** Why what was asked here did not come about, in a sentence, where it did not. */
    failed,
    ask,
  }
}

const WAYS: Way[] = ['off', 'on', 'tailscale']

/** Which way each arrow goes in a list of ways to choose from. */
const STEPS: Record<string, 1 | -1 | undefined> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }
/**
 * How the keyboard goes through a list of ways to choose from, each of which is done as it is chosen.
 * Left to the browser, an arrow chooses what it comes to, and so opened It to everyone on the network
 * on the way to the tailnet. Here the arrows move and choose nothing, and Space or Enter chooses.
 */
const movesOnly = (e: KeyboardEvent<HTMLFieldSetElement>) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return
  const at = e.target as HTMLInputElement
  const step = STEPS[e.key]
  if (e.key !== 'Enter' && !step) return
  e.preventDefault()
  if (!step) return at.click()
  const ways = [...e.currentTarget.querySelectorAll<HTMLInputElement>('input:not(:disabled)')]
  ways[(ways.indexOf(at) + step + ways.length) % ways.length]?.focus()
}

/**
 * What a person adding a phone over the network the machine is on is told: who else can open
 * the same pairing screen, that shared Wi-Fi often keeps devices from reaching each other, and
 * that the tailnet is the way for a phone, with what it takes where it cannot be chosen yet.
 */
const phoneSaid = ({ internet, canTailnet }: { internet: boolean; canTailnet: boolean }): string =>
  [
    internet
      ? 'Anyone who can reach the machine It runs on, over the internet too, can open It’s pairing screen.'
      : 'Anyone on this network can open It’s pairing screen, and on shared Wi-Fi, such as a venue’s, that is everyone there.',
    'Shared Wi-Fi also often keeps devices from reaching each other, and then the address does not open at all.',
    canTailnet
      ? 'For a phone, choose “My tailnet only”.'
      : 'For a phone, set up Tailscale on the machine It runs on and on the phone. “My tailnet only” can then be chosen.',
  ].join(' ')

/** That, where It answers the network the machine is on or the internet, and nothing where it is kept to the machine or the tailnet. */
export function PhoneNote({ className = 'modal-sub' }: { className?: string }) {
  const net = useNetwork()
  if (net.way !== 'on' && net.way !== 'internet') return null
  return <p className={`${className} pair-phone`}>{phoneSaid(net)}</p>
}

/**
 * The network as three ways to choose from, with what each lets in said under it, and what
 * became of the last choosing. Turned on, It speaks plain http to whatever can reach it. Where
 * It answers the internet too, which only the command turns on, that is said above the three,
 * and none of them is shown chosen.
 */
export function NetworkSwitch() {
  const net = useNetwork()
  // What a browser that came over the network loses is asked about first, in a question named for each choice
  const [askFirst, asking] = useAsk()
  const question: Record<Way, { title: string; act: string }> = {
    off: { title: 'Turn the network off?', act: 'Turn it off' },
    on: { title: 'Keep It to this network?', act: 'Keep It to this network' },
    tailscale: { title: 'Keep It to your tailnet?', act: 'Keep It to your tailnet' },
  }
  // A name of its own for each place the choice is shown. Under one name, the choice in "Add a
  // display" and the one on the page behind it were one group to the browser, which lets only
  // one of a group be chosen: the one in the dialog stood with nothing chosen.
  const group = useId()
  if (net.way === undefined) return null
  const label: Record<Way, string> = {
    off: 'Only the machine It runs on',
    on: 'Anyone on this network',
    tailscale: 'My tailnet only',
  }
  // Tailscale goes on handing It what comes to the address over https, whichever of the three is chosen
  const https = net.addresses.find((address) => address.startsWith('https://'))
  const hint: Record<Way, ReactNode> = {
    off: https ? (
      <>
        Only the machine It runs on can open It, and devices on your tailnet at {https}, until <code>it https off</code> is run on that machine.
      </>
    ) : (
      'Nothing but the machine It runs on can open It.'
    ),
    on: 'Any device on the same Wi-Fi or wired network can open It and its pairing screen, over plain http. On shared Wi-Fi that is everyone there. Not the internet.',
    tailscale: net.canTailnet
      ? 'Only your own devices that are signed in to Tailscale, wherever they are. The choice for a phone.'
      : 'Tailscale was not found on the machine It runs on.',
  }
  const shown = net.turning ?? net.way
  return (
    <div className="net">
      {net.funnel === 'public' && (
        <p className="net-exposure panel-said error" role="status">
          Tailscale Funnel makes It public, even with the network off. Turn off the Funnel in Tailscale to keep It private. These settings do not turn it off.
        </p>
      )}
      {net.funnel === 'unknown' && (
        <p className="net-exposure panel-said error" role="status">
          It could not check Tailscale Funnel. A Funnel can make It public, even with the network off. Check Tailscale on the machine It runs on before relying
          on these settings to keep It private.
        </p>
      )}
      {net.internet && net.turning === null && (
        <p className="net-said error" role="status">
          It answers the internet too, over plain http, because <code>it network internet</code> was run on the machine It runs on
          {net.exposed ? `, and that machine ${net.exposed}` : ''}. Choosing one of these stops that.
        </p>
      )}
      {/* Said to be disabled while it turns, and not made so, which would take the keyboard from the way just chosen. Nothing is asked for meanwhile (`ask`) */}
      <fieldset className="net-ways" aria-disabled={net.turning !== null || undefined} onKeyDown={movesOnly}>
        <legend className="sr-only">Who can reach It</legend>
        {WAYS.map((to) => (
          <label key={to} className="net-way" data-on={shown === to || undefined}>
            <input
              type="radio"
              className="net-radio"
              name={group}
              checked={shown === to}
              disabled={to === 'tailscale' && !net.canTailnet}
              onChange={() => void net.ask(to, (loses, now) => askFirst({ ...question[to], said: loses, danger: to === 'off', now }))}
            />
            <span>
              <b>{label[to]}</b>
              <small>{hint[to]}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {net.turning !== null && (
        <p className="net-said" role="status">
          {net.untaken ? (
            <>
              It has not taken that yet. It looks every second while it is running: if this goes on, run <code>it status</code> on the machine It runs on.
            </>
          ) : net.turning === 'off' ? (
            'Turning the network off…'
          ) : (
            'Turning the network on…'
          )}
        </p>
      )}
      {net.turning === null && net.failed && (
        <p className="net-said error" role="alert">
          {net.failed}
        </p>
      )}
      {asking}
    </div>
  )
}

/**
 * What is shown in place of an address when there is none to give: the network to turn on, or
 * that the machine is on no network. What is waited for appears by itself once there is an
 * address. Where the service says too little of itself for the switch, as one of an earlier It
 * does, the command that turns the network on is shown as before.
 */
export function NoAddress({ where }: { where: Where }) {
  const net = useNetwork()
  if (where.state === 'off')
    return net.offered ? (
      <>
        <p className="modal-lede">Only the machine It runs on can reach It. Choose who else can:</p>
        <NetworkSwitch />
      </>
    ) : (
      <>
        <p className="modal-lede">Only the machine It runs on can reach It. Turn the network on there:</p>
        <Copyable prompt text="it network on" />
      </>
    )
  if (where.state === 'nowhere') return <p className="modal-lede">The network is on, but the machine It runs on has no address on a network just now.</p>
  return null
}

/** Where the links that agents give can be: at this computer's own name, at the machine's name on the tailnet, or at its address on the network. */
export type LinkWay = 'local' | 'tailnet' | 'network'
const LINK_WAYS: LinkWay[] = ['local', 'tailnet', 'network']

/**
 * Where the links agents give are, for the owner to choose. Only a place It can be reached at as
 * the network stands is offered, each with the address a link there is at, so that nobody is
 * given a link that opens nothing. A choice It can no longer be reached at is kept, and is shown
 * as it is, chosen and marked as not reachable now, with what the links use meanwhile: they are
 * at it again once It can be reached there. Shown as this computer's instead, it could not be
 * given up, since choosing what is already chosen asks nothing. Nothing is shown by a backend
 * that says nothing of links, as one of an earlier It does.
 */
export function LinkChoice() {
  const said = useQuery(api.network.get, {}) as Stands | undefined
  const choosing = useMutation(api.network.link)
  const group = useId()
  /** What is being chosen, until the backend has taken it. */
  const [turning, setTurning] = useState<LinkWay | null>(null)
  /** Why what was last chosen here was not taken, in a sentence, until something else is chosen. */
  const [failed, setFailed] = useState('')
  const links = said?.links
  if (!links || !said?.link) return null
  const offered = LINK_WAYS.filter((to) => links[to] !== undefined)
  /** The place chosen, where It cannot be reached at it as the network stands. */
  const unreachable = offered.includes(said.link) ? null : said.link
  const ways = LINK_WAYS.filter((to) => offered.includes(to) || to === unreachable)
  const shown = turning ?? said.link
  const choose = (to: LinkWay) => {
    if (turning) return
    setFailed('')
    setTurning(to)
    orWaits(choosing({ to })).then(
      () => setTurning(null),
      (err) => {
        setTurning(null)
        setFailed(refusal(err).message)
      },
    )
  }
  const label: Record<LinkWay, string> = {
    local: 'The machine It runs on',
    tailnet: 'My tailnet',
    network: 'This network',
  }
  const hint: Record<LinkWay, string> = {
    local: 'Opens only on the machine It runs on. An agent on a machine that joined gives the address that machine reaches It at.',
    tailnet: 'Opens on your own devices that are signed in to Tailscale.',
    network: said.internet ? 'Opens wherever that address can be reached from.' : 'Opens on other devices on the same network.',
  }
  return (
    <div className="net">
      <fieldset className="link-ways" aria-disabled={turning !== null || undefined} onKeyDown={movesOnly}>
        <legend className="sr-only">Where the links agents give are</legend>
        {ways.map((to) => (
          <label key={to} className="link-way" data-on={shown === to || undefined}>
            <input
              type="radio"
              className="net-radio"
              name={group}
              checked={shown === to}
              // Chosen already, and not to be chosen again until It can be reached there
              disabled={to === unreachable}
              onChange={() => choose(to)}
            />
            <span>
              <b>
                {label[to]}
                {to === unreachable && <span className="chip quiet">Not reachable now</span>}
              </b>
              {links[to] && <small className="mono">{links[to]}</small>}
              <small>
                {to === unreachable
                  ? 'It cannot be reached there as the network stands, so until it can, links are at the machine It runs on. Choose that to keep them there.'
                  : hint[to]}
              </small>
            </span>
          </label>
        ))}
      </fieldset>
      {ways.length === 1 && <p className="net-said">Another place is offered here once another device can reach It.</p>}
      {failed && (
        <p className="net-said error" role="alert">
          {failed}
        </p>
      )}
    </div>
  )
}

/** How long a code to pair or to join with lasts when the backend does not say. */
const CODE_MS = 10 * 60_000

/**
 * The code that "Add a display" and "Add a machine" give, asked for with `invite`. It is made as
 * the dialog opens, since opening it is the asking. `there` are the displays or the machines there
 * are: one that was not there when the code was made is what the code let in, and the code, which
 * works once, is shown no longer. (Or another let in by another code meanwhile, which the person
 * would be as glad to hear of.)
 */
export function useCode<T extends { id: string }>(invite: () => Promise<{ code: string; expiresAt?: number }>, there: T[]) {
  const [made, setMade] = useState<{ code: string; expiresAt: number } | null>(null)
  const before = useRef<Set<string> | null>(null)
  if (made && before.current === null) before.current = new Set(there.map((x) => x.id))
  const [error, setError] = useState('')
  const now = useNow(5_000)
  const asking = useRef(invite)
  asking.current = invite
  /** Whether one is being made. Each is as good as the last for as long as it lasts, so another is not asked for meanwhile, however often that is pressed. */
  const [making, setMaking] = useState(false)
  const going = useRef(false)
  const make = useCallback(async () => {
    if (going.current) return
    going.current = true
    setMaking(true)
    setError('')
    try {
      const r = await asking.current()
      setMade({ code: r.code, expiresAt: typeof r.expiresAt === 'number' ? r.expiresAt : serverNow() + CODE_MS })
    } catch (err) {
      setError(refusal(err).message)
    } finally {
      going.current = false
      setMaking(false)
    }
  }, [])
  // It is asked for only once It is there, so that a dialog closed again while it was away leaves no
  // code to be made that nobody is shown
  const connected = useConnected()
  const unreachable = useUnreachable()
  const asked = useRef(false)
  /** Whether it is asked for again, by the person, and not as the dialog opened. */
  const [again, setAgain] = useState(false)
  useEffect(() => {
    if (asked.current || !connected) return
    asked.current = true
    void make()
  }, [make, connected])
  const makeAgain = useCallback(() => {
    setAgain(true)
    void make()
  }, [make])
  const letIn = before.current ? there.find((x) => !before.current!.has(x.id)) : undefined
  const ranOut = made !== null && made.expiresAt <= now
  return {
    /** The code, while it can still be used. */
    code: made && !ranOut && !letIn ? made.code : null,
    /** The display or the machine it let in, once it has. */
    letIn,
    ranOut,
    /** Whether any code was made: what closes the dialog is then Done, and before then Close. */
    any: made !== null,
    error,
    making,
    again,
    makeAgain,
    /** Whether It is there to make one now, and whether it has been away long enough to be said so. */
    connected,
    unreachable,
  }
}

/** Said where a code is given while It has as many as it keeps of what the code lets in: what is let in with it is refused until one of them goes. */
export function Full({ children }: { children: string }) {
  return (
    <p className="modal-lede error" role="status">
      {children}
    </p>
  )
}

/** What stands in a code's place while there is none to use: that it is being made, or that it has run out or was refused, with the button that asks for another. */
export function NoCode({ of }: { of: Pick<ReturnType<typeof useCode>, 'ranOut' | 'error' | 'making' | 'again' | 'makeAgain' | 'connected' | 'unreachable'> }) {
  const being = <p className="modal-lede">{of.unreachable ? CODE_WAITS : 'Making a code…'}</p>
  if (!of.ranOut && !of.error && !of.again) return being
  // Refused, it can be asked for again from here, and the dialog is not left with nothing to do in it.
  // The button keeps the keyboard while another is made, as it is the one to press if that is refused too
  return (
    <>
      {of.making ? being : of.ranOut && <p className="modal-lede">That code has run out.{of.unreachable && ` ${NO_CODE_NOW}`}</p>}
      <button type="button" className="primary" disabled={!of.connected} aria-disabled={of.making || undefined} onClick={() => of.making || of.makeAgain()}>
        {of.ranOut ? 'Make another' : 'Try again'}
      </button>
    </>
  )
}
