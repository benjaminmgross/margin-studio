import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace } from '../server/workspace.mjs';
import { Studio } from '../server/studio.mjs';

test('opening an individual note persists exactly that file and permits normal edits', async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'margin-selected-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = path.join(dir, 'store');
  const selected = path.join(dir, 'Selected.markdown'),
    sibling = path.join(dir, 'Sibling.md');
  fs.writeFileSync(selected, '# Selected');
  fs.writeFileSync(sibling, '# Sibling');
  const ws = new Workspace(store);
  const studio = new Studio(
    ws,
    async () => {},
    async () => ({}),
  );
  const roots = [...studio.state().roots];
  const opened = studio.open(selected, { selected: true });
  assert.equal(opened.text, '# Selected');
  ws.save(selected, opened.version, '# Revised');
  assert.deepEqual(studio.state().files, [selected]);
  assert.deepEqual(studio.state().roots, roots);
  assert.throws(() => studio.open(sibling), /outside/);
  assert.throws(() => ws.tree(dir), /outside/);
  assert.throws(() => ws.reference(selected, 'Sibling.md'), /not found/);
  const reopened = new Workspace(store);
  assert.equal(reopened.data.active, selected);
  assert.equal(reopened.note(selected).text, '# Revised');
  fs.unlinkSync(selected);
  fs.symlinkSync(sibling, selected);
  assert.throws(() => reopened.note(selected), /outside/);
  fs.unlinkSync(selected);
  fs.mkdirSync(selected);
  fs.writeFileSync(path.join(selected, 'Child.md'), '# Child');
  assert.throws(() => reopened.tree(selected), /outside/);
  assert.throws(() => reopened.note(path.join(selected, 'Child.md')), /outside/);
});

test('an invalid selected note adds no file grant and preserves the active document', (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'margin-invalid-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const studio = new Studio(
    new Workspace(path.join(dir, 'store')),
    async () => {},
    async () => ({}),
  );
  const active = studio.state().active;
  const file = path.join(dir, 'Broken.md');
  fs.writeFileSync(file, Buffer.from([0xff]));
  assert.throws(() => studio.open(file, { selected: true }), /UTF-8/);
  assert.equal(studio.state().active, active);
  assert.deepEqual(studio.state().files, []);
});
