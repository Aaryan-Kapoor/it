"""The Hermes add-on beside a connector that holds a request open until it has something for one
of the conversations: one request is held for them all, in a thread of its own.

The connector listens on a port here, as it does on Windows, so these tests run on every system.
"""

import threading
import time
import unittest

import test_addon as base
from test_addon import A, B, TEXT, Connector, addon, click, until

# The stand-ins for Hermes's own modules, put in place and taken away as that module does it
setUpModule = base.setUpModule
tearDownModule = base.tearDownModule


class HoldingOneRequestOpen(base.Case):
    def setUp(self):
        super().setUp()
        self.ring_seconds = addon.RING_SECONDS
        self.addCleanup(setattr, addon, "RING_SECONDS", self.ring_seconds)
        self.addCleanup(setattr, addon, "RING_FIRST_SECONDS", addon.RING_FIRST_SECONDS)

    def connects(self):
        connector = Connector(self.home, port=True)
        connector.rings = True
        return connector

    def rings(self):
        return [entry[1] for entry in self.connector.log if entry[0] == "ring"]

    def test_it_asks_once_and_nothing_more_while_the_request_is_held_and_hands_over_a_click_when_it_is_told(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.held == [[A]]))
        asked, reports, rings = len(self.connector.asked()), self.connector.reports, len(self.rings())
        self.a_while()
        self.assertEqual((len(self.connector.asked()), self.connector.reports, len(self.rings())), (asked, reports, rings), "nothing was asked meanwhile")
        self.assertEqual(self.connector.runtime["addon"]["delivery"], True)
        # From here a second is a second: what comes now is not found by an asking of every second
        addon.POLL_SECONDS = 1.0
        time.sleep(0.1)
        began = time.monotonic()
        self.connector.offer(A, click("k57abc"))
        self.assertTrue(until(lambda: self.connector.acks()))
        self.assertLess(time.monotonic() - began, 0.9)
        self.assertEqual(hermes.messages, [(TEXT, "user", None)])
        # And once there is nothing left, one is held again
        self.assertTrue(until(lambda: self.connector.held == [[A]]))
        self.assertEqual(len(hermes.messages), 1)

    def test_one_request_is_held_for_all_its_conversations(self):
        hermes = self.load(base.Tui())
        for session in (A, B):
            hermes.open(session)
        self.assertTrue(until(lambda: [sorted(sessions) for sessions in self.connector.held] == [sorted([A, B])]))
        self.connector.offer(B, click("k57abc"))
        self.assertTrue(until(lambda: self.connector.acks()))
        self.assertEqual(hermes.messages, [(TEXT, "user", B)])
        # One that is put away is listened for no more
        hermes.close(B)
        self.assertTrue(until(lambda: self.connector.held == [[A]]))

    def test_one_that_is_answered_with_nothing_is_asked_for_again(self):
        addon.RING_FIRST_SECONDS = addon.RING_SECONDS = 0.1
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: len(self.rings()) >= 5))
        self.assertEqual(len(self.connector.asked()), 1)

    def test_a_click_that_comes_while_a_turn_runs_waits_until_the_turn_is_over(self):
        hermes = self.terminal(running=True)
        hermes.turn(A)
        self.assertTrue(until(lambda: self.connector.held == [[A]]))
        self.connector.offer(A, click("k57abc"))
        self.assertTrue(until(lambda: len(self.connector.asked()) > 3))
        self.assertEqual((hermes.messages, hermes.interrupted), ([], []))
        hermes._manager._cli_ref._agent_running = False
        self.assertTrue(until(lambda: self.connector.acks()))
        self.assertEqual(hermes.interrupted, [])

    def test_a_conversation_the_person_left_is_not_listened_for(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.held == [[A]]))
        hermes.resume(B)
        self.assertTrue(until(lambda: self.connector.held == [[]]), "the connector is told only that Hermes is open")
        hermes.resume(A)
        self.assertTrue(until(lambda: self.connector.held == [[A]]))

    def test_it_says_of_each_conversation_since_when_it_is_open_here_and_says_so_anew_once_the_person_came_back_to_it(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.held == [[A]]))
        said = [there for session, there in self.connector.there if session == A][-1]
        [talk] = self.connector.runtime["talks"]
        self.assertEqual((talk["session"], talk["there"]["at"], talk["there"]["run"]), (A, said["at"], ""))
        self.assertGreaterEqual(talk["there"]["ms"], said["ms"])
        # They look at another conversation in the same terminal, and come back
        hermes.resume(B)
        self.assertTrue(until(lambda: self.connector.held == [[]]))
        time.sleep(0.01)
        hermes.resume(A)
        self.assertTrue(until(lambda: self.connector.held == [[A]]))
        [again] = self.connector.runtime["talks"]
        self.assertGreater(again["there"]["at"], talk["there"]["at"])

    def test_a_conversation_that_is_opened_again_while_a_request_is_held_for_it_is_said_to_be_there_since_then(self):
        # Held for long from the first, so that it is not asked anew by itself meanwhile
        addon.RING_FIRST_SECONDS = 25.0
        hermes = self.load(base.Tui())
        hermes.open(A)
        self.assertTrue(until(lambda: self.connector.held == [[A]]))
        at = lambda: [talk["there"]["at"] for talk in self.connector.runtime.get("talks", [])]
        [first] = at()
        time.sleep(0.01)
        hermes.open(A)
        self.assertTrue(until(lambda: at() and at()[0] > first))
        self.assertTrue(until(lambda: self.connector.held == [[A]]))

    def test_a_compressed_conversation_is_told_of_and_listened_for_under_its_new_id(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.held == [[A]]))
        hermes.compress(A, B)
        self.assertTrue(until(lambda: self.connector.held == [[B]]))
        self.assertIn(("session", "hermes", B, A), self.connector.log)

    def test_a_connector_that_starts_again_is_found(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.held == [[A]]))
        before = self.connector
        before.close()
        self.connector = self.connects()
        self.connector.offer(A, click("k57abc"))
        self.connector.write_file()
        # What the one before held is over once its program is. Here that is this very program, so it is ended for it
        before.stopped = True
        self.assertTrue(until(lambda: self.connector.acks()))
        self.assertEqual(hermes.messages, [(TEXT, "user", None)])

    def test_a_connector_from_before_it_could_is_asked_every_time(self):
        self.connector.rings = False
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: len(self.connector.asked()) > 3 and self.connector.reports > 3, 20))
        self.assertEqual(self.rings(), [])

    def test_where_no_thread_can_be_had_it_asks_every_second_and_holds_one_open_once_it_can(self):
        start, refused = threading.Thread.start, []

        def full(thread):
            if thread.name == "it-bridge-ring" and len(refused) < 2:
                refused.append(thread)
                raise RuntimeError("can't start new thread")
            start(thread)

        threading.Thread.start = full
        self.addCleanup(setattr, threading.Thread, "start", start)
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: len(refused) >= 2))
        self.connector.offer(A, click("k57abc"))
        self.assertTrue(until(lambda: self.connector.acks()))
        self.assertEqual(hermes.messages, [(TEXT, "user", None)])
        self.assertTrue(until(lambda: self.connector.held == [[A]]))

    def test_it_turns_to_a_connector_that_takes_the_place_of_one_that_still_holds_the_request_and_says_nothing(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.held == [[A]]))
        # From here a second is a second: the one before would go on holding it for twenty-five
        addon.POLL_SECONDS = 1.0
        other = Connector(self.home, token="cd" * 24, port=True)
        self.addCleanup(other.close)
        other.rings = True
        other.offer(A, click("k57abc"))
        other.write_file()
        began = time.monotonic()
        self.assertTrue(until(lambda: other.acks()))
        self.assertLess(time.monotonic() - began, 5)
        self.assertEqual(hermes.messages, [(TEXT, "user", None)])
        self.assertTrue(until(lambda: self.connector.held == []))

    def test_the_first_is_held_for_a_moment_and_the_next_for_long_and_after_three_in_a_row_that_fail_none_is_asked_for_again(self):
        addon.RING_FIRST_SECONDS = 0.1
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: len(self.rings()) == 2 and self.connector.held == [[A]]))
        self.assertEqual(self.connector.runtime["wait"], 25000)
        # From here none is answered: each ends as the connector's program does
        self.connector.stopped = True
        self.assertTrue(until(lambda: len(self.rings()) == 4 and self.connector.held == []))
        asked = len(self.connector.asked())
        self.assertTrue(until(lambda: len(self.connector.asked()) > asked + 5))
        self.assertEqual(len(self.rings()), 4)
        self.connector.offer(A, click("k57abc"))
        self.assertTrue(until(lambda: self.connector.acks()))
        self.assertEqual(hermes.messages, [(TEXT, "user", None)])

    def test_unloaded_it_hangs_up_and_leaves_no_thread(self):
        hermes = self.terminal()
        hermes.turn(A, running=False)
        self.assertTrue(until(lambda: self.connector.held == [[A]]))
        for unload in hermes.unloads:
            unload()
        self.assertTrue(until(lambda: self.connector.held == []))
        self.assertTrue(until(lambda: not [t for t in threading.enumerate() if t.name.startswith("it-bridge")]))


if __name__ == "__main__":
    unittest.main()
