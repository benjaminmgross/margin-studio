#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v npm >/dev/null || ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 13) ? 0 : 1)' 2>/dev/null; then
  echo 'Install Node.js 22.13 or newer with npm, then run this installer again. See TEAM-INSTALL.md.'
  exit 1
fi
npm ci
npm run install:mac
echo 'Open Margin Studio from your Applications folder.'
