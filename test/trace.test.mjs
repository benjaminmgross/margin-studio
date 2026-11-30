import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace } from '../server/workspace.mjs';
import { Studio } from '../server/studio.mjs';
import * as session from '../server/session.mjs';

const insert = { mode: 'insert', placement: 'insert', markdown: 'A private result.' };
const auth = async () => ({ connected: true });

function fixture(t, readTurn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'margin-run-traces-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ws = new Workspace(dir);
  let count = 0;
  const runner = async (job) => {
    job.onThread('thread-shared');
    job.onTurn('turn-' + ++count);
    job.onChild('thread-child');
    job.onEvent({ kind: 'tool', label: 'Read file · private/path.md' });
    return insert;
  };
  const studio = new Studio(ws, runner, auth, readTurn);
  const note = ws.note(ws.data.active);
  const ask = async () => {
    const run = studio.ask({
      file: note.file,
      version: note.version,
      from: 0,
      to: 1,
      instruction: 'Investigate a private instruction.',
    });
    await studio.queue.get(note.file);
    return run;
  };
  const reopen = () => new Studio(new Workspace(dir), runner, auth, readTurn);
  return { ws, dir, note, studio, ask, reopen };
}

test('a tile reopens its own turn after another request and a context rotation, with private chronological local outcomes', async (t) => {
  const lookedUp = [];
  const { dir, ws, note, studio, ask, reopen } = fixture(t, async (thread, turn) => {
    lookedUp.push([thread, turn]);
    return { id: turn, status: 'completed', items: [] };
  });
  const first = await ask();
  const second = await ask();
  studio.resolve({ id: second.id, action: 'dismiss' });
  studio.resolve({ id: first.id, action: 'accept' });
  ws.setContexts(note.file, [dir]);
  const other = reopen();
  const trace = await other.trace(first.id);
  assert.deepEqual(lookedUp, [['thread-shared', 'turn-1']]);
  assert.deepEqual(trace.codex.children, ['thread-child']);
  assert.equal(trace.codex.status, 'completed');
  assert.deepEqual(
    trace.events.map((x) => x.sequence),
    trace.events.map((_, i) => i + 1),
  );
  assert.deepEqual(
    trace.events.slice(-2).map((x) => x.action),
    ['accepted', 'applied'],
  );
  assert.equal(trace.events.at(-1).revision, other.ws.note(note.file).version);
  assert.equal((await other.trace(second.id)).events.at(-1).action, 'dismissed');
  const parts = first.created.slice(0, 10).split('-');
  const log = path.join(dir, 'traces', ...parts, first.id + '.jsonl');
  const contents = fs.readFileSync(log, 'utf8');
  assert.equal(contents.trimEnd().split('\n').length, trace.events.length);
  assert.doesNotMatch(contents, /private|Writing with Margin|\/Users\/|Fieldnotes|\.md/);
  assert.equal(fs.statSync(log).mode & 0o077, 0);
  await assert.rejects(other.trace('other-id'), /Unknown request/);
});

test('missing Codex history and older tiles still expose local activity without guessing another turn', async (t) => {
  let calls = 0;
  const { ws, ask, reopen } = fixture(t, async () => {
    calls++;
    throw Error('Unavailable');
  });
  const run = await ask();
  const other = reopen();
  assert.equal((await other.trace(run.id)).codex.status, 'unavailable');
  delete ws.data.runs[0].turnId;
  ws.persist();
  assert.equal((await reopen().trace(run.id)).codex.status, 'unlinked');
  assert.equal(calls, 1);
});

test('relaunch recovers a completed interrupted turn as a reviewable edit and preserves later typing', async (t) => {
  const { ws, note, ask, reopen } = fixture(t, async (thread, id) => ({
    id,
    status: 'completed',
    items: [{ type: 'agentMessage', phase: 'final_answer', text: JSON.stringify(insert) }],
  }));
  const run = await ask();
  delete run.result;
  run.state = 'running';
  ws.persist();
  const revised = note.text + '\nPersonal follow-up.';
  ws.save(note.file, note.version, revised);
  const restored = reopen();
  await restored.ready;
  const activity = restored.state().runs[0];
  assert.equal(activity.state, 'suggestion');
  assert.equal(activity.result.markdown, insert.markdown);
  assert.equal(restored.ws.note(note.file).text, revised);
  assert.equal((await restored.trace(run.id)).events.at(-1).action, 'recovered');
});

test('interruption after the note rename recovers the applied edit exactly once', async (t) => {
  const { ws, studio, note, ask, reopen } = fixture(t);
  const run = await ask();
  const save = ws.save.bind(ws);
  let lastSnapshot;
  ws.save = (...args) => {
    lastSnapshot = fs.readFileSync(ws.stateFile);
    save(...args);
    throw Error('simulated termination after rename');
  };
  assert.throws(() => studio.resolve({ id: run.id, action: 'auto' }), /simulated/);
  assert.equal(JSON.parse(lastSnapshot).runs[0].state, 'applying');
  fs.writeFileSync(ws.stateFile, lastSnapshot);
  // The note landed, but the last applied event was not flushed before a simulated power loss.
  const log = path.join(
    ws.dataDir,
    'traces',
    ...run.created.slice(0, 10).split('-'),
    run.id + '.jsonl',
  );
  const rows = fs.readFileSync(log, 'utf8').trimEnd().split('\n');
  fs.writeFileSync(log, rows.slice(0, -1).join('\n') + '\n{"sequence":');
  const restored = reopen();
  await restored.ready;
  assert.equal(restored.state().runs[0].state, 'applied');
  assert.throws(() => restored.resolve({ id: run.id, action: 'auto' }), /already been handled/);
  assert.equal(restored.ws.note(note.file).text.split(insert.markdown).length, 2);
  const repaired = fs
    .readFileSync(log, 'utf8')
    .trimEnd()
    .split('\n')
    .map((row) => JSON.parse(row));
  assert.deepEqual(repaired.filter((event) => event.action === 'applied').length, 1);
  assert.equal(repaired.at(-1).sequence, repaired.length);
});

test('legacy direct edits without a durable write intent require review after restart', async (t) => {
  const { ws, ask, reopen } = fixture(t);
  const run = await ask();
  delete run.lastTrace;
  delete run.threadId;
  delete run.turnId;
  ws.persist();
  const restored = reopen();
  assert.equal(restored.state().runs[0].state, 'suggestion');
  assert.throws(() => restored.resolve({ id: run.id, action: 'auto' }));
});

test('history projection includes only the requested turn and exposes metadata only', async () => {
  const item = { id: 'm', type: 'agentMessage', phase: 'final_answer', text: 'sensitive answer' };
  const client = {
    request: async (method, params) => {
      assert.equal(params.threadId, 't');
      return {
        thread: {
          id: 't',
          turns: [
            { id: 'old', status: 'completed', items: [] },
            { id: 'wanted', status: 'completed', items: [item] },
          ],
        },
      };
    },
  };
  const turn = await session.findTurn(client, 't', 'wanted');
  assert.equal(turn.id, 'wanted');
  assert.equal(await session.findTurn(client, 't', 'missing'), undefined);
  const summary = session.describeTurn(turn);
  assert.deepEqual(
    summary.items.map((x) => x.label),
    ['Agent response'],
  );
  assert.doesNotMatch(JSON.stringify(summary), /sensitive/);
});

test('a damaged journal leaves other notes editable and reports its surviving history', async (t) => {
  const { ask, note, dir, reopen } = fixture(t, async () => undefined);
  const run = await ask();
  const file = path.join(dir, 'traces', ...run.created.slice(0, 10).split('-'), run.id + '.jsonl');
  const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
  lines[1] = 'damaged record';
  lines[2] = 'null';
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const restored = reopen();
  assert.equal(restored.open(note.file).text, note.text);
  restored.resolve({ id: run.id, action: 'dismiss' });
  const trace = await restored.trace(run.id);
  assert.equal(trace.partial, true);
  assert.equal(trace.events.at(-1).sequence, run.lastTrace.sequence + 1);
  assert.equal(trace.events.at(-1).action, 'dismissed');
  assert.ok(fs.readFileSync(file, 'utf8').includes('damaged record\n'));
});

test('workspace state holds unflushed events until the journal directory is writable again', async (t) => {
  const { studio, ask, dir, reopen } = fixture(t, async () => undefined);
  const blocked = path.join(dir, 'traces');
  fs.writeFileSync(blocked, 'temporarily unavailable');
  const run = await ask();
  const partial = await studio.trace(run.id);
  assert.equal(partial.partial, true);
  studio.resolve({ id: run.id, action: 'dismiss' });
  fs.unlinkSync(blocked);
  const trace = await reopen().trace(run.id);
  assert.equal(trace.partial, false);
  assert.equal(trace.events[0].action, 'queued');
  assert.equal(trace.events.at(-1).action, 'dismissed');
  assert.deepEqual(
    trace.events.map((event) => event.sequence),
    trace.events.map((_, i) => i + 1),
  );
});

test('removing a finished activity removes only its local journal, even across an interrupted deletion', async (t) => {
  const { studio, ask, dir, ws, reopen } = fixture(t);
  const run = await ask();
  const other = await ask();
  assert.throws(() => studio.resolve({ id: run.id, action: 'forget' }), /finish|dismiss/i);
  studio.resolve({ id: run.id, action: 'dismiss' });
  const log = path.join(dir, 'traces', ...run.created.slice(0, 10).split('-'), run.id + '.jsonl');
  assert.equal(fs.existsSync(log), true);
  // Restore the state immediately after deletion intent was saved.
  run.state = 'forgetting';
  ws.persist();
  const restarted = reopen();
  assert.equal(fs.existsSync(log), false);
  assert.deepEqual(
    restarted.state().runs.map((r) => r.id),
    [other.id],
  );
  restarted.resolve({ id: other.id, action: 'dismiss' });
  restarted.resolve({ id: other.id, action: 'forget' });
  assert.equal(reopen().state().runs.length, 0);
});

test('an inaccessible journal delays removal without blocking the next launch', async (t) => {
  const { studio, ask, dir, note, reopen } = fixture(t, async () => undefined);
  const run = await ask();
  studio.resolve({ id: run.id, action: 'dismiss' });
  const journals = path.join(dir, 'traces');
  const stored = path.join(dir, 'moved-away');
  fs.renameSync(journals, stored);
  fs.writeFileSync(journals, 'temporarily unavailable');
  assert.throws(
    () => studio.resolve({ id: run.id, action: 'forget' }),
    (error) => error.status === 503,
  );
  const restarted = reopen();
  assert.equal(restarted.open(note.file).text, note.text);
  assert.equal(restarted.state().runs[0].state, 'forgetting');
  fs.unlinkSync(journals);
  fs.renameSync(stored, journals);
  assert.equal(reopen().state().runs.length, 0);
  assert.equal(
    fs.existsSync(path.join(journals, ...run.created.slice(0, 10).split('-'), run.id + '.jsonl')),
    false,
  );
});
