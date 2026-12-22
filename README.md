# Local HTML Reader

A local-first web app for reading documents that already live on your hard drive:
HTML, Markdown, PDF, Word, plain text, CSV, spreadsheets, slides, rich text,
OpenDocument, EPUB, and Jupyter notebooks. **No cloud, no upload, no account** — you group folders into
projects, and you read them in the browser or a WebView2 window.

Files stay where they are. The app data directory only stores settings, projects, and
daily backups.

## How to run (full install guide)

**Start here** — downloads, install steps, and troubleshooting:

| OS | Guide |
|----|--------|
| **Windows 11** | **[docs/RUN-Windows11.md](docs/RUN-Windows11.md)** |

## Requirements (summary)

- **Git** — to clone this repository
- **[uv](https://docs.astral.sh/uv/)** — installs Python 3.12+ and app dependencies
- A modern desktop browser (Edge, Chrome, Firefox)
- **Node.js 20+** only if you change the frontend source (production `frontend/dist` is committed)

> Do **not** use system Python. Always run via `uv`. On Windows, start the app with `uv run python -m lhr`. Application Control blocks the unsigned `.venv\Scripts\lhr.exe` stub (`os error 4551`). `python.exe` is signed.

## Clone and run (short version)

```powershell
git clone https://github.com/primalBeast/local-html-reader.git
cd local-html-reader

# Install Python deps (creates .venv)
uv sync

# Start the local server and open the browser
uv run python -m lhr serve --open

# Windows: same server, WebView2 window instead of a browser tab
uv run python -m lhr serve --webview
```

Then open [http://127.0.0.1:8766](http://127.0.0.1:8766) if it did not open automatically.

**Windows (double-click, after cloning):**

1. `install.cmd` — installs uv + app deps with `uv sync --system-certs` (`UV_SYSTEM_CERTS=1`), then checks the install. If no uv is installed it keeps its own copy in `.tools\uv\uv.exe`, and it saves each run to `install.log`
2. `start-browser.vbs` — starts the server and opens the browser. The helper console starts minimized (restore it from the taskbar to read logs). If port 8766 is already listening, it only opens the browser.
3. `start-webview.vbs` — same server in a WebView2 window. The helper console starts minimized. Run it again for a second window; each window can have a different project open. It shows a splash screen and writes `webview.log` next to the script (`LHR_WEBVIEW_LOG`). GPU drawing is off by default (a black window on managed laptops); set `LHR_WEBVIEW_GPU=1` to turn it on.

If you ever see `ModuleNotFoundError: No module named 'lhr'`:

```powershell
uv sync --reinstall
uv run python -m lhr doctor
```

### First run

Create a project from the top-left menu, then **+ Add folder…** and paste an absolute
Windows path. The left pane lists supported documents in enabled folders
(HTML, Markdown, PDF, Word, text, CSV, Excel, PowerPoint, RTF, OpenDocument, EPUB, notebooks, and a few other text formats).
Click a file to open it in the right pane. **Help** in the title bar lists every supported format and the limits for that format.

Left search filters files whose **contents** match. Right-pane **Find in page** searches
only the open document.

### Data location

| Platform | Default data directory |
|----------|------------------------|
| Windows | `%OneDrive%\Local HTML Reader` (falls back to `%APPDATA%\LocalHtmlReader`) |
| macOS | `~/Library/Application Support/LocalHtmlReader` |
| Linux | `~/.local/share/local-html-reader` |

Override with:

```powershell
$env:LHR_DATA_DIR = "$HOME\MyHtmlReaderData"
uv run python -m lhr serve --open
```

or `uv run python -m lhr serve --data-dir path\to\data`.

### CLI

```powershell
uv run python -m lhr serve --open          # start server (127.0.0.1:8766)
uv run python -m lhr serve --webview       # start server + WebView2 window (Windows)
                                           # Reload: F5  Fullscreen: F11
uv run python -m lhr doctor                # diagnose install
```

## Frontend development

```powershell
# Install Node 20+ once, then:
cd frontend
npm ci
npm run dev          # Vite on :5173, proxies /api and /health to :8766
```

In another terminal:

```powershell
uv run python -m lhr serve --reload   # enables CORS for Vite
```

Build and commit the production bundle (required for clone-and-run):

```powershell
cd frontend; npm ci; npm run build
# commit frontend/dist
```

## Security

- Binds to **127.0.0.1** by default (local only, no auth)
- Do **not** expose the port to the network without adding auth
- Path access is sandboxed under configured documents-root folders
- Prefer full-disk encryption (BitLocker) for data at rest

## Project layout

```text
lhr/                     Python package (FastAPI + CLI)
frontend/                Svelte 5 + Vite SPA
frontend/dist/           Committed production build (clone-and-run)
docs/RUN-Windows11.md    Install & run on Windows 11
start-browser.vbs       Browser launcher (console starts minimized)
start-webview.vbs       WebView2 launcher (splash, webview.log, console minimized)
tests/                   pytest suite
```

## Tests

```powershell
uv sync --extra dev
uv run pytest
```

## License

MIT
