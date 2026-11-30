import { createHash, createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
const keyFile = (dir) => path.join(dir, '.service-identity');
export function serviceBuild() {
  const hash = createHash('sha256');
  function include(relative) {
    const file = path.join(project, relative);
    if (fs.statSync(file).isDirectory()) {
      for (const child of fs.readdirSync(file).sort()) include(path.join(relative, child));
    } else {
      hash.update(relative).update('\0').update(fs.readFileSync(file)).update('\0');
    }
  }
  for (const file of ['server', 'src/anchor.mjs', 'src/markdown-blocks.mjs']) include(file);
  // Vite names assets by digest. Unit tests may start the service before a frontend build.
  if (fs.existsSync(path.join(project, 'dist/index.html'))) include('dist/index.html');
  return hash.digest('hex');
}
export function serviceKey(dir) {
  return fs.readFileSync(keyFile(dir));
}
export function createProof(dir) {
  const key = randomBytes(32);
  fs.writeFileSync(keyFile(dir), key, { mode: 0o600 });
  const build = serviceBuild();
  return (challenge) => proof(key, build, challenge);
}
export function proof(key, build, challenge) {
  return createHmac('sha256', key)
    .update(build + ':' + challenge)
    .digest('hex');
}
