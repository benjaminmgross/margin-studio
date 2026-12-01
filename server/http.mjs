import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Workspace, problem, acquireDataDirectory, browseDirectory } from './workspace.mjs';
import { Studio } from './studio.mjs';
import { createProof } from './service-identity.mjs';
import { accountStatus as readAccount, runSession as runCodex } from './session.mjs';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const defaultDataDir = path.join(
  os.homedir(),
  process.platform === 'darwin' ? 'Library/Application Support' : '.local/share',
  'Margin Studio',
);
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.svg': 'image/svg+xml',
};
async function pickFolder() {
  if (process.platform !== 'darwin') throw problem('Enter the full folder path below.');
  try {
    const { stdout } = await promisify(execFile)(
      '/usr/bin/osascript',
      ['-e', 'POSIX path of (choose folder with prompt "Choose a folder for Margin Studio")'],
      { timeout: 120000 },
    );
    return { path: stdout.trim() };
  } catch (err) {
    if (err.stderr?.includes('-128')) return { path: null };
    throw problem('Folder picker unavailable. Enter a path instead.');
  }
}
export async function startStudioServer({
  dataDir = defaultDataDir,
  port = 4317,
  runSession = runCodex,
  accountStatus = readAccount,
} = {}) {
  let ws, studio, origin, authority, serviceProof;
  const posts = {
    '/api/pick': pickFolder,
    '/api/browse': (b) => browseDirectory(b.path, b.includeFiles === true),
    '/api/account': () => studio.checkAccount(),
    '/api/root': (b) => ({ path: ws.addRoot(b.path) }),
    '/api/open': (b) => studio.open(b.file),
    '/api/open-file': (b) => studio.open(b.file, { selected: true }),
    '/api/close-file': (b) => studio.closeFile(b.file),
    '/api/reopen-recent': (b) => studio.reopenRecent(b.file),
    '/api/reopen-run': (b) => studio.reopenRun(b.id),
    '/api/save': (b) => ws.save(b.file, b.version, b.text),
    '/api/reference': (b) => ws.reference(b.file, b.href),
    '/api/contexts': (b) => ({ contexts: ws.setContexts(b.file, b.paths) }),
    '/api/context-workspaces/save': (b) => ws.saveContextWorkspace(b.file, b.name),
    '/api/context-workspaces/apply': (b) => ({ contexts: ws.applyContextWorkspace(b.file, b.id) }),
    '/api/context-workspaces/delete': (b) => ws.deleteContextWorkspace(b.id),
    '/api/ask': (b) => studio.ask(b),
    '/api/trace': (b) => studio.trace(b.id),
    '/api/resolve': (b) => studio.resolve(b),
  };
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    const json = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    try {
      if (req.headers.host !== authority)
        throw problem('Use the local Margin Studio address.', 403);
      if (
        req.headers['sec-fetch-site'] === 'cross-site' ||
        (req.headers.origin && req.headers.origin !== origin)
      )
        throw problem('This request must come from Margin Studio.', 403);
      const url = new URL(req.url, origin);
      if (req.method === 'POST') {
        if (
          req.headers.origin !== origin ||
          req.headers['content-type']?.split(';')[0] !== 'application/json'
        )
          throw problem('Use the local application.', 403);
        if (!Object.hasOwn(posts, url.pathname)) throw problem('Unknown operation.', 404);
        let length = 0;
        const chunks = [];
        for await (const chunk of req) {
          length += chunk.length;
          if (length > 10 * 1024 * 1024) throw problem('Request too large.', 413);
          chunks.push(chunk);
        }
        let body;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
        } catch {
          throw problem('Invalid JSON.');
        }
        return json(200, await posts[url.pathname](body));
      }
      if (req.method !== 'GET') throw problem('Unsupported request.', 405);
      if (/^\/api\/service\/[a-f0-9-]{36}$/.test(url.pathname))
        return json(200, { proof: serviceProof(url.pathname.split('/').at(-1)) });
      if (url.pathname === '/api/image') {
        const asset = ws.reference(
          url.searchParams.get('file'),
          url.searchParams.get('href'),
          true,
        );
        res.writeHead(200, { 'Content-Type': asset.mime, 'Cache-Control': 'no-store' });
        fs.createReadStream(asset.file).pipe(res);
        return;
      }
      if (url.pathname === '/api/state') return json(200, studio.state());
      if (url.pathname === '/api/context-workspaces') return json(200, ws.data.contextWorkspaces);
      if (url.pathname === '/api/tree') return json(200, ws.tree(url.searchParams.get('path')));
      const asset = path.resolve(
        dist,
        '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname),
      );
      if (
        !asset.startsWith(path.resolve(dist) + path.sep) ||
        !fs.existsSync(asset) ||
        !fs.statSync(asset).isFile()
      )
        throw problem('Page unavailable.', 404);
      res.writeHead(200, {
        'Content-Type': types[path.extname(asset)] || 'application/octet-stream',
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      });
      fs.createReadStream(asset).pipe(res);
    } catch (err) {
      json(err.status || 400, {
        error: err.code === 'ENOENT' ? 'File or folder could not be found.' : err.message,
      });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  try {
    server.once('close', acquireDataDirectory(dataDir));
    serviceProof = createProof(dataDir);
    ws = new Workspace(dataDir);
    studio = new Studio(ws, runSession, accountStatus);
    server.hasPendingRuns = () =>
      studio.state().runs.some((run) => ['queued', 'running'].includes(run.state));
    authority = '127.0.0.1:' + server.address().port;
    origin = 'http://' + authority;
    void studio.checkAccount();
    return server;
  } catch (error) {
    await new Promise((resolve) => server.close(resolve));
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const server = await startStudioServer({
      dataDir: process.env.MARGIN_DATA_DIR || defaultDataDir,
      port: Number(process.env.MARGIN_PORT || 4317),
    });
    console.log('Margin Studio is open at http://127.0.0.1:' + server.address().port);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
