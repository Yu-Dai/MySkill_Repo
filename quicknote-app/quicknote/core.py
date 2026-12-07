"""行為：什麼時候顯示哪個視窗、資料變了要通知誰、設定變了要做什麼。

這裡不直接碰視窗。視窗由 Ui 的實作負責：Windows 上是 winapp.WinUi，開發與測試時是 devserver.BrowserUi。
"""
from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import Any, Protocol

from . import modelclient, osutil, paths, settings as settings_module
from .organizer import Organizer
from .settings import LEVEL_DEFAULT, Settings
from .store import Store

log = logging.getLogger("quicknote")

WINDOW_STICKY = "sticky"
WINDOW_NOTEBOOK = "notebook"
WINDOW_SETTINGS = "settings"
WINDOWS = (WINDOW_STICKY, WINDOW_NOTEBOOK, WINDOW_SETTINGS)

EVENT_PROGRESS = "organize:progress"
EVENT_DATA_CHANGED = "data:changed"
EVENT_STICKY_SHOWN = "sticky:shown"
EVENT_COMMAND = "notebook:command"
LOG_ROWS_FOR_UI = 60


class Ui(Protocol):
    def show(self, name: str) -> None: ...
    def hide(self, name: str) -> None: ...
    def is_visible(self, name: str) -> bool: ...
    def emit(self, name: str, event: str, payload: Any) -> None: ...
    def pick_folder(self, start: str) -> str | None: ...
    def set_hotkey(self, hotkey: str) -> str | None: ...
    def resize_sticky(self, width: int, height: int) -> None: ...


class AppCore:
    def __init__(self, ui: Ui) -> None:
        self.ui = ui
        self.lock = threading.RLock()  # 介面的每個呼叫都在各自的執行緒，讀寫檔案要排隊
        self.settings: Settings = settings_module.load(paths.settings_file())
        self.store = self._make_store(self.settings)
        self.hotkey_error: str | None = None
        self._organizing = False
        self._sticky_focused = False

    @staticmethod
    def _make_store(settings: Settings) -> Store:
        return Store(settings.notes_path(), paths.ui_dir())

    def start(self) -> None:
        """視窗都建立好之後呼叫。"""
        self.hotkey_error = self.ui.set_hotkey(self.settings.hotkey) if self.settings.hotkey else None
        if self.hotkey_error:
            log.warning("熱鍵沒有生效：%s", self.hotkey_error)
        self.show_sticky()
        if not self.settings.is_configured:
            self.open_settings()

    def save_settings(self) -> None:
        settings_module.save(paths.settings_file(), self.settings)

    # ---------- 通知 ----------

    def broadcast(self, event: str, payload: Any = None, skip: str | None = None) -> None:
        for name in WINDOWS:
            if name != skip:
                self.ui.emit(name, event, payload)

    def changed(self, skip: str | None = None) -> None:
        self.broadcast(EVENT_DATA_CHANGED, None, skip)

    # ---------- 視窗 ----------

    def show_sticky(self) -> None:
        self.ui.show(WINDOW_STICKY)
        self.ui.emit(WINDOW_STICKY, EVENT_STICKY_SHOWN, None)

    def toggle_sticky(self) -> None:
        """熱鍵與系統匣：隨手記正在使用中就收起，否則叫出來。"""
        if self.ui.is_visible(WINDOW_STICKY) and self._sticky_focused:
            self.ui.hide(WINDOW_STICKY)
        else:
            self.show_sticky()

    def set_sticky_focused(self, focused: bool) -> None:
        self._sticky_focused = bool(focused)

    def remember_sticky(self, x: int, y: int, width: int, height: int) -> None:
        current = (self.settings.sticky_x, self.settings.sticky_y, self.settings.sticky_width, self.settings.sticky_height)
        if current == (x, y, width, height):
            return
        self.settings.sticky_x, self.settings.sticky_y, self.settings.sticky_width, self.settings.sticky_height = x, y, width, height
        self.save_settings()

    def open_notebook(self, command: dict[str, Any] | None = None) -> None:
        self.ui.show(WINDOW_NOTEBOOK)
        if command:
            self.ui.emit(WINDOW_NOTEBOOK, EVENT_COMMAND, command)
        else:
            self.ui.emit(WINDOW_NOTEBOOK, EVENT_DATA_CHANGED, None)

    def open_settings(self) -> None:
        self.ui.show(WINDOW_SETTINGS)

    def open_notes_folder(self) -> None:
        osutil.open_folder(self.store.root)

    # ---------- 整理 ----------

    def _guarded(self, work: Any) -> Any:
        with self.lock:
            if self._organizing:
                raise ValueError("上一次整理還在進行，請等它完成。")
            self._organizing = True
        try:
            return work()
        finally:
            self._organizing = False
            self.broadcast(EVENT_PROGRESS, {"message": ""})

    def _organizer(self) -> Organizer:
        return Organizer(self.store, self.settings)

    @staticmethod
    def _options(options: Any) -> tuple[int, str]:
        options = options if isinstance(options, dict) else {}
        level = options.get("level")
        return (level if isinstance(level, int) else LEVEL_DEFAULT), str(options.get("custom") or "")

    def organize(self, page_ids: list[str] | None, options: Any) -> dict[str, Any]:
        level, custom = self._options(options)

        def work() -> dict[str, Any]:
            with self.lock:
                pages = [page for page in self.store.list_pages() if page_ids is None or page["id"] in set(page_ids)]
            return self._organizer().run(pages, level, custom, lambda payload: self.broadcast(EVENT_PROGRESS, payload))

        return self._guarded(work)

    def remerge(self, group: dict[str, Any], options: Any) -> dict[str, Any]:
        level, custom = self._options(options)

        def work() -> dict[str, Any]:
            self.broadcast(EVENT_PROGRESS, {"message": f"正在重新整理：{group.get('title', '')}"})
            return self._organizer().merge(group, level, custom)

        return self._guarded(work)

    # ---------- 設定 ----------

    def public_settings(self) -> dict[str, Any]:
        return settings_module.public_dict(self.settings)

    def update_settings(self, update: dict[str, Any]) -> dict[str, Any]:
        merged = settings_module.apply_update(self.settings, update if isinstance(update, dict) else {})
        problems = settings_module.validate(merged)
        if problems:
            raise ValueError("；".join(problems))
        try:
            store = self._make_store(merged)
        except OSError as err:
            raise ValueError(f"筆記資料夾無法使用：{err}。請換一個位置。") from err
        hotkey_changed = merged.hotkey != self.settings.hotkey
        autostart_changed = merged.auto_launch != self.settings.auto_launch
        self.settings, self.store = merged, store
        self.save_settings()
        if hotkey_changed or self.hotkey_error:
            self.hotkey_error = self.ui.set_hotkey(merged.hotkey) if merged.hotkey else None
        warning = osutil.set_autostart(merged.auto_launch) if autostart_changed else None
        self.changed()
        return {**self.public_settings(), "hotkeyOk": not self.hotkey_error, "hotkeyError": self.hotkey_error or "", "warning": warning or ""}

    def test_model(self) -> str:
        return modelclient.test_model(self.settings)

    def notes_state(self) -> dict[str, Any]:
        return {
            "notes": self.store.list_notes(), "pages": self.store.list_pages(), "log": self.store.list_log()[:LOG_ROWS_FOR_UI],
            "trash": self.store.list_trash(), "canUndo": self.store.can_undo(), "dataDir": str(self.store.root),
        }

    def category_folder(self, name: str) -> Path:
        return self.store.path("notes", Path(str(name)).name)
