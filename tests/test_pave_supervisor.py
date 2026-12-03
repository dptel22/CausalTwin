import asyncio
import importlib.util
import sys
import unittest
from pathlib import Path


_MODULE_PATH = Path(__file__).parents[1] / "backend" / "agent" / "enterprise_supervisor.py"
_SPEC = importlib.util.spec_from_file_location("enterprise_supervisor", _MODULE_PATH)
_supervisor = importlib.util.module_from_spec(_SPEC)
sys.modules[_SPEC.name] = _supervisor
_SPEC.loader.exec_module(_supervisor)
BlackboardMessage = _supervisor.BlackboardMessage
MessageType = _supervisor.MessageType
run_pave_supervisor = _supervisor.run_pave_supervisor


class PaveSupervisorTests(unittest.TestCase):
    def test_runs_two_waves_and_records_messages_in_wave_order(self):
        async def scenario():
            async def upstream(board):
                return [BlackboardMessage(MessageType.PROPOSE_TIE_DELTA, "up", {"steam": 2})]

            async def downstream(board):
                self.assertEqual(board.tie_deltas["steam"], 2)
                return [BlackboardMessage(MessageType.ACK_SAFE, "down", {"safe": True})]

            result = await run_pave_supervisor([upstream], [downstream])
            self.assertEqual(
                [message.msg_type for message in result.messages],
                [MessageType.PROPOSE_TIE_DELTA, MessageType.ACK_SAFE],
            )
            self.assertEqual(result.tie_deltas, {"steam": 2})
            self.assertEqual(result.resolve_count, 0)

        asyncio.run(scenario())

    def test_conflict_causes_only_one_resolve_and_downstream_retry(self):
        async def scenario():
            calls = 0

            async def upstream(board):
                return [BlackboardMessage(MessageType.PROPOSE_TIE_DELTA, "up", {"steam": 2})]

            async def downstream(board):
                nonlocal calls
                calls += 1
                if board.tie_deltas["steam"] == 2:
                    return [BlackboardMessage(MessageType.CONFLICT_BARRIER_BREACH, "down", {"steam": 1})]
                return [BlackboardMessage(MessageType.ACK_SAFE, "down", {"steam": 1})]

            result = await run_pave_supervisor([upstream], [downstream])
            self.assertEqual(calls, 2)
            self.assertEqual(result.resolve_count, 1)
            self.assertEqual(result.tie_deltas, {"steam": 1})
            self.assertEqual(
                [message.msg_type for message in result.messages],
                [MessageType.PROPOSE_TIE_DELTA, MessageType.CONFLICT_BARRIER_BREACH, MessageType.ACK_SAFE],
            )

        asyncio.run(scenario())

    def test_second_wave_conflict_does_not_trigger_another_resolve(self):
        async def scenario():
            calls = 0

            async def upstream(board):
                return [BlackboardMessage(MessageType.PROPOSE_TIE_DELTA, "up", {"steam": 2})]

            async def downstream(board):
                nonlocal calls
                calls += 1
                return [BlackboardMessage(MessageType.CONFLICT_BARRIER_BREACH, "down", {"steam": 1})]

            result = await run_pave_supervisor([upstream], [downstream])
            self.assertEqual(calls, 2)
            self.assertEqual(result.resolve_count, 1)
            self.assertEqual(result.messages[-1].msg_type, MessageType.CONFLICT_BARRIER_BREACH)

        asyncio.run(scenario())


if __name__ == "__main__":
    unittest.main()
