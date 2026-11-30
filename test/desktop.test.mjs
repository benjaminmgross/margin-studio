import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { startStudioServer } from '../server/http.mjs';
import { connectStudio } from '../desktop/service.mjs';
import { writeDiagnostic } from '../desktop/diagnostics.mjs';

const offline = async () => ({ connected: false, label: 'Offline' });
function scratch(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'margin-desktop-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function close(server) {
  return new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
}
test('desktop reuses only a compatible service that owns the same data directory', async (t) => {
  const dataDir = scratch(t);
  const server = await startStudioServer({ dataDir, port: 0, accountStatus: offline });
  try {
    const port = server.address().port;
    const connected = await connectStudio({ dataDir, port });
    assert.equal(connected.origin, 'http://127.0.0.1:' + port);
    assert.equal(connected.owned, false);
    await assert.rejects(connectStudio({ dataDir: scratch(t), port }), /port|service/i);
  } finally {
    await close(server);
  }
});
test('desktop refuses an unrelated listener without loading its page', async (t) => {
  const fake = http.createServer((req, res) => res.end('{"app":"Margin Studio"}'));
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
  try {
    await assert.rejects(
      connectStudio({ dataDir: scratch(t), port: fake.address().port }),
      /port|service/i,
    );
  } finally {
    await close(fake);
  }
});
test('operational diagnostics have limited fields, private permissions and bounded retention', (t) => {
  const dir = scratch(t);
  writeFileSync(path.join(dir, '2001-01-01.jsonl'), 'old');
  writeFileSync(path.join(dir, 'other.log'), 'keep');
  writeDiagnostic(dir, 'launch', '0.2.0', new Date('2026-11-29T12:00:00Z'));
  const log = path.join(dir, '2026-11-29.jsonl');
  assert.equal(existsSync(path.join(dir, '2001-01-01.jsonl')), false);
  assert.equal(existsSync(path.join(dir, 'other.log')), true);
  assert.equal(statSync(log).mode & 0o777, 0o600);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(log, 'utf8'))).sort(), [
    'at',
    'event',
    'version',
  ]);
});
