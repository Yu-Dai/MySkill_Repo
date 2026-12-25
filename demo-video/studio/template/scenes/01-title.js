// 片名卡。說明卡的種類與內容寫法見 references/cards.md。
module.exports = async (s) => {
  await s.card('title', {
    name: '__NAME__',
    tagline: '__TAGLINE__',
    tags: ['重點一', '重點二', '重點三'],
  });
};
