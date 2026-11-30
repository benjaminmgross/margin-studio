import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { Workspace } from '../server/workspace.mjs';
import { Studio } from '../server/studio.mjs';

test('queued, failed and older requests have bounded titles with task-specific details', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'margin-titles-'));
  const ws = new Workspace(dir);
  const instruction = 'I was hoping you could help me with something. Compare sensor drift across the calibration tables.';
  const failingRunner = async () => { throw new Error('Session offline'); };
  const studio = new Studio(ws, failingRunner, async () => ({}));
  const note = studio.open(ws.data.active);
  const submit = (instruction) => studio.ask({ file: note.file, version: note.version, from: 0, to: 0, instruction });
  const run = submit(instruction);
  assert.equal(run.state, 'queued');
  assert.match(run.title, /sensor drift.*calibration/i);
  assert.ok(run.title.split(/\s+/).length >= 5 && run.title.split(/\s+/).length <= 10);
  const short = submit('Polish');
  assert.match(short.title, /polish/i);
  assert.match(short.title, /Writing with Margin/);
  assert.ok(short.title.split(/\s+/).length >= 5 && short.title.split(/\s+/).length <= 10);
  await studio.queue.get(note.file);
  assert.equal(run.state, 'failed');
  const title = run.title;
  delete run.title;
  ws.persist();
  const reopened = new Studio(new Workspace(dir), failingRunner, async () => ({}));
  const previous = reopened.state().runs.find((entry) => entry.id === run.id);
  assert.equal(previous.title, title);
  assert.equal(previous.instruction, instruction);
});

test('requests run in note order and reuse a session until context changes', async () => {
  const ws = new Workspace(mkdtempSync(path.join(tmpdir(), 'margin-queue-')));
  const supplied = [];
  const runner = async ({ threadId, onThread }) => {
    supplied.push(threadId);
    onThread('thread-' + supplied.length);
    return { mode: 'suggest', placement: 'insert', markdown: 'Source.' };
  };
  const studio = new Studio(ws, runner, async () => ({ connected: true, label: 'Test' }));
  const note = studio.open(ws.data.active);
  const ask = () =>
    studio.ask({
      file: note.file,
      version: note.version,
      from: 0,
      to: 6,
      instruction: 'Could you research this?',
    });
  const a = ask(),
    b = ask();
  await studio.queue.get(note.file);
  assert.deepEqual(supplied, [undefined, 'thread-1']);
  assert.equal(a.state, 'suggestion');
  assert.equal(b.state, 'suggestion');
  ws.setContexts(note.file, [ws.dataDir]);
  ask();
  await studio.queue.get(note.file);
  assert.equal(supplied[2], undefined);
  assert.equal(ws.note(note.file).text, note.text);
});
test('a direct edit falls back to review when the author rewrites the passage', async () => {
  const ws = new Workspace(mkdtempSync(path.join(tmpdir(), 'margin-review-')));
  const studio = new Studio(
    ws,
    async () => ({ mode: 'replace', placement: 'replace', markdown: '# Changed' }),
    async () => ({}),
  );
  const note = studio.open(ws.data.active);
  const run = studio.ask({
    file: note.file,
    version: note.version,
    from: 0,
    to: 0,
    instruction: 'Replace this heading.',
  });
  await studio.queue.get(note.file);
  const newer = note.text.replace('# Writing with Margin', '# My revised title');
  ws.save(note.file, note.version, newer);
  const resolved = studio.resolve({ id: run.id, action: 'auto' });
  assert.equal(resolved.state, 'suggestion');
  assert.equal(ws.note(note.file).text, newer);
});

test('detaching and reattaching folders revokes running tools, skips older queued work and starts fresh', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'margin-revoke-'));
  const ws = new Workspace(dir);
  const note = ws.note(ws.data.active);
  ws.setContexts(note.file, [path.dirname(note.file)]);
  let resolveStarted, releaseWork;
  const started = new Promise((r) => {
    resolveStarted = r;
  });
  const release = new Promise((r) => {
    releaseWork = r;
  });
  const seen = [];
  let worker;
  const studio = new Studio(
    ws,
    async (job) => {
      seen.push(job.threadId);
      job.onThread('thread-' + seen.length);
      if (seen.length === 1) {
        worker = job;
        resolveStarted();
        await release;
      }
      return { mode: 'insert', placement: 'insert', markdown: 'Evidence.' };
    },
    async () => ({ connected: true, label: 'Test' }),
  );
  const ask = () =>
    studio.ask({
      file: note.file,
      version: note.version,
      from: 0,
      to: 6,
      instruction: 'Insert evidence.',
    });
  const first = ask(),
    second = ask();
  await started;
  const read = () =>
    worker.contextTool('read_file', { root: 'r1', path: path.basename(note.file) });
  assert.match(await read(), /Writing with Margin/);
  const inflight = read();
  ws.setContexts(note.file, []);
  ws.setContexts(note.file, [path.dirname(note.file)]);
  await assert.rejects(inflight, /context/i);
  await assert.rejects(read(), /context/i);
  worker.onThread('stale');
  releaseWork();
  await studio.queue.get(note.file);
  assert.equal(first.state, 'suggestion');
  assert.equal(second.state, 'failed');
  ask();
  await studio.queue.get(note.file);
  assert.deepEqual(seen, [undefined, undefined]);
});

test('a second server cannot mutate a running studio even on a different port', async () => {
  const { startStudioServer } = await import('../server/http.mjs');
  const options = {
    dataDir: mkdtempSync(path.join(tmpdir(), 'margin-owner-')),
    port: 0,
    runSession: async () => ({}),
    accountStatus: async () => ({}),
  };
  const first = await startStudioServer(options);
  try {
    await assert.rejects(startStudioServer(options), /another margin studio/i);
    assert.ok(first.listening);
  } finally {
    await new Promise((resolve) => first.close(resolve));
  }
  const reopened = await startStudioServer(options);
  await new Promise((resolve) => reopened.close(resolve));
});
