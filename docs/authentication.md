# Authentication and Access Control

Local Content Share uses built-in multi-user authentication stored as local JSON files under `-config`, with no anonymous mode and no external identity provider.

## First-run setup

When no admin account exists, the server generates a one-time setup token and logs it to stderr under `setup_token`.

1. Start the server and read the token from the log (for Docker, run `docker logs local-content-share`).
2. Open the app in a browser and submit the setup token, an admin username, and a password.
3. The server creates the admin account, invalidates the setup token, and starts a session.

Usernames must match `^[a-z0-9._-]{1,32}$` and cannot be `root`, `admin`, `administrator`, `user`, `guest`, `test`, or `lcs`. Passwords must be at least 12 characters long and are hashed with Argon2id (`m=65536, t=3, p=4`), capped at two concurrent hashes.

## Accounts and workspace access

The admin account is isolated from workspace data. It sees only **Users**, **Activity**, and **Settings** (app-wide defaults), and any request from the admin to drafts, tasks, links, or events returns `404`.

Regular accounts are created by the admin in **Users**. Each user holds one membership level on the shared workspace:

| Access | Permissions |
|---|---|
| `write` | Read, create, edit, upload, and delete drafts, tasks, and resources |
| `read` | View, download, ZIP, export, and subscribe to live updates; write requests return `404` |
| `none` | Signed in to account settings only; workspace requests return `404` and active SSE streams close immediately |

Creating a user or resetting a password returns a one-time 26-character temporary password and sets `must_change_password`. The user cannot reach the workspace until they choose a new password during sign-in.

## Lockout

Non-admin accounts lock after 10 failed sign-in, TOTP code, or current-password checks. A locked user receives `403` only after submitting their real password, so failed probes never reveal whether a username exists.

Locked accounts stay locked until the admin runs **Reset password** in **Users**, which clears the lockout, revokes existing sessions, and issues a new temporary password. The admin account never locks.

## Two-factor authentication (TOTP)

TOTP is optional for every user and admin and is never forced.

- **Enrollment**: Open **Settings**, start two-factor setup, scan the QR code or enter the base32 secret in an authenticator app, and confirm with a 6-digit code.
- **Sign-in behavior**: Standard RFC 6238 SHA-1 TOTP with 30-second steps and a one-step clock window. Accepted steps are saved in `totp_last_step` to block code replay. A pending sign-in allows 3 code attempts before restarting, and TOTP runs before any forced password change.
- **Removal and reset**: Users remove their own TOTP in **Settings** by confirming their password. The admin can reset a user's TOTP in **Users** without viewing the secret.

## Sessions and cookies

- **Session cookie (`lcs_session`)**: 32 random bytes stored server-side only as a SHA-256 digest in `sessions.json`. Set with `Secure`, `HttpOnly`, and `SameSite=Lax`.
- **Lifetimes**: Sessions expire after 24 hours idle or 7 days total. Pending multi-step logins use an in-memory `lcs_login` cookie with a 5-minute lifetime.
- **Revocation**: Changing a password revokes all other sessions for that user. Logging out, resetting a password, revoking sessions, or deleting a user closes active SSE streams immediately.

Because `lcs_session` carries the `Secure` attribute, browsers accept it on `http://localhost`, `http://127.0.0.1`, and any `https://` origin, and reject it on plain HTTP LAN addresses. See [docs/exposing.md](exposing.md) for HTTPS reverse proxy setup.

## Storage and audit log

All auth files live inside `-config` (`0700` directory, `0600` files) and save atomically via write-temp-then-rename:

- `users.json`: Accounts, Argon2id hashes, lockout counters, and optional TOTP secrets.
- `sessions.json`: SHA-256 session digests and timestamps.
- `tokens.json`: SHA-256 digests and metadata for agent Bearer tokens.
- `spaces.json`: Workspace memberships (`shared`).

Auth events (`setup.completed`, `login.success`, `login.failure`, `account.locked`, `password.changed`, `password.reset`, `mfa.enrolled`, `mfa.reset`, `session.revoked`, `token.created`, `token.revoked`, `user.created`, `user.deleted`) log to stderr and stay in memory (last 500 events) for the admin **Activity** view.

## Admin recovery

If the admin password is lost, there is no network reset flow:

1. Stop Local Content Share.
2. Open `users.json` in `-config` and delete the admin account entry (`"admin": true`).
3. Start the server, read the newly logged `setup_token`, and recreate the admin account.

Existing users, workspace memberships, tokens, and files in `-data` remain intact.

## References

- Reverse proxy and HTTPS setup: [docs/exposing.md](exposing.md)
- Agent Bearer tokens and API endpoints: [docs/api.md](api.md)
