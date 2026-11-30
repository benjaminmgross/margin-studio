import fs from 'node:fs';
import path from 'node:path';

const dir = 'build/notices';
fs.mkdirSync(dir, { recursive: true });
for (const [source, dest] of [
  ['LICENSE', 'Margin-Studio-MIT.txt'],
  ['node_modules/electron/dist/LICENSE', 'Electron-LICENSE.txt'],
  ['node_modules/electron/dist/LICENSES.chromium.html', 'Chromium-LICENSES.html'],
  ['node_modules/@fontsource/dm-sans/LICENSE', 'DM-Sans-OFL.txt'],
  ['node_modules/@fontsource/ibm-plex-mono/LICENSE', 'IBM-Plex-Mono-OFL.txt'],
  ['dist/third-party-notices.md', 'Frontend-dependencies.md'],
])
  fs.copyFileSync(source, path.join(dir, dest));
