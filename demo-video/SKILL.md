---
name: demo-video
description: 把產品或功能做成有商業影片質感的展示短片（漸層背景、圓角視窗、平滑推近、字幕、片頭片尾），輸出 1080p 影片。只要使用者要做 demo 影片、展示影片、產品介紹短片、功能導覽影片，或說「幫我錄一段展示」「把這個功能拍成影片」「螢幕錄影太陽春想要好看一點」，就使用。支援三種做法：AI 依分鏡表自動操作網頁並錄製；人先在瀏覽器操作一遍由工具側錄；人自己錄好螢幕錄影再由工具後製。
---

# demo-video

把「分鏡表」變成展示影片。舞台、錄製、合成都是寫好的程式，**你只需要寫分鏡表**（一份 JSON），不要自己寫錄影或剪輯的程式。

所有指令都在這個 skill 的資料夾執行：`node scripts/demo.js <指令> ...`

## 先決定走哪一條

| 情況 | 走哪條 | 第一個指令 |
| --- | --- | --- |
| 要展示的是網頁、Electron、web view，而且你能在本機開起來 | A 自動線 | `probe` |
| 同上，但使用者想自己操作一遍來決定流程 | B 網頁側錄 | `capture` |
| 原生桌面程式、硬體、任何開不進瀏覽器的東西 | C 錄影後製 | `post` |
| 只有截圖 | A 自動線，來源用 `image` | 直接寫分鏡表 |

不確定時問使用者，不要自己選。

## 開工前要問使用者的事

1. 影片要給誰看、想傳達哪幾個重點（每個重點會變成一個場景，建議 3 到 6 個）。
2. 長度上限（常見 30 或 60 秒）。
3. 產品名稱、一句話標語、有沒有 Logo 圖檔。
4. 畫面上會出現的資料能不能公開；不能的話要先準備示範資料。

## A 自動線

1. **寫分鏡表的骨架**：填 `serve`、`sources`、每個場景的 `source` 與 `caption`，`steps` 先留空陣列。欄位說明在 `references/storyboard.md`，範例在 `example/storyboard.json`。
2. **列出可以操作的元素**：`node scripts/demo.js probe <分鏡表> <來源代號>`。把輸出的 selector 直接貼進步驟的 `target`，不要自己猜，也不用讀原始碼。
   - 某個元素要等前面的步驟做完才出現時，加 `--scene=N` 看第 N 個場景開始時的狀態。
3. **寫步驟**：每個場景 2 到 4 步，最後通常放一個 `zoom` 指向這個場景的重點。
4. **檢查**：`node scripts/demo.js check <分鏡表>`。會快轉走一遍，哪一步做不到就擋下並列出當下可用的元素。照訊息的「下一步」修正後重跑，直到通過。
5. **錄製**：`node scripts/demo.js render <分鏡表>`。輸出影片與一張總覽圖（`*-sheet.png`）。
6. **看總覽圖**：每個場景有兩格（進行中、結束前）。逐格確認下面三件事，有問題就改分鏡表重跑：
   - 畫面載入完成了嗎（沒有空白、沒有轉圈）
   - 這個場景要強調的東西在畫面裡、看得清楚嗎
   - 字幕有沒有太長而擠成三行以上
7. **交給使用者**：附上影片路徑、各段秒數，以及畫面中哪些內容是示範資料。

## B 網頁側錄

1. `node scripts/demo.js capture --root=<網頁資料夾> --url=/index.html --size=1000x700 --out=draft.json`
   （已經在跑的開發伺服器用 `--proxy=http://localhost:3000` 取代 `--root`）
2. 告訴使用者：瀏覽器會開啟，請照想展示的順序操作，每換一個重點按 **F9**，做完關掉視窗。
3. 草稿產生後：把所有 `TODO` 換成真的標題與字幕；刪掉多餘的步驟；有 `_note` 的步驟照說明處理；每個場景加一個 `zoom`。
4. 接著同 A 的第 4 到 7 步。

## C 錄影後製

1. 取得錄影檔。使用者可以用任何工具錄（ZoomIt、Xbox Game Bar…）。Windows 上也可以用內附的腳本，它會同時記下滑鼠點擊：
   `powershell -ExecutionPolicy Bypass -File scripts/record-screen.ps1 -Out demo-raw.mp4`（F9 標記換場，F10 結束）
2. `node scripts/demo.js post --video=demo-raw.mp4 --events=demo-raw.events.jsonl --out=draft.json`（沒有滑鼠紀錄就不加 `--events`）
3. 看懂錄了什麼：`node scripts/demo.js frames --video=demo-raw.mp4 --every=3 --out=frames.png`，打開那張圖。
4. 把 `TODO` 換成字幕。有滑鼠紀錄時推近與快轉已經排好；沒有時自己加 `zoom`（`at` 用影片的像素座標）與 `play` 的 `from`、`to`、`rate`。
5. 接著同 A 的第 4 到 7 步。

## 寫字幕的規則

- `caption` 一句話講一個好處，**14 個字以內**，不要句號。例：「右鍵，加入知識庫」。
- `sub` 補一句怎麼做到，20 個字以內，可以不寫。
- 只寫畫面上看得到的事。功能還沒做好、或畫面是示意的，要告訴使用者，不要寫成已經完成。

## 長度

`maxSeconds` 是上限。超過時工具會把整支影片等比例加快；加快超過 1.35 倍會提醒你。這時要刪步驟或場景，不要硬壓。

## 被擋下時

訊息固定四段：哪裡沒過、為什麼、下一步、禁止的捷徑。照「下一步」做。同一步連續三次修不好就停下來，把訊息原文回報給使用者。

## 不要做的事

- 不要自己寫 Playwright、ffmpeg 或剪輯程式來取代這些指令。
- 不要用 `eval` 竄改頁面內容來假裝功能存在。`eval` 只用來準備畫面狀態（例如先捲到某處、切到展示用的分頁）。
- 不要把真實的帳號、金鑰、內部網址、客戶資料錄進去。看總覽圖時順便檢查。
- 不要刪掉做不到的步驟來讓 check 通過；做不到就回報。

## 環境

- 需要 Node.js 18 以上。第一次使用在這個資料夾執行 `npm install`。
- 瀏覽器：優先用 Playwright 的 Chromium（`npx playwright install chromium`）；沒有時自動改用系統的 Edge 或 Chrome。也可以用環境變數指定：`DEMO_BROWSER=msedge`。
- ffmpeg：放在 PATH 裡，或用環境變數 `FFMPEG` 指定路徑，輸出 mp4。沒有時會用 Playwright 自帶的（`npx playwright install ffmpeg`），只能輸出 webm。
- 確認環境可用：`node tests/selftest.js`，會把每條路實際走一遍。

## 目前的狀態

| 項目 | 狀態 |
| --- | --- |
| A 自動線（網頁、圖片來源）、probe、check、render、總覽圖 | 已在 Linux 實測 |
| B 網頁側錄 | 整理步驟的邏輯已測；「真人在開出來的視窗操作」尚未實測 |
| C 錄影後製（post、frames、影片來源） | 已用合成的素材與滑鼠紀錄實測 |
| `scripts/record-screen.ps1` | **已寫好，尚未在 Windows 上執行過** |
| 只用 Playwright 自帶的 ffmpeg 輸出 webm | 已在 Linux 實測 |
| 在 Windows 上執行、用系統 Edge 當瀏覽器 | **尚未實測** |
