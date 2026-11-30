# Margin Studio

Margin Studio opens local Markdown files in a live-preview editor. The notebook pane has the folder tree and document outline. The far-left activity pane records inline requests, tool activity, and child agents reported by Codex, with their status and time. Click a request’s filename to return to the passage.

## Mac desktop app

Use `npm ci` and `npm run install:mac` to install **Margin Studio.app** in your Applications folder. Expand an activity and choose **View trace** to see its Codex turn and whether its edit was applied. The [team install and update guide](TEAM-INSTALL.md) covers Finder launch, browser draft recovery, rebuilding after source changes, versioned source releases, and signed team DMGs.

## Run in a browser

Use Node.js 22.13 or later and a recent Codex CLI. This version was tested with Codex 0.169.1 on macOS. Run `codex login` and choose **Sign in with ChatGPT** if needed. The app checks the account before starting a turn. Access and usage follow your ChatGPT plan. The note text, selected passage and source excerpts that Codex retrieves are processed by the signed-in service.

```sh
npm ci
npm run build
npm start
```

Open [Margin Studio](http://127.0.0.1:4317). A writable starter note appears on first launch. In **Notebook → Files**, choose **Open file** for an individual Markdown note or **Open folder** for a folder tree. An individually opened file stays in the Notebook across restarts. Press **⌘O** (**Ctrl+O** elsewhere) to open the file dialog. Refresh the tree after adding files in Finder. This build supports UTF-8 Markdown files up to 4 MiB.

Each desktop sidebar has a **Collapse** control at the bottom. Use its rail icon to expand it again. Margin Studio remembers each sidebar independently in your browser. **Files**, **On this page**, and individual activity entries also expand and collapse. On small screens, the toolbar opens the sidebars as drawers.

## Work in a note

1. Click **Context** and attach the folders this note needs. Select a project wiki or several separate folders. To reuse them, choose **Save attached folders as workspace** and give the set a name. On another note, choose **Context → Context workspaces → Add**. Each note keeps its own copy of the folder list. The agent can list, search, and read supported text files under those roots on demand. Removing a folder revokes further reads. Changing the attached folders starts fresh conversation history for future requests.
2. Click a rendered paragraph, heading, or table cell and write in place. Select a passage and type `@` or press **⌘⇧K** on macOS (**Ctrl+Shift+K** elsewhere). The selected words stay highlighted while you write the instruction. **Enter** sends, **Shift+Enter** adds a line, and **Escape** cancels. Paste text containing a literal `@` to keep it as Markdown.
3. Continue writing or switch notes. Requests in the same note run in order and resume the same Codex conversation. Different notes can work concurrently. A collapsed activity tile shows a five- to ten-word task title. Expand it to see the full request and session activity.
4. Review a suggestion where you asked for it. **Accept insertion**, **Accept replacement**, and **Dismiss** act on that specific request. An explicit instruction such as “replace this paragraph” lets the agent apply the change directly. If the target changes, use the review card and choose an insertion point. Direct edits are reconciled when the studio is open; pending results survive a browser refresh.

Files autosave in place. A version conflict preserves the local draft and offers **Download draft & reload**. Only a local browser connecting to the loopback service can use the UI. Folder attachments and run status are stored in `~/Library/Application Support/Margin Studio` on macOS or `~/.local/share/Margin Studio` elsewhere. Codex manages its own credentials and session storage. In the file and folder dialogs, double-click a folder, select it and press **⌘O** (**Ctrl+O** elsewhere), or use **Enter folder** to browse its contents. **Attach folder** adds the selected folder to the note’s agent context. You can also paste a full path.

Set `MARGIN_DATA_DIR` to choose another local data folder, `MARGIN_PORT` for a different port, or `MARGIN_CODEX_BIN` for an alternate Codex executable. Stop the server with Ctrl+C. Restart from this directory with `npm start`.

## Verification

```sh
npm test
npm run build
npm run test:browser
MARGIN_LIVE_SESSION=1 node --test test/session.test.mjs
```

The browser suite uses installed Chrome by default and disposable notes. The opt-in live check uses the signed-in Codex subscription with synthetic evidence. Offline checks use controlled session results to test editing, context, concurrency and conflict behavior.
