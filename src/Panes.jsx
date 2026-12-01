import React, { useState, useEffect, useId } from 'react';
import {
  Activity,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleDot,
  Clock3,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  History,
  LoaderCircle,
  PanelLeftClose,
  RefreshCw,
  Terminal,
  X,
} from 'lucide-react';
import { api, base } from './api.js';
import { CommentMarkdown } from './AgentComment.jsx';
import { ActivityTrace } from './ActivityTrace.jsx';
export const states = {
  queued: 'Queued',
  running: 'Working',
  direct: 'Applying',
  applying: 'Saving',
  forgetting: 'Removal pending',
  suggestion: 'For review',
  failed: 'Failed',
  dismissed: 'Dismissed',
  applied: 'Applied',
};
const stamp = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function Branch({ node, ancestors, active, open, closeFile, depth, report, refresh }) {
  const [expanded, setExpanded] = useState(ancestors),
    [kids, setKids] = useState(null);
  useEffect(() => {
    if (ancestors) setExpanded(true);
  }, [ancestors]);
  useEffect(() => {
    let alive = true;
    if (expanded && node.folder) {
      api('tree?path=' + encodeURIComponent(node.path))
        .then((v) => {
          if (alive) setKids(v);
        })
        .catch((e) => {
          if (alive) report(e);
        });
    }
    return () => {
      alive = false;
    };
  }, [expanded, node.path, refresh]);
  const Icon = node.folder ? (expanded ? FolderOpen : Folder) : FileText;
  return (
    <div className="tree-branch">
      <button
        className={
          'tree-row ' + (node.path === active ? 'chosen ' : '') + (depth === 0 ? 'tree-root' : '')
        }
        title={node.path}
        aria-expanded={node.folder ? expanded : undefined}
        aria-current={node.path === active ? 'page' : undefined}
        style={{ '--indent': Math.min(depth, 10) }}
        onClick={() => (node.folder ? setExpanded(!expanded) : open(node.path))}
      >
        {node.folder ? (
          expanded ? (
            <ChevronDown size={12} />
          ) : (
            <ChevronRight size={12} />
          )
        ) : (
          <i className="tree-spacer" />
        )}
        <Icon size={15} />
        <span>{node.name}</span>
      </button>
      {!node.folder && (depth === 0 || node.path === active) && (
        <button
          className="tree-close"
          aria-label={'Close ' + node.name}
          title={'Close ' + node.name}
          onClick={() => closeFile(node.path)}
        >
          <X size={14} />
        </button>
      )}
      {expanded && node.folder && (
        <div>
          {kids === null ? (
            <small className="tree-hint">Loading…</small>
          ) : kids.length ? (
            kids.map((k) => (
              <Branch
                key={k.path}
                node={k}
                ancestors={active?.startsWith(k.path + '/')}
                active={active}
                open={open}
                closeFile={closeFile}
                depth={depth + 1}
                report={report}
                refresh={refresh}
              />
            ))
          ) : (
            <small className="tree-hint">No Markdown files</small>
          )}
        </div>
      )}
    </div>
  );
}
function useSidebar(name) {
  const key = 'margin.layout.' + name;
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(key) === 'collapsed';
    } catch {
      return false;
    }
  });
  function toggle() {
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem(key, next ? 'collapsed' : 'expanded');
    } catch {
      /* Session state remains available. */
    }
  }
  return { collapsed, toggle };
}
function SidebarToggle({ name, sidebar, icon: CompactIcon }) {
  const label = (sidebar.collapsed ? 'Expand ' : 'Collapse ') + name + ' sidebar';
  return (
    <button
      className="pane-toggle"
      type="button"
      aria-label={label}
      aria-expanded={!sidebar.collapsed}
      title={label}
      onClick={sidebar.toggle}
    >
      {sidebar.collapsed ? <CompactIcon size={19} /> : <PanelLeftClose size={16} />}
      <span>Collapse</span>
    </button>
  );
}
export function DrawerSection({ title, count, actions, children, initiallyOpen = true }) {
  const [open, setOpen] = useState(initiallyOpen);
  const id = useId();
  return (
    <section className="drawer-section">
      <div className="section-bar">
        <button
          className="section-toggle"
          aria-expanded={open}
          aria-controls={id}
          aria-label={title}
          onClick={() => setOpen(!open)}
        >
          <span>{title}</span>
          {count != null && <small className="section-count">{count}</small>}
          <span className="disclosure-icon">
            <ChevronDown size={14} />
          </span>
        </button>
        {actions}
      </div>
      <div id={id} className="section-content" hidden={!open}>
        {children}
      </div>
    </section>
  );
}
export function Navigator({
  roots,
  files,
  recentFiles,
  active,
  headings,
  position,
  open,
  closeFile,
  reopen,
  jump,
  add,
  report,
  refreshTree,
  refresh,
  close,
}) {
  const sidebar = useSidebar('notebook');
  const activeHeading = headings.filter((h) => h.start <= position).at(-1)?.start;
  return (
    <aside
      id="pane-nav"
      className="navigator"
      data-collapsed={sidebar.collapsed}
      aria-label="Document navigation"
    >
      <div className="nav-heading">
        <span className="mini-icon">
          <BookOpen size={17} />
        </span>{' '}
        Notebook
        <button className="icon nav-dismiss" aria-label="Close navigation" onClick={close}>
          <PanelLeftClose size={16} />
        </button>
      </div>
      <div className="nav-scroll">
        <DrawerSection title="Recent files" count={recentFiles.length} initiallyOpen={false}>
          {recentFiles.length ? (
            <ul className="recent-files">
              {recentFiles.map((file) => (
                <li key={file}>
                  <button
                    aria-label={'Reopen ' + base(file)}
                    aria-description={file}
                    aria-current={file === active ? 'page' : undefined}
                    title={file}
                    onClick={() => reopen(file)}
                  >
                    <History size={15} aria-hidden="true" />
                    <span>
                      <strong>{base(file)}</strong>
                      <small>
                        <bdi>{file.slice(0, file.lastIndexOf('/')) || '/'}</bdi>
                      </small>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <small className="tree-hint">Files you open will appear here.</small>
          )}
        </DrawerSection>
        <DrawerSection
          title="Files"
          actions={
            <div className="section-actions">
              <button
                className="icon"
                title="Refresh files"
                aria-label="Refresh files"
                onClick={refreshTree}
              >
                <RefreshCw size={13} />
              </button>
            </div>
          }
        >
          <div className="notebook-open">
            <button onClick={() => add('file')}>
              <FileText size={13} /> Open file
            </button>
            <button onClick={() => add('root')}>
              <FolderOpen size={13} /> Open folder
            </button>
          </div>
          <div className="tree">
            {files.map((file) => (
              <Branch
                key={file}
                node={{ folder: false, name: base(file), path: file }}
                active={active}
                open={open}
                closeFile={closeFile}
                depth={0}
                report={report}
                refresh={refresh}
              />
            ))}
            {roots.map((p) => (
              <Branch
                key={p}
                node={{ folder: true, name: base(p), path: p }}
                ancestors={active?.startsWith(p + '/')}
                depth={0}
                active={active}
                open={open}
                closeFile={closeFile}
                report={report}
                refresh={refresh}
              />
            ))}
          </div>
        </DrawerSection>
        <DrawerSection title="On this page" count={headings.length}>
          <div className="outline">
            {headings.length ? (
              headings.map((h) => (
                <button
                  key={h.start}
                  className={'outline-row ' + (h.start === activeHeading ? 'current' : '')}
                  style={{ paddingLeft: 10 + Math.max(0, h.depth - 2) * 8 }}
                  onClick={() => jump(h.start)}
                >
                  <span className="outline-rule" />
                  {h.title}
                </button>
              ))
            ) : (
              <small className="tree-hint">Headings appear here as you write.</small>
            )}
          </div>
        </DrawerSection>
      </div>
      <SidebarToggle name="notebook" sidebar={sidebar} icon={BookOpen} />
    </aside>
  );
}
function EventList({ events }) {
  const items = new Map();
  for (const [i, e] of events.entries()) {
    const key = e.id || String(i);
    const prev = items.get(key);
    items.set(key, prev ? { ...prev, ...e, at: prev.at, updatedAt: e.at } : e);
  }
  return (
    <ol className="events">
      {[...items.values()].map((e, i) => {
        const Icon =
          e.kind === 'agent'
            ? GitBranch
            : e.status === 'failed'
              ? CircleAlert
              : e.status === 'completed'
                ? Check
                : Terminal;
        return (
          <li key={e.id || i} className={e.parentId ? 'child-event' : ''}>
            <Icon size={12} />
            <div>
              <span>{e.label}</span>
              <small>
                {new Date(e.at).toLocaleTimeString([], {
                  hour: 'numeric',
                  minute: '2-digit',
                  second: '2-digit',
                })}{' '}
                · {e.status}
              </small>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
export function ActivityRail({ runs, auth, goto, check, close }) {
  const sidebar = useSidebar('activity');
  const [expanded, setExpanded] = useState({});
  const running = runs.filter((r) => ['queued', 'running', 'direct'].includes(r.state)).length;
  return (
    <aside
      id="pane-activity"
      className="activity"
      data-collapsed={sidebar.collapsed}
      aria-label="Agent activity"
    >
      <div className="brand">
        <img src="/margin.svg" alt="" />
        <span>Margin Studio</span>
        <button className="icon nav-dismiss" aria-label="Close activity" onClick={close}>
          <PanelLeftClose size={16} />
        </button>
      </div>
      <div className="rail-heading">
        <div className="rail-kicker">Agent workspace</div>
        <h2>Activity</h2>
        <span className="run-count" data-active={running > 0}>
          {running} running
        </span>
      </div>
      <div className="run-list">
        {runs.length === 0 ? (
          <div className="rail-empty">
            <div className="trace-art" aria-hidden="true">
              <Activity size={20} />
            </div>
            <strong>No requests yet</strong>
            <p>Ask from a passage to see the session’s work here.</p>
          </div>
        ) : (
          runs.map((r) => {
            const isOpen = expanded[r.id] ?? ['running', 'failed'].includes(r.state);
            const Icon =
              r.state === 'failed'
                ? CircleAlert
                : r.state === 'running'
                  ? LoaderCircle
                  : r.state === 'queued'
                    ? Clock3
                    : r.state === 'suggestion'
                      ? CircleDot
                      : Check;
            return (
              <section key={r.id} className={'run-card status-' + r.state}>
                <button
                  className="run-summary"
                  aria-expanded={isOpen}
                  aria-label={isOpen ? 'Collapse ' + (r.title || 'request') : undefined}
                  onClick={() => setExpanded((v) => ({ ...v, [r.id]: !isOpen }))}
                >
                  <span className="run-meta">
                    <span className="state-badge">
                      <Icon size={13} />
                      {states[r.state]}
                    </span>
                    <time>{stamp(r.created)}</time>
                    <span className="disclosure-icon">
                      <ChevronDown size={14} />
                    </span>
                  </span>
                  {!isOpen && (
                    <strong title={r.title}>
                      {r.title || 'Request for the selected note passage'}
                    </strong>
                  )}
                </button>
                {isOpen && (
                  <>
                    <CommentMarkdown text={r.instruction} className="activity-instruction" />
                    <button className="run-location" title="Go to passage" onClick={() => goto(r)}>
                      <FileText size={12} />
                      <span>{base(r.file)}</span>
                      <ArrowUpRight size={12} />
                    </button>
                    <EventList events={r.events} />
                    {r.error && <p className="run-error">{r.error}</p>}
                    {!r.events.length && !r.error && ['queued', 'running'].includes(r.state) && (
                      <small className="waiting">Waiting for session activity.</small>
                    )}
                    <ActivityTrace run={r} />
                  </>
                )}
              </section>
            );
          })
        )}
      </div>
      <div className="account">
        <div className="account-icon">
          <Terminal size={18} />
        </div>
        <div>
          <strong>Codex session</strong>
          <span>
            <i className={auth.connected ? 'on' : ''} />
            {auth.label}
          </span>
        </div>
        <button
          className="icon"
          title="Check session connection"
          aria-label="Check session connection"
          onClick={check}
        >
          <RefreshCw size={14} />
        </button>
      </div>
      <SidebarToggle name="activity" sidebar={sidebar} icon={Activity} />
    </aside>
  );
}
