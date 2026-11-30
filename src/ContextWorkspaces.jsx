import React, { useEffect, useRef, useState } from 'react';
import { BookmarkPlus, Check, ChevronRight, Plus, Trash2 } from 'lucide-react';
import { DrawerSection } from './Panes.jsx';
import { api } from './api.js';
import './context-workspaces.css';

export function ContextWorkspaces({ note, onApply }) {
  const [library, setLibrary] = useState(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [removing, setRemoving] = useState(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const trigger = useRef(null);

  useEffect(() => {
    let current = true;
    api('context-workspaces')
      .then((list) => {
        if (current) setLibrary(list);
      })
      .catch((err) => {
        if (current) setError(err.message);
      });
    return () => {
      current = false;
    };
  }, [attempt]);

  async function run(operation) {
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await operation();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  function closeForm() {
    setCreating(false);
    setName('');
    requestAnimationFrame(() => trigger.current?.focus());
  }
  function save(event) {
    event.preventDefault();
    if (busy || !name.trim()) return;
    void run(async () => {
      const saved = await api('context-workspaces/save', { file: note.file, name });
      setLibrary((list) => [...list, saved]);
      closeForm();
      setStatus('Saved ' + saved.name + '.');
    });
  }
  return (
    <DrawerSection title="Context workspaces" count={library?.length}>
      <div className="workspace-library">
        {!library && !error && <p role="status">Loading workspaces…</p>}
        {library?.length === 0 && (
          <p>Save a note’s attached folders to use them together on other notes.</p>
        )}
        {library?.map((item) => {
          const added = item.folders.every((dir) => note.contexts.includes(dir));
          return (
            <div className="workspace-row" key={item.id}>
              <details>
                <summary>
                  <ChevronRight size={14} />
                  <span>
                    <strong>{item.name}</strong>
                    <small>
                      {item.folders.length} {item.folders.length === 1 ? 'folder' : 'folders'}
                    </small>
                  </span>
                </summary>
                <ul>
                  {item.folders.map((dir) => (
                    <li key={dir}>{dir}</li>
                  ))}
                </ul>
                {removing === item.id ? (
                  <div className="workspace-confirm">
                    <p>Delete this saved workspace? Notes keep their attached folders.</p>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          await api('context-workspaces/delete', { id: item.id });
                          setLibrary((list) => list.filter((w) => w.id !== item.id));
                          setRemoving(null);
                          setStatus('Workspace deleted.');
                        })
                      }
                    >
                      Delete workspace
                    </button>
                    <button type="button" onClick={() => setRemoving(null)}>
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="workspace-delete"
                    disabled={busy}
                    onClick={() => setRemoving(item.id)}
                  >
                    <Trash2 size={13} /> Delete…
                  </button>
                )}
              </details>
              <button
                type="button"
                className="workspace-add"
                aria-label={
                  added ? item.name + ' already attached' : 'Add ' + item.name + ' to this note'
                }
                disabled={busy || added}
                onClick={() =>
                  run(async () => {
                    await onApply(item.id);
                    setStatus('Attached folders from ' + item.name + '.');
                  })
                }
              >
                {added ? <Check size={14} /> : <Plus size={14} />} {added ? 'Added' : 'Add'}
              </button>
            </div>
          );
        })}
        {library &&
          note.contexts.length > 0 &&
          (creating ? (
            <form onSubmit={save} className="workspace-form">
              <label htmlFor="workspace-name">Workspace name</label>
              <input
                id="workspace-name"
                autoFocus
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Project research"
              />
              <div>
                <button type="button" className="secondary" disabled={busy} onClick={closeForm}>
                  Cancel
                </button>
                <button className="primary" disabled={busy || !name.trim()}>
                  Save workspace
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              ref={trigger}
              className="workspace-save"
              disabled={busy}
              onClick={() => {
                setCreating(true);
                setError('');
                setStatus('');
              }}
            >
              <BookmarkPlus size={15} /> Save attached folders as workspace
            </button>
          ))}
        {error && (
          <p role="alert">
            {error}{' '}
            {!library && (
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setAttempt((n) => n + 1);
                }}
              >
                Retry
              </button>
            )}
          </p>
        )}
        {status && <p role="status">{status}</p>}
      </div>
    </DrawerSection>
  );
}
