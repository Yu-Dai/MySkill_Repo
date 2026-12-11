# QuickNote

工作時隨手記，之後一鍵交給 AI 整理成主題筆記。

## 怎麼用

1. **叫出隨手記**：按 `Alt+`\`（可在設定裡改）。游標已經在裡面，直接打字或 `Ctrl+V` 貼圖。
2. **寫完就關**：按 `Esc`。沒有存檔鈕，內容自動儲存，下次叫出來還是同一頁。
3. **換一頁記別的事**：按 ＋ 或 `Ctrl+N` 新增一頁，用左右箭頭按鈕或 `Alt+←`／`Alt+→` 翻頁。
4. **整理**：按「整理」，選「整理這一頁」或「整理全部」。
5. **看結果**：筆記本會打開整理結果。綠色是這次新增的內容，可以直接點進去改字；上方可以換主題或換整理方式。
6. **存檔**：筆記進筆記本，整理過的隨手記頁面清掉。不滿意可以按「復原」。不想動到原本的筆記時，按「另存成新筆記」，整理結果會存成獨立的一份。

之後再記到同一件事，AI 會併進同一份筆記。

## 在筆記本裡寫筆記

打開筆記就能直接改，沒有編輯模式，也沒有存檔鈕，停手不到一秒就自動儲存。

| 想做的事 | 做法 |
| --- | --- |
| 復原、重做 | `Ctrl+Z`、`Ctrl+Y`，或右上角的箭頭 |
| 小節標題 | 行首打 `##` 加空白（子小節用 `###`） |
| 清單 | 行首打 `-` 或 `1.` 加空白 |
| 待辦 | 行首打 `[ ]` 加空白；點方框打勾 |
| 程式碼區塊 | 行首打 ``` 加空白 |
| 粗體、行內碼 | `Ctrl+B`，或用 `**字**`、`` `字` `` |
| 顏色、螢光、大小、連結 | 選取文字，上方會浮出工具列 |
| 重點框、表格、圖片說明 | 按右鍵 |
| 貼上文字 | `Ctrl+V`，或按右鍵選貼上 |
| 貼圖 | 直接 `Ctrl+V` 或把圖檔拖進來 |

文字顏色（紅、藍、綠、橘、灰）、螢光（黃、綠、藍）和大小（大、一般、小）都是固定的幾種，不能自訂色碼，這樣筆記的外觀才會一致，知識庫的 Markdown 也不會夾雜樣式。

側邊欄：

- 按 `Ctrl+\` 或側邊欄右上角的按鈕收起、展開。
- 在筆記上按右鍵：在檔案總管中顯示、複製內容、改名、移到其他分類、刪除。
- 把筆記拖到分類名稱上可以換分類；在分類名稱上按右鍵可以改分類名稱。
- 刪除的筆記會進「最近刪除」，保留 30 天，期間可以還原。

## 安裝（Windows）

需要 Python 3.11 以上，以及 Windows 10/11 內建的 WebView2（Edge 的元件，一般已經裝好）。不需要 Node.js。

1. 安裝 [Python](https://www.python.org/downloads/windows/)，安裝時勾選「Add python.exe to PATH」。
2. 雙擊 `start.bat`。第一次會在這個資料夾建立 `.venv` 並安裝三個套件（pywebview、pystray、pillow），之後直接啟動。
3. 在跳出的設定視窗填模型資料，按「測試連線」。

公司網路裝不了套件時，在這個資料夾開命令提示字元，自己執行安裝再雙擊 `start.bat`：

```
.venv\Scripts\python -m pip install -r requirements.txt --proxy http://<代理伺服器>:<埠>
.venv\Scripts\python -m pip install -r requirements.txt --trusted-host pypi.org --trusted-host files.pythonhosted.org --trusted-host pypi.python.org
```

第一行給需要代理伺服器的網路，第二行給憑證被公司設備替換、出現 SSL 錯誤的網路。公司有內部套件庫的話改用 `-i <內部套件庫網址>`。

App 會常駐在右下角系統匣，再執行一次 `start.bat` 會叫出已經在執行的那一個。出問題時看記錄檔：`%LOCALAPPDATA%\QuickNote\quicknote.log`。

## 給沒有安裝 Python 的同事用

打包成一個資料夾，對方解壓縮後雙擊 `QuickNote.exe` 就能用，不需要 Python，也不需要安裝。

1. 在已經能正常執行的這台電腦上，雙擊 `packaging\build.bat`（第一次會安裝 PyInstaller）。
2. 完成後把整個 `dist\QuickNote` 資料夾壓縮起來交給同事。資料夾裡的檔案要放在一起，不能只拿 exe。

對方的電腦需要 Windows 10/11 與 WebView2（Edge 的元件，一般已經裝好）。每個人的設定、金鑰與筆記都存在自己的電腦上，不會跟著資料夾帶過去。公司的防毒或應用程式管控可能會攔沒有簽章的 exe，被攔的話需要請 IT 放行。這份打包設定只在 Linux 上試過，還沒在 Windows 上實際跑過。

## 模型設定

連線方式與 Deska 相同，使用 OpenAI 相容的 `/chat/completions`。

| 欄位 | 說明 |
| --- | --- |
| 模型 URL | 只填到 `/v1`，例如 `https://llm.example.com/v1` |
| 模型名稱 | 端點上的模型代號 |
| API Key | 留空表示不改。用 Windows 的 DPAPI 加密後存在 `%LOCALAPPDATA%\QuickNote\settings.json`，不會放進筆記資料夾 |
| API Key Header | 留空時金鑰放在 `Authorization: Bearer`；閘道要求別的 header（例如 `api-key`）時填在這裡 |
| Context length、Max output tokens | 模型的上下文長度與單次輸出上限。用來決定多長的筆記不讓模型重寫 |
| 逾時秒數 | 連線上超過這個秒數沒有任何資料就放棄，並自動重試一次。預設 300 |
| 模型看得懂圖片 | 勾選後整理時會把貼上的圖片一起送給模型 |

- 連模型時**不經過系統的代理伺服器**，直接連到模型 URL。
- 每個請求開一條新連線，避免公司網路設備切斷閒置連線後請求卡住。
- 模型的思考內容（`reasoning_content`、`<think>`）不會進筆記。
- 輸出被長度上限截斷時會直接報錯，不會把不完整的內容存成筆記。
- 整理時，隨手記的內容與相關的舊筆記會送到你設定的模型端點，不會送到其他地方。

## 整理方式

| 程度 | AI 可以做的事 |
| --- | --- |
| 只排版歸類 | 原字不改，只決定放哪個小節、用什麼元件 |
| 修正語句（預設） | 修錯字、讓句子通順，不刪減 |
| 濃縮改寫 | 合併重複、精簡內容，事實全部保留 |
| 可自行補充 | 同上，另外可以補充背景說明，補充的內容會放在「AI 補充」框裡 |
| 自訂 Prompt | 用你自己寫的整理要求 |

預設程度在設定裡選，預覽時可以臨時換。

## 資料放在哪

預設在「文件\QuickNote」，可在設定裡改。全部是一般檔案：

```
notes/<分類>/<主題>.html   整理後的筆記，可直接用瀏覽器開
kb/<分類>/<主題>.md        給知識庫用的 Markdown，每次存檔自動同步
assets/                    貼上的圖片
pages.json                 還沒整理的隨手記
archive/                   整理過的隨手記原文，永久留底
.history/                  每次覆寫筆記前的備份
.trash/                    最近刪除的筆記，30 天後自動清掉
```

筆記的 HTML 只用固定的一組元件（小節、清單、待辦、表格、程式碼、圖片、重點框、收合），沒有行內樣式，外觀由樣式表決定。存檔前會過濾掉不在名單上的內容。

## 模型出錯時的保護

- 隨手記的每一行、每一張圖都會被歸到某個主題；模型漏掉的會由程式補回去。
- 併入現有筆記時，如果模型的輸出明顯變短或弄丟舊圖片，就不採用：舊筆記保持原樣，新內容以原文附在最後，並在預覽時提示。
- 很長的筆記（約 8000 字以上）不讓模型重寫，只附加新段落。
- 預覽階段不會寫入任何東西；模型連線失敗時隨手記原封不動。
- 每次整理都可以復原一次。

## 開發

```
python -m quicknote              啟動（開發時會跳出命令視窗；--settings、--notebook 可直接開對應視窗）
python -m quicknote.devserver    不開視窗，在瀏覽器裡用同一套介面（http://127.0.0.1:8766/sticky.html）
python -m unittest discover -s tests -t .    用假的模型端點測試資料層、設定、連線與整理流程
npm run check                    用 sam-brand 的檢查腳本檢查三個視窗
npm run build:editor             改過 editor/ 之後重新打包編輯器
```

後兩個指令需要 Node.js（先 `npm install`），只有開發介面時才用得到，一般使用不需要。開發伺服器只接受本機連線、沒有身分驗證，沒有系統匣與全域快捷鍵，任何作業系統都能跑，適合改介面與自動化測試。

| 檔案 | 內容 |
| --- | --- |
| `quicknote/store.py` | 檔案讀寫、復原、知識庫同步 |
| `quicknote/organizer.py` | 整理流程與提示詞。要調整 AI 的行為改這裡 |
| `quicknote/modelclient.py` | 連模型端點的方式 |
| `quicknote/settings.py`、`quicknote/secretstore.py` | 設定與金鑰加密 |
| `quicknote/core.py`、`quicknote/bridge.py` | 應用程式邏輯，以及介面可以呼叫的方法 |
| `quicknote/winapp.py`、`quicknote/hotkey.py`、`quicknote/osutil.py` | 視窗、系統匣、快捷鍵、剪貼簿、開機自動啟動 |
| `ui/bridge.js` | 介面與背景程式之間的橋接（`window.api`） |
| `ui/common.js` | 自訂控制項、內容過濾、Markdown 轉換 |
| `editor/index.js` | 編輯器設定（TipTap）。打包後的成品是 `ui/vendor/editor.js`，已經放在倉庫裡 |
| `ui/note.css` | 筆記元件的外觀 |
| `ui/assets/` | 從 `sam-brand` 複製的品牌資產，不要直接改 |

介面遵守 `sam-brand` 的規範：顏色只用品牌代號、每個視窗有 Logo、不連外、不用瀏覽器原生控制項。更新品牌資產請執行 `node ../sam-brand/scripts/new.js assets ui`。

編輯器使用 TipTap 與 ProseMirror（MIT 授權），授權聲明在 `ui/vendor/LICENSES.md`。
