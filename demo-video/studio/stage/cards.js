/* 說明卡的版型。每一種收一份資料，回傳 { html, seconds }；seconds 是動畫播完需要的時間。文字一律跳脫，*星號* 包起來的字上強調色。 */
(() => {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = (s) => esc(s).replace(/\*([^*]+)\*/g, '<em>$1</em>');
  const head = (d, cls = 'h2') => `${d.tag ? `<div class="tag a">${esc(d.tag)}</div>` : ''}<div class="${cls} a" style="--d:.15s">${fmt(d.title)}</div>${d.lead ? `<div class="lead a" style="--d:.7s">${fmt(d.lead)}</div>` : ''}`;
  const note = (d, at) => (d.note ? `<div class="small a" style="--d:${at}s">${fmt(d.note)}</div>` : '');
  const cjk = (s) => /[\u3400-\u9fff]/.test(s || '');

  const T = {
    /** 片名：{ name, tagline, tags: [] } */
    title(d) {
      const brand = window.stage.brand();
      const name = d.name || brand.name;
      const logo = brand.logo ? `<img class="biglogo pop" src="${brand.logo}">` : '';
      const tags = (d.tags || []).map((t, i) => `<span class="pill pop" style="--d:${(1.3 + i * 0.22).toFixed(2)}s">${fmt(t)}</span>`).join('');
      return { html: `${logo}<div class="wordmark a${cjk(name) ? ' cjk' : ''}" style="--d:.2s">${esc(name)}</div>${d.tagline ? `<div class="lead a" style="--d:.8s;font-size:44px">${fmt(d.tagline)}</div>` : ''}${tags ? `<div class="row">${tags}</div>` : ''}`, seconds: 1.8 + (d.tags || []).length * 0.22 };
    },
    /** 一句主張加幾個重點：{ tag, title, lead, points: [], tone: bad|good|plain } */
    statement(d) {
      const tone = ['bad', 'good'].includes(d.tone) ? ' ' + d.tone : '';
      const points = (d.points || []).map((t, i) => `<span class="pill${tone} pop" style="--d:${(1.4 + i * 0.4).toFixed(2)}s">${fmt(t)}</span>`).join('');
      return { html: `${head(d, 'h1')}${points ? `<div class="row">${points}</div>` : ''}${note(d, 1.8 + (d.points || []).length * 0.4)}`, seconds: 1.9 + (d.points || []).length * 0.4 };
    },
    /** 比較表：{ title, columns: [別人…, 自己], rows: [[項目, 值…]], note }；值寫 ✓、✕ 或短字。 */
    compare(d) {
      const cols = d.columns || [], rows = d.rows || [];
      const cell = (v) => (v === '✓' || v === true ? '<td class="o">✓</td>' : v === '✕' || v === false ? '<td class="x">✕</td>' : `<td class="t">${fmt(v)}</td>`);
      const head2 = `<tr style="--i:0"><th></th>${cols.map((c, i) => `<th${i === cols.length - 1 ? ' class="me"' : ''}>${esc(c)}</th>`).join('')}</tr>`;
      const body = rows.map((r, i) => `<tr style="--i:${i + 1}"><td>${fmt(r[0])}</td>${r.slice(1).map(cell).join('')}</tr>`).join('');
      return { html: `${head(d)}<table class="cmp">${head2}${body}</table>${note(d, 0.9 + rows.length * 0.28)}`, seconds: 1.4 + rows.length * 0.28 };
    },
    /** 一關一關的流程：{ tag, title, steps: [{ title, text }], note } */
    steps(d) {
      const steps = d.steps || [];
      const html = steps.map((s, i) => `<div class="gate a" style="--d:${(0.6 + i * 0.55).toFixed(2)}s"><div class="n">${String(i + 1).padStart(2, '0')}</div><h3>${fmt(s.title)}</h3><p>${fmt(s.text || '')}</p><div class="st">✓</div></div>`).join('');
      return { html: `${head(d)}<div class="gates">${html}</div>${note(d, 1.4 + steps.length * 0.55)}`, seconds: 2 + steps.length * 0.55 };
    },
    /** 幾個大數字：{ tag, title, items: [{ value, unit, label }], note } */
    numbers(d) {
      const items = d.items || [];
      const html = items.map((s, i) => `<div class="stat pop" style="--d:${(0.7 + i * 0.35).toFixed(2)}s"><b>${esc(s.value)}${s.unit ? `<small>${esc(s.unit)}</small>` : ''}</b><span>${fmt(s.label)}</span></div>`).join('');
      return { html: `${head(d)}<div class="stats">${html}</div>${note(d, 1.2 + items.length * 0.35)}`, seconds: 1.6 + items.length * 0.35 };
    },
    /** 方格清單：{ tag, title, items: [{ icon, text, alt }], columns, note } */
    grid(d) {
      const items = d.items || [], cols = d.columns || Math.min(4, items.length || 1);
      const html = items.map((s, i) => `<div class="pop${s.alt ? ' alt' : ''}" style="--d:${(0.7 + i * 0.18).toFixed(2)}s">${s.icon ? `<small>${esc(s.icon)}</small>` : ''}${fmt(s.text)}</div>`).join('');
      return { html: `${head(d)}<div class="tiles" style="grid-template-columns:repeat(${cols},1fr)">${html}</div>${note(d, 1.2 + items.length * 0.18)}`, seconds: 1.6 + items.length * 0.18 };
    },
    /** 往上的趨勢示意：{ tag, title, items: [[標籤, 名稱]], xLabel, yLabel, note }，最多 8 個。 */
    grow(d) {
      const P = (t) => [110 + 1300 * t, 470 - 350 * Math.pow(t, 1.9)];
      const line = 'M' + Array.from({ length: 61 }, (_, i) => P(i / 60).map((v) => v.toFixed(1)).join(' ')).join('L');
      const items = (d.items || []).slice(0, 8), n = Math.max(1, items.length);
      const marks = items.map((it, i) => {
        const t = n === 1 ? 0.5 : 0.08 + i * (0.86 / (n - 1)), [x, y] = P(t);
        return `<g class="gdoc" style="--d:${(0.9 + t * 4.2).toFixed(2)}s" transform="translate(${x.toFixed(0)} ${y.toFixed(0)})"><line y1="0" y2="${(470 - y).toFixed(0)}" class="drop"/><circle r="9" class="dot"/><g transform="translate(-70 ${-116 - (i % 2) * 30})"><g class="tile"><rect width="140" height="88" rx="14" class="tb"/><rect x="38" y="10" width="64" height="28" rx="7" class="fi c${i % 5}"/><text x="70" y="30" class="ft">${esc(it[0])}</text><text x="70" y="70" class="fn" text-anchor="middle">${esc(it[1])}</text></g></g></g>`;
      }).join('');
      return { html: `${head(d)}<svg class="grow" viewBox="0 0 1520 560" width="1520" height="560"><defs><linearGradient id="ga" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7FA2DB" stop-opacity=".42"/><stop offset="1" stop-color="#7FA2DB" stop-opacity="0"/></linearGradient><clipPath id="gclip"><rect class="gwipe" x="110" y="0" width="1300" height="480"/></clipPath></defs><line x1="110" y1="470" x2="1440" y2="470" class="gax"/><line x1="110" y1="470" x2="110" y2="40" class="gax"/><text x="1440" y="506" class="gl" text-anchor="end">${esc(d.xLabel || '')}</text><text x="96" y="44" class="gl" text-anchor="end" transform="rotate(-90 96 44)">${esc(d.yLabel || '')}</text><g clip-path="url(#gclip)"><path d="${line}L1410 470L110 470Z" fill="url(#ga)"/><path d="${line}" class="gline"/></g>${marks}</svg>${note(d, 5.6)}`, seconds: 6.2 };
    },
    /** 由中心一層層向外連線的示意：{ tag, title, center, points: [], note } */
    spread(d) {
      const CX = 760, CY = 330, SQ = 0.5, HOP = 0.85, T0 = 1.0, brand = window.stage.brand();
      const nodes = [];
      [[6, 230, 0.35], [10, 420, 0.1], [12, 610, 0.28]].forEach(([n, r, off], level) => { for (let i = 0; i < n; i++) { const a = off + i * 2 * Math.PI / n, x = r * Math.cos(a), y = r * Math.sin(a) * SQ; if (Math.abs(y) < 270 && Math.abs(x) < 700) nodes.push({ x: CX + x, y: CY + y, level }); } });
      let lines = '';
      for (const n of nodes) {
        let from = { x: CX, y: CY };
        if (n.level > 0) { let best = 1e9; for (const m of nodes) if (m.level === n.level - 1) { const dist = (m.x - n.x) ** 2 + (m.y - n.y) ** 2; if (dist < best) { best = dist; from = m; } } }
        n.d = T0 + n.level * HOP + (Math.round(n.x) % 5) * 0.05;
        lines += `<path class="ln" pathLength="1" style="--d:${n.d.toFixed(2)}s" d="M${from.x.toFixed(0)} ${from.y.toFixed(0)}L${n.x.toFixed(0)} ${n.y.toFixed(0)}"/>`;
      }
      const people = nodes.map((n) => `<g class="pp" style="--d:${(n.d + 0.55).toFixed(2)}s" transform="translate(${n.x.toFixed(0)} ${n.y.toFixed(0)})"><circle r="27" class="pbg"/><circle cy="-9" r="10" class="hd"/><path d="M-17 18a17 15 0 0 1 34 0z" class="bd"/></g>`).join('');
      const core = brand.logo ? `<image href="${brand.logo}" x="-40" y="-40" width="80" height="80"/>` : ((label) => `<text class="ctx" y="${label.length > 2 ? 8 : 11}" style="font-size:${label.length > 2 ? 22 : 30}px">${esc(label.join(''))}</text>`)([...(d.center || brand.name || '')].slice(0, 4));
      const points = (d.points || []).map((t, i) => `<span class="pill pop" style="--d:${(4.4 + i * 0.2).toFixed(2)}s;font-size:28px;padding:10px 24px">${fmt(t)}</span>`).join('');
      return { html: `${head(d)}<svg class="spread" viewBox="0 0 1520 660" width="1520" height="660"><defs><radialGradient id="glow"><stop offset="0" stop-color="#7FA2DB" stop-opacity=".3"/><stop offset="1" stop-color="#7FA2DB" stop-opacity="0"/></radialGradient></defs><ellipse cx="${CX}" cy="${CY}" rx="700" ry="330" fill="url(#glow)" class="glow"/>${lines}${people}<g transform="translate(${CX} ${CY})"><circle r="62" class="ring"/><circle r="62" class="ring r2"/><g class="core pop" style="--d:.4s"><circle r="62" class="cbg"/>${core}</g></g></svg>${points ? `<div class="row" style="margin-top:4px">${points}</div>` : ''}${note(d, 5)}`, seconds: 5.6 };
    },
    /** 片尾：{ name, tagline, lines: [] } */
    outro(d) {
      const brand = window.stage.brand(), name = d.name || brand.name;
      const logo = brand.logo ? `<img class="biglogo pop" src="${brand.logo}">` : '';
      const lines = (d.lines || []).map((t, i) => `<div class="lead a" style="--d:${(1.1 + i * 0.35).toFixed(2)}s">${fmt(t)}</div>`).join('');
      return { html: `${logo}<div class="wordmark a${cjk(name) ? ' cjk' : ''}" style="--d:.2s;font-size:${cjk(name) ? 100 : 130}px">${esc(name)}</div>${d.tagline ? `<div class="lead a" style="--d:.7s;font-size:44px;color:#fff">${fmt(d.tagline)}</div>` : ''}${lines}`, seconds: 1.8 + (d.lines || []).length * 0.35 };
    },
    /** 自己寫的內容：{ html, seconds }。可以用 stage.css 裡的 a、pop、tag、h1、h2、lead、pill、small 等類別。 */
    custom(d) { return { html: String(d.html || ''), seconds: Number(d.seconds) || 2 }; },
  };
  window.cards = { types: Object.keys(T), render(type, data) { if (!T[type]) throw new Error('沒有這種說明卡：' + type); return T[type](data); } };
})();
