#!/bin/sh
# Home Kitchen — install on a fresh Ubuntu server (VPS) with HTTPS. Run as root:
#   curl -fsSL https://raw.githubusercontent.com/ayazsayz/home-kitchen/uat/deploy/server/install.sh -o install.sh
#   sh install.sh --app-domain uat.example.com --api-domain api-uat.example.com --email you@example.com \
#      [--branch uat] [--tz Asia/Karachi] [--dir /opt/home-kitchen] [--repo https://github.com/ayazsayz/home-kitchen.git]
# Before running: point both domains' DNS "A" records at this server's IP address.
set -e
BRANCH=uat; TZNAME=Asia/Karachi; DIR=/opt/home-kitchen; REPO=https://github.com/ayazsayz/home-kitchen.git
APP_DOMAIN=; API_DOMAIN=; EMAIL=
while [ $# -gt 0 ]; do
  case "$1" in
    --app-domain) APP_DOMAIN="$2"; shift 2 ;;
    --api-domain) API_DOMAIN="$2"; shift 2 ;;
    --email) EMAIL="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    --tz) TZNAME="$2"; shift 2 ;;
    --dir) DIR="$2"; shift 2 ;;
    --repo) REPO="$2"; shift 2 ;;
    *) echo "Unknown option $1"; exit 1 ;;
  esac
done
say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
die() { printf '\033[31m%s\033[0m\n' "$*"; exit 1; }
[ "$(id -u)" = 0 ] || die "Run as root (sudo -i first)."
[ -n "$APP_DOMAIN" ] && [ -n "$API_DOMAIN" ] && [ -n "$EMAIL" ] || die "Give --app-domain, --api-domain and --email."
. /etc/os-release 2>/dev/null; [ "$ID" = ubuntu ] || [ "$ID" = debian ] || die "Ubuntu (22.04/24.04) or Debian is needed."

say "Checking the server"
VIRT=$(systemd-detect-virt 2>/dev/null || echo unknown)
case "$VIRT" in openvz|lxc|lxc-libvirt) die "This server is $VIRT — Docker needs a KVM/VMware/Xen VPS. Ask the host for a KVM plan." ;; esac
MEM=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
DISK=$(df -m / | awk 'NR==2 {print int($4/1024)}')
echo "virtualisation: $VIRT · RAM: ${MEM} MB · free disk: ${DISK} GB"
[ "$MEM" -lt 3500 ] && echo "WARNING: under 4 GB RAM — Supabase needs 4 GB (8 GB for live use). Adding swap helps but it will be slow."
[ "$DISK" -lt 20 ] && die "Need at least 20 GB free disk."
IP=$(curl -fs4 https://api.ipify.org || true)
for d in "$APP_DOMAIN" "$API_DOMAIN"; do
  R=$(getent ahostsv4 "$d" | awk 'NR==1 {print $1}')
  [ "$R" = "$IP" ] || echo "WARNING: $d points to '${R:-nothing}', this server is $IP — HTTPS certificates will fail until DNS is right."
done

say "System updates, firewall, automatic security updates"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get -yq upgrade
apt-get -yq install ca-certificates curl git ufw fail2ban unattended-upgrades
dpkg-reconfigure -fnoninteractive unattended-upgrades
# keep SSH open on whatever port it listens on (some hosts don't use 22)
for P in $(ss -tlnpH 2>/dev/null | awk '/sshd/ {n=split($4,a,":"); print a[n]}' | sort -u) 22; do ufw allow "$P/tcp" >/dev/null; done
ufw allow 80/tcp >/dev/null; ufw allow 443 >/dev/null
ufw --force enable
systemctl enable --now fail2ban >/dev/null 2>&1 || true
timedatectl set-timezone "$TZNAME" 2>/dev/null || true

if [ "$(swapon --show | wc -l)" = 0 ]; then
  say "Adding 4 GB swap (safety net for memory spikes)"
  fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q /swapfile /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  sysctl -q vm.swappiness=10; echo 'vm.swappiness=10' > /etc/sysctl.d/99-hk.conf
fi

if ! command -v docker >/dev/null; then
  say "Installing Docker"
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker
docker compose version >/dev/null || die "Docker Compose plugin missing."
# keep container logs from filling the disk
[ -f /etc/docker/daemon.json ] || { echo '{"log-driver":"json-file","log-opts":{"max-size":"20m","max-file":"5"}}' > /etc/docker/daemon.json; systemctl restart docker; }

say "Getting the code ($BRANCH branch)"
if [ -d "$DIR/.git" ]; then git -C "$DIR" fetch -q origin "$BRANCH" && git -C "$DIR" checkout -q "$BRANCH" && git -C "$DIR" pull -q --ff-only
else git clone -q --branch "$BRANCH" "$REPO" "$DIR"; fi
cd "$DIR"

say "Settings (deploy/.env)"
NEW_ENV=0
[ -f deploy/.env ] || NEW_ENV=1
docker run --rm -v "$DIR:/w" -w /w node:22-alpine node deploy/scripts/setup.mjs --mode docker --tz "$TZNAME" --port 3000
setkv() { # set KEY=VALUE in deploy/.env (adds it when missing)
  if grep -q "^$1=" deploy/.env; then sed -i "s|^$1=.*|$1=$2|" deploy/.env; else printf '%s=%s\n' "$1" "$2" >> deploy/.env; fi
}
grep -q "^############ Server" deploy/.env || printf '\n############ Server (deploy/server/install.sh) ############\n' >> deploy/.env
setkv APP_DOMAIN "$APP_DOMAIN"
setkv API_DOMAIN "$API_DOMAIN"
setkv ACME_EMAIL "$EMAIL"
setkv HK_PUBLIC_SUPABASE_URL "https://$API_DOMAIN"
setkv SUPABASE_PUBLIC_URL "https://$API_DOMAIN"
setkv API_EXTERNAL_URL "https://$API_DOMAIN/auth/v1"
setkv SITE_URL "https://$APP_DOMAIN"
setkv BACKUP_DIR /var/backups/home-kitchen
grep -q "^PLATFORM_SECRET=." deploy/.env || setkv PLATFORM_SECRET "$(openssl rand -hex 32)"
mkdir -p /var/backups/home-kitchen
chmod 600 deploy/.env

say "Building and starting (first time takes 5–15 minutes)"
sh deploy/server/hk up -d --build

say "Waiting for https://$APP_DOMAIN"
i=0; until curl -fs "https://$APP_DOMAIN/admin/login" >/dev/null 2>&1; do
  i=$((i+1)); [ $i -gt 60 ] && { echo "Not answering yet — check: deploy/server/hk ps ; deploy/server/hk logs caddy"; break; }; sleep 10
done

if [ "$NEW_ENV" = 1 ] && [ -t 0 ]; then
  printf "\nCreate the restaurant owner login now? (y/n) "; read -r yn
  if [ "$yn" = y ]; then
    printf "Owner email: "; read -r OE; printf "Owner name: "; read -r ON
    stty -echo 2>/dev/null; printf "Password (8+ characters): "; read -r OP; stty echo 2>/dev/null; echo
    sh deploy/server/hk exec app node deploy/scripts/create-owner.mjs "$OE" "$OP" "$ON"
  fi
fi

say "Done"
echo "App:        https://$APP_DOMAIN   (staff: https://$APP_DOMAIN/admin)"
echo "Settings:   $DIR/deploy/.env  — copy it somewhere safe (password manager). Without it the data can't be restored."
echo "Backups:    /var/backups/home-kitchen (daily). Copy them off the server too — see deploy/server/README.md."
echo "Update:     sh $DIR/deploy/server/update.sh"
