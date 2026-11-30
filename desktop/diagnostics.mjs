import fs from 'node:fs';
import path from 'node:path';

const events = new Set([
  'launch',
  'connected',
  'serving',
  'launch-failed',
  'quit',
  'renderer-exited',
  'service-error',
]);
export function writeDiagnostic(directory, event, version, now = new Date()) {
  if (!events.has(event)) return;
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const cutoff = new Date(now.valueOf() - 29 * 86400000).toISOString().slice(0, 10);
  for (const file of fs.readdirSync(directory)) {
    if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(file) && file.slice(0, 10) < cutoff)
      fs.unlinkSync(path.join(directory, file));
  }
  const at = now.toISOString();
  fs.appendFileSync(
    path.join(directory, at.slice(0, 10) + '.jsonl'),
    JSON.stringify({ at, event, version }) + '\n',
    { mode: 0o600 },
  );
}
