import { test, expect } from '@playwright/test';
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startStudioServer } from '../server/http.mjs';

let server, dir, url, notes, file, wiki, reply, arrived, end, errors;
const original =
  '# Observations\n\n## The instrument\n\nThe reading changed.\n\n## Field log\n\nWriting continues here.';
const initial = 'Writing with Margin';
async function choose(page, kind, dir) {
  await page
    .getByRole('button', { name: kind === 'root' ? 'Open folder' : 'Context', exact: true })
    .click();
  const modal = page.locator('dialog[open]');
  await modal.getByLabel('Folder path').fill(dir);
  await modal
    .getByRole('button', { name: kind === 'root' ? 'Open folder' : 'Attach folder' })
    .click();
  if (kind === 'context') {
    await expect(modal.getByText(dir, { exact: true })).toBeVisible();
    await modal.getByRole('button', { name: 'Close dialog' }).click();
  }
}
async function openTestNote(page) {
  await page.goto(url);
  await expect(page.getByRole('heading', { name: initial, exact: true })).toBeVisible();
  await choose(page, 'root', notes);
  await page.getByRole('button', { name: 'Source notebook', exact: true }).click();
  await page.getByRole('button', { name: 'Measurements.md', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Observations', exact: true })).toBeVisible();
}
async function submit(page, instruction) {
  await page
    .locator('.prose-block p')
    .filter({ hasText: /^The reading changed\.$/ })
    .click();
  await page.keyboard.press('End');
  await page.keyboard.type('@');
  const prompt = page.getByRole('textbox', { name: 'Inline instruction' });
  await expect(prompt).toBeFocused();
  await expect(page.locator('.composer blockquote')).toHaveText('The reading changed.');
  await prompt.fill(instruction);
  await prompt.press('Enter');
  await arrived.promise;
  await expect(
    page.getByLabel('Agent activity').getByText(instruction, { exact: true }),
  ).toBeVisible();
}
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'margin-browser-')));
  notes = path.join(dir, 'Source notebook');
  wiki = path.join(dir, 'initiatives', 'Observatory', 'wiki');
  await mkdir(notes);
  await mkdir(wiki, { recursive: true });
  file = path.join(notes, 'Measurements.md');
  await writeFile(file, original);
  await writeFile(path.join(wiki, 'index.md'), 'The calibration is cobalt.');
  end = Promise.withResolvers();
  arrived = Promise.withResolvers();
  server = await startStudioServer({
    dataDir: path.join(dir, 'store'),
    port: 0,
    accountStatus: async () => ({ connected: true, label: 'ChatGPT test session' }),
    runSession: async ({ onThread, onEvent, contextTool, roots }) => {
      await onThread('fixture-thread');
      onEvent({
        id: 's1',
        kind: 'agent',
        label: 'Source reader',
        status: 'running',
        at: Date.now(),
      });
      if (roots.length) {
        const result = await contextTool('read_file', { root: 'r1', path: 'index.md' });
        expect(result).toContain('cobalt');
      }
      arrived.resolve();
      await end.promise;
      onEvent({
        id: 's1',
        kind: 'agent',
        label: 'Source reader',
        status: 'completed',
        at: Date.now(),
      });
      return reply;
    },
  });
  url = 'http://127.0.0.1:' + server.address().port;
});
test.afterEach(async ({ page }) => {
  end.resolve();
  await page.close();
  await new Promise((r) => {
    server.close(r);
    server.closeAllConnections();
  });
  await rm(dir, { recursive: true, force: true });
  expect(errors).toEqual([]);
});
test('attached wiki, inline review and independently typed text survive a reload', async ({
  page,
}) => {
  await openTestNote(page);
  await choose(page, 'context', wiki);
  reply = {
    mode: 'suggest',
    placement: 'insert',
    markdown: 'Calibration was cobalt (`index.md`).',
  };
  await submit(page, 'Find evidence for this reading.');
  await expect(page.getByLabel('Agent activity').getByText('Source reader')).toBeVisible();
  await page
    .locator('.prose-block p')
    .filter({ hasText: /^Writing continues here\.$/ })
    .click();
  await page.keyboard.press('End');
  await page.keyboard.type(' More observations.');
  end.resolve();
  await expect(page.getByLabel('Inline agent request').getByRole('strong').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Accept insertion' })).toBeVisible();
  expect(await readFile(file, 'utf8')).not.toContain('Calibration was cobalt');
  await page.getByRole('button', { name: 'Accept insertion' }).click();
  await expect.poll(() => readFile(file, 'utf8')).toContain('More observations.');
  await expect.poll(() => readFile(file, 'utf8')).toContain('Calibration was cobalt');
  await page.reload();
  await expect(page.getByText('Calibration was cobalt', { exact: false }).first()).toBeVisible();
  await page.getByRole('button', { name: /Context/ }).click();
  await expect(page.locator('dialog').getByText(wiki, { exact: true })).toBeVisible();
});
test('explicit replacement applies while typing elsewhere and keeps the cursor', async ({
  page,
}) => {
  await openTestNote(page);
  reply = { mode: 'replace', placement: 'replace', markdown: 'The calibrated reading rose.' };
  await submit(page, 'Replace this paragraph with the calibrated reading.');
  await page
    .locator('.prose-block p')
    .filter({ hasText: /^Writing continues here\.$/ })
    .click();
  await page.keyboard.press('End');
  await page.keyboard.type(' While waiting.');
  end.resolve();
  await expect.poll(() => readFile(file, 'utf8')).toContain('The calibrated reading rose.');
  await page.keyboard.type(' Still writing.');
  await expect.poll(() => readFile(file, 'utf8')).toContain('While waiting. Still writing.');
  expect(await readFile(file, 'utf8')).not.toContain('The reading changed.');
});
test('rewriting an anchor while a direct edit runs keeps author text and offers review', async ({
  page,
}) => {
  await openTestNote(page);
  reply = { mode: 'replace', placement: 'replace', markdown: 'Agent replacement.' };
  await submit(page, 'Replace this paragraph.');
  await page
    .locator('.prose-block p')
    .filter({ hasText: /^Writing continues here\.$/ })
    .click();
  await page
    .locator('.prose-block p')
    .filter({ hasText: /^The reading changed\.$/ })
    .click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Revised by author.');
  end.resolve();
  await expect(page.getByRole('button', { name: 'Insert at cursor' })).toBeVisible();
  await expect.poll(() => readFile(file, 'utf8')).toContain('Revised by author.');
  expect(await readFile(file, 'utf8')).not.toContain('Agent replacement.');
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Insert at cursor' })).toHaveCount(0);
});
test('recovered conflicts survive further typing and two reloads', async ({ page }) => {
  await openTestNote(page);
  const draft = original + ' Local unsaved.';
  await page.evaluate(
    ({ file, draft }) =>
      localStorage.setItem(
        'margin.draft.' + file,
        JSON.stringify({ text: draft, version: 'older-base' }),
      ),
    { file, draft },
  );
  await writeFile(file, '# External changes');
  await page.reload();
  await expect(page.getByText('Conflict', { exact: true })).toBeVisible();
  await page
    .locator('.prose-block p')
    .filter({ hasText: /Local unsaved/ })
    .click();
  await page.keyboard.press('End');
  await page.keyboard.type(' More local work.');
  await page.reload();
  await expect(page.getByText('Conflict', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Conflict', { exact: true })).toBeVisible();
  expect(await readFile(file, 'utf8')).toBe('# External changes');
});

test('browser handoff downloads an unsaved draft without changing the note on disk', async ({ page }) => {
  await page.goto(url);
  await page.evaluate(file => {
    localStorage.setItem('margin.draft.' + file, JSON.stringify({text:'Recovered browser text', version:'old'}));
  }, file);
  await page.goto(url + '/?recover-browser-drafts=1');
  const download = page.waitForEvent('download');
  await page.getByRole('button', {name:'Save Markdown copy'}).click();
  const copy = await download;
  expect(copy.suggestedFilename()).toBe('Measurements (browser draft).md');
  expect(await readFile(await copy.path(), 'utf8')).toBe('Recovered browser text');
  expect(await readFile(file,'utf8')).toBe(original);
});
test('narrow layout exposes both panes and returns to the manuscript', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(url);
  await expect(page.getByRole('heading', { name: initial, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Show files and outline' }).click();
  await expect(page.getByLabel('Document navigation')).toBeVisible();
  await page.getByRole('button', { name: 'Work in the margin', exact: true }).click();
  await expect(page.getByLabel('Document navigation')).not.toBeVisible();
  await page.getByRole('button', { name: 'Show activity' }).click();
  await expect(page.getByLabel('Agent activity')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close activity', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Show activity' })).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('Markdown properties and reference links preserve note navigation and source bytes', async ({
  page,
}) => {
  const sample =
    '---\ntitle: Instrument log\n---\n\n# Observations\n\n![Chart snapshot](sample.png)\n\nOpen [the field log][log].\n\n[log]: Field%20log.md\n';
  await writeFile(file, sample);
  await writeFile(
    path.join(notes, 'sample.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WGpI3UAAAAASUVORK5CYII=',
      'base64',
    ),
  );
  await writeFile(path.join(notes, 'Field log.md'), '# Field log\n');
  await openTestNote(page);
  await expect(page.getByText('Document properties', { exact: false }).first()).toBeVisible();
  await expect
    .poll(() =>
      page.getByRole('img', { name: 'Chart snapshot' }).evaluate((img) => img.naturalWidth),
    )
    .toBe(1);
  await page.getByRole('link', { name: 'the field log' }).click();
  await expect(page.getByRole('heading', { name: 'Field log', exact: true })).toBeVisible();
  expect(await readFile(file, 'utf8')).toBe(sample);
});

test('table rows alternate in rendered Markdown and while editing the values', async ({ page }) => {
  const table = ['| Day | Count |', '| --- | --- |', '| Mon | 1 |', '| Tue | 2 |', '| Wed | 3 |'];
  await writeFile(file, original + '\n\n' + table.join('\n'));
  await openTestNote(page);
  const body = page.locator('.markdown tbody');
  const colors = () =>
    body
      .locator('tr')
      .evaluateAll((rows) => rows.map((row) => getComputedStyle(row).backgroundColor));
  const white = 'rgb(255, 255, 255)';
  const grey = 'rgb(248, 248, 248)';
  await expect.poll(colors).toEqual([white, grey, white]);
  const day = body.getByRole('cell', { name: 'Wed', exact: true });
  const before = await day.boundingBox();
  await day.click();
  await expect(day, 'the table should remain visible while editing').toBeVisible();
  expect(await day.boundingBox()).toEqual(before);
  await page.keyboard.press('End');
  await page.keyboard.type('nesday');
  await expect(body.getByRole('cell', { name: 'Wednesday' })).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('End');
  await page.keyboard.type('0');
  await expect(body.getByRole('cell', { name: '30', exact: true })).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Thu');
  await page.keyboard.press('Tab');
  await page.keyboard.type('4');
  await expect.poll(() => readFile(file, 'utf8')).toContain('| Wednesday | 30 |\n| Thu | 4 |');
  await page.locator('.markdown p').first().click();
  await expect.poll(colors).toEqual([white, grey, white, grey]);
});

test('editing short and empty table cells preserves adjacent values and formatting', async ({
  page,
}) => {
  const table = [
    '| Key | Reading | Unit |',
    '| --- | :---: | ---: |',
    '| Q | **same** | *same* |',
    '|B||3|',
    '| C |',
    '| D | x\\|y | z | hidden |',
  ].join('\n');
  const sample = original + '\n\n' + table;
  await writeFile(file, sample);
  await openTestNote(page);
  const rows = page.locator('.markdown tbody tr');
  await expect(rows.nth(2).getByRole('cell')).toHaveCount(3);
  const reference = await rows.nth(0).getByRole('cell').nth(2).boundingBox();
  const missing = rows.nth(2).getByRole('textbox', { name: 'Empty column 3' });
  const bounds = await rows.nth(2).getByRole('cell').nth(2).boundingBox();
  expect(bounds.x).toBe(reference.x);
  expect(bounds.width).toBe(reference.width);
  await missing.click();
  expect(await readFile(file, 'utf8')).toBe(sample);
  await page.keyboard.type('kg');
  await rows.nth(1).getByRole('cell').nth(1).click();
  await page.keyboard.type('x');
  const em = rows.nth(0).locator('em');
  await em.dblclick();
  await page.keyboard.type('late');
  await expect(rows.nth(0).locator('strong')).toHaveText('same');
  await expect(em).toHaveText('late');
  await expect(rows.nth(3).getByRole('cell').nth(1)).toHaveText('x|y');
  const edited = sample
    .replace('*same* |\n', '*late* |\n')
    .replace('|B||3|', '|B|x|3|')
    .replace('| C |\n', '| C |  | kg |\n');
  await expect.poll(() => readFile(file, 'utf8')).toBe(edited);
  const geometry = await em.boundingBox();
  await em.dblclick();
  await page.keyboard.type('@');
  await expect(page.locator('.composer blockquote')).toHaveText('late');
  await expect(em.locator('mark')).toHaveText('late');
  await expect(rows.nth(0).getByRole('cell')).toHaveCount(3);
  expect(await em.boundingBox()).toEqual(geometry);
});

test('the final cell in a pipe-optional table owns its trailing space while typing', async ({
  page,
}) => {
  const sample = original + '\n\nSensor | Reading\n--- | ---\nA | 7';
  await writeFile(file, sample);
  await openTestNote(page);
  const value = page.locator('.markdown tbody td').last();
  await value.click();
  await page.keyboard.press('End');
  await page.keyboard.press('Space');
  await expect(value).toHaveJSProperty('textContent', ' 7 ');
  await page.keyboard.type('ppm');
  await expect(value).toHaveText('7 ppm');
  await expect.poll(() => readFile(file, 'utf8')).toBe(sample + ' ppm');
});

test('desktop sidebars collapse independently, give space to the note, and remember the layout', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1728, height: 1000 });
  await openTestNote(page);
  const editor = page.getByLabel('Markdown editor', { exact: true });
  const width = async () => Math.round((await editor.boundingBox()).width);
  const margin = async () => {
    const pane = await page.locator('.page-scroll').boundingBox();
    const content = await editor.boundingBox();
    const left = Math.round(content.x - pane.x);
    const right = Math.round(pane.x + pane.width - content.x - content.width);
    expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
    return left;
  };
  const expandedMargin = await margin();
  expect(expandedMargin).toBeGreaterThan(60);
  expect(expandedMargin).toBeLessThan(100);
  const originalWidth = await width();
  const collapse = page.getByRole('button', { name: 'Collapse activity sidebar' });
  await collapse.click({ timeout: 3000 });
  await expect.poll(width).toBeGreaterThan(originalWidth + 100);
  const oneSidebarWidth = await width();
  await page.getByRole('button', { name: 'Collapse notebook sidebar' }).click();
  await expect.poll(width).toBeGreaterThan(oneSidebarWidth + 100);
  const collapsedMargin = await margin();
  expect(collapsedMargin).toBeGreaterThan(expandedMargin);
  expect(collapsedMargin).toBeLessThanOrEqual(128);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Expand activity sidebar' })).toBeVisible();
  await page.getByRole('button', { name: 'Expand notebook sidebar' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Measurements.md', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'On this page', exact: true }).click();
  await expect(page.getByRole('button', { name: 'The instrument', exact: true })).toBeHidden();
  await page.getByRole('button', { name: 'On this page', exact: true }).click();
  await page.getByRole('button', { name: 'Expand activity sidebar' }).click();
  await expect.poll(width).toBe(originalWidth);
  await expect(page.locator('.markdown h1')).toHaveCSS('font-size', '32px');
  await expect(page.locator('.markdown h2').first()).toHaveCSS('font-size', '24px');
  await expect(page.locator('.markdown p').first()).toHaveCSS('font-size', '18px');
  await expect(page.locator('.markdown p').first()).toHaveCSS('line-height', '31.5px');
  await expect(page.locator('.markdown h1')).toHaveCSS('font-family', /DM Sans/);
  await page.locator('.markdown h1').click();
  await expect(editor.locator('.source-h1')).toHaveCSS('font-size', '32px');
  await page.locator('.markdown p').first().click();
  const clickedParagraph = editor.getByText('The reading changed.', { exact: true });
  await expect(clickedParagraph).toHaveCSS('font-size', '18px');
  await expect(clickedParagraph).toHaveCSS('line-height', '31.5px');
  await page.getByRole('button', { name: 'Context', exact: true }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer).toBeVisible();
  const edge = await drawer.boundingBox();
  expect(Math.round(edge.x + edge.width)).toBe(page.viewportSize().width);
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
});

test('collapsing an activity shows its task title and expanding restores the full request', async ({ page }) => {
  await openTestNote(page);
  const instruction = 'For the reference note we discussed earlier, could you compare the two measurements and explain the instrument drift?';
  const title = 'Explain instrument drift between the two measurements';
  reply = { mode: 'suggest', placement: 'insert', markdown: 'Compare the measurements.', title };
  await submit(page, instruction);
  const rail = page.getByLabel('Agent activity');
  const toggle = rail.locator('.run-summary');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(rail.getByText(instruction, { exact: true })).toHaveCount(0);
  const provisional = await toggle.locator('strong').innerText();
  expect(provisional.split(/\s+/).length).toBeGreaterThanOrEqual(5);
  expect(provisional.split(/\s+/).length).toBeLessThanOrEqual(10);
  end.resolve();
  await expect(toggle.getByText(title, { exact: true })).toBeVisible();
  await page.reload();
  await expect(toggle.getByText(title, { exact: true })).toBeVisible();
  await toggle.click();
  await expect(rail.getByText(instruction, { exact: true })).toBeVisible();
  await expect(rail.getByText('Source reader')).toBeVisible();
  await rail.getByRole('button', { name: 'View trace' }).click();
  const trace = rail.getByRole('region', { name: 'Activity trace' });
  await expect(trace.getByText('Suggestion ready')).toBeVisible();
  await expect(trace.getByText('No recorded turn')).toBeVisible();
  await expect(trace.getByText('fixture-thread')).toBeVisible();
});
