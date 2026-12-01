import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity,
  ArrowUp,
  AtSign,
  BookOpen,
  CheckCheck,
  ChevronRight,
  FileText,
  FolderOpen,
  Layers,
  PanelLeft,
  Trash2,
  X,
} from 'lucide-react';
import '@fontsource/dm-sans/latin-400.css';
import '@fontsource/dm-sans/latin-500.css';
import '@fontsource/dm-sans/latin-600.css';
import '@fontsource/dm-sans/latin-700.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import { createEditor, parseBlocks } from './editor.js';
import { makeAnchor, locateAnchor, editFor } from './anchor.mjs';
import { ActivityRail, DrawerSection, Navigator } from './Panes.jsx';
import { CommentMarkdown, InstructionEditor } from './AgentComment.jsx';
import { PathPicker } from './PathPicker.jsx';
import { ContextWorkspaces } from './ContextWorkspaces.jsx';
import { BrowserDrafts } from './BrowserDrafts.jsx';
import { api, base } from './api.js';
import './style.css';
import './comment-markdown.css';

const blank = {
  runs: [],
  roots: [],
  files: [],
  recentFiles: [],
  active: null,
  auth: { connected: false, label: 'Checking session' },
};
const draftKey = (file) => 'margin.draft.' + file;
function draftFor(file) {
  try {
    return JSON.parse(localStorage.getItem(draftKey(file)) || 'null');
  } catch {
    return null;
  }
}
function preserve(n) {
  try {
    if (n.text === n.saved) localStorage.removeItem(draftKey(n.file));
    else
      localStorage.setItem(
        draftKey(n.file),
        JSON.stringify({ text: n.text, version: n.draftVersion ?? n.version }),
      );
  } catch {
    /* Disk saves remain authoritative when browser storage is full. */
  }
}
function App() {
  const [model, setModel] = useState(blank),
    [note, setNote] = useState(null),
    [tick, setTick] = useState(0),
    [position, setPosition] = useState(0),
    [message, setMessage] = useState(''),
    [saveState, setSaveState] = useState('Saved'),
    [panel, setPanel] = useState(''),
    [dialog, setDialog] = useState(null),
    [ask, setAsk] = useState(null),
    [instruction, setInstruction] = useState(''),
    [treeEpoch, setTreeEpoch] = useState(0);
  const live = useRef(null),
    editor = useRef(null),
    mount = useRef(null),
    timer = useRef(null),
    serial = useRef(Promise.resolve()),
    actions = useRef({}),
    askInput = useRef(null),
    dialogRef = useRef(null),
    busy = useRef(new Set()),
    lastAnnotations = useRef(''),
    first = useRef(true),
    pendingJump = useRef(null);
  const report = useCallback((err) => setMessage(err.message || String(err)), []);
  const queued = (fn) => {
    const p = serial.current.then(fn);
    serial.current = p.catch(() => {});
    return p;
  };
  const refresh = async () => {
    const next = await api('state');
    setModel(next);
    return next;
  };
  function dirty(n, value) {
    n.text = value;
    preserve(n);
    setTick((v) => v + 1);
    setSaveState(n.conflict ? 'Conflict' : n.text === n.saved ? 'Saved' : 'Editing');
    clearTimeout(timer.current);
    if (!n.conflict) timer.current = setTimeout(() => queued(() => flush()).catch(report), 550);
  }
  async function flush() {
    const n = live.current;
    if (!n || n.text === n.saved) return;
    if (n.conflict)
      throw Error('Resolve the disk conflict before continuing. Your draft is preserved.');
    const value = n.text;
    setSaveState('Saving');
    try {
      const r = await api('save', { file: n.file, version: n.version, text: value });
      n.version = r.version;
      n.draftVersion = r.version;
      n.saved = value;
      preserve(n);
      setSaveState(n.text === value ? 'Saved' : 'Editing');
    } catch (e) {
      if (e.status === 409) n.conflict = true;
      setSaveState(n.conflict ? 'Conflict' : 'Save failed');
      throw e;
    }
  }
  function load(n) {
    const draft = draftFor(n.file);
    const saved = n.text;
    const conflict = !!draft && draft.version !== n.version && draft.text !== saved;
    const text = draft?.text ?? saved;
    live.current = {
      ...n,
      text,
      saved,
      conflict,
      draftVersion: conflict ? draft.version : n.version,
    };
    setNote({ ...live.current });
    setPosition(0);
    setAsk(null);
    setDialog(null);
    setPanel('');
    setSaveState(conflict ? 'Conflict' : text === saved ? 'Saved' : 'Editing');
    if (conflict)
      setMessage('A recovered draft and the file on disk both changed. Your draft is open.');
    else if (text !== saved) dirty(live.current, text);
  }
  function open(file, jump = null, route = 'open', payload = { file }) {
    return queued(async () => {
      if (live.current?.file === file) {
        // Another window can close this note while this editor still holds a draft.
        // An explicit reopen restores its grant before attempting the versioned save.
        if (route !== 'open') {
          const reopened = await api(route, payload);
          if (reopened.file !== file)
            throw Error(
              'The selected path now points to a different file. Your draft is preserved.',
            );
          const current = live.current;
          current.contexts = reopened.contexts;
          // A clean editor can follow the disk version; a draft must retain
          // its original version so flush can detect a concurrent edit.
          if (current.text === current.saved) {
            current.version = reopened.version;
            current.draftVersion = reopened.version;
            current.saved = reopened.text;
            current.conflict = false;
            if (current.text !== reopened.text) {
              editor.current?.change({ from: 0, to: current.text.length, insert: reopened.text });
              current.text = reopened.text;
            }
            preserve(current);
            setSaveState('Saved');
          }
          setNote({ ...current });
          await refresh();
        }
        await flush();
        if (jump) editor.current?.jump(locateAnchor(live.current.text, jump)?.from ?? 0);
        if (route === 'open-file') setDialog(null);
        setPanel('');
        return;
      }
      await flush();
      const n = await api(route, payload);
      while (live.current && live.current.text !== live.current.saved) await flush();
      pendingJump.current = jump;
      load(n);
      await refresh();
    }).catch((error) => {
      if (route === 'open-file') throw error;
      report(error);
    });
  }
  function closeFile(file) {
    return queued(async () => {
      const closingCurrent = live.current?.file === file;
      const surface = closingCurrent ? mount.current : null;
      if (surface) surface.inert = true;
      try {
        if (closingCurrent) await flush();
        const { active } = await api('close-file', { file });
        if (closingCurrent) {
          clearTimeout(timer.current);
          live.current = null;
          pendingJump.current = null;
          setNote(null);
          setPosition(0);
          setAsk(null);
          setDialog(null);
        }
        await refresh();
        if (closingCurrent && active) load(await api('open', { file: active }));
        requestAnimationFrame(() => {
          if (document.activeElement === document.body)
            document.querySelector('#pane-nav button[aria-label="Recent files"]')?.focus();
        });
      } finally {
        if (surface) surface.inert = false;
      }
    }).catch(report);
  }
  function compose(from, to) {
    const n = live.current;
    if (!n) return;
    const anchor = makeAnchor(n.text, from, to);
    let coords;
    try {
      coords = editor.current.view.coordsAtPos(to);
    } catch {}
    setAsk({ file: n.file, anchor, quote: editor.current.excerpt(anchor), coords });
    setInstruction('');
  }
  async function send(value = instruction) {
    if (!value.trim() || !ask) return;
    const pending = ask,
      request = value.trim();
    setAsk(null);
    setInstruction('');
    editor.current?.focus();
    try {
      await queued(async () => {
        const n = live.current;
        if (n?.file !== pending.file) throw Error('Open the original note to send this request.');
        await flush();
        const spot = locateAnchor(n.saved, pending.anchor);
        if (!spot) throw Error('The passage changed. Select it again before sending.');
        const from = spot.from,
          to = pending.anchor.whole ? from : spot.to;
        await api('ask', { file: n.file, version: n.version, from, to, instruction: request });
        await refresh();
      });
    } catch (e) {
      setAsk(pending);
      setInstruction(request);
      report(e);
    }
  }
  async function resolve(r, action) {
    if (busy.current.has(r.id)) return;
    busy.current.add(r.id);
    try {
      await queued(async () => {
        const n = live.current;
        const active = n?.file === r.file;
        if (!active || ['dismiss', 'review'].includes(action)) {
          await api('resolve', { id: r.id, action });
          await refresh();
          return;
        }
        if (n.conflict) {
          if (action === 'auto') await api('resolve', { id: r.id, action: 'review' });
          else throw Error('Resolve the disk conflict before applying a suggestion.');
          await refresh();
          return;
        }
        const original = n.text,
          cursor = editor.current.selection().head;
        const change =
          action === 'cursor'
            ? { from: cursor, to: cursor, insert: r.result.markdown }
            : editFor(original, r.anchor, r.result.placement, r.result.markdown);
        if (!change) {
          await api('resolve', { id: r.id, action: 'review' });
          await refresh();
          return;
        }
        const submitted =
          original.slice(0, change.from) + change.insert + original.slice(change.to);
        editor.current.change(change);
        try {
          const result = await api('resolve', {
            id: r.id,
            action,
            text: original,
            version: n.version,
            cursor,
          });
          if (result.state !== 'applied')
            throw Error('The passage changed. Review the suggestion.');
          n.version = result.version;
          n.draftVersion = result.version;
          n.saved = submitted;
          preserve(n);
          setSaveState(n.text === submitted ? 'Saved' : 'Editing');
        } catch (err) {
          const undo = editFor(
            n.text,
            {
              ...makeAnchor(submitted, change.from, change.from + change.insert.length),
              whole: false,
            },
            'replace',
            original.slice(change.from, change.to),
          );
          if (n.text === submitted)
            editor.current.change({
              from: change.from,
              to: change.from + change.insert.length,
              insert: original.slice(change.from, change.to),
            });
          else if (undo) editor.current.change(undo);
          if (err.status === 409) {
            n.conflict = true;
            setSaveState('Conflict');
          }
          if (action === 'auto')
            await api('resolve', { id: r.id, action: 'review' }).catch(() => {});
          throw err;
        }
        await refresh();
      });
    } catch (e) {
      report(e);
    } finally {
      busy.current.delete(r.id);
    }
  }
  async function link(href) {
    const n = live.current;
    if (!n) return;
    try {
      const target = new URL(href, 'file://' + n.file.split('/').map(encodeURIComponent).join('/'));
      if (target.protocol !== 'file:' || target.host) throw Error('Choose a local Markdown link.');
      const file = decodeURIComponent(target.pathname);
      const hash = decodeURIComponent(target.hash.slice(1));
      if (file === n.file && hash) {
        const slug = (s) =>
          s
            .toLowerCase()
            .replace(/[^\p{L}\p{N} -]/gu, '')
            .replace(/ +/g, '-');
        const h = parseBlocks(n.text).find(
          (b) => b.token.type === 'heading' && slug(b.token.text) === hash,
        );
        if (h) editor.current?.jump(h.start);
        return;
      }
      const ref = await api('reference', { file: n.file, href });
      if (ref.kind === 'note') void open(ref.file);
      else setDialog({ type: 'source', ...ref });
    } catch (e) {
      report(e);
    }
  }
  actions.current = { compose, resolve, dirty, link };
  useEffect(() => {
    let alive = true;
    let initialized;
    const ready = new Promise((resolve) => {
      initialized = resolve;
    });
    window.marginEditor = {
      openFile: async (file) => {
        await ready;
        return open(file, null, 'open-file');
      },
      choose: (type) => showDialog(type),
      flush: () =>
        queued(async () => {
          while (live.current && live.current.text !== live.current.saved) await flush();
        }),
      keepDraft: () => {
        const n = live.current;
        if (!n || n.text === n.saved) return true;
        preserve(n);
        const draft = draftFor(n.file);
        return draft?.text === n.text && draft.version === (n.draftVersion ?? n.version);
      },
      offerDraftRecovery: () =>
        setMessage(
          'Moving from the browser? Use Help → Recover Browser Drafts to keep any unsaved copies.',
        ),
    };
    window.dispatchEvent(new Event('margin-editor-ready'));
    async function poll() {
      try {
        const m = await api('state');
        if (!alive) return;
        setModel(m);
        if (first.current) {
          first.current = false;
          if (m.active) await open(m.active);
          initialized();
        }
      } catch (e) {
        initialized();
        if (alive) report(e);
      }
    }
    void poll();
    const id = setInterval(poll, 1200);
    return () => {
      alive = false;
      clearInterval(id);
      delete window.marginEditor;
    };
  }, []);
  useEffect(() => {
    if (!note || !mount.current) return;
    const ed = createEditor(mount.current, live.current.text, {
      change: (v) => actions.current.dirty(live.current, v),
      ask: (from, to) => actions.current.compose(from, to),
      resolve: (r, a) => actions.current.resolve(r, a),
      cursor: setPosition,
      link: (href) => actions.current.link(href),
      file: live.current.file,
    });
    editor.current = ed;
    lastAnnotations.current = '';
    setTick((v) => v + 1);
    if (pendingJump.current) {
      ed.jump(locateAnchor(ed.text, pendingJump.current)?.from ?? 0);
      pendingJump.current = null;
    }
    return () => {
      ed.destroy();
      editor.current = null;
    };
  }, [note?.file]);
  useEffect(() => {
    const current = model.runs.filter(
      (r) =>
        r.file === note?.file &&
        ['queued', 'running', 'suggestion', 'direct', 'failed'].includes(r.state),
    );
    const sig = JSON.stringify(current.map((r) => [r.id, r.state, r.reason]));
    if (editor.current && sig !== lastAnnotations.current) {
      editor.current.annotations(current);
      lastAnnotations.current = sig;
    }
    for (const run of model.runs) if (run.state === 'direct') void resolve(run, 'auto');
  }, [model, note, tick]);
  useEffect(() => {
    if (!ask || !editor.current) return;
    const ed = editor.current;
    ed.pin(locateAnchor(ed.text, ask.anchor));
    askInput.current?.focus({ preventScroll: true });
    return () => {
      if (!ed.view.destroyed) ed.pin(null);
    };
  }, [ask]);
  useEffect(() => {
    if (!panel) return;
    const drawer = document.getElementById('pane-' + panel);
    const trigger = document.querySelector('button[aria-controls="pane-' + panel + '"]');
    drawer.querySelector('.nav-dismiss')?.focus();
    function handleKey(event) {
      if (document.querySelector('dialog[open]')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        setPanel('');
        return;
      }
      if (event.key !== 'Tab') return;
      const buttons = [...drawer.querySelectorAll('button:not([disabled])')].filter(
        (button) => button.getClientRects().length,
      );
      const edge = event.shiftKey ? buttons[0] : buttons.at(-1);
      if (document.activeElement === edge) {
        event.preventDefault();
        (event.shiftKey ? buttons.at(-1) : buttons[0])?.focus();
      }
    }
    const media = window.matchMedia('(max-width:850px)');
    const resize = () => {
      if (!media.matches) setPanel('');
    };
    document.addEventListener('keydown', handleKey);
    media.addEventListener('change', resize);
    resize();
    return () => {
      document.removeEventListener('keydown', handleKey);
      media.removeEventListener('change', resize);
      if (
        media.matches &&
        (drawer.contains(document.activeElement) || document.activeElement === document.body)
      )
        trigger?.focus();
    };
  }, [panel]);
  useEffect(() => {
    if (!dialog) return;
    const previous = document.activeElement;
    dialogRef.current?.showModal();
    return () => {
      previous?.focus?.();
    };
  }, [dialog?.type]);
  useEffect(() => {
    const unload = (e) => {
      const n = live.current;
      if (n && n.text !== n.saved) {
        preserve(n);
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, []);
  function showDialog(type) {
    setDialog({ type });
    setMessage('');
  }
  async function changeContexts(route, body) {
    const file = note.file;
    const v = await api(route, { file, ...body });
    if (live.current?.file === file) {
      live.current.contexts = v.contexts;
      setNote((n) => ({ ...n, contexts: v.contexts }));
    }
  }
  const folders = (paths) => changeContexts('contexts', { paths });
  async function choosePath(input) {
    if (dialog.type === 'file') return open(input, null, 'open-file');
    if (dialog.type === 'contexts') return folders([...live.current.contexts, input]);
    const added = await api('root', { path: input });
    await refresh();
    setTreeEpoch((v) => v + 1);
    setDialog(null);
    setPanel(window.innerWidth < 850 ? 'nav' : '');
    setMessage('Opened ' + base(added.path) + '. Expand it in Files.');
  }
  useEffect(() => {
    function openShortcut(event) {
      if (!dialog && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        showDialog('file');
      }
    }
    window.addEventListener('keydown', openShortcut);
    return () => window.removeEventListener('keydown', openShortcut);
  }, [dialog]);
  const text = live.current?.text || '',
    headings = React.useMemo(
      () =>
        parseBlocks(text)
          .filter((b) => b.token.type === 'heading')
          .map((b) => ({ start: b.start, title: b.token.text, depth: b.token.depth })),
      [text],
    );
  const askAtSelection = () => {
    const selection = editor.current?.selection();
    if (selection) compose(selection.from, selection.to);
  };
  async function reloadDisk() {
    const n = live.current;
    if (!n) return;
    const dl = document.createElement('a');
    const url = URL.createObjectURL(new Blob([n.text], { type: 'text/markdown' }));
    dl.href = url;
    dl.download = base(n.file).replace(/\.md$/i, '') + ' (recovered).md';
    dl.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    try {
      const disk = await api('open', { file: n.file });
      localStorage.removeItem(draftKey(n.file));
      editor.current?.change({ from: 0, to: n.text.length, insert: disk.text });
      clearTimeout(timer.current);
      localStorage.removeItem(draftKey(n.file));
      load(disk);
      setMessage('Downloaded your draft and opened the disk version.');
    } catch (e) {
      report(e);
    }
  }
  const activeRoot = model.roots
    .filter((p) => note?.file.startsWith(p + '/'))
    .sort((a, b) => b.length - a.length)[0];
  const trail = note
    ? note.file
        .slice(activeRoot?.length || 0)
        .split('/')
        .filter(Boolean)
    : [];
  return (
    <div className={'studio drawer-' + panel}>
      {panel && (
        <button
          className="drawer-backdrop"
          tabIndex={-1}
          aria-label="Close sidebar"
          onClick={() => setPanel('')}
        />
      )}
      <ActivityRail
        runs={model.runs}
        auth={model.auth}
        goto={(r) => open(r.file, r.anchor, 'reopen-run', { id: r.id })}
        check={() => api('account', {}).then(refresh).catch(report)}
        close={() => setPanel('')}
      />
      <Navigator
        roots={model.roots}
        files={model.files || []}
        recentFiles={model.recentFiles || []}
        active={note?.file}
        headings={headings}
        position={position}
        open={open}
        closeFile={closeFile}
        reopen={(file) => open(file, null, 'reopen-recent')}
        jump={(p) => {
          editor.current?.jump(p);
          setPanel('');
        }}
        add={showDialog}
        refreshTree={() => setTreeEpoch((e) => e + 1)}
        refresh={treeEpoch}
        report={report}
        close={() => setPanel('')}
      />
      <main className="manuscript" inert={!!panel}>
        <header className="docbar">
          <div className="mobile-tools">
            <button
              className="icon"
              aria-label="Show activity"
              aria-controls="pane-activity"
              aria-expanded={panel === 'activity'}
              onClick={() => setPanel('activity')}
            >
              <Activity size={19} />
            </button>
            <button
              className="icon"
              aria-label="Show files and outline"
              aria-controls="pane-nav"
              aria-expanded={panel === 'nav'}
              onClick={() => setPanel('nav')}
            >
              <PanelLeft size={18} />
            </button>
          </div>
          <div className="breadcrumbs" title={note?.file}>
            <FolderOpen size={15} />
            <span>{base(activeRoot) || 'Notebook'}</span>
            {trail.map((part, i) => (
              <React.Fragment key={i}>
                <ChevronRight size={13} />
                <span>{part}</span>
              </React.Fragment>
            ))}
          </div>
          <button
            className="context-button"
            onClick={() => showDialog('contexts')}
            disabled={!note}
          >
            <Layers size={15} />
            Context{Boolean(note?.contexts.length) && <b>{note.contexts.length}</b>}
          </button>
        </header>
        {note ? (
          <>
            <div className="page-scroll">
              <article className="paper">
                <div className="paper-tools">
                  <span className="file-label">
                    <FileText size={13} /> Markdown
                  </span>
                  <span className="hairline" />
                  <button
                    className="ask-button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={askAtSelection}
                    title="Ask about this passage (⌘⇧K)"
                  >
                    <AtSign size={14} /> Ask inline
                  </button>
                </div>
                <div ref={mount} className="editing-surface" />
              </article>
            </div>
            <footer className="statusbar">
              <span className={'save-state status-' + saveState.toLowerCase()}>
                <CheckCheck size={14} />
                {saveState}
              </span>
              {saveState === 'Conflict' && (
                <button onClick={reloadDisk}>Download draft &amp; reload</button>
              )}
              <span className="word-count">
                {text.trim() ? text.trim().split(/\s+/).length : 0} words
              </span>
              <span className="foot-hint">
                <kbd>@</kbd> Ask at cursor
              </span>
            </footer>
          </>
        ) : (
          <div className="no-note">
            <BookOpen size={26} />
            <h1>Open a Markdown note</h1>
            <button onClick={() => showDialog('file')}>Open file</button>
            <button onClick={() => showDialog('root')}>Open folder</button>
          </div>
        )}
      </main>
      {message && (
        <div role="status" className="toast">
          {message}
          <button aria-label="Dismiss message" onClick={() => setMessage('')}>
            <X size={14} />
          </button>
        </div>
      )}
      {ask && (
        <div
          className="composer-anchor"
          style={{
            '--ask-left': (ask.coords?.left ?? window.innerWidth / 2) + 'px',
            '--ask-top': (ask.coords?.bottom ?? 150) + 'px',
          }}
        >
          <div className="composer" role="dialog" aria-label="Ask about this passage">
            <div className="composer-title">
              <AtSign size={16} />
              <strong>Ask about this passage</strong>
              <button
                className="icon"
                aria-label="Close inline request"
                onClick={() => {
                  setAsk(null);
                  editor.current?.focus();
                }}
              >
                <X size={15} />
              </button>
            </div>
            <CommentMarkdown
              as="blockquote"
              className="comment-quote"
              label="Selected passage"
              text={ask.quote || 'At the cursor'}
              file={ask.file}
            />
            <InstructionEditor
              ask={ask}
              value={instruction}
              onChange={setInstruction}
              inputRef={askInput}
              onSend={send}
              onClose={() => {
                setAsk(null);
                editor.current?.focus();
              }}
            />
            <div className="composer-foot">
              <small>
                {note.contexts.length} context {note.contexts.length === 1 ? 'folder' : 'folders'}
              </small>
              <button disabled={!instruction.trim()} onClick={() => send()}>
                Send <ArrowUp size={14} />
              </button>
            </div>
          </div>
        </div>
      )}
      {dialog?.type === 'source' && (
        <dialog
          ref={dialogRef}
          className="folder-dialog source-dialog"
          onCancel={() => setDialog(null)}
        >
          <div className="dialog-body">
            <div className="dialog-head">
              <span className="file-label">Context source · Read only</span>
              <button className="icon" aria-label="Close source" onClick={() => setDialog(null)}>
                <X size={17} />
              </button>
            </div>
            {dialog.kind === 'choices' ? (
              <>
                <h2>Choose a source</h2>
                {dialog.files.map((path) => (
                  <button className="source-choice" key={path} onClick={() => link(path)}>
                    {path}
                  </button>
                ))}
              </>
            ) : (
              <>
                <h2>{base(dialog.file)}</h2>
                <small>{dialog.file}</small>
                <pre>{dialog.text}</pre>
              </>
            )}
          </div>
        </dialog>
      )}
      {dialog && dialog.type !== 'source' && (
        <dialog
          ref={dialogRef}
          className={'folder-dialog ' + (dialog.type === 'contexts' ? 'context-drawer' : '')}
          aria-labelledby="picker-title"
          onCancel={() => setDialog(null)}
          onClick={(e) => {
            if (e.target === e.currentTarget) setDialog(null);
          }}
        >
          <div className="dialog-body">
            <div className="dialog-head">
              <span className="dialog-icon">
                <Layers size={21} />
              </span>
              <button className="icon" aria-label="Close dialog" onClick={() => setDialog(null)}>
                <X size={18} />
              </button>
            </div>
            <h2 id="picker-title">
              {
                { contexts: 'Note context', file: 'Open a file', root: 'Open a folder' }[
                  dialog.type
                ]
              }
            </h2>
            <p>
              {dialog.type === 'contexts'
                ? 'Attach folders or a local wiki for this note’s agent to read.'
                : dialog.type === 'file'
                  ? 'Open a local Markdown note for editing.'
                  : 'Choose a local folder to browse its Markdown files.'}
            </p>
            {dialog.type === 'contexts' && (
              <ContextWorkspaces
                key={note.file}
                note={note}
                onApply={(id) => changeContexts('context-workspaces/apply', { id })}
              />
            )}
            {dialog.type === 'contexts' && (
              <DrawerSection title="Attached folders" count={note?.contexts.length ?? 0}>
                {note?.contexts.length === 0 && (
                  <p className="empty-context">No folders attached.</p>
                )}
                {note?.contexts.map((p) => (
                  <div className="context-item" key={p}>
                    <FolderOpen size={17} />
                    <div>
                      <strong>{base(p)}</strong>
                      <small>{p}</small>
                    </div>
                    <button
                      className="icon"
                      aria-label={'Remove ' + base(p)}
                      onClick={() => folders(note.contexts.filter((x) => x !== p)).catch(report)}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
              </DrawerSection>
            )}
            <PathPicker
              key={dialog.type}
              type={dialog.type}
              onChoose={choosePath}
              initialDirectory={note?.file.slice(0, note.file.lastIndexOf('/')) || ''}
            />
            {message && (
              <div className="dialog-message" role="status">
                {message}
              </div>
            )}
          </div>
        </dialog>
      )}
    </div>
  );
}
const recovery = new URLSearchParams(location.search).has('recover-browser-drafts');
createRoot(document.getElementById('root')).render(recovery ? <BrowserDrafts /> : <App />);
