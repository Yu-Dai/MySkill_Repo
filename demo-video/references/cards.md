# 說明卡

全螢幕的文字與示意動畫，用來講拍不出來的事：片名、問題、比較、流程、趨勢、未來。用法是場景腳本裡的一行：

```js
await s.card('種類', { 內容 }, { hold: 2.2 });
```

- 動畫播完後會再停 `hold` 秒（預設 2.2）讓觀眾讀完。字多就加長。
- 文字裡用 `*星號*` 包起來的字會上強調色。
- 每一種的 `tag`（上方的小標籤）、`note`（下方的小字註解）都可以省略。
- 內容超出畫面時試跑會擋下來，把文字縮短或把項目減少。
- **示意圖要註明是示意。** `grow`、`spread` 畫的是趨勢與概念，不是量出來的數據，`note` 要寫清楚（例如「示意圖：…」）。`numbers` 只能放真的量過、說得出來源的數字。

## title　片名

```js
await s.card('title', { tagline: '一句話標語', tags: ['重點一', '重點二', '重點三'] });
```

產品名稱與 Logo 取自 `studio.json`。`tags` 最多 4 個，每個 6 個字以內。

## statement　一句主張

```js
await s.card('statement', {
  tag: '現在的問題',
  title: '資料散在*五個地方*',
  lead: '每次找一份文件要問三個人',
  points: ['找不到', '版本不對', '沒人更新'],
  tone: 'bad',
});
```

`tone`：`bad`（紅色打叉，講問題）、`good`（綠色打勾，講好處），不寫是中性。`points` 最多 3 個。

## compare　比較表

```js
await s.card('compare', {
  title: '別人做不到的，*我們補上了*',
  columns: ['做法甲', '做法乙', '產品名'],
  rows: [
    ['能看懂圖表', '✕', '✓', '✓'],
    ['答錯了能修正', '✕', '部分', '✓'],
  ],
  note: '依公開資料整理的功能比較',
});
```

最後一欄是自己，會特別標出。值寫 `'✓'`、`'✕'` 或 4 個字以內的短字。最多 4 欄、6 列。比較的對象與內容要是使用者提供或確認過的，不要自己編。

## steps　一關一關的流程

```js
await s.card('steps', {
  tag: '可靠',
  title: '每一筆都過*三道檢查*',
  steps: [
    { title: '格式', text: '欄位齊不齊' },
    { title: '來源', text: '有沒有出處' },
    { title: '人工確認', text: '看過才合併' },
  ],
});
```

3 到 5 關，每關會依序出現並打勾。`title` 8 個字以內，`text` 20 個字以內。

## numbers　幾個大數字

```js
await s.card('numbers', {
  title: '上線三個月',
  items: [
    { value: '1,240', unit: '份', label: '已整理的文件' },
    { value: '35', unit: '%', label: '查詢時間減少' },
  ],
  note: '統計期間與來源',
});
```

最多 4 個。只放使用者提供、有來源的數字。

## grid　方格清單

```js
await s.card('grid', {
  tag: '下一步',
  title: '這只是*第一步*',
  columns: 4,
  items: [
    { icon: '🔍', text: '判讀紀錄' },
    { icon: '✉', text: '草擬信件' },
    { icon: '📅', text: '預約會議室', alt: true },
  ],
});
```

`icon` 可省略；`alt: true` 的格子用另一個顏色，適合分兩類。最多 8 格，每格 8 個字以內。

## grow　往上的趨勢（示意）

```js
await s.card('grow', {
  tag: '好用',
  title: '手邊的文件，*一份一份疊成知識*',
  items: [['PDF', '規格書'], ['PPT', '教育訓練'], ['XLS', '參數表'], ['MAIL', '客戶信件']],
  xLabel: '加入的文件 →',
  yLabel: '能回答的問題 →',
  note: '示意圖：每加入一份文件，能回答的問題就多一些',
});
```

`items` 每一項是 `[小標籤, 名稱]`，沿著上升的曲線一個一個落下，最多 8 個。小標籤 4 個英數字以內，名稱 5 個字以內。

## spread　由中心向外連線（示意）

```js
await s.card('spread', {
  tag: '能共享',
  title: '一人學到，*團隊享受*',
  points: ['放上共享資料夾', '不需要伺服器'],
  note: '示意圖',
});
```

中心是 Logo（沒有 Logo 時是 `center` 的前三個字，預設取產品名稱），一層層向外連到每個人。`points` 最多 4 個。

## outro　片尾

```js
await s.card('outro', { tagline: '一句話標語', lines: ['聯絡窗口或下一步'] });
```

## custom　自己寫

版型都不合用時才用：

```js
await s.card('custom', {
  seconds: 2,
  html: '<div class="tag a">標籤</div><div class="h2 a" style="--d:.2s">標題</div><div class="lead a" style="--d:.8s">說明</div>',
});
```

`seconds` 是動畫播完要幾秒。可以用的樣式類別：`tag`、`h1`、`h2`、`lead`、`small`、`pill`（加 `good` 或 `bad`）、`row`（橫排容器）；加 `a` 是由下往上淡入、`pop` 是彈出，用 `style="--d:秒數"` 設定延遲。畫面是 1920x1080 的深色底。這裡的文字不會自動跳脫，不要放使用者輸入的原始內容。
