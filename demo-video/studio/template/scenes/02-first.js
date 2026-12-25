// 第一個操作場景的骨架。先執行 look 指令看有哪些元素，再把選擇器換成真的。
module.exports = async (s) => {
  await s.open('app');
  await s.chip('第一個重點');
  await s.caption('這一段要讓觀眾記住的一句話', '補充一句怎麼做到');

  // 下面這一行會列出視窗裡可以操作的元素，然後停在這裡。寫好後面的步驟就刪掉它。
  await s.look('app');

  // await s.click('app', 'button:has-text("新增")');
  // await s.type('app', 'input[name="title"]', '要打的字');
  // await s.waitFor('app', 'text=完成');
  // await s.zoom('app', '.result');
  // await s.mark('app', '.result');
  // await s.pause(2);
  // await s.wide();
};
