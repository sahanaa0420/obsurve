# Contributing to obsurve

Thank you for your interest in contributing to obsurve! obsurve finds the operation behind a deploy regression.

## Getting Started

### Prerequisites

- Node.js 20+
- npm 10+

### Setup

```bash
git clone https://github.com/yourusername/obsurve.git
cd obsurve
npm install
npm run build
npm test
```

### Project Structure

```
packages/
  core/           # receiver, storage, analysis, watcher, API (CommonJS, jest)
  cli/            # the `loop` command (ESM, commander)
  web/            # UI served by `loop serve` (React/Vite, vitest)
scripts/e2e.sh    # end-to-end run against real processes
```

## Development Workflow

1. **Fork** the repository
2. **Create a branch**: `git checkout -b feature/my-feature`
3. **Make changes** and add tests
4. **Run tests**: `npm test`
5. **Build**: `npm run build`
6. **Run end to end**: `npm run e2e` (and `npm run demo` to see the output)
7. **Commit**: Use clear, descriptive commit messages
8. **Push** and create a **Pull Request**

## Code Style

- TypeScript with strict mode
- Follow existing code patterns
- Add JSDoc comments for public APIs
- Keep functions focused and testable

## Testing

- Write tests for new features
- Maintain >70% coverage
- Run `npm test` before committing

## Adding Features

Detection constants and the rules for what counts as a regression live in the [design spec](docs/superpowers/specs/2026-12-02-regression-detective-design.md). Changes to thresholds or tests need a test that fails without them. Span names, attributes and versions are untrusted input: key records by them with a `Map` or `Object.create(null)`, and keep trace walks iterative or depth-capped.

## Documentation

- Update README.md for user-facing changes
- Update docs/ for architectural changes
- Include examples in your PRs

## Community

- Be respectful and constructive
- Help others learn
- Share your use cases
- Report bugs with clear reproduction steps

## Questions?

Open an issue.

Thank you for contributing.
