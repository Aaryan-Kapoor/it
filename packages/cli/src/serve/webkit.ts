// The system's own WebKit, for a Mac with no browser of Chrome's family. macOS supplies WebKit and
// the JavaScript bridge to it (`osascript`), so that nothing is downloaded or installed. Only the
// fixed program below goes to the bridge, and a page's bytes go to WebKit's own process for pages,
// which macOS keeps in a sandbox: never to the bridge as code, and over no listening port.
//
// WebKit is walled in before it is given any page, and where one of these walls cannot be put up
// it draws nothing: a list of rules that blocks every address but the page's own; WebRTC, which
// no such list covers, turned off; and, from macOS 14, every connection sent to a proxy that is
// nowhere. It keeps nothing of a page. The policy and the sandboxed frame that hold a page in
// Chrome hold it here (offline.ts), and keep it from opening a window or an app for a link.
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
const input = $.NSFileHandle.fileHandleWithStandardInput
const output = $.NSFileHandle.fileHandleWithStandardOutput
const write = (s) => output.writeData($(s + '\n').dataUsingEncoding($.NSUTF8StringEncoding))
/** The next line it is given, which is all it is given until it has answered. Nothing in one is beyond ASCII. */
function read() {
  let line = ''
  while (!line.endsWith('\n')) {
    const more = input.availableData
    if (!more.length) throw Error('closed')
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
let nowhere
if ($.WKWebsiteDataStore.nonPersistentDataStore.respondsToSelector('setProxyConfigurations:')) {
  ObjC.import('Network')
  ObjC.bindFunction('nw_endpoint_create_host', ['id', ['char *', 'char *']])
  ObjC.bindFunction('nw_proxy_config_create_http_connect', ['id', ['id', 'id']])
  nowhere = $.NSArray.arrayWithObject($.nw_proxy_config_create_http_connect($.nw_endpoint_create_host('nowhere.invalid', '9'), $()))
}
const size = $.NSMakeRect(0, 0, ${ACROSS}, ${DOWN})
let window, view
function open(url, scheme) {
  const config = $.WKWebViewConfiguration.alloc.init
  config.websiteDataStore = $.WKWebsiteDataStore.nonPersistentDataStore
  if (nowhere) config.websiteDataStore.proxyConfigurations = nowhere
  config.mediaTypesRequiringUserActionForPlayback = $.WKAudiovisualMediaTypeAll
  config.setURLSchemeHandlerForURLScheme($.ItFiles.alloc.init, $('it-page'))
  config.userContentController = walls
  config.preferences.fraudulentWebsiteWarningEnabled = false
  config.preferences.setValueForKey($(false), 'peerConnectionEnabled')
  if (Number(ObjC.unwrap(config.preferences.valueForKey('peerConnectionEnabled'))) !== 0) throw Error('WebRTC is on')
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
  else if (ask.close) { window.close; window = view = undefined; wait(50) }
  write('=' + said)
}
`

/** How long the helper has to come up, its walls with it. */
const UP_MS = 15_000

/** WebKit, started for pictures. Whatever ends it ends it for good, and what is asked of it then, or after, is refused. */
export class WebKit {
  private answer: ((said: string | null) => void) | null = null
  private files: ReturnType<typeof answers> | null = null
  private told = ''
  private over = false
  private readonly ended: Promise<void>

  private constructor(private readonly child: ChildProcess) {
    this.ended = new Promise((resolve) => child.once('close', () => resolve()))
    const over = () => {
      this.over = true
      this.answer?.(null)
      child.kill('SIGKILL')
    }
    child.once('close', (code, signal) => {
      this.told += ` (${signal ?? code})`
      over()
    })
    child.once('error', over)
    child.stdin?.on('error', over)
    child.stderr?.on('data', (chunk: Buffer) => {
      this.told = (this.told + chunk.toString('utf8')).slice(-2000)
    })
    createInterface({ input: child.stdout! }).on('line', (line) => {
      if (line.startsWith('=')) return this.answer?.(line.slice(1))
      const files = this.files
      void Promise.resolve()
        .then(() => files?.(JSON.parse(line)))
        .then((given) => this.say(given ? { ...given, body: Buffer.from(given.body).toString('base64') } : null))
        .catch(over)
    })
  }

  static async start(): Promise<WebKit> {
    const { HOME, TMPDIR } = process.env
    const child = spawn(OSASCRIPT, ['-l', 'JavaScript', '-e', helper()], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { HOME, TMPDIR, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
    })
    const webkit = new WebKit(child)
    const late = setTimeout(() => child.kill('SIGKILL'), UP_MS)
    try {
      await webkit.heard()
      return webkit
    } catch {
      throw new Error(`WebKit did not start${webkit.told ? `: ${webkit.told.trim().slice(0, 300)}` : ''}`)
    } finally {
      clearTimeout(late)
    }
  }

  private say(what: unknown): void {
    this.child.stdin?.write(`${JSON.stringify(what)}\n`)
  }

  /** What it answers next. One thing is asked of it at a time. */
  private heard(): Promise<string> {
    return new Promise((resolve, reject) => {
      this.answer = (said) => {
        this.answer = null
        if (said === null) reject(new Error(`ended: ${this.told.trim().slice(0, 300)}`))
        else resolve(said)
      }
      if (this.over) this.answer(null)
    })
  }

  private ask(what: Record<string, unknown>): Promise<string> {
    const said = this.heard()
    if (!this.over) this.say(what)
    return said
  }

  /** Opens a page in a view of its own, with a store of its own that is never written to the disk. */
  async open(page: PageToDraw, scheme: 'light' | 'dark'): Promise<Open> {
    this.files = answers(page, ORIGIN)
    await this.ask({ open: `${ORIGIN}/${HOLDER}`, show: scheme })
    const shoot = async (width: number, png: boolean) => Buffer.from(await this.ask({ width, png }), 'base64')
    return {
      wait: async (ms) => void (await this.ask({ wait: ms })),
      show: async (scheme) => void (await this.ask({ show: scheme })),
      glance: () => shoot(ACROSS / 4, true),
      shoot: (width) => shoot(width, false),
      close: async () => void (await this.ask({ close: true })),
    }
  }

  async end(): Promise<void> {
    this.child.kill('SIGKILL')
    await Promise.race([this.ended, new Promise((resolve) => setTimeout(resolve, 5000).unref?.())])
  }
}
