import { EditorSelection } from '@codemirror/state';

// A browser caret hit test uses the actual painted glyph, including text in
// wrapped lists and headings. Let CodeMirror translate that DOM offset to Markdown.
function pointInDocument(view, event) {
  const { clientX: x, clientY: y } = event;
  const doc = view.contentDOM.ownerDocument;
  const caret = doc.caretPositionFromPoint?.(x, y);
  const range = caret ? null : doc.caretRangeFromPoint?.(x, y);
  const node = caret?.offsetNode ?? range?.startContainer;
  if (node && view.contentDOM.contains(node)) {
    return view.posAtDOM(node, caret?.offset ?? range.startOffset);
  }
  return view.posAtCoords({ x, y }, false);
}

export function proseSelection(view, down) {
  if (down.button || !down.target.closest?.('.live-prose')) return null;
  let initial = view.state.selection;
  let start = pointInDocument(view, down);
  function rangeAt(pos) {
    if (down.detail === 2) return view.state.wordAt(pos) ?? EditorSelection.cursor(pos);
    if (down.detail >= 3) {
      const line = view.state.doc.lineAt(pos);
      return EditorSelection.range(line.from, Math.min(line.to + 1, view.state.doc.length));
    }
    return EditorSelection.cursor(pos);
  }
  return {
    update(update) {
      if (update.docChanged) {
        start = update.changes.mapPos(start);
        initial = initial.map(update.changes);
      }
    },
    get(event, extend, multiple) {
      const end = pointInDocument(view, event);
      const first = rangeAt(start),
        last = rangeAt(end);
      const range =
        end < start
          ? EditorSelection.range(first.to, last.from)
          : EditorSelection.range(first.from, last.to);
      if (extend) return initial.replaceRange(initial.main.extend(range.from, range.to));
      return multiple ? initial.addRange(range) : EditorSelection.create([range]);
    },
  };
}
