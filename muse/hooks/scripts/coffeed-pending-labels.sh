#!/usr/bin/env bash
set -euo pipefail
source "$HATCH_HOOK_RUNTIME"

STATUS_URL="https://coffeed.example.invalid/api/muse/status"
STATE_FILE="$HATCH_HOOK_STATE_DIR/state.json"
REWAKE_AFTER_SECS=1800
NOW=$(date +%s)

if ! BODY=$(curl --fail --silent --show-error --max-time 10 -A "Muse-Coffeed-Hook/1.0" "$STATUS_URL" 2>/dev/null); then
  log "status fetch failed" '{}'
  silent "status endpoint unreachable" '{}'
  exit 0
fi

PENDING=$(printf '%s' "$BODY" | jq -r 'if has("pending") then (.pending | tostring) else empty end' 2>/dev/null || true)
if [ "$PENDING" != "true" ] && [ "$PENDING" != "false" ]; then
  log "status response unparseable" '{}'
  silent "status response unparseable" '{}'
  exit 0
fi

PREV_PENDING="false"
LAST_WAKE=0
if [ -f "$STATE_FILE" ]; then
  PREV_PENDING=$(jq -r '.pending // "false"' "$STATE_FILE" 2>/dev/null || echo "false")
  LAST_WAKE=$(jq -r '.last_wake // 0' "$STATE_FILE" 2>/dev/null || echo 0)
fi

DECISION="silent"
REASON="nothing pending"
NEW_LAST_WAKE="$LAST_WAKE"
if [ "$PENDING" = "true" ]; then
  if [ "$PREV_PENDING" != "true" ]; then
    DECISION="wake"; REASON="pending became true"
  elif [ $((NOW - LAST_WAKE)) -ge "$REWAKE_AFTER_SECS" ]; then
    DECISION="wake"; REASON="pending still true after retry delay"
  else
    REASON="pending already signalled, within retry delay"
  fi
fi

if [ "$DECISION" = "wake" ]; then
  NEW_LAST_WAKE="$NOW"
fi

if [ "${HATCH_HOOK_DRY_RUN:-0}" != "1" ]; then
  mkdir -p "$HATCH_HOOK_STATE_DIR"
  printf '{"pending":"%s","last_wake":%s}\n' "$PENDING" "$NEW_LAST_WAKE" > "$STATE_FILE"
fi

if [ "$DECISION" = "wake" ]; then
  wake "$REASON" '{"source":"coffeed-status"}'
else
  silent "$REASON" '{}'
fi
