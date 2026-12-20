"""
Local HTTP bridge between the LinkedIn Job Scraper Chrome extension and this
Gemini-powered cover letter rewriter.

The extension's side panel runs in Chrome's sandbox and cannot touch the local
filesystem or the Gemini API's auth header directly, so this script does the
actual work: build the prompt, call the Interactions API, write the new
cover letter into the existing .docx template, and keep a rotating history of
the 5 most recent versions.

Run it with:
    cd server && source .venv/bin/activate && python cover_letter_server.py

Then click "Optimize Cover Letter" in the side panel while it's running.
"""

import copy
import json
import os
import re
import time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import requests
from docx import Document
from docx.shared import Pt
from dotenv import load_dotenv
from reportlab.lib.pagesizes import LETTER
from reportlab.lib.units import inch
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer
from reportlab.lib.styles import ParagraphStyle

load_dotenv()

HOST = "127.0.0.1"
PORT = 5877

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_DIR = SCRIPT_DIR.parent
EXTENSION_DIR = PROJECT_DIR / "extension"
COVER_LETTER_DIR = EXTENSION_DIR / "Cover Letter"
BASE_DOCX = COVER_LETTER_DIR / "_base" / "Ayush Sharma Cover Letter (Base).docx"
ACTIVE_DOCX = COVER_LETTER_DIR / "Ayush Sharma Cover Letter.docx"
ACTIVE_PDF = COVER_LETTER_DIR / "Ayush Sharma Cover Letter.pdf"
HISTORY_DIR = COVER_LETTER_DIR / "history"
CAREER_REFERENCE_MD = PROJECT_DIR / "Ayush Sharma Career Reference.md"

API_KEY = os.environ.get("GEMINI_API_KEY")
INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions"
MODEL_ATTEMPTS = [
    ("gemini-4-hydrogen", 2, 45),
    ("gemini-3.5-flash-lite", 1, 45),
]
MAX_HISTORY = 5

FONT_NAME = "Calibri"
FONT_SIZE = Pt(11)

PROMPT_TEMPLATE = """You are a professional cover-letter writer helping a candidate tailor their cover letter to a specific job posting.

Use the <career reference.md> below as your source of truth for facts, numbers, and stories, and select the 2-3 most relevant stories or metrics for this specific posting. Follow its confidentiality rules exactly: never use the internal project names it lists, always substitute the public-safe phrasing it gives instead, state vulnerability or defect figures as percentages only (never absolute counts), and never name customers, partners, or internal people.

Rewrite the <cover letter text> below so it speaks directly to the <job posting>: mirror the role's key requirements and responsibilities where genuinely true, and lead with the strongest, most relevant stories from the career reference. Keep the same professional, confident tone as the original letter. Do not invent experience, skills, titles, employers, or accomplishments that are not supported by the career reference, and do not pad with generic filler a hiring manager has read a thousand times.

The greeting "Dear Hiring Team," is already in place in the template; do not repeat it anywhere in your response.

Respond in exactly this format and nothing else, no preamble, no markdown, no commentary before or after it:

RE: <a concise line naming the role/position from the job posting, 3-8 words>
===
<body paragraph 1>
===
<body paragraph 2>
===
<body paragraph 3>
===
<optional additional body paragraph(s), one per "===" block; use 3-5 body paragraphs total, whichever best fits this role>
===
<final paragraph: thank the reader and invite next steps>

Each paragraph should be 2-5 sentences. The whole letter should read naturally in one sitting, roughly 280-420 words total, and must be ready to send as-is with no placeholders, brackets, or bracketed instructions left in it.

<job posting>
{job_posting}
</job posting>

<cover letter text>
{cover_letter_text}
</cover letter text>

<career reference.md>
{career_reference}
</career reference.md>
"""


class OptimizeError(Exception):
    pass


def read_base_cover_letter_text():
    doc = Document(str(BASE_DOCX))
    return "\n".join(p.text for p in doc.paragraphs if p.text.strip())


def call_gemini(prompt):
    last_error = None
    for model, attempts, timeout in MODEL_ATTEMPTS:
        for attempt in range(1, attempts + 1):
            try:
                resp = requests.post(
                    INTERACTIONS_URL,
                    headers={
                        "x-goog-api-key": API_KEY,
                        "Content-Type": "application/json",
                        "Api-Revision": "2026-05-20",
                    },
                    json={"model": model, "input": prompt},
                    timeout=timeout,
                )
                if resp.status_code == 503:
                    last_error = f"{model} overloaded (503)"
                    time.sleep(2)
                    continue
                resp.raise_for_status()
                data = resp.json()
                text = next(
                    (
                        part["text"]
                        for step in data.get("steps", [])
                        if step.get("type") == "model_output"
                        for part in step.get("content", [])
                        if part.get("type") == "text"
                    ),
                    None,
                )
                if text:
                    return text, model
                last_error = f"{model} returned no text"
            except requests.exceptions.RequestException as exc:
                last_error = f"{model} attempt {attempt}: {exc}"
    raise OptimizeError(last_error or "Gemini call failed with no further detail")


def parse_letter(raw_text):
    cleaned = raw_text.strip()
    re_match = re.search(r"RE:\s*(.+)", cleaned)
    if not re_match:
        raise OptimizeError("Model response did not include a 'RE:' line")
    title = re_match.group(1).strip()

    after_re = cleaned[re_match.end():]
    blocks = [b.strip() for b in re.split(r"\n\s*={3,}\s*\n", after_re) if b.strip()]
    if len(blocks) < 2:
        raise OptimizeError("Model response did not include '===' separated paragraphs")

    body_paragraphs = blocks[:-1]
    closing_paragraph = blocks[-1]

    # The model occasionally repeats the greeting even when told not to; strip
    # a leading "Dear ...," line defensively rather than retrying over it.
    if body_paragraphs:
        stripped = re.sub(r"^Dear\s+[^,\n]+,\s*\n?", "", body_paragraphs[0])
        body_paragraphs[0] = stripped.strip() or body_paragraphs[0]
        body_paragraphs = [p for p in body_paragraphs if p]

    if not body_paragraphs:
        raise OptimizeError("Model response had no body paragraphs after cleanup")

    return title, body_paragraphs, closing_paragraph


def set_paragraph_text(paragraph, text, bold=False):
    for run in list(paragraph.runs):
        run._element.getparent().remove(run._element)
    run = paragraph.add_run(text)
    run.font.name = FONT_NAME
    run.font.size = FONT_SIZE
    run.bold = bold


def build_docx(title, body_paragraphs, closing_paragraph, output_path):
    doc = Document(str(BASE_DOCX))
    for p in list(doc.paragraphs):
        p._element.getparent().remove(p._element)

    def add_blank():
        doc.add_paragraph()

    def add_text(text, bold=False):
        p = doc.add_paragraph()
        set_paragraph_text(p, text, bold=bold)
        return p

    add_blank()
    add_text(datetime.now().strftime("%B %-d, %Y"))
    add_blank()
    add_text(f"RE: {title}", bold=True)
    add_text("Dear Hiring Team,")
    add_blank()
    for para in body_paragraphs:
        add_text(para)
        add_blank()
    add_text(closing_paragraph)
    add_text("Sincerely,")
    add_text("Ayush Sharma")

    doc.save(str(output_path))


# reportlab's base-14 fonts don't include Calibri (a Microsoft font not present
# on this machine), so the PDF uses Helvetica — a close, license-free stand-in
# for a plain business letter. Both outputs still come from the same
# title/body_paragraphs/closing_paragraph, so their text always matches exactly.
PDF_STYLE = ParagraphStyle(
    name="Letter",
    fontName="Helvetica",
    fontSize=11,
    leading=15,
    spaceAfter=11,
)
PDF_BOLD_STYLE = ParagraphStyle(
    "LetterBold", parent=PDF_STYLE, fontName="Helvetica-Bold"
)


def build_pdf(title, body_paragraphs, closing_paragraph, output_path):
    doc = SimpleDocTemplate(
        str(output_path),
        pagesize=LETTER,
        topMargin=inch,
        bottomMargin=inch,
        leftMargin=inch,
        rightMargin=inch,
    )

    story = [
        Paragraph(datetime.now().strftime("%B %-d, %Y"), PDF_STYLE),
        Spacer(1, 11),
        Paragraph(f"RE: {title}", PDF_BOLD_STYLE),
        Paragraph("Dear Hiring Team,", PDF_STYLE),
        Spacer(1, 11),
    ]
    for para in body_paragraphs:
        story.append(Paragraph(para, PDF_STYLE))
        story.append(Spacer(1, 11))
    story.append(Paragraph(closing_paragraph, PDF_STYLE))
    story.append(Paragraph("Sincerely,", PDF_STYLE))
    story.append(Paragraph("Ayush Sharma", PDF_STYLE))

    doc.build(story)


def extract_company(job_posting_text):
    match = re.search(r"^Company:\s*(.+)$", job_posting_text, re.MULTILINE)
    if not match:
        return None
    company = match.group(1).strip()
    if company.lower() in ("", "(not found)"):
        return None
    return company


def safe_slug(text, max_len=40):
    slug = re.sub(r"[^A-Za-z0-9]+", "-", text).strip("-")
    return slug[:max_len] or "Cover-Letter"


def save_history_copy(company):
    HISTORY_DIR.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
    label = safe_slug(company) if company else "job"
    base_name = f"{timestamp}_{label}"
    (HISTORY_DIR / f"{base_name}.docx").write_bytes(ACTIVE_DOCX.read_bytes())
    (HISTORY_DIR / f"{base_name}.pdf").write_bytes(ACTIVE_PDF.read_bytes())

    # Rotate by .docx file (each generation is a docx+pdf pair sharing a
    # basename), so trimming to MAX_HISTORY removes both files together.
    history_docx = sorted(
        HISTORY_DIR.glob("*.docx"), key=lambda p: p.stat().st_mtime
    )
    while len(history_docx) > MAX_HISTORY:
        oldest = history_docx.pop(0)
        oldest.unlink(missing_ok=True)
        oldest.with_suffix(".pdf").unlink(missing_ok=True)

    return len(history_docx)


def build_prompt(job_posting_text):
    if not BASE_DOCX.exists():
        raise OptimizeError(f"Base cover letter template not found at {BASE_DOCX}")

    cover_letter_text = read_base_cover_letter_text()
    career_reference = CAREER_REFERENCE_MD.read_text(encoding="utf-8")

    return PROMPT_TEMPLATE.format(
        job_posting=job_posting_text.strip(),
        cover_letter_text=cover_letter_text.strip(),
        career_reference=career_reference.strip(),
    )


def optimize_cover_letter(job_posting_text):
    if not API_KEY:
        raise OptimizeError("GEMINI_API_KEY is not set in gemini-api/.env")

    prompt = build_prompt(job_posting_text)

    # Occasionally the model drifts off the requested format; one retry on a
    # parse failure is cheap and resolves it almost every time.
    parse_error = None
    for _ in range(2):
        raw_text, model_used = call_gemini(prompt)
        try:
            title, body_paragraphs, closing_paragraph = parse_letter(raw_text)
            parse_error = None
            break
        except OptimizeError as exc:
            parse_error = exc
    if parse_error:
        raise parse_error

    build_docx(title, body_paragraphs, closing_paragraph, ACTIVE_DOCX)
    build_pdf(title, body_paragraphs, closing_paragraph, ACTIVE_PDF)

    company = extract_company(job_posting_text)
    history_count = save_history_copy(company)

    assembled_text = "\n\n".join(
        [f"RE: {title}", "Dear Hiring Team,", *body_paragraphs, closing_paragraph, "Sincerely,", "Ayush Sharma"]
    )

    return {
        "text": assembled_text,
        "title": title,
        "company": company,
        "model": model_used,
        "historyCount": history_count,
        "prompt": prompt,
    }


class Handler(BaseHTTPRequestHandler):
    def _send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        if self.path == "/health":
            self._send_json(200, {"status": "ok"})
        else:
            self._send_json(404, {"error": "not found"})

    def do_POST(self):
        if self.path == "/optimize":
            handler = optimize_cover_letter
        elif self.path == "/prompt":
            handler = build_prompt
        else:
            self._send_json(404, {"error": "not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", 0))
            payload = json.loads(self.rfile.read(length) or b"{}")
            job_posting_text = (payload.get("jobPosting") or "").strip()
            if not job_posting_text:
                raise OptimizeError("No job posting text was provided")
            if handler is build_prompt:
                self._send_json(200, {"prompt": handler(job_posting_text)})
            else:
                self._send_json(200, handler(job_posting_text))
        except OptimizeError as exc:
            self._send_json(400, {"error": str(exc)})
        except Exception as exc:  # noqa: BLE001
            self._send_json(500, {"error": f"{type(exc).__name__}: {exc}"})

    def log_message(self, fmt, *args):
        print(f"[cover-letter-server] {fmt % args}")


if __name__ == "__main__":
    print(f"Cover letter server listening on http://{HOST}:{PORT}")
    print(f"Active cover letter: {ACTIVE_DOCX}")
    print(f"Base template:       {BASE_DOCX}")
    print(f"History (max {MAX_HISTORY}):     {HISTORY_DIR}")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
