import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { runSession, performTurn, projectActivity, parseEdit } from '../server/session.mjs';

function simulated(accountType = 'chatgpt') {
  const calls = [];
  const client = {
    async request(method, params) {
      calls.push([method, params]);
      if (method === 'account/read') return { account: { type: accountType } };
      if (method === 'thread/start' || method === 'thread/resume')
        return {
          thread: { id: params.threadId || 'same-thread' },
          modelProvider: 'openai',
          activePermissionProfile: { id: 'margin-note-context-v1' },
        };
      if (method === 'mcpServerStatus/list') return { data: [] };
      if (method === 'turn/start') {
        client.onNotification('item/completed', {
          threadId: 'same-thread',
          turnId: 't1',
          item: {
            type: 'agentMessage',
            phase: 'final_answer',
            text: JSON.stringify({
              title: 'Find the source of the project registry code',
              mode: 'suggest',
              placement: 'insert',
              markdown: 'See wiki/page.md.',
            }),
          },
        });
        client.onNotification('turn/completed', {
          threadId: 'same-thread',
          turn: { id: 't1', status: 'completed' },
        });
        return { turn: { id: 't1' } };
      }
    },
  };
  return { client, calls };
}
const input = {
  noteName: 'Draft.md',
  noteText: 'A claim.',
  passage: 'A claim.',
  instruction: 'Research this.',
  roots: [
    { id: 'r1', name: 'Wiki' },
    { id: 'r2', name: 'Notes' },
  ],
  onThread: () => {},
  onEvent: () => {},
  contextTool: async (name, args) => name + ':' + args.root,
};
test('refuses non-ChatGPT sign-ins before allocating a thread or sending the note', async () => {
  const { client, calls } = simulated('apiKey');
  await assert.rejects(performTurn(client, input), /ChatGPT/);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['account/read'],
  );
});
test('same thread resumes; independent read capabilities can recover through another root', async () => {
  const { client, calls } = simulated();
  const edit = await performTurn(client, { ...input, threadId: 'same-thread' });
  assert.equal(edit.markdown, 'See wiki/page.md.');
  assert.equal(edit.title, 'Find the source of the project registry code');
  const turns = calls.filter(([method]) => method === 'turn/start');
  assert.equal(turns.length, 1);
  assert.ok(turns[0][1].outputSchema.required.includes('title'));
  assert.equal(calls.find((c) => c[0] === 'thread/resume')[1].threadId, 'same-thread');
  for (const root of ['r1', 'r2']) {
    const reply = await client.onRequest('item/tool/call', {
      threadId: 'same-thread',
      tool: 'read_file',
      arguments: { root, path: 'index.md' },
    });
    assert.equal(reply.success, true);
    assert.match(reply.contentItems[0].text, new RegExp(root));
  }
  const invalid = await client.onRequest('item/tool/call', {
    threadId: 'another-thread',
    tool: 'read_file',
    arguments: { root: 'r1', path: 'index.md' },
  });
  assert.equal(invalid.success, false);
  const detached = await client.onRequest('item/tool/call', {
    threadId: 'same-thread',
    tool: 'read_file',
    arguments: { root: 'r3', path: 'index.md' },
  });
  assert.equal(detached.success, false);
});
test('reports genuine child lifecycle identity and observed time', () => {
  const e = projectActivity('item/completed', {
    type: 'subAgentActivity',
    id: 'evt',
    kind: 'completed',
    agentPath: 'fact-checker',
    agentThreadId: 'child',
    startedAtMs: 123,
    completedAtMs: 456,
  });
  assert.equal(e.kind, 'agent');
  assert.equal(e.status, 'completed');
  assert.equal(e.at, 456);
  assert.match(e.label, /fact-checker/);
});
test('projects a child transition once when Codex wraps it in an item lifecycle', () => {
  const item = {
    type: 'subAgentActivity',
    id: 'observation',
    kind: 'started',
    agentThreadId: 'child',
    agentPath: '/root/research',
    startedAtMs: 84,
    completedAtMs: 95,
  };
  assert.equal(projectActivity('item/started', item), null);
  const observed = projectActivity('item/completed', item);
  assert.equal(observed.status, 'running');
  assert.equal(observed.at, 84);
});

test('requires a typed, non-empty edit; conflicting direct edit modes fail closed', () => {
  assert.throws(() => parseEdit('{"mode":"replace","placement":"insert","markdown":"hi"}'));
  assert.throws(() => parseEdit('{"mode":"suggest","placement":"replace","markdown":"  "}'));
});
test('an invalid optional display title cannot discard valid manuscript text', () => {
  const edit = { mode: 'suggest', placement: 'replace', markdown: 'A revised measurement.' };
  for (const title of ['Too short', 'word '.repeat(11), undefined]) {
    assert.deepEqual(parseEdit(JSON.stringify({ ...edit, title })), edit);
  }
});
test(
  'live ChatGPT session recovers from an empty wiki and remembers a sourced fact across processes',
  { skip: process.env.MARGIN_LIVE_SESSION !== '1', timeout: 240000 },
  async () => {
    const code = 'ORCHID-' + randomUUID().slice(0, 8);
    const reads = [];
    const ids = [];
    const shared = {
      ...input,
      noteName: 'Synthetic example.md',
      noteText: 'The project has a registry entry.',
      passage: 'The project has a registry entry.',
      roots: [
        { id: 'r1', name: 'Archive wiki' },
        { id: 'r2', name: 'Source notes' },
      ],
      async contextTool(name, args) {
        reads.push({ name, ...args });
        if (args.root === 'r1')
          return name === 'list_files'
            ? '{"entries":["index.md"]}'
            : 'The archive has no registry code.';
        if (name === 'list_files') return '{"entries":["facts.md"]}';
        if (name === 'search_files')
          return '{"matches":[{"path":"facts.md","line":1,"excerpt":"The active registry code is recorded here."}]}';
        return name === 'read_file' && args.path === 'facts.md'
          ? 'The active registry code is ' + code + '.'
          : 'File unavailable.';
      },
      onThread: (id) => ids.push(id),
    };
    const first = await runSession({
      ...shared,
      instruction:
        'Please look up the current project registry code. Check the Archive wiki and Source notes and cite the file containing the exact code.',
    });
    assert.equal(first.mode, 'suggest');
    assert.match(first.title, /registry/i);
    assert.ok(first.markdown.includes(code));
    assert.match(first.markdown, /facts\.md/);
    assert.ok(reads.some((r) => r.root === 'r1'));
    assert.ok(reads.some((r) => r.root === 'r2' && r.name === 'read_file'));
    const second = await runSession({
      ...shared,
      threadId: ids[0],
      contextTool: async () => {
        throw new Error('Lookup unavailable in this turn.');
      },
      instruction:
        'Insert one sentence after this passage with the exact registry code from our previous turn.',
    });
    assert.deepEqual(ids, [ids[0], ids[0]]);
    assert.equal(second.mode, 'insert');
    assert.equal(second.placement, 'insert');
    assert.ok(second.markdown.includes(code));
  },
);
