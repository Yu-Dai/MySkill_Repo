"""資料層、模型連線、整理流程的測試。不需要網路與真的模型：python -m unittest discover -s tests -t ."""
from __future__ import annotations

import json
import os
import tempfile
import time
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest import mock

from quicknote import modelclient, settings as settings_module
from quicknote.htmlmd import html_to_markdown
from quicknote.modelclient import ModelError
from quicknote.organizer import Organizer, from_markers, parse_json, rewrite_limit, strip_fence, to_markers
from quicknote.settings import Settings
from quicknote.store import Store, format_note_file, image_md, md_to_text, parse_note_file, safe_name
from tests.fake_openai import FakeOpenAI

PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="


def write_page(store: Store, page_id: str, text: str, images: int = 0) -> list[str]:
    """照隨手記的做法存一頁：文字在前，圖片接在後面。回傳圖片檔名。"""
    names = [store.add_asset(PNG) for _ in range(images)]
    store.update_page(page_id, "\n\n".join([text, *(image_md(name) for name in names)]))
    return names


class StoreTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.temp.name) / "QuickNote")

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_pages(self) -> None:
        store = self.store
        first = store.list_pages()[0]
        self.assertIs(store.add_page()["id"] == first["id"], True, "已有空白頁時不再新增")
        write_page(store, first["id"], "vpn 連不上")
        second = store.add_page()
        self.assertNotEqual(second["id"], first["id"])
        self.assertIsNone(store.add_asset("data:text/plain;base64,AAAA"), "不是圖片的資料要略過")
        names = write_page(store, second["id"], "看圖", images=1)
        self.assertEqual(store.list_pages()[1]["images"], names, "圖片清單從內容裡算出來")
        self.assertTrue(store.asset_path(names[0]).exists())
        store.delete_page(first["id"])
        store.delete_page(second["id"])
        self.assertFalse(store.asset_path(names[0]).exists(), "刪掉頁面時圖片一起刪")
        self.assertEqual(len(store.list_pages()), 1, "至少留一頁")

    def test_old_pages_are_upgraded(self) -> None:
        store = self.store
        old = [
            {"id": "p1", "text": "第一段\n\n第二段", "images": ["a.png"], "updated": "2026-01-01T00:00:00.000Z"},
            {"id": "p2", "html": '<p>上</p><figure class="w-s"><img src="../../assets/b.png" alt=""></figure><p>下</p>',
             "text": "上\n\n[圖片: b.png]\n\n==下==", "images": ["b.png"], "updated": "2026-01-01T00:00:00.000Z"},
        ]
        store.path("pages.json").write_text(json.dumps(old), encoding="utf-8")
        first, second = store.list_pages()
        self.assertEqual(first["md"], "第一段\n\n第二段\n\n![](../../assets/a.png)", "最舊的格式：圖片接在文字後面")
        self.assertEqual(second["md"], "上\n\n![](../../assets/b.png)\n\n==下==", "0.5 的格式：圖片留在原本的位置")
        self.assertEqual((second["images"], "html" in second, "text" in second), (["b.png"], False, False))
        self.assertEqual(store.list_pages(), [first, second], "轉過一次就不再轉")

    def test_sweep_assets_keeps_anything_referenced(self) -> None:
        store = self.store
        used, orphan, fresh = (store.add_asset(PNG) for _ in range(3))
        old = time.time() - 3 * 86400
        for name in (used, orphan):
            os.utime(store.asset_path(name), (old, old))
        store.write_note({"title": "有圖", "category": "A", "md": image_md(used)})
        self.assertEqual(store.sweep_assets(), 1)
        self.assertEqual((store.asset_path(used).exists(), store.asset_path(orphan).exists(), store.asset_path(fresh).exists()), (True, False, True),
                         "有用到的留著；剛貼上的就算還沒用到也留著（可能只是還沒存檔）")

    def test_reminders(self) -> None:
        store = self.store
        with self.assertRaises(ValueError):
            store.add_reminder({"title": "沒時間", "due": "明天"})
        with self.assertRaises(ValueError):
            store.add_reminder({"title": " ", "due": "2026-12-15T15:00"})
        later = store.add_reminder({"title": "交報告", "due": "2026-12-20T09:00"})
        soon = store.add_reminder({"title": "開會", "due": "2026-12-15T15:00", "rel": "notes/A/x.md"})
        self.assertEqual([item["title"] for item in store.list_reminders()], ["開會", "交報告"], "依時間排序")
        self.assertEqual(store.alerts(datetime(2026, 12, 15, 14, 59)), [])
        self.assertEqual([item["id"] for item in store.alerts(datetime(2026, 12, 15, 15, 0))], [soon["id"]])
        store.snooze_reminder(soon["id"], datetime(2026, 12, 15, 16, 0))
        self.assertEqual(store.alerts(datetime(2026, 12, 15, 15, 30)), [], "延後之後先不提醒")
        self.assertEqual(len(store.alerts(datetime(2026, 12, 15, 16, 0))), 1)
        self.assertEqual(store.list_reminders()[0]["due"], "2026-12-15T15:00", "延後不改原本的時間")
        store.update_reminder(soon["id"], {"done": True})
        self.assertEqual(store.alerts(datetime(2026, 12, 31, 0, 0)), [store.list_reminders()[1]], "完成的不再提醒")
        store.update_reminder(later["id"], {"due": "2026-12-25T10:00", "title": "交 Q1 報告"})
        self.assertEqual((store.list_reminders()[1]["alertAt"], store.list_reminders()[1]["title"]), ("2026-12-25T10:00", "交 Q1 報告"))
        store.delete_reminder(later["id"])
        self.assertEqual(len(store.list_reminders()), 1)

    def test_note_file_round_trip(self) -> None:
        store = self.store
        rel = store.write_note({"title": 'A "引號" <b>', "category": "IT/環境", "tags": ["x", "y"], "summary": "第一行\n第二行", "md": "## 小節\n\n內容\n\n---\n\n分隔線後面"})
        self.assertEqual(rel, "notes/IT 環境/A 引號 b.md")
        note = store.read_note(rel)
        self.assertEqual(note["meta"]["title"], 'A "引號" <b>', "檔名放不下的字元，完整標題存在檔案開頭")
        self.assertEqual((note["meta"]["tags"], note["meta"]["category"], note["meta"]["summary"]), (["x", "y"], "IT 環境", "第一行 第二行"))
        self.assertEqual(note["md"], "## 小節\n\n內容\n\n---\n\n分隔線後面", "內文裡的 --- 不會被當成資料欄位")
        raw = store.resolve_note(rel).read_bytes()
        self.assertNotIn(b"\r\n", raw, "檔案一律用 \\n 換行")
        self.assertTrue(raw.startswith("---\ntitle: A \"引號\" <b>\ntags: [x, y]\n".encode()))
        self.assertEqual(store.note_stamp(rel), note["stamp"])
        self.assertEqual(store.note_stamp("notes/沒有/這份.md"), "")
        with self.assertRaises(ValueError):
            store.resolve_note("../outside.md")
        with self.assertRaises(ValueError):
            store.resolve_note("notes/a/b.html")

    def test_files_from_other_editors(self) -> None:
        store = self.store
        folder = store.path("notes", "外面來的")
        folder.mkdir()
        (folder / "手寫的.md").write_bytes("\ufeff# 標題\r\n\r\n內文 **粗體**\r\n".encode())
        note = next(item for item in store.list_notes() if item["title"] == "手寫的")
        self.assertEqual((note["category"], note["tags"], note["summary"]), ("外面來的", [], ""))
        self.assertEqual(store.read_note(note["rel"])["md"], "# 標題\n\n內文 **粗體**", "沒有資料欄位的檔案整份都是內文")
        # 在別的軟體改了檔名：標題跟著檔名走
        rel = store.write_note({"title": "原本的名字", "category": "A", "md": "x"})
        store.resolve_note(rel).rename(store.path("notes", "A", "新的名字.md"))
        self.assertEqual([item["title"] for item in store.list_notes() if item["category"] == "A"], ["新的名字"])
        self.assertEqual(store.search("粗體")[0]["title"], "手寫的")

    def test_legacy_html_notes_are_converted(self) -> None:
        root = Path(self.temp.name) / "舊資料"
        (root / "notes" / "IT").mkdir(parents=True)
        (root / "kb" / "IT").mkdir(parents=True)
        (root / "_style").mkdir()
        body = ('<h2>排除步驟</h2><ol><li>重開 <strong>GlobalProtect</strong></li><li>執行 <code>ipconfig /flushdns</code></li></ol>'
                '<ul class="todo"><li>問 IT</li><li class="done">重開機</li></ul><aside class="callout warn"><p>先存檔</p></aside>'
                '<p><mark>重點</mark> <span class="c-red">紅字</span></p><figure class="w-s"><img src="../../assets/a.png" alt="畫面"><figcaption>登入畫面</figcaption></figure>'
                '<table><thead><tr><th>欄</th><th>值</th></tr></thead><tbody><tr><td>a</td><td>1|2</td></tr></tbody></table><pre><code>a &lt; b\n</code></pre>')
        html = ('<!DOCTYPE html><html><head><meta name="qn:title" content="VPN &quot;連線&quot;"><meta name="qn:category" content="IT">'
                '<meta name="qn:tags" content="vpn,網路"><meta name="qn:summary" content="摘要"><meta name="qn:updated" content="2026-01-02"></head>'
                f'<body><article><h1>VPN</h1><!--qn:body-->{body}<!--/qn:body--></article></body></html>')
        (root / "notes" / "IT" / "VPN 連線.html").write_text(html, encoding="utf-8")
        (root / "kb" / "IT" / "VPN 連線.md").write_text("舊的副本", encoding="utf-8")
        (root / "reminders.json").write_text(json.dumps([{"id": "r", "title": "t", "due": "2026-12-20T09:00", "rel": "notes/IT/VPN 連線.html"}]), encoding="utf-8")
        (root / "undo.json").write_text("{}", encoding="utf-8")
        store = Store(root)
        note = store.read_note("notes/IT/VPN 連線.md")
        self.assertEqual((note["meta"]["title"], note["meta"]["tags"], note["meta"]["summary"], note["meta"]["updated"]), ('VPN "連線"', ["vpn", "網路"], "摘要", "2026-01-02"))
        self.assertEqual(note["md"], "\n\n".join([
            "## 排除步驟", "1. 重開 **GlobalProtect**\n2. 執行 `ipconfig /flushdns`", "- [ ] 問 IT\n- [x] 重開機", "> **注意**\n>\n> 先存檔",
            "==重點== 紅字", "![畫面](../../assets/a.png)\n\n*登入畫面*", "| 欄 | 值 |\n| --- | --- |\n| a | 1\\|2 |", "```\na < b\n```"]))
        self.assertFalse((root / "notes" / "IT" / "VPN 連線.html").exists())
        self.assertTrue((root / ".history" / "舊版 HTML 筆記" / "notes" / "IT" / "VPN 連線.html").exists(), "原本的 HTML 留底，不刪")
        self.assertFalse((root / "kb").exists() or (root / "_style").exists())
        self.assertEqual(len(list((root / ".history" / "舊版 HTML 筆記").glob("kb-*/IT/*.md"))), 1)
        self.assertEqual(store.list_reminders()[0]["rel"], "notes/IT/VPN 連線.md", "提醒跟著指到新檔案")
        self.assertFalse(store.can_undo())
        again = Store(root)
        self.assertEqual(again.read_note("notes/IT/VPN 連線.md")["md"], note["md"], "轉過一次就不再轉")

    def test_relocate_trash_search(self) -> None:
        store = self.store
        rel = store.write_note({"title": "VPN", "category": "IT", "md": "執行 `ipconfig /flushdns`"})
        other = store.write_note({"title": "報表", "category": "專案", "md": "Q1"})
        moved = store.relocate(rel, title="VPN 連線", category="網路")
        self.assertEqual(moved, "notes/網路/VPN 連線.md")
        self.assertFalse(store.path("notes", "IT").exists(), "空的分類資料夾要拿掉")
        store.rename_category("專案", "工作")
        self.assertEqual([note["category"] for note in store.list_notes()], ["工作", "網路"])
        self.assertEqual(store.search("FLUSHDNS")[0]["title"], "VPN 連線")
        self.assertEqual(store.search("報")[0]["title"], "報表")
        store.delete_note(moved)
        trash = store.list_trash()
        self.assertEqual((len(trash), trash[0]["title"]), (1, "VPN 連線"))
        store.write_note({"title": "VPN 連線", "category": "網路", "md": "新的"})
        restored = store.restore_trash(trash[0]["id"])
        note = store.read_note(restored)
        self.assertEqual((note["meta"]["title"], note["md"]), ("VPN 連線 (2)", "執行 `ipconfig /flushdns`"), "同名時還原成另一份")
        self.assertEqual(store.list_trash(), [])
        store.delete_note(restored)
        file = next(store.path(".trash").glob("*.json"))
        entry = json.loads(file.read_text(encoding="utf-8"))
        entry["deletedAt"] = "2020-01-01T00:00:00.000Z"
        file.write_text(json.dumps(entry), encoding="utf-8")
        self.assertEqual(store.list_trash(), [], "超過 30 天的自動清掉")
        self.assertFalse(file.exists())
        self.assertTrue(store.resolve_note(other.replace("專案", "工作")).exists())
        # 舊版刪掉的筆記存的是 HTML，還原時轉成 Markdown
        store.path(".trash", "old.json").write_text(json.dumps({"id": "old", "deletedAt": datetime.now().astimezone().isoformat(),
                                                                  "meta": {"title": "舊的", "category": "A"}, "html": "<p><mark>x</mark></p>", "md": "**x**"}), encoding="utf-8")
        self.assertEqual(store.read_note(store.restore_trash("old"))["md"], "==x==")

    def test_commit_and_undo(self) -> None:
        store = self.store
        page = store.list_pages()[0]
        write_page(store, page["id"], "原文")
        existing = store.write_note({"title": "舊", "category": "A", "md": "舊內容"})
        saved = store.commit([
            {"rel": existing, "title": "舊", "category": "A", "md": "舊內容\n\n新增", "digest": "加了一段"},
            {"rel": None, "title": "新", "category": "B", "md": "全新"},
        ], [page["id"]])
        self.assertEqual(len(saved), 2)
        self.assertEqual(store.list_pages()[0]["md"], "", "整理過的頁面要清掉")
        self.assertEqual([entry["isNew"] for entry in store.list_log()], [True, False])
        self.assertEqual(len(json.loads(next(store.path("archive").glob("*.json")).read_text(encoding="utf-8"))), 1)
        self.assertTrue(store.can_undo())
        self.assertTrue(store.undo())
        self.assertEqual(store.read_note(existing)["md"], "舊內容")
        self.assertEqual(len(store.list_notes()), 1)
        self.assertEqual(store.list_pages()[0]["md"], "原文")
        self.assertEqual(store.list_log(), [])
        self.assertFalse(store.undo())

    def test_helpers(self) -> None:
        self.assertEqual(safe_name('a/b:c*?"<>|  d. '), "a b c d")
        self.assertEqual(safe_name(" .. "), "未命名")
        self.assertEqual(parse_note_file("亂七八糟"), {"meta": {"tags": []}, "md": "亂七八糟"})
        self.assertEqual(parse_note_file(format_note_file({"title": "t", "tags": ["a,b"], "summary": "s"}, ""))["meta"]["tags"], ["a b"])
        self.assertEqual(md_to_text("## 標題\n\n- [x] **做** `完` ==了==\n\n![圖](../../assets/a.png)\n\n| a | b |\n| --- | --- |\n\n[連結](http://x)"), "標題 x 做 完 了 a b 連結")
        self.assertEqual(html_to_markdown("散落的字 <b>粗</b><div><p>段落<br>第二行</p></div><ul><li>一<ul><li>二</li></ul></li></ul>"),
                         "散落的字 **粗**\n\n段落\n第二行\n\n- 一\n    - 二")


class SettingsTest(unittest.TestCase):
    def test_save_load_and_public(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            file = Path(temp) / "settings.json"
            saved = settings_module.apply_update(Settings(), {"apiBase": " http://x/v1/ ", "model": " m ", "apiKey": "secret-key", "apiKeyHeader": "api-key",
                                                               "contextLength": "32000", "maxOutputTokens": "", "timeoutSeconds": "abc", "level": 3, "nope": 1})
            self.assertEqual((saved.base_url, saved.model, saved.context_length, saved.max_output_tokens, saved.request_timeout_seconds), ("http://x/v1", "m", 32000, None, None))
            settings_module.save(file, saved)
            self.assertNotIn("secret-key", file.read_text(encoding="utf-8"), "金鑰不能以明文出現在設定檔")
            loaded = settings_module.load(file)
            self.assertEqual((loaded.api_key, loaded.api_key_header, loaded.level), ("secret-key", "api-key", 3))
            public = settings_module.public_dict(loaded)
            self.assertNotIn("secret-key", json.dumps(public))
            self.assertTrue(public["hasApiKey"])
            kept = settings_module.apply_update(loaded, {"apiKey": ""})
            self.assertEqual(kept.api_key, "secret-key", "金鑰留空代表不變更")

    def test_validate(self) -> None:
        bad = Settings(base_url="ftp://x/v1/chat/completions", hotkey="A", context_length=100, max_output_tokens=200, request_timeout_seconds=None)
        problems = "\n".join(settings_module.validate(bad))
        for expected in ("http://", "/chat/completions", "等待時間", "max output tokens", "修飾鍵"):
            self.assertIn(expected, problems)
        self.assertEqual(settings_module.validate(Settings(base_url="https://x/v1")), [])
        self.assertEqual(settings_module.load(Path("/不存在/settings.json")).hotkey, "Alt+`")


class ModelClientTest(unittest.TestCase):
    def serve(self, responder) -> tuple[FakeOpenAI, Settings]:
        fake = FakeOpenAI(responder)
        self.addCleanup(fake.close)
        return fake, Settings(base_url=fake.url, model="qwen-test", api_key="KEY", request_timeout_seconds=5)

    def setUp(self) -> None:
        patcher = mock.patch.object(modelclient, "RETRY_WAIT_SECONDS", 0)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_stream_and_headers(self) -> None:
        fake, settings = self.serve(lambda body: {"content": "<think>想一下</think>你好，世界", "reasoning": "不該出現"})
        settings.max_output_tokens = 512
        self.assertEqual(modelclient.chat(settings, [{"role": "user", "content": "hi"}]), "你好，世界")
        request = fake.requests[0]
        self.assertEqual(request["path"], "/v1/chat/completions")
        self.assertEqual(request["headers"]["authorization"], "Bearer KEY")
        self.assertEqual(request["headers"]["connection"], "close", "每個請求用新連線")
        self.assertEqual((request["body"]["stream"], request["body"]["max_tokens"], request["body"]["model"]), (True, 512, "qwen-test"))

    def test_custom_key_header(self) -> None:
        fake, settings = self.serve(lambda body: "ok")
        settings.api_key_header = "api-key"
        self.assertEqual(modelclient.test_model(settings), "連線成功，模型有回覆。")
        headers = fake.requests[0]["headers"]
        self.assertEqual(headers["api-key"], "KEY")
        self.assertNotIn("authorization", headers)
        self.assertNotIn("stream", fake.requests[0]["body"], "測試連線用最小的請求")

    def test_no_proxy(self) -> None:
        fake, settings = self.serve(lambda body: "直連")
        with mock.patch.dict("os.environ", {"HTTP_PROXY": "http://127.0.0.1:9", "http_proxy": "http://127.0.0.1:9"}):
            self.assertEqual(modelclient.chat(settings, []), "直連")

    def test_http_errors(self) -> None:
        fake, settings = self.serve(lambda body: {"status": 401, "body": "bad key"})
        with self.assertRaises(ModelError) as caught:
            modelclient.chat(settings, [])
        self.assertIn("金鑰或 API Key Header 不對", str(caught.exception))
        self.assertIn("bad key", str(caught.exception))
        self.assertEqual(len(fake.requests), 1, "設定錯誤不重試")

    def test_retry_then_succeed(self) -> None:
        answers = iter([{"status": 503, "body": "busy"}, {"content": "完整的回覆", "cut": True}, "完整的回覆"])
        fake, settings = self.serve(lambda body: next(answers))
        with self.assertRaises(ModelError):
            modelclient.chat(settings, [], retries=0)
        self.assertEqual(modelclient.chat(settings, []), "完整的回覆", "回應到一半中斷時重試")
        self.assertEqual(len(fake.requests), 3)

    def test_idle_timeout(self) -> None:
        fake, settings = self.serve(lambda body: {"stall": 3})
        settings.request_timeout_seconds = 1
        with self.assertRaises(ModelError) as caught:
            modelclient.chat(settings, [])
        self.assertIn("超過 1 秒沒有回應", str(caught.exception))
        self.assertEqual(len(fake.requests), 2, "逾時後重試一次")

    def test_truncated_and_unreachable(self) -> None:
        fake, settings = self.serve(lambda body: {"content": "寫到一半", "finish": "length"})
        with self.assertRaises(ModelError) as caught:
            modelclient.chat(settings, [])
        self.assertIn("截斷", str(caught.exception))
        with self.assertRaises(ModelError) as caught:
            modelclient.chat(Settings(base_url="http://127.0.0.1:9/v1", model="m"), [], retries=0)
        self.assertIn("連不上模型端點", str(caught.exception))
        with self.assertRaises(ModelError):
            modelclient.chat(Settings(), [])


def scripted(route: dict, merges: dict[str, str]):
    """假的模型：分派階段回 route，合併階段依主題回 merges 裡的內容。"""
    calls: list[dict] = []

    def chat(settings, messages):
        system, user = messages[0]["content"], messages[1]["content"]
        text = user if isinstance(user, str) else user[0]["text"]
        calls.append({"system": system, "text": text, "images": 0 if isinstance(user, str) else len(user) - 1})
        if "歸檔助手" in system:
            return "好的，結果如下：\n```json\n" + json.dumps(route, ensure_ascii=False) + "\n```"
        for title, reply in merges.items():
            if f"主題「{title}」" in text:
                return reply
        raise AssertionError("沒有準備這個主題的回覆")

    return chat, calls


class OrganizerTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.store = Store(Path(self.temp.name))
        self.settings = Settings(base_url="http://x/v1", model="m")

    def test_route_restores_lost_lines_and_images(self) -> None:
        store = self.store
        first = store.list_pages()[0]
        image = write_page(store, first["id"], "vpn 連不上 重開 gp\n還是不行就 ipconfig /flushdns\nQ1 報表 12/20 前交", images=1)[0]
        route = {"groups": [
            {"title": "VPN", "category": "IT", "tags": ["vpn"], "summary": "s", "digest": "d", "items": [{"page": first["id"], "text": "vpn 連不上 重開 gp"}, {"page": "不存在", "text": "x"}], "images": ["假的.png"]},
            {"title": "vpn", "category": "IT", "items": [{"page": first["id"], "text": "Q1 報表 12/20 前交"}]},
        ]}
        chat, calls = scripted(route, {})
        groups = Organizer(store, self.settings, chat).route(store.list_pages(), [])
        self.assertEqual(len(groups), 1, "同名主題（不分大小寫）合併")
        texts = "\n".join(item["text"] for item in groups[0]["items"])
        self.assertIn("ipconfig /flushdns", texts, "模型漏掉的行要補回去")
        self.assertEqual(groups[0]["images"], [image], "模型漏掉的圖要補回去，不存在的圖要丟掉")
        self.assertIn(f"[圖片: {image}]", calls[0]["text"], "送給模型的是圖片記號")
        self.assertNotIn("](", calls[0]["text"])
        self.assertEqual(calls[0]["images"], 1, "圖片有送給模型")
        self.settings.supports_images = False
        Organizer(store, self.settings, chat).route(store.list_pages(), [])
        self.assertEqual(calls[1]["images"], 0)

    def test_run_new_and_merge_guards(self) -> None:
        store = self.store
        old_md = "## 排除步驟\n\n1. 重開 GlobalProtect。\n2. 執行 `ipconfig /flushdns`，再重新連線一次確認。\n\n![1.00](../../assets/old.png \"舊圖\")"
        store.write_note({"title": "VPN", "category": "IT", "tags": ["vpn"], "summary": "舊摘要", "md": old_md})
        page = store.list_pages()[0]
        image = write_page(store, page["id"], "jira 要連 vpn 才能進\n\n報表 12/20 前交", images=1)[0]
        route = {"groups": [
            {"title": "VPN", "category": "別的", "tags": ["jira"], "summary": "", "digest": "Jira 需要 VPN", "items": [{"page": page["id"], "text": "jira 要連 vpn 才能進"}], "images": [image]},
            {"title": "Q1 報表", "category": "專案", "items": [{"page": page["id"], "text": "報表 12/20 前交"}]},
        ]}
        chat, calls = scripted(route, {"VPN": "只剩一句", "Q1 報表": "# Q1 報表\n\n## 時程\n\n- 12/20 前交 **報表**\n\n[圖片: 亂編的.png]"})
        progress: list[str] = []
        result = Organizer(store, self.settings, chat).run(store.list_pages(), 4, "", lambda payload: progress.append(payload["message"]))
        vpn, report = result["results"]
        self.assertTrue(vpn["fallback"], "模型把舊筆記縮水時不採用")
        self.assertTrue(vpn["md"].startswith(old_md), "舊筆記原樣保留，圖片的寫法也不變")
        self.assertIn("jira 要連 vpn 才能進", vpn["md"])
        self.assertTrue(vpn["md"].endswith(image_md(image)), "圖片不可漏")
        self.assertEqual((vpn["isNew"], vpn["category"], vpn["tags"], vpn["summary"], vpn["oldMd"]), (False, "IT", ["vpn", "jira"], "舊摘要", old_md))
        self.assertEqual((report["isNew"], report["rel"]), (True, None))
        self.assertEqual(report["md"], "## 時程\n\n- 12/20 前交 **報表**", "一級標題與模型自己編的圖片要拿掉")
        self.assertIn("可自行補充", calls[1]["system"])
        self.assertIn("# 現有筆記", calls[1]["text"])
        self.assertIn("[圖片: old.png]", calls[1]["text"], "現有筆記的圖片也換成記號再送給模型")
        self.assertEqual(len(progress), 3)
        self.assertEqual(store.read_note("notes/IT/VPN.md")["md"], old_md, "預覽階段不寫入")

        good = f"## 排除步驟\n\n1. 重開 GlobalProtect。\n2. 執行 `ipconfig /flushdns`，再重新連線一次確認。\n3. Jira 需要連上 VPN 才能進入。\n\n[圖片: old.png]\n\n[圖片: {image}]"
        chat, calls = scripted(route, {"VPN": f"```markdown\n{good}\n```"})
        merged = Organizer(store, self.settings, chat).merge(route["groups"][0] | {"tags": [], "summary": "", "digest": ""}, 5, "整理成條列")
        self.assertFalse(merged["fallback"])
        self.assertEqual(merged["md"], good.replace("[圖片: old.png]", '![1.00](../../assets/old.png "舊圖")').replace(f"[圖片: {image}]", image_md(image)))
        self.assertIn("【使用者指定的整理方式】\n整理成條列", calls[0]["system"])

        chat, _ = scripted(route, {"Q1 報表": "<h2>時程</h2><ul><li>12/20 前交 <strong>報表</strong></li></ul>"})
        self.assertEqual(Organizer(store, self.settings, chat).merge(route["groups"][1] | {"tags": [], "summary": "", "digest": "", "images": []})["md"],
                         "## 時程\n\n- 12/20 前交 **報表**", "模型回 HTML 時轉成 Markdown")

    def test_images_stay_where_the_user_put_them(self) -> None:
        store = self.store
        page = store.list_pages()[0]
        first, second = (store.add_asset(PNG) for _ in range(2))
        sized = f'![0.50](../../assets/{first} "登入")'
        store.update_page(page["id"], f"登入畫面\n\n{sized}\n\n==錯誤訊息==\n\n{image_md(second)}")
        text = f"登入畫面\n\n[圖片: {first}]\n\n==錯誤訊息==\n\n[圖片: {second}]"
        # 模型只照抄原文（含圖片記號），沒有另外列 images：圖片要跟著記號歸到這個主題。
        route = {"groups": [{"title": "登入問題", "category": "IT", "items": [{"page": page["id"], "text": text}]}]}
        chat, calls = scripted(route, {"登入問題": f"登入畫面\n\n[圖片: {first}]\n\n==錯誤訊息=="})
        result = Organizer(store, self.settings, chat).run(store.list_pages())["results"][0]
        self.assertEqual(result["group"]["images"], [first, second])
        self.assertIn(text, calls[1]["text"], "送給模型的原文裡，圖片在原本的位置")
        self.assertNotIn("# 另外要放進筆記的圖片", calls[1]["text"])
        self.assertEqual(result["md"], f"登入畫面\n\n{sized}\n\n==錯誤訊息==\n\n{image_md(second)}", "圖片的大小與說明照使用者原本的；模型漏掉的圖片補在最後")

    def test_refine_an_existing_note(self) -> None:
        store = self.store
        old_md = "## 步驟\n\n1. 重開 GlobalProtect\n\n![1.00](../../assets/a.png)\n\n我自己後來加的 還沒整理的一段話 內容很長很長很長"
        rel = store.write_note({"title": "VPN", "category": "IT", "tags": ["vpn"], "summary": "摘要", "md": old_md})
        chat, calls = scripted({}, {"VPN": "## 步驟\n\n1. 重開 GlobalProtect\n2. 我自己後來加的，還沒整理的一段話，內容很長很長很長。"})
        organizer = Organizer(store, self.settings, chat)
        result = organizer.refine(store.read_note(rel), 2)
        self.assertEqual((result["rel"], result["isNew"], result["fallback"], result["oldMd"], result["tags"]), (rel, False, False, old_md, ["vpn"]))
        self.assertTrue(result["md"].endswith("\n\n![1.00](../../assets/a.png)"), "模型漏掉的圖片補回去")
        self.assertIn("# 目前的筆記", calls[0]["text"])
        self.assertIn("修正語句", calls[0]["system"])
        chat, _ = scripted({}, {"VPN": "太短"})
        organizer = Organizer(store, self.settings, chat)
        short = organizer.refine(store.read_note(rel), 1)
        self.assertEqual((short["fallback"], short["md"]), (True, old_md), "不該刪內容的整理程度，結果縮水就不採用")
        self.assertEqual(organizer.refine(store.read_note(rel), 3)["md"], "太短\n\n![1.00](../../assets/a.png)", "濃縮改寫本來就會變短")
        saved = store.commit([{**short, "md": "改過"}], [])
        self.assertEqual(store.read_note(saved[0]["rel"])["md"], "改過")
        store.undo()
        self.assertEqual(store.read_note(rel)["md"], old_md, "重新整理也能復原")
        with self.assertRaises(ModelError):
            organizer.refine({"rel": rel, "meta": store.read_note(rel)["meta"], "md": " "})

    def test_reminders_are_suggested_then_added_on_commit(self) -> None:
        store = self.store
        page = store.list_pages()[0]
        write_page(store, page["id"], "下週三 15:00 跟 Amy 開會\n月底前交報告\n有空再看文件")
        year = datetime.now().year + 1
        past = (datetime.now() - timedelta(days=2)).strftime("%Y-%m-%d")
        route = {"groups": [{"title": "Q1", "category": "專案", "items": [{"page": page["id"], "text": "下週三 15:00 跟 Amy 開會\n月底前交報告\n有空再看文件"}], "reminders": [
            {"title": "跟 Amy 開會", "date": f"{year}-03-04", "time": "15:00", "text": "下週三 15:00 跟 Amy 開會"},
            {"title": "交報告", "date": f"{year}-03-31", "time": "", "text": "月底前交報告"},
            {"title": "日期亂寫", "date": "下週", "time": "10:00"},
            {"title": "已經過了", "date": past, "time": "10:00"},
            {"title": "太遠", "date": "2099-01-01", "time": "10:00"},
            "不是物件",
        ]}]}
        chat, calls = scripted(route, {"Q1": "內容"})
        result = Organizer(store, self.settings, chat).run(store.list_pages())
        found = result["results"][0]["reminders"]
        self.assertEqual([(item["title"], item["due"], item["timeGuessed"], item["past"]) for item in found], [
            ("跟 Amy 開會", f"{year}-03-04T15:00", False, False),
            ("交報告", f"{year}-03-31T09:00", True, False),
            ("已經過了", f"{past}T10:00", False, True),
        ], "日期看不懂或離譜的丟掉；沒寫時間的用早上 9 點；過期的標出來")
        self.assertIn("今天是 ", calls[0]["text"])
        self.assertIn("記錄日期：", calls[0]["text"])
        self.assertEqual(store.list_reminders(), [], "預覽階段不加入提醒")

        item = result["results"][0]
        saved = store.commit([{"rel": None, "title": item["title"], "category": item["category"], "md": item["md"], "reminders": found[:2]}], result["pageIds"])
        reminders = store.list_reminders()
        self.assertEqual([(entry["title"], entry["rel"], entry["source"]) for entry in reminders],
                         [("跟 Amy 開會", saved[0]["rel"], "下週三 15:00 跟 Amy 開會"), ("交報告", saved[0]["rel"], "月底前交報告")])
        moved = store.relocate(saved[0]["rel"], title="Q1 計畫")
        self.assertEqual({entry["rel"] for entry in store.list_reminders()}, {moved}, "筆記改名後提醒跟著指到新位置")
        manual = store.add_reminder({"title": "自己加的", "due": f"{year}-01-01T09:00"})
        store.undo()
        self.assertEqual([entry["id"] for entry in store.list_reminders()], [manual["id"]], "復原整理時，那次加入的提醒一起拿掉")

    def test_append_only_for_long_notes(self) -> None:
        store = self.store
        long_md = "## 舊\n\n" + "字" * 400
        store.write_note({"title": "長筆記", "category": "A", "md": long_md})
        self.settings.max_output_tokens = 500
        self.assertEqual(rewrite_limit(self.settings), 300)
        chat, calls = scripted({}, {"長筆記": "新的一段"})
        group = {"title": "長筆記", "category": "A", "tags": [], "summary": "", "digest": "", "items": [{"page": "p", "text": "新的一段"}], "images": []}
        merged = Organizer(store, self.settings, chat).merge(group)
        self.assertTrue(merged["md"].startswith(long_md))
        self.assertTrue(merged["md"].endswith("新增\n\n新的一段"))
        self.assertNotIn("# 現有筆記", calls[0]["text"], "太長的筆記不整份送給模型重寫")
        self.assertIn("小節：舊", calls[0]["text"])

    def test_helpers(self) -> None:
        self.assertEqual(strip_fence("```markdown\n## a\n\n```py\nx\n```\n```"), "## a\n\n```py\nx\n```")
        self.assertEqual(strip_fence("```\n只有一段\n```"), "只有一段")
        code = "```py\nx\n```\n\n文字\n\n```\ny\n```"
        self.assertEqual(strip_fence(code), code, "頭尾剛好都是程式碼區塊時不能拆")
        self.assertEqual(parse_json('<think>{"a":1}</think>前言 {"groups": []} 結語'), {"groups": []})
        with self.assertRaises(ModelError):
            parse_json("沒有 JSON")
        with self.assertRaises(ModelError):
            Organizer(self.store, self.settings, lambda *_: "").run([{"id": "x", "md": " ", "images": []}])
        marked, originals = to_markers('上 ![a b](<../../assets/a.png> "標題") 下\n\n![](../../assets/b.jpg)\n\n![外部](http://x/y.png)')
        self.assertEqual(marked, "上 [圖片: a.png] 下\n\n[圖片: b.jpg]\n\n![外部](http://x/y.png)")
        self.assertEqual(from_markers("[圖片: b.jpg] \\[圖片：a.png\\] [圖片: c.png]", originals, {"a.png", "b.jpg"}),
                         '![](../../assets/b.jpg) ![a b](<../../assets/a.png> "標題") ')


if __name__ == "__main__":
    unittest.main()
