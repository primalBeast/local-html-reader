# Run Local HTML Reader on Windows 11

Step-by-step guide to download everything you need and run the app in a browser on Windows 11.

The app is **100% local** — it does not upload your HTML files. It only reads folders you configure. On Windows it stores *settings* in your OneDrive folder so Windows can sync them if OneDrive is signed in. You only need a browser and a small Python toolchain.

---

## What you will install

| Tool | Required to run the app? | Why |
|------|--------------------------|-----|
| **Git for Windows** | Yes (to clone the repo) | Download the project source |
| **uv** | Yes | Installs Python 3.12+ and app dependencies |
| **A browser** | Yes | Edge is built into Windows 11; Chrome/Firefox also fine |
| **Node.js** | No (only if you edit the UI source) | Rebuild the frontend after code changes |

The production UI is already built and committed in `frontend/dist`, so **you do not need Node.js** just to run the app.

---

## Quick fix: `ModuleNotFoundError: No module named 'lhr.cli'`

The app package lives at the repo root (`lhr\cli.py`). Reinstall from a fresh pull:

```powershell
git pull
uv sync --reinstall
uv run python -m lhr serve --open
```

If import still fails, set PYTHONPATH to the repo root:

```powershell
$env:PYTHONPATH = (Get-Location).Path
uv run python -m lhr serve --open
```

---

## 1. Install Git for Windows

1. Download the installer:  
   **[https://git-scm.com/download/win](https://git-scm.com/download/win)**
2. Run it. Defaults are fine for most people.
   - Recommended: enable **“Git from the command line and also from 3rd-party software”**
3. Close and reopen any open terminals after install.

Verify in **PowerShell** or **Windows Terminal**:

```powershell
git --version
```

---

## 2. Install uv (Python package runner)

**uv** downloads a modern Python and manages the app’s virtual environment. You do **not** need to install Python from python.org first.

### Option A — PowerShell (recommended)

Open **Windows Terminal** or **PowerShell** and run:

```powershell
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
```

Close and reopen the terminal so `uv` is on your `PATH`.

### Option B — WinGet

```powershell
winget install --id=astral-sh.uv -e
```

Then reopen the terminal.

Verify:

```powershell
uv --version
```

Docs: [https://docs.astral.sh/uv/](https://docs.astral.sh/uv/)

> Avoid relying on random system Python installs. Always start this app with `uv run …`.

---

## 3. Clone the repository

In PowerShell:

```powershell
cd $HOME\Documents
git clone https://github.com/primalBeast/local-html-reader.git
cd local-html-reader
```

If you already have a copy:

```powershell
cd path\to\local-html-reader
git pull
```

---

## 4. Install the app (Python deps)

Easiest: double-click **`install.cmd`** in the repo folder. It installs **uv** if needed, sets `UV_SYSTEM_CERTS=1`, runs `uv sync --system-certs` so uv uses the Windows certificate store, and checks that the app and UI bundle are present.

Or from the project root in PowerShell:

```powershell
$env:UV_SYSTEM_CERTS = "1"
uv sync --system-certs
```

This creates a `.venv` folder and installs FastAPI, uvicorn, and the rest of the backend.

Optional health check:

```powershell
uv run python -m lhr doctor
```

Use `uv run python -m lhr` for every command. `uv run lhr` starts `.venv\Scripts\lhr.exe`, and Application Control blocks that unsigned stub (`os error 4551`). `python.exe` is signed.

---

## 5. Start the web app

Easiest: double-click **`start-browser.vbs`**. It starts the server and opens the browser. The helper console starts minimized; restore **Local HTML Reader** from the taskbar for logs. Leave that window open while you use the app. If something is already listening on port 8766, it only opens http://127.0.0.1:8766.

**WebView2 window (no browser tab):** double-click **`start-webview.vbs`**. A splash screen appears while the app starts (a second launch within 30 seconds does not flash another splash). The helper console is minimized to the taskbar; restore **Local HTML Reader** there to read logs. The launcher writes `webview.log` next to the script. Or:

```powershell
uv run python -m lhr serve --webview
```

That is the same local server. Close the WebView2 window to stop (if this process started the server). `--open` still opens Edge/Chrome as before. Do not pass both; `--webview` wins.

The WebView2 window has no Windows title bar. Resize from the outer edges. Minimize / maximize / close are on the right of the app toolbar. Maximize fills the monitor work area and leaves the taskbar visible (same as a normal Windows app). **F11** toggles fullscreen. **F5** reloads the UI. **Alt+F4** also quits.

Or browser mode:

```powershell
uv run python -m lhr serve --open
```

- Server binds to **http://127.0.0.1:8766** (local only)
- `--open` tries to open your default browser (Edge is fine)
- `--webview` opens a WebView2 app window instead
- If the browser does not open, go to: [http://127.0.0.1:8766](http://127.0.0.1:8766)

Leave the PowerShell window open while you use the app (browser mode). Stop the server with **Ctrl+C**, or close the WebView2 window.

### Daily start (after the first setup)

Double-click **`start-browser.vbs`** (browser) or **`start-webview.vbs`** (WebView2, console minimized), or:

```powershell
cd D:\dev\doc-reader   # your clone path
uv run python -m lhr serve --open
# or
uv run python -m lhr serve --webview
```

---

## 6. First-run behavior

On first start the app has **no project folders**. Create a project from the top-left menu, then **+ Add folder…** and paste an absolute Windows path (for example `D:\Notes\html`). The left pane shows that folder tree (HTML, Markdown, PDF, Word, text, CSV, Excel, PowerPoint, RTF, OpenDocument, EPUB, and notebooks). Click a file to open it in the larger right pane. **Help** in the title bar lists every format and the limits for that format.

The left search box looks **inside** those files and hides files that do not contain the text. The right-pane **Find in page** box searches only the open document (Ctrl+F).

Document files are **not copied**. They stay on disk.

### Where settings are stored (Windows)

```text
%OneDrive%\Local HTML Reader\
```

Typical full path:

```text
C:\Users\<YourName>\OneDrive\Local HTML Reader\
```

An older AppData copy is moved here automatically on first start. If OneDrive is not available, the app falls back to `%APPDATA%\LocalHtmlReader\`.

Optional override (PowerShell session):

```powershell
$env:LHR_DATA_DIR = "$HOME\MyHtmlReaderData"
uv run python -m lhr serve --open
```

---

## Optional: develop / rebuild the frontend

Only needed if you change files under `frontend\src\`.

1. Install **Node.js 20 LTS** from:  
   **[https://nodejs.org/](https://nodejs.org/)**  
   (or `winget install OpenJS.NodeJS.LTS`)
2. Rebuild:

   ```powershell
   cd frontend
   npm ci
   npm run build
   cd ..
   ```

3. Restart `uv run python -m lhr serve --open`.

---

## Troubleshooting

| Problem | What to try |
|---------|-------------|
| `No module named 'lhr.cli'` | `git pull` then `uv sync --reinstall` |
| `os error 4551` (Application Control blocked `lhr.exe`) | Run `uv run python -m lhr …`, or double-click `install.cmd` / `start-browser.vbs` (they already do) |
| `uv` not recognized | Double-click `install.cmd`, or close and reopen Terminal; confirm with `uv --version` |
| Port already in use | `netstat -ano \| findstr :8766` then `taskkill /PID <pid> /F` |
| Blank or old UI | Hard refresh in Edge: **Ctrl+Shift+R** |
| Folder add fails | Path must be an existing **absolute** directory |

---

## Next

- Project overview: [../README.md](../README.md)
