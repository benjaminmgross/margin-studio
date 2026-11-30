# Install or update Margin Studio on a Mac

## First install

**Versioned source release.** Download the source ZIP and checksum from a project release. If desired, check the download in Terminal from its containing directory with `shasum -a 256 -c Margin-Studio-0.3.0-source.zip.sha256` (use the filename for your version). Expand the ZIP with Archive Utility. Install a current Node.js LTS with npm (22.13 or later). In Terminal, type `bash ` with a trailing space, drag **Install Margin Studio.command** from the expanded folder into Terminal, and press Return. Building locally downloads the pinned dependencies and installs the app in your **Home → Applications** folder. The first release was tested on Apple Silicon with macOS 15.7.3. [Node.js downloads](https://nodejs.org/en/download)

Open **Margin Studio** in Finder and drag its icon into the Dock if you like. File → Open Markdown File opens an existing note. To ask an agent for help, install the Codex CLI, run `codex login`, and choose **Sign in with ChatGPT** using your own account. The app can open, edit and save Markdown offline. Each Mac has its own notes, context grants, activity and account. [Codex CLI setup](https://developers.openai.com/codex/cli/)

**Signed installer.** When the release owner supplies a notarized DMG for your architecture, open it, drag **Margin Studio** to **Applications**, eject the disk image, then launch the app. If you previously used the source installer, drag the new copy into your **Home → Applications** folder and choose **Replace** so Finder keeps a single app registered. A Mac set up this way only needs Codex for agent work. A personal locally signed app is for the Mac where it was built.

## Update an installed copy

Wait for active agent tasks to finish, then choose **Margin Studio → Quit Margin Studio**. Install the next version using the same method and destination as the first. With a DMG, choose **Replace** in Finder. With a source release, expand the new version into a fresh folder and run the included installer. Check the version in **Margin Studio → About Margin Studio**. Keep your previous release archive for rollback. Notes stay at their chosen file locations. Workspace state lives in `~/Library/Application Support/Margin Studio/`. Preserve that folder when replacing or removing the app.

## Edit and release a new version

Work in the source directory. Run `npm ci` after first checkout or a lockfile change. Make your edits, run `npm test`, `npm run build`, and `npm run test:browser` (the browser suite uses installed Chrome). Before distributing a changed build, use `npm version patch --no-git-tag-version` or choose a minor/major increment. Run `npm run install:mac` to rebuild and replace your installed copy, then launch it. For a disposable packaged-app check, run `node test/desktop-smoke.mjs "$HOME/Applications/Margin Studio.app"`. Prefix that command with `MARGIN_LIVE_SESSION=1` to exercise a real signed-in agent turn.

Run `npm run release:source` to generate the versioned source ZIP and SHA-256 file in `out/releases/`. The archive contains buildable source, tests, the starter note, and this guide. A version tag on a reviewed commit runs the same checks in CI and publishes the verified archive and checksum to GitHub Releases.

For a team DMG, use an Apple Silicon signing Mac with Xcode command-line tools, a **Developer ID Application** identity and its private key, and notarization credentials configured in Keychain with `xcrun notarytool store-credentials`. Set `MARGIN_SIGN_IDENTITY` to the full certificate identity and `MARGIN_NOTARY_PROFILE` to the Keychain profile name. Run `npm ci` and `npm run release:team`. The command signs the app with the hardened runtime, notarizes and staples it, verifies Gatekeeper assessment, creates a signed DMG, and notarizes and staples the DMG before writing it and its checksum to `out/releases/`. Test the DMG on a second Mac before announcing the release. [Apple Developer ID](https://developer.apple.com/developer-id/)

## Move from the browser editor

Save open notes in their original browser first. Quit the previous standalone service if it predates the desktop release. Launch the desktop app. Existing files, folders, contexts and activities are available from its shared workspace. For unsaved browser-only drafts, choose **Help → Recover Browser Drafts**. Open that recovery page in the same browser profile and local address where you wrote the draft. Use **Save Markdown copy** and open that copy from the desktop app.

## Find a trace

Expand a task in **Activity** and choose **View trace**. Each new task links its own Codex turn to the local edit history. Removing a finished activity also removes its Margin journal. Codex manages its own session history. Journals live under `~/Library/Application Support/Margin Studio/traces/YYYY/MM/DD/`. The desktop app keeps up to 30 calendar days of content-free operational logs in `~/Library/Logs/Margin Studio/`. Use **Help → Open Diagnostic Logs** to find them.

## Automated checks and releases

Pull requests run `npm run verify:mac` on a clean Apple Silicon macOS runner. The job runs the domain tests, builds the app, drives the browser at desktop and phone widths, launches the packaged app with a temporary data directory, and builds the source archive. Fixtures cover saving a workspace on one note and applying it to another, typing during agent work, conflicts, traces and restart recovery. The check uses synthetic notes and offline agent responses. For a release candidate, a maintainer can additionally run `MARGIN_LIVE_SESSION=1 node test/desktop-smoke.mjs` locally using a signed-in account.

After the feature PR merges and the package version is bumped, a maintainer can tag the reviewed commit `vX.Y.Z`. The tag must match `package.json`. The release job verifies the commit is on the default branch and publishes the exact source archive and checksum from the passing macOS job. New distributable files belong in `scripts/source-files.json`. Local drafts, traces and personal configuration belong outside the source tree.

For signed DMGs, configure the GitHub environment `macos-signing` with required reviewers and restrict deployments to the default branch. Set environment secrets `DEVELOPER_ID_IDENTITY`, `DEVELOPER_ID_P12_BASE64`, `DEVELOPER_ID_PASSWORD`, `APPLE_NOTARY_KEY_BASE64`, `APPLE_NOTARY_KEY_ID` and `APPLE_NOTARY_ISSUER`. Dispatch **Sign macOS release** from the default branch with an existing published version tag. It uses a temporary Keychain on a hosted runner, validates the app and installer tickets, and attaches the DMG and checksum to that release. Install a release by replacing the app as described above.

If you used a prototype with a different macOS bundle identifier, quit it and move the old app bundle to a backup folder before the first open-source install. Keep the Application Support folder in place.
