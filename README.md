# Logogogram

A local-first RSVP reader for PDFs, Markdown, DOCX, and text files. It keeps the
document visible while the RSVP word field advances, so the current word stays
anchored to a live page highlight and a progress map.

Logogogram is a standalone desktop app (Tauri 2). The frontend is React + Vite,
the shell is a tiny Rust binary that exposes file-system reads and a folder
watcher to the webview.

## Run

```sh
npm install
npm run tauri:dev
```

The first run compiles the Rust shell (~1 minute). After that, `tauri:dev` is
fast — the React side hot-reloads as usual.

## Build

```sh
npm run tauri:build
```

Produces a `.app` bundle and `.dmg` in `src-tauri/target/release/bundle/`.
The binary is unsigned, so first launch needs a right-click → Open to clear
Gatekeeper.

## Use

- **Add Folder** picks a folder that is remembered across launches. Reads only;
  the app never writes to your folders.
- The folder is watched: edits to documents on disk reload the open document
  while preserving your reading position. New files appear in the tree without
  a manual refresh.
- The 🎯 button rescans on demand if you want it.
- Click a word to start there. Drag across words on the page to set a read
  range.
- RSVP speed, sentence pause, field size, page zoom, colors, context, follow
  mode, reading position, and bookmarks are saved locally.
