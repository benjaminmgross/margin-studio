import { Decoration, WidgetType } from '@codemirror/view';
import { markdownLanguage } from '@codemirror/lang-markdown';
import { parseBlocks } from './markdown-blocks.mjs';
import './editable-table.css';

const models = new WeakMap();

function rowCells(row, raw) {
  const cells = [];
  let from = row.from;
  for (const pipe of row.getChildren('TableDelimiter')) {
    if (from !== row.from || raw.slice(from, pipe.from).trim()) cells.push({ from, to: pipe.from });
    from = pipe.to;
  }
  if (from === row.from || raw.slice(from, row.to).trim()) cells.push({ from, to: row.to });
  for (const cell of cells) {
    const value = raw.slice(cell.from, cell.to);
    const leading = value.length - value.trimStart().length;
    cell.start = cell.from + (value.trim() ? leading : Math.min(1, leading));
    cell.end = value.trim() ? cell.from + value.trimEnd().length : cell.start;
  }
  return cells;
}

function model(block, tree) {
  if (models.has(block)) return models.get(block);
  // Anchors trim trailing whitespace. A live cell still owns the space the
  // writer just typed on its last line, including in tables without end pipes.
  const trailing = block.token.raw.slice(block.raw.length).match(/^[ \t]*/)[0];
  const raw = block.raw + trailing;
  const parsed = !trailing && tree ? tree : markdownLanguage.parser.parse(raw);
  const table = parsed.topNode.getChild('Table');
  if (!table) return null;
  const header = table.getChild('TableHeader'),
    separator = table.getChild('TableDelimiter');
  if (!header || !separator) return null;
  const rows = [header, ...table.getChildren('TableRow')].map((node) => ({
    node,
    cells: rowCells(node, raw),
  }));
  const result = { rows, separator, columns: block.token.header.length, end: raw.length };
  models.set(block, result);
  return result;
}

// Empty cells without even a space have no source range to mark. Give them
// a visible pointer target at their real insertion position.
class EmptyCell extends WidgetType {
  constructor(tag, position) {
    super();
    this.tag = tag;
    this.position = position;
  }
  eq(other) {
    return other.tag === this.tag && other.position === this.position;
  }
  toDOM(view) {
    const cell = document.createElement(this.tag);
    cell.setAttribute('aria-label', 'Empty cell');
    cell.onmousedown = (event) => {
      event.preventDefault();
      view.dispatch({ selection: { anchor: this.position } });
      view.focus();
    };
    return cell;
  }
}

// A ragged GFM row can have several displayed cells at the same source offset.
// Defer materializing the missing delimiters until the writer types a value.
class MissingCell extends WidgetType {
  constructor(position, prefix, column) {
    super();
    Object.assign(this, { position, prefix, column });
  }
  eq(other) {
    return (
      this.position === other.position &&
      this.prefix === other.prefix &&
      this.column === other.column
    );
  }
  toDOM(view) {
    const cell = document.createElement('td');
    const input = document.createElement('input');
    input.className = 'missing-cell-input';
    input.size = 1;
    input.tabIndex = -1;
    input.dataset.column = String(this.column);
    input.dataset.at = String(this.position);
    input.setAttribute('aria-label', 'Empty column ' + (this.column + 1));
    cell.append(input);
    cell.onmousedown = (e) => {
      if (e.target !== input) {
        e.preventDefault();
        input.focus({ preventScroll: true });
      }
    };
    const commit = () => {
      const text = input.value.replace(/\|/g, '\\|');
      view.dispatch({
        changes: { from: this.position, insert: this.prefix + text + ' |' },
        selection: { anchor: this.position + this.prefix.length + text.length },
        userEvent: 'input',
      });
      view.focus();
    };
    input.oninput = (e) => {
      if (!e.isComposing && input.value) commit();
    };
    input.oncompositionend = () => {
      if (input.isConnected && input.value) commit();
    };
    input.onkeydown = (e) => {
      if (e.isComposing || !['Enter', 'Tab', 'Escape', '@'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape' || e.key === '@') {
        view.dispatch({ selection: { anchor: this.position } });
        view.focus();
        if (e.key === '@')
          view.contentDOM.dispatchEvent(
            new KeyboardEvent('keydown', { key: '@', bubbles: true, cancelable: true }),
          );
        return;
      }
      commit();
      tableCommand(view, e.key === 'Enter' ? 'down' : e.shiftKey ? 'previous' : 'next');
    };
    return cell;
  }
}

export function projectTable(block, tree, { wrap, mark, hide, walk, ranges, atomic }) {
  const shape = model(block, tree);
  if (!shape) return false;
  const { rows, separator, columns } = shape;
  wrap('table', 0, shape.end, 95, { class: 'live-table', 'data-table-from': String(block.start) });
  wrap('thead', rows[0].node.from, rows[0].node.to, 90);
  if (rows.length > 1) wrap('tbody', rows[1].node.from, rows.at(-1).node.to, 90);
  ranges.push(Decoration.line({ class: 'table-separator' }).range(block.start + separator.from));
  atomic.push(
    Decoration.replace({}).range(block.start + separator.from - 1, block.start + separator.to),
  );
  for (const [index, { node, cells }] of rows.entries()) {
    const tag = index === 0 ? 'th' : 'td';
    wrap('tr', node.from, node.to, 85);
    ranges.push(Decoration.line({ class: 'table-row' }).range(block.start + node.from));
    let at = node.from;
    for (const [column, cell] of cells.slice(0, columns).entries()) {
      hide(at, cell.from);
      if (cell.to === cell.from) {
        ranges.push(
          Decoration.widget({ widget: new EmptyCell(tag, block.start + cell.from), side: 1 }).range(
            block.start + cell.from,
          ),
        );
      } else {
        const align = block.token.align[column];
        mark(tag, cell.from, cell.to, align ? { class: 'align-' + align } : undefined);
      }
      at = cell.to;
    }
    hide(at, node.to);
    const end = block.start + node.to;
    const last = node.lastChild;
    for (let column = cells.length; column < columns; column++) {
      const prefix =
        (last?.name === 'TableDelimiter' ? '' : ' |') + '  |'.repeat(column - cells.length) + ' ';
      ranges.push(
        Decoration.widget({ widget: new MissingCell(end, prefix, column), side: column + 1 }).range(
          end,
        ),
      );
    }
    for (const cellNode of node.getChildren('TableCell')) {
      if (cellNode.from < at) {
        for (let child = cellNode.firstChild; child; child = child.nextSibling) walk(child, 70);
      }
    }
  }
  return true;
}

function tableCommand(view, direction) {
  const selection = view.state.selection.main;
  const pos = selection.head;
  const block = parseBlocks(view.state.doc.toString()).find(
    (b) => b.token.type === 'table' && pos >= b.start && pos <= view.state.doc.lineAt(b.end).to,
  );
  if (!block || !view.contentDOM.querySelector(`table[data-table-from="${block.start}"]`))
    return false;
  const shape = model(block);
  if (!shape) return false;
  const { rows, columns } = shape;
  const offset = pos - block.start;
  let row = rows.findIndex((r) => offset >= r.node.from && offset <= r.node.to);
  if (row < 0) return false;
  const current = rows[row].cells;
  if (!current.length) return false;
  let column = current.findIndex((c) => offset <= c.to);
  if (column < 0) column = current.length - 1;
  let target;
  if (direction === 'start' || direction === 'end') {
    target = current[column][direction];
  } else {
    if (direction === 'down') row++;
    else if (direction === 'next') {
      if (++column >= columns) {
        row++;
        column = 0;
      }
    } else {
      if (--column < 0) {
        row--;
        column = columns - 1;
      }
    }
    if (row < 0) return false;
    if (row === rows.length) {
      const newRow = '\n|' + '  |'.repeat(columns);
      const end = block.start + shape.end;
      view.dispatch({
        changes: { from: end, insert: newRow },
        selection: { anchor: end + 3 + column * 3 },
        scrollIntoView: true,
        userEvent: 'input',
      });
      return true;
    }
    if (!rows[row].cells[column]) {
      const at = block.start + rows[row].node.to;
      const input = view.contentDOM.querySelector(
        `input.missing-cell-input[data-at="${at}"][data-column="${column}"]`,
      );
      if (!input) return false;
      input.focus();
      return true;
    }
    target = rows[row].cells[column].start;
  }
  view.dispatch({ selection: { anchor: block.start + target }, scrollIntoView: true });
  return true;
}

export const tableKeys = [
  ['Tab', 'next'],
  ['Shift-Tab', 'previous'],
  ['Enter', 'down'],
  ['Home', 'start'],
  ['End', 'end'],
].map(([key, direction]) => ({ key, run: (view) => tableCommand(view, direction) }));
