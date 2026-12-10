# 分鏡表欄位

分鏡表是一份 JSON。檔案裡的相對路徑都以分鏡表所在的資料夾為準。

```json
{
  "title": "產品名稱",
  "tagline": "片頭的一句話",
  "outro": "片尾的一句話",
  "logo": "assets/logo.png",
  "maxSeconds": 30,
  "layout": "split",
  "serve": { "root": "ui" },
  "sources": { "app": { "page": "/index.html", "size": [900, 700] } },
  "scenes": [
    { "source": "app", "caption": "想到就記下來", "sub": "輸入後按 Enter。", "steps": [] }
  ]
}
```

## 最上層

| 欄位 | 必填 | 說明 |
| --- | --- | --- |
| `title` | 建議 | 片頭與片尾的大字。不寫就沒有片頭片尾 |
| `tagline`、`outro` | 否 | 片頭、片尾標題下方的一句話 |
| `logo` | 否 | 圖檔路徑，建議去背 PNG |
| `maxSeconds` | 建議 | 長度上限，超過會整支等比例加快 |
| `layout` | 否 | `split`（預設）：畫面在左、字幕在右，適合直式或接近正方形的視窗。`wide`：畫面在上、字幕在下，適合整個螢幕的錄影或很寬的頁面 |
| `output` | 否 | 輸出檔名，預設 `demo.mp4` |
| `serve` | 網頁來源需要 | 見下 |
| `sources` | 是 | 畫面來源，代號只能用小寫英數與連字號 |
| `scenes` | 是 | 場景，依序播放 |
| `theme` | 否 | 顏色，可用的鍵：`bg0`、`bg1`、`glow1`、`glow2`、`glow3`、`accent`。例：`{ "accent": "#ff8787" }` |
| `introSeconds`、`outroSeconds` | 否 | 片頭、片尾停留秒數，預設 1.6、1.9 |

## serve：網頁從哪裡來

| 欄位 | 說明 |
| --- | --- |
| `root` | 靜態網頁的資料夾 |
| `proxy` | 已經在跑的開發伺服器，例如 `http://localhost:3000` |
| `overrides` | 把某個網址換成另一個本機檔案，例如 `{ "/js/data.js": "demo-data.js" }`。用來換上示範資料，不用改專案的檔案 |

`root` 和 `proxy` 可以同時寫：先找 `overrides`，再找 `root`，都沒有才轉給 `proxy`。

## sources：畫面來源

每個來源剛好寫 `page`、`image`、`video` 其中一個。

| 欄位 | 說明 |
| --- | --- |
| `page` | 網頁的路徑，例如 `/settings.html?tab=kb`。要寫 `size` |
| `image` | 截圖檔。步驟只能用 `at` 指定位置 |
| `video` | 錄影檔。步驟用 `play` 播放 |
| `size` | `[寬, 高]`。網頁必填，建議和產品實際的視窗大小一樣 |
| `frameless` | `true` 時不畫白色卡片與陰影，適合浮在桌面上的小元件 |
| `at` | `[x, y]`，視窗中心在舞台上的位置。預設放在演出區正中間 |
| `scale` | 最大放大倍數，預設 1.25 |

所有來源一開始就會載入，並在整支影片中保留狀態：第 3 個場景再用到同一個來源時，會接著第 1 個場景結束時的樣子。

## scenes：場景

| 欄位 | 必填 | 說明 |
| --- | --- | --- |
| `source` | 是 | 這個場景顯示哪個來源 |
| `caption` | 是 | 字幕大字，14 字以內 |
| `sub` | 否 | 字幕小字 |
| `steps` | 否 | 步驟，依序執行 |
| `backdrop` | 否 | `true` 時在後面放一個示意的工作視窗，適合展示「浮在其他程式上面」的元件 |
| `hold` | 否 | 步驟做完後多停幾秒，預設 0.5 |

連續兩個場景用同一個來源時，視窗會留在原地，只換字幕。

## steps：步驟

`target` 是頁面裡的 selector，用 `probe` 指令查，不要猜。符合多個元素時在後面加 ` >> nth=0`（第一個）或 ` >> nth=-1`（最後一個）。

| do | 欄位 | 做什麼 |
| --- | --- | --- |
| `click` | `target` | 游標移過去並點擊 |
| `type` | `target`、`text`；選填 `enter`、`clear`、`delay` | 點進輸入框並逐字輸入。`enter: true` 輸入完按 Enter；`clear: true` 先清空；`delay` 是每個字的毫秒數 |
| `press` | `key`；選填 `target` | 按一個鍵，例如 `Enter`、`Escape`、`Control+K` |
| `hover` | `target` | 游標移過去停一下 |
| `scroll` | `target` | 把元素捲到畫面中間 |
| `wait` | `seconds` | 停幾秒 |
| `waitFor` | `target`；選填 `state`、`timeout` | 等元素出現（`visible`，預設）或消失（`hidden`）。用在等產品回應 |
| `zoom` | `target` 或 `at`；選填 `scale`、`hold` | 平滑推近。`hold` 是推近後停留的秒數，預設 1.2 |
| `unzoom` | | 拉回全景。場景結束時會自動拉回，通常不用寫 |
| `keys` | `keys`；選填 `hold` | 在畫面上顯示按鍵提示，例如 `["Ctrl", "Alt", "Space"]` |
| `eval` | `js` | 在來源頁面裡執行一段 JavaScript，只用來準備畫面狀態 |
| `play` | 選填 `from`、`to`、`rate` | 影片來源：從 `from` 播到 `to`（秒），`rate` 是倍速。不寫就接著目前位置播到最後 |
| `point` | `at` | 圖片或影片來源：游標移到 `[x, y]` |
| `tap` | `at`；選填 `move` | 圖片或影片來源：在 `[x, y]` 顯示點擊的漣漪。`move: false` 時不移動假游標（錄影裡已經有真的游標） |

`at` 的座標是來源自己的像素：網頁是 CSS 像素，圖片與影片是原始解析度的像素。

以底線開頭的欄位（`_t`、`_note`、`_text`）是工具留下的備註，不影響執行，處理完可以刪掉。

## 滑鼠紀錄的格式（C 錄影後製）

每行一個 JSON：

```
{"type":"meta","width":1920,"height":1080,"offset":0}
{"type":"down","t":3.42,"x":812,"y":455}
{"type":"mark","t":9.1}
```

`t` 是從錄影開始算的秒數，`x`、`y` 是螢幕像素。`meta.region`（`{x, y, width, height}`）用在只錄螢幕的一部分時。時間對不準時，`post` 加 `--offset=秒數` 整體平移。
