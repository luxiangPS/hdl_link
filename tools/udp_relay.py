

from __future__ import annotations

import argparse
import socket
import time

TOPIC_REQ = b"network_access/request\r\n"
TOPIC_REPLY = b"network_access/request_reply"


def main() -> None:
    ap = argparse.ArgumentParser(description="接入阶段的中继（UDP）")
    ap.add_argument("--gateway", required=True, help="网关 IP")
    ap.add_argument("--ha", default=None, help="HA 的 IP（不给则按收到的请求来源学习）")
    ap.add_argument("--port", type=int, default=8585, help="监听端口")
    ap.add_argument("--seconds", type=int, default=0, help="运行时长，0 = 一直跑")
    args = ap.parse_args()

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(("0.0.0.0", args.port))
    sock.settimeout(2)
    print(f"relay listening :{args.port} -> gateway {args.gateway}:{args.port}", flush=True)

    ha = (args.ha, args.port) if args.ha else None
    end = time.time() + args.seconds if args.seconds else None

    while end is None or time.time() < end:
        try:
            data, addr = sock.recvfrom(65535)
        except socket.timeout:
            continue
        except ConnectionResetError:


            print("对端已关闭端口（接入多半已完成），继续监听", flush=True)
            continue
        head = data[:80]
        if TOPIC_REQ in head and addr[0] != args.gateway:
            ha = (addr[0], args.port)
            sock.sendto(data, (args.gateway, args.port))
            print(f"HA {addr} 入网请求 -> 网关", flush=True)
        elif TOPIC_REPLY in head and addr[0] == args.gateway:
            if ha:
                sock.sendto(data, ha)
                print(f"网关 reply -> HA {ha}", flush=True)
        else:
            print(f"忽略 {addr} {head[:40]!r}", flush=True)


if __name__ == "__main__":
    main()
