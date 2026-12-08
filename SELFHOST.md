# Self-hosted ChartDB (auth + SQLite storage)

This fork adds a small Node backend so a team can run ChartDB internally:

- Email/password accounts, limited to company email domains.
- New accounts must be approved by an admin. Admins can disable users and reset passwords.
- Diagrams are stored on the server in a single SQLite file.
- Diagrams are visible to everyone by default (read-only for non-owners). Owners can make them private. Non-owners can "Make a copy".

The backend has no runtime dependencies. It uses Node 24 built-ins (`node:http`, `node:sqlite`, `node:crypto`) and runs TypeScript directly through Node's type stripping.

## Run with Docker

```bash
docker compose -f docker-compose.selfhost.yml up -d --build
```

Edit the environment in `docker-compose.selfhost.yml` first. The app is served on port 8080.

## Configuration

| Variable                | Default            | Description                                                                         |
| ----------------------- | ------------------ | ----------------------------------------------------------------------------------- |
| `ALLOWED_EMAIL_DOMAINS` | _(empty)_          | Comma-separated domains allowed to register, e.g. `acme.com`. Empty allows any domain. |
| `ADMIN_EMAIL`           |                    | Bootstrap admin, created on start if no active admin exists.                        |
| `ADMIN_PASSWORD`        |                    | Password for the bootstrap admin (min 8 characters). Never overwrites an existing account's password. |
| `PORT`                  | `3000`             | HTTP port.                                                                          |
| `DATA_DIR`              | `./data`           | Directory for `chartdb.sqlite`.                                                     |
| `STATIC_DIR`            | `./dist`           | Built frontend.                                                                     |
| `COOKIE_SECURE`         | `false`            | Set `true` when served over HTTPS.                                                  |
| `SESSION_TTL_DAYS`      | `30`               | Session lifetime.                                                                   |
| `MAX_BODY_MB`           | `20`               | Maximum diagram upload size.                                                        |
| `OPENAI_API_KEY`, `OPENAI_API_ENDPOINT`, `LLM_MODEL_NAME` |  | Optional, passed to the browser as in the upstream image. |

## Local development

```bash
# Terminal 1: API on :3000
ADMIN_EMAIL=admin@acme.test ADMIN_PASSWORD=admin-pass-123 ALLOWED_EMAIL_DOMAINS=acme.test npm run server:dev

# Terminal 2: Vite with /api proxied to :3000
VITE_SERVER_MODE=true npm run dev
```

Tests and type checks:

```bash
npm run test:server
npm run typecheck:server
```

## How storage works

The editor still writes to IndexedDB, which now acts as a local cache. `ServerSyncStorageProvider` (`src/context/server-sync-context/`) wraps the Dexie provider:

- After each change it waits about 1.5 s, then `PUT`s the whole diagram as one JSON snapshot together with the `version` it last saw.
- If someone else saved in the meantime, the server returns `409`. The navbar then shows **Conflict** and asks which version to keep.
- Opening a diagram pulls the latest server snapshot into IndexedDB. If the server is unreachable, it falls back to the cached copy.
- Diagrams that exist only in a browser's IndexedDB (created before the server was set up) appear in **Open diagram** as "This browser only". Opening one uploads it, and the current user becomes its owner.

Without `SERVER_MODE`, the app behaves exactly like upstream ChartDB.

## Backup

Copy `chartdb.sqlite` while the server is stopped, or run `sqlite3 chartdb.sqlite ".backup backup.sqlite"` while it is running. The database uses WAL mode.
