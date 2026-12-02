# Metrics reference

Everything obsurve computes, where it comes from, and the thresholds it uses. Every value is derived from the traces, metrics and logs you send; nothing is estimated or filled in.

## Per request

Built once per request (entry span) after its trace settles (`OBSURVE_SETTLE_MS`, default 20 s), stored in the `requests` table.

| Metric | Definition |
|---|---|
| Duration | Duration of the entry span (a span with no parent, or kind SERVER/CONSUMER). |
| Failed | The entry span has status ERROR. |
| Critical-path ms, per operation | How long each operation held the request up. Walks the span tree backwards from the end of the request; time not covered by a child on the critical path is the parent's own time. Per request these add up exactly to the duration. |
| Calls, total ms, errors, per operation | Count of spans with that name, sum of their durations, count of their ERROR statuses. Downstream services' spans are prefixed `service › name`. |
| Self time | The endpoint's own code: the operation `self:<endpoint>`. |
| Category | `db.system.name` / `db.system` (e.g. redis, postgresql), else `http`, `rpc`, `messaging`, `llm` (any `gen_ai.*` attribute) or `internal`. |

## Per version of an endpoint

Computed over the newest 2,000 requests of each side.

| Metric | Definition |
|---|---|
| p50, p95, p99 | Nearest-rank percentiles of request duration. |
| Mean | Average request duration. |
| Error rate | Failed requests / requests. |
| Requests per minute | Requests / time span of the sample (span floored at 1 s). |

## Regression check

Per endpoint, for each deploy seen in the last 24 h. The baseline version is the version with the most requests in the hour before the new version appeared. Both sides need at least `OBSURVE_MIN_REQUESTS` (default 50) requests.

| Signal | Test | Regressed when |
|---|---|---|
| Whole distribution slower | Mann–Whitney U, one-sided | p < 0.001 **and** median up ≥ 20 % **and** ≥ 5 ms |
| Tail slower | Tail share = share of new requests slower than the old p95; p = max(binomial vs 5 %, two-proportion vs the baseline's own share) | p < 0.001 **and** share ≥ 10 % **and** Mann–Whitney p < 0.01 **and** p95 up ≥ 20 % **and** ≥ 5 ms |
| More errors | Two-proportion z-test | p < 0.001 **and** error rate up ≥ 1 percentage point |

Per-endpoint status: `insufficient_data`, `healthy` or `regressed`. Deploy verdict: `regressed` if any endpoint regressed; `healthy` if at least one endpoint is healthy and none regressed (low-traffic endpoints are listed as not judged); otherwise `watching`.

## Where the time went

Per operation, for the old and the new version:

| Metric | Definition |
|---|---|
| Presence | Share of requests that make the call. |
| Calls per request | Calls / requests. |
| Per-call latency | Total ms / calls. |
| Critical-path ms per request | Critical-path ms / requests. |
| Error rate | Errors / calls. |
| Impact | New critical-path ms per request − old. |
| Share | Impact / total slowdown. |
| Slow share / fast share | How often the call appears in new requests slower than the old p95 / faster than the old p50. |

Finding kinds (first match wins): `self_time` (the endpoint's own code); `new_operation` (presence ≤ 5 % → ≥ 50 %); `removed_operation` (≥ 50 % → ≤ 5 %); `more_calls` (calls per request ≥ 1.5× and per-call latency within ±25 %); `slower_calls` (per-call latency ≥ 1.3×); `changed` (anything else). `new_errors`: at least 20 calls and error rate up ≥ 1 point with two-proportion p < 0.001, or a brand-new call with at least 5 errors.

Totals: total slowdown = new mean − old mean; explained = sum of positive impacts; other = total − sum of listed impacts. The 200 operations that moved most are examined; the rest count toward "other".

## Ruled out

Only emitted when the data supports it:

| Claim | Ruled out when |
|---|---|
| `<op>` got slower | It is a `more_calls` finding and its per-call latency is within ±10 %. |
| More traffic | Both sides span ≥ 1 minute and requests per minute changed by less than −20 % / +25 %. |
| CPU / memory pressure | `*cpu*utilization` / `*mem*utilization` metrics exist for both windows (the old window ends before the new version starts) and the average changed by less than 10 points. |
| Errors or timeouts | Error rate changed by less than 1 point and no call's errors rose. |

## What changed

Resource attributes that differ between the two versions (noisy keys such as `host.*`, `service.instance.id`, `process.pid` are ignored) and, per feature flag, the most frequently evaluated variant (from `feature_flag.evaluation` span events).

## Incidents, verification and learning

| Metric | Definition |
|---|---|
| Severity | critical: p95 ≥ 3× or errors +10 points; high: p95 ≥ 2× or errors +5 points; else medium. |
| Recovered | Once the bad version is absent from the endpoint's newest 200 requests: no regression by the same tests, p95 ≤ baseline p95 + 10 %, and error rate ≤ baseline + 1 point, against the baseline sample frozen in the incident. |
| Status | `rolled_back` if the dominant serving version is the baseline version, else `fixed`; not recovered → stays `open` with "still regressed in <version>". |
| Confirmed cause | new call: presence ≤ 5 %; more calls: ≤ 1.2× the old count; slower calls: per-call ≤ 1.15× the old; self time / changed: within max(5 ms, 10 %) of the old; new errors: error rate within 0.5 points of the old. |
| Fingerprint / similarity | Hash of the incident's structure (deploy → finding kind:category → symptom). Similarity = Jaccard over node types and edges; matches above 50 % are shown (siblings from the same deploy are excluded). |

## AI agent traces

| Metric | Definition |
|---|---|
| Tokens | `gen_ai.usage.input_tokens` + `gen_ai.usage.output_tokens` per span. |
| Cost | Input and output tokens priced per million from the dated pricing table (or `OBSURVE_PRICING`); unknown models report cost unknown. |
| Loops | ≥ 3 identical tool calls (name + arguments); ≥ 3 identical retrieval queries; ≥ 3 back-to-back retries of the same span; context explosion: ≥ 3 LLM calls with strictly growing input tokens ending at ≥ 20,000 and ≥ 3× the first. |
| Wasted tokens / cost | Repeated calls after the first; for context explosion, input tokens beyond the first call's. Cost is proportional per span. |

## Cardinality firewall

| Metric | Definition |
|---|---|
| Unique values | Distinct values per attribute, per metric or log stream. |
| Cardinality class | low < 10, medium < 100, high < 10,000, unbounded ≥ 10,000. |
| Estimated series | Product of the unique-value counts of a metric's attributes. |
| PII flag | Values that look like an email, IPv4 address or UUID, or attribute names containing `email`, `ip`, `user` or `session`. |
