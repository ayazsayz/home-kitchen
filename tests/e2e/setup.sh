#!/usr/bin/env bash
# Builds a throw-away test database and starts PostgREST + the Supabase stand-in.
# Uses the standard PG* variables (PGHOST, PGPORT, PGUSER, PGPASSWORD) for an admin connection; TEST_DB names the database.
set -euo pipefail
cd "$(dirname "$0")"
ROOT=../..
DB=${TEST_DB:-kitchen_test}
export PGDATABASE=postgres
psql -qX -c "drop database if exists $DB" -c "create database $DB"
export PGDATABASE=$DB
# roles are cluster-wide: create them once
psql -qXtAc "select 1 from pg_roles where rolname='authenticator'" | grep -q 1 || psql -qX -v ON_ERROR_STOP=1 -c "$(grep -E '^create role|^grant anon' stub.sql)"
psql -qX -v ON_ERROR_STOP=1 -f <(grep -vE '^create role|^grant anon' stub.sql)
psql -qX -v ON_ERROR_STOP=1 -f $ROOT/supabase/schema.sql
for f in $ROOT/supabase/migrations/*.sql; do psql -qX -v ON_ERROR_STOP=1 -f "$f"; done
psql -qX -v ON_ERROR_STOP=1 -f seed.sql
echo "database $DB ready"

# PostgREST
PGRST=${PGRST_BIN:-./bin/postgrest}
if [ ! -x "$PGRST" ]; then
  mkdir -p bin
  curl -sSL https://github.com/PostgREST/postgrest/releases/download/v12.2.3/postgrest-v12.2.3-linux-static-x64.tar.xz | tar -xJ -C bin
  PGRST=./bin/postgrest
fi
HOSTPART=${PGHOST:-127.0.0.1}; [[ "$HOSTPART" == /* ]] && HOSTPART="%2F${HOSTPART#/}" && HOSTPART="${HOSTPART//\//%2F}"
cat > /tmp/pgrst-test.conf <<CONF
db-uri = "postgres://authenticator:authenticator@${HOSTPART}:${PGPORT:-5432}/$DB"
db-schemas = "public"
db-anon-role = "anon"
jwt-secret = "${JWT_SECRET:-test-secret-test-secret-test-secret-123}"
server-port = ${PGRST_PORT:-3001}
CONF
nohup "$PGRST" /tmp/pgrst-test.conf > /tmp/pgrst-test.log 2>&1 &
nohup node gateway.js > /tmp/gateway-test.log 2>&1 &
for i in $(seq 1 30); do curl -sf "http://127.0.0.1:${GATEWAY_PORT:-54321}/rest/v1/settings?select=id" -H "apikey: x" >/dev/null 2>&1 && break; sleep 1; done
node keys.js > $ROOT/.env.local
echo "PostgREST + gateway up; .env.local written"
