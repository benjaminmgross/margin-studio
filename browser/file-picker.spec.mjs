import { test, expect } from '@playwright/test';
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startStudioServer } from '../server/http.mjs';

let dir, server, url, note, parent, nested;
test.beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'margin-picker-')));
  parent = path.join(dir, 'Research');
  nested = path.join(parent, 'Project', 'wiki');
  await mkdir(nested, { recursive: true });
  note = path.join(parent, 'Field study.markdown');
  await writeFile(note, '# Independent note\n\nMeasurements came in.');
  await writeFile(path.join(parent, 'Sibling.md'), '# Sibling');
  server = await startStudioServer({
    dataDir: path.join(dir, 'store'),
    port: 0,
    accountStatus: async () => ({ connected: false, label: 'Test' }),
  });
  url = 'http://127.0.0.1:' + server.address().port;
});
test.afterEach(async ({ page }) => {
  await page.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

test('Notebook opens a standalone Markdown file, saves pending edits and remembers the file', async ({
  page,
}) => {
  await page.goto(url);
  const nav = page.getByRole('complementary', { name: 'Document navigation' });
  await expect(nav.getByRole('button', { name: 'Open file', exact: true })).toBeVisible();
  await expect(nav.getByRole('button', { name: 'Open folder', exact: true })).toBeVisible();
  await page.getByText('A notebook for ideas', { exact: false }).first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' More study notes.');
  await page.getByRole('button', { name: 'Open file', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Open a file' });
  await picker.getByLabel('File path').fill(parent);
  await picker.getByLabel('File path').press('Meta+o');
  await picker.getByRole('button', { name: 'Field study.markdown', exact: true }).dblclick();
  await expect(page.getByRole('heading', { name: 'Independent note', exact: true })).toBeVisible();
  await expect(nav.getByRole('button', { name: 'Field study.markdown' })).toBeVisible();
  await expect(nav.getByRole('button', { name: 'Sibling.md' })).toHaveCount(0);
  expect(
    await readFile(path.join(dir, 'store', 'Fieldnotes', 'Writing with Margin.md'), 'utf8'),
  ).toContain(' More study notes.');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Independent note' })).toBeVisible();
});

test('Cmd+O descends into a selected context folder and only Attach changes the note', async ({
  page,
}) => {
  await page.goto(url);
  const context = page.getByRole('button', { name: 'Context', exact: true });
  await context.click();
  const picker = page.getByRole('dialog', { name: 'Note context' });
  await picker.getByLabel('Folder path').fill(parent);
  await picker.getByLabel('Folder path').press('Meta+o');
  const project = picker.getByRole('button', { name: 'Project', exact: true });
  await project.click();
  await project.press('Meta+o');
  await expect(picker.getByText('No folders attached.')).toBeVisible();
  const wiki = picker.getByRole('button', { name: 'wiki', exact: true });
  await wiki.click();
  await wiki.press('Meta+o');
  await expect(picker.getByLabel('Folder path')).toHaveValue(nested);
  await expect(picker.getByText('No folders attached.')).toBeVisible();
  await picker.getByRole('button', { name: 'Attach folder' }).click();
  await expect(picker.locator('.context-item small')).toHaveText([nested]);
  await picker.getByRole('button', { name: 'Close dialog' }).click();
  await page.reload();
  await page.getByRole('button', { name: /Context/ }).click();
  await expect(page.locator('.context-item small')).toHaveText([nested]);
});
