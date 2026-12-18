

from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
import re
import socket
import time

from .const import DEFAULT_PORT, SCAN_CONCURRENCY, SCAN_TIMEOUT, TOPIC_GATEWAY_SEARCH, UDP_SEARCH_PORT
from .gateway import GatewayInfo, HdlGateway

LOGGER = logging.getLogger(__name__)

_FRAME = re.compile(rb"Topic:(.*?)\r\nLength:\s*(\d+)\r\n\r\n")
_BROADCASTS = ("255.255.255.255",)


LAST_SCAN: dict = {}


def _iface_ipv4_addresses() -> list[str]:

    try:
        import fcntl
        import struct
    except ImportError:
        return []
    out: list[str] = []
    try:
        names = socket.if_nameindex()
    except OSError:
        return []
    for _idx, name in names:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            packed = fcntl.ioctl(
                sock.fileno(), 0x8915, struct.pack("256s", name.encode("utf-8")[:15])
            )
            out.append(socket.inet_ntoa(packed[20:24]))
        except OSError:
            continue
        finally:
            sock.close()
    return out


def local_ipv4_networks() -> list[ipaddress.IPv4Interface]:

    nets: list[ipaddress.IPv4Interface] = []
    candidates: set[str] = set(_iface_ipv4_addresses())
    if not candidates:
        try:
            for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
                candidates.add(info[4][0])
        except OSError:
            pass


    try:
        probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        probe.settimeout(0.2)
        probe.connect(("10.255.255.255", 1))
        candidates.add(probe.getsockname()[0])
        probe.close()
    except OSError:
        pass

    for addr in candidates:
        try:
            ip = ipaddress.IPv4Address(addr)
        except ValueError:
            continue
        if ip.is_loopback or ip.is_link_local or not ip.is_private:
            continue
        nets.append(ipaddress.IPv4Interface(f"{ip}/24"))
    return nets


def _broadcast_targets() -> list[str]:
    targets = list(_BROADCASTS)
    for net in local_ipv4_networks():
        bcast = str(net.network.broadcast_address)
        if bcast not in targets:
            targets.append(bcast)
    return targets


def _search_frame() -> bytes:
    body = {"id": str(int(time.time() * 1000) % 2147483647), "oids": [], "time_stamp": str(int(time.time() * 1000))}
    raw = json.dumps(body, separators=(",", ":")).encode("utf-8")
    head = "Topic:%s\r\nLength: %d\r\n\r\n" % (TOPIC_GATEWAY_SEARCH, len(raw))
    return head.encode("utf-8") + raw


def _parse_reply(payload: bytes) -> dict | None:
    match = _FRAME.match(payload)
    if match is None or not match.group(1).decode("utf-8", "ignore").endswith("search_reply"):
        return None
    size = int(match.group(2))
    try:
        body = json.loads(payload[match.end():match.end() + size])
    except (ValueError, UnicodeDecodeError):
        return None
    return body if isinstance(body, dict) else None


def _to_info(obj: dict) -> GatewayInfo | None:
    host = str(obj.get("ip_address") or "").strip()
    if not host:
        return None
    return GatewayInfo(
        host=host,
        oid=str(obj.get("oid") or obj.get("gatewayId") or ""),
        name=str(obj.get("device_name") or obj.get("device_model") or host),
        model=str(obj.get("device_model") or ""),
        mac=str(obj.get("device_mac") or ""),
        gateway_id=str(obj.get("gatewayId") or ""),
        raw=obj,
    )


def _collect(
    sock_targets: list[str],
    timeout: float,
    port: int,
    rounds: int = 2,
    nonblocking_send: bool = False,
) -> list[GatewayInfo]:

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    bound = port
    try:

        sock.bind(("", port))
    except OSError as err:
        LOGGER.debug("无法绑定 UDP %s（%s），改用临时端口", port, err)
        try:
            sock.bind(("", 0))
            bound = sock.getsockname()[1]
        except OSError:
            sock.close()
            LAST_SCAN["udp_bind_error"] = str(err)
            return []
    LAST_SCAN["udp_last"] = {"targets": len(sock_targets), "port": port, "bound": bound}

    frame = _search_frame()
    if nonblocking_send:
        sock.setblocking(False)
    for round_no in range(rounds):
        for target in sock_targets:
            try:
                sock.sendto(frame, (target, port))
            except BlockingIOError:
                continue
            except OSError as err:
                LOGGER.debug("发送 %s:%s 失败: %s", target, port, err)

        if round_no + 1 < rounds:
            time.sleep(0.05)
    if nonblocking_send:
        sock.setblocking(True)

    sock.settimeout(0.35)
    found: list[GatewayInfo] = []
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            data, _addr = sock.recvfrom(8192)
        except socket.timeout:
            continue
        except OSError:
            break
        body = _parse_reply(data)
        if body is None:
            continue
        objects = body.get("objects")
        items = objects if isinstance(objects, list) else [objects or {}]
        for obj in items:
            if not isinstance(obj, dict):
                continue
            info = _to_info(obj)
            if info is None or not info.oid:
                continue
            if all(info.oid != x.oid for x in found):
                found.append(info)
    sock.close()
    LAST_SCAN.setdefault("udp", 0)
    LAST_SCAN["udp"] = LAST_SCAN["udp"] + len(found)
    return found


def udp_search(timeout: float = 3.0, port: int = UDP_SEARCH_PORT) -> list[GatewayInfo]:

    found = _collect(_broadcast_targets(), timeout, port, rounds=3)
    LOGGER.debug("广播搜索到 %d 台网关", len(found))
    return found


def udp_unicast_search(
    hosts: list[str],
    timeout: float = 3.0,
    port: int = UDP_SEARCH_PORT,
    nonblocking_send: bool = False,
) -> list[GatewayInfo]:

    if not hosts:
        return []
    found = _collect(hosts, timeout, port, rounds=2, nonblocking_send=nonblocking_send)
    LOGGER.debug("单播搜索 %d 个地址，命中 %d 台网关", len(hosts), len(found))
    return found


async def _probe(host: str, port: int, timeout: float) -> GatewayInfo | None:
    try:
        return await HdlGateway.async_search(host, port, timeout)
    except Exception:
        return None


async def _tcp_scan(hosts: list[str], timeout: float, port: int) -> list[GatewayInfo]:
    sem = asyncio.Semaphore(SCAN_CONCURRENCY)
    results: list[GatewayInfo] = []

    async def guarded(host: str) -> None:
        async with sem:
            info = await _probe(host, port, SCAN_TIMEOUT)
            if info is not None and info.oid and all(info.oid != x.oid for x in results):
                results.append(info)

    tasks = [asyncio.create_task(guarded(h)) for h in hosts]
    _, pending = await asyncio.wait(tasks, timeout=timeout)
    for task in pending:
        task.cancel()
    LAST_SCAN["tcp"] = {"targets": len(hosts), "hits": len(results), "cancelled": len(pending)}
    return results


def expand_hosts(value: str) -> tuple[list[str], bool]:

    text = (value or "").strip()
    if not text:
        return [], False
    if "/" in text:
        try:
            net = ipaddress.ip_network(text, strict=False)
        except ValueError:
            return [], True
        if net.num_addresses > 1024:
            return [], True
        return [str(h) for h in net.hosts()], True
    try:
        ipaddress.ip_address(text)
        return [text], False
    except ValueError:
        if re.match(r"^[A-Za-z0-9._-]{1,63}$", text):
            return [text], False
        return [], False


async def async_scan(
    extra_hosts: list[str] | None = None,
    *,
    timeout: float = 8.0,
    port: int = DEFAULT_PORT,
) -> list[GatewayInfo]:

    if extra_hosts:
        hosts = list(dict.fromkeys(extra_hosts))
        loop = asyncio.get_running_loop()
        try:
            found = await loop.run_in_executor(
                None, udp_unicast_search, hosts, min(timeout, 3.0), UDP_SEARCH_PORT, True
            )
        except Exception as err:
            LOGGER.debug("UDP 单播搜索异常: %s", err)
            found = []
        if found:
            return found
        return await _tcp_scan(hosts, timeout, port)

    loop = asyncio.get_running_loop()
    found: list[GatewayInfo] = []
    try:
        found = list(await loop.run_in_executor(None, udp_search, min(timeout, 2.5), UDP_SEARCH_PORT))
    except Exception as err:
        LOGGER.debug("UDP 本地搜索异常: %s", err)
    if found:
        return found

    hosts: set[str] = set()
    for net in local_ipv4_networks():
        hosts.update(str(h) for h in list(net.network.hosts())[:254])
    if not hosts:
        return []


    try:
        unicast = await loop.run_in_executor(
            None, udp_unicast_search, sorted(hosts), min(timeout, 2.0), UDP_SEARCH_PORT, True
        )
    except Exception as err:
        LOGGER.debug("UDP 网段单播异常: %s", err)
        unicast = []
    if unicast:
        return list(unicast)

    if not hosts:
        return []
    LOGGER.debug("广播与单播均无应答，回退 TCP 扫描 %d 个地址", len(hosts))
    return await _tcp_scan(sorted(hosts), timeout, port)
