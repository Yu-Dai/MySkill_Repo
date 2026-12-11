"""Windows 上的實際介面：pywebview 視窗、系統匣圖示、全域熱鍵。做法沿用 Deska 的 winapp.py。

這個檔案是唯一直接使用 pywebview 與 pystray 的地方。行為邏輯在 core.py。
"""
from __future__ import annotations

import json
import logging
import sys
import threading
from typing import Any

import webview

from . import paths
from .bridge import Api
from .core import WINDOW_ALERT, WINDOW_NOTEBOOK, WINDOW_SETTINGS, WINDOW_STICKY, AppCore
from .hotkey import HotkeyListener

log = logging.getLogger("quicknote")

STICKY_WIDTH, STICKY_HEIGHT = 360, 320
STICKY_MIN_WIDTH, STICKY_MIN_HEIGHT = 280, 200
STICKY_MAX_WIDTH, STICKY_MAX_HEIGHT = 1200, 1200
ALERT_WIDTH, ALERT_HEIGHT = 380, 300
SCREEN_MARGIN = 24
FALLBACK_TASKBAR_HEIGHT = 48
ICON_SIZES = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (256, 256)]
_GWL_EXSTYLE = -20
_WS_EX_TOOLWINDOW = 0x00000080
_WS_EX_APPWINDOW = 0x00040000


def _primary_scale() -> float:
    """主螢幕的顯示縮放比例（100% 是 1.0，150% 是 1.5）。"""
    try:
        import ctypes

        return max(1.0, ctypes.windll.user32.GetDpiForSystem() / 96)
    except Exception:  # noqa: BLE001 - 不是 Windows，或舊版 Windows 沒有這個函式
        return 1.0


def _work_area() -> tuple[int, int, int, int]:
    """主螢幕扣掉工作列後的可用範圍（x, y, 寬, 高），單位是 pywebview 使用的邏輯像素。"""
    if sys.platform == "win32":
        try:
            import ctypes
            from ctypes import wintypes

            rect = wintypes.RECT()
            spi_getworkarea = 0x0030
            if ctypes.windll.user32.SystemParametersInfoW(spi_getworkarea, 0, ctypes.byref(rect), 0):
                scale = _primary_scale()
                return (int(rect.left / scale), int(rect.top / scale),
                        int((rect.right - rect.left) / scale), int((rect.bottom - rect.top) / scale))
        except Exception:  # noqa: BLE001 - 失敗時退回 pywebview 的資訊
            log.warning("無法取得主螢幕的工作區", exc_info=True)
    screen = webview.screens[0]
    return screen.x, screen.y, screen.width, screen.height - FALLBACK_TASKBAR_HEIGHT


def _on_any_screen(x: int, y: int, width: int, height: int) -> bool:
    """這個位置是不是還在某個螢幕上。螢幕配置變了（例如拔掉外接螢幕）時，記住的位置可能已經看不到。"""
    if sys.platform != "win32":
        return True
    try:
        import ctypes
        from ctypes import wintypes

        scale = _primary_scale()
        center = wintypes.POINT(int((x + width / 2) * scale), int((y + height / 2) * scale))
        monitor_defaulttonull = 0
        return bool(ctypes.windll.user32.MonitorFromPoint(center, monitor_defaulttonull))
    except Exception:  # noqa: BLE001
        return True


def app_icon() -> str | None:
    """視窗標題列與工作列用的圖示。Windows 要 .ico 格式，所以從 ui/assets/logo.png 轉一份放在使用者資料夾。"""
    try:
        from PIL import Image

        source = paths.ui_dir() / "assets" / "logo.png"
        target = paths.app_dir() / "app.ico"
        if not target.exists() or target.stat().st_mtime < source.stat().st_mtime:
            Image.open(source).convert("RGBA").save(target, format="ICO", sizes=ICON_SIZES)
        return str(target)
    except Exception:  # noqa: BLE001 - 圖示只是外觀，失敗不影響功能
        log.warning("無法產生視窗圖示", exc_info=True)
        return None


def _hide_from_taskbar(window: Any) -> None:
    """隨手記是浮動小視窗，不該在工作列出現按鈕。pywebview 沒有這個選項，所以兩種做法都做：
    先請 WinForms 把視窗的 ShowInTaskbar 關掉，再把視窗樣式改成工具視窗（Alt+Tab 也不會出現）。"""
    if sys.platform != "win32":
        return
    try:
        from System import Action  # pythonnet，pywebview 在 Windows 上本來就會載入

        form = window.native

        def apply() -> None:
            visible = form.Visible
            form.ShowInTaskbar = False
            # 改這個屬性會讓 Windows 重新建立視窗，有時會順便把它顯示出來；原本沒顯示就再收起來。
            if not visible:
                form.Hide()

        form.Invoke(Action(apply))
    except Exception:  # noqa: BLE001 - 失敗時還有下面的做法
        log.warning("無法關閉 ShowInTaskbar", exc_info=True)
    try:
        import ctypes

        handle = int(window.native.Handle.ToInt64())
        user32 = ctypes.windll.user32
        get_style = getattr(user32, "GetWindowLongPtrW", user32.GetWindowLongW)
        set_style = getattr(user32, "SetWindowLongPtrW", user32.SetWindowLongW)
        style = get_style(handle, _GWL_EXSTYLE)
        set_style(handle, _GWL_EXSTYLE, (style | _WS_EX_TOOLWINDOW) & ~_WS_EX_APPWINDOW)
    except Exception:  # noqa: BLE001 - 失敗只是多一個工作列按鈕，不影響功能
        log.warning("無法把隨手記從工作列隱藏", exc_info=True)


def _show_without_focus(window: Any) -> bool:
    """顯示視窗但不搶走鍵盤焦點：提醒跳出來的時候，使用者可能正在別的程式裡打字。做不到就回傳 False。"""
    if sys.platform != "win32":
        return False
    try:
        import ctypes

        sw_shownoactivate = 4
        ctypes.windll.user32.ShowWindow(int(window.native.Handle.ToInt64()), sw_shownoactivate)
        return True
    except Exception:  # noqa: BLE001 - 失敗就用一般的顯示方式
        log.warning("無法不搶焦點地顯示提醒視窗", exc_info=True)
        return False


class WinUi:
    """core.Ui 的實作。"""

    def __init__(self) -> None:
        self.core: AppCore | None = None
        self._windows: dict[str, Any] = {}
        self._visible: dict[str, bool] = {}
        self._loaded: dict[str, threading.Event] = {}
        self._pending: dict[str, list[tuple[str, Any]]] = {}
        self._hotkey = HotkeyListener(self._on_hotkey)
        self._tray: Any = None
        self._quitting = False

    # ---- 建立 ----

    def create_windows(self, api: Api) -> None:
        assert self.core is not None
        ui = paths.ui_dir()
        x, y, width, height = _work_area()
        saved = self.core.settings

        def make(name: str, title: str, page: str, **options: Any) -> None:
            # 用 file:// 網址載入。只給檔案路徑的話 pywebview 會改用它內建的 HTTP 伺服器，
            # 那樣頁面就不能顯示筆記資料夾裡的圖片（瀏覽器不讓 http 頁面讀本機檔案）。
            window = webview.create_window(title, (ui / page).as_uri(), js_api=api, hidden=True, **options)
            self._windows[name] = window
            self._loaded[name] = threading.Event()
            self._pending[name] = []
            window.events.loaded += lambda: self._on_loaded(name)
            # 關閉按鈕只是把視窗收起來；真正結束要從系統匣選「結束 QuickNote」。
            window.events.closing += lambda: self._on_closing(name)

        sticky_width = min(max(saved.sticky_width or STICKY_WIDTH, STICKY_MIN_WIDTH), STICKY_MAX_WIDTH)
        sticky_height = min(max(saved.sticky_height or STICKY_HEIGHT, STICKY_MIN_HEIGHT), STICKY_MAX_HEIGHT)
        sticky_x, sticky_y = x + width - sticky_width - SCREEN_MARGIN, y + height - sticky_height - SCREEN_MARGIN
        if saved.sticky_x is not None and saved.sticky_y is not None and _on_any_screen(saved.sticky_x, saved.sticky_y, sticky_width, sticky_height):
            sticky_x, sticky_y = saved.sticky_x, saved.sticky_y
        make(WINDOW_STICKY, "QuickNote", "sticky.html", width=sticky_width, height=sticky_height, x=sticky_x, y=sticky_y,
             min_size=(STICKY_MIN_WIDTH, STICKY_MIN_HEIGHT), frameless=True, on_top=True, easy_drag=False, text_select=True)
        make(WINDOW_NOTEBOOK, "QuickNote 筆記本", "notebook.html", width=min(1120, width - 2 * SCREEN_MARGIN),
             height=min(760, height - 2 * SCREEN_MARGIN), min_size=(760, 480), text_select=True)
        make(WINDOW_SETTINGS, "QuickNote 設定", "settings.html", width=600, height=min(820, height - 2 * SCREEN_MARGIN),
             min_size=(480, 480), text_select=True)
        # 提醒視窗：固定出現在主螢幕右下角，蓋在其他視窗上面。
        make(WINDOW_ALERT, "QuickNote 提醒", "alert.html", width=ALERT_WIDTH, height=ALERT_HEIGHT,
             x=x + width - ALERT_WIDTH - SCREEN_MARGIN, y=y + height - ALERT_HEIGHT - SCREEN_MARGIN,
             frameless=True, on_top=True, easy_drag=False, resizable=False)

    def _on_loaded(self, name: str) -> None:
        self._loaded[name].set()
        for event, payload in self._pending.pop(name, []):
            self.emit(name, event, payload)
        self._pending[name] = []

    def _on_closing(self, name: str) -> bool:
        if self._quitting:
            return True
        self.hide(name)
        return False

    def after_start(self) -> None:
        """GUI 迴圈開始後執行（在背景執行緒）。"""
        _hide_from_taskbar(self._windows[WINDOW_STICKY])
        _hide_from_taskbar(self._windows[WINDOW_ALERT])
        try:
            self._start_tray()
        except Exception:  # noqa: BLE001 - 沒有系統匣圖示還是可以用熱鍵操作，不能因此整個起不來
            log.exception("系統匣圖示沒有建立成功")
        assert self.core is not None
        self.core.start()

    # ---- core.Ui ----

    def show(self, name: str) -> None:
        window = self._windows.get(name)
        if window is None:
            return
        self._visible[name] = True
        if name == WINDOW_ALERT and _show_without_focus(window):
            return
        window.show()
        try:
            window.restore()  # 被縮到工作列時要還原才看得到
        except Exception:  # noqa: BLE001 - 不是每個版本、每種視窗都支援，失敗就維持原狀
            pass

    def hide(self, name: str) -> None:
        window = self._windows.get(name)
        if window is None:
            return
        if name == WINDOW_STICKY:
            self._remember_sticky()
        self._visible[name] = False
        window.hide()

    def is_visible(self, name: str) -> bool:
        return bool(self._visible.get(name))

    def emit(self, name: str, event: str, payload: Any) -> None:
        window = self._windows.get(name)
        if window is None:
            return
        if not self._loaded[name].is_set():
            # 頁面還沒載入完：先記著，載入完再送（例如啟動後馬上要求整理）。
            self._pending[name].append((event, payload))
            return
        try:
            window.evaluate_js(f"window.__qn && window.__qn.emit({json.dumps(event)}, {json.dumps(payload, ensure_ascii=False)})")
        except Exception:  # noqa: BLE001 - 視窗正在關閉時會失敗，下一次事件再送
            log.debug("emit 失敗：%s %s", name, event, exc_info=True)

    def pick_folder(self, start: str) -> str | None:
        picked = self._windows[WINDOW_SETTINGS].create_file_dialog(webview.FileDialog.FOLDER, directory=start)
        return str(picked[0]) if picked else None

    def set_hotkey(self, hotkey: str) -> str | None:
        return self._hotkey.start(hotkey)

    def resize_sticky(self, width: int, height: int) -> None:
        """隨手記沒有標題列與邊框，大小由頁面右下角的把手拖曳決定。"""
        width = min(max(width, STICKY_MIN_WIDTH), STICKY_MAX_WIDTH)
        height = min(max(height, STICKY_MIN_HEIGHT), STICKY_MAX_HEIGHT)
        self._windows[WINDOW_STICKY].resize(width, height)

    def _remember_sticky(self) -> None:
        """收起隨手記之前記下它的位置與大小，下次在同一個地方出現。"""
        if not self._visible.get(WINDOW_STICKY) or self.core is None:
            return
        try:
            window = self._windows[WINDOW_STICKY]
            self.core.remember_sticky(int(window.x), int(window.y), int(window.width), int(window.height))
        except Exception:  # noqa: BLE001 - 讀不到位置就不記
            log.debug("無法記下隨手記的位置", exc_info=True)

    # ---- 熱鍵與系統匣 ----

    def _on_hotkey(self) -> None:
        if self.core is not None:
            self.core.toggle_sticky()

    def _start_tray(self) -> None:
        import pystray
        from PIL import Image

        core = self.core
        assert core is not None

        def sticky_label(_item: Any) -> str:
            return f"顯示或收起隨手記（{core.settings.hotkey}）" if core.settings.hotkey else "顯示或收起隨手記"

        menu = pystray.Menu(
            pystray.MenuItem(sticky_label, lambda: core.toggle_sticky(), default=True),
            pystray.MenuItem("開啟筆記本", lambda: core.open_notebook()),
            pystray.MenuItem("提醒", lambda: core.open_notebook({"type": "reminders"})),
            pystray.MenuItem("整理全部隨手記", lambda: core.open_notebook({"type": "organize", "scope": "all", "pageId": None})),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("開啟筆記資料夾", lambda: core.open_notes_folder()),
            pystray.MenuItem("設定", lambda: core.open_settings()),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("結束 QuickNote", lambda: self.quit()),
        )
        self._tray = pystray.Icon("QuickNote", Image.open(paths.ui_dir() / "assets" / "logo.png"), "QuickNote", menu)
        self._tray.run_detached()

    def quit(self) -> None:
        self._remember_sticky()
        self._quitting = True
        if self.core is not None:
            self.core.stop()
        self._hotkey.stop()
        if self._tray is not None:
            self._tray.stop()
        for window in list(self._windows.values()):
            try:
                window.destroy()
            except Exception:  # noqa: BLE001 - 視窗可能已經關了
                pass


def run(pending: list[dict]) -> None:
    """啟動 QuickNote。pending 是啟動參數要求的動作；之後再啟動的行程送來的動作也走同一條路。"""
    from . import singleinstance

    # 只有直接點在拖曳區本身才拖曳視窗，點在裡面的按鈕照常運作。
    webview.settings["DRAG_REGION_DIRECT_TARGET_ONLY"] = True
    ui = WinUi()
    core = AppCore(ui)
    ui.core = core
    ui.create_windows(Api(core))

    def handle(command: dict) -> None:
        action = command.get("action")
        if action == "settings":
            core.open_settings()
        elif action == "notebook":
            core.open_notebook()
        else:
            core.show_sticky()

    def after_start() -> None:
        ui.after_start()
        singleinstance.listen(handle)
        for command in pending:
            handle(command)

    # private_mode 關閉才能記住側邊欄收合等偏好。
    webview.start(after_start, private_mode=False, storage_path=str(paths.app_dir() / "webview"), icon=app_icon())
