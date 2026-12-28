#!/usr/bin/env bash
# Sets up Jodi on this computer: checks the tools, creates passwords, builds and starts the server.
# Safe to run again. It never replaces existing passwords or deletes drawings.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

usage() {
  cat <<'TEXT'
Usage: ./setup.sh [--site https://you.github.io] [--local]

  --site   The address your website is served from, without a path.
           The default comes from this repo's GitHub remote.
  --local  Don't open a public tunnel. Use this to try Jodi on one computer.
TEXT
}
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }

site="" local_only=false
while (($#)); do
  case "$1" in
    --site) site="${2:-}"; [[ -n $site ]] || fail "--site needs an address."; shift 2 ;;
    --local) local_only=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage; exit 2 ;;
  esac
done

say "1. Checking tools"
for tool in docker openssl curl; do
  command -v "$tool" >/dev/null || fail "$tool is not installed. See \"What you need\" in README.md."
done
docker info >/dev/null 2>&1 || fail "Docker isn't running, or your user may not use it. Try: docker info"
version=$(docker compose version --short 2>/dev/null | sed 's/^v//') || fail "Docker Compose v2 is not installed."
[[ $(printf '%s\n2.24.4\n' "$version" | sort -V | head -1) == 2.24.4 ]] || fail "Docker Compose $version is too old. Jodi needs 2.24.4 or newer."
memory_gb=$(awk '/MemTotal/ {print int($2 / 1048576)}' /proc/meminfo 2>/dev/null || echo "")
if [[ -n $memory_gb ]] && ((memory_gb < 6)); then echo "Warning: $memory_gb GB of memory. Jodi's ten services want about 5 GB; expect swapping."; fi
free_gb=$(df -Pk "$(docker info --format '{{.DockerRootDir}}' 2>/dev/null)" 2>/dev/null | awk 'NR==2 {print int($4 / 1048576)}' || true)
if [[ -n $free_gb ]] && ((free_gb < 10)); then echo "Warning: only $free_gb GB of disk is free for Docker. Plan for 10 GB or more."; fi
command -v node >/dev/null || echo "Note: Node.js is missing. The server doesn't need it, but building the website does."
echo "Docker Compose $version is fine."

say "2. Settings and passwords"
if [[ -z $site ]] && [[ -f server/.env ]]; then site=$(sed -n 's/^SITE_ORIGIN=//p' server/.env); fi
if [[ -z $site ]]; then
  owner=$(git remote get-url origin 2>/dev/null | sed -nE 's#.*github\.com[:/]([^/]+)/.*#\1#p' | tr '[:upper:]' '[:lower:]')
  [[ -n $owner ]] && site="https://$owner.github.io"
fi
if [[ -z $site ]]; then
  if $local_only; then site="http://localhost:5173"; else fail "I can't tell your website's address. Run: ./setup.sh --site https://you.github.io"; fi
fi
# The page's full address, path included: link previews send people there.
site_path=$(sed -nE 's#^https?://[^/]+(/.*)?$#\1#p' <<<"$site")
site=$(sed -E 's#^(https?://[^/]+).*#\1#' <<<"$site" | tr '[:upper:]' '[:lower:]')
if [[ -z $site_path || $site_path == / ]]; then
  repo=$(git remote get-url origin 2>/dev/null | sed -nE 's#.*github\.com[:/][^/]+/([^/]+)$#\1#p' | sed -E 's#\.git$##')
  if [[ -n $repo && $site == *.github.io && $repo != "${site#https://}" ]]; then site_path="/$repo/"; else site_path=/; fi
fi
site_url="$site${site_path%/}/"
[[ $site =~ ^https?://[a-z0-9.-]+(:[0-9]+)?$ ]] || fail "\"$site\" isn't a web address like https://you.github.io"

project=${COMPOSE_PROJECT_NAME:-jodi}
if [[ -f server/.env ]]; then
  sed -i.bak "s#^SITE_ORIGIN=.*#SITE_ORIGIN=$site#" server/.env && rm -f server/.env.bak
  grep -q '^SITE_ORIGIN=' server/.env || echo "SITE_ORIGIN=$site" >> server/.env
  sed -i.bak "s#^SITE_URL=.*#SITE_URL=$site_url#" server/.env && rm -f server/.env.bak
  grep -q '^SITE_URL=' server/.env || echo "SITE_URL=$site_url" >> server/.env
  grep -q '^JWT_SECRET=' server/.env || fail "server/.env has no passwords: it looks hand-made. Move it away and run this again."
  echo "Kept the passwords in server/.env."
else
  if [[ -n $(docker volume ls -q --filter "label=com.docker.compose.project=$project") ]]; then
    fail "Docker already has Jodi data made with other passwords, and server/.env is missing. Put your old server/.env back. To start empty instead: docker volume rm \$(docker volume ls -q --filter label=com.docker.compose.project=$project)"
  fi
  (
    umask 077
    {
      echo "# Made by setup.sh. Keep this file private, and keep a copy: the databases only open with these passwords."
      echo "SITE_ORIGIN=$site"
      echo "SITE_URL=$site_url"
      echo "JWT_SECRET=$(openssl rand -hex 32)"
      echo "DB_PASSWORD=$(openssl rand -hex 24)"
      echo "CARDS_PASSWORD=$(openssl rand -hex 24)"
      echo "MQ_PASSWORD=$(openssl rand -hex 24)"
      echo "COMPOSE_PROJECT_NAME=$project"
      echo "EDGE_PORT=${EDGE_PORT:-8096}"
      echo "GATEWAY_PORT=${GATEWAY_PORT:-8095}"
      echo "MQ_UI_PORT=${MQ_UI_PORT:-15674}"
      echo "# quick: a free trycloudflare.com address that changes on every start."
      echo "# named: your own fixed address. Set TUNNEL_TOKEN and PUBLIC_URL too (README.md)."
      echo "# ngrok: a free fixed *.ngrok-free.dev address. Set NGROK_AUTHTOKEN and PUBLIC_URL too."
      echo "TUNNEL=quick"
    } > server/.env
  )
  echo "Created random passwords in server/.env."
fi
echo "The website's address is $site."

say "3. Building (the first time can take several minutes)"
(cd server && COMPOSE_PARALLEL_LIMIT=2 docker compose --progress quiet build)
echo "Built."

say "4. Starting (Cassandra and Elasticsearch take a minute or two the first time)"
if $local_only; then
  server/live.sh start --local
  address="http://localhost:$(sed -n 's/^EDGE_PORT=//p' server/.env)"
else
  JODI_SETUP=1 server/live.sh start | tee server/setup.log
  address=$(sed -n 's/^Public address: //p' server/setup.log)
  rm -f server/setup.log
fi
code=000
for _ in $(seq 20); do
  code=$(curl -s -o /dev/null -w '%{http_code}' -H "Origin: $site" "$address/api/today" || true)
  [[ $code == 200 ]] && break
  sleep 3
done
[[ $code == 200 ]] || fail "the server started, but $address/api/today answered $code. Look at: server/live.sh logs"
printf '{ "api": "%s" }\n' "$address" > web/public/config.json
echo "The server answers, and web/public/config.json now points to it."

say "Done"
if $local_only; then
  cat <<'TEXT'
Start the website:
  cd web && npm ci && npm run dev
Then open http://localhost:5173
TEXT
else
  cat <<TEXT
The server's public address: $address

The first time, publish the website from the computer you develop on:
  ./publish.sh --api $address
After that the server keeps the website pointed at itself (live.sh sync), even when a quick
tunnel's address changes. On a server set up by provision.sh that runs every 5 minutes.
TEXT
fi
