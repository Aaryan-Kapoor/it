// One WebKit view in one short-lived process. macOS supplies both WebKit and the JavaScript
// bridge to it. Only this fixed program goes to the bridge. Page bytes go to the web process
// through a private URL scheme, never to the bridge as code or to a server on a listening port.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const helper = String.raw`
ObjC.import('AppKit')
ObjC.import('WebKit')
const input = $.NSFileHandle.fileHandleWithStandardInput
const output = $.NSFileHandle.fileHandleWithStandardOutput
function write(s) { output.writeData($(s + '\n').dataUsingEncoding($.NSUTF8StringEncoding)) }
function read() {
  let s = ''
  while (!s.endsWith('\n')) {
    const bytes = input.availableData
    if (!bytes.length) throw Error('closed')
    s += ObjC.unwrap($.NSString.alloc.initWithDataEncoding(bytes, $.NSUTF8StringEncoding))
  }
  return JSON.parse(s)
}
ObjC.registerSubclass({
  name: 'ItFiles', protocols: ['WKURLSchemeHandler'],
  methods: {
    'webView:startURLSchemeTask:': {
      types: ['void', ['id', 'id']],
      implementation: function(view, task) {
        const url = task.request.URL
        write(JSON.stringify(ObjC.unwrap(url.absoluteString)))
        const file = read()
        const data = $.NSData.alloc.initWithBase64EncodedStringOptions($(file.body), 0)
        const response = $.NSURLResponse.alloc.initWithURLMIMETypeExpectedContentLengthTextEncodingName(url, $(file.type), data.length, $('utf-8'))
        task.didReceiveResponse(response)
        task.didReceiveData(data)
        task.didFinish
      }
    },
    'webView:stopURLSchemeTask:': { types: ['void', ['id', 'id']], implementation: function() {} }
  }
})
const app = $.NSApplication.sharedApplication
app.setActivationPolicy($.NSApplicationActivationPolicyProhibited)
const config = $.WKWebViewConfiguration.alloc.init
config.websiteDataStore = $.WKWebsiteDataStore.nonPersistentDataStore
config.mediaTypesRequiringUserActionForPlayback = $.WKAudiovisualMediaTypeAll
config.setURLSchemeHandlerForURLScheme($.ItFiles.alloc.init, $('it-page'))
const loop = $.NSRunLoop.currentRunLoop
function wait(seconds, done) {
  const end = Date.now() + seconds * 1000
  while (!done() && Date.now() < end) loop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.05))
}
// Block loads to ordinary sites, including a navigation, before loading any page.
let blocked = false
const rules = JSON.stringify([
  ...['http', 'https', 'ws', 'wss', 'ftp', 'file'].map(scheme =>
    ({trigger:{'url-filter':'^' + scheme + ':'},action:{type:'block'}})),
  {trigger:{'url-filter':'.*','resource-type':['document']},action:{type:'block'}},
  {trigger:{'url-filter':'^it-page://local/index\\.html$'},action:{type:'ignore-previous-rules'}}
])
$.WKContentRuleListStore.defaultStore.compileContentRuleListForIdentifierEncodedContentRuleListCompletionHandler(
  $('dev.it.pictures'), $(rules), function(list, error) {
    if (list && !list.isNil()) {
      config.userContentController.addContentRuleList(list)
      blocked = true
    }
  })
wait(3, () => blocked)
if (!blocked) throw Error('No content rules')
const view = $.WKWebView.alloc.initWithFrameConfiguration($.NSMakeRect(0,0,1280,800),config)
view.appearance = $.NSAppearance.appearanceNamed($.NSAppearanceNameDarkAqua)
view.loadRequest($.NSURLRequest.requestWithURL($.NSURL.URLWithString('it-page://local/index.html')))
wait(8, () => !view.loading)
wait(1, () => false)
// snapshotWidth is in points. Measure the bitmap itself before accepting its size.
function snapshot(points) {
  const shot = $.WKSnapshotConfiguration.alloc.init
  shot.snapshotWidth = $(points)
  let rep
  view.takeSnapshotWithConfigurationCompletionHandler(shot, function(image, error) {
    if (image && !image.isNil()) rep = $.NSBitmapImageRep.imageRepWithData(image.TIFFRepresentation)
  })
  wait(4, () => !!rep)
  if (!rep) throw Error('No snapshot')
  return rep
}
let scale = 1
function sized(width) {
  let rep = snapshot(width / scale)
  if (rep.pixelsWide !== width) {
    scale *= rep.pixelsWide / width
    rep = snapshot(width / scale)
  }
  return rep
}
for (let attempt = 0; attempt < 2; attempt++) {
  const rep = sized(800)
  const png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}))
  write('?' + ObjC.unwrap(png.base64EncodedStringWithOptions(0)))
  if (!read()) {
    if (attempt === 0) wait(1.8, () => false)
    continue
  }
  let jpg = rep.representationUsingTypeProperties($.NSBitmapImageFileTypeJPEG, $({NSImageCompressionFactor: 0.78}))
  if (jpg.length > 300 * 1024) jpg = sized(640).representationUsingTypeProperties($.NSBitmapImageFileTypeJPEG, $({NSImageCompressionFactor: 0.6}))
  write('!' + ObjC.unwrap(jpg.base64EncodedStringWithOptions(0)))
  break
}
write('!')
void 0
`

export function webkit(
  file: (url: string) => Promise<{ type: string; bytes: Uint8Array } | null>,
  signal: AbortSignal,
  visible: (png: Buffer) => boolean,
): Promise<Buffer> {
  const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', helper], { signal, killSignal: 'SIGKILL' })
  return new Promise((resolve, reject) => {
    const fail = () => {
      child.kill('SIGKILL')
      reject(new Error('WebKit did not draw the page'))
    }
    child.on('error', fail)
    child.stdin.on('error', fail)
    child.stderr.resume()
    const lines = createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      if (line.startsWith('?')) {
        child.stdin.write(`${visible(Buffer.from(line.slice(1), 'base64'))}\n`)
        return
      }
      if (line.startsWith('!')) {
        resolve(Buffer.from(line.slice(1), 'base64'))
        child.kill('SIGKILL')
        return
      }
      try {
        void file(JSON.parse(line)).then((given) => {
          child.stdin.write(`${JSON.stringify({ type: given?.type ?? 'text/plain', body: Buffer.from(given?.bytes ?? []).toString('base64') })}\n`)
        }, fail)
      } catch {
        fail()
      }
    })
    lines.on('close', () => reject(new Error('WebKit ended')))
  })
}
