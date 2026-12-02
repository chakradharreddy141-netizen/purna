"""Fail-closed HTTP CONNECT allowlist proxy for isolated worker S3/R2 egress."""

from __future__ import annotations

import asyncio
import ipaddress
import os
import socket
from urllib.parse import urlsplit

DEFAULT_MAX_CONNECTIONS = 64
DEFAULT_IDLE_TIMEOUT = 120.0


def parse_allowed_target(
    s3_endpoint: str | None = None,
    allowed_host: str | None = None,
    allowed_port: str | int | None = None,
) -> tuple[str, int]:
    """Resolve the single permitted upstream host and port from environment config."""
    host = (allowed_host if allowed_host is not None else os.getenv("ALLOWED_EGRESS_HOST", "")).strip()
    raw_port = allowed_port if allowed_port is not None else os.getenv("ALLOWED_EGRESS_PORT", "")
    if host:
        port = int(raw_port) if str(raw_port).strip() else 443
        return host.strip("[]").rstrip(".").lower(), port

    endpoint = (s3_endpoint if s3_endpoint is not None else os.getenv("S3_ENDPOINT", "")).strip()
    if not endpoint:
        raise ValueError("S3_ENDPOINT or ALLOWED_EGRESS_HOST must be configured.")
    if "://" not in endpoint:
        endpoint = f"https://{endpoint}"
    parsed = urlsplit(endpoint)
    if not parsed.hostname:
        raise ValueError(f"Invalid S3_ENDPOINT value: {endpoint}")
    port = parsed.port or (80 if parsed.scheme.lower() == "http" else 443)
    return parsed.hostname.rstrip(".").lower(), port


def _addr_is_unsafe(addr: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    return bool(
        addr.is_private
        or addr.is_loopback
        or addr.is_link_local
        or addr.is_multicast
        or addr.is_reserved
        or addr.is_unspecified
        or not addr.is_global
    )


def is_blocked_ip(ip_str: str) -> bool:
    """Return True for private, loopback, link-local (IMDS), multicast, reserved, or invalid IPs."""
    cleaned = ip_str.strip().strip("[]").split("%", 1)[0]
    try:
        addr = ipaddress.ip_address(cleaned)
    except ValueError:
        return True
    if _addr_is_unsafe(addr):
        return True
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        return _addr_is_unsafe(addr.ipv4_mapped)
    return False


def is_allowed_connect_target(
    host: str,
    port: int,
    allowed_host: str,
    allowed_port: int,
    allow_internal: bool = False,
) -> bool:
    """Verify CONNECT host+port match the single configured S3 endpoint and are not internal."""
    norm_host = host.strip().strip("[]").rstrip(".").lower()
    norm_allowed = allowed_host.strip().strip("[]").rstrip(".").lower()
    if not norm_host or not norm_allowed or port != allowed_port or not (1 <= port <= 65535):
        return False
    if norm_host != norm_allowed:
        return False
    if not allow_internal:
        if norm_host in ("localhost", "localhost.localdomain"):
            return False
        try:
            ipaddress.ip_address(norm_host.split("%", 1)[0])
        except ValueError:
            pass
        else:
            if is_blocked_ip(norm_host):
                return False
    return True


def resolve_and_verify_target(host: str, port: int, allow_internal: bool = False) -> list[str]:
    """Resolve DNS and reject any private, loopback, link-local, or reserved IP unless allow_internal."""
    infos = socket.getaddrinfo(host, port, 0, socket.SOCK_STREAM)
    ips: list[str] = []
    for _family, _type, _proto, _canonname, sockaddr in infos:
        ip_str = str(sockaddr[0])
        if not allow_internal and is_blocked_ip(ip_str):
            raise ValueError(f"Blocked target IP resolved for {host}: {ip_str}")
        if ip_str not in ips:
            ips.append(ip_str)
    if not ips:
        raise ValueError(f"No IP addresses resolved for {host}")
    return ips


def _parse_connect_authority(authority: str) -> tuple[str, int] | None:
    if authority.startswith("["):
        host, sep, port_str = authority[1:].partition("]:")
        if not sep:
            return None
    elif ":" in authority:
        host, port_str = authority.rsplit(":", 1)
        if ":" in host:
            return None
    else:
        return None
    if not host or not port_str.isdigit():
        return None
    port = int(port_str)
    return (host, port) if 1 <= port <= 65535 else None


async def _relay(
    reader: asyncio.StreamReader,
    writer: asyncio.StreamWriter,
    idle_timeout: float = DEFAULT_IDLE_TIMEOUT,
    last_activity: list[float] | None = None,
) -> None:
    loop = asyncio.get_running_loop()
    if last_activity is None:
        last_activity = [loop.time()]
    remaining = idle_timeout
    try:
        while True:
            try:
                chunk = await asyncio.wait_for(reader.read(65536), timeout=remaining)
            except asyncio.TimeoutError:
                elapsed = loop.time() - last_activity[0]
                if elapsed < idle_timeout:
                    remaining = idle_timeout - elapsed
                    continue
                break
            if not chunk:
                break
            last_activity[0] = loop.time()
            remaining = idle_timeout
            writer.write(chunk)
            await writer.drain()
    except (OSError, asyncio.CancelledError):
        pass


async def handle_client(
    reader: asyncio.StreamReader,
    writer: asyncio.StreamWriter,
    allowed_host: str,
    allowed_port: int,
    allow_internal: bool = False,
    max_connections: int = DEFAULT_MAX_CONNECTIONS,
    idle_timeout: float = DEFAULT_IDLE_TIMEOUT,
    state: dict[str, int] | None = None,
) -> None:
    """Handle one proxy connection: permit only verified CONNECT to the configured S3 target."""
    if state is None:
        state = {"active": 0}
    if state["active"] >= max_connections:
        try:
            writer.write(b"HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n")
            await asyncio.wait_for(writer.drain(), timeout=2.0)
        except (OSError, asyncio.TimeoutError, asyncio.CancelledError):
            pass
        finally:
            if not writer.is_closing():
                writer.close()
        return

    state["active"] += 1
    up_writer: asyncio.StreamWriter | None = None
    try:
        raw_line = await asyncio.wait_for(reader.readline(), timeout=10.0)
        if not raw_line:
            return
        parts = raw_line.decode("latin1").strip().split()
        parsed = _parse_connect_authority(parts[1]) if len(parts) == 3 and parts[0].upper() == "CONNECT" else None
        if not parsed or not is_allowed_connect_target(
            parsed[0], parsed[1], allowed_host, allowed_port, allow_internal=allow_internal
        ):
            writer.write(b"HTTP/1.1 403 Forbidden\r\n\r\n")
            await writer.drain()
            return

        for _ in range(64):
            hdr = await asyncio.wait_for(reader.readline(), timeout=10.0)
            if hdr in (b"", b"\r\n", b"\n"):
                break

        host, port = parsed
        try:
            ips = await asyncio.to_thread(resolve_and_verify_target, host, port, allow_internal)
        except ValueError:
            writer.write(b"HTTP/1.1 403 Forbidden\r\n\r\n")
            await writer.drain()
            return
        except OSError:
            writer.write(b"HTTP/1.1 502 Bad Gateway\r\n\r\n")
            await writer.drain()
            return

        up_reader: asyncio.StreamReader | None = None
        for ip in ips:
            try:
                up_reader, up_writer = await asyncio.wait_for(asyncio.open_connection(ip, port), timeout=15.0)
                break
            except OSError:
                up_writer = None
        if up_reader is None or up_writer is None:
            writer.write(b"HTTP/1.1 502 Bad Gateway\r\n\r\n")
            await writer.drain()
            return

        writer.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
        await writer.drain()

        loop = asyncio.get_running_loop()
        last_activity = [loop.time()]
        tasks = (
            asyncio.create_task(_relay(reader, up_writer, idle_timeout=idle_timeout, last_activity=last_activity)),
            asyncio.create_task(_relay(up_reader, writer, idle_timeout=idle_timeout, last_activity=last_activity)),
        )
        try:
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
    except (OSError, asyncio.TimeoutError, asyncio.CancelledError, asyncio.LimitOverrunError, ValueError):
        pass
    finally:
        state["active"] -= 1
        for w in (up_writer, writer):
            if w is not None and not w.is_closing():
                w.close()


async def start_proxy_server(
    host: str = "0.0.0.0",
    port: int = 8888,
    allowed_host: str | None = None,
    allowed_port: int | None = None,
    allow_internal: bool | None = None,
    max_connections: int | None = None,
    idle_timeout: float | None = None,
) -> asyncio.AbstractServer:
    """Bind the asyncio HTTP CONNECT proxy server."""
    if allowed_host is None or allowed_port is None:
        env_host, env_port = parse_allowed_target()
        allowed_host = allowed_host or env_host
        allowed_port = allowed_port if allowed_port is not None else env_port
    if allow_internal is None:
        allow_internal = os.getenv("ALLOW_INTERNAL_EGRESS", "").strip().lower() in ("1", "true", "yes")
    if max_connections is None:
        raw_max = os.getenv("EGRESS_PROXY_MAX_CONNECTIONS", "").strip()
        max_connections = int(raw_max) if raw_max else DEFAULT_MAX_CONNECTIONS
    if idle_timeout is None:
        raw_idle = os.getenv("EGRESS_PROXY_IDLE_TIMEOUT", "").strip()
        idle_timeout = float(raw_idle) if raw_idle else DEFAULT_IDLE_TIMEOUT
    state = {"active": 0}
    return await asyncio.start_server(
        lambda r, w: handle_client(
            r,
            w,
            allowed_host,
            allowed_port,
            allow_internal=allow_internal,
            max_connections=max_connections,
            idle_timeout=idle_timeout,
            state=state,
        ),
        host,
        port,
    )


async def main() -> None:
    bind_host = os.getenv("EGRESS_PROXY_HOST", "0.0.0.0")
    bind_port = int(os.getenv("EGRESS_PROXY_PORT", "8888"))
    server = await start_proxy_server(bind_host, bind_port)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
