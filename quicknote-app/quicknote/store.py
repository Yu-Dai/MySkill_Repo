"""資料層：全部是磁碟上的一般檔案。

<筆記資料夾>/
  pages.json                 隨手記的頁面（還沒整理的）
  assets/                    貼上的圖片
  notes/<分類>/<主題>.html    整理後的筆記（可直接用瀏覽器開）
  kb/<分類>/<主題>.md         給知識庫用的 Markdown，每次存檔自動同步
  archive/DATE.json          整理過的隨手記原文（永久留底）
  log.json                   整理紀錄
  undo.json                  最近一次整理的復原資料
  .history/                  每次覆寫前的備份
  .trash/                    最近刪除的筆記，保留 30 天
  _style/                    筆記檔案用的樣式（由程式寫入）
"""
from __future__ import annotations

import base64
import json
import random
import re
import shutil
import string
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

TRASH_KEEP_DAYS = 30
LOG_KEEP = 500
NAME_MAX_CHARS = 80
BODY_OPEN = "<!--qn:body-->"
BODY_CLOSE = "<!--/qn:body-->"
_FOLDERS = ("assets", "notes", "kb", "archive", ".history", ".trash", "_style")
_UID_CHARS = string.ascii_lowercase + string.digits
_IMAGE_DATA_URL = re.compile(r"^data:image/(png|jpeg|gif|webp|bmp);base64,(.+)$", re.DOTALL)
_META = re.compile(r'<meta name="qn:(\w+)" content="([^"]*)">', re.ASCII)
_NUMBERED_SUFFIX = re.compile(r"( \(\d+\))?\.html$")
_TRASH_ID = re.compile(r"^[\w-]+$", re.ASCII)


def date_str(when: datetime | None = None) -> str:
    return (when or datetime.now()).strftime("%Y-%m-%d")


def _stamp() -> str:
    return datetime.now().strftime("%Y%m%d-%H%M%S")


def _uid() -> str:
    return f"{_stamp()}-{''.join(random.choices(_UID_CHARS, k=4))}"


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def safe_name(text: Any) -> str:
    """把標題變成可以當檔名的字串（去掉 Windows 檔名不允許的字元）。"""
    name = re.sub(r'[\\/:*?"<>|\r\n\t]', " ", str(text or ""))
    name = re.sub(r"\s+", " ", name)
    name = re.sub(r"^[. ]+|[. ]+$", "", name)[:NAME_MAX_CHARS]
    return name or "未命名"


def esc_attr(text: Any) -> str:
    value = str(text if text is not None else "")
    value = value.replace("&", "&amp;").replace('"', "&quot;").replace("<", "&lt;").replace(">", "&gt;")
    return re.sub(r"\r?\n", " ", value)


def _unesc(text: str) -> str:
    return text.replace("&quot;", '"').replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")


def html_to_text(html: Any) -> str:
    text = re.sub(r"<[^>]+>", " ", str(html or "")).replace("&nbsp;", " ")
    return re.sub(r"\s+", " ", _unesc(text)).strip()


def format_note_file(meta: dict[str, Any], body: str) -> str:
    def tag(name: str, value: Any) -> str:
        return f'<meta name="qn:{name}" content="{esc_attr(value)}">'

    title = esc_attr(meta["title"])
    return "\n".join([
        "<!DOCTYPE html>",
        '<html lang="zh-Hant">',
        "<head>",
        '<meta charset="utf-8">',
        f"<title>{title}</title>",
        tag("title", meta["title"]),
        tag("category", meta["category"]),
        tag("tags", ",".join(meta.get("tags") or [])),
        tag("summary", meta.get("summary", "")),
        tag("updated", meta.get("updated", "")),
        '<link rel="stylesheet" href="../../_style/sam-brand.css">',
        '<link rel="stylesheet" href="../../_style/note.css">',
        "</head>",
        '<body class="note-file">',
        '<article class="note">',
        f"<h1>{title}</h1>",
        BODY_OPEN,
        str(body or "").strip(),
        BODY_CLOSE,
        "</article>",
        "</body>",
        "</html>",
        "",
    ])


def parse_note_file(raw: str) -> dict[str, Any]:
    meta: dict[str, Any] = {name: _unesc(value) for name, value in _META.findall(raw)}
    meta["tags"] = [tag.strip() for tag in meta.get("tags", "").split(",") if tag.strip()]
    start = raw.find(BODY_OPEN)
    end = raw.rfind(BODY_CLOSE)
    html = raw[start + len(BODY_OPEN):end].strip() if 0 <= start < end else ""
    return {"meta": meta, "html": html}


def _has_content(page: dict[str, Any]) -> bool:
    return bool(page["text"].strip() or page["images"])


class Store:
    def __init__(self, root: Path, style_from: Path | None = None) -> None:
        """style_from 是介面資料夾（ui/）；有給就把樣式複製一份到筆記資料夾。"""
        self.root = Path(root).resolve()
        for folder in _FOLDERS:
            (self.root / folder).mkdir(parents=True, exist_ok=True)
        if style_from is not None:
            self._install_style(style_from)

    def _install_style(self, ui: Path) -> None:
        """讓 notes/ 裡的 HTML 檔單獨用瀏覽器開也有樣式。"""
        try:
            shutil.copyfile(ui / "assets" / "sam-brand.css", self.path("_style", "sam-brand.css"))
            shutil.copyfile(ui / "note.css", self.path("_style", "note.css"))
            self.path("_style", "fonts").mkdir(exist_ok=True)
            for font in (ui / "assets" / "fonts").iterdir():
                shutil.copyfile(font, self.path("_style", "fonts", font.name))
        except OSError:
            pass  # 樣式複製失敗不影響筆記本身

    def path(self, *parts: str) -> Path:
        return self.root.joinpath(*parts)

    @staticmethod
    def _read_json(file: Path, fallback: Any) -> Any:
        try:
            return json.loads(file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return fallback

    @staticmethod
    def _write(file: Path, content: str) -> None:
        """先寫到暫存檔再換名，寫到一半當機也不會留下半個檔案。一律用 \\n 換行。"""
        file.parent.mkdir(parents=True, exist_ok=True)
        temp = file.with_name(file.name + ".tmp")
        temp.write_bytes(content.encode("utf-8"))
        temp.replace(file)

    def _write_json(self, file: Path, data: Any, indent: int | None = 2) -> None:
        self._write(file, json.dumps(data, ensure_ascii=False, indent=indent))

    def resolve_note(self, rel: Any) -> Path:
        """只允許存取 notes/ 內的 .html。"""
        target = (self.root / str(rel)).resolve()
        if self.path("notes") not in target.parents or target.suffix != ".html":
            raise ValueError(f"不允許的路徑：{rel}")
        return target

    def kb_path(self, rel: str) -> Path:
        inner = re.sub(r"^notes[\\/]", "", rel)
        return self.path("kb", re.sub(r"\.html$", ".md", inner))

    def asset_path(self, name: str) -> Path:
        return self.path("assets", Path(str(name)).name)

    # ---------- 隨手記頁面 ----------

    def list_pages(self) -> list[dict[str, Any]]:
        pages = self._read_json(self.path("pages.json"), [])
        if not isinstance(pages, list) or not pages:
            pages = [{"id": _uid(), "text": "", "images": [], "updated": _now_iso()}]
            self._save_pages(pages)
        return pages

    def _save_pages(self, pages: list[dict[str, Any]]) -> None:
        self._write_json(self.path("pages.json"), pages)

    def add_page(self) -> dict[str, Any]:
        pages = self.list_pages()
        # 已經有空白頁就直接用它，避免空白頁越積越多。
        for page in pages:
            if not _has_content(page):
                return page
        page = {"id": _uid(), "text": "", "images": [], "updated": _now_iso()}
        pages.append(page)
        self._save_pages(pages)
        return page

    def update_page(self, page_id: str, text: Any) -> dict[str, Any] | None:
        pages = self.list_pages()
        page = next((item for item in pages if item["id"] == page_id), None)
        if page is None:
            return None
        page["text"] = str(text if text is not None else "")
        page["updated"] = _now_iso()
        self._save_pages(pages)
        return page

    def add_asset(self, data_url: Any) -> str | None:
        """把貼上的圖片存進 assets/，回傳檔名；不是圖片就回傳 None。"""
        match = _IMAGE_DATA_URL.match(str(data_url or ""))
        if not match:
            return None
        try:
            data = base64.b64decode(match.group(2))
        except ValueError:
            return None
        name = f"{_uid()}.{'jpg' if match.group(1) == 'jpeg' else match.group(1)}"
        self.path("assets", name).write_bytes(data)
        return name

    def add_images(self, page_id: str, data_urls: list[str] | None) -> dict[str, Any] | None:
        pages = self.list_pages()
        page = next((item for item in pages if item["id"] == page_id), None)
        if page is None:
            return None
        for data_url in data_urls or []:
            name = self.add_asset(data_url)
            if name:
                page["images"].append(name)
        page["updated"] = _now_iso()
        self._save_pages(pages)
        return page

    def remove_image(self, page_id: str, file: str) -> dict[str, Any] | None:
        pages = self.list_pages()
        page = next((item for item in pages if item["id"] == page_id), None)
        if page is None or file not in page["images"]:
            return page
        page["images"] = [name for name in page["images"] if name != file]
        self.asset_path(file).unlink(missing_ok=True)
        self._save_pages(pages)
        return page

    def delete_page(self, page_id: str) -> None:
        pages = self.list_pages()
        page = next((item for item in pages if item["id"] == page_id), None)
        if page is None:
            return
        for name in page["images"]:
            self.asset_path(name).unlink(missing_ok=True)
        self._save_pages([item for item in pages if item["id"] != page_id])
        self.list_pages()  # 確保至少留一頁

    # ---------- 筆記 ----------

    def list_notes(self) -> list[dict[str, Any]]:
        notes = []
        for category in self.path("notes").iterdir():
            if not category.is_dir():
                continue
            for file in category.glob("*.html"):
                meta = parse_note_file(file.read_text(encoding="utf-8"))["meta"]
                notes.append({
                    "rel": f"notes/{category.name}/{file.name}",
                    "title": meta.get("title") or file.stem,
                    "category": meta.get("category") or category.name,
                    "tags": meta["tags"],
                    "summary": meta.get("summary", ""),
                    "updated": meta.get("updated", ""),
                })
        return sorted(notes, key=lambda note: (note["category"].casefold(), note["title"].casefold()))

    def find_note(self, title: Any) -> dict[str, Any] | None:
        wanted = str(title or "").strip().lower()
        return next((note for note in self.list_notes() if note["title"].strip().lower() == wanted), None)

    def read_note(self, rel: str) -> dict[str, Any]:
        return {"rel": rel, **parse_note_file(self.resolve_note(rel).read_text(encoding="utf-8"))}

    def _backup(self, rel: str) -> None:
        source = self.resolve_note(rel)
        if source.exists():
            flat = re.sub(r"[\\/]", "__", rel)
            shutil.copyfile(source, self.path(".history", f"{_stamp()}__{flat}"))

    def write_note(self, note: dict[str, Any]) -> str:
        """新增或覆寫。標題或分類改了就搬檔案。回傳新的相對路徑。"""
        rel = note.get("rel") or None
        title = str(note.get("title") or "").strip() or "未命名"
        category = str(note.get("category") or "").strip() or "未分類"
        tags = [str(tag) for tag in note.get("tags") or []]
        summary = str(note.get("summary") or "")
        html = str(note.get("html") or "")
        wanted = f"notes/{safe_name(category)}/{safe_name(title)}"
        target = rel
        if not rel or _NUMBERED_SUFFIX.sub("", rel) != wanted:
            target = f"{wanted}.html"
            number = 2
            while self.path(target).exists() and target != rel:
                target = f"{wanted} ({number}).html"
                number += 1
        if rel:
            self._backup(rel)
        meta = {"title": title, "category": category, "tags": tags, "summary": summary, "updated": date_str()}
        self._write(self.resolve_note(target), format_note_file(meta, html))
        if rel and rel != target:
            self._remove_files(rel)
        one_line_summary = re.sub(r"\r?\n", " ", summary)
        front = ["---", f"title: {title}", f"category: {category}", f"tags: [{', '.join(tags)}]", f"updated: {date_str()}",
                 f"summary: {one_line_summary}", "---", "", f"# {title}", "", str(note.get("md") or html_to_text(html)).strip(), ""]
        self._write(self.kb_path(target), "\n".join(front))
        return target

    def _remove_files(self, rel: str) -> None:
        for file in (self.resolve_note(rel), self.kb_path(rel)):
            file.unlink(missing_ok=True)
            try:
                file.parent.rmdir()  # 分類資料夾空了就一起拿掉；還有東西時會失敗，不用管
            except OSError:
                pass

    def kb_body(self, rel: str) -> str | None:
        """知識庫 Markdown 的內文（去掉開頭的資料欄位與標題）。"""
        try:
            text = self.kb_path(rel).read_text(encoding="utf-8")
        except OSError:
            return None
        text = re.sub(r"^---\n.*?\n---\n+", "", text, count=1, flags=re.DOTALL)
        return re.sub(r"^# .*\n+", "", text, count=1)

    def relocate(self, rel: str, title: str | None = None, category: str | None = None) -> str:
        """改名或換分類：內容不動，只搬位置。"""
        note = self.read_note(rel)
        meta = note["meta"]
        return self.write_note({"rel": rel, "title": title or meta.get("title"), "category": category or meta.get("category"),
                                "tags": meta["tags"], "summary": meta.get("summary", ""), "html": note["html"], "md": self.kb_body(rel)})

    def rename_category(self, old: str, new: Any) -> None:
        new = str(new or "").strip()
        if not new or new == old:
            return
        for note in [item for item in self.list_notes() if item["category"] == old]:
            self.relocate(note["rel"], category=new)

    def delete_note(self, rel: str) -> None:
        """刪除：搬到 .trash/，30 天內可以還原。"""
        note = self.read_note(rel)
        trash_id = _uid()
        entry = {"id": trash_id, "deletedAt": _now_iso(), "meta": note["meta"], "html": note["html"], "md": self.kb_body(rel)}
        self._write_json(self.path(".trash", f"{trash_id}.json"), entry, indent=None)
        self._remove_files(rel)

    def list_trash(self) -> list[dict[str, Any]]:
        entries = []
        now = datetime.now(timezone.utc)
        for file in self.path(".trash").glob("*.json"):
            entry = self._read_json(file, None)
            if not isinstance(entry, dict):
                continue
            try:
                age = now - datetime.fromisoformat(entry["deletedAt"].replace("Z", "+00:00"))
            except (KeyError, ValueError, AttributeError):
                continue
            if age.days >= TRASH_KEEP_DAYS:
                file.unlink(missing_ok=True)
            else:
                entries.append({"id": entry["id"], "title": entry["meta"].get("title", ""), "category": entry["meta"].get("category", ""), "deletedAt": entry["deletedAt"]})
        return sorted(entries, key=lambda item: item["deletedAt"], reverse=True)

    def _trash_file(self, trash_id: Any) -> Path:
        if not _TRASH_ID.match(str(trash_id)):
            raise ValueError(f"不允許的項目：{trash_id}")
        return self.path(".trash", f"{trash_id}.json")

    def restore_trash(self, trash_id: str) -> str:
        entry = self._read_json(self._trash_file(trash_id), None)
        if not isinstance(entry, dict):
            raise ValueError("這份筆記已經不在「最近刪除」裡。")
        meta = entry["meta"]
        title = meta.get("title", "")
        number = 2
        while self.find_note(title):
            title = f"{meta.get('title', '')} ({number})"
            number += 1
        rel = self.write_note({"title": title, "category": meta.get("category"), "tags": meta.get("tags"), "summary": meta.get("summary"),
                               "html": entry.get("html"), "md": entry.get("md")})
        self._trash_file(trash_id).unlink(missing_ok=True)
        return rel

    def purge_trash(self, trash_id: str) -> None:
        self._trash_file(trash_id).unlink(missing_ok=True)

    def search(self, query: Any) -> list[dict[str, Any]]:
        query = str(query or "").strip().lower()
        if not query:
            return []
        found = []
        for note in self.list_notes():
            text = html_to_text(self.read_note(note["rel"])["html"])
            index = text.lower().find(query)
            if index < 0 and query not in note["title"].lower():
                continue
            found.append({**note, "snippet": "" if index < 0 else text[max(0, index - 24):index + 56]})
        return found

    # ---------- 整理：寫入、紀錄、復原 ----------

    def commit(self, items: list[dict[str, Any]], page_ids: list[str]) -> list[dict[str, str]]:
        """把整理結果寫進筆記，清掉整理過的隨手記頁面（原文留在 archive/），並記下復原需要的資料。"""
        ids = set(page_ids or [])
        pages = self.list_pages()
        done = [page for page in pages if page["id"] in ids]
        at = _now_iso()
        undo: dict[str, Any] = {"at": at, "pages": done, "notes": []}
        log = self._read_json(self.path("log.json"), [])
        saved = []
        for item in items:
            rel = item.get("rel") or None
            previous = previous_md = None
            if rel and self.resolve_note(rel).exists():
                previous = self.resolve_note(rel).read_text(encoding="utf-8")
                if self.kb_path(rel).exists():
                    previous_md = self.kb_path(rel).read_text(encoding="utf-8")
            new_rel = self.write_note(item)
            undo["notes"].append({"rel": new_rel, "prevRel": rel if previous is not None else None, "prev": previous, "prevMd": previous_md})
            log.insert(0, {"at": at, "rel": new_rel, "title": item.get("title", ""), "digest": item.get("digest") or "", "isNew": previous is None})
            saved.append({"rel": new_rel, "title": item.get("title", "")})
        if done:
            archive = self.path("archive", f"{date_str()}.json")
            self._write_json(archive, self._read_json(archive, []) + [{**page, "organizedAt": at} for page in done])
        self._save_pages([page for page in pages if page["id"] not in ids])
        self.list_pages()
        self._write_json(self.path("log.json"), log[:LOG_KEEP])
        self._write_json(self.path("undo.json"), undo, indent=None)
        return saved

    def can_undo(self) -> bool:
        return self.path("undo.json").exists()

    def undo(self) -> bool:
        undo = self._read_json(self.path("undo.json"), None)
        if not isinstance(undo, dict):
            return False
        for note in undo["notes"]:
            self._backup(note["rel"])
            self._remove_files(note["rel"])
            if note["prev"] is not None:
                self._write(self.resolve_note(note["prevRel"]), note["prev"])
                if note["prevMd"] is not None:
                    self._write(self.kb_path(note["prevRel"]), note["prevMd"])
        self._save_pages(undo["pages"] + [page for page in self.list_pages() if _has_content(page)])
        log = [entry for entry in self._read_json(self.path("log.json"), []) if entry.get("at") != undo["at"]]
        self._write_json(self.path("log.json"), log)
        self.path("undo.json").unlink(missing_ok=True)
        return True

    def list_log(self) -> list[dict[str, Any]]:
        return self._read_json(self.path("log.json"), [])
