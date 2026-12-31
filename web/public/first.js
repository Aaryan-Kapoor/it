// Stands before the site's own script, for the two ways in which that one never runs: this browser is
// too old to read it, and it did not come. The mark of index.html would stand there for good with no
// word. Each is known by what the browser says of the script, and not by how long it takes, so
// nothing is said of a site that is only slow to come. This file is read by the browsers that cannot
// read the other: nothing in it is newer than they are.
function sayInstead(text, button) {
  var first = document.getElementById('first')
  // Gone from the screen, the site has begun, and what failed since is something else
  if (!first) return
  var words = document.createElement('p')
  words.textContent = text
  first.appendChild(words)
  if (button) first.appendChild(button)
}
// In a name of its own: a call that is broken over lines is given a comma at its end by the formatter,
// and those browsers refuse the whole file for that
var TOO_OLD =
  'This browser is too old for It, which needs Safari 16.4, Chrome or Edge 103, Firefox 104, or a newer one. Update this browser, or open this address in another. On an iPhone or an iPad every browser is as old as the system: update that to 16.4 or newer.'
function sayTooOld() {
  sayInstead(TOO_OLD)
}
function unread(e) {
  if (!/SyntaxError/.test(e.error ? e.error.name : e.message)) return
  window.removeEventListener('error', unread)
  sayTooOld()
}

// The site's script did not come: its connection was lost, or It was updated and has it under another
// name by now. The page is loaded again, which has the name as it is now, and only once It answers, so
// that the browser's own error page does not take its place. The script alone cannot be asked for
// again: a browser remembers that it failed to come from that address, and from another it would run
// beside itself. Three times, and then it is said, and the page is loaded again as seldom as the
// site starts itself again. The count is kept for the tab, as each time it is another page that counts.
var WAITS = [1000, 2000, 4000]
var SELDOM = 600000
var KEPT = 'it.script.asked'
function load() {
  location.reload()
}
function loadIfThere(otherwise) {
  var ask = new XMLHttpRequest()
  function answered() {
    if (ask.status === 200) load()
    else otherwise()
  }
  ask.open('HEAD', '/')
  ask.timeout = 10000
  ask.onloadend = answered
  ask.send()
}
function askAgain() {
  loadIfThere(notThere)
}
function askSeldom() {
  loadIfThere(Object)
}
function notThere() {
  var was
  var wait
  try {
    was = (sessionStorage.getItem(KEPT) || '').split(' ')
    // One that did not come longer ago than that is another matter
    was = Date.now() - was[1] < SELDOM ? Number(was[0]) : 0
    sessionStorage.setItem(KEPT, [was + 1, Date.now()].join(' '))
    wait = WAITS[was]
  } catch (_) {
    // Where nothing can be counted, it would go round for ever: it is said at once
  }
  if (wait) return setTimeout(askAgain, wait)
  var button = document.createElement('button')
  button.type = 'button'
  button.textContent = 'Load it again'
  button.onclick = load
  sayInstead('It could not be loaded. Check the connection, and load it again.', button)
  setInterval(askSeldom, SELDOM)
}
function lost(e) {
  if (e.target.type !== 'module' || !document.getElementById('first')) return
  window.removeEventListener('error', lost, true)
  notThere()
}
// One that knows no modules passes the script by without a word. One that has no AbortSignal.timeout
// reads the script and can ask It for nothing, so the site does not begin there (src/main.tsx)
if ('noModule' in document.createElement('script') && window.AbortSignal && AbortSignal.timeout) {
  window.addEventListener('error', unread)
  // An element's own error goes no further than to it, and is heard only on the way there
  window.addEventListener('error', lost, true)
} else sayTooOld()
