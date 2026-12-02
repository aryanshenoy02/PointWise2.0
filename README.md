# PointWise2.0
AI-powered browser extension that scans live webpages, scrubs sensitive data, and guides users step-by-step through complex sites with grounded element highlighting.

# PointFlow – AI-Powered Website Navigation Assistant

PointFlow is a Chrome extension that guides you through confusing websites by understanding what you want to do in plain English and highlighting the exact button or link you need to click next.

It is especially useful for:
- Government portals and service websites
- Banking and insurance portals
- Any website with overwhelming or confusing navigation

---

## How it works

1. Open a website and activate the PointFlow side panel.
2. Type what you want to do (e.g. *"Apply for a PAN card"* or *"Download my electricity bill"*).
3. PointFlow reads the page, identifies the most relevant button or link, and highlights it with an animated pointer.
4. Click it yourself, or press **Continue for me** to let PointFlow click for you.
5. PointFlow reassesses the new page and continues guiding you until your task is complete.

### Reasoning engines

PointFlow uses a two-layer reasoning system:

| Layer | Speed | Description |
|---|---|---|
| **Local heuristics** | Instant | Keyword and semantic matching inside the extension – no internet needed |
| **Gemini (optional)** | ~1–3 s | Google's Gemini AI for complex, ambiguous, or hard-to-parse pages |

Gemini is only called when the local engine is uncertain. If Gemini is unavailable or the backend is not running, PointFlow silently falls back to local heuristics.

---

## Project structure

```
PointFlow/
├── manifest.json          Chrome extension manifest
├── background/
│   ├── background.js      Service worker – routes messages, coordinates reasoning
│   └── ai-reasoner.js     Local heuristic engine + Gemini backend client
├── content/
│   ├── content-main.js    Orchestrates content script lifecycle
│   ├── dom-extractor.js   Extracts interactive elements from the DOM
│   ├── ad-detector.js     Filters out advertisements and suspicious elements
│   ├── element-highlighter.js  Highlights the target element
│   ├── pointer-overlay.js      Animated pointer
│   ├── navigation-detector.js  Detects page changes
│   └── content-styles.css
├── sidepanel/
│   ├── sidepanel.html
│   ├── sidepanel.css
│   └── sidepanel.js
├── icons/
└── backend/               ← Local Node.js server (holds your Gemini API key)
    ├── server.js
    ├── gemini.js
    ├── package.json
    ├── .env.example        ← Copy this to .env and fill in your key
    └── .gitignore
```

---

## Setup

### 1. Load the extension in Chrome

1. Open Chrome and go to `chrome://extensions`.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the `PointFlow` folder.
4. The extension will appear in your toolbar.

The extension works immediately with its built-in local reasoning engine. The steps below are only needed to enable the optional Gemini AI enhancement.

---

### 2. Get a Gemini API key (free)

1. Go to [https://aistudio.google.com/app/apikey](https://aistudio.google.com/app/apikey).
2. Sign in with your Google account.
3. Click **Create API key**.
4. Copy the key – you will need it in the next step.

---

### 3. Set up the backend server

The backend is a small Node.js program that runs on your computer. It keeps your API key safe – the Chrome extension only talks to `localhost:3000`, never directly to Google's servers.

**You need Node.js installed.** Download it from [https://nodejs.org](https://nodejs.org) (choose the LTS version).

```bash
# Navigate to the backend folder
cd PointFlow/backend

# Install dependencies
npm install

# Create your environment file
cp .env.example .env
```

Now open `backend/.env` in any text editor and fill in your Gemini API key:

```
GEMINI_API_KEY=AIza...your_key_here...
GEMINI_MODEL=gemini-2.5-flash
PORT=3000
EXTENSION_ORIGIN=chrome-extension://YOUR_EXTENSION_ID_HERE
```

**How to find your extension ID:**
1. Go to `chrome://extensions`.
2. Find PointFlow and click **Details**.
3. Copy the ID from the URL bar (the long string of letters, e.g. `abcdefghijklmnopqrstuvwxyz123456`).
4. Put it in `.env` as: `EXTENSION_ORIGIN=chrome-extension://abcdefghijklmnopqrstuvwxyz123456`

---

### 4. Start the backend

```bash
cd PointFlow/backend
npm start
```

You should see:

```
✅  PointFlow backend is running at http://127.0.0.1:3000
    Model : gemini-2.5-flash
    Health: http://127.0.0.1:3000/health
```

**Leave this terminal open** while using the extension. The backend only needs to run while you are actively using PointFlow.

---

### 5. Verify Gemini is working

Open a browser tab and go to:

```
http://localhost:3000/health
```

You should see: `{"status":"ok","model":"gemini-2.5-flash","uptime":...}`

If you see that, Gemini is ready to go.

---

## Using PointFlow

1. Make sure the backend is running (if you want Gemini).
2. Open any website (e.g. a government portal).
3. Click the PointFlow icon in the Chrome toolbar to open the side panel.
4. Type your goal and press **Start**.
5. Follow the highlighted element and instructions.

### Tips

- **Government sites** often have confusing menus – Gemini is especially helpful here.
- If the extension says "I could not find the right element", try rephrasing your goal with more detail.
- Press **Stop** at any time to cancel navigation.

---

## What if Gemini is not running?

If the backend is not running or Gemini fails:

- PointFlow **automatically falls back** to its built-in local reasoning engine.
- You will not see any error – navigation continues using local heuristics.
- The local engine works for most straightforward navigation tasks.

---

## Privacy

- PointFlow reads the current webpage to identify interactive elements. It does not store or transmit your browsing history.
- When Gemini is enabled, the extension sends element descriptions (button text, labels, page title/URL) to your **local** backend server. That server then calls the Gemini API.
- Your API key never leaves your computer.
- No data is logged permanently by the backend.

---

## Development

```bash
# Watch for backend changes (auto-restart on file save)
cd backend
npm run dev
```

After editing extension files, go to `chrome://extensions` and click the **↻ Reload** button on PointFlow.

---

## Troubleshooting

| Problem | Solution |
|---|---|
| Extension stuck on "Analysing the page" | Check the Chrome Extensions service worker console for errors. The page may be very large – wait a moment or refresh. |
| Backend not starting | Make sure Node.js is installed (`node --version`) and you ran `npm install`. |
| Gemini not responding | Check that `backend/.env` has a valid `GEMINI_API_KEY`. The backend terminal shows error details. |
| Extension can't reach localhost | Make sure the backend is running (`npm start`) and listening on port 3000. |
| Extension ID not recognised | Update `EXTENSION_ORIGIN` in `.env` after reloading the extension – the ID can change. |
