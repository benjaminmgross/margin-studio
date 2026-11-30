import test from 'node:test';
import assert from 'node:assert/strict';
import {
  realpathSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Workspace } from '../server/workspace.mjs';
import { makeAnchor, locateAnchor, editFor } from '../src/anchor.mjs';

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'margin-test-'));
  const store = new Workspace(path.join(dir, 'data'));
  const root = path.join(dir, 'notes');
  mkdirSync(root);
  writeFileSync(path.join(root, 'sample.md'), '# Sample\n\nA claim.');
  store.addRoot(root);
  return { dir, store, root, file: path.join(root, 'sample.md') };
}
test('optimistic saves preserve external changes and real Markdown bytes', () => {
  const { store, file } = fixture();
  const note = store.note(file);
  writeFileSync(file, 'changed in another editor');
  assert.throws(() => store.save(file, note.version, 'overwritten'), /changed/i);
  assert.equal(readFileSync(file, 'utf8'), 'changed in another editor');
});
test('note context persists and supports moving from an unhelpful index to nested source evidence', async () => {
  const { dir, store, file } = fixture();
  const wiki = path.join(dir, 'wiki');
  mkdirSync(path.join(wiki, 'pages'), { recursive: true });
  writeFileSync(path.join(wiki, 'index.md'), 'No results here.');
  writeFileSync(path.join(wiki, 'pages', 'sky.md'), 'Observatory marker: cobalt.');
  store.setContexts(file, [wiki]);
  const reopened = new Workspace(store.dataDir);
  assert.deepEqual(reopened.note(file).contexts, [realpathSync(wiki)]);
  const read = reopened.contextReader([wiki]);
  assert.match(await read('read_file', { root: 'r1', path: 'index.md' }), /No results/);
  assert.match(await read('search_files', { root: 'r1', query: 'cobalt' }), /pages\/sky.md/);
  symlinkSync(file, path.join(wiki, 'escape.md'));
  await assert.rejects(read('read_file', { root: 'r1', path: 'escape.md' }), /outside|link/i);
});
test('anchored edit follows typing above it, then detects changed or ambiguous passages', () => {
  const source = '# Notes\n\nA claim.\n\nAnother paragraph.';
  const p = source.indexOf('A claim.');
  const anchor = makeAnchor(source, p, p);
  const moved = 'Preface.\n\n' + source;
  assert.equal(locateAnchor(moved, anchor).from, moved.indexOf('A claim.'));
  assert.equal(locateAnchor(source.replace('A claim.', 'A claim. Revised.'), anchor), null);
  assert.equal(locateAnchor('A claim.\n\nA claim.', anchor), null);
  const e = editFor(moved, anchor, 'insert', 'Cited evidence.');
  assert.equal(
    moved.slice(0, e.from) + e.insert + moved.slice(e.to),
    'Preface.\n\n# Notes\n\nA claim.\n\nCited evidence.\n\nAnother paragraph.',
  );
});

test('BOM and CRLF are invisible to editor coordinates and survive an edit', () => {
  const { store, file } = fixture();
  const raw = '\ufeff# Title\r\n\r\nA second paragraph.\r\n\r\nThe last paragraph.';
  writeFileSync(file, raw);
  const note = store.note(file);
  assert.equal(note.text, '# Title\n\nA second paragraph.\n\nThe last paragraph.');
  const pos = note.text.indexOf('last');
  assert.equal(makeAnchor(note.text, pos, pos).text, 'The last paragraph.');
  const next = store.save(file, note.version, note.text.replace('last', 'final'));
  assert.equal(readFileSync(file, 'utf8'), raw.replace('last', 'final'));
  assert.equal(store.note(file).version, next.version);
});
test('a whole paragraph anchor includes soft wraps and refuses added continuation lines', () => {
  const source = 'Above.\n   \nFirst line\nsecond line.\n\nBelow.';
  const at = source.indexOf('second');
  const anchor = makeAnchor(source, at, at);
  assert.equal(anchor.text, 'First line\nsecond line.');
  assert.equal(
    locateAnchor(source.replace('second line.', 'second line.\nUser continuation.'), anchor),
    null,
  );
  assert.equal(
    locateAnchor(source.replace('First line', 'User prefix.\nFirst line'), anchor),
    null,
  );
  assert.equal(makeAnchor(source, source.indexOf('   ') + 2, source.indexOf('   ') + 2).text, '');
});
test('startup migrates the starter and its metadata from an aliased data directory', () => {
  const { dir } = fixture();
  const actual = path.join(dir, 'private-data'),
    alias = path.join(dir, 'data-alias');
  mkdirSync(actual);
  symlinkSync(actual, alias);
  const first = new Workspace(alias),
    aliasNote = path.join(alias, 'Fieldnotes', 'Writing with Margin.md');
  const legacy = {
    roots: [path.dirname(aliasNote)],
    active: aliasNote,
    contexts: { [aliasNote]: [alias] },
    sessions: { [aliasNote]: { id: 'session-1' } },
    runs: [],
  };
  writeFileSync(first.stateFile, JSON.stringify(legacy));
  const reopened = new Workspace(alias);
  const note = reopened.note(reopened.data.active);
  assert.deepEqual(note.contexts, [realpathSync(actual)]);
  assert.equal(reopened.data.sessions[note.file].id, 'session-1');
});

test('mixed newline files retain unchanged surrounding line endings on insertion', () => {
  const { store, file } = fixture();
  writeFileSync(file, 'one\r\ntwo\nthree\rfour');
  const note = store.note(file);
  store.save(file, note.version, note.text.replace('two\n', 'two\nnew\n'));
  assert.equal(readFileSync(file, 'utf8'), 'one\r\ntwo\nnew\nthree\rfour');
});

test('a local wiki citation opens the attached source without adding an editable workspace', () => {
  const { dir, store, file } = fixture();
  const wiki = path.join(dir, 'Observatory', 'wiki');
  mkdirSync(path.join(wiki, 'pages'), { recursive: true });
  writeFileSync(path.join(wiki, 'pages', 'instrument.md'), '# The instrument');
  store.setContexts(file, [wiki]);
  const result = store.reference(file, 'pages/instrument.md');
  assert.equal(result.kind, 'source');
  assert.equal(result.text, '# The instrument');
  assert.throws(() => store.note(result.file), /outside/);
  store.setContexts(file, []);
  assert.throws(() => store.reference(file, 'pages/instrument.md'), /found|available/);
});
