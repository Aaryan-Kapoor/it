# What It keeps

Your pages and It's own records are in one folder, `~/.it`, which only your user can look inside. `IT_HOME` names another folder for it. Without that variable, an installed standalone command finds its home above its real `bin` directory; a source or package command uses `~/.it`. That folder is the only copy of your pages and of the record of what was done on them, and nothing of them is kept off the machine. Add-ons and recovery originals also live beside your agent apps and shell files, as described below. The browsers you pair keep their own share, and [What a paired browser keeps](#what-a-paired-browser-keeps) says what.

## Where everything is kept

| In `~/.it` | What it is |
|---|---|
| `installation.json` | The record that identifies an installation and its custom home. An unreadable record is kept as `installation.json.unreadable` and cannot authorise removal |
| `service.json` | It's settings: the port, whether the network is on, and the secrets It runs its backend with. Whoever can read this file can do anything to what It holds |
| `backend/` | The backend's database and the files it stores, the backend program as it was fetched, in `bin/`, and the copies of the database that It keeps before a newer version changes it, in folders whose names begin with `before-` |
| `content/`, `content-data/` | The files of every version of every page, the files pages sent with actions, and the small database of the part of It that serves them. A file that is the same in two versions of a page is kept once, under a name in each, where the disk allows that. It counts in each of them towards what It keeps at most |
| `machine.json`, `token.json` | This machine's identity and its key, and the short-lived token the key last earned |
| `push.json` | The keys It signs notifications with, made the first time one is needed |
| `connector.json`, `journal.jsonl` and the files beside them | How the add-ons reach It on this machine, and its record of each click it handed to an agent, by ids alone |
| `conversations.json`, `heard.json`, `aliases.json`, `t3-threads.json`, `t3-asked.json`, `t3-unanswered.json`, `t3-launched.json` | What It notes of your conversations on this machine: the folder each of the 300 used last was held in, which is where a closed one is reopened, noted once It has accepted a page the conversation published or brought up, and for Codex as its hooks run; which of them an add-on has been heard from in; which carried on under another id after it was cleared; which of the last thousand T3 Code holds in a thread, with the thread's id, so that a click on one of their pages goes to that thread and nowhere else; and since when It has asked for the clicks of each of those whether or not its add-on is there, so that a click made before that is not put to the thread; which clicks It has put to a thread and not heard T3 Code answer for, by their ids alone and for thirty days at most, so that they are sent again as the same message and not done twice, taken away as soon as T3 Code has answered; and which threads T3 Code launched for workspaces whose conversation It has not learned yet, for a day after each launch. They are sent nowhere |
| `opencode-unclaimed.json` | What It notes of the pages an OpenCode conversation made before OpenCode had loaded It's add-on, which name no conversation: the 50 noted last, each with It's own record of the page, so that the OpenCode conversation that next names one, with `it update` or `it wait --id`, is given it with what was done on it meanwhile. A page's note goes once It has answered whether that conversation was given it. It is sent nowhere, and erasing everything or uninstalling It removes it |
| `tour-pictures.json`, `tour-pictures/` | Where It wrote each of the last 100 pictures of the tour's whiteboard, with how long each is, its checksum and which file of the disk it is, so that It removes a picture only while it is still the one It wrote; and the folder each picture is first read into and looked at, for a moment, before it is given its name in your folder. They are sent nowhere, and uninstalling It removes them, and erasing everything removes the note |
| `conversation-notes-erasing` | A mark that conversation notes still need removing after erasure. It names nobody and stays until cleanup succeeds, including across service restarts |
| `delivery-recovery.json`, `delivery-recovery.json.unreadable` | Click contents, mark texts and delivery receipts kept in a private file so delivery can resume after a restart, with the receipt of each taking of a click that It has yet to be told the end of. Erasing everything removes them |
| `runs.json`, `cut-off.json`, `stopped.json` | Auto-wake's own notes, which also hold the runs It started for workspaces: which conversations It has reopened or started and that are running now, each with its process's number, when it started, which start of the machine that was and, on Linux, the control group of the system it was started in, so that a service that starts again can find and end them; and which conversations are owed the word, the next time they are reopened, that a turn of theirs was cut off or stopped, with whether what a cut-off turn had started may still be running, which is so where you let go of its run with `it runs clear` before It could tell. `runs.json.unreadable` is such a note that could not be read, kept as it was: It then reopens nothing until `it runs clear` is run |
| `browser-opened.json` | When It last opened a browser on this machine at the link that pairs it, and nothing else, nothing of the link among it: an agent's `it site` opens no second tab within ten minutes of that. `browser-opened.json.lock` is there for a moment while a command reads and writes the note. It is sent nowhere, and uninstalling It removes it |
| `releases.json`, `updates-off` | Where this It looks for a newer version, where it was installed from another place than the usual one, and whether you have told it not to look |
| `was.json` | On a machine that joined an It and left with `it logout`: which machine it was, so that its pages come along if it joins again |
| `addons/` | The add-ons as they are installed into the agent apps, and a note of what was put where |
| `logs/it.log` | What the background service wrote down. `it service logs` prints the end of it |
| `logs/reopened-*.txt` | What an agent app printed while It had reopened a conversation of its (Auto-wake) or started one for a workspace: there while the run lasts, for the last line of it to be shown on the page if the app ends with an error, and removed when the run ends |
| `telemetry.json`, `telemetry-off`, `usage.jsonl` | Usage reporting: the installation's random id, whether reporting is off, and counts waiting to be sent |
| `running.json` | A note the background service keeps while it runs, and only while usage reporting is on, and removes as it ends: its process number, its version, the step it is at, when it started, and a tag for the reporting id it began under. A service that finds one left behind knows the run before ended without saying how |
| `bin/` | The program, which is what goes on your PATH |
| `LICENSE.md`, `THIRD_PARTY_NOTICES.md` | The terms It comes under, and the notices of what it includes |

A machine that joined an It on another computer runs no backend and holds no pages, so its folder has no `service.json`, no `backend/`, no `content/` and no `push.json`.

Two kinds of file are kept outside that folder, for a while. While an agent gives you the tour, each picture of what you wrote on its whiteboard is written into the folder that agent's conversation works in, as `.it-tour-` followed by a long number and `.png`, readable by your account alone, so that the agent can look at it without asking you for leave to read anywhere else. It is written only for the tour's page as It put it up on that machine, never over a file that is there, and [What It protects](what-it-protects.md#the-tours-whiteboard-writes-a-picture-without-asking) says what else it is held to. `tour-pictures.json` in `~/.it` notes each picture It wrote, with where it is, how long it is, its checksum and which file of the disk it is, for the last 100 of them, and each picture is read into `tour-pictures/` there and looked at before it is given its name in your folder. A picture is taken away when the agent answers what it was sent with, and `it tour clear`, which ends the tour, takes away any that is left, but only a picture that note names and only while the file is still that same file with the same bytes: anything else named as the tour names its pictures is yours, and `it tour clear` says which such files it left. One whose answer never came stays there until the tour is cleared or you delete it, and one that was given its name after the tour was cleared stays until the tour is cleared again or you delete it. One that the note no longer names stays until you delete it.

To draw [pictures of pages](screens.md#who-draws-the-pictures), It starts a browser with a profile that is thrown away. Outside bubblewrap that is a folder whose name starts with `it-pictures-`, in the system's temporary folder, or in `~/snap/chromium/common` for a snap. It goes when the browser ends, or where It was killed, when It next starts. WebKit on a Mac writes nothing of a page to the disk, and keeps there the list of rules that blocks requests.

When you confirm `it uninstall`, It deletes its own subfolders whole, including all databases, copies, page files and logs. Only the top level uses a list of recognised files, to leave unrelated files alone if `IT_HOME` named the wrong folder. [Stopping and removing It](install.md#stopping-and-removing-it) describes the ownership checks and what stays when removal cannot finish.

Three things about the folder are worth knowing.

- **While running or updating, It never moves, replaces or deletes a database it cannot identify.** One that the backend program cannot open is left exactly where it is: It stops, and says what it found. While running or updating, It removes, renames and writes over nothing under `backend/` that it did not make, whatever it is called. [When something does not work](troubleshooting.md) says what each such stop means.
- **The folder has to be on a disk of the computer's own.** A memory stick or a network share may not let It make its settings and its locks in the way it needs, and there It stops with `home_unfit`: name a folder on the computer's own disk with `IT_HOME`.
- **On Linux and macOS the folder's path can be at most 85 bytes long.** In a folder with a longer one the connector, which hands clicks to your agents, does not start, and says `home_too_long`.

## Recovery originals

Before It replaces or removes a settings file, shell profile or file it previously copied into an agent app, it moves that original into `<file>.it-recovery/<number>/original` beside it. For a linked shell profile this folder is beside its target, and the symlink stays in place. It deletes the saved original and its empty recovery folders once a settings or profile change is confirmed, while failed or interrupted changes keep their originals for recovery. If another program saves into the original during the change, It keeps that save and reports the change as unfinished. The terminal reports retained originals by path, while service logs report only their number.

Copied add-on files whose bytes still match It's installation record need no lasting recovery copy, so It deletes those originals and their empty recovery folders after a successful replacement or removal. Uninstall also clears matching originals left by interrupted changes, while keeping originals that contain personal edits. Existing user files kept under `.set-aside-by-it` names stay until you remove them too.

Each file has 20 numbered recovery slots for changes that still need review, and the originals in them stay until you remove them. Erasing pages leaves them alone, and uninstall leaves personal originals beside the external files they came from. If you deliberately keep an app's settings or a profile target inside `IT_HOME`, uninstall deletes that folder and the originals inside it too. A change that needs a twenty-first slot stops until you review the originals and remove numbered folders you no longer need. An interrupted change can leave an empty numbered folder that still uses a slot, while a change that leaves the file identical uses none and successful ordinary updates free theirs immediately.

To recover a change, close the app or editor that writes the file, compare the reported original with the current file, and copy back the parts you need. If an interrupted operation left the file absent, copy the original back to its former name. Review it first: restoring the whole original also restores It's entries. After checking the result, remove only the numbered folders you no longer need, leaving `owner.json` in the recovery folder.

Before moving an installed file, It checks that the filesystem supports hard links; if it does not, the file stays in place and the change stops. The original keeps its permissions. The recovery directory is private to your account on macOS and Linux; on Windows it inherits the parent folder's access rules. Retained originals can hold private settings and remain readable to anyone who can read those files. They are on the same disk and are not a backup against disk failure. There is a brief gap between moving the original and placing the new file. If another program creates a file at that name in the gap, It leaves that save in place and reports the replacement or removal as unfinished. An editor that keeps an old file handle open must reopen the current file after a successful change; It no longer keeps the old copy once the change is confirmed. Apps that install or remove their own plugins handle their own files; this recovery policy covers the files It edits or copies itself.

## Backing it up

A copy of the whole folder, made while It is stopped, is a backup of everything: your pages, their state, what was done on them, your displays and this machine's identity. Put back in the same place, it is It as it was. A copy made while It is running may catch the database half written.

The copies It keeps under `backend/`, in folders whose names begin with `before-`, are not a backup. They are on the same disk as what they copy, they hold the database and not the files of your pages, only the two made last are kept, the ones there are when you erase everything go with it, and one made soon after an erasing is removed a few hours later. They are there for one thing, which the next section describes.

The site's settings can download the records It holds, including retained page deletion receipts and their cleanup timestamps, and every workspace, with where and how it was started and its messages. That download is a record and not a backup: it has each page's state and history and the names and checksums of its files, it does not have the files, and nothing of It reads it back in. With each page It also keeps the name of the folder the page was published from, and of that folder's repository where it has one. Nothing shows that name and the download does not hold it; it goes when the page's owner erases everything. The download does not hold what a machine said of its conversations' turns either, which goes when you erase everything too. The same settings say what is so of the computer It runs on: whether It starts by itself there, which ports it uses, whether usage counts are sent, and where It keeps what it holds. [How long things are kept](#how-long-things-are-kept) is said below.

The records download as they are read, and work in Firefox and over plain HTTP. Use Downloads in your browser to watch progress or cancel. If a download fails or is cancelled, discard any partial file and start again. A complete JSON file ends with `"complete": true`. A page that is deleted while the download runs is not in it, or, where its history was being read just then, is there with what had been read of it and `"deletedMeanwhile": true` after that. Either way its deletion receipt is in the file. Signing out or ending that browser's pairing stops further batches.

## A newer It on the same data

A newer version of It may bring a newer backend program, newer functions, or both, and either may change the database. So before a newer backend program is started on the database, and before other functions are loaded into it, It keeps a whole copy of the database and its stored files beside it, in a folder named for what was about to be put onto it: `backend/before-<release>/`, `backend/before-functions-<hash>/`, or both in one name. The copy is made while nothing has the database open, so it is whole. Put back in the database's place while It is stopped, it is the data as it was before that change, and nothing that was published or done after it was made is in it.

- **A copy that cannot be made stops the change.** If there is no room for the copy, a newer backend program is not started, and It does not start: `copy_failed`. Where only the functions are newer, It goes on serving with the ones already loaded.
- **Functions that do not fit the data are not forced onto it.** If what the database holds does not fit the functions of the newer version, It keeps the functions that were loaded before and goes on serving with them, and everything you had is still there. Only the functions are the earlier version's. The site, the `it` command and the rest of the service are the newer version's, and where the two do not fit each other, something on the site or a command may fail. `it status` says so before anything else, and its JSON has it under `database` as `behind` and in its `hint`. The version of It that those functions came with starts on the data again and puts the two in step, as long as the newer It did not also bring a newer backend program: where it did, that program has run on the data, and the older It is refused as the next point but one says.
- **A newer backend program is fetched before it is started.** A version of It that runs a newer release of the backend program has it fetched as part of the update, while the It that is there still runs: [A newer It](install.md#a-newer-it) says what happens where that cannot be done. The program in use stays where it is, and is removed once the newer one has started on the data, so there has to be room for both, about 200 MB each. Where the program is not there when It starts, as on a first run, it is fetched then, so that start has to reach the program's releases, or the place `IT_BACKEND_RELEASES` names. Where it cannot, It does not start: `offline`.
- **Functions that stay are held to their port.** What a backend believes of its own address is fixed with its functions. So where the newer functions could not be loaded and It was also given another port than the one the functions in the database were loaded for, it stops: `port_changed`. Put the port back with `IT_PORT`, and it says which.
- **An older It does not start on data that is a newer one's.** The data is a newer It's once that It's functions are in it, or once a newer backend program has run on it, and from then an older It refuses it with `backend_older` and names the version to install. A loading of a newer It's functions that was cut short counts as done, since it may have been. The way on is a newer It still. As a last resort, the copy from before the newer one changed the database can be put back, and [Going back to an older It](#going-back-to-an-older-it) says how and what is lost.
- **A copy made soon after everything was erased does not last.** A copy of the database that It makes before the backend program has run for about two and a half hours since everything was erased still holds what was erased, as the database's own file does for that long. It removes such a copy once that time is over, whether or not a later copy exists, so the way back that copy gave lasts only until then. The time is counted while the backend program runs, which is the only time it clears anything out of its file, and erasing everything again starts it again.
- **A newer It that changes nothing in the database leaves no copy.** A copy is made before a newer backend program and before other functions. A newer version of It that brings neither makes none, since it changes nothing there. The data is that newer It's all the same, so the older It refuses it, and for that case there is no copy to put back: the way on is the newer It.

## Going back to an older It

When a newer It does not work with your data, the way on is a release newer still. Install the newest one, with the install command or `it upgrade`, and say what went wrong at the project's issues: a fix is made in a newer release, which then runs on the data as it stands, with nothing lost. Going back to the older It is a last resort, for when no newer release helps and you cannot wait for one. It works by putting back the copy that the newer It kept before it changed anything, and it loses everything that was done since that copy was made.

### What a copy holds

Each copy is a folder in `~/.it/backend/`, or in `backend/` in the folder `IT_HOME` names, whose name begins with `before-`. It holds everything the backend needs to be as it was, taken together while nothing had the database open:

- `db.sqlite3`, and `db.sqlite3-wal` and `db.sqlite3-shm` where they were there, which are the database: your pages, their state and the record of what was done on them, actions, displays, paired browsers and machines, and the rest of It's records.
- `storage/`, the files the backend program keeps for that database.
- `data.json`, which is what It notes of the database. It says which version of It's functions are in it, under `functionsOf`, and which release of the backend program last ran on it. This is what lets the older It start on the copy, because it says that the data is that older It's.
- `copy.json`, which says which copy this is and when it was made, under `made`, in milliseconds since 1970. It belongs to the copy and is not put back.

A copy does not hold the files of your pages, which are in `content/`, nor the records of the part of It that serves them, in `content-data/`, nor It's settings in `service.json` and this machine's identity. Those stay where they are, and the older It goes on with them.

It keeps the two copies made last. To choose between them, open `data.json` inside each and look at `it`, which is the version of It that last ran on that data, and with it the release of the backend program that version runs. The copy to put back is the one whose `it` is the version you want to go back to, and that exact version is the one to install. Going by `functionsOf` alone is not enough. A newer It whose functions the data refused runs its own backend program on the data all the same, while `functionsOf` still names the older version. A later copy can then say `functionsOf` is the older version while its `it` is the newer one, and the older It refuses that copy with `backend_older`. Where the copy's `data.json` has `loading` or `unsettled` in it, that is a loading of functions the same version began and never saw the end of, and it loads them again when it starts.

### What is lost

Everything that was done after the copy was made is gone once it is back, because the database is the one from before the upgrade. That is every page published, every version published, every change to a page's state, every click and answer, every display or machine paired, every name changed and every setting changed on the site, from the moment the newer It first started until you stopped it. It cannot be brought across, since only the newer It reads the newer data.

Some of what comes back is not quite as it was. A page that was deleted since the upgrade, and earlier versions of a page that were let go since, come back in the list, but their files were removed from `content/`, so they do not open. That includes a page on which ten or more versions were published since, whose version from before the upgrade has been let go. A browser or machine whose pairing you ended since the upgrade is paired again once the copy is back, so end it again. A browser paired since the upgrade, and a machine that joined since, have to be paired or joined again.

A display that was signed out since the upgrade does not open pages once the copy is back. The part of It that serves pages remembers the sign-out for about a day, in `content-data/`, and refuses the display's older sign-out number until then. That record is part of what keeps a page from being opened by a display that was signed out, so leave it in place. To use the display again sooner, forget it on the site's Displays page and pair that browser again, which makes it a new display that has never been signed out.

The newer data is not thrown away. Before the copy is put back, the whole of It's folder is copied aside as it stands, into a folder beside it whose name ends in `-after-upgrade`, so that you can go forward to it again with the newer It.

### Putting the copy back

The lines below work on It's folder: the one `IT_HOME` names, where that is set in the terminal you paste them into, and `~/.it` otherwise. If your It keeps its folder somewhere else and `IT_HOME` is not set in that terminal, set it there first, as in `export IT_HOME="/path/to/its/folder"` on Linux and macOS, or `$env:IT_HOME = 'D:\path\to\its\folder'` in PowerShell. A relative `IT_HOME` is taken from the folder the terminal is in, as It takes it, so paste the lines where you would run `it`. Where It's folder is a link to another folder, the lines work on the folder it leads to, and keep the copy beside that one. The disk needs room for a second copy of the whole folder, files of pages included.

On Linux and macOS:

1. Where you started It yourself with `it serve`, stop that with Ctrl-C.
2. Put the name of the copy's folder after `copy=` in these lines, and paste them into a terminal that runs bash, zsh or sh. In fish, type `sh` first. They look first at what they are about to do, then stop the background service and keep it from starting again by itself, copy It's folder aside, and put the copy in place of the database. They stop at the first command that fails, and they delete nothing. They change nothing where the copy is not there, It is still running, a folder kept aside or a copy cut short by an earlier run is there already, or a part of It's folder or of the copy that matters is a link, since a copy of a link would not hold what it leads to. They copy It's folder into a new folder of their own, and give that folder its name only once the copy is whole. The database files the copy replaces are moved into a new folder in `backend/` whose name begins with `replaced.`, and once the older It runs you can delete that folder yourself.

   ```sh
   (
     set -e
     live=$(cd -P "${IT_HOME:-$HOME/.it}" && pwd -P)
     saved="$live-after-upgrade"
     copy=before-...
     from="$live/backend/$copy"
     if [ ! -f "$from/data.json" ]; then echo "There is no copy named $copy in $live/backend, so nothing was changed." >&2; exit 1; fi
     parent=$(dirname "$live")
     name=$(basename "$saved")
     left=$(ls -A "$parent" | while IFS= read -r entry; do case $entry in ("$name" | "$name".part.*) echo "$parent/$entry" ;; esac; done)
     if [ -n "$left" ]; then echo "$left is there already, so nothing was changed. Look at what is in it, remove it yourself if you do not need it, and run these lines again." >&2; exit 1; fi
     for entry in "$live/backend" "$live/content" "$live/content-data" "$from"; do
       if [ -L "$entry" ]; then echo "$entry is a link, so a copy would not hold what it leads to, and nothing was changed." >&2; exit 1; fi
     done
     for file in db.sqlite3 db.sqlite3-wal db.sqlite3-shm db.sqlite3-journal data.json storage; do
       for entry in "$live/backend/$file" "$from/$file"; do
         if [ -L "$entry" ]; then echo "$entry is a link, so a copy would not hold what it leads to, and nothing was changed." >&2; exit 1; fi
       done
     done
     it service uninstall
     trap 'if [ $? -ne 0 ]; then echo "The background service is stopped and not registered. Once the folder is as you want it, run it setup to start it again." >&2; fi' EXIT
     if [ -e "$live/backend/lock" ]; then echo "It is still running, so nothing in its folder was changed. Stop it, and run these lines again." >&2; exit 1; fi
     part=$(mktemp -d "$saved.part.XXXXXX")
     echo "Copying It's folder to $part."
     cp -Rp "$live"/. "$part"
     for file in db.sqlite3 db.sqlite3-wal db.sqlite3-shm db.sqlite3-journal data.json; do
       if [ -e "$live/backend/$file" ]; then
         if [ ! -f "$part/backend/$file" ] || [ -L "$part/backend/$file" ] || [ "$part/backend/$file" -ef "$live/backend/$file" ]; then echo "$part is not a whole copy of its own, so nothing in It's folder was changed. Remove it yourself." >&2; exit 1; fi
       fi
     done
     mv "$part" "$saved"
     echo "It's folder as it was is kept in $saved."
     aside=$(mktemp -d "$live/backend/replaced.XXXXXX")
     for file in db.sqlite3 db.sqlite3-wal db.sqlite3-shm db.sqlite3-journal data.json storage; do
       if [ -e "$live/backend/$file" ]; then mv "$live/backend/$file" "$aside/"; fi
     done
     echo "What the copy replaced is in $aside."
     for file in db.sqlite3 db.sqlite3-wal db.sqlite3-shm db.sqlite3-journal data.json; do
       if [ -e "$from/$file" ]; then cp -p "$from/$file" "$live/backend/"; fi
     done
     cp -Rp "$from/storage" "$live/backend/"
     echo "The copy is in place."
   )
   ```

   The last thing they say is "The copy is in place." Where they stop before that, nothing after the command that failed has run, and the message says why.

   - If they stopped before stopping the background service, nothing was changed, the service is as it was, and the message says what to put right before you run the lines again.
   - If they stopped at `it service uninstall` with "The background service on this machine runs It from another folder, and is left as it is.", nothing was changed, and [When the background service is another folder's](#when-the-background-service-is-another-folders) says what to do.
   - If they stopped after stopping it, the last line says that the service is stopped and not registered. Do what the points below say for It's folder, and then either run the lines again or, to stay on the newer It for now, run `it setup` to start the service again.

   - If they stopped before saying that It's folder as it was is kept, It's folder has not been changed. Where they had begun copying it, they named the folder they were copying it to, whose name ends in `-after-upgrade.part.` and a few letters, and a copy that was cut short is left there. Look at it and remove it yourself, put right what the message says, and run the lines again. The lines never remove such a folder themselves, and refuse to begin while one is there, since they cannot tell what it holds.
   - If they stopped after saying so, put the kept folder back first, with the lines in [Putting the kept folder back](#putting-the-kept-folder-back). Then run these lines again.
   - If It ended without tidying up after itself, the lines say that it is still running when it is not. Start it once with `it serve`, stop it with Ctrl-C, and run them again.
3. Install the older version, naming its release, as `v0.1.36` is named here:

   ```sh
   curl -fsSL https://github.com/Aaryan-Kapoor/it/releases/download/v0.1.36/install.sh | IT_VERSION=v0.1.36 sh
   ```

   Run at a terminal, the script goes on into `it setup`, which registers the background service again and starts it. Where it does not, run `it setup` yourself.

On Windows, in PowerShell, which may be Windows PowerShell 5.1:

1. Where you started It yourself with `it serve`, stop that with Ctrl-C.
2. Put the name of the copy's folder between the quotes after `$copy =`, and paste the whole block at once. The braces make it stop at the first error, where separate lines would go on past it. It does what the lines for Linux and macOS do, and stops and changes nothing in the same cases.

   ```powershell
   & {
     $ErrorActionPreference = 'Stop'
     $copy = 'before-...'
     function Get-RealPath($path) {
       $item = Get-Item -LiteralPath $path -Force
       while ($item.LinkType) {
         $path = [IO.Path]::GetFullPath([IO.Path]::Combine((Split-Path -Parent $item.FullName), @($item.Target)[0]))
         $item = Get-Item -LiteralPath $path -Force
       }
       $item.FullName
     }
     function Get-Entry($path) {
       Get-ChildItem -LiteralPath (Split-Path -Parent $path) -Force | Where-Object { $_.Name -eq (Split-Path -Leaf $path) }
     }
     function Test-Link($entry) {
       ([bool]$entry.LinkType) -or (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)
     }
     $given = $env:IT_HOME
     $folder = if ($given) { [IO.Path]::GetFullPath([IO.Path]::Combine((Get-Location -PSProvider FileSystem).ProviderPath, $given)) } else { Join-Path $HOME '.it' }
     Push-Location $env:TEMP
     try {
       if ($given) { $env:IT_HOME = $folder }
       $live = Get-RealPath $folder
       $saved = "$live-after-upgrade"
       $backend = Join-Path $live 'backend'
       $from = Join-Path $backend $copy
       if (-not (Test-Path -LiteralPath (Join-Path $from 'data.json') -PathType Leaf)) { throw "There is no copy named $copy in $backend, so nothing was changed." }
       $name = Split-Path -Leaf $saved
       $left = @(Get-ChildItem -LiteralPath (Split-Path -Parent $live) -Force | Where-Object { $_.Name -eq $name -or $_.Name -like "$name.part.*" })
       if ($left.Count -gt 0) { throw "$($left[0].FullName) is there already, so nothing was changed. Look at what is in it, remove it yourself if you do not need it, and run this again." }
       $watched = @(Get-ChildItem -LiteralPath $live -Force | Where-Object { $_.Name -in 'backend', 'content', 'content-data' })
       $watched += @(Get-ChildItem -LiteralPath $backend -Force | Where-Object { $_.Name -like 'db.sqlite3*' -or $_.Name -in 'data.json', 'storage', $copy })
       $watched += @(Get-ChildItem -LiteralPath $from -Force | Where-Object { $_.Name -like 'db.sqlite3*' -or $_.Name -in 'data.json', 'storage' })
       foreach ($entry in $watched) {
         if (Test-Link $entry) { throw "$($entry.FullName) is a link, so a copy would not hold what it leads to, and nothing was changed." }
       }
       it service uninstall
       if ($LASTEXITCODE -ne 0) { throw 'The background service could not be stopped, so nothing was changed.' }
       try {
         if (Get-Entry (Join-Path $backend 'lock')) { throw 'It is still running, so nothing in its folder was changed. Stop it, and run this again.' }
         $part = "$saved.part." + [guid]::NewGuid().ToString('N')
         New-Item -ItemType Directory -Path $part | Out-Null
         "Copying It's folder to $part."
         Get-ChildItem -LiteralPath $live -Force | Copy-Item -Destination $part -Recurse -Force
         foreach ($file in @(Get-ChildItem -LiteralPath $backend -Force | Where-Object { $_.Name -like 'db.sqlite3*' -or $_.Name -eq 'data.json' } | ForEach-Object { $_.Name })) {
           $copied = Get-Entry (Join-Path (Join-Path $part 'backend') $file)
           if (-not $copied -or $copied.PSIsContainer -or (Test-Link $copied)) { throw "$part is not a whole copy of its own, so nothing in It's folder was changed. Remove it yourself." }
         }
         [IO.Directory]::Move($part, $saved)
         "It's folder as it was is kept in $saved."
         $aside = Join-Path $backend ('replaced.' + [guid]::NewGuid().ToString('N'))
         New-Item -ItemType Directory -Path $aside | Out-Null
         foreach ($item in @(Get-ChildItem -LiteralPath $backend -Force | Where-Object { $_.Name -like 'db.sqlite3*' -or $_.Name -in 'data.json', 'storage' })) {
           $to = Join-Path $aside $item.Name
           if ($item.PSIsContainer) { [IO.Directory]::Move($item.FullName, $to) } else { [IO.File]::Move($item.FullName, $to) }
         }
         "What the copy replaced is in $aside."
         Get-ChildItem -LiteralPath $from -Force | Where-Object { $_.Name -like 'db.sqlite3*' -or $_.Name -eq 'data.json' } | Copy-Item -Destination $backend
         Copy-Item -LiteralPath (Join-Path $from 'storage') -Destination $backend -Recurse
         'The copy is in place.'
       } catch {
         throw "$($_.Exception.Message) The background service is stopped and not registered. Once the folder is as you want it, run it setup to start it again."
       }
     } finally {
       $env:IT_HOME = $given
       Pop-Location
     }
   }
   ```

   Where it stops before saying "The copy is in place.", do as the points for Linux and macOS say, with the PowerShell block in [Putting the kept folder back](#putting-the-kept-folder-back). The block leaves the PowerShell window as it found it, in the same folder and with `IT_HOME` as it was. If it stops with "The background service could not be stopped, so nothing was changed.", read the line above that, and [When the background service is another folder's](#when-the-background-service-is-another-folders) where that line says the service runs It from another folder.
3. Install the older version, naming its release, as `v0.1.36` is named here:

   ```powershell
   $env:IT_VERSION = 'v0.1.36'; irm https://github.com/Aaryan-Kapoor/it/releases/download/v0.1.36/install.ps1 | iex
   ```

Once the older It is running, `it status` says that the database is at the older version, with nothing under `behind`, and your pages are there as they were before the upgrade. Where the newer It brought a newer backend program, it removed the older one, so the older It fetches its own again the first time it starts, and that start has to reach GitHub or the place `IT_BACKEND_RELEASES` names. The older It goes on telling you that the newer version is out. Installing that same version again changes the data again in the same way, so wait for a release that fixes what went wrong, or turn the reminder off with `it updates off`.

### When the background service is another folder's

A computer account has one background service for It, and it belongs to one It folder. Someone who keeps a second It folder, and whose background service was last set up from the other one, meets a known limit here. `it service uninstall` then refuses with "The background service on this machine runs It from another folder, and is left as it is.", because it only ever takes away the service of the folder it is run for. On Linux and macOS the lines stop there, with that sentence. On Windows the block prints that sentence and then stops with "The background service could not be stopped, so nothing was changed." Nothing was changed in either case, and the folder you meant to put back is as it was. The second sentence on Windows only means that the service was not stopped, and the line above it says why. The same holds for the lines and the block that put the kept folder back.

The message does not say which folder the service belongs to. Most often it is the folder your It really uses, and the terminal you pasted into was not told so. Set `IT_HOME` to that folder, as the start of this section shows, and run the lines again.

If you do mean to put the copy back in this folder, the service has to be taken from the other one first. Run `it service uninstall` for the other folder, by naming it for that one command: `IT_HOME="/path/to/the/other/folder" it service uninstall` on Linux and macOS, or `$was = $env:IT_HOME; $env:IT_HOME = 'D:\path\to\the\other\folder'; it service uninstall; $env:IT_HOME = $was` in PowerShell. That stops the other It and keeps it from starting by itself, and nothing else of it is touched. Then run the lines again. Setting up the older It in step 3 gives the service to this folder. To give it back to the other folder later, run `it setup` with `IT_HOME` set to that folder, which takes it from this one in turn.

### Putting the kept folder back

These lines put the folder that was kept aside back in the place of It's folder, whole. They are how you go forward to the newer data again, and how you undo the steps above where they stopped partway. The folder they replace is not deleted: it is moved beside the kept one, under a name that ends in `-replaced`. Each folder is moved whole or not at all. If the kept folder then cannot be moved into place, they move It's folder back and say so, and if even that fails, they say where each folder is and how to move It's folder back once nothing has a file open in it.

Going forward this way loses everything that was published, changed or deleted while you were on the older It, because the folder comes back whole, with the newer It's database and the files of its pages together. Putting back only the database would not do: a page published again on the older It can have written its files where the newer database expects others, and the newer It would then show the older bytes under the newer version.

On Linux and macOS, stop It with Ctrl-C where you started it with `it serve`, and paste these lines in the same way as the ones above:

```sh
(
  set -e
  live=$(cd -P "${IT_HOME:-$HOME/.it}" && pwd -P)
  saved="$live-after-upgrade"
  if [ ! -d "$saved" ] || [ -L "$saved" ]; then echo "There is no folder $saved to put back, so nothing was changed." >&2; exit 1; fi
  if [ -e "$live-replaced" ] || [ -L "$live-replaced" ]; then echo "$live-replaced is there already, so nothing was changed." >&2; exit 1; fi
  disk() { stat -c %d "$1" 2>/dev/null || stat -f %d "$1"; }
  quoted() { printf "'"; printf '%s' "$1" | sed "s/'/'\\\\''/g"; printf "'"; }
  for folder in "$live" "$saved"; do
    if [ "$(disk "$folder")" != "$(disk "$(dirname "$live")")" ]; then echo "$folder is on a disk of its own, apart from the folder it is in, so it cannot be moved whole, and nothing was changed. Move the folders yourself." >&2; exit 1; fi
  done
  it service uninstall
  trap 'if [ $? -ne 0 ]; then echo "The background service is stopped and not registered. Once the folder is as you want it, run it setup to start it again." >&2; fi' EXIT
  if [ -e "$live/backend/lock" ]; then echo "It is still running, so nothing in its folder was changed. Stop it, and run these lines again." >&2; exit 1; fi
  cd /
  if ! mv "$live" "$live-replaced"; then echo "It's folder could not be moved aside, so nothing in it was changed. Close whatever has a file open in $live, and run these lines again." >&2; exit 1; fi
  if ! mv "$saved" "$live"; then
    if [ -e "$live" ] || [ -L "$live" ]; then echo "The kept folder could not be moved into place, and something is now at $live, so It's folder was left at $live-replaced and the kept folder at $saved. Look at what is at $live before you move anything." >&2
    elif mv "$live-replaced" "$live"; then echo "The kept folder could not be moved into place, so It's folder was moved back and nothing in it was changed. Close whatever has a file open in $saved, and run these lines again." >&2
    else printf '%s\n' "The kept folder could not be moved into place, and It's folder could not be moved back either. It's folder is now $live-replaced, and the kept folder is still $saved. Once nothing has a file open in it, move It's folder back with: mv $(quoted "$live-replaced") $(quoted "$live")" >&2; fi
    exit 1
  fi
  echo "It's folder is the one that was kept, and the one it replaced is in $live-replaced."
)
```

On Windows, stop It with Ctrl-C where you started it with `it serve`, and paste this block whole:

```powershell
& {
  $ErrorActionPreference = 'Stop'
  function Get-RealPath($path) {
    $item = Get-Item -LiteralPath $path -Force
    while ($item.LinkType) {
      $path = [IO.Path]::GetFullPath([IO.Path]::Combine((Split-Path -Parent $item.FullName), @($item.Target)[0]))
      $item = Get-Item -LiteralPath $path -Force
    }
    $item.FullName
  }
  function Get-Entry($path) {
    Get-ChildItem -LiteralPath (Split-Path -Parent $path) -Force | Where-Object { $_.Name -eq (Split-Path -Leaf $path) }
  }
  function Test-Link($entry) {
    ([bool]$entry.LinkType) -or (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)
  }
  $given = $env:IT_HOME
  $folder = if ($given) { [IO.Path]::GetFullPath([IO.Path]::Combine((Get-Location -PSProvider FileSystem).ProviderPath, $given)) } else { Join-Path $HOME '.it' }
  Push-Location $env:TEMP
  try {
    if ($given) { $env:IT_HOME = $folder }
    $live = Get-RealPath $folder
    $saved = "$live-after-upgrade"
    $replaced = "$live-replaced"
    $kept = Get-Entry $saved
    if (-not $kept -or -not $kept.PSIsContainer -or (Test-Link $kept)) { throw "There is no folder $saved to put back, so nothing was changed." }
    if (Get-Entry $replaced) { throw "$replaced is there already, so nothing was changed." }
    it service uninstall
    if ($LASTEXITCODE -ne 0) { throw 'The background service could not be stopped, so nothing was changed.' }
    try {
      if (Get-Entry (Join-Path $live 'backend\lock')) { throw 'It is still running, so nothing in its folder was changed. Stop it, and run this again.' }
      try { [IO.Directory]::Move($live, $replaced) } catch { throw "It's folder could not be moved aside ($($_.Exception.Message)), so nothing in it was changed. Close whatever has a file open in $live, and run this again." }
      try {
        [IO.Directory]::Move($saved, $live)
      } catch {
        $why = $_.Exception.Message
        if (Get-Entry $live) { throw "The kept folder could not be moved into place ($why), and something is now at $live, so It's folder was left at $replaced and the kept folder at $saved. Look at what is at $live before you move anything." }
        try { [IO.Directory]::Move($replaced, $live) } catch {
          $back = "[IO.Directory]::Move('{0}', '{1}')" -f $replaced.Replace("'", "''"), $live.Replace("'", "''")
          throw "The kept folder could not be moved into place ($why), and It's folder could not be moved back either. It's folder is now $replaced, and the kept folder is still $saved. Once nothing has a file open in it, move It's folder back with: $back"
        }
        throw "The kept folder could not be moved into place ($why), so It's folder was moved back and nothing in it was changed. Close whatever has a file open in $saved, and run this again."
      }
      "It's folder is the one that was kept, and the one it replaced is in $replaced."
    } catch {
      throw "$($_.Exception.Message) The background service is stopped and not registered. Once the folder is as you want it, run it setup to start it again."
    }
  } finally {
    $env:IT_HOME = $given
    Pop-Location
  }
}
```

To go forward, start the newer It from the folder that is back, which registers the background service again. On Linux and macOS:

```sh
"${IT_HOME:-$HOME/.it}/bin/it" setup
```

On Windows:

```powershell
& (Join-Path $(if ($env:IT_HOME) { $env:IT_HOME } else { Join-Path $HOME '.it' }) 'bin\it.exe') setup
```

When you no longer need the folder whose name ends in `-replaced`, or the one whose name ends in `-after-upgrade` once you have settled on the older It, delete it yourself. It never removes a folder it did not make.

The steps on Linux are tested as they are written here, by a test of It's own, which pastes them into sh, bash and zsh. It keeps a copy as an upgrade does, loads newer functions with fields the older ones do not know and writes data that uses them, and runs the lines above unchanged: once where the background service cannot be stopped, once where It's folder cannot be copied whole, once more to see that the copy cut short is refused and left as it is, once to put the copy back, once more to see that a second run refuses and changes nothing, and once where It's folder is reached through a link in a folder with a space in its name. It then starts the older It on the copy, opens the page that was there, pairs again a display that was signed out since the upgrade, and puts the kept folder back to find the newer pages as they were. It also picks between two copies by the rule above, sees the lines refuse a folder whose stored files or whose database's journal are a link, refuse a copy that is not there before the background service is touched, and say how to start the service again where It is found still running, runs them with a relative `IT_HOME`, and sees the folders fail to move: It's folder held where it is, the kept folder failing so that It's folder is moved back, the kept folder moved only in part so that It's folder is left aside rather than moved into what was left, and both left where the lines say. The steps on macOS and Windows, and installing an older release from GitHub, are not run by that test.

## How long things are kept

| What | How long |
|---|---|
| A page, with its state | Until you delete it, with `it delete <id>` or on the site |
| Earlier versions of a page | The nine newest, which with the one that is shown makes ten versions kept. An older one goes when a newer one is published |
| What was done on a page | A week after an agent was given it. A month if no agent ever took it. Where its machine set it aside after tries that came to nothing, the bar above the page says the day it goes |
| A file a page sent with an action, or that was sent with a workspace's start or with what was typed to a workspace | As long as its action. One whose action was never sent goes after eight days. All of them go with their page, and when you erase everything |
| What has arrived of a file that is sent in parts, before the rest of it has | A day from its last part, and then until the next part of any file arrives. Ten minutes where the disk has no room for another file. It goes with its action, its page or the publish it is of, and when It stops |
| A notification | A month. One sent to every display keeps which displays it was for, those there when it was sent, with a row in each of their trays that goes with it, and that says when a paired screen saw it or put it away for itself |
| What each tab of a display last said of itself: whether it was visible, which page it showed and its version, and when | Two and a half minutes from when the newest of it was said, and at most sixteen tabs. What a display said last is dropped when it next speaks, or at the hourly cleaning once it has run out, so a display that was closed keeps it for an hour or so at most. Gone when the display is forgotten |
| When you last used a display: clicked, tapped or typed there | One time per display, written over each time a tab of it says you used it, as of when you did. In the records download. Gone when the display is forgotten |
| Whether a display is open to agents | Until you change it. In the records download, as `agents`. Gone when the display is forgotten |
| When you last changed that, and when you last changed whether an agent app is connected on a machine, its Auto-wake and how it is reopened | One time for each, written over each time you change it, so that an older press that comes late does not undo it. Gone when the display is forgotten, or the machine's record goes |
| The page a display is locked to | Until it is unlocked, or that page is deleted, which ends the lock. Gone when the display is forgotten |
| A workspace, with what you asked, the folder and mode it was started in, its name and how its start went | Until it is removed. Archiving keeps it. A workspace whose start waited for files that never all arrived goes with them, unseen. With five hundred workspaces, starting another removes the one archived longest ago, with everything of its own. All of them go when you erase everything |
| A workspace's messages: what you typed to it, what the small page of a call sent when you answered there, with the call's sentence, and what its agent said with `it say` | The newest two hundred of each workspace. All go with the workspace |
| A workspace agent's line of what it is doing | Its last five lines. All go with the workspace |
| A call an agent made for you with `it attention`, for a page or for a workspace: its sentence, and its small page where it carries one, as one file of at most 64 KB beside the page's versions | The one call that is open for each page, until it is answered, put away by you, taken back, replaced, ended by a stop or, where it is its sentence alone, until you open its page. One whose small page never arrived goes within two hours. Of one you put away, its sentence is kept with its page until its agent has been told, with the next thing you do or type for it, or until it calls again or takes the call back. All go with their page or their workspace |
| The start of a workspace, as something its machine was given | A week after its machine began it, as with what was done on a page |
| The models each agent app on a machine has, by the app's own names, with the efforts each takes and which provider it is reached through | The app's last answer, up to a thousand for each app, written over with the next. Gone when the machine is revoked |
| The folders a machine's conversations ran in | The forty used most lately, as that machine's connector last said, with the folder of each workspace started there. Gone with the machine's record |
| How large a display's window was, as its newest tab said | One size per display, written over each time a tab says it, and kept when what the tabs said has run out. Gone when the display is forgotten |
| A publish that was begun and never finished | An hour. Completing it is allowed for thirty minutes |
| The outcome of a publication | Thirty days from when publishing began, or until its page is deleted. A repeated completion returns that outcome even after the content version has gone |
| A page deletion receipt, with its title and id | Until seven days after completion, or until you erase everything. Unfinished deletions are kept and retried |
| A browser's pairing | For as long as the browser is used, and a year after it was last used, unless you end it sooner |
| The still picture of a page that its card shows | One for screens shown as light and one for screens shown as dark, each the newest made, of at most 300 KB. Shown until a newer one is made, and only while the page is still the conversation's that had it then; gone when the page goes back to an earlier version. Gone with the page, and when you erase everything |
| A showing of a page | Until nothing has asked under it for ten minutes, and a day at most. The site then shows the page again by itself, with what you had typed in it. A record of the showing, with which page and version was shown on which display and when, is kept for a week from when it began: by it a page that stood open in a tab all that while is still given what was typed in it. Where the page is published again with only its styles changed, the showing goes on, of the new version: it is moved on before the open document is asked to take the new styles, and stays of the new version where the document cannot, which the site then shows afresh. It ends at once when It stops, and a moment after the page is deleted or its display is signed out, as the second paragraph under this table says |
| Whether a turn of a conversation is running, as its machine said: since when, and when it ended | Kept for a conversation that was handed something you did on a page, and for one whose agent app says that a turn of it is running, which Claude Code and Codex do of every turn, and for one whose run was cut off as It stopped on the machine: one record under each id its pages know it by, at first as many as three for a conversation that was handed nothing, and those of two that came to be one are kept together, which the next turn is written over. A turn that ended goes a week after it ended. A machine has room for two hundred of these, and one more takes the place of the turn that ended longest ago, or of the one running longest where none has ended. All of a machine's go when It is started again there, and when the machine is revoked |
| A machine you revoked | Its record for a month, and for as long after that as a page it made is still there |
| When each conversation was last heard from again on each machine, by which a machine's clicks that were set aside are given back, and a delivery that gave up just before is told from one that gave up after | A month after the last time, and no longer than the machine is one of yours |
| The key of a display you forgot | Refused for 90 days, so that the browser that held it has to be paired again to be a display |
| The background service's log | Its newest few megabytes |
| What was removed, inside the database's file | About an hour more. The next paragraph says what that means |
| The backend program's note of a task it ran in the background | About an hour after the task ran, and then, as with anything removed, about an hour more inside the database's file |

Removing something takes it out of what It shows and answers with at once. Inside the database's own file it takes longer to go: what was removed can still be read there for about an hour, counted while the backend program runs, by whoever can read the file, and traces of it can stay in the file's unused space after that. A file a page sent with an action is not in the database: it is a file in `content/`, which is removed as soon as the part of It that keeps pages' files is told, and the telling is tried again until it is done. What is kept of it with its action, its name, kind, size and checksum, stays in the database's file for about an hour more, as the action does. The copies kept from before an update are copies of the whole file, and hold all of it for as long as they are kept. [What It protects, and what it does not](what-it-protects.md#what-is-removed-can-be-read-in-the-databases-file-for-a-while) says all of this in full.

One thing follows a moment later, and not at once: the address of a showing that was already open. Deleting a page, erasing everything and signing a display out are recorded in the backend, and from that moment the page is in no list, nothing can be done on it and no display is let open it anew. The part of It that serves a page's files is then told, in a step of its own that starts as soon as the deletion or the sign-out is recorded, and until it has heard, the address still answers with the files to whoever holds it. Measured on one computer, over forty deletions, it went on answering for between three and six hundredths of a second after the deletion was asked for. Where the telling fails it is tried again after five seconds, then after ten, then twenty, and so on, with an hour at most between two tries, and where the backend stopped before it could try at all, within about seven minutes of running again. However long that takes, the address stops answering as the table says: ten minutes after anything was last asked under it, and a day after the showing began at the latest.

A browser that signs itself out waits a few seconds to hear that it was told, and says so where it was not. Deleting a page from the site says nothing more once the page has gone from the screen. A deletion counts as finished only when the page's records are removed and the content service confirms its files are gone, and one that keeps failing to finish is named on the Pages screen, with what that means, until it goes through.

`it delete <id>` waits up to five seconds for that confirmation after the request is accepted, including time waiting for replies. Its JSON contains `deleted` only when confirmed; otherwise it reports `pending` or `retrying`. `it delete <id> --status` checks the latest deletion of that id without deleting anything. Receipts remain available after a restart, and an unknown or expired receipt is never treated as success.

A defensive cleanup runs again after twenty minutes for uploads that were under way. Uploads cannot restore a deleted page after the first cleanup is confirmed.

## How much It takes

A page that sends a photo or any other file attaches it to an action as the file it is, and It keeps it beside the action: no file is to be cut up or written into the data as text. Whatever goes past one of these is refused, in a sentence that says which, and what is already kept is left as it is. There are two exceptions, which the paragraph under the table describes: a display past the twenty-fifth may take the place of one that is there, and a browser past the fiftieth always does. Sizes are counted here as the program's own messages count them, in units of 1,024: a KB is 1,024 bytes, a MB is 1,024 KB and a GB is 1,024 MB.

| What | The most |
|---|---|
| Pages | 500, and 100 GB of their files in all, with every kept version counted, unless It was set up to keep another amount. From 450, Pages says how many It holds, and at 500 every view of the site says that an agent can make no new page until you delete some, and an agent whose page is refused is told what you and it can do |
| One version of a page | 500 files and 4 GB, with no file over 2 GB. A file's path is at most 300 bytes, and the paths of one version are at most 64 KB together |
| A page's state | 512 KB as JSON, with what the page stored for itself counted in. A page stores at most 5,000 values, each at most 32 KB |
| What one action carries | 32 KB of data, and beside it up to 10 files, each at most 1 GB and 2 GB together. The names of its files count toward the 32 KB |
| Files pages sent with actions | 20 GB in all, those still on their way included, unless It was set up to keep another amount |
| The disk It keeps its folder on | 2 GB of it is always left free, unless It was set up to leave another amount |
| Actions waiting for an agent | 500 on one page, and 5,000 in all. One more is refused until an agent has taken some |
| Publishes begun and not finished | 50 |
| A title, and a page's id | 200 characters, and 64 |
| A notification | 1,000 characters, and four buttons |
| A display's name, and a machine's | 60 characters, and 80 |
| Machines | 25 |
| Displays | 25 |
| Paired browsers | 50 |

It keeps every file of a page and every file a page sends on the disk of the machine it runs on, in `content/` in its folder, and the database it keeps beside them needs room to be written. So whatever the amounts above say, nothing is taken that would leave that disk with less than 2 GB free: a publish or a click whose files would go past that is refused, with a sentence that says how much It leaves free, and the files that are kept already are left as they are. Three settings change the three amounts, each a number of GB: `IT_PAGES_GB` for the files of pages, `IT_ACTION_FILES_GB` for the files pages sent with actions, and `IT_KEEP_FREE_GB` for what It leaves free. The background service takes them from the environment it was registered in, as it takes `IT_PORT`, so set them where you run `it service install` again, as in `IT_PAGES_GB=500 it service install`, and It keeps them from then on, through its updates. A setting that is not a number of GB is refused, by its name, before the service is registered with it.

Where there are 25 displays already, another is let in only if room can be made for it by letting one go. The one to go is the one longest unopened among those that were never named, take no notifications and have not been open for ten minutes. Failing that, it is the one that has gone longest unopened, if that is a month or more. Where there is neither, the new display is refused, and you forget one on the Displays page first. Letting a display go also ends what its earlier pairings let in, while the browser asking stays paired. A paired screen makes room only by letting go of a display of its own, and is refused where it has none to let go. For a fifty-first paired browser room is always made, by ending the one that has gone longest unused.

It also counts how fast things come, so that one page or one command that has gone wrong cannot use up what the rest need. What comes too fast is refused with `rate_limited`, and is taken when it is sent again a moment later.

- The site takes 60 actions from one page at once, and then fifteen a second, which is more than a person clicks at their fastest. What a page stores for itself is taken apart from its actions: 40 writes at once, and then forty a second. The script in a page sends what the page stored within a moment as one write, and no more than twenty writes a second from one display, so a page that stores faster than that has its values held and sent together a moment later, and none of them is refused for it.
- It takes 120 actions from one page before it slows that page to one a second, and 240 from all pages together before it slows them to two a second. An action that It refuses for coming too fast, while the page that sent it is still open, waits in the browser and is sent as It takes it, after the ones from that page that were waiting before it, so a page played quickly has its clicks taken late rather than lost. A browser keeps at most 100 actions from one page waiting to be sent, and 200 from all pages together. An action past that is refused, and so is one past the site's own count above. The page is told, and the page's bar says how many of its actions were not sent, and why. What pages store for themselves is counted apart from their actions: 600 writes from one page before it slows that page to sixty a second, and 1,200 from all pages together before it slows them to a hundred and twenty a second. What actions carry is counted too: 4 MB at once, and then 512 KB a minute. Files sent with actions are counted apart: 4 GB at once and then 2 GB a minute, and 30 actions with files from one page at once and then one a second.
- Your agents together may publish 30 times at once and then once a second, and ask the displays to show a page as often. They may send 15 notifications at once and then one every two seconds.
- Your screens together may open pages 60 times at once and then twice a second. If an older site asks for live previews, each display may start 120 at once and then four a second. Those requests count separately from opening a page and from previews on other displays. An older site can retry a preview when its turn comes. Previews do not count as pages shown in the usage counts.
- A showing's files may be asked for 3,000 times in a minute, and all of your showings together 30,000 times. A page of the most files loads several times over within that. Past either, the pages' port answers 429 until that minute is over.
- A publication has thirty minutes for its files and completion, including retries. A file of more than 25 MB is sent in parts of 16 MB, one after another, and each file or part gets a minute plus its size at 20,000 bytes per second. A part that does not arrive is sent again, and the file goes on from there. The thirty minutes are for the whole page, so a page of the largest size takes a connection of about 2.5 MB a second to arrive in time; on the machine It runs on, it takes seconds. If a completion answer is lost, the command asks for the same outcome again. If It remains unreachable, running the identical command again resumes the saved publication. The local note holds only a digest of the request, an operation id and its time, under `publication-pending/` in It's folder. It goes when the result is known, or when everything is erased on the host. On a joined machine it stays until the command is tried again or It is uninstalled. After thirty days, the command asks you to check the page before removing the note and trying again.
- The files of one version may be uploaded 1,500 times in a minute, and all uploads together 6,000 times, with each part of a large file counted as one upload. That is twice and more what a version of the most files and the most bytes takes. Past either, an upload is answered 429, and the `it` command waits and sends the file again, up to five times more, before it gives the publish up as `rate_limited`.
- Your agents may change state 200 times at once and then ten times a second. Such a change stores the agent's part of the state again whole and sends it to every display that shows the page, so it is counted by the size of that part as well: for one page, 8 MB at once and then 2 MB a minute, and twice that for all pages together. What a page stores for itself is stored and sent value by value, so a write of the page's is counted by the size of the values it changed, by the same measure and apart. The name of a value a page took away is kept, with no value, until a thousand such names have gathered on the page, so that every display that shows the page is told that the value went.

## What a paired browser keeps

A paired browser keeps a little in its own storage, under the address it opened the site at.

- It keeps the cookie that is its pairing.
- It keeps a key that says which display it is, a token with which that display can sign itself out, and the ids It has for you and for the browser's pairing, which say nothing of who you are. A browser paired as a screen keeps that it is one, so that it is shown how to be a screen again should its pairing end.
- It keeps page clicks, typed messages you have sent, and notification answers until It confirms them, under the browser's current pairing. It keeps at most a hundred requests, and thirty for one page or notification. They are tried again when the site is next open in that browser, and a request that a tab was sending when it was closed is sent from any other tab of that browser that has the site open, once the closed tab's hold on it runs out. A click made within a few seconds of a click on the site itself is held for those seconds, so that the site can tell which of the two the browser says was just made; a tab that is hidden or closed in that time sends it as it goes, as one with no sign that anyone had just used the page, and it is still kept until It confirms it. Signing out, ending the pairing or pairing again clears its pending requests. A browser discards requests it considers more than a week old. Where a request is given up with no page there to say so, because it was too old to send or It refused it for good once its page had gone, the site says how many were given up, under the same pairing only, until you dismiss the notice. For that the browser keeps the count and the id of the pairing, and nothing of what the requests carried, and clears it with the pairing. When the site starts and does not yet know which pairing it has, it keeps a separate count for each pairing the requests were made under, and once it knows, it keeps only that pairing's count and clears the others. For page clicks and typed messages, the backend also limits retries to a deadline it issued before the first dispatch, at most seven days later, regardless of the browser's clock. A request saved without such a deadline can confirm an existing receipt, but is refused if It no longer has one. With each request the browser keeps when you made it, by It's clock as the browser last heard it, and how far out that can be, and sends both with the request each time, so that a request that waited is taken as made when you made it: a Stop pressed after that goes for it, it reopens a conversation only as recently made work does, and an agent is told that time. The browser learns It's clock from its heartbeat, which it times by a clock of its own that only goes forward: It's answer is taken as given halfway through, give or take half the time the heartbeat took, and a heartbeat that took longer than two seconds is not learned from. The browser times the heartbeat by its ordinary clock as well, because in some browsers the clock that only goes forward stands still while the computer sleeps, and whatever the two disagree by is added to how far out the time can be, so that a heartbeat the computer slept through is not learned from at all. From then on the browser carries It's time forward by that same clock, so that changing the browser's own clock does not move it, and only makes the time less certain. It keeps the latest moment the browser's word leaves open, so that a request is dropped by a Stop, or left out when Auto-wake reopens conversations for the day before, only where it was certainly made before, and is otherwise taken as anything is that arrives after. It believes that time only within bounds. A request is never taken as made later than It received it, nor earlier than the browser was paired or more than eight days before it arrived. A browser that has not yet heard It's clock closely enough since the site was opened sends no time, and so does a site from before It kept one: such a request is taken as made when it arrived. The browser sends the time only to an It that has said it takes it, and keeps it until then, so that a site newer than the functions It runs still has its requests taken. How long It keeps what was done on a page still goes by when It received it. A notification accepts only one answer; a removed notification cannot be answered again. A typed message that It refuses goes back into the box it was typed in, to be mended, and the reason is said. Where something else has been typed there since, it is said beside the box instead, until you send another message.
- It keeps the files a page sent with a click that is not confirmed yet in the browser's IndexedDB, beside the click, and lets go of them with it. Both are kept as the click is made, before the files are read for the checksums It takes them by, so that a tab closed while a large file is read loses neither. Some browsers copy a file to keep it, which takes them some seconds for a film. Where the tab is closed meanwhile the click is found without it, and the site says that it could not be sent. Before it says so of any click found without its files it asks whether that click has arrived, as one may have that a browser ended by force had not written down as sent. It keeps at most 4 GB of them, the files of two of the largest actions, and a click past that is refused at once. Where the browser keeps none, as some private windows do not, the click is sent from the tab while it is open, and the page's bar says that it is not saved. A tab uploads four files at a time. A file is uploaded whole where that is no more than the connection takes in some seconds, and is sent again from its start where the connection dropped meanwhile. A larger one, and one that was cut off, is sent in parts, each as large as goes in some seconds and none over 16 MB, and goes on from the part it had reached, in another tab as well and after this one was loaded again, for as long as It keeps what has arrived of it.
- A browser paired as yours keeps what Pages goes by there: which cards you opened and when, for the dot before a card's name; whether the cards that are at work or need you lead; what you last started an agent with, your favourite models, and whether you stay on Pages after a start; and which calls you put off with Later. None of it is sent to It, and another browser of yours keeps its own.
- It keeps, for each tab and until the tab is closed, what you typed to an agent there and did not send, the last five things you sent from the box above each page, and which starts you stayed on Pages after, so that they are there when the site is loaded again in that tab. Where the site has to start again by itself, or you press Start again as something went wrong in it, what you had typed in the page that was open is kept so too, until it has been offered to you to copy. A file that was attached is not kept so. All of this goes when the pairing ends, as when you sign out, and what you did not send is never sent to It.
- It keeps when the last page it brought up was asked onto it, so that each is brought up once, and, on a phone, the corner you moved an agent's button to. Neither is sent to It.
- Where you turned notifications on, it keeps the site's script that shows them while the site is closed.
- Once you have five pages, the bar over your pages, in a browser paired as yours, asks once for a star for It on GitHub. When you follow that link or put the ask away, the browser keeps a note that it was answered, and is not asked again. The note says nothing more, and is not sent to It. The link is a plain one to `https://github.com/Aaryan-Kapoor/it`, which carries nothing of your It and opens only when you click it, and the site fetches nothing for the ask.
- It keeps a value that lets every tab see when notifications were turned off, so that automatic repairs leave that choice alone. It clears that value only when you turn notifications on again successfully.
- When a pairing of that browser ends, it keeps the name of the cookie it held for a day more, in a list of at most twenty such names. A name is no secret and opens nothing: with it the browser asks again for that cookie to be cleared, should an answer that was on its way have put it back.
- What it keeps of a file may be only where the file is on the device. One that is changed, moved or deleted before it was sent cannot be sent any more. It is tried for a minute to a minute and a half, in case it can be read again, and once its page was left for an hour or a little longer. Only the time in which the site is open and the device awake counts, and the browser keeps with the click how long that has been. Then the click is given up. The page says so, and where it was left or its tab was hidden, the site does.

Erasing everything, in the site's settings, makes each browser let go of all of that, in every tab the site is open in: the cookie that is its pairing, everything in its storage but the names of the cookies it held, the files of unsent clicks among it, and, where notifications were on, the script that shows them, with any notification of It's that is still showing. The names are kept for a day more, as the list above says, and so they are after a sign-out. The browser that asked does so at once. Every other does so the next time the site is opened in it, and one that was offline does so when it comes back: it asks whether It still holds anything for you, is told that it does not, and names the pairing it had, so that its cookie is cleared. Nothing that was under way in a tab at that moment writes any of it back. What a browser keeps for itself of your having used the site, such as its history and whether it lets the site notify you, stays until you clear it there. Clearing the site's data in a browser removes what the site kept at any time.

## Erasing everything

The site's settings can erase everything It holds and leave It installed. It is done as you ask for it or not at all: where the browser cannot reach It, Settings says that nothing was erased, and nothing is erased later. Afterwards It is as it was before it was first set up: every browser is unpaired and every machine forgotten, and `it setup` followed by `it site` begins again.

Erasing ends what every display and machine can do at once, and then removes every page, its files, the files sent with its actions and every record of them, every workspace with its messages, with the copies of the database that It had kept from before an update when it was told of the erasing. On the computer It runs on, what It had noted of your conversations goes as well: `conversations.json`, which has the folder each was held in, `heard.json`, `aliases.json`, `t3-threads.json`, `t3-asked.json`, `t3-unanswered.json`, `t3-launched.json`, `journal.jsonl`, `cut-off.json`, `stopped.json` and `tour-pictures.json`, which has where each picture of the tour's whiteboard was written. A picture still in a folder of yours then stays there, since It can no longer tell it for its own. The service removes these notes again once its connector has stopped, since the connector may write them from memory as it ends. If removal fails, the service keeps it pending on disk and retries before starting another connector, even after a service restart. A page published afterwards that It refuses notes nothing of its conversation. Each paired browser lets go of what it kept, as [What a paired browser keeps](#what-a-paired-browser-keeps) says. Some things stay:

- What was removed stays inside the database's file for about an hour more, and traces of it can stay in the file's unused space after that, as [How long things are kept](#how-long-things-are-kept) says. For about an hour after a task has run, the backend program also keeps its note of it, which holds ids of records of It's own, for some tasks the id an agent app gave a conversation, and no person's.
- A copy of the database that It makes before the backend program has run for about two and a half hours since everything was erased still holds what was erased, as the database's own file does for that long. It removes such a copy once that time is over, whether or not a later copy exists, so the way back that copy gave lasts only until then.
- The content service keeps two notes, by ids alone, so that nothing from before can be used: that every display was signed out, which it clears away the next time a page is shown more than a day later, and that the files were deleted, which it clears away the next time something is deleted more than an hour later.
- The program stays, with its settings, its keys and its log, which holds ids and counts and nothing that was on a page.
- `runs.json` stays for as long as a turn that It reopened may still be running: it names that conversation and its process, which is what keeps It from reopening the conversation a second time beside it, and it goes when the turn has ended.
- A computer that had joined keeps its own notes of its conversations, the folders in `conversations.json` among them. It is told that It no longer knows it, and not why. `it uninstall` there removes them with everything else, and so does deleting those files.
- A copy of the folder that you made yourself, and the records you downloaded, are yours to remove.
