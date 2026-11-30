import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';

const exec = promisify(execFile);
const safeEnv = () =>
  Object.fromEntries(
    [
      'PATH',
      'HOME',
      'USER',
      'LANG',
      'LC_ALL',
      'TMPDIR',
      'SystemRoot',
      'LOCALAPPDATA',
      'APPDATA',
      'USERPROFILE',
      'CODEX_HOME',
    ]
      .filter((key) => process.env[key])
      .map((key) => [key, process.env[key]]),
  );
const executable = () => process.env.MARGIN_CODEX_BIN || 'codex';

export async function accountStatus() {
  try {
    const { stdout, stderr } = await exec(executable(), ['login', 'status'], {
      cwd: tmpdir(),
      env: safeEnv(),
      timeout: 9000,
    });
    const connected = /^Logged in using ChatGPT\s*$/im.test(stdout + '\n' + stderr);
    return {
      connected,
      label: connected ? 'ChatGPT session' : 'Sign in with ChatGPT using codex login',
    };
  } catch (err) {
    return {
      connected: false,
      label:
        err.code === 'ENOENT' ? 'Install the Codex CLI' : 'Sign in with ChatGPT using codex login',
    };
  }
}

const profile = 'margin-note-context-v1';
export { profile };

// App-server merges config tables. Disable each configured MCP transport by name.
// No configured command, endpoint credentials, or environment values enter the worker or logs.
async function isolatedArgs(cwd, env) {
  const { stdout } = await exec(executable(), ['mcp', 'list', '--json'], {
    cwd,
    env,
    timeout: 10000,
    maxBuffer: 4 * 1024 * 1024,
  }).catch(() => {
    throw new Error('Codex could not inspect its configured tools. Check the CLI installation.');
  });
  const args = [
    'app-server',
    '--listen',
    'stdio://',
    '-c',
    'model_provider="openai"',
    '-c',
    'web_search="disabled"',
    '-c',
    'project_doc_max_bytes=0',
    '-c',
    'service_tier="default"',
    '-c',
    'shell_environment_policy.inherit="none"',
    '-c',
    'include_environment_context=false',
    '-c',
    `permissions.${profile}.filesystem={":root"="deny",":minimal"="read"}`,
    '-c',
    `permissions.${profile}.network.enabled=false`,
    '-c',
    `default_permissions="${profile}"`,
    '--enable',
    'skip_host_skill_discovery',
    '--enable',
    'code_mode_host',
  ];
  for (const feature of [
    'shell_tool',
    'browser_use',
    'in_app_browser',
    'computer_use',
    'apps',
    'plugins',
    'hooks',
    'code_mode',
    'memories',
    'skill_search',
    'skill_mcp_dependency_install',
  ]) {
    args.push('--disable', feature);
  }
  for (const { name, transport } of JSON.parse(stdout)) {
    if (!/^[\w-]+$/.test(name))
      throw new Error('Unsupported Codex server identifier in local configuration.');
    const stub = transport?.type === 'stdio' ? 'command="false"' : 'url="http://127.0.0.1:9"';
    args.push('-c', `mcp_servers.${name}={${stub},enabled=false}`);
  }
  return args;
}

export async function withClient(cwd, operation) {
  const env = safeEnv();
  const args = await isolatedArgs(cwd, env);
  const proc = spawn(executable(), args, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'ignore'],
    detached: process.platform !== 'win32',
  });
  let seq = 0;
  const pending = new Map();
  let fail;
  const stopped = new Promise((_, reject) => {
    fail = reject;
  });
  function abort(err) {
    for (const { reject } of pending.values()) reject(err);
    pending.clear();
    fail(err);
  }
  const send = (message) => proc.stdin.write(JSON.stringify(message) + '\n');
  const client = {
    cwd,
    request(method, params) {
      return new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        send({ id, method, params });
      });
    },
    onRequest: async () => {
      throw new Error('Unsupported Codex request');
    },
    onNotification: () => {},
  };
  const lines = createInterface({ input: proc.stdout });
  lines.on('line', async (line) => {
    try {
      const data = JSON.parse(line);
      if (data.method && data.id != null) {
        try {
          send({ id: data.id, result: await client.onRequest(data.method, data.params) });
        } catch {
          send({
            id: data.id,
            error: { code: -32601, message: 'This request is unavailable in the editor.' },
          });
        }
      } else if (data.method) client.onNotification(data.method, data.params);
      else if (pending.has(data.id)) {
        const { resolve, reject } = pending.get(data.id);
        pending.delete(data.id);
        if (data.error) reject(new Error(data.error.message || 'Codex request failed.'));
        else resolve(data.result);
      }
    } catch (err) {
      abort(err);
    }
  });
  proc.once('error', () =>
    abort(new Error('Unable to launch Codex. Install the Codex CLI and sign in with ChatGPT.')),
  );
  proc.once('close', () => abort(new Error('Codex disconnected before the request finished.')));
  proc.stdin.on('error', () => abort(new Error('Codex connection closed.')));
  const deadline = setTimeout(
    () => abort(new Error('The Codex request timed out.')),
    6 * 60 * 1000,
  );
  try {
    return await Promise.race([
      stopped,
      (async () => {
        await client.request('initialize', {
          clientInfo: { name: 'margin_studio', version: '1.0.0' },
          capabilities: { experimentalApi: true },
        });
        send({ method: 'initialized', params: {} });
        return operation(client);
      })(),
    ]);
  } finally {
    clearTimeout(deadline);
    lines.close();
    proc.stdin.end();
    // This process group belongs to this one request, including any CLI helpers.
    if (proc.pid) {
      try {
        process.kill(process.platform === 'win32' ? proc.pid : -proc.pid, 'SIGKILL');
      } catch {}
    }
  }
}
