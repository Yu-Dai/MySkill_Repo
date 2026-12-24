# 分鏡表欄位

`post` 產生的草稿就是分鏡表（一份 JSON）。下面範例裡括號中的字只是說明欄位放什麼，不是可以用的內容。通常只需要填字幕；要調整推近或剪掉片段時再看這份說明。檔案裡的相對路徑都以分鏡表所在的資料夾為準。

```json
{
  "title": "（產品名稱）",
  "tagline": "（片頭的一句話）",
  "outro": "（片尾的一句話）",
  "logo": "logo.png",
  "maxSeconds": 60,
  "layout": "wide",
  "sources": { "footage": { "video": "demo-raw.mp4" } },
  "scenes": [
    {
      "source": "footage",
      "_frames": "draft-frames/scene-01.png",
      "_time": "0.0–14.0 秒",
      "seen": "（圖裡實際看到的事）",
      "caption": "（這個場景的字幕）",
      "sub": "（補充的一句話，可以留空）",
      "steps": [
        { "do": "play", "from": 0, "to": 3.2 },
        { "do": "zoom", "at": [812, 455], "scale": 1.5, "hold": 0 },
        { "do": "play", "from": 3.2, "to": 4.2 },
        { "do": "tap", "at": [812, 455], "move": false },
        { "do": "play", "from": 4.2, "to": 5.7 },
        { "do": "unzoom" },
        { "do": "play", "from": 5.7, "to": 14, "rate": 6 }
      ]
    }
  ]
}
```

## 最上層

| 欄位 | 說明 |
| --- | --- |
| `title` | 片頭與片尾的大字。不寫就沒有片頭片尾 |
| `tagline`、`outro` | 片頭、片尾標題下方的一句話，可以留空 |
| `logo` | 圖檔路徑，建議去背 PNG。可以不寫 |
| `maxSeconds` | 長度上限。超過時整支等比例加快；加快超過 1.35 倍會提醒，這時要刪內容，不要硬壓 |
| `layout` | `wide`：畫面在上、字幕在下，整個螢幕的錄影用這個（草稿的預設）。`split`：畫面在左、字幕在右 |
| `motion` | 換段時整個畫面的轉場：`calm`（不轉場，預設）、`fade`（淡入淡出）、`push`（推移）、`zoom`（縮放）、`card`（章節卡：先全螢幕顯示下一段的編號與主字幕） |
| `output` | 輸出檔名，預設 `demo.mp4` |
| `sources` | 錄影檔，草稿已經填好 |
| `scenes` | 場景，依序播放 |
| `theme` | 顏色，可用的鍵：`bg0`、`bg1`、`glow1`、`glow2`、`glow3`、`accent`、`ink`、`ink2`（文字顏色，淺色背景時用）。例：`{ "accent": "#ff8787" }` |
| `introSeconds`、`outroSeconds` | 片頭、片尾停留秒數，預設 1.6、1.9 |

## scenes：場景

| 欄位 | 說明 |
| --- | --- |
| `source` | 固定是 `footage` |
| `seen` | 你看圖後寫下的描述：圖裡實際發生了什麼。不會出現在影片裡，但沒填會被 check 擋下 |
| `caption` | 字幕大字，14 字以內，必填 |
| `sub` | 字幕小字，可以留空 |
| `steps` | 步驟，依序執行 |
| `hold` | 步驟做完後多停幾秒 |
| `_frames`、`_time`、`_point`、`_log` | 工具留下的備註：這個場景的圖在哪裡、對應錄影的哪一段、使用者說這一段想講的重點、這一段量到的操作與畫面變化。不影響輸出 |
| `_range` | `[開始秒數, 結束秒數]`：這個場景用錄影的哪一段。改了之後要執行 `arrange`，`steps` 才會跟著重排 |
| `_speed` | 整段的播放速度，1 到 8，不寫就是 1。改了之後要執行 `arrange` |
| `part` | 只出現在「切成小段」的草稿：這個小段屬於第幾個重點，0 是無關。`arrange` 之後就不會再有這個欄位；還留著的話 check 會擋下 |

想重新裁切或加速時改 `_range`、`_speed` 再執行 `node scripts/demo.js arrange draft.json`，不要直接改 `steps` 裡的秒數：`arrange` 會依最上層的 `_cams`（每一次放大）、`_busy`（使用者在忙的時間，不快轉）和 `_clicks` 重新排推近和快轉，手改的 `steps` 會被蓋掉。想改放大的時間、位置或大小，改 `_cams` 再執行 `arrange`。

最上層另外有幾個工具用的欄位：`_duration`（錄影長度）、`_clicks`（錄影時的滑鼠點擊）、`_points`（使用者列的重點）、`_off`（被剪掉的段落，審片頁的時間軸上可以放回來）、`_zoom`（審片頁選的推近強弱）、`_cams`（每一次放大：`from`、`to` 是錄影秒數，`x`、`y` 是中心，`scale` 是倍數）、`_busy`（使用者在操作的時間）、`_maybe`（沒人操作卻自己變的地方，`show` 要填 `"yes"` 或 `"no"`，填完執行 `arrange`）。除了照上面的方式改 `_range`、`_speed`、`_cams` 和填 `_maybe` 的 `show`，這些都不需要動。

## steps：步驟

| do | 欄位 | 做什麼 |
| --- | --- | --- |
| `play` | `from`、`to`；選填 `rate` | 把錄影從 `from` 播到 `to`（秒）。`rate` 是倍速，用來快轉等待的空檔 |
| `zoom` | `at`；選填 `scale`、`hold` | 平滑推近到 `[x, y]`。`hold` 是推近後停留的秒數；後面緊接著 `play` 時設 0 |
| `unzoom` | | 拉回全景。場景結束時會自動拉回 |
| `tap` | `at`；選填 `move` | 在 `[x, y]` 顯示點擊的漣漪。`move: false` 表示不另外畫游標（錄影裡已經有） |
| `wait` | `seconds` | 畫面停住幾秒 |

`at` 是錄影原始解析度的像素座標。`frames` 指令最後一行會說明怎麼從抽格圖換算。

常見的調整：

- **剪掉一段**：把那段 `play` 刪掉，或把前一個 `play` 的 `to`、後一個的 `from` 改掉。
- **等待太久**：在那段 `play` 加 `"rate": 4`。
- **想強調別的地方**：在對應的 `play` 前面加一個 `zoom`。
- **換場的位置不對**：把步驟搬到前一個或後一個場景，時間要保持由小到大。

## 滑鼠紀錄的格式

`record` 會在錄影檔旁邊寫出同名的 `.events.jsonl`，`post` 會自動讀它。每行一個 JSON：

```
{"type":"meta","tool":"record-screen","target":"screen","region":{"x":0,"y":0,"width":2560,"height":1440}}
{"type":"down","t":3.42,"x":812,"y":455}
{"type":"move","t":3.9,"x":640,"y":300}
{"type":"key","t":4.6}
{"type":"key","t":7.2,"combo":"Ctrl+S"}
{"type":"mark","t":9.1}
{"type":"end","t":31.75}
```

`t` 是秒數，`x`、`y` 是螢幕座標。`down` 是按下滑鼠左鍵，`up` 是放開（按下後移了一段才放開就是拖曳），`win` 是鎖定視窗錄影時那個視窗的位置與大小（`x`、`y`、`w`、`h`，每次改變記一筆；這種錄影錄的是整個螢幕，`post` 會照 `win` 裁成視窗，另存成 `<檔名>.window.mp4`，草稿用的是裁好的那一支），`move` 是滑鼠移動後的位置，`key` 是按了鍵盤：一般按鍵只記時間、**不記是哪個鍵**（所以打了什麼字不會被存下來），和 Ctrl、Alt、Win 一起按的快捷鍵才記名稱。`region` 是錄下來的那塊範圍在整個桌面上的位置（第二個螢幕在主螢幕左邊時 `x` 會是負的）。`end` 是按下結束的時間，`post` 用它和影片長度對齊時間；推近的時間點還是偏掉時，`post` 加 `--offset=秒數` 手動平移（正數表示點擊往後移）。
