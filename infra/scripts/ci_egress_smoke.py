"""CI smoke check verifying L3+L7 isolation and S3 operations strictly via s3-egress-proxy."""

from __future__ import annotations

import socket
import sys
from pathlib import Path

sys.path.insert(0, "/app/scripts")
import configure_bucket_ttl  # noqa: E402
from apps.api.src.config import get_settings  # noqa: E402
from apps.api.src.storage import S3ObjectStorage  # noqa: E402


def main() -> None:
    # 1. Verify direct cloud metadata egress without proxy fails on internal_net
    try:
        socket.create_connection(("169.254.169.254", 80), timeout=2).close()
        raise AssertionError("Direct IMDS connection unexpectedly succeeded from internal_net")
    except OSError:
        pass

    # 2. Verify proxy rejects unapproved external and IMDS targets with 403
    for target in (
        b"CONNECT 169.254.169.254:80 HTTP/1.1\r\nHost: 169.254.169.254:80\r\n\r\n",
        b"CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n",
    ):
        sock = socket.create_connection(("ci-proxy", 8888), timeout=3)
        sock.sendall(target)
        resp = sock.recv(512)
        sock.close()
        assert resp.startswith(b"HTTP/1.1 403 Forbidden"), resp

    # 3. Verify bucket initialization + real TLS S3 upload/download/sweep via proxy
    configure_bucket_ttl.configure_bucket()
    storage = S3ObjectStorage(get_settings())
    sample = Path("/tmp/in.txt")
    sample.write_text("hello-via-egress-proxy", encoding="utf-8")
    storage.internal_client.upload_file(str(sample), "purna-ci-ephemeral", "uploads/ci/in.txt")
    assert storage.get_object_size("uploads/ci/in.txt") == len("hello-via-egress-proxy")
    dl = Path("/tmp/out.txt")
    storage.download_to_path("uploads/ci/in.txt", dl)
    assert dl.read_text(encoding="utf-8") == "hello-via-egress-proxy"
    assert storage.sweep_expired_objects(ttl_sec=0) >= 1
    print("LIVE_DOCKER_EGRESS_E2E_OK")


if __name__ == "__main__":
    main()
