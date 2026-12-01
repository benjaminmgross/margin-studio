import { expect, test } from '@playwright/test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Workspace } from '../server/workspace.mjs';
import { startStudioServer } from '../server/http.mjs';

const note =
  '# Shift notes\n\nCheck the **morning** [readings](Source.md).\n\n- **Dawn** count\n- Evening count';
const instruction =
  'Check [*these records*](Source.md):\n1. **Dawn** observations\n2. Compare the `east` log\n   - Keep the @ symbol';

for (const width of [1440, 390]) {
  test(
    'formatted comments keep their Markdown from composition through review at ' + width + 'px',
    async ({ page }, info) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const scratch = await mkdtemp(path.join(tmpdir(), 'margin-comments-'));
      const ws = new Workspace(scratch);
      const file = ws.data.active;
      await writeFile(file, note);
      await writeFile(path.join(path.dirname(file), 'Source.md'), '# Source note\n');
      const finish = Promise.withResolvers();
      const received = Promise.withResolvers();
      const server = await startStudioServer({
        dataDir: ws.dataDir,
        port: 0,
        accountStatus: async () => ({ connected: true, label: 'Test session' }),
        runSession: async (job) => {
          received.resolve(job);
          await finish.promise;
          return { mode: 'suggest', placement: 'insert', markdown: '- **Checked** the log.' };
        },
      });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      page.on('response', (r) => {
        if (r.status() >= 400) errors.push(r.status() + ' ' + r.url());
      });
      try {
        await page.goto('http://127.0.0.1:' + server.address().port);
        const editor = page.getByRole('textbox', { name: 'Markdown editor' });
        await editor.getByText('morning', { exact: true }).dblclick();
        await page.keyboard.type('@');
        const excerpt = page.getByRole('blockquote', { name: 'Selected passage' });
        await expect(excerpt.locator('strong')).toHaveText('morning');
        await page.keyboard.press('Escape');
        await expect(editor).toBeFocused();
        await page.keyboard.press('Meta+a');
        await page.keyboard.type('@');
        const popup = page.getByRole('dialog', { name: 'Ask about this passage' });
        const quote = popup.getByRole('blockquote', { name: 'Selected passage' });
        await expect(quote.getByRole('listitem')).toHaveCount(2);
        await expect(quote.locator('strong')).toHaveText(['morning', 'Dawn']);
        const prompt = popup.getByRole('textbox', { name: 'Inline instruction' });
        await expect(prompt).toBeFocused();
        // Paste full Markdown, then type the literal @ and send through the keyboard.
        await page.keyboard.insertText(instruction.slice(0, instruction.lastIndexOf('@')));
        await page.keyboard.type('@ symbol');
        await expect(prompt.locator('ol > li')).toHaveCount(2);
        await expect(prompt.locator('strong')).toHaveText('Dawn');
        await expect(prompt.locator('code')).toHaveText('east');
        await expect(prompt.locator('ul > li')).toHaveText(/Keep the @ symbol/);
        await page.keyboard.press('Shift+Enter');
        await page.keyboard.type('Thank you.');
        // Following a local note link would discard this unsent comment. Both
        // composing surfaces display the label without offering navigation.
        await quote.getByText('readings', { exact: true }).click();
        await expect(popup).toBeVisible();
        await expect(quote.getByRole('link', { name: 'readings' })).toHaveCount(0);
        await prompt.getByText('these records', { exact: true }).click();
        await expect(popup).toBeVisible();
        await expect(prompt.getByRole('link', { name: 'these records' })).toHaveCount(0);
        const send = popup.getByRole('button', { name: 'Send' });
        await expect(send).toBeInViewport();
        await expect
          .poll(() => popup.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
          .toBe(true);
        if (process.env.MARGIN_QA_SCREENSHOTS)
          await page.screenshot({ path: info.outputPath('composer.png') });
        await page.keyboard.press('Enter');
        expect(await received.promise).toMatchObject({
          instruction: instruction + '\nThank you.',
          passage: note,
        });
        const card = page.getByLabel('Inline agent request');
        await expect(card.getByText('Agent working')).toBeVisible();
        await expect(card.locator('ol > li')).toHaveCount(2);
        await expect(card.locator('strong').filter({ hasText: /^Dawn$/ })).toBeVisible();
        await expect(card.locator('code')).toHaveText('east');
        await expect(card.locator('ul > li')).toContainText('Keep the @ symbol');
        await expect(card.getByText('Thank you.', { exact: false }).last()).toContainText(
          'Thank you.',
        );
        await expect(card.locator('.annotation-request br')).toHaveCount(1);
        if (width > 850) {
          const activity = page.getByLabel('Agent activity');
          await expect(activity.locator('ul li strong, ol li strong')).toHaveText('Dawn');
          await expect(activity.locator('code')).toHaveText('east');
        }
        if (process.env.MARGIN_QA_SCREENSHOTS)
          await page.screenshot({ path: info.outputPath('working.png') });
        finish.resolve();
        await expect(card.getByRole('button', { name: 'Accept insertion' })).toBeVisible();
        expect(await readFile(file, 'utf8')).toBe(note);
        expect(errors).toEqual([]);
      } finally {
        finish.resolve();
        await page.close();
        server.closeAllConnections();
        await new Promise((done) => server.close(done));
        await rm(scratch, { recursive: true, force: true });
      }
    },
  );
}
