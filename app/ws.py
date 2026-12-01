"""WebSocket 连接池：单连接发送串行化、心跳计时、广播。"""

from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass, field
from typing import Any

from fastapi import WebSocket

log = logging.getLogger("lan-macro-pad.ws")


@dataclass(eq=False)
class Connection:
    websocket: WebSocket
    client: str = "unknown"
    last_seen: float = field(default_factory=time.monotonic)
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    def touch(self) -> None:
        self.last_seen = time.monotonic()


class ConnectionManager:
    def __init__(self) -> None:
        self.connections: set[Connection] = set()

    @property
    def count(self) -> int:
        return len(self.connections)

    async def accept(self, websocket: WebSocket, client: str = "unknown") -> Connection:
        await websocket.accept()
        conn = Connection(websocket=websocket, client=client)
        self.connections.add(conn)
        log.info("WS connected: %s (%d total)", client, self.count)
        return conn

    def disconnect(self, conn: Connection) -> None:
        if conn in self.connections:
            self.connections.discard(conn)
            log.info("WS disconnected: %s (%d total)", conn.client, self.count)

    async def send(self, conn: Connection, payload: dict[str, Any]) -> bool:
        async with conn.send_lock:
            try:
                await conn.websocket.send_json(payload)
                return True
            except Exception as exc:
                log.warning("WS send failed (%s): %s", conn.client, exc)
                self.disconnect(conn)
                return False

    async def broadcast(self, payload: dict[str, Any]) -> None:
        for conn in list(self.connections):
            await self.send(conn, payload)
