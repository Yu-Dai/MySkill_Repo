"""使用者設定：讀寫 settings.json。金鑰加密後才寫入，也不會交給介面。

模型的欄位與 Deska 相同：URL 只填到 /v1、可以指定 API Key Header、
可以填 context length、max output tokens、沒有回應時的等待秒數。
"""
from __future__ import annotations

import json
from dataclasses import asdict, dataclass, fields
from pathlib import Path
from typing import Any

from . import paths, secretstore
from .hotkey import parse_hotkey

DEFAULT_HOTKEY = "Alt+`"
DEFAULT_REQUEST_TIMEOUT_SECONDS = 300
LEVEL_CUSTOM = 5
LEVEL_DEFAULT = 2
LEVELS = (1, 2, 3, 4, LEVEL_CUSTOM)


@dataclass
class Settings:
    # 模型
    base_url: str = ""
    model: str = ""
    api_key: str = ""
    api_key_header: str = ""
    context_length: int | None = None
    max_output_tokens: int | None = None
    supports_images: bool = True
    request_timeout_seconds: int | None = DEFAULT_REQUEST_TIMEOUT_SECONDS
    # 整理
    level: int = LEVEL_DEFAULT
    custom_prompt: str = ""
    skip_preview: bool = False
    # 隨手記與程式
    hotkey: str = DEFAULT_HOTKEY
    auto_launch: bool = False
    notes_dir: str = ""
    last_page: str = ""
    # 隨手記視窗的位置與大小。None 表示還沒動過，用預設的右下角。
    sticky_x: int | None = None
    sticky_y: int | None = None
    sticky_width: int | None = None
    sticky_height: int | None = None

    @property
    def is_configured(self) -> bool:
        return bool(self.base_url.strip() and self.model.strip())

    def notes_path(self) -> Path:
        return Path(self.notes_dir) if self.notes_dir.strip() else paths.default_notes_dir()


# 介面用的欄位名稱（左）對應設定檔的欄位名稱（右）。介面只能改這些。
UI_FIELDS = {
    "apiBase": "base_url", "model": "model", "apiKeyHeader": "api_key_header",
    "contextLength": "context_length", "maxOutputTokens": "max_output_tokens",
    "vision": "supports_images", "timeoutSeconds": "request_timeout_seconds",
    "level": "level", "customPrompt": "custom_prompt", "skipPreview": "skip_preview",
    "hotkey": "hotkey", "autoLaunch": "auto_launch", "dataDir": "notes_dir",
}
_POSITIVE_INT_FIELDS = ("context_length", "max_output_tokens", "request_timeout_seconds", "sticky_width", "sticky_height")
_COORDINATE_FIELDS = ("sticky_x", "sticky_y")


def _positive_int(value: Any) -> int | None:
    if value in (None, "") or isinstance(value, bool):
        return None
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def _fill(target: Settings, source: dict[str, Any]) -> None:
    """只接受已定義的欄位，型別不對的值略過，舊版或手改的檔案不會讓程式壞掉。"""
    for item in fields(target):
        if item.name not in source or item.name == "api_key":
            continue
        value = source[item.name]
        current = getattr(target, item.name)
        if item.name in _POSITIVE_INT_FIELDS:
            setattr(target, item.name, _positive_int(value))
        elif item.name in _COORDINATE_FIELDS:
            # 座標可以是負數（副螢幕在主螢幕左邊或上面）。
            setattr(target, item.name, value if isinstance(value, int) and not isinstance(value, bool) else None)
        elif isinstance(current, bool):
            if isinstance(value, bool):
                setattr(target, item.name, value)
        elif isinstance(current, int):
            if isinstance(value, int) and not isinstance(value, bool):
                setattr(target, item.name, value)
        elif isinstance(current, str):
            if isinstance(value, str):
                setattr(target, item.name, value)


def validate(settings: Settings) -> list[str]:
    """回傳問題清單，每一項都說明哪裡不對與怎麼修正。空清單代表可以儲存。"""
    problems: list[str] = []
    url = settings.base_url.strip()
    if url and not url.lower().startswith(("http://", "https://")):
        problems.append("模型 URL 要以 http:// 或 https:// 開頭")
    if url.rstrip("/").lower().endswith("/chat/completions"):
        problems.append("模型 URL 只填到 /v1 這一層，不要包含 /chat/completions")
    if not settings.request_timeout_seconds:
        problems.append("模型沒有回應的等待時間要填大於 0 的整數（秒）")
    limit, output = settings.context_length, settings.max_output_tokens
    if limit and output and output >= limit:
        problems.append("max output tokens 要小於 context length")
    if settings.level not in LEVELS:
        problems.append("整理程度不在可選的範圍內")
    if settings.hotkey:
        try:
            parse_hotkey(settings.hotkey)
        except ValueError as err:
            problems.append(str(err))
    return problems


def load(path: Path) -> Settings:
    settings = Settings()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return settings
    if not isinstance(raw, dict):
        return settings
    _fill(settings, raw)
    settings.api_key = secretstore.unprotect(str(raw.get("api_key_protected", "")))
    return settings


def save(path: Path, settings: Settings) -> None:
    data = asdict(settings)
    data["api_key_protected"] = secretstore.protect(data.pop("api_key"))
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temp.replace(path)


def public_dict(settings: Settings) -> dict[str, Any]:
    """給介面用：不含金鑰，只說有沒有設定過。"""
    data = {ui_name: getattr(settings, name) for ui_name, name in UI_FIELDS.items()}
    data["dataDir"] = str(settings.notes_path())
    data["hasApiKey"] = bool(settings.api_key)
    data["keyEncrypted"] = secretstore.IS_ENCRYPTED
    return data


def apply_update(settings: Settings, update: dict[str, Any]) -> Settings:
    """套用介面送來的修改，回傳新的設定物件。金鑰欄位留空代表沿用原本的金鑰。"""
    merged = Settings(**asdict(settings))
    _fill(merged, {UI_FIELDS[key]: value for key, value in update.items() if key in UI_FIELDS})
    new_key = update.get("apiKey", "")
    if update.get("clearApiKey") is True:
        merged.api_key = ""
    elif isinstance(new_key, str) and new_key.strip():
        merged.api_key = new_key.strip()
    merged.base_url = merged.base_url.strip().rstrip("/")
    merged.model = merged.model.strip()
    merged.api_key_header = merged.api_key_header.strip()
    merged.hotkey = merged.hotkey.strip()
    merged.notes_dir = merged.notes_dir.strip()
    return merged
