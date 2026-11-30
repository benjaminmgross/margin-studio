import { passageAt, sectionAt } from './markdown-blocks.mjs';

export function makeAnchor(source, start, end) {
  const whole = start === end;
  const { from, to } = whole ? passageAt(source, start) : { from: start, to: end };
  const text = source.slice(from, to);
  return {
    text,
    from,
    to,
    whole,
    section: sectionAt(source, from),
    left: source.slice(Math.max(0, from - 80), from),
    right: source.slice(to, to + 80),
    unique: Boolean(text) && source.indexOf(text) === source.lastIndexOf(text),
  };
}

export function locateAnchor(source, anchor) {
  const { text, left, right, whole, unique } = anchor;
  if (!text) {
    const joint = left + right;
    if (!joint) return source.length === 0 ? { from: 0, to: 0 } : null;
    const found = source.indexOf(joint);
    if (found < 0 || found !== source.lastIndexOf(joint)) return null;
    const from = found + left.length;
    const span = passageAt(source, from);
    return span.from === span.to ? { from, to: from } : null;
  }
  let from = source.indexOf(text);
  if (from < 0) return null;
  if (!unique || from !== source.lastIndexOf(text)) {
    if (unique) return null;
    const joint = left + text + right;
    const found = source.indexOf(joint);
    if (found < 0 || found !== source.lastIndexOf(joint)) return null;
    from = found + left.length;
  }
  // A unique phrase can reappear in another section after the writer replaces its original.
  if (anchor.section && sectionAt(source, from) !== anchor.section) return null;
  const to = from + text.length;
  if (whole) {
    const span = passageAt(source, from);
    if (span.from !== from || span.to !== to) return null;
  }
  return { from, to };
}

export function editFor(source, anchor, placement, markdown) {
  const span = locateAnchor(source, anchor);
  if (!span) return null;
  if (placement === 'replace') return { ...span, insert: markdown };
  return { from: span.to, to: span.to, insert: (span.to ? '\n\n' : '') + markdown };
}
