import { app, BrowserWindow, dialog, Menu, session, shell } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connectStudio } from './service.mjs';
import { writeDiagnostic } from './diagnostics.mjs';

app.setName('Margin Studio');
const dataDir = process.env.MARGIN_DATA_DIR || path.join(app.getPath('appData'), 'Margin Studio');
const profile = process.env.MARGIN_DESKTOP_PROFILE || path.join(dataDir, 'Desktop');
app.setPath('userData', profile);
const port = Number(process.env.MARGIN_PORT || 4317);
const logDir = process.env.MARGIN_DATA_DIR
  ? path.join(dataDir, 'logs')
  : path.join(os.homedir(), 'Library/Logs/Margin Studio');
function record(event) {
  try {
    writeDiagnostic(logDir, event, app.getVersion());
  } catch {
    /* Diagnostics must never block a note save. */
  }
}
// Finder starts GUI apps with a minimal PATH. Keep explicit CLI overrides and shell installs usable.
process.env.PATH = [
  ...new Set(
    [
      ...(process.env.PATH || '').split(':'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      path.join(os.homedir(), '.local/bin'),
    ].filter(Boolean),
  ),
].join(':');

let win,
  service,
  quitting = false,
  preparingQuit = false,
  closing = false;
const pendingFiles = [];
function report(error) {
  dialog.showErrorBox('Margin Studio', error.message || String(error));
}
function editorCall(method, ...args) {
  if (!win || win.isDestroyed()) return Promise.resolve();
  // The isolated window loads only the authenticated local origin. Arguments are encoded as JS literals.
  const call = win.webContents.executeJavaScript(
    '(async () => { if (!window.marginEditor) await new Promise(resolve => window.addEventListener("margin-editor-ready", resolve, {once:true})); return window.marginEditor[' +
      JSON.stringify(method) +
      '](...' +
      JSON.stringify(args) +
      '); })()',
  );
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('The editor did not respond.')), 15000);
  });
  return Promise.race([call, deadline]).finally(() => clearTimeout(timer));
}
async function openPending() {
  if (!win || win.isDestroyed() || win.webContents.isLoadingMainFrame()) return;
  while (pendingFiles.length) {
    try {
      await editorCall('openFile', pendingFiles.shift());
    } catch (error) {
      report(error);
    }
  }
}
function focusWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
app.on('open-file', (event, file) => {
  event.preventDefault();
  pendingFiles.push(file);
  focusWindow();
  void openPending();
});
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', focusWindow);
  app.on('activate', focusWindow);
  app
    .whenReady()
    .then(start)
    .catch((error) => {
      record('launch-failed');
      report(error);
      quitting = true;
      app.quit();
    });
}

async function start() {
  record('launch');
  const existingWorkspace = fs.existsSync(path.join(dataDir, 'studio.json'));
  service = await connectStudio({ dataDir, port });
  record(service.owned ? 'serving' : 'connected');
  const browserDrafts = () =>
    shell.openExternal(service.origin + '/?recover-browser-drafts=1').catch(report);
  const menu = Menu.buildFromTemplate([
    { role: 'appMenu' },
    {
      label: 'File',
      submenu: [
        { label: 'Open Markdown File…', click: () => editorCall('choose', 'file').catch(report) },
        { label: 'Open Folder…', click: () => editorCall('choose', 'root').catch(report) },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'Recover Browser Drafts…', click: browserDrafts },
        { label: 'Open Diagnostic Logs', click: () => shell.openPath(logDir) },
      ],
    },
  ]);
  Menu.setApplicationMenu(menu);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  session.defaultSession.setPermissionCheckHandler(() => false);
  win = new BrowserWindow({
    title: 'Margin Studio',
    width: 1400,
    height: 900,
    minWidth: 560,
    minHeight: 420,
    show: false,
    backgroundColor: '#ffffff',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== service.origin + '/') event.preventDefault();
  });
  win.webContents.on('will-redirect', (event) => event.preventDefault());
  win.webContents.on('render-process-gone', () => record('renderer-exited'));
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    if (closing || preparingQuit) return;
    closing = true;
    keepChanges('Close')
      .then((ok) => {
        if (ok) win.hide();
      })
      .catch(report)
      .finally(() => {
        closing = false;
      });
  });
  await win.loadURL(service.origin + '/');
  win.show();
  await openPending();
  const marker = path.join(profile, '.browser-handoff-shown');
  if (existingWorkspace && !fs.existsSync(marker)) {
    await editorCall('offerDraftRecovery');
    fs.writeFileSync(marker, '', { mode: 0o600 });
  }
}
app.on('before-quit', (event) => {
  if (quitting || !win) return;
  event.preventDefault();
  if (preparingQuit) return;
  preparingQuit = true;
  quitSafely()
    .catch(report)
    .finally(() => {
      preparingQuit = false;
    });
});
async function quitSafely() {
  if (!win.webContents.isCrashed() && !(await keepChanges('Quit'))) return;
  if (service?.owned && service.server.hasPendingRuns()) {
    const answer = await dialog.showMessageBox(win, {
      type: 'question',
      message: 'Agents are still working.',
      detail:
        'Keep Margin Studio open to finish these tasks. If you quit, their progress will be checked when you reopen the app.',
      buttons: ['Keep open', 'Quit now'],
      defaultId: 0,
      cancelId: 0,
    });
    if (answer.response !== 1) return;
  }
  if (service?.owned) {
    await new Promise((resolve) => {
      service.server.close(resolve);
      service.server.closeAllConnections();
    });
  }
  quitting = true;
  record('quit');
  win.destroy();
  app.quit();
}
async function keepChanges(action) {
  try {
    await editorCall('flush');
    return true;
  } catch (error) {
    if (!(await editorCall('keepDraft'))) throw error;
    const answer = await dialog.showMessageBox(win, {
      message: 'Your changes are saved as a recovery draft.',
      detail:
        'The Markdown file could not be updated. You can recover this draft the next time you open the note.',
      buttons: ['Return to note', action + ' and keep draft'],
      defaultId: 0,
      cancelId: 0,
    });
    return answer.response === 1;
  }
}
