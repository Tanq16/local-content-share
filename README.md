<div align="center">
  <img src="internal/server/static/icons/logo.svg" alt="Local Content Share Logo" width="200">
  <h1>Local Content Share</h1>

  <a href="https://github.com/Tanq16/local-content-share/actions/workflows/release.yaml"><img alt="Build Workflow" src="https://github.com/Tanq16/local-content-share/actions/workflows/release.yaml/badge.svg"></a>&nbsp;<a href="https://github.com/Tanq16/local-content-share/releases"><img alt="GitHub Release" src="https://img.shields.io/github/v/release/Tanq16/local-content-share"></a>&nbsp;<a href="https://hub.docker.com/r/tanq16/local-content-share"><img alt="Docker Pulls" src="https://img.shields.io/docker/pulls/tanq16/local-content-share"></a><br><br>
  <a href="#features">Features</a> &bull; <a href="#screenshots">Screenshots</a> &bull; <a href="#install">Install</a> &bull; <a href="#usage">Usage</a> &bull; <a href="#notes">Notes</a>
</div>

---

Local Content Share is a self-hosted web app for sharing snippets, files, quick tasks, and organized links across devices and users. It embeds all frontend assets in one Go binary so it works offline without third-party CDNs. It is built for trusted teams and households on a shared workspace, not as a public cloud drive.

## Features

- **Dashboard**: Share Markdown snippets (with syntax highlighting, interactive checklists, and Mermaid diagrams) and upload files via drag-and-drop, clipboard paste, file picker, or the PWA Share Target.
- **Inline media viewers**: Preview raster images, videos (with range seeking), and PDFs full screen without leaving the app, or download files and snippets directly.
- **Bulk operations and expiry**: Pin cards to the top, sort and filter by type, set preset or custom UTC expirations, and download selected items as a ZIP archive.
- **Quick Tasks**: Track short checklists in the Dashboard sidebar with one-click completion and clear-done actions.
- **Resources**: Organize links into collapsible nested paths with fuzzy path autocomplete, live search, and on-demand server-side health checks.
- **Multi-user auth and agent tokens**: Separates an isolated admin account (managing users, workspace access, lockouts, tokens, app settings, and the auth log) from user accounts with cookie sessions, optional TOTP two-factor auth, and scoped (`all` or `read`) Bearer tokens.
- **Live sync and backup**: Server-Sent Events keep open browsers in sync automatically, and Settings supports JSON export and import for snippets and resources.
- **Self-contained PWA**: Ships dark (Catppuccin Mocha) and light themes with embedded fonts, icons, and libraries.

## Screenshots

<details>
<summary>Click to expand</summary>

### Dashboard

| Desktop | Mobile |
| :---: | :---: |
| <img src="assets/dashboard-desktop.png" alt="Dashboard desktop" width="100%" /> | <img src="assets/dashboard-mobile.png" alt="Dashboard mobile" width="100%" /> |

### Light theme

| Desktop | Mobile |
| :---: | :---: |
| <img src="assets/dashboard-light-desktop.png" alt="Dashboard light theme desktop" width="100%" /> | <img src="assets/dashboard-light-mobile.png" alt="Dashboard light theme mobile" width="100%" /> |

### Resources

| Desktop | Mobile |
| :---: | :---: |
| <img src="assets/resources-desktop.png" alt="Resources desktop" width="100%" /> | <img src="assets/resources-mobile.png" alt="Resources mobile" width="100%" /> |

### Admin

| Desktop | Mobile |
| :---: | :---: |
| <img src="assets/admin-desktop.png" alt="Admin desktop" width="100%" /> | <img src="assets/admin-mobile.png" alt="Admin mobile" width="100%" /> |

</details>

## Install

### Docker

```bash
mkdir -p $HOME/.local-content-share/config $HOME/.local-content-share/data
```
```bash
docker run -d --name local-content-share \
  -p 8080:8080 \
  -v $HOME/.local-content-share/config:/config \
  -v $HOME/.local-content-share/data:/data \
  tanq16/local-content-share:latest
```

Read the first-run setup token from the container log and open `http://localhost:8080` to create the admin account:

```bash
docker logs local-content-share
```

On Linux, add `--user "$(id -u):$(id -g)"` so files in the mounted folders stay owned by your user. The same setup as a compose file:

```yaml
services:
  local-content-share:
    image: tanq16/local-content-share:latest
    container_name: local-content-share
    user: "${PUID:-0}:${PGID:-0}" # on Linux, set PUID and PGID in .env
    restart: unless-stopped
    ports:
      - "8080:8080"
    volumes:
      - ./config:/config # change as needed
      - ./data:/data # change as needed
    environment:
      - TZ=UTC
```

### Binary

Download the binary for Linux or macOS (`amd64` or `arm64`) from the [latest release](https://github.com/Tanq16/local-content-share/releases/latest), make it executable, and run it:

```bash
chmod +x local-content-share-linux-amd64
./local-content-share-linux-amd64 -listen 0.0.0.0:8080
```

### Building from source

Requires Go 1.27+, `make`, and `curl`:

```bash
git clone https://github.com/Tanq16/local-content-share.git
cd local-content-share
make build
```

## Usage

### Flags

| Flag | Default | Description |
|---|---|---|
| `-config` | `~/.config/local-content-share` | Directory holding `settings.json` and auth state (`users.json`, `sessions.json`, `tokens.json`, `spaces.json`; Docker sets `/config`) |
| `-data` | `./data` | Directory holding `drafts.json`, `tasks.json`, `links.json`, and uploaded file blobs (Docker sets `/data`) |
| `-listen` | `127.0.0.1:8080` | Address and port the HTTP server binds to (Docker sets `0.0.0.0:8080`) |
| `-trusted-proxies` | `127.0.0.0/8,::1/128` | Comma-separated CIDR list of reverse proxies trusted to supply `X-Forwarded-For` for auth event logging |
| `-debug` | `false` | Emit debug-level logs to stderr |

### Configuration

`settings.json` in `-config` stores persistent workspace preferences managed by the admin in **Settings**. Omitted or invalid keys fall back to their defaults.

| Key | Default | Description |
|---|---|---|
| `defaultExpiry` | `"never"` | Default expiration preset for new snippets, uploads, and shared items (`"1h"`, `"4h"`, `"1d"`, `"1w"`, `"1m"`, or `"never"`) |

### Authentication and API

First-run setup creates one admin account using the token printed to stderr. The admin creates user accounts, sets `write`, `read`, or `none` workspace access, resets passwords or MFA, and views the auth log. See [docs/authentication.md](docs/authentication.md) for lockout, TOTP, cookie lifetimes, and admin recovery.

Users can create Bearer agent tokens (`lcs_<id>_<secret>`) with `all` or `read` scope in **Settings > Agent tokens** for scripts and automation. See [docs/api.md](docs/api.md) for endpoints, payload limits, and `curl` examples.

### Shortcuts

- `/` focuses search on Dashboard or Resources.
- `n` focuses the snippet composer on Dashboard.
- `Cmd/Ctrl+V` anywhere on Dashboard pastes files to upload or text into the composer.
- `Escape` closes popovers, modals, and mobile drawers.

## Notes

- **Storage layout**: Auth state and `settings.json` are saved at `0600` in `-config` (`0700`). Workspace records (`drafts.json`, `tasks.json`, `links.json`) and uploaded blobs (`blobs/<id>.blob`, with original filenames in metadata) are written atomically in `-data`.
- **HTTPS and reverse proxies**: The server listens on plain HTTP at `/`. Because session cookies set `Secure`, remote access requires HTTPS behind a reverse proxy with buffering disabled and at least a `1G` body limit. See [docs/exposing.md](docs/exposing.md) for Caddy, Nginx, and `-trusted-proxies` examples.
- **Admin isolation and recovery**: The admin account never reads or writes workspace data (`404`). To recover a lost admin password, delete the admin entry from `users.json` in `-config` and restart; details are in [docs/authentication.md](docs/authentication.md).
- **Expiration behavior**: Expirations are stored in UTC and displayed in each browser's local timezone. Expired items move behind a collapsed divider on the Dashboard until extended or deleted.
- **Uploads and inline previews**: Multipart uploads stream to disk with a 1 GiB per-request limit. Raster images, PDFs, and MP4/WebM/Ogg videos render inline with `X-Content-Type-Options: nosniff`; all other files download as attachments.
