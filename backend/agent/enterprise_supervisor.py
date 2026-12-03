"""Pure asyncio blackboard coordination for enterprise PAVE agents."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Awaitable, Callable, Mapping, Sequence


class MessageType(str, Enum):
    PROPOSE_TIE_DELTA = "PROPOSE_TIE_DELTA"
    ACK_SAFE = "ACK_SAFE"
    CONFLICT_BARRIER_BREACH = "CONFLICT_BARRIER_BREACH"


@dataclass(frozen=True)
class BlackboardMessage:
    msg_type: MessageType
    factory_id: str
    payload: Mapping[str, Any]


@dataclass
class EnterpriseBlackboard:
    tie_deltas: dict[str, Any] = field(default_factory=dict)
    messages: list[BlackboardMessage] = field(default_factory=list)

    def post(self, message: BlackboardMessage) -> None:
        self.messages.append(message)
        if message.msg_type is MessageType.PROPOSE_TIE_DELTA:
            self.tie_deltas.update(message.payload)
        elif message.msg_type is MessageType.CONFLICT_BARRIER_BREACH:
            self.tie_deltas.update(message.payload)


@dataclass(frozen=True)
class SupervisorResult:
    messages: tuple[BlackboardMessage, ...]
    tie_deltas: Mapping[str, Any]
    resolve_count: int


Agent = Callable[[EnterpriseBlackboard], Awaitable[Sequence[BlackboardMessage]]]


async def _run_wave(agents: Sequence[Agent], board: EnterpriseBlackboard) -> list[BlackboardMessage]:
    batches = await asyncio.gather(*(agent(board) for agent in agents))
    messages = [message for batch in batches for message in batch]
    for message in messages:
        board.post(message)
    return messages


async def run_pave_supervisor(
    upstream_agents: Sequence[Agent], downstream_agents: Sequence[Agent]
) -> SupervisorResult:
    """Run upstream proposals then downstream checks, re-solving once on conflict."""
    board = EnterpriseBlackboard()
    await _run_wave(upstream_agents, board)
    downstream_messages = await _run_wave(downstream_agents, board)
    resolve_count = 0

    if any(message.msg_type is MessageType.CONFLICT_BARRIER_BREACH for message in downstream_messages):
        resolve_count = 1
        await _run_wave(downstream_agents, board)

    return SupervisorResult(tuple(board.messages), dict(board.tie_deltas), resolve_count)
