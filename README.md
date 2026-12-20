# Nevernote

A local-first macOS notebook built with Rust, Tao, Wry and SQLite. It includes a rich text editor, full-text and tag search, Markdown import, embedded attachments, offline Mermaid diagrams and optional sync.

## Build on macOS

Install Rust with Cargo, Node.js with npm, and Xcode Command Line Tools. Run these commands from the repository root.

```sh
npm ci
npm run build
sh package-macos.sh
open dist/Nevernote.app
```

Run `npm run build` before compiling Rust or testing after frontend changes. The Rust binary embeds the generated `src/bundle.js`.

## Tests

```sh
cargo test
node smoke.cjs
```

The UI tests use Playwright with locally installed Google Chrome.

## Local data

The default SQLite file is `~/.nevernote/nevernote.db`. Notes, images and attachments are stored together. Local databases and backups are unencrypted. Use **File → Back Up Database** to export a copy. **File → Open Database** edits the selected file directly.

See [Lambda sync setup](lambda/README.md) for optional remote storage.
