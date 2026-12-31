// Where another device on the same network reaches this machine: the addresses It's site is
// opened at once the network is on. They are read from the system's own list of this machine's
// interfaces. The one most likely to work comes first, and the ones no other device could use
// are left out.
import { readFileSync } from 'node:fs'
import os from 'node:os'
import { inTailnet, tailnetName } from './tailnet'

/** An address of this machine as the system lists it, under the name of the interface it is on. */
type Listed = Pick<os.NetworkInterfaceInfo, 'address' | 'family' | 'internal'> & { scopeid?: number }
type Interfaces = NodeJS.Dict<Listed[]>

/** How long the service goes by a list of this machine's interfaces that it read before. */
const CARDS_KEPT_MS = 5000
let cards: { at: number; list: Interfaces } | undefined
/**
 * This machine's interfaces as the system lists them, by a reading that is up to `kept`
 * milliseconds old. The service looks at how it stands once a second for as long as it runs,
 * and on Windows one reading takes milliseconds, in which it does nothing else. So what it says
 * of itself may be this old: at which addresses it is reached, whether this machine is on a
 * tailnet, and whether the internet reaches it. Where its door listens goes by no reading but
 * its own at that moment, which it asks for with 0 and which is then kept for the rest.
 */
export function networkCards(kept = CARDS_KEPT_MS): Interfaces {
  if (!cards || performance.now() - cards.at >= kept) cards = { at: performance.now(), list: os.networkInterfaces() }
  return cards.list
}

/**
 * Interfaces that join this machine to containers and virtual machines of its own, by the names
 * each system and each such program gives them. What is on the other side of one is inside this
 * machine, and no screen on the person's network reaches it there. Of the switches Windows makes
 * for its virtual machines, these are the ones that Windows, its Linux and Docker make and name
 * themselves, which all stay inside the machine.
 */
export const BRIDGE =
  /^(docker\d|br-[0-9a-f]{12}$|veth(?!ernet)|virbr|vboxnet|vmnet|lxcbr|lxdbr|cni|flannel|cali|podman|bridge\d{3}|vethernet \((default switch|wsl|nat|dockernat)\b|virtualbox host-only|vmware network adapter)/i
/** Interfaces that are one end of a private tunnel. A device on the same tunnel reaches this machine by them, and a screen on the home network does not. */
const TUNNEL = /^(tun|tap|utun|wg|tailscale|ppp|zt|ipsec|nordlynx)|vpn|wireguard|tailscale|zerotier/i
/**
 * Any other switch of Windows's virtual machines, under whatever name the person gave it. One
 * that joins them to the network itself takes the address of the adapter it is made on, which
 * is then the only address the machine has there, and one that does not is inside the machine.
 * The name does not say which, so its addresses are given after those of any other adapter.
 */
const SWITCH = /^vethernet \(/i

/**
 * Whether an address is one that only a private network, one link or this machine itself can
 * send from or arrive at: under IPv4 the ranges kept for private networks (10/8, 172.16/12 and
 * 192.168/16), the range carriers and tailnets use (100.64/10), an address a machine gives itself
 * (169.254/16) and loopback, and under IPv6 a private network's own addresses (fc00::/7), an
 * address of one link (fe80::/10) and loopback. With the network on for the network the machine
 * is on, the door answers only at such addresses, and only callers that have one. An address
 * under IPv4 that arrives written as IPv6 is read as what it is, and anything that cannot be
 * read is taken for one of the internet's.
 */
export function isPrivate(address: string): boolean {
  const plain = address
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .split('%')[0]!
  const four = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(plain)
  if (four) {
    const [first, second] = [Number(four[1]), Number(four[2])]
    return (
      first === 127 ||
      first === 10 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) ||
      (first === 100 && second >= 64 && second <= 127) ||
      (first === 169 && second === 254)
    )
  }
  // The first group is written whole for either range: `fc::1` is 00fc::1, which is the internet's
  return plain === '::1' || /^f[cd][0-9a-f]{2}:/.test(plain) || /^fe[89ab][0-9a-f]:/.test(plain)
}

/**
 * Where the door listens with the network on for the network this machine is on: each of the
 * machine's own addresses that is private (`isPrivate`), and none of the internet's, so that a
 * device that asks at one of those is refused by the system before the door hears of it. A
 * browser that was given several addresses for the machine's name then goes on to the next, as
 * it does for a name looked up on the home network that has an address of the internet's too.
 * Loopback is not among them, since the door listens there whatever the network. An address of
 * one link is written with the link it is on, by its name, or on Windows by its number, which is
 * how each system takes it; one on a bridge to the machine's own containers is left out, since
 * a machine may have dozens of those, one for each container, and no screen is behind any.
 */
export function listenAt(interfaces: Interfaces = os.networkInterfaces(), windows = process.platform === 'win32'): string[] {
  const found = new Set<string>()
  for (const [name, addresses] of Object.entries(interfaces))
    for (const a of addresses ?? []) {
      if (a.internal) continue
      const address = a.address.split('%')[0]!.toLowerCase()
      if (!isPrivate(address) || address === '::1' || address.startsWith('127.')) continue
      if (a.family === 'IPv6' && /^fe[89ab]/.test(address)) {
        if (BRIDGE.test(name)) continue
        const link = windows ? a.scopeid : name
        if (link === undefined || link === '' || link === 0) continue
        found.add(`${address}%${link}`)
      } else found.add(address)
    }
  return [...found].sort()
}

/** How likely an address is to be the one a screen on the home network can open: the lower the likelier, and nothing for one that no other device can use. */
function rank(name: string, a: Listed): number | undefined {
  if (a.internal || BRIDGE.test(name)) return undefined
  const tunnel = TUNNEL.test(name) || SWITCH.test(name)
  if (a.family === 'IPv4') {
    const [first = 0, second = 0] = a.address.split('.').map(Number)
    if (first === 127 || first === 0) return undefined
    // An address a machine gives itself when nothing on the network gave it one
    if (first === 169 && second === 254) return 3
    if (tunnel) return 2
    const home = first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168)
    return home ? 0 : 1
  }
  const address = a.address.toLowerCase()
  // An address that means something on one link only is written with the link's name on this machine, which no other device knows
  if (address === '::1' || address === '::' || /^fe[89ab]/.test(address) || address.startsWith('ff')) return undefined
  if (tunnel) return 6
  return /^f[cd]/.test(address) ? 4 : 5
}

/**
 * An address of this machine that anyone on the internet can ask: one under IPv4 that is in
 * none of the ranges kept for private networks, for one machine or one link, or for carriers.
 * A rented server has one, and a computer behind a home router has none. With one, "the network"
 * that It can be opened to is the internet, which whoever turns the network on has to be told.
 */
export function publicAddress(interfaces: Interfaces = os.networkInterfaces()): string | undefined {
  for (const [name, addresses] of Object.entries(interfaces))
    for (const a of addresses ?? []) {
      if (a.internal || a.family !== 'IPv4' || BRIDGE.test(name)) continue
      const [first = 0, second = 0, third = 0] = a.address.split('.').map(Number)
      const kept =
        first === 0 ||
        first === 10 ||
        first === 127 ||
        first >= 224 ||
        (first === 100 && second >= 64 && second <= 127) ||
        (first === 169 && second === 254) ||
        (first === 172 && second >= 16 && second <= 31) ||
        (first === 192 && second === 168) ||
        (first === 192 && second === 0 && third === 0) ||
        (first === 198 && (second === 18 || second === 19))
      if (!kept) return a.address
    }
  return undefined
}

/**
 * An address of this machine under IPv6 that is one of the internet's own (2000::/3), and not
 * one kept for a private network, one link or one machine. A rented server has one, and so
 * has many a computer at home: there, whether the internet reaches it is the router's doing.
 */
export function publicAddress6(interfaces: Interfaces = os.networkInterfaces()): string | undefined {
  for (const [name, addresses] of Object.entries(interfaces))
    for (const a of addresses ?? []) {
      if (a.internal || a.family !== 'IPv6' || BRIDGE.test(name)) continue
      if (/^[23][0-9a-f]{3}:/i.test(a.address)) return a.address
    }
  return undefined
}

/**
 * Whose machine this is, where it says of itself that it is rented from one of the companies
 * that rent servers: such a machine is on the internet by an address that is not written on it
 * anywhere, and all it shows is an address of a private network. Read from what the machine's
 * firmware says of its maker, on Linux, and nothing where that says nothing.
 */
export function rentedFrom(read: (file: string) => string = (file) => readFileSync(file, 'utf8')): string | undefined {
  if (process.platform !== 'linux') return undefined
  const said = ['sys_vendor', 'product_name', 'chassis_vendor', 'bios_vendor', 'chassis_asset_tag']
    .map((name) => {
      try {
        return read(`/sys/class/dmi/id/${name}`).trim()
      } catch {
        return ''
      }
    })
    .join('\n')
  const known: [RegExp, string][] = [
    [/amazon ec2|^amazon/im, 'Amazon'],
    [/google compute engine|^google$/im, 'Google Cloud'],
    [/7783-7084-3265-9085-8269-3286-77|^microsoft corporation[\s\S]*virtual machine/im, 'Microsoft Azure'],
    [/digitalocean/i, 'DigitalOcean'],
    [/hetzner/i, 'Hetzner'],
    [/vultr/i, 'Vultr'],
    [/linode|akamai/i, 'Linode'],
    [/ovh/i, 'OVH'],
    [/scaleway/i, 'Scaleway'],
    [/oraclecloud/i, 'Oracle Cloud'],
    [/alibaba cloud/i, 'Alibaba Cloud'],
    [/upcloud/i, 'UpCloud'],
  ]
  return known.find(([like]) => like.test(said))?.[1]
}

/**
 * Why turning the network on would open It to the internet on this machine, in words that
 * finish "This machine …", and nothing where there is no sign that it would. Whoever turns the
 * network on is told, and nobody is led to it by pressing Enter.
 */
export function onTheInternet(
  interfaces: Interfaces = os.networkInterfaces(),
  rented: string | undefined = rentedFrom(),
): { address?: string; why: string } | undefined {
  const four = publicAddress(interfaces)
  if (four) return { address: four, why: `has a public address (${four})` }
  if (rented) return { why: `is a server rented from ${rented}, which the internet reaches by an address of its own` }
  const six = publicAddress6(interfaces)
  if (six) return { address: six, why: `has an address the internet can reach unless a router or a firewall in between stops it (${six})` }
  return undefined
}

/** The most addresses that are listed. A machine may have a dozen under IPv6, each as good as the next. */
const MOST = 8

/**
 * The addresses at which another device on the same network can open the site, as whole
 * addresses with the port, the one most likely to work first: an address of the home network,
 * then any other under IPv4, then those of a tunnel, then IPv6. Loopback, addresses that mean
 * something on one link only, and the bridges to this machine's own containers and virtual
 * machines are left out, and so are the internet's own addresses, at which the door does not
 * listen, unless `internet` says that It answers the internet too. With `tailnet`, It answers
 * the person's tailnet alone: the machine's name there comes first, where it is known, and then
 * its addresses there, and nothing else.
 */
export function reachable(
  port: number,
  interfaces: Interfaces = os.networkInterfaces(),
  tailnet = false,
  named: () => string | undefined = tailnetName,
  internet = false,
): string[] {
  const found: { at: string; rank: number }[] = []
  // On a tailnet the machine has a name there, which goes on working when its addresses change
  const name = tailnet ? named() : undefined
  if (name) found.push({ at: `http://${name}:${port}`, rank: -1 })
  for (const [name, addresses] of Object.entries(interfaces))
    for (const a of addresses ?? []) {
      // Kept to the tailnet, only its addresses there are ones another device can use
      const ranked = tailnet
        ? a.internal || !inTailnet(a.address)
          ? undefined
          : a.family === 'IPv4'
            ? 0
            : 1
        : internet || isPrivate(a.address)
          ? rank(name, a)
          : undefined
      if (ranked === undefined) continue
      // The address as a browser writes it, and always with its port. A browser leaves port 80
      // out of an address, and the backend keeps for the pairing screen only an address that
      // has its port, so one written without it would be dropped there without a word
      let at: string
      try {
        at = `http://${new URL(`http://${a.family === 'IPv6' ? `[${a.address.split('%')[0]}]` : a.address}:${port}`).hostname}:${port}`
      } catch {
        continue
      }
      if (!found.some((f) => f.at === at)) found.push({ at, rank: ranked })
    }
  // Within one kind they stay in the order the system lists its interfaces
  return found
    .map((f, n) => ({ ...f, n }))
    .sort((a, b) => a.rank - b.rank || a.n - b.n)
    .slice(0, MOST)
    .map((f) => f.at)
}
