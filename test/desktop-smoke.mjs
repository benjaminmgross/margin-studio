#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';

const bundle =
  process.argv[2] || path.join('out', 'Margin Studio-darwin-' + process.arch, 'Margin Studio.app');
if (process.platform !== 'darwin' || !bundle?.endsWith('.app')) {
  throw new Error('Usage on macOS: node test/desktop-smoke.mjs "/path/to/Margin Studio.app"');
}
const contents = path.resolve(bundle, 'Contents');
const binaryName = execFileSync(
  '/usr/bin/plutil',
  ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', path.join(contents, 'Info.plist')],
  { encoding: 'utf8' },
).trim();
const executablePath = path.join(contents, 'MacOS', binaryName);
await access(executablePath);

async function availablePort() {
  const socket = createServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  return String(port);
}

const live = process.env.MARGIN_LIVE_SESSION === '1';
const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'margin-desktop-smoke-')));
const store = path.join(scratch, 'store');
const profile = path.join(scratch, 'desktop-profile');
const wiki = path.join(scratch, 'Project', 'wiki');
const note = path.join(scratch, 'Desktop observations.md');
const env = {
  ...process.env,
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  MARGIN_DATA_DIR: store,
  MARGIN_DESKTOP_PROFILE: profile,
  MARGIN_LOG_DIR: path.join(scratch, 'logs'),
  MARGIN_PORT: await availablePort(),
};
delete env.ELECTRON_RUN_AS_NODE;
if (!live) env.MARGIN_CODEX_BIN = path.join(scratch, 'absent-codex');

let desktop;
const errors = [];
async function launch() {
  desktop = await _electron.launch({ executablePath, env, timeout: 45000 });
  const page = await desktop.firstWindow({ timeout: 30000 });
  page.on('pageerror', (err) => errors.push(err.message));
  page.setDefaultTimeout(12000);
  await expect(page.getByRole('complementary', { name: 'Document navigation' })).toBeVisible({
    timeout: 30000,
  });
  assert.equal(new URL(page.url()).port, env.MARGIN_PORT, 'app connected to the wrong service');
  return page;
}

async function quit() {
  await desktop.close();
  desktop = undefined;
}

async function contextDialog(page) {
  await page.getByRole('button', { name: /^Context/ }).click();
  return page.getByRole('dialog', { name: 'Note context' });
}

async function append(page, paragraph, text) {
  await page.locator('.prose-block p').filter({ hasText: paragraph }).click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(text);
}

try {
  await mkdir(wiki, { recursive: true });
  const code = 'NIGHT-' + randomUUID().slice(0, 8);
  await writeFile(
    path.join(wiki, 'instrument.md'),
    'The synthetic calibration ID is ' + code + '.\n',
  );
  await writeFile(
    note,
    '# Desktop observations\n\nA calibration record is needed.\n\nWriting continues here.\n',
  );
  let page = await launch();
  await expect(
    page.getByRole('heading', { name: 'Writing with Margin', exact: true }),
  ).toBeVisible();
  let dialog = await contextDialog(page);
  await dialog.getByLabel('Folder path').fill(wiki);
  await dialog.getByRole('button', { name: 'Attach folder' }).click();
  await dialog.getByRole('button', { name: 'Save attached folders as workspace' }).click();
  await dialog.getByLabel('Workspace name').fill('Instrument research');
  await dialog.getByRole('button', { name: 'Save workspace', exact: true }).click();
  await expect(
    dialog.getByRole('button', { name: 'Instrument research already attached' }),
  ).toBeDisabled();
  await dialog.getByRole('button', { name: 'Close dialog' }).click();
  // Target only this isolated app process. LaunchServices can otherwise route a
  // file to a personal instance of the same bundle ID that's already running.
  await desktop.evaluate(({ app }, file) => {
    app.emit('open-file', { preventDefault() {} }, file);
  }, note);
  const title = (p) => p.getByRole('heading', { name: 'Desktop observations', exact: true });
  await expect(title(page)).toBeVisible();
  dialog = await contextDialog(page);
  await dialog.getByRole('button', { name: 'Add Instrument research to this note' }).click();
  await expect(dialog.locator('.context-item small')).toHaveText([wiki]);
  await dialog.getByRole('button', { name: 'Close dialog' }).click();

  let expectedTurn;
  if (live) {
    await append(page, 'A calibration record is needed.', '@');
    const prompt = page.getByRole('textbox', { name: 'Inline instruction' });
    await prompt.fill(
      'Please suggest one sentence with the exact calibration ID found in the attached wiki. Leave the suggestion for me to accept.',
    );
    await prompt.press('Enter');
    await append(page, 'Writing continues here.', ' Edited while the agent was working.');
    const suggestion = page.getByLabel('Inline agent request');
    await expect(suggestion).toContainText(code, { timeout: 180000 });
    assert.ok(
      !(await readFile(note, 'utf8')).includes(code),
      'suggestion changed the file before acceptance',
    );
    await suggestion.getByRole('button', { name: /Accept (insertion|replacement)/ }).click();
    await expect.poll(() => readFile(note, 'utf8')).toContain(code);
    const { runs } = JSON.parse(await readFile(path.join(store, 'studio.json'), 'utf8'));
    assert.equal(runs.length, 1);
    assert.ok(runs[0].threadId && runs[0].turnId, 'accepted run has no durable Codex turn link');
    expectedTurn = { thread: runs[0].threadId, turn: runs[0].turnId };
  } else {
    await append(page, 'Writing continues here.', ' Edited offline.');
    await expect.poll(() => readFile(note, 'utf8')).toContain('Edited offline.');
  }

  // Quit immediately after input to exercise the pending-save handoff.
  await append(page, 'Writing continues here.', ' Final draft before quit.');
  await quit();
  page = await launch();
  await expect(title(page)).toBeVisible();
  const editor = page.getByLabel('Markdown editor', { exact: true });
  await expect(editor).toContainText('Final draft before quit.');
  await expect.poll(() => readFile(note, 'utf8')).toContain('Final draft before quit.');
  dialog = await contextDialog(page);
  await expect(dialog.locator('.context-item small')).toHaveText([wiki]);
  await dialog.getByRole('button', { name: 'Close dialog' }).click();

  if (expectedTurn) {
    await expect(editor).toContainText('Edited while the agent was working.');
    await expect(editor).toContainText(code);
    const tile = page.getByLabel('Agent activity').locator('.run-card');
    await tile.locator('.run-summary').click();
    await tile.getByRole('button', { name: 'View trace' }).click();
    const trace = page.getByRole('region', { name: 'Activity trace' });
    await expect(trace).toContainText(expectedTurn.thread);
    await expect(trace).toContainText(expectedTurn.turn);
    await expect(trace).toContainText('Suggestion accepted');
    await expect(trace).toContainText('Edit applied');
    await expect(trace).toContainText(/completed/i);
  }
  const navigator = () => page.getByRole('complementary', { name: 'Document navigation' });
  await navigator().getByRole('button', { name: 'Close Desktop observations.md' }).click();
  await expect(page.getByRole('heading', { name: 'Open a Markdown note' })).toBeVisible();
  await quit();
  page = await launch();
  await navigator().getByRole('button', { name: 'Recent files', exact: true }).click();
  await navigator().getByRole('button', { name: 'Reopen Desktop observations.md' }).click();
  await expect(title(page)).toBeVisible();
  await expect(page.getByLabel('Markdown editor', { exact: true })).toContainText(
    'Final draft before quit.',
  );
  dialog = await contextDialog(page);
  await expect(dialog.locator('.context-item small')).toHaveText([wiki]);
  await dialog.getByRole('button', { name: 'Close dialog' }).click();
  assert.deepEqual(errors, [], 'unexpected renderer errors');
  console.log(
    'Passed packaged launch, open-file, folder context, quit-time save, and recent-file context restoration after relaunch.' +
      (live
        ? ' Passed signed-in suggestion, acceptance, and recovered Codex turn trace.'
        : ' Tested offline editing.'),
  );
} finally {
  if (desktop) await quit();
  await rm(scratch, { recursive: true, force: true });
}
