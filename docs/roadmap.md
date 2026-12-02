# Roadmap

Not started, in no fixed order:

- Tail-sampling weights, so tail-sampled traces can be compared without biased rates and percentiles.
- Deploy markers sent from CI with commit ranges, instead of inferring deploys from `service.version`.
- Always-valid sequential tests, so a regression can be flagged earlier without inflating false alerts.
- A gRPC OTLP receiver.
- Rollback-as-event history: record rollbacks as first-class events per service.
