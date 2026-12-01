import { BlockWrapper, Decoration } from '@codemirror/view';
import { markdownLanguage } from '@codemirror/lang-markdown';
import { marked } from 'marked';
import { projectTable } from './editable-table.js';

const conceal = Decoration.replace({});
const marks = {
  StrongEmphasis: 'strong',
  Emphasis: 'em',
  Strikethrough: 'del',
  InlineCode: 'code',
};
const wrappers = {
  Paragraph: 'p',
  Blockquote: 'blockquote',
  BulletList: 'ul',
  OrderedList: 'ol',
  ListItem: 'li',
};
const nativeBlocks = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'list',
  'text',
  'table',
  'code',
]);
const delimiters = new Set(['EmphasisMark', 'CodeMark', 'StrikethroughMark']);
const inlineHtml = /^<(\/?)(strong|em|del|code|kbd|sub|sup|br)\b[^>]*>$/i;

// Keep visible glyphs in CodeMirror's own text nodes. A click or drag then maps
// directly to source offsets, even when a formatted phrase occurs more than once.
export function projectProse(block, previousTrees, trees, inlineWidget, allowLocalLinks) {
  if (!nativeBlocks.has(block.token.type)) return null;
  const { raw, start, end, token } = block;
  const links = new Map();
  let needsBlockPreview = false;
  marked.walkTokens([token], (t) => {
    if (t.type === 'link' || t.type === 'image') links.set(t.raw, t);
    if ((t.type === 'html' && !inlineHtml.test(t.raw)) || (t.type === 'table' && t !== token))
      needsBlockPreview = true;
  });
  if (needsBlockPreview) return null;

  const tree = trees.get(raw) ?? previousTrees.get(raw) ?? markdownLanguage.parser.parse(raw);
  trees.set(raw, tree);
  const ranges = [],
    blocks = [],
    atomic = [],
    openTags = [];
  const wrap = (tagName, from, to, rank, attributes) => {
    const lineStart = from ? raw.lastIndexOf('\n', from - 1) + 1 : 0;
    // Only the lines of the passage belong inside its paragraph or heading.
    // An agent annotation may start exactly at the exclusive Markdown end.
    blocks.push(
      BlockWrapper.create({ tagName, attributes, rank }).range(
        start + lineStart,
        start + Math.max(lineStart, to - 1),
      ),
    );
  };
  const hide = (from, to, widget) => {
    if (to <= from) return;
    const range = (widget ? Decoration.replace({ widget }) : conceal).range(
      start + from,
      start + to,
    );
    ranges.push(range);
    atomic.push(range);
  };
  const mark = (tagName, from, to, attributes) => {
    if (to > from)
      ranges.push(Decoration.mark({ tagName, attributes }).range(start + from, start + to));
  };
  const spacesAfter = (n) => {
    while (n < raw.length && (raw[n] === ' ' || raw[n] === '\t')) n++;
    return n;
  };
  wrap('div', 0, end - start, 100, {
    class: 'prose-block markdown live-prose',
    'data-block': token.type,
  });
  ranges.push(
    Decoration.line({
      class: 'source-line source-' + token.type + (token.depth ? ' source-h' + token.depth : ''),
    }).range(start),
  );

  function walk(node, rank) {
    const { name, from, to } = node;
    if (wrappers[name]) {
      const attributes =
        name === 'OrderedList' ? { start: String(parseInt(raw.slice(from), 10) || 1) } : undefined;
      wrap(wrappers[name], from, to, rank, attributes);
    } else if (name === 'FencedCode' || name === 'CodeBlock') {
      wrap('pre', from, to, rank, { class: 'live-code' });
      wrap('code', from, to, rank - 1);
      if (name === 'FencedCode' && node.getChild('CodeText')) {
        const fences = node.getChildren('CodeMark');
        hide(from, raw.indexOf('\n', from) + 1);
        if (fences.length > 1) hide(raw.lastIndexOf('\n', fences.at(-1).from), to);
      }
      return;
    } else if (/^(ATX|Setext)Heading[1-6]$/.test(name)) {
      wrap('h' + name.at(-1), from, to, rank);
    } else if (name === 'HeaderMark' || name === 'ListMark' || name === 'QuoteMark') {
      const start = node.parent?.name.startsWith('SetextHeading')
        ? raw.lastIndexOf('\n', from)
        : from;
      hide(Math.max(0, start), spacesAfter(to));
      return;
    } else if (marks[name]) {
      mark(marks[name], from, to);
    } else if (delimiters.has(name)) {
      hide(from, to);
      return;
    } else if (name === 'Escape') {
      hide(from, from + 1);
      return;
    } else if (name === 'HTMLTag') {
      const tag = inlineHtml.exec(raw.slice(from, to));
      if (!tag) return;
      const tagName = tag[2].toLowerCase();
      if (tagName === 'br') {
        hide(from, to, inlineWidget('<br>', null));
      } else {
        hide(from, to);
        if (!tag[1]) openTags.push({ tagName, to });
        else if (openTags.at(-1)?.tagName === tagName) mark(tagName, openTags.pop().to, from);
      }
      return;
    } else if (name === 'Image' || name === 'Entity') {
      const text = raw.slice(from, to);
      const t = links.get(text);
      if (t || name === 'Entity') hide(from, to, inlineWidget(text, t));
      return;
    } else if (name === 'Link' || name === 'URL' || name === 'Autolink') {
      const t = links.get(raw.slice(from, to));
      if (!t) return;
      let labelStart = from,
        labelEnd = to;
      if (name === 'Link') {
        const brackets = node.getChildren('LinkMark');
        if (brackets.length < 2) return;
        labelStart = brackets[0].to;
        labelEnd = brackets[1].from;
      } else if (name === 'Autolink') {
        labelStart++;
        labelEnd--;
      }
      hide(from, labelStart);
      hide(labelEnd, to);
      const external = /^https?:\/\//i.test(t.href);
      const local =
        !/^(?:[a-z]+:|\/\/)/i.test(t.href) && /(?:\.(?:md|markdown)(?:#.*)?$|^#)/i.test(t.href);
      if (external || (local && allowLocalLinks)) {
        const attributes = external
          ? { href: t.href, target: '_blank', rel: 'noopener noreferrer' }
          : { href: '#', 'data-note-link': t.href };
        if (t.title) attributes.title = t.title;
        mark('a', labelStart, labelEnd, attributes);
      }
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.from >= labelStart && child.to <= labelEnd && child.name !== 'URL')
          walk(child, rank - 1);
      }
      return;
    }
    for (let child = node.firstChild; child; child = child.nextSibling)
      walk(child, Math.max(1, rank - 1));
  }
  if (token.type === 'table') {
    if (!projectTable(block, tree, { wrap, mark, hide, walk, ranges, atomic })) return null;
  } else walk(tree.topNode, 99);
  if (openTags.length) return null;
  return { ranges, blocks, atomic };
}
