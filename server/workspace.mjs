import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const starter = fileURLToPath(new URL('../starter/Writing with Margin.md', import.meta.url));
export const recentFileLimit = 50;
const markdown = /\.(md|markdown|mdown)$/i;
const readable =
  /\.(md|markdown|mdown|txt|rst|csv|tsv|json|ya?ml|toml|js|jsx|mjs|ts|tsx|py|rs|go|rb|java|css|html)$/i;
const skip = new Set([
  'node_modules',
  'dist',
  'build',
  '__pycache__',
  'coverage',
  'vendor',
  '.git',
  '.venv',
]);
const allowedName = (name) => !name.startsWith('.') && !skip.has(name);
const inside = (root, p) =>
  p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
const digest = (data) => createHash('sha256').update(data).digest('hex');
export function problem(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
function folder(input) {
  if (typeof input !== 'string' || !path.isAbsolute(input))
    throw problem('Enter the full path to a folder.');
  const dir = fs.realpathSync(input);
  if (!fs.statSync(dir).isDirectory()) throw problem('Choose a folder.');
  return dir;
}
function savedFolder(dir) {
  let current;
  try {
    current = folder(dir);
  } catch {
    throw problem('Folder unavailable: ' + dir + '. Restore it or attach its new location.');
  }
  if (current !== dir)
    throw problem('Folder moved: ' + dir + '. Attach its new location explicitly.');
  return current;
}
// This listing belongs to the user-facing picker. Browsing grants no editor or agent access.
export async function browseDirectory(input, includeFiles) {
  const directory = folder(input || os.homedir());
  const entries = [];
  for (const item of await fsp.readdir(directory, { withFileTypes: true })) {
    if (item.name.startsWith('.')) continue;
    const itemPath = path.join(directory, item.name);
    let type = item;
    if (item.isSymbolicLink()) {
      try {
        type = await fsp.stat(itemPath);
      } catch {
        continue;
      }
    }
    if (!type.isDirectory() && !(includeFiles && type.isFile() && markdown.test(item.name)))
      continue;
    entries.push({ name: item.name, path: itemPath, folder: type.isDirectory() });
  }
  entries.sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
  return { directory, parent: path.dirname(directory), entries };
}
function atomic(file, text, mode = 0o600) {
  const tmp = path.join(path.dirname(file), `.margin-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { mode, flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
function listed(entries) {
  return entries
    .filter(
      (d) => allowedName(d.name) && (d.isDirectory() || (d.isFile() && readable.test(d.name))),
    )
    .sort(
      (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name),
    );
}

// SQLite's process-owned lock also releases after a crash. No note data lives in this database.
export function acquireDataDirectory(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dataDir, 'instance.sqlite'));
  try {
    db.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    db.close();
    if (error.errcode === 5)
      throw problem('Another Margin Studio process is using this data directory.', 409);
    throw error;
  }
  return () => db.close();
}

function readSource(file) {
  const bytes = fs.readFileSync(file);
  const raw = bytes.toString('utf8');
  if (!Buffer.from(raw).equals(bytes)) throw problem('Save the file as UTF-8 before editing.');
  const bom = raw.startsWith('\ufeff') ? '\ufeff' : '';
  const body = raw.slice(bom.length);
  return { body, bom, text: body.replace(/\r\n?/g, '\n'), version: digest(bytes) };
}

function encodeSource(original, text) {
  const breaks = original.body.match(/\r\n|\r|\n/g) || [];
  const fallback = breaks[0] || '\n';
  if (breaks.every((b) => b === fallback)) return original.bom + text.replaceAll('\n', fallback);
  // Preserve original breaks before and after an edit, even when it adds or removes whole lines.
  const oldLines = original.text.split('\n');
  const lines = text.split('\n');
  let prefix = 0,
    suffix = 0;
  while (prefix < Math.min(oldLines.length, lines.length) && oldLines[prefix] === lines[prefix])
    prefix++;
  while (
    suffix < Math.min(oldLines.length, lines.length) - prefix &&
    oldLines[oldLines.length - 1 - suffix] === lines[lines.length - 1 - suffix]
  )
    suffix++;
  return (
    original.bom +
    lines
      .map((line, i) => {
        if (i === lines.length - 1) return line;
        const previousIndex =
          i >= lines.length - suffix - 1 ? i + oldLines.length - lines.length : i;
        return line + (breaks[previousIndex] || fallback);
      })
      .join('')
  );
}

function normalizePersistedPaths(data, dataDir, suppliedDir) {
  // Only migrate the original starter subtree. User-selected paths were already canonicalized.
  // A previously selected external folder replaced with a symlink must not gain new authority.
  const home = path.join(dataDir, 'Fieldnotes');
  const oldHome = data.roots.find(
    (root) =>
      path.basename(root) === 'Fieldnotes' &&
      (root === path.join(suppliedDir, 'Fieldnotes') ||
        (fs.existsSync(path.dirname(root)) && fs.realpathSync(path.dirname(root)) === dataDir)),
  );
  const migrate = (input) => {
    if (oldHome && typeof input === 'string' && inside(oldHome, input))
      return path.join(home, path.relative(oldHome, input));
    if (input === suppliedDir) return dataDir;
    return input;
  };
  data.roots = [...new Set(data.roots.map(migrate))];
  data.files = [...new Set((data.files || []).map(migrate))];
  data.active = migrate(data.active);
  const history = data.recentFiles ?? [data.active, ...data.files.toReversed()];
  data.recentFiles = [...new Set(history.filter(Boolean).map(migrate))].slice(0, recentFileLimit);
  data.contexts = Object.fromEntries(
    Object.entries(data.contexts).map(([k, dirs]) => [migrate(k), dirs.map(migrate)]),
  );
  data.sessions = Object.fromEntries(
    Object.entries(data.sessions).map(([k, v]) => [migrate(k), v]),
  );
  data.contextWorkspaces ??= [];
  for (const workspace of data.contextWorkspaces)
    workspace.folders = workspace.folders.map(migrate);
  data.contextVersions = Object.fromEntries(
    Object.entries(data.contextVersions || {}).map(([k, v]) => [migrate(k), v]),
  );
  for (const run of data.runs) run.file = migrate(run.file);
}

export class Workspace {
  constructor(dataDir) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.dataDir = fs.realpathSync(dataDir);
    this.stateFile = path.join(this.dataDir, 'studio.json');
    if (fs.existsSync(this.stateFile)) {
      this.data = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      normalizePersistedPaths(this.data, this.dataDir, dataDir);
      return;
    }
    const home = path.join(this.dataDir, 'Fieldnotes');
    fs.mkdirSync(home, { recursive: true });
    const initial = path.join(home, path.basename(starter));
    if (!fs.existsSync(initial)) fs.copyFileSync(starter, initial);
    this.data = {
      roots: [home],
      files: [],
      active: initial,
      recentFiles: [initial],
      contexts: {},
      sessions: {},
      contextVersions: {},
      contextWorkspaces: [],
      runs: [],
    };
    this.persist();
  }
  persist(next = this.data) {
    atomic(this.stateFile, JSON.stringify(next));
    this.data = next;
  }
  addRoot(dir) {
    const root = folder(dir);
    if (!this.data.roots.includes(root)) {
      this.data.roots.push(root);
      this.data.files = this.data.files.filter((file) => !inside(root, file));
      this.persist();
    }
    return root;
  }
  inOpenFolder(file) {
    return this.data.roots.some((root) => inside(root, file));
  }
  tree(dir) {
    const root = folder(dir);
    if (!this.inOpenFolder(root)) throw problem('Path is outside the open folders.', 403);
    return listed(fs.readdirSync(root, { withFileTypes: true }))
      .filter((x) => x.isDirectory() || markdown.test(x.name))
      .map((x) => ({ name: x.name, path: path.join(root, x.name), folder: x.isDirectory() }));
  }
  file(input, { selected = false, canonical = false } = {}) {
    if (typeof input !== 'string' || !path.isAbsolute(input))
      throw problem('Enter the full path to a Markdown file.');
    const file = fs.realpathSync(input);
    if (canonical && file !== input)
      throw problem('This file moved. Use Open file to select its current location.', 409);
    if (!selected && !this.inOpenFolder(file) && !this.data.files.includes(file))
      throw problem('Path is outside the open files and folders.', 403);
    const stat = fs.statSync(file);
    if (!markdown.test(file) || !stat.isFile()) throw problem('Choose a Markdown file.');
    if (stat.size > 4 * 1024 * 1024) throw problem('This editor supports notes up to 4 MiB.');
    return file;
  }
  note(input, options) {
    const file = this.file(input, options);
    const { text, version } = readSource(file);
    return { file, text, version, contexts: this.data.contexts[file] || [] };
  }
  save(input, version, text) {
    const file = this.file(input),
      note = readSource(file);
    if (note.version !== version)
      throw problem('This file changed on disk. Your draft is still open.', 409);
    if (typeof text !== 'string' || Buffer.byteLength(text) > 4 * 1024 * 1024)
      throw problem('A note must contain at most 4 MiB of Markdown.');
    if (text === note.text) return { version: note.version };
    const encoded = encodeSource(note, text);
    if (Buffer.byteLength(encoded) > 4 * 1024 * 1024)
      throw problem('A note must contain at most 4 MiB of Markdown.');
    atomic(file, encoded, fs.statSync(file).mode & 0o777);
    return { version: digest(encoded) };
  }
  setContexts(input, dirs) {
    const file = this.file(input);
    if (!Array.isArray(dirs)) throw problem('Choose folders for this note.');
    const previous = this.data.contexts[file] || [];
    const roots = [
      ...new Set(dirs.map((dir) => (previous.includes(dir) ? savedFolder(dir) : folder(dir)))),
    ];
    if (JSON.stringify(roots) === JSON.stringify(previous)) return previous;
    const sessions = { ...this.data.sessions };
    delete sessions[file];
    this.persist({
      ...this.data,
      sessions,
      contextVersions: { ...this.data.contextVersions, [file]: this.contextVersion(file) + 1 },
      contexts: { ...this.data.contexts, [file]: roots },
    });
    return roots;
  }
  saveContextWorkspace(input, name) {
    const file = this.file(input);
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.trim().length > 80 ||
      /[\x00-\x1f\x7f]/.test(name)
    )
      throw problem('Use a workspace name of 1 to 80 characters.');
    name = name.trim().normalize('NFC');
    if (this.data.contextWorkspaces.some((item) => item.name.toLowerCase() === name.toLowerCase()))
      throw problem('A workspace with that name already exists.', 409);
    const folders = (this.data.contexts[file] || []).map(savedFolder);
    if (!folders.length) throw problem('Attach at least one folder before saving a workspace.');
    const workspace = { id: randomUUID(), name, folders };
    this.persist({ ...this.data, contextWorkspaces: [...this.data.contextWorkspaces, workspace] });
    return workspace;
  }
  applyContextWorkspace(input, id) {
    const file = this.file(input);
    const workspace = this.data.contextWorkspaces.find((item) => item.id === id);
    if (!workspace) throw problem('This workspace is no longer available.', 404);
    return this.setContexts(file, [
      ...(this.data.contexts[file] || []),
      ...workspace.folders.map(savedFolder),
    ]);
  }
  deleteContextWorkspace(id) {
    this.persist({
      ...this.data,
      contextWorkspaces: this.data.contextWorkspaces.filter((item) => item.id !== id),
    });
    return { id };
  }
  reference(notePath, link, image = false) {
    const note = this.file(notePath);
    if (typeof link !== 'string' || !link || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(link))
      throw problem('Choose a local reference.');
    const target = decodeURIComponent(link.split('#')[0]),
      contexts = this.data.contexts[note] || [];
    const imageTypes = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.gif': 'image/gif',
      '.webp': 'image/webp',
      '.avif': 'image/avif',
    };
    const mime = imageTypes[path.extname(target).toLowerCase()];
    if (image ? !mime : !markdown.test(target)) throw problem('Unsupported file format.');
    const eligible = (candidate, roots) =>
      roots.some(
        (root) =>
          inside(root, candidate) &&
          path.relative(root, candidate).split(path.sep).every(allowedName),
      ) &&
      fs.existsSync(candidate) &&
      fs.realpathSync(candidate) === candidate &&
      fs.statSync(candidate).isFile();
    const local = path.resolve(path.dirname(note), target);
    const all = [...this.data.roots, ...contexts];
    const standalone = (file) =>
      this.data.files.includes(file) &&
      fs.existsSync(file) &&
      fs.realpathSync(file) === file &&
      fs.statSync(file).isFile();
    let files =
      eligible(local, all) || standalone(local)
        ? [local]
        : [
            ...new Set(
              contexts
                .map((root) => path.resolve(root, target))
                .filter((candidate) => eligible(candidate, contexts)),
            ),
          ];
    if (!files.length)
      throw problem('Source file not found in the note folder or its attached context.', 404);
    if (files.length > 1) {
      if (image) throw problem('Multiple images match this path.');
      return { kind: 'choices', files };
    }
    const file = files[0];
    if (fs.statSync(file).size > (image ? 16 : 4) * 1024 * 1024)
      throw problem('The referenced file is too large.');
    if (image) return { file, mime };
    if (eligible(file, this.data.roots) || standalone(file)) return { kind: 'note', file };
    return { kind: 'source', file, text: fs.readFileSync(file, 'utf8') };
  }
  contextVersion(file) {
    return this.data.contextVersions[file] || 0;
  }
  contextReader(dirs, { canonical = false } = {}) {
    const roots = dirs.map((dir) => {
      const real = folder(dir);
      if (canonical && real !== dir)
        throw problem('An attached context folder moved. Select its current location again.');
      return real;
    });
    return async (name, { root, path: relative = '', query, offset = 0 } = {}) => {
      const dir = roots.find((_, i) => root === `r${i + 1}`);
      if (
        !dir ||
        typeof relative !== 'string' ||
        path.isAbsolute(relative) ||
        relative.split(/[\\/]/).some((n) => n && n !== '.' && !allowedName(n))
      )
        throw problem('Path is outside the selected context.');
      const requested = path.resolve(dir, relative),
        real = await fsp.realpath(requested);
      if (!inside(dir, real) || real !== requested)
        throw problem('Link or path points outside the selected context.');
      const start = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
      if (name === 'list_files') {
        const entries = listed(await fsp.readdir(real, { withFileTypes: true }));
        return JSON.stringify({
          entries: entries
            .slice(start, start + 150)
            .map((d) => d.name + (d.isDirectory() ? '/' : '')),
          nextOffset: start + 150 < entries.length ? start + 150 : null,
        });
      }
      if (name === 'read_file') {
        const stat = await fsp.stat(real);
        if (!readable.test(real) || !stat.isFile() || stat.size > 4 * 1024 * 1024)
          throw problem('Choose a text file under 4 MiB.');
        const text = await fsp.readFile(real, 'utf8');
        return JSON.stringify({
          path: relative,
          text: text.slice(start, start + 12000),
          nextOffset: start + 12000 < text.length ? start + 12000 : null,
        });
      }
      if (name !== 'search_files' || typeof query !== 'string' || !query.trim())
        throw problem('Provide a search string.');
      const stack = [real],
        matches = [];
      let examined = 0,
        visited = 0;
      while (stack.length) {
        const current = stack.pop();
        for (const entry of listed(await fsp.readdir(current, { withFileTypes: true }))) {
          const full = path.join(current, entry.name);
          if (entry.isDirectory()) {
            stack.push(full);
            continue;
          }
          if (visited++ < start) continue;
          if (examined++ >= 400 || matches.length >= 30)
            return JSON.stringify({ matches, nextOffset: visited - 1 });
          const stat = await fsp.stat(full);
          if (stat.size > 512000) continue;
          const lines = (await fsp.readFile(full, 'utf8')).split('\n');
          const idx = lines.findIndex((l) => l.toLowerCase().includes(query.toLowerCase()));
          if (idx >= 0)
            matches.push({
              path: path.relative(dir, full),
              line: idx + 1,
              excerpt: lines[idx].slice(0, 240),
            });
        }
      }
      return JSON.stringify({ matches, nextOffset: null });
    };
  }
}
