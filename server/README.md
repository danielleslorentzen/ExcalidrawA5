# Notebook backend (PocketBase)

This folder is the source of truth for the server that syncs and shares A5
notebooks. It runs unchanged on this PC for testing and on your home server as
`/srv/apps/notebooks` (see the server setup guide).

| Path | What it is |
|---|---|
| `pb_migrations/` | The schema: `notebooks`, `sections`, `pages`, `files`, and who may read or change them |
| `pb_hooks/` | Server rules: page revisions (`rev`), moves between notebooks, sharing (`/api/a5/share`), clean-up of unused images |
| `pb_public/` | The built web app, served from the same address (`npm run build:server`) |
| `pb_data/` | Database and uploaded images. Not in git; back this up |
| `Dockerfile`, `compose.yaml` | How the server runs it |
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

## Moving it to the server (first time)

In the commands below, `<server>` is the server's name on your tailnet and `<user>`
your login there.

1. Build the web app for the server: `npm run build:server` (fills `pb_public/`).
2. Copy the folder with your own login, leaving out local-only files (Git Bash has no
   `rsync`, so this uses `tar` over `ssh`):

   ```sh
   tar -czf - -C server --exclude=./bin --exclude=./pb_data --exclude=.env.local --exclude=deploy.local.json . \
     | ssh <user>@<server> "mkdir -p /srv/apps/notebooks && tar -xzf - -C /srv/apps/notebooks"
   ```

3. On the server, from that folder: `mkdir -p pb_data`,
   `docker compose up -d --build`, create the superuser, advertise `svc:notebooks`.
4. Create accounts in the admin UI (**Collections → users → New record**).

## Deploying updates from this PC

`npm run deploy:server` builds the app and sends `pb_public/`, `pb_migrations/`
and `pb_hooks/` to the server with a separate **deploy key**, `~/.ssh/a5_deploy` on this
PC (no passphrase, so it can run unattended). On the server, that key can do one thing:
run `/usr/local/bin/a5-deploy` ([`deploy/a5-deploy.sh`](deploy/a5-deploy.sh)). It:

- accepts only those three folders, holding plain files (no links, no `..` paths) and
  swaps them in; `compose.yaml` and the `Dockerfile` are never changed by it, because
  editing them could hand the container (and so the key) the whole machine;
- when the schema changed, stops the app, keeps a copy of `pb_data` as
  `pb_data.before-<date>` (the last three), and starts it so the migration runs;
- when only server rules changed, restarts the app; for web-app changes alone, restarts nothing;
- checks the app answers before reporting success.

The key gets no shell, no port forwarding and works only from tailnet addresses. Server
rules (`pb_hooks`) run inside PocketBase with access to its data, so the key can change
what the notebook app does, but nothing else on the server.

### Setting it up on the server (once)

1. Copy the script over and install it as root:

   ```sh
   scp server/deploy/a5-deploy.sh <user>@<server>:/tmp/
   ssh <user>@<server> "sudo install -m 755 -o root -g root /tmp/a5-deploy.sh /usr/local/bin/a5-deploy && rm /tmp/a5-deploy.sh"
   ```

2. On the server, add this as one line to `~/.ssh/authorized_keys`, with the key from
   `~/.ssh/a5_deploy.pub` on this PC at the end:

   ```text
   restrict,command="/usr/local/bin/a5-deploy",from="100.64.0.0/10,fd7a:115c:a1e0::/48" ssh-ed25519 AAAA… a5-deploy
   ```

3. From this PC, check that the key can't do anything else. This should print
   `a5-deploy: this key can only deploy (got: whoami)`:

   ```sh
   ssh -i ~/.ssh/a5_deploy -o IdentitiesOnly=yes <user>@<server> whoami
   ```

4. Tell the deploy script where to go, in `server/deploy.local.json` (not in git).
   `key` is optional and defaults to `~/.ssh/a5_deploy`:

   ```json
   { "host": "<server>", "user": "<user>" }
   ```

5. Deploy: `npm run deploy:server`.

Changes to `compose.yaml` or the `Dockerfile` (a new PocketBase version, say) still go by
hand with your own login: copy them over, then `docker compose up -d --build`. To move up
a PocketBase version, change it in both `scripts/pocketbase.mjs` and `Dockerfile`, with
the new checksums.
