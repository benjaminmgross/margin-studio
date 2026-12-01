import { EditorState, StateEffect, StateField, Prec } from '@codemirror/state';
import {
  EditorView,
  Decoration,
  BlockWrapper,
  WidgetType,
  keymap,
  drawSelection,
  placeholder,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { marked } from 'marked';
import sanitize from 'dompurify';
import { locateAnchor } from './anchor.mjs';

import { parseBlocks } from './markdown-blocks.mjs';
import { projectProse } from './prose.js';
import { proseSelection } from './prose-selection.js';
import { tableKeys } from './editable-table.js';
export { parseBlocks };
export function renderMarkdown(value, html) {
  // Content is local and can originate in model output. Render inert HTML only.
  return sanitize.sanitize(html ?? marked.parse(value), {
    ALLOWED_TAGS: [
      'p',
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'blockquote',
      'strong',
      'em',
      'del',
      'code',
      'pre',
      'ul',
      'ol',
      'li',
      'hr',
      'br',
      'table',
      'thead',
      'tbody',
      'tr',
      'td',
      'th',
      'a',
      'sup',
      'sub',
      'kbd',
      'img',
    ],
    ALLOWED_ATTR: ['href', 'title', 'start', 'src', 'alt'],
    ALLOW_DATA_ATTR: false,
  });
}
function renderInto(el, md, html, openLink, sourceFile) {
  const template = document.createElement('template');
  template.innerHTML = renderMarkdown(md, html);
  for (const img of template.content.querySelectorAll('img')) {
    const href = img.getAttribute('src'),
      alt = img.alt || 'Image';
    if (sourceFile && href && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) {
      img.src = '/api/image?' + new URLSearchParams({ file: sourceFile, href });
      img.loading = 'lazy';
      img.onerror = () => img.replaceWith(document.createTextNode(alt + ' (image unavailable)'));
    } else {
      const ref = document.createElement(/^https?:\/\//i.test(href || '') ? 'a' : 'span');
      if (ref.tagName === 'A') ref.href = href;
      ref.textContent = alt + ' (image)';
      img.replaceWith(ref);
    }
  }
  el.replaceChildren(template.content);
  for (const a of el.querySelectorAll('a')) {
    const href = a.getAttribute('href');
    if (!/^https?:\/\//i.test(href || '')) {
      if (
        openLink &&
        typeof href === 'string' &&
        !/^(?:[a-z]+:|\/\/)/i.test(href) &&
        /(?:\.(?:md|markdown)(?:#.*)?$|^#)/i.test(href)
      ) {
        a.href = '#';
        a.onmousedown = (e) => e.preventDefault();
        a.onclick = (e) => {
          e.preventDefault();
          openLink(href);
        };
      } else a.removeAttribute('href');
      continue;
    }
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  }
}
export function renderCommentInto(element, text, link, file) {
  renderInto(element, text, marked.parse(text, { breaks: true }), link, file);
}

const changes = StateEffect.define(),
  edits = StateEffect.define();
class Inline extends WidgetType {
  constructor(raw, token, callbacks) {
    super();
    this.raw = raw;
    this.html = token ? marked.Parser.parseInline([token]) : raw;
    this.callbacks = callbacks;
  }
  eq(other) {
    return this.html === other.html;
  }
  toDOM() {
    const span = document.createElement('span');
    renderInto(span, this.raw, this.html, this.callbacks.link, this.callbacks.file);
    return span;
  }
}
class Block extends WidgetType {
  constructor(raw, from, type, html, openLink, file) {
    super();
    Object.assign(this, { raw, from, type, html, openLink, file });
  }
  eq(w) {
    return (
      this.raw === w.raw && this.from === w.from && this.type === w.type && this.html === w.html
    );
  }
  toDOM(view) {
    const el = document.createElement('div');
    el.className = 'prose-block markdown';
    el.dataset.block = this.type;
    if (this.type === 'frontmatter') {
      const meta = document.createElement('span');
      meta.className = 'frontmatter';
      meta.textContent = 'Document properties · ' + (this.raw.split('\n').length - 2) + ' lines';
      meta.title = 'Click to edit YAML frontmatter';
      el.append(meta);
    } else renderInto(el, this.raw, this.html, this.openLink, this.file);
    el.addEventListener('mousedown', (e) => {
      if (e.target.closest('a[href]') || e.button !== 0) return;
      e.preventDefault();
      let idx = this.raw.length;
      const range = document.caretRangeFromPoint?.(e.clientX, e.clientY);
      if (
        range &&
        el.contains(range.startContainer) &&
        range.startContainer.nodeType === Node.TEXT_NODE
      ) {
        let offset = 0;
        const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        while (text.nextNode()) {
          const node = text.currentNode;
          const pos = this.raw.indexOf(node.data, offset);
          if (pos < 0) continue;
          if (node === range.startContainer) {
            idx = pos + range.startOffset;
            break;
          }
          offset = pos + node.length;
        }
      }
      view.dispatch({ selection: { anchor: this.from + idx }, effects: edits.of(true) });
      view.focus();
    });
    return el;
  }
  ignoreEvent() {
    return true;
  }
}
class Annotation extends WidgetType {
  constructor(run, missing, callbacks) {
    super();
    Object.assign(this, { run, missing, callbacks });
  }
  eq(w) {
    return (
      this.run.id === w.run.id &&
      this.run.state === w.run.state &&
      this.missing === w.missing &&
      this.run.reason === w.run.reason
    );
  }
  toDOM() {
    const { run, missing, callbacks } = this;
    const node = document.createElement('aside');
    node.className = 'annotation';
    node.setAttribute('aria-label', 'Inline agent request');
    const head = document.createElement('div');
    head.className = 'annotation-heading';
    const label = document.createElement('strong');
    label.textContent = {
      queued: 'Queued',
      running: 'Agent working',
      direct: 'Applying edit',
      suggestion: 'Suggested edit',
      failed: 'Request failed',
    }[run.state];
    head.append(label);
    node.append(head);
    const prompt = document.createElement('div');
    prompt.className = 'annotation-request comment-markdown';
    renderCommentInto(prompt, run.instruction, callbacks.link, callbacks.file);
    node.append(prompt);
    if (run.error) {
      const p = document.createElement('p');
      p.textContent = run.error;
      node.append(p);
    }
    if (run.state === 'suggestion') {
      if (missing || run.reason) {
        const p = document.createElement('p');
        p.className = 'review-reason';
        p.textContent =
          run.reason || 'The original passage changed. Choose a new insertion point in the note.';
        node.append(p);
      }
      const content = document.createElement('div');
      content.className = 'markdown proposed';
      renderInto(content, run.result.markdown, undefined, callbacks.link, callbacks.file);
      node.append(content);
      const actions = document.createElement('div');
      actions.className = 'annotation-actions';
      for (const [action, title] of [
        [
          missing ? 'cursor' : 'accept',
          missing
            ? 'Insert at cursor'
            : 'Accept ' + (run.result.placement === 'replace' ? 'replacement' : 'insertion'),
        ],
        ['dismiss', 'Dismiss'],
      ]) {
        const btn = document.createElement('button');
        btn.textContent = title;
        btn.onmousedown = (e) => e.preventDefault();
        btn.onclick = () => callbacks.resolve(run, action);
        actions.append(btn);
      }
      node.append(actions);
    }
    return node;
  }
  ignoreEvent() {
    return true;
  }
}
const tableStripe = Decoration.line({ class: 'source-table-stripe' });
function manuscript(state, callbacks, previousTrees) {
  const trees = new Map(),
    ranges = [],
    wrappers = [],
    atomic = [],
    widgets = [];
  const source = state.doc.toString();
  const blocks = parseBlocks(source);
  for (const block of blocks) {
    const result = projectProse(
      block,
      previousTrees,
      trees,
      (raw, token) => new Inline(raw, token, callbacks),
      Boolean(callbacks.link),
    );
    if (result) {
      for (const range of result.ranges) ranges.push(range);
      for (const range of result.blocks) wrappers.push(range);
      for (const range of result.atomic) atomic.push(range);
    } else widgets.push(block);
  }
  return {
    source,
    blocks,
    widgets,
    trees,
    prose: Decoration.set(ranges, true),
    wrappers: BlockWrapper.set(wrappers, true),
    atomic: Decoration.set(atomic, true),
  };
}
function placement(state, layout, focused, runs, callbacks) {
  const { source, blocks, widgets } = layout,
    selection = state.selection.main,
    ranges = [];
  for (const b of widgets) {
    const { start, end, raw, token } = b;
    const active = focused && selection.from >= start && selection.to <= state.doc.lineAt(end).to;
    if (active) {
      const line = state.doc.lineAt(start);
      ranges.push(
        Decoration.line({
          class:
            'source-line source-' + token.type + (token.depth ? ' source-h' + token.depth : ''),
        }).range(line.from),
      );
      if (token.type === 'table') {
        const firstDataLine = line.number + 2; // Skip the header and delimiter.
        for (let row = 1; row < token.rows.length; row += 2) {
          ranges.push(tableStripe.range(state.doc.line(firstDataLine + row).from));
        }
      }
      continue;
    }
    ranges.push(
      Decoration.replace({
        widget: new Block(
          raw,
          start,
          token.type,
          (b.html ??= token.type === 'frontmatter' ? '' : marked.parser([token])),
          callbacks.link,
          callbacks.file,
        ),
        block: true,
        inclusive: false,
      }).range(start, end),
    );
  }
  for (const run of runs) {
    const anchor = locateAnchor(source, run.anchor);
    let at = anchor?.to ?? source.length;
    const block = blocks.find((b) => at >= b.start && at <= b.end);
    if (block) at = block.end;
    ranges.push(
      Decoration.widget({
        widget: new Annotation(run, !anchor, callbacks),
        block: true,
        side: 1,
      }).range(at),
    );
  }
  return Decoration.set(ranges, true);
}
// The manuscript range stays exact. Only the quote gets the surrounding Markdown
// delimiters when its first or last character falls inside a formatted span.
function quoteEdge(layout, position, opening) {
  const block = layout.blocks.find(({ start, end }) => start < position && position < end);
  if (!block) return '';
  const offset = position - block.start;
  let node = layout.trees.get(block.raw)?.resolveInner(offset, opening ? 1 : -1);
  let edge = '';
  for (; node; node = node.parent) {
    if (offset <= node.from || offset >= node.to) continue;
    const first = node.firstChild,
      last = node.lastChild;
    if (!first || !last) continue;
    let left = first.to,
      right = last.from;
    if (node.name === 'Link') {
      right = node.getChildren('LinkMark')[1]?.from ?? right;
    } else if (node.name === 'FencedCode') {
      const content = node.getChild('CodeText');
      if (!content) continue;
      left = content.from;
      right = content.to;
    } else if (opening && ['ListMark', 'HeaderMark', 'QuoteMark'].includes(first.name)) {
      edge = block.raw.slice(first.from, first.to) + ' ' + edge;
      continue;
    } else if (!['StrongEmphasis', 'Emphasis', 'InlineCode', 'Strikethrough'].includes(node.name)) {
      continue;
    }
    if (offset < left || offset > right) continue;
    edge = opening
      ? block.raw.slice(node.from, left) + edge
      : edge + block.raw.slice(right, node.to);
  }
  return edge;
}

export function createEditor(
  parent,
  text,
  callbacks,
  { label = 'Markdown editor', hint = '' } = {},
) {
  const pin = StateEffect.define();
  const passageMark = Decoration.mark({ tagName: 'mark', class: 'cm-ask-passage' });
  const passage = StateField.define({
    create: () => Decoration.none,
    update(prev, tr) {
      for (const effect of tr.effects)
        if (effect.is(pin)) {
          const span = effect.value;
          return span && span.from < span.to
            ? Decoration.set([passageMark.range(span.from, span.to)])
            : Decoration.none;
        }
      return prev.map(tr.changes);
    },
    provide: (f) => EditorView.decorations.from(f),
  });
  const field = StateField.define({
    create(state) {
      const layout = manuscript(state, callbacks, new Map());
      return {
        layout,
        focused: false,
        runs: [],
        decor: placement(state, layout, false, [], callbacks),
      };
    },
    update(prev, tr) {
      let { focused, runs } = prev,
        changed = false;
      for (const effect of tr.effects) {
        if (effect.is(edits)) {
          focused = effect.value;
          changed = true;
        }
        if (effect.is(changes)) {
          runs = effect.value;
          changed = true;
        }
      }
      if (!tr.docChanged && !tr.selection && !changed) return prev;
      const layout = tr.docChanged
        ? manuscript(tr.state, callbacks, prev.layout.trees)
        : prev.layout;
      return {
        layout,
        focused,
        runs,
        decor: placement(tr.state, layout, focused, runs, callbacks),
      };
    },
    provide: (f) => [
      EditorView.decorations.from(f, (v) => v.layout.prose),
      EditorView.blockWrappers.from(f, (v) => v.layout.wrappers),
      EditorView.atomicRanges.of((view) => view.state.field(f).layout.atomic),
      EditorView.decorations.from(f, (v) => v.decor),
    ],
  });
  const ask = (view) => {
    if (!callbacks.ask) return false;
    const { from, to } = view.state.selection.main;
    callbacks.ask(from, to);
    return true;
  };
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: text,
      extensions: [
        Prec.high(passage),
        field,
        EditorView.mouseSelectionStyle.of(proseSelection),
        history(),
        markdown(),
        EditorView.lineWrapping,
        drawSelection(),
        EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'true' }),
        hint ? placeholder(hint) : [],
        Prec.high(
          EditorView.inputHandler.of((v, from, to, input) => {
            if (!callbacks.ask || input !== '@') return false;
            callbacks.ask(from, to);
            return true;
          }),
        ),
        keymap.of([
          { key: 'Mod-Shift-k', run: ask },
          ...tableKeys,
          ...['Home', 'End'].map((key) => ({
            key,
            run: (v) => {
              const line = v.state.doc.lineAt(v.state.selection.main.head);
              v.dispatch({ selection: { anchor: key === 'Home' ? line.from : line.to } });
              return true;
            },
          })),
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.domEventHandlers({
          beforeinput: (e, v) => {
            if (!callbacks.ask || e.inputType !== 'insertText' || e.data !== '@' || e.isComposing)
              return false;
            e.preventDefault();
            return ask(v);
          },
          keydown: (e, v) => {
            if (!callbacks.ask || e.key !== '@' || e.isComposing || e.metaKey || e.ctrlKey)
              return false;
            e.preventDefault();
            return ask(v);
          },
          click: (e) => {
            const link = e.target.closest?.('a[data-note-link]');
            if (!link || !window.getSelection()?.isCollapsed) return false;
            e.preventDefault();
            callbacks.link(link.getAttribute('data-note-link'));
            return true;
          },
          focus: () => {
            queueMicrotask(() => {
              if (!view.destroyed && view.hasFocus) view.dispatch({ effects: edits.of(true) });
            });
          },
          blur: () => {
            queueMicrotask(() => {
              if (!view.destroyed && !view.hasFocus && !view.state.field(passage).size)
                view.dispatch({ effects: edits.of(false) });
            });
          },
        }),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) callbacks.change(u.state.doc.toString());
          if (u.selectionSet) callbacks.cursor?.(u.state.selection.main.head);
        }),
      ],
    }),
  });
  return {
    view,
    get text() {
      return view.state.doc.toString();
    },
    selection: () => view.state.selection.main,
    pin: (span) => view.dispatch({ effects: pin.of(span) }),
    excerpt: ({ from, to, text }) => {
      const { layout } = view.state.field(field);
      return text && quoteEdge(layout, from, true) + text + quoteEdge(layout, to, false);
    },
    annotations: (runs) => view.dispatch({ effects: changes.of(runs) }),
    change: (change) => view.dispatch({ changes: change }),
    jump: (pos) => {
      const at = Math.min(pos, view.state.doc.length);
      view.dispatch({
        selection: { anchor: at },
        effects: EditorView.scrollIntoView(at, { y: 'center' }),
      });
      view.focus();
    },
    focus: () => view.focus(),
    destroy: () => view.destroy(),
  };
}
