import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const team = process.argv.includes('--team');
const out = path.resolve('out/releases');
const base = 'Margin-Studio-' + pkg.version;
const arch = process.arch;
const app = path.resolve('out', 'Margin Studio-darwin-' + arch, 'Margin Studio.app');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'margin-release-'));
const run = (cmd, args, options = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...options });
function checksum(file) {
  const hash = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  fs.writeFileSync(file + '.sha256', hash + '  ' + path.basename(file) + '\n');
}
try {
  fs.mkdirSync(out, { recursive: true });
  if (team) {
    if (
      !process.env.MARGIN_SIGN_IDENTITY?.startsWith('Developer ID Application: ') ||
      !process.env.MARGIN_NOTARY_PROFILE
    )
      throw Error('Set MARGIN_SIGN_IDENTITY and MARGIN_NOTARY_PROFILE on the signing Mac.');
    run('npm', ['run', 'package:mac'], { env: { ...process.env, MARGIN_RELEASE_TEAM: '1' } });
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    run('/usr/bin/xcrun', ['stapler', 'validate', app]);
    run('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=2', app]);
    const stage = path.join(tmp, 'installer');
    fs.mkdirSync(stage);
    run('/usr/bin/ditto', [app, path.join(stage, 'Margin Studio.app')]);
    fs.symlinkSync('/Applications', path.join(stage, 'Applications'));
    const dmg = path.join(tmp, base + '-mac-' + arch + '.dmg');
    run('/usr/bin/hdiutil', [
      'create',
      '-volname',
      'Margin Studio',
      '-fs',
      'HFS+',
      '-srcfolder',
      stage,
      '-format',
      'UDZO',
      dmg,
    ]);
    run('/usr/bin/codesign', ['--timestamp', '--sign', process.env.MARGIN_SIGN_IDENTITY, dmg]);
    run('/usr/bin/xcrun', [
      'notarytool',
      'submit',
      dmg,
      '--keychain-profile',
      process.env.MARGIN_NOTARY_PROFILE,
      '--wait',
    ]);
    run('/usr/bin/xcrun', ['stapler', 'staple', dmg]);
    run('/usr/bin/xcrun', ['stapler', 'validate', dmg]);
    const dest = path.join(out, path.basename(dmg));
    fs.copyFileSync(dmg, dest);
    checksum(dest);
    console.log(dest);
  }
  const source = path.join(tmp, base + '-source');
  fs.mkdirSync(source);
  const files = JSON.parse(fs.readFileSync('scripts/source-files.json', 'utf8'));
  // Explicit public inputs and fixed metadata make releases repeatable across clean checkouts.
  const timestamp = new Date('2000-01-01T00:00:00Z');
  for (const file of files) {
    if (path.isAbsolute(file) || file.split('/').includes('..') || !fs.lstatSync(file).isFile())
      throw Error('Invalid source release entry: ' + file);
    const dest = path.join(source, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(file, dest);
    fs.chmodSync(dest, file.endsWith('.command') ? 0o755 : 0o644);
    fs.utimesSync(dest, timestamp, timestamp);
  }
  const zip = base + '-source.zip';
  const entries = files.map((file) => path.join(path.basename(source), file));
  run('/usr/bin/zip', ['-qX', zip, ...entries], { cwd: tmp, env: { ...process.env, TZ: 'UTC' } });
  fs.copyFileSync(path.join(tmp, zip), path.join(out, zip));
  checksum(path.join(out, zip));
  console.log(path.join(out, zip));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
