import { test, expect } from '@playwright/test';
import { mkdtemp, realpath, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Workspace } from '../server/workspace.mjs';
import { startStudioServer } from '../server/http.mjs';

test('signed-in Codex reads a nested wiki and returns evidence to an editable passage', async ({
  page,
}) => {
  test.skip(process.env.MARGIN_LIVE_SESSION !== '1', 'Uses the signed-in account and its quota.');
  test.setTimeout(180000);
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'margin-live-ui-')));
  let server;
  try {
    const store = new Workspace(path.join(scratch, 'store')),
      root = path.join(scratch, 'Research notebook'),
      folder = path.join(root, 'Working papers'),
      file = path.join(folder, 'Observatory handoff.md');
    await mkdir(folder, { recursive: true });
    const wiki = path.join(scratch, 'Initiatives', 'Observatory', 'wiki');
    await mkdir(path.join(wiki, 'pages'), { recursive: true });
    await writeFile(
      file,
      '# Observatory handoff\n\nThe evening crew needs a reliable way to tell which calibration record belongs to the instrument. These notes bring the field observations and the project wiki together.\n\n## Calibration record\n\nThe instrument was recalibrated before the night shift.\n\n## Questions for the next shift\n\nCompare the new reading with the previous log.\n',
    );
    await writeFile(
      path.join(wiki, 'index.md'),
      '# Observatory wiki\n\nSee [Instrument records](pages/instrument.md) for the calibration record.',
    );
    await writeFile(
      path.join(wiki, 'pages', 'instrument.md'),
      '# Instrument records\n\nThe evening crew recorded calibration ID LANTERN-482 at the change of shift.',
    );
    store.addRoot(root);
    store.data.active = file;
    store.persist();
    server = await startStudioServer({ dataDir: store.dataDir, port: 0 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.getByRole('button', { name: 'Context', exact: true }).click();
    const modal = page.locator('dialog');
    await modal.getByLabel('Folder path').fill(wiki);
    await modal.getByRole('button', { name: 'Attach folder' }).click();
    await expect(modal.getByText(wiki)).toBeVisible();
    await modal.getByRole('button', { name: 'Close dialog' }).click();
    await page
      .locator('.prose-block p')
      .filter({ hasText: /^The instrument was recalibrated/ })
      .click();
    await page.keyboard.press('End');
    await page.keyboard.type('@');
    const prompt = page.getByLabel('Inline instruction');
    await prompt.fill(
      'Find the calibration ID in the attached wiki and link to the source file here.',
    );
    await prompt.press('Enter');
    await page
      .locator('.prose-block p')
      .filter({ hasText: /^Compare the new reading/ })
      .click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Check the second instrument as well.');
    const annotation = page.getByLabel('Inline agent request');
    await expect(annotation).toContainText('LANTERN-482', { timeout: 150000 });
    await expect(annotation).toContainText('instrument.md');
    await expect(
      page
        .getByRole('button', { name: 'Accept insertion' })
        .or(page.getByRole('button', { name: 'Accept replacement' })),
    ).toBeVisible();
    expect(await readFile(file, 'utf8')).not.toContain('LANTERN-482');
    await page.getByLabel('Agent activity').locator('.run-summary').click();
    await expect(page.getByLabel('Agent activity').locator('.events li').first()).toBeVisible();
    if (process.env.MARGIN_PREVIEW_PATH) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: process.env.MARGIN_PREVIEW_PATH });
    }
    await annotation.getByRole('link').first().click();
    await expect(page.locator('dialog[open] pre')).toContainText(
      'The evening crew recorded calibration ID LANTERN-482',
    );
    await page.getByRole('button', { name: 'Close source' }).click();
    await annotation.getByRole('button', { name: /Accept / }).click();
    await expect.poll(() => readFile(file, 'utf8')).toContain('LANTERN-482');
    expect(await readFile(file, 'utf8')).toContain('Check the second instrument as well.');
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    if (server)
      await new Promise((r) => {
        server.close(r);
        server.closeAllConnections();
      });
    await rm(scratch, { recursive: true, force: true });
  }
});
