# Contributing to SkillForge AI

Thank you for contributing to SkillForge AI!

## Development Setup

```bash
npm install --legacy-peer-deps
cp .env.example .env
npm run dev
```

## Verification Checklist Before Opening a PR

All pull requests must pass:

1. **Type-check**: `npm run lint` (`tsc --noEmit`)
2. **Production build**: `npm run build` (`vite build`)
3. **Full parallel test suite**: Every `*.test.ts` file must pass in parallel without shared-directory collisions (use `createIsolatedTestDataDir` from `server/routes/testDataDir.ts`).

## Architectural Invariants

Please preserve these core guarantees in every change:

- **Deterministic Mastery**: Never grant or revoke competency mastery outside `server/adaptive/knowledgeModel.ts`. Assisted attempts and unverified AI outputs must never trigger independent mastery.
- **Strict BYOK Isolation**: Never return raw API keys to the client, log secrets, or silently fall back to another user's credentials or a central server key when a user's configured provider fails.
- **Structured Output Validation**: Validate all structured AI outputs with Zod schemas before persisting or updating learner state.
- **Benchmark Isolation**: Quality benchmarks and expert reviews must never modify learner records, mastery evidence, or active provider configurations.
- **No Unverified Ground Truth**: Never stamp AI-generated or template-generated benchmark references as `human_verified`.

## Commit Style

Use concise [Conventional Commits](https://www.conventionalcommits.org/):
- `feat:` new feature or capability
- `fix:` bug or security fix
- `test:` regression or integration tests
- `docs:` documentation updates
- `chore:` build, CI, or maintenance tasks
