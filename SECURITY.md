# Security Policy

## Security Architecture Highlights

SkillForge AI enforces defense-in-depth across multi-user AI and code execution workflows:

- **BYOK Credential Protection**: User API keys are encrypted at rest with AES-256-GCM (`AI_CREDENTIALS_SECRET`), masked in all public payloads (`••••1234`), and redacted from logs, telemetry, and error messages.
- **SSRF Protection**: Custom OpenAI-compatible endpoints validate resolved DNS addresses (blocking loopback, private IPv4/IPv6, link-local/cloud metadata ranges, IPv4-mapped IPv6, and automatic HTTP redirects).
- **Tenant & Request Isolation**: Authenticated learner identity is resolved server-side from verified Firebase ID tokens; active provider adapters and usage hooks are isolated per request via `AsyncLocalStorage`.
- **Role-Based Authorization**: Human review and AI benchmark endpoints require server-verified `isAdmin` or `isReviewer` claims/allowlists — never trusting client headers or request bodies.
- **Sandboxed Code Execution**: Coding labs execute inside restricted subprocesses/containers with strict timeouts and output bounds.

## Reporting a Vulnerability

Please do **not** open a public GitHub issue for security vulnerabilities. Report suspected vulnerabilities privately to the repository maintainer with reproduction steps and impact details.
