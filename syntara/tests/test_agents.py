import json
import unittest

from syntara import Syntara
from syntara.tests.mock_gateway import start_gateway


def echo(args):
    return {"echoed": args.get("text", "")}


class AgentsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd, cls.base = start_gateway()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def setUp(self):
        self.client = Syntara(self.base + "/v1")

    def test_plain_task_is_a_chat(self):
        result = self.client.agents.run("hello")
        self.assertEqual(result["content"], "answer:hello")
        self.assertEqual(result["tool_calls"], [])

    def test_tool_loop_executes_local_handler(self):
        result = self.client.agents.run("call echo", tools={"echo": echo})
        self.assertGreaterEqual(result["steps"], 2)
        self.assertEqual(result["content"], "echo:call echo")
        self.assertEqual(result["tool_calls"], [])

    def test_tool_call_without_handler_is_interrupted_honestly(self):
        result = self.client.agents.run("call echo", tools={})
        self.assertEqual(result["content"], None)
        self.assertTrue(result.get("interrupted"))
        self.assertTrue(result["tool_calls"])

    def test_max_steps_limits_the_loop(self):
        result = self.client.agents.run("call echo", tools={"echo": echo}, max_steps=0)
        self.assertTrue(result.get("interrupted"))
        self.assertEqual(result["steps"], 1)
        self.assertTrue(result["tool_calls"])


class _StubClient:
    """Just the surface _Agents uses: default_model() and _request()."""

    def __init__(self, bodies):
        self.bodies = list(bodies)
        self.payloads = []

    def default_model(self):
        return "stub-model"

    def _request(self, path, method, payload):
        self.payloads.append(payload)
        if not self.bodies:
            raise AssertionError("stub ran out of responses")
        return self.bodies.pop(0)


def _tool_call(name="echo", args=None, call_id="call_1"):
    return {"id": call_id, "type": "function",
            "function": {"name": name, "arguments": json.dumps(args or {})}}


def _tool_body(*calls):
    return {"choices": [{"message": {"role": "assistant", "content": None,
                                    "tool_calls": list(calls)}}],
            "usage": {"prompt_tokens": 1, "completion_tokens": 1,
                      "total_tokens": 2}}


def _text_body(text):
    return {"choices": [{"message": {"role": "assistant", "content": text}}]}


class AgentsBoundsTest(unittest.TestCase):
    """The loop bounds one turn's damage, not just the number of turns.

    A degenerate local model can emit many parallel calls, or the same call
    forever; both used to be executed until the context overflowed.
    """

    def test_one_turn_with_too_many_parallel_calls_is_refused(self):
        from syntara.client import _Agents
        stub = _StubClient([_tool_body(
            *[_tool_call(call_id=f"c{i}") for i in range(9)])])
        executed = []
        result = _Agents(stub).run(
            "task", tools={"echo": lambda args: executed.append(args)})
        self.assertEqual(result["interrupted"], "too_many_tool_calls")
        self.assertEqual(executed, [])

    def test_repeating_the_same_call_stops_the_loop(self):
        from syntara.client import _Agents
        body = _tool_body(_tool_call())
        stub = _StubClient([body, body, body, body])
        executed = []
        result = _Agents(stub).run(
            "task", tools={"echo": lambda args: executed.append(args)},
            max_steps=10)
        self.assertEqual(result["interrupted"], "tool_call_loop")
        self.assertEqual(len(executed), _Agents.REPEAT_LIMIT)

    def test_oversized_tool_result_is_truncated_for_the_context(self):
        from syntara.client import _Agents
        stub = _StubClient([_tool_body(_tool_call()), _text_body("done")])
        result = _Agents(stub).run(
            "task", tools={"echo": lambda args: {"blob": "x" * 20000}})
        self.assertEqual(result["content"], "done")
        tool_messages = [m for m in stub.payloads[1]["messages"]
                         if m["role"] == "tool"]
        self.assertEqual(len(tool_messages), 1)
        self.assertLessEqual(len(tool_messages[0]["content"]),
                             _Agents.MAX_TOOL_RESULT_CHARS + 80)
        self.assertIn("truncated", tool_messages[0]["content"])


if __name__ == "__main__":
    unittest.main()