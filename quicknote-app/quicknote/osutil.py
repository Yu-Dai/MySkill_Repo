"""直接碰作業系統的小功能：開資料夾、開網址、讀剪貼簿、開機自動啟動。

只有 Windows 上有完整功能；其他作業系統只用於開發與測試，做不到的就安靜地略過。
"""
from __future__ import annotations

import logging
import os
import subprocess
import sys
import webbrowser
from pathlib import Path

log = logging.getLogger("quicknote")

IS_WINDOWS = sys.platform == "win32"
_RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
_RUN_NAME = "QuickNote"
_CF_UNICODETEXT = 13


def open_folder(path: Path) -> None:
    if IS_WINDOWS:
        os.startfile(str(path))  # noqa: S606 - 路徑來自使用者自己的筆記資料夾


def reveal_file(path: Path) -> None:
    """在檔案總管中顯示並選取這個檔案。"""
    if IS_WINDOWS:
        subprocess.Popen(["explorer", "/select,", str(path)])  # noqa: S603, S607


def open_url(url: str) -> None:
    if url.lower().startswith(("http://", "https://")):
        webbrowser.open(url)


def launch_command() -> str:
    """開機自動啟動要執行的指令。打包後是 exe 本身；開發時用不會跳出黑色視窗的 pythonw 執行啟動檔。"""
    if getattr(sys, "frozen", False):
        return f'"{sys.executable}"'
    runner = Path(sys.executable).with_name("pythonw.exe")
    script = Path(__file__).resolve().parents[1] / "run_quicknote.pyw"
    return f'"{runner if runner.exists() else sys.executable}" "{script}"'


def set_autostart(enabled: bool) -> str | None:
    """設定或取消開機自動啟動（寫在目前使用者的登錄檔，不需要系統管理員權限）。失敗時回傳原因。"""
    if not IS_WINDOWS:
        return None
    try:
        import winreg

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, _RUN_KEY, 0, winreg.KEY_SET_VALUE) as key:
            if enabled:
                winreg.SetValueEx(key, _RUN_NAME, 0, winreg.REG_SZ, launch_command())
            else:
                try:
                    winreg.DeleteValue(key, _RUN_NAME)
                except FileNotFoundError:
                    pass
    except OSError as err:
        log.warning("無法設定開機自動啟動", exc_info=True)
        return f"開機自動啟動沒有設定成功：{err}"
    return None


def _html_fragment(raw: bytes) -> str:
    """剪貼簿的「HTML Format」開頭有一段說明，StartFragment 與 EndFragment 是內容所在的位元組位置。"""
    try:
        header = raw[:400].decode("ascii", errors="ignore")
        start = int(header.split("StartFragment:")[1].split()[0])
        end = int(header.split("EndFragment:")[1].split()[0])
        return raw[start:end].decode("utf-8", errors="replace")
    except (IndexError, ValueError):
        return ""


def read_clipboard() -> dict[str, str] | None:
    """讀剪貼簿的文字與 HTML。讀不到（或不是 Windows）回傳 None，介面會改用瀏覽器自己的方式讀。"""
    if not IS_WINDOWS:
        return None
    try:
        import ctypes
        from ctypes import wintypes

        user32, kernel32 = ctypes.windll.user32, ctypes.windll.kernel32
        user32.GetClipboardData.restype = wintypes.HANDLE
        user32.GetClipboardData.argtypes = [wintypes.UINT]
        kernel32.GlobalLock.restype = ctypes.c_void_p
        kernel32.GlobalLock.argtypes = [wintypes.HANDLE]
        kernel32.GlobalUnlock.argtypes = [wintypes.HANDLE]
        kernel32.GlobalSize.restype = ctypes.c_size_t
        kernel32.GlobalSize.argtypes = [wintypes.HANDLE]
        html_format = user32.RegisterClipboardFormatW("HTML Format")
        if not user32.OpenClipboard(None):
            return None
        try:
            result = {"text": "", "html": ""}
            handle = user32.GetClipboardData(_CF_UNICODETEXT)
            if handle:
                pointer = kernel32.GlobalLock(handle)
                if pointer:
                    result["text"] = ctypes.wstring_at(pointer)
                    kernel32.GlobalUnlock(handle)
            handle = user32.GetClipboardData(html_format) if html_format else None
            if handle:
                pointer = kernel32.GlobalLock(handle)
                if pointer:
                    result["html"] = _html_fragment(ctypes.string_at(pointer, kernel32.GlobalSize(handle)))
                    kernel32.GlobalUnlock(handle)
            return result
        finally:
            user32.CloseClipboard()
    except Exception:  # noqa: BLE001 - 讀不到就交給介面處理
        log.warning("無法讀取剪貼簿", exc_info=True)
        return None
