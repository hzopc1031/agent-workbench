"""Run on Tencent through the dedicated OpenSSH reverse-forward session."""

import os
import select
import signal
from pathlib import Path


def hold_forward():
    parent = os.getppid()
    parent_fd = os.pidfd_open(parent)
    try:
        # Only our own unprivileged, non-multiplexed SSH session owns this port.
        name = Path(f"/proc/{parent}/comm").read_text().strip()
        if parent <= 1 or name not in {"sshd", "sshd-session"} or os.getppid() != parent:
            raise RuntimeError("Unexpected SSH session parent")
        signal.pidfd_send_signal(parent_fd, 0)
        try:
            os.write(1, b"R")
            while select.select([0], [], [], 20)[0]:
                pulse = os.read(0, 256)
                if not pulse or pulse.strip(b"."):
                    break
                os.write(1, b".")
        finally:
            # Exiting just the command can leave forwarding channels open on a dead transport.
            if os.getppid() == parent:
                signal.pidfd_send_signal(parent_fd, signal.SIGTERM)
    finally:
        os.close(parent_fd)


hold_forward()
