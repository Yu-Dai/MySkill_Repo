"""所有路徑集中在這裡決定，其他模組不自己拼路徑。

程式自己的資料（設定、記錄檔）放在使用者的應用程式資料夾；筆記放在使用者看得到的「文件」資料夾。
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

APP_NAME = "QuickNote"
_CSIDL_PERSONAL = 5  # 「文件」資料夾
_MAX_PATH = 260


def resource_root() -> Path:
    """唯讀資源的根目錄（裡面有 ui/）。開發時是倉庫的 quicknote-app 資料夾，打包後是安裝資料夾。"""
    override = os.environ.get("QUICKNOTE_RESOURCE_ROOT")
    if override:
        return Path(override)
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent))
    return Path(__file__).resolve().parents[1]


def ui_dir() -> Path:
    return resource_root() / "ui"


def app_dir() -> Path:
    """程式自己管的資料：設定、記錄檔、WebView 的暫存。清掉可以重建。"""
    override = os.environ.get("QUICKNOTE_APP_DIR")
    if override:
        base = Path(override)
    elif os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local")) / APP_NAME
    else:
        base = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share")) / APP_NAME.lower()
    base.mkdir(parents=True, exist_ok=True)
    return base


def settings_file() -> Path:
    return app_dir() / "settings.json"


def log_file() -> Path:
    return app_dir() / "quicknote.log"


def default_notes_dir() -> Path:
    """筆記預設放在「文件\\QuickNote」。「文件」可能被移到別處（例如 OneDrive），所以問 Windows 而不是自己拼。"""
    documents = Path.home() / "Documents"
    if os.name == "nt":
        try:
            import ctypes

            buffer = ctypes.create_unicode_buffer(_MAX_PATH)
            if ctypes.windll.shell32.SHGetFolderPathW(None, _CSIDL_PERSONAL, None, 0, buffer) == 0 and buffer.value:
                documents = Path(buffer.value)
        except Exception:  # noqa: BLE001 - 問不到就用預設位置
            pass
    return documents / APP_NAME
