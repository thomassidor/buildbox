#!/usr/bin/env bash
# Installs a box for real, as SETUP.md says: compose.yaml in an empty folder, `docker compose up`, and the setup
# page as far as it goes without someone's account (Claude's real login link, a code it refuses).
#   ./test-compose.sh [git-url branch]    the buildbox to install, instead of the public one's main
# For GitHub Actions or a machine of your own, never a box: it makes and removes a container called buildbox.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
if docker inspect buildbox >/dev/null 2>&1; then echo "there is a container called buildbox here already; not touching it"; exit 1; fi
dir="$(mktemp -d)"; cd "$dir"
cp "$here/compose.yaml" .
if [ $# = 2 ]; then sed -i "s|git clone -q https://github.com/thomassidor/buildbox.git|git clone -q -b $2 $1|" compose.yaml; grep -qF -- "-b $2 $1" compose.yaml; fi
finish() {
  local code=$?
  [ "$code" = 0 ] || { echo "-- the container's log:"; docker compose logs --no-log-prefix | tail -n 60; }
  docker compose down >/dev/null 2>&1
  sudo rm -rf "$dir" "$dir-moved"   # root's files
  exit "$code"
}
trap finish EXIT

page() { curl -fsS -m 20 -b jar -c jar -H 'Content-Type: application/json' "http://127.0.0.1:4399$1" "${@:2}"; }
says() { local what="$1"; shift; page "$@" 2>/dev/null | grep -q -- "$what"; }
# within <seconds> <what> <command...>
within() {
  local most="$1" what="$2" began=$SECONDS; shift 2
  until "$@"; do [ $((SECONDS - began)) -lt "$most" ] || { echo "FAIL  $what (not within ${most}s)"; exit 1; }; sleep 1; done
  echo "ok    $what (${SECONDS}s after the start)"
}
setup_code() { docker compose logs --no-log-prefix | sed -n 's/.*SETUP CODE: *//p' | tail -n 1; }

docker compose pull -q
SECONDS=0
docker compose up -d
within 120 "the setup page opens" says "Set up buildbox" /
page /api/code -d "{\"code\": \"$(setup_code)\"}" >/dev/null
echo "ok    the code from the log is taken"
within 420 "everything is installed" says '"missing":\[\]' /api/state
page /api/claude/start -d '{}' >/dev/null
within 60 "Claude's login link is shown" says '"state":"link","url":"https://' /api/state
page /api/claude/code -d '{"code": "not#right"}' >/dev/null
within 60 "a code that Claude refuses is explained" says '"state":"out","url":"","error":"Couldn' /api/state
docker compose exec -T buildbox bash /work/buildbox/rc.sh list 2>&1 | tee list
grep -q "failing  /work/buildbox" list && grep -q "isn't logged in" list
echo "ok    rc.sh list says what's missing"
before="$(setup_code)"
docker compose up -d --force-recreate
within 120 "a re-created container opens it again" says "Set up buildbox" /
[ "$(setup_code)" != "$before" ]
echo "ok    with a new code"
# Restoring or moving, as SETUP.md says: the folder copied to another place, and a new container on it.
docker compose exec -T buildbox bash -c 'echo kept > /work/home/marker; echo /work/gone >> /work/buildbox/state/folders'
docker compose down
sudo cp -a "$dir" "$dir-moved"
cd "$dir-moved"
docker compose up -d
within 120 "a copy of the folder runs elsewhere" says "Set up buildbox" /
docker compose exec -T buildbox grep -q kept /work/home/marker
docker compose exec -T buildbox grep -q /work/gone /work/buildbox/state/folders
echo "ok    with its home folder and its list"
