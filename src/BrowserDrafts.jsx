import React, { useState } from 'react';
import { base } from './api.js';

export function BrowserDrafts() {
  const [drafts] = useState(() => {
    const items = [];
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith('margin.draft.')) continue;
      try {
        const { text } = JSON.parse(localStorage.getItem(key));
        if (typeof text === 'string') items.push({ file: key.slice('margin.draft.'.length), text });
      } catch {
        /* Ignore unrelated or malformed entries. */
      }
    }
    return items;
  });
  function download(draft) {
    const url = URL.createObjectURL(
      new Blob([draft.text], { type: 'text/markdown;charset=utf-8' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = base(draft.file).replace(/\.(md|markdown)$/i, '') + ' (browser draft).md';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }
  return (
    <main className="browser-drafts">
      <h1>Recover browser drafts</h1>
      <p>
        {drafts.length
          ? 'Save a Markdown copy of each draft you want to keep, then open it in the desktop app.'
          : 'This browser profile has no unsaved Margin Studio drafts.'}
      </p>
      {drafts.map((draft) => (
        <section key={draft.file}>
          <div>
            <strong>{base(draft.file)}</strong>
            <small>{draft.file}</small>
          </div>
          <button onClick={() => download(draft)}>Save Markdown copy</button>
        </section>
      ))}
    </main>
  );
}
