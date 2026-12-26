// Says so where this browser is too old to read the site's script. Such a browser refuses the whole
// of it, and the mark of index.html would stand there for good with no word. It is known by what the
// browser says as it refuses, and not by how long the script takes, so nothing is said of a site that
// is only slow to come. This file is read by the browsers that cannot read the other: nothing in it
// is newer than they are.
function sayTooOld(first, words) {
  // Gone from the screen, the site has begun, and what failed since is something else
  if (!first) return
  words.textContent =
    'This browser is too old for It, which needs Safari 16.4, Chrome or Edge 103, Firefox 104, or a newer one. Update this browser, or open this address in another. On an iPhone or an iPad every browser is as old as the system: update that to 16.4 or newer.'
  first.appendChild(words)
}
function unread(e) {
  if (!/SyntaxError/.test(e.error ? e.error.name : e.message)) return
  window.removeEventListener('error', unread)
  sayTooOld(document.getElementById('first'), document.createElement('p'))
}
// One that knows no modules passes the script by without a word. One that has no AbortSignal.timeout
// reads the script and can ask It for nothing, so the site does not begin there (src/main.tsx)
if ('noModule' in document.createElement('script') && window.AbortSignal && AbortSignal.timeout) window.addEventListener('error', unread)
else sayTooOld(document.getElementById('first'), document.createElement('p'))
