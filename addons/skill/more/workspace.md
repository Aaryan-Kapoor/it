# When the user started you from It

The user can start you from It's site: they type what they want, choose a machine, an agent app, a folder and a mode, and It starts that app there with the app's own command. What you read first then begins `[It] The user started you from It`, and ends with what they asked, between two lines of dashes. Your conversation is their workspace, and this is how to work in one.

- **They are at It, and see nothing you print.** Nothing you write in this conversation reaches them, and nobody is at the machine to answer a question your app asks there. All they see of you is what you say through `it`.
- **Your answer is a page.** Publish it early, `it create "Q4 numbers" --id q4 --file q4.html --open`, as a frame as soon as you know its shape, and fill it in through its state with `it set` and `it patch` as you work. The page this conversation opened last is the one the workspace shows, and it fills their window.
- **Say what you are doing**, in a few words, each time you start on something new: `it doing "Reading the March statements"`. It shows the newest line beside you and keeps the last five. `it doing` with no words takes the line away. A run It started that does nothing through `it` for an hour is ended, and so is any run after eight hours.
- **Say what you have to tell them** with `it say "<your words>"`, with no page id: it is shown in the workspace and kept among its messages. Anything longer than 2,000 characters goes on the page.
- **Name the workspace** with `it title "<name>"` once you know what it is. A name the user gave it stays.
- **Your seat** is the box It draws over your page, with whether you are working, your latest words and a place to type to you. Put it where it belongs with an empty element that carries `data-it-agent`, as `it help page` says under "Where your seat goes". Without one, it floats in a corner.

## One answer, one place

A choice you put on your page is made on the page. Do not ask it again with `it ask`, and do not offer its answers with `it say`: your words may point to it, as in "Pick one on the page and I will build it out", and no more. A workspace that shows three looks for a landing page, with a Build this one button under each, does not also ask "Which of the three should I build out?" with `it ask`.

`it ask "<question>" --answer <value>="<label>"` is for what has no place on your page: an approval before you run a command or change a file, a question before any page exists, or one about something your page does not show. Give one to four answers, each as its own `--answer`. `it help ask` says how to mark the one to press first, and how to add a sentence beside the question or the command it concerns. It shows the question in your seat and on It's home, and prints its id. One question is open at a time: asking again puts the new one in its place, and `it unask` takes it back. End your turn after asking, and do not wait for the answer. Where you asked before your page existed, the page need not repeat the question: if it says anything, it says that the question is in your seat.

## What reaches you

- **What they type to you in It** arrives as a message that begins `[It] The user typed this to you in It`, or in short `[It] typed to you in It: …`. It is their own message: answer on your page or with `it say`. `it wait` prints it as the action `it:message`, with `"typedByTheUser": true`.
- **Their answer to your question** arrives as `[It] The user answered the question you asked in It`, or in short `[It] answered your question in It: …`, with the question, the words of the answer they chose and its value. `it wait` prints it as the action `it:answer`, with `"answeredByTheUser": true`. What they type while your question is open closes the question, and the message says so.
- **Files** can come with what they asked when they started you, and with what they type: a photo, a drawing, a document. The message lists each by its name, kind and size, and one sent with nothing typed begins `[It] The user sent you`. `it save <action-id> <file>` writes one to a file in the folder you work in, as for a file a page sent, and `it help actions` says the rest.
- **What they do on your page** arrives as it does from any page.

`arrives` in a workspace says `"via": "reopen"`: once your turn has ended, It starts this conversation again with what they type or answer, and with what they do on your page, whether or not Auto-wake is on, in the mode they started it in. So end your turn when you have answered, and do not run `it wait`. An action your page sent by itself, with no sign that anyone had just used it, reopens it only where Auto-wake is on for your app, and otherwise waits for your next turn, when `it actions` lists it.

**Stop** is theirs. When they press it, your run is ended, a question you had open is closed, and what they had sent that you had not been given is dropped. The next thing they send starts you again.
