from __future__ import annotations

import os
import signal
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PYTHON = ROOT / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
NPM = "npm.cmd" if os.name == "nt" else "npm"


def main() -> int:
    api = subprocess.Popen([str(PYTHON), "-m", "uvicorn", "server.main:app", "--host", "127.0.0.1", "--port", "8000"], cwd=ROOT)
    ui = subprocess.Popen([NPM, "run", "dev", "--", "--host", "0.0.0.0", "--port", "4173", "--strictPort"], cwd=ROOT)
    processes = [api, ui]
    try:
        while all(process.poll() is None for process in processes):
            time.sleep(.25)
    except KeyboardInterrupt:
        pass
    finally:
        for process in processes:
            if process.poll() is None:
                process.send_signal(signal.CTRL_BREAK_EVENT if os.name == "nt" else signal.SIGTERM)
        for process in processes:
            try: process.wait(timeout=5)
            except subprocess.TimeoutExpired: process.kill()
    return next((process.returncode or 0 for process in processes if process.returncode), 0)


if __name__ == "__main__":
    sys.exit(main())
