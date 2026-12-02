# Your own service in 5 minutes

This guide connects a service you already run to obsurve. To try obsurve first without one, run the demo from the [Quick start](../README.md#quick-start) or follow the [tutorial](tutorial.md).

## 1. Run obsurve

```bash
git clone https://github.com/sahanaa0420/obsurve.git && cd obsurve
npm ci && npm run build
OBSURVE_TOKEN=change-me node packages/cli/dist/index.js serve
```

OTLP/HTTP is on port 4318, the UI and API on <http://localhost:8080> (log in with any user name and the token as the password). It binds to 127.0.0.1 unless you pass `--host`. To run it on a server, use [Docker](../README.md#deploy-with-docker) and read [Security](../README.md#security).

## 2. Send traces with a version

Set these in your service's environment. They are standard OpenTelemetry variables that the official SDKs and agents read (in Go, the protocol is chosen in code; see the table linked below):

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_SERVICE_NAME=checkout
export OTEL_RESOURCE_ATTRIBUTES=service.version=$GIT_SHA,deployment.environment.name=prod
export OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20change-me
```

- **`service.version` is required.** obsurve detects a deploy when a new value appears, so set it from your build: a git SHA or build number.
- **Use HTTP.** obsurve has no gRPC receiver. Some SDKs (Python's, for one) default to gRPC on port 4317; the protocol line switches them to HTTP.
- **Sampling:** send everything or use head sampling. Tail sampling biases the percentiles obsurve compares.

The README has a [setup table](../README.md#use-it-with-your-service) for Node.js, Python, Java, Go and .NET, and a Collector snippet. For a working Node.js setup in code, copy [`examples/node-express/tracing.js`](../examples/node-express/tracing.js).

Check that traces arrive: your service should appear at <http://localhost:8080>, or in

```bash
export OBSURVE_TOKEN=change-me
node packages/cli/dist/index.js status
```

## 3. Deploy a new version

Ship as usual. obsurve uses the version that served the most requests in the hour before as the baseline. Once the new version has at least 50 requests on an endpoint and is measurably slower or failing there, it opens an incident:

```bash
node packages/cli/dist/index.js incidents
node packages/cli/dist/index.js why INC-0001
```

What each section means: [Reading an incident](../README.md#reading-an-incident).

## 4. Next

- Get notified: set `OBSURVE_WEBHOOK_URL` (Slack incoming webhooks get a short text) and `OBSURVE_PUBLIC_URL` for links back to the UI.
- Compare on demand: `why checkout --baseline <old> --candidate <new>`, or `why checkout --since 2h` for services without `service.version`.
- After a fix ships, obsurve verifies it; leave a note with `incident:note INC-0001 "what fixed it"` so similar incidents later show it.
- All settings: [Configuration](../README.md#configuration).
