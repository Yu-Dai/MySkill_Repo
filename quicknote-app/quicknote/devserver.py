"""開發用：不開 pywebview 視窗，改在一般瀏覽器裡使用 QuickNote 的介面。

    python -m quicknote.devserver        然後開 http://127.0.0.1:8766/sticky.html

資料、設定、模型連線都是真的，只有「視窗」換成瀏覽器分頁，
所以沒有系統匣、全域熱鍵，也不會自動顯示或隱藏視窗。任何作業系統都能用，適合開發介面與自動化測試。
只接受本機連線，而且沒有身分驗證，不要用在開發以外的場合。
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import queue
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from . import paths
from .bridge import Api
from .core import AppCore

DEFAULT_PORT = 8766
HEARTBEAT_SECONDS = 15
ASSET_PREFIX = "/data-assets/"


class BrowserUi:
    """core.Ui 的實作：事件送到已連線的瀏覽器分頁，顯示與隱藏只記錄狀態。"""

    def __init__(self) -> None:
        self.visible: set[str] = set()
        self._subscribers: dict[str, list[queue.Queue]] = {}
        self._lock = threading.Lock()

    def subscribe(self, name: str) -> queue.Queue:
        channel: queue.Queue = queue.Queue()
        with self._lock:
            self._subscribers.setdefault(name, []).append(channel)
        return channel

    def unsubscribe(self, name: str, channel: queue.Queue) -> None:
        with self._lock:
            if channel in self._subscribers.get(name, []):
                self._subscribers[name].remove(channel)

    def show(self, name: str) -> None:
        self.visible.add(name)

    def hide(self, name: str) -> None:
        self.visible.discard(name)

    def is_visible(self, name: str) -> bool:
        return name in self.visible

    def emit(self, name: str, event: str, payload: Any) -> None:
        with self._lock:
            channels = list(self._subscribers.get(name, []))
        for channel in channels:
            channel.put({"event": event, "payload": payload})

    def pick_folder(self, start: str) -> str | None:
        return None

    def set_hotkey(self, hotkey: str) -> str | None:
        return None

    def resize_sticky(self, width: int, height: int) -> None:
        return


def make_server(port: int) -> tuple[ThreadingHTTPServer, AppCore, BrowserUi]:
    ui = BrowserUi()
    core = AppCore(ui)
    api = Api(core)
    root = paths.ui_dir().resolve()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args: Any) -> None:
            return

        def _send(self, status: int, content_type: str, data: bytes) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def _json(self, status: int, body: Any) -> None:
            self._send(status, "application/json; charset=utf-8", json.dumps(body, ensure_ascii=False).encode("utf-8"))

        def do_POST(self) -> None:  # noqa: N802
            name = urllib.parse.urlparse(self.path).path.removeprefix("/api/")
            method = getattr(api, name, None) if name and not name.startswith("_") else None
            if not callable(method):
                self._json(404, {"ok": False, "error": f"沒有這個方法：{name}"})
                return
            try:
                args = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"[]")
                self._json(200, method(*args))
            except TypeError as err:
                self._json(400, {"ok": False, "error": f"參數不對：{err}"})

        def do_GET(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            path = urllib.parse.unquote(parsed.path)
            if path == "/events":
                self._events(urllib.parse.parse_qs(parsed.query).get("window", [""])[0])
                return
            if path.startswith(ASSET_PREFIX):
                # 筆記資料夾裡的圖片。瀏覽器分頁不能直接讀本機檔案，所以由這裡轉送。
                target = core.store.asset_path(path[len(ASSET_PREFIX):])
            else:
                target = (root / path.lstrip("/")).resolve()
                if root not in target.parents:
                    self.send_error(404)
                    return
            if not target.is_file():
                self.send_error(404)
                return
            self._send(200, mimetypes.guess_type(target.name)[0] or "application/octet-stream", target.read_bytes())

        def _events(self, name: str) -> None:
            channel = ui.subscribe(name)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            try:
                while True:
                    try:
                        message = channel.get(timeout=HEARTBEAT_SECONDS)
                        self.wfile.write(f"data: {json.dumps(message, ensure_ascii=False)}\n\n".encode("utf-8"))
                    except queue.Empty:
                        self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
            except OSError:
                pass
            finally:
                ui.unsubscribe(name, channel)

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    return server, core, ui


def main() -> int:
    parser = argparse.ArgumentParser(prog="quicknote.devserver", description="在瀏覽器裡使用 QuickNote 的介面（開發用）")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    args = parser.parse_args()
    server, core, _ = make_server(args.port)
    core.start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    print(f"QuickNote 開發伺服器已啟動\n  隨手記：{base}/sticky.html\n  筆記本：{base}/notebook.html\n  設定：{base}/settings.html\n  提醒視窗：{base}/alert.html\n按 Ctrl+C 結束", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
