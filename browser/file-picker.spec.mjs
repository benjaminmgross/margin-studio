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
  await expect(
    nav.getByRole('button', { name: 'Field study.markdown', exact: true }),
  ).toBeVisible();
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

for (const width of [1440, 390]) {
  test(
    'close a note and reopen it with its saved context at ' + width + 'px',
    async ({ page }, info) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('response', (response) => {
        if (response.status() >= 400)
          errors.push(response.status() + ' ' + new URL(response.url()).pathname);
      });
      await page.goto(url);
      const nav = page.getByRole('complementary', { name: 'Document navigation' });
      const showFiles = async () => {
        if (width === 390)
          await page.getByRole('button', { name: 'Show files and outline' }).click();
      };
      await showFiles();
      await nav.getByRole('button', { name: 'Open file', exact: true }).click();
      const picker = page.getByRole('dialog', { name: 'Open a file' });
      await picker.getByLabel('File path').fill(note);
      await picker.getByRole('button', { name: 'Open file', exact: true }).click();
      await page.getByRole('button', { name: 'Context', exact: true }).click();
      const context = page.getByRole('dialog', { name: 'Note context' });
      await context.getByLabel('Folder path').fill(nested);
      await context.getByRole('button', { name: 'Attach folder' }).click();
      await expect(context.locator('.context-item small')).toHaveText([nested]);
      await context.getByRole('button', { name: 'Close dialog' }).click();
      await page.locator('.prose-block p').filter({ hasText: 'Measurements came in.' }).click();
      await page.keyboard.press('End');
      await page.keyboard.type(' Saved on close.');
      await showFiles();
      await nav.getByRole('button', { name: 'Close Field study.markdown', exact: true }).click();
      await expect(
        nav.getByRole('button', { name: 'Field study.markdown', exact: true }),
      ).toHaveCount(0);
      expect(await readFile(note, 'utf8')).toContain('Saved on close.');
      await page.reload();
      await expect(page.getByRole('heading', { name: 'Open a Markdown note' })).toBeVisible();
      await showFiles();
      const recent = nav.getByRole('button', { name: 'Recent files', exact: true });
      await recent.focus();
      await page.keyboard.press('Enter');
      await expect(recent).toHaveAttribute('aria-expanded', 'true');
      const reopen = nav.getByRole('button', { name: 'Reopen Field study.markdown', exact: true });
      await expect(reopen).toBeVisible();
      if (process.env.MARGIN_QA_SCREENSHOTS) {
        await page.screenshot({ path: info.outputPath('recent-files-' + width + '.png') });
      }
      await reopen.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('heading', { name: 'Independent note' })).toBeVisible();
      await expect(page.getByLabel('Markdown editor', { exact: true })).toContainText(
        'Saved on close.',
      );
      await page.getByRole('button', { name: /^Context/ }).click();
      await expect(context.locator('.context-item small')).toHaveText([nested]);
      expect(errors).toEqual([]);
    },
  );
}

test('closing a tree note releases the editor and keeps the note in its folder', async ({
  page,
}) => {
  await page.goto(url);
  const nav = page.getByRole('complementary', { name: 'Document navigation' });
  const starter = nav.getByRole('button', { name: 'Writing with Margin.md', exact: true });
  await nav.getByRole('button', { name: 'Close Writing with Margin.md', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Open a Markdown note' })).toBeVisible();
  await expect(starter).toBeVisible();
  await starter.click();
  await expect(
    page.getByRole('heading', { name: 'Writing with Margin', exact: true }),
  ).toBeVisible();
});

test('a disk conflict keeps the note open when the writer tries to close it', async ({ page }) => {
  await page.goto(url);
  const starter = path.join(dir, 'store', 'Fieldnotes', 'Writing with Margin.md');
  const paragraph = page.locator('.prose-block p').filter({ hasText: 'A notebook for ideas' });
  await paragraph.click();
  await writeFile(starter, '# A newer copy on disk\n');
  await page.keyboard.press('End');
  await page.keyboard.type(' Keep my notes.');
  await page.getByRole('button', { name: 'Close Writing with Margin.md', exact: true }).click();
  await expect(page.getByLabel('Markdown editor', { exact: true })).toContainText('Keep my notes.');
  await expect(page.getByRole('button', { name: 'Download draft & reload' })).toBeVisible();
  expect(await readFile(starter, 'utf8')).toBe('# A newer copy on disk\n');
});

test('reopening a note closed in another window saves the pending draft', async ({
  page,
  context,
}) => {
  const first = page;
  await first.goto(url);
  const nav = first.getByRole('complementary', { name: 'Document navigation' });
  await nav.getByRole('button', { name: 'Open file', exact: true }).click();
  const picker = first.getByRole('dialog', { name: 'Open a file' });
  await picker.getByLabel('File path').fill(note);
  await picker.getByRole('button', { name: 'Open file', exact: true }).click();
  await expect(first.getByRole('heading', { name: 'Independent note' })).toBeVisible();
  const second = await context.newPage();
  await second.goto(url);
  await expect(second.getByRole('heading', { name: 'Independent note' })).toBeVisible();
  await nav.getByRole('button', { name: 'Close Field study.markdown', exact: true }).click();
  await expect(first.getByRole('heading', { name: 'Open a Markdown note' })).toBeVisible();
  await second.locator('.prose-block p').filter({ hasText: 'Measurements came in.' }).click();
  await second.keyboard.press('End');
  await second.keyboard.type(' More data.');
  await second.getByRole('button', { name: 'Recent files', exact: true }).click();
  await second.getByRole('button', { name: 'Reopen Field study.markdown', exact: true }).click();
  await expect.poll(() => readFile(note, 'utf8')).toContain('More data.');
  await expect(
    second.getByRole('button', { name: 'Close Field study.markdown', exact: true }),
  ).toBeVisible();
  await second.close();
});

test('explicitly reopening the current note refreshes clean text and its context', async ({
  page,
  context,
}) => {
  await page.goto(url);
  const title = 'Writing with Margin.md';
  const file = path.join(dir, 'store', 'Fieldnotes', title);
  const second = await context.newPage();
  await second.goto(url);
  await second.getByRole('button', { name: 'Context', exact: true }).click();
  const drawer = second.getByRole('dialog', { name: 'Note context' });
  await drawer.getByLabel('Folder path').fill(nested);
  await drawer.getByRole('button', { name: 'Attach folder' }).click();
  await expect(drawer.locator('.context-item small')).toHaveText([nested]);
  await writeFile(file, '# Updated field guide\n\nNew observations.\n');
  await page.getByRole('button', { name: 'Recent files', exact: true }).click();
  await page.getByRole('button', { name: 'Reopen ' + title, exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Updated field guide' })).toBeVisible();
  await page.getByRole('button', { name: /^Context/ }).click();
  await expect(page.getByRole('dialog').locator('.context-item small')).toHaveText([nested]);
  await second.close();
});
