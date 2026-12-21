# API and Agent Tokens

Automation scripts, CLI tools, and agents authenticate with Bearer tokens created by non-admin users in **Settings > Agent tokens**.

## Authentication and scopes

Pass the token in the `Authorization` header on every request:

```http
Authorization: Bearer lcs_<id>_<secret>
```

Tokens are shown once at creation, stored server-side only as SHA-256 digests, and optionally expire after a chosen number of days.

| Scope | Allowed operations |
|---|---|
| `all` | Read and write workspace routes, capped by the token owner's workspace membership (`write`, `read`, or `none`) |
| `read` | Read-only workspace routes (including `POST /api/drafts/zip`); write routes return `403` |

Admin accounts cannot create agent tokens (`403`). Tokens can never access `/api/auth/*` account routes or `/api/admin/*` routes (`403`). Revoking a token or setting its owner's workspace access to `none` closes active `/api/events` streams immediately.

## Request size limits

| Payload | Limit |
|---|---|
| Standard JSON requests (tasks, links, settings, bulk IDs) | 64 KiB |
| Snippet create and update JSON (`/api/drafts`) | 2 MiB |
| JSON import (`/api/drafts/import`, `/api/links/import`) | 8 MiB |
| Multipart file uploads (`/api/drafts`, `/share-target`) | 1 GiB |

## Endpoints

### Drafts and files

| Method and path | Access | Description |
|---|---|---|
| `GET /api/drafts` | Read | List all snippets and uploaded file metadata |
| `POST /api/drafts` | Write | Create a snippet (`application/json`) or upload files (`multipart/form-data`) |
| `PUT /api/drafts/{id}` | Write | Update `title`, `content`, `color`, `pinned`, or `expiresAt` (`null` clears expiry) |
| `DELETE /api/drafts/{id}` | Write | Delete one draft and its stored blob |
| `POST /api/drafts/bulk-delete` | Write | Delete multiple drafts (`{"ids": [...]}`) |
| `POST /api/drafts/zip` | Read | Stream a ZIP archive for selected IDs (`{"ids": [...]}`) |
| `GET /api/drafts/export` | Read | Export snippets as `{"drafts": [...]}` |
| `POST /api/drafts/import` | Write | Import snippets from an array or `{"drafts": [...]}` |
| `GET /files/{id}` | Read | Serve an uploaded file inline for allowed media types (`image/{png,jpeg,gif,webp,avif}`, `application/pdf`, `video/{mp4,webm,ogg}`) or as attachment otherwise |
| `GET /download/{id}` | Read | Download a file blob or snippet (`.md`) as an attachment |

### Tasks

| Method and path | Access | Description |
|---|---|---|
| `GET /api/tasks` | Read | List all quick tasks |
| `POST /api/tasks` | Write | Create a task (`{"text": "..."}`) |
| `PUT /api/tasks/{id}` | Write | Update `text` and/or `done` |
| `DELETE /api/tasks/{id}` | Write | Delete one task |
| `POST /api/tasks/clear-done` | Write | Remove all completed tasks |

### Resources (Links)

| Method and path | Access | Description |
|---|---|---|
| `GET /api/links` | Read | List all organized resources |
| `POST /api/links` | Write | Create a link (`name`, `url`, `description`, `path` string array) |
| `PUT /api/links/{id}` | Write | Update a link (changing `url` resets health to `unknown`) |
| `DELETE /api/links/{id}` | Write | Delete a link |
| `POST /api/links/{id}/check` | Write | Run an on-demand server-side health check (blocks link-local, metadata, multicast, and public-to-internal redirects while allowing direct LAN checks) |
| `GET /api/links/export` | Read | Export links as `{"links": [...]}` |
| `POST /api/links/import` | Write | Import links from an array or `{"links": [...]}` |

### Settings, events, and health

| Method and path | Access | Description |
|---|---|---|
| `GET /api/settings` | Any authenticated | Read persistent workspace preferences (`defaultExpiry`) |
| `GET /api/events` | Read | Subscribe to Server-Sent Events (`change`, `ready`, `reset`); supports `Last-Event-ID` or `?after=` with a 128-event backlog |
| `GET /api/health` | Public | Liveness check returning `{"status":"ok"}` |

## Examples

Create a pinned Markdown snippet with an expiration timestamp:

```bash
curl -sS -X POST https://share.example.com/api/drafts \
  -H "Authorization: Bearer $LCS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "Deploy notes",
    "content": "- [ ] Verify migrations\n- [ ] Check /api/health",
    "color": "teal",
    "pinned": true,
    "expiresAt": "2026-12-31T23:59:00Z"
  }'
```

Upload one or more files with an optional UTC expiration:

```bash
curl -sS -X POST https://share.example.com/api/drafts \
  -H "Authorization: Bearer $LCS_TOKEN" \
  -F "expiresAt=2026-12-31T23:59:00Z" \
  -F "files=@./diagram.png"
```

Add a resource under a nested path:

```bash
curl -sS -X POST https://share.example.com/api/links \
  -H "Authorization: Bearer $LCS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Caddy Docs",
    "url": "https://caddyserver.com/docs/",
    "description": "Reverse proxy reference",
    "path": ["Homelab", "Networking"]
  }'
```

Stream live change notifications:

```bash
curl -N -H "Authorization: Bearer $LCS_TOKEN" \
  https://share.example.com/api/events
```

## Status codes

| Code | Meaning |
|---|---|
| `400` | Invalid JSON, missing required field, or invalid URL/timestamp |
| `401` | Missing, expired, or invalid Bearer token or session |
| `403` | Token scope is `read` on a write route, or token hit an account/admin route |
| `404` | Record does not exist, or the token owner lacks required workspace membership |
| `413` | Request body exceeded the route's size limit |

## References

- Accounts, memberships, and token management: [docs/authentication.md](authentication.md)
