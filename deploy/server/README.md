# Install on a server (VPS) with HTTPS — Docker + self-hosted Supabase

For a public server (e.g. A1S Hosting, Contabo, DigitalOcean). It runs the same Docker install as a shop PC
(`APP_MODE=docker`, Supabase in Docker), plus **HTTPS** (Caddy + Let's Encrypt), a firewall, swap, automatic
security updates and daily backups. Nothing but ports 22, 80 and 443 is open to the internet.

## What the server needs
- **KVM** VPS (not OpenVZ/LXC — Docker won't run), **Ubuntu 24.04** (or 22.04), **root / SSH** access.
- **4 GB RAM minimum, 8 GB recommended**, 2+ CPU cores, 40 GB+ disk. The installer checks this.

## 1. DNS (example: itechouse.com, UAT)
At the place that manages **itechouse.com**'s DNS, add two **A records** pointing to the server's IP:

| Name | Type | Value |
|---|---|---|
| `uat` | A | `<server IP>` |
| `api-uat` | A | `<server IP>` |

→ `uat.itechouse.com` (the app) and `api-uat.itechouse.com` (Supabase API for browsers).
If the domain is on Cloudflare, set both to **DNS only** (grey cloud) so the certificates can be issued.
Wait until `ping uat.itechouse.com` shows the server IP (minutes; sometimes up to an hour).

## 2. Install (on the server, as root)
```sh
ssh root@<server IP>
curl -fsSL https://raw.githubusercontent.com/ayazsayz/home-kitchen/uat/deploy/server/install.sh -o install.sh
sh install.sh --app-domain uat.itechouse.com --api-domain api-uat.itechouse.com --email you@itechouse.com --branch uat --tz Asia/Karachi
```
It: checks the server → updates Ubuntu, firewall (22/80/443), fail2ban, automatic security updates, 4 GB swap →
installs Docker → clones the `uat` branch to `/opt/home-kitchen` → makes `deploy/.env` (random passwords and keys) →
builds and starts everything with HTTPS → asks for the **owner login**.
First run takes 5–15 minutes. Then open **https://uat.itechouse.com/admin**.

**Copy `/opt/home-kitchen/deploy/.env` somewhere safe** (password manager). It holds the database password and keys —
without it a backup can't be restored. (`scp root@<server IP>:/opt/home-kitchen/deploy/.env .`)

## 3. Optional settings
Edit `/opt/home-kitchen/deploy/.env`, then `sh deploy/server/hk up -d` (variables starting with `NEXT_PUBLIC_` need
`sh deploy/server/hk up -d --build`). For example:
- card payments, summary email: `PAYMENT_PROVIDER`, `STRIPE_SECRET_KEY` / `ZIINA_API_KEY`, `RESEND_API_KEY`, `SUMMARY_FROM`
- Google map at checkout: `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` (rebuild)
- platform portal and billing: `PLATFORM_SUPER_ADMINS`, `PLATFORM_HOST`, `BILLING_*` … (see `docs/multi-restaurant.md`).
  `PLATFORM_SECRET` is already made by the installer.
  For the portal on its own address add an A record (e.g. `admin-uat`) and a block for it in `deploy/server/Caddyfile`.

## Everyday commands (in /opt/home-kitchen)
| | |
|---|---|
| Status | `sh deploy/server/hk ps` |
| Logs | `sh deploy/server/hk logs -f app` (or `caddy`, `db`, `auth`) |
| Restart the app | `sh deploy/server/hk restart app` |
| Update to the latest `uat` | `sh deploy/server/update.sh` (backup first, then pull, rebuild, migrate) |
| Another owner | `sh deploy/server/hk exec app node deploy/scripts/create-owner.mjs email "password" "Name"` |
| Backup now | `sh deploy/server/hk exec scheduler sh /app/deploy/scripts/backup.sh` |
| Restore (replaces all data) | `sh deploy/server/hk exec scheduler sh /app/deploy/scripts/restore.sh <file>.sql.gz yes` |

## Database dashboard (Supabase Studio)
Not on the internet on purpose. From your own computer:
```sh
ssh -L 8000:127.0.0.1:8000 root@<server IP>
```
then open http://localhost:8000 — user/password: `DASHBOARD_USERNAME` / `DASHBOARD_PASSWORD` in `deploy/.env`.
Direct Postgres (e.g. DBeaver) the same way with `-L 5432:127.0.0.1:5432`.

## Backups
- Daily at `BACKUP_TIME` to `/var/backups/home-kitchen` (kept `BACKUP_KEEP_DAYS` days): database + photos.
- **Keep copies off the server** — if the server dies, its disk goes with it. Simplest: pull them to your PC weekly
  (`scp -r root@<server IP>:/var/backups/home-kitchen .`), or use your host's backup/snapshot add-on, or sync to object
  storage (rclone → Cloudflare R2 / Backblaze).
- Test a restore once in a while on a spare server.

## Moving data from Supabase Cloud
This installs a **fresh, empty** UAT. To bring the current UAT data across (restaurants, menu, orders, logins),
that's a separate step (dump from Supabase Cloud → restore here) — ask before doing it on live data.

## How it fits together
`deploy/server/compose.yml` is added on top of `deploy/docker-compose.yml` (the `hk` script passes both):
- `caddy` — HTTPS on 80/443: `APP_DOMAIN` → app, `API_DOMAIN` → Supabase API (`/auth`, `/rest`, `/storage`,
  `/realtime`, `/graphql` only; Studio stays private).
- app (3000), API gateway (8000) and Postgres pooler (5432/6543) are bound to `127.0.0.1` only — Docker would
  otherwise open them past the firewall.
- The browser reaches Supabase at `https://API_DOMAIN` (`HK_PUBLIC_SUPABASE_URL`, built into the app); the app
  server uses `http://kong:8000` inside Docker.
- The scheduler also runs the platform billing job daily at `BILLING_TIME` (08:00).

## Alternative: Coolify
If the server runs **Coolify**, don't use `install.sh` (both want ports 80/443). Instead, in one Coolify project:
1. **Supabase** one-click service, with "Connect to predefined network" on, and the `supabase-envoy` domain set to
   `https://api.<your domain>:8000`. Set `DISABLE_SIGNUP=true`, `ENABLE_EMAIL_AUTOCONFIRM=true`,
   `GOTRUE_SITE_URL=https://<app domain>`.
2. **App**: public repo, branch `uat`, build pack **Dockerfile**, port 3000, domain `https://<app domain>`,
   "Connect to predefined network" on. Environment (build + runtime):
   `APP_MODE=docker`, `HK_MIGRATE_ON_START=true`, `NEXT_PUBLIC_SUPABASE_URL=https://api.<domain>`,
   `NEXT_PUBLIC_SUPABASE_ANON_KEY` (= `SERVICE_SUPABASEANON_KEY`), `NEXT_PUBLIC_AUTH_COOKIE=sb-hk-auth-token`,
   `SUPABASE_INTERNAL_URL=http://supabase-envoy-<service uuid>:8000`, `SUPABASE_SERVICE_ROLE_KEY` (= `SERVICE_SUPABASESERVICE_KEY`),
   `POSTGRES_HOST=supabase-db-<service uuid>`, `POSTGRES_PASSWORD` (= `SERVICE_PASSWORD_POSTGRES`), `CRON_SECRET`,
   `PLATFORM_SECRET`, `TZ`. The image updates the database on every start (`HK_MIGRATE_ON_START`).
3. **Persistent storage** `/backups` and **scheduled tasks** (times are the server's time zone):
   `wget -qO- --header="Authorization: Bearer $CRON_SECRET" http://127.0.0.1:3000/api/cron/daily-summary`,
   the same for `/api/cron/billing`, and `sh /app/deploy/scripts/backup.sh`.
