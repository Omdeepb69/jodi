#!/usr/bin/env bash
# Prepares a fresh Ubuntu 22.04 or 24.04 server (Arm or x86) to run Jodi, then keeps it running.
# Run it once from inside your clone, with sudo:
#
#   git clone https://github.com/<you>/jodi && cd jodi && sudo server/provision.sh
#
# It installs Docker, adds swap, sets the kernel limit Elasticsearch needs, turns on security
# updates, and installs three systemd units for the user who ran sudo:
#   jodi.service        starts Jodi and its tunnel at boot
#   jodi-sync.timer     every 5 minutes, points the website at the tunnel's current address
#   jodi-backup.timer   every night at 03:30 UTC, backs up the drawings (keeps 14)
# Nothing is opened to the internet: visitors arrive through the Cloudflare tunnel, which dials out.
# Safe to run again.
set -euo pipefail

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || fail "run it with sudo: sudo server/provision.sh"
user=${SUDO_USER:-}
[[ -n $user && $user != root ]] || fail "run it with sudo from your own account, not as root, so Jodi doesn't run as root."
repo=$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)
home=$(getent passwd "$user" | cut -d: -f6)
. /etc/os-release
[[ ${ID:-} == ubuntu ]] || echo "Note: this was written for Ubuntu; you have ${PRETTY_NAME:-an unknown system}."

say "1. Packages and security updates"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -yq ca-certificates curl git openssl unattended-upgrades
dpkg-reconfigure -fnoninteractive unattended-upgrades

say "2. Docker"
if ! command -v docker >/dev/null; then
  # Docker's own installer: adds their apt repository and installs Engine and Compose.
  curl -fsSL https://get.docker.com | sh
fi
usermod -aG docker "$user"
systemctl enable --now docker
if [[ ! -f /etc/docker/daemon.json ]]; then
  # Caps container logs, so a chatty week can't fill the disk.
  cat > /etc/docker/daemon.json <<'JSON'
{ "log-driver": "local", "log-opts": { "max-size": "20m", "max-file": "3" } }
JSON
  systemctl restart docker
fi

say "3. Memory and kernel"
if ! swapon --show | grep -q .; then
  fallocate -l 4G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo "Added 4 GB of swap."
fi
cat > /etc/sysctl.d/90-jodi.conf <<'CONF'
# Elasticsearch maps many files; Cassandra and the databases prefer RAM to swap.
vm.max_map_count = 262144
vm.swappiness = 10
CONF
sysctl --system >/dev/null

say "4. Keeping Jodi running"
cat > /etc/systemd/system/jodi.service <<UNIT
[Unit]
Description=Jodi and its tunnel
Requires=docker.service
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
User=$user
WorkingDirectory=$repo/server
ExecStart=$repo/server/live.sh start
ExecStartPost=-$repo/server/live.sh sync
ExecStop=$repo/server/live.sh stop
TimeoutStartSec=900

[Install]
WantedBy=multi-user.target
UNIT
for job in sync backup; do
  cat > "/etc/systemd/system/jodi-$job.service" <<UNIT
[Unit]
Description=Jodi: live.sh $job
After=jodi.service

[Service]
Type=oneshot
User=$user
WorkingDirectory=$repo/server
ExecStart=$repo/server/live.sh $job
UNIT
done
cat > /etc/systemd/system/jodi-sync.timer <<'UNIT'
[Unit]
Description=Point the website at the tunnel's current address

[Timer]
OnBootSec=3min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
UNIT
cat > /etc/systemd/system/jodi-backup.timer <<'UNIT'
[Unit]
Description=Back up Jodi's drawings every night

[Timer]
OnCalendar=*-*-* 03:30:00 UTC
Persistent=true

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable jodi.service jodi-sync.timer jodi-backup.timer >/dev/null
echo "Installed jodi.service, jodi-sync.timer and jodi-backup.timer (they start once setup is done)."

say "5. A key for pointing the website at this server"
key="$home/.ssh/jodi_deploy"
if [[ ! -f $key ]]; then
  sudo -u "$user" mkdir -p "$home/.ssh"
  sudo -u "$user" ssh-keygen -q -t ed25519 -N "" -C "jodi server" -f "$key"
fi
remote=$(sudo -u "$user" git -C "$repo" remote get-url origin 2>/dev/null || true)
if [[ $remote =~ github\.com[:/]([^/]+)/([^/]+)$ ]]; then
  owner=${BASH_REMATCH[1]} name=${BASH_REMATCH[2]%.git}
  sudo -u "$user" git -C "$repo" remote set-url origin "git@github.com:$owner/$name.git"
  sudo -u "$user" git -C "$repo" config core.sshCommand "ssh -i $key -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new"
fi

say "Done. Three steps left"
cat <<TEXT
1. Let this server update your site, and nothing else: on GitHub open
   ${owner:+https://github.com/$owner/$name/settings/keys/new}${owner:-your repo's Settings, Deploy keys, Add deploy key},
   tick "Allow write access", and paste:

$(cat "$key.pub")

2. Log out and back in (so your account may use Docker), then:
     cd $repo && ./setup.sh

3. Start it now, and from now on at every boot:
     sudo systemctl start jodi jodi-sync.timer jodi-backup.timer
TEXT
