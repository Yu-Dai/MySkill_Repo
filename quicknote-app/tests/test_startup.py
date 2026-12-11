"""啟動流程裡不開視窗就能測的部分：單一執行個體、進入點的指令交接。"""
from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

HOLDER = """
import sys, time
from quicknote import singleinstance
assert singleinstance.acquire()
singleinstance.listen(lambda command: print("GOT", command["action"], flush=True))
print("READY", flush=True)
time.sleep(30)
"""


class SingleInstanceTest(unittest.TestCase):
    def test_second_launch_hands_its_command_to_the_first(self):
        with tempfile.TemporaryDirectory() as folder:
            env = {**os.environ, "QUICKNOTE_APP_DIR": folder}
            first = subprocess.Popen([sys.executable, "-c", HOLDER], cwd=ROOT, env=env, stdout=subprocess.PIPE, text=True)
            try:
                self.assertEqual(first.stdout.readline().strip(), "READY")
                # 第二次啟動走真正的進入點：拿不到鎖，把指令交給第一個，然後結束（不會匯入 pywebview）。
                second = subprocess.run([sys.executable, "-m", "quicknote", "--notebook"], cwd=ROOT, env=env, capture_output=True, text=True, timeout=30)
                self.assertEqual(second.returncode, 0, second.stderr)
                self.assertEqual(first.stdout.readline().strip(), "GOT notebook")
            finally:
                first.kill()
                first.wait()
                first.stdout.close()
                time.sleep(0.1)


if __name__ == "__main__":
    unittest.main()
