const statusEl = document.getElementById("status");
const outputEl = document.getElementById("output");
const scrapeBtn = document.getElementById("scrapeBtn");
const copyBtn = document.getElementById("copyBtn");
const optimizeBtn = document.getElementById("optimizeBtn");
const optimizeSpinner = document.getElementById("optimizeSpinner");
const optimizeBtnLabel = document.getElementById("optimizeBtnLabel");
const optimizeStatusEl = document.getElementById("optimizeStatus");
const copyPromptBtn = document.getElementById("copyPromptBtn");
const logJobBtn = document.getElementById("logJobBtn");
const linksMenuBtn = document.getElementById("linksMenuBtn");
const linksMenu = document.getElementById("linksMenu");
const linksList = document.getElementById("linksList");
const linksEmpty = document.getElementById("linksEmpty");
const addLinkBtn = document.getElementById("addLinkBtn");

const COVER_LETTER_SERVER = "http://127.0.0.1:5877";

function setOptimizeStatus(message, type) {
  optimizeStatusEl.textContent = message || "";
  optimizeStatusEl.className = "status" + (type ? " " + type : "");
}

const JOB_URL_RE = /linkedin\.com\/jobs\/(view|collections|search)/i;
let currentTabId = null;

function setStatus(message, type) {
  statusEl.textContent = message || "";
  statusEl.className = "status" + (type ? " " + type : "");
}

// Runs inside the LinkedIn page itself (injected via chrome.scripting.executeScript).
// Must be self-contained: no references to variables outside this function.
//
// LinkedIn's current job UI uses hashed class names (e.g. "bjxayy bjxg3y") that change
// on every deploy, so this anchors on stable things instead: the "About the job" <h2>,
// data-testid="expandable-text-box"/"expandable-text-button", links to /jobs/view/<id>/
// and /company/, and the "Location · 5 days ago · Over 100 people clicked apply" line.
// The old class selectors are kept as a fallback for the older layout.
async function scrapeLinkedInJob() {
  const txt = (el) =>
    el ? (el.innerText || el.textContent || "").replace(/ /g, " ").trim() : "";
  const oneLine = (s) => s.replace(/\s+/g, " ").trim();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const isAfter = (a, b) =>
    !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  function firstMatch(selectors) {
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && txt(el)) return oneLine(txt(el));
    }
    return "";
  }

  const findAboutHeading = () =>
    [...document.querySelectorAll("h1,h2,h3")].find((h) => /^about the job$/i.test(txt(h)));

  // Wait for the job details pane to render (LinkedIn is a single-page app).
  for (let i = 0; i < 30; i++) {
    if (findAboutHeading() || document.querySelector(".jobs-description__content, #job-details")) break;
    await sleep(200);
  }

  const aboutH2 = findAboutHeading();

  // The details pane = nearest ancestor of "About the job" that also holds the job title link.
  let pane = aboutH2 || document.querySelector('[data-testid="expandable-text-box"]');
  while (pane && pane !== document.body && !pane.querySelector('a[href*="/jobs/view/"]')) {
    pane = pane.parentElement;
  }
  if (!pane || pane === document.body) pane = document;

  // ---- Title ----
  const titleLinks = [...pane.querySelectorAll('a[href*="/jobs/view/"]')].filter((a) => txt(a));
  const titleLink = titleLinks.find((a) => a.closest("p,h1,h2")) || titleLinks[0];
  const title =
    oneLine(txt(titleLink)) ||
    firstMatch([
      "h1.job-details-jobs-unified-top-card__job-title",
      ".job-details-jobs-unified-top-card__job-title h1",
      ".jobs-unified-top-card__job-title h1",
      "h1.top-card-layout__title",
      "h1.t-24",
    ]);

  // ---- Company ----
  const companyLink =
    pane.querySelector('a[href*="/company/"][aria-label^="Company"]') ||
    pane.querySelector('a[href*="/company/"]');
  const company =
    oneLine(txt(companyLink)) ||
    firstMatch([
      ".job-details-jobs-unified-top-card__company-name a",
      ".job-details-jobs-unified-top-card__company-name",
      ".jobs-unified-top-card__company-name a",
      "a.topcard__org-name-link",
    ]);

  // ---- Location · Posted · Applicants ----
  let metaText = "";
  const metaEl = [...pane.querySelectorAll("p")].find(
    (p) => / · /.test(txt(p)) && /(ago|applicant|clicked apply|posted)/i.test(txt(p))
  );
  if (metaEl) {
    metaText = txt(metaEl);
  } else {
    metaText = firstMatch([
      ".job-details-jobs-unified-top-card__tertiary-description-container",
      ".job-details-jobs-unified-top-card__primary-description-container",
      ".jobs-unified-top-card__subtitle-primary-grouping",
    ]);
  }
  const parts = metaText.split(/\s*·\s*/).map(oneLine).filter(Boolean);
  const location = parts[0] || "";
  const postedDate =
    parts.find((p) => /\bago\b|posted|reposted/i.test(p)) ||
    firstMatch(["span.posted-time-ago__text", ".jobs-unified-top-card__posted-date"]);
  const applicants =
    parts.find((p) => /applicant|clicked apply/i.test(p)) ||
    firstMatch(["span.num-applicants__caption", ".jobs-unified-top-card__applicant-count"]);

  // ---- Other details: workplace type, job type, salary pills above "About the job" ----
  const pillRe =
    /^(on-site|hybrid|remote|full-time|part-time|contract|temporary|internship|volunteer)$|(\$|€|£).*\/(yr|hr|year|hour)/i;
  const seen = new Set();
  const insights = [...pane.querySelectorAll("a,button,span,p")]
    .filter((el) => !aboutH2 || isAfter(el, aboutH2))
    .map((el) => oneLine(txt(el)))
    .filter((t) => t.length < 60 && pillRe.test(t) && !seen.has(t) && seen.add(t));

  // ---- Apply method ----
  const easyApplyButton = [...pane.querySelectorAll("button,a")].find((b) =>
    /easy apply/i.test(txt(b) + " " + (b.getAttribute("aria-label") || ""))
  );
  const applyMethod = easyApplyButton ? "Easy Apply (via LinkedIn)" : "Apply on company site / external";

  // ---- Job URL (clean /jobs/view/<id>/ link) ----
  const jobId =
    new URLSearchParams(window.location.search).get("currentJobId") ||
    (titleLink && (titleLink.href.match(/\/jobs\/view\/(\d+)/) || [])[1]) ||
    (window.location.pathname.match(/\/jobs\/view\/(\d+)/) || [])[1];
  const url = jobId
    ? `https://www.linkedin.com/jobs/view/${jobId}/`
    : window.location.href.split("?")[0];

  // ---- Description: click "… more" and read the whole "About the job" section ----
  let description = "";
  const descBox = aboutH2
    ? [...pane.querySelectorAll('[data-testid="expandable-text-box"]')].find((b) => isAfter(aboutH2, b))
    : null;
  if (descBox) {
    const more =
      descBox.querySelector('[data-testid="expandable-text-button"]') ||
      descBox.parentElement.querySelector('[data-testid="expandable-text-button"]');
    if (more && /more/i.test(txt(more))) {
      more.click();
      let last = -1;
      for (let i = 0; i < 10; i++) {
        await sleep(200);
        const len = txt(descBox).length;
        if (len === last) break;
        last = len;
      }
    }
    description = txt(descBox);
  } else {
    // Older layout.
    const oldMore = document.querySelector(
      ".jobs-description__footer-button, .show-more-less-html__button--more"
    );
    if (oldMore) {
      oldMore.click();
      await sleep(400);
    }
    description = txt(
      document.querySelector(
        ".jobs-description__content .jobs-box__html-content, #job-details, div.jobs-description__content, div.show-more-less-html__markup"
      )
    ).replace(/^about the job\s*/i, "");
  }
  description = description
    .replace(/\s*…\s*more\s*$/i, "")
    .replace(/\s*(show|see) less\s*$/i, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return {
    title: title || "(not found)",
    company: company || "(not found)",
    location: location || "(not found)",
    applicants: applicants || "(not shown)",
    postedDate: postedDate || "(not shown)",
    applyMethod,
    insights,
    description: description || "(not found)",
    url,
  };
}

function formatJobText(data) {
  const lines = [
    `Job Title: ${data.title}`,
    `Company: ${data.company}`,
    `Location: ${data.location}`,
    `Applicants: ${data.applicants}`,
    `Posted: ${data.postedDate}`,
    `Apply Method: ${data.applyMethod}`,
  ];

  if (data.insights && data.insights.length) {
    lines.push(`Other Details: ${data.insights.join(" | ")}`);
  }

  lines.push(`Job URL: ${data.url}`);
  lines.push("");
  lines.push("Description:");
  lines.push(data.description);

  return lines.join("\n");
}

// The structured result of the most recent successful scrape, kept around
// (separately from the formatted textarea text) so the "Log Applied" button
// can read the title/company/URL back out without re-parsing plain text.
let lastScrapedJob = null;

async function scrapeTab(tabId) {
  currentTabId = tabId;
  setStatus("Scraping...", "");
  copyBtn.disabled = true;
  lastScrapedJob = null;
  setJobLogged(false);

  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      func: scrapeLinkedInJob,
    });

    if (!result) {
      setStatus("Couldn't read the page. Try reloading it.", "error");
      return;
    }

    outputEl.value = formatJobText(result);
    copyBtn.disabled = false;
    copyPromptBtn.disabled = false;

    if (result.title !== "(not found)" && result.company !== "(not found)") {
      lastScrapedJob = result;
    }
    logJobBtn.disabled = !lastScrapedJob;

    setStatus("Scraped successfully.", "success");
  } catch (err) {
    setStatus("Error: " + err.message, "error");
  }
}

async function handleScrapeClick() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab || !tab.url || !JOB_URL_RE.test(tab.url)) {
    setStatus("Open a LinkedIn job posting tab first.", "error");
    return;
  }

  scrapeTab(tab.id);
}

async function handleCopy() {
  try {
    await navigator.clipboard.writeText(outputEl.value);
    setStatus("Copied to clipboard!", "success");
  } catch (err) {
    // Fallback for contexts where the Clipboard API is blocked.
    outputEl.select();
    document.execCommand("copy");
    setStatus("Copied to clipboard!", "success");
  }
}

// Auto-rescrape whenever the background worker sees the active tab land on a
// different job posting, so the panel stays current without reopening anything.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "TAB_CHANGED" && typeof msg.tabId === "number") {
    scrapeTab(msg.tabId);
  }
});

scrapeBtn.addEventListener("click", handleScrapeClick);
copyBtn.addEventListener("click", handleCopy);

// If a job posting is already open when the panel first loads, scrape it right away.
(async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.url && JOB_URL_RE.test(tab.url)) {
    scrapeTab(tab.id);
  }
})();

// ---- Draggable resume / cover letter attachments ----
//
// To make dropping one of these onto LinkedIn's upload field actually attach the
// real file (not just its name), each chip's drag payload is a genuine File object
// built from the extension's own bundled Resume/Cover Letter files. The dragstart
// handler must set that payload synchronously, so every file is fetched into memory
// up front, as soon as the panel loads, rather than on demand.
const ATTACHMENTS = [
  { key: "resumePdf", path: "Resume/Ayush Sharma.pdf", mime: "application/pdf" },
  {
    key: "resumeDocx",
    path: "Resume/Ayush Sharma.docx",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
  {
    key: "coverPdf",
    path: "Cover Letter/Ayush Sharma Cover Letter.pdf",
    mime: "application/pdf",
  },
  {
    key: "coverDocx",
    path: "Cover Letter/Ayush Sharma Cover Letter.docx",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
];

const attachmentFiles = {};

async function loadAttachment(key) {
  const spec = ATTACHMENTS.find((a) => a.key === key);
  if (!spec) return;
  const { path, mime } = spec;
  const node = document.querySelector(`.attachment[data-key="${key}"]`);
  try {
    // Bust the extension page's HTTP cache so an on-disk change (e.g. a
    // freshly regenerated cover letter) is picked up instead of a stale copy.
    const blob = await fetch(chrome.runtime.getURL(path), { cache: "no-store" }).then((r) =>
      r.blob()
    );
    const filename = path.split("/").pop();
    attachmentFiles[key] = new File([blob], filename, { type: mime });
    if (node) node.classList.remove("not-ready");
  } catch (err) {
    if (node) {
      node.classList.add("not-ready");
      node.title = "Couldn't load this file — try reloading the extension.";
    }
  }
}

async function loadAttachments() {
  await Promise.all(
    ATTACHMENTS.map(async ({ key, path, mime }) => {
      const node = document.querySelector(`.attachment[data-key="${key}"]`);
      try {
        const blob = await fetch(chrome.runtime.getURL(path)).then((r) => r.blob());
        const filename = path.split("/").pop();
        attachmentFiles[key] = new File([blob], filename, { type: mime });
        if (node) node.classList.remove("not-ready");
      } catch (err) {
        if (node) {
          node.classList.add("not-ready");
          node.title = "Couldn't load this file — try reloading the extension.";
        }
      }
    })
  );
}

// ---- Real on-disk file, via the File System Access API ----
//
// A File built from a fetched Blob (above) has no backing filesystem entry,
// so DataTransferItem.webkitGetAsEntry() is always null for it on drop, and
// some upload widgets check that before accepting a dropped item — Google
// Drive's does (confirmed by testing), and apparently so does LinkedIn's.
// A File that comes from a real file the user picked IS backed by an actual
// OS path, so it drags out exactly like dragging it out of Finder. We ask
// the user to link each slot to its real file once (click the chip), then
// persist the FileSystemFileHandle in IndexedDB so that's a one-time cost;
// handle.getFile() is re-read before every use, so a later edit on disk
// (e.g. a freshly regenerated cover letter) is always picked up fresh.
const FSA_SUPPORTED = "showOpenFilePicker" in window;
const HANDLE_DB_NAME = "attachment-handles";
const HANDLE_STORE_NAME = "handles";

function openHandleDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(HANDLE_DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(HANDLE_STORE_NAME);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getStoredHandle(key) {
  const db = await openHandleDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction(HANDLE_STORE_NAME, "readonly").objectStore(HANDLE_STORE_NAME).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function storeHandle(key, handle) {
  const db = await openHandleDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE_NAME, "readwrite");
    tx.objectStore(HANDLE_STORE_NAME).put(handle, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

const PICKER_TYPES = {
  resumePdf: { description: "PDF", accept: { "application/pdf": [".pdf"] } },
  resumeDocx: {
    description: "Word document",
    accept: { "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"] },
  },
  coverPdf: { description: "PDF", accept: { "application/pdf": [".pdf"] } },
  coverDocx: {
    description: "Word document",
    accept: { "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"] },
  },
};

const fileHandles = {}; // key -> FileSystemFileHandle, once linked
const realFiles = {}; // key -> last-read real File (dragstart must stay synchronous)

function setChipState(key, state) {
  // state: "ready" | "unselected" | "needs-permission"
  const node = document.querySelector(`.attachment[data-key="${key}"]`);
  const icon = node && node.querySelector(".attachment-icon");
  if (!node) return;
  node.dataset.state = state;
  node.classList.toggle("needs-pick", state !== "ready");
  if (icon) icon.textContent = state === "ready" ? "📄" : state === "needs-permission" ? "🔄" : "📁";
  node.title =
    state === "unselected"
      ? "Click to link the real file on disk — needed for the drag to attach on strict upload fields."
      : state === "needs-permission"
      ? "Click to reconnect — permission to read this file needs refreshing."
      : "Linked to the real file on disk.";
}

async function refreshFileFromHandle(key) {
  const handle = fileHandles[key];
  if (!handle) return false;
  try {
    const perm = await handle.queryPermission({ mode: "read" });
    if (perm !== "granted") {
      setChipState(key, "needs-permission");
      return false;
    }
    realFiles[key] = await handle.getFile();
    setChipState(key, "ready");
    return true;
  } catch (err) {
    setChipState(key, "needs-permission");
    return false;
  }
}

async function initRealFile(key) {
  try {
    const handle = await getStoredHandle(key);
    if (!handle) {
      setChipState(key, "unselected");
      return;
    }
    fileHandles[key] = handle;
    await refreshFileFromHandle(key);
  } catch (err) {
    setChipState(key, "unselected");
  }
}

async function pickRealFile(key) {
  try {
    const [handle] = await window.showOpenFilePicker({
      types: [PICKER_TYPES[key]],
      excludeAcceptAllOption: false,
      multiple: false,
    });
    fileHandles[key] = handle;
    await storeHandle(key, handle);
    await refreshFileFromHandle(key);
  } catch (err) {
    // User cancelled the picker — leave the chip as it was.
  }
}

async function handleChipClick(node) {
  const key = node.dataset.key;
  if (node.dataset.state === "ready") return;
  if (node.dataset.state === "needs-permission" && fileHandles[key]) {
    try {
      const perm = await fileHandles[key].requestPermission({ mode: "read" });
      if (perm === "granted") {
        await refreshFileFromHandle(key);
        return;
      }
    } catch (err) {
      // fall through to a fresh pick below
    }
  }
  await pickRealFile(key);
}

if (FSA_SUPPORTED) {
  ATTACHMENTS.forEach(({ key }) => initRealFile(key));
}

document.querySelectorAll(".attachment").forEach((node) => {
  if (FSA_SUPPORTED) {
    node.addEventListener("click", (event) => {
      if (event.target.closest(".attachment-actions")) return;
      handleChipClick(node);
    });
  }
  node.addEventListener("dragstart", (event) => {
    const key = node.dataset.key;
    // Prefer the real, OS-backed file once it's linked — it's the one that
    // actually attaches on strict drop targets. Fall back to the bundled
    // copy otherwise, which still works on simpler ones.
    const file = (FSA_SUPPORTED && realFiles[key]) || attachmentFiles[key];
    if (!file) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.items.add(file);
    node.classList.add("dragging");
  });
  node.addEventListener("dragend", () => node.classList.remove("dragging"));
});

loadAttachments();

// ---- Optimize Cover Letter ----
//
// The actual work (calling Gemini, rewriting the .docx, rotating history)
// happens in server/cover_letter_server.py, since a side panel page can't
// touch the filesystem or hold the Gemini API key. This just calls it.
const PLACEHOLDER_OUTPUTS = new Set(["", "(not found)"]);

function setOptimizing(isOptimizing) {
  optimizeBtn.disabled = isOptimizing;
  scrapeBtn.disabled = isOptimizing;
  copyPromptBtn.disabled = isOptimizing;
  optimizeSpinner.hidden = !isOptimizing;
  optimizeBtnLabel.textContent = isOptimizing ? "Optimizing…" : "Optimize Cover Letter";
}

async function handleOptimizeClick() {
  const jobPosting = outputEl.value.trim();
  if (!jobPosting || PLACEHOLDER_OUTPUTS.has(jobPosting)) {
    setOptimizeStatus("Scrape a job posting first.", "error");
    return;
  }

  setOptimizing(true);
  setOptimizeStatus("Rewriting your cover letter for this job…", "");

  try {
    const response = await fetch(`${COVER_LETTER_SERVER}/optimize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobPosting }),
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(data.error || `Server returned HTTP ${response.status}`);
    }

    await Promise.all([
      loadAttachment("coverDocx"),
      loadAttachment("coverPdf"),
      ...(FSA_SUPPORTED ? [refreshFileFromHandle("coverDocx"), refreshFileFromHandle("coverPdf")] : []),
    ]);

    const forWhom = data.company ? ` for ${data.company}` : "";
    setOptimizeStatus(
      `Cover letter updated${forWhom} (via ${data.model}). Docx + PDF are ready to drag into LinkedIn.`,
      "success"
    );
  } catch (err) {
    if (err instanceof TypeError) {
      // fetch() throws a bare TypeError on a refused/unreachable connection.
      setOptimizeStatus(
        "Can't reach the local cover letter server. Start it: cd server && source .venv/bin/activate && python cover_letter_server.py",
        "error"
      );
    } else {
      setOptimizeStatus(err.message, "error");
    }
  } finally {
    setOptimizing(false);
  }
}

optimizeBtn.addEventListener("click", handleOptimizeClick);

// ---- Copy API Prompt ----
//
// Lets you grab the exact prompt the server would send to Gemini — same
// template, same job posting, same career reference/cover letter text — so
// you can paste it into a local model instead of calling the API.
async function handleCopyPromptClick() {
  const jobPosting = outputEl.value.trim();
  if (!jobPosting || PLACEHOLDER_OUTPUTS.has(jobPosting)) {
    setOptimizeStatus("Scrape a job posting first.", "error");
    return;
  }

  copyPromptBtn.disabled = true;
  setOptimizeStatus("Building the prompt…", "");

  try {
    const response = await fetch(`${COVER_LETTER_SERVER}/prompt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobPosting }),
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(data.error || `Server returned HTTP ${response.status}`);
    }

    await navigator.clipboard.writeText(data.prompt);
    setOptimizeStatus("Prompt copied to clipboard — paste it into a local model.", "success");
  } catch (err) {
    if (err instanceof TypeError) {
      setOptimizeStatus(
        "Can't reach the local cover letter server. Start it: cd server && source .venv/bin/activate && python cover_letter_server.py",
        "error"
      );
    } else {
      setOptimizeStatus(err.message, "error");
    }
  } finally {
    copyPromptBtn.disabled = false;
  }
}

copyPromptBtn.addEventListener("click", handleCopyPromptClick);

// ---- Attachment "open in new tab" / "download" ----
//
// Each attachment chip is a small drag handle, too small to read on its own.
// Rather than popping up a preview panel over the chips themselves (which
// both blocked starting a drag and relied on an iframe-embedded PDF viewer
// that never finished loading inside the extension page), each chip just
// gets a small button that opens the real file in its own tab. DOCX chips
// open their matching PDF since Chrome can't render .docx inline, but the
// content is identical — the DOCX itself is still what gets dragged.
const OPEN_SOURCES = {
  resumePdf: "Resume/Ayush Sharma.pdf",
  resumeDocx: "Resume/Ayush Sharma.pdf",
  coverPdf: "Cover Letter/Ayush Sharma Cover Letter.pdf",
  coverDocx: "Cover Letter/Ayush Sharma Cover Letter.pdf",
};

// The in-panel drag (above) hands the browser an in-memory File that was
// built from a fetched Blob, not a real on-disk file. That's enough for
// drop targets that just read dataTransfer.files, but some upload widgets
// check DataTransferItem.webkitGetAsEntry() first (to also support folder
// drops) and silently ignore the item when that's null — which it always
// is for a Blob-backed File, since there's no real filesystem entry behind
// it. If that's what's blocking a drop, downloading the file first gives
// the OS a real file to drag from, which always works.
document.querySelectorAll(".attachment-icon-btn").forEach((btn) => {
  btn.addEventListener("click", (event) => {
    event.stopPropagation();
    const path = OPEN_SOURCES[btn.dataset.key];
    if (!path) return;
    if (btn.dataset.action === "download") {
      const file = attachmentFiles[btn.dataset.key];
      const a = document.createElement("a");
      a.href = file ? URL.createObjectURL(file) : chrome.runtime.getURL(path);
      a.download = file ? file.name : path.split("/").pop();
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (file) setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    } else {
      chrome.tabs.create({ url: chrome.runtime.getURL(path) });
    }
  });
});

// ---- Log Applied: append this job to a local CSV "applications" log ----
//
// A packaged MV3 extension can't reach an arbitrary path on disk on its own,
// and writing real .xlsx bytes would mean bundling a zip/spreadsheet library
// for something this simple. CSV needs no library, appends cheaply (a write
// at the end of the file instead of rewriting the whole thing), and opens
// natively in Excel, Numbers or Google Sheets — so that's what this writes.
// The file is picked once via the same File System Access API + IndexedDB
// handle pattern used for the resume/cover-letter attachments above, then
// reused on every later click.
const LOG_HANDLE_KEY = "jobApplicationsLog";
const LOG_HEADER = "Date,Time,Job Title,Company,Job URL\n";

function csvField(value) {
  const s = String(value == null ? "" : value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function csvRow(fields) {
  return fields.map(csvField).join(",") + "\n";
}

async function pickLogFile() {
  const handle = await window.showSaveFilePicker({
    suggestedName: "job-applications.csv",
    types: [{ description: "CSV", accept: { "text/csv": [".csv"] } }],
  });
  await storeHandle(LOG_HANDLE_KEY, handle);
  return handle;
}

// Returns a writable, permitted handle to the log file — prompting the user
// to create or pick one the first time, or to re-grant permission if Chrome
// needs that reconfirmed after a restart. Returns null if the user cancels
// a picker.
async function ensureLogHandle() {
  const handle = await getStoredHandle(LOG_HANDLE_KEY).catch(() => null);

  if (handle) {
    try {
      let perm = await handle.queryPermission({ mode: "readwrite" });
      if (perm !== "granted") perm = await handle.requestPermission({ mode: "readwrite" });
      if (perm === "granted") return handle;
    } catch (err) {
      // Handle is stale (e.g. the file was moved/deleted) — fall through to pick a new one.
    }
  }

  try {
    return await pickLogFile();
  } catch (err) {
    return null; // user cancelled the picker
  }
}

async function appendApplicationRow(handle, row) {
  const file = await handle.getFile();
  const writable = await handle.createWritable({ keepExistingData: true });
  let position = file.size;

  // Empty (or brand-new) file: write the header row first.
  if (position === 0) {
    const headerBytes = new TextEncoder().encode(LOG_HEADER);
    await writable.write({ type: "write", position, data: headerBytes });
    position += headerBytes.length;
  }

  await writable.write({ type: "write", position, data: new TextEncoder().encode(row) });
  await writable.close();
}

function setJobLogged(logged) {
  logJobBtn.classList.toggle("logged", logged);
  logJobBtn.textContent = logged ? "✅" : "➕";
  logJobBtn.title = logged
    ? "Already logged — scrape a new job to log another"
    : "Log this job (title, company, date & time) to your applications spreadsheet";
  if (logged) logJobBtn.disabled = true;
}

async function handleLogJob() {
  if (!lastScrapedJob) {
    setStatus("Scrape a job posting first.", "error");
    return;
  }
  if (!FSA_SUPPORTED) {
    setStatus("This browser can't save files directly — Chrome 86+ is needed for the applications log.", "error");
    return;
  }

  logJobBtn.disabled = true;
  setStatus("Logging application…", "");

  try {
    const handle = await ensureLogHandle();
    if (!handle) {
      setStatus("Logging cancelled — pick a spreadsheet to save to.", "");
      logJobBtn.disabled = false;
      return;
    }

    const now = new Date();
    const date = now.toLocaleDateString("en-CA"); // YYYY-MM-DD, sorts naturally
    const time = now.toLocaleTimeString("en-US");
    const row = csvRow([date, time, lastScrapedJob.title, lastScrapedJob.company, lastScrapedJob.url]);

    await appendApplicationRow(handle, row);
    setJobLogged(true);
    setStatus(`Logged "${lastScrapedJob.title}" at ${lastScrapedJob.company}.`, "success");
  } catch (err) {
    setStatus("Couldn't log the application: " + err.message, "error");
    logJobBtn.disabled = false;
  }
}

logJobBtn.addEventListener("click", handleLogJob);

// ---- Copyable profile links (LinkedIn, GitHub, portfolio, etc.) ----
//
// Many application forms ask for links to the applicant's own profiles.
// Each saved link is {id, label, url}, kept as an array in
// chrome.storage.local so it survives restarts. The links button opens a
// small menu listing them; clicking a row copies its URL to the clipboard,
// and each row also has edit/delete icons. "+ Add link" prompts for a label
// and URL and appends a new entry.
const LINKS_STORAGE_KEY = "profileLinks";
const LEGACY_LINKEDIN_URL_STORAGE_KEY = "linkedinProfileUrl";

async function getStoredLinks() {
  const data = await chrome.storage.local.get([LINKS_STORAGE_KEY, LEGACY_LINKEDIN_URL_STORAGE_KEY]);
  if (Array.isArray(data[LINKS_STORAGE_KEY])) {
    return data[LINKS_STORAGE_KEY];
  }

  // Migrate the single LinkedIn URL this extension used to store.
  const legacyUrl = data[LEGACY_LINKEDIN_URL_STORAGE_KEY];
  const links = legacyUrl ? [{ id: crypto.randomUUID(), label: "LinkedIn", url: legacyUrl }] : [];
  await chrome.storage.local.set({ [LINKS_STORAGE_KEY]: links });
  if (legacyUrl) await chrome.storage.local.remove(LEGACY_LINKEDIN_URL_STORAGE_KEY);
  return links;
}

async function saveLinks(links) {
  await chrome.storage.local.set({ [LINKS_STORAGE_KEY]: links });
}

function promptForLink(existing) {
  const label = window.prompt("Label for this link (e.g. LinkedIn, GitHub, Portfolio):", existing?.label || "");
  if (label == null) return null; // cancelled
  if (!label.trim()) {
    setStatus("A label is required — not saved.", "error");
    return null;
  }

  const input = window.prompt("URL:", existing?.url || "https://");
  if (input == null) return null; // cancelled
  const url = input.trim();
  if (!/^https?:\/\/\S+/i.test(url)) {
    setStatus("That doesn't look like a URL — not saved.", "error");
    return null;
  }

  return { label: label.trim(), url };
}

async function copyTextToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (err) {
    // Fallback for contexts where the Clipboard API is blocked.
    const temp = document.createElement("textarea");
    temp.value = text;
    temp.style.position = "fixed";
    temp.style.opacity = "0";
    document.body.appendChild(temp);
    temp.select();
    document.execCommand("copy");
    temp.remove();
  }
}

function renderLinksMenu(links) {
  linksList.innerHTML = "";
  linksEmpty.hidden = links.length > 0;

  for (const link of links) {
    const row = document.createElement("div");
    row.className = "link-row";
    row.dataset.id = link.id;
    row.title = `Copy ${link.url}`;

    const text = document.createElement("div");
    text.className = "link-row-text";
    text.innerHTML = `<span class="link-row-label"></span><span class="link-row-url"></span>`;
    text.querySelector(".link-row-label").textContent = link.label;
    text.querySelector(".link-row-url").textContent = link.url;

    const actions = document.createElement("div");
    actions.className = "link-row-actions";
    actions.innerHTML = `
      <button class="link-row-btn" data-action="edit" type="button" title="Edit">✎</button>
      <button class="link-row-btn" data-action="delete" type="button" title="Delete">✕</button>
    `;

    row.appendChild(text);
    row.appendChild(actions);
    linksList.appendChild(row);
  }
}

async function refreshLinksMenu() {
  renderLinksMenu(await getStoredLinks());
}

function openLinksMenu() {
  linksMenu.hidden = false;
}

function closeLinksMenu() {
  linksMenu.hidden = true;
}

linksMenuBtn.addEventListener("click", async (e) => {
  e.stopPropagation();
  if (!linksMenu.hidden) {
    closeLinksMenu();
    return;
  }
  await refreshLinksMenu();
  openLinksMenu();
});

document.addEventListener("click", (e) => {
  if (!linksMenu.hidden && !linksMenu.contains(e.target) && e.target !== linksMenuBtn) {
    closeLinksMenu();
  }
});

addLinkBtn.addEventListener("click", async (e) => {
  e.stopPropagation();
  const added = promptForLink(null);
  if (!added) return;

  const links = await getStoredLinks();
  links.push({ id: crypto.randomUUID(), ...added });
  await saveLinks(links);
  renderLinksMenu(links);
  setStatus(`${added.label} link saved.`, "success");
});

linksList.addEventListener("click", async (e) => {
  const actionBtn = e.target.closest(".link-row-btn");
  const row = e.target.closest(".link-row");
  if (!row) return;
  e.stopPropagation();

  const links = await getStoredLinks();
  const link = links.find((l) => l.id === row.dataset.id);
  if (!link) return;

  if (!actionBtn) {
    // Clicked the row itself (not an action icon): copy the URL.
    await copyTextToClipboard(link.url);
    setStatus(`${link.label} URL copied to clipboard!`, "success");
    closeLinksMenu();
    return;
  }

  if (actionBtn.dataset.action === "edit") {
    const edited = promptForLink(link);
    if (!edited) return;
    link.label = edited.label;
    link.url = edited.url;
    await saveLinks(links);
    renderLinksMenu(links);
    setStatus(`${link.label} link saved.`, "success");
  } else if (actionBtn.dataset.action === "delete") {
    if (!window.confirm(`Delete the "${link.label}" link?`)) return;
    const remaining = links.filter((l) => l.id !== link.id);
    await saveLinks(remaining);
    renderLinksMenu(remaining);
    setStatus(`${link.label} link deleted.`, "success");
  }
});

(async function initLinksMenu() {
  await getStoredLinks(); // triggers migration from the legacy single-URL key, if needed
})();
