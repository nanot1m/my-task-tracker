#!/usr/bin/env python3
"""Runs `tt ui` in a pseudo-terminal against the demo server and saves the last rendered frame.

Usage: TT_SERVER_URL=http://localhost:4799 python3 site/scripts/capture-tui.py site/tui-frame.txt
"""
import fcntl, os, pty, re, select, struct, sys, termios, time

out_path = sys.argv[1]
cols, rows = 150, 42
pid, fd = pty.fork()
if pid == 0:
    os.environ["TERM"] = "xterm-256color"
    os.environ["FORCE_COLOR"] = "3"
    os.execvp("npx", ["npx", "tsx", "src/cli.ts", "ui"])

fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
buf = b""
deadline = time.time() + 12
while time.time() < deadline:
    r, _, _ = select.select([fd], [], [], 0.2)
    if r:
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        buf += chunk
os.write(fd, b"q")
time.sleep(0.5)
try:
    os.kill(pid, 15)
except ProcessLookupError:
    pass

text = buf.decode("utf-8", "replace")
# Ink erases the previous frame line by line before drawing the next one; keep what follows the last erase.
frames = re.split(r"(?:\x1b\[2K\x1b\[1A|\x1b\[2K|\x1b\[1A|\x1b\[G|\x1b\[2J|\x1b\[H|\x1b\[\d*J)+", text)
frame = next((f for f in reversed(frames) if f.strip()), "")
frame = re.sub(r"\x1b\[\?25[lh]", "", frame)
open(out_path, "w").write(frame)
print(f"{len(frame.splitlines())} lines -> {out_path}")
