import { marked } from 'marked';

let previousSource;
let previousBlocks;

// Both the editor and the server use UTF-16 offsets in the LF-normalized source.
export function parseBlocks(source) {
  if (source === previousSource) return previousBlocks;
  const front = /^---[ \t]*\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*(?=\n|$)/.exec(source);
  let offset = front?.[0].length || 0;
  const blocks = front
    ? [{ start: 0, end: offset, token: { type: 'frontmatter' }, raw: front[0] }]
    : [];
  for (const token of marked.lexer(source.slice(offset))) {
    const start = offset;
    offset += token.raw.length;
    const raw = token.raw.trimEnd();
    if (raw && token.type !== 'space') {
      blocks.push({ start, end: start + raw.length, token, raw });
    }
  }
  previousSource = source;
  previousBlocks = blocks;
  return blocks;
}

export function passageAt(source, cursor) {
  const block = parseBlocks(source).findLast((candidate) => candidate.start <= cursor);
  if (!block || (cursor > block.end && !/^[\t ]*$/.test(source.slice(block.end, cursor)))) {
    return { from: cursor, to: cursor };
  }
  if (block.token.type === 'list') {
    // Each line stays independently addressable, including deeply nested list entries.
    const from = cursor === 0 ? 0 : source.lastIndexOf('\n', cursor - 1) + 1;
    const next = source.indexOf('\n', cursor);
    const to = next < 0 ? source.length : next;
    return { from, to };
  }
  return { from: block.start, to: block.end };
}

export function sectionAt(source, offset) {
  const headings = [];
  for (const { start, token } of parseBlocks(source)) {
    if (start > offset) break;
    if (token.type === 'heading') {
      headings.length = token.depth - 1;
      headings.push(token.text);
    }
  }
  return headings.filter(Boolean).join('\n');
}
