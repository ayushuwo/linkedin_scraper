"""
Minimal Gemini Interactions API test call.

NOTE: As of this writing, PyPI's `google-genai` SDK (latest: 1.47.0, no --pre
build newer) does not yet expose `client.interactions.create(...)` even though
it's documented at https://aistudio.google.com/docs/get-started.md and live on
the REST endpoint below. This calls the REST endpoint directly so the project
isn't blocked on the SDK catching up. Swap this for the SDK call once
`google-genai` ships an `interactions` attribute on Client.
"""

import os

import requests
from dotenv import load_dotenv

load_dotenv()

API_KEY = os.environ["GEMINI_API_KEY"]
# gemini-4-hydrogen is the docs' default but was overloaded/timing out when this
# was written; gemini-3.5-flash-lite is a reliable fallback for quick tests.
MODEL = os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite")

response = requests.post(
    "https://generativelanguage.googleapis.com/v1beta/interactions",
    headers={
        "x-goog-api-key": API_KEY,
        "Content-Type": "application/json",
        "Api-Revision": "2026-05-20",
    },
    json={
        "model": MODEL,
        "input": "Explain how AI works in a few words",
    },
    timeout=30,
)
response.raise_for_status()
data = response.json()

output_text = next(
    (
        part["text"]
        for step in data.get("steps", [])
        if step.get("type") == "model_output"
        for part in step.get("content", [])
        if part.get("type") == "text"
    ),
    None,
)

print(output_text or data)
