"""What the Hermes add-on must do, checked against a stand-in for Hermes and a stand-in for the connector.

Run it from this folder with `python3 -m unittest`. Nothing here starts Hermes or touches a
real Hermes or It folder: the connector is a small HTTP server on a socket file in a temp
folder (or on a port, as on Windows), and Hermes is a class that keeps the few promises the
add-on relies on.
"""

import contextlib
import hashlib
import hmac
import http.server
import importlib.util
import itertools
import json
import os
import pathlib
import re
import shutil
import socket
import socketserver
import sys
import tempfile
import queue
import threading
import time
import types
import unittest
import unittest.mock
from urllib.parse import parse_qs, urlsplit

# The CLI's packer copies every file under this folder into the program, so no compiled
# Python may be left here. What Python wrote before this line ran is removed at the end.
sys.dont_write_bytecode = True
HERE = pathlib.Path(__file__).resolve().parent

_spec = importlib.util.spec_from_file_location("it_bridge", HERE / "it-bridge" / "__init__.py")
addon = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(addon)

TOKEN = "".join(["0123456789", "abcdef"]) * 3
A = "20261002_101500_ab12cd"
B = "20261002_113000_ef34ab"
# What the connector hands over for a click. The add-on passes it on as it is, whatever it
# says, so these stand for the connector's own words: a page's name, what a click carried, with
# letters outside ASCII and a line break written out, and the click's name at the end.
TEXT = '[It] the connector\'s words for a click on "Deploy plan" (deploy-plan): approve {"env":"prod","note":"línea\\n2"} [action k57abc]'

# Stands in for gateway/session_context.py in Hermes: the name of the conversation whose hook
# is running, and the id its commands are marked with. Hermes binds the name around each turn of
# the TUI, the desktop app and the gateway.
bound = {"HERMES_SESSION_KEY": ""}
# The ids Hermes keeps a conversation under, as its record has them
kept_by_hermes = set()
# The id of a review Hermes runs in the background when a turn has ended. Hermes keeps no conversation under it.
REVIEW = "20261002_101630_5567df"

# Stands in for Hermes's record of conversations (hermes_state.py, SessionDB): which id a
# conversation went on under when Hermes compressed it. Nothing else gives a conversation a
# new id and leaves it the same conversation.
compressed = {}
# Stands in for the receipt Hermes keeps for each conversation a program of its own made
# (gateway.local_policy.v1:<id>), whose entry names the transcript the conversation is in now.
# Compression moves it along the record above. A reset in place, /new in a program that keeps the
# conversation open, moves it to a fresh transcript and ends the one it was in with the reason
# `session_reset`, which the record of compression does not follow (hermes_state_mutation_reset.py
# in 0.23.1, SessionBindingRepository.reset_target in 1.0.0). Keyed by the id the conversation was
# first kept under.
reset_to = {}
ended_by_reset = set()


def tip_of(session):
    """The id a compressed conversation goes on under, or the id itself where nothing followed it."""
    seen = set()
    while session in compressed and session not in seen:
        seen.add(session)
        session = compressed[session]
    return session


def transcript_of(session):
    """The transcript a conversation is in now: where its receipt points, carried along by compression."""
    return tip_of(reset_to.get(session, session))


def row_of(session):
    """A conversation's row in Hermes's record, with the reason it ended where a reset ended it."""
    if session not in kept_by_hermes:
        return None
    return {"id": session, "end_reason": "session_reset" if session in ended_by_reset else None}


class Record:
    """As much of SessionDB as the add-on reads, opened the way Hermes's own tools open it for a look."""

    def __init__(self, db_path=None, read_only=False):
        assert read_only, "the add-on only ever reads Hermes's record"

    def get_session(self, session_id):
        return row_of(session_id)

    def get_compression_tip(self, session_id):
        return tip_of(session_id)

    def close(self):
        pass


class LaterRecord:
    """What is left of SessionDB from Hermes 0.23.3 on: the methods Hermes's plugin guide lists,
    and none that says which id a compressed conversation went on under (hermes_state.py, _SessionDB)."""

    def __init__(self, db_path=None, read_only=False):
        assert read_only, "the add-on only ever reads Hermes's record"

    def get_session(self, session_id):
        return row_of(session_id)

    def close(self):
        pass

    def __getattr__(self, name):
        raise AttributeError("hermes_state.SessionDB has no attribute %r: it carries only the methods the plugin guide lists" % name)


# The folder of the Hermes profile whose hook is running, which is the one whose record is read
PROFILE = pathlib.Path("/home/someone/.hermes")


def storage_interface():
    """Stands in for persistence_assembly.py, which is how a plugin reads Hermes's record from 0.23.3 on.

    Hermes's plugin guide gives `with open_persistence_reader(profile_scope().profile_dir) as store:`
    for a look that changes nothing. In it `store.lineage.tip(id)` is the id a compressed conversation
    goes on under now, or the id itself where nothing followed it, and `store.lineage.current_segments(ids)`
    is the transcript each is in now: the one its receipt names, else the compression tip
    (persistence/conversation/lineage.py).
    """
    module = types.ModuleType("persistence_assembly")

    @contextlib.contextmanager
    def open_persistence_reader(target, **more):
        assert target == PROFILE, "the record that is read is the one of the profile whose hook is running"
        yield types.SimpleNamespace(
            lineage=types.SimpleNamespace(tip=tip_of, current_segments=lambda ids: {session: transcript_of(session) for session in ids}),
            # A row comes as a record with attributes (persistence/conversation/sessions.py, SessionRecord)
            sessions=types.SimpleNamespace(get=lambda session: None if row_of(session) is None else types.SimpleNamespace(**row_of(session))),
        )

    module.open_persistence_reader = open_persistence_reader
    module.profile_scope = lambda profile=None, *, home=None: types.SimpleNamespace(profile_dir=PROFILE)
    return module


def keeps_its_record_as(release):
    """Sets how Hermes keeps its record of conversations: as 0.23.1 does, as 1.0.0 does, or, with
    None, in some way the add-on cannot read which id a conversation goes on under."""
    sys.modules["hermes_state"].SessionDB = Record if release == "0.23.1" else LaterRecord
    sys.modules.pop("persistence_assembly", None)
    if release == "1.0.0":
        sys.modules["persistence_assembly"] = storage_interface()


def setUpModule():
    hermes_side = types.ModuleType("gateway.session_context")
    hermes_side.get_session_env = lambda name, default="": bound.get(name, default)
    sys.modules["gateway"] = types.ModuleType("gateway")
    sys.modules["gateway.session_context"] = hermes_side
    sys.modules["hermes_state"] = types.ModuleType("hermes_state")
    keeps_its_record_as("0.23.1")


def tearDownModule():
    sys.modules.pop("gateway.session_context", None)
    sys.modules.pop("gateway", None)
    sys.modules.pop("hermes_state", None)
    sys.modules.pop("persistence_assembly", None)
    for folder in (HERE, HERE / "it-bridge"):
        shutil.rmtree(folder / "__pycache__", ignore_errors=True)


def click(id, text=TEXT):
    return {"id": id, "artifact": "deploy-plan", "title": "Deploy plan", "name": "approve", "payload": {"env": "prod"}, "at": 1, "text": text}


def seal(token, nonce, what):
    """As `mac` in packages/cli/src/connector.ts: HMAC-SHA256 of the nonce, a new line and the message, keyed by the token."""
    return hmac.new(token.encode(), nonce.encode() + b"\n" + what, hashlib.sha256).hexdigest()


def until(what, seconds=5.0):
    """Waits for something to become true, and says whether it did."""
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if what():
            return True
        time.sleep(0.01)
    return bool(what())


class Connector:
    """The connector's side of the contract, as packages/cli/src/connector.ts keeps it.

    It listens on a socket file in It's folder, where knowing the token is enough. With
    `port=True` it listens on a port of this machine instead, as it does on Windows, where the
    token is never sent: each request and each answer carries a code made from it.
    """

    def __init__(self, home, token=TOKEN, port=False):
        self.home = home
        self.token = token
        self.log = []  # every request it understood, in order
        self.refused = 0  # requests it did not believe
        self.token_shown = 0  # requests that carried the token itself
        self.offers = {}  # session -> clicks, offered on every asking until the add-on reports them
        self.receipts = []  # the receipts each report named, beside its ids
        self.paths = []  # every path clicks were asked for by
        self.seals_with = None  # set to another token, it stands for some other program that took the port
        self.padding = 0  # above zero, each click offered is padded by this many characters, past what any real answer holds
        self.there = []  # what each asking for clicks said of the add-on's being in the conversation
        self.asking = None  # set to a function, it is called with the conversation each time clicks are asked for, before the answer is given
        self.rings = False  # whether it can hold a request open until it has something for a conversation, which one from before that cannot
        self.reports = 0  # how often it was told by a request of its own that the add-on runs
        self.held = []  # the conversations of each request it holds open now
        self.stopped = False  # True ends each of those with no answer, as they end with the connector's program
        self.changed = threading.Condition()  # told of whatever a request that is held open waits for
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def answer(self, status, body):
                data = json.dumps(body, ensure_ascii=False).encode("utf-8")
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                nonce = self.headers.get("x-it-nonce", "")
                if status != 401 and nonce:
                    self.send_header("x-it-mac", seal(outer.seals_with or outer.token, nonce, b"%d\n" % status + data))
                self.end_headers()
                self.wfile.write(data)

            def known(self, sent):
                if "x-it-token" in self.headers:
                    outer.token_shown += 1
                if not outer.port:
                    return self.headers.get("x-it-token") == outer.token
                if outer.seals_with:
                    return True
                nonce, given = self.headers.get("x-it-nonce", ""), self.headers.get("x-it-mac", "")
                if not re.fullmatch(r"[0-9a-f]{16,64}", nonce) or not re.fullmatch(r"[0-9a-f]{64}", given):
                    return False
                return hmac.compare_digest(seal(outer.token, nonce, ("%s\n%s\n" % (self.command, self.path)).encode() + sent), given)

            def ring(self, body):
                sessions = [talk["session"] for talk in body["talks"]]
                there = lambda: [session for session in sessions if outer.offers.get(session)]
                until = time.monotonic() + body["wait"] / 1000
                with outer.changed:
                    outer.held.append(sessions)
                    while not there() and time.monotonic() < until and not outer.stopped and not self.hung_up():
                        outer.changed.wait(0.02)
                    outer.held.remove(sessions)
                if outer.stopped:
                    return
                try:
                    self.answer(200, {"ok": True, "rang": there()})
                except OSError:
                    pass

            def hung_up(self):
                self.connection.setblocking(False)
                try:
                    return self.connection.recv(1, socket.MSG_PEEK) == b""
                except BlockingIOError:
                    return False
                except OSError:
                    return True
                finally:
                    self.connection.setblocking(True)

            def do_GET(self):
                if not self.known(b""):
                    outer.refused += 1
                    return self.answer(401, {"error": "not for you"})
                url = urlsplit(self.path)
                query = parse_qs(url.query)
                if url.path != "/clicks":
                    return self.answer(404, {"error": "no such thing"})
                harness, session = query.get("harness", [""])[0], query.get("session", [""])[0]
                outer.paths.append(self.path)
                outer.log.append(("clicks", harness, session))
                if outer.asking:
                    outer.asking(session)
                offered = list(outer.offers.get(session, []))
                self.answer(200, {"clicks": [{**c, "title": "x" * outer.padding} for c in offered] if outer.padding else offered})

            def do_POST(self):
                sent = self.rfile.read(int(self.headers.get("content-length", "0")))
                if not self.known(sent):
                    outer.refused += 1
                    return self.answer(401, {"error": "not for you"})
                body = json.loads(sent or b"{}")
                if self.path.startswith("/clicks?"):
                    url = urlsplit(self.path)
                    query = parse_qs(url.query)
                    harness, session = query.get("harness", [""])[0], query.get("session", [""])[0]
                    outer.paths.append(self.path)
                    outer.there.append((session, body.get("there")))
                    outer.log.append(("clicks", harness, session))
                    if outer.asking:
                        outer.asking(session)
                    offered = list(outer.offers.get(session, []))
                    return self.answer(200, {"clicks": [{**c, "title": "x" * outer.padding} for c in offered] if outer.padding else offered, **({"ring": True} if outer.rings else {})})
                if self.path == "/ring" and outer.rings:
                    outer.log.append(("ring", tuple(talk["session"] for talk in body["talks"])))
                    outer.runtime = body
                    return self.ring(body)
                if self.path == "/addon":
                    outer.runtime = body
                    outer.reports += 1
                    return self.answer(200, {"ok": True, **({"ring": True} if outer.rings else {})})
                if self.path == "/ack":
                    outer.log.append(("ack", tuple(body["ids"])))
                    outer.receipts.append(body.get("receipts"))
                    for session in outer.offers:
                        outer.offers[session] = [c for c in outer.offers[session] if c["id"] not in body["ids"]]
                    return self.answer(200, {"ok": True, "acked": len(body["ids"])})
                if self.path == "/session":
                    outer.log.append(("session", body["harness"], body["session"], body.get("was")))
                    return self.answer(200, {"ok": True})
                self.answer(404, {"error": "no such thing"})

        if port:
            self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
            self.port = self.server.server_address[1]
        else:
            self.server = socketserver.ThreadingUnixStreamServer(os.path.join(home, "connector.sock"), Handler)
            self.port = None
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def write_file(self, text=None):
        where = {"port": self.port} if self.port else {"socket": os.path.join(self.home, "connector.sock")}
        said = json.dumps({**where, "token": self.token, "pid": 1}) if text is None else text
        with open(os.path.join(self.home, "connector.json"), "w", encoding="utf-8") as file:
            file.write(said)

    def offer(self, session, *clicks):
        with self.changed:
            self.offers[session] = self.offers.get(session, []) + list(clicks)
            self.changed.notify_all()

    def asked(self):
        return [entry[1:] for entry in self.log if entry[0] == "clicks"]

    def acks(self):
        return [entry[1] for entry in self.log if entry[0] == "ack"]

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class Dribbler:
    """Something that took the connector's port, and answers a little at a time, for ever."""

    def __init__(self):
        self.listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.listener.bind(("127.0.0.1", 0))
        self.listener.listen()
        self.port = self.listener.getsockname()[1]
        self.lasted = []  # how long each asker stayed before hanging up
        threading.Thread(target=self._serve, daemon=True).start()

    def _serve(self):
        while True:
            try:
                link, _ = self.listener.accept()
            except OSError:
                return
            threading.Thread(target=self._drip, args=(link,), daemon=True).start()

    def _drip(self, link):
        began = time.monotonic()
        try:
            link.recv(65536)
            # Not even the head of the answer ever ends
            link.sendall(b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nx-more: ")
            while True:
                link.sendall(b"a")
                time.sleep(0.02)
        except OSError:
            pass
        finally:
            self.lasted.append(time.monotonic() - began)
            link.close()

    def close(self):
        self.listener.close()


class Hermes:
    """Stands in for the context Hermes hands a plugin (hermes_cli/plugins.py, PluginContext).

    `inject_message` decides as the real one does: the terminal first, then a named
    conversation if the person allowed it and something in the process can take it.
    """

    def __init__(self, terminal=None, allowed=True, host=True, takes=True):
        self.hooks = {}
        self.unloads = []
        self.messages = []  # (content, role, session_key) of every message Hermes took
        self.interrupted = []  # messages that landed in the middle of a turn in the terminal
        self.tried = 0
        self.allowed = allowed
        self.takes = takes
        self.refuses = set()  # hooks this Hermes will not take a callback for
        self._manager = types.SimpleNamespace(_cli_ref=terminal, has_tui_message_injector=False, has_gateway_message_injector=host)

    def register_hook(self, name, callback):
        if name in self.refuses:
            raise ValueError("this Hermes takes no callback for %s" % name)
        self.hooks.setdefault(name, []).append(callback)

    def on_unload(self, callback):
        self.unloads.append(callback)

    def _gateway_injection_allowed(self):
        return self.allowed

    def inject_message(self, content, role="user", *, session_key=None):
        self.tried += 1
        if not self.takes:
            return False
        terminal = self._manager._cli_ref
        if terminal is not None:
            if terminal._agent_running:
                self.interrupted.append(content)
        elif not session_key or not self.allowed or not self._manager.has_gateway_message_injector:
            return False
        self.messages.append((content, role, session_key))
        return True

    def fire(self, name, **kwargs):
        """Calls the add-on's hooks the way Hermes does: by keyword, with more than it asked for."""
        for callback in self.hooks.get(name, []):
            returned = callback(telemetry_schema_version="hermes.observer.v1", **kwargs)
            assert returned is None, "Hermes adds whatever pre_llm_call returns to the user's message"

    def _shown(self):
        """The terminal, if this Hermes is one, whether or not a plugin can still see it."""
        return getattr(getattr(self, "_manager", None) or getattr(self, "_hidden", None), "_cli_ref", None)

    def shows(self, session):
        """The terminal has this conversation open now. It keeps the id of the open one in `session_id`."""
        self._shown().session_id = session

    def resume(self, session):
        """The person goes to another conversation in the same terminal (/resume). No hook says so
        (hermes_cli/cli_commands_mixin.py, _handle_resume_command): the terminal just has another id."""
        self.shows(session)

    def compress(self, old, new):
        """Hermes compresses a conversation, which goes on under a new id. Its record says which
        became which, and the terminal shows the new one. No hook says so."""
        compressed[old] = new
        kept_by_hermes.add(new)
        if self._shown() is not None and self._shown().session_id == old:
            self._shown().session_id = new

    def turn(self, session, running=True):
        self.begins(session)
        if not running:
            self.ends(session)

    def begins(self, session):
        self.fire("pre_llm_call", session_id=session, task_id="t", turn_id="turn-1", user_message="hi", conversation_history=[], is_first_turn=False, model="m", platform="cli", parent_session_id="", sender_id="")

    def ends(self, session):
        self.fire("on_session_end", session_id=session, task_id="t", turn_id="turn-1", completed=True, failed=False, interrupted=False, turn_exit_reason="done", model="m", platform="cli")


class Tui(Hermes):
    """Stands in for Hermes's TUI and desktop app (tui_gateway): a process with no terminal, which
    holds each open conversation by its lasting name, the id the conversation was opened under.

    Opening a conversation, new or saved, builds its agent and then fires `on_session_reset` with
    that name (tui_gateway/session_registry.py, _start_session_services). Closing one fires
    `on_session_end` and `on_session_finalize` (tui_gateway/session_lifecycle.py). A message by
    name reaches an open conversation of that name and no other, and is refused for a name
    nothing has open (tui_gateway/plugin_inject.py).
    """

    def __init__(self, **more):
        super().__init__(terminal=None, host=False, **more)
        self._manager.has_tui_message_injector = True
        self.open_now = set()

    def open(self, key):
        self.open_now.add(key)
        self.fire("on_session_reset", session_id=key, platform="tui")

    def close(self, key):
        self.open_now.discard(key)
        self.fire("on_session_end", session_id=key, completed=False, interrupted=True, model="m", platform="tui")
        self.fire("on_session_finalize", session_id=key, platform="tui")

    def inject_message(self, content, role="user", *, session_key=None):
        self.tried += 1
        if not self.takes or not session_key or not self.allowed or session_key not in self.open_now:
            return False
        self.messages.append((content, role, session_key))
        return True


class Gateway(Hermes):
    """Stands in for the gateway of a Hermes from 0.23.1 on, which holds every conversation of the
    plain terminal, the TUI and the desktop app, and is where the add-on is loaded.

    The gateway knows a conversation by the id it was first kept under, which its lasting name
    carries, and a program opens it by that id. Each time one does, for a new conversation or a
    saved one, the gateway fires `on_session_open` with that id, on a thread of its own with the
    conversation's lasting name bound (gateway/session_open.py, _Open._deliver). A turn's hooks
    run with the same name bound, and carry the id the conversation's commands are marked with
    (agent/turn_context.py), which is another one once Hermes has compressed the conversation.
    When the program lets go of it, the gateway fires `on_session_finalize` with that later id
    too, and with no name bound (gateway/session_viewer_close.py, _run_close_lifecycle). A
    message by a name reaches the conversation of that name while a program has it open.
    """

    def __init__(self, **more):
        super().__init__(terminal=None, host=True, **more)
        self.open_now = set()

    @staticmethod
    def name_of(session):
        return "agent:main:local:dm:" + session

    @staticmethod
    def now(session):
        """The transcript a conversation opened by this id is in now, as Hermes's own record has it."""
        return transcript_of(session)

    def reset(self, session, fresh):
        """The person starts the conversation afresh in place, with /new in a program that keeps it
        open. Its lasting name stays, and its turns from now on carry the id of a fresh transcript.
        No hook the add-on goes by says so."""
        ended_by_reset.add(self.now(session))
        reset_to[session] = fresh
        kept_by_hermes.add(fresh)

    def open(self, session, reason="resume", platform="tui"):
        self.open_now.add(session)
        before = bound["HERMES_SESSION_KEY"]
        bound["HERMES_SESSION_KEY"] = self.name_of(session)
        try:
            self.fire("on_session_open", session_id=session, platform=platform, reason=reason)
        finally:
            bound["HERMES_SESSION_KEY"] = before

    def close(self, session):
        self.open_now.discard(session)
        self.fire("on_session_finalize", session_id=self.now(session), platform="local", reason="tui_shutdown")

    def turn(self, session, running=True, compresses=None):
        """A turn of the conversation a program opened by this id. With `compresses`, Hermes
        compresses the conversation in the middle of the turn, which goes on under that id."""
        before = bound["HERMES_SESSION_KEY"]
        bound["HERMES_SESSION_KEY"] = self.name_of(session)
        try:
            self.begins(self.now(session))
            if compresses:
                self.compress(self.now(session), compresses)
            if not running:
                self.ends(self.now(session))
        finally:
            bound["HERMES_SESSION_KEY"] = before

    def inject_message(self, content, role="user", *, session_key=None):
        self.tried += 1
        if not self.takes or not self.allowed or session_key not in {self.name_of(session) for session in self.open_now}:
            return False
        self.messages.append((content, role, session_key))
        return True


class LaterHermes(Hermes):
    """A Hermes whose insides have changed, so that only the hooks and inject_message are left."""

    def __init__(self):
        super().__init__(terminal=types.SimpleNamespace(_agent_running=False, session_id=None, _pending_input=queue.Queue()))
        self._hidden = self._manager
        del self._manager

    def inject_message(self, content, role="user", *, session_key=None):
        self._manager = self._hidden
        try:
            return super().inject_message(content, role, session_key=session_key)
        finally:
            del self._manager


class Case(unittest.TestCase):
    RECORD = "0.23.1"  # the Hermes whose way of keeping its record of conversations the tests of a class run against

    def setUp(self):
        keeps_its_record_as(self.RECORD)
        self.addCleanup(keeps_its_record_as, "0.23.1")
        self.home = tempfile.mkdtemp(prefix="it-")
        self.kept = {name: os.environ.get(name) for name in ("IT_HOME", "HERMES_SINGLE_QUERY_SESSION")}
        os.environ["IT_HOME"] = self.home
        os.environ.pop("HERMES_SINGLE_QUERY_SESSION", None)
        self.speeds = (addon.POLL_SECONDS, addon.SETTLE_SECONDS, addon.REFUSED_SECONDS)
        addon.POLL_SECONDS, addon.SETTLE_SECONDS, addon.REFUSED_SECONDS = 0.02, 0.05, 0.05
        bound["HERMES_SESSION_KEY"] = ""
        bound.pop("HERMES_SESSION_ID", None)
        kept_by_hermes.clear()
        kept_by_hermes.update({A, B})
        compressed.clear()
        reset_to.clear()
        ended_by_reset.clear()
        self.connector = self.connects()
        self.connector.write_file()
        self.loaded = []

    def connects(self):
        """The connector the add-on of a test finds."""
        return Connector(self.home)

    def tearDown(self):
        for hermes in self.loaded:
            for unload in hermes.unloads:
                unload()
        self.connector.close()
        addon.POLL_SECONDS, addon.SETTLE_SECONDS, addon.REFUSED_SECONDS = self.speeds
        for name, value in self.kept.items():
            os.environ.pop(name, None) if value is None else os.environ.__setitem__(name, value)
        shutil.rmtree(self.home, ignore_errors=True)

    def load(self, hermes):
        addon.register(hermes)
        self.loaded.append(hermes)
        return hermes

    def terminal(self, running=False, showing=A, **more):
        """A Hermes in the plain terminal, which has one conversation open: A, unless the test says otherwise."""
        return self.load(Hermes(terminal=types.SimpleNamespace(_agent_running=running, session_id=showing, _pending_input=queue.Queue()), **more))

    def a_while(self):
        time.sleep(0.3)  # fifteen askings


class InTheTerminal(Case):
    def test_an_idle_loaded_host_reports_the_missing_discovery_hook_without_guessing_a_session(self):
        self.terminal()
        self.assertTrue(until(lambda: hasattr(self.connector, "runtime")))
        self.assertEqual(self.connector.runtime["harness"], "hermes")
        self.assertEqual(self.connector.runtime["addon"]["api"], 1)
        self.assertFalse(self.connector.runtime["addon"]["idle"])
        self.assertEqual(self.connector.asked(), [])

    def test_a_missing_message_api_is_reported_without_taking_clicks(self):
        hermes = self.terminal()
        hermes.inject_message = None
        self.assertTrue(until(lambda: hasattr(self.connector, "runtime") and not self.connector.runtime["addon"]["delivery"]))
        self.assertEqual(self.connector.asked(), [])

    def test_it_asks_for_the_conversation_its_shell_commands_report(self):
        hermes = self.terminal()
        self.assertEqual(self.connector.log, [], "nothing is asked before a conversation has a turn")
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: len(self.connector.asked()) >= 3), "it keeps asking, so the connector knows it is listening")
        self.assertEqual(set(self.connector.asked()), {("hermes", A)})
        self.assertEqual(self.connector.refused, 0, "every request carries the token")

    def test_it_hands_over_the_connectors_text_as_it_is_and_reports_it(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.connector.offer(A, click("k57abc"))
        self.assertTrue(until(lambda: self.connector.acks()))
        self.assertEqual(hermes.messages, [(TEXT, "user", None)])
        self.assertEqual(self.connector.acks(), [("k57abc",)])

    def test_clicks_offered_together_go_in_one_message(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.connector.offers[A] = [click("one", "[It] first [action one]"), click("two", "[It] second [action two]")]
        self.assertTrue(until(lambda: self.connector.acks()))
        self.assertEqual(hermes.messages, [("[It] first [action one]\n[It] second [action two]", "user", None)])
        self.assertEqual(self.connector.acks(), [("one", "two")])

    def test_it_holds_a_click_while_a_turn_is_running(self):
        hermes = self.terminal(running=True)
        hermes.turn(A)
        self.connector.offer(A, click("k1"))
        self.a_while()
        self.assertEqual(hermes.tried, 0, "a message now would interrupt the turn")
        self.assertEqual(self.connector.acks(), [])
        self.assertGreater(len(self.connector.asked()), 5, "it goes on asking, so the click stays set aside for it")
        hermes._manager._cli_ref._agent_running = False
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.acks()))
        self.assertEqual([m[0] for m in hermes.messages], [TEXT])
        self.assertEqual(hermes.interrupted, [])

    def test_it_holds_through_the_moment_before_the_hooks_say_a_turn_began(self):
        # The terminal marks a turn as running when the person presses Enter, some time before
        # the first hook of that turn runs
        hermes = self.terminal()
        hermes.turn(A, running=False)
        until(lambda: self.connector.asked())
        hermes._manager._cli_ref._agent_running = True
        self.connector.offer(A, click("k1"))
        self.a_while()
        self.assertEqual(hermes.tried, 0)

    def test_a_click_offered_twice_is_handed_over_once(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: len(self.connector.acks()) == 1))
        # The connector did not get the report, so it offers the click again
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: len(self.connector.acks()) == 2), "it is reported again")
        self.a_while()
        self.assertEqual(len(hermes.messages), 1, "and not handed over again")
        self.assertEqual(self.connector.acks()[:2], [("k1",), ("k1",)])

    def test_it_asks_with_receipts_and_reports_a_click_by_the_receipt_it_was_offered_with(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.connector.offer(A, {**click("k1"), "receipt": "receipt-of-the-first-taking"})
        self.assertTrue(until(lambda: len(self.connector.acks()) == 1))
        self.assertEqual(self.connector.receipts, [["receipt-of-the-first-taking"]])
        self.assertTrue(all(path.endswith("&receipts=1") for path in self.connector.paths), self.connector.paths)
        # The connector did not get the report. It has taken the click anew since, and offers it
        # under the receipt of that taking: it is reported by the receipt it is offered with now
        self.connector.offer(A, {**click("k1"), "receipt": "receipt-of-the-second-taking"})
        self.assertTrue(until(lambda: len(self.connector.acks()) == 2))
        self.assertEqual(self.connector.receipts[1], ["receipt-of-the-second-taking"])
        # A connector from before receipts offers none, and is told by the click's id alone
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: len(self.connector.acks()) == 3))
        self.assertEqual(self.connector.receipts[2], [None])
        self.a_while()
        self.assertEqual(len(hermes.messages), 1, "and it is handed over once")

    def test_a_click_hermes_would_not_take_is_not_reported(self):
        hermes = self.terminal(takes=False)
        hermes.turn(A, running=False)
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: hermes.tried >= 1))
        self.a_while()
        self.assertEqual(self.connector.acks(), [])
        self.assertLessEqual(hermes.tried, addon.REFUSED_TIMES, "and after a few tries the conversation is left alone")

    def test_a_click_without_the_connectors_text_is_not_reworded(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.connector.offers[A] = [{"id": "k1", "name": "approve", "payload": {}}]
        self.a_while()
        self.assertEqual(hermes.tried, 0)

    def test_a_compressed_conversation_is_followed_and_the_connector_is_told_before_it_is_asked_for(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.asked()))
        compressed[A] = B  # Hermes compresses the conversation during its next turn, which gives it a new id
        hermes.turn(B, running=False)  # the hooks of that turn carry the new id
        hermes.shows(B)  # and the terminal shows it once the turn is over (hermes_cli/cli_chat_turn_mixin.py)
        self.assertTrue(until(lambda: ("hermes", B) in self.connector.asked()))
        log = self.connector.log
        told = log.index(("session", "hermes", B, A))
        self.assertLess(told, log.index(("clicks", "hermes", B)))
        self.assertNotIn(("clicks", "hermes", A), log[told:], "the old id is not asked for any more")
        self.connector.offer(B, click("k1"))
        self.assertTrue(until(lambda: hermes.messages))

    def test_the_id_hermes_marks_commands_with_after_a_turn_is_followed_when_it_is_nobodys(self):
        # When a turn ends Hermes starts a review in the background under an id of its own, and
        # the conversation's commands carry that id from then on. A page made under it is this
        # conversation's, and the connector is told so before the turn runs anything.
        hermes = self.terminal()
        bound["HERMES_SESSION_ID"] = A
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.asked()))
        self.assertNotIn(("session", "hermes", A, A), self.connector.log, "its own id is not told as an earlier one")
        bound["HERMES_SESSION_ID"] = REVIEW
        told = len(self.connector.log)
        hermes.turn(A, running=True)
        self.assertIn(("session", "hermes", A, REVIEW), self.connector.log[told:], "told within the hook itself, before the turn's first command")
        again = len(self.connector.log)
        hermes.turn(A, running=False)
        self.a_while()
        self.assertNotIn(("session", "hermes", A, REVIEW), self.connector.log[again:], "and told once")
        self.assertEqual({asked for asked in self.connector.asked()}, {("hermes", A)}, "it goes on asking for the conversation, never for the review")

    def test_an_id_hermes_keeps_a_conversation_under_is_never_followed(self):
        # After /resume the commands may still carry the conversation the person left. Its pages are its own.
        hermes = self.terminal()
        bound["HERMES_SESSION_ID"] = B
        hermes.turn(A, running=False)
        self.a_while()
        self.assertNotIn(("session", "hermes", A, B), self.connector.log)

    def test_a_mark_that_could_not_be_told_at_once_is_told_before_the_conversation_is_next_asked_for(self):
        talk = addon._Talk(A, "")
        bridge = addon._Bridge(None)
        bridge._catch_up = lambda talk: None
        bridge._reachable = lambda talk: True
        log = []
        there = False

        def ask(route, body=None):
            if not there:
                return None  # the connector cannot be asked
            log.append((route.split("?")[0], body and body.get("was")))
            return {"ok": True, "clicks": []}

        bridge._ask = ask
        bound["HERMES_SESSION_ID"] = REVIEW
        bridge._follow_mark(talk)
        self.assertEqual(talk.was, [REVIEW], "kept, with the conversation's other earlier ids")
        there = True
        bridge._check(talk)
        self.assertEqual(log, [("/session", REVIEW), ("/clicks", None)])
        self.assertEqual(talk.was, [])

    def test_a_conversation_compressed_between_turns_is_followed_without_waiting_for_its_next_turn(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.asked()))
        hermes.compress(A, B)  # /compress: no hook says so, and the click may be what starts the next turn
        self.assertTrue(until(lambda: ("session", "hermes", B, A) in self.connector.log))
        self.connector.offer(B, click("k1"))
        self.assertTrue(until(lambda: self.connector.acks()))
        self.assertEqual(hermes.messages, [(TEXT, "user", None)])

    def test_every_id_a_conversation_had_while_the_connector_was_away_is_told_once_it_is_back_however_many_there_were(self):
        ids = ["20261002_%02d0000_aaaaaa" % hour for hour in range(10, 18)]
        talk = addon._Talk(ids[0], None)
        for later in ids[1:]:  # compressed seven times over, and the connector told of none of it
            talk.became(later)
        bridge = addon._Bridge(None)
        bridge._catch_up = lambda talk: None
        bridge._reachable = lambda talk: True
        told = []

        def ask(route, body=None):
            if route == "/session":
                told.append((body["was"], body["session"]))
            return {"ok": True, "clicks": []}

        bridge._ask = ask
        bridge._check(talk)
        self.assertEqual(told, [(old, ids[-1]) for old in ids[:-1]], "the pages made under each earlier id follow the conversation")
        self.assertEqual(talk.was, [])

    def test_a_hermes_whose_terminal_takes_a_message_without_any_name_is_given_one_without(self):
        hermes = self.terminal()
        took = []

        def older(content, role="user"):  # as an earlier Hermes has it: no word for a conversation's name
            took.append(content)
            hermes.messages.append((content, role, None))
            return True

        hermes.inject_message = older
        hermes.turn(A, running=False)
        self.connector.offer(A, click("k1", "[It] for A [action k1]"))
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(took, ["[It] for A [action k1]"])

    def test_a_click_is_not_put_behind_something_the_person_typed_that_is_still_waiting(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.asked()))
        # The person has typed /resume, and the terminal has not yet got to it
        hermes._manager._cli_ref._pending_input.put("/resume other")
        time.sleep(0.1)
        self.connector.offer(A, click("k1", "[It] for A [action k1]"))
        self.a_while()
        self.assertEqual(hermes.tried, 0, "a click put behind it would follow it into the other conversation")
        # Nothing is waiting any more, and the terminal still has this conversation open
        hermes._manager._cli_ref._pending_input.get_nowait()
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))

    def test_a_click_is_not_given_to_another_conversation_the_person_went_to(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.asked()))
        hermes.resume(B)  # /resume: the terminal now has another conversation open, and no hook has said so
        time.sleep(0.1)
        asked = len(self.connector.log)
        self.connector.offer(A, click("k1", "[It] for A [action k1]"))
        self.a_while()
        self.assertEqual(hermes.tried, 0, "a message handed over now would land in the other conversation")
        self.assertEqual(len(self.connector.log), asked, "nor is its click set aside here, where nothing else could have it")
        # The other conversation has a turn. It is not the first one under a new id, so nothing follows it there.
        hermes.turn(B, running=False)
        self.assertTrue(until(lambda: ("hermes", B) in self.connector.asked()))
        self.a_while()
        self.assertEqual([e for e in self.connector.log if e[0] == "session"], [])
        self.assertEqual(hermes.tried, 0)
        self.connector.offer(B, click("k2", "[It] for B [action k2]"))
        self.assertTrue(until(lambda: self.connector.acks() == [("k2",)]))
        self.assertEqual(hermes.messages, [("[It] for B [action k2]", "user", None)])
        # Back in the first conversation, its click is waiting for it
        hermes.resume(A)
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: len(self.connector.acks()) == 2))
        self.assertEqual(hermes.messages[1], ("[It] for A [action k1]", "user", None))
        self.assertEqual([e for e in self.connector.log if e[0] == "session"], [])

    def test_how_long_it_has_the_conversation_open_is_said_and_begins_anew_as_the_person_comes_back_to_it(self):
        def last(session):
            return [there for asked, there in self.connector.there if asked == session][-1]

        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: len(self.connector.there) > 2))
        first, before = self.connector.there[0][1], last(A)
        self.assertEqual(before["run"], "")
        self.assertEqual(before["at"], first["at"])
        self.assertGreater(before["ms"], first["ms"])
        self.assertLess(abs(before["at"] + before["ms"] - time.time() * 1000), 2000)
        # Compressed, it is the same conversation going on
        compressed[A] = "20261002_120000_cd56ef"
        hermes.compress(A, "20261002_120000_cd56ef")
        self.assertTrue(until(lambda: any(asked != A for asked, _ in self.connector.there)))
        self.assertEqual(self.connector.there[-1][1]["at"], first["at"])
        # To another conversation and back, with no turn and no hook of either
        hermes.resume(B)
        time.sleep(0.3)
        asked = len(self.connector.there)
        hermes.resume("20261002_120000_cd56ef")
        self.assertTrue(until(lambda: len(self.connector.there) > asked))
        self.assertGreater(self.connector.there[-1][1]["at"], first["at"])

    def test_a_conversation_hermes_put_away_is_not_taken_up_again_under_another_id(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.asked()))
        hermes.fire("on_session_finalize", session_id=A, platform="cli")  # /new
        compressed[A] = B  # even if the record were to say so
        hermes.shows(B)
        hermes.turn(B, running=False)
        self.assertTrue(until(lambda: ("hermes", B) in self.connector.asked()))
        self.a_while()
        self.assertEqual([e for e in self.connector.log if e[0] == "session"], [])

    def test_nothing_is_handed_over_when_the_terminal_does_not_say_which_conversation_it_has_open(self):
        hermes = self.terminal(showing=None)  # a later Hermes that keeps the id somewhere else
        hermes.turn(A, running=False)
        self.connector.offer(A, click("k1"))
        self.a_while()
        self.assertEqual(self.connector.log, [])
        self.assertEqual(hermes.tried, 0)

    def test_an_agent_started_by_the_conversation_is_not_taken_for_it(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        hermes.fire("subagent_start", parent_session_id=A, child_session_id=B, child_role="worker", child_goal="look")
        hermes.turn(B, running=False)
        self.a_while()
        self.assertEqual(set(self.connector.asked()), {("hermes", A)})
        self.assertEqual([e for e in self.connector.log if e[0] == "session"], [])

    def test_a_conversation_hermes_put_away_is_not_asked_about(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.asked()))
        hermes.fire("on_session_finalize", session_id=A, platform="cli")
        time.sleep(0.1)
        before = len(self.connector.log)
        self.a_while()
        self.assertEqual(len(self.connector.log), before)

    def test_a_run_that_answers_once_and_exits_is_never_asked_about(self):
        os.environ["HERMES_SINGLE_QUERY_SESSION"] = "1"
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.connector.offer(A, click("k1"))
        self.a_while()
        self.assertEqual(self.connector.log, [])
        self.assertEqual(hermes.tried, 0)

    def test_a_wrong_token_is_read_again_from_the_connectors_file(self):
        self.connector.token = "f" * 48  # the connector restarted and made a new one
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: self.connector.refused >= 2))
        self.assertEqual(hermes.tried, 0)
        self.connector.write_file()
        self.assertTrue(until(lambda: self.connector.acks()))
        self.assertEqual(len(hermes.messages), 1)

    def test_the_socket_is_the_one_in_its_folder_whatever_the_file_says(self):
        self.connector.write_file(json.dumps({"socket": "/nowhere/else.sock", "token": TOKEN}))
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.asked()))


class WhenOnlyTheHooksCanBeSeen(Case):
    def test_nothing_is_handed_over_in_a_terminal_whose_open_conversation_cannot_be_told(self):
        # A message with no name on it goes to whichever conversation the terminal has open. The
        # hooks alone do not say which that is after /resume, so nothing is handed over, and
        # nothing is asked, which leaves the click for whatever else could take it.
        hermes = self.load(LaterHermes())
        hermes.turn(A, running=False)
        self.connector.offer(A, click("k1"))
        self.a_while()
        self.assertEqual(self.connector.log, [])
        self.assertEqual(hermes.tried, 0)

    def test_a_conversation_with_a_name_still_gets_its_click_by_that_name(self):
        hermes = self.load(LaterHermes())
        bound["HERMES_SESSION_KEY"] = "agent:main:telegram:dm:42"
        hermes.turn(A)
        self.connector.offer(A, click("k1"))
        self.a_while()
        self.assertEqual(hermes.tried, 0, "held while the hooks say a turn is running")
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.acks()))
        self.assertEqual(hermes.messages, [(TEXT, "user", "agent:main:telegram:dm:42")])


class InTheTuiAndTheGateway(Case):
    KEY = "agent:main:telegram:dm:42"

    def named(self, **more):
        return self.load(Hermes(terminal=None, **more))

    def test_the_click_goes_to_the_conversation_by_name_even_during_a_turn(self):
        # Hermes keeps it until the turn is over (tui_gateway/plugin_inject.py, gateway/run_busy.py)
        hermes = self.named()
        bound["HERMES_SESSION_KEY"] = self.KEY
        hermes.turn(A)
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: self.connector.acks()))
        self.assertEqual(hermes.messages, [(TEXT, "user", self.KEY)])
        self.assertEqual(set(self.connector.asked()), {("hermes", A)})

    def test_each_conversation_gets_its_own_clicks(self):
        hermes = self.named()
        bound["HERMES_SESSION_KEY"] = "ses_one"
        hermes.turn(A, running=False)
        bound["HERMES_SESSION_KEY"] = "ses_two"
        hermes.turn(B, running=False)
        bound["HERMES_SESSION_KEY"] = ""
        self.connector.offer(B, click("k2", "[It] for two [action k2]"))
        self.connector.offer(A, click("k1", "[It] for one [action k1]"))
        self.assertTrue(until(lambda: len(self.connector.acks()) == 2))
        self.assertEqual(sorted(hermes.messages), [("[It] for one [action k1]", "user", "ses_one"), ("[It] for two [action k2]", "user", "ses_two")])

    def test_another_conversation_under_the_same_name_does_not_get_the_first_ones_pages(self):
        hermes = self.named()
        bound["HERMES_SESSION_KEY"] = self.KEY
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.asked()))
        hermes.turn(B, running=False)  # /new or /resume in the same chat: another conversation, not the first one compressed
        self.assertTrue(until(lambda: ("hermes", B) in self.connector.asked()))
        self.a_while()
        self.assertEqual([e for e in self.connector.log if e[0] == "session"], [])
        # A compressed conversation, though, is still followed under its name
        compressed[B] = "20261002_120000_cd56ef"
        hermes.turn("20261002_120000_cd56ef", running=False)
        self.assertTrue(until(lambda: ("session", "hermes", "20261002_120000_cd56ef", B) in self.connector.log))

    def test_a_click_asked_for_before_the_chat_went_to_another_conversation_is_not_given_to_that_one(self):
        hermes = self.named()
        bound["HERMES_SESSION_KEY"] = self.KEY
        went = []

        def goes_elsewhere(session):
            # /new in the same chat while the connector is answering for A: B has its first turn under the same name
            if session == A and not went:
                went.append(B)
                hermes.turn(B, running=False)

        self.connector.asking = goes_elsewhere
        self.connector.offer(A, click("k1"))
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: ("hermes", B) in self.connector.asked()))
        self.a_while()
        self.assertEqual(hermes.messages, [], "a message goes by the chat's name, which is B's now")
        self.assertEqual(self.connector.acks(), [], "the click is still A's to have")

    def test_a_chat_switch_during_the_last_host_check_leaves_the_click_for_its_original_conversation(self):
        hermes = self.named()
        bound["HERMES_SESSION_KEY"] = self.KEY
        checking = threading.Event()
        carry_on = threading.Event()

        def allowed():
            # Hermes reads its configuration here. Hold that read after the connector has
            # answered, while the host's other thread starts a conversation under the same key.
            if ("hermes", A) in self.connector.asked() and not checking.is_set():
                checking.set()
                return carry_on.wait(5)
            return True

        hermes._gateway_injection_allowed = allowed
        self.connector.offer(A, click("k1"))
        hermes.turn(A, running=False)
        try:
            self.assertTrue(checking.wait(5), "the last host check runs after the connector answered")
            hermes.turn(B, running=False)
        finally:
            carry_on.set()
        self.assertTrue(until(lambda: ("hermes", B) in self.connector.asked()))
        self.assertEqual(hermes.messages, [], "the chat belongs to B before the host check finishes")
        self.assertEqual(self.connector.acks(), [], "A's click was not handed over")

        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.acks()))
        self.assertEqual(hermes.messages, [(TEXT, "user", self.KEY)])
        self.assertEqual(self.connector.acks(), [("k1",)], "the same click reaches A when it returns")

    def test_as_many_conversations_are_asked_about_as_the_connector_listens_for_and_past_that_the_one_heard_from_longest_ago_gives_way(self):
        # The number is the connector's own, read from where It keeps it
        protocol = (HERE.parent.parent / "packages" / "protocol" / "src" / "index.ts").read_text(encoding="utf-8")
        most = int(re.search(r"^export const LISTENING_MOST = (\d+)$", protocol, re.MULTILINE).group(1))
        hermes = self.named()
        ids = ["20261002_10%04d_ab12cd" % i for i in range(most + 1)]
        for i, session in enumerate(ids[:most]):
            bound["HERMES_SESSION_KEY"] = "chat-%d" % i
            hermes.turn(session, running=False)
        self.assertTrue(until(lambda: set(self.connector.asked()) == {("hermes", session) for session in ids[:most]}))
        # One more than the connector listens for: the first, which has had no turn since, is the one not asked about
        bound["HERMES_SESSION_KEY"] = "chat-%d" % most
        hermes.turn(ids[most], running=False)
        self.assertTrue(until(lambda: ("hermes", ids[most]) in self.connector.asked()))
        del self.connector.log[:]
        self.a_while()
        self.assertEqual(set(self.connector.asked()), {("hermes", session) for session in ids[1:]})

    def test_nothing_is_asked_until_the_person_has_allowed_messages(self):
        hermes = self.named(allowed=False)
        bound["HERMES_SESSION_KEY"] = self.KEY
        hermes.turn(A, running=False)
        self.connector.offer(A, click("k1"))
        self.a_while()
        self.assertEqual(self.connector.log, [], "asking would set the click aside where nothing else could have it")
        hermes.allowed = True
        self.assertTrue(until(lambda: self.connector.acks()))

    def test_a_hermes_that_refuses_its_messages_is_not_said_to_deliver_until_the_person_allows_them(self):
        # Hermes 0.23.1 runs the plain terminal's agent in a gateway too, where the add-on is loaded
        # and every message is refused until the person has allowed it. It said it could deliver all the same.
        hermes = self.named(allowed=False)
        self.assertTrue(until(lambda: hasattr(self.connector, "runtime") and self.connector.runtime["addon"]["delivery"] is False))
        self.assertEqual(self.connector.runtime["addon"]["missing"], ["consent"])
        bound["HERMES_SESSION_KEY"] = self.KEY
        hermes.turn(A, running=False)
        self.connector.offer(A, click("k1"))
        self.a_while()
        self.assertEqual(self.connector.log, [])
        self.assertEqual(self.connector.runtime["addon"]["missing"], ["consent"])
        # Allowed while Hermes runs: the next report says so, and the click that waited is handed over
        hermes.allowed = True
        self.assertTrue(until(lambda: self.connector.runtime["addon"]["delivery"] is True))
        self.assertEqual(self.connector.runtime["addon"]["missing"], [])
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(hermes.messages, [(TEXT, "user", self.KEY)])

    def test_a_terminal_that_takes_messages_without_being_allowed_is_still_said_to_deliver(self):
        # The plain terminal of a Hermes that runs its own agent takes a message whatever the setting says
        self.terminal(allowed=False)
        self.assertTrue(until(lambda: hasattr(self.connector, "runtime")))
        self.a_while()
        self.assertEqual((self.connector.runtime["addon"]["delivery"], self.connector.runtime["addon"]["missing"]), (True, []))

    def test_a_hermes_that_does_not_show_whether_it_allows_messages_is_not_called_refusing(self):
        hermes = Hermes(terminal=None, allowed=False)
        hermes._gateway_injection_allowed = None
        self.load(hermes)
        self.assertTrue(until(lambda: hasattr(self.connector, "runtime")))
        self.a_while()
        self.assertEqual((self.connector.runtime["addon"]["delivery"], self.connector.runtime["addon"]["missing"]), (True, []))

    def test_nothing_is_asked_where_no_message_could_be_taken(self):
        for hermes, key in ((self.named(host=False), self.KEY), (self.named(), "")):
            bound["HERMES_SESSION_KEY"] = key
            hermes.turn(A, running=False)
        self.connector.offer(A, click("k1"))
        self.a_while()
        self.assertEqual(self.connector.log, [])


class TheManifest(Case):
    def test_it_declares_every_hook_the_add_on_registers_and_no_other(self):
        # Hermes's own check of a plugin (hermes_cli/plugin_validate.py) fails one that registers a hook it does not declare
        manifest = (HERE / "it-bridge" / "plugin.yaml").read_text(encoding="utf-8")
        declared = re.search(r"^provides_hooks:\n((?:  - .+\n)+)", manifest, re.MULTILINE).group(1)
        hermes = self.terminal()
        self.assertEqual(set(re.findall(r"  - (\S+)", declared)), set(hermes.hooks))


class BeforeTheFirstMessage(Case):
    """A conversation the person opens, new or saved, and has not yet written anything in."""

    def tui(self, **more):
        return self.load(Tui(**more))

    def test_a_saved_conversation_opened_in_the_tui_gets_its_first_click_before_any_message(self):
        hermes = self.tui()
        hermes.open(A)
        self.assertTrue(until(lambda: ("hermes", A) in self.connector.asked()), "it is listened for as soon as it is open")
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(hermes.messages, [(TEXT, "user", A)])
        self.assertEqual(set(self.connector.asked()), {("hermes", A)})

    def test_auto_wake_still_waits_while_a_tui_is_open(self):
        hermes = self.tui()
        hermes.open(A)
        self.assertTrue(until(lambda: ("hermes", A) in self.connector.asked()))
        # A conversation the TUI holds may still not be listened for (the person has not allowed
        # messages, or the conversation was opened in a way that builds no agent), so the app
        # goes on saying that it cannot account for every open conversation
        self.assertFalse(self.connector.runtime["addon"]["idle"])

    def test_its_first_turn_goes_on_with_the_same_conversation(self):
        hermes = self.tui()
        hermes.open(A)
        self.assertTrue(until(lambda: ("hermes", A) in self.connector.asked()))
        bound["HERMES_SESSION_KEY"] = A
        hermes.turn(A, running=False)
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(hermes.messages, [(TEXT, "user", A)])
        self.assertEqual([e for e in self.connector.log if e[0] == "session"], [], "no other id is told to the connector")

    def test_a_conversation_left_for_another_before_its_click_is_not_given_it_and_the_other_gets_its_own(self):
        hermes = self.tui()
        hermes.open(A)
        self.assertTrue(until(lambda: ("hermes", A) in self.connector.asked()))
        hermes.close(A)
        hermes.open(B)
        self.assertTrue(until(lambda: ("hermes", B) in self.connector.asked()))
        del self.connector.log[:]
        self.connector.offer(A, click("k1", "[It] for A [action k1]"))
        self.connector.offer(B, click("k2", "[It] for B [action k2]"))
        self.assertTrue(until(lambda: self.connector.acks() == [("k2",)]))
        self.a_while()
        self.assertEqual(hermes.messages, [("[It] for B [action k2]", "user", B)])
        self.assertNotIn(("hermes", A), self.connector.asked(), "the one that was left is not asked about, so its click waits for it")
        self.assertEqual(hermes.tried, 1)

    def test_a_switch_while_the_connector_answers_leaves_the_click_with_the_conversation_that_made_its_page(self):
        hermes = self.tui()
        went = []

        def switches(session):
            # The person goes from A to B while the connector is answering for A
            if session == A and not went:
                went.append(B)
                hermes.close(A)
                hermes.open(B)

        self.connector.asking = switches
        self.connector.offer(A, click("k1"))
        hermes.open(A)
        self.assertTrue(until(lambda: ("hermes", B) in self.connector.asked()))
        self.a_while()
        self.assertEqual(hermes.tried, 0, "nothing is handed to Hermes for a conversation that was left")
        self.assertEqual(self.connector.acks(), [], "the click is still A's to have")
        # Back in A, its click reaches it
        hermes.open(A)
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(hermes.messages, [(TEXT, "user", A)])

    def test_a_conversation_opened_again_after_hermes_refused_its_click_is_tried_at_once(self):
        addon.REFUSED_SECONDS = 30
        hermes = self.tui()
        hermes.open(A)
        self.assertTrue(until(lambda: ("hermes", A) in self.connector.asked()))
        # The TUI let go of the conversation and its hook has not said so yet, so Hermes refuses the click
        hermes.open_now.discard(A)
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: hermes.tried == 1))
        self.assertEqual(self.connector.acks(), [])
        # Opening it again is word that it can take a message now
        hermes.open(A)
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(hermes.messages, [(TEXT, "user", A)])

    def test_nothing_is_asked_for_an_opened_conversation_until_the_person_has_allowed_messages(self):
        hermes = self.tui(allowed=False)
        hermes.open(A)
        self.connector.offer(A, click("k1"))
        self.a_while()
        self.assertEqual(self.connector.asked(), [], "asking would set the click aside where nothing else could have it")
        hermes.allowed = True
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))

    def test_the_terminal_listens_from_a_conversations_first_turn_and_not_before(self):
        # The plain terminal fires the hook only for /new, and nothing at all when a saved
        # conversation is resumed (hermes_cli/cli_session_mixin.py, cli_commands_mixin.py)
        hermes = self.terminal(showing=B)
        hermes.fire("on_session_reset", session_id=B, platform="cli", reason="new_session")
        self.connector.offer(B, click("k1"))
        self.a_while()
        self.assertEqual(self.connector.asked(), [])
        self.assertEqual(hermes.tried, 0)
        hermes.turn(B, running=False)
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))

    def test_the_messaging_gateway_starting_another_conversation_in_a_chat_is_not_taken_for_one_opened(self):
        # The gateway gives the conversation's id, and a message there goes by the chat's name
        hermes = self.tui()
        hermes._manager.has_gateway_message_injector = True
        hermes.fire("on_session_reset", session_id=B, reason="new_session", platform="telegram", old_session_id=A, new_session_id=B)
        self.connector.offer(B, click("k1"))
        self.a_while()
        self.assertEqual(self.connector.asked(), [])
        self.assertEqual(hermes.tried, 0)

    def test_a_process_that_holds_no_conversations_by_name_takes_nothing_from_the_hook(self):
        # A messaging gateway by itself, and a Hermes that does not show whether it is a terminal
        gateway = self.load(Hermes(terminal=None))
        gateway.fire("on_session_reset", session_id=A, platform="telegram")
        later = self.load(LaterHermes())
        later.fire("on_session_reset", session_id=B, platform="cli")
        self.connector.offer(A, click("k1"))
        self.connector.offer(B, click("k2"))
        self.a_while()
        self.assertEqual(self.connector.asked(), [])


class OpenedInAGatewayBeforeTheFirstMessage(Case):
    """A conversation that Hermes's gateway holds, which the person opens in the plain terminal,
    the TUI or the desktop app of a Hermes from 0.23.1 on, and has not yet written anything in."""

    def gateway(self, **more):
        return self.load(Gateway(**more))

    def test_a_saved_conversation_resumed_and_left_idle_gets_its_first_click_before_any_message(self):
        hermes = self.gateway()
        hermes.open(A)
        self.assertTrue(until(lambda: ("hermes", A) in self.connector.asked()), "it is listened for as soon as it is open")
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(hermes.messages, [(TEXT, "user", Gateway.name_of(A))])
        self.assertEqual(set(self.connector.asked()), {("hermes", A)})

    def test_a_conversation_closed_after_a_turn_listens_again_as_soon_as_it_is_resumed(self):
        # What a person does: a turn makes a page, the TUI is closed, and the conversation is opened again and left idle
        hermes = self.gateway()
        hermes.open(A, reason="create")
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: ("hermes", A) in self.connector.asked()))
        hermes.close(A)
        self.a_while()
        del self.connector.log[:]
        self.connector.offer(A, click("k1"))
        self.a_while()
        self.assertEqual(self.connector.asked(), [], "a closed conversation is not asked about, so its click waits for it")
        hermes.open(A)
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(hermes.messages, [(TEXT, "user", Gateway.name_of(A))])
        self.assertEqual([e for e in self.connector.log if e[0] == "session"], [], "no other id is told to the connector")

    def test_the_plain_terminal_of_such_a_hermes_listens_the_same_way(self):
        hermes = self.gateway()
        hermes.open(A, platform="cli")
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(hermes.messages, [(TEXT, "user", Gateway.name_of(A))])

    def test_a_gateway_that_serves_several_profiles_listens_from_a_conversations_first_turn_and_not_before(self):
        # A click by name could reach another conversation there (hermes_cli/profiles.py, profiles_to_serve)
        for name in ("agent", "agent.secret_scope", "hermes_cli", "hermes_cli.profiles"):
            self.addCleanup(sys.modules.pop, name, None)
            sys.modules[name] = types.ModuleType(name)
        sys.modules["agent.secret_scope"].is_multiplex_active = lambda: True
        sys.modules["hermes_cli.profiles"].profiles_to_serve = lambda multiplex: [("default", "/h"), ("work", "/h/profiles/work")] if multiplex else [("default", "/h")]
        hermes = self.gateway()
        hermes.open(A)
        self.connector.offer(A, click("k1"))
        self.a_while()
        self.assertEqual(self.connector.asked(), [])
        self.assertEqual(hermes.tried, 0)
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))

    def test_its_first_turn_goes_on_with_the_same_conversation(self):
        hermes = self.gateway()
        hermes.open(A)
        self.assertTrue(until(lambda: ("hermes", A) in self.connector.asked()))
        hermes.turn(A, running=False)
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(hermes.messages, [(TEXT, "user", Gateway.name_of(A))])
        self.assertEqual([e for e in self.connector.log if e[0] == "session"], [])

    def test_a_conversation_left_for_another_before_its_click_is_not_given_it_and_the_other_gets_its_own(self):
        hermes = self.gateway()
        hermes.open(A)
        self.assertTrue(until(lambda: ("hermes", A) in self.connector.asked()))
        hermes.close(A)
        hermes.open(B)
        self.assertTrue(until(lambda: ("hermes", B) in self.connector.asked()))
        del self.connector.log[:]
        self.connector.offer(A, click("k1", "[It] for A [action k1]"))
        self.connector.offer(B, click("k2", "[It] for B [action k2]"))
        self.assertTrue(until(lambda: self.connector.acks() == [("k2",)]))
        self.a_while()
        self.assertEqual(hermes.messages, [("[It] for B [action k2]", "user", Gateway.name_of(B))])
        self.assertNotIn(("hermes", A), self.connector.asked(), "the one that was left is not asked about, so its click waits for it")
        self.assertEqual(hermes.tried, 1)

    def test_a_switch_while_the_connector_answers_leaves_the_click_with_the_conversation_that_made_its_page(self):
        hermes = self.gateway()
        went = []

        def switches(session):
            # The person goes from A to B while the connector is answering for A, as A is being opened
            if session == A and not went:
                went.append(B)
                hermes.close(A)
                hermes.open(B)

        self.connector.asking = switches
        self.connector.offer(A, click("k1"))
        hermes.open(A)
        self.assertTrue(until(lambda: ("hermes", B) in self.connector.asked()))
        self.a_while()
        self.assertEqual(hermes.tried, 0, "nothing is handed to Hermes for a conversation that was left")
        self.assertEqual(self.connector.acks(), [], "the click is still A's to have")
        # Back in A, its click reaches it, and never B
        hermes.close(B)
        hermes.open(A)
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(hermes.messages, [(TEXT, "user", Gateway.name_of(A))])

    def test_two_conversations_open_at_once_each_get_their_own_clicks(self):
        hermes = self.gateway()
        hermes.open(A)
        hermes.open(B, platform="desktop")
        self.connector.offer(B, click("k2", "[It] for B [action k2]"))
        self.connector.offer(A, click("k1", "[It] for A [action k1]"))
        self.assertTrue(until(lambda: len(self.connector.acks()) == 2))
        self.assertEqual(sorted(hermes.messages), [("[It] for A [action k1]", "user", Gateway.name_of(A)), ("[It] for B [action k2]", "user", Gateway.name_of(B))])

    def test_a_conversation_opened_again_after_hermes_refused_its_click_is_tried_at_once(self):
        addon.REFUSED_SECONDS = 30
        hermes = self.gateway()
        hermes.open(A)
        self.assertTrue(until(lambda: ("hermes", A) in self.connector.asked()))
        # The program let go of the conversation and the hook has not said so yet, so Hermes refuses the click
        hermes.open_now.discard(A)
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: hermes.tried == 1))
        self.assertEqual(self.connector.acks(), [])
        # Opening it again is word that it can take a message now
        hermes.open(A)
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(hermes.messages, [(TEXT, "user", Gateway.name_of(A))])

    def test_a_refusal_that_comes_after_the_conversation_was_opened_again_is_not_held_against_it(self):
        addon.REFUSED_SECONDS = 30
        hermes = self.gateway()
        asked = threading.Event()
        answer = threading.Event()
        takes = hermes.inject_message

        def slow_to_refuse(content, role="user", *, session_key=None):
            # Hermes is handed the click as the program lets go of the conversation, and is slow to refuse it
            if not asked.is_set():
                hermes.tried += 1
                asked.set()
                answer.wait(5)
                return False
            return takes(content, role, session_key=session_key)

        hermes.inject_message = slow_to_refuse
        hermes.open(A)
        self.connector.offer(A, click("k1"))
        self.assertTrue(asked.wait(5))
        hermes.close(A)
        hermes.open(A)
        answer.set()
        # The refusal was of the conversation as it was before, so the click is handed over at the next asking
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(hermes.messages, [(TEXT, "user", Gateway.name_of(A))])

    def test_nothing_is_asked_for_an_opened_conversation_until_the_person_has_allowed_messages(self):
        hermes = self.gateway(allowed=False)
        hermes.open(A)
        self.connector.offer(A, click("k1"))
        self.a_while()
        self.assertEqual(self.connector.asked(), [], "asking would set the click aside where nothing else could have it")
        hermes.allowed = True
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))

    def test_a_conversation_opened_with_no_name_bound_is_not_taken(self):
        # A message goes by a conversation's name. Without one it could only go to whichever conversation a terminal shows
        gateway = self.load(Hermes(terminal=None))
        gateway.fire("on_session_open", session_id=A, platform="tui", reason="resume")
        terminal = self.terminal(showing=B)
        terminal.fire("on_session_open", session_id=B, platform="cli", reason="resume")
        self.connector.offer(A, click("k1"))
        self.connector.offer(B, click("k2"))
        self.a_while()
        self.assertEqual(self.connector.asked(), [])
        self.assertEqual(gateway.tried + terminal.tried, 0)

    def test_an_agent_a_conversation_started_is_not_taken_for_a_conversation_opened(self):
        hermes = self.gateway()
        hermes.fire("subagent_start", child_session_id=B, parent_session_id=A)
        hermes.open(B)
        self.connector.offer(B, click("k1"))
        self.a_while()
        self.assertEqual(self.connector.asked(), [])


class CompressedAndOpenedAgainInAGateway(Case):
    """A conversation that Hermes compressed, in a Hermes from 0.23.1 on whose gateway holds it.

    Hermes opens it by the id it was first kept under, and its turns, its commands and the pages
    they make carry the id it goes on under. Hermes's record says which became which.
    """

    def gateway(self, **more):
        return self.load(Gateway(**more))

    def test_opened_again_it_is_listened_for_under_the_id_its_pages_were_made_under(self):
        # What a person does: a long turn makes Hermes compress the conversation, a later page is made, the TUI is closed, and the conversation is opened again and left idle
        hermes = self.gateway()
        hermes.open(A, reason="create")
        hermes.turn(A, running=False, compresses=B)
        self.assertTrue(until(lambda: ("hermes", B) in self.connector.asked()))
        self.assertIn(("session", "hermes", B, A), self.connector.log, "the connector is told that the pages made before follow the conversation")
        hermes.close(A)
        self.a_while()
        del self.connector.log[:]
        self.connector.offer(B, click("k1"))
        hermes.open(A)
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]), "a click on a page made since the compression starts a turn with nothing typed")
        self.assertEqual(hermes.messages, [(TEXT, "user", Gateway.name_of(A))])
        self.a_while()
        self.assertEqual(set(self.connector.asked()), {("hermes", B)}, "it is never asked about under the id it was opened by")
        self.assertEqual([e for e in self.connector.log if e[0] == "session"], [], "and the connector, which was told once, is not told again")

    def test_a_second_program_opening_it_leaves_it_listened_for_under_the_same_id(self):
        hermes = self.gateway()
        hermes.open(A, reason="create")
        hermes.turn(A, running=False, compresses=B)
        self.assertTrue(until(lambda: ("hermes", B) in self.connector.asked()))
        del self.connector.log[:]
        hermes.open(A, platform="desktop")
        self.connector.offer(B, click("k1"))
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.a_while()
        self.assertEqual(set(self.connector.asked()), {("hermes", B)})

    def test_closed_after_it_was_opened_again_it_is_not_asked_about(self):
        hermes = self.gateway()
        hermes.open(A, reason="create")
        hermes.turn(A, running=False, compresses=B)
        hermes.close(A)
        hermes.open(A)
        self.assertTrue(until(lambda: ("hermes", B) in self.connector.asked()))
        hermes.close(A)  # Hermes finalizes the id the conversation goes on under
        self.a_while()
        del self.connector.log[:]
        self.connector.offer(A, click("k1"))
        self.connector.offer(B, click("k2"))
        self.a_while()
        self.assertEqual(self.connector.asked(), [], "a closed conversation is not asked about under either id, so its clicks wait for it")
        self.assertEqual(hermes.tried, 0)

    def test_one_first_heard_of_when_it_is_opened_is_listened_for_under_the_id_hermes_record_gives(self):
        compressed[A] = B  # compressed while an earlier gateway held it, which this one never heard
        hermes = self.gateway()
        hermes.open(A)
        self.assertTrue(until(lambda: ("hermes", B) in self.connector.asked()))
        log = self.connector.log
        self.assertLess(log.index(("session", "hermes", B, A)), log.index(("clicks", "hermes", B)), "the connector is told first that the pages made before the compression follow the conversation")
        self.connector.offer(B, click("k1"))
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(hermes.messages, [(TEXT, "user", Gateway.name_of(A))])
        # Its first turn, and another program opening it, go on with the same conversation
        hermes.turn(A, running=False)
        hermes.open(A, platform="desktop")
        self.a_while()
        self.assertNotIn(("clicks", "hermes", A), self.connector.log)
        self.assertEqual([e for e in self.connector.log if e[0] == "session"], [("session", "hermes", B, A)], "told once")

    def test_one_first_heard_of_in_a_turn_has_the_id_it_was_opened_by_told_when_it_is_opened_again(self):
        compressed[A] = B
        hermes = self.gateway()
        hermes.turn(A, running=False)  # the turn's hooks carry only the later id
        self.assertTrue(until(lambda: ("hermes", B) in self.connector.asked()))
        self.assertEqual([e for e in self.connector.log if e[0] == "session"], [])
        hermes.close(A)
        hermes.open(A)
        self.assertTrue(until(lambda: ("session", "hermes", B, A) in self.connector.log), "the pages made under the id it was opened by follow it from now on")
        self.a_while()
        self.assertEqual(set(self.connector.asked()), {("hermes", B)})

    def test_one_compressed_since_it_was_last_heard_from_is_still_put_away_when_it_is_closed(self):
        hermes = self.gateway()
        hermes.open(A)
        self.assertTrue(until(lambda: ("hermes", A) in self.connector.asked()))
        hermes.compress(A, B)  # no hook says so
        hermes.close(A)  # and Hermes finalizes the later id
        self.a_while()
        del self.connector.log[:]
        self.connector.offer(A, click("k1"))
        self.a_while()
        self.assertEqual(self.connector.asked(), [], "it is the same conversation that Hermes put away")
        self.assertEqual(hermes.tried, 0)

    def test_another_conversation_being_closed_does_not_put_this_one_away(self):
        hermes = self.gateway()
        hermes.open(A)
        self.assertTrue(until(lambda: ("hermes", A) in self.connector.asked()))
        hermes.fire("on_session_finalize", session_id=B, platform="local", reason="tui_shutdown")
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))


class CompressedAndOpenedAgainInAGatewayOfHermes1(CompressedAndOpenedAgainInAGateway):
    """The same, where Hermes keeps its record as 1.0.0 does: read through its storage interface,
    with nothing of compression left in the class an earlier Hermes read it by."""

    RECORD = "1.0.0"


class StartedAfreshInAGateway(Case):
    """A conversation that the person starts afresh in place, with /new in a program that keeps it
    open, in a Hermes from 0.23.1 on whose gateway holds it.

    Its lasting name and the id it is opened by stay, and its turns carry the id of a fresh
    transcript. That is not a compression: the pages made before belong to the transcript that
    ended, and a click on one must never start a turn in the fresh one. Hermes's receipt for the
    conversation names the transcript it is in now. Its storage interface lets a plugin read that,
    and SessionDB in 0.23.1 does not, though it says that the transcript a reset ended has ended.
    """

    FRESH = "20261002_120000_cd56ef"

    def gateway(self, **more):
        return self.load(Gateway(**more))

    def reads_the_receipt(self):
        return self.RECORD == "1.0.0"

    def started_afresh_after_a_page(self, hermes):
        """A turn makes a page under A, the person starts afresh, and a turn in the fresh transcript makes another."""
        hermes.open(A, reason="create")
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: ("hermes", A) in self.connector.asked()))
        hermes.reset(A, B)
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: ("hermes", B) in self.connector.asked()))

    def test_another_program_opening_it_leaves_it_listened_for_in_its_fresh_transcript(self):
        hermes = self.gateway()
        self.started_afresh_after_a_page(hermes)
        del self.connector.log[:]
        hermes.open(A, platform="desktop")
        self.connector.offer(A, click("k1", "[It] for the page made before [action k1]"))
        self.connector.offer(B, click("k2", "[It] for the page made since [action k2]"))
        self.assertTrue(until(lambda: self.connector.acks() == [("k2",)]), "a click on a page made since the reset starts a turn")
        self.a_while()
        self.assertEqual(hermes.messages, [("[It] for the page made since [action k2]", "user", Gateway.name_of(A))], "and a click on a page made before it never reaches the fresh transcript")
        self.assertNotIn(("hermes", A), self.connector.asked())
        self.assertEqual([e for e in self.connector.log if e[0] == "session"], [], "the connector is never told that the pages made before follow the fresh transcript")

    def test_closed_after_another_program_opened_it_it_is_not_asked_about(self):
        hermes = self.gateway()
        self.started_afresh_after_a_page(hermes)
        hermes.open(A, platform="desktop")
        self.a_while()
        hermes.open_now.discard(A)
        hermes.close(A)  # Hermes finalizes the fresh transcript
        self.a_while()
        del self.connector.log[:]
        tried = hermes.tried
        self.connector.offer(A, click("k1"))
        self.connector.offer(B, click("k2"))
        self.a_while()
        self.assertEqual(self.connector.asked(), [], "a closed conversation is not asked about under either id, so its clicks wait for it")
        self.assertEqual(hermes.tried, tried)

    def test_opened_again_after_it_was_closed_it_listens_in_its_fresh_transcript(self):
        # A turn ran in the fresh transcript, and no reset ended it since, so Hermes's record says it is still there
        hermes = self.gateway()
        self.started_afresh_after_a_page(hermes)
        hermes.close(A)
        self.a_while()
        del self.connector.log[:]
        self.connector.offer(A, click("k1", "[It] for the page made before [action k1]"))
        self.connector.offer(B, click("k2", "[It] for the page made since [action k2]"))
        hermes.open(A)
        self.assertTrue(until(lambda: self.connector.acks() == [("k2",)]))
        self.a_while()
        self.assertEqual(hermes.messages, [("[It] for the page made since [action k2]", "user", Gateway.name_of(A))])
        self.assertNotIn(("hermes", A), self.connector.asked())

    def test_opened_again_after_a_reset_with_no_turn_since_it_listens_where_hermes_says_so(self):
        hermes = self.gateway()
        self.started_afresh_after_a_page(hermes)
        hermes.close(A)
        hermes.reset(A, self.FRESH)  # in another program, which this gateway did not hear a turn of
        self.a_while()
        del self.connector.log[:]
        self.connector.offer(B, click("k2", "[It] for the page made before the second reset [action k2]"))
        self.connector.offer(self.FRESH, click("k3", "[It] for the page made since [action k3]"))
        hermes.open(A)
        if self.reads_the_receipt():
            self.assertTrue(until(lambda: self.connector.acks() == [("k3",)]), "Hermes's receipt says which transcript it is in, so it listens at once")
        else:
            self.a_while()
            self.assertEqual(self.connector.acks(), [], "nothing this Hermes lets a plugin read says which transcript it is in, so it waits for a turn")
            hermes.turn(A, running=False)
            self.assertTrue(until(lambda: self.connector.acks() == [("k3",)]))
        self.a_while()
        self.assertEqual(hermes.messages, [("[It] for the page made since [action k3]", "user", Gateway.name_of(A))])

    def test_started_afresh_twice_a_click_on_a_page_from_between_never_reaches_the_newest_transcript(self):
        hermes = self.gateway()
        self.started_afresh_after_a_page(hermes)
        hermes.reset(A, self.FRESH)  # and nothing written since
        hermes.open(A, platform="desktop")
        del self.connector.log[:]
        self.connector.offer(B, click("k2", "[It] for the page made before the second reset [action k2]"))
        self.a_while()
        self.assertEqual(hermes.messages, [], "the page belongs to the transcript the second reset ended")
        self.connector.offer(self.FRESH, click("k3", "[It] for the page made since [action k3]"))
        if not self.reads_the_receipt():
            self.assertNotIn(("hermes", B), self.connector.asked())
            hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.acks() == [("k3",)]))
        self.assertEqual(hermes.messages, [("[It] for the page made since [action k3]", "user", Gateway.name_of(A))])

    def test_a_click_on_a_page_from_before_a_reset_is_not_handed_into_the_fresh_transcript(self):
        hermes = self.gateway()
        hermes.open(A, reason="create")
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: ("hermes", A) in self.connector.asked()))
        hermes.reset(A, B)  # which no hook says
        self.connector.offer(A, click("k1", "[It] for the page made before [action k1]"))
        self.a_while()
        self.assertEqual(hermes.messages, [], "Hermes's record is read before a click is handed over")
        del self.connector.log[:]
        self.a_while()
        self.assertEqual(self.connector.asked(), [], "and it is not asked about until a turn names its fresh transcript")
        self.connector.offer(B, click("k2", "[It] for the page made since [action k2]"))
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.acks() == [("k2",)]))
        self.assertEqual(hermes.messages, [("[It] for the page made since [action k2]", "user", Gateway.name_of(A))])

    def test_closed_right_after_it_was_started_afresh_it_is_not_asked_about(self):
        hermes = self.gateway()
        hermes.open(A, reason="create")
        hermes.turn(A, running=False, compresses=self.FRESH)  # so that the transcript it is in is not the one it was opened by
        self.assertTrue(until(lambda: ("hermes", self.FRESH) in self.connector.asked()))
        hermes.reset(A, B)
        hermes.close(A)  # Hermes finalizes the fresh transcript, which no hook named before
        self.a_while()
        del self.connector.log[:]
        self.connector.offer(self.FRESH, click("k1"))
        self.connector.offer(B, click("k2"))
        self.a_while()
        self.assertEqual(self.connector.asked(), [], "a closed conversation is not asked about under any of its transcripts")

    def test_started_afresh_with_no_turn_since_it_takes_no_click_from_before_into_the_fresh_transcript(self):
        hermes = self.gateway()
        hermes.open(A, reason="create")
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: ("hermes", A) in self.connector.asked()))
        hermes.close(A)
        hermes.open(A)
        hermes.reset(A, B)  # and nothing written since
        hermes.close(A)
        self.a_while()
        del self.connector.log[:]
        self.connector.offer(A, click("k1", "[It] for the page made before [action k1]"))
        hermes.open(A)
        self.a_while()
        self.assertEqual(hermes.messages, [], "the page made before belongs to the transcript the reset ended")
        self.assertNotIn(("hermes", A), self.connector.asked())
        self.connector.offer(B, click("k2", "[It] for the page made since [action k2]"))
        if not self.reads_the_receipt():
            hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.acks() == [("k2",)]))
        self.assertEqual(hermes.messages, [("[It] for the page made since [action k2]", "user", Gateway.name_of(A))])

    def test_one_first_heard_of_when_it_is_opened_is_never_listened_for_under_the_transcript_that_ended(self):
        hermes = self.gateway()
        hermes.reset(A, B)  # while an earlier gateway held it, which this one never heard
        self.connector.offer(A, click("k1", "[It] for the page made before [action k1]"))
        self.connector.offer(B, click("k2", "[It] for the page made since [action k2]"))
        hermes.open(A)
        if self.reads_the_receipt():
            self.assertTrue(until(lambda: self.connector.acks() == [("k2",)]))
        else:
            self.a_while()
            self.assertEqual(self.connector.asked(), [], "this Hermes does not say which transcript it is in, so it waits for a turn")
            hermes.turn(A, running=False)
            self.assertTrue(until(lambda: self.connector.acks() == [("k2",)]))
        self.a_while()
        self.assertEqual(hermes.messages, [("[It] for the page made since [action k2]", "user", Gateway.name_of(A))])
        self.assertNotIn(("hermes", A), self.connector.asked())
        self.assertEqual([e for e in self.connector.log if e[0] == "session"], [])

    def test_compressed_after_it_was_started_afresh_it_is_still_listened_for_where_its_turns_went_on(self):
        hermes = self.gateway()
        self.started_afresh_after_a_page(hermes)
        hermes.turn(A, running=False, compresses=self.FRESH)
        self.assertTrue(until(lambda: ("session", "hermes", self.FRESH, B) in self.connector.log), "a compression is followed as ever")
        del self.connector.log[:]
        hermes.open(A, platform="desktop")
        self.connector.offer(A, click("k1", "[It] for the page made before [action k1]"))
        self.connector.offer(self.FRESH, click("k3", "[It] for the page made since [action k3]"))
        self.assertTrue(until(lambda: self.connector.acks() == [("k3",)]))
        self.a_while()
        self.assertEqual(hermes.messages, [("[It] for the page made since [action k3]", "user", Gateway.name_of(A))])
        self.assertEqual(set(self.connector.asked()), {("hermes", self.FRESH)})
        self.assertEqual([e for e in self.connector.log if e[0] == "session"], [])


class StartedAfreshInAGatewayOfHermes1(StartedAfreshInAGateway):
    """The same, where Hermes keeps its record as 1.0.0 does, and its storage interface gives the
    transcript the conversation's receipt names."""

    RECORD = "1.0.0"


class EveryHistoryInAGateway(Case):
    """Every order of what can happen to one conversation that a gateway holds, up to a length.

    A history is any sequence of five events: Hermes compresses the conversation, the person starts
    it afresh in place (/new), a turn runs, another program opens it, and a program lets it go so
    that Hermes finalises it. Compression and a reset fire no hook the add-on goes by. A page is
    taken to have been made under every transcript the conversation has been in.

    After every event the add-on's asking is run once, by hand and in this thread, against a
    connector kept in memory that follows the ids it is told as the real one does, and a Hermes
    that takes every message, so that every click the add-on would hand over is handed over. Each
    history is run with a click waiting on every page after every event, and each history and
    every shorter one with a click waiting only after its last event. Two things must hold after
    every event:

      1. A click on a page made under a transcript is handed over only while the conversation goes
         on in that transcript or in one that Hermes compressed it into, and never into a transcript
         that a reset started after it.
      2. Once Hermes has finalised the conversation, nothing is asked for it under any of its
         transcripts until it is opened again or has a turn.

    Asking for a conversation's clicks has the connector set them aside for it, so after a turn
    or an opening nothing is asked for under a transcript that a reset ended either: a click on a
    page made there is left for It to deal with.

    And, so that never listening does not pass: after a turn it listens in the transcript it is in;
    after it is opened it does so too, where Hermes lets a plugin read the receipt (1.0.0) or the
    conversation was never started afresh, or a turn has run since it last was (0.23.1). Where
    0.23.1 cannot tell, it waits for the next turn.
    """

    EVENTS = ("compress", "reset", "turn", "open", "close")
    LENGTH = 6

    def setUp(self):
        super().setUp()
        # Nothing asks the connector on a thread of its own: each asking below is run by hand
        patcher = unittest.mock.patch.object(addon._Bridge, "_begin", lambda bridge: None)
        patcher.start()
        self.addCleanup(patcher.stop)

    class _Hermes(Gateway):
        """A gateway that takes every message by the conversation's name, and notes the transcript it went into."""

        def inject_message(self, content, role="user", *, session_key=None):
            self.tried += 1
            self.messages.append((content, session_key, Gateway.now(A)))
            return True

    class _Connector:
        """The connector's side, kept in memory: the ids it was told lead each earlier one to the next (packages/cli/src/connector.ts, /session), and the clicks of every page are offered to whoever asks under the id they lead to."""

        def __init__(self, pages):
            self.pages = pages  # transcript -> click id, for this event
            self.aliases = {}
            self.asked = []

        def follow(self, session):
            for _ in range(10):
                if session not in self.aliases:
                    break
                session = self.aliases[session]
            return session

        def ask(self, path, body=None):
            if path == "/addon":
                return {"ok": True}
            if path == "/ack":
                return {"ok": True}
            if path == "/session":
                session, was = body["session"], body.get("was")
                self.aliases.pop(session, None)
                if isinstance(was, str) and was and was != session:
                    for earlier, later in list(self.aliases.items()):
                        if later == was:
                            self.aliases[earlier] = session
                    self.aliases[was] = session
                return {"ok": True}
            if path.startswith("/clicks?"):
                session = parse_qs(urlsplit(path).query)["session"][0]
                self.asked.append(session)
                return {"clicks": [{"id": id, "text": "[It] a page made under %s [action %s]" % (made, id)} for made, id in self.pages.items() if self.follow(made) == session]}
            return None

    def run_one(self, history, waiting):
        """Runs one history, and returns what went wrong after which event, or None.

        With `waiting`, a click waits on every page after every event, so that the add-on reads
        Hermes's record before each one it would hand over. Without it, nothing waits until after
        the last event, so that what the add-on asks for in between rests on the hooks alone.
        """
        kept_by_hermes.clear()
        kept_by_hermes.add(A)
        compressed.clear()
        reset_to.clear()
        ended_by_reset.clear()
        hermes = self._Hermes()
        addon.register(hermes)
        bridge = hermes.unloads[0].__self__
        connector = self._Connector({})
        bridge._ask = connector.ask
        segment = {A: 0}  # the transcripts the conversation has been in, and how many resets came before each
        made = [0]
        finalised = False  # Hermes finalised it, and it has been neither opened nor had a turn since
        resets = 0
        turned_since_reset = False

        def fresh():
            made[0] += 1
            session = "20261002_1%05d_%06x" % (made[0], made[0])
            kept_by_hermes.add(session)
            return session

        try:
            for step, event in enumerate(history):
                where = Gateway.now(A)
                if event == "compress":
                    later = fresh()
                    hermes.compress(where, later)
                    segment[later] = segment[where]
                elif event == "reset":
                    later = fresh()
                    hermes.reset(A, later)
                    segment[later] = segment[where] + 1
                    resets += 1
                    turned_since_reset = False
                elif event == "turn":
                    hermes.turn(A, running=False)
                    finalised = False
                    turned_since_reset = True
                elif event == "open":
                    hermes.open(A)
                    finalised = False
                elif event == "close":
                    hermes.close(A)
                    finalised = True
                now = Gateway.now(A)
                offered = waiting or step == len(history) - 1
                connector.pages = {session: "%s-%d" % (session, step) for session in segment} if offered else {}
                connector.asked = []
                del hermes.messages[:]
                for _ in range(3):  # enough for a conversation to follow a compression and then ask under its new id
                    for talk in list(bridge._talks.values()):
                        bridge._check(talk)
                said = "after %s" % " ".join(history[: step + 1])
                for content, key, into in hermes.messages:
                    page = re.search(r"made under (\S+)", content).group(1)
                    if key != Gateway.name_of(A) or segment.get(page) != segment[into]:
                        return "%s: a click on a page made under %s went into %s" % (said, page, into)
                if finalised and connector.asked:
                    return "%s: it is still asked for under %s after Hermes finalised it" % (said, ", ".join(sorted(set(connector.asked))))
                stale = sorted(session for session in set(connector.asked) if segment.get(session) != segment[now])
                if event in ("turn", "open") and stale:
                    return "%s: it is still asked for under %s, which a reset ended" % (said, ", ".join(stale))
                listens = event == "turn" or (event == "open" and (self.RECORD == "1.0.0" or resets == 0 or turned_since_reset))
                if not listens:
                    continue
                if offered and not any(into == now and re.search(r"made under %s " % now, content) for content, key, into in hermes.messages):
                    return "%s: a click on a page made under %s, where it is now, was not handed over" % (said, now)
                if not offered and now not in connector.asked:
                    return "%s: it is not asked for under %s, where it is now" % (said, now)
            return None
        finally:
            bridge.stop()

    def check(self, histories, waiting):
        wrong = []
        count = 0
        for history in histories:
            count += 1
            what = self.run_one(history, waiting)
            if what:
                wrong.append(what)
        self.assertEqual(wrong[:10], [], "%d of %d histories went wrong" % (len(wrong), count))
        return count

    def test_every_history_keeps_both_promises_with_a_click_waiting_throughout(self):
        count = self.check(itertools.product(self.EVENTS, repeat=self.LENGTH), waiting=True)
        self.assertEqual(count, len(self.EVENTS) ** self.LENGTH)

    def test_every_history_keeps_both_promises_with_a_click_waiting_only_at_its_end(self):
        count = self.check((history for length in range(1, self.LENGTH + 1) for history in itertools.product(self.EVENTS, repeat=length)), waiting=False)
        self.assertEqual(count, sum(len(self.EVENTS) ** length for length in range(1, self.LENGTH + 1)))


class EveryHistoryInAGatewayOfHermes1(EveryHistoryInAGateway):
    """The same, where Hermes keeps its record as 1.0.0 does, and its storage interface gives the
    transcript the conversation's receipt names."""

    RECORD = "1.0.0"


class WhereHermesRecordCannotBeRead(Case):
    """A Hermes from 0.23.1 on whose record does not say, in any way the add-on knows, which id a
    conversation goes on under. An opened conversation is named by the id it was first kept under,
    which may not be the one its pages were made under, and the add-on does not guess."""

    RECORD = None

    def gateway(self, **more):
        return self.load(Gateway(**more))

    def test_a_conversation_not_heard_from_before_listens_from_its_first_turn(self):
        hermes = self.gateway()
        hermes.open(A)
        self.connector.offer(A, click("k1"))
        self.a_while()
        self.assertEqual(self.connector.asked(), [], "it is not asked about under an id that may not be the one its pages are under")
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(hermes.messages, [(TEXT, "user", Gateway.name_of(A))])

    def test_one_heard_from_under_the_id_it_is_opened_by_listens_again_as_soon_as_it_is_opened(self):
        hermes = self.gateway()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: ("hermes", A) in self.connector.asked()))
        hermes.close(A)
        self.a_while()
        del self.connector.log[:]
        self.connector.offer(A, click("k1"))
        hermes.open(A)
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(hermes.messages, [(TEXT, "user", Gateway.name_of(A))])

    def test_one_heard_from_under_another_id_keeps_the_id_its_turns_carried(self):
        hermes = self.gateway()
        hermes.turn(A, running=False, compresses=B)
        self.assertTrue(until(lambda: ("hermes", B) in self.connector.asked()))
        del self.connector.log[:]
        hermes.open(A, platform="desktop")
        self.connector.offer(B, click("k1"))
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.a_while()
        self.assertEqual(set(self.connector.asked()), {("hermes", B)}, "what a turn said is kept, and the id it was opened by takes nothing from it")

    def test_one_closed_under_another_id_waits_for_its_next_turn(self):
        hermes = self.gateway()
        hermes.turn(A, running=False, compresses=B)
        self.assertTrue(until(lambda: ("hermes", B) in self.connector.asked()))
        hermes.close(A)
        self.a_while()
        del self.connector.log[:]
        self.connector.offer(B, click("k1"))
        hermes.open(A)
        self.a_while()
        self.assertEqual(self.connector.asked(), [], "nothing says that the conversation Hermes put away is the one opened")
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(hermes.messages, [(TEXT, "user", Gateway.name_of(A))])


class AHermesWithoutTheHook(Case):
    """Hermes keeps a callback for a hook it does not know, never calls it, and writes a warning
    to its log each time it loads the plugin. `on_session_open` is in Hermes from 0.23.1 on."""

    def lists(self, *hooks):
        for name in ("hermes_cli", "hermes_cli.plugins"):
            self.addCleanup(sys.modules.pop, name, None)
        sys.modules["hermes_cli"] = types.ModuleType("hermes_cli")
        listing = types.ModuleType("hermes_cli.plugins")
        listing.VALID_HOOKS = set(hooks)
        sys.modules["hermes_cli.plugins"] = listing

    EARLIER = ("pre_llm_call", "on_session_reset", "on_session_end", "on_session_finalize", "subagent_start")

    def test_the_hook_is_not_registered_where_hermes_does_not_list_it(self):
        self.lists(*self.EARLIER)
        hermes = self.terminal()
        self.assertEqual(set(hermes.hooks), set(self.EARLIER))

    def test_it_is_registered_where_hermes_lists_it(self):
        self.lists("on_session_open", *self.EARLIER)
        self.assertIn("on_session_open", self.terminal().hooks)

    def test_it_is_registered_where_hermes_does_not_show_its_list(self):
        self.assertNotIn("hermes_cli.plugins", sys.modules)
        self.assertIn("on_session_open", self.terminal().hooks)

    def test_such_a_hermes_still_listens_from_a_conversations_turn(self):
        self.lists(*self.EARLIER)
        hermes = self.load(Hermes(terminal=None))
        bound["HERMES_SESSION_KEY"] = Gateway.name_of(A)
        hermes.turn(A, running=False)
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(hermes.messages, [(TEXT, "user", Gateway.name_of(A))])


class AHermesThatRefusesAHook(Case):
    """Hermes rejects a plugin whose `register` raises, and drops what the plugin had registered
    by then. Every released Hermes takes a callback for `on_session_open`; one that some day does
    not leaves the add-on listening from a conversation's first turn, as an earlier Hermes does."""

    NEEDED = ("pre_llm_call", "on_session_reset", "on_session_end", "on_session_finalize", "subagent_start")

    @staticmethod
    def asking():
        """The threads of the add-on that are asking the connector now."""
        return {thread for thread in threading.enumerate() if thread.name == "it-bridge" and thread.is_alive()}

    def test_refused_the_hook_for_an_opened_conversation_it_loads_all_the_same_and_listens_from_the_first_turn(self):
        before = self.asking()
        hermes = Gateway()
        hermes.refuses = {"on_session_open"}
        self.load(hermes)
        self.assertEqual(set(hermes.hooks), set(self.NEEDED))
        self.assertEqual(len(hermes.unloads), 1, "Hermes can still stop it")
        hermes.open(A)  # which this Hermes tells no plugin
        self.connector.offer(A, click("k1"))
        self.a_while()
        self.assertEqual(self.connector.asked(), [])
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.acks() == [("k1",)]))
        self.assertEqual(hermes.messages, [(TEXT, "user", Gateway.name_of(A))])
        self.assertEqual(len(self.asking() - before), 1, "one thread does the asking")

    def test_nothing_is_left_running_where_hermes_refuses_a_hook_it_cannot_do_without(self):
        for needed in self.NEEDED:
            with self.subTest(refused=needed):
                before = self.asking()
                hermes = Gateway()
                hermes.refuses = {needed}
                with self.assertRaises(ValueError):
                    addon.register(hermes)
                # Hermes has rejected the add-on. One that kept a callback all the same, and calls it, starts nothing either
                if "pre_llm_call" in hermes.hooks:
                    hermes.turn(A, running=False)
                self.assertTrue(until(lambda: not self.asking() - before, 2.0), "no thread of a rejected add-on goes on asking")
                self.a_while()
                self.assertFalse(hasattr(self.connector, "runtime"), "and the connector hears nothing of it")

    def test_nothing_is_left_running_where_hermes_refuses_the_clean_up(self):
        before = self.asking()
        hermes = Gateway()

        def refuses(callback):
            raise TypeError("this Hermes takes no clean-up")

        hermes.on_unload = refuses
        with self.assertRaises(TypeError):
            addon.register(hermes)
        self.assertTrue(until(lambda: not self.asking() - before, 2.0))


class OverAPort(Case):
    """Where there is no socket file (Windows), the connector listens on a port of this machine."""

    def setUp(self):
        super().setUp()
        self.connector.close()
        os.remove(os.path.join(self.home, "connector.sock"))
        self.connector = Connector(self.home, port=True)
        self.connector.write_file()

    def test_requests_are_sealed_and_the_token_is_never_sent(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.asked()))
        hermes.compress(A, B)
        hermes.turn(B, running=False)
        self.connector.offer(B, click("k57abc"))
        self.assertTrue(until(lambda: self.connector.acks()))
        self.assertEqual(hermes.messages, [(TEXT, "user", None)])
        self.assertIn(("session", "hermes", B, A), self.connector.log)
        self.assertEqual(self.connector.refused, 0, "the connector believed every request")
        self.assertEqual(self.connector.token_shown, 0)

    def test_a_proxy_named_in_the_environment_is_sent_nothing_of_what_is_asked_of_the_connector(self):
        # Something that takes whatever is sent to it as a proxy would, and notes the first line of each thing asked
        seen = []

        class Proxy(socketserver.StreamRequestHandler):
            def handle(self):
                seen.append(self.rfile.readline().decode("latin-1").strip())
                self.wfile.write(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")

        proxy = socketserver.ThreadingTCPServer(("127.0.0.1", 0), Proxy)
        proxy.daemon_threads = True
        threading.Thread(target=proxy.serve_forever, daemon=True).start()
        self.addCleanup(lambda: (proxy.shutdown(), proxy.server_close()))
        # Named in every variable Python reads one from, with nothing left out of its reach.
        # Python looks them up when something is asked, so named now is named from the start.
        names = ("HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy")
        before = {name: os.environ.get(name) for name in names}
        self.addCleanup(lambda: [os.environ.pop(name, None) if value is None else os.environ.__setitem__(name, value) for name, value in before.items()])
        for name in names:
            os.environ[name] = "" if name.lower() == "no_proxy" else "http://127.0.0.1:%d" % proxy.server_address[1]
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: self.connector.acks() or seen))
        self.assertEqual(seen, [], "the connector is on this machine, and is asked on a connection of the add-on's own")
        self.assertEqual(hermes.messages, [(TEXT, "user", None)])
        self.assertEqual(self.connector.acks(), [("k1",)])

    def test_an_answer_from_something_else_on_the_port_is_not_believed(self):
        self.connector.seals_with = "f" * 48
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: len(self.connector.asked()) >= 3))
        self.a_while()
        self.assertEqual(hermes.tried, 0)
        self.assertEqual(self.connector.acks(), [])
        self.assertEqual(self.connector.token_shown, 0, "and it was never shown the token")

    def test_an_answer_too_long_to_be_the_connectors_counts_as_no_answer(self):
        self.connector.padding = 300_000
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: len(self.connector.asked()) >= 3))
        self.assertEqual(hermes.tried, 0, "even though it was sealed as the connector seals")
        # The next answer, of a usual length, is read as usual
        self.connector.padding = 0
        self.assertTrue(until(lambda: self.connector.acks()))
        self.assertEqual(hermes.messages, [(TEXT, "user", None)])

    def test_an_answer_that_never_ends_is_given_up_on_however_steadily_it_arrives(self):
        dribbler = Dribbler()
        self.addCleanup(dribbler.close)
        kept = addon.DEADLINE_SECONDS
        self.addCleanup(lambda: setattr(addon, "DEADLINE_SECONDS", kept))
        addon.DEADLINE_SECONDS = 0.5
        with open(os.path.join(self.home, "connector.json"), "w", encoding="utf-8") as file:
            json.dump({"port": dribbler.port, "token": TOKEN}, file)
        hermes = self.terminal()
        hermes.turn(A, running=False)
        # A byte arrives every fiftieth of a second, so the wait for silence never ends. The
        # time allowed from start to finish does, and after it the add-on asks again.
        self.assertTrue(until(lambda: len(dribbler.lasted) >= 2))
        self.assertGreater(dribbler.lasted[0], 0.4)
        self.assertLess(dribbler.lasted[0], 1.5)
        self.assertEqual(hermes.tried, 0)


class WhereItWasSetUp(Case):
    """It installed in a folder of its own choosing, and a Hermes started from a shell that does not know where."""

    def test_the_folder_from_setup_is_used_when_the_environment_names_none(self):
        source = (HERE / "it-bridge" / "__init__.py").read_text(encoding="utf-8")
        # `it setup` fills the folder in on this very line, so the line must stay exactly as it is
        self.assertEqual(len(re.findall(r"^IT_HOME_AT_SETUP = None$", source, flags=re.M)), 1)
        filled = re.sub(r"^IT_HOME_AT_SETUP = None$", lambda _: "IT_HOME_AT_SETUP = %r" % self.home, source, flags=re.M)
        copy = pathlib.Path(self.home) / "filled.py"
        copy.write_text(filled, encoding="utf-8")
        spec = importlib.util.spec_from_file_location("it_bridge_filled", copy)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        module.POLL_SECONDS, module.SETTLE_SECONDS = 0.02, 0.05
        del os.environ["IT_HOME"]
        self.assertEqual(module._it_home(), self.home)
        hermes = Hermes(terminal=types.SimpleNamespace(_agent_running=False, session_id=A, _pending_input=queue.Queue()))
        module.register(hermes)
        self.loaded.append(hermes)
        hermes.turn(A, running=False)
        self.connector.offer(A, click("k1"))
        self.assertTrue(until(lambda: self.connector.acks()), "it found the connector in the folder from setup")
        # What the environment says comes first, and with neither it is the usual folder
        os.environ["IT_HOME"] = "/somewhere/else"
        self.assertEqual(module._it_home(), "/somewhere/else")
        del os.environ["IT_HOME"]
        self.assertEqual(addon._it_home(), os.path.join(os.path.expanduser("~"), ".it"))


class WithoutAConnector(Case):
    def quiet(self, hermes):
        hermes.turn(A, running=False)
        self.a_while()
        self.assertEqual(hermes.tried, 0)
        self.assertEqual(self.connector.log, [])
        self.assertTrue(any(t.name == "it-bridge" and t.is_alive() for t in threading.enumerate()), "it is still there for when a connector starts")

    def test_a_missing_file_does_nothing_and_raises_nothing(self):
        os.remove(os.path.join(self.home, "connector.json"))
        self.connector.offer(A, click("k1"))
        self.quiet(self.terminal())

    def test_a_malformed_file_does_nothing_and_raises_nothing(self):
        sock = os.path.join(self.home, "connector.sock")
        for text in (
            "",
            "not json",
            "[]",
            '"a string"',
            "null",
            json.dumps({"socket": sock}),
            json.dumps({"socket": sock, "token": 5}),
            json.dumps({"socket": sock, "token": "short"}),
            json.dumps({"socket": sock, "token": TOKEN.upper()}),
            json.dumps({"token": TOKEN}),
            json.dumps({"socket": "", "token": TOKEN}),
            json.dumps({"port": 70000, "token": TOKEN}),
            json.dumps({"port": True, "token": TOKEN}),
            json.dumps({"port": "8080", "token": TOKEN}),
        ):
            with self.subTest(file=text):
                self.connector.write_file(text)
                self.connector.offer(A, click("k1"))
                self.quiet(self.terminal())

    def test_a_connector_that_is_not_there_does_nothing_and_raises_nothing(self):
        self.connector.close()
        os.remove(os.path.join(self.home, "connector.sock"))
        self.quiet(self.terminal())
        self.connector = Connector(self.home)  # so that tearDown has one to close


if __name__ == "__main__":
    unittest.main()
