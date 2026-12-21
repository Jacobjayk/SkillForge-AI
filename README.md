# SkillForge AI

**An AI-provider-agnostic, evidence-based adaptive learning platform and interactive engineering workbench.**

SkillForge AI combines a deterministic competency & mastery engine with a multi-provider BYOK (Bring Your Own Key) AI architecture, task-aware model routing, cost & quota guardrails, a Dometrain-style interactive coding workbench, and a cross-provider educational quality benchmarking suite.

---

## Core Capabilities

### 1. Evidence-Based Adaptive Learning (Phase 4 Architecture)
- **Diagnostic Calibration & Structured Curricula**: Subject-agnostic diagnostic interviews and DAG-validated multi-milestone learning paths across any domain (Computer Science, Mathematics, Natural Sciences, History, Business & Economics, Languages, and more).
- **Deterministic Mastery Projection**: Mastery is computed deterministically in [`server/adaptive/knowledgeModel.ts`](server/adaptive/knowledgeModel.ts) — never from single-step shortcuts or raw LLM opinions. Requires spaced independent performance, established transfer, and zero active misconceptions.
- **Socratic Tutoring & Adaptive Practice**: Progressive hint ladders, misconception lifecycle tracking, adaptive explanations, and spaced-repetition retention schedules.
- **Human-in-the-Loop Review Queue**: Server-authorized reviewer workflow for low-confidence or contested assessment evaluations with immutable audit logs.

### 2. Multi-Provider BYOK AI Architecture & Security
- **Provider-Agnostic Adapters**: Supports **Google Gemini**, **OpenAI**, **Anthropic**, **OpenRouter**, and **OpenAI-compatible custom endpoints** (Ollama, LM Studio, vLLM, LiteLLM, Azure OpenAI proxies).
- **Server-Side Secret Isolation**: Per-user API keys are encrypted at rest with **AES-256-GCM** (`AI_CREDENTIALS_SECRET`) and never returned in API responses, browser storage, telemetry, or error messages.
- **SSRF & DNS Rebinding Protection**: Custom endpoints validate resolved IPs (blocking private IPv4/IPv6, link-local, metadata endpoints, IPv4-mapped IPv6, and manual redirect following).
- **Strict Tenant Isolation & Zero Silent Fallback**: `AsyncLocalStorage` binds each authenticated request's provider and usage hooks independently; if a user's configured provider fails, SkillForge returns an explicit actionable error instead of silently falling back to another user's key or a central server key.
- **Runtime Zod Validation**: All structured AI outputs are validated with Zod schemas and bounded retries before reaching application logic or persistence.

### 3. Provider-Aware Model Routing, Usage Tracking & Guardrails (Phases 5.0–5.1)
- **Per-Task Model Routing**: Configure a global default provider/model plus optional overrides across 10 educational tasks (`diagnostic`, `curriculum`, `lesson`, `explanation`, `tutoring`, `practice`, `assessment`, `retention`, `mentor`, `topic_coverage`) with honest capability validation (structured JSON, tool calling, vision, reasoning controls, context window, streaming).
- **Usage & Cost Accounting**: Tracks per-user requests, latency, input/output/total tokens (never inventing missing token counts), and distinguishes `provider_reported` actual costs from `estimated_registry` estimates and `unavailable` unpriced models.
- **Resource Guardrails**: Per-user configurable daily request/token/cost quotas, in-flight concurrency caps, and connection-test rate limits.

### 4. Interactive Coding Workbench (Dometrain-Style Split-Pane IDE)
- **Split-Pane Layout**: Persistent challenge instructions, numbered requirements, and a 3-level progressive AI tip ladder (**L1 Nudge → L2 Clue → L3 Steps**) on the left; syntax-highlighted multi-file IDE (`Tab` indentation, line numbers, `Ctrl+Enter` run shortcut) + live **Test Cases / Console / AI Review** pane on the right.
- **Isolated Sandbox Runner**: Executes real test suites (JavaScript, TypeScript, Python, Go, C#/.NET where runtimes are available). Requesting AI tips transparently marks the run as `assisted` so hints never inflate independent mastery evidence.

### 5. Cross-Provider Quality Benchmarking & Expert Curation (Phases 5.2–5.4)
- **200-Case Multi-Domain Suite**: 20 cases × 10 educational tasks across 6 domains and 3 proficiency levels, explicitly separating **30 human-authored `expert_curated` cases** (`human_verified`) from **170 `template_scaffold` drafts** (`ai_draft_unverified`).
- **Deterministic vs. AI-Judged Separation**: Deterministic checks (schema, DAG consistency, duplicate prompts, MCQ answer keys, assessment point totals, non-CS programming-jargon neutrality, adversarial leak guards) are always reported separately from optional multi-judge rubric scores.
- **Controlled Live Pilot & Governance**: Pre-run cost/quota estimator, explicit live confirmation guard, statistical 95% confidence intervals & sample adequacy flags, human expert review & scoring workflow, human-vs-AI reliability analysis (MAE, Pearson *r*, Spearman *ρ*), and immutable audit trails. Benchmarking never alters learner records or active provider settings.

---

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite 8, Tailwind CSS v4, Lucide icons
- **Backend**: Node.js, Express 4, TypeScript (`tsx`), Zod 4
- **Persistence** (unified `LearningRepository` interface):
  - **Local File JSON** (zero-setup dev/test mode with isolated temp directories)
  - **PostgreSQL + Drizzle ORM + pgvector** (`src/db/schema.ts`, `drizzle/0001–0012`)
  - **Cloud Firestore + Firebase Auth** (`firestore.rules`, `server/data/firestoreRepository.ts`)
  - **Production Deployment & Docker Compose**: see [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)

---

## Quick Start

### Prerequisites
- **Node.js 22+** (required for `--experimental-strip-types` and V8 `--permission` sandbox flags)
- **npm 10+**
- Optional runtimes for coding labs: `python3`, `go`, `dotnet`

### 1. Install Dependencies
```bash
npm install --legacy-peer-deps
```

### 2. Configure Environment Variables
```bash
cp .env.example .env
```
Edit `.env` to set optional server keys or database credentials. You can also leave `GEMINI_API_KEY` unset and add your own Gemini, OpenAI, Anthropic, OpenRouter, or local Ollama key directly in **Settings → AI Providers**.

### 3. Run Locally
```bash
npm run dev
```
The Express API and Vite dev server start together on `http://localhost:3000`.

### 4. Type-Check, Build & Test
```bash
# TypeScript type-check
npm run lint

# Production Vite build
npm run build

# Run full parallel test suite (52 test files, 223 tests)
npx tsx --test server/**/*.test.ts src/**/*.test.ts
```

---

## Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `GEMINI_API_KEY` | Optional | Server-level Gemini fallback key when a user has not configured BYOK providers. |
| `AI_CREDENTIALS_SECRET` | **Prod** | Secret used to derive the AES-256-GCM key encrypting per-user BYOK API keys at rest. |
| `AI_PRICING_OVERRIDES_JSON` | Optional | JSON array overriding or adding model pricing rates (`provider`, `modelPattern`, `inputPerMillionUsd`, `outputPerMillionUsd`). |
| `REQUIRE_AUTH` | Optional | Set `true` in dev to enforce Firebase Auth (always enforced when `NODE_ENV=production`). |
| `ADMIN_USER_IDS` / `ADMIN_EMAILS` | Optional | Comma-separated server allowlist for administrator & benchmark evaluator privileges. |
| `REVIEWER_USER_IDS` / `REVIEWER_EMAILS` | Optional | Comma-separated server allowlist for human-review queue & benchmark reviewer privileges. |
| `DATABASE_URL` (or `SQL_*`) | Optional | Enables PostgreSQL + Drizzle + pgvector persistence (`drizzle/0001–0008`). |
| `REQUIRE_CONTAINER_SANDBOX` | Optional | Set `true` to require container isolation for code lab execution. |

---

## Project Structure

```text
├── server/
│   ├── adaptive/        # Deterministic mastery model, orchestrator, tutoring, practice, retention, human review
│   ├── ai/              # BYOK adapters (Gemini/OpenAI/Anthropic/OpenRouter/Custom), routing, quotas, pricing, services
│   ├── data/            # LearningRepository implementations (File JSON, PostgreSQL, Firestore)
│   ├── eval/benchmark/  # 200-case multi-domain benchmarks, deterministic & multi-judge evaluators, pilot, audit
│   ├── labs/            # Coding exercises & isolated sandbox runner
│   ├── middleware/      # Firebase Auth & server privilege resolution
│   └── routes/          # Express API router & isolated route test suites
├── shared/              # Shared TypeScript domain contracts (shared/types.ts)
├── src/
│   ├── components/      # Views (Dashboard, Learn, CodingLabs IDE, Settings: Providers/Routing/Usage/Benchmarks)
│   ├── db/              # Drizzle PostgreSQL schema & connection helper
│   ├── services/        # Typed frontend API client
│   └── utils/           # Authoritative progression & retention helpers
├── drizzle/             # Additive PostgreSQL SQL migrations (0001–0008)
└── firestore.rules      # Owner-isolated Cloud Firestore security rules
```

---

## Contributing & Security

- See [CONTRIBUTING.md](CONTRIBUTING.md) for development workflow, testing standards, and architectural invariants.
- See [SECURITY.md](SECURITY.md) for security architecture details and vulnerability reporting.
- Licensed under the [MIT License](LICENSE).
