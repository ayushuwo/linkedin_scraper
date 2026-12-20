# LinkedIn Job Scraper

A Chrome extension that scrapes the LinkedIn job posting you're viewing into a clean, copyable summary, and a local server that uses Gemini to rewrite your cover letter to match it — all without leaving the side panel.

## How it works

- **Scrape** — open any LinkedIn job posting; the side panel reads the title, company, and description automatically as you browse.
- **Attach** — drag your resume or cover letter straight from the side panel onto LinkedIn's upload field.
- **Optimize** — one click sends the posting to Gemini along with your base cover letter and career reference, and writes back a tailored `.docx`/`.pdf`, keeping the last 5 versions as history.
- **Or go manual** — "Copy API Prompt" builds the same prompt and copies it to your clipboard, for pasting into a local model instead of calling Gemini.

Everything but the Gemini API call itself runs on your own machine; nothing is published or sent anywhere else.

## Project structure

```
.
├── extension/          Chrome extension (manifest, side panel UI, background worker)
├── server/             Local HTTP server that talks to Gemini and rewrites the cover letter
├── docs/
│   └── SETUP.md         Full setup and troubleshooting guide
└── LICENSE
```

## Quick start

See [docs/SETUP.md](docs/SETUP.md) for full setup, including adding your own resume/cover letter and Gemini API key, loading the extension, and running the server.

```bash
# Server
cd server
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env   # then add your GEMINI_API_KEY
python cover_letter_server.py
```

Then load `extension/` as an unpacked extension in `chrome://extensions` (Developer mode → Load unpacked).

## Requirements

- Chrome (for the extension)
- Python 3.9+ (for the server)
- A [Gemini API key](https://aistudio.google.com/apikey)

## License

MIT — see [LICENSE](LICENSE).
