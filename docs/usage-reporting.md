# Usage reporting

It reports counts of how it is used, so that the person who makes it can tell how many installations are in use, what they are used for, and where something fails. It counts the use of specific controls on its own site. It never reports what is on a page, what anyone clicked or typed there, or who you are. This page says what the program on your machine sends, what a receiver could learn from it, and what the receiver at `itcan.do` keeps.

Reporting is on unless you turn it off, and it begins with the installation: the first `it` command, or the first start of the background service, gives the installation a random id, and counts are sent from then on. Nothing is printed about it in a terminal. It is said in three places: on the first screen of It's site, in one line that links to the privacy policy at `https://itcan.do/privacy`; in that policy; and on this page.

`it help`, `it version`, `it skill`, the `it service` commands and `it telemetry` never begin it, and neither do the commands that agent apps run as hooks. So someone who runs `it telemetry off` before anything else is never given an id at all.

## Turning it off

Any of these stops events from being recorded and sent, and discards whatever was waiting to be sent:

- Run `it telemetry off`. `it telemetry on` turns it back on, and `it telemetry` by itself says whether it is on, and why.
- Set `IT_TELEMETRY_ENABLED=false` where an `it` command will run. The values `0`, `off`, `no`, `n` and `disabled` do the same, in capitals or not, and with or without spaces or quotes around them.
- Set `DO_NOT_TRACK=1` where an `it` command will run. Any other value does the same, except an empty one and `0`, `false`, `no` and `off`.

Reporting is also off wherever `CI` is set, which is how a machine that builds and tests software marks itself. An It installed there is tried and taken away again, and is nobody's installation. `CI` is read the way `DO_NOT_TRACK` is, and it does not turn reporting off where `IT_TELEMETRY_URL` names an address to send to, which is how a test of reporting runs on such a machine. Everything said below of the two variables holds for it too.

### Off is one file

Reporting is off when something named `telemetry-off` exists in It's folder, which is `~/.it` unless `IT_HOME` names another. `it telemetry off` makes that file, and `it telemetry on` removes it. The file holds one word that says what turned reporting off: `command`, `IT_TELEMETRY_ENABLED`, `DO_NOT_TRACK` or `CI`. Every `it` command looks for it before it records anything, and so does the background service, on every system. Nothing that It writes anywhere else can turn reporting back on, and making the file by hand turns it off as well.

### A variable wins

The program that does the sending is It's background service, which is not started from your shell. Installing the service copies neither variable into it, on any system, so the service goes by the file. The first `it` command that finds either variable set therefore makes the file, with the variable's name in it. From then on reporting is off for the whole installation, in every shell and for the service, until you run `it telemetry on` somewhere the variable is not set.

While a variable is set where a command runs, that command records nothing, whatever the file says. `it telemetry on` is refused there: it says which variable is set, changes nothing, and asks you to run it again without the variable.

`it telemetry` names the true reason. If a variable is set where you ask, it names that variable. Otherwise it says what the file says, so someone whose reporting was turned off by `DO_NOT_TRACK` is told `DO_NOT_TRACK`, in whichever shell they ask.

If the file cannot be written, because the disk is full or the folder cannot be written to, a command that has the variable still records nothing, but the background service has not been told. `it telemetry` says so in a note when that is the case, and `it telemetry off` fails with a message instead of saying that reporting is off.

### What turning it off and on does

The background service looks for the file every five seconds. When it finds reporting off, it gives up at once any request that is under way and discards what was waiting to be sent.

Once `it telemetry off` has returned, no new request begins. A request that had already begun is given up within five seconds, and may have arrived by then. `it telemetry on` returns only once the new id is written down and no request can begin under the old one. A `telemetry-off` made by hand is found at the service's next look.

Turning reporting off also forgets the installation's id, and turning it on always makes a new one, even when reporting was on already. Every event remembers which id it was recorded under, and an event recorded under any id but the current one is never sent. So nothing recorded before you turned reporting off is sent after you turn it on again. What happens between a screen and It is noted by the backend first, without an id, and taken from it by the service a few times a minute. The service counts none of those notes that waited there when it started, or that waited when it found the id to be another than the last time it took them: either may be from before you turned reporting off, so a few counts from the moments around a start are given up for that.

### When a sender stops unexpectedly

A sender leaves a short-lived record in `telemetry-sending` while it decides whether to send. If it exits before removing that record, the next sender recovers it once the system confirms that its process has ended. A live process, or one that cannot be checked, keeps its record regardless of the file's age.

An empty record carries no owner. Once it is more than ten minutes old, the next sender recovers it and sends the waiting counts under the same reporting identity. A younger empty record is left alone.

A nonempty record that cannot be read still stops reporting until you clear it. If you want reporting to resume, run `it telemetry off` and then `it telemetry on`. This discards waiting counts and starts a new reporting identity.

## What is sent

Each event is a name, the hour it happened in, an id of its own, and the properties in this table. Every property is one of the listed values, or has the fixed shape the table gives for it: there is no free text anywhere in an event, and the program refuses to send an event that holds anything else. Where a number is counted it is sent as a band, never as the number.

Three properties have a shape and no list, and all three are of a failure of It's own: `kind`, the name of an error's class; `code`, the system's code for what went wrong; and `frames`, the places in It's own published source where the error was thrown. [What a failure says](#what-a-failure-says) describes each. An error's own words are never sent, because they can quote a path, a title or whatever the error was given.

The agent apps are named as `claude-code`, `codex`, `openclaw`, `hermes`, `opencode` and `pi`. An app It does not know is `other`, and `unknown` means the command was not run inside any.

| Event | Sent when | Properties and their possible values |
|---|---|---|
| `service.started` | The background service starts, including each time it is restarted, and once a day while it runs | `version`: the three numbers It's version begins with, such as `0.1.0`. `os`: `linux`, `macos`, `windows` or `other`. `arch`: `x64`, `arm64` or `other`. `installed`: `script` when the program is running from the folder the install script puts it in, `source` when Node or Bun is running it, whether from a checkout or from a copy of its files anywhere else, or `other` |
| `machine.seen` | With `service.started`, on every machine that runs It's service | `role`: `serves` for the machine It runs on, `joined` for one that joined it. `os` and `arch`, as above. `linux`: the family of Linux, one of `debian`, `fedora`, `arch`, `suse`, `alpine`, `nix` or `other`, and `none` on another system. `wsl`: `true` or `false`, whether that Linux runs inside Windows. `container`: `true` or `false`. `shell`: your account's shell, one of `bash`, `zsh`, `fish`, `sh`, `powershell`, `cmd` or `other`, and `unknown` where the system does not say |
| `app.seen` | The service has looked at which agent apps this machine has, as it starts and once a day, once for each app found | `agent`: the app. `addon`: how It's add-on for it stands, one of `connected`, `needs_approval`, `unavailable`, `too_old`, `error` or `not_connected`. `version`: the three numbers the app's own version begins with, or `unknown`. `wake`: `true` or `false`, whether closed conversations of that app are reopened on this machine |
| `installation.seen` | Once a day, on the machine It runs on | `pages`, `displays`, `machines` and `conversations`: how many of each this It holds, as one of `0`, `1`, `2 to 5`, `6 to 20`, `21 to 100` or `over 100`. Conversations count only those that have a page, once per agent app and conversation id, however many pages they have. No conversation id is sent. `network`: `off` when It answers this machine only, `lan` when it answers your other devices, `tailscale` when it answers your tailnet alone. `background`: `true` or `false`, whether It is registered to start by itself. `push`: `true` or `false`, whether any display has notifications turned on. `age`: how long this installation has been counting, one of `under 1 day`, `1 to 7 days`, `8 to 30 days`, `31 to 90 days` or `over 90 days` |
| `setup.finished` | `it setup` comes to its end | `led`: who ran it, `person` at a terminal, `agent` in a conversation, or `script`. `kind`: `new` for an It set up here for the first time, `joined` for a machine that joined an It on another computer, `again` where It was set up already. `service`: `registered` when It starts by itself, `none` when that was not asked for, `failed` when it was asked for and is not so. `apps`: how many agent apps have It's add-on, one of `0`, `1`, `2` or `3 or more`. `ssh`: `true` or `false`, whether it was run over SSH |
| `command.run` | An `it` command ends, other than the service itself and what agent apps run as hooks | `command`: which command, one of `create`, `update`, `list`, `read`, `delete`, `rollback`, `set`, `patch`, `state`, `say`, `open`, `notify`, `displays`, `wait`, `actions`, `action`, `ack`, `setup`, `site`, `network`, `status`, `whoami`, `service`, `login`, `logout`, `uninstall`, `skill`, `tour`, `triage`, `telemetry`, `upgrade`, `runs`, `updates`, `version`, `help`, `attention`, `doing`, `title`, `save` or `https`, and `other` for anything else that was typed. `by`: `person` at a terminal, `script`, or the agent app whose conversation ran it. `result`: `ok`, or the code of the problem it ended with, one of `invalid`, `limit`, `error`, `backend_program`, `unavailable`, `offline`, `busy`, `backend_silent`, `unauthenticated`, `timeout`, `stopped`, `settings`, `refused`, `record_unread`, `rate_limited`, `port_taken`, `not_set_up`, `lock_not_taken`, `lock_lost`, `checksum`, `not_found`, `forbidden` or `another_session`, and `other` for any other. `took`: how long it ran, in the bands of `after` below. Nothing typed after the command is sent |
| `page.published` | A page is put up, by an agent or by you, and the backend has confirmed it. The pages of It's own tour are not counted | `agent`: which agent app's conversation the command was run in. `change`: `new` or `update`. `kind`: `custom`, always, because It has no ready-made page templates. `size`: `under 10 KB`, `10 to 100 KB`, `100 KB to 1 MB`, `1 to 10 MB` or `over 10 MB`. `files`: how many files it is, one of `1`, `2 to 5`, `6 to 20` or `over 20`. `state`: `true` or `false`, whether it was given a state to start with. `actions`: `true` or `false`, whether its files call It to send something back. `pictures`: `true` or `false`, whether one of its files is a picture. `shown`: `true` or `false`, whether the same command brought it up on a display |
| `page.shown` | A display shows a page. A card's live preview of a page on the grid is not counted | `screen`: `phone`, `tablet`, `computer` or `tv`, as the display's browser names itself. `by`: `agent` when an agent had just asked that display for the page, `person` when you opened it |
| `screen.connected` | A display opens the site, after having been away for ten minutes or more | `screen`: as above. `sameMachine`: `true` or `false`, whether it reached It at the machine's own address |
| `display.paired` | A browser is paired and opens the site as a display for the first time | `screen` and `sameMachine`: as above. `first`: `true` or `false`, whether it is the only display there is |
| `answer.sent` | You do something on a page that is sent to the agent | `screen`: as above. `from`: `page` for something done on the page itself, `notification` for a button of a notification, `message` for words typed to the agent in the box above a page |
| `site.used` | One of the site's own controls is used, or one of two of its offers is shown, or the first page opened in a tab has said hello. Only the site's own buttons and keys around the pages are counted, never anything on a page, and how often is held down as [What the site says it used](#what-the-site-says-it-used) describes | `screen`: as above. `feature`: which one, as one word. `pill_hint` when the pill's first word to someone who has not used it is shown, `hint_try` when its Try it is pressed, and `hint_dismiss` when it is put away with its × or Escape. `news_open` when What's new is opened, and `news_done` when it is read to its end and Done is pressed. `composer_keyboard`, `composer_click` and `composer_other` when the composer is opened by a key typed on Pages, by pressing the pill, or in another way, such as dropping files on Pages. `start_pressed` when a start is sent, `start_no_app` when one is asked for and no machine has an agent app to start, and `start_failed` when one that was sent is refused or not answered. `calls_open` when the window of the calls is opened from the pill, and `call_later` when a call is put off with Later. `stop_pressed` when a workspace's agent is asked to stop. `upgrade_banner` when a machine's offer to update to a newer It is shown, and `upgrade_pressed` when its button is pressed. `page_under_250ms`, `page_250ms_to_1s`, `page_1s_to_3s` or `page_over_3s` for how long the first page opened in a tab took, from the site asking for it until the page's script said hello and was given its channel |
| `answer.delivered` | The backend has confirmed that your answer was handed over to an agent app for its conversation. For Codex's queue that is the queue accepting the answer, which can be before any turn has run | `path`: `heard`, `woke` or `waited`. `after`: how long after you answered the hand-over was confirmed, one of `under 1 second`, `1 to 10 seconds`, `10 to 60 seconds`, `1 to 10 minutes`, `10 to 60 minutes`, `1 to 24 hours` or `over 24 hours`. `agent`: which agent app the answer was for |
| `agent.woken` | An add-on reports a turn starting, a queue or T3 Code accepts a message, or an Auto-wake attempt ends. The result is recorded before the backend confirms delivery, as described below | `result`: `resumed`, `declined` or `failed`. `agent`: as for `answer.delivered`. `why`: `none` for `resumed`, and for `declined` or `failed` one of the words below that says what stopped the hand-over |
| `notification.sent` | `it notify` has sent a notification | `agent`: which agent app's conversation sent it. `buttons`: `true` or `false`, whether it has any. `sticky`: `true` or `false`, whether it stays until dismissed. `page`: `true` or `false`, whether it is about a page. `to`: `one` display or `all` |
| `notification.ended` | You answer a notification with one of its buttons, or put it away unanswered | `how`: `answered` or `dismissed`. `pushed`: `true` or `false`, whether it had been pushed to a display that was closed |
| `tour.shown` | `it tour show` brings up a page of It's own tour | `page`: which of the tour's pages, one of `start`, `menu`, `whiteboard`, `chess`, `checklist`, `drums`, `button` or `done`. `agent`: which agent app gives the tour |
| `tour.ended` | `it tour clear` removes the tour's pages | `seen`: how many of the tour's five things had been shown, one of `0`, `1`, `2`, `3`, `4` or `5` |
| `upgrade.available` | The background service learns that a newer version of It is out, from the same look it makes every half hour while that look is on (`it updates`). Each newer version is counted once while the service runs | `from`: the three numbers of this version. `to`: the three numbers of the newer one, as the releases name it |
| `upgrade.requested` | An update is asked for: with `it upgrade`, and not with `it upgrade --check`, which only asks whether one is out, or with the button on the site | `by`: `command` or `site`. `from`: the three numbers of this version. The version the site's request names is not sent |
| `upgrade.current` | An update was asked for, and this is the newest version already, so nothing was changed | `by`: as for `upgrade.requested`. `version`: the three numbers of this version |
| `upgrade.failed` | An update was asked for, and failed before anything was put in place | `by` and `from`: as for `upgrade.requested`. `reason`: `offline` where the release could not be reached or learned, `checksum` where what was fetched is not what its release says, `program` where the program that was fetched or the one here would not do, `unsupported` where this It is not one an update replaces, such as one run from its source, and `other` for anything else. The error's own words are never sent |
| `upgrade.done` | A newer It has been put in place of this one. That It then runs as the new version is not said here: it is said by the next `service.started`, whose `version` is the new one | `from` and `to`: the three numbers of each version. `by`: `command` for `it upgrade`, `site` for the button on the site. `result`: `ok`, or `failed` when the new version is in place and `it upgrade` could not start It again as it |
| `service.failed` | The background service ends because something went wrong, or cannot start. A start that fails again and again is counted when the number of its tries first falls in each band of `tries`, and not for every try | `what`: the code of the problem it ended with, one of `backend_program`, `backend_silent`, `backend_exited`, `port_taken`, `lock_lost`, `functions`, `door`, `invalid`, `settings`, `not_set_up`, `blocked`, `record_unread`, `home_unfit`, `offline`, `checksum`, `unsupported`, `backend_releases`, `lock_not_taken`, `already_running`, `still_running`, `cannot_list_processes`, `backend_older`, `copy_failed`, `database_unfinished`, `database_unopened`, `port_in_use`, `port_changed`, `functions_refused`, `settings_refused` or `cannot_listen`, and `other` for anything else. `phase`: the step the service was at, one of `settings`, `ports`, `lock`, `program`, `database`, `backend`, `functions`, `door` or `connector` while it starts, `running` once it has started, and `none` before any of them. `code`: the system's code for what went wrong, where the error carried one, and `none` otherwise. `exit`: how the backend program ended, where it ended by itself: `code 0`, `code 1`, `code 2`, `code 101`, `code 134`, `code 137`, `code 139`, `code 143` or `code other` for the number it ended with, `SIGKILL`, `SIGSEGV`, `SIGABRT`, `SIGBUS`, `SIGILL`, `SIGFPE`, `SIGTERM`, `SIGINT`, `SIGHUP`, `SIGPIPE` or `signal other` for the signal that ended it, and `none` where it did not end. `uptime`: how long the service had run, in the bands of `after` below. `tries`: how many starts in a row have failed, one of `1`, `2 to 5`, `6 to 20`, `21 to 100` or `over 100`. `version`, `os` and `arch`: as for `service.started`, and said here as well because a service that never starts sends no `service.started` |
| `service.crashed` | The background service is ended by an error that nothing in It caught, or cannot start because of an error that is not one of It's own problems | `kind`: the name of the error's class, such as `TypeError`. `code`: as for `service.failed`. `frames`: where in It's own source the error was thrown. `phase`, `uptime`, `version`, `os` and `arch`: as for `service.failed`. `build`: how this It is installed, one of `script`, `source` or `other`, as `installed` says in `service.started` |
| `service.lost` | The background service starts and finds that the one before it ended without saying how: the machine lost power or was switched off, the system ended the program, or the runtime itself failed | `phase`: the step that service was at. `uptime`: how long it had run when it was last known to be running. `version`: the three numbers of its version. `os` and `arch`: as for `service.started` |
| `command.crashed` | An `it` command ends with an error that is not one of It's own problems, or with a problem It has no word for, which `command.run` counts as `error`. The service itself and what agent apps run as hooks are not counted | `command`: which command, as for `command.run`. `kind`: the name of the error's class, or `Problem` for a problem of It's own. `code` and `frames`: as for `service.crashed`. `version`, `build`, `os` and `arch`: as for `service.crashed` |
| `installation.removed` | `it uninstall` takes It off the machine. It is sent by that command itself, before anything is removed | `age`: how long the installation had been counting, in the bands of `installation.seen` |
| `workspace.started` | You start a workspace from It's site, from the pill or anywhere else, and the backend has accepted the start. A start that waits for its files is counted once they have all arrived and it begins, and a start sent again is counted once | `agent`: which agent app it starts in. What you asked, the folder, the mode and the model are never sent, nor whether a model was chosen |
| `workspace.began` | The machine first takes a workspace's start up, just before it starts the agent app, or has T3 Code open a thread for it. Counted once for a workspace, however often its start is taken up again | `agent`: as above. `after`: how long after the start was accepted, in the bands of `after` above |
| `workspace.ended` | The machine reports how a workspace's run ended, and the report is of its latest run. A report sent again, or one of a run that came before it, is not counted. A start that came to nothing before its run began is counted once, as `failed` | `agent`: as above. `result`: `ok` when the agent app ended by itself without an error, `failed`, `stopped` when you stopped it, or `launched` when T3 Code opened a thread for it, which says nothing of how the agent's run in that thread went. `why`: for `failed`, one of `unsupported`, `invalid`, `too_long`, `folder_gone`, `not_found`, `too_old`, `t3_unreachable`, `t3_no_project`, `t3_no_model`, `t3_mode`, `t3_refused`, `exited`, `timed_out`, `never_joined`, `machine_gone`, `cut_off` or `unknown`, the fixed codes It keeps for a workspace that failed, and `none` otherwise. The words a failure said are never sent |
| `workspace.message` | The backend has accepted something you sent to a workspace after its start. Sent again, it is counted once | `agent`: as above. The words and the files are never sent |
| `workspace.stop_requested` | You press Stop on a workspace that has something to stop, and the backend has accepted it. Pressed again before anything was sent to the workspace or has run in it since, it is the same stop and is not counted again. It says that you asked, not that the agent stopped: a run that ends because of it is counted by `workspace.ended` as `stopped` | `agent`: as above |
| `attention.requested` | A call an agent made with `it attention` opens, for a workspace or for one of its conversation's pages: at once for a sentence alone, and once its small page has arrived whole for one that carries one. A call that takes the place of another is counted too | `source`: `workspace` or `page`. `visual`: `true` or `false`, whether it carries a small page to answer. Its sentence and its small page are never sent |
| `attention.answered` | The small page of a call sends its first answer, which ends the call. Nothing sent after it is counted again. `answer.sent` is counted for it as well | `source`: as above. `after`: how long after the call opened, in the bands of `after` above |

The backend records thirteen of these events while reporting is on. Displays account for `page.shown`, `screen.connected`, `display.paired`, `answer.sent`, `site.used` and `notification.ended`. The backend also records `workspace.started`, `workspace.began`, `workspace.ended`, `workspace.message`, `workspace.stop_requested`, `attention.requested` and `attention.answered` when it accepts the corresponding change. Each note contains only the event name and properties listed above, along with its time and reporting generation.

The background service takes the notes from it a few times a minute and sends them like any other event. A note nobody came for is removed after a week. A note carries no installation id. When the service tells the backend that reporting is off, the backend ends that reporting generation and removes its notes. Notes from an earlier generation cannot be collected, even while deletion is pending or after the clock moves backward. The service also discards notes waiting when it starts or finds a changed reporting id, and rejects a reply that arrives across an id change. This covers reporting turned off and on between collections or while the service was stopped. Counts around those changes can be lost.

The backend also writes down what it does in its log on your machine, with lines that have some of the same names, such as `workspace.started` or `attention.called`. Those lines stay on your machine and are never sent. Only the notes described here, held to the table above, are reported.

### What the site says it used

The site sends `site.used` only when it has a connection and the backend has told it that reporting is on. An older backend that does not support this event receives nothing. The backend checks that the browser is paired, the display belongs to its session and the reporting generation still matches. This keeps a use from before an opt-out from carrying over when reporting is turned back on.

The browser remembers when it last counted each control in local storage (`it.used`). It uses these timestamps to skip repeats across tabs for ten minutes, or a day for `pill_hint` and `upgrade_banner`. The timestamps stay in the browser. They can suppress a repeat even after reporting is turned off and back on. If storage is unavailable, each tab suppresses repeats separately. The backend accepts a burst of twenty events per display and then six per minute.

A tab counts one eligible page opening and remembers doing so in session storage (`it.used.page`). It measures from the first request to open a page in front until the page's script says hello. The tab must stay visible. If the site does not yet know whether reporting is on, a later opening can count instead. Only a time band is sent. The page can still be drawing when its script says hello.

What a page's files hold is looked at once, on your machine, to answer one question: whether they call It to send something back. Only the answer, `true` or `false`, is sent.

### What a failure says

When It itself fails, it reports enough to find the fault in its code, and nothing of what you were doing.

- `kind` is the name of the error's class, such as `TypeError` or `RangeError`. A program gives an error its class and nobody types it. It is sent only where it is one word of letters and digits, of forty characters at most. Something thrown that is no error is `Thrown`, and a name of any other shape is `Other`.
- `code` is the system's or the runtime's own code for what went wrong, such as `ENOSPC` for a disk that is full or `EACCES` for a file It may not open. It is sent only where it is a capital `E` followed by capital letters, digits and underscores, of forty-one characters at most, and is `none` otherwise.
- `frames` says where the error was thrown and what had called that, nearest first: at most six places, with commas between them. A place is one of three things. It is a file of It's published source with a line and a column in it, such as `packages/cli/src/serve/index.ts:141:7`, which anyone can open in the source. Or it is `own` and a position, such as `own:2:1375`, where the program runs as one file that does not name its source. Or it is `ext`, for anything that is not It's own code: the runtime, a library, the system. `frames` is `none` where the error says nothing of where it came from. A place is never a path on your machine: the program sends one only where it has the shape of a file under It's own source, and sends `ext` for everything else.

A failure carries `version`, `os` and `arch` of its own. The place in the source means something only for one version, and a service that never managed to start has sent nothing else that says which system it is on.

While reporting is on, the service keeps one small file as it runs, `running.json` in It's folder, with its process number, its version, the step it is at, when it started, and a tag for the installation's id it began under, and writes it again once a minute. It removes the file as it ends. A service that starts and finds the file left behind by a program that is gone counts `service.lost`, but only under that same id: where reporting was off when that run began, or has been turned off since, or off and on again, nothing is counted, and a service that starts while reporting is off removes the file. Turning reporting off removes it at once, and a service that is running then writes it no more. A service that was writing the file at that very moment looks again once it is written and removes it; if the service is ended between the two, the file may be left, and since it names the earlier id, nothing is ever counted from it. The file is sent nowhere.

### What the three paths mean

- `heard`: the agent's conversation was working, or the agent was already waiting for you with `it wait`, and your answer was handed to it there and then.
- `woke`: your answer was handed over through a route that starts or queues a turn. The Claude Code add-on reports that it started a turn. Codex's queue and T3 Code report that they accepted a message, which can wait behind a running turn. Auto-wake reopens a closed conversation and reports after the run ends successfully or you stop it. Starting the process alone is not a successful hand-over. In every case, `answer.delivered` still waits for the backend to confirm delivery.
- `waited`: It could not hand your answer over by itself, and the agent came and took it later, with `it wait` or `it ack`.

Among live add-ons, only Claude Code reports whether it started a turn. Answers handed over through the other live add-ons are counted as `heard` even when they started a turn, so `heard` is counted too high and `woke` too low for them. Codex's queue, T3 Code and Auto-wake use the separate `woke` route described above. Queue acceptance does not prove that a turn started or finished.

### What the three results mean

- `resumed`: the Claude Code add-on reports a turn starting, Codex's queue or T3 Code accepts a message, or an Auto-wake run ends successfully or is stopped by you. Claude Code counts one reported turn, and the other routes count one accepted message or reopened run, however many answers it carried. Codex's queue is given one answer per message. Acceptance by a queue or T3 Code can be counted before any turn runs. A successful Auto-wake process exit does not prove that the agent completed what you asked.
- `declined`: a queue or T3 Code did not accept the message, or an Auto-wake attempt failed, and It will try again.
- `failed`: the attempt limit was reached for that hand-over. The answer stays waiting where you and the agent can see it.

`declined` and `failed` are not confirmed hand-overs. An Auto-wake run interrupted because the service stops or its hold on the answers is lost reports no wake result for that attempt. Because `agent.woken` is recorded before backend confirmation, `resumed` can be counted without any corresponding `answer.delivered`.

For example, one Auto-wake run carrying five clicks counts one `agent.woken` with `resumed` when the run succeeds, and up to five `answer.delivered` events with `woke` as delivery is confirmed. If the run succeeds but the backend confirmation is never received, that one `resumed` can stand alone. A process that merely starts and then fails counts `declined` or `failed`, not `resumed`.

### Why a hand-over did not happen

When a hand-over is `declined` or `failed`, `why` says what stopped it, as one of these words. It is made on your machine from the reason It gives on the page, and the reason's own words, which can name an app and how it ended, are never sent.

- `not_found`: the agent app's command was not found.
- `not_started`: the agent app's command could not be started.
- `exited`: the agent app's command ended with an error.
- `timeout`: the agent app's command did not finish, or did not answer, in the time It gives it.
- `unnoted`: the reopened run started, and was ended because It could not note it down.
- `bad_id`: the conversation's id is not one the agent app would have made.
- `unsupported`: It has no way to reopen a conversation of that agent app.
- `no_folder`: the folder the conversation was held in is not known on this machine, or is gone.
- `profile`: the agent app's profile that the conversation was held in is not recorded, cannot be restored safely, or is gone.
- `unconfirmed`: an open agent app cannot confirm which of its idle conversations it holds.
- `reopening`: the conversation was being reopened already.
- `runs_unread`: It could not read its own note of which conversations were running when it last stopped.
- `unsettled`: a turn of the conversation from before may still be running and could not be checked on.
- `untold`: It's backend could not be told that the conversation was being reopened.
- `t3_unreachable`: T3 Code could not be reached, closed the connection, or did not answer in time.
- `t3_refused`: T3 Code did not let It in, or refused or failed at the message.
- `other`: any other reason.

## What is never sent

Page contents and titles, the names and data of actions, prompts and anything else typed on the site, the paths of files and folders on your machine, project and repository names, display and machine names, an error's own words, and anything else that says who you are, are never sent. Conversation ids are never sent either, nor the ids of pages or of clicks.

## What the request itself reveals

Sending anything over the network tells the receiver more than what is in the message, and this is the rest of it.

- **It shows your network address.** Every request arrives from your IP address, as any request does.
- **It shows when.** An event says only the hour it happened in, but it is usually sent within a minute of happening, so the receiver can tell when it arrived far more closely than the hour.
- **One header names It.** The request's `user-agent` is `it/0.1.0`, which is It's version, and its `content-type` is `application/json`. The runtime adds the ordinary headers every request has, such as `accept` and `accept-encoding`. It sends no cookie and no credential.
- **It shows that the events are one installation's.** Every batch from one installation carries the same id, so everything that installation reports can be put together: which days and hours you use agents, which agent apps, and each change of network address.

## What the receiver keeps

The receiver at `itcan.do` keeps every event it is sent: the event's name, its hour, its id, its properties, the hash that names the installation, and when it arrived. It keeps them for good, except the three that are error reports, `service.crashed`, `service.lost` and `command.crashed`, which it deletes once they are 18 months old. Two things stay after that. `service.failed` is not an error report and is kept for good, even where it was sent beside a `service.crashed` for the same failure. And the receiver keeps one line for each installation, worked out from everything it was sent, the error reports among it: the hash that names the installation, when it was first and last heard from, the first and last version and country, and how many of its events were kept. That line is kept for good as well. From the request it keeps two more things and nothing else: the version of It that the `user-agent` names, and the two-letter code of the country the request came from, which the host works out. The network address itself is not written down anywhere, in the events or beside them.

An event whose name or values are not in the table above is not kept. The privacy policy at `https://itcan.do/privacy` says the same, with who keeps it and how to ask about it.

## How an installation is identified

It keeps a random id in `telemetry.json` in its own folder, beside the time counting began there. It writes only those two fields, `installation` and `told`. When reading an object, it uses the known fields whose values are valid and ignores any extra fields. Either known field may be absent, but if either has an invalid value, neither is used. A file that cannot be read as a JSON object supplies neither field. Counting needs a valid id and start time together.

The id is made by the first `it` command, other than the ones listed at the top of this page, or by the background service as it first starts, whichever comes first and whoever runs it. Every `it telemetry on` makes a new one.

What is sent is a hash of that id. The hash hides nothing: it is a stable name for this installation, and it is the same in every batch. It is random and is made from nothing about you or your machine, so it identifies an installation and not a person: someone with two machines counts twice, and nothing in what is sent says whose the installation is.

The id lasts until you turn reporting off or on, or delete `telemetry.json`. It survives installing It again, and erasing everything It holds from the site's settings.

## How it is sent

The background service sends events in batches of up to twenty, as JSON, to `https://itcan.do/api/usage`. An event waits about thirty seconds for others to go with it, and a full batch goes at once. Each event carries an id of its own, so that a batch that arrives twice can be counted once. A request that is not answered within ten seconds is given up. An answer that points to another address counts as a failure, and the batch is never sent on to that address.

A batch that cannot be delivered is tried four more times, after waits of 2 seconds, 15 seconds, 1 minute and 5 minutes, and is then dropped. It is also dropped if the service stops while it is waiting to be tried again. The waits are counted on a clock that does not move when the machine's clock is set.

Reporting does its work after the thing it counts, and no page being published or answer being delivered waits for a request.

A failure of the service is the one thing the service sends by itself as it ends: `service.failed` and `service.crashed` go at once, each in a request of its own that is given two and a half seconds at most. A service that cannot start has nothing running to send for it, and one that fails at every start would otherwise never be heard of. Where the request could not be made, because the machine is offline say, the event is left with the others for the next service to send. A failure belongs to the installation's id it happened under, so where reporting is turned off before it could be sent, or off and on again, it is neither sent nor left. `it telemetry off` stops these as it stops every other event. How an update went is counted the same way, under the installation's id there was when the update was asked for or the look for a newer version began: where reporting is turned off before it ends, or off and on again, it is not counted.

`IT_TELEMETRY_URL` sends the batches to another address, which is how the tests check what is sent. It has to reach the background service, which is what sends: the address is carried into the service when the service is installed, so set it before running `it setup`, or run `it service install` again after setting it. `it telemetry` shows the address that the command you ran would use, and says so when the service may be sending to another.

A batch looks like this:

```json
{
  "v": 1,
  "installation": "9c1f…a hash, 64 characters long",
  "events": [
    {
      "id": "0b7f6a52-5c0e-4e0b-9d1c-2f1f3f0a8d11",
      "name": "answer.delivered",
      "at": "2026-10-04T05:00:00.000Z",
      "properties": { "path": "woke", "after": "1 to 10 seconds", "agent": "claude-code" }
    }
  ]
}
```
