<div align="center">
  <img src="internal/server/static/icons/logo.svg" alt="Local Content Share Logo" width="200">
  <h1>Local Content Share</h1>

  <a href="https://github.com/Tanq16/local-content-share/actions/workflows/release.yaml"><img alt="Build Workflow" src="https://github.com/Tanq16/local-content-share/actions/workflows/release.yaml/badge.svg"></a>&nbsp;<a href="https://github.com/Tanq16/local-content-share/releases"><img alt="GitHub Release" src="https://img.shields.io/github/v/release/Tanq16/local-content-share"></a>&nbsp;<a href="https://hub.docker.com/r/tanq16/local-content-share"><img alt="Docker Pulls" src="https://img.shields.io/docker/pulls/tanq16/local-content-share"></a><br><br>
  <a href="#features">Features</a> &bull; <a href="#install">Install</a> &bull; <a href="#usage">Usage</a> &bull; <a href="#notes">Notes</a>
</div>

---

Local Content Share is a self-hosted web app for sharing snippets, files, quick tasks, and organized links across users and devices. It embeds all frontend assets in one Go binary so it works offline without third-party CDNs. It is built for trusted teams and households on a shared workspace, not as a public cloud drive.

## Features

- **Dashboard**: Share Markdown snippets (with syntax highlighting and Mermaid diagrams) and upload files via drag-and-drop, clipboard paste, file picker, or the PWA Share Target.
- **Inline media viewers**: Preview images, videos (with range seeking), and PDFs full screen without leaving the app, or copy direct download links.
- **Bulk operations and expiry**: Pin cards to the top, sort and filter by type, set preset or custom UTC expirations, and bulk-download selected items as a ZIP archive.
- **Quick Tasks**: Track short checklists in the Dashboard sidebar with one-click completion and clear-done actions.
- **Resources**: Organize links into nested slash-separated paths with fuzzy path autocomplete, live search, and on-demand server-side health checks.
- **Multi-user auth, admin view, and agent tokens**: Separates a dedicated admin account (managing users, workspace read/write access, lockouts, tokens, app settings, and the auth log without viewing user data) from user accounts with cookie sessions, optional TOTP two-factor auth, and scoped (`all` or `read`) Bearer tokens.
- **Live sync and backup**: Server-Sent Events keep open browsers in sync automatically, and Settings supports JSON export and import for both snippets and resources.
- **Self-contained PWA**: Ships dark (Catppuccin Mocha) and light themes, custom cursor and caret controls, and fully embedded fonts, icons, and libraries.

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

`settings.json` in the `-config` directory stores persistent app preferences managed by the admin in **Settings**. Omitted or invalid keys fall back to their defaults.

| Key | Default | Description |
|---|---|---|
| `defaultExpiry` | `"never"` | Default expiration preset for new snippets, uploads, and shared items (`"1h"`, `"4h"`, `"1d"`, `"1w"`, `"1m"`, or `"never"`) |

### Agent tokens and API access

Users create Bearer tokens in **Settings > Agent tokens** (`lcs_<id>_<secret>`) and pass them in `Authorization: Bearer <token>`. A token inherits its owner's workspace access capped by its scope: `all` allows read and write endpoints (`/api/drafts`, `/api/tasks`, `/api/links`, `/api/settings`, `/api/events`, `/files/{id}`, `/download/{id}`), while `read` allows read-only routes (including `POST /api/drafts/zip`) and returns `403` on writes. Tokens never reach `/api/auth/*` account routes or `/api/admin/*` routes.

### Shortcuts

- `/` focuses search on Dashboard or Resources.
- `n` focuses the snippet composer on Dashboard.
- `Cmd/Ctrl+V` anywhere on Dashboard pastes files to upload or text into the composer.
- `Escape` closes popovers, modals, and mobile drawers.

## Notes

- **Storage layout**: `settings.json`, `users.json`, `sessions.json`, `tokens.json`, and `spaces.json` are stored at `0600` in `-config`, while `drafts.json`, `tasks.json`, `links.json`, and uploaded file blobs (`blobs/<id>.blob`, with original filenames kept in metadata) are stored atomically in `-data`.
- **Admin isolation and lockout**: The admin account manages users, memberships, tokens, app settings, and the auth log and cannot read or write workspace records. User accounts lock after 10 failed sign-in or password checks until the admin resets their password; the admin account never locks.
- **Session cookies and HTTPS**: Session cookies are `Secure`, `HttpOnly`, and `SameSite=Lax`. They work on `http://localhost` and behind an HTTPS reverse proxy, expire after 24 hours idle or 7 days total, and do not log in over plain HTTP on a non-localhost LAN IP.
- **Admin recovery**: If the admin password is lost, remove the admin entry from `users.json` in `-config` and restart the server to generate a new setup token while keeping all users, memberships, and data intact.
- **Expiration behavior**: Expirations are stored in UTC and displayed in each browser's local timezone. Items past their expiration move behind a collapsed divider on the Dashboard until extended or deleted.
- **Reverse proxies**: Disable proxy request and response buffering and raise the maximum body size (such as `client_max_body_size 1G; proxy_buffering off; proxy_request_buffering off;` in Nginx) so SSE updates and large file uploads stream without delay.
- **Upload limits**: Multipart uploads stream directly to disk with a 1 GiB per-request limit.
