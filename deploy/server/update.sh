#!/bin/sh
# Home Kitchen server — update to the latest code of the installed branch (keeps all data, backup first).
set -e
cd "$(dirname "$0")/../.."
BRANCH=$(git rev-parse --abbrev-ref HEAD)
echo "Backup before updating…"
sh deploy/server/hk exec -T scheduler sh /app/deploy/scripts/backup.sh
git pull -q --ff-only origin "$BRANCH"
sh deploy/server/hk up -d --build --remove-orphans
docker image prune -f >/dev/null
echo "Updated to $(git log -1 --format='%h %s'). New database changes were applied automatically."
