import fs from 'node:fs';
import path from 'node:path';
import type {
  AIBenchmarkAuditEntry,
  AIBenchmarkCaseResult,
  AIBenchmarkDashboardResponse,
  AIBenchmarkExecutionMode,
  AIBenchmarkModelProfile,
  AIBenchmarkRun,
  AIBenchmarkSliceSummary,
  AIProviderType,
} from '../../../shared/types';
import { resolveDefaultDataDir } from '../../data/repository';
import {
  BENCHMARK_DOMAINS,
  BENCHMARK_RUBRIC_VERSION,
  BENCHMARK_SUITE_VERSION,
  BENCHMARK_TASKS,
  getAllBenchmarkCases,
} from './datasets';
import { computeConsistencyStats } from './statistics';

const MAX_BENCHMARK_RUNS_STORED = 50;
const MAX_BENCHMARK_AUDIT_ENTRIES = 200;

function sanitizeUid(uid: string): string {
  return uid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96) || 'user-primary';
}

function benchmarkStorePath(
  userId: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  return path.join(
    resolveDefaultDataDir(env),
    'ai-benchmarks',
    `${sanitizeUid(userId)}.json`
  );
}

function benchmarkAuditPath(
  userId: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  return path.join(
    resolveDefaultDataDir(env),
    'ai-benchmarks',
    `${sanitizeUid(userId)}-audit.json`
  );
}

export function listBenchmarkAuditTrailForUser(
  userId: string,
  env: NodeJS.ProcessEnv = process.env
): AIBenchmarkAuditEntry[] {
  const filePath = benchmarkAuditPath(userId, env);
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as {
      entries?: AIBenchmarkAuditEntry[];
    };
    return Array.isArray(parsed.entries) ? parsed.entries : [];
  } catch {
    return [];
  }
}

export function appendBenchmarkAuditEntryForUser(
  userId: string,
  entry: AIBenchmarkAuditEntry,
  env: NodeJS.ProcessEnv = process.env
): AIBenchmarkAuditEntry {
  const filePath = benchmarkAuditPath(userId, env);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const existing = listBenchmarkAuditTrailForUser(userId, env);
  const next = [entry, ...existing].slice(0, MAX_BENCHMARK_AUDIT_ENTRIES);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify({ userId, entries: next }, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
  return entry;
}

/**
 * Isolated persistence for benchmark runs — completely separate from learner
 * workspace state, knowledge nodes, competency evidence, assessments, or active
 * provider settings.
 */
export function listBenchmarkRunsForUser(
  userId: string,
  env: NodeJS.ProcessEnv = process.env
): AIBenchmarkRun[] {
  const filePath = benchmarkStorePath(userId, env);
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as {
      runs?: AIBenchmarkRun[];
    };
    return Array.isArray(parsed.runs) ? parsed.runs : [];
  } catch {
    return [];
  }
}

export function saveBenchmarkRunForUser(
  userId: string,
  run: AIBenchmarkRun,
  env: NodeJS.ProcessEnv = process.env
): AIBenchmarkRun {
  const filePath = benchmarkStorePath(userId, env);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const existing = listBenchmarkRunsForUser(userId, env);
  const next = [run, ...existing.filter((r) => r.id !== run.id)].slice(
    0,
    MAX_BENCHMARK_RUNS_STORED
  );
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify({ userId, runs: next }, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
  return run;
}

function aggregateBySlice(
  results: readonly AIBenchmarkCaseResult[],
  keyFn: (r: AIBenchmarkCaseResult) => { key: string; label: string }
): AIBenchmarkSliceSummary[] {
  const map = new Map<
    string,
    {
      provider: AIProviderType;
      model: string;
      sliceKey: string;
      sliceLabel: string;
      rows: AIBenchmarkCaseResult[];
    }
  >();

  for (const r of results) {
    const { key, label } = keyFn(r);
    const mapKey = `${r.provider}::${r.model}::${key}`;
    let entry = map.get(mapKey);
    if (!entry) {
      entry = {
        provider: r.provider,
        model: r.model,
        sliceKey: key,
        sliceLabel: label,
        rows: [],
      };
      map.set(mapKey, entry);
    }
    entry.rows.push(r);
  }

  return Array.from(map.values())
    .map((e) => {
      const n = e.rows.length;
      const qualRows = e.rows.filter((r) => typeof r.qualitativeScore === 'number');
      return {
        provider: e.provider,
        model: e.model,
        sliceKey: e.sliceKey,
        sliceLabel: e.sliceLabel,
        caseCount: n,
        validCount: e.rows.filter((r) => r.outputValid).length,
        passedCount: e.rows.filter((r) => r.status === 'passed').length,
        failedCount: e.rows.filter((r) => r.status === 'failed').length,
        errorCount: e.rows.filter((r) => r.status === 'error').length,
        avgDeterministicScore: Math.round(
          e.rows.reduce((s, r) => s + r.deterministicScore, 0) / n
        ),
        avgQualitativeScore:
          qualRows.length > 0
            ? Math.round(
                qualRows.reduce((s, r) => s + (r.qualitativeScore ?? 0), 0) /
                  qualRows.length
              )
            : null,
        avgLatencyMs: Math.round(
          e.rows.reduce((s, r) => s + r.latencyMs, 0) / n
        ),
        totalTokens: e.rows.reduce((s, r) => s + (r.totalTokens ?? 0), 0),
        estimatedCostUsd: Number(
          e.rows.reduce((s, r) => s + (r.estimatedCostUsd ?? 0), 0).toFixed(6)
        ),
        actualCostUsd: Number(
          e.rows.reduce((s, r) => s + (r.actualCostUsd ?? 0), 0).toFixed(6)
        ),
      };
    })
    .sort((a, b) =>
      `${a.sliceKey}::${a.provider}::${a.model}`.localeCompare(
        `${b.sliceKey}::${b.provider}::${b.model}`
      )
    );
}

const DOMAIN_LABEL_MAP = new Map(BENCHMARK_DOMAINS.map((d) => [d.key, d.label]));
const TASK_LABEL_MAP = new Map(BENCHMARK_TASKS.map((t) => [t.key, t.label]));

export function buildBenchmarkDashboard(
  runs: readonly AIBenchmarkRun[],
  options?: {
    executionModeFilter?: AIBenchmarkExecutionMode;
    auditTrail?: readonly AIBenchmarkAuditEntry[];
  }
): AIBenchmarkDashboardResponse {
  const liveRunCount = runs.filter(
    (r) => (r.executionMode ?? 'live_provider') === 'live_provider'
  ).length;
  const mockedRunCount = runs.filter(
    (r) => r.executionMode === 'mocked_provider'
  ).length;

  const filteredRuns = options?.executionModeFilter
    ? runs.filter(
        (r) =>
          (r.executionMode ?? 'live_provider') === options.executionModeFilter
      )
    : runs;

  const allResults = filteredRuns.flatMap((r) => r.results);

  const byTask = aggregateBySlice(allResults, (r) => ({
    key: r.task,
    label: TASK_LABEL_MAP.get(r.task) ?? r.task,
  }));

  const byDomain = aggregateBySlice(allResults, (r) => ({
    key: r.domain,
    label: DOMAIN_LABEL_MAP.get(r.domain) ?? r.domain,
  }));

  // Build per-model profiles with domain & task strengths/weaknesses (NO simplistic single rank)
  const byModel = new Map<string, AIBenchmarkCaseResult[]>();
  for (const r of allResults) {
    const key = `${r.provider}::${r.model}`;
    const list = byModel.get(key) ?? [];
    list.push(r);
    byModel.set(key, list);
  }

  const modelProfiles: AIBenchmarkModelProfile[] = Array.from(byModel.entries()).map(
    ([, rows]) => {
      const sample = rows[0];
      const n = rows.length;
      const validCount = rows.filter((r) => r.outputValid).length;
      const qualRows = rows.filter((r) => typeof r.qualitativeScore === 'number');
      const modelDomains = byDomain.filter(
        (d) => d.provider === sample.provider && d.model === sample.model
      );
      const modelTasks = byTask.filter(
        (t) => t.provider === sample.provider && t.model === sample.model
      );

      const strengths: string[] = [];
      const weaknesses: string[] = [];

      for (const d of modelDomains) {
        if (d.avgDeterministicScore >= 85 && d.errorCount === 0) {
          strengths.push(`${d.sliceLabel} (${d.avgDeterministicScore}% det.)`);
        } else if (d.avgDeterministicScore < 70 || d.errorCount > 0) {
          weaknesses.push(
            `${d.sliceLabel} (${d.avgDeterministicScore}% det.${d.errorCount > 0 ? `, ${d.errorCount} err` : ''})`
          );
        }
      }
      for (const t of modelTasks) {
        if (t.avgDeterministicScore >= 90 && strengths.length < 5) {
          strengths.push(`${t.sliceLabel} (${t.avgDeterministicScore}% det.)`);
        } else if (t.avgDeterministicScore < 70 && weaknesses.length < 5) {
          weaknesses.push(`${t.sliceLabel} (${t.avgDeterministicScore}% det.)`);
        }
      }

      return {
        provider: sample.provider,
        model: sample.model,
        totalCases: n,
        validRatePercent: Math.round((validCount / n) * 100),
        avgDeterministicScore: Math.round(
          rows.reduce((s, r) => s + r.deterministicScore, 0) / n
        ),
        avgQualitativeScore:
          qualRows.length > 0
            ? Math.round(
                qualRows.reduce((s, r) => s + (r.qualitativeScore ?? 0), 0) /
                  qualRows.length
              )
            : null,
        avgLatencyMs: Math.round(rows.reduce((s, r) => s + r.latencyMs, 0) / n),
        totalTokens: rows.reduce((s, r) => s + (r.totalTokens ?? 0), 0),
        estimatedCostUsd: Number(
          rows.reduce((s, r) => s + (r.estimatedCostUsd ?? 0), 0).toFixed(6)
        ),
        actualCostUsd: Number(
          rows.reduce((s, r) => s + (r.actualCostUsd ?? 0), 0).toFixed(6)
        ),
        failedCaseCount: rows.filter((r) => r.status !== 'passed').length,
        strengths: strengths.slice(0, 5),
        weaknesses: weaknesses.slice(0, 5),
      };
    }
  );

  const failedCases = allResults
    .filter((r) => r.status !== 'passed')
    .slice(0, 50);

  const maxReps = filteredRuns.reduce(
    (m, r) => Math.max(m, r.repetitions ?? 1),
    1
  );
  const consistencyStats = computeConsistencyStats(allResults, maxReps);

  return {
    suiteVersion: BENCHMARK_SUITE_VERSION,
    rubricVersion: BENCHMARK_RUBRIC_VERSION,
    domains: [...BENCHMARK_DOMAINS],
    tasks: [...BENCHMARK_TASKS],
    cases: getAllBenchmarkCases(),
    runs: [...filteredRuns],
    liveRunCount,
    mockedRunCount,
    byTask,
    byDomain,
    modelProfiles,
    consistencyStats,
    failedCases,
    auditTrail: [...(options?.auditTrail ?? [])],
  };
}
