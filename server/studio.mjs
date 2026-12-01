import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { makeAnchor, editFor } from '../src/anchor.mjs';
import { provisionalTitle } from './activity-title.mjs';
import { problem, recentFileLimit } from './workspace.mjs';
import { describeTurn, editFromHistory, readTurn as readCodexTurn } from './session.mjs';
import { RunJournal, validId } from './traces.mjs';

const textHash = (text) => createHash('sha256').update(text).digest('hex');
const closedNoteReason = 'The note was closed. Review this edit before applying it.';

export class Studio {
  constructor(workspace, runSession, accountStatus, readTurn = readCodexTurn) {
    this.ws = workspace;
    this.runSession = runSession;
    this.accountStatus = accountStatus;
    this.readTurn = readTurn;
    this.journal = new RunJournal(workspace);
    this.queue = new Map();
    this.auth = { connected: false, label: 'Checking session' };
    const interrupted = [];
    for (const run of this.ws.data.runs) {
      if (run.state === 'forgetting') {
        this.forget(run, { background: true });
        continue;
      }
      run.title ??= provisionalTitle(run.instruction, run.anchor?.section);
      if (run.state === 'direct' && !run.lastTrace) {
        run.state = 'suggestion';
        run.reason =
          'This edit predates the activity journal. Review the passage before applying it.';
      }
      if (run.lastTrace) this.journal.read(run);
      this.holdClosedEdit(run);
      if (run.state === 'applying' && run.pendingEdit) this.finishInterruptedApply(run);
      if (['running', 'queued'].includes(run.state)) {
        run.state = 'failed';
        run.error = 'The local app stopped before this request finished.';
        run.finished = new Date().toISOString();
        run.retryHistory = Boolean(run.threadId && run.turnId);
        this.journal.record(run, 'interrupted');
      }
      if (run.retryHistory) interrupted.push(run);
    }
    this.ws.persist();
    this.ready = this.recover(interrupted);
  }
  async recover(runs) {
    // A restart inspects recorded turns without launching another model request.
    for (const run of runs) {
      let turn;
      try {
        turn = await this.readTurn(run.threadId, run.turnId);
      } catch {
        continue;
      }
      this.recoverResult(run, turn);
    }
  }
  recoverResult(run, turn) {
    if (
      !run.retryHistory ||
      run.state !== 'failed' ||
      turn?.id !== run.turnId ||
      turn.status !== 'completed'
    )
      return;
    let edit;
    try {
      edit = editFromHistory(turn);
    } catch {
      return;
    }
    if (!edit) return;
    const { title, ...result } = edit;
    if (title) run.title = title;
    run.result = result;
    run.state = 'suggestion';
    run.reason = 'Recovered after restart. Review this edit before applying it.';
    delete run.retryHistory;
    delete run.error;
    this.journal.record(run, 'recovered');
  }
  finishInterruptedApply(run) {
    const pending = run.pendingEdit;
    let note;
    try {
      note = this.ws.note(run.file);
    } catch {
      /* The file may have moved. */
    }
    delete run.pendingEdit;
    if (note && textHash(note.text) === pending.afterHash) {
      run.state = 'applied';
      this.journal.record(run, 'applied', { revision: note.version });
    } else if (note && note.version === pending.beforeVersion) {
      run.state = 'suggestion';
      run.reason = 'Saving stopped before the edit was written. Review it to try again.';
      this.journal.record(run, 'interrupted', { revision: note.version });
    } else {
      run.state = 'failed';
      run.error =
        'The note changed during an interrupted save. Check the passage before requesting another edit.';
      this.journal.record(run, 'conflict', { revision: note?.version });
    }
  }
  async trace(id) {
    const run = this.ws.data.runs.find((item) => item.id === id);
    if (!run) throw problem('Unknown request.', 404);
    const codex = {
      threadId: run.threadId || null,
      turnId: run.turnId || null,
      children: run.childThreadIds || [],
      status: 'unlinked',
      items: [],
    };
    if (run.state === 'forgetting') {
      return { codex: { ...codex, status: 'removalPending' }, events: [], partial: false };
    }
    if (run.threadId && run.turnId) {
      let turn;
      try {
        turn = await this.readTurn(run.threadId, run.turnId);
      } catch {
        /* Local journal remains available. */
      }
      if (turn?.id === run.turnId) {
        Object.assign(codex, describeTurn(turn));
        this.recoverResult(run, turn);
      } else codex.status = 'unavailable';
    }
    if (run.state === 'forgetting') throw problem('Activity removed.', 404);
    return { codex, ...this.journal.read(run) };
  }
  forget(run, { background = false } = {}) {
    if (!['applied', 'dismissed', 'failed', 'forgetting'].includes(run.state))
      throw problem('Finish or dismiss this activity before removing it.', 409);
    if (run.state !== 'forgetting') {
      run.state = 'forgetting';
      this.ws.persist();
    }
    try {
      this.journal.remove(run);
    } catch {
      if (background) return;
      throw problem('The journal is unavailable. Retry removal here or reopen the app.', 503);
    }
    this.ws.data.runs = this.ws.data.runs.filter((item) => item !== run);
    this.ws.persist();
    return { state: 'removed' };
  }
  async checkAccount() {
    try {
      this.auth = await this.accountStatus();
    } catch {
      this.auth = { connected: false, label: 'Codex unavailable' };
    }
    return this.auth;
  }
  state() {
    const { runs, active, roots, files, recentFiles } = this.ws.data;
    return { runs, active, roots, files, recentFiles, auth: this.auth };
  }
  open(file, { selected = false, canonical = false } = {}) {
    const note = this.ws.note(file, { selected, canonical });
    const data = this.ws.data;
    const addFile = selected && !this.ws.inOpenFolder(note.file) && !data.files.includes(note.file);
    const recentFiles = [note.file, ...data.recentFiles.filter((p) => p !== note.file)];
    this.ws.persist({
      ...data,
      files: addFile ? [...data.files, note.file] : data.files,
      active: note.file,
      recentFiles: recentFiles.slice(0, recentFileLimit),
    });
    return note;
  }
  reopenRecent(file) {
    if (!this.ws.data.recentFiles.includes(file))
      throw problem('This file is no longer in Recent files. Choose Open file to locate it.', 404);
    return this.openRecordedFile(file);
  }
  reopenRun(id) {
    const run = this.ws.data.runs.find((item) => item.id === id);
    if (!run) throw problem('Unknown request.', 404);
    return this.openRecordedFile(run.file);
  }
  openRecordedFile(file) {
    try {
      return this.open(file, { selected: true, canonical: true });
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR')
        throw problem('This file is unavailable. Choose Open file if it has moved.', 404);
      throw error;
    }
  }
  holdClosedEdit(run) {
    if (run.state !== 'direct' || !run.reviewAfterClose) return;
    run.state = 'suggestion';
    run.reason = closedNoteReason;
    this.journal.record(run, 'suggestion-ready');
  }
  closeFile(file) {
    const data = this.ws.data;
    if (typeof file !== 'string') throw problem('Choose an open file.');
    // Another window can still show a folder note after it drops out of Recent files.
    if (file !== data.active && !data.files.includes(file) && !data.recentFiles.includes(file))
      this.ws.file(file, { canonical: true });
    const files = data.files.filter((p) => p !== file);
    let active = data.active;
    if (file === active) {
      active = null;
      for (const candidate of new Set([...data.recentFiles, ...files])) {
        if (!files.includes(candidate)) continue;
        try {
          active = this.ws.note(candidate, { canonical: true }).file;
          break;
        } catch {
          // An unavailable open file can still be closed from the notebook.
        }
      }
    }
    const recentFiles = data.recentFiles.includes(file)
      ? data.recentFiles
      : [file, ...data.recentFiles].slice(0, recentFileLimit);
    const pending = data.runs.filter(
      (run) => run.file === file && ['queued', 'running', 'direct'].includes(run.state),
    );
    const newlyClosed = pending.filter((run) => !run.reviewAfterClose);
    for (const run of newlyClosed) run.reviewAfterClose = true;
    try {
      this.ws.persist({ ...data, files, active, recentFiles });
    } catch (error) {
      for (const run of newlyClosed) delete run.reviewAfterClose;
      throw error;
    }
    for (const run of pending) this.holdClosedEdit(run);
    return { active };
  }
  ask({ file, version, instruction, from, to }) {
    const note = this.ws.note(file);
    if (version !== note.version)
      throw problem('Save the latest draft before sending this request.', 409);
    if (typeof instruction !== 'string' || !instruction.trim() || instruction.length > 16000)
      throw problem('Enter an instruction of up to 16,000 characters.');
    if (
      !Number.isInteger(from) ||
      !Number.isInteger(to) ||
      from < 0 ||
      from > to ||
      to > note.text.length
    )
      throw problem('Select a passage in the current note.');
    const anchor = makeAnchor(note.text, from, to);
    const run = {
      id: randomUUID(),
      file: note.file,
      instruction: instruction.trim(),
      title: provisionalTitle(instruction.trim(), anchor.section),
      anchor,
      contextVersion: this.ws.contextVersion(note.file),
      created: new Date().toISOString(),
      state: 'queued',
      events: [],
    };
    const contexts = [...note.contexts];
    this.ws.data.runs.unshift(run);
    this.journal.record(run, 'queued', { revision: note.version });
    const prior = this.queue.get(note.file) ?? Promise.resolve();
    const pending = prior
      .then(() => this.execute(run, note, contexts))
      .finally(() => {
        if (this.queue.get(note.file) === pending) this.queue.delete(note.file);
      });
    this.queue.set(note.file, pending);
    return run;
  }
  async execute(run, note, contexts) {
    try {
      const currentScope = () => run.contextVersion === this.ws.contextVersion(note.file);
      const assertScope = () => {
        if (!currentScope())
          throw Error(
            'The context selection changed. Send the request again with the current folders.',
          );
      };
      assertScope();
      run.state = 'running';
      this.journal.record(run, 'started');
      const previous = this.ws.data.sessions[note.file];
      const read = this.ws.contextReader(contexts, { canonical: true });
      const contextTool = async (name, args) => {
        assertScope();
        const answer = await read(name, args);
        assertScope();
        if (name === 'read_file') {
          const root = contexts[Number(args.root.slice(1)) - 1];
          const relative = path.relative(path.dirname(note.file), path.join(root, args.path));
          return JSON.stringify({
            ...JSON.parse(answer),
            citationHref: relative.split(path.sep).map(encodeURIComponent).join('/'),
          });
        }
        return answer;
      };
      const threadId =
        (previous?.contextVersion ?? 0) === run.contextVersion ? previous?.id : undefined;
      const result = await this.runSession({
        threadId,
        noteName: path.basename(note.file),
        noteText: note.text,
        passage: run.anchor.text,
        instruction: run.instruction,
        roots: contexts.map((dir, i) => ({
          id: `r${i + 1}`,
          name: path.join(path.basename(path.dirname(dir)), path.basename(dir)),
        })),
        contextTool,
        onThread: (id) => {
          if (!validId(id)) throw Error('Codex returned an invalid thread identifier.');
          run.threadId = id;
          if (currentScope()) {
            this.ws.data.sessions[note.file] = { id, contextVersion: run.contextVersion };
          }
          this.journal.record(run, 'thread-linked');
        },
        onTurn: (id) => {
          if (!validId(id)) throw Error('Codex returned an invalid turn identifier.');
          run.turnId = id;
          this.journal.record(run, 'turn-linked');
        },
        onChild: (id) => {
          if (!validId(id)) return;
          run.childThreadIds ??= [];
          if (run.childThreadIds.includes(id)) return;
          run.childThreadIds.push(id);
          this.journal.record(run, 'child-linked', { childId: id });
        },
        onEvent: (e) => {
          const item = { ...e, at: e.at || new Date().toISOString() };
          run.events.push(item);
          if (run.events.length > 300) run.events.shift();
          this.ws.persist();
        },
      });
      if (
        !result?.markdown?.trim() ||
        !['suggest', 'insert', 'replace'].includes(result.mode) ||
        !['insert', 'replace'].includes(result.placement)
      )
        throw Error('The session returned an incomplete edit.');
      const { title, ...edit } = result;
      if (title) run.title = title;
      run.result = edit;
      run.state = result.mode === 'suggest' ? 'suggestion' : 'direct';
      if (!currentScope()) {
        run.state = 'suggestion';
        run.reason = 'The attached folders changed while the agent was working.';
      } else if (run.reviewAfterClose && run.state === 'direct') {
        run.state = 'suggestion';
        run.reason = closedNoteReason;
      }
    } catch (error) {
      run.state = 'failed';
      run.error = error.message;
    } finally {
      run.finished = new Date().toISOString();
      this.journal.record(
        run,
        run.state === 'failed'
          ? 'failed'
          : run.state === 'direct'
            ? 'direct-edit-ready'
            : 'suggestion-ready',
      );
    }
  }
  resolve({ id, action, text, version, cursor }) {
    const run = this.ws.data.runs.find((r) => r.id === id);
    if (!run) throw problem('Unknown request.', 404);
    if (action === 'forget') return this.forget(run);
    if (!['suggestion', 'direct'].includes(run.state))
      throw problem('This request has already been handled.', 409);
    // A renderer can finish polling a direct result just before another window closes its note.
    if (action === 'auto' && run.reviewAfterClose) {
      this.holdClosedEdit(run);
      return { state: run.state };
    }
    if (action === 'dismiss') {
      run.state = 'dismissed';
      this.journal.record(run, 'dismissed');
      return { state: run.state };
    }
    if (action === 'review') {
      run.state = 'suggestion';
      run.reason = 'The original passage changed. Review the suggestion before placing it.';
      this.journal.record(run, 'conflict');
      return { state: run.state };
    }
    if (
      !['accept', 'auto', 'cursor'].includes(action) ||
      (action === 'auto' && run.state !== 'direct')
    )
      throw problem('Choose a valid edit action.');
    if (action === 'auto' && run.contextVersion !== this.ws.contextVersion(run.file)) {
      run.state = 'suggestion';
      run.reason = 'The attached folders changed. Review this edit before applying it.';
      this.journal.record(run, 'conflict');
      return { state: run.state };
    }
    const note = this.ws.note(run.file);
    const source = text ?? note.text;
    if ((text !== undefined || version !== undefined) && version !== note.version) {
      this.journal.record(run, 'conflict', { revision: note.version });
      throw problem('This file changed on disk. Your draft is still open.', 409);
    }
    if (typeof source !== 'string') throw problem('Choose a valid edit action.');
    let change = editFor(source, run.anchor, run.result.placement, run.result.markdown);
    if (action === 'cursor') {
      if (!Number.isInteger(cursor) || cursor < 0 || cursor > source.length)
        throw problem('Place the cursor in the note.');
      change = { from: cursor, to: cursor, insert: run.result.markdown };
    }
    if (!change) return this.resolve({ id, action: 'review' });
    const updated = source.slice(0, change.from) + change.insert + source.slice(change.to);
    run.state = 'applying';
    run.pendingEdit = { beforeVersion: note.version, afterHash: textHash(updated) };
    this.journal.record(run, action === 'auto' ? 'applying' : 'accepted', {
      revision: note.version,
    });
    let saved;
    try {
      saved = this.ws.save(run.file, note.version, updated);
    } catch (error) {
      this.finishInterruptedApply(run);
      throw error;
    }
    run.state = 'applied';
    delete run.pendingEdit;
    this.journal.record(run, 'applied', { revision: saved.version });
    return { ...saved, state: run.state, change };
  }
}
