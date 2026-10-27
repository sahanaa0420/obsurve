#!/usr/bin/env bash
# End-to-end validation for obsurve. Exits non-zero on the first failed check.
#
# Everything runs against a throw-away DB (OBSURVE_DB_PATH in a temp dir) and free, non-default
# ports, so it never touches ~/.obsurve or a running `loop serve`.
# Protobuf payloads are produced by the official OpenTelemetry SDK + otlp-transformer serializers
# (packages/core/test-support/otlp-fixtures.js).
#
# Env: E2E_SKIP_BUILD=1 skips `npm run build` / `npm test` (use only when they already passed).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
LOOP="node $ROOT/packages/cli/dist/index.js"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/obsurve-e2e.XXXXXX")"
export OBSURVE_DB_PATH="$WORK/data.db"
SERVE_PID=""
UI_PID=""

cleanup() {
  local code=$?
  for pid in "$UI_PID" "$SERVE_PID"; do
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill -TERM "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
  if [ "$code" -ne 0 ]; then
    echo "--- serve log ---" >&2; cat "$WORK/serve.log" >&2 2>/dev/null || true
    echo "--- ui log ---" >&2; cat "$WORK/ui.log" >&2 2>/dev/null || true
    echo "E2E FAILED (exit $code); work dir kept: $WORK" >&2
  else
    rm -rf "$WORK"
  fi
  exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

step() { echo; echo "== $*"; }
ok() { echo "  ✓ $*"; }
fail() { echo "  ✗ FAIL: $*" >&2; exit 1; }

# assert_json <file> <js-expression over d> <message>
assert_json() {
  node -e '
    const fs = require("fs");
    const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    if (!eval(process.argv[2])) {
      console.error("  assertion failed: " + process.argv[2] + "\n  data: " + JSON.stringify(d).slice(0, 800));
      process.exit(1);
    }' "$1" "$2" || fail "$3"
  ok "$3"
}

# http_status <expected> <message> <curl args...>
http_status() {
  local expected="$1" msg="$2"; shift 2
  local got
  got="$(curl -sS -o "$WORK/last-body" -w '%{http_code}' "$@")" || fail "$msg (curl error)"
  [ "$got" = "$expected" ] || fail "$msg (expected HTTP $expected, got $got: $(head -c 200 "$WORK/last-body"))"
  ok "$msg (HTTP $got)"
}

# expect_fail <message> <command...>: command must exit non-zero
expect_fail() {
  local msg="$1"; shift
  if "$@" >"$WORK/expect-fail.out" 2>&1; then
    fail "$msg (command unexpectedly succeeded: $*)"
  fi
  ok "$msg"
}

free_port() { node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }

wait_for() { # wait_for <url> <message>
  for _ in $(seq 1 50); do
    if curl -fsS -o /dev/null "$1" 2>/dev/null; then ok "$2"; return 0; fi
    sleep 0.2
  done
  fail "$2 (timeout waiting for $1)"
}

wait_exit() { # wait_exit <pid> <message>: process must exit by itself within 10s, return its exit code
  local pid="$1" msg="$2"
  for _ in $(seq 1 50); do
    if ! kill -0 "$pid" 2>/dev/null; then
      local code=0; wait "$pid" || code=$?
      echo "$code" > "$WORK/last-exit"; return 0
    fi
    sleep 0.2
  done
  fail "$msg (process $pid still running 10s after signal)"
}

OTLP_PORT="${E2E_OTLP_PORT:-$(free_port)}"
API_PORT="${E2E_API_PORT:-$(free_port)}"
UI_PORT="${E2E_UI_PORT:-$(free_port)}"
OTLP="http://127.0.0.1:$OTLP_PORT"
API="http://127.0.0.1:$API_PORT"
UI="http://127.0.0.1:$UI_PORT"
echo "obsurve e2e: work=$WORK otlp=$OTLP_PORT api=$API_PORT ui=$UI_PORT"

cd "$ROOT"

if [ "${E2E_SKIP_BUILD:-0}" != "1" ]; then
  step "1. build + unit tests (jest must exit on its own)"
  npm run build >"$WORK/build.log" 2>&1 || { tail -30 "$WORK/build.log"; fail "npm run build"; }
  ok "build"
  timeout 600 npm test >"$WORK/test.log" 2>&1 || { tail -60 "$WORK/test.log"; fail "npm test"; }
  grep -E "Tests:.*passed" "$WORK/test.log" | sed 's/^/    /'
  ! grep -q "did not exit" "$WORK/test.log" || fail "jest reported it did not exit"
  ok "tests"
fi

[ -f packages/web/dist/index.html ] || fail "web UI not built (packages/web/dist/index.html)"

step "2. CLI basics (cwd is not the repo)"
cd "$WORK"
$LOOP --version | grep -qx "0.1.0" || fail "loop --version"
ok "loop --version"
$LOOP demo >"$WORK/demo.log" 2>&1 || { tail -20 "$WORK/demo.log"; fail "loop demo"; }
[ -f "$OBSURVE_DB_PATH" ] || fail "demo did not create DB at $OBSURVE_DB_PATH"
ok "demo ran and persisted DB"

$LOOP snapshot create >"$WORK/snap1.log" || fail "snapshot create"
SNAP_A="$(grep -o 'snap-[0-9]*' "$WORK/snap1.log" | head -1)"
[ -n "$SNAP_A" ] || fail "snapshot create did not print an id"
$LOOP snapshot list | grep -q "$SNAP_A" || fail "snapshot list does not show $SNAP_A"
$LOOP log | grep -q "$SNAP_A" || fail "log does not show $SNAP_A"
ok "snapshot create/list/log ($SNAP_A)"
expect_fail "unknown snapshot action exits non-zero" $LOOP snapshot bogus

step "3. start loop serve on non-default ports"
$LOOP serve --otlp-port "$OTLP_PORT" --api-port "$API_PORT" >"$WORK/serve.log" 2>&1 &
SERVE_PID=$!
wait_for "$OTLP/health" "OTLP receiver up"
wait_for "$API/api/health" "API up"

step "4. OTLP/JSON ingest"
cat >"$WORK/json-trace.json" <<'EOF'
{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"json-service"}}]},
 "scopeSpans":[{"spans":[
  {"traceId":"11111111111111111111111111111111","spanId":"00000000000000a1","name":"invoke_agent json-agent","kind":1,
   "startTimeUnixNano":"1700000000000000000","endTimeUnixNano":"1700000002000000000",
   "attributes":[{"key":"gen_ai.request.model","value":{"stringValue":"gpt-4"}},
                 {"key":"gen_ai.usage.input_tokens","value":{"intValue":"100"}},
                 {"key":"gen_ai.usage.output_tokens","value":{"intValue":50}}]},
  {"traceId":"11111111111111111111111111111111","spanId":"00000000000000a2","parentSpanId":"00000000000000a1","name":"retrieval","kind":1,
   "startTimeUnixNano":"1700000000200000000","endTimeUnixNano":"1700000000800000000","attributes":[]}]}]}]}
EOF
http_status 200 "JSON traces accepted" -X POST "$OTLP/v1/traces" -H 'Content-Type: application/json' --data-binary @"$WORK/json-trace.json"
cat >"$WORK/json-metrics.json" <<'EOF'
{"resourceMetrics":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"json-service"}}]},
 "scopeMetrics":[{"metrics":[{"name":"json.request.duration","unit":"ms","gauge":{"dataPoints":[
   {"timeUnixNano":"1700000000000000000","asDouble":123.45,
    "attributes":[{"key":"user_email","value":{"stringValue":"json-user@example.com"}}]}]}}]}]}]}
EOF
http_status 200 "JSON metrics accepted" -X POST "$OTLP/v1/metrics" -H 'Content-Type: application/json' --data-binary @"$WORK/json-metrics.json"
http_status 200 "JSON logs accepted" -X POST "$OTLP/v1/logs" -H 'Content-Type: application/json' \
  -d '{"resourceLogs":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"json-service"}}]},"scopeLogs":[{"logRecords":[{"timeUnixNano":"1700000000000000000","severityText":"INFO","body":{"stringValue":"hello"},"attributes":[{"key":"user_email","value":{"stringValue":"log-user@example.com"}}]}]}]}]}'

step "5. malformed input is rejected with 400"
http_status 400 "empty JSON object" -X POST "$OTLP/v1/traces" -H 'Content-Type: application/json' -d '{}'
http_status 400 "invalid JSON" -X POST "$OTLP/v1/traces" -H 'Content-Type: application/json' -d '{nope'
http_status 400 "empty protobuf body" -X POST "$OTLP/v1/traces" -H 'Content-Type: application/x-protobuf' --data-binary ''
printf '\377\377\377\001\002' >"$WORK/garbage.pb"
http_status 400 "garbage protobuf" -X POST "$OTLP/v1/metrics" -H 'Content-Type: application/x-protobuf' --data-binary @"$WORK/garbage.pb"

step "6. protobuf ingest, payloads encoded by the official OpenTelemetry encoder"
node "$ROOT/packages/core/test-support/otlp-fixtures.js" "$WORK/fx" >"$WORK/fx.log" || fail "could not build protobuf fixtures"
PB_TRACE_ID="$(node -p 'require(process.argv[1]).traceId' "$WORK/fx/traces.json")"
http_status 200 "protobuf traces accepted" -X POST "$OTLP/v1/traces" -H 'Content-Type: application/x-protobuf' --data-binary @"$WORK/fx/traces.pb"
http_status 200 "protobuf metrics accepted" -X POST "$OTLP/v1/metrics" -H 'Content-Type: application/x-protobuf' --data-binary @"$WORK/fx/metrics.pb"
http_status 200 "protobuf logs accepted" -X POST "$OTLP/v1/logs" -H 'Content-Type: application/x-protobuf' --data-binary @"$WORK/fx/logs.pb"
node -e '
  // second trace with a different id to exercise gzip
  const f = require(process.argv[1]);
  f.buildTraces({ traceId: "22222222222222222222222222222222", spanIdOffset: 50 })
    .then(r => require("fs").writeFileSync(process.argv[2], r.body));' "$ROOT/packages/core/test-support/otlp-fixtures.js" "$WORK/gz-trace.pb"
gzip -c "$WORK/gz-trace.pb" >"$WORK/gz-trace.pb.gz"
http_status 200 "gzip-encoded protobuf traces accepted" -X POST "$OTLP/v1/traces" \
  -H 'Content-Type: application/x-protobuf' -H 'Content-Encoding: gzip' --data-binary @"$WORK/gz-trace.pb.gz"

step "7. API reflects ingested data"
curl -fsS "$API/api/traces" >"$WORK/traces.json" || fail "GET /api/traces"
assert_json "$WORK/traces.json" "Array.isArray(d)" "/api/traces returns an array"
assert_json "$WORK/traces.json" "d.find(t => t.traceId === '11111111111111111111111111111111').spans.length === 2" "JSON trace has 2 spans"
assert_json "$WORK/traces.json" "d.find(t => t.traceId === '$PB_TRACE_ID').spans.length === 5" "protobuf trace visible with 5 spans"
assert_json "$WORK/traces.json" "(t => t.agentId === 'proto-agent' && t.model === 'gpt-4' && t.metrics.totalTokens === 800)(d.find(t => t.traceId === '$PB_TRACE_ID'))" "protobuf trace agent/model/totalTokens decoded"
assert_json "$WORK/traces.json" "d.find(t => t.traceId === '$PB_TRACE_ID').metrics.wastedTokens === 400" "wastedTokens = 400 served by /api/traces"
assert_json "$WORK/traces.json" "JSON.stringify(d.find(t => t.traceId === '$PB_TRACE_ID').loops.map(l => l.type)) === '[\"retrieval\"]'" "exactly one retrieval loop, no false retry loop"
assert_json "$WORK/traces.json" "d.find(t => t.traceId === '$PB_TRACE_ID').spans.some(s => s.name === 'invoke_agent research-agent' && s.type === 'invoke_agent' && /^[0-9a-f]{16}\$/.test(s.spanId))" "invoke_agent research-agent typed invoke_agent, hex span id"
assert_json "$WORK/traces.json" "d.some(t => t.traceId === '22222222222222222222222222222222' && t.spans.length === 5)" "gzip-ingested trace visible"

$LOOP agent:analyze "$PB_TRACE_ID" >"$WORK/analyze.out" || fail "agent:analyze"
grep -Eq "Wasted Tokens[^0-9]*400" "$WORK/analyze.out" || { cat "$WORK/analyze.out"; fail "agent:analyze wasted tokens != 400 (must match /api/traces)"; }
ok "agent:analyze agrees with API (wasted 400)"
expect_fail "agent:analyze on unknown trace exits non-zero" $LOOP agent:analyze does-not-exist

curl -fsS "$API/api/firewall/metrics" >"$WORK/fw-metrics.json" || fail "GET /api/firewall/metrics"
for m in json.request.duration http.requests http.duration queue.depth; do
  assert_json "$WORK/fw-metrics.json" "d.some(m => m.name === '$m')" "firewall metrics include $m"
done
assert_json "$WORK/fw-metrics.json" "d.some(m => m.name === 'log:json-service')" "firewall includes log attributes"
curl -fsS "$API/api/firewall/warnings" >"$WORK/fw-warnings.json" || fail "GET /api/firewall/warnings"
assert_json "$WORK/fw-warnings.json" "d.some(w => w.metric === 'json.request.duration' && w.attribute === 'user_email' && /PII/.test(w.issue))" "PII warning for JSON metric email attribute"
assert_json "$WORK/fw-warnings.json" "d.some(w => w.metric === 'http.requests' && w.attribute === 'user_email' && /PII/.test(w.issue))" "PII warning for protobuf metric email attribute"

$LOOP firewall:analyze >"$WORK/fw.out" || fail "firewall:analyze"
grep -q "http.requests" "$WORK/fw.out" && grep -q "PII" "$WORK/fw.out" || { cat "$WORK/fw.out"; fail "firewall:analyze output lacks ingested metric / PII warning"; }
ok "firewall:analyze shows ingested metrics and PII"

step "8. snapshot metrics derive from stored signals"
sleep 0.01
$LOOP snapshot create >"$WORK/snap2.log" || fail "snapshot create (2)"
SNAP_B="$(grep -o 'snap-[0-9]*' "$WORK/snap2.log" | head -1)"
[ -n "$SNAP_B" ] && [ "$SNAP_B" != "$SNAP_A" ] || fail "second snapshot id ($SNAP_B) not distinct"
curl -fsS "$API/api/snapshots" >"$WORK/snaps.json" || fail "GET /api/snapshots"
assert_json "$WORK/snaps.json" "(a => b => a && b && a.metrics.latency.p99 === 0 && b.metrics.latency.p99 > 0 && b.metrics.errorRate > 0 && b.metrics.throughput > 0)(d.find(s => s.id === '$SNAP_A'))(d.find(s => s.id === '$SNAP_B'))" "snapshot after ingest has non-zero latency/errorRate/throughput; before ingest it did not"
assert_json "$WORK/snaps.json" "d.find(s => s.id === '$SNAP_B').models.some(m => m.name === 'gpt-4')" "snapshot lists model from ingested traces"
$LOOP diff "$SNAP_A" "$SNAP_B" >/dev/null || fail "diff $SNAP_A $SNAP_B"
ok "diff works"
expect_fail "diff with unknown snapshot exits non-zero" $LOOP diff "$SNAP_A" snap-missing

step "9. incident commands (demo data)"
curl -fsS "$API/api/incidents" >"$WORK/incidents.json" || fail "GET /api/incidents"
assert_json "$WORK/incidents.json" "d.length > 0" "demo incidents present"
INC_ID="$(node -p 'require(process.argv[1])[0].id' "$WORK/incidents.json")"
$LOOP incident:analyze "$INC_ID" >/dev/null || fail "incident:analyze"
$LOOP incident:match "$INC_ID" >/dev/null || fail "incident:match"
ok "incident:analyze / incident:match ($INC_ID)"

step "10. firewall policies"
expect_fail "policy add without a file fails" $LOOP firewall:policy add
expect_fail "policy add with missing file fails" $LOOP firewall:policy add "$WORK/does-not-exist.json"
echo '{not json' >"$WORK/bad.json"
expect_fail "policy add with invalid JSON fails" $LOOP firewall:policy add "$WORK/bad.json"
echo '{"name":"x","condition":{"type":"nope"},"action":{"type":"drop"}}' >"$WORK/bad2.json"
expect_fail "policy add with invalid policy fails" $LOOP firewall:policy add "$WORK/bad2.json"
$LOOP firewall:policy list | grep -q "No policies configured" || fail "policy list should start empty"
cat >"$WORK/policy.json" <<'EOF'
{"name":"redact-pii","condition":{"type":"pii"},"action":{"type":"redact"}}
EOF
$LOOP firewall:policy add "$WORK/policy.json" >"$WORK/policy-add.out" || fail "policy add valid file"
$LOOP firewall:policy list >"$WORK/policy-list.out" || fail "policy list"
grep -q "redact-pii" "$WORK/policy-list.out" || { cat "$WORK/policy-list.out"; fail "policy list does not show redact-pii"; }
ok "policy persisted and listed via CLI"
curl -fsS "$API/api/policies" >"$WORK/policies.json" || fail "GET /api/policies"
assert_json "$WORK/policies.json" "d.length === 1 && d[0].name === 'redact-pii' && d[0].action.type === 'redact'" "policy visible in API (persisted in DB)"

sed 's/json-user@example.com/redactme@leak.test/' "$WORK/json-metrics.json" >"$WORK/json-metrics2.json"
http_status 200 "metrics ingested after policy" -X POST "$OTLP/v1/metrics" -H 'Content-Type: application/json' --data-binary @"$WORK/json-metrics2.json"
node -e '
  const Database = require(require.resolve("better-sqlite3", { paths: [process.argv[2]] }));
  const db = new Database(process.argv[1], { readonly: true });
  const leaked = db.prepare("SELECT COUNT(*) c FROM signals WHERE data LIKE ?").get("%redactme@leak.test%").c;
  const redacted = db.prepare("SELECT COUNT(*) c FROM signals WHERE type = ? AND data LIKE ? AND data LIKE ?").get("metric", "%[REDACTED]%", "%json.request.duration%").c;
  if (leaked !== 0 || redacted < 1) { console.error({ leaked, redacted }); process.exit(1); }' "$OBSURVE_DB_PATH" "$ROOT/packages/core" \
  || fail "redact policy was not applied at ingest"
ok "redact policy applied at ingest (no raw email stored, [REDACTED] present)"

step "11. loop ui from a different cwd serves the built UI and proxies /api"
mkdir -p "$WORK/elsewhere" && cd "$WORK/elsewhere"
$LOOP ui --port "$UI_PORT" --api-url "$API" >"$WORK/ui.log" 2>&1 &
UI_PID=$!
wait_for "$UI/" "UI up on port $UI_PORT"
curl -fsS "$UI/" >"$WORK/index.html" || fail "GET UI /"
grep -q '<div id="root"' "$WORK/index.html" || fail "UI / is not the built index.html"
ok "GET / returns built index.html"
http_status 200 "SPA fallback for /firewall" "$UI/firewall"
grep -q '<div id="root"' "$WORK/last-body" || fail "SPA fallback did not return index.html"
ASSET="$(grep -o '/assets/[^"]*\.js' "$WORK/index.html" | head -1)"
[ -n "$ASSET" ] && http_status 200 "static asset $ASSET" "$UI$ASSET"
curl -fsS "$UI/api/traces" >"$WORK/ui-traces.json" || fail "GET UI /api/traces (proxy)"
assert_json "$WORK/ui-traces.json" "d.some(t => t.traceId === '$PB_TRACE_ID')" "/api proxied through the UI server"
if grep -Eqi "MODULE_TYPELESS_PACKAGE_JSON|ExperimentalWarning|\(Use .node --trace-warnings" "$WORK/ui.log"; then
  cat "$WORK/ui.log"; fail "loop ui printed a Node module warning"
fi
ok "no module-type warnings"
kill -INT "$UI_PID"; wait_exit "$UI_PID" "loop ui on SIGINT"
[ "$(cat "$WORK/last-exit")" = "0" ] || fail "loop ui exited $(cat "$WORK/last-exit") on SIGINT"
UI_PID=""
ok "loop ui exits 0 on SIGINT"
expect_fail "loop ui fails when its port is taken" $LOOP ui --port "$API_PORT"
cd "$WORK"

step "12. graceful shutdown of loop serve"
kill -TERM "$SERVE_PID"; wait_exit "$SERVE_PID" "loop serve on SIGTERM"
[ "$(cat "$WORK/last-exit")" = "0" ] || fail "loop serve exited $(cat "$WORK/last-exit") on SIGTERM"
SERVE_PID=""
grep -q "shutting down" "$WORK/serve.log" || fail "serve log lacks shutdown message"
! curl -fsS -o /dev/null --max-time 2 "$OTLP/health" 2>/dev/null || fail "OTLP port still open after shutdown"
! curl -fsS -o /dev/null --max-time 2 "$API/api/health" 2>/dev/null || fail "API port still open after shutdown"
ok "serve exited 0 on SIGTERM and released both ports"

# SIGINT too
$LOOP serve --otlp-port "$OTLP_PORT" --api-port "$API_PORT" >"$WORK/serve2.log" 2>&1 &
SERVE_PID=$!
wait_for "$OTLP/health" "serve restarted"
curl -fsS "$API/api/traces" | node -e 'const d=JSON.parse(require("fs").readFileSync(0,"utf8")); if(!d.some(t=>t.traceId===process.argv[1])) process.exit(1)' "$PB_TRACE_ID" \
  || fail "protobuf trace not persisted across restart"
ok "ingested data persisted across restart"
kill -INT "$SERVE_PID"; wait_exit "$SERVE_PID" "loop serve on SIGINT"
[ "$(cat "$WORK/last-exit")" = "0" ] || fail "loop serve exited $(cat "$WORK/last-exit") on SIGINT"
SERVE_PID=""
ok "serve exits 0 on SIGINT"

echo
echo "==================================="
echo "✓ ALL E2E CHECKS PASSED"
echo "==================================="
