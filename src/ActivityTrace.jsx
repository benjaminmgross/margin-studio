import React, { useEffect, useId, useState } from 'react';
import { ChevronDown, ListTree, RefreshCw } from 'lucide-react';
import { api } from './api.js';
import './activity-trace.css';

const actions = {
  queued: 'Request queued',
  started: 'Work started',
  'thread-linked': 'Thread linked',
  'turn-linked': 'Turn linked',
  'child-linked': 'Subagent linked',
  'suggestion-ready': 'Suggestion ready',
  'direct-edit-ready': 'Direct edit ready',
  failed: 'Request failed',
  interrupted: 'Work interrupted',
  recovered: 'Suggestion recovered',
  accepted: 'Suggestion accepted',
  applying: 'Saving direct edit',
  applied: 'Edit applied',
  dismissed: 'Suggestion dismissed',
  conflict: 'Edit needs review',
};

const statusNames = {
  completed: 'Completed',
  interrupted: 'Interrupted',
  failed: 'Failed',
  inProgress: 'Working',
  unavailable: 'History unavailable',
  unlinked: 'No recorded turn',
  removalPending: 'Local journal removal pending',
};
const time = (value) =>
  new Date(value).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });

export function ActivityTrace({ run }) {
  const [open, setOpen] = useState(false);
  const [trace, setTrace] = useState(null);
  const [error, setError] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [removing, setRemoving] = useState(false);
  const panel = useId();
  async function forget() {
    setRemoving(true);
    try {
      await api('resolve', { id: run.id, action: 'forget' });
    } catch (failure) {
      setError(failure.status === 503 ? failure.message : 'The activity could not be removed.');
      setRemoving(false);
    }
  }
  useEffect(() => {
    if (!open) return;
    let current = true;
    setError(null);
    api('trace', { id: run.id })
      .then((result) => {
        if (current) setTrace(result);
      })
      .catch(() => {
        if (current) setError('The activity trace could not be loaded.');
      });
    return () => {
      current = false;
    };
  }, [open, run.id, run.lastTrace?.sequence, refresh]);
  return (
    <div className="activity-trace">
      <button
        className="trace-toggle"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen(!open)}
      >
        <ListTree size={14} /> {open ? 'Hide trace' : 'View trace'} <ChevronDown size={13} />
      </button>
      {open && (
        <section id={panel} aria-label="Activity trace" className="trace-panel">
          {!trace && !error && <p role="status">Loading trace…</p>}
          {error && <p role="status">{error}</p>}
          {trace && (
            <>
              <h3>Codex turn</h3>
              <p>{statusNames[trace.codex.status] || trace.codex.status}</p>
              <dl>
                {trace.codex.threadId && (
                  <>
                    <dt>Thread</dt>
                    <dd>{trace.codex.threadId}</dd>
                  </>
                )}
                {trace.codex.turnId && (
                  <>
                    <dt>Turn</dt>
                    <dd>{trace.codex.turnId}</dd>
                  </>
                )}
                {trace.codex.children.map((id) => (
                  <React.Fragment key={id}>
                    <dt>Subagent</dt>
                    <dd>{id}</dd>
                  </React.Fragment>
                ))}
              </dl>
              {trace.codex.items.length > 0 && (
                <ol className="trace-items">
                  {trace.codex.items.map((item, i) => (
                    <li key={i}>{item.label}</li>
                  ))}
                </ol>
              )}
              <h3>Editor history</h3>
              {trace.partial && <p role="status">Some journal entries are unavailable.</p>}
              {trace.events.length ? (
                <ol className="trace-steps">
                  {trace.events.map((event) => (
                    <li key={event.sequence}>
                      <span>{actions[event.action] || event.action}</span>
                      <time dateTime={event.at}>{time(event.at)}</time>
                    </li>
                  ))}
                </ol>
              ) : (
                <p>No journal entries for this activity.</p>
              )}
            </>
          )}
          <button className="trace-refresh" onClick={() => setRefresh((value) => value + 1)}>
            <RefreshCw size={12} /> Refresh trace
          </button>
          {['applied', 'failed', 'dismissed', 'forgetting'].includes(run.state) &&
            (confirmRemoval ? (
              <div className="trace-confirm">
                <p>Remove this tile and its local journal?</p>
                <button disabled={removing} onClick={forget}>
                  Remove activity
                </button>
                <button disabled={removing} onClick={() => setConfirmRemoval(false)}>
                  Cancel
                </button>
              </div>
            ) : (
              <button className="trace-refresh" onClick={() => setConfirmRemoval(true)}>
                Remove activity…
              </button>
            ))}
        </section>
      )}
    </div>
  );
}
