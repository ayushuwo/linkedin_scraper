# Setup

This project has two halves that run independently:

1. **The Chrome extension** (`extension/`) — scrapes the open LinkedIn job posting and lets you drag your resume/cover letter into LinkedIn's upload field.
2. **The cover letter server** (`server/cover_letter_server.py`) — a small local HTTP server the extension talks to on `127.0.0.1:5877`. It builds the Gemini prompt, calls the API, and writes the rewritten cover letter back into the `.docx`/`.pdf` files. It only runs on your own machine and is never published anywhere.

You need both running to use "Optimize Cover Letter." The "Copy API Prompt" button only needs the server (it never calls Gemini).

## 0. Add your own resume and cover letter

These are personal files and aren't included in this repo. Create them yourself under `extension/`:

```
extension/
├── Resume/
│   ├── <Your Name>.pdf
│   └── <Your Name>.docx
└── Cover Letter/
    ├── _base/
    │   └── <Your Name> Cover Letter (Base).docx   # the template the server rewrites from
    ├── <Your Name> Cover Letter.docx               # kept up to date by the server
    └── <Your Name> Cover Letter.pdf
```

If you want "Optimize Cover Letter" to work, also add a `Career Reference.md` at the project root with the facts/stories the model should draw from — see the prompt in `server/cover_letter_server.py` for exactly how it's used. Update the filenames the extension expects in `extension/sidepanel.js` (`ATTACHMENTS`) and the server (`server/cover_letter_server.py`) to match your own file names.

## 1. Load the Chrome extension

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select this project's `extension/` folder (the one containing `manifest.json`).
4. Click the extension's icon in the toolbar, or open a LinkedIn job posting — the side panel opens automatically and starts scraping.

Reload the extension from `chrome://extensions` any time you change a file under `extension/`.

## 2. Set up the cover letter server

Requires Python 3.9+.

```bash
cd server
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

Copy the example env file and add your own Gemini API key:

```bash
cp .env.example .env
```

Then open `server/.env` and set:

```
GEMINI_API_KEY=your-key-here
```

Get a key from [Google AI Studio](https://aistudio.google.com/apikey) if you don't have one.

## 3. Run the server

```bash
cd server
source .venv/bin/activate
python cover_letter_server.py
```

Leave this running in a terminal while you use the extension. It logs what it's doing and prints the paths it's using:

```
Cover letter server listening on http://127.0.0.1:5877
Active cover letter: .../extension/Cover Letter/<Your Name> Cover Letter.docx
Base template:       .../extension/Cover Letter/_base/<Your Name> Cover Letter (Base).docx
History (max 5):     .../extension/Cover Letter/history
```

Stop it with `Ctrl+C`. If port 5877 is already in use, find and stop whatever's holding it:

```bash
lsof -ti :5877 | xargs kill
```

## 4. Using it

With both the extension and server running:

- **Scrape This Job** — reads the open LinkedIn posting into the text box.
- **Optimize Cover Letter** — sends the scraped posting (plus your base cover letter and career reference) to Gemini, rewrites your active cover letter `.docx` and `.pdf`, and keeps the last 5 versions in `extension/Cover Letter/history/`.
- **Copy API Prompt** — builds the exact same prompt but copies it to your clipboard instead of calling Gemini, so you can paste it into a local model (Ollama, LM Studio, etc.) if you'd rather not use the API.
- Hover any resume/cover-letter chip to preview it before dragging it into LinkedIn's upload field; click "Open in new tab" to read it full-size.
- **The first time you use each chip**, click it once (it shows a dashed border) and pick the matching file from the `extension/Resume/` or `extension/Cover Letter/` folder in the file dialog that opens. This links the chip to the real file on disk, which is what makes it actually attach when dropped onto LinkedIn — see "Dragging a chip does nothing" below for why. You only need to do this once per file; Chrome may ask you to reconfirm access (one click, no re-picking) after it restarts.

## Troubleshooting

- **Dragging a chip onto LinkedIn's upload field does nothing** — some upload widgets check `DataTransferItem.webkitGetAsEntry()` before accepting a dropped file, and that's always `null` for an in-memory file built from a fetched Blob rather than a real file on disk, so the drop is silently ignored even though the drag itself looks fine (confirmed against Google Drive's uploader, which behaves the same way). Click the chip once to link it to the real file on disk (see above) — once linked, it drags out exactly like dragging the file out of Finder. If a chip still won't attach after linking, click the ⬇ button to download it and drag it from your Downloads folder instead.
- **A chip's dashed border won't go away after you pick the file** — Chrome may have denied the read permission; click the chip again to retry, or check for a permission prompt it's waiting on.
- **"Can't reach the local cover letter server"** — the server isn't running, or isn't listening on port 5877. Re-run step 3.
- **`GEMINI_API_KEY is not set`** — check `server/.env` has a real key, not a blank value, and that you ran the server from inside the activated venv.
- **Extension doesn't scrape anything** — reload the extension in `chrome://extensions` and reload the LinkedIn tab; LinkedIn's layout changes occasionally and `extension/sidepanel.js` may need its selectors updated.
