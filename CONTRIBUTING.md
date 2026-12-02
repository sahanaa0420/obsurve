# Contributing to obsurve

Thanks for your interest in obsurve. It finds the operation behind a deploy regression, and contributions of every size are welcome: bug reports, docs fixes, tests and features.

New to the project? The [tutorial](docs/tutorial.md) is the fastest way to see what it does end to end, and `loop demo` replays a full regression story on synthetic data.

## Setup

You need Node.js 20 or newer and npm 10 or newer.

```bash
git clone https://github.com/sahanaa0420/obsurve.git
cd obsurve
npm ci
npm run build
npm test
```

## Project structure

```
packages/
  core/                 # receiver, storage, analysis, watcher, API (CommonJS, jest)
  cli/                  # the `loop` command (ESM, commander)
  web/                  # UI served by `loop serve` (React/Vite, vitest)
examples/node-express/  # example app with the official OpenTelemetry Node SDK
scripts/e2e.sh          # end-to-end run against real processes
```

## Workflow

1. Fork the repository and create a branch: `git checkout -b my-change`.
2. Make your change and add tests.
3. Build and test: `npm run build && npm test`.
4. Run end to end: `npm run e2e`. It uses a throw-away database and its own ports, so it never touches `~/.obsurve` or a running `loop serve`.
5. Look at the result: `node packages/cli/dist/index.js demo` (`npm run demo` builds first).
6. Open a pull request with a clear description of what changed and why.

CI runs the build, the tests, the end-to-end script, `demo --no-serve` and a Docker build on pull requests and pushes to `main`.

## Code guidelines

- TypeScript in strict mode. Follow the patterns around the code you change.
- Keep functions focused and testable, and document public APIs.
- Detection constants and the rules for what counts as a regression live in the [design spec](docs/superpowers/specs/2026-12-02-regression-detective-design.md). A change to thresholds or tests needs a test that fails without it.
- Span names, attributes and versions are untrusted input: key records by them with a `Map` or `Object.create(null)`, and keep trace walks iterative or depth-capped.
- Every number obsurve shows must come from ingested data. Never add hardcoded evidence or example output.

## Documentation

Update the [README](README.md) for user-facing changes and `docs/` for architectural ones. If you change CLI output, update the examples that quote it (README, [tutorial](docs/tutorial.md)).

## Reporting bugs and security issues

Use the issue templates for bugs and feature ideas. Report security problems privately, as described in [SECURITY.md](SECURITY.md).

Everyone taking part is expected to follow the [code of conduct](CODE_OF_CONDUCT.md).
