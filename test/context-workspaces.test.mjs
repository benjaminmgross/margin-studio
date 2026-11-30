import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace } from '../server/workspace.mjs';

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'margin-libraries-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Workspace(path.join(dir, 'store'));
  const [a, b] = ['a.md', 'b.md'].map((name) => path.join(path.dirname(store.data.active), name));
  for (const file of [a, b]) fs.writeFileSync(file, '# Note\n');
  const folders = ['platform', 'docs', 'thoughts', 'wiki', 'local'].map((name) =>
    path.join(dir, name),
  );
  for (const folder of folders) fs.mkdirSync(folder);
  return { store, a, b, folders, dir };
}

test('workspaces copy four authorized folders, merge existing roots, and isolate notes and sessions', (t) => {
  const { store, a, b, folders } = fixture(t);
  const library = folders.slice(0, 4);
  store.setContexts(a, library);
  const saved = store.saveContextWorkspace(a, ' Research ');
  assert.equal(saved.name, 'Research');
  assert.deepEqual(store.note(b).contexts, []);
  assert.throws(() => store.saveContextWorkspace(a, 'research'), /name|exists/i);
  store.setContexts(b, [folders[4], folders[0]]);
  store.data.sessions[b] = { id: 'old' };
  const version = store.contextVersion(b);
  assert.deepEqual(store.applyContextWorkspace(b, saved.id), [folders[4], ...library]);
  assert.equal(store.contextVersion(b), version + 1);
  assert.equal(store.data.sessions[b], undefined);
  store.data.sessions[b] = { id: 'current' };
  store.applyContextWorkspace(b, saved.id);
  assert.equal(store.contextVersion(b), version + 1);
  assert.equal(store.data.sessions[b].id, 'current');
  store.setContexts(a, [folders[4]]);
  const restart = new Workspace(store.dataDir);
  assert.deepEqual(restart.data.contextWorkspaces[0].folders, library);
  restart.deleteContextWorkspace(saved.id);
  assert.deepEqual(restart.note(b).contexts, [folders[4], ...library]);
  assert.deepEqual(new Workspace(store.dataDir).data.contextWorkspaces, []);
});

test('legacy notes start with an empty workspace library and invalid saved folders fail atomically', (t) => {
  const { store, a, b, folders } = fixture(t);
  store.setContexts(a, folders.slice(0, 4));
  delete store.data.contextWorkspaces;
  store.persist();
  const migrated = new Workspace(store.dataDir);
  assert.deepEqual(migrated.data.contextWorkspaces, []);
  assert.throws(() => migrated.saveContextWorkspace(b, 'Empty'), /attach/i);
  const saved = migrated.saveContextWorkspace(a, 'Library');
  fs.rmdirSync(folders[2]);
  assert.throws(() => migrated.applyContextWorkspace(b, saved.id), /folder|available/i);
  fs.symlinkSync(folders[4], folders[2], 'dir');
  assert.throws(() => migrated.applyContextWorkspace(b, saved.id), /moved|changed/i);
  assert.deepEqual(migrated.note(b).contexts, []);
  assert.equal(migrated.contextVersion(b), 0);
});
