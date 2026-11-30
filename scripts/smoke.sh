#!/usr/bin/env bash
# Smoke test a deployed API: health, readiness, public reads, and (with an API key) alert create + idempotent retry + delete.
# Usage: scripts/smoke.sh <base-url> [api-key]
set -euo pipefail
BASE="${1:?usage: smoke.sh <base-url> [api-key]}"
KEY="${2:-}"
fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

[ "$(status "$BASE/healthz")" = 200 ] || fail "healthz"
[ "$(status "$BASE/readyz")" = 200 ] || fail "readyz"
curl -sf "$BASE/v1/prices/latest" | grep -q '"prices"' || fail "latest prices"
curl -sf "$BASE/v1/collectors" | grep -q '"collectors"' || fail "collectors"

if [ -n "$KEY" ]; then
  IDEM="smoke-$RANDOM-$RANDOM"
  post() { curl -s -X POST "$BASE/v1/alerts" -H "authorization: Bearer $KEY" -H "content-type: application/json" -H "idempotency-key: $IDEM" \
    -d '{"gpuModel":"H100","maxPricePerGpuHour":0.01,"webhookUrl":"https://example.com/smoke"}'; }
  FIRST=$(post); SECOND=$(post)
  ID=$(printf '%s' "$FIRST" | sed -n 's/.*"id":"\([0-9a-f-]*\)".*/\1/p')
  [ -n "$ID" ] || fail "create alert: $FIRST"
  printf '%s' "$SECOND" | grep -q "\"id\":\"$ID\"" || fail "idempotent retry created a second alert"
  [ "$(status -X DELETE "$BASE/v1/alerts/$ID" -H "authorization: Bearer $KEY")" = 204 ] || fail "delete alert"
fi
echo "smoke ok: $BASE"
