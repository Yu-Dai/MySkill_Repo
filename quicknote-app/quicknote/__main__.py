"""進入點：python -m quicknote（開發）或打包後的 QuickNote.exe。"""
from __future__ import annotations

import argparse
import logging
from logging.handlers import RotatingFileHandler

from . import __version__, paths, singleinstance

LOG_MAX_BYTES = 1_000_000


def main() -> int:
    parser = argparse.ArgumentParser(prog="quicknote", description="QuickNote 隨手記與 AI 筆記整理")
    parser.add_argument("--settings", action="store_true", help="啟動後（或對已在執行的 QuickNote）開啟設定")
    parser.add_argument("--notebook", action="store_true", help="開啟筆記本")
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()

    command = {"action": "settings" if args.settings else "notebook" if args.notebook else "show"}
    if not singleinstance.acquire():
        # 已經有一個 QuickNote 在執行（或正在啟動）：把要做的事交給它。
        singleinstance.hand_off(command)
        return 0

    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s",
        handlers=[RotatingFileHandler(paths.log_file(), maxBytes=LOG_MAX_BYTES, backupCount=2, encoding="utf-8")],
    )
    try:
        from . import winapp  # 延後匯入：pywebview 只有真的要開視窗時才需要

        winapp.run([] if command["action"] == "show" else [command])
    except Exception:
        logging.getLogger("quicknote").exception("QuickNote 啟動失敗")
        raise
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
