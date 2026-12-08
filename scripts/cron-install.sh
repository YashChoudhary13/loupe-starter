#!/usr/bin/env bash
# Puts Loupe's timed jobs in this server's crontab (server 3, user ubuntu), replacing the block an earlier run wrote.
# Every other crontab line (autodeploy, other apps) stays as it is. Run from ~/loupe/current, at the switch only:
# from then on this server, not Supabase's pg_cron, starts the jobs. Safe to run twice.
#
#   bash scripts/cron-install.sh            install or refresh the block (scripts/cron-crontab.ts)
#   bash scripts/cron-install.sh --remove   take the block out again (the way back)
#
# The schedules are UTC, and cron reads them in the server's own zone: refuses unless that zone is UTC.
set -euo pipefail
cd "$(dirname "$0")/.."
BEGIN='# >>> loupe timed jobs' END='# <<< loupe timed jobs'

error=$(mktemp)
trap 'rm -f "$error"' EXIT
if current=$(LC_ALL=C crontab -l 2>"$error"); then
  :
elif grep -q '^no crontab for ' "$error"; then
  current=
else
  echo "!! cannot read the current crontab; nothing changed" >&2
  cat "$error" >&2
  exit 1
fi
# A begin marker without its end would make the cut below run to the end of the crontab and take other lines with it.
[ "$(grep -c "^$BEGIN" <<<"$current")" = "$(grep -c "^$END" <<<"$current")" ] ||
  { echo "!! the crontab has a loupe begin marker without its end (or the other way round); fix it by hand first" >&2; exit 1; }
kept=$(sed "/^$BEGIN/,/^$END/d" <<<"$current")
install_crontab() { { [ -z "$kept" ] || printf '%s\n' "$kept"; [ -z "${1:-}" ] || printf '%s\n' "$1"; } | crontab -; }

if [ "${1:-}" = --remove ]; then
  install_crontab
  echo "==> loupe timed jobs taken out of the crontab"
  exit 0
fi

if grep -Eq '^[[:space:]]*(CRON_TZ|TZ)[[:space:]]*=' <<<"$kept"; then
  echo "!! the crontab sets TZ or CRON_TZ; remove that override before installing UTC jobs. Nothing changed." >&2
  exit 1
fi

zone=$(env -u TZ date +%Z)
if [ "$zone" != UTC ]; then
  echo "!! this server's clock zone is $zone, not UTC; every schedule would run at the wrong hour. Nothing installed." >&2
  exit 1
fi
block=$(npx --no-install tsx scripts/cron-crontab.ts)
install_crontab "$block"
echo "==> crontab holds $(crontab -l | grep -c 'cron-call.sh') loupe timed jobs (UTC); failures go to ~/loupe/shared/cron.log"
