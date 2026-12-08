#!/usr/bin/env bash
# Calls one Loupe timed-job route on this server, the way Supabase's pg_cron + pg_net call it today (commandFor in
# scripts/configure-cron.ts): POST, a JSON body, "Content-Type: application/json", "Authorization: Bearer
# <CRON_SECRET>", and the job's own timeout. On server 3 the crontab block from scripts/cron-crontab.ts starts it, as
# user ubuntu, against Loupe on 127.0.0.1:3000. It changes nothing itself; the route does the job.
#
#   scripts/cron-call.sh /api/cron/alerts 285
#
# CRON_SECRET is read from the shared env file and never printed: it reaches curl on standard input, not on the
# command line, so `ps` cannot show it. Prints nothing when the route answers 2xx; otherwise appends one line
# (time, route, what went wrong; never the secret or the answer's body) to shared/cron.log and exits 1.
set -euo pipefail
ENV_FILE=${LOUPE_ENV_FILE:-/home/ubuntu/loupe/shared/.env}
LOG=${LOUPE_CRON_LOG:-/home/ubuntu/loupe/shared/cron.log}
BASE=${LOUPE_LOCAL_URL:-http://127.0.0.1:3000}
# Every face answers /api/ (src/lib/faces/faces.ts) and the app answers any host, so these two are not needed to
# reach the route; they make the call look like one that came through the front door, as pg_net's did.
FRONT_HOST=loupe.qimati-eng.site

route=${1:-} timeout=${2:-}
fail() { printf '%s %s failed: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${route:-?}" "$1" >>"$LOG"; exit 1; }

[[ $route =~ ^/api/cron/[a-z0-9-]+$ ]] || fail "not a timed-job route: '$route'"
[[ $timeout =~ ^[1-9][0-9]{0,2}$ ]] && ((timeout <= 600)) || fail "timeout '$timeout' is not 1 to 600 seconds"

secret=$(sed -n 's/^[[:space:]]*\(export[[:space:]]\{1,\}\)\{0,1\}CRON_SECRET=//p' "$ENV_FILE" 2>/dev/null | tail -n 1 | tr -d '\r')
secret=${secret%\"} secret=${secret#\"} secret=${secret%\'} secret=${secret#\'}
[[ $secret =~ ^[0-9A-Fa-f]{64}$ ]] || fail "CRON_SECRET in $ENV_FILE is missing or not 64 hex characters"

body=$(printf '{"source":"server-crontab","requested_at":"%s"}' "$(date -u +%Y-%m-%dT%H:%M:%SZ)")
started=$SECONDS
set +e
code=$(printf 'header = "Authorization: Bearer %s"\n' "$secret" |
  curl -s -o /dev/null -w '%{http_code}' --max-time "$timeout" -X POST \
    -H 'Content-Type: application/json' -H "Host: $FRONT_HOST" -H 'X-Forwarded-Proto: https' \
    --data "$body" --config - "$BASE$route")
status=$?
set -e
unset secret

took="$((SECONDS - started)) s"
case $status in
  0) [[ $code == 2?? ]] && exit 0; fail "answered HTTP $code after $took" ;;
  7) fail "Loupe is not answering on $BASE (curl 7, connection refused)" ;;
  28) fail "no answer within ${timeout} s (curl 28, timed out)" ;;
  *) fail "curl exit $status after $took (HTTP ${code:-none})" ;;
esac
