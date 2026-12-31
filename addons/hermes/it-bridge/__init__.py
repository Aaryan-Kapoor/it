# Copyright (c) 2026 Aaryan Kapoor. Part of It, which is source-available under the Sustainable Use License 1.0 (SUL-1.0).
# The terms are in LICENSE.md beside this add-on.
"""The It add-on for Hermes Agent.

It runs inside Hermes and brings the user's clicks on It pages into the conversation that made
the page:

  - the plain `hermes` terminal: the click starts a turn when the conversation is idle. While a
    turn is running the click waits, because a message sent then would interrupt the turn.
  - the Hermes TUI, the desktop app and the messaging gateway: the click is given to Hermes at
    once, and Hermes itself keeps it until the running turn is over.

It asks the connector on this machine for the clicks. Once there are none, it has the connector
hold one request open for all its conversations that is answered when there are (`/ring`), and
asks about those it names. That request waits in a thread of its own. A connector from before it
could do that is asked about each conversation once a second. Ownership, retries and receipts
live in the connector. Nothing is kept here except which clicks the agent already has, so that
none is handed over twice.
"""

import contextvars
import hashlib
import hmac
import http.client
import io
import json
import os
import re
import secrets
import socket
import threading
import time
from urllib.parse import quote

# Where It keeps its files, when that was somewhere other than the usual folder at the time
# `it setup` put this add-on in place. `it setup` fills it in. The IT_HOME variable comes first.
IT_HOME_AT_SETUP = None

HARNESS = "hermes"
ADDON_VERSION = "IT_ADDON_BUILD"
POLL_SECONDS = 1.0  # the connector takes a conversation to be listening if it asked in the last 5 seconds
ASK_SECONDS = 2.0  # how long the connector may stay silent before it is given up on
DEADLINE_SECONDS = 3.0  # how long one question may take from start to finish, however its answer arrives
RING_SECONDS = 25.0  # how long the connector is asked to hold a request open while it has nothing for the conversations asked about
RING_FIRST_SECONDS = 2.0  # and how long the first time, and after one that was not answered: only once that is seen to work is one held for longer
RINGS_FAILED_MOST = 3  # how many of those in a row may fail: past that this add-on asks every second for as long as Hermes runs
RUNG_MOST = 10  # how many such requests in a row may be answered with less than a second between them: past that, a second is waited
MOST_BYTES = 256 * 1024  # an answer longer than this, head and all, is not read to its end, and counts as no answer
SETTLE_SECONDS = 1.0  # how long a turn must have been over before a click is handed over, when only the hooks can be seen
REFUSED_SECONDS = 60.0  # how long a conversation is left alone after Hermes would not take a message for it
REFUSED_TIMES = 3  # after this many refusals in a row it is forgotten, until it has another turn
REMEMBERED = 2000  # how many handed-over clicks are remembered
MOST_TALKS = 40  # how many conversations one Hermes process is asked for at once, which is as many as the connector watches (a gateway may hold hundreds)
_CANNOT_TELL = object()


class _UnixConnection(http.client.HTTPConnection):
    """Plain HTTP over the connector's socket file."""

    def __init__(self, path):
        super().__init__("it", timeout=ASK_SECONDS)
        self._path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self._path)


class _Bounded(io.RawIOBase):
    """What the other end sends, read no later than a deadline and no further than a limit.

    Something that is not the connector may be at the other end, and may send without end, or
    a little at a time for ever. Either would otherwise keep this add-on's one thread reading.
    """

    def __init__(self, sock, deadline, silent):
        super().__init__()
        self._sock = sock
        self._raw = sock.makefile("rb", buffering=0)
        self._deadline = deadline
        self._silent = silent
        self._size = 0

    def readable(self):
        return True

    def readinto(self, buffer):
        # Counted from when the question was asked, and not put off by bytes that keep arriving
        left = self._deadline - time.monotonic()
        if left <= 0:
            raise TimeoutError("the answer took too long")
        self._sock.settimeout(min(self._silent, left))
        count = self._raw.readinto(buffer) or 0
        self._size += count
        if self._size > MOST_BYTES:
            raise OSError("the answer was too long")
        return count

    def close(self):
        try:
            self._raw.close()
        finally:
            super().close()


class _Answer(http.client.HTTPResponse):
    """An answer whose every byte, from its first line on, is read through `_Bounded`."""

    def __init__(self, sock, deadline, silent, *args, **kwargs):
        super().__init__(sock, *args, **kwargs)
        self.fp.close()
        self.fp = io.BufferedReader(_Bounded(sock, deadline, silent))


class _Held:
    """A request that the connector holds open for this add-on, in a thread of its own."""

    def __init__(self, about, seconds):
        self.seconds = seconds  # how long the connector is asked to hold it
        self.about = about  # the conversations it is about, and what the add-on said of itself with it
        self.rang = None  # once it is over: the conversations there is something for, or None if the connector holds none open
        self.over = False
        self._sock = None
        self._lock = threading.Lock()

    def on(self, sock):
        """It goes over this connection. An error if it was given up on before it could be asked."""
        with self._lock:
            if self.over:
                raise OSError("given up on")
            self._sock = sock

    def end(self, rang=None):
        """It is over: it was answered, or it is given up on, and then whoever waits for its answer stops waiting. Whether it was not over before."""
        with self._lock:
            if self.over:
                return False
            self.over = True
            self.rang = rang
            sock, self._sock = self._sock, None
        try:
            if sock is not None:
                sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        return True


def _seal(token, nonce, what):
    """The code that proves a message came from someone who knows the token, without the token being sent."""
    return hmac.new(token.encode("utf-8"), nonce.encode("utf-8") + b"\n" + what, hashlib.sha256).hexdigest()


def _it_home():
    """It's folder: where the IT_HOME variable says, or where it was when the add-on was set up, or the usual place."""
    return os.environ.get("IT_HOME") or (isinstance(IT_HOME_AT_SETUP, str) and IT_HOME_AT_SETUP) or os.path.join(os.path.expanduser("~"), ".it")


def _from_record(later, earlier):
    """What `later` reads from Hermes's own record of conversations through its storage interface, or else what `earlier` reads from it through SessionDB. Raises where neither can.

    From Hermes 0.23.3 the record is read through the storage interface, as Hermes's plugin
    guide says to (persistence_assembly.py, open_persistence_reader), and what is left of
    SessionDB says nothing of compression. An earlier Hermes has it in SessionDB, read the way
    its own tools read it (tools/process_registry_results.py, _owns_result). Both are looks that
    change nothing.
    """
    try:
        from persistence_assembly import open_persistence_reader, profile_scope

        with open_persistence_reader(profile_scope().profile_dir) as record:
            return later(record)
    except Exception:
        pass
    from hermes_state import SessionDB

    record = SessionDB(read_only=True)
    try:
        return earlier(record)
    finally:
        record.close()


def _ended_by_reset(row):
    """Whether a row of Hermes's record is a transcript that a reset in place ended.

    A reset in place (/new in a program that keeps the conversation open) ends the transcript the
    conversation was in with this reason and starts a fresh one, which the record of compression
    does not lead to (hermes_state_mutation_reset.py in 0.23.1, SessionBindingRepository.reset_target
    in 1.0.0). The row is a dict from SessionDB and a record with attributes from the storage interface.
    """
    end = row.get("end_reason") if isinstance(row, dict) else getattr(row, "end_reason", None)
    return end == "session_reset"


def _where_now(sessions):
    """Where the conversation that was in each of these transcripts goes on now, as far as Hermes's own record says. One it cannot be read for is left out.

    That is the transcript's compression tip, which is the id itself where nothing followed it,
    or None where that tip is a transcript a reset in place ended. A reset ends the transcript the
    conversation is in, and the tip of every transcript the conversation was in before stops at
    the first one a reset ended. So for a transcript the conversation was in at some time, a tip
    that no reset ended is the transcript it is in now, and None says that it was started afresh
    since, in a transcript nothing here leads to. Both looks change nothing.
    """

    def look(tip, row):
        found = {}
        for session in sessions:
            try:
                now = tip(session)
                if isinstance(now, str) and now:
                    found[session] = None if _ended_by_reset(row(now)) else str(now)
            except Exception:
                continue
        return found

    try:
        return _from_record(lambda record: look(record.lineage.tip, record.sessions.get), lambda record: look(record.get_compression_tip, record.get_session))
    except Exception:
        return {}


def _receipt_names(session):
    """The transcript that a conversation opened by this id is in now, as the receipt Hermes keeps for it names it, or None.

    Compression and a reset in place both move the receipt on. Hermes's storage interface lets a
    plugin read it (persistence/conversation/lineage.py, current_segments), and SessionDB in an
    earlier Hermes keeps it where a plugin is not given it, so there the answer is None, as it is
    where the record cannot be read.
    """

    def later(record):
        now = record.lineage.current_segments([session]).get(session)
        return str(now) if isinstance(now, str) and now else None

    try:
        return _from_record(later, lambda record: None)
    except Exception:
        return None


def _continues(old, new):
    """Whether Hermes's own record says that the conversation which had one id goes on under the other.

    A new id is what a compressed conversation has, and also what the terminal shows after
    /resume, /new and /branch, and those are other conversations. So the record is read. If it
    cannot be read, the answer is no.
    """
    return _where_now([old]).get(old) == new


def _carried():
    """The id Hermes marks a command with if one is run now, in the turn whose hook is running. Nothing if it cannot be told."""
    try:
        from gateway.session_context import get_session_env

        return str(get_session_env("HERMES_SESSION_ID", "") or "")
    except Exception:
        return str(os.environ.get("HERMES_SESSION_ID") or "")


def _nobodys(session):
    """Whether Hermes keeps no conversation under an id. If its record cannot be read, the answer is no."""
    try:
        from hermes_state import SessionDB

        record = SessionDB(read_only=True)
        try:
            return record.get_session(session) is None
        finally:
            record.close()
    except Exception:
        return False


def _has_hook(name):
    """Whether this Hermes fires a hook of that name. Yes if it cannot be told.

    Hermes keeps a callback for a hook it does not know, never calls it, and writes a warning
    to its log each time it loads the plugin (hermes_cli/plugins.py, register_hook). So a hook
    that only a later Hermes has is registered only where Hermes lists it.
    """
    try:
        from hermes_cli.plugins import VALID_HOOKS

        return name in VALID_HOOKS
    except Exception:
        return True


def _serves_several_profiles():
    """Whether this Hermes process serves more than one profile, as Hermes counts the profiles its gateway serves. No if it cannot be told.

    A gateway that serves several profiles (hermes_cli/profiles.py, profiles_to_serve, with the
    process's multiplex flag from agent/secret_scope.py) can hand a click by name to another
    conversation than the one that made its page, where nothing has been written since it was
    opened. So there a conversation is asked about from its first turn, as before Hermes said
    when one is opened.
    """
    try:
        from agent.secret_scope import is_multiplex_active
        from hermes_cli.profiles import profiles_to_serve

        return len(profiles_to_serve(bool(is_multiplex_active()))) > 1
    except Exception:
        return False


class _Talk:
    """One conversation in this Hermes process."""

    def __init__(self, session, key):
        # What the conversation's shell commands see as HERMES_SESSION_ID. The `it` command
        # reports that, so it is the id It knows the conversation's pages by. Hermes changes
        # it when it compresses a long conversation.
        self.id = session
        # Hermes's own lasting name for the conversation, which a message to it is addressed
        # by. The plain terminal holds one conversation and has no such name.
        self.key = key
        self.was = []  # ids it had before, which the connector has not been told about yet
        self.told = set()  # every id it had before that the connector has been told about, or is about to be
        self.running = False  # a turn is in progress, as far as the hooks have said
        self.idle_since = 0.0
        self.closed = False  # Hermes put it away: nothing is asked for it until it has another turn
        self.refused = 0
        self.wait_until = 0.0
        self.opens = 0  # how often Hermes has said that it was opened, so that a refusal from before the last time is not held against it
        self.seen = 0.0
        self.looked_up = None  # the last other id the terminal showed, which Hermes's record was asked about
        self.carried = None  # the last id its commands were seen to carry that was not its own
        self.quiet = None  # the id under which the connector last had nothing for it, where the connector can say when it has
        self.entered()

    def entered(self):
        """This Hermes has come to the conversation now, by a clock that only goes forward and by the clock of the day.

        The connector goes by it to tell a Hermes that had the conversation open all along from one
        that came to it while a run of It's own went on there.
        """
        self.since = (time.monotonic(), time.time())
        self.away = False

    def there(self):
        """How long this Hermes has had the conversation, and the run of It's own that it is, where It started it."""
        on, at = self.since
        return {"ms": round((time.monotonic() - on) * 1000), "at": round(at * 1000), "run": os.environ.get("IT_RUN") or ""}

    def became(self, session):
        """The same conversation goes on under another id. Its pages follow it, once the connector has been told.

        Every earlier id is kept until the connector has taken it, however many there are: one
        that was dropped would leave the pages made under it with no conversation to go to.
        """
        self.was = [old for old in self.was + [self.id] if old != session]
        self.told.update(self.was)
        self.id = session


def _session_key():
    """Hermes's lasting name for the conversation whose hook is running now, or nothing.

    Hermes binds it around each turn of the TUI, the desktop app and the gateway, and runs
    hooks inside that binding. No hook is handed it directly.
    """
    try:
        from gateway.session_context import get_session_env

        return str(get_session_env("HERMES_SESSION_KEY", "") or "")
    except Exception:
        return ""


class _Bridge:
    def __init__(self, ctx):
        self._ctx = ctx
        self._instance = secrets.token_hex(12)
        self._lock = threading.Lock()
        self._talks = {}  # by key
        self._helpers = {}  # ids of agents a conversation started to help it, which are not conversations
        self._given = {}  # clicks the agent already has, which must never be handed over a second time
        self._connector = None  # (socket file or None, port or None, token), read from the connector's own file
        self._look_again_at = 0.0
        self._thread = None
        self._stop = threading.Event()
        self._wake = threading.Event()  # set where the next look is not to wait its second out: the connector says that there is something, or the add-on is stopped
        self._held = None  # the request the connector holds open now. This and `_rings` are the asking thread's alone
        self._unheld = 0  # how many of those in a row were not held and answered
        self._ring_seconds = RING_FIRST_SECONDS  # how long the next is to be held open
        self._rings = False  # whether the connector can hold one open, as far as it has said

    # ---------- the connector ----------

    def _find(self):
        now = time.monotonic()
        if now < self._look_again_at:
            return self._connector
        home = _it_home()
        found = None
        try:
            with open(os.path.join(home, "connector.json"), encoding="utf-8") as file:
                said = json.load(file)
            # Only a token and a port number are taken from the file. The socket is always the
            # one in that same folder, whatever the file says, so nothing in it can point
            # anywhere else.
            path = os.path.join(home, "connector.sock") if isinstance(said.get("socket"), str) and said["socket"] else None
            if path and not hasattr(socket, "AF_UNIX"):
                path = None
            port = said.get("port") if type(said.get("port")) is int and 0 < said["port"] < 65536 else None
            token = said.get("token")
            if isinstance(token, str) and re.fullmatch(r"[0-9a-f]{16,128}", token) and (path or port):
                found = (path, port, token)
        except Exception:
            pass
        self._connector = found
        self._look_again_at = now + (30 if found else 3)
        return found

    def _replaced(self):
        """Whether another connector has taken the place of the one last asked, as its file then says.

        The one before may not know it yet, or be stopped where it stands, and a request that it
        holds open would go on. The new one takes a conversation it has not heard from within
        seconds to be closed.
        """
        was = self._connector
        if was is None:
            return False
        self._look_again_at = 0.0
        found = self._find()
        if found is None:
            self._connector = was
            return False
        return found[2] != was[2]

    def _ask(self, path, body=None, held=None):
        """One question to the connector. Its answer, or None if there was none to be believed.

        None is also what an answer comes to that took too long or was too long. That is settled
        before its seal is looked at and before any of it is read as JSON. `held` is given for a
        request the connector is to hold open: it may stay silent for as long as it was asked to.
        """
        found = self._find()
        if not found:
            return None
        socket_path, port, token = found
        if path == "/session" or path.startswith("/clicks?"):
            body = {**(body or {}), "instance": self._instance, "addon": self._addon()}
        method = "GET" if body is None else "POST"
        sent = b"" if body is None else json.dumps(body).encode("utf-8")
        # Over the socket, which only this user can open, the token is shown. Over a port it never
        # is: the request and the answer are each sealed with it, so a program that took the
        # connector's port after a crash learns nothing, and nothing it answers is believed.
        nonce = secrets.token_hex(16)
        if socket_path:
            connection = _UnixConnection(socket_path)
            proof = {"x-it-token": token}
        else:
            connection = http.client.HTTPConnection("127.0.0.1", port, timeout=ASK_SECONDS)
            proof = {"x-it-nonce": nonce, "x-it-mac": _seal(token, nonce, ("%s\n%s\n" % (method, path)).encode("utf-8") + sent)}
        takes = DEADLINE_SECONDS if held is None else held.seconds + DEADLINE_SECONDS
        silent = ASK_SECONDS if held is None else takes
        deadline = time.monotonic() + takes
        connection.response_class = lambda sock, *args, **kwargs: _Answer(sock, deadline, silent, *args, **kwargs)
        try:
            if held is not None:
                connection.connect()
                held.on(connection.sock)
            connection.request(method, path, body=sent or None, headers={**proof, "content-type": "application/json"})
            answer = connection.getresponse()
            text = answer.read()
            if answer.status == 401:
                self._look_again_at = 0.0  # the connector restarted: read its file again
            if answer.status != 200 or not text:
                return None
            if not socket_path and not hmac.compare_digest(answer.headers.get("x-it-mac") or "", _seal(token, nonce, b"200\n" + text)):
                return None
            return json.loads(text)
        except Exception:
            # One that this add-on gave up on itself says nothing of the connector
            if held is None or not held.over:
                self._look_again_at = 0.0
        finally:
            try:
                connection.close()
            except Exception:
                pass
        return None

    # ---------- what Hermes says ----------

    def turn_started(self, session_id="", **_):
        talk = self._note(session_id)
        if talk:
            talk.running = True
            try:
                self._follow_mark(talk)
            except Exception:
                pass  # nothing here may reach Hermes
        # Nothing is returned: Hermes adds whatever this hook returns to the user's message

    def _follow_mark(self, talk):
        """Has the connector follow the id this conversation's commands carry, when it is not the conversation's own.

        Hermes marks each command a conversation runs with HERMES_SESSION_ID, and the `it`
        command files a page under that. In the terminal the mark stops being the
        conversation's after its first turn: when a turn ends, Hermes starts a review of the
        conversation in the background, as an agent with an id of its own, and that id is what
        the conversation's commands carry from then on. Hermes keeps no conversation under it,
        so a page made under it had nobody to hear its clicks.

        Nothing an add-on sets reaches those commands afresh (Hermes's shell keeps the first
        value it saw of any variable but Hermes's own), so the mark is followed: the connector
        is told that what is made under it is this conversation's, as it is told when Hermes
        gives a conversation a new id. It is told now, before the turn runs its first command.
        Only an id Hermes keeps no conversation under is followed, so that one conversation
        never takes another's pages.
        """
        carried = _carried()
        if not carried or carried == talk.carried:
            return
        with self._lock:
            session = talk.id
            known = carried == session or carried in self._helpers or carried in talk.was or any(t.id == carried for t in self._talks.values())
        if known or not _nobodys(carried):
            return
        talk.carried = carried
        if self._ask("/session", {"harness": HARNESS, "session": session, "was": carried}) is None:
            # The connector could not be asked. It is told with the conversation's other earlier ids, before it is next asked for clicks.
            with self._lock:
                if carried not in talk.was and carried != talk.id:
                    talk.was.append(carried)

    def turn_ended(self, session_id="", **_):
        talk = self._note(session_id)
        if talk:
            talk.running = False
            talk.idle_since = time.monotonic()

    def conversation_opened(self, session_id="", **said):
        """Hermes's TUI or desktop app has a conversation open, before anything is written in it.

        The TUI fires this hook once it has built a conversation's agent, whether the
        conversation is new or saved and opened again, and names the conversation by its
        lasting name, the id it was opened under (tui_gateway/session_registry.py,
        _start_session_services). A message by that name reaches that conversation and no other
        (tui_gateway/plugin_inject.py), so from now on it is asked about, and its first click can
        start a turn before the person has sent anything.

        The plain terminal fires the hook only for /new, and nothing when a saved conversation
        is resumed, so a conversation there is still asked about from its first turn. The
        messaging gateway fires it with a conversation's id where a message needs the chat's
        name, which no hook is handed. Neither is taken.
        """
        if not isinstance(session_id, str) or not session_id:
            return
        # The gateway's shape. The id it gives is not a name a message could go by.
        if "old_session_id" in said or "new_session_id" in said:
            return
        if not self._holds_by_name():
            return
        with self._lock:
            if session_id in self._helpers:
                return
            talk = self._talks.get(session_id)
            if talk is None:
                talk = self._talks[session_id] = _Talk(session_id, session_id)
            self._opened_afresh(talk)
            self._heard(talk)

    def client_opened(self, session_id="", **_):
        """A program of Hermes's has a conversation open in Hermes's gateway, before anything is written in it.

        A Hermes whose gateway holds the conversations of its plain terminal, its TUI and its
        desktop app loads this add-on in that gateway, and from Hermes 0.23.1 fires this hook
        there each time one of those programs opens a conversation, new or saved
        (gateway/session_open.py). It runs with the conversation's lasting name bound, as the
        hooks of a turn do. So the conversation is asked about from now on, as it is from its
        first turn, and a click on a page of a saved conversation starts a turn before the person
        has sent anything in it.

        The hook names the conversation by the id Hermes first kept it under. Its turns, its
        commands and the pages they make carry the id of the transcript it is in now, which
        Hermes puts it away by, and which is another once Hermes has compressed it or the person
        has started it afresh in place with /new. That is the id it is asked about under. Only
        after a compression do the pages made under an earlier id belong to it still.

        Where Hermes lets a plugin read the receipt it keeps for the conversation, the receipt
        names that transcript. Where it does not, the compression tip of the id it was opened by
        is that transcript unless a reset ended it, which says that the conversation was started
        afresh at some time. Then the compression tip of the transcript a turn of it last named is
        that transcript unless a reset ended that one too. Where neither says, the conversation is
        not asked about until a turn names its transcript, so that no click on a page made before
        a reset can start a turn in the transcript the reset began. Where the record cannot be
        read, a conversation whose hooks gave this very id is asked about again, one that a turn
        gave another id keeps it, and any other is asked about from its next turn.

        Only a conversation with a name is taken, since a message by that name reaches that
        conversation and no other. An earlier Hermes has no such hook. Where its gateway holds
        the conversations, from 0.22.3 in the TUI, a saved one is asked about from its next turn.
        """
        key = _session_key()
        if not key or not isinstance(session_id, str) or not session_id or _serves_several_profiles():
            return
        with self._lock:
            if session_id in self._helpers:
                return
            here = self._talks.get(key)
            heard = here.id if here is not None else None
        # Read outside the lock, since it reads a file of Hermes's
        named = _receipt_names(session_id)
        known = _where_now([session_id] if heard in (None, session_id) else [session_id, heard])
        if named:
            now = named
        elif known.get(session_id):
            now = known[session_id]  # never started afresh, so the compression tip is where it is
        elif heard is not None and known.get(heard):
            now = known[heard]  # where a turn last said, or where Hermes compressed it from there
        elif session_id in known:
            # Started afresh in place, in a transcript nothing this Hermes lets a plugin read
            # leads to. It is not asked about until a turn names that transcript.
            with self._lock:
                if here is not None and self._talks.get(key) is here and here.id == heard:
                    here.closed = True
            return
        elif heard == session_id:
            now = session_id  # the record cannot be read, and a hook gave this very id
        else:
            return  # the record cannot be read, so what a turn said stands
        with self._lock:
            if self._talks.get(key) is not here or (here is not None and here.id != heard):
                return  # a turn spoke for the conversation meanwhile, and what it said stands
            talk = here
            if talk is not None and talk.id != now and known.get(talk.id) != now:
                talk = None  # not a compression of what was here, which keeps its pages
            if talk is None:
                talk = self._talks[key] = _Talk(now, key)
            elif talk.id != now:
                talk.became(now)
            if known.get(session_id) == now and session_id != now and session_id not in talk.told:
                # The pages made before Hermes compressed it are under the id it was opened by.
                # The connector is told that they are this conversation's, once.
                talk.told.add(session_id)
                talk.was.append(session_id)
            self._opened_afresh(talk)
            self._heard(talk)

    def _opened_afresh(self, talk):
        """A conversation that was just opened can take a message now, whatever Hermes said of one before. Called with the lock held.

        Hermes may still be answering for a message handed over before this, and refuse it. The
        count tells that answer apart, so that it does not leave the conversation alone for a
        minute once it is open again.
        """
        talk.opens += 1
        talk.refused = 0
        talk.wait_until = 0.0
        talk.entered()

    def conversation_closed(self, session_id="", **_):
        """Hermes has put a conversation away, which it names by the transcript the conversation is in now.

        A conversation that Hermes compressed, or that was started afresh in place, since a hook
        last spoke for it is still here under the id it had before. It is put away too where
        Hermes's record says that the conversation in that transcript went on in the one put away,
        or was started afresh since, in a transcript nothing here leads to: such a conversation
        is asked about again only once it is opened again or a turn names its transcript.
        """
        if not isinstance(session_id, str) or not session_id:
            return
        with self._lock:
            found = False
            for talk in self._talks.values():
                if talk.id == session_id:
                    talk.closed = found = True
            others = [] if found or session_id in self._helpers else [talk.id for talk in self._talks.values() if not talk.closed]
        if not others:
            return
        # Asked outside the lock, since it reads a file of Hermes's, and once for them all
        known = _where_now(others)
        with self._lock:
            for talk in self._talks.values():
                if not talk.closed and talk.id in known and known[talk.id] in (None, session_id):
                    talk.closed = True

    def helper_started(self, child_session_id="", **_):
        # An agent started by a conversation fires the same hooks, under an id of its own and
        # inside its parent's binding. It must not be taken for the conversation changing id.
        if isinstance(child_session_id, str) and child_session_id:
            with self._lock:
                self._helpers[child_session_id] = True
                if len(self._helpers) > 1000:
                    for old in list(self._helpers)[:500]:
                        del self._helpers[old]

    def _note(self, session):
        """The conversation a hook spoke for, which from now on is asked about. None if it is not one."""
        if not isinstance(session, str) or not session:
            return None
        key = _session_key()
        with self._lock:
            if session in self._helpers:
                return None
            talk = next((t for t in self._talks.values() if t.id == session), None)
            before = None if talk is not None else self._talks.get(key)
        if talk is None:
            if not key and self._terminal() is None:
                return None  # outside the terminal, a message can only go to a conversation with a name
            # An id not seen before, where another conversation was: in the same terminal, or
            # under the same name. Only if Hermes's record says that the one became the other is
            # it the same conversation, whose pages follow it. A conversation Hermes has put
            # away is never taken up again under another id. Asked outside the lock, since it
            # reads a file of Hermes's.
            same = before is not None and not before.closed and _continues(before.id, session)
            with self._lock:
                if same and self._talks.get(key) is before:
                    # Commands run from here on report the new id, and pages made under the old one follow it
                    before.became(session)
                    talk = before
                else:
                    # Another conversation has taken its place (/resume, /new, /branch). The one
                    # that was here keeps its pages: the connector is not told that it became
                    # this one, and its clicks wait until it is open again.
                    talk = self._talks[key] = _Talk(session, key)
        with self._lock:
            self._heard(talk)
        return talk

    def _heard(self, talk):
        """A hook has just spoken for this conversation, which is asked about from now on. Called with the lock held."""
        if talk.closed:
            talk.entered()
        talk.closed = False
        talk.seen = time.monotonic()
        if len(self._talks) > MOST_TALKS:
            oldest = min(self._talks.values(), key=lambda t: t.seen)
            del self._talks[oldest.key]
        self._begin()

    def _begin(self):
        """Starts the one thread that asks the connector, unless it runs already or the add-on was stopped. Called with the lock held."""
        if self._thread is None and not self._stop.is_set():
            # Started inside a context of its own, so that it never carries along the
            # bindings of whichever conversation's hook happened to start it
            self._thread = threading.Thread(target=contextvars.Context().run, args=(self._run,), name="it-bridge", daemon=True)
            self._thread.start()

    # ---------- what can be seen of Hermes ----------
    #
    # Hermes hands a message to the terminal if this process is one, and otherwise to the TUI or
    # the gateway by the conversation's name, if the person allowed this add-on to do that
    # (hermes_cli/plugins.py, inject_message). The three looks below read the same things Hermes
    # reads there, to avoid taking a click that could not be handed over, or handing one over in
    # the middle of a turn. They are looks at Hermes's insides, so each one may fail on a later
    # Hermes, and each then falls back to what is safe.

    def _terminal(self):
        """The terminal interface if this process is one, None if it is not, _CANNOT_TELL if this Hermes does not show it."""
        try:
            return self._ctx._manager._cli_ref
        except Exception:
            return _CANNOT_TELL

    def _holds_by_name(self):
        """Whether this process is Hermes's TUI or desktop app, which holds its open conversations by name. No if that cannot be told."""
        if self._terminal() is not None:
            return False  # the plain terminal, or a Hermes that does not show whether it is one
        try:
            return getattr(self._ctx._manager, "has_tui_message_injector", False) is True
        except Exception:
            return False

    def _reachable(self, talk):
        """Whether a message handed to Hermes now would reach this conversation."""
        terminal = self._terminal()
        if terminal is _CANNOT_TELL:
            # By its name a message can only reach the conversation of that name. Without one it
            # would go to whichever conversation a terminal has open, and which that is cannot be told.
            return bool(talk.key)
        if terminal is not None:
            # A run that answers one question and exits takes a message and never reads it
            if os.environ.get("HERMES_SINGLE_QUERY_SESSION") == "1" or getattr(terminal, "_single_query_mode", False) is True:
                return False
            # The terminal puts a message into whichever conversation it has open at that moment
            # (hermes_cli/plugins.py, inject_message), and after /resume or /new that is another
            # one. It keeps the id of the open one in `session_id`. If that is not this
            # conversation's, or cannot be read, nothing is handed over.
            if getattr(terminal, "session_id", None) != talk.id:
                return False
            # Something the person typed may be waiting its turn in the terminal, and it may be
            # a command that goes to another conversation. A click put behind it would follow
            # it there. So a click is only handed over when nothing is waiting; if that cannot
            # be told, the click waits too.
            waiting = getattr(terminal, "_pending_input", None)
            try:
                return waiting is not None and waiting.empty()
            except Exception:
                return False
        if not talk.key:
            return False
        try:
            manager = self._ctx._manager
            if not self._ctx._gateway_injection_allowed():
                return False
            return bool(getattr(manager, "has_tui_message_injector", False) or getattr(manager, "has_gateway_message_injector", False))
        except Exception:
            return True

    def _catch_up(self, talk):
        """Follows a conversation that the terminal compressed between two turns.

        No hook says so until its next turn, and a click may be what starts that turn. The
        terminal shows the new id, and Hermes's record says whether it is the same conversation
        going on. Each id the terminal shows is looked up until the record says so, or five times.
        """
        terminal = self._terminal()
        if terminal is None or terminal is _CANNOT_TELL or talk.key or talk.closed:
            return
        showing = getattr(terminal, "session_id", None)
        if not isinstance(showing, str) or not showing or showing == talk.id or showing == talk.looked_up:
            return
        if _continues(talk.id, showing):
            talk.looked_up = showing
            with self._lock:
                if self._talks.get(talk.key) is talk and not talk.closed:
                    talk.became(showing)
            return
        # Hermes may not have written its record down yet. The id is asked about a few more
        # times before it is taken for another conversation.
        talk.lookups = getattr(talk, "lookups", 0) + 1 if getattr(talk, "asking_about", None) == showing else 1
        talk.asking_about = showing
        if talk.lookups >= 5:
            talk.looked_up = showing

    def _still_in(self, talk, session):
        """Whether a conversation that Hermes holds by name still goes on in the transcript it is asked about under, read just before a click is handed to it.

        A message by name goes into whichever transcript the conversation is in at that moment,
        and no hook says that the person started it afresh in place, or that Hermes compressed it
        between two turns. So Hermes's record is read first. Where it says that a reset started
        the conversation afresh since, the click is not handed over, and the conversation is not
        asked about again until it is opened again or a turn names its transcript, so that the
        clicks on pages made before the reset never reach the fresh transcript and are left for
        It to deal with. Where Hermes compressed it, it is asked about under the id it goes on
        under, from the next asking. Where the record cannot be read, the click is handed over,
        as it always was.
        """
        now = _where_now([session]).get(session, session)
        if now == session:
            return True
        with self._lock:
            if talk.id == session and self._talks.get(talk.key) is talk and not talk.closed:
                if now is None:
                    talk.closed = True
                else:
                    talk.became(now)
        return False

    def _busy(self, talk):
        """Whether a message handed over now would interrupt a turn."""
        terminal = self._terminal()
        if terminal is None:
            return False  # the TUI, the desktop app and the gateway keep it until the turn is over
        running = None if terminal is _CANNOT_TELL else getattr(terminal, "_agent_running", None)
        if isinstance(running, bool):
            return running  # exactly what Hermes looks at to choose between queueing and interrupting
        return talk.running or time.monotonic() - talk.idle_since < SETTLE_SECONDS

    # ---------- asking, handing over, reporting ----------

    def start(self):
        with self._lock:
            self._begin()

    def stop(self):
        self._stop.set()
        self._wake.set()

    def _refused_here(self):
        """Whether Hermes refuses every message this add-on could hand it in this process.

        A Hermes that runs its agent in a gateway loads the add-on there, for its plain terminal
        as for its TUI and desktop app, and takes a plugin's message only once the person has
        allowed it (hermes_cli/plugins_injection.py). Until then no click can be handed over
        here, and the connector is told so, so that It does not say the add-on is at work.
        Only what Hermes plainly says counts: where the process is a terminal, or where it
        cannot be told, nothing is called refused.
        """
        if self._terminal() is not None:
            return False  # the terminal itself, which takes a message without being allowed to, or a Hermes that does not show what it is
        try:
            return self._ctx._gateway_injection_allowed() is False
        except Exception:
            return False

    def _addon(self):
        delivery = callable(getattr(self._ctx, "inject_message", None))
        missing = [] if delivery else ["submit"]
        if delivery and self._refused_here():
            delivery, missing = False, ["consent"]
        return {
            "api": 1,
            "version": ADDON_VERSION,
            "delivery": delivery,
            "idle": False,
            "missing": missing,
        }

    def _run(self):
        rung = 0
        while True:
            woken = self._wake.wait(POLL_SECONDS) if rung < RUNG_MOST else self._stop.wait(POLL_SECONDS)
            self._wake.clear()
            if self._stop.is_set():
                break
            rung = rung + 1 if woken else 0
            try:
                self._look()
            except Exception:
                pass  # nothing here may stop the asking, or reach Hermes
        self._drop()

    def _look(self):
        """Asks about each conversation there may be something for, and has the connector say when there is something for the others."""
        said = self._addon()
        with self._lock:
            talks = list(self._talks.values())
        held = self._held
        replaced = held is not None and not held.over and self._replaced()
        if replaced:
            held.end()
        if held is not None and held.over:
            self._held = None
            if held.rang is None:
                self._rings = False
                self._ring_seconds = RING_FIRST_SECONDS
            elif not held.rang:
                # One that was answered at once shows nothing of an answer that comes late
                self._ring_seconds = RING_SECONDS
            if not replaced:
                self._unheld = self._unheld + 1 if held.rang is None else 0
            for talk in talks:
                if held.rang is None or talk.quiet in held.rang:
                    talk.quiet = None
        # That the add-on runs is said by a request that is held open, and is otherwise said each time
        if not self._rings:
            answer = self._ask("/addon", {"harness": HARNESS, "instance": self._instance, "addon": said})
            self._rings = isinstance(answer, dict) and answer.get("ring") is True and self._unheld < RINGS_FAILED_MOST
        if said["delivery"]:
            for talk in talks:
                try:
                    self._check(talk)
                except Exception:
                    talk.quiet = None  # nothing here may stop the asking
        if self._rings and not self._stop.is_set():
            self._hold([talk for talk in talks if talk.quiet] if said["delivery"] else [], said)
        else:
            self._drop()

    def _hold(self, talks, said):
        """Has the connector hold one request open until it has something for one of these conversations, or while there are none for as long as Hermes is open.

        It tells the connector what asking every second does: that Hermes is open, and that each
        of them is listening. A request that is held open already is left open while it is about
        the same, and given up on once it is not. One that is not answered, or that the connector
        will not hold, is not asked for again before the connector has answered an ordinary question.
        """
        # What it says of a conversation is as asking about it says it: since when this Hermes has it, and which
        # run of It's own this is, if any. So one that Hermes has come back to since is told of anew
        there = [(session, talk.there()) for talk, session in [(talk, talk.quiet) for talk in talks] if session]
        about = (sorted((session, said_of["at"]) for session, said_of in there), said)
        if self._held is not None and self._held.about == about:
            return
        self._drop()
        held = self._held = _Held(about, self._ring_seconds)
        body = {
            "harness": HARNESS,
            "instance": self._instance,
            "addon": said,
            "wait": int(held.seconds * 1000),
            "talks": [{"session": session, "there": said_of} for session, said_of in there],
        }

        def wait():
            answer = self._ask("/ring", body, held)
            rang = answer.get("rang") if isinstance(answer, dict) and answer.get("ok") is True else None
            rang = [r for r in rang if isinstance(r, str)] if isinstance(rang, list) else None
            # One that was not held open is looked at with the next second, and not at once
            if held.end(rang) and rang is not None:
                self._wake.set()

        # In a context of its own, as the thread that asks is. Where no thread can be had now, it is
        # over as one the connector would not hold is: each conversation is asked about again each second
        try:
            threading.Thread(target=contextvars.Context().run, args=(wait,), name="it-bridge-ring", daemon=True).start()
        except Exception:
            held.end()

    def _drop(self):
        """Gives up on the request that is held open."""
        held, self._held = self._held, None
        if held is not None:
            held.end()

    def _check(self, talk):
        # A conversation is only asked about while a click could be handed to it. Asking tells
        # the connector that it is listening, and the connector then sets its clicks aside
        # for this add-on, where nothing else (`it wait`, the site) can have them.
        self._catch_up(talk)
        if talk.closed or time.monotonic() < talk.wait_until:
            talk.quiet = None
            return
        if not self._reachable(talk):
            talk.quiet = None
            talk.away = True  # the terminal shows another conversation, and may come back to this one
            return
        if talk.away:
            talk.entered()
        # The connector had nothing for it when it was last asked, and says so the moment it has
        if talk.quiet == talk.id and not talk.was:
            return
        talk.quiet = None
        while True:
            with self._lock:
                session = talk.id
                old = talk.was[0] if talk.was else None
            if old is None:
                break
            # Asked for under the new id only once the connector knows the old one became it
            if self._ask("/session", {"harness": HARNESS, "session": session, "was": old}) is None:
                return
            with self._lock:
                if talk.was[:1] == [old]:
                    talk.was.pop(0)

        answer = self._ask("/clicks?harness=%s&session=%s&receipts=1" % (HARNESS, quote(session, safe="")), {"there": talk.there()})
        offered = answer.get("clicks") if isinstance(answer, dict) else None
        if not isinstance(offered, list):
            return
        # Whatever is offered is asked for again every second, until it is with the agent or gone
        if not offered and self._rings and answer.get("ring") is True:
            talk.quiet = session
        # The connector offers a click on every asking until it is told the agent has it. So
        # what it offers now is all there is to hand over, and nothing is kept here between askings.
        clicks = [c for c in offered if isinstance(c, dict) and isinstance(c.get("id"), str) and c["id"] and isinstance(c.get("text"), str) and c["text"]]
        with self._lock:
            again = [c for c in clicks if c["id"] in self._given]
            fresh = [c for c in clicks if c["id"] not in self._given]
        # Offered something the agent already has: the earlier report of it was lost, so it is sent again
        if again:
            self._ask("/ack", _acked(again))
        if not fresh or self._busy(talk):
            return
        if talk.key and not self._still_in(talk, session):
            return
        # This calls into Hermes and may read its configuration. A hook can replace the
        # conversation while that happens, so check our record after the host has answered.
        if not self._reachable(talk):
            return
        # The connector's own wording, as it is: it names each click so a repeat can be told apart.
        text = "\n".join(c["text"] for c in fresh)
        with self._lock:
            # A message goes by the chat's name, which /new, /resume or /branch can give to
            # another conversation. A click for the one it left stays with the connector.
            if talk.closed or talk.id != session or self._talks.get(talk.key) is not talk:
                return
            opens = talk.opens
        try:
            # The host accepts only a chat key, with no expected conversation id. This check
            # cannot prevent a switch inside Hermes after we hand the message to it.
            # By name only where there is a name. In the terminal there is none, and an older
            # Hermes does not know the word for it at all.
            taken = (self._ctx.inject_message(text, session_key=talk.key) if talk.key else self._ctx.inject_message(text)) is True
        except Exception:
            taken = False
        if not taken:
            # Hermes would not take it, so the agent does not have it and nothing is reported.
            # The conversation is left alone for a while, which lets the connector give the
            # click to something else that is listening. Not where the conversation was opened
            # again while Hermes answered: that refusal was of the conversation as it was before,
            # and the click is offered again at the next asking.
            with self._lock:
                if talk.opens != opens:
                    return
                talk.refused += 1
                talk.wait_until = time.monotonic() + REFUSED_SECONDS
                if talk.refused >= REFUSED_TIMES and self._talks.get(talk.key) is talk:
                    del self._talks[talk.key]
            return
        talk.refused = 0
        with self._lock:
            for c in fresh:
                self._given[c["id"]] = True
            if len(self._given) > REMEMBERED:
                for old in list(self._given)[: REMEMBERED // 2]:
                    del self._given[old]
        # The agent has these now. If this report is lost, the connector offers them again and is told again.
        self._ask("/ack", _acked(fresh))


def _acked(clicks):
    """What the connector is told of clicks the agent has: each by the receipt it was offered with.

    The connector takes a click anew each time it holds it, under a receipt of that taking, so a
    word of an earlier taking, come late, is not taken for a word of a later one. A connector
    from before receipts offers none, and is told by the click's id alone.
    """
    return {
        "ids": [c["id"] for c in clicks],
        "receipts": [c["receipt"] if isinstance(c.get("receipt"), str) else None for c in clicks],
    }


def register(ctx):
    """Called by Hermes when it loads the add-on, in every Hermes program on the machine."""
    # The commands the agent runs are told where It's folder is too, when it is not the usual
    # place: the `it` command they run must use the same one as this add-on
    if not os.environ.get("IT_HOME") and isinstance(IT_HOME_AT_SETUP, str) and IT_HOME_AT_SETUP:
        os.environ["IT_HOME"] = IT_HOME_AT_SETUP
    # And where the `it` command is. A Hermes started from the terminal It was installed in has a
    # PATH from before It was on it, and the agent then runs `$HOME/.it/bin/it`, which Hermes's
    # own scan of commands stops and asks the person about. Put last, so an `it` of theirs comes first.
    try:
        folder = os.path.join(_it_home(), "bin")
        now = os.environ.get("PATH", "")
        if folder not in now.split(os.pathsep):
            os.environ["PATH"] = now + os.pathsep + folder if now else folder
    except Exception:
        pass
    bridge = _Bridge(ctx)
    try:
        # Hermes is given the way to stop the asking before anything is asked. It rejects a
        # plugin whose registering fails, and a rejected add-on must leave nothing running.
        if callable(getattr(ctx, "on_unload", None)):
            ctx.on_unload(bridge.stop)
        ctx.register_hook("pre_llm_call", bridge.turn_started)
        ctx.register_hook("on_session_reset", bridge.conversation_opened)
        if _has_hook("on_session_open"):
            try:
                ctx.register_hook("on_session_open", bridge.client_opened)
            except Exception:
                pass  # a Hermes that will not take it: a conversation is asked about from its first turn, as in one without the hook
        ctx.register_hook("on_session_end", bridge.turn_ended)
        ctx.register_hook("on_session_finalize", bridge.conversation_closed)
        ctx.register_hook("subagent_start", bridge.helper_started)
        # Report the loaded host even before a turn. A Hermes whose gateway holds its
        # conversations says when one is opened, from 0.23.1 on, and so do the TUI and the desktop
        # app of a Hermes that holds them itself. The plain terminal of such a Hermes says so only
        # of a conversation's first turn.
        bridge.start()
    except BaseException:
        bridge.stop()  # a hook that Hermes kept and calls all the same starts nothing either
        raise
