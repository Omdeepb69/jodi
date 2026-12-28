#!/usr/bin/env bash
# Publishes the website: pushes main, and GitHub Actions builds it and serves it on GitHub Pages.
#
#   ./publish.sh                 the site keeps talking to the server named in site.json
#   ./publish.sh --api https://… the first time, or to move it to another server
#
# A server set up by provision.sh keeps site.json current by itself (live.sh sync), so a new
# quick-tunnel address never needs a publish.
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

if [[ -n $api ]]; then
  api=${api%/}
  [[ $api =~ ^https://[^/]+$ ]] || fail "The address must start with https:// and have no path, like https://jodi.example.com"
  current=$(sed -nE 's/.*"api": *"([^"]+)".*/\1/p' site.json 2>/dev/null || true)
  if [[ $current != "$api" ]]; then
    printf '{ "api": "%s" }\n' "$api" > site.json
    git add site.json
    git commit -q -m "Point the website at $api"
  fi
fi
[[ -f site.json ]] || fail "I don't know the server's public address. Run: ./publish.sh --api https://your-tunnel-address"

git push -u origin HEAD:main
echo "The site talks to $(sed -nE 's/.*"api": *"([^"]+)".*/\1/p' site.json)."
git remote get-url origin | sed -nE 's#.*github\.com[:/]([^/]+)/([^/]+)$#\1 \2#p' | while read -r owner repo; do
  repo=${repo%.git}
  echo "GitHub Actions builds it now: https://github.com/$owner/$repo/actions"
  echo "In a few minutes: https://$(tr '[:upper:]' '[:lower:]' <<<"$owner").github.io/$repo/"
done
