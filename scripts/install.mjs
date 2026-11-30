import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const name = 'Margin Studio.app';
const source = path.resolve('out', 'Margin Studio-darwin-' + process.arch, name);
const apps = process.env.MARGIN_INSTALL_DIR || path.join(os.homedir(), 'Applications');
const target = path.join(apps, name);
function verify(bundle) {
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], {
    stdio: 'inherit',
  });
  const id = execFileSync(
    '/usr/bin/plutil',
    ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.join(bundle, 'Contents/Info.plist')],
    { encoding: 'utf8' },
  ).trim();
  if (id !== 'io.github.benjaminmgross.marginstudio')
    throw new Error('Unexpected app identifier in ' + bundle);
}
verify(source);
fs.mkdirSync(apps, { recursive: true });
if (fs.existsSync(target)) {
  verify(target);
  const processes = execFileSync('/bin/ps', ['-axo', 'comm='], { encoding: 'utf8' });
  if (processes.split('\n').some((command) => command.trim().startsWith(target + '/')))
    throw new Error(
      'Quit the installed Margin Studio from its app menu, then run npm run install:built.',
    );
}
const staging = fs.mkdtempSync(path.join(apps, '.margin-update-'));
const incoming = path.join(staging, 'incoming.app'),
  previous = path.join(staging, 'previous.app');
try {
  execFileSync('/usr/bin/ditto', [source, incoming]);
  verify(incoming);
  if (fs.existsSync(target)) fs.renameSync(target, previous);
  try {
    fs.renameSync(incoming, target);
  } catch (error) {
    if (fs.existsSync(previous)) fs.renameSync(previous, target);
    throw error;
  }
} finally {
  if (fs.existsSync(target) || !fs.existsSync(previous))
    fs.rmSync(staging, { recursive: true, force: true });
}
console.log('Installed ' + target);
