module.exports = async (s) => {
  await s.open('app');
  await s.chip('新增訂單');
  await s.caption('填好品項，*按一下*就送出', '右邊的表單');
  await s.zoom('app', '#f');
  await s.type('app', 'input[name="item"]', '掛耳包 10 入');
  await s.click('app', 'button:has-text("送出訂單")');
  await s.waitFor('app', '#done');
  await s.wide();
  await s.caption('新訂單馬上出現在清單裡');
  await s.zoom('app', '#new-row');
  await s.mark('app', '#new-row');
  await s.pause(1.2);
  await s.unmark();
  await s.wide();
};
