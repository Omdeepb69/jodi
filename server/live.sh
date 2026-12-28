#!/usr/bin/env bash
# ./live.sh start [--local] | stop | status | address | sync | backup | restore <folder> | logs [service] | hide <drawing id>
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

[[ -f .env ]] || { echo "Run ../setup.sh first: there is no server/.env yet."; exit 1; }
setting() { sed -n "s/^$1=//p" .env | tail -1; }
PORT=$(setting EDGE_PORT); PORT=${PORT:-8096}
TUNNEL=$(setting TUNNEL); TUNNEL=${TUNNEL:-quick}
all() { docker compose --profile quick --profile named --profile ngrok "$@"; }

address() {
  if [[ -n ${JODI_ADDRESS:-} ]]; then echo "$JODI_ADDRESS"; return; fi
  if [[ $TUNNEL == named || $TUNNEL == ngrok ]]; then setting PUBLIC_URL; return; fi
  docker compose --profile quick logs quick-tunnel 2>/dev/null | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -1
}

case "${1:-}" in
  start)
    if [[ ${2:-} == --local ]]; then
      echo "Starting the services..."
      docker compose --progress quiet up -d --wait --remove-orphans
      echo "Running on this computer only: http://localhost:$PORT"
      exit 0
    fi
    [[ $TUNNEL == named && -z $(setting TUNNEL_TOKEN) ]] && { echo "TUNNEL=named needs TUNNEL_TOKEN and PUBLIC_URL in .env. See README.md."; exit 1; }
    [[ $TUNNEL == ngrok && ( -z $(setting NGROK_AUTHTOKEN) || -z $(setting PUBLIC_URL) ) ]] && { echo "TUNNEL=ngrok needs NGROK_AUTHTOKEN and PUBLIC_URL in .env. See README.md."; exit 1; }
    echo "Starting the services and the $TUNNEL tunnel..."
    docker compose --profile "$TUNNEL" --progress quiet up -d --wait --remove-orphans
    for _ in $(seq 60); do [[ -n $(address) ]] && break; sleep 0.5; done
    url=$(address)
    [[ -n $url ]] || { echo "The tunnel didn't report an address. Look at: ./live.sh logs ${TUNNEL/quick/quick-tunnel}"; exit 1; }
    echo "Public address: $url"
    if [[ -z ${JODI_SETUP:-} ]]; then
      echo "Run ./live.sh sync to point the website at it. (On a server set up by provision.sh, that runs every 5 minutes.)"
    fi ;;
  sync)
    # Points the published website at this server: rewrites site.json on main, and nothing else.
    # The Pages workflow then rebuilds the site with the new address.
    url=$(address)
    [[ $url =~ ^https:// ]] || { echo "No public address yet. Start the tunnel first: ./live.sh start"; exit 1; }
    cd ..
    git fetch -q origin main
    current=$(git show origin/main:site.json 2>/dev/null | sed -nE 's/.*"api": *"([^"]+)".*/\1/p')
    if [[ $current == "$url" ]]; then echo "The website already points to $url."; exit 0; fi
    blob=$(printf '{ "api": "%s" }\n' "$url" | git hash-object -w --stdin)
    index=$(mktemp -u)
    GIT_INDEX_FILE=$index git read-tree origin/main
    GIT_INDEX_FILE=$index git update-index --add --cacheinfo "100644,$blob,site.json"
    tree=$(GIT_INDEX_FILE=$index git write-tree)
    rm -f "$index"
    commit=$(git -c user.name="Jodi server" -c user.email="server@jodi.invalid" commit-tree "$tree" -p origin/main -m "Point the website at $url")
    git push -q origin "$commit:refs/heads/main"
    echo "The website now points to $url. GitHub Pages serves it in a few minutes, once the Pages workflow has run." ;;
  backup)
    # Postgres and the ink are the truth. Cards, search and shapes are rebuilt from them (see restore).
    folder="backups/$(date -u +%Y-%m-%d-%H%M)"
    umask 077
    mkdir -p "$folder"
    docker compose exec -T db pg_dump -U app -Fc app > "$folder/db.dump"
    docker compose exec -T ink cqlsh -e "COPY api.points TO STDOUT WITH HEADER = true" | gzip > "$folder/ink.csv.gz"
    cp .env "$folder/env"
    [[ -s $folder/db.dump && -s $folder/ink.csv.gz ]] || { echo "The backup in $folder came out empty."; exit 1; }
    echo "Backed up to server/$folder ($(du -sh "$folder" | cut -f1))."
    # Keep the newest 14.
    ls -1d backups/*/ 2>/dev/null | sort | head -n -14 | xargs -r rm -rf
    ;;
  restore)
    folder=${2%/}
    [[ -f ${folder:-none}/db.dump && -f $folder/ink.csv.gz ]] || { echo "Usage: ./live.sh restore backups/<date>, a folder made by ./live.sh backup"; exit 2; }
    echo "Restoring from $folder. This replaces every drawing on this server."
    docker compose --progress quiet up -d --wait
    # The ink table is made on first use, so on a new server it may not exist yet: make it from the api's own schema.
    docker compose exec -T api python -c "from app.ink import TABLE; print(TABLE.strip().rstrip(';') + ';')" |
      docker compose exec -T ink cqlsh -k api
    docker compose stop api shaper >/dev/null
    docker compose exec -T db pg_restore -U app -d app --clean --if-exists --no-owner < "$folder/db.dump"
    docker compose exec -T ink cqlsh -e "TRUNCATE api.points"
    # One row per batch: a row holds a whole stroke's points, and Cassandra refuses large batches.
    gunzip -c "$folder/ink.csv.gz" |
      docker compose exec -T ink cqlsh -e "COPY api.points FROM STDIN WITH HEADER = true AND MAXBATCHSIZE = 1 AND MINBATCHSIZE = 1"
    expected=$(gunzip -c "$folder/ink.csv.gz" | docker compose exec -T ink python3 -c "import csv, sys; print(sum(1 for _ in csv.reader(sys.stdin)) - 1)")
    got=$(docker compose exec -T ink cqlsh -e "SELECT count(*) FROM api.points" | sed -n 4p | tr -d ' ')
    [[ $got == "$expected" ]] || { echo "Stopped: the backup has $expected ink rows, but $got arrived. Nothing else was changed after the database."; exit 1; }
    echo "Ink: $got rows."
    docker compose --progress quiet up -d --wait api shaper
    # Cards, search and shapes come back by sending every drawing through shaper again.
    docker compose exec -T api python -m app.admin reshape "restore-$(date -u +%s)"
    echo "Restored. Twins and the crowd fill in as shaper works through the drawings." ;;
  stop)
    all stop ;;
  status)
    all ps --format '{{.Service}}: {{.Status}}'
    url=$(address); echo "Public address: ${url:-none}" ;;
  address)
    address ;;
  logs)
    all logs --tail 100 -f ${2:+"$2"} ;;
  hide)
    [[ ${2:-} =~ ^[A-Za-z0-9_-]{10}$ ]] || { echo "Usage: ./live.sh hide <drawing id>, the 10 characters after #/d/ in its link"; exit 2; }
    docker compose exec -T api python -m app.admin hide "$2" ;;
  *) sed -n '2s/^# //p' "$0"; exit 2 ;;
esac
