#!/bin/sh
# The only thing the A5 deploy key can run on the server (it is the key's
# forced command in ~/.ssh/authorized_keys, so whatever command the client
# asks for, this runs instead).
#
# It reads a gzipped tar of pb_public/, pb_migrations/ and pb_hooks/ on stdin
# and swaps those folders into the notebooks app. compose.yaml and the
# Dockerfile are never touched: changing them could give the container (and
# so the key) access to the whole machine, so they're updated by hand.
#
# Migrations changed  → the app is stopped, pb_data is copied aside (the last 3 copies
#                       are kept, as pb_data.before-<date>), and it starts again.
# Hooks changed       → the container restarts.
# Only the web app    → nothing restarts.
#
# Install (once, on the server):
#   sudo install -m 755 -o root -g root a5-deploy.sh /usr/local/bin/a5-deploy
set -eu

APP=${A5_DEPLOY_TEST_APP:-/srv/apps/notebooks}
MAX_BYTES=300000000 # the upload is refused past ~300 MB
PARTS="pb_public pb_migrations pb_hooks"

log() { echo "a5-deploy: $*" >&2; }
fail() { log "$*"; exit 1; }

case "${SSH_ORIGINAL_COMMAND:-deploy}" in
  deploy) ;;
  *) fail "this key can only deploy (got: ${SSH_ORIGINAL_COMMAND})" ;;
esac

[ -f "$APP/compose.yaml" ] || fail "$APP/compose.yaml is missing"
STAGE=$(mktemp -d "$APP/.deploy.XXXXXX")
trap 'rm -rf "$STAGE"' EXIT

# Unpack into a staging folder next to the app (same disk, so the swap is a rename).
head -c "$MAX_BYTES" | tar -xzf - -C "$STAGE" --no-same-owner --no-same-permissions || fail "couldn't unpack the upload"

# Only the three folders, holding only plain files and folders.
for entry in "$STAGE"/* "$STAGE"/.[!.]* "$STAGE"/..?*; do
  [ -e "$entry" ] || [ -L "$entry" ] || continue
  name=$(basename "$entry")
  case " $PARTS " in
    *" $name "*) [ -d "$entry" ] && [ ! -L "$entry" ] || fail "$name must be a folder" ;;
    *) fail "refusing $name: only $PARTS can be deployed" ;;
  esac
done
odd=$(find "$STAGE" ! -type f ! -type d | head -n 1)
[ -z "$odd" ] || fail "refusing ${odd#"$STAGE"/}: links and special files aren't allowed"
for part in $PARTS; do [ -d "$STAGE/$part" ] || fail "the upload has no $part folder"; done
[ -f "$STAGE/pb_public/index.html" ] || fail "pb_public/index.html is missing"
chmod -R u=rwX,go=rX "$STAGE"

changed() { ! diff -rq "$APP/$1" "$STAGE/$1" >/dev/null 2>&1; }
migrations=no; hooks=no
changed pb_migrations && migrations=yes
changed pb_hooks && hooks=yes

compose() { docker compose --project-directory "$APP" -f "$APP/compose.yaml" "$@"; }
# Runs a command as root in the app folder (keeps the last three pb_data copies).
as_root() { docker run --rm -v "$APP:/app" -w /app alpine:3.22 sh -c "$1"; }

if [ "$migrations" = yes ]; then
  log "schema changed: stopping the app and keeping a copy of pb_data"
  compose stop
  # pb_data belongs to root (the container's user), so copy it from a throwaway container.
  snap="pb_data.before-$(date +%Y%m%d-%H%M%S)"
  if ! as_root "if [ -d pb_data ]; then cp -a pb_data $snap; fi; ls -1d pb_data.before-* 2>/dev/null | sort | head -n -3 | xargs -r rm -rf"; then
    compose start
    fail "couldn't copy pb_data, so nothing was changed"
  fi
fi

for part in $PARTS; do
  rm -rf "$APP/$part.old"
  [ -e "$APP/$part" ] && mv "$APP/$part" "$APP/$part.old"
  mv "$STAGE/$part" "$APP/$part"
  rm -rf "$APP/$part.old"
done
log "updated $PARTS"

if [ "$migrations" = yes ]; then
  compose start
elif [ "$hooks" = yes ]; then
  log "server rules changed: restarting"
  compose restart
fi

# Wait for the app to answer (migrations run on start).
i=0
until curl -fsS -m 5 http://127.0.0.1:8090/api/health >/dev/null 2>&1; do
  i=$((i + 1))
  [ "$i" -lt 30 ] || fail "the app isn't answering on 127.0.0.1:8090 after the deploy: check 'docker compose logs' in $APP"
  sleep 2
done
log "done (schema changed: $migrations, server rules changed: $hooks)"
