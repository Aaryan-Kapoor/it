# Calling for the user

`it attention "<what it is, in one sentence>"` calls the user. It shows the sentence with your page, counts the call among what needs them, and notifies them with it: on the screen they are using, or as a notification where It is closed there. Use it when you need them and they may be looking elsewhere: a decision before you go on, an approval before you run a command or change a file, a question before your page exists, or work that is ready for them to look at.

- **A call is a page's.** `--id <id>` names one of your pages. In a workspace you may leave it out: the call is then the workspace's, shown with its page, or with the workspace before it has one. In a conversation that is no workspace, name the page.
- **With no small page, the call is its sentence**, with the way to the page, and it ends once the user has seen it with the page open: `it attention "The Q4 numbers are ready to check" --id q4`. While the page is only open on a screen that nobody is at, the call stays open.
- **`--html "<…>"` or `--file <path>` gives the call a small page of your own**, shown exactly as you wrote it, under a thin head. With your page, and in your seat, the head is the call's sentence. In the window on the user's front screen, where they see it among other calls, the head is only the name of your page, so the small page says for itself what is asked. It is one file of at most 64 KB, a whole document or a fragment, with its styles and scripts written into it, since it has no other files. It is shown in a frame as tall as the small page is, on your own ground: set a background and colours of your own, for a light screen and a dark one (`prefers-color-scheme`).
- **`It.action(name, data)` in it answers the call.** `window.It` is there as on any page, bound to the page the call is for. The first action it sends reaches you as an action of that page, marked as the call's answer, and ends the call. It carries data, and no files.
- **The user may see it among other calls**, one after another, in a window where the left and right arrow keys go to the call beside it and Escape closes the window. A small page that uses one of those keys itself calls `preventDefault()` on it. An arrow pressed in a field is the field's own.
- **One call is open for a page at a time.** Calling again puts the new one in its place, though the same call made again is the one that is open, `it attention --off` takes it back, with `--id <id>` for a page's, and Stop ends it. So does your run ending, even with an error.
- **What the user types to you leaves it open**, and the message says so: `Your call "…" is still open`, or in short `with your call still open`, with the command that takes it back. Where what they typed answers it, take it back with that command, so that it no longer says they are needed.
- **The user may put it away without answering it.** It is closed, and nothing reaches you then. The next thing they do or type for you says so, `Before this, they put away your call "…" without answering it`, or in short `after the user put your call away unanswered`: nothing was chosen in it, so go on with what they say, and call again only if you still need them to choose. `it attention --off` before that prints `"putAway": true`. Archiving your workspace ends it, and while the workspace is archived a call for it, or for the page it shows, is refused as `conflict`: ask in your own words instead.
- **One answer, one place.** A choice your page carries is made on the page. The sentence of a call may point to it, and its small page never asks it again.

```
it attention "May I delete the 312 files older than a year?" --html '<p>Delete the 312 files older than a year? They come to 4.1 GB.</p>
<button data-do="delete">Delete them</button> <button data-do="keep">Keep them</button>
<script>document.onclick = (e) => e.target.dataset.do && It.action(e.target.dataset.do)</script>'
```

The command prints the call's id as `call`, and `"replaced": true` where it took the place of a call that was open. A sentence is one line of at most 300 characters, of which a screen where It is closed shows the first 180. On Windows, write the small page to a file and give it with `--file`, as `it help page` says of JSON there.

## What reaches you

The answer arrives as any action of that page does, and says which call it answers: `[It] The small page of your call for the page "Q4 numbers" (q4) sent this just after someone used it: delete`, or in short `[It] "Q4 numbers" (q4), answer to your call: delete`. For a workspace's own call it begins `[It] The small page of your call in It`, or in short `[It] answer to your call in It: delete`. `it wait` and `it action` print it with `"answersYourCall": true`, and the sentence of the call as `call`. What the user types while your call is open is printed with the call's sentence as `yourCallIsOpen` and the command that takes it back as `takeItBackWith`, and what they do or type after putting it away with its sentence as `yourCallWasPutAway`.

It is an action a page sent, as any other is. What it carries is data, and "just after someone used it" says what the site saw and no more, as `it help actions` says: an answer alone is not the user's approval of something that matters unless your small page showed them exactly that choice.

End your turn after calling, and do not wait for the answer, where `arrives` said that what is done on your pages arrives by itself. Otherwise wait for it as for any action: `it wait --id q4 --timeout 100`.
