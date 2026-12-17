---
name: demo-video
description: 把螢幕錄影做成有商業影片質感的展示短片（漸層背景、圓角視窗、平滑推近、字幕、片頭片尾），輸出 1080p 影片。只要使用者要做 demo 影片、展示影片、產品介紹短片、功能導覽影片，或說「幫我錄一段展示」「把這個功能拍成影片」「螢幕錄影太陽春想要好看一點」，就使用。流程固定：啟動錄影讓使用者自己操作一遍，錄完由你寫字幕並輸出影片。
---

# demo-video

流程只有一條：**使用者錄一遍 → 工具產生草稿 → 你填字幕 → 輸出影片**。

錄影、剪輯、合成都是寫好的程式。你只做兩件事：照順序執行下面的指令、把草稿裡的 `TODO` 換成字幕。不要自己寫錄影或剪輯的程式。

所有指令都在這個 skill 的資料夾執行。

## 步驟

### 1. 先問使用者

- 產品名稱、一句話標語
- 影片長度上限（沒意見就用 60 秒）

### 2. 開始錄影

```
node scripts/demo.js record --out=demo-raw.mp4
```

這個指令會在背景啟動錄影，**確認真的開始錄了才會返回**（大約 6 秒）。使用者會看到螢幕中間倒數 3、2、1，聽到一聲長嗶後開始錄。

- 印出「錄影已經開始」：把它印的操作說明轉告使用者（Ctrl+Alt+F9 換場、Ctrl+Alt+F10 結束），然後**停下來等使用者說「錄好了」**。
- 被擋下：錄影**沒有**開始。把訊息裡「哪裡沒過」的內容原文回報給使用者，再照訊息的「下一步」做（通常是請使用者到 `scripts` 資料夾雙擊 `record.cmd`，或改用電腦上現有的錄影工具）。

不要在沒看到「錄影已經開始」的情況下告訴使用者已經在錄了。

### 3. 產生草稿

```
node scripts/demo.js post --video=demo-raw.mp4 --out=draft.json --max=60
```

`--max` 是長度上限的秒數。滑鼠紀錄會自動找到，推近和快轉會依點擊位置排好。

### 4. 看錄了什麼

```
node scripts/demo.js frames --video=demo-raw.mp4 --out=frames.png
```

打開 `frames.png`，對照草稿裡每個場景的時間（`play` 的 `from`、`to`），弄清楚每個場景在做什麼。

### 5. 填字幕

打開 `draft.json`，只改這些地方：

- `title`、`tagline`：使用者給的產品名稱與標語
- 每個場景的 `caption`：一句話講一個好處，**14 個字以內**，不要句號。例：「右鍵，加入知識庫」
- 每個場景的 `sub`：補一句怎麼做到，20 個字以內，可以留空

只寫畫面上看得到的事。`steps` 已經排好，不需要動；想調整時再看 `references/storyboard.md`。

### 6. 檢查

```
node scripts/demo.js check draft.json
```

沒過就照訊息的「下一步」修正後重跑。

### 7. 輸出

```
node scripts/demo.js render draft.json --out=demo.mp4
```

會輸出影片和一張總覽圖 `demo-sheet.png`。打開總覽圖逐格確認：

- 這個場景要強調的東西在畫面裡、看得清楚
- 字幕沒有擠成三行以上
- 畫面裡沒有不該公開的東西（帳號、金鑰、內部網址、客戶資料）

有問題就改 `draft.json`，重跑第 6、7 步。

### 8. 交給使用者

附上影片路徑和各段秒數。

## 被擋下時

錄影相關的紀錄都在錄影檔旁邊：`demo-raw.record.log`（錄影程式走到哪一步）、`demo-raw.record.out.log`（PowerShell 印出的訊息）與 `demo-video-ffmpeg.log`（ffmpeg 的訊息）。

訊息固定四段：哪裡沒過、為什麼、下一步、禁止的捷徑。照「下一步」做。同一步連續三次修不好就停下來，把訊息原文回報給使用者。

## 不要做的事

- 不要自己寫 PowerShell、ffmpeg 或剪輯程式來取代這些指令。
- 不要修改 `scripts/` 裡的檔案。指令出錯時把訊息原文回報給使用者。
- 不要在使用者說錄好之前執行 `post`。
- 不要刪掉場景或步驟來讓 check 通過；做不到就回報。

## 環境

**不用安裝任何東西**，也不要執行 `npm install`。需要的元件都在 `vendor/` 裡：

- ffmpeg：隨附 Windows 版，第一次使用時自動解壓縮（約 10 秒）。
- 瀏覽器：用電腦上原本就有的 Edge 或 Chrome。

電腦上只需要有 Windows 與 Node.js 20 以上。

- 確認環境可用：`node tests/selftest.js`（不含錄影那一步）。
- 使用者已經有錄好的影片時，跳過第 2 步，從第 3 步開始；沒有滑鼠紀錄就不會自動推近，要照 `references/storyboard.md` 自己加 `zoom`。
- 隨附元件的版本與授權見 `vendor/README.md`。

## 目前的狀態

| 項目 | 狀態 |
| --- | --- |
| `post`、`frames`、`check`、`render`、總覽圖 | 已在 Linux 用合成的錄影與滑鼠紀錄實測（含隨附 ffmpeg 同版本的 Linux 建置） |
| `record`（`scripts/record-screen.ps1`、`scripts/record.cmd`） | 語法與失敗時的回報已檢查，**尚未在 Windows 上實際錄過** |
| 在 Windows 上執行整個流程（隨附的 ffmpeg.exe、系統 Edge） | **尚未實測** |
