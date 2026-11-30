import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, ChevronRight, FileText, Folder, House } from 'lucide-react';
import { api } from './api.js';
import './file-browser.css';

export function PathPicker({ type, initialDirectory, onChoose }) {
  const files = type === 'file';
  const [listing, setListing] = useState(null);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const sequence = useRef(0);
  const list = useRef(null);

  async function navigate(path, initial = false) {
    const request = ++sequence.current;
    setLoading(true);
    setError('');
    try {
      const result = await api('browse', { path, includeFiles: files });
      if (request !== sequence.current) return;
      setListing(result);
      if (!initial) {
        setValue(files ? '' : result.directory);
        list.current?.focus({ preventScroll: true });
        if (list.current) list.current.scrollTop = 0;
      }
    } catch (err) {
      if (request === sequence.current) setError(err.message);
    } finally {
      if (request === sequence.current) setLoading(false);
    }
  }
  useEffect(() => {
    void navigate(initialDirectory, true);
    return () => {
      sequence.current++;
    };
  }, [initialDirectory, type]);

  async function choose(path) {
    if (!path || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      await onChoose(path);
      if (type === 'contexts') setValue('');
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }
  const selected = listing?.entries.find((entry) => entry.path === value);
  function enter(entry) {
    if (entry && !entry.folder) void choose(entry.path);
    else void navigate(entry?.path || value.trim() || listing?.directory);
  }
  useEffect(() => {
    const dialog = list.current?.closest('dialog');
    const openSelection = (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        event.stopPropagation();
        const focused = event.target.closest('[data-entry]')?.dataset.entry;
        enter(listing?.entries.find((entry) => entry.path === focused) || selected);
      }
    };
    dialog.addEventListener('keydown', openSelection);
    return () => dialog.removeEventListener('keydown', openSelection);
  });

  return (
    <div className="path-picker">
      <label htmlFor="path">{files ? 'File path' : 'Folder path'}</label>
      <input
        id="path"
        autoFocus={type !== 'contexts'}
        value={value}
        placeholder={files ? '/path/to/note.md' : '/path/to/folder'}
        onChange={(event) => {
          setValue(event.target.value);
          setError('');
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (files && !selected?.folder && value.trim()) void choose(value.trim());
          else enter(selected);
        }}
      />
      <div className="picker-location">
        <button
          className="icon"
          title="Home folder"
          aria-label="Home folder"
          onClick={() => navigate('')}
        >
          <House size={15} />
        </button>
        <button
          className="icon"
          title="Parent folder"
          aria-label="Parent folder"
          disabled={!listing || listing.directory === listing.parent}
          onClick={() => navigate(listing.parent)}
        >
          <ArrowUp size={15} />
        </button>
        <span title={listing?.directory} dir="auto">
          {listing?.directory || 'Loading…'}
        </span>
      </div>
      <div
        className="picker-list"
        ref={list}
        role="group"
        aria-label="Local directory entries"
        tabIndex={-1}
        aria-busy={loading}
        onKeyDown={(event) => {
          if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
          const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
          const current = buttons.indexOf(document.activeElement);
          const next = current + (event.key === 'ArrowDown' ? 1 : -1);
          const target = buttons[Math.max(0, Math.min(next, buttons.length - 1))];
          if (target) {
            event.preventDefault();
            setValue(target.dataset.entry);
            target.focus();
          }
        }}
      >
        {listing?.entries.map((entry, index) => (
          <button
            key={entry.path}
            type="button"
            aria-pressed={value === entry.path}
            data-entry={entry.path}
            tabIndex={(selected ? selected.path === entry.path : index === 0) ? 0 : -1}
            onClick={() => setValue(entry.path)}
            onDoubleClick={() => enter(entry)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || (event.key === 'ArrowRight' && entry.folder)) {
                event.preventDefault();
                enter(entry);
              }
            }}
          >
            {entry.folder ? <Folder size={15} /> : <FileText size={15} />}
            <span>{entry.name}</span>
            {entry.folder && <ChevronRight size={13} />}
          </button>
        ))}
        {listing && !listing.entries.length && (
          <small>{files ? 'No folders or Markdown files here.' : 'No subfolders here.'}</small>
        )}
      </div>
      <div className="dialog-actions picker-actions">
        <button
          className="secondary"
          title="Enter the selected folder (⌘O or Ctrl+O)"
          disabled={submitting || !value.trim() || (selected && !selected.folder)}
          onClick={() => navigate(value.trim())}
        >
          Enter folder
        </button>
        <button
          className="primary"
          disabled={submitting || loading || !value.trim() || (files && selected?.folder)}
          onClick={() => choose(value.trim())}
        >
          {type === 'contexts' ? 'Attach folder' : files ? 'Open file' : 'Open folder'}
        </button>
      </div>
      {error && (
        <div className="dialog-message" role="status">
          {error}
        </div>
      )}
    </div>
  );
}
