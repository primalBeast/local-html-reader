# Local HTML Reader — agent notes

## Tooling

- Use **uv only** for Python. Never system Python (`python`, `py`, `pip`).
- Commands: `uv sync`, `uv sync --extra dev`, `uv run python -m lhr …`, `uv run pytest`.
- Shell is **PowerShell** on Windows.
- **GitHub MCP**, not `gh` CLI (not installed on this machine).

## Runtime

- Bind **127.0.0.1** only. Default port **8766**. No auth.
- Do not expose the port. Warn if `--host` is not loopback.
- Data dir is app settings/index only (`LHR_DATA_DIR` / `%OneDrive%\Local HTML Reader`). HTML files stay where they are on disk.
- Path sandbox: never serve or list files outside configured documents-root folders. Reject `..`, absolute paths, and symlink escapes.

## Frontend

- Svelte 5 + Vite 6 + TypeScript in `frontend/`.
- **Commit `frontend/dist`** after UI changes so clone-and-run works without Node.
- `.gitignore` must **not** ignore `frontend/dist`.
- GitHub MCP file commits choke above ~80–100k. Keep production JS split with `manualChunks` if bundles get large. Prefer `git push` over MCP file-by-file for `dist`.

## Windows

- `start-browser.vbs` and `start-webview.vbs` are the double-click entrypoints. They launch `runtime\python\python.exe -s -m lhr serve` (`--open` or `--webview`) with `PYTHONPATH` set to the repo root and `runtime\site-packages`. There is no `uv` or `install.cmd` step for that copy. `start-browser.vbs` opens the browser when port 8766 is already serving this copy's `/health` version. `start-webview.vbs` shows the splash and writes `webview.log`. Both consoles start minimized (`SW_SHOWMINNOACTIVE`).
- A source checkout still uses `uv run python -m lhr …`. Windows Application Control blocks the unsigned `.venv\Scripts\lhr.exe` stub (`os error 4551`). The bundled `runtime\python\python.exe` is the Windows app interpreter.
- Refresh PATH for `%USERPROFILE%\.local\bin` (uv) before calling `uv`.
- `install.cmd` uses `uv sync --system-certs` / `UV_SYSTEM_CERTS=1` (works on home PCs too). `--native-tls` and `UV_NATIVE_TLS` are deprecated.

## GitHub

- When the user asks to **commit and push**, first add a dated entry to `RELEASE-NOTES.html` in the project root describing those changes (same HTML style as existing notes). Include that file in the commit, then push.

## Continuity

This project is tracked in the private ledger `primalBeast/grok-projects` under slug `local-html-reader`.

Before substantial work, read these files on branch `main`:

- `PROTOCOL.md`
- `projects/local-html-reader/RESUME.md`
- `projects/local-html-reader/project.json`
- `projects/local-html-reader/DECISIONS.md`

Obey recorded decisions. Do not relitigate them unless the user explicitly reverses one, and then append the reversal to `DECISIONS.md`.

Before the session ends, update the packet using the session-close ritual in `PROTOCOL.md`. Commit the ledger separately from product code.

Never copy secrets, tokens, or `.env` values into the ledger. Secret names and where they live belong in `project.json`.
