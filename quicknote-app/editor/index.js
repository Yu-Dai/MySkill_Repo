// 筆記編輯器：TipTap（ProseMirror）加上 QuickNote 自己的元件。
// 打包成 ui/vendor/editor.js（npm run build:editor），畫面用 window.QNEditor 取用。
// 這裡定義的節點與標記就是筆記允許的全部元件；貼進來的內容會被轉成這些元件。
import { Editor, Node, Mark, Extension, mergeAttributes } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import { Plugin, PluginKey, Selection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

const CALLOUT_KINDS = ['tip', 'warn', 'key', 'ai'];
const classKind = (el) => CALLOUT_KINDS.find((k) => el.classList.contains(k)) || 'tip';

// 重點框：<aside class="callout [warn|key|ai]">
const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return { kind: { default: 'tip', parseHTML: classKind, renderHTML: () => ({}) } };
  },
  parseHTML() {
    return [{ tag: 'aside.callout' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const kind = node.attrs.kind;
    return ['aside', mergeAttributes(HTMLAttributes, { class: 'callout' + (kind === 'tip' ? '' : ' ' + kind) }), 0];
  },
  addCommands() {
    return {
      // 游標所在的區塊包成重點框；已經在框裡就換種類；kind 為 null 時拆掉外框
      setCallout: (kind) => ({ commands, editor }) => {
        if (editor.isActive('callout')) return kind ? commands.updateAttributes('callout', { kind }) : commands.lift('callout');
        return kind ? commands.wrapIn('callout', { kind }) : false;
      },
    };
  },
});

// 收合區塊：<details><summary>…</summary>…</details>。編輯時一律展開。
const Details = Node.create({
  name: 'details',
  group: 'block',
  content: 'detailsSummary block+',
  defining: true,
  parseHTML() {
    return [{ tag: 'details' }];
  },
  renderHTML() {
    return ['details', { open: '' }, 0];
  },
});
const DetailsSummary = Node.create({
  name: 'detailsSummary',
  content: 'inline*',
  defining: true,
  parseHTML() {
    return [{ tag: 'summary' }];
  },
  renderHTML() {
    return ['summary', 0];
  },
});

// 圖片：<figure><img src alt><figcaption>…</figcaption></figure>。src 存相對路徑，顯示時換成實際位置。
// 顯示寬度是固定的幾種（<figure class="w-s">：小、w-m：中、w-l：大），沒有 class 就是原本的寬度。
const FIGURE_SIZES = ['s', 'm', 'l'];
const Figure = Node.create({
  name: 'figure',
  group: 'block',
  atom: true,
  draggable: true,
  addOptions() {
    return { resolve: (src) => src };
  },
  addAttributes() {
    return { src: { default: '' }, alt: { default: '' }, caption: { default: '' }, size: { default: '' } };
  },
  parseHTML() {
    const read = (img, cap, box) => ({
      src: img.dataset.src || img.getAttribute('src') || '',
      alt: img.getAttribute('alt') || '',
      caption: cap ? cap.textContent : '',
      size: (box && FIGURE_SIZES.find((v) => box.classList.contains('w-' + v))) || '',
    });
    return [
      { tag: 'figure', getAttrs: (el) => (el.querySelector('img') ? read(el.querySelector('img'), el.querySelector('figcaption'), el) : false) },
      { tag: 'img[src]', getAttrs: (el) => read(el, null, null) },
    ];
  },
  renderHTML({ node }) {
    const { src, alt, caption, size } = node.attrs;
    const img = ['img', { src: this.options.resolve(src), 'data-src': src, alt }];
    const box = FIGURE_SIZES.includes(size) ? { class: 'w-' + size } : {};
    return caption ? ['figure', box, img, ['figcaption', caption]] : ['figure', box, img];
  },
});

// 待辦：<ul class="todo"><li class="done">
const TodoList = TaskList.extend({
  parseHTML() {
    return [{ tag: 'ul.todo', priority: 60 }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['ul', mergeAttributes(HTMLAttributes, { class: 'todo' }), 0];
  },
});
const TodoItem = TaskItem.extend({
  addAttributes() {
    return { checked: { default: false, keepOnSplit: false, parseHTML: (el) => el.classList.contains('done'), renderHTML: () => ({}) } };
  },
  parseHTML() {
    return [{ tag: 'ul.todo > li', priority: 60 }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ['li', mergeAttributes(HTMLAttributes, node.attrs.checked ? { class: 'done' } : {}), 0];
  },
  // 不用內建的原生勾選框：方框由樣式表畫，點擊在下面的 plugin 處理
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('li');
      const type = node.type;
      if (node.attrs.checked) dom.className = 'done';
      return {
        dom,
        contentDOM: dom,
        update(next) {
          if (next.type !== type) return false;
          dom.className = next.attrs.checked ? 'done' : '';
          return true;
        },
      };
    };
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('todoClick'),
        props: {
          handleClickOn: (view, _pos, node, nodePos, event) => {
            if (node.type.name !== this.name) return false;
            const dom = view.nodeDOM(nodePos);
            if (!dom || event.clientX > dom.getBoundingClientRect().left + 26) return false;
            view.dispatch(view.state.tr.setNodeMarkup(nodePos, undefined, { ...node.attrs, checked: !node.attrs.checked }));
            return true;
          },
        },
      }),
    ];
  },
});

// 以 class 表示的文字樣式：顏色、大小、螢光。值是固定的幾種，外觀由樣式表決定。
function classMark(name, tag, prefix, values, fallback) {
  return Mark.create({
    name,
    addAttributes() {
      return { value: { default: fallback, parseHTML: (el) => values.find((v) => el.classList.contains(prefix + v)) || fallback, renderHTML: () => ({}) } };
    },
    parseHTML() {
      return fallback ? [{ tag }] : values.map((v) => ({ tag: `${tag}.${prefix}${v}` }));
    },
    renderHTML({ mark }) {
      const v = mark.attrs.value;
      return [tag, v && v !== fallback ? { class: prefix + v } : {}, 0];
    },
  });
}
const TextColor = classMark('textColor', 'span', 'c-', ['red', 'blue', 'green', 'orange', 'gray'], null);
const TextSize = classMark('textSize', 'span', 's-', ['large', 'small'], null);
const Highlight = classMark('highlight', 'mark', 'hl-', ['green', 'blue'], 'yellow');

// 預覽時標出這次新增的區塊（只是畫面上的裝飾，不會進到內容裡）
const newKey = new PluginKey('newMarks');
const norm = (s) => String(s || '').replace(/\s+/g, '');
const NewMarks = Extension.create({
  name: 'newMarks',
  addOptions() {
    return { oldKeys: null };
  },
  addProseMirrorPlugins() {
    const old = this.options.oldKeys;
    if (!old) return [];
    const leaf = new Set(['paragraph', 'heading', 'codeBlock', 'figure', 'tableRow', 'detailsSummary']);
    return [
      new Plugin({
        key: newKey,
        props: {
          decorations(state) {
            const decos = [];
            state.doc.descendants((node, pos) => {
              if (!leaf.has(node.type.name)) return true;
              const key = node.type.name === 'figure' ? node.attrs.src : norm(node.textContent);
              if (key && !old.has(key)) decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'is-new' }));
              return false;
            });
            return DecorationSet.create(state.doc, decos);
          },
        },
      }),
    ];
  },
});

// 舊筆記裡每個區塊的內容指紋，用來判斷哪些是新增的
function keysOf(html) {
  if (!html) return null;
  const body = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html').body;
  const keys = new Set();
  for (const e of body.querySelectorAll('p, h2, h3, li, pre, tr, td, th, summary')) keys.add(norm(e.textContent));
  for (const e of body.querySelectorAll('img')) keys.add(e.dataset.src || e.getAttribute('src'));
  return keys;
}

function create({ element, html = '', oldHtml = '', placeholder = '', resolveImage, onUpdate, onSelection, onImages, onLink }) {
  const editor = new Editor({
    element,
    content: html,
    extensions: [
      StarterKit.configure({ heading: { levels: [2, 3] }, blockquote: false, horizontalRule: false, strike: false, dropcursor: { width: 2 } }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      TodoList,
      TodoItem.configure({ nested: false }),
      Callout,
      Details,
      DetailsSummary,
      Figure.configure({ resolve: resolveImage || ((s) => s) }),
      TextColor,
      TextSize,
      Highlight,
      Link.configure({ openOnClick: false, autolink: true, protocols: ['http', 'https'] }),
      Placeholder.configure({ placeholder }),
      NewMarks.configure({ oldKeys: keysOf(oldHtml) }),
    ],
    editorProps: {
      attributes: { class: 'note', spellcheck: 'false' },
      handlePaste(_view, event) {
        const files = [...(event.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
        if (!files.length || !onImages) return false;
        onImages(files);
        return true;
      },
      handleDrop(_view, event) {
        const files = [...(event.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
        if (!files.length || !onImages) return false;
        event.preventDefault();
        onImages(files);
        return true;
      },
      handleClick(_view, _pos, event) {
        const a = event.target.closest?.('a[href]');
        if (a && (event.ctrlKey || event.metaKey) && onLink) {
          onLink(a.getAttribute('href'));
          return true;
        }
        return false;
      },
    },
    onUpdate: () => onUpdate?.(),
    onSelectionUpdate: () => onSelection?.(),
    onBlur: () => onSelection?.(),
  });

  const setMark = (name, value) => (value ? editor.chain().focus().setMark(name, { value }).run() : editor.chain().focus().unsetMark(name).run());
  const c = () => editor.chain().focus();
  const commands = {
    undo: () => c().undo().run(),
    redo: () => c().redo().run(),
    paragraph: () => c().setParagraph().run(),
    h2: () => c().setHeading({ level: 2 }).run(),
    h3: () => c().setHeading({ level: 3 }).run(),
    bullet: () => c().toggleBulletList().run(),
    ordered: () => c().toggleOrderedList().run(),
    todo: () => c().toggleTaskList().run(),
    code: () => c().toggleCodeBlock().run(),
    insertHtml: (html) => c().insertContent(html).run(),
    focusEnd: () => editor.commands.focus('end'),
    // 清單項目不能直接包成框：先移出清單再包
    callout: (kind) => c().setCallout(kind).run() || ['listItem', 'taskItem'].some((li) => editor.can().liftListItem(li) && c().liftListItem(li).setCallout(kind).run()),
    bold: () => c().toggleBold().run(),
    italic: () => c().toggleItalic().run(),
    inlineCode: () => c().toggleCode().run(),
    highlight: (v) => setMark('highlight', v),
    color: (v) => setMark('textColor', v),
    size: (v) => setMark('textSize', v),
    clearFormat: () => c().unsetAllMarks().run(),
    link: (href) => (href ? c().extendMarkRange('link').setLink({ href }).run() : c().extendMarkRange('link').unsetLink().run()),
    table: () => c().insertTable({ rows: 3, cols: 2, withHeaderRow: true }).run(),
    rowAfter: () => c().addRowAfter().run(),
    colAfter: () => c().addColumnAfter().run(),
    deleteRow: () => c().deleteRow().run(),
    deleteCol: () => c().deleteColumn().run(),
    deleteTable: () => c().deleteTable().run(),
    // 插入圖片後把游標放到圖片後面（後面沒東西就補一個空段落），不然圖片是選取狀態，接著打字會把它蓋掉
    figure: (attrs) => {
      if (!c().insertContent({ type: 'figure', attrs }).run()) return false;
      const { selection, doc } = editor.state;
      if (selection.node?.type.name !== 'figure') return true;
      const pos = selection.to;
      return editor.chain().command(({ tr }) => {
        if (pos >= doc.content.size) tr.insert(pos, editor.schema.nodes.paragraph.create());
        tr.setSelection(Selection.near(tr.doc.resolve(pos), 1));
        return true;
      }).scrollIntoView().run();
    },
    deleteSelection: () => c().deleteSelection().run(),
    figureAttrs: (attrs) => c().updateAttributes('figure', attrs).run(),
    unwrapCallout: () => c().lift('callout').run(),
  };

  return {
    editor,
    run: (name, arg) => commands[name]?.(arg),
    getHTML: () => editor.getHTML(),
    setHTML: (h) => editor.commands.setContent(h, false),
    isEmpty: () => editor.isEmpty,
    focus: () => editor.commands.focus(),
    can: (name) => (name === 'undo' ? editor.can().undo() : name === 'redo' ? editor.can().redo() : true),
    // 游標所在位置的狀態，給右鍵選單與浮動工具列用
    context: () => {
      const { selection } = editor.state;
      return {
        hasSelection: !selection.empty && !selection.node,
        inTable: editor.isActive('table'),
        inCallout: editor.isActive('callout'),
        onFigure: selection.node?.type.name === 'figure' ? selection.node.attrs : null,
        link: editor.getAttributes('link').href || '',
        active: (n, a) => editor.isActive(n, a),
      };
    },
    selectionRect: () => {
      const { from, to } = editor.state.selection;
      const a = editor.view.coordsAtPos(from);
      const b = editor.view.coordsAtPos(to);
      return { left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) };
    },
    selectAt: (x, y) => {
      const pos = editor.view.posAtCoords({ left: x, top: y });
      const { from, to } = editor.state.selection;
      if (pos && (pos.pos < from || pos.pos > to)) editor.commands.setTextSelection(pos.pos);
    },
    destroy: () => editor.destroy(),
  };
}

window.QNEditor = { create };
