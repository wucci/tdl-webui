# tdl-webui

[简体中文](README.md)

A **local web dashboard** built around [iyear/tdl](https://github.com/iyear/tdl) (Telegram Downloader). It gives you a three-pane chat-like interface to browse chats, preview images/videos, download selected or bulk media, auto-follow new messages, capture `t.me` links from the clipboard, and browse your local media library.

> **Unofficial third-party wrapper**: This project is not affiliated with Telegram or the author of `iyear/tdl`. It drives the `tdl` binary as a child process. **The `tdl` executable is NOT bundled in this repository.**

## ✨ Features

- **Three-pane media browser**: Filterable chat sidebar, media bubble stream (images, videos, audio, files, reconstructed album groups), and a right sidebar for jobs / downloaded files.
- **Flexible export ranges**: Load the latest 200 / 500 / 2000 items or all items. Switching chats automatically aborts a slow in-flight export so the serial tdl queue never gets stuck behind stale requests.
- **Full-screen viewer**: Wheel zoom anchored at cursor (25%–800%), drag-to-pan, double-click 1:1 / fit, keyboard navigation; large video playback. A proxy layer fixes `tdl --serve` Range quirks (suffix `bytes=-N` and incomplete closed-range responses).
- **Selective & bulk download**: "Save this" downloads only the selected message IDs (no accidental full-list or whole-album pull), multi-select, select-all-videos, configurable download directory, threads, parallel jobs and anti-flood delay.
- **Auto-follow (`notify` or `auto`)**: Periodically re-export a target chat. The first run only establishes a baseline; subsequent new items are marked `NEW` or auto-downloaded subject to a size cap. Designed for chats with self-destruct timers.
- **Clipboard link capture**: A small PowerShell watcher (`clipwatch.ps1`) reads clipboard text locally, extracts `https://t.me/...` links and queues deduplicated downloads. Can also be toggled off or fed URLs manually.
- **In-browser login**: Sign in with `tdl login -T code` (phone → code → optional 2FA) in a modal. This creates an **independent Telegram session** instead of sharing the Telegram Desktop auth key.
- **Proxy settings in UI**: Set and TCP-test a proxy (`socks5`, `socks5h`, `http`, `https`, or leave blank for direct). Proxy credentials in URLs are masked in logs and login events.
- **Zero third-party npm dependencies**: Pure Node.js built-in modules on the backend, vanilla HTML/CSS/JS on the frontend. No `npm install` needed.

## ⚠️ Responsible Use & Privacy

1. **Back up only content you have the right to save.** Respect copyright law, chat rules and Telegram's Terms of Service. Having technical access to restricted chats does not automatically grant legal redistribution or archiving rights.
2. **Server-deleted files cannot be recovered.** Once Telegram deletes a message/file server-side, no client can download it. Auto-follow only downloads files *before* they expire.
3. **Localhost only.** The server binds exclusively to `127.0.0.1` and has **no authentication layer**. Never expose it via reverse proxies, port forwarding or tunnels.
4. **Session files are account keys.** Never share or commit `~/.tdl/`, `storages/` (runtime session copies) or `data/` (exported chat manifests, titles, IDs and settings). `.gitignore` excludes them by default.
5. **Telegram rate limits.** Keep task delays at ≥1s (≥2s for bulk jobs) and auto-follow intervals at ≥60s to reduce the risk of Flood Wait restrictions.

See [docs/SECURITY.md](docs/SECURITY.md) for the full security model (Chinese).

## 🏗️ How It Works

- **Three isolated session copies**: tdl uses BoltDB, which allows only one process per database file. `server.js` copies `~/.tdl/data/default` into `storages/{query,dl,serve}` (tracked by a `size:mtime` fingerprint in `storages/.synced`) so chat queries, downloads and media streaming never lock each other out.
- **Independent login session**: Importing Telegram Desktop's `tdata` auth key into tdl and running both simultaneously can cause update-sequence conflicts (observed as `CLIENT_RESPONSE_PARSE_FAILED` in Telegram Desktop). Web login therefore uses `-T code` to register a separate session.
- **Pseudo-terminal for login**: `tdl login -T code` uses interactive survey prompts that fail over plain pipes. On Windows the server drives it through Git for Windows' bundled `winpty.exe`.

## 🚀 Quick Start (Windows)

### Prerequisites

- **Node.js** 18+ (tested on Node 22 LTS): https://nodejs.org/ — or drop a portable `node.exe` into the project folder.
- **tdl** binary (tested against `v0.20.4`): download from https://github.com/iyear/tdl/releases and verify its SHA-256 against the release `checksums.txt`.
- **Git for Windows**: https://git-scm.com/download/win — needed for `winpty.exe` if you want to log in from the web UI.
- Network access to Telegram DCs (a working proxy configured in the UI if your network blocks direct Telegram connections).

### Steps

1. **Clone the repository**

   ```bash
   git clone https://github.com/wucci/tdl-webui.git
   cd tdl-webui
   ```

2. **Locate `tdl`**

   Either place `tdl.exe` in the project directory (next to `server.js`) or its parent directory, make sure `tdl` is on `PATH`, or set `TDL_PATH` explicitly:

   ```powershell
   $env:TDL_PATH = "D:\tools\tdl\tdl.exe"
   # Optional: leave unset or "" for a direct connection. Port 1080 below is only a format example.
   $env:TDL_PROXY = "socks5://127.0.0.1:1080"
   ```

3. **Run**

   Double-click `start.bat`, or run:

   ```bash
   node server.js
   ```

   Then open http://127.0.0.1:8787.

   > `start.bat` runs `taskkill /IM tdl.exe /F` by default to clear leftover processes holding session locks (it never touches `Telegram.exe`). Set `SKIP_TDL_CLEANUP=1` first if you have other tdl jobs you want to keep running.

4. **Sign in from the UI**

   Click **「登录 tdl」** at the bottom left. Enter your proxy first if required (leave blank for direct connection), click **开始登录**, and provide your international phone number (`+country code...`), verification code and 2FA password if prompted.

   Alternatively, run `tdl login -T code` once in a terminal (with your proxy flag if needed) and then start this server so it copies the session store.

## ⚙️ Environment Variables

Node.js does **not** auto-load `.env` files here; set variables in your shell before starting. `.env.example` is provided as a reference snippet.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8787` | Web UI port (bound to `127.0.0.1`) |
| `TDL_SERVE_PORT` | `8081` | Internal `tdl dl --serve` port |
| `TDL_PATH` | Auto-detect `./`, `../`, then `PATH` | Path to the `tdl` executable |
| `TDL_PROXY` | `""` (direct) | Proxy for tdl commands. Saved UI settings in `data/settings.json` override this after first save |
| `TDL_MAIN_STORE` | `~/.tdl/data` | Main tdl session directory |
| `TDL_DOWNLOAD_DIR` | `./downloads` | Default download folder |
| `TDL_WINPTY` | Auto-detect Git for Windows | Explicit path to `winpty.exe` |
| `SKIP_TDL_CLEANUP` | unset | Set to `1` to skip `taskkill` in `start.bat` |

## 📁 Repository Layout

```text
server.js          HTTP server, tdl process orchestration, session sync, Range proxy
start.bat          Windows launcher (ASCII-only)
clipwatch.ps1      PowerShell clipboard reader (Base64 lines on stdout)
public/            Frontend (index.html, app.js, style.css)
docs/              Configuration, API and security documentation (Chinese)
LICENSE            GNU AGPL v3
```

Runtime-generated folders (`data/`, `storages/`, `downloads/`) are gitignored and must never be committed.

## 🧪 Platform Notes & Known Limitations

- **Windows-first**: Web login (`winpty`), clipboard capture (PowerShell `Get-Clipboard`), Explorer reveal (`explorer.exe`) and `start.bat` are Windows-specific. Core browsing/downloading may work on other platforms with manual CLI login, but is not officially supported.
- Some private chats/bots may fail `--serve` preview with `CHAT_ID_INVALID` due to missing peer access-hash caches in tdl; direct download usually still works.
- Very large or unusual codecs/containers (e.g., non-H.264 MKV) may be limited by browser playback support rather than download support.

## 📄 License

Licensed under the **GNU Affero General Public License v3.0 only** (see [LICENSE](LICENSE)), matching upstream [iyear/tdl](https://github.com/iyear/tdl). `tdl` is copyrighted by its respective author.
