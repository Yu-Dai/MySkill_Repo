// 每一種說明卡都出現一次，用來檢查版型。
module.exports = async (s) => {
  const hold = { hold: 0.3 };
  await s.card('statement', { tag: '現在的問題', title: '訂單散在*三個地方*', lead: '每次出貨要對三次', points: ['漏單', '重複出貨', '查不到'], tone: 'bad' }, hold);
  await s.card('compare', { title: '別人做不到的，*小舖補上了*', columns: ['紙本', '試算表', '小舖訂單'], rows: [['即時庫存', '✕', '部分', '✓'], ['出貨通知', '✕', '✕', '✓'], ['多人同時用', '✕', '✓', '✓']], note: '依常見做法整理' }, hold);
  await s.card('numbers', { title: '測試資料', items: [{ value: '3', unit: '步', label: '建立一張訂單' }, { value: '104', unit: '筆', label: '示範訂單' }], note: '示範數字' }, hold);
  await s.card('grid', { tag: '下一步', title: '這只是*第一步*', columns: 3, items: [{ icon: '📦', text: '庫存提醒' }, { icon: '✉', text: '出貨通知' }, { icon: '📊', text: '月報表', alt: true }] }, hold);
  await s.card('grow', { tag: '累積', title: '訂單*越接越多*', items: [['一月', '開張'], ['二月', '回購'], ['三月', '團購'], ['四月', '批發']], xLabel: '時間 →', yLabel: '訂單 →', note: '示意圖' }, hold);
  await s.card('spread', { tag: '共享', title: '一人建單，*全店看得到*', points: ['門市', '倉庫', '客服'], note: '示意圖' }, hold);
  await s.card('outro', { tagline: '三步建立一張訂單', lines: ['示範專案'] }, hold);
};
