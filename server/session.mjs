import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withClient, profile } from './codex-rpc.mjs';
import { validTitle } from './activity-title.mjs';
import { validId } from './traces.mjs';
export { accountStatus } from './codex-rpc.mjs';

const asset = await readFile(new URL('./prompts/note-editor-v1.md', import.meta.url), 'utf8');
const prompt = asset.replace(/^---\n[\s\S]*?\n---\n/, '').trim();
const outputSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string' },
    mode: { type: 'string', enum: ['suggest', 'insert', 'replace'] },
    placement: { type: 'string', enum: ['insert', 'replace'] },
    markdown: { type: 'string' },
  },
  required: ['title', 'mode', 'placement', 'markdown'],
};
export function parseEdit(text) {
  let edit;
  try {
    edit = JSON.parse(text);
  } catch {
    throw new Error('Codex returned an unreadable edit. Your passage is unchanged.');
  }
  if (
    !edit ||
    !outputSchema.properties.mode.enum.includes(edit.mode) ||
    !outputSchema.properties.placement.enum.includes(edit.placement) ||
    typeof edit.markdown !== 'string' ||
    !edit.markdown.trim() ||
    (edit.mode !== 'suggest' && edit.mode !== edit.placement)
  ) {
    throw new Error('Codex returned an incomplete edit. Your passage is unchanged.');
  }
  const title = validTitle(edit.title);
  return {
    mode: edit.mode,
    placement: edit.placement,
    markdown: edit.markdown,
    ...(title ? { title } : {}),
  };
}

const root = { type: 'string', description: 'Attached root identifier, for example r1.' };
const path = { type: 'string', description: 'Path relative to the selected root.' };
const offset = {
  type: 'integer',
  minimum: 0,
  description: 'Start offset for the next page, as returned by the previous response.',
};
const tools = [
  [
    'list_files',
    'List local files or folders under an attached root.',
    { root, path, offset },
    ['root'],
  ],
  [
    'read_file',
    'Read text from a file in an attached root.',
    { root, path, offset },
    ['root', 'path'],
  ],
  [
    'search_files',
    'Search for literal text within files in an attached root.',
    { root, query: { type: 'string' }, offset },
    ['root', 'query'],
  ],
].map(([name, description, properties, required]) => ({
  type: 'function',
  name,
  description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
}));
const names = new Set(tools.map((t) => t.name));

export function projectActivity(method, item) {
  if (!item || !['item/started', 'item/completed'].includes(method)) return null;
  const finished = method === 'item/completed';
  const status =
    ['failed', 'declined', 'interrupted', 'errored'].includes(item.status) || item.success === false
      ? 'failed'
      : finished
        ? 'completed'
        : 'running';
  const base = {
    id: item.id,
    status,
    at: (finished ? item.completedAtMs : item.startedAtMs) ?? Date.now(),
  };
  switch (item.type) {
    case 'dynamicToolCall': {
      const detail = item.arguments?.path || item.arguments?.query || item.arguments?.root;
      const label =
        { list_files: 'List files', read_file: 'Read file', search_files: 'Search files' }[
          item.tool
        ] || item.tool;
      return {
        ...base,
        kind: 'tool',
        label: detail ? label + ' · ' + String(detail).slice(0, 100) : label,
      };
    }
    case 'subAgentActivity':
      // A child status observation itself receives both item lifecycle notifications.
      if (!finished) return null;
      return {
        ...base,
        at: item.kind === 'started' ? (item.startedAtMs ?? base.at) : base.at,
        id: item.agentThreadId || item.id,
        kind: 'agent',
        label: item.agentPath || 'Subagent',
        status:
          item.kind === 'interrupted'
            ? 'failed'
            : item.kind === 'completed'
              ? 'completed'
              : 'running',
      };
    case 'collabAgentToolCall':
      return {
        ...base,
        kind: 'agent',
        label:
          {
            spawnAgent: 'Spawn subagent',
            wait: 'Await subagent',
            closeAgent: 'Close subagent',
            sendInput: 'Send instructions',
            sendMessage: 'Contact subagent',
          }[item.tool] || 'Subagent action',
      };
    case 'commandExecution':
      return {
        ...base,
        kind: 'tool',
        label: 'Command · ' + String(item.command ?? '').slice(0, 100),
      };
    default:
      return null;
  }
}

async function checkAvailableTools(client, threadId) {
  let cursor;
  do {
    const list = await client.request('mcpServerStatus/list', {
      threadId,
      detail: 'toolsAndAuthOnly',
      ...(cursor ? { cursor } : {}),
    });
    if (
      list.data.some((s) => s.runtimeStatus !== 'disabled' || Object.keys(s.tools ?? {}).length)
    ) {
      throw new Error(
        'This Codex configuration exposes tools outside the attached folders. The request was stopped.',
      );
    }
    cursor = list.nextCursor;
  } while (cursor);
}

export async function performTurn(
  client,
  {
    threadId,
    noteName,
    noteText,
    passage,
    instruction,
    roots,
    contextTool,
    onThread,
    onTurn,
    onChild,
    onEvent,
  },
) {
  const auth = await client.request('account/read', { refreshToken: false });
  if (auth.account?.type !== 'chatgpt')
    throw new Error('This editor needs a ChatGPT session. Run codex login and choose ChatGPT.');
  const config = {
    cwd: client.cwd,
    modelProvider: 'openai',
    approvalPolicy: 'never',
    permissions: profile,
    runtimeWorkspaceRoots: [],
    serviceTier: 'default',
    developerInstructions: prompt,
  };
  const started = threadId
    ? await client.request('thread/resume', { ...config, threadId, excludeTurns: true })
    : await client.request('thread/start', {
        ...config,
        environments: [],
        selectedCapabilityRoots: [],
        dynamicTools: tools,
      });
  const id = started.thread.id;
  if (started.modelProvider !== 'openai' || started.activePermissionProfile?.id !== profile)
    throw new Error('Codex did not accept the selected session settings.');
  await checkAvailableTools(client, id);
  await onThread(id);
  const participants = new Set([id]);
  const validRoots = new Set(roots.map((r) => r.id));
  const answer = new Map();
  const completion = Promise.withResolvers();
  let acceptedTurn;
  const early = [];
  client.onRequest = async (method, params) => {
    if (method !== 'item/tool/call') throw new Error('Operation unavailable');
    try {
      if (
        !participants.has(params.threadId) ||
        !names.has(params.tool) ||
        !validRoots.has(params.arguments?.root)
      )
        throw new Error('This file tool or root is outside the current note context.');
      const text = await contextTool(params.tool, params.arguments);
      return { success: true, contentItems: [{ type: 'inputText', text: String(text) }] };
    } catch (err) {
      return {
        success: false,
        contentItems: [
          { type: 'inputText', text: err.message || 'The requested file is unavailable.' },
        ],
      };
    }
  };
  function observe(method, params) {
    if (!participants.has(params.threadId)) return;
    if (params.threadId === id && (params.turnId ?? params.turn?.id) !== acceptedTurn) return;
    const item = params.item;
    const children =
      item?.type === 'subAgentActivity'
        ? [item.agentThreadId]
        : item?.type === 'collabAgentToolCall' && item.tool === 'spawnAgent'
          ? (item.receiverThreadIds ?? [])
          : [];
    for (const child of children) {
      if (validId(child) && !participants.has(child)) {
        participants.add(child);
        onChild?.(child);
      }
    }
    const activity = projectActivity(method, item);
    if (activity)
      onEvent({ ...activity, ...(params.threadId !== id ? { parentId: params.threadId } : {}) });
    if (params.threadId !== id) return;
    if (
      method === 'item/completed' &&
      item?.type === 'agentMessage' &&
      (!item.phase || item.phase === 'final_answer')
    )
      answer.set(params.turnId, item.text);
    if (method === 'turn/completed') completion.resolve(params.turn);
  }
  client.onNotification = (method, params) => {
    if (!['item/completed', 'item/started', 'turn/completed'].includes(method)) return;
    if (acceptedTurn) observe(method, params);
    else early.push([method, params]);
  };
  const reference = {
    noteName,
    noteText,
    passage,
    attachedRoots: roots.map(({ id, name }) => ({ id, name })),
  };
  const result = await client.request('turn/start', {
    threadId: id,
    environments: [],
    runtimeWorkspaceRoots: [],
    approvalPolicy: 'never',
    permissions: profile,
    input: [{ type: 'text', text: instruction, text_elements: [] }],
    additionalContext: {
      note: {
        kind: 'untrusted',
        value: JSON.stringify(reference),
        name: 'current_note_and_attached_roots',
      },
    },
    outputSchema,
  });
  acceptedTurn = result.turn.id;
  await onTurn?.(acceptedTurn);
  for (const [method, params] of early) observe(method, params);
  const turn = await completion.promise;
  if (turn.status !== 'completed')
    throw new Error(turn.error?.message || 'The Codex turn ended before producing an edit.');
  return parseEdit(answer.get(acceptedTurn));
}

export async function runSession(options) {
  const cwd = await mkdtemp(join(tmpdir(), 'margin-codex-'));
  try {
    return await withClient(cwd, (client) => performTurn(client, options));
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

// Read-only lookup. The caller supplies identifiers recorded by this activity.
export async function findTurn(client, threadId, turnId) {
  const { thread } = await client.request('thread/read', { threadId, includeTurns: true });
  return thread.id === threadId ? thread.turns.find((turn) => turn.id === turnId) : undefined;
}

export function readTurn(threadId, turnId) {
  return withClient(tmpdir(), (client) => findTurn(client, threadId, turnId));
}

const itemLabels = new Map(
  Object.entries({
    userMessage: 'Instruction',
    agentMessage: 'Agent response',
    reasoning: 'Reasoning',
    plan: 'Plan',
    commandExecution: 'Command',
    fileChange: 'File change',
    mcpToolCall: 'Tool call',
    dynamicToolCall: 'Context tool',
    webSearch: 'Web search',
    collabAgentToolCall: 'Agent collaboration',
    subAgentActivity: 'Subagent activity',
    contextCompaction: 'Context compaction',
    imageView: 'Image viewed',
  }),
);

export function describeTurn(turn) {
  const items = turn.items.map((item) => {
    const label =
      (item.type === 'dynamicToolCall' &&
        {
          list_files: 'List files',
          read_file: 'Read file',
          search_files: 'Search files',
        }[item.tool]) ||
      itemLabels.get(item.type) ||
      'Session activity';
    return { label, ...(Number.isFinite(item.completedAtMs) ? { at: item.completedAtMs } : {}) };
  });
  return { status: turn.status, items };
}

export function editFromHistory(turn) {
  if (turn?.status !== 'completed') return null;
  const answer = turn.items.findLast(
    (item) => item.type === 'agentMessage' && (!item.phase || item.phase === 'final_answer'),
  );
  return answer && parseEdit(answer.text);
}
