#!/usr/bin/env bash
# usage: wait-upstreams-observed.sh BASE_URL SECONDS
#
# Waits until the Depsilo at BASE_URL has observed every Upstream it lists in
# /api/v1/stats, or until SECONDS pass. Upstreams with the same priority form
# a group that serves from the member its probes measure fastest, so a
# real-client run that starts before the first probes would exercise the
# declared order instead of the order this network gives. The wait never
# fails a run: it names the Upstreams still unobserved and returns.
set -euo pipefail

usage() {
    echo "usage: wait-upstreams-observed.sh BASE_URL SECONDS" >&2
    exit 2
}

[[ $# -eq 2 ]] || usage
base_url=${1%/}
seconds=$2
[[ "$seconds" =~ ^[0-9]+$ ]] || usage

# Prints "<upstreams> <unobserved> <unobserved names...>" for a stats body.
read -r -d '' summarize <<'PY' || true
import json
import sys

upstreams = json.load(sys.stdin).get("upstreams") or []
pending = [
    "%s/%s" % (item.get("adapter", "?"), item.get("name", "?"))
    for item in upstreams
    if not item.get("has_observations")
]
print(len(upstreams), len(pending), " ".join(pending))
PY

deadline=$((SECONDS + seconds))
pending_names="the stats endpoint did not answer"
while :; do
    if summary=$(curl -fsS --max-time 5 "$base_url/api/v1/stats" 2>/dev/null |
        python3 -I -c "$summarize" 2>/dev/null); then
        read -r total pending pending_names <<<"$summary"
        if [[ "$pending" == 0 ]]; then
            echo "observed all $total upstreams"
            exit 0
        fi
    fi
    if ((SECONDS >= deadline)); then
        echo "after ${seconds}s, not yet observed: ${pending_names:-none}; continuing" >&2
        exit 0
    fi
    sleep 1
done
