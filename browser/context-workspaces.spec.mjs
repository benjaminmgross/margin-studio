import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace } from '../server/workspace.mjs';
import { startStudioServer } from '../server/http.mjs';

for (const width of [1440, 390]) {
  test('reuse a four-folder workspace across notes at ' + width + 'px', async ({ page }, info) => {
    await page.setViewportSize({ width, height: 850 });
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'margin-workspaces-ui-')));
    let server;
    const failures = [];
    page.on('pageerror', (error) => failures.push(error.message));
    page.on('response', (response) => {
      if (response.status() >= 400)
        failures.push(String(response.status()) + ' ' + new URL(response.url()).pathname);
    });
    try {
      const ws = new Workspace(path.join(dir, 'store'));
      const first = ws.data.active,
        second = path.join(path.dirname(first), 'Next note.md');
      fs.writeFileSync(second, '# Next note\n\nWaiting for research.\n');
      const roots = ['Field observations', 'Source documents', 'Methods', 'Reference wiki'].map(
        (n) => path.join(dir, n),
      );
      roots.forEach((root) => fs.mkdirSync(root));
      ws.setContexts(first, roots);
      server = await startStudioServer({
        dataDir: ws.dataDir,
        port: 0,
        accountStatus: async () => ({ connected: false }),
      });
      await page.goto('http://127.0.0.1:' + server.address().port);
      const openContext = () => page.getByRole('button', { name: /^Context(?:\s*\d+)?$/ }).click();
      const dialog = page.getByRole('dialog', { name: 'Note context' });
      const name = 'Observatory research';
      await openContext();
      await dialog.getByRole('button', { name: 'Save attached folders as workspace' }).click();
      const input = dialog.getByLabel('Workspace name');
      await expect(input).toBeFocused();
      await expect(
        dialog.getByRole('button', { name: 'Save workspace', exact: true }),
      ).toBeDisabled();
      await input.fill(name);
      await input.press('Enter');
      await expect(dialog.getByRole('button', { name: name + ' already attached' })).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(dialog).not.toBeVisible();

      await page.keyboard.press('Control+o');
      const openFile = page.getByRole('dialog', { name: 'Open a file' });
      await openFile.getByLabel('File path').fill(second);
      await openFile.getByRole('button', { name: 'Open file', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Next note', exact: true })).toBeVisible();
      await openContext();
      await expect(dialog.getByText('No folders attached.')).toBeVisible();
      const add = dialog.getByRole('button', { name: 'Add ' + name + ' to this note' });
      await add.focus();
      await page.keyboard.press('Enter');
      await expect(dialog.locator('.context-item small')).toHaveText(roots);
      await expect(dialog.getByRole('button', { name: name + ' already attached' })).toBeDisabled();
      const fits = await dialog.evaluate(
        (d) =>
          d.scrollWidth <= d.clientWidth + 1 && d.getBoundingClientRect().right <= innerWidth + 1,
      );
      expect(fits).toBe(true);
      if (process.env.MARGIN_QA_SCREENSHOTS) {
        await page.screenshot({ path: info.outputPath('workspace-' + width + '.png') });
      }
      await page.reload();
      await openContext();
      await expect(dialog.locator('.context-item small')).toHaveText(roots);
      const summary = dialog.locator('summary').filter({ hasText: name });
      await summary.focus();
      await page.keyboard.press('Enter');
      await expect(dialog.locator('.workspace-row li')).toHaveText(roots);
      await dialog.getByRole('button', { name: 'Delete…' }).click();
      await dialog.getByRole('button', { name: 'Delete workspace' }).click();
      await expect(summary).toHaveCount(0);
      await expect(dialog.locator('.context-item small')).toHaveText(roots);
      expect(new Workspace(ws.dataDir).note(first).contexts).toEqual(roots);
      expect(failures).toEqual([]);
    } finally {
      await page.close();
      if (server)
        await new Promise((done) => {
          server.close(done);
          server.closeAllConnections();
        });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
