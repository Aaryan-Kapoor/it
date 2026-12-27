// What `it help` prints, and `--help` after any command. The native program prints it as well, and
// takes it from here (packages/it/carry.mjs).
import { LIMITS, NOUN } from '@it/protocol'
import { VERSION } from './lib'

/** How `it login` is written. */
export const LOGIN = 'login --url <address> --code <invite> [--name <name>] [--no-setup]'

export const HELP = `it ${VERSION}: put a live ${NOUN.one} on any display you own, and hear back what happens on it.

Pages
  it create "<title>" [--id <id>] (--file f | --dir d | --html "<…>" | pipe)  [--state '{…}' | --state-file <path>] [--open [--on "<display>" | --on-id <display-id> | --everywhere]]
  it update <id> (--file f | --dir d | --html "<…>" | pipe) [--title "<title>"] [--open [--on "<display>" | --on-id <display-id> | --everywhere]]
                                 Both take [--agent <name>], a label for who made it,
                                 which its owning conversation can change explicitly, and
                                 [--take], which gives the ${NOUN.one} to this conversation.
                                 Without --take, create makes nothing under an id that is
                                 another conversation's ${NOUN.one}, and says whose it is.
  it list | it read <id> | it rollback <id> <version>
  it delete <id> [--status]      Delete a page, or check its last deletion.

State
  it set <id> <key> (<value> | --file <path>) [--if-revision <n>]
                                 A key may be dotted, and a value that parses as JSON is JSON.
  it patch <id> ('<json>' | --file <path>) [--replace] [--if-revision <n>]
                                 --if-revision changes the state only while it is still at
                                 that revision, which \`it state\` prints. JSON in single
                                 quotes is read as written in bash, zsh, Git Bash and
                                 PowerShell 7.3 and later. Windows PowerShell 5.1 hands
                                 it on without its quotes kept, and It reads it back:
                                 \`it help page\` says how to write it there. --file, and
                                 --state-file on create, read the JSON from a file
                                 instead, for JSON that is long or awkward to quote.
  it state <id>
  it say <id> "<text>"           A line of your own words above the ${NOUN.one}, where the person is
                                 looking: an answer that has no place on the ${NOUN.one} itself.
                                 With no text, what was said before is taken away.

Workspaces (a conversation the person started from It's site)
  it say "<text>"                Your words to the person, shown in your workspace and kept
                                 among its messages.
  it doing "<text>"              A few words of what you are doing now, shown in your workspace
                                 while you work. With no text, it is taken away.
  it title "<text>"              A name for your workspace, where the person has given it none.
                                 Each answers not_found in a conversation that is no workspace.

Calling for the person
  it attention "<what it is, in one sentence>" [--id <id>] [--html "<…>" | --file f]
                                 Call for the person, for one of your ${NOUN.many}, or with no --id
                                 for the workspace this conversation is. It shows them the sentence
                                 and notifies them with it. --html or --file gives the call a small
                                 ${NOUN.one} of your own, at most ${LIMITS.attentionBytes / 1024} KB, shown as you wrote it: the first
                                 It.action it sends reaches you as an action of that ${NOUN.one}, and
                                 ends the call. A choice your ${NOUN.one} carries is made there, never
                                 here as well. \`it attention --help\` says how.
  it attention --off [--id <id>] Take back the call that is open for that ${NOUN.one}, or for your workspace.

Displays
  it open <id> [--on "<display>" | --on-id <display-id> | --everywhere]
                                 Bring a ${NOUN.one} up on the display in use: of the displays with
                                 the site open, the one used last, and with none open, the one
                                 used last of all. --on names a display by its name, "all" too,
                                 and --on-id by its id, which stays when the display is renamed.
                                 --everywhere asks every display. None is asked that the person
                                 closed to agents. --open on create and update does the same.
  it notify "<text>" [--id <id>] [--on "<display>" | --on-id <display-id> | --everywhere] [--sticky] [--button "Label=action"]…
                                 Sent to a display in the same way. With --everywhere, it is for
                                 the displays there now, and not for one paired later.
                                 A display the person locked to a page shows no other page; only
                                 they unlock it, on that display or under Displays.
  it displays                    List each display with its name and its id.

What the person did
  it wait [--id <id>] [--follow] [--timeout <seconds>]
  it actions [--id <id>] [--all]
  it actions --id <id> [--after <cursor>] [--follow]
                                 List the actions still waiting. An agent is listed those on
                                 its own conversation's ${NOUN.many} and on ${NOUN.many} that no
                                 conversation has. --all lists every one, and so does a command
                                 that no conversation ran. --id lists the newest of those on
                                 one ${NOUN.one}, and --after the ones that came after the action
                                 with that cursor, oldest first (0 for the first ones).
                                 --follow keeps printing each one that comes, a line each, and
                                 never claims or answers one: it is for a program that watches.
  it action <action-id>           Print one action and its file details, without saving.
  it save <action-id> <file> [--number <n>]
                                 Write a file the action carried, without overwriting.
                                 Codex asks first; unattended saving may be refused.
  it ack <action-id> [--failed]

This machine
  it setup [--all | --only a,b | --without a,b | --none] [--name <name>] [--no-service]
                                 Set It up on this machine, keep it running in the
                                 background, and connect your agent apps. --yes connects
                                 every app it would otherwise ask about. --only connects
                                 the apps named, and --without disconnects them; both
                                 leave the other apps as they are.
  it site [--no-open]            Open It's site in a browser on this machine, and pair that browser.
                                 --no-open only prints the address.
  it network [on | off | tailscale | internet]
                                 Say who can reach It, or change it. It answers this machine
                                 only until it is turned on. on: anyone on this network, which
                                 on shared Wi-Fi is everyone there. tailscale: your tailnet
                                 only, the choice for a phone. internet: every address this
                                 machine has, the internet's too, over plain http.
  it https [on | off]            Say whether It answers your tailnet over https too, or have it
                                 do so through Tailscale, or stop. A browser lets a page use the
                                 microphone and the camera over https, and over plain http only
                                 on the machine It runs on.
  it status                      Say whether It is running, where its site is, and what is connected.
  it whoami                      Say what It knows this machine as.
  it serve [--log <file>]        Run It here yourself, in this terminal, as the background
                                 service does. --log writes what it says to a file.
  it service install | uninstall | status | logs
                                 Register the background service with this system, take it
                                 away again, say how it is, or print what it last wrote down.
  it ${LOGIN}
                                 Join an It that runs on another machine, with an invite
                                 made on its site under Machines. --no-setup joins and
                                 connects no agent app.
  it logout [--force]            Leave the It this machine joined. --force leaves though
                                 that It cannot be told.
  it uninstall [--yes]           Take It off this machine: its add-ons out of your agent apps,
                                 its background service, its line in your shell's profile, and
                                 its folder with every page in it. It asks first, and --yes
                                 answers for you.
  it skill                       Print the instructions an agent needs to use It.
  it tour [show <name> | clear]  Print the tour an agent gives of It. With show, bring up one of
                                 its pages, or with show next the next one not yet seen, and
                                 with clear, remove them all. Run by a person at a terminal,
                                 it says how to ask an agent for the tour instead.
  it tour --guide                Print the guide an agent follows to give the tour, wherever
                                 it is run.
  it tour --wait [--timeout <seconds>]
                                 Wait until the person presses "Take the tour" on the site, and
                                 print the tour then. For an agent that has just installed It.
  it tour answer <action-id> [- | '<json>']
                                 Answer something done on the tour's first page, for the agent
                                 that gives the tour: set the answer on the page and acknowledge
                                 the action. Where what is done next does not arrive by itself,
                                 wait for it and print it, unless told --no-wait. With -, the
                                 answer is read from standard input. It may be in a file
                                 instead, with --file <path>.
  it tour next                   Wait for the next thing done on the tour's first page.
  it telemetry [on | off]        Say whether It reports usage counts, or turn that on or off.
                                 It reports them until it is turned off.
  it upgrade [--check]           Put the newest It in place of this one, and start it again where
                                 it is registered to start by itself. With --check, only say
                                 whether a newer one is out.
  it runs [clear]                Say which conversations It has reopened, and which it holds back
                                 because a turn from before may still be running. With clear, let
                                 those be reopened again, once you have looked that none is.
  it updates [on | off]          Say whether It looks every half hour for a newer version,
                                 or turn that on or off. It looks until it is turned off.
  it version | it help
  it help <part>                 Print one part of what an agent may need that the agent skill
                                 leaves for then: showing, page, waiting, actions, workspace or
                                 attention.

Run at a terminal, it setup, it site, it network, it status, it service status, it list,
it displays, it whoami, it upgrade, it updates and it uninstall say how things stand in a
few sentences. With --json, wherever a program reads what they print, and for an agent,
they print JSON.
`
