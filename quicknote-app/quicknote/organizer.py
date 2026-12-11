"""AI 整理流程。

兩階段，讓中小型模型也穩定：
  1. 分派（route）：隨手記的內容各自歸到哪個主題，一頁可以拆成多個主題；順便找出有明確日期的日程與待辦（提醒）。輸出 JSON。
  2. 合併（merge）：逐主題把新內容併入現有筆記。輸出受限的 HTML 片段。
模型不一定可靠，所以程式端另外把關：原文不可漏、圖片不可漏、舊筆記不可縮水。
提醒只是建議：模型列出來的要等使用者在預覽時確認才會加入，這裡不寫入任何東西。

隨手記送進來的文字（page["text"]）是 Markdown 寫法，圖片所在的位置是一行 [圖片: 檔名]。

要調整 AI 的行為，改這個檔案裡的提示詞。
"""
from __future__ import annotations

import base64
import json
import re
from datetime import datetime, timedelta
from typing import Any, Callable

from . import modelclient
from .modelclient import ModelError
from .settings import LEVEL_CUSTOM, LEVEL_DEFAULT, Settings
from .store import DUE_FORMAT, Store, date_str, esc_attr, html_to_text

IMG_PREFIX = "../../assets/"  # notes/<分類>/<主題>.html 相對於 assets/
# 現有筆記超過這個字數就不讓模型重寫，只附加新段落。有填 context length 或 max output tokens 時會再依它們縮小。
REWRITE_LIMIT_CHARS = 8000
REWRITE_CONTEXT_SHARE = 0.3  # 現有筆記最多佔 context length 的比例（一個字約當一個 token 估算）
REWRITE_OUTPUT_SHARE = 0.6  # 合併後整份筆記要從輸出吐回來，最多佔 max output tokens 的比例
SHRINK_RATIO = 0.7  # 合併結果比舊筆記短這麼多，就當成模型漏了內容
MAX_IMAGES_PER_REQUEST = 12
MAX_TAGS_PER_GROUP = 6
MAX_TAGS_PER_NOTE = 8
FALLBACK_TITLE_CHARS = 24
ERROR_PREVIEW_CHARS = 160
DEFAULT_REMINDER_TIME = "09:00"  # 原文只有日期、沒寫時間時用這個時間提醒
MAX_REMINDERS_PER_GROUP = 20
REMINDER_MAX_YEARS_AHEAD = 5  # 日期離現在太遠多半是模型算錯
FIGURE_SIZES = ("s", "m", "l")
WEEKDAYS = "一二三四五六日"

LEVEL_RULES = {
    1: "【整理程度：只排版歸類】使用者寫的每一個字都必須原樣保留：不改寫、不修錯字、不刪減、不增加任何內容。你只能決定每句話放在哪個小節、用哪種元件呈現，以及替小節取標題。",
    2: "【整理程度：修正語句】可以修正錯字、標點與不通順的句子，補上省略的主詞讓句子完整。不可刪減資訊、不可濃縮、不可加入原文沒有的資訊。",
    3: "【整理程度：濃縮改寫】可以合併重複內容、精簡語句、重新組織段落。所有事實（數字、名稱、指令、路徑、日期、人名）必須保留。可以用結論框標出重點，但只能是原文已經有的結論。不可加入原文沒有的資訊或建議。",
    4: '【整理程度：可自行補充】可以濃縮改寫（所有事實必須保留），另外可以補充你確定的相關背景或說明。你補充的內容必須全部放在 <aside class="callout ai"> 裡，不可混進其他段落。',
}

ROUTE_SYSTEM = """你是筆記歸檔助手。使用者工作時在便利貼上隨手記東西，你要判斷每一頁的內容該歸到哪個「主題筆記」。

規則：
1. 優先歸入「現有主題」，title 必須一字不差照抄。確實無關才建立新主題。
2. 主題是一個專案、系統、工具、議題或會議系列。不要用日期當主題。
3. 一頁通常是一個主題。只有當一頁明顯寫了互不相干的事，才把它拆到不同主題。
4. 不同頁寫的是同一件事，就歸到同一個主題。
5. text 必須是從原文逐字複製的片段，不可改寫。每一頁的每一行都要出現在某個主題裡。
6. category 盡量沿用現有分類，分類數量保持精簡。
7. summary 是這份主題筆記在講什麼的一句話；digest 是這次新增了什麼的一句話。只描述事實。
8. 原文裡單獨一行的 [圖片: 檔名] 代表那個位置有一張圖片。複製原文時連這一行一起複製，圖片要跟著它旁邊的文字歸到同一個主題；images 列出這個主題用到的圖片檔名。
9. reminders 列出原文裡「有明確日期」的日程、會議、截止日與待辦：
   - date 寫成 YYYY-MM-DD。「明天」「下週三」「月底」這類相對日期，依該頁的記錄日期換算。
   - time 是 24 小時制的 HH:MM；原文沒寫幾點就填空字串，不要自己猜。
   - title 用一句話寫要做什麼或是什麼事；text 是對應的原文片段。
   - 沒有明確日期的事（例如「有空再看」「之後要問」「盡快」）不要列。已經發生過的事不要列。
   - 沒有就給空陣列。不確定就不要列。
10. 使用繁體中文。

只輸出 JSON，不要任何其他文字：
{"groups":[{"title":"主題名稱","category":"分類","tags":["標籤"],"summary":"…","digest":"…","items":[{"page":"頁面 id","text":"原文片段"}],"images":["圖片檔名"],"reminders":[{"title":"要做的事","date":"YYYY-MM-DD","time":"HH:MM","text":"原文片段"}]}]}"""

MERGE_SYSTEM = """你是筆記整理員，負責把使用者的隨手記整理成筆記。你不是顧問，不要給建議。

輸出格式：
- 只輸出筆記內文的 HTML 片段。不要開場白、結語、說明，不要 Markdown，不要 ``` 包裹。
- 只能使用這些標籤：<h2> <h3> <p> <ul> <ol> <li> <table> <thead> <tbody> <tr> <th> <td> <pre> <code> <strong> <mark> <a href> <figure> <img> <figcaption> <details> <summary> <aside>
- 待辦清單：<ul class="todo"><li>未完成</li><li class="done">已完成</li></ul>
- 重點框：<aside class="callout"><p>提示</p></aside>、<aside class="callout warn"><p>注意</p></aside>、<aside class="callout key"><p>結論</p></aside>
- 不要輸出 <h1>、<html>、<body>、<style>、<script>，不要寫 style 屬性。
- 用 <h2> 分小節。指令、路徑、程式碼用 <code> 或 <pre><code>。成對的資料用表格。

內容規則：
- 數字、名稱、指令、路徑、網址、程式碼、錯誤訊息必須原樣保留。
- 圖片：隨手記裡的 <figure> 標籤是使用者貼圖的位置，原樣保留在它旁邊的內容附近；另外列出的 <figure> 放進相關段落。每一張都要出現，不可修改 src 與 class。
- 隨手記可能用了 Markdown 寫法，要轉成對應的標籤：==文字== 是使用者畫的重點，用 <mark>；**文字** 用 <strong>；「- [ ]」「- [x]」是待辦清單；| 分隔的是表格；``` 包住的是程式碼。
- 看不懂或無法判斷意思的內容，原文照抄放到最後的 <h2>未整理</h2> 小節，不要猜。
- 使用原文的語言，專有名詞維持原樣。"""

_FENCE = re.compile(r"^```[a-z]*\s*\n(.*?)\n```\s*$", re.DOTALL | re.IGNORECASE)
_BLOCK_TAG = re.compile(r"<(p|h2|h3|ul|ol|table|pre|aside|figure)\b", re.IGNORECASE)
_H1 = re.compile(r"<h1[^>]*>.*?</h1>", re.DOTALL | re.IGNORECASE)
_H2 = re.compile(r"<h2[^>]*>.*?</h2>", re.DOTALL)
_ASSET = re.compile(r'assets/([\w.-]+)"', re.ASCII)
_MD_HEADING = re.compile(r"^(#{1,6})\s+(.*)$")
_MD_ITEM = re.compile(r"^\s*([-*]|\d+\.)\s+(.*)$")
_MD_TODO = re.compile(r"^\s*[-*]\s+\[( |x|X)\]\s+(.*)$")
_MD_TABLE_ROW = re.compile(r"^\s*\|(.+)\|\s*$")
_MD_TABLE_RULE = re.compile(r"^\s*\|[\s:|-]+\|\s*$")
_MD_FENCE = re.compile(r"^\s*```")
_IMAGE_MARK = re.compile(r"\[圖片: ([\w.-]+)\]")
_IMAGE_MARK_LINE = re.compile(r"^\s*\[圖片: ([\w.-]+)\]\s*$")
_FIGURE_SIZE = re.compile(r'<figure class="w-([sml])">\s*<img[^>]*assets/([\w.-]+)"', re.ASCII)
_TIME = re.compile(r"^([01]?\d|2[0-3]):([0-5]\d)$")
_IMAGE_TYPES = {"jpg": "jpeg"}

Progress = Callable[[dict[str, Any]], None]


def strip_fence(text: str) -> str:
    match = _FENCE.match(text.strip())
    return (match.group(1) if match else text).strip()


def parse_json(text: str) -> dict[str, Any]:
    text = modelclient.strip_think(text)
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        raise ModelError(f"AI 沒有回傳可用的結果，請再試一次。原始回應：{text[:ERROR_PREVIEW_CHARS]}")
    try:
        data = json.loads(text[start:end + 1])
    except ValueError as err:
        raise ModelError("AI 回傳的格式有誤，請再試一次。") from err
    return data if isinstance(data, dict) else {}


def _esc(text: Any) -> str:
    return str(text if text is not None else "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def markdown_to_html(markdown: str, figure: Callable[[str], str] | None = None) -> str:
    """Markdown → 筆記用的 HTML。兩個用途：模型沒照規定輸出 HTML 時的保底轉換；
    以及不採用模型結果時，把隨手記的原文直接放進筆記。figure 有給時，[圖片: 檔名] 那一行會換成圖片。"""
    out: list[str] = []
    open_list = ""  # 目前開著的清單：ul、ol、todo
    table: list[list[str]] = []
    code: list[str] | None = None

    def inline(text: str) -> str:
        text = re.sub(r"`([^`]+)`", r"<code>\1</code>", _esc(text))
        text = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", text)
        return re.sub(r"==([^=]+)==", r"<mark>\1</mark>", text)

    def close() -> None:
        nonlocal open_list, table
        if open_list:
            out.append("</ol>" if open_list == "ol" else "</ul>")
        open_list = ""
        if table:
            head, *rows = table
            cells = "".join(f"<th>{inline(cell)}</th>" for cell in head)
            body = "".join("<tr>" + "".join(f"<td>{inline(cell)}</td>" for cell in row) + "</tr>" for row in rows)
            out.append(f"<table><thead><tr>{cells}</tr></thead><tbody>{body}</tbody></table>")
        table = []

    def start_list(kind: str) -> None:
        nonlocal open_list
        if open_list != kind:
            close()
            out.append({"ul": "<ul>", "ol": "<ol>", "todo": '<ul class="todo">'}[kind])
            open_list = kind

    for line in re.split(r"\r?\n", markdown):
        if code is not None:
            if _MD_FENCE.match(line):
                out.append(f"<pre><code>{_esc(chr(10).join(code))}</code></pre>")
                code = None
            else:
                code.append(line)
            continue
        heading = _MD_HEADING.match(line)
        todo = _MD_TODO.match(line)
        item = _MD_ITEM.match(line)
        image = _IMAGE_MARK_LINE.match(line) if figure else None
        row = _MD_TABLE_ROW.match(line)
        if _MD_FENCE.match(line):
            close()
            code = []
        elif image:
            close()
            out.append(figure(image.group(1)))  # type: ignore[misc]
        elif row:
            if open_list:
                close()
            if not _MD_TABLE_RULE.match(line):
                table.append([cell.strip().replace("\\|", "|") for cell in re.split(r"(?<!\\)\|", row.group(1))])
        elif heading:
            close()
            tag = "h2" if len(heading.group(1)) <= 2 else "h3"  # noqa: PLR2004 - # 與 ## 都當小節
            out.append(f"<{tag}>{inline(heading.group(2))}</{tag}>")
        elif todo:
            start_list("todo")
            done = ' class="done"' if todo.group(1).lower() == "x" else ""
            out.append(f"<li{done}>{inline(todo.group(2))}</li>")
        elif item:
            start_list("ol" if item.group(1)[0].isdigit() else "ul")
            out.append(f"<li>{inline(item.group(2))}</li>")
        elif line.strip():
            close()
            out.append(f"<p>{inline(line.strip())}</p>")
        else:
            close()
    if code is not None:
        out.append(f"<pre><code>{_esc(chr(10).join(code))}</code></pre>")
    close()
    return "\n".join(out)


def _figure(file: str, size: str = "") -> str:
    box = f' class="w-{size}"' if size in FIGURE_SIZES else ""
    return f'<figure{box}><img src="{IMG_PREFIX}{esc_attr(file)}" alt=""></figure>'


def _norm(text: Any) -> str:
    return re.sub(r"\s+", "", str(text or ""))


def _images_in(html: str) -> list[str]:
    return _ASSET.findall(html or "")


def _strings(value: Any) -> list[str]:
    return [str(item) for item in value] if isinstance(value, list) else []


def _local_date(iso: Any) -> str:
    """頁面的更新時間（UTC）換成使用者電腦上的日期。"""
    try:
        return datetime.fromisoformat(str(iso).replace("Z", "+00:00")).astimezone().strftime("%Y-%m-%d")
    except ValueError:
        return date_str()


def _day_label(day: str) -> str:
    return f"{day}（星期{WEEKDAYS[datetime.strptime(day, '%Y-%m-%d').weekday()]}）"


def parse_reminders(raw: Any, now: datetime | None = None) -> list[dict[str, Any]]:
    """把模型列出的提醒整理成固定格式；日期讀不懂或離譜的直接丟掉。
    回傳的每一筆：title、due（當地時間）、source（原文）、timeGuessed（原文沒寫時間，用了預設時間）、past（時間已經過了）。"""
    now = now or datetime.now()
    found: list[dict[str, Any]] = []
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        title = re.sub(r"\s+", " ", str(item.get("title") or "")).strip()
        time_text = str(item.get("time") or "").strip()
        clock = _TIME.match(time_text)
        try:
            day = datetime.strptime(str(item.get("date") or "").strip(), "%Y-%m-%d")
        except ValueError:
            continue
        if not title or abs((day - now).days) > 366 * REMINDER_MAX_YEARS_AHEAD:
            continue
        hour, minute = (int(clock.group(1)), int(clock.group(2))) if clock else map(int, DEFAULT_REMINDER_TIME.split(":"))
        due = day.replace(hour=hour, minute=minute)
        # 只有日期的事項，當天都還算數；有寫時間的，過了就是過了。
        past = due < now if clock else due.date() < now.date()
        found.append({"title": title, "due": due.strftime(DUE_FORMAT), "source": str(item.get("text") or "").strip(),
                      "timeGuessed": not clock, "past": past})
    unique = {(item["title"], item["due"]): item for item in found}
    return list(unique.values())[:MAX_REMINDERS_PER_GROUP]


def rewrite_limit(settings: Settings) -> int:
    """現有筆記多長以內才交給模型重寫整份。"""
    limit = REWRITE_LIMIT_CHARS
    if settings.context_length:
        limit = min(limit, int(settings.context_length * REWRITE_CONTEXT_SHARE))
    if settings.max_output_tokens:
        limit = min(limit, int(settings.max_output_tokens * REWRITE_OUTPUT_SHARE))
    return limit


class Organizer:
    def __init__(self, store: Store, settings: Settings, chat: Callable[..., str] = modelclient.chat) -> None:
        self.store = store
        self.settings = settings
        self._chat = chat  # 測試時可以換成假的

    def chat(self, system: str, text: str, images: list[str] | None = None) -> str:
        content: Any = text
        if self.settings.supports_images and images:
            content = [{"type": "text", "text": text}]
            for name in images[:MAX_IMAGES_PER_REQUEST]:
                file = self.store.asset_path(name)
                if not file.exists():
                    continue
                kind = file.suffix.lstrip(".").lower()
                data = base64.b64encode(file.read_bytes()).decode("ascii")
                content.append({"type": "image_url", "image_url": {"url": f"data:image/{_IMAGE_TYPES.get(kind, kind)};base64,{data}"}})
        return self._chat(self.settings, [{"role": "system", "content": system}, {"role": "user", "content": content}])

    def route(self, pages: list[dict[str, Any]], notes: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """頁面 → 主題群組（每個群組帶著要併入的原文與圖片）。"""
        existing = "\n".join(f"- [{note['category']}] {note['title']}：{note['summary']}" for note in notes) or "（目前沒有任何主題）"
        blocks = []
        for page in pages:
            block = f"[頁面 id: {page['id']}]（記錄日期：{_day_label(_local_date(page.get('updated')))}）\n{page['text'].strip() or '（只有圖片）'}"
            if page["images"]:
                block += f"\n這一頁的圖片檔名：{'、'.join(page['images'])}"
            blocks.append(block)
        all_images = [name for page in pages for name in page["images"]]
        sizes = {name: size for page in pages for size, name in _FIGURE_SIZE.findall(page.get("html") or "")}
        task = f"今天是 {_day_label(date_str())}。\n\n# 現有主題\n{existing}\n\n# 便利貼頁面\n\n" + "\n\n=====\n\n".join(blocks)
        data = parse_json(self.chat(ROUTE_SYSTEM, task, all_images))

        page_ids = {page["id"] for page in pages}
        groups: list[dict[str, Any]] = []
        used_images: set[str] = set()
        for raw in data.get("groups") if isinstance(data.get("groups"), list) else []:
            if not isinstance(raw, dict):
                continue
            items = []
            for item in raw.get("items") if isinstance(raw.get("items"), list) else []:
                if isinstance(item, dict) and str(item.get("page")) in page_ids and str(item.get("text") or "").strip():
                    items.append({"page": str(item["page"]), "text": str(item["text"]).strip()})
            # 圖片跟著原文裡的記號走；模型另外列在 images 的也算。
            marked = [name for item in items for name in _IMAGE_MARK.findall(item["text"])]
            images = [name for name in [*marked, *_strings(raw.get("images"))] if name in all_images and name not in used_images]
            images = list(dict.fromkeys(images))
            if not raw.get("title") or (not items and not images):
                continue
            used_images.update(images)
            groups.append({
                "title": str(raw["title"]).strip(),
                "category": str(raw.get("category") or "未分類").strip(),
                "tags": _strings(raw.get("tags"))[:MAX_TAGS_PER_GROUP],
                "summary": str(raw.get("summary") or "").strip(),
                "digest": str(raw.get("digest") or "").strip(),
                "items": items,
                "images": images,
                "reminders": parse_reminders(raw.get("reminders")),
            })

        # 保險：每一頁的每一行、每一張圖都必須被分派到。漏掉的補進該頁所屬的主題。
        for page in pages:
            mine = [group for group in groups
                    if any(item["page"] == page["id"] for item in group["items"]) or any(name in page["images"] for name in group["images"])]
            covered = _norm("".join(item["text"] for group in mine for item in group["items"] if item["page"] == page["id"]))
            lost_lines = [line for line in re.split(r"\r?\n", page["text"]) if _norm(line) and _norm(line) not in covered]
            lost_images = [name for name in page["images"] if name not in used_images]
            if not lost_lines and not lost_images:
                continue
            if mine:
                home = mine[0]
            else:
                first_line = re.split(r"\r?\n", page["text"].strip())[0] if page["text"].strip() else ""
                home = {"title": (first_line or "未命名")[:FALLBACK_TITLE_CHARS], "category": "未分類", "tags": [], "summary": "", "digest": "", "items": [], "images": [], "reminders": []}
                groups.append(home)
            if lost_lines:
                home["items"].append({"page": page["id"], "text": "\n".join(lost_lines)})
            home["images"].extend(lost_images)
            used_images.update(lost_images)

        # 同名主題合併成一組
        merged: list[dict[str, Any]] = []
        for group in groups:
            same = next((item for item in merged if item["title"].lower() == group["title"].lower()), None)
            if same:
                same["items"].extend(group["items"])
                same["images"].extend(group["images"])
                same["reminders"].extend(group["reminders"])
            else:
                merged.append(group)
        for group in merged:
            group["sizes"] = {name: sizes[name] for name in group["images"] if name in sizes}
        return merged

    def merge(self, group: dict[str, Any], level: int = LEVEL_DEFAULT, custom: str = "") -> dict[str, Any]:
        """把一組新內容併入主題，回傳預覽用的結果（還沒寫入磁碟）。"""
        found = self.store.find_note(group["title"])
        old_html = self.store.read_note(found["rel"])["html"] if found else ""
        old_text = html_to_text(old_html)
        sizes = group.get("sizes") if isinstance(group.get("sizes"), dict) else {}
        images = set(group["images"])

        def figure(name: str) -> str:
            return _figure(name, str(sizes.get(name) or ""))

        source = "\n\n".join(item["text"] for item in group["items"])
        # 原文裡的圖片記號換成圖片標籤，模型才知道每張圖原本在哪句話旁邊。不屬於這一組的記號拿掉。
        raw = _IMAGE_MARK.sub(lambda mark: figure(mark.group(1)) if mark.group(1) in images else "", source)
        figures = [figure(name) for name in group["images"] if f"assets/{name}\"" not in raw]
        append_only = len(old_text) > rewrite_limit(self.settings)

        rule = f"【使用者指定的整理方式】\n{custom.strip()}" if level == LEVEL_CUSTOM and custom.strip() else LEVEL_RULES.get(level, LEVEL_RULES[LEVEL_DEFAULT])
        image_note = ""
        if figures:
            describe = "，並在 alt 填入一句描述圖片內容的話" if self.settings.supports_images else ""
            image_note = f"\n\n# 另外要放進筆記的圖片（原樣使用這些標籤{describe}）\n" + "\n".join(figures)
        title = group["title"]
        if not old_text:
            task = f"把下面的隨手記整理成主題「{title}」的筆記內文。\n\n# 隨手記\n{raw}{image_note}"
        elif append_only:
            heads = "、".join(html_to_text(head) for head in _H2.findall(old_html))
            task = f"主題「{title}」已有筆記（小節：{heads}）。只把下面的新隨手記整理成要附加的內容，不要重複輸出舊筆記。\n\n# 新隨手記\n{raw}{image_note}"
        else:
            task = (f"把「新隨手記」併入主題「{title}」的「現有筆記」，輸出合併後的完整筆記內文。現有筆記的內容與標籤必須全部保留、不要改寫；"
                    f"新內容放進相關的小節，沒有相關小節才新增。整理程度的規定只適用於新隨手記。\n\n# 現有筆記\n{old_html}\n\n# 新隨手記\n{raw}{image_note}")

        out = strip_fence(self.chat(f"{MERGE_SYSTEM}\n\n{rule}", task, group["images"]))
        if not _BLOCK_TAG.search(out):
            out = markdown_to_html(out)
        out = _H1.sub("", out).strip()

        fallback = False
        if not old_text:
            html = out
        elif append_only:
            html = f"{old_html}\n<h2>{date_str()} 新增</h2>\n{out}"
        elif len(html_to_text(out)) < len(old_text) * SHRINK_RATIO or any(name not in out for name in _images_in(old_html)):
            # 模型合併時疑似漏掉舊內容：不採用，保留舊筆記並把新內容原文附加。
            html = f"{old_html}\n<h2>{date_str()} 新增</h2>\n{markdown_to_html(source, figure)}"
            fallback = True
        else:
            html = out

        lost = [name for name in group["images"] if name not in html]
        if lost:
            html += "\n" + "\n".join(figure(name) for name in lost)
        # 圖片大小是使用者選的：模型可能漏掉 class，這裡補回去。
        for name, size in sizes.items():
            if size in FIGURE_SIZES and name in images:
                html = re.sub(r'<figure[^>]*>(\s*<img[^>]*assets/' + re.escape(name) + '")', rf'<figure class="w-{size}">\1', html)

        tags = list(dict.fromkeys([*(found["tags"] if found else []), *group["tags"]]))[:MAX_TAGS_PER_NOTE]
        return {
            "rel": found["rel"] if found else None,
            "title": found["title"] if found else title,
            "category": found["category"] if found else group["category"],
            "tags": tags,
            "summary": group["summary"] or (found["summary"] if found else ""),
            "digest": group["digest"],
            "isNew": not found,
            "html": html,
            "oldHtml": old_html,
            "fallback": fallback,
            "reminders": [dict(item) for item in group.get("reminders") or [] if isinstance(item, dict)],
            "group": group,
        }

    def run(self, pages: list[dict[str, Any]], level: int = LEVEL_DEFAULT, custom: str = "", on_progress: Progress | None = None) -> dict[str, Any]:
        progress = on_progress or (lambda _payload: None)
        pages = [page for page in pages if page["text"].strip() or page["images"]]
        if not pages:
            raise ModelError("沒有可以整理的內容。先在隨手記寫點東西。")
        progress({"message": f"正在看 {len(pages)} 頁隨手記該歸到哪裡"})
        groups = self.route(pages, self.store.list_notes())
        results = []
        for index, group in enumerate(groups, start=1):
            progress({"message": f"正在整理 {index}/{len(groups)}：{group['title']}"})
            results.append(self.merge(group, level, custom))
        return {"results": results, "pageIds": [page["id"] for page in pages]}
