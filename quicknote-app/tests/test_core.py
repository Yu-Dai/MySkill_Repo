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
from quicknote.modelclient import ModelError
from quicknote.organizer import Organizer, markdown_to_html, parse_json, rewrite_limit, strip_fence
from quicknote.settings import Settings
from quicknote.store import Store, parse_note_file, safe_name
from tests.fake_openai import FakeOpenAI

PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
UI = Path(__file__).resolve().parents[1] / "ui"


def write_page(store: Store, page_id: str, text: str, images: int = 0, size: str = "") -> list[str]:
    """照隨手記的做法存一頁：文字在前，圖片接在後面。回傳圖片檔名。"""
    names = [store.add_asset(PNG) for _ in range(images)]
    box = f' class="w-{size}"' if size else ""
    html = "".join(f"<p>{line}</p>" for line in text.split("\n") if line) + "".join(f'<figure{box}><img src="../../assets/{name}" alt=""></figure>' for name in names)
    store.update_page(page_id, html, "\n\n".join([text, *(f"[圖片: {name}]" for name in names)]))
    return names


class StoreTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.temp.name) / "QuickNote", UI)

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
        store.path("pages.json").write_text(json.dumps([{"id": "p1", "text": "第一段\n同一段 <b>\n\n第二段", "images": ["a.png"], "updated": "2026-01-01T00:00:00.000Z"}]), encoding="utf-8")
        page = store.list_pages()[0]
        self.assertEqual(page["html"], '<p>第一段<br>同一段 &lt;b&gt;</p>\n<p>第二段</p>\n<figure><img src="../../assets/a.png" alt=""></figure>')
        self.assertTrue(page["text"].endswith("第二段\n\n[圖片: a.png]"))
        self.assertEqual(store.list_pages()[0], page, "轉過一次就不再轉")

    def test_sweep_assets_keeps_anything_referenced(self) -> None:
        store = self.store
        used, orphan, fresh = (store.add_asset(PNG) for _ in range(3))
        old = time.time() - 3 * 86400
        for name in (used, orphan):
            os.utime(store.asset_path(name), (old, old))
        store.write_note({"title": "有圖", "category": "A", "html": f'<figure><img src="../../assets/{used}" alt=""></figure>'})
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
        soon = store.add_reminder({"title": "開會", "due": "2026-12-15T15:00", "rel": "notes/A/x.html"})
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
        rel = store.write_note({"title": 'A "引號" <b>', "category": "IT/環境", "tags": ["x", "y"], "summary": "第一行\n第二行", "html": "<h2>小節</h2><p>內容</p>", "md": "## 小節\n\n內容"})
        self.assertEqual(rel, "notes/IT 環境/A 引號 b.html")
        note = store.read_note(rel)
        self.assertEqual(note["meta"]["title"], 'A "引號" <b>')
        self.assertEqual(note["meta"]["tags"], ["x", "y"])
        self.assertEqual(note["html"], "<h2>小節</h2><p>內容</p>")
        raw = store.resolve_note(rel).read_bytes()
        self.assertNotIn(b"\r\n", raw, "檔案一律用 \\n 換行")
        markdown = store.kb_path(rel).read_text(encoding="utf-8")
        self.assertIn("summary: 第一行 第二行", markdown)
        self.assertEqual(store.kb_body(rel), "## 小節\n\n內容\n")
        self.assertTrue(store.path("_style", "note.css").exists())
        with self.assertRaises(ValueError):
            store.resolve_note("../outside.html")
        with self.assertRaises(ValueError):
            store.resolve_note("notes/a/b.txt")

    def test_relocate_trash_search(self) -> None:
        store = self.store
        rel = store.write_note({"title": "VPN", "category": "IT", "html": "<p>執行 ipconfig /flushdns</p>", "md": "執行 `ipconfig /flushdns`"})
        other = store.write_note({"title": "報表", "category": "專案", "html": "<p>Q1</p>"})
        moved = store.relocate(rel, title="VPN 連線", category="網路")
        self.assertEqual(moved, "notes/網路/VPN 連線.html")
        self.assertFalse(store.path("notes", "IT").exists(), "空的分類資料夾要拿掉")
        self.assertIn("flushdns", store.kb_path(moved).read_text(encoding="utf-8"))
        store.rename_category("專案", "工作")
        self.assertEqual([note["category"] for note in store.list_notes()], ["工作", "網路"])
        self.assertEqual(store.search("FLUSHDNS")[0]["title"], "VPN 連線")
        self.assertEqual(store.search("報")[0]["title"], "報表")
        store.delete_note(moved)
        trash = store.list_trash()
        self.assertEqual((len(trash), trash[0]["title"]), (1, "VPN 連線"))
        store.write_note({"title": "VPN 連線", "category": "網路", "html": "<p>新的</p>"})
        restored = store.restore_trash(trash[0]["id"])
        self.assertEqual(store.read_note(restored)["meta"]["title"], "VPN 連線 (2)", "同名時還原成另一份")
        self.assertEqual(store.list_trash(), [])
        store.delete_note(restored)
        file = next(store.path(".trash").glob("*.json"))
        entry = json.loads(file.read_text(encoding="utf-8"))
        entry["deletedAt"] = "2020-01-01T00:00:00.000Z"
        file.write_text(json.dumps(entry), encoding="utf-8")
        self.assertEqual(store.list_trash(), [], "超過 30 天的自動清掉")
        self.assertFalse(file.exists())
        self.assertTrue(store.resolve_note(other.replace("專案", "工作")).exists())

    def test_commit_and_undo(self) -> None:
        store = self.store
        page = store.list_pages()[0]
        write_page(store, page["id"], "原文")
        existing = store.write_note({"title": "舊", "category": "A", "html": "<p>舊內容</p>", "md": "舊內容"})
        saved = store.commit([
            {"rel": existing, "title": "舊", "category": "A", "html": "<p>舊內容</p><p>新增</p>", "md": "舊內容\n\n新增", "digest": "加了一段"},
            {"rel": None, "title": "新", "category": "B", "html": "<p>全新</p>", "md": "全新"},
        ], [page["id"]])
        self.assertEqual(len(saved), 2)
        self.assertEqual(store.list_pages()[0]["text"], "", "整理過的頁面要清掉")
        self.assertEqual([entry["isNew"] for entry in store.list_log()], [True, False])
        self.assertEqual(len(json.loads(next(store.path("archive").glob("*.json")).read_text(encoding="utf-8"))), 1)
        self.assertTrue(store.can_undo())
        self.assertTrue(store.undo())
        self.assertEqual(store.read_note(existing)["html"], "<p>舊內容</p>")
        self.assertEqual(len(store.list_notes()), 1)
        self.assertEqual(store.list_pages()[0]["text"], "原文")
        self.assertEqual(store.list_log(), [])
        self.assertFalse(store.undo())

    def test_helpers(self) -> None:
        self.assertEqual(safe_name('a/b:c*?"<>|  d. '), "a b c d")
        self.assertEqual(safe_name(" .. "), "未命名")
        self.assertEqual(parse_note_file("亂七八糟")["html"], "")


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
    """假的模型：分派階段回 route，合併階段依主題回 merges 裡的 HTML。"""
    calls: list[dict] = []

    def chat(settings, messages):
        system, user = messages[0]["content"], messages[1]["content"]
        text = user if isinstance(user, str) else user[0]["text"]
        calls.append({"system": system, "text": text, "images": 0 if isinstance(user, str) else len(user) - 1})
        if "歸檔助手" in system:
            return "好的，結果如下：\n```json\n" + json.dumps(route, ensure_ascii=False) + "\n```"
        for title, html in merges.items():
            if f"主題「{title}」" in text:
                return html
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
        self.assertEqual(calls[0]["images"], 1, "圖片有送給模型")
        self.settings.supports_images = False
        Organizer(store, self.settings, chat).route(store.list_pages(), [])
        self.assertEqual(calls[1]["images"], 0)

    def test_run_new_and_merge_guards(self) -> None:
        store = self.store
        old_html = "<h2>排除步驟</h2><ol><li>重開 GlobalProtect。</li><li>執行 <code>ipconfig /flushdns</code>，再重新連線一次確認。</li></ol>"
        store.write_note({"title": "VPN", "category": "IT", "tags": ["vpn"], "summary": "舊摘要", "html": old_html})
        page = store.list_pages()[0]
        image = write_page(store, page["id"], "jira 要連 vpn 才能進\n\n報表 12/20 前交", images=1)[0]
        route = {"groups": [
            {"title": "VPN", "category": "別的", "tags": ["jira"], "summary": "", "digest": "Jira 需要 VPN", "items": [{"page": page["id"], "text": "jira 要連 vpn 才能進"}], "images": [image]},
            {"title": "Q1 報表", "category": "專案", "items": [{"page": page["id"], "text": "報表 12/20 前交"}]},
        ]}
        chat, calls = scripted(route, {"VPN": "<p>只剩一句</p>", "Q1 報表": "# 時程\n- 12/20 前交 **報表**"})
        progress: list[str] = []
        result = Organizer(store, self.settings, chat).run(store.list_pages(), 4, "", lambda payload: progress.append(payload["message"]))
        vpn, report = result["results"]
        self.assertTrue(vpn["fallback"], "模型把舊筆記縮水時不採用")
        self.assertTrue(vpn["html"].startswith(old_html))
        self.assertIn("jira 要連 vpn 才能進", vpn["html"])
        self.assertIn(image, vpn["html"], "圖片不可漏")
        self.assertEqual((vpn["isNew"], vpn["category"], vpn["tags"], vpn["summary"]), (False, "IT", ["vpn", "jira"], "舊摘要"))
        self.assertEqual((report["isNew"], report["rel"]), (True, None))
        self.assertEqual(report["html"], "<h2>時程</h2>\n<ul>\n<li>12/20 前交 <strong>報表</strong></li>\n</ul>", "模型回 Markdown 時轉成 HTML")
        self.assertIn("可自行補充", calls[1]["system"])
        self.assertIn("# 現有筆記", calls[1]["text"])
        self.assertEqual(len(progress), 3)
        self.assertEqual(store.read_note("notes/IT/VPN.html")["html"], old_html, "預覽階段不寫入")

        good = old_html.replace("</ol>", "<li>Jira 需要連上 VPN 才能進入。</li></ol>") + f'<figure><img src="../../assets/{image}" alt="畫面"></figure>'
        chat, calls = scripted(route, {"VPN": f"```html\n{good}\n```"})
        merged = Organizer(store, self.settings, chat).merge(route["groups"][0] | {"tags": [], "summary": "", "digest": ""}, 5, "整理成條列")
        self.assertEqual((merged["fallback"], merged["html"]), (False, good))
        self.assertIn("【使用者指定的整理方式】\n整理成條列", calls[0]["system"])

    def test_images_stay_where_the_user_put_them(self) -> None:
        store = self.store
        page = store.list_pages()[0]
        first, second = (store.add_asset(PNG) for _ in range(2))
        html = f'<p>登入畫面</p><figure class="w-s"><img src="../../assets/{first}" alt=""></figure><p>錯誤訊息</p><figure><img src="../../assets/{second}" alt=""></figure>'
        text = f"登入畫面\n\n[圖片: {first}]\n\n==錯誤訊息==\n\n[圖片: {second}]"
        store.update_page(page["id"], html, text)
        # 模型只照抄原文（含圖片記號），沒有另外列 images：圖片要跟著記號歸到這個主題。
        route = {"groups": [{"title": "登入問題", "category": "IT", "items": [{"page": page["id"], "text": text}]}]}
        chat, calls = scripted(route, {"登入問題": f'<p>登入畫面</p><figure><img src="../../assets/{first}" alt=""></figure><p><mark>錯誤訊息</mark></p>'})
        result = Organizer(store, self.settings, chat).run(store.list_pages())["results"][0]
        self.assertEqual(result["group"]["images"], [first, second])
        self.assertIn(f'登入畫面\n\n<figure class="w-s"><img src="../../assets/{first}" alt=""></figure>\n\n==錯誤訊息==', calls[1]["text"], "送給模型的原文裡，圖片在原本的位置")
        self.assertNotIn("# 另外要放進筆記的圖片", calls[1]["text"])
        self.assertIn(f'<figure class="w-s"><img src="../../assets/{first}"', result["html"], "模型漏掉的圖片大小要補回去")
        self.assertTrue(result["html"].endswith(f'<figure><img src="../../assets/{second}" alt=""></figure>'), "模型漏掉的圖片要補回去")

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
        chat, calls = scripted(route, {"Q1": "<p>內容</p>"})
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
        saved = store.commit([{"rel": None, "title": item["title"], "category": item["category"], "html": item["html"], "reminders": found[:2]}], result["pageIds"])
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
        long_html = "<h2>舊</h2><p>" + "字" * 400 + "</p>"
        store.write_note({"title": "長筆記", "category": "A", "html": long_html})
        self.settings.max_output_tokens = 500
        self.assertEqual(rewrite_limit(self.settings), 300)
        chat, calls = scripted({}, {"長筆記": "<p>新的一段</p>"})
        group = {"title": "長筆記", "category": "A", "tags": [], "summary": "", "digest": "", "items": [{"page": "p", "text": "新的一段"}], "images": []}
        merged = Organizer(store, self.settings, chat).merge(group)
        self.assertTrue(merged["html"].startswith(long_html))
        self.assertTrue(merged["html"].endswith("新增</h2>\n<p>新的一段</p>"))
        self.assertNotIn("# 現有筆記", calls[0]["text"], "太長的筆記不整份送給模型重寫")
        self.assertIn("小節：舊", calls[0]["text"])

    def test_helpers(self) -> None:
        self.assertEqual(strip_fence("```html\n<p>x</p>\n```"), "<p>x</p>")
        self.assertEqual(parse_json('<think>{"a":1}</think>前言 {"groups": []} 結語'), {"groups": []})
        with self.assertRaises(ModelError):
            parse_json("沒有 JSON")
        self.assertEqual(markdown_to_html("1. a\n2. `b`"), "<ol>\n<li>a</li>\n<li><code>b</code></li>\n</ol>")
        with self.assertRaises(ModelError):
            Organizer(self.store, self.settings, lambda *_: "").run([{"id": "x", "text": " ", "images": []}])
        mixed = "==重點==\n- [ ] 待辦\n- [x] 好了\n| 欄 | 值 |\n| --- | --- |\n| a | 1 |\n```\n<x>\n```"
        self.assertEqual(markdown_to_html(mixed), '<p><mark>重點</mark></p>\n<ul class="todo">\n<li>待辦</li>\n<li class="done">好了</li>\n</ul>\n'
                         "<table><thead><tr><th>欄</th><th>值</th></tr></thead><tbody><tr><td>a</td><td>1</td></tr></tbody></table>\n<pre><code>&lt;x&gt;</code></pre>")


if __name__ == "__main__":
    unittest.main()
