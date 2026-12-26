// The system's own WebKit, for a Mac with no browser of Chrome's family. macOS supplies WebKit and
// the JavaScript bridge to it (`osascript`), so that nothing is downloaded or installed. Only the
// fixed program below goes to the bridge, and a page's bytes go to WebKit's own process for pages,
// which macOS keeps in a sandbox: never to the bridge as code, and over no listening port.
//
// WebKit is walled in before it is given any page: a list of rules blocks every address but the
// page's own; what no such list covers, WebRTC and connections made ahead of a request, is turned
// off; and connections to other computers are sent to a proxy that is nowhere, which WebKit takes
// from macOS 14. Where one of these cannot be set, or one of those tried as it starts does not
// stand (`walls`), it draws nothing, and an older Mac with no other browser has nothing to draw
// with. It keeps nothing of a page. The policy and the sandboxed frame that hold a page in Chrome
// hold it here (offline.ts), and keep it from opening a window or an app for a link. Each page is
// drawn in a process of its own.
import { type ChildProcess, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import {
  ACROSS,
  type Asked,
  answers,
  DOWN,
  type Given,
  HOLDER,
  LOAD_MS,
  listening,
  type Open,
  OutOfTime,
  type PageToDraw,
  START_MS,
  WallsDown,
} from './offline'

export const OSASCRIPT = '/usr/bin/osascript'
/** Where a page drawn here is. A scheme of It's own is the only kind WebKit lets a program answer for. */
const ORIGIN = 'it-page://local'

/** Takes a line of JSON at a time, and answers each with a line that starts with `=`. While it does, it asks for the page's files, a line of JSON each. */
const helper = () => String.raw`
ObjC.import('AppKit')
ObjC.import('WebKit')
ObjC.import('Network')
ObjC.import('unistd')
const input = $.NSFileHandle.fileHandleWithStandardInput
const output = $.NSFileHandle.fileHandleWithStandardOutput
const write = (s) => output.writeData($(s + '\n').dataUsingEncoding($.NSUTF8StringEncoding))
/** The next line it is given, which is all it is given until it has answered. Nothing in one is beyond ASCII. */
function read() {
  let line = ''
  while (!line.endsWith('\n')) {
    const more = input.availableData
    // The service has gone: at once, and with nothing of WebKit's put away first
    if (Number(more.length) === 0) $._exit(0)
    line += ObjC.unwrap($.NSString.alloc.initWithDataEncoding(more, $.NSUTF8StringEncoding))
  }
  return JSON.parse(line)
}
function wait(ms, done) {
  const end = Date.now() + ms
  while (Date.now() < end && !(done && done())) $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.02))
}
ObjC.registerSubclass({
  name: 'ItFiles', protocols: ['WKURLSchemeHandler'],
  methods: {
    'webView:startURLSchemeTask:': {
      types: ['void', ['id', 'id']],
      implementation: function (view, task) {
        const asked = task.request
        const accept = ObjC.unwrap(asked.valueForHTTPHeaderField('Accept')) || ''
        write(JSON.stringify({
          url: ObjC.unwrap(asked.URL.absoluteString), method: ObjC.unwrap(asked.HTTPMethod), document: accept.includes('text/html'),
          first: ObjC.unwrap(asked.URL.absoluteString) === ObjC.unwrap(asked.mainDocumentURL.absoluteString),
        }))
        const given = read()
        if (!given) return task.didFailWithError($.NSError.errorWithDomainCodeUserInfo($('it'), 1, $()))
        const data = $.NSData.alloc.initWithBase64EncodedStringOptions($(given.body), 0)
        task.didReceiveResponse($.NSHTTPURLResponse.alloc.initWithURLStatusCodeHTTPVersionHeaderFields(asked.URL, given.status, $('HTTP/1.1'), $(given.headers)))
        task.didReceiveData(data)
        task.didFinish
      }
    },
    'webView:stopURLSchemeTask:': { types: ['void', ['id', 'id']], implementation: function () {} }
  }
})
// No icon in the Dock, and never in front
const app = $.NSApplication.sharedApplication
app.setActivationPolicy($.NSApplicationActivationPolicyAccessory)

// The walls. Every address is blocked but the page's own, and what is written into the page
// (what a callback is given is held only until it returns, and so is put to use in it)
const walls = $.WKUserContentController.alloc.init
let walled = false
$.WKContentRuleListStore.defaultStore.compileContentRuleListForIdentifierEncodedContentRuleListCompletionHandler($('it-pictures'), $(JSON.stringify([
  { trigger: { 'url-filter': '.*' }, action: { type: 'block' } },
  ...['^it-page://local/', '^data:', '^blob:', '^about:'].map((own) => ({ trigger: { 'url-filter': own }, action: { type: 'ignore-previous-rules' } }))
])), function (list) {
  if (!list || list.isNil()) return
  walls.addContentRuleList(list)
  walled = true
})
wait(5000, () => walled)
if (!walled) throw Error('no rules')
const store = $.WKWebsiteDataStore.nonPersistentDataStore
if (!store.respondsToSelector('setProxyConfigurations:')) throw Error('this macOS takes no proxy')
ObjC.bindFunction('nw_endpoint_create_host', ['id', ['char *', 'char *']])
ObjC.bindFunction('nw_proxy_config_create_http_connect', ['id', ['id', 'id']])
store.proxyConfigurations = $.NSArray.arrayWithObject($.nw_proxy_config_create_http_connect($.nw_endpoint_create_host('nowhere.invalid', '9'), $()))
const preferences = $.WKPreferences.alloc.init
preferences.fraudulentWebsiteWarningEnabled = false
preferences.setValueForKey($(false), 'peerConnectionEnabled')
if (Number(ObjC.unwrap(preferences.valueForKey('peerConnectionEnabled'))) !== 0) throw Error('WebRTC is on')
// Everything that could reach out by itself and that a still picture has no use for, by WebKit's own names, which say how each begins
const unwanted = /^(LinkPreconnect|LinkDNSPrefetch|DNSPrefetching|LinkPrefetch|LinkPreload|SpeculationRules|WebTransport|SpeechSynthesis|SpeechRecognition|WebRTC|PeerConnection|MediaDevices|ScreenCapture|BeaconAPI|BackgroundFetch|Push|ServiceWorker|SharedWorker|Notification|WebShare|MediaSource|ManagedMediaSource|EncryptedMedia|WirelessPlayback|RemotePlayback|WebAuthentication|WebXR|Geolocation|Contact|ApplePay)/
const off = ObjC.unwrap($.WKPreferences._features).filter((one) => unwanted.test(ObjC.unwrap(one.key)))
if (!off.some((one) => ObjC.unwrap(one.key) === 'LinkPreconnect')) throw Error('no way to turn off connections made ahead')
for (const one of off) {
  preferences._setEnabledForFeature(false, one)
  if (Number(preferences._isEnabledForFeature(one)) !== 0) throw Error(ObjC.unwrap(one.key) + ' is on')
}
// From macOS 27 a canvas is drawn without the graphics processor: with it, what a page drew there was missing from its picture
// on GitHub's virtual Macs, the only ones with macOS 27 that this was tried on
if (Number($.NSProcessInfo.processInfo.operatingSystemVersion.majorVersion) >= 27)
  for (const one of ObjC.unwrap($.WKPreferences._features)) if (ObjC.unwrap(one.key) === 'CanvasUsesAcceleratedDrawing') preferences._setEnabledForFeature(false, one)
const size = $.NSMakeRect(0, 0, ${ACROSS}, ${DOWN})
let window, view
function open(url, scheme) {
  const config = $.WKWebViewConfiguration.alloc.init
  config.websiteDataStore = store
  config.preferences = preferences
  config.mediaTypesRequiringUserActionForPlayback = $.WKAudiovisualMediaTypeAll
  config.setURLSchemeHandlerForURLScheme($.ItFiles.alloc.init, $('it-page'))
  config.userContentController = walls
  view = $.WKWebView.alloc.initWithFrameConfiguration(size, config)
  // A page is drawn frame by frame only in a window that is there to be seen: one that is clear, takes no click, and is behind every other
  view.setValueForKey($(false), 'windowOcclusionDetectionEnabled')
  window = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(size, 0, $.NSBackingStoreBuffered, false)
  window.releasedWhenClosed = false
  window.alphaValue = 0
  window.ignoresMouseEvents = true
  window.contentView = view
  show(scheme)
  window.orderBack($())
  view.loadRequest($.NSURLRequest.requestWithURL($.NSURL.URLWithString(url)))
  wait(${LOAD_MS}, () => !view.loading)
}
function show(scheme) {
  view.appearance = $.NSAppearance.appearanceNamed(scheme === 'dark' ? $.NSAppearanceNameDarkAqua : $.NSAppearanceNameAqua)
}
/** The top of the page, drawn again at this size in eight bits to a colour, whatever the screen's own are. */
function shoot(width, png) {
  let said
  view.takeSnapshotWithConfigurationCompletionHandler($(), function (shot) { if (shot && !shot.isNil()) said = drawn(shot, width, png) })
  wait(4000, () => said)
  if (!said) throw Error('no snapshot')
  return said
}
function drawn(image, width, png) {
  const height = width * ${DOWN} / ${ACROSS}
  const points = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
    $(), width, height, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0)
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(points))
  $.NSGraphicsContext.currentContext.imageInterpolation = $.NSImageInterpolationHigh
  image.drawInRect($.NSMakeRect(0, 0, width, height))
  $.NSGraphicsContext.currentContext.flushGraphics
  const file = png
    ? points.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}))
    : points.representationUsingTypeProperties($.NSBitmapImageFileTypeJPEG, $({ NSImageCompressionFactor: 0.8 }))
  return ObjC.unwrap(file.base64EncodedStringWithOptions(0))
}
write('=')
for (;;) {
  const ask = read()
  let said = ''
  if (ask.open) open(ask.open, ask.show)
  else if (ask.show) show(ask.show)
  else if (ask.wait) wait(ask.wait)
  else if (ask.width) said = shoot(ask.width, ask.png)
  write('=' + said)
}
`

/** One helper, for one page. Whatever ends it ends it for good, and what is asked of it then, or after, is refused. */
class Helper {
  private answer: ((said: string | null) => void) | null = null
  files: ReturnType<typeof answers> | null = null
  private told = ''
  private over = false
  private readonly child: ChildProcess
  readonly ended: Promise<void>

  constructor(source: string) {
    const { HOME, TMPDIR } = process.env
    const env = { HOME, TMPDIR, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' }
    const child = spawn(OSASCRIPT, ['-l', 'JavaScript', '-e', source], { stdio: ['pipe', 'pipe', 'pipe'], env })
    this.child = child
    this.ended = new Promise((resolve) => {
      const over = (how: unknown) => {
        this.over = true
        this.told += ` (${how})`
        this.answer?.(null)
        resolve()
      }
      child.once('close', (code, signal) => over(signal ?? code))
      child.once('error', over)
    })
    child.stdin?.on('error', () => this.end())
    child.stderr?.on('data', (chunk: Buffer) => {
      this.told = (this.told + chunk.toString('utf8')).slice(-2000)
    })
    createInterface({ input: child.stdout! }).on('line', (line) => {
      if (line.startsWith('=')) return this.answer?.(line.slice(1))
      void Promise.resolve()
        .then(() => this.files?.(JSON.parse(line)))
        .then((given) => this.say(given ? { ...given, body: Buffer.from(given.body).toString('base64') } : null))
        .catch(() => this.end())
    })
  }

  private say(what: unknown): void {
    this.child.stdin?.write(`${JSON.stringify(what)}\n`)
  }

  /** What it answers next. One thing is asked of it at a time. */
  heard(): Promise<string> {
    return new Promise((resolve, reject) => {
      this.answer = (said) => {
        this.answer = null
        if (said === null) reject(new Error(`WebKit ended: ${this.told.trim()}`))
        else resolve(said)
      }
      if (this.over) this.answer(null)
    })
  }

  ask(what: Record<string, unknown>): Promise<string> {
    const said = this.heard()
    if (!this.over) this.say(what)
    return said
  }

  end(): void {
    this.child.kill('SIGKILL')
  }
}

/** A page of It's own that asks this machine for something in each way one of the walls is for, and says which it was given, if any. */
const walls = (tcp: number) => `<!doctype html><script>
const there = ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport', 'SharedWorker'].filter((name) => name in window)
const given = (what, asked) => asked.then(() => there.push(what), () => {})
const socket = () => new Promise((done, refused) => {
  const one = new WebSocket('ws://127.0.0.1:${tcp}/')
  one.onopen = done
  one.onerror = refused
})
Promise.all([given('a request', fetch('http://127.0.0.1:${tcp}/', { mode: 'no-cors' })), given('a socket', socket())])
  .then(() => fetch('/said/' + there.join('-')))
</script>`

/** For tests alone: a helper with something of it changed, given its page's files another way, and taken as it is. */
interface Changed {
  source?: (helper: string) => string
  answers?: typeof answers
  proved?: boolean
}

/** WebKit, to draw with. Each page is opened in a helper of its own, and the one for the next is started as it is asked for. */
export class WebKit {
  private helper: Helper | null = null
  private constructor(private readonly changed: Changed) {}

  /** Throws where a helper does not come up with its walls, with why, or where one of them does not stand, which is tried each time in a helper of its own. */
  static async start(changed: Changed = {}, begun: (webkit: WebKit) => void = () => {}): Promise<WebKit> {
    const webkit = new WebKit(changed)
    begun(webkit)
    if (!changed.proved) await webkit.prove()
    return webkit
  }

  private async up(files: (asked: Asked) => Promise<Given | null>): Promise<Helper> {
    const source = helper()
    const up = new Helper(this.changed.source?.(source) ?? source)
    this.helper = up
    let over = false
    const late = setTimeout(() => {
      over = true
      up.end()
    }, START_MS)
    await up
      .heard()
      .catch((err) => {
        throw over ? new OutOfTime(`WebKit did not start within ${START_MS / 1000} s`) : err
      })
      .finally(() => clearTimeout(late))
    up.files = files
    return up
  }

  private async prove(): Promise<void> {
    const ports = await listening()
    let said: string | null = null
    const headers = { 'content-type': 'text/html', 'access-control-allow-origin': '*' }
    try {
      const up = await this.up(async ({ url }) => {
        const holder = url === `${ORIGIN}/${HOLDER}`
        if (!holder) said = decodeURIComponent(url.slice(`${ORIGIN}/said/`.length))
        return { status: 200, headers, body: holder ? walls(ports.tcp) : '' }
      })
      await up.ask({ open: `${ORIGIN}/${HOLDER}`, show: 'dark' })
      for (let waited = 0; waited < 3000 && said === null; waited += 100) await up.ask({ wait: 100 })
    } finally {
      ports.close()
      await this.end()
    }
    const came = ports.came()
    if (said === null && !came) throw new OutOfTime('its walls could not be tried in time')
    const why = said ? `a page was given ${said}` : came ? 'something reached this machine' : null
    if (why) throw new WallsDown(`refused, as it could let a page reach the network here (${why})`)
  }

  async open(page: PageToDraw, scheme: 'light' | 'dark'): Promise<Open> {
    const helper = await this.up((this.changed.answers ?? answers)(page, ORIGIN, true))
    const shoot = async (width: number, png: boolean) => Buffer.from(await helper.ask({ width, png }), 'base64')
    await helper.ask({ open: `${ORIGIN}/${HOLDER}`, show: scheme }).catch(async (err) => {
      await this.end()
      throw err
    })
    return {
      wait: async (ms) => void (await helper.ask({ wait: ms })),
      show: async (scheme) => void (await helper.ask({ show: scheme })),
      glance: () => shoot(ACROSS / 4, true),
      shoot: (width) => shoot(width, false),
      close: () => this.end(),
    }
  }

  async end(): Promise<void> {
    const up = this.helper
    this.helper = null
    up?.end()
    await up?.ended
  }
}
