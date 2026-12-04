# Notebook backend (PocketBase)

This folder is the source of truth for the server that syncs and shares A5
notebooks. It runs unchanged on this PC for testing and on alfred as
`/srv/apps/notebooks` (EliteDesk guide, Step 7).

| Path | What it is |
|---|---|
| `pb_migrations/` | The schema: `notebooks`, `sections`, `pages`, `files`, and who may read or change them |
| `pb_hooks/` | Server rules: page revisions (`rev`), moves between notebooks, sharing (`/api/a5/share`), clean-up of unused images |
| `pb_public/` | The built web app, served from the same address (`npm run build:server`) |
| `pb_data/` | Database and uploaded images. Not in git; back this up |
| `Dockerfile`, `compose.yaml` | How alfred runs it |
| `bin/`, `.env.local` | Local only: the downloaded PocketBase and test accounts. Not in git |

## Data model

- **notebooks**: owner, title, color, position, page defaults, `editors[]`, `viewers[]`.
- **sections**: notebook, name, color, position.
- **pages**: notebook, section, title, position, orientation, binding, paper, `rev`, `elements` (the drawing).
- **files**: notebook, `fileId` (SHA-1 of the image bytes, as used by the page's image elements), the image. Never changed once uploaded; unused ones are deleted after 30 days.

Ids are made by the app (15 characters of `a-z0-9`) and are the same on every device and on the server.
`position` is a fractional index string, so moving one page changes only that page.

### Who can do what

| | read | change contents | share, delete notebook |
|---|---|---|---|
| owner | ✓ | ✓ | ✓ |
| editor | ✓ | ✓ | |
| viewer | ✓ | | |

Every rule also requires being signed in. Sharing changes only through
`POST /api/a5/share` with `{ notebook, email, role: "editor" | "viewer" | "none" }`
(owner only), and `GET /api/a5/share/{notebook}` lists who has access.
Users can't sign themselves up; you create accounts in the admin UI.

### Page revisions

A new page starts at `rev` 1. An update that changes `elements` must send
`rev` = current + 1, or it fails with **409** and the app asks which copy to
keep. Updates that only change title, position, paper and so on leave `rev` alone.

## Running it on this PC

```sh
npm run server        # downloads PocketBase 0.43.0 into server/bin, serves on 127.0.0.1:8090
npm run seed-users    # once: a superuser and two test users, passwords in server/.env.local
npm run test:server   # checks the rules and hooks against the running server
```

Admin UI: http://127.0.0.1:8090/_/ (superuser from `server/.env.local`).
Other PocketBase commands go through the same script, for example
`node scripts/pocketbase.mjs migrate up`.

## Moving it to alfred

1. Build the web app for the server: `npm run build:server` (fills `pb_public/`).
2. Copy the folder, leaving out local-only files:

   ```sh
   rsync -av --exclude bin --exclude pb_data --exclude .env.local \
     server/ danielle@alfred:/srv/apps/notebooks/
   ```

3. On alfred, follow Step 7b of the guide: `mkdir -p pb_data`,
   `docker compose up -d --build`, create the superuser, advertise `svc:notebooks`.
4. Create accounts in the admin UI (**Collections → users → New record**).

To update later, repeat steps 1–2 and run `docker compose restart`; new
migrations run on start. To move up a PocketBase version, change it in both
`scripts/pocketbase.mjs` and `Dockerfile`, with the new checksums.
