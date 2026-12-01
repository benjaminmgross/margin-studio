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

function fileStudio(t, runSession = async () => ({})) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'margin-recent-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = path.join(dir, 'store');
  const launch = () => new Studio(new Workspace(store), runSession, async () => ({}));
  const create = (name, text = '# Note') => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, text);
    return file;
  };
  return { dir, store, launch, create, studio: launch() };
}

test('closing and reopening restores per-note folders, conversation and edits across restarts', (t) => {
  const { dir, launch, create, studio } = fileStudio(t);
  const first = create('Observations.md');
  const second = create('Methods.md');
  const wiki = path.join(dir, 'Wiki');
  fs.mkdirSync(wiki);
  const note = studio.open(first, { selected: true });
  studio.ws.setContexts(first, [wiki]);
  studio.ws.data.sessions[first] = {
    id: 'thread-1',
    contextVersion: studio.ws.contextVersion(first),
  };
  studio.ws.save(first, note.version, '# Updated');
  studio.open(second, { selected: true });
  studio.open(first);
  assert.deepEqual(studio.state().recentFiles.slice(0, 2), [first, second]);
  assert.deepEqual(studio.closeFile(first), { active: second });
  assert.deepEqual(studio.state().files, [second]);
  assert.throws(() => studio.open(first), /outside/);
  assert.throws(() => studio.ws.setContexts(first, []), /outside/);
  assert.deepEqual(studio.closeFile(first), { active: second });
  const reopened = launch();
  const restored = reopened.reopenRecent(first);
  assert.equal(restored.text, '# Updated');
  assert.deepEqual(restored.contexts, [wiki]);
  assert.equal(reopened.ws.data.sessions[first].id, 'thread-1');
  assert.equal(reopened.state().recentFiles.filter((p) => p === first).length, 1);
  assert.equal(reopened.state().active, first);
  // Closing a background file leaves the currently open note in place.
  assert.deepEqual(reopened.closeFile(second), { active: first });
  assert.deepEqual(reopened.closeFile(first), { active: null });
  assert.equal(launch().state().active, null);
});

test('legacy open notes are recent and missing or redirected history entries grant nothing', (t) => {
  const { studio, launch, create } = fileStudio(t);
  const a = create('Alpha.md');
  const b = create('Beta.md');
  const other = create('Other.md');
  studio.open(a, { selected: true });
  studio.open(b, { selected: true });
  delete studio.ws.data.recentFiles;
  studio.ws.persist();
  const migrated = launch();
  assert.deepEqual(migrated.state().recentFiles, [b, a]);
  fs.unlinkSync(a);
  assert.deepEqual(migrated.closeFile(b), { active: null });
  assert.deepEqual(migrated.closeFile(a), { active: null });
  assert.throws(() => migrated.reopenRecent(a), /unavailable|not found/i);
  assert.throws(() => migrated.reopenRecent(other), /recent/i);
  fs.symlinkSync(other, a);
  assert.throws(() => migrated.reopenRecent(a), /moved|changed|location/i);
  assert.deepEqual(migrated.state().files, []);
  assert.equal(migrated.state().active, null);
  assert.throws(() => migrated.ws.note(other), /outside/);
});

test('closing a folder note keeps the tree browsable and holds a pending direct edit for review', async (t) => {
  const gate = Promise.withResolvers();
  const { studio } = fileStudio(t, async () => {
    await gate.promise;
    return { mode: 'insert', placement: 'insert', markdown: 'New material.' };
  });
  const note = studio.open(studio.state().active);
  const ask = () =>
    studio.ask({
      file: note.file,
      version: note.version,
      from: 0,
      to: 1,
      instruction: 'Insert a sentence.',
    });
  const first = ask();
  assert.deepEqual(studio.closeFile(note.file), { active: null });
  assert.ok(studio.ws.tree(path.dirname(note.file)).some((item) => item.path === note.file));
  gate.resolve();
  await studio.queue.get(note.file);
  assert.equal(first.state, 'suggestion');
  assert.match(first.reason, /closed/i);
  assert.equal(studio.reopenRecent(note.file).text, note.text);
  const direct = ask();
  await studio.queue.get(note.file);
  assert.equal(direct.state, 'direct');
  studio.closeFile(note.file);
  assert.equal(direct.state, 'suggestion');
  assert.deepEqual(studio.resolve({ id: direct.id, action: 'auto' }), { state: 'suggestion' });
  studio.reopenRecent(note.file);
  assert.equal(studio.resolve({ id: direct.id, action: 'accept' }).state, 'applied');
});

test('closing a folder note in one window holds its running edit without switching another window', async (t) => {
  const gate = Promise.withResolvers();
  const { studio, create } = fileStudio(t, async () => {
    await gate.promise;
    return { mode: 'replace', placement: 'replace', markdown: 'Reviewed wording' };
  });
  const note = studio.open(studio.state().active);
  const run = studio.ask({
    file: note.file,
    version: note.version,
    from: 0,
    to: 1,
    instruction: 'Replace the selection.',
  });
  const other = create('Other window.md');
  studio.open(other, { selected: true });
  assert.deepEqual(studio.closeFile(note.file), { active: other });
  assert.deepEqual(studio.closeFile(note.file), { active: other });
  gate.resolve();
  await studio.queue.get(note.file);
  assert.equal(run.state, 'suggestion');
  assert.match(run.reason, /closed/i);
  assert.deepEqual(studio.resolve({ id: run.id, action: 'auto' }), { state: 'suggestion' });
  assert.equal(studio.state().active, other);
  assert.equal(fs.readFileSync(note.file, 'utf8'), note.text);
});

test('restart completes a direct edit’s interrupted transition to review and records it once', async (t) => {
  const { studio, launch, create } = fileStudio(t, async () => ({
    mode: 'insert',
    placement: 'insert',
    markdown: 'Source note.',
  }));
  const note = studio.open(create('Report.md'), { selected: true });
  const run = studio.ask({
    file: note.file,
    version: note.version,
    from: 0,
    to: 1,
    instruction: 'Insert a sentence.',
  });
  await studio.queue.get(note.file);
  assert.equal(run.state, 'direct');
  studio.journal.record = () => {
    throw new Error('simulated interruption after close');
  };
  assert.throws(() => studio.closeFile(note.file), /simulated interruption/);
  const reopened = launch();
  const restored = reopened.state().runs[0];
  assert.equal(restored.state, 'suggestion');
  assert.match(restored.reason, /closed/i);
  reopened.closeFile(note.file);
  const events = (await reopened.trace(restored.id)).events;
  assert.equal(events.at(-1).action, 'suggestion-ready');
  assert.equal(events.filter((event) => event.action === 'suggestion-ready').length, 1);
  assert.equal(fs.readFileSync(note.file, 'utf8'), note.text);
});

test('an activity reopens only its recorded file with context after recent history has filled up', async (t) => {
  const { dir, studio, create } = fileStudio(t, async () => ({
    mode: 'suggest',
    placement: 'insert',
    markdown: 'Source note.',
  }));
  const note = studio.open(create('Original report.md'), { selected: true });
  const wiki = path.join(dir, 'Wiki');
  fs.mkdirSync(wiki);
  studio.ws.setContexts(note.file, [wiki]);
  const run = studio.ask({
    file: note.file,
    version: note.version,
    from: 0,
    to: 1,
    instruction: 'Check the date.',
  });
  await studio.queue.get(note.file);
  studio.closeFile(note.file);
  for (let i = 0; i < 51; i++) studio.open(create('Later ' + i + '.md'), { selected: true });
  assert.ok(!studio.state().recentFiles.includes(note.file));
  assert.throws(() => studio.reopenRecent(note.file), /recent/i);
  assert.throws(() => studio.reopenRun('not-a-run'), /unknown request/i);
  assert.deepEqual(studio.reopenRun(run.id).contexts, [wiki]);
  assert.equal(studio.state().recentFiles[0], note.file);
  studio.closeFile(note.file);
  fs.unlinkSync(note.file);
  fs.symlinkSync(create('Moved report.md'), note.file);
  assert.throws(() => studio.reopenRun(run.id), /moved/i);
  assert.ok(!studio.state().files.includes(note.file));
});
