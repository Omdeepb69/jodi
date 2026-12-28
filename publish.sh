#!/usr/bin/env bash
# Builds the website and pushes it: source to main, the built site to gh-pages.
#
#   ./publish.sh                 the site keeps talking to the server it talked to before
#   ./publish.sh --api https://… the first time, or to move it to another server
#
# The server's address comes from --api, else from this computer's tunnel if the server runs here,
# else from the published site's own config.json. A server set up by provision.sh keeps that file
# current by itself (live.sh sync), so a new quick-tunnel address never needs a publish.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

fail() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }
api=""
case "${1:-}" in
  --api) api="${2:-}"; [[ -n $api ]] || fail "--api needs an address." ;;
  "") ;;
  *) sed -n '4,5s/^# //p' "$0"; exit 2 ;;
esac

[[ -z $(git status --porcelain) ]] || fail "Commit your changes first."
git remote get-url origin >/dev/null 2>&1 || fail "This repo has no GitHub remote yet. See \"Publish the website\" in README.md."

if [[ -z $api && -f server/.env ]]; then api=$(server/live.sh address 2>/dev/null || true); fi
if [[ -z $api ]] && git fetch -q origin gh-pages 2>/dev/null; then
  api=$(git show origin/gh-pages:config.json 2>/dev/null | sed -nE 's/.*"api": *"([^"]+)".*/\1/p')
fi
api=${api%/}
[[ $api =~ ^https://[^/]+$ ]] || fail "I don't know the server's public address. Run: ./publish.sh --api https://your-tunnel-address"

cd web
[[ -d node_modules ]] || npm ci
npm run build
touch dist/.nojekyll
printf '{ "api": "%s" }\n' "$api" > dist/config.json
# Link previews need whole addresses, so the site's own address goes into the built page.
site=$(git remote get-url origin | sed -nE 's#.*github\.com[:/]([^/]+)/([^/]+)$#\1/\2#p' | sed -E 's#\.git$##')
if [[ -n $site ]]; then
  owner=$(tr '[:upper:]' '[:lower:]' <<<"${site%%/*}")
  sed -i -E "s#content=\"\./(og\.png)?\"#content=\"https://$owner.github.io/${site#*/}/\1\"#g" dist/index.html
fi
cd ..
git push -u origin HEAD:main
index=$(mktemp -u)
tree=$(cd web/dist && export GIT_INDEX_FILE=$index GIT_DIR=../../.git GIT_WORK_TREE=. && git add -Af . && git write-tree)
rm -f "$index"
commit=$(git commit-tree "$tree" -m "Publish $(git rev-parse --short HEAD)")
git push -f origin "$commit:refs/heads/gh-pages"
echo "The site talks to $api."
git remote get-url origin | sed -nE 's#.*github\.com[:/]([^/]+)/([^/]+)$#\1 \2#p' | while read -r owner repo; do
  echo "Published. In a minute or two: https://$(tr '[:upper:]' '[:lower:]' <<<"$owner").github.io/${repo%.git}/"
done
