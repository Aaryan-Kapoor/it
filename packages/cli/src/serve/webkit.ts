// The system's own WebKit, for a Mac with no browser of Chrome's family. macOS supplies WebKit and
// the JavaScript bridge to it (`osascript`), so that nothing is downloaded or installed. Only the
// fixed program below goes to the bridge, and a page's bytes go to WebKit's own process for pages,
// which macOS keeps in a sandbox: never to the bridge as code, and over no listening port.
//
// WebKit is walled in before it is given any page: a list of rules blocks every address but the
// page's own; what no such list covers, WebRTC and connections made ahead of a request, is turned
// off; and every connection is sent to a proxy that is nowhere, which WebKit takes from macOS 14.
// Where one of these walls cannot be put up it draws nothing, and an older Mac with no other
// browser has nothing to draw with. It keeps nothing of a page. The policy and the sandboxed frame
// that hold a page in Chrome hold it here (offline.ts), and keep it from opening a window or an app
// for a link. Each page is drawn in a process of its own.
import { type ChildProcess, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { ACROSS, answers, DOWN, HOLDER, LOAD_MS, type Open, type PageToDraw } from './offline'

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
const ahead = ObjC.unwrap($.WKPreferences._features).filter((one) => ObjC.unwrap(one.key).startsWith('LinkPreconnect'))
if (!ahead.length) throw Error('no way to turn off connections made ahead')
for (const one of ahead) {
  preferences._setEnabledForFeature(false, one)
  if (preferences._isEnabledForFeature(one)) throw Error('connections are made ahead')
}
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

/** How long the helper has to come up, its walls with it. */
const UP_MS = 15_000

/** One helper, for one page. Whatever ends it ends it for good, and what is asked of it then, or after, is refused. */
class Helper {
  private answer: ((said: string | null) => void) | null = null
  files: ReturnType<typeof answers> | null = null
  private told = ''
  private over = false
  private readonly child: ChildProcess
  readonly ended: Promise<void>

  constructor() {
    const { HOME, TMPDIR } = process.env
    const env = { HOME, TMPDIR, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' }
    const child = spawn(OSASCRIPT, ['-l', 'JavaScript', '-e', helper()], { stdio: ['pipe', 'pipe', 'pipe'], env })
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
        if (said === null) reject(new Error(`WebKit ended: ${this.told.trim().slice(0, 300)}`))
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

/** WebKit, to draw with. Each page is opened in a helper of its own, and the one for the next is started as it is asked for. */
export class WebKit {
  private constructor(private helper: Helper | null) {}

  /** Throws where a helper does not come up with its walls, with why. */
  static async start(): Promise<WebKit> {
    return new WebKit(await WebKit.up())
  }

  private static async up(): Promise<Helper> {
    const helper = new Helper()
    const late = setTimeout(() => helper.end(), UP_MS)
    await helper.heard().finally(() => clearTimeout(late))
    return helper
  }

  async open(page: PageToDraw, scheme: 'light' | 'dark'): Promise<Open> {
    const helper = this.helper ?? (await WebKit.up())
    this.helper = helper
    helper.files = answers(page, ORIGIN)
    const close = async () => {
      this.helper = null
      helper.end()
      await helper.ended
    }
    const shoot = async (width: number, png: boolean) => Buffer.from(await helper.ask({ width, png }), 'base64')
    await helper.ask({ open: `${ORIGIN}/${HOLDER}`, show: scheme }).catch(async (err) => {
      await close()
      throw err
    })
    return {
      wait: async (ms) => void (await helper.ask({ wait: ms })),
      show: async (scheme) => void (await helper.ask({ show: scheme })),
      glance: () => shoot(ACROSS / 4, true),
      shoot: (width) => shoot(width, false),
      close,
    }
  }

  async end(): Promise<void> {
    this.helper?.end()
    await this.helper?.ended
  }
}
