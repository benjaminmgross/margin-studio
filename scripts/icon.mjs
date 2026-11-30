import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'margin-icon-'));
try {
  const iconset = path.join(tmp, 'Margin.iconset');
  fs.mkdirSync(iconset);
  fs.mkdirSync('build', { recursive: true });
  const svg = fs
    .readFileSync('public/margin.svg', 'utf8')
    .replace('viewBox="0 0 36 36"', 'width="1024" height="1024" viewBox="-2 -2 40 40"');
  const vector = path.join(tmp, 'icon.svg'),
    raster = path.join(tmp, 'icon.png');
  fs.writeFileSync(vector, svg);
  execFileSync('/usr/bin/sips', ['-s', 'format', 'png', vector, '--out', raster]);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const pixel = String(size * scale);
      const name = 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png';
      execFileSync('/usr/bin/sips', [
        '-z',
        pixel,
        pixel,
        raster,
        '--out',
        path.join(iconset, name),
      ]);
    }
  }
  execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', 'build/Margin.icns']);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
