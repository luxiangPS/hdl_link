

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from typing import Any, Callable

LOGGER = logging.getLogger(__name__)

_HEADER = re.compile(rb"Topic:(.*?)\r\nLength:\s*(\d+)\r\n\r\n")
_PORT = 8586
_UP_SUFFIX = "/thing/property/up"
_DOWN_SUFFIX = "/thing/property/down"

_EVENT_SUFFIXES = ("/custom/scene/status/up", "/custom/logic/status/up")


def _is_event_topic(topic: str) -> bool:
    return any(topic.endswith(suffix) for suffix in _EVENT_SUFFIXES)


def decrypt_up_frame(raw: bytes, secret: str) -> dict[str, Any] | None:

    try:
        from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    except ImportError:
        LOGGER.warning("缺少 cryptography，无法解析本地加密上报")
        return None
    key = secret.encode("utf-8")
    if len(key) != 16 or len(raw) % 16 != 0 or not raw:
        return None
    decryptor = Cipher(algorithms.AES(key), modes.CBC(key)).decryptor()
    plain = decryptor.update(raw) + decryptor.finalize()
    pad = plain[-1]
    if 1 <= pad <= 16 and plain[-pad:] == bytes([pad]) * pad:
        plain = plain[:-pad]
    try:
        body = json.loads(plain.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        LOGGER.debug("上报帧解密后仍不是 JSON: %.80s", plain)
        return None
    return body if isinstance(body, dict) else None


def encode_frame(topic: str, body: dict[str, Any]) -> bytes:

    js = json.dumps(body, ensure_ascii=False, separators=(",", ":"))
    raw = js.encode("utf-8")
    head = "Topic:%s\r\nLength: %d\r\n\r\n" % (topic, len(raw))
    return head.encode("utf-8") + raw


def decode_frames(buf: bytes) -> tuple[list[tuple[str, bytes]], bytes]:

    frames: list[tuple[str, bytes]] = []
    pos = 0
    while True:
        match = _HEADER.search(buf, pos)
        if match is None:
            break
        start = match.end()
        size = int(match.group(2))
        if len(buf) - start < size:

            return frames, buf[match.start():]
        frames.append((match.group(1).decode("utf-8", "ignore"), buf[start:start + size]))
        pos = start + size
    return frames, buf[pos:]


def now_ms() -> str:
    return str(int(time.time() * 1000))


class LinkError(Exception):
    pass


class LinkClient:


    def __init__(
        self,
        host: str,
        port: int = _PORT,
        timeout: float = 6.0,
        local_secret: str | None = None,
    ) -> None:
        self.host = host
        self.port = port
        self.timeout = timeout
        self.local_secret = (local_secret or "").strip() or None

        self.push_handler: Callable[[list[dict[str, Any]]], None] | None = None

        self.event_handler: Callable[[str, dict[str, Any]], None] | None = None
        self._reader: asyncio.StreamReader | None = None
        self._writer: asyncio.StreamWriter | None = None
        self._reader_task: asyncio.Task[None] | None = None
        self._pending: dict[str, asyncio.Future] = {}
        self._seq = 0
        self._lock = asyncio.Lock()
        self._connect_lock = asyncio.Lock()
        self._generation = 0
        self._push_queue: asyncio.Queue[tuple[str, bytes]] = asyncio.Queue(maxsize=64)


    @property
    def connected(self) -> bool:
        return self._writer is not None and not self._writer.is_closing()

    async def async_connect(self) -> None:


        async with self._connect_lock:
            if self.connected:
                return
            await self._async_teardown()

            connect_timeout = min(self.timeout, 12.0)
            try:
                reader, writer = await asyncio.wait_for(
                    asyncio.open_connection(self.host, self.port), timeout=connect_timeout
                )
            except (OSError, asyncio.TimeoutError) as err:
                raise LinkError(f"连接 {self.host}:{self.port} 失败: {err}") from err
            self._generation += 1
            self._reader, self._writer = reader, writer
            self._reader_task = asyncio.create_task(
                self._async_reader(reader, writer, self._generation)
            )
            LOGGER.debug("HDL 网关已连接 %s:%s", self.host, self.port)

    async def _async_teardown(self) -> None:

        if self._reader_task is not None:
            task, self._reader_task = self._reader_task, None
            if not task.done():
                task.cancel()
                try:
                    await task
                except (asyncio.CancelledError, Exception):
                    pass
        if self._writer is not None:
            writer, self._writer = self._writer, None
            try:
                writer.close()
            except OSError:
                pass
        self._reader = None
        for fut in self._pending.values():
            if not fut.done():
                fut.cancel()
        self._pending.clear()

    async def async_close(self) -> None:
        self._generation += 1
        await self._async_teardown()

    async def _async_reader(self, reader: asyncio.StreamReader,
                            writer: asyncio.StreamWriter, generation: int) -> None:

        buf = b""
        try:
            while True:
                chunk = await reader.read(65536)
                if not chunk:
                    break
                buf += chunk
                frames, buf = decode_frames(buf)
                for topic, raw in frames:
                    self._dispatch(topic, raw)
        except (asyncio.CancelledError, OSError):
            pass
        except RuntimeError as err:
            LOGGER.debug("读循环异常: %s", err)
        finally:
            if generation == self._generation:
                self._writer = None
                self._reader = None
                for fut in self._pending.values():
                    if not fut.done():
                        fut.set_exception(LinkError("连接已断开"))
                self._pending.clear()
            try:
                writer.close()
            except OSError:
                pass

    def _dispatch(self, topic: str, raw: bytes) -> None:
        body: dict[str, Any] | None = None
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                body = parsed
        except (ValueError, UnicodeDecodeError):
            body = None

        if body is None:

            if (
                topic.endswith(_UP_SUFFIX)
                or topic.endswith(_DOWN_SUFFIX)
                or _is_event_topic(topic)
            ) and self.local_secret:
                body = decrypt_up_frame(raw, self.local_secret)
                if body is None:
                    LOGGER.debug("上报解密失败，长度 %d", len(raw))
                    return
            else:
                if topic.endswith(_UP_SUFFIX) or topic.endswith(_DOWN_SUFFIX) or _is_event_topic(topic):
                    LOGGER.debug("收到加密上报但未配置密钥，跳过: %s", topic)
                return


        if topic.endswith(_DOWN_SUFFIX):
            if self.event_handler is not None:
                try:
                    self.event_handler(topic, {**body, "kind": "down"})
                except Exception as err:
                    LOGGER.debug("处理下行失败: %s", err)
            return


        if _is_event_topic(topic):
            if self.event_handler is not None:
                try:
                    self.event_handler(topic, body)
                except Exception as err:
                    LOGGER.debug("处理事件失败: %s", err)
            return

        msg_id = body.get("id")
        fut = self._pending.get(str(msg_id)) if msg_id is not None else None
        if fut is not None and not fut.done():
            fut.set_result((topic, body))
            return
        if topic.endswith("_reply"):
            LOGGER.debug("未匹配的响应 %s: %.200s", topic, raw)
            return

        objects = body.get("objects")
        items = objects if isinstance(objects, list) else ([objects] if isinstance(objects, dict) else [])
        if items and topic.endswith(_UP_SUFFIX) and self.event_handler is not None:
            try:
                self.event_handler(topic, {"objects": items, "kind": "function"})
            except Exception as err:
                LOGGER.debug("处理功能上报失败: %s", err)


        if objects and self.push_handler is not None:
            try:
                self.push_handler(objects if isinstance(objects, list) else [objects])
            except Exception as err:
                LOGGER.debug("处理上报失败: %s", err)


    async def async_request(
        self,
        topic: str,
        body: dict[str, Any] | None = None,
        *,
        timeout: float | None = None,
        retry: int = 1,
    ) -> dict[str, Any]:

        payload = dict(body or {})
        timeout = timeout or self.timeout
        last_err: Exception | None = None
        for attempt in range(retry + 1):
            try:
                await self.async_connect()
                async with self._lock:
                    self._seq = (self._seq + 1) % 0x7FFFFFFF
                    msg_id = str(self._seq)
                    payload["id"] = msg_id
                    payload.setdefault("time_stamp", now_ms())
                    fut: asyncio.Future = asyncio.get_running_loop().create_future()
                    self._pending[msg_id] = fut
                    assert self._writer is not None
                    self._writer.write(encode_frame(topic, payload))
                    await self._writer.drain()
                try:
                    resp_topic, resp = await asyncio.wait_for(fut, timeout=timeout)
                finally:
                    self._pending.pop(msg_id, None)
                if resp.get("code") not in (None, "0", "200", 0, 200):
                    LOGGER.debug("%s 返回 %s %s", resp_topic, resp.get("code"), resp.get("msg"))
                return resp
            except (OSError, LinkError, asyncio.TimeoutError) as err:
                last_err = err
                await self.async_close()
                if attempt >= retry:
                    break
                await asyncio.sleep(0.3)
        raise LinkError(f"请求 {topic} 失败: {last_err}")

    async def async_request_raw(
        self, topic: str, body: dict[str, Any] | None = None, **kw
    ) -> tuple[str, dict[str, Any]]:

        payload = dict(body or {})

        timeout = kw.get("timeout") or self.timeout
        await self.async_connect()
        async with self._lock:
            self._seq += 1
            msg_id = str(self._seq)
            payload["id"] = msg_id
            payload.setdefault("time_stamp", now_ms())
            fut = asyncio.get_running_loop().create_future()
            self._pending[msg_id] = fut
            assert self._writer is not None
            self._writer.write(encode_frame(topic, payload))
            await self._writer.drain()
        try:
            return await asyncio.wait_for(fut, timeout=timeout)
        except (asyncio.TimeoutError, LinkError) as err:
            raise LinkError(f"请求 {topic} 超时: {err}") from err
        finally:
            self._pending.pop(msg_id, None)
