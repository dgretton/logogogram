# Logogogram

Logogogram is a small desktop app for reading documents with RSVP: one word is
shown at a time, while the original document stays visible next to it.

It works with PDFs, Markdown, DOCX, and plain text files. Everything runs locally
on your computer; the app reads files from folders you choose and remembers your
reading position, bookmarks, colors, and speed settings.

## What You Can Do With It

- Open a folder of documents and browse them in the app.
- Read with an RSVP word display while still seeing the source document.
- Click a word in the document to jump the RSVP reader to that spot.
- Highlight a range of words to read only that part.
- Adjust reading speed, zoom, colors, context, and follow mode.
- Keep your place between launches.

## Quick Start

These steps are for trying the app from the GitHub repo.

### 1. Install the basics

You will need:

- Node.js: <https://nodejs.org/>
- Rust: <https://www.rust-lang.org/tools/install>

On a Mac, you may also need Apple's command line tools:

```sh
xcode-select --install
```

If you already use Node and Rust, you can skip this step.

### 2. Download the project

If you use Git:

```sh
git clone https://github.com/dgretton/logogogram.git
cd logogogram
```

Or download the ZIP from GitHub, unzip it, and open the folder in Terminal.

### 3. Install the app dependencies

```sh
npm install
```

### 4. Run the app

```sh
npm run tauri:dev
```

The first launch can take a minute or two because Rust has to compile the desktop
shell. After that, it should start much faster.

## Using the App

1. Click **Add Folder** and choose a folder with documents in it.
2. Pick a document from the file list.
3. Press play to start RSVP reading.
4. Change speed, zoom, colors, or context until it feels comfortable.

The app only reads from the folders you choose. It does not edit your documents.

## Building a Mac App

To make a regular app bundle:

```sh
npm run tauri:build
```

When it finishes, the built app will be under:

```text
src-tauri/target/release/bundle/
```

Because the app is not code-signed yet, macOS may warn you the first time you
open it. Right-click the app and choose **Open** to approve it.

## Troubleshooting

If `npm` is not found, install Node.js and open a new Terminal window.

If `cargo` or `rustc` is not found, install Rust and open a new Terminal window.

If the first run is slow, that is normal. Rust is compiling the desktop shell.

If the app window opens but looks broken, stop the command with `Control-C`, then
try:

```sh
npm install
npm run tauri:dev
```

## For Developers

The app is built with:

- React + Vite for the interface
- Tauri 2 for the desktop shell
- Rust for local file access and folder watching

Useful commands:

```sh
npm run dev          # web frontend only
npm run build        # type-check and build the frontend
npm run tauri:dev    # run the desktop app in development
npm run tauri:build  # build the desktop app
```
