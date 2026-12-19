#!/bin/sh
# App container start. With HK_MIGRATE_ON_START=true (Coolify and other single-container hosts, where there's no
# separate "migrate" service) the database tables are created / updated first. Docker Compose installs keep using
# their migrate service and leave this off.
case "$HK_MIGRATE_ON_START" in
  1|true|yes) sh /app/deploy/scripts/migrate.sh || echo "WARNING: database update failed — the app starts anyway, see the lines above" ;;
esac
exec node server.js
