# Nevernote

A local-first notebook for macOS and Windows built with Rust, Tao, Wry and SQLite. It includes a rich text editor, full-text and tag search, Markdown import, offline drawing with Excalidraw, Mermaid diagrams, PDF and TXT attachment previews, and optional sync.

Open **Help → Documentation** for the offline user guide.

![Nevernote in the Frost theme showing a Kyoto photo walk with a hand-drawn Excalidraw route, PDF and TXT attachments, a Mermaid photo import flowchart and syntax-highlighted Python code](assets/Nevernote-intro.png)

## Editor menus

On macOS, use the system menu bar. On Windows, use the menus at the top of the window. Focus the note body to enable **Format** and **Insert**.

- **Format** applies text styles, headings, font sizes, colors and lists. Clear Formatting removes inline styles from the selection.
- **Insert** adds links, tables, images, checkboxes, code blocks, Excalidraw drawings, Mermaid diagrams and horizontal rules.
- **View** opens the overview and searches, toggles the sidebar or formatting bar, and switches full screen on or off. The formatting bar setting applies to the current window while it is open.

Set **Maximum code lines** in **Settings → Editor** (default 20). Double-click a code block to override the limit. Leave **Max lines** blank to inherit the global setting or enter 0 to show all lines. The expand button shows the hidden line count. Copy always includes the full block.

## Editor shortcuts

In the note body, use Command on macOS or Ctrl on Windows with the keys below. Formatting applies to the selection or to the next text you type.

| Format | Additional keys |
| --- | --- |
| Bold, italic, underline | B, I, U |
| Strikethrough | Shift + X |
| Clear formatting | Shift + `\` |
| Insert, edit or remove a web link | K |
| Numbered or bulleted list | Shift + 7 or Shift + 8 |
| Body or heading 1–3 | Option + 0–3 on macOS, Alt + 0–3 on Windows |

Command-click a web link (Ctrl-click on Windows) to open it in your browser. Command+Shift+F or Ctrl+Shift+F focuses note search anywhere in the main window.

## Build on macOS

Install Rust with Cargo, Node.js with npm, and Xcode Command Line Tools. Run these commands from the repository root.

```sh
npm ci
npm run build
sh package-macos.sh
open dist/Nevernote.app
```

Run `npm run build` before compiling Rust or testing after frontend changes. The Rust binary embeds the generated `src/bundle.js`.

## Windows x64 portable edition

Extract the entire ZIP into a writable folder, then run `Nevernote.exe`. No Nevernote installer is needed. This build uses the [Microsoft Edge WebView2 Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). Install the x64 runtime first if Windows does not already have it.

Notes and settings live under `%USERPROFILE%\.nevernote`, outside the extracted folder. Use **File → Backup → Back Up Now** before moving data between computers. **Settings → Sync** also supports restoring an encrypted S3 vault. Use Ctrl+N for a new note, Ctrl+Shift+F to search, Ctrl+F to find in a note, Ctrl+Shift+I to import Markdown and Ctrl+, to open Settings.

To build from source, use PowerShell 7, Rust stable for x86_64-pc-windows-msvc, Visual Studio C++ Build Tools with the Windows SDK, Node.js 24, Perl, CMake and NASM. Run `./package-windows.ps1` from the repository root. It creates the executable, ZIP and SHA-256 checksum in the build and distribution directories. SQLCipher links to bundled OpenSSL. Optional external code formatters are not included.

## Updates

Choose **Nevernote → About Nevernote → Check for Updates…** on macOS or **File → Check for Updates…** on Windows to query the latest stable GitHub release. Choose **Update and Restart** to install a newer stable version on Apple Silicon or Windows x64. Nevernote downloads the matching ZIP, checks its SHA-256 digest against the GitHub release metadata and stages it beside the app. This relies on GitHub and HTTPS for authenticity. The digest is not an independent publisher signature.

Run the packaged application from a writable folder. Finish editing in open dialogs and wait for saves, sync and backups to complete. The updater replaces the macOS bundle or portable Windows executable and reopens Nevernote. Notes and settings stay in their existing location. Encrypted databases require the master password again. A release republished with the same version number requires a manual download.

## Working with notes

- Open **Trash** at the bottom of the sidebar to restore a note with its attachments, delete it permanently, or empty the trash. Items stay until you remove them. These changes sync to S3. Earlier backups and historical S3 objects may still contain deleted data.
- Double-click a note to open it separately. The main window and individual note windows remember their positions and sizes locally in `~/.nevernote/windows.json`.
- Choose **File → Export…** (Cmd+Shift+E on macOS, Ctrl+Shift+E on Windows). Export the current note, the current search results in sidebar order, or all active notes directly into the selected folder. Titles become filenames, with duplicates numbered as `Title (2)`, `Title (3)`, and so on. Choose Markdown, HTML or PDF. Click **Choose folder…**, review the destination, then click **Export** to write files. HTML embeds images. PDF uses an installed Chrome or Edge browser locally and prints one document per note. Attachments are saved alongside documents in matching asset folders. All exports are **unencrypted**. Use a database backup to preserve all rich formatting.
- Click the sync indicator next to Trash to see the last successful sync, next scheduled sync and number of locally changed notes, including deletions. Remote changes are discovered during sync.
- Type `/` at the start of a line or after whitespace. Try `/h2`, `/code`, `/table`, `/flowchart` or `/todo`. Use the arrow keys and Enter to choose, or Escape to dismiss.
- Use the checkbox toolbar button or `/todo` for a checklist. Enter continues the list. Press Enter on an empty item to finish.

## Tests

```sh
cargo test
node smoke.cjs
```

The UI tests use Playwright with locally installed Google Chrome.

## Local data

The default SQLite file is `~/.nevernote/nevernote.db`. Notes, images and attachments are stored together. New databases start unencrypted. **File → Open Database** edits a selected database directly.

### Local automatic backups

Open **File → Backup** to choose a destination and hourly, daily, weekly or monthly backups. Each database has its own local settings. Automatic backups are off by default. When enabled, they run daily by default under `~/.nevernote/backups/`. You can choose a Synology Drive folder. Previously saved files stay in the old folder.

Nevernote checks for a due backup after opening or unlocking the database and every minute while running. The schedule uses local calendar periods. Each scheduled or manual backup creates a full copy, even if the database is empty or unchanged. Imports do not trigger backups. **Back Up Now** creates a copy even if automatic backups are off or the database has not changed.

After a successful backup, keep the latest 7 copies, plus the newest copy from each of the last 4 represented weeks and 6 represented months. A single file can satisfy several rules. Set Weekly and Monthly to zero for a fixed limit. Only tracked copies in the current destination are rotated.

Copies include attachments and Trash. Encrypted databases produce portable `.nnbak` files, while plaintext databases produce unencrypted `.db` files. Enable **Unencrypted backups (.db)** to write a readable SQLite copy even from an unlocked encrypted database. This setting applies to automatic backups and Back Up Now. Anyone with the file can read it. Changing the setting leaves existing copies unchanged. To restore, use **File → Open Database…**. Make a working copy of a plaintext backup first, since opening a `.db` edits that file directly.

### Encryption and recovery

1. Open **Settings → Security → Enable encryption**. Choose a unique master password of at least 12 characters. Save the one-time recovery key separately, preferably offline. Anyone with that key and a backup can read the notes.
2. Confirm the key is saved. Nevernote verifies the SQLCipher copy, saves an encrypted safety backup beside the database and replaces the active file. Earlier plaintext backups, old `notes.json` files and system snapshots are unaffected. This operation does not securely erase old disk blocks.
3. Enter the master password each time you open an encrypted database. Quit to close the unlocked session. Existing automatic unlock settings are ignored. Old Keychain items are left untouched.
4. Keep the database and its matching `.db.nnkeys` together. With **Unencrypted backups** off, use **File → Backup → Back Up Now** for a single encrypted `.nnbak` containing both. Opening a backup extracts a new encrypted working copy beside it. Keep the backup and its password or recovery key. Losing the keyring makes the local database unusable even with the password.

Choose **Use recovery key** at unlock to set a new password. Argon2id derives a password wrapping key with 64 MiB, three passes and four lanes. Password and recovery slots independently wrap a random vault secret with AES-256-GCM. Changing a password updates the wrapper, leaving the vault secret and recovery key unchanged. Sync after changing it. Older backups and previous S3 versions still accept their original passwords. Password changes cannot revoke a leaked vault secret or an old keyring.

Older user databases remain in `~/.nevernote/workspaces/<id>/nevernote.db`. Use **File → Open Database** to open another file. Local non-secret sync settings live in `~/.nevernote/sync.json`.

### Encrypted sync with AWS S3 or Cloudflare R2

Choose **Settings → Sync → Storage provider**. Nevernote remembers each provider’s settings separately and syncs with one destination at a time. Existing installations default to AWS S3.

#### Cloudflare R2

1. Create a private R2 bucket and an [R2 API token](https://developers.cloudflare.com/r2/api/s3/tokens/) with **Object Read & Write** limited to that bucket.
2. Select **Cloudflare R2**. Enter the Cloudflare **Account ID**, an **R2 Path** such as `r2://team-notes/alex`, and the token’s **Access Key ID** and **Secret Access Key**. The app uses the default account endpoint and region `auto`. Jurisdiction-specific endpoints are not supported.
3. Click **Test Connection**. To upload an existing library, enable local encryption and choose **Sync now**. To download an existing vault on another computer, choose **Restore from R2…** and enter the original master password or recovery key.
4. Optionally enable **Auto sync**. Saved R2 keys are encrypted locally and scoped to the vault, account and bucket.

Before switching providers, sync your latest changes. Use an empty destination for the first upload and run **Sync now**. The old remote copy stays in place. Each destination has its own conflict history. Switch all devices to the same destination to keep them in sync.

#### AWS S3

Nevernote connects directly to S3 with the AWS SDK for Rust. No AWS CLI installation is required for S3. Use a private bucket. Grant GetObject and PutObject under the chosen prefix and ListBucket for connection tests and missing-object detection. Enable bucket versioning for recovery. Keep independent backups.

- On the first Mac, enable encryption. In **Settings → Sync** enter **S3 Path**, for example `s3://team-notes/nevernote/v1/alex`. Choose an authentication method. Nevernote detects the bucket region using HeadBucket before testing, syncing or restoring. **Sync now** uses that exact prefix. No user or database name is appended. A bucket without a folder targets its root. Use a dedicated prefix per vault. Older separate fields are combined into one path. Check it before syncing.
- Choose **AWS profile** or **Access keys**. Named profiles use shared AWS credentials and config files. Profiles requiring an external credential process are unsupported. SSO requires an active session.
- **Save encrypted keys** protects both AWS keys in a local AES-256-GCM file under `~/.nevernote/credentials/` with the unlocked vault secret. The file is scoped to the vault and bucket. Existing files retain their original region namespace. Complete keys are also saved when closing Settings or syncing an encrypted database. **Saved keys · Encrypted file** reuses them without displaying them. Re-enter AWS credentials once after upgrading from Keychain storage. Plaintext databases can test or restore using temporary credentials. Backups contain no AWS credentials.

#### Connection tests, restore and automatic sync

- **Test Connection** uses the current fields without syncing notes or saving credentials. It lists the prefix, conditionally writes a random 32-byte object, checks the downloaded bytes and attempts cleanup. Grant DeleteObject or DeleteObjectVersion on `.nevernote-test-*` in that folder for cleanup. A cleanup warning includes the leftover key. Permissions on individual sync objects can differ.
- On another computer, start with an empty, unencrypted database and choose **Restore from S3** before enabling encryption. Use the same master password or recovery key. The restored local database is encrypted automatically. If the current database is already encrypted or contains notes, Restore from S3 asks for confirmation and opens a separate encrypted database after download. The previous file remains intact. Use File → Open Default Database to return to the default file or File → Open Database… for another file. Use Sync now for routine updates.
- **Auto sync** is off by default. Select 1, 5, 10, 15, 30 or 60 minutes in **Settings → Sync**. First complete **Sync now** with the intended destination and authentication settings. Automatic sync runs once per interval while the database is unlocked and Nevernote is running. Changing the destination pauses automatic sync until a successful manual sync. A single timer serves all open windows. Progress counts changed notes, including the time spent transferring their attachments.
- Each successful sync records per-note digests in the encrypted database. A one-sided change propagates even with clock skew. When both devices changed a note, the remote revision keeps the original ID and the local version becomes a separate **(Conflict copy)** note. Concurrent deletion and editing keep the original deleted and preserve the edited text in a copy. The first sync after upgrading also preserves both versions when no common baseline exists. Edits made during transfer are left for the next sync. A concurrent manifest update triggers one automatic retry.
- Notes, attachments and the index are encrypted locally before transfer. The storage provider sees random object names, sizes, timing, a vault identifier and wrapped keys. Authenticated encryption detects modification but cannot prevent deletion or replay of older versions. Superseded objects remain in remote storage. Do not expire objects based on age alone.
- Encrypted folder sync is available only for unencrypted local databases.
