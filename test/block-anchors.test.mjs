import test from 'node:test';
import assert from 'node:assert/strict';
import {makeAnchor, locateAnchor, editFor} from '../src/anchor.mjs';

function anchorAt(source, word) {
  const cursor = source.indexOf(word);
  assert.notEqual(cursor, -1);
  return makeAnchor(source, cursor, cursor);
}

test('a direct paragraph replacement between adjacent headings preserves both sections', () => {
  const source = '# Research\n## Claim\nThe reading changed.\n## Notes\nKeep this section.';
  const anchor = anchorAt(source,'reading');
  assert.equal(anchor.text,'The reading changed.');
  const edit = editFor(source,anchor,'replace','Revised claim.');
  assert.equal(source.slice(0,edit.from)+edit.insert+source.slice(edit.to),source.replace(anchor.text,'Revised claim.'));
  assert.equal(locateAnchor(source.replace('changed.','changed.\nPending measurement.'),anchor),null);
});
test('frontmatter and fenced Markdown have independent edit boundaries', () => {
  const source = '---\ntitle: A\n---\n# Report\nClaim.\n```text\n## Literal heading\n\nmore\n```\nNext.';
  assert.equal(anchorAt(source,'title').text,'---\ntitle: A\n---');
  assert.equal(anchorAt(source,'Report').text,'# Report');
  assert.equal(anchorAt(source,'Literal').text,'```text\n## Literal heading\n\nmore\n```');
  assert.equal(anchorAt(source,'Next').text,'Next.');
});
test('specific list entries preserve the neighboring entries and the following heading', () => {
  const source='## Choices\n- North\n- South\n## References\nSource.';
  assert.equal(anchorAt(source,'South').text,'- South');
});
test('a former claim reused in a different section is a review conflict', () => {
  const original = '# Pricing\n\n5%\n\n# Growth\n\nTBD';
  const edited = '# Pricing\n\n6%\n\n# Growth\n\n5%';
  const anchor = anchorAt(original, '5%');
  assert.equal(editFor(edited, anchor, 'replace', 'Revised pricing.'), null);
  const moved = '# Pricing\n\nA note added above.\n\n5%\n\n# Growth\n\nTBD';
  assert.equal(locateAnchor(moved, anchor).from, moved.indexOf('5%'));
});
