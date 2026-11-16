#!/bin/sh
# Installs It on your computer: one program, in ~/.it/bin.
#
#   curl -fsSL https://github.com/Aaryan-Kapoor/it/releases/latest/download/install.sh | sh
#
# It downloads the program for this system, checks it against the published checksum, and puts
# it in ~/.it/bin, with the license it comes under and the notices of what it includes in ~/.it.
# It needs curl, and sha256sum or shasum, and beyond those only commands that every Linux and
# macOS system has. It needs no root rights, and asks for none.
#
# What it installs goes in ~/.it, or in the folder IT_HOME names instead, and that folder is set
# so that only you can look inside it. Outside that folder it changes one thing: the file your
# shell reads when it starts, so that the program's folder is on your PATH. For zsh that is
# the .zshrc that a new zsh reads, which the installed program asks zsh for. For bash it is
# .bashrc and whichever of .bash_profile, .bash_login and .profile a login shell reads. For fish it is
# $XDG_CONFIG_HOME/fish/conf.d/it.fish, or ~/.config/fish/conf.d/it.fish. For sh, dash, ash,
# ksh, ksh93, mksh, oksh and posh it is .profile. Each of those is given a blank line, a comment
# and one line, once, and is made if it is not there. For any other shell the line goes in
# .profile too, which that shell may not read, and the script says that the folder is then
# yours to add to the PATH in the file your shell does read.
#
# To join an It that runs on another computer, give it the command that It's site shows under
# Machines, Add a machine:
#
#   curl -fsSL https://github.com/Aaryan-Kapoor/it/releases/latest/download/install.sh | sh -s -- login --url <address> --code <code>
#
# The program is installed as above and then joins that It, and no It is set up here: a
# computer runs It or joins one, and one that has set up its own cannot join.
#
# It downloads from It's releases on GitHub, at https://github.com/Aaryan-Kapoor/it/releases.
# The copy of this script published with a release downloads everything from that release, and
# the copy in the repository downloads the latest. IT_VERSION names another release by its tag,
# or latest for the newest. IT_INSTALL_BASE names another place to download from, laid out as
# GitHub lays out a repository's releases.
# IT_INSTALL_NO_PATH, set to anything, leaves your PATH and your shell's profile alone.
#
# Plain letters only in this script, and every name in braces where a letter could follow it:
# some shells read a character that is not plain as part of the name before it. And no `--`
# after a command's first plain argument: macOS's commands stop looking for options there, and
# read it as a file's name. Every path given to a command with no `--` before it is absolute,
# so it needs none.
#
# Everything is inside one pair of braces, which a shell reads to the end before it runs any of
# it. A script cut short on its way, as one piped from curl can be, then does nothing at all.
set -eu
{

# Everything said here is printed exactly as it is. A folder's name may hold what `echo` would
# read as something other than the characters in it, and a command printed for a person to copy
# must be the command that was meant.
say() { printf '%s\n' "$1"; }
# A path as one word a shell reads back exactly, whatever characters are in it
quoted() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

# A person at a terminal is shown a few short lines, each with a mark, and is then led through
# the setup by the program itself. Anywhere else (a script, an agent, a file) everything is said
# in whole sentences, since whatever reads it there reads words. An agent app may give the
# commands it runs a terminal, so one that names its conversation is not taken for a person.
# IT_INSTALL_PLAIN, set to anything, asks for the sentences at a terminal too.
agent="${CLAUDE_CODE_SESSION_ID:-}${CODEX_THREAD_ID:-}${OPENCLAW_SESSION_ID:-}${HERMES_SESSION_ID:-}${OPENCODE_SESSION_ID:-}${PI_SESSION_ID:-}${IT_SESSION:-}"
led=0
if [ -t 1 ] && [ -z "${agent}" ] && [ -z "${IT_INSTALL_PLAIN:-}" ]; then led=1; fi
did() { printf '  \033[32m\342\234\223\033[0m %s\n' "$1"; }
mind() { printf '  \033[33m!\033[0m %s\n' "$1"; }
quietly() { printf '  \033[2m%s\033[0m\n' "$1"; }

# What is given after the script: nothing, or `login` and what `it login` takes, which joins
# an It on another computer once the program is in. Looked at before anything is downloaded.
join=0
if [ "$#" -gt 0 ]; then
  if [ "$1" != login ]; then
    say "This script takes nothing after it, or what joins an It that runs on another computer: login --url <address> --code <code>. It does not know what to do with \"$1\". Nothing was installed." >&2
    exit 2
  fi
  join=1
fi

# The release this script belongs to. In the repository it names none. The copy published with
# a release has that release's tag written here when the release is built, so that the
# checksums and every file they vouch for come from the one release this script came from,
# even when a newer release is published before or while it runs.
RELEASE=""
USUAL="https://github.com/Aaryan-Kapoor/it/releases"
BASE="${IT_INSTALL_BASE:-${USUAL}}"
BASE="${BASE%/}"
VERSION="${IT_VERSION:-${RELEASE:-latest}}"

# Where it goes. Settled before anything is downloaded, so that nothing is half done when a
# folder cannot be worked out.
if [ -n "${IT_HOME:-}" ]; then HOME_DIR="${IT_HOME}"
elif [ -n "${HOME:-}" ]; then HOME_DIR="${HOME}/.it"
else say "Neither HOME nor IT_HOME is set, so there is nowhere to install It." >&2; exit 1
fi
# A folder given as a relative path is taken from where this was run, and is never read as an
# option by the commands below, whatever its first character is
case "${HOME_DIR}" in
  /*) ;;
  *) HOME_DIR="$(pwd)/${HOME_DIR}" ;;
esac
DIR="${HOME_DIR}/bin"

case "${VERSION}" in
  latest) FROM="${BASE}/latest/download" ;;
  *[!A-Za-z0-9._-]*|'') say "IT_VERSION must be a release's tag." >&2; exit 1 ;;
  *) FROM="${BASE}/download/${VERSION}" ;;
esac

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) say "It has no program for $(uname -s). On Windows, use install.ps1." >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64|amd64) arch=x64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) say "It has no program for $(uname -m)." >&2; exit 1 ;;
esac
# A shell that is itself run under translation on a Mac with an Apple chip says the chip is
# Intel's. The Mac says when that is so, and is given the program for the chip it has.
if [ "${os}" = darwin ] && [ "${arch}" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then arch=arm64; fi
name="it-${os}-${arch}"

# On Linux the programs are built for the GNU C library, and the backend program It runs needs
# version 2.35 of it or newer. A system with another C library has no program at all, and is
# told so before anything is downloaded. One whose library is older can still hold the `it`
# command, which joins an It that runs on another machine, so it is installed and told.
old_libc=""
if [ "${os}" = linux ]; then
  libc="$(getconf GNU_LIBC_VERSION 2>/dev/null || true)"
  case "${libc}" in
    glibc\ [0-9]*.[0-9]*)
      libc="${libc#glibc }"
      libc_major="${libc%%.*}"
      libc_minor="${libc#*.}"; libc_minor="${libc_minor%%.*}"
      case "${libc_major}${libc_minor}" in
        *[!0-9]*) ;;
        *) if [ "${libc_major}" -lt 2 ] || { [ "${libc_major}" -eq 2 ] && [ "${libc_minor}" -lt 35 ]; }; then old_libc="${libc}"; fi ;;
      esac ;;
    *)
      if { ldd --version 2>&1 || true; } | grep -qi musl; then
        say "It has no program for this system: its programs are built for the GNU C library, and this system has musl, as Alpine does." >&2
        exit 1
      fi ;;
  esac
fi

# A program for an Intel or AMD processor needs what the runtime inside it is built for: SSE4.2
# and POPCNT on Linux, and AVX and AVX2 on a Mac. The backend program needs no more. A processor
# without them is told so before anything is downloaded or made, and so is one in a virtual
# machine that is not given them. On Linux what it has is read from the flags the system lists
# for it, and on a Mac from the features the Mac reports. Where neither can be read nothing is
# refused here, and the program is still started once below before it is put in place.
if [ "${arch}" = x64 ]; then
  lacks=""
  if [ "${os}" = linux ]; then
    features="$(sed -n 's/^flags[[:space:]]*:[[:space:]]*//p' /proc/cpuinfo 2>/dev/null | head -n 1 || true)"
    if [ -n "${features}" ]; then
      case " ${features} " in *" sse4_2 "*) ;; *) lacks="SSE4.2" ;; esac
      case " ${features} " in *" popcnt "*) ;; *) lacks="${lacks:+${lacks} and }POPCNT" ;; esac
    fi
    needs="On an Intel or AMD processor It needs SSE4.2 and POPCNT, which Intel's Core i3, i5 and i7 have from their first generation on, and AMD's processors from Bulldozer on."
  else
    # The Mac lists AVX among the processor's features, and AVX2 in a second list. A Mac whose
    # processor has AVX gives that list too, empty where the processor has nothing it would hold,
    # so a second list without AVX2 is a processor without it
    features="$(sysctl -n machdep.cpu.features 2>/dev/null || true)"
    if [ -n "${features}" ]; then
      case " ${features} " in
        *" AVX1.0 "*)
          case " $(sysctl -n machdep.cpu.leaf7_features 2>/dev/null || true) " in *" AVX2 "*) ;; *) lacks="AVX2" ;; esac ;;
        *) lacks="AVX and AVX2" ;;
      esac
    fi
    needs="On an Intel Mac It needs AVX and AVX2, which Intel's Core processors have from their fourth generation (Haswell) on."
  fi
  if [ -n "${lacks}" ]; then
    say "It cannot run on this computer: its processor does not have ${lacks}. ${needs} Nothing was installed." >&2
    exit 1
  fi
fi

# Only over https, and a redirect may only lead to https. The one exception is a base on this
# machine itself, which is how the install is tested before anything is published: it must be
# exactly this machine and a port, with nothing a browser would read as a name and password
# before it, it is not followed anywhere else, and it is asked directly, whatever proxy the
# environment names: a proxy would carry what is asked of this machine off it, in the clear.
plain=0
case "${BASE}" in
  https://*) ;;
  http://127.0.0.1:*|http://localhost:*)
    rest="${BASE#http://}"
    rest="${rest#*:}"
    port="${rest%%/*}"
    case "${port}" in
      ''|*[!0-9]*) say "IT_INSTALL_BASE must be an https address." >&2; exit 1 ;;
    esac
    plain=1
    ;;
  *) say "IT_INSTALL_BASE must be an https address." >&2; exit 1 ;;
esac
command -v curl >/dev/null 2>&1 || { say "Install curl first." >&2; exit 1; }
command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1 || { say "Install sha256sum or shasum first." >&2; exit 1; }
# A download is given up when it cannot be begun within half a minute, and when nothing of it
# has come for a whole minute: left to itself curl waits for either without end, and says
# nothing while it does. One that is slow and still coming is waited for, however long it
# takes. Given `shown` at a terminal, a download draws curl's own bar as it comes, which is for
# the program, the one file of the three that is large.
unfetched() {
  say "$1 could not be downloaded. Nothing was installed. Run the install line again to try it once more." >&2
  exit "$2"
}
fetch() {
  meter=--silent
  if [ "${led}" = 1 ] && [ "${3:-}" = shown ]; then meter=--progress-bar; fi
  if [ "${plain}" = 1 ]; then curl -fS "${meter}" --connect-timeout 30 --speed-limit 1 --speed-time 60 --noproxy '*' --max-redirs 0 "$1" -o "$2" || unfetched "$1" "$?"
  else curl -fSL "${meter}" --connect-timeout 30 --speed-limit 1 --speed-time 60 --proto '=https' --proto-redir '=https' --tlsv1.2 "$1" -o "$2" || unfetched "$1" "$?"
  fi
  # What curl leaves is an ordinary file. Anything else there is not a download, and is not read
  if [ ! -f "$2" ] || [ -L "$2" ]; then
    say "What was downloaded from $1 is not an ordinary file. Nothing was installed." >&2
    exit 1
  fi
}
# Read from the file's contents, never by its name: a name with an odd character in it changes
# what these programs print
sha() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum < "$1" | cut -d' ' -f1
  else shasum -a 256 < "$1" | cut -d' ' -f1
  fi
}

# A folder where one of the three files is to go is never installed over, nor into, and that is
# found out before anything is downloaded.
no_folder() {
  if [ -d "$1" ] && [ ! -L "$1" ]; then
    say "$1 is a folder, and It is not installed over one. Nothing was installed." >&2
    exit 1
  fi
}
no_folder "${DIR}/it"
no_folder "${HOME_DIR}/LICENSE.md"
no_folder "${HOME_DIR}/THIRD_PARTY_NOTICES.md"

# It is installed only in a folder that is new, empty or It's already, and that is found out
# before anything is made in it or downloaded. Taking It off again removes It's own folders
# there whole, bin, logs and content among them, so a folder that already held someone's files
# under those names would lose them. A folder is It's when it holds the installation record It
# writes, which must then be exactly that record. One made by a release from before there was a
# record is It's when it holds the program, the license as one of those releases published it,
# and the notices beside them. What an install that stopped half way leaves behind (its lock,
# the folders its downloads went to, and an empty bin) is not counted as anything in the folder.
# The folder is looked at again just before the record is written, since anything may have been
# put in it while the downloads came.
installation='{"product":"It","format":1,"about":"This folder holds an installation of It."}'
LICENSES="06f412e8c0ab7d324b09d1ff1261ff667a4986546a5f38170966eb6542c6b20d 5c2b54bcb8f96e22f8994364182b4e0f3fa06dfb448378e81ede85bcc9003e09"
plain_file() { [ -f "$1" ] && [ ! -L "$1" ]; }
plain_folder() { [ -d "$1" ] && [ ! -L "$1" ]; }
# Whether a folder holds nothing at all, whatever its files are called
nothing_in() {
  for inside in "$1"/* "$1"/.[!.]* "$1"/..?*; do
    if [ -e "${inside}" ] || [ -L "${inside}" ]; then return 1; fi
  done
  return 0
}
claimable() {
  # Where there is no folder, or something that is not one, making it below decides
  if [ ! -d "${HOME_DIR}" ]; then return 0; fi
  if [ -e "${HOME_DIR}/installation.json" ] || [ -L "${HOME_DIR}/installation.json" ]; then
    # A damaged or linked record is never silently replaced
    if ! plain_file "${HOME_DIR}/installation.json" || [ "$(cat "${HOME_DIR}/installation.json")" != "${installation}" ]; then
      say "The installation record in ${HOME_DIR} is not the one It wrote. Inspect it before installing again. Nothing was installed." >&2
      exit 1
    fi
    return 0
  fi
  if plain_folder "${DIR}" && plain_file "${DIR}/it" && plain_file "${HOME_DIR}/THIRD_PARTY_NOTICES.md" && plain_file "${HOME_DIR}/LICENSE.md"; then
    case " ${LICENSES} " in *" $(sha "${HOME_DIR}/LICENSE.md") "*) return 0 ;; esac
  fi
  for entry in "${HOME_DIR}"/* "${HOME_DIR}"/.[!.]* "${HOME_DIR}"/..?*; do
    if [ ! -e "${entry}" ] && [ ! -L "${entry}" ]; then continue; fi
    case "${entry##*/}" in
      .installing|.installing.taking|.install.*) if plain_folder "${entry}"; then continue; fi ;;
      bin) if plain_folder "${entry}" && nothing_in "${entry}"; then continue; fi ;;
    esac
    return 1
  done
  return 0
}
unclaimed() {
  say "${HOME_DIR} already holds files, and nothing in it shows that it is It's. It is installed only in a folder that is new, empty or It's already, since taking It off again removes It's own folders there whole, such as bin, logs and content. Nothing was installed. Set IT_HOME to a new or empty folder, or move what is in ${HOME_DIR} somewhere else first." >&2
  exit 1
}
if ! claimable; then
  # Where an install of It that is still running holds its lock, the files it has put in so far
  # are its own, and that is what is said: a lock whose install has stopped shows nothing
  IFS= read -r held 2>/dev/null < "${HOME_DIR}/.installing/owner" || held=""
  by="${held%% *}"
  on="${held#* }"
  case "${held}" in
    *" "*)
      case "${by}" in
        ''|*[!0-9]*) ;;
        *)
          if [ "${on}" != "$(uname -n)" ] || kill -0 "${by}" 2>/dev/null || ps -p "${by}" >/dev/null 2>&1; then
            say "Another install of It, process ${by} on ${on}, is putting its files in ${HOME_DIR}. Run this again when it has finished." >&2
            exit 1
          fi ;;
      esac ;;
  esac
  unclaimed
fi

mkdir -p -- "${DIR}"
# Only this user may look inside It's folder: the machine's key is kept there. Whether that is
# so is read back from the folder itself, since setting it can be refused, and on some disks
# does nothing: a folder that others can look inside is not installed into, and that is found
# out before anything is downloaded.
chmod 700 "${HOME_DIR}" 2>/dev/null || true
case "$(ls -ld "${HOME_DIR}/." 2>/dev/null)" in
  d???--[-S]--[-T]*) ;;
  *)
    say "${HOME_DIR} could not be set so that only you can look inside it, and It keeps this machine's key there. Nothing was installed. Set IT_HOME to a folder of your own that can be." >&2
    exit 1
    ;;
esac
# A Mac keeps a second list of who may open a folder, which those permissions say nothing of.
# An entry there that allows anything lets someone in past them.
if [ "${os}" = darwin ] && ls -lde "${HOME_DIR}/." 2>/dev/null | sed 1d | grep -q ' allow '; then
  say "${HOME_DIR} has an access list that lets others look inside it, and It keeps this machine's key there. Nothing was installed. Take the list away with  chmod -N $(quoted "${HOME_DIR}")  or set IT_HOME to a folder of your own." >&2
  exit 1
fi

# The folder the downloads are kept in, once it has been made
stage=""
# One install at a time puts its files in place. The lock is a folder, which only one can make,
# and in it a file that names the install that holds it: its process, and the machine that
# process is on. An install holds its lock for as long as it is running, however long that is.
lock="${HOME_DIR}/.installing"
here="$(uname -n)"
me="$$ ${here}"
locked=0
took=0
# Whether a process is running. One that is someone else's cannot be sent a signal, and is
# looked for by its number, where there is a `ps` to ask.
running() { kill -0 "$1" 2>/dev/null || ps -p "$1" >/dev/null 2>&1; }
# What the lock says of who holds it: which process, on which machine. Both are empty where it
# does not say.
holder() {
  IFS= read -r held 2>/dev/null < "${lock}/owner" || held=""
  by="${held%% *}"
  on="${held#* }"
  case "${held}" in *" "*) ;; *) by="" ;; esac
  case "${by}" in ''|*[!0-9]*) by=""; on="" ;; esac
}
# The lock is given up only by the install it names
unlock() {
  holder
  if [ "${held}" = "${me}" ]; then
    rm -f -- "${lock}/owner" 2>/dev/null || true
    rmdir "${lock}" 2>/dev/null || true
  fi
  locked=0
}
# The program, terms and installation record are put in place together or not at all.
# What was at each place is kept aside until every file is in. Stopped
# before then, what was there is put back: the old file where one was kept, and nothing where
# the new file went in over nothing.
replacing=0
# Which files this run has begun to put in place, and whether something that was moved
# aside could not be put back
begun=""
kept=0
replace() {
  no_folder "$2"
  # What is there is kept aside without being taken away: under a second name for the same
  # file, or failing that as a copy. The new file is then moved over it, which the system does
  # in one step. So at no moment is there nothing at the place: a run that is ended between the
  # two, or a machine that loses power, still has a program where its service starts it from.
  # A link is kept aside as the link it is, by a copy of the link and not of what it leads to,
  # since a second name for a link is not the same on every system; and only where it cannot
  # be copied so is it moved aside, which leaves nothing at the place for a moment.
  # A link that leads to a folder is always moved aside: a file moved onto such a link would
  # be put inside the folder.
  if [ -L "$2" ] && [ ! -d "$2" ] && cp -P -- "$2" "${stage}/old.$1" 2>/dev/null; then :
  elif [ -L "$2" ]; then mv -f -- "$2" "${stage}/old.$1"
  elif [ -e "$2" ] && ! ln -- "$2" "${stage}/old.$1" 2>/dev/null; then
    # A copy is made under a name of its own and given the kept name only once it is whole: a
    # copy that stopped half way, as on a full disk, is never taken for what was there
    cp -p -- "$2" "${stage}/old.$1.part"
    mv -f -- "${stage}/old.$1.part" "${stage}/old.$1"
  fi
  begun="${begun} $1"
  # The new file is brought beside the place under a name of its own, and renamed from there.
  # Where the folder made for this run is on another disk than the place, the first of the two
  # is a copy that takes time and may be cut short, and the second is still the one step
  mv -f -- "${stage}/$1" "$2.it-new.$$"
  mv -f -- "$2.it-new.$$" "$2"
}
put_back() {
  # A new file that was on its way in and never got its name
  rm -f -- "$2.it-new.$$" || true
  if [ -e "${stage}/old.$1" ] || [ -L "${stage}/old.$1" ]; then
    # Kept aside under a second name, it may still be what is at the place, where the new file
    # never went in: then there is nothing to put back, and only the second name to take away
    if [ "${stage}/old.$1" -ef "$2" ]; then rm -f -- "${stage}/old.$1" || true
    else mv -f -- "${stage}/old.$1" "$2" || kept=1
    fi
  else
    # Nothing was moved aside. What is there now is taken away only if this run put it there:
    # anything else was there before, and is not this run's to remove
    case " ${begun} " in
      *" $1 "*) if [ ! -e "${stage}/$1" ]; then rm -f -- "$2" || true; fi ;;
    esac
  fi
}
cleanup() {
  # Once it is clearing up, a further signal does not stop it half way
  trap ':' HUP INT QUIT PIPE TERM
  if [ "${replacing}" = 1 ]; then
    put_back installation "${HOME_DIR}/installation.json"
    put_back notices "${HOME_DIR}/THIRD_PARTY_NOTICES.md"
    put_back license "${HOME_DIR}/LICENSE.md"
    put_back program "${DIR}/it"
  fi
  # A file that could not be put back is the only copy there is, and stays where it is
  if [ "${kept}" = 1 ]; then say "Not everything that was there before could be put back. What could not is kept in ${stage}." >&2 || true
  elif [ -n "${stage}" ]; then rm -rf -- "${stage}" || true
  fi
  if [ "${locked}" = 1 ]; then unlock; fi
}
trap cleanup EXIT
# Stopped by a signal, it still clears up after itself, and says by its exit how it ended. So
# it does when what it prints cannot be written, as when the program it is piped to has
# ended: some shells would otherwise end there and clear nothing up.
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 131' QUIT
trap 'exit 141' PIPE
trap 'exit 143' TERM

# Take the lock before making a staging folder or downloading anything. Uninstall uses
# this same lock and must see an install that is still waiting for its first download.
# Taking it and recording that it is ours are two steps, so a signal waits until both are
# done. Downloads remain interruptible, and cleanup gives the lock back if one stops.
trap ':' HUP INT QUIT PIPE TERM
# A lock is taken from the install that holds it only when that install has stopped running:
# when the lock names a process on this machine, and no such process is there. However old a
# lock is, one whose process is running is left alone, and so is one held on another machine,
# and one that names nobody, which was made this moment or by an install that was killed as it
# made it. Only one install at a time may take a lock over, and it reads who holds the lock
# once it is that one, so that a lock just taken over by one install is never taken from it by
# the next.
if ! mkdir "${lock}" 2>/dev/null; then
  if mkdir "${lock}.taking" 2>/dev/null; then
    holder
    if [ -n "${by}" ] && [ "${on}" = "${here}" ] && ! running "${by}"; then
      rm -f -- "${lock}/owner" 2>/dev/null || true
      if rmdir "${lock}" 2>/dev/null && mkdir "${lock}" 2>/dev/null; then took=1; fi
    fi
    rmdir "${lock}.taking" 2>/dev/null || true
  fi
  if [ "${took}" = 0 ]; then
    holder
    if [ -n "${by}" ]; then who=", process ${by} on ${on},"; else who=""; fi
    say "Another install of It${who} is putting its files in ${HOME_DIR}. Run this again when it has finished. A lock is taken over by itself only once the process it names is gone from this machine. If no install of It is running, remove the folder ${lock} and, if it is there, the folder ${lock}.taking first." >&2
    exit 1
  fi
fi
if ! say "${me}" 2>/dev/null > "${lock}/owner"; then
  rmdir "${lock}" 2>/dev/null || true
  say "The lock ${lock} could not be written. Nothing was installed." >&2
  exit 1
fi
locked=1
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 131' QUIT
trap 'exit 141' PIPE
trap 'exit 143' TERM

# What is downloaded is kept, until it has been checked, in a folder made for this run, which
# only this user can look inside and which nothing can have been put in beforehand. Its name
# cannot be guessed. On a system with no mktemp its name can be, and there making it fails if
# anything at all is already at that name.
if command -v mktemp >/dev/null 2>&1; then made=$(mktemp -d "${HOME_DIR}/.install.XXXXXX")
else made="${HOME_DIR}/.install.$$"; mkdir -m 700 "${made}"
fi
stage="${made}"
# The folder names the install that made it, as the lock does, so that one left behind by an
# install that was killed can be told from one in use. Such a folder holds a whole program, and
# is cleared here once its install is gone from this machine: unless it holds a file that was
# moved aside, which may be the only copy there is, and is kept until a person removes it.
say "${me}" > "${stage}/owner"
for left in "${HOME_DIR}"/.install.*; do
  if [ "${left}" = "${stage}" ] || [ ! -d "${left}" ] || [ -L "${left}" ]; then continue; fi
  IFS= read -r was 2>/dev/null < "${left}/owner" || continue
  case "${was}" in
    *[!0-9]*" ${here}"|" ${here}") continue ;;
    *" ${here}") ;;
    *) continue ;;
  esac
  if running "${was%% *}" || ls "${left}"/old.* >/dev/null 2>&1; then continue; fi
  rm -rf -- "${left}" || true
done

# Each file is checked against the published checksum before it is put anywhere. The line for
# a file is the one whose name is exactly that file's, and its checksum is 64 hex digits.
checked() {
  want=$(tr -d '\r' < "${stage}/sums" | awk -v f="$1" '$2 == f && length($1) == 64 && $1 !~ /[^0-9a-f]/ { print $1; exit }')
  have=$(sha "$2")
  if [ -z "${want}" ] || [ "${want}" != "${have}" ]; then
    say "The download of $1 does not match its published checksum. Nothing was installed." >&2
    exit 1
  fi
}
if [ "${led}" = 1 ]; then
  printf '\n  \033[1mit\033[0m\033[32m.\033[0m  \033[2minstall\033[0m\n\n'
  quietly "Downloading for ${os} ${arch} ..."
else say "It is being downloaded for ${os} ${arch}."
fi
fetch "${FROM}/SHA256SUMS" "${stage}/sums"
fetch "${FROM}/${name}" "${stage}/program" shown
checked "${name}" "${stage}/program"
fetch "${FROM}/LICENSE.md" "${stage}/license"
checked LICENSE.md "${stage}/license"
fetch "${FROM}/THIRD_PARTY_NOTICES.md" "${stage}/notices"
checked THIRD_PARTY_NOTICES.md "${stage}/notices"
chmod 755 "${stage}/program"
# A program that cannot start on this system is not installed: one built for another system's
# libraries, or for a chip this is not. It is started with a folder of its own to keep anything
# in, which goes when the folder made for this run does.
tried=0
IT_HOME="${stage}" "${stage}/program" --version < /dev/null > /dev/null 2> "${stage}/why" || tried=$?
if [ "${tried}" != 0 ]; then
  say "The program for ${os} ${arch} does not start on this system. Nothing was installed." >&2
  # And why, as far as the system or the program said: left out, a system without the loader
  # the program asks for, a folder that programs may not be run from and a chip that is too
  # old all read alike, and none of them says what to do.
  case "${tried}" in
    126) say "This system would not run it: programs may not be run from ${HOME_DIR}, as on a disk mounted noexec, or a security policy of this system refused it." >&2 ;;
    127) say "This system does not have what the program needs in order to start. That is so where the usual C library and its loader are not where programs look for them, as on Alpine and on NixOS." >&2 ;;
    132) say "The program used an instruction that this machine's chip does not have." >&2 ;;
  esac
  why="$(head -c 600 "${stage}/why" 2>/dev/null | tr -cd '\11\12\40-\176' | head -n 4)"
  if [ -n "${why}" ]; then say "What was said as it was tried: ${why}" >&2; fi
  exit 1
fi
if [ "${led}" = 1 ]; then did "Downloaded for ${os} ${arch}, and checked"; fi

# Once replacing begins, a signal must not leave files from different releases together.
# A command moving a file still receives the signal, and cleanup puts back what was there
# if that command stops. The shell itself stays to finish the replacement or its cleanup.
trap ':' HUP INT QUIT PIPE TERM
# Whatever was put in the folder while the downloads came is looked at before the record goes in
if ! claimable; then unclaimed; fi
(umask 077; printf '%s\n' "${installation}" > "${stage}/installation")
# A link where a file is to go is moved aside like anything else and the file put in its place:
# nothing is written through a link to wherever it leads, and a link to a folder is not a way
# into that folder.
replacing=1
replace program "${DIR}/it"
replace license "${HOME_DIR}/LICENSE.md"
replace notices "${HOME_DIR}/THIRD_PARTY_NOTICES.md"
replace installation "${HOME_DIR}/installation.json"
replacing=0
unlock
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 131' QUIT
trap 'exit 141' PIPE
trap 'exit 143' TERM

it_quoted=$(quoted "${DIR}/it")
if [ "${led}" = 1 ]; then did "Installed in ${DIR}"; fi

# Where this was downloaded from is noted for the program when it was not the usual place: it
# looks there for a newer It, and is updated from there. Asked later, from another terminal,
# it would not know, and would turn to the usual place for both. And a note left by an earlier
# install from another place is taken away by one from the usual place, which would otherwise
# go on looking where it was first installed from. A place whose address could not be written
# into the note as it stands is not noted, and neither is anything said to be.
noted="${BASE%/}"
case "${noted}" in
  "${USUAL}") rm -f -- "${HOME_DIR}/releases.json" 2>/dev/null || true ;;
  *'"'* | *'\'* | *"
"*) : ;;
  *)
    if ! { (umask 077; printf '{"base":"%s"}\n' "${noted}" > "${HOME_DIR}/releases.json.$$") 2>/dev/null && mv -f -- "${HOME_DIR}/releases.json.$$" "${HOME_DIR}/releases.json" 2>/dev/null; }; then
      rm -f -- "${HOME_DIR}/releases.json.$$" 2>/dev/null || true
      say "Where this was downloaded from could not be noted in ${HOME_DIR}, so It will look for a newer version where it looked before, and not at ${noted}." >&2 || true
    fi
    ;;
esac

# The folder is put on the PATH by one line in the file the person's shell reads when it
# starts. Which file that is depends on the shell, and it is made if it is not there. The line
# is recognised again by being exactly this line, so installing twice adds it once.
changed=""
refused=""
# Adds the line to the file $1, which is called $2 when saying what was done
add_line() {
  if [ -f "$1" ] && grep -qxF -e "${line}" -- "$1" 2>/dev/null; then return 0; fi
  # A profile that is a link is written through, to the file it leads to: someone who keeps
  # their shell's files elsewhere and links to them wants the line where the link leads.
  # Errors are sent nowhere before the file is opened, so that a file that cannot be opened is
  # said once, below, and not also in the shell's own words
  if printf '\n# It\n%s\n' "${line}" 2>/dev/null >> "$1"; then changed="${changed} $2"; else refused="${refused} $2"; fi
}
# The installed program bounds this asking on macOS too, without timeout(1). A failed asking
# must not turn the unused default .zshrc into proof that a new terminal can find It.
zsh_dir=""
if [ "$(basename -- "${SHELL:-sh}")" = zsh ] && [ -z "${IT_INSTALL_NO_PATH:-}" ]; then
  if zsh_dir=$("${DIR}/it" shell-profile 2>/dev/null); then
    case "${zsh_dir}" in /*) : ;; *) zsh_dir="" ;; esac
  fi
  if [ -z "${zsh_dir}" ]; then
    say "Zsh did not say which folder it reads .zshrc from, so its PATH file was left alone. Add ${DIR} to the PATH in the .zshrc your zsh reads." >&2
    zsh_dir=""
  fi
fi
# sh and what stands for it, the Almquist shells and the Korn shells read .profile when they
# start as a login shell, as the manual of each says. Any other shell but bash, zsh and fish is
# one this script does not know: csh and tcsh read .login and .cshrc, yash reads .yash_profile,
# and nushell, elvish and xonsh read files of their own, in words of their own. For such a shell
# the line still goes in .profile, which the session of a desktop may read at login whatever the
# shell is, and the person is told that their shell may not read it, with the folder to add
# and no line: the line is written as sh reads it. The installed program has the same list.
shell_name="$(basename -- "${SHELL:-sh}")"
unknown=0
case "${shell_name}" in
  zsh | bash | fish) : ;;
  sh | dash | ash | ksh | ksh93 | mksh | oksh | posh) : ;;
  *) unknown=1 ;;
esac
# Calls $1 with each file this person's shell reads when it starts, and with what the file is
# called when saying what was done
each_profile() {
  case "$(basename -- "${SHELL:-sh}")" in
    # A nonexported ZDOTDIR in .zshenv is part of this answer too.
    zsh)
      if [ -n "${zsh_dir}" ]; then "$1" "${zsh_dir}/.zshrc" "${zsh_dir}/.zshrc"
      else refused=" zsh startup folder"; fi
      ;;
    # bash reads .bashrc, except when it is started as a login shell: then it reads the first
    # of these three that is there, and no other
    bash)
      if [ -f "${HOME}/.bash_profile" ]; then login=".bash_profile"
      elif [ -f "${HOME}/.bash_login" ]; then login=".bash_login"
      else login=".profile"
      fi
      "$1" "${HOME}/.bashrc" "~/.bashrc"
      "$1" "${HOME}/${login}" "~/${login}"
      ;;
    # fish reads none of those, and keeps what it runs when it starts in a folder of files
    # of its own: It's line goes in one that is It's alone
    fish)
      fish_dir="${XDG_CONFIG_HOME:-${HOME}/.config}/fish/conf.d"
      if [ "$1" = add_line ]; then mkdir -p -- "${fish_dir}" 2>/dev/null || true; fi
      "$1" "${fish_dir}/it.fish" "${fish_dir}/it.fish"
      ;;
    *) "$1" "${HOME}/.profile" "~/.profile" ;;
  esac
}
# A word as fish reads it between single quotes, where only the quote and the backslash are marked
fish_quoted() { printf "'%s'" "$(printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e "s/'/\\\\'/g")"; }
on_path=0
case ":${PATH:-}:" in *":${DIR}:"*) on_path=1 ;; esac
# A terminal that has the folder on its PATH may be the only one that will: the terminal
# `it uninstall` was run in keeps the PATH it had, after the line that gave it was taken out of
# the shell's files. Installing again there, It would be found in that terminal and in no new
# one, nor by any agent. So where none of those files names the folder, the line is added as
# it is when the folder is on no PATH. Where one names it, the person put it on their PATH
# themselves, and their files are left as they are.
named=0
names_it() { if [ -f "$1" ] && grep -qF -e "${DIR}" -- "$1" 2>/dev/null; then named=1; fi; }
if [ "${on_path}" = 1 ] && [ -n "${HOME:-}" ]; then each_profile names_it; else named=1; fi
if [ -z "${IT_INSTALL_NO_PATH:-}" ] && { [ "${on_path}" = 0 ] || [ "${named}" = 0 ]; }; then
  if [ -z "${HOME:-}" ]; then
    if [ "${led}" = 1 ]; then mind "HOME is not set, so your PATH was left alone. Add ${DIR} to it yourself."
    else say "HOME is not set, so your PATH was left alone. Add ${DIR} to it yourself."
    fi
  else
    case "$(basename -- "${SHELL:-sh}")" in
      # In fish's own words, which are not the other shells': put first on the PATH unless it is on it
      fish) line="contains -- $(fish_quoted "${DIR}") \$PATH; or set -gx PATH $(fish_quoted "${DIR}") \$PATH" ;;
      *) line="export PATH=$(quoted "${DIR}"):\"\$PATH\"" ;;
    esac
    each_profile add_line
    if [ "${unknown}" = 1 ]; then
      # No new terminal is promised the folder, and no line is offered that the shell may not read
      case "${shell_name}" in
        *[!A-Za-z0-9._+-]*) maybe="Your shell" ;;
        *) maybe="Your shell, ${shell_name}," ;;
      esac
      maybe="${maybe} is not one It knows, and it may not read that file. If a new terminal does not find \`it\`, add ${DIR} to the PATH in the file your shell reads when it starts."
      if [ -n "${refused}" ]; then maybe="Your PATH could not be changed. Add ${DIR} to it yourself, in the file your shell reads when it starts."
      elif [ -n "${changed}" ]; then maybe="~/.profile was given the line that puts ${DIR} on the PATH. ${maybe}"
      else maybe="~/.profile has the line that puts ${DIR} on the PATH. ${maybe}"
      fi
      if [ "${led}" = 1 ]; then mind "${maybe}"; else say "${maybe}"; fi
    # Where one file was changed and another could not be, a new terminal has the folder on
    # its PATH only if it reads the one that was changed, and so none is promised
    elif [ "${led}" = 1 ]; then
      if [ -n "${changed}" ] && [ -n "${refused}" ]; then mind "On your PATH in${changed}, but${refused} could not be changed. Add this line there:  ${line}"
      elif [ -n "${changed}" ]; then did "On your PATH from the next terminal (${changed# })"
      elif [ -n "${refused}" ]; then mind "Your PATH could not be changed. Add ${DIR} to it yourself:  ${line}"
      else did "On your PATH from the next terminal"
      fi
    elif [ -n "${changed}" ] && [ -n "${refused}" ]; then say "Added ${DIR} to your PATH, in${changed}, but${refused} could not be changed, and a terminal that reads that file will not find It until the line is in it. Add it there yourself, or run:  ${line}"
    elif [ -n "${changed}" ]; then say "Added ${DIR} to your PATH, in${changed}. Open a new terminal, or run:  ${line}"
    elif [ -n "${refused}" ]; then say "Your PATH could not be changed. Add ${DIR} to it yourself:  ${line}"
    else say "${DIR} is already on the PATH of every new terminal. To use it in this one, run:  ${line}"
    fi
  fi
fi

# The terminal that what the person types is read from. On macOS it is the terminal's own
# device, such as /dev/ttys003, which ps names as this shell's terminal, and not /dev/tty: the
# program is built with Bun, which on macOS hears nothing from a descriptor opened on /dev/tty,
# not a key and not Control+C, so setup would wait at its first question for good. Elsewhere,
# and on a Mac where that device is not named as one or cannot be read, it is /dev/tty, which
# is the same terminal by another name.
keys=/dev/tty
if [ "${os}" = darwin ]; then
  own="$(/bin/ps -o tty= -p "$$" 2>/dev/null | tr -d ' ')" || own=""
  case "${own#ttys}" in
    "${own}"|''|*[!0-9]*) ;;
    *) if [ -c "/dev/${own}" ] && ( : < "/dev/${own}" ) 2>/dev/null; then keys="/dev/${own}"; fi ;;
  esac
fi

# Nothing is said here of the usage counts It reports. The program says that itself, once, at
# the first command a person runs at a terminal, which the setup is, and records nothing before
# it has. So this leaves no note that it was said.
# Asked to join an It on another computer, the program does that now, and nothing is set up
# here. What the person types is read from the terminal itself where there is one, since this
# script was read from a pipe, and from nowhere where there is none: left the pipe, the program
# would read what is left of this script as an answer. The folder is on the PATH of the
# joining, as it will be in every terminal opened from now on, and what was downloaded into is
# cleared first: the joining may be at work for as long as the person takes.
if [ "${join}" = 1 ]; then
  if [ "${led}" = 1 ]; then quietly "Source-available under the Sustainable Use License, which is in ${HOME_DIR}/LICENSE.md."
  else say "It is source-available software under the Sustainable Use License, which is in ${HOME_DIR}/LICENSE.md."
  fi
  if [ -n "${stage}" ]; then rm -rf -- "${stage}" || true; stage=""; fi
  if [ "${led}" = 1 ] && ( : < /dev/tty ) 2>/dev/null; then
    printf '\n'
    IT_INSTALL_ON_PATH="${on_path}" PATH="${DIR}:${PATH:-}" "${DIR}/it" "$@" < "${keys}" || exit $?
  else
    IT_INSTALL_ON_PATH="${on_path}" PATH="${DIR}:${PATH:-}" "${DIR}/it" "$@" < /dev/null || exit $?
  fi
  exit 0
fi
OLD_LIBC="It cannot run on this system: the backend program it runs needs version 2.35 of the system's C library (glibc), which Ubuntu 22.04, Debian 12 and Fedora 36 have, and this system has ${old_libc}. The \`it\` command itself works here, and \`it login\` joins an It that runs on another machine."
if [ "${led}" = 0 ]; then
  say "It is source-available software under the Sustainable Use License, which is in ${HOME_DIR}/LICENSE.md."
  # Set apart from what came before it, so that how it ended and what to do next are the last things read
  say ""
  if [ -n "${old_libc}" ]; then
    say "It is installed. ${OLD_LIBC}"
    exit 0
  fi
  say "It is installed. Start it, and connect your agents, with:"
  say ""
  say "  ${it_quoted} setup"
  # An agent that was told to install It reads this and nothing else, unless it found the
  # guide: so what it does next is here, in the two commands that ask nothing of a terminal
  say ""
  say "An agent that is installing It for someone goes on with these two, which ask nothing at a terminal. The first sets It up on this computer and connects one agent app: claude-code, codex, pi, opencode or hermes. The second opens It in a browser on this computer where it can, and prints the link for the person to open there."
  say ""
  say "  ${it_quoted} setup --only <app>"
  say "  ${it_quoted} site"
  say ""
  say "What to ask the person first is in https://itcan.do/install.md"
  exit 0
fi
quietly "Source-available under the Sustainable Use License, which is in ${HOME_DIR}/LICENSE.md."
# Where It cannot run, no setup follows: it would only come to the same end, a few steps on
if [ -n "${old_libc}" ]; then
  mind "${OLD_LIBC}"
  exit 0
fi
# The setup follows at once, led by the program. This script was read from a pipe, so what the
# person types is read from the terminal itself. The folder is on the PATH of the setup, as it
# will be in every terminal opened from now on, and what was downloaded into is cleared first:
# the setup may be at work for as long as the person takes.
if ( : < /dev/tty ) 2>/dev/null; then
  if [ -n "${stage}" ]; then rm -rf -- "${stage}" || true; stage=""; fi
  printf '\n'
  IT_INSTALL_FLOW=1 IT_INSTALL_ON_PATH="${on_path}" PATH="${DIR}:${PATH:-}" "${DIR}/it" setup < "${keys}" || exit $?
else
  printf '\n  Next:  %s setup\n\n' "${it_quoted}"
fi
}
