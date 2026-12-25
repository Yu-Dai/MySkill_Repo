module.exports = async (s) => {
  await s.card('steps', { tag: '流程', title: '每張訂單都走*同一條路*', steps: [{ title: '填寫', text: '品項與數量' }, { title: '檢查', text: '庫存夠不夠' }, { title: '出貨', text: '通知客人' }] }, { hold: 1 });
};
