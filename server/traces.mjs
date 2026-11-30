import fs from 'node:fs';
import path from 'node:path';

const actions = new Set([
  'queued',
  'started',
  'thread-linked',
  'turn-linked',
  'child-linked',
  'suggestion-ready',
  'direct-edit-ready',
  'failed',
  'interrupted',
  'recovered',
  'accepted',
  'applying',
  'applied',
  'dismissed',
  'conflict',
]);

export const validId = (id) =>
  typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id);

function location(dir, run) {
  if (!validId(run.id) || !/^\d{4}-\d{2}-\d{2}T/.test(run.created))
    throw Error('Invalid trace identity.');
  return path.join(dir, 'traces', ...run.created.slice(0, 10).split('-'), run.id + '.jsonl');
}

// studio.json commits the latest event with the workspace change. Replay it after an interrupted append.
function journal(dir, run) {
  const file = location(dir, run);
  let data;
  try {
    data = fs.readFileSync(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    data = Buffer.alloc(0);
  }
  const end = data.lastIndexOf(10) + 1;
  if (end < data.length) fs.truncateSync(file, end);
  const events = [];
  let partial = false;
  for (const line of data.subarray(0, end).toString().split('\n')) {
    if (!line) continue;
    try {
      const entry = JSON.parse(line);
      if (
        entry?.runId !== run.id ||
        !Number.isSafeInteger(entry.sequence) ||
        entry.sequence <= (events.at(-1)?.sequence || 0) ||
        !actions.has(entry.action)
      ) {
        partial = true;
        continue;
      }
      events.push(entry);
    } catch {
      // Leave the damaged record in place. Other events can still be inspected.
      partial = true;
    }
  }
  for (const event of [...(run.unsyncedTrace || []), run.lastTrace]) {
    if (!event || event.sequence <= (events.at(-1)?.sequence || 0)) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, JSON.stringify(event) + '\n', { mode: 0o600, flush: true });
    events.push(event);
  }
  delete run.unsyncedTrace;
  return {
    events,
    partial: partial || events.some((event, index) => event.sequence !== index + 1),
  };
}

export class RunJournal {
  constructor(ws) {
    this.ws = ws;
  }
  read(run) {
    try {
      return journal(this.ws.dataDir, run);
    } catch {
      // An unavailable journal must not prevent note edits. Unflushed events stay in studio.json.
      return { events: run.unsyncedTrace || (run.lastTrace ? [run.lastTrace] : []), partial: true };
    }
  }
  remove(run) {
    fs.rmSync(location(this.ws.dataDir, run), { force: true });
  }
  record(run, action, { revision, childId } = {}) {
    if (!actions.has(action)) throw Error('Unknown trace action.');
    const event = {
      sequence: (run.lastTrace?.sequence || 0) + 1,
      at: new Date().toISOString(),
      runId: run.id,
      action,
      status: run.state,
    };
    if (validId(run.threadId)) event.threadId = run.threadId;
    if (validId(run.turnId)) event.turnId = run.turnId;
    if (validId(childId)) event.childId = childId;
    if (typeof revision === 'string' && /^[a-f\d]{64}$/.test(revision)) event.revision = revision;
    run.lastTrace = event;
    (run.unsyncedTrace ??= []).push(event);
    this.ws.persist();
    this.read(run);
  }
}
