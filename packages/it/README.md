# `it`

The program an agent runs all day, small and native: it starts, does one thing and is gone within a few
milliseconds. It has the commands that read and change pages, bring them up, and hear what was done on
them. Everything else, the background service and what sets It up among it, is the larger program that
stands beside it, `it-full`.

**The first word alone decides.** `NATIVE_COMMANDS` in `packages/protocol/src/index.ts` lists the words
that are this program's. Each of them is done here in every form and never handed over, and any other word
is handed to `it-full` as it was given, whatever comes after it. No word is in both.

## The table

`table.rs` has a row for each command: its name, how it is written, how many words and which switches it
takes, and what does it. Reading a line, what is refused and the usage said with that follow from the
row. Where a command only asks one function of the backend and prints what came, the row says which and
there is no code for it. A new command is a new row, and a word in `NATIVE_COMMANDS`, which a test holds the
two to.

`hook` stands apart (`hook.rs`): an agent app runs it after every tool, and it never says that anything is wrong.

## What the full program asks of it

The full program has none of this a second time. Where it needs one of these commands done, for a page of
the tour say, it runs `it` as anybody would, and reads what that prints. That it is asked by the
full program is said where the name stands by which it is called (`FIRST_WORDS` in `packages/protocol`), and usage
reporting then counts only the command that the person or agent ran.

Two things are between the two programs and for nobody else, and no help, usage line or skill names them. Asked
how the conversation `stands`, this program says which agent's conversation it is run in, and with `--arrives` whether
what the person does on its pages arrives there by itself, and what is left for them to do so that it does. And
`it create --tour <name>`, which it knows from the full program alone, marks a page as one of It's own tour.

Some of what is done here is in the TypeScript as well, since the background service, the connector and setup
do it there: how a call is asked again, the locks, a token. `both.json` lists every such function beside the file
here that does the same, with what it said when the two were last the same. A change to one of them fails
`packages/cli/both.test.ts`, which names the file to change here too. After that, `node both.mjs --write`.

## Which version it is

`src/carried.rs` holds the version, the words and the numbers it shares with the full program.
`node carry.mjs <the repository>` writes it from the source, and with `--check` it ends with 1 where the
two differ. `Cargo.toml` says the same version, which a test holds. The built program has it once as
`it-native-version:<version>;`, and `built.mjs` looks for that in each file that is given out: exactly
once, for the system it is meant for, no larger than it may be, and no path of the computer it was
built on, and on Windows no library that is loaded at every start but the few that every program has.

## Parts

| file | what it is |
|---|---|
| `lib.rs`, `table.rs`, `args.rs` | whose a line is, the commands, and reading a line |
| `commands.rs`, `pages.rs`, `publish.rs`, `save.rs` | what the commands do: state, words and actions; displays; publishing; saving a file |
| `wait.rs`, `follow.rs` | `it wait`, and `it actions --follow` |
| `actions.rs`, `arrives.rs` | how what a person did is printed, and what is said of how answers arrive |
| `hook.rs` | `it hook codex` |
| `call.rs`, `token.rs`, `place.rs` | one call to the backend, the token it is made with, and where It is |
| `live.rs` | the live connection both of those listen on, which mends itself |
| `connector.rs` | one question to the connector on this machine |
| `http.rs` | HTTP read and written, for whoever asks and whoever answers |
| `problem.rs`, `service.rs` | how a failure is said, and why It does not answer |
| `session.rs`, `home.rs`, `notes.rs` | which conversation a command runs in, where things are kept, and what is noted of a conversation |
| `files.rs` | writing in It's folder, and the locks there |
| `usage.rs` | usage reporting |
| `maps.rs` | maps and sets, in the place of Rust's own, which have Windows load a library at every start |
| `js.rs`, `base64.rs` | JSON as JavaScript reads and writes it, since agents compare what is printed; base64 |
| `keep/` | keeping a run of an agent app, so that all of it can be ended, which It's service has this program do and no command can |
| `serve/` | `it serve`: the door (`door.rs`), the content service behind it (`content.rs`), and the program beside them, which it starts and ends with (`mod.rs`) |
| `handover.rs` | finding and starting `it-full` |
| `windows_args.rs` | a Windows command line, and JSON that PowerShell spoilt read back from it |
| `sys/` | the system's own calls, and every `unsafe` there is but those of `keep/` |
| `carried.rs` | words and numbers of the TypeScript, written by `carry.mjs` |

Everything a command can meet comes back as a `Problem`, with a code, words and what to do
(`Tried<T>` is a result with one). `Problem.refused` says that It itself refused, so that nothing was done.

## What it does otherwise than the program before it

- A `token.json` that was damaged by hand is replaced, where the program before failed until it was removed.
- An answer that is no answer of It's is said to be that, where the program before said what JavaScript made of it.
- `--if-revision` with something that is no number is refused, where it was sent and refused by the backend.
- JSON nested deeper than 2,000 is no JSON.
- `it save` writes every file for this person alone, a picture that came as text among them, which had the usual rights.
- A lock whose holder's number a process has, of which nothing says when it was started, is taken after 40 minutes,
  which is longer than any command holds one.
- The door goes on listening on this machine itself while the network is turned on and off, where it was closed and opened anew.
  It is open before the backend is, and closed after it.
- One address may have 200 connections to it at once, this machine's own but for that, and all of them together 2,000.
- A piece of a body with a space behind its length, and a name that ends in a dot, are refused.
- Tickets and grants signed before an update that brought the records' new file are refused, since what of them was used is not known.

## Trying it

- `npx vitest run packages/cli/door.test.ts packages/it/tests` in the repository. What `npm run generate` builds for them has `src/serve/lab.rs`
  in it (the feature `lab`): a clock a test moves, the disk calls it stands in for, and requests handed in as from anywhere.
- `node tests/without.mjs` leaves out each check of the door, one at a time, and sees the test fail that `docs/what-it-protects.md` names for it.
- `cargo test`, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`.
- `node tests/json.mjs <the example json> 100000` and the same with `bun`: its JSON against theirs.
- A build that is no release (`IT_RELEASE` was not set as it was built) runs only with `IT_HOME` set, so that
  none is ever tried on a person's own It.

## What it is built of

`sha2` and `hmac` seal what is said to the connector, `p256` signs the proof for a token, `libc` and
`windows-sys` give the system's own calls their right shapes. With what they bring that is 27 packages on
Linux and 28 on Windows, each a licence notice.

## Building it

`npm run generate` in the repository builds it for the computer it is run on, as `dist/it`, which is what
the tests start. `node packages/it/build.mjs` builds it for the five systems, on one Linux computer
with rustup. The programs for Linux are linked by Rust's own linker against musl, and those for macOS and
Windows by Zig, which `link.mjs` is the go-between for. `src/carried.rs` is written by either, or by
`node carry.mjs ../..`, before `cargo test` can run.
