# Contributing to obsurve

Thank you for your interest in contributing to obsurve! We're building a new category of observability: **Loop Engineering**.

## Getting Started

### Prerequisites

- Node.js 18+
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
  core/           # Core engine (signals, intelligence, learning)
  cli/            # CLI tool
  sdk/            # Plugin SDK (coming soon)
  plugins/        # Built-in plugins (coming soon)
  demo/           # Demo scenario
```

## Development Workflow

1. **Fork** the repository
2. **Create a branch**: `git checkout -b feature/my-feature`
3. **Make changes** and add tests
4. **Run tests**: `npm test`
5. **Build**: `npm run build`
6. **Run demo**: `npm run demo` to verify everything works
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

### New Hypothesis Agent

Create a new agent in `packages/core/src/hypothesis.ts`:

```typescript
export class MyHypothesizer implements HypothesisAgent {
  name = 'MyHypothesizer';

  async analyze(context: Context): Promise<Hypothesis[]> {
    // Your logic here
  }
}
```

### New Detector

Add detectors in the appropriate module or as a plugin.

## Writing Plugins (Coming Soon)

```typescript
export default definePlugin({
  name: 'my-plugin',
  signals: ['metrics'],
  detectors: [myDetector],
  hypothesizers: [myHypothesizer],
});
```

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

Open an issue or join our Discord (coming soon).

Thank you for contributing to the future of observability! 🚀
