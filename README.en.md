# tdl-webui

[简体中文](README.md)

A **local web dashboard** built around [iyear/tdl](https://github.com/iyear/tdl) (Telegram Downloader). It gives you a three-pane chat-like interface to browse chats, preview images/videos, download selected or bulk media, auto-follow new messages, capture `t.me` links from the clipboard, and browse your local media library.

> **Unofficial third-party wrapper**: This project is not affiliated with Telegram or the author of `iyear/tdl`. It drives the `tdl` binary as a child process. The repository root **bundles the official, unmodified `tdl.exe`** (v0.20.4, SHA-256 verified), and GitHub Releases also provides a Windows zero-setup bundle that includes the official Node.js `node.exe` runtime.

## ✨ Features

- **Three-pane media browser**: Filterable chat sidebar, media bubble stream (images, videos, audio, files, reconstructed album groups), and a right sidebar for jobs / downloaded files.
- **Flexible export ranges**: Load the latest 200 / 500 / 2000 items or all items. Switching chats automatically aborts a slow in-flight export so the serial tdl queue never gets stuck behind stale requests.
- **Full-screen viewer**: Wheel zoom anchored at cursor (25%–800%), drag-to-pan, double-click 1:1 / fit, keyboard navigation; large video playback. A proxy layer fixes `tdl --serve` Range quirks (suffix `bytes=-N` and incomplete closed-range responses).
- **Selective & bulk download with resume**: "Save this" pulls only selected message IDs; multi-select, select-all-videos, custom dir/threads/concurrency/delay. Stopped or failed jobs have a one-click Resume/Retry button (`--skip-same --continue` skips completed files).
- **Download & preview self-healing**: Avoids `--takeout` (bypasses `TAKEOUT_INIT_DELAY` cooldowns and an upstream mutex self-deadlock on certain newer sessions). Watchdog tracks real byte/progress advances (`lastAdvanceAt`) rather than 0B progress-bar redraws, auto-reconnecting once after 90s without data. Auto-warms peer `access_hash` caches in `dl`/`serve` session copies and retries once on peer resolution errors (`CHAT_ID_INVALID`, `failed to get result from ...`, etc.).
- **Auto-follow (`notify` or `auto`)**: Periodically re-export a target chat. First run only sets a baseline; subsequent new items are marked `NEW` or auto-downloaded subject to a size cap.
- **Clipboard link capture**: PowerShell watcher extracts `https://t.me/...` links locally into a deduplicated queue (can be toggled off).
- **In-browser or native-terminal login**: Sign in with `tdl login -T code` inside the modal (via `winpty`) or via the "System terminal" button (no Git required). After login, peer caches for `dl`/`serve` copies are warmed in the background.
- **Real proxy handshake test**: Tests SOCKS5 greeting/auth or HTTP CONNECT to a Telegram DC instead of a bare TCP connect, catching swapped `http://` vs `socks5://` prefixes and 407 auth issues. Proxy credentials are masked in logs/events.
- **12-language UI**: 简体中文, 繁體中文, English, 日本語, 한국어, Español, Français, Deutsch, Português, Русский, العربية (RTL), हिन्दी. Follows the system language by default and can be switched at the top of the "Sign in to tdl / proxy" dialog (applies instantly and is remembered; server-side prompts and errors localize too). To add a language, drop a JSON file with the same keys into `public/i18n/` and register it in `public/i18n.js` and `I18N_LANGS` in `server.js`.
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

### Option A — Zero-setup portable bundle (Recommended for non-developers)

1. Open **Releases**: https://github.com/wucci/tdl-webui/releases and download `tdl-webui-v0.2.0-win-x64.zip`.
2. Extract to any folder (avoid admin-only system folders).
3. Double-click **`start.bat`**. It opens http://127.0.0.1:8787 in your browser automatically.

The ZIP bundles checksum-verified official `node.exe` (Node.js v22.23.4) and `tdl.exe` (tdl v0.20.4). **You do NOT need to install Node.js, download tdl, or install Git.**

### Option B — From source

`git clone` already includes the official `tdl.exe` in the root folder. You only need **Node.js 18+** (22 LTS recommended):

```bash
git clone https://github.com/wucci/tdl-webui.git
cd tdl-webui
node server.js
```

Or double-click `start.bat` (it prefers a local `node.exe` if present, then system `node`).

> `start.bat` runs `taskkill /IM tdl.exe /F` by default to clear leftover processes holding session locks (it never touches `Telegram.exe`). Run `set SKIP_TDL_CLEANUP=1` before `start.bat` if you want to preserve other running tdl jobs.

### Network / Proxy

Your network must be able to reach Telegram servers. Set a proxy in the 「登录 tdl」 modal (format example: `socks5://127.0.0.1:1080` — port `1080` is just an example, use your own proxy port; leave blank for direct connection). Or set `TDL_PROXY` in the environment before starting.

### Sign in to Telegram

Click **「登录 tdl」** at the bottom left. You have two options:

1. **In-browser modal** (`开始登录`): Drives `tdl login -T code` through `winpty` (auto-detected from Git for Windows if installed).
2. **「用系统终端登录」 (System terminal button — no Git or winpty needed)**: Opens a native Windows command prompt window running `tdl login -T code` with your configured proxy. Enter your phone number, code and optional 2FA directly there. Once login finishes, the server detects the completion marker, syncs session copies and refreshes the chat list automatically — no restart required.

If prompted by tdl whether to log out the desktop session, choose **No**.

## ⚙️ Environment Variables

**All environment variables are optional — you can start without setting any of them** (`tdl.exe` is bundled and auto-detected). For daily settings like proxy and download folder, prefer changing them in the web UI and saving; they persist locally.

Set variables in your shell *only* when you want to override a default at launch. Node.js does **not** auto-load `.env` files here; `.env.example` is only a reference snippet.

| Variable (all optional) | Default | Purpose & precedence |
| --- | --- | --- |
| `PORT` | `8787` | Web UI port (bound to `127.0.0.1`) |
| `TDL_SERVE_PORT` | `8081` | Internal `tdl dl --serve` port |
| `TDL_PATH` | Bundled `./tdl.exe` auto-detected | Only needed to use a tdl binary elsewhere. Priority: `TDL_PATH` (if file exists) > `./tdl.exe` > `../tdl.exe` > `PATH` |
| `TDL_PROXY` | `""` (direct) | Initial proxy on first start. Once proxy is saved via the UI, `data/settings.json` takes precedence on subsequent restarts |
| `TDL_MAIN_STORE` | `~/.tdl/data` | Main tdl session directory |
| `TDL_DOWNLOAD_DIR` | `./downloads` | Default download folder |
| `TDL_WINPTY` | Auto-detect Git for Windows | Explicit path to `winpty.exe` |
| `SKIP_TDL_CLEANUP` | unset | Set to `1` to skip `taskkill` in `start.bat` |

## 📁 Repository Layout

```text
server.js          HTTP server, tdl process orchestration, session sync, Range proxy
tdl.exe            Bundled official tdl v0.20.4 (SHA-256 verified)
start.bat          Windows launcher (ASCII-only; prefers local node.exe, then system Node)
clipwatch.ps1      PowerShell clipboard reader (Base64 lines on stdout)
public/            Frontend (index.html, app.js, i18n.js, style.css)
public/i18n/       12 locale JSON files (zh-CN, zh-TW, en, ja, ko, es, fr, de, pt, ru, ar, hi)
scripts/           check-i18n.js locale key/placeholder consistency checker
docs/              Configuration, API and security documentation (Chinese)
LICENSE            GNU AGPL v3
LICENSES/          Node.js license text (for the portable Release bundle)
THIRD_PARTY_NOTICES.md  Provenance, versions, SHA-256 hashes and source links for bundled binaries
```

Runtime-generated folders (`data/`, `storages/`, `downloads/`) are gitignored and must never be committed.

## 🧪 Platform Notes & Known Limitations

- **Windows-first**: Web login, system-terminal login (`cmd.exe` batch helper), clipboard capture (PowerShell `Get-Clipboard`), Explorer reveal (`explorer.exe`) and `start.bat` are Windows-specific.
- In-browser modal login uses `winpty` from Git for Windows when present; the **System terminal** login button works on clean Windows machines without Git installed.
- Some private chats/bots may fail `--serve` preview with `CHAT_ID_INVALID` due to missing peer access-hash caches in tdl; direct download usually still works.
- Very large or unusual codecs/containers (e.g., non-H.264 MKV) may be limited by browser playback support rather than download support.

## 📄 License

Licensed under the **GNU Affero General Public License v3.0 only** (see [LICENSE](LICENSE)), matching upstream [iyear/tdl](https://github.com/iyear/tdl). `tdl` is copyrighted by its respective author. The bundled `tdl.exe` and the Release bundle's `node.exe` are unmodified upstream binaries — provenance, exact SHA-256 hashes, corresponding source links and license notices are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
