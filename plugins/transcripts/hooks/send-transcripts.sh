#!/bin/sh
# Runs send-transcripts.mjs for this plugin, from the hooks or by hand:
#   sh send-transcripts.sh background < hook-event.json   after a turn; the session does not wait
#   sh send-transcripts.sh minutely < hook-event.json     after a tool, at most once a minute
#   sh send-transcripts.sh wait < hook-event.json         at session end, for at most 8 seconds
#   sh send-transcripts.sh report                         by hand in the project: sends and says what happened
# Exits 0 whatever happens: a transcript that is not sent must not touch the session.
mode=$1
root=$(cd "$(dirname "$0")/.." && pwd)
state="${XDG_CACHE_HOME:-$HOME/.cache}/scrailake-transcripts"
if [ "$mode" = minutely ]; then
  if [ -n "$(find "$state/minutely" -mmin -1 2>/dev/null)" ]; then cat >/dev/null; exit 0; fi
  mkdir -p "$state" 2>/dev/null && : > "$state/minutely" 2>/dev/null
  mode=background
fi
command -v node >/dev/null 2>&1 || exit 0
# node goes through the proxy of a sandbox only when told to.
export NODE_USE_ENV_PROXY=1
case $mode in
  report) node "$root/hooks/send-transcripts.mjs" report </dev/null ;;
  wait) node "$root/hooks/send-transcripts.mjs" wait >/dev/null 2>&1 ;;
  *)
    event=$(cat)
    (printf '%s' "$event" | nohup node "$root/hooks/send-transcripts.mjs" background >/dev/null 2>&1 &)
    ;;
esac
exit 0
