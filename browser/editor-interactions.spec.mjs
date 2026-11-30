import { test as base, expect } from '@playwright/test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startStudioServer } from '../server/http.mjs';

const test = base.extend({
  openNote: async ({ page }, use) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'margin-writing-'));
    const folder = path.join(dir, 'Fieldnotes');
    const file = path.join(folder, 'Writing with Margin.md');
    await mkdir(folder);
    const server = await startStudioServer({
      dataDir: dir,
      port: 0,
      accountStatus: async () => ({ connected: true, label: 'Test session' }),
      runSession: async () => ({
        mode: 'suggest',
        placement: 'insert',
        markdown: 'Fixture reply.',
      }),
    });
    try {
      await use(async (markdown) => {
        await writeFile(file, markdown);
        await page.goto('http://127.0.0.1:' + server.address().port);
        await expect(page.getByLabel('Markdown editor')).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        return file;
      });
    } finally {
      await page.close();
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
      await rm(dir, { recursive: true, force: true });
    }
  },
});

// Use the rendered glyphs for pointer gestures, including repeated words and inline formatting.
async function textBounds(page, phrase, occurrence = 0) {
  return page.getByLabel('Markdown editor').evaluate(
    (editor, { phrase, occurrence }) => {
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode());) {
        let start = node.data.indexOf(phrase);
        while (start >= 0) {
          const range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, start + phrase.length);
          const rect = range.getBoundingClientRect();
          if (rect.width && rect.height && occurrence-- === 0) {
            return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
          }
          start = node.data.indexOf(phrase, start + phrase.length);
        }
      }
      throw new Error('Visible text not found: ' + phrase);
    },
    { phrase, occurrence },
  );
}

async function afterPaint(page) {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

async function caretHeight(page) {
  await afterPaint(page);
  return page.evaluate(() => {
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) throw new Error('Expected an insertion point.');
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    if (!rect.height) throw new Error('The insertion point has no screen position.');
    return rect.top + rect.height / 2;
  });
}

async function askAboutSelection(page, markdown, from, to) {
  await page.keyboard.type('@');
  const prompt = page.getByRole('textbox', { name: 'Inline instruction' });
  await expect(prompt).toBeFocused();
  const composer = page.getByRole('dialog', { name: 'Ask about this passage' });
  await expect(composer.locator('blockquote')).toHaveText(markdown.slice(from, to));
  await prompt.fill('Check these words.');
  const request = page.waitForRequest(
    (req) => req.url().endsWith('/api/ask') && req.method() === 'POST',
  );
  await prompt.press('Enter');
  expect((await request).postDataJSON()).toMatchObject({ from, to });
}

test('clicking into a scrolled Markdown heading keeps the glyphs and nearby text in place', async ({
  page,
  openNote,
}) => {
  const filler = Array.from({ length: 9 }, (_, i) => 'Observation ' + i + ' from the notebook.');
  await openNote(
    [
      '# Field observations',
      ...filler,
      '## Results for Tuesday',
      'Stable neighboring paragraph.',
      ...filler,
    ].join('\n\n'),
  );
  await page.locator('.page-scroll').evaluate((el) => {
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  });
  const heading = page
    .getByLabel('Markdown editor')
    .getByText('Results for Tuesday', { exact: true });
  await heading.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await afterPaint(page);
  const target = await textBounds(page, 'Results for Tuesday');
  const neighbor = await textBounds(page, 'Stable neighboring paragraph.');
  const top = await page.locator('.page-scroll').evaluate((scroller) => scroller.scrollTop);
  expect(top).toBeGreaterThan(0);
  await page.mouse.click((target.left + target.right) / 2, target.y);
  await expect(page.getByLabel('Markdown editor')).toBeFocused();
  await afterPaint(page);
  const current = await textBounds(page, 'Results for Tuesday');
  expect(Math.abs(current.y - target.y), 'clicked text moved vertically').toBeLessThanOrEqual(1);
  expect(
    Math.abs(current.left - target.left),
    'clicked heading shifted horizontally',
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs((await textBounds(page, 'Stable neighboring paragraph.')).y - neighbor.y),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs((await page.locator('.page-scroll').evaluate((s) => s.scrollTop)) - top),
  ).toBeLessThanOrEqual(1);
});

test('an end-of-word space leaves the insertion point on the same visual line', async ({
  page,
  openNote,
}) => {
  const markdown = '# Observations\n\nRecord this word\n\nKeep this line.';
  const file = await openNote(markdown);
  const word = await textBounds(page, 'this word');
  await page.mouse.click(word.right - 0.3, word.y);
  await page.keyboard.press('End');
  const before = await caretHeight(page);
  await page.keyboard.press('Space');
  const spaced = await caretHeight(page);
  expect(
    Math.abs(spaced - before),
    'space moved the caret to the next visual line',
  ).toBeLessThanOrEqual(1);
  await page.keyboard.type('here');
  const after = await caretHeight(page);
  expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
  await expect.poll(() => readFile(file, 'utf8')).toBe(markdown.replace('word', 'word here'));
});

test('a backward drag across two paragraphs remains the exact passage for @', async ({
  page,
  openNote,
}) => {
  const markdown =
    '# Observations\n\nStart after **this label** at amber phrase.\n\nFinish after the cobalt phrase but before the tail.';
  await openNote(markdown);
  const start = await textBounds(page, 'amber phrase');
  const end = await textBounds(page, 'cobalt phrase');
  await page.mouse.move(end.right - 0.2, end.y);
  await page.mouse.down();
  await page.mouse.move(start.left + 0.2, start.y, { steps: 20 });
  await page.mouse.up();
  await askAboutSelection(
    page,
    markdown,
    markdown.indexOf('amber phrase'),
    markdown.indexOf(' but before'),
  );
});

test('keyboard selection of the second formatted occurrence stays highlighted while composing', async ({
  page,
  openNote,
}) => {
  const markdown = '# Observations\n\nCompare **echo pair** to **echo pair** in this passage.';
  const file = await openNote(markdown);
  const second = await textBounds(page, 'echo pair', 1);
  await page.mouse.click(second.right - 0.2, second.y);
  for (let i = 0; i < 'echo pair'.length; i++) await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.type('@');
  const prompt = page.getByRole('textbox', { name: 'Inline instruction' });
  await expect(prompt).toBeFocused();
  await expect(page.getByRole('dialog').locator('blockquote')).toHaveText('echo pair');
  await afterPaint(page);
  const selected = await textBounds(page, 'echo pair', 1);
  const other = await textBounds(page, 'echo pair', 0);
  const isHighlighted = (bounds) =>
    page.evaluate(({ left, right, y }) => {
      const editor = document.querySelector('.cm-editor');
      const x = (left + right) / 2;
      const marks = editor.querySelectorAll('mark, .cm-selectionBackground, .cm-ask-passage');
      return [...marks].some((mark) => {
        const style = getComputedStyle(mark);
        if (style.backgroundColor === 'rgba(0, 0, 0, 0)' || style.visibility === 'hidden')
          return false;
        return [...mark.getClientRects()].some(
          (r) => r.left <= x && r.right >= x && r.top <= y && r.bottom >= y,
        );
      });
    }, bounds);
  expect(await isHighlighted(selected), 'highlight covers the selected occurrence').toBe(true);
  expect(await isHighlighted(other), 'earlier occurrence stays unselected').toBe(false);
  await prompt.fill('Explain this.');
  const request = page.waitForRequest(
    (req) => req.url().endsWith('/api/ask') && req.method() === 'POST',
  );
  await prompt.press('Enter');
  const from = markdown.lastIndexOf('echo pair');
  expect((await request).postDataJSON()).toMatchObject({ from, to: from + 'echo pair'.length });
  expect(await readFile(file, 'utf8')).toBe(markdown);
});

test('editing fenced code keeps the text in place and preserves the fence', async ({
  page,
  openNote,
}) => {
  const markdown = '# Observations\n\n```js\nconst level = 2;\n```\n\nNext section.';
  const file = await openNote(markdown);
  const code = await textBounds(page, 'const level');
  await page.mouse.click(code.right, code.y);
  await afterPaint(page);
  const clicked = await textBounds(page, 'const level');
  expect(Math.abs(clicked.y - code.y)).toBeLessThanOrEqual(1);
  await page.keyboard.press('End');
  await page.keyboard.type(' // updated');
  await expect.poll(() => readFile(file, 'utf8')).toBe(markdown.replace('2;', '2; // updated'));
});
